/**
 * 本机侧断网(2026-12-22 用户定案)的换档/冷却回归测试。
 *
 * 断网时「不换模型,直接返回 dsh 处理」;但普通 502 / ECONNRESET 必须照常
 * 换档 —— 护栏用例锁住这条边界,避免把正常的瞬时故障一起废掉。
 *
 * 全部为纯函数测试,不发网络、不读 DB。
 */

import { describe, expect, it } from "vitest";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import { DEFAULT_CODES, RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import {
  decideRetry,
  parseProviderRetryPolicies,
  type RetryDecision,
} from "@as-one/core/src/scheduler/retry-policy.js";
import {
  engineCooldownOptsOf,
  failoverDecision,
  isLocalNetworkFailure,
  providerDecisionOf,
  resetAtFromRawJson,
  toGatewayError,
} from "./gateway-upstream-errors.js";

const TLS_DISCONNECT = "Client network socket disconnected before secure TLS connection was established";

function policy(): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: 10,
    cooldownFloorS: 900,
    baseS: 1,
    factor: 2,
    capS: 15,
    jitterRatio: 0,
    codes: new Set(DEFAULT_CODES.split(",")),
  });
}

function connectionError(detail: string): UpstreamError {
  return new UpstreamError(UpstreamErrorKind.Connection, detail, { statusCode: 502 });
}

function decision(direct: boolean): { allowed: boolean; delayS: number } {
  return failoverDecision({
    gerr: connectionError(TLS_DISCONNECT),
    provider: "some-provider",
    direct,
    policy: policy(),
    attempt: 1,
    alternativeChannel: true,
  });
}

/** 构造「用户规则命中且要求长冷却」的引擎裁决,验证硬闸压过用户规则。 */
function longCooldownDecision(detail: string): RetryDecision {
  const policies = parseProviderRetryPolicies(
    JSON.stringify([
      {
        provider: "some-provider",
        rules: [{ match: { message: ".*" }, action: { retry: true, cooldown: "long" } }],
      },
    ]),
  );
  if (policies.length === 0) throw new Error("测试策略解析失败: no policies");
  return decideRetry(
    {
      provider: "some-provider",
      kind: UpstreamErrorKind.Connection,
      status: 502,
      detail,
    },
    { policies },
  );
}

describe("isLocalNetworkFailure(本机断网判据)", () => {
  it("命中 TLS 握手断连、网络不可达、DNS 解析失败(大小写不敏感)", () => {
    for (const detail of [
      TLS_DISCONNECT,
      "client network socket disconnected before secure tls connection was established",
      "connect ENETUNREACH 10.0.0.1:443",
      "connect ENETDOWN 10.0.0.1:443",
      "connect EHOSTUNREACH 10.0.0.1:443",
      "getaddrinfo EAI_AGAIN api.x.com",
      "getaddrinfo ENOTFOUND api.x.com",
    ]) {
      expect(isLocalNetworkFailure({ detail }), detail).toBe(true);
    }
  });

  it("不认 ECONNRESET / UND_ERR_SOCKET / 普通上游错误(远端也可能造成)", () => {
    for (const detail of [
      "read ECONNRESET",
      "UND_ERR_SOCKET: socket hang up",
      "502 upstream error",
      "upstream timeout",
    ]) {
      expect(isLocalNetworkFailure({ detail }), detail).toBe(false);
    }
  });
});

describe("failoverDecision 的本机断网硬闸", () => {
  it("TLS 握手断连:直连与逻辑模型都不换档", () => {
    expect(decision(true)).toEqual({ allowed: false, delayS: 0 });
    expect(decision(false)).toEqual({ allowed: false, delayS: 0 });
  });

  it("connect ENETUNREACH / getaddrinfo EAI_AGAIN 都不换档", () => {
    for (const detail of ["connect ENETUNREACH 10.0.0.1:443", "getaddrinfo EAI_AGAIN api.x.com"]) {
      const gerr = connectionError(detail);
      for (const direct of [true, false]) {
        const d = failoverDecision({
          gerr,
          provider: "some-provider",
          direct,
          policy: policy(),
          attempt: 1,
          alternativeChannel: true,
        });
        expect(d, `${detail} direct=${direct}`).toEqual({ allowed: false, delayS: 0 });
      }
    }
  });

  it("硬闸压过显式 retry:true 的用户规则", () => {
    const gerr = connectionError(TLS_DISCONNECT);
    const d = failoverDecision({
      gerr,
      provider: "some-provider",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: longCooldownDecision(TLS_DISCONNECT),
    });
    expect(d).toEqual({ allowed: false, delayS: 0 });
  });

  it("回归护栏:普通 502 与 ECONNRESET 仍然 allowed:true", () => {
    for (const detail of ["502 upstream error", "read ECONNRESET"]) {
      const gerr = connectionError(detail);
      const direct = failoverDecision({
        gerr,
        provider: "some-provider",
        direct: true,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
      });
      const member = failoverDecision({
        gerr,
        provider: "some-provider",
        direct: false,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
      });
      expect(direct.allowed, `${detail} direct`).toBe(true);
      expect(member.allowed, `${detail} member`).toBe(true);
    }
  });
});

