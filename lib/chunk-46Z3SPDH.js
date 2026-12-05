// src/components/capacity.ts
function keyOf(provider, model) {
  const p = provider && provider !== "" ? provider : "*";
  const m = model && model !== "" ? model : "*";
  return `${p}/${m}`;
}
function modelKeyOfEndpoint(endpointId) {
  const base = endpointId.split("@")[0] ?? endpointId;
  return base.includes("/") ? base : `*/${base}`;
}
var CapacityView = class {
  constructor(ledger) {
    this.ledger = ledger;
  }
  ledger;
  pending = /* @__PURE__ */ new Map();
  /** 当前占用（含 pending）。`provider` 为 `*` 时跨 provider 按模型名聚合。
   *  `excludeSessionId` 非空时排除该会话在 ledger 里的租约（用于「主会话不计入」）。 */
  usage(provider, model, excludeSessionId) {
    return this.usageWith(provider, model, excludeSessionId);
  }
  usageWith(provider, model, excludeSessionId) {
    const key = keyOf(provider, model);
    let count = this.pending.get(key) ?? 0;
    for (const lease of this.ledger.detail()) {
      if (excludeSessionId && String(lease.sessionId ?? "") === excludeSessionId) continue;
      const leaseKey = modelKeyOfEndpoint(String(lease.endpointId ?? ""));
      if (this.matches(key, leaseKey)) count += 1;
    }
    return count;
  }
  /** `provider/model` 查询键是否命中某条租约的模型键。 */
  matches(queryKey, leaseKey) {
    if (queryKey === leaseKey) return true;
    const [qp, qm] = queryKey.split("/");
    const [lp, lm] = leaseKey.split("/");
    if (qp === "*" && qm === lm) return true;
    if (qm === "*" && qp === lp) return true;
    return false;
  }
  /** 只数 ledger 里的真实在途（不含 pending），给面板/诊断用。 */
  inFlight(provider, model) {
    const key = keyOf(provider, model);
    let count = 0;
    for (const lease of this.ledger.detail()) {
      const leaseKey = modelKeyOfEndpoint(String(lease.endpointId ?? ""));
      if (leaseKey === key) count += 1;
    }
    return count;
  }
  /** 预占一个名额（批准 subagent 但还没落账时调用）。 */
  reserve(provider, model) {
    const key = keyOf(provider, model);
    this.pending.set(key, (this.pending.get(key) ?? 0) + 1);
  }
  /** 释放一个预占（请求已落账或被拒时调用）。 */
  unreserve(provider, model) {
    const key = keyOf(provider, model);
    const next = (this.pending.get(key) ?? 0) - 1;
    if (next <= 0) this.pending.delete(key);
    else this.pending.set(key, next);
  }
  /** 当前所有 pending（诊断用）。 */
  pendingSnapshot() {
    return Object.fromEntries([...this.pending.entries()].sort(([a], [b]) => a < b ? -1 : 1));
  }
  /** 清空 pending（插件卸载 / 测试）。 */
  reset() {
    this.pending.clear();
  }
};
function createCapacityView(ledger) {
  return new CapacityView(ledger);
}

