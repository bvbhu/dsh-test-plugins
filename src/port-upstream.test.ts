import { describe, expect, it, vi } from "vitest";
import type { ChatCompletionChunk, Upstream, UpstreamRequest } from "@as-one/core/src/gateway/types.js";
import {
  createLocalPortUpstream,
  headersOf,
  LocalPortAuthError,
  localPortBodyOf,
  parseChatSse,
  resetLocalPortFallbackWarning,
  withLocalPortFallback,
} from "./port-upstream.js";

const REQ: UpstreamRequest = {
  model: "free",
  messages: [{ role: "user", content: "hi" }],
  stream: true,
  prompt_cache_key: "cache-key",
  extra: { session_id: "sid-1" },
  requestSource: { origin: "bill", purpose: "compaction", agent: "a", conversation: "c" },
};

function sse(chunks: unknown[]): ReadableStream<Uint8Array> {
  const text = chunks.map((c) => `data: ${JSON.stringify(c)}\n\n`).join("") + "data: [DONE]\n\n";
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

describe("localPortBodyOf", () => {
  it("复用 bodyFor 白名单并带 stream_options；不把内部键发给 HTTP 网关", () => {
    const body = localPortBodyOf(REQ);
    expect(body).toMatchObject({ model: "free", stream: true, stream_options: { include_usage: true } });
    expect(body).not.toHaveProperty("prompt_cache_key");
    expect(body).not.toHaveProperty("session_id");
    expect(body).not.toHaveProperty("extra");
  });
});

describe("parseChatSse", () => {
  it("按空行切帧并跳过 [DONE]", async () => {
    const chunks = await collect(parseChatSse(sse([{ id: "1", choices: [] }, { id: "2", choices: [] }])));
    expect(chunks.map((c) => c.id)).toEqual(["1", "2"]);
  });
});

async function collect<T>(it: AsyncIterable<T>): Promise<T[]> {
  const out: T[] = [];
  for await (const v of it) out.push(v);
  return out;
}

describe("createLocalPortUpstream", () => {
  it("POST 本地 /v1/chat/completions：带 Bearer key + x-bili-* 归因头，body 含 stream_options", async () => {
    resetLocalPortFallbackWarning();
    let seenUrl = "";
    let seenInit: RequestInit | undefined;
    const upstream = createLocalPortUpstream({
      port: 4000,
      host: "127.0.0.1",
      getKey: () => "secret-key",
      fetchImpl: async (input, init) => {
        seenUrl = String(input);
        seenInit = init;
        return new Response(sse([{ id: "c1", choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }] }]), {
          status: 200,
          headers: { "content-type": "text/event-stream" },
        });
      },
    });
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(REQ)) chunks.push(c);
    expect(seenUrl).toBe("http://127.0.0.1:4000/v1/chat/completions");
    const headers = seenInit?.headers as Record<string, string>;
    expect(headers.Authorization).toBe("Bearer secret-key");
    expect(headers["x-bili-plugin-purpose"]).toBe("compaction");
    expect(headers["x-bili-plugin-agent"]).toBe("a");
    expect(JSON.parse(String(seenInit?.body))).toMatchObject({ stream_options: { include_usage: true } });
    expect(chunks[0]?.choices[0]?.delta?.content).toBe("ok");
  });

  it("headersOf 带 x-as-one-session-id（本地端口这一跳必须显式传会话号）", () => {
    expect(headersOf(undefined, REQ)["x-as-one-session-id"]).toBe("sid-1");
    // 无会话号时不加头（HTTP 直连入口没有这个头，别凭空造一个）。
    expect(headersOf(undefined, { ...REQ, extra: undefined })["x-as-one-session-id"]).toBeUndefined();
    // 空白会话号同样不加（服务端 deriveSessionId 会自己派生，别传空串）。
    expect(
      headersOf(undefined, { ...REQ, extra: { session_id: "  " } })["x-as-one-session-id"],
    ).toBeUndefined();
  });

  it("响应迟迟不来（超过旧 5s 默认值）⇒ 不 abort、最终拿到 body（2026-12-19 修复）", async () => {
    // 网关是惰性响应头：fetch 要等首块才 resolve。模型首字 30–42s 时旧版
    // 5s 定时器会 abort 一个健康连接 → 网关记「客户端断开」+ 回落直连。
    // 假 fetch 挂 6.2s（> 旧默认 5s）：修复后不得 abort，且 body 照样拿到。
    // 用真实定时器（微任务语义与生产一致），测试超时放到 15s。
    let seenSignal: AbortSignal | undefined;
    const upstream = createLocalPortUpstream({
      port: 4000,
      fetchImpl: (_input, init) => {
        seenSignal = init?.signal as AbortSignal | undefined;
        return new Promise<Response>((resolve) => {
          setTimeout(() => {
            resolve(
              new Response(sse([{ id: "c1", choices: [{ index: 0, delta: { content: "slow" } }] }]), {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              }),
            );
          }, 6200);
        });
      },
    });
    const gen = upstream.stream(REQ);
    const pending = collect(gen);
    // fetch 是同步发起的（generator 体在首次 next() 里同步跑到 await），signal 立刻可见。
    expect(seenSignal).toBeDefined();
    // 旧版 5s 定时器早该 abort 了；修复后没有定时器，signal 仍干净。
    expect(seenSignal?.aborted).toBe(false);
    const chunks = await pending;
    expect(chunks[0]?.choices[0]?.delta?.content).toBe("slow");
    expect(seenSignal?.aborted).toBe(false);
  }, 15000);

  it("连接失败（fetch reject）⇒ 立即 reject，withLocalPortFallback 快速回落直连", async () => {
    resetLocalPortFallbackWarning();
    const directStream = vi.fn(async function* () {
      yield { id: "direct", choices: [] } as unknown as ChatCompletionChunk;
    });
    const direct: Upstream = {
      stream: () => directStream(),
      complete: async () => ({ id: "direct", choices: [] }) as never,
    };
    const local = createLocalPortUpstream({
      port: 1,
      fetchImpl: async () => {
        throw new TypeError("fetch failed");
      },
    });
    const upstream = withLocalPortFallback({ local, direct: () => direct, logger: { warn: vi.fn() } });
    const started = Date.now();
    const chunks = await collect(upstream.stream(REQ));
    expect(Date.now() - started).toBeLessThan(1000);
    expect(chunks.map((c) => c.id)).toEqual(["direct"]);
    expect(directStream).toHaveBeenCalledTimes(1);
  });

  it("显式传 fetchTimeoutMs ⇒ 仍限时（测试注入的口子保留）", async () => {
    vi.useFakeTimers();
    try {
      const upstream = createLocalPortUpstream({
        port: 4000,
        fetchTimeoutMs: 50,
        // 假 fetch 尊重 signal：超时 abort 后必须 reject（真实 fetch 同样如此）。
        fetchImpl: (_input, init) =>
          new Promise<Response>((_resolve, reject) => {
            const signal = init?.signal as AbortSignal | undefined;
            signal?.addEventListener("abort", () => {
              reject(new Error("aborted (fake fetch)"));
            });
          }),
      });
      const gen = upstream.stream(REQ);
      const pending = collect(gen).then(
        () => { throw new Error("不应成功：超时后必须抛错"); },
        (err: unknown) => err,
      );
      for (let i = 0; i < 40; i += 1) await vi.advanceTimersByTimeAsync(25);
      const err = await pending;
      expect(err).toBeInstanceOf(Error);
    } finally {
      vi.useRealTimers();
    }
  });

  it("complete() 把 SSE 聚合回完整 chat.completion", async () => {
    const upstream = createLocalPortUpstream({
      port: 4000,
      fetchImpl: async () =>
        new Response(sse([
          { id: "c1", choices: [{ index: 0, delta: { content: "he" } }] },
          { id: "c1", choices: [{ index: 0, delta: { reasoning_content: "r" } }], usage: { prompt_tokens: 1, completion_tokens: 2 } },
        ]), { status: 200 }),
    });
    const payload = await upstream.complete({ ...REQ, stream: false });
    expect(payload.choices[0]?.message?.content).toBe("he");
    expect(payload.usage).toMatchObject({ prompt_tokens: 1, completion_tokens: 2 });
  });
});

