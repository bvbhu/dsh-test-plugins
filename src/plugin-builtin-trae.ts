/**
 * 自有 magpie 插件：**Trae（IDE 身份）** —— 把 Trae 上游包装成 as-one 的插件。
 *
 * ## 为什么自己写插件（2026-12-14，task-25）
 *
 * 第三方 `trae-cn` 插件以 **SOLO 身份**发请求（`auth_from=solo`、`x_app_version 3.3.65`），
 * Trae 上游直接 **4011/429 长拒绝**；而 as-one 原生的 **IDE 身份**
 * （`Cloud-IDE-JWT` + `x-app-version 0.1.50` + `package-type: stable_cn`）实测 **200**。
 *
 * 结论：Trae 拒的是「**App 之外以 SOLO 身份发起的请求**」，不是账号。
 * 所以本插件**保留原生请求形状**，只把「发出去的那一步」包成 magpie 插件协议。
 *
 * ## 三条硬约束（lead 定案）
 *
 * 1. 身份必须走 IDE 身份：`resolve_identity()` + `build_headers()` + `prepareTraeRequest()`；
 *    **绝不**沿用第三方插件的 SOLO 头（`auth_from=solo` / `x_app_version 3.3.65`）。
 * 2. chat 域名用 `REGION_BASES[region]`（凭据 raw 里的 `host` 是**认证**域名
 *    `https://api.trae.cn`，拿它发 chat 会 TLB 404）。
 * 3. 插件 id = **provider 行 id** = `trae`：凭据按 `credential.provider` 列归属，
 *    网关也按 provider id 取插件；id 不一致就既拿不到 token、也路由不到。
 *
 * ## 插件协议要点（core/connectors/plugin-bridge.ts 的契约）
 *
 * - 本模块**只导出 default**：`resolveHooks` 会把「其余具名导出函数」当工厂挨个调用，
 *   导出辅助函数等于让插件加载失败。
 * - 桥把 body 交给插件时是 **OpenAI 形状**（model/messages/stream/…），
 *   URL 是 `{baseURL}/chat/completions`；trae 真正的端点是
 *   `/api/agent/v3/llm_utils_chat`，**baseURL 表达不出来** ⇒ 插件的 fetch
 *   必须**忽略传入 URL、自己算端点**。
 * - 桥按 **OpenAI chunk 形状**解析插件吐出的 SSE ⇒ trae 的事件流必须由插件
 *   自己翻译成 OpenAI chunk（`TraeSseParser` + `TraeChunkBuilder`）。
 * - 非流式时桥直接 `res.json()` ⇒ 插件必须返回 **JSON ChatCompletion**。
 */

import { randomUUID } from "node:crypto";

import {
  DEFAULT_API_BASE_CN,
  REGION_BASES,
  build_headers,
  normalize_region,
  resolve_identity,
} from "@as-one/core/src/connectors/trae.js";
import {
  TraeClientSelectionError,
  importTraeClientAccounts,
  pickTraeClientAccount,
  startTraeIndependentLogin,
  type TraeClientImportOptions,
  type TraeIndependentLoginHandle,
} from "@as-one/core/src/connectors/trae-login.js";
import {
  TraeChunkBuilder,
  TraeSseParser,
  decodeTraeEvent,
  prepareTraeRequest,
} from "@as-one/core/src/connectors/trae-wire.js";
import type { TraeEvent } from "@as-one/core/src/connectors/trae-wire.js";
import { traeCheckinClaim, traeCheckinStatus } from "@as-one/core/src/connectors/checkin.js";
import { aggregateCompletion } from "@as-one/core/src/connectors/stream-aggregate.js";
import { fetch_trae_catalog } from "@as-one/core/src/collector/catalog.js";
import { probe_trae_quota } from "@as-one/core/src/collector/quota.js";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import type { ChatCompletion, ChatCompletionChunk, UpstreamRequest } from "@as-one/core/src/gateway/types.js";

/** 插件 id = provider 行 id（凭据按 credential.provider 列归属，必须一致）。 */
const PLUGIN_ID = "trae";

/** trae 上游的 chat 端点（`pluginUrlOf` 只会拼 `/chat/completions`，只能自己算）。 */
const TRAE_CHAT_PATH = "/api/agent/v3/llm_utils_chat";

/** 宿主给的账号快照 → 本插件要用的字段。 */
interface TraeAccountView {
  /** 访问令牌（access token）。 */
  access: string;
  /** 凭据用户名（面板/日志用）。 */
  username: string;
  /** 区域（cn / ai）。 */
  region: string;
  userId: string;
  deviceId: string;
  machineId: string;
  /** 账号快照全量（额度/目录探针要 device_id / user_id / machine_id）。 */
  raw: Record<string, unknown>;
}

