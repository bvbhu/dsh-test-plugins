/**
 * sensenova 渠道页「可用 + 该值对应重置时间」口径回归（用户 2026-12-14 定案）。
 *
 * 背景：截图 `.tmp-shot-2.png` 里每个账号行并排显示 5h/7d 两个数，用户看不出
 * 哪个对应哪个重置点。定案：只显示「5h/7d 中剩余较小值 + 该窗口自己的重置时刻」。
 */
import { describe, expect, it } from "vitest";
import { display_window_of } from "./sensenova-usage.js";

describe("display_window_of：5h/7d 取较小值 + 同源重置时刻", () => {
  it("5h 剩余较小 → 取 5h 的 reset_at（不是 7d 的）", () => {
    const w = display_window_of({
      w5: { remaining: 93_276, limit: 120_000, reset_at: 1_764_000_000 }, // 23:45 那档
      w7: { remaining: 107_983, limit: 200_000, reset_at: 1_764_900_000 }, // 12-15 那档
    });
    expect(w?.remaining).toBe(93_276);
    expect(w?.limit).toBe(120_000);
    expect(w?.reset_at).toBe(1_764_000_000);
  });

  it("7d 剩余较小 → 取 7d 的 reset_at 与 limit", () => {
    const w = display_window_of({
      w5: { remaining: 90_000, limit: 100_000, reset_at: 1_764_000_000 },
      w7: { remaining: 40_000, limit: 200_000, reset_at: 1_764_900_000 },
    });
    expect(w?.remaining).toBe(40_000);
    expect(w?.limit).toBe(200_000);
    expect(w?.reset_at).toBe(1_764_900_000);
  });

  it("只有一个窗口有数 → 用那一侧；两侧都未知 → null", () => {
    expect(display_window_of({ w5: null, w7: { remaining: 5, reset_at: 9 } })?.remaining).toBe(5);
    expect(display_window_of({ w5: { remaining: null, reset_at: null }, w7: null })).toEqual({
      remaining: null,
      reset_at: null,
    });
    expect(display_window_of(null)).toBeNull();
  });

  it("相等取 5h，口径不随字段顺序漂移", () => {
    const w = display_window_of({
      w5: { remaining: 100, limit: 500, reset_at: 111 },
      w7: { remaining: 100, limit: 900, reset_at: 222 },
    });
    expect(w?.reset_at).toBe(111);
    expect(w?.limit).toBe(500);
  });
});
