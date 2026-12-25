/**
 * 渠道面板方法域 —— 从 assembly-channels.ts 的 createChannelsDomain 拆出(重构第十一刀)。
 *
 * 职责:17 个渠道面板方法(fetchModels / setChannelModels / checkModel / getQuota /
 * getProviderPage / getChannelAccounts / checkinStatus / checkinClaim / refreshStatus /
 * refreshRun / syncChannel / getClientPaths / saveClientPath / detectClientPath /
 * discoverChannelAccounts / adoptChannelAccount 等)。
 *
 * 结构:createChannelsMethods(ctx, deps) —— 27 个渠道域闭包经 deps 传入并在函数头解构,
 * 方法与原 createChannelsDomain 内逐字一致(含 self 引用 methods.checkinClaim)。
 *
 * 搬来的两个接口(CheckinInputAccount / CheckinClaimRow)在本文件导出 —— 它们在
 * createChannelsDomain 内定义,方法体(和 checkin Claim 闭包)都要用,channels.ts 经
 * `import type` 反向取用,方向 channels → methods,无循环。
 */

import { join } from "node:path";
import { adoptVaultFields } from "./adopt-fields.js";
import { quotaHub, type QuotaHub } from "@as-one/core/src/datahub/index.js";

import type {
  CatalogEntry,
  CatalogResult,
} from "@as-one/core/src/collector/catalog.js";
import type { QuotaSnapshot } from "@as-one/core/src/collector/quota.js";
import { MINIMAX_QUOTA_TIMEOUT_MS } from "@as-one/core/src/collector/quota.js";
// WorkBuddy 首用自检(2026-11-08):「接入」这一步就先探一次,别把坏号放进池。
import { probeWorkbuddyAccount } from "@as-one/core/src/connectors/workbuddy-selfcheck.js";
import {
  CheckinCredentialError,
  CheckinRegionError,
  checkinSupported,
  traeCheckinStatus,
  wbCheckinStatus,
} from "@as-one/core/src/connectors/checkin.js";
import type { ChannelPluginBinding } from "@as-one/core/src/plugin-protocol/channel-binding.js";
import { invalidateCheckinCache } from "./checkin-cache.js";
import { EXPIRY_UNTRUSTED_PROVIDERS } from "./channels-sync.js";
import { claimTargetsOf, pickRepresentativeAccount } from "./checkin-select.js";
import { codeartsIdeCheckin } from "@as-one/core/src/connectors/codearts-ide.js";
import { astudioCheckin } from "@as-one/core/src/connectors/astudio-usage.js";
import { readAstudioCheckin } from "@as-one/core/src/connectors/astudio-checkin-store.js";
import { minimaxSigninStatus } from "@as-one/core/src/connectors/minimax-signin.js";
import { minimaxAccountFor } from "./minimax-renew.js";
import { panelClaimedToday, panelTodayPoints } from "@as-one/core/src/connectors/minimax-wire.js";
import { discoverTraeAccounts } from "@as-one/core/src/connectors/discover.js";
import { WorkbuddyAtRestError, discoverWorkbuddyDesktopAccounts } from "@as-one/core/src/connectors/workbuddy-at-rest.js";
import { AstudioAtRestError, discoverAstudioDesktopAccounts } from "@as-one/core/src/connectors/astudio-at-rest.js";
import { credentialKey } from "@as-one/core/src/config/credentials.js";
import type { Credential } from "@as-one/core/src/config/types.js";
import { wallNow } from "@as-one/core/src/scheduler/engine.js";
import { defaultConcurrencyOf } from "@as-one/core/src/config/concurrency-defaults.js";
import {
  CH_CATALOG_PROVIDERS,
  CH_QUOTA_PROVIDERS,
} from "./constants.js";
import { refreshSupported, strOf } from "./refresh.js";
import { splitRef } from "./utils.js";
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
  ClientPathsResult,
  DiscoverChannelResult,
  ProviderPage,
  QuotaRead,
  RefreshAccountRow,
} from "./types.js";
import type { ModelView } from "./modelview.js";
import type { PanelContext } from "./context.js";


/** 签到用的凭据视图(index 与 ChannelAccount.index 同源,含无令牌行)。 */
export interface CheckinInputAccount {
index: number;
username: string;
token: string | null;
/**
 * 该账号是否启用(账户配置 `enabled` + 面板覆盖)。
 *
 * 2026-12-02 加:停用账号(典型是被上游作废、用户重登后导入新账号的旧 WorkBuddy
 * 令牌)仍留在 vault 里,`checkinAccountsOf` 按 vault 顺序列出。若选择逻辑不看启用
 * 状态,「代表账号」会一直落在失效令牌上 → 面板长期 401,批量签到也天天打上游。
 */
  enabled: boolean;
  region: string | null;
  domain: string | null;
  uid: string | null;
  enterprise_id: string | null;
  extra: Record<string, unknown>;
}

/**
 * 插件渠道**逐账号签到状态**的聚合结果（2026-12-16 用户报「wb 为什么没有多账号
 * 签到」）。渠道页明细（`pluginCheckinStatusOf`）与总览页签到卡
 * （`panel/panel.ts` 的 `pluginCheckinRowOf`）**共用本函数** —— 两处各写一份
 * 必然口径漂移（旧实现就是两处都不传 account ⇒ 都只反映 rows[0]）。
 */
export interface PluginCheckinAggregate {
  /** 每个**启用**账号一行（停用的死号不进明细，也不算失败）。 */
  accounts: Array<{
    username: string;
    checked_in: boolean | null;
    credit: number | null;
    streak: number | null;
    error: string | null;
  }>;
  /** 今日已签到的账号数（只数 `checked_in === true`）。 */
  checkedIn: number;
  /** 待签（明确 `checked_in === false`）的账号数。 */
  pending: number;
  /** 参与统计的启用账号总数。 */
  total: number;
  /** 各已签账号的今日积分（全部相同且 > 0 时可用于「值×N」展示）。 */
  credits: number[];
  /** 有查询错误的账号数（用于总览 error 汇总；不影响 checkedIn/pending）。 */
  errors: number;
  /** 代表账号（rows[0] 的启用账号）的单号状态 —— 兼容老字段。 */
  representative: {
    checked_in: boolean | null;
    did_checked_in: boolean | null;
    daily_credit: number | null;
    streak_days: number | null;
    reason: string | null;
    error: string | null;
    outcome: string | undefined;
    message: string | null;
  } | null;
  /** 插件整体 `supported:false`（无 auth.checkin 钩子）⇒ 调用方隐藏整行。 */
  unsupported: boolean;
}

/**
 * 逐账号查询插件签到状态并聚合（**纯逻辑**：不读全局，只依赖注入）。
 *
 * @param accounts 全部凭据行（含 `enabled`）—— 调用方传 `checkinAccountsOf(pid)` 的结果；
 *   **停用的账号直接跳过**（死号查出来的失败不该算进「1/2 失败」）。
 * @param query 查单账号状态（调用方包 `auth.pluginCheckin(provider, false, username)`）；
 *   必须**带 username** —— 不传时宿主取 rows[0]（这正是 bug 根因）。
 *   返回形状与 `pluginCheckin` 的结果一致（`supported`/`ok`/`outcome`/`credit`/…）。
 */
export async function aggregatePluginCheckinOf(
  accounts: readonly CheckinInputAccount[],
  query: (username: string) => Promise<{
    ok: boolean;
    supported?: boolean;
    outcome?: string;
    credit?: number | null;
    streak?: number | null;
    message?: string | null;
    error?: string;
  }>,
): Promise<PluginCheckinAggregate> {
  const out: PluginCheckinAggregate = {
    accounts: [],
    checkedIn: 0,
    pending: 0,
    total: 0,
    credits: [],
    errors: 0,
    representative: null,
    unsupported: false,
  };
  let unsupportedSeen = false;
  for (const acc of accounts) {
    // ⚠️ 停用账号跳过（lead 2026-12-16 明确边界）：它们是死号，既不进明细、
    // 也不算失败 —— 否则停用一个号就永远显示「1/2 失败」。
    if (!acc.enabled) continue;
    out.total += 1;
    let r: Awaited<ReturnType<typeof query>>;
    try {
      r = await query(acc.username);
    } catch (err) {
      const error = err instanceof Error ? err.message : String(err);
      out.accounts.push({ username: acc.username, checked_in: null, credit: null, streak: null, error });
      out.errors += 1;
      if (out.representative === null) {
        out.representative = {
          checked_in: null, did_checked_in: null, daily_credit: null, streak_days: null,
          reason: null, error, outcome: undefined, message: null,
        };
      }
      continue;
    }
    // 钩子不存在 ⇒ 整行隐藏（口径与单账号路径一致，别因为多账号就伪造一个）。
    if (r.supported === false) {
      unsupportedSeen = true;
      continue;
    }
    const claimed = r.outcome === "claimed" || r.outcome === "done";
    const checkedIn = claimed ? true : r.outcome === undefined || !r.ok ? null : false;
    const credit = claimed && typeof r.credit === "number" && r.credit > 0 ? r.credit : null;
    const streak = typeof r.streak === "number" ? r.streak : null;
    const error = !r.ok
      ? (r.error ?? "插件签到查询失败")
      : r.outcome === "failed"
        ? (r.message ?? "插件签到失败")
        : null;
    out.accounts.push({ username: acc.username, checked_in: checkedIn, credit, streak, error });
    if (checkedIn === true) {
      out.checkedIn += 1;
      if (credit !== null) out.credits.push(credit);
    } else if (checkedIn === false) {
      out.pending += 1;
    }
    if (error !== null) out.errors += 1;
    // ⚠️ 代表账号 = 第一个**启用**且有可解析结果的账号（≈ rows[0]，但跳过死号）。
    // 老字段读它 ⇒ 单账号渠道与改前逐字一致，多账号渠道也不会因新字段而变。
    if (out.representative === null) {
      out.representative = {
        checked_in: checkedIn,
        // `did_checked_in` 是「设备今日签过」的语义 —— 插件钩子没有这个区分，
        // 按账号签到结果如实填（= checkedIn），不冒充设备级状态。
        did_checked_in: checkedIn,
        daily_credit: credit,
        streak_days: streak,
        reason: r.outcome === "ineligible" || r.outcome === "inactive" || r.outcome === "captcha"
          ? (r.message ?? null)
          : null,
        error,
        outcome: r.outcome,
        message: r.message ?? null,
      };
    }
  }
  // 全部启用账号都说「不支持」⇒ 整行隐藏（单账号分支也是这个口径）。
  out.unsupported = unsupportedSeen && out.total > 0 && out.accounts.length === 0;
  return out;
}


/** 单账号签到行(签到领取的行形状)。 */
export interface CheckinClaimRow {
index: number;
provider: string;
username: string;
region: string | null;
status: "claimed" | "already" | "skipped" | "dry_run" | "failed";
message: string;
would_claim?: boolean;
credit?: number;
streak_days?: number;
daily_credit?: number;
/**
 * trae 专有:**本设备**今日已签(上游 9095),不是这个账号自己签过。
 *
 * `checkinClaim` 用它做设备级短路:同机多账号时一天只能签一个,
 * 第一个签上之后,后面的账号直接 `skipped`,不再打上游。
 */
device_checked_in?: boolean;
/**
 * 签到成功但**记账落库失败**的原因（2026-12-05 用户定案：落库失败不能静默）。
 *
 * 背景：`markCodeartsCheckin` 把领取时刻写进凭据 `raw_json.checkin`，额度探针
 * 靠它从真实领取时刻算 24h 积分到期；写失败时旧实现只 `console.error` 一行，
 * 面板上看不出任何异常，探针只能从查询时刻粗估（误差可达一天）。
 *
 * 语义：`status` 仍是 `claimed`/`already`（**积分确实到账了**，不能因为记账失败
 * 就把签到判成 failed）；本字段只是把「记账坏了」这件事暴露给面板。
 * 出现本字段时前端应提示用户（额度到期时间可能不准）。
 */
persist_warning?: string;
}


/** 方法域依赖:27 个渠道域闭包 + createPanel 的三个共享闭包(与 ChannelsDomainDeps 同形状)。 */
export interface ChannelsMethodsDeps {
  /** 额度探测缓存(模块级共享,getQuota/getProviderPage 直读)。 */
  chQuotaCache: QuotaHub;
  /** 注册表投影(provider → Map<"provider/model", ModelView>)。 */
  realModelMap: (pid?: string) => Map<string, ModelView>;
  /** 单模型查找。 */
  modelViewOf: (provider: string, model: string) => ModelView | undefined;
  /** 从所有逻辑模型 members 里摘掉某个真实模型,返回摘掉的条数。 */
  stripMemberFromLogicalModels: (targetRealModelId: string) => number;
  /** 账户 + 密钥在场(打 vault)。 */
  accountsWithKey: (pid: string) => Promise<Array<{ credentialRef: string; username: string; hasKey: boolean; keyFp: string | null }>>;
  /** 自动采纳(trae 本机登录态)。 */
  autoAdoptTrae: (pid: string) => Promise<string>;
  /** 目录冷却状态(供页面显示下次可用时刻)。 */
  catalogCooldownStateOf: (pid: string) => AutoRefreshInfo;
  /** 目录拉取时刻表(账号 → ts)。 */
  catalogFetchedAt: Map<string, number>;
  /** 目录行缓存(账号 → model → entry)。 */
  catalogRows: Map<string, Map<string, CatalogEntry>>;
  /** 拉上游模型目录(带冷却/单飞)。 */
  chAwaitCatalog: (pid: string, username: string, force?: boolean) => Promise<CatalogResult>;
  /** 拉额度(带冷却/单飞)。 */
  chAwaitQuota: (pid: string, username: string, force?: boolean) => Promise<QuotaSnapshot | null>;
  /** 额度快照 → 页面用的 ChannelCredits。 */
  chCreditsOf: (snapshot: QuotaSnapshot, fetchedAtMs: number) => ChannelCredits;
  /** 额度刷新敲门砖(带冷却,fire-and-forget)。 */
  chMaybeFetchQuota: (pid: string, username: string, force?: boolean) => void;
  /** 渠道账号列表(打 vault,含密钥状态)。 */
  channelAccountsOf: (pid: string) => Promise<ChannelAccount[]>;
  /** 签到输入账号视图。 */
  checkinAccountsOf: (pid: string) => Promise<CheckinInputAccount[]>;
  /** 签到计费基址。 */
  checkinBaseOf: (pdef: { baseUrl?: string | null } | null) => string | null;
  /** 单账号签到。 */
  checkinClaimOne: (pid: string, protocol: string, acc: CheckinInputAccount, base: string | undefined, confirm: boolean) => Promise<CheckinClaimRow>;
  /** 全通道/单账号刷新(入口即写 refreshLedger.startedAtMs)。 */
  doRefreshRun: (pid: string, confirm: boolean, onlyIndex: number | undefined) => Promise<ApiResult>;
  /**
   * 签到前的令牌刷新闸门(2026-12-02 用户 m16921:fresh 与渠道签到同步)。
   * 由装配层传入按渠道过滤的 `autoRefreshTick`;tick 内有 300s needs_refresh
   * 闸门 + autoRefreshInFlight 单飞,失败只记日志。dry-run 不调。
   */
  refreshBeforeCheckin?: (pid?: string) => Promise<void>;
  /** 客户端路径探测实现(共用,含 L 盘约定)。 */
  getClientPathsImpl: () => Promise<ClientPathsResult>;
  /** 目录落库：不插入新模型；非空目录里消失的已登记行按用户定案删除。 */
  mergeCatalog: (pid: string, entries: CatalogEntry[], baseUrl: string | null, protocol: string) => number;
  /** 上游目录 ∪ 已登记(渠道页口径)。 */
  mergedChannelModels: (pid: string) => CatalogModel[];
  /** 模型来源文案。 */
  modelsSourceOf: (pid: string, models: CatalogModel[]) => string;
  /** 探测单个客户端 exe 路径。 */
  probeClientPath: (channel: string) => Promise<{ detected_path: string | null; found: boolean; source: "candidates" | "program-files" | "program-files-x86" | "localappdata" | "ldrive" | "registry" | "none"; message: string }>;
  /** 通用 HTTP 拉模型目录。 */
  probeProviderModels: (url: string, bearerKey: string | null) => Promise<{ ok: true; entries: CatalogEntry[] } | { ok: false; message: string }>;
  /** raw 里某个字符串字段。 */
  rawStrOf: (raw: Record<string, unknown>, key: string) => string | null;
  /** 渠道凭据行(index 与 ChannelAccount.index 同源)。 */
  refreshAccountsOf: (pid: string) => Promise<Array<{ index: number; cred: Credential }>>;
  /** 刷新单飞行。 */
  refreshInFlight: Map<string, Promise<ApiResult>>;
  /** 逐渠道最近一次刷新记账。 */
  refreshLedger: Map<string, {
    startedAtMs: number | null;
    lastRunAtMs: number | null;
    lastElapsedS: number | null;
    lastOk: boolean | null;
    lastError: string | null;
    result: string | null;
    lastRunAccounts: RefreshAccountRow[];
  }>;
  /** 单账号刷新行。 */
  refreshRowBase: (index: number, cred: Credential) => RefreshAccountRow;
  /** 路径存在性检查。 */
  safeExists: (p: string) => boolean;
  /** 推理偏好序列化。 */
  serializeReasoningEfforts: (efforts: readonly string[] | null | undefined) => string | null;
}

