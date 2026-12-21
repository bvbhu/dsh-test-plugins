/**
 * magpie / OpenCode 插件 fetch 桥（用户定案：复杂签名渠道优先复用插件 fetch）。
 *
 * 为什么放在 core：这里只做纯逻辑——调 loader、拼 URL/headers、把响应体里的
 * OpenAI SSE 翻译成 as-one 的 ChatCompletionChunk。Bun 子进程宿主、magpie
 * stdio 协议、面板/网关接线都属于宿主层，不在这个模块里。
 *
 * 用户定案「magpie 大概率要 B 方案；纯 OpenAI 兼容可以直接配置」：本模块只
 * 暴露可注入的插件钩子与 fetch，不引入 Bun / magpie 依赖；真实插件可由宿主层
 * 用 Bun 加载后把模块命名空间传进来。
 */

import { classify_openai_error } from "./openai-compat.js";
import { aggregateCompletion, normalizeUsageInts } from "./stream-aggregate.js";
import { UpstreamError } from "./types.js";
// 非 chat 方言复用 core/wire/ 的既有编解码器（用户定案「优先复用，不要重写」）：
// 只在这里做族分派，不复制 messages/responses 的转换逻辑。
import {
  createAnthropicChunkTranslator,
  anthropicErrorOf,
  toAnthropicRequest,
} from "../wire/anthropic.js";
import {
  createResponsesChunkTranslator,
  parseResponsesSseEvent,
  responsesErrorOf,
  toResponsesRequest,
} from "../wire/responses.js";
// 线路族定义统一走 core/plugin-protocol/normalize.ts（另一个代理的落点），
// 这里只做 re-export，避免两处各定义一次同义类型。
export type { PluginFamily } from "../plugin-protocol/normalize.js";
import type { PluginFamily } from "../plugin-protocol/normalize.js";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  ChatUsage,
  Upstream,
  UpstreamRequest,
} from "../gateway/types.js";

/** 插件 loader 返回的 fetch 形状（与 WHATWG fetch 兼容，允许插件自定义签名）。 */
export type PluginFetch = (
  input: string | URL | Request,
  init?: RequestInit,
) => Promise<Response>;

/** 插件 auth.loader(getAuth, provider?) 返回的连接参数。 */
export interface PluginLoaderOptions {
  baseURL?: string;
  apiKey?: string;
  headers?: Record<string, string>;
  fetch?: PluginFetch;
  [key: string]: unknown;
}

/** 传给 loader 的账户快照；绝大多数插件只关心 apiKey/key。 */
export interface PluginAuthAccount {
  apiKey?: string;
  key?: string;
  type?: string;
  [key: string]: unknown;
}

/**
 * 插件 loader 的最小签名（来自 magpie host.js 的 `options()`）：
 * `loader(async () => authCopy(key), JSON.parse(JSON.stringify(p)))`。
 */
export type PluginLoader = (
  getAuth: () => Promise<PluginAuthAccount> | PluginAuthAccount,
  provider?: Record<string, unknown>,
) => Promise<PluginLoaderOptions | null | undefined> | PluginLoaderOptions | null | undefined;

/** 本桥只认 auth.loader；其它 magpie 钩子（usage/refresh/checkin）暂不消费。 */
export interface PluginBridgeHooks {
  auth?: {
    loader?: PluginLoader;
    methods?: unknown;
    [key: string]: unknown;
  };
  [key: string]: unknown;
}

/** 模型 id 改写：可传静态映射表或函数；返回空串/undefined 表示沿用原 id。 */
export type PluginModelMap =
  | Record<string, string>
  | ((model: string) => string | undefined);

export interface PluginUpstreamDeps {
  /** 已从插件模块解析出的钩子。 */
  hooks: PluginBridgeHooks;
  /** 账户快照，传给 loader 的 getAuth。 */
  account: PluginAuthAccount;
  /** 插件 provider 配置副本，传给 loader 第二参。 */
  provider?: Record<string, unknown>;
  /** 兜底 base URL；插件 loader 给了 baseURL 时以插件为准。 */
  baseURL?: string;
  /** 默认请求头；与 loader.headers 合并，同名键以 loader 为准。 */
  defaultHeaders?: Record<string, string>;
  /** 可选模型 id 改写。 */
  modelMap?: PluginModelMap;
  /** 已知模型清单，供 hasModel 使用。 */
  models?: readonly string[];
  /** 没有插件 fetch 时使用的底层 fetch（测试可注入假函数）。 */
  fetch?: PluginFetch;
  /**
   * 线路族（docs §2.2：由插件 config.npm 推导）。缺省/未知一律 chat ——
   * 现有 plugin 渠道都是 chat，默认行为必须与改动前逐字一致。
   */
  family?: PluginFamily;
  /**
   * provider id（2026-12-13，chat.headers 用）：插件按 `input.model.providerID`
   * 判断这个钩子是否归它管 —— 不传则 chat.headers 不执行。
   */
  providerId?: string;
  /**
   * 会话 id（2026-12-13）：DSH 会话号优先；直连/探针没有会话时由调用方给
   * 固定占位（上游只要求非空，见 chatHeadersOf 注释）。
   */
  sessionId?: string;
  /**
   * 错误分类器（缺口 E，2026-12-13）：provider 级连接器分类，缺省走通用
   * `classify_openai_error`。装配层用 `getConnector(provider)` 包一层传进来。
   *
   * 为什么在这里而不是网关：非 2xx 的分类发生在 `createPluginFetch` 内部
   * （它才是拿到 Response 的那一层），网关只看得到已经分类好的错误。
   */
  classifyError?: PluginErrorClassifier;
}

