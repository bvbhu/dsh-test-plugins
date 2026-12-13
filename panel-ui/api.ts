/**
 * RendererApi —— As One 管理面板(渲染进程)读取/写入网关数据的唯一接缝。
 *
 * 宿主无关:数据经 ./bridge 注入的 invoke 实现取回(Electron 走 preload IPC,DSH
 * 插件 client 走 POST /as-one/api/<method>)。组件不得绕过本接口直接 fetch。
 *
 * 契约:面板页面结构沿用既有面板设计(用户 m07680),本文件的 RendererApi
 * 方法全集与形状以 @as-one/panel/src/types 为准(冻结,勿改)。方法名即
 * method,直达主进程 dispatchPanel(panel, method, args) 的 switch。
 *
 * 跨层类型见 ./types(RendererApi 契约,type-only)。
 */

import { invokePanel } from "./bridge";

export * from "./types";
// 本文件内直接使用 RendererApi(export * 只形成再导出,不会把名字放进本模块
// 局部作用域,见 TS2304)。
import type { RendererApi } from "./types";
import type {
  ApiResult,
  BotBindingsRead,
  BotIdentityRefreshResult,
  BotSessionCreateArgs,
  BotSessionCreateResult,
  BotSettingsRead,
  BotSigninAccountsRead,
  BotSigninCandidateAccountsRead,
  BotTargetList,
  BotWorkspaceEntry,
  ChannelAccount,
  ChannelCheckin,
  ChannelModelPatch,
  ChannelModelSpec,
  ChannelRefreshStatus,
  CheckinAllResult,
  CheckinOverview,
  ChannelOverview,
  ChimeAssetRead,
  ClientPathsResult,
  CommandPanelStateRead,
  CommandPanelRead,
  DataDirInfo,
  DeploymentList,
  DiscoverChannelResult,
  GatewayStatus,
  LogicalModelGroup,
  LogicalModelsWriteInput,
  MetricsSnapshot,
  ModelProvider,
  ProviderPage,
  QoderAccountRow,
  QoderCampaignView,
  QoderCatalogRow,
  QoderCheckinView,
  QoderCreditsView,
  QoderErrorView,
  QoderStatus,
  QuotaRead,
  RequestLogContentMode,
  RequestLogStatus,
  RuntimeSnapshot,
  SensenovaAccountRow,
  SensenovaCatalogRow,
  SensenovaStatus,
  SessionCurrentRoute,
  SettingsRead,
  UsageGroup,
  UsageGranularity,
  UsageHistory,
  UsageRange,
  UsageSource,
} from "./types";

export type {
  ApiResult,
  BotBindingsRead,
  BotIdentityRefreshResult,
  BotSessionCreateArgs,
  BotSessionCreateResult,
  BotSettingsRead,
  BotSigninAccountsRead,
  BotSigninCandidateAccountsRead,
  BotTargetList,
  ChannelAccount,
  ChannelCheckin,
  ChannelModelSpec,
  ChannelRefreshStatus,
  CheckinAllResult,
  CheckinOverview,
  ChannelOverview,
  ChimeAssetRead,
  ClientPathsResult,
  CommandPanelStateRead,
  CommandPanelRead,
  DataDirInfo,
  DeploymentList,
  DiscoverChannelResult,
  GatewayStatus,
  LogicalModelGroup,
  LogicalModelsWriteInput,
  MetricsSnapshot,
  ModelProvider,
  ProviderPage,
  QoderAccountRow,
  QoderCampaignView,
  QoderCatalogRow,
  QoderCheckinView,
  QoderCreditsView,
  QoderErrorView,
  QoderStatus,
  QuotaRead,
  RequestLogContentMode,
  RequestLogStatus,
  RuntimeSnapshot,
  SensenovaAccountRow,
  SensenovaCatalogRow,
  SensenovaStatus,
  SessionCurrentRoute,
  SettingsRead,
  UsageGroup,
  UsageGranularity,
  UsageHistory,
  UsageRange,
  UsageSource,
} from "./types";

