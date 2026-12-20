/**
 * OpenAI Chat Completions 语义 —— 请求解码 + SSE/JSON 编码。
 *
 * 本文件是原 `core/gateway/server.ts` 里 `handleChatCompletions` 的**原样搬迁**：
 * 行为约束与拆分前完全一致（SSE 帧逐字节、错误体与状态码不变），只是把
 * 「注入依赖」从 `GatewayOptions` 换成组件的 {@link ApiInterfaceDeps}，
 * 并把选路前的异步钩子/请求前闸留给宿主注入。
 *
 * 请求路径顺序（app.py 模块 docstring「请求路径（顺序是用户定案，不可调换）」）：
 * 1. 鉴权（`requireKey` —— 由网关路由层在**委托之前**完成，本文件不管）；
 * 2. 解析对外模型名（缺 model → 400「缺少 model」；未知模型 → 404）；
 * 3. 调注入的 {@link Upstream}（路由核心通过注入接口，**不 import**
 *    router/scheduler —— 换档/亲和/并发由注入方实现）；
 * 4. 流式直出（只加 SSE 帧）；失败按注入方的重试语义换档。
 *
 * @module src/components/api-interface/chat
 */

import { clientDisconnectSignal } from "@as-one/core/src/gateway/sse.js";
import {
  cacheRoutingKeyOf,
  classifyRequestFields,
  type RequestFieldReport,
} from "@as-one/core/src/gateway/request-fields.js";
import { inboundReasoningEffort } from "@as-one/core/src/gateway/thinking-control.js";
import { GatewayHttpError, readJsonBody, sendJson } from "@as-one/core/src/gateway/http.js";
import {
  UpstreamError,
  type ChatCompletionRequest,
  type RequestDoneInfo,
  type UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

import { forwardStream } from "./stream.js";
import {
  RedactRejectedError,
  redactRequestForLog,
  wrapRedactedUpstream,
} from "../../wire.js";
import type { ApiHttpRequest, ApiHttpResponse, ApiInterfaceDeps } from "./types.js";

// ---------------------------------------------------------------------------
// 请求 → 上游请求(`_build_request` / `UpstreamRequest.to_body` 的网关侧)
// ---------------------------------------------------------------------------

export function toUpstreamRequest(body: ChatCompletionRequest, stream: boolean): UpstreamRequest {
  // ⚠️ `max_completion_tokens` 是 OpenAI 的同义字段,一起收(决策 O1)。
  // 0 经 `||` 归 undefined —— 客户端显式发 0 视为「没带」。
  const mtClient = body.max_tokens || body.max_completion_tokens;
  // ⚠️ 字段分类(m09081):**能处理就处理,不能处理就丢弃,绝不拒绝请求**。
  // 这里只负责把结果挂到请求上;丢弃清单会一路传到请求明细里。
  const fieldReport = classifyRequestFields(body);
  // 思考:三种协议的标准写法归一成内部 `reasoning_effort`(用户 m19037)——
  // `reasoning_effort` / `reasoningEffort` / `thinking:{type}` /
  // `output_config.effort` / `reasoning:{effort}`,关闭思考归成 `"none"`。
  // 网关不解释档位值;上游说不支持就丢参重试(见 isReasoningEffortRejection)。
  // **未指定时连键都不加**(用户 m09081:「其他未指定就不添加,让上游自行决定」)。
  const reasoningEffort = inboundReasoningEffort(body);
  return {
    model: body.model,
    messages: body.messages ?? [],
    stream,
    temperature: body.temperature,
    // 首档先按客户端原值填;真正的钳制在网关注入侧(那时才知道当轮成员是谁、
    // 上限多少)—— 见 `gateway-upstream.ts` 的 `clampMaxTokens`。
    max_tokens: mtClient,
    // 客户端**原始**意图另存一份:换档重试时必须从这里重算,不能拿上一轮
    // 已经钳过的 `max_tokens` 继续 min。
    maxTokensClient: mtClient,
    top_p: body.top_p,
    stop: body.stop,
    tools: body.tools,
    tool_choice: body.tool_choice,
    ...(reasoningEffort === undefined ? {} : { reasoning_effort: reasoningEffort }),
    // 缓存路由键(billion-context):网关拿它做端点亲和,**不进上游 body**。
    prompt_cache_key: cacheRoutingKeyOf(body),
    // 丢弃清单(仅记录用;对请求结果无影响)。
    discarded_fields: fieldReport.discarded.length > 0 ? fieldReport.discarded : undefined,
    extra: {} as Record<string, unknown>,
  };
}

/**
 * 记录一次请求的**字段处置**:消费了哪些内部键、丢弃了哪些不认识的字段。
 *
 * ⚠️ 这是「不拒绝请求」原则的配套观测:客户端带了网关不认识的字段时,请求照常
 * 跑,但用户得能看到「哪些字段被丢了」—— 否则一个参数静默消失,排查成本极高。
 */
export function logFieldReport(
  deps: ApiInterfaceDeps,
  report: RequestFieldReport,
  model: string,
): void {
  if (report.consumed.length > 0) {
    deps.logger?.info?.(
      `[gateway] 内部键 model=${model}: ${report.consumed.join(", ")}`,
    );
  }
  if (report.discarded.length > 0) {
    deps.logger?.warn?.(
      `[gateway] 丢弃无法处理的请求字段 model=${model}: ${report.discarded.join(", ")}`,
    );
  }
}

// ---------------------------------------------------------------------------
// 请求完成记账(请求日志的网关侧入口)
// ---------------------------------------------------------------------------

/**
 * 读「本地端口这一跳」显式带来的会话号头（`x-as-one-session-id`）。
 *
 * 为什么要有这个头：DSH 的请求经 adapter 走本地 4000 端口时，出站 body 由
 * `localPortBodyOf` 按白名单构造，会**摘掉 session_id**；adapter 侧又拿不到
 * 会话上下文，只能按内容哈希派生 `lnx-*` 派生会话（面板「-」分组、请求不
 * 归入会话）。port-upstream 的 `headersOf` 因此把 `extra.session_id` 显式
 * 写成这个头，网关侧优先采用它，读不到再回落 deriveSessionId。
 */
export function sessionIdHeaderOf(
  headers: NodeJS.Dict<string | string[]>,
): string | undefined {
  const wanted = "x-as-one-session-id";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
  const value = key === undefined ? undefined : headers[key];
  if (value === undefined || value === null) return undefined;
  const raw = Array.isArray(value) ? (value[0] ?? "") : value;
  const trimmed = String(raw).trim();
  return trimmed.length > 0 ? trimmed : undefined;
}

/** 判断是否为 adapter → 本地 4000 网关的内部转发请求。 */
export function internalForwardHeaderOf(
  headers: NodeJS.Dict<string | string[]>,
): boolean {
  const wanted = "x-as-one-internal-forward";
  const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
  const value = key === undefined ? undefined : headers[key];
  const raw = Array.isArray(value) ? value[0] : value;
  return typeof raw === "string" && raw.trim() === "1";
}

/**
 * 请求来源标记(2026-12-10 用户定案):bill/billion-context 会给请求加
 * `x-bili-plugin-*` 头,purpose=compaction 的就是压缩摘要请求 —— 必须能在
 * 明细日志/面板里单独认出来。header 缺失时按最后一条 system/user 文本里的
 * 特征串兜底,并**如实记录 purpose_source**(启发式不能伪装成事实)。
 * 只读入站头与 body,不改协议/鉴权/选路。
 */
export function requestSourceOf(
  headers: NodeJS.Dict<string | string[]>,
  body: unknown,
): Pick<RequestDoneInfo, "origin" | "purpose" | "agent" | "conversation" | "purpose_source"> {
  const head = (name: string): string | null => {
    const wanted = name.toLowerCase();
    const key = Object.keys(headers).find((k) => k.toLowerCase() === wanted);
    const value = key === undefined ? undefined : headers[key];
    if (value === undefined || value === null) return null;
    return Array.isArray(value) ? (value[0] ?? null) : value;
  };
  const purpose = head("x-bili-plugin-purpose");
  const agent = head("x-bili-plugin-agent");
  const conversation = head("x-bili-plugin-conversation");
  // 任一 x-bili-* 头存在 → bill(不要求是我们认识的三个;未知头也算来源证据)。
  const anyBili = Object.keys(headers).some((k) => k.toLowerCase().startsWith("x-bili-") && head(k) !== null);
  if (anyBili) {
    return {
      origin: "bill",
      purpose,
      agent,
      conversation,
      purpose_source: purpose === null ? null : "header",
    };
  }
  // 兜底:最后一条 system/user 文本含 bill 压缩摘要特征串 → 启发式判 compaction。
  const textOf = (v: unknown): string => {
    if (typeof v === "string") return v;
    if (Array.isArray(v)) {
      return v.map((piece) => {
        if (typeof piece === "string") return piece;
        if (piece && typeof piece === "object") {
          const obj = piece as Record<string, unknown>;
          return typeof obj.text === "string" ? obj.text : "";
        }
        return "";
      }).join("\n");
    }
    return "";
  };
  const root = body && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const messages = Array.isArray(root.messages) ? root.messages : [];
  let lastText = textOf(root.system);
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const m = msg as Record<string, unknown>;
    if (m.role === "system" || m.role === "user") lastText = textOf(m.content);
  }
  if (/scannable bullets/i.test(lastText) || /COMPACTION/i.test(lastText)) {
    return { origin: "bill", purpose: "compaction", agent: null, conversation: null, purpose_source: "heuristic" };
  }
  return { origin: "direct", purpose: null, agent: null, conversation: null, purpose_source: null };
}

