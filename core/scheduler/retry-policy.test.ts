/**
 * 每供应商重试与冷却策略引擎单测(任务卡 `docs/provider-retry-policy-task.md` §四)。
 *
 * 覆盖(全部纯函数,不发真实网络):
 * 1. 同一 kind/status 下按**消息**分流(901 行实测证据的那四组);
 * 2. 网关自造错误硬闸(§3.3-1,防回归:宽泛用户规则不能让它冷却);
 * 3. 内置规则不可被配置删除(§3.3-2,11140 封号 / 11128 渠道拦截等);
 * 4. 消息正则三道防护(§3.3-3:长度 / 编译失败 / 嵌套量词);
 * 5. 优先级(§3.2):provider rules > provider retryableCodes > 全局码表;
 * 6. 存储结构解析(§3.1:字段校验、坏条目跳过 + warn);
 * 7. 「不配置时零行为变化」:与 `RetryPolicy.shouldRetry` 的码表口径逐条对照。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { RetryPolicy } from "./backoff.js";
import {
  BUILTIN_RETRY_RULES,
  GATEWAY_SELF_ERROR_SIGNATURES,
  MAX_MESSAGE_REGEX_LENGTH,
  SETTING_RETRY_PROVIDER_POLICIES,
  compileMessageRegex,
  decideRetry,
  failureMessageOf,
  hasNestedQuantifier,
  isGatewaySelfError,
  parseProviderRetryPolicies,
  parseResetEpochFromMessage,
  providerRetryPolicies,
  resolvePolicy,
  resolveRetryProfile,
  type CompiledProviderRetryPolicy,
  type RetryFailureInput,
} from "./retry-policy.js";

/** 与 `backoff.ts` 的 `DEFAULT_CODES` 逐字一致(全局 `retry.codes` 缺省)。 */
const GLOBAL_CODES = new Set(["timeout", "connection", "429", "500", "502", "503", "504"]);

afterEach(() => {
  vi.restoreAllMocks();
});

/** 把存储形状(JSON 数组)解析成引擎可用形态。 */
function policyOf(raw: unknown): CompiledProviderRetryPolicy[] {
  return parseProviderRetryPolicies(JSON.stringify(raw));
}

/** 解析并收集 warn 文本(坏条目必须被跳过而不是抛)。 */
function parsedWithWarns(raw: unknown): {
  policies: CompiledProviderRetryPolicy[];
  warns: string[];
} {
  const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const policies = parseProviderRetryPolicies(JSON.stringify(raw));
  const warns = spy.mock.calls.map((args) => String(args[0]));
  spy.mockRestore();
  return { policies, warns };
}

function fail(
  input: Partial<RetryFailureInput> & Pick<RetryFailureInput, "provider" | "detail">,
): RetryFailureInput {
  return { ...input };
}

// ---------------------------------------------------------------------------
// §四 验收 1:同一 kind/status 下按消息分流(实测证据)
// ---------------------------------------------------------------------------

