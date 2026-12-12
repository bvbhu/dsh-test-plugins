/**
 * AStudio 桌面登录态发现接线回归（2026-12-12）。
 *
 * 为什么需要这份测试：桌面 session 里有 modelBearerToken + Cookie 三件套，
 * 自动发现必须把它们交给 adopt/connectorExtra；同时缺文件/损坏只能回
 * found:false，不能抛 500。这里只 mock core 层的发现入口，不发网络、
 * 不读真实注册表或 session 文件。
 */
import { describe, expect, it, vi } from "vitest";
import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";
import { adoptVaultFields } from "./adopt-fields.js";

const SESSION = {
  modelBearerToken: "header.eyJleHAiOjE4MDAwMDAwMDB9.signature",
  ssoSessionId: "sso-1",
  accountId: "acct-1",
  token: "cookie-token",
  uid: "uid-1",
  banned: false,
  sessionPath: "C:\\dummy\\astron-session.json",
};

vi.mock("@as-one/core/src/connectors/astudio-at-rest.js", () => ({
  AstudioAtRestError: class AstudioAtRestError extends Error {
    readonly code: string;
    constructor(code: string, message: string) {
      super(message);
      this.name = "AstudioAtRestError";
      this.code = code;
    }
  },
  discoverAstudioDesktopAccounts: vi.fn(async () => [SESSION]),
}));

function makeDomain(): ReturnType<typeof createChannelsDomain> {
  const ctx = {
    db: { credential: { get: () => null }, setting: { get: () => null } },
    registry: { getProvider: () => null, listAccounts: () => [] },
    vault: { list: async () => [], put: async () => {} },
  } as unknown as PanelContext;
  return createChannelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });
}

describe("AStudio 桌面登录态自动发现", () => {
  it("uid 优先作 username，token/expiry/extra 形状对齐 adopt 与 connectorExtra", async () => {
    const domain = makeDomain();
    const res = await domain.methods.discoverChannelAccounts("astudio");
    expect(res.ok).toBe(true);
    expect(res.found).toBe(true);
    expect(res.accounts).toHaveLength(1);
    const acc = res.accounts[0]!;
    expect(acc.username).toBe("uid-1");
    expect(acc.region).toBe("cn");
    expect(acc.token).toBe(SESSION.modelBearerToken);
    expect(acc.token_expires_at_ms).toBe(1800000000000);
    expect(acc.hint).toContain(SESSION.sessionPath);
    expect(acc.hint).not.toContain(SESSION.modelBearerToken);
    expect(acc.extra).toMatchObject({
      ssoSessionId: "sso-1",
      account_id: "acct-1",
      accountId: "acct-1",
      token: "cookie-token",
      cookie_token: "cookie-token",
      uid: "uid-1",
      source: "astudio-desktop",
    });
  });

  it("adopt 落库会跳过 token，但保留 cookie_token（Channel Cookie 不能丢）", () => {
    const fields = adoptVaultFields({
      nowSec: 1,
      extra: {
        ssoSessionId: "s",
        accountId: "a",
        token: "t",
        cookie_token: "t",
      },
    });
    expect(fields.raw).not.toHaveProperty("token");
    expect(fields.raw["cookie_token"]).toBe("t");
  });

  it("发现不到登录态 → ok:true/found:false，不抛 500", async () => {
    const { discoverAstudioDesktopAccounts, AstudioAtRestError } = await import(
      "@as-one/core/src/connectors/astudio-at-rest.js"
    );
    vi.mocked(discoverAstudioDesktopAccounts).mockRejectedValueOnce(
      new AstudioAtRestError("no-session-file", "没找到登录态"),
    );
    const domain = makeDomain();
    const res = await domain.methods.discoverChannelAccounts("astudio");
    expect(res).toMatchObject({ ok: true, provider: "astudio", found: false, accounts: [] });
    expect(res.message).toBe("没找到登录态");
  });
});
