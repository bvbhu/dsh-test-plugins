/**
 * magpie / OpenCode 插件宿主装配层（用户 m02230 定案「都做」）。
 *
 * 职责边界：本模块只做「读配置 → 动态 import 插件 → 解析 hooks → 缓存」，
 * 请求的签名/转发全在 core/connectors/plugin-bridge.ts。插件是第三方代码，
 * 这里**不执行** npm install / Bun 安装 / 登录钩子，只加载模块本体。
 *
 * 为什么放在 src/ 而不是 core/：动态 import + node:fs 是宿主能力；core 保持
 * 零第三方、零文件 IO（AGENTS.md「纯逻辑进 core，宿主只装配」）。
 *
 * 配置来源：setting 表 k/v —— `plugin.providers`:
 *   {
 *     "<providerId>": {
 *       "spec": "绝对路径 / 相对 dataDir 的插件目录或入口文件",
 *       "modelMap": { "as-one-model": "upstream-model" },   // 可选
 *       "account": { "type": "api", "key": "..." },         // 可选；不填则用凭据 secret
 *       "provider": { ... },                                // 可选；传给 loader 第二参
 *       "defaultHeaders": { ... }                            // 可选
 *     }
 *   }
 * 不改 DB schema —— 复用既有 setting 表（用户 m02230 授权范围内）。
 *
 * 加载判据（本机实测）：纯 JS/mjs 插件可直接 import；含 `Bun.version` 或
 * `import "@opencode-ai/plugin"` 的插件走 Bun stdio 宿主（见 plugin-bun-host.ts）。
 * 默认 `runtime: "auto"` 先试 Node，失败再退 Bun；加载失败只 warn，不阻塞其它 provider。
 */

import { existsSync, readFileSync } from "node:fs";
import { isAbsolute, join, resolve } from "node:path";
import { pathToFileURL } from "node:url";
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import {
  resolveHooks,
  type PluginBridgeHooks,
  type PluginModelMap,
} from "@as-one/core/src/connectors/plugin-bridge.js";
import { BunPluginHost, findBunExecutable } from "./plugin-bun-host.js";

/** setting 表键：插件 provider 配置（JSON）。 */
export const PLUGIN_PROVIDERS_KEY = "plugin.providers";

export interface PluginProviderConfig {
  /** 插件 spec：目录或入口文件；相对路径按 baseDir 解析。 */
  spec: string;
  /** 模型 id 改写表；不填则原样发给上游。 */
  modelMap?: Record<string, string>;
  /** 账户快照；不填则由网关用凭据 secret 造 api 型账号。 */
  account?: Record<string, unknown>;
  /** 传给 loader 第二参的 provider 配置；不填则用凭据 raw_json。 */
  provider?: Record<string, unknown>;
  /** 传给插件工厂函数的 options（各插件自己定义字段，如 baseURL/models）。 */
  options?: Record<string, unknown>;
  /**
   * 加载运行时：auto 先试 Node、失败退 Bun；node 只走 Node；bun 强制走 Bun。
   * 需要 `Bun.*` / `@opencode-ai/plugin` 的插件选 bun（或保持 auto）。
   */
  runtime?: "auto" | "node" | "bun";
  /** 额外默认头；同名键仍以插件 loader.headers 为准。 */
  defaultHeaders?: Record<string, string>;
}

/** 同步 getter 集合 —— 注入 UpstreamRuntime 的三个钩子由它支撑。 */
export interface PluginHost {
  hooksOf(provider: string): PluginBridgeHooks | undefined;
  accountOf(provider: string, secret: string | null): Record<string, unknown> | undefined;
  modelMapOf(provider: string): PluginModelMap | undefined;
  configOf(provider: string): PluginProviderConfig | undefined;
  /** 重新读 setting 并加载插件（面板保存配置后调用；不重启网关）。 */
  refresh(): Promise<void>;
  close(): void;
}

interface LoadedPlugin {
  config: PluginProviderConfig;
  hooks: PluginBridgeHooks;
  /** 走 Bun 时才有：close/refresh 要收子进程与临时脚本目录。 */
  bunHost?: BunPluginHost;
}

