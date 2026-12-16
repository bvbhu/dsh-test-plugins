/**
 * 换档判据单测 —— `failoverDecision` / `canFailoverMember`。
 *
 * ## 为什么单独一个文件
 *
 * 这两条判据决定「一次失败之后,用户的请求是**换一台机器继续**还是**直接报错**」,
 * 但它们藏在一大坨流式代码里,靠端到端测试根本覆盖不到(要造多供应商上游)。
 * 2026-11-01 用户定案:「逻辑模型内出现错误自动切换模型,失败时不报错,
 * 直接换成员模型」—— 本文件就是这条定案的规格。
 *
 * ⚠️ 断言的是**行为差异**,不是实现细节:
 * - 直连:401(`retryable=false`)不换档(同一把钥匙坏了,重试无意义);
 * - 逻辑模型:401 **换档**(下一个成员可能是另一家、另一把钥匙);
 * - 粘性供应商(sensenova)的 429:还有别家成员才换,只剩自家不换。
 */

import { describe, expect, it } from "vitest";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import { DEFAULT_CODES } from "@as-one/core/src/scheduler/backoff.js";
import {
  canFailoverMember,
  conclusionErrorOf,
  ConclusionError,
  engineCooldownOptsOf,
  failoverDecision,
  isWorkbuddyBanError,
  isWorkbuddyChannelReject,
  providerDecisionOf,
} from "../src/gateway-upstream-errors.js";
import { toLlmError } from "../src/llm-adapter.js";
import { parseProviderRetryPolicies } from "@as-one/core/src/scheduler/retry-policy.js";

/** 默认退避参数(与 RETRY_DEFAULTS 同值),只用于断言「直连仍走指数退避」。 */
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

function err(kind: string, detail = "x"): UpstreamError {
  return new UpstreamError(kind as never, detail, { statusCode: 502 });
}

describe("canFailoverMember(逻辑模型换成员)", () => {
  it("任何错误都换(2026-12-14 用户定案:逻辑模型遇到错误应先换挡/重试)", () => {
    // ⚠️ 回归点:旧实现对 bad_request / auth_challenge 判 false,于是 4xx
    // (含 402「积分不足」)直接落回 DSH,换挡链直接断掉。
    expect(canFailoverMember(err(UpstreamErrorKind.BadRequest), { provider: "trae", alternativeChannel: true })).toBe(true);
    expect(canFailoverMember(err(UpstreamErrorKind.AuthChallenge), { provider: "trae", alternativeChannel: true })).toBe(true);
    expect(canFailoverMember(err(UpstreamErrorKind.QuotaExhausted), { provider: "trae", alternativeChannel: false })).toBe(true);
  });

  it("auth(401)在逻辑模型里**要换**(下一成员可能是另一个渠道的另一把钥匙)", () => {
    expect(canFailoverMember(err(UpstreamErrorKind.Auth), { provider: "trae", alternativeChannel: false })).toBe(true);
  });

  it("粘性供应商的 429 一律换(2026-12-14 用户定案:逻辑模型内部换挡,不透传 DSH)", () => {
    const rate = err(UpstreamErrorKind.RateLimit);
    expect(canFailoverMember(rate, { provider: "sensenova", alternativeChannel: true })).toBe(true);
    // ⚠️ 回归点:只剩自家成员时**也要换** —— 旧实现返回 false,导致
    // workbuddy `code 6004` 频率限制直接抛回 DSH。alreadyTried 保证不会
    // 在同一台上打转,真正换过去的是别的成员。
    expect(canFailoverMember(rate, { provider: "sensenova", alternativeChannel: false })).toBe(true);
    expect(canFailoverMember(rate, { provider: "workbuddy", alternativeChannel: false })).toBe(true);
  });

  it("非粘性供应商的 429 一律换(它的「不换号」约定不适用于换模型)", () => {
    expect(canFailoverMember(err(UpstreamErrorKind.RateLimit), { provider: "trae", alternativeChannel: false })).toBe(true);
  });
});

