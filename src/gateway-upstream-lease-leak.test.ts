/**
 * 回归:「并发租约泄漏 —— lease expired (no outcome reported)」(2026-12-18)。
 *
 * ## 真实事故
 * 面板 getRuntime() 的 recent 里出现 13–18 条
 * `error="lease expired (no outcome reported)"`(status 0、latency 0)——
 * 租约被 600s TTL 的 purge() 扫掉、**从未上报过 outcome**。并发槽位被白占
 * 10 分钟,新请求一路 503「并发已满」。
 *
 * ## 根因(已复核成立)
 * `src/components/api-interface/stream.ts` 的 forwardSseStream 在客户端断开时
 * 调 `await iterator.return?.()`(2026-12-16 为修「生成器悬挂导致 finally
 * 不跑」引入)。但对 async generator 来说 `.return()` 是 **return
 * completion**:它会走完所有 `finally`,但**不会进入 catch** ——
 * gateway-upstream 的 stream() 里那五个 `router.finish`(成功出口 + catch
 * 各分支)一条都不执行,租约没人归还,卡到 600s 被 purge。2026-12-16 的
 * 修复只解决了「悬挂」,没意识到 `.return()` 同样绕过 catch。
 *
 * ## 修法(幂等收尾闸)
 * stream() 每次 attempt 声明 `leaseSettled`;所有 finish 出口(成功 :1452 /
 * preempted :1498 / clientGone :1563 / reasoning 丢参 :1652 / 通用失败 :1669,
 * 修复后行号 +7)调用后置 true;`finally` 里若仍为 false,按「客户端断开」
 * 口径补一次收尾(`client_disconnected` 在 TRANSIENT_KINDS 里,只记账、
 * 不冷却 —— 不能让「用户按了停止」把端点打进冷却)。
 *
 * ## 用例
 * - A(核心):生成器在 `yield` 处被消费者 `.return()` → 租约当场归还、
 *   finish 恰一次且 kind=client_disconnected;
 * - B(幂等):正常成功路径不因补收尾多记一次(finish 恰一次、ok:true);
 * - C(幂等):首字节超时换档路径不因补收尾重复 finish(无多余的
 *   client_disconnected 记账)。
 *
 * 假 fetch + 内存 router,不发真实网络(AGENTS.md 测试纪律)。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { registerConnector } from "@as-one/core/src/connectors/index.js";
import type { AuthConnector, RequestDecoration, TokenState } from "@as-one/core/src/connectors/types.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";
import { toRouterChain } from "./gateway-upstream-body.js";
import { preparePeer } from "./gateway-upstream-peers.js";
import { forwardSseStream, chatSseCodec } from "./components/api-interface/stream.js";

const DEAD_HOST = "http://127.0.0.1:9";
/** 与生产常量 `STREAM_FIRST_BYTE_TIMEOUT_MS` 同值(90 秒)。 */
const FIRST_BYTE_TIMEOUT_MS = 90_000;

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

function deferred<T>() {
  let resolve!: (value: T) => void;
  const promise = new Promise<T>((done) => { resolve = done; });
  return { promise, resolve };
}

function slowTokenConnector(vendorId: string, token: Promise<{ accessToken: string; expiresAt: number }>): AuthConnector {
  return {
    vendorId,
    getToken: () => token,
    decorateRequest: (_base: RequestDecoration, state: TokenState) => ({ headers: { Authorization: `Bearer ${state.accessToken}` } }),
    classifyError: () => ({ kind: "upstream", message: "unused", httpStatus: 500 }),
  } as unknown as AuthConnector;
}

function peerItem(provider: string) {
  return {
    endpoint: {
      provider,
      model: "fake-model",
      credentialKey: [provider, "user"],
      protocol: provider,
      baseUrl: DEAD_HOST,
    },
  } as never;
}

