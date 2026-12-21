/**
 * plugin-bridge 回归测试（用户定案：复杂签名渠道优先复用插件 fetch）。
 *
 * 判据：假插件导出 async 函数 → auth.loader 返回带签名 fetch → as-one
 * Upstream.stream() 能把请求转发给插件 fetch，并把插件返回的 SSE 还原成
 * ChatCompletionChunk；complete() 对非流式 JSON 与原样 SSE 都要能吃。
 * 测试不联网：所有 fetch 都是假的。
 */

import { describe, expect, it } from "vitest";
import {
  createPluginFetch,
  createPluginUpstream,
  loadPluginAuth,
  pluginChatUrl,
  pluginUrlOf,
  pluginRequestBody,
  pluginConfigApiBaseOf,
  resolveHooks,
  type PluginBridgeHooks,
} from "./plugin-bridge.js";
import type { ChatCompletionChunk, UpstreamRequest } from "../gateway/types.js";

const fakeRequest: UpstreamRequest = {
  model: "demo-model",
  messages: [{ role: "user", content: "hi" }],
  stream: true,
};

const fakeHooks: PluginBridgeHooks = {
  auth: {
    loader: async (getAuth, provider) => {
      const account = await getAuth();
      expect(provider?.tag).toBe("from-provider");
      return {
        baseURL: "https://plugin.example/v1/",
        apiKey: "dummy-key",
        headers: { "x-plugin-sign": `signed:${account.apiKey ?? ""}` },
        fetch: async (input, init) => {
          const url = String(input);
          const h = new Headers(init?.headers);
          expect(url).toBe("https://plugin.example/v1/chat/completions");
          expect(h.get("authorization")).toBe("Bearer dummy-key");
          expect(h.get("x-plugin-sign")).toBe("signed:acct-key");
          expect(h.get("accept")).toBe("text/event-stream");
          const body = JSON.parse(String(init?.body)) as Record<string, unknown>;
          expect(body).toEqual({
            model: "upstream-model",
            messages: [{ role: "user", content: "hi" }],
            stream: true,
          });
          return new Response(
            [
              `data: ${JSON.stringify({
                id: "chunk-1",
                created: 1700000000,
                model: "upstream-model",
                choices: [{ index: 0, delta: { role: "assistant", content: "你" }, finish_reason: null }],
              })}\n\n`,
              `data: ${JSON.stringify({
                id: "chunk-2",
                choices: [{ index: 0, delta: { content: "好" }, finish_reason: "stop" }],
                usage: { prompt_tokens: 1, completion_tokens: 2 },
              })}\n\n`,
              "data: [DONE]\n\n",
            ].join(""),
            { status: 200, headers: { "content-type": "text/event-stream" } },
          );
        },
      };
    },
  },
};

