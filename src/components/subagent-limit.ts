/**
 * subagent-limit —— 按模型限制 subagent 并发，嵌入 as-one。
 *
 * 从归档的独立插件 dsh-subagent-model-limit 搬入，改了两点：
 *   1. 账本从插件自带的 Gate 换成 as-one 的 CapacityView（读真实 rt.ledger）；
 *   2. 超限抛 HarnessError(msg, 'ABORTED') —— DSH 里 ABORTED 不在默认重试码
 *      （EMPTY_RESPONSE/RATE_LIMIT/SERVER/TIMEOUT/TRANSPORT），不会被自动重试。
 *
 * 拦截点：ctx.on('tools/execute', ...)，匹配 subagent / subagent_fork。
 * 模型归属：工具参数 provider/model 优先，其次父会话当前模型，最后兜底 *。
 *
 * 计数 = as-one ledger 真实在途 + 本进程 pending 预留（解决批准到落账的时间窗）。
 * 预留用 AsyncLocalStorage 从 tools/execute 传到 subagent/start，再由 subagent/end 精确释放。
 *
 * @module src/components/subagent-limit
 */

import { AsyncLocalStorage } from "node:async_hooks";
import type { Context } from "cordis";
import type { CapacityView } from "./capacity.js";
import { lookupModelMap, modelMapOf, type SubagentModelMapEntry } from "./subagent-model-map.js";
const DEFAULT_TOOL_NAMES = ["subagent", "subagent_fork"];

/**
 * 不可重试错误 —— 结构与 DSH 的 `HarnessError` 一致（message + code），
 * 但不 import 宿主包（as-one 的 tsconfig 不声明 dsh-llm 类型）。
 * code='ABORTED' 不在 DSH 默认重试码列表里，工具失败后不会被自动重试。
 */
export class AbortedError extends Error {
  readonly code = "ABORTED";
  constructor(message: string) {
    super(message);
    this.name = "AbortedError";
  }
}

/**
 * 某模型的总并发容量（= 启用凭据数 × 每凭据并发；逻辑模型取成员之和）。
 * 返回 `null` 表示查不到 → **不限制**。
 *
 * 2026-11 用户定案：「子代理并发限制的设置项整体移除，只按模型的并发限制
 * 限制子代理（逻辑模型的并发取所有成员模型的并发之和）」—— 所以这里不再有任何
 * setting 开关/默认值/规则表，唯一依据就是模型自己的容量。
 */
export type SubagentCapOf = (
  provider: string | undefined,
  model: string | undefined,
) => number | null;

/* ------------------------------------------------------------ 模型解析 */

export interface ResolvedModel {
  provider: string | undefined;
  model: string | undefined;
  source: "arguments" | "parent-map" | "agent.model" | "default" | "fallback";
  /**
   * **容量查询专用的**模型引用（2026-12-05 用户定案修正）。
   *
   * 为什么需要它：并发上限的口径是「逻辑模型的容量 = 所有成员容量之和」
   * （用户 2026-11 定案，见 {@link SubagentCapOf} 注释）。但 `provider/model`
   * 必须解析成**真实路由**才能注入/调度 —— 一旦把逻辑名 `auto` 提前解析成
   * `mrouter/deepseek-v4-1-flash` 这种链上第一条，`capOf` 就只能看到**单个成员**
   * 的容量（实测 2），而不是 11 个成员之和（几十）。
   *
   * 实测后果：主会话（`deepseek-flash`）占 1、子代理占 2，报 `3/2` 拒绝创建 ——
   * 用户明确否决这个行为（「理论并发上限很高，逻辑模型并发是所有成员相加」）。
   *
   * 所以：`provider/model` 走真实路由（注入/调度用），本字段保留**逻辑模型名**
   * （容量计算用）。缺省时容量计算回落 `provider/model`。
   */
  capacityRef?: { provider: string | undefined; model: string | undefined };
}

/** 逻辑模型名 → 一个具体运行成员（由装配层用 scheduler.chain 解析）。 */
export type ResolveLogicalModel = (name: string) => { provider: string; model: string } | null;

