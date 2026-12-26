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
import { descriptorOf } from "@as-one/core/src/plugin-protocol/normalize.js";
import type { MagpieClient } from "@as-one/core/src/plugin-protocol/magpie-client.js";
import type { WireFamily } from "@as-one/core/src/wire/index.js";
import { BunPluginHost, findBunExecutable } from "./plugin-bun-host.js";
// 插件出口代理（2026-12-13）：注入到插件工厂的 options.fetch（见 withProxyFetchOptions）。
import { pluginProxyFetch } from "./plugin-proxy.js";
// 插件迁出后的**只读宿主能力**（2026-12-20）：
// - `sensenovaLoginFrozen`：sensenova 整渠道冻结开关（运营临时开关，改代码后靠
//   HMR/reload 生效 ⇒ 加载时快照即可，见下方 PluginHostCaps 注释）；
// - `sensenovaResetAtFromHub`：429 恢复时刻的只读缓存查询（插件不再 import core，
//   由宿主把这个闭包送进 options.resetAtOf，插件不兜底现查上游）。
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import { sensenovaResetAtFromHub } from "@as-one/core/src/connectors/sensenova-reset.js";

/** setting 表键：插件 provider 配置（JSON）。 */
export const PLUGIN_PROVIDERS_KEY = "plugin.providers";

/**
 * 调插件 `config` 钩子，取回 `cfg.provider[provider]` 这个对象（2026-12-13）。
 *
 * 为什么要返回整个对象而不是只回 npm：缺口 B 要求**按模型**覆盖方言 ——
 * workbuddy 插件把 Claude 系列的 npm 写在 `models[<id>].provider.npm`
 * （`index.mjs:5617-5619`），只取 provider 级 npm 会把两种方言混为一谈。
 * 收窄交给 core/plugin-protocol/normalize.ts 的 `descriptorOf`，宿主只负责
 * 把插件写出来的原始对象拿回来。
 *
 * 返回 `null` = 没有 config 钩子 / 没写这个 provider / 钩子抛错。
 */
