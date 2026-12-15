/**
 * 冷却目标三形态单测(任务卡 docs/cooldown-persistence-task.md §五)。
 *
 * 时间锚点全部用 `Date.UTC(...)` 现算,不硬编码裸数字 —— 时区换算错一次
 * 就全盘皆错,锚点必须一眼能对回公历时刻(北京 = UTC+8:UTC 0 点 = 北京 8 点;
 * 北京 0 点 = UTC 前一天 16:00,别搞反)。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { nextBeijingMidnight } from "./daily-quota.js";
import {
  DEFAULT_LONG_DAY_BOUNDARY,
  cooldownTargetOf,
  nextBeijingMidnightViaTarget,
  parseCooldownOverride,
} from "./cooldown-target.js";

afterEach(() => {
  vi.restoreAllMocks();
});

/** 收集 warn(坏值必须「丢弃 + warn 不抛」,不是静默吞)。 */
function parseWithWarns(raw: unknown): { value: ReturnType<typeof parseCooldownOverride>; warns: string[] } {
  const spy = vi.spyOn(console, "warn").mockImplementation(() => {});
  const value = parseCooldownOverride(raw);
  const warns = spy.mock.calls.map((args) => String(args[0]));
  spy.mockRestore();
  return { value, warns };
}

describe("parseCooldownOverride:三种形态", () => {
  it("数字(正数)→ 固定时长(分钟);旧值兼容,不 warn", () => {
    const ok = parseWithWarns(15);
    expect(ok.value).toBe(15);
    expect(ok.warns).toHaveLength(0);
    expect(parseCooldownOverride(1)).toBe(1);
    expect(parseCooldownOverride(600)).toBe(600);
  });

  it('"HH:MM" → 北京时间点(裸写零前缀 = 用户最常用的形态)', () => {
    expect(parseCooldownOverride("08:00")).toEqual({ tz: "beijing", at: "08:00" });
    expect(parseCooldownOverride("00:00")).toEqual({ tz: "beijing", at: "00:00" });
    // 单位数小时归一成两位。
    expect(parseCooldownOverride("8:05")).toEqual({ tz: "beijing", at: "08:05" });
    // 显式前缀与裸写等价。
    expect(parseCooldownOverride("beijing 09:30")).toEqual({ tz: "beijing", at: "09:30" });
  });

  it('"utc HH:MM" → UTC 时间点(前缀不区分大小写)', () => {
    expect(parseCooldownOverride("utc 05:30")).toEqual({ tz: "utc", at: "05:30" });
    expect(parseCooldownOverride("UTC 00:00")).toEqual({ tz: "utc", at: "00:00" });
  });

  it("坏值 → null + warn,不抛(0/负分钟/非法时刻/坏时区/其它类型)", () => {
    for (const bad of [
      0,
      -5,
      Number.NaN,
      Number.POSITIVE_INFINITY,
      "25:00",
      "12:60",
      "8/00",
      "abc",
      "utc",
      "utc 25:00",
      "utc 12:60",
      "  ",
      null,
      undefined,
      true,
      {},
      [],
      { tz: "beijing", at: "08:00" }, // 只认 JSON 里的字符串写法,不收已解析对象
    ]) {
      const { value, warns } = parseWithWarns(bad);
      expect(value, JSON.stringify(bad)).toBeNull();
      expect(warns, JSON.stringify(bad)).toHaveLength(1);
    }
  });
});

describe("cooldownTargetOf:固定时长", () => {
  it("分钟 → now + 分钟×60", () => {
    const now = 1_700_000_000;
    expect(cooldownTargetOf(15, now)).toBe(now + 900);
    expect(cooldownTargetOf(1, now)).toBe(now + 60);
  });
});

