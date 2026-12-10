/**
 * codearts 三段计时回归（任务卡 Q §B）。
 *
 * 背景：codearts 此前经 `wireProtocolOf` 映射成 openai 走通用分支 —— 上游
 * **累计全文帧**（`{"text":"…"}`，无 choices）被 choices 过滤整帧丢掉，
 * 首个 yield 出来的 chunk 要么不存在、要么不带三段信号 → first_byte 117/117
 * 全 null。现在 codearts 有独立翻译分支（createCodeartsTranslator），
 * 每个 yield 前触发 reportChunkKinds。
 *
 * 覆盖：①累计 text 帧 → reasoning → 增量 content（翻译后三段非 null 且有序）
 * ②OpenAI 增量形态（delta.content）同样有首字节 ③业务错误帧不产生 chunk、
 * 三段保持 null（判定失败只记 null，不抛）。
 * 假 fetch + 内存 ReadableStream，不发真实网络（AGENTS.md 测试纪律）。
 */

import { describe, expect, it, vi } from "vitest";
import { chainItemFrom } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { StreamTiming } from "@as-one/core/src/gateway/types.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

function memoryVault(): CredentialVault {
  const rows = new Map<string, { provider: string; username: string; secret: string | null }>();
  // codearts 凭据行（accessKey/secretKey 进 raw_json；getToken 校验这两个键）。
  rows.set("codearts/user", {
    provider: "codearts",
    username: "user",
    secret: JSON.stringify({ accessKey: "AK", secretKey: "SK" }),
  });
  return new CredentialVault({
    name: "memory",
    writable: true,
    list: async () => [],
    get: async (p, u) => {
      const row = rows.get(`${p}/${u}`);
      return row
        ? {
            provider: row.provider,
            username: row.username,
            secret: row.secret,
            refresh_secret: null,
            expires_at: null,
            raw_json: JSON.stringify({ accessKey: "AK", secretKey: "SK" }),
          }
        : null;
    },
    put: async (r) => { rows.set(`${r.provider}/${r.username}`, r); },
    remove: async () => false,
  });
}

const ENDPOINT = {
  provider: "codearts",
  model: "codearts-glm",
  credential_key: ["codearts", "user"],
  protocol: "codearts",
  base_url: "http://127.0.0.1:9",
  concurrency: 4,
  supports_vision: false,
};

function makeRuntime() {
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => [{ endpoint: ENDPOINT }] as never,
    directChain: () => [],
    quotas: () => ({}),
    settings: () => ({}),
    ttftHistoryOf: () => new Map(),
  });
  const router = new Router(new InMemoryRouterDeps(), { clock: { wallNow: () => 0, monoNow: () => 0 }, rng: seededRandom(1) });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: memoryVault(),
    registry: {} as UpstreamRuntime["registry"],
  };
  return { runtime, router };
}

/** 累计全文帧（codearts glm 系形态）：`{"text":"…","reasoning_content":"…"}`。 */
function cumFrame(text: string, reasoning?: string): string {
  const payload: Record<string, unknown> = { text };
  if (reasoning !== undefined) payload.reasoning_content = reasoning;
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/** OpenAI 增量帧（codearts 部分模型形态）。 */
function deltaFrame(delta: Record<string, unknown>): string {
  const payload = {
    id: "c1", object: "chat.completion.chunk", created: 1, model: "codearts-glm",
    choices: [{ index: 0, delta, finish_reason: null }],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

function sseResponse(frames: string[], delays: number[]): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream<Uint8Array>({
    async start(controller) {
      for (let i = 0; i < frames.length; i += 1) {
        if (i > 0 && delays[i - 1]) await new Promise((r) => setTimeout(r, delays[i - 1]));
        controller.enqueue(encoder.encode(frames[i]));
      }
      controller.close();
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

async function collect(
  frames: string[],
  delays: number[],
): Promise<{ timing: StreamTiming; chunks: unknown[] }> {
  const { runtime, router } = makeRuntime();
  const resolve = buildResolveUpstream(runtime);
  vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames, delays)));
  const timing: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
  const chunks: unknown[] = [];
  const req = {
    messages: [{ role: "user" as const, content: "hi" }],
    model: "logical-model",
    stream: true,
    streamTiming: timing,
  };
  for await (const chunk of resolve("logical-model")!.stream(req)) chunks.push(chunk);
  vi.unstubAllGlobals();
  return { timing, chunks };
}

describe("codearts 三段计时（任务卡 Q §B）", () => {
  it("①累计 text 帧：翻译后首字节/首推理/首正文非 null 且有序", async () => {
    const { timing, chunks } = await collect(
      [cumFrame("", "先想"), cumFrame("你好"), cumFrame("你好世界")],
      [30, 30],
    );
    expect(chunks.length).toBeGreaterThan(0);
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstReasoningMs).not.toBeNull();
    expect(timing.firstContentMs).not.toBeNull();
    expect(timing.firstByteMs! <= timing.firstReasoningMs!).toBe(true);
    expect(timing.firstReasoningMs! <= timing.firstContentMs!).toBe(true);
  });

  it("②OpenAI 增量形态（delta.content）同样记首字节与首正文", async () => {
    const { timing, chunks } = await collect(
      [deltaFrame({ role: "assistant" }), deltaFrame({ content: "Hel" }), deltaFrame({ content: "lo" })],
      [10, 10],
    );
    expect(chunks.length).toBeGreaterThan(0);
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstContentMs).not.toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
  });

  it("③业务错误帧：零 chunk 抛 502，三段保持 null（判定失败不抛）", async () => {
    const { runtime, router } = makeRuntime();
    const resolve = buildResolveUpstream(runtime);
    const errFrame = `data: ${JSON.stringify({ error_code: "4005", error_msg: "bad" })}\n\n`;
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse([errFrame], [])));
    const timing: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
    const req = {
      messages: [{ role: "user" as const, content: "hi" }],
      model: "logical-model",
      stream: true,
      streamTiming: timing,
    };
    let threw = false;
    try {
      for await (const _ of resolve("logical-model")!.stream(req)) { /* drain */ }
    } catch {
      threw = true;
    }
    vi.unstubAllGlobals();
    expect(threw).toBe(true);
    expect(timing.firstByteMs).toBeNull();
    expect(timing.firstContentMs).toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
  });
});
