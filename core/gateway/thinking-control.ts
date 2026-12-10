/**
 * thinking-control.ts —— 客户端「思考开关 / 思考强度」的**入站解析**。
 *
 * 用户 m19037 定案:网关要同时接受三种协议的标准写法,归一成内部一个意图
 * (强度原文 或 「关闭思考」),再由 `reasoning-effort.ts` 按库里的档位表钳制、
 * 由 `reasoning-wire.ts` 决定报文里落在哪个字段。
 *
 * ```text
 * | 协议            | 思考模式开关                              | 思考强度控制                                  |
 * |-----------------|-------------------------------------------|-----------------------------------------------|
 * | OpenAI 格式     | {"thinking":{"type":"enabled"|"disabled"}} | {"reasoning_effort":"low"|"high"|"max"}       |
 * | Anthropic 格式  | {"thinking":{"type":"enabled"|"disabled"}} | {"output_config":{"effort":"low"|"high"|"max"}} |
 * | Responses API   | {"reasoning":{"effort":"none"|"low"|"high"|"max"}}(none = 关) | 同左 |
 * ```
 *
 * ## 只识别,不翻译
 *
 * 这里**没有**「档位 → 上游拼写」的映射:那件事由 `resolveReasoningEffort`
 * 拿 `real_model.supported_reasoning_efforts` 那张表做。本文件只回答两个问题:
 *
 * 1. 客户端到底要**哪一档**(`requested`,`undefined` = 没说要,交给上游默认);
 * 2. 客户端是不是明确要**关掉**思考(`off`)。
 *
 * ## 优先级(与用户给的对照表一致)
 *
 * 1. 明确的「关」优先:`thinking.type === "disabled"`,或任一强度取值归一后是
 *    `off`(`none` / `off` / `disabled` / `false` / `no`,见 {@link canonicalEffort})。
 *    这张表里 Anthropic 走 `output_config.effort`、Responses 走 `reasoning.effort`,
 *    两处都可能出现 `none`,所以都要看。
 * 2. 明确强度:按 `reasoning_effort` → `output_config.effort` → `reasoning.effort`
 *    的次序取**第一个非空**值(同一请求里出现多个时,更「协议原生」的字段优先)。
 * 3. 都没有 → `requested: undefined`、`off: false`,**一个字段都不发**,把默认权
 *    还给上游(用户 m09081:「其他未指定就不添加,让上游自行决定」)。
 *
 * ⚠️ Anthropic 的 `thinking.budget_tokens` 只表示「开」,**不当作强度**:
 * 各上游对 budget 的支持差异很大(minimax 直接 400),强度一律走 eff,见
 * `core/wire/anthropic.ts` 的方言开关。
 *
 * @module core/gateway/thinking-control
 */

import { canonicalEffort } from "./reasoning-effort.js";

/** 强度取自哪个字段(仅用于请求日志与排查)。 */
export type ThinkingControlSource =
  | "reasoning_effort"
  | "output_config"
  | "reasoning"
  | "thinking"
  | "none";

/** 一次请求的思考控制意图。 */
export interface ThinkingControl {
  /**
   * 客户端要的强度**原文**(可能是上游自己的拼写)。`undefined` = 没指定。
   *
   * 关闭思考时恒为 `undefined` —— 报文里写什么由 `offWireValue(protocol)` 决定。
   */
  readonly requested?: string;
  /** 客户端明确要求关闭思考。 */
  readonly off: boolean;
  /** 依据字段,便于 `discarded`/日志解释「为什么发了这个值」。 */
  readonly source: ThinkingControlSource;
}

/** 非空字符串判定(数字/布尔一律不算「指定了强度」)。 */
function str(v: unknown): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
}

/** 安全取对象字面量。 */
function rec(v: unknown): Record<string, unknown> | undefined {
  return v !== null && typeof v === "object" && !Array.isArray(v)
    ? (v as Record<string, unknown>)
    : undefined;
}

/**
 * 解析请求体里的思考控制(三种协议格式一网打尽)。
 *
 * 只读、不改入参;任何形状异常都退化成「没指定」,**绝不抛错**。
 */
export function thinkingControlOf(body: unknown): ThinkingControl {
  const root = rec(body);
  if (root === undefined) return { off: false, source: "none" };

  // ① 「关」的两种显式信号 —— 先判定,后面再看强度。
  const thinking = rec(root["thinking"]);
  const thinkingType = str(thinking?.["type"])?.toLowerCase();
  if (thinkingType === "disabled") {
    return { off: true, source: "thinking" };
  }

  // 候选强度:按「协议原生程度」排序取值。
  const candidates: Array<{ value: string | undefined; source: ThinkingControlSource }> = [
    { value: str(root["reasoning_effort"]) ?? str(root["reasoningEffort"]), source: "reasoning_effort" },
    { value: str(rec(root["output_config"])?.["effort"]), source: "output_config" },
    { value: str(rec(root["reasoning"])?.["effort"]), source: "reasoning" },
  ];

  // ② 任意候选是「关」→ 关(Responses 的 `reasoning.effort:"none"` 走这条)。
  for (const c of candidates) {
    if (c.value !== undefined && canonicalEffort(c.value) === "off") {
      return { off: true, source: c.source };
    }
  }

  // ③ 取第一个非空强度原样交出去。
  for (const c of candidates) {
    if (c.value !== undefined) {
      return { requested: c.value, off: false, source: c.source };
    }
  }

  // ④ 只说了 `thinking:{type:"enabled"}`:表示「开」,但没给档位 ⇒ 不指定强度。
  if (thinkingType === "enabled") return { off: false, source: "thinking" };

  return { off: false, source: "none" };
}

/**
 * 归一后的入站 `reasoning_effort` 取值(网关内部表示)。
 *
 * 「关」写成本层既有词汇 `"none"` —— `canonicalEffort("none") === "off"`,
 * 于是 `resolveReasoningEffort` 会走 off 分支、由 `offWireValue(protocol)`
 * 决定最终报文取值(minimax 不发、其余发 `"none"`)。
 *
 * 与 `reasoningEffortOf` 的区别:那个只认 `reasoning_effort` 两个键,这个还认
 * `thinking` / `output_config` / `reasoning` 三种协议的开关写法。
 */
export function inboundReasoningEffort(body: unknown): string | undefined {
  const tc = thinkingControlOf(body);
  return tc.off ? "none" : tc.requested;
}
