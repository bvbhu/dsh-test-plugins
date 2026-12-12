/**
 * 网关 plugin 协议分支测试（用户 m02230 定案「都做」）。
 *
 * 判据：UpstreamRuntime 注入 pluginHooksOf 后，stream()/complete() 两处分支把
 * 请求交给插件 auth.loader().fetch 签名/转发，下游仍按 OpenAI SSE / JSON 解析。
 * 插件 fetch 是假的，不发真实网络（AGENTS.md 测试纪律）。
 */

import { describe, expect, it, vi } from "vitest";
import { chainItemFrom, type ChainItem } from "@as-one/core/src/router/types.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";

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
  provider: "plugin-provider",
  model: "plugin-model",
  credential_key: ["plugin-provider", "user"],
  protocol: "plugin",
  base_url: "http://127.0.0.1:9/v1",
  concurrency: 4,
  supports_vision: false,
};

function makeRuntime(hooks: PluginBridgeHooks, rows: unknown[]) {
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
    pluginHooksOf: (provider) => (provider === "plugin-provider" ? hooks : undefined),
    pluginAccountOf: (provider, secret) => ({ type: "api", key: secret ?? "sk-test-key" }),
    pluginModelMapOf: () => ({ "plugin-model": "upstream-model" }),
  };
  return runtime;
}

function item(model: string): ChainItem {
  return chainItemFrom({ endpoint: { ...ENDPOINT, model }, strategy: "least-busy" });
}

const SSE_ONE = 'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"plugin-model","choices":[{"index":0,"delta":{"role":"assistant","content":"你好"},"finish_reason":null}]}\n\ndata: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"plugin-model","choices":[{"index":0,"delta":{},"finish_reason":"stop"}],"usage":{"prompt_tokens":1,"completion_tokens":2,"total_tokens":3}}\n\ndata: [DONE]\n\n';
const JSON_ONE = JSON.stringify({
  id: "c1",
  object: "chat.completion",
  created: 1,
  model: "plugin-model",
  choices: [{ index: 0, message: { role: "assistant", content: "hello" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 1, completion_tokens: 1, total_tokens: 2 },
});

describe("网关 plugin 协议分支（用户 m02230 都做）", () => {
  it("stream():请求经插件 fetch 签名/转发，响应按 OpenAI SSE 解析", async () => {
    const signedFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const headers = new Headers(init?.headers);
      expect(headers.get("authorization")).toBe("Bearer sk-test-key");
      expect(headers.get("x-plugin-sign")).toBe("signed");
      // 网关流式路径不靠 Accept 头（体里 stream:true 即流式），与普通 openai 分支一致。
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("upstream-model");
      expect(body.stream).toBe(true);
      return new Response(SSE_ONE, { status: 200, headers: { "content-type": "text/event-stream" } });
    });
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({
          baseURL: "http://127.0.0.1:9/v1",
          apiKey: "sk-test-key",
          headers: { "x-plugin-sign": "signed" },
          fetch: signedFetch,
        }),
      },
    };
    const runtime = makeRuntime(hooks, [{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);

    const got: string[] = [];
    for await (const chunk of resolve("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })) {
      got.push((chunk.choices?.[0]?.delta?.content ?? ""));
    }
    expect(got.join("")).toBe("你好");
    expect(signedFetch.mock.calls.length).toBe(1);
  });

  it("complete():非流式 JSON 直读，不经插件 SSE 聚合", async () => {
    const signedFetch = vi.fn(async (_input: RequestInfo | URL, init?: RequestInit) => {
      const body = JSON.parse(String(init?.body));
      expect(body.model).toBe("upstream-model");
      expect(body.stream).toBe(false);
      return new Response(JSON_ONE, { status: 200, headers: { "content-type": "application/json" } });
    });
    const hooks: PluginBridgeHooks = {
      auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1", apiKey: "sk-test-key", fetch: signedFetch }) },
    };
    const runtime = makeRuntime(hooks, [{ endpoint: ENDPOINT }]);
    const resolve = buildResolveUpstream(runtime);

    const data = await resolve("logical-model")!.complete({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: false,
    });
    expect(data.choices[0].message.content).toBe("hello");
    expect(signedFetch.mock.calls.length).toBe(1);
  });

  it("未注入 hooks 的 plugin provider → 明确 BadRequest（配置错误语义）", async () => {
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
    const runtime: UpstreamRuntime = {
      scheduler,
      router,
      vault: memoryVault(),
      registry: {} as UpstreamRuntime["registry"],
    };
    const resolve = buildResolveUpstream(runtime);
    await expect(
      resolve("logical-model")!.complete({ messages: [{ role: "user", content: "hi" }], model: "logical-model", stream: false }),
    ).rejects.toMatchObject({ detail: expect.stringContaining("未加载插件钩子") });
  });
});
