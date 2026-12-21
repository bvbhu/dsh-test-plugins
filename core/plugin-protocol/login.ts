/**
 * magpie `auth.methods` 登录流的**纯逻辑状态机**（Phase 1）。
 *
 * 为什么单独一个文件：登录一次要跨「面板表单 → authorize → 用户浏览器 →
 * callback → 凭据落库」好几步，状态散在宿主里会变成隐式时序 bug。这里的状态机
 * 把「会话处于哪一步、下一步该干什么」显式化，宿主（src/plugin-login-host.ts）
 * 只做 IO（调插件钩子、写 vault），决策全部落在这里 —— core 保持零 IO、
 * 零宿主依赖（AGENTS.md「纯逻辑进 core，宿主只装配」）。
 *
 * 契约来源（docs/magpie-host-design.md §0.3，已核实 magpie host.js 行号）：
 * - `authorize(inputs, {signal})` 必须**立刻**返回：oauth 型返回
 *   `{url, instructions, method:"code"|"auto", opened?, callback}`，
 *   api 型直接返回 `{type:"success", key, ...}`（免浏览器）。
 * - `method:"code"` → 用户把 code 粘回来再调 `callback(code)`；
 *   `method:"auto"` → authorize 返回后**立刻**调 callback（无需用户填 code）。
 * - `opened:true` → 插件自己已开浏览器，面板**不要重复开** URL。
 * - `callback(code)` → `{type:"success", key?, access?, refresh?, expires?,
 *   accountId?, uid?, metadata?}` 或 `{type:"failed", error}`。
 *
 * ⚠️ 类型说明：本文件自带**最小本地类型**。`core/plugin-protocol/types.ts` /
 * `normalize.ts` 由另一代理在写（本任务 writeScope 明确不新增这两个文件）——
 * 落地后应把这里的类型与收窄函数迁过去并 `import type` 对齐，本文件留 TODO。
 */

// ===========================================================================
// 类型（最小本地形状）
// ===========================================================================

// 线族类型与 normalize.ts 共用同一份定义（2026-12-14 接渠道派发点时补）：
// 目录条目要带逐模型方言，面板与网关必须读同一个 union，避免两处各写一份。
import type { PluginFamily } from "./normalize.js";

/** 会话状态。`polling` = 宿主正在等插件钩子返回（authorize 进行中，或
 *  oauth+auto 的 callback 进行中），用户此刻无需输入任何东西。 */
export type LoginSessionState =
  | "awaiting_input"
  | "awaiting_code"
  | "polling"
  | "success"
  | "failed";

/** 一次登录的显式状态（JSON 安全：无函数字段）。 */
export interface LoginSession {
  id: string;
  providerId: string;
  methodIndex: number;
  state: LoginSessionState;
  /** 用户提交的表单输入（key → 值）。 */
  inputs: Record<string, unknown>;
  /** oauth 重定向的授权 URL（面板据此开浏览器；`opened:true` 时不要重复开）。 */
  url?: string;
  /** 给用户的操作说明（如「在打开的页面完成授权后把 code 粘回来」）。 */
  instructions?: string;
  /** 插件是否已自己打开浏览器（true → 面板别再开 URL，magpie host.js:3519-3522）。 */
  opened?: boolean;
  /** 失败/取消原因（成功时为 undefined）。 */
  error?: string;
  /** 成功时的登录结果（凭据原料）。 */
  result?: LoginSuccess;
}

/** authorize/callback 的成功形状（magpie host.js:3438-3448 规范化后的字段集）。 */
export interface LoginSuccess {
  type: "success";
  /** api 型登录的 key；oauth 型一般用 access。 */
  key?: string;
  access?: string;
  refresh?: string;
  /** 到期时刻：magpie 惯例是毫秒，也可能是秒 —— 落库前由宿主归一化。 */
  expires?: string | number;
  accountId?: string;
  uid?: string;
  metadata?: Record<string, unknown>;
}

/** authorize/callback 的失败形状。 */
export interface LoginFailure {
  type: "failed";
  error: string;
}

/** oauth authorize 的重定向形状（method:"code" 时等用户粘 code，
 * method:"auto" 时宿主立刻调返回的 callback 闭包）。 */