export interface SubagentRouteOptions {
  /** 面板设置现读口（`subagent.default_model` / `subagent.model_map` 等）。 */
  getSetting?: (key: string) => string | null;
  /** 逻辑模型名 → 具体 provider/model。 */
  resolveLogical?: ResolveLogicalModel;
  /** 2026-12-03 m12301：纯函数解析映射表（可注入以单测，默认从 getSetting 读）。 */
  readModelMap?: (getSetting?: (key: string) => string | null) => SubagentModelMapEntry[];
  /** m12301：解析/解析失败告警口；缺省 console.warn，装配层可换成 ctx.logger。 */
  warn?: (message: string) => void;
}

/**
 * 基于原参数**浅拷贝**出新对象，再写入 provider/model，供 `exec.arguments` 回写。
 *
 * 为什么必须拷贝（2026-12-03 定案）：DSH 在 `packages/core/tools/src/pipeline.ts:158`
 * 用 `deepFreeze(detached)` 冻结了工具参数，中间件拿到的 `exec.arguments` 是不可扩展的；
 * 直接 `args.provider = ...` 会抛 `Cannot add property provider, object is not extensible`，
 * 即使调用方根本没传 provider/model 也恒定报错。宿主契约是「arguments 不可变」，
 * 所以只能改 `exec` 外套上的引用——工具实体读的正是 `exec.arguments`（pipeline.ts:280）。
 */
function withModel(
  source: unknown,
  ref: { provider: string; model: string },
): Record<string, unknown> {
  const args = { ...((source as Record<string, unknown> | undefined) ?? {}) };
  args.provider = ref.provider;
  args.model = ref.model;
  return args;
}

function modelNameOf(exec: { arguments?: unknown }): string | undefined {
  const args = exec?.arguments as Record<string, unknown> | undefined;
  return args && typeof args.model === "string" && args.model !== "" ? args.model : undefined;
}

/** 取父会话模型：逻辑名 + provider/model 两种写法都给映射表匹配（m12301）。 */
function parentModelKeysOf(exec: {
  agent?: { model?: { current?: () => unknown } };
}): string[] {
  let selection: unknown;
  try {
    selection = exec?.agent?.model?.current?.();
  } catch {
    return [];
  }
  if (selection === null || typeof selection !== "object") return [];
  const s = selection as { model?: unknown; provider?: unknown };
  const model = typeof s.model === "string" ? s.model.trim() : "";
  if (model === "") return [];
  const keys = [model];
  if (typeof s.provider === "string" && s.provider !== "") {
    keys.push(`${s.provider}/${model}`);
  }
  return keys;
}

/** 默认告警口：单测注入 warn 收集，装配层换成 ctx.logger.warn。 */
function defaultWarn(message: string): void {
  console.warn(message);
}

/**
 * 创建期：父会话模型命中映射表 → 注入目标逻辑模型对应的真实模型。
 *
 * 在 `applyDefaultModel` 之前调用，因此优先级天然低于显式 `arguments.model`。
 * 目标逻辑模型解析不到成员 → 当未命中，回落到下一优先级（default/跟随），
 * 只 warn 一次，绝不抛错打断子代理创建（用户 2026-12-03 09:53 定案）。
 *
 * `inject = false`（用户 m22777 定案）只解析、不回写 `exec.arguments`：子代理会被
 * 宿主按父会话路由正常创建，再由 `src/subagent-model-api.ts` 在 `agent/created`
 * 里写 `model/selection` 换成目标模型。为什么不回写——宿主 `assertAllowedModelSelection()`
 * (`dsh-tool-subagent/src/model-selection.ts:136-150`) 在没有 per-session policy 时
 * 只放行父会话那条精确路由，as-one 注入的任何 provider/model 都会被拒。
 */
