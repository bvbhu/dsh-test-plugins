/**
 * 端到端（插件模块 → 宿主 → 网关调度 → chunks）测试。
 *
 * 与 gateway-upstream-plugin.test.ts 的区别：那边直接注入 fake hooks，这里让
 * 网关钩子来自真实的 createPluginHost + 仓库外 .mjs 插件模块（动态 import），
 * 证明「宿主装配 → 网关分支 → 插件 fetch → SSE chunk」这条链是通的。
 *
 * 纪律：临时目录 + 假插件 + 不可达 base_url；插件 fetch 返回本地 SSE，不联网。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { InMemoryRouterDeps, Router, seededRandom } from "@as-one/core/src/router/router.js";
import { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { buildResolveUpstream, type UpstreamRuntime } from "./gateway-upstream.js";
import { createPluginHost, PLUGIN_PROVIDERS_KEY } from "./plugin-host.js";

let dir = "";
let db: AsOneDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-plugin-e2e-"));
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

function memoryVault(): CredentialVault {
  const rows = new Map<string, { provider: string; username: string; secret: string | null }>();
  return new CredentialVault({
    name: "memory",
    writable: true,
    list: async () => [],
    get: async (p, u) => {
      const row = rows.get(`${p}/${u}`);
      return row ? { provider: row.provider, username: row.username, secret: row.secret, refresh_secret: null, expires_at: null } : null;
    },
    put: async (r) => { rows.set(`${r.provider}/${r.username}`, r); },
    remove: async () => false,
  });
}

const ENDPOINT = {
  provider: "e2e-plugin",
  model: "plugin-model",
  credential_key: ["e2e-plugin", "user"],
  protocol: "plugin",
  base_url: "http://127.0.0.1:9/v1",
  concurrency: 4,
  supports_vision: false,
};

const SSE = 'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"e2e-ok"},"finish_reason":"stop"}]}\n\ndata: [DONE]\n\n';

function writePlugin(): string {
  const file = join(dir, "e2e-plugin.mjs");
  writeFileSync(
    file,
    [
      `export default async () => ({`,
      `  auth: {`,
      `    loader: async () => ({`,
      `      baseURL: "http://127.0.0.1:9/v1",`,
      `      headers: { "x-e2e-plugin": "1" },`,
      `      fetch: async () => new Response(${JSON.stringify(SSE)}, {`,
      `        status: 200,`,
      `        headers: { "content-type": "text/event-stream" },`,
      `      }),`,
      `    }),`,
      `  },`,
      `});`,
      ``,
    ].join("\n"),
    "utf8",
  );
  return file;
}

describe("端到端：插件模块 → 宿主 → 网关 → chunks", () => {
  it("createPluginHost 装配的 hooks 驱动网关 stream() 并产出 chunk", async () => {
    const spec = writePlugin();
    db.setting.set(PLUGIN_PROVIDERS_KEY, JSON.stringify({ "e2e-plugin": { spec } }));
    const pluginHost = await createPluginHost(db, { baseDir: dir });

    const scheduler = new Scheduler({
      getSetting: () => null,
      setSetting: () => {},
      logicalModelRow: () => null,
      membersOf: () => [],
      endpointChain: () => [{ endpoint: ENDPOINT }] as never,
      directChain: () => [],
      quotas: () => ({}),
      settings: () => ({}),
      ttftHistoryOf: () => new Map(),
    });
    const router = new Router(new InMemoryRouterDeps(), {
      clock: { wallNow: () => 0, monoNow: () => 0 },
      rng: seededRandom(1),
    });
    const runtime: UpstreamRuntime = {
      scheduler,
      router,
      vault: memoryVault(),
      registry: {} as UpstreamRuntime["registry"],
      pluginHooksOf: (provider) => pluginHost.hooksOf(provider),
      pluginAccountOf: (provider, secret) => pluginHost.accountOf(provider, secret),
      pluginModelMapOf: (provider) => pluginHost.modelMapOf(provider),
    };

    const got: string[] = [];
    for await (const chunk of buildResolveUpstream(runtime)("logical-model")!.stream({
      messages: [{ role: "user", content: "hi" }],
      model: "logical-model",
      stream: true,
    })) {
      got.push(chunk.choices?.[0]?.delta?.content ?? "");
    }
    expect(got.join("")).toBe("e2e-ok");
    pluginHost.close();
  });
});

/**
 * 回归：**OAuth 插件出站 URL 必须是绝对地址**（2026-12-14 trae 实机事故）。
 *
 * 事故链（用户实测 `Failed to parse URL from /chat/completions`）：
 *   accountOf 只读显式 config.account → 网关兜底 `{type:"api", key}` →
 *   trae 的 fromAuth() 只认 `{type:"oauth", access, refresh, deviceId…}` →
 *   loader 返回 `{}` → baseURL 空 → pluginUrlOf("") = "/chat/completions" → 解析失败。
 *
 * 这条测试用**模拟 trae 的真实 loader**（只认 oauth、缺字段就返回 {}）钉死整条链：
 * 账号来自 credential 表（按 secret 匹配）→ loader 拿到 oauth → 拼出绝对 URL。
 */
