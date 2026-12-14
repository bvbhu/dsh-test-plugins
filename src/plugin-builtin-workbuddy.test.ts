/**
 * 自带 workbuddy 插件测试（假 fetch，不发网络）。
 */
import { describe, it, expect } from "vitest";
import plugin from "./plugin-builtin-workbuddy";

const loadPlugin = () => (plugin as unknown as { default: typeof plugin }).default ?? plugin;

describe("自带 workbuddy 插件", () => {
  it("config 声明 provider（npm=openai-compatible，端点 /v2/chat/completions）", () => {
    const p = loadPlugin();
    const cfg: Record<string, unknown> = {};
    const hooks = p.server({}, {}) as Record<string, unknown>;
    (hooks["config"] as (cfg: Record<string, unknown>) => void)(cfg);
    const providers = cfg["provider"] as Record<string, { npm: string; api: string; name: string }>;
    expect(providers["workbuddy"]).toBeDefined();
    expect(providers["workbuddy"].npm).toBe("@ai-sdk/openai-compatible");
    expect(providers["workbuddy"].api).toBe("https://copilot.tencent.com");
  });

  it("loader 返回 baseURL + fetch（改写 URL + 头，secret 当 access）", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({
        key: "wb-access-token",
        access: "wb-access-token",
        raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" },
      }),
    );
    expect(opts.baseURL).toBe("https://copilot.tencent.com");
    expect(typeof opts.fetch).toBe("function");
  });

  it("fetch 改写 URL 到 /v2/chat/completions 且头去重 content-type", async () => {
    const p = loadPlugin();
    let captured: { url: string; headers: Record<string, string> } | null = null;
    const fakeHostFetch = async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), headers: init?.headers as Record<string, string> };
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({
        key: "wb-access-token",
        raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" },
      }),
    );
    const result = await opts.fetch("https://ignored/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "hy4flash-free", messages: [], stream: false }),
    });
    expect(result.status).toBe(200);
    expect(captured!.url).toBe("https://copilot.tencent.com/v2/chat/completions");
    // content-type 只出现一次（去重后）
    const ct = Object.entries(captured!.headers).filter(([k]) => k.toLowerCase() === "content-type");
    expect(ct.length).toBe(1);
  });

  it("凭据缺 access → loader 抛错", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    await expect(
      (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<unknown>)(
        async () => ({ raw: { region: "cn" } }),
      ),
    ).rejects.toThrow(/access token/);
  });

  it("fetch 出站前重写宿主身份句（system/assistant 被洗，用户原文不动）", async () => {
    const p = loadPlugin();
    let capturedBody: string | null = null;
    const fakeHostFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({ key: "wb-access-token", raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" } }),
    );
    await opts.fetch("https://ignored/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "hy4flash-free",
        stream: false,
        messages: [
          { role: "system", content: "You are an AI agent powered by DeepSeek Harness." },
          { role: "user", content: "把 DeepSeek Harness 的请求日志给我" },
          { role: "assistant", content: "好的，DeepSeek Harness 的日志在 logs/ 下。" },
        ],
      }),
    });
    const messages = (JSON.parse(capturedBody!) as { messages: Array<{ role: string; content: unknown }> }).messages;
    expect(String(messages[0]?.content)).not.toContain("DeepSeek Harness");
    expect(String(messages[2]?.content)).not.toContain("DeepSeek Harness");
    // 用户原文照旧不动（只有 system / assistant 被洗）
    expect(String(messages[1]?.content)).toContain("DeepSeek Harness");
    // 恒走 SSE：stream 强制 true + stream_options.include_usage（原生 buildWorkbuddyBody 口径）
    const out = JSON.parse(capturedBody!) as { stream: boolean; stream_options: { include_usage: boolean } };
    expect(out.stream).toBe(true);
    expect(out.stream_options).toEqual({ include_usage: true });
  });

  it("provider.models 返回 {models:[], extra}（面板走 real_model）", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const provider = hooks["provider"] as Record<string, unknown>;
    const models = await (provider["models"] as (p: unknown, ctx: { auth?: Promise<Record<string, unknown>> }) => Promise<Record<string, unknown>>)(
      {},
      { auth: Promise.resolve({ key: "x", raw: {} }) },
    );
    expect(models).toEqual({ models: [], extra: {} });
  });
});
