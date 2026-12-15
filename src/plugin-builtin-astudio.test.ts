/**
 * 自带 astudio 插件测试（假 fetch，不发网络）。
 */
import { describe, it, expect } from "vitest";
import plugin from "./plugin-builtin-astudio";

const loadPlugin = () => (plugin as unknown as { default: typeof plugin }).default ?? plugin;

describe("自带 astudio 插件", () => {
  it("config 声明 provider（npm=@ai-sdk/openai，responses 族）", () => {
    const p = loadPlugin();
    const cfg: Record<string, unknown> = {};
    const hooks = p.server({}, {}) as Record<string, unknown>;
    (hooks["config"] as (cfg: Record<string, unknown>) => void)(cfg);
    const providers = cfg["provider"] as Record<string, { npm: string; api: string; name: string }>;
    expect(providers["astudio"]).toBeDefined();
    expect(providers["astudio"].npm).toBe("@ai-sdk/openai");
    expect(providers["astudio"].api).toBe("https://astronstudio-api-volces-prod.xf-yun.com");
  });

  it("loader 返回 baseURL + fetch（改写 URL + 风控头）", async () => {
    const p = loadPlugin();
    let captured: { url: string; headers: Record<string, string> } | null = null;
    const fakeHostFetch = async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), headers: init?.headers as Record<string, string> };
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({ key: "astudio-bearer-token", raw: {} }),
    );
    expect(opts.baseURL).toBe("https://astronstudio-api-volces-prod.xf-yun.com");
    const result = await opts.fetch("https://ignored/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "xdeepseek-flash-in", messages: [], stream: false }),
    });
    expect(result.status).toBe(200);
    expect(captured!.url).toBe("https://astronstudio-api-volces-prod.xf-yun.com/model-gateway/v1/responses");
    expect(captured!.headers["Authorization"]).toBe("Bearer astudio-bearer-token");
    expect(captured!.headers["clientType"]).toBe("21");
  });

  it("fetch 头去重 content-type（大小写并存只留一份）", async () => {
    const p = loadPlugin();
    let captured: { headers: Record<string, string> } | null = null;
    const fakeHostFetch = async (url: string | URL | Request, init?: RequestInit) => {
      captured = { headers: init?.headers as Record<string, string> };
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({ key: "t", raw: {} }),
    );
    await opts.fetch("https://ignored/x", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const ct = Object.entries(captured!.headers).filter(([k]) => k.toLowerCase() === "content-type");
    expect(ct.length).toBe(1);
  });

  it("凭据缺 token → loader 抛错", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    await expect(
      (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<unknown>)(async () => ({ raw: {} })),
    ).rejects.toThrow(/token|凭据/);
  });

  it("provider.models 返回空包装 {models: []}（无目录能力，不回凭据 extra）", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const provider = hooks["provider"] as Record<string, unknown>;
    const models = await (provider["models"] as (p: unknown, ctx: { auth?: Promise<Record<string, unknown>> }) => Promise<Record<string, unknown>>)(
      {},
      { auth: Promise.resolve({ key: "x", raw: {} }) },
    );
    // 2026-12-15:旧实现回 `extra`(=凭据 raw),宿主把对象键名当模型 id ⇒
    // 刷出 `models`/`extra` 两个假模型。无能力就只回空清单。
    expect(models).toEqual({ models: [] });
  });
});
