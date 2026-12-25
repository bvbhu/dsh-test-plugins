/**
 * 总览 / 追踪 / 设置面板域 —— 从 assembly.ts 的 createPanel 闭包拆出(重构第七刀)。
 *
 * 职责:
 *   - 网关与运行期:`getStatus` / `restartGateway` / `getRuntime`(在途租约、按模型聚合)
 *   - 用量与指标:`getUsageHistory`(range × granularity × group 三维聚合)/
 *     `getMetrics` / `getUsageSummary` / `getRecentRequests`
 *   - 设置:`getSettings`(缺键即播种并回显) / `saveSettings`(校验规则/冷却)
 *   - 请求日志:`getRequestLog` / `getRequestLogStatus` / `setRequestLog`
 *   - 杂项:`getDataDir` / `listProviders` / `setAccountEnabled`
 *
 * 边界:
 *   - 这 15 个方法与 10 个闭包完全自洽(AST 验算:域外依赖为空、域外引用者仅
 *     三处 `realModelMap`),所以整块搬出,createPanel 只留装配。
 *   - `realModelMap` / `modelViewOf` / `stripMemberFromLogicalModels` /
 *     `lastStatsDay` 仍留在 createPanel —— 渠道域/模型域/sensenova 域经 deps 取它们。
 *   - `this.getUsageHistory` / `this.getRequestLog` 这种域内自调改成了
 *     `methods.xxx`,因为域对象不再有 `this === panel` 的语义。
 */

import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import { buildSigninAccounts, parseSigninLtuids } from "./bot-signin-accounts.js";
import { deleteSigninAccount, listSigninCandidates } from "./signin-candidates.js";
import { readChimeAsset } from "./chime-asset.js";
import { sessionTitlesOf } from "./session-title.js";
import { mdFontStatus, normalizeFontSettingValue } from "./md-font.js";

import {
  cooldownDefaultsJson,
  endpointIdOf,
  monotonic,
  rulesDefaultsJson,
  wallNow,
  windowProfilesDefaultsJson,
} from "@as-one/core/src/scheduler/engine.js";
// 消息正则的防护(长度上限 / 嵌套量词 ReDoS / 编译失败)复用引擎**同一个**判定函数。
// 面板这里若另写一套就会漂移:面板放行、引擎丢弃 = 静默死规则(任务卡 §3.3-3)。
import { compileMessageRegex } from "@as-one/core/src/scheduler/retry-policy.js";
// action.cooldown 时间点形态的判定复用引擎(2026-12-15 (A)),与引擎同一口径。
import { parseCooldownOverride } from "@as-one/core/src/scheduler/cooldown-target.js";
import { getAllConnectors } from "@as-one/core/src/connectors/index.js";
import { CONTENT_MODES, dayKey, parseContentMode, parseMaxTotalMb, parseRetentionDays, pruneRequestLogsNow } from "@as-one/core/src/request-log/index.js";
import { beijingDayKey } from "@as-one/core/src/scheduler/daily-quota.js";
import { computeTps } from "@as-one/core/src/request-log/tps.js";
import { providerDisplayName } from "@as-one/core/src/config/provider-labels.js";
// 供应商归并表在 core/(写入侧 src/usage-external.ts 与本读取侧共用同一张表,
// 分层要求表放 core/):历史外部行的 provider 在页面并入前再归并一次。
import {
	EXTERNAL_PROVIDER_RENAMES,
	mergeRenames,
	parseRenameTable,
	renameProviderWith,
} from "@as-one/core/src/usage/rename.js";
// bot_identity 昵称投影（用户 2026-12-02 23:24 定案）：界面所有 openid 位置显示
// 昵称；纯函数读本地缓存，零网络。
import { targetLabelOf, type IdentityKind, type IdentityRowLike } from "@as-one/core/src/bot-identity.js";
import { BOT_SETTING_FIELDS, KIND_BY_PROTOCOL, KNOWN_PROTOCOLS, REQUEST_LOG_CONTENT_MODES, SETTING_FIELDS } from "./constants.js";
import type { SettingFieldSpec } from "./constants.js";
import {
  SENSENOVA_LOGIN_ENABLED_SETTING,
  applySensenovaLoginSetting,
  syncSensenovaLoginFrozen,
} from "./sensenova-login.js";
import {
  clampDay,
  countJsonlLines,
  dayAdd,
  monthAxis,
  parseDbMembers,
  pct,
  rangeDays,
  round1,
  splitRef,
  todayLocal,
} from "./utils.js";
import type { ModelView } from "./modelview.js";
import type {
  AccountInfo,
  ApiResult,
  BotBindingsRead,
  BotIdentityRefreshResult,
  BotSessionCreateArgs,
  BotSessionCreateResult,
  BotSettingsRead,
  BotSigninAccountsRead,
  BotSigninCandidateAccountsRead,
  BotSigninCandidateAccountView,
  BotTargetList,
  BotWorkspaceEntry,
  ChimeAssetRead,
  CommandPanelRead,
  CommandPanelStateRead,
  DataDirInfo,
  GatewayStatus,
  InflightLogicalGroup,
  MetricsSnapshot,
  ProviderState,
  RecentRequest,
  RequestLogStatus,
  RequestLogContentMode,
  RuntimeSnapshot,
  SessionCurrentRoute,
  SettingSpec,
  SettingsRead,
  UsageBucket,
  UsageGranularity,
  UsageGroup,
  UsageHistory,
  UsageProvider,
  UsageRange,
  UsageSeries,
  UsageSeriesModel,
  UsageSource,
  UsageTotals,
} from "./types.js";
import type { PanelContext } from "./context.js";
import { settleImageEngineStatus, warmImageEngineStatus } from "./image-engine.js";

/**
 * yunzai 目录兜底值（与 src/bot-mhy-row.ts 的 DEFAULT_YUNZAI_DIR 同步）。
 * 只用于「bot_setting 里 bot.mhy.yunzai.dir 为空时」找插件结果文件；真实目录以
 * 设置为准（G 项修复后是 `~/.as-one/runtimes/yunzai/app`）。
 */
const DEFAULT_YUNZAI_DIR_FOR_PANEL = "D:\\projects\\bot\\yunzai-qqbot\\app";

/**
 * 读签到名单数据文件（用户 2026-12-02 定案：文件式白名单，插件更新不覆盖）。
 * 返回 null 表示文件缺失/损坏（调用方回退 bot_setting 迁移源）。
 */
function readSigninLtuidsFromFile(yunzaiDir: string): string[] | null {
  const file = join(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8")) as unknown;
    const arr = Array.isArray(parsed) ? parsed : parsed && Array.isArray((parsed as { ltuids?: unknown[] }).ltuids) ? (parsed as { ltuids: unknown[] }).ltuids : [];
    const ltuids = arr.map((v) => String(v).trim()).filter(Boolean);
    return ltuids.length > 0 ? ltuids : null;
  } catch {
    return null;
  }
}

/** createPanel 传给总览域的两个闭包(其它域也要它们,所以留在 createPanel)。 */
export interface OverviewDomainDeps {
  /** 注册表投影(provider → Map<"provider/model", ModelView>),两处用到。 */
  realModelMap: (pid?: string) => Map<string, ModelView>;
  /**
   * 某 provider 的账户 + **密钥在场**(同步版,渠道域产物)。
   *
   * 只给 `getStatus` 的冷却分母用(2026-12-12):头部统计必须与模型总览页
   * 同源,而模型页的分母是「有密钥的凭据」。旧实现用 `registry.listAccounts`
   * (全部凭据行)当分母,被没密钥的座位撑大后导致两边口径不一致。
   *
   * 缺省(老宿主/部分单测没注入)时退化为 `ctx.registry.listAccounts`,
   * 即回到修改前的行为 —— 不能让缺注入把「冷却」永久算成 0。
   */
  accountsWithKeySync?: (pid: string) => Array<{ username: string; hasKey: boolean }>;
}

/** 领域产物:15 个总览/设置面板方法。 */
export interface OverviewDomain {
  methods: {
    getStatus(): Promise<GatewayStatus>;
    restartGateway(): Promise<ApiResult>;
    getRuntime(): Promise<RuntimeSnapshot>;
    getUsageHistory(
      range: UsageRange,
      granularity: UsageGranularity,
      group: UsageGroup,
      source?: UsageSource,
    ): Promise<UsageHistory>;
    getMetrics(days?: number): Promise<MetricsSnapshot>;
    getRecentRequests(limit?: number): Promise<RecentRequest[]>;
    /**
     * 某 DSH 会话**当前请求**的真实模型(输入框内徽标用)。
     *
     * @param sessionId DSH 会话 id(与网关记账用的 `session_id` 同字段)。
     * @param model 会话当前选中的模型名 —— 空闲态靠它把亲和 pin 的 `endpointId`
     *   翻回「哪台真实模型」。
     * @returns 在途请求的真实模型 / 亲和钉住的下一跳;查不到 `null`(界面不画)。
     */
    getSessionCurrentRoute(
      sessionId: string,
      model?: string,
    ): Promise<SessionCurrentRoute | null>;
    getUsageSummary(): Promise<UsageHistory>;
    getRequestLogStatus(): Promise<RequestLogStatus>;
    listProviders(): Promise<ProviderState[]>;
    setAccountEnabled(providerId: string, index: number, enabled: boolean): Promise<void>;
    getSettings(): Promise<SettingsRead>;
    saveSettings(payload: Record<string, unknown>): Promise<ApiResult>;
    getBotSettings(): Promise<BotSettingsRead>;
    saveBotSettings(payload: Record<string, unknown>): Promise<ApiResult>;
    getBotBindings(): Promise<BotBindingsRead>;
    saveBotBindings(bindings: unknown[]): Promise<ApiResult>;
    searchBotSessions(query: string, limit?: number): Promise<Array<{ id: string; title: string; workspace: string }>>;
    /**
     * 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查 bot_identity 已知 openid，
     * 忽略 TTL（no_friend 也重试一次）。宿主未注入时回退 {ok:false,0,0}，不抛错。
     */
    refreshBotIdentities(): Promise<BotIdentityRefreshResult>;
    /** SL 好友/群列表（用户 m08493 定案：面板选择通知目标/绑定路由用）。 */
    listBotTargets(): Promise<BotTargetList>;
    /** 一键创建并绑定当前 route（经宿主 sessionController.create + rename）。 */
    createAndBindBotSession(a: BotSessionCreateArgs & { binding: unknown; route?: string }): Promise<BotSessionCreateResult>;
    /** 创建成功但绑定失败后只重试当前 route 绑定（不创建会话）。 */
    bindBotSession(a: { sessionId: string; binding: unknown; route?: string }): Promise<BotSessionCreateResult>;
    /** 真实 DSH 工作区列表（workspaceRegistry.list() 投影 id/name/path）。 */
    listBotWorkspaces(): Promise<BotWorkspaceEntry[]>;
    /** 文件库列表（人设/音频/提示词）。 */
    listBotFiles(kind: "persona" | "audio" | "prompt"): Promise<Array<{ name: string; sizeBytes: number; mtimeMs: number }>>;
    /** 导入文件（base64；同名不覆盖）。 */
    importBotFile(kind: "persona" | "audio" | "prompt", name: string, contentBase64: string): Promise<ApiResult>;
    /** 重命名库内文件并同步绑定引用。 */
    renameBotFile(kind: "persona" | "audio" | "prompt", oldName: string, newName: string): Promise<ApiResult>;
    /** 删除库内文件（绑定引用保护）。 */
    deleteBotFile(kind: "persona" | "audio" | "prompt", name: string): Promise<ApiResult>;
    /** 读取人设文本（编辑器回填；kind 传了就在该种类内查找，避免同名歧义）。 */
    readBotFileText(name: string, kind?: "persona" | "audio" | "prompt"): Promise<{ name: string; text: string } | null>;
    /**
     * 自动签到名单（用户 2026-12-01 定案 batch5 §C2）：ltuids 真源 + 最近一次结果里的
     * 昵称/游戏 UID（只读展示，不触发上游请求）。
     */
    getBotSigninAccounts(): Promise<BotSigninAccountsRead>;
    /**
     * 列举全部米游社候选账号供签到选择（用户 m17060 / task-37）：只读 yunzai 库，
     * enabled 由签到名单文件/设置决定，昵称/游戏按最近一次签到结果补齐。
     */
    getBotSigninCandidateAccounts(): Promise<BotSigninCandidateAccountsRead>;
    /**
     * 保存自动签到名单（用户 2026-12-02 定案）：写数据文件
     * `<yunzaiDir>/plugins/xiaoyao-cvs-plugin/data/signin-ltuids.json`（JSON 数组，
     * 插件更新不覆盖、耐久），供 sign-all.mjs 直接读取；不再经 bot_setting/env。
     */
    saveSigninLtuids(ltuids: string[]): Promise<ApiResult>;
    /**
     * 删除签到账号（用户 m17546 定案 / task-57）：写 yunzai 库
     * （Users.ltuids 剔除 + MysUsers 删除）并移出 signin-ltuids.json，不可逆，
     * 前端二次确认后调用；库异常如实返回 ok:false。
     */
    deleteSigninAccount(ltuid: string): Promise<ApiResult>;
    /**
     * 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
     * builtin 纯文件名 / external expandHome+绝对路径；8 MiB 上限；失败消息区分原因。
     */
    readChimeAsset(arg: { kind: "builtin" | "external"; value: string }): Promise<ChimeAssetRead>;
    /**
     * QQ 自定义菜单 / 指令面板只读状态（用户 m21111 定案）：历史开关值 + 绑定条数，
     * 仅展示。通道未接入时返回 ok:false + 明确错误。
     */
    commandPanelState(): Promise<CommandPanelStateRead>;
    /**
     * **读取** QQ 当前菜单与各 scope 指令面板（用户 m21111 定案：只读，仅 GET）。
     * 方法名沿用 `syncCommandPanel`（改名牵动面板方法集合，属 Ask first）。
     */
    syncCommandPanel(): Promise<CommandPanelRead>;
    getRequestLog(): Promise<RequestLogStatus>;
    setRequestLog(patch: {
      enabled?: boolean;
      content_mode?: RequestLogContentMode;
      retention_days?: number;
      max_total_mb?: number;
    }): Promise<ApiResult>;
    getDataDir(): Promise<DataDirInfo>;
  };
}

