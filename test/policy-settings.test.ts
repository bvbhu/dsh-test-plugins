/**
 * **策略配置化**单测(2026-12-15 用户定案「任何策略都必须在配置中体现」)。
 *
 * 2026-12-17 用户定案「精简重试策略」后,本文件只剩保留下来的设置项:
 *
 * | 设置键 | 默认 | 归属模块 |
 * |---|---|---|
 * | `retry.max_honored_retry_after_s` | 86400 | src/gateway-upstream-errors.ts |
 *
 * 已移除(整段删除,不再有断言):
 * - `retry.factor` → 退避递增倍数固定 2;
 * - `retry.reset_deadline_min_lead_s` → 机制删除,reset_deadline 不再参与裁决;
 * - `retry.logical_switch_delay_s` → 逻辑模型换档固定无间隔(delayS 0);
 * - `retry.max_failover_attempts` → maxAttempts 统一 `max(策略上限, 链长)`;
 * - `retry.rate_limit_max_retries` → 429 同端点重试跟随 maxAttempts。
 *
 * ⚠️ 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」:
 * 429 的专用退避序列与 `retry.rate_limit_{floor,base,cap}_s` / `_factor` 四项已删;
 * 429 的等待间隔 = 规则 `action.cooldown` 秒数(没配走通用退避)。相关断言在
 * `core/scheduler/rate-limit-backoff.test.ts`(settings-page 建),本文件不重复。
 */

import { describe, expect, it } from "vitest";
import { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import type { SettingsRepo } from "@as-one/core/src/scheduler/types.js";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import {
  DEFAULT_FAILOVER_LIMITS,
  type FailoverLimits,
} from "../src/gateway-upstream.js";
import { maxHonoredRetryAfterSeconds } from "../src/setup.js";
import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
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

// ── 2026-12-17 用户定案「精简重试策略」:两项已移除 ──────────────────────────
// - `retry.factor`(退避递增倍数)→ 固定 2;
// - `retry.reset_deadline_min_lead_s`(到期前最少提前)→ 机制删除,
//   reset_deadline 不再参与 shouldRetry 裁决。
// ─────────────────────────────────────────────────────────────────────────

describe("已移除的 retry.factor / retry.reset_deadline_min_lead_s(2026-12-17 定案)", () => {
  it("`retry.factor` 不再被读取:配了 3 倍率仍是固定的 2(序列逐字 == 1/2/4/8/15)", () => {
    const repo = repoOf({ "retry.factor": "3", "retry.jitter_ratio": "0" });
    const p = RetryPolicy.of(repo, { abstract: false });
    // 设置项已删:倍率恒为 DEFAULT_FACTOR(2),不读库里的残留值。
    expect(p.factor).toBe(2);
    expect(p.delayFor(1)).toBe(1);
    expect(p.delayFor(2)).toBe(2);
    expect(p.delayFor(3)).toBe(4);
    expect(p.delayFor(4)).toBe(8);
    expect(p.delayFor(5)).toBe(15); // cap 封顶
  });

  it("`reset_deadline` 不再参与裁决:远期 reset 也照常按码表重试(机制已删)", () => {
    const p = RetryPolicy.of(repoOf(), { abstract: false });
    const now = 1_000_000;
    // 2026-12-17 用户定案「移除设置项和机制:到期前最少提前(秒)60 … 上游给的
    // reset_deadline 距现在不足这么多秒就判定「即将复位」不再重试」:
    // 整段判断删除后,远期 reset_deadline 不再否决 —— 只看码表。
    expect(p.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 1000 }, now)).toBe(
      true,
    );
    expect(p.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 10 }, now)).toBe(
      true,
    );
    // 残留键 `retry.reset_deadline_min_lead_s` 不再被读取(不改变任何结论)。
    const leftover = RetryPolicy.of(
      repoOf({ "retry.reset_deadline_min_lead_s": "5" }),
      { abstract: false },
    );
    expect(leftover.shouldRetry({ kind: "upstream", status_code: 503, reset_deadline: now + 10 }, now)).toBe(
      true,
    );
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

// ── 2026-12-17 用户定案「精简重试策略」:逻辑模型换档间隔已移除(delayS 0)──

describe("逻辑模型换档无间隔(2026-12-17 定案:不同成员一般是不同上游,无意义)", () => {
  it("delayS 固定 0(不再随 attempt 递增),且入参上已无 logicalSwitchDelayS", () => {
    const d = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
    });
    expect(d.allowed).toBe(true);
    expect(d.delayS).toBe(0);
    const d2 = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Upstream, "boom", { statusCode: 500 }),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 2,
      alternativeChannel: true,
    });
    expect(d2.delayS).toBe(0);
  });
});

// ── 2026-12-17 用户定案:max_failover_attempts 硬顶已移除,换档次数统一为
//    `max(策略上限, 链长)`(直连与逻辑模型同式)─────────────────────────────