export function applyModelMapFromParent(
  exec: {
    arguments?: unknown;
    agent?: { model?: { current?: () => unknown } };
  },
  opts: SubagentRouteOptions,
  inject = true,
): ResolvedModel | null {
  if (modelNameOf(exec) !== undefined) return null;
  const keys = parentModelKeysOf(exec);
  if (keys.length === 0) return null;
  const entries = (opts.readModelMap ?? modelMapOf)(opts.getSetting, opts.warn ?? defaultWarn);
  const target = lookupModelMap(entries, keys);
  if (target === undefined) return null;
  // 显式留空 = 「跟随父会话」：命中即停，连 default_model 也不再套用。
  if (target === "") {
    const parent = resolveModel(exec);
    if (parent.source !== "agent.model") return null;
    return { provider: parent.provider, model: parent.model, source: "parent-map" };
  }
  const ref = opts.resolveLogical?.(target) ?? null;
  if (ref === null) {
    (opts.warn ?? defaultWarn)(
      `[as-one] subagent.model_map 目标逻辑模型 "${target}" 无可用成员，已回落下一优先级`,
    );
    return null;
  }
  if (inject) exec.arguments = withModel(exec.arguments, ref);
  return {
    provider: ref.provider,
    model: ref.model,
    source: "parent-map",
    // 容量按**逻辑模型名**算（所有成员之和），不能塌缩到链上第一条真实路由。
    // `as-one` 是宿主唯一认识的 provider（`src/llm-adapter.ts:64 AS_ONE_PROVIDER`）；
    // 这里内联字面量而不 import —— 本文件是纯逻辑组件，不依赖适配器模块。
    capacityRef: { provider: "as-one", model: target },
  };
}

/**
 * 未显式指定模型时，用设置里的子代理默认模型。
 *
 * 返回值是**注入后的**目标；无法解析（没配 / 逻辑模型没有成员）时原样返回。
 * 只在创建期生效；创建期的并发拦截（ABORTED）仍然照旧。
 *
 * `inject = false` 语义与 `applyModelMapFromParent` 相同：只解析不回写。
 */
export function applyDefaultModel(
  exec: { arguments?: unknown },
  opts: SubagentRouteOptions,
  inject = true,
): ResolvedModel | null {
  const explicit = modelNameOf(exec);
  if (explicit !== undefined) return null;
  const raw = opts.getSetting?.("subagent.default_model")?.trim() ?? "";
  if (raw === "") return null;
  const ref = raw.includes("/")
    ? (() => {
        const [provider, ...rest] = raw.split("/");
        const model = rest.join("/");
        return provider && model ? { provider, model } : null;
      })()
    : (opts.resolveLogical?.(raw) ?? null);
  if (ref === null) return null;
  if (inject) exec.arguments = withModel(exec.arguments, ref);
  return {
    provider: ref.provider,
    model: ref.model,
    source: "default",
    // 与 `applyModelMapFromParent` 同口径：裸逻辑名时容量按逻辑模型算（成员之和）。
    // 若 `raw` 本身带斜杠（`provider/model` 真实路由），容量就按该路由算，不设 capacityRef。
    ...(raw.includes("/") ? {} : { capacityRef: { provider: "as-one", model: raw } }),
  };
}

/** 请求期兜底：设置在 `subagent.fallback_model` 的逻辑模型名。 */
export function fallbackModelOf(getSetting?: (key: string) => string | null): string | undefined {
  const raw = getSetting?.("subagent.fallback_model")?.trim() ?? "";
  return raw === "" ? undefined : raw;
}

/** 解析这次 subagent 调用落在哪个模型上。 */
export function resolveModel(exec: {
  arguments?: unknown;
  agent?: { model?: { current?: () => unknown } };
}): ResolvedModel {
  const args = exec?.arguments as Record<string, unknown> | undefined;
  const argProvider =
    args && typeof args.provider === "string" && args.provider !== "" ? args.provider : undefined;
  const argModel =
    args && typeof args.model === "string" && args.model !== "" ? args.model : undefined;

  if (argModel !== undefined) {
    return { provider: argProvider, model: argModel, source: "arguments" };
  }

  let selection: unknown;
  try {
    selection = exec?.agent?.model?.current?.();
  } catch {
    selection = undefined;
  }
  if (
    selection !== null &&
    typeof selection === "object" &&
    typeof (selection as { model?: unknown }).model === "string" &&
    (selection as { model: string }).model !== ""
  ) {
    const s = selection as { provider?: unknown; model: string };
    const provider = typeof s.provider === "string" && s.provider !== "" ? s.provider : undefined;
    return { provider, model: s.model, source: "agent.model" };
  }

  return { provider: undefined, model: undefined, source: "fallback" };
}

