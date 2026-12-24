/**
 * 渠道同步域 —— 从 assembly-channels.ts 的 createChannelsDomain 闭包拆出
 * (重构第十二刀)。
 *
 * 职责:「额度/目录探针 + 客户端路径」整条读链:
 *   - 渠道额度(trae/workbuddy):按需拉取 + 内存快照 + 冷却闸门
 *     (chQuotaCooldownMs / chQuotaFetch / chMaybeFetchQuota / chAwaitQuota / chCreditsOf)
 *   - 上游模型目录:冷却 + 单飞 + 落库
 *     (catalogCooldownStateOf / catalogAccountOf / chCatalogCache / chCatalogGate /
 *      chCatalogInflight / chCatalogFetch / chAwaitCatalog / catalogFetchedAt /
 *      catalogRows / catalogRowsOf / probeProviderModels / serializeReasoningEfforts /
 *      mergeCatalog / modelsSourceOf)
 *   - 客户端路径探测(safeExists / probeClientPath / getClientPathsImpl)
 *
 * 共享状态(`chQuotaCache` 等三个 Map)仍定义在 assembly-channels.ts 模块级,
 * 经 `ChannelsSyncDeps` 注入 —— 网关侧的 `chQuotaTableForScheduler` 要读
 * 同一份,不能搬到这里(会失去与网关的共享)。
 */

import { quotaHub, type QuotaHub } from "@as-one/core/src/datahub/index.js";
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
  probe_minimax_quota,
  probe_codearts_quota,
} from "@as-one/core/src/collector/quota.js";
import type {
  QuotaAccountInput,
  QuotaSnapshot,
} from "@as-one/core/src/collector/quota.js";
import { credentialKey } from "@as-one/core/src/config/credentials.js";
import {
  credentialProviderOf,
  quotaSnapshotOf,
  type ChannelPluginBinding,
} from "@as-one/core/src/plugin-protocol/channel-binding.js";
import { NO_CATALOG_CAPABILITY } from "@as-one/core/src/plugin-protocol/login.js";
import { astudioProbeQuota } from "@as-one/core/src/connectors/astudio-usage.js";
import { parseModelEntries } from "@as-one/core/src/gateway/model-catalog.js";
import { wallNow } from "@as-one/core/src/scheduler/engine.js";
import {
  CH_QUOTA_PROVIDERS,
  CLIENT_CANDIDATES,
  CLIENT_CHANNELS,
  CLIENT_INSTALL_ROOTS,
} from "./constants.js";
import { strOf } from "./refresh.js";
import { renewMinimaxAccount } from "./minimax-renew.js";
import type {
  AutoRefreshInfo,
  CatalogModel,
  ChannelCredits,
  ClientPathRow,
  ClientPathsResult,
} from "./types.js";
import type { PanelContext } from "./context.js";
/** 第十二刀:同步域需要的进程级共享状态(定义在 assembly-channels.ts 模块级)。 */
export interface ChannelsSyncDeps {
  /** 额度内存快照(账号 → 快照)。网关侧 chQuotaTableForScheduler 读同一份。 */
  chQuotaCache: QuotaHub;
  /** 额度冷却闸门(账号 → 上次探测时刻)。 */
  chQuotaGate: Map<string, number>;
  /** 额度单飞(账号 → 进行中的探测)。 */
  chQuotaInflight: Map<string, Promise<QuotaSnapshot | null>>;
  /**
   * 删除已登记模型前摘除逻辑模型引用（对齐 `setChannelModels` 的整批删行口径）。
   * 由装配层注入，避免同步域直接调用装配层的 `panel.ts` 闭包。
   * 返回摘掉成员记录的条数（跨逻辑模型累加）。
   */
  stripMemberFromLogicalModels: (targetRealModelId: string) => number;
  /**
   * sensenova 的额度探针(装配层注入,避免 `panel/sensenova.ts` 与本文件循环 import)。
   *
   * 为什么需要单独注入:sensenova 的额度走控制台 pool-usage(`SensenovaAuthFlow`),
   * 与 trae/workbuddy/minimax/codearts 的探针形态完全不同(它要先拿 JWT、还要
   * 处理过期续期),塞进本文件的 `chQuotaFetch` 会把登录态逻辑也拖进来。
   *
   * 缺省 → `chQuotaFetch("sensenova", ...)` 返回 null(调用方按「没读到」处理,
   * 不伪造成功),与未注入前的行为一致。
   */
  probeSensenovaQuota?: (username: string) => Promise<QuotaSnapshot | null>;
}
/** 同步域产物:额度探针 + 目录探针 + 客户端路径探测(22 个符号)。 */
export interface ChannelsSyncDomain {
  /** 冷却毫秒(读 external_refresh.interval_hours)。 */
  chQuotaCooldownMs: () => number;
  /** 单账号额度探针(trae/workbuddy),失败记 error 不抛。 */
  chQuotaFetch: (pid: string, username: string) => Promise<QuotaSnapshot | null>;
  /** 目录冷却状态(页面措辞用)。 */
  catalogCooldownStateOf: (pid: string) => AutoRefreshInfo;
  /** 额度按需拉取(冷却/单飞,fire-and-forget)。 */
  chMaybeFetchQuota: (pid: string, username: string, force?: boolean) => void;
  /** 额度等待(单飞 + 冷却,force 绕过)。 */
  chAwaitQuota: (pid: string, username: string, force?: boolean) => Promise<QuotaSnapshot | null>;
  /** 目录账号输入(pid+username → CatalogAccountInput,无密钥 → null)。 */
  catalogAccountOf: (pid: string, username: string) => Promise<CatalogAccountInput | null>;
  /** 目录内存缓存(账号 → 结果)。 */
  chCatalogCache: Map<string, { fetchedAtMs: number; result: CatalogResult }>;
  /** 目录冷却闸门。 */
  chCatalogGate: Map<string, number>;
  /** 目录单飞。 */
  chCatalogInflight: Map<string, Promise<CatalogResult>>;
  /** 上游目录抓取(无冷却)。 */
  chCatalogFetch: (pid: string, username: string) => Promise<CatalogResult>;
  /** 拉上游模型目录(冷却 + 单飞)。 */
  chAwaitCatalog: (pid: string, username: string, force?: boolean) => Promise<CatalogResult>;
  /** 目录抓取时刻(账号 → ms)。 */
  catalogFetchedAt: Map<string, number>;
  /** 目录结果缓存(账号 → model → entry)。 */
  catalogRows: Map<string, Map<string, CatalogEntry>>;
  /** 目录行读取(账号 → rows)。 */
  catalogRowsOf: (pid: string) => Map<string, CatalogEntry>;
  /** 探一个通用 OpenAI 目录端点。 */
  probeProviderModels: (url: string, bearerKey: string | null) => Promise<{ ok: true; entries: CatalogEntry[] } | { ok: false; message: string }>;
  /** 推理档位序列化(后端只存字符串/逗号连)。 */
  serializeReasoningEfforts: (efforts: readonly string[] | null | undefined) => string | null;
  /** 目录落库：只更新已登记行、不插入新模型；非空目录里消失的已登记行按用户定案删除。 */
  mergeCatalog: (pid: string, entries: CatalogEntry[], baseUrl: string | null, protocol: string) => number;
  /** 模型来源文案。 */
  modelsSourceOf: (pid: string, models: CatalogModel[]) => string;
  /** 额度视图换算。 */
  chCreditsOf: (snapshot: QuotaSnapshot, fetchedAtMs: number) => ChannelCredits;
  /** 路径存在性。 */
  safeExists: (p: string) => boolean;
  /** 探测客户端安装路径。 */
  probeClientPath: (channel: string) => Promise<{ detected_path: string | null; found: boolean; source: "candidates" | "program-files" | "program-files-x86" | "localappdata" | "ldrive" | "registry" | "none"; message: string }>;
  /** 全部客户端路径探测(遍历 CLIENT_CANDIDATES)。 */
  getClientPathsImpl: () => Promise<ClientPathsResult>;
}
/**
 * 合并目录时 `supports_vision` 该取哪个值 —— **纯函数,单独抽出来钉死**。
 *
 * 只升不降:上游目录说能读图(→ `entry.vision === true`)就置 1,其余一律保留
 * 库里旧值。
 *
 * ⚠️ 为什么**不**跟着目录降级(2026-11-02 实测):`sensenova` 的 `/v1/models`
 * 对 `deepseek-flash` 写的是 `input_modalities:["text"]`,而同一把 key 直接发图,
 * 它**准确读出了图里的两行文字**(红「AI4」蓝「2026」)。这份目录会漏报 ——
 * 拿它把库里的 1 改成 0,等于把一只看得见的眼睛主动蒙上,以后每张图都得先绕
 * 一次免费档转写。
 *
 * 「库里标了 1、上游其实看不见图」那种反方向的错,兜底不在这里 —— 那需要网关
 * 在上游拒图时改走图像桥重发;本函数只保证刷新不会把已知能力刷丢。
 */
