/**
 * fast.first_token_timeout_ms 首字停滞跳号测试(用户 2026-12-10 定案)。
 *
 * 语义:请求发出后该时限内未收到首个 SSE 帧 → 断开该端点、同请求内按候选链
 * 取下一端点重试(复用既有 attempt/failover 循环),被跳过端点按超时计罚,
 * 日志 `[as-one] stream 首字停滞 Nms，跳过 provider/model`,用户无感。
 *
 * 全部用注入的假 fetch,不发真实网络(AGENTS.md 测试纪律)。
 */

import { describe, expect, it, vi } from "vitest";
import { chainItemFrom, type ChainItem } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, firstTokenGateApplies, type UpstreamRuntime } from "./gateway-upstream.js";

/** 假凭据后端:内存表。 */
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

/** 假调度仓库:chain() 直接返回给定行(绕过档位/额度逻辑)。 */
function makeRuntime(rows: unknown[], firstTokenTimeoutMs: number) {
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
  const router = new Router(new InMemoryRouterDeps(), { clock: { wallNow: () => 0, monoNow: () => 0 }, rng: seededRandom(1) });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: memoryVault(),
    registry: {} as UpstreamRuntime["registry"],
    firstTokenTimeoutMs: () => firstTokenTimeoutMs,
  };
  return { runtime, router, scheduler };
}

function item(model: string): ChainItem {
  return chainItemFrom({ endpoint: { ...ENDPOINT, model }, strategy: "least-busy" });
}

const SSE_ONE = "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fake-model\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"hi\"},\"finish_reason\":null}]}\n\ndata: [DONE]\n\n";

/** 首帧延迟 `delayMs` 才吐数据的 SSE 流(模拟首字停滞);abort 时立刻报错终止。 */
function stalledStream(delayMs: number, signal?: AbortSignal | null): Response {
  const encoder = new TextEncoder();
  const stream = new ReadableStream({
    start(controller) {
      const timer = setTimeout(() => {
        controller.enqueue(encoder.encode(SSE_ONE));
        controller.close();
      }, delayMs);
      // 真实 fetch 在 abort 时会让 body 流报错;假流必须同样行为,
      // 否则 for-await 会干等到数据到达,测不出「跳号」。
      signal?.addEventListener("abort", () => {
        clearTimeout(timer);
        controller.error(new Error("aborted"));
      }, { once: true });
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("fast.first_token_timeout_ms 首字停滞跳号(2026-12-10)", () => {
  it("首帧超过时限 → 断开该端点、同请求换下一端点,用户拿到结果且日志含「首字停滞」", async () => {
    // 首档 fake 首帧 300ms;时限 50ms → 跳号。备份档立即回内容。
    const { runtime } = makeRuntime(
      [{ endpoint: ENDPOINT }, { endpoint: { ...ENDPOINT, provider: "backup", model: "backup-model" } }],
      50,
    );
    const resolve = buildResolveUpstream(runtime);
    // ⚠️ base_url 里不含 model 名(模型名在 POST body),按 URL 判断会永远走不到
    // 停滞分支 —— 首次 fetch 直接吐 SSE_ONE,测试 15ms 就拿到 "hi" 却没跳号。
    // 改用调用序:第一档停滞,第二档立刻回内容。
    let callCount = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount += 1;
      if (callCount === 1) return stalledStream(300, init?.signal as AbortSignal | undefined);
      return new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
      got.push((chunk as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("hi"); // 用户无感:最终仍拿到内容
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2); // 停滞档被跳过,换了下一档
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("首字停滞 50ms，跳过 fake/fake-model"));
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it("响应头本身超过时限(fetch 迟迟不 resolve)→ 也按首字停滞跳号", async () => {
    // 旧实现在拿到 res 之后才 arm firstTokenTimer,这里首档 300ms 才回响应头、
    // 时限 50ms → 必须在 fetch 等待期间就 abort 换档。
    const { runtime } = makeRuntime(
      [{ endpoint: ENDPOINT }, { endpoint: { ...ENDPOINT, provider: "backup", model: "backup-model" } }],
      50,
    );
    const resolve = buildResolveUpstream(runtime);
    let callCount = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount += 1;
      if (callCount === 1) {
        await new Promise<void>((resolveWait) => {
          const t = setTimeout(resolveWait, 300);
          (init?.signal as AbortSignal | undefined)?.addEventListener("abort", () => {
            clearTimeout(t);
            resolveWait();
          }, { once: true });
        });
        if ((init?.signal as AbortSignal | undefined)?.aborted) throw new Error("aborted");
        return new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } });
      }
      return new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
      got.push((chunk as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("hi");
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("首字停滞 50ms，跳过 fake/fake-model"));
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it("响应头本身超过时限 → 请求发出后即触发跳号(不等 res)", async () => {
    // 首档 fetch 300ms 后才 resolve 响应头;时限 50ms → 必须在等待响应头期间
    // 就 abort+换档。旧实现拿到 res 才 arm timer,这一场景会漏掉(用户实测
    // 34.6s TTFT 没被 15s 闸拦住)。
    const { runtime } = makeRuntime(
      [{ endpoint: ENDPOINT }, { endpoint: { ...ENDPOINT, provider: "backup", model: "backup-model" } }],
      50,
    );
    const resolve = buildResolveUpstream(runtime);
    let callCount = 0;
    const fetchMock = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      callCount += 1;
      if (callCount === 1) {
        await new Promise<void>((resolveWait) => {
          const t = setTimeout(resolveWait, 300);
          init?.signal?.addEventListener("abort", () => { clearTimeout(t); resolveWait(); }, { once: true });
        });
        if (init?.signal?.aborted) throw new Error("aborted");
      }
      return new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
      got.push((chunk as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("hi");
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("首字停滞 50ms，跳过 fake/fake-model"));
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it("时限内到达首帧 → 不跳号(回归)", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }], 5000);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchMock);
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
      got.push((chunk as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("hi");
    expect(fetchMock.mock.calls.length).toBe(1); // 只打一次,不跳号
    expect(warnSpy).not.toHaveBeenCalled();
    vi.unstubAllGlobals();
    warnSpy.mockRestore();
  });

  it("firstTokenTimeoutMs 缺省(未注入)→ 不启用跳号,行为同现状", async () => {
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
    const runtime: UpstreamRuntime = { scheduler, router, vault: memoryVault(), registry: {} as UpstreamRuntime["registry"] };
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchMock);
    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
      got.push((chunk as { choices?: Array<{ delta?: { content?: string } }> }).choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("hi");
    vi.unstubAllGlobals();
  });
});

describe("首字停滞闸不适用于 sensenova(用户 2026-12-11)", () => {
  // 用户原话:「sensenova专属:可恢复错误都一直在内部重试」。
  // 连接器内部对 429 做同号硬等(5s→10s),等待期没有字节流动;若被首字闸
  // 按 15s 掐断,恢复路径就废了 —— 实测 11:34 那批 429 全在 ~15.7s 被中断,
  // 用户看到的是「额度耗尽」而不是「等一会儿就好」。
  it("sensenova 端点不挂闸 —— 恢复交给连接器内部重试", () => {
    expect(firstTokenGateApplies("sensenova")).toBe(false);
  });

  it("其余协议照旧挂闸(慢端点仍要被跳过)", () => {
    for (const p of ["openai", "codearts", "qoder", "workbuddy", "anthropic"]) {
      expect(firstTokenGateApplies(p)).toBe(true);
    }
  });
});
