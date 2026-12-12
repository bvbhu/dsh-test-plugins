/**
 * AStudio 签到接线回归（2026-12-12）。
 *
 * 为什么需要这份测试：`secret` 列只放 modelBearerToken，签到 Cookie 三件套在
 * `raw_json`。面板如果没把 raw 透给 core（或把 Bearer 当 Cookie 用），签到会
 * 静默失败；落库失败也不能把已到账的签到判成 failed（同 codearts 用户定案）。
 *
 * 这里走真实装配（createChannelsDomain → checkinClaim → checkinClaimOne →
 * markAstudioCheckin），只 mock 上游 `astudioCheckin` 与 db/vault，不发真实网络。
 */
import { describe, expect, it, vi } from "vitest";
import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

vi.mock("@as-one/core/src/connectors/astudio-usage.js", () => ({
  astudioCheckin: vi.fn(async () => ({
    provider: "astudio" as const,
    username: "u",
    index: 0,
    claimed: true,
    already: false,
    would_claim: false,
    enabled: true,
    code: 0,
    message: "领取成功",
    credit: 100,
    day: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }),
    popup: null,
  })),
}));

const RAW = {
  ssoSessionId: "sso",
  accountId: "acct",
  // adopt 会跳过 raw.token，AStudio 的 Cookie token 必须靠 cookie_token 落库。
  cookie_token: "cookie-token",
};

function makeCtx(options: { brokenDb?: boolean } = {}): {
  ctx: PanelContext;
  stored: () => Record<string, unknown> | null;
} {
  let raw: Record<string, unknown> = { ...RAW };
  const ctx = {
    db: {
      credential: {
        get: () => ({ provider: "astudio", username: "u", raw_json: JSON.stringify(raw) }),
        update: (row: { raw_json: string }) => {
          if (options.brokenDb === true) throw new Error("database is locked");
          raw = JSON.parse(row.raw_json) as Record<string, unknown>;
        },
      },
      setting: { get: () => null },
    },
    registry: {
      getProvider: () => ({ protocol: "astudio", baseUrl: null }),
      getAccount: () => null,
      listProviders: () => [],
    },
    vault: {
      list: async () => [{ provider: "astudio", username: "u", raw }],
      secret: async () => "modelBearerToken",
    },
  } as unknown as PanelContext;
  return { ctx, stored: () => raw };
}

function makeDomain(ctx: PanelContext) {
  return createChannelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });
}

describe("AStudio 签到接线", () => {
  it("raw 三件套透传给 core；claimed 落库后不带 persist_warning", async () => {
    const { ctx, stored } = makeCtx();
    const domain = makeDomain(ctx);
    const res = await domain.methods.checkinClaim("astudio", true);
    expect(res.ok).toBe(true);
    const row = ((res.accounts ?? []) as unknown as Array<Record<string, unknown>>)[0];
    expect(row?.["status"]).toBe("claimed");
    expect("persist_warning" in (row ?? {})).toBe(false);

    const { astudioCheckin } = await import("@as-one/core/src/connectors/astudio-usage.js");
    expect(astudioCheckin).toHaveBeenCalledWith(
      expect.objectContaining({
        username: "u",
        ssoSessionId: "sso",
        accountId: "acct",
        token: "cookie-token",
      }),
      expect.objectContaining({ confirm: true }),
    );
    const record = (stored()?.["astudio_checkin"] ?? {}) as Record<string, unknown>;
    expect(Number(record["credit"])).toBe(100);
    expect(Number(record["claimed_at_ms"])).toBeGreaterThan(0);
  });

  it("落库抛错 → status 仍是 claimed，且带 persist_warning（积分已到账不能判失败）", async () => {
    const { ctx } = makeCtx({ brokenDb: true });
    const domain = makeDomain(ctx);
    const spy = vi.spyOn(console, "error").mockImplementation(() => {});
    try {
      const res = await domain.methods.checkinClaim("astudio", true);
      const row = ((res.accounts ?? []) as unknown as Array<Record<string, unknown>>)[0];
      expect(row?.["status"]).toBe("claimed");
      expect(String(row?.["persist_warning"] ?? "")).toContain("database is locked");
      expect(spy).toHaveBeenCalled();
    } finally {
      spy.mockRestore();
    }
  });
});