/**
 * 触发 onRequestDone 挂钩。挂钩抛错不得影响已发出的响应/请求流程:
 * 记账失败是观测问题,不是请求问题 —— 内部吞掉并走 logger.error。
 */
export function fireRequestDone(deps: ApiInterfaceDeps, info: RequestDoneInfo): void {
  if (!deps.onRequestDone) return;
  try {
  // 请求日志落盘前脱敏（用户 2026-12-17 定案：绝不打印原值）。
  const redactedInfo =
    info.request === undefined
      ? info
      : { ...info, request: redactRequestForLog(info.request, deps.getSetting) };
  deps.onRequestDone(redactedInfo);
  } catch (exc) {
    deps.logger?.error?.("[gateway] onRequestDone 挂钩抛错", exc);
  }
}

/**
 * 失败钩子的安全调用：宿主用它做渠道熔断，它自己失败不能把原错误盖成 500。
 * （与 {@link fireRequestDone} 同一条纪律：观测/补救路径不得影响请求语义。）
 */
export async function runFailureHook(deps: ApiInterfaceDeps, exc: unknown): Promise<void> {
  if (!deps.onFailure) return;
  try {
    await deps.onFailure(exc);
  } catch (hookError) {
    deps.logger?.error?.("[gateway] onFailure 挂钩抛错(已忽略,不掩盖原错误)", hookError);
  }
}

