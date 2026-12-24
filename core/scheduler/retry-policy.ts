/**
 * 每供应商重试与冷却策略 —— 引擎层(纯逻辑,零宿主依赖)。
 *
 * 任务卡:`docs/provider-retry-policy-task.md`(2026-12-15 用户定案:参考 DSH
 * 新版本内核 `@deepseek-ai/dsh-llm`,不用第三方插件做核心参考)。
 *
 * ## 为什么需要「消息级」匹配(实测:`requests-20261215.jsonl` 聚合出 984 种失败形态)
 *
 * 同一 kind/status 下语义完全不同,只看错误码无法分流:
 *
 * | provider  | kind        | status | message                                              | 应有处置                  |
 * |-----------|-------------|--------|------------------------------------------------------|---------------------------|
 * | sensenova | rate_limit  | 429    | `resource pool tpm exhausted`(33×)                  | 短退避重试                |
 * | workbuddy | rate_limit  | 429    | `code=6004 … 将在 2026-12-15 02:40:55 UTC+8 重置`(5×) | 按消息里的时刻冷却,不重试 |
 * | workrally | bad_request | 402    | `WorkRally 积分不足`(7×)                             | 额度耗尽 → 换号 + 长冷却   |
 * | codearts  | bad_request | 400    | `TM.00001050: 您的积分已耗尽`(3×)                    | 额度耗尽 → 换号 + 长冷却   |
 * | trae      | bad_request | 400    | `binding: expr_path=usage … missing required parameter`(2×) | 我们的报文 bug → 不重试不冷却 |
 * | qiniu     | upstream    | 503    | `并发已满…`(25×)                                     | 网关自造 → 绝不冷却端点    |
 *
 * ## 判定顺序(2026-12-15 权威口径,两道筛选 + 一条裁决链)
 *
 * ### 第一道:选「哪条 provider 策略」(resolvePolicy)
 * 得分 = provider(精确=2 / `"*"`=1)× 2 + 模型 glob(带且命中=1 / 否则=0):
 * 5 = 精确+模型;4 = 精确;3 = `"*"`+模型;2 = `"*"`。**高分胜,同分取数组靠前,
 * 模型未知时跳过带 model 的策略**(无从验证 glob)。⚠️ **只有一条策略生效**
 * (不叠加)⇒ 一个 provider 想配两种情形,要写在同一条策略的 rules 里。
 *
 * ### 第二道:策略内选规则(firstRuleMatch)
 * **按数组序,首个命中的生效**。一条规则的多个 match 条件是**与**关系,
 * 留空 = 不限;`match: {}`(四项全空)= **不限条件规则**(匹配该供应商的一切
 * 错误)。它是一条普通规则,放前面会把窄规则吃掉 —— 想要「全部错误都命中」
 * 就放在**最后**(2026-12-16 起不再有专门的「兜底」机制与叙事)。
 *
 * ### 裁决链(decideRetry)
 * ① 网关自造错误硬闸(isGatewaySelfError)→ 短路:不重试、不冷却、不受任何
 *    用户规则影响(「并发已满」/「无可用上游」/「未知模型」不是端点故障);
 * ② 内置规则(BUILTIN_RETRY_RULES,表序首个命中)**与 ③ 用户规则都跑**
 *    —— 不是「内置没命中才跑用户」;
 * ④ 合并处置(mergeActions):内置 → 用户 → **锁定字段回填内置**(11140 的
 *    retry:false / banAccount:true,用户配错翻不掉);
 * ⑤ 重试裁决:内置给了 retry 且(用户没给或该字段被锁)→ 内置;否则用户 →
 *    provider 的 retryableCodes(白名单,不回落全局)→ 全局 retry.codes
 *    (429 是否重试由码表是否含 429 决定,见 backoff.ts);
 * ⑥ 冷却裁决:规则匹配上 ⇒ 规则自己的处置(action.cooldown,含时间点形态,
 *    2026-12-15 (A));没匹配 ⇒ 全局 `retry.logical_cooldown`(缺省 15 分钟)。
 *    `scheduler.cooldown_overrides` 不进冷却兜底链(仅作 `long` 档的日界来源,
 *    见 router)。429 的等待间隔 = 规则 `action.cooldown` 秒数(2026-12-16 定案,
 *    没配走通用退避)。
 *
 * 两条**压过一切**的关系(noteFailure 保证):上游明说的恢复时刻
 * (untilSource:"upstream")、瞬时豁免(TRANSIENT_KINDS:timeout/connection)。
 *
 * ⚠️ 本引擎只裁决「错误码 / 消息」维度:`retryable` 显式否决与 `reset_deadline`
 * 远期否决仍由 `RetryPolicy.shouldRetry`(backoff.ts)把关,接线时(§3.4)由
 * 调用方把两层合并,不要在这里复刻。
 *
 * ## 默认值 = 当前行为
 *
 * 不配置 `retry.provider_policies` 时,{@link decideRetry} 的重试裁决与
 * `RetryPolicy.shouldRetry` 的码表口径逐字一致(kind 小写或状态码命中即重试),
 * 且不产生任何额外处置 —— 「升级即变脸」是不允许的。
 */
import type { SettingsRepo } from "./types.js";
// 时间点形态的合法性判定复用 cooldown-overrides 的同一套(2026-12-15 (A)):
// 另写一份必漂移 —— 面板放行、引擎丢弃 = 静默死规则。
import { parseCooldownOverride } from "./cooldown-target.js";

// ---------------------------------------------------------------------------
// 一、存储结构(任务卡 §3.1,setting 表键 `retry.provider_policies`)
// ---------------------------------------------------------------------------

/** 设置键:JSON 数组,每项一个 provider 策略。 */
export const SETTING_RETRY_PROVIDER_POLICIES = "retry.provider_policies";

/**
 * 消息正则的**长度上限**(任务卡 §3.3-3)。
 *
 * 512 足够表达真实错误文案(实测最长一条 `binding: expr_path=…` 不到 200 字符),
 * 再长基本只可能是复制粘贴事故或恶意构造,直接拒绝比拿它跑正则安全。
 *
 * 🔒 **不暴露成设置项**(2026-12-15 策略可配置化审计定案):这是**技术防护阈值**
 * 不是策略 —— 调大只会放大 ReDoS 风险面,用户没有任何「想调大」的正当诉求
 * (想换匹配写法直接改正则本身即可)。
 */
export const MAX_MESSAGE_REGEX_LENGTH = 512;