describe("cooldownTargetOf:时间点(「下一个」该时刻)", () => {
  // 2026-12-15T10:40:00Z —— 任务卡 §一 的实测锚点(北京 18:40)。
  const NOW = Date.UTC(2026, 11, 15, 10, 40, 0) / 1000;

  it('北京 "00:00" → 下一个北京零点,与 nextBeijingMidnight 逐点一致', () => {
    // 等价性跨多个时刻验证(含正好站在零点上):既有口径是单一真源。
    for (const t of [
      NOW,
      Date.UTC(2026, 11, 15, 16, 0, 0) / 1000, // 北京零点整 → 次日
      Date.UTC(2026, 11, 15, 15, 59, 59) / 1000, // 北京 23:59:59 → 一秒后
      Date.UTC(2026, 11, 15, 0, 0, 0) / 1000, // 北京 08:00
      0, // epoch 起点(北京 08:00)
    ]) {
      expect(cooldownTargetOf({ tz: "beijing", at: "00:00" }, t)).toBe(nextBeijingMidnight(t));
    }
    // 实测锚点:2026-12-15T10:40Z → 北京 12-16 00:00 = 12-15T16:00Z。
    expect(cooldownTargetOf({ tz: "beijing", at: "00:00" }, NOW)).toBe(
      Date.UTC(2026, 11, 15, 16, 0, 0) / 1000,
    );
  });

  it('nextBeijingMidnightViaTarget 与 DEFAULT_LONG_DAY_BOUNDARY 直通', () => {
    expect(DEFAULT_LONG_DAY_BOUNDARY).toEqual({ tz: "beijing", at: "00:00" });
    for (const t of [NOW, 0, 1_800_000_000]) {
      expect(nextBeijingMidnightViaTarget(t)).toBe(nextBeijingMidnight(t));
    }
  });

  it('北京 "08:00":今天已过 → 明天;正好站在点上 → 次日', () => {
    // NOW = 北京 18:40,今天的 08:00 已过 → 明天北京 08:00 = UTC 00:00。
    expect(cooldownTargetOf({ tz: "beijing", at: "08:00" }, NOW)).toBe(
      Date.UTC(2026, 11, 16, 0, 0, 0) / 1000,
    );
    // 北京 09:00 还没到(NOW=北京 18:40?不 —— 09:00 已过)取 20:00(未过):
    expect(cooldownTargetOf({ tz: "beijing", at: "20:00" }, NOW)).toBe(
      Date.UTC(2026, 11, 15, 12, 0, 0) / 1000, // 今天北京 20:00 = UTC 12:00
    );
    // 正好站在点上:UTC 00:00 = 北京 08:00 整 → 次日北京 08:00(额度刚刷新过)。
    const onPoint = Date.UTC(2026, 11, 15, 0, 0, 0) / 1000;
    expect(cooldownTargetOf({ tz: "beijing", at: "08:00" }, onPoint)).toBe(
      Date.UTC(2026, 11, 16, 0, 0, 0) / 1000,
    );
  });

  it('UTC "00:00" / "05:30":北京 = UTC+8(UTC 0 点 = 北京 8 点,不是 18 点)', () => {
    // NOW = 10:40Z → 下一个 UTC 0 点 = 次日 0 点。
    expect(cooldownTargetOf({ tz: "utc", at: "00:00" }, NOW)).toBe(
      Date.UTC(2026, 11, 16, 0, 0, 0) / 1000,
    );
    // UTC 05:30:今天 03:00Z 未过 → 今天 05:30;06:00Z 已过 → 明天。
    const before = Date.UTC(2026, 11, 15, 3, 0, 0) / 1000;
    expect(cooldownTargetOf({ tz: "utc", at: "05:30" }, before)).toBe(
      Date.UTC(2026, 11, 15, 5, 30, 0) / 1000,
    );
    const after = Date.UTC(2026, 11, 15, 6, 0, 0) / 1000;
    expect(cooldownTargetOf({ tz: "utc", at: "05:30" }, after)).toBe(
      Date.UTC(2026, 11, 16, 5, 30, 0) / 1000,
    );
    // 正好站在 UTC 05:30 上 → 次日。
    const onPoint = Date.UTC(2026, 11, 15, 5, 30, 0) / 1000;
    expect(cooldownTargetOf({ tz: "utc", at: "05:30" }, onPoint)).toBe(
      Date.UTC(2026, 11, 16, 5, 30, 0) / 1000,
    );
  });

  it("非整点分钟:精确到分、epoch 为整数(纯整数运算,无浮点尾巴)", () => {
    // NOW = 北京 18:40:00。
    // 今天 23:59(北京)未过 → UTC 15:59。
    expect(cooldownTargetOf({ tz: "beijing", at: "23:59" }, NOW)).toBe(
      Date.UTC(2026, 11, 15, 15, 59, 0) / 1000,
    );
    // 今天 00:01(北京)已过 → 明天 00:01 = UTC 16:01。
    expect(cooldownTargetOf({ tz: "beijing", at: "00:01" }, NOW)).toBe(
      Date.UTC(2026, 11, 15, 16, 1, 0) / 1000,
    );
    // 今天 19:00(北京)未过 → UTC 11:00。
    expect(cooldownTargetOf({ tz: "beijing", at: "19:00" }, NOW)).toBe(
      Date.UTC(2026, 11, 15, 11, 0, 0) / 1000,
    );
  });
});