/**
 * 从插件模块导出中提取钩子。兼容：
 * - `export default async () => ({...})`
 * - `module.exports = async () => ({...})`
 * - 具名导出的每个函数都是插件（magpie 规范：别导出辅助函数）
 * - `export const auth = ...`（少数插件直接把 auth 作为命名导出）
 *
 * `options` 是 plugins.json 里该项的 options（OpenCode/magpie 插件工厂第二参）。
 * 只接受「调用后带 auth / provider / config 任一字段」的结果，避免把中间件插件
 * 误当 provider（详见下方 call()）。
 */
export async function resolveHooks(
  mod: unknown,
  options: Record<string, unknown> = {},
): Promise<PluginBridgeHooks> {
  const input = {}; // 宿主层可传 client/project/directory；当前 loader 一般不依赖。
  const call = async (factory: (...args: unknown[]) => unknown): Promise<PluginBridgeHooks | null> => {
    const hooks = await factory(input, options);
    if (!hooks || typeof hooks !== "object") return null;
    // 为什么同时认 auth/provider/config：magpie 把「返回其中任一」的函数当插件
    // （host.js:1764-1781），且 Phase 1 会接住只有 config（静态模型表）的插件；
    // 仍然拒绝纯中间件插件，避免误调改请求链路的钩子（docs/magpie-host-design.md §6）。
    const candidate = hooks as Record<string, unknown>;
    if ("auth" in candidate || "provider" in candidate || "config" in candidate) {
      return hooks as PluginBridgeHooks;
    }
    // 不是钩子形状、却带 close 句柄 ⇒ 这是 page 宿主（真的起了 HTTP 服务）。
    // 当场关掉：否则等于把一个第三方服务留在 as-one 进程里（close 句柄被丢掉），
    // 与 docs/magpie-host-design.md §6 第 1 条「不做 page 插件宿主」冲突。
    const closer = candidate.close;
    if (typeof closer === "function") {
      try {
        (closer as () => void)();
      } catch {
        // 关不掉也不能盖掉真正的加载失败：这里吞掉，由上层报「找不到钩子」。
      }
    }
    return null;
  };
  if (typeof mod === "function") {
    // JS 忽略多传的参数：无参工厂也能安全接 (input, options)。
    const hooks = await call(mod as (...args: unknown[]) => unknown);
    if (hooks) return hooks;
    throw new Error("[plugin-bridge] 插件工厂没有返回 auth/provider/config 钩子");
  }
  if (mod && typeof mod === "object") {
    const o = mod as Record<string, unknown>;
    // 顶层导出对象里已有 auth（极少数插件）→ 直接当 hooks。
    if (o.auth && typeof o.auth === "object") return o as PluginBridgeHooks;

    // 候选顺序对齐 magpie 的找函数规则（host.js:1764-1781）：
    //   ① `default` 是函数 → 当工厂；
    //   ② `default` 是含 server/id/tui 的对象 → 用 `default.server` 当工厂
    //      （magpie-workrally 实测形态：`export default { id, server }`）；
    //   ③ 其余**具名导出函数**（社区约定：入口只导出一个函数，辅助函数放 _internal，
    //      docs §0.1）；
    //   ④ 其余**具名导出对象里的 server**（magpie「{server} 对象也被当插件」）。
    //
    // **顶层 `server` 导出不进候选**（2026-12-14 修，docs §1 差距矩阵第 1 行）：
    // magpie 的顶层 `server` 是 **page 插件的 HTTP 宿主**
    // （host.js:1830-1835,1866-1868），调用它会真的起一个服务，而 close 句柄
    // 会被丢掉；as-one 明确不做 page 插件宿主（docs §6 第 1 条），所以不能调它。
    //
    // 为什么不能"调了再看返回值形状"（2026-12-13 旧实现）：page 宿主的副作用发生在
    // **调用那一刻**（监听端口），事后丢弃返回值也已经在进程里起过服务了。
    //
    // **口径反转说明**（2026-12-14）：另一代理的提交 `da0a784` 引入的正是
    // 「调了再看返回值形状」那套做法（先把所有候选都调一遍，再看返回值像不像钩子）。
    // 本次把它**改回合**：顶层 `server` 根本不进候选，形状判定只发生在
    // 「已经调过某个非 page 工厂之后」。理由如上 —— page 宿主的代价在调用那一刻
    // 就付掉了，事后补救救不回来。
    //
    // 已知代价：只导出顶层 `server`、又没有 `default` 的 provider 插件会加载失败。
    // 实机核对 `~/.as-one/plugins/`（2026-12-14）：两个已装插件都不受影响 ——
    // magpie-workrally 走 ②（`export function server()` + `export default { id, server }`，
    // 同一个函数）；magpie-trae-cn 走 ③（`export const TraeCNAuthPlugin = async …`）。
    const candidates: Array<(...args: unknown[]) => unknown> = [];
    const def = o.default;
    if (typeof def === "function") {
      candidates.push(def as (...args: unknown[]) => unknown);
    } else if (def && typeof def === "object" && !Array.isArray(def)) {
      const inner = (def as Record<string, unknown>).server;
      if (typeof inner === "function") {
        candidates.push(inner as (...args: unknown[]) => unknown);
      }
    }
    for (const [key, value] of Object.entries(o)) {
      // `server` 是 page 宿主（跳过）；`default` 已按 ①② 单独处理。
      if (key === "default" || key === "server") continue;
      if (typeof value === "function") {
        candidates.push(value as (...args: unknown[]) => unknown);
      } else if (value && typeof value === "object" && !Array.isArray(value)) {
        // magpie 规则：具名导出是 `{server}` 对象时，把它当插件（host.js:1764-1781）。
        const inner = (value as Record<string, unknown>).server;
        if (typeof inner === "function") {
          candidates.push(inner as (...args: unknown[]) => unknown);
        }
      }
    }
    for (const candidate of candidates) {
      const hooks = await call(candidate);
      if (hooks) return hooks;
    }
  }
  throw new Error("[plugin-bridge] 插件导出既不是函数也不是带 auth/provider/config 的对象");
}

