/**
 * DSH → 本地 4000 网关的 HTTP Upstream —— 2026-12-17 用户定案
 * 「把网关给 dsh 提供的模型改为 4000 端口」。
 *
 * 为什么不是改 DSH 侧 provider：DSH 通过 `registerAdapter(["as-one"])` 把请求
 * 直接交给进程内 adapter（`llm-adapter.ts` 的 `stream()`），不会自己发 HTTP，
 * 也就不会在 bili/bill 的出口 fetch 记录里留下 4000。这里把 adapter 的
 * 上游替换成「打本机固定端口网关」的 Upstream，让请求真的走
 * `http://127.0.0.1:4000/v1/chat/completions`（端口/host 取网关行同一份
 * setting 快照）。4000 未启动 / 超时 / 连接失败时自动回落进程内直连。
 *
 * 防 self-loop：本地 server 的 chat handler 仍走 `rt.resolveUpstream()` 打真实
 * provider，因此这条 HTTP 请求绝不会被本机网关再打回自己。
 */

import type {
  ChatCompletion,
  ChatCompletionChunk,
  Upstream,
  UpstreamRequest,
  UpstreamRawResponse,
} from "@as-one/core/src/gateway/types.js";
import { RAW_BODY_MAX, UpstreamError } from "@as-one/core/src/gateway/types.js";
import { bodyFor } from "./gateway-upstream-body.js";

export interface LocalPortUpstreamOptions {
  port: number;
  host?: string;
  /** 网关 key（external-port 的 requireKey）：空 = 未配置鉴权，服务端也放行。 */
  getKey?: () => string | undefined | null;
  /** 测试注入点：假 fetch（不把请求发到真实端口）。 */
  fetchImpl?: typeof fetch;
  /**
   * 「本地端口没起来」的快速回落不再靠这个超时实现 —— TCP 连接失败
   * （ECONNREFUSED/ECONNRESET）本来就会立即 reject。真正需要限时的是
   * 「连上了但上游首字慢」，而那恰恰**不该**掐断（模型首字常 30–42s，
   * 网关自己的首字节/空闲超时才是兜底）。0 = 不限时（默认）；
   * 测试显式传值时仍生效。
   */
  fetchTimeoutMs?: number;
  logger?: { warn?(message: string): void };
}

/**
 * 本地网关自己鉴权拒了（401/403）。
 *
 * 为什么不回落直连（2026-12-18 实测回归）：401 是**本机配置问题**（adapter 没带
 * 上 key），不是「本地端口不可用」。若回落直连，同一个模型请求会被打两次——
 * 用户看到的是「发一条消息问两遍」；而直连成功又会把真实故障藏起来。
 * 鉴权失败原样抛给宿主，让它显示错误（与「本地网关不可用 → 落回直连」区分开）。
 */
export class LocalPortAuthError extends UpstreamError {
  constructor(statusCode: number, message: string, raw?: UpstreamRawResponse) {
    super("auth", message, { statusCode, ...(raw ? { raw } : {}) });
  }
}

/**
 * 本地端口这一跳**已经拿到响应**之后发生的失败：网关回了非 2xx、响应体缺失、
 * SSE 解析错、流在首块前中断……
 *
 * 为什么单独一类（2026-12-19 用户报「运行中 2 条在途」的根因修复）：
 * 这类失败意味着请求**已经真的发到上游**（或网关已给了结论）。此时若回落
 * 直连，同一份请求会被打两遍：上游被调两遍、token 扣两份、并发槽占两份，
 * 面板「运行中」就显示两条在途（成对两行的 prompt_tokens 完全相等即铁证）。
 * 只有**连接层**失败（fetch 本身 reject：ECONNREFUSED / fetch failed / socket）
 * 才是「端口这跳没走通」，才允许回落。判据靠这个类型，不靠「首块产出前」。
 */
export class LocalPortUpstreamError extends UpstreamError {
  constructor(message: string, statusCode?: number, raw?: UpstreamRawResponse) {
    // kind 固定 "upstream"：这类失败的 HTTP 出口本来就该是 5xx（请求已发出、
    // 网关/解析给了坏结论），具体状态码由 statusCode 携带。
    super("upstream", message, {
      ...(statusCode !== undefined ? { statusCode } : {}),
      ...(raw ? { raw } : {}),
    });
  }
}

/** 只提示一次「本地网关不可用，已回落直连」，避免每条请求刷日志。 */
let warnedFallback = false;
/** 测试复位一次性告警标志。 */
export function resetLocalPortFallbackWarning(): void {
  warnedFallback = false;
}