describe("resolveHooks", () => {
  it("导出 async 工厂时直接解析出 hooks", async () => {
    const hooks = await resolveHooks(async () => fakeHooks);
    expect(typeof hooks.auth?.loader).toBe("function");
  });

  it("导出 default 工厂时也能解析", async () => {
    const hooks = await resolveHooks({ default: async () => fakeHooks });
    expect(typeof hooks.auth?.loader).toBe("function");
  });

  it("导出对象且自带 auth 时按对象使用", async () => {
    const hooks = await resolveHooks(fakeHooks);
    expect(typeof hooks.auth?.loader).toBe("function");
  });

  it("具名函数导出仍是插件工厂（向后兼容）", async () => {
    const hooks = await resolveHooks({ createPlugin: async () => fakeHooks });
    expect(typeof hooks.auth?.loader).toBe("function");
  });

  it("page 插件的 server 根本不会被调用（2026-12-14 修：不再起服务）", async () => {
    // magpie 里顶层 `server` 是 **page 插件的 HTTP 服务宿主**（host.js:1830-1835,
    // 1866-1868）：调用它会在调用那一刻就监听端口，事后丢弃返回值也已经在进程里
    // 起过服务，且 close 句柄被丢掉。as-one 不做 page 插件宿主（docs §6 第 1 条），
    // 所以顶层 `server` 根本不进候选。
    let serverCalls = 0;
    const pageServer = () => {
      serverCalls += 1;
      return { fetch: async () => new Response(""), close: () => {} };
    };
    const hooks = await resolveHooks({
      server: pageServer,
      createPlugin: async () => fakeHooks,
    });
    // 关键断言：server 一次都没被调，拿到的是 createPlugin 的钩子。
    expect(serverCalls).toBe(0);
    expect(typeof hooks.auth?.loader).toBe("function");
    expect(hooks).toBe(fakeHooks);
  });

  it("只有 page 形状的 server 导出 → 明确报缺钩子（不静默接受）", async () => {
    let serverCalls = 0;
    const pageServer = () => {
      serverCalls += 1;
      return { fetch: async () => new Response(""), close: () => {} };
    };
    await expect(resolveHooks({ server: pageServer })).rejects.toThrow(
      /没有返回|既不是函数/,
    );
    expect(serverCalls).toBe(0);
  });

  it("provider 形状的 server 被采纳（magpie-workrally: export default {id, server}）", async () => {
    // 真机实测形态：默认导出是对象，工厂在 default.server 上。
    const providerHooks = { config: () => {}, auth: { loader: async () => ({}) }, provider: { id: "x" } };
    const mod = { default: { id: "workrally", server: () => providerHooks } };
    expect(await resolveHooks(mod)).toBe(providerHooks);
  });

  it("具名导出对象里的 server 也被当插件（magpie 规则）", async () => {
    // magpie 把 `{server}` 形状的具名导出对象也算插件入口（host.js:1764-1781）。
    const providerHooks = { config: () => {}, provider: { id: "x" } };
    const mod = { workrally: { id: "workrally", server: () => providerHooks } };
    expect(await resolveHooks(mod)).toBe(providerHooks);
  });

  it("default.server 返回 page 形状时 close 会被调用（不留泄漏的宿主）", async () => {
    // default.server 是 provider 工厂的位置，但插件也可能在这里返回 page 宿主；
    // 这种情况下服务已经起了，必须当场关掉，不能丢 close 句柄。
    let closed = 0;
    const mod = {
      default: {
        id: "pagey",
        server: () => ({ fetch: async () => new Response(""), close: () => { closed += 1; } }),
      },
    };
    await expect(resolveHooks(mod)).rejects.toThrow(/没有返回|既不是函数/);
    expect(closed).toBe(1);
  });

  it("顶层 server 抛错也不会冒出来（它压根不被调用）", async () => {
    // 旧实现会调用顶层 server，于是它的异常被当成「插件加载失败」上抛。
    // 现在顶层 server 不进候选，所以异常不该出现，报的是「找不到钩子」。
    const poisoned = () => {
      throw new Error("server 内部炸了");
    };
    await expect(resolveHooks({ server: poisoned })).rejects.toThrow(/既不是函数|没有返回/);
    await expect(resolveHooks({ server: poisoned })).rejects.not.toThrow(/server 内部炸了/);
  });

  it("只返回 provider/config 的插件也能解析（magpie 具名导出规则）", async () => {
    const configHooks = { config: () => {}, provider: { id: "x", models: {} } };
    expect(await resolveHooks(async () => configHooks)).toBe(configHooks);
    expect(await resolveHooks({ named: async () => ({ config: () => {} }) })).toHaveProperty("config");
  });
});

describe("pluginRequestBody", () => {
  it("模型映射支持函数，且不把内部字段带进 body", () => {
    const body = pluginRequestBody(
      {
        ...fakeRequest,
        max_tokens: 64,
        top_p: 0.7,
        reasoning_effort: "low",
        prompt_cache_key: "secret-internal",
        minInputTokens: 12345,
        extra: { session_id: "internal", temperature_override: 0.1 },
      },
      () => "mapped",
    );
    expect(body).toEqual({
      model: "mapped",
      messages: fakeRequest.messages,
      stream: true,
      max_tokens: 64,
      top_p: 0.7,
      reasoning_effort: "low",
      temperature_override: 0.1,
    });
    expect(JSON.stringify(body)).not.toContain("secret-internal");
    expect(JSON.stringify(body)).not.toContain("session_id");
  });
});

