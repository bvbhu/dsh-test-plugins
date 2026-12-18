/**
 * 插件登录域（magpie auth.methods，Phase 1）—— 面板数据层。
 *
 * 只做**转调**：五个方法全部转发给 `ctx.pluginAuth`（宿主半的
 * src/plugin-login-host.ts 注入的窄槽），本文件不碰 IO、不持有状态 —— 与
 * botTargets/commandPanel 同款「宿主注入能力，面板只投影」的设计。
 * 宿主未注入时如实返回「能力不可用」，不抛错（面板路由 500 只会让人
 * 以为是服务坏了，明确的 ok:false 才能定位「插件半没接上」）。
 *
 * 命名风格对齐既有面板方法（sensenovaLogin 的动词后缀式）。
 */

import type {
  PluginCheckinResult,
  PluginLoginResult,
  PluginMethodsResult,
  PluginModelsResult,
  PluginReloadResult,
} from "@as-one/core/src/plugin-protocol/login.js";
import type { PanelContext } from "./context.js";

/** 「能力不可用」的统一文案（宿主半未注入 pluginAuth 槽时）。 */
const UNAVAILABLE =
  "插件登录能力不可用：宿主未注入 pluginAuth（插件行未加载或版本过旧）";

/**
 * 插件额度窗口（面板视图）。
 *
 * ⚠️ `used` 是**已用**百分比（0-100），不是剩余 —— 这是最容易搞反的语义：
 * magpie 契约里 `used: 42` 表示「已经用掉 42%」（host.js:4080-4131）。
 * null = 插件明确说「不知道」（此时只显示文字，别画一条假的进度条）。
 */
export interface PluginUsageWindow {
  name: string;
  used: number | null;
  amount?: number;
  limit?: number;
  unit?: string;
  /** ISO 串或毫秒时间戳（前端按本地时区渲染）。 */
  resetsAt?: string | number;
  models?: readonly string[];
}

/** 额度卡上的按钮（由 usage 带出；动作由 auth.action 执行）。 */
export interface PluginUsageAction {
  id: string;
  label: string;
  /** 插件给的确认文案（前端展示，不由前端编）。 */
  confirm?: string;
}

/**
 * pluginUsage 的返回。
 *
 * ⚠️ `ok` 只表示**这次调用本身**成不成功（钩子缺失 / 超时 / 插件抛错 → ok:false）；
 * 插件自己报的失败原因走 `error` + `signIn` 字段，窗口照样如实带回来 ——
 * 这样前端能同时显示「读到了哪些额度」和「为什么读不全」。
 */
export interface PluginUsageResult {
  ok: boolean;
  providerId?: string;
  windows?: PluginUsageWindow[];
  actions?: PluginUsageAction[];
  /** 插件自己报的失败原因（如「登录已失效」）。 */
  error?: string;
  /** 登录状态标记（expired = 需要重新登录）。 */
  signIn?: "expired" | "kept" | "renewed";
}

/** pluginAction 的返回：插件回一句话（可能是文件路径），前端只显示不自动打开。 */
export interface PluginActionResult {
  ok: boolean;
  providerId?: string;
  message?: string;
  error?: string;
}

/**
 * `pluginAccounts` 的返回（task-24，2026-12-14）：列某 provider 全部凭据账号。
 *
 * 为什么需要：trae-cn 实测事故里旧号 refresh token 被服务端吊销后，
 * `rows[0]` 口径永远选死行，整条渠道被堵死（pluginModels 0 模型 /
 * pluginUsage expired），面板完全看不见单号 —— 唯一出路是删行数据手术。
 * 这条 API 让「所有账号 + 状态」可见，UI 后续做「换用账号」入口。
 */
export interface PluginAccountsResult {
  ok: boolean;
  providerId?: string;
  error?: string;
  /** 凭据行（vault 排序即 `(provider, username)` 字典序）。 */
  accounts?: PluginAccountEntry[];
}

/** 单条账号清单项（**不含任何密钥字段**）。 */
export interface PluginAccountEntry {
  /** 凭据行 username（`pluginModels(providerId, account)` 的精确 identity）。 */
  username: string;
  /**
   * 账号状态：
   * - `ok`：可用；
   * - `expired`：插件探测 `signIn:"expired"`（确证死号，结论存在 raw 里）；
   * - `refresh_expired`：oauth 行 refresh token 过时（保守推断死号）。
   *     api 型不做这条推断 —— 它的 `expiresAt` 通常意味配额而非凭据，
   *     误判会把活号标成死号，正是本任务要消灭的形态。
   */
  status: "ok" | "expired" | "refresh_expired";
  /** 是否处于默认（rows[0]）口径的落点 —— 面板标「当前在用」。 */
  inUse: boolean;
  /** 凭据到期时刻（epoch 秒，null = 未知）。 */
  expiresAt: number | null;
}