async function providerConfigOf(
  hooks: PluginBridgeHooks,
  provider: string,
): Promise<Record<string, unknown> | null> {
  const config = (hooks as { config?: unknown }).config;
  if (typeof config !== "function") return null;
  try {
    const cfg: Record<string, unknown> = {};
    const out = (config as (c: Record<string, unknown>) => unknown).call(hooks, cfg);
    // async config（magpie 契约允许）：等它写完 cfg 再读。
    if (out && typeof (out as Promise<unknown>).then === "function") {
      await (out as Promise<unknown>);
    }
    const providers = cfg.provider;
    if (!providers || typeof providers !== "object") return null;
    const one = (providers as Record<string, unknown>)[provider];
    return one && typeof one === "object" ? (one as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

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
  /**
   * 线族覆盖（2026-12-13，用户定案「接大量渠道」→ 必须支持非 chat 方言）。
   *
   * 正路是由插件 `config` 钩子写的 `cfg.provider[id].npm` 自动推导（见
   * {@link familyOfProvider}）；这里是**手动兜底**：插件没写 npm、或 npm 认不出
   * 而用户明确知道方言时填它。留空 = 自动推导，再不行按 chat。
   *
   * ⚠️ 2026-12-14 用户定案：**插件可以不写 npm**（已装的 `magpie-workrally`
   * 只写 name/api/website），此时桥回落 chat；对 OpenAI 兼容插件是对的，但对
   * anthropic/responses 方言的插件就是错判（400）。所以这个手动位是**刚需**。
   */
  family?: "chat" | "anthropic" | "responses";
  /**
   * **逐模型**线族手动覆盖（2026-12-14 用户定案，缺口 B 的手动版）。
   *
   * 为什么需要：`family` 只有 provider 级，而 workbuddy 是混合方言 —— Claude
   * 系列走 Anthropic Messages、其余走 chat。此前只能依赖插件自己声明
   * `models[m].provider.npm`；插件版本一变不再声明，就只剩「整个 provider 单一
   * 方言」这一条路，Claude 模型会被发去 `/chat/completions`（上游 500）。
   *
   * 优先级（**写死，不许改顺序**，见 {@link PluginHost.familyOfModel}）：
   *   手动 modelFamilies > 插件逐模型 npm > 手动 family > 插件 provider 级 npm > 回落 chat
   */
  modelFamilies?: Record<string, "chat" | "anthropic" | "responses">;
}

/** 同步 getter 集合 —— 注入 UpstreamRuntime 的三个钩子由它支撑。 */
export interface PluginHost {
  hooksOf(provider: string): PluginBridgeHooks | undefined;
  /**
   * 插件 `getAuth()` 收到的账号快照（2026-12-14 改为 async，修 trae 出站事故）。
   *
   * **为什么必须是 async**：无显式 `config.account` 时要去 credential 表按 secret
   * 组装 OAuth 账号（trae 只认 `{type:"oauth", access, refresh, deviceId...}`），
   * 而 vault 的读是异步的。旧签名是同步、且**只读显式配置** → 网关照旧兜底成
   * `{type:"api", key}` → 插件 loader 返回 `{}` → baseURL 空 → URL 变成相对路径
   * `/chat/completions` → `Failed to parse URL`（用户实机事故）。
   *
   * 优先级（用户 2026-12-14 定案，**写死**）：
   * ① 显式 `plugin.providers.<id>.account`（用户明确填的，最高）
   * ② credential 表按 secret 精确匹配组装（OAuth/api 自动判型，raw 展开）
   * ③ `undefined` → 调用方（网关）兜底 `{type:"api", key:secret}`
   */
  accountOf(provider: string, secret: string | null): Promise<Record<string, unknown> | undefined>;
  modelMapOf(provider: string): PluginModelMap | undefined;
  configOf(provider: string): PluginProviderConfig | undefined;
  /**
   * 该 provider 的 Bun 子进程宿主（走 Node 直载的插件返回 undefined）——
   * 登录 RPC 需要它把 authorize/callback/models 转给子进程执行（2026-12-13）。
   */
  bunHostOf(provider: string): BunPluginHost | undefined;
  /**
   * 该 provider 的线族（2026-12-13）：手动 `config.family` 优先，其次由插件的
   * `config` 钩子写的 `cfg.provider[id].npm` 推导。
   *
   * 返回 `undefined` = 不是插件、或推不出来 → 网关按 `wireFamilyOf(protocol)`
   * 走既有路径（chat）。**绝不猜**：猜错方言会让整条渠道 400。
   */
  familyOf(provider: string): WireFamily | undefined;
  /**
   * 该 provider 的**逐模型**线族（2026-12-13，缺口 B）。
   *
   * 为什么要单独一根：workbuddy 插件把 Claude 系列挂 Anthropic Messages、
   * 其余模型走 chat，并在 `config.provider[id].models[<model>].provider.npm`
   * 逐模型声明（插件 `index.mjs:5617-5619`）。只按 provider 选方言会让 Claude
   * 模型被发去 `/chat/completions`（上游 500）。
   *
   * 返回 `undefined` = 该模型没有覆盖 → 调用方回落到 {@link familyOf}。
   * **绝不猜**：插件没声明的模型不进这张表。
   */
  familyOfModel(provider: string, model: string): WireFamily | undefined;
  /** 重新读 setting 并加载插件（面板保存配置后调用；不重启网关）。 */
  refresh(): Promise<void>;
  /**
   * 重载并**汇报结果**（2026-12-13）：`refresh()` 把加载错误只 warn 掉，面板看不
   * 到哪个插件失败、为什么失败。这根方法返回成功/失败清单，让面板能如实显示。
   */
  reload(): Promise<{ loaded: string[]; failed: Record<string, string> }>;
  close(): void;
}

/**
 * 凭据续期入口（2026-12-16）：插件在 401/403 时按**显式 provider/username** 请求
 * 宿主用 refresh_secret 换新 token 并写回凭据库。
 *
 * 为什么不放插件自己写库：插件只持有 `options` 的函数通道，不该 import vault
 * （`plugin-host.ts` 也保持分层 —— 真实实现由 setup 注入）。为什么带 username：
 * 网关快照顶层有它（`builtin-factory.ts` 的 `getContext`），按它写回才不会串号。
 *
 * 返回 `{access}` = 已续期并写库，插件据此重试一次；返回 null = 无 refresh_secret
 * 或不该重试，插件如实交回原始 401；抛错 = 上游拒绝的真实原因，插件带进错误文案。
 */
export type PluginCredentialRenewer = (
  provider: string,
  username: string,
) => Promise<{ access: string } | null>;

/**
 * 凭据快照（宿主注入，2026-12-14）—— 网关出站组装插件账号用。
 *
 * 为什么用注入位而不是直接 import vault：`plugin-host.ts` 是装配层，但它**不持有**
 * `CredentialVault`（vault 由 setup 建、还要做密钥在场探测等宿主级动作）。
 * 直接 import 会把「谁是凭据真源」耦合进来，也会让这个文件在 core 侧不可测。
 * 注入一个只读快照函数，边界最小、测试也好造假。
 *
 * 形状对齐 `vault.get()` 的 `Credential`（`core/config/types.ts:185-194`）：
 * 只需要组装账号用到的五个字段。
 */
export interface PluginCredentialRow {
  username: string;
  secret: string | null;
  refreshSecret: string | null;
  expiresAt: number | null;
  /** raw_json 解析后的附加载荷（uid/accountId/deviceId/devicePrivateKey…）。 */
  raw: Record<string, unknown>;
}

/**
 * 按 provider id 列出该渠道的全部凭据行（含 secret）。
 *
 * 为什么给「列全部」而不是「按 secret 查一个」：网关只知道 secret，不知道
 * username；而 secret 是**不透明**的（可能是 apiKey / access / cookie），
 * 只能拿它去逐行比对。比对放在本文件（纯逻辑），宿主只负责把行取出来。
 */
export type PluginCredentialLister = (provider: string) => Promise<PluginCredentialRow[]>;

/**
 * 注入给插件工厂的**只读宿主能力**（2026-12-20，插件迁出用）。
 *
 * 为什么单独成簇：这些是「插件不再 import core、只能由宿主送进 options」的
 * 只读值/闭包。与 `renewCredential`/`settingOf` 一样走工厂第二参（setting 表
 * 存不了函数），但语义上都是**只读**（不写凭据、不写设置），插件拿不到宿主真源。
 *
 * - `sensenovaLoginFrozen`：sensenova 整渠道冻结开关的**加载时快照**（bool）。
 *   迁移插件按 `if (options?.sensenovaLoginFrozen)` 判断 —— 必须是 bool，传函数
 *   会恒为真。冻结是运营临时开关（改代码 + HMR/reload 生效），加载时快照即正确：
 *   reload 会重建宿主、重读 SENSENOVA_LOGIN_STATE.frozen。
 * - `resetAtOf`：给定 provider/username 从运行期额度缓存取限流恢复时刻
 *   （epoch 秒，取不到 null）。**只读缓存，不兜底现查上游** —— 429 连发时
 *   最不该做的就是再打一次 pool-usage。非 sensenova provider 无窗口字段 ⇒ null。
 */
export interface PluginHostCaps {
  sensenovaLoginFrozen: boolean;
  resetAtOf: (provider: string, username: string) => number | null;
}

/**
 * 由凭据行组装插件 `getAuth()` 收到的账号对象（2026-12-14，修 trae 出站事故）。
 *
 * 形状对齐 `src/plugin-login-host.ts:327-347` 的 `accountSnapshotOf`（面板那条路
 * 能列 101 个模型就是靠它），差别只有多账号匹配方式（见 {@link resolveAccountFromRows}）。
 *
 * 为什么同一个 secret 同时塞进 `key`/`access`/`cookie`：不同插件读不同字段
 * （trae 的 `fromAuth()` 读 `access`，workrally 的 `cookieHeader()` 优先 `cookie`）。
 * 落库只有一个 `secret` 列，所以读出来全给，让插件自己挑 —— 比宿主猜「这家是哪种」
 * 可靠。
 */
function accountFromRow(row: PluginCredentialRow): Record<string, unknown> {
  const secret = typeof row.secret === "string" ? row.secret : "";
  return {
    // OAuth 型（有 refresh）与 api 型的分界与 accountSnapshotOf 一致：
    // trae/minimax 这类 OAuth 插件只认 type:"oauth"，给 api 会让它返回 null。
    type: row.refreshSecret ? "oauth" : "api",
    key: secret,
    access: secret,
    cookie: secret,
    username: row.username,
    ...(row.refreshSecret ? { refresh: row.refreshSecret } : {}),
    ...(row.expiresAt ? { expires: row.expiresAt } : {}),
    // raw 展开在最后：登录落库的 uid/accountId/deviceId/devicePrivateKey 都在这里，
    // 插件 fromAuth() 直接读这些字段。
    ...(row.raw && typeof row.raw === "object" ? row.raw : {}),
  };
}

/**
 * 从凭据行里**按 secret 精确匹配**出这一条账号（2026-12-14）。
 *
 * ⚠️ 为什么不能像面板 `accountSnapshotOf` 那样取 `rows[0]`：网关的 secret 来自
 * **具体那条凭据行**（router 选中哪个账号就是哪个），取第一条会把 A 账号的 token
 * 当作 B 的账号发出去 —— 轻则串号计费，重则 A 的登录态被用到 B 的请求上。
 *
 * 匹配不到（secret 为 null、或该账号的 secret 与传进来的不一致）→ `undefined`，
 * 让调用方走「网关兜底 api 型」老路径（行为与改动前一致，不会更糟）。
 */
export function resolveAccountFromRows(
  rows: readonly PluginCredentialRow[],
  secret: string | null,
): Record<string, unknown> | undefined {
  if (typeof secret !== "string" || secret === "") return undefined;
  const hit = rows.find((row) => row.secret === secret);
  return hit ? accountFromRow(hit) : undefined;
}

interface LoadedPlugin {
  config: PluginProviderConfig;
  hooks: PluginBridgeHooks;
  /** 走 Bun 时才有：close/refresh 要收子进程与临时脚本目录。 */
  bunHost?: BunPluginHost;
  /**
   * 加载期算好的线族（2026-12-13）：async config 钩子只能在 async 上下文跑
   * （见 providerConfigOf 的注释），UpstreamRuntime 的 familyOf 是同步签名 ——
   * 所以加载时算一次缓存在这，同步读。`undefined` = 手动兜底也没有、
   * npm 推不出 → 调用方按 chat 走。
   */
  family?: WireFamily;
  /**
   * 加载期算好的**逐模型**线族（缺口 B）：`models[<id>]` 覆盖，未声明的模型
   * 不在表里。同步读（同 family 的理由：async config 只能加载期跑）。
   */
  modelFamilies?: Record<string, WireFamily>;
}

/**
 * 加载期算线族 → 装进 LoadedPlugin 的字段（2026-12-13）。
 *
 * 为什么放加载期：config 钩子可能是 async（见 providerConfigOf），只能在 async
 * 上下文跑；`familyOf()` 是同步签名（UpstreamRuntime 钩子），读这里的缓存。
 * 推不出（没 config 钩子 / 没写 npm / npm 认不出）→ 不带 family 字段，
 * `familyOf` 返回 undefined → 网关按 chat 走（与改动前行为一致）。
 */
async function familyEntryOf(
  provider: string,
  hooks: PluginBridgeHooks,
): Promise<{ family?: WireFamily; modelFamilies?: Record<string, WireFamily> }> {
  const cfg = await providerConfigOf(hooks, provider);
  if (cfg === null) return {};
  // 收窄交给 core：npm → 线族、逐模型覆盖、未知一律不进表（不猜）。
  const descriptor = descriptorOf(provider, cfg);
  const out: { family?: WireFamily; modelFamilies?: Record<string, WireFamily> } = {};
  if (descriptor.family !== null) out.family = descriptor.family;
  if (Object.keys(descriptor.modelFamilies).length > 0) {
    out.modelFamilies = { ...descriptor.modelFamilies };
  }
  return out;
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
    // 线族覆盖：2026-12-14 修 —— 此前 `family` 虽在类型里声明，readConfig **从未
    // 读它**，手动兜底是死代码（用户定案的覆盖位根本进不了内存）。
    const family = narrowFamily(v.family);
    const modelFamilies = narrowModelFamilies(v.modelFamilies);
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
      ...(family !== undefined ? { family } : {}),
      ...(modelFamilies !== undefined ? { modelFamilies } : {}),
    };
  }
  return out;
}