// src/components/subagent-model-map.ts
var KEY = "subagent.model_map";
function parseString(value) {
  return typeof value === "string" ? value.trim() : "";
}
function parseModelMap(raw, warn) {
  const text = (raw ?? "").trim();
  if (text === "") return [];
  let parsed;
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
  const out = [];
  for (const item of parsed) {
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      warn?.("[as-one] subagent.model_map 元素不是对象，已丢弃");
      continue;
    }
    const row = item;
    const from = parseString(row["from"]);
    const hasTo = typeof row["to"] === "string";
    const to = hasTo ? parseString(row["to"]) : "";
    if (from === "" || !hasTo) {
      warn?.("[as-one] subagent.model_map 元素缺 from/to，已丢弃");
      continue;
    }
    if (from.startsWith("/") || from.endsWith("/")) {
      warn?.(`[as-one] subagent.model_map 的 from "${from}" 只有半截（缺 provider 或模型），已丢弃`);
      continue;
    }
    if (to.includes("/")) {
      warn?.(`[as-one] subagent.model_map 目标 "${to}" 不是逻辑模型名，已丢弃`);
      continue;
    }
    out.push({ from, to });
  }
  return out;
}
function modelMapOf(getSetting, warn) {
  return parseModelMap(getSetting?.(KEY), warn);
}
function lookupModelMap(entries, parentModel) {
  const candidates = typeof parentModel === "string" ? [parentModel] : parentModel ?? [];
  for (const key of candidates) {
    if (key === "") continue;
    const hit = entries.find((e) => e.from === key);
    if (hit) return hit.to;
  }
  return void 0;
}
function subagentRouteOfModelMap(entries, parentModelKeys, provider) {
  const target = lookupModelMap(entries, parentModelKeys);
  if (target === void 0 || target === "") return void 0;
  return { provider, model: target };
}

