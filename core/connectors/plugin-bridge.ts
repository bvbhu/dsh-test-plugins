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
}

/**
 * 从插件模块导出中提取钩子。兼容：
 * - `export default async () => ({...})`
 * - `module.exports = async () => ({...})`
 * - `export const auth = ...`（少数插件直接把 auth 作为命名导出）
 */
export async function resolveHooks(mod: unknown): Promise<PluginBridgeHooks> {
  if (typeof mod === "function") {
    return (await mod()) as PluginBridgeHooks;
  }
  if (mod && typeof mod === "object") {
    const o = mod as Record<string, unknown>;
    const candidate = o.default ?? o;
    if (typeof candidate === "function") {
      return (await candidate()) as PluginBridgeHooks;
    }
    if (o.auth && typeof o.auth === "object") {
      return o as PluginBridgeHooks;
    }
  }
  throw new Error("[plugin-bridge] 插件导出既不是函数也不是带 auth 的对象");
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

/** 把 loader.baseURL / provider.base_url 拼成 chat completions 端点。 */
export function pluginChatUrl(base: string): string {
  const trimmed = base.replace(/\/+$/, "");
  if (!trimmed) return "/chat/completions";
  if (trimmed.endsWith("/chat/completions")) return trimmed;
  return `${trimmed}/chat/completions`;
}

/** 错误响应 → UpstreamError（带上游原文，供网关逐字透传）。 */
async function errorOf(response: Response): Promise<UpstreamError> {
  const text = await response.text().catch(() => "");
  const headers = Object.fromEntries(response.headers.entries());
  return classify_openai_error(response.status, text, headers);
}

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

/**
 * 创建一个把请求委托给插件 fetch 的 Upstream。
 *
 * 注意：这是可注入的核心实现，**不含网关接线**。要真正以
 * `protocol: "plugin"` 被调度，还需宿主层把 provider 配置（插件路径、账号、
 * 模型映射）投影进注册表并在此处构造实例——那一步留给 lead 拍板。
 */
export function createPluginUpstream(deps: PluginUpstreamDeps): Upstream {
  const { hooks, account, provider = {}, modelMap, models } = deps;
  const metaBase: ChunkMeta = {
    id: `chatcmpl-plugin-${Date.now().toString(36)}`,
    created: Math.floor(Date.now() / 1000),
    model: "",
  };

  let cached: Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> | null = null;
  const resolved = (): Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> => {
    cached ??= loadPluginAuth(hooks, account, provider).then((opts) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
        "Accept": "application/json",
        ...(deps.defaultHeaders ?? {}),
        ...(opts.headers ?? {}),
      };
      if (opts.apiKey && !Object.keys(headers).some((k) => k.toLowerCase() === "authorization")) {
        headers.Authorization = `Bearer ${opts.apiKey}`;
      }
      const fetchFn = opts.fetch ?? deps.fetch ?? globalThis.fetch.bind(globalThis);
      return {
        baseURL: opts.baseURL || deps.baseURL || "",
        headers,
        fetchFn: fetchFn as PluginFetch,
      };
    });
    return cached;
  };

  const send = async (req: UpstreamRequest): Promise<Response> => {
    const r = await resolved();
    const body = pluginRequestBody(req, modelMap);
    // 不能改缓存里的 headers：同一实例先 stream 再 complete 时 Accept 会残留。
    const headers: Record<string, string> = {
      ...r.headers,
      Accept: req.stream ? "text/event-stream" : "application/json",
    };
    const init: RequestInit = {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(req.clientSignal ? { signal: req.clientSignal } : {}),
    };
    const response = await r.fetchFn(pluginChatUrl(r.baseURL), init);
    if (!response.ok) throw await errorOf(response);
    return response;
  };

  return {
    async *stream(req) {
      const response = await send({ ...req, stream: true });
      const meta: ChunkMeta = { ...metaBase, model: req.model };
      yield* pluginChunks(response, meta);
    },
    async complete(req) {
      const response = await send({ ...req, stream: false });
      const meta: ChunkMeta = { ...metaBase, model: req.model };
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
    },
    hasModel(model) {
      return models ? models.includes(model) : undefined;
    },
  };
}
