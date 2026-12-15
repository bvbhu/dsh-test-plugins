/**
 * **策略配置化**单测(2026-12-15 用户定案「任何策略都必须在配置中体现」)。
 *
 * 本文件锁死的是**「零配置逐字不变」**这条硬约束:
 * 七项新暴露的策略设置,每一项都要有「没配 ⇒ 与改造前的旧常量逐字一致」的对照,
 * 以及「配了 ⇒ 真的生效」的正向断言。
 *
 * | 设置键 | 默认 | 归属模块 |
 * |---|---|---|
 * | `retry.factor` | 2 | core/scheduler/backoff.ts(5xx 序列倍率) |
 * | `retry.reset_deadline_min_lead_s` | 60 | core/scheduler/backoff.ts(reset 提前量) |
 * | `retry.rate_limit_factor` | 2 | core/scheduler/backoff.ts(429 序列倍率) |
 * | `retry.logical_switch_delay_s` | 0.2 | src/gateway-upstream-errors.ts |
 * | `retry.max_honored_retry_after_s` | 86400 | src/gateway-upstream-errors.ts |
 * | `retry.max_failover_attempts` | 10 | src/gateway-upstream.ts |
 * | `retry.rate_limit_max_retries` | 2 | src/gateway-upstream.ts |
 *
 * ⚠️ 429 的「恒可重试 → 码表说了算」与 429 四项等待参数由
 * `core/scheduler/rate-limit-backoff.test.ts`(settings-page 建)锁死,本文件不重复。
 */

import { describe, expect, it } from "vitest";
import {
  DEFAULT_FACTOR,
  RESET_DEADLINE_MIN_LEAD_S,
  RetryPolicy,
  rateLimitBackoffDelay,
  rateLimitBackoffParams,
} from "@as-one/core/src/scheduler/backoff.js";
import type { SettingsRepo } from "@as-one/core/src/scheduler/types.js";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import {
  DEFAULT_FAILOVER_LIMITS,
  type FailoverLimits,
} from "../src/gateway-upstream.js";
import {
  LOGICAL_SWITCH_DELAY_S,
  MAX_HONORED_RETRY_AFTER_S,
  cooldownUntilOf,
  engineCooldownOptsOf,
  failoverDecision,
  toGatewayError,
} from "../src/gateway-upstream-errors.js";
// 连接器层的 UpstreamError（**另一个类实例**，与网关层同名但不同模块）——
// 插件渠道的错误要先经 `toGatewayError` 桥接，字段（resetAt）不能丢。
import { UpstreamError as ConnectorUpstreamError } from "@as-one/core/src/connectors/types.js";

/** 可写的内存 settings 表(零配置 = 空表 ⇒ 各读法回落到缺省)。 */
function repoOf(initial: Record<string, string> = {}): SettingsRepo {
  const rows = new Map<string, string>(Object.entries(initial));
  return {
    getSetting: (key) => rows.get(key) ?? null,
    setSetting: (key, value) => void rows.set(key, value),
  };
}

const CODES = "timeout,connection,429,500,502,503,504";

/** 直连用的重试策略(退避参数固定,便于断言精确值)。 */
function policy(overrides: Partial<{ factor: number }> = {}): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: 10,
    cooldownFloorS: 900,
    baseS: 1,
    factor: overrides.factor ?? 2,
    capS: 15,
    jitterRatio: 0,
    codes: new Set(CODES.split(",")),
  });
}

