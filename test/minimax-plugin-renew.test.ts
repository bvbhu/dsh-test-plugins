/**
 * minimax 插件 401 自动续期 —— setup 级接线测试（2026-12-16）。
 *
 * 用户报「minimax 为什么老是账号登录失效」：access token 约 12 小时过期，
 * 原生额度探测早接了续期，但插件化后的**模型请求路径**没接。本次给插件工厂
 * 注入 `options.renewCredential`（setup 闭包调 `renewMinimaxAccount`），插件
 * 401 时请求续期并重试一次。
 *
 * 这里验证接线本身（零网络：`minimaxRefreshToken` 被 vi.mock 替换）：
 *   1. setup 造出的插件 options 里真有 `renewCredential`，按 username 续期；
 *   2. 续期后**写回库里该 username 的凭据**（secret / refreshSecret / expiresAt 秒）；
 *   3. 另一个账号的凭据不动（不串号）；
 *   4. 无 refresh_secret 的账号回 null（不重试）；
 *   5. 同一账号并发续期只打一次上游（单飞表在 `panel/minimax-renew.ts`，这里只验证
 *      宿主闭包没有再套一层、且复用同一实现）。
 */

import { afterAll, beforeAll, describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";

const refreshMock = vi.hoisted(() => vi.fn());

vi.mock("@as-one/core/src/connectors/minimax-signin.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("@as-one/core/src/connectors/minimax-signin.js")>();
  return {
    ...actual,
    minimaxRefreshToken: refreshMock,
  };
});

const { setupAsOne } = await import("../src/setup.js");

/** 假插件：把 options.renewCredential 暴露到 globalThis，测试直接调它。 */
function writeRenewPluginWithGlobal(dir: string): string {
  const path = join(dir, "renew-plugin-global.mjs");
  writeFileSync(
    path,
    [
      `export default async (_input, options) => {`,
      `  globalThis.__mmRenew = options?.renewCredential;`,
      `  return {`,
      `    auth: { loader: async () => ({ baseURL: "http://127.0.0.1:9/v1", fetch: async () => new Response("ok") }) },`,
      `  };`,
      `};`,
      ``,
    ].join("\n"),
    "utf8",
  );
  return path;
}

const DIR = mkdtempSync(join(tmpdir(), "as-one-minimax-renew-"));
const REAL_AS_ONE_HOME = process.env.AS_ONE_HOME;
const REAL_AS_ONE_BINDINGS = process.env.AS_ONE_BOT_BINDINGS;

beforeAll(() => {
  const home = mkdtempSync(join(tmpdir(), "as-one-home-"));
  process.env.AS_ONE_HOME = home;
  process.env.AS_ONE_BOT_BINDINGS = join(home, "bot-bindings.json");
});

afterAll(() => {
  if (REAL_AS_ONE_HOME === undefined) delete process.env.AS_ONE_HOME;
  else process.env.AS_ONE_HOME = REAL_AS_ONE_HOME;
  if (REAL_AS_ONE_BINDINGS === undefined) delete process.env.AS_ONE_BOT_BINDINGS;
  else process.env.AS_ONE_BOT_BINDINGS = REAL_AS_ONE_BINDINGS;
});

