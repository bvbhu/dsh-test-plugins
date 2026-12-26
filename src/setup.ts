/**
 * setupAsOne —— 纯函数装配(不依赖 ctx / DSH 服务,直接拿 dirs 参数)。
 *
 * 把「配置加载 + 凭据库 + DB 打开 + Scheduler/Router 构造 + resolveUpstream
 * 注入 + 模型列表」提炼成组装,但**不建 http.Server、不开面板** —— 输出由
 * src/index.ts 的 ctx.webServer 路由消费。这样宿主半可被 vitest 冒烟测
 * (不碰真实 DSH)。
 *
 * 历史:本文件曾与 electron `assembly.ts` 做镜像 parity(装配顺序与注入对齐)。
 * ⚠️ **electron 版已彻底废弃**,本文件是装配逻辑的**唯一实现**,不存在需对齐
 * 的第二份接线,原先的 parity 同步纪律作废。装配顺序仍要保持内部自洽
 * (会话粘性、重试策略、连接超时、思考强度能力表、逻辑模型输出上限、
 * sensenova 账号池、请求日志/统计),改动只需关注本包。
 */

import { mkdirSync } from "node:fs";
import { dirname, join } from "node:path";
import type { BotTargetsResult } from "./bot-channel-service.js";

import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
// 生产打开点改走「共享句柄 + 引用计数」(用户 2026-12-06 定案,方案 B):
// 行重载时 dispose 只是 release 一次引用,不会把还有在飞请求在用的库关掉。
import { acquireDatabase } from "@as-one/core/src/db/shared.js";
import { ProviderRegistry, type RegistrySnapshot } from "@as-one/core/src/config/providers.js";
import { defaultConcurrencyOf } from "@as-one/core/src/config/concurrency-defaults.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { DbCredentialBackend } from "@as-one/core/src/db/credential-backend.js";
import { createMagpieClientOf } from "./plugin-magpie-client.js";
import { snapshotFromDb } from "@as-one/core/src/db/registry-projection.js";
import { Scheduler, splitModelId } from "@as-one/core/src/scheduler/engine.js";
import { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
// 每供应商重试/冷却策略表的读取器(setting 表 → 解析后的策略;只读不写)。
import { providerRetryPolicies } from "@as-one/core/src/scheduler/retry-policy.js";
import { Router } from "@as-one/core/src/router/router.js";
import { HealthRegistry } from "@as-one/core/src/router/health.js";
import {
  AccountThrottle,
  accountThrottleKey,
} from "@as-one/core/src/router/account-throttle.js";
import { createWorkbuddySelfCheck } from "@as-one/core/src/connectors/workbuddy-selfcheck.js";
import { EnvKeyProvider } from "@as-one/core/src/gateway/auth.js";
import type {
  KeyProvider,
  ModelEntry,
  RequestDoneInfo,
  Upstream,
} from "@as-one/core/src/gateway/types.js";
import { registerConnector } from "@as-one/core/src/connectors/index.js";
import { SensenovaAdapter } from "@as-one/core/src/connectors/sensenova.js";
import type { SensenovaAccount } from "@as-one/core/src/connectors/sensenova.js";
import {
  createContentModeResolver,
  createRequestLogJanitor,
  logRequestAttemptFailure,
  logRequests,
  setRequestLogJanitor,
  type ContentMode,
  type RequestLogRow,
} from "@as-one/core/src/request-log/index.js";
import { RequestLogWriter } from "@as-one/core/src/request-log/writer.js";
// 运行期额度快照(与 electron 同一份投影):due-first 的「到期早的先上」靠它,
// 见 AppSchedulerRepo 的 quotaSnapshot 契约说明。
// 运行期额度快照：**唯一数据源**是 core/datahub 的 quotaHub（2026-11-18 重构）。
// 面板探针写它、调度器读它，不再经 panel 包的模块级投影函数（依赖方向不再倒挂）。
import { quotaHub } from "@as-one/core/src/datahub/index.js";
import { AppSchedulerRepo } from "./repo.js";
import { buildResolveUpstream } from "./upstream.js";
import { rerouteSettingsFrom } from "./reroute.js";
import { listModelEntries, providersWithCredentials, resolveModelEntry } from "./models.js";
// magpie / OpenCode 插件宿主（用户 m02230 定案「都做」）：读 setting 表 → 动态
// import 插件 → 解析 hooks，给网关注入同步 getter；无配置时不加载任何插件。
import { createPluginHost, PLUGIN_PROVIDERS_KEY, type PluginCredentialRow } from "./plugin-host.js";
import {
  bindingForProviderId,
  configuredPluginIdsOf,
} from "@as-one/core/src/plugin-protocol/channel-binding.js";
import { createPluginLoginHost } from "./plugin-login-host.js";
import type {
  PluginLoginResult,
  PluginMethodsResult,
  PluginModelsResult,
  PluginReloadResult,
} from "@as-one/core/src/plugin-protocol/login.js";
// trae 凭据的一次性自动续期(2026-12-06 用户定案)—— 实现在共享逻辑层,
// 装配层只负责「接到网关钩子 + 成功后解冻账号」。这里能直接调,是因为续期
// 只需要 vault(装配层已持有),不像 sensenova 自愈要建 key + 换池。
import { renewTraeAccount } from "@as-one/panel/src/trae-renew.js";
import { renewMinimaxAccount } from "@as-one/panel/src/minimax-renew.js";
import { minimaxAccountOf } from "@as-one/core/src/connectors/minimax-signin.js";
// 插件额度/动作的结果类型（L2/L3）—— 与 panel 的 pluginAuth 窄槽同形。
import type {
  PluginActionResult,
  PluginUsageResult,
} from "@as-one/panel/src/plugin-auth.js";
import type { PluginCheckinResult } from "@as-one/core/src/plugin-protocol/login.js";
// 账号清单的视图类型（task-24）：面板定义、宿主引用 —— 与 PluginUsageResult 同款方向。
import type { PluginAccountsResult } from "@as-one/panel/src/plugin-auth.js";
import type { ChannelPluginBinding } from "@as-one/core/src/plugin-protocol/channel-binding.js";

/** sensenova key 自愈结果(与 `@as-one/panel` 的 `PanelBundle["snRepairKey"]` 同形)。 */
export interface SensenovaKeyRepairResult {
  ok: boolean;
  message: string;
  created: boolean;
  dropped: string[];
}

export interface SetupAsOneOptions {
  /** SQLite 文件路径(或 ":memory:")—— 唯一真源,没有旁路配置文件。 */
  dbPath: string;
  /** 数据目录(默认 dbPath 所在目录);面板「数据目录」与日志都在它下面。 */
  dataDir?: string;
  /** 请求明细日志目录(默认 `<dbPath 所在目录>/logs`)。 */
  logDir?: string;
  /** 环境变量来源(默认 process.env),供 EnvKeyProvider 探测 ONE_API_KEY。 */
  env?: Record<string, string | undefined>;
  /**
   * 覆盖运行期额度快照来源（**只给测试用**）。
   *
   * 缺省 = 面板的 `chQuotaTableForScheduler()`（模块级 `chQuotaCache` 的投影，
   * 生产环境唯一正确来源）。测试里注入假表，才能验证「账号层按到期排序」这类
   * 逻辑 —— 否则永远读空表、所有账号都是「到期未知」。
   */
  quotaSnapshot?: () => Record<string, unknown> | null;
}

export interface AsOneRuntime {
  /** 数据目录:库、日志、一切可持久化的东西都在这里。 */
  dataDir: string;
  dbPath: string;
  logDir: string;
  db: AsOneDatabase;
  registry: ProviderRegistry;
  vault: CredentialVault;
  repo: AppSchedulerRepo;
  scheduler: Scheduler;
  router: Router;
  ledger: Router["ledger"];
  health: Router["health"];
  keyProvider: KeyProvider;
  /**
   * 账户启用/停用覆盖:
   * - 内存这份是**读缓存**(调度与面板的读数路径全是同步的),读前按
   *   `PRAGMA data_version` 判断要不要重读 —— 别的实例改过就能立刻看到;
   * - 唯一真源是 `setting` 表的**逐键行** `account.enabled.<引用>`(不再是整份 JSON)。
   *
   * 只写「被显式拨过的」账号:没有行 = 跟随 registry 的默认值。
   */
  accountOverlay: Map<string, boolean>;
  /** 账号启停的唯一写口(更新缓存 + 落库)。 */
  setAccountEnabled(ref: string, enabled: boolean): void;
  /**
   * 渠道是否启用(用户 m11109 + 2026-12-06 定案):**只认 DSH 子组件的 live 值**。
   *
   * 开关就是子组件本身 —— 子组件行 apply 过且其 `enabled` 为真 = 渠道开;
   * 行被关/卸载 = 该渠道关闭。**不再**有 `setting` 表 `channel.enabled.<provider>`
   * 这份镜像(旧的第二真源会让已关闭的渠道因为镜像里还是 `1` 而「复活」,
   * 例如渠道关了渠道页还在)。
   *
   * 2026-12-07 修正:「受开关管辖」不再硬编码六个渠道 —— 只有**真正装过渠道行**
   * 的 provider 才进 governed 集合(持久化在 setting 表 `channel.governed`,
   * apply 时写入、卸载时保留),从未装过行的 provider(codearts / minimax /
   * sensenova / trae / workbuddy 在只装了别的渠道行的 profile 里)恒启用。
   * 此前硬编码白名单正是「As One 没有这个模型:codearts/…」故障的根因。
   */
  isChannelEnabled(provider: string): boolean;
  /** live 源登记口:渠道行 apply 时注册 getter(行 → core 单向,R1 合规)。 */
  setChannelLive(provider: string, live: unknown): void;
  /**
   * 手动清空该渠道的模型目录(2026-12-07 用户定案「按组件状态屏蔽」的**手动**入口):
   * 删 `real_model` 该 provider 的行,**保留** provider 行与凭据。
   *
   * ⚠️ 2026-12-07 修正定案:渠道关闭的**主路径**是 maskedSnapshot 按 live 状态屏蔽
   * (不删库、重开即恢复),行卸载 disposer **不再**调用本方法 —— 本方法只在
   * 面板/运维明确要「真删」时用。开关是**判定**语义(每次现读 live 值),删库是
   * **一次性动作**,分开两个方法让调用方分清「问一句」还是「做一件事」。
   *
   * 边界(与实现处注释一致):
   * - 删库后渠道重开,目录就是空的,需手动「刷新模型列表」重拉(与屏蔽不同);
   * - 多实例共享同一份库时,任一边删都会清空目录(屏蔽则各按自己的 live 状态
   *   判定,互不影响 —— 这是选屏蔽不选删库的原因);
   * - 路由侧由 repo 的渠道门禁兜底(`#rowsFor` 缺 real_model / 渠道关即空),
   *   删库后不可能取到号。
   */
  purgeChannelCatalog(provider: string): number;
  /** `setting` 表只读口(面板设置页 / 重路由共用;每次现读)。 */
  getSetting(key: string): string | null;
  resolveUpstream: (model: string) => Upstream | undefined;
  listModels: () => ModelEntry[] | Promise<ModelEntry[]>;
  /**
   * 运行期单模型解析(**不过滤 hidden / 不要求凭据在场**)。
   * GUI 选择器用 `listModels`;运行期(`resolveModel`/压缩直连隐藏成员)用这个。
   */
  resolveModelEntry: (id: string) => ModelEntry | undefined;
  /**
   * 请求完成 → 明细日志 + stats_daily 聚合(与 electron `logRequestDone` 同口径)。
   *
   * ⚠️ 面板的「用量统计」只读 `stats_daily`;不调这里,统计页永远是空的。
   */
  onRequestDone(info: RequestDoneInfo): void;
  /** gateway-upstream 仅在决定继续换档/重试时调用；当前 errors 档追加安全 attempt 行。 */
  onRequestAttemptFailure?(info: {
    model: string; stream: boolean; status: number; error?: unknown; error_kind?: string | null; error_status?: number; request_id?: string | null;
    latency_ms: number; real_model_id?: string | null; username?: string | null; session_id?: string | null;
    prompt_cache_key?: string | null; ttft_ms?: number | null; origin?: "bill" | "direct" | null; purpose?: string | null;
    agent?: string | null; conversation?: string | null; purpose_source?: "header" | "heuristic" | null;
  }): void;
  /** 密钥在场表:repo 的 hasSecret 需同步读,装配时一次性探测(不碰明文)。 */
  secretPresence: Map<string, boolean>;
  /** 把库里的最新状态重新投影进注册表(面板写库之后调用,索引即时对齐)。 */
  syncRegistry(): void;
  /**
   * 宿主事件 `llm/models-updated` 的发射口（用户 m08547 指向的 issue #3 原因 C）。
   *
   * 由核心行 apply 注入（宿主 ctx.emit），再经 createPanelHost 接到 PanelContext；
   * 面板勾选模型写库后发一次事件，让 DSH 客户端的模型选择器缓存及时重拉。
   * 不想引入从 panel-host 到 llm-adapter 的跨行 import：provider 名用 AS_ONE_PROVIDER
   * 的字面量同值 `"as-one"`（见 src/llm-adapter.ts:62 的注册名）。
   */
  notifyModelsUpdated?: (provider: string) => void;
  /**
   * Bot 通道服务的**进程级窄投影**（用户 m08493 定案：面板要 SL 好友/群列表）。
   *
   * bot-channel 行 provide `asOneBotChannel`（含 listBotTargets），核心行从宿主
   * ctx 取到后挂到 runtime 上 —— 与 notifyModelsUpdated 同款搭桥手法，避免
   * panel-host 直接 import 宿主 ctx。未挂载（bot-channel 行没加载/通道未就绪）
   * 时 undefined，panel 的 listBotTargets 返回 connected=false。
   */
  botChannel?: { listBotTargets(): Promise<BotTargetsResult> };
  /**
   * bot_identity 刷新的**进程级窄投影**（用户 2026-12-02 23:24 定案：面板
   * 「刷新昵称」强制回查已知 openid）。bot-channel 行构造好 IdentityStore 后
   * 挂到 runtime 上（同 botChannel 搭桥手法）；通道行没加载时 undefined，
   * 面板 refreshBotIdentities 返回 { ok:false, refreshed:0, failed:0 }。
   */
  botIdentity?: {
    refresh(knownOpenids?: ReadonlyArray<{ kind: "private" | "group"; openid: string }>): Promise<{ ok: boolean; refreshed: number; failed: number }>;
  };
  /**
   * 插件登录能力（magpie `auth.methods`，2026-12-13）—— panel-host 把它转发到
   * `ctx.pluginAuth` 窄槽；插件没配时这些方法仍存在、只是报「该插件未加载」。
   */
  pluginAuth?: {
    pluginMethods(providerId: string): Promise<PluginMethodsResult>;
    pluginLogin(providerId: string, methodIndex: number, inputs: Record<string, unknown>): Promise<PluginLoginResult>;
    pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult>;
    pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
    /** 查询会话状态（2026-12-15）：面板轮询 polling 会话直到 success/failed。 */
    pluginLoginStatus(sessionId: string): Promise<PluginLoginResult>;
    /** 可选账号参数（task-24）：传 secret/username 精确匹配，不传取第一条。 */
    pluginModels(providerId: string, account?: string): Promise<PluginModelsResult>;
    /** 额度窗口（`auth.usage`，L2）—— 面板链路，不进推理桥。可选账号参数同上。 */
    pluginUsage(providerId: string, account?: string): Promise<PluginUsageResult>;
    /** 动作按钮（`auth.action`，L3）。可选账号参数同上。 */
    pluginAction(providerId: string, actionId: string, account?: string): Promise<PluginActionResult>;
    /** 账号清单（task-24）：列该 provider 全部凭据行 + 状态，死号不再隐身。 */
    pluginAccounts(providerId: string): Promise<PluginAccountsResult>;
    /** 重读 `plugin.providers` 并重载插件（不重启 DSH，2026-12-13）。 */
    pluginReload(): Promise<PluginReloadResult>;
    /** 签到（`auth.checkin`，2026-12-14）—— 插件渠道无协议级签到，只能走钩子。可选账号参数同上。 */
    pluginCheckin(providerId: string, claim: boolean, account?: string): Promise<PluginCheckinResult>;
  };
  /**
   * 渠道 → 插件绑定判定（2026-12-14，channel 试点派发点）。
   *
   * panel-host 转发到 `ctx.pluginChannelOf`；未挂载/未绑定时 undefined →
   * 面板的额度/目录/签到三处派发点走原生路径（行为逐字不变）。
   */
  pluginChannelOf?: (provider: string) => ChannelPluginBinding | undefined;
  startedAtMs: number;
  /**
   * sensenova key 自愈的**注册口** —— 面板构造完之后由 `panel-host.ts` 挂上来。
   *
   * 为什么要有这个口:自愈要跑登录 + 建 key(依赖 `PanelContext.vault` 与
   * `snCred` 闭包),只能活在 `createPanel` 里;而网关注入点
   * (`onSensenovaKeyInvalid`)在 `setupAsOne` 里 —— 两个作用域不互通。插件宿主
   * 先 `setupAsOne` 再 `createPanelHost`,于是用一个可变槽搭桥(与 electron
   * `assembly.ts` 的模块级 `sensenovaKeyRepair` 同一手法)。
   *
   * 未注册时网关侧静默跳过自愈:当轮请求照常按 auth 失败处理(落冷却/换档)。
   */
  setSensenovaKeyRepair(
    fn: ((username: string, reason: string) => Promise<SensenovaKeyRepairResult>) | null,
  ): void;
  /**
   * 「额度快照就绪门」的挂载口 —— 由插件入口在造好 WarmupGate 后注入。
   *
   * ## 为什么需要它（2026-11-18 用户定案「同步到所有使用面，保证数据唯一」）
   *
   * due-first 的排序键是**配额到期时间**，而它只存在于进程内的
   * `chQuotaTableForScheduler()`（模块级缓存）。进程刚启动时那是空表，
   * 此时 `chain()` 的排序键全并列 → 退化成 members 配置序。
   *
   * 原先只有两个入口会等刷新：`adapter.stream/complete` 和 `/v1/*` 路由。
   * 其余读取点（面板诊断、压缩组件选模型、网关直调）拿到的是**同一份数据**，
   * 但如果**没人触发过刷新**，它们看到的就一直是空表 —— 数据源唯一、时序不对。
   *
   * 所以把门挂到运行时的统一出口上：任何要读调度结果的异步入口，
   * 先 `await awaitQuota()`。它内部就是那个共享的 WarmupGate（幂等 + 脏了才刷），
   * 因此不会因为多挂几处就多打上游。
   *
   * 未挂载时（纯测试 / 没注入装配口）它是 undefined，调用方用 `?.()` 即可。
   */
  awaitQuota?: () => Promise<void>;
  /** 挂载「额度就绪门」（幂等；传 null 摘掉）。 */
  attachQuotaGate(gate: { wait(): Promise<unknown> } | null): void;
  dispose(): void;
}

/**
 * sensenova 连接器账号池的**进程级单例**(`sensenova.py` 的 AccountPool)。
 *
 * ⚠️ 池是运行态(冷却/健康/滚动记账)不可序列化,必须进程内唯一 —— 所以放模块级。
 * 注册表按 vendorId 覆盖:这个带账号池的实例替掉 defaultConnectors 里的无参实例。
 */
/**
 * 窗口重置点查询的可变槽(由面板 host 在 `createPanel` 时回填)。
 *
 * 放模块级是因为连接器在这里就构造完了,而面板 host 要到首个请求才惰性创建
 * (`core-row.ts`)。每次调用现读,不捕获当时的 null。
 *
 * 带 `model`(2026-12-16):Flash-Lite 系列该等**专属池**的重置点,不是通用池的。
 */
let snPoolResetHint: (username: string, model: string) => number | null = () => null;

/**
 * 「该账号还有没有额度」查询的可变槽(面板 host 回填)。
 *
 * `true`=有余量 / `false`=明确没余量(选号跳过)/ `null`=未知(fail-open 放行)。
 *
 * 带 `model`(2026-12-16,用户定案「Flash Lite 不受通用积分额度影响」):
 * sensenova 有两个积分池 —— 通用池(`default`,所有 Free 模型共用)与
 * Flash-Lite 专属池(`dedicated`)。哪个池说了算取决于**本次请求的模型**,
 * 所以模型必须传进来;只按通用池判会把专属池满额的 Flash-Lite 调用拦掉。
 */
let snPoolAvailable: (username: string, model: string) => boolean | null = () => null;

/** 面板 host 建好后回填(见 `panel/sensenova.ts` 的 `poolAvailableOf`)。 */
export function setSnPoolAvailable(fn: (username: string, model: string) => boolean | null): void {
  snPoolAvailable = fn;
}

/** 面板 host 建好后回填(见 `panel/sensenova.ts` 的 `poolResetHintOf`)。 */
export function setSnPoolResetHint(fn: (username: string, model: string) => number | null): void {
  snPoolResetHint = fn;
}

const sensenovaPoolConnector = new SensenovaAdapter();
// 🔌 注入窗口重置点查询(2026-12-12):连接器捕获 `token plan entitlement exhausted`
// 后要把该号标成「额度耗尽」并跳过,而「何时恢复」只有面板的额度快照知道
// (`w5_reset_at` / `w7_reset_at`)。连接器是纯逻辑层,不依赖面板 —— 所以从这里
// 惰性间接注入:面板 host 在首次请求时由 `core-row.ts` 建好并写进 `snPoolResetHint`。
sensenovaPoolConnector.setQuotaResetHint((username, model) => snPoolResetHint(username, model));
// 🚫 账户**还有没有额度**的查询(2026-12-12):选号阶段就跳过快照说没额度的号,
// 不必等吃一次 429 才学会 —— 实测 `buhhuv` 5h 余 0、两个健康号闲置,请求仍被
// 送过去。未知(fail-open)按「有」处理:探针失败不该让整池缩水。
// ⚠️ 必须把 `model` 一起转进去(2026-12-16):Flash-Lite 系列花的是专属积分池,
// 通用池见底不该拦它。
sensenovaPoolConnector.setQuotaAvailable((username, model) => snPoolAvailable(username, model));
registerConnector(sensenovaPoolConnector);

/**
 * 用库里 sensenova 凭据(有 secret=api key 的行)重灌连接器账号池。
 *
 * ⚠️ `setAccounts` 是**整池替换**:同名账号保留运行态(冷却/健康/滚动计数是
 * 运行事实,不能因凭据刷新归零),已删除的账号从池里摘掉。
 */
export async function syncSensenovaPool(vault: CredentialVault): Promise<void> {
  try {
    // 用户 2026-12-03 定案：任一读取失败就**不刷新整池**（setAccounts 是整池替换，
    // 读失败静默变空会把所有 sensenova 账号从池里抹掉，用户完全不可见）。
    const creds = await vault.list("sensenova");
    const accounts: SensenovaAccount[] = [];
    for (const c of creds) {
      const full = await vault.get("sensenova", c.username);
      const key = full?.secret?.trim();
      if (!key) continue; // 只登录没 key 的行不进池(拿不到 key 就没法打上游)
      accounts.push({ username: c.username, api_key: key, enabled: true });
    }
    sensenovaPoolConnector.setAccounts(accounts);
  } catch (err) {
    console.warn("[as-one] sensenova 账号池同步读取失败，保留旧池不刷新:", err);
  }
}

// ── 设置读取小工具(与 electron 同口径的缺省值) ──────────────────────────

/**
 * 账号启停覆盖的持久化键(2026-11-14 起):**一个账号一个键** ——
 * `account.enabled.<provider>/<username>` = `"1"` / `"0"`。
 *
 * 以前是整份 JSON `account.enabled`(`{引用: 布尔}`)。那样写有个跨实例的
 * 数据竞争:每个实例启动时读一次快照,之后**每次都把整份快照写回**,于是
 * A 实例停用账号 X 的改动会被 B 实例的下一次拨动整块覆盖掉(丢更新),B 也
 * 永远看不到 A 的改动(陈旧读,安全向 —— 停用的凭据还在库里照用)。
 * 改成逐键之后,写只碰自己那一个键,UPSERT 语义天然是「按账号合并」。
 *
 * 只存**被显式拨过的**账号:没有键 = 跟随 registry 的默认值。
 */
const ACCOUNT_OVERLAY_PREFIX = "account.enabled.";

/** 旧版整份 JSON 的键:只在迁移期出现,吸收完即删(不留两个真源)。 */
const ACCOUNT_OVERLAY_LEGACY_KEY = "account.enabled";

function overlayKeyOf(ref: string): string {
  return ACCOUNT_OVERLAY_PREFIX + ref;
}

/**
 * 把旧版整份 JSON **吸收**成逐键行,然后删掉旧键。
 *
 * 为什么要「每次失效都吸」而不是只启动时吸一次:同一个库上可能还跑着旧版
 * 实例(比如还没升级的 qqbot / web profile),它会继续写整份 JSON。吸收式
 * 迁移让那些写入落到逐键上,`account.enabled` 不再是并存真源。
 */
function absorbLegacyAccountOverlay(db: AsOneDatabase, into: Map<string, boolean>): void {
  const raw = settingOf(db, ACCOUNT_OVERLAY_LEGACY_KEY);
  if (raw === null || raw === "") return;
  try {
    const parsed: unknown = JSON.parse(raw);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      // 坏 JSON:删掉,否则每次失效都要重新解析一次垃圾。
      db.setting.delete(ACCOUNT_OVERLAY_LEGACY_KEY);
      return;
    }
    for (const [ref, value] of Object.entries(parsed as Record<string, unknown>)) {
      if (typeof value !== "boolean") continue;
      const key = overlayKeyOf(ref);
      // 陈旧快照不许盖掉已经落成逐键的新值:逐键行存在就以它为准。
      if (db.setting.get(key)) continue;
      db.setting.set(key, value ? "1" : "0");
      into.set(ref, value);
    }
    db.setting.delete(ACCOUNT_OVERLAY_LEGACY_KEY);
  } catch (err) {
    console.error("[as-one] account.enabled 旧格式迁移失败,按无覆盖处理:", err);
  }
}

