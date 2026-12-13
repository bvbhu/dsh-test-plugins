/**
 * 上游流式解析 —— 从 gateway-upstream.ts 拆出(重构第八刀)。
 *
 * 职责:把上游的 SSE 字节流拆成行、解析成 chunk,并处理 trae 事件协议与
 * workbuddy 的 XML 工具副本过滤。`data: [DONE]` 必须识别(否则上游 1.5s
 * 说完、socket 空等到超时,这是历史上有过的 TTFT 事故)。
 */

import { UpstreamError, UpstreamErrorKind, type ChatCompletionChunk } from "@as-one/core/src/gateway/types.js";
import { anthropicErrorOf, createAnthropicChunkTranslator } from "@as-one/core/src/wire/anthropic.js";
import { createResponsesChunkTranslator, parseResponsesSseEvent, responsesErrorOf } from "@as-one/core/src/wire/responses.js";
import { createCodeartsTranslator } from "@as-one/core/src/connectors/codearts-wire.js";
import { wireFamilyOf } from "@as-one/core/src/wire/index.js";
import type { WireFamily } from "@as-one/core/src/wire/index.js";
import { decodeTraeEvent, TraeChunkBuilder, TraeSseParser } from "@as-one/core/src/connectors/trae-wire.js";
import {
  decorateWorkbuddyChunk,
  filterWorkbuddyChunk,
  XmlToolCallCopyFilter,
} from "@as-one/core/src/connectors/workbuddy-wire.js";
import { isWorkbuddyWire } from "@as-one/core/src/connectors/workbuddy-gate.js";

export interface ChunkMeta {
  completionId: string;
  created: number;
  model: string;
  /**
   * 拿到第一条**非空、非 `[DONE]` 的原始行**时回调一次(2026-12-01 用户报
   * hyperai 200/0-0-0 后加的诊断位)。
   *
   * 上游 200 但零 chunk 时(假流式 / 中转吞内容),错误详情里带上这条原始行,
   * 才能分辨「上游回了空 SSE」还是「中转把内容吃了」。行已去换行、截 200 字符,
   * 只在错误详情里出现,**绝不**进日志 / 数据库。
   *
   * 可选字段:既有调用点不传即无此诊断,不改变任何既有行为。
   */
  onFirstRawLine?: (line: string) => void;
  /**
   * 三段计时回调（用户 2026-12-09 定案，任务卡 O）：每个 yield 出来的 chunk
   * 按「首字节 / 首正文 / 首推理」三类首次出现各回调一次。计时由调用方按
   * 自己的 t0 完成（本模块不碰 clock）。可选：既有调用点不传即零开销。
   */
  onChunkKind?: (kind: "byte" | "content" | "reasoning") => void;
}

/**
 * 判一个 chunk 属于哪类「首次」信号（用户 2026-12-09 定案）。
 * - `byte`：任意 chunk（含 role-only / 空 delta / usage-only），由调用方在
 *   每个 yield 处无条件记一次首字节；
 * - `reasoning`：`choices[0].delta.reasoning_content` / `reasoning` 非空；
 * - `content`：`choices[0].delta.content` / `message.content` 非空。
 *
 * 判定全程 unknown + 收窄，畸形上游帧一律当「无此信号」，绝不抛错
 * （任务卡 §1：判定失败只记 null + debug warn，不影响主流）。
 */
function chunkSignals(chunk: unknown): { content: boolean; reasoning: boolean } {
  let content = false;
  let reasoning = false;
  try {
    if (!chunk || typeof chunk !== "object") return { content, reasoning };
    const obj = chunk as Record<string, unknown>;
    const choices = obj.choices;
    if (!Array.isArray(choices) || choices.length === 0) return { content, reasoning };
    const first = choices[0];
    if (!first || typeof first !== "object") return { content, reasoning };
    const choice = first as Record<string, unknown>;
    // 流式 delta 优先；非流式归一化块（message.content）也认，兼容上游差异。
    const delta = (choice.delta && typeof choice.delta === "object" ? choice.delta : choice.message) as Record<string, unknown> | null;
    if (!delta) return { content, reasoning };
    const c = delta.content;
    if (typeof c === "string" && c.length > 0) content = true;
    // 部分厂商用 `reasoning`、规范名是 `reasoning_content`，两者都认。
    for (const key of ["reasoning_content", "reasoning"] as const) {
      const r = delta[key];
      if (typeof r === "string" && r.length > 0) {
        reasoning = true;
        break;
      }
    }
  } catch {
    // 判定失败 = 没有信号；绝不因诊断逻辑抛断主流。
  }
  return { content, reasoning };
}

/** 对单个 chunk 触发三段回调（首字节无条件、正文/推理按信号）。 */
function reportChunkKinds(meta: ChunkMeta, chunk: unknown): void {
  if (!meta.onChunkKind) return;
  try {
    meta.onChunkKind("byte");
    const { content, reasoning } = chunkSignals(chunk);
    if (reasoning) meta.onChunkKind("reasoning");
    if (content) meta.onChunkKind("content");
  } catch {
    // 回调异常不得影响主流（诊断逻辑零副作用）。
  }
}

