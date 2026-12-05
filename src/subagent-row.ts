/**
 * 子代理行 —— bundle 拆分后的子代理相关组（patch 行 `@bvbhu/as-one/subagent`）。
 *
 * 单包多 patch 行拆分（用户 D1 决策）后的第三行，只装两件事：
 * 1. 子代理会话模型选择器中转路由（continuable 子代理页原生选择器被硬禁用，
 *    这里挂中转路由:模型目录/会话信息/pending 选择/切换,复用宿主 sessionController）;
 * 2. 子代理并发限制 = 模型自身的并发容量（启用凭据数 × 每凭据并发）。
 *
 * 依赖核心行的 `asOneCore` 服务（runtime / subagentCapOf / ledger），跨行只经
 * 该服务或宿主事件,不 import 任何其他行模块。
 */

import { buildSubagentModelRoutes, subagentModelDepsOf } from "./subagent-model-api.js";
import { applySubagentLimit } from "./components/subagent-limit.js";
import { modelMapOf, subagentRouteOfModelMap } from "./components/subagent-model-map.js";
import { createCapacityView } from "./components/capacity.js";
import { AS_ONE_PROVIDER } from "./llm-adapter.js";
import type { AsOneRuntime } from "./setup.js";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";

export const name = "@bvbhu/as-one/subagent";
export const inject = ["webServer", "asOneCore"];

export function apply(ctx: Context): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
    | AsOneCoreService
    | undefined;
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, subagent row skipped");
    return;
  }
  const runtime = core.runtime as AsOneRuntime;

  ctx.effect(
    () => {
      // 逻辑模型名 → 真实路由（映射表目标解析 + 并发容量口径共用）。
      const resolveLogicalModel = (name: string): { provider: string; model: string } | null => {
        const slash = name.indexOf("/");
        if (slash > 0) {
          const provider = name.slice(0, slash);
          const model = name.slice(slash + 1);
          return provider !== "" && model !== "" ? { provider, model } : null;
        }
        try {
          const first = runtime.scheduler.chain(name)[0];
          return first ? { provider: first.endpoint.provider, model: first.endpoint.model } : null;
        } catch {
          return null;
        }
      };
      // 创建后自动改模型（用户 m22777 定案）:拿父会话当前模型 → 查 subagent.model_map
      // → 把**目标逻辑模型名**交给 subagent-model-api，在 agent/created 里写进 child Session。
      //
      // ⚠️ 关键：这里必须返回 `{provider: "as-one", model: <逻辑模型名>}`，**绝不能**把
      // 逻辑名解析成网关内部的真实路由（如 `{provider:"mrouter", model:"deepseek-v4-1-flash"}`）。
      // 原因（2026-12-05 实测报错）：`mrouter` 是 as-one 网关内部的调度代号，DSH 宿主
      // 根本没有注册它的 adapter，写进 Session 后宿主会直接抛
      //   no adapter registered for provider "mrouter"
      // 宿主只认 `as-one` 这一个 provider（`src/llm-adapter.ts:64` AS_ONE_PROVIDER），
      // 逻辑模型名由 as-one 网关在自己的 chain 里解析。**容量计算才需要真实路由**
      // （`subagent-limit.ts` 的 `capOf` 查 `real_model` 表），两者口径不同，别混用。
      const autoModelFor = (parentSessionId: string): { provider: string; model: string } | undefined => {
        const sessionsService = (ctx as unknown as {
          get?(name: string): unknown;
        }).get?.("sessions") as { get?(id: string): unknown } | undefined;
        const parentSession = sessionsService?.get?.(parentSessionId) as {
          requestHeader?(): { config?: { provider?: unknown; model?: unknown } } | undefined;
        } | undefined;
        const config = parentSession?.requestHeader?.()?.config;
        const model = typeof config?.model === "string" ? config.model.trim() : "";
        if (model === "") return undefined;
        const provider = typeof config?.provider === "string" ? config.provider.trim() : "";
        const keys = provider === "" ? [model] : [`${provider}/${model}`, model];
        const entries = modelMapOf(runtime.getSetting, (m) => ctx.logger?.warn?.(m));
        return subagentRouteOfModelMap(entries, keys, AS_ONE_PROVIDER);
      };
      // 注入 runtime.db.subagentModelPending:休眠子代理的待切换选择持久化在这里,
      // 下次真实 agent/created 时 drain 写入 child Session 的 model/selection。
      const deps = subagentModelDepsOf(ctx, runtime.db.subagentModelPending, autoModelFor);
      const subagentModelRoutes = buildSubagentModelRoutes(deps);
      // 容量视图包装 rt.ledger（真实在途账本），组件只按 setting 表的开关/配额裁决。
      const capacity = createCapacityView(runtime.ledger);
      // 子代理并发限制 = 模型自身的并发容量（启用凭据数 × 每凭据并发；逻辑模型取成员之和）。
      // 2026-11 用户定案：不再有任何 subagentLimit.* 设置项。
      const disposeSubagentLimit = applySubagentLimit(ctx, capacity, runtime.subagentCapOf, {
        getSetting: runtime.getSetting,
        resolveLogical: resolveLogicalModel,
        // m12301：映射表解析/解析失败的告警走行日志，不污染 console。
        warn: (message) => ctx.logger?.warn?.(message),
      });

      const disposers: (() => void)[] = [];
      for (const route of subagentModelRoutes) {
        try {
          // 宿主 register 收单条路由对象;返回 disposer。
          disposers.push(ctx.webServer.register(route as never));
        } catch (err) {
          ctx.logger?.warn?.(`[as-one] register route ${route.path} failed:`, err);
        }
      }
      ctx.logger?.info?.(
        `[as-one] mounted ${subagentModelRoutes.length} subagent-model route(s)`,
      );

      return () => {
        // 逆注册顺序:并发限制（释放 bound 预留 + capacity.reset）→ 中转路由。
        disposeSubagentLimit();
        for (const dispose of disposers) dispose();
      };
    },
    "@bvbhu/as-one/subagent: model selector routes + concurrency limit",
  );
}
