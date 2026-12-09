import {
  applySubagentLimit,
  createCapacityView,
  modelMapOf,
  subagentRouteOfModelMap
} from "./chunk-46Z3SPDH.js";
import {
  AS_ONE_PROVIDER
} from "./chunk-FHXYEZLD.js";
import "./chunk-NKUWYMSW.js";
import {
  buildSubagentModelRoutes,
  subagentModelDepsOf
} from "./chunk-UGGNRO4W.js";
import "./chunk-YCQLH72C.js";
import "./chunk-IWMMQ3K7.js";

// src/subagent-row.ts
var name = "@bvbhu/as-one/subagent";
var inject = ["webServer", "asOneCore"];
function apply(ctx) {
  const core = ctx.get("asOneCore");
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, subagent row skipped");
    return;
  }
  const runtime = core.runtime;
  ctx.effect(
    () => {
      const resolveLogicalModel = (name2) => {
        const slash = name2.indexOf("/");
        if (slash > 0) {
          const provider = name2.slice(0, slash);
          const model = name2.slice(slash + 1);
          return provider !== "" && model !== "" ? { provider, model } : null;
        }
        try {
          const first = runtime.scheduler.chain(name2)[0];
          return first ? { provider: first.endpoint.provider, model: first.endpoint.model } : null;
        } catch {
          return null;
        }
      };
      const autoModelFor = (parentSessionId) => {
        const sessionsService = ctx.get?.("sessions");
        const parentSession = sessionsService?.get?.(parentSessionId);
        const config = parentSession?.requestHeader?.()?.config;
        const model = typeof config?.model === "string" ? config.model.trim() : "";
        if (model === "") return void 0;
        const provider = typeof config?.provider === "string" ? config.provider.trim() : "";
        const keys = provider === "" ? [model] : [`${provider}/${model}`, model];
        const entries = modelMapOf(runtime.getSetting, (m) => ctx.logger?.warn?.(m));
        return subagentRouteOfModelMap(entries, keys, AS_ONE_PROVIDER);
      };
      const deps = subagentModelDepsOf(ctx, runtime.db.subagentModelPending, autoModelFor);
      const subagentModelRoutes = buildSubagentModelRoutes(deps);
      const capacity = createCapacityView(runtime.ledger);
      const disposeSubagentLimit = applySubagentLimit(ctx, capacity, runtime.subagentCapOf, {
        getSetting: runtime.getSetting,
        resolveLogical: resolveLogicalModel,
        // m12301：映射表解析/解析失败的告警走行日志，不污染 console。
        warn: (message) => ctx.logger?.warn?.(message)
      });
      const disposers = [];
      for (const route of subagentModelRoutes) {
        try {
          disposers.push(ctx.webServer.register(route));
        } catch (err) {
          ctx.logger?.warn?.(`[as-one] register route ${route.path} failed:`, err);
        }
      }
      ctx.logger?.info?.(
        `[as-one] mounted ${subagentModelRoutes.length} subagent-model route(s)`
      );
      return () => {
        disposeSubagentLimit();
        for (const dispose of disposers) dispose();
      };
    },
    "@bvbhu/as-one/subagent: model selector routes + concurrency limit"
  );
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=subagent.js.map