/**
 * 逐行读上游响应体(已按 \n 切分,行尾 trim)。
 * 通用迭代器,协议差异在 parse 阶段处理。
 * 注意:空行必须保留 —— SSE 协议里空行是事件分隔符
 * (TraeSseParser.consumeLine("") 触发 dispatch),丢了会整条流合并成一个事件。
 */
/** SSE 结束标记(上游说完就发;之后 socket 可能还挂着 keep-alive)。 */
export const SSE_DONE = "[DONE]";

/** 这一行是不是结束标记(容忍 `data:[DONE]` / `data: [DONE]`)。 */
export function isSseDoneLine(line: string): boolean {
  return line.startsWith("data:") && line.slice("data:".length).trim() === SSE_DONE;
}

export async function* rawLines(stream: ReadableStream<Uint8Array>): AsyncGenerator<string> {
  const reader = stream.getReader();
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
        // ⚠️ 见到 `data: [DONE]` **立刻收连接**:上游说完之后 socket 可能还
        // 挂着 keep-alive,继续 read() 会一直等到读超时才返回 —— 实测模型
        // 1s 就答完、整轮却记到 183s。`_attempt` 同款:
        // 「上游说完:立刻收连接,不空等到超时」。
        if (isSseDoneLine(line)) {
          await reader.cancel().catch(() => {});
          return;
        }
      }
    }
    const tail = buf.trim();
    if (tail) yield tail;
  } finally {
    // cancel() 之后 releaseLock 会抛(流已关闭),这里必须吞掉 ——
    // 否则异常会冒到 iterUpstreamChunks,把「正常收尾」变成 failed_after_start。
    try {
      reader.releaseLock();
    } catch {
      // 已 cancel / 已释放:无锁可还
    }
  }
}

/** 通用 SSE data 行 → JSON 载荷(非 data 行/空/[DONE] → null)。 */
export function sseDataPayload(line: string): unknown | null {
  if (!line.startsWith("data:")) return null;
  const data = line.slice("data:".length).trim();
  if (data === "" || data === "[DONE]") return null;
  try {
    return JSON.parse(data);
  } catch {
    return null;
  }
}

/**
 * 按协议产 chunk 流:
 * - openai:sseDataPayload → 直接当 chunk(带 choices 校验);
 * - sensenova:sseDataPayload + 心跳丢块(choices 与 usage 都空);
 * - workbuddy:sseDataPayload + XML 工具副本过滤 + id/created/model 装饰;
 * - trae:SseParser → decodeTraeEvent → TraeChunkBuilder(错误事件在
 *   builder.feed 内抛 solo_error)。
 */
