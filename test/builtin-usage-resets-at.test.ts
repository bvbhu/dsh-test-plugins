/**
 * builtin 插件 usage 钩子的「到期时间」回归钉（2026-12-14 修，task-28）。
 *
 * 用户报：渠道页「额度:刷新不完整:6 个渠道没有全部读到到期数据 —— 0/11 个账号成功」。
 *
 * 根因链（每一环都被本文件钉住）：
 *   ① 插件 usage 钩子只回 `windows:[{name,used,amount,limit}]`，**不带 `resetsAt`**
 *      → ② `normalizeUsageWindows` 收不到重置点
 *      → ③ `quotaSnapshotOf` 算出的 `expires_at` 恒 null
 *      → ④ 面板 `runQuotaSegment` 把「到期时间」当必读项 → 该账号记 error、written 不增
 *      → ⑤ `syncAllQuota` 判 incomplete → 「0/11 个账号成功」
 *
 * 本文件钉住 ① 与 ③ 两端：**带 resetsAt 才拿得到 expires_at；不带就恒 null**。
 */
import { describe, expect, it } from "vitest";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import { quotaSnapshotOf } from "@as-one/core/src/plugin-protocol/channel-binding.js";

describe("builtin usage 钩子的 resetsAt（task-28 回归钉）", () => {
  it("resetsAtOf：probe 快照的 expires_at → resetsAt；缺失/非法 → undefined", () => {
    expect(resetsAtOf({ expires_at: 1_900_000_000 })).toBe(1_900_000_000);
    expect(resetsAtOf({ expires_at: null })).toBeUndefined();
    expect(resetsAtOf({})).toBeUndefined();
    // 0 是「没有到期信息」的哨兵值，不当成真实时刻。
    expect(resetsAtOf({ expires_at: 0 })).toBeUndefined();
    expect(resetsAtOf({ expires_at: Number.NaN })).toBeUndefined();
  });

  it("窗口带 resetsAt → 快照有 expires_at（带则可得）", () => {
    const snap = quotaSnapshotOf(
      [{ name: "额度", used: 10, amount: 90, limit: 100, resetsAt: 1_900_000_000 }],
      { credentialKey: "minimax/acct", fetchedAt: 1_800_000_000 },
    );
    expect(snap.expires_at).toBe(1_900_000_000);
  });

  it("窗口不带 resetsAt → 快照 expires_at 恒 null（这就是 0/11 的真因）", () => {
    const snap = quotaSnapshotOf(
      [{ name: "额度", used: 10, amount: 90, limit: 100 }],
      { credentialKey: "minimax/acct", fetchedAt: 1_800_000_000 },
    );
    // 钉住缺陷形态：面板「到期时间是必读项」判负 → 该账号记 error → written 不增。
    expect(snap.expires_at).toBeNull();
  });
});