export function createChannelsMethods(ctx: PanelContext, deps: ChannelsMethodsDeps) {
  const {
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
    refreshBeforeCheckin,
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
  } = deps;

  /**
   * 完整模型 id(`provider/model`)→ `{ owner, bare }` —— 渠道面板三处拆分的统一口径。
   *
   * ⚠️ 按**第一个** `/` 切,不是最后一个。裸模型名**允许含斜杠**:AStudio
   * (2026-12-12 接入)的上游 slug 就有 `zhipu/glm-5.3`、`zhipu/glm-5.3-flash`,
   * 目录层拼出的完整 id 是 `astudio/zhipu/glm-5.3`(**两个**斜杠);而 provider
   * 名本身不含斜杠(`astudio` / `sensenova` / `workbuddy` …),所以第一个斜杠
   * 唯一确定 provider 边界。这与仓库既有真源 `core/config/providers.ts` 的
   * `splitModelId`(注释原文「按**第一个** `/` 切(模型名可含斜杠)」)以及
   * `core/scheduler/engine-utils.ts` 同款。
   *
   * 历史教训:这里曾各写一份 `lastIndexOf("/")`,把 `astudio/zhipu/glm-5.3`
   * 拆成 owner=`astudio/zhipu`、bare=`glm-5.3` —— owner ≠ pid 导致该行在
   * `setChannelModels` / `setChannelModel` 里被**静默 continue 丢弃**(用户勾选
   * 保存后模型根本进不了库,且无任何报错),`checkModel` 也拿裸名 `glm-5.3`
   * 去查而误报「未登记的模型」。三处必须共用这一份,避免再各自漂移出 lastIndexOf。
   *
   * 无 `/` → owner 落到 `fallbackProvider`(提交体只给裸名时归目标渠道,保持
   * 既有行为),bare = 原文。
   */
  function splitChannelModelId(
    full: string,
    fallbackProvider: string,
  ): { owner: string; bare: string } {
    const slash = full.indexOf("/");
    return slash >= 0
      ? { owner: full.slice(0, slash), bare: full.slice(slash + 1) }
      : { owner: fallbackProvider, bare: full };
  }

  /**
   * 单行 upsert 的真实写库逻辑(`setChannelModels` 与 `setChannelModel` 共用)。
   *
   * 抽出来的原因:实时保存(2026-10-31)必须与整批保存**逐字段同口径** —— 两个
   * 地方各写一份「name 空则回退、上下文没给就保留原值、思考强度先看上游目录」的
   * 规则,迟早会分叉成「保存按钮能存的字段、实时保存存不住」。
   *
   * @returns 是否新建了行(原来没有这条 real_model)。
   */
  function upsertRealModelRow(pid: string, bare: string, spec: ChannelModelSpec): boolean {
    const row = ctx.db.realModel.get(pid, bare);
    const name = (spec.name ?? "").trim();
    const vision = spec.vision === undefined ? undefined : spec.vision ? 1 : 0;
    // 提交体里没给(null/省略)= 保留原值;给了 null 才是不声明。
    const ctxWin = spec.context_window === undefined ? undefined : spec.context_window;
    const maxOut = spec.max_output === undefined ? undefined : spec.max_output;
    // 思考强度:提交体没给 → 优先用**本次上游目录**刚拉到的能力表,
    // 目录也没有才保留原值(用户可能手改过库)。
    const cat = catalogRows.get(pid)?.get(bare);
    // 窗口/输出上限同样吃这份目录缓存:2026-11-16 workbuddy/hy4flash-free 实测
    // 上游 /v3/config 给了 maxInputTokens=960000/maxOutputTokens=64000,但目录
    // 拉取只写能力列、不 insert 未登记行;用户勾选登记时 UI 只提交 id/name,
    // 于是新行的两个窗口列永远是 NULL,之后 refresh 的 nextDeclaredCapability
    // 虽然会回补,但在此之前选择器/网关已经按「没有窗口」处理了。
    // 这里在「提交体没给 + 库里也没有」时,最后再兜一层目录里的真实值。
    // 只有 `undefined`(=没碰过)才兜;显式 `null`(=用户清空)依旧写 NULL。
    const fallbackCtx = cat?.context_window ?? null;
    const fallbackOut = cat?.max_output ?? null;
    ctx.db.realModel.set({
      provider: pid,
      model: bare,
      name: name !== "" ? name : (row?.name ?? bare),
      supports_vision: vision ?? (row?.supports_vision ?? 0),
      max_input_tokens:
        ctxWin === undefined ? (row?.max_input_tokens ?? fallbackCtx) : ctxWin,
      max_output_tokens:
        maxOut === undefined ? (row?.max_output_tokens ?? fallbackOut) : maxOut,
      // 已存在行保留原 hidden:渠道页保存(整批/单行)只动「登记态 + 声明字段」,
      // 不该重置部署页设的 hidden=1(不列入 /v1/models)。否则改个名字/窗口就把
      // 隐藏模型重新推回模型列表(2026-12-19 用户实测)。新行才默认 0。
      // 真正的 hidden 翻转走 setModelExposure 那条明确动作,这里不碰。
      hidden: row?.hidden ?? 0,
      // ⚠️ 2026-11-08:并发是**每凭据**的;老行保留原值,新行按供应商缺省
      // (workbuddy=2,其余 1),别一律写 1。
      concurrency: row && row.concurrency > 0 ? row.concurrency : defaultConcurrencyOf(pid),
      supported_reasoning_efforts:
        cat === undefined || cat.reasoning_efforts === null
          ? (row?.supported_reasoning_efforts ?? null)
          : serializeReasoningEfforts(cat.reasoning_efforts),
      reasoning_allows_off:
        cat === undefined || cat.reasoning_allows_off === null
          ? (row?.reasoning_allows_off ?? null)
          : cat.reasoning_allows_off,
    });
    return !row;
  }

  // ⚠️ **刷新语义拆分(用户原话:「拆分原来合并的刷新语义……签到仍然是手动」)**:
  // 原来 `syncChannel` 把「目录 + 签到 + 额度」拧成一次调用,页面只要碰一处就三件事
  // 全跑。现在拆出三段私有实现,公开方法各只跑一段:
  //   - {@link runCatalogSegment} → `syncChannelCatalog`(展开卡片才拉目录,不额度不签到);
  //   - {@link runCheckinSegment} → 只留在 `syncChannel`(签到是显式动作,手动点才跑);
  //   - {@link runQuotaSegment}  → `syncChannelQuota` / `syncAllQuota`(打开页面/点刷新只刷额度)。
  // `syncChannel` 自身仍三段全跑 —— 给既有调用方兜底,行为与拆分前逐字一致。
  //
  // ⚠️ **顺序约定**:checkin 必须排在 quota **之前**(签到会真的加积分,额度要在签后采,
  // 否则用户会看到「已领取 100 积分」而页首积分纹丝不动)。这顺序只在三合一的
  // `syncChannel` 内部成立;单跑 `syncChannelQuota` 时本就不涉及签到,无顺序问题。

  /** ① 模型目录段:per-vendor 上游目录,不烧额度。 */
  async function runCatalogSegment(
    pid: string,
    forced: boolean,
    accounts: Array<{ index: number; cred: Credential }>,
  ): Promise<{
    written: number;
    count: number;
    message: string;
    missing: string[];
    errors: Record<string, string>;
    catalog: { status: string; reason: string; count: number; source: string | null };
  }> {
    // ── 插件渠道（用户 2026-12-16 定案）────────────────────────────────────
    // 插件渠道的目录来自插件 `provider.models`（`chCatalogFetch` 已优先插件分支），
    // 与 SenseNova 一样走「候选态」：目录只进 catalogRows，不自动勾选。
    // ⚠️ 判据用 `pluginBindingOf(pid)`（宿主注入的 `ctx.pluginChannelOf`），
    // 与额度/签到两处的插件派发同源；未绑定/未注入 → undefined → 下面的原生门禁
    // 行为逐字不变。
    // ⚠️ 以前的 `CH_CATALOG_PROVIDERS` 门禁把插件渠道整个挡在外面，UI 只能走
    // `pluginModels → setChannelModels` 整批 INSERT（新模型自动勾选、消失旧模型
    // 只在提交清单里才删）—— 那正是本次要绕开的路径，不能简单沿用。
    const pluginBound = pluginBindingOf(pid) !== undefined;
    if (!pluginBound && !CH_CATALOG_PROVIDERS.has(pid)) {
      return {
        written: 0,
        count: 0,
        message: "模型目录:缺项(该渠道没有 upstream_catalog 的能力声明)",
        missing: ["catalog"],
        errors: {},
        catalog: { status: "missing", reason: "该渠道无上游目录协议", count: 0, source: null },
      };
    }
    // 插件渠道**没有 vault 凭据行**（登录态在插件里），账号检查必须跳过；
    // 插件目录钩子 `pluginModels(providerId)` 本就不按账号走。
    if (!pluginBound && accounts.length === 0) {
      return {
        written: 0,
        count: 0,
        message: `模型目录:${pid} 下没有账号,跳过`,
        missing: [],
        errors: {},
        catalog: { status: "skipped", reason: "没有账号", count: 0, source: null },
      };
    }
    const failures: string[] = [];
    let count = 0;
    let written = 0;
    let warns: string[] = [];
    // 插件渠道不遍历账号：目录与账号无关，用一个占位 username 走冷却/单飞即可
    // （`pluginCatalogResultOf`/`catalogAccountOf` 对插件分支都不读 username）。
    const pulls = pluginBound ? [accounts[0]?.cred.username ?? ""] : accounts.map((a) => a.cred.username);
    for (const username of pulls) {
      try {
        const res = await chAwaitCatalog(pid, username, forced);
        // 落库：刷新必须真能刷新模型目录。只有成功拿到 res 才走到这里（失败被 catch
        // 吞掉、根本不调 mergeCatalog），所以删除只发生在「真的拿到了目录」的轮次。
        // 不插入新模型；非空目录里消失的已登记行由 mergeCatalog 删除（用户定案）。
        const pdef = ctx.registry.getProvider(pid);
        count = mergeCatalog(pid, res.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid);
        warns = res.warnings;
        written += 1;
        break;
      } catch (err) {
        failures.push(`${username}:${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const allFailed = failures.length === pulls.length;
    const catalog = allFailed
      ? { status: "failed", reason: failures[0] ?? "全部账号失败", count: 0, source: null }
      : { status: "ok", reason: `上游 ${count} 个模型,已写入库`, count, source: "api" };
    const message = allFailed
      ? `模型目录没拉到(${failures[0] ?? "全部账号失败"})`
      : `模型目录 ${count} 个(来源:上游 API)${warns.length > 0 ? `(降级:${warns[0]})` : ""}`;
    return { written, count, message, missing: [], errors: {}, catalog };
  }

  /** ② 签到段:仅 `syncChannel` 调用(独立额度/目录方法绝不调用)。 */
  async function runCheckinSegment(
    pid: string,
    accounts: Array<{ index: number; cred: Credential }>,
  ): Promise<{
    summary: {
      supported: boolean;
      claimed: number;
      already: number;
      skipped: number;
      failed: number;
      credit: number;
      errors: string[];
      message: string | null;
    };
    part: string | null;
  }> {
    const protocol = ctx.registry.getProvider(pid)?.protocol?.toLowerCase() ?? "";
    const checkinCapable = checkinSupported(protocol);
    const summary: {
      supported: boolean;
      claimed: number;
      already: number;
      skipped: number;
      failed: number;
      credit: number;
      errors: string[];
      message: string | null;
    } = {
      supported: checkinCapable,
      claimed: 0,
      already: 0,
      skipped: 0,
      failed: 0,
      credit: 0,
      errors: [] as string[],
      message: null,
    };
    let part: string | null = null;
    if (checkinCapable) {
      if (accounts.length === 0) {
        summary.message = `${pid} 下没有账号,跳过签到`;
      } else {
        try {
          const claim = await methods.checkinClaim(pid, true);
          const rows = (claim.accounts ?? []) as CheckinClaimRow[];
          summary.claimed = rows.filter((r) => r.status === "claimed").length;
          summary.already = rows.filter((r) => r.status === "already").length;
          summary.skipped = rows.filter((r) => r.status === "skipped").length;
          summary.failed = rows.filter((r) => r.status === "failed").length;
          // `credit` = **本次真的领到的积分合计**(同一口径);不是账号总余额。
          summary.credit = rows.reduce((s, r) => s + Number(r.credit ?? 0), 0);
          summary.errors = rows
            .filter((r) => r.status === "failed")
            .map((r) => String(r.message ?? "").slice(0, 300));
          // 记账落库失败（2026-12-05 用户定案）：积分已到账，但凭据里的领取时刻没写进去，
          // 额度探针只能从查询时刻粗估到期（误差可达一天）。必须在汇总里说出来，
          // 否则用户永远不知道「额度显示不准」是记账坏了导致的。
          const persistFailed = rows.filter(
            (r) => typeof r.persist_warning === "string" && r.persist_warning !== "",
          );
          if (persistFailed.length > 0) {
            summary.message =
              `签到成功但 ${persistFailed.length} 个账号的领取时刻落库失败` +
              `（额度到期时间可能不准）：${persistFailed[0]!.persist_warning!.slice(0, 200)}`;
          }
        } catch (err) {
          summary.message = `签到失败:${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
        }
      }
      // 签到结果必须**说到听到了什么**:领到多少 / 今天早就签过 / 压根没启用,
      // 三种情况文案都不同。揉成一句「已签到」会让用户天天以为领到了。
      if (summary.message) {
        part = summary.message;
      } else if (summary.claimed > 0) {
        const tail = summary.credit > 0 ? `,共 ${summary.credit} 积分` : "";
        part = `已签到领取 ${summary.claimed} 个账号${tail}`;
      } else if (summary.already > 0) {
        part = `今日已签到(${summary.already} 个账号,无需重复领取)`;
      } else if (summary.failed > 0) {
        part = `签到失败:${summary.errors[0] ?? "未知原因"}`;
      } else {
        part = "该渠道今日未领取(各账号被跳过,原因见渠道页各行)";
      }
    }
    return { summary, part };
  }

  /** ③ 额度段:trae/workbuddy(+minimax)真探针;失败逐账号记 errors。 */
  async function runQuotaSegment(
    pid: string,
    forced: boolean,
    accounts: Array<{ index: number; cred: Credential }>,
  ): Promise<{
    probed: number;
    written: number;
    message: string;
    missing: string[];
    errors: Record<string, string>;
    quota: { status: string; reason: string };
  }> {
    const errors: Record<string, string> = {};
    // ⚠️ `errors` 是**账号级 map**(`"<provider>/<username>" → 原因`),
    // 同一形状:页面据此逐条报「哪个账号为什么没采到」,而不是甩一句汇总。
    // 2026-12-23 修：额度能力 = 内置额度协议集合 **或** 已绑定插件渠道（走 auth.usage）。
    // 之前只认 CH_QUOTA_PROVIDERS，插件渠道（workbuddy-ai / workrally 等）的额度
    // 探针分支（chQuotaFetch 的 plugin 分支）永远走不到 → 卡头「未采集」、账号行
    // 没有「剩余额度 / 最近到期」。
    if (!quotaCapable(pid)) {
      return {
        probed: 0,
        written: 0,
        message: "额度:缺项(该渠道无额度协议,仅 trae/workbuddy 有)",
        missing: ["quota"],
        errors,
        quota: { status: "missing", reason: "该渠道无额度协议" },
      };
    }
    if (accounts.length === 0) {
      return {
        probed: 0,
        written: 0,
        message: `${pid} 下没有账号,跳过额度`,
        missing: [],
        errors,
        quota: { status: "skipped", reason: "没有账号" },
      };
    }
    const probed = accounts.length;
    let written = 0;
    /** 拿到了快照、但**没有到期时间**的账号（用户 2026-11-16 定案：不算成功）。 */
    let noExpiry = 0;
    // codearts（2026-12-24 用户「需要读取剩余积分数值」）：只展示剩余、不采信到期
    //（插件给「查询时刻+24h」相对估算，展示与调度表 expires_at 一律 null）→ 读到
    // remaining 即算「读到」，到期未知只在回执 reason 里说明，不记 error、不让
    // syncAllQuota 因「到期未知」误报 ok:false。调度侧仍无 expires_at（默认 P3）。
    const expiryUntrusted = EXPIRY_UNTRUSTED_PROVIDERS.has(pid);
    for (const acc of accounts) {
      const snap = await chAwaitQuota(pid, acc.cred.username, forced);
      // ⚠️ **到期时间是必读项**（2026-11-16 用户定案：「syncAllQuota，对于非 openai
      // 供应商必须全部读到数据」）。
      //
      // 只判 `remaining` 是不够的：`remaining` 有的渠道（sensenova 通用池、minimax
      // 充值包）能拿到数字却**永远没有到期**，于是 `chQuotaTableForScheduler()` 写出的
      // 那行没有 `expires_at` 键 → 调度器 `_expiryMap` 算不出到期 → due-first 的排序键
      // 全并列 → 退化成 members 配置序（`deepseek-flash` 恒走 trae）。用户看到的就是
      // 「没读到到期时间就路由了」。
      //
      // 所以这里把「到期」提升为硬性成功口径：没有 `expires_at` 就当这条**没读到**，
      // 记进 errors 让页面能看见到底缺什么，而不是把它算进 `written` 骗过上层。
      // 例外只有 codearts（见上）：它的 remaining 是上游真实值、到期是估算不采信。
      const hasExpiry =
        snap !== null &&
        snap !== undefined &&
        typeof (snap as { expires_at?: number | null }).expires_at === "number" &&
        (snap as { expires_at: number }).expires_at > 0;
      if (snap && snap.error === null && snap.remaining !== null) {
        if (hasExpiry || expiryUntrusted) {
          written += 1;
          if (!hasExpiry) noExpiry += 1; // 到期未知：仅统计，回执 reason 里说明
        } else {
          noExpiry += 1;
          errors[credentialKey(pid, acc.cred.username)] = "已取到额度但缺到期时间(到期未知)";
        }
      } else {
        errors[credentialKey(pid, acc.cred.username)] = snap?.error ?? "无密钥";
      }
    }
    // `ok` 的口径是**全部账号都读到了额度且读到了到期**。少一个都不算 ok ——
    // 上层 `syncAllQuota` 的 `ok` 与预热门的重试判定都依赖这个严格口径。
    // codearts 例外（见上）：读到剩余即算读到。
    const expiryUnknownNote = expiryUntrusted && noExpiry > 0 ? "（到期未知，按无到期 P3 处理）" : "";
    const quota = written === probed
      ? { status: "ok", reason: `已刷新 ${written} 个账号额度${expiryUnknownNote}` }
      : {
          status: written === 0 ? "failed" : "partial",
          reason:
            noExpiry > 0
              ? `${written} 成功 / ${probed - written} 失败(其中 ${noExpiry} 个缺到期时间)`
              : `${written} 成功 / ${probed - written} 失败`,
        };
    const message = quota.status === "ok"
      ? `已刷新 ${written}/${probed} 个账号的额度`
      : noExpiry > 0
        ? `刷新不完整:${noExpiry} 个账号没有到期时间 —— ${Object.values(errors)[0] ?? "无结果"}`
        : `刷新失败:${Object.values(errors)[0] ?? "无结果"}`;
    return { probed, written, message, missing: [], errors, quota };
  }

  // ── 插件渠道签到（2026-12-14，channel 试点）──────────────────────────────
  /**
   * 该 provider 是否由插件驱动（宿主注入的 `ctx.pluginChannelOf` 判定）。
   * 未绑定 / 未注入 → `undefined`，调用方继续原生逻辑（行为逐字不变）。
   */
  const pluginBindingOf = (pid: string): ChannelPluginBinding | undefined => {
    if (pid === "") return undefined;
    try {
      return ctx.pluginChannelOf?.(pid);
    } catch {
      return undefined;
    }
  };

  /**
   * 该渠道是否具备额度读取能力（2026-12-23 修 workbuddy-ai「未采集」）。
   *
   * 判据 = 内置额度协议集合（trae/workbuddy/minimax/codearts/sensenova/astudio），
   * **或**已绑定且加载成功的插件渠道（额度走 `auth.usage` → `chQuotaFetch` 的
   * plugin 分支 → `quotaSnapshotOf`）。插件渠道的 provider id 是运行期才知道的
   * （workbuddy-ai / workrally / 第三方 minimax-code 等），不能靠把 id 写进
   * `CH_QUOTA_PROVIDERS` 解决 —— 那样每接一个新插件都要改一次常量。
   *
   * 之前 runQuotaSegment / getProviderPage / 账号行 / message 四处门禁只认
   * `CH_QUOTA_PROVIDERS`，插件渠道即使插件有 `auth.usage` 钩子也永远不探 →
   * 卡头「未采集」、账号行没有「剩余额度 + 最近到期」。
   */
  const quotaCapable = (pid: string): boolean =>
    CH_QUOTA_PROVIDERS.has(pid) || pluginBindingOf(pid) !== undefined;

  /**
   * 插件渠道的签到状态 → `ChannelCheckin`（只读）。
   *
   * 三态：`undefined` = 不是插件渠道（走原生）；否则给出扁平契约。
   * **不伪造**：插件说 `done` 才 `checked_in=true`；`failed` 进 error；
   * `ineligible`/`inactive` 进 reason；没有钩子 → `supported:false`。
   */
  const pluginCheckinStatusOf = async (pid: string): Promise<ChannelCheckin | undefined> => {
    const binding = pluginBindingOf(pid);
    if (binding === undefined) return undefined;
    const auth = ctx.pluginAuth;
    if (auth === undefined) return undefined;
    const base: ChannelCheckin = {
      supported: true,
      active: null,
      checked_in: null,
      did_checked_in: null,
      daily_credit: null,
      extra_credits: null,
      streak_days: null,
      reason: null,
      error: null,
    };
    // ⚠️ **逐账号查**（2026-12-16 用户报「wb 为什么没有多账号签到」）：
    // 旧实现只调一次 `pluginCheckin(provider, false)`（**不传 account**）⇒
    // 宿主 `accountSnapshotOf(pid, undefined)` 取 rows[0] ⇒ 明细只反映第一个号。
    //
    // 现在与总览页（`panel/panel.ts` 的 `pluginCheckinRowOf`）**共用**
    // `aggregatePluginCheckinOf` —— 两处各写一份必然口径漂移。
    const accounts = await checkinAccountsOf(pid).catch(() => []);
    const agg = await aggregatePluginCheckinOf(accounts, (username) =>
      auth.pluginCheckin(binding.pluginProvider, false, username),
    );
    if (agg.unsupported) {
      return {
        ...base,
        supported: false,
        reason: `插件 ${binding.pluginProvider} 不支持签到（无 auth.checkin 钩子）`,
      };
    }
    const rep = agg.representative;
    // 没有任何启用账号（或全查不到）⇒ 老字段留空，但把计数给出来。
    if (rep === null) {
      return {
        ...base,
        checked_in_count: agg.checkedIn,
        account_count: agg.total,
        ...(agg.total > 0 ? { accounts: agg.accounts } : {}),
      };
    }
    switch (rep.outcome) {
      case "claimed":
        return {
          ...base,
          active: true,
          checked_in: true,
          did_checked_in: true,
          daily_credit: rep.daily_credit,
          streak_days: rep.streak_days,
          ...(rep.message ? { message: rep.message } : {}),
          accounts: agg.accounts,
          checked_in_count: agg.checkedIn,
          account_count: agg.total,
        };
      case "done":
        return {
          ...base,
          active: true,
          checked_in: true,
          did_checked_in: false,
          streak_days: rep.streak_days,
          ...(rep.message ? { message: rep.message } : {}),
          accounts: agg.accounts,
          checked_in_count: agg.checkedIn,
          account_count: agg.total,
        };
      case "ineligible":
        return { ...base, reason: rep.message ?? "该插件账号不参与签到", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "inactive":
        return { ...base, active: false, reason: rep.message ?? "该插件当前没有签到活动", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "captcha":
        return { ...base, active: true, checked_in: false, reason: rep.message ?? "签到需要人机验证", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "failed":
        return { ...base, error: rep.message ?? "插件签到失败", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      default:
        // 插件没给 outcome（只给 message）：如实放 reason，不猜「已签/未签」。
        return { ...base, reason: rep.message ?? "插件未返回签到状态", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
    }
  };

  /**
   * 插件渠道的签到领取 → `ApiResult`（与原生 checkinClaim 同形）。
   *
   * ⚠️ 已知语义差异：magpie 的 `auth.checkin` **没有 claim 参数**，插件自己决定
   * 领不领。所以 `confirm=false`（干跑）在这里**也只能调钩子** —— 面板文案据
   * `confirm` 注明「插件侧无干跑，本次已调用其签到钩子」，绝不谎称没调用。
   *
   * ⚠️ **`account` 必须传**(2026-12-15 用户报「MiniMax 1/2 已签」)：不传时
   * 宿主侧 `accountSnapshotOf(providerId, undefined)` 取凭据表的 **rows[0]**
   * （第一个号）⇒ 整条渠道只签了第一个账号。多账号渠道（minimax 两个号）于是
   * 永远只领到一份奖励,面板显示「1/2 已签」。
   */
  const pluginCheckinClaimOf = async (
    pid: string,
    confirm: boolean,
    account?: string,
  ): Promise<ApiResult | undefined> => {
    const binding = pluginBindingOf(pid);
    if (binding === undefined) return undefined;
    const auth = ctx.pluginAuth;
    if (auth === undefined) return undefined;
    let result;
    try {
      // ⚠️ 带上 account：宿主按它精确匹配凭据行（不传 = rows[0]，只签第一个号）。
      result = await auth.pluginCheckin(binding.pluginProvider, true, account);
    } catch (err) {
      return { ok: false, provider: pid, message: err instanceof Error ? err.message : String(err) };
    }
    if (result.supported === false) {
      // ⚠️ **能力缺失，不是失败**（plugin-auth.ts 的契约原文）：
      // 「插件没有钩子时返回 {ok:true, supported:false}（能力缺失，不是失败）」。
      // 这里用 `unsupported: true` 标出来，让「全部签到」能把它**跳过**（不摆失败行）——
      // 与概览卡的口径一致（pluginCheckinRowOf 在 supported===false 时返回 null → 整行隐藏）。
      return {
        ok: false,
        unsupported: true,
        provider: pid,
        message: `插件 ${binding.pluginProvider} 不支持签到（无 auth.checkin 钩子）`,
      };
    }
    if (!result.ok) {
      return { ok: false, provider: pid, message: result.error ?? "插件签到失败" };
    }
    const claimed = result.outcome === "claimed";
    const already = result.outcome === "done";
    // 幂等重跑：插件说 done（今天已签）不是失败 —— 与原生 already 同口径。
    const ok = claimed || already || result.outcome === "ineligible" || result.outcome === "inactive";
    const parts: string[] = [];
    if (claimed) parts.push("已签到");
    else if (already) parts.push("今日已签");
    if (result.credit !== undefined && result.credit > 0) parts.push(`积分 ${result.credit}`);
    if (result.message) parts.push(result.message);
    const message =
      parts.join(" · ") ||
      (result.outcome === "failed" ? "签到失败" : "插件未返回签到结果");
    return {
      ok,
      provider: pid,
      ...(confirm ? {} : { dryRun: true }),
      message: confirm ? message : `干跑：插件侧无干跑语义，本次已调用其签到钩子；${message}`,
      ...(claimed ? { claimed: 1 } : {}),
      ...(already ? { already: 1 } : {}),
      // ⚠️ credit 透出（2026-12-15 修「minimax 1/2 已签」）：逐账号领取时
      // 需要把各账号的积分**加起来**（原生路径就是求和）。`ApiResult` 允许
      // 任意键，这里带上原始积分数字。
      ...(typeof result.credit === "number" && result.credit > 0 ? { credit: result.credit } : {}),
    };
  };

  /**
   * 插件渠道的**逐账号**签到领取（2026-12-15 用户报「MiniMax 1/2 已签」）。
   *
   * ⚠️ **为什么必须逐账号**：magpie 的 `auth.checkin` 一次只签**一个**凭据行，
   * 而宿主侧不传 `account` 时取的是凭据表的 **rows[0]**（第一个号）⇒
   * 「全部签到」只领到第一个账号的奖励，面板显示「1/2 已签」。
   * 原生路径（`checkinClaim` 下方）本来就是**逐账号**跑的，插件路径也得对齐 ——
   * 否则同一个按钮在插件化后语义静默劣化。
   *
   * 逐账号的结果**互不遮蔽**（与原生 `checkinClaimOne` 同一纪律）：一个账号
   * 失败不影响其它账号领取；失败的账号仍要在消息里点名。
   *
   * @param usernames 本轮要签的账号（不给 = 全部账号）。
   * @returns 聚合结果（`claimed`/`already` 计数 + 人话消息）。
   */
  const pluginCheckinClaimAllOf = async (
    pid: string,
    confirm: boolean,
    usernames: string[],
  ): Promise<ApiResult | undefined> => {
    const binding = pluginBindingOf(pid);
    if (binding === undefined) return undefined;
    const auth = ctx.pluginAuth;
    if (auth === undefined) return undefined;

    let claimedN = 0;
    let alreadyN = 0;
    let creditSum = 0;
    const failures: string[] = [];
    const parts: string[] = [];

    for (const username of usernames) {
      const one = await pluginCheckinClaimOf(pid, confirm, username);
      if (one === undefined) return undefined; // 不是插件渠道 → 交回原生
      // ⚠️ 插件没有签到钩子 = **能力缺失，不是失败**（与概览卡同一口径）：
      // 整条渠道跳过，不摆失败行。
      if (one.unsupported === true) return one;
      if (one.ok) {
        const claimed = one.claimed === 1;
        if (claimed) claimedN += 1;
        else if (one.already === 1) alreadyN += 1;
        const credit = Number(one["credit"] ?? 0);
        if (Number.isFinite(credit) && credit > 0) creditSum += credit;
      } else {
        failures.push(`${username}:${one.message ?? "签到失败"}`);
      }
      const detail = one.message ?? (one.ok ? "签到完成" : "签到失败");
      parts.push(`${username}:${detail}`);
    }

    // ok 口径与原生一致：**至少一个账号成功**就算 ok；全失败 → ok=false，
    // 且失败原因必须完整输出（用户 2026-11 定案）。
    const ok = claimedN + alreadyN > 0 && failures.length === 0;
    const summaryParts: string[] = [];
    if (claimedN > 0) summaryParts.push(`已领取 ${claimedN} 个账号`);
    if (alreadyN > 0) summaryParts.push(`今日已签 ${alreadyN} 个`);
    if (creditSum > 0) summaryParts.push(`积分合计 ${creditSum}`);
    const message =
      failures.length > 0
        ? `签到失败:${failures.join("；")}`.slice(0, 300)
        : summaryParts.length > 0
          ? summaryParts.join(" · ")
          : parts.length > 0
            ? parts.join(" · ")
            : "该渠道今日未领取";
    return {
      ok,
      provider: pid,
      count: usernames.length,
      claimed: claimedN,
      already: alreadyN,
      ...(confirm ? {} : { dryRun: true }),
      message: confirm ? message : `干跑：插件侧无干跑语义，本次已调用其签到钩子；${message}`,
    };
  };

  // ── 面板方法(self 引用 methods.checkinClaim 继续有效)──
  const methods = {
    /**
     * 拉上游模型目录(**只读**动作)。
     *
     * ⚠️ `decl` 是给「**还没保存**的供应商」用的:用户在新建卡片里填了 base_url/协议、
     * 点「获取可用模型」时,provider 行还不存在。用本次表单给的地址去探测,但
     * **绝不因此建 provider 行**(2026-10-24 用户反馈「点击获取可用模型会导致提供商被创建」)
     * —— 声明落库只发生在「保存」({@link upsertModelProvider})。
     */
    async fetchModels(
      id: string,
      _force?: boolean,
      decl?: { baseUrl?: string | null; protocol?: string | null } | null,
    ): Promise<ApiResult> {
      const pid = String(id ?? "");
      const row = ctx.db.provider.get(pid);
      const saved = ctx.registry.getProvider(pid) ?? (row
        ? { id: row.id, baseUrl: row.base_url, protocol: row.protocol, envPrefix: row.env_prefix }
        : null);
      if (!saved && !decl) return { ok: false, message: `未知 provider ${pid}` };
      // 表单里填了就以表单为准(用户可能正在改地址);没填才回落到已保存的值。
      const baseUrl = String(decl?.baseUrl ?? "").trim() || saved?.baseUrl || "";
      const protocol = String(decl?.protocol ?? "").trim() || saved?.protocol || "openai";
      // ── 渠道分支:有模型目录采集的渠道(CH_CATALOG_PROVIDERS) ──────────────
      // trae = wire(get_detail_param) ∪ remote(/models)、
      // workbuddy = /v3/config(CN 回退 personal/models)、sensenova = token/v1/models。
      // minimax = **内置固定名单**(catalog.ts 的 MINIMAX_BUILTIN_MODELS,不打上游),
      // 2026-11-08 补进能力清单,否则展开卡片时内置目录永远合并不进页面。
      // 这些端点全是配置/元数据接口,**不烧额度**(用户 m12222 的诉求)。
      if (CH_CATALOG_PROVIDERS.has(pid)) {
        const accounts = await refreshAccountsOf(pid);
        if (accounts.length === 0) {
          return { ok: false, message: `${pid} 下没有账号,没有密钥可以拿去拉上游目录。` };
        }
        // 逐账号拉,第一个成功的算(`_fetch_models` 同一口径:目录是账号无关的,
        // 只要有一个账号能拉到就能展示)。
        const failures: string[] = [];
        let result: CatalogResult | null = null;
        const pulls = accounts.map((a) => a.cred.username);
        for (const username of pulls) {
          try {
            result = await chAwaitCatalog(pid, username, _force === true);
            break;
          } catch (err) {
            failures.push(`${username}:${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (result === null) {
          return {
            ok: false,
            message: `上游目录拉取失败(${failures.length} 个账号;示例:${failures[0] ?? "无账号"})`,
          };
        }
        const warnNote = result.warnings.length > 0 ? `(降级:${result.warnings[0]})` : "";
        const entries = result.entries.map((e) => ({
          id: e.id,
          name: e.name,
          vision: e.vision,
          context_window: e.context_window,
          max_output: e.max_output,
        }));
        mergeCatalog(pid, result.entries, baseUrl, protocol);
        // 与 getProviderPage 同一口径:上游目录 ∪ 已登记(勾选 = 在表里)。
        const models: CatalogModel[] = mergedChannelModels(pid);
        const registeredCount = models.filter((m) => m.exposed).length;
        const extra = registeredCount > 0 ? "" : ";还没有登记任何模型(勾选后保存)";
        return {
          ok: true,
          fetched: true,
          count: entries.length,
          message: `上游返回 ${entries.length} 个模型${warnNote}${extra}`,
          models,
        };
      }
      // 探测的是 base_url,协议不设门禁 ——
      // 有 http(s) base_url 的渠道都能探测;私有协议渠道没有统一 /models 接口。
      const base = baseUrl;
      if (!base) {
        return { ok: false, message: "这家没有 base_url:请求由本机私有协议适配器转成私有协议,没有统一的 /models 接口可探测。模型清单以库里已登记的为准。" };
      }
      let u: URL;
      try {
        u = new URL(base);
      } catch {
        return { ok: false, message: `base_url 不是可探测的 http(s) 地址:${base}` };
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { ok: false, message: `base_url 不是可探测的 http(s) 地址:${base}` };
      }
      // 取第一条有明文密钥的凭据去探测(`_probe_credential`)。
      //
      // ⚠️ **取不到密钥不拦**(2026-10-24):本地/内网网关常常**本来就不需要密钥**
      // (minimax2api、各类自建代理),为「没填密钥」直接拒绝等于把这类上游挡在门外。
      // 有没有密钥看上游自己答什么:200 = 它不要密钥,401 = 它要。
      const creds = await ctx.vault.list(pid);
      let bearerKey: string | null = null;
      for (const c of creds) {
        const secret = await ctx.vault.secret(pid, c.username);
        if (typeof secret === "string" && secret !== "") {
          bearerKey = secret;
          break;
        }
      }
      const root = base.replace(/\/+$/, "");
      const first = await probeProviderModels(`${root}/models`, bearerKey);
      let probe: typeof first = first;
      // ⚠️ **不做任何自动补全/猜测**(2026-10-24 用户定案):地址填错、上游没有该接口时
      // 就**原样报错**,把探测到的现象讲清楚(HTTP 状态、是不是网页、JSON 认不出的原因),
      // 由用户自己决定改哪个地址。自动补 `/v1`、自动换路径都属于「替用户猜」——
      // 猜对了是运气,猜错了会写进库一份错模型表,比报错更难排查。
      if (!probe.ok) {
        return { ok: false, message: probe.message };
      }
      const catalogEntries = probe.entries;
      mergeCatalog(pid, catalogEntries, baseUrl, protocol);
      const models: CatalogModel[] = mergedChannelModels(pid);
      const registeredCount = models.filter((m) => m.exposed).length;
      const extra = registeredCount > 0 ? "" : ";还没有登记任何模型(勾选后保存)";
      return {
        ok: true,
        fetched: true,
        count: catalogEntries.length,
        message: `上游返回 ${catalogEntries.length} 个模型${extra}`,
        models,
      };
    },
    /**
     * 模型目录**整批保存** —— 对齐 `POST /providers/{id}/exposure`。
     *
     * As One 原来只有逐行 `setModelExposure(provider, model, exposed)`:它只翻
     * `hidden` 一个位,于是「名称 / 视觉 / 上下文 / 最大输出」这四个**声明字段
     * 改了存不住**(用户在表格里勾了视觉,保存后又被刷回上游那一份)。原因是
     * 提交体本来就带这四个字段,这里按同一口径整批写。
     *
     * ⚠️ 清单外 = 删行(不是隐藏):「提交清单 = 成员名单」是整批替换语义,
     * 取消勾选就是从 `real_model` 摘掉。
     *
     * ⭐ **2026-10-18(m04740)语义:删行即连锁摘除** —— 以前这里在「被逻辑模型
     * 引用」时**整批拒绝**并点名让用户先去「逻辑模型」页手动摘。那是
     * 引入连锁摘除**之前**的旧口径。现在的做法是:删之前先把这一档从所有逻辑
     * 模型的 `members` 里摘掉(保序,顺序即 priority 不变),再删行 ——
     * 用户不再需要先跑一趟别的页面,也不会留下指向空气的悬空档位。
     *
     * ⚠️ 提交 id 指向别家供应商时**静默忽略该行**(同款 `continue`),
     * 不再整批报错:一个客户端顺手把整张目录表发过来时,别家的行不该让它失败。
     */
    async setChannelModels(provider: string, models: ChannelModelSpec[]): Promise<ApiResult> {
      const pid = String(provider ?? "").trim();
      if (!pid) return { ok: false, message: "provider 不能为空" };
      const list = Array.isArray(models) ? models : [];

      // ── 1. 解析提交清单:完整 id → 裸名(裸名带斜杠时无法分辨归属) ──────────
      const wanted = new Map<string, ChannelModelSpec>();
      for (const raw of list) {
        const full = String(raw?.id ?? "").trim();
        // 按第一个斜杠切:AStudio 的 zhipu/glm-5.3 这类带斜杠裸名才不会被
        // 误拆成 owner=`astudio/zhipu`(≠ pid → 整行被静默丢弃)。见 splitChannelModelId。
        const { owner, bare } = splitChannelModelId(full, pid);
        if (bare === "") return { ok: false, message: `模型 id 为空:${full || "(空)"}` };
        if (owner !== pid) continue; // 别家的行静默忽略(同款)
        wanted.set(bare, raw);
      }

      // ── 2. 清单外 = 删行(先连锁摘除档链引用,不再 409) ────────────────────
      const existing = ctx.db.realModel.listByProvider(pid);
      const stale = existing.filter((r) => !wanted.has(r.model));
      let strippedTotal = 0;
      for (const r of stale) {
        strippedTotal += deps.stripMemberFromLogicalModels(`${pid}/${r.model}`);
      }

      // ── 3. upsert 清单内(含四个声明字段) ───────────────────────────────
      let added = 0;
      for (const [bare, spec] of wanted) {
        if (upsertRealModelRow(pid, bare, spec)) added += 1;
      }

      // ── 4. 删清单外 ────────────────────────────────────────────────────
      for (const r of stale) ctx.db.realModel.delete(pid, r.model);
      try {
        ctx.scheduler.invalidate(); // 成员变了 → 档链要重算
      } catch {
        /* 缓存失效失败不影响保存结果 */
      }
      ctx.syncRegistry();

      // 三段计数(新登记 / 删除 / 连锁摘除)都要说出来 ——
      // 只报「共 N 个」会让用户以为被删的模型是静默消失的。
      const parts = [`共 ${wanted.size} 个模型`];
      if (added > 0) parts.push(`新登记 ${added} 个`);
      if (stale.length > 0) parts.push(`删除 ${stale.length} 个`);
      if (strippedTotal > 0) parts.push(`从逻辑模型档链连锁摘除 ${strippedTotal} 处`);
      return {
        ok: true,
        provider: pid,
        count: wanted.size,
        changed: [...wanted.keys()].map((m) => `${pid}/${m}`),
        message: `模型表已更新:${parts.join(",")}`,
      };
    },
    /**
     * 单行实时保存 —— 用户 2026-10-31 定案:四页(Trae/WorkBuddy/SenseNova/MiniMax)
     * 删掉「撤销 / 保存」按钮,勾选、改名、改上下文窗口、改最大输出、勾视觉**当场落库**。
     *
     * ⚠️ 与 {@link setChannelModels} 刻意分离:那个是**整批替换**(清单外 = 删行),
     * 实时保存一次只带一行,套用整批语义会把用户没在看的模型全删掉。
     * 这里按 (provider, model) 单行 upsert;`patch.exposed === false` 才删这一行,
     * 并且**照旧先做连锁摘除**(与整批删行同口径,不留下指向空气的档位)。
     *
     * ⚠️ 只碰模型表:不动凭据、不打上游、不写请求日志。失败一律如实回 message。
     */
    async setChannelModel(provider: string, patch: ChannelModelPatch): Promise<ApiResult> {
      const pid = String(provider ?? "").trim();
      if (!pid) return { ok: false, message: "provider 不能为空" };
      const full = String(patch?.id ?? "").trim();
      if (full === "") return { ok: false, message: "模型 id 为空" };
      // 与整批保存同一口径(第一个斜杠),带斜杠裸名(zhipu/glm-5.3)不再被误拆。
      const { owner, bare } = splitChannelModelId(full, pid);
      if (bare === "") return { ok: false, message: `模型 id 为空:${full}` };
      // 别家的行静默忽略(与整批保存同款:客户端顺手带上整张目录表时不该报错)。
      if (owner !== pid) {
        return { ok: true, provider: pid, count: 0, changed: [], message: "" };
      }

      // ── 取消登记 = 删这一行(先摘逻辑模型档链,再删) ──────────────────────
      if (patch.exposed === false) {
        const existed = ctx.db.realModel.get(pid, bare) !== null;
        if (!existed) {
          return { ok: true, provider: pid, count: 0, changed: [], message: "" };
        }
        const stripped = deps.stripMemberFromLogicalModels(`${pid}/${bare}`);
        ctx.db.realModel.delete(pid, bare);
        try {
          ctx.scheduler.invalidate();
        } catch {
          /* 缓存失效失败不影响保存结果 */
        }
        ctx.syncRegistry();
        const tail = stripped > 0 ? `,从逻辑模型档链连锁摘除 ${stripped} 处` : "";
        return {
          ok: true,
          provider: pid,
          count: 0,
          changed: [`${pid}/${bare}`],
          message: `已取消登记 ${pid}/${bare}${tail}`,
        };
      }

      // ── 登记 / 改声明字段 = 单行 upsert ────────────────────────────────
      const added = upsertRealModelRow(pid, bare, patch);
      try {
        ctx.scheduler.invalidate(); // 成员或声明字段变了 → 档链要重算
      } catch {
        /* 同上 */
      }
      ctx.syncRegistry();
      return {
        ok: true,
        provider: pid,
        count: 1,
        changed: [`${pid}/${bare}`],
        message: added ? `已登记 ${pid}/${bare}` : `已更新 ${pid}/${bare}`,
      };
    },
    /**
     * 单模型检测(对齐 `POST /providers/{id}/check-model`)。
     *
     * 只回答「这个模型有没有可调用账户」,**不打上游**。
     */
    async checkModel(provider: string, model: string): Promise<ApiResult> {
      const pid = String(provider ?? "").trim();
      const mid = String(model ?? "").trim();
      if (!pid || !mid) return { ok: false, message: "provider 与 model 都不能为空" };
      // 完整 id 去前缀:按第一个斜杠切,否则 astudio/zhipu/glm-5.3 会被剥成
      // 裸名 glm-5.3(库里那行是 zhipu/glm-5.3)→ 误报「未登记的模型」。
      const bare = splitChannelModelId(mid, pid).bare;
      const mv = deps.modelViewOf(pid, bare);
      if (!mv) return { ok: false, message: `未登记的模型:${pid}/${bare}` };
      const withKey = await accountsWithKey(pid);
      const usable = withKey.filter((a) => a.hasKey).length;
      const ok = usable > 0;
      return {
        ok,
        message: ok
          ? `${pid}/${bare} 可调用(该供应商下 ${usable} 个有密钥的账户)`
          : `${pid}/${bare} 没有可调用账户(该供应商下 ${withKey.length} 个账户,${usable} 个有密钥)`,
        provider: pid,
        changed: [],
      };
    },
    /**
     * SenseNova 账号列表(对齐 `GET /sensenova/accounts` → `_sensenova_accounts`)。
     *
     * 凭据投影,**无明文**。
     */

    /**
     * 额度只读面(对齐 `GET /api/quota`)。
     *
     * 数据源是采集器的内存快照(不实时打上游)—— 面板上显示的是「上次采集到的
     * 额度」,不是此刻的。
     */
    async getQuota(): Promise<QuotaRead> {
      // 数据源是采集器的**内存快照**(不实时打上游)—— 面板上显示的是「上次采集到
      // 的额度」,不是此刻的。
      const out: QuotaRead = { providers: [], total: 0, checked_at: null };
      for (const p of ctx.registry.listProviders()) {
        for (const acc of ctx.registry.listAccounts(p.id)) {
          const [, username] = splitRef(acc.credentialRef);
          const cached = chQuotaCache.get(`${p.id}/${username}`);
          const snap = cached?.snapshot ?? null;
          if (snap === null) continue;
          out.providers.push({
            provider: p.id,
            credential: acc.credentialRef,
            remaining: snap.remaining,
            limit: snap.limit,
            checked_at: Math.round((snap.fetched_at || 0)),
            error: snap.error,
          });
          out.total += snap.remaining ?? 0;
          out.checked_at = Math.round(snap.fetched_at || 0);
        }
      }
      return out;
    },
    async checkModels(id?: string): Promise<ApiResult> {
      const targets = id
        ? [String(id)]
        : ctx.registry.listProviders()
          .filter((p) => p.protocol === "openai")
          .map((p) => p.id);
      const checked: CatalogModel[] = [];
      const missing: string[] = [];
      for (const pid of targets) {
        const withKey = await accountsWithKey(pid);
        const usable = withKey.filter((a) => a.hasKey).length;
        // 与渠道页同一口径:勾选 = 在 real_model 表里(不是 !hidden)。
        for (const m of mergedChannelModels(pid)) {
          checked.push(m);
          if (m.registered && usable === 0) missing.push(m.id);
        }
      }
      return {
        ok: true,
        message: missing.length > 0
          ? `检查完成:${missing.length} 个模型无可调用账户(${missing.join(", ")})`
          : "检查完成:全部模型均有可调用账户",
        models: checked,
        count: checked.length,
      };
    },
    // ── 渠道页(Trae / WorkBuddy) ───────────────────────────────────────────

    async getProviderPage(provider: string, _fresh?: boolean): Promise<ProviderPage> {
      const pid = String(provider ?? "");
      // 每次进页先对齐一次本机登录态(m02117 自动登录;采纳后再读账号/模型,
      // 这样新采纳的凭据立刻反映在页面里)。
      const adoptMsg = await autoAdoptTrae(pid);
      const pdef = ctx.registry.getProvider(pid);
      const accounts = await channelAccountsOf(pid);
      const withKey = await accountsWithKey(pid);
      // ⚠️ 模型目录 = **上游目录 ∪ 已登记**(`_merge_catalog`),勾选 =
      // 在 `real_model` 表里。以前这里只读 `deps.realModelMap` 且拿 `!hidden` 当勾选态,
      // 于是一次刷新刷不出新模型、而被部署页取消列入的模型又显示成未勾选
      // (用户一保存就被删行)。见 mergedChannelModels 的说明。
      const models: CatalogModel[] = mergedChannelModels(pid);
      const clientPaths = await getClientPathsImpl();
      // 「自动发现并接入」的逐行 hint:库里已有 client_path.<channel> 时显示该已存路径
      // (表示「已接入客户端」),ProviderCard.searched 语义。
      const cpRow = clientPaths.channels.find((c) => c.channel === pid);
      const searchedHints = cpRow?.saved_path ? [`已接入客户端: ${cpRow.saved_path}`] : [];
      // 渠道页不主动打上游签到(只读页要轻,签到是显式动作);
      // 此处只判断能力,真值由 checkinStatus/checkinClaim 调用时给出。
      // supported 保持 false:刷新不会自动签到(As One 未接入刷新循环),
      // 不能让渲染层出现"刷新时顺带签到"徽标。
      const checkinProtocol = pdef?.protocol?.toLowerCase() ?? "";
      const checkinCapable = checkinSupported(checkinProtocol);
      const checkinBlock: ChannelCheckin = {
        supported: false,
        active: null,
        checked_in: null,
        did_checked_in: null,
        daily_credit: null,
        extra_credits: null,
        streak_days: null,
        reason: checkinCapable
          ? "支持签到(经 checkinStatus/checkinClaim 调用;渠道页刷新不会自动签到)"
          : "该渠道不支持签到",
        error: null,
      };
      // 渠道额度:trae/workbuddy 走内存快照(首次进页触发 gated 拉取,不阻塞响应;
      // 缓存/冷却语义见 snQuota)。其余渠道无额度子系统 → not_applicable。
      // 「未知 ≠ 0」:没拉到/没缓存时 left=null(渲染层不摆「剩余积分 0」),
      // 失败原因原样放 error(渲染层 warn-line 展示)。
      //
      // 2026-10-30:账号行改成「一行一个账号」后,`credits` 只够第一把账号用,
      // 故逐账号再带一份自己的快照(见下方 accountsWithCredits)—— 多账号时三行不能全摆同一份数字。
      let credits: ChannelCredits;
      if (quotaCapable(pid)) {
        const primary = withKey.find((a) => a.hasKey);
        if (!primary) {
          credits = {
            left: null, total: null, expires_at_ms: null, fetched_at_ms: 0,
            packages: [], expiring_soon: null, not_applicable: true, error: null,
          };
        } else {
          const cached = chQuotaCache.get(credentialKey(pid, primary.username));
          credits = cached
            ? chCreditsOf(cached.snapshot, cached.fetchedAtMs)
            : {
                left: null, total: null, expires_at_ms: null, fetched_at_ms: 0,
                packages: [], expiring_soon: null, not_applicable: false,
                error: "额度尚未拉取 —— 点上方「刷新」",
              };
          // 首次进页顺带拉一次(冷却闸门会挡住高频重复请求)
          chMaybeFetchQuota(pid, primary.username, false);
        }
      } else {
        credits = {
          left: null, total: null, expires_at_ms: null, fetched_at_ms: 0,
          packages: [], expiring_soon: null, not_applicable: true, error: null,
        };
      }
      // 账号行各带自己的额度快照(无额度子系统的渠道恒 null,渲染层就不摆右侧徽章)。
      // ⚠️ 按 `credential_key`(完整 "provider/username")查,不能用 label(裸用户名)。
      const accountsWithCredits: ChannelAccount[] = quotaCapable(pid)
        ? accounts.map((a) => {
            const cached = chQuotaCache.get(a.credential_key);
            return {
              ...a,
              credits: cached ? chCreditsOf(cached.snapshot, cached.fetchedAtMs) : null,
            };
          })
        : accounts;
      return {
        provider: pid,
        env_prefix: pdef?.envPrefix ?? `ONE_${pid.toUpperCase()}`,
        region: null,
        signed_in: accounts.length > 0,
        username: accounts[0]?.label ?? null,
        account: accounts[0]?.label ?? null,
        searched: searchedHints,
        credits,
        checkin: checkinBlock,
        maintenance: {
          enabled: refreshSupported(pid),
          interval_s: null,
          last_run_ts: null,
          result: null,
          error: null,
          reason: refreshSupported(pid)
            ? "令牌到期前可手动刷新(两段式:先干跑看清,再确认)"
            : "该渠道不需要令牌刷新",
        },
        models,
        // 契约值域是 modelsSourceLabel 认的那几个(api / mixed / router / error),
        // 判据逐条对齐来源标签的口径:
        // - 这一轮没拉到上游目录(或该渠道没有这条通路)→ "router"(仅已登记);
        // - 全是上游目录行 → "api";
        // - 上游目录 + 已登记(库里多出上游这一轮没有的模型)→ "mixed"。
        models_source: modelsSourceOf(pid, models),
        models_fetched_at_ms: catalogFetchedAt.get(pid) ?? null,
        models_count: models.length,
        message: [
          adoptMsg ? `${adoptMsg};` : "",
          quotaCapable(pid)
            ? ""
            : "该渠道无额度子系统,已展示该渠道的凭据与模型配置;签到经 checkinStatus/checkinClaim 调用",
        ]
          .filter(Boolean)
          .join(" "),
        // ⚠️ 目录的冷却状态**如实**给出(B2):页面要能说明「为什么刷新没打上游」。
        auto_refresh: catalogCooldownStateOf(pid),
        accounts: accountsWithCredits,
        client_paths: clientPaths.channels.filter((c) => c.channel === pid),
      };
    },
    async getChannelAccounts(provider: string): Promise<ChannelAccount[]> {
      const pid = String(provider ?? "");
      // 同 getProviderPage:读账号前先对齐一次本机登录态(采纳后列表即最新)。
      await autoAdoptTrae(pid);
      return channelAccountsOf(pid);
    },
    async checkinStatus(_provider: string, _index?: number): Promise<ChannelCheckin> {
      const pid = String(_provider ?? "");
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      // 扁平契约模板:未打上游的字段一律 null(诚实,不摆假数字)。
      const flat = (over: Partial<ChannelCheckin> & { supported: boolean }): ChannelCheckin => ({
        active: null,
        checked_in: null,
        did_checked_in: null,
        daily_credit: null,
        extra_credits: null,
        streak_days: null,
        reason: null,
        error: null,
        ...over,
      });

      // ── 插件分支（2026-12-14）：绑定命中就走插件 auth.checkin ──
      // ⚠️ 必须在 `checkinSupported(protocol)` 之前：插件渠道 protocol 恒为
      // `"plugin"`，先判能力会直接把「插件明明有 auth.checkin」短路成「不支持」。
      // 未绑定 / 宿主没注入 pluginAuth → undefined → 继续原生判定（行为不变）。
      const pluginStatus = await pluginCheckinStatusOf(pid);
      if (pluginStatus !== undefined) return pluginStatus;

      if (!pdef || !checkinSupported(protocol)) {
        return flat({ supported: false, reason: pid ? "该渠道不支持签到" : "渠道为空,不支持签到" });
      }

      const accounts = await checkinAccountsOf(pid);
      const withToken = accounts.filter((a) => a.token !== null && a.token !== "");
      if (withToken.length === 0) {
        return flat({ supported: true, reason: "该渠道没有带令牌的凭据,无法查询签到" });
      }

      // ⚠️ `_index` 给了就查**那一个账号**(2026-11-09:trae 概览改成逐账号查,
      // 需要按账号索引取状态);没给则沿用「代表账号」语义。
      // 2026-12-02:代表账号改成**启用优先** —— 停用的旧凭据(如被上游作废的
      // WorkBuddy 令牌)不该长期把 401 挂到渠道头上,看着像渠道坏了。
      const picked = pickRepresentativeAccount(withToken, _index);
      if (picked.account === null) {
        return flat({
          supported: true,
          reason: `${picked.reason}(该渠道共 ${accounts.length} 个凭据)`,
        });
      }
      const acc = picked.account;
      if (acc === undefined) {
        return flat({
          supported: true,
          reason: `账号序号不存在: ${String(_index)}(该渠道共 ${accounts.length} 个凭据)`,
        });
      }
      try {
        if (protocol === "trae") {
          // 设备号在登录时确定（2026-12-20 用户定案：移除派生）：
          // 凭据 raw 里的 device_id/machine_id 逐字用于 status/claim。
          const st = await traeCheckinStatus(
            {
              index: acc.index,
              username: acc.username,
              token: acc.token!,
              region: acc.region,
              extra: acc.extra,
            },
            { baseUrl: checkinBaseOf(pdef) ?? undefined },
          );
          return flat({
            supported: true,
            active: st.enable,
            checked_in: st.checked_in,
            did_checked_in: st.did_checked_in,
            daily_credit: st.credits,
            extra_credits: st.extra_credits,
            code: st.code,
            message: st.message ? st.message.slice(0, 300) : null,
          });
        }
        if (protocol === "codearts") {
          // CodeArts 两族：A 族网页 Cookie（签到/积分）与 B 族 AK/SK（IDE/CLI 推理）
          // CodeArts 签到状态只走 AK/SK 签名网关（B 族，见 codearts-ide.ts），
          // 与 workbuddy JWT 完全独立。不能落进下面的兜底分支 wbCheckinStatus ——
          // 那会把 AK 当 Bearer 发给 workbuddy，回 401 并把错误挂到 CodeArts 行上。
          const raw = (acc.extra ?? {}) as Record<string, unknown>;
          const accessKey = String(raw["accessKey"] ?? "");
          const secretKey = String(raw["secretKey"] ?? "");
          if (accessKey === "" || secretKey === "") {
            return flat({
              supported: true,
              reason: "该账号缺少 accessKey/secretKey，无法查询签到",
            });
          }
          // B 族（AK/SK 签名网关）签到 —— 只读状态也走这条干跑。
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
            { ...(checkinBaseOf(pdef) ? { baseUrl: checkinBaseOf(pdef)! } : {}), confirm: false },
          );
          // 只读状态:已签 = 有签到活动且上游说今天已领/已确认;否则 pending。
          // 活动不存在 / 上游失败都放 error,由本渠道行自己承担。
          if (res.code === -1 && /没有签到活动/.test(res.message)) {
            return flat({ supported: true, reason: "该渠道当前没有签到活动" });
          }
          // 干跑:有活动但还没签(或已领取未确认)—— 是「待签」,不是查询失败。
          if (res.code === -1) {
            return flat({
              supported: true,
              active: true,
              checked_in: false,
              daily_credit: res.credit > 0 ? res.credit : null,
              reason: res.already ? res.message : `今日可领取${res.credit > 0 ? ` ${res.credit} 积分` : ""}(未签)`,
            });
          }
          if (!res.already && res.code !== 0) {
            return flat({ supported: true, error: res.message });
          }
          return flat({
            supported: true,
            active: true,
            checked_in: res.already,
            daily_credit: res.credit > 0 ? res.credit : null,
            reason: res.already ? res.message : null,
          });
        }
        if (protocol === "astudio") {
          // AStudio 签到状态走 agent 站 Cookie 三件套干跑（零写），和模型 Bearer token 是两回事。
          // 本地 store 的今日记录优先：上游弹窗消失后仍能如实显示「今天已签」。
          const raw = (acc.extra ?? {}) as Record<string, unknown>;
          const local = readAstudioCheckin(raw);
          const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
          const cookieOf = (key: string): string => {
            const v = raw[key];
            return typeof v === "string" && v.trim() !== "" ? v.trim() : "";
          };
          // cookie_token 是 Cookie 三件套里的 SSO token（36 字符），与 secret 列的
          // modelBearerToken 不是同一个凭据；adopt 会跳过 extra.token，所以优先读
          // cookie_token，token 只作历史手填行的兜底。
          const cookies = {
            ssoSessionId: cookieOf("ssoSessionId"),
            accountId: cookieOf("accountId"),
            token: cookieOf("cookie_token") || cookieOf("token"),
          };
          if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
            return flat({ supported: true, reason: "该账号缺少 ssoSessionId/accountId/token，无法查询签到" });
          }
          try {
            const res = await astudioCheckin(
              { index: acc.index, username: acc.username, ...cookies, extras: raw },
              { ...(checkinBaseOf(pdef) ? { baseUrl: checkinBaseOf(pdef)! } : {}), confirm: false },
            );
            const checkedIn = res.already || (local !== null && local.day === today);
            return flat({
              supported: true,
              active: res.enabled,
              checked_in: checkedIn,
              daily_credit: res.credit > 0 ? res.credit : local?.credit ?? null,
              today_credit: res.credit > 0 ? res.credit : local?.credit ?? null,
              reason: res.message || null,
            });
          } catch (err) {
            return flat({
              supported: true,
              active: true,
              checked_in: local !== null && local.day === today,
              daily_credit: local?.credit ?? null,
              reason: err instanceof CheckinCredentialError
                ? err.message
                : (err instanceof Error ? err.message : String(err)).slice(0, 300),
            });
          }
        }
        if (protocol === "minimax") {
          // 走 minimaxAccountFor:401 时自动 refresh 续期并重试。
          const bound = await minimaxAccountFor(ctx.vault, pid, acc.username);
          if (bound === null) {
            return flat({ supported: true, reason: "该账号没有可用令牌" });
          }
          const panel = await minimaxSigninStatus(bound.account, {
            timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS,
            ...bound.httpOptions,
          });
          const claimed = panelClaimedToday(panel);
          const points = panelTodayPoints(panel);
          return flat({
            supported: true,
            active: true,
            checked_in: claimed,
            // panelTodayPoints 已改为「不论已签/未签都给当日真实积分」:
            // 已签读作「今天领到 X」,未签读作「今天可领 X」(两个字段同值,
            // 面板按 checked_in 的语境取用)。
            daily_credit: points,
            today_credit: points,
            reason: null,
            message: null,
          });
        }
        const st = await wbCheckinStatus(
          { index: acc.index, username: acc.username, token: acc.token!, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
          { baseUrl: checkinBaseOf(pdef) ?? undefined },
        );
        // 只读状态：`today_checked_in` 是上游权威口径，直接映射到 checked_in；
        // 「没有活动」(active=false) 才进 reason，不再把查不到当「已下线」。
        return flat({
          supported: true,
          active: st.active,
          checked_in: st.today_checked_in,
          daily_credit: st.daily_credit > 0 ? st.daily_credit : null,
          // `today_credit` 是「今日可得上限」，未签时也可能等于 daily_credit；
          // 透传原始值给面板显示「今日积分」，签到判断仍只看 today_checked_in。
          today_credit: st.today_credit > 0 ? st.today_credit : null,
          streak_days: st.streak_days > 0 ? st.streak_days : null,
          reason: st.active
            ? null
            : `该渠道当前没有签到活动${st.end_time !== null ? `（截止 ${st.end_time}）` : ""}`,
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof CheckinRegionError || err instanceof CheckinCredentialError) {
          // 确定性本地门禁(国际版 / 凭据缺字段):进 reason,不是上游失败。
          return flat({ supported: true, reason: msg.slice(0, 300) });
        }
        // 上游 4xx/5xx/网络/超时:进 error;reason 保持"代表账号"之外不猜测。
        return flat({ supported: true, error: msg.slice(0, 300) });
      }
    },
    async checkinClaim(_provider: string, _confirm: boolean, _index?: number): Promise<ApiResult> {
      const pid = String(_provider ?? "");
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      const confirm = _confirm === true;
      const fail = (message: string): ApiResult => ({ ok: false, provider: pid, message });

      // ── 插件分支（2026-12-14）：绑定命中就走插件 auth.checkin ──
      // 与 checkinStatus 同款：必须先于 `checkinSupported(protocol)`。
      //
      //
      // ⚠️ **逐账号**(2026-12-15 修「minimax 1/2 已签」):magpie 的
      // `auth.checkin` 一次只签一个凭据行,不点名时宿主取 rows[0] ⇒
      // 「全部签到」只领了第一个号的奖励。这里按原生路径同一口径**逐账号**跑:
      // 给了 `_index` 就只签那一个,没给就签全部。
      const pluginAccounts = await checkinAccountsOf(pid).catch(() => []);
      const pluginTargets =
        _index !== undefined
          ? pluginAccounts.filter((a) => a.index === _index)
          : pluginAccounts;
      if (pluginTargets.length > 0) {
        const pluginClaim = await pluginCheckinClaimAllOf(
          pid,
          confirm,
          pluginTargets.map((a) => a.username),
        );
        if (pluginClaim !== undefined) {
          // ⚠️ 2026-12-25：插件分支在这里直接 return，**到不了**下方原生分支的
          // `invalidateCheckinCache(pid)`（原生路径只在 `confirm && claimedN > 0`
          // 时打缓存）。不打缓存的话概览在本周期内继续命中「签之前」的旧值 ——
          // 正是「刚签完概览还显示未签」。
          // ⚠️ 与原生的一处**有意差异**：插件没有干跑语义（`pluginCheckinClaimOf`
          // 恒以 claim=true 调 `auth.checkin`，`confirm` 只改文案），所以只要
          // ok 就打缓存，不看 confirm。
          if (pluginClaim.ok) invalidateCheckinCache(pid);
          return pluginClaim;
        }
      }
      // ⚠️ 插件渠道**没有带令牌的账号**时:不算失败,按「无账号可签」如实说。
      // （原生路径下方对 `accounts.length === 0` 也是这个口径。）
      const pluginBinding = pluginBindingOf(pid);
      if (pluginBinding !== undefined && pluginAccounts.length === 0) {
        return fail("该渠道没有凭据,无法签到");
      }

      if (!pdef || !checkinSupported(protocol)) {
        return fail(pid ? "该渠道不支持签到" : "渠道为空,不支持签到");
      }

      // 用户 m16921:手动「全部签到」与自动 checkinAll 都走这个入口,真领取前
      // 先跑一次定时器的刷新闸门（needs_refresh 300s + 单飞,失败 fail-open）。
      // dry-run 只读,不刷令牌;checkinStatus/checkinOverview 也保持只读。
      if (confirm) {
        try {
          await refreshBeforeCheckin?.(pid);
        } catch (err) {
          console.warn(`[as-one] channels: checkin pre-refresh ${pid} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }

      const accounts = await checkinAccountsOf(pid);
      if (accounts.length === 0) {
        return fail("该渠道没有凭据,无法签到");
      }
      // 2026-12-02 m16865:无 index 时签全部账号(含停用);失效旧令牌已从 DB
      // 物理删除,不会再签出 401。代表账号仍启用优先(见 pickRepresentativeAccount),
      // 那只是 checkinStatus 的展示口径。显式点名(index)时照办。
      const picked = claimTargetsOf(accounts, _index);
      if (picked.targets.length === 0) {
        return fail(`${picked.reason}(该渠道共 ${accounts.length} 个凭据)`);
      }
      const targets = picked.targets;

      // 逐账号独立(一个失败不遮蔽其余)。
      const rows: CheckinClaimRow[] = [];
      /**
       * trae 设备号在登录时确定（2026-12-20 用户定案）：不同账号可能对应不同
       * 登录设备（客户端真机号或独立授权生成的设备号）。只有当后续账号与
       * 前一个设备级已签账号**明确共享同一设备号**时才短路，否则各账号按
       * 自己的登录设备执行；不能仅凭「本 chromium 同机」误跳独立设备号。
       */
      let spentTraeDevice: string | null = null;
      for (const acc of targets) {
        const accountDevice =
          pid === "trae" ? String(acc.extra?.["device_id"] ?? "") : "";
        if (spentTraeDevice !== null && accountDevice === spentTraeDevice) {
          rows.push({
            index: acc.index,
            provider: pid,
            username: acc.username,
            region: acc.region,
            status: "skipped",
            message: "本设备今日已签(同设备账号先签了);trae 按设备放行,一天只能签一个账号",
          });
          continue;
        }
        const row = await checkinClaimOne(pid, protocol, acc, checkinBaseOf(pdef) ?? undefined, confirm);
        rows.push(row);
        // 只有「设备已签」才记录该设备，后续明确同设备号账号可短路。
        if (pid === "trae" && row.device_checked_in === true && accountDevice !== "") {
          spentTraeDevice = accountDevice;
        }
      }

      const claimedN = rows.filter((r) => r.status === "claimed").length;
      const alreadyN = rows.filter((r) => r.status === "already").length;
      const failedRows = rows.filter((r) => r.status === "failed");
      // ⚠️ 真领取成功(claimed)后打掉该渠道的签到日缓存(2026-11-07):
      // 否则概览/渠道页在本周期内继续命中「未签」旧值,签完界面不更新。
      // already 不需要(状态没变);dry_run/failed 也不动缓存。
      if (confirm && claimedN > 0) invalidateCheckinCache(pid);
      // 与既有实现的差异:干跑只有在至少一行 dry_run/skipped 时才算 ok;
      // 所有行都 failed 时 ok=false —— 不把"全部失败"包装成成功。
      const ok =
        claimedN + alreadyN > 0 ||
        (!confirm && rows.some((r) => r.status === "dry_run" || r.status === "skipped"));

      let message: string;
      if (ok) {
        if (!confirm) {
          message = "干跑结果(未发出领取请求)";
        } else {
          // 「签到成功没有提示」:成功也要有可展示的内容(领了几个号 / 拿了多少分)。
          const creditSum = rows.reduce((s, r) => s + (r.credit ?? 0), 0);
          const parts = [`已领取 ${claimedN} 个账号`];
          if (alreadyN > 0) parts.push(`今日已签 ${alreadyN} 个`);
          if (creditSum > 0) parts.push(`积分合计 ${creditSum}`);
          const first = rows.find((r) => r.status === "claimed" || r.status === "already");
          if (first) parts.push(first.message);
          message = parts.join(" · ");
        }
      } else if (rows.length > 0) {
        message =
          failedRows.length > 0
            ? `签到失败:${failedRows[0].message}`.slice(0, 300)
            : "该渠道今日未领取(各账号被跳过,原因见渠道页各行)";
      } else {
        message = "该渠道没有可用账号";
      }

      return {
        ok,
        provider: pid,
        index: _index,
        message,
        confirm,
        count: rows.length,
        claimed: claimedN,
        already: alreadyN,
        accounts: rows,
      };
    },
    async refreshStatus(provider: string): Promise<ChannelRefreshStatus> {
      const pid = String(provider ?? "");
      const unsupported: ChannelRefreshStatus = {
        running: false,
        started_at_ms: null,
        last_run_at_ms: null,
        last_elapsed_s: null,
        last_ok: null,
        last_error: null,
        result: `${pid} 暂无刷新能力(REFRESH_PROVIDERS = trae/workbuddy)`,
        count: 0,
        accounts: [],
      };
      if (!refreshSupported(pid)) return unsupported;
      const accounts = await refreshAccountsOf(pid);
      const rows: RefreshAccountRow[] = accounts.map(({ index, cred }) => refreshRowBase(index, cred));
      const entry = refreshLedger.get(pid);
      const running = [...refreshInFlight.keys()].some((k) => k.startsWith(`${pid}#`));
      return {
        running,
        started_at_ms: entry?.startedAtMs ?? null,
        last_run_at_ms: entry?.lastRunAtMs ?? null,
        last_elapsed_s: entry?.lastElapsedS ?? null,
        last_ok: entry?.lastOk ?? null,
        last_error: entry?.lastError ?? null,
        result: entry?.result ?? "尚未执行过凭据刷新",
        count: rows.length,
        accounts: rows,
        last_run_accounts: entry?.lastRunAccounts ?? [],
      };
    },
    async refreshRun(provider: string, confirm: boolean, index?: number): Promise<ApiResult> {
      const pid = String(provider ?? "");
      const want = confirm === true;
      const onlyIndex = typeof index === "number" && Number.isInteger(index) ? index : undefined;
      if (!refreshSupported(pid)) {
        return {
          ok: false,
          provider: pid,
          confirm: want,
          count: 0,
          refreshed: 0,
          accounts: [],
          message: `${pid}:该渠道无令牌刷新概念(REFRESH_PROVIDERS = trae/workbuddy)`,
        };
      }
      // 单飞:同渠道同 index 的并发调用复用同一 Promise(连点/双端并击不重打上游)。
      const flightKey = `${pid}#${onlyIndex === undefined ? "*" : String(onlyIndex)}`;
      const inflight = refreshInFlight.get(flightKey);
      if (inflight) return inflight;
      const run = doRefreshRun(pid, want, onlyIndex);
      refreshInFlight.set(flightKey, run);
      try {
        return await run;
      } finally {
        refreshInFlight.delete(flightKey);
      }
    },
    async syncChannel(provider: string, force?: boolean): Promise<ApiResult> {
      const pid = String(provider ?? "");
      const forced = force !== false;
      // `/channels/{id}/sync` = 模型目录 + 签到 + 额度三合一(`_channel_sync`,
      // force=True 用户点刷新绕过冷却,force=False 自动刷新受冷却)。
      // ⚠️ 拆分后这里仍三段全跑:只为向后兼容既有调用方。页面侧已按语义分开走
      // —— 打开页/刷新只刷额度走 {@link syncChannelQuota},展开卡片才拉目录走
      // {@link syncChannelCatalog},签到只在点「全部签到」时才跑。见文件顶部的拆分说明。
      // 接线:签到真接(checkinClaim)、额度真接(trae/workbuddy 探针,force 绕过冷却),
      // 模型目录按能力如实缺项;missing 动态生成。
      const accounts = await refreshAccountsOf(pid);
      const checked = accounts.length;
      const protocol = ctx.registry.getProvider(pid)?.protocol?.toLowerCase() ?? "";
      const checkinCapable = checkinSupported(protocol);

      // ⚠️ **顺序与 `_channel_sync` 一致:目录 → 签到 → 额度**。
      // 签到排在额度采集**之前**,因为它会真的往账号里加积分 —— 额度放在它后面
      // 采,页首拿到的才是**签后**的数字。反过来做,用户会看到「已领取 100 积分」
      // 而页首积分纹丝不动,只能再手动点一次刷新才对得上。
      const catalog = await runCatalogSegment(pid, forced, accounts);
      const checkin = await runCheckinSegment(pid, accounts);
      const quota = await runQuotaSegment(pid, forced, accounts);

      // ⚠️ **组装**:三段各自独立兜异常,这里只做缺项判定与文案拼接。
      // `errors` 是**账号级 map**(由额度段产生;目录/签到各带自己的 message/reason,不混进来),
      // 同一形状:页面据此逐条报「哪个账号为什么没采到」。
      const missing: string[] = [];
      if (catalog.catalog.status === "missing") missing.push("catalog");
      if (quota.quota.status === "missing") missing.push("quota");
      if (!checkinCapable) missing.push("checkin");
      // ⚠️ **ok 看额度**:目录 / 签到失败都不该让整次刷新显示成失败(额度是真的
      // 刷到了),但也**不能假装成功** —— catalog / checkin / errors 各自带着自己
      // 的状态与原因。
      const ok = quota.written > 0;
      const message = `${quota.message};${catalog.message}${checkin.part ? `;${checkin.part}` : ""}`;
      return {
        ok,
        provider: pid,
        forced,
        checked,
        probed: quota.probed,
        written: quota.written,
        count: checked,
        message,
        missing,
        errors: quota.errors,
        quota: quota.quota,
        catalog: catalog.catalog,
        checkin: checkin.summary,
        skipped: [],
      };
    },

    /**
     * **只刷新额度/积分**(打开渠道页、点「刷新」共用这一条,2026-11-07 拆分语义)。
     *
     * ⚠️ 模型目录一律不拉(展开渠道卡片才拉),签到一律不跑(只有点「全部签到」才签)。
     * 返回口径:`quota.status` = ok / partial / failed / missing / skipped;
     * `errors` 为账号级 map(`"provider/username" → 原因`),成功时为空。
     *
     * ⚠️ **force 语义**(2026-12-24 用户定案「打开页面时,有 1h 内的数据不重新
     * 请求上游」):`force === true` 才强制刷新(用户手点);**不传 / false 都守
     * `external_refresh.interval_hours` 周期** —— 周期内 `chAwaitQuota` 直接回
     * 缓存快照、不打上游,页面照常显示上次数据。
     */
    async syncChannelQuota(provider: string, force?: boolean): Promise<ApiResult> {
      const pid = String(provider ?? "");
      const forced = force === true;
      const accounts = await refreshAccountsOf(pid);
      const quota = await runQuotaSegment(pid, forced, accounts);
      return {
        ok: quota.written > 0,
        provider: pid,
        probed: quota.probed,
        message: quota.message,
        missing: quota.missing,
        errors: quota.errors,
        quota: quota.quota,
      };
    },

    /**
     * **只拉模型目录并落库**(展开渠道卡片时跑,2026-11-07 拆分语义)。
     *
     * ⚠️ 不签到、不刷额度 —— 展开卡片不该顺手打上游额度探针,也不该碰签到
     * (签到只在显式点「全部签到」时才跑)。
     */
    async syncChannelCatalog(provider: string, force?: boolean): Promise<ApiResult> {
      const pid = String(provider ?? "");
      const forced = force !== false;
      const accounts = await refreshAccountsOf(pid);
      const catalog = await runCatalogSegment(pid, forced, accounts);
      return {
        ok: catalog.catalog.status === "ok",
        provider: pid,
        written: catalog.written,
        count: catalog.count,
        message: catalog.message,
        missing: catalog.missing,
        errors: catalog.errors,
        catalog: catalog.catalog,
      };
    },

    /**
     * **批量只刷额度**(打开渠道页入口):对每个有额度能力的渠道各跑一次额度段。
     *
     * ⚠️ 逐渠道串行:每渠道内部的 per-account 探针共享 `chQuotaCache` 的冷却与单飞,
     * 上游压力与逐个调 `syncChannelQuota` 完全一致,只是把 N 次 IPC 收敛成 1 次。
     * 不拉模型目录、不签到 —— 这是「打开页面直接更新积分」的唯一含义。
     *
     * ⚠️ **force 语义**(2026-12-24 用户定案):`force === true`(用户手点「全部
     * 刷新」)才强制;**不传 / false(打开页面的自动路径)守 `external_refresh.
     * interval_hours` 周期** —— 周期内 `chAwaitQuota` 回缓存快照,`written`
     * 照计(缓存快照带 expires_at),`ok` 口径不变,不会误报「部分未刷新」。
     */
    async syncAllQuota(force?: boolean): Promise<ApiResult> {
      const forced = force === true;
      const rows: Array<Record<string, unknown>> = [];
      const errorsAll: Record<string, string> = {};
      const missingAll = new Set<string>();
      let probed = 0;
      let written = 0;

      // ⚠️ **覆盖面 = 全部非 openai 协议渠道**（2026-11-16 用户定案：
      // 「syncAllQuota，对于非 openai 供应商必须全部读到数据」）。
      //
      // 以前只跑 `CH_QUOTA_PROVIDERS`（trae/workbuddy/minimax），
      // sensenova 和 codearts 这两个**非 openai** 渠道完全不在循环里 —— 它们的
      // 账号从来没被这轮刷新碰过，`chQuotaTableForScheduler()` 里也就没有它们的
      // 到期数据，due-first 对这两个供应商恒退化为配置序。
      //
      // 现在按「协议 != openai」把范围内的渠道补齐：有额度能力的照常探针，
      // 没有额度协议的（如 codearts 若无积分接口）如实标「无额度协议」，
      // 但**不会**再被静默跳过。
      const nonOpenAiProviders = (): string[] => {
        const out = new Set<string>(CH_QUOTA_PROVIDERS);
        try {
          for (const row of ctx.db.provider.list()) {
            const proto = String(row.protocol ?? "").toLowerCase();
            if (proto !== "" && proto !== "openai") out.add(row.id);
          }
        } catch {
          /* 读表异常不阻断：退回 CH_QUOTA_PROVIDERS 的保守集合 */
        }
        return [...out].sort();
      };

      for (const pid of nonOpenAiProviders()) {
        const accounts = await refreshAccountsOf(pid);
        const quota = await runQuotaSegment(pid, forced, accounts);
        probed += quota.probed;
        written += quota.written;
        Object.assign(errorsAll, quota.errors);
        for (const m of quota.missing) missingAll.add(m);
        rows.push({
          provider: pid,
          probed: quota.probed,
          written: quota.written,
          quota: quota.quota,
          message: quota.message,
          missing: quota.missing,
          errors: quota.errors,
        });
      }
      // `ok` 口径（2026-11-16 用户定案）：
      //
      // **非 openai 供应商必须全部读到数据**才算成功。以前是 `written > 0`
      // ——只要有一个账号刷到额度就算 ok，于是「3 个渠道里 2 个缺到期时间」
      // 也会返回 ok，预热门（`warmup-gate.ts`）据此认为「已就绪」放行，
      // 首个请求就用「到期全未知」的快照排了序（`deepseek-flash` 恒走 trae）。
      //
      // 现在的口径：只要**任何一个**渠道出现「有账号但没全部读到」，
      // 整个 `syncAllQuota` 就不是 ok —— 让上游能看见「不完整」并重试，
      // 而不是把半份数据当成完成。
      //
      // 两个**不算失败**的例外（都不是「没读到」，而是「本来就没有」）：
      //   · 没有账号的渠道 —— 那是没配，不是读失败；
      //   · 额度状态为 `missing` 的渠道（`runQuotaSegment` 判「该渠道无额度协议」）
      //     —— codearts 这类只有推理能力、没有积分接口的渠道属于此类。
      const incomplete = rows.filter((r) => {
        if (typeof r["probed"] !== "number" || (r["probed"] as number) === 0) return false;
        const q = r["quota"] as { status?: string } | undefined;
        if (q?.status === "missing") return false;
        return r["written"] !== r["probed"];
      });
      const allRead = incomplete.length === 0;
      return {
        ok: written > 0 && allRead,
        count: rows.length,
        probed,
        written,
        message: rows.length > 0
          ? allRead
            ? `已刷新 ${rows.length} 个渠道额度(${written} 个账号全部读到,含到期时间)`
            : `刷新不完整:${incomplete.length} 个渠道没有全部读到到期数据(${incomplete
                .map((r) => String(r["provider"]))
                .join("/")}) —— ${written}/${probed} 个账号成功`
          : "没有可刷新额度的渠道(非 openai 渠道均无额度协议)",
        missing: [...missingAll],
        errors: errorsAll,
        channels: rows,
      };
    },
    // ── 客户端路径 ──────────────────────────────────────────────────────────
    async getClientPaths(): Promise<ClientPathsResult> {
      return getClientPathsImpl();
    },
    async saveClientPath(channel: string, path: string): Promise<ApiResult> {
      const pid = String(channel ?? "");
      const key = `client_path.${pid}`;
      const raw = String(path ?? "");
      // 路径不存在**不拒绝**(允许「先填后装」),但要说清楚。
      if (raw !== "" && !safeExists(raw)) {
        ctx.db.setting.set(key, raw);
        return {
          ok: true,
          channel: pid,
          message: `已保存 ${key}(⚠️ 该路径当前不存在,客户端装好后才会生效)`,
          changed: [key],
        };
      }
      ctx.db.setting.set(key, raw);
      return { ok: true, message: `已保存 ${key}`, changed: [key] };
    },
    async detectClientPath(channel: string): Promise<ApiResult> {
      const pid = String(channel ?? "");
      // 优先级:① 已保存(迁移库 / saveClientPath 写入)→ ② 已探测的候选表
      // (%LOCALAPPDATA%\Programs\...)→ ③ L 盘约定。
      const saved = ctx.db.setting.get(`client_path.${pid}`)?.v ?? null;
      if (saved !== null && saved !== "") {
        return {
          ok: true,
          channel: pid,
          detected_path: saved,
          source: "saved",
          message: `使用已保存的客户端路径(设置 client_path.${pid})`,
        };
      }
      const det = await probeClientPath(pid);
      if (!det.found || !det.detected_path) {
        return { ok: false, channel: pid, detected_path: null, message: det.message };
      }
      return { ok: true, channel: pid, detected_path: det.detected_path, source: det.source, message: det.message };
    },
    // ── 自动发现 / 接入(POST /providers/{id}/discover、/adopt) ───
    async discoverChannelAccounts(provider: string): Promise<DiscoverChannelResult> {
      const pid = String(provider ?? "");
      switch (pid) {
        case "trae": {
          const found = await discoverTraeAccounts();
          return {
            ok: true,
            provider: pid,
            found: found.length > 0,
            accounts: found.map((a) => ({
              username: a.username,
              region: a.region ?? null,
              hint: `来源:${a.source}${a.edition ? `(${a.edition})` : ""}${a.host ? `, host=${a.host}` : ""}`,
              token: a.token,
              edition: a.edition ?? null,
              source: a.source,
              token_expires_at_ms: a.token_expires_at_ms ?? null,
              // ⚠️ **身份字段必须透传**(2026-11-09 修 bug):以前这里逐字段手挑,
              // 把 `user_id` / `host` / `extra`(device_id / machine_id /
              // refresh_token / domain)全丢了 —— adopt 拿不到,写进库的凭据
              // 就只有 3 个键,签到被上游持续回 9074。
              user_id: a.user_id ?? null,
              host: a.host ?? null,
              extra: a.extra ?? null,
            })),
            message: found.length > 0
              ? `发现 ${found.length} 个本机 Trae 登录态(CLI token / 桌面版 storage.json)`
              : "未发现 Trae 本机登录态(已扫描 CLI token 与桌面版 storage.json;未登录或未安装)",
          };
        }
        case "workbuddy": {
          // 2026-12-02 用户 m16475 定案:WorkBuddy 的登录态**能**从本机读到 ——
          // 桌面端 auth 文件(`workbuddy-desktop.info`)里的 accessToken/
          // refreshToken 是 AES-256-GCM 信封,信封的字段密钥只有 App 自己持有
          // (构建期内置,非用户密钥)。所以这里用 `ELECTRON_RUN_AS_NODE` 调
          // App 的原生绑定 `loggerGet()` 取回密钥,就地解密 —— 与
          // `dingminhua/dsh-connect-workbuddy` 的 `src/at-rest.ts` 同一条路径。
          // 密钥只活在进程内存(失败缓存 60s),不落盘、不回传前端。
          // 旧实现恒 `found:false` 并让用户「从客户端导出令牌」,那是错的(当时
          // 没找到解密路径),已按 m16475 作废。
          try {
            const list = discoverWorkbuddyDesktopAccounts();
            return {
              ok: true,
              provider: pid,
              found: list.length > 0,
              accounts: list.map((a) => ({
                username: a.username,
                region: a.region,
                hint: a.hint,
                token: a.token,
                source: a.source,
                token_expires_at_ms: a.tokenExpiresAtMs ?? null,
                extra: {
                  // adopt 会整包写进 raw_json(adopt-fields.ts),refresh_token 另写
                  // refresh_secret;到期时间由 adopt 从毫秒转秒。
                  domain: a.domain ?? null,
                  refresh_token: a.refreshToken ?? null,
                  token_expires_at_ms: a.tokenExpiresAtMs ?? null,
                  refresh_expires_at_ms: a.refreshExpiresAtMs ?? null,
                  source: a.source,
                  // ⚠️ **身份字段必须带上**(2026-12-15 用户报「WorkBuddy 重复导入
                  // 客户端的账号」):面板的账号判重(`core/plugin-protocol/login.ts`
                  // 的 `accountKeyOf`)只按 `uid`/`accountId` 比对 ——
                  // 桌面端这条如果不产出 uid,扫码登录同一个账号时判重必然失败,
                  // 于是**同一个账号开了两个座位**(实测:桌面端导入的 `1118` 与
                  // 扫码登录的 `workbuddy`,两条 access token 的 JWT `sub` 完全相同)。
                  //
                  // adopt 会整包透传 extra(adopt-fields.ts 的 SKIP_RAW_KEYS 只排
                  // provider/token/region)⇒ 这里给什么就写进 raw_json 什么。
                  uid: a.uid ?? null,
                  uin: a.uin ?? null,
                  ...(a.nickname ? { nickname: a.nickname } : {}),
                },
              })),
              message: `发现 ${list.length} 个 WorkBuddy 本机登录态(桌面端 auth 文件,信封已解密)`,
            };
          } catch (err) {
            if (err instanceof WorkbuddyAtRestError) {
              // 缺文件/缺 App/密钥取不到/解密失败都按「没发现」返回,消息本身就是
              // 下一步怎么做;不要把它抛成 500 让前端只剩一句 internal_error。
              return { ok: true, provider: pid, found: false, accounts: [], message: err.message };
            }
            return {
              ok: true,
              provider: pid,
              found: false,
              accounts: [],
              message: `扫描 WorkBuddy 登录态失败:${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        case "astudio": {
          // AStudio 桌面 session 是明文 JSON（注册表 DataRoot 指向的数据根下），
          // 实测比浏览器登录态额度高得多；自动发现就是为了免去手抄 155 字符
          // modelBearerToken。这里只取身份/到期字段传给 adopt，绝不把 Cookie 打日志。
          try {
            const sessions = await discoverAstudioDesktopAccounts();
            // JWT 的 exp 是秒；adopt 要的是毫秒（adopt-fields 再折算成秒写 vault）。
            // 解析不出来就给 null，不要猜一个到期时间导致提前刷新或永不刷新。
            const jwtExpMs = (jwt: string): number | null => {
              try {
                const part = jwt.split(".")[1];
                if (!part) return null;
                const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as Record<string, unknown>;
                const exp = payload["exp"];
                return typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? Math.round(exp * 1000) : null;
              } catch {
                return null;
              }
            };
            const accounts = sessions.flatMap((a) => {
              const username = a.uid?.trim() || a.accountId.trim();
              if (!username) return [];
              return [{
                username,
                region: "cn",
                hint: `来源:AStudio 桌面登录态; session=${a.sessionPath ?? "未知"}`,
                token: a.modelBearerToken,
                source: "astudio-desktop",
                token_expires_at_ms: jwtExpMs(a.modelBearerToken),
                extra: {
                  ssoSessionId: a.ssoSessionId,
                  // account_id 是 AStudio 会话里的字段名；accountId 是 connectorExtra
                  // 实际读取的键，两个都写，避免发现与消费口径错位。
                  account_id: a.accountId,
                  accountId: a.accountId,
                  // adopt-fields 的 SKIP_RAW_KEYS 会丢掉 extra.token；cookie_token
                  // 用另一个键名绕过这个通用约定，确保 Cookie 三件套能落进 raw_json。
                  token: a.token,
                  cookie_token: a.token,
                  uid: a.uid ?? null,
                  source: "astudio-desktop",
                },
              }];
            });
            return {
              ok: true,
              provider: pid,
              found: accounts.length > 0,
              accounts,
              message: accounts.length > 0
                ? `发现 ${accounts.length} 个 AStudio 本机登录态(桌面 session)`
                : "AStudio 桌面 session 缺少可用账号标识(uid/accountId)",
            };
          } catch (err) {
            if (err instanceof AstudioAtRestError) {
              // 没装客户端/没登录/文件坏都按「没发现」返回，消息本身说明下一步怎么做；
              // 抛成 500 只会让前端看到一句 internal_error（与 WorkBuddy 同口径）。
              return { ok: true, provider: pid, found: false, accounts: [], message: err.message };
            }
            return {
              ok: true,
              provider: pid,
              found: false,
              accounts: [],
              message: `扫描 AStudio 登录态失败:${err instanceof Error ? err.message : String(err)}`,
            };
          }
        }
        case "sensenova":
          return {
            ok: true,
            provider: pid,
            found: false,
            accounts: [],
            message: "SenseNova 无本机客户端登录态,不适用自动发现",
          };
        default:
          return { ok: false, provider: pid, found: false, accounts: [], message: `未知渠道 ${pid}` };
      }
    },
    async adoptChannelAccount(
      provider: string,
      username: string,
      token: string,
      region?: string,
      /**
       * 发现阶段拿到的**身份字段**(2026-11-09 修 bug)。
       *
       * ⚠️ 以前只写 `{source, adopted_at_ms, region}` 三个键,把发现阶段明明
       * 已经解析出来的 `device_id` / `user_id` / `edition` / `machine_id` /
       * `host` / `token_expires_at_ms` / `refresh_token` 全丢了。后果:
       * - `bvbhu`(走了另一条导入路径)有 18 个键,能正常签到;
       * - 通过 adopt 导入的账号只有 3 个键,缺 user_id/device_id,
       *   签到持续返回 9074(上游把不完整会话当异常);
       * - `adopted_at_ms` 还被写成**秒**(`wallNow()` 返回秒),按毫秒解析
       *   变成 1970 年。
       *
       * 现在把发现结果整包透传,只保留调用方明确给出的 region 优先。
       */
      extra?: Record<string, unknown>,
      /**
       * 2026-12-10 事故保护:同名但 user_id 不同的已有账号默认**拒绝覆盖**。
       * 只有调用方显式 `overwrite:true` 才放行(自知风险:旧凭据会被冲掉)。
       */
      overwrite = false,
    ): Promise<ApiResult> {
      const pid = String(provider ?? "");
      const requestedName = String(username ?? "").trim();
      const tok = String(token ?? "").trim();
      if (!pid || !requestedName || !tok) {
        return { ok: false, provider: pid, message: "adopt 需要 provider/username/token" };
      }
      // ⚠️ **同账号复用已有座位**(2026-12-15 用户报「WorkBuddy 重复导入客户端的账号」):
      // 桌面端导入与扫码登录是**同一个账号**时(实测:两条 access token 的 JWT `sub`
      // 完全相同),按 username 合并会**开出第二个座位**(实测库里同时有
      // `workbuddy/1118` 与 `workbuddy/workbuddy`)。
      //
      // 判据:库里已有行的 `uid`/`uin` 与本次发现的**身份**相同 ⇒ 同一个账号 ⇒
      // **就地刷新那一行**(凭据 + raw),不再新增。
      // ⚠️ 身份只认**明确的上游 id**(uid / uin / accountId);认不到就按原逻辑
      // 走 username —— 「没有数据 ≠ 相同」(拿昵称当身份会误并两个同名不同号)。
      const existingRows = await ctx.vault.list(pid).catch(() => []);
      const identityOf = (raw: Record<string, unknown> | null | undefined): string[] => {
        const out: string[] = [];
        for (const key of ["uid", "uin", "accountId", "user_id"]) {
          const v = raw?.[key];
          if (typeof v === "string" && v.trim() !== "") out.push(`${key}:${v.trim()}`);
        }
        return out;
      };
      const incomingIdentity = identityOf(extra);
      const sameIdentity = existingRows.find((c) => {
        const theirs = identityOf(c.raw);
        if (theirs.length === 0 || incomingIdentity.length === 0) return false;
        return incomingIdentity.some((id) => theirs.includes(id));
      });
      // 复用时用**已有行的 username**(不新开座位);没匹配上就用调用方给的名字。
      const name = sameIdentity !== undefined ? sameIdentity.username : requestedName;
      // ⚠️ 身份冲突门禁(2026-12-10 用户实测事故):adopt 按 username 合并,
      // 若库里同名行的 user_id 与本次发现身份不同,直接拒绝 —— 这正是当日
      // 「bvbhu 凭据被同名覆盖且 refresh 401 不可恢复」的另一条入口。
      //
      // ⚠️ **同账号复用时跳过这道门**(2026-12-15):上面刚按 uid/uin 认定了
      // 「这次发现的就是那一行」—— 库里那行的 uid 与本次身份**相同**,门禁里
      // 「oldUid !== extra.user_id」这条判据不适用(两者本就一致)。
      // 门禁要拦的是「**同名但不同号**」,不是「同号同名」—— 后者正是复用。
      if (!overwrite && typeof extra?.user_id === "string" && extra.user_id !== "") {
        const existing = existingRows;
        const hit = existing.find((c) => c.username === name);
        const oldUid = hit ? strOf(hit.raw, "uid") ?? strOf(hit.raw, "user_id") : null;
        if (oldUid !== null && oldUid !== extra.user_id && sameIdentity === undefined) {
          return {
            ok: false,
            provider: pid,
            username: name,
            message: `用户名已被另一个账号占用（user_id 不同）：${name} 库里是 ${oldUid}，本次是 ${extra.user_id}；如需替换请显式 overwrite`,
          };
        }
      }
      // ⚠️ 字段构造统一走 `adopt-fields.ts`（纯函数 + 单测）：它负责三件事 ——
      // 身份字段整包透传（不含 token）、到期时间毫秒→秒、refresh token 落
      // `refresh_secret`。少了后两个，采纳后的账号会「令牌新、过期旧、永不自动续期」
      // （2026-11-22 实测事故：库里 11-08 的旧令牌一直没被替换，直到签到回 code 1001）。
      const fields = adoptVaultFields({ nowSec: wallNow(), region, extra });
      const raw = fields.raw;
      // ⚠️ 2026-11-08(A4):**先自检,再入池**。
      //
      // 为什么放在接入这一步:凭据一进库,调度器就会把它当可用端点 ——
      // 一个已经被上游限制的账号会等到「第一次真的对话」才暴露,而那次请求已经
      // 带着反代身份打到上游了。这里先打一次**只读**计费探针(不消耗额度、
      // 不签到),命中 11140 就直接拒绝接入,并**不留凭据**。
      //
      // ⚠️ 为什么不顺带触发渠道熔断:自检阶段**一个对话请求都没发过**,不存在
      // 「已经用这台设备打过上游」的问题;熔断的语义是「打上游撞上封号之后停手」,
      // 在这里提前拉闸只会让用户更懵(他还没开始用)。只拒绝这一个账号即可。
      if (pid === "workbuddy") {
        const verdict = await probeWorkbuddyAccount({
          token: tok,
          ...(region ? { region: String(region) } : {}),
        });
        if (verdict.verdict === "banned") {
          return {
            ok: false,
            provider: pid,
            username: name,
            message:
              "该账号已被上游限制使用(code 11140),**未接入**。" +
              "换一个账号,或确认账号在官方客户端里还能正常登录后再试:" +
              verdict.message,
          };
        }
        // `unknown`(网络/计费接口异常)不阻断接入 —— 与网关侧同一口径的 fail-open。
        raw.selfcheck = { verdict: verdict.verdict, atMs: wallNow() };
      }
      // adopt:只新增、按 username 合并(vault.put 对 undefined 字段保留原值)。
      await ctx.vault.put({
        provider: pid,
        username: name,
        secret: tok,
        // undefined = 保留库里原值（不拿 null 去清空）。
        refreshSecret: fields.refreshSecret,
        expiresAt: fields.expiresAt,
        raw,
      });
      // 新凭据 = 新账户行,索引要跟上。
      // ⚠️ 2026-12-13:顺序不能反 —— 必须先 syncRegistry(),再读
      // registry.listAccounts(pid)。新建账号在重投影之前注册表里根本看不到
      // (models.ts:868-877 记录过同一个坑),先读就是空循环、一条都不刷新。
      ctx.syncRegistry();
      // 2026-12-13 修复「自动发现 → 采纳」的账号进不了调度链:
      // `src/setup.ts:742-748` 在装配期**一次性**扫 vault 建 `secretPresence` 表,
      // `src/repo.ts:212` 的 `hasSecret` 读的就是这份快照 —— 采纳时只写库不刷新
      // 快照 → repo.#rowsFor 把新账号整行跳过 → 调度链 accounts=0 → 对话请求
      // 404「未知模型」(而 getQuota/签到走 vault 直读,看起来一切正常)。
      // 照 `panel/models.ts:880-888` 的口径**重探测**:以 vault 真源为准逐账号
      // set,这样「只有 refreshSecret 没有 secret」的账号也不会被错误置 true；
      // 写库抛错的采纳根本走不到这里,自然也不会留下错误标记。
      // 顺序必须在 syncRegistry() 之后(见上方注释)。
      try {
        const map = await ctx.vault.secretsFor(pid);
        for (const ref of ctx.registry.listAccounts(pid)) {
          const u = splitRef(ref.credentialRef)[1];
          ctx.secretPresence.set(`${pid}/${u}`, map.has(u));
        }
      } catch {
        /* 探测失败不改行为:下次启动/下次写库会重新探测 */
      }
      return {
        ok: true,
        provider: pid,
        username: name,
        message: `已接入 ${pid}/${name}(自动发现导入${region ? `, region=${region}` : ""})`,
        changed: [credentialKey(pid, name)],
      };
    }
  };


  return methods;
}