export async function* iterUpstreamChunks(
  body: ReadableStream<Uint8Array>,
  protocol: string,
  meta: ChunkMeta,
  providerId = "",
  /**
   * 插件描述符推导的线族覆盖：plugin 协议不在 wire 注册表里，由
   * src/gateway-upstream.ts 把 family 透传到既有族分支。不传 = 完全旧行为。
   */
  familyOverride?: WireFamily,
): AsyncGenerator<ChatCompletionChunk> {
  const family = familyOverride ?? wireFamilyOf(protocol);
  if (protocol === "trae") {
    const parser = new TraeSseParser();
    const builder = new TraeChunkBuilder(meta.completionId, meta.created, meta.model);
    for await (const line of rawLines(body)) {
      for (const [event, data] of parser.push(`${line}\n`)) {
        const decoded = decodeTraeEvent(event, data);
        for (const chunk of builder.feed([decoded])) {
          reportChunkKinds(meta, chunk);
          yield chunk;
        }
      }
    }
    for (const chunk of parser.finish().flatMap(([event, data]) => {
      const decoded = decodeTraeEvent(event, data);
      return builder.feed([decoded]);
    })) {
      reportChunkKinds(meta, chunk);
      yield chunk;
    }
    for (const chunk of builder.finish()) {
      reportChunkKinds(meta, chunk);
      yield chunk;
    }
    return;
  }

  if (protocol === "codearts") {
    // CodeArts（任务卡 Q §B）：上游帧可能是**累计全文**（`text` 字段每帧全量，
    // glm-5.3 这类模型）或 OpenAI 增量（`delta.content`）——统一经 translator
    // 还原成 OpenAI 增量 chunk。翻译器对重复帧幂等、对业务错误帧静默丢弃。
    // 每个 yield 前同样触发三段计时（此前 codearts 走 openai 通用分支，
    // 累计帧被 choices 过滤丢掉，first_byte 117/117 全 null）。
    let firstRawLineReported = false;
    const tr = createCodeartsTranslator({ model: meta.model });
    for await (const line of rawLines(body)) {
      if (!firstRawLineReported && line.trim() !== "" && !isSseDoneLine(line)) {
        firstRawLineReported = true;
        meta.onFirstRawLine?.(line.replace(/\s+/g, " ").slice(0, 200));
      }
      const obj = sseDataPayload(line);
      if (obj === null || typeof obj !== "object") continue;
      for (const chunk of tr.push(obj)) {
        reportChunkKinds(meta, chunk);
        yield chunk as unknown as ChatCompletionChunk;
      }
    }
    for (const chunk of tr.finish()) {
      reportChunkKinds(meta, chunk);
      yield chunk as unknown as ChatCompletionChunk;
    }
    return;
  }

  if (family === "anthropic") {
    // Anthropic SSE → OpenAI chunk。帧仍是标准 `data: {json}`(只是事件语义是
    // Anthropic 那套:message_start / content_block_delta / message_delta …),
    // 所以逐行喂解析器即可,不需要缓冲整块。按**线族**分支而不是按协议名:
    // 以后新增 Messages 渠道不需要再改这里。
    //
    // ⚠️ 上游会在流中回 `type:"error"` 帧(比如额度耗尽),它不是 HTTP 错误,
    // 只能在这里中断——否则客户端会收到半截回答且 HTTP 200。
    const tr = createAnthropicChunkTranslator(meta);
    for await (const line of rawLines(body)) {
      if (isSseDoneLine(line)) return;
      const obj = sseDataPayload(line);
      if (obj === null || typeof obj !== "object") continue;
      const upstreamError = anthropicErrorOf(obj);
      if (upstreamError !== null) {
        throw new UpstreamError(UpstreamErrorKind.Upstream, `[${providerId || protocol}] 流中错误:${upstreamError}`, {
          statusCode: 502,
        });
      }
      for (const chunk of tr.handle(obj)) {
        reportChunkKinds(meta, chunk);
        yield chunk as unknown as ChatCompletionChunk;
      }
      if (tr.finished) return;
    }
    return;
  }

  if (family === "responses") {
    // Responses 方言：data JSON 自带 type，parseResponsesSseEvent 只负责兼容
    // event: 行变体；流中 error/failed 不是 HTTP 错误，必须在这里抛断，
    // 否则客户端会收到半截回答且 HTTP 200（与 anthropic 分支同因）。
    const tr = createResponsesChunkTranslator(meta);
    const state = {};
    for await (const line of rawLines(body)) {
      if (isSseDoneLine(line)) return;
      const ev = parseResponsesSseEvent(line, state);
      if (ev === null) continue;
      const upstreamError = responsesErrorOf(ev);
      if (upstreamError !== null) {
        throw new UpstreamError(UpstreamErrorKind.Upstream, `[${providerId || protocol}] 流中错误:${upstreamError}`, {
          statusCode: 502,
        });
      }
      for (const chunk of tr.handle(ev)) {
        reportChunkKinds(meta, chunk);
        yield chunk as unknown as ChatCompletionChunk;
      }
      // tr.handle 内部遇 error 帧会抛 UpstreamError；这里只认正常 completed/incomplete。
      if (tr.finished) return;
    }
    return;
  }

  if (isWorkbuddyWire(protocol)) {
    const flt = new XmlToolCallCopyFilter();
    for await (const line of rawLines(body)) {
      const obj = sseDataPayload(line);
      if (obj === null || typeof obj !== "object") continue;
      const chunk = filterWorkbuddyChunk(obj as Record<string, unknown>, flt);
      const decorated = decorateWorkbuddyChunk(chunk, meta.completionId, meta.created, meta.model);
      reportChunkKinds(meta, decorated);
      yield decorated;
    }
    flt.finish();
    return;
  }

  // openai / sensenova:通用 SSE data 行(openai 也常发 data: 帧)。
  let firstRawLineReported = false;
  for await (const line of rawLines(body)) {
    // ⚠️ 诊断位(2026-12-01):第一条非空、非 [DONE] 的原始行交给调用方,
    // 只在「上游 200 但零 chunk」的错误详情里用。空行 / [DONE] 都不是内容。
    if (!firstRawLineReported && line.trim() !== "" && !isSseDoneLine(line)) {
      firstRawLineReported = true;
      meta.onFirstRawLine?.(line.replace(/\s+/g, " ").slice(0, 200));
    }
    const obj = sseDataPayload(line);
    if (obj === null || typeof obj !== "object") continue;
    const raw = obj as Record<string, unknown>;
    if (protocol === "sensenova") {
      // 纯心跳块:choices 与 usage 都空 → 丢
      const choices = raw.choices;
      if ((!Array.isArray(choices) || choices.length === 0) && raw.usage == null) continue;
    }
    const choices = raw.choices;
    // ⚠️ **放行 usage-only 尾块**:choices 为空但 usage 有值的块是上游
    // 回报 token 统计的唯一载体(stream_options.include_usage 才发),
    // 以前被这里整块丢掉 → forwardStream 的 `usage = chunk.usage`
    // 永远收不到 → 日志/统计缺 token、tps 算不出来。
    // 与 sensenova 分支同口径(choices 与 usage 都空才丢)。
    if ((!Array.isArray(choices) || choices.length === 0) && raw.usage == null) continue;
    reportChunkKinds(meta, raw);
    yield raw as unknown as ChatCompletionChunk;
  }
}
