/**
 * SSE 写出的公共工具 —— chat 与 message 两个语义共用**同一套流式骨架**。
 *
 * ## 为什么抽这一层
 *
 * 「首块之前失败可以改状态码、首块之后只能让流断掉」这套惰性响应头语义
 * （见 `forwardStream` 的长注释）是**唯一**的流式正确性来源。如果 Messages
 * 自己再写一条循环，就必然要复制客户端断开、usage 收集、失败分类这些细节 ——
 * 两份实现迟早分叉，而分叉的表现是「某一种 API 在断开时泄漏并发槽位」。
 *
 * 所以这里把循环固定成一份，只把**编码差异**交给 {@link SseStreamCodec}：
 *
 * | 语义 | open() | encode(chunk) | close() |
 * | --- | --- | --- | --- |
 * | OpenAI chat | `[]` | `data: {chunk}\\n\\n` | `data: [DONE]\\n\\n` |
 * | Anthropic messages | `message_start` | `content_block_*` 事件帧 | `message_delta` + `message_stop` |
 *
 * @module src/components/api-interface/stream
 */

import type { ServerResponse } from "node:http";

import {
  SSE_RESPONSE_HEADERS,
  ssePackChunk,
  ssePackDone,
} from "@as-one/core/src/gateway/sse.js";
import type {
  ChatCompletionChunk,
  StreamTiming,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

/** 流式结局（与 `forwardStream` 注入方回调同口径）。 */
export type StreamOutcome = "ok" | "client_disconnected" | "failed_after_start";

/**
 * 断开信号 → 立即 reject 的 Promise（与 `iterator.next()` 赛跑用）。
 *
 * 命中后 `next()` 的结果不再需要 —— 调用方按断连语义收尾。**不 remove 监听**
 * 也没关系：命中即 `{ once: true }`，signal 只会 abort 一次。
 */
function abortRace(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(new Error("client disconnected"));
      return;
    }
    signal.addEventListener("abort", () => reject(new Error("client disconnected")), {
      once: true,
    });
  });
}

/**
 * 关掉上游生成器：**有界等待** `.return()` 落地（2026-12-19 task-18）。
 *
 * 为什么不能裸 `await iterator.return?.()`：`.return()` 是 return completion,
 * 生成器若悬在内层 await（上游 `reader.read()`）上,它的 Promise 要等那个
 * await 落地才 settle —— 裸等会把本函数（进而整个请求处理函数）一起挂住。
 * 上游 fetch 没被 abort 时那个 await 可能永远不落地（旧代码没把断开信号
 * 递给上游,正是本次泄漏的成因）。给一个 250ms 宽限:正常路径（fetch 已
 * abort / 生成器悬在 yield）下 `.return()` 微任务级落地,宽限永远用不到;
 * 病态路径至多拖住收尾 250ms,绝不挂死请求。
 */
const CLOSE_GRACE_MS = 250;
async function closeIterator(
  iterator: AsyncIterator<ChatCompletionChunk>,
): Promise<void> {
  try {
    await Promise.race([
      Promise.resolve(iterator.return?.()),
      new Promise<void>((resolve) => setTimeout(resolve, CLOSE_GRACE_MS)),
    ]);
  } catch {
    /* 收尾失败不掩盖断连语义 */
  }
}

/**
 * 流式结果回调（注入方记账用）。
 *
 * 第 5 参 `streamTiming` 是新增的三段计时（用户 2026-12-09 定案，任务卡 O），
 * 由网关上游 stream 路径经共享对象回写；`firstChunkMs` 仍是现有首块口径
 * （ttft_ms），语义不变。可选参：旧调用方忽略即可。
 */
export type OnStreamResult = (
  outcome: StreamOutcome,
  usage: Record<string, unknown> | undefined,
  firstChunkMs: number | undefined,
  totalMs: number,
  streamTiming?: StreamTiming,
) => void;

/**
 * 流式编码器：一个请求一个实例（可含内部状态：块索引、usage、stop_reason）。
 *
 * - `open()` 在响应头写出后、首块前调用一次；
 * - `encode()` 每个上游 chunk 调用一次，返回要写出的帧（可空）；
 * - `close()` 只在**正常收尾**调用（客户端断开 / 已开流后失败都不调）。
 */