describe("§四 验收:同一 kind/status 下按消息分流", () => {
  const policies = policyOf([
    {
      provider: "sensenova",
      rules: [
        {
          match: { kind: "rate_limit", status: 429, message: "resource pool tpm exhausted" },
          action: { retry: true, cooldown: "short" },
        },
      ],
    },
    {
      provider: "workbuddy",
      rules: [
        {
          match: { kind: "rate_limit", status: 429, message: "6004" },
          action: { retry: false, cooldownFromMessage: true },
        },
      ],
    },
    {
      provider: "workrally",
      rules: [
        {
          match: { kind: "bad_request", status: 402, message: "积分不足" },
          action: { retry: true, cooldown: "long" },
        },
      ],
    },
    {
      provider: "codearts",
      rules: [
        {
          match: { kind: "bad_request", status: 400, message: "积分已耗尽" },
          action: { retry: true, cooldown: "long" },
        },
      ],
    },
    {
      provider: "trae",
      rules: [
        {
          match: { kind: "bad_request", status: 400, message: "expr_path=usage" },
          action: { retry: false, cooldown: "none" },
        },
      ],
    },
  ]);

  it("rate_limit/429:TPM 限流 → 短退避重试;6004 重置文案 → 不重试 + 按消息时刻冷却", () => {
    const tpm = decideRetry(
      fail({
        provider: "sensenova",
        kind: "rate_limit",
        status: 429,
        detail: "resource pool tpm exhausted",
      }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(tpm.retry).toBe(true);
    expect(tpm.retrySource).toBe("provider-rule");
    expect(tpm.action.cooldown).toBe("short");

    const quota = decideRetry(
      fail({
        provider: "workbuddy",
        kind: "rate_limit",
        status: 429,
        detail:
          "code=6004 您的使用量已超出频率限制,将在 2026-12-15 02:40:55 UTC+8 重置,您也可以切换其他模型继续使用。",
      }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(quota.retry).toBe(false);
    expect(quota.retrySource).toBe("provider-rule");
    expect(quota.action.cooldownFromMessage).toBe(true);
    expect(quota.matchedRule).toEqual({ policyIndex: 1, ruleIndex: 0 });

    // 时刻解析:UTC+8 明文照译成绝对 epoch 秒(「将在 <时刻> 重置」与现有
    // core/connectors/workbuddy.ts 的文案分支同源)。
    const until = parseResetEpochFromMessage(
      "code=6004 您的使用量已超出频率限制,将在 2026-12-15 02:40:55 UTC+8 重置",
    );
    expect(until).toBe(Date.parse("2026-12-15T02:40:55+08:00") / 1000);
  });

  it("bad_request/400/402:积分耗尽 → 换号 + 长冷却;expr_path 报文 bug → 不重试不冷却", () => {
    const workrally = decideRetry(
      fail({
        provider: "workrally",
        kind: "bad_request",
        status: 402,
        detail: "WorkRally 积分不足",
      }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(workrally.retry).toBe(true);
    expect(workrally.action.cooldown).toBe("long");

    const codearts = decideRetry(
      fail({
        provider: "codearts",
        kind: "bad_request",
        status: 400,
        detail: "TM.00001050: 您的积分已耗尽",
      }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(codearts.retry).toBe(true);
    expect(codearts.action.cooldown).toBe("long");

    const trae = decideRetry(
      fail({
        provider: "trae",
        kind: "bad_request",
        status: 400,
        detail: "binding: expr_path=usage, cause=missing required parameter",
      }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    // 我们的报文 bug:换号/重试都不会好,冷却只会误伤健康账号。
    expect(trae.retry).toBe(false);
    expect(trae.action.cooldown).toBe("none");
    expect(trae.retrySource).toBe("provider-rule");
  });

  it("规则按数组序:首个命中生效,不再看后面的规则", () => {
    const ordered = policyOf([
      {
        provider: "p",
        rules: [
          { match: { message: "tpm" }, action: { retry: true } },
          // 后一条宽泛规则不应覆盖已命中的第一条。
          { match: {}, action: { retry: false } },
        ],
      },
    ]);
    const d = decideRetry(
      fail({ provider: "p", kind: "rate_limit", status: 429, detail: "resource pool tpm exhausted" }),
      { policies: ordered, globalCodes: GLOBAL_CODES },
    );
    expect(d.retry).toBe(true);
    expect(d.matchedRule).toEqual({ policyIndex: 0, ruleIndex: 0 });
  });

  it("match 四维全中才命中:kind / status / code / message 各缺一项都不算", () => {
    const four = policyOf([
      {
        provider: "p",
        rules: [
          {
            match: { kind: "rate_limit", status: 429, code: "6004", message: "重置" },
            action: { retry: false },
          },
        ],
      },
    ]);
    const hit = (input: Partial<RetryFailureInput>) =>
      decideRetry(
        fail({ provider: "p", kind: "rate_limit", status: 429, code: "6004", detail: "将在 X 重置", ...input }),
        { policies: four, globalCodes: GLOBAL_CODES },
      ).matchedRule;
    expect(hit({})).toEqual({ policyIndex: 0, ruleIndex: 0 });
    expect(hit({ kind: "upstream" })).toBeNull();
    expect(hit({ status: 503 })).toBeNull();
    expect(hit({ code: undefined })).toBeNull();
    expect(hit({ detail: "其他文案" })).toBeNull();
  });

  it("code 匹配大小写不敏感(TM.00001050 vs tm.00001050)", () => {
    const policiesWithCode = policyOf([
      { provider: "codearts", rules: [{ match: { code: "TM.00001050" }, action: { retry: false } }] },
    ]);
    const d = decideRetry(
      fail({ provider: "codearts", kind: "bad_request", status: 400, code: "tm.00001050", detail: "忽略" }),
      { policies: policiesWithCode, globalCodes: GLOBAL_CODES },
    );
    expect(d.matchedRule).toEqual({ policyIndex: 0, ruleIndex: 0 });
    expect(d.retry).toBe(false);
  });

  it("空 match 对象 = 匹配一切", () => {
    const policiesAll = policyOf([{ provider: "p", rules: [{ match: {}, action: { retry: true } }] }]);
    const d = decideRetry(fail({ provider: "p", kind: "whatever", detail: "任意错误" }), {
      policies: policiesAll,
      globalCodes: GLOBAL_CODES,
    });
    expect(d.matchedRule).toEqual({ policyIndex: 0, ruleIndex: 0 });
    expect(d.retry).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §3.3-1 网关自造错误硬闸(2026-12-15 复核:防回归,不是修 bug)
// ---------------------------------------------------------------------------

describe("§3.3-1 网关自造错误硬闸", () => {
  it("判据锁死(改签名必须同步改这里)", () => {
    expect(GATEWAY_SELF_ERROR_SIGNATURES).toEqual(["并发已满", "无可用上游", "未知模型"]);
    expect(isGatewaySelfError("并发已满:该模型当前所有档位的并发上限都已占满,请稍后重试")).toBe(true);
    expect(isGatewaySelfError("无可用上游:all_cooldown")).toBe(true);
    expect(isGatewaySelfError("未知模型: trae/deepseek-v4.1-flash")).toBe(true);
    // 「As One 未知模型」被「未知模型」签名包含。
    expect(isGatewaySelfError("As One 未知模型:glm-4")).toBe(true);
    // 真正的上游故障不是自造错误(5xx 该按端点失败/冷却处理)。
    expect(isGatewaySelfError("internal server error")).toBe(false);
    expect(isGatewaySelfError("")).toBe(false);
  });

  it("回归锁定:宽泛规则 message:'并发' 不能把网关自造错误变成冷却", () => {
    // 这正是新引擎引入的风险形态:一条看起来合理的宽泛规则。
    const policies = policyOf([
      { provider: "*", rules: [{ match: { message: "并发" }, action: { retry: true, cooldown: 600 } }] },
    ]);
    const d = decideRetry(
      fail({
        provider: "qiniu",
        kind: "upstream",
        status: 503,
        detail: "并发已满:该模型当前所有档位的并发上限都已占满,请稍后重试",
      }),
      // 503 在全局码表里 —— 没有硬闸就会变成 retry:true。
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(d.gatewaySelfError).toBe(true);
    expect(d.retry).toBe(false);
    expect(d.action.cooldown).toBe("none");
    // 短路发生在规则匹配之前:用户规则完全不参与。
    expect(d.matchedRule).toBeNull();
    expect(d.builtinId).toBeNull();
    expect(d.retrySource).toBe("gateway-self");
  });

  it("三类实机形态全部短路(不重试 / 不冷却 / 不受规则影响)", () => {
    const policies = policyOf([
      { provider: "*", rules: [{ match: {}, action: { retry: true, cooldown: "long" } }] },
    ]);
    const cases = [
      { provider: "maas", kind: "connection", status: 502, detail: "无可用上游:all_cooldown" },
      { provider: "", kind: "none", status: 404, detail: "未知模型: trae/deepseek-v4.1-flash" },
      { provider: "qiniu", kind: "upstream", status: 503, detail: "并发已满:该模型当前所有档位" },
    ];
    for (const c of cases) {
      const d = decideRetry(fail(c), { policies, globalCodes: GLOBAL_CODES });
      expect(d.gatewaySelfError, c.detail).toBe(true);
      expect(d.retry, c.detail).toBe(false);
      expect(d.action.cooldown, c.detail).toBe("none");
    }
  });
});

// ---------------------------------------------------------------------------
// §3.3-2 内置规则不可被配置删除
// ---------------------------------------------------------------------------

describe("§3.3-2 内置规则不可被配置删除", () => {
  it("内置规则表锁死(5 条,顺序即优先级)", () => {
    expect(BUILTIN_RETRY_RULES.map((rule) => rule.id)).toEqual([
      "workbuddy-ban-11140",
      "workbuddy-channel-reject-11128",
      "trae-risk-control-4015",
      "context-overflow",
      "reasoning-effort",
    ]);
    for (const rule of BUILTIN_RETRY_RULES) {
      expect(rule.messageRe, rule.id).not.toBeNull();
    }
    // 11140 的两个字段是安全闸,必须锁定。
    const ban = BUILTIN_RETRY_RULES.find((rule) => rule.id === "workbuddy-ban-11140")!;
    expect(ban.locked).toEqual(["retry", "banAccount"]);
  });

  it("配了空 rules 仍保留 11140 封号处理;完全没有策略也一样", () => {
    const emptyRules = policyOf([{ provider: "workbuddy", rules: [] }]);
    const withPolicy = decideRetry(
      fail({ provider: "workbuddy", kind: "bad_request", status: 400, detail: "您的账号存在异常行为,已被限制使用(code 11140)" }),
      { policies: emptyRules, globalCodes: GLOBAL_CODES },
    );
    expect(withPolicy.builtinId).toBe("workbuddy-ban-11140");
    expect(withPolicy.retry).toBe(false);
    expect(withPolicy.action.banAccount).toBe(true);
    expect(withPolicy.retrySource).toBe("builtin-rule");

    const noPolicy = decideRetry(
      fail({ provider: "workbuddy", kind: "bad_request", detail: "code 11140" }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(noPolicy.builtinId).toBe("workbuddy-ban-11140");
    expect(noPolicy.retry).toBe(false);
    expect(noPolicy.action.banAccount).toBe(true);
  });

  it("宽泛用户规则不能翻掉 11140 的锁定字段(只能覆盖非锁定字段)", () => {
    const policies = policyOf([
      {
        provider: "workbuddy",
        rules: [{ match: {}, action: { retry: true, banAccount: false, cooldown: "short" } }],
      },
    ]);
    const d = decideRetry(
      fail({ provider: "workbuddy", kind: "bad_request", detail: "code 11140" }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    // retry / banAccount 锁定;cooldown 允许覆盖。
    expect(d.retry).toBe(false);
    expect(d.action.banAccount).toBe(true);
    expect(d.action.cooldown).toBe("short");
    expect(d.retrySource).toBe("builtin-rule");
    expect(d.matchedRule).toEqual({ policyIndex: 0, ruleIndex: 0 });
  });

  it("11140 数字边界:111401 / 1114000 不算封号", () => {
    for (const detail of ["code 111401", "code 1114000"]) {
      const d = decideRetry(fail({ provider: "workbuddy", kind: "bad_request", detail }), {
        globalCodes: GLOBAL_CODES,
      });
      expect(d.builtinId, detail).toBeNull();
    }
  });

  it("11128 渠道拦截:不冷却(锁定),且只对 workbuddy 生效", () => {
    const d = decideRetry(
      fail({ provider: "workbuddy", kind: "bad_request", status: 400, detail: "code 11128, conversation id missing" }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(d.builtinId).toBe("workbuddy-channel-reject-11128");
    expect(d.retry).toBe(true); // 内容救援阶梯继续跑
    expect(d.action.cooldown).toBe("none");

    // 用户规则想把冷却改成 600 —— 锁定的 cooldown 不变。
    const policies = policyOf([
      { provider: "workbuddy", rules: [{ match: { message: "11128" }, action: { cooldown: 600 } }] },
    ]);
    const locked = decideRetry(
      fail({ provider: "workbuddy", kind: "bad_request", status: 400, detail: "code 11128" }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(locked.action.cooldown).toBe("none");

    // 别的 provider 出现同样字面量:只当普通文本(镜像 protocol 闸门)。
    const other = decideRetry(
      fail({ provider: "sensenova", kind: "bad_request", status: 400, detail: "code 11128" }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(other.builtinId).toBeNull();
  });

  it("trae 风控码 4015/4019:不刷新凭据(含只出现在 raw.text 的情况)", () => {
    const rawOnly = decideRetry(
      fail({
        provider: "trae",
        kind: "auth",
        status: 401,
        detail: "认证失败",
        rawText: '{"code":4015,"msg":"风控"}',
      }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(rawOnly.builtinId).toBe("trae-risk-control-4015");
    expect(rawOnly.action.refreshCredential).toBe(false);

    const boundary = decideRetry(
      fail({ provider: "trae", kind: "auth", status: 401, detail: "40151 不是风控码" }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(boundary.builtinId).toBeNull();
  });

  it("上下文超窗:不重试不冷却;reasoning_effort:丢参重试", () => {
    const overflow = decideRetry(
      fail({
        provider: "sensenova",
        kind: "bad_request",
        status: 400,
        detail: "This model's maximum context length is 128000 tokens",
      }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(overflow.builtinId).toBe("context-overflow");
    expect(overflow.retry).toBe(false);
    expect(overflow.action.cooldown).toBe("none");

    const reasoning = decideRetry(
      fail({
        provider: "glm",
        kind: "bad_request",
        status: 400,
        detail: "unsupported value: 'high' for 'reasoning_effort'",
      }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(reasoning.builtinId).toBe("reasoning-effort");
    expect(reasoning.action.stripReasoningEffort).toBe(true);
    expect(reasoning.retry).toBe(true);
  });

  it("非锁定内置 action 允许用户覆盖(reasoning_effort 的 retry 可关)", () => {
    const policies = policyOf([
      { provider: "glm", rules: [{ match: { kind: "bad_request" }, action: { retry: false } }] },
    ]);
    const d = decideRetry(
      fail({ provider: "glm", kind: "bad_request", status: 400, detail: "unsupported value for reasoning_effort" }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(d.builtinId).toBe("reasoning-effort");
    expect(d.retry).toBe(false); // 用户覆盖
    expect(d.action.stripReasoningEffort).toBe(true); // 内置字段保留
    expect(d.retrySource).toBe("provider-rule");
  });
});

// ---------------------------------------------------------------------------
// §3.3-3 消息正则防护
// ---------------------------------------------------------------------------

describe("§3.3-3 消息正则防护", () => {
  it("编译:正常正则通过;超长 / 语法错 / 嵌套量词被拒(不抛)", () => {
    const ok = compileMessageRegex("resource pool tpm exhausted");
    expect(ok.ok).toBe(true);

    const overlong = compileMessageRegex("x".repeat(MAX_MESSAGE_REGEX_LENGTH + 1));
    expect(overlong.ok).toBe(false);
    if (!overlong.ok) expect(overlong.reason).toContain(String(MAX_MESSAGE_REGEX_LENGTH));

    const invalid = compileMessageRegex("(");
    expect(invalid.ok).toBe(false);
    if (!invalid.ok) expect(invalid.reason).toContain("正则语法错误");

    const nested = compileMessageRegex("(a+)+");
    expect(nested.ok).toBe(false);
    if (!nested.ok) expect(nested.reason).toContain("嵌套量词");
  });

  it("嵌套量词判定:ReDoS 形态拒绝,线性形态放行", () => {
    // ReDoS 经典形态。
    for (const source of ["(a+)+", "(.*)*", "(\\w+\\s?)*", "((a+))+", "(a|b+)+", "(?:a+)*"]) {
      expect(hasNestedQuantifier(source), source).toBe(true);
    }
    // 有界量词 / 字符类 / 转义 / 组前缀都不算嵌套。
    for (const source of [
      "a{2,3}",
      "(a+){2,3}",
      "(a{2,3}){1,2}",
      "(?:https?://)?",
      "(\\d{2})-(\\d{2})",
      "[()+]+",
      "\\(a+\\)+",
      "(a|b)+",
      "a(b)c+",
      "reasoning[_ ]?effort",
    ]) {
      expect(hasNestedQuantifier(source), source).toBe(false);
    }
  });

  it("非法规则被忽略并 warn,不影响同策略里的其它规则", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const policies = policyOf([
      {
        provider: "p",
        rules: [
          { match: { message: "x".repeat(MAX_MESSAGE_REGEX_LENGTH + 1) }, action: { retry: true } },
          { match: { message: "(" }, action: { retry: true } },
          { match: { message: "(a+)+" }, action: { retry: true } },
          { match: { message: "积分已耗尽" }, action: { retry: true, cooldown: "long" } },
        ],
      },
    ]);
    const warns = spy.mock.calls.map((args) => String(args[0]));
    expect(warns.some((w) => w.includes("rules[0].match.message"))).toBe(true);
    expect(warns.some((w) => w.includes("rules[1].match.message"))).toBe(true);
    expect(warns.some((w) => w.includes("rules[2].match.message"))).toBe(true);
    expect(policies[0]!.rules).toHaveLength(1);
    // sourceIndex 保留原始下标,诊断不重排。
    expect(policies[0]!.rules[0]!.sourceIndex).toBe(3);

    const d = decideRetry(
      fail({ provider: "p", kind: "bad_request", status: 400, detail: "TM.00001050: 您的积分已耗尽" }),
      { policies, globalCodes: GLOBAL_CODES },
    );
    expect(d.matchedRule).toEqual({ policyIndex: 0, ruleIndex: 3 });
    expect(d.retry).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// §3.2 优先级:provider rules > provider retryableCodes > 全局 retry.codes
// ---------------------------------------------------------------------------

describe("§3.2 判定优先级", () => {
  it("provider rules 优先于 provider retryableCodes", () => {
    const policies = policyOf([
      {
        provider: "p",
        retryableCodes: ["rate_limit"],
        rules: [{ match: { kind: "rate_limit" }, action: { retry: false } }],
      },
    ]);
    const d = decideRetry(fail({ provider: "p", kind: "rate_limit", status: 429, detail: "限流" }), {
      policies,
      globalCodes: GLOBAL_CODES,
    });
    expect(d.retry).toBe(false);
    expect(d.retrySource).toBe("provider-rule");
  });

  it("规则不裁决 retry 时(只给冷却/丢参等处置)回落码表", () => {
    const policies = policyOf([
      { provider: "p", rules: [{ match: { message: "zzz" }, action: { cooldown: "short" } }] },
    ]);
    const d = decideRetry(fail({ provider: "p", kind: "timeout", status: 504, detail: "上游 zzz 超时" }), {
      policies,
      globalCodes: GLOBAL_CODES,
    });
    expect(d.action.cooldown).toBe("short");
    expect(d.retry).toBe(true); // timeout 在全局码表里
    expect(d.retrySource).toBe("global-codes");
  });

  it("provider retryableCodes 是白名单:命中重试、不命中即不重试(不回落到全局)", () => {
    const policies = policyOf([{ provider: "p", retryableCodes: ["rate_limit"] }]);
    const hit = decideRetry(fail({ provider: "p", kind: "rate_limit", status: 429, detail: "x" }), {
      policies,
      globalCodes: GLOBAL_CODES,
    });
    expect(hit.retry).toBe(true);
    expect(hit.retrySource).toBe("provider-codes");

    // 全局码表含 timeout/504,但 provider 白名单不含 —— 以 provider 为准。
    const miss = decideRetry(fail({ provider: "p", kind: "timeout", status: 504, detail: "x" }), {
      policies,
      globalCodes: GLOBAL_CODES,
    });
    expect(miss.retry).toBe(false);
    expect(miss.retrySource).toBe("provider-codes");
  });

  it("retryableCodes 支持状态码,kind 大小写不敏感", () => {
    const byStatus = policyOf([{ provider: "p", retryableCodes: ["402"] }]);
    const d = decideRetry(fail({ provider: "p", kind: "bad_request", status: 402, detail: "积分不足" }), {
      policies: byStatus,
      globalCodes: GLOBAL_CODES,
    });
    expect(d.retry).toBe(true);
    expect(d.retrySource).toBe("provider-codes");

    const byKind = policyOf([{ provider: "q", retryableCodes: ["RATE_LIMIT"] }]);
    const upper = decideRetry(fail({ provider: "q", kind: "RATE_LIMIT", status: 429, detail: "x" }), {
      policies: byKind,
      globalCodes: GLOBAL_CODES,
    });
    expect(upper.retry).toBe(true);
  });

  it("未配置策略时回落全局 retry.codes(现有行为)", () => {
    const timeout = decideRetry(fail({ provider: "p", kind: "timeout", status: 504, detail: "x" }), {
      globalCodes: GLOBAL_CODES,
    });
    expect(timeout.retry).toBe(true);
    expect(timeout.retrySource).toBe("global-codes");
    expect(timeout.builtinId).toBeNull();
    expect(timeout.action).toEqual({});

    const auth = decideRetry(fail({ provider: "p", kind: "auth", status: 401, detail: "x" }), {
      globalCodes: GLOBAL_CODES,
    });
    expect(auth.retry).toBe(false);
    expect(auth.retrySource).toBe("global-codes");
  });
});

// ---------------------------------------------------------------------------
// §3.1 存储结构解析与校验
// ---------------------------------------------------------------------------

describe("§3.1 存储结构解析", () => {
  it("provider 缺失/非法 → 跳过该条策略 + warn;顶层坏 JSON / 非数组 → 空表 + warn", () => {
    const { policies, warns } = parsedWithWarns([
      { model: "glm-4" },
      { provider: "" },
      { provider: "ok" },
    ]);
    expect(policies.map((p) => p.provider)).toEqual(["ok"]);
    expect(warns).toHaveLength(2);

    for (const raw of ["not-json", "{}", "null"]) {
      const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
      expect(parseProviderRetryPolicies(raw)).toEqual([]);
      expect(spy).toHaveBeenCalled();
      spy.mockRestore();
    }
  });

  it("缺省/空串 → 空表(不 warn)", () => {
    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    expect(parseProviderRetryPolicies(null)).toEqual([]);
    expect(parseProviderRetryPolicies(undefined)).toEqual([]);
    expect(parseProviderRetryPolicies("  ")).toEqual([]);
    expect(spy).not.toHaveBeenCalled();
  });

  it("retryableCodes 对齐内核校验:非空 / 无重复 / 每项非空字符串", () => {
    const { policies, warns } = parsedWithWarns([
      { provider: "a", retryableCodes: [] },
      { provider: "b", retryableCodes: ["429", "429"] },
      { provider: "c", retryableCodes: ["", "429"] },
      { provider: "d", retryableCodes: ["RATE_LIMIT", "429"] },
      { provider: "e", retryableCodes: "429" },
    ]);
    expect(policies.map((p) => p.retryableCodes)).toEqual([
      null,
      null,
      null,
      new Set(["rate_limit", "429"]),
      null,
    ]);
    expect(warns).toHaveLength(4);
  });

  it("maxRetries / backoff:非法字段只丢该字段(策略其余部分仍生效)", () => {
    const { policies, warns } = parsedWithWarns([
      { provider: "w", maxRetries: 3, backoff: { initialDelayMs: 2000, maxDelayMs: 60000, jitterRatio: 0.25 } },
      { provider: "bad", maxRetries: -1, backoff: { initialDelayMs: -5, maxDelayMs: "x", jitterRatio: 2 } },
      { provider: "frac", maxRetries: 2.5 },
    ]);
    expect(policies[0]!.maxRetries).toBe(3);
    expect(policies[0]!.backoff).toEqual({ baseS: 2, capS: 60, jitterRatio: 0.25 });
    expect(policies[1]!.maxRetries).toBeNull();
    expect(policies[1]!.backoff).toEqual({ baseS: null, capS: null, jitterRatio: null });
    expect(policies[2]!.maxRetries).toBeNull();
    expect(warns).toHaveLength(5);
  });

  it("model glob:编译后大小写不敏感;空串/非法类型 → 忽略字段 + warn", () => {
    const { policies, warns } = parsedWithWarns([
      { provider: "w", model: "glm-*" },
      { provider: "w2", model: "" },
      { provider: "w3", model: 42 },
    ]);
    expect(policies[0]!.model).toBe("glm-*");
    expect(policies[0]!.modelRe!.test("glm-5.3-flash")).toBe(true);
    expect(policies[0]!.modelRe!.test("GLM-4")).toBe(true);
    expect(policies[0]!.modelRe!.test("hy4flash-free")).toBe(false);
    expect(policies[1]!.model).toBeNull();
    expect(policies[2]!.model).toBeNull();
    expect(warns).toHaveLength(2);
  });

  it("rules 非数组 / 规则非对象 / match 或 action 非法 → 丢弃该规则 + warn", () => {
    const { policies, warns } = parsedWithWarns([
      { provider: "a", rules: "nope" },
      {
        provider: "b",
        rules: [
          "string-rule",
          { match: "not-object", action: {} },
          { match: {}, action: { retry: "yes" } },
          { match: {}, action: { cooldown: -5 } },
          { match: { status: "429" }, action: {} },
          { match: { kind: "" }, action: {} },
          { match: {}, action: {} },
        ],
      },
    ]);
    expect(policies[0]!.rules).toHaveLength(0);
    expect(policies[1]!.rules).toHaveLength(1);
    expect(policies[1]!.rules[0]!.sourceIndex).toBe(6);
    // 1(rules 非数组) + 6(每条坏规则) —— 注意第 7 条合法。
    expect(warns).toHaveLength(7);
  });

  it("providerRetryPolicies(repo):只读不写,坏 JSON 按未配置", () => {
    const setSetting = vi.fn();
    const good = {
      getSetting: (key: string) =>
        key === SETTING_RETRY_PROVIDER_POLICIES
          ? JSON.stringify([{ provider: "p", rules: [{ match: {}, action: { retry: false } }] }])
          : null,
      setSetting,
    };
    const policies = providerRetryPolicies(good);
    expect(policies).toHaveLength(1);
    expect(setSetting).not.toHaveBeenCalled();

    const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const bad = { getSetting: () => "{oops", setSetting: vi.fn() };
    expect(providerRetryPolicies(bad)).toEqual([]);
    spy.mockRestore();
  });
});

// ---------------------------------------------------------------------------
// 策略选择 / 参数解析 / 消息拼接
// ---------------------------------------------------------------------------

describe("策略选择与参数解析", () => {
  it("resolvePolicy:精确 provider > '*';模型 glob 命中 > 未限模型;平手取数组序", () => {
    const policies = policyOf([
      { provider: "*", rules: [{ match: {}, action: { retry: false } }] },
      { provider: "workbuddy", model: "glm-*", maxRetries: 2 },
      { provider: "workbuddy", maxRetries: 4 },
    ]);
    expect(resolvePolicy(policies, { provider: "workbuddy", model: "glm-5.3-flash" })!.index).toBe(1);
    expect(resolvePolicy(policies, { provider: "workbuddy", model: "hy4flash-free" })!.index).toBe(2);
    // 模型未知 → 不套用模型级策略(无从验证 glob),用 provider 级。
    expect(resolvePolicy(policies, { provider: "workbuddy" })!.index).toBe(2);
    expect(resolvePolicy(policies, { provider: "sensenova" })!.index).toBe(0);
    expect(resolvePolicy([], { provider: "p" })).toBeNull();
  });

  it("resolveRetryProfile:未配置回落全局缺省;部分字段覆盖;毫秒→秒", () => {
    const defaults = { maxAttempts: 10, baseS: 1, capS: 15, jitterRatio: 0.2 };
    const policies = policyOf([
      { provider: "workbuddy", maxRetries: 3, backoff: { initialDelayMs: 2000, maxDelayMs: 60000, jitterRatio: 0.3 } },
      { provider: "partial", maxRetries: 2 },
    ]);
    expect(resolveRetryProfile(policies, { provider: "workbuddy" }, defaults)).toEqual({
      maxAttempts: 3,
      baseS: 2,
      capS: 60,
      jitterRatio: 0.3,
      scoped: true,
    });
    expect(resolveRetryProfile(policies, { provider: "partial" }, defaults)).toEqual({
      maxAttempts: 2,
      baseS: 1,
      capS: 15,
      jitterRatio: 0.2,
      scoped: true,
    });
    expect(resolveRetryProfile(policies, { provider: "no-policy" }, defaults)).toEqual({
      ...defaults,
      scoped: false,
    });
  });

  it("failureMessageOf:detail + raw.text 用换行拼接(不造伪码边界)", () => {
    expect(failureMessageOf({ detail: "111", rawText: "40" })).toBe("111\n40");
    expect(failureMessageOf({ detail: "x" })).toBe("x");
    expect(failureMessageOf({ detail: "x", rawText: "" })).toBe("x");
    // detail 尾数字 + raw 头数字不能拼出原文不存在的 11140。
    const d = decideRetry(fail({ provider: "p", kind: "bad_request", detail: "code 111", rawText: "40 xxx" }), {
      globalCodes: GLOBAL_CODES,
    });
    expect(d.builtinId).toBeNull();
  });

  it("parseResetEpochFromMessage:UTC±偏移 / 无时区 / 解析不出", () => {
    expect(parseResetEpochFromMessage("将在 2026-12-15 02:40:55 UTC+8 重置")).toBe(
      Date.parse("2026-12-15T02:40:55+08:00") / 1000,
    );
    expect(parseResetEpochFromMessage("将在 2026-12-15 02:40:55 UTC+05:30 重置")).toBe(
      Date.parse("2026-12-15T02:40:55+05:30") / 1000,
    );
    // 不留时区 → 按本机时区(与 workbuddy.ts 的文案分支一致)。
    expect(parseResetEpochFromMessage("将在 2026-12-15 02:40:55 重置")).toBe(
      Date.parse("2026-12-15T02:40:55") / 1000,
    );
    expect(parseResetEpochFromMessage("请求过于频繁")).toBeNull();
    expect(parseResetEpochFromMessage("")).toBeNull();
  });

  // 2026-12-25 wb-ai(国际版)实测:上游给的是**英文**文案「will reset at … UTC+8」,
  // 旧实现只认中文「将在 … 重置」→ 解析不出 → cooldownFromMessage 落空。
  it("parseResetEpochFromMessage:英文 will reset at(UTC+8 / UTC+08:00 / 无时区)", () => {
    // 与上游结构化 resetAt 逐字一致(1798140475 = 2026-12-25 03:27:55 UTC+8)。
    expect(parseResetEpochFromMessage("will reset at 2026-12-25 03:27:55 UTC+8")).toBe(1_798_140_475);
    expect(parseResetEpochFromMessage("will reset at 2026-12-25 03:27:55 UTC+08:00")).toBe(1_798_140_475);
    // 大小写不敏感(上游文案大小写不稳)。
    expect(parseResetEpochFromMessage("Will Reset At 2026-12-25 03:27:55 UTC+8")).toBe(1_798_140_475);
    // 不留时区 → 按本机时区。
    expect(parseResetEpochFromMessage("will reset at 2026-12-25 03:27:55")).toBe(
      Date.parse("2026-12-25T03:27:55") / 1000,
    );
    // 英文无 reset 字样也不误匹配(「reset」单独出现不算)。
    expect(parseResetEpochFromMessage("usage will reset eventually")).toBeNull();
  });
});

// ---------------------------------------------------------------------------
// 默认值 = 当前行为(不配置时零行为变化)
// ---------------------------------------------------------------------------

describe("默认值 = 当前行为", () => {
  it("未配置时与 RetryPolicy.shouldRetry 的码表口径逐条一致", () => {
    const policy = new RetryPolicy({
      maxAttempts: 10,
      cooldownFloorS: 0,
      baseS: 1,
      factor: 2,
      capS: 15,
      jitterRatio: 0.2,
      codes: GLOBAL_CODES,
    });
    const cases: Array<{ kind?: string; status?: number }> = [
      { kind: "timeout", status: 504 },
      { kind: "connection", status: 502 },
      { kind: "auth", status: 401 },
      { kind: "bad_request", status: 400 },
      { kind: "rate_limit", status: 429 },
      { kind: "upstream", status: 500 },
      { status: 503 },
      { kind: "client_disconnected" },
    ];
    for (const c of cases) {
      const decision = decideRetry(fail({ provider: "p", kind: c.kind, status: c.status, detail: "上游错误" }), {
        globalCodes: GLOBAL_CODES,
      });
      const expected = policy.shouldRetry({ kind: c.kind, http_status: c.status });
      expect(decision.retry, `${c.kind}/${c.status}`).toBe(expected);
      expect(decision.retrySource, `${c.kind}/${c.status}`).toBe("global-codes");
      expect(decision.builtinId, `${c.kind}/${c.status}`).toBeNull();
      expect(decision.action, `${c.kind}/${c.status}`).toEqual({});
    }
  });

  it("内置规则不会影响与它们无关的错误(522 上游故障照常走码表)", () => {
    const d = decideRetry(
      fail({ provider: "p", kind: "upstream", status: 504, detail: "upstream gateway error" }),
      { globalCodes: GLOBAL_CODES },
    );
    expect(d.builtinId).toBeNull();
    expect(d.gatewaySelfError).toBe(false);
    expect(d.retry).toBe(true);
  });
});
