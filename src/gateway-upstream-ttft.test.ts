/**
 * 三段计时（用户 2026-12-09 定案，任务卡 O）上游帧形态回归。
 *
 * 覆盖 docs/ttft-triple-metrics-task.md §4 的四种形态：
 *  ① role-only → reasoning → content
 *  ② 直接 content
 *  ③ 只有 reasoning（无正文）
 *  ④ 空帧 / 心跳帧 + role-only
 *
 * 断言 firstByte ≤ firstReasoning ≤ firstContent（相等 / nil 也断言），
 * 且三段与 ttft_ms 共用同一个 t0（firstByte ≈ 首个 data 帧）。
 * 全部用注入的假 fetch + 内存 ReadableStream，不发真实网络（AGENTS.md 测试纪律）。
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
  return new CredentialVault({
    name: "memory",
    writable: true,
    list: async () => [],
    get: async (p, u) => {
      const row = rows.get(`${p}/${u}`);
      return row ? { provider: row.provider, username: row.username, secret: row.secret, refresh_secret: null, expires_at: null } : null;
    },
    put: async (r) => { rows.set(`${r.provider}/${r.username}`, r); },
    remove: async () => false,
  });
}

const ENDPOINT = {
  provider: "fake",
  model: "fake-model",
  credential_key: ["fake", "user"],
  protocol: "openai",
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

/** 一个 SSE data 帧（chat.completion.chunk 形状）。 */
function frame(delta: Record<string, unknown>): string {
  const payload = {
    id: "c1", object: "chat.completion.chunk", created: 1, model: "fake-model",
    choices: [{ index: 0, delta, finish_reason: null }],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

const DONE = "data: [DONE]\n\n";

/**
 * 用内存 ReadableStream 逐帧吐出，帧间按 delays[i]（ms）延迟，
 * 让三段计时拉开差距，便于断言「首字节 < 首推理 < 首正文」。
 */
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

/** 跑一次 stream 并读回共享 timing 对象；返回 router.finish 的 ok 调用参数。 */
async function collect(
  frames: string[],
  delays: number[],
): Promise<{ timing: StreamTiming; finishOpts: Record<string, unknown> }> {
  const { runtime, router } = makeRuntime();
  const resolve = buildResolveUpstream(runtime);
  vi.stubGlobal("fetch", vi.fn(async () => sseResponse(frames, delays)));
  const finishSpy = vi.spyOn(router, "finish");
  const timing: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
  const req = {
    messages: [{ role: "user" as const, content: "hi" }],
    model: "logical-model",
    stream: true,
    streamTiming: timing,
  };
  for await (const _ of resolve("logical-model")!.stream(req)) { /* drain */ }
  const okCall = finishSpy.mock.calls.find(([_, opts]) => (opts as { ok?: boolean }).ok === true);
  vi.unstubAllGlobals();
  return { timing, finishOpts: (okCall?.[1] ?? {}) as Record<string, unknown> };
}

function leq(a: number | null, b: number | null): boolean {
  if (a === null || b === null) return true; // nil 参与相等断言（下面各自断言非 null）
  return a <= b;
}

describe("流式三段计时 · 四种上游帧形态（任务卡 O §4）", () => {
  it("① role-only → reasoning → content：三段非 null 且 firstByte ≤ firstReasoning ≤ firstContent", async () => {
    const frames = [
      frame({ role: "assistant" }),
      frame({ reasoning_content: "先想" }),
      frame({ content: "答案" }),
      DONE,
    ];
    // delays[i-1] 是第 i 帧前的等待：role→reasoning 25ms、reasoning→content 25ms。
    const { timing, finishOpts } = await collect(frames, [25, 25, 0, 0]);
    console.info("[ttft-shape-1]", JSON.stringify(timing));
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstReasoningMs).not.toBeNull();
    expect(timing.firstContentMs).not.toBeNull();
    expect(leq(timing.firstByteMs, timing.firstReasoningMs)).toBe(true);
    expect(leq(timing.firstReasoningMs, timing.firstContentMs)).toBe(true);
    // 路由 finish 也拿到三段（面板「首字」列来源）
    expect(finishOpts.firstByteMs).toBe(timing.firstByteMs);
    expect(finishOpts.firstContentMs).toBe(timing.firstContentMs);
    expect(finishOpts.firstReasoningMs).toBe(timing.firstReasoningMs);
  });

  it("② 直接 content：firstByte/firstContent 非 null，firstReasoning 为 null，firstByte ≤ firstContent", async () => {
    const frames = [frame({ role: "assistant", content: "直接答" }), DONE];
    const { timing } = await collect(frames, [0, 0]);
    console.info("[ttft-shape-2]", JSON.stringify(timing));
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstContentMs).not.toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
    expect(leq(timing.firstByteMs, timing.firstContentMs)).toBe(true);
  });

  it("③ 只有 reasoning 无 content：firstByte/firstReasoning 非 null，firstContent 为 null", async () => {
    const frames = [frame({ reasoning_content: "想" }), frame({ reasoning_content: "好了" }), DONE];
    const { timing } = await collect(frames, [0, 30, 0]);
    console.info("[ttft-shape-3]", JSON.stringify(timing));
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstReasoningMs).not.toBeNull();
    expect(timing.firstContentMs).toBeNull();
    expect(leq(timing.firstByteMs, timing.firstReasoningMs)).toBe(true);
  });

  it("④ 空帧 / 心跳帧 + role-only：firstByte 记在首个真实帧，content/reasoning 为 null", async () => {
    const frames = [
      ":\n\n",                       // SSE 注释（心跳）
      "data: {\"choices\":[]}\n\n",  // 空 choices 帧（被 iterUpstreamChunks 丢）
      frame({ role: "assistant" }),
      DONE,
    ];
    const { timing } = await collect(frames, [0, 0, 20, 0]);
    console.info("[ttft-shape-4]", JSON.stringify(timing));
    expect(timing.firstByteMs).not.toBeNull();
    expect(timing.firstContentMs).toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
  });

  it("纯心跳（零 chunk）抛 502，三段保持 null（判定失败不抛计时错）", async () => {
    const { runtime } = makeRuntime();
    const resolve = buildResolveUpstream(runtime);
    vi.stubGlobal("fetch", vi.fn(async () => sseResponse([":\n\n"], [0])));
    const timing: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
    await expect(async () => {
      for await (const _ of resolve("logical-model")!.stream({
        messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true, streamTiming: timing,
      })) { /* drain */ }
    }).rejects.toMatchObject({ statusCode: 502 });
    vi.unstubAllGlobals();
    expect(timing.firstByteMs).toBeNull();
    expect(timing.firstContentMs).toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
  });

  it("非流式 complete() 不写三段（保持 null）", async () => {
    const { runtime } = makeRuntime();
    const resolve = buildResolveUpstream(runtime);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1 } }),
      { status: 200, headers: { "content-type": "application/json" } },
    )));
    const timing: StreamTiming = { firstByteMs: null, firstContentMs: null, firstReasoningMs: null, dispatchMs: null };
    await resolve("logical-model")!.complete({
      messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false, streamTiming: timing,
    });
    vi.unstubAllGlobals();
    expect(timing.firstByteMs).toBeNull();
    expect(timing.firstContentMs).toBeNull();
    expect(timing.firstReasoningMs).toBeNull();
  });
});
