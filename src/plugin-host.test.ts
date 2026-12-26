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
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";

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
    expect(await host.accountOf("demo", "sk-test-secret")).toBeUndefined();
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
    expect(await host.accountOf("provider-c", "sk-test-secret")).toEqual({
      type: "api",
      key: "sk-test-secret",
    });
    expect(await host.accountOf("provider-d", "sk-test-secret")).toEqual({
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

/**
 * 线族解析的优先级（用户 2026-12-14 定案，**写死在注释里**）：
 *   手动 modelFamilies > 插件逐模型 npm > 手动 family > 插件 provider 级 npm > 回落 chat
 *
 * 为什么要钉死：四条来源里有两条来自第三方插件（可能改版本就不声明了），
 * 两条来自用户配置。顺序错一位，minimax/astudio 会被发去 /chat/completions
 * （400），workbuddy 的 Claude 模型会被发去 chat（500）。
 */
describe("线族解析优先级（family / modelFamilies）", () => {
  /**
   * 写一个在 `config` 钩子里声明方言的假插件。
   * @param cfgBody config 钩子函数体的 JS 源码（拿 cfg 写 cfg.provider[id]）
   */
  function writeDialectPlugin(name: string, cfgBody: string): string {
    const file = join(dir, `${name}.mjs`);
    writeFileSync(
      file,
      [
        `export default async () => ({`,
        `  config: async (cfg) => {`,
        `    cfg.provider ??= {}`,
        cfgBody,
        `  },`,
        `  auth: { loader: async () => ({ apiKey: "k" }) },`,
        `});`,
      ].join("\n"),
      "utf8",
    );
    return file;
  }

  it("插件 provider 级 npm 推导方言（minimax 形态：anthropic）", async () => {
    const spec = writeDialectPlugin(
      "npm-anthropic",
      `    cfg.provider["dialect"] = { npm: "@ai-sdk/anthropic" }`,
    );
    setConfig({ dialect: { spec } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.familyOf("dialect")).toBe("anthropic");
    // 没逐模型声明 → 该模型没有覆盖，由调用方回落到 provider 级。
    expect(host.familyOfModel("dialect", "any-model")).toBeUndefined();
    host.close();
  });

  it("插件不写 npm（workrally 形态）→ familyOf 返回 undefined（网关回落 chat）", async () => {
    const spec = writeDialectPlugin(
      "no-npm",
      `    cfg.provider["workrally"] = { name: "WorkRally", api: { url: "http://127.0.0.1:9/v1" } }`,
    );
    setConfig({ workrally: { spec } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.familyOf("workrally")).toBeUndefined();
    expect(host.familyOfModel("workrally", "any-model")).toBeUndefined();
    host.close();
  });

  it("插件不写 npm 时，手动 family 兜底生效（这是 astudio/minimax 的保险）", async () => {
    const spec = writeDialectPlugin("manual-family", `    cfg.provider["p"] = { name: "P" }`);
    setConfig({ p: { spec, family: "responses" } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.familyOf("p")).toBe("responses");
    host.close();
  });

  it("手动 modelFamilies 生效，未覆盖的模型准确回落 undefined（由 familyOf 决定）", async () => {
    const spec = writeDialectPlugin(
      "manual-models",
      `    cfg.provider["wb"] = { npm: "@ai-sdk/openai-compatible" }`,
    );
    setConfig({
      wb: { spec, modelFamilies: { "claude-x": "anthropic" } },
    });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.familyOfModel("wb", "claude-x")).toBe("anthropic");
    expect(host.familyOfModel("wb", "glm-5.3")).toBeUndefined();
    // provider 级仍是插件声明的 chat 族。
    expect(host.familyOf("wb")).toBe("chat");
    host.close();
  });

  it("优先级 ①：手动 modelFamilies 压过插件逐模型声明", async () => {
    const spec = writeDialectPlugin(
      "conflict-models",
      [
        `    cfg.provider["p"] = { npm: "@ai-sdk/openai-compatible", models: {`,
        `      "m1": { provider: { npm: "@ai-sdk/anthropic" } },`,
        `    } }`,
      ].join("\n"),
    );
    setConfig({ p: { spec, modelFamilies: { m1: "chat" } } });
    const host = await createPluginHost(db, { baseDir: dir });
    // 插件说 anthropic，手动说 chat → 手动赢。
    expect(host.familyOfModel("p", "m1")).toBe("chat");
    host.close();
  });

  it("优先级 ②：插件逐模型声明仍生效，不被手动 provider 级 family 压掉（2026-12-14 改口）", async () => {
    const spec = writeDialectPlugin(
      "conflict-provider",
      [
        `    cfg.provider["p"] = { npm: "@ai-sdk/openai-compatible", models: {`,
        `      "claude-y": { provider: { npm: "@ai-sdk/anthropic" } },`,
        `    } }`,
      ].join("\n"),
    );
    setConfig({ p: { spec, family: "chat" } });
    const host = await createPluginHost(db, { baseDir: dir });
    // 逐模型（插件声明）比 provider 级（手动）更具体 → 逐模型赢。
    expect(host.familyOfModel("p", "claude-y")).toBe("anthropic");
    // 其它模型回落手动 provider 级。
    expect(host.familyOfModel("p", "glm-5.3")).toBeUndefined();
    expect(host.familyOf("p")).toBe("chat");
    host.close();
  });

  it("非法 family / modelFamilies 值被收窄，不猜（按没填处理）", async () => {
    const spec = writeDialectPlugin("bad-values", `    cfg.provider["p"] = { name: "P" }`);
    setConfig({
      p: {
        spec,
        family: "grpc",
        modelFamilies: { m1: "bogus", m2: "anthropic", "": "chat" },
      },
    });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(host.familyOf("p")).toBeUndefined();
    expect(host.familyOfModel("p", "m1")).toBeUndefined();
    // 合法项保留，空模型名丢弃。
    expect(host.familyOfModel("p", "m2")).toBe("anthropic");
    host.close();
  });
});

describe("accountOf：按 secret 从 credential 组装插件账号（2026-12-14 修 trae 出站事故）", () => {
  const oauthRow = {
    username: "trae",
    secret: "sk-test-access",
    refreshSecret: "sk-test-refresh",
    expiresAt: 1_800_000_000,
    raw: { uid: "uid-1", accountId: "acc-1", deviceId: "dev-1", devicePrivateKey: "pk-1" },
  };

  it("OAuth 型：type=oauth，access/refresh/deviceId 全都给到（trae fromAuth 只认这些）", async () => {
    const host = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async (provider) => (provider === "trae" ? [oauthRow] : []),
    });
    const account = await host.accountOf("trae", "sk-test-access");
    expect(account).toBeDefined();
    // ⚠️ type 必须是 oauth：给 api 会让 trae 的 fromAuth() 返回 null → baseURL 空。
    expect(account?.type).toBe("oauth");
    expect(account?.access).toBe("sk-test-access");
    expect(account?.refresh).toBe("sk-test-refresh");
    expect(account?.expires).toBe(1_800_000_000);
    // raw 展开：deviceId / devicePrivateKey 是 trae 签名的必需字段。
    expect(account?.deviceId).toBe("dev-1");
    expect(account?.devicePrivateKey).toBe("pk-1");
    expect(account?.uid).toBe("uid-1");
    host.close();
  });

  it("api 型（无 refresh）：type=api，key/access/cookie 同值", async () => {
    const host = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async () => [
        { username: "acc", secret: "sk-test-key", refreshSecret: null, expiresAt: null, raw: {} },
      ],
    });
    const account = await host.accountOf("p", "sk-test-key");
    expect(account?.type).toBe("api");
    expect(account?.key).toBe("sk-test-key");
    expect(account?.access).toBe("sk-test-key");
    expect(account?.cookie).toBe("sk-test-key");
    expect(account?.refresh).toBeUndefined();
    host.close();
  });

  it("多账号：按 secret 精确命中，绝不取第一条（防串号）", async () => {
    const rows = [
      { username: "acc-a", secret: "sk-a", refreshSecret: "r-a", expiresAt: null, raw: { uid: "uid-a" } },
      { username: "acc-b", secret: "sk-b", refreshSecret: "r-b", expiresAt: null, raw: { uid: "uid-b" } },
    ];
    const host = await createPluginHost(db, { baseDir: dir, credentialsOf: async () => rows });
    // 传 B 的 secret 必须拿到 B 的账号，不能是 A。
    const b = await host.accountOf("p", "sk-b");
    expect(b?.username).toBe("acc-b");
    expect(b?.access).toBe("sk-b");
    expect(b?.uid).toBe("uid-b");
    const a = await host.accountOf("p", "sk-a");
    expect(a?.username).toBe("acc-a");
    expect(a?.uid).toBe("uid-a");
    host.close();
  });

  it("secret 匹配不到 / 无凭据 / secret 为空 → undefined（交网关兜底，不报错）", async () => {
    const host = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async () => [
        { username: "acc", secret: "sk-real", refreshSecret: null, expiresAt: null, raw: {} },
      ],
    });
    expect(await host.accountOf("p", "sk-unknown")).toBeUndefined();
    expect(await host.accountOf("p", null)).toBeUndefined();
    expect(await host.accountOf("p", "")).toBeUndefined();
    host.close();
  });

  it("未注入 credentialsOf 时只认显式配置（与改动前行为一致）", async () => {
    setConfig({ p: { spec: writeFakePlugin("no-vault"), account: { type: "api", key: "sk-explicit" } } });
    const host = await createPluginHost(db, { baseDir: dir });
    expect(await host.accountOf("p", "sk-other")).toEqual({ type: "api", key: "sk-explicit" });
    // 无显式配置 + 无注入 → undefined（网关兜底）。
    expect(await host.accountOf("q", "sk-other")).toBeUndefined();
    host.close();
  });

  it("显式 config.account 优先于 credential 组装（优先级 ①）", async () => {
    setConfig({ p: { spec: writeFakePlugin("explicit-wins"), account: { type: "api", key: "sk-explicit" } } });
    const host = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async () => [
        { username: "acc", secret: "sk-explicit", refreshSecret: "r", expiresAt: null, raw: { uid: "x" } },
      ],
    });
    const account = await host.accountOf("p", "sk-explicit");
    // 显式配置说 api → 即使凭据里有 refresh 也不擅自改成 oauth。
    expect(account?.type).toBe("api");
    expect(account?.key).toBe("sk-explicit");
    expect(account?.refresh).toBeUndefined();
    host.close();
  });

  it("读凭据抛错 → 回落 undefined，不阻断请求", async () => {
    const host = await createPluginHost(db, {
      baseDir: dir,
      credentialsOf: async () => {
        throw new Error("vault down");
      },
    });
    expect(await host.accountOf("p", "sk-any")).toBeUndefined();
    host.close();
  });
});

