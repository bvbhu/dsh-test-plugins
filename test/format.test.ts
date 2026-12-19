import { describe, expect, it } from "vitest";
import { fmtBytes } from "../panel-ui/format.js";
import { uptimeFromSnapshot } from "../panel-ui/pages/OverviewPage.js";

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

// 运行时长每秒推进的基线计算:重查询仍 5s,显示用本地秒表填补空档。
describe("uptimeFromSnapshot", () => {
  it("快照后本地流逝的时间叠加到 uptime_s", () => {
    expect(uptimeFromSnapshot(120, 0)).toBe(120);
    expect(uptimeFromSnapshot(120, 1000)).toBe(121);
    expect(uptimeFromSnapshot(120, 2500)).toBe(122.5);
    expect(uptimeFromSnapshot(59.4, 900)).toBeCloseTo(60.3);
  });

  it("新快照作为新基线,不累积上一轮已叠加的秒数", () => {
    const shown = uptimeFromSnapshot(120, 4000);
    expect(shown).toBe(124);
    expect(uptimeFromSnapshot(125, 0)).toBe(125);
  });

  it("负向时钟跳变与非法 elapsed 不会倒退", () => {
    expect(uptimeFromSnapshot(120, -5000)).toBe(120);
    expect(uptimeFromSnapshot(120, Number.NaN)).toBe(120);
  });

  it("空值或非有限快照原样返回,交给 fmtDuration 显示占位符", () => {
    expect(uptimeFromSnapshot(null, 1000)).toBeNull();
    expect(uptimeFromSnapshot(undefined, 1000)).toBeUndefined();
    expect(Number.isNaN(uptimeFromSnapshot(Number.NaN, 1000))).toBe(true);
  });
});