function strOf(source: Record<string, unknown>, key: string): string {
  const value = source[key];
  return typeof value === "string" ? value : "";
}

function numberOf(value: unknown): number | undefined {
  return typeof value === "number" && Number.isFinite(value) ? value : undefined;
}

/** 账号快照 → 视图字段（快照由宿主 `accountFromRow` 生成：raw 展开在顶层）。 */
function accountViewOf(account: Record<string, unknown> | null | undefined): TraeAccountView {
  const raw = account ?? {};
  return {
    access: strOf(raw, "access") || strOf(raw, "apiKey") || strOf(raw, "key"),
    username: strOf(raw, "username"),
    region: normalize_region(strOf(raw, "region")),
    userId: strOf(raw, "user_id") || strOf(raw, "uid"),
    deviceId: strOf(raw, "device_id"),
    machineId: strOf(raw, "machine_id"),
    raw,
  };
}

/**
 * 身份：**IDE 身份**（不是 SOLO）。
 *
 * 凭据 raw 里带真机 `device_id` / `user_id` 时优先用真值 —— 计费/签到接口校验
 * `x-uid`，发整串 JWT 会 401（core/connectors/trae.ts 的注释同款理由）。
 */
function identityOf(view: TraeAccountView): { machine_id: string; device_id: string; user_id: string } {
  const extra: Record<string, unknown> = {};
  if (view.userId) extra["user_id"] = view.userId;
  if (view.deviceId) extra["device_id"] = view.deviceId;
  if (view.machineId) extra["machine_id"] = view.machineId;
  return resolve_identity(view.access, extra);
}

/** 身份覆盖字段（额度/目录探针按 credential raw 派生身份时要用到）。 */
function identityExtraOf(view: TraeAccountView): Record<string, unknown> {
  const extra: Record<string, unknown> = {};
  if (view.userId) extra["user_id"] = view.userId;
  if (view.deviceId) extra["device_id"] = view.deviceId;
  if (view.machineId) extra["machine_id"] = view.machineId;
  if (view.region) extra["region"] = view.region;
  return extra;
}

/** 宿主（代理）fetch：没有就用全局 fetch。 */
function fetchOf(options: Record<string, unknown>): typeof fetch {
  const candidate = options["fetch"];
  if (typeof candidate === "function") return candidate as typeof fetch;
  return globalThis.fetch.bind(globalThis);
}

function headersToObject(headers: HeadersInit | undefined): Record<string, string> {
  if (!headers) return {};
  const out: Record<string, string> = {};
  new Headers(headers).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}

/**
 * 去掉调用方带来的 authorization（大小写都算）。
 *
 * ⚠️ 桥会按「没有 authorization 才补 Bearer」的规则加 `Authorization: Bearer <apiKey>`，
 * 而 trae 认的是 `Authorization: Cloud-IDE-JWT <token>`。两者键名大小写不同，
 * 直接展开对象会**并存**（Headers 里变成 `Bearer …, Cloud-IDE-JWT …`）⇒ 必须先删。
 */
function withoutAuthorization(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization") continue;
    out[key] = value;
  }
  return out;
}

/**
 * 头去重：**同名字段大小写不同只留一份**（调用方那份让位给 trae 自己的）。
 *
 * ⚠️ 2026-12-14 实测（trae 插件化第一版踩的坑）：
 * 桥的 `createPluginFetch` 组装头时用 `{"Content-Type":"application/json", ...opts.headers}`
 * （**大写** C），而插件再叠加 `build_headers()` 的 `Content-Type`（也是大写）；
 * 但桥在 `upstreamHeaders()` 里给的 `content-type`（**小写** c）会原样带进 `init.headers`。
 * 于是发出去时 `content-type` 与 `Content-Type` **并存**，Node fetch 把两者合并成
 * `content-type: application/json, application/json` ⇒ **trae 上游 400**，
 * 错误文案是误导性的 `bad request: binding: expr_path=usage, cause=missing required parameter`
 * （`usage` 指上游 `config` 路径，不是我们 body 顶层的 `usage` 字段 —— 那个字段其实在）。
 *
 * 证据：把同一份 body+headers 原样重放仍是 400；只删掉小写 `content-type` 立刻 200。
 * 与 `src/gateway-upstream-body.ts` 的 `mergeHeaders()` 同一件事（那边是连接器路径的去重），
 * 插件路径没有这道去重，所以在这里补上。
 */
function dedupeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    // 同名字段（大小写不同）只留**后到**的那份 —— 调用方先展开、trae 自己的后展开，
    // 于是 trae 的 `Content-Type`/`Accept` 胜出，桥的小写 `content-type` 被去掉。
    if (existing !== undefined) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}

/**
 * 一次 read 吐出的事件对里混着 done 与后续帧时，把 done 剥离出来。
 *
 * 为什么不能整批喂给 builder 再事后判断：
 * - `TraeChunkBuilder.feed` 见到 done 帧会立刻置 `finished`，之后的帧全部吞掉，
 *   但若 done 之后混着 **error 帧**，feed 仍会抛错 —— 上游说完之后流已结束，
 *   收尾阶段的任何后续噪音（包括 trae 在 `event: done` 后补发的
 *   `data: [DONE]`）都不该再影响本次响应；
 * - `TraeChunkBuilder.finished` 是私有字段，插件侧控制不了喂入，只能在喂之前切。
 */
function splitTraeDoneEvents(pairs: Array<[string, string]>): { before: TraeEvent[]; done: boolean } {
  const before: TraeEvent[] = [];
  for (const [event, data] of pairs) {
    const decoded = decodeTraeEvent(event, data);
    if (decoded.kind === "done") return { before, done: true };
    before.push(decoded);
  }
  return { before, done: false };
}

/** 把 trae 的事件流翻成 OpenAI chunk（供非流式聚合用）。 */
async function* traeChunks(
  body: ReadableStream<Uint8Array>,
  model: string,
  completionId: string,
): AsyncGenerator<ChatCompletionChunk> {
  const parser = new TraeSseParser();
  const builder = new TraeChunkBuilder(completionId, Math.floor(Date.now() / 1000), model);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const feed = (pairs: Array<[string, string]>): ChatCompletionChunk[] => {
    const events: TraeEvent[] = pairs.map(([event, data]) => decodeTraeEvent(event, data));
    return builder.feed(events);
  };
  try {
    for (;;) {
      const { done, value } = await reader.read();
      if (done) break;
      const pairs = parser.push(decoder.decode(value, { stream: true }));
      const { before, done: sawDone } = splitTraeDoneEvents(pairs);
      for (const chunk of builder.feed(before)) yield chunk;
      if (sawDone) {
        // trae 说完之后 socket 常挂着 keep-alive（插件化前 rawLines 见到 [DONE]
        // 就 cancel 并 return）：若继续等上游 FIN，非流式聚合也会永久悬挂。
        // 先把已经读到的字节里遗留的帧冲完，再 cancel 上游连接。
        for (const chunk of builder.finish()) yield chunk;
        // 这里不等 cancel() resolve：若上游 read 侧还挂着未消费的读，
        // cancel() 的 promise 可能滞后；流一关闭消费者就应拿到完整结果。
        void reader.cancel().catch(() => {});
        break;
      }
    }
    for (const chunk of feed(parser.finish())) yield chunk;
    for (const chunk of builder.finish()) yield chunk;
  } finally {
    try {
      reader.releaseLock();
    } catch {
      // 已 cancel / 已释放：无锁可还。
    }
  }
}

/**
 * 排队/进度事件 → **SSE 注释帧**字节（`: ...\n\n`）。
 *
 * 为什么必须有字节（2026-12-18，task-11）：trae 排队是**分钟级常态**，上游靠
 * `request_wait_in_queue` / `progress_notice` 事件保活，而 `TraeChunkBuilder`
 * 对这两类事件**一个 chunk 都不产**（空事件绝不发空块）。于是插件输出流在
 * 排队期**一字节都不吐**，而网关的 90s 首字节闸门（gateway-upstream.ts 的
 * STREAM_FIRST_BYTE_TIMEOUT_MS）装在插件输出流上、**按字节**探针判定
 * （tapStreamBytes）——「上游健康排队」被误判成「上游零字节真死」→ abort
 * → 504「首字节超时」+ 端点短冷却 15 分钟（dsh-connect-trae 没有这道闸门，
 * 所以同一个上游它不超时）。
 *
 * 吐一条注释帧就同时满足两侧：
 * - 字节探针见到**任何字节**即解除 90s 闸门、并持续 reset 300s 空闲超时；
 * - 网关 SSE 解析（gateway-upstream-stream.ts 的 sseDataPayload 与
 *   core/gateway/sse.ts 的 parseSseData）**丢弃以 `:` 开头的注释行**，
 *   不产 chunk、客户端完全无感 —— 90s 闸门的语义回到它注释里真正想表达的
 *   「上游一个字节都没有」（真死），健康排队永不误杀。
 */