export interface AuthorizeRedirect {
  url: string;
  instructions?: string;
  method: "code" | "auto";
  opened?: boolean;
  /** 插件返回的回调闭包 —— **函数不能过 RPC/JSON**，宿主侧（Node 直调）持有它，
   * Bun 路径由子进程内部持有（HOST_SCRIPT 的 authCallbacks）。 */
  callback?: (code?: string, opts?: { signal?: AbortSignal }) => Promise<LoginSuccess | LoginFailure>;
}

/** 收窄后的 prompts 条目（函数字段 validate 已剥离，只留元数据）。 */
export interface NormalizedPrompt {
  type: "text" | "password" | "select";
  key: string;
  message: string;
  placeholder?: string;
  options?: string[];
}

/** 收窄后的登录方法元数据 —— 同时是面板渲染登录表单的视图（JSON 安全）。 */
export interface NormalizedAuthMethod {
  index: number;
  type: "oauth" | "api";
  label: string;
  labels?: string[];
  placeholder?: string;
  keyless?: boolean;
  keyAsked?: boolean;
  prompts: NormalizedPrompt[];
}

/** 已有账号（供 accountKeyOf 判重/复用座位）。 */
export interface ExistingAccount {
  username: string;
  uid?: string | null;
  accountId?: string | null;
  /** 凭据 raw 里的 region（匿名身份判重时按 region 选座位；缺省 = 该行没写 region）。 */
  region?: string | null;
}

/**
 * 登录会话的保留输入键（task-9，2026-12-18）：`pluginLogin` 的 inputs 里带
 * `__seat` = **就地覆盖的目标座位**（凭据 username，如 `minimax#2`）。
 *
 * 为什么要有这个键：minimax 设备码登录拿不到真实身份（phone/email/user_id 全空），
 * uid 兜底又是 access_token 哈希（每次登录都变）⇒ accountKeyOf 判重永远失败 ⇒
 * 同一账号每次重登都开新座位（minimax#2/#3…），旧行成死号。用户在面板「重新授权」
 * 某个具体账号时必须能点名座位，宿主据此跳过判重、直接覆盖那一行。
 *
 * 纪律：宿主在 `beginLogin` 前把该键从 inputs 里**剥离**再交给插件 —— 插件永远
 * 看不到保留键（它只认自己 prompts 声明的字段）。
 */
export const LOGIN_SEAT_INPUT_KEY = "__seat";

// ===========================================================================
// 收窄（插件返回的不规则形状 → 明确类型；坏条目跳过，不炸整份）
// ===========================================================================

function isRecord(v: unknown): v is Record<string, unknown> {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}

/** prompts 收窄；坏条目跳过（插件少写一个 type 不该让整张表单消失）。 */
function normalizePrompts(raw: unknown): NormalizedPrompt[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedPrompt[] = [];
  for (const item of raw) {
    if (!isRecord(item)) continue;
    const type = item.type;
    if (type !== "text" && type !== "password" && type !== "select") continue;
    const key = typeof item.key === "string" ? item.key.trim() : "";
    if (!key) continue;
    const message = typeof item.message === "string" ? item.message : key;
    const prompt: NormalizedPrompt = { type, key, message };
    const placeholder = typeof item.placeholder === "string" ? item.placeholder : undefined;
    if (placeholder) prompt.placeholder = placeholder;
    if (Array.isArray(item.options)) {
      const options = item.options.filter((o): o is string => typeof o === "string");
      if (options.length > 0) prompt.options = options;
    }
    out.push(prompt);
  }
  return out;
}

/**
 * `auth.methods` 整体收窄。宽容策略：条目不是对象 / type 不是 oauth|api /
 * 缺 label 的**跳过**（插件写错一个方法不该让其余方法不可用），全跳过 → 空数组。
 */