function display(resolved: ResolvedModel): string {
  // 报错文案用**容量口径**的名字（逻辑模型名），因为那是用户配置里认得的名字，
  // 也是真正被算满的那个维度。`auto` 比 `mrouter/deepseek-v4-1-flash` 有用得多。
  const ref = resolved.capacityRef;
  if (ref !== undefined) {
    if (ref.model === undefined) return "当前模型";
    return ref.provider !== undefined ? `${ref.provider}/${ref.model}` : ref.model;
  }
  if (resolved.model === undefined) return "当前模型";
  return resolved.provider !== undefined
    ? `${resolved.provider}/${resolved.model}`
    : resolved.model;
}

/** 构造不可重试的 ABORTED 错误。 */
export function limitError(resolved: ResolvedModel, used: number, limit: number): AbortedError {
  return new AbortedError(
    `subagent 未创建：模型 ${display(resolved)} 的子代理并发已达上限（${used}/${limit}）。` +
      `当前可用槽位 0 个。请等待已有子代理结束后重试，或直接在当前会话完成这部分工作。`,
  );
}

/* ------------------------------------------------------------ 安装 */

/** 一次预留的句柄，交给 subagent/start 认领、subagent/end 释放。 */
interface Reservation {
  provider: string | undefined;
  model: string | undefined;
  state: "open" | "bound" | "done";
}

