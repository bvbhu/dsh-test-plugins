/**
 * 回归：「sensenova 空转时 503 并发已满」（2026-12-16 用户报，任务卡 §4）。
 *
 * ## 真实事故（requests-20261216.jsonl:653）
 * ```
 * 01:42:54  请求 A 发出（200，lat=65978ms，01:44:00 返回）
 * 01:42:59  请求 B 收到 503「并发已满:该模型当前所有档位的并发上限都已占满」
 * ```
 * 同一会话里两台 sensenova 账号的 429「token plan entitlement exhausted」
 * （额度窗口耗尽）与前一个长请求 A 占着的 direct 租约（concurrency=1）
 * 叠加 —— **全部档位都走不通**。B 的最后一次 `plan` 唯一可用端点被占住 →
 * `Router.plan` 返回 `all_busy`，而 `planErrorOf` 无条件把「并发已满」交给
 * 用户，**手里真实的上一次错误（429 额度耗尽）被丢弃**。用户看到「并发已满」
 * 按容量去排查，却发现网关并没有在跑 ---- 因为 A 在 01:44:00 已成功返回。
 *
 * ## 口径（2026-12-16 用户定案）
 * `all_busy` 与 `all_cooldown` 同口径：已有失败史（`lastError != null`）时
 * 交出**上一次真实错误**；只有首档就满（`lastError == null`）才是真容量，
 * 才给「并发已满」。
 *
 * 假 fetch + 内存 router，不发真实网络（AGENTS.md 测试纪律）。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { BUSY_DETAIL } from "@as-one/core/src/gateway/server.js";
import { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import {
  buildResolveUpstream,
  DEFAULT_FAILOVER_LIMITS,
  planErrorOfError,
  type UpstreamRuntime,
} from "./gateway-upstream.js";

afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

function memoryVault(): CredentialVault {
  const rows = new Map<string, { provider: string; username: string; secret: string | null }>();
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
          }
        : null;
    },
    put: async (r) => {
      rows.set(`${r.provider}/${r.username}`, r);
    },
    remove: async () => false,
  });
}

/** 三个 sensenova/deepseek-flash 账号端点（与事故现场同形：3 凭据 × 1 并发）。 */
const ACCOUNTS = ["buhhuv", "hubhuv", "huhhuv"] as const;

function makeRuntime(over: { maxAttempts?: number } = {}) {
  const rows = ACCOUNTS.map((username) => ({
    endpoint: {
      provider: "sensenova",
      model: "deepseek-flash",
      credential_key: ["sensenova", username],
      protocol: "openai",
      base_url: "http://127.0.0.1:9",
      concurrency: 1,
      supports_vision: false,
    },
  }));
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => rows as never,
    directChain: () => rows as never,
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
    // 换档间隔已于 2026-12-17 移除(delayS 恒 0),这里不再需要调间隔;
    // 保留 failoverLimits 注入仅为与生产装配同形(只含 maxHonoredRetryAfterS)。
    failoverLimits: () => ({ ...DEFAULT_FAILOVER_LIMITS }),
    // 不设总预算：避免「预算用完」分支抢在 all_busy 之前抛错。
    requestTimeoutMs: () => 0,
    // maxAttempts=1：全忙时不换档重试（否则会睡 N 次退避才把错误交出去）。
    retryPolicy: () =>
      new RetryPolicy({
        maxAttempts: over.maxAttempts ?? 1,
        cooldownFloorS: 0,
        baseS: 0,
        factor: 1,
        capS: 0,
        jitterRatio: 0,
        codes: new Set<string>(),
      }),
  };
  return { runtime, router };
}

/** 与事故原文同形的 429 额度耗尽（插件桥归成 RateLimit 429）。 */
function entitlement429(): Response {
  return new Response(
    JSON.stringify({
      error: { message: "token plan entitlement exhausted", type: "quota_exceeded_error", code: "8" },
    }),
    { status: 429, headers: { "content-type": "application/json" } },
  );
}

/**
 * 一个「吐一块后挂住」的 SSE 响应：读 body 到第二块时永不 settle，只有
 * fetch 收到的 `init.signal` abort 才 reject。这正是长流请求 A 的形状。
 */
function hangingSse(init?: RequestInit, onFirst?: () => void): Response {
  const encoder = new TextEncoder();
  let sent = false;
  const stream = new ReadableStream<Uint8Array>({
    pull(controller) {
      if (!sent) {
        sent = true;
        controller.enqueue(
          encoder.encode(
            `data: ${JSON.stringify({
              id: "c1",
              object: "chat.completion.chunk",
              created: 1,
              model: "deepseek-flash",
              choices: [{ index: 0, delta: { role: "assistant", content: "hi" }, finish_reason: null }],
            })}\n\n`,
          ),
        );
        onFirst?.();
        return;
      }
      return new Promise<void>((_resolve, reject) => {
        init?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
      });
    },
  });
  return new Response(stream, { status: 200, headers: { "content-type": "text/event-stream" } });
}