export function normalizeAuthMethods(raw: unknown): NormalizedAuthMethod[] {
  if (!Array.isArray(raw)) return [];
  const out: NormalizedAuthMethod[] = [];
  raw.forEach((item, index) => {
    if (!isRecord(item)) return;
    const type = item.type;
    if (type !== "oauth" && type !== "api") return;
    const label = typeof item.label === "string" ? item.label.trim() : "";
    if (!label) return;
    const method: NormalizedAuthMethod = { index, type, label, prompts: normalizePrompts(item.prompts) };
    const labels = Array.isArray(item.labels)
      ? item.labels.filter((l): l is string => typeof l === "string")
      : undefined;
    if (labels && labels.length > 0) method.labels = labels;
    const placeholder = typeof item.placeholder === "string" ? item.placeholder : undefined;
    if (placeholder) method.placeholder = placeholder;
    if (item.keyless === true) method.keyless = true;
    if (item.keyAsked === true) method.keyAsked = true;
    out.push(method);
  });
  return out;
}

// ===========================================================================
// 输入校验收窄（缺项/类型不对要**如实报错**，文案说清哪个字段）
// ===========================================================================

export type PromptValidation = { ok: true } | { ok: false; error: string };

/**
 * 按 `prompts[].validate` 与 `type` 收窄校验用户输入。
 *
 * 为什么逐条报错而不是聚合：面板要把错误显示在**对应字段**旁边，聚合文案
 * （「有 2 项不合法」）用户还得自己找是哪个。
 *
 * 自定义 `validate(value)` 契约（magpie host.js:3427-3431）：
 * 返回非空字符串 = 错误文案；`false` = 通用错误；其余（true/undefined/""）= 通过。
 * 校验器自己抛错也要如实转报 —— 插件写坏校验器不该让用户看到白屏。
 */
export function validatePrompts(method: unknown, inputs: Record<string, unknown>): PromptValidation {
  const prompts = isRecord(method) && Array.isArray(method.prompts) ? method.prompts : [];
  for (const [i, raw] of prompts.entries()) {
    if (!isRecord(raw)) continue;
    const key = typeof raw.key === "string" ? raw.key.trim() : "";
    if (!key) {
      // 插件方的错（定义 prompts 却没给 key）：如实报，不要默默跳过 ——
      // 跳过会让「必填」变成「不填也行」，这是安全降级而不是宽容。
      return { ok: false, error: `插件定义的第 ${i + 1} 个提示项缺少 key，无法校验` };
    }
    const message = typeof raw.message === "string" && raw.message.trim() ? raw.message : key;
    const value = inputs[key];
    // ⚠ **字段不存在**才算未填；**空字符串是合法输入**（2026-12-13 修）。
    //
    // 旧实现把 `""` 也判成未填，于是 phanthycode 的「邀请码（可留空：自动用
    // 最新账号）」永远过不去 —— 插件自己明说留空是合法值（它按
    // `hasOwnProperty` 判「问过没有」，空串=自动）。这是**协议语义**：
    // magpie 也说「the inputs go only to a method that asks something」，
    // 判据是「有没有回答过」，不是「答案非空」。
    //
    // 需要非空的插件在 `prompts[].validate` 里自己拦（那是它的一言堂）。
    const missing = value === undefined || value === null;
    if (missing) {
      return { ok: false, error: `请填写「${message}」` };
    }
    if (raw.type === "select") {
      const options = Array.isArray(raw.options)
        ? raw.options.filter((o): o is string => typeof o === "string")
        : [];
      if (!options.includes(String(value))) {
        return { ok: false, error: `「${message}」的值不在可选项里` };
      }
      continue;
    }
    if (typeof value !== "string") {
      return { ok: false, error: `「${message}」必须是文本` };
    }
    const validate = raw.validate;
    if (typeof validate === "function") {
      try {
        const verdict = validate(value);
        if (typeof verdict === "string" && verdict.trim() !== "") {
          return { ok: false, error: verdict };
        }
        if (verdict === false) {
          return { ok: false, error: `「${message}」不符合要求` };
        }
      } catch (err) {
        return {
          ok: false,
          error: `「${message}」的校验器异常：${err instanceof Error ? err.message : String(err)}`,
        };
      }
    }
  }
  return { ok: true };
}

// ===========================================================================
// 状态机
// ===========================================================================