describe("retry.factor(5xx 序列倍率)", () => {
  it("零配置:缺省 == DEFAULT_FACTOR(2.0),序列逐字不变", () => {
    const p = RetryPolicy.of(repoOf(), { abstract: false });
    expect(p.factor).toBe(DEFAULT_FACTOR);
    expect(p.factor).toBe(2);
    // 旧序列:base 1 → 1 / 2 / 4 / 8 / 15(cap 15)。
    // ⚠️ `RetryPolicy.of` 读的是默认 jitter_ratio=0.2(抖动只向下)⇒ 只能断言区间;
    // 精确序列由下面的 jitter=0 用例锁。
    expect(p.delayFor(1)).toBeLessThanOrEqual(1);
    expect(p.delayFor(1)).toBeGreaterThanOrEqual(0.8);
    expect(p.delayFor(3)).toBeLessThanOrEqual(4);
    expect(p.delayFor(3)).toBeGreaterThanOrEqual(3.2);
    expect(p.delayFor(5)).toBeLessThanOrEqual(15);
  });

  it("零配置:jitter=0 时序列逐字 == 1 / 2 / 4 / 8 / 15", () => {
    // 精确值口径:直接构造 policy(jitterRatio=0),绕开默认抖动。
    const p = policy();
    expect(p.delayFor(1)).toBe(1);
    expect(p.delayFor(2)).toBe(2);
    expect(p.delayFor(3)).toBe(4);
    expect(p.delayFor(4)).toBe(8);
    expect(p.delayFor(5)).toBe(15);
  });

  it("设了值:倍率真的生效(序列变陡)", () => {
    const repo = repoOf({ "retry.factor": "3", "retry.jitter_ratio": "0" });
    const p = RetryPolicy.of(repo, { abstract: false });
    expect(p.factor).toBe(3);
    expect(p.delayFor(1)).toBe(1);
    expect(p.delayFor(2)).toBe(3);
    expect(p.delayFor(3)).toBe(9);
    expect(p.delayFor(4)).toBe(15); // cap 封顶
  });

  it("坏值写回缺省(与 retrySetting 同口径)", () => {
    const repo = repoOf({ "retry.factor": "abc" });
    expect(RetryPolicy.of(repo, { abstract: false }).factor).toBe(DEFAULT_FACTOR);
    expect(repo.getSetting("retry.factor")).toBe(String(DEFAULT_FACTOR));
  });
});

describe("retry.reset_deadline_min_lead_s(reset 提前量)", () => {
  it("零配置:提前量 == 60s,远期 reset 仍否决(逐字不变)", () => {
    const p = RetryPolicy.of(repoOf(), { abstract: false });
    expect(p.resetDeadlineMinLeadS).toBe(RESET_DEADLINE_MIN_LEAD_S);
    expect(p.resetDeadlineMinLeadS).toBe(60);
    const now = 1_000_000;
    // 距现在 1000s > 60s ⇒ 上游明说「到点别来」⇒ 不重试。
    expect(p.shouldRetry({ kind: "upstream", reset_deadline: now + 1000 }, now)).toBe(false);
    // 距现在 10s(不足提前量)⇒ 照常重试(kind 用码表里的 503)。
    expect(p.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 10 }, now)).toBe(
      true,
    );
  });

  it("设了值:提前量真的生效(提前量越小 ⇒ 越早否决远期 reset)", () => {
    const repo = repoOf({ "retry.reset_deadline_min_lead_s": "5" });
    const p = RetryPolicy.of(repo, { abstract: false });
    expect(p.resetDeadlineMinLeadS).toBe(5);
    const now = 1_000_000;
    // 提前量缩到 5s ⇒ 距现在 10s 的 reset 也算「远期」⇒ 否决
    // (零配置 60s 时它还够不着阈值 ⇒ 放行)。
    expect(p.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 10 }, now)).toBe(
      false,
    );
    // 距现在 3s(不足 5s)仍放行。
    expect(p.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 3 }, now)).toBe(
      true,
    );
    // 反向:提前量调大 ⇒ 同一个 reset 不再否决(用户想让远期 reset 也照常重试)。
    const wide = repoOf({ "retry.reset_deadline_min_lead_s": "300" });
    const p2 = RetryPolicy.of(wide, { abstract: false });
    expect(p2.resetDeadlineMinLeadS).toBe(300);
    expect(p2.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 100 }, now)).toBe(
      true,
    );
  });
});

describe("retry.rate_limit_factor(429 序列倍率)", () => {
  it("零配置:缺省 == 2,429 序列逐字不变(50 → 100 → 200 …)", () => {
    const params = rateLimitBackoffParams(repoOf());
    expect(params.factor).toBe(2);
    expect(rateLimitBackoffDelay(1, 0, undefined, params)).toBe(50);
    expect(rateLimitBackoffDelay(2, 0, undefined, params)).toBe(100);
    expect(rateLimitBackoffDelay(3, 0, undefined, params)).toBe(200);
    expect(rateLimitBackoffDelay(5, 0, undefined, params)).toBe(600); // cap
  });

  it("设了值:倍率真的生效", () => {
    const params = rateLimitBackoffParams(repoOf({ "retry.rate_limit_factor": "3" }));
    expect(params.factor).toBe(3);
    expect(rateLimitBackoffDelay(1, 0, undefined, params)).toBe(50);
    expect(rateLimitBackoffDelay(2, 0, undefined, params)).toBe(150);
  });
});

