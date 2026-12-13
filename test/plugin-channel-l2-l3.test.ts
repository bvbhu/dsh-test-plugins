/**
 * L2+L3：插件额度（auth.usage）与动作按钮（auth.action）—— 回归测试。
 *
 * 判据（任务书 docs/plugin-channel-l2-l3-task.md）：
 * - **额度是面板链路**，不是推理链路（core/connectors/plugin-bridge.ts:73 明说
 *   「本桥只认 auth.loader」）；这里验的是宿主 + 面板契约的连通。
 * - `used` 是**已用**百分比 —— 宿主原样透传，前端文案必须写「已用」。
 * - 插件自己报的失败（`error` / `signIn:"expired"`）要如实带到面板，不能变成
 *   「ok:false 就什么都没有」或更糟的「摆个假数字」。
 * - 动作按钮由 usage 带出；动作可能产生文件 —— 面板只显示插件回的 message。
 *
 * 纪律：假插件钩子 + MemoryCredentialBackend + dummy secret，零网络。
 */

import { describe, expect, it } from "vitest";
import { MemoryCredentialBackend, CredentialVault } from "@as-one/core/src/config/credentials.js";
import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import { createPluginLoginHost, type PluginLoginHost } from "../src/plugin-login-host.js";
import type { BunPluginRpcPort } from "../src/plugin-bun-host.js";
import {
  resetTextOf,
  usageBadgeOf,
  usageErrorText,
  usageValueOf,
} from "../panel-ui/components/plugin-usage-view.js";

const PROVIDER = "workrally";

interface Fixture {
  host: PluginLoginHost;
  vault: CredentialVault;
}

/** 造一个带 usage/action 钩子的宿主（假插件，零网络）。 */
function makeFixture(
  hooks: PluginBridgeHooks | undefined,
  opts: { bunHostOf?: (pid: string) => BunPluginRpcPort | undefined } = {},
): Fixture {
  const vault = new CredentialVault(new MemoryCredentialBackend());
  const host = createPluginLoginHost({
    hooksOf: (pid) => (pid === PROVIDER ? hooks : undefined),
    ...(opts.bunHostOf ? { bunHostOf: opts.bunHostOf } : {}),
    vault,
    syncRegistry: () => {},
    secretPresence: new Map<string, boolean>(),
    listAccounts: () => [],
    ensureProvider: () => {},
    timeouts: { authorizeMs: 60, callbackMs: 60, modelsMs: 500, authMethodsMs: 500, usageMs: 500, actionMs: 500 },
  });
  return { host, vault };
}

/** 带一条凭据的宿主（usage 的 getAuth 要拿得到账号快照）。 */
async function makeFixtureWithAccount(
  hooks: PluginBridgeHooks | undefined,
  opts: { bunHostOf?: (pid: string) => BunPluginRpcPort | undefined } = {},
): Promise<Fixture> {
  const fx = makeFixture(hooks, opts);
  await fx.vault.put({ provider: PROVIDER, username: "acc-1", secret: "cookie-1" });
  return fx;
}

describe("pluginUsage（L2）：调插件 auth.usage", () => {
  it("返回额度窗口与动作按钮；used 原样透传（已用量，不是剩余）", async () => {
    let seenAuth: unknown = null;
    const fx = await makeFixtureWithAccount({
      auth: {
        usage: async (getAuth: () => Promise<unknown>) => {
          seenAuth = await getAuth();
          return {
            windows: [{ name: "5h", used: 42, resetsAt: "2026-12-14T01:00:00.000Z" }],
            actions: [{ id: "export", label: "导出账号" }],
          };
        },
      },
    });

    const r = await fx.host.pluginUsage(PROVIDER);
    expect(r.ok).toBe(true);
    expect(r.windows).toHaveLength(1);
    // ⚠️ 语义钉：used=42 就是「已用 42%」，宿主不许反转成剩余。
    expect(r.windows?.[0]?.used).toBe(42);
    expect(r.windows?.[0]?.name).toBe("5h");
    // 动作按钮由 usage 带出。
    expect(r.actions).toEqual([{ id: "export", label: "导出账号" }]);
    // getAuth 要拿到账号快照（插件靠它读 cookie）。
    expect(seenAuth).toBeTruthy();
    expect((seenAuth as { cookie?: string }).cookie).toBe("cookie-1");
  });

  it("插件自报登录失效：ok 仍为 true，但 error/signIn 如实带出（不摆假数字）", async () => {
    const fx = await makeFixtureWithAccount({
      auth: {
        usage: async () => ({ error: "登录已失效", windows: [], signIn: "expired" }),
      },
    });

    const r = await fx.host.pluginUsage(PROVIDER);
    // ⚠️ ok 只表示「调用本身成功」；插件自报的失败要原样透出给面板显示。
    expect(r.ok).toBe(true);
    expect(r.signIn).toBe("expired");
    expect(r.error).toBe("登录已失效");
    expect(r.windows).toEqual([]);
  });

  it("脏窗口被剔除（used 越界 / name 空），好的窗口照旧返回", async () => {
    const fx = await makeFixtureWithAccount({
      auth: {
        usage: async () => ({
          windows: [
            { name: "5h", used: 42 },
            { name: "周", used: 150 }, // 越界 → 整项剔除
            { name: "", used: 10 }, // name 空 → 整项剔除
            { name: "月", used: null }, // 插件说不知道 → 保留，used=null
          ],
        }),
      },
    });

    const r = await fx.host.pluginUsage(PROVIDER);
    expect(r.windows?.map((w) => w.name)).toEqual(["5h", "月"]);
    expect(r.windows?.[1]?.used).toBeNull();
  });

  it("插件没有 auth.usage 钩子 → ok:false + 如实原因（不假装有额度）", async () => {
    const fx = await makeFixtureWithAccount({ auth: { loader: async () => ({}) } });
    const r = await fx.host.pluginUsage(PROVIDER);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("auth.usage");
  });

  it("Bun 子进程插件 → 如实说「暂不支持」（那条路只有 loader 钩子）", async () => {
    const fx = await makeFixtureWithAccount(
      { auth: { loader: async () => ({}) } },
      { bunHostOf: () => ({}) as unknown as BunPluginRpcPort },
    );
    const r = await fx.host.pluginUsage(PROVIDER);
    expect(r.ok).toBe(false);
    expect(r.error).toContain("Bun");
  });
});