describe("pluginChatUrl", () => {
  it("补齐 /chat/completions，兼容末尾斜杠和已完整的 URL", () => {
    expect(pluginChatUrl("https://x/v1/")).toBe("https://x/v1/chat/completions");
    expect(pluginChatUrl("https://x/v1/chat/completions")).toBe("https://x/v1/chat/completions");
    expect(pluginChatUrl("")).toBe("/chat/completions");
  });
});

describe("pluginUrlOf（方言分派）", () => {
  it("按 family 拼 magpie pathOf 对应的端点，chat 封装与旧行为逐字一致", () => {
    expect(pluginUrlOf("https://x/v1/", "chat")).toBe("https://x/v1/chat/completions");
    expect(pluginUrlOf("https://x/v1", "responses")).toBe("https://x/v1/responses");
    expect(pluginUrlOf("https://x/v1/", "anthropic")).toBe("https://x/v1/messages");
    // 已是对应家庭的完整端点时不重复追加。
    expect(pluginUrlOf("https://x/v1/responses", "responses")).toBe("https://x/v1/responses");
    expect(pluginChatUrl("https://x/v1/")).toBe("https://x/v1/chat/completions");
  });

  it("plugin config 的 api.url 已是完整端点时不重复拼后缀（2026-12-21 task-57）", () => {
    // workbuddy-ai 的 api.url 是 <endpoint>/v2（不含 /chat/completions）——
    // 桥补后缀后得到完整端点；若插件把完整端点直接写进 api.url，再拼就重复了。
    expect(pluginUrlOf("https://www.workbuddy.ai/v2/chat/completions", "chat"))
      .toBe("https://www.workbuddy.ai/v2/chat/completions");
    expect(pluginUrlOf("https://www.workbuddy.ai/v1/messages", "anthropic"))
      .toBe("https://www.workbuddy.ai/v1/messages");
    expect(pluginUrlOf("https://x/v1/responses", "responses"))
      .toBe("https://x/v1/responses");
  });
});

describe("pluginConfigApiBaseOf（loader.baseURL 为空时回退模型/provider api，2026-12-21 task-57）", () => {
  const workbuddyHooks: PluginBridgeHooks = {
    config(cfg: Record<string, unknown>) {
      const providers = (cfg["provider"] ??= {}) as Record<string, unknown>;
      providers["workbuddy-ai"] = {
        name: "WorkBuddy AI",
        npm: "@ai-sdk/openai-compatible",
        api: "https://www.workbuddy.ai/v2",
        models: {
          "deepseek-v4.1-flash": { name: "Deepseek-V4.1-Flash" },
          "claude-sonnet-4-5": {
            name: "Claude Sonnet 4.5",
            // OpenCode/magpie 的 config model 把 Messages 端点写在 provider.api。
            provider: { npm: "@ai-sdk/anthropic", api: "https://www.workbuddy.ai/v1" },
          },
        },
      };
    },
  };

  it("模型级 api.url 优先于 provider 级（原生/Claude 走 Messages）", async () => {
    expect(await pluginConfigApiBaseOf(workbuddyHooks, "workbuddy-ai", "claude-sonnet-4-5"))
      .toBe("https://www.workbuddy.ai/v1");
  });

  it("模型没有声明 api 时回落到 provider 级 api（chat 模型走 /v2）", async () => {
    expect(await pluginConfigApiBaseOf(workbuddyHooks, "workbuddy-ai", "deepseek-v4.1-flash"))
      .toBe("https://www.workbuddy.ai/v2");
  });

  it("兼容 api.url 对象形状（provider.models 的 live catalogue 条目）", async () => {
    const hooks: PluginBridgeHooks = {
      config(cfg: Record<string, unknown>) {
        const providers = (cfg["provider"] ??= {}) as Record<string, unknown>;
        providers["demo"] = {
          api: "https://demo.example/v2",
          models: {
            "m1": { api: { id: "m1", url: "https://other.example/v2", npm: "@ai-sdk/openai-compatible" } },
          },
        };
      },
    };
    expect(await pluginConfigApiBaseOf(hooks, "demo", "m1")).toBe("https://other.example/v2");
  });

  it("config 钩子抛错/缺位/坏数据一律返回 undefined（不阻断请求）", async () => {
    const throwing: PluginBridgeHooks = {
      config() { throw new Error("插件 config 坏了"); },
    };
    expect(await pluginConfigApiBaseOf(throwing, "p", "m")).toBeUndefined();
    expect(await pluginConfigApiBaseOf({}, "p", "m")).toBeUndefined();
    expect(await pluginConfigApiBaseOf(workbuddyHooks, "unknown-provider", "m")).toBeUndefined();
  });
});

