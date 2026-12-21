/**
 * HTTP 帮手 —— webServer 路由 handler 侧的读写原语。
 *
 * 与 core gateway/server.ts 的内部 readJsonBody/sendJson 同语义
 * (错误码/文案对齐),但输出接 ctx.webServer 的结构化 req/res。
 * 注意:webServer handler 抛错会被宿主 catch 成 400,所以所有错误路径
 * 必须自己 writeHead + end。
 */

import { GatewayHttpError } from "@as-one/core/src/gateway/server.js";
import { inboundReasoningEffort } from "@as-one/core/src/gateway/thinking-control.js";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import {
  defaultKeyVault,
  defaultRedactStats,
  parseAllowlist,
  parseExtraPatterns,
  redactBlocksRequest,
  redactMessages,
  redactUnknownStrings,
  restoreCompletion,
  restoreOutputText,
  StreamRestoreSession,
  type ExtraPattern,
  type KeyPlaceholderVault,
  type RedactObservation,
  type RedactStats,
} from "@as-one/core/src/redact/api-keys.js";
import type { AsOneHttpRequest, AsOneHttpResponse } from "./context-types.js";
export { UnresolvedPlaceholderError } from "@as-one/core/src/redact/api-keys.js";

const MAX_BODY_BYTES = 64 * 1024 * 1024;

/** 读 JSON 请求体(core gateway readJsonBody 同款:413 超限 / 400 坏 JSON / 空体 → {})。 */
export async function readJsonBody(
  req: AsOneHttpRequest,
  limitBytes: number = MAX_BODY_BYTES,
): Promise<Record<string, unknown>> {
  const chunks: Buffer[] = [];
  let total = 0;
  for await (const chunk of req) {
    const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as Uint8Array);
    total += buf.length;
    if (total > limitBytes) {
      throw new GatewayHttpError(413, { detail: "请求体过大" });
    }
    chunks.push(buf);
  }
  const raw = Buffer.concat(chunks).toString("utf8");
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    throw new GatewayHttpError(400, { detail: "请求体不是合法 JSON" });
  }
}

/** 写 JSON 响应(带 Content-Length;headers 供 Retry-After 等)。 */
export function writeJson(
  res: AsOneHttpResponse,
  status: number,
  body: unknown,
  headers?: Record<string, string>,
  rawBody?: string,
): void {
  // rawBody 优先:那是上游原文,`body` 只是它的可读影子(见 GatewayHttpError)。
  const payload =
    rawBody !== undefined ? Buffer.from(rawBody, "utf8") : Buffer.from(JSON.stringify(body), "utf8");
  res.writeHead(status, {
    "Content-Type": "application/json",
    "Content-Length": String(payload.length),
    ...headers,
  });
  res.end(payload);
}

/** 统一错误出口:GatewayHttpError → 原样映射;其余 → 500(宿主不会替我们写)。 */
export function writeError(res: AsOneHttpResponse, exc: unknown): void {
  if (exc instanceof GatewayHttpError) {
    writeJson(res, exc.status, exc.body, exc.headers, exc.rawBody);
    return;
  }
  writeJson(res, 500, { detail: "Internal Server Error" });
}

/**
 * 请求体 → 上游请求(port core gateway/server.ts 的 toUpstreamRequest)。
 * ⚠️ 它只搬网关白名单字段,业务扩展字段(body 上多余键)不透传 ——
 * 与 core 版保持逐字段一致,避免语义漂移。
 *
 * ⚠️ 两处**必须**与 core 同口径(少了它们网关行为会漂移):
 * - `max_completion_tokens` 是 OpenAI 的同义字段,一起收(O1);
 * - `maxTokensClient` 存客户端**原始**上限 —— 换档重试时钳制要从未钳过的值
 *   重算,拿上一轮已钳过的 `max_tokens` 继续 min 会越试越小。
 */
export function toUpstreamRequest(
  body: Record<string, unknown>,
  stream: boolean,
): UpstreamRequest {
  const mtClient =
    (body.max_tokens as number | undefined) ||
    (body.max_completion_tokens as number | undefined);
  // 思考:三种协议的标准写法(`reasoning_effort` / `thinking` / `output_config` /
  // `reasoning.effort`)统一归一成内部 `reasoning_effort`(用户 m19037);关闭思考
  // 归成 `"none"`,由 `offWireValue(protocol)` 决定最终报文取值。
  // 未指定时**连键都不加**,让上游自行决定。
  const reasoningEffort = inboundReasoningEffort(body);
  return {
    model: String(body.model ?? ""),
    messages: Array.isArray(body.messages) ? (body.messages as UpstreamRequest["messages"]) : [],
    stream,
    temperature: body.temperature as number | undefined,
    max_tokens: mtClient,
    maxTokensClient: mtClient,
    top_p: body.top_p as number | undefined,
    stop: body.stop as string[] | undefined,
    tools: body.tools as UpstreamRequest["tools"],
    tool_choice: body.tool_choice as UpstreamRequest["tool_choice"],
    ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
    extra: {} as Record<string, unknown>,
  };
}

