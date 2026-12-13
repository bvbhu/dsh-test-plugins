/**
 * magpie 插件协议契约的 TypeScript 投影（纯类型，零运行时依赖）。
 *
 * 为什么单独成目录：docs/magpie-host-design.md §2.1 把「钩子适配层」定为
 * core/plugin-protocol/，只放类型与收窄逻辑；动态 import / Bun stdio / DB / 面板
 * 全留在 src/。本文件**不导出任何值**，因此不影响 esbuild 的运行时产物。
 *
 * 证据约定：注释里的 `host.js:NNNN` 指 yetone/magpie `internal/plugin/host.js`
 * （HEAD 3e5d6c0），`gateway.go`/`providers.go` 指 magpie 同名文件。行号来自
 * docs/magpie-host-design.md §0 的快照调研，改动前先对照该文档。
 *
 * 纪律：跨边界一律用 unknown + 收窄（normalize.ts 负责），这里不给任何字段开 `any`；
 * 插件返回值在运行时可能缺字段/类型错乱，所以所有字段都按 magpie 源码里
 * 「可选」的真实语义标注 `?`，由 as-one 侧决定默认值。
 */

// ---------------------------------------------------------------------------
// 插件模块导出形状（§0.1）
// ---------------------------------------------------------------------------

/** 工厂第二参：magpie 传 OpenCode options + input.magpie（host.js:1783-1807）。 */
export interface PluginFactoryOptions {
  [key: string]: unknown;
}

/**
 * 插件工厂的入参。as-one 目前只填 `{}`（plugin-bridge.ts 的 resolveHooks），
 * 但类型按 magpie 完整契约声明，便于以后补 client/project/directory 时不改签名。
 * 证据：host.js:1783-1807。
 */
export interface PluginFactoryInput {
  client?: unknown;
  project?: unknown;
  directory?: string;
  worktree?: string;
  $?: unknown;
  serverUrl?: string;
  experimental_workspace?: unknown;
  magpie?: {
    option?: unknown;
    options?: Record<string, unknown>;
    load?: unknown;
    tag?: string;
    usage?: unknown;
    account?: unknown;
    cardActions?: unknown;
    askedOnlySearches?: unknown;
    chatSearches?: unknown;
    searchCards?: unknown;
  };
}

/**
 * 工厂函数：返回 hooks 对象或 undefined（纯中间件插件）。
 * 证据：host.js:1764-1781 找函数规则、host.js:1871-1893 收 hooks。
 * as-one 用到：返回值交给 resolveHooks，只接受含 auth/provider/config 的对象。
 */
export type MagpiePluginFactory = (
  input: PluginFactoryInput,
  options: PluginFactoryOptions,
) => MagpieHooks | undefined | Promise<MagpieHooks | undefined>;

/**
 * magpie 把每个具名导出函数都当插件工厂（host.js:1764-1781），但 page 插件的
 * `server` 是宿主专用（§6 第 1 条）——as-one 的 resolveHooks 显式排除它。
 * 证据：docs/magpie-host-design.md §0.1、§1 差距矩阵第 1 行。
 */
export interface MagpiePluginModule {
  default?: MagpiePluginFactory;
  /** page 宿主专用，as-one 不调用（见上）。 */
  server?: unknown;
  [name: string]: unknown;
}

// ---------------------------------------------------------------------------
// 顶层 hooks 对象（§0.2）
// ---------------------------------------------------------------------------

/**
 * config(cfg) —— 原地改 cfg.provider[id]（OpenCode provider 配置）。
 * 证据：host.js:1871-1893、providers.go:2646-2703。
 * as-one 用到：provider descriptor 的 npm（→ 线族）、models（静态模型清单）、
 * searches、passthrough；字段故意开索引签名，因为 OpenCode 还会写
 * name/decide/deferredTools 等 as-one 暂不消费的键。
 */