export function createOverviewDomain(ctx: PanelContext, deps: OverviewDomainDeps): OverviewDomain {
  // 图片压缩引擎预热（用户 2026-12-01 定案）：面板域一创建就后台探一次，
  // 用户真打开设置页时通常已有读数；预热不 await、失败按不可用。
  warmImageEngineStatus();

  /**
   * bot_identity 昵称投影（用户 2026-12-02 23:24 定案）：从 bot_setting 的
   * 主人 openid 与通知目标 JSON 里取 openid，查本地 bot_identity 表出 label。
   * 零网络——渲染路径绝不回查官方接口；拿不到回落「好友 8069C8」短标识。
   */
  const identityOf = (kind: IdentityKind, openid: string) => {
    const row = ctx.db.botIdentity.get(kind, openid) as IdentityRowLike | undefined;
    return { nickname: row?.nickname ?? null, label: targetLabelOf(row) };
  };
  const enrichBotIdentities = (values: Record<string, string>) => {
    const ownerOpenid = values["bot.owner.openid"]?.trim();
    const identities: {
      owner?: { nickname: string | null; label: string };
      notifyTargets?: Array<{ openid: string; nickname: string | null; label: string }>;
    } = {};
    if (ownerOpenid) identities.owner = identityOf("private", ownerOpenid);
    const rawTargets = values["bot.notify.targets"];
    if (rawTargets) {
      let targets: Array<{ kind?: string; id?: string }> = [];
      try {
        const parsed: unknown = JSON.parse(rawTargets);
        if (Array.isArray(parsed)) targets = parsed as typeof targets;
      } catch {
        targets = [];
      }
      // 通知目标**只支持私聊**（用户 2026-12-04 定案，与后端 parseNotifyTargets 同口径）：
      // QQ 官方机器人未取得「群主动消息」权限，往群里主动推消息被平台拒
      // （40034105，2026-12-04 实测），配了也永远收不到 —— 展示侧直接丢弃群条目，
      // 不让面板出现「配得上、收不到」的静默失效。
      // ⚠️ 只影响「作为通知目标」：**群聊绑定 / 群会话 / /绑定 全部保留**（群里
      // 仍可绑定、仍能自动建会话、仍能 @ 机器人提问），与这里的取舍无关。
      const rows = targets
        .filter((t) => t.kind === "private" && typeof t.id === "string" && t.id !== "")
        .map((t) => {
          const openid = t.id as string;
          return { openid, ...identityOf("private", openid) };
        });
      if (rows.length > 0) identities.notifyTargets = rows;
    }
    return identities;
  };

  interface RowAgg {
    tokens: number;
    requests: number;
    fails: number;
    prompt: number;
    completion: number;
    cached: number;
    /** 端到端耗时累加(ms);只有网关行有(外部表没有耗时列,不进分母)。 */
    latencySum: number;
    /** 参与耗时平均的请求数:只累加网关行的 requests。 */
    latencyReq: number;
  }

  /**
   * `stats_daily` 与 `stats_external_daily` 归一后的同一行形状。
   *
   * 两张表的列名不同(requests vs calls、logical_model 有无),但**统计语义可以对齐**:
   * 一行就是一个 (day, provider, model) 的用量。归一之后聚合只写一遍,
   * 「所有」自然就是在同一个循环里相加,不再有两套 KPI/趋势/排名。
   */
  interface UsageStatRow {
    day: string;
    provider: string;
    model: string;
    logical_model: string | null;
    /** 该行代表多少次调用:网关侧取 requests,外部侧取 calls。 */
    count: number;
    fails: number;
    prompt: number;
    completion: number;
    cached: number;
    /** 是否来自 `stats_daily`(逻辑模型视图的跳过规则只对网关行生效)。 */
    gateway: boolean;
    /** 端到端耗时累加(ms);外部行恒 0(表里没有耗时列)。 */
    latency_sum_ms: number;
  }

  const gatewayReady = (): boolean => ctx.gatewayState.error === null && ctx.gatewayState.gateway !== null;

  const gatewayReason = (): string | null =>
    ctx.gatewayState.error ?? (ctx.gatewayState.gateway === null ? "网关未启动" : null);

  const isLogicalModelName = (name: string): boolean =>
    ctx.db.logicalModel.get(name) !== undefined;

  const providers = async (): Promise<ProviderState[]> => {
    const configured = ctx.registry.listProviders();
    const knownIds = Array.from(new Set([
      ...configured.map((p) => p.id),
      ...getAllConnectors().map((c) => c.vendorId),
      ...KNOWN_PROTOCOLS,
    ]));
    const out: ProviderState[] = [];
    for (const id of knownIds) {
      const pdef = ctx.registry.getProvider(id);
      // ⚠️ ghost 行修复(2026-12-19,与 panel.ts 的 accountsOfProvider 同源):
      // `registry.listAccounts` 读的是静态快照,凭据行被外部删除(脚本/手工)后
      // 没人触发 syncRegistry,总览页会继续列出已不存在的账号。这里以
      // `vault.list` 的当前真实凭据行过滤;vault 读失败时 live 保持 null、
      // 退化为原行为(宁可留旧行,也不把总览页搞空)。
      let live: Set<string> | null = null;
      try {
        live = new Set((await ctx.vault.list(id)).map((c) => c.username));
      } catch {
        live = null;
      }
      const accounts = ctx.registry.listAccounts(id).filter((a) =>
        live === null || live.has(splitRef(a.credentialRef)[1]),
      );
      const envPrefix = pdef?.envPrefix ?? `ONE_${id.toUpperCase()}`;
      const accountInfos: AccountInfo[] = await Promise.all(
        accounts.map(async (account, index) => {
          const [provider, username] = splitRef(account.credentialRef);
          const summary = await ctx.vault.describe(provider, username);
          return {
            index,
            env_var: `${envPrefix}_KEY${accounts.length > 1 ? `_${index + 1}` : ""}`,
            has_key: summary !== null,
            key_fp: summary?.key ?? null,
            label: account.credentialRef,
            source: "credential 表",
            enabled: ctx.accountOverlay.get(account.credentialRef) ?? account.enabled,
          };
        }),
      );
      const kind = KIND_BY_PROTOCOL[id] ?? (pdef ? KIND_BY_PROTOCOL[pdef.protocol] ?? "channel" : "channel");
      const isChannel = kind === "channel";
      out.push({
        provider: id,
        env_prefix: envPrefix,
        kind,
        base_url: pdef?.baseUrl ?? null,
        model_count: ctx.registry.listRealModels(id).length,
        exists: pdef !== undefined,
        readable: true,
        error: null,
        count: accounts.length,
        accounts: accountInfos,
        login: isChannel ? {
          logged_in: accountInfos.some((a) => a.has_key),
          reason: accountInfos.some((a) => a.has_key) ? null : "未配置密钥",
        } : null,
      });
    }
    return out;
  };

  const recentLimit = (): number => {
    const raw = ctx.db.setting.get("ui.recent_limit")?.v ?? "50";
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(500, Math.max(1, Math.trunc(n))) : 50;
  };

  const toRecentRequests = (limit: number): RecentRequest[] => {
    const rows = ctx.ledger.recentRows(limit).map((r): RecentRequest => {
      // 输出速率 tok/s(recentRows 无 tps 字段,按引擎同款算法现算)。
      // ⚠️ 必须走 core 的 `computeTps`:它会识别「非流式」与「伪流式」
      // 两种 tps 分母不成立的情况,退回端到端吞吐 —— 早先这里直接
      // `(latency - ttft)`,遇到首块≈末块的上游会算出 43 万 tok/s。
      const tps = computeTps({
        completionTokens: r.completionTokens,
        latencyMs: r.latencyMs,
        ttftMs: r.ttftMs,
      });
      return {
        seq: r.lease.seq,
        conv: String(r.lease.convNo),
        // ⚠️ lease 里本来就有 sessionId（`inflight-ledger.ts` 的 InflightLease），
        // 以前这里没往外带，于是面板只知道 `conv`（启动后自增的 #1/#2，重启归零），
        // 既没法按会话分组，也没法查会话标题（2026-12-11）。
        // 空串 = 客户端没给 session（直连/探针），对外统一按 null。
        session_id: r.lease.sessionId === "" ? null : r.lease.sessionId,
        real_model_id: r.lease.realModelId,
        logical_model: r.lease.logicalModel || null,
        endpoint_id: r.lease.endpointId,
        stream: r.lease.stream,
        ok: r.ok,
        status: r.status ?? null,
        error: r.error ?? null,
        latency_ms: r.latencyMs ?? null,
        ttft_ms: r.ttftMs ?? null,
        // 三段计时（任务卡 O）：缺失/非流式按 null，面板「首字」列读 first_byte_ms。
        first_byte_ms: r.firstByteMs ?? null,
        first_content_ms: r.firstContentMs ?? null,
        first_reasoning_ms: r.firstReasoningMs ?? null,
        // 派单延迟（任务卡 Q）：进网关→真正发出；非流式/老数据 null。
        dispatch_ms: r.dispatchMs ?? null,
        // 请求来源五字段(2026-12-10):老数据/非 bill 请求按 null 显示。
        origin: r.origin ?? null,
        purpose: r.purpose ?? null,
        agent: r.agent ?? null,
        conversation: r.conversation ?? null,
        purpose_source: r.purposeSource ?? null,
        prompt_tokens: r.promptTokens ?? null,
        completion_tokens: r.completionTokens ?? null,
        cached_tokens: r.cachedTokens ?? null,
        tps,
        finished_s_ago: Math.round((monotonic() - r.finishedAt) * 10) / 10,
        // 连续相同失败的折叠次数（2026-12-16「相同错误不连续记」）。
        // 后端的 folded 行已经把 lease/finishedAt 换成最后一次，所以 seq 与
        // finished_s_ago 天然是「最后一次」的语义。
        repeat_count: r.repeatCount ?? 1,
        // 会话标题(2026-12-11 用户定案「会话列尝试识别会话标题」):
        // 数据源是 DSH 投影缓存 `record.rows.title`(见 `session-title.ts`),
        // 拿不到就是 null —— 前端退化成 session_id 短名,绝不因此少一行。
        session_title: null,
      };
    });
    // 标题批量补:同一次 getRuntime 只读一遍盘(内部按 mtime 缓存,5s 轮询不会抖)。
    const titles = sessionTitlesOf(rows.map((r) => r.session_id));
    for (const row of rows) {
      if (row.session_id !== null) row.session_title = titles.get(row.session_id) ?? null;
    }
    return rows;
  };

  /**
   * 时间范围 → [from, to]。
   *
   * ⚠️ **N 天/月档要把 `from` 夹到库内首日**:选 365 而库里只有
   * 60 天数据时,直接 `to - 364` 会多画 ~305 根**空柱** —— 横轴被「没有数据的
   * 日子」撑开,趋势图看起来像用量断崖式下跌。这种画法必须避免。
   *
   * ⚠️ **`today` / `yesterday` 例外**(用户 2026-12-14 定案「用量统计页添加
   * 昨天和今天」):这两档是**日历日**语义,`to` 取**北京今天**而不是库里最后
   * 有数据的那天(否则「最近没请求」的今天会被画成上一次有数据那天,页面说谎)。
   * 同时**不 clamp 到库内首日**:昨天早于库首日就是没有 — 如实返回空态,
   * 不能把「昨天」拉宽成 `[库首日, 昨天]` 那种区间。
   */
  const usageWindow = (
    range: UsageRange,
    sortedDays: string[],
  ): { from: string | null; to: string | null } => {
    // 北京自然日：库里的 day 键是宿主本地日（writer.ts 的 dayKey），装机
    // 本机 TZ=Asia/Shanghai 时二者一致；按北京算才能跨时区一致地「翻页」。
    // wallNow() 本身就是 epoch 秒，与 beijingDayKey 的入参口径一致。
    const beijingToday = beijingDayKey(wallNow());
    if (range === "today") return { from: beijingToday, to: beijingToday };
    if (range === "yesterday") {
      const y = dayAdd(beijingToday, -1);
      return { from: y, to: y };
    }
    const to = sortedDays.length > 0 ? sortedDays[sortedDays.length - 1] : todayLocal();
    const first = sortedDays.length > 0 ? sortedDays[0] : null;
    switch (range) {
      case "7": return { from: clampDay(dayAdd(to, -6), first), to };
      case "30": return { from: clampDay(dayAdd(to, -29), first), to };
      case "90": return { from: clampDay(dayAdd(to, -89), first), to };
      case "365": return { from: clampDay(dayAdd(to, -364), first), to };
      default: { // "all":整个数据范围;无数据 → 全空
        if (sortedDays.length === 0) return { from: null, to: null };
        return { from: sortedDays[0], to: sortedDays[sortedDays.length - 1] };
      }
    }
  };

/**
 * `scheduler.cooldown_overrides` 的深校验 —— `{"<provider>": 冷却覆盖}`。
 *
 * 从 `scheduler.rules` 拆出来的独立键(2026-10-21):冷却熔断是失败恢复语义,
 * 与档位调度(priority)正交。写进 rules 里会让人以为改冷却就是改优先级。
 *
 * 值形态(2026-12-15,用户定案「固定时间段 + 固定时间点 + 北京时间」,
 * docs/cooldown-persistence-task.md §3.1)扩成三种,旧值(纯数字分钟)**继续可用**:
 *
 * | 写法          | 形态                        |
 * |---------------|-----------------------------|
 * | `15`          | 固定时长(正数分钟)          |
 * | `"08:00"`     | 北京时间点(裸写 = 北京)     |
 * | `"utc 05:30"` | UTC 时间点                  |
 * | `"beijing 08:00"` | 北京时间点(显式前缀)        |
 *
 * ⚠️ 判定必须与引擎 `core/scheduler/cooldown-target.ts` 的 `parseCooldownOverride`
 * 对齐(引擎对坏值丢弃 + warn):这里放行的值引擎才会认,否则就是「保存成功但不生效」。
 */
function validateCooldownOverrides(parsed: unknown): string | null {
  const KEY = "scheduler.cooldown_overrides";
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return `${KEY} 应为对象 {"<provider>": 分钟或时刻},收到 ${Array.isArray(parsed) ? "array" : typeof parsed}`;
  }
  for (const [pid, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (pid.trim() === "") return `${KEY} 有空 provider 名`;
    // 固定时长:正数分钟(与引擎同口径;旧值纯数字继续可用)。
    if (typeof value === "number") {
      if (!Number.isFinite(value) || value <= 0) {
        return `${KEY}.${pid} 必须是正数(分钟),收到 ${JSON.stringify(value)}`;
      }
      continue;
    }
    // 时间点形态:`"HH:MM"`(裸写 = 北京)/ `"utc HH:MM"` / `"beijing HH:MM"`。
    if (typeof value === "string") {
      const text = value.trim();
      if (text === "") {
        return `${KEY}.${pid} 时间点形态必须是非空字符串(如 "08:00" 或 "utc 05:30"),收到空字符串`;
      }
      let body = text;
      const prefixed = /^(beijing|utc)\s+(\S.*)$/i.exec(text);
      if (prefixed !== null) body = prefixed[2]!;
      // 否则若文本以空格分隔但前缀不合法,下面的 HH:MM 判定会自然拒绝(如 "xyz 08:00")。
      const m = /^(\d{1,2}):(\d{2})$/.exec(body.trim());
      if (m === null) {
        return `${KEY}.${pid} 必须是正数分钟(如 15)或时刻 "HH:MM"(如 "08:00" / "utc 05:30"),收到 ${JSON.stringify(value)}`;
      }
      const hour = Number(m[1]);
      const minute = Number(m[2]);
      if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
        return `${KEY}.${pid} 时刻超出范围(必须 00:00–23:59),收到 ${JSON.stringify(value)}`;
      }
      continue;
    }
    return `${KEY}.${pid} 必须是正数分钟(如 15)或时刻 "HH:MM"(如 "08:00" / "utc 05:30"),收到 ${JSON.stringify(value)}`;
  }
  return null;
}

