/**
 * 插件出口代理的解析与降级（零真实网络）。
 *
 * 重点不是「代理能不能用」（那要真代理），而是三条**决策规则**：
 * 1. 显式 `AS_ONE_PLUGIN_PROXY` 优先于系统代理；
 * 2. 没有代理时**返回 undefined**（调用方沿用 globalThis.fetch，行为逐字不变）；
 * 3. 拿不到 undici 时降级不抛（插件渠道还能按直连试一次）。
 */

import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

const ENV_KEYS = [
  "AS_ONE_PLUGIN_PROXY",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "http_proxy",
  "https_proxy",
] as const;

const original = new Map<string, string | undefined>();

beforeEach(async () => {
  for (const k of ENV_KEYS) original.set(k, process.env[k]);
  for (const k of ENV_KEYS) delete process.env[k];
  const mod = await import("./plugin-proxy.js");
  mod.resetPluginProxyFetchForTest();
});

afterEach(async () => {
  for (const k of ENV_KEYS) {
    const v = original.get(k);
    if (v === undefined) delete process.env[k];
    else process.env[k] = v;
  }
  const mod = await import("./plugin-proxy.js");
  mod.resetPluginProxyFetchForTest();
  vi.restoreAllMocks();
});

describe("resolvePluginProxyUrl", () => {
  it("AS_ONE_PLUGIN_PROXY 显式指定优先（自动补 http:// 前缀）", async () => {
    process.env.AS_ONE_PLUGIN_PROXY = "127.0.0.1:7890";
    // 同时给环境变量代理，确认显式值仍然赢。
    process.env.HTTPS_PROXY = "http://env-proxy:1111";
    const { resolvePluginProxyUrl } = await import("./plugin-proxy.js");
    expect(resolvePluginProxyUrl()).toBe("http://127.0.0.1:7890");
  });

  it("显式值已带 scheme 时原样保留", async () => {
    process.env.AS_ONE_PLUGIN_PROXY = "http://10.0.0.2:8080";
    const { resolvePluginProxyUrl } = await import("./plugin-proxy.js");
    expect(resolvePluginProxyUrl()).toBe("http://10.0.0.2:8080");
  });

  it("没有显式值与环境变量时，非 Windows 平台返回 null（无代理）", async () => {
    const { resolvePluginProxyUrl } = await import("./plugin-proxy.js");
    const got = resolvePluginProxyUrl();
    if (process.platform === "win32") {
      // Windows 上可能读到系统代理（注册表）—— 两种结果都合法，只断言类型。
      expect(got === null || /^https?:\/\//.test(got)).toBe(true);
    } else {
      expect(got).toBeNull();
    }
  });
});

describe("createProxyFetch / pluginProxyFetch", () => {
  it("无代理时返回 undefined —— 调用方沿用 globalThis.fetch（零行为变化）", async () => {
    const { createProxyFetch, pluginProxyFetch } = await import("./plugin-proxy.js");
    expect(await createProxyFetch(null)).toBeUndefined();
    // pluginProxyFetch 在没有可用代理的机器上同样返回 undefined；
    // 有系统代理时会拿到函数 —— 两种都合法，断言不抛且类型正确。
    const fn = await pluginProxyFetch();
    expect(fn === undefined || typeof fn === "function").toBe(true);
  });

  it("单例：重复调用返回同一个 promise 结果（不重复造 ProxyAgent）", async () => {
    const { pluginProxyFetch } = await import("./plugin-proxy.js");
    const a = pluginProxyFetch();
    const b = pluginProxyFetch();
    // 同一 promise 实例 —— 证明走了缓存（ProxyAgent 有连接池，反复造会泄漏）。
    expect(a).toBe(b);
    await a;
  });

  it("拿不到 undici 时降级为 undefined 且不抛（warn 一次）", async () => {
    const warn = vi.spyOn(console, "warn").mockImplementation(() => {});
    vi.doMock("undici", () => {
      throw new Error("undici 不可用（模拟）");
    });
    vi.resetModules();
    const { createProxyFetch } = await import("./plugin-proxy.js");
    await expect(createProxyFetch("http://127.0.0.1:9")).resolves.toBeUndefined();
    expect(warn).toHaveBeenCalled();
    vi.doUnmock("undici");
  });
});