// ---------------------------------------------------------------------------
// API key 占位符替换（用户 2026-12-17 定案「主要识别替换 apikey」）
// ---------------------------------------------------------------------------

/** `setting` 表只读口（宿主注入 `rt.getSetting`；测试可传内存实现）。 */
export type RedactSettingReader = (key: string) => string | null;

/** 一次请求用到的脱敏配置（每次请求现读，设置改了下一请求生效）。 */
export interface RedactSettings {
  enabled: boolean;
  failClosed: boolean;
  extraPatterns: ExtraPattern[];
  allowlist: string[];
}

/** 脱敏逻辑异常且 fail-closed 时抛这个；宿主按 500 拒绝请求，绝不把明文发出去。 */
export class RedactRejectedError extends Error {
  readonly status = 500;
  constructor(message = "脱敏失败，请求已按 fail-closed 拦截") {
    super(message);
    this.name = "RedactRejectedError";
  }
}

/** 读设置项；缺省值：开关开、fail-closed 开、无额外规则/白名单。 */
export function readRedactSettings(read: RedactSettingReader | undefined): RedactSettings {
  const get = (key: string): string | null => {
    try {
      return read?.(key) ?? null;
    } catch {
      return null;
    }
  };
  return {
    enabled: get("redact.enabled") !== "0",
    failClosed: get("redact.fail_closed") !== "0",
    extraPatterns: parseExtraPatterns(get("redact.extra_patterns") ?? ""),
    allowlist: parseAllowlist(get("redact.allowlist") ?? ""),
  };
}

/** 命中摘要的日志文案 —— 只有类型 + 数量，**绝不打印原值/占位符映射**。 */
export function redactLogLine(observations: readonly RedactObservation[]): string {
  const counts = new Map<string, number>();
  for (const o of observations) counts.set(o.type, (counts.get(o.type) ?? 0) + 1);
  const parts = [...counts.entries()].map(([type, n]) => `${type}×${n}`);
  return `[as-one] API key 已占位替换：${parts.join(", ")}（共 ${observations.length} 处）`;
}

/**
 * `Upstream` 包装：请求侧脱敏、回复侧还原。
 *
 * 为什么包在 Upstream 这一层（而不是逐个请求构造点改）：`/v1/chat`、
 * `/v1/messages`、DSH 的 `llm-adapter`、压缩分块与「会话模型兜底」最终都调
 * `upstream.stream/complete` —— 在这里包一次，所有路径都覆盖，不会漏掉某条
 * 旁路把明文发出去。
 *
 * 流式：chunk 增量经 {@link StreamRestoreSession} 的滚动缓冲还原；占位符被
 * 切成 2~3 段也不会漏。收尾时把尾巴补成额外 chunk（常规情况下没有尾巴）。
 */
