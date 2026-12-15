/**
 * 面板域的共享上下文 —— 装配层注入给各域工厂的唯一入口。
 *
 * 为什么单独抽成一个包(`@as-one/panel`):Electron 与 DSH 插件要把同一套
 * 管理面板(逻辑模型 / 渠道 / 账号池 / 用量 / 设置)挂出来,过去面板逻辑长在
 * `apps/electron/src/main/assembly.ts` 里,插件只能各写一份精简版,两边必然漂移。
 * 现在面板域只认这里的 `PanelContext`,谁来装配(Electron 主进程 / 插件宿主进程)
 * 就由谁提供实现。
 *
 * 字段全部来自 `@as-one/core`,只有 `GatewayState` 是面板自己定义的可变状态对象
 * (重启网关后要能被面板看到,所以是引用不是快照)。
 */
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import type { Router } from "@as-one/core/src/router/router.js";
import type { InflightLedger as RouterLedger } from "@as-one/core/src/router/inflight-ledger.js";
import type { HealthRegistry as RouterHealthRegistry } from "@as-one/core/src/router/health.js";
import type { KeyProvider } from "@as-one/core/src/gateway/types.js";
import type {
  PluginCheckinResult,
  PluginLoginResult,
  PluginMethodsResult,
  PluginModelsResult,
  PluginReloadResult,
} from "@as-one/core/src/plugin-protocol/login.js";
import type { ChannelPluginBinding } from "@as-one/core/src/plugin-protocol/channel-binding.js";
import type {
  PluginAccountsResult,
  PluginActionResult,
  PluginUsageResult,
} from "./plugin-auth.js";
import type { CommandPanelReadOk } from "./types.js";

/**
 * 网关运行时状态(可变对象,装配层与面板共享同一个引用)。
 *
 * `gateway` 为 null 表示当前没有监听(首次绑定失败或重启中);`error` 是最近
 * 一次失败原因。面板的 `ready/reason` 与托盘的「网关运行中 …」都读它 ——
 * 重启网关后不需要重建面板,状态自然跟着变。
 */
export interface GatewayState {
  gateway: { port: number; close(): Promise<void> } | null;
  error: string | null;
}