function keepaliveFramesOf(encoder: TextEncoder, events: TraeEvent[]): Uint8Array[] {
  const frames: Uint8Array[] = [];
  for (const ev of events) {
    if (ev.kind === "queue") {
      const position = typeof ev.position === "number" ? String(ev.position) : "?";
      frames.push(encoder.encode(`: trae queue position=${position}\n\n`));
    } else if (ev.kind === "progress") {
      frames.push(encoder.encode(": trae waiting\n\n"));
    }
  }
  return frames;
}

function completionIdOf(): string {
  return `chatcmpl-${randomUUID().replace(/-/g, "")}`;
}

type TraeDiagnosticEvent = {
  event: string;
  elapsedMs: number;
  reason?: string;
  status?: number;
  contentType?: string;
  responseHeaders?: Record<string, string>;
  kind?: string;
  bytes?: number;
  errorName?: string;
};
type TraeDiagnosticLogger = (event: TraeDiagnosticEvent) => void;

  /** 仅输出枚举/计时与明确白名单响应头；不把 URL、请求头、body 或错误文案写入日志。 */
function diagnosticHeadersOf(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  for (const key of ["date", "server", "retry-after", "content-length", "x-tt-logid"]) {
    const value = headers.get(key);
    if (value !== null) out[key] = value.slice(0, 160);
  }
  return out;
}

/**
 * trae SSE → **OpenAI chunk SSE**（网关按 openai 族解析插件流）。
 *
 * 末尾补 `data: [DONE]`：网关见到它立刻收连接（否则上游 keep-alive 会拖到读超时）。
 */