/**
 * 插件 401 续期通道（2026-12-16）：`renewCredentialOf` 经 `options.renewCredential`
 * 注入到插件工厂 —— 插件只拿到 `(username) => Promise<{access}|null>`，按显式
 * username 由宿主写回，绝不串号。这里以一个捕获 `options` 的假插件验证装配。
 */
describe("renewCredentialOf：插件 401 续期的宿主写回通道（2026-12-16）", () => {
  /** 假插件把工厂第二参的两根函数收集到 loader 返回的 headers 中供断言。 */
  function writeInspectPlugin(name: string): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(
      path,
      [
        `export default async (_input, options) => ({`,
        `  auth: {`,
        `    loader: async () => {`,
        `      const renew = options?.renewCredential;`,
        `      const probe = typeof renew === "function" ? await renew("acc-A") : null;`,
        `      return {`,
        `        baseURL: "http://127.0.0.1:9/v1",`,
        `        headers: {`,
        `          "x-has-renew": typeof renew,`,
        `          "x-renew-access": probe?.access ?? "",`,
        `        },`,
        `        fetch: async () => new Response("ok"),`,
        `      };`,
        `    },`,
        `  },`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );
    return path;
  }

  it("注入后插件能按 username 请求续期并拿到新 token", async () => {
    const seen: string[] = [];
    setConfig({ p: { spec: writeInspectPlugin("renew-injected") } });
    const host = await createPluginHost(db, {
      baseDir: dir,
      renewCredentialOf: async (provider, username) => {
        seen.push(`${provider}/${username}`);
        return { access: `fresh-${username}` };
      },
    });
    const hooks = host.hooksOf("p");
    const loaded = await hooks?.auth?.loader?.(async () => ({}));
    expect((loaded?.headers ?? {})["x-has-renew"]).toBe("function");
    expect((loaded?.headers ?? {})["x-renew-access"]).toBe("fresh-acc-A");
    expect(seen).toEqual(["p/acc-A"]);
    host.close();
  });

  it("未注入 renewCredentialOf → 插件 options 里没有 renewCredential（旧行为不变）", async () => {
    setConfig({ p: { spec: writeInspectPlugin("renew-absent") } });
    const host = await createPluginHost(db, { baseDir: dir });
    const hooks = host.hooksOf("p");
    const loaded = await hooks?.auth?.loader?.(async () => ({}));
    expect((loaded?.headers ?? {})["x-has-renew"]).toBe("undefined");
    expect((loaded?.headers ?? {})["x-renew-access"]).toBe("");
    host.close();
  });
});