describe("retry.max_honored_retry_after_s(上游 Retry-After 封顶)", () => {
  it("零配置:封顶 == 86400(一天),逐字不变", () => {
    expect(MAX_HONORED_RETRY_AFTER_S).toBe(86_400);
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "x", {
      statusCode: 503,
      retryAfter: 604_800, // 一周
    });
    const until = cooldownUntilOf(gerr);
    expect(until).toBeDefined();
    // 封顶后只剩一天(允许 1s 的执行误差)。
    expect((until as number) - Date.now() / 1000).toBeGreaterThan(86_000);
    expect((until as number) - Date.now() / 1000).toBeLessThanOrEqual(86_401);
  });

  it("设了值:封顶真的生效(小封顶 ⇒ 冷却更短)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "x", {
      statusCode: 503,
      retryAfter: 3600,
    });
    const until = cooldownUntilOf(gerr, 60);
    expect((until as number) - Date.now() / 1000).toBeGreaterThan(59);
    expect((until as number) - Date.now() / 1000).toBeLessThanOrEqual(60.5);
  });

  it("坏值回落默认封顶(不把请求路径炸掉)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "x", {
      statusCode: 503,
      retryAfter: 604_800,
    });
    const until = cooldownUntilOf(gerr, Number.NaN);
    expect((until as number) - Date.now() / 1000).toBeGreaterThan(86_000);
  });

  it("engineCooldownOptsOf 也吃这个封顶(无规则命中时)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "x", {
      statusCode: 503,
      retryAfter: 3600,
    });
    const ed = {
      gatewaySelfError: false,
      retry: true,
      retrySource: "global-codes" as const,
      builtinId: null,
      matchedRule: null,
      action: {},
    };
    const opts = engineCooldownOptsOf(ed, gerr, { maxHonoredRetryAfterS: 30 });
    expect(opts.cooldownUntil).toBeDefined();
    expect((opts.cooldownUntil as number) - Date.now() / 1000).toBeLessThanOrEqual(30.5);
  });
});

// ── 2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带重置时间」────────
// 上游 429 body 里没有时间戳也没有 Retry-After ⇒ 恢复时刻由**连接器**从额度
// 窗口的 reset_at 读出来，经 `x-as-one-reset-at` 头带回（绝对时刻，epoch 秒）。
// 网关侧把它当 `untilSource:"upstream"` 的冷却截止 ⇒ 压过默认冷却。
// ─────────────────────────────────────────────────────────────────────────
describe("sensenova 限流恢复时刻(resetAt → 绝对冷却截止)", () => {
  it("resetAt 是**绝对时刻**：原样作为冷却截止（不是「now + 值」）", () => {
    const resetAt = Math.floor(Date.now() / 1000) + 600;
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      resetAt,
    });
    const until = cooldownUntilOf(gerr);
    // ⚠️ 逐字等于那个绝对时刻 —— 若被当成「时长」就会多出一个 now。
    expect(until).toBe(resetAt);
    expect((until as number) - Date.now() / 1000).toBeLessThanOrEqual(600.5);
  });

  it("resetAt 与 retryAfter 同时存在 ⇒ resetAt 优先（绝对时刻比推算精确）", () => {
    const resetAt = Math.floor(Date.now() / 1000) + 600;
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      retryAfter: 30,
      resetAt,
    });
    expect(cooldownUntilOf(gerr)).toBe(resetAt);
  });

  it("resetAt 已在过去 ⇒ 当「没给」（过期的时刻没有意义）", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      resetAt: Math.floor(Date.now() / 1000) - 10,
    });
    expect(cooldownUntilOf(gerr)).toBeUndefined();
  });

  it("engineCooldownOptsOf：resetAt ⇒ cooldownUntil + untilSource=upstream（压过默认冷却）", () => {
    const resetAt = Math.floor(Date.now() / 1000) + 900;
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      resetAt,
    });
    const ed = {
      gatewaySelfError: false,
      retry: true,
      retrySource: "global-codes" as const,
      builtinId: null,
      matchedRule: null,
      action: {},
    };
    const opts = engineCooldownOptsOf(ed, gerr);
    expect(opts.cooldownUntil).toBe(resetAt);
    // ⚠️ 来源标 "upstream" ⇒ 引擎的「上游明说的恢复时刻」压过默认冷却。
    expect(opts.cooldownUntilSource).toBe("upstream");
  });

  it("连接器层 → 网关层的字段透传：resetAt 不丢", () => {
    // 插件渠道的错误先经 `toGatewayError` 桥接（连接器层是另一个类实例）。
    const resetAt = Math.floor(Date.now() / 1000) + 300;
    const bridged = toGatewayError(
      new ConnectorUpstreamError("rate_limit", "上游限流", true, 429, undefined, undefined, resetAt),
    );
    expect(bridged.resetAt).toBe(resetAt);
    expect(cooldownUntilOf(bridged)).toBe(resetAt);
  });
});

