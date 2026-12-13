/**
 * magpie 登录宿主回归测试（Phase 1）。
 *
 * 判据（任务 §6）：用**假插件钩子**跑完整登录流程 —— 不装真插件、不发网络；
 * 断言成功后 secretPresence 被刷新（含「先 syncRegistry 再探测」的顺序钉）；
 * 断言 authorize 抛错/超时时如实返回 failed。
 *
 * 纪律：MemoryCredentialBackend（core 的指定测试后端）+ dummy secret；
 * 超时注入毫秒级值跑超时分支，不等真实 120s。
 */

import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import { describe, expect, it, afterEach } from "vitest";

import { MemoryCredentialBackend, CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import {
  createPluginLoginHost,
  pluginModelCapabilitiesOf,
  type PluginLoginHost,
  type PluginLoginTimeouts,
} from "./plugin-login-host.js";
import { BunPluginHost, findBunExecutable, type BunPluginRpcPort } from "./plugin-bun-host.js";

/** 假插件钩子：五条登录方法 + provider.models，覆盖 api/oauth×code/auto/抛错/卡死。 */
function fakeHooks(): PluginBridgeHooks {
  return {
    auth: {
      methods: [
        {
          type: "api",
          label: "API Key",
          prompts: [{ type: "password", key: "key", message: "输入 API Key" }],
          authorize: async (inputs: Record<string, unknown>) => ({
            type: "success",
            key: String(inputs.key),
            uid: `u-${String(inputs.key)}`,
          }),
        },
        {
          type: "oauth",
          label: "短信登录",
          prompts: [{ type: "text", key: "phone", message: "手机号" }],
          authorize: async (inputs: Record<string, unknown>) => ({
            url: `https://auth.example.com/authorize?phone=${String(inputs.phone)}`,
            instructions: "在打开的页面完成验证，把收到的验证码粘回来",
            method: "code",
            opened: true,
            callback: async (code?: string) =>
              code === "654321"
                ? {
                    type: "success",
                    access: "access-token-1",
                    refresh: "refresh-token-1",
                    expires: 1893456000000,
                    uid: `u-${String(inputs.phone)}`,
                  }
                : { type: "failed", error: "验证码错误" },
          }),
        },
        {
          type: "oauth",
          label: "免登录",
          prompts: [],
          authorize: async () => ({
            url: "https://auth.example.com/auto",
            instructions: "正在自动完成登录",
            method: "auto",
            callback: async () => ({ type: "success", access: "auto-access", uid: "u-auto" }),
          }),
        },
        {
          type: "api",
          label: "抛错的方法",
          prompts: [{ type: "text", key: "x", message: "任意" }],
          authorize: async () => {
            throw new Error("上游登录接口挂了");
          },
        },
        {
          type: "api",
          label: "卡死的方法",
          prompts: [{ type: "text", key: "x", message: "任意" }],
          authorize: (_inputs: unknown, opts?: { signal?: AbortSignal }) =>
            new Promise((_resolve, reject) => {
              // 只理会 abort —— 模拟不理会超时 race 的插件（宿主兜底路径）。
              opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
            }),
        },
        {
          type: "oauth",
          label: "卡住的回调",
          prompts: [],
          authorize: async () => ({
            url: "https://auth.example.com/code",
            instructions: "粘验证码",
            method: "code",
            callback: (_code?: string, opts?: { signal?: AbortSignal }) =>
              new Promise((_resolve, reject) => {
                opts?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
              }),
          }),
        },
      ],
      // loader 只是让形状完整（登录宿主不调它）。
      loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
    },
    provider: {
      id: "demo",
      models: async () => ({ "m-1": { name: "模型一" }, "m-2": { name: "模型二" } }),
    },
  };
}

interface Fixture {
  host: PluginLoginHost;
  vault: CredentialVault;
  secretPresence: Map<string, boolean>;
  /** registry.listAccounts 的替身：syncRegistry 没跑过之前必须返回空（顺序钉）。 */
  registrySynced: () => boolean;
  /** ensureProvider 的调用记录（断言落库前补建了 provider 行）。 */
  ensureProviderCalls: string[];
}

/** 每个用例独立宿主 + 独立 vault —— provider 用例间互不串味。 */
function makeFixture(
  providerId = "demo",
  overrides: { hooks?: PluginBridgeHooks; bunHostOf?: (pid: string) => BunPluginRpcPort | undefined; timeouts?: PluginLoginTimeouts } = {},
): Fixture {
  const vault = new CredentialVault(new MemoryCredentialBackend());
  const secretPresence = new Map<string, boolean>();
  let registrySynced = false;
  // 「注册表里的账号」影子：vault.put 落一行就登记一行（真实 registry 是重投影后
  // 从库里读，这里用同步影子等价模拟 —— listAccounts 是同步签名）。
  const accountsInRegistry: string[] = [];
  /** ensureProvider 被调用过的 provider（断言「落库前补建 provider 行」）。 */
  const ensureProviderCalls: string[] = [];
  vault.onChange((events) => {
    for (const e of events) {
      if (e.type === "put" && e.provider === providerId && !accountsInRegistry.includes(e.username)) {
        accountsInRegistry.push(e.username);
      }
    }
  });
  const host = createPluginLoginHost({
    hooksOf: (pid) => (pid === providerId ? overrides.hooks ?? fakeHooks() : undefined),
    ...(overrides.bunHostOf ? { bunHostOf: overrides.bunHostOf } : {}),
    vault,
    syncRegistry: () => {
      registrySynced = true;
    },
    secretPresence,
    // ⚠️ 顺序钉（2026-12-13 修复的回归钉）：syncRegistry 之前返回空 —— 若有人把
    // 顺序反了（先探测再 syncRegistry），presence 永远写不进去，下面的断言必红。
    listAccounts: (pid) => (pid === providerId && registrySynced ? accountsInRegistry : []),
    // provider 行补建（credential.provider 外键）：记一次调用即可 —— 真实实现
    // 是幂等 insert，这里只要证明「落库前确实调了」。
    ensureProvider: (pid) => {
      if (pid === providerId) ensureProviderCalls.push(pid);
    },
    timeouts: overrides.timeouts ?? { authorizeMs: 60, callbackMs: 60, modelsMs: 500, authMethodsMs: 500 },
  });
  return {
    host,
    vault,
    secretPresence,
    registrySynced: () => registrySynced,
    ensureProviderCalls,
  };
}

describe("createPluginLoginHost（假插件钩子，零网络）", () => {
  it("api 型直接成功 → 凭据落库 + secretPresence 刷新（顺序钉）", async () => {
    const f = makeFixture();
    const res = await f.host.pluginLogin("demo", 0, { key: "sk-1" });
    expect(res.ok).toBe(true);
    expect(res.session?.state).toBe("success");
    expect(res.session?.username).toBe("demo"); // 第一账号 = providerId（magpie 键规则）

    const row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("sk-1");
    expect(row?.raw?.uid).toBe("u-sk-1"); // 身份字段进 raw_json（重登判重用）

    // 成功后密钥在场必须刷新 —— 否则账号进不了调度链（404「未知模型」）。
    expect(f.registrySynced()).toBe(true);
    expect(f.secretPresence.get("demo/demo")).toBe(true);
    // provider 行必须在落库前补建：credential.provider 是外键，不补必撞
    // FOREIGN KEY constraint failed（真机首次登录 DuckAI 实测）。
    expect(f.ensureProviderCalls).toContain("demo");
  });

  it("oauth+code：authorize 回重定向 → awaiting_code → 粘码 → 落库（access/refresh/expires）", async () => {
    const f = makeFixture();
    const res = await f.host.pluginLogin("demo", 1, { phone: "13800000000" });
    expect(res.ok).toBe(true);
    expect(res.session?.state).toBe("awaiting_code");
    expect(res.session?.needsCode).toBe(true);
    expect(res.session?.url).toContain("auth.example.com/authorize");
    expect(res.session?.opened).toBe(true); // 插件自己开了浏览器 → 面板不重复开
    // 视图不泄漏任何令牌材料。
    expect(JSON.stringify(res.session)).not.toContain("access-token");
    expect(JSON.stringify(res.session)).not.toContain("refresh");

    const sessionId = res.session!.sessionId;
    const done = await f.host.pluginLoginCallback(sessionId, "654321");
    expect(done.ok).toBe(true);
    expect(done.session?.state).toBe("success");
    expect(done.session?.username).toBe("demo");

    const row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("access-token-1"); // oauth 用 access 落 secret 列
    expect(row?.refreshSecret).toBe("refresh-token-1");
    expect(row?.expiresAt).toBe(1893456000); // magpie 毫秒 → 库里是秒
    expect(f.secretPresence.get("demo/demo")).toBe(true);
  });

  it("oauth+auto：立即返回带 URL 的会话，callback 后台完成落库（2026-12-13 改）", async () => {
    const f = makeFixture();
    const res = await f.host.pluginLogin("demo", 2, {});
    expect(res.ok).toBe(true);
    // 新语义：authorize 返回后**立即**把 URL 交给调用方（不等 callback ——
    // phanthycode 实测用户拿不到 URL 只能干等超时）。state 停在 polling。
    expect(res.session?.state).toBe("polling");
    expect(res.session?.url).toContain("auth.example.com/auto");
    // callback 在后台跑：等一小会儿后凭据应已落库。
    for (let i = 0; i < 100; i += 1) {
      const rows = await f.vault.list("demo");
      if (rows.length > 0) break;
      await new Promise((r) => setTimeout(r, 10));
    }
    const row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("auto-access");
  });

  it("authorize 抛错 → failed 如实带插件错误文案", async () => {
    const f = makeFixture();
    const res = await f.host.pluginLogin("demo", 3, { x: "1" });
    expect(res.session?.state).toBe("failed");
    expect(res.session?.error).toBe("上游登录接口挂了");
    expect((await f.vault.list("demo")).length).toBe(0); // 失败不落库
  });

  it("authorize 卡死 → 超时如实 failed（race 兜底，不等真实 120s）", async () => {
    const f = makeFixture();
    const res = await f.host.pluginLogin("demo", 4, { x: "1" });
    expect(res.session?.state).toBe("failed");
    expect(res.session?.error).toContain("超时");
  });

  it("callback 卡死 → 超时如实 failed；会话即删，二次提交报会话不存在", async () => {
    const f = makeFixture();
    const started = await f.host.pluginLogin("demo", 5, {});
    expect(started.session?.state).toBe("awaiting_code");
    const sessionId = started.session!.sessionId;
    const done = await f.host.pluginLoginCallback(sessionId, "111111");
    expect(done.session?.state).toBe("failed");
    expect(done.session?.error).toContain("超时");
    const again = await f.host.pluginLoginCallback(sessionId, "111111");
    expect(again.ok).toBe(false);
    expect(again.error).toContain("会话不存在");
  });

  it("callback 失败 → failed 带插件 error；二次提交报会话不存在", async () => {
    const f = makeFixture();
    const started = await f.host.pluginLogin("demo", 1, { phone: "13900000000" });
    const sessionId = started.session!.sessionId;
    const wrong = await f.host.pluginLoginCallback(sessionId, "000000");
    expect(wrong.session?.state).toBe("failed");
    expect(wrong.session?.error).toBe("验证码错误");
    const again = await f.host.pluginLoginCallback(sessionId, "654321");
    expect(again.ok).toBe(false);
  });

  it("取消：awaiting_code 会话 → failed「已取消」，后续 callback 报会话不存在", async () => {
    const f = makeFixture();
    const started = await f.host.pluginLogin("demo", 1, { phone: "13700000000" });
    const sessionId = started.session!.sessionId;
    const cancelled = await f.host.pluginLoginCancel(sessionId);
    expect(cancelled.session?.state).toBe("failed");
    expect(cancelled.session?.error).toBe("已取消");
    const after = await f.host.pluginLoginCallback(sessionId, "654321");
    expect(after.ok).toBe(false);
    expect(after.error).toContain("会话不存在");
    expect((await f.vault.list("demo")).length).toBe(0);
  });

  it("多账号：第二账号 demo#2；同 uid 重登复用座位（不另开 #3）", async () => {
    const f = makeFixture();
    const first = await f.host.pluginLogin("demo", 0, { key: "sk-1" });
    expect(first.session?.username).toBe("demo");
    const second = await f.host.pluginLogin("demo", 0, { key: "sk-2" });
    expect(second.session?.username).toBe("demo#2");
    // 同 uid（u-sk-2）重登 → 原位刷新，不开新座位。
    const again = await f.host.pluginLogin("demo", 0, { key: "sk-2" });
    expect(again.session?.username).toBe("demo#2");
    const rows = await f.vault.list("demo");
    expect(rows.map((r) => r.username).sort()).toEqual(["demo", "demo#2"]);
    // 两个账号的在场标记都刷新。
    expect(f.secretPresence.get("demo/demo")).toBe(true);
    expect(f.secretPresence.get("demo/demo#2")).toBe(true);
  });

  it("pluginMethods：元数据可渲染（prompts 保留、函数剥离）", async () => {
    const f = makeFixture();
    const res = await f.host.pluginMethods("demo");
    expect(res.ok).toBe(true);
    expect(res.methods).toHaveLength(6);
    expect(res.methods?.[0]).toMatchObject({ type: "api", label: "API Key" });
    expect(res.methods?.[0].prompts[0]).toMatchObject({ type: "password", key: "key" });
    // 函数字段（authorize/callback）绝不出现在面板视图里。
    expect(JSON.stringify(res.methods)).not.toContain("authorize");
    expect(JSON.stringify(res.methods)).not.toContain("callback");
  });

  it("pluginModels：调 provider.models → 模型 id 清单", async () => {
    const f = makeFixture();
    const res = await f.host.pluginModels("demo");
    expect(res.ok).toBe(true);
    expect(res.models).toEqual(["m-1", "m-2"]);
  });

  it("pluginModels：把 magpie 的 AI SDK 形状能力字段一并带出来（2026-12-13）", () => {
    // 真实 magpie 条目的形状（见 ~/.as-one/plugins/magpie-workrally/src/models.mjs
    // 的 chatModelEntry）：窗口在 limit.*，视觉在 capabilities.input.image。
    const caps = pluginModelCapabilitiesOf(
      {
        "deepseek-v4.1-flash-official": {
          id: "deepseek-v4.1-flash-official",
          name: "deepseek-v4.1-flash-official",
          limit: { context: 1048576, output: 128000 },
          capabilities: { reasoning: true, input: { text: true, image: true }, output: { text: true } },
        },
      },
      ["deepseek-v4.1-flash-official"],
    );
    expect(caps).toEqual({
      "deepseek-v4.1-flash-official": { context: 1048576, maxOutput: 128000, vision: true },
    });
  });

  it("pluginModelCapabilitiesOf：非正整数的窗口当没给，不写 0", () => {
    const caps = pluginModelCapabilitiesOf(
      { a: { id: "a", limit: { context: 0, output: -5 } } },
      ["a"],
    );
    // 一个有效字段都没有 → 整条不进结果
    expect(caps).toBeNull();
  });

  it("pluginModelCapabilitiesOf：视觉只认显式 true，false 与缺省都不声明", () => {
    const caps = pluginModelCapabilitiesOf(
      {
        yes: { id: "yes", capabilities: { input: { image: true } } },
        no: { id: "no", capabilities: { input: { image: false } } },
        none: { id: "none", capabilities: { input: { text: true } } },
      },
      ["yes", "no", "none"],
    );
    expect(caps).toEqual({ yes: { vision: true } });
  });

  it("pluginModelCapabilitiesOf：数组形态也接（宽容）", () => {
    const caps = pluginModelCapabilitiesOf(
      [{ id: "arr", limit: { context: 200000, output: 8192 } }],
      ["arr"],
    );
    expect(caps).toEqual({ arr: { context: 200000, maxOutput: 8192 } });
  });

  it("pluginModelCapabilitiesOf：name 与 id 相同不重复声明", () => {
    const caps = pluginModelCapabilitiesOf(
      { m: { id: "m", name: "m", limit: { context: 1000 } } },
      ["m"],
    );
    expect(caps).toEqual({ m: { context: 1000 } });
  });

  it("未配置的 provider / 越界 methodIndex / 缺项输入 → 如实报错", async () => {
    const f = makeFixture();
    const unknownProvider = await f.host.pluginLogin("nope", 0, {});
    expect(unknownProvider.ok).toBe(false);
    expect(unknownProvider.error).toContain("未加载");
    const oob = await f.host.pluginLogin("demo", 99, { x: "1" });
    expect(oob.ok).toBe(false);
    expect(oob.error).toContain("第 99 个登录方法");
    const missing = await f.host.pluginLogin("demo", 0, {});
    expect(missing.ok).toBe(false);
    expect(missing.error).toContain("输入 API Key");
  });
});

// ===========================================================================
// Bun 子进程宿主：authMethods / authorize / callback / models RPC（Phase 1 扩展）
//
// 判据：Bun 专属插件（Node 下 import 必失败）的登录方法元数据能过 stdio 投影、
// oauth+code 的重定向元数据能回父进程（callback 闭包留在子进程）、oauth+auto
// 由子进程立刻完成回调、provider.models 能列、插件抛错能透传。
// 纪律：临时目录 + 假插件 + dummy 凭据；插件完全不发网络。本机无 bun 时 skip。
// ===========================================================================

/** Bun 专属假插件：登录四方法 + provider.models（Node 下 ReferenceError）。 */
function writeBunLoginPlugin(dir: string): string {
  const file = join(dir, "bun-login-plugin.mjs");
  writeFileSync(
    file,
    [
      `const version = Bun.version; // Node 下直接 ReferenceError → 只能走子进程`,
      `export default async () => ({`,
      `  auth: {`,
      `    methods: [`,
      `      {`,
      `        type: "api", label: "API Key",`,
      `        prompts: [{ type: "password", key: "key", message: "输入 Key", validate: () => undefined }],`,
      `        authorize: async (inputs) => ({ type: "success", key: String(inputs.key), uid: "u-" + version }),`,
      `      },`,
      `      {`,
      `        type: "oauth", label: "短信登录",`,
      `        prompts: [{ type: "text", key: "phone", message: "手机号" }],`,
      `        authorize: async (inputs) => ({`,
      `          url: "https://auth.example.com/bun?phone=" + String(inputs.phone),`,
      `          instructions: "粘验证码", method: "code", opened: true,`,
      `          callback: async (code) => code === "654321"`,
      `            ? { type: "success", access: "bun-access", uid: "u-phone" }`,
      `            : { type: "failed", error: "验证码错误(子进程)" },`,
      `        }),`,
      `      },`,
      `      {`,
      `        type: "oauth", label: "免登录", prompts: [],`,
      `        authorize: async () => ({`,
      `          url: "https://auth.example.com/auto", method: "auto",`,
      `          callback: async () => ({ type: "success", access: "bun-auto", uid: "u-auto" }),`,
      `        }),`,
      `      },`,
      `      {`,
      `        type: "api", label: "抛错", prompts: [],`,
      `        authorize: async () => { throw new Error("子进程 authorize 抛错"); },`,
      `      },`,
      `    ],`,
      `  },`,
      `  provider: { id: "demo", models: async () => ({ "bun-m1": { name: "一" }, "bun-m2": { name: "二" } }) },`,
      `});`,
      ``,
    ].join("\n"),
    "utf8",
  );
  return file;
}

const HAS_BUN = findBunExecutable() !== null;

describe.skipIf(!HAS_BUN)("Bun 子进程插件：登录/模型 RPC（真子进程，零网络）", () => {
  const dirs: string[] = [];
  const hosts: BunPluginHost[] = [];

  afterEach(() => {
    for (const h of hosts.splice(0)) h.close();
    for (const d of dirs.splice(0)) {
      rmSync(d, { recursive: true, force: true, maxRetries: 10, retryDelay: 100 });
    }
  });

  it("authMethods 元数据过 stdio（函数剥离）、oauth+code 重定向+粘码、auto 自完成、models、抛错透传", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-bun-login-"));
    dirs.push(dir);
    const bun = await BunPluginHost.create({ spec: writeBunLoginPlugin(dir) });
    hosts.push(bun);

    // 登录宿主只把 bunHostOf 接进来 —— 走 RPC 分支，hooksOf 返回空（子进程才是真插件）。
    const f = makeFixture("demo", { hooks: {}, bunHostOf: () => bun });

    // ① 元数据：prompts 保留，函数（authorize/callback/validate）不出现在父进程。
    const methods = await f.host.pluginMethods("demo");
    expect(methods.ok).toBe(true);
    expect(methods.methods).toHaveLength(4);
    expect(methods.methods?.[0]).toMatchObject({ type: "api", label: "API Key" });
    expect(methods.methods?.[0].prompts[0]).toMatchObject({ type: "password", key: "key" });
    expect(JSON.stringify(methods.methods)).not.toContain("function");

    // ② api 型：authorize 在子进程直接成功 → 落库。
    const api = await f.host.pluginLogin("demo", 0, { key: "sk-bun-1" });
    expect(api.session?.state).toBe("success");
    expect(api.session?.username).toBe("demo");
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-bun-1");
    expect(f.secretPresence.get("demo/demo")).toBe(true);

    // ③ oauth+code：重定向元数据回父进程（callback 闭包留在子进程）→ 粘码。
    const started = await f.host.pluginLogin("demo", 1, { phone: "13600000000" });
    expect(started.session?.state).toBe("awaiting_code");
    expect(started.session?.url).toContain("auth.example.com/bun");
    expect(started.session?.opened).toBe(true);
    const sessionId = started.session!.sessionId;

    const wrong = await f.host.pluginLoginCallback(sessionId, "000000");
    expect(wrong.session?.state).toBe("failed");
    expect(wrong.session?.error).toBe("验证码错误(子进程)");

    // 再来一次（闭包被上一步消费后清掉 → 重新 authorize 才能再粘码）。
    const started2 = await f.host.pluginLogin("demo", 1, { phone: "13600000001" });
    const done = await f.host.pluginLoginCallback(started2.session!.sessionId, "654321");
    expect(done.session?.state).toBe("success");
    // 第二账号：demo#2（providerId 已被 ② 占用；uid 不同不开新座位规则见单测）。
    expect((await f.vault.get("demo", "demo#2"))?.secret).toBe("bun-access");

    // ④ oauth+auto：子进程里立刻完成回调，父进程直接拿终态。
    const auto = await f.host.pluginLogin("demo", 2, {});
    expect(auto.session?.state).toBe("success");
    expect(auto.session?.needsCode).toBe(false);

    // ⑤ provider.models → 模型 id 清单。
    const models = await f.host.pluginModels("demo");
    expect(models.ok).toBe(true);
    expect(models.models?.sort()).toEqual(["bun-m1", "bun-m2"]);

    // ⑥ 插件抛错透传（子进程 error → RPC error → 会话 failed）。
    const thrown = await f.host.pluginLogin("demo", 3, {});
    expect(thrown.session?.state).toBe("failed");
    expect(thrown.session?.error).toContain("子进程 authorize 抛错");
  }, 60_000);
});
