/**
 * 签到账号选择回归（2026-12-02；当日下午按用户 m16865 修订「签全部」）。
 *
 * 现场：WorkBuddy 旧令牌被上游作废，用户重登后「自动发现」导入了新账号，旧的只是
 * 停用（vault 里仍在、序号更小）。`checkinStatus` 的代表账号仍启用优先，避免面板
 * 长期 401；但 `checkinClaim` 批量模式按 m16865 改为**签全部账号**，无令牌由上层
 * 跳过。失效旧账号已由 db-cleanup-wb 从 DB 物理删除，不会签出 401。
 */
import { describe, expect, it } from "vitest";
import { claimTargetsOf, pickRepresentativeAccount } from "./checkin-select.js";
import type { SelectableAccount } from "./checkin-select.js";

/** 造一个可选账号：序号 + 是否有令牌 + 是否启用。 */
function acc(index: number, enabled = true, token: string | null = `tok-${index}`): SelectableAccount {
  return { index, enabled, token };
}

describe("pickRepresentativeAccount（checkinStatus 的代表账号）", () => {
  it("没给 index 时跳过停用账号，选第一个启用的", () => {
    const accounts = [acc(0, false), acc(1, true), acc(2, true)];
    expect(pickRepresentativeAccount(accounts).account?.index).toBe(1);
  });

  it("全部停用时退回第一个（诚实反映仍会失败），不报「没有凭据」", () => {
    const accounts = [acc(0, false), acc(1, false)];
    const picked = pickRepresentativeAccount(accounts);
    expect(picked.account?.index).toBe(0);
    expect(picked.reason).toBeNull();
  });

  it("给了 index 就照办，即使那个账号已停用（调用方明确要它）", () => {
    const accounts = [acc(0, false), acc(1, true)];
    expect(pickRepresentativeAccount(accounts, 0).account?.index).toBe(0);
  });

  it("index 不存在时给出可读原因", () => {
    const picked = pickRepresentativeAccount([acc(0)], 9);
    expect(picked.account).toBeNull();
    expect(picked.reason).toBe("账号序号不存在: 9");
  });

  it("没有带令牌的账号时给出原因", () => {
    const picked = pickRepresentativeAccount([], undefined);
    expect(picked.account).toBeNull();
    expect(picked.reason).toBe("该渠道没有带令牌的凭据,无法查询签到");
  });
});

describe("claimTargetsOf（checkinClaim 的批量目标）", () => {
  it("没给 index 时签全部账号（含停用，m16865）", () => {
    const accounts = [acc(0, false), acc(1, true), acc(2, false), acc(3, true)];
    expect(claimTargetsOf(accounts).targets.map((a) => a.index)).toEqual([0, 1, 2, 3]);
  });

  it("给了 index 时只跑那一个，即使已停用（用户点了那一行）", () => {
    const accounts = [acc(0, false), acc(1, true)];
    expect(claimTargetsOf(accounts, 0).targets.map((a) => a.index)).toEqual([0]);
  });

  it("全部停用也照签（失效旧账号已删除；无令牌由 checkinClaimOne 跳过）", () => {
    const picked = claimTargetsOf([acc(0, false), acc(1, false)]);
    expect(picked.targets.map((a) => a.index)).toEqual([0, 1]);
    expect(picked.reason).toBeNull();
  });

  it("空输入时返回空目标且不报「全部停用」", () => {
    const picked = claimTargetsOf([]);
    expect(picked.targets).toEqual([]);
    expect(picked.reason).toBeNull();
  });

  it("index 不存在时原因里带序号", () => {
    const picked = claimTargetsOf([acc(0)], 3);
    expect(picked.targets).toEqual([]);
    expect(picked.reason).toBe("账号序号不存在: 3");
  });
});