/** 调一次插件 loader，拿到 baseURL/apiKey/headers/fetch。 */
export async function loadPluginAuth(
  hooks: PluginBridgeHooks,
  account: PluginAuthAccount,
  provider: Record<string, unknown> = {},
): Promise<PluginLoaderOptions> {
  const loader = hooks.auth?.loader;
  if (!loader) {
    // 没有 loader 就没有签名 fetch —— 这类插件走方案 A（静态元数据）即可。
    throw new UpstreamError("auth", "[plugin-bridge] 插件未导出 auth.loader", false, 401);
  }
  const getAuth = async (): Promise<PluginAuthAccount> => account;
  const opts = (await loader(getAuth, provider)) ?? {};
  // magpie host.js options() 同款兜底：api 型账号 loader 没写 apiKey 时用账号 key。
  if (!opts.apiKey && account.type === "api") {
    opts.apiKey = account.key ?? account.apiKey;
  }
  return opts;
}

/** 白名单构造上游 body：内部字段（prompt_cache_key/streamTiming/clientSignal 等）绝不外泄。 */
export function pluginRequestBody(req: UpstreamRequest, modelMap?: PluginModelMap): Record<string, unknown> {
  const mapped = typeof modelMap === "function" ? modelMap(req.model) : modelMap?.[req.model];
  const body: Record<string, unknown> = {
    model: mapped || req.model,
    messages: req.messages,
    stream: req.stream,
  };
  if (req.temperature !== undefined) body.temperature = req.temperature;
  if (req.max_tokens !== undefined) body.max_tokens = req.max_tokens;
  if (req.top_p !== undefined) body.top_p = req.top_p;
  if (req.stop !== undefined) body.stop = req.stop;
  if (req.tools !== undefined) body.tools = req.tools;
  if (req.tool_choice !== undefined) body.tool_choice = req.tool_choice;
  if (req.reasoning_effort !== undefined) body.reasoning_effort = req.reasoning_effort;
  if (req.extra) {
    // extra 是协议扩展，但 session_id 是网关内部键，上游必须看不到。
    const { session_id: _ignored, ...passThrough } = req.extra;
    Object.assign(body, passThrough);
  }
  return body;
}

/**
 * 把 loader.baseURL / provider.base_url 拼成对应线族的端点。
 *
 * 对齐 magpie `gateway.go:12802-12815` 的 pathOf：chat → /chat/completions、
 * responses → /responses、anthropic → /v1/messages。仍保留「已经拼好完整路径
 * 就不再追加」的兼容（插件 loader 有时直接给完整端点）。
 *
 * ⚠️ anthropic 的 `/v1` 去重（2026-12-13 修）：AI SDK 惯例里 anthropic 的
 * baseURL **自带 `/v1`**（如 `https://code.phanthy.com/v1`，phanthycode
 * `index.mjs:518`），SDK 只往上拼 `/messages`。旧实现一律拼 `/v1/messages`
 * → `…/v1/v1/messages` 双 v1，上游 404/500（phanthycode 真机实测 500 空响应）。
 * 现在 base 已以 `/v1` 结尾（或 `…/v1/`）时改拼 `/messages`。
 */
export function pluginUrlOf(base: string, family: PluginFamily = "chat"): string {
  const trimmed = base.replace(/\/+$/, "");
  if (family === "anthropic") {
    // base 已含 /v1（SDK 惯例）→ 只补 /messages；否则补完整 /v1/messages。
    const suffix = /\/v1$/.test(trimmed) ? "/messages" : "/v1/messages";
    if (!trimmed) return suffix;
    if (trimmed.endsWith(suffix)) return trimmed;
    // 兼容 plugin config 的 api.url 直接写完整端点（workbuddy 的 <endpoint>/v1/messages）：
    // 虽然按 /v1 规则会拼出 /v1/messages，这里再按完整后缀去一次重，避免双拼。
    if (trimmed.endsWith("/v1/messages")) return trimmed;
    return `${trimmed}${suffix}`;
  }
  const suffix = family === "responses" ? "/responses" : "/chat/completions";
  if (!trimmed) return suffix;
  if (trimmed.endsWith(suffix)) return trimmed;
  // 兼容 plugin config 的 api.url 已经写全路径（如 <endpoint>/v2/chat/completions）：
  // 以 suffix 结尾就不再追加，避免 /chat/completions/chat/completions。
  return `${trimmed}${suffix}`;
}

