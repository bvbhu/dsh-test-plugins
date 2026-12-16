/**
 * `aggregateTraeCheckin` 真实实现回归（2026-12-16）。
 *
 * 用户报「顶部渠道标签 Trae 只显示已签,不像 WorkBuddy/MiniMax 那样有
 * `N/N 已签 · 今日 M×N`」。根因在后端:trae 分支逐账号读 status 后写死
 * `countExact:false` / `perAccountCredit:null`(2026-11-11 的设备限制决策),
 * 前端共享纯函数据此只输出「已签」。
 *
 * 设备限制的前提已随 `trae.checkin.derived_device_id` 开关消失(开启后每账号
 * 派生独立设备号),所以这里把聚合抽成纯函数并直接测生产实现:
 * `countExact:true` + 统一单账号值 → 前端 display 出 `2/2 已签 · 今日 100×2`。
 */
import { describe, expect, it } from "vitest";
import { aggregateTraeCheckin } from "./trae-checkin-aggregate.js";
import { checkinChipText } from "./checkin-chip-format.js";
import type { CheckinChannelStatus } from "./types.js";

/** 把聚合结果塞进 CheckinChannelStatus,验证前端 chip 真的按新口径拼文案。 */
function statusOf(
  accounts: number,
  agg: ReturnType<typeof aggregateTraeCheckin>,
): CheckinChannelStatus {
  return {
    provider: "trae",
    label: "Trae",
    accounts,
    countExact: true,
    checkedIn: agg.checkedIn,
    pending: agg.pending,
    dailyCredit: agg.dailyCredit,
    perAccountCredit: agg.perAccountCredit,
    streak: null,
    reason: null,
    error: null,
    supported: true,
  };
}

describe("aggregateTraeCheckin：逐账号精确计数 + 单账号积分", () => {
  it("两个账号都签上、各 100 → 2/2 已签 · 今日 100×2", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: true, points: 100 },
      { checkedIn: true, points: 100 },
    ]);
    expect(agg).toEqual({
      checkedIn: 2,
      pending: 0,
      dailyCredit: 200,
      perAccountCredit: 100,
    });
    expect(checkinChipText(statusOf(2, agg))).toBe("2/2 已签 · 今日 100×2");
  });

  it("只签上一个 → 1/2,单账号值不给(不是 ×1),不把未签账号的额度算进来", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: true, points: 100 },
      { checkedIn: false, points: 100 }, // 未签账号也有今日额度,不能计
    ]);
    expect(agg).toEqual({
      checkedIn: 1,
      pending: 1,
      dailyCredit: 100,
      perAccountCredit: null,
    });
    expect(checkinChipText(statusOf(2, agg))).toBe("1/2 已签 · 今日 100");
  });

  it("设备短路的账号不冒充已签:只算真 checked_in 的账号", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: true, points: 100 },
      { checkedIn: false, points: 100 }, // did_checked_in=true 但 checked_in=false
    ]);
    expect(agg.checkedIn).toBe(1);
    expect(agg.pending).toBe(1);
    expect(agg.dailyCredit).toBe(100);
  });

  it("读不到额度(0/null)不显示 0 积分", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: true, points: 0 },
      { checkedIn: false, points: null },
    ]);
    expect(agg.dailyCredit).toBeNull();
    expect(agg.perAccountCredit).toBeNull();
    expect(checkinChipText(statusOf(2, agg))).toBe("1/2 已签");
  });

  it("积分不一致 → 显示合计而不是谎报统一 ×N", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: true, points: 100 },
      { checkedIn: true, points: 400 },
    ]);
    expect(agg.perAccountCredit).toBeNull();
    expect(agg.dailyCredit).toBe(500);
    expect(checkinChipText(statusOf(2, agg))).toBe("2/2 已签 · 今日 500");
  });

  it("查询失败的账号不进分子/分母,已签帐号照常计数", () => {
    const agg = aggregateTraeCheckin([
      { checkedIn: null, points: null },
      { checkedIn: true, points: 100 },
    ]);
    expect(agg.checkedIn).toBe(1);
    expect(agg.pending).toBe(0);
    expect(agg.dailyCredit).toBe(100);
  });
});