describe("failoverDecision", () => {
  it("直连:仍按 RetryPolicy 白名单 + 指数退避(不受本次放宽影响)", () => {
    // 401 的 retryable 是 false → shouldRetry 否决;base=1s、attempt=1。
    const auth = failoverDecision({
      gerr: err(UpstreamErrorKind.Auth),
      provider: "trae",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
    });
    expect(auth.allowed).toBe(false);
    expect(auth.delayS).toBe(1);

    const timeout = failoverDecision({
      gerr: err(UpstreamErrorKind.Timeout),
      provider: "trae",
      direct: true,
      policy: policy(),
      attempt: 2,
      alternativeChannel: false,
    });
    expect(timeout.allowed).toBe(true);
    expect(timeout.delayS).toBe(2);
  });

  it("逻辑模型:401 换档,且间隔是短的线性递增(不拖 TTFT)", () => {
    const first = failoverDecision({
      gerr: err(UpstreamErrorKind.Auth),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: false,
    });
    expect(first.allowed).toBe(true);
    expect(first.delayS).toBeCloseTo(0.2);

    const third = failoverDecision({
      gerr: err(UpstreamErrorKind.Auth),
      provider: "trae",
      direct: false,
      policy: policy(),
      attempt: 3,
      alternativeChannel: false,
    });
    expect(third.delayS).toBeCloseTo(0.6);
  });

  it("逻辑模型:400 也换(2026-12-14 用户定案「任何错误都先换挡」)", () => {
    // ⚠️ 回归点:旧实现对 bad_request 判 false,于是 4xx(含 402「积分不足」)
    // 直接落回 DSH。链上试完仍失败时才把最后一次错误交出去。
    expect(
      failoverDecision({
        gerr: err(UpstreamErrorKind.BadRequest),
        provider: "trae",
        direct: false,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
      }).allowed,
    ).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 11140 账号级封禁:绝不重试、绝不换号、绝不换成员(2026-11-08,A2)
//
// 依据(`workbuddy2api-hub` `note_restricted` 原文):「看到 11140 立即停手,
// 解封前**严禁换号继续打同一台设备**,否则**设备指纹会连坐**」。
// 「换成员」在链上往往就是「同一渠道的另一个账号」—— 同一条雷。
// ---------------------------------------------------------------------------

/** 11140 的 error(message 由 `classify_workbuddy_error` 产出,带 `code 11140`)。 */
function ban(): UpstreamError {
  return new UpstreamError(
    UpstreamErrorKind.Auth,
    "账号存在异常行为,已被限制使用(code 11140):device restricted",
    { statusCode: 403 },
  );
}

describe("11140 封号:换档判据", () => {
  it("isWorkbuddyBanError:边界匹配,不误伤 111401 / 11128", () => {
    expect(isWorkbuddyBanError({ detail: "x code 11140 y" })).toBe(true);
    expect(isWorkbuddyBanError({ detail: `{"code":11140}` })).toBe(true);
    expect(isWorkbuddyBanError({ detail: "code 111401" })).toBe(false);
    expect(isWorkbuddyBanError({ detail: "code 11128" })).toBe(false);
  });

  it("直连:即使把 auth 加进可重试白名单,也**不换档**", () => {
    // 白名单是设置项,用户完全可以填 auth/401 —— 那时若只靠 RetryPolicy,
    // 封号处理就退化成「换个号继续打」。
    const permissive = new RetryPolicy({
      maxAttempts: 10,
      cooldownFloorS: 900,
      baseS: 1,
      factor: 2,
      capS: 15,
      jitterRatio: 0,
      codes: new Set([...DEFAULT_CODES.split(","), "auth", "401", "403"]),
    });
    expect(
      failoverDecision({
        gerr: ban(),
        provider: "workbuddy",
        direct: true,
        policy: permissive,
        attempt: 1,
        alternativeChannel: true,
      }).allowed,
    ).toBe(false);
  });

  it("逻辑模型:封号**不换成员**(哪怕还有别家渠道没试)", () => {
    expect(canFailoverMember(ban(), { provider: "workbuddy", alternativeChannel: true })).toBe(false);
    expect(
      failoverDecision({
        gerr: ban(),
        provider: "workbuddy",
        direct: false,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
      }).allowed,
    ).toBe(false);
  });

  it("普通 auth(401)不受影响:逻辑模型照旧换成员", () => {
    const plain = new UpstreamError(UpstreamErrorKind.Auth, "认证失败 — 上游:invalid token", {
      statusCode: 401,
    });
    expect(canFailoverMember(plain, { provider: "trae", alternativeChannel: true })).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// 11128 渠道校验:不换号、也**不罚账号**(2026-11-08,A3)
// ---------------------------------------------------------------------------

describe("11128 渠道校验:不罚账号", () => {
  const reject = (): UpstreamError =>
    new UpstreamError(
      UpstreamErrorKind.BadRequest,
      "被 WorkBuddy 网关的渠道校验拦截(HTTP 400 / code 11128)",
      { statusCode: 400 },
    );

  it("是渠道校验 ⇒ 端点不记失败(voidAttempt),不能把账号打进冷却", () => {
    expect(isWorkbuddyChannelReject(reject(), "workbuddy")).toBe(true);
  });

  it("只对 protocol=workbuddy 生效(别的渠道出现同样的字面量只当普通文本)", () => {
    expect(isWorkbuddyChannelReject(reject(), "openai")).toBe(false);
    expect(isWorkbuddyChannelReject(reject(), "trae")).toBe(false);
  });

  it("封号(11140)不算「渠道校验」—— 两件事不能混", () => {
    expect(isWorkbuddyChannelReject(ban(), "workbuddy")).toBe(false);
  });

  it("其它 kind 不算(限流/5xx 该罚就罚)", () => {
    const rate = new UpstreamError(UpstreamErrorKind.RateLimit, "code 11128", { statusCode: 429 });
    expect(isWorkbuddyChannelReject(rate, "workbuddy")).toBe(false);
  });
});

// ===========================================================================
// 每供应商重试策略引擎接线(2026-12-15,任务卡 docs/provider-retry-policy-task.md
// §6.1 三档合并口径)。
//
// 这组测试锁两件事:
// 1. **零配置零行为变化**(硬要求):同一批失败,带不带引擎裁决,判定逐字一致;
// 2. **规则显式裁决生效**:workrally 402 / codearts 400 的「积分不足 → 换号」
//    穿透 bad_request 族挡、6004 按消息时刻冷却、网关自造错误硬闸。
// ===========================================================================

/** 存储形状 → 解析后策略表(与 setup.ts 注入的同一条解析路径)。 */
function policiesOf(raw: unknown): ReturnType<typeof parseProviderRetryPolicies> {
  return parseProviderRetryPolicies(JSON.stringify(raw));
}

const CODES = new Set(DEFAULT_CODES.split(","));

describe("引擎接线:零配置对照(带不带 engineDecision 逐字一致)", () => {
  // 覆盖:各族 kind、内置规则会命中的文案(11140/11128/超窗/reasoning/trae 4015)、
  // 状态码命中与否 —— 确认内置规则的语义没有被接线「第二遍生效」。
  const cases: Array<{
    label: string;
    kind: string;
    detail: string;
    statusCode?: number;
    provider?: string;
    rawText?: string;
  }> = [
    { label: "auth 401", kind: "auth", detail: "认证失败 — 上游:invalid token", provider: "trae", statusCode: 401 },
    { label: "bad_request 400", kind: "bad_request", detail: "The request is not valid.", provider: "fortytwo", statusCode: 400 },
    { label: "rate_limit 429", kind: "rate_limit", detail: "resource pool tpm exhausted", provider: "sensenova", statusCode: 429 },
    { label: "timeout 504", kind: "timeout", detail: "上游连接超时", statusCode: 504 },
    { label: "upstream 500", kind: "upstream", detail: "internal server error", statusCode: 500 },
    { label: "quota_exhausted", kind: "quota_exhausted", detail: "token plan entitlement exhausted", provider: "sensenova", statusCode: 429 },
    { label: "11140 封号(内置规则)", kind: "bad_request", detail: "账号存在异常行为,已被限制使用(code 11140)", provider: "workbuddy", statusCode: 403 },
    { label: "11128 渠道拦截(内置规则)", kind: "bad_request", detail: "code 11128, conversation id missing", provider: "workbuddy", statusCode: 400 },
    { label: "超窗文案(内置规则)", kind: "bad_request", detail: "maximum context length exceeded", provider: "sensenova", statusCode: 400 },
    { label: "reasoning_effort(内置规则)", kind: "bad_request", detail: "unsupported value: 'high' for 'reasoning_effort'", provider: "glm", statusCode: 400 },
    { label: "trae 风控 4015(内置规则,raw-only)", kind: "auth", detail: "认证失败", provider: "trae", statusCode: 401, rawText: '{"code":4015,"msg":"风控"}' },
  ];

  for (const c of cases) {
    it(`直连/逻辑模型 × ${c.label}`, () => {
      const gerr = new UpstreamError(c.kind as never, c.detail, {
        statusCode: c.statusCode ?? 502,
        ...(c.rawText === undefined
          ? {}
          : { raw: { text: c.rawText, status: c.statusCode ?? 502 } }),
      });
      const provider = c.provider ?? "probe";
      for (const direct of [true, false]) {
        for (const attempt of [1, 2]) {
          const base = {
            gerr,
            provider,
            direct,
            policy: policy(),
            attempt,
            alternativeChannel: true,
          } as const;
          const legacy = failoverDecision({ ...base });
          // 空策略表 + 空规则 —— 引擎裁决全程回落,判定必须与旧口径逐字一致。
          const wired = failoverDecision({
            ...base,
            engineDecision: providerDecisionOf(gerr, provider, {
              policies: [],
              globalCodes: CODES,
            }),
          });
          expect(wired, `${c.label} direct=${direct} attempt=${attempt}`).toEqual(legacy);
        }
      }
    });
  }

  it("配了但不相关的策略同样不改变判定", () => {
    const unrelated = policiesOf([
      { provider: "someoneelse", rules: [{ match: { message: "积分" }, action: { retry: true } }] },
    ]);
    const gerr = new UpstreamError(UpstreamErrorKind.BadRequest, "WorkRally 积分不足", { statusCode: 402 });
    const base = { gerr, provider: "workrally", direct: true, policy: policy(), attempt: 1, alternativeChannel: true } as const;
    const legacy = failoverDecision({ ...base });
    const wired = failoverDecision({
      ...base,
      engineDecision: providerDecisionOf(gerr, "workrally", { policies: unrelated, globalCodes: CODES }),
    });
    // 旧口径:bad_request 族挡 + retryable=false → 不换。别的 provider 的规则
    // 不该把这个结论翻掉。
    expect(wired).toEqual(legacy);
    expect(wired.allowed).toBe(false);
  });
});

describe("引擎接线:规则显式裁决", () => {
  const quotaPolicies = policiesOf([
    {
      provider: "workrally",
      rules: [
        { match: { kind: "bad_request", status: 402, message: "积分不足" }, action: { retry: true, cooldown: "long" } },
      ],
    },
    {
      provider: "codearts",
      rules: [
        { match: { kind: "bad_request", status: 400, message: "积分已耗尽" }, action: { retry: true, cooldown: "long" } },
      ],
    },
    {
      provider: "workbuddy",
      rules: [
        { match: { kind: "rate_limit", status: 429, message: "6004" }, action: { retry: false, cooldownFromMessage: true } },
      ],
    },
    {
      provider: "trae",
      rules: [
        { match: { kind: "bad_request", status: 400, message: "expr_path=usage" }, action: { retry: false, cooldown: "none" } },
      ],
    },
  ]);

  function gerrOf(
    kind: string,
    detail: string,
    statusCode: number,
    rawText?: string,
  ): UpstreamError {
    return new UpstreamError(kind as never, detail, {
      statusCode,
      // UpstreamRawResponse.status 是必填字段(上游原始状态码)。
      ...(rawText === undefined ? {} : { raw: { text: rawText, status: statusCode } }),
    });
  }

  it("workrally 402 积分不足:retry:true 穿透 bad_request 族挡,真的换档", () => {
    // 旧口径:bad_request → canFailover false;且 KIND_SPEC retryable=false →
    // shouldRetry false —— 没有规则时 402 永远直接报错(上面「不相关策略」
    // 用例已证)。规则显式 retry 是终审,族挡让位(§6.1 第 2 条)。
    const gerr = gerrOf("bad_request", "WorkRally 积分不足", 402);
    const d = failoverDecision({
      gerr,
      provider: "workrally",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: providerDecisionOf(gerr, "workrally", { policies: quotaPolicies, globalCodes: CODES }),
    });
    expect(d.allowed).toBe(true);
    // 直连仍走指数退避(attempt=1、base=1s)。
    expect(d.delayS).toBe(1);
  });

  it("codearts 400 积分已耗尽:同样穿透(原始状态码 400 走 statusCode 维度)", () => {
    const gerr = gerrOf("bad_request", "TM.00001050: 您的积分已耗尽", 400);
    const d = failoverDecision({
      gerr,
      provider: "codearts",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: providerDecisionOf(gerr, "codearts", { policies: quotaPolicies, globalCodes: CODES }),
    });
    expect(d.allowed).toBe(true);
  });

  it("workbuddy 6004:retry:false 终审(直连不再换挡),冷却按消息里的重置时刻", () => {
    const gerr = gerrOf(
      "rate_limit",
      "code=6004 您的使用量已超出频率限制,将在 2026-12-15 02:40:55 UTC+8 重置,您也可以切换其他模型继续使用。",
      429,
    );
    const ed = providerDecisionOf(gerr, "workbuddy", { policies: quotaPolicies, globalCodes: CODES });
    // 旧口径:429 在全局码表 → 照换档;规则说这一条是「等重置」,终审不重试。
    const d = failoverDecision({
      gerr,
      provider: "workbuddy",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: ed,
    });
    expect(d.allowed).toBe(false);
    // 冷却 = 消息里的绝对时刻(标 upstream 才压得过瞬时豁免)。
    const opts = engineCooldownOptsOf(ed, gerr);
    expect(opts.cooldownUntil).toBe(Date.parse("2026-12-15T02:40:55+08:00") / 1000);
    expect(opts.cooldownUntilSource).toBe("upstream");
  });

  it("逻辑模型:规则 retry:false 不否决换成员(2026-12-14「一律换挡」定案保持)", () => {
    // ⚠️ 有意的取舍(已记进任务卡 §6.3):6004 正是 2026-12-14 定案的动机案例
    // (连吃两次后错误被交回 DSH,而链上 amdtokenfactory 可用)。「不重试」的
    // 意图在逻辑模型上由冷却裁决落实 —— 把出事的账号按重置时刻冷掉,换挡
    // 换到的自然是别的成员。
    const gerr = gerrOf("rate_limit", "code=6004 将在 2026-12-15 02:40:55 UTC+8 重置", 429);
    const d = failoverDecision({
      gerr,
      provider: "workbuddy",
      direct: false,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: providerDecisionOf(gerr, "workbuddy", { policies: quotaPolicies, globalCodes: CODES }),
    });
    expect(d.allowed).toBe(true);
  });

  it("trae expr_path:冷却档位 none(报文 bug 不罚端点)", () => {
    const gerr = gerrOf("bad_request", "binding: expr_path=usage, cause=missing required parameter", 400);
    const ed = providerDecisionOf(gerr, "trae", { policies: quotaPolicies, globalCodes: CODES });
    const d = failoverDecision({
      gerr,
      provider: "trae",
      direct: true,
      policy: policy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: ed,
    });
    expect(d.allowed).toBe(false);
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({ cooldown: "none" });
  });

  it("穿透后仍有两道闸:11140 封号与粘性 429 不受规则影响", () => {
    // 宽泛规则「bad_request 一律重试」也救不了 11140:锁定字段 + canFailoverByRule
    // 的封号闸都在。
    const banPolicies = policiesOf([
      { provider: "workbuddy", rules: [{ match: { kind: "bad_request" }, action: { retry: true, cooldown: "short" } }] },
    ]);
    const banGerr = gerrOf("bad_request", "账号存在异常行为(code 11140)", 400);
    const banEd = providerDecisionOf(banGerr, "workbuddy", { policies: banPolicies, globalCodes: CODES });
    // 锁定字段赢过用户规则。
    expect(banEd.action.retry).toBe(false);
    expect(banEd.action.banAccount).toBe(true);
    expect(
      failoverDecision({
        gerr: banGerr,
        provider: "workbuddy",
        direct: true,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
        engineDecision: banEd,
      }).allowed,
    ).toBe(false);

    // 粘性供应商(sensenova)的 429:「同号有界硬等」的渠道纪律,规则 retry:true
    // 只管错误语义,不改写粘性。
    const stickyPolicies = policiesOf([
      { provider: "sensenova", rules: [{ match: { kind: "rate_limit" }, action: { retry: true } }] },
    ]);
    const stickyGerr = gerrOf("rate_limit", "resource pool tpm exhausted", 429);
    expect(
      failoverDecision({
        gerr: stickyGerr,
        provider: "sensenova",
        direct: true,
        policy: policy(),
        attempt: 1,
        alternativeChannel: true,
        engineDecision: providerDecisionOf(stickyGerr, "sensenova", { policies: stickyPolicies, globalCodes: CODES }),
      }).allowed,
    ).toBe(false);
  });
});

describe("引擎接线:网关自造错误硬闸(§3.3-1 防回归)", () => {
  // 2026-12-15 复核:这些错误在 commit 之前抛出,结构上进不了换挡/记账路径;
  // 硬闸防的是**新引擎的宽泛规则**把它们捞进来 —— 即使配了 message:"并发"
  // 这种规则,也绝不冷却、绝不换档。
  const broad = policiesOf([
    { provider: "*", rules: [{ match: { message: "并发" }, action: { retry: true, cooldown: 600 } }] },
  ]);

  it("宽泛规则拦不住硬闸:不换档 + 冷却 none(带不带 engineDecision 都一样)", () => {
    const gerr = new UpstreamError(
      "upstream" as never,
      "并发已满:该模型当前所有档位的并发上限都已占满,请稍后重试",
      { statusCode: 503 },
    );
    const ed = providerDecisionOf(gerr, "qiniu", { policies: broad, globalCodes: CODES });
    expect(ed.gatewaySelfError).toBe(true);
    expect(ed.matchedRule).toBeNull();
    expect(engineCooldownOptsOf(ed, gerr)).toEqual({ cooldown: "none" });

    for (const engineDecision of [ed, undefined]) {
      expect(
        failoverDecision({
          gerr,
          provider: "qiniu",
          direct: true,
          policy: policy(),
          attempt: 1,
          alternativeChannel: true,
          ...(engineDecision === undefined ? {} : { engineDecision }),
        }),
      ).toEqual({ allowed: false, delayS: 0 });
    }
  });

  it("无可用上游 / 未知模型 同样短路", () => {
    for (const detail of ["无可用上游:all_cooldown", "未知模型: trae/deepseek-v4.1-flash"]) {
      const gerr = new UpstreamError("connection" as never, detail, { statusCode: 502 });
      expect(
        failoverDecision({
          gerr,
          provider: "maas",
          direct: true,
          policy: policy(),
          attempt: 1,
          alternativeChannel: true,
        }).allowed,
        detail,
      ).toBe(false);
    }
  });
});

describe("引擎接线:engineCooldownOptsOf 三档", () => {
  it("无用户规则命中 → 现口径(只有 Retry-After 给绝对时刻)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      retryAfter: 30,
    });
    const ed = providerDecisionOf(gerr, "sensenova", { policies: [], globalCodes: CODES });
    const opts = engineCooldownOptsOf(ed, gerr);
    expect(opts.cooldownUntilSource).toBe("upstream");
    expect(opts.cooldownUntil!).toBeGreaterThan(Date.now() / 1000 + 25);
    expect(opts.cooldown).toBeUndefined();
    // 没有 Retry-After 的错误 → 空对象(回落 provider 覆盖/全局 floor)。
    const plain = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", { statusCode: 429 });
    expect(engineCooldownOptsOf(providerDecisionOf(plain, "sensenova", { policies: [], globalCodes: CODES }), plain)).toEqual({});
  });

  it("规则命中但没裁决冷却 → 仍回落 Retry-After", () => {
    const policies = policiesOf([
      { provider: "sensenova", rules: [{ match: { message: "tpm" }, action: { retry: true } }] },
    ]);
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "resource pool tpm exhausted", {
      statusCode: 429,
      retryAfter: 45,
    });
    const opts = engineCooldownOptsOf(
      providerDecisionOf(gerr, "sensenova", { policies, globalCodes: CODES }),
      gerr,
    );
    expect(opts.cooldown).toBeUndefined();
    expect(opts.cooldownUntil!).toBeGreaterThan(Date.now() / 1000 + 40);
  });
});

// ===========================================================================
// 直连 429:可重试 + 专用退避 + 预算闸(2026-12-15,docs/cooldown-persistence-task.md §2.7)
//
// 实测症状:直连真实模型收到 429 时网关一次都不重试(用户库 `retry.codes`
// 缺 429),弹回 DSH 后 2~10s 连打 6 次全白撞。恢复窗口实测 p50 39.7s。
// ===========================================================================

/**
 * 用户**显式删掉 429** 的码表(2026-12-15 用户定案:「默认可重试错误写了 429,
 * 429 才是可重试错误」⇒ 用户把 429 从 retry.codes 删掉 ⇒ 429 不再重试)。
 *
 * ⚠️ 旧版这里叫 `userLegacyPolicy`、注释说它是「用户库现值(缺 429 的历史遗留)」;
 * 语义变了之后它**不再是默认配置**,而是「用户主动关掉 429 重试」的样例:
 * 默认码表 DEFAULT_CODES = "timeout,connection,429,500,502,503,504" 含 429 ⇒
 * 零配置下 429 仍然重试(见下一条断言)。
 */
function policyWithout429(): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: 10,
    cooldownFloorS: 900,
    baseS: 1.5,
    factor: 2,
    capS: 24,
    jitterRatio: 0.2,
    codes: new Set("timeout,500,502,503,504".split(",")),
  });
}

/** 默认配置的码表(含 429)—— 零配置时网关实际拿到的策略。 */
function defaultCodesPolicy(): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: 10,
    cooldownFloorS: 900,
    baseS: 1.5,
    factor: 2,
    capS: 24,
    jitterRatio: 0.2,
    codes: new Set("timeout,connection,429,500,502,503,504".split(",")),
  });
}