describe("withLocalPortFallback", () => {
  it("第一块之前连接失败 → 回落直连（complete 同样）", async () => {
    resetLocalPortFallbackWarning();
    const warn = vi.fn();
    const directStream = vi.fn(async function* (_r: UpstreamRequest) {
      yield { id: "direct", choices: [] } as unknown as ChatCompletionChunk;
    });
    const direct: Upstream = {
      stream: (r) => directStream(r),
      complete: async () => ({ id: "direct", choices: [] }) as never,
    };
    const local: Upstream = {
      stream: () => (async function* () {
        throw new Error("ECONNREFUSED");
      })(),
      complete: async () => {
        throw new Error("ECONNREFUSED");
      },
    };
    const upstream = withLocalPortFallback({ local, direct: () => direct, logger: { warn } });
    const chunks = await collect(upstream.stream(REQ));
    expect(chunks.map((c) => c.id)).toEqual(["direct"]);
    expect(warn).toHaveBeenCalledTimes(1);
    await expect(upstream.complete(REQ)).resolves.toMatchObject({ id: "direct" });
  });

  it("已经产出 chunk 后流中途失败 → 原样抛错，不重放直连", async () => {
    resetLocalPortFallbackWarning();
    const directStream = vi.fn();
    const direct: Upstream = { stream: directStream, complete: async () => ({}) as never };
    const local: Upstream = {
      stream: () => (async function* () {
        yield { id: "first", choices: [] } as unknown as ChatCompletionChunk;
        throw new Error("mid-stream");
      })(),
      complete: async () => ({}) as never,
    };
    const upstream = withLocalPortFallback({ local, direct: () => direct });
    await expect(collect(upstream.stream(REQ))).rejects.toThrow("mid-stream");
    expect(directStream).not.toHaveBeenCalled();
  });

  it("本地网关 401 → 不回落直连（鉴权失败是配置错，不是端口不可用）", async () => {
    const directStream = vi.fn();
    const direct: Upstream = { stream: directStream, complete: async () => ({}) as never };
    const local: Upstream = {
      stream: () => (async function* () {
        throw new LocalPortAuthError(401, "缺少凭据的网关 key");
      })(),
      complete: async () => { throw new LocalPortAuthError(401, "缺少凭据的网关 key"); },
    };
    const upstream = withLocalPortFallback({ local, direct: () => direct });
    await expect(collect(upstream.stream(REQ))).rejects.toThrow("缺少凭据的网关 key");
    await expect(upstream.complete(REQ)).rejects.toThrow("缺少凭据的网关 key");
    expect(directStream).not.toHaveBeenCalled();
  });
});