/**
 * 冷却处置(任务卡 §3.1 的 `action.cooldown`;2026-12-15 (A) 扩时间点形态)。
 *
 * - `"none"`  = 不冷却
 * - `"short"` / `"long"` = 走冷却接线解析(`long` = 下一个日界,日界来源见
 *   `core/router/router.ts` 的 `longTierTarget`:旧表
 *   `scheduler.cooldown_overrides` 的时间点 > 缺省北京 0 点);
 * - `number`  = 明确秒数(429 的等待间隔也用它 —— 2026-12-16 定案)
 * - **时间点字符串**(2026-12-15 (A)):`"HH:MM"` = 北京 / `"utc HH:MM"` /
 *   `"beijing HH:MM"` = 冷到**下一个**该时刻 —— 与 `scheduler.cooldown_overrides`
 *   同一套写法(`core/scheduler/cooldown-target.ts` 的 `parseCooldownOverride`)。
 *
 * ⚠️ 裸数字串(`"15"`)不认:action 的数字语义是**秒**,字符串数字分钟
 * 会造成双语义,直接拒绝。
 *
 * ⚠️ 时间点形态在**类型层**只表达形状(`HH:MM` / 带 utc/beijing 前缀),
 * 不表达取值范围(`25:00` 这类由解析层 `parseCooldownOverride` 拒绝)——
 * 类型系统做不了时刻范围判定,硬要在类型里表达只会写一堆假精确。
 */
export type CooldownTimePoint =
  | `${number}:${string}`
  | `utc ${string}`
  | `beijing ${string}`;

export type CooldownChoice = "none" | "short" | "long" | number | CooldownTimePoint;

/** 命中规则后的处置(存储形状)。 */
export interface RetryRuleAction {
  /** 是否重试/换档;undefined = 本规则不裁决重试,交下一层(码表)  */
  retry?: boolean;
  /** 冷却策略(秒;short/long 走 provider 覆盖/全局 floor) */
  cooldown?: CooldownChoice;
  /** 从 message 解析重置时刻(`将在 <时刻> 重置` 那种;解析见 {@link parseResetEpochFromMessage}) */
  cooldownFromMessage?: boolean;
  /** 丢参重试(reasoning_effort 那类) */
  stripReasoningEffort?: boolean;
  /** 后台续期凭据;false = 明确不续期(风控码) */
  refreshCredential?: boolean;
  /** 账号级终态(11140:不重试、不换号) */
  banAccount?: boolean;
}

/** 匹配条件:全部满足才命中;空对象 = 不限条件(匹配一切,是普通规则不是特例机制)。 */
export interface RetryRuleMatch {
  /** 上游错误族(小写:rate_limit / auth / upstream / bad_request / timeout / connection / quota_exhausted …) */
  kind?: string;
  /** HTTP 状态码 */
  status?: number;
  /** 上游业务码(11140 / 6004 / TM.00001050);与输入 `code` 大小写不敏感比对 */
  code?: string;
  /**
   * 正则,匹配 `detail + raw.text` 拼接后的文本。
   *
   * ⚠️ 拼接用换行分隔(见 {@link failureMessageOf}):11140 这类按数字边界判定的码
   * 如果 detail 尾数字与 raw 头数字直接相连,会拼出原文不存在的「伪码」。
   */
  message?: string;
}

/** 一条消息级规则。 */
export interface RetryRule {
  match: RetryRuleMatch;
  action: RetryRuleAction;
}

/**
 * 一个 provider 策略(存储形状;对齐 DSH 内核 provider-owned 的 retryPolicy,
 * 但扩展了消息级规则)。
 */
export interface ProviderRetryPolicy {
  /** provider id;`"*"` = 所有 provider 的兜底 */
  provider: string;
  /** 可选:模型级细化,支持 glob(如 `"glm-*"`);缺省 = 该 provider 全部模型 */
  model?: string;
  /** 覆盖 `retry.real_max` / `retry.logical_max`(由调用方按 direct/abstract 选缺省) */
  maxRetries?: number;
  /** kind 级白名单(对齐 DSH 内核 retryableCodes 口径;支持 kind 名与状态码) */
  retryableCodes?: string[];
  /** 退避参数(对齐内核的毫秒口径;as-one 内部秒,解析时换算) */
  backoff?: { initialDelayMs?: number; maxDelayMs?: number; jitterRatio?: number };
  /** 消息级规则:按顺序匹配,首个命中生效,优先于 retryableCodes */
  rules?: RetryRule[];
}

/** 解析后的规则(正则已通过防护校验并编译;非法规则在解析期被丢弃)。 */
export interface CompiledRetryRule {
  /** 在存储数组里的原始下标(诊断/面板回显用;非法条目被丢弃后不重排) */
  sourceIndex: number;
  match: RetryRuleMatch;
  action: RetryRuleAction;
  /** 防护校验通过的正则;`match.message` 未设置时为 null */
  messageRe: RegExp | null;
}

/** 解析后的策略(存储形状 `ProviderRetryPolicy` 的可用形态)。 */
export interface CompiledProviderRetryPolicy {
  /** 在存储数组里的原始下标 */
  sourceIndex: number;
  provider: string;
  /** 原始 glob(展示用);null = 未配置 */
  model: string | null;
  /** glob 编译结果;null = 未配置(该 provider 全部模型) */
  modelRe: RegExp | null;
  /** null = 未配置 */
  maxRetries: number | null;
  /** null = 未配置(空数组/重复/含空串都按未配置处理 —— 对齐内核校验口径) */
  retryableCodes: ReadonlySet<string> | null;
  /** 退避参数(秒;null = 未配置) */
  backoff: { baseS: number | null; capS: number | null; jitterRatio: number | null };
  rules: CompiledRetryRule[];
}

// ---------------------------------------------------------------------------
// 二、网关自造错误硬闸(任务卡 §3.3-1)
// ---------------------------------------------------------------------------

/**
 * 网关**自造**错误的签名。
 *
 * 这些文案不是上游返回的,而是 as-one 自己生成的:
 * - `并发已满`   —— `core/gateway/http.ts` 的 `ALL_BUSY_DETAIL`(commit 拿不到租约)
 * - `无可用上游` —— `src/gateway-upstream.ts` 的 plan 失败
 * - `未知模型`   —— `src/components/api-interface/chat.ts` 路由层 404(含
 *   `src/llm-adapter.ts` 的 `As One 未知模型:…`,被本签名包含)
 *
 * ⚠️ 刻意**只收** commit 之前抛出的那几类(2026-12-15 复核):`noteFailure`
 * 只在 `router.finish()` 里执行(`core/router/router.ts:803`),这些错误根本到不了
 * 记账环节 —— 加硬闸是为了防止新引擎里一条宽泛用户规则把它们误判成端点故障。
 * 不把「上游 200 但未返回任何内容」收进来:那条是**确实打过上游**的信号,
 * 该按端点失败处理("空响应重试"是内核 9 个 retryChoice 之一)。
 *
 * ⚠️ 2026-12-22 补记:原「首字节超时」(90s 闸门 + 短冷却)与 300s 流中途空闲
 * abort 已按用户定案从 `src/gateway-upstream.ts` 整体移除 —— 网关自造的
 * 首字节超时文案与对应短冷却分支均不再存在,上游挂住时由客户端/调用方 signal
 * 控制。本签名清单不变,仍只收「没请求过上游」的三种自造文案。
 *
 * 🔒 **为什么不暴露成设置项**(2026-12-15 策略可配置化审计定案):这些文案是
 * **本网关自己生成的**事实清单(与代码生成点一一对应),暴露 = 允许把「并发已满」
 * /「无可用上游」这类**自造错误**当成端点故障来重试与冷却 —— 那会让网关
 * 自己的拥塞去惩罚无辜端点。硬闸就是硬闸。
 */