export interface MagpieConfigProvider {
  name?: string;
  /** AI SDK 包名，决定网关线路族 —— as-one 真正依赖的字段（gateway.go:12802-12815）。 */
  npm?: string;
  api?: Record<string, unknown>;
  /** 静态模型表（模型 id → 模型元数据）；as-one 只取 id 列表。 */
  models?: Record<string, unknown> | readonly string[];
  searches?: unknown;
  decide?: unknown;
  deferredTools?: unknown;
  /** true = 请求体原样交给插件 fetch；as-one 透传到 descriptor.passthrough。 */
  passthrough?: boolean;
  [key: string]: unknown;
}

/** config hook 收到的 cfg 形状（host.js:1871-1893）。 */
export interface MagpieConfigInput {
  provider?: Record<string, MagpieConfigProvider>;
  [key: string]: unknown;
}

export type MagpieConfigHook = (
  cfg: MagpieConfigInput,
) => void | Promise<void>;

/**
 * chat.headers(input, output) —— 请求发出前写 output.headers。
 * 证据：host.js:4481-4515。
 * as-one 用到：按 session 注入的自定义头（DuckAI 用它带会话 ID，
 * DuckAI/index.mjs:473-478）；当前 Phase 1 只定义类型，接线在后续阶段。
 */
export interface MagpieChatHeadersInput {
  [key: string]: unknown;
}

export interface MagpieChatHeadersOutput {
  headers?: Record<string, string>;
  [key: string]: unknown;
}

export type MagpieChatHeadersHook = (
  input: MagpieChatHeadersInput,
  output: MagpieChatHeadersOutput,
) => void | Promise<void>;

