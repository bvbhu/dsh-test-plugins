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

import { describe, expect, it, afterEach, vi } from "vitest";

import { MemoryCredentialBackend, CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import {
  createPluginLoginHost,
  modelIdsOfPluginModels,
  notifyCredentialChanged,
  onCredentialChanged,
  pluginModelCapabilitiesOf,
  unwrapPluginModels,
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
  overrides: {
    hooks?: PluginBridgeHooks;
    bunHostOf?: (pid: string) => BunPluginRpcPort | undefined;
    timeouts?: PluginLoginTimeouts;
    /** 凭据变更通知替身（2026-12-19 额度缓存失效触发点的断言口）。 */
    onCredentialChanged?: (provider: string, username: string) => void;
    /** 「外部数据刷新时间（小时）」现读闭包替身（2026-12-24 周期缓存用例）。 */
    refreshIntervalHours?: () => number;
  } = {},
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
    ...(overrides.onCredentialChanged ? { onCredentialChanged: overrides.onCredentialChanged } : {}),
    ...(overrides.refreshIntervalHours ? { refreshIntervalHours: overrides.refreshIntervalHours } : {}),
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

  it("callback 卡死 → 超时如实 failed；会话**保留**（面板轮询能读到错误），二次提交被拒", async () => {
    // 2026-12-15 修：旧断言「会话即删」正是「扫码登录卡在『进行中…』」的根因 ——
    // 终态会话删掉后 `pluginLoginStatus` 只能回「会话不存在」，失败原因被吞。
    const f = makeFixture();
    const started = await f.host.pluginLogin("demo", 5, {});
    expect(started.session?.state).toBe("awaiting_code");
    const sessionId = started.session!.sessionId;
    const done = await f.host.pluginLoginCallback(sessionId, "111111");
    expect(done.session?.state).toBe("failed");
    expect(done.session?.error).toContain("超时");
    // 会话被保留：面板轮询能读到 failed + error（不再永远停在「进行中…」）。
    const status = await f.host.pluginLoginStatus(sessionId);
    expect(status.session?.state).toBe("failed");
    expect(status.session?.error).toContain("超时");
    // 二次提交被拒（会话已终态）。
    const again = await f.host.pluginLoginCallback(sessionId, "111111");
    expect(again.ok).toBe(false);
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

  // ── task-9（2026-12-18）：同账号重登不再产生新座位 ──────────────────────────
  //
  // 事故形态（minimax 设备码登录）：上游拿不到真实身份（phone/email/user_id 全空），
  // uid 兜底又是 access_token 哈希（每次登录都变）⇒ accountKeyOf 判重永远失败
  // ⇒ 同一账号每次重登都开新座位（minimax#2/#3…），旧行被上游作废 refresh_token
  // 变死号。修法两级：①匿名身份 + metadata.region ⇒ 复用同 region 已有座位；
  // ②面板显式 `__seat` 保留键 ⇒ 直接覆盖点名座位。

  /** 匿名成功（无 uid/accountId）+ metadata.region 的假钩子（minimax 设备码同款）。 */
  function anonymousRegionHooks(): PluginBridgeHooks {
    return {
      auth: {
        methods: [
          {
            type: "api",
            label: "设备码登录",
            prompts: [],
            authorize: async () => ({
              type: "success",
              key: "mmoat-anon",
              metadata: { kind: "oauth", region: "cn" },
            }),
          },
        ],
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
      },
      provider: { id: "demo", models: async () => ({ "m-1": { name: "模型一" } }) },
    };
  }

  it("匿名身份 + region：重登复用同 region 座位，不开新座位（minimax 事故形态）", async () => {
    const f = makeFixture("demo", { hooks: anonymousRegionHooks() });
    // 第一次登录：库里没有座位 → 开第一座位 demo（region 落 raw）。
    const first = await f.host.pluginLogin("demo", 0, {});
    expect(first.session?.username).toBe("demo");
    let row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("mmoat-anon");
    expect(row?.raw?.region).toBe("cn");
    // 库里已有的 uid（如早期脚本产物）应被继承进新 raw（判重键稳定）。
    await f.vault.put({
      provider: "demo",
      username: "demo",
      secret: "mmoat-anon",
      raw: { region: "cn", uid: "uid-legacy", kind: "oauth" },
    });

    // 第二次登录（同一账号重新授权）：拿不到真实身份、uid 每次都变 ——
    // 必须**就地覆盖 demo**，而不是开 demo#2。
    const second = await f.host.pluginLogin("demo", 0, {});
    expect(second.session?.username).toBe("demo");
    const rows = await f.vault.list("demo");
    expect(rows.map((r) => r.username)).toEqual(["demo"]); // 仍只有一个座位
    row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("mmoat-anon");
    expect(row?.raw?.region).toBe("cn");
    expect(row?.raw?.uid).toBe("uid-legacy"); // 座位原有 uid 继承（不伪造身份）
  });

  it("匿名身份 + region：region 对不上任何座位（全新地区）→ 才开新座位", async () => {
    const f = makeFixture("demo", { hooks: anonymousRegionHooks() });
    await f.host.pluginLogin("demo", 0, {});
    // 把已有座位标成 global（模拟两地区各一号）：再来一个 cn 匿名登录，
    // region 匹配不上 global 座位 ⇒ 开新座位（cn 号），不覆盖 global 号。
    await f.vault.put({
      provider: "demo",
      username: "demo",
      secret: "mmoat-global",
      raw: { region: "global", kind: "oauth" },
    });
    const second = await f.host.pluginLogin("demo", 0, {});
    expect(second.session?.username).toBe("demo#2");
    const row = await f.vault.get("demo", "demo#2");
    expect(row?.raw?.region).toBe("cn");
  });

  it("显式座位（inputs.__seat）：跳过判重直接覆盖该 username 那一行", async () => {
    const f = makeFixture("demo", { hooks: anonymousRegionHooks() });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-a", raw: { region: "cn", uid: "uid-a" },
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-b", raw: { region: "cn", uid: "uid-b" },
    });
    // 面板「重新授权 demo#2」⇒ inputs 带保留键 __seat（宿主剥离后插件看不到）。
    const res = await f.host.pluginLogin("demo", 0, { __seat: "demo#2" });
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo#2"); // 原位覆盖，不改名
    const rows = await f.vault.list("demo");
    expect(rows.map((r) => r.username).sort()).toEqual(["demo", "demo#2"]);
    // demo#2 被就地覆盖；demo 原样。
    expect((await f.vault.get("demo", "demo#2"))?.secret).toBe("mmoat-anon");
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-a");
    // 座位原有 uid 继承（本次登录拿不到身份时判重键仍稳定）。
    expect((await f.vault.get("demo", "demo#2"))?.raw?.uid).toBe("uid-b");
    // 在场标记刷新。
    expect(f.secretPresence.get("demo/demo#2")).toBe(true);
  });

  it("显式座位不存在 → 如实报错（不新建、不误覆盖别的座位）", async () => {
    const f = makeFixture("demo", { hooks: anonymousRegionHooks() });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-a", raw: { region: "cn" },
    });
    const res = await f.host.pluginLogin("demo", 0, { __seat: "demo#9" });
    expect(res.ok).toBe(false);
    // 落库失败把会话转 failed 并如实带原因（session.error）。
    expect(res.session?.error).toContain("demo#9");
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-a");
  });

  // ── task-24（2026-12-19）：判重链第 1 级 = 上游账号身份 op_group_id ──────────────
  //
  // 事故（用户原话「我今天早上登录的是两个不同的账号」）：minimax 设备码登录拿不到
  // 稳定本地身份（uid 全空），判重按 region —— 同一账号的两个设备会话被登成两个
  // 座位（实测 minimax 与 minimax#3 的 op_group_id 逐字相同）。现在登录成功后由
  // 插件只读探测 membership，op_group_id 随 metadata 带回，宿主优先按它判重。

  /** 匿名成功 + metadata.opGroupId（minimax 设备码 + identity 探测同款）。 */
  function opGroupHooks(opGroupIdOf: () => string | undefined): PluginBridgeHooks {
    return {
      auth: {
        methods: [
          {
            type: "api",
            label: "设备码登录",
            prompts: [],
            authorize: async () => {
              const opGroupId = opGroupIdOf();
              return {
                type: "success",
                key: "mmoat-anon",
                metadata: {
                  kind: "oauth",
                  region: "cn",
                  ...(opGroupId !== undefined ? { opGroupId } : {}),
                },
              };
            },
          },
        ],
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
      },
      provider: { id: "demo", models: async () => ({ "m-1": { name: "模型一" } }) },
    };
  }

  it("同一 op_group_id 两次登录 → 只一张座位（覆盖而非新建）且带覆盖说明", async () => {
    const f = makeFixture("demo", { hooks: opGroupHooks(() => "2113583107994030795") });
    const first = await f.host.pluginLogin("demo", 0, {});
    expect(first.session?.username).toBe("demo");
    expect(first.session?.seatNotice).toBeUndefined(); // 首次登录是新建座位
    expect((await f.vault.get("demo", "demo"))?.raw?.opGroupId).toBe("2113583107994030795");

    // 第二次登录（同账号、另一个设备会话）：op_group_id 相同 ⇒ 就地覆盖，不开新座位。
    const second = await f.host.pluginLogin("demo", 0, {});
    expect(second.ok).toBe(true);
    expect(second.session?.username).toBe("demo");
    expect(second.session?.seatNotice).toContain("已覆盖座位 demo");
    const rows = await f.vault.list("demo");
    expect(rows.map((r) => r.username)).toEqual(["demo"]); // 仍只有一个座位
    expect((await f.vault.get("demo", "demo"))?.raw?.opGroupId).toBe("2113583107994030795");
  });

  it("不同 op_group_id → 两张座位（真新账号不并座）", async () => {
    let call = 0;
    const f = makeFixture("demo", {
      hooks: opGroupHooks(() => (call++ === 0 ? "grp-A" : "grp-B")),
    });
    const first = await f.host.pluginLogin("demo", 0, {});
    expect(first.session?.username).toBe("demo");
    const second = await f.host.pluginLogin("demo", 0, {});
    expect(second.session?.username).toBe("demo#2"); // op_group_id 不同 ⇒ 新座位
    expect(second.session?.seatNotice).toBeUndefined();
    const rows = await f.vault.list("demo");
    expect(rows.map((r) => r.username).sort()).toEqual(["demo", "demo#2"]);
    expect((await f.vault.get("demo", "demo"))?.raw?.opGroupId).toBe("grp-A");
    expect((await f.vault.get("demo", "demo#2"))?.raw?.opGroupId).toBe("grp-B");
  });

  it("身份探测失败（无 opGroupId）→ 退化为 region 判据，登录仍成功", async () => {
    const f = makeFixture("demo", { hooks: opGroupHooks(() => undefined) });
    // 库里已有一个带 opGroupId 的座位（上一次探测成功留下的）。
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old",
      raw: { region: "cn", opGroupId: "grp-A", kind: "oauth" },
    });
    // 探测失败：metadata 没有 opGroupId —— 退化到旧判据（匿名 + region）复用同座位。
    const second = await f.host.pluginLogin("demo", 0, {});
    expect(second.ok).toBe(true);
    expect(second.session?.username).toBe("demo");
    expect(second.session?.seatNotice).toContain("已覆盖座位 demo");
    expect((await f.vault.list("demo")).length).toBe(1);
    // 座位原有的 opGroupId 继承（判重键不因一次探测失败丢失）。
    expect((await f.vault.get("demo", "demo"))?.raw?.opGroupId).toBe("grp-A");
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("mmoat-anon");
  });

  it("op_group_id 在场但没命中 → 开新座位，不误覆盖同 region 的别的座位", async () => {
    const f = makeFixture("demo", { hooks: opGroupHooks(() => "grp-new") });
    // 库里已有一个同 region 座位（另一个账号，region 判据会误覆盖它）。
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old", raw: { region: "cn", opGroupId: "grp-old" },
    });
    const res = await f.host.pluginLogin("demo", 0, {});
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo#2"); // op_group_id 没命中 ⇒ 新座位
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-old"); // 旧座位原样
    expect((await f.vault.get("demo", "demo#2"))?.raw?.opGroupId).toBe("grp-new");
  });

  // ── task-25（2026-12-19 用户实测「修了 7d4b333 仍重复出座位」）────────────────
  //
  // 根因：判重链第 1 级（op_group_id 命中已有座位）只认 raw.opGroupId，而**历史
  // 座位 raw 里没有这个字段**（7d4b333 才开始写）⇒ 同账号重登每轮都判「真新账号」
  // ⇒ 堆 minimax/#2/#3/#4。修法两件事：①额度探测回填 opGroupId（见 pluginUsage
  // 用例）；②persistSuccess 兜底 —— op_group_id 在场但库里**没有任何座位携带
  // 它**（历史行）时退化为 uid/region 命中，命中即覆盖并补写 opGroupId。

  it("兜底①：历史座位(raw 无 opGroupId)+新登录 opGroupId=X 且 region 命中唯一 → 覆盖并补写（不新建）", async () => {
    const f = makeFixture("demo", { hooks: opGroupHooks(() => "2113583107994030795") });
    // 历史座位：7d4b333 之前落的行，raw 里没有 opGroupId（用户实测形态）。
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old",
      raw: { kind: "oauth", region: "cn", uuid: "uuid-old", device_id: "12345678" },
    });
    const res = await f.host.pluginLogin("demo", 0, {});
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo"); // 覆盖历史座位，不开 #2
    expect(res.session?.seatNotice).toContain("已覆盖座位 demo");
    const row = await f.vault.get("demo", "demo");
    expect(row?.secret).toBe("mmoat-anon");
    expect(row?.raw?.opGroupId).toBe("2113583107994030795"); // 补写判重键
    expect(row?.raw?.region).toBe("cn"); // 其余 raw 字段保留
    expect((await f.vault.list("demo")).length).toBe(1);
  });

  it("兜底①(uid 形态)：登录带 uid 且命中历史座位 → 覆盖并补写 opGroupId（不新建）", async () => {
    const hooks: PluginBridgeHooks = {
      auth: {
        methods: [
          {
            type: "api",
            label: "带 uid 的登录",
            prompts: [],
            authorize: async () => ({
              type: "success",
              key: "sk-new",
              uid: "u-1",
              metadata: { kind: "oauth", region: "cn", opGroupId: "grp-X" },
            }),
          },
        ],
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
      },
      provider: { id: "demo", models: async () => ({ "m-1": { name: "模型一" } }) },
    };
    const f = makeFixture("demo", { hooks });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old",
      raw: { kind: "oauth", uid: "u-1", region: "cn" },
    });
    const res = await f.host.pluginLogin("demo", 0, {});
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo"); // uid 命中 ⇒ 覆盖历史座位
    const row = await f.vault.get("demo", "demo");
    expect(row?.raw?.opGroupId).toBe("grp-X"); // 补写
    expect(row?.raw?.uid).toBe("u-1");
    expect((await f.vault.list("demo")).length).toBe(1);
  });

  it("兜底不猜：两张历史座位同 region（minimax/minimax#4 形态）+ 新登录 opGroupId 不命中 → 开新座位", async () => {
    // 事故现场还原：minimax(A) 与 minimax#4(B) 两张历史座位，raw 都没有
    // opGroupId（回填还没跑过）。此时登第三个号（或 B 重登）——region 命中
    // **两张**，分不清登的是哪一号 ⇒ 不猜，宁可开新座位（猜错会把另一个
    // 账号的凭据整行覆盖）。回填跑过一次后（任一座位带上 opGroupId）本兜底
    // 失效，回到「没命中 = 真新账号」。
    const f = makeFixture("demo", { hooks: opGroupHooks(() => "grp-new") });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-a", raw: { region: "cn" },
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-b", raw: { region: "cn" },
    });
    const res = await f.host.pluginLogin("demo", 0, {});
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo#3"); // region 命中两张 ⇒ 开新座位
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-a"); // 旧座位原样
    expect((await f.vault.get("demo", "demo#2"))?.secret).toBe("sk-b");
    expect((await f.vault.get("demo", "demo#3"))?.raw?.opGroupId).toBe("grp-new");
  });

  it("兜底不跨级：库里已有座位携带 opGroupId（回填已生效）+ 新登录没命中 → 仍开新座位", async () => {
    // 回填生效后 legacySeat 自动失效 —— 否则「回填了却还按 region 兜底」
    // 会把另一个账号的同 region 座位误覆盖（正是 7d4b333 修掉的形态）。
    const f = makeFixture("demo", { hooks: opGroupHooks(() => "grp-new") });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old", raw: { region: "cn", opGroupId: "grp-old" },
    });
    const res = await f.host.pluginLogin("demo", 0, {});
    expect(res.session?.username).toBe("demo#2");
    expect((await f.vault.get("demo", "demo"))?.secret).toBe("sk-old");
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

  it("pluginModelCapabilitiesOf：透传插件 rate（含 0=免费，2026-12-21）", () => {
    const caps = pluginModelCapabilitiesOf(
      {
        paid: { id: "paid", rate: 0.34 },
        free: { id: "free", rate: 0 },
        numericString: { id: "numericString", rate: "0.8" },
        bad: { id: "bad", rate: -1 },
      },
      ["paid", "free", "numericString", "bad"],
    );
    expect(caps).toEqual({
      paid: { rate: 0.34 },
      free: { rate: 0 },
      numericString: { rate: 0.8 },
    });
  });

  it("pluginModels：把插件条目 rate 带进 capabilities（面板倍率列的数据源）", async () => {
    const f = makeFixture("demo", {
      hooks: {
        auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }) },
        provider: {
          id: "demo",
          models: async () => ({
            "paid-model": { id: "paid-model", rate: 0.34 },
            "free-model": { id: "free-model", rate: 0 },
          }),
        },
      } as unknown as PluginBridgeHooks,
    });
    const res = await f.host.pluginModels("demo");
    expect(res.ok).toBe(true);
    expect(res.capabilities).toEqual({
      "paid-model": { rate: 0.34 },
      "free-model": { rate: 0 },
    });
  });

  // ── 2026-12-15 修「刷新模型列表出来 extra/models 两个假模型」─────────────
  // 事故链：自带插件工厂的默认 provider.models 回 `{models:[], extra}`
  // → 这里旧实现只认「数组/对象」两种形态 → 对象落进 Object.keys
  // → `["models","extra"]` 两个**协议字段名**被当成模型 id 写进 real_model。
  // ─────────────────────────────────────────────────────────────────────────

  it("pluginModels：包装形态 {models:[{id}]} ⇒ 取内层数组，不把键名当模型", async () => {
    // codearts / 自带插件工厂的真实形状（`provider.models` 回带 models 字段的对象）。
    const f = makeFixture("demo", {
      hooks: {
        auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }) },
        provider: {
          id: "demo",
          models: async () => ({ models: [{ id: "glm-5.3", name: "GLM" }, { id: "kimi-k3" }], extra: { x: 1 } }),
        },
      } as unknown as PluginBridgeHooks,
    });
    const res = await f.host.pluginModels("demo");
    expect(res.ok).toBe(true);
    // ⚠️ 绝不能是 ["models","extra"] —— 那正是用户截图里的两个假模型。
    expect(res.models).toEqual(["glm-5.3", "kimi-k3"]);
  });

  it("pluginModels：空清单（插件无目录能力）⇒ ok:false，绝不当成两个假模型", async () => {
    // 自带插件工厂默认实现的新形状（builtin-factory 已同步改）：
    // 「没有上游目录能力」= 空数组，不是装着凭据元数据的对象。
    const f = makeFixture("demo", {
      hooks: {
        auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }) },
        provider: {
          id: "demo",
          models: async () => ({ models: [] }),
        },
      } as unknown as PluginBridgeHooks,
    });
    const res = await f.host.pluginModels("demo");
    expect(res.ok).toBe(false);
    expect(res.error).toContain("空清单");
    // 旧实现的病灶：`{models:[],extra}` 被收窄成 ["models","extra"]。
    expect(res.models).toBeUndefined();
  });

  it("unwrapPluginModels / modelIdsOfPluginModels：三种形态的收窄口径", () => {
    // 形态 3（包装）：models 是数组 ⇒ 取内层 —— 即使还带着 extra。
    expect(unwrapPluginModels({ models: [{ id: "a" }], extra: {} })).toEqual([{ id: "a" }]);
    // 形态 2（id 为键）：models 不是数组 ⇒ 原样保留（键才是模型 id）。
    const idKeyed = { "glm-5.3": { name: "GLM" }, "models": { name: "真有一个叫 models 的模型" } };
    expect(unwrapPluginModels(idKeyed)).toBe(idKeyed);
    // 形态 1（数组）与非法形态：原样返回，交给 modelIdsOfPluginModels 收窄。
    expect(unwrapPluginModels(["a"])).toEqual(["a"]);
    expect(unwrapPluginModels(null)).toBeNull();
    // id 收窄：数组认字符串与 {id}；对象认键；空串剔除。
    expect(modelIdsOfPluginModels(["m1", { id: "m2" }, 123, ""])).toEqual(["m1", "m2"]);
    expect(modelIdsOfPluginModels({ "glm-5.3": {}, "": {} })).toEqual(["glm-5.3"]);
    expect(modelIdsOfPluginModels("junk")).toEqual([]);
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
// 2026-12-19：登录成功 → onCredentialChanged 通知（额度缓存失效的触发点）
//
// 用户报「和 wb 的问题是登录成功后没有自动更新页面上的剩余积分」：登录落库
// 成功后没人清 chQuotaCache（还是登录前的旧快照，含旧 error）、也没人重探
// （冷却闸还挡着）⇒ 页面/调度一直读旧值。这里钉住「落库成功 ⇒ 通知带
// (provider, username)；落库失败 ⇒ 不通知」。
// ===========================================================================

describe("登录成功 → onCredentialChanged（额度缓存失效触发点）", () => {
  it("api 型登录成功 → deps 回调带 (provider, 落库后的 username)", async () => {
    const calls: Array<[string, string]> = [];
    const f = makeFixture("demo", {
      onCredentialChanged: (p, u) => calls.push([p, u]),
    });
    const res = await f.host.pluginLogin("demo", 0, { key: "sk-1" });
    expect(res.ok).toBe(true);
    expect(calls).toEqual([["demo", "demo"]]);
  });

  it("oauth+code 粘码成功 → 回调带最终 username（座位复用/覆盖口径一致）", async () => {
    const calls: Array<[string, string]> = [];
    const f = makeFixture("demo", {
      onCredentialChanged: (p, u) => calls.push([p, u]),
    });
    const started = await f.host.pluginLogin("demo", 1, { phone: "13800000000" });
    const done = await f.host.pluginLoginCallback(started.session!.sessionId, "654321");
    expect(done.ok).toBe(true);
    expect(done.session?.username).toBe("demo");
    expect(calls).toEqual([["demo", "demo"]]);
  });

  it("显式座位覆盖成功 → 回调带被覆盖的座位名（重授权场景）", async () => {
    const calls: Array<[string, string]> = [];
    const f = makeFixture("demo", {
      hooks: {
        auth: {
          methods: [
            {
              type: "api",
              label: "设备码登录",
              prompts: [],
              authorize: async () => ({
                type: "success",
                key: "mmoat-anon",
                metadata: { kind: "oauth", region: "cn" },
              }),
            },
          ],
          loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
        },
        provider: { id: "demo", models: async () => ({}) },
      } as PluginBridgeHooks,
      onCredentialChanged: (p, u) => calls.push([p, u]),
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-old", raw: { region: "cn" },
    });
    const res = await f.host.pluginLogin("demo", 0, { __seat: "demo#2" });
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("demo#2");
    expect(calls).toEqual([["demo", "demo#2"]]);
  });

  it("落库失败（目标座位不存在）→ 会话 failed 且**不**通知（没有凭据变更）", async () => {
    const calls: Array<[string, string]> = [];
    const f = makeFixture("demo", {
      hooks: {
        auth: {
          methods: [
            {
              type: "api",
              label: "设备码登录",
              prompts: [],
              authorize: async () => ({ type: "success", key: "k", metadata: { region: "cn" } }),
            },
          ],
          loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
        },
        provider: { id: "demo", models: async () => ({}) },
      } as PluginBridgeHooks,
      onCredentialChanged: (p, u) => calls.push([p, u]),
    });
    const res = await f.host.pluginLogin("demo", 0, { __seat: "demo#9" });
    expect(res.ok).toBe(false);
    expect(res.session?.error).toContain("demo#9");
    expect(calls).toEqual([]);
  });

  it("晚绑定注册表：注册/注销后 notifyCredentialChanged 的分发口径", () => {
    const seen: Array<[string, string]> = [];
    const unregister = onCredentialChanged((p, u) => seen.push([p, u]));
    notifyCredentialChanged("demo", "demo#2");
    expect(seen).toEqual([["demo", "demo#2"]]);
    unregister();
    notifyCredentialChanged("demo", "demo#2");
    expect(seen).toHaveLength(1); // 注销后不再收到
  });

  it("监听抛错被吞：不阻断其它监听与登录流程", () => {
    const seen: Array<[string, string]> = [];
    const unregister = onCredentialChanged(() => {
      throw new Error("监听炸了");
    });
    onCredentialChanged((p, u) => seen.push([p, u]));
    expect(() => notifyCredentialChanged("demo", "demo")).not.toThrow();
    expect(seen).toEqual([["demo", "demo"]]);
    unregister();
  });
});

/**
 * 2026-12-15：WorkBuddy 扫码登录卡在「进行中…」回归。
 *
 * 用户报：按钮变「进行中…」，授权页没自动弹，会话一直转圈，看不到任何错误。
 * 三个方向：
 * - A（真因）后台 callback 的 finally **无条件**删会话 ⇒ 失败/超时后会话没了，
 *   面板查不到 ⇒ 永远转圈、错误被吞；
 * - B 面板没有轮询 `pluginLoginStatus` ⇒ 后台跑完也不会刷新；
 * - C 上游未授权 `code 11217` 是否被误当失败（实测没有：parseTokenResponse
 *   判 !=0/200 → done:false，继续等）。
 *
 * 这里用**假插件**（oauth+auto，callback 内部模拟 workbuddy 的轮询循环）驱动宿主。
 */
describe("2026-12-15 扫码登录卡『进行中…』回归（假插件，零网络）", () => {
  /** 造一个 oauth+auto 插件：callback 内部模拟 workbuddy 的「轮询直到授权完成」循环。 */
  function pollPlugin(opts: {
    /** 前 N 次轮询上游回「待定」（真实协议：HTTP 200 + code 11217），之后成功。 */
    pendingPolls?: number;
    /** 模拟 callback 永远卡死（宿主超时路径）。 */
    hang?: boolean;
    /** 模拟 callback 直接抛错。 */
    throwError?: string;
  }): PluginBridgeHooks {
    return {
      auth: {
        methods: [
          {
            type: "oauth",
            label: "扫码 / 网页登录",
            keyless: true,
            authorize: async () => ({
              url: "https://www.codebuddy.cn/login?platform=workbuddy&state=st-1",
              instructions: "在打开的页面里确认登录（未登录就扫码或输入账号）",
              method: "auto",
              opened: false,
              callback: async (_code?: string, ctx?: { signal?: AbortSignal }) => {
                if (opts.throwError) throw new Error(opts.throwError);
                if (opts.hang) {
                  await new Promise<void>((_resolve, reject) => {
                    ctx?.signal?.addEventListener("abort", () => reject(new Error("aborted")), { once: true });
                  });
                }
                // 模拟 workbuddy 的 callback：轮询 N 次「待定」期间**继续循环**，
                // 只有拿到终态才返回 success —— 这正是 C 方向要证明的：
                // “未授权（11217）不是失败，继续等”。
                let polls = 0;
                for (;;) {
                  if (ctx?.signal?.aborted) throw new Error("aborted");
                  polls += 1;
                  if (opts.pendingPolls !== undefined && polls <= opts.pendingPolls) {
                    await new Promise((r) => setTimeout(r, 5));
                    continue;
                  }
                  break;
                }
                return { type: "success", access: "wb-access", refresh: "wb-refresh", uid: "wb-uid-1" };
              },
            }),
          },
        ],
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
      },
      provider: { id: "workbuddy", models: async () => ({}) },
    };
  }

  /** 等后台 callback 跑到终态（或超时兜底）。 */
  const waitUntil = async (check: () => Promise<boolean>, maxMs = 1000): Promise<void> => {
    const deadline = Date.now() + maxMs;
    while (Date.now() < deadline) {
      if (await check()) return;
      await new Promise((r) => setTimeout(r, 10));
    }
  };

  it("C：callback 内部轮询遇到待定（模拟 code 11217）→ 继续等，不当失败；最终 success 落终态", async () => {
    // 上游未授权返回 HTTP 200 + {"code":11217,"msg":"login ing..."}。workbuddy-login
    // 的 parseTokenResponse 对非 0/200 返回 null → done:false → 插件 callback 继续
    // 循环；宿主的 callback 不因「中间态」提前结束。这里前 2 次轮询「待定」，
    // 第 3 次成功，证明宿主等到终态。
    const f = makeFixture("workbuddy", {
      hooks: pollPlugin({ pendingPolls: 2 }),
    });
    const res = await f.host.pluginLogin("workbuddy", 0, {});
    expect(res.ok).toBe(true);
    expect(res.session?.state).toBe("polling");
    expect(res.session?.url).toContain("codebuddy.cn/login");
    expect(res.session?.opened).toBe(false);
    // 等后台 callback 跑完 → 终态 success 保留在内存里。
    await waitUntil(async () => {
      const s = await f.host.pluginLoginStatus(res.session!.sessionId);
      return s.session?.state === "success";
    });
    const status = await f.host.pluginLoginStatus(res.session!.sessionId);
    expect(status.ok).toBe(true);
    expect(status.session?.state).toBe("success");
    expect(status.session?.username).toBe("workbuddy");
    expect((await f.vault.get("workbuddy", "workbuddy"))?.secret).toBe("wb-access");
  });

  it("A：callback 超时 → 会话**保留**且带 error，pluginLoginStatus 能读到（不再永远转圈）", async () => {
    // 用非 workbuddy 的 provider 名：workbuddy 的 callback 超时被抬高到 660s
    // （WorkBuddy 扫码的生死线），测试用 demo 型插件跑毫秒级超时分支。
    const f = makeFixture("wbx", {
      hooks: pollPlugin({ hang: true }),
      timeouts: { authorizeMs: 60, callbackMs: 60, modelsMs: 500, authMethodsMs: 500 },
    });
    const res = await f.host.pluginLogin("wbx", 0, {});
    expect(res.session?.state).toBe("polling");
    const sessionId = res.session!.sessionId;
    // 等宿主超时（callbackMs=60ms）把会话置 failed。
    await waitUntil(async () => {
      const s = await f.host.pluginLoginStatus(sessionId);
      return s.session?.state === "failed";
    }, 2000);
    const status = await f.host.pluginLoginStatus(sessionId);
    // 关键：会话还在（旧实现这里 sessions.delete → 只能拿到「会话不存在」）。
    expect(status.session).toBeDefined();
    expect(status.session?.state).toBe("failed");
    expect(status.session?.error).toContain("超时");
    // 失败不落库。
    expect((await f.vault.list("wbx")).length).toBe(0);
  });

  it("A：callback 抛错 → 会话保留且带 error（原因如实回给面板）", async () => {
    const f = makeFixture("wbx", { hooks: pollPlugin({ throwError: "上游炸了" }) });
    const res = await f.host.pluginLogin("wbx", 0, {});
    const sessionId = res.session!.sessionId;
    await waitUntil(async () => {
      const s = await f.host.pluginLoginStatus(sessionId);
      return s.session?.state === "failed";
    });
    const status = await f.host.pluginLoginStatus(sessionId);
    expect(status.session?.state).toBe("failed");
    expect(status.session?.error).toBe("上游炸了");
  });

  it("轮询未知会话 → failed 视图 + error「会话不存在或已结束」（面板据此停止转圈）", async () => {
    const f = makeFixture();
    const status = await f.host.pluginLoginStatus("no-such-session");
    expect(status.ok).toBe(false);
    expect(status.session?.state).toBe("failed");
    expect(status.error).toContain("会话不存在");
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

// ===========================================================================
// task-24（2026-12-14）：面板侧多账号 —— 死号不再堵死整渠道
//
// 判据（任务卡）：
// - 双账号 vault：传 secret A 命中 A、传 secret B 命中 B、不传返回第一条（rows[0] 向后兼容）；
// - 首条 expired 时 pluginAccounts 列出两条且标注状态（死号可见）；
// - 单账号 vault 行为与现状 toEqual 一致（零破坏）。
// 纪律：假 vault + 假插件钩子，零网络。
// ===========================================================================

/**
 * 回显 auth 的假插件：把「选中了哪个账号」编码成**模型键**。
 *
 * 为什么用键编码而不是回传 auth 对象：`pluginModels` 对插件返回值做收窄
 * （`Object.keys` 取 id + 能力字段），多余字段全被丢掉 —— 模型 id 列表是
 * 唯一稳定出口。`m-<username>` 即选中证据（选不中给 `m-null`）。
 */
function echoAuthHooks(): PluginBridgeHooks {
  return {
    auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }) },
    provider: {
      id: "demo",
      models: async (_provider: unknown, ctx: { auth?: { username?: unknown } | null }) => {
        const name = typeof ctx?.auth?.username === "string" ? ctx.auth.username : "null";
        return { [`m-${name}`]: {} };
      },
    },
  } as unknown as PluginBridgeHooks;
}

/** 给 vault 里种一条凭据（测试造数专用）。 */
async function seedCredential(
  vault: CredentialVault,
  row: {
    provider: string;
    username: string;
    secret: string | null;
    refreshSecret?: string | null;
    expiresAt?: number | null;
    raw?: Record<string, unknown>;
  },
): Promise<void> {
  await vault.put({
    provider: row.provider,
    username: row.username,
    secret: row.secret,
    ...(row.refreshSecret !== undefined ? { refreshSecret: row.refreshSecret } : {}),
    ...(row.expiresAt !== undefined ? { expiresAt: row.expiresAt } : {}),
    ...(row.raw !== undefined ? { raw: row.raw } : {}),
  });
}

/** 带 auth.usage 的假钩子：usage 回什么由 respond 决定（task-19/20 用例共用）。 */
function usageHooks(respond: () => Record<string, unknown>): PluginBridgeHooks {
  return {
    auth: {
      loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
      usage: async () => respond(),
    },
  } as unknown as PluginBridgeHooks;
}

describe("面板侧多账号（task-24）", () => {
  it("双账号：传 secret A 命中 A、传 secret B 命中 B、不传返回第一条", async () => {
    // 事故形态：rows[0]（demo）是死号，活的在 demo#2。网关按 secret 精确匹配
    // 已在 task-23 修好；面板链路现在也要能选对账号。
    const f = makeFixture("demo", { hooks: echoAuthHooks() });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-a",
      refreshSecret: "refresh-a", raw: { uid: "uid-a", accountId: "acc-a" },
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-b",
      refreshSecret: "refresh-b", raw: { uid: "uid-b", accountId: "acc-b" },
    });

    // 模型键回显选中的账号（echoAuthHooks 的约定：`m-<username>`）。
    const pickedOf = async (account?: string): Promise<string> => {
      const res = await f.host.pluginModels("demo", account);
      expect(res.ok).toBe(true);
      expect(res.models).toHaveLength(1);
      return res.models![0];
    };

    // ① 不传 → 第一条（rows[0] 向后兼容，单账号场景零破坏）。
    expect(await pickedOf()).toBe("m-demo");
    // ② 传 secret B → 命中 demo#2（**不是**第一条）。
    expect(await pickedOf("sk-b")).toBe("m-demo#2");
    // ③ 传 secret A → 命中 demo。
    expect(await pickedOf("sk-a")).toBe("m-demo");
    // ④ 传 username 也行（面板口径）。
    expect(await pickedOf("demo#2")).toBe("m-demo#2");
    // ⑤ 传不存在的 secret → 匹配不到 → auth 为 null（不退回第一条 —— 猜错就是串号）。
    expect(await pickedOf("sk-unknown")).toBe("m-null");
  });

  it("pluginAccounts：首条 expired 时列出两条且标注状态（死号可见）", async () => {
    const f = makeFixture("demo");
    // 事故现场还原：首行是死号（raw.signIn="expired"，插件探测落库），
    // 第二行是活号。
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-dead",
      refreshSecret: "refresh-dead",
      raw: { uid: "uid-dead", signIn: "expired" },
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-alive",
      refreshSecret: "refresh-alive",
      raw: { uid: "uid-alive" },
    });

    const res = await f.host.pluginAccounts("demo");
    expect(res.ok).toBe(true);
    expect(res.accounts).toHaveLength(2);
    const first = res.accounts?.[0];
    const second = res.accounts?.[1];
    // 死号可见且标注 expired —— 这正是事故里「完全看不见单号」的修复点。
    expect(first).toMatchObject({ username: "demo", status: "expired", inUse: true });
    expect(second).toMatchObject({ username: "demo#2", status: "ok", inUse: false });
    // 不泄漏任何密钥字段。
    expect(JSON.stringify(res)).not.toContain("sk-dead");
    expect(JSON.stringify(res)).not.toContain("refresh-dead");
  });

  it("pluginAccounts：oauth 行 refresh token 过时 → refresh_expired（保守推断）；api 行不做这条推断", async () => {
    const f = makeFixture("demo");
    const past = Math.floor(Date.now() / 1000) - 3600;
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-old",
      refreshSecret: "refresh-old", expiresAt: past,
      raw: { uid: "uid-old" },
    });
    // api 型：同样过期，但 expiresAt 对 api 型通常意味配额而非凭据 —— 不标死。
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-api",
      expiresAt: past,
      raw: { uid: "uid-api" },
    });

    const res = await f.host.pluginAccounts("demo");
    expect(res.ok).toBe(true);
    expect(res.accounts?.[0]).toMatchObject({ username: "demo", status: "refresh_expired" });
    expect(res.accounts?.[1]).toMatchObject({ username: "demo#2", status: "ok" });
  });

  it("单账号零破坏：不传账号参数的快照形状与现状 toEqual 一致", async () => {
    // 单账号场景（绝大多数渠道）绝不能因本次改动变形 —— 用 toEqual 钉死。
    const f = makeFixture("demo", { hooks: echoAuthHooks() });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-only",
      refreshSecret: "refresh-only", expiresAt: 1893456000,
      raw: { uid: "uid-only", accountId: "acc-only", deviceId: "dev-only" },
    });

    // 快照选中第一条 → 模型键回显 demo（auth 形状的完整断言在下面用 usage 钩子做，
    // 这里先钉「选对了行」）。
    const res = await f.host.pluginModels("demo");
    expect(res.ok).toBe(true);
    expect(res.models).toEqual(["m-demo"]);

    // 快照形状零破坏：usage 钩子把整个 auth 快照 JSON 编码进窗口名（usage 归一化
    // 只透出白名单字段，name 是字符串 —— 这是唯一能把完整对象带出来的通道），
    // 测试侧解回来逐字段 toEqual。形状 = 旧 accountSnapshotOf 输出 + username
    // （task-24 增补，与网关侧 src/plugin-host.ts accountFromRow 同款）。
    const shapeHooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
        usage: async (getAuth: () => Promise<unknown>) => {
          const auth = await getAuth();
          return { windows: [{ name: JSON.stringify(auth), used: 1 }] };
        },
      },
    };
    const f2 = makeFixture("demo", { hooks: shapeHooks });
    await seedCredential(f2.vault, {
      provider: "demo", username: "demo", secret: "sk-only",
      refreshSecret: "refresh-only", expiresAt: 1893456000,
      raw: { uid: "uid-only", accountId: "acc-only", deviceId: "dev-only" },
    });
    const shapeRes = await f2.host.pluginUsage("demo");
    expect(shapeRes.ok).toBe(true);
    const echoed = JSON.parse(shapeRes.windows![0]!.name) as Record<string, unknown>;
    expect(echoed).toEqual({
      type: "oauth",
      key: "sk-only",
      access: "sk-only",
      cookie: "sk-only",
      username: "demo",
      refresh: "refresh-only",
      expires: 1893456000,
      uid: "uid-only",
      accountId: "acc-only",
      deviceId: "dev-only",
    });

    // pluginAccounts 单账号：一条、inUse、ok。
    const accounts = await f.host.pluginAccounts("demo");
    expect(accounts.ok).toBe(true);
    expect(accounts.accounts).toEqual([
      { username: "demo", status: "ok", inUse: true, expiresAt: 1893456000 },
    ]);
  });

  it("pluginUsage / pluginAction 的账号参数也透传（同一 accountSnapshotOf 口径）", async () => {
    const f = makeFixture("demo");
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-a", refreshSecret: "r-a",
      raw: { uid: "uid-a" },
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo#2", secret: "sk-b", refreshSecret: "r-b",
      raw: { uid: "uid-b" },
    });
    // host 的 usage 钩子在 fakeHooks 里没有 —— 换带 usage 的假钩子。
    // 账号名编码进窗口 name（usage 归一化只透出 name/used 等字段，多余字段会丢）。
    const usageHooks: PluginBridgeHooks = {
      auth: {
        loader: async () => ({ baseURL: "http://127.0.0.1:9/v1" }),
        usage: async (getAuth: () => Promise<unknown>) => {
          const a = (await getAuth()) as { username?: string } | null;
          return { windows: [{ name: `acct-${a?.username ?? "null"}`, used: 1 }] };
        },
      },
    };
    const f2 = makeFixture("demo", { hooks: usageHooks });
    await seedCredential(f2.vault, { provider: "demo", username: "demo", secret: "sk-a", refreshSecret: "r-a", raw: { uid: "uid-a" } });
    await seedCredential(f2.vault, { provider: "demo", username: "demo#2", secret: "sk-b", refreshSecret: "r-b", raw: { uid: "uid-b" } });

    // 不传 → 第一条（demo）；传 sk-b → demo#2。
    const viaDefault = await f2.host.pluginUsage("demo");
    expect(viaDefault.ok).toBe(true);
    expect(viaDefault.windows?.[0]?.name).toBe("acct-demo");
    const viaB = await f2.host.pluginUsage("demo", "sk-b");
    expect(viaB.ok).toBe(true);
    expect(viaB.windows?.[0]?.name).toBe("acct-demo#2");
    void f;
  });
});