export function nextSupportsVision(existing: number, entry: Pick<CatalogEntry, "vision">): number {
  return entry.vision ? 1 : existing;
}

/**
 * 合并目录时 `max_input_tokens` / `max_output_tokens` 该取哪个值 —— **纯函数**。
 *
 * 「用户没填(null)→ 用上游目录值补上;用户填过(非 null)→ 保留用户值」。
 * 2026-11-06 用户反馈:sensenova 刷新不自动填上下文窗口 —— 上游给了
 * `context_length` 但 mergeCatalog 保留 existing(null 就一直是 null),选择器
 * 永远看不到窗口。这里把「补空」语义抽出来钉死:刷新只补洞,不覆盖手改。
 */
export function nextDeclaredCapability(
  existing: number | null | undefined,
  upstream: number | null | undefined,
): number | null {
  if (existing !== null && existing !== undefined) return existing;
  return upstream ?? null;
}

/**
 * 展示层「不采信插件估算」的渠道(用户 2026-12-23 定案)。
 *
 * 用户原话:「考虑放弃插件的估算值,因为上游读不到准确值不如不提供;这样,
 * workrally 也放弃计算到期时间和积分,调度时视为本日 23:59;未计算时显示 '-' 即可」;
 * 随后进一步定案调度口径:「可以被设置页的调度优先级设置覆盖,我觉得 p3 最统一;
 * 因为兼容供应商默认就是 p3」—— 故撤销调度投影日界,这两家与其它无到期渠道
 * 一起落 T3/P3,设置页 P1/P2/P4 规则照常以手动设定为准。
 *
 * 历史口径(已被 2026-12-23 定案取代,留作决策依据):
 * - 2026-12-16 为 workrally 建 `FIXED_EXPIRY_PROVIDERS`,语义是「插件没给到期时
 *   才补当日北京 23:59:59」(因为它的 usage 窗口不带 resetsAt,expires_at 恒 null);
 * - 2026-12-23 早些时候为 codearts 建 `DAY_END_EXPIRY_PROVIDERS`,语义是「不管
 *   插件给没给,都改写成当日 23:59:59」(因为插件给的是「查询时刻 +24h」相对估算)。
 *
 * **定案**（2026-12-23）：两家插件给的到期/积分估算一律不采信 ⇒ 缓存快照里
 * `expires_at = null`、`remaining = null`(未计算显示 `-`),杜绝把假时间/假积分
 * 展示给用户;调度侧 `core/datahub/quota.ts` 不再补日界,无到期即 T3/P3,手动
 * 优先级规则优先。
 *
 * **修订**（2026-12-24 用户「codearts 需要读取剩余积分数值」）：codearts 的
 * `remaining` 是上游 `package/overview` 的**真实值**（`package_credit_remain`，
 * lead 真机探测 = 50，不是估算）⇒ **放行展示**；只有 `expires_at`（插件给的
 * 「查询时刻 +24h」相对估算）仍不采信、保持 null。workrally 的积分同样是估算
 * ⇒ 维持全抹。调度口径不变：codearts 无到期仍默认 P3 / 用户优先级规则覆盖。
 *
 * 为什么在 as-one 侧改而不改插件:magpie-codearts / magpie-workrally 都是第三方
 * vendored 插件,装在 `~/.as-one/plugins/`(仓库外),不由本仓库构建/分发。
 *
 * ⚠️ 导出（2026-12-23 渠道页缺陷②）：`panel/panel.ts` 的 `channelOverviewImpl`
 * 用 `DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS` 给**彻底无值**的渠道卡打
 * `quota_unavailable: true` —— 卡头据此不再显示「展开刷新后显示」（刷新也不会
 * 有值，那句提示是误导；展示与能力分离，见 ChannelOverviewCard 注释）。
 * codearts 已能展示 remaining ⇒ 不再标（2026-12-24 修订）。
 */
export const DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS = new Set(["workrally"]);

/**
 * 「到期是插件相对估算、**不采信**」的渠道（2026-12-24 从上面的集合拆出）：
 * codearts 插件给「查询时刻 +24h」的相对到期，展示与调度表一律置 null
 * （「最近到期 -」、无到期默认 P3），但它的 `remaining` 是上游真实值、
 * **照常展示**（见上方 2026-12-24 修订）。
 *
 * runQuotaSegment（channels-methods.ts）据此把「读到 remaining、缺到期」
 * 计为已读到（只展示剩余、不采信到期），不让 syncAllQuota 因到期未知误报
 * 不完整。
 */
export const EXPIRY_UNTRUSTED_PROVIDERS = new Set(["codearts"]);