/** 一个端点行(snake_case,与库里 endpoint_chain 行同形)。 */
const ENDPOINT_ROW = {
  endpoint: {
    provider: "fake",
    model: "fake-model",
    credential_key: ["fake", "user"],
    protocol: "openai",
    base_url: DEAD_HOST,
    // 并发 1:租约没归还时再 plan 必然 all_busy。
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
    // 0 = 不设请求总超时:断言不被总预算抢跑。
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
 * 假 fetch:返回 200 + 一个「吐一块后永远挂着」的 body(与 stream-idle 测试
 * 同款)。挂在 `pull` 的永不 settle 的 Promise 上 —— 只有被 abort 才 reject;
 * 本组用例 A **不** abort,生成器是被消费者 `.return()` 终止的。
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
            reject(new Error("aborted"));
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

/** 假 fetch:返回 200 + 一块内容 + [DONE] 正常收尾(成功路径)。 */
function stubCompleteFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async () => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(frame("hi")));
        controller.enqueue(encoder.encode("data: [DONE]\n\n"));
        controller.close();
      },
    });
    return new Response(stream, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }));
}

/**
 * 假 fetch:200 + **心跳注释帧**(`: hb\n\n`)后挂住 —— sensenova 原生行为:
 * 字节持续到达、chunk 一个不产(`sseDataPayload` 丢注释行)。只有 fetch 被
 * abort 才 reject。2026-12-19 task-18 真因形态:断开信号没递给上游(routes.ts
 * 漏接 clientSignal)时,生成器悬在内层 read 上,next() 永不 settle。
 */