// src/components/subagent-limit.ts
import { AsyncLocalStorage } from "node:async_hooks";
var DEFAULT_TOOL_NAMES = ["subagent", "subagent_fork"];
var AbortedError = class extends Error {
  code = "ABORTED";
  constructor(message) {
    super(message);
    this.name = "AbortedError";
  }
};
function withModel(source, ref) {
  const args = { ...source ?? {} };
  args.provider = ref.provider;
  args.model = ref.model;
  return args;
}
function modelNameOf(exec) {
  const args = exec?.arguments;
  return args && typeof args.model === "string" && args.model !== "" ? args.model : void 0;
}
function parentModelKeysOf(exec) {
  let selection;
  try {
    selection = exec?.agent?.model?.current?.();
  } catch {
    return [];
  }
  if (selection === null || typeof selection !== "object") return [];
  const s = selection;
  const model = typeof s.model === "string" ? s.model.trim() : "";
  if (model === "") return [];
  const keys = [model];
  if (typeof s.provider === "string" && s.provider !== "") {
    keys.push(`${s.provider}/${model}`);
  }
  return keys;
}
function defaultWarn(message) {
  console.warn(message);
}
function applyModelMapFromParent(exec, opts, inject = true) {
  if (modelNameOf(exec) !== void 0) return null;
  const keys = parentModelKeysOf(exec);
  if (keys.length === 0) return null;
  const entries = (opts.readModelMap ?? modelMapOf)(opts.getSetting, opts.warn ?? defaultWarn);
  const target = lookupModelMap(entries, keys);
  if (target === void 0) return null;
  if (target === "") {
    const parent = resolveModel(exec);
    if (parent.source !== "agent.model") return null;
    return { provider: parent.provider, model: parent.model, source: "parent-map" };
  }
  const ref = opts.resolveLogical?.(target) ?? null;
  if (ref === null) {
    (opts.warn ?? defaultWarn)(
      `[as-one] subagent.model_map 目标逻辑模型 "${target}" 无可用成员，已回落下一优先级`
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
    capacityRef: { provider: "as-one", model: target }
  };
}
function applyDefaultModel(exec, opts, inject = true) {
  const explicit = modelNameOf(exec);
  if (explicit !== void 0) return null;
  const raw = opts.getSetting?.("subagent.default_model")?.trim() ?? "";
  if (raw === "") return null;
  const ref = raw.includes("/") ? (() => {
    const [provider, ...rest] = raw.split("/");
    const model = rest.join("/");
    return provider && model ? { provider, model } : null;
  })() : opts.resolveLogical?.(raw) ?? null;
  if (ref === null) return null;
  if (inject) exec.arguments = withModel(exec.arguments, ref);
  return {
    provider: ref.provider,
    model: ref.model,
    source: "default",
    // 与 `applyModelMapFromParent` 同口径：裸逻辑名时容量按逻辑模型算（成员之和）。
    // 若 `raw` 本身带斜杠（`provider/model` 真实路由），容量就按该路由算，不设 capacityRef。
    ...raw.includes("/") ? {} : { capacityRef: { provider: "as-one", model: raw } }
  };
}
function fallbackModelOf(getSetting) {
  const raw = getSetting?.("subagent.fallback_model")?.trim() ?? "";
  return raw === "" ? void 0 : raw;
}
function resolveModel(exec) {
  const args = exec?.arguments;
  const argProvider = args && typeof args.provider === "string" && args.provider !== "" ? args.provider : void 0;
  const argModel = args && typeof args.model === "string" && args.model !== "" ? args.model : void 0;
  if (argModel !== void 0) {
    return { provider: argProvider, model: argModel, source: "arguments" };
  }
  let selection;
  try {
    selection = exec?.agent?.model?.current?.();
  } catch {
    selection = void 0;
  }
  if (selection !== null && typeof selection === "object" && typeof selection.model === "string" && selection.model !== "") {
    const s = selection;
    const provider = typeof s.provider === "string" && s.provider !== "" ? s.provider : void 0;
    return { provider, model: s.model, source: "agent.model" };
  }
  return { provider: void 0, model: void 0, source: "fallback" };
}
function display(resolved) {
  const ref = resolved.capacityRef;
  if (ref !== void 0) {
    if (ref.model === void 0) return "当前模型";
    return ref.provider !== void 0 ? `${ref.provider}/${ref.model}` : ref.model;
  }
  if (resolved.model === void 0) return "当前模型";
  return resolved.provider !== void 0 ? `${resolved.provider}/${resolved.model}` : resolved.model;
}
function limitError(resolved, used, limit) {
  return new AbortedError(
    `subagent 未创建：模型 ${display(resolved)} 的子代理并发已达上限（${used}/${limit}）。当前可用槽位 0 个。请等待已有子代理结束后重试，或直接在当前会话完成这部分工作。`
  );
}
function applySubagentLimit(ctx, capacity, capOf, routeOptions = {}) {
  const toolNames = new Set(DEFAULT_TOOL_NAMES);
  const startContext = new AsyncLocalStorage();
  const boundByRun = /* @__PURE__ */ new Map();
  const warned = /* @__PURE__ */ new Set();
  const warnOnce = (message) => {
    if (warned.has(message)) return;
    warned.add(message);
    (routeOptions.warn ?? defaultWarn)(message);
  };
  const effectiveOptions = { ...routeOptions, warn: warnOnce };
  const release = (res) => {
    if (res.state === "done") return;
    res.state = "done";
    capacity.unreserve(res.provider, res.model);
  };
  const handler = async (exec, next) => {
    const e = exec;
    if (!e.name || !toolNames.has(e.name)) return next();
    const injected = applyModelMapFromParent(e, effectiveOptions, false) ?? applyDefaultModel(e, effectiveOptions, false);
    const resolved = injected ?? resolveModel(e);
    const capProvider = resolved.capacityRef?.provider ?? resolved.provider;
    const capModel = resolved.capacityRef?.model ?? resolved.model;
    const limit = capOf(capProvider, capModel);
    if (limit === null) return next();
    const used = capacity.usage(capProvider, capModel);
    if (used >= limit) throw limitError(resolved, used, limit);
    const reservation = {
      provider: capProvider,
      model: capModel,
      state: "open"
    };
    capacity.reserve(capProvider, capModel);
    try {
      return await startContext.run(reservation, next);
    } finally {
      if (reservation.state === "open") release(reservation);
    }
  };
  const host = ctx;
  host.on("tools/execute", handler);
  host.on("subagent/start", (info) => {
    const res = startContext.getStore();
    if (!res || res.state !== "open") return;
    res.state = "bound";
    const runId = String(info?.runId ?? "");
    if (runId) boundByRun.set(runId, res);
  });
  host.on("subagent/end", (info) => {
    const runId = String(info?.runId ?? "");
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

export {
  createCapacityView,
  modelMapOf,
  subagentRouteOfModelMap,
  fallbackModelOf,
  applySubagentLimit
};
//# sourceMappingURL=chunk-46Z3SPDH.js.map