describe("端到端：OAuth 插件（trae 形态）出站 URL 必须是绝对地址", () => {
  /** 模拟 trae 插件：fromAuth 只认 oauth，缺 access/refresh 就返回 {}。 */
  function writeOAuthPlugin(): string {
    const file = join(dir, "trae-like.mjs");
    writeFileSync(
      file,
      [
        `export default async () => ({`,
        `  auth: {`,
        `    loader: async (getAuth) => {`,
        `      const a = await getAuth();`,
        `      // trae 的 fromAuth() 口径：非 oauth 或没有 access 一律不认。`,
        `      if (!a || a.type !== "oauth" || !a.access) return {};`,
        `      return {`,
        `        baseURL: "https://trae-cn.example/v1",`,
        `        headers: { "x-trae-device": String(a.deviceId ?? "") },`,
        `        fetch: async (input) => {`,
        `          // 把收到的 URL 回显出来，供断言绝对地址。`,
        `          return new Response(JSON.stringify({ seenUrl: String(input) }), {`,
        `            status: 200,`,
        `            headers: { "content-type": "application/json" },`,
        `          });`,
        `        },`,
        `      };`,
        `    },`,
        `  },`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );
    return file;
  }

  it("loader 拿到 oauth 账号后，createPluginFetch 拼出绝对 URL（不含 Failed to parse 路径）", async () => {
    const spec = writeOAuthPlugin();
    db.setting.set(PLUGIN_PROVIDERS_KEY, JSON.stringify({ "trae-cn": { spec } }));

    // 凭据来自 credential 表的形态：OAuth 型（有 refreshSecret）+ raw 里的设备字段。
    const pluginHost = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async (provider) =>
        provider === "trae-cn"
          ? [
              {
                username: "trae-cn",
                secret: "sk-test-access",
                refreshSecret: "sk-test-refresh",
                expiresAt: 1_800_000_000,
                raw: { deviceId: "dev-e2e", devicePrivateKey: "pk-e2e", uid: "uid-e2e" },
              },
            ]
          : [],
    });

    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const hooks = pluginHost.hooksOf("trae-cn");
    expect(hooks).toBeDefined();
    const account = (await pluginHost.accountOf("trae-cn", "sk-test-access")) ?? {};
    // 前置：组装出来的确实是 oauth 账号（否则后面的断言证明不了问题已修）。
    expect(account.type).toBe("oauth");

    const fetchFn = createPluginFetch({
      hooks: hooks!,
      account,
      family: "chat",
      modelMap: undefined,
    });
    const res = await fetchFn("", {
      method: "POST",
      body: JSON.stringify({ model: "m", messages: [], stream: false }),
    });
    const body = (await res.json()) as { seenUrl: string };
    // ⚠️ 本次事故的直接回归点：必须是**绝对 URL**。
    expect(body.seenUrl).toEqual("https://trae-cn.example/v1/chat/completions");
    expect(body.seenUrl.startsWith("/")).toBe(false);
    expect(body.seenUrl).not.toContain("Failed to parse");

    pluginHost.close();
  });

  it("反证：没有 credential 可组装时，URL 退化成相对路径并抛 Failed to parse（即事故形态）", async () => {
    const spec = writeOAuthPlugin();
    db.setting.set(PLUGIN_PROVIDERS_KEY, JSON.stringify({ "trae-cn": { spec } }));
    // 不注入 credentialsOf：accountOf 返回 undefined，网关兜底 api 型。
    const pluginHost = await createPluginHost(db, { baseDir: dir });
    const { createPluginFetch } = await import("@as-one/core/src/connectors/plugin-bridge.js");
    const hooks = pluginHost.hooksOf("trae-cn");
    const account = (await pluginHost.accountOf("trae-cn", "sk-test-access")) ?? {
      type: "api",
      key: "sk-test-access",
    };
    expect(account.type).toBe("api");

    const fetchFn = createPluginFetch({ hooks: hooks!, account, family: "chat" });
    // 插件认不出 api 型 → loader 返回 {} → baseURL 空 → pluginUrlOf("") 给相对路径
    // → undici 当场抛 `Failed to parse URL from /chat/completions`。
    //
    // ⚠️ 这条用例的价值正是「复现事故」：它证明上一条用例的绝对 URL 断言不是
    // 空断言 —— 修之前这里必然抛，修之后（注入 credentialsOf）上一态变成绝对地址。
    await expect(
      fetchFn("", {
        method: "POST",
        body: JSON.stringify({ model: "m", messages: [], stream: false }),
      }),
    ).rejects.toThrow(/Failed to parse URL from \/chat\/completions/);

    pluginHost.close();
  });
});