export interface SseStreamCodec {
  open(): Uint8Array[];
  encode(chunk: ChatCompletionChunk): Uint8Array[];
  close(): Uint8Array[];
}

/**
 * Anthropic 风格的事件帧：`event: <name>\ndata: <json>\n\n`。
 *
 * ⚠️ 与 chat 的 `data: …\n\n` 不同：Anthropic 客户端按 `event:` 字段分派，
 * 缺了它整条流会被当成未知事件。
 */
export function sseEventFrame(event: string, data: unknown): Uint8Array {
  return Buffer.from(`event: ${event}\ndata: ${JSON.stringify(data)}\n\n`, "utf-8");
}

/**
 * 通用流式转发：惰性响应头 + SSE 帧直写 + 断开/失败语义。
 *
 * ⚠️ **已发字节后失败不改状态码**（test_stream_interrupt 的真 bug 教训）：
 * 让流断在那里 —— 这是开流之后唯一诚实的信号。客户端断开（AbortSignal /
 * res close）→ 停止消费上游，记 `ok=false`。
 */
export async function forwardSseStream(
  res: ServerResponse,
  upstream: Upstream,
  req: UpstreamRequest,
  signal: AbortSignal,
  codec: SseStreamCodec,
  onStreamResult?: OnStreamResult,
): Promise<void> {
  const t0 = Date.now();
  let firstChunkMs: number | undefined;
  let usage: Record<string, unknown> | undefined;
  let headSent = false;
  // 三段计时（任务卡 O）：共享对象交给上游 stream 路径原地回写，流结束后读出。
  // 不传就没有计时（纯 mock upstream 的既有用例行为不变）。
  const streamTiming: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
  req.streamTiming = streamTiming;
  // ⚠️ **断开信号必须递给上游**（2026-12-19 task-18 真因）：上游 `stream()`
  // 生成器靠 `req.clientSignal` 打断自己的 fetch（`abort.abort()` →
  // `reader.read()` reject → catch 里 `clientGone` 分支 `router.finish` 归还
  // 租约）。`chat.ts` / `message.ts` 两个调用点都手工接了这根线,而**对外网关
  // 端口 `routes.ts` 漏接** —— 于是那条路上客户端断开时 fetch 永远不被 abort:
  // 生成器悬在内层 `reader.read()` 上（sensenova 心跳字节不产 chunk,既不吐
  // 块也不抛错）,`finally` 收尾闸跑不到,租约卡到 600s TTL 才 purge
  // （面板「依旧租约泄漏」）。在这里统一接上,三个调用点全覆盖;已接过
  // 的（同一 signal 对象）重复赋值是幂等 no-op。
  req.clientSignal = signal;
  const iterator = upstream.stream(req)[Symbol.asyncIterator]();

  const writeHead = (): void => {
    headSent = true;
    res.writeHead(200, SSE_RESPONSE_HEADERS);
    for (const frame of codec.open()) res.write(frame);
  };

  try {
    // 手动迭代:首块之前抛错时响应头还没发,可以把错误映射成正确的状态码;
    // 首块之后抛错 = 已开流,只能让流断在那里(lazy head)。
    for (;;) {
      if (signal.aborted) {
        // ⚠️ 客户端断开也必须**关掉上游生成器**(2026-12-16):
        // 不 return 的话，async generator 悬在 `yield`(消费者不再 next)——
        // 它的 finally 不跑 ⇒ 网关 `stream()` 里包着空闲计时器的 finally 也
        // 不跑 ⇒ `router.finish` 不执行 ⇒ 并发租约卡到 600s TTL 才被 purge。
        // 实测用户丢下会话后换新请求，50 分钟空转仍报 503「并发已满」。
        // 有界收尾(closeIterator):生成器悬在内层 await 时裸等 return 会
        // 把本函数一起挂住(2026-12-19 task-18)。
        await closeIterator(iterator);
        onStreamResult?.("client_disconnected", usage, firstChunkMs, Date.now() - t0, streamTiming);
        return;
      }
      const next = await nextOrAbort(iterator, signal);
      if (next.done) break;
      if (!headSent) {
        firstChunkMs = Date.now() - t0;
        writeHead();
      }
      const chunk = next.value as ChatCompletionChunk;
      if (chunk && typeof chunk === "object" && "usage" in chunk && chunk.usage) {
        usage = chunk.usage as unknown as Record<string, unknown>;
      }
      for (const frame of codec.encode(chunk)) res.write(frame);
    }
    if (!headSent) {
      // 空流:仍以 200 + 收尾帧结束(与「上游没吐块但没报错」一致)
      writeHead();
    }
    for (const frame of codec.close()) res.write(frame);
    res.end();
    onStreamResult?.("ok", usage, firstChunkMs, Date.now() - t0, streamTiming);
  } catch (exc) {
    if (signal.aborted) {
      // 同上一处:断开路径也要关上游生成器(理由见循环头部的说明)。
      // 有界收尾(closeIterator),与循环头部同口径(2026-12-19 task-18)。
      await closeIterator(iterator);
      onStreamResult?.("client_disconnected", usage, firstChunkMs, Date.now() - t0, streamTiming);
      return;
    }
    if (headSent) {
      // 已发字节:状态码改不了,让流断在这里(app.py:2073-2093 的语义)。
      onStreamResult?.("failed_after_start", usage, firstChunkMs, Date.now() - t0, streamTiming);
      try {
        res.end();
      } catch {
        // 对端可能已经关了
      }
      return;
    }
    // 有界收尾(closeIterator),与断开路径同口径 —— 收尾异常吞掉,不掩盖原错误。
    await closeIterator(iterator);
    throw exc; // 未发字节:交给外层统一错误出口(换档/错误映射是注入方的事)
  }
}