/** 从 setting 表读配置；坏 JSON / 空值 → 空对象（插件特性默认关闭）。 */
function readConfig(db: AsOneDatabase): Record<string, PluginProviderConfig> {
  const row = db.setting.get(PLUGIN_PROVIDERS_KEY);
  if (!row?.v) return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(row.v);
  } catch (err) {
    console.warn(`[as-one] plugin.providers 不是合法 JSON，忽略插件配置:`, err);
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, PluginProviderConfig> = {};
  for (const [id, value] of Object.entries(parsed as Record<string, unknown>)) {
    if (!value || typeof value !== "object" || Array.isArray(value)) continue;
    const v = value as Record<string, unknown>;
    if (typeof v.spec !== "string" || !v.spec.trim()) continue;
    const runtime =
      v.runtime === "auto" || v.runtime === "node" || v.runtime === "bun" ? v.runtime : undefined;
    out[id] = {
      spec: v.spec.trim(),
      ...(runtime ? { runtime } : {}),
      ...(v.modelMap && typeof v.modelMap === "object" && !Array.isArray(v.modelMap)
        ? { modelMap: v.modelMap as Record<string, string> }
        : {}),
      ...(v.provider && typeof v.provider === "object" && !Array.isArray(v.provider)
        ? { provider: v.provider as Record<string, unknown> }
        : {}),
      ...(v.options && typeof v.options === "object" && !Array.isArray(v.options)
        ? { options: v.options as Record<string, unknown> }
        : {}),
      ...(v.account && typeof v.account === "object" && !Array.isArray(v.account)
        ? { account: v.account as Record<string, unknown> }
        : {}),
      ...(v.defaultHeaders && typeof v.defaultHeaders === "object" && !Array.isArray(v.defaultHeaders)
        ? { defaultHeaders: v.defaultHeaders as Record<string, string> }
        : {}),
    };
  }
  return out;
}

/** 解析插件入口：单文件直接返回；目录按 magpie/OpenCode 约定找入口。 */
function resolveEntry(spec: string, baseDir: string): string {
  const resolved = isAbsolute(spec) ? spec : resolve(baseDir, spec);
  if (!existsSync(resolved)) {
    throw new Error(`插件路径不存在: ${resolved}`);
  }
  if (/\.(mjs|cjs|js|jsx|ts|tsx)$/i.test(resolved)) return resolved;

  const pkgPath = join(resolved, "package.json");
  if (existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(readFileSync(pkgPath, "utf8")) as {
        main?: unknown;
        exports?: unknown;
      };
      const candidates: unknown[] = [];
      if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
        const ex = pkg.exports as Record<string, unknown>;
        candidates.push(ex["./server"], ex["."]);
        const root = ex[""];
        if (typeof root === "string") candidates.push(root);
      } else if (typeof pkg.exports === "string") {
        candidates.push(pkg.exports);
      }
      candidates.push(pkg.main);
      for (const c of candidates) {
        if (typeof c !== "string" || !c.trim()) continue;
        // exports 可能是 "./dist/index.js" 或带条件的对象（此处只取字符串）。
        const entry = resolve(resolved, c.replace(/^\.\//, ""));
        if (existsSync(entry)) return entry;
      }
    } catch (err) {
      console.warn(`[as-one] 插件 package.json 解析失败，退回 index 约定: ${resolved}`, err);
    }
  }
  for (const name of ["index.ts", "index.tsx", "index.mjs", "index.js", "index.cjs"]) {
    const entry = join(resolved, name);
    if (existsSync(entry)) return entry;
  }
  throw new Error(`插件目录找不到入口: ${resolved}`);
}

