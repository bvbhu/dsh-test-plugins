/**
 * 网关核心行 —— bundle 拆分后的根入口（`@bvbhu/as-one`，patch id 保持 `as-one-gateway`）。
 *
 * 单包多 patch 行拆分（用户 D1 决策：网关核心不拆，拆「子代理相关 / 对外端口 /
 * 外部用量」+ 公共服务层）。本行只做网关核心：面板路由 + LLM adapter（嵌进 DSH
 * 原生模型选择器）+ 压缩增强 + 内部换档触发。子代理路由 / 对外网关路由 /
 * 外部用量采集各自独立成行（见 subagent-row / gateway-port-server /
 * external-usage-row），跨行只经 `asOneCore` 服务或宿主事件。
 *
 * 写法仿 dsh-usage-statistics-panel/src/index.ts:
 * - 导出 name / inject / apply(cordis 直接加载);
 * - ctx.effect(回调, label) 注册生命周期:回调立即执行,返回值 = disposer,
 *   在 ctx 销毁(HMR / 卸载)时调用 —— 路由与 adapter 一起清理。
 *
 * LLM adapter 用 `ctx.inject(["llm"], …)` 子 fiber:依赖没满足就不执行,
 * 网关/面板路由不受影响。注册必须发生在 effect 里:宿主 `registerAdapter`
 * 用 `ctx.effect` 记账,子 fiber 销毁时自动摘掉,否则下次 apply 撞
 * `DUPLICATE_ADAPTER`。
 */

import { warmupDeepseekTokenizer } from "@as-one/core/src/tokenizer/deepseek.js";

import { buildPanelRoutes } from "./panel-routes.js";
import { createBotSessionViaHost, listWorkspaceEntries, workspaceMainDirectoryOf } from "./bot-session-host.js";
import { seedBundledPersonas } from "./bot-assets.js";
import { asOneHome } from "./bot-bindings.js";
import { AS_ONE_PROVIDER, AsOneLlmAdapter } from "./llm-adapter.js";
import { adapterSlot, takeOverAdapterRegistration } from "./llm-adapter-registration.js";
import type { DshAttachmentService } from "./llm-types.js";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import { resolve } from "node:path";
import {
  internalSwitch,
  setCompactHost,
  readHostAutoEnabled,
  type CompactTriggerCompaction,
} from "./compact-trigger.js";
import { rerouteSettingsFrom } from "./reroute.js";
// 2026-12-05 用户定案：mhybot 只保留米签到、不提供聊天，`asone-chat` 插件已归档，
// `panel-runtime.json` 没有消费者 → 下面这组导入暂时不用（写入点在下方 large 注释块里）。
// 保留 import 而不删，是为了恢复那段代码时一行都不用改；`panel-runtime.ts` 模块本身也保持原样。
// eslint-disable-next-line @typescript-eslint/no-unused-vars
import {
  buildPanelRuntime,
  readBotApiToken,
  resolvePanelBaseUrlFromHost,
  writePanelRuntimeIfChanged,
} from "./panel-runtime.js";
import { applyCompaction } from "./components/compaction/index.js";
import { createCapacityView } from "./components/capacity.js";
import { startGatewayPortServer } from "./gateway-port-server.js";

export const name = "@bvbhu/as-one";
export const inject = ["webServer", "asOneCore"];

/**
 * 2026-12-17 用户定案：「把 port 子组件合并进网关」。
 *
 * 原 `as-one-external-port` 独立行（`src/external-port-row.ts`）并入本行：
 * apply 时自起 node:http 固定端口（默认 4000，读 setting `gateway.port` /
 * `gateway.host`），不再有第二行。DSH 的 LLM adapter 也默认走这个端口
 * （见 llm-adapter.ts / port-upstream.ts），让 bili/bill 看到本地 4000 出口。
 */