export interface BeginLoginInput {
  providerId: string;
  methodIndex: number;
  /** 插件 `auth.methods` 的原始数组（validate 函数只在原始形状上，validatePrompts 要它）。 */
  rawMethods: unknown;
  inputs: Record<string, unknown>;
  /** 会话 id 生成（宿主注入；缺省用本模块兜底）。 */
  newId?: () => string;
}

export type BeginLoginResult =
  | { ok: false; error: string }
  | { ok: true; session: LoginSession };

/**
 * 开始一次登录：先校验收窄，再建会话。
 *
 * 建出的会话一律 `state: "polling"` —— 语义是「宿主现在该去调
 * `authorize`」（api 型 authorize 直接返回成功；oauth 型返回重定向，
 * 由 {@link applyAuthorizeResult} 分支）。校验失败则**不建会话**，
 * 面板停留在表单上并显示错误。
 *
 * 为什么不在这里分发 code/auto：method:"code"|"auto" 是 authorize 的
 * **返回值**，发起时还不知道（magpie host.js:3498-3522）——分支只能发生在
 * authorize 结果落地之后。
 */
export function beginLogin(input: BeginLoginInput): BeginLoginResult {
  const { providerId, methodIndex, rawMethods, inputs } = input;
  if (typeof providerId !== "string" || providerId.trim() === "") {
    return { ok: false, error: "providerId 不能为空" };
  }
  const methods = normalizeAuthMethods(rawMethods);
  const method = methods[methodIndex];
  if (!method) {
    return { ok: false, error: `插件没有第 ${methodIndex} 个登录方法（共 ${methods.length} 个）` };
  }
  // 校验用**原始**方法条目（自定义 validate 函数只在原始形状上）。
  const rawMethod = Array.isArray(rawMethods) ? rawMethods[methodIndex] : undefined;
  const check = validatePrompts(rawMethod, inputs);
  if (!check.ok) return { ok: false, error: check.error };

  const newId = input.newId ?? defaultSessionId;
  const session: LoginSession = {
    id: newId(),
    providerId: providerId.trim(),
    methodIndex,
    state: "polling",
    inputs,
  };
  return { ok: true, session };
}