describe("createPluginFetch 的端点回退（2026-12-21 task-57：修 Failed to parse URL）", () => {
  it("loader.baseURL 为空时按模型 api.url 发到绝对地址，不再拼相对 /chat/completions", async () => {
    const seen: { url?: string; body?: Record<string, unknown> } = {};
    const hooks: PluginBridgeHooks = {
      config(cfg: Record<string, unknown>) {
        const providers = (cfg["provider"] ??= {}) as Record<string, unknown>;
        providers["workbuddy-ai"] = {
          api: "https://www.workbuddy.ai/v2",
          models: {
            "deepseek-v4.1-flash": {},
            "claude-sonnet-4-5": { provider: { api: "https://www.workbuddy.ai/v1" } },
          },
        };
      },
      auth: {
        // 与 vendor 插件同款：故意返回空 baseURL，端点只在模型 api 上。
        loader: async () => ({
          baseURL: "",
          fetch: async (input, _init) => {
            seen.url = String(input);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          },
        }),
      },
    };
    const fetchFn = createPluginFetch({
      hooks,
      account: { type: "oauth" },
      providerId: "workbuddy-ai",
      family: "chat",
    });
    await fetchFn("", {
      method: "POST",
      body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [], stream: false }),
    });
    expect(seen.url).toBe("https://www.workbuddy.ai/v2/chat/completions");
    expect(seen.url?.startsWith("/")).toBe(false);

    // 原生模型：同一 hooks、不同模型 → 走 Messages 端点（family 由网关按 npm 注入）。
    const nativeFetch = createPluginFetch({
      hooks,
      account: { type: "oauth" },
      providerId: "workbuddy-ai",
      family: "anthropic",
    });
    await nativeFetch("", {
      method: "POST",
      body: JSON.stringify({ model: "claude-sonnet-4-5", messages: [], stream: false }),
    });
    expect(seen.url).toBe("https://www.workbuddy.ai/v1/messages");
  });

  it("loader.baseURL 非空时仍优先用它，不读模型 api（旧行为逐字一致）", async () => {
    let seenUrl = "";
    const hooks: PluginBridgeHooks = {
      config(cfg: Record<string, unknown>) {
        const providers = (cfg["provider"] ??= {}) as Record<string, unknown>;
        providers["demo"] = { api: "https://should-not.example/v2" };
      },
      auth: {
        loader: async () => ({
          baseURL: "https://loader.example/v1",
          fetch: async (input) => { seenUrl = String(input); return new Response("{}", { status: 200 }); },
        }),
      },
    };
    const fetchFn = createPluginFetch({ hooks, account: {}, providerId: "demo", family: "chat" });
    await fetchFn("", { method: "POST", body: JSON.stringify({ model: "m", messages: [], stream: false }) });
    expect(seenUrl).toBe("https://loader.example/v1/chat/completions");
  });
});

describe("family 缺省 = chat（重点回归：改动前行为逐字一致）", () => {
  it("不给 family 时 URL/body/headers 与旧实现完全相同，且不碰 wire 编码器", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    let seenHeaders: Record<string, string> = {};
    const upstream = createPluginUpstream({
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: "https://x/v1/",
            apiKey: "k",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenHeaders = Object.fromEntries(new Headers(init?.headers).entries());
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                `data: ${JSON.stringify({ id: "c", choices: [{ index: 0, delta: { content: "x" }, finish_reason: "stop" }] })}\n\ndata: [DONE]\n\n`,
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: {},
    });
    for await (const _ of upstream.stream(fakeRequest)) void _;
    // 旧口径：chat completions 路径 + 原白名单 body（messages/stream 原样，无 instructions/input）。
    expect(seenUrl).toBe("https://x/v1/chat/completions");
    expect(seenBody).toEqual({ model: "demo-model", messages: fakeRequest.messages, stream: true });
    expect(seenBody).not.toHaveProperty("instructions");
    expect(seenBody).not.toHaveProperty("input");
    expect(seenBody).not.toHaveProperty("max_tokens");
    expect(seenHeaders["content-type"]).toBe("application/json");
  });
});

