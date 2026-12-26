/**
 * magpie client 工厂（vault 接线）的单测（2026-12-26，trae 续期落库）。
 *
 * 覆盖：
 *   1. `client.auth.set` 按 body 的 uid 匹配到**正确的行**（多账号不能按
 *      rows[0]：续期 A 写到 B 的行会串号，把 B 的 refresh token 覆盖成 A 的）；
 *   2. 写回形状：secret/refreshSecret/expiresAt（毫秒→秒）+ 设备身份进 raw；
 *   3. `client.auth.get` 回 magpie 字段名的 auth body（插件 fromAuth 直读）；
 *   4. 匹配不到且 body 带 access → 按 magpie「set 即建」建行；不带 access 不建。
 *
 * 纪律：MemoryCredentialBackend 内存库，零网络（base_url 写 127.0.0.1:9）。
 */

import { describe, expect, it } from "vitest";
import {
  CredentialVault,
  MemoryCredentialBackend,
} from "@as-one/core/src/config/credentials.js";

import { createMagpieClientOf } from "./plugin-magpie-client.js";

/** 不可达端口 —— 万一接线漏了兜底也不会真连到 Trae。 */
const DEAD_HOST = "http://127.0.0.1:9";

function makeVault(rows: Array<{ provider: string; username: string; raw?: Record<string, unknown> }>) {
  const backend = new MemoryCredentialBackend(
    rows.map((r) => ({
      provider: r.provider,
      username: r.username,
      secret: `old-${r.username}`,
      refresh_secret: `old-refresh-${r.username}`,
      expires_at: 1_800_000_000,
      raw_json: JSON.stringify({ uid: r.raw?.uid ?? `uid-${r.username}`, ...(r.raw ?? {}) }),
    })),
  );
  return new CredentialVault(backend);
}

describe("createMagpieClientOf：client.auth.set/get ↔ vault", () => {
  it("set 按 uid 匹配写回**正确行**（不是 rows[0]）", async () => {
    const vault = makeVault([
      { provider: "trae", username: "bvbhu1118", raw: { uid: "100038" } },
      { provider: "trae", username: "bvbhu7565", raw: { uid: "100045" } },
    ]);
    const client = createMagpieClientOf(vault)();

    await client.auth!.set({ path: { id: "trae" }, body: { access: "new-B", refresh: "new-refresh-B", expires: 1_900_000_000_000, uid: "100045", deviceId: "100045" } });

    const rowB = await vault.get("trae", "bvbhu7565");
    expect(rowB?.secret).toBe("new-B");
    expect(rowB?.refreshSecret).toBe("new-refresh-B");
    expect(rowB?.expiresAt).toBe(1_900_000_000); // 毫秒 → 秒
    expect(rowB?.raw["deviceId"]).toBe("100045");

    const rowA = await vault.get("trae", "bvbhu1118");
    expect(rowA?.secret).toBe("old-bvbhu1118"); // A 行原样未动
    expect(rowA?.refreshSecret).toBe("old-refresh-bvbhu1118");
  });

  it("set 的 body 毫秒 expires 压成秒；设备身份字段进 raw", async () => {
    const vault = makeVault([{ provider: "trae", username: "u1", raw: { uid: "u-1" } }]);
    const client = createMagpieClientOf(vault)();
    await client.auth!.set({
      path: { id: "trae" },
      body: {
        access: "jwt-2",
        refresh: "refresh-2",
        expires: 1_900_123_456_789,
        uid: "u-1",
        accountId: "u1",
        machineId: "mach-9",
        devicePrivateKey: "key-9",
        region: "cn",
      },
    });
    const row = await vault.get("trae", "u1");
    expect(row?.secret).toBe("jwt-2");
    expect(row?.refreshSecret).toBe("refresh-2");
    expect(row?.expiresAt).toBe(1_900_123_456);
    expect(row?.raw["machineId"]).toBe("mach-9");
    expect(row?.raw["devicePrivateKey"]).toBe("key-9");
    expect(row?.raw["region"]).toBe("cn");
  });

  it("get 回 magpie 字段名的 auth body（插件 fromAuth 直读）", async () => {
    const vault = makeVault([
      { provider: "trae", username: "u1", raw: { uid: "u-1", deviceId: "d-1" } },
    ]);
    const client = createMagpieClientOf(vault)();
    const body = await client.auth!.get({ path: { id: "trae" } });
    expect(body).toMatchObject({
      type: "oauth",
      access: "old-u1",
      refresh: "old-refresh-u1",
      expires: 1_800_000_000_000,
      uid: "u-1",
      deviceId: "d-1",
    });
  });

  it("get 空 provider / 无行 → null（插件按未登录处理，不猜）", async () => {
    const vault = makeVault([]);
    const client = createMagpieClientOf(vault)();
    expect(await client.auth!.get({ path: { id: "" } })).toBeNull();
    expect(await client.auth!.get({ path: { id: "trae" } })).toBeNull();
  });

  it("库里无行且 body 带 access → 建行（magpie「set 即建」）；已有行时匹配不到不建（rotate 抛错冒给插件重试）", async () => {
    // ① 无行：set 即建。
    const empty = makeVault([]);
    const clientEmpty = createMagpieClientOf(empty)();
    await clientEmpty.auth!.set({
      path: { id: "trae" },
      body: { uid: "brand-new-uid", access: "jwt-new", refresh: "refresh-new", expires: 1_900_000_000_000 },
    });
    const created = await empty.get("trae", "brand-new-uid");
    expect(created?.secret).toBe("jwt-new");
    expect(created?.refreshSecret).toBe("refresh-new");

    // ② 已有行但 body 的 uid 匹配不到：不建行、不覆盖任何行 —— rotate 抛错
    //    冒到插件的 saveRenewal（社区包据此进 unsaved 重试），宿主不吞。
    const vault = makeVault([{ provider: "trae", username: "u1", raw: { uid: "u-1" } }]);
    const client = createMagpieClientOf(vault)();
    await expect(
      client.auth!.set({ path: { id: "trae" }, body: { uid: "unknown" } }),
    ).rejects.toThrow();
    const still = await vault.get("trae", "u1");
    expect(still?.secret).toBe("old-u1");
  });

  it("provider 取 path.id（不是 hooks 的 provider id）", async () => {
    const vault = makeVault([{ provider: "trae", username: "u1", raw: { uid: "u-1" } }]);
    const client = createMagpieClientOf(vault)();
    await client.auth!.set({ path: { id: "trae" }, body: { access: "jwt", uid: "u-1" } });
    const row = await vault.get("trae", "u1");
    expect(row?.secret).toBe("jwt");
  });
});