// ── task-19（2026-12-19 用户痛点「不想反复登录」）：插件路径续期令牌落库 ──────
//
// 事故：sensenova 插件路径 usageOf 续期/重登拿到的 console JWT / refresh_token
// 只在内存用、不写回 vault ⇒ 上轮换发 refresh_token 后库里旧值失效，每轮探针
// 重打 refresh → 回落密码重登 → 「反复登录」。宿主半落库后：续期令牌 store
// 一次即不再 refresh。
describe("pluginUsage：续期令牌落库（task-19）", () => {
  it("插件回 signIn:renewed + 新令牌 → vault 里 console_jwt / console_refresh_token 更新（task-19）", async () => {
    const f = makeFixture("sensenova", {
      hooks: usageHooks(() => ({
        windows: [{ name: "额度", used: 10, amount: 31501, limit: 120000 }],
        signIn: "renewed",
        renewed: { consoleJwt: "jwt-new", consoleRefreshToken: "rt-new" },
      })),
    });
    await seedCredential(f.vault, {
      provider: "sensenova", username: "buhhuv", secret: "sk-sensenova",
      raw: { console_jwt: "jwt-old", console_refresh_token: "rt-old" },
    });

    const res = await f.host.pluginUsage("sensenova", "buhhuv");
    expect(res.ok).toBe(true);
    expect(res.signIn).toBe("renewed");

    // ⚠️ 关键验收：新令牌**落库**（store 一次，下次探针直接用库里的新值，
    // 不再重打 refresh —— 反复登录的根治点）。
    const row = await f.vault.get("sensenova", "buhhuv");
    expect(row?.raw?.console_jwt).toBe("jwt-new");
    expect(row?.raw?.console_refresh_token).toBe("rt-new");
    // 其余 raw 字段不被抹掉（rawPatch 是浅合并，不是整行替换）。
    expect(row?.secret).toBe("sk-sensenova");
  });

  it("插件回 signIn:renewed 但没带 renewed 载荷 → 不动库（防御：空载荷不写）", async () => {
    const f = makeFixture("sensenova", {
      hooks: usageHooks(() => ({ windows: [], signIn: "renewed" })),
    });
    await seedCredential(f.vault, {
      provider: "sensenova", username: "buhhuv", secret: "sk-sensenova",
      raw: { console_jwt: "jwt-old" },
    });
    await f.host.pluginUsage("sensenova", "buhhuv");
    const row = await f.vault.get("sensenova", "buhhuv");
    expect(row?.raw?.console_jwt).toBe("jwt-old");
  });
});

