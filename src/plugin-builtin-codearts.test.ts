/**
 * 自带 codearts 插件回归（假 fetch，不发真实网络）。
 *
 * 覆盖：
 * 1. 插件形状（id/codearts、server、config、auth.loader）
 * 2. loader 返回的 URL 是 codearts 推理端点（`/api/v2/chat/completions`）
 * 3. fetch 发出**带签名**的请求（Authorization: SDK-HMAC-SHA256、X-Sdk-Date 存在）
 * 4. model-id/model-name 头与 body.model 逐字一致（上游 406 校验）
 * 5. 头去重：签名头里的 content-type 与桥给的不重复
 * 6. 凭据缺 accessKey/secretKey → loader 抛错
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
    return new Response("data: {\"id\":\"x\",\"object\":\"chat.completion.chunk\",\"choices\":[]}\n\ndata: [DONE]\n\n", {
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
  provider: { id: string; models?: () => Promise<Record<string, unknown>> };
}

interface BuiltinPlugin {
  id: string;
  server: (i: unknown, o?: Record<string, unknown>) => PluginHooks;
}

async function loadPlugin(): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-codearts.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

const ACCOUNT: Record<string, unknown> = {
  accessKey: "AKTEST1234567890",
  secretKey: "SKTEST0987654321",
  raw: { accessKey: "AKTEST1234567890", secretKey: "SKTEST0987654321", domainId: "bv_bhu" },
};

describe("自带 codearts 插件", () => {
  it("插件形状：id=codearts、server、config、auth.loader", async () => {
    const plugin = await loadPlugin();
    expect(plugin.id).toBe("codearts");
    const hooks = plugin.server({}, {});
    expect(typeof hooks.config).toBe("function");
    expect(typeof hooks.auth.loader).toBe("function");
  });

  it("config 声明 npm=@ai-sdk/openai-compatible（chat 族）", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    const cfg: Record<string, unknown> = {};
    hooks.config(cfg);
    const providers = (cfg["provider"] as Record<string, unknown>) ?? {};
    expect(providers["codearts"]).toMatchObject({
      name: "CodeArts",
      npm: "@ai-sdk/openai-compatible",
    });
  });

  it("loader 返回的 URL 是 codearts 推理端点（/api/v2/chat/completions）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
    const opts = await hooks.auth.loader(async () => ACCOUNT);
    expect(typeof opts.fetch).toBe("function");
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [] }) },
    );
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0].url).toBe("https://snap-access.cn-north-4.myhuaweicloud.com/api/v2/chat/completions");
  });

  it("fetch 发出带签名的请求（Authorization: SDK-HMAC-SHA256、X-Sdk-Date 存在）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
    const opts = await hooks.auth.loader(async () => ACCOUNT);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [] }) },
    );
    const headers = recorder.calls[0].headers;
    expect(headers["Authorization"]).toMatch(/^SDK-HMAC-SHA256 Access=/);
    expect(headers["X-Sdk-Date"]).toBeTruthy();
    // ⚠️ identity 头不在签名里（Agent-Type/X-Language 进 SignedHeaders 会 401）。
    expect(headers["plugin-name"]).toBeTruthy();
    expect(headers["ide-name"]).toBeTruthy();
  });

  it("model-id/model-name 头与 body.model 逐字一致（上游 406 校验）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
    const opts = await hooks.auth.loader(async () => ACCOUNT);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [] }) },
    );
    const headers = recorder.calls[0].headers;
    expect(headers["model-id"]).toBe("deepseek-v4.1-flash-1017");
    expect(headers["model-name"]).toBe("deepseek-v4.1-flash-1017");
  });

  it("头去重：content-type 只有一份（大小写不同不并存）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
    const opts = await hooks.auth.loader(async () => ACCOUNT);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: JSON.stringify({ model: "deepseek-v4.1-flash-1017", messages: [] }) },
    );
    const headers = recorder.calls[0].headers;
    const ct = headers["Content-Type"] ?? headers["content-type"];
    expect(ct).toBe("application/json");
    const keys = Object.keys(headers).map((k) => k.toLowerCase());
    expect(keys.filter((k) => k === "content-type").length).toBe(1);
  });

  it("凭据缺 accessKey/secretKey → loader 抛错", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    await expect(
      hooks.auth.loader(async () => ({ raw: { domainId: "bv_bhu" } })),
    ).rejects.toThrow(/accessKey\/secretKey/);
  });

  // ── 2026-12-15 用户报「CodeArts 无法刷新模型列表」──────────────────────────
  // 旧实现在这里硬编码 1 条模型（不拉上游）⇒ 面板的目录刷新只出 1 个模型，
  // 还把原生那条「真拉 /v1/model/builtin（9 个）」的路径完全遮住。
  // 现在故意**不实现** provider.models ⇒ 宿主判「无目录能力」⇒ 回落原生。
  // ─────────────────────────────────────────────────────────────────────────

  it("provider.models **不实现**（原生 /v1/model/builtin 才是真目录）", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    // ⚠️ 绝不能有 models 钩子 —— 有就会被宿主当成「插件有目录能力」，
    // 面板便不会回落原生，用户就永远看不到上游那 9 个模型。
    expect(hooks.provider.models).toBeUndefined();
  });
});