/**
 * 账号启停覆盖:内存 Map 只是**同步读缓存**,真源是 `setting` 表的逐键行。
 *
 * 跨实例一致性靠 `PRAGMA data_version`(别的连接一提交就变)做失效判断:
 * 读数前现比一次,变了才整族重读 —— 于是 A 实例停用账号,B 实例下一个
 * 调度决策就能看到。成本是一次 pragma(微秒级),不是一次全表扫。
 */
class LiveAccountOverlay extends Map<string, boolean> {
  private version: number;

  constructor(private readonly db: AsOneDatabase) {
    super();
    this.version = db.dataVersion();
    this.reload();
  }

  /** 无条件重读逐键家族(构造期与「检测到别的实例提交」时调用)。 */
  private reload(): void {
    super.clear();
    for (const row of this.db.setting.entries(ACCOUNT_OVERLAY_PREFIX)) {
      const ref = row.k.slice(ACCOUNT_OVERLAY_PREFIX.length);
      if (ref === "") continue;
      super.set(ref, row.v === "1" || row.v === "true");
    }
    absorbLegacyAccountOverlay(this.db, this);
    this.version = this.db.dataVersion();
  }

  /** 别的实例提交过就重读;自己实例的写入不改变 data_version,靠下面直接改内存。 */
  private sync(): void {
    let now: number;
    try {
      now = this.db.dataVersion();
    } catch {
      return; // 库已关闭(dispose 之后):保持最后一版快照
    }
    if (now !== this.version) this.reload();
  }