/**
 * 取下一块,与断开信号**赛跑**（2026-12-19 task-18）。
 *
 * 裸 `await iterator.next()` 的洞：生成器悬在内层 await（上游 `reader.read()`）
 * 上时,循环顶部的 `signal.aborted` 检查永远轮不到 —— 客户端早走了,本函数
 * 还堵在 `next()`。心跳/注释字节（sensenova 原生心跳、trae 排队保活）不产
 * chunk,生成器既不吐块也不抛错 ⇒ 请求处理函数挂死、`finally` 收尾闸跑不到
 * ⇒ 并发租约卡到 600s TTL 才被 purge（「依旧租约泄漏」的真因）。
 *
 * 命中 abort 立即以断连语义收尾,不等 `next()`;生成器本体由
 * {@link closeIterator} 的 `.return()` 收尾 —— 断开信号已接到
 * `req.clientSignal`（见下）,上游 fetch 会真的被 abort,内层 await 随之
 * 落地,生成器很快走完 finally。
 */
async function nextOrAbort(
  iterator: AsyncIterator<ChatCompletionChunk>,
  signal: AbortSignal,
): Promise<IteratorResult<ChatCompletionChunk>> {
  let onAbort: (() => void) | undefined;
  const racing = new Promise<IteratorResult<ChatCompletionChunk>>((resolve, reject) => {
    onAbort = () => reject(new Error("client disconnected"));
    signal.addEventListener("abort", onAbort, { once: true });
    void iterator.next().then(resolve, reject);
  });
  try {
    return await Promise.race([racing, abortRace(signal)]);
  } finally {
    if (onAbort !== undefined) signal.removeEventListener("abort", onAbort);
  }
}

/**
 * OpenAI chat 语义的编码器：逐块 `data: {json}\n\n`，收尾 `[DONE]`。
 */
export function chatSseCodec(): SseStreamCodec {
  return {
    open: () => [],
    encode: (chunk) => [ssePackChunk(chunk)],
    close: () => [ssePackDone()],
  };
}

/**
 * 流式转发（OpenAI chat 语义）—— 行为与拆分前 `server.ts` 的 `forwardStream`
 * **逐字节一致**：同样的 SSE 帧、同样的惰性响应头、同样的结尾 `[DONE]`。
 *
 * 保留这个具名导出是因为宿主路由（`src/routes.ts`）与既有测试都按它调用；
 * 内部实现已收敛到 {@link forwardSseStream}。
 */
export async function forwardStream(
  res: ServerResponse,
  upstream: Upstream,
  req: Parameters<Upstream["stream"]>[0],
  signal: AbortSignal,
  onStreamResult?: OnStreamResult,
): Promise<void> {
  return forwardSseStream(res, upstream, req, signal, chatSseCodec(), onStreamResult);
}
