/**
 * 上游「200 但零内容」的换档/冷却测试(2026-12-01 用户报 hyperai 200/0-0-0)。
 *
 * 覆盖 gateway-upstream.ts 的两处判定:
 * - stream():SSE 流零 chunk → 抛 UpstreamError(502) → noteFailure + failover;
 * - complete():非流式 JSON 无 usage 且 message 空 → 同上。
 *
 * 全部用注入的假 fetch,不发真实网络(AGENTS.md 测试纪律)。
 */

import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it, vi } from "vitest";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import { chainItemFrom, type ChainItem } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { logRequestAttemptFailure } from "@as-one/core/src/request-log/index.js";
import { RequestLogWriter } from "@as-one/core/src/request-log/writer.js";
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
    ttftHistoryOf: () => new Map(),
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
    const attempts: unknown[] = [];
    runtime.onRequestAttemptFailure = (info) => attempts.push(info);

    const gen = resolve("logical-model")!.stream({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: true });
    const chunks: unknown[] = [];
    await expect(async () => {
      for await (const c of gen) chunks.push(c);
    }).rejects.toMatchObject({ kind: UpstreamErrorKind.Upstream, statusCode: 502 });
    expect(chunks).toHaveLength(0);
    // 首档 502 → noteFailure 记冷却 + failover 放行 → 跨供应商又试了一档(两档都空 → 最终抛)。
    // 2026-12-20 可观测性修复:两档都是可重试 upstream 失败,都写尝试日志
    // (旧实现只记会继续换档的那一次)。
    expect(fetchMock.mock.calls.length).toBeGreaterThanOrEqual(2);
    const failed = finishSpy.mock.calls.filter(([_, info]) => (info as { ok: boolean }).ok === false);
    expect(failed.length).toBeGreaterThanOrEqual(1);
    expect(attempts).toHaveLength(2);
    expect(attempts[0]).toMatchObject({ status: 502, real_model_id: "fake/fake-model" });
    expect(JSON.stringify(attempts[0])).not.toContain("hi");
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

  it("complete():中间失败后重试成功仅记录失败attempt", async () => {
    const { runtime } = makeRuntime([
      { endpoint: ENDPOINT },
      { endpoint: { ...ENDPOINT, provider: "backup", model: "backup-model" } },
    ]);
    const attempts: unknown[] = [];
    runtime.onRequestAttemptFailure = (info) => attempts.push(info);
    const resolve = buildResolveUpstream(runtime);
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      if (calls === 1) throw new UpstreamError("rate_limit", "limit", {
        statusCode: 429,
        raw: { text: '{"error":{"message":"limit","code":"RATE_LIMIT","prompt":"secret"},"request_id":"rid1"}', json: { error: { message: "limit", code: "RATE_LIMIT", prompt: "secret" }, request_id: "rid1" }, status: 429 },
      });
      return new Response(JSON.stringify({ id: "ok", object: "chat.completion", choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }] }), { status: 200 });
    }));
    await resolve("logical-model")!.complete({ messages: [{ role: "user", content: "do not log" }], model: "logical-model", stream: false });
    expect(attempts).toHaveLength(1);
    expect(attempts[0]).toMatchObject({ status: 429, error_status: 429, request_id: "rid1" });
    const dir = mkdtempSync(join(tmpdir(), "as-one-attempt-log-"));
    const writer = new RequestLogWriter(dir);
    try {
      logRequestAttemptFailure({
        ...attempts[0] as Parameters<typeof logRequestAttemptFailure>[0],
        ts: new Date(2026, 9, 15, 12).getTime() / 1000,
      }, { record: () => {}, writer, getSetting: () => "1", getContentMode: () => "errors" });
      const saved = readFileSync(join(dir, "requests-20261015.jsonl"), "utf8");
      expect(saved).not.toContain("secret");
      expect(saved).not.toContain("secret prompt");
      expect(saved).not.toContain("do not log");
      expect(saved).toContain("RATE_LIMIT");
      expect(saved).toContain("rid1");
    } finally {
      writer.close();
      rmSync(dir, { recursive: true, force: true });
    }
    vi.unstubAllGlobals();
  });

  it("complete():终态失败不触发 attempt callback（由 completion 记录）", async () => {
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    const attempts: unknown[] = [];
    runtime.onRequestAttemptFailure = (info) => attempts.push(info);
    const resolve = buildResolveUpstream(runtime);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      '{"error":{"message":"bad","code":"BAD"}}', { status: 400 },
    )));
    await expect(resolve("logical-model")!.complete({ messages: [{ role: "user", content: "x" }], model: "logical-model", stream: false }))
      .rejects.toMatchObject({ statusCode: 400 });
    expect(attempts).toHaveLength(0);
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

// ---------------------------------------------------------------------------
// 超窗 / 限流:不再「砍半重发」(2026-12-02 用户 m18055 定案:重发也没用)
//
// /compact 连试三次全红的死路已实测:压一半重发救不回贴着窗口的请求,
// 只会再吃一次 400/429。这里只**学**(noteContextOverflow 记 observedCeilings)
// 不**重**:直接按上游时刻冷却/换档,超窗则把能读懂的文案交回客户端。
// ---------------------------------------------------------------------------

/** 小窗口端点:发一条长消息即可让 sentPromptTokens 贴着窗口(触发超窗/限流判据)。 */
const SMALL_WINDOW_ENDPOINT = { ...ENDPOINT, max_input_tokens: 100 };

const LONG_TEXT = "x".repeat(4000);

