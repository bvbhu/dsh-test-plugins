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
  createPluginUpstream,
  loadPluginAuth,
  pluginChatUrl,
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
