/**
 * 流式读取空闲超时（trae-stream-livelock 缺陷 2 / 任务卡 §二.B）。
 *
 * 故障链：拿到 200 响应头后连接超时被清掉，上游吐一个 chunk 就再也不吐
 * （trae 插件的 `event: done` 后 body 不关 socket）——生成器悬在
 * `await reader.read()`，租约不释放 → 同模型新请求 503「并发已满」。
 *
 * 口径：`STREAM_IDLE_TIMEOUT_MS`（5 分钟）是**空闲**超时，每收到一块重置；
 * 超时后 abort 本轮上游调用，让 `reader.read()` 抛错 → 既有 catch 落
 * `router.finish` 归还租约、按 timeout 记账换档。测试用 fake timers 把 5 分钟
 * 瞬间推进：不等真实时间、不发真实网络（AGENTS.md 测试纪律）。
 *
 * ⚠️ 测试里把 `requestTimeoutMs` 设成 0（不设总预算）：这样**只有空闲超时**
 * 这一个闸门在起作用，断言不会被「请求总超时」抢跑（生产语义不受影响，
 * 那是设置项控制的另一条路）。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";
import { toRouterChain } from "./gateway-upstream-body.js";

const DEAD_HOST = "http://127.0.0.1:9";
/** 与生产常量 `STREAM_IDLE_TIMEOUT_MS` 同值（5 分钟）。 */
const IDLE_MS = 300_000;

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
    // 0 = 不设请求总超时：让「空闲超时」成为唯一闸门，断言不被总预算抢跑。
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
 * 假 fetch：返回 200 + 一个「只吐一块就永远挂着」的 body。
 *
 * 关键在 `pull`：第二 `pull` 返回一个**永不 settle 的 Promise**，只有网关的
 * 空闲超时 abort 了这一轮的 `abort.signal`，它才会 reject —— 于是
 * `reader.read()` 真的抛错，生成器才可能从 `await reader.read()` 里醒过来。
 * （真实 undici 在 abort 后也是这样：body 读取报 AbortError。）
 */
function stubHangingFetch(): void {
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
            reject(new Error("aborted by stream idle timeout"));
          }, { once: true });
        });
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }));
}

describe("stream 空闲超时:上游吐一块后挂住不再吐", () => {
  it("空闲超时后请求自己结束,并且 router.finish 归还并发租约", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHangingFetch();

    // 网关选路用的就是这条链；探测「槽位是否还占着」必须用**同一条链**，
    // 否则端点 id 对不上、账本桶也就对不上。
    const probeChain = () => toRouterChain(scheduler.chain("logical-model"));

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    const consume = (async () => {
      for await (const c of resolve("logical-model")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical-model",
        stream: true,
      })) {
        chunks.push(c);
      }
    })();

    // ① 上游吐出第一块；此时租约还占着（并发槽被这次请求占住）。
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(1);
    expect(router.plan({ chain: probeChain(), sessionId: "probe-while-busy" }).reason).toBe("all_busy");

    // ② 推进到空闲超时点：连续 5 分钟没有新 chunk → abort → read 抛错 →
    //    既有 catch → router.finish 归还租约。
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await consume;

    // ③ 请求自己结束了（不是永远挂着），并发槽也归还了。
    expect(router.snapshot().inflightTotal).toBe(0);
    expect(finishSpy).toHaveBeenCalled();
    // 收尾走的是既有 router.finish(带租约句柄)，没有另造记账逻辑。
    expect(
      finishSpy.mock.calls.some(
        ([item, opts]) =>
          item !== null &&
          item !== undefined &&
          opts !== undefined &&
          typeof opts === "object" &&
          "leaseId" in opts,
      ),
    ).toBe(true);
    // 槽位归还后再 plan 不再报 all_busy。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });

  it("上游持续吐数据时不会被空闲超时打断（语义是空闲,不是总时长)", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    // 每 100s 吐一块：连续空闲从未超过 5 分钟 —— 流必须活着。
    vi.stubGlobal("fetch", vi.fn(async () => {
      const encoder = new TextEncoder();
      let count = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (count >= 8) {
            controller.close();
            return;
          }
          count += 1;
          controller.enqueue(encoder.encode(frame(`chunk-${count}`)));
          // 真定时器不参与:这里用「立即让出」代替延迟,推进时钟由外部控制。
          await Promise.resolve();
        },
      });
      return new Response(stream, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      });
    }));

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

  it("非流式聚合读同一 SSE 流:挂住时同样自己结束并归还租约", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    stubHangingFetch();

    const resolve = buildResolveUpstream(runtime);
    // 上游恒 SSE ⇒ complete() 走 SSE 聚合分支(与 stream() 读的是同一条流)。
    // ⚠️ 立刻挂上处理器:否则超时抛出的 rejection 在断言挂上之前会被
    // 记成「未处理的 promise 拒绝」(vitest 报 unhandled error,整轮红)。
    const settled = resolve("logical-model")!.complete({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    }).then(
      (value) => ({ ok: true as const, value }),
      (err: unknown) => ({ ok: false as const, err }),
    );
    // 挂住期间租约占着。
    await vi.advanceTimersByTimeAsync(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    await vi.advanceTimersByTimeAsync(IDLE_MS);
    const outcome = await settled;
    expect(outcome.ok).toBe(false);
    // 租约归还了（否则下一次同模型请求会一直 503 并发已满）。
    expect(router.snapshot().inflightTotal).toBe(0);
  });
});