/**
 * `scheduler.window_profiles` 校验:命名时段表(2026-11)。
 *
 * 元素 `{id, name, weekdays?, times?}`;id 唯一且非空,name 可省(回落 id)。
 * 与规则校验同一纪律:形状不对**直接拒绝并指明第几条**,不做静默修正。
 */
function validateWindowProfiles(parsed: unknown): string | null {
  const KEY = "scheduler.window_profiles";
  if (!Array.isArray(parsed)) {
    return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
  }
  const seen = new Set<string>();
  const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
  for (let i = 0; i < parsed.length; i += 1) {
    const n = i + 1;
    const item = parsed[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return `${KEY} 第 ${n} 项应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
    }
    const p = item as Record<string, unknown>;
    const id = p["id"];
    if (typeof id !== "string" || id.trim() === "") {
      return `${KEY} 第 ${n} 项:id 必填且为非空字符串,收到 ${JSON.stringify(id)}`;
    }
    if (seen.has(id.trim())) return `${KEY} 第 ${n} 项:id ${JSON.stringify(id)} 重复`;
    seen.add(id.trim());
    const tag = `${KEY} 第 ${n} 项(id=${JSON.stringify(id)})`;
    const name = p["name"];
    if (name !== undefined && name !== null && typeof name !== "string") {
      return `${tag}:name 必须是字符串`;
    }
    // 子规则(segments):不拆分 profile 的表达力全在这里。
    // 兼容旧形态(顶层 weekdays/times)按单段校验。
    const segs = p["segments"];
    const rawSegs =
      segs !== undefined && segs !== null
        ? segs
        : [{ weekdays: p["weekdays"], times: p["times"] }];
    if (!Array.isArray(rawSegs)) {
      return `${tag}:segments 必须是数组`;
    }
    for (let si = 0; si < rawSegs.length; si += 1) {
      const seg = rawSegs[si];
      const stag = `${tag} 第 ${si + 1} 段`;
      if (seg === null || typeof seg !== "object" || Array.isArray(seg)) {
        return `${stag}:必须是对象 {weekdays?, times?}`;
      }
      const s = seg as Record<string, unknown>;
      const weekdays = s["weekdays"];
      if (weekdays !== undefined && weekdays !== null) {
        const ok =
          Array.isArray(weekdays) &&
          weekdays.length > 0 &&
          weekdays.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7);
        if (!ok) return `${stag}:weekdays 必须是 1..7 的整数列表,收到 ${JSON.stringify(weekdays)}`;
      }
      const times = s["times"];
      if (times !== undefined && times !== null) {
        const okShape = Array.isArray(times) && times.every((x) => Array.isArray(x) && x.length === 2);
        if (!okShape) {
          return `${stag}:times 必须是 [["HH:MM","HH:MM"], ...] 形状,收到 ${JSON.stringify(times)}`;
        }
        for (const span of times as unknown[][]) {
          if (
            typeof span[0] !== "string" ||
            typeof span[1] !== "string" ||
            !HHMM.test(span[0]) ||
            !HHMM.test(span[1])
          ) {
            return `${stag}:times 里的时段必须是 HH:MM 格式,收到 ${JSON.stringify(span)}`;
          }
          if (span[0] === span[1]) return `${stag}:时段 ${span[0]} 起止相同(空区间,永不命中)`;
        }
      }
    }
  }
  return null;
}

/**
 * `retry.provider_policies` 的深校验(2026-12-15,docs/provider-retry-policy-task.md §3.1)。
 *
 * 存储形状 = 引擎 `ProviderRetryPolicy` 的 JSON 数组;编辑入口在渠道页/兼容
 * 供应商页的 ProviderRetryCooldown 组件(用户 2026-12-15 定案:逐供应商设置跟
 * 供应商走,不放设置页)。与 window_profiles 同一纪律:形状不对**直接拒绝并
 * 指明第几项哪个字段错**,不静默修正 —— 引擎对坏条目只 warn + 丢弃,「保存成功
 * 但规则不生效」的静默死配置正是要在这里拦下的东西。
 *
 * ⚠️ 判定必须与引擎的解析口径(core/scheduler/retry-policy.ts)对齐:这里放行、
 * 引擎丢弃的字段都会变成死配置。消息正则直接调用引擎的 compileMessageRegex
 * (长度 ≤512 / 无嵌套量词 / 可编译),保证两层永远同一个答案。
 */
function validateProviderRetryPolicies(parsed: unknown): string | null {
  const KEY = "retry.provider_policies";
  if (!Array.isArray(parsed)) {
    return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
  }
  for (let i = 0; i < parsed.length; i += 1) {
    const n = i + 1;
    const item = parsed[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return `${KEY} 第 ${n} 项应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
    }
    const p = item as Record<string, unknown>;
    const provider = p["provider"];
    if (typeof provider !== "string" || provider.trim() === "") {
      return `${KEY} 第 ${n} 项:provider 必填且为非空字符串(或 "*" 兜底),收到 ${JSON.stringify(provider)}`;
    }
    const tag = `${KEY} 第 ${n} 项(provider=${JSON.stringify(provider)})`;
    const model = p["model"];
    if (model !== undefined && model !== null && (typeof model !== "string" || model.trim() === "")) {
      return `${tag}:model 必须是非空字符串(glob,如 "glm-*"),收到 ${JSON.stringify(model)}`;
    }
    const maxRetries = p["maxRetries"];
    if (
      maxRetries !== undefined &&
      maxRetries !== null &&
      (typeof maxRetries !== "number" || !Number.isInteger(maxRetries) || maxRetries < 0)
    ) {
      return `${tag}:maxRetries 必须是非负整数,收到 ${JSON.stringify(maxRetries)}`;
    }
    const codes = p["retryableCodes"];
    if (codes !== undefined && codes !== null) {
      // 内核校验口径(DSH dsh-llm):非空、每项非空字符串;违反 → 引擎把该字段当未配置。
      const ok =
        Array.isArray(codes) &&
        codes.length > 0 &&
        codes.every((c) => typeof c === "string" && c.trim() !== "");
      if (!ok) {
        return `${tag}:retryableCodes 必须是非空字符串数组(如 ["rate_limit"]),收到 ${JSON.stringify(codes)}`;
      }
    }
    const backoff = p["backoff"];
    if (backoff !== undefined && backoff !== null) {
      if (backoff === null || typeof backoff !== "object" || Array.isArray(backoff)) {
        return `${tag}:backoff 必须是对象 {initialDelayMs?, maxDelayMs?, jitterRatio?}`;
      }
      const b = backoff as Record<string, unknown>;
      for (const field of ["initialDelayMs", "maxDelayMs", "jitterRatio"] as const) {
        const v = b[field];
        if (v === undefined || v === null) continue;
        const positive = field !== "jitterRatio";
        const ok =
          typeof v === "number" && Number.isFinite(v) && (positive ? v > 0 : v >= 0 && v <= 1);
        if (!ok) {
          return `${tag}:backoff.${field} 必须是 ${positive ? "正数(毫秒)" : "0..1 之间的数"},收到 ${JSON.stringify(v)}`;
        }
      }
    }
    const rules = p["rules"];
    if (rules === undefined || rules === null) continue;
    if (!Array.isArray(rules)) {
      return `${tag}:rules 必须是数组,收到 ${typeof rules}`;
    }
    for (let ri = 0; ri < rules.length; ri += 1) {
      const rule = rules[ri];
      const rtag = `${tag} 第 ${ri + 1} 条规则`;
      if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
        return `${rtag} 应为对象 {match, action},收到 ${Array.isArray(rule) ? "array" : typeof rule}`;
      }
      const r = rule as Record<string, unknown>;
      const match = r["match"];
      if (match === undefined || match === null || typeof match !== "object" || Array.isArray(match)) {
        return `${rtag}:match 必填且为对象 —— 缺了 match 的规则会被引擎整条丢弃(静默死规则)`;
      }
      const m = match as Record<string, unknown>;
      // 2026-12-16 用户定案:match:{} (四项全空) = **合法的不限条件规则** —— 匹配
      // 该 provider 的一切错误。它是一条普通规则(引擎里「全 undefined ⇒ 恒命中」的
      // 自然结果),没有专门机制;UI 不主动生成,手写 JSON 仍可表达(想匹配一切错误
      // 就放最后,免得吃掉窄规则)。仍拒绝「match 字段缺失」(形状错误,引擎整条丢弃)。
      const matchKeys = Object.keys(m).filter((k) => m[k] !== undefined && m[k] !== null);
      const kind = m["kind"];
      if (kind !== undefined && kind !== null && (typeof kind !== "string" || kind.trim() === "")) {
        return `${rtag}:match.kind 必须是非空字符串(如 rate_limit),收到 ${JSON.stringify(kind)}`;
      }
      const status = m["status"];
      if (
        status !== undefined &&
        status !== null &&
        (typeof status !== "number" || !Number.isInteger(status))
      ) {
        return `${rtag}:match.status 必须是整数(如 429),收到 ${JSON.stringify(status)}`;
      }
      const code = m["code"];
      if (code !== undefined && code !== null && (typeof code !== "string" || code.trim() === "")) {
        return `${rtag}:match.code 必须是非空字符串(如 6004 / TM.00001050),收到 ${JSON.stringify(code)}`;
      }
      const message = m["message"];
      if (message !== undefined && message !== null) {
        if (typeof message !== "string" || message === "") {
          return `${rtag}:match.message 必须是非空字符串(正则)`;
        }
        // 与引擎同一个防护判定:长度上限 + ReDoS 形态 + 可编译(见 import 注释)。
        const check = compileMessageRegex(message);
        if (!check.ok) return `${rtag}:match.message ${check.reason}`;
      }
      const action = r["action"];
      if (action === undefined || action === null || typeof action !== "object" || Array.isArray(action)) {
        return `${rtag}:action 必填且为对象 —— 缺了 action 的规则会被引擎整条丢弃(静默死规则)`;
      }
      const a = action as Record<string, unknown>;
      for (const field of [
        "retry",
        "cooldownFromMessage",
        "stripReasoningEffort",
        "refreshCredential",
        "banAccount",
      ] as const) {
        const v = a[field];
        if (v !== undefined && v !== null && typeof v !== "boolean") {
          return `${rtag}:action.${field} 必须是布尔值,收到 ${JSON.stringify(v)}`;
        }
      }
      const cooldown = a["cooldown"];
      if (cooldown !== undefined && cooldown !== null) {
        const choice =
          cooldown === "none" ||
          cooldown === "short" ||
          cooldown === "long" ||
          (typeof cooldown === "number" && Number.isFinite(cooldown) && cooldown >= 0);
        // 2026-12-15 (A):时间点形态("HH:MM" 北京 / "utc HH:MM" / "beijing HH:MM")
        // 复用引擎 parseCooldownOverride 的判定,与引擎同一口径。裸数字串("15")
        // 不认:action 的数字语义是秒,字符串数字分钟会造成双语义。
        const timePoint =
          typeof cooldown === "string" &&
          (() => {
            const parsed = parseCooldownOverride(cooldown);
            return parsed !== null && typeof parsed !== "number";
          })();
        if (!choice && !timePoint) {
          return `${rtag}:action.cooldown 必须是 "none" / "short" / "long" / 非负秒数 / 时间点("HH:MM" 或 "utc HH:MM"),收到 ${JSON.stringify(cooldown)}`;
        }
      }
    }
  }
  return null;
}