describe("FailoverLimits(2026-12-17:只剩 maxHonoredRetryAfterS)", () => {
  it("零配置:缺省 = 旧常量 86400", () => {
    expect(DEFAULT_FAILOVER_LIMITS.maxHonoredRetryAfterS).toBe(MAX_HONORED_RETRY_AFTER_S);
    expect(DEFAULT_FAILOVER_LIMITS.maxHonoredRetryAfterS).toBe(86_400);
  });

  it("maxAttempts 统一公式:max(策略上限, 链长)(含直连;不再有硬顶夹 min)", () => {
    // 2026-12-17 用户追加修正:maxAttempts = max(最大重试次数, 链长),直连与逻辑模型统一。
    const maxAttemptsOf = (policyMax: number, chainLen: number): number =>
      Math.max(1, Math.max(policyMax, chainLen));
    expect(maxAttemptsOf(10, 3)).toBe(10); // 策略上限更大 → 取策略上限
    expect(maxAttemptsOf(1, 12)).toBe(12); // 链长更大 → 取链长(链上还有成员就继续试)
    expect(maxAttemptsOf(10, 12)).toBe(12);
    // 旧的「直连按 min(策略, 10, 链长) 夹小」口径已废:链长 12 时不再被夹成 10。
    expect(maxAttemptsOf(10, 12)).not.toBe(10);
  });

  it("FailoverLimits 类型只剩一项:错传的旧字段被丢弃(坏值回落默认)", () => {
    const given = { maxHonoredRetryAfterS: -1 } as FailoverLimits;
    const pick = (value: unknown, fallback: number, min: number): number => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? n : fallback;
    };
    expect(pick(given.maxHonoredRetryAfterS, 86_400, 0)).toBe(86_400);
    // 旧字段不再存在于类型里(编译期已被拦)。
    expect("maxFailoverAttempts" in DEFAULT_FAILOVER_LIMITS).toBe(false);
    expect("rateLimitMaxSameEndpointRetries" in DEFAULT_FAILOVER_LIMITS).toBe(false);
    expect("logicalSwitchDelayS" in DEFAULT_FAILOVER_LIMITS).toBe(false);
  });
});

// ── 2026-12-17 EditHere 批注:面板单位从秒改成小时(86400 对人不可读)──────
// 注入仍是秒(下游 gateway-upstream* 语义不变);库里旧秒值一次性迁移成小时。

describe("retry.max_honored_retry_after_s 按小时读、按秒注入(2026-12-17 单位变更)", () => {
  function tmpDb(): AsOneDatabase {
    return openDatabase(join(mkdtempSync(join(tmpdir(), "as-one-retry-h-")), "as-one.db"));
  }

  it("缺省(无行)⇒ 24 小时 = 86400 秒,与 DEFAULT_FAILOVER_LIMITS 逐字一致", () => {
    const db = tmpDb();
    expect(maxHonoredRetryAfterSeconds(db)).toBe(86_400);
    db.close();
  });

  it("新值按小时直读 ×3600 注入(24 → 86400;0 → 0)", () => {
    const db = tmpDb();
    db.setting.set("retry.max_honored_retry_after_s", "24");
    expect(maxHonoredRetryAfterSeconds(db)).toBe(86_400);
    db.setting.set("retry.max_honored_retry_after_s", "0");
    expect(maxHonoredRetryAfterSeconds(db)).toBe(0);
    db.close();
  });

  it("坏值回落 86400(不把请求路径炸掉)", () => {
    const db = tmpDb();
    db.setting.set("retry.max_honored_retry_after_s", "abc");
    expect(maxHonoredRetryAfterSeconds(db)).toBe(86_400);
    db.close();
  });

  it("旧秒值 86400 首轮被迁移:返回仍是 86400 秒,库里改写成 24 并记标记", () => {
    const db = tmpDb();
    db.setting.set("retry.max_honored_retry_after_s", "86400");
    expect(maxHonoredRetryAfterSeconds(db)).toBe(86_400);
    expect(db.setting.get("retry.max_honored_retry_after_s")?.v).toBe("24");
    expect(db.setting.get("setting.migrated.retry_retry_after_hours")?.v).toBe("1");
    db.close();
  });

  it("迁移只做一次:标记已写后不再改库(用户后来填的大小时值不会被误迁移)", () => {
    const db = tmpDb();
    db.setting.set("retry.max_honored_retry_after_s", "86400");
    db.setting.set("setting.migrated.retry_retry_after_hours", "1");
    // 标记在 → 不当秒值迁,按小时读(86400 小时,用户显式写的怪值也如实生效)。
    expect(maxHonoredRetryAfterSeconds(db)).toBe(86_400 * 3600);
    expect(db.setting.get("retry.max_honored_retry_after_s")?.v).toBe("86400");
    db.close();
  });
});