  override get(ref: string): boolean | undefined {
    this.sync();
    return super.get(ref);
  }

  override has(ref: string): boolean {
    this.sync();
    return super.has(ref);
  }

  override entries(): MapIterator<[string, boolean]> {
    this.sync();
    return super.entries();
  }

  override keys(): MapIterator<string> {
    this.sync();
    return super.keys();
  }

  override values(): MapIterator<boolean> {
    this.sync();
    return super.values();
  }

  /**
   * 删掉一个覆盖 = 回到「跟随 registry 默认值」。
   *
   * 覆盖掉 `Map.delete` 是为了**连库一起删**:删账号走的是
   * `accountOverlay.delete()`,只删内存的话重启后那条覆盖还躺着(指向一个
   * 不存在的账号),属于同一类「内存与库不同步」的老毛病。
   */
  override delete(ref: string): boolean {
    try {
      this.db.setting.delete(overlayKeyOf(ref));
    } catch (err) {
      // 用户 2026-12-03 定案：落库失败就**不动内存**，否则重启后账号/覆盖复活，
      // 用户以为删掉了。provider/ref 写进日志便于定位是哪条覆盖。
      console.error(`[as-one] 账号覆盖删除落库失败，内存未删（ref=${ref}）:`, err);
      return false;
    }
    return super.delete(ref);
  }
}

/**
 * 已废弃的键族:`setting.channel.enabled.<provider>`。
 *
 * 2026-12-06 用户定案(「子组件开关不是设置项,就是 DSH 的子组件」「所以就别做
 * 镜像」):渠道开关的唯一真源是 DSH 子组件行自己的 `enabled`,这里曾有一份
 * `LiveChannelOverlay` 读镜像 + `setChannelEnabled` 写镜像 —— **两者都已删除**。
 *
 * 库里的旧行**保留但不读**(不做迁移删除:删数据是单向操作,而它们现在已经
 * 无任何读取方,留着只是历史痕迹;哪天要清理可以直接 `delete from setting
 * where k like 'channel.enabled.%'`)。旧实现的坑记在这里,免得日后有人又把它
 * 「救回来」:行被用户关掉后镜像仍写着 `1`,回退分支就把已关
 * 渠道「复活」成启用 —— 渠道页于是照旧显示该渠道一行。
 */

function settingOf(db: AsOneDatabase, key: string): string | null {
  const row = db.setting.get(key);
  return row ? row.v : null;
}

/** 数字设置:缺失/空串/NaN → 缺省;`floor` 给下限。 */
function numSetting(db: AsOneDatabase, key: string, def: number, min = 0): number {
  const raw = settingOf(db, key);
  if (raw === null || raw === "") return def;
  const n = Number(raw);
  if (Number.isNaN(n) || n < min) return def;
  return n;
}

/**
 * `retry.max_honored_retry_after_s` 按小时读、按秒注入(2026-12-17 单位变更)。
 *
 * - 面板字段单位从秒改成小时(EditHere 批注:86400 秒对人不可读);下游
 *   (`gateway-upstream*.ts` 的 maxHonoredRetryAfterS)语义仍是秒,不变。
 * - ⚠️ **一次性迁移**:库里旧值是秒(如 86400)。第一次读到 ≥1000 的值时,
 *   ÷3600 改写回设置表并记迁移标记;之后直接按小时读。**不做**「>1000 就
 *   当秒猜」的常驻魔法 —— 迁移一次之后,新值全是小时,歧义窗口只存在一瞬。
 * - 缺省 24(小时)= 86400 秒,与 `DEFAULT_FAILOVER_LIMITS` 逐字一致。
 */
