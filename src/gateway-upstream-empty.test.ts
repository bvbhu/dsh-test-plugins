/**
 * 上游「200 但零内容」的换档/冷却测试(2026-12-01 用户报 hyperai 200/0-0-0)。
 *
 * 覆盖 gateway-upstream.ts 的两处判定:
 * - stream():SSE 流零 chunk → 抛 UpstreamError(502) → noteFailure + failover;
 * - complete():非流式 JSON 无 usage 且 message 空 → 同上。
 *
 * 全部用注入的假 fetch,不发真实网络(AGENTS.md 测试纪律)。
 */

import { describe, expect, it, vi } from "vitest";
import { UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import { chainItemFrom, type ChainItem } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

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
function makeRuntime(rows: unknown[]) {
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => rows as never,
    directChain: () => [],
    quotas: () => ({}),
    settings: () => ({}),
  });
  const router = new Router(new InMemoryRouterDeps(), { clock: { wallNow: () => 0, monoNow: () => 0 }, rng: seededRandom(1) });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: memoryVault(),
    registry: {} as UpstreamRuntime["registry"],
  };
  return { runtime, router, scheduler };
}

function item(model: string): ChainItem {
  return chainItemFrom({ endpoint: { ...ENDPOINT, model }, strategy: "least-busy" });
}

const SSE_EMPTY = ":\n\n";
const SSE_ONE = "data: {\"id\":\"c1\",\"object\":\"chat.completion.chunk\",\"created\":1,\"model\":\"fake-model\",\"choices\":[{\"index\":0,\"delta\":{\"role\":\"assistant\",\"content\":\"hi\"},\"finish_reason\":null}]}\n\ndata: [DONE]\n\n";

describe("上游 200 但零内容 → 换档 + 冷却(2026-12-01)", () => {
  it("stream():SSE 零 chunk → 抛 UpstreamError(502),finish 记失败,跨供应商换档重试", async () => {
    // 换档只跨供应商(hasAlternativeChannel 要求 provider 不同)→ 给两档不同供应商。
    const { runtime, router } = makeRuntime([
      { endpoint: ENDPOINT },
      { endpoint: { ...ENDPOINT, provider: "backup", model: "backup-model" } },
    ]);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(SSE_EMPTY, { status: 200, headers: { "content-type": "text/event-stream" } }));
    vi.stubGlobal("fetch", fetchMock);
    const finishSpy = vi.spyOn(router, "finish");

    const gen = resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true });
    const chunks: unknown[] = [];
    await expect(async () => {
      for await (const c of gen) chunks.push(c);
    }).rejects.toMatchObject({ kind: UpstreamErrorKind.Upstream, statusCode: 502 });
    expect(chunks).toHaveLength(0);
    // 首档 502 → noteFailure 记冷却 + failover 放行 → 跨供应商又试了一档(两档都空 → 最终抛)。
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    const failed = finishSpy.mock.calls.filter(([_, info]) => (info as { ok: boolean }).ok === false);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    vi.unstubAllGlobals();
  });

  it("stream():200 + 非 SSE JSON(中转忽略 stream:true)→ 同上", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", object: "chat.completion" }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(async () => {
      for await (const _ of resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true })) {
        /* drain */
      }
    }).rejects.toMatchObject({ kind: UpstreamErrorKind.Upstream, statusCode: 502 });
    vi.unstubAllGlobals();
  });

  it("stream():正常单块流不受影响(回归)", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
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

  it("complete():非流式无 usage 且 message 空 → 抛 502", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const body = JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: null }, finish_reason: "stop" }] });
    const fetchMock = vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolve("logical-model")!.complete({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false })).rejects.toMatchObject({ kind: UpstreamErrorKind.Upstream, statusCode: 502 });
    vi.unstubAllGlobals();
  });

  it("complete():choices 为空数组 + 无 usage → 抛 502", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(JSON.stringify({ id: "x", object: "chat.completion", choices: [] }), { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    await expect(resolve("logical-model")!.complete({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false })).rejects.toMatchObject({ kind: UpstreamErrorKind.Upstream, statusCode: 502 });
    vi.unstubAllGlobals();
  });

  it("complete():正常 JSON 不受影响(回归)", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const body = JSON.stringify({ id: "x", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }], usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 } });
    const fetchMock = vi.fn(async () => new Response(body, { status: 200, headers: { "content-type": "application/json" } }));
    vi.stubGlobal("fetch", fetchMock);
    const data = await resolve("logical-model")!.complete({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false });
    expect((data as { choices: Array<{ message: { content: string } }> }).choices[0].message.content).toBe("hello");
    vi.unstubAllGlobals();
  });
});
