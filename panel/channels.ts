/**
 * 渠道面板域 —— 从 assembly.ts 的 createPanel 闭包拆出(重构第五刀)。
 *
 * 职责:渠道页(Trae / WorkBuddy / SenseNova 的目录与额度)整条读链 + 仪表盘:
 *   - 自动采纳(trae 本机登录态)、签到(claim/status)
 *   - 刷新(单账号 / 全通道)与刷新账本
 *   - 上游模型目录拉取(冷却 + 单飞 + 落库)与额度探针(冷却 + 单飞)
 *   - 17 个渠道面板方法 + 客户端路径探测(safeExists / probeClientPath)
 *     已拆到 assembly-channels-methods.ts(createChannelsMethods,第十一刀)
 *
 * 两处边界:
 *   - 三个域外闭包(`realModelMap` / `modelViewOf` / `stripMemberFromLogicalModels`)
 *     被别的域(逻辑模型 / 模型总览)共用,留在 createPanel,经 deps 传入。
 *   - 进程级共享状态(`chQuotaCache` 等)在本文件模块级 —— 网关侧
 *     `AppSchedulerRepo.quotaSnapshot` 要读同一份(`chQuotaTableForScheduler`),
 *     所以它必须随本文件导出,而不能留在 createPanel 里。
 */

import { parsePriorityList, prioritizeCheckinAccounts, TRAE_PRIORITY_SETTING_KEY } from "./checkin-order.js";
import { traeDerivedCheckinDeviceOf } from "./trae-checkin-device.js";
import { existsSync } from "node:fs";
import { join } from "node:path";

import {
  catalog_supported,
  fetch_catalog,
  type CatalogAccountInput,
  type CatalogEntry,
  type CatalogResult,
} from "@as-one/core/src/collector/catalog.js";
import {
  probe_trae_quota,
  probe_workbuddy_quota,
} from "@as-one/core/src/collector/quota.js";
import type {
  QuotaAccountInput,
  QuotaSnapshot,
} from "@as-one/core/src/collector/quota.js";
import type { QuotaSnapshot as SchedulerQuotaSnapshot } from "@as-one/core/src/scheduler/types.js";
// 运行期额度快照的**唯一存储**（2026-11-18 用户定案：数据唯一，只经 datahub 读写）。
import { quotaHub, type QuotaHub } from "@as-one/core/src/datahub/index.js";
import {
  checkinSupported,
  CheckinRegionError,
  CheckinCredentialError,
  traeCheckinStatus,
  traeCheckinClaim,
  wbCheckinStatus,
  wbCheckinClaim,
  wbRegionOf as checkinWbRegionOf,
} from "@as-one/core/src/connectors/checkin.js";
import { traeClaimMessageOf, traeClaimStatusOf } from "./trae-claim-status.js";
import { MINIMAX_QUOTA_TIMEOUT_MS } from "@as-one/core/src/collector/quota.js";
import {
  minimaxSigninClaim,
  minimaxSigninStatus,
} from "@as-one/core/src/connectors/minimax-signin.js";
import { minimaxAccountFor } from "./minimax-renew.js";
import { expiresAtSecOfMs } from "./adopt-fields.js";
import {
  CODEARTS_IDE_CONFLICT_CODE,
  codeartsIdeCheckin,
} from "@as-one/core/src/connectors/codearts-ide.js";
import { markCodeartsCheckin } from "@as-one/core/src/connectors/codearts-checkin-store.js";
import { astudioCheckin } from "@as-one/core/src/connectors/astudio-usage.js";
import { markAstudioCheckin } from "@as-one/core/src/connectors/astudio-checkin-store.js";
import { panelClaimedToday, panelTodayPoints } from "@as-one/core/src/connectors/minimax-wire.js";
import { discoverTraeAccounts } from "@as-one/core/src/connectors/discover.js";
import {
  credentialKey,
  expiresAtOf,
  needsRefresh,
  fingerprint,
} from "@as-one/core/src/config/credentials.js";
import type { Credential } from "@as-one/core/src/config/types.js";
import { parseModelEntries } from "@as-one/core/src/gateway/model-catalog.js";
import { wallNow } from "@as-one/core/src/scheduler/engine.js";
// ⚠️ 只取这个**模块级纯函数**(不取 createSensenovaDomain):sensenova.ts 不反向
// import channels.ts,方向是单向的,不会成环。它读的是模块级 snRatioCache。
import { snPoolRatiosTable } from "./sensenova.js";
import {
  REFRESH_MARGIN_S,
  refreshSupported,
  refreshTraeToken,
  refreshWorkbuddyToken,
  refreshMinimaxToken,
  strOf,
} from "./refresh.js";
import type { RefreshOutcome } from "./refresh.js";
import { fpOf, splitRef } from "./utils.js";
import type {
  ApiResult,
  AutoRefreshInfo,
  CatalogModel,
  ChannelAccount,
  ChannelCheckin,
  ChannelCredits,
  ChannelModelPatch,
  ChannelModelSpec,
  ChannelRefreshStatus,
  ClientPathRow,
  ClientPathsResult,
  DiscoverChannelResult,
  ProviderPage,
  QuotaRead,
  RefreshAccountRow,
} from "./types.js";
import type { ModelView } from "./modelview.js";
import type { PanelContext } from "./context.js";
import {
  createChannelsMethods,
} from "./channels-methods.js";
import type {
  CheckinClaimRow,
  CheckinInputAccount,
} from "./channels-methods.js";
import { createChannelsSyncDomain } from "./channels-sync.js";

/** createPanel 需要传给渠道域的闭包(留在 createPanel,被别的域共用)。 */
export interface ChannelsDomainDeps {
  /** 注册表投影(provider → Map<"provider/model", ModelView>)。 */
  realModelMap: (pid?: string) => Map<string, ModelView>;
  /** 单模型查找。 */
  modelViewOf: (provider: string, model: string) => ModelView | undefined;
  /** 从所有逻辑模型 members 里摘掉某个真实模型,返回摘掉的条数。 */
  stripMemberFromLogicalModels: (targetRealModelId: string) => number;
}

/** 领域产物:17 个面板方法 + 被别的域引用的闭包/共享缓存。 */
export interface ChannelsDomain {
  /** 账户 + 密钥在场(**同步版**,读装配时那份快照)。 */
  accountsWithKeySync: (pid: string) => Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }>;
  /** 账户 + 密钥在场(打 vault)。 */
  accountsWithKey: (pid: string) => Promise<Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }>>;
  /** 上游目录 ∪ 已登记(渠道页口径)。sensenova 域的 getSensenovaModels 用它。 */
  mergedChannelModels: (pid: string) => CatalogModel[];
  /** 目录内存缓存(账号 → 结果)。sensenova 域 peeking 用。 */
  chCatalogCache: Map<string, { fetchedAtMs: number; result: CatalogResult }>;
  /** 额度内存快照(credentialKey → {fetchedAtMs, snapshot});渠道页卡头聚合读它。 */
  chQuotaCache: QuotaHub;
  /**
   * 回填 sensenova 的额度探针(2026-12-12)。
   *
   * 必须在 `createSensenovaDomain` 之后调用一次:sensenova 的探针(控制台
   * pool-usage + JWT 续期)实现就在那个域里,而它在渠道域之后创建。
   * 不回填 → `chQuotaFetch("sensenova", ...)` 恒返回 null,`syncAllQuota`
   * 刷不到它,重启后 due-first 把 sensenova 沉底(实测第一条请求打到积分
   * 已耗尽的 codearts 吃 400)。
   */
  setSensenovaQuotaProbe: (fn: (username: string) => Promise<QuotaSnapshot | null>) => void;
  /** 目录冷却闸门(账号 → 上次拉取时刻)。 */
  chCatalogGate: Map<string, number>;
  /** 拉上游模型目录(带冷却/单飞)。 */
  chAwaitCatalog: (pid: string, username: string, force?: boolean) => Promise<CatalogResult>;
  /** 目录落库(只更新不插入)。 */
  mergeCatalog: (pid: string, entries: CatalogEntry[], baseUrl: string | null, protocol: string) => number;
  /**
   * 某 provider 的全部凭据行（**含 `enabled`**）—— 签到输入的同源字段。
   *
   * ⚠️ 2026-12-16 对外暴露：总览页签到卡（`panel/panel.ts` 的
   * `pluginCheckinRowOf`）要逐账号查插件签到状态（用户报「wb 为什么没有
   * 多账号签到」），它必须与渠道页明细用**同一份账号列表**（含启用状态，
   * 停用死号不进分母）—— 各读一份必然口径漂移。
   */
  checkinAccountsOf: (pid: string) => Promise<CheckinInputAccount[]>;
  methods: {
    fetchModels(
      id: string,
      force?: boolean,
      decl?: { baseUrl?: string | null; protocol?: string | null } | null,
    ): Promise<ApiResult>;
    setChannelModels(provider: string, models: ChannelModelSpec[]): Promise<ApiResult>;
    /**
     * 单行实时保存(用户 2026-10-31 定案:四页删掉保存按钮,勾选/改格即落库)。
     *
     * ⚠️ 与 `setChannelModels` 的**整批替换**语义不同:整批是「清单外 = 删行」,
     * 一次只提交一行时那样做会把其余所有模型全删掉。所以这里按 (provider, model)
     * 单行 upsert;`patch.exposed === false` 才删这一行。
     */
    setChannelModel(provider: string, patch: ChannelModelPatch): Promise<ApiResult>;
    checkModel(provider: string, model: string): Promise<ApiResult>;
    checkModels(id?: string): Promise<ApiResult>;
    getQuota(): Promise<QuotaRead>;
    getProviderPage(provider: string, fresh?: boolean): Promise<ProviderPage>;
    getChannelAccounts(provider: string): Promise<ChannelAccount[]>;
    /**
     * 单渠道签到状态。
     *
     * `index` 给了就查**那一个账号**(2026-11-09:trae 概览改成逐账号查);
     * 没给则返回「代表账号」的状态(序号最小的带令牌账号)。
     */
    checkinStatus(provider: string, index?: number): Promise<ChannelCheckin>;
    checkinClaim(provider: string, confirm: boolean, index?: number): Promise<ApiResult>;
    refreshStatus(provider: string): Promise<ChannelRefreshStatus>;
    refreshRun(provider: string, confirm: boolean, index?: number): Promise<ApiResult>;
    syncChannel(provider: string, force?: boolean): Promise<ApiResult>;
    /**
     * **只刷新额度/积分**(2026-11-07 拆分语义):打开渠道页/点「刷新」走这条,
     * 不拉模型目录、不签到。
     */
    syncChannelQuota(provider: string, force?: boolean): Promise<ApiResult>;
    /**
     * **只拉模型目录**(2026-11-07 拆分语义):展开渠道卡片时才调,不刷额度、不签到。
     */
    syncChannelCatalog(provider: string, force?: boolean): Promise<ApiResult>;
    /** **批量只刷额度**(打开渠道页入口);不拉目录、不签到。 */
    syncAllQuota(force?: boolean): Promise<ApiResult>;
    getClientPaths(): Promise<ClientPathsResult>;
    saveClientPath(channel: string, path: string): Promise<ApiResult>;
    detectClientPath(channel: string): Promise<ApiResult>;
    discoverChannelAccounts(provider: string): Promise<DiscoverChannelResult>;
    adoptChannelAccount(
      provider: string,
      username: string,
      token: string,
      region?: string,
      /** 发现阶段的身份字段(device_id/user_id/edition…),整包写进 raw。 */
      extra?: Record<string, unknown>,
      /** 显式 true 才覆盖「同名但 user_id 不同」的已有账号(2026-12-10 事故保护)。 */
      overwrite?: boolean,
    ): Promise<ApiResult>;
  };
  /**
   * 自动刷新 tick（用户 2026-12-02 定案：refresh 应该自动进行）。
   * panel.ts 用 setInterval 周期调用；内部单飞、失败只记日志。
   */
  autoRefreshTick: () => Promise<void>;
}