export interface PanelContext {
  db: AsOneDatabase;
  registry: ProviderRegistry;
  vault: CredentialVault;
  scheduler: Scheduler;
  router: Router;
  ledger: RouterLedger;
  health: RouterHealthRegistry;
  keyProvider: KeyProvider;
  /**
   * 网关运行时状态(可变引用)。
   *
   * 用对象引用而不是两个标量,是因为「重启网关」会在面板已创建之后
   * 换掉 gateway 实例 —— 标量会被域工厂的闭包按值捕获,重启后
   * 面板仍报旧状态。
   */
  gatewayState: GatewayState;
  gatewayHost: string;
  /**
   * 重启网关的实现(装配层持有,面板只转发)。
   *
   * 放 ctx 里而不是让面板自己 close/start:startGateway 需要完整
   * `gatewayOptions`(keyProvider/modelProvider/resolveUpstream/onRequestDone
   * 等闭包),那份配置只有装配层有;面板再造一份必然漏字段。
   */
  restartGateway: () => Promise<string>;
  startedAtMs: number;
  /**
   * 「额度快照就绪门」—— 读调度排序之前 await 它，看到的才是与请求路径同一份数据。
   *
   * 2026-11-18 用户定案「同步到所有使用面，保证数据唯一」：进程刚启动时额度表是空的，
   * 此时 `scheduler.chain()` 的到期排序键全并列 → 退化成配置序。诊断/面板若在这时
   * 读，会显示成「调度坏了」，实际只是没人触发过刷新。可选：纯面板测试里没有它。
   */
  awaitQuota?: () => Promise<void>;
  accountOverlay: Map<string, boolean>;
  /**
   * 账号启停的**唯一写口**(缓存 + 落库 `setting` 表)。
   *
   * 面板不再直接 `accountOverlay.set()` —— 那样只改内存,重启后停用的账号
   * 会被重新启用(凭据还在库里),属于安全问题。
   */
  setAccountEnabled: (ref: string, enabled: boolean) => void;
  /**
   * 渠道是否启用 —— **只认 DSH 子组件行的 live 值**(2026-12-06 用户定案:
   * 「子组件开关不是设置项,就是 DSH 的子组件」「所以就别做镜像」)。
   *
   * 语义:`false` = 该渠道的渠道行没装载(用户关掉该子组件)或其 `enabled` 为假;
   * 渠道页/签到卡据此不渲染那个渠道。没有对应子组件的 provider(openrouter 等)
   * 不受开关管辖,恒 `true`。装配层注入(runtime.isChannelEnabled)。
   */
  isChannelEnabled: (provider: string) => boolean;
  /** 数据目录(库、日志都在里面);面板只读展示。 */
  dataDir: string;
  dbPath: string;
  /**
   * 密钥在场表(`"<provider>/<username>" → true`)。
   *
   * `vault.secret` 是异步 API,而面板读数路径全是同步的(契约方法不是 async),
   * 所以装配时一次性探测完各账号的密钥在场情况,同步读这里。
   */
  secretPresence: Map<string, boolean>;
  /**
   * 把库里的最新状态重新投影进注册表索引(面板写库之后调用)。
   *
   * 数据库是唯一真源,但 scheduler / gateway / 面板读数仍走
   * `registry.getXxx` 这套查找 API —— 写完库不刷新索引,就会出现
   * 「库里已删、页面还在」。每个写入方法在 `scheduler.invalidate()` 旁边
   * 一并调用本函数。
   */
  syncRegistry: () => void;
  /**
   * 模型清单变更通知（用户 m08547 指向的 issue #3 原因 C；2026-11-29）。
   *
   * DSH 客户端的模型选择器缓存只在收到 `llm/models-updated` / `llm/adapters-updated`
   * 宿主事件时重拉。面板写库只做 `scheduler.invalidate()` + `syncRegistry()` 的话，
   * 新勾选的模型要等无关刷新才会出现在 DSH 全局选择器里 —— 所以由宿主注入一个
   * 窄回调，面板写完模型清单后通知一次。回调只负责发事件，不改路由拓扑；
   * 旧宿主/纯面板测试没有它时静默跳过（可选）。
   */
  notifyModelsUpdated?: (provider: string) => void;
  /**
   * Bot 绑定表能力（用户 2026-11-27/29 定案：`~/.as-one/bot-bindings.json` 为唯一真源）。
   *
   * 面板数据层不直接碰 fs，绑定读写/会话搜索由宿主注入 —— 本包可以被 Electron
   * 与 DSH 插件两边装配，宿主才知道绑定表与会话索引的实际路径（环境变量覆盖等）。
   * 可选：纯面板测试 / 老装配点没有它，相关方法返回明确的「能力不可用」。
   */
  botBindings?: {
    load(): { file: string; bindings: Array<{ route: string; session: string; workspace?: string; wakeWords: string[]; schedule: { everySeconds: number; prompt: string } | null; personaPath?: string; modePromptPath?: string }>; errors: string[] };
    save(rawBindings: unknown[]): { ok: boolean; message: string; errors?: string[] };
    searchSessions(query: string, limit?: number): Array<{ id: string; title: string; workspace: string }>;
    /** 一键创建并只绑定当前 route；未注入/创建/绑定失败均如实返回。 */
    createAndBindSession(a: {
      title?: string;
      location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
      binding: unknown;
      route?: string;
    }): Promise<{ ok: boolean; sessionId?: string; error?: string; warning?: string; bindSaved?: boolean }>;
    /** 只绑定已创建会话的当前 route（不创建会话，供绑定失败重试）。 */
    bindSession(a: { sessionId: string; binding: unknown; route?: string }): Promise<{ ok: boolean; sessionId?: string; error?: string; bindSaved?: boolean }>;
    /** 真实 DSH 工作区列表（workspaceRegistry.list() 投影 id/name/path）。 */
    listWorkspaces(): Array<{ id: string; name: string; path: string }>;
    /** 文件库：人设/音频/提示词（~/.as-one/{personas,audio,prompts}）。 */
    listFiles(kind: "persona" | "audio" | "prompt"): Array<{ name: string; sizeBytes: number; mtimeMs: number }>;
    importFile(kind: "persona" | "audio" | "prompt", name: string, contentBase64: string): { ok: boolean; name?: string; message?: string };
    renameFile(kind: "persona" | "audio" | "prompt", oldName: string, newName: string): { ok: boolean; name?: string; message?: string };
    deleteFile(kind: "persona" | "audio" | "prompt", name: string): { ok: boolean; message?: string };
    /** 全局配置引用探针（bot.persona.path / bot.chime.sound.*；rename/delete 保护用，宿主注入）。 */
    globalFileReference?(kind: "persona" | "audio" | "prompt", name: string): boolean;
    readFileText(name: string, kind?: "persona" | "audio" | "prompt"): { name: string; text: string } | null;
  };
  /**
   * Bot 通道能力（用户 m08493 定案：面板要 SL 好友/群列表）。
   *
   * 面板数据层不直接碰 OneBot WS，列表读取由宿主注入 —— 与 botBindings 同款
   * 窄槽设计（面板包可被 Electron 与 DSH 插件两边装配）。可选：纯面板测试 /
   * 老装配点没有它时，listBotTargets 返回 connected=false + 明确错误。
   */
  botTargets?: {
    list(): Promise<{
      friends: Array<{ id: string; name: string; remark: string; nickname: string }>;
      groups: Array<{ id: string; name: string; remark: string; groupName: string }>;
      connected: boolean;
      qq: string | null;
      error?: string;
    }>;
  };
  /**
   * bot_identity 刷新（用户 2026-12-02 23:24 定案：面板「刷新昵称」强制回查
   * 已知 openid，忽略 TTL，no_friend 也重试一次）。宿主（bot-channel 行）注入
   * IdentityStore.refresh；未注入时面板返回 { ok:false, refreshed:0, failed:0 }。
   */
  botIdentityRefresh?: () => Promise<{ ok: boolean; refreshed: number; failed: number }>;
  /**
   * QQ 自定义菜单 / 指令面板**只读**投影（用户 m21111 / m21115 定案：as-one 移除
   * 「写菜单/面板」的能力，改由用户在 QQ 开发后台网页手动配置；设置页只读展示）。
   * **只发 GET**，绝不再 PUT /v2/menu 或 DELETE /v2/panels。宿主（通道行）注入；
   * 未注入时面板如实返回 ok:false + 明确错误。
   */
  commandPanel?: {
    /** 只读状态：历史开关值 + 绑定条数（均仅展示，不影响任何请求）。 */
    state(): { enabled: boolean; bindings: number };
    /** 读取 QQ 当前菜单与各 scope 指令面板；失败抛错，由面板层转成 ok:false。 */
    read(): Promise<CommandPanelReadOk>;
  };
  /**
   * 插件登录能力（magpie auth.methods，Phase 1）—— 宿主（src/plugin-login-host.ts
   * 的 createPluginLoginHost）注入；未注入（纯面板测试 / 老装配点没有插件）时
   * 相关方法如实返回「能力不可用」，不抛错。
   *
   * 与 botTargets/botIdentityRefresh 同款窄槽设计：面板包只依赖 core 的视图
   * 类型（LoginSessionView 等），插件的加载/登录编排留在宿主半。
   */
  pluginAuth?: {
    /** 该插件的 auth.methods 元数据（登录表单渲染）。 */
    pluginMethods(providerId: string): Promise<PluginMethodsResult>;
    /** 开始登录（api 型直接成功；oauth 型返回 url/要不要 code）。 */
    pluginLogin(
      providerId: string,
      methodIndex: number,
      inputs: Record<string, unknown>,
    ): Promise<PluginLoginResult>;
    /** 提交 code（method:"code" 流程）。 */
    pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult>;
    /** 取消会话。 */
    pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
    /**
     * 查询登录会话状态（2026-12-15）：oauth+auto 的 callback 在后台跑，面板
     * 拿到 polling 后靠它等到 success / failed —— 否则界面永远停在「进行中…」。
     */
    pluginLoginStatus(sessionId: string): Promise<PluginLoginResult>;
    /** 调 provider.models 列模型。可选账号参数（task-24）：传 secret/username 精确匹配，不传取第一条。 */
    pluginModels(providerId: string, account?: string): Promise<PluginModelsResult>;
    /** 调 auth.usage 取额度窗口与动作按钮（L2）。可选账号参数同上。 */
    pluginUsage(providerId: string, account?: string): Promise<PluginUsageResult>;
    /** 调 auth.action 执行额度卡上的动作（L3）。可选账号参数同上。 */
    pluginAction(
      providerId: string,
      actionId: string,
      account?: string,
    ): Promise<PluginActionResult>;
    /** 列该 provider 全部凭据账号 + 状态（task-24：死号不再隐身）。 */
    pluginAccounts(providerId: string): Promise<PluginAccountsResult>;
    /** 重读 plugin.providers 并重载插件（不重启 DSH）。 */
    pluginReload(): Promise<PluginReloadResult>;
    /**
     * 调 auth.checkin（2026-12-14）—— 插件渠道的签到状态/领取。
     *
     * `claim=false` 只读、`claim=true` 真领取；插件没有钩子时
     * `{ok:true, supported:false}`（能力缺失 ≠ 失败）。
     * 可选账号参数（task-24）：传 secret/username 精确匹配，不传取第一条。
     */
    pluginCheckin(
      providerId: string,
      claim: boolean,
      account?: string,
    ): Promise<PluginCheckinResult>;
  };
  /**
   * 渠道 → 插件绑定判定（2026-12-14，channel 试点派发点用）。
   *
   * 宿主注入：它同时知道 `plugin.providers` 里配了哪些 id、渠道行的显式绑定
   * （`plugin` 字段）以及插件是否真的加载成功 —— 这三样面板都拿不到，也不该拿。
   *
   * 返回 `undefined` = **未绑定**（走原生连接器路径，行为逐字不变）。
   * 未注入（纯面板测试 / 老装配点）时同样按未绑定处理。
   */
  pluginChannelOf?: (provider: string) => ChannelPluginBinding | undefined;
}