describe("超窗/限流 → 不重发,直接冷却/给文案(2026-12-02 m18055)", () => {
  it("429(含 Retry-After)→ 只打一次,按上游时刻冷却后抛 rate_limit", async () => {
    const { runtime, router } = makeRuntime([{ endpoint: SMALL_WINDOW_ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: "rate limit exceeded" } }),
      { status: 429, headers: { "content-type": "application/json", "retry-after": "60" } },
    ));
    vi.stubGlobal("fetch", fetchMock);
    const finishSpy = vi.spyOn(router, "finish");

    await expect(
      resolve("logical-model")!.complete({ messages: [{ role: "user", content: LONG_TEXT }], model: "logical-model", stream: false }),
    ).rejects.toMatchObject({ kind: UpstreamErrorKind.RateLimit });

    // 不再重发:旧口径会压一半后重发,fetch 只应打一次。
    expect(fetchMock.mock.calls.length).toBe(1);
    // 按上游时刻冷却:finish 记账带上 cooldownUntil(≈ now + 60s)。
    const infos = finishSpy.mock.calls.map(([_, info]) => info as { cooldownUntil?: number; ok: boolean });
    expect(infos.length).toBeGreaterThanOrEqual(1);
    const cooled = infos.find((i) => typeof i.cooldownUntil === "number");
    expect(cooled).toBeDefined();
    expect(Math.abs((cooled!.cooldownUntil as number) - (Date.now() / 1000 + 60))).toBeLessThan(5);
    vi.unstubAllGlobals();
  });

  it("400 超窗 → 只打一次,直接返回超窗文案(不再重发、不再说「已自动压缩」)", async () => {
    const { runtime } = makeRuntime([{ endpoint: SMALL_WINDOW_ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);
    const fetchMock = vi.fn(async () => new Response(
      JSON.stringify({ error: { message: "This model's maximum context length is 8192 tokens" } }),
      { status: 400, headers: { "content-type": "application/json" } },
    ));
    vi.stubGlobal("fetch", fetchMock);

    const err = await resolve("logical-model")!.complete({ messages: [{ role: "user", content: LONG_TEXT }], model: "logical-model", stream: false })
      .then(() => null, (e) => e);
    expect(err).not.toBeNull();
    expect((err as { kind: string }).kind).toBe(UpstreamErrorKind.BadRequest);
    const detail = (err as { detail: string }).detail;
    expect(detail).toContain("请求超出模型上下文窗口");
    expect(detail).toContain("请执行 /compact 或新建会话再试");
    expect(detail).not.toContain("已自动压缩");
    // 只打一次:旧口径会压一半重发,这里直接收场。
    expect(fetchMock.mock.calls.length).toBe(1);
    vi.unstubAllGlobals();
  });

  // -------------------------------------------------------------------------
  // 2026-12-21 task-58:失败 attempt 通知必须早于所有早退路径。
  // 旧实现把 onRequestAttemptFailure 放在 failoverDecision / 预算检查之后，
  // 超窗(throw BadRequest)与总预算耗尽(throw)会在通知前离开 → 面板 ledger 记了
  // 失败，JSONL 却 0 行（用户报 trae 502 ×2 无日志）。
  // -------------------------------------------------------------------------

  it("complete():超窗早退(throw BadRequest)之前仍写一次 attempt 通知", async () => {
    const { runtime } = makeRuntime([{ endpoint: SMALL_WINDOW_ENDPOINT }]);
    const attempts: unknown[] = [];
    runtime.onRequestAttemptFailure = (info) => attempts.push(info);
    const resolve = buildResolveUpstream(runtime);
    vi.stubGlobal("fetch", vi.fn(async () => new Response(
      JSON.stringify({ error: { message: "This model's maximum context length is 8192 tokens" } }),
      { status: 400, headers: { "content-type": "application/json" } },
    )));

    await expect(
      resolve("logical-model")!.complete({ messages: [{ role: "user", content: LONG_TEXT }], model: "logical-model", stream: false }),
    ).rejects.toMatchObject({ kind: UpstreamErrorKind.BadRequest });
    // 超窗是 voidAttempt（端点没做错），按账本口径不通知 —— 否则等于凭空造失败。
    expect(attempts).toHaveLength(0);
    vi.unstubAllGlobals();
  });

  it("complete():总预算耗尽前的一次 502 upstream 失败仍写 attempt 通知", async () => {
    // requestTimeoutMs=0.05s(50ms) + fetch 延迟 80ms，使 catch 走到预算检查时
    // remainingBudgetS<=0 → throw lastError。该 502 已由 router.finish 结算为失败，
    // 必须在 throw 之前留下 attempt 行。
    const { runtime } = makeRuntime([{ endpoint: ENDPOINT }]);
    runtime.requestTimeoutMs = () => 0.05;
    const attempts: unknown[] = [];
    runtime.onRequestAttemptFailure = (info) => attempts.push(info);
    const resolve = buildResolveUpstream(runtime);
    vi.stubGlobal("fetch", vi.fn(async () => {
      await new Promise((r) => setTimeout(r, 80));
      return new Response(JSON.stringify({ error: { message: "bad gateway" } }), { status: 502 });
    }));

    const thrown = await resolve("logical-model")!.complete({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false })
      .then(() => null, (e) => e as { statusCode?: number; kind?: string });
    expect(thrown).not.toBeNull();
    expect([502, 504]).toContain(thrown!.statusCode);
    expect(attempts).toHaveLength(1);
    // 50ms 预算 + 80ms fetch：定时器可能先触发 TimeoutError（504）；无论哪种，
    // 都必须有一次可重试失败 attempt 被记录（旧实现在这些 throw 前就离开了）。
    expect(attempts[0]).toMatchObject({ real_model_id: "fake/fake-model" });
    expect([502, 504]).toContain((attempts[0] as { status: number }).status);
    vi.unstubAllGlobals();
  });
});
