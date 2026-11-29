/**
 * 面板宿主接线 —— 把插件的 `AsOneRuntime` 装成 `@as-one/panel` 的 `PanelContext`。
 *
 * 为什么单独一个文件:Electron(`apps/electron/src/main/assembly.ts`)与
 * 本插件共用同一个 `createPanel`,两边**只差构造上下文的那几行** —— 宿主专有的
 * 网关描述(`gatewayState` / `restartGateway`)与 sensenova 池播种在这里补上,
 * 面板方法本身全部来自共享包,行为天然一致。
 *
 * ⚠️ 用户 m01373/m01374 定案:OpenAI/Messages 兼容 API(`/v1/*`)由
 * `external-port` 行在**独立固定端口**上自起 node:http server 提供(端口/主机
 * 读 setting 表 `gateway.port` / `gateway.host`,启动时快照一次;改端口需重载
 * 插件,用户 m02265/m02331 定案)。这边的 `gatewayState` 只用于面板
 * 展示 base_url / 就绪状态,不持有真实 server:
 * - `gatewayState.gateway.close` 保持空操作(真实 server 的 disposer 在
 *   `external-port` 行的 ctx.effect 里,跨行不互相 import —— R1);
 * - `restartGateway` 如实说明独立端口由 external-port 行托管,重载插件即重建。
 * 默认端口仍取 4000,不从 external-port 行跨行读取,避免破坏行隔离。
 */

import type { PanelContext } from "@as-one/panel/src/context.js";
import { createPanel, dispatchPanel } from "@as-one/panel/src/panel.js";
import type { Panel, PanelBundle } from "@as-one/panel/src/panel.js";

import { syncSensenovaPool } from "./setup.js";
import type { AsOneRuntime } from "./setup.js";
import {
  BINDINGS_TEMPLATE,
  bindingsFilePath,
  formatInterval,
  invalidateBindingsCache,
  loadBindings,
  normalizeBinding,
  searchSessions,
} from "./bot-bindings.js";
import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

export interface PanelHostOptions {
  /** 面板展示用的网关端口(缺省 4000;与 Electron 版 DEFAULT_GATEWAY_PORT 对齐)。 */
  gatewayPort?: number;
  /** 面板展示用的网关主机(缺省 127.0.0.1)。 */
  gatewayHost?: string;
}

export interface PanelHost {
  panel: Panel;
  /** 方法名 + 位置参数 → 结果(与 Electron IPC 同一分派器)。 */
  dispatch(method: string, args: unknown[]): Promise<unknown>;
  ctx: PanelContext;
  bundle: PanelBundle;
}