export function apply(ctx: Context): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
    | AsOneCoreService
    | undefined;
  if (!core) {
    // 核心行未就绪(setup 失败或加载顺序异常):本行不挂任何东西,其余行同理。
    ctx.logger?.warn?.("[as-one] core service unavailable, gateway row skipped");
    return;
  }
  const runtime = core.runtime;

  // 对外网关固定端口 server 的生命周期归本行（用户定案：合并进网关行）。
  // 每次 apply 起一个；卸载走 ctx.effect 的 disposer 等连接关完。
  ctx.effect(
    () => {
      const server = startGatewayPortServer({
        core,
        logger: ctx.logger as unknown as { info?(m: string): void; warn?(m: string): void; error?(m: string, ...a: unknown[]): void },
      });
      return server.dispose;
    },
    "@bvbhu/as-one: gateway fixed-port server",
  );

  // 压缩拦截器要挂在有 `llm` 服务的子 fiber 上（下面 llm effect 里装配），
  // 这里先留 disposer 槽位（disposer 在本行 effect 销毁时统一调用）。
  let disposeCompaction: (() => void) | undefined;

  ctx.effect(
    () => {
      // 内置人设资产幂等播种（task-23）：包内 assets/personas → ~/.as-one/personas，
      // 让用户在面板文件库直接看到内置大肥鱼人设。幂等、绝不覆盖用户文件；
      // 失败只告警，不阻断本行激活。
      const seed = seedBundledPersonas(asOneHome());
      if (!seed.ok) ctx.logger?.warn?.(`[as-one] 内置人设播种失败：${seed.message}`);
      // 一键创建 DSH 会话（用户 m03784/m04053 定案）：DSH 0.2.2-rc.5 的真实 API
      // 是 sessionController.create({workspaceId?, cwd}) + sessionController.
      // rename（标题），工作区 id 来自 workspaceRegistry.list() —— 旧代码注入
      // agents.createSession（只收 cwd，title 被静默丢弃，工作区从未真正挂载）。
      // 服务缺失时 host 逻辑如实报「能力不可用」，绝不假成功、绝不磁盘扫描冒充。
      const hostDeps: {
        createSession?: (a: { workspaceId?: string; cwd?: string; agentPreset?: string }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
        renameSession?: (a: { sessionId: string; title: string }) => Promise<{ ok: boolean; error?: string }>;
        findWorkspaceByPath?: (path: string) => { id: string; name: string; path: string } | undefined;
        listWorkspaces?: () => Array<{ id: string; name: string; path: string }>;
      } = {};
      ctx.inject(["sessionController", "workspaceRegistry"], (child) => {
        const sessionController = child.get("sessionController") as
          | {
              create: (req: { workspaceId?: string; cwd?: string; agentPreset?: string }) => Promise<{ sessionId: string }>;
              rename: (req: { sessionId: string; title: string }) => Promise<void>;
            }
          | undefined;
        const workspaceRegistry = child.get("workspaceRegistry") as
          | {
              list: () => Array<{ id: string; title: string; path?: string; defaultEnvironmentId?: string }>;
              /** DSH 0.4 的 environments 服务（mainDirectory 读主目录）；0.3 下没有该属性。 */
              environments?: { mainDirectory(id: string): string };
            }
          | undefined;
        if (sessionController) {
          hostDeps.createSession = async (a) => {
            try {
              const res = await sessionController.create(a);
              return { ok: true as const, sessionId: res.sessionId };
            } catch (err) {
              return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
            }
          };
          hostDeps.renameSession = async (a) => {
            try {
              await sessionController.rename(a);
              return { ok: true as const };
            } catch (err) {
              return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        if (workspaceRegistry) {
          // 0.3 读 ws.path / 0.4 读 environments.mainDirectory(defaultEnvironmentId)，
          // 取不到的条目跳过（详见 bot-session-host.ts 的 workspaceMainDirectoryOf）。
          hostDeps.findWorkspaceByPath = (path) => {
            for (const ws of workspaceRegistry.list()) {
              const resolved = workspaceMainDirectoryOf(ws, workspaceRegistry.environments);
              if (resolved === undefined) continue;
              if (resolve(resolved) === resolve(path)) return { id: ws.id, name: ws.title, path: resolved };
            }
            return undefined;
          };
          hostDeps.listWorkspaces = () =>
            listWorkspaceEntries(
              () => workspaceRegistry.list(),
              workspaceRegistry.environments,
            );
        }
      });
      // 面板要先建出来 —— 预热门要借它的 `syncAllQuota(true)` 打真实探针。
      const panelRoutes = buildPanelRoutes(runtime, {
        // 面板建会话不走预设（用户手动选位置），agentPreset 只由 QQ 侧显式传。
        createBotSession: (a) =>
          createBotSessionViaHost(
            { location: a.location, title: a.title },
            hostDeps,
          ),
        listWorkspaces: () => hostDeps.listWorkspaces?.() ?? [],
      });

      ctx.inject(["llm"], (child) => {
        child.effect(() => {
          const adapter = new AsOneLlmAdapter(runtime, {
            // ⚠️ DSH 的对话请求走这条进程内路径（`adapter.stream()` → `resolveUpstream`），
            // **不经过** `/v1/chat/completions` 路由 —— 所以预热门必须在这里再注入一次，
            // 否则启动后首个请求仍会拿空额度快照排成 members 配置序（恒走 trae）。
            warmup: core.warmup,
            // 宿主 attachments 服务的惰性取用口 —— adapter 靠它把 `read_image`
            // 与用户附件的「附件引用」读成字节再编成 data URL。
            //
            // ⚠️ 故意不把 attachments 写进 `ctx.inject([...])`:纯 Web 宿主 / 没挂
            // 附件服务的部署里,整个 adapter 都不该因此消失(那样连文本模型都选不到)。
            // 服务缺失时 adapter 如实降级(丢图片块),文本请求照常。
            // 现读 setting 表:面板保存后下一个请求就换车道。
            reroutes: () => rerouteSettingsFrom(runtime.getSetting),
      // 出站图片压缩（用户 2026-12-13 定案）：设置页已撤掉三项开关，
      // **只对 codearts 固定开启**，参数写死在 core/connectors/codearts.ts，
      // 这里不再注入任何设置读取口。
      resolveAttachments: () => {
              try {
                return (child.get("attachments") as DshAttachmentService | undefined) ?? undefined;
              } catch {
                return undefined;
              }
            },
          });
          // ⚠️ **注册/注销走「跨代接管」**（见 `llm-adapter-registration.ts` 文件头）：
          // HMR 是「先 dispose 旧行、再 apply 新行」——旧实现把注销放在 dispose 里，
          // 于是从那一刻到新行 apply 完成（import 新模块 + new adapter，几百 ms~数秒）
          // 之间，`as-one` 这条 provider 路由在 llm 注册表里**不存在**，期间的请求
          // 一律撞 `NO_ADAPTER`（用户 2026-12-21 报「本轮运行失败 no adapter
          // registered for provider "as-one"」）。
          //
          // 现在：adapter 先构造好（上面的慢活），换注册落在一次**同步调用**里；
          // dispose 只标 stale、不注销，等新一代接管或宽限期兜底清理。
          const registration = takeOverAdapterRegistration({
            slot: adapterSlot(),
            provider: AS_ONE_PROVIDER,
            register: () => child.llm.registerAdapter([AS_ONE_PROVIDER], adapter),
            log: child.logger,
          });

          // 压缩增强拦截器挂在同一 child 上（它有 llm 服务）。失败只记日志，
          // 宿主原摘要不受影响。
          try {
            disposeCompaction = applyCompaction({
              ctx: child as unknown as Context,
              runtime,
              capacity: createCapacityView(runtime.ledger),
              getSetting: (key) => runtime.getSetting(key),
            });
          } catch (err) {
            child.logger?.warn?.("[as-one] compaction enhancement setup failed:", err);
          }

          return () => {
            // ⚠️ 这里**不直接注销** adapter：`dispose()` 只标 stale 并挂宽限期兜底，
            // 让重建期间的请求继续命中旧 adapter（理由见 llm-adapter-registration.ts）。
            try {
              registration.dispose();
            } catch (err) {
              child.logger?.warn?.("[as-one] llm adapter dispose failed:", err);
            }
          };
        }, "@bvbhu/as-one: llm adapter");
      });

      // 预热 DeepSeek 分词表(纯内存建表 ~100ms)。放在挂载时而不是第一次请求时:
      // 那一百毫秒恰好落在「用户按下回车」上就很明显。
      warmupDeepseekTokenizer();

      // 只补「内部换档」这一种宿主看不见的压缩触发;不接管任何宿主压缩事件。
      setCompactHost({
        compaction: (() => {
          try {
            const service = (ctx.get("compaction") as CompactTriggerCompaction | undefined) ?? undefined;
            if (!service) return undefined;
            // 宿主 BasicCompaction 的 auto=false 时不注册自动压缩监听（其
            // compactIfNeeded 不检查 auto），网关此时也不应替它触发（用户
            // 定案：自带压缩开着才做）。读不到 config.auto 时保守按 true
            // 兜底 —— 拿不到就保持现有行为，避免静默跳过导致功能倒退。
            const auto = readHostAutoEnabled(service);
            return {
              compactIfNeeded: service.compactIfNeeded.bind(service),
              autoEnabled: auto ?? true,
            };
          } catch {
            return undefined;
          }
        })(),
        warn: (message, error) => ctx.logger?.warn?.(message, error),
        debug: (message) => ctx.logger?.debug?.(message),
      });
      try {
        const host = ctx as unknown as {
          on(
            event: string,
            listener: (payload: unknown, next: () => unknown) => unknown,
            opts?: unknown,
          ): () => void;
        };
        host.on(
          "agent/request",
          (payload, next) =>
            internalSwitch.onAgentRequest(
              payload as Parameters<typeof internalSwitch.onAgentRequest>[0],
              next,
            ),
          { prepend: true },
        );
      } catch (err) {
        ctx.logger?.warn?.("[as-one] compact trigger registration skipped:", err);
      }

      const disposers: (() => void)[] = [];
      for (const route of panelRoutes) {
        try {
          // 宿主 register 收单条路由对象;返回 disposer。
          disposers.push(ctx.webServer.register(route as never));
        } catch (err) {
          ctx.logger?.warn?.(`[as-one] register route ${route.path} failed:`, err);
        }
      }
      ctx.logger?.info?.(
        `[as-one] mounted ${panelRoutes.length} panel route(s)`,
      );

      /**
       * 面板运行坐标落盘（用户 2026-12-01 定案 batch3 §C1）—— **2026-12-05 起停用**。
       *
       * 原用途：yunzai 侧的 `asone-chat` 插件跨进程，靠 `panel-runtime.json` 找到
       * 面板聊天接口。
       *
       * 为什么停用（用户 2026-12-05 定案）：mhybot 只保留米游社签到，**不再提供
       * 聊天服务**，`asone-chat` 插件已从运行目录移除并归档到
       * `D:\projects\bot\asone-chat-archive\`。没有消费者再读这个文件，继续写只会
       * 每次启动多落一个孤儿文件。
       *
       * 保留代码（注释而非删除）的理由：将来若重新需要跨进程暴露面板坐标，这段是
       * 现成的正确实现（`resolvePanelBaseUrlFromHost` 的三路兜底 + 不猜端口）。
       * 恢复时取消注释即可，`panel-runtime.ts` 模块本身保持原样。
       *
       * ⚠️ 恢复前先确认 `panel-runtime.json` 的**读取方**确实回来了，否则写它没有意义。
       */
      // try {
      //   const host = ctx as unknown as {
      //     webApp?: { getAdvertisedUrl?: () => string | null };
      //     webServer?: {
      //       getOrigin?: () => string | null;
      //       address?: () => { address?: string | null; port?: number | string | null } | null;
      //     };
      //   };
      //   const baseUrl = resolvePanelBaseUrlFromHost({
      //     webAppUrl: host.webApp?.getAdvertisedUrl?.() ?? undefined,
      //     webServerOrigin: host.webServer?.getOrigin?.bind(host.webServer),
      //     webServerAddress: host.webServer?.address?.bind(host.webServer),
      //     env: process.env,
      //   });
      //   const coords = buildPanelRuntime({ baseUrl, token: readBotApiToken(runtime.getSetting) });
      //   const result = writePanelRuntimeIfChanged(coords, { logger: ctx.logger });
      //   if (baseUrl === null) {
      //     ctx.logger?.warn?.(
      //       "[as-one] 拿不到面板地址（webServer/webApp 未提供），panel-runtime.json 的 baseUrl 写为 null；" +
      //         "yunzai 侧将回落自己的配置",
      //     );
      //   } else if (result.written) {
      //     ctx.logger?.info?.(`[as-one] 面板运行坐标已写入：${baseUrl}`);
      //   }
      // } catch (err) {
      //   ctx.logger?.warn?.("[as-one] 面板运行坐标写入跳过:", err);
      // }

      return () => {
        // 逆注册顺序:压缩 → 面板路由（子 fiber 销毁时摘 adapter）。
        disposeCompaction?.();
        for (const dispose of disposers) dispose();
      };
    },
    "@bvbhu/as-one: gateway core (panel routes + llm adapter + compaction)",
  );
}