/** 既有调用方的 chat 封装 —— family 缺省时与改动前逐字一致。 */
export function pluginChatUrl(base: string): string {
  return pluginUrlOf(base, "chat");
}

/**
 * 从插件 `config` 钩子写出的对象里取「API 基址」（2026-12-21，task-57）。
 *
 * 为什么需要：magpie 契约里 loader.baseURL 为空时，宿主按「模型 api.url → provider api」
 * 取端点（vendor HOOKS.md:491「baseURL 优先于模型的 api 和 provider 的 api」＝
 * baseURL 缺席时两者生效）。workbuddy-ai 的 loader 故意返回 `baseURL:""`，注释写明
 * 「a model's own api.url says where it is served」——as-one 旧桥只认 loader.baseURL，
 * 拼出相对路径 `/chat/completions` → fetch 报 `Failed to parse URL`。vendor 不可改，
 * 因此桥补这个回退。
 *
 * 只读 config 钩子写出的 cfg 对象，不联网、不依赖宿主（与 plugin-host 的
 * `providerConfigOf` 同口径）；任何异常/坏数据都吞掉返回 undefined，让调用方保留原行为。
 * 模型级优先于 provider 级：原生/Claude 模型把 Messages 端点写在
 * `models[m].provider.api`，普通模型只有 provider 级 `p.api`（workbuddy 的 `<endpoint>/v2`）。
 */
export async function pluginConfigApiBaseOf(
  hooks: PluginBridgeHooks,
  providerId: string | undefined,
  model?: string,
): Promise<string | undefined> {
  // 同一 fetch 实例内 config 钩子只跑一次（见 createPluginFetch 的 configOf 缓存）。
  // 这里直接实现收窄，调用方若需要复用可自行缓存 Promise。
  return resolveConfigApiBase(await pluginConfigProviderOf(hooks, providerId), model);
}

/** 调插件 config 钩子并取出 provider 级原始对象（纯逻辑，坏数据返回 undefined）。 */
async function pluginConfigProviderOf(
  hooks: PluginBridgeHooks,
  providerId: string | undefined,
): Promise<Record<string, unknown> | undefined> {
  const config = (hooks as Record<string, unknown>)["config"];
  if (typeof config !== "function" || !providerId) return undefined;
  try {
    // magpie config 钩子通过改写传入的 cfg 对象写结果（也可能返回 Promise）。
    const cfg: Record<string, unknown> = {};
    const out = (config as (c: Record<string, unknown>) => unknown).call(hooks, cfg);
    if (out && typeof (out as Promise<unknown>).then === "function") await out;
    const providers = cfg["provider"];
    if (!providers || typeof providers !== "object") return undefined;
    const one = (providers as Record<string, unknown>)[providerId];
    return one && typeof one === "object" ? (one as Record<string, unknown>) : undefined;
  } catch {
    // 插件 config 坏了不能阻断请求 —— 回退到旧的「相对路径」行为由上游报错处理。
    return undefined;
  }
}

/** 从 provider 级 config 对象里按模型取 api 基址（纯收窄）。 */
function resolveConfigApiBase(
  o: Record<string, unknown> | undefined,
  model?: string,
): string | undefined {
  if (!o) return undefined;
  // 模型级：原生模型把 Messages 端点写在 models[m].provider.api（vendor configModels）。
  if (model) {
    const models = o["models"];
    if (models && typeof models === "object") {
      const meta = (models as Record<string, unknown>)[model];
      const fromModel = apiUrlOf(meta);
      if (fromModel) return fromModel;
    }
  }
  // provider 级：workbuddy 的 p.api = <endpoint>/v2（chat 端点）。
  return apiUrlOf(o);
}

/**
 * 收窄 plugin config 里的 api 声明，兼容 magpie 几种常见形状：
 *   - `api: string`（provider.api / models[m].provider.api，vendor config 钩子写法）
 *   - `api: { id, url, npm }`（provider.models 的 live catalogue 条目）
 *   - `url: string`（直接给 url）
 *   - `provider: { npm, api }`（模型级嵌套，configModels 的原生模型）
 * 只接受非空字符串；坏数据返回 undefined，不猜。
 */
function apiUrlOf(value: unknown): string | undefined {
  if (!value || typeof value !== "object") return undefined;
  const o = value as Record<string, unknown>;
  const api = o["api"];
  if (typeof api === "string" && api.trim()) return api.trim();
  if (api && typeof api === "object") {
    const url = (api as Record<string, unknown>)["url"];
    if (typeof url === "string" && url.trim()) return url.trim();
  }
  const url = o["url"];
  if (typeof url === "string" && url.trim()) return url.trim();
  const nested = o["provider"];
  if (nested && typeof nested === "object") return apiUrlOf(nested);
  return undefined;
}

/**
 * 非 2xx → UpstreamError：**先问 provider 级分类器，再回落通用分类**（缺口 E）。
 *
 * 为什么分类器失败要回落而不是抛：分类只是「判据」，上游原文才是客户端该看到的
 * 东西（用户 m36329）。分类器写坏了不该让整条渠道 500。
 */
