/**
 * subagent-model-map —— 按父会话逻辑模型把子代理路由到指定逻辑模型（m12301）。
 *
 * 用户 2026-12-03 09:53 定案四层优先级（从高到低）：
 *   ① 调用方显式 `arguments.model`      —— 最高，现有 resolveModel 已覆盖；
 *   ② 父会话模型命中 `subagent.model_map` —— 本模块；
 *   ③ `subagent.default_model` 非空      —— 现有 applyDefaultModel；
 *   ④ 跟随父会话模型                    —— 不注入。
 *
 * 目标只能是 as-one **逻辑模型**（不接受裸 provider/model），解析交给装配层
 * `resolveLogical`（scheduler.chain 那套）：逻辑模型查不到成员 → 当未命中，
 * 由上层回落到下一优先级并 warn 一次，绝不抛错打断子代理创建。
 *
 * 设置项 `subagent.model_map` 唯一真源是 bot_setting（str，JSON 数组）：
 *   [{"from":"<父会话逻辑模型名或 provider/model>","to":"<目标逻辑模型名>"}]
 * 非法 JSON / 非数组 → 空表 + warn；元素缺 from/to → 丢弃 + warn；
 * from/to 去首尾空白、大小写敏感；from 只有半截（"openai/" 或 "/model"）→ 丢弃 + warn；
 * to 为空视为「跟随父会话」，该条丢弃。
 */

export interface SubagentModelMapEntry {
  from: string;
  to: string;
}

export type ModelMapWarn = (message: string) => void;

const KEY = "subagent.model_map";

function parseString(value: unknown): string {
  return typeof value === "string" ? value.trim() : "";
}

/**
 * 解析 `subagent.model_map` 字符串。非法输入一律降级为空表（不抛错），
 * 并用 warn 回调报告真实原因（调用方决定打到 logger 还是测试 spy）。
 */
export function parseModelMap(raw: string | null | undefined, warn?: ModelMapWarn): SubagentModelMapEntry[] {
  const text = (raw ?? "").trim();
  if (text === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch (err) {
    warn?.(`[as-one] subagent.model_map 非法 JSON，已忽略：${err instanceof Error ? err.message : String(err)}`);
    return [];
  }
  if (!Array.isArray(parsed)) {
    warn?.("[as-one] subagent.model_map 必须是 JSON 数组，已忽略");
    return [];
  }
  const out: SubagentModelMapEntry[] = [];
  for (const item of parsed) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      warn?.("[as-one] subagent.model_map 元素不是对象，已丢弃");
      continue;
    }
    const row = item as Record<string, unknown>;
    const from = parseString(row["from"]);
    // `to` 用「是否为字符串」区分「缺字段」与「显式留空」：
    // 缺 to（undefined/非字符串）→ 丢弃；to 是空串 → 保留，语义是「跟随父会话」。
    const hasTo = typeof row["to"] === "string";
    const to = hasTo ? parseString(row["to"]) : "";
    if (from === "" || !hasTo) {
      warn?.("[as-one] subagent.model_map 元素缺 from/to，已丢弃");
      continue;
    }
    // 半截的 from（"openai/" 或 "/model"）：面板切了 Provider 没选 Model 就会存出这种值，
    // 它永远匹配不上父会话键——留着等于配置静默失效，直接丢弃 + warn（lead m13018 定案）。
    if (from.startsWith("/") || from.endsWith("/")) {
      warn?.(`[as-one] subagent.model_map 的 from "${from}" 只有半截（缺 provider 或模型），已丢弃`);
      continue;
    }
    // 目标只能是逻辑模型：裸 provider/model 会绕过调度与冷却，坚决不接。
    if (to.includes("/")) {
      warn?.(`[as-one] subagent.model_map 目标 "${to}" 不是逻辑模型名，已丢弃`);
      continue;
    }
    out.push({ from, to });
  }
  return out;
}

export function modelMapOf(getSetting?: (key: string) => string | null, warn?: ModelMapWarn): SubagentModelMapEntry[] {
  return parseModelMap(getSetting?.(KEY), warn);
}

/** 父会话模型标识（逻辑模型名或 provider/model）→ 目标逻辑模型名；空 to=跟随。 */
export function lookupModelMap(
  entries: readonly SubagentModelMapEntry[],
  parentModel: string | undefined | readonly string[],
): string | undefined {
  const candidates = typeof parentModel === "string" ? [parentModel] : (parentModel ?? []);
  for (const key of candidates) {
    if (key === "") continue;
    const hit = entries.find((e) => e.from === key);
    if (hit) return hit.to;
  }
  return undefined;
}

/**
 * 父会话模型 → 子代理应写进 `model/selection` 的 **DSH 侧路由**。
 *
 * 用户 2026-12-05 定案：「指向逻辑模型 auto，而不是链上真实模型」。
 *
 * 为什么必须补 `as-one` 这个 provider（2026-12-05 实测事故）：
 * 曾经把映射目标经 `scheduler.chain(name)[0]` 解析成网关内部真实路由
 * （如 `{provider:"mrouter", model:"deepseek-v4-1-flash"}`）写进子会话，宿主直接抛
 *   no adapter registered for provider "mrouter"
 * —— `mrouter` 只是 as-one 网关内部的调度代号，DSH 宿主没注册它的 adapter。
 * 宿主只认 `as-one` 一个 provider（`src/llm-adapter.ts:64` AS_ONE_PROVIDER），
 * 逻辑模型名由 as-one 网关在自己的 chain 里解析。
 *
 * ⚠️ 与并发容量口径的区别：`subagent-limit.ts` 的 `capOf` **需要**真实路由
 * （查 `real_model` 表的并发列），那里继续用 `resolveLogical`。两者不能混用。
 *
 * @param entries - 已解析的映射表（`parseModelMap` 保证 to 不含 `/`）
 * @param parentModelKeys - 父会话模型的候选键（`provider/model` 与裸逻辑名）
 * @param provider - 宿主侧 as-one 的 provider id
 * @returns 目标路由；未命中或 to 为空（跟随父会话）时 undefined
 */
export function subagentRouteOfModelMap(
  entries: readonly SubagentModelMapEntry[],
  parentModelKeys: readonly string[],
  provider: string,
): { provider: string; model: string } | undefined {
  const target = lookupModelMap(entries, parentModelKeys);
  if (target === undefined || target === "") return undefined;
  return { provider, model: target };
}
