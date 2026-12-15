/**
 * SenseNova 限流恢复时刻的判据（2026-12-15 用户报「额度耗尽的信息有没有附带
 * 重置时间；没有就由连接器读」）。
 *
 * 背景：上游的 429 body **没有时间戳也没有 Retry-After**（实测原文只有
 * `{"error":{"message":"resource pool tpm exhausted","type":"quota_exceeded_error",
 * "code":"8"}}`）⇒ 恢复时刻只能从额度窗口的 `reset_at` 里拿。
 *
 * 判据（core/connectors/sensenova-usage.ts 的 rate_limit_reset_at）：
 * - 5h 窗口见底 ⇒ 给 5h 的 reset_at；
 * - 7d 窗口见底 ⇒ 给 7d 的 reset_at；
 * - 两侧都见底 ⇒ 给**较晚**的（2026-12-16 用户改主意：两个窗口都见底要等
 *   两个都回满，给较早的那个会在另一个仍见底时醒来继续白撞）；
 * - 都没见底 ⇒ 给 expires_at（被选中窗口的，最近一次窗口刷新）；
 * - 给不出 ⇒ null（**绝不编**）。
 */
import { describe, expect, it } from "vitest";
import { rate_limit_reset_at } from "./sensenova-usage.js";

const NOW = 1_800_000_000;

describe("rate_limit_reset_at：限流 ⇒ 恢复时刻（绝对 epoch 秒）", () => {
  it("5h 窗口见底 ⇒ 给 5h 的 reset_at（不是 expires_at）", () => {
    const at = rate_limit_reset_at(
      {
        // 5h 见底、周还有余 ⇒ 恢复取决于 5h 窗口重置。
        w5_remaining: 0,
        w7_remaining: 500_000,
        w5_reset_at: NOW + 600,
        w7_reset_at: NOW + 86_400,
        // expires_at 是「被选中窗口」的（此处选中 5h，因为 0 < 500000）——
        // 两者恰好相同时看不出差别，所以下面那条用例用**不同**的值来区分。
        expires_at: NOW + 600,
      },
      NOW,
    );
    expect(at).toBe(NOW + 600);
  });

  it("5h 见底但 expires_at 指向别的窗口 ⇒ 仍给 5h 的 reset_at（按耗尽窗口判定）", () => {
    // ⚠️ 这一条是「为什么不无脑用 expires_at」的核心：
    // expires_at 是「被选中窗口」的 reset_at，而「被选中」是按**剩余较小**算的
    // —— 剩余较小 ≠ 已耗尽。限流时该看的是**真的见底的那个窗口**。
    const at = rate_limit_reset_at(
      {
        w5_remaining: 0,        // 5h 见底 ⇒ 5h 重置才恢复
        w7_remaining: 1_000,    // 周还剩一点（比 5h 的 0 大? 不，0 更小）
        w5_reset_at: NOW + 300,
        w7_reset_at: NOW + 86_400,
        expires_at: NOW + 86_400, // 假设 expires_at 落在 7d 上
      },
      NOW,
    );
    expect(at).toBe(NOW + 300);
  });

  it("7d 窗口见底（5h 还有余）⇒ 给 7d 的 reset_at", () => {
    const at = rate_limit_reset_at(
      {
        w5_remaining: 30_000,
        w7_remaining: 0,
        w5_reset_at: NOW + 600,
        w7_reset_at: NOW + 3_600,
        expires_at: NOW + 600,
      },
      NOW,
    );
    expect(at).toBe(NOW + 3_600);
  });

  it("两侧都见底 ⇒ 给较晚的那个（两个都回满才算真恢复，2026-12-16 定案）", () => {
    const at = rate_limit_reset_at(
      {
        w5_remaining: 0,
        w7_remaining: 0,
        w5_reset_at: NOW + 600,
        w7_reset_at: NOW + 3_600,
        expires_at: NOW + 600,
      },
      NOW,
    );
    // 取较晚的 3600（不是较早的 600）—— 只等 5h 窗口回满时 7d 仍见底，会继续撞。
    expect(at).toBe(NOW + 3_600);
  });

  it("都没见底（限流但额度还够，如 TPM/RPM 限流）⇒ 给 expires_at", () => {
    const at = rate_limit_reset_at(
      {
        w5_remaining: 30_000,
        w7_remaining: 500_000,
        w5_reset_at: NOW + 600,
        w7_reset_at: NOW + 86_400,
        expires_at: NOW + 600,
      },
      NOW,
    );
    expect(at).toBe(NOW + 600);
  });

  it("remaining 未知（null）**不当已耗尽** ⇒ 回落 expires_at，不瞎挑窗口", () => {
    const at = rate_limit_reset_at(
      {
        w5_remaining: null,
        w7_remaining: null,
        w5_reset_at: NOW + 600,
        w7_reset_at: NOW + 86_400,
        expires_at: NOW + 600,
      },
      NOW,
    );
    expect(at).toBe(NOW + 600);
  });

  it("给不出 ⇒ null（绝不给一个编的时刻）", () => {
    expect(rate_limit_reset_at(null, NOW)).toBeNull();
    expect(rate_limit_reset_at({}, NOW)).toBeNull();
    expect(rate_limit_reset_at({ w5_remaining: 0, w5_reset_at: null }, NOW)).toBeNull();
  });

  it("时刻已在过去 ⇒ null（过期时刻没有意义，让网关按自己的冷却算）", () => {
    const at = rate_limit_reset_at(
      { w5_remaining: 0, w5_reset_at: NOW - 10, expires_at: NOW - 10 },
      NOW,
    );
    expect(at).toBeNull();
  });

  it("返回值是绝对时刻（epoch 秒），不是时长", () => {
    // 防止有人把「差值」当返回值 —— 网关要的是「冷到几点」。
    const at = rate_limit_reset_at({ w5_remaining: 0, w5_reset_at: NOW + 600 }, NOW);
    expect(at).toBeGreaterThan(NOW);
    expect(at).not.toBe(600);
  });
});