describe("pluginAction（L3）：调插件 auth.action", () => {
  it("执行动作并回传插件的 message（前端只显示，不自动打开）", async () => {
    let seenId: unknown = null;
    const fx = await makeFixtureWithAccount({
      auth: {
        action: async (_getAuth: unknown, _provider: unknown, opts?: { id?: string }) => {
          seenId = opts?.id;
          return { message: "已导出到 C:/tmp/accounts.json" };
        },
      },
    });

    const r = await fx.host.pluginAction(PROVIDER, "export");
    expect(r.ok).toBe(true);
    expect(r.message).toBe("已导出到 C:/tmp/accounts.json");
    expect(seenId).toBe("export");
  });

  it("没有 auth.action 钩子 → ok:false + 如实原因", async () => {
    const fx = await makeFixtureWithAccount({ auth: { loader: async () => ({}) } });
    const r = await fx.host.pluginAction(PROVIDER, "export");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("auth.action");
  });

  it("动作 id 为空 → 直接拒（没有 id 不知道调哪个动作）", async () => {
    const fx = await makeFixtureWithAccount({ auth: { loader: async () => ({}) } });
    const r = await fx.host.pluginAction(PROVIDER, "");
    expect(r.ok).toBe(false);
    expect(r.error).toContain("动作 id");
  });
});

describe("额度文案：used 是「已用」，不是「剩余」", () => {
  it("有百分比 → 「已用 N%」，绝不说「剩余」", () => {
    expect(usageValueOf({ name: "5h", used: 42 })).toBe("已用 42%");
    expect(usageValueOf({ name: "5h", used: 42 })).not.toContain("剩余");
    expect(usageValueOf({ name: "5h", used: 0 })).toBe("已用 0%");
    expect(usageValueOf({ name: "5h", used: 100 })).toBe("已用 100%");
  });

  it("插件说不知道百分比但给了额度数字 → 仍写「已用」", () => {
    expect(usageValueOf({ name: "月", used: null, amount: 5, limit: 10, unit: "次" })).toBe(
      "已用 5/10 次",
    );
  });

  it("什么都没有 → 「已用 —」，不编数字", () => {
    expect(usageValueOf({ name: "月", used: null })).toBe("已用 —");
  });

  it("徽章：窗口名 + 已用值 + 重置时间；色调按已用比例", () => {
    const badge = usageBadgeOf({ name: "5h", used: 42 });
    expect(badge.key).toBe("5h");
    expect(badge.value).toBe("已用 42%");
    expect(badge.tone).toBe("ok");
    expect(usageBadgeOf({ name: "5h", used: 95 }).tone).toBe("bad");
    expect(usageBadgeOf({ name: "5h", used: 70 }).tone).toBe("warn");
    expect(usageBadgeOf({ name: "5h", used: null }).tone).toBeUndefined();
  });

  it("重置时间：24 小时内给 HH:MM，更远给 MM-DD，非法值给 null", () => {
    const soon = Date.now() + 60 * 60 * 1000;
    expect(resetTextOf(soon)).toMatch(/^重置 \d{2}:\d{2}$/);
    const later = Date.now() + 5 * 24 * 3600 * 1000;
    expect(resetTextOf(later)).toMatch(/^重置 \d{2}-\d{2}$/);
    expect(resetTextOf("not-a-date")).toBeNull();
    expect(resetTextOf(undefined)).toBeNull();
  });

  it("失败原因：登录失效 / 调用失败都如实显示；成功且无错 → null", () => {
    expect(usageErrorText({ ok: true, signIn: "expired" })).toContain("登录已失效");
    expect(usageErrorText({ ok: true, signIn: "expired", error: "cookie 过期" })).toBe("cookie 过期");
    expect(usageErrorText({ ok: false, error: "插件未加载" })).toBe("插件未加载");
    expect(usageErrorText({ ok: false })).toBe("额度读取失败");
    expect(usageErrorText({ ok: true })).toBeNull();
  });
});
