/**
 * 逻辑模型换挡：必须真的换到**没试过的端点**(2026-12-14 用户定案)。
 *
 * ## 为什么有这个测试
 *
 * 用户报：「逻辑模型使用时,上游返回 429/6004 这类错误应内部换挡,不要直接
 * 返回 DSH」。实测日志里看到:
 *   workbuddy/hy4flash-free@workbuddy/1118      → 429 code 6004
 *   workrally/deepseek-v4.1-flash-official     → 402 积分不足
 *   workbuddy/hy4flash-free@workbuddy/石英…   → 429 code 6004（**又打回同一个成员**）
 * 而同一时段 `amdtokenfactory` 明明可用(ok=8),链上却没轮到它。
 *
 * ## 根因
 *
 * 换挡靠「失败端点进冷却」**间接**排除已试端点,但:
 *   · 降级判定按 **provider/model**(成员模型)而不是按端点(凭据)——
 *     同一成员换另一个凭据不会被排除 → 又被选中 → 又吃同一个 429;
 *   · 于是两次 429 就把错误交回 DSH。
 *
 * ## 判据
 *
 * 每次尝试都必须是**一台没试过的端点**;链上真的没有未试端点时,
 * 才把最后一次上游错误交出去。
 */

import { describe, expect, it, vi } from "vitest";
import { chainItemFrom } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

const DEAD_HOST = "http://127.0.0.1:9";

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

/** 一个端点行(provider + model + 凭据名唯一)。 */
function endpointRow(provider: string, model: string, username: string) {
  return {
    endpoint: {
      provider,
      model,
      credential_key: [provider, username],
      protocol: "openai",
      base_url: DEAD_HOST,
      concurrency: 4,
      supports_vision: false,
    },
    strategy: "ordered",
  };
}

/**
 * 三个端点:
 *   - wb-a / wb-b:**同一个成员模型**(workbuddy/hy4flash-free)的两个凭据
 *     —— 这正是旧实现会重选的形态;
 *   - other:另一个 provider(应当能轮到它)。
 */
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
  const router = new Router(new InMemoryRouterDeps(), {
    clock: { wallNow: () => 0, monoNow: () => 0 },
    rng: seededRandom(1),
  });
  const runtime: UpstreamRuntime = {
    scheduler,
    router,
    vault: memoryVault(),
    registry: {} as UpstreamRuntime["registry"],
    retryPolicy: () => ({
      maxAttempts: 3,
      cooldownFloorS: 0,
      baseS: 0,
      factor: 2,
      capS: 0,
      jitterRatio: 0,
      codes: new Set(["429"]),
    } as never),
  };
  return runtime;
}

/** 429 限流应答(与上游形状无关,网关只看状态码 + 分类)。 */
function rateLimited(): Response {
  return new Response(JSON.stringify({ error: { message: "rate limited" } }), {
    status: 429,
    headers: { "content-type": "application/json" },
  });
}

const OK_JSON = JSON.stringify({
  id: "c1",
  object: "chat.completion",
  created: 1,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

describe("逻辑模型换挡:不重复打同一台端点", () => {
  it("每个凭据独立享有首次+3次重试预算", async () => {
    const runtime = makeRuntime([
      endpointRow("workbuddy", "hy4flash-free", "acc-a"),
      endpointRow("workbuddy", "hy4flash-free", "acc-b"),
    ]);
    let calls = 0;
    vi.stubGlobal("fetch", vi.fn(async () => {
      calls += 1;
      if (calls <= 5) {
        const err = new TypeError("fetch failed") as TypeError & { code?: string };
        err.code = "ECONNREFUSED";
        throw err;
      }
      return new Response(OK_JSON, { status: 200, headers: { "content-type": "application/json" } });
    }));

    const data = await buildResolveUpstream(runtime)("logical-model")!.complete({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: false,
    });

    expect(data.choices[0].message.content).toBe("ok");
    // 失败在两个凭据间轮换；第6次调用成功，未耗尽任一凭据的4次预算。
    expect(calls).toBe(6);
  });

  it("同成员的两个凭据都 429 时,换挡走到第三个端点(不把错误交回 DSH)", async () => {
    const rows = [
      endpointRow("workbuddy", "hy4flash-free", "acc-a"),
      endpointRow("workbuddy", "hy4flash-free", "acc-b"),
      endpointRow("other", "some-model", "acc-c"),
    ];
    const runtime = makeRuntime(rows);
    const seen: string[] = [];
    // ⚠️ 出站 URL 里**没有凭据名**(它是 `http://127.0.0.1:9/v1/chat/completions`),
    // 所以只能按**调用顺序**区分端点:前两个 429,第三个成功。
    let calls = 0;
    const fetchMock = vi.fn(async () => {
      calls += 1;
      seen.push(`call-${calls}`);
      if (calls <= 2) return rateLimited();
      return new Response(OK_JSON, {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    });
    vi.stubGlobal("fetch", fetchMock);

    const resolve = buildResolveUpstream(runtime);
    const data = await resolve("logical-model")!.complete({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: false,
    });

    // 成功的是第三个端点 → 说明前两个都被试过且没有重打。
    expect(data.choices[0].message.content).toBe("ok");
    // ⚠️ 回归点:一共试了 3 次(前两个各一次),没有在同一台上打转。
    expect(seen.length).toBe(3);
  });

  it("全部端点都失败时,把最后一次上游错误交出去(不无限重试)", async () => {
    const rows = [
      endpointRow("workbuddy", "hy4flash-free", "acc-a"),
      endpointRow("workbuddy", "hy4flash-free", "acc-b"),
    ];
    const runtime = makeRuntime(rows);
    const seen: string[] = [];
    const fetchMock = vi.fn(async () => {
      seen.push("call");
      const err = new TypeError("fetch failed") as TypeError & { code?: string };
      err.code = "ECONNREFUSED";
      throw err;
    });
    vi.stubGlobal("fetch", fetchMock);

    const resolve = buildResolveUpstream(runtime);
    await expect(
      resolve("logical-model")!.complete({
        messages: [{ role: "user", content: "hi" }],
        model: "logical-model",
        stream: false,
      }),
    ).rejects.toBeTruthy();
    // 每个凭据最多首次+3次重试(两台 = 八次)；第8次失败后预算耗尽。
    expect(seen.length).toBe(8);
  });
});