async function errorOfWith(
  response: Response,
  classifier: PluginErrorClassifier | undefined,
): Promise<UpstreamError> {
  const text = await response.text().catch(() => "");
  const headers = Object.fromEntries(response.headers.entries());
  const classified = classifyWith(text, response.status, headers, classifier);
  if (classified !== null) return classified;
  return classify_openai_error(response.status, text, headers);
}

/** 调一次注入的分类器；没给或抛错 → `null`（调用方回落通用分类）。 */
function classifyWith(
  text: string,
  status: number,
  headers: Record<string, string>,
  classifier: PluginErrorClassifier | undefined,
): UpstreamError | null {
  if (!classifier) return null;
  let body: unknown = text;
  try {
    body = JSON.parse(text);
  } catch {
    /* 保持原始文本：非 JSON 错误体（网关 HTML/纯文本）分类器也要能看 */
  }
  try {
    return classifier(status, body, headers);
  } catch {
    /* 分类器抛错 → 回落通用分类，不让分类本身成为故障源 */
    return null;
  }
}

/**
 * 2xx 但 body 其实是**拒绝** → UpstreamError（缺口 E 的 200+code 分支）。
 *
 * 为什么必须做：workbuddy 的 11128/11140 常以 `HTTP 200 + body.code` 返回
 * （参考实现 `openai-compat.ts:347-368`「HTTP 200 + 非零 code = 拒绝」）。
 * 旧路径对 200 一律当成功交给下游 → body 没有 choices → 聚合出空 completion →
 * 最终报「上游 200 但未返回任何内容(502)」：**auth 语义丢失**，冷却/熔断判据
 * 全部失真，而且看不出错（这正是缺口 E 要消灭的静默劣化）。
 *
 * ⚠️ 触发条件**必须窄**（否则会把正常答复误判成错误）：
 *   - 只在给了 provider 分类器时判定（没有分类器就没有「这家渠道的拒绝语义」，
 *     不能拿通用分类去猜 200 是错误 —— 正常 200 也可能带 code 字段）；
 *   - body 里**没有** choices/completion 这类成功载荷；
 *   - 且带 `code` 或 `error` 键（与 `completionOf` 的判据对齐）。
 * 三条同时成立才抛；分类器抛错或判成非错误时原样放行。
 *
 * 返回 `null` = 这是正常 2xx，调用方照常返回 Response。
 */
function refusalOfBody(
  text: string,
  status: number,
  headers: Record<string, string>,
  classifier: PluginErrorClassifier | undefined,
): UpstreamError | null {
  if (!classifier) return null;
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return null; // 非 JSON 的 2xx 体：不猜，交给下游照常处理
  }
  if (!body || typeof body !== "object") return null;
  const o = body as Record<string, unknown>;
  // 成功载荷在场 → 绝不是拒绝（窄判据的第 2 条）。
  if (Array.isArray(o["choices"]) || o["completion"] !== undefined) return null;
  // 拒绝标记（窄判据的第 3 条）：与 completionOf / isErrorPayload 的判据一致。
  const codeRaw = o["code"];
  const hasCode = typeof codeRaw === "number" || (typeof codeRaw === "string" && codeRaw.trim() !== "");
  if (!hasCode && !("error" in o)) return null;
  return classifyWith(text, status, headers, classifier);
}

/**
 * 错误分类器：缺口 E（2026-12-13 用户定案「补桥所有缺口」）。
 *
 * 为什么需要外部注入：`classify_openai_error` 只认 OpenAI 通用形状，而
 * as-one 的换档/冷却强依赖各家专属码 —— workbuddy 11128/11140/6004+resetAt、
 * sensenova 429 双码、codearts 业务码、qoder 10605。插件渠道如果不按自己的
 * 连接器分类，行为会**静默劣化**（不报错，只是冷却/换档判据失真），最难排查。
 *
 * 采用任务书 §缺口 E 指定的「保留错误分类连接器」做法：插件只负责签名 + 方言，
 * as-one 侧继续用 `getConnector` 注册表里的连接器分类 —— 不新造机制。
 *
 * 签名收窄成「拿到状态码 + 原始体 + 响应头 → 网关 UpstreamError」，让 core 不必
 * 依赖 AuthConnector 类型（分类器由宿主层用连接器包一层传进来）。
 */
export type PluginErrorClassifier = (
  status: number,
  body: unknown,
  headers: Record<string, string>,
) => UpstreamError;

function headersOf(response: Response): Record<string, string> {
  return Object.fromEntries(response.headers.entries());
}

interface ChunkMeta {
  id: string;
  created: number;
  model: string;
}