// ── task-20（2026-12-19）：workbuddy 死号结论落库 ─────────────────────────────
//
// 事故：usage 探测确认会话被拒（计费 401 + 只读 account 二次确认）后只回
// signIn:"expired" 文案、不写库 ⇒ repo.ts 的 isExpiredCredentialRaw 永不命中
// ⇒ 死号每请求撞 401、面板 pluginAccounts 也看不见标记。结论落库后调度跳过
// 该行；重新扫码登录（persistSuccess 整行覆盖 raw）自然清标记（复用 minimax
// 结论链路）。注意：探针鉴权的是**账号自己的凭据**的渠道才落标记 ——
// sensenova 的探针鉴权控制台 JWT，不可用只代表「额度读不到」，不标死号。
// ──────────────────────────────────────────────────────────────────────────────
describe("pluginUsage：死号结论落库（task-20）", () => {
  it("插件回 signIn:expired → 死号渠道（workbuddy）raw.signIn=expired 落库；探针只读渠道不落库", async () => {
    // workbuddy：usage 探针拿账号自己的 access token 鉴权，401 + 二次确认 =
    // 会话真死 ⇒ 结论必须落库。
    const wb = makeFixture("workbuddy", {
      hooks: usageHooks(() => ({
        error: "登录已失效：上游已拒绝该账号的会话（模型与计费接口均 401）。",
        signIn: "expired",
      })),
    });
    await seedCredential(wb.vault, {
      provider: "workbuddy", username: "wb-1", secret: "wb-access",
      raw: { region: "cn", uid: "uid-wb" },
    });
    const wbRes = await wb.host.pluginUsage("workbuddy", "wb-1");
    expect(wbRes.ok).toBe(true);
    expect(wbRes.signIn).toBe("expired");
    const wbRow = await wb.vault.get("workbuddy", "wb-1");
    expect(wbRow?.raw?.signIn).toBe("expired");
    // 其余 raw 字段保留（rawPatch 浅合并，不是整行替换）。
    expect(wbRow?.raw?.region).toBe("cn");

    // sensenova：探针鉴权的是 raw.console_jwt（控制台 JWT），不可用只代表
    // 「额度读不到」，推理走的 secret（api_key）可能照样活着 —— **不落库**
    // （宁可不标，标错会把活号整行移出候选池）。
    const sn = makeFixture("sensenova", {
      hooks: usageHooks(() => ({
        error: "该账号未保存密码，无法自动重登",
        signIn: "expired",
      })),
    });
    await seedCredential(sn.vault, {
      provider: "sensenova", username: "buhhuv", secret: "sk-sensenova",
      raw: { console_jwt: "jwt-old" },
    });
    await sn.host.pluginUsage("sensenova", "buhhuv");
    const snRow = await sn.vault.get("sensenova", "buhhuv");
    expect(snRow?.raw?.signIn).toBeUndefined();
  });

  it("重新登录（persistSuccess 整行覆盖 raw）→ 清掉 expired 标记，账号回池", async () => {
    const f = makeFixture("workbuddy");
    // 死号已落标记（上一条用例的产物形态）。
    await seedCredential(f.vault, {
      provider: "workbuddy", username: "wb-1", secret: "wb-old",
      refreshSecret: "wb-refresh-old",
      raw: { region: "cn", uid: "uid-wb", signIn: "expired" },
    });

    // 重新扫码登录（api 型方法，fakeHooks 第 0 条）**点名同一座位**就地覆盖
    // （面板「重新授权某个已有账号」走 __seat 保留键，宿主剥离后插件看不到）。
    const res = await f.host.pluginLogin("workbuddy", 0, { key: "wb-new", __seat: "wb-1" });
    expect(res.ok).toBe(true);
    expect(res.session?.username).toBe("wb-1"); // 就地覆盖，不新建座位

    const row = await f.vault.get("workbuddy", "wb-1");
    expect(row?.secret).toBe("wb-new");
    // ⚠️ 标记被清：raw 整行换成登录结果（uid 用本次登录的，signIn 不复存在）⇒
    // repo.ts 的 isExpiredCredentialRaw 不再命中，账号自然回池。
    expect(row?.raw?.signIn).toBeUndefined();
    expect(row?.raw?.uid).toBe("u-wb-new");
    expect(row?.raw?.region).toBeUndefined();
  });
});