/** 兜底会话 id：时间戳 + 模块级计数 + 随机段（不引 crypto，保持 core 零依赖面）。 */
let sessionCounter = 0;
function defaultSessionId(): string {
  sessionCounter += 1;
  return `login-${Date.now().toString(36)}-${sessionCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

function isSuccessShape(v: unknown): v is LoginSuccess {
  return isRecord(v) && v.type === "success";
}

function isFailureShape(v: unknown): v is LoginFailure {
  return isRecord(v) && v.type === "failed";
}

function isRedirectShape(v: unknown): v is AuthorizeRedirect {
  return (
    isRecord(v) &&
    typeof v.url === "string" &&
    (v.method === "code" || v.method === "auto")
  );
}

/**
 * authorize 结果落地 → 状态转移。
 *
 * 分支顺序（宽容优先）：成功形状 → 失败形状 → 重定向形状 → 无法识别。
 * 为什么 api 型也可能走重定向分支：插件形状不规范时按形状而非声明的 type
 * 处理 —— 声明 api 却返回 url 的插件按「它其实要走浏览器」处理比报死更宽容。
 */
export function applyAuthorizeResult(session: LoginSession, raw: unknown): LoginSession {
  if (isSuccessShape(raw)) {
    session.state = "success";
    session.result = raw;
    delete session.url;
    delete session.instructions;
    delete session.opened;
    delete session.error;
    return session;
  }
  if (isFailureShape(raw)) {
    session.state = "failed";
    session.error = typeof raw.error === "string" ? raw.error : "插件 authorize 返回 failed 但没给原因";
    return session;
  }
  if (isRedirectShape(raw)) {
    session.url = raw.url;
    session.instructions = typeof raw.instructions === "string" ? raw.instructions : undefined;
    session.opened = raw.opened === true;
    if (raw.method === "code") {
      session.state = "awaiting_code";
    } else {
      // oauth+auto：标记「待回调」，宿主应**立刻**调 callback（无需用户填 code，
      // magpie host.js:3547）。期间展示 instructions。
      session.state = "polling";
    }
    return session;
  }
  session.state = "failed";
  session.error = "authorize 返回了无法识别的形状（应返回 {type:\"success\"...} 或 {url,method...}）";
  return session;
}

/**
 * callback 结果落地 → 状态转移（仅对 awaiting_code / polling 待回调的会话）。
 *
 * 成功形状直接落 `result`；失败形状如实带插件给的 error；无法识别按失败报
 *（插件契约违约不能静默吞掉）。
 */
export function applyCallbackResult(session: LoginSession, raw: unknown): LoginSession {
  if (isSuccessShape(raw)) {
    session.state = "success";
    session.result = raw;
    delete session.url;
    delete session.instructions;
    delete session.opened;
    delete session.error;
    return session;
  }
  if (isFailureShape(raw)) {
    session.state = "failed";
    session.error = typeof raw.error === "string" ? raw.error : "callback 返回 failed 但没给原因";
    return session;
  }
  session.state = "failed";
  session.error = "callback 返回了无法识别的形状（应返回 {type:\"success\"...} 或 {type:\"failed\",error}）";
  return session;
}

// ===========================================================================
// 多账号键（magpie 的 `provider` / `provider#slot` 在 as-one 的映射）
// ===========================================================================

/**
 * 生成 as-one 的 credential 用户名（`credential(provider, username)` 的 username 列）。
 *
 * 规则（为什么这么定）：
 * 1. **身份复用优先**：result 的 uid / accountId 与库里已有账号相同 → 复用
 *    那个 username。重登 = 就地刷新凭据，**不开新座位** —— 否则同一个上游
 *    账号每次登录都多一行，账号池越登越乱（magpie 用 uid 做账户去重，
 *    host.js:1517-1574 的 same() 语义）。
 * 2. **第一账号 = providerId**：镜像 magpie 的扁平键 `provider`
 *    （host.js:24-27：第一账号存 provider id）。as-one 的 username 本来就
 *    挂在 provider 命名空间下，`"scnet"` 就是「scnet 的第一账号」。
 * 3. **其余 = `${providerId}#${n}`**：取最小未占用槽（n ≥ 2，跳过洞）——
 *    删过中间账号后不留空号，用户看到的座位号连续。
 *
 * 注意：username 里出现 `#` 不影响 credential 主键（provider, username），
 * splitRef 按第一个 `/` 切分也不受影响。
 */
export function accountKeyOf(
  providerId: string,
  result: LoginSuccess,
  existing: readonly ExistingAccount[] = [],
): { username: string; reused: boolean } {
  const identity = (typeof result.uid === "string" && result.uid) || (typeof result.accountId === "string" && result.accountId) || "";
  if (identity) {
    for (const acc of existing) {
      if (acc.uid === identity || acc.accountId === identity) {
        return { username: acc.username, reused: true };
      }
    }
  }
  const taken = new Set(existing.map((a) => a.username));
  if (!taken.has(providerId)) {
    return { username: providerId, reused: false };
  }
  for (let n = 2; ; n += 1) {
    const candidate = `${providerId}#${n}`;
    if (!taken.has(candidate)) return { username: candidate, reused: false };
  }
}

// ===========================================================================
// 面板视图（JSON 安全；函数字段一律剥离）
// ===========================================================================

/** 面板看到的会话视图。`needsCode` = oauth+code 流程在等用户粘 code。 */
export interface LoginSessionView {
  sessionId: string;
  providerId: string;
  methodIndex: number;
  state: LoginSessionState;
  needsCode: boolean;
  url?: string;
  instructions?: string;
  opened?: boolean;
  error?: string;
  /** 成功落库后的 credential username（多账号展示用）。 */
  username?: string;
  /**
   * 登录命中已有账号并**就地覆盖座位**时的说明（task-24，2026-12-19）；新建座位
   * 时为 undefined。面板据此让用户明白「这次不是加了新号」—— 症状正是用户以为
   * 登进了第二个账号，实际覆盖的还是第一个（minimax 实测同一 op_group_id）。
   */
  seatNotice?: string;
}

/** 会话 → 面板视图。`needsCode` 由状态推导，前端不必自己判状态机。 */
export function loginSessionView(session: LoginSession, username?: string): LoginSessionView {
  return {
    sessionId: session.id,
    providerId: session.providerId,
    methodIndex: session.methodIndex,
    state: session.state,
    needsCode: session.state === "awaiting_code",
    ...(session.url !== undefined ? { url: session.url } : {}),
    ...(session.instructions !== undefined ? { instructions: session.instructions } : {}),
    ...(session.opened !== undefined ? { opened: session.opened } : {}),
    ...(session.error !== undefined ? { error: session.error } : {}),
    ...(username !== undefined ? { username } : {}),
  };
}

/** 会话不存在/校验失败时的空会话视图（sessionId 回显调用方给的 id 便于前端关联）。 */
export function emptySessionView(sessionId: string, error: string): LoginSessionView {
  return {
    sessionId,
    providerId: "",
    methodIndex: -1,
    state: "failed",
    needsCode: false,
    error,
  };
}

// ===========================================================================
// 宿主/面板共用的结果形状（面板方法与 src/plugin-login-host.ts 的统一出口）
// ===========================================================================

/** pluginMethods 面板方法的返回。 */
export interface PluginMethodsResult {
  ok: boolean;
  providerId?: string;
  /** 登录方法元数据（函数字段已收窄剥离，可直接渲染表单）。 */
  methods?: NormalizedAuthMethod[];
  error?: string;
}

/**
 * 插件目录里一个模型的能力声明（2026-12-13）。
 *
 * 为什么需要：magpie 的 `provider.models()` 返回的是 **AI SDK 形状**的条目
 * （`limit.context` / `limit.output` / `capabilities.input.image`），而早先
 * `pluginModels` 只取 `Object.keys()` 当 id 列表，把这三项全丢了 ——
 * 结果插件渠道的模型在库里 `max_input_tokens`/`max_output_tokens` 永远是 null、
 * `supports_vision` 永远是 0，渠道页显示「—」，网关也按「没有窗口」处理。
 *
 * 全部字段可选：插件可以只给 id，宿主不许替它编能力。
 */
export interface PluginModelCapability {
  /** 上下文窗口（AI SDK `limit.context`）。 */
  context?: number | null;
  /** 最大输出（AI SDK `limit.output`）。 */
  maxOutput?: number | null;
  /** 能否读图（AI SDK `capabilities.input.image`）。 */
  vision?: boolean | null;
  /** 展示名（插件给的人话名，缺省用 id）。 */
  name?: string | null;
  /**
   * 积分倍率（插件条目的 `rate` 字段，如 workbuddy-ai 的 `x0.34` → 0.34）。
   *
   * 2026-12-21：插件目录此前只透传窗口/视觉/展示名，`rate` 在
   * `pluginModels` 收窄处丢失，面板只能硬编码 `rate:null`。`0` 是
   * 「免费」的真实值（与「没给」不同），所以必须保留。
   */
  rate?: number | null;
}

/** pluginModels 面板方法的返回。 */
export interface PluginModelsResult {
  ok: boolean;
  providerId?: string;
  models?: string[];
  /**
   * 模型 id → 能力声明（2026-12-13）。
   *
   * 只放**插件真的声明了**的字段；插件没给就没有这个键 —— 宿主据此走
   * 「补空不覆盖」语义（见 panel/channels-sync.ts 的 nextDeclaredCapability）。
   */
  capabilities?: Record<string, PluginModelCapability>;
  /**
   * 模型 id → 线族（2026-12-14，渠道派发点用）。
   *
   * 只在插件**逐模型声明了 npm** 时才出现（workbuddy 的 Claude 段走
   * `@ai-sdk/anthropic`）。面板据此在目录条目上标方言，网关据此选 URL 与编解码器
   * —— 两边必须同一份来源，否则「目录显示 anthropic、请求发成 chat」。
   *
   * 缺键 = 该模型没有覆盖（回落 provider 级 / 手动配置）。
   */
  families?: Record<string, PluginFamily>;
  error?: string;
}

/**
 * 「插件没有目录能力」的统一错误文案（2026-12-15）。
 *
 * 为什么必须**单一来源**：宿主（`src/plugin-login-host.ts` 的 `pluginModels`）
 * 与面板（`panel/channels-sync.ts` 的 `pluginCatalogResultOf`）都要判同一件事
 * ——「这条插件没有上游目录能力 ⇒ 回落原生目录」。两边各写一句文案时，
 * 宿主改措辞、面板判据没跟着改 ⇒ 回落退化成报错 ⇒ 用户报的
 * 「CodeArts 无法刷新模型列表」正是这个形态（当时宿主给的是
 * 「未加载或 provider.models 不是函数」，面板只认字面「空清单」）。
 *
 * 场景：插件**已加载**，但要么没实现 `provider.models`（codearts 故意不实现
 * —— 它有真上游目录 `/v1/model/builtin`，走原生那条），要么它回了空清单
 * （自带插件工厂的默认实现）。两种都是「无目录能力」，不是故障。
 *
 * ⚠️ **文案里「空清单」三个字是契约，不是巧合**：面板
 * （`panel/channels-sync.ts` 的 `pluginCatalogResultOf`）据此判定「无能力 ⇒
 * 回落原生目录」。面板侧现在**直接 import 本常量**做判据（不再用正则匹配
 * 字面量），所以文案与判据**不可能漂移**；但若有人改了这里的文案，必须
 * 同步检查面板侧的判据 —— 判据认的是**本常量**而非「空清单」三个字。
 */
export const NO_CATALOG_CAPABILITY =
  "插件 models 返回空清单（该插件无 provider.models 能力）";

/**
 * 插件签到结果（`pluginCheckin`，2026-12-14）。
 *
 * 为什么要有这一层：`panel/channels-methods.ts` 的 `checkinStatus` / `checkinClaim`
 * 用 `checkinSupported(protocol)` 判定，而插件渠道的 protocol 恒为 `"plugin"`
 * → 被判「不支持签到」，可插件明明有 `auth.checkin` 钩子。这里把插件的返回
 * 如实收窄成面板能用的形状，**不伪造**「已签/待签」。
 *
 * 字段语义对齐 magpie（host.js:4284-4337）：
 * - `outcome` 六态：`claimed` 今天签到了 / `done` 今天已完成（幂等重跑）/
 *   `ineligible` 不适用（如 API Key 账号）/ `inactive` 无活动 / `captcha` 要人机 /
 *   `failed` 失败（原因在 error）。
 * - `supported: false` = **该插件不支持签到**（没有钩子），面板必须显示「不支持」
 *   而不是「没签」。
 */
export interface PluginCheckinResult {
  ok: boolean;
  providerId?: string;
  /** false = 插件没有 auth.checkin 钩子（不是失败，是没这个能力）。 */
  supported?: boolean;
  outcome?: "claimed" | "done" | "ineligible" | "inactive" | "captcha" | "failed";
  /** 本次领取到的积分（插件给才有）。 */
  credit?: number;
  streak?: number;
  /** 插件给的人话说明（面板直接显示）。 */
  message?: string;
  error?: string;
}

/** pluginReload 面板方法的返回（2026-12-13）。
 *
 * 为什么需要它：插件配置写在 setting 表，而 `createPluginHost` 只在 `setupAsOne`
 * 时跑一次 —— 改完配置不重启进程就永远读不到（实测：写 `plugin.providers` 后
 * `pluginMethods("duckai")` 一律回「插件未加载」）。这个方法让我们重读配置并
 * 重新加载全部插件，**不重启 DSH**。
 */
export interface PluginReloadResult {
  ok: boolean;
  /** 本次成功加载的 provider。 */
  loaded?: string[];
  /** 加载失败的 provider → 原因（不阻断其它 provider）。 */
  failed?: Record<string, string>;
  error?: string;
}

/**
 * 登录面板方法（pluginLogin / pluginLoginCallback / pluginLoginCancel）的统一出口。
 * 失败时 error 说明原因；成功/进行中带 session 视图（视图不含任何令牌材料）。
 */
export interface PluginLoginResult {
  ok: boolean;
  session?: LoginSessionView;
  error?: string;
}

// TODO(对齐另一代理的 normalize.ts)：本文件的 NormalizedAuthMethod / LoginSessionView
// 与 types.ts 落地后应改为 import type 复用，避免两份契约漂移。