function rateLimitErr(detail = "The rolling token quota has been reached."): UpstreamError {
  return new UpstreamError(UpstreamErrorKind.RateLimit, detail, { statusCode: 429 });
}

describe("直连 429:可重试 + 专用退避(§2.7)", () => {
  it("默认码表(含 429)⇒ 直连 429 会重试(零配置行为逐字不变)", () => {
    // 2026-12-15 用户定案:429 是否重试由 `retry.codes` 说了算。默认码表含 429 ⇒
    // 默认配置下 429 仍然重试(与旧口径「恒可重试」的零配置结果一致)。
    const d = failoverDecision({
      gerr: rateLimitErr(),
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
    });
    expect(d.allowed).toBe(true);
  });

  it("码表删掉 429 ⇒ 直连 429 不重试(用户配置说了算)", () => {
    // 规格变更(2026-12-15):旧口径「429 恒可重试、不看 retry.codes」已被用户定案
    // 推翻 ——「默认可重试错误写了 429 才重试 429」。这里断言的是**用户显式关闭**。
    const d = failoverDecision({
      gerr: rateLimitErr(),
      provider: "fortytwo",
      direct: true,
      policy: policyWithout429(),
      attempt: 1,
      alternativeChannel: false,
    });
    expect(d.allowed).toBe(false);
  });

  // ⚠️ 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」:
  // 429 的**专用退避序列(40s 地板)已整段删除**。等待间隔的唯一来源是规则
  // `action.cooldown` 秒数;没配规则走**通用退避** `delayFor`(base 1.5 → 3 → 6 …,
  // 与 5xx 同一条序列)。原来的「≥ 39.7s 地板」断言已按新规格改写。
  it("没配规则时直连 429 的等待 = 通用退避序列(delayFor 1.5s 起步,不是 40s 地板)", () => {
    const d = failoverDecision({
      gerr: rateLimitErr(),
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
    });
    // jitter 0.2 向下抖动:1.5 × [0.8,1] ⇒ [1.2,1.5]。
    expect(d.delayS).toBeGreaterThanOrEqual(1.2);
    expect(d.delayS).toBeLessThanOrEqual(1.5);
  });

  it("没配规则时 429 退避随 attempt 指数增长(通用序列:3 → 6)", () => {
    const p = defaultCodesPolicy();
    const d2 = failoverDecision({
      gerr: rateLimitErr(),
      provider: "fortytwo",
      direct: true,
      policy: p,
      attempt: 2,
      alternativeChannel: false,
    });
    expect(d2.delayS).toBeGreaterThanOrEqual(2.4); // 3 × 0.8
    expect(d2.delayS).toBeLessThanOrEqual(3); // 3 × 1
  });

  it("规则配了 action.cooldown 秒数 ⇒ 429 等待用该秒数(唯一来源,越过通用退避)", () => {
    const policies = policiesOf([
      {
        provider: "fortytwo",
        rules: [{ match: { kind: "rate_limit", status: 429 }, action: { retry: true, cooldown: 60 } }],
      },
    ]);
    const gerr = rateLimitErr();
    const d = failoverDecision({
      gerr,
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
      engineDecision: providerDecisionOf(gerr, "fortytwo", { policies, globalCodes: CODES }),
    });
    expect(d.allowed).toBe(true);
    expect(d.delayS).toBe(60);
  });

  it("预算闸仍生效:剩余预算 < 本轮等待 ⇒ 交回(allowed=false, delayS=0),不半截等待", () => {
    // 规则给 60s 等待:剩余预算 10s ⇒ 等不起 ⇒ 不做半截等待,直接交回。
    const policies = policiesOf([
      {
        provider: "fortytwo",
        rules: [{ match: { kind: "rate_limit", status: 429 }, action: { retry: true, cooldown: 60 } }],
      },
    ]);
    const gerr = rateLimitErr();
    const tight = failoverDecision({
      gerr,
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
      remainingBudgetS: 10,
      engineDecision: providerDecisionOf(gerr, "fortytwo", { policies, globalCodes: CODES }),
    });
    expect(tight.allowed).toBe(false);
    expect(tight.delayS).toBe(0);

    // 预算够(60s ≥ 本轮等待 60)→ 等。
    const ok = failoverDecision({
      gerr,
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
      remainingBudgetS: 60,
      engineDecision: providerDecisionOf(gerr, "fortytwo", { policies, globalCodes: CODES }),
    });
    expect(ok.allowed).toBe(true);
    expect(ok.delayS).toBe(60);

    // 未设总预算(undefined)→ 不设闸,照常重试。
    const unbounded = failoverDecision({
      gerr,
      provider: "fortytwo",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: false,
      engineDecision: providerDecisionOf(gerr, "fortytwo", { policies, globalCodes: CODES }),
    });
    expect(unbounded.allowed).toBe(true);
  });

  it("5xx / timeout 的退避行为不变(429 特例不扩散)", () => {
    const p = defaultCodesPolicy();
    const fivexx = failoverDecision({
      gerr: new UpstreamError("upstream" as never, "internal server error", { statusCode: 500 }),
      provider: "fortytwo",
      direct: true,
      policy: p,
      attempt: 1,
      alternativeChannel: false,
      remainingBudgetS: 1, // 预算再紧也不该影响 5xx(它不吃 429 预算闸)
    });
    expect(fivexx.allowed).toBe(true);
    expect(fivexx.delayS).toBeLessThanOrEqual(1.5); // 仍是旧指数退避(1.5s 起步)

    const timeout = failoverDecision({
      gerr: new UpstreamError(UpstreamErrorKind.Timeout, "上游连接超时", { statusCode: 504 }),
      provider: "fortytwo",
      direct: true,
      policy: p,
      attempt: 2,
      alternativeChannel: false,
      remainingBudgetS: 1,
    });
    expect(timeout.allowed).toBe(true);
    expect(timeout.delayS).toBeLessThanOrEqual(3); // 旧序列 attempt=2 → 3s
  });

  it("逻辑模型路径不受影响(一律换成员 + 短间隔)", () => {
    const d = failoverDecision({
      gerr: rateLimitErr(),
      provider: "fortytwo",
      direct: false,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: true,
      remainingBudgetS: 5, // 即使预算紧,逻辑模型也不吃 429 预算闸
    });
    expect(d.allowed).toBe(true);
    expect(d.delayS).toBeCloseTo(0.2); // LOGICAL_SWITCH_DELAY_S
  });

  it("规则 retry:false 终审直连 429(workbuddy 6004 那种:等重置,不重试)", () => {
    const policies = policiesOf([
      {
        provider: "workbuddy",
        rules: [
          { match: { kind: "rate_limit", status: 429, message: "6004" }, action: { retry: false, cooldownFromMessage: true } },
        ],
      },
    ]);
    const gerr = new UpstreamError(
      UpstreamErrorKind.RateLimit,
      "code=6004 您的使用量已超出频率限制,将在 2026-12-15 02:40:55 UTC+8 重置",
      { statusCode: 429 },
    );
    const d = failoverDecision({
      gerr,
      provider: "workbuddy",
      direct: true,
      policy: defaultCodesPolicy(),
      attempt: 1,
      alternativeChannel: true,
      engineDecision: providerDecisionOf(gerr, "workbuddy", { policies, globalCodes: CODES }),
    });
    expect(d.allowed).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 结论式出口(2026-12-16 用户定案「限流类错误不送到 DSH,直接在网关内部
// 完成重试」):内部换号/重试耗尽后,给 DSH 的是结论 + 非重试自有码,
// 不是最后一次上游错误的原文碎片。
// ---------------------------------------------------------------------------

describe("conclusionErrorOf(限流类错误的结论式出口)", () => {
  it("kind=RateLimit → ALL_RATE_LIMITED:结论文案,不透传上游原文", () => {
    const raw = {
      status: 429,
      contentType: "application/json",
      text: 'Too many requests for this free model {"code":"free_campaign_global_limit"}',
    } as never;
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      raw,
    });
    const out = conclusionErrorOf(gerr);
    expect(out).toBeInstanceOf(ConclusionError);
    expect(out).not.toBe(gerr);
    expect((out as ConclusionError).conclusionCode).toBe("ALL_RATE_LIMITED");
    expect((out as ConclusionError).conclusionMessage).toContain("限流");
    // 状态码与上游原文留底(日志/面板可追溯),但 detail 已是结论不是碎片。
    expect((out as ConclusionError).statusCode).toBe(429);
    expect((out as ConclusionError).detail).not.toContain("free_campaign_global_limit");
    expect((out as ConclusionError).raw).toBe(raw);
  });

  it("kind=QuotaExhausted → QUOTA_EXHAUSTED(额度用完,另一条结论)", () => {
    const gerr = new UpstreamError(
      UpstreamErrorKind.QuotaExhausted,
      "Today's free quota is exhausted. It resets at 00:00 (Asia/Shanghai).",
      { statusCode: 429 },
    );
    const out = conclusionErrorOf(gerr) as ConclusionError;
    expect(out.conclusionCode).toBe("QUOTA_EXHAUSTED");
    expect(out.conclusionMessage).toContain("额度");
  });

  it("非限流族(auth/超窗等)→ null,调用点原样 throw(既有口径不变)", () => {
    expect(conclusionErrorOf(new UpstreamError(UpstreamErrorKind.Auth, "认证失败", { statusCode: 401 }))).toBeNull();
    expect(
      conclusionErrorOf(new UpstreamError(UpstreamErrorKind.BadRequest, "context length exceeded", { statusCode: 400 })),
    ).toBeNull();
  });

  it("消息级兜底:kind 不是限流但文案点名限流/额度也命中(有些家把限流说成别的 kind)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.Upstream, "上游错误:too many requests", {
      statusCode: 503,
    });
    const out = conclusionErrorOf(gerr) as ConclusionError;
    expect(out.conclusionCode).toBe("ALL_RATE_LIMITED");
  });

  it("toLlmError 识别 ConclusionError → 自有非重试码 + 结论文案(先于 UpstreamError 分支)", () => {
    const gerr = new UpstreamError(UpstreamErrorKind.RateLimit, "上游限流", {
      statusCode: 429,
      raw: { status: 429, contentType: "application/json", text: "Too many requests for this free model" } as never,
    });
    const out = toLlmError(conclusionErrorOf(gerr), "fallback");
    // ⚠️ 回归点:ConclusionError 是 UpstreamError 子类,若分支顺序错了会被
    // KIND_TO_CODE 重新翻成 RATE_LIMIT(宿主默认可重试)→ 宿主自动重试 +
    // 上游原文碎片漏给 DSH。
    expect(out.code).toBe("ALL_RATE_LIMITED");
    expect(out.message).toContain("限流");
    expect(out.message).not.toContain("Too many requests");
    expect(out.failure.status).toBe(429);
    // 额度族同理:不再兜底 SERVER(旧 bug:quota_exhausted 在 KIND_TO_CODE
    // 没条目 → SERVER → 宿主照样重试)。
    const quota = toLlmError(
      conclusionErrorOf(new UpstreamError(UpstreamErrorKind.QuotaExhausted, "free quota is exhausted", { statusCode: 429 }))!,
      "fallback",
    );
    expect(quota.code).toBe("QUOTA_EXHAUSTED");
    expect(quota.message).toContain("额度");
  });
});