function openAiChunkStream(
  body: ReadableStream<Uint8Array>,
  model: string,
  signal?: AbortSignal,
  diagnostic?: (event: string, extra?: Partial<TraeDiagnosticEvent>) => void,
): ReadableStream<Uint8Array> {
  const encoder = new TextEncoder();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new TraeSseParser();
  const builder = new TraeChunkBuilder(completionIdOf(), Math.floor(Date.now() / 1000), model);
  let flushed = false;
  let controllerRef: ReadableStreamDefaultController<Uint8Array> | null = null;
  let sawChunk = false;
  let sawDownstream = false;
  let sawEvent = false;
  let wroteThisRead = false;
  const emit = (controller: ReadableStreamDefaultController<Uint8Array>, chunks: ChatCompletionChunk[]): void => {
    for (const chunk of chunks) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}\n\n`));
      wroteThisRead = true;
    }
  };
  // ⚠️ 上游「接了请求、回了 200 头、然后一字节不吐」的静默形态下，
  // `reader.read()` 既不 reject 也不 done，pull 永久悬停。网关侧 abort
  // （空闲超时 / connect 超时）会 signal 这个 fetch，但外层包装流若不接住
  // 就永远不 error、不 close ⇒ 消费者 read() 永远挂着 ⇒ router.finish 不执行
  // ⇒ 并发租约不释放（最长拖到 600s ledger purge）。这里把 abort 直接透到
  // 包装流：主动 cancel 上游 reader + controller.error，让网关立刻收连接。
  const onAbort = () => {
    diagnostic?.("abort");
    void reader.cancel().catch(() => {});
    controllerRef?.error(new DOMException("The operation was aborted.", "AbortError"));
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      controllerRef = controller;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        if (!flushed) {
          wroteThisRead = false;
          const { done, value } = await reader.read();
          if (done) {
            flushed = true;
            const tail = parser.finish();
            const tailEvents = tail.map(([event, data]) => decodeTraeEvent(event, data));
            // 收尾残帧里也可能混着排队/进度事件（上游把保活与内容分批推）：
            // 同样要吐注释字节，否则最后一批排队事件又白吞了。
            for (const frame of keepaliveFramesOf(encoder, tailEvents)) controller.enqueue(frame);
            emit(controller, builder.feed(tailEvents));
            emit(controller, builder.finish());
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            return;
          }
          if (!sawChunk) {
            sawChunk = true;
            diagnostic?.("first-body-chunk", { bytes: value.byteLength });
          }
          const pairs = parser.push(decoder.decode(value, { stream: true }));
          const { before, done: sawDone } = splitTraeDoneEvents(pairs);
          if (!sawEvent && pairs.length > 0) {
            sawEvent = true;
            const [event, data] = pairs[0]!;
            diagnostic?.("first-sse-event", { kind: decodeTraeEvent(event, data).kind });
          }
          // ⚠️ 排队/进度事件不产 chunk，但必须吐 SSE 注释字节 —— 网关的 90s
          // 首字节闸门按字节探针判定，零字节即误杀健康排队（见 keepaliveFramesOf）。
          for (const frame of keepaliveFramesOf(encoder, before)) {
            controller.enqueue(frame);
            wroteThisRead = true;
            if (!sawDownstream) { sawDownstream = true; diagnostic?.("first-downstream-byte", { bytes: frame.byteLength }); }
          }
          const chunks = builder.feed(before);
          emit(controller, chunks);
          if (!sawDownstream && chunks.length > 0) { sawDownstream = true; diagnostic?.("first-downstream-byte"); }
          // 上游本轮确实返回了字节，但翻译结果为空（上游注释行、未知 event、
          // payload 形态变化）—— 必须镜像上游字节进度补一条 SSE 注释，否则
          // 网关 90s 首字节闸按下游零字节误判死流。注释由网关 parseSseData
          // 丢弃，不产生用户可见 chunk。
          if (value.byteLength > 0 && !wroteThisRead) {
            controller.enqueue(encoder.encode(": trae upstream-active\n\n"));
            wroteThisRead = true;
            if (!sawDownstream) { sawDownstream = true; diagnostic?.("first-downstream-byte", { reason: "upstream-active" }); }
          }
          if (sawDone) {
            // ⚠️ 不能等上游 FIN：trae 说完之后 socket 常挂着 keep-alive，
            // 插件继续 pull() 会让网关的 rawLines() 永远等不到 [DONE]，
            // 生成器悬挂 ⇒ router.finish 不执行 ⇒ 并发租约不释放。
            // 插件化前原生 trae 分支的 rawLines 见到 [DONE] 就 cancel + return，
            // 这里恢复同一收尾语义（event: done 也算）。
            flushed = true;
            emit(controller, builder.finish());
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            void reader.cancel().catch(() => {});
          }
          return;
        }
      } catch (err) {
        diagnostic?.("error", { errorName: err instanceof Error ? err.name : "Error" });
        controller.error(err instanceof Error ? err : new Error(String(err)));
      }
    },
    cancel(reason) {
      if (signal) signal.removeEventListener("abort", onAbort);
      void reader.cancel(reason).catch(() => {});
    },
  });
}

/**
 * 插件的 fetch：把 OpenAI 形状的请求翻译成 trae 上游请求。
 *
 * ⚠️ **忽略传入 URL**：trae 的 chat 端点是 `/api/agent/v3/llm_utils_chat`，
 * 桥给的 URL 是 `{baseURL}/chat/completions`（`pluginUrlOf` 拼的），用不了。
 */
async function pluginFetchOf(
  view: TraeAccountView,
  sessionIdOf: () => string,
  hostFetch: typeof fetch,
  diagnosticLogger?: TraeDiagnosticLogger,
): Promise<(input: string | URL | Request, init?: RequestInit) => Promise<Response>> {
  const identity = identityOf(view);
  const baseUrl = REGION_BASES[view.region] ?? DEFAULT_API_BASE_CN;
  return async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
    const started = performance.now();
    const diagnostic = (event: string, extra: Partial<TraeDiagnosticEvent> = {}) => {
      try { diagnosticLogger?.({ event, elapsedMs: Math.round(performance.now() - started), ...extra }); } catch { /* 诊断不得影响请求 */ }
    };
    diagnostic("request-start");
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    let payload: Record<string, unknown> = {};
    try {
      payload = rawBody ? (JSON.parse(rawBody) as Record<string, unknown>) : {};
    } catch {
      payload = {};
    }
    const model = strOf(payload, "model");
    const streaming = payload["stream"] === true;
    const req: UpstreamRequest = {
      model,
      messages: (payload["messages"] as UpstreamRequest["messages"]) ?? [],
      stream: streaming,
      temperature: numberOf(payload["temperature"]),
      max_tokens: numberOf(payload["max_tokens"]),
      tools: payload["tools"] as UpstreamRequest["tools"],
      tool_choice: payload["tool_choice"],
      reasoning_effort:
        typeof payload["reasoning_effort"] === "string" ? payload["reasoning_effort"] : undefined,
    };
    const extra = identityExtraOf(view);
    // 稳定会话键：同一 DSH 会话的每一轮共用一个上游 conversation_id（前缀缓存）。
    // ⚠️ 取值时机在**请求时**（不是 loader 时）：桥先调 loader、后调 chat.headers，
    // loader 时会话号还没到。
    const sessionId = sessionIdOf();
    if (sessionId) extra["session_id"] = sessionId;
    const { body } = prepareTraeRequest({
      req,
      identity,
      baseUrl,
      region: view.region,
      extra,
    });
    const url = `${baseUrl.replace(/\/+$/, "")}${TRAE_CHAT_PATH}`;
    const headers: Record<string, string> = dedupeHeaders({
      ...withoutAuthorization(headersToObject(init?.headers)),
      // ⚠️ 覆盖桥给的 `Authorization: Bearer …`：trae 认的是 `Cloud-IDE-JWT`。
      ...build_headers(view.access, identity, randomUUID()),
    });
    let response: Response;
    try {
      response = await hostFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...(init?.signal ? { signal: init.signal } : {}),
      });
    } catch (err) {
      diagnostic("error", { errorName: err instanceof Error ? err.name : "Error" });
      throw err;
    }
    diagnostic("headers", { status: response.status, contentType: response.headers.get("content-type") ?? "", responseHeaders: diagnosticHeadersOf(response.headers) });
    // 非 2xx 原样返回：桥会按 provider 分类器（trae 连接器）抛 UpstreamError。
    if (!response.ok) return response;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) return response;
    if (!response.body) return response;
    if (!streaming) {
      // 非流式：桥会 `res.json()` ⇒ 必须给出完整 ChatCompletion。
      const completionId = completionIdOf();
      const completion: ChatCompletion = await aggregateCompletion(
        traeChunks(response.body, model, completionId),
        {
          model,
          completionId,
          created: Math.floor(Date.now() / 1000),
        },
      );
      return new Response(JSON.stringify(completion), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }
    // 第三参把网关的 abort 透进包装流：上游静默（200 头后零字节）时，
    // 空闲超时 abort 必须能打断 `reader.read()`，否则租约不释放。
    return new Response(openAiChunkStream(response.body, model, init?.signal ?? undefined, diagnostic), {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" },
    });
  };
}

/** 面板「模型目录」：trae 目录（wire ∪ remote）→ AI-SDK 形状。 */
async function modelsOf(view: TraeAccountView, hostFetch: typeof fetch): Promise<Record<string, unknown>> {
  const result = await fetch_trae_catalog(
    {
      provider: PLUGIN_ID,
      username: view.username,
      token: view.access,
      region: view.region,
      uid: view.userId,
      extras: identityExtraOf(view),
    },
    { fetchFn: hostFetch },
  );
  const out: Record<string, unknown> = {};
  for (const entry of result.entries) {
    out[entry.id] = {
      name: entry.name || entry.id,
      limit: {
        context: entry.context_window ?? undefined,
        output: entry.max_output ?? undefined,
      },
      capabilities: { input: { image: entry.vision === true } },
    };
  }
  return out;
}

/** 面板「额度」：trae 计费接口 → 窗口（used 是**已用**百分比）。 */
async function usageOf(view: TraeAccountView, hostFetch: typeof fetch): Promise<Record<string, unknown>> {
  const snapshot = await probe_trae_quota(
    {
      credentialKey: `${PLUGIN_ID}/${view.username}`,
      provider: PLUGIN_ID,
      username: view.username,
      token: view.access,
      region: view.region,
      uid: view.userId,
      extras: identityExtraOf(view),
    },
    { fetchFn: hostFetch },
  );
  const limit = snapshot.limit;
  const remaining = snapshot.remaining;
  const used =
    limit !== null && limit > 0 && remaining !== null
      ? Math.max(0, Math.min(100, Math.round(((limit - remaining) / limit) * 100)))
      : null;
  // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板的额度快照
  // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
  // 成功」、due-first 排序键全并列（退化成配置序）。口径：probe 快照的
  // `expires_at` 是唯一来源（`earliest_expiry` 已算好「还有余额的池里最早到期」）。
  const resetsAt = resetsAtOf(snapshot);
  return {
    windows: [
      {
        name: "额度",
        used,
        amount: remaining ?? undefined,
        limit: limit ?? undefined,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      },
    ],
    signIn: "kept",
  };
}

/**
 * 面板「签到」：查状态 → 没签就领。
 *
 * ⚠️ 宿主把「查状态 / 领取」两个意图压成同一个钩子（`pluginCheckin` 的 claim
 * 标志没往下传），所以这里自己判：已签 → done；没签 → 领一次。
 *
 * ## 设备号（2026-12-20 用户定案：移除派生，设备号在登录时确定）
 *
 * 签到设备号只来自登录凭据 raw 的 `device_id` / `machine_id`（客户端登录态
 * 导入，或独立发起授权时生成并持久化）—— 插件不再按 token 或「本机号+账号」
 * 派生设备号。缺设备号时 `traeCheckinStatus` 明确抛 `CheckinCredentialError`
 * （提示重新登录/导入客户端登录态），不静默伪造。
 */
async function checkinOf(
  view: TraeAccountView,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const account = {
    index: 0,
    username: view.username,
    token: view.access,
    region: view.region,
    device_id: view.deviceId || null,
    // 设备指纹头与 raw 持久化字段（device_brand/os_version/app_version/user_region）
    // 透传给签到请求头（traeCheckinDeviceOf 读 extra）；缺省用登录侧常量。
    extra: view.raw,
  };
  const status = await traeCheckinStatus(account, { fetchFn: hostFetch });
  if (status.checked_in || status.did_checked_in) {
    return { outcome: "done", credit: status.credits, message: status.message || "今日已签到" };
  }
  const claim = await traeCheckinClaim(account, { confirm: true, fetchFn: hostFetch });
  return {
    outcome: claim.claimed ? "claimed" : "failed",
    credit: claim.checkin.credits,
    message: claim.message,
  };
}

// ---------------------------------------------------------------------------
// 登录方法（2026-12-20 用户定案：两条登录链路，设备号在登录时确定）
// ---------------------------------------------------------------------------

/** 客户端登录态候选（面板/回执用，含用户名与来源提示）。 */
interface ClientCandidate {
  username: string;
  uid: string | null;
  edition: string | null;
  region: string;
  hint: string;
}

function clientCandidatesOf(accounts: ReturnType<typeof importTraeClientAccounts>): ClientCandidate[] {
  return accounts.map((a) => ({
    username: a.username,
    uid: a.uid ?? null,
    edition: a.edition ?? null,
    region: a.region ?? "cn",
    hint: a.hint,
  }));
}

/**
 * 登录方法 0：读取客户端登录态（真机设备号）。
 *
 * 行为：
 * - api 型（免浏览器），authorize 立即返回成功或明确的候选/失败；
 * - 扫描本机 Trae 桌面版 `storage.json`（+ CLI token）：发现到的账号与设备号
 *   来自客户端登录态（`device_id` / `machine_id` 由客户端登录时确定）；
 * - 多账号**不猜**：未指定账号（inputs.accountName）时返回失败并列出候选。
 */
function clientLoginMethod(hostOptions: Record<string, unknown>) {
  /** 客户端根目录/平台可经 options 注入（测试用临时目录；生产不传 = 默认 home）。 */
  const importOptions: TraeClientImportOptions = {
    ...(typeof hostOptions["clientHome"] === "string" ? { home: hostOptions["clientHome"] as string } : {}),
    ...(typeof hostOptions["clientPlatform"] === "string"
      ? { platformName: hostOptions["clientPlatform"] as string }
      : {}),
  };
  return {
    type: "api",
    label: "读取客户端登录态",
    prompts: [
      {
        type: "text",
        key: "accountName",
        message: "客户端账号名（可选；仅一个账号可留空）",
        placeholder: "留空自动使用唯一账号",
      },
    ],
    authorize(inputs: Record<string, string>): Record<string, unknown> {
      const accounts = importTraeClientAccounts(importOptions);
      if (accounts.length === 0) {
        return {
          type: "failed",
          error:
            "本机没有发现 Trae 客户端登录态（请先在 Trae 客户端登录，或改用「独立发起授权」）",
          candidates: [],
        };
      }
      const requested = inputs?.["accountName"];
      let picked;
      try {
        picked = pickTraeClientAccount(accounts, requested);
      } catch (err) {
        if (err instanceof TraeClientSelectionError) {
          return {
            type: "failed",
            error: err.message,
            candidates: clientCandidatesOf(err.candidates),
          };
        }
        throw err;
      }
      if (!picked.token) {
        return {
          type: "failed",
          error: `客户端登录态「${picked.username}」缺少访问令牌，请在 Trae 客户端重新登录`,
        };
      }
      return {
        type: "success",
        key: picked.token,
        access: picked.token,
        ...(picked.refreshToken ? { refresh: picked.refreshToken } : {}),
        ...(picked.uid ? { uid: picked.uid } : {}),
        metadata: picked.metadata,
      };
    },
  };
}

/**
 * 登录方法 1：独立发起授权（不依赖本机 Trae 客户端）。
 *
 * - oauth 型，method:"auto"、opened:false —— 面板打开返回的 URL，宿主立刻调
 *   callback 闭包等待本地 HTTP 回调（GET/POST /authorize）；
 * - 每次授权新生成 machine_id / device_id / P-256 密钥对，成功结果 metadata
 *   持久化设备字段（后续签到/刷新直接使用）；
 * - callback 负责：超时/失败转 `{type:"failed", error}`，不伪成功。
 */
function oauthLoginMethod(hostFetch: typeof fetch, hostOptions: Record<string, unknown>) {
  return {
    type: "oauth",
    label: "独立发起授权",
    prompts: [] as Array<Record<string, unknown>>,
    async authorize(_inputs: Record<string, string>): Promise<Record<string, unknown>> {
      const timeoutMs = typeof hostOptions["loginTimeoutMs"] === "number" ? hostOptions["loginTimeoutMs"] : undefined;
      let handle: TraeIndependentLoginHandle;
      try {
        handle = await startTraeIndependentLogin({ fetchFn: hostFetch, timeoutMs });
      } catch (err) {
        return {
          type: "failed",
          error: `启动 Trae 独立授权失败：${err instanceof Error ? err.message : String(err)}`,
        };
      }
      return {
        url: handle.url,
        instructions:
          "在浏览器打开授权页并登录 Trae 账号，完成后本页面会自动继续（如未自动完成请稍候，授权回调在后台等待）。",
        method: "auto",
        opened: false,
        callback: async (code?: string, ctx?: { signal?: AbortSignal }) => {
          try {
            const result = await handle.callback(code, ctx);
            return result;
          } catch (err) {
            return { type: "failed", error: err instanceof Error ? err.message : String(err) };
          } finally {
            await handle.cancel().catch(() => {});
          }
        },
      };
    },
  };
}

/**
 * 插件工厂。
 *
 * `options.fetch` 是宿主注入的**代理 fetch**（2026-12-13 起注入工厂第二参）——
 * 所有出站请求都必须走它，否则用户配的代理不生效。
 */
function server(_input: unknown, options: Record<string, unknown> = {}): Record<string, unknown> {
  const hostFetch = fetchOf(options);
  const diagnosticLogger = typeof options["diagnosticLogger"] === "function"
    ? options["diagnosticLogger"] as TraeDiagnosticLogger
    : undefined;
  /** DSH 会话号（chat.headers 钩子带进来）→ 上游稳定会话键。 */
  const state: { sessionId: string } = { sessionId: "" };
  /** 独立授权 loginTimeoutMs：可经 options 注入（测试/宿主配置）。 */
  const loginTimeoutMs =
    typeof options["loginTimeoutMs"] === "number" && Number.isFinite(options["loginTimeoutMs"])
      ? (options["loginTimeoutMs"] as number)
      : undefined;

  const accountOf = async (getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>) => {
    const snapshot = await getAuth();
    const view = accountViewOf(snapshot);
    if (!view.access) {
      throw new Error("[trae-plugin] 账号快照里没有 access token");
    }
    return view;
  };

  return {
    /** 静态描述：npm 决定线族（openai-compatible → chat）。 */
    config(cfg: Record<string, unknown>): void {
      const providers = (cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {}) as Record<
        string,
        unknown
      >;
      cfg["provider"] = providers;
      providers[PLUGIN_ID] = {
        name: "Trae IDE",
        npm: "@ai-sdk/openai-compatible",
        api: DEFAULT_API_BASE_CN,
      };
    },

    auth: {
      /** 网关取凭据快照 → 造 IDE 身份的 fetch。 */
      async loader(getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>) {
        const view = await accountOf(getAuth);
        return {
          baseURL: REGION_BASES[view.region] ?? DEFAULT_API_BASE_CN,
          fetch: await pluginFetchOf(view, () => state.sessionId, hostFetch, diagnosticLogger),
        };
      },
      /** 面板额度。 */
      async usage(getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>) {
        const view = await accountOf(getAuth);
        return usageOf(view, hostFetch);
      },
      /** 面板签到。 */
      async checkin(getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>) {
        const view = await accountOf(getAuth);
        return checkinOf(view, hostFetch);
      },
      /** 登录方式（2026-12-20）：读取客户端登录态 / 独立发起授权。 */
      methods: [
        clientLoginMethod(options),
        oauthLoginMethod(hostFetch, loginTimeoutMs === undefined ? {} : { loginTimeoutMs }),
      ],
    },

    provider: {
      id: PLUGIN_ID,
      /** 面板模型目录。 */
      async models(
        _provider: unknown,
        ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
      ): Promise<Record<string, unknown>> {
        const snapshot = await ctx.auth;
        const view = accountViewOf(snapshot);
        if (!view.access) {
          throw new Error("[trae-plugin] 模型目录需要账号快照");
        }
        return modelsOf(view, hostFetch);
      },
    },

    /**
     * magpie 请求头链第四层（字面键名 `"chat.headers"`）：把 DSH 会话号留下来。
     *
     * 桥只在有 providerId 时调它；钩子异常会被桥吞掉（不影响请求）。
     */
    "chat.headers"(input: { sessionID?: string }): void {
      if (typeof input?.sessionID === "string" && input.sessionID !== "") {
        state.sessionId = input.sessionID;
      }
    },
  };
}

export default {
  id: PLUGIN_ID,
  server,
};