describe("minimax 插件续期：setup 注入 options.renewCredential", () => {
  it("401 续期写回该 username 的凭据；另一个账号不受影响（不串号）", async () => {
    refreshMock.mockReset();
    refreshMock.mockResolvedValue({
      accessToken: "mmoat_new_1118",
      refreshToken: "rt_new_1118",
      expiresInSec: 43200,
    });
    const dbPath = join(DIR, `as-one-${Math.random().toString(36).slice(2, 8)}.db`);
    const seed = openDatabase(dbPath);
    seed.provider.insert({ id: "minimax", base_url: null, protocol: "plugin", env_prefix: null });
    seed.credential.set({
      provider: "minimax",
      username: "1118",
      secret: "mmoat_old_1118",
      refresh_secret: "rt_old_1118",
      expires_at: 1,
      raw_json: JSON.stringify({ region: "cn", kind: "oauth" }),
    });
    seed.credential.set({
      provider: "minimax",
      username: "7565",
      secret: "mmoat_old_7565",
      refresh_secret: "rt_old_7565",
      expires_at: 1,
      raw_json: JSON.stringify({ region: "cn", kind: "oauth" }),
    });
    seed.setting.set("plugin.providers", JSON.stringify({ minimax: { spec: writeRenewPluginWithGlobal(DIR) } }));
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const renew = (globalThis as unknown as { __mmRenew?: (u: string) => Promise<{ access: string } | null> }).__mmRenew;
    expect(typeof renew).toBe("function");
    if (typeof renew !== "function") return;

    const before = Math.floor(Date.now() / 1000);
    const out = await renew("1118");
    expect(out).toEqual({ access: "mmoat_new_1118" });
    // 只打了一次 refresh，且用的是库里 1118 的 refresh_secret（不是快照）。
    expect(refreshMock).toHaveBeenCalledTimes(1);
    expect(refreshMock.mock.calls[0][0]).toMatchObject({ refreshToken: "rt_old_1118", region: "cn" });

    // 1118 已写回；7565 保持原样（不串号）。
    expect((await rt.vault.secret("minimax", "1118"))).toBe("mmoat_new_1118");
    const row1118 = await rt.vault.get("minimax", "1118");
    expect(row1118?.refreshSecret).toBe("rt_new_1118");
    expect(row1118?.expiresAt ?? 0).toBeGreaterThan(before);
    expect(await rt.vault.secret("minimax", "7565")).toBe("mmoat_old_7565");
    expect((await rt.vault.get("minimax", "7565"))?.refreshSecret).toBe("rt_old_7565");

    rt.dispose();
  });

  it("无 refresh_secret 的账号 → 续期回 null（不重试，不写库）", async () => {
    refreshMock.mockReset();
    const dbPath = join(DIR, `as-one-${Math.random().toString(36).slice(2, 8)}.db`);
    const seed = openDatabase(dbPath);
    seed.provider.insert({ id: "minimax", base_url: null, protocol: "plugin", env_prefix: null });
    seed.credential.set({
      provider: "minimax",
      username: "norefresh",
      secret: "mmoat_old_norefresh",
      refresh_secret: null,
      expires_at: 1,
      raw_json: JSON.stringify({ region: "cn", kind: "oauth" }),
    });
    seed.setting.set("plugin.providers", JSON.stringify({ minimax: { spec: writeRenewPluginWithGlobal(DIR) } }));
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const renew = (globalThis as unknown as { __mmRenew?: (u: string) => Promise<{ access: string } | null> }).__mmRenew;
    if (typeof renew !== "function") throw new Error("renewCredential 未注入");
    expect(await renew("norefresh")).toBeNull();
    expect(refreshMock).not.toHaveBeenCalled();
    expect(await rt.vault.secret("minimax", "norefresh")).toBe("mmoat_old_norefresh");
    rt.dispose();
  });

  it("同一账号并发续期只打一次上游（复用 minimax-renew 的单飞表）", async () => {
    refreshMock.mockReset();
    let resolveRefresh!: (v: { accessToken: string; refreshToken: string; expiresInSec: number }) => void;
    refreshMock.mockImplementation(
      () =>
        new Promise((resolve) => {
          resolveRefresh = resolve;
        }),
    );
    const dbPath = join(DIR, `as-one-${Math.random().toString(36).slice(2, 8)}.db`);
    const seed = openDatabase(dbPath);
    seed.provider.insert({ id: "minimax", base_url: null, protocol: "plugin", env_prefix: null });
    seed.credential.set({
      provider: "minimax",
      username: "1118",
      secret: "mmoat_old_1118",
      refresh_secret: "rt_old_1118",
      expires_at: 1,
      raw_json: JSON.stringify({ region: "cn", kind: "oauth" }),
    });
    seed.setting.set("plugin.providers", JSON.stringify({ minimax: { spec: writeRenewPluginWithGlobal(DIR) } }));
    seed.close();

    const rt = await setupAsOne({ dbPath, env: {} });
    const renew = (globalThis as unknown as { __mmRenew?: (u: string) => Promise<{ access: string } | null> }).__mmRenew;
    if (typeof renew !== "function") throw new Error("renewCredential 未注入");
    const a = renew("1118");
    const b = renew("1118");
    // 等两个调用都进入单飞表后放行 refresh。
    await new Promise((r) => setTimeout(r, 20));
    resolveRefresh({ accessToken: "mmoat_new_1118", refreshToken: "rt_new_1118", expiresInSec: 43200 });
    const [ra, rb] = await Promise.all([a, b]);
    expect(ra).toEqual({ access: "mmoat_new_1118" });
    expect(rb).toEqual({ access: "mmoat_new_1118" });
    expect(refreshMock).toHaveBeenCalledTimes(1);
    rt.dispose();
  });
});
