/**
 * Bun stdio 插件宿主回归测试（用户 m02230 定案「都做」）。
 *
 * 判据：只在 Bun 里能跑的插件（引用 `Bun.version`）经子进程加载，loader 返回的
 * fetch 能流式回传 SSE；`runtime:"auto"` 的 Node 尝试失败后自动退到 Bun。
 *
 * 纪律：临时目录 + 假插件 + dummy key；插件 fetch 返回本地假响应，不发真实网络。
 * 本机没有 bun 时整组 skip（pnpm verify 不长红）。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { loadPluginAuth } from "@as-one/core/src/connectors/plugin-bridge.js";
import { BunPluginHost, findBunExecutable } from "./plugin-bun-host.js";
import { createPluginHost, PLUGIN_PROVIDERS_KEY } from "./plugin-host.js";

const HAS_BUN = findBunExecutable() !== null;

let dir = "";
let db: AsOneDatabase;
const hosts: BunPluginHost[] = [];

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-bun-plugin-"));
  db = openDatabase(":memory:");
});

afterEach(() => {
  for (const host of hosts.splice(0)) host.close();
  db.close();
  // Bun 子进程的 cwd 就在 dir 里，kill 后句柄释放有延迟 → rmSync 带重试。
  rmSync(dir, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
});

/** 纯 Bun 插件：Node 下 `Bun.version` 直接 ReferenceError，只能走子进程。 */
function writeBunOnlyPlugin(name: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(
    file,
    [
      `export default async (_input, options) => {`,
      `  const version = Bun.version;`,
      `  return {`,
      `    auth: {`,
      `      loader: async () => ({`,
      `        baseURL: "http://127.0.0.1:9/v1",`,
      `        apiKey: "sk-test-bun",`,
      `        headers: { "x-bun-version": version, "x-plugin-opt": String(options.tag ?? "") },`,
      `        fetch: async () => new Response(`,
      `          'data: {"id":"c1","object":"chat.completion.chunk","created":1,"model":"m","choices":[{"index":0,"delta":{"role":"assistant","content":"bun-ok"},"finish_reason":"stop"}]}\\n\\ndata: [DONE]\\n\\n',`,
      `          { status: 200, headers: { "content-type": "text/event-stream" } },`,
      `        ),`,
      `      }),`,
      `    },`,
      `  };`,
      `};`,
      ``,
    ].join("\n"),
    "utf8",
  );
  return file;
}

describe.skipIf(!HAS_BUN)("Bun stdio 插件宿主", () => {
  it("直接加载 Bun 专属插件 → loader 签名选项 → fetch 流式回传 SSE", async () => {
    const spec = writeBunOnlyPlugin("direct");
    const host = await BunPluginHost.create({ spec, options: { tag: "opt" } });
    hosts.push(host);

    const loaded = await host.load({ type: "api", key: "sk-test-account" }, {});
    expect(loaded.baseURL).toBe("http://127.0.0.1:9/v1");
    expect(loaded.hasFetch).toBe(true);
    expect(loaded.headers["x-bun-version"]).toBeTruthy();
    expect(loaded.headers["x-plugin-opt"]).toBe("opt");

    const res = await host.fetch(
      { type: "api", key: "sk-test-account" },
      {},
      "http://127.0.0.1:9/v1/chat/completions",
      { method: "POST", headers: { accept: "text/event-stream" }, body: "{}" },
    );
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("bun-ok");
  });

  it("createPluginHost 的 runtime:'bun' 把子进程宿主接进插件钩子", async () => {
    const spec = writeBunOnlyPlugin("via-host");
    db.setting.set(
      PLUGIN_PROVIDERS_KEY,
      JSON.stringify({ "bun-provider": { spec, runtime: "bun", options: { tag: "via" } } }),
    );
    const pluginHost = await createPluginHost(db, { baseDir: dir });
    const hooks = pluginHost.hooksOf("bun-provider");
    expect(hooks?.auth?.loader).toBeTypeOf("function");

    const opts = await loadPluginAuth(hooks!, { type: "api", key: "sk-test-account" }, {});
    expect(opts.baseURL).toBe("http://127.0.0.1:9/v1");
    expect(opts.fetch).toBeTypeOf("function");
    const res = await opts.fetch!("http://127.0.0.1:9/v1/chat/completions", {
      method: "POST",
      body: "{}",
    });
    expect(await res.text()).toContain("bun-ok");
    pluginHost.close();
  });

  it("runtime:'auto'：Node import 失败后自动退到 Bun", async () => {
    const spec = writeBunOnlyPlugin("auto");
    db.setting.set(
      PLUGIN_PROVIDERS_KEY,
      JSON.stringify({ "auto-provider": { spec, runtime: "auto", options: { tag: "auto" } } }),
    );
    const pluginHost = await createPluginHost(db, { baseDir: dir });
    expect(pluginHost.hooksOf("auto-provider")?.auth?.loader).toBeTypeOf("function");
    pluginHost.close();
  });
});