export function wrapRedactedUpstream(
  upstream: Upstream,
  read: RedactSettingReader | undefined,
  deps: {
    logger?: { warn?(message: string): void };
    vault?: KeyPlaceholderVault;
    stats?: RedactStats;
  } = {},
): Upstream {
  const vault = deps.vault ?? defaultKeyVault;
  const stats = deps.stats ?? defaultRedactStats;
  const logger = deps.logger ?? console;

  const prepare = (req: UpstreamRequest): UpstreamRequest => {
    const settings = readRedactSettings(read);
    if (!settings.enabled) return req;
    try {
      const opts = {
        extraPatterns: settings.extraPatterns,
        allowlist: settings.allowlist,
        vault,
      };
      const messages = redactMessages(
        req as unknown as { messages?: Array<Record<string, unknown>> },
        opts,
      );
      let blocksObservations: RedactObservation[] | undefined;
      let blocks: unknown;
      if (req.blocks !== undefined) {
        const r = redactBlocksRequest(req.blocks as unknown as Record<string, unknown>, opts);
        blocks = r.request;
        blocksObservations = r.observations;
      }
      // 只统计「真正会被上游读到」的那份投影：有 blocks 的 Messages 线族读
      // blocks，chat 线族读 messages。两份内容同源，重复统计只会虚增计数。
      const observations = blocksObservations ?? messages.observations;
      if (observations.length > 0) {
        stats.record(Date.now(), observations);
        logger.warn?.(redactLogLine(observations));
      }
      return {
        ...req,
        messages: messages.request.messages as unknown as UpstreamRequest["messages"],
        ...(blocks !== undefined ? { blocks: blocks as UpstreamRequest["blocks"] } : {}),
      };
    } catch (err) {
      if (settings.failClosed) {
        logger.warn?.(
          `[as-one] 脱敏失败，已按 fail-closed 拒绝请求：${
            err instanceof Error ? err.message : String(err)
          }`,
        );
        throw new RedactRejectedError();
      }
      logger.warn?.(
        `[as-one] 脱敏失败（fail-open，按原样转发）：${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return req;
    }
  };

  const withMeta = (
    extra: { choices: Array<{ index: number; delta: Record<string, unknown>; finish_reason: string | null }> },
    last: ChatCompletionChunk | undefined,
  ): ChatCompletionChunk => {
    const now = Math.floor(Date.now() / 1000);
    return {
      id: last?.id ?? `as-one-redact-${now}`,
      object: "chat.completion.chunk",
      created: last?.created ?? now,
      model: last?.model ?? "",
      choices: extra.choices,
    } as ChatCompletionChunk;
  };

  return {
    stream(req: UpstreamRequest): AsyncIterable<ChatCompletionChunk> {
      const redacted = prepare(req);
      const settings = readRedactSettings(read);
      const session = new StreamRestoreSession({ vault, strict: settings.enabled });
      return (async function* () {
        let last: ChatCompletionChunk | undefined;
        for await (const chunk of upstream.stream(redacted)) {
          last = chunk;
          const restored = session.restoreChunk(chunk as unknown as Record<string, unknown>) as unknown as ChatCompletionChunk;
          // ⚠️ 顺序必须是「当前块」先、「缓冲尾巴」后：restoreChunk 返回的
          // 是当前 chunk 已能安全输出的前缀，finishAll 返回的是**更早**留在
          // 缓冲里的后缀。先前反过来 yield 会把两者顺序颠倒，表现为花括号
          // 被移位（用户 2026-12-17 报「花括号被吞」）。
          const final = Array.isArray(chunk.choices) && chunk.choices.some((c) => c.finish_reason != null);
          if (!final) {
            yield restored;
            continue;
          }
          const extras = session.finishAll();
          if (extras.length === 0) {
            yield restored;
            continue;
          }
          // 有缓冲尾巴：先发当前块（摘掉 finish 标记），再发尾巴，最后补一个只带
          // finish 标记的块。这样既保持内容顺序，也不会让末尾的 `{` 落在 finish
          // 之后（有的客户端见到 finish 就停止消费）。
          const contentChoices = restored.choices.map((c) => ({ ...c, finish_reason: null }));
          const contentChunk = { ...restored, choices: contentChoices } as ChatCompletionChunk;
          delete (contentChunk as { usage?: unknown }).usage;
          const hasContent = contentChoices.some((c) => {
            const d = (c.delta ?? {}) as Record<string, unknown>;
            return (
              (typeof d.content === "string" && d.content !== "") ||
              (typeof d.reasoning_content === "string" && d.reasoning_content !== "") ||
              (Array.isArray(d.tool_calls) && d.tool_calls.length > 0)
            );
          });
          if (hasContent) yield contentChunk;
          for (const extra of extras) yield withMeta(extra, last);
          yield {
            ...chunk,
            choices: chunk.choices.map((c) => ({ ...c, delta: {} })),
          } as ChatCompletionChunk;
        }
        // 上游没给 finish 块（或异常结束）时仍要 flush，否则尾巴会丢。
        for (const extra of session.finishAll()) yield withMeta(extra, last);
      })();
    },
    async complete(req: UpstreamRequest): Promise<ChatCompletion> {
      const redacted = prepare(req);
      const settings = readRedactSettings(read);
      const payload = await upstream.complete(redacted);
      return restoreCompletion(payload, { vault, strict: settings.enabled });
    },
    ...(upstream.hasModel ? { hasModel: (model: string) => upstream.hasModel!(model) } : {}),
  };
}

/**
 * 输出边界的严格还原 —— 模型输出**回给 DSH / 客户端的那一刻**调用。
 *
 * 用户 2026-12-21 定案：占位符必须在模型输出时就还原，DSH 记录/看到的是原文。
 * 所以还原不能只靠上游包装层（`wrapRedactedUpstream`）做一次 —— 那层可能在
 * 4000 端口转发链路里被绕过，也可能因 vault 重启/TTL 缺失而静默放行。
 * 这里用 `restoreOutputText`（strict）保证找不到真值时抛
 * {@link UnresolvedPlaceholderError}，绝不把 `{{API_KEY_...}}` 原样写进 DSH
 * 会话或工具参数。
 */
function restoreOutText(value: string, vault?: KeyPlaceholderVault): string {
  return restoreOutputText(value, vault === undefined ? {} : { vault });
}

/** 严格还原一个 OpenAI chunk 的 delta 文本字段（content / reasoning / 工具参数）。 */
export function restoreOutChunk<T>(
  chunk: T,
  opts: { vault?: KeyPlaceholderVault; enabled?: boolean } = {},
): T {
  if (opts.enabled === false) return chunk;
  if (!chunk || typeof chunk !== "object") return chunk;
  const choices = (chunk as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return chunk;
  // ⚠️ 必须和 wrapRedactedUpstream 共用同一个 vault（默认就是 defaultKeyVault），
  // 否则请求侧造出的占位符在这一层查不到 → 误判为「映射丢失」。
  const vault = opts.vault ?? defaultKeyVault;
  const outChoices = choices.map((choice) => {
    if (!choice || typeof choice !== "object") return choice;
    const c = choice as Record<string, unknown>;
    const delta = c.delta;
    // usage 块没有 delta；finish 块 delta 为空对象 —— 都无文本可还原。
    if (!delta || typeof delta !== "object") return choice;
    const d = { ...(delta as Record<string, unknown>) };
    for (const key of ["content", "reasoning_content"] as const) {
      if (typeof d[key] === "string") d[key] = restoreOutText(d[key] as string, vault);
    }
    // reasoning 字段在部分方言里是对象 `{ effort, summary }` 或字符串。
    if (typeof d.reasoning === "string") d.reasoning = restoreOutText(d.reasoning, vault);
    if (Array.isArray(d.tool_calls)) {
      d.tool_calls = (d.tool_calls as unknown[]).map((call) => {
        if (!call || typeof call !== "object") return call;
        const tc = call as Record<string, unknown>;
        const fn = tc.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn as Record<string, unknown>;
        if (typeof f.arguments === "string") f.arguments = restoreOutText(f.arguments, vault);
        if (typeof f.name === "string") f.name = restoreOutText(f.name, vault);
        return { ...tc, function: f };
      });
    }
    return { ...c, delta: d };
  });
  return { ...chunk, choices: outChoices } as T;
}

/** 严格还原一个非流式 completion 的文本/推理/工具参数（含 message 块形状）。 */
export function restoreOutCompletion<T>(
  payload: T,
  opts: { vault?: KeyPlaceholderVault; enabled?: boolean } = {},
): T {
  if (opts.enabled === false || !payload || typeof payload !== "object") return payload;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return payload;
  const vault = opts.vault ?? defaultKeyVault;
  const restored = choices.map((choice) => {
    if (!choice || typeof choice !== "object") return choice;
    const c = choice as Record<string, unknown>;
    const msg = c.message;
    if (!msg || typeof msg !== "object") return choice;
    const m = { ...(msg as Record<string, unknown>) };
    for (const key of ["content", "reasoning_content", "reasoning"] as const) {
      if (typeof m[key] === "string") m[key] = restoreOutText(m[key] as string, vault);
    }
    if (Array.isArray(m.tool_calls)) {
      m.tool_calls = (m.tool_calls as unknown[]).map((call) => {
        if (!call || typeof call !== "object") return call;
        const tc = call as Record<string, unknown>;
        const fn = tc.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn as Record<string, unknown>;
        if (typeof f.arguments === "string") f.arguments = restoreOutText(f.arguments, vault);
        if (typeof f.name === "string") f.name = restoreOutText(f.name, vault);
        return { ...tc, function: f };
      });
    }
    return { ...c, message: m };
  });
  return { ...(payload as object), choices: restored } as T;
}

/**
 * 请求日志脱敏：`RequestDoneInfo.request` 是请求体原文，里面可能带用户贴的
 * API key —— 落盘前必须换成占位符。失败时**宁可丢掉整份 request**，绝不
 * 把原文写进日志（用户定案「绝不打印原值」）。
 */
export function redactRequestForLog(
  request: unknown,
  read: RedactSettingReader | undefined,
): unknown {
  if (request === undefined) return undefined;
  const settings = readRedactSettings(read);
  if (!settings.enabled) return request;
  try {
    return redactUnknownStrings(request, {
      extraPatterns: settings.extraPatterns,
      allowlist: settings.allowlist,
    }).value;
  } catch {
    return undefined;
  }
}