export function maxHonoredRetryAfterSeconds(db: AsOneDatabase): number {
  const MIGRATED_KEY = "setting.migrated.retry_retry_after_hours";
  const HOUR_S = 3600;
  const raw = settingOf(db, "retry.max_honored_retry_after_s");
  if (raw === null || raw === "") return 24 * HOUR_S;
  const n = Number(raw);
  if (Number.isNaN(n) || n < 0) return 24 * HOUR_S;
  // 旧秒值(86400 一类)首轮被改写成小时;写表失败也不阻断 —— 每轮重试
  // 迁移直到成功,语义幂等。
  if (n >= 1000 && settingOf(db, MIGRATED_KEY) !== "1") {
    try {
      db.setting.set("retry.max_honored_retry_after_s", String(Math.round(n / HOUR_S)));
      db.setting.set(MIGRATED_KEY, "1");
    } catch (err) {
      console.warn(
        `[as-one] retry-After 单位迁移(秒→小时)写库失败,下轮重试: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
    return Math.round(n / HOUR_S) * HOUR_S;
  }
  return n * HOUR_S;
}

/** 逻辑模型 members 的 JSON 数组 → 成员对(兼容 {provider,model} 对象与 "p/m" 串)。 */
function parseMembers(raw: string | null | undefined): Array<{ provider: string; model: string }> {
  if (!raw) return [];
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return [];
    const out: Array<{ provider: string; model: string }> = [];
    for (const item of arr) {
      if (typeof item === "string") {
        const pair = splitModelId(item);
        if (pair) out.push({ provider: pair[0], model: pair[1] });
      } else if (item !== null && typeof item === "object") {
        const o = item as Record<string, unknown>;
        const p = o.provider;
        const m = o.model;
        if (typeof p === "string" && typeof m === "string" && p !== "" && m !== "") {
          out.push({ provider: p, model: m });
        } else if (typeof o.real_model_id === "string") {
          const pair = splitModelId(o.real_model_id);
          if (pair) out.push({ provider: pair[0], model: pair[1] });
        }
      }
    }
    return out;
  } catch {
    return [];
  }
}

/** `supported_reasoning_efforts`:JSON 数组字符串 → 档位表;NULL/坏值 → null(不拦)。 */
function parseEfforts(raw: string | null | undefined): string[] | null {
  if (raw === null || raw === undefined) return null;
  try {
    const arr: unknown = JSON.parse(raw);
    if (!Array.isArray(arr)) return null;
    return arr.filter((x): x is string => typeof x === "string");
  } catch {
    return null;
  }
}

/** `reasoning_allows_off`:SQLite 布尔(0/1)或 JSON true/false → 三态。 */
function parseAllowsOff(raw: boolean | number | null | undefined): boolean | null {
  if (raw === null || raw === undefined) return null;
  if (typeof raw === "boolean") return raw;
  if (typeof raw === "number") return raw !== 0;
  return null;
}

/**
 * `endpoint_cooldown` 表的 `CooldownStore` 适配器(2026-12-15 冷却持久化,
 * 任务卡 cooldown-persistence-task.md §3.3)。
 *
 * 为什么在 setup 而不在 core/db:core/router 到目前为止**不 import 任何 DB
 * 代码**(RouterDeps 只有设置读取 + 覆盖表回调),持久化契约以
 * `CooldownStore` 接口表达 —— SQLite 的实现留在装配层,与 `AppSchedulerRepo`
 * 的分层同款。导出是为了测试(就近的 health 持久化单测直接喂 node:sqlite)。
 */
export function createEndpointCooldownStore(
  db: AsOneDatabase,
): import("@as-one/core/src/router/health.js").CooldownStore {
  const SELECT_ALL =
    "SELECT endpoint_id, cooldown_until, fails, last_kind, last_status, last_error, updated_at FROM endpoint_cooldown";
  const UPSERT = `INSERT INTO endpoint_cooldown
    (endpoint_id, cooldown_until, fails, last_kind, last_status, last_error, updated_at)
    VALUES (?, ?, ?, ?, ?, ?, ?)
    ON CONFLICT(endpoint_id) DO UPDATE SET
      cooldown_until = excluded.cooldown_until,
      fails = excluded.fails,
      last_kind = excluded.last_kind,
      last_status = excluded.last_status,
      last_error = excluded.last_error,
      updated_at = excluded.updated_at`;
  // last_error 截断:表列是 TEXT 没上限,但一行失败摘要没必要无限长
  // (内存态 EndpointHealth.lastError 本来就截 200,见 noteFailure)。
  const clip = (text: string | null): string | null =>
    text === null ? null : text.slice(0, 200);
  return {
    load: () =>
      (
        db.raw.prepare(SELECT_ALL).all() as Array<{
          endpoint_id: string;
          cooldown_until: number;
          fails: number;
          last_kind: string | null;
          last_status: number | null;
          last_error: string | null;
          updated_at: number;
        }>
      ).map((row) => ({
        endpointId: row.endpoint_id,
        cooldownUntil: Number(row.cooldown_until),
        fails: Number(row.fails),
        lastKind: row.last_kind,
        lastStatus: row.last_status === null ? null : Number(row.last_status),
        lastError: row.last_error,
        updatedAt: Number(row.updated_at),
      })),
    save: (entry) =>
      db.raw
        .prepare(UPSERT)
        .run(
          entry.endpointId,
          entry.cooldownUntil,
          entry.fails,
          entry.lastKind,
          entry.lastStatus,
          clip(entry.lastError),
          entry.updatedAt,
        ),
    remove: (endpointId) =>
      db.raw.prepare("DELETE FROM endpoint_cooldown WHERE endpoint_id = ?").run(endpointId),
  };
}

export async function setupAsOne(options: SetupAsOneOptions): Promise<AsOneRuntime> {
  const { dbPath } = options;
  const env = options.env ?? process.env;
  const startedAtMs = Date.now();

  const dataDir = options.dataDir ?? dirname(dbPath);
  mkdirSync(dataDir, { recursive: true });

  // 1. DB 先开 —— 它是唯一真源(WAL + foreign_keys + SCHEMA_V7,缺失自动建)。
  //    走 acquireDatabase(共享句柄):同路径复用同一连接、引用计数,dispose 里的
  //    db.close() 是 release 而不是「把库关死」(用户 2026-12-06 定案)。
  const db = acquireDatabase(dbPath);

  // 1.1 启动清理已废弃的调度规则旧格式键(2026-12-13 用户定案:
  //     「启动时读旧格式 → 吸收成新格式 → 删掉旧键 → 直接按新格式数据库重启」,
  //     落到本仓库就是 **直接删旧键** —— 5 个档位键 scheduler.rules_p0~_p4 早已
  //     存在且内容完整,旧键内容已被它们取代,不迁移、直接丢弃)。
  //     与 absorbLegacyAccountOverlay 同一范式:启动时清理,不做运行时兜底读取。
  //     ⚠️ 幂等:键不存在时 DELETE 不报错;旧版实例若还在写这些键(尚未升级的
  //     profile),它自己读的是 5 个档位键(任一存在即不走 legacy),删掉不影响
  //     旧版;下次启动再清一次即可。
  for (const legacyKey of [
    "scheduler.rules",
    "free.models",
    "credit.expiry",
    "time.windows",
    // 2026-12-18 用户定案:渠道转 magpie 插件后,`as-one-channel-*` 行已整体
    // 删除(9c61533),channel 行不再存在 —— 旧 `channel.governed` 语义
    // 「装过行的 provider,行卸载后保持关闭」对它们失效(行永远不会再 apply,
    // 于是库里旧值把那 6 个渠道永久判关闭、模型被 maskedSnapshot 全摘,面板/
    // /v1/models 六渠道 models_total=0)。一次性清掉该键;之后 `setChannelLive`
    // 若还有渠道行 apply 会重新写入,新语义不受影响。
    "channel.governed",
  ]) {
    try {
      db.setting.delete(legacyKey);
    } catch {
      /* 单键删除失败不阻断启动:下次启动再试 */
    }
  }

  // 1.5 渠道开关的 live 源登记表(用户 m11109 + 2026-12-06 定案)。
  //     **唯一真源 = DSH 子组件行自己的 `enabled`** —— 渠道行 apply 时经
  //     `setChannelLive` 把它的 getter 登记进来(行 → core 单向,R1 规则允许);
  //     行没装载(用户关掉该子组件 / 没装上)= 该渠道关闭。**没有 db 镜像**:
  //     旧实现每秒把 live 值写进 `setting.channel.enabled.*`,行关了镜像仍在,
  //     回退分支就把已关渠道「复活」(一直有渠道在渠道页显示)。
  /**
   * live 源登记口:渠道行(子组件)apply 时注册。两种形状都收 ——
   * - `() => boolean` 函数(测试/其它调用方);
   * - `{ enabled: boolean }` 的 **getter 属性**(`AsOneChannelService` 的真身:
   *   schemastery Volatile,每次访问即当前值)。⚠️ 2026-12-06 实测旧代码只认
   *   函数形状,而行传的是 getter 属性 → `typeof fn === "function"` 为假 →
   *   **live 源从来没登记成功过**,一直在靠 db 镜像兜底。删镜像后必须包一层
   *   getter 重新读,否则六个渠道会全被判成关闭。
   *
   * 传 `undefined` = 注销(行卸载时用,见 channel-row-factory 的 ctx.effect)。
   */
  const channelLive = new Map<string, () => boolean>();
  /**
   * 渠道 → 显式插件绑定（live 读，2026-12-14）。
   *
   * 为什么要单独一张表：`channelLive` 只存 `enabled` 的 getter，而渠道行的
   * `plugin` 字段同样是 Volatile（设置页改完免重启），但它是**另一个字段** ——
   * 塞进同一个 getter 会让「开关」与「绑定」互相绑死。这里存一个现读函数，
   * 由 `pluginChannelOf` 在每次派发时取当前值。
   */
  const channelPlugin = new Map<string, () => string>();
  const setChannelLive = (provider: string, live: unknown): void => {
    if (live === null || live === undefined) {
      channelLive.delete(provider);
      channelPlugin.delete(provider);
      // 行卸载:集合项**保留**(持久化在 setting 表,重启后仍屏蔽),只更新 live map。
      // 注销 = 该渠道关闭 → 必须重投影注册表,否则内存索引还留着它的模型,
      // 「关掉子组件」只关了判据没关目录(2026-12-07 屏蔽定案的关键时序)。
      syncRegistry();
      return;
    }
    // 行 apply:加入受管辖集合并幂等写库 —— 只有真正装过行的 provider 才归开关管
    // (2026-12-07 修正:此前硬编码六个渠道,没装行的 codearts 等被误屏蔽)。
    if (!governedProviders.has(provider)) {
      governedProviders.add(provider);
      persistGoverned();
    }
    // 形状一:直接给 getter 函数 `() => boolean`。
    if (typeof live === "function") {
      channelLive.set(provider, live as () => boolean);
      syncRegistry();
      return;
    }
    const source = live as { enabled?: unknown };
    // 形状二:`{ enabled: () => boolean }`(最老的调用形状,保留兼容)。
    if (typeof source.enabled === "function") {
      channelLive.set(provider, source.enabled as () => boolean);
      syncRegistry();
      return;
    }
    // 形状三(生产真身):`{ get enabled(): boolean }` —— 每次访问即当前 Volatile 值。
    // 必须注册一个**每次现读**的包装:取一次快照会让设置页拨动后永远读到装配时
    // 那一刻的值(免重启语义直接失效)。
    channelLive.set(provider, () => Boolean(source.enabled));
    // 插件绑定字段（2026-12-14）：同款「每次现读」，缺字段/坏值 = 空串 = 未绑定。
    const pluginOf = source as { pluginProvider?: unknown };
    channelPlugin.set(provider, () => {
      try {
        const v = typeof pluginOf.pluginProvider === "function"
          ? (pluginOf.pluginProvider as () => unknown)()
          : pluginOf.pluginProvider;
        return typeof v === "string" ? v.trim() : "";
      } catch {
        return "";
      }
    });
    // 设置页拨动 enabled 不会重新 apply 行(getter 每次现读),所以 live map 的
    // 值没变 —— 但 syncRegistry 重投影后 maskedSnapshot 会按**当前** live 值
    // 重新判定,开/关即时生效。
    syncRegistry();
  };
  /**
   * 受子组件开关管辖的渠道集合(2026-12-07 修正定案,修「As One 没有这个模型」故障)。
   *
   * 故障因果:此前把六个渠道**硬编码**成白名单(channelGoverned = 固定的六渠道表),
   * 但当时 desktop profile 的 cordis.patch.yml **只装了 as-one-channel-trae
   * 一行** —— codearts / minimax / sensenova / trae / workbuddy 五个渠道根本
   * 没有子组件行,被判「行缺席 = 关闭」→ 模型从内存注册表被摘 → 请求报
   * 「As One 没有这个模型:codearts/deepseek-v4.1-flash-1017」(DB 数据完好)。
   *
   * 新语义:**只有真正装过渠道行的 provider 才受开关管辖**,且跨重启持久
   * (setting 表 channel.governed = provider id 的 JSON 数组,不是 schema 迁移):
   * 行 apply 时加入集合并写库;行卸载时集合项**保留**(关掉后即使行没了也
   * 保持屏蔽)。启动时从 setting 读一次初始化内存集合。
   */
  const GOVERNED_SETTING_KEY = "channel.governed";
  const parseGoverned = (raw: string | null): Set<string> => {
    if (!raw) return new Set();
    try {
      const parsed: unknown = JSON.parse(raw);
      if (!Array.isArray(parsed)) return new Set();
      return new Set(parsed.filter((p): p is string => typeof p === "string"));
    } catch {
      // 坏值(手改库 / 半截 JSON):当作空集合 —— 宁可不屏蔽,也不要把渠道判死。
      return new Set();
    }
  };
  /** 内存集合:启动时从 setting 读;行 apply 时加项(见 setChannelLive)。 */
  const governedProviders = parseGoverned(db.setting.get(GOVERNED_SETTING_KEY)?.v ?? null);
  /** 幂等写库:值没变就不写(避免每次 apply / 设置页拨动都落盘)。 */
  const persistGoverned = (): void => {
    const raw = JSON.stringify([...governedProviders]);
    if (db.setting.get(GOVERNED_SETTING_KEY)?.v === raw) return;
    db.setting.set(GOVERNED_SETTING_KEY, raw);
  };
  /**
   * 渠道是否启用:**只认 DSH 子组件的 live 值**(2026-12-06 用户定案)。
   * 2026-12-07 修正:判据先看 governed 集合 —— 从未装过渠道行的 provider
   * (当前 desktop profile 的 codearts / minimax / sensenova / trae / workbuddy)
   * 不受开关管辖、恒启用(硬编码六渠道白名单正是这次故障的根因);
   * 在集合里才按 live 值判定:无 live(行被关/卸载)= 关闭。
   */
  const channelEnabledOf = (provider: string): boolean => {
    if (!governedProviders.has(provider)) return true;
    const live = channelLive.get(provider);
    if (!live) return false;
    try {
      return live();
    } catch {
      // 行装载着但 getter 抛错(配置坏了):按关闭处理 —— 宁可少用一个渠道,
      // 也不要把「读不出来」当成「开着」继续打上游。
      return false;
    }
  };
  /**
   * 构造注册表快照,并**按渠道 live 状态屏蔽关闭渠道的 real_model 行**
   * (2026-12-07 用户定案:「根据组件状态屏蔽模型」—— 不删库,只在内存索引里
   * 摘掉)。判据统一走 `channelEnabledOf`,白名单 = governed 集合(真正装过
   * 渠道行的 provider,持久化在 setting 表 channel.governed);从未装行的
   * provider(openrouter / maas / stub / codearts…)一律不动。
   *
   * 为什么不删库:卸载即删会连带 DSH 正常退出(也走 disposer)把六个渠道目录
   * 清空,重启后用户得手动逐个刷新;屏蔽可逆、无副作用,库行原样保留。
   *
   * 逻辑模型成员不摘:`#rowsFor` 缺 real_model 即返回空,端点自然消失;
   * 逻辑模型行本身仍是用户自己建的清单项,留着才能在渠道重开后立刻恢复。
   */
  const maskedSnapshot = (): RegistrySnapshot => {
    const { snapshot } = snapshotFromDb(db);
    // RegistrySnapshot.realModels 是 ReadonlyMap —— 摘行要复制一份**可写**的 Map 再删,
    // 不能原地改(类型上也禁止)。`new Map(readonlyMap)` 推断出的就是可写 Map,直接在它上面 delete。
    const closed = [...governedProviders].filter((provider) => !channelEnabledOf(provider));
    if (closed.length === 0) return snapshot;
    const realModels = new Map(snapshot.realModels);
    for (const provider of closed) {
      for (const key of [...realModels.keys()]) {
        if (key.startsWith(`${provider}/`)) realModels.delete(key);
      }
    }
    snapshot.realModels = realModels;
    return snapshot;
  };

  // 2. 注册表 = 数据库在内存里的索引(provider / real_model / logical_model /
  //    scheduler.rules 全部来自表;JSON 已退化为导入/导出格式)。
  const registry = ProviderRegistry.fromSnapshot(maskedSnapshot());

  /** 把库里的最新状态重新投影进注册表(面板写库之后调用,索引即时对齐)。 */
  const syncRegistry = (): void => {
    try {
      registry.refreshFromSnapshot(maskedSnapshot());
    } catch (err) {
      // 投影失败不阻断写路径:注册表停留在旧快照,scheduler.invalidate 仍会重读 db。
      console.error("[as-one] registry reprojection failed:", err);
    }
  };

  /**
   * 清空某渠道的模型目录(real_model 该 provider 行)—— 用户 2026-12-07 定案:
   * 「渠道子组件关闭时删除其模型目录,保留 provider 与凭据」。
   *
   * ⚠️ 2026-12-07 修正定案:主路径已改为**按组件状态屏蔽**(见 maskedSnapshot),
   * 本函数**不再**由行卸载 disposer 调用 —— 卸载只注销 live 源,目录留在库里,
   * 渠道重开后模型立刻恢复。本函数保留为面板/运维的**手动**入口(真删库,
   * 与屏蔽不同:删了之后重开渠道目录就是空的,得重新拉取)。
   *
   * 幂等:没有行也返回 0 不抛。删完必须 syncRegistry 重投影,否则本次进程内
   * registry 还留着该渠道模型(开关关了等于没关);syncRegistry 内部吞错,
   * 不会把删库动作变成抛错。
   *
   * 放在 registry / syncRegistry 定义**之后**(const 不提升,放前面会踩到
   * 未初始化引用)。
   *
   * 边界(留档):
   * ① 多实例共享同一个 as-one.db 时,实例 A 手动清空会删掉实例 B 正在用的目录
   *    (屏蔽则各按自己的 live 状态判定,互不影响 —— 这是选屏蔽不选删库的原因)。
   * ② 路由侧:删库 + registry 重投影后,该渠道端点天然为空(缺 real_model 即
   *    return []),叠加 repo 的渠道门禁,不可能取到号。
   */
  const purgeChannelCatalog = (provider: string): number => {
    const removed = db.realModel.deleteByProvider(provider);
    syncRegistry();
    return removed;
  };

  // 3. 凭据库(表后端;credential 表是唯一真源)。
  const vault = new CredentialVault(new DbCredentialBackend(db));

  // 4. sensenova 账号池启动播种(凭据以库为唯一真源)。
  //    ⚠️ 这里**无条件播种**,因为此刻渠道子组件行还没 apply —— live 源尚未登记,
  //    新语义(行未装载 = 关闭)下 `channelEnabledOf("sensenova")` 会判成关闭,池就
  //    播不上了。而 `syncSensenovaPool` 只读 vault(本地 SQLite)+ 重建内存池,
  //    **不发任何网络请求**(见本文件顶部该函数),所以代价仅是「渠道被关时也占一点
  //    内存」;选路仍由 `repo.isChannelEnabled` 按 live 开关过滤,关闭渠道的账号一个
  //    请求都不会被选到,不播种才是真错误(渠道一开就得等下一次面板刷新才可用)。
  await syncSensenovaPool(vault);

  // 5. 密钥存在性探测:repo 只关心「有没有」,不碰明文。
  const secretPresence = new Map<string, boolean>();
  for (const pdef of registry.listProviders()) {
    try {
      for (const username of (await vault.secretsFor(pdef.id)).keys()) {
        secretPresence.set(`${pdef.id}/${username}`, true);
      }
    } catch (err) {
      console.error(`[as-one] credential probe failed for provider ${pdef.id}:`, err);
    }
  }

  // 账户启用/停用覆盖:真源在 setting 表的逐键行,内存这份只是同步读缓存。
  // 写只碰「这一个账号的键」——不会再出现整份覆盖写导致的跨实例丢更新。
  const accountOverlay = new LiveAccountOverlay(db);
  const setAccountEnabled = (ref: string, enabled: boolean): void => {
    accountOverlay.set(ref, enabled);
    try {
      db.setting.set(overlayKeyOf(ref), enabled ? "1" : "0");
    } catch (err) {
      // 落库失败不影响本进程:这次拨动仍然生效,只是重启后回退。
      console.error("[as-one] 账号启停落库失败:", err);
    }
  };

  // 6. 调度 + 路由。
  const repo = new AppSchedulerRepo(db, registry, {
    hasSecret: (ref) => secretPresence.get(ref) ?? false,
    isAccountEnabled: (ref) => accountOverlay.get(ref) ?? (registry.getAccount(ref)?.enabled ?? false),
    /**
     * 渠道级总开关(用户 m11109 定案):渠道关闭 → 其下所有账号全部不进链。
     * ref 形如 `provider/username`,provider 取第一段。
     */
    isChannelEnabled: (ref) => {
      const slash = ref.indexOf("/");
      const provider = slash === -1 ? ref : ref.slice(0, slash);
      return channelEnabledOf(provider);
    },
    // 运行期额度快照:与 electron 同一份投影(`@as-one/panel` 模块级 chQuotaCache)。
    // 没喂它 → due-first 的 `_expiryOf()` 两个来源全空 → 排序键并列 → 只能按
    // members 数组序,「到期早的先上」等于没生效(用户 m17562/m34799)。
    // 面板刷新写完缓存后会 `scheduler.invalidate()`,所以这里不必自己缓存。
    quotaSnapshot: options.quotaSnapshot
      ? () => (options.quotaSnapshot!() ?? {}) as never
      : () => quotaHub.table() as never,
  });
  const scheduler = new Scheduler(repo, {});
  // 🔌 端点冷却持久化(2026-12-15 用户定案「持久化按端点」,任务卡 §3.3):
  // HealthRegistry 从纯内存改为「启动读回 + 变更即落库」—— DSH 行重载(HMR)
  // 重建 HealthRegistry 时冷却不再清零(此前每次热重载都把刚冷却的端点放回
  // 候选池重新撞,qiniu 429 就是被这个放大的)。读写全部容错:库挂了只 warn,
  // 退回纯内存行为,绝不拖垮请求路径。
  const routerHealth = new HealthRegistry({ store: createEndpointCooldownStore(db) });
  const router = new Router(repo, {
    health: routerHealth,
    // 会话粘性活读设置项(与 electron 同口径:default 900s;0 = 关掉粘性)。
    pinSecondsOf: () => numSetting(db, "scheduler.pin_seconds", 900),
    onCommit: () => {
      try {
        scheduler.invalidate();
      } catch (err) {
        // 用户 2026-12-03 定案：行为不变（仍不抛），但要留下上下文便于排查。
        console.warn("[as-one] scheduler 缓存失效失败（本轮路由请求仍继续）:", err);
      }
    },
  });

  // 7. 鉴权(沿 core EnvKeyProvider 语义:ONE_API_KEY;空 key = 放行 + 一次性警告)。
  const keyProvider: KeyProvider = new EnvKeyProvider("ONE_API_KEY", env);

  // 8. 请求日志:明细写 <logDir>/requests-YYYYMMDD.jsonl(按天),聚合走 stats_daily。
  const logDir = options.logDir ?? join(dataDir, "logs");
  const requestLogWriter = new RequestLogWriter(logDir);
  const requestLogMode = createContentModeResolver((key) => settingOf(db, key));
  // 滚动清理(用户 2026-12-25 定案):初始化清一次 + 每次写明细后节流检查(≥60s)。
  // 清理参数每次现读 setting,改设置无需重启;writer 句柄的关闭由 pruneRetention
  // 内部统一处理(先关句柄再 unlink)。
  const requestLogJanitor = createRequestLogJanitor(
    (key) => settingOf(db, key),
    (policy, now) =>
      requestLogWriter.pruneRetention({ retentionDays: policy.retentionDays, maxTotalBytes: policy.maxTotalBytes, now }),
  );
  setRequestLogJanitor(requestLogJanitor);
  try {
    // 启动清一次必须走 janitor.checkNow() —— 它现读 db 里的保留天数/上限；
    // 直接 pruneRetention() 会用默认 5 天/16MB，把用户调大后的日志误删。
    // 2026-12-25 复核修复。
    requestLogJanitor.checkNow();
  } catch {
    /* 清理失败不影响启动(目录读不到/权限问题只留告警) */
  }

  /**
   * 请求完成行(与 electron `logRequestDone` 同口径):
   * 真实 provider/model/username 从选路落账里取 —— 同 logical+stream+session(或
   * 缓存路由键)的最新一条就是本次;匹配不上时只写明细、不写聚合(诚实降级)。
   */
  const onRequestDone = (info: RequestDoneInfo): void => {
    let realModelId: string | undefined;
    let endpointId: string | undefined;
    try {
      const affinityKeys = new Set<string>();
      if (info.session_id) affinityKeys.add(info.session_id);
      if (info.prompt_cache_key) affinityKeys.add(info.prompt_cache_key);
      const matched = router.ledger.recentRows(40).find(
        (r) =>
          r.lease.logicalModel === info.model &&
          r.lease.stream === info.stream &&
          (affinityKeys.size === 0 || affinityKeys.has(r.lease.sessionId)),
      );
      if (matched) {
        realModelId = matched.lease.realModelId;
        endpointId = matched.lease.endpointId;
      }
    } catch {
      /* ledger 异常不阻断请求路径;按未匹配降级 */
    }
    // 逻辑模型名一律查库定名:客户端发来的 model 可能是真实模型直连名
    // (`provider/model`),那种名字不在 logical_model 表里 → 必须落 NULL。
    const logicalName = repo.logicalModelRow(info.model) !== null ? info.model : null;
    const row: RequestLogRow = {
      ts: Date.now() / 1000,
      real_model_id: realModelId,
      logical_model: logicalName,
      username: endpointId ? endpointId.split("@")[1]?.split("/")[1] : undefined,
      session_id: info.session_id ?? null,
      prompt_cache_key: info.prompt_cache_key ?? null,
      discarded_fields: info.discarded_fields ?? null,
      status: info.status,
      ok: info.ok,
      error: info.error ?? undefined,
      error_kind: info.error_kind ?? undefined,
      request_id: info.request_id ?? undefined,
      error_status: info.ok ? undefined : info.status,
      latency_ms: info.latency_ms,
      ttft_ms: info.ttft_ms,
      // 三段计时（用户 2026-12-09 定案，任务卡 O）：只进 request-log(JSONL)，
      // 不进 stats_daily 聚合；缺失按 null 落盘。
      first_byte_ms: info.first_byte_ms ?? null,
      first_content_ms: info.first_content_ms ?? null,
      first_reasoning_ms: info.first_reasoning_ms ?? null,
      // 派单延迟（任务卡 Q）：进网关→真正发出；非流式 null。
      dispatch_ms: info.dispatch_ms ?? null,
      // 请求来源五字段(2026-12-10):只进 JSONL 明细，不进 stats_daily 聚合。
      origin: info.origin ?? null,
      purpose: info.purpose ?? null,
      agent: info.agent ?? null,
      conversation: info.conversation ?? null,
      purpose_source: info.purpose_source ?? null,
      usage: info.usage ?? undefined,
      request: info.request,
    };
    try {
      logRequests([row], {
        record: (delta) => db.statsDaily.record(delta),
        writer: requestLogWriter,
        getSetting: (key) => settingOf(db, key),
        getContentMode: requestLogMode,
        janitor: requestLogJanitor,
      });
    } catch {
      /* 日志记账失败不影响请求(磁盘写失败/序列化异常) */
    }
  };

  const onRequestAttemptFailure = (
    info: NonNullable<AsOneRuntime["onRequestAttemptFailure"]> extends (value: infer T) => void ? T : never,
  ): void => {
    try {
      logRequestAttemptFailure({
        ts: Date.now() / 1000,
        real_model_id: info.real_model_id ?? undefined,
        logical_model: repo.logicalModelRow(info.model) !== null ? info.model : null,
        username: info.username ?? undefined,
        session_id: info.session_id ?? null,
        prompt_cache_key: info.prompt_cache_key ?? null,
        status: info.status,
        ok: false,
        error: info.error ?? undefined,
        error_kind: info.error_kind ?? undefined,
        error_status: info.error_status ?? info.status,
        request_id: info.request_id ?? undefined,
        latency_ms: info.latency_ms,
        ttft_ms: info.ttft_ms,
        origin: info.origin ?? null,
        purpose: info.purpose ?? null,
        agent: info.agent ?? null,
        conversation: info.conversation ?? null,
        purpose_source: info.purpose_source ?? null,
      }, {
        record: (delta) => db.statsDaily.record(delta),
        writer: requestLogWriter,
        getSetting: (key) => settingOf(db, key),
        getContentMode: requestLogMode,
        janitor: requestLogJanitor,
      });
    } catch {
      /* attempt 记录失败不得影响 failover 请求 */
    }
  };

  // 9. 网关注入(与 electron 逐项对齐;缺一项就是行为漂移)。
  //
  // sensenova key 自愈的实现由面板后挂(见 setSensenovaKeyRepair 的 docstring):
  // 这个槽必须是**每个 runtime 自己的闭包变量**,不能放模块级 —— 插件测试会
  // 并行建多个 runtime,放模块级会串味(后建的覆盖先建的)。
  let sensenovaKeyRepair:
    | ((username: string, reason: string) => Promise<SensenovaKeyRepairResult>)
    | null = null;

  /**
   * WorkBuddy 账号级出站节流(A1,2026-11-08)。
   *
   * ⚠️ **每个 runtime 一个实例**(不能放模块级):插件测试会并行建多个 runtime,
   * 模块级状态会串味(与上面 sensenova 自愈槽同一纪律)。
   *
   * ⚠️ 间隔**写死在 `account-throttle.ts`**(`ACCOUNT_MIN_INTERVAL_MS` = 4 秒,
   * 抖动 25%),**不是设置项**(2026-11-09 用户定案「写死在 wb 连接器中,
   * 不作为可设置项」)。它是账号安全下限:做成设置项意味着能被调成 0(关掉),
   * 那正是导致 11140 封号、凭据被物理删除的行为。
   */
  const workbuddyThrottle = new AccountThrottle();

  /**
   * WorkBuddy 首用自检(A4,2026-11-08):新账号第一次被选中时先打一次只读计费探针。
   * 命中 11140 → 网关不发对话请求,错误出口物理删除凭据 + 熔断渠道。
   */
  const workbuddySelfCheck = createWorkbuddySelfCheck({ vault });

  // magpie 插件宿主（用户 m02230 定案「都做」）：setupAsOne 是 async，先 await
  // 预载全部插件，再给网关注入同步 getter（UpstreamRuntime 钩子是同步签名）。
  // 配置在 setting 表 `plugin.providers`，没有配置就是空宿主、零开销。
  //
  // `credentialsOf`（2026-12-14，修 trae 出站事故）：让宿主能按 secret 精确匹配出
  // OAuth 账号交给插件 getAuth()。**不注入的话** accountOf 只认显式配置 →
  // 网关兜底 {type:"api", key} → trae 这类只认 type:"oauth" 的插件 loader 返回 {} →
  // baseURL 空 → URL 变相对路径 `/chat/completions` → `Failed to parse URL`。
  // 凭据真源是 vault，只在这里接线，宿主文件本身不 import vault（保持分层）。
  const pluginHost = await createPluginHost(db, {
    baseDir: dataDir,
    credentialsOf: async (provider) => {
      const rows = await vault.list(provider);
      // 摘要不含 secret，所以逐行 get 拿完整凭据（账号数是个位数，开销可忽略）。
      const out: PluginCredentialRow[] = [];
      for (const summary of rows) {
        const cred = await vault.get(provider, summary.username);
        if (!cred) continue;
        out.push({
          username: cred.username,
          secret: cred.secret,
          refreshSecret: cred.refreshSecret,
          expiresAt: cred.expiresAt,
          raw: cred.raw,
        });
      }
      return out;
    },
    /**
     * magpie client 通道（2026-12-26，trae 社区插件续期落库）：vault 实现的
     * magpie client 随工厂 options 注入 —— 插件续期后 `client.auth.set` 写回
     * credential 行，重启后账号不再变死号。映射与多账号匹配细节见
     * src/plugin-magpie-client.ts（可单测，不埋装配层）。
     */
    clientOf: createMagpieClientOf(vault),
    /**
     * 插件 401/403 → 自动续期（2026-12-16，用户报「minimax 为什么老是账号登录失效」）。
     *
     * 插件（minimax 的 `fetchOf`）拿到 401 时调 `options.renewCredential(username)`，
     * 这里按**显式 username** 取库里的真值（不用插件传来的可能过期的快照）交给
     * `renewMinimaxAccount`：它已有单飞合并 + `vault.rotate` 写回 + 上游真实原因。
     *
     * ⚠️ 这里**不做第二层单飞**（`minimax-renew.ts` 的 inflight 表已按
     * `provider/username` 合并并发）；这里只负责「读库 → 调它 → 回 access」。
     * ⚠️ 只有 `provider === "minimax"` 才有续期实现；其它插件回 null（不续期）。
     */
    renewCredentialOf: async (provider, username) => {
      if (provider !== "minimax" || username === "") return null;
      const stored = await vault.get(provider, username).catch(() => null);
      if (stored === null || !stored.refreshSecret) return null;
      const token = await vault.secret(provider, username).catch(() => null);
      const raw = (stored.raw ?? {}) as Record<string, unknown>;
      const account = minimaxAccountOf({
        token: token ?? stored.secret ?? "",
        region: raw["region"] == null ? null : String(raw["region"]),
        extra: raw,
      });
      const renewed = await renewMinimaxAccount(account, { vault, provider, username });
      if (renewed === null) return null;
      return { access: renewed.token };
    },
  });

  /**
   * 插件登录宿主（2026-12-13，magpie `auth.methods` Phase 1）。
   *
   * 为什么在 setup 里造而不是 panel-host：登录成功后要落 vault 并刷新
   * `secretPresence`，这两样都在本函数的闭包里；面板包只依赖 core 的视图类型
   * （`ctx.pluginAuth` 窄槽），因此这里造好再挂到 runtime 上给它取。
   */
  const pluginLoginHost = createPluginLoginHost({
    hooksOf: (provider) => pluginHost.hooksOf(provider),
    bunHostOf: (provider) => pluginHost.bunHostOf(provider),
    vault,
    syncRegistry,
    secretPresence,
    listAccounts: (provider) =>
      // `credentialRef` 形如 `provider/username`，取斜杠后那段即账号名
      // （与 panel 侧 `splitRef(...)[1]` 同义；这里不引 panel 的辅助函数以保持分层）。
      registry
        .listAccounts(provider)
        .map((a) => a.credentialRef.slice(provider.length + 1))
        .filter((u) => u !== ""),
    /**
     * 补建 provider 行（2026-12-13）：`credential.provider` 外键要求它先存在，
     * 而插件渠道没有「保存供应商」这一步。幂等 —— 已存在不覆盖既有字段。
     */
    ensureProvider: (provider) => {
      if (db.provider.get(provider)) return;
      db.provider.insert({ id: provider, base_url: null, protocol: "plugin", env_prefix: null });
    },
    /**
     * 「外部数据刷新时间（小时）」现读闭包（2026-12-24 用户定案：渠道页自动
     * 路径守周期 —— 打开页面/展开卡片时，周期内有数据就不重新请求上游）。宿主半
     * 不直接读 as-one.db（分层），由这里注入现读；每次判断取当前 setting 值，
     * 改设置立即生效，不启动时缓存死。缺省 "5" 与 constants.ts 的 def 同口径。
     */
    refreshIntervalHours: () => {
      const raw = settingOf(db, "external_refresh.interval_hours");
      const n = raw === null || raw === "" ? NaN : Number(raw);
      return Number.isFinite(n) && n > 0 ? n : 5;
    },
  });

  /**
   * 渠道 → 插件绑定（2026-12-14，channel 试点派发点）。
   *
   * 供两处使用：网关的 `UpstreamRuntime.pluginChannelOf`（本轮不用它选方言，方言
   * 走 familyOf/familyOfModel）与面板的 `ctx.pluginChannelOf`（额度/目录/签到三处
   * 派发点按它决定走插件还是原生）。定义成闭包一次，避免两处各写一遍判定。
   */
  const pluginChannelOf = (provider: string): ChannelPluginBinding | undefined => {
    try {
      const configured = configuredPluginIdsOf(settingOf(db, PLUGIN_PROVIDERS_KEY) ?? null);
      if (configured.length === 0) return undefined;
      // ⚠️ 只有**声明为 plugin 协议**的 provider 才走插件派发（2026-12-14 加固）。
      // 为什么：已知表会自动把渠道名映射到第三方插件 id（`minimax` → `minimax-code`），
      // 若用户只是「装了插件但还没切」——原生 `minimax` 行仍是 protocol=minimax ——
      // 自动认领会把面板的额度/目录/签到悄悄切到插件路径（凭据还在原生 id 下，
      // 结果是「本来能显示的额度变成空」）。协议就是切换开关，别再猜。
      if ((registry.getProvider(provider)?.protocol ?? "").toLowerCase() !== "plugin") return undefined;
      const binding = bindingForProviderId(provider, configured, channelPlugin.get(provider)?.());
      if (binding === undefined) return undefined;
      // 插件没加载成功（配置错/加载抛错）→ 回落原生，绝不把渠道搞失效。
      if (pluginHost.hooksOf(binding.pluginProvider) === undefined) return undefined;
      return binding;
    } catch {
      return undefined;
    }
  };

  const resolveUpstream = buildResolveUpstream({
    scheduler,
    router,
    registry,
    vault,
    // ⚠️ **额度就绪门**(2026-12-12 修):请求路径必须在 `router.plan()` 之前等
    // 额度刷新完成,否则重启后的第一次调度用的是**空快照** —— 到期键全并列,
    // `due-first` 退化成「按 members 数组序」。实测重启后第一条请求选中 codearts
    // (配置序第 8、积分已耗尽返回 400),而不是到期最近的 sensenova。
    //
    // 为什么用惰性间接:这个门由插件入口在造好之后经 `attachQuotaGate` 注入
    // (`runtime.awaitQuota`),而 `resolveUpstream` 在这里就构造完了 —— 直接捕获
    // 当时的值会永远是 undefined。所以每次请求现读一次 `runtime.awaitQuota`。
    awaitQuota: async () => {
      await runtime.awaitQuota?.();
    },
    pluginHooksOf: (provider) => pluginHost.hooksOf(provider),
    pluginAccountOf: (provider, secret) => pluginHost.accountOf(provider, secret),
    pluginModelMapOf: (provider) => pluginHost.modelMapOf(provider),
    // 插件线族（2026-12-13 用户定案「接大量渠道」）：让 anthropic/responses 方言的
    // 插件也能走对 body/URL/流解析。非插件 provider 返回 undefined → 既有路径。
    pluginFamilyOf: (provider) => pluginHost.familyOf(provider),
    // 逐模型方言（2026-12-13 缺口 B）：workbuddy 插件把 Claude 系列挂 Anthropic
    // Messages、其余模型走 chat，并在 models[<id>].provider.npm 逐模型声明。
    // 只按 provider 选 → Claude 模型被发去 /chat/completions（上游 500）。
    pluginModelFamilyOf: (provider, model) => pluginHost.familyOfModel(provider, model),
    /**
     * 渠道 → 插件绑定（2026-12-14，channel 试点派发点）。
     *
     * 顺序（与 core/plugin-protocol/channel-binding.ts 的文档一致）：
     *   显式绑定（渠道行 `plugin`）→ provider id 本身即插件 id → 已知表自动认领。
     * **插件必须真的加载成功**，否则返回 undefined → 面板/网关回落原生路径
     * （「装了个坏插件」不该把还能用的生产渠道搞失效）。
     */
    pluginChannelOf,
    routes: () => rerouteSettingsFrom((key) => settingOf(db, key)),
    // 逻辑模型级输出上限(成员链最小值)—— `max_tokens` 钳制要用。
    // 唯一真源 = db(不读 registry:面板删掉的模型不该还参与钳制)。
    logicalOutputCap: (logicalName: string): number | null => {
      const row = db.logicalModel.get(logicalName);
      if (!row) return null;
      const members = parseMembers(row.members);
      if (members.length === 0) return null;
      const caps: number[] = [];
      for (const m of members) {
        const dbRow = db.realModel.get(m.provider, m.model);
        const rdef = registry.getRealModel(m.provider, m.model);
        const cap = dbRow?.max_output_tokens ?? rdef?.maxOutputTokens ?? null;
        if (cap === null || cap === undefined) return null; // 任一成员缺失 → 不放大上限
        caps.push(cap);
      }
      return caps.length > 0 ? Math.min(...caps) : null;
    },
    // 思考强度能力表(三态:NULL 不拦 / [] 一律不发 / [...] 钳制)。
    reasoningEffortsOf: (provider, model) =>
      parseEfforts(db.realModel.get(provider, model)?.supported_reasoning_efforts),
    reasoningAllowsOffOf: (provider, model) =>
      parseAllowsOff(db.realModel.get(provider, model)?.reasoning_allows_off),
    // 上游拒了 reasoning_effort → 丢参重试成功 ⇒ 写明「该模型不支持思考档位」。
    //
    // ⚠️ 写 `[]` 而不是 NULL(2026-11-08):NULL 只是「上游没给表」,将来上游
    // 补上档位表就会重新发送;`[]` 是确定的「不支持」,既不发也不用再学。
    onReasoningEffortLearned: (provider, model) => {
      try {
        db.realModel.update({ provider, model, supported_reasoning_efforts: "[]" });
      } catch (err) {
        console.error("[as-one] 记录思考强度不支持失败:", err);
      }
    },
    // 连接超时(秒)= 设置项 `real.wait_budget_s`;0 = 不设超时;坏值回退 60。
    requestTimeoutMs: () => numSetting(db, "real.wait_budget_s", 60),
    // (fast.first_token_timeout_ms 首字停滞跳号注入已随 fast-due-first 于
    //  2026-12-12 一并移除;用户定案「first_token_timeout_ms 也删除」。)
    // 重试策略(次数上限 + 退避 + 可重试白名单);一次读齐,请求内前后一致。
    retryPolicy: (abstract: boolean) =>
      RetryPolicy.of(
        {
          getSetting: (key: string) => settingOf(db, key),
          setSetting: (key: string, value: string | null) => {
            db.setting.set(key, value);
          },
        },
        { abstract },
      ),
    // 每供应商重试/冷却策略(retry.provider_policies,2026-12-15 接线):
    // 网关在请求开头读一次(请求内前后一致)。解析器对坏条目只跳过 + warn,
    // 不抛 —— 配置写错不能拖垮请求路径。
    providerRetryPolicies: () =>
      providerRetryPolicies({
        getSetting: (key: string) => settingOf(db, key),
        setSetting: (key: string, value: string | null) => {
          db.setting.set(key, value);
        },
      }),
    // 🔧 预算策略(2026-12-17 精简重试策略后只剩上游 Retry-After 封顶一项;
    // 原先的 maxFailoverAttempts / rateLimitMaxSameEndpointRetries /
    // logicalSwitchDelayS 三个设置项已按用户定案移除 —— 库里残留键不再读取,
    // 沿用 fast.* 先例:读不到即等价不存在)。
    // 网关在请求开头读一次(请求内前后一致,与 retryPolicy 同款理由)。
    //
    // ⚠️ **缺省值必须与 `gateway-upstream.ts` 的 DEFAULT_FAILOVER_LIMITS 逐字一致**
    // (86400)—— 零配置时两者相等 ⇒ 行为逐字不变(见 test/policy-settings.test.ts)。
    // ⚠️ 2026-12-17 起面板按**小时**编辑该值,注入仍是秒(maxHonoredRetryAfterSeconds
    // 里 ×3600 + 库内旧秒值的一次性迁移),下游语义逐字不变。
    failoverLimits: () => ({
      maxHonoredRetryAfterS: maxHonoredRetryAfterSeconds(db),
    }),
    // ⚠️ **凭据类失败 → 后台换 key**(用户 m16528)。这里是**不阻塞**的:换 key
    //    要登录 + 建 key + 等 IAM 传播(实测 ~8s),原地等会把这次请求的 TTFT
    //    硬拖 8 秒起跳;换档去别的账号**立刻**能试。冷却照常落(按
    //    `scheduler.cooldown_overrides` 里的 sensenova 设置值),后台修好 + 冷却
    //    到期 ⇒ 下一跳即用新 key。
    //    自愈实现由 `setSensenovaKeyRepair` 后挂(面板构造完才有)。
    onSensenovaKeyInvalid: (username) => {
      const repair = sensenovaKeyRepair;
      if (!repair) return; // 面板还没构造完就收到 auth 失败 → 跳过自愈
      void repair(username, "上游返回 401/403:API key 无效或已被回收")
        .then((r) => {
          console.warn(
            `[as-one] [sensenova] key 自愈 ${r.ok ? "完成" : "未成功"}(${username}):${r.message}`,
          );
          if (!r.ok) return;
          // 修好了 → 清掉这个账号名下的冷却:凭据已经换新,还按旧冷却挡着只会
          // 让用户多等一轮。下次若新 key 仍不灵,会重新落冷却。
          try {
            router.thawAccount("sensenova", username);
          } catch {
            /* 解冻失败不影响请求路径 */
          }
        })
        .catch((err: unknown) => {
          console.error(
            `[as-one] [sensenova] key 自愈异常(${username}):${err instanceof Error ? err.message : String(err)}`,
          );
        });
    },
    // A1:WorkBuddy 账号级最小请求间隔(网关在 commit 之前等,见 AccountThrottle)。
    // ⚠️ 2026-12-14:workbuddy 已插件化,首用自检(A4)随原生路径删除 ——
    // workbuddySelfCheck 不再注入(插件路径不经过 preparePeer 的原生分支)。
    workbuddyThrottle: async (username: string, signal?: AbortSignal) => {
      await workbuddyThrottle.acquire(accountThrottleKey("workbuddy", username), signal);
    },
    // ⚠️ **trae 凭据提前吊销 → 后台一次性续期**(2026-12-06 用户定案)。
    // 与 sensenova 同一姿态:**不阻塞**(`.catch` 吞掉,只记一条 warn):这一次
    // 请求照常落冷却、照常换档,续期在后台跑完,成功时把这个账号的冷却解掉 ——
    // 下一跳即用新 token。原地等会把 TTFT 硬拖一次 ExchangeToken 的时间,而
    // 直连单账号 trae 的尝试预算常常只有 1 次(gateway-upstream.ts:703),
    // 「等完再重发」根本用不上(详见 panel/trae-renew.ts 的文件头)。
    onTraeAuthExpired: (username) => {
      void renewTraeAccount({ vault, provider: "trae", username })
        .then((r) => {
          // `null` = 库里没有 refresh_token:没有的东西刷不出来,按原 401 报错即可
          // (trae-renew 内部已记日志,这里不重复刷屏)。
          if (r === null) return;
          console.warn(`[as-one] [trae] 凭据续期完成(${username}),已解冻该账号`);
          // 凭据已经换新 → 清掉这个账号名下的冷却,别让用户白等一轮。
          // 下次若新 token 仍不灵,会重新落冷却。
          try {
            router.thawAccount("trae", username);
          } catch {
            /* 解冻失败不影响请求路径 */
          }
        })
        .catch((err: unknown) => {
          // 失败原因里已含「5 分钟内不再重试」或「需重新登录」的指引(见
          // panel/trae-renew.ts 的 describeFailure),这里原样记一条就够。
          console.warn(
            `[as-one] [trae] 凭据续期未成功(${username}):${err instanceof Error ? err.message : String(err)}`,
          );
        });
    },
  });

  const runtime: AsOneRuntime = {
    dataDir,
    dbPath,
    logDir,
    db,
    registry,
    vault,
    repo,
    scheduler,
    router,
    ledger: router.ledger,
    health: router.health,
    keyProvider,
    accountOverlay,
    setAccountEnabled,
    /**
     * 插件登录能力（2026-12-13）：形状与 `PanelContext.pluginAuth` 一致，
     * panel-host 直接转发。返回值类型的精确性由 panel 包收窄，这里只做搬运。
     */
    pluginAuth: {
      pluginMethods: (providerId) => pluginLoginHost.pluginMethods(providerId),
      pluginLogin: (providerId, methodIndex, inputs) =>
        pluginLoginHost.pluginLogin(providerId, methodIndex, inputs),
      pluginLoginCallback: (sessionId, code) => pluginLoginHost.pluginLoginCallback(sessionId, code),
      pluginLoginCancel: (sessionId) => pluginLoginHost.pluginLoginCancel(sessionId),
      pluginLoginStatus: (sessionId) => pluginLoginHost.pluginLoginStatus(sessionId),
      // 可选账号参数（task-24，2026-12-14）：面板可指定用哪条凭据（secret 或
      // username）—— 首条死号不再堵死整条渠道。不传维持 rows[0] 旧口径。
      pluginModels: (providerId, account) => pluginLoginHost.pluginModels(providerId, account),
      /** 额度窗口（L2）：面板链路，走插件的 auth.usage 钩子。可选账号参数同上。 */
      pluginUsage: (providerId, account) => pluginLoginHost.pluginUsage(providerId, account),
      /** 动作按钮（L3）：走插件的 auth.action 钩子，只回 message。可选账号参数同上。 */
      pluginAction: (providerId, actionId, account) =>
        pluginLoginHost.pluginAction(providerId, actionId, account),
      /**
       * 账号清单（task-24，2026-12-14）：列该 provider 全部凭据行 + 状态，
       * 死号不再隐身（trae-cn 事故里它只能靠删行数据手术才能救活）。
       * 不打上游，纯本地 vault 读。
       */
      pluginAccounts: (providerId) => pluginLoginHost.pluginAccounts(providerId),
      /**
       * 签到（2026-12-14）：走插件的 auth.checkin 钩子。
       * 插件渠道 protocol 恒为 `"plugin"`，`checkinSupported(protocol)` 恒 false ——
       * 没有这条，插件明明有签到钩子也会被面板判成「不支持签到」。
       */
      pluginCheckin: (providerId, claim, account) =>
        pluginLoginHost.pluginCheckin(providerId, claim, account),
      /**
       * 插件重载（2026-12-13）：配置写在 setting 表，但 createPluginHost 只在
       * setupAsOne 跑一次 —— 没有这个入口，改完 plugin.providers 不重启进程就
       * 永远读不到（实测「插件已装好却一直报未加载」）。
       */
      pluginReload: async () => {
        try {
          const r = await pluginHost.reload();
          return { ok: true, loaded: r.loaded, failed: r.failed };
        } catch (err) {
          return { ok: false, error: err instanceof Error ? err.message : String(err) };
        }
      },
    },
    /** 渠道开关判定(只认 DSH 子组件 live 值;见 `channelEnabledOf`)。 */
    isChannelEnabled: channelEnabledOf,
    setChannelLive,
    /**
     * 渠道 → 插件绑定(2026-12-14):面板的额度/目录/签到三处派发点按它决定走
     * 插件还是原生。未绑定/插件未加载 → undefined → 原生路径(行为逐字不变)。
     */
    pluginChannelOf,
    /**
     * 手动清空渠道模型目录(真删库,运维/面板入口)—— 2026-12-07 修正定案后
     * **不再**由行卸载调用:卸载只注销 live 源,目录改走 maskedSnapshot 屏蔽。
     * 详见 purgeChannelCatalog 的边界注释。
     */
    purgeChannelCatalog,
    getSetting: (key: string) => settingOf(db, key),
    secretPresence,
    syncRegistry,
    resolveUpstream,
    /**
     * /v1/models 清单:凭据在场 × **渠道启用**(用户 m11109 定案)。
     * 渠道关闭后其真实模型不再出现在对外清单里 —— 选路也进不去,清单没意义。
     */
    listModels: async () => {
      const withCreds = await providersWithCredentials(registry, vault);
      const live = new Set<string>();
      for (const p of withCreds) {
        if (channelEnabledOf(p)) live.add(p);
      }
      return listModelEntries(registry, db, live);
    },
    /**
     * 运行期单模型解析(**不过滤 hidden**)—— 与 GUI 清单分离。
     * 压缩组件直连隐藏成员(如 maas/spark-x2.6-4b)必须能解析,否则 404。
     * 见 `resolveModelEntry` 注释(2026-11-21 web profile 实测修复)。
     */
    resolveModelEntry: (id: string) => resolveModelEntry(registry, db, id),
    onRequestDone,
    onRequestAttemptFailure,
    startedAtMs,
    setSensenovaKeyRepair(fn) {
      sensenovaKeyRepair = fn;
    },
    /**
     * 挂在运行时上的「额度就绪门」（由插件入口注入，见 AsOneRuntime.awaitQuota）。
     *
     * 这里刻意用可变槽而不是构造参数：WarmupGate 依赖 panel host，而 panel host
     * 又依赖本函数返回的 runtime —— 有循环，只能后挂。
     */
    awaitQuota: undefined as (() => Promise<void>) | undefined,
    notifyModelsUpdated: undefined as ((provider: string) => void) | undefined,
    botChannel: undefined as { listBotTargets(): Promise<BotTargetsResult> } | undefined,
    botIdentity: undefined as
      | { refresh(): Promise<{ ok: boolean; refreshed: number; failed: number }> }
      | undefined,
    attachQuotaGate(gate) {
      if (gate === null) {
        runtime.awaitQuota = undefined;
        return;
      }
      runtime.awaitQuota = async () => {
        try {
          await gate.wait();
        } catch {
          // 门内部已处理失败（放行 + 记降级）；这里再兜一层，
          // 绝不让「刷新失败」升级成「请求失败」。
        }
      };
    },
    dispose() {
      setRequestLogJanitor(null); // 先摘清理器:面板保存设置后不该再触发已卸载的清理
      try {
        requestLogWriter.close(); // 句柄收尾(atexit 同款;此前从未调用过,fd 会攒着)
      } catch {
        /* 句柄关闭失败不影响进程退出 */
      }
      try {
        sensenovaPoolConnector.setAccounts([]);
      } catch {
        /* 池收尾失败不影响进程退出 */
      }
      vault.close();
      registry.close();
      db.close();
    },
  };
  return runtime;
}

/** 供测试/装配复用:把内容档位设定读成 `ContentMode`。 */
export type { ContentMode };