export const GATEWAY_SELF_ERROR_SIGNATURES: readonly string[] = [
  "并发已满",
  "无可用上游",
  "未知模型",
];

/** 文本是否命中「网关自造错误」签名。命中 → 引擎直接短路(不重试、不冷却)。 */
export function isGatewaySelfError(text: string): boolean {
  if (typeof text !== "string" || text === "") return false;
  return GATEWAY_SELF_ERROR_SIGNATURES.some((signature) => text.includes(signature));
}

// ---------------------------------------------------------------------------
// 三、消息正则防护(任务卡 §3.3-3)
// ---------------------------------------------------------------------------

/** 正则编译结果(失败时带原因,调用方转成 warn)。 */
export type MessageRegexCheck =
  | { ok: true; re: RegExp }
  | { ok: false; reason: string };

/**
 * 编译用户提供的消息正则,三道防护:
 *
 * 1. 长度上限 {@link MAX_MESSAGE_REGEX_LENGTH};
 * 2. 拒绝嵌套量词(ReDoS 形态,见 {@link hasNestedQuantifier});
 * 3. 编译失败 → 返回原因(由调用方忽略该规则并 warn,**绝不抛**)。
 *
 * 用户配置来自 setting 表,任何一条坏规则都不能让网关起不来。
 */
export function compileMessageRegex(source: string): MessageRegexCheck {
  if (typeof source !== "string" || source === "") {
    return { ok: false, reason: "message 必须是非空字符串" };
  }
  if (source.length > MAX_MESSAGE_REGEX_LENGTH) {
    return {
      ok: false,
      reason: `超过 ${MAX_MESSAGE_REGEX_LENGTH} 字符上限(实际 ${source.length})`,
    };
  }
  if (hasNestedQuantifier(source)) {
    return { ok: false, reason: "含嵌套量词(ReDoS 风险形态,如 (a+)+)" };
  }
  try {
    return { ok: true, re: new RegExp(source) };
  } catch (err) {
    const message = err instanceof Error ? err.message : String(err);
    return { ok: false, reason: `正则语法错误:${message}` };
  }
}

/**
 * 是否含**嵌套量词**(ReDoS 经典形态)。
 *
 * 判据刻意简单、宁可从严:组内出现**无界**量词(`*` / `+` / `{n,}`),
 * 且该组本身又跟着**无界**量词 —— `(a+)+` / `(.*)*` / `(\w+\s?)*` 都会被拒。
 * 界定量词之间不算(`(a+){2,3}`、`(?:https?://)?` 放行):它们不会指数回溯。
 *
 * ⚠️ 只做形态判定,不做完整 NFA 分析 —— 用户规则是「错误文案匹配器」,
 * 真实配置里没有复杂回溯需求;误杀比放行一个能卡死网关的表达式划算。
 *
 * 扫描要点:
 * - 字符类 `[...]` 内的 `(`/`)`/量词都是字面量,必须先跳过;
 * - `\x` 转义跳过下一个字符;
 * - 组前缀 `(?:` `(?=` `(?!` `(?<=` `(?<!` `(?<name>` 里的 `?` **不是**量词;
 * - 内层组的无界量词要**上抛**给外层(否则 `((a+))+` 漏判)。
 */
export function hasNestedQuantifier(source: string): boolean {
  // 每层组:组内是否出现过「无界量词」。
  const stack: boolean[] = [];
  let inClass = false;
  for (let i = 0; i < source.length; i += 1) {
    const ch = source[i]!;
    if (inClass) {
      if (ch === "\\") i += 1;
      else if (ch === "]") inClass = false;
      continue;
    }
    if (ch === "\\") {
      i += 1;
      continue;
    }
    if (ch === "[") {
      inClass = true;
      continue;
    }
    if (ch === "(") {
      stack.push(false);
      // 跳过组前缀里的 `?`(它不是量词)。
      if (source[i + 1] === "?") {
        const c2 = source[i + 2];
        if (c2 === ":" || c2 === "=" || c2 === "!") {
          i += 2;
        } else if (c2 === "<" && (source[i + 3] === "=" || source[i + 3] === "!")) {
          i += 3;
        } else if (c2 === "<") {
          // 命名组 `(?<name>…`:跳过 `?<`,名字本身是普通字符。
          i += 2;
        }
      }
      continue;
    }
    if (ch === ")") {
      const hasUnboundedInside = stack.pop() ?? false;
      if (hasUnboundedInside && unboundedQuantifierAt(source, i + 1)) {
        return true;
      }
      // 嵌套组的内层无界量词上抛给外层组,否则 `((a+))+` 漏判。
      if (hasUnboundedInside && stack.length > 0) stack[stack.length - 1] = true;
      continue;
    }
    if (unboundedQuantifierAt(source, i) && stack.length > 0) {
      stack[stack.length - 1] = true;
    }
  }
  return false;
}

/** `index` 处是不是**无界**量词(`*` / `+` / `{n,}`)。 */
function unboundedQuantifierAt(source: string, index: number): boolean {
  const ch = source[index];
  if (ch === "*" || ch === "+") return true;
  if (ch === "{") {
    const match = /^\{(\d+)(?:,(\d*))?\}/.exec(source.slice(index));
    if (match === null) return false;
    // `{n}` / `{n,m}` = 有界;`{n,}` = 无界。
    return match[2] === "";
  }
  return false;
}

// ---------------------------------------------------------------------------
// 四、解析与校验(坏条目跳过 + warn,绝不抛)
// ---------------------------------------------------------------------------