function stubHeartbeatFetch(): void {
  vi.stubGlobal("fetch", vi.fn(async (_url: unknown, init?: RequestInit) => {
    const encoder = new TextEncoder();
    const stream = new ReadableStream<Uint8Array>({
      start(controller) {
        controller.enqueue(encoder.encode(": hb\n\n"));
        controller.enqueue(encoder.encode(": hb\n\n"));
      },
      pull() {
        return new Promise<void>((_resolve, reject) => {
          init?.signal?.addEventListener("abort", () => {
            reject(new Error("aborted by client disconnect"));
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

describe("客户端断开(.return() 绕过 catch)的租约泄漏", () => {
  it("preparePeer:慢 getToken 等待中 abort 会先于 token 完成而 reject", async () => {
    const vendor = "lease-abort-peer-test";
    const token = deferred<{ accessToken: string; expiresAt: number }>();
    registerConnector(slowTokenConnector(vendor, token.promise));
    const controller = new AbortController();
    const vault = {
      secret: async () => "sk-test",
      get: async () => ({ raw: {} }),
    };
    const pending = preparePeer(peerItem(vendor), vault as never, controller.signal);
    controller.abort();
    await expect(pending).rejects.toMatchObject({ name: "AbortError" });
    // abort 只放弃等待,底层 token 请求仍可能结束;其后完成不得形成未处理拒绝。
        token.resolve({ accessToken: "late-token", expiresAt: 0 });
  });

  it("网关 preparePeer 等 token 时客户端 abort 立即 finish 并释放租约", async () => {
    const vendor = "lease-abort-gateway-test";
    const token = deferred<{ accessToken: string; expiresAt: number }>();
    registerConnector(slowTokenConnector(vendor, token.promise));
    const row = {
      endpoint: {
        ...ENDPOINT_ROW.endpoint,
        provider: vendor,
        protocol: vendor,
        credential_key: [vendor, "user"],
      },
    };
    const scheduler = new Scheduler({
      getSetting: () => null,
      setSetting: () => {},
      logicalModelRow: () => null,
      membersOf: () => [],
      endpointChain: () => [row] as never,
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
    const client = new AbortController();
    const iterator = buildResolveUpstream(runtime)("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
      clientSignal: client.signal,
    })[Symbol.asyncIterator]();
    const next = iterator.next();
    // 给异步选路/commit/preparePeer 机会:此时 getToken 仍保持 pending。
    for (let i = 0; i < 20 && router.snapshot().inflightTotal === 0; i += 1) {
      await Promise.resolve();
    }
    expect(router.snapshot().inflightTotal).toBe(1);
    client.abort();
    // abortable preparePeer 应立即进入现有 clientGone catch,不等 token promise。
    await expect(next).resolves.toMatchObject({ done: true });
    expect(router.snapshot().inflightTotal).toBe(0);
    expect(finishSpy).toHaveBeenCalledTimes(1);
    const outcome = finishSpy.mock.calls[0]![1] as { kind?: string; ok?: boolean };
    expect(outcome.kind).toBe("client_disconnected");
    expect(outcome.ok).toBe(false);
    token.resolve({ accessToken: "late-token", expiresAt: 0 });
  });

  it("用例 A:生成器在 yield 处被 .return() → finally 补收尾,租约当场归还", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHangingFetch();
    // 探测「槽位是否还占着」必须用网关选路同一条链(端点 id 才对得上)。
    const probeChain = () => toRouterChain(scheduler.chain("logical-model"));

    const resolve = buildResolveUpstream(runtime);
    // 手动迭代:与 forwardSseStream 的消费方式一致(stream.ts:99 取
    // [Symbol.asyncIterator](),断开时调 iterator.return?.())。
    const iterator = resolve("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })[Symbol.asyncIterator]();

    // ① 第一块已到手:生成器悬停在 `yield chunk`,租约占着(并发 1 → all_busy)。
    const first = await iterator.next();
    expect(first.done).toBe(false);
    expect(router.snapshot().inflightTotal).toBe(1);
    expect(router.plan({ chain: probeChain(), sessionId: "probe-while-busy" }).reason).toBe("all_busy");

    // ② 客户端断开:forwardSseStream 的动作就是 `await iterator.return?.()`
    //    (stream.ts:119/149)。`.return()` 是 return completion —— 走完所有
    //    finally,但**不进 catch**:没有补收尾闸时租约要卡到 600s purge。
    await iterator.return?.();

    // ③ 租约当场归还(finally 补收尾,不等 600s purge)。
    expect(router.snapshot().inflightTotal).toBe(0);
    // finish 恰好一次(catch 一个都没跑,只有 finally 的闸补了这一次),
    // 且按客户端断开口径记账:ok=false、kind=client_disconnected、status=0。
    expect(finishSpy).toHaveBeenCalledTimes(1);
    const info = finishSpy.mock.calls[0]![1] as {
      ok?: boolean;
      kind?: string;
      status?: number;
      error?: string;
      leaseId?: unknown;
    };
    expect(info.ok).toBe(false);
    expect(info.kind).toBe("client_disconnected");
    expect(info.status).toBe(0);
    expect(info.error).toBe("客户端断开");
    expect(typeof info.leaseId).toBe("string");
    // 槽位归还后同链再 plan 不再 all_busy。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });

  it("用例 B(幂等):正常成功路径不因 finally 补收尾多记一次", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubCompleteFetch();

    const resolve = buildResolveUpstream(runtime);
    const chunks: unknown[] = [];
    for await (const c of resolve("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })) {
      chunks.push(c);
    }
    expect(chunks.length).toBe(1);
    // finish 恰好一次(ok:true,无 kind)—— 成功出口已置 leaseSettled,
    // finally 的闸没有再补一次。
    expect(finishSpy).toHaveBeenCalledTimes(1);
    const info = finishSpy.mock.calls[0]![1] as { ok?: boolean; kind?: string };
    expect(info.ok).toBe(true);
    expect(info.kind).toBeUndefined();
    expect(router.snapshot().inflightTotal).toBe(0);
  });

  it("用例 C(幂等):首字节超时换档路径不因 finally 补收尾重复 finish", async () => {
    vi.useFakeTimers();
    // 两个端点(不同 provider,满足跨渠道换档口径):A 零字节挂死、B 正常。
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
        // 端点 A:零字节挂死,等首字节超时 abort(与 stream-idle 测试同款)。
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
      // 端点 B:正常吐一块就收尾(带 [DONE])。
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

    // 推进 90s:端点 A 首字节超时 → catch 里 finish(timeout + 短冷却)→
    // leaseSettled 置位 → 换档 → 端点 B 成功 → finish(ok)→ finally 闸全跳过。
    await vi.advanceTimersByTimeAsync(FIRST_BYTE_TIMEOUT_MS);
    await consume;

    expect(chunks.length).toBe(1);
    expect(calls).toBe(2);
    expect(router.snapshot().inflightTotal).toBe(0);
    // 恰好两次 finish:端点 A 的 timeout(含短冷却)+ 端点 B 的 success;
    // finally 的闸一次都没补 —— 没有多余的 client_disconnected 记账。
    expect(finishSpy).toHaveBeenCalledTimes(2);
    const infos = finishSpy.mock.calls.map(
      ([, info]) => info as { ok?: boolean; kind?: string; cooldown?: string },
    );
    expect(infos.filter((i) => i.kind === "timeout").length).toBe(1);
    expect(infos.filter((i) => i.kind === "client_disconnected").length).toBe(0);
    expect(infos.filter((i) => i.ok === true).length).toBe(1);
  });
});

/**
 * 2026-12-19 task-18 真因回归:断开信号**没递给上游**(对外网关端口 routes.ts
 * 此前漏接 `upstreamReq.clientSignal`)时,上游 fetch 永不被 abort —— 生成器
 * 悬在内层 `reader.read()` 上(sensenova 原生心跳字节不产 chunk,既不吐块也
 * 不抛错),`next()` 永不 settle,请求处理函数挂死,`finally` 收尾闸跑不到,
 * 租约卡到 600s TTL 才 purge(「依旧租约泄漏」)。修法:forwardSseStream 把
 * 断开信号接到 `req.clientSignal` + `next()` 与 abort 赛跑。
 */
describe("断开信号递给上游 + next() 赛跑(task-18 真因)", () => {
  const fakeRes = () =>
    ({ write: () => true, end: () => {}, writeHead: () => {} }) as unknown as Parameters<
      typeof forwardSseStream
    >[0];

  it("用例 D:心跳字节不产 chunk + 断开 ⇒ 租约当场归还(fetch 被 abort)", async () => {
    vi.useFakeTimers();
    const { runtime, router, scheduler } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHeartbeatFetch();
    const probeChain = () => toRouterChain(scheduler.chain("logical-model"));

    const upstream = buildResolveUpstream(runtime)("logical-model")!;
    // 与 forwardSseStream 的入参同形:不手工接 clientSignal —— 修法就是
    // forwardSseStream 自己接(routes.ts 那条路此前漏接)。
    const req = {
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    };
    const ac = new AbortController();
    const pending = forwardSseStream(fakeRes(), upstream, req as never, ac.signal, chatSseCodec());

    // ① fetch 起步、生成器悬在内层 read(心跳字节不产 chunk):槽位占着。
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(1);
    expect(router.snapshot().inflightTotal).toBe(1);
    expect(
      router.plan({ chain: probeChain(), sessionId: "probe-while-busy" }).reason,
    ).toBe("all_busy");

    // ② 客户端断开:信号经 req.clientSignal 打断上游 fetch,生成器 catch 的
    //    clientGone 分支 finish 归还租约(旧实现:next() 永不 settle,挂死)。
    ac.abort();
    await pending;

    expect(router.snapshot().inflightTotal).toBe(0);
    expect(finishSpy).toHaveBeenCalledTimes(1);
    const info = finishSpy.mock.calls[0]![1] as {
      ok?: boolean;
      kind?: string;
      status?: number;
      error?: string;
    };
    expect(info.ok).toBe(false);
    expect(info.kind).toBe("client_disconnected");
    expect(info.status).toBe(0);
    expect(info.error).toBe("客户端断开");
    // 槽位归还后同链再 plan 不再 all_busy。
    expect(router.plan({ chain: probeChain(), sessionId: "probe-after" }).item).not.toBeNull();
  });

  it("用例 E:上游收不到断开信号(旧调用方形态)⇒ next() 赛跑兜底,租约照样归还", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const finishSpy = vi.spyOn(router, "finish");
    stubHeartbeatFetch();
    const upstream = buildResolveUpstream(runtime)("logical-model")!;
    const req = {
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
      // ⚠️ 故意不接 clientSignal:模拟「上游生成器不响应断开」的病态上游 ——
      // next() 赛跑保证请求处理函数不挂死,.return() 收尾闸补 finish。
      clientSignal: undefined,
    } as never;
    const ac = new AbortController();
    const pending = forwardSseStream(fakeRes(), upstream, req, ac.signal, chatSseCodec());
    for (let i = 0; i < 10; i += 1) await vi.advanceTimersByTimeAsync(1);
    expect(router.snapshot().inflightTotal).toBe(1);

    ac.abort();
    await pending;

    expect(router.snapshot().inflightTotal).toBe(0);
    // 收尾闸补的一次:clientGone 分支没跑(上游没收到信号),由 finally 的闸补。
    expect(finishSpy).toHaveBeenCalledTimes(1);
    const info = finishSpy.mock.calls[0]![1] as { kind?: string; error?: string };
    expect(info.kind).toBe("client_disconnected");
    expect(info.error).toBe("客户端断开");
  });
});
