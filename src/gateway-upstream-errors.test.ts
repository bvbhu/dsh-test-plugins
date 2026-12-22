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
