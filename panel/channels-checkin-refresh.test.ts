/**
 * 签到前令牌刷新回归（用户 2026-12-02 m16921：fresh 与渠道签到同步）。
 *
 * 统一入口是 `checkinClaim`：手动「全部签到」与 scripts/checkin-all.mjs 的自动
 * checkinAll 都经它。真领取（confirm=true）前必须 await 装配层注入的刷新闸门，
 * 且只传当前 provider；干跑/状态查询保持只读不刷新；刷新异常 fail-open。
 */
import { describe, expect, it, vi } from "vitest";
import type { CheckinInputAccount } from "./channels-methods.js";
import { createChannelsMethods } from "./channels-methods.js";
import type { ChannelsMethodsDeps } from "./channels-methods.js";
import type { PanelContext } from "./context.js";

function makeCtx(): PanelContext {
  return {
    registry: {
      getProvider: (pid: string) => ({ provider: pid, protocol: pid, baseUrl: null }),
    },
  } as unknown as PanelContext;
}

const account: CheckinInputAccount = {
  index: 0,
  username: "u1",
  token: "tok",
  enabled: true,
  region: null,
  domain: null,
  uid: null,
  enterprise_id: null,
  extra: {},
};

function makeDeps(overrides: Record<string, unknown> = {}): ChannelsMethodsDeps {
  const deps: Record<string, unknown> = {
    chQuotaCache: new Map(),
    realModelMap: vi.fn(() => new Map()),
    modelViewOf: vi.fn(() => undefined),
    stripMemberFromLogicalModels: vi.fn(() => 0),
    accountsWithKey: vi.fn(async () => []),
    autoAdoptTrae: vi.fn(async () => ""),
    catalogCooldownStateOf: vi.fn(() => ({})),
    catalogFetchedAt: new Map(),
    catalogRows: new Map(),
    chAwaitCatalog: vi.fn(async () => ({})),
    chAwaitQuota: vi.fn(async () => null),
    chCreditsOf: vi.fn(() => ({})),
    chMaybeFetchQuota: vi.fn(() => undefined),
    channelAccountsOf: vi.fn(async () => []),
    checkinAccountsOf: vi.fn(async () => [account]),
    checkinBaseOf: vi.fn(() => null),
    checkinClaimOne: vi.fn(async () => ({ status: "already", message: "今日已签" })),
    doRefreshRun: vi.fn(async () => ({})),
    getClientPathsImpl: vi.fn(async () => ({})),
    mergeCatalog: vi.fn(() => 0),
    mergedChannelModels: vi.fn(() => []),
    modelsSourceOf: vi.fn(() => ""),
    probeClientPath: vi.fn(async () => ({})),
    probeProviderModels: vi.fn(async () => ({})),
    rawStrOf: vi.fn(() => null),
    refreshAccountsOf: vi.fn(async () => []),
    refreshInFlight: new Map(),
    refreshLedger: new Map(),
    refreshRowBase: vi.fn(() => ({})),
    safeExists: vi.fn(() => false),
    serializeReasoningEfforts: vi.fn(() => null),
  };
  return Object.assign(deps, overrides) as unknown as ChannelsMethodsDeps;
}

describe("checkinClaim 前刷新令牌（m16921）", () => {
  it("confirm=true 先 await refreshBeforeCheckin(pid)，再领取", async () => {
    const calls: string[] = [];
    const refreshBeforeCheckin = vi.fn(async (pid?: string) => {
      calls.push(`refresh:${pid ?? "all"}`);
    });
    const checkinClaimOne = vi.fn(async () => {
      calls.push("claim");
      return { status: "claimed" as const, message: "ok", credit: 100 };
    });
    const methods = createChannelsMethods(makeCtx(), makeDeps({ refreshBeforeCheckin, checkinClaimOne }));

    const result = await methods.checkinClaim("workbuddy", true);

    expect(result.ok).toBe(true);
    expect(calls).toEqual(["refresh:workbuddy", "claim"]);
    expect(refreshBeforeCheckin).toHaveBeenCalledWith("workbuddy");
  });

  it("dry-run（confirm=false）不刷新令牌", async () => {
    const refreshBeforeCheckin = vi.fn(async () => undefined);
    const methods = createChannelsMethods(makeCtx(), makeDeps({ refreshBeforeCheckin }));

    await methods.checkinClaim("workbuddy", false);

    expect(refreshBeforeCheckin).not.toHaveBeenCalled();
  });

  it("刷新失败只记日志，签到继续（fail-open）", async () => {
    const refreshBeforeCheckin = vi.fn(async () => {
      throw new Error("tick exploded");
    });
    const checkinClaimOne = vi.fn(async () => ({ status: "claimed" as const, message: "ok", credit: 100 }));
    const methods = createChannelsMethods(makeCtx(), makeDeps({ refreshBeforeCheckin, checkinClaimOne }));

    const result = await methods.checkinClaim("workbuddy", true);

    expect(result.ok).toBe(true);
    expect(checkinClaimOne).toHaveBeenCalledTimes(1);
  });

  it("不支持签到的渠道不触发刷新", async () => {
    const refreshBeforeCheckin = vi.fn(async () => undefined);
    const methods = createChannelsMethods(makeCtx(), makeDeps({ refreshBeforeCheckin }));

    const result = await methods.checkinClaim("unknown-provider", true);

    expect(result.ok).toBe(false);
    expect(refreshBeforeCheckin).not.toHaveBeenCalled();
  });
});
