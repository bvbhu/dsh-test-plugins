/**
 * SenseNova 通用积分池口径测试(2026-11-08,2026-12-14 修主数字)。
 *
 * 锁住四件事:只挑非 dedicated 的池、主数字取 5h/周余量的**较小值**、
 * 重置时间跟主数字同一个窗口、「没数据(null)」和「明确为 0」不能混淆。
 */
import { describe, expect, it } from "vitest";

import { generalPoolOf, generalPoolSummary, pickBindingWindow } from "./sensenova-pool.js";

/** 官网 buhhuv 的通用池(数值取整后的形状)。 */
const GENERAL = {
  pool_type: "default",
  w5_remaining: 119839,
  w5_limit: 120000,
  w5_reset_at: 1794105900,
  w7_remaining: 914851,
  w7_limit: 1200000,
  w7_reset_at: 1794260700,
};

const DEDICATED = {
  pool_type: "dedicated",
  w5_remaining: 120000,
  w5_limit: 120000,
  w5_reset_at: 1794105900,
  w7_remaining: 1177923,
  w7_limit: 1200000,
  w7_reset_at: 1794260700,
};

describe("generalPoolOf", () => {
  it("专属池排在前面也只挑通用池", () => {
    expect(generalPoolOf([DEDICATED, GENERAL])).toBe(GENERAL);
  });

  it("只有专属池 → null(显示未采集,不拿专属池顶替)", () => {
    expect(generalPoolOf([DEDICATED])).toBeNull();
  });

  it("空 / undefined → null", () => {
    expect(generalPoolOf([])).toBeNull();
    expect(generalPoolOf(undefined)).toBeNull();
  });
});

describe("pickBindingWindow", () => {
  it("取较小值;相等取 w5;单侧有数用该侧;都无 → null", () => {
    expect(pickBindingWindow(108378, 134708)).toEqual({ window: "w5", remaining: 108378 });
    expect(pickBindingWindow(108378, 900)).toEqual({ window: "w7", remaining: 900 });
    expect(pickBindingWindow(5000, 5000)).toEqual({ window: "w5", remaining: 5000 });
    expect(pickBindingWindow(77, null)).toEqual({ window: "w5", remaining: 77 });
    expect(pickBindingWindow(null, 88)).toEqual({ window: "w7", remaining: 88 });
    expect(pickBindingWindow(null, null)).toEqual({ window: null, remaining: null });
  });
});

describe("generalPoolSummary", () => {
  it("5h 与周余量各归各,绝不相加", () => {
    const s = generalPoolSummary([DEDICATED, GENERAL]);
    expect(s).not.toBeNull();
    // 主数字 = min(5h, 周) = 119,839(此处 5h 更小)
    expect(s!.remaining).toBe(119839);
    expect(s!.weekRemaining).toBe(914851);
    expect(s!.limit).toBe(120000);
    expect(s!.weekLimit).toBe(1200000);
    // 挑中的是通用池,不是排在前面的专属池(专属池 5h 是 120,000)。
    expect(s!.remaining).not.toBe(DEDICATED.w5_remaining);
  });

  it("主数字取 5h 与周的较小值(2026-12-14 用户定案)", () => {
    // 实测形态:5h 还剩 108,378、周剩 134,708 → 两者接近,取 5h
    const weekBound = generalPoolSummary([
      { ...GENERAL, w5_remaining: 108378, w7_remaining: 134708 },
    ]);
    expect(weekBound!.remaining).toBe(108378);
    expect(weekBound!.bindingWindow).toBe("w5");

    // 周先见底 → 主数字与上限都切到周窗口
    const w7First = generalPoolSummary([
      { ...GENERAL, w5_remaining: 108378, w7_remaining: 900 },
    ]);
    expect(w7First!.remaining).toBe(900);
    expect(w7First!.bindingWindow).toBe("w7");
    expect(w7First!.limit).toBe(1200000);
  });

  it("只有一侧有数 → 用那一侧,不把另一侧当 0", () => {
    const onlyW5 = generalPoolSummary([{ ...GENERAL, w7_remaining: null }]);
    expect(onlyW5!.bindingWindow).toBe("w5");
    expect(onlyW5!.remaining).toBe(119839);

    const onlyW7 = generalPoolSummary([{ ...GENERAL, w5_remaining: null }]);
    expect(onlyW7!.bindingWindow).toBe("w7");
    expect(onlyW7!.remaining).toBe(914851);
  });

  it("重置时刻原样透传(epoch 秒,不做单位换算)", () => {
    const s = generalPoolSummary([GENERAL]);
    expect(s!.w5ResetAt).toBe(1794105900);
    expect(s!.w7ResetAt).toBe(1794260700);
  });

  it("周余量明确为 0 → 主数字 0(明确见底,不是「未知」)", () => {
    const s = generalPoolSummary([
      { ...GENERAL, w5_remaining: null, w7_remaining: 0 },
      DEDICATED,
    ]);
    expect(s!.remaining).toBe(0);
    expect(s!.bindingWindow).toBe("w7");
    expect(s!.weekRemaining).toBe(0);
  });

  it("NaN 之类脏值当没数据", () => {
    const s = generalPoolSummary([
      { ...GENERAL, w5_remaining: Number.NaN, w7_remaining: null },
    ]);
    expect(s!.remaining).toBeNull();
    expect(s!.bindingWindow).toBeNull();
  });
});