/** 组装 `PanelContext` 并生成方法表。 */
export function createPanelHost(rt: AsOneRuntime, options: PanelHostOptions = {}): PanelHost {
  const port = options.gatewayPort ?? 4000;
  const gatewayHost = options.gatewayHost ?? "127.0.0.1";

  /**
   * 网关状态占位:独立端口的真实 server 归 `external-port` 行持有,这里 `close`
   * 保持空操作(行间不互相 import —— R1)。`error: null` 表示「网关描述就绪」。
   */
  const gatewayState = {
    gateway: {
      port,
      close: async (): Promise<void> => undefined,
    },
    error: null as string | null,
  };

  /**
   * Bot 绑定表能力：面板经 ctx 注入调用，真源仍是 bot-bindings.json（2026-11-29 定案）。
   * 写回复用 src/bot-bindings.ts 的 normalizeBinding 校验，保留文件里的 _说明/_示例
   * 提示字段，并主动失效读取缓存 —— 不写 bot_setting，不新造第二真源。
   */
  const botBindings: NonNullable<PanelContext["botBindings"]> = {
    load: () => loadBindings(),
    save(rawBindings) {
      if (!Array.isArray(rawBindings)) return { ok: false, message: "bindings 必须是数组" };
      const normalized: Array<Record<string, unknown>> = [];
      const errors: string[] = [];
      rawBindings.forEach((raw, index) => {
        const result = normalizeBinding(raw, index);
        if (result.binding) {
          const b = result.binding;
          normalized.push({
            route: b.route,
            session: b.session,
            mode: b.mode,
            ...(b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {}),
            ...(b.schedule
              ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } }
              : {}),
          });
        } else errors.push(result.error);
      });
      if (errors.length > 0) {
        return { ok: false, message: "绑定表校验失败，未写回", errors };
      }
      const file = bindingsFilePath();
      try {
        // 保留既有 _说明/_示例 提示字段：读旧文件 → 覆盖 bindings → 写回。
        let doc: Record<string, unknown> = { ...BINDINGS_TEMPLATE };
        try {
          if (existsSync(file)) {
            const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              doc = { ...(parsed as Record<string, unknown>) };
            }
          }
        } catch {
          // 旧文件损坏：退回模板骨架重建，不把损坏内容带进新文件。
        }
        // 防误清空（用户 m07743 截图暴露的 2026-11-29 绑定被清空回归）：
        // 面板 UI 在 draft 为空时保存按钮已 disabled，正常操作不会提交空数组；
        // 若仍收到空数组且现有文件 bindings 是非空数组，说明是误写/异常路径，
        // 拒绝覆盖真源，要求逐条删除或手动编辑。文件损坏/不存在/读失败时 doc
        // 仍是模板骨架（空 bindings），此保护不触发，维持原重建行为。
        if (
          normalized.length === 0 &&
          Array.isArray(doc.bindings) &&
          doc.bindings.length > 0
        ) {
          return {
            ok: false,
            message: "拒绝保存空绑定表：现有绑定非空，请先逐条删除或手动编辑 bot-bindings.json",
          };
        }
        doc.bindings = normalized;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
        invalidateBindingsCache();
        return { ok: true, message: `已保存 ${normalized.length} 条绑定` };
      } catch (err) {
        return { ok: false, message: `写入绑定表失败：${(err as Error).message}` };
      }
    },
    searchSessions(query, limit) {
      return searchSessions(query, undefined, limit);
    },
  };

  const ctx: PanelContext = {
    db: rt.db,
    registry: rt.registry,
    vault: rt.vault,
    scheduler: rt.scheduler,
    router: rt.router,
    ledger: rt.ledger,
    health: rt.health,
    keyProvider: rt.keyProvider,
    gatewayState,
    gatewayHost,
    restartGateway: async (): Promise<string> =>
      "独立端口由 external-port 行托管,面板不能重启它(重载插件即重建)",
    startedAtMs: rt.startedAtMs,
    // 额度就绪门跟着 runtime 走：面板诊断读调度排序前要先等它，否则会把
    // 「还没刷新过」显示成「调度坏了」（2026-11-18 数据统一）。
    awaitQuota: async () => {
      await rt.awaitQuota?.();
    },
    accountOverlay: rt.accountOverlay,
    setAccountEnabled: rt.setAccountEnabled,
    dataDir: rt.dataDir,
    dbPath: rt.dbPath,
    secretPresence: rt.secretPresence,
    syncRegistry: rt.syncRegistry,
    // 模型勾选写库后通知 DSH 客户端重拉模型选择器缓存（用户 m08547 / issue #3 原因 C）。
    // 核心行把宿主 ctx.emit 挂在 runtime 上，这里窄转发；旧宿主/测试没注入时静默跳过。
    notifyModelsUpdated: rt.notifyModelsUpdated,
    botBindings,
    // SL 好友/群列表（用户 m08493 定案）：bot-channel 行把通道服务窄投影挂到
    // runtime.botChannel，这里转发；未挂载（通道行没加载）时 undefined → 面板
    // listBotTargets 返回 connected=false。
    ...(() => {
      const botChannel = rt.botChannel;
      return botChannel ? { botTargets: { list: () => botChannel.listBotTargets() } } : {};
    })(),
  };

  const bundle = createPanel(ctx, { syncSensenovaPool });
  // 网关 401/403 时 fire-and-forget 调它(见 setup.ts 的 'onSensenovaKeyInvalid'
  // 注入点):自愈实现只能活在 createPanel 闭包里(要跑登录 + 建 key + 换池),
  // 而网关注入点在那之前就构造好了 —— 用这个注册口搭桥,与 electron
  // `assembly.ts` 的模块级 `sensenovaKeyRepair` 同一手法。
  rt.setSensenovaKeyRepair(bundle.snRepairKey);
  return {
    panel: bundle.panel,
    dispatch: (method, args) => dispatchPanel(bundle.panel, method, args),
    ctx,
    bundle,
  };
}