describe("createPluginUpstream 的方言分派", () => {
  it("anthropic：走 /v1/messages、复用 wire 编码器与 SSE 翻译器", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const upstream = createPluginUpstream({
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: "https://x/v1",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                [
                  `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1, output_tokens: 0 } } })}\n\n`,
                  `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你好" } })}\n\n`,
                  `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 2 } })}\n\n`,
                  `data: ${JSON.stringify({ type: "message_stop" })}\n\n`,
                ].join(""),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: {},
      family: "anthropic",
    });
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(fakeRequest)) chunks.push(c);
    expect(seenUrl).toBe("https://x/v1/messages");
    expect(seenBody).toMatchObject({ model: "demo-model", stream: true, max_tokens: 4096 });
    expect(seenBody).not.toHaveProperty("reasoning_effort");
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("你好");
  });

  it("responses：走 /responses、body 为 instructions/input 形状，SSE 用 responses 翻译", async () => {
    let seenUrl = "";
    let seenBody: Record<string, unknown> = {};
    const upstream = createPluginUpstream({
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: "https://x/v1",
            fetch: async (input, init) => {
              seenUrl = String(input);
              seenBody = JSON.parse(String(init?.body)) as Record<string, unknown>;
              return new Response(
                [
                  `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "ok" })}\n\n`,
                  `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1, total_tokens: 2 } } })}\n\n`,
                ].join(""),
                { status: 200, headers: { "content-type": "text/event-stream" } },
              );
            },
          }),
        },
      },
      account: {},
      family: "responses",
    });
    const chunks: ChatCompletionChunk[] = [];
    for await (const c of upstream.stream(fakeRequest)) chunks.push(c);
    expect(seenUrl).toBe("https://x/v1/responses");
    expect(seenBody).toMatchObject({ model: "demo-model", stream: true });
    expect(seenBody).not.toHaveProperty("messages");
    expect(chunks.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("ok");
  });
});

describe("loadPluginAuth", () => {
  it("loader 未写 apiKey 时用 api 型账号的 key 兜底", async () => {
    const hooks: PluginBridgeHooks = {
      auth: {
        loader: async (getAuth) => {
          const a = await getAuth();
          return { apiKey: a.key };
        },
      },
    };
    const opts = await loadPluginAuth(hooks, { type: "api", key: "k-123" });
    expect(opts.apiKey).toBe("k-123");
  });

  it("缺少 auth.loader 时抛认证类 UpstreamError", async () => {
    await expect(loadPluginAuth({}, {})).rejects.toMatchObject({
      name: "UpstreamError",
      kind: "auth",
      httpStatus: 401,
    });
  });
});

describe("createPluginUpstream", () => {
  it("把请求委托给插件 fetch，并把 SSE 转成 chunk 流", async () => {
    const upstream = createPluginUpstream({
      hooks: fakeHooks,
      account: { apiKey: "acct-key" },
      provider: { tag: "from-provider" },
      modelMap: { "demo-model": "upstream-model" },
    });
    const chunks: ChatCompletionChunk[] = [];
    for await (const chunk of upstream.stream(fakeRequest)) chunks.push(chunk);
    expect(chunks).toHaveLength(2);
    expect(chunks[0]?.choices[0]?.delta.content).toBe("你");
    expect(chunks[1]?.choices[0]?.delta.content).toBe("好");
    expect(chunks[1]?.choices[0]?.finish_reason).toBe("stop");
    expect(chunks[1]?.usage).toEqual({ prompt_tokens: 1, completion_tokens: 2, total_tokens: 3 });
  });

  it("complete() 直读非流式 JSON 并补全 total_tokens", async () => {
    const upstream = createPluginUpstream({
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: "https://plugin.example/v1",
            fetch: async () =>
              new Response(
                JSON.stringify({
                  id: "completion-1",
                  model: "demo-model",
                  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
                  usage: { prompt_tokens: 2, completion_tokens: 3 },
                }),
                { status: 200, headers: { "content-type": "application/json" } },
              ),
          }),
        },
      },
      account: {},
    });
    const result = await upstream.complete({ ...fakeRequest, stream: false });
    expect(result.choices[0]?.message.content).toBe("ok");
    expect(result.usage?.total_tokens).toBe(5);
  });

  it("非 2xx 错误透传上游原文：classify_openai_error 带 raw", async () => {
    const upstream = createPluginUpstream({
      hooks: {
        auth: {
          loader: async () => ({
            baseURL: "https://plugin.example/v1",
            fetch: async () =>
              new Response(JSON.stringify({ error: { message: "quota exceeded" } }), {
                status: 429,
                headers: { "content-type": "application/json" },
              }),
          }),
        },
      },
      account: {},
    });
    await expect(upstream.complete({ ...fakeRequest, stream: false })).rejects.toMatchObject({
      kind: "rate_limit",
      httpStatus: 429,
      retryable: true,
      raw: { status: 429 },
    });
  });
});