/** 只认三种线族；非法值当没填（不猜）。 */
function narrowFamily(value: unknown): "chat" | "anthropic" | "responses" | undefined {
  return value === "chat" || value === "anthropic" || value === "responses" ? value : undefined;
}

/**
 * 逐模型线族手动覆盖的收窄：只保留合法值，非法/空表 → undefined。
 *
 * 为什么逐项过滤而不是整表丢弃：用户手填 JSON 时写错一个模型不该让整张表失效
 * （其余模型的手动覆盖仍然有用）；认不出的值当没填，回落到插件声明。
 */
function narrowModelFamilies(value: unknown): Record<string, "chat" | "anthropic" | "responses"> | undefined {
  if (!value || typeof value !== "object" || Array.isArray(value)) return undefined;
  const out: Record<string, "chat" | "anthropic" | "responses"> = {};
  for (const [model, family] of Object.entries(value as Record<string, unknown>)) {
    const one = narrowFamily(family);
    if (one !== undefined && model.trim()) out[model.trim()] = one;
  }
  return Object.keys(out).length > 0 ? out : undefined;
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
      // 候选顺序严格对齐 magpie 的 entries()（host.js:1731-1762，docs §0.1）：
      //   exports["./server"] → main → exports["."] → exports(字符串) → 5 个 index 文件。
      // 为什么 ./server 优先：magpie 的 server 插件入口就是它；旧实现把 main 排在
      // ./server 之前，会加载错入口（docs §1 差距矩阵第 1 行）。
      const candidates: unknown[] = [];
      if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
        const ex = pkg.exports as Record<string, unknown>;
        candidates.push(ex["./server"]);
      }
      candidates.push(pkg.main);
      if (pkg.exports && typeof pkg.exports === "object" && !Array.isArray(pkg.exports)) {
        const ex = pkg.exports as Record<string, unknown>;
        candidates.push(ex["."]);
        const root = ex[""];
        if (typeof root === "string") candidates.push(root);
      } else if (typeof pkg.exports === "string") {
        candidates.push(pkg.exports);
      }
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
/**
 * 把代理 fetch 合进插件工厂的 `options`（2026-12-13）。
 *
 * 为什么不能只注入 `PluginUpstreamDeps.fetch`：插件常常在工厂里
 * `const fetchImpl = options?.fetch ?? fetch` 取自己的实现，再让 `loader()` 返回
 * 一个自建 fetch —— 那条路径绕过桥的 deps.fetch，代理就白配了（DuckAI
 * `index.mjs:280` 实测如此）。工厂第二参是唯一能把「函数」送进插件的通道。
 *
 * 无代理 / 拿不到 undici → 原样返回 config.options（**行为逐字不变**）。
 * 用户已显式给了 `options.fetch` 时不覆盖（插件作者/用户的自定义优先）。
 */