/**
 * 只读宿主能力注入（2026-12-20，插件迁出）：`sensenovaLoginFrozen` + `resetAtOf`
 * 经 `withProxyFetchOptions` 并进插件工厂 options。迁移后的 sensenova 插件在不
 * import core 的前提下靠这两个字段实现冻结判断与 429 恢复时刻查询。
 *
 * 纪律：假插件把 options 字段反射到 loader.headers 供断言，零网络。
 */
describe("宿主只读能力注入（2026-12-20，插件迁出）", () => {
  /** 假插件把 options 里的 caps 和调用结果写进 loader 返回的 headers。 */
  function writeCapsInspectPlugin(name: string): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(
      path,
      [
        `export default async (_input, options) => ({`,
        `  auth: {`,
        `    loader: async () => {`,
        `      const frozen = options?.sensenovaLoginFrozen;`,
        `      const resetAt =`,
        `        typeof options?.resetAtOf === "function"`,
        `          ? options.resetAtOf("sensenova", "u1")`,
        `          : "NO_FN";`,
        `      return {`,
        `        baseURL: "http://127.0.0.1:9/v1",`,
        `        headers: {`,
        `          "x-frozen-type": typeof frozen,`,
        `          "x-frozen": String(frozen),`,
        `          "x-reset-at": String(resetAt),`,
        `        },`,
        `        fetch: async () => new Response("ok"),`,
        `      };`,
        `    },`,
        `  },`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );
    return path;
  }

  it("createPluginHost 注入的 sensenovaLoginFrozen 是 boolean，resetAtOf 是可调函数", async () => {
    setConfig({ p: { spec: writeCapsInspectPlugin("caps-injected") } });
    const host = await createPluginHost(db, { baseDir: dir });
    const hooks = host.hooksOf("p");
    const loaded = await hooks?.auth?.loader?.(async () => ({}));
    const headers = loaded?.headers as Record<string, string> | undefined;
    // frozen：断言是 bool 而非函数（迁移插件按 `if (options.sensenovaLoginFrozen)`
    // 判断，传函数会恒为真），且值与 SENSENOVA_LOGIN_STATE.frozen 一致。
    expect(headers?.["x-frozen-type"]).toBe("boolean");
    expect(headers?.["x-frozen"]).toBe(String(SENSENOVA_LOGIN_STATE.frozen));
    // resetAtOf：函数被注入且可调（没写过额度快照 ⇒ null）。
    expect(headers?.["x-reset-at"]).not.toBe("NO_FN");
    host.close();
  });
});