function warnFallback(logger: LocalPortUpstreamOptions["logger"], error: unknown): void {
  if (warnedFallback) return;
  warnedFallback = true;
  const message = error instanceof Error ? error.message : String(error);
  logger?.warn?.(
    `[as-one] DSH 请求走本地 4000 网关失败，已回落进程内直连（本次仅告警一次）：${message}`,
  );
}

/**
 * 把网关侧 UpstreamRequest 转成对外 /v1/chat/completions 的 body。
 *
 * `bodyFor` 只挑白名单字段、摘掉 session_id/prompt_cache_key 这些内部键，
 * 正好是 OpenAI 兼容 HTTP 入口需要的形状；补 stream_options 让 usage 不丢。
 */
export function localPortBodyOf(req: UpstreamRequest): Record<string, unknown> {
  const body = bodyFor(req);
  if (req.stream === true) {
    body.stream_options = { include_usage: true };
  }
  return body;
}

export function headersOf(key: string | undefined, req: UpstreamRequest): Record<string, string> {
  // 标记 adapter → 本地 4000 网关的内部转发；网关已由 adapter 记账时不得再重复记一笔。
  const headers: Record<string, string> = {
    "Content-Type": "application/json",
    "x-as-one-internal-forward": "1",
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  // 本地 4000 端口这一跳必须**显式传会话号**：`localPortBodyOf` 走 bodyFor
  // 白名单，session_id 会被摘掉，服务端 deriveSessionId 只能按内容哈希
  // 派生 `lnx-*` 派生会话（面板「-」分组、请求不归入会话）。extra 里带着
  // 的会话号在这里透传回去。
  const sessionId = req.extra?.session_id;
  if (typeof sessionId === "string") {
    const trimmed = sessionId.trim();
    if (trimmed.length > 0) headers["x-as-one-session-id"] = trimmed;
  }
  // bili/bill 的来源归因：网关 chat handler 用 x-bili-* 头判 origin/purpose。
  // 本地端口转发时把 adapter 已知的来源字段带到网关，避免 bill 统计丢归因。
  const source = req.requestSource;
  if (source?.purpose) headers["x-bili-plugin-purpose"] = source.purpose;
  if (source?.agent) headers["x-bili-plugin-agent"] = source.agent;
  if (source?.conversation) headers["x-bili-plugin-conversation"] = source.conversation;
  return headers;
}
/** 解析 SSE 文本为一个个 ChatCompletionChunk（与 forwardStream 同一帧格式）。 */
export async function* parseChatSse(
  body: ReadableStream<Uint8Array>,
): AsyncGenerator<ChatCompletionChunk> {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffered = "";
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      // SSE 以空行分帧；按 \n\n 切（也兼容 \r\n）。
      buffered = buffered.replace(/\r\n/g, "\n");
      let cut: number;
      while ((cut = buffered.indexOf("\n\n")) !== -1) {
        const frame = buffered.slice(0, cut);
        buffered = buffered.slice(cut + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "" || data === "[DONE]") continue;
          yield JSON.parse(data) as ChatCompletionChunk;
        }
      }
    }
    buffered += decoder.decode();
    for (const line of buffered.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data !== "" && data !== "[DONE]") yield JSON.parse(data) as ChatCompletionChunk;
    }
  } finally {
    reader.releaseLock();
  }
}

