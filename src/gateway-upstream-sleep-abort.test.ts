/**
 * 回归：客户端取消后不再发上游请求（2026-12-16 用户报「空转时并发超限」，P0-1）。
 *
 * 旧 `sleepMs` 不响应 abort：重试等待 / 换档等待会睡满 `delayS` 秒才继续，
 * 醒来后又为已离开的客户端打下一档上游（白占槽位、白记失败）。更糟的是
 * `stream()` 里 `clientGone` 分支只覆盖「收起 catch 那一刻」，救不了
 * 「正在 sleep 中」的请求 —— 它要等睡醒后 `reader.read()` 才抛错。
 *
 * 口径（2026-12-16 定案）：`sleepMs(ms, signal)` 在 signal abort 时**立即
 * resolve**（不是 reject —— 调用方按既有 `clientGone` 分支收尾）；睡醒后
 * 调用点复查 `abort.signal.aborted`，已离开就不再 continue。
 *
 * 假 fetch + 内存 router，零真实网络。
 */

import { afterEach, describe, expect, it, vi } from "vitest";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import { parseProviderRetryPolicies } from "@as-one/core/src/scheduler/retry-policy.js";
import {
  buildResolveUpstream,
  DEFAULT_FAILOVER_LIMITS,
  sleepMs,
  type UpstreamRuntime,
} from "./gateway-upstream.js";

afterEach(() => {
  vi.useRealTimers();
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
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

const ENDPOINT_ROW = {
  endpoint: {
    provider: "probe",
    model: "m",
    credential_key: ["probe", "u"],
    protocol: "openai",
    base_url: "http://127.0.0.1:9",
    concurrency: 1,
    supports_vision: false,
  },
  // ⚠️ direct:true 是「直连真实模型」判据（整条链都是 direct 条目）。
  // 没有它，链会被认成逻辑模型 → 429 走「换成员」分支而非「同端点重试」。
  direct: true,
};

function makeRuntime(over: { policies?: string; rateLimitRetries?: number } = {}) {
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => [ENDPOINT_ROW] as never,
    directChain: () => [ENDPOINT_ROW] as never,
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
    // 2026-12-17 用户定案「移除 429 同端点重试上限,跟随最大重试次数」:
    // `rate_limit_max_retries` 设置项与 `rateLimitMaxSameEndpointRetries` 字段已删,
    // 429 同端点重试上限 = 通用 `attempt < maxAttempts`(下方 retryPolicy 的 maxAttempts 决定)。
    // `over.rateLimitRetries` 保留为对 maxAttempts 的别名,让既有用例语义不变。
    failoverLimits: () => ({ ...DEFAULT_FAILOVER_LIMITS }),
    // 不设总预算：让「客户端取消」成为唯一打断因素。
    requestTimeoutMs: () => 0,
    providerRetryPolicies: () => (over.policies ? parseProviderRetryPolicies(over.policies) : []),
    retryPolicy: () =>
      new RetryPolicy({
        maxAttempts: 1 + (over.rateLimitRetries ?? 1),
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

/** 一个 429（rate_limit，可重试，同端点退避）。 */
function rateLimit429(): Response {
  return new Response(JSON.stringify({ error: { message: "rpm exhausted" } }), {
    status: 429,
    headers: { "content-type": "application/json" },
  });
}

describe("sleepMs 可被 abort 打断（P0-1）", () => {
  it("已 abort 的 signal: sleepMs(1000) 立即 resolve（不睡满）", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    ac.abort();
    let done = false;
    void sleepMs(1000, ac.signal).then(() => {
      done = true;
    });
    // 只推进 0ms：若实现没有响应已 abort 的 signal，这里还是 false。
    await Promise.resolve();
    expect(done).toBe(true);
  });

  it("等待中被 abort: sleepMs(60_000) 立刻 resolve，不等满", async () => {
    vi.useFakeTimers();
    const ac = new AbortController();
    let resolvedAt = -1;
    const p = sleepMs(60_000, ac.signal).then(() => {
      resolvedAt = Date.now();
    });
    await vi.advanceTimersByTimeAsync(1_000);
    expect(resolvedAt).toBe(-1);
    ac.abort();
    await p;
    expect(resolvedAt).toBeGreaterThan(0);
  });
});

describe("客户端取消后不再发上游请求（P0-1 网关侧）", () => {
  it("429 重试等待中客户端取消 ⇒ 不发起第二次上游请求", async () => {
    vi.useFakeTimers();
    const { runtime, router } = makeRuntime();
    const ac = new AbortController();
    const fetchMock = vi.fn(async () => rateLimit429());
    vi.stubGlobal("fetch", fetchMock);

    const resolve = buildResolveUpstream(runtime);
    const consume = (async () => {
      for await (const _ of resolve("m")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "m",
        stream: true,
        clientSignal: ac.signal,
      })) {
        /* 永不 yield：上游 429 */
      }
    })().catch(() => {});

    // 第一次 429 → 进入 sleepMs(delayS*1000)。
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // 客户端取消 → sleepMs 立刻 resolve → 复查 abort → 不再重试。
    ac.abort();
    await consume;
    expect(fetchMock).toHaveBeenCalledTimes(1);
    // 租约已归还（没在等 600s TTL）。
    expect(router.snapshot().inflightTotal).toBe(0);
  });

  it("规则冷却 N 秒 + 429 同端点重试等待 N 秒 ⇒ 重试时端点仍可用（不 all_busy）", async () => {
    vi.useFakeTimers();
    // 规则：probe 的 rate_limit 429 ⇒ retry:true + cooldown 8 秒。
    // 网关把「同一份 N 秒」既当冷却（router.finish）又当重试等待（delayS）。
    const { runtime, router } = makeRuntime({
      policies: JSON.stringify([
        {
          provider: "probe",
          rules: [{ match: { status: 429 }, action: { retry: true, cooldown: 8 } }],
        },
      ]),
    });
    const ac = new AbortController();
    const fetchMock = vi.fn(async () => rateLimit429());
    vi.stubGlobal("fetch", fetchMock);

    const resolve = buildResolveUpstream(runtime);
    const consume = (async () => {
      for await (const _ of resolve("m")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "m",
        stream: true,
        clientSignal: ac.signal,
      })) {
        /* 永不 yield */
      }
    })().catch(() => {});

    // 第一次 429 → 冷却 8s + 睡 8s（同一份秒数）。
    await vi.advanceTimersByTimeAsync(1);
    expect(fetchMock).toHaveBeenCalledTimes(1);

    // 慢慢推进：8s 冷却刚好过期、睡 8s 同步醒来时，下一次 plan 该端点仍可用
    // （直连重试 ignoreCooldown=true，冷却不挡直连自己的下一次尝试）⇒ 发出
    // 第二次请求（而不是 all_busy）。按 500ms 步进模拟真实时钟细粒度。
    for (let i = 0; i < 20; i += 1) await vi.advanceTimersByTimeAsync(500);
    expect(fetchMock).toHaveBeenCalledTimes(2);

    ac.abort();
    await consume;
    expect(router.snapshot().inflightTotal).toBe(0);
  });
});