/** 加载一个插件模块并解析 hooks；失败只 warn，由调用方决定是否跳过该 provider。 */
async function loadOne(
  config: PluginProviderConfig,
  baseDir: string,
): Promise<{ hooks: PluginBridgeHooks; bunHost?: BunPluginHost }> {
  const entry = resolveEntry(config.spec, baseDir);
  const runtime = config.runtime ?? "auto";
  let nodeError: unknown;

  if (runtime !== "bun") {
    try {
      // 动态 import 外部插件：esbuild bundle 不会把它打进 lib（非字面量 specifier）。
      const mod = (await import(/* @vite-ignore */ pathToFileURL(entry).href)) as unknown;
      // OpenCode/magpie 插件工厂第二参就是 plugins.json 里的 options；as-one 用
      // plugin.providers.<id>.options 承载，纯配置即可驱动大多数 provider 插件。
      return { hooks: await resolveHooks(mod, config.options) };
    } catch (err) {
      nodeError = err;
      if (runtime === "node") throw err;
    }
  }

  // auto 的 Node 尝试失败 / 显式 bun：交给 Bun stdio 宿主。
  if (!findBunExecutable()) {
    if (nodeError instanceof Error) throw nodeError;
    throw new Error("插件需要 Bun 宿主，但本机找不到 bun 可执行文件");
  }
  // cwd 用系统临时目录（不是插件目录）：ESM 的相对/bare import 按模块路径解析，
  // 不依赖 cwd；这样仓库外插件目录不会被子进程句柄占着，删除/升级不会被卡。
  const bunHost = await BunPluginHost.create({
    spec: entry,
    options: config.options,
  });
  // 伪造一个最小插件钩子：loader 的 baseURL/headers 来自子进程，fetch 走 stdio。
  const hooks: PluginBridgeHooks = {
    auth: {
      loader: async (getAuth, provider) => {
        const account = await getAuth();
        const providerConfig = (provider ?? {}) as Record<string, unknown>;
        const loaded = await bunHost.load(account as Record<string, unknown>, providerConfig);
        return {
          ...(loaded.baseURL ? { baseURL: loaded.baseURL } : {}),
          headers: loaded.headers,
          fetch: (input: string | URL | Request, init?: RequestInit) =>
            bunHost.fetch(account as Record<string, unknown>, providerConfig, String(input), init),
        };
      },
    },
  };
  return { hooks, bunHost };
}

/**
 * 创建插件宿主。setupAsOne 是 async，可在此 await 预载全部插件，
 * 之后给网关的就是同步 getter（UpstreamRuntime 的钩子签名是同步的）。
 */
export async function createPluginHost(
  db: AsOneDatabase,
  opts: { baseDir?: string } = {},
): Promise<PluginHost> {
  const baseDir = opts.baseDir ?? process.cwd();
  const loaded = new Map<string, LoadedPlugin>();
  const configs = new Map<string, PluginProviderConfig>();

  const closeHosts = (): void => {
    for (const item of loaded.values()) item.bunHost?.close();
  };

  const refresh = async (): Promise<void> => {
    closeHosts();
    loaded.clear();
    configs.clear();
    const raw = readConfig(db);
    for (const [provider, config] of Object.entries(raw)) {
      configs.set(provider, config);
      try {
        const one = await loadOne(config, baseDir);
        loaded.set(provider, {
          config,
          hooks: one.hooks,
          ...(one.bunHost ? { bunHost: one.bunHost } : {}),
        });
      } catch (err) {
        // 插件加载失败不阻塞网关其它 provider —— 该 provider 的 plugin 请求
        // 会在 gateway-upstream 里以 BadRequest 明确报错，便于定位配置错误。
        console.warn(`[as-one] 插件 provider ${provider} 加载失败 (${config.spec}):`, err);
      }
    }
  };

  await refresh();

  return {
    hooksOf: (provider) => loaded.get(provider)?.hooks,
    configOf: (provider) => configs.get(provider),
    modelMapOf: (provider) => configs.get(provider)?.modelMap,
    accountOf: (provider, secret) => {
      const config = configs.get(provider);
      if (!config?.account) return undefined;
      // 显式 account 优先；api 型账号缺 key 时用凭据 secret 兜底（不写日志）。
      if (config.account.type === "api" && !config.account.key && !config.account.apiKey) {
        return { ...config.account, type: "api", key: secret ?? undefined };
      }
      return config.account;
    },
    refresh,
    close: () => {
      closeHosts();
      loaded.clear();
      configs.clear();
    },
  };
}