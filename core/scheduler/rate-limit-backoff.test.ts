/**
 * RateLimit(429) 退避与可重试语义单测(2026-12-15,docs/cooldown-persistence-task.md §2.7)。
 *
 * 这一组测试锁住 429 连打修复的三条实质:
 * 1. 429 **恒可重试**(不依赖 `retry.codes`——它在用户库里被改成了不含 429 的旧值);
 * 2. 429 的退避有**够长的地板**(实测恢复窗口 p50 39.7s),且不把 5xx/timeout 的
 *    指数退避(1.5s→3s→…)带歪;
 * 3. `rateLimitDelayFor` 与 `delayFor` 是**两套序列**(5xx 行为不变)。
 */

import { describe, expect, it } from "vitest";
import {
  RATE_LIMIT_BACKOFF_BASE_S,
  RATE_LIMIT_BACKOFF_CAP_S,
  RATE_LIMIT_BACKOFF_FLOOR_S,
  RATE_LIMIT_BACKOFF_FACTOR,
  RetryPolicy,
  SeededRng,
  rateLimitBackoffDelay,
  rateLimitBackoffParams,
} from "./backoff.js";
import type { SettingsRepo } from "./types.js";

/** 零配置 repo(「读不到」走 retrySetting 的播种缺省,与 settings 表缺省逐字一致)。 */
function emptyRepo(): SettingsRepo {
  const rows = new Map<string, string>();
  return {
    getSetting: (key) => rows.get(key) ?? null,
    setSetting: (key, value) => void rows.set(key, value),
  };
}

function policy(codes: string, jitterRatio = 0.2): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: 10,
    cooldownFloorS: 900,
    baseS: 1.5,
    factor: 2,
    capS: 24,
    jitterRatio,
    codes: new Set(codes.split(",")),
  });
}

const USER_LEGACY_CODES = "timeout,connection,500,502,503,504";

describe("RetryPolicy.shouldRetry:429 由码表决定(2026-12-15 用户定案)", () => {
  it("默认码表(含 429)⇒ 429 仍可重试(零配置逐字不变)", () => {
    // 默认 DEFAULT_CODES 含 429 ⇒ 去掉恒真短路后行为不变。
    const p = policy("timeout,connection,429,500,502,503,504");
    expect(p.shouldRetry({ kind: "rate_limit" })).toBe(true);
    expect(p.shouldRetry({ http_status: 429 })).toBe(true);
    expect(p.shouldRetry({ status_code: 429 })).toBe(true);
    // RetryPolicy.of(空 repo)也走播种的默认码表(含 429)。
    expect(RetryPolicy.of(emptyRepo(), { abstract: false }).shouldRetry({ kind: "rate_limit" })).toBe(true);
  });

  it("码表删掉 429 ⇒ 429 不再可重试(用户配置说了算)", () => {
    // 用户库现值恰好缺 429 ⇒ 这里必须 respect 用户意志,不再恒真兜底。
    const p = policy(USER_LEGACY_CODES);
    expect(p.shouldRetry({ kind: "rate_limit" })).toBe(false);
    expect(p.shouldRetry({ http_status: 429 })).toBe(false);
    expect(p.shouldRetry({ status_code: 429 })).toBe(false);
    // 规则层终审另算(见 gateway-upstream-errors.ts 的 ruleRetry 分支),本方法只管码表。
  });

  it("其它错误族的白名单语义保持不变", () => {
    const p = policy(USER_LEGACY_CODES);
    expect(p.shouldRetry({ kind: "weird" })).toBe(false);
    expect(p.shouldRetry({ http_status: 418 })).toBe(false);
    expect(p.shouldRetry({ kind: "timeout" })).toBe(true);
    expect(p.shouldRetry({ http_status: 503 })).toBe(true);
  });

  it("retryable:false 仍是否决;reset_deadline 远期否决仍在前", () => {
    const p = policy("timeout,connection,429,500,502,503,504");
    expect(p.shouldRetry({ kind: "rate_limit", retryable: false })).toBe(false);
    const now = 1_000_000;
    expect(
      p.shouldRetry({ kind: "rate_limit", reset_deadline: now + 1000 }, now),
    ).toBe(false);
  });
});

describe("rateLimitDelayFor:429 退避 ≥ 实测 p50 39.7s(§2.7)", () => {
  it("常量本身满足 ≥ p50(依据写死在 backoff.ts 的注释里)", () => {
    expect(RATE_LIMIT_BACKOFF_FLOOR_S).toBeGreaterThanOrEqual(39.7);
    expect(RATE_LIMIT_BACKOFF_FLOOR_S).toBe(40);
    expect(RATE_LIMIT_BACKOFF_BASE_S).toBe(50);
    expect(RATE_LIMIT_BACKOFF_CAP_S).toBe(600);
  });

  it("同 rng 下断言实际延迟值:首延迟 ∈ [40,50],且 ≥ p50", () => {
    // 断言的是**实际延迟值**而不是「有重试」——用户原话。
    for (const seed of [1, 7, 42]) {
      const rng = new SeededRng(seed);
      const delay = rateLimitBackoffDelay(1, 0.2, rng);
      expect(delay).toBeGreaterThanOrEqual(40);
      expect(delay).toBeLessThanOrEqual(50);
      expect(delay).toBeGreaterThanOrEqual(39.7);
    }
  });

  it("指数增长并在 600s 封顶;jitter 只向下不把它抖穿地板", () => {
    // jitter=0 → 确定性序列:50 → 100 → 200 → 400 → 600 → 600…
    expect(rateLimitBackoffDelay(1, 0)).toBe(50);
    expect(rateLimitBackoffDelay(2, 0)).toBe(100);
    expect(rateLimitBackoffDelay(3, 0)).toBe(200);
    expect(rateLimitBackoffDelay(5, 0)).toBe(600);
    expect(rateLimitBackoffDelay(9, 0)).toBe(600);
    // 抖动拉满也不许跌破地板(否则用户调 jitter_ratio 就能把它抖回白撞区)。
    expect(rateLimitBackoffDelay(1, 1)).toBeGreaterThanOrEqual(40);
    // jitter 只向下:≤ 无抖动值。
    const jittered = rateLimitBackoffDelay(2, 0.2, new SeededRng(3));
    expect(jittered).toBeLessThanOrEqual(100);
    expect(jittered).toBeGreaterThanOrEqual(80);
  });

  it("RetryPolicy.rateLimitDelayFor 用 rng 缺省源也没问题(非零且 ≥ 地板)", () => {
    const p = policy(USER_LEGACY_CODES);
    const d = p.rateLimitDelayFor(1);
    expect(Number.isFinite(d)).toBe(true);
    expect(d).toBeGreaterThanOrEqual(40);
    expect(d).toBeLessThanOrEqual(50);
  });
});

