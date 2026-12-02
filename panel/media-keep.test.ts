import { describe, expect, it } from "vitest";

import { sanitizeBoundedInt } from "./constants.js";

// 图片留存校验（用户 2026-12-02 定案）：bot.media.keep.count 0–100000、
// bot.media.keep.days 0–3650，0 表示该维度不限；非法/越界回落默认值，不抛错。
describe("sanitizeBoundedInt（图片留存有界整数）", () => {
  it("合法整数原样返回，含 0（0 = 不限）", () => {
    expect(sanitizeBoundedInt("200", "200", 0, 100000)).toBe("200");
    expect(sanitizeBoundedInt("0", "0", 0, 3650)).toBe("0");
    expect(sanitizeBoundedInt("30", "0", 0, 3650)).toBe("30");
    expect(sanitizeBoundedInt("100000", "200", 0, 100000)).toBe("100000");
    expect(sanitizeBoundedInt("3650", "0", 0, 3650)).toBe("3650");
  });

  it("count 越界回落默认", () => {
    expect(sanitizeBoundedInt("-1", "200", 0, 100000)).toBe("200");
    expect(sanitizeBoundedInt("100001", "200", 0, 100000)).toBe("200");
  });

  it("days 越界回落默认", () => {
    expect(sanitizeBoundedInt("3651", "0", 0, 3650)).toBe("0");
    expect(sanitizeBoundedInt("99999", "0", 0, 3650)).toBe("0");
  });

  it("空 / 非数字 / 非整数回落默认", () => {
    expect(sanitizeBoundedInt("", "200", 0, 100000)).toBe("200");
    expect(sanitizeBoundedInt("abc", "200", 0, 100000)).toBe("200");
    expect(sanitizeBoundedInt("1.5", "0", 0, 3650)).toBe("0");
    expect(sanitizeBoundedInt("12px", "0", 0, 3650)).toBe("0");
    expect(sanitizeBoundedInt("Infinity", "0", 0, 3650)).toBe("0");
  });

  it("首尾空白容忍", () => {
    expect(sanitizeBoundedInt(" 12 ", "0", 0, 3650)).toBe("12");
  });
});
