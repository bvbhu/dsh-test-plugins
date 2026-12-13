/**
 * 三种方言的**端到端**回归（任务书 docs/magpie-bridge-gaps-task.md §验证）。
 *
 * 判据：一条 plugin 渠道请求穿过网关（`buildResolveUpstream`）后，
 * ① 打到的 URL 路径符合该方言（chat → /chat/completions、anthropic → /v1/messages、
 *    responses → /responses）；
 * ② 请求体是该方言的形状（chat 是 messages/stream；anthropic 是 messages+system
 *    文本块+max_tokens；responses 是 instructions/input）；
 * ③ 上游 SSE 被正确解析成 OpenAI chunk；
 * ④ **usage 数值不为 0**（缺口 D 的核心：Anthropic 的 usage 在 message_start /
 *    message_delta 事件里，旧的 chunkOf 只认 choices/usage 会算成 0，计费面板失真）；
 * ⑤ 非 2xx 走 **provider 级**错误分类（缺口 E），不是通用 OpenAI 分类。
 *
 * 全部用假 fetch：不发真实网络、不碰真实账号（AGENTS.md 测试纪律）。
 */

import { describe, expect, it } from "vitest";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { ChatCompletionChunk } from "@as-one/core/src/gateway/types.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import type { WireFamily } from "@as-one/core/src/wire/index.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";
import { pluginErrorClassifierOf } from "./plugin-error-classifier.js";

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

function endpointOf(provider: string, model: string) {
  return {
    provider,
    model,
    credential_key: [provider, "user"],
    protocol: "plugin",
    base_url: "http://127.0.0.1:9/v1",
    concurrency: 4,
    supports_vision: false,
  };
}

