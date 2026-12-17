import { describe, expect, it, vi } from "vitest";
import type { ChatCompletionChunk, Upstream, UpstreamRequest } from "@as-one/core/src/gateway/types.js";
import {
  createLocalPortUpstream,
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