export interface PluginAuthMethods {
  /** 列该插件的登录方法元数据（前端渲染登录表单）。 */
  pluginMethods(providerId: string): Promise<PluginMethodsResult>;
  /**
   * 开始登录；返回会话视图（含 url/instructions/要不要 code）。
   *
   * 「重新授权某个已有账号」（task-9，2026-12-18）：`inputs` 里带保留键
   * `__seat`（= 目标 credential username，如 `minimax#2`）时，宿主会**跳过
   * 账号判重、就地覆盖该座位**；不带则按身份/region 推断（同 region 匿名登录
   * 覆盖已有座位）。保留键由宿主剥离，插件永远看不到 —— 常量见
   * `core/plugin-protocol/login.ts` 的 `LOGIN_SEAT_INPUT_KEY`。
   */
  pluginLogin(
    providerId: string,
    methodIndex: number,
    inputs: Record<string, unknown>,
  ): Promise<PluginLoginResult>;
  /** 提交 code（method:"code" 流程）。 */
  pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult>;
  /** 取消登录会话（abort 在途插件调用）。 */
  pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
  /** 查询登录会话状态（2026-12-15）：面板轮询 polling 会话直到 success/failed。 */
  pluginLoginStatus(sessionId: string): Promise<PluginLoginResult>;
  /** 调 provider.models 列模型。可选账号参数（task-24）：传 secret/username 精确匹配，不传取第一条。 */
  pluginModels(providerId: string, account?: string): Promise<PluginModelsResult>;
  /** 调 auth.usage 取额度窗口与动作按钮（L2；面板链路，不是推理链路）。可选账号参数同上。 */
  pluginUsage(providerId: string, account?: string): Promise<PluginUsageResult>;
  /** 调 auth.action 执行额度卡上的动作（L3；只把插件回的 message 显示出来）。可选账号参数同上。 */
  pluginAction(
    providerId: string,
    actionId: string,
    account?: string,
  ): Promise<PluginActionResult>;
  /** 列该 provider 全部凭据账号 + 状态（task-24：死号不再隐身；只出 API，UI 后续）。 */
  pluginAccounts(providerId: string): Promise<PluginAccountsResult>;
  /** 重读 plugin.providers 并重载插件（不重启 DSH）。 */
  pluginReload(): Promise<PluginReloadResult>;
  /**
   * 调 auth.checkin（2026-12-14）—— 插件渠道的签到状态/领取。
   *
   * `claim=false` 只读（面板「已签/待签」）；`claim=true` 真领取。
   * 插件没有钩子时返回 `{ok:true, supported:false}`（**能力缺失，不是失败**）。
   * 可选账号参数（task-24）：传 secret/username 精确匹配，不传取第一条。
   */
  pluginCheckin(
    providerId: string,
    claim: boolean,
    account?: string,
  ): Promise<PluginCheckinResult>;
}

/** 建插件登录域：转发 ctx.pluginAuth；未注入时如实报「能力不可用」。 */
export function createPluginAuthDomain(ctx: PanelContext): { methods: PluginAuthMethods } {
  return {
    methods: {
      async pluginMethods(providerId: string): Promise<PluginMethodsResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginMethods(providerId);
      },
      async pluginLogin(
        providerId: string,
        methodIndex: number,
        inputs: Record<string, unknown>,
      ): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLogin(providerId, methodIndex, inputs);
      },
      async pluginLoginCallback(
        sessionId: string,
        code: string | undefined,
      ): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCallback(sessionId, code);
      },
      async pluginLoginCancel(sessionId: string): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCancel(sessionId);
      },
      async pluginLoginStatus(sessionId: string): Promise<PluginLoginResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginStatus(sessionId);
      },
      async pluginModels(providerId: string, account?: string): Promise<PluginModelsResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginModels(providerId, account);
      },
      async pluginUsage(providerId: string, account?: string): Promise<PluginUsageResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginUsage(providerId, account);
      },
      async pluginAction(
        providerId: string,
        actionId: string,
        account?: string,
      ): Promise<PluginActionResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginAction(providerId, actionId, account);
      },
      async pluginAccounts(providerId: string): Promise<PluginAccountsResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginAccounts(providerId);
      },
      /**
       * 签到（task-24 顺带透传）：可选账号参数只在宿主侧生效（哪条凭据去签），
       * 面板域只做转发 —— 与 pluginModels/pluginUsage 同款。
       */
      async pluginCheckin(
        providerId: string,
        claim: boolean,
        account?: string,
      ): Promise<PluginCheckinResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, providerId, supported: false, error: UNAVAILABLE };
        return cap.pluginCheckin(providerId, claim, account);
      },
      async pluginReload(): Promise<PluginReloadResult> {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginReload();
      },
    },
  };
}
