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
