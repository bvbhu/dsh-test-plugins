/**
 * 插件渠道**逐账号签到状态**（2026-12-16 用户报「wb 为什么没有多账号签到」）。
 *
 * ## 事故形态
 *
 * 两处取数都只调一次 `pluginCheckin(provider, false)`（**不传 account**）：
 * - 渠道页明细：`panel/channels-methods.ts` 的 `pluginCheckinStatusOf`
 * - 总览页签到卡：`panel/panel.ts` 的 `pluginCheckinRowOf`
 *
 * 不传 account ⇒ 宿主 `accountSnapshotOf(providerId, undefined)` 取凭据表的
 * **rows[0]** ⇒ 只反映第一个账号。动作侧（`pluginCheckinClaimAllOf`）2026-12-15
 * 已逐账号，概览侧没跟上 ⇒ 用户看着像「wb 不支持多账号签到」。
 *
 * ## 修法
 *
 * 两处共用 {@link aggregatePluginCheckinOf}（`panel/channels-methods.ts`）：
 * 逐账号调（**带 username**）、跳过停用死号、聚合出「已签 N / 共 M」。
 *
 * 纪律：零网络（`query` 是测试替身，`pluginCheckin` 调用全在内存里）。
 */
import { describe, expect, it, vi } from "vitest";

import { aggregatePluginCheckinOf, type CheckinInputAccount } from "./channels-methods.js";

/** 造一条签到输入账号（只有签到用得到的字段）。 */
function accOf(username: string, enabled = true): CheckinInputAccount {
  return {
    index: 0,
    username,
    token: `sk-${username}`,
    enabled,
    region: null,
    domain: null,
    uid: null,
    enterprise_id: null,
    extra: {},
  };
}

/** 插件 `auth.checkin` 的假结果。 */
type FakeResult = {
  ok: boolean;
  supported?: boolean;
  outcome?: string;
  credit?: number | null;
  streak?: number | null;
  message?: string | null;
  error?: string;
};