/** 错误转文案（panel.ts 里的 errTextOf 同款，渠道域自持一份避免跨域依赖）。 */
const errTextOf = (err: unknown): string =>
  err instanceof Error ? err.message : String(err);

// ⚠️ 2026-11-18 重构：运行期额度快照的**存储与投影**已统一到
// `@as-one/core/src/datahub`（`quotaHub`）。这里不再持有模块级 Map ——
// 历史教训就是「两处各存一份」导致面板显示了、调度没读到。
// `chQuotaCache` 这个名字保留为指向 hub 的**只读视图**，避免一次性改爆
// 50+ 调用点的键形状；写入口一律走 `quotaHub.set()`。
const chQuotaGate = new Map<string, number>();
const chQuotaInflight = new Map<string, Promise<QuotaSnapshot | null>>();

/**
 * 额度缓存的读写门面 —— 直接委托给 `quotaHub`。
 *
 * 保留 `Map` 的子集接口（get/set/delete/values/keys/size/clear）是为了让
 * `channels-sync.ts` / `channels-methods.ts` / `panel.ts` 里那些
 * `.get(key)` / `.set(key, …)` 调用点**一行不改**就落到唯一存储上。
 * 新增代码请直接用 `quotaHub`，别再加门面。
 */
/**
 * 额度缓存 —— **直接就是 `quotaHub` 本身**（2026-11-18 重构：数据唯一）。
 *
 * 不再有第二份存储、也不再有门面对象：`channels-sync.ts` / `channels-methods.ts`
 * / `panel.ts` 里的 `.get(key)` / `.set(key, …)` 直接落在唯一那份 Map 上。
 * 新代码请直接用 `quotaHub`。
 */
export const chQuotaCache: QuotaHub = quotaHub;

/**
 * 凭据变更后失效某账号的额度缓存 + 冷却闸门（登录成功通知的落点，2026-12-19）。
 *
 * 为什么必须有：登录成功后凭据已换新，`chQuotaCache` 里还是登录前的旧
 * QuotaSnapshot（含旧 error，例如「该账号的 refresh_token 已被上游作废」），
 * 而 `chMaybeFetchQuota` 的冷却闸（`external_refresh.interval_hours`，默认 24h）
 * 会挡住随后的自动重探 ⇒ 页面/调度一直读旧值（用户报「登录成功后剩余积分
 * 不更新」，实测 `channelOverview` 的 fetchedAtMs 停在登录前的老快照）。
 * 凭据是唯一真源，缓存是派生状态 —— 凭据一变，派生状态必须跟着失效。
 *
 * 三个 Map 一起清，各自的理由：
 * - `chQuotaCache`（quotaHub）：读者（卡头/内嵌页/调度）立刻不再看到旧值；
 * - `chQuotaGate`：随后 interval_hours 内的自动刷新不再被旧时刻挡住；
 * - `chQuotaInflight`：若旧凭据的探测还在途，不清的话随后的非 force 读会
 *   await 一份用旧凭据探来的结果。
 *
 * ⚠️ 只删这一账号的键 —— 同渠道其它账号的快照不受影响（重登只换了一个号）。
 * 失效后由调用方（宿主半）触发一次 force 重探回写新快照。
 */
export function invalidateQuotaCacheOf(provider: string, username: string): void {
  const key = credentialKey(provider, username);
  chQuotaCache.delete(key);
  chQuotaGate.delete(key);
  chQuotaInflight.delete(key);
}

/**
 * 运行期额度快照表(按 `provider/username` 索引)→ 调度器 due-first 的 T3 排序键。
 *
 * ⚠️ 为什么要有这一步:due-first 的 T3 消耗档按**到期时间**升序排,
 * trae/workbuddy 的到期时间是探针**实时读**出来的(`probe_*_quota` 的
 * expires_at),配置里没有;`AppSchedulerRepo.quotas()` 原先恒返回 `{}`,
 * 于是 `_expiryOf()` 两个来源全空 → 成员 expiry 全是 null → 排序键完全
 * 并列 → 只能按 members 数组序选(用户实测:永远走 trae 不走 workbuddy)。
 *
 * key 形状天然同构:这里 `credentialKey(p,u)` = `"p/u"`,调度侧
 * `quotaKey(row)` = `cred[0]/cred[1]`(credential_key 元组)。取
 * `snapshot.credentialKey` 而不是 Map 的键,保证与 QuotaSnapshot 自带字段一致。
 *
 * ⚠️ 类型:collector 的 `QuotaSnapshot` 用 `number | null` 表示「没读到」,
 * 调度器的同名接口用 `?: number`(缺省)。null 在调度侧等同于「没有」,
 * 所以这里做一次收敛:`null` → 不写该字段。不转的话
 * `Record<string, collector.QuotaSnapshot>` 赋不进
 * `Record<string, scheduler.QuotaSnapshot>`(TS2416)。
 *
 * ⚠️ 定义在模块顶层而不是 `createPanel` 里:`assemble()` 构造 AppSchedulerRepo
 * (第 877 行的 `quotaSnapshot` 注入)比 createPanel 早,够不到后者内部的作用域。
 */
/**
 * 渠道额度缓存 → 调度器的额度表。
 *
 * ⚠️ 2026-11-18 重构：**投影逻辑已搬进 `quotaHub.table()`**，这里只做委托。
 * 原先这段代码在 panel 包里手工拼三张表（逐账号 / provider 聚合 / sensenova 比例），
 * 等于让「调度」反向依赖「面板」。现在存储与投影都在 `core/datahub`，
 * 这个函数保留只为兼容既有调用点，新代码请直接用 `quotaHub.table()`。
 */
export function chQuotaTableForScheduler(): Record<string, SchedulerQuotaSnapshot> {
  return quotaHub.table();
}

/** provider 级额度聚合:到期取**最早**、积分/上限取**总和**。 */
export type { QuotaRollup } from "@as-one/core/src/datahub/index.js";

/**
 * 把逐账号额度快照折叠成 provider 级聚合。
 *
 * ⚠️ 2026-11-18 重构：实现已搬进 `core/datahub`（`quotaRollupOf`），这里只做
 * re-export，保持既有调用点可用。口径不变：到期取最早、积分取总和，
 * 有 error 的快照照样参与聚合（失败那轮不代表上一轮的真值作废）。
 */
