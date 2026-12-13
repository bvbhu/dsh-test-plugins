/**
 * plugin-host 回归测试（用户 m02230 定案「都做」）。
 *
 * 判据：setting 表 `plugin.providers` 里的配置能被读出来、插件模块能被
 * 动态 import 并解析出 auth.loader、同步 getter 只从缓存返回；坏配置、
 * 加载失败都不能让宿主创建失败（网关其它 provider 不受影响）。
 *
 * 纪律：临时目录 + 假 .mjs 插件 + dummy key，全程不发真实网络、不碰用户账号。
 */

import { mkdtempSync, readFileSync, rmSync, writeFileSync, mkdirSync } from "node:fs";
import { tmpdir } from "node:os";
import { dirname, join } from "node:path";
import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import { createPluginHost, PLUGIN_PROVIDERS_KEY } from "./plugin-host.js";

let dir = "";
let db: AsOneDatabase;

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-plugin-host-"));
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
  rmSync(dir, { recursive: true, force: true });
});

/** 写一个纯 JS ESM 假插件：默认导出 async 工厂，返回 auth.loader。 */
function writeFakePlugin(name: string): string {
  const file = join(dir, `${name}.mjs`);
  writeFileSync(
    file,
    [
      `export default async () => ({`,
      `  auth: {`,
      `    methods: [{ type: "api", label: "key" }],`,
      `    loader: async (getAuth, provider) => {`,
      `      const account = await getAuth();`,
      `      return {`,
      `        baseURL: "http://127.0.0.1:9/v1",`,
      `        apiKey: account.key,`,
      `        headers: { "x-plugin-tag": String(provider?.tag ?? "") },`,
      `        fetch: async () => new Response("ok"),`,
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

function setConfig(value: unknown): void {
  db.setting.set(PLUGIN_PROVIDERS_KEY, JSON.stringify(value));
}

describe("createPluginHost", () => {
  it("无插件.providers 配置时不加载任何插件，getter 全空", async () => {
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.hooksOf("demo")).toBeUndefined();
    expect(host.modelMapOf("demo")).toBeUndefined();
    expect(host.configOf("demo")).toBeUndefined();
    expect(host.accountOf("demo", "sk-test-secret")).toBeUndefined();
    host.close();
  });

  it("读 setting 配置 → 动态 import 插件 → 同步 getter 拿到 auth.loader", async () => {
    const spec = writeFakePlugin("provider-a");
    setConfig({
      "provider-a": {
        spec,
        modelMap: { "as-one-model": "upstream-model" },
        provider: { tag: "from-config" },
      },
    });
    const host = await createPluginHost(db, { baseDir: dir });

    const hooks = host.hooksOf("provider-a");
    expect(hooks?.auth?.loader).toBeTypeOf("function");
    expect(host.modelMapOf("provider-a")).toEqual({ "as-one-model": "upstream-model" });
    expect(host.configOf("provider-a")?.spec).toBe(spec);
    expect(host.hooksOf("other-provider")).toBeUndefined();

    // 真调一次 loader：拿到插件签名 fetch，确认 provider 第二参与账号快照透传。
    const opts = await hooks!.auth!.loader!(
      async () => ({ type: "api", key: "sk-test-key" }),
      { tag: "from-config" },
    );
    expect(opts?.baseURL).toBe("http://127.0.0.1:9/v1");
    expect(opts?.apiKey).toBe("sk-test-key");
    expect((opts?.headers as Record<string, string>)["x-plugin-tag"]).toBe("from-config");
    expect(opts?.fetch).toBeTypeOf("function");
    host.close();
  });

  it("相对 spec 按 baseDir 解析；目录 spec 按 package.json exports[./server] 找入口", async () => {
    const entry = writeFakePlugin("server-entry");
    const pkgDir = join(dir, "pkg-plugin");
    mkdirSync(pkgDir);
    writeFileSync(
      join(pkgDir, "package.json"),
      JSON.stringify({ name: "fake-plugin", exports: { "./server": "./server-entry.mjs" } }),
      "utf8",
    );
    // 入口放包目录里，保证相对解析正确。
    const pkgEntry = join(pkgDir, "server-entry.mjs");
    writeFileSync(pkgEntry, readFileSync(entry, "utf8"), "utf8");
    setConfig({ "provider-b": { spec: "pkg-plugin" } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.hooksOf("provider-b")?.auth?.loader).toBeTypeOf("function");
    host.close();
  });

  it("resolveEntry 顺序：exports[./server] → main → exports[.] → index.*（对齐 magpie）", async () => {
    // 写一个「只有被加载到才会在 loader 里带标记」的假插件工厂，用标记区分入口。
    const writeMarked = (file: string, mark: string): void => {
      mkdirSync(dirname(file), { recursive: true });
      writeFileSync(
        file,
        `export default async () => ({ auth: { loader: async () => ({ apiKey: "${mark}" }) } });\n`,
        "utf8",
      );
    };
    const apiKeyOf = async (spec: string, pkg: Record<string, unknown>): Promise<string | undefined> => {
      const pkgDir = join(dir, spec);
      mkdirSync(pkgDir, { recursive: true });
      writeFileSync(join(pkgDir, "package.json"), JSON.stringify(pkg), "utf8");
      setConfig({ probe: { spec } });
      const host = await createPluginHost(db, { baseDir: dir });
      try {
        const hooks = host.hooksOf("probe");
        if (!hooks?.auth?.loader) return undefined;
        const opts = await hooks.auth.loader(async () => ({}), {});
        return opts?.apiKey;
      } finally {
        host.close();
      }
    };

    const all = "all";
    for (const [file, mark] of [
      ["server.mjs", "server"],
      ["main.mjs", "main"],
      ["dot.mjs", "dot"],
      ["index.mjs", "index"],
    ] as const) {
      writeMarked(join(dir, all, file), mark);
    }
    expect(
      await apiKeyOf(all, {
        main: "./main.mjs",
        exports: { "./server": "./server.mjs", ".": "./dot.mjs" },
      }),
    ).toBe("server");

    const noServer = "no-server";
    for (const [file, mark] of [
      ["main.mjs", "main"],
      ["dot.mjs", "dot"],
      ["index.mjs", "index"],
    ] as const) {
      writeMarked(join(dir, noServer, file), mark);
    }
    expect(
      await apiKeyOf(noServer, { main: "./main.mjs", exports: { ".": "./dot.mjs" } }),
    ).toBe("main");

    const noMain = "no-main";
    for (const [file, mark] of [
      ["dot.mjs", "dot"],
      ["index.mjs", "index"],
    ] as const) {
      writeMarked(join(dir, noMain, file), mark);
    }
    expect(await apiKeyOf(noMain, { exports: { ".": "./dot.mjs" } })).toBe("dot");

    const indexOnly = "index-only";
    writeMarked(join(dir, indexOnly, "index.mjs"), "index");
    expect(await apiKeyOf(indexOnly, {})).toBe("index");
  });

  it("account 显式配置优先；api 型缺 key 时用凭据 secret 兜底", async () => {
    setConfig({
      "provider-c": { spec: writeFakePlugin("provider-c"), account: { type: "api" } },
      "provider-d": { spec: writeFakePlugin("provider-d"), account: { type: "api", key: "sk-test-fixed" } },
    });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.accountOf("provider-c", "sk-test-secret")).toEqual({
      type: "api",
      key: "sk-test-secret",
    });
    expect(host.accountOf("provider-d", "sk-test-secret")).toEqual({
      type: "api",
      key: "sk-test-fixed",
    });
    host.close();
  });

  it("插件加载失败只跳过该 provider，不影响其它插件", async () => {
    const good = writeFakePlugin("good");
    setConfig({
      good: { spec: good },
      broken: { spec: join(dir, "not-exists.mjs") },
    });
    const warn = console.warn;
    const warnings: unknown[] = [];
    console.warn = (...args: unknown[]) => warnings.push(args.join(" "));
    try {
      const host = await createPluginHost(db, { baseDir: dir });
      expect(host.hooksOf("good")?.auth?.loader).toBeTypeOf("function");
      expect(host.hooksOf("broken")).toBeUndefined();
      expect(warnings.some((w) => String(w).includes("broken"))).toBe(true);
      host.close();
    } finally {
      console.warn = warn;
    }
  });

  it("refresh 重读 setting：新增插件生效、移除插件后 getter 变空", async () => {
    const spec = writeFakePlugin("refresh");
    setConfig({ refresh: { spec } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.hooksOf("refresh")?.auth?.loader).toBeTypeOf("function");

    setConfig({});
    await host.refresh();
    expect(host.hooksOf("refresh")).toBeUndefined();
    host.close();
  });

  it("坏 JSON 配置不抛异常，按空配置处理", async () => {
    db.setting.set(PLUGIN_PROVIDERS_KEY, "{not json");
    const warn = console.warn;
    console.warn = () => {};
    try {
      const host = await createPluginHost(db, { baseDir: dir });
      expect(host.hooksOf("anything")).toBeUndefined();
      host.close();
    } finally {
      console.warn = warn;
    }
  });
});