export function createChannelsSyncDomain(
  ctx: PanelContext,
  deps: ChannelsSyncDeps,
): ChannelsSyncDomain {
  const { chQuotaCache, chQuotaGate, chQuotaInflight, stripMemberFromLogicalModels } = deps;
    // ── 面板方法 ─────────────────────────────────────────────────────────────
  // ────────────────────────────────────────────────────────────────────────────
  // 渠道额度(trae/workbuddy):按需拉取 + 内存快照 + 冷却闸门。
  // 逐渠道采集的口径(trae、workbuddy):
  //   - 不落库(D17),重启即空 —— 需要时由 syncChannel(force)/页面拉起;
  //   - 冷却跟随设置 external_refresh.interval_hours(`_refresh_cooldown_s` 同源),
  //     只约束自动刷新,用户点「刷新」用 force 绕过;
  //   - 失败记 QuotaSnapshot.error(真实原因),永不伪造成功。
  // ────────────────────────────────────────────────────────────────────────────
  /** 冷却毫秒:读设置 external_refresh.interval_hours(默认 24h),非法回退 24h。 */
  const chQuotaCooldownMs = (): number => {
    const raw = ctx.db.setting.get("external_refresh.interval_hours")?.v ?? "24";
    const hours = Number(raw);
    const h = Number.isFinite(hours) && hours > 0 ? hours : 24;
    return h * 3600 * 1000;
  };

  // ── 插件渠道的派发（2026-12-14，channel 试点）──────────────────────────────
  /**
   * 该 provider 是不是由插件驱动 —— 命中则返回绑定，否则 `undefined`。
   *
   * 判定**全在宿主**（`ctx.pluginChannelOf` 注入）：它同时知道
   * `plugin.providers` 配了哪些 id、渠道行显式绑定了谁、插件是否加载成功。
   * 面板只消费结果，因此「未绑定 / 未配置 / 老装配点没注入」三种情况天然都落到
   * `undefined` → 走原生分支（**行为逐字不变**，这是本任务第一硬约束）。
   */
  const pluginBindingOf = (pid: string): ChannelPluginBinding | undefined => {
    if (pid === "") return undefined;
    try {
      return ctx.pluginChannelOf?.(pid);
    } catch {
      // 判定异常一律按「未绑定」处理：宁可走原生，也不让面板整页 500。
      return undefined;
    }
  };

  /** 额度的失败快照（与原生分支同形：真值全 null + 真实原因）。 */
  const failedSnapshotOf = (credentialKeyValue: string, why: unknown): QuotaSnapshot => ({
    credentialKey: credentialKeyValue,
    remaining: null,
    limit: null,
    expires_at: null,
    fetched_at: Math.floor(Date.now() / 1000),
    packs: [],
    error: why instanceof Error ? why.message : String(why),
  });

  /**
   * 插件渠道的额度：调 `auth.usage` → `quotaSnapshotOf`。
   *
   * 返回三态（调用方靠它区分「插件路径」与「原生路径」）：
   * - `undefined` = **不是插件渠道**（或宿主没注入能力）→ 调用方继续原生逻辑；
   * - `QuotaSnapshot` = 插件路径的结果（成功，或带 error 的失败快照）；
   * - `null` = 插件确实绑定了但读不到（等价原生「没有密钥」的口径）。
   *
   * ⚠️ 账号标识用 `credentialProviderOf(binding, pid)`：插件 provider id
   * （如第三方 `minimax-code`）与 as-one 的 vendorId（`minimax`）不同名时，
   * 凭据作用域必须跟插件走，否则额度写进 `minimax/xxx`、调度按 `minimax-code/xxx`
   * 查 —— 永远读不到。自带插件（id = 渠道名）不经过这条分支。
   */
  const pluginQuotaSnapshotOf = async (
    pid: string,
    username: string,
  ): Promise<QuotaSnapshot | null | undefined> => {
    // ⚠️ 2026-12-21：SenseNova 走**原生探针**（panel/sensenova.ts 的 snQuotaFetch），
    // 不走插件 auth.usage。原因：迁移后的 magpie-sensenova 在加载时把
    // `options.sensenovaLoginFrozen` 固化成启动快照（src/plugin-host.ts），渠道页的
    // 「是否登录」开关改的是实时 `SENSENOVA_LOGIN_STATE.frozen` —— 走插件路径时
    // 开关要等 DSH 重载才生效；原生探针每次现读 frozen，开关立即生效。
    // 代价：插件 usage 的字段形态不再被使用，但原生探针写的是同一个缓存键
    // （`sensenova/<username>`）且口径一致（display_window_of，见 panel/panel.ts 注释）。
    // 绑定关系本身保留（登录入口等仍走插件协议）。
    if (pid === "sensenova") return undefined;
    const binding = pluginBindingOf(pid);
    if (binding === undefined) return undefined; // 未绑定 → 原生
    const auth = ctx.pluginAuth;
    if (auth === undefined) return undefined; // 老装配点没有插件能力 → 原生（不报错）
    const scope = credentialProviderOf(binding, pid);
    const key = credentialKey(scope, username);
    // 死号跳过（task-9，2026-12-18）：续期被上游确定拒绝（raw.signIn =
    // "expired"，minimax-renew 落的结论）的行**不再打上游** —— 直接回带
    // 「需重新授权」的失败快照（仍写缓存，面板看得见原因），调度侧
    // （src/repo.ts）读到同一标记后连端点都不展开。
    //
    // ⚠️ `vault.get` 回的是领域形态（`raw` 已解析成对象），不是库的
    // `raw_json` 字符串 —— 判据直接读对象键（与 pluginAccounts 的
    // `raw.signIn === "expired"` 同口径）。
    try {
      const credRow = await ctx.vault.get(scope, username);
      if (credRow?.raw?.signIn === "expired") {
        const failed = failedSnapshotOf(key, "该账号的 refresh_token 已被上游作废，需重新授权");
        chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
    } catch {
      /* 读标记失败不挡正常探测（宁可多试一次） */
    }
    try {
      // ⚠️ 2026-12-14 修（用户报「minimax/workbuddy/astudio 读不到到期数据」）：
      // 必须**带上 username**。不传时 pluginUsage 内部取 `accountSnapshotOf(pid,
      // undefined)` = 凭据表的 rows[0] —— 整个渠道的每个账号都拿到**同一个号**的
      // 额度窗口。多账号渠道（minimax 两号、workbuddy 两号）于是：一个号的成功
      // 数字被复制到另一个号头上，另一个号的 `resetsAt` 也就跟着「不是它的」。
      // 这里只传 providerId 的历史实现是「单账号时代」的遗留，多账号下必错。
      const result = await auth.pluginUsage(binding.pluginProvider, username);
      if (!result.ok) {
        // 钩子缺失 / 超时 / 插件抛错：如实记 error，不伪造数字，也不假装成功。
        const failed = failedSnapshotOf(key, result.error ?? "插件额度读取失败");
        // ⚠️ **失败快照也要写缓存**（2026-12-16 用户报「MiniMax 7565 未采集」）：
        // 以前这里只 return 不 set ⇒ 总览页（`channelOverview` 的
        // `accountsOfProvider`）只能读 `chQuotaCache`，读不到 ⇒ `left: null`
        // ⇒ 显示「**未采集**」——“未采集”是“从没探过”，可实际是“**探了、失败了**”，
        // 失败原因（例如 401「refresh_token 已被上游作废，需重新授权」）完全看不见。
        //
        // 原生分支（下面的 chQuotaFetch 尾部）**无论成败都写缓存**，插件分支必须
        // 同口径 —— 否则插件化的渠道永远无法在面板上显示失败原因。
        chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
      // ── codearts 窗口局部映射（2026-12-24 用户「需要读取剩余积分数值」）──────
      // magpie-codearts 插件把**剩余值塞进 `amount`**（与 magpie 契约 amount=已用
      // 相反，lead 真机探测：usage 回 `{amount: remaining(50), limit: 50}`）。
      // 直接交给 quotaSnapshotOf 会走成对分支算成 `limit - amount = 50-50 = 0`。
      // 第三方插件（~/.as-one/plugins，仓库外）不改 ⇒ 在 as-one 侧局部映射：
      // 去掉 `limit`，让窗口走 quotaSnapshotOf 的「只有 amount → 按剩余处理」分支
      //（该分支注释明确这是契约不合规的历史兼容口径）。到期（查询时刻+24h 相对
      // 估算）由下面的 EXPIRY_UNTRUSTED_PROVIDERS 统一抹掉。
      const windowsForSnapshot = EXPIRY_UNTRUSTED_PROVIDERS.has(pid)
        ? (result.windows ?? []).map((w) => ({
            name: w.name,
            used: w.used,
            ...(w.amount !== undefined ? { amount: w.amount } : {}),
            ...(w.unit !== undefined ? { unit: w.unit } : {}),
            ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
          }))
        : (result.windows ?? []);
      const mapped = quotaSnapshotOf(windowsForSnapshot, {
        credentialKey: key,
        fetchedAt: Math.floor(Date.now() / 1000),
        ...(result.error !== undefined ? { error: result.error } : {}),
      });
      // ── 丢弃插件估算(用户 2026-12-23 定案，2026-12-24 修订 codearts)────────
      // 「考虑放弃插件的估算值,因为上游读不到准确值不如不提供;这样,workrally
      // 也放弃计算到期时间和积分,调度时视为本日 23:59;未计算时显示 '-' 即可」;
      // 随后调度口径进一步定为 P3 统一（可被设置页优先级覆盖），故调度表也不补日界。
      //
      // codearts 插件给「查询时刻 +24h」的相对到期 → 到期一律不采信（展示与
      // 调度表 expires_at 置 null，「最近到期 -」，无到期默认 P3）；但它的
      // remaining 是上游 package_credit_remain 真实值（lead 真机探测 = 50）
      // → **照常展示**（2026-12-24 用户「codearts 需要读取剩余积分数值」）。
      // workrally 的积分同样是估算 → remaining 也抹（维持 2026-12-23 定案）。
      //
      // 只作用于成功快照:上面 result.ok === false 分支已直接 return,失败快照
      // 不补到期(给失败快照补到期会把「探针失败」伪装成成功/已采集)。
      // 插件返回的其他真实字段(窗口名、签到/会员信息等)仍由宿主原样透传,
      // 这里只抹掉展示快照里的 expires_at（codearts）/ remaining+expires_at
      //（workrally）两个估算字段。
      const untrustedEstimate = DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS.has(pid);
      const expiryUntrusted = EXPIRY_UNTRUSTED_PROVIDERS.has(pid);
      // 插件的 usage 不带「积分包」（magpie 契约没有这个结构）→ packs 恒空；
      // error 的缺省口径与原生一致（null = 没出错）。
      // ⚠️ **保留上一轮的 sensenova 分层窗口剩余**(2026-12-15 修「卡头显示
      // 1,111,501」时发现):sensenova 的额度快照有**两个写入口** —— 插件路径
      // (本函数)与原生路径(`panel/sensenova.ts` 的 `snQuotaFetch`),两者写的是
      // **同一个缓存键** `sensenova/<username>` ⇒ 谁后写谁说了算。
      //
      // 插件路径拿不到分层窗口(magpie 的 usage 契约没有这个字段,两个窗口回给
      // 桥会被**累加**),所以它若把 `w5_remaining`/`w7_remaining` 抹成 null,
      // 调度器的「同到期平局裁决」(先比 5h 再比周,用户 2026-12-13 定案)就退化成
      // 通用 `remaining` 口径 ⇒ 同到期的 sensenova 账号排序错乱。
      //
      // 所以这里**继承**缓存里已有的分层字段(原生路径写进去的那份),而不是清空。
      // 「没有数据 ≠ 0」:绝不凭空造一个数,也不把已知的抹掉。
      const prevSnapshot = chQuotaCache.get(key)?.snapshot;
      const inheritedLayers: { w5_remaining?: number; w7_remaining?: number } = {};
      if (typeof prevSnapshot?.w5_remaining === "number") {
        inheritedLayers.w5_remaining = prevSnapshot.w5_remaining;
      }
      if (typeof prevSnapshot?.w7_remaining === "number") {
        inheritedLayers.w7_remaining = prevSnapshot.w7_remaining;
      }
      const snapshot: QuotaSnapshot = {
        credentialKey: mapped.credentialKey,
        // workrally：积分是估算 → null；codearts：上游真实值 → 照常展示。
        remaining: untrustedEstimate ? null : mapped.remaining,
        limit: mapped.limit,
        // 两家到期都是「查询时刻+24h」相对估算 → 一律 null（不采信假到期）。
        expires_at: untrustedEstimate || expiryUntrusted ? null : mapped.expires_at,
        fetched_at: mapped.fetched_at,
        packs: [],
        error: mapped.error ?? null,
        ...inheritedLayers,
      };
      chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot });
      try {
        // 与原生分支同款：到期一变立刻让调度记忆化失效（否则要等 300s）。
        ctx.scheduler.invalidate();
      } catch {
        /* 失效失败不影响读数 */
      }
      return snapshot;
    } catch (err) {
      const failed = failedSnapshotOf(key, err);
      // 同上：异常也要写缓存（否则总览又是「未采集」，看不到真实原因）。
      chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
      return failed;
    }
  };

  /** 插件目录：`provider.models` → `CatalogResult`（逐模型方言随条目带走）。 */
  const pluginCatalogResultOf = async (
    pid: string,
    username: string,
  ): Promise<CatalogResult | undefined> => {
    const binding = pluginBindingOf(pid);
    if (binding === undefined) return undefined; // 未绑定 → 原生
    const auth = ctx.pluginAuth;
    if (auth === undefined) return undefined; // 老装配点 → 原生（不报错）
    const result = await auth.pluginModels(binding.pluginProvider);
    // ⚠️ **「插件没有目录能力」⇒ 走原生目录**（2026-12-15 修「SenseNova 刷出
    // `extra`/`models` 两个假模型」的连带收尾）:
    //
    // 插件工厂的默认 `provider.models` 现在如实返回**空清单**（旧实现回
    // `{models:[], extra}`，宿主把对象键名当模型 id ⇒ 两个假模型）。空清单在
    // `pluginModels` 里是 `ok:false` + 「插件 models 返回空清单」—— 那不是
    // 「目录坏了」，是「**这条插件没有目录能力**」（sensenova/minimax/astudio/
    // workbuddy 都如此）。它们的原生目录（token 站 /v1/models、/v3/config…）
    // 一直都能拉 ⇒ 必须回落原生，而不是把「无能力」抛成刷新失败。
    //
    // 判据只认**「无目录能力」签名**（宿主 `pluginModels` 的
    // `PLUGIN_NO_MODELS_CAPABILITY_ERROR`：插件没实现 `provider.models`，或
    // 它回了空清单 —— 两种都是「这条插件没有目录能力」）；真失败（超时/插件
    // 抛错）保持原口径**抛错** —— 插件明明有目录能力却拉失败，静默回落原生
    // 会把故障藏起来。
    //
    // ⚠️ 2026-12-15（CodeArts「无法刷新模型列表」）：判据原来只认**字面**
    // 「空清单」两字，而宿主对「插件已加载但没实现 provider.models」给的
    // 是「未加载或 provider.models 不是函数」⇒ 抓不到 ⇒ codearts 删掉硬编码
    // 目录后仍报错。两边现在用**同一个常量**（`core/plugin-protocol/login.ts`
    // 的 `NO_CATALOG_CAPABILITY`）⇒ 文案漂移不再可能。
    if (!result.ok) {
      if ((result.error ?? "").includes(NO_CATALOG_CAPABILITY)) {
        return undefined; // 无能力 → 原生目录
      }
      // 与原生 chCatalogFetch 的失败口径一致：抛错，由调用方转 ApiResult.message。
      throw new Error(result.error ?? "插件目录读取失败");
    }
    const capabilities = result.capabilities ?? {};
    const families = result.families ?? {};
    // workrally 随机串过滤（用户 2026-12-16 规则 2）：插件 models 里混着
    // `rag68r2kle` / `gg2ngp6g6e` / `hq3qxm7a96` / `hur68xij1s` 这类固定 10 位、
    // 仅字母数字的噪音 id。只对 workrally 生效，其它渠道的正常短 id
    // （如 `qwen3`）不能被误伤；按裸名判断（去掉 `provider/` 前缀）。
    const WORKRALLY_RANDOM_ID = /^[a-z0-9]{10}$/i;
    const modelIds = (result.models ?? []).filter((id) => {
      if (pid !== "workrally") return true;
      const bare = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
      return !WORKRALLY_RANDOM_ID.test(bare);
    });
    const entries: CatalogEntry[] = modelIds.map((id) => {
      const cap = capabilities[id] ?? {};
      const name = typeof cap.name === "string" && cap.name !== "" ? cap.name : id;
      // 逐模型方言是**附加信息**（CatalogEntry 没有这个字段，mergeCatalog 也不读它）；
      // 面板/网关按需读，供「目录里显示 anthropic」这类展示用。
      const family = families[id];
      const entry: CatalogEntry & { family?: string } = {
        id,
        name,
        vision: cap.vision === true,
        context_window: typeof cap.context === "number" ? cap.context : null,
        max_output: typeof cap.maxOutput === "number" ? cap.maxOutput : null,
        // 倍率来自插件条目的 rate（workbuddy-ai /v3/config 的 credits "x0.00" 等）；
        // 插件没给才是 null。0 是「免费」的真实值，必须原样透传。
        rate: typeof cap.rate === "number" ? cap.rate : null,
        // origin=config：这些名字是**插件声明的**（不是 as-one 亲手拉的远程目录），
        // 归到「配置声明」比冒充 `remote` 更诚实。
        origin: "config",
        // 插件给的是模型清单本身，不对「chat 端点认不认」再表态 → 视为可调用。
        callable: true,
      };
      if (family !== undefined) entry.family = family;
      return entry;
    });
    const catalogResult: CatalogResult = {
      provider: pid,
      entries,
      source: entries.length > 0 ? "api" : "empty",
      fetched_at: Math.floor(Date.now() / 1000),
      warnings: [],
    };
    chCatalogCache.set(`${pid}/${username}`, { fetchedAtMs: Date.now(), result: catalogResult });
    return catalogResult;
  };
  /** 单账号额度探针(trae/workbuddy/minimax/codearts;其他渠道不支持 → null)。失败记 error,不抛。 */
  const chQuotaFetch = async (pid: string, username: string): Promise<QuotaSnapshot | null> => {
    // ── 插件分支（2026-12-14，channel 试点）：绑定命中就走插件 auth.usage ──
    // ⚠️ 必须在**原生判定之前**：插件渠道的 provider id 可能是 `minimax-code`，
    // 它不在 CH_QUOTA_PROVIDERS 里，先判原生会直接 return null（due-first 拿不到
    // 到期 → 退化成数组序，正是切换后最危险的静默劣化）。
    // 未绑定 / 未注入 → pluginQuotaSnapshotOf 返回 undefined → 继续走下面原生逻辑
    // （**一行不改**，生产渠道行为逐字不变）。
    const pluginSnap = await pluginQuotaSnapshotOf(pid, username);
    if (pluginSnap !== undefined) return pluginSnap;

    const key = credentialKey(pid, username);
    if (!CH_QUOTA_PROVIDERS.has(pid)) return null;
    // ⚠️ sensenova 走**装配层注入的探针**(2026-12-12):它的额度是控制台
    // pool-usage,需要 JWT + 过期续期,形态与本文件其它探针完全不同。
    // 不注入 → 返回 null(如实「没读到」,不伪造成功)。
    if (pid === "sensenova") {
      const probe = deps.probeSensenovaQuota;
      if (typeof probe !== "function") return null;
      try {
        const snap = await probe(username);
        if (snap !== null) chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot: snap });
        return snap;
      } catch (err) {
        // 探针抛错不升级成「额度不可用」:返回带 error 的快照,让页面能看见原因。
        const failed: QuotaSnapshot = {
          credentialKey: key,
          remaining: null,
          limit: null,
          expires_at: null,
          fetched_at: Math.floor(Date.now() / 1000),
          packs: [],
          error: err instanceof Error ? err.message : String(err),
        };
        chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
    }
    const cred = await ctx.vault.get(pid, username);
    const token = cred?.secret ?? null;
    if (!token || !cred) return null; // 没有密钥 → 不出现在额度里(leftover 语义)
    const raw = cred.raw ?? {};
    const account: QuotaAccountInput = {
      credentialKey: key,
      provider: pid,
      username,
      token,
      region: strOf(raw, "region"),
      uid: strOf(raw, "uid") ?? strOf(raw, "user_id"),
      enterprise_id: strOf(raw, "enterprise_id"),
      extras: raw,
    };
    let snapshot: QuotaSnapshot;
    try {
      snapshot = pid === "trae"
        ? await probe_trae_quota(account)
        : pid === "minimax"
          ? await probe_minimax_quota(account, {
              // 401 时自动 refresh 续期并重试(2026-11-07):minimax token
              // 只有数小时寿命,过期后不续期就永远「未采集」。
              onAuthExpired: (acct) =>
                renewMinimaxAccount(acct, { vault: ctx.vault, provider: pid, username }),
            })
          // CodeArts(B 族 AK/SK):走与推理同一个签名网关查积分总览
          // (`/snap-manager/v1/package/overview`,2026-11-16 实测 200)。
          : pid === "codearts"
            ? await probe_codearts_quota(account)
            // AStudio 积分余额走 agent 站 Cookie 三件套，credential 表只放
            // modelBearerToken；extras 就是 raw_json，探针自己从里面取 Cookie。
            : pid === "astudio"
              ? await astudioProbeQuota(account)
              : await probe_workbuddy_quota(account);
    } catch (err) {
      snapshot = {
        credentialKey: key,
        remaining: null,
        limit: null,
        expires_at: null,
        fetched_at: Math.floor(Date.now() / 1000),
        packs: [],
        error: err instanceof Error ? err.message : String(err),
      };
    }
    // ── 上游账号身份回填（task-25，2026-12-19 用户实测「修了判重仍重复出座位」）──
    // minimax 原生探测同样每轮打 membership，快照带回 op_group_id（账号级身份）。
    // 判重链第 1 级（op_group_id 命中已有座位）**只认 raw.opGroupId** —— 历史座位
    // raw 里没有这个字段 ⇒ 同账号重登每轮堆 #N。就地补写（值没变不写，避免每轮
    // 探测都写库）；失败不影响额度展示（下一轮探测再试）。
    if (pid === "minimax" && typeof snapshot.opGroupId === "string" && snapshot.opGroupId !== "") {
      try {
        const current = (await ctx.vault.get(pid, username))?.raw?.opGroupId;
        if (typeof current !== "string" || current !== snapshot.opGroupId) {
          await ctx.vault.rotate(pid, username, { rawPatch: { opGroupId: snapshot.opGroupId } });
        }
      } catch {
        /* 回填失败不影响额度展示：下一轮探测再试 */
      }
    }
    chQuotaCache.set(key, { fetchedAtMs: Date.now(), snapshot });
    // ⚠️ 立即让调度缓存失效:engine 的 `_quotaMap()` 有 ttl(默认 300s)缓存,
    // 不清的话「刷新后到期时间已更新」要等 5 分钟才影响排序 —— 用户点了刷新
    // 却看到路由没变,只会当成 bug。invalidate() 不动 _refreshAt(不会触发
    // 额外的额度预取),只清链/额度/配置三份记忆化。
    try {
      ctx.scheduler.invalidate();
    } catch {
      /* 缓存失效失败不影响探测结果 */
    }
    return snapshot;
  };
  /**
   * 某渠道的**模型目录冷却状态**(B2:页面据此说明「为什么刷新没打上游」)。
   *
   * ⚠️ 口径与 `chAwaitCatalog` 的闸门一致:拉过一次之后,`冷却时长`内**不再打上游**
   * (自动刷新);用户手点「刷新」是 force,绕过冷却 —— 所以这个状态说的是
   * 「**自动**刷新会跳过」,不是「你点的刷新被拒了」。
   *
   * `armed: false` = 本机没有后台自动刷新循环(As One 的常态),于是「冷却期内
   * 跳过」只对后台循环有意义 —— 页面据此措辞,不夸大。
   */
  function catalogCooldownStateOf(pid: string): AutoRefreshInfo {
    const cooldownS = Math.round(chQuotaCooldownMs() / 1000);
    let newest = 0;
    for (const [key, entry] of chCatalogCache.entries()) {
      if (!key.startsWith(`${pid}/`)) continue;
      if (entry.fetchedAtMs > newest) newest = entry.fetchedAtMs;
    }
    const ageS = newest > 0 ? Math.round((Date.now() - newest) / 1000) : null;
    const nextInS = ageS === null ? null : Math.max(0, cooldownS - ageS);
    return {
      armed: false,
      cooldown_s: cooldownS,
      catalog_age_s: ageS,
      quota_age_s: null,
      catalog_next_in_s: nextInS,
      quota_next_in_s: null,
      cooling: ageS !== null && nextInS !== null && nextInS > 0,
      quota_exhausted: null,
    };
  }
  /** 冷却闸门拉取(单飞);force=true 绕过冷却(force 语义)。 */
  const chMaybeFetchQuota = (pid: string, username: string, force = false): void => {
    const key = credentialKey(pid, username);
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    if (!force) {
      const cached = chQuotaCache.get(key);
      if (cached && now - cached.fetchedAtMs < cd) return;
      if (now - (chQuotaGate.get(key) ?? 0) < cd) return;
    }
    chQuotaGate.set(key, now);
    if (!chQuotaInflight.has(key)) {
      const p = chQuotaFetch(pid, username).finally(() => chQuotaInflight.delete(key));
      chQuotaInflight.set(key, p);
    }
  };
  /** 拉取并等待(force 语义与 syncChannel 联用)。失败 → {snapshot,error} 不抛。 */
  const chAwaitQuota = async (pid: string, username: string, force = false): Promise<QuotaSnapshot | null> => {
    const key = credentialKey(pid, username);
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    const cached = chQuotaCache.get(key);
    if (!force && cached && now - cached.fetchedAtMs < cd) return cached.snapshot;
    if (!force && now - (chQuotaGate.get(key) ?? 0) < cd) {
      // 冷却内:有缓存就返回,没有就等飞单里的
      if (cached) return cached.snapshot;
      const inflight = chQuotaInflight.get(key);
      if (inflight) return inflight;
      return null;
    }
    chQuotaGate.set(key, now);
    const p = chQuotaFetch(pid, username);
    chQuotaInflight.set(key, p.finally(() => chQuotaInflight.delete(key)));
    return p;
  };
  /**
   * 凭据 → 目录拉取账号上下文(`AccountContext`)。
   *
   * 与 `chQuotaFetch` 的取数完全同源(同一 vault.get / 同一 raw 字段),
   * 保证「读目录」与「读额度」用的是同一份凭据口径。
   * 没有密钥 → null(调用方按「没有账号」处理,不伪造成功)。
   */
  const catalogAccountOf = async (pid: string, username: string): Promise<CatalogAccountInput | null> => {
    const cred = await ctx.vault.get(pid, username);
    const token = cred?.secret ?? null;
    if (!token || !cred) return null;
    const raw = cred.raw ?? {};
    return {
      provider: pid,
      username,
      token,
      region: strOf(raw, "region"),
      uid: strOf(raw, "uid") ?? strOf(raw, "user_id"),
      enterprise_id: strOf(raw, "enterprise_id"),
      extras: raw,
      // provider.base_url 只给 openai 兼容端点用;trae/workbuddy 的目录主机
      // 在 core catalog.ts 内部按区域推导(刻意不读聊天端点,理由见该文件)。
      baseUrl: null,
    };
  };
  /**
   * 渠道模型目录拉取(免额度):trae = wire ∪ remote、workbuddy = /v3/config、
   * sensenova = token/v1/models。失败抛错(调用方转 ApiResult)。
   *
   * 冷却语义与 `_refresh_cooldown_s` 对齐:**只约束自动刷新**,
   * 用户点「刷新」(force) 绕过 —— 与 chAwaitQuota 同一套闸门。
   */
  const chCatalogCache = new Map<string, { fetchedAtMs: number; result: CatalogResult }>();
  const chCatalogGate = new Map<string, number>();
  const chCatalogInflight = new Map<string, Promise<CatalogResult>>();
  const chCatalogFetch = async (pid: string, username: string): Promise<CatalogResult> => {
    // ⚠️ 插件无目录能力 ⇒ 原生结果必须能与本轮其它账号的插件结果**合并**后再 diff
    // （用户 2026-12-16 定案）：刷新只跑一次 mergeCatalog，绝不能让两路各自删一遍
    // —— 一路看见对方没有的模型就删，会把另一路刚拉到的目录清光。
    // 因此本函数返回「本轮目录快照」：entries 只增不替换（同 id 后者覆盖），
    // 由调用方在所有账号跑完后一次性 diff。失败仍抛，绝不返回空数组冒充成功。
    const entries = new Map<string, CatalogEntry>();
    let warnings: string[] = [];
    let fetchedAt = 0;
    let source: CatalogResult["source"] = "empty";
    const mergeResult = (result: CatalogResult): void => {
      for (const e of result.entries) entries.set(e.id, e);
      // warnings 去重：同一账号重试/多条路径不该把同一句原因重复展示。
      for (const w of result.warnings) if (!warnings.includes(w)) warnings.push(w);
      fetchedAt = Math.max(fetchedAt, result.fetched_at);
      if (result.entries.length > 0) source = "api";
    };

    // 插件分支先行（2026-12-14）：命中则目录来自插件 provider.models。
    // 未绑定 → undefined → 下面原生逻辑一行不改。
    const pluginResult = await pluginCatalogResultOf(pid, username);
    if (pluginResult !== undefined) mergeResult(pluginResult);
    // 原生结果要拿：① 插件没绑定/无目录能力时作为主源；② 两路都有时作为补充源
    // （避免只删不补，把原生独有的模型当成「消失」）。没有可用凭据不再算失败 ——
    // 插件已经拿到目录时，空 key 不该把整轮刷新判成失败并跳过删除。
    // ⚠️ 第三方插件渠道（如 `minimax-code`）没有原生采集通路，若这时还调
    // fetch_catalog 会直接抛「没有可拉取的上游模型目录」，把成功拿到的插件目录
    // 害成刷新失败 —— 必须按 `catalog_supported` 门禁，跟 core 的分流保持一致。
    if (catalog_supported(pid)) {
      const account = await catalogAccountOf(pid, username);
      if (account !== null) {
        const pdef = ctx.registry.getProvider(pid);
        const result = await fetch_catalog(pid, account, {
          // openai 兼容端点(如 sensenova 的 token 站)可显式覆盖基址。
          baseUrl: catalog_supported(pid) ? undefined : (pdef?.baseUrl ?? undefined),
        });
        mergeResult(result);
      } else if (pluginResult === undefined) {
        throw new Error(`${pid}/${username} 没有可用密钥`);
      }
    } else if (pluginResult === undefined) {
      // 非原生渠道 + 插件没给目录 = 这条渠道根本没有目录能力，如实失败。
      throw new Error(`${pid} 没有可拉取的上游模型目录`);
    }
    const merged: CatalogResult = {
      provider: pid,
      entries: [...entries.values()],
      source,
      fetched_at: fetchedAt === 0 ? Math.floor(Date.now() / 1000) : fetchedAt,
      warnings,
    };
    chCatalogCache.set(`${pid}/${username}`, { fetchedAtMs: Date.now(), result: merged });
    return merged;
  };
  /** 冷却闸门拉取(单飞);force=true 绕过冷却(force 语义)。 */
  const chAwaitCatalog = async (pid: string, username: string, force = false): Promise<CatalogResult> => {
    const key = `${pid}/${username}`;
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    const cached = chCatalogCache.get(key);
    if (!force && cached && now - cached.fetchedAtMs < cd) return cached.result;
    if (!force && now - (chCatalogGate.get(key) ?? 0) < cd) {
      if (cached) return cached.result;
      const inflight = chCatalogInflight.get(key);
      if (inflight) return inflight;
      throw new Error("冷却中,请稍后再试");
    }
    chCatalogGate.set(key, now);
    const p = chCatalogFetch(pid, username).finally(() => chCatalogInflight.delete(key));
    chCatalogInflight.set(key, p);
    return p;
  };
  /** 每个渠道最近一次「真的从上游拉到目录」的时刻(页面「上次回源」用)。 */
  const catalogFetchedAt = new Map<string, number>();
  /**
   * 上游目录的**进程内缓存**(provider → 裸模型名 → 条目)。
   *
   * 为什么要有它:渠道页的模型表是「上游目录 ∪ 已登记」两边合并出来的
   * (`_merge_catalog`),而「上游目录」只存在于这一次拉取的结果里 ——
   * 没登记进 `real_model` 的模型**不能**写库(写了就等于替用户勾了选),
   * 可又必须在表格里显示成**未勾选**(否则用户看不到上游新出了什么)。
   * 这里用内存 + TTL 做同一件事(重启即清),结构相同。
   */
  const catalogRows = new Map<string, Map<string, CatalogEntry>>();
  /** 取某渠道的上游目录缓存(没有 → 空表)。 */
  const catalogRowsOf = (pid: string): Map<string, CatalogEntry> =>
    catalogRows.get(pid) ?? new Map<string, CatalogEntry>();
  /**
   * 把上游目录并进运行期视图 —— **「刷新」能刷新模型目录**的关键一步。
   *
   * 以前 syncChannel 只 `fetch_catalog` 不写库:上游拉到了,但
   * `getProviderPage` 读的是 `db.real_model` ∪ 注册表,于是刷新前后表格一模一样
   * (症状:「点刷新,模型目录纹丝不动」)。
   *
   * ⚠️ **不再把上游模型直接 upsert 进 `real_model`**。既定口径是
   * 「目录 = 上游有什么,勾选 = 我要用哪些」:没勾的行只活在
   * {@link catalogRows} 里,勾了才由 `setChannelModels` 真正入库。以前靠
   * `hidden = 1` 表达「没勾」,那会把两个不同的概念压成一个位:
   * `hidden` 是**部署页**那个「是否列入 /v1/models」(D28),拿它反推渠道页的
   * 勾选态,正是「打开页面点一下保存就把模型删掉」的根因(见
   * {@link mergedChannelModels} 的注释)。
   *
   * 对**已登记**的行,这里只补上游的能力事实(名称 / 视觉 / 上下文 / 最大输出),
   * 且**只在用户没写过时**才补 —— 刷新不该把用户明确改过的声明覆盖回上游那一份。
   * ⚠️ 只更新不插入:新模型默认不勾选(不写库),这是用户 2026-12-16 定案第 2 条。
   *
   * ⚠️ 删除口径(用户 2026-12-16 定案第 1 条):非空目录里「已登记但没列出来」的行
   * **一律删除**,包含 hidden 行、被逻辑模型引用的行 —— 后者先按 `setChannelModels`
   * 同款做法摘除逻辑模型成员再删行,不留悬空档位。
   * **空 entries 绝不删**(第 3 条):空结果 ≠ 清空,某轮目录为空就删光勾选是灾难;
   * 拉目录失败由 `runCatalogSegment` 捕获,根本不会走到这里。
   * 删除后同步注册表/调度缓存/内存目录缓存,避免「库里已删、页面还勾着」。
   */
  /**
   * 探测一个 OpenAI 兼容 `/models` 端点,返回解析好的模型条目。
   *
   * 单独抽出来是为了把「探测」这件只读动作的失败原因说得清楚(见 `fetchModels`)。
   *
   * @param bearerKey 明文密钥;`null` = 上游不需要密钥(本地/内网网关常见)。
   */
  async function probeProviderModels(
    url: string,
    bearerKey: string | null,
  ): Promise<{ ok: true; entries: CatalogEntry[] } | { ok: false; message: string }> {
    const headers: Record<string, string> = { Accept: "application/json" };
    if (bearerKey !== null) headers["Authorization"] = `Bearer ${bearerKey}`;
    let res: Response;
    let bodyText: string;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(10000) });
    } catch (err) {
      // `fetch failed` 本身没有任何信息量(Node 把真因塞在 cause 链上:E_CONNREFUSED /
      // ENOTFOUND / 证书错误…),所以要把 cause 一起打出来,否则用户只看到一句
      // 「fetch failed」无从下手。
      const why = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      const cause = err instanceof Error && err.cause instanceof Error
        ? `(${err.cause.message})`
        : "";
      return { ok: false, message: `打不到上游(10 秒后放弃):${why}${cause}` };
    }
    if (res.status >= 400) {
      return {
        ok: false,
        message: `上游返回 HTTP ${res.status} —— 这是**探测失败**,不代表上游没有模型(密钥不对/网关上线路由都可能这样)`,
      };
    }
    try {
      bodyText = await res.text();
    } catch (err) {
      return { ok: false, message: `读上游响应失败:${err instanceof Error ? err.message : String(err)}` };
    }
    let payload: unknown;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      const clip = bodyText.replace(/[^\x20-\x7e\u4e00-\u9fff\n]/g, "?").slice(0, 120);
      const isHtml = /^\s*</.test(bodyText);
      return {
        ok: false,
        message: isHtml
          ? `上游返回的不是 JSON 而是一个网页(HTTP ${res.status})。这通常说明**地址不对** —— 该端点返回的是管理台/登录页,不是模型列表接口;请核对 base_url 与路径(常见是少了 /v1)。原始响应开头:${clip}`
          : `上游返回的不是 JSON(HTTP ${res.status}),无法解析模型清单:${clip}`,
      };
    }
    const parsed = parseModelEntries(payload);
    if (parsed === null) {
      return {
        ok: false,
        message: "上游回了 JSON,但认不出模型列表(期望 data / models 数组,或直接是字符串数组)",
      };
    }
    // 上游目录的条目形状与 catalog.ts 的 CatalogEntry 对齐:`name` 用裸 id
    // (目录行只负责展示,登记时由 setChannelModels 决定最终 name)。
    const entries: CatalogEntry[] = parsed.map((e) => ({
      id: e.id,
      name: e.id,
      vision: e.vision,
      context_window: e.context_window,
      max_output: e.max_output,
      rate: null,
      origin: "remote",
      callable: true,
    }));
    return { ok: true, entries };
  }
  /**
   * `CatalogEntry.reasoning_efforts`(内存三态)→ 库里的 TEXT 列。
   *
   * - `null`(上游没给档位表)→ 存 `NULL`:网关**不拦**(让上游自己决定要不要收)。
   * - `[]`(上游明说不支持思考)→ 存 `'[]'`:网关**一律不传** reasoning_effort。
   * - `["low","high"]` → 存 `'["low","high"]'`:网关按名单过滤。
   */
  function serializeReasoningEfforts(efforts: readonly string[] | null | undefined): string | null {
    if (efforts === null || efforts === undefined) return null;
    return JSON.stringify(efforts);
  }
  const mergeCatalog = (
    pid: string,
    entries: CatalogEntry[],
    baseUrl: string | null,
    protocol: string,
  ): number => {
    // ⚠️ **只更新,绝不插入**(2026-10-24 用户反馈:「点击获取可用模型会导致提供商被创建」)。
    // 目录探测是**只读**动作:provider 行只能由「保存」({@link upsertModelProvider})建。
    // 还没登记的供应商照样能把目录取回来 —— 它只活在 catalogRows 内存缓存里,
    // 用户勾选保存时才随 setChannelModels 一起落库。
    //
    // 以前这里会 `provider.insert`,于是「填表 → 点获取可用模型」就把一家空壳供应商
    // 建进了库:用户随后看到列表里多了一家自己没打算加的供应商,而且它的 real_model
    // 里一条都没有(因为没勾就保存)。
    const prow = ctx.db.provider.get(pid);
    if (prow) ctx.db.provider.update({ id: pid, base_url: baseUrl, protocol });
    const rows = catalogRows.get(pid) ?? new Map<string, CatalogEntry>();
    for (const entry of entries) rows.set(entry.id, entry);
    catalogRows.set(pid, rows);
    for (const entry of entries) {
      const existing = ctx.db.realModel.get(pid, entry.id);
      if (!existing) continue; // 没登记:只进目录缓存,不写库
      ctx.db.realModel.update({
        provider: pid,
        model: entry.id,
        // 已登记行的名称不动(用户可能改过)。
        name: existing.name,
        // 声明字段**默认**不覆盖用户写过的值:刷新的职责是「补进目录」,
        // 不是把用户改过的上下文/输出覆盖回上游那一份。
        //
        // ⚠️ 例外一:`supports_vision` 是**能力事实**,不是用户偏好 —— 判据见
        //   {@link nextSupportsVision}(目录说能读图就升到 1;说不支持则保留旧值,
        //   因为这份目录实测会漏报:deepseek-flash 被写成 ["text"] 却能读图)。
        //
        // ⚠️ 例外二(2026-11-06 用户反馈「sensenova 刷新不自动填上下文窗口」):
        //   `max_input_tokens` / `max_output_tokens` **为 null 时用上游值补上**。
        //   用户从没填过(库里是 null)→ 刷新拿到 context_window / max_output
        //   就顺手填进声明,让选择器/网关立刻用得上;用户填过(非 null)→ 仍保留
        //   用户值(刷新不覆盖手改)。用 `??` 而不是无条件覆盖,正是这个语义。
        supports_vision: nextSupportsVision(existing.supports_vision, entry),
        max_input_tokens: nextDeclaredCapability(existing.max_input_tokens, entry.context_window),
        max_output_tokens: nextDeclaredCapability(existing.max_output_tokens, entry.max_output),
        // 思考强度是**能力事实**:上游给了档位就覆盖(新档位立刻生效);
        // 上游这轮没给(`null` = 未知)**保留旧值** —— 表可能是用户手写/手动
        // 补进去的,刷新不该把它冲成 NULL(否则选择器和网关发送会一起消失)。
        supported_reasoning_efforts:
          entry.reasoning_efforts === null
            ? existing.supported_reasoning_efforts
            : serializeReasoningEfforts(entry.reasoning_efforts),
        reasoning_allows_off:
          entry.reasoning_allows_off === null
            ? existing.reasoning_allows_off
            : entry.reasoning_allows_off,
        });
    }
    // ⚠️ 空 entries = 「这轮没拿到有效目录」，一个都不删（用户 2026-12-16 定案第 3 条）。
    // 隐藏行、被逻辑模型引用的行同样删 —— 用户明确选了 setChannelModels 口径。
    if (entries.length > 0) {
      const listed = new Set(entries.map((e) => e.id));
      const stale = ctx.db.realModel.listByProvider(pid).filter((r) => !listed.has(r.model));
      for (const r of stale) stripMemberFromLogicalModels(`${pid}/${r.model}`);
      for (const r of stale) {
        ctx.db.realModel.delete(pid, r.model);
        rows.delete(r.model);
      }
      if (stale.length > 0) {
        ctx.syncRegistry();
        try {
          ctx.scheduler.invalidate();
        } catch {
          /* 缓存失效失败不影响目录落库 */
        }
      }
    }
    catalogFetchedAt.set(pid, Date.now());
    return entries.length;
  };
  /**
   * 模型表来源标签(`_models_source` 的 TS 对应物)。
   *
   * - `router`  这一轮没拉到上游目录(或该渠道没有这条通路),显示已登记清单;
   * - `api`     全是上游目录行;
   * - `mixed`   上游目录 + 已登记(库里多出上游这一轮没有的模型)。
   *
   * ⚠️ 同一口径:**全上游才算 `api`**,只要有一行是「纯登记表」来源
   * (`origin === "router"`)就是 `mixed`。以前用「有没有拉过目录」一个布尔量
   * 代替,于是「上游只回了 3 个、库里有 20 个」也会被标成 `mixed` 之外的值,
   * 页面上的来源说明与表格内容对不上。
   */
  function modelsSourceOf(pid: string, models: CatalogModel[]): string {
    if (!catalogFetchedAt.has(pid) || catalogRowsOf(pid).size === 0) return "router";
    const fromUpstream = models.filter((m) => m.origin !== "router").length;
    if (fromUpstream === 0) return "router";
    return fromUpstream === models.length ? "api" : "mixed";
  }
  /** QuotaSnapshot → 契约 ChannelCredits(packages 已折算毫秒)。 */
  const chCreditsOf = (snapshot: QuotaSnapshot, fetchedAtMs: number): ChannelCredits => {
    return {
      left: snapshot.remaining,
      total: snapshot.limit,
      expires_at_ms: snapshot.expires_at !== null ? snapshot.expires_at * 1000 : null,
      fetched_at_ms: fetchedAtMs,
      packages: snapshot.packs.map((p) => ({
        package_name: p.name,
        remain: p.remain ?? 0,
        size: p.limit ?? 0,
        monthly: p.extra?.monthly === true,
        expires_at_ms: p.expires_at !== null ? p.expires_at * 1000 : null,
        refresh_at_ms: p.extra?.refresh_at !== undefined && p.extra.refresh_at !== null
          ? Number(p.extra.refresh_at) * 1000
          : null,
      })),
      expiring_soon: (() => {
        if (snapshot.packs.length === 0) return null;
        const soonS = wallNow() + 3 * 86400; // 3 天内到期 = 快到期(SOON_MS 同款)
        return snapshot.packs.some((p) => p.expires_at !== null && p.expires_at > 0 && p.expires_at <= soonS && p.counts_for_expiry);
      })(),
      not_applicable: false,
      error: snapshot.error,
    };
  };
    // ── 闭包内工具(客户端路径探测被 getClientPaths/getProviderPage 复用) ──────
    function safeExists(p: string): boolean {
      try {
        return existsSync(p);
      } catch {
        return false;
      }
    }
    /**
     * 纯探测(不看已保存配置):按 `CLIENT_INSTALL_ROOTS` 逐个根 × 候选表。
     *
     * 2026-10-30 修正:原先只试 `%LOCALAPPDATA%\Programs` 与 L 盘,漏了官方
     * 默认安装位置(`C:\Program Files\Trae\`)。现在根列表集中在
     * `constants.ts` 的 `CLIENT_INSTALL_ROOTS`,这里只负责展开环境变量。
     * detectClientPath 面板方法在此基础上把「已保存」提到最高优先级。
     */
    async function probeClientPath(channel: string): Promise<{
      detected_path: string | null;
      found: boolean;
      source: "candidates" | "program-files" | "program-files-x86" | "localappdata" | "ldrive" | "none";
      message: string;
    }> {
      const pid = String(channel ?? "");
      const table = CLIENT_CANDIDATES[pid] ?? [];
      /** 展开 `%VAR%`;任何一个变量展开不出来 → 返回 null(整条根跳过)。 */
      const expandRoot = (template: string): string | null => {
        let missing = false;
        const out = template.replace(/%([^%]+)%/g, (_m, name: string) => {
          const v = process.env[name]?.trim();
          if (!v) {
            missing = true;
            return "";
          }
          return v;
        });
        return missing || out.trim() === "" ? null : out;
      };
      const checked: string[] = [];
      for (const root of CLIENT_INSTALL_ROOTS) {
        const expanded = expandRoot(root.dir);
        if (expanded === null) continue;
        checked.push(root.label);
        for (const rel of table) {
          const p = join(expanded, rel);
          if (safeExists(p)) {
            return {
              detected_path: p,
              found: true,
              source: root.source as "candidates",
              message: `检测到 ${p}(${root.label})`,
            };
          }
        }
      }
      if (table.length === 0) {
        return {
          detected_path: null,
          found: false,
          source: "none",
          message: pid === "sensenova" ? "SenseNova 无本机客户端(候选表为空)" : `${pid} 没有登记 exe 候选`,
        };
      }
      return {
        detected_path: null,
        found: false,
        source: "none",
        message:
          `未检测到 ${pid} 客户端(已检查 ${checked.join(" / ") || "无可用安装根"};` +
          `候选:${table.join(", ")})`,
      };
    }
    async function getClientPathsImpl(): Promise<ClientPathsResult> {
      const channels: ClientPathRow[] = [];
      for (const { channel, description } of CLIENT_CHANNELS) {
        const savedRaw = ctx.db.setting.get(`client_path.${channel}`)?.v ?? null;
        let saved = savedRaw !== null && savedRaw !== "" ? savedRaw : null;
        let repaired = false;
        let note: string | null = null;
        const det = await probeClientPath(channel);
        const detected = det.found ? det.detected_path : null;
        const effective = saved ?? detected;
        channels.push({
          channel,
          description,
          saved_path: saved,
          detected_path: detected,
          effective_path: effective,
          exists: effective !== null && safeExists(effective),
          source: saved !== null ? "saved" : det.found ? "detected" : null,
          repaired,
          ...(note !== null ? { note } : {}),
        });
      }
      return {
        channels,
        // 配置已入库 —— 不再暴露 JSON 路径。
        config_file: ctx.dbPath,
      };
    }
  return {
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
  };
}
