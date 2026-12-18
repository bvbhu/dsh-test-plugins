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
/** 与生产常量 `STREAM_FIRST_BYTE_TIMEOUT_MS` 同值（90 秒）。 */
const FIRST_BYTE_MS = 90_000;
/** 测试里用的别名（与描述一致）。 */
const FIRST_BYTE_TIMEOUT_MS = FIRST_BYTE_MS;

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

/**
 * 假 fetch：返回 200 + 一个「**一个字节都不吐**、永远挂着」的 body。
 *
 * 关键在 `pull`：第一次 pull 就返回一个**永不 settle 的 Promise**，只有网关的
 * 首字节超时 abort 了这一轮的 `abort.signal`，它才会 reject —— 于是
 * `reader.read()` 真的抛错，生成器才可能从 `await reader.read()` 里醒过来。
 * （真实 undici 在 abort 后也是这样：body 读取报 AbortError。）
 */
function stubZeroByteHangingFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const stream = new ReadableStream<Uint8Array>({
      pull() {
        return new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted by stream first-byte timeout"));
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

/**
 * 假 fetch：返回 200 + 一个「**只吐 SSE 注释帧**、之后永远挂着」的 body。
 *
 * 关键在 `pull`：第一帧是 `: trae queue position=1\n\n`（task-11 的 trae 排队
 * 保活同款 —— 字节探针见到它就置 `sawFirstByte`、解除 90s 闸门，但
 * `sseDataPayload` 对注释行返回 null，**一个 chunk 都不产**）；第二 pull
 * 返回永不 settle 的 Promise，只有 300s 流中途空闲超时 abort 后才 reject。
 */
function stubCommentFrameOnlyFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const encoder = new TextEncoder();
    let sent = false;
    const stream = new ReadableStream<Uint8Array>({
      pull(controller) {
        if (!sent) {
          sent = true;
          controller.enqueue(encoder.encode(": trae queue position=1\n\n"));
          return;
        }
        return new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            // undici 在 abort 后 reader.read() 抛的就是这个名字 ——
            // toGatewayError 据此落成 kind=timeout(TRANSIENT,不落冷却)。
            const err = new Error("aborted by stream idle timeout");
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

describe("首字节超时:零字节挂死用更短的闸门(2026-12-18)", () => {
  it("首字节前零字节:90s abort,租约马上归还(不等 5 分钟),错误按 timeout 记、可换档", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubZeroByteHangingFetch();
    const probeChain = () => toRouterChain(scheduler.chain("logical-model"));

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    // 单端点链:所有端点都失败 → 错误如实抛给客户端(预期结局,不是挂死)。
    const consume = (async () => {
      for await (const c of resolve("logical-model")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical-model",
        stream: true,
      })) {
        chunks.push(c);
      }
    })().then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );

    // ① 挂住期间:一个 chunk 都没出,槽位被占着(并发 1 → all_busy)。
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.length).toBe(0);
    expect(router.snapshot().inflightTotal).toBe(1);

    // ② 首字节超时点(90s)是更短的闸门:一次性推进 90s,请求自己结束,
    //    不再等满旧的 5 分钟(STREAM_IDLE_TIMEOUT_MS)。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS);
    const outcome = await consume;
    // 单端点链全失败:错误如实抛给客户端(带「首字节超时」文案),不是挂死。
    expect(outcome.ok).toBe(false);
    expect(String((outcome as { err?: unknown }).err)).toContain("首字节超时");

    expect(chunks.length).toBe(0);
    expect(router.snapshot().inflightTotal).toBe(0);
    // 收尾走既有 router.finish,按失败记账(kind=timeout,TRANSIENT → 不冷却但可换档)。
    // 2026-12-18:首字节超时额外落**短冷却**(慢端点降级),error 文案带「首字节超时」。
    const failedInfos = finishSpy.mock.calls
      .map(([, info]) => info as { ok?: boolean; kind?: string; leaseId?: string; error?: string; cooldown?: string })
      .filter((info) => info.ok === false);
    expect(failedInfos.length).toBeGreaterThanOrEqual(1);
    expect(failedInfos[0]!.kind).toBe("timeout");
    expect(typeof failedInfos[0]!.leaseId).toBe("string");
    expect(failedInfos[0]!.error).toContain("首字节超时");
    expect(failedInfos[0]!.cooldown).toBe("short");
    // 槽位已归还:同链再 plan 不再 all_busy(释放不是等 5 分钟自然到期)。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });

  it("首字节一旦到达就切回 300s 空闲超时:首字节 89s 到达 → 流必须活着", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    // 首字节在 89s 后才到(刚好在 90s 闸门内);之后每 100s 吐一块,
    // 连续空闲从未超过 300s —— 流必须活着、不被首字节超时误杀。
    let started = false;
    vi.stubGlobal("fetch", vi.fn(async () => {
      const encoder = new TextEncoder();
      let count = 0;
      const stream = new ReadableStream<Uint8Array>({
        async pull(controller) {
          if (count >= 5) {
            controller.close();
            return;
          }
          if (!started) {
            started = true;
            // 首字节在 89s 后到达:用假定时器等 89s。
            await new Promise((resolve) => setTimeout(resolve, FIRST_BYTE_MS - 1000));
          }
          count += 1;
          controller.enqueue(encoder.encode(frame(`chunk-${count}`)));
          // 首字节之后的块之间让出微任务,避免一次拉满。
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
    const consume = (async () => {
      for await (const c of resolve("logical-model")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical-model",
        stream: true,
      })) {
        chunks.push(c);
      }
    })();

    // 推进到 89s:第一块刚好发出(首字节闸门还剩 1s,但字节已到 → 切走)。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_MS - 1000);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    // 首字节之后块连续到达:空闲计时器持续重置 —— 推进远超 90s(首字节闸门
    // 早已失效),流必须还活着、不报错。
    await vi.advanceTimersByTimeAsync(120_000);
    expect(chunks.length).toBeGreaterThanOrEqual(1);
    await consume;
    expect(chunks.length).toBe(5);
    expect(router.snapshot().inflightTotal).toBe(0);
  });

  it("已有内容块后再空闲:走 300s 闸门,已发字节不换端点、如实报错", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHangingFetch();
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

    // ① 第一块发出(已有内容)。
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.length).toBe(1);

    // ② 只推进 90s:首字节闸门已经切走了,不能在这里 abort(否则误杀正常长流)。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS);
    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    // ③ 推进满 5 分钟:中途空闲超时 → 已发字节 → 不换端点、不再重打上游。
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    await consume;

    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(0);
    // 已发过首块:finish 记的是 ok:true 的「这次调用算成功」,不是端点失败换档。
    const okInfos = finishSpy.mock.calls
      .map(([, info]) => info as { ok?: boolean; kind?: string })
      .filter((info) => info.ok === true);
    expect(okInfos.length).toBeGreaterThanOrEqual(1);
    // 槽位归还后 plan 仍可用(没有把端点留在占用状态)。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });
});

describe("首字节超时 → 按端点失败处理并切下一个端点(不是直接 500)", () => {
  it("端点 A 零字节挂死 → 90s abort → 换到端点 B 成功(而不是 500 给客户端)", async () => {
    vi.useFakeTimers();
    // 两个端点(不同 provider,满足 hasAlternativeChannel 的跨渠道换档口径)。
    const rows = [
      { endpoint: { ...ENDPOINT_ROW.endpoint } },
      { endpoint: { ...ENDPOINT_ROW.endpoint, provider: "backup", model: "backup-model", credential_key: ["backup", "user"] } },
    ];
    const scheduler = new Scheduler({
      getSetting: () => null,
      setSetting: () => {},
      logicalModelRow: () => null,
      membersOf: () => [],
      endpointChain: () => rows as never,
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
      requestTimeoutMs: () => 0,
    };
    const finishSpy = vi.spyOn(router, "finish");

    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
      calls += 1;
      const encoder = new TextEncoder();
      if (calls === 1) {
        // 端点 A:零字节挂死,等它被首字节超时 abort。
        const stream = new ReadableStream<Uint8Array>({
          pull() {
            return new Promise<void>((_resolve, reject) => {
              init?.signal?.addEventListener("abort", () => {
                reject(new Error("aborted by first-byte timeout"));
              }, { once: true });
            });
          },
        });
        return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      // 端点 B:正常吐一块就收尾(带 [DONE] 结束帧,与 SSE_ONE 同款)。
      const stream = new ReadableStream<Uint8Array>({
        start(controller) {
          controller.enqueue(encoder.encode(frame("ok")));
          controller.enqueue(encoder.encode("data: [DONE]\n\n"));
          controller.close();
        },
      });
      return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
    }));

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

    // ① 推进 90s:端点 A 首字节超时 → 换档 → 端点 B 立刻成功。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS);
    await consume;

    // ② 客户端最终拿到的是端点 B 的内容,不是 500。
    expect(chunks.length).toBe(1);
    expect(calls).toBe(2);
    expect(router.snapshot().inflightTotal).toBe(0);
    // ③ 慢端点降级:端点 A 的失败按「首字节超时」记账并落**短冷却**,
    //    auto 后续不会再先撞它(否则每次都是先等 90s 再换)。
    const cooled = finishSpy.mock.calls
      .map(([, info]) => info as { cooldown?: string; kind?: string; error?: string })
      .find((info) => info.cooldown === "short");
    expect(cooled).toBeDefined();
    expect(cooled!.kind).toBe("timeout");
    expect(cooled!.error).toContain("首字节超时");
  });
});

describe("首字节超时口径:判据是「从未收到任何字节」而不是「没吐出 chunk」(2026-12-19 task-15)", () => {
  it("只吐注释帧(有字节、无 data 行):90s 闸门被字节解除,不算首字节超时、不落短冷却", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubCommentFrameOnlyFetch();
    const probeChain = () => toRouterChain(scheduler.chain("logical-model"));

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    // 单端点链:流中途空闲后错误如实抛给客户端(预期结局,不是挂死)。
    const consume = (async () => {
      for await (const c of resolve("logical-model")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical-model",
        stream: true,
      })) {
        chunks.push(c);
      }
    })().then(
      () => ({ ok: true as const }),
      (err: unknown) => ({ ok: false as const, err }),
    );

    // ① 注释帧到达:字节探针置 sawFirstByte → 90s 闸门解除、切 300s;
    //    但 sseDataPayload 丢弃注释行 → 一个 chunk 都不产。
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.length).toBe(0);
    expect(router.snapshot().inflightTotal).toBe(1);

    // ② 只推进 90s:首字节闸门早已被字节解除,**不能**在这里 abort
    //    (旧判据 `!firstChunkEmitted` 会在这里误杀并谎称「无任何字节」)。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS);
    expect(router.snapshot().inflightTotal).toBe(1);

    // ③ 推进满 300s:流中途空闲 abort —— 收尾按普通 timeout 记账,
    //    **不落短冷却**、错误文案**不带**「首字节超时」。
    await vi.advanceTimersByTimeAsync(IDLE_MS);
    const outcome = await consume;

    expect(outcome.ok).toBe(false);
    expect(String((outcome as { err?: unknown }).err)).not.toContain("首字节超时");
    expect(chunks.length).toBe(0);
    expect(router.snapshot().inflightTotal).toBe(0);
    const infos = finishSpy.mock.calls.map(([, info]) => info as { cooldown?: string });
    expect(infos.some((info) => info.cooldown === "short")).toBe(false);
    // 槽位归还后再 plan 仍可用。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });

  it("收到字节后流中途 300s 空闲:走 300s 闸门,不算首字节超时、不落短冷却", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHangingFetch();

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

    // ① 第一块(真实 chunk)到达 → 首字节闸门切走,300s 起算。
    await vi.advanceTimersByTimeAsync(1);
    expect(chunks.length).toBe(1);

    // ② 推进远超 90s:首字节闸门早已失效,不能中途砍。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS + 60_000);
    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    // ③ 推进满 300s(自首字节起):流中途空闲 → 已发字节,按「调用成功、断流」
    //    收尾,不是端点失败 —— 全程不得出现「首字节超时」与短冷却。
    await vi.advanceTimersByTimeAsync(IDLE_MS - FIRST_BYTE_TIMEOUT_MS - 60_000);
    await consume;

    expect(chunks.length).toBe(1);
    expect(router.snapshot().inflightTotal).toBe(0);
    const infos = finishSpy.mock.calls.map(([, info]) => info as { cooldown?: string; error?: string });
    expect(infos.some((info) => info.cooldown === "short")).toBe(false);
    expect(infos.some((info) => typeof info.error === "string" && info.error.includes("首字节超时"))).toBe(
      false,
    );
  });
});