/** 非流式：把 SSE 聚合回一个 ChatCompletion（与 core forwardStream 同口径）。 */
function aggregateCompletion(
  chunks: ChatCompletionChunk[],
  model: string,
): ChatCompletion {
  const messages: Array<Record<string, unknown>> = [];
  let usage: Record<string, unknown> | undefined;
  for (const chunk of chunks) {
    if (chunk.usage) usage = chunk.usage as unknown as Record<string, unknown>;
    for (const choice of chunk.choices ?? []) {
      const index = choice.index ?? 0;
      const slot = (messages[index] ??= { role: "assistant", content: "", tool_calls: [] });
      const delta = choice.delta as Record<string, unknown>;
      if (typeof delta?.content === "string") slot.content = `${String(slot.content)}${delta.content}`;
      if (typeof delta?.reasoning_content === "string") {
        slot.reasoning_content = `${String(slot.reasoning_content ?? "")}${delta.reasoning_content}`;
      }
      for (const call of (delta?.tool_calls ?? []) as Array<Record<string, unknown>>) {
        (slot.tool_calls as unknown[]).push(call);
      }
    }
  }
  return {
    id: `chatcmpl-local-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1000),
    model,
    choices: messages.slice(0, 1).map((message, index) => ({
      index,
      message: {
        role: "assistant",
        content: String(message.content ?? ""),
        ...(message.reasoning_content ? { reasoning_content: message.reasoning_content } : {}),
        ...((message.tool_calls as unknown[]).length > 0 ? { tool_calls: message.tool_calls } : {}),
      },
      finish_reason: "stop",
    })),
    ...(usage ? { usage } : {}),
  } as ChatCompletion;
}

/**
 * 建一个「打本地固定端口」的 Upstream；`try` 失败时由调用方回落到原直连 upstream。
 *
 * 注意：只在**建立连接/响应返回前**的失败才回落；一旦 SSE 已经开始产出 chunk，
 * 流中途失败必须抛错（translateStream 会关块），不能切回直连重放一遍响应。
 */
export function createLocalPortUpstream(opts: LocalPortUpstreamOptions): Upstream {
  const host = opts.host ?? "127.0.0.1";
  const base = `http://${host}:${opts.port}/v1/chat/completions`;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;

 function request(req: UpstreamRequest): Promise<Response> {
    // 不再用「N 秒 abort」掐慢模型（2026-12-19 修复）：as-one 网关是惰性
    // 响应头，fetch() 要等首块才 resolve，模型首字 30–42s 时 5s 定时器会
    // abort 一个**健康**的连接，网关侧记成「客户端断开」，withLocalPortFallback
    // 又回落直连 ⇒ 同一次对话两条在途。「本地端口没起来」仍能快速回落：
    // 那走的是 TCP 层立即 reject（ECONNREFUSED），不依赖这个定时器。
    // 兜底交给网关自己的首字节(90s)/空闲(300s)超时；客户端真断开由
    // req.clientSignal 表达。显式传 fetchTimeoutMs（仅测试）时才限时。
    const controller = new AbortController();
    const timer =
      opts.fetchTimeoutMs && opts.fetchTimeoutMs > 0
        ? setTimeout(() => controller.abort(), opts.fetchTimeoutMs)
        : undefined;
    const signal = req.clientSignal
      ? AbortSignal.any([req.clientSignal, controller.signal])
      : controller.signal;
    return fetchFn(base, {
      method: "POST",
      headers: headersOf(opts.getKey?.() ?? undefined, req),
      body: JSON.stringify(localPortBodyOf(req)),
      signal,
    }).finally(() => {
      if (timer !== undefined) clearTimeout(timer);
    });
  }

 function toUpstreamError(err: unknown): UpstreamError {
    const message = err instanceof Error ? err.message : String(err);
    return new UpstreamError("connection", message, { statusCode: 502 });
  }

  async function checkResponse(res: Response): Promise<void> {
    if (res.ok) return;
    // 错误体只进异常 raw，供宿主展示原文并提取 request_id；request-log 的
    // errors 档会按错误分类落盘，避免把上游可能回显的 prompt/凭据写入日志。
    let text = "";
    try {
      text = (await res.text()).slice(0, RAW_BODY_MAX);
    } catch {
      // 错误响应可能没有 body 或读取失败；保留状态码即可。
    }
    const raw: UpstreamRawResponse = {
      text,
      status: res.status,
      ...(res.headers.get("content-type") ? { contentType: res.headers.get("content-type")! } : {}),
    };
    try {
      raw.json = JSON.parse(text) as unknown;
    } catch {
      // 上游错误体不一定是 JSON。
    }
    const message = text || `本地网关 ${base} 返回 ${res.status}`;
    // 401/403 = 本机网关鉴权拒（adapter 没带对 key）：不回落直连，避免同一请求打两遍。
    if (res.status === 401 || res.status === 403) {
      throw new LocalPortAuthError(res.status, message, raw);
    }
    // 其余非 2xx = 网关**已经回了结论**（把上游真实说法带回来了）：请求已发出，
    // 绝不回落重发 —— 原样抛给消费者（用户定案「上游原文必须原样返回」）。
    throw new LocalPortUpstreamError(message, res.status, raw);
  }

  return {
    stream(req: UpstreamRequest): AsyncIterable<ChatCompletionChunk> {
      // 用 async IIFE 先 await response（连接失败在这里抛出），
      // 再返回真正的 chunk 生成器 —— 这样接住的是「连接阶段」错误。
      return (async function* () {
        let res: Response;
        try {
          res = await request({ ...req, stream: true });
          await checkResponse(res);
        } catch (err) {
          // 鉴权拒是配置错，不是「本地端口不可用」：原样抛出，不告警回落。
          if (err instanceof LocalPortAuthError) throw err;
          // checkResponse 的非 2xx（LocalPortUpstreamError）＝网关已经回了结论：
          // 原样抛出，绝不让 toUpstreamError 把它裹成「连接失败」再触发回落。
          if (err instanceof LocalPortUpstreamError) throw err;
          // 走到这里 = fetch 本身 reject（ECONNREFUSED / fetch failed / abort）：
          // 端口这跳没走通，允许 withLocalPortFallback 回落直连。
          throw toUpstreamError(err);
        }
        // 走到这里 = 网关已经回了响应（哪怕是错误体）：再失败一律不回落。
        if (!res.body) throw new LocalPortUpstreamError("本地网关未返回响应体");
        // 流已经开始后不再回落：失败原样抛给 translateStream。
        try {
          yield* parseChatSse(res.body);
        } catch (err) {
          // 首块前流中断 / SSE 解析错：请求已经发出去了，绝不回落重发。
          throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    async complete(req: UpstreamRequest): Promise<ChatCompletion> {
      let res: Response;
      try {
        res = await request({ ...req, stream: false });
        await checkResponse(res);
      } catch (err) {
        if (err instanceof LocalPortAuthError) throw err;
        // checkResponse 的非 2xx ＝网关已回结论：原样抛出（不裹成连接错误回落）。
        if (err instanceof LocalPortUpstreamError) throw err;
        // fetch reject = 连接层失败 → 允许回落；checkResponse 的非 2xx 已抛
        // LocalPortUpstreamError，不会走到这里。
        throw toUpstreamError(err);
      }
      if (!res.body) throw new LocalPortUpstreamError("本地网关未返回响应体");
      const chunks: ChatCompletionChunk[] = [];
      try {
        for await (const chunk of parseChatSse(res.body)) chunks.push(chunk);
      } catch (err) {
        throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
      }
      if (chunks.length > 0) return aggregateCompletion(chunks, req.model);
      try {
        const payload = (await res.json()) as ChatCompletion;
        return payload;
      } catch (err) {
        // 响应已经拿到、只是非 SSE JSON 解不出来：同样不回落。
        throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
      }
    },
  };
}

/**
 * 「本地端口优先，连接失败回落直连」的 Upstream 包装。
 *
 * 回落判据**不靠「第一块产出前」**（2026-12-19 修复）：端口已经拿到响应后
 * 的任何失败（网关回了结论 / SSE 解析错 / 首块前流中断）都抛 LocalPortUpstreamError，
 * 绝不回落 —— 否则同一请求会被打两遍（上游调两遍、token 扣两份、并发槽占两份）。
 * 只有**连接层**失败（fetch 本身 reject：端口没起 / ECONNREFUSED / fetch failed）
 * 才允许回落；鉴权拒（401/403，配置错）同样不回落。一旦 yield 过 chunk，
 * 流中途错误必须原样抛出（重放会重复输出）。
 */
export function withLocalPortFallback(opts: {
  local: Upstream;
  direct: () => Upstream;
  logger?: { warn?(message: string): void };
}): Upstream {
  function warn(err: unknown): void {
    warnFallback(opts.logger, err);
  }
  return {
    stream(req: UpstreamRequest): AsyncIterable<ChatCompletionChunk> {
      return (async function* () {
        let yielded = false;
        try {
          for await (const chunk of opts.local.stream(req)) {
            yielded = true;
            yield chunk;
          }
          return;
        } catch (err) {
          // 鉴权拒（401/403）是配置错误：不回落直连（否则同一请求会被打两遍）。
          if (err instanceof LocalPortAuthError) throw err;
          // 本地端口**已经拿到响应**后失败：请求已发出，再回落直连 = 同一请求打两次。
          if (err instanceof LocalPortUpstreamError) throw err;
          // 已经产出 chunk 后流中途失败：原样抛错（重放会重复输出）。
          if (yielded) throw err;
          // 剩下的只有「端口这跳没走通」（fetch 连接层失败）：才允许回落直连。
          warn(err);
          yield* opts.direct().stream(req);
        }
      })();
    },
    async complete(req: UpstreamRequest): Promise<ChatCompletion> {
      try {
        return await opts.local.complete(req);
      } catch (err) {
        if (err instanceof LocalPortAuthError) throw err;
        if (err instanceof LocalPortUpstreamError) throw err;
        warn(err);
        return opts.direct().complete(req);
      }
    },
  };
}