/* ── task-14/18 Bot 会话、文件库与迁移接口的渲染层契约镜像 ──
 * 保留局部类型以避开 panel/** 与 panel-ui/** 的并行开发冲突；共享 RendererApi
 * 同步声明后本扩展仍兼容，rendererApi 始终经 panel/ 数据层调用。 */

export type BotFileKind = "persona" | "audio" | "prompt";

export interface BotFileEntry {
  name: string;
  sizeBytes: number;
  mtimeMs: number;
}

export interface BotFileText {
  name: string;
  text: string;
}

/** task-18 后迁移执行入口已下沉到手动脚本；面板契约不再暴露复制方法。 */

/* ── 插件渠道(magpie plugin 协议)面板契约镜像 ────────────────────────────
 * 与上面的 Bot 契约同理：保留**局部**类型镜像，避免 panel/** 与 panel-ui/**
 * 的并行开发冲突；共享 RendererApi 同步声明后本扩展仍兼容。
 * 形状对齐 core 的 `core/plugin-protocol/login.ts`(NormalizedAuthMethod /
 * LoginSessionView / PluginMethodsResult / PluginLoginResult / PluginModelsResult)。 */

/** 插件登录表单的一个提问项（函数型 validate 已在前端侧不需要，剥离）。 */
export interface PluginAuthPrompt {
  type: "text" | "password" | "select";
  key: string;
  message: string;
  placeholder?: string;
  options?: string[];
}

/** 一个登录方式（magpie `auth.methods[]` 归一化后的形状）。 */
export interface PluginAuthMethod {
  index: number;
  type: "oauth" | "api";
  label: string;
  placeholder?: string;
  /** 该方式要问哪些项（空 = 直接登录，不用填表）。 */
  prompts: PluginAuthPrompt[];
}

/** 登录会话状态（与 core 的 LoginSessionState 同名同义）。 */
export type PluginLoginState =
  | "awaiting_input"
  | "awaiting_code"
  | "polling"
  | "success"
  | "failed";

/** 面板看到的登录会话视图。 */
export interface PluginLoginSession {
  sessionId: string;
  providerId: string;
  methodIndex: number;
  state: PluginLoginState;
  /** oauth+code 流程在等用户粘 code。 */
  needsCode: boolean;
  url?: string;
  instructions?: string;
  opened?: boolean;
  error?: string;
  /** 成功落库后的凭据用户名。 */
  username?: string;
}

export interface PluginMethodsResult {
  ok: boolean;
  providerId?: string;
  methods?: PluginAuthMethod[];
  error?: string;
}

export interface PluginLoginResult {
  ok: boolean;
  session?: PluginLoginSession;
  error?: string;
}

/**
 * 插件目录里一个模型的能力声明（2026-12-13）。
 *
 * 镜像 core 的 `PluginModelCapability`：magpie 的 `provider.models()` 返回
 * AI SDK 形状条目（`limit.context` / `limit.output` / `capabilities.input.image`），
 * 宿主收窄后带上来。**只有插件真的声明了的字段才存在**，缺省 = 没声明。
 */
export interface PluginModelCapability {
  context?: number | null;
  maxOutput?: number | null;
  vision?: boolean | null;
  name?: string | null;
}

export interface PluginModelsResult {
  ok: boolean;
  providerId?: string;
  models?: string[];
  /** 模型 id → 能力声明（2026-12-13）。 */
  capabilities?: Record<string, PluginModelCapability>;
  error?: string;
}

/**
 * 插件额度窗口（L2）。
 *
 * ⚠️ `used` 是**已用**百分比（0-100），不是剩余 —— magpie 契约如此
 * （host.js:4080-4131）。文案必须写「已用」。
 */
export interface PluginUsageWindow {
  name: string;
  used: number | null;
  amount?: number;
  limit?: number;
  unit?: string;
  resetsAt?: string | number;
  models?: readonly string[];
}

/** 额度卡上的按钮（由 usage 带出）。 */
export interface PluginUsageAction {
  id: string;
  label: string;
  confirm?: string;
}