function validateRulesArray(parsed: unknown, priorityKey: string): string | null {
  const KEY = priorityKey;
  if (!Array.isArray(parsed)) {
    return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
  }
  for (let i = 0; i < parsed.length; i += 1) {
    const n = i + 1;
    const item = parsed[i];
    if (item === null || typeof item !== "object" || Array.isArray(item)) {
      return `${KEY} 第 ${n} 条应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
    }
    const r = item as Record<string, unknown>;
    const provider = r["provider"];
    if (typeof provider !== "string" || provider.trim() === "") {
      return `${KEY} 第 ${n} 条:provider 必填且为非空字符串,收到 ${JSON.stringify(provider)}`;
    }
    const tag = `${KEY} 第 ${n} 条(provider=${JSON.stringify(provider)})`;
    // 键名即档位:元素里写 priority = 双真源,直接拒绝。
    if ("priority" in r && r["priority"] !== undefined && r["priority"] !== null) {
      return `${tag}:键名即档位,元素里不要写 priority(档位由 scheduler.rules_p<priority> 的键名决定)`;
    }
    const model = r["model"];
    if (model !== undefined && model !== null && (typeof model !== "string" || model.trim() === "")) {
      return `${tag}:model 必须是非空字符串,收到 ${JSON.stringify(model)}`;
    }
    // 已废弃字段**显式拒绝**并给替代写法(别让用户对着「未知字段」猜)。
    for (const [field, why] of [
      ["logical", "时段规则一律全局生效,请删除该字段"],
      ["times", "时段已收进 window 嵌套对象:写 window:{times:[...]}"],
      ["weekdays", "星期限定已收进 window 嵌套对象:写 window:{weekdays:[...]}"],
      ["cooldown", "冷却覆盖已拆到独立设置键 scheduler.cooldown_overrides"],
    ] as const) {
      if (field in r) return `${tag}:${field} 字段已废弃:${why}`;
    }
    const expires = r["expires_at"];
    if (expires !== undefined && expires !== null && (typeof expires !== "string" || expires.trim() === "")) {
      return `${tag}:expires_at 必须是非空字符串,收到 ${JSON.stringify(expires)}`;
    }
    const win = r["window"];
    if (win !== undefined && win !== null) {
      if (win === null || typeof win !== "object" || Array.isArray(win)) {
        return `${tag}:window 必须是对象 {weekdays?, times?},收到 ${Array.isArray(win) ? "array" : typeof win}`;
      }
      const w = win as Record<string, unknown>;
      const winExtra = Object.keys(w)
        .filter((k) => k !== "times" && k !== "weekdays" && k !== "profile")
        .sort();
      if (winExtra.length > 0) {
        return `${tag}:window 有未知键:${winExtra.join(", ")}(只认 profile / times / weekdays)`;
      }
      // 2026-11:命名时段引用。给了 profile 就不该再写内联 times/weekdays(双真源)。
      const profile = w["profile"];
      if (profile !== undefined && profile !== null) {
        if (typeof profile !== "string" || profile.trim() === "") {
          return `${tag}:window.profile 必须是非空字符串(引用 scheduler.window_profiles 里的 id),收到 ${JSON.stringify(profile)}`;
        }
        if (w["times"] !== undefined || w["weekdays"] !== undefined) {
          return `${tag}:window.profile 与内联 times/weekdays 互斥,只留一种`;
        }
        // 引用时段的规则按 provider+model 精确匹配端点,model 必须填。
        if (typeof model !== "string" || model.trim() === "") {
          return (
            `${tag}:引用时段的规则必须同时有非空 model(时段规则按 provider+model 精确匹配端点),` +
            `收到 model=${JSON.stringify(model)}`
          );
        }
      }
      const times = w["times"];
      if (times !== undefined && times !== null) {
        const okShape =
          Array.isArray(times) &&
          times.length > 0 &&
          times.every((span) => Array.isArray(span) && span.length === 2);
        if (!okShape) {
          return `${tag}:window.times 必须是 [["HH:MM","HH:MM"], ...] 形状的时段列表,收到 ${JSON.stringify(times)}`;
        }
        if (typeof model !== "string" || model.trim() === "") {
          return (
            `${tag}:带 window.times 的规则必须同时有非空 model(时段规则按 provider+model 精确匹配端点),` +
            `收到 model=${JSON.stringify(model)}`
          );
        }
        // 2026-10-24:五个档位键都允许时段规则(设置页五张卡统一显示星期/时间段框)。
        // 语义由档位决定:priority 4 = 时段内降级(仍在链里),其余档位 = 时段内不可用。
      }
      const weekdays = w["weekdays"];
      if (weekdays !== undefined && weekdays !== null) {
        const ok =
          Array.isArray(weekdays) &&
          weekdays.length > 0 &&
          weekdays.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7);
        if (!ok) return `${tag}:window.weekdays 必须是 1..7 的整数列表,收到 ${JSON.stringify(weekdays)}`;
      }
    }
  }
  return null;
}

/**
 * 设置项校验 + 规范化 —— saveSettings / saveBotSettings 共用。
 *
 * 用户 m02265/m02331 定案:bot 配置从 setting 表拆到 bot_setting 表后,
 * 校验逻辑必须一字不差地复用(未知键拒绝、越界拒绝、JSON 形状拒绝),
 * 只是入库 repo 从 ctx.db.setting 换成 ctx.db.botSetting。
 */
function validateSettingWrites(
  fields: ReadonlyArray<SettingFieldSpec>,
  payload: Record<string, unknown>,
): { writes: Array<{ key: string; value: string }> } | { error: string } {
  const byKey = new Map(fields.map((f) => [f.key, f]));
  // 1) 先把提交体拍平成 [完整键, 原始值],同时拒绝未知段 / 未知键。
  //    两种提交形状都要收(用户 m02265/m02331 定案后 client 半也接同一端点):
  //    - 面板 UI:嵌套 `{ gateway: { port: "4000" } }`;
  //    - client / 行配置页:扁平 `{ "gateway.port": "4000" }`(savePanelSettings 直接发 values)。
  //    判别依据:顶层键**本身就是完整键** → 扁平(即便值是 JSON 对象);否则按段展开。
  const incoming: Array<{ spec: SettingFieldSpec; raw: unknown }> = [];
  for (const outerKey of Object.keys(payload ?? {})) {
    const data = payload[outerKey];
    if (!byKey.has(outerKey) && data !== null && typeof data === "object" && !Array.isArray(data)) {
      // 嵌套段:{ section: { shortKey: value } }。
      for (const fieldKey of Object.keys(data)) {
        const fullKey = fieldKey.includes(".") ? fieldKey : `${outerKey}.${fieldKey}`;
        const spec = byKey.get(fullKey);
        if (!spec) return { error: `未知设置项:${fullKey}` };
        incoming.push({ spec, raw: (data as Record<string, unknown>)[fieldKey] });
      }
    } else {
      // 扁平键:{ "a.b.c": value }。
      const spec = byKey.get(outerKey);
      if (!spec) return { error: `未知设置项:${outerKey}` };
      incoming.push({ spec, raw: data });
    }
  }

  // 2) 逐项校验 + 规范化成入库字符串。
  const writes: Array<{ key: string; value: string }> = [];
  for (const { spec, raw } of incoming) {
    if (spec.kind === "bool") {
      const truthy = raw === true || raw === 1 || raw === "1" || raw === "true" || raw === "True";
      writes.push({ key: spec.key, value: truthy ? "1" : "0" });
      continue;
    }
    if (spec.kind === "int" || spec.kind === "float") {
      const text = typeof raw === "number" ? String(raw) : String(raw ?? "").trim();
      const num = Number(text);
      if (text === "" || !Number.isFinite(num)) {
        return { error: `${spec.key} 必须是数字,收到:${JSON.stringify(raw)}` };
      }
      if (spec.kind === "int") {
        if (!Number.isInteger(num)) {
          return { error: `${spec.key} 必须是整数,收到:${text}` };
        }
        if (spec.min !== undefined && num < spec.min) {
          return { error: `${spec.key} 不能小于 ${spec.min},收到:${num}` };
        }
        if (spec.max !== undefined && num > spec.max) {
          return { error: `${spec.key} 不能大于 ${spec.max},收到:${num}` };
        }
        writes.push({ key: spec.key, value: String(num) });
        continue;
      }
      if (spec.min !== undefined && num < spec.min) {
        return { error: `${spec.key} 不能小于 ${spec.min},收到:${num}` };
      }
      if (spec.max !== undefined && num > spec.max) {
        return { error: `${spec.key} 不能大于 ${spec.max},收到:${num}` };
      }
      writes.push({ key: spec.key, value: String(num) });
      continue;
    }
    if (spec.kind === "json") {
      let parsed: unknown;
      // 表单送来的是 textarea 文本,但结构化值(list/dict)也照收 ——
      // 直接调 API 的脚本天然想发对象,而 `String({...})` 拿去 JSON.parse 必炸。
      if (typeof raw === "object" && raw !== null) {
        parsed = raw;
      } else {
        try {
          parsed = JSON.parse(String(raw ?? ""));
        } catch (exc) {
          return {
            error: `${spec.key} 不是合法 JSON:${exc instanceof Error ? exc.message : String(exc)}`,
          };
        }
      }
      if (spec.key.startsWith("scheduler.rules_p")) {
        const bad = validateRulesArray(parsed, spec.key);
        if (bad !== null) return { error: bad };
        writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
        continue;
      }
      if (spec.key === "scheduler.cooldown_overrides") {
        const bad = validateCooldownOverrides(parsed);
        if (bad !== null) return { error: bad };
        writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
        continue;
      }
      if (spec.key === "scheduler.window_profiles") {
        const bad = validateWindowProfiles(parsed);
        if (bad !== null) return { error: bad };
        writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
        continue;
      }
      if (spec.key === "retry.provider_policies") {
        const bad = validateProviderRetryPolicies(parsed);
        if (bad !== null) return { error: bad };
        writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
        continue;
      }
      writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
      continue;
    }
    if (spec.kind === "enum") {
      // 枚举白名单（用户 2026-12-25 定案 gateway.mode 时补齐）：enum 此前
      // 落到最后的 String(raw) 兜底 —— 任何乱码都能写进库，运行时再静默回退。
      // 这里按 options 逐字校验，非法值拒绝提交。
      const text = typeof raw === "string" ? raw : String(raw ?? "");
      const allowed = (spec.options ?? []).map((o) => o.value);
      if (!allowed.includes(text)) {
        return { error: `${spec.key} 只能是 ${allowed.join(" / ")}，收到:${JSON.stringify(raw)}` };
      }
      writes.push({ key: spec.key, value: text });
      continue;
    }
    writes.push({ key: spec.key, value: String(raw ?? "") });
  }
  return { writes };
}


  const methods = {
    async getStatus(): Promise<GatewayStatus> {
      const uptimeS = (Date.now() - ctx.startedAtMs) / 1000;
      // ⚠️ `deployments` / `healthy_count` / `cooldown_count` 三个数必须**同一
      // 分母**,否则页面上「N 个部署 / M 可用 / K 冷却」自相矛盾。
      //
      // `/status.deployments` 是**一行一条**:
      // - 每个逻辑模型一行(它的档 = 各成员的端点并集);
      // - 每个「不在任何逻辑模型里」的真实模型再单独一行(直通行)。
      // 以前这里 `deployments: ready ? 1 : 0` 是占位数字,而 healthy/cooldown
      // 按**端点**算 —— 三个数各说各话。现在按同一行口径统一算:
      // 一行里的端点有任一在冷却 → 这一行算「冷却」,否则算「可用」。
      const nowS = wallNow();
      // 逻辑模型唯一真源 = db.logical_model(不读 registry 快照)。
      const dbLogicalRows = ctx.db.logicalModel.list();
      const logicalNames = dbLogicalRows.map((r) => r.name);
      const uniqueLogical = [...new Set(logicalNames)];
      const membersOf = (name: string): Array<{ provider: string; model: string }> => {
        const row = ctx.db.logicalModel.get(name);
        return row ? parseDbMembers(row.members) : [];
      };
      // 行 → 它名下所有端点的真实模型键集合
      const rows: string[][] = [];
      const inLogical = new Set<string>();
      for (const name of uniqueLogical) {
        const members = membersOf(name);
        if (members.length === 0) continue;
        const keys = members.map((m) => `${m.provider}/${m.model}`);
        for (const k of keys) inLogical.add(k);
        rows.push(keys);
      }
      for (const mv of deps.realModelMap().values()) {
        const key = `${mv.provider}/${mv.model}`;
        if (inLogical.has(key)) continue;
        // 直通行也要有端点(该 provider 名下至少一枚凭据)才算是「部署」
        if (ctx.registry.listAccounts(mv.provider).length === 0) continue;
        rows.push([key]);
      }
      /**
       * 一行（逻辑模型或直通真实模型）是否算「冷却中」。
       *
       * 2026-11-07 用户定案：「多key的情况下，所有key都错误才显示冷却」——
       * 与 models.ts 的模型总览行同口径：**所有端点都在冷却**才算这一行冷却；
       * 只要还有一枚端点能走，调度器就会挑它，面板不该报整行不可用。
       * 端点粒度含凭据（endpointIdOf 带 username），与调度器过滤口径一致。
       *
       * ⚠️ 2026-12-12 修口径不一致（用户「头部可用/冷却核对」）：旧实现的分母是
       * `ctx.registry.listAccounts(provider)` = 该 provider 名下的**全部**凭据行，
       * 而模型总览页（`models.ts`）的分母是 `withKey.filter(a => a.hasKey)` =
       * **有密钥的**凭据。两者不同 → 演示实例上头部报「冷却 0」、模型页却有 2 行
       * 在冷却：因为 `cooling < accounts.length` 被「没密钥的座位」永久撑成真。
       *
       * 现在两处同源：分母只算**有密钥**的端点（没密钥的凭据永远不产生端点记录，
       * 计入分母会让「全部冷却」永不成立 —— 见 models.ts 同款注释）。
       * 一个 provider 一枚有密钥凭据都没有时，这一模型无从判断，按「不算冷却」处理
       * （与 models.ts 的 `keyedAccounts.length > 0` 守卫一致）。
       */
      const coolingOf = (realModelKeys: string[]): boolean => {
        for (const rmk of realModelKeys) {
          const slash = rmk.indexOf("/");
          const provider = rmk.slice(0, slash);
          const model = rmk.slice(slash + 1);
          // 只取有密钥的凭据（与模型页同源；`accountsWithKeySync` 是渠道域产物）。
          const keyed = (deps.accountsWithKeySync !== undefined
            ? deps.accountsWithKeySync(provider)
            : ctx.registry.listAccounts(provider).map((acc) => ({
                username: splitRef(acc.credentialRef)[1],
                hasKey: true,
              }))
          ).filter((a) => a.hasKey);
          if (keyed.length === 0) continue; // 无有密钥端点 → 不算冷却（由「缺配置」另判）
          let cooling = 0;
          for (const acc of keyed) {
            const id = endpointIdOf(provider, model, acc.username);
            const rec = ctx.health.get(id);
            if (rec.cooldownUntil > 0 && rec.cooldownUntil > nowS) cooling += 1;
          }
          // 该模型还有可用端点 → 这一行不算冷却
          if (cooling < keyed.length) return false;
        }
        // 所有成员的所有端点都在冷却（且至少有一个端点）→ 这一行冷却
        return realModelKeys.length > 0;
      };
      const cooldownCount = rows.filter(coolingOf).length;
      return {
        ready: gatewayReady(),
        reason: gatewayReason(),
        uptime_s: Math.round(uptimeS * 10) / 10,
        deployments: rows.length,
        healthy_count: rows.length - cooldownCount,
        cooldown_count: cooldownCount,
        metrics_enabled: true,
        metrics_generated_at: null,
        providers: await providers(),
      };
    },

    /**
     * 重启网关 —— **只保留给托盘菜单**(唯一入口)。
     *
     * 面板不再提供重启按钮(用户定案:重启网关唯一入口就是托盘菜单),这里刻意
     * 不暴露给 IPC:若仍被调用说明是旧渲染层残留,返回明确错误而不是静默成功。
     */
    async restartGateway(): Promise<ApiResult> {
      const message = await ctx.restartGateway();
      const ok = ctx.gatewayState.error === null && ctx.gatewayState.gateway !== null;
      return { ok, message };
    },

    async getRuntime(): Promise<RuntimeSnapshot> {
      const limit = recentLimit();
      const leases = ctx.ledger.detail();
      const byLogical = new Map<string, InflightLogicalGroup>();
      for (const l of leases) {
        const key = l.logicalModel || "";
        let group = byLogical.get(key);
        if (!group) {
          group = { logical_model: key, in_flight: 0, real_models: [], leases: [] };
          byLogical.set(key, group);
        }
        group.in_flight += 1;
        if (!group.real_models.includes(l.realModelId)) group.real_models.push(l.realModelId);
        group.leases.push({
          seq: l.seq,
          conv: String(l.convNo),
          // 与 recent 同口径：在途行也要带 session_id，否则「运行中」与「已结束」
          // 两张表没法按同一个会话归到一起（2026-12-11）。
          session_id: l.sessionId === "" ? null : l.sessionId,
          session_title: l.sessionId === "" ? null : (sessionTitlesOf([l.sessionId]).get(l.sessionId) ?? null),
          real_model_id: l.realModelId,
          logical_model: l.logicalModel || null,
          endpoint_id: l.endpointId,
          stream: l.stream,
          elapsed_s: Math.round((monotonic() - l.startedAt) * 10) / 10,
          // 2026-12-23 用户定案：在途 TTFT 首字节到达即有值，未到为 null。
          ttft_ms: l.ttftMs ?? null,
        });
      }
      const byLogicalArray = [...byLogical.entries()]
        .map(([key, group]) => ({ ...group, logical_model: key }))
        .sort((a, b) =>
          a.logical_model === "" ? -1 : b.logical_model === "" ? 1
            : a.logical_model < b.logical_model ? -1 : 1);
      return {
        ready: gatewayReady(),
        uptime_s: Math.round(((Date.now() - ctx.startedAtMs) / 1000) * 10) / 10,
        in_flight_total: ctx.ledger.total(),
        by_real_model: ctx.ledger.snapshot(),
        by_logical_model: byLogicalArray,
        leases: byLogicalArray.flatMap((g) => g.leases),
        recent: toRecentRequests(limit),
        recent_limit: limit,
      };
    },

    async getUsageHistory(
      range: UsageRange,
      granularity: UsageGranularity,
      group: UsageGroup,
      source: UsageSource = "all",
    ): Promise<UsageHistory> {
      const rng: UsageRange = (["all", "7", "30", "90", "365", "today", "yesterday"] as UsageRange[]).includes(range)
        ? range
        : "all";
      const gran: UsageGranularity = granularity === "month" ? "month" : "day";
      const grp: UsageGroup = group === "logical" ? "logical" : "model";
      const src: UsageSource =
        source === "gateway" || source === "external" ? source : "all";

      // 两张表先归一成同一种行,再走同一套聚合 —— 这就是「所有 = 直接相加」的实现:
      // 没有第二套口径,也没有"选择不相加"的特殊分支。
      const statRow = (
        row: {
          day: string;
          provider: string;
          model: string;
          logical_model?: string | null;
          prompt_tokens: number;
          cached_tokens: number;
          completion_tokens: number;
          /** 仅网关行有(StatsDailyRow.latency_sum_ms);外部行缺省 0。 */
          latency_sum_ms?: number;
        },
        count: number,
        fails: number,
        gateway: boolean,
      ): UsageStatRow => ({
        day: row.day,
        provider: row.provider,
        model: row.model,
        logical_model: row.logical_model ?? null,
        count,
        fails,
        prompt: row.prompt_tokens,
        completion: row.completion_tokens,
        cached: row.cached_tokens,
        latency_sum_ms: gateway ? (row.latency_sum_ms ?? 0) : 0,
        gateway,
      });

      // 读取侧归并：与写入侧**同一张表**(内置 `EXTERNAL_PROVIDER_RENAMES` +
      // `external_usage.provider_renames` 设置覆盖)。写入侧归并只治新数据；
      // 库里历史外部行(归并生效前落库的 `trae-cn` 之类)在这里归并后与 `trae`
      // 并成一行 —— 不 UPDATE 库，历史数据不动(2026-12-19 用户定案)。
      const providerTable = mergeRenames(
        EXTERNAL_PROVIDER_RENAMES,
        parseRenameTable(ctx.db.setting.get("external_usage.provider_renames")?.v ?? null),
      );

      const gatewayRows: UsageStatRow[] =
        src === "external"
          ? []
          : ctx.db.statsDaily
              .range("0000-01-01", "9999-12-31")
              .map((r) => statRow(r, r.requests, r.fails, true));
      const externalRows: UsageStatRow[] =
        src === "gateway"
          ? []
          : ctx.db.statsExternalDaily
              .range("0000-01-01", "9999-12-31")
              .map((r) =>
                statRow(
                  // 归并后再并入 allRows:外部 `trae-cn` 与 `trae` 合成同一行。
                  { ...r, provider: renameProviderWith(r.provider, providerTable) },
                  r.calls,
                  0,
                  false,
                ),
              );
      const allRows: UsageStatRow[] = [...gatewayRows, ...externalRows];

      const sortedDays = [...new Set(allRows.map((r) => r.day))].sort();
      const { from, to } = usageWindow(rng, sortedDays);
      const rows =
        from !== null && to !== null ? allRows.filter((r) => r.day >= from && r.day <= to) : [];

      // ⚠️ **tokens 合计 = prompt + completion**,cached 是 prompt 的**子集**、
      // 单独一列(`_RAW_KEYS` 口径)。以前这里写成
      // `prompt + completion + cached`,于是 cached 被双计,全页数值虚高,而且与
      // 同一行里的 `cache_miss = prompt - cached` 自相矛盾。
      const tokensOf = (row: UsageStatRow): number => row.prompt + row.completion;

      // ⚠️ **group=logical 只计入网关里有逻辑名的行**(S9 定案 2026-10-14 +
      // 2026-12-19 用户定案「网关外不计入逻辑模型」):外部表本来就没有逻辑
      // 模型,落进「按逻辑模型」会把 `provider/model` 伪键塞进榜/趋势/供应商环/KPI。
      // 既定口径是**没有「其他」桶、直接跳过**;网关直连真实模型(无逻辑名)同样
      // 跳过。group=model 与 source=external 的模型统计不受影响。
      const skipRow = (row: UsageStatRow): boolean =>
        grp === "logical" && (!row.gateway || !(row.logical_model ?? "").trim());

      const seriesKeyOf = (row: UsageStatRow): string =>
        grp === "model"
          ? `${row.provider}/${row.model}`
          : String(row.logical_model ?? "").trim() || `${row.provider}/${row.model}`;

      const seriesMeta = (key: string): { name: string; provider: string | null; logical_model: string | null } => {
        if (grp === "model") {
          const idx = key.indexOf("/");
          return {
            name: idx >= 0 ? key.slice(idx + 1) : key,
            provider: idx >= 0 ? key.slice(0, idx) : null,
            logical_model: null,
          };
        }
        if (isLogicalModelName(key)) return { name: key, provider: null, logical_model: key };
        const idx = key.indexOf("/");
        if (idx >= 0) return { name: key, provider: key.slice(0, idx), logical_model: null };
        return { name: key, provider: null, logical_model: key };
      };

      const seriesAgg = new Map<string, RowAgg & { buckets: Map<string, RowAgg> }>();
      const provAgg = new Map<string, RowAgg & { models: Map<string, RowAgg> }>();
      const bucketTotals = new Map<string, RowAgg>();
      // ⚠️ active_days 只数**真有用量**的日子(tokens>0 或 requests>0),
      // 不是「有行就算」—— 全零行会把活跃天数灌水(同一口径)。
      const activeDays = new Set<string>();
      const zeroAgg = (): RowAgg => ({
        tokens: 0,
        requests: 0,
        fails: 0,
        prompt: 0,
        completion: 0,
        cached: 0,
        latencySum: 0,
        latencyReq: 0,
      });
      /** 每请求平均耗时(ms,round 1 位);latencyReq=0(仅有外部行)→ null,不写 0。 */
      const avgLatencyOf = (agg: { latencySum: number; latencyReq: number }): number | null =>
        agg.latencyReq > 0 ? Math.round((agg.latencySum / agg.latencyReq) * 10) / 10 : null;
      const totals: RowAgg = zeroAgg();

      const addTo = (agg: RowAgg, row: UsageStatRow, tokens: number): void => {
        agg.tokens += tokens;
        agg.requests += row.count;
        agg.fails += row.fails;
        agg.prompt += row.prompt;
        agg.completion += row.completion;
        agg.cached += row.cached;
        // 耗时只有网关行有(stats_daily.latency_sum_ms);外部表没有耗时列,
        // 不进分母 —— 否则同键混入的外部调用会把平均耗时压低。
        if (row.gateway) {
          agg.latencySum += row.latency_sum_ms;
          agg.latencyReq += row.count;
        }
      };

      for (const row of rows) {
        if (skipRow(row)) continue; // S9:直连行不进逻辑模型视图
        const bucketKey = gran === "month" ? row.day.slice(0, 7) : row.day;
        const tokens = tokensOf(row);
        if (tokens > 0 || row.count > 0) activeDays.add(row.day);
        addTo(totals, row, tokens);

        const skey = seriesKeyOf(row);
        let s = seriesAgg.get(skey);
        if (!s) { s = { ...zeroAgg(), buckets: new Map() }; seriesAgg.set(skey, s); }
        addTo(s, row, tokens);
        let sb = s.buckets.get(bucketKey);
        if (!sb) { sb = zeroAgg(); s.buckets.set(bucketKey, sb); }
        addTo(sb, row, tokens);

        let p = provAgg.get(row.provider);
        if (!p) { p = { ...zeroAgg(), models: new Map() }; provAgg.set(row.provider, p); }
        addTo(p, row, tokens);
        const mkey = `${row.provider}/${row.model}`;
        let pm = p.models.get(mkey);
        if (!pm) { pm = zeroAgg(); p.models.set(mkey, pm); }
        addTo(pm, row, tokens);

        let bt = bucketTotals.get(bucketKey);
        if (!bt) { bt = zeroAgg(); bucketTotals.set(bucketKey, bt); }
        addTo(bt, row, tokens);
      }

      // ⚠️ 并列名次 tie-break = `(-tokens, key)` 字典序:
      // 同分时次序必须稳定,否则每次刷新榜单都在换位。
      const byTokensThenKey = (
        a: [string, { tokens: number }],
        b: [string, { tokens: number }],
      ): number => b[1].tokens - a[1].tokens || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);

      // ⚠️ tokens=0 的序列**不进榜**(与下面供应商榜同一条规则):失败/中断、或者
      // 上游压根不返回 usage 的调用(如 clawbrain)会占掉榜位,却一个 token 都没有。
      // KPI 里的调用次数照旧包含它们 —— 那些调用确实发生过,只是不该出现在"用量"榜上。
      const sortedSeries = [...seriesAgg.entries()]
        .filter(([, agg]) => agg.tokens > 0)
        .sort(byTokensThenKey);
      // 前 10 名各自成条,尾部聚合成「其他」哨兵行(可展开成明细)——
      // 上限沿用 `_TOP_MODELS=10`。以前是前 5 且尾部静默丢弃,
      // 于是「第 6 名以后的用量」从榜上、环上、图上一起消失,总量对不齐。
      const TOP_MODELS = 10;
      const TOP_PROVIDERS = 5;
      const topSeries = sortedSeries.slice(0, TOP_MODELS);
      const displayKeys = new Set(topSeries.map(([k]) => k));
      // 「其他」哨兵键:NUL 开头,真实模型引用是 `provider/model`、逻辑模型是
      // 名字,都不可能以 NUL 开头 → 不会撞键(`_OTHER_MODEL` 同值)。
      const OTHER_MODEL_KEY = "\u0000other";

      const subModels = (seriesKey: string, aggTokens: number): UsageSeriesModel[] => {
        const agg = seriesAgg.get(seriesKey);
        if (!agg) return [];
        const byModel = new Map<string, { tokens: number; provider: string; latencySum: number; latencyReq: number }>();
        for (const row of rows) {
          if (skipRow(row)) continue;
          if (seriesKeyOf(row) !== seriesKey) continue;
          const mk = `${row.provider}/${row.model}`;
          const cur = byModel.get(mk) ?? { tokens: 0, provider: row.provider, latencySum: 0, latencyReq: 0 };
          cur.tokens += tokensOf(row);
          if (row.gateway) {
            cur.latencySum += row.latency_sum_ms;
            cur.latencyReq += row.count;
          }
          byModel.set(mk, cur);
        }
        return [...byModel.entries()]
          .map(([mk, v]) => ({
            name: mk.slice(mk.indexOf("/") + 1),
            provider: v.provider,
            tokens: v.tokens,
            percent: pct(v.tokens, aggTokens),
            avg_latency_ms: avgLatencyOf(v),
          }))
          .sort((a, b) => b.tokens - a.tokens);
      };

      const series: UsageSeries[] = topSeries.map(([key, agg]) => {
        const meta = seriesMeta(key);
        return {
          key,
          name: meta.name,
          provider: meta.provider,
          logical_model: meta.logical_model,
          tokens: agg.tokens,
          requests: agg.requests,
          cache_hit: agg.cached,
          cache_miss: Math.max(0, agg.prompt - agg.cached),
          percent: pct(agg.tokens, totals.tokens),
          is_other: false,
          avg_latency_ms: avgLatencyOf(agg),
          models: subModels(key, agg.tokens),
        };
      });

      // 尾部聚合行:tokens/requests 为被折叠序列之和,percent 分母同区间总量。
      // ⚠️ 只有确实有被折叠的序列时才追加(空「其他」行比没有更糟)。
      const foldedSeries = sortedSeries.slice(TOP_MODELS);
      if (foldedSeries.length > 0) {
        const foldedTokens = foldedSeries.reduce((sum, [, agg]) => sum + agg.tokens, 0);
        const foldedRequests = foldedSeries.reduce((sum, [, agg]) => sum + agg.requests, 0);
        // 「其他」行的耗时同样只累计网关行(与 addTo 同口径)。
        const foldedLatency = foldedSeries.reduce(
          (acc, [, agg]) => ({ latencySum: acc.latencySum + agg.latencySum, latencyReq: acc.latencyReq + agg.latencyReq }),
          { latencySum: 0, latencyReq: 0 },
        );
        series.push({
          key: OTHER_MODEL_KEY,
          name: "其他",
          provider: null,
          logical_model: null,
          tokens: foldedTokens,
          requests: foldedRequests,
          cache_hit: foldedSeries.reduce((sum, [, agg]) => sum + agg.cached, 0),
          cache_miss: foldedSeries.reduce((sum, [, agg]) => sum + Math.max(0, agg.prompt - agg.cached), 0),
          percent: pct(foldedTokens, totals.tokens),
          is_other: true,
          avg_latency_ms: avgLatencyOf(foldedLatency),
          models: [],
          folded: foldedSeries.map(([key, agg]) => {
            const meta = seriesMeta(key);
            return {
              key,
              name: meta.name,
              provider: meta.provider,
              tokens: agg.tokens,
              requests: agg.requests,
              percent: pct(agg.tokens, totals.tokens),
              avg_latency_ms: avgLatencyOf(agg),
              models: subModels(key, agg.tokens),
            };
          }),
        });
        displayKeys.add(OTHER_MODEL_KEY);
      }

      // 单日档（today/yesterday）**强制按天**：这一档的区间就是一天，按月轴会
      // 把桶键变成 `YYYY-MM`（整月）而桶总数仍是 1 → 页面显示「1 个月」却只装
      // 一天的量，读数自相矛盾。前端同时禁用「按月」按钮，这里再兜一道。
      const singleDay = rng === "today" || rng === "yesterday";
      const axis = from !== null && to !== null
        ? (gran === "month" && !singleDay ? monthAxis(from, to) : rangeDays(from, to))
        : [];
      const buckets: UsageBucket[] = axis.map((bk) => {
        const bt = bucketTotals.get(bk) ?? { tokens: 0, requests: 0, fails: 0, prompt: 0, completion: 0, cached: 0 };
        const bySeries = [...displayKeys].map((key) => ({
          key,
          tokens: key === OTHER_MODEL_KEY
            ? foldedSeries.reduce(
                (sum, [, agg]) => sum + (agg.buckets.get(bk)?.tokens ?? 0), 0)
            : (seriesAgg.get(key)?.buckets.get(bk)?.tokens ?? 0),
        }));
        const bySum = bySeries.reduce((sum, e) => sum + e.tokens, 0);
        return {
          key: bk,
          tokens: bt.tokens,
          requests: bt.requests,
          fails: bt.fails,
          cache_hit: bt.cached,
          cache_miss: Math.max(0, bt.prompt - bt.cached),
          // `_pct(cached, prompt)` 口径:round 4 位、prompt=0 → null。
          cache_hit_rate: bt.prompt > 0 ? Math.round((bt.cached / bt.prompt) * 1e4) / 1e4 : null,
          by_series: bySeries,
          other: Math.max(0, bt.tokens - bySum),
        };
      });

      // 供应商排名(`providers` 聚合口径):
      // 按 (-tokens, 键) 排序,前 5 名(_TOP_PROVIDERS)各自成条,排名尾部的供应商
      // 聚合成「其他」行 —— is_other=true、机器键 "\u0000pother"(与
      // _OTHER_PROVIDER 同值)、tokens/requests 为被聚合供应商之和、percent
      // 分母取区间总量 totals.tokens。folded 填被聚合供应商明细
      // (provider/key/name/tokens/requests/percent/models)。仅当确实有被聚合
      // 的供应商时才追加「其他」行。
      // ⚠️ **tokens=0 的供应商不进榜**:只发过请求、一个 token
      // 都没回报的供应商会占一个榜位,把有量用的挤下去。
      const providerRanked = [...provAgg.entries()]
        .filter(([, agg]) => agg.tokens > 0)
        .sort(byTokensThenKey);

      const providerModels = (
        pid: string,
        agg: RowAgg & { models: Map<string, RowAgg> },
      ): UsageSeriesModel[] =>
        [...agg.models.entries()]
          .filter(([, m]) => m.tokens > 0)
          .map(([mk, m]) => ({
            name: mk.slice(mk.indexOf("/") + 1),
            provider: pid,
            tokens: m.tokens,
            percent: pct(m.tokens, agg.tokens),
            avg_latency_ms: avgLatencyOf(m),
          }))
          .sort((a, b) => b.tokens - a.tokens);

      const providers: UsageProvider[] = providerRanked.slice(0, TOP_PROVIDERS).map(([pid, agg]) => ({
        provider: pid,
        tokens: agg.tokens,
        requests: agg.requests,
        percent: pct(agg.tokens, totals.tokens),
        is_other: false,
        avg_latency_ms: avgLatencyOf(agg),
        models: providerModels(pid, agg),
      }));

      const foldedProviders = providerRanked.slice(TOP_PROVIDERS);
      if (foldedProviders.length > 0) {
        const foldedTokens = foldedProviders.reduce((sum, [, agg]) => sum + agg.tokens, 0);
        const foldedRequests = foldedProviders.reduce((sum, [, agg]) => sum + agg.requests, 0);
        const foldedLatency = foldedProviders.reduce(
          (acc, [, agg]) => ({ latencySum: acc.latencySum + agg.latencySum, latencyReq: acc.latencyReq + agg.latencyReq }),
          { latencySum: 0, latencyReq: 0 },
        );
        providers.push({
          provider: "\u0000pother",
          tokens: foldedTokens,
          requests: foldedRequests,
          percent: pct(foldedTokens, totals.tokens),
          is_other: true,
          avg_latency_ms: avgLatencyOf(foldedLatency),
          models: [],
          folded: foldedProviders.map(([pid, agg]) => ({
            provider: pid,
            key: pid,
            name: pid,
            tokens: agg.tokens,
            requests: agg.requests,
            percent: pct(agg.tokens, totals.tokens),
            avg_latency_ms: avgLatencyOf(agg),
            models: providerModels(pid, agg),
          })),
        });
      }

      const usageTotals: UsageTotals = {
        tokens: totals.tokens,
        requests: totals.requests,
        fails: totals.fails,
        prompt_tokens: totals.prompt,
        completion_tokens: totals.completion,
        cached_tokens: totals.cached,
        cache_hit: totals.cached,
        cache_miss: Math.max(0, totals.prompt - totals.cached),
        cache_hit_rate: totals.prompt > 0 ? Math.round((totals.cached / totals.prompt) * 1e4) / 1e4 : null,
        active_days: activeDays.size,
      };

      return {
        generated_at: new Date().toISOString(),
        source:
          src === "gateway"
            ? "stats_daily"
            : src === "external"
              ? "stats_external_daily"
              : "stats_daily + stats_external_daily",
        scope: src,
        range: rng,
        granularity: gran,
        group: grp,
        from,
        to,
        last_day: sortedDays.length > 0 ? sortedDays[sortedDays.length - 1] : null,
        axis,
        totals: usageTotals,
        top: series[0] ?? null,
        series,
        buckets,
        providers,
      };
    },

    /**
     * 指标页数据(对齐 `GET /metrics` → `_metrics_page`)。
     *
     * 数据源是 `stats_daily`(按天聚合,D20/D21);TTFT / TPS / 缓存命中率**一律
     * 从原料现算**。
     *
     * ⚠️ v4 的 `stats_daily` **没有凭据维度**,所以「端点」这一层退化成真实
     * 模型本身 —— 页面按 deployment 展示时不会凭空多出一行。
     */
    async getMetrics(days?: number): Promise<MetricsSnapshot> {
      const span = Math.max(1, Math.min(365, Math.trunc(Number(days ?? 7))));
      const fromDay = dayAdd(todayLocal(), -(span - 1));
      const rows = ctx.db.statsDaily.range(fromDay, todayLocal());
      const perModel = new Map<string, {
        requests: number; fails: number; prompt: number; completion: number; cached: number;
        latencySum: number; ttftSum: number; ttftReq: number;
      }>();
      for (const r of rows) {
        const mid = `${r.provider}/${r.model}`;
        const cur = perModel.get(mid) ?? {
          requests: 0, fails: 0, prompt: 0, completion: 0, cached: 0,
          latencySum: 0, ttftSum: 0, ttftReq: 0,
        };
        cur.requests += r.requests;
        cur.fails += r.fails;
        cur.prompt += r.prompt_tokens;
        cur.completion += r.completion_tokens;
        cur.cached += r.cached_tokens;
        cur.latencySum += r.latency_sum_ms;
        cur.ttftSum += r.ttft_sum_ms;
        cur.ttftReq += r.ttft_requests;
        perModel.set(mid, cur);
      }
      const rowOf = (a: {
        requests: number; fails: number; prompt: number; completion: number; cached: number;
        latencySum: number; ttftSum: number; ttftReq: number;
      }) => {
        // 按天聚合的 tps 用「平均请求」口径:平均耗时 = latencySum/requests,
        // 平均首字节 = ttftSum/ttftReq(只对流式请求求均值,非流式不参与)。
        // 把三个均值喂给同一个 tps 计算函数,与逐请求/引擎侧完全同源,
        // 避免面板按天那一列和「最近请求」那一列出现两套公式。
        const avgLatencyMs = a.requests > 0 ? a.latencySum / a.requests : 0;
        const avgTtftMs = a.ttftReq > 0 ? a.ttftSum / a.ttftReq : null;
        const avgTps = computeTps({
          completionTokens: a.completion,
          latencyMs: avgLatencyMs,
          ttftMs: avgTtftMs,
        });
        return {
          requests: a.requests,
          fails: a.fails,
          // ⚠️ total = prompt + completion(cached 是 prompt 子集,不双计)
          total: a.prompt + a.completion,
          prompt_tokens: a.prompt,
          completion_tokens: a.completion,
          cached_tokens: a.cached,
          cache_hit: a.cached,
          cache_miss: Math.max(0, a.prompt - a.cached),
          cache_hit_rate: a.prompt > 0 ? Math.round((a.cached / a.prompt) * 1e4) / 1e4 : null,
          avg_ttft_ms: a.ttftReq > 0 ? round1(a.ttftSum / a.ttftReq) : null,
          avg_tps: avgTps,
          latency_day: null,
        };
      };
      const models = [...perModel.entries()]
        .sort((a, b) => b[1].requests - a[1].requests)
        .map(([mid, agg]) => {
          const row = rowOf(agg);
          return {
            model: mid,
            overall: row,
            buckets: [row],
            deployments: [{
              deployment: mid,
              deployment_id: mid,
              overall: row,
              buckets: [row],
            }],
          };
        });
      return {
        enabled: true,
        generated_at: new Date().toISOString(),
        uptime_s: Math.round((Date.now() - ctx.startedAtMs) / 1000),
        source: "stats_daily",
        models,
      };
    },

    async getRecentRequests(limit?: number): Promise<RecentRequest[]> {
      const n = limit === undefined ? recentLimit() : Math.min(500, Math.max(1, Math.trunc(Number(limit))));
      return toRecentRequests(n);
    },

    // (ttftOffState / setTtftOffManual 两个方法已随 fast-due-first 策略于
    //  2026-12-12 移除 —— 用户定案删策略即删开关。)

    /**
     * 某 DSH 会话**当前请求**的真实模型(输入框内徽标用)。
     *
     * 两段取数,对应两种真实状态:
     *
     * 1. **在途**(`ctx.ledger.detail()` 里租约的 `sessionId` 命中)→ 这就是
     *    「当前这次请求正在用谁」,是账本里的**精确值**,不是推断。租约在
     *    `router.commit` 时建立、`router.finish` 时释放,窗口恰好等于请求时长。
     * 2. **空闲** → 会话亲和 pin(`router.pins`)指向的端点;再拿选中的模型去
     *    `scheduler.chain()` 把 `endpointId` 翻回「哪台真实模型」。pin 只在
     *    **仍在候选链里**时才算数(规则改过之后旧 pin 可能指向已下线的成员)。
     *
     * 数据源一律是**内存账本 / 路由表**,不是 JSONL 明细日志 —— 后者在
     * 「不记录日志」档位下完全不写(用户定案 `off` = 明细全停写),拿它当数据源
     * 会让徽标在用户关掉日志后凭空消失。
     *
     * ⚠️ 都查不到就返回 `null`(新会话没跑过 / 规则全变 / 后端未就绪)→ 界面
     * **什么都不画**。编一个「上次是 X」比如实空着更糟 —— 上一版就是那么做的,
     * 用户看到的因此永远是过去式(2026-11-01 定案改掉)。
     */
    async getSessionCurrentRoute(
      sessionId: string,
      model?: string,
    ): Promise<SessionCurrentRoute | null> {
      const wanted = String(sessionId ?? "");
      if (wanted === "") return null;

      const routeOf = (
        realModelId: string,
        logical: string | null,
        inFlight: boolean,
      ): SessionCurrentRoute => {
        const slash = realModelId.indexOf("/");
        const provider = slash > 0 ? realModelId.slice(0, slash) : "";
        const modelId = slash > 0 ? realModelId.slice(slash + 1) : realModelId;
        // 展示名以库为准;查询异常不该把整个徽标弄没,降级成 null。
        let displayName: string | null = null;
        try {
          displayName = ctx.db.realModel.get(provider, modelId)?.name ?? null;
        } catch {
          displayName = null;
        }

        // 逻辑模型的人话名(`logical_model.display_name`,用户自填的那一列):
        // - 库里有 → 用它(如「快速档」之于 `fast`);
        // - 库里没有 / 空串 / 查询异常 → **回退成逻辑名本身**,不留 null ——
        //   徽标的语义是「这格写的是人话,不是键」,裸 `is_logical` 已经把
        //   「有一条逻辑链」这件事说清楚了,缺的只是名字。而「查不到就不画」
        //   归 `getSessionCurrentRoute` 返回 null 那一层管,不在这里。
        let logicalLabel: string | null = null;
        if (logical !== null && logical !== "") {
          try {
            logicalLabel = (ctx.db.logicalModel.get(logical)?.display_name ?? "").trim();
          } catch {
            logicalLabel = null;
          }
          logicalLabel = logicalLabel === "" ? logical : logicalLabel;
        }

        // provider 的人话名:唯一的 provider id → 人话映射(在 core 里);
        // **未知 provider 原样保留 id,绝不编名** —— 内部扫描出来的渠道没有名字,
        // 编一个好听的出来就是界面在撒谎。
        const providerLabel = provider === "" ? null : providerDisplayName(provider);

        return {
          logical_model: logical === "" ? null : logical,
          logical_display_name: logicalLabel,
          real_model_id: realModelId,
          provider,
          model: modelId,
          display_name: displayName === "" ? null : displayName,
          provider_display_name: providerLabel,
          is_logical: logical !== null && logical !== "" && logical !== realModelId,
          in_flight: inFlight,
        };
      };

      // 1) 在途请求优先 —— 「当前请求」的字面含义。
      const lease = ctx.ledger.detail().find((row) => row.sessionId === wanted);
      if (lease !== undefined) {
        return routeOf(lease.realModelId, lease.logicalModel, true);
      }

      // 2) 空闲:亲和 pin → 候选链里的那台成员。
      const selected = String(model ?? "");
      if (selected === "") return null;
      const pinned = ctx.router.pins.get(wanted);
      if (pinned === null) return null;
      let chain: ReturnType<typeof ctx.scheduler.chain>;
      try {
        chain = ctx.scheduler.chain(selected);
      } catch {
        // 未知模型 / 调度器异常 → 查不到,不画。
        return null;
      }
      const hit = chain.find((item) => item.endpoint.endpointId === pinned);
      if (hit === undefined) return null;
      return routeOf(`${hit.endpoint.provider}/${hit.endpoint.model}`, selected, false);
    },

    async getUsageSummary(): Promise<UsageHistory> {
      // 旧面板方法保留:直接转发用量聚合的轻量视图。
      return methods.getUsageHistory("all", "day", "model");
    },

    async getRequestLogStatus(): Promise<RequestLogStatus> {
      return methods.getRequestLog();
    },

    async listProviders(): Promise<ProviderState[]> {
      return providers();
    },

    async setAccountEnabled(providerId: string, index: number, enabled: boolean): Promise<void> {
      const accounts = ctx.registry.listAccounts(String(providerId ?? ""));
      const account = accounts[Number(index)];
      if (!account) return;
      // 唯一写口:缓存 + 落库(重启后仍然记得「这个账号被停用了」)。
      ctx.setAccountEnabled(account.credentialRef, Boolean(enabled));
    },

    async getSettings(): Promise<SettingsRead> {
      const sections: Record<string, Record<string, string>> = {};
      const values: Record<string, string> = {}; // client / 行配置页用的扁平视图,与 sections 同源。
      // 一次性把 setting 表读进 Map —— 之前每个 spec 单独 get() 是 40+ 次 SQL。
      // 用户 m02265/m02331 定案:批量读,语义不变(缺键照样播种)。
      const existing = new Map(ctx.db.setting.entries("").map((row) => [row.k, row.v]));
      // 网关模式迁移（用户 2026-12-25 定案）：旧复选框 gateway.dsh_via_port
      // 换成三值 gateway.mode。缺 gateway.mode 时按旧键推导一次并写回：
      // "0" → external；"1"/缺键 → all（不破坏旧用户行为）。旧键本身保留在库里
      // 无妨（不再被 SETTING_FIELDS 投影，也不再被运行时读取），读路径兼容见
      // src/gateway-port-server.ts 的 parseGatewayMode。
      if (!existing.has("gateway.mode")) {
        const legacyViaPort = existing.get("gateway.dsh_via_port");
        const migrated = legacyViaPort === "0" ? "external" : "all";
        ctx.db.setting.set("gateway.mode", migrated);
        existing.set("gateway.mode", migrated);
      }
      for (const spec of SETTING_FIELDS) {
        let value = existing.get(spec.key) ?? null;
        if (value === null || value === "") {
          // 缺失就**播种**并把实际生效值回显(不是零)。
          //
          // ⚠️ `scheduler.rules_p<priority>` 的播种值是核心层那份 `CONFIG_DEFAULTS`
          // 按档位分好的数组 —— 以前这里跳过它、回显空串,于是设置页显示
          // 「一条规则都没有」,而引擎实际按默认规则跑。用户改了其中一条再保存,
          // 等于把其余几条一起抹掉。2026-10-22 拆 5 键后每个档位键单独播种。
          const seed =
            spec.key.startsWith("scheduler.rules_p")
              ? rulesDefaultsJson(Number(spec.key.slice("scheduler.rules_p".length)))
              : spec.key === "scheduler.cooldown_overrides"
                ? cooldownDefaultsJson()
                : spec.key === "scheduler.window_profiles"
                  ? windowProfilesDefaultsJson()
                  : spec.def;
          ctx.db.setting.set(spec.key, seed);
          value = seed;
        }
        // 段名默认按键前缀推导,`section` 可覆盖(`real.wait_budget_s`
        // 摆在 retry 段,见 SETTING_FIELDS 那条注释)。
        const dot = spec.key.indexOf(".");
        const section = spec.section ?? (dot > 0 ? spec.key.slice(0, dot) : spec.key);
        const group = sections[section] ?? (sections[section] = {});
        group[spec.key] = value;
        values[spec.key] = value;
      }
      // SenseNova「是否登录」开关（2026-12-21 用户定案）：渠道页开关经 getSettings 读，
      // 这里顺带把库里的值同步进 `SENSENOVA_LOGIN_STATE.frozen`（含刚播种的缺省值）。
      // 用刚读进 values 的值（不重新 get：getSettings 必须保持一次性读表）。
      syncSensenovaLoginFrozen(values[SENSENOVA_LOGIN_ENABLED_SETTING]);
      const masterKey = ctx.keyProvider.getKey() ?? null;
      const specs: SettingSpec[] = SETTING_FIELDS.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        ...(f.min === undefined ? {} : { min: f.min }),
        ...(f.max === undefined ? {} : { max: f.max }),
        ...(f.section === undefined ? {} : { section: f.section }),
        ...(f.options === undefined ? {} : { options: f.options.map((o) => ({ ...o })) }),
        ...(f.suggestions === undefined ? {} : { suggestions: f.suggestions.map((o) => ({ ...o })) }),
        ...(f.many === undefined ? {} : { many: f.many }),
        ...(f.help === undefined ? {} : { help: f.help }),
        ...(f.hidden === undefined || !f.hidden ? {} : { hidden: f.hidden }),
      }));
      return {
        sections,
        values,
        specs,
        master_key: masterKey,
        master_key_note: masterKey ? null : "未设置 ONE_API_KEY:当前无鉴权",
        // 图片压缩引擎状态（用户 2026-12-01 定案）：宿主没给 jimp 时页面必须
        // 显示「不可用，图片将原样发送」，否则这个降级只存在于日志里。
        // 有界等待（缺省 300ms）+ 进程级缓存：探测没赶上就先不返回状态，
        // 后台继续跑，下次打开设置页即可看到 —— 绝不拖慢首屏。
        image_engine: await settleImageEngineStatus(),
      };
    },

    /**
     * 写设置 —— **逐项按规格校验**(`_settings_save` 同款):
     * 未知键拒绝、越界拒绝、JSON 形状不合法拒绝。
     *
     * ⚠️ 为什么必须**先验再落库**:所有这些都是「存进去也不生效」的形状 ——
     * 越界的刷新间隔被运行期夹回默认、坏 JSON 被引擎整段回落、`times` 规则
     * 没有 `model` 永远命中不了任何端点。用户改了半天发现「没生效」,就是一个
     * 静默死开关;保存时报错才能让他当场知道。
     */
    async saveSettings(payload: Record<string, unknown>): Promise<ApiResult> {
      const result = validateSettingWrites(SETTING_FIELDS, payload);
      if ("error" in result) return { ok: false, message: result.error };
      const { writes } = result;

      for (const w of writes) ctx.db.setting.set(w.key, w.value);
      // SenseNova「是否登录」开关：写库后立即同步进程内冻结态（不等重启）。
      if (writes.some((w) => w.key === SENSENOVA_LOGIN_ENABLED_SETTING)) {
        applySensenovaLoginSetting(ctx);
      }
      try {
        ctx.scheduler.invalidate(); // 规则/退避改了要让调度器下次重新读配置
      } catch {
        /* 缓存失效失败不影响保存结果 */
      }
      // scheduler.rules_p<priority> 是注册表快照的一部分(引擎按 registry.listSchedulerRules
      // 之外还会读 setting,但 dsh-plugin / 面板读数走注册表),换快照保持一致。
      if (writes.some((w) => w.key.startsWith("scheduler.rules") || w.key === "scheduler.window_profiles")) {
        ctx.syncRegistry();
      }
      const changed = writes.map((w) => w.key);
      return {
        ok: true,
        message: changed.length > 0 ? `已保存 ${changed.length} 项设置` : "没有需要保存的设置",
        changed,
      };
    },

    /**
     * Bot 配置读取（用户 m02265/m02331 定案：bot.* 键独立存 bot_setting 表）。
     * 与 getSettings 同语义：批量读一次、缺键播种默认值并回显、spec 同形状。
     */
    async getBotSettings(): Promise<BotSettingsRead> {
      const sections: Record<string, Record<string, string>> = {};
      const values: Record<string, string> = {}; // client / 行配置页用的扁平视图。
      const existing = new Map(ctx.db.botSetting.entries("").map((row) => [row.k, row.v]));
      for (const spec of BOT_SETTING_FIELDS) {
        let value = existing.get(spec.key) ?? null;
        if (value === null || value === "") {
          ctx.db.botSetting.set(spec.key, spec.def);
          value = spec.def;
        }
        // 段名取**前两段**（bot.channel / bot.mhy / bot.tier / bot.wakeup）。
        // 历史 bug：这里曾按第一个点截断，全部落进单一段 "bot"，而设置页按
        // bot.channel 等段名读值 → 所有 Bot 字段显示为空（用户 m01738 截图）。
        const parts = spec.key.split(".");
        const section = spec.section ?? (parts.length > 1 ? `${parts[0]}.${parts[1]}` : spec.key);
        const group = sections[section] ?? (sections[section] = {});
        group[spec.key] = value;
        values[spec.key] = value;
      }
      const specs: SettingSpec[] = BOT_SETTING_FIELDS.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        ...(f.min === undefined ? {} : { min: f.min }),
        ...(f.max === undefined ? {} : { max: f.max }),
        ...(f.section === undefined ? {} : { section: f.section }),
        ...(f.options === undefined ? {} : { options: f.options.map((o) => ({ ...o })) }),
        ...(f.suggestions === undefined ? {} : { suggestions: f.suggestions.map((o) => ({ ...o })) }),
      }));
      // bot_identity 昵称投影（用户 2026-12-02 23:24 定案）：主人 + 通知目标
      // 的 openid 一律显示昵称（本地缓存，零网络）；拿不到回落短标识。
      const identities = enrichBotIdentities(values);
      // Markdown 长图字体状态（用户 2026-12-06 m25767 定案：「字体路径也做设置项」）：
      // 两个设置项 + 用户字体目录合成一份状态给页面（填的路径能不能用、目录里有哪些
      // 候选字体）。**空 = 自动**，沿用 runtime 现有查找，不改既有语义。
      const mdFont = mdFontStatus(values["bot.md.font.regular"] ?? "", values["bot.md.font.bold"] ?? "");
      return { sections, values, specs, ...identities, mdFont };
    },

    /** Bot 配置写入 —— 复用 saveSettings 的整段校验,只把入库 repo 换成 botSetting。 */
    async saveBotSettings(payload: Record<string, unknown>): Promise<ApiResult> {
      const result = validateSettingWrites(BOT_SETTING_FIELDS, payload);
      if ("error" in result) return { ok: false, message: result.error };
      const { writes } = result;
      for (const w of writes) {
        // 字体路径：入库前把 `~` 展开成绝对路径（用户 2026-12-06 m25767 定案：
        // 字体路径也做设置项）。runtime 侧直接拿绝对路径用，不必再处理 `~`。
        ctx.db.botSetting.set(w.key, normalizeFontSettingValue(w.key, w.value));
      }
      const changed = writes.map((w) => w.key);
      return {
        ok: true,
        message: changed.length > 0 ? `已保存 ${changed.length} 项 Bot 配置` : "没有需要保存的 Bot 配置",
        changed,
      };
    },

    /**
     * 绑定表读取（用户 2026-11-27/29 定案：bot-bindings.json 为唯一真源）。
     * 解析/校验全走宿主注入的 botBindings（即 src/bot-bindings.ts 的 loadBindings），
     * 面板数据层不碰 fs，也不写 bot_setting —— 避免第二真源。
     */
    async getBotBindings(): Promise<BotBindingsRead> {
      if (!ctx.botBindings) {
        return { bindings: [], errors: ["绑定表能力不可用：宿主未注入 botBindings"] };
      }
      const loaded = ctx.botBindings.load();
      // bot_identity 昵称投影（用户 2026-12-02 23:24 定案）：route 前缀
      // private:/group: 解析出 kind+openid，查本地缓存出 label；永不显示完整 openid。
      const bindings = loaded.bindings.map((b) => {
        const [kindRaw, openid] = b.route.split(":");
        const kind: IdentityKind | undefined =
          kindRaw === "private" || kindRaw === "group" ? kindRaw : undefined;
        if (kind === undefined || !openid) return b;
        const row = ctx.db.botIdentity.get(kind, openid) as IdentityRowLike | undefined;
        return {
          ...b,
          target_kind: kind,
          target_nickname: row?.nickname ?? null,
          target_label: targetLabelOf(row),
        };
      });
      // 用户 m07761 定案：路径不出现在设置页，面板方法不把 file 发给前端。
      return { bindings, errors: loaded.errors };
    },

    /** 整份写回绑定表 —— 服务端复用 src/bot-bindings.ts 的 normalizeBinding 校验。 */
    async saveBotBindings(bindings: unknown[]): Promise<ApiResult> {
      if (!ctx.botBindings) {
        return { ok: false, message: "绑定表能力不可用：宿主未注入 botBindings" };
      }
      const result = ctx.botBindings.save(Array.isArray(bindings) ? bindings : []);
      return result.errors?.length
        ? { ok: false, message: result.message, errors: result.errors }
        : { ok: result.ok, message: result.message };
    },

    /** 会话搜索（标题/ID 子串）—— 绑定编辑时的会话选择器。 */
    async searchBotSessions(query: string, limit?: number): Promise<Array<{ id: string; title: string; workspace: string }>> {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.searchSessions(query, limit);
    },

    /**
     * 刷新昵称（用户 2026-12-02 23:24 定案）：设置页「刷新昵称」按钮的唯一后端
     * 入口。宿主（bot-channel 行注入 IdentityStore）强制回查 bot_identity 全表，
     * 忽略 TTL、no_friend 也重试一次；通道行没加载时回退 {ok:false,0,0}，不抛错。
     * 失败细节只在宿主 warn 日志里，不把上游错误原文丢给前端。
     */
    async refreshBotIdentities(): Promise<BotIdentityRefreshResult> {
      if (!ctx.botIdentityRefresh) return { ok: false, refreshed: 0, failed: 0, error: "通道未接入（bot-channel 行未加载）" };
      return ctx.botIdentityRefresh();
    },

    /**
     * SL 好友/群列表（用户 m08493 定案：前端面板选择通知目标/绑定路由用）。
     * 宿主注入 botTargets 调 OneBot get_friend_list / get_group_list；
     * 连接不可用/调用失败返回 connected=false + error，不抛给 IPC 层。
     */
    async listBotTargets(): Promise<BotTargetList> {
      if (!ctx.botTargets) {
        return { friends: [], groups: [], connected: false, qq: null, error: "SL 列表能力不可用：宿主未注入 botTargets" };
      }
      try {
        return await ctx.botTargets.list();
      } catch (err) {
        return { friends: [], groups: [], connected: false, qq: null, error: String(err) };
      }
    },

    /**
     * 一键创建 DSH 会话并只绑定当前 route。位置校验与真实 ID 由宿主负责；
     * 绑定失败时保留真实 sessionId，避免用户重复创建。
     */
    async createAndBindBotSession(a: BotSessionCreateArgs & { binding: unknown; route?: string }): Promise<BotSessionCreateResult> {
      if (!ctx.botBindings) return { ok: false, error: "绑定能力不可用：宿主未注入 botBindings" };
      return ctx.botBindings.createAndBindSession(a);
    },

    /** 只重试绑定已创建会话；不创建新会话，避免重复产生 DSH session。 */
    async bindBotSession(a: { sessionId: string; binding: unknown; route?: string }): Promise<BotSessionCreateResult> {
      if (!ctx.botBindings) return { ok: false, error: "绑定能力不可用：宿主未注入 botBindings" };
      return ctx.botBindings.bindSession(a);
    },

    /** 真实 DSH 工作区列表（workspaceRegistry.list() 投影；一键创建选位置用）。 */
    async listBotWorkspaces(): Promise<BotWorkspaceEntry[]> {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.listWorkspaces();
    },

    /** 文件库列表（人设/音频/提示词；~/.as-one/{personas,audio,prompts}）。 */
    async listBotFiles(kind: "persona" | "audio" | "prompt"): Promise<Array<{ name: string; sizeBytes: number; mtimeMs: number }>> {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.listFiles(kind);
    },

    /** 导入文件（同名不覆盖、扩展名白名单校验；错误以 ApiResult 回前端）。 */
    async importBotFile(kind: "persona" | "audio" | "prompt", name: string, contentBase64: string): Promise<ApiResult> {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.importFile(kind, name, contentBase64);
      return r.ok ? { ok: true, message: `已导入「${r.name ?? name}」` } : { ok: false, message: r.message };
    },

    /** 重命名库内文件并同步绑定引用。 */
    async renameBotFile(kind: "persona" | "audio" | "prompt", oldName: string, newName: string): Promise<ApiResult> {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.renameFile(kind, oldName, newName);
      return r.ok ? { ok: true, message: `已重命名为「${newName}」` } : { ok: false, message: r.message };
    },

    /** 删除库内文件（绑定引用 + 全局 bot.persona.path / bot.chime.sound.* 引用保护）。 */
    async deleteBotFile(kind: "persona" | "audio" | "prompt", name: string): Promise<ApiResult> {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.deleteFile(kind, name);
      return r.ok ? { ok: true, message: `已删除「${name}」` } : { ok: false, message: r.message };
    },

    /** 读取人设文本（编辑器回填；kind 传了就在该种类内查找，避免同名歧义）。 */
    async readBotFileText(name: string, kind?: "persona" | "audio" | "prompt"): Promise<{ name: string; text: string } | null> {
      if (!ctx.botBindings) return null;
      return ctx.botBindings.readFileText(name, kind);
    },

    /**
     * 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
     * 桌面应用 origin 是 dsh-app://app/，根相对路径 `/as-one/chime/sounds/...`
     * 在该协议下不转发 webServer 路由，浏览器直接 new Audio(url) 必然
     * MEDIA_ERR_SRC_NOT_SUPPORTED。改走面板 API 取字节，前端 new Blob 播放。
     *
     * builtin/external 解析、防穿越与 8 MiB 上限全部在 chime-asset.ts（纯函数
     * + deps 注入，可单测）；本方法只做装配。
     */
    async readChimeAsset(arg: { kind: "builtin" | "external"; value: string }): Promise<ChimeAssetRead> {
      return readChimeAsset(arg);
    },

    /**
     * QQ 自定义菜单 / 指令面板**只读状态**（用户 m21111 / m21115 定案：as-one 移除
     * 写能力）。只回历史开关值与绑定条数，不发任何网络请求。
     * 通道未接入（宿主没注入）时如实返回 ok:false，不假成功。
     */
    async commandPanelState(): Promise<CommandPanelStateRead> {
      if (!ctx.commandPanel) {
        return { ok: false, error: "当前通道未接入 QQ 菜单读取（通道行未加载）" };
      }
      try {
        const s = ctx.commandPanel.state();
        return { ok: true, enabled: s.enabled, bindings: s.bindings };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },

    /**
     * **读取** QQ 当前自定义菜单与各 scope 指令面板（用户 m21111 定案：只读）。
     *
     * 方法名沿用历史的 `syncCommandPanel`（改名牵动面板方法集合，属 Ask first），
     * 但语义变为只发 GET（GET /v2/menu + GET /v2/panels?scope=），不再写任何东西。
     * 失败（含未配置凭据、通道不支持读）如实回 ok:false + error，前端不假成功。
     */
    async syncCommandPanel(): Promise<CommandPanelRead> {
      if (!ctx.commandPanel) {
        return { ok: false, error: "当前通道未接入 QQ 菜单读取（通道行未加载）" };
      }
      try {
        return await ctx.commandPanel.read();
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },

    /**
     * 自动签到名单（用户 2026-12-01 定案 batch5 §C2）：只读展示，不触发上游请求。
     *
     * 真源 `bot.mhy.signin.ltuids`（bot_setting，JSON 数组）；昵称/游戏 UID 从 yunzai
     * 插件最近一次 `sign-all-last.json` 补（有则显示、无则不显示）。该文件在
     * `<bot.mhy.yunzai.dir>/plugins/xiaoyao-cvs-plugin/data/` 下，读不到只回 error，
     * ltuids 仍照常返回 —— 页面不能因为结果文件缺失就整块空白。
     */
    async getBotSigninAccounts(): Promise<BotSigninAccountsRead> {
      const read = (key: string): string => {
        try {
          return String(ctx.db.botSetting.get(key)?.v ?? "").trim();
        } catch {
          return "";
        }
      };
      const yunzaiDir = read("bot.mhy.yunzai.dir") || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const resultFile = join(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
      // 名单真源（用户 2026-12-02 定案）：数据文件优先；文件缺失时回退 bot_setting
      // （迁移期兼容，旧配置不丢）。
      const ltuids = readSigninLtuidsFromFile(yunzaiDir) ?? parseSigninLtuids(read("bot.mhy.signin.ltuids"));
      let raw: unknown = null;
      let error: string | undefined;
      try {
        raw = JSON.parse(readFileSync(resultFile, "utf8")) as unknown;
      } catch {
        // 文件不存在 / 损坏：只记 error，名单照常展示。
        error = "未读到最近一次的签到结果（sign-all-last.json）；只显示名单，不显示昵称与游戏 UID";
      }
      const built = buildSigninAccounts(ltuids, raw);
      return error === undefined ? built : { ...built, error };
    },

    /**
     * 候选账号全量列表（用户 m17060 / task-37）：在已展示的签到名单之上，
     * 从 yunzai 的 Users/MysUsers 表补出所有可选 ltuid，并标出 enabled。
     * 库/结果文件缺失只回 error，不抛断、不影响已有名单。
     */
    async getBotSigninCandidateAccounts(): Promise<BotSigninCandidateAccountsRead> {
      const read = (key: string): string => {
        try {
          return String(ctx.db.botSetting.get(key)?.v ?? "").trim();
        } catch {
          return "";
        }
      };
      const yunzaiDir = read("bot.mhy.yunzai.dir") || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const ltuids = readSigninLtuidsFromFile(yunzaiDir) ?? parseSigninLtuids(read("bot.mhy.signin.ltuids"));
      const enabledSet = new Set(ltuids);

      const resultFile = join(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
      let raw: unknown = null;
      try {
        raw = JSON.parse(readFileSync(resultFile, "utf8")) as unknown;
      } catch {
        /* 结果文件缺失只影响昵称/游戏补齐 */
      }
      const resultInfo = buildSigninAccounts(ltuids, raw);
      const enriched = new Map<string, { nick: string | null; games: Array<{ game: string; uid: string }> }>();
      for (const a of resultInfo.accounts) enriched.set(a.ltuid, { nick: a.nick, games: a.games });

      // 先列候选库全量，再按白名单标 enabled；库读不到时仍返回白名单账号。
      const candidates = listSigninCandidates(yunzaiDir);
      const accounts: BotSigninCandidateAccountView[] = [];
      const seen = new Set<string>();
      const push = (a: {
        ltuid: string;
        qq: string | null;
        nick: string | null;
        hasCk: boolean;
        games: Array<{ game: string; uid: string }>;
      }): void => {
        if (seen.has(a.ltuid)) return;
        seen.add(a.ltuid);
        const hint = enriched.get(a.ltuid);
        accounts.push({
          ...a,
          nick: hint?.nick || a.nick,
          games: hint?.games?.length ? hint.games : a.games,
          enabled: enabledSet.has(a.ltuid),
        });
      };
      for (const a of candidates.accounts) push(a);
      // 白名单里但库里没有的 ltuid 也保留，避免设置页看不到已选账号。
      for (const ltuid of ltuids) {
        push({ ltuid, qq: null, nick: null, hasCk: false, games: [] });
      }
      const error = candidates.error;
      return { accounts, ltuids: [...ltuids], resultTime: resultInfo.resultTime, error };
    },

    async saveSigninLtuids(ltuids: string[]): Promise<ApiResult> {
      const yunzaiDir = String(ctx.db.botSetting.get("bot.mhy.yunzai.dir")?.v ?? "").trim()
        || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const file = join(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
      try {
        const dir = join(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data");
        if (!existsSync(dir)) mkdirSync(dir, { recursive: true });
        writeFileSync(file, JSON.stringify(ltuids, null, 2), "utf8");
        return { ok: true, message: `签到名单已保存（${ltuids.length} 个账号）` };
      } catch (err) {
        return { ok: false, message: `签到名单保存失败：${err instanceof Error ? err.message : String(err)}` };
      }
    },

    async deleteSigninAccount(ltuid: string): Promise<ApiResult> {
      // 权限提示（用户 m17546 定案 / task-57）：这是写用户外部数据库（yunzai
      // data/db/data.db）的不可逆操作——MysUsers 登录 CK 一并删除；前端在
      // 「删除账号」按钮上已做二次确认，这里只如实返回结果，不吞异常。
      const yunzaiDir = String(ctx.db.botSetting.get("bot.mhy.yunzai.dir")?.v ?? "").trim()
        || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const r = deleteSigninAccount(yunzaiDir, ltuid);
      return { ok: r.ok, message: r.message };
    },

    async getRequestLog(): Promise<RequestLogStatus> {
      // 请求日志状态(`_request_log_status`)对齐:
      // enabled 只看 setting 是否就是 "1";content_mode 默认 "off";path 恒为
      // logs 目录;size_bytes = **全部**匹配文件求和(清理口径同源:保留天数
      // 可到 365,不再截最近 30 个,免得展示与清理打架);counters 是 stats_daily 规模。
      const rawEnabled = ctx.db.setting.get("request_log.enabled")?.v ?? "1";
      const rawMode = ctx.db.setting.get("request_log.content_mode")?.v;
      const mode = parseContentMode(rawMode, "off");
      // 滚动清理参数(用户 2026-12-25 定案):与 core/request-log/retention.ts
      // 同一份解析(缺失/非法 → 默认 5 天 / 16MB)。
      const retentionDays = parseRetentionDays(ctx.db.setting.get("request_log.retention_days")?.v);
      const maxTotalMb = parseMaxTotalMb(ctx.db.setting.get("request_log.max_total_mb")?.v);
      const logsDir = join(ctx.dataDir, "logs");
      let logFiles: string[] = [];
      try {
        logFiles = readdirSync(logsDir).filter((f) => /^requests-\d{8}\.jsonl$/.test(f)).sort();
      } catch {
        // logs 目录尚不存在(files 空,path 照常返回)
      }
      let sizeBytes = 0;
      let written = 0;
      for (const f of logFiles) {
        try {
          sizeBytes += statSync(join(logsDir, f)).size;
          written += countJsonlLines(join(logsDir, f));
        } catch {
          // 文件在 stat 之后被轮转/删除:跳过(宁可少报也不抛)
        }
      }
      const counters = ctx.db.statsDaily.counters(dayKey(Date.now() - 86_400_000));
      return {
        enabled: rawEnabled === "1",
        content_mode: mode,
        // 逐字对齐既有的中文说明。
        content_modes: REQUEST_LOG_CONTENT_MODES,
        path: logsDir,
        size_bytes: sizeBytes,
        // 滚动清理参数(卡片输入即 setRequestLog 立即生效)。
        retention_days: retentionDays,
        max_total_mb: maxTotalMb,
        // `written` = 日志文件里真实的**条目数**(D20:逐请求明细不入库,
        // 库里只有按天聚合的 stats_daily —— 「已写几条」只能从文件数)。
        // `log_files` 一并给出文件名,便于核对「大小与条数对不对得上」。
        counters: { ...counters, written },
        log_files: logFiles,
        last_error: null,
      };
    },

    async setRequestLog(patch: {
      enabled?: boolean;
      content_mode?: RequestLogContentMode;
      retention_days?: number;
      max_total_mb?: number;
    }): Promise<ApiResult> {
      // 请求日志设置(`_request_log_set`)对齐:
      // 白名单与 core 的 CONTENT_MODES 同源(新增 metadata 档后不再在面板另抄一份,
      // 否则两处漂移会出现「面板放行、引擎回退 structure」的假成功)。
      // enabled bool → "1"/"0"。
      const mode = patch?.content_mode;
      if (mode !== undefined) {
        const text = String(mode);
        if (!CONTENT_MODES.includes(text as (typeof CONTENT_MODES)[number])) {
          return {
            ok: false,
            message: `content_mode 只能是 ${CONTENT_MODES.join("/")},收到:'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`,
          };
        }
        ctx.db.setting.set("request_log.content_mode", text);
      }
      if (patch?.enabled !== undefined) {
        ctx.db.setting.set("request_log.enabled", patch.enabled ? "1" : "0");
      }
      // 滚动清理参数(用户 2026-12-25 定案):整数校验 + 区间,非法值拒绝提交
      // (不落库),与设置页草稿保存的口径一致。
      let retentionTouched = false;
      if (patch?.retention_days !== undefined) {
        const days = Number(patch.retention_days);
        if (!Number.isInteger(days) || days < 1 || days > 365) {
          return { ok: false, message: `retention_days 必须是 1-365 的整数,收到:${patch.retention_days}` };
        }
        ctx.db.setting.set("request_log.retention_days", String(days));
        retentionTouched = true;
      }
      if (patch?.max_total_mb !== undefined) {
        const mb = Number(patch.max_total_mb);
        if (!Number.isFinite(mb) || mb < 1 || mb > 4096) {
          return { ok: false, message: `max_total_mb 必须是 1-4096 的数字,收到:${patch.max_total_mb}` };
        }
        ctx.db.setting.set("request_log.max_total_mb", String(mb));
        retentionTouched = true;
      }
      // 保存后立即触发一次清理(绕过节流):用户刚改了保留策略,不该等 60s。
      if (retentionTouched) pruneRequestLogsNow();
      return {
        ok: true,
        enabled: (ctx.db.setting.get("request_log.enabled")?.v ?? "1") === "1",
        content_mode: ctx.db.setting.get("request_log.content_mode")?.v ?? "off",
        message: "已保存请求日志设置",
      };
    },

    /**
     * SenseNova「刷新」—— 页面那个按钮以前只 `load()` 本地库(所以「刷了没反应」)。
     * 现在真干两件事(都是**不烧额度**的元数据/控制台接口):
     *   ① 上游模型目录:`token.sensenova.cn/v1/models`(API key 认证)→ 落 db.real_model;
     *   ② 积分池:清空冷却闸门重拉(JWT 过期且已存密码 → 串行免登录续期再拉)。
     */


    // ── SenseNova 登录与账号管理(/sensenova/login、/refetch-key、/accounts) ──


    // ── 数据目录 ────────────────────────────────────────────────────────────
    async getDataDir(): Promise<DataDirInfo> {
      const logsDir = join(ctx.dataDir, "logs");
      return {
        data_dir: ctx.dataDir,
        credentials_dir: ctx.dataDir,
        logs: existsSync(logsDir) ? logsDir : "",
        state: "ok",
      };
    }
  };

  return { methods };
}
