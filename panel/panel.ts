/**
 * `createPanel` —— 面板方法总装(域工厂 → 一份 Panel 对象)。
 *
 * 它与各域一起住在 `@as-one/panel`,Electron 主进程与 DSH 插件宿主**调用同一份**:
 * 装配层只要构造出 {@link PanelContext} 再补宿主专有依赖({@link PanelDeps}),
 * 两边面板行为就不会漂移。
 *
 * ⚠️ 面板方法的唯一真源是 `db`(SQLite)+ 运行期对象(registry / vault /
 * scheduler / router / ledger / health);这里不缓存任何派生状态,每次调用现读。
 */

import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { existsSync } from "node:fs";
import { providerDisplayName } from "@as-one/core/src/config/provider-labels.js";
import { CHECKIN_PROVIDERS, checkinSupported } from "@as-one/core/src/connectors/checkin.js";
import { codeartsIdeCheckin } from "@as-one/core/src/connectors/codearts-ide.js";
import { MINIMAX_QUOTA_TIMEOUT_MS } from "@as-one/core/src/collector/quota.js";
import { minimaxSigninStatus } from "@as-one/core/src/connectors/minimax-signin.js";
import { minimaxAccountFor } from "./minimax-renew.js";
import { panelClaimedToday, panelTodayPoints } from "@as-one/core/src/connectors/minimax-wire.js";
import { generalPoolSummary } from "./sensenova-pool.js";
// ⚠️ trae 逐账号签到聚合（2026-12-16）：抽成纯函数让测试直接测**生产实现**。
import {
  aggregateTraeCheckin,
  type TraeCheckinReading,
} from "./trae-checkin-aggregate.js";

import type { PanelContext } from "./context.js";
import { realModelMapOf } from "./modelview.js";
import type { ModelView } from "./modelview.js";
import { parseDbMembers, splitRef } from "./utils.js";
import { createChannelsDomain } from "./channels.js";
// 「放弃插件估算」渠道名单（channels-sync 导出）：渠道卡据此标 quota_unavailable，
// 卡头不再提示「展开刷新后显示」（2026-12-23 渠道页缺陷②，展示与能力分离）。
import { DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS } from "./channels-sync.js";
// ⚠️ 逐账号签到聚合：渠道页明细与总览卡**共用**这一个（见函数注释）。
import { aggregatePluginCheckinOf } from "./channels-methods.js";
import { createSensenovaDomain } from "./sensenova.js";
import { createModelsDomain } from "./models.js";
import { createOverviewDomain } from "./overview.js";
import { createPluginAuthDomain } from "./plugin-auth.js";
import { getCachedCheckin, setCachedCheckin, invalidateCheckinCache } from "./checkin-cache.js";
import { inCheckinScope } from "./checkin-scope.js";
import { applySensenovaLoginSetting } from "./sensenova-login.js";
import type {
  ApiResult,
  ChannelModelPatch,
  ChannelModelSpec,
  ChannelOverview,
  ChannelOverviewAccount,
  ChannelOverviewCard,
  CheckinAllResult,
  CheckinChannelStatus,
  CheckinOverview,
  LogicalModelsWriteInput,
  ProviderState,
  RecentRequest,
  RendererApi,
  RequestLogStatus,
  RedactStatsView,
  UsageGranularity,
  UsageGroup,
  UsageSource,
  UsageHistory,
  UsageRange,
  BotIdentityRefreshResult,
} from "./types.js";
import type { PluginAuthMethods } from "./plugin-auth.js";

/**
 * 面板装配的宿主依赖 —— 只有一样东西必须由装配层提供:
 * `syncSensenovaPool`(读 vault 里的 secret 重灌连接器账号池;vault 实例是各宿主
 * 自己的,所以不能写在面板包里)。其余全部来自 {@link PanelContext}。
 */
export interface PanelDeps {
  /** 用库里 sensenova 凭据重灌连接器账号池(整池替换,保留同名运行态)。 */
  syncSensenovaPool: (vault: CredentialVault) => Promise<void>;
  /**
   * 回填「额度重置点查询」给连接器(2026-12-12)。
   *
   * 连接器捕获 `token plan entitlement exhausted` 后要把该号标成额度耗尽并跳过
   * 后续选号 —— 用户定案「sensenova 会把请求送到没额度的账号」不允许。而「禁到
   * 何时」只有面板的额度快照知道(5h/周重置点),连接器是纯逻辑层拿不到。
   *
   * 经 deps 注入而不是跨行 import `setup.ts`(R1 行隔离)。
   * 未提供 → 连接器回落 5h 保守值(能工作,只是可能多禁一会儿)。
   *
   * 2026-12-16 加 `model`:Flash-Lite 系列花的是专属积分池,恢复时刻要读专属池
   * 的窗口(见该渠道的 `poolResetHintOf`)。
   */
  onSensenovaResetHint?: (fn: (username: string, model: string) => number | null) => void;
  /**
   * 回填「账号还有没有额度」查询给连接器(2026-12-12)。
   *
   * 连接器选号阶段用它跳过快照已见底的号 —— 只靠「收到 entitlement 错误后才禁」
   * 太晚:实测 `buhhuv` 5h 余 0,请求仍被送过去。
   * 未提供 → 连接器不看额度(fail-open)。
   *
   * 2026-12-16 加 `model`(用户定案「Flash Lite 不受通用积分额度影响」):
   * Flash-Lite 系列看专属池,其它模型看通用池。
   */
  onSensenovaQuotaAvailable?: (fn: (username: string, model: string) => boolean | null) => void;
}

/** `createPanel` 的产物:方法表 + sensenova key 自愈入口(网关 401 时用)。 */
export interface PanelBundle {
  panel: Panel;
  /**
   * sensenova 账号的 API key 自愈(先探活,失效则建新 key 并换池)。
   * 网关注入点拿到 401/403 时 fire-and-forget 调它;建 key 要等 IAM 传播,
   * 所以**不阻塞当轮请求**,当轮仍按失败处理(照常落冷却)。
   */
  snRepairKey: (username: string, reason: string) => Promise<{
    ok: boolean;
    message: string;
    created: boolean;
    dropped: string[];
  }>;
}

export interface Panel extends RendererApi {
  listProviders(): Promise<ProviderState[]>;
  setAccountEnabled(provider: string, index: number, enabled: boolean): Promise<void>;
  getRecentRequests(limit?: number): Promise<RecentRequest[]>;
  getRequestLogStatus(): Promise<RequestLogStatus>;
  /** API key 占位替换的只读观测（类型/长度/前后缀，绝不含原值）。 */
  getRedactStats(limit?: number): Promise<RedactStatsView>;
  getUsageSummary(): Promise<UsageHistory>;
  /** 网关运维:重启监听(托盘菜单与面板按钮同一实现,返回人话结论)。 */
  restartGateway(): Promise<ApiResult>;
  /**
   * 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查 bot_identity 里已知 openid，
   * 忽略 TTL（no_friend 也重试一次）。宿主未注入刷新能力时返回
   * { ok:false, refreshed:0, failed:0 }，不抛错。
   *
   * 为什么挂 Panel 而不是 RendererApi：panel-ui/api.ts 保留 RendererApi 的局部类型镜像
   * （避与 panel/** 并行开发冲突），新增方法会逼它同步——契约同步由 lead 转给
   * settings-page。IPC 方法名本身不受影响（invokePanel 按字符串调用）。
   */
  refreshBotIdentities(): Promise<BotIdentityRefreshResult>;
  /**
   * 插件登录五方法（magpie auth.methods，Phase 1；用户已授权新增）。
   *
   * 与 refreshBotIdentities 同理挂 Panel 而不是 RendererApi：panel-ui/api.ts
   * 保留 RendererApi 的局部类型镜像（避与 panel/** 并行开发冲突），新增方法会
   * 逼它同步 —— 契约同步由 lead 转给 settings-page。实现是 ctx.pluginAuth 窄槽
   * 的薄转发（见 panel/plugin-auth.ts），未注入时如实返回「能力不可用」。
   */
  pluginMethods: PluginAuthMethods["pluginMethods"];
  pluginLogin: PluginAuthMethods["pluginLogin"];
  pluginLoginCallback: PluginAuthMethods["pluginLoginCallback"];
  pluginLoginCancel: PluginAuthMethods["pluginLoginCancel"];
  pluginLoginStatus: PluginAuthMethods["pluginLoginStatus"];
  pluginModels: PluginAuthMethods["pluginModels"];
  /** 额度窗口（L2）：调插件 auth.usage；面板链路，不进推理桥。可选账号参数（task-24）。 */
  pluginUsage: PluginAuthMethods["pluginUsage"];
  /** 动作按钮（L3）：调插件 auth.action；只回 message。可选账号参数（task-24）。 */
  pluginAction: PluginAuthMethods["pluginAction"];
  /** 列该 provider 全部凭据行 + 状态（task-24：死号不再隐身）。 */
  pluginAccounts: PluginAuthMethods["pluginAccounts"];
  /** 签到：调插件 auth.checkin（task-24 补入面板对象 —— 之前只在 ctx.pluginAuth 上）。 */
  pluginCheckin: PluginAuthMethods["pluginCheckin"];
  pluginReload: PluginAuthMethods["pluginReload"];
}