describe("pluginUrlOf anthropic /v1 ȥ�أ�2026-12-13 �ޣ�", () => {
  it("base �Ѻ� /v1��SDK ������phanthycode ʵ�⣩�� ֻƴ /messages����˫ v1", () => {
    expect(pluginUrlOf("https://code.phanthy.com/v1", "anthropic")).toBe("https://code.phanthy.com/v1/messages");
    expect(pluginUrlOf("https://code.phanthy.com/v1/", "anthropic")).toBe("https://code.phanthy.com/v1/messages");
  });
  it("base ���� /v1 �� ƴ /v1/messages", () => {
    expect(pluginUrlOf("https://api.anthropic.com", "anthropic")).toBe("https://api.anthropic.com/v1/messages");
  });
  it("��ƴ�õ������˵㲻��׷��", () => {
    expect(pluginUrlOf("https://x.com/v1/messages", "anthropic")).toBe("https://x.com/v1/messages");
  });
});

describe("chat.headers ���ӣ�2026-12-13 ����phanthycode �����Ҫ��", () => {
  const chatHeadersHooks = (extraHeaders: Record<string, string>) => ({
    "chat.headers": async (
      input: { model?: { providerID?: string }; sessionID?: string },
      output: { headers: Record<string, string> },
    ) => {
      if (input?.model?.providerID !== "demo-p") return;
      if (!input?.sessionID) return;
      output.headers["x-demo-session"] = String(input.sessionID).slice(0, 128);
      Object.assign(output.headers, extraHeaders ?? {});
    },
  });

  it("����д��ͷ������sessionID + providerID ���� �� ���� fetch �յ�", async () => {
    const seen: Record<string, unknown> = {};
    const hooks = {
      auth: {
        loader: async () => ({
          baseURL: "https://up.example",
          apiKey: "sk-1",
          headers: {},
          fetch: async (_u: string, init: RequestInit) => {
            Object.assign(seen, init?.headers);
            return new Response(JSON.stringify({ ok: true }), { status: 200 });
          },
        }),
      },
      ...chatHeadersHooks({ "x-extra": "e" }),
    };
    const f = createPluginFetch({ hooks: hooks as never, account: { type: "api", key: "k" }, providerId: "demo-p", sessionId: "sess-1" });
    await f("https://up.example/chat/completions", { method: "POST", headers: {} });
    expect(seen["x-demo-session"]).toBe("sess-1");
    expect(seen["x-extra"]).toBe("e");
  });

  it("û�� providerId / �����״� / sessionID Ϊ�� �� �����������", async () => {
    let called = 0;
    const hooks = {
      auth: {
        loader: async () => ({
          baseURL: "https://up.example",
          apiKey: "",
          headers: {},
          fetch: async () => { called += 1; return new Response("{}", { status: 200 }); },
        }),
      },
      "chat.headers": async () => { throw new Error("����ը��"); },
    };
    // �����״�������շ���
    const f1 = createPluginFetch({ hooks: hooks as never, account: { type: "api" }, providerId: "p", sessionId: "s" });
    await f1("https://up.example/chat/completions", { method: "POST", headers: {} });
    expect(called).toBe(1);
    // ���� providerId�����Ӳ�ִ�У������շ���
    const f2 = createPluginFetch({ hooks: hooks as never, account: { type: "api" } });
    await f2("https://up.example/chat/completions", { method: "POST", headers: {} });
    expect(called).toBe(2);
  });
});