/** 顶层 hooks 对象：工厂返回值（§0.2 字段总表）。 */
export interface MagpieHooks {
  /** 连接参数 + 登录 + 额度/签到/续期；as-one Phase 1 真正消费 loader 与 methods 元数据。 */
  auth?: MagpieAuth;
  /** id + models() 列模型；证据 host.js:2749-2782。 */
  provider?: MagpieProviderHook;
  /** 注入静态模型表 npm/models；证据 host.js:1871-1893。 */
  config?: MagpieConfigHook;
  /** 写自定义头；证据 host.js:4481-4515。 */
  chat?: { headers?: MagpieChatHeadersHook };
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// provider（§0.2 / §0.4）
// ---------------------------------------------------------------------------

/** provider.models(provider, ctx) 的第二参（host.js:2749-2782、3330-3385）。 */
export interface MagpieModelsContext {
  /** 当前账号快照；as-one 造 getAuth 闭包时按 scope 提供。 */
  auth?: MagpieAuthSnapshot;
  signal?: AbortSignal;
  refresh?: boolean;
  [key: string]: unknown;
}

/**
 * provider.models 可以是静态表，也可以是函数（host.js:2751 只在 typeof ===
 * "function" 时调用）。返回以模型 id 为键的对象（host.js:2797）。
 * as-one 用到：模型 id 列表；能力字段（cost/variants/also/...）Phase 3 才接。
 */
export type MagpieModelsFn = (
  provider: Record<string, unknown>,
  ctx: MagpieModelsContext,
) => Record<string, unknown> | Promise<Record<string, unknown>>;

export interface MagpieProviderHook {
  /** provider id；as-one 的 descriptor 用它做 config.provider[id] 索引。 */
  id: string;
  /** 函数或静态表；静态表也按「模型 id → 元数据」解释。 */
  models?: MagpieModelsFn | Record<string, unknown>;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// auth 快照与登录凭据（§0.3.2 / §2.4）
// ---------------------------------------------------------------------------

/**
 * getAuth() 返回的账户快照（host.js:4047-4075 的 authCopy(key)）。
 * magpie 把 `{type,key|access,refresh,expires,accountId,uid,metadata}` 存在
 * plugin-auth.json；as-one 用 credential.raw_json 承载同一对象（§2.4）。
 * 多账号键：第一账号是 `provider`，其余是 `provider#slot`（host.js:24-27）。
 */
export interface MagpieAuthSnapshot {
  type?: "api" | "oauth";
  key?: string;
  access?: string;
  refresh?: string;
  /** 过期时间：magpie 用毫秒；as-one 落 credential.expires_at 时除 1000。 */
  expires?: number;
  accountId?: string;
  uid?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

/** 多账号键：`provider` 或 `provider#slot`（host.js:24-27）。 */
export type MagpieAccountKey = string;

/** getAuth 的签名：async () => authCopy(key)（host.js:4047-4075）。 */
export type MagpieGetAuth = () => MagpieAuthSnapshot | Promise<MagpieAuthSnapshot>;

// ---------------------------------------------------------------------------
// auth.loader（§0.3.1）
// ---------------------------------------------------------------------------

/**
 * loader 返回值。magpie 的 load RPC 只对外挑 baseURL/apiKey/headers/fetch
 * 四个字段（host.js:4047-4075）；as-one 的 PluginLoaderOptions 与之对齐，
 * 这里保留完整声明供以后扩展（如 sdkHeaders）。
 * `fetch` 决定签名/改写/转发，不决定方言 —— 方言由 npm 决定（§0.5）。
 */
export interface MagpieLoaderResult {
  baseURL?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  /**
   * WHATWG fetch 兼容函数；magpie 用 `o.fetch ?? globalThis.fetch` 发请求
   * （host.js:4467-4525）。as-one 的 PluginFetch 与之同形。
   */
  fetch?: (input: string | URL | Request, init?: RequestInit) => Promise<Response>;
  [key: string]: unknown;
}

export type MagpieLoaderHook = (
  getAuth: MagpieGetAuth,
  provider: Record<string, unknown>,
) => MagpieLoaderResult | Promise<MagpieLoaderResult | null | undefined> | null | undefined;

// ---------------------------------------------------------------------------
// auth.methods（§0.3.2）
// ---------------------------------------------------------------------------

/** prompts[] 单项（host.js:3411-3423、3427-3431）。 */
export interface MagpiePrompt {
  /** text/password/select 三种；as-one 面板映射成表单项（§2.3）。 */
  type: "text" | "password" | "select";
  /** 收集到的 inputs 键；authorize(inputs) 按它取值。 */
  key: string;
  message: string;
  placeholder?: string;
  /** 前端校验函数；跨 stdio 边界时只传元数据，校验留在宿主侧。 */
  validate?: (value: string) => string | undefined | Promise<string | undefined>;
  /** select 的选项；as-one 面板渲染下拉框。 */
  options?: readonly { label: string; value: string }[];
  placement?: string;
  [key: string]: unknown;
}

/** oauth 的 authorize 必须立刻返回（host.js:3498-3522）。 */
export interface MagpieAuthorizeOAuthResult {
  /** 浏览器打开的 URL；面板渲染可点链接。 */
  url: string;
  /** 展示给用户的步骤说明。 */
  instructions?: string;
  /** code = 用户手填验证码；auto = 插件自己轮询，面板直接调 callback。 */
  method: "code" | "auto";
  /** true = 插件已自己打开浏览器，宿主不要再开（host.js:3519-3522）。 */
  opened?: boolean;
  /** callback(code) 的句柄；stdio 下换成 RPC id。 */
  callback: MagpieCallbackHook;
  [key: string]: unknown;
}

/** api 型 authorize 直接成功（host.js:3657-3672）。 */
export interface MagpieAuthorizeApiResult {
  type: "success";
  key: string;
  access?: string;
  refresh?: string;
  expires?: number;
  accountId?: string;
  uid?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export type MagpieAuthorizeResult = MagpieAuthorizeOAuthResult | MagpieAuthorizeApiResult;

/** authorize(inputs, {signal})（host.js:3498-3522、3657-3672）。 */
export type MagpieAuthorizeHook = (
  inputs: Record<string, string>,
  ctx: { signal: AbortSignal },
) => MagpieAuthorizeResult | Promise<MagpieAuthorizeResult>;

/** callback(code, {signal}) 成功：写完 plugin-auth.json 的字段（host.js:3438-3448）。 */
export interface MagpieCallbackSuccess {
  type: "success";
  key?: string;
  access?: string;
  refresh?: string;
  expires?: number;
  accountId?: string;
  uid?: string;
  metadata?: Record<string, unknown>;
  [key: string]: unknown;
}

export interface MagpieCallbackFailed {
  type: "failed";
  error: string;
  [key: string]: unknown;
}

export type MagpieCallbackResult = MagpieCallbackSuccess | MagpieCallbackFailed;

export type MagpieCallbackHook = (
  code: string,
  ctx: { signal: AbortSignal },
) => MagpieCallbackResult | Promise<MagpieCallbackResult>;

/** 登录方式：oauth 走 authorize→callback；api 走 key 输入框或自定义 authorize。 */
export interface MagpieAuthMethod {
  type: "oauth" | "api";
  /** GUI 可见标签（host.js:3095-3107）。 */
  label: string;
  labels?: Record<string, string>;
  prompts?: readonly MagpiePrompt[];
  /** true 跳过 key 输入框（免账号插件，如 DuckAI）。 */
  keyless?: boolean;
  /** true 表示 prompts 里已有 password 自己问 key，宿主不再额外问。 */
  keyAsked?: boolean;
  placeholder?: string;
  authorize?: MagpieAuthorizeHook;
  callback?: MagpieCallbackHook;
  ask?: (inputs: Record<string, string>) => unknown;
  [key: string]: unknown;
}

// ---------------------------------------------------------------------------
// auth.usage（§0.3.3）
// ---------------------------------------------------------------------------

/** usage 的第三参（host.js:4144-4167）；插件应先兼容两参（五个样本都只声明两参）。 */
export interface MagpieUsageOptions {
  signal?: AbortSignal;
  printOnly?: boolean;
  asked?: boolean;
  usageCmdOnly?: boolean;
  [key: string]: unknown;
}

/**
 * 额度窗口。as-one 画进度条只用到 name / used / amount / limit / unit /
 * resetsAt / models（docs §0.3.3「进度条关键」）；其余字段按 magpie 契约保留，
 * Phase 2 的 normalizeUsageWindows 只收窄前面几个。
 * `used` 是 0-100 百分比，null = 插件明确说「不知道」（此时只显示文字）。
 * 证据：host.js:4080-4131、4176-4221。
 */
export interface MagpieUsageWindow {
  name: string;
  used: number | null;
  /** ISO 时间串或毫秒时间戳（host.js 二者都收）。 */
  resetsAt?: string | number;
  resetSecs?: number;
  display?: string;
  amount?: number;
  limit?: number;
  unit?: string;
  span?: string;
  model?: string;
  models?: readonly string[];
  notModels?: readonly string[];
  family?: string;
  pool?: string;
  aside?: string;
  runsOutAt?: string | number;
  runsOut?: string;
  outlasts?: string;
  credits?: number;
  free?: boolean;
  balance?: number;
  balanceText?: string;
  marker?: string;
  [key: string]: unknown;
}

/** 额度卡按钮；需 auth.action 才保留（host.js:4224-4282）。 */
export interface MagpieUsageAction {
  id: string;
  label: string;
  confirm?: string;
  labels?: Record<string, string>;
  confirms?: Record<string, string>;
}

/** usage 返回结构（宿main规范化后 host.js:4176-4221）。 */
export interface MagpieUsageResult {
  plan?: string;
  user?: string;
  /** 到期时间（ISO/ms）。 */
  until?: string | number;
  renew?: "auto" | "off";
  balance?: number;
  error?: string;
  signIn?: "expired" | "kept" | "renewed";
  resets?: {
    count?: number;
    until?: string | number;
    byWindow?: boolean;
    fiveHour?: boolean;
    weekly?: boolean;
    team?: boolean;
    each?: { until?: string | number; window?: string }[];
  };
  windows?: readonly MagpieUsageWindow[];
  actions?: readonly MagpieUsageAction[];
  [key: string]: unknown;
}

export type MagpieUsageHook = (
  getAuth: MagpieGetAuth,
  provider: Record<string, unknown>,
  options?: MagpieUsageOptions,
) => MagpieUsageResult | Promise<MagpieUsageResult | null | undefined> | null | undefined;

// ---------------------------------------------------------------------------
// auth.checkin（§0.3.4）
// ---------------------------------------------------------------------------

/**
 * 签到结果（host.js:4284-4337）。宿主每天北京时间每账号调一次。
 * as-one Phase 2 用到 outcome/credit/streak/message/until/signIn。
 */
export interface MagpieCheckinResult {
  outcome: "claimed" | "done" | "ineligible" | "inactive" | "captcha" | "failed";
  credit?: number;
  streak?: number;
  message?: string;
  until?: string | number;
  signIn?: string;
  [key: string]: unknown;
}

export type MagpieCheckinHook = (
  getAuth: MagpieGetAuth,
  provider: Record<string, unknown>,
) => MagpieCheckinResult | Promise<MagpieCheckinResult | null | undefined> | null | undefined;

// ---------------------------------------------------------------------------
// auth.refresh（§0.3.5）
// ---------------------------------------------------------------------------

/** refresh 返回要覆盖的字段；undefined = 无可续（host.js:3980-4041）。 */
export interface MagpieRefreshResult extends MagpieAuthSnapshot {
  access: string;
  refresh?: string;
  expires?: number;
  /** 错误带 signIn:"expired" 会把账号标记待重登（host.js:3675-3700）。 */
  signIn?: string;
}

export type MagpieRefreshHook = (
  auth: MagpieAuthSnapshot,
  provider: Record<string, unknown>,
) => MagpieRefreshResult | Promise<MagpieRefreshResult | undefined> | undefined;

// ---------------------------------------------------------------------------
// auth 总对象（§0.3.1-0.3.6）
// ---------------------------------------------------------------------------

/**
 * 顶层 auth 对象。as-one Phase 1 只消费 loader；methods/models 的元数据在
 * Phase 1 后半段接登录 UI；usage/checkin/refresh 属 Phase 2（§3）。
 * 证据：host.js:2107-2144（auths() 按 provider id 建索引）。
 */
export interface MagpieAuth {
  /** provider id，即 auths() 的索引键（host.js:2122-2130）。 */
  provider?: string;
  loader?: MagpieLoaderHook;
  methods?: readonly MagpieAuthMethod[];
  usage?: MagpieUsageHook;
  checkin?: MagpieCheckinHook;
  refresh?: MagpieRefreshHook;
  /** 提前续期毫秒数（默认 5 分钟）；as-one 调度读它（host.js:3118-3170）。 */
  refreshLead?: number;
  /** false = 关后台续期（host.js:3980-4041）。 */
  keepAlive?: boolean;
  /** true = refresh token 一次性（host.js:3980-4041）。 */
  rotating?: boolean;
  /** 额度卡按钮：返回 {message?,messages?,url?}（host.js:4224-4282）。 */
  action?: (
    getAuth: MagpieGetAuth,
    provider: Record<string, unknown>,
    args: { id: string; signal: AbortSignal },
  ) => { message?: string; messages?: string[]; url?: string } | Promise<unknown>;
  /** 站外调用记录（host.js:4339-4377）。 */
  calls?: (
    getAuth: MagpieGetAuth,
    provider: Record<string, unknown>,
    args: { since?: number; own?: boolean; signal: AbortSignal },
  ) => Promise<{ calls: Record<string, unknown>[] }>;
  /** 两登录态是否同一账号（host.js:1541-1566）；as-one 去重时用。 */
  same?: (a: MagpieAuthSnapshot, b: MagpieAuthSnapshot) => boolean | undefined;
  icon?: string;
  maxConcurrency?: number;
  maxAccounts?: number;
  single?: boolean;
  usageCmdOnly?: boolean;
  options?: readonly Record<string, unknown>[];
  [key: string]: unknown;
}