describe("5xx / timeout 退避行为不变(429 特例不扩散)", () => {
  it("delayFor 仍是 base 1.5 → 3 → 6 → 12 → 24 的全局序列", () => {
    const p = policy(USER_LEGACY_CODES, 0); // jitter=0 便于断言精确值
    expect(p.delayFor(1)).toBe(1.5);
    expect(p.delayFor(2)).toBe(3);
    expect(p.delayFor(3)).toBe(6);
    expect(p.delayFor(4)).toBe(12);
    expect(p.delayFor(5)).toBe(24);
    expect(p.delayFor(6)).toBe(24); // cap=24 封顶
  });

  it("delayFor 与 rateLimitDelayFor 是两条序列,互不改写", () => {
    const p = policy(USER_LEGACY_CODES, 0);
    // 同一个 attempt=1:5xx 1.5s,429 50s —— 刻意分开。
    expect(p.delayFor(1)).toBe(1.5);
    expect(p.rateLimitDelayFor(1)).toBe(50);
  });
});

describe("429 等待参数可见化(2026-12-15 用户定案:避免黑盒)", () => {
  it("零配置:三个设置缺省 == 旧常量,序列逐字不变", () => {
    const params = rateLimitBackoffParams(emptyRepo());
    expect(params).toEqual({
      floorS: RATE_LIMIT_BACKOFF_FLOOR_S,
      baseS: RATE_LIMIT_BACKOFF_BASE_S,
      capS: RATE_LIMIT_BACKOFF_CAP_S,
      factor: RATE_LIMIT_BACKOFF_FACTOR,
    });
    // 与老调用方(不传 params)的默认序列逐字一致。
    for (const attempt of [1, 2, 3, 5, 9]) {
      expect(rateLimitBackoffDelay(attempt, 0, undefined, params)).toBe(
        rateLimitBackoffDelay(attempt, 0),
      );
    }
    const p = RetryPolicy.of(emptyRepo(), { abstract: false });
    expect(p.rateLimit).toEqual(params);
    // RetryPolicy.of 用默认 jitter=0.2,首延迟被抖动到 [40,50] 区间(确定性断言用上面的 jitter=0)。
    const d = p.rateLimitDelayFor(1);
    expect(d).toBeGreaterThanOrEqual(RATE_LIMIT_BACKOFF_FLOOR_S);
    expect(d).toBeLessThanOrEqual(RATE_LIMIT_BACKOFF_BASE_S);
  });

  it("设了值:rateLimitBackoffDelay 用新 floor/base/cap", () => {
    const repo = emptyRepo();
    repo.setSetting("retry.rate_limit_floor_s", "12");
    repo.setSetting("retry.rate_limit_base_s", "15");
    repo.setSetting("retry.rate_limit_cap_s", "30");
    const params = rateLimitBackoffParams(repo);
    expect(params).toEqual({ floorS: 12, baseS: 15, capS: 30, factor: 2 });
    expect(rateLimitBackoffDelay(1, 0, undefined, params)).toBe(15);
    expect(rateLimitBackoffDelay(2, 0, undefined, params)).toBe(30); // cap
    // 抖动拉满也不跌破自定义地板(jitter=1 时 raw 的取值区间是 [0, base])。
    expect(rateLimitBackoffDelay(1, 1, undefined, params)).toBeGreaterThanOrEqual(12);
    // RetryPolicy.of 走同一份设置(默认 jitter 会向下抖,落在 [floor,base] 区间)。
    const p = RetryPolicy.of(repo, { abstract: false });
    const d = p.rateLimitDelayFor(1);
    expect(d).toBeGreaterThanOrEqual(12);
    expect(d).toBeLessThanOrEqual(15);
  });

  it("坏值写回缺省(与 retrySetting 同口径),floor 调大照样生效", () => {
    const repo = emptyRepo();
    repo.setSetting("retry.rate_limit_floor_s", "abc");
    const params = rateLimitBackoffParams(repo);
    expect(params.floorS).toBe(RATE_LIMIT_BACKOFF_FLOOR_S);
    expect(repo.getSetting("retry.rate_limit_floor_s")).toBe(String(RATE_LIMIT_BACKOFF_FLOOR_S));
    // floor 调到 90 > 总预算 60 时,等待会被预算闸挡掉(网关侧判定)——
    // 这里只验证设置值本身被如实读出,预算闸的现有单测不动。
    repo.setSetting("retry.rate_limit_floor_s", "90");
    expect(rateLimitBackoffParams(repo).floorS).toBe(90);
  });
});