/** 统一前缀,方便日志检索(「为什么配置没生效」时先 grep 这个)。 */
function warn(message: string): void {
  console.warn(`[retry-policy] ${message}`);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * 解析 `retry.provider_policies` 的原始字符串。
 *
 * 校验策略(与内核对 `retryableCodes` 的校验口径对齐,但**不抛**):
 * - 顶层坏 JSON / 非数组 → 整体按未配置处理 + warn;
 * - 必填 `provider` 缺失/非法 → 跳过该条策略 + warn;
 * - 可选字段(`model` / `maxRetries` / `backoff` / `retryableCodes`)非法 →
 *   只丢弃**该字段** + warn(策略里其它字段和规则仍然有用);
 * - 单条规则任一字段非法(含正则三项防护)→ 丢弃**该规则** + warn(任务卡 §四);
 * - `retryableCodes` 必须非空、无重复、每项非空字符串(内核校验口径);
 *   任一违反 → 该字段按未配置处理。
 */
export function parseProviderRetryPolicies(
  raw: string | null | undefined,
): CompiledProviderRetryPolicy[] {
  if (raw === null || raw === undefined) return [];
  const text = String(raw).trim();
  if (text === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    warn(`${SETTING_RETRY_PROVIDER_POLICIES} 不是合法 JSON,已按未配置处理`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    warn(`${SETTING_RETRY_PROVIDER_POLICIES} 必须是数组,已按未配置处理`);
    return [];
  }
  const out: CompiledProviderRetryPolicy[] = [];
  parsed.forEach((entry, index) => {
    const label = `${SETTING_RETRY_PROVIDER_POLICIES}[${index}]`;
    if (!isPlainObject(entry)) {
      warn(`${label} 不是对象,已跳过`);
      return;
    }
    const provider = entry.provider;
    if (typeof provider !== "string" || provider.trim() === "") {
      warn(`${label}.provider 必须是非空字符串,已跳过该条策略`);
      return;
    }
    const policy: CompiledProviderRetryPolicy = {
      sourceIndex: index,
      provider: provider.trim(),
      model: null,
      modelRe: null,
      maxRetries: null,
      retryableCodes: null,
      backoff: { baseS: null, capS: null, jitterRatio: null },
      rules: parseRules(entry.rules, label),
    };
    if (entry.model !== undefined) {
      if (typeof entry.model === "string" && entry.model.trim() !== "") {
        policy.model = entry.model.trim();
        policy.modelRe = globToRegExp(policy.model);
      } else {
        warn(`${label}.model 必须是非空字符串,已忽略该字段`);
      }
    }
    if (entry.maxRetries !== undefined) {
      const value = entry.maxRetries;
      if (typeof value === "number" && Number.isInteger(value) && value >= 0) {
        policy.maxRetries = value;
      } else {
        warn(`${label}.maxRetries 必须是非负整数,已忽略该字段`);
      }
    }
    policy.retryableCodes = parseRetryableCodes(entry.retryableCodes, label);
    policy.backoff = parseBackoff(entry.backoff, label);
    out.push(policy);
  });
  return out;
}

/** 从 setting 表读并解析(`setSetting` 缺失时返回空表;不写回、不抛)。 */
export function providerRetryPolicies(repo: SettingsRepo): CompiledProviderRetryPolicy[] {
  try {
    return parseProviderRetryPolicies(repo.getSetting(SETTING_RETRY_PROVIDER_POLICIES));
  } catch {
    // 读设置本身出错也不能拖垮调用方(与 backoff.ts 的播种失败同一个兜底口径)。
    return [];
  }
}

function parseRules(raw: unknown, label: string): CompiledRetryRule[] {
  if (raw === undefined || raw === null) return [];
  if (!Array.isArray(raw)) {
    warn(`${label}.rules 不是数组,已忽略该字段`);
    return [];
  }
  const out: CompiledRetryRule[] = [];
  raw.forEach((entry, index) => {
    const ruleLabel = `${label}.rules[${index}]`;
    if (!isPlainObject(entry)) {
      warn(`${ruleLabel} 不是对象,已跳过该规则`);
      return;
    }
    const match = parseMatch(entry.match, ruleLabel);
    if (match === null) return;
    const action = parseAction(entry.action, ruleLabel);
    if (action === null) return;
    let messageRe: RegExp | null = null;
    if (match.message !== undefined) {
      const check = compileMessageRegex(match.message);
      if (!check.ok) {
        warn(`${ruleLabel}.match.message 已忽略该规则:${check.reason}`);
        return;
      }
      messageRe = check.re;
    }
    out.push({ sourceIndex: index, match, action, messageRe });
  });
  return out;
}

/** 解析 match;任一字段类型非法 → 整条规则作废(丢字段会悄悄放大匹配面,更危险)。 */
function parseMatch(raw: unknown, label: string): RetryRuleMatch | null {
  if (!isPlainObject(raw)) {
    warn(`${label}.match 缺失或不是对象,已跳过该规则`);
    return null;
  }
  const match: RetryRuleMatch = {};
  if (raw.kind !== undefined) {
    if (typeof raw.kind !== "string" || raw.kind.trim() === "") {
      warn(`${label}.match.kind 必须是非空字符串,已跳过该规则`);
      return null;
    }
    match.kind = raw.kind.trim();
  }
  if (raw.status !== undefined) {
    if (typeof raw.status !== "number" || !Number.isFinite(raw.status)) {
      warn(`${label}.match.status 必须是数字,已跳过该规则`);
      return null;
    }
    match.status = Math.trunc(raw.status);
  }
  if (raw.code !== undefined) {
    if (typeof raw.code !== "string" || raw.code.trim() === "") {
      warn(`${label}.match.code 必须是非空字符串,已跳过该规则`);
      return null;
    }
    match.code = raw.code.trim();
  }
  if (raw.message !== undefined) {
    if (typeof raw.message !== "string" || raw.message === "") {
      warn(`${label}.match.message 必须是非空字符串,已跳过该规则`);
      return null;
    }
    match.message = raw.message;
  }
  return match;
}

const ACTION_BOOLEAN_FIELDS = [
  "retry",
  "cooldownFromMessage",
  "stripReasoningEffort",
  "refreshCredential",
  "banAccount",
] as const;

/** 解析 action;任一字段类型非法 → 整条规则作废(与 match 同一口径)。 */
function parseAction(raw: unknown, label: string): RetryRuleAction | null {
  if (!isPlainObject(raw)) {
    warn(`${label}.action 缺失或不是对象,已跳过该规则`);
    return null;
  }
  const action: RetryRuleAction = {};
  for (const field of ACTION_BOOLEAN_FIELDS) {
    const value = raw[field];
    if (value === undefined) continue;
    if (typeof value !== "boolean") {
      warn(`${label}.action.${field} 必须是布尔值,已跳过该规则`);
      return null;
    }
    action[field] = value;
  }
  if (raw.cooldown !== undefined) {
    const cooldown = raw.cooldown;
    if (typeof cooldown === "number") {
      if (!Number.isFinite(cooldown) || cooldown < 0) {
        warn(`${label}.action.cooldown 必须是非负秒数,已跳过该规则`);
        return null;
      }
      action.cooldown = cooldown;
    } else if (typeof cooldown === "string") {
      if (cooldown === "none" || cooldown === "short" || cooldown === "long") {
        action.cooldown = cooldown;
      } else {
        // 2026-12-15 (A):时间点形态 —— "HH:MM"(北京)/"utc HH:MM"/"beijing HH:MM"。
        // 裸数字串("15")不认:action 的数字语义是秒,字符串数字分钟会造成双语义。
        // 归一成补零写法,让同一时刻的不同书写落库同形。
        const parsed = parseCooldownOverride(cooldown);
        if (parsed !== null && typeof parsed !== "number") {
          // 归一成补零写法,让同一时刻的不同书写落库同形。
          // 类型层只表达形状(`HH:MM` / 带前缀),取值范围由解析层把关。
          action.cooldown =
            parsed.tz === "utc"
              ? (`utc ${parsed.at}` as CooldownTimePoint)
              : (parsed.at as CooldownTimePoint);
        } else {
          warn(
            `${label}.action.cooldown 必须是 none/short/long、非负秒数或时间点("HH:MM"/"utc HH:MM"),已跳过该规则`,
          );
          return null;
        }
      }
    } else {
      warn(`${label}.action.cooldown 必须是 none/short/long、非负秒数或时间点("HH:MM"/"utc HH:MM"),已跳过该规则`);
      return null;
    }
  }
  return action;
}

/** 对齐内核校验:非空、无重复、每项非空字符串;违反 → 字段作废 + warn。 */
function parseRetryableCodes(raw: unknown, label: string): ReadonlySet<string> | null {
  if (raw === undefined || raw === null) return null;
  if (!Array.isArray(raw)) {
    warn(`${label}.retryableCodes 不是数组,已忽略该字段`);
    return null;
  }
  if (raw.length === 0) {
    warn(`${label}.retryableCodes 是空数组,已忽略该字段(内核校验:非空)`);
    return null;
  }
  const out = new Set<string>();
  for (const item of raw) {
    if (typeof item !== "string" || item.trim() === "") {
      warn(`${label}.retryableCodes 每项必须是非空字符串,已忽略该字段`);
      return null;
    }
    const normalized = item.trim().toLowerCase();
    if (out.has(normalized)) {
      warn(`${label}.retryableCodes 含重复项「${item}」,已忽略该字段(内核校验:无重复)`);
      return null;
    }
    out.add(normalized);
  }
  return out;
}

/** 退避参数(内核是毫秒口径,as-one 内部秒 —— 这里换算)。 */
function parseBackoff(
  raw: unknown,
  label: string,
): CompiledProviderRetryPolicy["backoff"] {
  const out: CompiledProviderRetryPolicy["backoff"] = {
    baseS: null,
    capS: null,
    jitterRatio: null,
  };
  if (raw === undefined || raw === null) return out;
  if (!isPlainObject(raw)) {
    warn(`${label}.backoff 不是对象,已忽略该字段`);
    return out;
  }
  const initial = raw.initialDelayMs;
  if (initial !== undefined) {
    if (typeof initial === "number" && Number.isFinite(initial) && initial > 0) {
      out.baseS = initial / 1000;
    } else {
      warn(`${label}.backoff.initialDelayMs 必须是正数(毫秒),已忽略该字段`);
    }
  }
  const max = raw.maxDelayMs;
  if (max !== undefined) {
    if (typeof max === "number" && Number.isFinite(max) && max > 0) {
      out.capS = max / 1000;
    } else {
      warn(`${label}.backoff.maxDelayMs 必须是正数(毫秒),已忽略该字段`);
    }
  }
  const jitter = raw.jitterRatio;
  if (jitter !== undefined) {
    if (typeof jitter === "number" && Number.isFinite(jitter) && jitter >= 0 && jitter <= 1) {
      out.jitterRatio = jitter;
    } else {
      warn(`${label}.backoff.jitterRatio 必须是 0..1 之间的数,已忽略该字段`);
    }
  }
  return out;
}

const GLOB_SPECIAL = /[\\^$.*+?()[\]{}|]/;

/** glob → 正则(`*` 任意串、`?` 单字符;其余字面转义;大小写不敏感)。 */
function globToRegExp(glob: string): RegExp {
  let source = "^";
  for (const ch of glob) {
    if (ch === "*") source += ".*";
    else if (ch === "?") source += ".";
    else source += GLOB_SPECIAL.test(ch) ? `\\${ch}` : ch;
  }
  return new RegExp(`${source}$`, "i");
}

// ---------------------------------------------------------------------------
// 五、内置默认规则(任务卡 §3.3-2:不可被配置删除)
// ---------------------------------------------------------------------------

/** action 的字段名(用于表达「锁定字段」)。 */
export type RetryActionField = keyof RetryRuleAction;

/**
 * 一条内置规则。
 *
 * - `provider` 有值 = 该判据只对这个 provider 有意义(镜像现有调用点的闸门,
 *   如 `isWorkbuddyChannelReject` 只对 protocol=workbuddy、trae 风控码只对 trae);
 * - `locked` 列出**不可被用户规则覆盖**的 action 字段(安全闸);
 * - `messageRe` 是编译好的匹配器(带 `i` 等标志的在这里直接给 RegExp)。
 */
export interface BuiltinRetryRule {
  /** 稳定 id(诊断/面板展示/测试断言用) */
  id: string;
  provider?: string;
  match: RetryRuleMatch;
  action: RetryRuleAction;
  locked: readonly RetryActionField[];
  messageRe: RegExp | null;
}

/** 11128 渠道校验一族(与 `isChannelRejectDetail` 逐条对齐,合成一个正则)。 */
const CHANNEL_REJECT_SOURCE = [
  String.raw`"code"\s*:\s*11128(?!\d)`,
  String.raw`code\s+11128(?!\d)`,
  String.raw`(?<!\d)11128(?!\d)`,
  "渠道校验",
  "channel_reject",
  "不是官方客户端",
  "conversation id missing",
  "first message is not system prompt",
]
  .map((part) => `(?:${part})`)
  .join("|");

/**
 * 上下文超窗的**文案点名**判据(与 `src/gateway-upstream-context.ts` 的
 * `CONTEXT_OVERFLOW_PATTERNS` 同源)。
 *
 * ⚠️ 引擎只做「文案点名」这一档:`isContextOverflow` 的 token 比例启发式、
 * `isMaskedOverflow`(伪装成调用失败的超限)以及「明确否决」表(图片/附件/
 * 上游调用故障)都依赖 token 估算,不在本引擎的输入里 —— 那两层仍由
 * `src/gateway-upstream-context.ts` 保留,接线任务负责合并,不要在这里复刻。
 */
const CONTEXT_OVERFLOW_SOURCE = [
  String.raw`context[_ ]length`,
  String.raw`maximum context`,
  String.raw`context window`,
  String.raw`prompt is too long`,
  String.raw`input is too long`,
  String.raw`too many tokens`,
  String.raw`maximum number of tokens`,
  String.raw`exceed(?:s|ed)? (?:the )?(?:maximum|max)`,
  String.raw`token(?:s)? limit`,
  String.raw`输入(?:内容)?(?:过长|超出|太长)`,
  String.raw`上下文(?:长度|窗口)`,
  String.raw`超出(?:模型)?(?:上下文|长度|窗口)`,
]
  .map((part) => `(?:${part})`)
  .join("|");

const REASONING_EFFORT_SOURCE = String.raw`(?:reasoning[_ ]?effort|unsupported.*(reasoning|thinking))`;

/**
 * **内置规则表**(顺序即优先级)。全部来自现有硬编码匹配器
 * (`src/gateway-upstream-errors.ts`),作为「默认规则」先跑:
 * 用户规则不能删除它们,只能覆盖未锁定的 action 字段。
 *
 * 顺序依据现有判定链:封号(11140)最优先(`canFailover` 第一句就查它),
 * 其次渠道拦截,再次风控码,最后是「超窗/丢参」这两类文案例外。
 *
 * 🔒 **为什么不暴露成设置项**(2026-12-15 策略可配置化审计定案,用户已定):
 * 这五条是**安全闸**,不是偏好:
 * - `workbuddy-ban-11140`:账号级封禁,锁定 `retry:false` + `banAccount:true`
 *   —— 暴露 = 用户能关掉「封号后不再换号继续打同一台设备」的保护
 *   (那是设备指纹连坐的触发条件);
 * - `workbuddy-channel-reject-11128`:锁定 `cooldown:none` —— 暴露 = 用户能让
 *   「内容不合规」把账号打进 15 分钟冷宫;
 * - `trae-risk-control-4015`:锁定 `refreshCredential:false` —— 暴露 = 风控码
 *   也去刷新凭据,既无效又会把风控触发得更勤;
 * - `context-overflow`:锁定 `retry:false` + `cooldown:none` —— 超窗重试必然
 *   同样失败,冷却端点只是误伤;
 * - `reasoning-effort`:`locked: []`(唯独不锁的一条)—— 用户若明确想改这条
 *   处置,允许。
 * ⇒ 面板**只读列出**本表的 id / provider / match 摘要 / action / locked 字段,
 * 并标注「内置安全闸,不可修改」(由 settings-page 落地);引擎侧不提供编辑口。
 */
export const BUILTIN_RETRY_RULES: readonly BuiltinRetryRule[] = [
  {
    id: "workbuddy-ban-11140",
    // 判据与 isWorkbuddyBanError 一致(数字边界:111401 / 1114000 不算)。
    // 刻意**不**按 provider 闸门:现有 canFailover / canFailoverMember 对任何
    // provider 都先查它,内置默认必须等于当前行为。
    match: { message: String.raw`(?<!\d)11140(?!\d)` },
    // 账号级终态:不重试、不换号(换号继续打同一台设备正是指纹连坐的触发条件)。
    action: { retry: false, banAccount: true },
    // 这两条是「用户配错不能弄丢」的核心:宽泛规则改不动它们。
    locked: ["retry", "banAccount"],
    messageRe: /(?<!\d)11140(?!\d)/,
  },
  {
    id: "workbuddy-channel-reject-11128",
    provider: "workbuddy",
    // 现有闸门:protocol=workbuddy + kind=bad_request + isChannelRejectDetail。
    // 网关的 bad_request 对应 UpstreamErrorKind.BadRequest = "bad_request"。
    match: { kind: "bad_request", message: CHANNEL_REJECT_SOURCE },
    // voidAttempt 语义:不记失败、不冷却;内容救援阶梯(neutralize/perturb)
    // 在网关侧继续跑,所以重试视为允许。
    action: { retry: true, cooldown: "none" },
    // 「内容不合规不该罚端点」:这条安全逻辑不能被配置改成冷却。
    locked: ["cooldown"],
    messageRe: new RegExp(CHANNEL_REJECT_SOURCE),
  },
  {
    id: "trae-risk-control-4015",
    provider: "trae",
    // 现有调用点按 provider=trae 闸门;detail 与 raw.text 都要看(trae 的
    // classifyError 在 401/403 时只给「认证失败」,上游 body 留在 raw 里)。
    match: { message: String.raw`(?<!\d)401[59](?!\d)` },
    // 风控码:刷新凭据既无效、又会把风控触发得更勤 —— 明确不续期。
    action: { refreshCredential: false },
    locked: ["refreshCredential"],
    messageRe: /(?<!\d)401[59](?!\d)/,
  },
  {
    id: "context-overflow",
    // 超窗文案点名(不看 kind 的做法与 isContextOverflow 第 1 档一致)。
    match: { message: CONTEXT_OVERFLOW_SOURCE },
    // 请求本身太大:重试必然同样失败,冷却端点只是误伤。
    action: { retry: false, cooldown: "none" },
    locked: ["retry", "cooldown"],
    messageRe: new RegExp(CONTEXT_OVERFLOW_SOURCE, "i"),
  },
  {
    id: "reasoning-effort",
    // 与 isReasoningEffortRejection 完全同源(文案点名 reasoning 才认)。
    match: { message: REASONING_EFFORT_SOURCE },
    // 丢参重试(用户 m09081:只原样透传,上游报相关错误则丢弃该参数)。
    action: { retry: true, stripReasoningEffort: true },
    // 不锁:用户若明确想改这条处置,允许。
    locked: [],
    messageRe: new RegExp(REASONING_EFFORT_SOURCE, "i"),
  },
];

// ---------------------------------------------------------------------------
// 六、判定(任务卡 §3.2)
// ---------------------------------------------------------------------------

/** 一次失败的输入(由接线层从 UpstreamError 摘出来)。 */
export interface RetryFailureInput {
  /** 端点的 provider id(用于策略选择与内置规则的 provider 闸门) */
  provider: string;
  /** 端点模型(`model` glob 匹配用;缺省时不套用模型级策略) */
  model?: string;
  /** 上游错误族(小写:rate_limit / auth / upstream / bad_request / timeout / connection / quota_exhausted …) */
  kind?: string;
  /** HTTP 状态码 */
  status?: number;
  /** 上游业务码(可选;没有就只走 kind/status/message) */
  code?: string;
  /** 错误 detail(现有口径:连接器 message / 上游 body 摘要) */
  detail: string;
  /** 上游原始 body 文本(可选;trae 4015 这类码只在 raw 里出现) */
  rawText?: string;
}

/**
 * 消息级匹配的**文本口径**:`detail + "\n" + raw.text`。
 *
 * 为什么用换行分隔而不是直接相连:11140 / 4015 这类码按**数字边界**判定,
 * 若 detail 末尾是 `111`、raw 开头是 `40`,直接拼会造出原文不存在的伪码。
 */
export function failureMessageOf(
  input: Pick<RetryFailureInput, "detail" | "rawText">,
): string {
  const detail = typeof input.detail === "string" ? input.detail : "";
  const raw = typeof input.rawText === "string" ? input.rawText : "";
  return raw === "" ? detail : `${detail}\n${raw}`;
}

/** 策略选择结果(含原始下标,便于诊断/面板回显)。 */
export interface PolicySelection {
  index: number;
  policy: CompiledProviderRetryPolicy;
}

/**
 * 选出该 (provider, model) 适用的策略。
 *
 * 优先级(都是「首个出现者胜」,与规则数组的序语义一致):
 * 1. provider 精确匹配 > `"*"` 兜底;
 * 2. 同档位里,模型 glob 命中 > 未限模型;
 * 3. 再平手 → 数组序靠前。
 *
 * 选定后**整条策略**生效(规则、retryableCodes、maxRetries、backoff 一起),
 * 不与兜底策略逐字段合并 —— `"*"` 的语义是「没有更具体策略时才用」。
 */
export function resolvePolicy(
  policies: readonly CompiledProviderRetryPolicy[],
  target: { provider: string; model?: string },
): PolicySelection | null {
  const provider = (target.provider ?? "").trim().toLowerCase();
  const model = (target.model ?? "").trim();
  let best: PolicySelection | null = null;
  let bestScore = -1;
  policies.forEach((policy, index) => {
    const candidateProvider = policy.provider.trim().toLowerCase();
    let providerScore: number;
    if (candidateProvider === provider) providerScore = 2;
    else if (candidateProvider === "*") providerScore = 1;
    else return;
    let modelScore = 0;
    if (policy.modelRe !== null) {
      // 模型未知时不套用模型级策略(无从验证 glob);未限模型的策略照常适用。
      if (model === "" || !policy.modelRe.test(model)) return;
      modelScore = 1;
    }
    const score = providerScore * 2 + modelScore;
    if (score > bestScore) {
      bestScore = score;
      best = { index, policy };
    }
  });
  return best;
}

/** 引擎判定结果(接线层直接消费)。 */
export interface RetryDecision {
  /** 网关自造错误硬闸是否命中(命中时其余字段固定为 retry:false + cooldown:"none") */
  gatewaySelfError: boolean;
  /** 是否重试/换档(码表口径) */
  retry: boolean;
  /** 「是否重试」这个裁决来自哪一层(诊断/测试断言用) */
  retrySource: "gateway-self" | "builtin-rule" | "provider-rule" | "provider-codes" | "global-codes";
  /** 命中的内置规则 id(内置表按序首个命中);未命中 → null */
  builtinId: string | null;
  /** 命中的用户规则位置(策略选中且规则命中);未命中 → null */
  matchedRule: { policyIndex: number; ruleIndex: number } | null;
  /** 合并后的处置(内置锁定字段已回填;无规则命中时为 `{}`) */
  action: RetryRuleAction;
}

/**
 * 一次失败的完整判定(优先级见模块头)。
 *
 * 纯函数:不读墙钟、不写设置、不发网络;所有输入显式传入。
 */
export function decideRetry(
  input: RetryFailureInput,
  opts: {
    policies?: readonly CompiledProviderRetryPolicy[];
    /** 全局 `retry.codes`(小写集合,由调用方从 backoff.ts 的 `retryCodes()` 取) */
    globalCodes?: ReadonlySet<string>;
  } = {},
): RetryDecision {
  const policies = opts.policies ?? [];
  const globalCodes = opts.globalCodes ?? new Set<string>();
  const text = failureMessageOf(input);

  // ① 网关自造错误硬闸:直接短路,不受任何用户规则影响(§3.3-1)。
  if (isGatewaySelfError(text)) {
    return {
      gatewaySelfError: true,
      retry: false,
      retrySource: "gateway-self",
      builtinId: null,
      matchedRule: null,
      action: { retry: false, cooldown: "none" },
    };
  }

  // ② 内置规则(默认规则,按表序首个命中)。
  const builtin = firstBuiltinMatch(input, text);

  // ③ 用户规则(仅当策略选中;按数组序首个命中)。
  const selection = resolvePolicy(policies, { provider: input.provider, model: input.model });
  const userRule =
    selection === null ? null : firstRuleMatch(selection.policy.rules, input, text);

  // ④ 合并处置:用户覆盖非锁定字段,锁定字段以内置为准。
  const action = mergeActions(builtin, userRule);

  // ⑤ 重试裁决:先看规则,再回落码表。
  const builtinRetry = builtin?.action.retry;
  const userRetry = userRule?.action.retry;
  const retryLocked = builtin !== null && builtin.locked.includes("retry");
  // 两个变量在同一分支里成对赋值 —— 让 TS 能证明「用到 retry 时 retrySource 已赋值」。
  let retry: boolean;
  let retrySource: RetryDecision["retrySource"];
  if (builtinRetry !== undefined && (userRetry === undefined || retryLocked)) {
    retry = builtinRetry;
    retrySource = "builtin-rule";
  } else if (userRetry !== undefined) {
    retry = userRetry;
    retrySource = "provider-rule";
  } else {
    // 策略配了 retryableCodes 就以它为准(白名单语义:命中重试、不命中不重试),
    // 不再回落全局码表 —— 否则「按供应商限制」形同虚设。
    const policyCodes = selection?.policy.retryableCodes ?? null;
    if (policyCodes !== null) {
      retry = codesMatch(policyCodes, input);
      retrySource = "provider-codes";
    } else {
      retry = codesMatch(globalCodes, input);
      retrySource = "global-codes";
    }
  }

  return {
    gatewaySelfError: false,
    retry,
    retrySource,
    builtinId: builtin === null ? null : builtin.id,
    matchedRule:
      selection === null || userRule === null
        ? null
        : { policyIndex: selection.policy.sourceIndex, ruleIndex: userRule.sourceIndex },
    action,
  };
}

function firstBuiltinMatch(
  input: RetryFailureInput,
  text: string,
): BuiltinRetryRule | null {
  const provider = (input.provider ?? "").trim().toLowerCase();
  for (const rule of BUILTIN_RETRY_RULES) {
    if (rule.provider !== undefined && rule.provider.toLowerCase() !== provider) continue;
    if (matchesRuleMatch(rule.match, rule.messageRe, input, text)) return rule;
  }
  return null;
}

function firstRuleMatch(
  rules: readonly CompiledRetryRule[],
  input: RetryFailureInput,
  text: string,
): CompiledRetryRule | null {
  for (const rule of rules) {
    if (matchesRuleMatch(rule.match, rule.messageRe, input, text)) return rule;
  }
  return null;
}

/** 四个匹配维度:kind / status / code / message 全部满足才算命中。 */
function matchesRuleMatch(
  match: RetryRuleMatch,
  messageRe: RegExp | null,
  input: RetryFailureInput,
  text: string,
): boolean {
  if (match.kind !== undefined) {
    const kind = (input.kind ?? "").trim().toLowerCase();
    if (kind !== match.kind.trim().toLowerCase()) return false;
  }
  if (match.status !== undefined) {
    if (input.status === undefined || Math.trunc(input.status) !== match.status) return false;
  }
  if (match.code !== undefined) {
    const code = (input.code ?? "").trim().toLowerCase();
    if (code === "" || code !== match.code.trim().toLowerCase()) return false;
  }
  if (messageRe !== null && !messageRe.test(text)) return false;
  return true;
}

/**
 * 合并内置与用户规则的处置。
 *
 * - 只有内置 → 内置 action;
 * - 只有用户 → 用户 action(用户自己的规则不受锁定约束);
 * - 两者都有 → 用户字段覆盖内置,**锁定字段回填内置值**(安全闸:
 *   用户配错不能让 11140 的 retry:false / banAccount:true 被翻掉)。
 */
function mergeActions(
  builtin: BuiltinRetryRule | null,
  userRule: CompiledRetryRule | null,
): RetryRuleAction {
  if (builtin === null && userRule === null) return {};
  if (builtin === null) return { ...userRule!.action };
  if (userRule === null) return { ...builtin.action };
  const lockedValues: RetryRuleAction = {};
  for (const field of builtin.locked) {
    const value = builtin.action[field];
    if (value !== undefined) {
      (lockedValues as Record<string, unknown>)[field] = value;
    }
  }
  // 展开顺序:内置 → 用户 → 锁定回填(锁定字段最终以内置为准)。
  return { ...builtin.action, ...userRule.action, ...lockedValues };
}

/** kind(小写)或状态码命中码表(与 `RetryPolicy.shouldRetry` 的求交口径一致)。 */
function codesMatch(codes: ReadonlySet<string>, input: RetryFailureInput): boolean {
  const kind = (input.kind ?? "").trim().toLowerCase();
  if (kind !== "" && codes.has(kind)) return true;
  if (input.status !== undefined && codes.has(String(Math.trunc(input.status)))) return true;
  return false;
}

// ---------------------------------------------------------------------------
// 七、退避/次数参数解析(存储结构 §3.1 的 maxRetries / backoff)
// ---------------------------------------------------------------------------

/** 现有全局参数(由调用方按 direct/abstract 从 retry.* 设置读好)。 */
export interface RetryProfileDefaults {
  /** `retry.real_max` / `retry.logical_max` */
  maxAttempts: number;
  /** `retry.base_backoff_s`(秒) */
  baseS: number;
  /** `retry.max_backoff_s`(秒) */
  capS: number;
  /** `retry.jitter_ratio` */
  jitterRatio: number;
}

/** 解析后的重试参数:未配置的字段等于全局缺省(默认 = 当前行为)。 */
export interface ResolvedRetryProfile {
  maxAttempts: number;
  baseS: number;
  capS: number;
  jitterRatio: number;
  /** true = 命中了某条 provider 策略(不是全局缺省) */
  scoped: boolean;
}

/**
 * 解析该 (provider, model) 的重试参数。
 *
 * 缺省回落 `defaults`(现有 `retry.*` 设置)—— 不配置时与当前行为逐字一致。
 * `backoff` 在存储里是毫秒(对齐内核),这里换算成秒(as-one 内部口径)。
 */
export function resolveRetryProfile(
  policies: readonly CompiledProviderRetryPolicy[],
  target: { provider: string; model?: string },
  defaults: RetryProfileDefaults,
): ResolvedRetryProfile {
  const selection = resolvePolicy(policies, target);
  if (selection === null) {
    return {
      maxAttempts: defaults.maxAttempts,
      baseS: defaults.baseS,
      capS: defaults.capS,
      jitterRatio: defaults.jitterRatio,
      scoped: false,
    };
  }
  const { policy } = selection;
  return {
    maxAttempts: policy.maxRetries ?? defaults.maxAttempts,
    baseS: policy.backoff.baseS ?? defaults.baseS,
    capS: policy.backoff.capS ?? defaults.capS,
    jitterRatio: policy.backoff.jitterRatio ?? defaults.jitterRatio,
    scoped: true,
  };
}

// ---------------------------------------------------------------------------
// 八、从消息里解析重置时刻(workbuddy 6004 那种)
// ---------------------------------------------------------------------------

/**
 * 「将在 `<YYYY-MM-DD HH:MM:SS>` [`UTC±H[:MM]`] 重置」/ 英文「will reset at
 * `<YYYY-MM-DD HH:MM:SS>` [`UTC±H[:MM]`]」→ 绝对 epoch 秒。
 *
 * 与 `core/connectors/workbuddy.ts` 的 `workbuddyResetAfter` 文案分支同源
 * (实测报文:`{"code":6004,"msg":"您的使用量已超出频率限制，将在 2026-12-13
 * 01:01:40 UTC+8 重置，您也可以切换其他模型继续使用。","resetAt":1797094900}`;
 * 2026-12-25 wb-ai 国际版实测:`"...your usage will reset at 2026-12-25
 * 03:27:55 UTC+8, ..."`)。
 *
 * - 带时区后缀 → 按该时区解析;
 * - 不带时区 → 按本机时区(上游「本地重置时刻」语义,与现有实现一致);
 * - 解析不出 → null(调用方回落到常规冷却);
 * - 返回的是**绝对时刻**,不是「距今秒数」—— 由冷却接线按 `deadline - now`
 *   自行收尾(包括「已过期 → 0」的口径)。
 *
 * ⚠️ 英文分支是 2026-12-25 补的:wb-ai(国际版)给的是英文文案,旧实现只认
 * 中文「将在 … 重置」→ 解析不出 → 用户规则 `cooldownFromMessage` 落空,
 * 6004 反复出现却冷不到上游给的重置时刻。中英文共用同一套时区拼接逻辑。
 */
export function parseResetEpochFromMessage(text: string): number | null {
  if (typeof text !== "string" || text === "") return null;
  // 中文「将在 <时刻> 重置」与英文「will reset at <时刻>」共用同一套分组:
  // 1-6 = 年月日时分秒,7 = 时区符号(UTC±H),8 = 时区分钟。
  const match =
    /(?:将在|will reset at)\s*(\d{4})-(\d{2})-(\d{2})\s+(\d{2}):(\d{2}):(\d{2})\s*(?:UTC([+-]\d{1,2})(?::(\d{2}))?)?\s*(?:重置|)/i.exec(
      text,
    );
  if (match === null) return null;
  const [, year, month, day, hour, minute, second] = match;
  let iso = `${year}-${month}-${day}T${hour}:${minute}:${second}`;
  const tzSign = match[7];
  if (tzSign !== undefined) {
    const sign = tzSign[0]!; // "+" / "-"
    const hh = tzSign.slice(1).padStart(2, "0");
    const mm = match[8] ?? "00";
    iso += `${sign}${hh}:${mm}`;
  }
  const ms = Date.parse(iso);
  if (!Number.isFinite(ms)) return null;
  return Math.floor(ms / 1000);
}
