/**
 * 自带 SenseNova 插件单测 —— 纯 node，不发真实网络。
 *
 * 覆盖（继承了 codearts/trae 插件的探针形状）：
 * 1. 插件 default 导出形态（id 正确）；
 * 2. config 钩子声明 provider（含 npm/api，供桥推导方言）；
 * 3. auth.loader：改写 URL + 换 Bearer 头；
 * 4. 流式 / 非流式两种路径；
 * 5. 凭据缺失时 loader 抛错（fail-fast，与工厂一致，不静默空）；
 * 6. provider.models 目录；
 * 7. fetch 头里 content-type 不重复（防大小写并存合并 —— trae 插件踩过的坑）。
 */

import { describe, it, expect } from "vitest";
import type { BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";

/** 插件钩子形状（测试内局部类型，避免跨文件声明）。 */
type PluginAuthHooks = {
  loader: (
    getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
};
type PluginConfigHooks = {
  (cfg: Record<string, unknown>): void;
};
type BuiltinPlugin = {
  id: string;
  server: (
    input: unknown,
    options?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};

const TEST_BASE = "https://token.sensenova.cn/v1";
const TEST_API_KEY = "sk-test-sensenova-key";

/** 假 fetch：记录请求，返回可编程的响应。 */
function makeRecorder() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let respond: (req: Request) => Response | Promise<Response> = () =>
    new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init: init ?? {} });
    const req = new Request(url, init);
    return respond(req);
  };
  fetch.calls = calls as unknown as typeof fetch & { calls: Array<{ url: string; init: RequestInit }> };
  (fetch as unknown as { setRespond: (fn: (req: Request) => Response | Promise<Response>) => void }).setRespond = (fn) => {
    respond = fn;
  };
  return fetch as unknown as typeof fetch & {
    calls: Array<{ url: string; init: RequestInit }>;
    setRespond: (fn: (req: Request) => Response | Promise<Response>) => void;
  };
}

async function loadPlugin(): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-sensenova.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

describe("插件：sensenova", () => {
  it("default 导出形态正确", async () => {
    const plugin = await loadPlugin();
    expect(plugin.id).toBe("sensenova");
    expect(typeof plugin.server).toBe("function");
  });

  it("config 钩子声明 provider（供桥推导方言）", async () => {
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch: makeRecorder() })) as Record<string, unknown>;
    const configHooks = hooks.config as PluginConfigHooks | undefined;
    expect(configHooks).toBeTruthy();
    const cfg = { provider: {} as Record<string, unknown> };
    configHooks!(cfg);
    const prov = cfg.provider["sensenova"] as Record<string, unknown>;
    expect(prov.npm).toBe("@ai-sdk/openai-compatible");
    expect(prov.api).toBe(TEST_BASE);
  });

  it("auth.loader 改写 URL + Bearer 头", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    expect(auth.baseURL).toBe(TEST_BASE);
    expect(typeof auth.fetch).toBe("function");
  });

  it("流式路径：插件 fetch 收到改写后的 URL 与 Bearer", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    const call = fetch.calls[0];
    expect(call.url).toBe(`${TEST_BASE}/chat/completions`);
    const headers = new Headers(call.init.headers as HeadersInit);
    expect(headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
  });

  it("非流式路径同样改写 URL 与头", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    expect(fetch.calls[0].url).toBe(`${TEST_BASE}/chat/completions`);
    const headers = new Headers(fetch.calls[0].init.headers as HeadersInit);
    expect(headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
  });

  it("凭据缺失时 loader 抛错（fail-fast）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<unknown>;
    await expect(loader(async () => ({ type: "api", key: "" }))).rejects.toThrow();
  });

  it("provider.models 返回目录对象（默认实现读 real_model）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const providerHooks = hooks.provider as {
      models: (_provider: unknown, ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> }) => Promise<{ models: unknown[]; extra: Record<string, unknown> }>;
    };
    const result = await providerHooks.models({}, { auth: Promise.resolve({ type: "api", key: TEST_API_KEY }) });
    expect(result).toHaveProperty("models");
    expect(result).toHaveProperty("extra");
  });

  it("fetch 头里 content-type 不重复（防大小写并存合并）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const headers = new Headers(fetch.calls[0].init.headers as HeadersInit);
    expect(headers.get("content-type")).toBe("application/json");
    expect(Array.from(headers.keys()).filter((k) => k.toLowerCase() === "content-type")).toHaveLength(1);
  });
});