export function applySubagentLimit(
  ctx: Context,
  capacity: CapacityView,
  capOf: SubagentCapOf,
  routeOptions: SubagentRouteOptions = {},
): () => void {
  const toolNames = new Set(DEFAULT_TOOL_NAMES);
  /** 把本次调用的预留句柄传给 subagent/start（异步上下文）。 */
  const startContext = new AsyncLocalStorage<Reservation>();
  /** runId → 预留句柄。 */
  const boundByRun = new Map<string, Reservation>();
  /**
   * m12301：同一份坏配置/失效映射只告警一次（子代理创建很频繁，逐次刷日志没有意义）。
   * 装配层传入的 logger 走这里；未传时用 console.warn 兜底（单测会注入 spy）。
   */
  const warned = new Set<string>();
  const warnOnce = (message: string): void => {
    if (warned.has(message)) return;
    warned.add(message);
    (routeOptions.warn ?? defaultWarn)(message);
  };
  const effectiveOptions: SubagentRouteOptions = { ...routeOptions, warn: warnOnce };

  const release = (res: Reservation) => {
    if (res.state === "done") return;
    res.state = "done";
    capacity.unreserve(res.provider, res.model);
  };

  const handler = async (exec: unknown, next: () => unknown): Promise<unknown> => {
    const e = exec as {
      name?: string;
      arguments?: unknown;
      agent?: { model?: { current?: () => unknown } };
    };
    if (!e.name || !toolNames.has(e.name)) return next();

    // 创建期模型解析（用户 2026-12-03 09:53 定案 m12301，2026-12-05 m22777 调整）：
    //   显式 arguments.model > 父会话模型映射 > subagent.default_model > 跟随父会话。
    //
    // 2026-12-05 m22777：**只解析、不回写 `exec.arguments`**。原因：宿主
    // `assertAllowedModelSelection()` 在会话没有 per-session policy 时只放行父会话
    // 那条精确路由，as-one 注入的任何 provider/model 都会被拒（实测
    // `child LLM route "mrouter/deepseek-v4-1-flash" is not allowed for this Session`）。
    // 改为让子代理按父会话路由正常创建，再由 `src/subagent-model-api.ts` 的
    // `agent/created` 监听器写 `model/selection` 换成映射目标。
    //
    // 解析结果仍然保留：并发拦截必须按**目标模型**的容量算（`capOf(resolved…)`），
    // 否则子代理换成别的模型后就绕开了该模型的并发上限。
    const injected = applyModelMapFromParent(e, effectiveOptions, false)
      ?? applyDefaultModel(e, effectiveOptions, false);
    const resolved = injected ?? resolveModel(e);
    // 容量口径（2026-12-05 用户定案修正）：
    //   容量/占用一律按 `capacityRef`（逻辑模型名，如 `as-one/auto`）算，
    //   而不是按 `resolved.provider/model`（那可能是链上第一条真实路由，容量只有 2）。
    //
    // 用户定案原话：「理论并发上限很高（逻辑模型并发是所有成员相加）」。
    // 原实现把 `auto` 提前解析成 `mrouter/deepseek-v4-1-flash`，导致：
    //   - capOf 只看到单个成员容量（2），不是 11 个成员之和；
    //   - usage 用 `mrouter/xxx` 去匹配 ledger 里的真实租约，主会话占用被算进来，
    //     于是主会话 1 + 子代理 2 = `3/2` 直接拒绝创建。
    // 现在 `capacityRef` 让两条口径各归各位：注入/调度用真实路由，容量用逻辑名。
    const capProvider = resolved.capacityRef?.provider ?? resolved.provider;
    const capModel = resolved.capacityRef?.model ?? resolved.model;
    // 限制 = 该模型的总并发容量(启用凭据数 × 每凭据并发;逻辑模型取成员之和)。
    // 查不到容量 → 不拦截(没有并发信息就不该凭猜测拦人)。
    const limit = capOf(capProvider, capModel);
    if (limit === null) return next();

    // 占用口径统一为「该模型上所有在途」—— 主会话对同一模型的占用也算在内,
    // 因为它同样消耗模型的并发名额(不再有「主会话是否计入」这个设置项)。
    const used = capacity.usage(capProvider, capModel);
    if (used >= limit) throw limitError(resolved, used, limit);

    // 放行：预留一个名额。预留也用容量口径的 key，与 usage 对称，
    // 否则 pending 记在真实路由上、查询却查逻辑名，同样对不上。
    const reservation: Reservation = {
      provider: capProvider,
      model: capModel,
      state: "open",
    };
    capacity.reserve(capProvider, capModel);

    try {
      return await startContext.run(reservation, next);
    } finally {
      // 归还口径（2026-12-05 修泄漏）：**只要还没被 `subagent/start` 认领就归还**。
      //
      // 原实现只在抛错时归还，成功但未认领的名额会永久挂在 `CapacityView.pending`
      // 里（`subagent/start` 没触发或 runId 对不上就永远没人释放）。实测后果是连续
      // 几次「创建后立刻失败」把槽位吃满 3/3，之后连探针子代理都建不出来，只能重启
      // DSH 才恢复。
      //
      // 已认领的（state 变 "bound"）不动：它由 `subagent/end` 负责释放。
      if (reservation.state === "open") release(reservation);
    }
  };

  // DSH 的 cordis 事件表不含第三方/未来事件名，用宽松 host 类型规避类型报
  // （与 src/index.ts 里 `host.on("agent/request", ...)` 同一手法）。
  const host = ctx as unknown as {
    on(event: string, listener: (payload: unknown, next: () => unknown) => unknown): void;
  };
  host.on("tools/execute", handler);

  host.on("subagent/start", (info: unknown) => {
    const res = startContext.getStore();
    if (!res || res.state !== "open") return;
    res.state = "bound";
    const runId = String((info as { runId?: unknown })?.runId ?? "");
    if (runId) boundByRun.set(runId, res);
  });

  host.on("subagent/end", (info: unknown) => {
    const runId = String((info as { runId?: unknown })?.runId ?? "");
    const res = boundByRun.get(runId);
    if (!res) return;
    boundByRun.delete(runId);
    release(res);
  });

  return () => {
    for (const res of boundByRun.values()) release(res);
    boundByRun.clear();
    capacity.reset();
  };
}