describe("all_busy 与 lastError 的优先级（2026-12-16 事故 §4）", () => {
  it("一台被在途长流占着 + 其余端点 429 额度耗尽 ⇒ 交上一次真实错误（不是「并发已满」）", async () => {
    const { runtime, router } = makeRuntime();
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});

    // 请求 A：直连 stream，占住它选中的那个端点（concurrency=1）并挂住不返回。
    // 用 held 的 clientSignal 让它随后能断开收尾。
    const held = new AbortController();
    let resolveHeld!: () => void;
    const heldReady = new Promise<void>((r) => {
      resolveHeld = r;
    });
    const fetchMock = vi.fn(async (_url: unknown, init?: RequestInit) => {
      // 第一个（且仅第一个）调用是 A：挂住的长流；之后的调用都回 429 509。
      if (!aStarted) {
        aStarted = true;
        return hangingSse(init, () => resolveHeld());
      }
      return entitlement429();
    });
    let aStarted = false;
    vi.stubGlobal("fetch", fetchMock);

    const resolve = buildResolveUpstream(runtime);
    const reqA = {
      messages: [{ role: "user" as const, content: "hi" }],
      model: "deepseek-flash",
      stream: true,
      clientSignal: held.signal,
    };
    const drainA = (async () => {
      for await (const _ of resolve("deepseek-flash")!.stream(reqA)) {
        /* 第一块 yield 出来之后挂在这里（读下一块时永不 settle） */
      }
    })();
    await heldReady;
    // A 的第一块已 yield：它占着的端点仍在途（租约未还）。
    expect(router.snapshot().inflightTotal).toBe(1);

    // 请求 B：三个端点里一个被 A 占着 → 其余两台 429 额度耗尽 →
    // 最后一次 plan 只看到被占的那台 → all_busy。
    let caught: unknown;
    try {
      await resolve("deepseek-flash")!.complete({
        messages: [{ role: "user", content: "hi" }],
        model: "deepseek-flash",
        stream: false,
      });
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeDefined();
    const detail = String((caught as UpstreamError).detail ?? (caught as Error).message ?? "");
    // ⚠️ 关键断言：不是 503「并发已满」—— 而是**原样**交出上游错误（2026-12-17 用户
    // 定案「如果确实请求了上游,那么返回上游原始报错,不自造错误」：结论式文案
    // 已删,交回上游 429 + 原文 + 原始状态码）。
    expect(detail).not.toContain(BUSY_DETAIL);
    expect(detail).toContain("token plan entitlement exhausted");
    expect((caught as UpstreamError).statusCode).toBe(429);
    expect((caught as UpstreamError).kind).toBe(UpstreamErrorKind.RateLimit);
    // P1 诊断：all_busy 时打印每端点的并发/在途/冷却。
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("plan all_busy"));

    // 收尾：让 A 断开（clientSignal abort），生成器收尾、租约归还。
    held.abort();
    await drainA.catch(() => {});
    expect(router.snapshot().inflightTotal).toBe(0);
  });

  it("planErrorOf 纯函数:首档 all_busy（lastError=null）仍是「并发已满」", () => {
    const err = planErrorOfError("all_busy", null, {
      model: "deepseek-flash",
      describeBusy: () => "ep[conc=1,inflight=1,cool=0s]",
    });
    // allBusyError() 是 GatewayHttpError(503, {detail:{error:{type:"capacity",message:BUSY_DETAIL}}})。
    expect((err as { status?: number }).status).toBe(503);
    expect(JSON.stringify((err as { body?: unknown }).body ?? "")).toContain(BUSY_DETAIL);
  });

  it("planErrorOf 纯函数:all_busy + lastError ⇒ 原样交出 429(不是 503、也不再结论化)", () => {
    // 事故现场形状:429 → kind=RateLimit(sensenova entitlement 走 429 状态进来)。
    const last = new UpstreamError(UpstreamErrorKind.RateLimit, "token plan entitlement exhausted", {
      statusCode: 429,
    });
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const err = planErrorOfError("all_busy", last, {
      model: "deepseek-flash",
      describeBusy: () => "ep[conc=1,inflight=0,cool=30s]",
    });
    // 2026-12-17 用户定案:限流原样交 429 给 DSH 决定重试;绝不能退化成 503
    // 「并发已满」(那会把额度事故伪装成容量事故)。
    expect(err).toBe(last);
    expect((err as UpstreamError).statusCode).toBe(429);
    expect((err as UpstreamError).kind).toBe(UpstreamErrorKind.RateLimit);
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("plan all_busy"));
    expect(warnSpy).toHaveBeenCalledWith(expect.stringContaining("ep[conc=1,inflight=0,cool=30s]"));
  });

  it("planErrorOf 纯函数:all_cooldown / 其它 reason 交出 lastError(限流原样 429)", () => {
    const last = new UpstreamError(UpstreamErrorKind.RateLimit, "rpm exhausted", {
      statusCode: 429,
    });
    const busy = planErrorOfError("all_cooldown", last, {
      model: "m",
      describeBusy: () => "",
    });
    expect(busy).toBe(last);
    expect((busy as UpstreamError).statusCode).toBe(429);
    const noErr = planErrorOfError("all_blackout", null, { model: "m", describeBusy: () => "" });
    expect((noErr as UpstreamError).httpStatus).toBe(502);
    expect(String((noErr as UpstreamError).detail ?? "")).toContain("all_blackout");
  });

  it("planErrorOf 纯函数:非限流族的 lastError 原样交出(不改既有口径)", () => {
    const last = new UpstreamError(UpstreamErrorKind.Auth, "认证失败", { statusCode: 401 });
    const busy = planErrorOfError("all_cooldown", last, {
      model: "m",
      describeBusy: () => "",
    });
    expect(busy).toBe(last);
  });
});