export { quotaRollupOf } from "@as-one/core/src/datahub/index.js";

export function createChannelsDomain(
  ctx: PanelContext,
  deps: ChannelsDomainDeps,
): ChannelsDomain {
  // trae 自动采纳(traeAutoAdopt)的 TTL 状态:上次扫描时刻(ms)与上次结果文案。
  let lastTraeAdoptScanMs = 0;

  // 同步域(第十二刀):额度/目录/客户端路径探针 → assembly-channels-sync.ts
  //
  // ⚠️ `probeSensenovaQuota` 用**可变槽**回填(2026-12-12):sensenova 的探针在
  // `createSensenovaDomain` 里,而那个域在**本域之后**创建(它要用本域的目录缓存),
  // 直接传会拿到 undefined。所以先给一个转发的空壳,建好 snn 之后由
  // `setSensenovaQuotaProbe()` 填进来 —— 每次调用现读,不是捕获当时的值。
  let sensenovaQuotaProbe: ((username: string) => Promise<QuotaSnapshot | null>) | null = null;
  const chSync = createChannelsSyncDomain(ctx, {
    stripMemberFromLogicalModels: deps.stripMemberFromLogicalModels,
    chQuotaCache,
    chQuotaGate,
    chQuotaInflight,
    probeSensenovaQuota: async (username: string) => {
      if (sensenovaQuotaProbe === null) return null;
      return sensenovaQuotaProbe(username);
    },
  });
  /** 由 `createPanel` 在 sensenova 域建好之后回填(见上)。 */
  const setSensenovaQuotaProbe = (fn: (username: string) => Promise<QuotaSnapshot | null>): void => {
    sensenovaQuotaProbe = fn;
  };
  const {
    chQuotaCooldownMs,
    chQuotaFetch,
    catalogCooldownStateOf,
    chMaybeFetchQuota,
    chAwaitQuota,
    catalogAccountOf,
    chCatalogCache,
    chCatalogGate,
    chCatalogInflight,
    chCatalogFetch,
    chAwaitCatalog,
    catalogFetchedAt,
    catalogRows,
    catalogRowsOf,
    probeProviderModels,
    serializeReasoningEfforts,
    mergeCatalog,
    modelsSourceOf,
    chCreditsOf,
    safeExists,
    probeClientPath,
    getClientPathsImpl,
  } = chSync;

  let lastTraeAdoptMsg = "";


  /**
   * trae 计费/签到接口的身份门禁(实测,非猜测):只认**桌面版** storage.json
   * 签发的 JWT —— claims 里 `data.source === "refresh_token"`。CLI 版 token
   * 虽同 user_id、也能走 ExchangeToken 刷新,但打 `/pay/web_user_ent_usage`
   * 与 `/checkin_credits/status` 一律 401 code 1001
   * "We're sorry, but we are not able to authenticate you"。
   *
   * ⚠️ 这只是**必要不充分**条件:2026-10-22 实测,桌面版 token 也会被上游整体
   * 吊销(用户在 Trae 客户端重登过一次 → 旧会话整对失效,连 storage.json 里
   * 的 refreshToken 都变成 invalid)。所以采纳后还要真打一次计费接口自检,
   * 见 autoAdoptTrae 里的 traeTokenWorks。
   *
   * 所以自动采纳只收合格登录态;本机只有 CLI token 时不动库(留着还能聊天),
   * 但会在面板留一句说明,免得用户对着 401 莫名其妙。
   */
  const traeTokenBillingEligible = (token: string): boolean => {
    try {
      const seg = token.split(".")[1];
      if (!seg) return false;
      const payload = JSON.parse(Buffer.from(seg, "base64url").toString("utf8")) as {
        data?: { source?: unknown } | null;
      };
      return payload?.data?.source === "refresh_token";
    } catch {
      return false;
    }
  };

  // ── 3.1 sensenova 连接器账号池注入 ───────────────────────────────────────
  // 连接器层账号池(AccountPool):网关每次请求按
  // 「429 同号硬等 → 烧够 TPM 才换号 → 冷却按 (账号,模型) 分格」挑账号。
  // 池是进程内运行态(不可序列化),凭据以库为唯一真源 —— 所以这里只在
  // 启动时播种一次,后续凭据变化由 syncSensenovaPool() 增量对齐。

  /**
   * 采纳前自检:拿候选 token 真打一次计费接口。401/鉴权失败 → 这个登录态
   * 已被上游拒绝(吊销/风控),写进库只会让用户对着 401 莫名其妙,不如不采纳
   * 并提示去 Trae 客户端重新登录。
   *
   * 只对**桌面版**候选跑这一步(CLI 已知不合格,省一次请求);网络抖动等
   * 非鉴权错误一律放过(不能因为一次超时就把好凭据拒了)。
   */
  const traeTokenWorks = async (token: string, extras: Record<string, unknown> | undefined): Promise<boolean> => {
    try {
      await probe_trae_quota({
        credentialKey: "trae-selfcheck",
        provider: "trae",
        username: "selfcheck",
        token,
        extras,
        region: "cn",
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      // 鉴权失败的特征:上游把 401 带在 200 响应体里(code 1001),probe 只在
      // HTTP >= 400 时抛错 —— 所以这里两种形态都要认。
      if (/HTTP 401|code["\s:]*1001|authenticate you/i.test(msg)) return false;
      return true; // 超时/网络/其他 → 不阻断采纳(下轮还能再试)
    }
  };

  /**
   * trae 自动采纳(m02117「自然是希望自动完成登录」)。
   *
   * ⚠️ 自动登录的边界(2026-12-10 身份优先修订):只在**库里有凭据、本机发现到
   * 同一 user_id 的登录态、且 token 与库里不同**时采纳。绝不按昵称覆盖 ——
   * 同名不同 user_id 只提示不动库(那是「自动发现」按钮自取用户名的活)。
   *
   * 调用点:getProviderPage / getChannelAccounts 每次读都跑一遍;开面板就会
   * 顺带对齐一次本机登录态(参考插件 #29 的 liveLogin 方案:「检测到本机登录态
   * 比存储的新 → 自动采用」,本实现直接自动写入而非提示一键切换)。
   */
  const autoAdoptTrae = async (pid: string): Promise<string> => {
    if (pid !== "trae") return "";
    // ⚠️ TTL 冷却:本机扫描是磁盘 IO(storage.json 解密),面板轮询/连点会
    // 高频触发 getProviderPage —— 30s 内只真扫一次,其余直接跳过。
    const nowMs = Date.now();
    if (nowMs - lastTraeAdoptScanMs < 30_000) return lastTraeAdoptMsg;
    lastTraeAdoptScanMs = nowMs;
    lastTraeAdoptMsg = ""; // 每轮重算:上一轮的「已采用/只有 CLI」结论过期就撤
    let adopted = 0;
    let rejectedAuth = 0; // 桌面版 token 但被上游拒绝(吊销/风控)的个数
    let nameCollisions = 0; // 同名不同 user_id:绝不采纳,只提示(2026-12-10 事故)
    try {
      const creds = await ctx.vault.list("trae").catch(() => []);
      if (creds.length === 0) return "";
      const found = discoverTraeAccounts();
      // 计费/签到门禁:只采纳桌面版登录态(CLI token 会 401)。一个本机账号
      // 可能同时被 CLI 与桌面版扫到,先按合格性排序 —— 桌面版永远优先,
      // CLI 只在没有任何桌面版登录态时才考虑(仍然不写库,只提示)。
      const ranked = [...found].sort((a, b) =>
        Number(traeTokenBillingEligible(b.token ?? "")) - Number(traeTokenBillingEligible(a.token ?? "")),
      );
      for (const acc of ranked) {
        if (!acc.token) continue;
        if (!traeTokenBillingEligible(acc.token)) {
          // CLI 版 token:计费/签到接口不认。不覆盖库里可能更好的凭据。
          continue;
        }
        // 本机登录态账号(CLI 的 username = user_id;桌面版 username = 昵称)。
        // ⚠️ 2026-12-10 用户事故定案:桌面版 username 是**昵称**,不是稳定身份。
        // 旧实现最后一项 `c.username === acc.username` 无条件按昵称兜底,把
        // 「本机 user_id=B、库里 bvbhu user_id=A」当成同一账号覆盖 —— 旧账号
        // 凭据被同名冲掉、refresh 也 401,不可恢复。现在**身份优先**:
        // - 本机 user_id 非空:只认 raw.uid/user_id 相同的行;
        // - 只有库里该行**没有** rawUid(历史脏数据)才退到昵称匹配;
        // - 「同名但 user_id 不同」绝不采纳,只提示。
        const uid = String(acc.user_id ?? acc.username ?? "");
        const rawUidOf = (c: { raw?: Record<string, unknown> }): string | null =>
          strOf(c.raw ?? {}, "uid") ?? strOf(c.raw ?? {}, "user_id");
        // 「同名不同号」检测:库里有同昵称、但 rawUid 明确且与本机 user_id 不同 →
        // 绝不采纳,只提示(旧实现就在这一步把旧账号凭据冲掉了)。
        const sameNameDiffUid =
          typeof acc.user_id === "string" && acc.user_id !== "" &&
          creds.some((c) => c.username === acc.username && rawUidOf(c) !== null && rawUidOf(c) !== acc.user_id);
        const match = creds.find((c) => {
          const rawUid = rawUidOf(c);
          // 身份优先:rawUid 与本机身份一致才算同一账号。
          if (uid !== "" && rawUid === uid) return true;
          // 只有库里该行根本没有 rawUid(历史脏数据)才退到同名兼容。
          // 同名但 rawUid 明确不同 → 上面已判为冲突,这里也不会命中。
          return rawUid === null && c.username === acc.username;
        });
        if (!match) {
          if (sameNameDiffUid) nameCollisions += 1;
          continue;
        }
        const secret = await ctx.vault.secret("trae", match.username);
        if (secret === acc.token) continue; // 已是最新
        // 采纳前自检:桌面版 token 也可能被上游整体吊销(2026-10-22 实测:
        // 用户在 Trae 客户端重登一次,旧会话 access+refresh 整对失效)。
        // 不写进库 —— 否则用户对着 401 莫名其妙,还不如留一句明确提示。
        const selfExtras: Record<string, unknown> = { ...(match.raw ?? {}) };
        if (acc.extra && typeof acc.extra === "object") {
          for (const [k, v] of Object.entries(acc.extra)) {
            if (v !== null && v !== undefined) selfExtras[k] = v;
          }
        }
        const selfOk = await traeTokenWorks(acc.token, selfExtras);
        if (!selfOk) {
          rejectedAuth += 1;
          continue;
        }
        // 采纳:镜像 adoptChannelAccount 的写库语义(secret + raw 合并)。
        const raw: Record<string, unknown> = {
          ...(match.raw ?? {}),
          source: "discover",
          adopted_at_ms: wallNow() * 1000,
          last_refresh: null,
        };
        if (acc.region) raw.region = acc.region;
        if (acc.edition) raw.edition = acc.edition;
        if (acc.host) raw.host = acc.host;
        if (acc.user_id) {
          raw.user_id = acc.user_id;
          raw.uid = acc.user_id;
        }
        if (acc.token_expires_at_ms) raw.token_expires_at_ms = acc.token_expires_at_ms;
        if (acc.extra && typeof acc.extra === "object") {
          for (const [k, v] of Object.entries(acc.extra)) {
            if (v !== null && v !== undefined) raw[k] = v;
          }
        }
        // 桌面版登录态带 refresh_token → 一并写 refreshSecret 列,刷新链路才完整。
        const refreshToken =
          acc.extra && typeof acc.extra === "object" && typeof acc.extra.refresh_token === "string"
            ? acc.extra.refresh_token
            : undefined;
        // ⚠️ 到期时间也必须显式写回（2026-12-06 修）：
        // `CredentialInput` 的语义是「给了就覆盖、没给就保留原值」，所以旧实现不传
        // `expiresAt` 时，陈旧列值会**一直留着**。而 `expiresAtOf()` 是**列优先**
        // （`core/config/credentials.ts:181`），列值一旦比真实到期晚，就盖住了真相：
        // `needsRefresh()` 恒 false → 自动续期永不触发 → 账号被上游提前吊销后只能
        // 等用户撞 401（本次 bvbhu 实例：列写 12-15、真实 token 12-06 已过期）。
        // 口径与 `adopt-fields.ts` 一致：discover 给毫秒，vault 要**秒**。
        // （共用 `expiresAtSecOfMs`，避免两条采纳路径各写一份折算逻辑。）
        const expiresAtSec = expiresAtSecOfMs(acc.token_expires_at_ms);
        await ctx.vault.put({
          provider: "trae",
          username: match.username,
          secret: acc.token,
          ...(refreshToken !== undefined ? { refreshSecret: refreshToken } : {}),
          // 拿不到到期时间时**不传**（保留库里原值），而不是写 null 清空。
          ...(expiresAtSec !== undefined ? { expiresAt: expiresAtSec } : {}),
          raw,
        });
        adopted += 1;
      }
      // 本机只有 CLI 版登录态(没有任何桌面版 storage.json 登录态)时,提醒一句
      // —— 否则用户会对着计费页的 401 一脸懵。
      const cliOnly = found.some((a) => a.token && !traeTokenBillingEligible(a.token)) &&
        !found.some((a) => a.token && traeTokenBillingEligible(a.token));
      if (adopted === 0 && cliOnly) {
        lastTraeAdoptMsg =
          "trae 计费/签到接口只认桌面版 Trae 登录态;本机当前只有 CLI token(无法用于额度与签到,聊天仍可用)—— 请在 Trae 桌面客户端登录";
      }
      // 桌面版 token 也被上游拒绝 → 明确说「重登」,不要留个空白让用户猜。
      if (adopted === 0 && rejectedAuth > 0) {
        lastTraeAdoptMsg =
          "本机 Trae 桌面版登录态已被上游拒绝(计费/签到接口返回认证失败)—— 请在 Trae 桌面客户端重新登录,登录后本页会自动采用新令牌";
      }
      // 同名不同号:库里昵称相同但 user_id 不同 —— 该账号绝不写库,给明确提示。
      // 安全提示优先于其它提示(CLI/rejectedAuth),事故账号不能被静默略过。
      if (nameCollisions > 0) {
        lastTraeAdoptMsg =
          "本机登录态与库里同名账号 user_id 不同（同名不同号），已跳过自动采纳；如需接入请用「自动发现」并自取用户名";
      }
    } catch {
      /* 自动采纳失败不影响读(下轮再试)。 */
    }
    if (adopted === 0) {
      return lastTraeAdoptMsg;
    }
    ctx.syncRegistry(); // 新凭据 = 新账户行,索引要跟上
    lastTraeAdoptMsg = `已自动采用本机最新登录态(trae,${adopted} 个账号)`;
    return lastTraeAdoptMsg;
  };

  /**
   * 某 provider 的账户(含密钥在场信息)——**同步版**。
   *
   * 装配时已一次性探测过各账号的密钥在场情况({@link secretPresence}),
   * 面板读数路径全是同步的(契约方法不是 async),所以这里读那份快照而不打 vault。
   */
  const accountsWithKeySync = (pid: string): Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }> => {
    const out: Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }> = [];
    for (const account of ctx.registry.listAccounts(pid)) {
      const [p, u] = splitRef(account.credentialRef);
      out.push({
        credentialRef: account.credentialRef,
        username: u,
        hasKey: ctx.secretPresence.get(`${p}/${u}`) ?? false,
        keyFp: null,
      });
    }
    return out;
  };

  /** 某 provider 的账户(含密钥在场信息)。 */
  const accountsWithKey = async (pid: string): Promise<Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }>> => {
    const out: Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }> = [];
    for (const account of ctx.registry.listAccounts(pid)) {
      const [p, u] = splitRef(account.credentialRef);
      const summary = await ctx.vault.describe(p, u);
      const secret = summary ? await ctx.vault.secret(p, u) : null;
      out.push({
        credentialRef: account.credentialRef,
        username: u,
        hasKey: summary !== null,
        keyFp: fpOf(secret),
      });
    }
    return out;
  };

  /** 某 provider 的 credential 行转 ChannelAccount[](来源 = credential 表)。 */
  const channelAccountsOf = async (pid: string): Promise<ChannelAccount[]> => {
    const creds = await ctx.vault.list(pid);
    const out: ChannelAccount[] = [];
    for (let i = 0; i < creds.length; i++) {
      const s = creds[i];
      const secret = await ctx.vault.secret(pid, s.username);
      const region = typeof s.raw?.region === "string" ? (s.raw.region as string) : null;
      out.push({
        index: i,
        // 左侧只写用户名(用户 2026-10-30 定案),完整键另存 —— 见 ChannelAccount 注释。
        label: s.username,
        credential_key: s.key,
        key_fp: fpOf(secret),
        region,
        source: "credential 表",
        token_expires_at_ms: s.expiresAt !== null ? Math.round(s.expiresAt * 1000) : null,
        refresh_expires_at_ms: null,
        last_refresh: null,
      });
    }
    return out;
  };

  // ── 渠道签到(CHECKIN_PROVIDERS = trae/workbuddy)──

  /** 签到计费基址:有则用(渠道页配置的 API 地址覆盖),无则交给 core 默认端点
   *  (trae → TRAE_PAY_BASE_CN,workbuddy → wbBillingBase(domain))。 */
  const checkinBaseOf = (pdef: { baseUrl?: string | null } | null): string | null => {
    if (!pdef) return null;
    const base = pdef.baseUrl?.trim().replace(/\/+$/, "");
    return base && base.length > 0 ? base : null;
  };

  /** raw 里某个字符串字段(trim 后非空才取)。 */
  const rawStrOf = (raw: Record<string, unknown>, key: string): string | null => {
    const v = raw[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  };


  /** 某 provider 的全部凭据行 → 签到输入(同源字段)。 */
  const checkinAccountsOf = async (pid: string): Promise<CheckinInputAccount[]> => {
    const creds = await ctx.vault.list(pid);
    const out: CheckinInputAccount[] = [];
    for (let i = 0; i < creds.length; i++) {
      const s = creds[i];
      const raw = s.raw ?? {};
      // 2026-12-02:带上启用状态 —— 停用的死凭据(如被上游作废的旧 WorkBuddy 令牌)
      // 还留在 vault 里,签到选择器要靠它把「代表账号」和批量目标避开。
      const accCfg = ctx.registry.getAccount(`${pid}/${s.username}`);
      out.push({
        index: i,
        username: s.username,
        token: await ctx.vault.secret(pid, s.username),
        enabled: accCfg !== null ? (ctx.accountOverlay.get(accCfg.credentialRef) ?? accCfg.enabled) : true,
        region: rawStrOf(raw, "region"),
        domain: rawStrOf(raw, "domain"),
        uid: rawStrOf(raw, "uid") ?? rawStrOf(raw, "user_id"),
        enterprise_id: rawStrOf(raw, "enterprise_id"),
        extra: raw,
      });
    }
    // trae 的签到积分按**设备**发：第一个签上的账号拿走当天额度，其余账号按
    // 设备级短路直接判「本设备今日已签」。所以**顺序决定谁被牺牲**。
    // 优先名单来自设置项 `checkin.trae.priority.accounts`（逗号分隔的用户名，
    // **面板不展示**，直接写 setting 表）；为空 = 不干预顺序，代码不写死任何账号。
    const priority = parsePriorityList(ctx.db.setting.get(TRAE_PRIORITY_SETTING_KEY)?.v ?? "");
    return pid === "trae" ? prioritizeCheckinAccounts(out, priority) : out;
  };


  /** 失败消息:类型名 + 原因(`f"{TypeName}: {exc}"[:300]`)。 */
  const checkinErrText = (err: unknown): string => {
    if (err instanceof Error) {
      return `${err.constructor.name}: ${err.message}`.slice(0, 300);
    }
    return String(err).slice(0, 300);
  };

  /** 逐账号领取(per-account 循环;彼此独立,互不遮蔽)。 */
  const checkinClaimOne = async (
    pid: string,
    protocol: string,
    acc: CheckinInputAccount,
    base: string | undefined,
    confirm: boolean,
  ): Promise<CheckinClaimRow> => {
    const baseRow = { index: acc.index, provider: pid, username: acc.username, region: acc.region };
    if (protocol === "codearts") {
      // CodeArts 签到只走 AK/SK 签名网关（B 族，见 codearts-ide.ts）。
      // 凭据就是推理用的那份 raw_json（accessKey/secretKey/...）。
      const raw = (acc.extra ?? {}) as Record<string, unknown>;
      const accessKey = String(raw["accessKey"] ?? "");
      const secretKey = String(raw["secretKey"] ?? "");
      if (accessKey === "" || secretKey === "") {
        return {
          ...baseRow,
          status: "failed",
          message: "该账号缺少 accessKey/secretKey，无法签到",
        };
      }
      try {
        const res = await codeartsIdeCheckin(
          {
            accessKey,
            secretKey,
            ...(typeof raw["securityToken"] === "string" && raw["securityToken"] !== ""
              ? { securityToken: raw["securityToken"] }
              : {}),
            ...(typeof raw["domainId"] === "string" && raw["domainId"] !== ""
              ? { domainId: raw["domainId"] }
              : {}),
            label: acc.username,
          },
          {
            ...(base ? { baseUrl: base } : {}),
            confirm,
          },
        );
        // already=true 就是「今日已签」——不必再要求 code===0：
        // claim 撞并发冲突(40001)时 core 返回 `{ok:false, code:40001, already:true}`
        // （另一通道已签/重试竞态，上游明确说今天领过了）。旧判断加上 code===0
        // 会把这种确定性已签判成 failed，导致「全部签到」摘要出现「失败:CodeArts」。
        // dry_run（confirm=false）≠ 失败。
        const status: CheckinClaimRow["status"] = res.ok
          ? "claimed"
          : res.already
            ? "already"
            : res.code === CODEARTS_IDE_CONFLICT_CODE
              ? "already"
              : res.code === -1 && res.message.includes("干跑")
                ? "dry_run"
                : "failed";
        // 2026-11 用户定案：签到成功后把领取时刻写进凭据 raw_json.checkin，
        // 供额度探针从**真实领取时刻**算 24h 积分到期（旧代码只能从查询时刻
        // 粗估，误差可达一天）。already=今日已签也刷新记录，但**不移动**领取/
        // 到期时刻（store 层 already 收口，2026-12-02 daily-banwatch 根因修复：
        // 这里传的是点击时刻，无条件覆盖会把真实领取时刻改写成点击时刻，
        // 上游 expireAt 为 null 时按改写后 claimed+24h 推 → 到期整体后移）。
        // 落库失败原因（2026-12-05 用户定案：不能只打一行 console 就完事）。
        // 为什么**不把 status 改成 failed**：积分已经真实入账，把成功签到判成失败
        // 会让「全部签到」摘要出现假的「失败:CodeArts」，用户会去重试一个已成功的事。
        // 正确做法是照常算 claimed/already，同时把「记账坏了」暴露到面板（persist_warning）。
        let persistWarning: string | undefined;
        if (confirm && (status === "claimed" || status === "already")) {
          try {
            markCodeartsCheckin(ctx.db, acc.username, {
              claimedAtMs: Date.now(),
              expireAtMs: res.expireAt,
              credit: res.credit,
              already: status === "already",
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            // 记账失败不影响签到本身（积分已入账），但仍然要留日志 + 回传给面板。
            console.error(
              `[as-one] codearts 签到时间落库失败(${acc.username}): ${reason}`,
            );
            persistWarning = reason;
          }
        }
        return {
          ...baseRow,
          status,
          message: res.message,
          ...(res.credit > 0 ? { credit: res.credit } : {}),
          ...(persistWarning === undefined ? {} : { persist_warning: persistWarning }),
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    if (protocol === "astudio") {
      // AStudio 的 Cookie 三件套在凭据 raw_json（secret 只放 modelBearerToken），
      // 这里直接把 raw 透给 core 的签到实现；缺件由 core 抛 CheckinCredentialError。
      const raw = (acc.extra ?? {}) as Record<string, unknown>;
      const cookieOf = (key: string): string => {
        const v = raw[key];
        return typeof v === "string" && v.trim() !== "" ? v.trim() : "";
      };
      // adopt 的 SKIP_RAW_KEYS 会跳过 extra.token（modelBearerToken 走 secret 列），
      // 所以 Cookie 里的 SSO token 用 cookie_token 落库；token 键仅兼容历史手填行。
      const cookies = {
        ssoSessionId: cookieOf("ssoSessionId"),
        accountId: cookieOf("accountId"),
        token: cookieOf("cookie_token") || cookieOf("token"),
      };
      if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
        return { ...baseRow, status: "failed", message: "该账号缺少 ssoSessionId/accountId/token，无法签到" };
      }
      try {
        const res = await astudioCheckin(
          {
            index: acc.index,
            username: acc.username,
            ...cookies,
            extras: raw,
          },
          { ...(base ? { baseUrl: base } : {}), confirm },
        );
        const status: CheckinClaimRow["status"] = res.claimed
          ? "claimed"
          : res.already
            ? "already"
            : res.would_claim
              ? "dry_run"
              : "failed";
        // 同 codearts：积分已入账就不能因记账失败把签到判成 failed，只把原因透到面板。
        let persistWarning: string | undefined;
        if (confirm && (status === "claimed" || status === "already")) {
          try {
            markAstudioCheckin(ctx.db, acc.username, {
              claimedAtMs: Date.now(),
              credit: res.credit,
              day: res.day,
              already: status === "already",
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            console.error(`[as-one] astudio 签到时间落库失败(${acc.username}): ${reason}`);
            persistWarning = reason;
          }
        }
        return {
          ...baseRow,
          status,
          message: res.message,
          ...(res.credit > 0 ? { credit: res.credit } : {}),
          ...(persistWarning === undefined ? {} : { persist_warning: persistWarning }),
        };
      } catch (err) {
        return {
          ...baseRow,
          status: "failed",
          message: checkinErrText(err),
        };
      }
    }
    if (protocol === "minimax") {
      // 走 minimaxAccountFor:401 时自动 refresh 续期并重试(签到/领取都要)。
      const bound = await minimaxAccountFor(ctx.vault, pid, acc.username);
      if (bound === null) {
        return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
      }
      const account = bound.account;
      const httpOpts = { timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS, ...bound.httpOptions };
      try {
        // 先读面板:已签则不再打 claim(上游幂等,但省一次写请求),未确认只报告。
        const st = await minimaxSigninStatus(account, httpOpts);
        if (panelClaimedToday(st)) {
          const got = panelTodayPoints(st);
          return {
            ...baseRow,
            status: "already",
            message: got > 0 ? `今日已签,当日积分 ${got}` : "今日已签",
          };
        }
        const due = panelTodayPoints(st);
        if (!confirm) {
          return {
            ...baseRow,
            status: "dry_run",
            would_claim: true,
            daily_credit: due,
            message: `未签到,今日可领 ${due} 积分(未确认,不写)`,
          };
        }
        // 真领取。上游幂等:今日已领会回 claim_result=2,不是错误。
        const res = await minimaxSigninClaim(account, httpOpts);
        if (res.result === 2) {
          return { ...baseRow, status: "already", message: "今日已签(上游回报重复领取)" };
        }
        if (res.result === 1) {
          return {
            ...baseRow,
            status: "claimed",
            credit: res.points,
            message: `领取成功,获得 ${res.points} 积分${
              res.dayNo > 0 ? `(第 ${res.dayNo} 天)` : ""
            }`,
          };
        }
        return { ...baseRow, status: "failed", message: `领取返回异常结果 ${res.result}` };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    if (protocol === "trae") {
      // 不预查令牌会带空令牌打上游;这里先短路,避免无用写请求。
      if (!acc.token) {
        return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
      }
      try {
        // 多账号独立设备号（trae.checkin.derived_device_id，默认关）：
        // 上游按设备每天放行一次签到，本机多账号共用真机指纹时只有第一个能领
        // （9095）。开关开启时仅为签到接口按「本机号+账号」派生稳定互异的
        // 16 位数字设备号 —— 各账号都能领；关闭时 device_id/extra 与原实现
        // 逐字一致。模型/额度/目录请求不受影响。
        // ⚠️ device_id 与 extra.device_id **两处都覆盖**（resolveTraeDevice
        // 的优先序是 extra.device_id > device_id > 按 token 派生），只改一处
        // 会被另一处盖回去。
        const derivedDevice = traeDerivedCheckinDeviceOf(
          (key) => ctx.db.setting.get(key)?.v ?? null,
          acc.extra,
          acc.username,
        );
        const res = await traeCheckinClaim(
          {
            index: acc.index,
            username: acc.username,
            token: acc.token,
            region: acc.region,
            ...(derivedDevice
              ? {
                  device_id: derivedDevice,
                  extra: { ...acc.extra, device_id: derivedDevice },
                }
              : { extra: acc.extra }),
          },
          { baseUrl: base ?? undefined, confirm },
        );
        const status: CheckinClaimRow["status"] = traeClaimStatusOf(res);
        // 领取成功要说清领到了什么(「签到成功没有提示」的一半原因就是这行只有
        // 一个「领取成功」,页面拿到后也没什么可展示的)。
        // ⚠️ 9074(上游拥挤)/ 1001(登录失效)的文案与「auth_failed 必须排在
        // !enabled 之前」这条顺序,都在 `trae-claim-status.ts` 里并带单测。
        const message = traeClaimMessageOf(res);
        return {
          ...baseRow,
          status,
          message,
          would_claim: res.would_claim || undefined,
          credit: res.checkin.credits || undefined,
          // 供 checkinClaim 做**设备级短路**:同机多账号时,第一个签上之后
          // 后面的账号直接 skipped,不再打上游(2026-11-10 实测定案)。
          device_checked_in: res.device_checked_in || undefined,
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    // workbuddy —— 状态走只读 `checkin-activity-status`(POST),领取走 `daily-checkin`:
    // 状态 code 0 + `today_checked_in` = 今日是否已签;领取 code 0 = 成功,
    // code 10001「今天已签到」= already(不是失败)。
    if (checkinWbRegionOf(acc.domain) !== "cn") {
      return { ...baseRow, status: "skipped", message: "国际版无签到(订阅制,额度走 payStatus)" };
    }
    if (!acc.token) {
      return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
    }
    if (!confirm) {
      // 干跑:只读查询真实状态,**不写**。查不到才算失败 —— 不再硬编码「无法预查」。
      try {
        const st = await wbCheckinStatus(
          { index: acc.index, username: acc.username, token: acc.token, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
          { baseUrl: base },
        );
        if (st.today_checked_in) {
          return {
            ...baseRow,
            status: "already",
            message: `今日已签到${st.streak_days > 0 ? ` · 连续 ${st.streak_days} 天` : ""}`,
            streak_days: st.streak_days,
          };
        }
        return {
          ...baseRow,
          status: "dry_run",
          message: st.active
            ? `未签到,今日可领 ${st.daily_credit} 积分(未确认,不写)`
            : "该渠道当前没有签到活动(未确认,不写)",
          would_claim: st.active,
          credit: st.daily_credit > 0 ? st.daily_credit : undefined,
          streak_days: st.streak_days,
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    try {
      const res = await wbCheckinClaim(
        { index: acc.index, username: acc.username, token: acc.token, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
        { baseUrl: base },
      );
      if (res.already) {
        return { ...baseRow, status: "already", message: `今日已签到（${res.message}）` };
      }
      const message = `领取成功${res.credit > 0 ? `,获得 ${res.credit} 积分` : ""}${
        res.streak_days > 0 ? ` · 连续 ${res.streak_days} 天` : ""}`;
      return { ...baseRow, status: "claimed", message, credit: res.credit, streak_days: res.streak_days };
    } catch (err) {
      return { ...baseRow, status: "failed", message: checkinErrText(err) };
    }
  };

  /**
   * 目录行 → 契约 CatalogModel。
   *
   * ⚠️ **`exposed` 的语义按页面分家**(CatalogModel docstring):
   * - **渠道页 / 兼容供应商页**:`exposed` = **在 `real_model` 表里**(勾上 ⇔
   *   有这一行;取消勾选 = 删掉这一行,2026-10-12 渠道页定、10-13 供应商页对齐)。
   *   所以这里第 4 参传的是 `registered`,**不是** `!mv.hidden`;
   * - **部署页 / 模型总览**:那一列才是 D28 的 `hidden`(只决定是否出现在
   *   `/v1/models`,取消后仍可调用),由 `listed` / `hidden` 两个字段承担。
   *
   * ⚠️ 曾经这里传 `!mv.hidden`,后果是:已登记但被用户取消列入的模型在渠道页
   * 显示成**未勾选**,用户一保存就把那几行从 `real_model` 真删掉 ——
   * 「不列入 /v1/models」被错搞成「从模型表移除」,两套语义混成一锅。
   */
  const catalogModel = (
    mv: ModelView,
    accountsCount: number,
    usableCount: number,
    exposed: boolean,
  ): CatalogModel => ({
    id: `${mv.provider}/${mv.model}`,
    name: mv.name ?? mv.model,
    exposed,
    listed: !mv.hidden,
    hidden: mv.hidden,
    available: true,
    vision: mv.supportsVision,
    context_window: mv.maxInputTokens,
    max_output: mv.maxOutputTokens,
    rate: null,
    registered: mv.registered,
    callable: mv.registered && usableCount > 0,
    origin: null,
    endpoints: accountsCount,
    usable_endpoints: usableCount,
    default_vision: null,
    default_context: null,
    default_output: null,
    supported_reasoning_efforts: mv.supportedReasoningEfforts,
    reasoning_allows_off: mv.reasoningAllowsOff,
  });

  /**
   * 渠道页 / 兼容供应商页的模型表 —— **上游目录 ∪ 已登记**,逐字段对齐
   * 既有的合并口径。
   *
   * ⭐ **勾选态 = 在 `real_model` 表里**(`registered`),**不是** `!hidden`。
   * 旧实现的注释把这件事的后果写得很直白:
   *   > 若退回 `not hidden`,一个被部署页设成 hidden 的模型会显示成未勾,
   *   > 用户只是打开页面点一下保存,它就被当成「取消勾选」**删掉了**。
   * As One 曾经正是这么写的(`catalogModel(mv, …, !mv.hidden)`),后果:
   * workbuddy 5 个已登记模型里有 3 个被部署页取消列入,渠道页就把它们显示成
   * 未勾选 —— 用户一保存,那 3 行从 `real_model` 真删掉。两个页面的勾选
   * **语义相反**(渠道页删行、部署页只翻 `hidden`),绝不能共用一个判据。
   *
   * 另外两条口径:
   * - 上游目录给出「现在有什么」;已登记给出「本机在用什么」。两边都要,
   *   缺一边就会出现「上游新模型永远不出现」或「目录挂了模型全消失」。
   * - 上游没给的字段**不**回填已保存的声明(用户明确写下的值,悄悄改掉
   *   等于「保存了但没生效」);只有「库里空 + 上游有值」才用上游值顶上,
   *   否则表单绑定空值、placeholder 显示上游值,保存后库里永远是 null。
   */
  const mergedChannelModels = (pid: string): CatalogModel[] => {
    // 2026-12-07 屏蔽定案:渠道未装载/关闭时,模型目录整体返回空 —— 库行保留,
    // 子组件重新打开(setChannelLive 恢复)后重投影即恢复,不需要刷新页面。
    // 判据与 registry 屏蔽同源(ctx.isChannelEnabled → live 值;行未装载 = 关闭)。
    // ctx 上没有这个口(旧宿主/部分测试)时按启用处理,保持既有行为。
    if (ctx.isChannelEnabled && !ctx.isChannelEnabled(pid)) return [];
    const withKey = accountsWithKeySync(pid);
    const accountsCount = withKey.length;
    const usableCount = withKey.filter((a) => a.hasKey).length;
    const registryMap = deps.realModelMap(pid);
    const upstream: Map<string, CatalogEntry> = catalogRowsOf(pid);

    const out: CatalogModel[] = [];
    const seen = new Set<string>();

    // 上游目录行(按模型名排序,与 `sorted(upstream)` 一致)
    for (const [model, up] of [...upstream.entries()].sort(([a], [b]) =>
      a < b ? -1 : a > b ? 1 : 0,
    )) {
      seen.add(model);
      const mv = registryMap.get(`${pid}/${model}`);
      out.push({
        id: `${pid}/${model}`,
        name: (mv?.name && mv.name.length > 0 ? mv.name : up.name && up.name.length > 0 ? up.name : model),
        exposed: mv !== undefined, // 勾选 ⇔ 表里有这一行
        hidden: mv ? mv.hidden : null,
        listed: mv !== undefined,
        available: mv !== undefined || up.vision !== undefined,
        vision: mv ? mv.supportsVision : up.vision,
        // 库里空 + 上游有值 → 用上游值顶上(与紧邻的 max_output 同一口径)。
        // 2026-11-16 用户反馈 workbuddy/hy4flash-free:上游 /v3/config 明明给了
        // maxInputTokens=960000,库里却是 NULL,目录拉取也没有补回去 —— 这里原先
        // 只有 max_output 做了 `mv 空 → up 顶上`,context_window 却直接取
        // `mv ? mv.maxInputTokens : null`,于是已登记但窗口为空的行永远显示空,
        // UI/网关跟着拿不到窗口。沿用 max_output 的 `||` 口径:0 视为坏值,
        // 同样落到上游值(而不是把 0 当成合法窗口发出去)。
        context_window: (mv?.maxInputTokens ?? null) || up.context_window || null,
        max_output: (mv?.maxOutputTokens ?? null) || up.max_output || null,
        // 倍率来自上游目录解析(workbuddy credits / trae consumption_rate);
        // 目录没给(或解析失败)才是 null,不硬编码丢弃。
        rate: up.rate ?? null,
        registered: mv !== undefined,
        // 2026-12-05 用户定案：采集层（CatalogEntry.callable）才是「chat 端点认不认
        // 这个模型」的真值；面板原先硬编码 true，把上游目录里标成不可调用的
        // 模型（如 trae 的 Kuka-T）显示成可点，点下去打不通。
        // 只有采集层没给这个字段时才回落 true（老调用点/手工造的行没有 callable）。
        callable: up.callable ?? true,
        origin: up.origin ?? "remote",
        endpoints: mv ? accountsCount : 0,
        usable_endpoints: mv ? usableCount : 0,
        default_vision: up.vision,
        default_context: up.context_window,
        default_output: up.max_output,
        // 能力事实取**库里已登记行的值**(上游目录这一轮没给时目录项本身就是 null,
        // 不会把库里的学习结果冲掉)。
        supported_reasoning_efforts: mv ? mv.supportedReasoningEfforts : up.reasoning_efforts ?? null,
        reasoning_allows_off: mv
          ? mv.reasoningAllowsOff
          : (up.reasoning_allows_off ?? null),
      });
    }

    // 已登记但上游这一轮没列出来的兜底显示(用户 2026-12-16 定案后：成功刷新的
    // mergeCatalog 会把这一档删掉)。这里仍保留，是为了页面缓存/未走刷新的场景 ——
    // 注册表是勾选态的唯一真源：库里删了就不会再投影进来，绝不会显示已删行的勾选态。
    // 隐藏它们等于让用户以为模型被下架，而真实原因可能只是还没刷新过。
    for (const mv of [...registryMap.values()].sort((a, b) =>
      a.model < b.model ? -1 : a.model > b.model ? 1 : 0,
    )) {
      if (seen.has(mv.model)) continue;
      seen.add(mv.model);
      out.push({
        id: `${pid}/${mv.model}`,
        name: mv.name ?? mv.model,
        exposed: true, // 在表里 ⇒ 一律勾着
        hidden: mv.hidden,
        listed: true,
        available: true,
        vision: mv.supportsVision,
        context_window: mv.maxInputTokens,
        max_output: mv.maxOutputTokens,
        rate: null,
        registered: true,
        // 2026-12-05 用户定案：两处都要读采集层真值。ModelView 接口暂未声明
        // callable（本次边界不改 modelview.ts），这里用结构收窄读可选字段；
        // 采集层/装配层没给时才回落 true，不能硬编码盖掉 false。
        callable: (mv as unknown as { callable?: boolean }).callable ?? true,
        origin: "router",
        endpoints: accountsCount,
        usable_endpoints: usableCount,
        default_vision: null,
        default_context: null,
        default_output: null,
        supported_reasoning_efforts: mv.supportedReasoningEfforts,
        reasoning_allows_off: mv.reasoningAllowsOff,
      });
    }
    return out;
  };

  // ── 凭据自动刷新:refresh_status / refresh_run ──────

  /** 逐渠道最近一次刷新记账(进程内存态;刷新结果本身经 vault 落盘)。 */
  const refreshLedger = new Map<string, {
    /** 本轮刷新**开始**的时刻;null = 从未开始过。刷新进行中也有效(见 doRefreshRun
     *  入口即写),页面「已用 Ns」以它为准 —— 不能用 lastRunAtMs(那是完成锚点,
     *  进行中读到的是旧值或 null,用户实测「刷新计时一直 0 秒」就是这)。 */
    startedAtMs: number | null;
    lastRunAtMs: number | null;
    lastElapsedS: number | null;
    lastOk: boolean | null;
    lastError: string | null;
    result: string | null;
    lastRunAccounts: RefreshAccountRow[];
  }>();

  /** 单飞:同渠道(或同渠道同 index)刷新进行中 → 复用同一 Promise,不打重复上游。
   *  手动刷新无冷却窗口(不做节流),「避免连点」由这里承担。 */
  const refreshInFlight = new Map<string, Promise<ApiResult>>();

  /** 自动刷新 tick 的单飞表(与手动刷新分开:键格式不同、结果类型不同,
   *  混用会互相顶掉对方的 in-flight 记账)。 */
  const autoRefreshInFlight = new Map<string, Promise<RefreshAccountRow>>();

  /** 渠道凭据行(vault.list 顺序 = 按 provider,username 排序;index 与
   *  channelAccountsOf / getChannelAccounts 一致,渲染层可按行号指定账户)。 */
  const refreshAccountsOf = async (pid: string): Promise<Array<{ index: number; cred: Credential }>> => {
    const creds = await ctx.vault.list(pid);
    const out: Array<{ index: number; cred: Credential }> = [];
    for (let i = 0; i < creds.length; i++) {
      const full = await ctx.vault.get(pid, creds[i].username);
      if (full) out.push({ index: i, cred: full });
    }
    return out;
  };

  /** 单账号刷新行(refresh_status 行 / `_refresh_one` base)。 */
  const refreshRowBase = (index: number, cred: Credential): RefreshAccountRow => ({
    index,
    account: credentialKey(cred.provider, cred.username),
    username: cred.username,
    uid: strOf(cred.raw, "uid"),
    region: strOf(cred.raw, "region"),
    has_refresh_token: cred.refreshSecret !== null && cred.refreshSecret !== undefined,
    token_expires_at_ms: (() => {
      const sec = expiresAtOf(cred);
      return sec !== null ? Math.round(sec * 1000) : null;
    })(),
    needs_refresh: cred.refreshSecret ? needsRefresh(cred, { marginSeconds: REFRESH_MARGIN_S }) : false,
  });

  /** 逐账号刷新(`_refresh_one`):绝不抛异常,状态进行。 */
  const refreshOne = async (
    pid: string,
    index: number,
    cred: Credential,
    confirm: boolean,
  ): Promise<RefreshAccountRow> => {
    const base = refreshRowBase(index, cred);
    if (!cred.secret) {
      return { ...base, status: "failed", message: "该账号没有可用令牌" };
    }
    if (!cred.refreshSecret) {
      return { ...base, status: "skipped", message: "无 refresh token,请在客户端重新登录后重新发现" };
    }
    if (!confirm) {
      return {
        ...base,
        status: "dry_run",
        needs_refresh: needsRefresh(cred, { marginSeconds: REFRESH_MARGIN_S }),
        old_token_fp: fingerprint(cred.secret),
        message: "可刷新(未确认,未发出上游请求)",
      };
    }
    const oldFp = fingerprint(cred.secret);
    let outcome: RefreshOutcome;
    try {
      outcome = pid === "trae"
        ? await refreshTraeToken(cred)
        : pid === "minimax"
          ? await refreshMinimaxToken(cred)
          : await refreshWorkbuddyToken(cred);
    } catch (err) {
      const msg = err instanceof Error ? `${err.constructor.name}: ${err.message}` : String(err);
      return { ...base, status: "failed", old_token_fp: oldFp, message: msg.slice(0, 300) };
    }
    // 写回 vault(镜像 save_tokens:secret 立即覆盖;refreshSecret 仅新值覆盖;
    // expires_at 秒;trae solo 的 device_keypair 经 raw 写回)。
    let saved = true;
    let saveError = "";
    try {
      const expiresSec = typeof outcome.expiresAtMs === "number" && Number.isFinite(outcome.expiresAtMs)
        ? outcome.expiresAtMs / 1000
        : undefined;
      await ctx.vault.rotate(pid, cred.username, {
        secret: outcome.accessToken,
        refreshSecret: outcome.refreshToken,
        expiresAt: expiresSec,
      });
      if (outcome.extra && Object.keys(outcome.extra).length > 0) {
        const updated = await ctx.vault.get(pid, cred.username);
        if (updated) {
          await ctx.vault.put({ provider: pid, username: cred.username, raw: { ...updated.raw, ...outcome.extra } });
        }
      }
    } catch (err) {
      saved = false;
      saveError = err instanceof Error ? `${err.constructor.name}: ${err.message}` : String(err);
    }
    const status = saved ? "refreshed" : "refreshed_unsaved";
    const messages = saved
      ? ["已写入数据库"]
      : [`落盘凭据失败: ${saveError}`, "已写入数据库"];
    return {
      ...base,
      status,
      old_token_fp: oldFp,
      new_token_fp: fingerprint(outcome.accessToken),
      token_expires_at_ms: typeof outcome.expiresAtMs === "number" && Number.isFinite(outcome.expiresAtMs)
        ? Math.round(outcome.expiresAtMs)
        : null,
      message: messages.join("; "),
    };
  };

  /** 整渠道刷新(`refresh_run`):targets 按 onlyIndex 过滤,逐账号执行。 */
  const doRefreshRun = async (
    pid: string,
    confirm: boolean,
    onlyIndex: number | undefined,
  ): Promise<ApiResult> => {
    const startedAt = Date.now();
    // 入口即写「开始时刻」:刷新进行中 refreshStatus 就能读到它,页面「已用 Ns」
    // 从本轮开始计时。旧实现只在循环结束后 set 整条 entry,进行中读到旧值/null
    // → 用户看到「刷新计时一直 0 秒」。
    const prevEntry = refreshLedger.get(pid);
    refreshLedger.set(pid, {
      ...(prevEntry ?? {
        startedAtMs: null,
        lastRunAtMs: null,
        lastElapsedS: null,
        lastOk: null,
        lastError: null,
        result: null,
        lastRunAccounts: [],
      }),
      startedAtMs: startedAt,
    });
    const accounts = await refreshAccountsOf(pid);
    const targets = onlyIndex === undefined
      ? accounts
      : accounts.filter((a) => a.index === onlyIndex);
    const rows: RefreshAccountRow[] = [];
    for (const t of targets) {
      rows.push(await refreshOne(pid, t.index, t.cred, confirm));
    }
    const elapsedS = Math.round((Date.now() - startedAt) / 100) / 10;
    const refreshed = rows.filter((r) => r.status === "refreshed" || r.status === "refreshed_unsaved").length;
    const ok = refreshed > 0 || (!confirm && rows.length > 0);
    // message 按 confirm 静态取;index 越界(rows 空)时给诚实文案而非"已刷新"。
    const message = confirm
      ? (rows.length > 0 ? "已刷新" : `没有匹配的账号(index=${onlyIndex})`)
      : "干跑结果(未发出上游请求)";
    refreshLedger.set(pid, {
      startedAtMs: startedAt,
      lastRunAtMs: startedAt,
      lastElapsedS: elapsedS,
      lastOk: ok,
      lastError: !ok && rows.length > 0 ? (rows.find((r) => r.status === "failed")?.message ?? null) : null,
      result: `${ok ? "成功" : "失败"}:${message}(${refreshed}/${rows.length} 个账号)`,
      lastRunAccounts: rows,
    });
    return {
      ok,
      provider: pid,
      confirm,
      count: rows.length,
      refreshed,
      message,
      accounts: rows,
    };
  };

  /**
   * 自动刷新 tick（用户 2026-12-02 定案：refresh 应该自动进行）。
   *
   * 之前 refresh 只在面板手动触发（refresh_run），凭据到期/被上游作废后
   * 要等人点按钮 —— WB 401 就是这么来的。tick 周期性扫描支持刷新的渠道
   * （trae/workbuddy/minimax），对「到期前 REFRESH_MARGIN_S 内或已过期」
   * 的账号自动执行 refreshOne（confirm=true），单飞去重、失败只记日志不抛。
   */
  const autoRefreshTick = async (providers?: string[]): Promise<void> => {
    const only = providers === undefined ? null : new Set(providers.map(String));
    for (const p of ctx.registry.listProviders()) {
      const pid = p.id;
      if (only !== null && !only.has(pid)) continue;
      if (!refreshSupported(pid)) continue;
      let accounts: Array<{ index: number; cred: Credential }>;
      try {
        accounts = await refreshAccountsOf(pid);
      } catch (err) {
        console.warn(`[as-one] channels: auto-refresh scan ${pid} failed: ${errTextOf(err)}`);
        continue;
      }
      for (const { index, cred } of accounts) {
        // 到期判据与 refreshRowBase 同源（needs_refresh）；无 refreshSecret 的
        // 账号自动刷新救不了（refreshOne 会 skipped），跳过省一次 vault.get。
        if (!cred.refreshSecret) continue;
        const base = refreshRowBase(index, cred);
        if (!base.needs_refresh) continue;
        const key = `${pid}:${index}`;
        const inflight = autoRefreshInFlight.get(key);
        if (inflight) {
          try {
            await inflight;
          } catch {
            /* 单飞结果已记账，这里只等它结束 */
          }
          continue;
        }
        const p = refreshOne(pid, index, cred, true).catch((err) => ({
          ...refreshRowBase(index, cred),
          status: "failed" as const,
          message: `自动刷新异常:${errTextOf(err)}`,
        }));
        autoRefreshInFlight.set(key, p);
        try {
          const r = await p;
          const done = r.status === "refreshed" || r.status === "refreshed_unsaved";
          console.info(
            `[as-one] channels: auto-refresh ${pid}/${index} → ${done ? "已刷新" : r.message ?? r.status}`,
          );
        } finally {
          if (autoRefreshInFlight.get(key) === p) autoRefreshInFlight.delete(key);
        }
      }
    }
  };

  return {
    accountsWithKeySync,
    accountsWithKey,
    mergedChannelModels,
    chCatalogCache,
    chQuotaCache,
    setSensenovaQuotaProbe,
    chCatalogGate,
    chAwaitCatalog,
    mergeCatalog,
    /**
     * 某 provider 的全部凭据行（含 `enabled`）—— 签到输入的同源字段。
     *
     * ⚠️ 2026-12-16 对外暴露：`panel/panel.ts` 的**总览页签到卡**要逐账号查
     * 插件签到状态（用户报「wb 为什么没有多账号签到」），它需要与渠道页明细
     * **同一份账号列表**（含启用状态）—— 各读一份会口径漂移。
     * 内部 `checkinAccountsOf` 本来就是这一份，这里只是把它公开。
     */
    checkinAccountsOf,
    methods: createChannelsMethods(ctx, {
      realModelMap: deps.realModelMap,
      modelViewOf: deps.modelViewOf,
      stripMemberFromLogicalModels: deps.stripMemberFromLogicalModels,
      // 27 个渠道域闭包(与 assembly-channels-methods.ts 的 ChannelsMethodsDeps 对齐)
      chQuotaCache,
      accountsWithKey,
      autoAdoptTrae,
      catalogCooldownStateOf,
      catalogFetchedAt,
      catalogRows,
      chAwaitCatalog,
      chAwaitQuota,
      chCreditsOf,
      chMaybeFetchQuota,
      channelAccountsOf,
      checkinAccountsOf,
      checkinBaseOf,
      checkinClaimOne,
      doRefreshRun,
      // 用户 m16921:fresh 定时器与渠道签到同步 —— 真领取前只刷该渠道的令牌。
      // tick 内已有 needs_refresh 300s 闸门与单飞;失败只记日志,不挡签到。
      refreshBeforeCheckin: async (pid) => {
        try {
          await autoRefreshTick(pid === undefined ? undefined : [pid]);
        } catch (err) {
          console.warn(`[as-one] channels: checkin pre-refresh failed: ${errTextOf(err)}`);
        }
      },
      getClientPathsImpl,
      mergeCatalog,
      mergedChannelModels,
      modelsSourceOf,
      probeClientPath,
      probeProviderModels,
      rawStrOf,
      refreshAccountsOf,
      refreshInFlight,
      refreshLedger,
      refreshRowBase,
      safeExists,
      serializeReasoningEfforts,
    }),
    autoRefreshTick,
  };
}