/** 把一段 SSE 文本里的 data 行解析成 OpenAI chunk（跳过心跳/非 JSON 行）。 */
export async function* pluginChunks(
  response: Response,
  meta: ChunkMeta,
): AsyncGenerator<ChatCompletionChunk> {
  if (!response.body) {
    const text = await response.text().catch(() => "");
    const payload = parseJson(text);
    if (payload) {
      const chunk = chunkOf(payload, meta);
      if (chunk) yield chunk;
    }
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        if (line.startsWith("data:")) {
          const data = line.slice(5).trim();
          if (data === "[DONE]") {
            await reader.cancel().catch(() => {});
            return;
          }
          const payload = parseJson(data);
          if (payload === null) continue;
          if (isErrorPayload(payload)) {
            throw new UpstreamError(
              "bad_request",
              "[plugin-bridge] 流内错误",
              false,
              200,
              undefined,
              { status: 200, text: JSON.stringify(payload), json: payload },
            );
          }
          const chunk = chunkOf(payload, meta);
          if (chunk) yield chunk;
        }
      }
    }
    const tail = buf.trim();
    if (tail.startsWith("data:")) {
      const data = tail.slice(5).trim();
      if (data && data !== "[DONE]") {
        const chunk = chunkOf(parseJson(data), meta);
        if (chunk) yield chunk;
      }
    }
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // cancel 之后无锁可还：正常收尾。
    }
  }
}

function parseJson(text: string): unknown {
  try {
    return JSON.parse(text);
  } catch {
    return null;
  }
}

function isErrorPayload(value: unknown): value is { error: unknown } {
  return typeof value === "object" && value !== null && "error" in value;
}

/** 标准 OpenAI chunk 或只带 usage 的尾块 → 统一形状。 */
function chunkOf(value: unknown, meta: ChunkMeta): ChatCompletionChunk | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  const rawUsage = o.usage && typeof o.usage === "object" ? o.usage as Record<string, unknown> : undefined;
  // 有些插件把 usage 单独放一块（没有 choices）：必须保留，否则计费显示 0。
  if (!Array.isArray(o.choices) && !rawUsage) return null;
  return {
    id: typeof o.id === "string" ? o.id : meta.id,
    object: "chat.completion.chunk",
    created: typeof o.created === "number" ? o.created : meta.created,
    model: typeof o.model === "string" ? o.model : meta.model,
    choices: Array.isArray(o.choices) ? o.choices as ChatCompletionChunk["choices"] : [],
    ...(rawUsage ? { usage: normalizeUsageInts(rawUsage) } : {}),
  };
}

/** 非流式 JSON → ChatCompletion（usage 缺失时按 OpenAI 口径补 total）。 */
function completionOf(value: unknown, meta: ChunkMeta): ChatCompletion | null {
  if (!value || typeof value !== "object") return null;
  const o = value as Record<string, unknown>;
  // 错误体 often 没有 choices：必须在形状检查之前抛，否则会静默聚成空 completion。
  if (isErrorPayload(o)) {
    throw new UpstreamError("bad_request", "[plugin-bridge] 上游返回错误", false, 200, undefined, {
      status: 200,
      text: JSON.stringify(o),
      json: o,
    });
  }
  if (!Array.isArray(o.choices)) return null;
  const rawUsage = o.usage && typeof o.usage === "object" ? o.usage as Record<string, unknown> : undefined;
  return {
    id: typeof o.id === "string" ? o.id : meta.id,
    object: "chat.completion",
    created: typeof o.created === "number" ? o.created : meta.created,
    model: typeof o.model === "string" ? o.model : meta.model,
    choices: o.choices as ChatCompletion["choices"],
    ...(rawUsage ? { usage: normalizeUsageInts(rawUsage) as ChatUsage } : {}),
  };
}

function headerValue(headers: HeadersInit | undefined, name: string): string | undefined {
  if (!headers) return undefined;
  if (headers instanceof Headers) return headers.get(name) ?? undefined;
  if (Array.isArray(headers)) {
    const hit = headers.find(([k]) => k.toLowerCase() === name.toLowerCase());
    return hit?.[1];
  }
  const hit = Object.entries(headers).find(([k]) => k.toLowerCase() === name.toLowerCase());
  return hit?.[1];
}

/**
 * 非 chat 族的请求体：复用 core/wire/ 的编解码器，绝不在这里复制转换逻辑。
 *
 * 为什么把 modelMap 放在这里做：wire 编解码器收的是**上游模型串**，
 * 与网关 `bodyForProtocol` 的口径一致（见 gateway-upstream-body.ts）。
 */
function encodePluginBody(
  family: PluginFamily,
  req: UpstreamRequest,
  modelMap: PluginModelMap | undefined,
): Record<string, unknown> {
  const base = pluginRequestBody(req, modelMap);
  if (family === "chat") return base;
  const model = String(base["model"] ?? req.model ?? "");
  if (family === "anthropic") {
    // 与 wire/index.ts 的 ANTHROPIC_CODEC 同口径：默认 quirks（MiniMax 实测形态）。
    return toAnthropicRequest(base, model);
  }
  return toResponsesRequest(base, model);
}

/** 逐行读响应体（与 gateway-upstream-stream.ts 的 rawLines 同口径，core 内自持）。 */
async function* rawLinesOf(response: Response): AsyncGenerator<string> {
  if (!response.body) {
    const text = await response.text().catch(() => "");
    if (text.trim()) yield text.trim();
    return;
  }
  const reader = response.body.getReader();
  const decoder = new TextDecoder();
  let buf = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buf += decoder.decode(value, { stream: true });
      let nl: number;
      while ((nl = buf.indexOf("\n")) >= 0) {
        const line = buf.slice(0, nl).trim();
        buf = buf.slice(nl + 1);
        yield line;
        if (isSseDone(line)) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
    }
    const tail = buf.trim();
    if (tail) yield tail;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // cancel 之后无锁可还：正常收尾。
    }
  }
}

