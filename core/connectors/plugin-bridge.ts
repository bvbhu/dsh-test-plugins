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
 * - 具名导出的每个函数都是插件（magpie 规范：别导出辅助函数）
 * - `export const auth = ...`（少数插件直接把 auth 作为命名导出）
 *
 * `options` 是 plugins.json 里该项的 options（OpenCode/magpie 插件工厂第二参）。
 * 只接受「调用后带 auth」的结果，避免把中间件插件误当 provider。
 */
export async function resolveHooks(
  mod: unknown,
  options: Record<string, unknown> = {},
): Promise<PluginBridgeHooks> {
  const input = {}; // 宿主层可传 client/project/directory；当前 loader 一般不依赖。
  const call = async (factory: (...args: unknown[]) => unknown): Promise<PluginBridgeHooks | null> => {
    const hooks = await factory(input, options);
    return hooks && typeof hooks === "object" && "auth" in (hooks as object)
      ? (hooks as PluginBridgeHooks)
      : null;
  };
  if (typeof mod === "function") {
    // JS 忽略多传的参数：无参工厂也能安全接 (input, options)。
    const hooks = await call(mod as (...args: unknown[]) => unknown);
    if (hooks) return hooks;
    throw new Error("[plugin-bridge] 插件工厂没有返回 auth 钩子");
  }
  if (mod && typeof mod === "object") {
    const o = mod as Record<string, unknown>;
    const candidates: unknown[] = [o.default, o.server];
    candidates.push(...Object.values(o).filter((v) => typeof v === "function"));
    // 顶层导出对象里已有 auth（极少数插件）→ 直接当 hooks。
    if (o.auth && typeof o.auth === "object") return o as PluginBridgeHooks;
    for (const candidate of candidates) {
      if (typeof candidate !== "function") continue;
      const hooks = await call(candidate as (...args: unknown[]) => unknown);
      if (hooks) return hooks;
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
 * 造一个可被网关注入的 fetch：调用方仍按标准 `fetch(input, init)` 调，桥把
 * `init.body` 重建成插件请求并委托给插件 loader 的 fetch 签名。
 *
 * 为什么单独暴露：网关的 stream/complete 两条路都已经围绕 `Response` 建好，
 * 注入 fetch 比在网关里塞一个 Upstream 分支侵入小得多（用户 m02230 定案「都做」）。
 */
export function createPluginFetch(deps: PluginUpstreamDeps): PluginFetch {
  const { hooks, account, provider = {}, modelMap } = deps;
  let cached: Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> | null = null;
  const resolved = (): Promise<{ baseURL: string; headers: Record<string, string>; fetchFn: PluginFetch }> => {
    cached ??= loadPluginAuth(hooks, account, provider).then((opts) => {
      const headers: Record<string, string> = {
        "Content-Type": "application/json",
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

  return async (_input, init) => {
    const r = await resolved();
    // ⚠️ 网关注入路径：调用方（src/gateway-upstream.ts）已经用 bodyForProtocol
    // 做过白名单、钳 max_tokens、装 stream_options；这里再重建一次只会丢字段
    // （response_format / parallel_tool_calls / modalities …），所以 raw body
    // 原样透传，只在显式给了 modelMap 时改写 model id。
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    const payload = JSON.parse(rawBody) as Record<string, unknown>;
    if (modelMap) {
      const mapped = typeof modelMap === "function" ? modelMap(String(payload.model ?? "")) : modelMap[String(payload.model ?? "")];
      if (mapped) payload.model = mapped;
    }
    const headers: Record<string, string> = {
      ...r.headers,
      ...(headerValue(init?.headers, "accept") ? { Accept: headerValue(init?.headers, "accept") as string } : {}),
    };
    const response = await r.fetchFn(pluginChatUrl(r.baseURL), {
      method: "POST",
      headers,
      body: JSON.stringify(payload),
      ...(init?.signal ? { signal: init.signal } : {}),
    });
    if (!response.ok) throw await errorOf(response);
    return response;
  };
}

/**
 * 创建一个把请求委托给插件 fetch 的 Upstream（给不经过网关的调用方用）。
 */
export function createPluginUpstream(deps: PluginUpstreamDeps): Upstream {
  const { models } = deps;
  const fetchFn = createPluginFetch(deps);
  const metaBase: ChunkMeta = {
    id: `chatcmpl-plugin-${Date.now().toString(36)}`,
    created: Math.floor(Date.now() / 1000),
    model: "",
  };

  return {
    async *stream(req) {
      // 非网关注入路径：这里先用白名单裁掉内部字段，再交给 createPluginFetch 透传。
      const response = await fetchFn("", {
        method: "POST",
        headers: { Accept: "text/event-stream" },
        body: JSON.stringify(pluginRequestBody({ ...req, stream: true })),
        signal: req.clientSignal,
      });
      const meta: ChunkMeta = { ...metaBase, model: req.model };
      yield* pluginChunks(response, meta);
    },
    async complete(req) {
      const response = await fetchFn("", {
        method: "POST",
        headers: { Accept: "application/json" },
        body: JSON.stringify(pluginRequestBody({ ...req, stream: false })),
        signal: req.clientSignal,
      });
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