// ── task-25（2026-12-19 用户实测「修了判重仍重复出座位」）：pluginUsage 回填 ──────
//
// 根因：判重链第 1 级（op_group_id 命中已有座位）只认 raw.opGroupId，而历史座位
// raw 里没有这个字段（7d4b333 才开始写）⇒ 同账号重登每轮堆 #N。修法：minimax 的
// membership 应答里有 op_group_id（账号级身份），probe 每轮探测都打 membership 并
// 随 usage 带回 —— 宿主收到后把 opGroupId 回填写进 raw（值没变不写，避免每轮探测
// 都写库）。历史座位从此带上判重键，persistSuccess 的兜底也只在回填前过渡。
describe("pluginUsage：上游账号身份回填（task-25）", () => {
  const usageWithIdentity = () => ({
    windows: [{ name: "额度", used: null, amount: 4736.295 }],
    opGroupId: "2113583107994030795",
  });

  it("usage 带回 opGroupId → raw.opGroupId 落库（历史座位补上判重键）", async () => {
    const f = makeFixture("minimax", {
      hooks: usageHooks(usageWithIdentity),
    });
    await seedCredential(f.vault, {
      provider: "minimax", username: "1118", secret: "mmoat-old",
      raw: { region: "cn", kind: "oauth", uuid: "uuid-1", device_id: "dev-1" },
    });

    const res = await f.host.pluginUsage("minimax", "1118");
    expect(res.ok).toBe(true);

    const row = await f.vault.get("minimax", "1118");
    expect(row?.raw?.opGroupId).toBe("2113583107994030795");
    // 其余 raw 字段不被抹掉（rawPatch 浅合并）。
    expect(row?.raw?.region).toBe("cn");
    expect(row?.raw?.uuid).toBe("uuid-1");
    expect(row?.secret).toBe("mmoat-old");
  });

  it("值没变 → 不写库（每轮探测都 rotate 是纯浪费）", async () => {
    const f = makeFixture("minimax", {
      hooks: usageHooks(usageWithIdentity),
    });
    await seedCredential(f.vault, {
      provider: "minimax", username: "1118", secret: "mmoat-old",
      raw: { region: "cn", opGroupId: "2113583107994030795" },
    });
    let rotates = 0;
    f.vault.onChange((events) => {
      for (const e of events) if (e.type === "rotate") rotates += 1;
    });

    await f.host.pluginUsage("minimax", "1118");
    await f.host.pluginUsage("minimax", "1118");
    await f.host.pluginUsage("minimax", "1118");

    expect(rotates).toBe(0); // 值没变 ⇒ 三次探测一次都不写
    expect((await f.vault.get("minimax", "1118"))?.raw?.opGroupId).toBe("2113583107994030795");
  });

  it("值变了（换账号/首次回填）→ 写库；usage 不带 opGroupId → 不动库", async () => {
    const f = makeFixture("minimax", {
      hooks: usageHooks(() => ({
        windows: [{ name: "额度", used: null, amount: 8546.109 }],
        opGroupId: "2111526348794110470",
      })),
    });
    // 历史座位：minimax#4（账号 B），opGroupId 还没回填过。
    await seedCredential(f.vault, {
      provider: "minimax", username: "minimax#4", secret: "mmoat-b",
      raw: { region: "cn", kind: "oauth" },
    });
    const res = await f.host.pluginUsage("minimax", "minimax#4");
    expect(res.ok).toBe(true);
    expect((await f.vault.get("minimax", "minimax#4"))?.raw?.opGroupId).toBe("2111526348794110470");

    // 别的渠道/探测失败（usage 不带 opGroupId）→ 不动库。
    const g = makeFixture("demo", {
      hooks: usageHooks(() => ({ windows: [{ name: "额度", used: null, amount: 1 }] })),
    });
    await seedCredential(g.vault, {
      provider: "demo", username: "demo", secret: "sk-x", raw: { region: "cn" },
    });
    await g.host.pluginUsage("demo", "demo");
    expect((await g.vault.get("demo", "demo"))?.raw?.opGroupId).toBeUndefined();
  });
});