export function createPanel(ctx: PanelContext, deps: PanelDeps): PanelBundle {
  // SenseNova「是否登录」开关（2026-12-21）：重启后按库里存的 `sensenova.login_enabled`
  // 恢复 `SENSENOVA_LOGIN_STATE.frozen`。缺键 → 冻结（保持 2026-12-18 默认冻结）。
  applySensenovaLoginSetting(ctx);
  // 网关状态**每次现读**(不缓存):restartGateway 会换掉 ctx.gatewayState.gateway。
  
  // 暴露面的内存 overlay(setDeploymentExposure 记录用户意图;持久化由逻辑模型成员表达)。
  // 模型暴露标记(setModelExposure / setSensenovaExposure)已改为真写 db.real_model.hidden。
  

  // ── 小工具 ───────────────────────────────────────────────────────────────

  
  const getSetting = (key: string, fallback: string): string => {
    const v = ctx.db.setting.get(key)?.v;
    return v === null || v === undefined || v === "" ? fallback : v;
  };

  /** stats_daily 最大日期(= 数据里"今天";无数据 → null)。 */
  const lastStatsDay = (): string | null => {
    const row = ctx.db.raw.prepare("SELECT MAX(day) AS m FROM stats_daily").get() as
      | { m: string | null }
      | undefined;
    return row?.m ?? null;
  };

  /** 该 provider 的启用账户(overlay 优先,其次配置)。 */
  const enabledAccounts = (pid: string): Array<{ username: string; credentialRef: string }> =>
    ctx.registry.listAccounts(pid)
      .filter((a) => ctx.accountOverlay.get(a.credentialRef) ?? a.enabled)
      .map((a) => ({ username: splitRef(a.credentialRef)[1], credentialRef: a.credentialRef }));

  /**
   * 真实模型视图(注册表为主,db.real_model 行作 overlay)。
   *
   * ⚠️ 第四参 `isChannelEnabled` 不可省(2026-12-11 用户报「渠道子组件未开启,
   * 模型仍在列表中」):db overlay 必须与注册表的渠道屏蔽同口径,否则关闭渠道
   * 的模型会被 db 行原样加回来。
   */
  const realModelMap = (pid?: string): Map<string, ModelView> =>
    realModelMapOf(ctx.registry, ctx.db, pid, ctx.isChannelEnabled);

  const modelViewOf = (provider: string, model: string): ModelView | undefined =>
    realModelMap(provider).get(`${provider}/${model}`);

  

  
  /**
   * 从所有逻辑模型的 `members` 里摘掉 `targetRealModelId`(`"provider/model"`),
   * 返回摘掉的**成员条数**(跨逻辑模型累加)。对齐
   * `api.py:_strip_member_from_logical_models`。
   *
   * ⭐ 为什么必须连锁摘: `logical_model.members` 是 JSON 数组,**没有**
   * `ON DELETE CASCADE` —— 直接删 `real_model` 行会让引用它的档链留下一档
   * 指向空气(调度时 `endpointChain` 展开出 0 个端点,整条链静默少一档)。
   * 2026-10-18(m04740)把旧的「409 拦下来让用户先去手动摘」改成
   * 「删除即连锁摘除」。
   *
   * ⚠️ **摘除时保持原数组顺序** —— `members` 的有序性就是 priority(D13),
   * 过滤掉一项后其余项下标整体前移,恰好等于「这一档没了、后面顺位顶上」。
   *
   * ⚠️ 只动 **db.logical_model**(唯一真源);摘完调用 syncRegistry 让内存
   * 索引立刻对齐,页面与调度同时消失。返回值 = 真正摘掉的条数。
   */
  const stripMemberFromLogicalModels = (targetRealModelId: string): number => {
    let removed = 0;
    const [tp, tm] = [targetRealModelId.slice(0, targetRealModelId.indexOf("/")),
      targetRealModelId.slice(targetRealModelId.indexOf("/") + 1)];
    for (const row of ctx.db.logicalModel.list()) {
      const parsed = parseDbMembers(row.members);
      const kept = parsed.filter((m) => !(m.provider === tp && m.model === tm));
      if (kept.length === parsed.length) continue;
      ctx.db.logicalModel.update({
        name: row.name,
        members: JSON.stringify(kept),
      });
      removed += parsed.length - kept.length;
    }
    return removed;
  };/**
   * 该 (provider, model) **自己最近一个有可用计时数据的那天**的全部原料
   * (valid/ranked 窗口查询,2026-10-14 用户定)。
   *
   * ⭐ 三条口径,一条都不能改:
   * 1. **逐模型各自取最近一天**,不取全库同一天 —— 不同模型的流量分布差得远
   *    (有的天天在用,有的半个月才调一次),强行统一到全库最后一天会让冷门模型
   *    永远没有徽章,而它们上一次调用的数字其实还在库里。
   * 2. **异常行整行剔除**:`latency_sum_ms` / `ttft_sum_ms` / `ttft_requests`
   *    **任意一个为 0** 就当「这天没采到计时」跳过,继续往前找。历史上有一段
   *    日子网关还没埋 TTFT,那几天三列全是 0;不剔掉会把分母压成 0,或者拿
   *    0 ms 冒充一次真实的首字延迟。
   * 3. **选中日全部字段都按那一天取**,不只是 TTFT/TPS 两个比率 —— 否则同一行里
   *    会出现「TTFT 是 10-13 的、请求数是全历史的」这种缝合怪。
   *
   * ⚠️ `latency_day` 是**选中那天的日期字符串**(「这条数字是哪天的」),
   * 不是平均延迟毫秒数。以前它返回 `latencySum / requests`,前端
   * `latencyTitle` 按同一口径当日期渲染,于是把一个毫秒数当天,
   * tooltip 里出现「2026-10-19 记录 · 1234 ms」之外的第三处错位。
   * 从来没有有效计时行 → `latency_day = null`,两个徽章都不显示。
   */
  // ── 旧兼容:providers 视图 / 最近请求 ─────────────────────────────────────

  
  
  // ── 用量历史聚合(getUsageHistory 的共享骨架) ─────────────────────────────

  
  /**
 * `scheduler.rules_p<priority>` 的深校验 —— 数组形状,键名即档位。
 *
 * 2026-10-22 用户定案拆 5 键:priority 1/2/3/4/0 各一个键,数组元素里
 * **不写 priority**(键名即档位,写了由这里拒绝,避免双真源)。
 *
 * 为什么保存时就要拒:下面每一种形状**存进去都不会生效**(引擎会逐条回落),
 * 而回落后用户看到的是「我明明改了,怎么没变化」。挑几个最典型的:
 * - 带 `times` 的规则**必须同时有 model**:引擎 `_rules_for` 按精确
 *   `provider+model` 匹配端点,没有 model 的时段规则永远命中不了任何端点;
 * - 时段规则(带 `window.times`)只允许出现在 priority 0(禁用)或 4(高峰降级)
 *   两个档位键里;写进 1/2/3 档在读取端会被静默按 exclude 处理
 *   (「priority 1 莫名变成禁用」);
 * - `cooldown` 规则只进冷却覆盖表、**不参与调度**,出现在这里就是死配置。
 *
 * @param priorityKey 档位键名(如 `scheduler.rules_p4`),决定这条校验允许什么。
 * @returns 错误文案;`null` = 通过。
 */


  // ── 域装配 ──────────────────────────────────────────────────────────────
  // 拆分第五刀:渠道域(48 闭包 + 17 方法 + 3 个客户端路径函数)已搬去
  // assembly-channels.ts;第四刀:sensenova 域已搬去 assembly-sensenova.ts。
  // 顺序有讲究:sensenova 域要拿渠道域的目录缓存与合并结果,所以渠道域先建。
  const chd = createChannelsDomain(ctx, {
    realModelMap,
    modelViewOf,
    stripMemberFromLogicalModels,
  });

  // 自动刷新 tick（用户 2026-12-02 定案：refresh 应该自动进行）：每 10 分钟扫一遍
  // 支持刷新的渠道（trae/workbuddy/minimax），到期前 5 分钟内的凭据自动换新，
  // 不用等人在面板点「刷新」。启动先跑一轮；失败只打日志（tick 自身已吞异常）。
  const AUTO_REFRESH_TICK_MS = 10 * 60 * 1000;
  void chd.autoRefreshTick().catch(() => {});
  setInterval(() => {
    void chd.autoRefreshTick().catch(() => {});
  }, AUTO_REFRESH_TICK_MS);

  const snn = createSensenovaDomain(ctx, {
    lastStatsDay,
    realModelMap,
    modelViewOf,
    mergedChannelModels: chd.mergedChannelModels,
    chCatalogCache: chd.chCatalogCache,
    chCatalogGate: chd.chCatalogGate,
    chAwaitCatalog: chd.chAwaitCatalog,
    mergeCatalog: chd.mergeCatalog,
    syncSensenovaPool: deps.syncSensenovaPool,
  });

  // ⚠️ **回填 sensenova 额度探针**(2026-12-12):渠道域的 `chQuotaFetch` 用它,
  // 而渠道域比本域先创建(它要给本域提供目录缓存),所以只能在这里补。
  // 不回填 → `syncAllQuota` 的 warmup 门刷不到 sensenova → 重启后它的到期恒 null
  // → due-first 把它沉到末位,第一条请求打到积分已耗尽的 codearts 吃 400。
  chd.setSensenovaQuotaProbe((username) => snn.probeQuota(username));

  // 🔌 **额度重置点查询**(2026-12-12):连接器捕获 `token plan entitlement exhausted`
  // 后要把该号标成「额度耗尽」并跳过后续选号,而「何时恢复」只有本域快照知道。
  // 经 deps 注入(不跨行 import setup);未注入 → 连接器回落 5h 保守值。
  deps.onSensenovaResetHint?.(snn.poolResetHintOf);
  deps.onSensenovaQuotaAvailable?.(snn.poolAvailableOf);

  // ⚠️ `accountsWithKeySync` 必须传(2026-12-12):头部「可用/冷却」的分母要与
  // 模型总览页同源 = **有密钥**的凭据。不传会退回 registry 全量凭据行,
  // 被没密钥的座位撑大后头部会永远报「冷却 0」。
  const od = createOverviewDomain(ctx, { realModelMap, accountsWithKeySync: chd.accountsWithKeySync });

  // 模型域(第六刀):逻辑模型 / 部署与暴露 / 供应商侧读写。
  // 三个共享闭包走 deps —— 它们也被渠道域与 sensenova 域用,只留一份在这里。
  const md = createModelsDomain(ctx, {
    realModelMap,
    modelViewOf,
    stripMemberFromLogicalModels,
    lastStatsDay,
    accountsWithKeySync: chd.accountsWithKeySync,
    accountsWithKey: chd.accountsWithKey,
    // 「尝试从上游获取」思考档位:trae/workbuddy/sensenova 的档位只在
    // 各自的目录端点里,得走渠道域这条现成的路。
    chAwaitCatalog: chd.chAwaitCatalog,
  });

  // 插件登录域(magpie auth.methods,Phase 1):只转发 ctx.pluginAuth 窄槽 ——
  // 会话/落库/超时全在宿主半(src/plugin-login-host.ts),面板零状态。
  const pauth = createPluginAuthDomain(ctx);

  // 签到总览 / 一键全部签到(总览页「每日签到」卡)。
  //
  // 真源分散在两个域:trae/workbuddy 在渠道域(checkinStatus/checkinClaim),
  // 这里只做**聚合**,不自己打上游。
  const errTextOf = (err: unknown): string => {
    if (err instanceof Error) return `${err.constructor.name}: ${err.message}`.slice(0, 300);
    return String(err).slice(0, 300);
  };
  const checkinLabelOf = (pid: string): string => providerDisplayName(pid);

  /**
   * 插件渠道的签到行（2026-12-14 修，task-28）。
   *
   * 返回 `null` = **不是插件渠道**（或插件没签到钩子）→ 调用方落回原生判定，
   * 行为逐字不变。
   *
   * ⚠️ 为什么必须有这条支路（用户 2026-12-14 实测「签到卡片显示不全」）：
   * 六渠道插件化后 protocol 恒为 `"plugin"`，而 `checkinSupported(protocol)`
   * 判的是 provider **名**是否在 `CHECKIN_PROVIDERS` 里 —— 对插件渠道永远
   * false ⇒ 签到卡里**整行消失**（Trae/MiniMax/CodeArts 只因在下方有专段才幸免）。
   *
   * 口径：**不伪造**「已签/待签」——插件说 `done`/`claimed` 才算已签，
   * `failed` 进 error，`ineligible`/`inactive` 进 reason。
   */
  const pluginCheckinRowOf = async (
    pid: string,
  ): Promise<CheckinChannelStatus | null> => {
    const binding = ctx.pluginChannelOf?.(pid);
    if (binding === undefined) return null;
    const auth = ctx.pluginAuth;
    if (auth === undefined) return null;
    const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
    if (accounts.length === 0) return null;
    // ⚠️ **逐账号查**（2026-12-16 用户报「wb 为什么没有多账号签到」）。
    //
    // 旧实现在这里只调一次 `pluginCheckin(provider, false)`（**不传 account**）
    // ⇒ 宿主取 rows[0] ⇒ 总览只反映第一个号；并且写死 `countExact:false`，
    // 理由是「插件协议拿不到逐账号结果」—— **那句是错的**：magpie 的
    // `auth.checkin` 早支持按 `account` 精确匹配（task-24），
    // `pluginCheckinClaimAllOf` 也已逐账号跑（2026-12-15 修 minimax 1/2 时做的）。
    //
    // 现在与渠道页明（`channels-methods.ts` 的 `pluginCheckinStatusOf`）
    // **共用** `aggregatePluginCheckinOf` —— 两处各写一份必然口径漂移。
    const checkinAccounts = await chd.checkinAccountsOf(pid).catch(() => []);
    const agg = await aggregatePluginCheckinOf(checkinAccounts, (username) =>
      auth.pluginCheckin(binding.pluginProvider, false, username),
    );
    if (agg.unsupported) return null; // 插件没有签到钩子 → 落回原生
    // ⚠️ 代表账号这一格出错时，逐账号明细仍要展示（别的号可能是好的）。
    const rep = agg.representative;
    const allFailed = agg.total > 0 && rep !== null && rep.error !== null && agg.errors === agg.total;
    return {
      provider: pid,
      label: checkinLabelOf(pid),
      supported: true,
      // ⚠️ 只数**启用**账号（停用的死号不进分母）—— 与明细同源。
      accounts: agg.total > 0 ? agg.total : accounts.length,
      // ⚠️ 现在**是**逐账号精确计数了 ⇒ true，前端能显示「2/2 已签」。
      countExact: true,
      checkedIn: agg.checkedIn,
      pending: agg.pending,
      // ⚠️ `credit <= 0` 一律记 null（2026-12-15 用户定案「读不到直接不显示，
      // 而不是显示 0」）：AStudio 今天没弹窗时插件回 `credit: 0`，那是「没领到、
      // 也没读到今天该发多少」，不是「今天发了 0 分」。同文件其它几条签到分支
      // 已经用 `dailyCredit > 0 ? dailyCredit : null` 的写法，这里对齐。
      // ⚠️ 多账号时 = 各**已签**账号积分之和（与 trae 分支同口径：未签的号不计）。
      dailyCredit: agg.credits.length > 0 ? agg.credits.reduce((a, b) => a + b, 0) : null,
      // 各账号今日积分**完全相同**才给单号值（前端显示「值×账号数」）。
      perAccountCredit:
        agg.credits.length > 1 && new Set(agg.credits).size === 1 ? agg.credits[0]! : null,
      streak: rep?.streak_days ?? null,
      reason:
        rep?.outcome === "ineligible" || rep?.outcome === "inactive"
          ? rep.message ?? null
          : null,
      // ⚠️ 只有**全部**账号都失败才把错误挂到整行；个别号失败留在明细里
      // （否则一个死号会让整行看起来「渠道坏了」）。
      error: allFailed ? (rep?.error ?? "插件签到查询失败") : null,
    };
  };

  const checkinOverviewImpl = async (): Promise<CheckinOverview> => {
    const channels: CheckinChannelStatus[] = [];

    // 每个渠道的「打上游取状态」fetcher + 按日缓存(2026-11-07 性能定案):
    // 签到一天一次,同周期内重复进页面不再打上游;失败只缓存 1 分钟。
    // fetcher 返回 CheckinChannelStatus,failed 由 error 字段有无决定。
    //
    // ⚠️ fetcher 必须是**惰性 thunk**(2026-12-25 用户报「页面签到状态没有缓存」):
    // 调用方若先 `await` 求值出结果再包一层 `async () => row`,上游就在查缓存
    // **之前**被打了一遍 —— 命中路径形同虚设。所有调用点一律传 `() => 取数(...)`。
    const cachedChannel = async (
      provider: string,
      /**
       * 取数回调。返回 `null` = **这一行不该出现**(典型:渠道一个账号都没有)。
       *
       * ⚠️ 2026-11-09 用户定案「accounts === 0 直接隐藏行」:隐藏是**展示层
       * 的决定**,所以让它从这里表达,而不是塞一个 accounts=0 的空状态
       * 再让前端过滤 —— 后者会让「缓存里有什么」和「页面显示什么」两套口径。
       * 返回 null 时**不写缓存**(下次照样重新判,账号导入后立刻出现)。
       */
      fetcher: () => Promise<CheckinChannelStatus | null>,
    ): Promise<CheckinChannelStatus | null> => {
      const hit = getCachedCheckin(provider);
      if (hit !== undefined) return hit.value as CheckinChannelStatus;
      let result: CheckinChannelStatus | null;
      try {
        result = await fetcher();
      } catch (e) {
        // fetcher 自己兜错误(不抛);走到这里说明它坏了,兜一层再缓存。
        result = {
          provider,
          label: checkinLabelOf(provider),
          supported: true,
          accounts: 0,
          countExact: false,
          checkedIn: null,
          pending: null,
          dailyCredit: null,
          perAccountCredit: null,
          streak: null,
          reason: null,
          error: errTextOf(e),
        };
      }
      // null = 隐藏:不写缓存,免得「隐藏」被缓存成一份可命中的值。
      if (result === null) return null;
      setCachedCheckin(provider, result, result.error !== null);
      return result;
    };

    // ── workbuddy:原生签到模块(representative status + 账号数)──
    // ⚠️ trae / minimax 都不在这条通道里:它们必须**逐账号读**(见下方专段)——
    //   代表账号通道只给一个 0/1,两个账号「一个已签一个未签」会显示错,
    //   且「领到多少」按账号可能不同(400/1000 连签档),聚合会吞掉数字。
    //   trae 在 2026-11-09 从这条通道拆出(用户报「两个账号只显示一个」)。
    for (const pid of CHECKIN_PROVIDERS) {
      // 逐账号读的渠道(minimax/trae)与 B 族 codearts 都单列在后面:
      // 前者要 per-account 计数,后者走 AK/SK;不能落进「代表账号 + workbuddy 兜底」
      // 的分支 —— 那会把 workbuddy 的错误挂到 CodeArts 行上。
      if (pid === "minimax" || pid === "trae" || pid === "codearts") continue;
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      // ── 插件渠道分支（2026-12-14 修，task-28）────────────────────────────
      //
      // ⚠️ **必须在 `checkinSupported` 判定之前**（下面 :403 那道门判的是
      // provider **名**是否在 CHECKIN_PROVIDERS 里，而插件渠道的 protocol 恒为
      // `"plugin"` ⇒ 这道门对插件渠道**永远 false** ⇒ 整行 continue 不渲染。
      // 结果：workbuddy / astudio 插件化后**签到卡整行消失**（用户截图里只剩
      // Trae/MiniMax/CodeArts 三家 —— 那三家在下方有专段，绕过了这道门）。
      //
      // 这里改成：绑定到插件且插件有 `auth.checkin` 钩子 → 直接读插件的签到状态，
      // 渲染成一行；未绑定 / 插件没钩子 → 落回原生判定（**行为逐字不变**）。
      //
      // ⚠️ 2026-12-25 用户报「页面签到状态没有缓存」：`pluginCheckinRowOf` 必须
      // 以 **thunk** 传进 `cachedChannel`（`() => pluginCheckinRowOf(pid)`），
      // 不能先求值再包一层 `async () => pluginRow` —— 后者会让逐账号查上游在
      // **查缓存之前**就发生，缓存命中路径等于没有缓存（概览页每次打开都重打一轮）。
      // thunk 让「先查缓存、命中直接返回」真正成立：命中时零上游调用。
      const pluginRow = await cachedChannel(pid, () => pluginCheckinRowOf(pid));
      if (pluginRow !== null) {
        channels.push(pluginRow);
        continue;
      }
      if (!pdef || !checkinSupported(protocol)) {
        // ⚠️ 未配置 / 不支持签到的渠道**不再出现在概览里**(2026-11-09 用户定案
        // 「accounts === 0 直接隐藏行」):一行「不支持签到」既不提供信息,
        // 又把「本可以签到、只是还没导入账号」的渠道混在一起,看起来像故障。
        continue;
      }
      {
        // ⚠️ cachedChannel 可能返回 null(该渠道 0 账号 → 不占一行)。
        // 用局部变量接住再判,避免把 null 塞进 channels(那会让下游
        // `.provider` 读到 undefined)。
        const row = await cachedChannel(pid, async () => {
          const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
          // 0 账号 → 不占一行(用户定案:accounts === 0 直接隐藏)。
          if (accounts.length === 0) return null;
          try {
            const st = await chd.methods.checkinStatus(pid);
            const claimed =
              st.checked_in === true || st.did_checked_in === true
                ? true
                : st.checked_in === false || st.did_checked_in === false
                  ? false
                  : null;
            return {
              provider: pid,
              label: checkinLabelOf(pid),
              supported: true,
              accounts: accounts.length,
              countExact: false,
              checkedIn: claimed === null ? null : claimed ? 1 : 0,
              pending: claimed === null ? null : claimed ? 0 : 1,
              dailyCredit: st.daily_credit ?? st.today_credit ?? null,
              perAccountCredit: null,
              streak: st.streak_days ?? null,
              reason: st.reason ?? null,
              error: st.error ?? null,
            };
          } catch (e) {
            return {
              provider: pid,
              label: checkinLabelOf(pid),
              supported: true,
              accounts: accounts.length,
              countExact: false,
              checkedIn: null,
              pending: null,
              dailyCredit: null,
              perAccountCredit: null,
              streak: null,
              reason: null,
              error: errTextOf(e),
            };
          }
        });
        if (row !== null) channels.push(row);
      }
    }

    // ── codearts:B 族 AK/SK 签到(与 workbuddy JWT 完全独立)────────────
    // 逐账号只读活动列表:codeartsIdeCheckin(confirm:false) 只发签名的
    // delivery GET,不发 claim/confirm 写请求;已签/可领由上游 status 给出。
    // 每个账号的 error 只写入这一行;不和 workbuddy/其它渠道共用 message 变量。
    if (ctx.registry.getProvider("codearts")) {
      const row = await cachedChannel("codearts", async () => {
        const accounts = await chd.methods.getChannelAccounts("codearts").catch(() => []);
        if (accounts.length === 0) return null;
        const rows = await ctx.vault.list("codearts");
        let checkedIn = 0;
        let pending = 0;
        let dailyCredit = 0;
        let error: string | null = null;
        let reason: string | null = null;
        const credits: number[] = [];
        for (const acc of accounts) {
          const full = rows.find((r) => r.username === acc.label);
          const raw = (full?.raw ?? {}) as Record<string, unknown>;
          const accessKey = typeof raw["accessKey"] === "string" ? raw["accessKey"] : "";
          const secretKey = typeof raw["secretKey"] === "string" ? raw["secretKey"] : "";
          if (accessKey === "" || secretKey === "") {
            error = error ?? `账号 ${acc.label} 缺少 accessKey/secretKey`;
            continue;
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
                label: acc.label,
              },
              { confirm: false },
            );
            if (res.code === -1 && /没有签到活动/.test(res.message)) {
              reason = reason ?? "该渠道当前没有签到活动";
              continue;
            }
            if (res.code === -1) {
              if (res.credit > 0) {
                credits.push(res.credit);
                dailyCredit += res.credit;
              }
              if (res.already) checkedIn += 1;
              else {
                pending += 1;
                // codeartsIdeCheckin(confirm:false) 的 message 是「可领取 N 积分(干跑,未写)」——
                // 这是给领取调用看的口径；在「只读状态」里展示会让人以为签到坏了。
                // 这里改成与其余渠道一致的「今日可领取 N 积分(未签)」。
                reason =
                  reason ??
                  `今日可领取${res.credit > 0 ? ` ${res.credit} 积分` : ""}(未签)`;
              }
              continue;
            }
            if (!res.already && res.code !== 0) {
              error = error ?? res.message;
              continue;
            }
            if (res.already) {
              checkedIn += 1;
              reason = reason ?? res.message;
            } else pending += 1;
            if (res.credit > 0) {
              credits.push(res.credit);
              dailyCredit += res.credit;
            }
          } catch (e) {
            error = error ?? errTextOf(e);
          }
        }
        return {
          provider: "codearts",
          label: checkinLabelOf("codearts"),
          supported: true,
          accounts: accounts.length,
          countExact: true,
          checkedIn,
          pending,
          dailyCredit: dailyCredit > 0 ? dailyCredit : null,
          perAccountCredit:
            credits.length > 1 && new Set(credits).size === 1 ? credits[0]! : null,
          streak: null,
          reason,
          error,
        };
      });
      if (row !== null) channels.push(row);
    }

    // ── minimax:逐账号读签到面板 ──────────────────────────────────────────
    // countExact=true:每个账号单独查(两个号一个已签一个未签时,代表账号通道
    // 会显示错);dailyCredit = 各账号「今日档」积分之和 —— 已签时读作「今天
    // ── trae:逐账号查签到(2026-11-09 用户报「两个账号只显示一个」)──
    //
    // 以前 trae 走上面的「代表账号」通道(checkinStatus 只查第一个带令牌的账号),
    // 所以 2 个账号时 `checkedIn` 只有 0/1、`countExact:false` —— 页面显示
    // 「Trae 已签」,看不出是 1 个还是 2 个账号签了。改成与 minimax
    // 同一口径:逐账号查,`countExact:true`,前端就能显示 `已签 2/2`。
    //
    // ⚠️ 签到是**账号级幂等**的(trae 侧实测:`checked_in` 恒按账号返回),
    // 所以逐账号查不会产生重复领取 —— 这里只读 status,不发 claim。
    if (ctx.registry.getProvider("trae")) {
      const row = await cachedChannel("trae", async () => {
        const accounts = await chd.methods.getChannelAccounts("trae").catch(() => []);
        // 0 账号 → 不占一行(用户定案:accounts === 0 直接隐藏)。
        if (accounts.length === 0) return null;
          let error: string | null = null;
          /**
           * 逐账号读数 → 聚合交给纯函数(`trae-checkin-aggregate.ts`)。
           *
           * 为什么抽出去:聚合口径直接决定顶部 chip 是「已签」还是
           * 「2/2 已签 · 今日 100×2」,过去测试重温一遍同款逻辑(副本)而
           * 生产代码改错了它也查不出。现在测试调真实现。
           */
          const readings: TraeCheckinReading[] = [];
          for (const acc of accounts) {
            // 逐账号查:checkinClaim 的 `_index` 参数走同一套账号索引。
            const st = await chd.methods.checkinStatus("trae", acc.index).catch((e: unknown) => {
              error = errTextOf(e);
              return null;
            });
            if (st === null) continue;
            if (st.error) {
              error = error ?? st.error;
              continue;
            }
            // ⚠️ **只有真的签上了才计积分**(2026-11-11 用户报「今日 +200」不对)。
            //
            // `st.daily_credit` 是「这个账号今日的额度」——**未签的账号也有**
            // (bvbhu 已签 100、用户2767 未签也是 100),旧代码全加 → 显示 +200,
            // 但实际只领到 100。改成只累计 `checked_in === true` 的账号。
            const points = st.daily_credit ?? st.today_credit ?? 0;
            // ⚠️ **只有 `checked_in` 才算「这个账号已签」**(2026-11-11 用户指出)。
            //
            // 以前把 `did_checked_in`(设备已签)也算进去,于是同机第二个账号
            // 明明没签到、却因为「本设备今日已签」被计成「已签」——
            // 页面显示 `已签 2/2`,看起来像两个号都签上了,实际只有一个。
            //
            // 两者语义完全不同:
            // - `checked_in`    = **这个账号**今天领到了;
            // - `did_checked_in` = **这台设备**今天签过(可能是别的账号签的)。
            //
            // 设备已签的账号算「未签」(读数里就是 checkedIn:false)。
            const claimed =
              st.checked_in === true ? true : st.checked_in === false ? false : null;
            readings.push({
              checkedIn: claimed,
              points: claimed === true && points > 0 ? points : null,
            });
          }
          const agg = aggregateTraeCheckin(readings);
          return {
            provider: "trae",
            label: checkinLabelOf("trae"),
            supported: true,
            accounts: accounts.length,
            // ⚠️ 2026-12-16 改回 **countExact:true**(用户需求「trae 支持多账号后
            // 更新显示签到账号数」)。
            //
            // 旧决策(2026-11-11 用户定案)写死 countExact:false / perAccountCredit:null,
            // 理由是「trae 按**设备**放行每日签到,同机多账号一天只能签上一个,
            // 显示 1/2 只会让人以为再点点就好了」。
            //
            // 这个理由的前提已不成立:2026-12-20 用户定案设备号在登录时确定
            // (客户端导入 = 真机号,独立授权 = 每次登录一份独立设备号) ——
            // 各自设备号不同,多个账号**可以各自签上**。于是「1/2」变成一个可修的
            // 提示而不是永远补不上的洞;与 workbuddy / minimax 同口径(精确计数 +
            // 单账号积分相同才给 ×N)。共享同一真机号的多个账号仍按实际签上比例
            // 显示「1/2 已签」—— 这是诚实读数,而不是谎报「已签」。
            countExact: true,
            checkedIn: agg.checkedIn,
            pending: agg.pending,
            dailyCredit: agg.dailyCredit,
            // 各已签账号今日额度完全相同才给单号值(前端显示 `今日 100×2`),
            // 与 minimax / codearts / 插件渠道同一口径。
            perAccountCredit: agg.perAccountCredit,
            streak: null,
            // 设备限制:不在界面上解释(2026-11-18 用户定案:签到行只显示
            // 「是否签到 + 积分」,解释性文案一律不写)。签没签上已经由
            // checkedIn 表达,不再作为 reason 展示。
            reason: null,
            error,
          };
      });
      if (row !== null) channels.push(row);
    }

    // ── minimax:逐账号查(见上方注释:代表账号通道会吞掉数字)──
    if (ctx.registry.getProvider("minimax")) {
      const row = await cachedChannel("minimax", async () => {
          const summaries = await ctx.vault.list("minimax");
          let checkedIn = 0;
          let pending = 0;
          let dailyCredit = 0;
          let error: string | null = null;
          // 每账号今日积分:全部相同才给 perAccountCredit(前端显示「值×账号数」)。
          const perAccountPoints: number[] = [];
          for (const s of summaries) {
            // 走 minimaxAccountFor:它绑定 onAuthExpired,401 时自动用
            // refresh_token 续期并重试(2026-11-07:token 寿命只有数小时)。
            const bound = await minimaxAccountFor(ctx.vault, "minimax", s.username);
            if (bound === null) {
              error = error ?? `账号 ${s.username} 没有可用令牌`;
              continue;
            }
            try {
              const panel = await minimaxSigninStatus(bound.account, {
                timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS,
                ...bound.httpOptions,
              });
              const points = panelTodayPoints(panel);
              if (points > 0) {
                dailyCredit += points;
                perAccountPoints.push(points);
              }
              if (panelClaimedToday(panel)) checkedIn += 1;
              else pending += 1;
            } catch (e) {
              error = errTextOf(e);
            }
          }
          return {
            provider: "minimax",
            label: checkinLabelOf("minimax"),
            supported: true,
            accounts: summaries.length,
            countExact: true,
            checkedIn,
            pending,
            dailyCredit: dailyCredit > 0 ? dailyCredit : null,
            // 多账号且各账号积分完全一致 → 给统一单账号值(前端显示 `400×2`)
            perAccountCredit:
              perAccountPoints.length > 1 && new Set(perAccountPoints).size === 1
                ? perAccountPoints[0]!
                : null,
            streak: null,
            reason: null,
            error,
          };
      });
      if (row !== null) channels.push(row);
    }

    // ── 插件渠道（workbuddy-ai / workrally 等，2026-12-23 用户报「签到未接通」）──
    // ⚠️ **必须跳过 `CHECKIN_PROVIDERS`**（2026-12-23 现场重复行修复）：
    // 原生五渠道现在也都是 plugin-bound，上面的原生循环已经逐家出过行，并且
    // `workbuddy` 分支内部第 506 行本就会先走 `pluginCheckinRowOf`（插件派发）。
    // 若这段再对同一批 pid 遍历一遍，五家渠道各出两行（线上实测 10 行）。
    // 这里只补原生集合之外的插件渠道；能力判定仍复用 `pluginCheckinRowOf`
    // （与渠道页明细共用 `aggregatePluginCheckinOf`），与 `checkinAll` 的
    // `inCheckinScope` 同口径，不另写一套能力判定。
    const nativeCheckinIds = new Set<string>(CHECKIN_PROVIDERS);
    for (const pid of pluginChannelIds()) {
      if (nativeCheckinIds.has(pid)) continue;
      // ⚠️ 同上（2026-12-25）：thunk 惰性取数 —— 缓存命中时 `pluginCheckinRowOf`
      // 一次都不执行（零上游）；未命中才逐账号查并写缓存。
      const pluginRow = await cachedChannel(pid, () => pluginCheckinRowOf(pid));
      if (pluginRow !== null) channels.push(pluginRow);
    }

    return { channels };
  };

  /**
   * 插件渠道的 provider id 清单(2026-12-13 L1)。
   *
   * = registry 里 protocol="plugin" 的 provider **∪** setting 表 `plugin.providers`
   * 里配置了、且**入口实际存在**的插件。
   *
   * ⚠️ 为什么要并上后者(这是死锁,不并就永远走不到「接入账号」):
   *   插件的 provider 行是**登录时**才补建的(src/plugin-login-host.ts 的
   *   `ensureProvider`,在 `pluginLogin` 里调用)—— 也就是说「有 provider 行」等价于
   *   「已经登录过」。而渠道页的插件卡正是**接入账号的入口**:只看 provider 行的话,
   *   第一次登录前渠道页根本没有这张卡,用户永远走不到登录入口(鸡生蛋)。
   *
   * ⚠️ 为什么配置项还要**验入口存在**(2026-12-13 用户定案):
   *   配置是用户/代理手写的,插件删了目录却没清配置是常见残留。只验「有 spec 字段」
   *   会凭空出一张空壳卡(实测:删掉 phanthycode 目录后渠道页仍出它的卡,展开才报
   *   「插件未加载」),既误导又占位置。所以入口不存在的配置项**直接不出卡** ——
   *   渠道页是「能用的渠道」的清单,不是「配置表里写了什么」的镜子。
   *   注:只按 spec 路径判存在(目录或文件均可,与 plugin-host 的 resolveEntry 同款
   *   两态),不 import 宿主半的解析逻辑,避免 panel → src 的反向依赖。
   *
   * 配置来源:setting 表 `plugin.providers`(与 src/plugin-host.ts 的
   * PLUGIN_PROVIDERS_KEY 同一键;面板包不 import 宿主半,故此处写常量)。
   */
  const pluginChannelIds = (): string[] => {
    const ids = new Set<string>();
    for (const p of ctx.registry.listProvidersByProtocol("plugin")) ids.add(p.id);
    // 配置里已登记的插件(即使还没登录过、provider 行还没建)。
    const raw = ctx.db.setting.get("plugin.providers")?.v;
    if (raw) {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
            // 条目形状与 plugin-host 的 readConfig 同款:必须有 spec 才算配置好。
            if (!value || typeof value !== "object" || Array.isArray(value)) continue;
            const spec = (value as { spec?: unknown }).spec;
            if (typeof spec !== "string" || spec.trim() === "") continue;
            // 入口不存在 = 插件已被删除,配置是残留 → 不出卡(见上方说明)。
            if (!existsSync(spec.trim())) continue;
            ids.add(id);
          }
        }
      } catch {
        // 配置不是合法 JSON:忽略(与 plugin-host 的 readConfig 同款口径,不炸整页)。
      }
    }
    return [...ids].sort();
  };

  // ── 渠道页卡头聚合(2026-11-07 合并页定案)──────────────────────────────
  //
  // **只读缓存,绝不打上游**:卡头"余额常显"的数据源是各域的运行期缓存
  // (chQuotaCache / sensenovaQuotaCached)。缓存没命中
  // 就显示「未采集」,展开卡片后由页面自己的刷新走真取数。
  // 四个渠道固定顺序:Trae → MiniMax → SenseNova → WorkBuddy(隐藏)。
  //
  // 每张卡带 `enabled`:来自 DSH 子组件的 live 开关(2026-12-06 用户定案:开关就是
  // 子组件,不做 `setting` 表镜像)。**已关闭的渠道照样出卡但 `enabled:false`**,由
  // 前端过滤掉 —— 数据层仍然「有凭据就出卡」,过滤职责只在渲染层一处,方便复用。
  const channelOverviewImpl = async (): Promise<ChannelOverview> => {
    const cards: ChannelOverviewCard[] = [];

    const accountsOfProvider = async (pid: string): Promise<ChannelOverviewAccount[]> => {
      const out: ChannelOverviewAccount[] = [];
      // ⚠️ 2026-12-19 ghost 行修复:`registry.listAccounts` 读的是**静态快照**
      // (core/config/providers.ts 的 snapshot.accounts,只在 syncRegistry() 时重投影)。
      // 凭据行被外部删除(脚本/手工)后没有任何代码触发 syncRegistry,面板会一直列出
      // 已不存在的账号(用户以为没删掉)。这里以 `vault.list` 的**当前真实凭据行**做
      // 交集;vault 读失败时 live 保持 null、退化为原行为 —— 宁可留旧行,也不把面板搞空。
      let live: Set<string> | null = null;
      try {
        live = new Set((await ctx.vault.list(pid)).map((c) => c.username));
      } catch {
        live = null;
      }
      for (const acc of ctx.registry.listAccounts(pid)) {
        const [, username] = splitRef(acc.credentialRef);
        if (live !== null && !live.has(username)) continue;
        const cached = chd.chQuotaCache.get(`${pid}/${username}`);
        const snap = cached?.snapshot ?? null;
        out.push({
          label: username,
          left: snap?.remaining ?? null,
          // ⚠️ 探测失败时 remaining 也是 null —— 带上 error 让卡头能显示「为什么
          // 没数」（未采集 ≠ 登录失效，用户分不清这两个）。
          error: snap?.error ?? null,
          expiresAtMs: snap?.expires_at ? snap.expires_at * 1000 : null,
          // trae/workbuddy 的到期来自上游包里真实到期(minimax 走自己的分支)
          expiresEstimated: false,
          fetchedAtMs: cached?.fetchedAtMs ?? 0,
        });
      }
      return out;
    };

    // Trae / WorkBuddy:运行期额度缓存(chQuotaCache)
    for (const pid of ["trae", "workbuddy"]) {
      const accounts = await accountsOfProvider(pid);
      cards.push({
        provider: pid,
        label: checkinLabelOf(pid),
        // 渠道开关真源 = DSH 子组件的 live 值(2026-12-06 定案,无 setting 镜像):
        // false 时前端不渲染这张卡(子组件关了,渠道页就不该再挂一行)。
        enabled: ctx.isChannelEnabled(pid),
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }

    // MiniMax:额度缓存(probe_minimax_quota 写的同一份 chQuotaCache)
    {
      const accounts = await accountsOfProvider("minimax");
      cards.push({
        provider: "minimax",
        label: checkinLabelOf("minimax"),
        enabled: ctx.isChannelEnabled("minimax"),
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }

    // CodeArts:AK/SK 签名网关,没有额度探针(不进 CH_QUOTA_PROVIDERS),但凭据
    // 仍在 credential 表里 —— 卡头按凭据行出账号(未采集 = 余额未知),和 minimax
    // 同款「有凭据就出卡」口径。展开后由 ChannelPage 读 real_model 列模型。
    {
      const accounts = await accountsOfProvider("codearts");
      cards.push({
        provider: "codearts",
        label: checkinLabelOf("codearts"),
        enabled: ctx.isChannelEnabled("codearts"),
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }

    // AStudio:凭据 secret 列放 modelBearerToken（推理用），raw_json 放 Cookie
    // 三件套（ssoSessionId/accountId/token，签到+额度用）；两族凭据不能混用。
    // 额度走 chQuotaCache，行为与 trae/workbuddy 一致：有凭据就出卡，未采集显示未知。
    {
      const accounts = await accountsOfProvider("astudio");
      cards.push({
        provider: "astudio",
        label: checkinLabelOf("astudio"),
        enabled: ctx.isChannelEnabled("astudio"),
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }


    // SenseNova:2026-11-08 重新设计 —— 卡头与展开页共用 generalPoolSummary。
    // 以前这里读 quota.remaining(= 活动积分 + 7d 余量,如 914,851),展开页读
    // w5_remaining(如 119,839),同一张卡两个对不上的数字;expires_at 还是控制台
    // JWT 会话到期(卡头那个 03-04),跟积分没关系。
    // ⚠️ 2026-12-14 用户定案:主数字改为通用池 5h 与周余量的**较小值**
    // (先见底的那个窗口才是真上限),重置时间跟同一个窗口走。
    {
      const cached = new Map(
        snn.methods.sensenovaQuotaCached().map((c) => [c.username, c]),
      );
      // ⚠️ 以 registry 的凭据行为准出行:以前只在「一条缓存都没有」时补行,
      // 于是 3 个账号只拉到 2 个额度快照时,第三个账号在卡头直接消失。
      // 缓存里有、registry 没列出的账号也补上 —— 两个来源的 username 口径
      // 万一漂移,宁可多列也别把有数据的账号弄丢。
      // ⚠️ 同 accountsOfProvider 的 ghost 行修复(2026-12-19):registry 是静态
      // 快照,凭据被外部删除后仍会列出来;以 vault 的当前真实行过滤,读失败退化。
      let sensenovaLive: Set<string> | null = null;
      try {
        sensenovaLive = new Set((await ctx.vault.list("sensenova")).map((c) => c.username));
      } catch {
        sensenovaLive = null;
      }
      const names = ctx.registry
        .listAccounts("sensenova")
        .map((acc) => splitRef(acc.credentialRef)[1])
        .filter((u) => sensenovaLive === null || sensenovaLive.has(u));
      const known = new Set(names);
      const labels = [...names, ...[...cached.keys()].filter((u) => !known.has(u))];
      const accounts: ChannelOverviewAccount[] = labels.map((username) => {
        // ⚠️ 2026-12-15 修（用户报「SenseNova 没显示 5h/7d 较小值」）：
        // 六渠道插件化后，sensenova 的额度刷新走**插件路径**写 `chQuotaCache`，
        // 而 `snQuotaCache`（原生 `snQuotaFetch`）不再被刷新 ⇒ 卡头读到的是空或
        // 插件化前那次拉的旧数（「未采集」/ 1,200,000 这种旧值）。
        // 插件的 `usageOf` 已经把 5h/7d 预聚合成「较小值 + 该窗口自己的 resetsAt」
        // （`core/connectors/sensenova-usage.ts` 的 `display_window_of`），
        // 所以这里优先读 `chQuotaCache` —— 与 trae/workbuddy/minimax 同源。
        // 只有插件缓存没有时才回落原生的 `generalPoolSummary`（保留旧路径兜底）。
        //
        // ⚠️ 2026-12-15 再修（用户报「卡头显示 1,111,501」）：sensenova 的额度快照
        // **有两个写入口**，写的是**同一个键** `sensenova/<username>`：
        //   - 插件路径（`channels-sync.ts` 的 `pluginQuotaSnapshotOf`）；
        //   - 原生路径（`sensenova.ts` 的 `snQuotaFetch`，展开页读账号时后台补拉）。
        // 两条路径原先口径不同（原生写的是 `grant_total + 周窗口余量` = 两窗口
        // **累加** = 1,111,501，插件写的是较小值）⇒ **谁后写谁说了算**，卡头显示
        // 的数取决于刷新顺序而不是口径对错。
        // 现在两条路径都用同一个 `display_window_of` 算「5h/7d 较小值 + 该窗口
        // 自己的 reset_at」⇒ 无论谁后写，卡头显示的都是用户要的那个数。
        // 下面两条分支（插件缓存 / 原生回落）现在口径一致，可以放心共存。
        const pluginCached = chd.chQuotaCache.get(`sensenova/${username}`);
        if (pluginCached !== undefined) {
          return {
            label: username,
            left: pluginCached.snapshot.remaining,
            // 同一口径：插件路径的探测失败（耐插串）也带上 error。
            error: pluginCached.snapshot.error ?? null,
            expiresAtMs: pluginCached.snapshot.expires_at ? pluginCached.snapshot.expires_at * 1000 : null,
            expiresEstimated: false,
            fetchedAtMs: pluginCached.fetchedAtMs,
          };
        }
        const hit = cached.get(username);
        const pool = generalPoolSummary(hit?.quota.pools ?? null);
        // ⚠️ 重置时间必须跟**主数字所属的那个窗口**走(用户 2026-12-14 定案):
        // 主数字取的是 5h/周余量的较小值,若重置恒取 5h,就会出现「数字来自
        // 周窗口、重置写的却是 5h 重置点」这种对不上的统计。
        const resetAt =
          pool?.bindingWindow === "w5"
            ? pool.w5ResetAt
            : pool?.bindingWindow === "w7"
              ? pool.w7ResetAt
              : null;
        return {
          label: username,
          left: pool?.remaining ?? null,
          // ⚠️ 原生回落路径的 `SensenovaQuota` **没有 error 字段**（失败就是 quota
          // 为 null）⇒ 这里给 null（不是「有错」，是「读不到」）。插件分支那边
          // 有真实的 `snapshot.error`（见上方）。
          error: null,
          expiresAtMs: resetAt ? resetAt * 1000 : null,
          expiresEstimated: false,
          fetchedAtMs: hit?.fetchedAtMs ?? 0,
        };
      });
      cards.push({
        provider: "sensenova",
        label: checkinLabelOf("sensenova"),
        enabled: ctx.isChannelEnabled("sensenova"),
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }

    // 插件渠道(magpie plugin 协议,2026-12-13 L1 定案)。
    //
    // 为什么单开一块而不是塞进上面的固定列表:插件渠道是**运行期才知道**的 ——
    // provider 行由插件宿主在 `plugin.providers` 配置加载后补建(protocol="plugin"),
    // 插件数量与 id 都不固定,写死列表必然漏。
    //
    // 启用语义:插件渠道**没有 channel 行**,`isChannelEnabled` 不适用 →
    // enabled 恒为 true;「这张卡要不要出现」= 插件已配置(见 pluginChannelIds)。
    // 账号口径与原生渠道同款(`registry.listAccounts`),额度本轮不做(left 恒 null)。
    //
    // ⚠️ 卡片顺序:原生渠道在前、插件渠道在后 —— 由前端排序保证(任务书「插件渠道排最后」),
    // 这里只负责如实枚举。
    for (const pid of pluginChannelIds()) {
      const accounts = await accountsOfProvider(pid);
      cards.push({
        provider: pid,
        // 人话名:未登记的 provider 原样返回 id(不编名),如 "workrally"。
        label: checkinLabelOf(pid),
        enabled: true,
        signedIn: accounts.length > 0,
        accounts,
        note: null,
      });
    }

    // ⚠️ 2026-12-23 渠道页缺陷②：workrally 按定案「放弃插件估算」永不提供额度估算值
    // —— 卡头不能再提示「展开刷新后显示」（刷新也不会有值）。数据层标 `quota_unavailable`，
    // 展示层据此闭嘴；其余渠道未采集仍如实提示（展示与能力分离）。
    // ⚠️ 2026-12-24 修订：codearts 的 remaining 是上游真实值（package_credit_remain），
    // 已放行展示 ⇒ 不再标（只有到期是估算不采信）。codearts 未采集时仍如实提示。
    return {
      cards: cards.map((card) =>
        DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS.has(card.provider)
          ? { ...card, quota_unavailable: true }
          : card,
      ),
    };
  };

  const panel: Panel = {
    // ── 总览 ───────────────────────────────────────────────────────────────
    ...chd.methods,
    ...snn.methods,
    ...md.methods,
    ...od.methods,
    // 插件登录(magpie auth.methods):转发宿主窄槽,未注入时如实报能力不可用。
    ...pauth.methods,

    // ── 脱敏观测（只读；数据来自进程内的 ring buffer，不落盘、不含原值）──
    getRedactStats: async (limit?: number): Promise<RedactStatsView> => {
      const { defaultRedactStats } = await import("@as-one/core/src/redact/api-keys.js");
      const requests = defaultRedactStats.recent(limit);
      return { requests, count: requests.length };
    },

    // ── 签到总览 / 一键全部签到(总览页「每日签到」卡)────────────────────
    checkinOverview: () => checkinOverviewImpl(),
    channelOverview: () => channelOverviewImpl(),
    /**
     * 调度排序诊断（只读）：某个逻辑模型**真实**的成员排序 + 账号行序。
     *
     * 为什么要有它：「路由不对」这类问题从请求日志只能看到「最后选了谁」，
     * 看不到「为什么它排第一」。而 `chQuotaCache` 是模块级缓存，独立脚本
     * 新起进程读到的是空表 —— 必须在**运行中的进程**里看才准。
     */
    getSchedulerPlan: async (logicalName: string) => {
      // ⚠️ 先等额度就绪门（2026-11-18）：诊断入口如果读到「空配额表」，due-first
      // 的排序键全并列，界面会显示成配置序 —— 看起来像「调度坏了」，实际只是
      // 「这一轮还没人触发过刷新」。这里 await 一下，看到的就是与请求路径同一份数据。
      await ctx.awaitQuota?.();
      const now = Math.floor(Date.now() / 1000);
      const plan = ctx.scheduler.planMembers(logicalName, { now, force: true });
      const chain = ctx.scheduler.chain(logicalName);
      return {
        logical_model: logicalName,
        at: now,
        members: plan.map((m) => ({
          provider: m.provider,
          model: m.model,
          expires_at: m.expiresAt,
          expires_at_local: m.expiresAt ? new Date(m.expiresAt * 1000).toLocaleString("zh-CN") : null,
          reason: m.reason,
          priority: m.priority,
          free: m.free,
        })),
        // 账号层：chain 的行序就是实际选账号的顺序
        accounts: chain.map((item, i) => ({
          position: i + 1,
          provider: item.endpoint.provider,
          model: item.endpoint.model,
          username: item.endpoint.username,
          endpoint_id: item.endpoint.endpointId,
        })),
        // 调度器读到的额度键（判断「是不是没数据」最直接）
        quota_keys: Object.keys(ctx.scheduler["repo"]?.quotas?.() ?? {}).sort(),
      };
    },
    checkinAll: async (confirm: boolean): Promise<CheckinAllResult> => {
      const confirmOn = confirm === true;
      const parts: string[] = [];
      let anyOk = false;
      /** 失败**明细**:渠道 + 原因。用户 2026-11 定案「失败一定要输出完整信息」。 */
      const failedDetails: string[] = [];

      // 原生五渠道 + 插件渠道（2026-12-23 用户报「workbuddy-ai 签到未接通」）。
      // ⚠️ 插件渠道的能力判定**必须复用** `inCheckinScope`（其 `pluginBound`
      // 分支已覆盖插件绑定），与 `checkinOverviewImpl` 的 `pluginCheckinRowOf`
      // 保持同一口径；不要在这里另写一套能力判定。真正领取仍走
      // `checkinClaim` 的插件分支（`pluginCheckinClaimOf`），没有 signin 钩子的
      // 返回 `unsupported` 被下方跳过。
      // ⚠️ 用 `pluginChannelIds()` 并上 native（而不是只遍历 CHECKIN_PROVIDERS）：
      // 原生渠道若已绑插件，也由 `inCheckinScope` 的 `pluginBound` 分支接管
      // （2026-12-14 修的插件化原生渠道签到回归不能丢）。
      for (const pid of [...new Set([...CHECKIN_PROVIDERS, ...pluginChannelIds()])]) {
        const pdef = ctx.registry.getProvider(pid);
        const protocol = pdef?.protocol?.toLowerCase() ?? "";
        // ⚠️ 插件渠道必须**先于** `checkinSupported(protocol)` 判定(2026-12-15 修)。
        //
        // 六渠道插件化后 protocol 恒为 `"plugin"`，而 `checkinSupported` 判的是
        // provider **名**是否在 CHECKIN_PROVIDERS 里 —— 对插件渠道永远 false ⇒
        // 这里整轮 continue ⇒ 概览里明明显示「待签」，「全部签到」却报
        // 「没有可签到的渠道(未配置或没有账号)」，当天奖励一个都领不到。
        //
        // 与概览卡的 `pluginCheckinRowOf`（本文件上方）同一口径：**先看是不是
        // 插件渠道**（绑定了插件且插件有 auth.checkin 钩子）→ 是就交给
        // `checkinClaim` 的插件分支（channels-methods.ts 的 pluginCheckinClaimOf）；
        // 不是插件渠道才走原生 `checkinSupported(protocol)` 那道门，行为逐字不变。
        const inScope = inCheckinScope(
          {
            providerExists: pdef !== undefined,
            protocol,
            pluginBound: ctx.pluginChannelOf?.(pid) !== undefined,
          },
          checkinSupported,
        );
        if (!inScope) continue;
        // ⚠️ **没有凭据的渠道直接跳过**(2026-11-09 用户报「提示太长太乱」):
        // WorkBuddy 因 11140 熔断被物理删光凭据后,每次「全部签到」都会往
        // 摘要里塞一句「该渠道没有凭据,无法签到」—— 那不是签到结果,是噪音。
        // 与概览卡「accounts === 0 直接隐藏行」同一口径。
        const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
        if (accounts.length === 0) continue;
        try {
          const r = await chd.methods.checkinClaim(pid, confirmOn);
          // ⚠️ 插件没有签到钩子 = **能力缺失，不是失败**（plugin-auth.ts 契约）。
          // 跳过（不摆失败行），与概览卡「整行隐藏」同一口径。
          if (r.unsupported === true) continue;
          if (r.ok) {
            anyOk = true;
          } else {
            // 失败必须**带完整原因**（用户 2026-11：成功不用写信息，失败一定要输出完整信息）。
            failedDetails.push(`${checkinLabelOf(pid)}：${r.message ?? "签到失败（上游未给原因）"}`);
          }
          parts.push(`${checkinLabelOf(pid)}:${r.message ?? (r.ok ? "签到完成" : "签到失败")}`);
        } catch (e) {
          failedDetails.push(`${checkinLabelOf(pid)}：${errTextOf(e)}`);
          parts.push(`${checkinLabelOf(pid)}:${errTextOf(e)}`);
        }
      }

      // ⚠️ 真签到动作后必须打掉日缓存(2026-11-07 缓存引入):否则下面重读
      // 拿到的还是「签之前」的缓存,「签完还显示未签」就回来了。
      // confirm=false 的 dry-run 没改任何状态,但重读一次也无妨(它会把新结果
      // 写回缓存,周期内后续读取继续命中)。
      invalidateCheckinCache();
      const channels = (await checkinOverviewImpl()).channels;
      // ⚠️ 摘要**短**:以前把每个渠道的完整 message 用 ` · ` 串起来,一行能到
      // 两三百字(截图里就是一整段),既难读又把真正的失败点淹没。
      // 现在只给「成功几个 / 失败哪几个」,细节看下方每行 chip。
      // 摘要口径（2026-11 用户定案）：
      // - **成功不写信息** —— 每个渠道行上已经有「已签」绿字，再复述一遍是噪音；
      // - **失败必须输出完整信息** —— 要给到渠道名 + 原因（不能只丢一个渠道名，
      //   那样用户还得自己去逐个点开找原因）。
      let message: string;
      if (failedDetails.length > 0) {
        message = failedDetails.join("；");
      } else if (parts.length === 0) {
        message = "没有可签到的渠道(未配置或没有账号)";
      } else {
        // 全部成功：不写冗余信息。
        message = "";
      }
      return {
        ok: anyOk,
        message,
        channels,
      };
    },

    
    
    
    // ── 用量 ───────────────────────────────────────────────────────────────
    
    // ── 逻辑模型 ───────────────────────────────────────────────────────────
    // ⚠️ 逻辑模型唯一真源 = db.logical_model(用户指示:删除后必须从页面消失、
    // 调度必须跟着 db 走;没有任何 JSON 播种源)。
    
    
    
    // ── 模型总览(部署) ──────────────────────────────────────────────────────
    
    
    // ── 供应商(其他供应商) ──────────────────────────────────────────────────
    
    
    // ── 设置 ────────────────────────────────────────────────────────────────
    
    
    // ── 请求日志 ────────────────────────────────────────────────────────────
    
    
    
    // ── 旧兼容方法 ──────────────────────────────────────────────────────────
    
    
    
    
    
  };
  return { panel, snRepairKey: snn.snRepairKey };
}

export function dispatchPanel(panel: Panel, method: string, args: unknown[]): Promise<unknown> {
  const a = args ?? [];
  switch (method) {
    // 总览
    case "getStatus": return panel.getStatus();
    case "getRuntime": return panel.getRuntime();
    // 网关运维:重启入口只在托盘菜单,面板不暴露(用户定案 m03639)
    // case "restartGateway": return panel.restartGateway();
    // 用量
    case "getUsageHistory":
      return panel.getUsageHistory(
        String(a[0] ?? "all") as UsageRange,
        String(a[1] ?? "day") as UsageGranularity,
        String(a[2] ?? "model") as UsageGroup,
        String(a[3] ?? "all") as UsageSource,
      );
    // 逻辑模型
    case "getLogicalModels": return panel.getLogicalModels();
    case "writeLogicalModel":
      return panel.writeLogicalModel((a[0] ?? {}) as LogicalModelsWriteInput);
    case "removeLogicalModel": return panel.removeLogicalModel(String(a[0] ?? ""));
    // 模型总览(部署)
    case "getDeployments": return panel.getDeployments();
    case "setDeploymentExposure":
      return panel.setDeploymentExposure(
        String(a[0] ?? ""),
        (String(a[1] ?? "all") as "direct" | "group" | "all"),
        Boolean(a[2]),
        a[3] == null ? undefined : Number(a[3]),
      );
    case "setDeploymentReasoning":
      return panel.setDeploymentReasoning(
        String(a[0] ?? ""),
        Array.isArray(a[1]) ? (a[1] as unknown[]).map((v) => String(v ?? "")) : null,
        a[2] === undefined || a[2] === null ? null : Boolean(a[2]),
      );
    case "fetchDeploymentReasoning":
      return panel.fetchDeploymentReasoning(String(a[0] ?? ""));
    // 供应商(其他供应商)
    case "getModelProviders": return panel.getModelProviders();
    case "upsertModelProvider":
      return panel.upsertModelProvider(
        String(a[0] ?? ""),
        a[1] === undefined || a[1] === null ? null : String(a[1]),
        String(a[2] ?? "openai"),
        a[3] === undefined || a[3] === null ? undefined : String(a[3]),
        Array.isArray(a[4]) ? (a[4] as unknown[]).map((v) => String(v ?? "")) : undefined,
      );
    case "removeModelProvider": return panel.removeModelProvider(String(a[0] ?? ""));
    case "fetchModels":
      return panel.fetchModels(
        String(a[0] ?? ""),
        a[1] === undefined ? undefined : Boolean(a[1]),
        (a[2] as { baseUrl?: string | null; protocol?: string | null } | null | undefined) ?? null,
      );
    case "setModelExposure":
      return panel.setModelExposure(String(a[0] ?? ""), String(a[1] ?? ""), Boolean(a[2]));
    case "checkModels":
      return panel.checkModels(a[0] === undefined ? undefined : String(a[0]));
    case "getMetrics":
      return panel.getMetrics(a[0] === undefined ? undefined : Number(a[0]));
    case "checkModel":
      return panel.checkModel(String(a[0] ?? ""), String(a[1] ?? ""));
    case "getSensenovaAccounts":
      return panel.getSensenovaAccounts();
    case "getQuota":
      return panel.getQuota();
    // 渠道页(Trae / WorkBuddy)
    case "getProviderPage":
      return panel.getProviderPage(String(a[0] ?? ""), a[1] === undefined ? undefined : Boolean(a[1]));
    case "getChannelAccounts": return panel.getChannelAccounts(String(a[0] ?? ""));
    case "checkinStatus":
      // 第二参可选:给了就查那一个账号(逐账号概览用),没给走代表账号。
      return panel.checkinStatus(
        String(a[0] ?? ""),
        a[1] === undefined || a[1] === null ? undefined : Number(a[1]),
      );
    case "checkinClaim":
      return panel.checkinClaim(
        String(a[0] ?? ""),
        Boolean(a[1]),
        a[2] === undefined ? undefined : Number(a[2]),
      );
    case "checkinOverview": return panel.checkinOverview();
    case "checkinAll": return panel.checkinAll(Boolean(a[0]));
    case "channelOverview": return panel.channelOverview();
    case "getSchedulerPlan": return panel.getSchedulerPlan(String(a[0] ?? ""));
    case "refreshStatus": return panel.refreshStatus(String(a[0] ?? ""));
    case "refreshRun":
      return panel.refreshRun(
        String(a[0] ?? ""),
        Boolean(a[1]),
        a[2] === undefined ? undefined : Number(a[2]),
      );
    case "syncChannel":
      return panel.syncChannel(String(a[0] ?? ""), a[1] === undefined ? undefined : Boolean(a[1]));
    // ⚠️ 拆分后的额度通道(2026-11-07):打开页面/点刷新只刷额度,不再隐式拉目录或签到。
    case "syncChannelQuota":
      return panel.syncChannelQuota(String(a[0] ?? ""), a[1] === undefined ? undefined : Boolean(a[1]));
    // ⚠️ 拆开后的模型目录:展开渠道卡片才拉,不刷额度、不签到。
    case "syncChannelCatalog":
      return panel.syncChannelCatalog(String(a[0] ?? ""), a[1] === undefined ? undefined : Boolean(a[1]));
    // ⚠️ 打开渠道页的批量额度刷新(对所有有额度能力的渠道各自跑额度段)。
    case "syncAllQuota":
      return panel.syncAllQuota(a[0] === undefined ? undefined : Boolean(a[0]));
    case "setChannelModels":
      return panel.setChannelModels(
        String(a[0] ?? ""),
        (Array.isArray(a[1]) ? a[1] : []) as ChannelModelSpec[],
      );
    // 单行实时保存(用户 2026-10-31 定案:四页删掉保存按钮,改成就地落库)
    case "setChannelModel":
      return panel.setChannelModel(String(a[0] ?? ""), (a[1] ?? {}) as ChannelModelPatch);
    // 客户端路径
    case "getClientPaths": return panel.getClientPaths();
    case "saveClientPath": return panel.saveClientPath(String(a[0] ?? ""), String(a[1] ?? ""));
    case "detectClientPath": return panel.detectClientPath(String(a[0] ?? ""));
    case "discoverChannelAccounts": return panel.discoverChannelAccounts(String(a[0] ?? ""));
    case "adoptChannelAccount":
      return panel.adoptChannelAccount(
        String(a[0] ?? ""),
        String(a[1] ?? ""),
        String(a[2] ?? ""),
        a[3] === undefined ? undefined : String(a[3]),
        // 第五参 = 发现阶段的身份字段(2026-11-09):不传就退回「只有 3 个键」的
        // 残缺凭据,签到时上游会持续回 9074。
        a[4] !== null && typeof a[4] === "object" && !Array.isArray(a[4])
          ? (a[4] as Record<string, unknown>)
          : undefined,
      );
    // 设置
    case "getSettings": return panel.getSettings();
    case "saveSettings":
      return panel.saveSettings((a[0] ?? {}) as Record<string, unknown>);
    // Bot 配置(独立 bot_setting 表)
    case "getBotSettings": return panel.getBotSettings();
    case "saveBotSettings":
      return panel.saveBotSettings((a[0] ?? {}) as Record<string, unknown>);
    // Bot 绑定表(bot-bindings.json 唯一真源,面板只做编辑)
    case "getBotBindings": return panel.getBotBindings();
    case "saveBotBindings":
      return panel.saveBotBindings((Array.isArray(a[0]) ? a[0] : []) as unknown[]);
    case "searchBotSessions":
      return panel.searchBotSessions(String(a[0] ?? ""), a[1] === undefined ? undefined : Number(a[1]));
    // SL 好友/群列表(会话绑定与通知目标共用;连接不可用时 connected=false+error)
    case "listBotTargets": return panel.listBotTargets();
    // 刷新昵称（用户 2026-12-02 23:24 定案：强制回查 bot_identity，忽略 TTL）
    case "refreshBotIdentities": return panel.refreshBotIdentities();
    // 一键创建会话（创建+只保存当前 route）/ 文件库（用户 2026-11-30 定案）
    case "createAndBindBotSession":
      return panel.createAndBindBotSession((a[0] ?? {}) as {
        title?: string;
        location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
        binding: unknown;
        route?: string;
      });
    case "bindBotSession":
      return panel.bindBotSession((a[0] ?? {}) as {
        sessionId: string;
        binding: unknown;
        route?: string;
      });
    case "listBotWorkspaces": return panel.listBotWorkspaces();
    case "listBotFiles":
      return panel.listBotFiles((a[0] ?? "persona") as "persona" | "audio" | "prompt");
    // 自动签到名单展示（batch5 §C2：只读，不触发上游请求）
    case "getBotSigninAccounts": return panel.getBotSigninAccounts();
    // 候选账号全量列表（用户 m17060 / task-37）：只读，供带搜索框的选择器使用
    case "getBotSigninCandidateAccounts": return panel.getBotSigninCandidateAccounts();
    // 自动签到名单保存（用户 2026-12-02 定案：写数据文件，sign-all.mjs 直接读）
    case "saveSigninLtuids":
      return panel.saveSigninLtuids((a[0] ?? []) as string[]);
    // 删除签到账号（用户 m17546 定案 / task-57）：写 Yunzai 库，不可逆
    case "deleteSigninAccount":
      return panel.deleteSigninAccount(String(a[0] ?? ""));
    case "importBotFile":
      return panel.importBotFile(
        (a[0] ?? "persona") as "persona" | "audio" | "prompt",
        String(a[1] ?? ""),
        String(a[2] ?? ""),
      );
    case "renameBotFile":
      return panel.renameBotFile(
        (a[0] ?? "persona") as "persona" | "audio" | "prompt",
        String(a[1] ?? ""),
        String(a[2] ?? ""),
      );
    case "deleteBotFile":
      return panel.deleteBotFile((a[0] ?? "persona") as "persona" | "audio" | "prompt", String(a[1] ?? ""));
    case "readBotFileText":
      return panel.readBotFileText(
        String(a[0] ?? ""),
        (a[1] === "persona" || a[1] === "prompt" ? a[1] : undefined) as "persona" | "prompt" | undefined,
      );
    // 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
    // dsh-app:// 协议下根相对路径不转发 webServer 路由，改走 API 取字节。
    case "readChimeAsset":
      return panel.readChimeAsset((a[0] ?? {}) as { kind: "builtin" | "external"; value: string });
    case "commandPanelState": return panel.commandPanelState();
    case "syncCommandPanel": return panel.syncCommandPanel();
    // 请求日志
    case "getRequestLog": return panel.getRequestLog();
    case "setRequestLog": return panel.setRequestLog((a[0] ?? {}) as { enabled?: boolean; content_mode?: "metadata" | "errors" | "off" | "structure" | "full" | "edges"; retention_days?: number; max_total_mb?: number });
    case "getRedactStats":
      return panel.getRedactStats(a[0] === undefined ? undefined : Number(a[0]));
    // SenseNova
    case "getSensenovaStatus": return panel.getSensenovaStatus();
    case "getSensenovaModels": return panel.getSensenovaModels();
    case "setSensenovaExposure":
      return panel.setSensenovaExposure(String(a[0] ?? ""), String(a[1] ?? ""), Boolean(a[2]));
    case "sensenovaRefresh":
      return panel.sensenovaRefresh(
        a[0] === undefined ? undefined : Boolean(a[0]),
        a[1] !== null && typeof a[1] === "object" ? (a[1] as { catalog?: boolean; quota?: boolean }) : undefined,
      );
    case "sensenovaLogin":
      return panel.sensenovaLogin(
        String(a[0] ?? ""),
        a[1] === null ? null : String(a[1] ?? ""),
        String(a[2] ?? ""),
        a[3] === undefined ? true : Boolean(a[3]),
      );
    case "sensenovaSavePassword":
      return panel.sensenovaSavePassword(String(a[0] ?? ""), String(a[1] ?? ""), String(a[2] ?? ""));
    case "sensenovaRefetchKey":
      return panel.sensenovaRefetchKey(String(a[0] ?? ""));
    case "sensenovaAddAccount":
      return panel.sensenovaAddAccount(
        String(a[0] ?? ""),
        a[1] === undefined ? undefined : String(a[1]),
        a[2] === undefined ? undefined : String(a[2]),
      );
    case "sensenovaRemoveAccount":
      return panel.sensenovaRemoveAccount(String(a[0] ?? ""));
    // 数据目录
    case "getDataDir": return panel.getDataDir();
    // 旧兼容(保留,防止旧调用点炸)
    case "listProviders": return panel.listProviders();
    case "setAccountEnabled":
      return panel.setAccountEnabled(String(a[0] ?? ""), Number(a[1]), Boolean(a[2]));
    case "getRecentRequests":
      return panel.getRecentRequests(a[0] === undefined ? undefined : Number(a[0]));
    // (case "ttftOffState" / "setTtftOffManual" 已随 fast-due-first 策略于
    //  2026-12-12 移除;旧调用点会落到 default 的「未知面板方法」。)
    case "getSessionCurrentRoute":
      return panel.getSessionCurrentRoute(String(a[0] ?? ""), a[1] === undefined ? undefined : String(a[1]));
    case "getRequestLogStatus": return panel.getRequestLogStatus();
    case "getUsageSummary": return panel.getUsageSummary();
    // 插件登录（magpie auth.methods，Phase 1）：code 参数对 oauth+auto 的会话
    // 没意义，面板可不传 —— 宿主按会话状态如实处理。
    case "pluginMethods": return panel.pluginMethods(String(a[0] ?? ""));
    case "pluginLogin":
      return panel.pluginLogin(
        String(a[0] ?? ""),
        Number(a[1] ?? 0),
        (a[2] !== null && typeof a[2] === "object" && !Array.isArray(a[2])
          ? (a[2] as Record<string, unknown>)
          : {}) as Record<string, unknown>,
      );
    case "pluginLoginCallback":
      return panel.pluginLoginCallback(String(a[0] ?? ""), a[1] === undefined || a[1] === null ? undefined : String(a[1]));
    case "pluginLoginCancel": return panel.pluginLoginCancel(String(a[0] ?? ""));
    case "pluginLoginStatus": return panel.pluginLoginStatus(String(a[0] ?? ""));
    // 可选账号参数（task-24）：第二参是账号（secret 或 username），空串按未传处理。
    case "pluginModels": {
      const acct = a[1] === undefined || a[1] === null ? "" : String(a[1]);
      return panel.pluginModels(String(a[0] ?? ""), acct === "" ? undefined : acct);
    }
    case "pluginUsage": {
      const acct = a[1] === undefined || a[1] === null ? "" : String(a[1]);
      return panel.pluginUsage(String(a[0] ?? ""), acct === "" ? undefined : acct);
    }
    case "pluginAction": {
      const acct = a[2] === undefined || a[2] === null ? "" : String(a[2]);
      return panel.pluginAction(String(a[0] ?? ""), String(a[1] ?? ""), acct === "" ? undefined : acct);
    }
    case "pluginAccounts": return panel.pluginAccounts(String(a[0] ?? ""));
    // 签到（task-24 顺带）：第三参是可选账号（secret/username），空串按未传。
    case "pluginCheckin": {
      const acct = a[2] === undefined || a[2] === null ? "" : String(a[2]);
      const claim = a[1] === true || a[1] === "true";
      return panel.pluginCheckin(String(a[0] ?? ""), claim, acct === "" ? undefined : acct);
    }
    case "pluginReload": return panel.pluginReload();
    default:
      return Promise.resolve({ ok: false, message: "未知面板方法" });
  }
}