/** 失败路径定型(exc → ok/status/error/error_kind)。 */
export function doneFromError(
  exc: unknown,
  latencyMs: number,
): Pick<RequestDoneInfo, "ok" | "status" | "error" | "error_kind" | "latency_ms"> {
  if (exc instanceof UpstreamError) {
    return { ok: false, status: exc.httpStatus, error: exc.detail, error_kind: exc.kind, latency_ms: latencyMs };
  }
  if (exc instanceof GatewayHttpError) {
    let text: string;
    try {
      text = JSON.stringify(exc.body);
    } catch {
      text = String(exc.body);
    }
    return { ok: false, status: exc.status, error: text, error_kind: null, latency_ms: latencyMs };
  }
  const message = exc instanceof Error ? exc.message : String(exc);
  return { ok: false, status: 500, error: message, error_kind: null, latency_ms: latencyMs };
}

/**
 * 流式(或普通)usage → 三键:cached=prompt_tokens_details.cached_tokens。
 * usage 缺失 → null(逐 token 字段不得捏造 0)。
 */
export function usageToTokens(usage: unknown): RequestDoneInfo["usage"] {
  if (!usage || typeof usage !== "object") return null;
  const u = usage as Record<string, unknown>;
  const details = (u.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const num = (v: unknown): number | undefined => {
    if (v === undefined || v === null) return undefined;
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : undefined;
  };
  return {
    prompt_tokens: num(u.prompt_tokens) ?? 0,
    cached_tokens: num(details.cached_tokens) ?? 0,
    completion_tokens: num(u.completion_tokens) ?? 0,
  };
}

// ---------------------------------------------------------------------------
// handler
// ---------------------------------------------------------------------------

/**
 * `POST /v1/chat/completions` 的处理逻辑（原 `server.ts` 内联版本）。
 *
 * @param deps 组件注入依赖（选路/会话派生/日志/记账）
 */
export async function handleChatCompletions(
  req: ApiHttpRequest,
  res: ApiHttpResponse,
  deps: ApiInterfaceDeps,
): Promise<void> {
  const bodyRaw = await readJsonBody(req);
  const body = (bodyRaw ?? {}) as ChatCompletionRequest;
  const model = String(body.model ?? "").trim();
  if (!model) {
    throw new GatewayHttpError(400, { detail: "缺少 model" });
  }
  const stream = Boolean(body.stream);
  const source = requestSourceOf(req.headers, body);
  const internalForward = internalForwardHeaderOf(req.headers);
  const requestDone = internalForward ? undefined : (info: RequestDoneInfo) => fireRequestDone(deps, info);

  // 宿主钩子（额度预热）与渠道级熔断：核心网关不注入 = 完全保持旧行为。
  if (deps.beforeResolve) await deps.beforeResolve();
  if (deps.guard?.(model, req, res)) return;

  const upstream = deps.resolveUpstream(model);
  if (!upstream) {
    // 未知模型 404(含真实模型直连 404;`_model_exists` 判据:
    // 逻辑模型与真实模型都算 —— 这里由注入方的 resolveUpstream 决定存在性)
    throw new GatewayHttpError(404, { detail: `未知模型: ${model}` });
  }
  const redactedUpstream = wrapRedactedUpstream(upstream, deps.getSetting, { logger: deps.logger });

  const signal = clientDisconnectSignal(req, res);
  const fieldReport = classifyRequestFields(body);
  const upstreamReq = toUpstreamRequest(body, stream);
  logFieldReport(deps, fieldReport, model);

  // 会话 id:上游适配器读 req.extra.session_id 做会话亲和(gateway-upstream
  // sessionOf 同款),bodyFor 会摘除该键 → 必不透传给上游。
  // 本地 4000 端口这一跳必须**显式传会话号**：出站 body 走 bodyFor 白名单会
  // 摘掉 session_id，adapter 侧只能按内容哈希派生 `lnx-*` 派生会话（面板「-」
  // 分组、请求不归入会话）。所以这里优先读 `x-as-one-session-id` 头（port
  // 这一跳由 headersOf 带上），读不到再回落 deriveSessionId。
  const sessionId = sessionIdHeaderOf(req.headers) ?? deps.deriveSessionId?.(body);
  if (sessionId !== undefined) (upstreamReq.extra ??= {}).session_id = sessionId;

  // 客户端断开信号交给上游:让它 abort 自己的 fetch,流生成器因此抛错退出,
  // catch 里的 router.finish 会归还并发槽位。不做这一步,槽位要等到租期
  // (inflight-ledger 600s)被 purge 扫掉 —— 客户端一断开,该档位就卡死。
  upstreamReq.clientSignal = signal;
  upstreamReq.requestSource = source;

  const t0 = Date.now();
  if (stream) {
    try {
      await forwardStream(res, redactedUpstream, upstreamReq, signal, (outcome, usage, firstChunkMs, totalMs, streamTiming) => {
        if (outcome !== "ok") {
          deps.logger?.warn?.(
            `[gateway] stream ${outcome} model=${model} ttft=${firstChunkMs ?? "-"}ms total=${totalMs}ms`,
          );
        }
        const ok = outcome === "ok";
        requestDone?.({
          ...source,
          model,
          stream: true,
          ok,
          status: outcome === "client_disconnected" ? 0 : 200,
          error: ok
            ? null
            : outcome === "client_disconnected"
              ? "客户端断开"
              : "流式传输中断(首块后失败)",
          error_kind: null,
          latency_ms: totalMs,
          ttft_ms: firstChunkMs ?? null,
          // 三段计时（用户 2026-12-09 定案，任务卡 O）：缺失回落 null。
          first_byte_ms: streamTiming?.firstByteMs ?? null,
          first_content_ms: streamTiming?.firstContentMs ?? null,
          first_reasoning_ms: streamTiming?.firstReasoningMs ?? null,
          usage: usageToTokens(usage),
          session_id: sessionId ?? null,
          prompt_cache_key: cacheRoutingKeyOf(body),
          discarded_fields: fieldReport.discarded.length > 0 ? fieldReport.discarded : null,
          request: body,
        });
      });
    } catch (exc) {
      // 首块前失败:响应未发,错误交外层统一出口;请求日志仍要记一笔。
      // ⚠️ 2026-12-18 用户报「可能没有正确归入 bill 压缩请求」:这里原先漏了
      // `...source`,于是**所有首块前失败的请求**(并发已满 503、鉴权失败、
      // 未知模型…)origin/purpose 全落 null —— bill 的压缩摘要一旦撞上并发上限,
      // 在明细日志里就退化成「来源不明」，面板/统计无法把它们算进 bill 名下。
      // 来源判定与成败无关(它读的是入站头与 body)，四条出口必须一致带上。
      requestDone?.({
        ...source,
        model,
        stream: true,
        ...doneFromError(exc, Date.now() - t0),
        ttft_ms: null,
        session_id: sessionId ?? null,
        prompt_cache_key: cacheRoutingKeyOf(body),
        discarded_fields: fieldReport.discarded.length > 0 ? fieldReport.discarded : null,
        request: body,
      });
      await runFailureHook(deps, exc);
      throw exc;
    }
    return;
  }

  // 非流式:可以在任何时刻换号(响应还没发出去)—— 换档语义在注入方。
  try {
    const payload = await redactedUpstream.complete(upstreamReq);
    sendJson(res, 200, payload);
    requestDone?.({
      model,
      stream: false,
      ok: true,
      status: 200,
      error: null,
      error_kind: null,
      latency_ms: Date.now() - t0,
      ttft_ms: null,
      usage: usageToTokens((payload as { usage?: unknown } | null | undefined)?.usage),
      session_id: sessionId ?? null,
      prompt_cache_key: cacheRoutingKeyOf(body),
      discarded_fields: fieldReport.discarded.length > 0 ? fieldReport.discarded : null,
      request: body,
    });
  } catch (exc) {
    // 同流式的首块前失败分支:非流式失败也必须带 `...source`,
    // 否则 bill 的压缩摘要请求失败后照样落「来源不明」。
    requestDone?.({
      ...source,
      model,
      stream: false,
      ...doneFromError(exc, Date.now() - t0),
      ttft_ms: null,
      session_id: sessionId ?? null,
      prompt_cache_key: cacheRoutingKeyOf(body),
      discarded_fields: fieldReport.discarded.length > 0 ? fieldReport.discarded : null,
      request: body,
    });
    await runFailureHook(deps, exc);
    throw exc;
  }
}