describe("engineCooldownOptsOf 的本机断网闸", () => {
  it("断网 ⇒ cooldown:none,即使规则裁决了 long", () => {
    const gerr = connectionError(TLS_DISCONNECT);
    const ed = longCooldownDecision(TLS_DISCONNECT);
    expect(ed.matchedRule).not.toBeNull();
    expect(ed.action.cooldown).toBe("long");
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({ cooldown: "none" });
  });

  it("普通 5xx 仍按原口径:规则裁决的 cooldown 不被吞掉", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "503 service unavailable", {
      statusCode: 503,
    });
    const ed = longCooldownDecision(gerr.detail);
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({ cooldown: "long" });
  });
});

describe("toGatewayError 保留断网原文", () => {
  it("TLS 断连错误仍归 Connection/502,detail 逐字保留", () => {
    const cause = Object.assign(new Error(TLS_DISCONNECT), { code: "ECONNRESET" });
    const wrapped = new Error("fetch failed", { cause });
    const gerr = toGatewayError(wrapped);
    expect(gerr.kind).toBe(UpstreamErrorKind.Connection);
    expect(gerr.statusCode).toBe(502);
    expect(gerr.detail).toBe(TLS_DISCONNECT);
    expect(isLocalNetworkFailure(gerr)).toBe(true);
  });

  it("ENETUNREACH 归 Connection 且保留 cause 原文(否则硬闸看不到真因)", () => {
    const cause = Object.assign(new Error("connect ENETUNREACH 10.0.0.1:443"), {
      code: "ENETUNREACH",
    });
    const wrapped = new Error("fetch failed", { cause });
    const gerr = toGatewayError(wrapped);
    expect(gerr.kind).toBe(UpstreamErrorKind.Connection);
    expect(gerr.detail).toBe("connect ENETUNREACH 10.0.0.1:443");
    expect(isLocalNetworkFailure(gerr)).toBe(true);
  });

  it("providerDecisionOf 仍能按 detail 交给断网硬闸", () => {
    const gerr = connectionError("getaddrinfo ENOTFOUND api.x.com");
    const ed = providerDecisionOf(gerr, "some-provider");
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({ cooldown: "none" });
  });
});

// ---------------------------------------------------------------------------
// wb-ai 6004 用量限制:按上游结构化 resetAt 精确冷却(2026-12-25 用户定案)
// ---------------------------------------------------------------------------

/** wb-ai 6004 的上游错误原件(逐字现场体)。 */
const WB_AI_6004_TEXT = JSON.stringify({
  code: 6004,
  msg:
    "usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-25 03:27:55 UTC+8, alternatively, you can switch to the other models to continue using it.",
  requestId: "1e49820cd852a2d4e03a0c6ccb8729a0",
  displayType: "LIMIT_AUTHORIZE",
  resetAt: 1798140475,
  extra: { resetAt: 1798140475 },
});

const WB_AI_6004_UNTIL = 1798140475; // 2026-12-25 03:27:55 UTC+8

/** 6004 → rate_limit + 原件。resetAt 顶层字段可缺省(extra 里也有)。 */
function wbAi6004Error(topLevelResetAt?: number): UpstreamError {
  const body = JSON.parse(WB_AI_6004_TEXT) as Record<string, unknown>;
  if (topLevelResetAt !== undefined) body.resetAt = topLevelResetAt;
  return new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
    statusCode: 429,
    raw: { text: WB_AI_6004_TEXT, json: body, status: 429 },
  });
}

/** 用户规则:6004 → retry:false + cooldownFromMessage(面板 saveSettings 落库的同款)。 */
function wbAi6004Decision(): RetryDecision {
  const policies = parseProviderRetryPolicies(
    JSON.stringify([
      {
        provider: "workbuddy-ai",
        rules: [
          {
            match: { message: "6004|usage exceeds frequency limit" },
            action: { retry: false, cooldownFromMessage: true },
          },
        ],
      },
    ]),
  );
  if (policies.length === 0) throw new Error("测试策略解析失败: no policies");
  return decideRetry(
    {
      provider: "workbuddy-ai",
      kind: UpstreamErrorKind.RateLimit,
      status: 429,
      detail: "usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-25 03:27:55 UTC+8, alternatively, you can switch to the other models to continue using it.",
    },
    { policies },
  );
}