/**
 * pluginUsage 周期缓存（2026-12-24 用户定案「打开页面时，有 1h 内的数据不重新
 * 请求上游」）：ChannelPage 展开插件渠道自动调 pluginUsage —— 旧实现每次都真打
 * 插件 auth.usage；现在 force=false 守 external_refresh.interval_hours 周期，
 * 周期内回缓存、不调插件；force=true（显式刷新）绕过。
 */
describe("pluginUsage：自动路径守「外部数据刷新时间」周期", () => {
  it("force=false：周期内第二次调用不再打插件（回缓存）", async () => {
    let calls = 0;
    const f = makeFixture("demo", {
      hooks: usageHooks(() => {
        calls += 1;
        return { windows: [{ name: "额度", used: 10, amount: 100 }] };
      }),
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-x", raw: {},
    });

    const first = await f.host.pluginUsage("demo", undefined, false);
    expect(first.ok).toBe(true);
    expect(calls).toBe(1);
    // 周期内再调（模拟「1h 内再次展开同一渠道」）：回缓存，插件钩子不再被调。
    const second = await f.host.pluginUsage("demo", undefined, false);
    expect(second).toEqual(first);
    expect(calls).toBe(1);
  });

  it("force=true：显式刷新绕过缓存，插件钩子再被打一次", async () => {
    let calls = 0;
    const f = makeFixture("demo", {
      hooks: usageHooks(() => {
        calls += 1;
        return { windows: [{ name: "额度", used: 20, amount: 200 }] };
      }),
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-x", raw: {},
    });

    await f.host.pluginUsage("demo", undefined, false);
    expect(calls).toBe(1);
    // 手点刷新：周期内也强制真探。
    const forced = await f.host.pluginUsage("demo", undefined, true);
    expect(forced.ok).toBe(true);
    expect(calls).toBe(2);
  });

  it("周期外（设置周期 0.001h + 时钟推进 4s）force=false 允许重新探", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date("2026-12-24T00:00:00Z"));
    try {
      let calls = 0;
      const f = makeFixture("demo", {
        refreshIntervalHours: () => 0.001, // ≈3.6s
        hooks: usageHooks(() => {
          calls += 1;
          return { windows: [{ name: "额度", used: 30, amount: 300 }] };
        }),
      });
      await seedCredential(f.vault, {
        provider: "demo", username: "demo", secret: "sk-x", raw: {},
      });

      await f.host.pluginUsage("demo", undefined, false);
      expect(calls).toBe(1);
      // 周期内（<3.6s）：不重探。
      await vi.advanceTimersByTimeAsync(2000);
      await f.host.pluginUsage("demo", undefined, false);
      expect(calls).toBe(1);
      // 周期外（累计 >3.6s）：允许重探。
      await vi.advanceTimersByTimeAsync(3000);
      await f.host.pluginUsage("demo", undefined, false);
      expect(calls).toBe(2);
    } finally {
      vi.useRealTimers();
    }
  });

  it("未注入 refreshIntervalHours → 缺省 5h 周期（周期内不重探）", async () => {
    let calls = 0;
    const f = makeFixture("demo", {
      hooks: usageHooks(() => {
        calls += 1;
        return { windows: [{ name: "额度", used: 40, amount: 400 }] };
      }),
    });
    await seedCredential(f.vault, {
      provider: "demo", username: "demo", secret: "sk-x", raw: {},
    });

    await f.host.pluginUsage("demo", undefined, false);
    await f.host.pluginUsage("demo", undefined, false);
    expect(calls).toBe(1); // 缺省 5h：第二次调用仍回缓存
  });
});
