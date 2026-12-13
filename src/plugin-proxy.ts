/**
 * 插件出口代理（2026-12-13）。
 *
 * ## 为什么需要
 *
 * 插件桥的 fetch 兜底是 `globalThis.fetch`（`plugin-bridge.ts:537`）。Node 的
 * fetch **不读系统代理设置**（Windows 那个在注册表 `Internet Settings` 里，
 * 只有 WinHTTP/WinINET 客户端认），也不看 `HTTP_PROXY` 环境变量 —— 所以：
 *
 * - 浏览器能打开 duck.ai（走系统代理），as-one 打过去却是直连；
 * - DuckAI 插件因此拿到 `ERR_COUNTRY_NOT_SUPPORTED`（403 地区限制），
 *   看起来像「渠道坏了」，其实是出口 IP 不对。
 *
 * 实测证据：经 `127.0.0.1:10808` CONNECT 隧道访问 duck.ai / duckduckgo.com /
 * google.com 全部 200；直连 duck.ai 被地区拒绝。
 *
 * ## 怎么做的
 *
 * 用 Node 内置的 `undici.ProxyAgent` 造一个走代理的 fetch —— **不新增依赖**
 * （undici 是 Node 自带的，`node:undici` 取不到时从全局 fetch 的实现里拿不到
 * 也没关系：本模块在拿不到 undici 时如实降级为直连并 warn 一次）。
 *
 * ## 配置来源（优先级从高到低）
 *
 * 1. `AS_ONE_PLUGIN_PROXY` 环境变量（显式指定，测试/临时切换用）；
 * 2. 系统代理（Windows 注册表 `ProxyEnable` + `ProxyServer`，macOS/Linux 读
 *    `HTTP_PROXY`/`HTTPS_PROXY` 环境变量）；
 * 3. 都没有 → 直连（返回 undefined，调用方保持原行为）。
 *
 * ⚠️ 只给**插件**用：既有渠道（trae/workbuddy/sensenova/…）各自有成熟的直连
 * 实现，全局套代理会改变它们的行为（用户没要求）。所以这是「按需注入」而不是
 * 改 `globalThis.fetch`。
 */

import { execFileSync } from "node:child_process";

/** 代理地址（`http://127.0.0.1:10808` 形态）；null = 无代理。 */
export type PluginProxyUrl = string | null;

/** 读 Windows 系统代理（注册表）；非 Windows 或读不到返回 null。 */
function windowsSystemProxy(): PluginProxyUrl {
  if (process.platform !== "win32") return null;
  try {
    const out = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        "/v",
        "ProxyEnable",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    if (!/ProxyEnable\s+REG_DWORD\s+0x1/i.test(out)) return null;
    const srv = execFileSync(
      "reg",
      [
        "query",
        "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Internet Settings",
        "/v",
        "ProxyServer",
      ],
      { encoding: "utf8", windowsHide: true },
    );
    const m = srv.match(/ProxyServer\s+REG_SZ\s+(\S+)/i);
    if (!m) return null;
    const raw = m[1].trim();
    // 可能是 `127.0.0.1:10808` 或 `http=host:port;https=host:port` 的复合形态。
    if (raw.includes("=")) {
      const parts = raw.split(";").map((s) => s.trim());
      const https = parts.find((p) => /^https?=/i.test(p));
      const any = https ?? parts[0];
      const val = any?.split("=")[1];
      return val ? withScheme(val) : null;
    }
    return withScheme(raw);
  } catch {
    return null;
  }
}

/** 补 `http://` 前缀（注册表里通常只有 host:port）。 */
function withScheme(value: string): string {
  const v = value.trim();
  if (/^https?:\/\//i.test(v)) return v;
  return `http://${v}`;
}

/** 解析代理地址：显式环境变量 > 系统代理 > 环境变量 > 无。 */
export function resolvePluginProxyUrl(): PluginProxyUrl {
  const explicit = String(process.env.AS_ONE_PLUGIN_PROXY ?? "").trim();
  if (explicit !== "") return withScheme(explicit);
  const sys = windowsSystemProxy();
  if (sys !== null) return sys;
  const env =
    String(process.env.HTTPS_PROXY ?? "").trim() ||
    String(process.env.https_proxy ?? "").trim() ||
    String(process.env.HTTP_PROXY ?? "").trim() ||
    String(process.env.http_proxy ?? "").trim();
  return env !== "" ? withScheme(env) : null;
}

/**
 * 造一个走代理的 fetch；拿不到 undici / 没有代理 → 返回 undefined。
 *
 * 返回 undefined 的语义是「调用方沿用原兜底（globalThis.fetch）」—— 这样
 * 没配代理的机器行为**逐字不变**，不会因为本模块引入任何回归。
 */
export async function createProxyFetch(
  proxyUrl: PluginProxyUrl,
): Promise<((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined> {
  if (proxyUrl === null) return undefined;
  try {
    // Node 内置 undici：优先从模块直接取（不新增依赖）。
    const undici = (await import("undici")) as unknown as {
      ProxyAgent?: new (url: string) => unknown;
      fetch?: (input: string | URL | Request, init?: Record<string, unknown>) => Promise<Response>;
    };
    if (typeof undici.ProxyAgent !== "function" || typeof undici.fetch !== "function") {
      return undefined;
    }
    const dispatcher = new undici.ProxyAgent(proxyUrl);
    return (input, init) =>
      undici.fetch!(input, {
        ...(init as Record<string, unknown> | undefined),
        dispatcher,
      } as Record<string, unknown>);
  } catch (err) {
    // 降级不抛：插件渠道还能按直连试一次，比整条渠道不可用更好。
    console.warn(`[as-one] 插件代理 fetch 创建失败（降级直连）: ${String(err)}`);
    return undefined;
  }
}

/**
 * 进程级单例：代理 fetch 只造一次（ProxyAgent 内部有连接池，反复造会泄漏）。
 * `undefined` 表示「还没算过」，`null` 表示「算过，没有代理」。
 */
let cached: Promise<((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined> | null =
  null;

/** 取（或惰性创建）插件代理 fetch；无代理时返回 undefined。 */
export function pluginProxyFetch(): Promise<
  ((input: string | URL | Request, init?: RequestInit) => Promise<Response>) | undefined
> {
  cached ??= createProxyFetch(resolvePluginProxyUrl());
  return cached;
}

/** 测试用：清掉单例缓存（生产代码不要调）。 */
export function resetPluginProxyFetchForTest(): void {
  cached = null;
}
