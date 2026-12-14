/**
 * 自带 minimax 插件回归（假 fetch，不发真实网络）。
 *
 * 覆盖：
 * 1. 插件形状（id/server/config/auth.loader）
 * 2. loader 返回的 URL 是 minimax LLM 端点（`/mavis/api/v1/llm/v1/messages`）
 * 3. 头是 Bearer + anthropic-version（不签名、不带设备查询串）
 * 4. 凭据 raw 的 region 决定 base URL（cn→agent.minimaxi.com、global→agent.minimax.io）
 * 5. **头去重**：spec.headersOf 的大写键与工厂补的 `Content-Type` 不重复
 *    （反证：dedupeHeaders 变恒等时断言失败）
 * 6. family=anthropic → 桥会转 Anthropic body + 翻译响应（本测试只验插件侧）
 */

import { describe, expect, it, vi } from "vitest";

// 假 fetch：记录调用，不发网络。
function fakeFetch(
  recorder: { calls: Array<{ url: string; headers: Record<string, string>; body: string }> },
): typeof fetch {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    recorder.calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response("data: {\"type\":\"message_start\"}\n\ndata: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
}

interface PluginHooks {
  config: (cfg: Record<string, unknown>) => void;
  auth: {
    loader: (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
  };
  provider: {
    id: string;
    models: (
      _p: unknown,
      ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
    ) => Promise<Record<string, unknown>>;
  };
}

interface BuiltinPlugin {
  id: string;
  server: (i: unknown, o?: Record<string, unknown>) => PluginHooks;
}

async function loadPlugin(): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-minimax.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

async function callLoader(
  plugin: BuiltinPlugin,
  account: Record<string, unknown>,
  recorder: { calls: Array<{ url: string; headers: Record<string, string>; body: string }> },
): Promise<{ baseURL: string; fetch: typeof fetch }> {
  const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
  return hooks.auth.loader(async () => account);
}

describe("自带 minimax 插件", () => {
  it("插件形状：id=minimax、server、config、auth.loader", async () => {
    const plugin = await loadPlugin();
    expect(plugin.id).toBe("minimax");
    const hooks = plugin.server({}, {});
    expect(typeof hooks.config).toBe("function");
    expect(typeof hooks.auth.loader).toBe("function");
  });

  it("config 钩子声明 npm=@ai-sdk/anthropic（anthropic 族）", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    const cfg: Record<string, unknown> = {};
    hooks.config(cfg);
    const providers = (cfg["provider"] as Record<string, unknown>) ?? {};
    expect(providers["minimax"]).toMatchObject({
      name: "MiniMax",
      npm: "@ai-sdk/anthropic",
    });
  });

  it("loader 返回的 URL 是 minimax LLM 端点（/mavis/api/v1/llm/v1/messages）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, {
      access: "mmoat_test_token",
      raw: { region: "cn", device_id: "123", user_id: "456" },
    }, recorder);
    expect(typeof opts.fetch).toBe("function");
    await opts.fetch(
      "https://x/chat/completions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "minimax-m3.1-flash", messages: [] }),
      },
    );
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0].url).toBe("https://agent.minimaxi.com/mavis/api/v1/llm/v1/messages");
  });

  it("头：Bearer + anthropic-version（不签名、不带设备查询串）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "cn" } }, recorder);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const headers = recorder.calls[0].headers;
    expect(headers["Authorization"]).toBe("Bearer mmoat_test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    // ⚠️ 不应有签名头（x-signature / yy / device_platform）—— LLM 端点不签名。
    expect(headers["x-signature"]).toBeUndefined();
    expect(headers["yy"]).toBeUndefined();
    expect(headers["device_platform"]).toBeUndefined();
  });

  it("region=global → base URL 切到 agent.minimax.io", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "global" } }, recorder);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(recorder.calls[0].url).toBe("https://agent.minimax.io/mavis/api/v1/llm/v1/messages");
  });

  it("头去重：spec.headersOf 的大写键与工厂补的 Content-Type 不重复（反证）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "cn" } }, recorder);
    // 传一个带小写 content-type 的 init.headers —— 模拟桥给的 init.headers。
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const headers = recorder.calls[0].headers;
    // ⚠️ 必须只有一个 content-type（大小写去重后）—— 不能出现 `application/json, application/json`。
    const ct = headers["Content-Type"] ?? headers["content-type"];
    expect(ct).toBe("application/json");
    // 没有重复键（大小写不同）。
    const keys = Object.keys(headers).map((k) => k.toLowerCase());
    expect(keys.filter((k) => k === "content-type").length).toBe(1);
  });

  it("无 access token → loader 抛错", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    await expect(
      hooks.auth.loader(async () => ({ raw: { region: "cn" } })),
    ).rejects.toThrow(/没有 access token/);
  });
});
