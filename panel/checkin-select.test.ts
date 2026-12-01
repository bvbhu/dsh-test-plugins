/**
 * 签到账号选择回归（2026-12-02）。
 *
 * 现场：WorkBuddy 旧令牌被上游作废，用户重登后「自动发现」导入了新账号，旧的只是
 * 停用（vault 里仍在、序号更小）。于是
 *   - `checkinStatus` 的「代表账号」一直落在停用的死账号上 → 面板与概览长期 401；
 *   - `checkinClaim` 批量模式继续拿它打上游 → 天天一个 401，还污染当日签到报告。
 * 这里把「启用优先 + 显式点名照办」两条语义锁死。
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
  it("没给 index 时只跑启用账号", () => {
    const accounts = [acc(0, false), acc(1, true), acc(2, false), acc(3, true)];
    expect(claimTargetsOf(accounts).targets.map((a) => a.index)).toEqual([1, 3]);
  });

  it("给了 index 时只跑那一个，即使已停用（用户点了那一行）", () => {
    const accounts = [acc(0, false), acc(1, true)];
    expect(claimTargetsOf(accounts, 0).targets.map((a) => a.index)).toEqual([0]);
  });

  it("全部停用时不给目标，并说明原因（不再拿失效令牌打上游）", () => {
    const picked = claimTargetsOf([acc(0, false), acc(1, false)]);
    expect(picked.targets).toEqual([]);
    expect(picked.reason).toBe("该渠道没有启用的凭据(全部已停用),跳过签到");
  });

  it("空输入时同样返回「全部已停用」原因（上层已先行拦截「该渠道没有凭据」）", () => {
    const picked = claimTargetsOf([]);
    expect(picked.targets).toEqual([]);
    expect(picked.reason).toBe("该渠道没有启用的凭据(全部已停用),跳过签到");
  });

  it("index 不存在时原因里带序号", () => {
    const picked = claimTargetsOf([acc(0)], 3);
    expect(picked.targets).toEqual([]);
    expect(picked.reason).toBe("账号序号不存在: 3");
  });
});
