/**
 * RateLimit(429) 可重试与等待语义单测。
 *
 * ## 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」
 *
 * 旧的 429 专用退避序列(40s 地板 + floor/base/cap/factor 四项设置)已**整段删除**:
 * - 429 的**等待间隔** = 规则 `action.cooldown` 秒数(规则命中即终审,见
 *   `src/gateway-upstream-errors.ts` 的 direct+RateLimit 分支);
 * - 没配规则 ⇒ 走**通用退避** `RetryPolicy.delayFor`(base/factor/cap 与 5xx 同一条);
 * - 429 是否可重试仍由 `retry.codes` 码表决定(「填了 429 才重试 429」)。
 *
 * 本文件锁住:
 * 1. 429 由码表决定可重试(默认码表含 429 ⇒ 重试;删掉 ⇒ 不重试);
 * 2. `delayFor` 这条通用序列对 429 与 5xx 一致(不再有两套序列);
 * 3. 429 的专用参数键已从 `RETRY_DEFAULTS` 移除(死开关不留)。
 */

import { describe, expect, it } from "vitest";
import { RETRY_DEFAULTS, RetryPolicy } from "./backoff.js";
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
    // 默认 DEFAULT_CODES 含 429 ⇒ 码表判定下 429 仍可重试。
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

  it("retryable:false 仍是否决;reset_deadline 不再参与裁决(2026-12-17 定案移除「到期前最少提前」机制)", () => {
    const p = policy("timeout,connection,429,500,502,503,504");
    expect(p.shouldRetry({ kind: "rate_limit", retryable: false })).toBe(false);
    const now = 1_000_000;
    // 原先 `reset_deadline > now + 60s` 会否决「即将复位」的重试;该机制与其
    // 设置项 `retry.reset_deadline_min_lead_s` 已按用户 2026-12-17 定案删除 ——
    // 现在只按码表裁决:429 在白名单里,远期 reset_deadline 也不再否决。
    expect(
      p.shouldRetry({ kind: "rate_limit", reset_deadline: now + 1000 }, now),
    ).toBe(true);
  });
});

describe("429 等待走通用退避序列(2026-12-16 定案:专用序列已删)", () => {
  it("delayFor 仍是 base 1.5 → 3 → 6 → 12 → 24 的全局序列", () => {
    const p = policy(USER_LEGACY_CODES, 0); // jitter=0 便于断言精确值
    expect(p.delayFor(1)).toBe(1.5);
    expect(p.delayFor(2)).toBe(3);
    expect(p.delayFor(3)).toBe(6);
    expect(p.delayFor(4)).toBe(12);
    expect(p.delayFor(5)).toBe(24);
    expect(p.delayFor(6)).toBe(24); // cap=24 封顶
  });

  it("429 不再有专用序列:RetryPolicy 上没有 rateLimitDelayFor / rateLimit 字段", () => {
    const p = policy(USER_LEGACY_CODES, 0);
    // 删掉专用序列后,429 与 5xx 共用 delayFor 一条序列(这正是用户
    // 「仅按我提供的配置方法,按设定间隔重试」的直接后果)。
    expect("rateLimitDelayFor" in p).toBe(false);
    expect("rateLimit" in p).toBe(false);
  });

  it("429 的专用参数键已从 RETRY_DEFAULTS 移除(死开关不留)", () => {
    for (const key of [
      "retry.rate_limit_floor_s",
      "retry.rate_limit_base_s",
      "retry.rate_limit_cap_s",
      "retry.rate_limit_factor",
    ]) {
      expect(key in RETRY_DEFAULTS).toBe(false);
    }
  });

  it("RetryPolicy.of 零配置:base/因子/cap 走缺省(429 的等待 = 1/1.5s 起步的通用序列)", () => {
    const p = RetryPolicy.of(emptyRepo(), { abstract: false });
    // 默认 base=1.0 / factor=2 / cap=15(jitter 0.2 只向下) ⇒ 首延迟 ∈ [0.8,1.0]。
    const d = p.delayFor(1);
    expect(d).toBeGreaterThanOrEqual(0.8);
    expect(d).toBeLessThanOrEqual(1.0);
  });
});
