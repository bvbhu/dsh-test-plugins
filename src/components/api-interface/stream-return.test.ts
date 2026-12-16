/**
 * 回归：客户端断开时上游流生成器必须被关掉（2026-12-16，§6 租约泄漏）。
 *
 * ## 故障链
 * `forwardSseStream` 的断开路径（`signal.aborted` → 直接 `return`）**不调
 * `iterator.return?.()`** —— 消费者不再 `next()`，上游 async generator 悬在
 * `yield` ⇒ 它的 `finally` 不跑 ⇒ `gateway-upstream.ts` 的 `stream()` 生成器
 * 里那个 `try/finally` 不跑 ⇒ `router.finish` 不执行 ⇒ 并发租约卡到 600s TTL
 * 才被 purge。实测「空转 50 分钟仍 503 并发已满」。
 *
 * 修法：断开路径 `await iterator.return?.()`（异常吞掉，不能冒到客户端）。
 */

import { describe, expect, it } from "vitest";
import { forwardSseStream, type SseStreamCodec } from "./stream.js";
import type { ChatCompletionChunk, Upstream } from "@as-one/core/src/gateway/types.js";

function chunk(text: string): ChatCompletionChunk {
  return {
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta: { content: text }, finish_reason: null }],
  };
}

const CODEC: SseStreamCodec = {
  open: () => [],
  encode: () => [],
  close: () => [],
};

/** 最小的 ServerResponse 替身：只用到 res.write / res.end / writeHead。 */
function fakeRes(): { write: (c: unknown) => boolean; end: () => void; writeHead: () => void } {
  return { write: () => true, end: () => {}, writeHead: () => {} };
}

describe("forwardSseStream 断开时关闭上游生成器（§6）", () => {
  it("客户端断开(signal.aborted) ⇒ iterator.return() 被调用（生成器 finally 能跑）", async () => {
    let returned = false;
    const upstream: Upstream = {
      async *stream() {
        try {
          yield chunk("a");
          yield chunk("b");
          yield chunk("c");
        } finally {
          returned = true;
        }
      },
      async complete() {
        throw new Error("unused");
      },
      hasModel: () => undefined,
    };
    const ac = new AbortController();
    // 第 1 块 yield 后立刻 abort，让下一轮循环入口看到 signal.aborted。
    const res = fakeRes();
    const originalWrite = res.write;
    let wrote = 0;
    res.write = (c: unknown) => {
      wrote += 1;
      if (wrote >= 1) ac.abort();
      return originalWrite(c);
    };
    await forwardSseStream(
      res as never,
      upstream,
      { model: "m", messages: [], stream: true },
      ac.signal,
      CODEC,
    );
    // 没有 iterator.return 时这个生成器会一直悬在 yield，finally 永远不跑。
    expect(returned).toBe(true);
  });

  it("iterator.return() 抛错也不冒到客户端（吞掉,断连语义不变）", async () => {
    const upstream: Upstream = {
      async *stream() {
        try {
          yield chunk("a");
        } finally {
          throw new Error("cleanup boom");
        }
      },
      async complete() {
        throw new Error("unused");
      },
      hasModel: () => undefined,
    };
    const ac = new AbortController();
    ac.abort();
    const res = fakeRes();
    await expect(
      forwardSseStream(
        res as never,
        upstream,
        { model: "m", messages: [], stream: true },
        ac.signal,
        CODEC,
      ),
    ).resolves.toBeUndefined();
  });
});