function isSseDone(line: string): boolean {
  return line.startsWith("data:") && line.slice("data:".length).trim() === "[DONE]";
}

function sseDataPayload(line: string): unknown {
  if (!line.startsWith("data:")) return null;
  const data = line.slice("data:".length).trim();
  if (data === "" || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/** rawLines 的别名：让族翻译器的调用点与网关同名，便于对照。 */
const rawLines = rawLinesOf;

/**
 * 非 chat 的 SSE 帧翻译：`createAnthropicChunkTranslator` / `createResponsesChunkTranslator`
 * 都只认逻辑事件对象，行 → 事件的拆帧在这里复用网关同款口径。
 */
async function* translatedChunks(
  response: Response,
  family: PluginFamily,
  meta: ChunkMeta,
): AsyncGenerator<ChatCompletionChunk> {
  if (family === "anthropic") {
    const tr = createAnthropicChunkTranslator({
    completionId: meta.id,
    created: meta.created,
    model: meta.model,
  });
    for await (const line of rawLines(response)) {
      if (isSseDone(line)) return;
      const ev = sseDataPayload(line);
      if (!ev || typeof ev !== "object") continue;
      const failure = anthropicErrorOf(ev);
      if (failure !== null) {
        throw new UpstreamError("bad_request", `[plugin-bridge] anthropic 流内错误:${failure}`, false, 502);
      }
      for (const chunk of tr.handle(ev)) yield chunk as ChatCompletionChunk;
      if (tr.finished) return;
    }
    return;
  }
  const tr = createResponsesChunkTranslator({
    completionId: meta.id,
    created: meta.created,
    model: meta.model,
  });
  const state: import("../wire/responses.js").ResponsesSseState = {};
  for await (const line of rawLines(response)) {
    if (isSseDone(line)) return;
    const ev = parseResponsesSseEvent(line, state);
    if (ev === null) continue;
    const failure = responsesErrorOf(ev);
    if (failure !== null) {
      throw new UpstreamError("bad_request", `[plugin-bridge] responses 流内错误:${failure}`, false, 502);
    }
    for (const chunk of tr.handle(ev)) yield chunk;
    if (tr.finished) return;
  }
}

/**
 * 非流式 body → completion：Messages/Responses 都是恒流式，这里把 SSE 聚合回
 * chat.completion（与网关 complete() 对这两族的处理同款，不另造 JSON 分支）。
 */
async function completionFromWire(
  response: Response,
  family: PluginFamily,
  meta: ChunkMeta,
): Promise<ChatCompletion> {
  return aggregateCompletion(translatedChunks(response, family, meta), {
    model: meta.model,
    completionId: meta.id,
    created: meta.created,
  });
}

/**
 * 把 loader/fetch 包成 as-one 的 Upstream fetch。
 *
 * 为什么单独暴露：网关的 stream/complete 两条路都已经围绕 `Response` 建好，
 * 注入 fetch 比在网关里塞一个 Upstream 分支侵入小得多（用户 m02230 定案「都做」）。
 */
export function createPluginFetch(deps: PluginUpstreamDeps): PluginFetch {
  const { hooks, account, provider = {}, modelMap, family = "chat" } = deps;
  let cached: Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> | null = null;
  // config 钩子只读、可能 async，且加载期 host 已经调过一次（familyOf）——
  // 每个 fetch 实例缓存一次，避免每个请求都重跑插件 config（workbuddy 的 config
  // 会 merge 一份很大的模型表，重跑浪费且可能触发副作用）。
  let configProviderCached: Promise<Record<string, unknown> | undefined> | null = null;
  const configProvider = (): Promise<Record<string, unknown> | undefined> => {
    configProviderCached ??= pluginConfigProviderOf(hooks, deps.providerId);
    return configProviderCached;
  };
  const resolved = (): Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> => {
    cached ??= loadPluginAuth(hooks, account, provider).then(async (opts) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        ...(deps.defaultHeaders ?? {}),
        ...(opts.headers ?? {}),
      };
      if (opts.apiKey && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
        headers.Authorization = `Bearer ${opts.apiKey}`;
      }
      // chat.headers 钩子（2026-12-13 补，magpie host.js:4481-4515 的请求头链
      // 第四层：sdk → loader → gateway → chat.headers）。phanthycode 靠它把
      // magpie 会话 id 写进 `x-phanthycode-session`，其 fetch 再翻译成官方的
      // `x-claude-code-session-id` —— 上游验签（desktop-inference-v2 canonical
      // 12 段里有它）**必须**非空，没有就是 500 空响应（真机实测）。
      const chatHeadersOf = (hooks as Record<string, unknown>)["chat.headers"];
      if (typeof chatHeadersOf === "function" && deps.providerId) {
        const output: { headers?: Record<string, unknown> } = { headers: {} };
        const input = {
          sessionID: deps.sessionId ?? "",
          model: { providerID: deps.providerId },
          provider: { info: { id: deps.providerId } },
        };
        try {
          const r = (chatHeadersOf as (i: unknown, o: unknown) => unknown)(input, output);
          // 钩子可能是 async（phanthycode 是）—— 等它写完 output。
          if (r && typeof (r as Promise<unknown>).then === "function") await r;
          for (const [k, v] of Object.entries(output.headers ?? {})) {
            if (typeof v === "string") headers[k] = v;
          }
        } catch {
          // chat.headers 失败不阻断请求：它只是加头，坏了让上游自己说。
        }
      }
      const fetchFn = opts.fetch ?? deps.fetch ?? globalThis.fetch.bind(globalThis);
      return {
        // 优先级（magpie HOOKS.md:491）：loader.baseURL > 显式 baseURL > 模型/provider api。
        // 空串一律当「没给」，不再拼出相对路径 /chat/completions。
        baseURL: opts.baseURL || deps.baseURL || "",
        headers,
        fetchFn: fetchFn as PluginFetch,
      };
    });
    return cached;
  };

  return async (_input, init) => {
    const r = await resolved();
    // ⚠️ 网关注入路径：调用方（src/gateway-upstream.ts）已经用 bodyForProtocol
    // 做过白名单、钳 max_tokens、装 stream_options；这里再重建一次只会丢字段
    // （response_format / parallel_tool_calls / modalities …），所以 raw body
    // 原样透传，只在显式给了 modelMap 时改写 model id。
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    // 模型级 api.url 要按**逻辑模型名**查（插件 config.models 用逻辑 id），
    // 不是 modelMap 改写后的上游 id —— 先记下来再改写。
    const logicalModel = String(payload.model ?? "");
    if (modelMap) {
      const mapped = typeof modelMap === "function" ? modelMap(String(payload.model ?? "")) : modelMap[String(payload.model ?? "")];
      if (mapped) payload.model = mapped;
    }
    // loader.baseURL 为空时回退到插件 config 的模型/provider api（缓存的 config 对象）。
    const apiBase = r.baseURL || resolveConfigApiBase(await configProvider(), logicalModel) || "";
    const headers: Record<string, string> = {
      ...r.headers,
      ...(headerValue(init?.headers, "accept") ? { Accept: headerValue(init?.headers, "accept") as string } : {}),
    };
    const response = await r.fetchFn(pluginUrlOf(apiBase, family), {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      ...(init?.signal ? { signal: init.signal } : {}),
    });
    if (!response.ok) throw await errorOfWith(response, deps.classifyError);
    // ⚠️ 200 + body.code 的拒绝形态（缺口 E）：只在**非流式**响应上判 ——
    // 流式体是一次性的 SSE 流，读掉它就毁了后续解析（见 refusalOfBody 注释）。
    // 流式路径的等价判据在下游 `completionOf` / 流内 error 帧里。
    const isStreamResponse = (response.headers.get("content-type") ?? "").includes("text/event-stream");
    if (!isStreamResponse && deps.classifyError) {
      const text = await response.clone().text().catch(() => "");
      const refusal = refusalOfBody(text, response.status, headersOf(response), deps.classifyError);
      if (refusal !== null) throw refusal;
    }
    return response;
  };
}

