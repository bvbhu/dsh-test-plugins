/**
 * 2026-12-22 用户定案：网关移除 90s 首字节闸门与 300s 无新字节 abort
 * （「本来就是被保留的错误修复」）。本文件锁死新语义：响应头到手后网关
 * 不再另起流式看门狗，上游挂住超过 300s 也不会被网关主动 abort —— 只由
 * 客户端/调用方 signal 决定何时结束；正常流路径不受影响。
 *
 * 连接/等响应头仍受 `real.wait_budget_s` 约束；测试里把它设成 0（不设总
 * 预算）以隔离「流式闸门已移除」这一断言。全部 fake timers + 假 fetch，
 * 不等真实时间、不发真实网络（AGENTS.md 测试纪律）。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

const DEAD_HOST = "http://127.0.0.1:9";
/** 旧 300s 空闲闸门阈值：只用于「推进超过旧阈值后仍不 abort」的回归断言。 */
const OLD_IDLE_MS = 300_000;

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
});

function memoryVault(): CredentialVault {
  return new CredentialVault({
    name: "memory",
    writable: true,
    list: async () => [],
    get: async () => null,
    put: async () => {},
    remove: async () => false,
  });
}

/** 一个端点行（snake_case，与库里 endpoint_chain 行同形）。 */
const ENDPOINT_ROW = {
  endpoint: {
    provider: "fake",
    model: "fake-model",
    credential_key: ["fake", "user"],
    protocol: "openai",
    base_url: DEAD_HOST,
    // 并发 1：租约没归还时再 plan 必然 all_busy。
    concurrency: 1,
    supports_vision: false,
  },
};

function makeRuntime() {
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => [ENDPOINT_ROW] as never,
    directChain: () => [],
    quotas: () => ({}),
    settings: () => ({}),
    ttftHistoryOf: () => new Map(),
  });
  const router = new Router(new InMemoryRouterDeps(), {
    clock: { wallNow: () => 0, monoNow: () => 0 },
    rng: seededRandom(1),
  });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: memoryVault(),
    registry: {} as UpstreamRuntime["registry"],
    // 0 = 不设请求总超时：隔离流式看门狗已移除，断言不被总预算抢跑。
    requestTimeoutMs: () => 0,
  };
  return { runtime, router, scheduler };
}

function frame(text: string): string {
  const payload = {
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "fake-model",
    choices: [{ index: 0, delta: { role: "assistant", content: text }, finish_reason: null }],
  };
  return `data: ${JSON.stringify(payload)}\n\n`;
}

/**
 * 假 fetch：返回 200 + 永不结束的 SSE body，记录上游收到的 abort 信号。
 *
 * 第二/后续 `pull` 返回永不 settle 的 Promise；只有调用方 signal abort
 * （客户端断开）时才 reject，模拟真实 undici 的 reader.read() 行为。
 * 网关自身不再主动 abort，所以「超过 300s 无字节」在这里必须完全安静。
 */
function stubHangingFetchWithSpy(): { aborted: () => boolean } {
  let aborted = false;
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const encoder = new TextEncoder();
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(frame("hi")));
          return;
        }
        return new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            aborted = true;
            const err = new Error("caller aborted");
            err.name = "AbortError";
            reject(err);
          }, { once: true });
        });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }));
  return { aborted: () => aborted };
}

/** 正常吐完 8 块就关闭的假 SSE，用来证明持续流不依赖旧闸门。 */
function stubHealthyFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async () => {
    const encoder = new TextEncoder();
    let count = 0;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (count >= 8) {
          controller.close();
          return;
        }
        count += 1;
        controller.enqueue(encoder.encode(frame(`chunk-${count}`)));
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }));
}

describe("流式看门狗已移除（2026-12-22 定案）", () => {
  it("stream() 首次 byte 立刻标记在途 TTFT（2026-12-23 定案）", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const markSpy = vi.spyOn(router, "markFirstByte");
    stubHealthyFetch();

    const resolve = buildResolveUpstream(runtime);
    let leaseId: string | undefined;
    let firstTtft: number | null | undefined;
    for await (const _c of resolve("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })) {
      // 首个 chunk 到达时，在途租约的 TTFT 已经就绪，不必等请求结束。
      const detail = router.ledger.detail();
      expect(detail.length).toBe(1);
      leaseId = detail[0].leaseId;
      expect(detail[0].ttftMs).not.toBeNull();
      firstTtft = detail[0].ttftMs;
      break;
    }
    expect(markSpy).toHaveBeenCalledTimes(1);
    expect(markSpy).toHaveBeenCalledWith(leaseId, expect.any(Number));
    // 生成器 break 后 finally 已归还租约；「只写第一次」由账本单测锁死。
    expect(router.ledger.detail().length).toBe(0);
    expect(firstTtft).toBeGreaterThanOrEqual(0);
  });

  it("上游挂住超过 300s 不再被网关主动 abort，仍由调用方 signal 控制", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    const { aborted } = stubHangingFetchWithSpy();

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    const controller = new AbortController();
    let settled = false;
    const consume = (async () => {
      try {
        for await (const c of resolve("logical-model")!.stream({
          messages: [{ role: "user", content: "hi" }],
          model: "logical-model",
          stream: true,
          clientSignal: controller.signal,
        })) {
          chunks.push(c);
        }
      } finally {
        settled = true;
      }
    })();

    // 旧 90s / 300s 两个闸门点逐一越过，网关都不许自己 abort 上游。
    await vi.advanceTimersByTimeAsync(90_000);
    expect(aborted()).toBe(false);
    expect(settled).toBe(false);
    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    await vi.advanceTimersByTimeAsync(OLD_IDLE_MS);
    expect(aborted()).toBe(false);
    expect(settled).toBe(false);
    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    // 只有调用方 signal abort 才能结束这一轮；收尾按客户端断开归还租约。
    controller.abort();
    await expect(consume).resolves.toBeUndefined();
    expect(aborted()).toBe(true);
    expect(settled).toBe(true);
    expect(router.snapshot().inflightTotal).toBe(0);
    const clientGone = finishSpy.mock.calls
      .map(([, info]) => info as { kind?: string })
      .filter((info) => info.kind === "client_disconnected");
    expect(clientGone.length).toBe(1);
  });

  it("正常流仍能完整走完：不再依赖任何空闲计时器", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    stubHealthyFetch();

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    for await (const c of resolve("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })) {
      chunks.push(c);
    }
    expect(chunks.length).toBe(8);
    expect(router.snapshot().inflightTotal).toBe(0);
  });
});
