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
  RetryPolicy,
  SeededRng,
  rateLimitBackoffDelay,
} from "./backoff.js";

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

describe("RetryPolicy.shouldRetry:429 恒可重试(§2.7)", () => {
  it("用户库值缺 429 的旧白名单下,限流仍然可重试", () => {
    // ⚠️ 回归点:2026-12-15 实测——用户库 `retry.codes` 是
    // `timeout,connection,500,502,503,504`(不含 429),直连 429 因此一次都
    // 不重试,弹回 DSH 后 2~10s 连打 6 次。
    const p = policy(USER_LEGACY_CODES);
    // kind=rate_limit 走 kind 判据。
    expect(p.shouldRetry({ kind: "rate_limit" })).toBe(true);
    // 状态码兜底(裸对象调用方没有 kind 时)。
    expect(p.shouldRetry({ http_status: 429 })).toBe(true);
    expect(p.shouldRetry({ status_code: 429 })).toBe(true);
  });

  it("其它错误族的白名单语义保持不变(429 的特例不外溢)", () => {
    const p = policy(USER_LEGACY_CODES);
    expect(p.shouldRetry({ kind: "weird" })).toBe(false);
    expect(p.shouldRetry({ http_status: 418 })).toBe(false);
    // 在名单里的仍旧可重试。
    expect(p.shouldRetry({ kind: "timeout" })).toBe(true);
    expect(p.shouldRetry({ http_status: 503 })).toBe(true);
  });

  it("retryable:false 仍是否决(429 也一样);reset_deadline 远期否决仍在前", () => {
    const p = policy(USER_LEGACY_CODES);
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