/**
 * 创建一个把请求委托给插件 fetch 的 Upstream（给不经过网关的调用方用）。
 */
export function createPluginUpstream(deps: PluginUpstreamDeps): Upstream {
  const { models, family = "chat", modelMap } = deps;
  const fetchFn = createPluginFetch(deps);
  const metaBase: ChunkMeta = {
    id: `chatcmpl-plugin-${Date.now().toString(36)}`,
    created: Math.floor(Date.now() / 1000),
    model: "",
  };

  return {
    async *stream(req) {
      // 非网关注入路径：按线路族组 body —— chat 保持原白名单形状，
      // anthropic/responses 复用 core/wire 的编码器（用户定案「优先复用」）。
      const body = encodePluginBody(family, { ...req, stream: true }, modelMap);
      const response = await fetchFn("", {
        method: "POST",
        headers: { Accept: "text/event-stream" },
        body: JSON.stringify(body),
        signal: req.clientSignal,
      });
      const meta: ChunkMeta = { ...metaBase, model: req.model };
      if (family === "chat") {
        yield* pluginChunks(response, meta);
      } else {
        yield* translatedChunks(response, family, meta);
      }
    },
    async complete(req) {
      const body = encodePluginBody(family, { ...req, stream: false }, modelMap);
      const response = await fetchFn("", {
        method: "POST",
        headers: { Accept: family === "chat" ? "application/json" : "text/event-stream" },
        body: JSON.stringify(body),
        signal: req.clientSignal,
      });
      const meta: ChunkMeta = { ...metaBase, model: req.model };
      if (family === "chat") {
        const text = await response.text();
        const payload = parseJson(text);
        const direct = completionOf(payload, meta);
        if (direct) return direct;
        // 少数插件即使 stream=false 也回 SSE：按流聚合兜底。
        const chunks = pluginChunks(
          new Response(text, { status: 200, headers: headersOf(response) }),
          meta,
        );
        return aggregateCompletion(chunks, { model: req.model, completionId: meta.id, created: meta.created });
      }
      // Messages/Responses 恒流式（wire 层定案）：即使 req.stream=false 也回 SSE。
      return completionFromWire(response, family, meta);
    },
    hasModel(model) {
      return models ? models.includes(model) : undefined;
    },
  };
}
