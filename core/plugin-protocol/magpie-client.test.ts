/**
 * magpie client 通道映射的单元测试（纯逻辑，不发网络、不碰真实凭据）。
 *
 * 纪律：假 body / 假行，断言映射方向（毫秒↔秒、字段名、raw 落键），
 * 与 AGENTS.md「单元测试一律 node 环境」一致。
 */

import { describe, expect, it } from "vitest";
import {
  authRowUsernameOf,
  magpieAuthBodyOf,
  magpieAuthUpdateOf,
  type CredentialRowLike,
  type MagpieClient,
} from "./magpie-client.js";

const row = (over: Partial<CredentialRowLike>): CredentialRowLike => ({
  provider: "trae",
  username: "bvbhu1118",
  secret: "old-jwt",
  refreshSecret: "old-refresh",
  expiresAt: 1798928370,
  raw: { uid: "100038", deviceId: "100038", devicePrivateKey: "old-key" },
  ...over,
});

describe("magpieAuthUpdateOf：client.auth.set body → vault.rotate update", () => {
  it("access/refresh/expires(毫秒)/设备字段全映射，expires 压成秒", () => {
    const update = magpieAuthUpdateOf({
      type: "oauth",
      access: "new-jwt",
      refresh: "new-refresh",
      expires: 1798928370617, // 毫秒
      uid: "100038",
      accountId: "bvbhu1118",
      deviceId: "100038",
      machineId: "mach-1",
      devicePublicKey: "pub",
      devicePrivateKey: "new-key",
      clientId: "ono9krqynydwx5",
      region: "cn",
      api: "https://trae-api-cn.mchost.guru/v1",
      host: "api.trae.cn",
      authHost: "api.trae.cn",
      refreshExpiresAt: 1800000000,
      refreshLead: 300,
      refreshEndSettled: false,
    });
    expect(update.secret).toBe("new-jwt");
    expect(update.refreshSecret).toBe("new-refresh");
    expect(update.expiresAt).toBe(1798928370); // 毫秒 → 秒
    expect(update.rawPatch).toMatchObject({
      uid: "100038",
      accountId: "bvbhu1118",
      deviceId: "100038",
      machineId: "mach-1",
      devicePublicKey: "pub",
      devicePrivateKey: "new-key",
      clientId: "ono9krqynydwx5",
      region: "cn",
      api: "https://trae-api-cn.mchost.guru/v1",
      host: "api.trae.cn",
      authHost: "api.trae.cn",
      refreshExpiresAt: 1800000000,
      refreshLead: 300,
      refreshEndSettled: false,
    });
  });

  it("expires 已是秒量级（< 1e12）时不除 1000", () => {
    expect(magpieAuthUpdateOf({ access: "j", expires: 1798928370 }).expiresAt).toBe(1798928370);
  });

  it("空串/undefined/null 一律不覆盖（rotate undefined = 保留语义）", () => {
    const update = magpieAuthUpdateOf({
      access: "j",
      refresh: "",
      expires: 0,
      uid: "",
      deviceId: null,
    });
    expect(update.secret).toBe("j");
    expect(update.refreshSecret).toBeUndefined();
    expect(update.expiresAt).toBeUndefined();
    expect(update.rawPatch).toEqual({});
  });

  it("坏 body（null/字符串/缺字段）不抛，退化成空 update", () => {
    for (const bad of [null, undefined, "oops", 42, {}]) {
      const update = magpieAuthUpdateOf(bad);
      expect(update.secret).toBeUndefined();
      expect(update.rawPatch).toEqual({});
    }
  });
});

describe("magpieAuthBodyOf：credential 行 → magpie auth body（auth.get 返回）", () => {
  it("oauth 行：access/refresh/expires(秒→毫秒)/raw 字段按 magpie 字段名回吐", () => {
    const body = magpieAuthBodyOf(
      row({ raw: { uid: "100038", deviceId: "100038", accountId: "bvbhu1118", consoleChat: false } }),
    );
    expect(body).toMatchObject({
      type: "oauth",
      access: "old-jwt",
      refresh: "old-refresh",
      expires: 1798928370000,
      uid: "100038",
      deviceId: "100038",
      accountId: "bvbhu1118",
      consoleChat: false,
    });
  });

  it("api 行（无 refresh）：type=api、不带 refresh", () => {
    const body = magpieAuthBodyOf(row({ refreshSecret: null }));
    expect(body["type"]).toBe("api");
    expect(body["refresh"]).toBeUndefined();
  });

  it("expiresAt 为 null 时不带 expires 键", () => {
    expect(magpieAuthBodyOf(row({ expiresAt: null }))["expires"]).toBeUndefined();
  });
});

describe("authRowUsernameOf：多账号按 uid/accountId 匹配行", () => {
  const rows: CredentialRowLike[] = [
    row({ username: "bvbhu1118", raw: { uid: "100038", accountId: "bvbhu1118" } }),
    row({ username: "bvbhu7565", raw: { uid: "100045", accountId: "bvbhu7565" } }),
  ];

  it("uid 命中 → 该行 username（不是 rows[0]）", () => {
    expect(authRowUsernameOf(rows, { uid: "100045", access: "x" })).toBe("bvbhu7565");
  });

  it("accountId 命中 raw.accountId 或 username", () => {
    expect(authRowUsernameOf(rows, { accountId: "bvbhu1118" })).toBe("bvbhu1118");
  });

  it("匹配不到 → undefined（调用方不猜）", () => {
    expect(authRowUsernameOf(rows, { access: "x", uid: "999" })).toBeUndefined();
    expect(authRowUsernameOf(rows, { access: "x" })).toBeUndefined();
  });

  it("空 rows → undefined", () => {
    expect(authRowUsernameOf([], { uid: "100038" })).toBeUndefined();
  });
});

describe("MagpieClient 类型形状", () => {
  it("宿主注入的 client 满足 magpie 契约（get/set 可缺省）", () => {
    const client = {
      auth: {
        get: async (call: { path: { id: string } }) => ({ access: "x" }),
        set: async (call: { path: { id: string }; body: unknown }) => undefined,
      },
    } satisfies MagpieClient;
    expect(client.auth?.set).toBeTypeOf("function");
  });
});