export interface PluginUsageResult {
  ok: boolean;
  providerId?: string;
  windows?: PluginUsageWindow[];
  actions?: PluginUsageAction[];
  error?: string;
  signIn?: "expired" | "kept" | "renewed";
}

export interface PluginActionResult {
  ok: boolean;
  providerId?: string;
  message?: string;
  error?: string;
}

export interface PanelRendererApi extends RendererApi {
  /** 会话已创建但绑定失败时，只重试当前 route 的绑定（不重建会话）。 */
  bindBotSession(a: { sessionId: string; binding: unknown; route?: string }): Promise<ApiResult>;
  /** 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查已知 openid，忽略 TTL。 */
  refreshBotIdentities(): Promise<BotIdentityRefreshResult>;
  // ── 插件渠道（magpie auth.methods，2026-12-13 L1）────────────────────────
  /** 列该插件的登录方式（前端渲染「接入账号」表单）。 */
  pluginMethods(providerId: string): Promise<PluginMethodsResult>;
  /** 开始登录；返回会话视图（url / 要不要 code / 成功后的用户名）。 */
  pluginLogin(
    providerId: string,
    methodIndex: number,
    inputs: Record<string, unknown>,
  ): Promise<PluginLoginResult>;
  /** 提交 code（oauth+code 流程）。 */
  pluginLoginCallback(sessionId: string, code?: string): Promise<PluginLoginResult>;
  /** 取消登录会话（中止在途插件调用）。 */
  pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
  /** 调插件的 provider.models 列模型 id。 */
  pluginModels(providerId: string): Promise<PluginModelsResult>;
  /** 调插件的 auth.usage 取额度窗口与动作按钮（L2）。 */
  pluginUsage(providerId: string): Promise<PluginUsageResult>;
  /** 调插件的 auth.action 执行额度卡上的动作（L3）。 */
  pluginAction(providerId: string, actionId: string): Promise<PluginActionResult>;
}

// ── 数据桥实现(宿主注入) ────────────────────────────────────────────────

/**
 * 走宿主注入的 invoke 实现的 RendererApi。
 *
 * Electron 渲染进程在 main.tsx 里注入 preload IPC,DSH 插件 client 注入
 * `POST /as-one/api/<method>`;页面代码两者皆不感知。
 */
