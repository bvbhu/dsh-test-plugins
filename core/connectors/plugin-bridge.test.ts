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

  it("page 插件的 server 不被采纳：返回值没有 auth/provider/config 时丢弃", async () => {
    // 2026-12-13 语义调整：`server` 在 magpie 里有两种含义 —— page 插件的 HTTP
    // 服务宿主（返回 {fetch, close}）与 provider 工厂（返回 {config, auth, provider}）。
    // 旧实现无条件跳过 server（workrally 这类插件因此完全加载不了）；现在改成
    // **调用后看返回值形状**，page 形状必须被丢弃。
    const pageServer = () => ({
      fetch: async () => new Response(""),
      close: () => {},
    });
    const hooks = await resolveHooks({
      server: pageServer,
      createPlugin: async () => fakeHooks,
    });
    // 关键断言：拿到的是 createPlugin 的钩子，不是 page server 的返回值。
    expect(typeof hooks.auth?.loader).toBe("function");
    expect(hooks).toBe(fakeHooks);
  });

  it("只有 page 形状的 server 导出 → 明确报缺钩子（不静默接受）", async () => {
    const pageServer = () => ({ fetch: async () => new Response(""), close: () => {} });
    await expect(resolveHooks({ server: pageServer })).rejects.toThrow(
      /没有返回|既不是函数/,
    );
  });

  it("provider 形状的 server 被采纳（magpie-workrally: export default {id, server}）", async () => {
    // 真机实测形态：默认导出是对象，工厂在 default.server 上。
    const providerHooks = { config: () => {}, auth: { loader: async () => ({}) }, provider: { id: "x" } };
    const mod = { default: { id: "workrally", server: () => providerHooks } };
    expect(await resolveHooks(mod)).toBe(providerHooks);
  });

  it("server 抛错时如实抛出，不吞成「找不到钩子」", async () => {
    const poisoned = () => {
      throw new Error("server 内部炸了");
    };
    await expect(resolveHooks({ server: poisoned })).rejects.toThrow(/server 内部炸了/);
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
