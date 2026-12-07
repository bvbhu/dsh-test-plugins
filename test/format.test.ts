import { describe, expect, it } from "vitest";
import { fmtBytes } from "../panel-ui/format.js";

// 用户 2026-12-07 定案：请求日志的文件大小与 Bot 文件库统一走同一套字节格式，
// 不再让 UI 直接摆裸「N 字节」，也不再留 BotBindingTools 本地只到 MB 的旧口径。
//
// 为什么放在 test/ 而不是 panel-ui/ 旁边：`scripts/check-repo-hygiene.mjs` 的 TEST_ROOTS
// 只允许 src/ core/ panel/ test/ 四个根，panel-ui/ 不在其中（面板渲染层的测试按
// 「跨模块装配放 test/」的既有口径统一收在这里）。
describe("fmtBytes", () => {
  it("B / KB / MB / GB 边界按 1024 进制换算", () => {
    expect(fmtBytes(0)).toBe("0 B");
    expect(fmtBytes(1023)).toBe("1023 B");
    expect(fmtBytes(1024)).toBe("1 KB");
    expect(fmtBytes(1536)).toBe("1.5 KB");
    expect(fmtBytes(1048576)).toBe("1 MB");
    expect(fmtBytes(1073741824)).toBe("1 GB");
    expect(fmtBytes(926932579)).toBe("884 MB");
  });

  it("小数只保留 1 位，整数不带 .0", () => {
    expect(fmtBytes(1024 * 1.25)).toBe("1.3 KB");
    expect(fmtBytes(1024 * 1024 * 2)).toBe("2 MB");
  });

  it("null / undefined / NaN / 负数一律显示占位符", () => {
    expect(fmtBytes(null)).toBe("—");
    expect(fmtBytes(undefined)).toBe("—");
    expect(fmtBytes(Number.NaN)).toBe("—");
    expect(fmtBytes(-1)).toBe("—");
  });

  it("超出 GB 时继续进 TB", () => {
    expect(fmtBytes(1024 ** 4)).toBe("1 TB");
  });
});