export function createPanelApi(): PanelRendererApi {
  const call = <T>(method: string, ...args: unknown[]): Promise<T> => invokePanel<T>(method, ...args);

  return {
    // 总览
    async getStatus() {
      return call<GatewayStatus>("getStatus");
    },
    async getRuntime() {
      return call<RuntimeSnapshot>("getRuntime");
    },
    async getSessionCurrentRoute(sessionId: string, model?: string) {
      return call<SessionCurrentRoute | null>(
        "getSessionCurrentRoute",
        sessionId,
        ...(model === undefined ? [] : [model]),
      );
    },
    // 重启网关:唯一入口是托盘菜单,面板不再提供(用户定案 m03639)
    // 用量
    async getUsageHistory(
      range: UsageRange,
      granularity: UsageGranularity,
      group: UsageGroup,
      source: UsageSource = "all",
    ) {
      return call<UsageHistory>("getUsageHistory", range, granularity, group, source);
    },
    // 逻辑模型
    async getLogicalModels() {
      return call<LogicalModelGroup[]>("getLogicalModels");
    },
    async writeLogicalModel(input: LogicalModelsWriteInput) {
      return call<ApiResult>("writeLogicalModel", input);
    },
    async removeLogicalModel(name: string) {
      return call<ApiResult>("removeLogicalModel", name);
    },
    // 模型总览(部署)
    async getDeployments() {
      return call<DeploymentList>("getDeployments");
    },
    async setDeploymentExposure(
      deploymentId: string,
      kind: "direct" | "group" | "all",
      exposed: boolean,
      concurrency?: number,
    ) {
      return call<ApiResult>("setDeploymentExposure", deploymentId, kind, exposed, concurrency);
    },
    async setDeploymentReasoning(
      deploymentId: string,
      efforts: string[] | null,
      allowsOff: boolean | null,
    ) {
      return call<ApiResult>("setDeploymentReasoning", deploymentId, efforts, allowsOff);
    },
    async fetchDeploymentReasoning(deploymentId: string) {
      return call<ApiResult>("fetchDeploymentReasoning", deploymentId);
    },
    // 供应商(其他供应商)
    async getModelProviders() {
      return call<ModelProvider[]>("getModelProviders");
    },
    async upsertModelProvider(
      id: string,
      baseUrl: string | null,
      protocol: string,
      envPrefix?: string | null,
      keys?: string[] | null,
    ) {
      return call<ApiResult>("upsertModelProvider", id, baseUrl, protocol, envPrefix, keys);
    },
    async removeModelProvider(id: string) {
      return call<ApiResult>("removeModelProvider", id);
    },
    async fetchModels(
      id: string,
      force?: boolean,
      decl?: { baseUrl?: string | null; protocol?: string | null } | null,
    ) {
      return call<ApiResult>("fetchModels", id, force, decl ?? null);
    },
    async setModelExposure(provider: string, model: string, exposed: boolean) {
      return call<ApiResult>("setModelExposure", provider, model, exposed);
    },
    async getMetrics(days?: number) {
      return call<MetricsSnapshot>("getMetrics", days);
    },
    async checkModel(provider: string, model: string) {
      return call<ApiResult>("checkModel", provider, model);
    },
    async getSensenovaAccounts() {
      return call<{ accounts: SensenovaAccountRow[]; count: number }>("getSensenovaAccounts");
    },
    async getQuota() {
      return call<QuotaRead>("getQuota");
    },
    async checkModels(id?: string) {
      return call<ApiResult>("checkModels", id);
    },
    // 渠道页(Trae / WorkBuddy)
    async getProviderPage(provider: string, fresh?: boolean) {
      return call<ProviderPage>("getProviderPage", provider, fresh);
    },
    async getChannelAccounts(provider: string) {
      return call<ChannelAccount[]>("getChannelAccounts", provider);
    },
    async checkinStatus(provider: string) {
      return call<ChannelCheckin>("checkinStatus", provider);
    },
    async checkinClaim(provider: string, confirm: boolean, index?: number) {
      return call<ApiResult>("checkinClaim", provider, confirm, index);
    },
    async checkinOverview() {
      return call<CheckinOverview>("checkinOverview");
    },
    async checkinAll(confirm: boolean) {
      return call<CheckinAllResult>("checkinAll", confirm);
    },
    async channelOverview() {
      return call<ChannelOverview>("channelOverview");
    },
    async refreshStatus(provider: string) {
      return call<ChannelRefreshStatus>("refreshStatus", provider);
    },
    async refreshRun(provider: string, confirm: boolean, index?: number) {
      return call<ApiResult>("refreshRun", provider, confirm, index);
    },
    async syncChannel(provider: string, force?: boolean) {
      return call<ApiResult>("syncChannel", provider, force);
    },
    /**
     * ⚠️ **只刷新额度(2026-11-07 拆分语义)**:打开渠道页与点「刷新」都走这条 ——
     * 不拉模型目录(只在展开渠道卡片时才拉)、不签到(只有点「全部签到」才签)。
     */
    async syncChannelQuota(provider: string, force?: boolean) {
      return call<ApiResult>("syncChannelQuota", provider, force);
    },
    /**
     * ⚠️ **只拉模型目录(2026-11-07 拆分语义)**:展开渠道卡片时才调,不刷额度、不签到。
     */
    async syncChannelCatalog(provider: string, force?: boolean) {
      return call<ApiResult>("syncChannelCatalog", provider, force);
    },
    /**
     * ⚠️ **批量只刷额度(2026-11-07 拆分语义)**:打开渠道页入口,对所有有额度能力的
     * 渠道各跑一次额度段;不拉模型目录、不签到。
     */
    async syncAllQuota(force?: boolean) {
      return call<ApiResult>("syncAllQuota", force);
    },
    async setChannelModels(provider: string, models: ChannelModelSpec[]) {
      return call<ApiResult>("setChannelModels", provider, models);
    },
    /** 调度排序诊断（只读）：看某个逻辑模型「为什么这样排」。 */
    async getSchedulerPlan(logicalName: string) {
      return call<{
        logical_model: string;
        at: number;
        members: Array<{
          provider: string;
          model: string;
          expires_at: number | null;
          expires_at_local: string | null;
          reason: string;
          priority: number;
          free: boolean;
        }>;
        accounts: Array<{
          position: number;
          provider: string;
          model: string;
          username: string;
          endpoint_id: string;
        }>;
        quota_keys: string[];
      }>("getSchedulerPlan", logicalName);
    },
    /**
     * 单行实时保存(用户 2026-10-31 定案:四页删掉「撤销/保存」,勾选与改格即落库)。
     *
     * ⚠️ 不要用 `setChannelModels` 代替它:那个是整批替换(清单外 = 删行),
     * 一次只发一行会把其余模型全删掉。取消勾选传 `exposed: false`。
     */
    async setChannelModel(provider: string, patch: ChannelModelPatch) {
      return call<ApiResult>("setChannelModel", provider, patch);
    },
    // 客户端路径
    async getClientPaths() {
      return call<ClientPathsResult>("getClientPaths");
    },
    async saveClientPath(channel: string, path: string) {
      return call<ApiResult>("saveClientPath", channel, path);
    },
    async detectClientPath(channel: string) {
      return call<ApiResult>("detectClientPath", channel);
    },
    // 自动发现 / 接入
    async discoverChannelAccounts(provider: string) {
      return call<DiscoverChannelResult>("discoverChannelAccounts", provider);
    },
    async adoptChannelAccount(
      provider: string,
      username: string,
      token: string,
      region?: string,
      /**
       * 发现阶段的身份字段(device_id/user_id/edition…)。
       *
       * ⚠️ 必须传(2026-11-09):不传的话后端只能写 `{source, region}` 三个键,
       * 凭据残缺会导致签到持续被上游回 9074。
       */
      extra?: Record<string, unknown>,
    ) {
      return call<ApiResult>("adoptChannelAccount", provider, username, token, region, extra);
    },
    // 设置
    async getSettings() {
      return call<SettingsRead>("getSettings");
    },
    async saveSettings(payload: Record<string, unknown>) {
      return call<ApiResult>("saveSettings", payload);
    },
    async getBotSettings() {
      return call<BotSettingsRead>("getBotSettings");
    },
    async saveBotSettings(payload: Record<string, unknown>) {
      return call<ApiResult>("saveBotSettings", payload);
    },
    // Bot 绑定表（~/.as-one/bot-bindings.json 唯一真源，面板只做编辑）
    async getBotBindings() {
      return call<BotBindingsRead>("getBotBindings");
    },
    async saveBotBindings(bindings: unknown[]) {
      return call<ApiResult>("saveBotBindings", bindings);
    },
    /** 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查已知 openid，忽略 TTL；
     *  10 QPS 串行限速，目标多时会慢，前端不加超时放弃。 */
    async refreshBotIdentities() {
      return call<BotIdentityRefreshResult>("refreshBotIdentities");
    },
    async searchBotSessions(query: string, limit?: number) {
      return call<Array<{ id: string; title: string; workspace: string }>>("searchBotSessions", query, limit);
    },
    async listBotTargets() {
      return call<BotTargetList>("listBotTargets");
    },
    // Bot 会话创建 + 当前 route 原子绑定 / 文件库（task-14 契约）
    async createAndBindBotSession(a: BotSessionCreateArgs & { binding: unknown; route?: string }) {
      return call<BotSessionCreateResult>("createAndBindBotSession", a);
    },
    async bindBotSession(a: { sessionId: string; binding: unknown; route?: string }) {
      return call<ApiResult>("bindBotSession", a);
    },
    async listBotWorkspaces() {
      return call<BotWorkspaceEntry[]>("listBotWorkspaces");
    },
    async listBotFiles(kind: BotFileKind) {
      return call<BotFileEntry[]>("listBotFiles", kind);
    },
    async importBotFile(kind: BotFileKind, name: string, contentBase64: string) {
      return call<ApiResult>("importBotFile", kind, name, contentBase64);
    },
    async renameBotFile(kind: BotFileKind, oldName: string, newName: string) {
      return call<ApiResult>("renameBotFile", kind, oldName, newName);
    },
    async deleteBotFile(kind: BotFileKind, name: string) {
      return call<ApiResult>("deleteBotFile", kind, name);
    },
    async readBotFileText(name: string, kind?: BotFileKind) {
      return call<BotFileText | null>("readBotFileText", name, kind);
    },
    /** 自动签到名单（batch5 §C2）：ltuids 真源 + 最近一次结果里的昵称/游戏 UID。 */
    async getBotSigninAccounts() {
      return call<BotSigninAccountsRead>("getBotSigninAccounts");
    },
    /** 候选签到账号全量列表（task-37）：带 enabled 标记，供搜索选择器使用。 */
    async getBotSigninCandidateAccounts() {
      return call<BotSigninCandidateAccountsRead>("getBotSigninCandidateAccounts");
    },
    /** 自动签到名单保存（用户 2026-12-02 定案：写数据文件，sign-all.mjs 直接读）。 */
    async saveSigninLtuids(ltuids: string[]) {
      return call<ApiResult>("saveSigninLtuids", ltuids);
    },
    /**
     * 删除签到账号（用户 m17546 定案 / task-57）：写 yunzai 库并移出名单，
     * 不可逆；前端二次确认后调用，库异常如实返回 ok:false。
     */
    async deleteSigninAccount(ltuid: string) {
      return call<ApiResult>("deleteSigninAccount", ltuid);
    },
    /**
     * 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
     * dsh-app:// 协议下根相对路径不转发 webServer 路由，改走 API 取字节，
     * 前端 new Blob 播放。builtin 纯文件名 / external 路径；8 MiB 上限。
     */
    async readChimeAsset(arg: { kind: "builtin" | "external"; value: string }) {
      return call<ChimeAssetRead>("readChimeAsset", arg);
    },
    /**
     * QQ 菜单 / 指令面板只读状态（用户 m21111 定案）：历史开关值与绑定条数，
     * 仅展示。不发任何请求（as-one 已移除写菜单/面板能力）。
     */
    async commandPanelState() {
      return call<CommandPanelStateRead>("commandPanelState");
    },
    /**
     * **读取** QQ 当前自定义菜单与各 scope 指令面板（用户 m21111 / m21115 定案）。
     * 只读：后端只发 GET /v2/menu 与 GET /v2/panels?scope=，绝不写；失败只落进
     * 错误（ok:false + error），前端如实显示。
     * 方法名沿用历史的 `syncCommandPanel`（改名会牵动面板方法集合，属 Ask first）。
     */
    async syncCommandPanel() {
      return call<CommandPanelRead>("syncCommandPanel");
    },
    // 请求日志
    async getRequestLog() {
      return call<RequestLogStatus>("getRequestLog");
    },
    async setRequestLog(patch: { enabled?: boolean; content_mode?: RequestLogContentMode }) {
      return call<ApiResult>("setRequestLog", patch);
    },
    // SenseNova
    async getSensenovaStatus() {
      return call<SensenovaStatus>("getSensenovaStatus");
    },
    async getSensenovaModels() {
      return call<SensenovaCatalogRow[]>("getSensenovaModels");
    },
    async setSensenovaExposure(provider: string, model: string, exposed: boolean) {
      return call<ApiResult>("setSensenovaExposure", provider, model, exposed);
    },
    async sensenovaRefresh(force?: boolean, parts?: { catalog?: boolean; quota?: boolean }) {
      return call<ApiResult>("sensenovaRefresh", force, parts);
    },
    // SenseNova 登录与账号管理(镜像 /sensenova/login 等路由)
    async sensenovaLogin(account: string, username: string | null, password: string, fetchKey?: boolean) {
      return call<ApiResult>("sensenovaLogin", account, username, password, fetchKey);
    },
    async sensenovaSavePassword(account: string, username: string, password: string) {
      return call<ApiResult>("sensenovaSavePassword", account, username, password);
    },
    async sensenovaRefetchKey(account: string) {
      return call<ApiResult>("sensenovaRefetchKey", account);
    },
    async sensenovaAddAccount(username: string, password?: string, apiKey?: string) {
      return call<ApiResult>("sensenovaAddAccount", username, password, apiKey);
    },
    async sensenovaRemoveAccount(account: string) {
      return call<ApiResult>("sensenovaRemoveAccount", account);
    },
    // Qoder(cosy 协议;qoder 国内 / qoder-global 国际)。region 用字符串透传,
    // 主进程按区域分派;未知区域由面板域自己拒绝并给文案。
    async getQoderAccounts() {
      return call<{ accounts: QoderAccountRow[]; count: number }>("getQoderAccounts");
    },
    async getQoderStatus() {
      return call<QoderStatus>("getQoderStatus");
    },
    async getQoderModels(region?: string) {
      return call<QoderCatalogRow[]>("getQoderModels", region);
    },
    async qoderRefreshCatalog(region?: string) {
      return call<ApiResult>("qoderRefreshCatalog", region);
    },
    async qoderSetModelEnabled(region: string, key: string, enabled: boolean) {
      return call<ApiResult>("qoderSetModelEnabled", region, key, enabled);
    },
    async qoderCredits(region: string, account?: string) {
      return call<QoderCreditsView[]>("qoderCredits", region, account);
    },
    async qoderCheckin(region: string, account?: string) {
      return call<QoderCheckinView[]>("qoderCheckin", region, account);
    },
    async qoderCampaigns(region: string, account?: string) {
      return call<{ campaigns: QoderCampaignView[]; error: string | null }>(
        "qoderCampaigns",
        region,
        account,
      );
    },
    async qoderAddAccount(region: string, name: string, pat: string) {
      return call<ApiResult>("qoderAddAccount", region, name, pat);
    },
    async qoderRemoveAccount(region: string, name: string) {
      return call<ApiResult>("qoderRemoveAccount", region, name);
    },
    async qoderSetAccountEnabled(region: string, name: string, enabled: boolean) {
      return call<ApiResult>("qoderSetAccountEnabled", region, name, enabled);
    },
    async qoderProbeChat(region: string, name?: string) {
      return call<ApiResult>("qoderProbeChat", region, name);
    },
    async qoderRecentErrors() {
      return call<{ errors: QoderErrorView[] }>("qoderRecentErrors");
    },
    // 数据目录
    async getDataDir() {
      return call<DataDirInfo>("getDataDir");
    },
    // ── 插件渠道（magpie auth.methods，2026-12-13 L1）──────────────────────
    // 方法名即后端 dispatchPanel 的 case 名（panel/panel.ts:1336-1349）。
    async pluginMethods(providerId: string) {
      return call<PluginMethodsResult>("pluginMethods", providerId);
    },
    async pluginLogin(providerId: string, methodIndex: number, inputs: Record<string, unknown>) {
      return call<PluginLoginResult>("pluginLogin", providerId, methodIndex, inputs);
    },
    async pluginLoginCallback(sessionId: string, code?: string) {
      return call<PluginLoginResult>(
        "pluginLoginCallback",
        sessionId,
        ...(code === undefined ? [] : [code]),
      );
    },
    async pluginLoginCancel(sessionId: string) {
      return call<PluginLoginResult>("pluginLoginCancel", sessionId);
    },
    async pluginModels(providerId: string) {
      return call<PluginModelsResult>("pluginModels", providerId);
    },
    // ── 插件额度与动作（L2/L3）────────────────────────────────────────────
    async pluginUsage(providerId: string) {
      return call<PluginUsageResult>("pluginUsage", providerId);
    },
    async pluginAction(providerId: string, actionId: string) {
      return call<PluginActionResult>("pluginAction", providerId, actionId);
    },
  };
}

/** 当前生效的面板数据源(宿主注入的 invoke 实现)。组件无需改动。 */
export const rendererApi: PanelRendererApi = createPanelApi();