async function withProxyFetchOptions(
  options: Record<string, unknown> | undefined,
  provider: string,
  renewCredentialOf?: PluginCredentialRenewer,
  /**
   * 宿主设置只读通道（2026-12-16，trae 多账号独立设备号开关用）：
   * `(key) => setting 表当前值 | null`。
   *
   * 为什么也走 options：自带插件（trae 等）是自包含 bundle，读 as-one 的
   * setting 表没有第二个通道 —— 与 `options.renewCredential` 同一模式
   * （工厂第二参是宿主送函数进插件的唯一路径）。只读、无写入；用户配置里
   * 同名字段以宿主为准（设置表是宿主真源，与 renewCredential 的覆盖位一致）。
   */
  settingOf?: (key: string) => string | null,
  /** 只读宿主能力（2026-12-20）：sensenova 冻结开关 + 额度重置时刻查询。 */
  caps?: PluginHostCaps,
  /**
   * magpie client 通道（2026-12-26，trae 续期落库用）：插件工厂第一参的
   * `client`（OpenCode 契约）由宿主注入，插件续期后调 `client.auth.set`
   * 落库。没有注入 = 插件拿不到 client（续期只在内存，重启即丢）。
   * 与 renewCredential 同为宿主能力，永远覆盖配置表同名字段。
   */
  client?: MagpieClient,
): Promise<Record<string, unknown>> {
  const base = options ?? {};
  // 用户已显式给了 options.fetch 时不覆盖（插件作者/用户的自定义优先），
  // 但续期通道是宿主能力，永远由宿主覆盖（避免配置表注入假函数）。
  const renew = renewCredentialOf
    ? { renewCredential: (username: string) => renewCredentialOf(provider, username) }
    : {};
  // 设置只读通道：宿主真源，注入了就覆盖配置表同名字段（只读函数无风险）。
  const setting = settingOf ? { settingOf } : {};
  // 只读插件宿主能力（2026-12-20）：无Caps时仍注入安全默认（false / 查不到即null），
  // 保证所有插件拿到的 options 形状一致；调用方（createPluginHost）总会传 caps。
  const hostCaps: PluginHostCaps = caps ?? {
    sensenovaLoginFrozen: false,
    resetAtOf: () => null,
  };
  const injected = {
    ...renew,
    ...setting,
    sensenovaLoginFrozen: hostCaps.sensenovaLoginFrozen,
    resetAtOf: hostCaps.resetAtOf,
    ...(client ? { client } : {}),
  };
  if (typeof base.fetch === "function") return { ...base, ...injected };
  const proxyFetch = await pluginProxyFetch();
  if (proxyFetch === undefined) return { ...base, ...injected };
  return { ...base, fetch: proxyFetch, ...injected };
}
async function loadOne(
  config: PluginProviderConfig,
  baseDir: string,
  /**
   * cache-bust 查询串（2026-12-14 修）：`refresh`/`reload` 重新加载插件时，
   * Node 的 ESM loader 按**模块 URL**缓存 —— 磁盘文件换成了新字节，URL 没变
   * ⇒ `import()` 拿到的还是旧模块 ⇒ 「改完插件/升级安装态后必须重启」的真相。
   * 加 `?t=<时间戳>` 让每次 reload 的模块 URL 都不同，强制重新求值。
   * 首次加载（mount）不传，保持模块身份稳定（网关生命周期内只加载一次）。
   */
  cacheBust?: string,
  /** 续期通道（2026-12-16）：永远由宿主提供，不受 config.options 影响。 */
  providerId?: string,
  renewCredentialOf?: PluginCredentialRenewer,
  /**
   * 宿主设置只读通道（2026-12-16）：`(key) => 当前值 | null`。
   * 由 createPluginHost 从 db.setting 闭包构造 —— 插件拿它读设置键
   * （当前唯一消费方：trae 插件的多账号独立设备号开关）。
   */
  settingOf?: (key: string) => string | null,
  /** 只读宿主能力（2026-12-20）：随工厂 options 传给插件。 */
  caps?: PluginHostCaps,
  /** magpie client 工厂（2026-12-26）：每次加载构造一份，随 options 注入。 */
  clientOf?: () => MagpieClient,
): Promise<{ hooks: PluginBridgeHooks; bunHost?: BunPluginHost }> {
  const entry = resolveEntry(config.spec, baseDir);
  const runtime = config.runtime ?? "auto";
  let nodeError: unknown;

  if (runtime !== "bun") {
    try {
      // 动态 import 外部插件：esbuild bundle 不会把它打进 lib（非字面量 specifier）。
      const url = pathToFileURL(entry).href + (cacheBust ? `?t=${cacheBust}` : "");
      const mod = (await import(/* @vite-ignore */ url)) as unknown;
      // OpenCode/magpie 插件工厂第二参就是 plugins.json 里的 options；as-one 用
      // plugin.providers.<id>.options 承载，纯配置即可驱动大多数 provider 插件。
      //
      // ⚠️ 代理 fetch 必须走 **options.fetch**，不能只塞 PluginUpstreamDeps.fetch
      // （2026-12-13 真机踩到）：不少插件（DuckAI `index.mjs:280`）在工厂里
      // `options.fetch ?? fetch` 取自己的 fetchImpl，然后 `loader()` 返回一个自建
      // fetch —— 那条路径完全绕过桥的 deps.fetch，代理就白配了。
      // 工厂第二参是函数能传进去的唯一通道（setting 表存不了函数）。
      const withProxy = await withProxyFetchOptions(
        config.options,
        providerId ?? "",
        renewCredentialOf,
        settingOf,
        caps,
        clientOf?.(),
      );
      return { hooks: await resolveHooks(mod, withProxy) };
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
 *
 * `credentialsOf`（2026-12-14）：注入位，由 `src/setup.ts` 用 vault 接线。
 * 为什么用注入而不是直接 import vault：本文件不该知道凭据真源是谁（见
 * {@link PluginCredentialLister} 注释）；不注入时 `accountOf` 只认显式配置
 * （与改动前行为一致），测试也据此保持可造。
 */
export async function createPluginHost(
  db: AsOneDatabase,
  opts: {
    baseDir?: string;
    credentialsOf?: PluginCredentialLister;
    /**
     * 插件 401 时的凭据续期通道（2026-12-16）：setup 注入，以复用 `renewMinimaxAccount`。
     * 未注入 = 插件拿不到 `options.renewCredential`（退回逐字旧行为）。
     */
    renewCredentialOf?: PluginCredentialRenewer;
    /**
     * magpie client 工厂（2026-12-26，trae 续期落库）：setup 用 vault 造一份
     * magpie 契约的 client，随工厂 options 注入；插件续期后 `client.auth.set`
     * 写回 credential 行。未注入 = 插件拿不到 client（续期只在内存）。
     */
    clientOf?: () => MagpieClient;
  } = {},
): Promise<PluginHost> {
  const baseDir = opts.baseDir ?? process.cwd();
  const credentialsOf = opts.credentialsOf;
  const renewCredentialOf = opts.renewCredentialOf;
  const clientOf = opts.clientOf;
  /**
   * 宿主设置只读通道（2026-12-16）：`(key) => setting 表当前值 | null`。
   * 由 db 闭包构造，随 withProxyFetchOptions 并进插件工厂 options —— 自带
   * 插件（trae）用它读设置键。只读，value 原样返回（"1"/"0"/缺省），不解读。
   */
  const settingOf = (key: string): string | null => db.setting.get(key)?.v ?? null;
  /**
   * 只读宿主能力（2026-12-20，插件迁出）：
   * - frozen 取**加载时快照** —— 迁移插件按 `if (options.sensenovaLoginFrozen)`
   *   判断，必须 bool；运营改冻结开关后靠 HMR/reload 重建宿主生效。
   * - resetAtOf 复用 core 的只读缓存查询（`sensenovaResetAtFromHub`）：
   *   key = `${provider}/${username}`，读不到 / 已过期 ⇒ null。
   *   只依赖 provider/username 两个字符串，与具体插件实现解耦（签名通用）。
   */
  const caps: PluginHostCaps = {
    sensenovaLoginFrozen: SENSENOVA_LOGIN_STATE.frozen,
    resetAtOf: (provider, username) =>
      sensenovaResetAtFromHub(username, Math.floor(Date.now() / 1000)),
  };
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
    // ⚠️ 首次/HMR 重组也要 cache-bust（2026-12-14）：进程不重启时，Node ESM
    // 按模块 URL 缓存 —— 安装态文件被 HMR 换成新字节、URL 没变 ⇒ 仍 import()
    // 到旧模块。只有带时间戳才能让 HMR 真正生效（用户「改完必重启」的真相）。
    const bust = Date.now().toString(36) + "-" + Math.random().toString(36).slice(2, 8);
    for (const [provider, config] of Object.entries(raw)) {
      configs.set(provider, config);
      try {
        const one = await loadOne(config, baseDir, bust, provider, renewCredentialOf, settingOf, caps, clientOf);
        loaded.set(provider, {
          config,
          hooks: one.hooks,
          ...(one.bunHost ? { bunHost: one.bunHost } : {}),
          ...(await familyEntryOf(provider, one.hooks)),
        });
      } catch (err) {
        // 插件加载失败不阻塞网关其它 provider —— 该 provider 的 plugin 请求
        // 会在 gateway-upstream 里以 BadRequest 明确报错，便于定位配置错误。
        console.warn(`[as-one] 插件 provider ${provider} 加载失败 (${config.spec}):`, err);
      }
    }
  };

  /**
   * 重载 + 汇报（2026-12-13）：与 {@link refresh} 同一套加载逻辑，但把每个
   * provider 的成功/失败都收集起来交给面板 —— 「插件装好了却没生效」时，
   * 面板必须能说出是哪一个、为什么，而不是只留一行宿主日志。
   */
  const reload = async (): Promise<{ loaded: string[]; failed: Record<string, string> }> => {
    closeHosts();
    loaded.clear();
    configs.clear();
    const loadedIds: string[] = [];
    const failed: Record<string, string> = {};
    const raw = readConfig(db);
    // ⚠️ reload 必带 cache-bust（2026-12-14）：不带的后果是「升级安装态/改插件后
    // 点重载看似成功、实际跑的还是旧代码」——ESM 按 URL 缓存模块，磁盘字节换了、
    // URL 没换 ⇒ import() 返回旧模块。时间戳让每次 reload 的 URL 都不同。
    const bust = Date.now().toString(36);
    for (const [provider, config] of Object.entries(raw)) {
      configs.set(provider, config);
      try {
        const one = await loadOne(config, baseDir, bust, provider, renewCredentialOf, settingOf, caps, clientOf);
        loaded.set(provider, {
          config,
          hooks: one.hooks,
          ...(one.bunHost ? { bunHost: one.bunHost } : {}),
          ...(await familyEntryOf(provider, one.hooks)),
        });
        loadedIds.push(provider);
      } catch (err) {
        failed[provider] = err instanceof Error ? err.message : String(err);
        console.warn(`[as-one] 插件 provider ${provider} 加载失败 (${config.spec}):`, err);
      }
    }
    return { loaded: loadedIds, failed };
  };

  await refresh();

  return {
    hooksOf: (provider) => loaded.get(provider)?.hooks,
    configOf: (provider) => configs.get(provider),
    modelMapOf: (provider) => configs.get(provider)?.modelMap,
    bunHostOf: (provider) => loaded.get(provider)?.bunHost,
    familyOf: (provider): WireFamily | undefined => {
      const one = loaded.get(provider);
      if (!one) return undefined;
      // ① 手动兜底优先：插件没写 npm、或 npm 认不出时由配置指定方言。
      const explicit = one.config.family;
      if (explicit !== undefined) return explicit;
      // ② 正路：加载期由 async config 钩子算好缓存的线族（providerConfigOf）。
      //    这是 magpie 唯一声明方言的地方（无 api_style 字段），见设计文档 §2.2。
      return one.family;
    },
    familyOfModel: (provider, model): WireFamily | undefined => {
      const one = loaded.get(provider);
      if (!one) return undefined;
      // 优先级（用户 2026-12-14 定案，**写死**）：
      //   手动 modelFamilies > 插件逐模型 npm > 手动 family > 插件 provider 级 npm > 回落 chat
      //
      // ①② 在本函数返回；③④⑤ 交给调用方：网关的 pluginFamilyForOf 先问
      // familyOfModel 再问 familyOf，familyOf 里已有 ③ 手动 family 与 ④ 插件
      // provider 级 npm，最后才由 wireFamilyOf 回落 chat。所以这里**只**负责
      // 前两级，返回 undefined 就是「本模型没有覆盖」的准确语义。
      //
      // ⚠️ 2026-12-14 改口：旧实现里「手动 provider 级 family」会**压掉**插件逐
      // 模型声明（`if (one.config.family !== undefined) return undefined`）。用户
      // 定案的优先级正好相反 —— 逐模型比 provider 级更具体，所以插件逐模型 npm
      // 仍要生效；手动 family 只在没有更具体的信息时兜底。
      const manual = one.config.modelFamilies?.[model];
      if (manual !== undefined) return manual;
      const declared = one.modelFamilies?.[model];
      return declared;
    },
    accountOf: async (provider, secret) => {
      const config = configs.get(provider);
      // ① 显式配置优先（用户明确填的账号形状，最高优先级）。
      //    api 型缺 key 时用凭据 secret 补上（老行为，不写日志）。
      if (config?.account) {
        if (config.account.type === "api" && !config.account.key && !config.account.apiKey) {
          return { ...config.account, type: "api", key: secret ?? undefined };
        }
        return config.account;
      }
      // ② 没有显式配置 → 去 credential 表按 secret 精确匹配组装（2026-12-14）。
      //    这是 trae/minimax 这类 OAuth 插件的唯一活路：它们只认
      //    {type:"oauth", access, refresh, deviceId, devicePrivateKey}，
      //    而网关兜底的 {type:"api", key} 会让 loader 返回 {} → baseURL 空 →
      //    URL 变成相对路径 /chat/completions（用户实机事故）。
      if (credentialsOf) {
        try {
          const rows = await credentialsOf(provider);
          const resolved = resolveAccountFromRows(rows, secret);
          if (resolved) return resolved;
        } catch {
          // 读凭据失败不阻断请求：回落 ③ 网关兜底（与改动前行为一致，不会更糟）。
        }
      }
      // ③ 交给调用方兜底 {type:"api", key:secret}。
      return undefined;
    },
    refresh,
    reload,
    close: () => {
      closeHosts();
      loaded.clear();
      configs.clear();
    },
  };
}