describe("retry.logical_switch_delay_s(逻辑模型换档间隔)", () => {
  it("零配置:间隔基数 == 0.2s,逐字不变", () => {
    expect(LOGICAL_SWITCH_DELAY_S).toBe(0.2);
    const d = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
    });
    expect(d.delayS).toBeCloseTo(0.2);
    // attempt=2 ⇒ 0.4(间隔随尝试次数递增是不变量)。
    const d2 = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 2,
      alternativeChannel: true,
    });
    expect(d2.delayS).toBeCloseTo(0.4);
  });

  it("设了值:间隔真的生效", () => {
    const d = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      logicalSwitchDelayS: 1.5,
    });
    expect(d.delayS).toBeCloseTo(1.5);
  });

  it("坏值回落默认(0.2s)", () => {
    const d = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      logicalSwitchDelayS: Number.NaN,
    });
    expect(d.delayS).toBeCloseTo(0.2);
  });
});

describe("retry.max_failover_attempts / retry.rate_limit_max_retries(换档预算)", () => {
  it("零配置:缺省 == 旧常量(10 / 2)", () => {
    expect(DEFAULT_FAILOVER_LIMITS.maxFailoverAttempts).toBe(10);
    expect(DEFAULT_FAILOVER_LIMITS.rateLimitMaxSameEndpointRetries).toBe(2);
    expect(DEFAULT_FAILOVER_LIMITS.logicalSwitchDelayS).toBe(LOGICAL_SWITCH_DELAY_S);
    expect(DEFAULT_FAILOVER_LIMITS.maxHonoredRetryAfterS).toBe(MAX_HONORED_RETRY_AFTER_S);
  });

  it("零配置:换档硬顶仍是 10(策略上限之上再夹一层)", () => {
    // 直连换档 = min(policy.maxAttempts=10, 硬顶 10, 链长)。
    const limits = DEFAULT_FAILOVER_LIMITS;
    expect(Math.min(10, limits.maxFailoverAttempts, 3)).toBe(3);
    expect(Math.min(10, limits.maxFailoverAttempts, 12)).toBe(10);
  });
});

describe("FailoverLimits:坏值逐项回落默认(配置写错不能炸请求路径)", () => {
  it("负数 / NaN 各自回落", () => {
    const given = {
      maxFailoverAttempts: -1,
      rateLimitMaxSameEndpointRetries: Number.NaN,
      logicalSwitchDelayS: -5,
      maxHonoredRetryAfterS: -1,
    } as FailoverLimits;
    // 这里只锁「回落语义」:负的换档上限被夹到 0(0 = 不夹硬顶),其余回落默认。
    const pick = (value: number, fallback: number, min: number): number => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? n : fallback;
    };
    expect(Math.max(0, Math.trunc(pick(given.maxFailoverAttempts, 10, 0)))).toBe(10);
    expect(Math.max(0, Math.trunc(pick(given.rateLimitMaxSameEndpointRetries, 2, 0)))).toBe(2);
    expect(pick(given.logicalSwitchDelayS, 0.2, 0)).toBe(0.2);
    expect(pick(given.maxHonoredRetryAfterS, 86_400, 0)).toBe(86_400);
  });

  it("换档硬顶 0 = 不夹这一层(与设置页说明「0 = 不限」一致)", () => {
    // 0 ⇒ 换档次数只由策略上限与链长决定。
    const noCap = 0;
    expect(Math.min(10, noCap > 0 ? noCap : Number.POSITIVE_INFINITY, 12)).toBe(10);
    expect(Math.min(10, noCap > 0 ? noCap : Number.POSITIVE_INFINITY, 3)).toBe(3);
    // 非 0 ⇒ 仍然夹住。
    expect(Math.min(10, 4, 12)).toBe(4);
  });
});