describe("resetAtFromRawJson(结构化 resetAt 提取)", () => {
  it("顶层 resetAt / extra.resetAt 都取,>=1e9 视为 epoch 秒", () => {
    expect(resetAtFromRawJson({ text: WB_AI_6004_TEXT, json: undefined, status: 429 })).toBe(WB_AI_6004_UNTIL);
    const onlyExtra = JSON.parse(WB_AI_6004_TEXT) as Record<string, unknown>;
    delete onlyExtra.resetAt;
    expect(
      resetAtFromRawJson({ text: WB_AI_6004_TEXT, json: onlyExtra, status: 429 }),
    ).toBe(WB_AI_6004_UNTIL);
    // json 缺失时回落 raw.text 再 parse。
    expect(resetAtFromRawJson({ text: WB_AI_6004_TEXT, status: 429 })).toBe(WB_AI_6004_UNTIL);
  });

  it("过期时刻当没给;相对秒数(<1e9)不当绝对时刻;坏输入 undefined", () => {
    const rel = { code: 6004, resetAt: 1_000_000 }; // 相对秒数 → 不是绝对时刻
    expect(resetAtFromRawJson({ text: JSON.stringify(rel), json: rel, status: 429 })).toBeUndefined();
    const expired = JSON.parse(WB_AI_6004_TEXT) as Record<string, unknown>;
    expired.resetAt = 1_700_000_000; // 2023-11-14,已过去
    expect(
      resetAtFromRawJson({ text: WB_AI_6004_TEXT, json: expired, status: 429 }, 1_800_000_000),
    ).toBeUndefined();
    expect(resetAtFromRawJson(undefined)).toBeUndefined();
    expect(resetAtFromRawJson({ text: "not json", json: undefined, status: 429 })).toBeUndefined();
  });
});

describe("engineCooldownOptsOf:6004 按 resetAt 精确冷却(2026-12-25)", () => {
  it("raw.json.resetAt ⇒ 冷到 1798140475,标 upstream", () => {
    const ed = wbAi6004Decision();
    expect(ed.action.cooldownFromMessage).toBe(true);
    const opts = engineCooldownOptsOf(ed, wbAi6004Error());
    expect(opts).toEqual({ cooldownUntil: WB_AI_6004_UNTIL, cooldownUntilSource: "upstream" });
  });

  it("顶层 gerr.resetAt 已存在时与 raw.json 一致(连接器读数优先)", () => {
    const ed = wbAi6004Decision();
    const opts = engineCooldownOptsOf(ed, wbAi6004Error(WB_AI_6004_UNTIL));
    expect(opts).toEqual({ cooldownUntil: WB_AI_6004_UNTIL, cooldownUntilSource: "upstream" });
  });

  it("结构化 resetAt 缺失时回落英文文案解析(双保险)", () => {
    const policies = parseProviderRetryPolicies(
      JSON.stringify([
        {
          provider: "workbuddy-ai",
          rules: [
            {
              match: { message: "usage exceeds frequency limit" },
              action: { retry: false, cooldownFromMessage: true },
            },
          ],
        },
      ]),
    );
    const ed = decideRetry(
      {
        provider: "workbuddy-ai",
        kind: UpstreamErrorKind.RateLimit,
        status: 429,
        detail: "usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-25 03:27:55 UTC+8, alternatively, you can switch to the other models to continue using it.",
      },
      { policies },
    );
    // 原件里没有结构化 resetAt → 走英文文案解析,同值。
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      raw: {
        text: JSON.stringify({ code: 6004, msg: "usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-25 03:27:55 UTC+8, alternatively, you can switch to the other models to continue using it." }),
        json: { code: 6004, msg: "usage exceeds frequency limit, but don't worry, your usage will reset at 2026-12-25 03:27:55 UTC+8, alternatively, you can switch to the other models to continue using it." },
        status: 429,
      },
    });
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({
      cooldownUntil: WB_AI_6004_UNTIL,
      cooldownUntilSource: "upstream",
    });
  });

  it("retry:false 规则 ⇒ failoverDecision 不重试(直连路径)", () => {
    const ed = wbAi6004Decision();
    const d = failoverDecision({
      gerr: wbAi6004Error(),
      provider: "workbuddy-ai",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: false,
      engineDecision: ed,
    });
    // 规则终审 retry:false ⇒ 不换档(不重试、不换端点)。
    expect(d.allowed).toBe(false);
  });
});