describe("aggregatePluginCheckinOf：逐账号签到聚合", () => {
  it("2 个账号都签 ⇒ 2/2，两号明细都在，各带积分", async () => {
    const query = vi.fn(async (_username: string): Promise<FakeResult> => ({
      ok: true,
      outcome: "claimed",
      credit: 400,
      streak: 3,
    }));
    const agg = await aggregatePluginCheckinOf([accOf("1118"), accOf("7565")], query);

    // ⚠️ 逐账号：钩子被调了**两次**，且都带 username —— 不传就是 rows[0]。
    expect(query).toHaveBeenCalledTimes(2);
    expect(query.mock.calls.map((c) => c[0])).toEqual(["1118", "7565"]);

    expect(agg.total).toBe(2);
    expect(agg.checkedIn).toBe(2);
    expect(agg.pending).toBe(0);
    expect(agg.accounts).toHaveLength(2);
    expect(agg.accounts.map((a) => a.username)).toEqual(["1118", "7565"]);
    expect(agg.accounts.every((a) => a.checked_in === true && a.credit === 400)).toBe(true);
    // 各号积分相同 ⇒ 前端可显示「400×2」。
    expect(agg.credits).toEqual([400, 400]);
  });

  it("1 个号失败 ⇒ 该号明细带 error，另一个仍「已签」，计 1/2", async () => {
    const query = async (username: string): Promise<FakeResult> =>
      username === "1118"
        ? { ok: true, outcome: "claimed", credit: 400 }
        : { ok: true, outcome: "failed", message: "上游 500" };
    const agg = await aggregatePluginCheckinOf([accOf("1118"), accOf("7565")], query);

    expect(agg.total).toBe(2);
    expect(agg.checkedIn).toBe(1);
    expect(agg.errors).toBe(1);
    const failed = agg.accounts.find((a) => a.username === "7565");
    expect(failed?.error).toBe("上游 500");
    // 另一个号不受影响（彼此独立，互不遮蔽）。
    expect(agg.accounts.find((a) => a.username === "1118")?.checked_in).toBe(true);
  });

  it("只有 1 个账号 ⇒ 1/1（不因「逐账号」变化而变小）", async () => {
    const agg = await aggregatePluginCheckinOf([accOf("solo")], async () => ({
      ok: true,
      outcome: "claimed",
      credit: 100,
    }));
    expect(agg.total).toBe(1);
    expect(agg.checkedIn).toBe(1);
    expect(agg.accounts).toHaveLength(1);
  });

  it("停用账号**跳过**：不进分母、不进明细、不算失败（2026-12-16 边界）", async () => {
    const query = vi.fn(async (_username: string): Promise<FakeResult> => ({
      ok: true,
      outcome: "claimed",
      credit: 400,
    }));
    // 两个号，其中 7565 已停用（死号）。
    const agg = await aggregatePluginCheckinOf(
      [accOf("1118"), accOf("7565", false)],
      query,
    );
    // ⚠️ 只查启用的那个 —— 死号查出来的失败不该算进「1/2 失败」。
    expect(query).toHaveBeenCalledTimes(1);
    expect(query).toHaveBeenCalledWith("1118");
    expect(agg.total).toBe(1);
    expect(agg.checkedIn).toBe(1);
    expect(agg.accounts.map((a) => a.username)).toEqual(["1118"]);
  });

  it("插件无 checkin 钩子（supported:false）⇒ unsupported:true（整行隐藏）", async () => {
    const agg = await aggregatePluginCheckinOf([accOf("u1")], async () => ({
      ok: true,
      supported: false,
    }));
    expect(agg.unsupported).toBe(true);
    // ⚠️ 不伪造「已签/未签」：明细为空、计数为 0。
    expect(agg.accounts).toHaveLength(0);
  });

  it("查询抛错 ⇒ 该号带 error，不影响其它号（整轮不 reject）", async () => {
    const query = async (username: string): Promise<FakeResult> => {
      if (username === "boom") throw new Error("宿主炸了");
      return { ok: true, outcome: "claimed", credit: 100 };
    };
    const agg = await aggregatePluginCheckinOf([accOf("boom"), accOf("ok")], query);
    expect(agg.total).toBe(2);
    expect(agg.accounts.find((a) => a.username === "boom")?.error).toContain("宿主炸了");
    expect(agg.checkedIn).toBe(1);
  });

  it("outcome 缺失（插件只给 message）⇒ checked_in 留 null，不猜", async () => {
    const agg = await aggregatePluginCheckinOf([accOf("u1")], async () => ({
      ok: true,
      message: "不知道",
    }));
    expect(agg.accounts[0]?.checked_in).toBeNull();
    // null 两边都不计（既不算已签也不算待签）。
    expect(agg.checkedIn).toBe(0);
    expect(agg.pending).toBe(0);
  });

  it("representative 取第一个**启用**账号的状态（老字段向后兼容）", async () => {
    // 第一个号停用 ⇒ 代表账号落到第二个号（与 pickRepresentativeAccount 同精神）。
    const agg = await aggregatePluginCheckinOf(
      [accOf("dead", false), accOf("live")],
      async () => ({ ok: true, outcome: "claimed", credit: 200, streak: 5 }),
    );
    expect(agg.representative?.checked_in).toBe(true);
    expect(agg.representative?.daily_credit).toBe(200);
    expect(agg.representative?.streak_days).toBe(5);
  });

  it("`done`（今日已完成/幂等重跑）也算已签", async () => {
    const agg = await aggregatePluginCheckinOf([accOf("u1")], async () => ({
      ok: true,
      outcome: "done",
      streak: 2,
    }));
    expect(agg.checkedIn).toBe(1);
    expect(agg.accounts[0]?.checked_in).toBe(true);
  });

  it("credit 为 0 记 null（「读不到」不是「今天发 0 分」）", async () => {
    const agg = await aggregatePluginCheckinOf([accOf("u1")], async () => ({
      ok: true,
      outcome: "claimed",
      credit: 0,
    }));
    expect(agg.accounts[0]?.credit).toBeNull();
    expect(agg.credits).toEqual([]);
  });

  it("0 个启用账号 ⇒ total 0、明细空（不崩、不编造）", async () => {
    const agg = await aggregatePluginCheckinOf([], async () => ({ ok: true, outcome: "claimed" }));
    expect(agg.total).toBe(0);
    expect(agg.checkedIn).toBe(0);
    expect(agg.accounts).toHaveLength(0);
    expect(agg.unsupported).toBe(false);
  });
});