/**
 * magpie client 注入（2026-12-26，trae 社区插件续期落库）：宿主把 magpie 契约的
 * `client`（auth.get/set）经工厂 options 注入 —— trae 社区包从工厂第一参解构
 * `client`，续期后 `client.auth.set` 写回 credential 行。老宿主不注入时插件
 * 拿不到 client（续期只在内存），插件侧据此降级。
 *
 * 纪律：假插件把 options.client 的形状反射进 loader.headers，零网络、零 vault。
 */
describe("magpie client 注入（2026-12-26，trae 续期落库）", () => {
  /** 假插件把 options.client 的形状写进 loader 返回的 headers。 */
  function writeClientInspectPlugin(name: string): string {
    const path = join(dir, `${name}.mjs`);
    writeFileSync(
      path,
      [
        `export default async (_input, options) => ({`,
        `  auth: {`,
        `    loader: async () => {`,
        `      const client = options?.client;`,
        `      return {`,
        `        baseURL: "http://127.0.0.1:9/v1",`,
        `        headers: {`,
        `          "x-has-client": String(!!client),`,
        `          "x-has-client-auth": String(!!client?.auth),`,
        `          "x-has-set": String(typeof client?.auth?.set),`,
        `          "x-has-get": String(typeof client?.auth?.get),`,
        `        },`,
        `        fetch: async () => new Response("ok"),`,
        `      };`,
        `    },`,
        `  },`,
        `});`,
        ``,
      ].join("\n"),
      "utf8",
    );
    return path;
  }

  it("注入 clientOf → 插件拿到带 auth.get/set 的 magpie client", async () => {
    setConfig({ p: { spec: writeClientInspectPlugin("client-injected") } });
    const host = await createPluginHost(db, {
      baseDir: dir,
      clientOf: () => ({
        auth: {
          get: async () => ({ access: "x" }),
          set: async () => undefined,
        },
      }),
    });
    const hooks = host.hooksOf("p");
    const loaded = await hooks?.auth?.loader?.(async () => ({}));
    const headers = loaded?.headers as Record<string, string> | undefined;
    expect(headers?.["x-has-client"]).toBe("true");
    expect(headers?.["x-has-client-auth"]).toBe("true");
    expect(headers?.["x-has-set"]).toBe("function");
    expect(headers?.["x-has-get"]).toBe("function");
    host.close();
  });

  it("未注入 clientOf → 插件拿不到 client（旧行为不变）", async () => {
    setConfig({ p: { spec: writeClientInspectPlugin("client-absent") } });
    const host = await createPluginHost(db, { baseDir: dir });
    const hooks = host.hooksOf("p");
    const loaded = await hooks?.auth?.loader?.(async () => ({}));
    const headers = loaded?.headers as Record<string, string> | undefined;
    expect(headers?.["x-has-client"]).toBe("false");
    host.close();
  });
});