/** 组一个只含 plugin 钩子的 runtime；family 由参数给，模拟宿主缓存结果。 */
function makeRuntime(opts: {
  provider: string;
  model: string;
  hooks: PluginBridgeHooks;
  family?: WireFamily;
  modelFamily?: WireFamily;
}): UpstreamRuntime {
  const endpoint = endpointOf(opts.provider, opts.model);
  const scheduler = new Scheduler({
    getSetting: () => null,
    setSetting: () => {},
    logicalModelRow: () => null,
    membersOf: () => [],
    endpointChain: () => [{ endpoint }] as never,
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
    pluginHooksOf: (p) => (p === opts.provider ? opts.hooks : undefined),
    pluginAccountOf: () => ({ type: "api", key: "sk-test-key" }),
    pluginFamilyOf: (p) => (p === opts.provider ? opts.family : undefined),
    pluginModelFamilyOf: (p, m) =>
      p === opts.provider && m === opts.model ? opts.modelFamily : undefined,
  };
  return runtime;
}

/** 一次性收集流里的 chunk。 */
/**
 * 一次性收集流里的 chunk。
 *
 * ⚠️ 类型用 `ChatCompletionChunk` 本身（而不是手搓的窄形状）：`choices` 在
 * ChatCompletionChunk 里是**必填**数组、`delta.content` 是 `string | null` ——
 * 手搓窄形状会与真实 chunk 类型不兼容（TS2345）。
 */
async function drain(iter: AsyncIterable<ChatCompletionChunk>): Promise<ChatCompletionChunk[]> {
  const out: ChatCompletionChunk[] = [];
  for await (const c of iter) out.push(c);
  return out;
}

const CHAT_SSE = [
  `data: ${JSON.stringify({
    id: "c1",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta: { role: "assistant", content: "chat-ok" }, finish_reason: null }],
  })}\n\n`,
  `data: ${JSON.stringify({
    id: "c1",
    choices: [{ index: 0, delta: {}, finish_reason: "stop" }],
    usage: { prompt_tokens: 11, completion_tokens: 7, total_tokens: 18 },
  })}\n\n`,
  "data: [DONE]\n\n",
].join("");

const ANTHROPIC_SSE = [
  `data: ${JSON.stringify({
    type: "message_start",
    message: { id: "msg_1", model: "claude-x", usage: { input_tokens: 13, output_tokens: 0 } },
  })}\n\n`,
  `data: ${JSON.stringify({
    type: "content_block_start",
    index: 0,
    content_block: { type: "text", text: "" },
  })}\n\n`,
  `data: ${JSON.stringify({
    type: "content_block_delta",
    index: 0,
    delta: { type: "text_delta", text: "anthropic-ok" },
  })}\n\n`,
  `data: ${JSON.stringify({ type: "content_block_stop", index: 0 })}\n\n`,
  `data: ${JSON.stringify({
    type: "message_delta",
    delta: { stop_reason: "end_turn" },
    usage: { output_tokens: 5 },
  })}\n\n`,
  `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
].join("");

const RESPONSES_SSE = [
  `data: ${JSON.stringify({ type: "response.created", response: { id: "resp_1" } })}\n\n`,
  `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "responses-ok" })}\n\n`,
  `data: ${JSON.stringify({
    type: "response.completed",
    response: { usage: { input_tokens: 17, output_tokens: 9 } },
  })}\n\n`,
].join("");

describe("端到端方言：chat（openai-compatible）", () => {
  it("URL /chat/completions、body 是 messages 形状、SSE 与 usage 正确", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          headers: { "x-plugin-sign": "signed" },
          fetch: async (input, init) => {
            seenUrl = String(input);
            seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return new Response(CHAT_SSE, {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            });
          },
        }),
      },
    };
    const runtime = makeRuntime({ provider: "chat-provider", model: "chat-model", hooks, family: "chat" });
    const chunks = await drain(
      buildResolveUpstream(runtime)("logical")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical",
        stream: true,
      }),
    );

    expect(seenUrl).toBe("http://127.0.0.1:9/v1/chat/completions");
    // chat 形状：messages + stream；不得出现 anthropic 的 max_tokens/system 块。
    expect(seenBody["messages"]).toBeTruthy();
    expect(seenBody["stream"]).toBe(true);
    expect(seenBody).not.toHaveProperty("input");
    expect(seenBody).not.toHaveProperty("instructions");

    expect(chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")).toBe("chat-ok");
    // usage 必须是上游给的真值，不是 0。
    const usage = chunks.map((c) => (c as { usage?: { prompt_tokens?: number } }).usage).find(Boolean);
    expect(usage?.prompt_tokens).toBe(11);
    expect((usage as { completion_tokens?: number }).completion_tokens).toBe(7);
  });
});

describe("端到端方言：anthropic（minimax 类 Messages 渠道）", () => {
  it("URL /v1/messages、body 是 system 文本块 + max_tokens、usage 从 message_start/message_delta 汇总", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          headers: { "anthropic-version": "2023-06-01" },
          fetch: async (input, init) => {
            seenUrl = String(input);
            seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return new Response(ANTHROPIC_SSE, {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            });
          },
        }),
      },
    };
    const runtime = makeRuntime({
      provider: "anthropic-provider",
      model: "claude-model",
      hooks,
      family: "anthropic",
    });
    const chunks = await drain(
      buildResolveUpstream(runtime)("logical")!.stream({
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hi" },
        ],
        model: "logical",
        stream: true,
      }),
    );

    // ① URL：base 已含 /v1 → 只补 /messages（不出现双 v1）。
    expect(seenUrl).toBe("http://127.0.0.1:9/v1/messages");
    // ② body：anthropic 形状（system 是文本块数组、有 max_tokens、没有 stream_options）。
    expect(Array.isArray(seenBody["system"])).toBe(true);
    expect(seenBody["max_tokens"]).toBeGreaterThan(0);
    expect(seenBody).not.toHaveProperty("stream_options");
    expect(seenBody).not.toHaveProperty("instructions");
    // ③ 内容解析。
    expect(chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")).toBe("anthropic-ok");
    // ④ usage：缺口 D 的核心断言 —— input 13 + output 5，绝不是 0。
    const usage = chunks
      .map((c) => (c as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage)
      .find((u) => u !== undefined);
    expect(usage?.prompt_tokens).toBe(13);
    expect(usage?.completion_tokens).toBe(5);
  });
});

describe("端到端方言：responses（AStudio 类）", () => {
  it("URL /responses、body 是 instructions/input、usage 从 response.completed 汇总", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async (input, init) => {
            seenUrl = String(input);
            seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
            return new Response(RESPONSES_SSE, {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            });
          },
        }),
      },
    };
    const runtime = makeRuntime({
      provider: "responses-provider",
      model: "astudio-model",
      hooks,
      family: "responses",
    });
    const chunks = await drain(
      buildResolveUpstream(runtime)("logical")!.stream({
        messages: [
          { role: "system", content: "sys" },
          { role: "user", content: "hi" },
        ],
        model: "logical",
        stream: true,
      }),
    );

    expect(seenUrl).toBe("http://127.0.0.1:9/v1/responses");
    // responses 形状：instructions + input，没有 messages。
    expect(seenBody["instructions"]).toBe("sys");
    expect(Array.isArray(seenBody["input"])).toBe(true);
    expect(seenBody).not.toHaveProperty("messages");

    expect(chunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")).toBe("responses-ok");
    const usage = chunks
      .map((c) => (c as { usage?: { prompt_tokens?: number; completion_tokens?: number } }).usage)
      .find((u) => u !== undefined);
    expect(usage?.prompt_tokens).toBe(17);
    expect(usage?.completion_tokens).toBe(9);
  });
});

describe("逐模型方言覆盖（缺口 B：workbuddy native 段）", () => {
  it("同一 provider 下 Claude 模型走 anthropic、其它模型走 chat", async () => {
    const calls: Array<{ url: string; body: Record<string, unknown> }> = [];
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async (input, init) => {
            calls.push({
              url: String(input),
              body: JSON.parse(String(init?.body)) as Record<string, unknown>,
            });
            const url = String(input);
            // 上游按方言回不同形状的 SSE（模拟 workbuddy 的两条路径）。
            if (url.endsWith("/messages")) {
              return new Response(ANTHROPIC_SSE, {
                status: 200,
                headers: { "content-type": "text/event-stream" },
              });
            }
            return new Response(CHAT_SSE, {
              status: 200,
              headers: { "content-type": "text/event-stream" },
            });
          },
        }),
      },
    };

    // provider 级方言是 chat，只有 claude-model 被逐模型覆盖成 anthropic。
    const claudeRuntime = makeRuntime({
      provider: "workbuddy",
      model: "claude-model",
      hooks,
      family: "chat",
      modelFamily: "anthropic",
    });
    const claudeChunks = await drain(
      buildResolveUpstream(claudeRuntime)("logical")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical",
        stream: true,
      }),
    );
    expect(calls[0]?.url).toBe("http://127.0.0.1:9/v1/messages");
    expect(calls[0]?.body).not.toHaveProperty("stream_options");
    expect(claudeChunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")).toBe("anthropic-ok");

    // 同一 provider 的普通模型：没有逐模型覆盖 → 回落 provider 级 chat。
    const glmRuntime = makeRuntime({
      provider: "workbuddy",
      model: "glm-model",
      hooks,
      family: "chat",
    });
    const glmChunks = await drain(
      buildResolveUpstream(glmRuntime)("logical")!.stream({
        messages: [{ role: "user", content: "hi" }],
        model: "logical",
        stream: true,
      }),
    );
    expect(calls[1]?.url).toBe("http://127.0.0.1:9/v1/chat/completions");
    expect(glmChunks.map((c) => c.choices?.[0]?.delta?.content ?? "").join("")).toBe("chat-ok");
  });
});

describe("provider 级错误分类（缺口 E）", () => {
  /**
   * 用**真实连接器**（workbuddy）造分类器，验证专有码真的被认出来。
   *
   * 为什么用真连接器而不是假分类器：缺口 E 的价值全在「各家专属码」上
   * （11128 渠道校验 / 11140 账号封禁 / 6004+resetAt 限流）。假分类器只能证明
   * 「回调被调用了」，证明不了「workbuddy 的码被认成 auth」。
   *
   * ⚠️ 连接器层错误是 `core/connectors/types.ts` 的 UpstreamError（4 参版），
   * 与网关层（2 参版）不是同一个类：断言要看 kind/httpStatus/retryAfter。
   */
  const workbuddyClassifier = () => pluginErrorClassifierOf("workbuddy");

  it("非 2xx：用 provider 分类器（workbuddy 11140 → auth），不回落通用分类", async () => {
    // ⚠️ 必须是非 2xx：桥的 `if (!response.ok)` 只在非 2xx 走分类器。
    // 200 + code 是另一条路径，由下一个用例专门覆盖。
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async () =>
            new Response(JSON.stringify({ code: 11140, msg: "account banned" }), {
              status: 403,
              headers: { "content-type": "application/json" },
            }),
        }),
      },
    };
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const pluginFetch = createPluginFetch({
      hooks,
      account: { type: "api", key: "sk-test-key" },
      family: "chat",
      classifyError: workbuddyClassifier(),
    });
    const err = await pluginFetch("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    // workbuddy 的 11140 = 账号封禁 → 连接器层 kind 必须是 "auth"。
    expect((err as { kind: string }).kind).toBe("auth");
    // 专有语义在 message 里（连接器自己写的文案，含 code）。
    expect((err as { message: string }).message).toContain("11140");
  });

  it("非 2xx（429 + code 6004）：provider 分类器给出 rate_limit，且 resetAt 语义没丢", async () => {
    // workbuddy 的额度耗尽：HTTP 429 + body.code 6004 + body.resetAt（结构化重置时刻）。
    // 连接器把 resetAt 换算成 retryAfter 秒（core/connectors/workbuddy.ts:587-613），
    // 冷却按它算 —— 这是「专有语义」的硬指标：走通用分类就会只剩一个笼统的 rate_limit。
    const resetAt = Math.floor(Date.now() / 1000) + 3600;
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async () =>
            new Response(JSON.stringify({ code: 6004, msg: "frequency limit", resetAt }), {
              status: 429,
              headers: { "content-type": "application/json" },
            }),
        }),
      },
    };
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const pluginFetch = createPluginFetch({
      hooks,
      account: { type: "api", key: "sk-test-key" },
      family: "chat",
      classifyError: workbuddyClassifier(),
    });
    const err = await pluginFetch("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    // 连接器层 kind：限流（不是 auth，也不是「无内容」502）。
    expect((err as { kind: string }).kind).toBe("rate_limit");
    // ⚠️ **resetAt 语义没丢**：连接器把 epoch 秒换算成「还有多少秒」落到 retryAfter。
    const retryAfter = (err as { retryAfter?: number }).retryAfter;
    expect(typeof retryAfter).toBe("number");
    expect(retryAfter as number).toBeGreaterThan(3500);
    expect(retryAfter as number).toBeLessThanOrEqual(3600);
    // 上游原件逐字透传（用户 m36329）：raw 带原始 code 与 resetAt。
    const raw = (err as { raw?: { json?: { code?: number; resetAt?: number } } }).raw;
    expect(raw?.json?.code).toBe(6004);
    expect(raw?.json?.resetAt).toBe(resetAt);
  });

  it("2xx + body.code（11140）：仍按 provider 分类器抛出 auth，不降级成「无内容 502」", async () => {
    // workbuddy 的 11128/11140 现实里以 HTTP 200 + body.code 返回（参考实现
    // core/connectors/openai-compat.ts:347-368「HTTP 200 + 非零 code = 拒绝」）。
    // 不修这条的话：body 没有 choices → 聚合出空 completion → 报「上游 200 但
    // 未返回任何内容(502)」，auth 语义丢失、冷却/熔断判据失真 —— 正是缺口 E 要消灭的。
    //
    // ⚠️ workbuddy 连接器对 11140/11128 是**按 code 优先**识别的（与 HTTP 状态
    // 无关，core/connectors/workbuddy.ts:498-519），所以 200 + 11140 也判 auth。
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async () =>
            new Response(JSON.stringify({ code: 11140, msg: "account banned" }), {
              status: 200,
              headers: { "content-type": "application/json" },
            }),
        }),
      },
    };
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const pluginFetch = createPluginFetch({
      hooks,
      account: { type: "api", key: "sk-test-key" },
      family: "chat",
      classifyError: workbuddyClassifier(),
    });
    const err = await pluginFetch("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    }).then(
      () => null,
      (e: unknown) => e,
    );
    expect(err).not.toBeNull();
    // 11140 = 账号封禁 → 必须是 auth（不是 upstream/502）。
    expect((err as { kind: string }).kind).toBe("auth");
    // 专有文案没丢：连接器写的「code 11140」在 message 里。
    expect((err as { message: string }).message).toContain("11140");
    // 上游原件逐字透传（用户 m36329）。
    const raw = (err as { raw?: { json?: { code?: number } } }).raw;
    expect(raw?.json?.code).toBe(11140);
  });

  it("2xx 且 body 正常（有 choices）→ 照常返回，绝不被误判成错误", async () => {
    // 窄判据的反向保护：正常答复不能被 200+code 检测误伤。
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async () =>
            new Response(
              JSON.stringify({
                id: "c1",
                object: "chat.completion",
                choices: [{ index: 0, message: { role: "assistant", content: "ok" } }],
                usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
              }),
              { status: 200, headers: { "content-type": "application/json" } },
            ),
        }),
      },
    };
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const pluginFetch = createPluginFetch({
      hooks,
      account: { type: "api", key: "sk-test-key" },
      family: "chat",
      // 分类器即使被调用也会说「这是错误」—— 但正常 200 不该调它。
      classifyError: () => {
        throw new Error("should not be consulted for a healthy 200");
      },
    });
    const res = await pluginFetch("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    });
    expect(res.status).toBe(200);
    const body = (await res.json()) as { choices: unknown[] };
    expect(body.choices).toHaveLength(1);
  });

  it("分类器抛错时回落通用分类（分类坏了不能变成渠道故障）", async () => {
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          fetch: async () =>
            new Response(JSON.stringify({ error: { message: "rate limited" } }), {
              status: 429,
              headers: { "content-type": "application/json", "retry-after": "30" },
            }),
        }),
      },
    };
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const pluginFetch = createPluginFetch({
      hooks,
      account: { type: "api", key: "sk-test-key" },
      classifyError: () => {
        throw new Error("classifier broken");
      },
    });
    const err = await pluginFetch("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    }).then(
      () => null,
      (e: unknown) => e,
    );
    // 通用分类（连接器层 kind）：429 → rate_limit，且读得到 Retry-After 头。
    expect((err as { kind: string }).kind).toBe("rate_limit");
    expect((err as { retryAfter?: number }).retryAfter).toBe(30);
  });
});

