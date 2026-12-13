/**
 * 每日额度账本（`daily-quota.ts`）回归。
 *
 * 用户 2026-12-12 定案：「mrouter 每日 deepseek-v4-1-flash 免费调用，**北京时间零点刷新**」，
 * 并要求「部分情况**直接冷却到第二天刷新**」。这份测试钉住三件事：
 *
 * 1. 日界是**北京时间**，不是 UTC（用 UTC 会错 8 小时）；
 * 2. 额度用完 → `blockedUntil` 给**下一个北京零点**，不是「等几分钟」；
 * 3. 跨天自动归零，且**只记成功发出的调用**（记录由调用方负责，这里只测账本）。
 */
import { describe, expect, it, beforeEach } from "vitest";

import {
  BEIJING_OFFSET_S,
  DAY_S,
  DailyQuotaLedger,
  FORTYTWO_V41_FLASH_FREE,
  beijingDayKey,
  nextBeijingMidnight,
} from "@as-one/core/src/scheduler/daily-quota.js";

/** 2026-12-12 09:30 北京时间 = 2026-12-12T01:30Z。 */
const AT_0930_BJ = Date.UTC(2026, 11, 12, 1, 30) / 1000;
/** 2026-12-12 23:59:59 北京时间。 */
const AT_JUST_BEFORE_MIDNIGHT_BJ = Date.UTC(2026, 11, 12, 15, 59, 59) / 1000;
/** 2026-12-13 00:00:00 北京时间。 */
const AT_MIDNIGHT_BJ = Date.UTC(2026, 11, 12, 16, 0, 0) / 1000;

describe("北京时间日界", () => {
  it("beijingDayKey 用 UTC+8，不是 UTC", () => {
    // UTC 还是 12-12，北京也还是 12-12
    expect(beijingDayKey(AT_0930_BJ)).toBe("2026-12-12");
    // UTC 12-12 20:00 = 北京 12-13 04:00 → 日界必须已经翻页
    const utcEvening = Date.UTC(2026, 11, 12, 20, 0) / 1000;
    expect(beijingDayKey(utcEvening)).toBe("2026-12-13");
    // 而按 UTC 算仍会是 12-12 —— 这条断言就是「用错时区」的探针
    expect(new Date(utcEvening * 1000).toISOString().slice(0, 10)).toBe("2026-12-12");
  });

  it("nextBeijingMidnight 永远是下一个北京零点", () => {
    expect(nextBeijingMidnight(AT_0930_BJ)).toBe(AT_MIDNIGHT_BJ);
    expect(nextBeijingMidnight(AT_JUST_BEFORE_MIDNIGHT_BJ)).toBe(AT_MIDNIGHT_BJ);
    // 正好站在零点上 → 给**明天**零点（今天的额度此刻已刷新过）
    expect(nextBeijingMidnight(AT_MIDNIGHT_BJ)).toBe(AT_MIDNIGHT_BJ + DAY_S);
  });

  it("偏移常量自洽", () => {
    expect(BEIJING_OFFSET_S).toBe(8 * 3600);
    expect(DAY_S).toBe(86400);
  });
});

describe("DailyQuotaLedger", () => {
  let ledger: DailyQuotaLedger;

  beforeEach(() => {
    ledger = new DailyQuotaLedger();
  });

  it("未达上限 → 不阻塞", () => {
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 2 })).toBeNull();
  });

  it("达到上限 → 阻塞到**下一个北京零点**（不是等几分钟）", () => {
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    const until = ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 2 });
    expect(until).toBe(AT_MIDNIGHT_BJ);
    // 距下次可用正好是「到今天结束」的剩余秒数
    expect((until ?? 0) - AT_0930_BJ).toBe(AT_MIDNIGHT_BJ - AT_0930_BJ);
  });

  it("跨天自动归零（次日零点后立刻可用）", () => {
    for (let i = 0; i < 5; i += 1) ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 5 })).not.toBeNull();
    // 到零点这一刻：已用按新的一天算 = 0
    expect(ledger.used("mrouter", "deepseek-v4-1-flash", AT_MIDNIGHT_BJ)).toBe(0);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_MIDNIGHT_BJ, { daily: 5 })).toBeNull();
  });

  it("不限额（缺省/0/负数）→ 永不阻塞", () => {
    for (let i = 0; i < 100; i += 1) ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, undefined)).toBeNull();
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 0 })).toBeNull();
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: -1 })).toBeNull();
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: Number.NaN })).toBeNull();
  });

  it("按 (provider, model) 分账，互不干扰", () => {
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 2 })).not.toBeNull();
    // 同 provider 另一个模型不受影响
    expect(ledger.blockedUntil("mrouter", "other-model", AT_0930_BJ, { daily: 2 })).toBeNull();
    // 别家同模型名也不受影响
    expect(ledger.blockedUntil("fortytwo", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 2 })).toBeNull();
  });

  it("offsetS 可换时区：fortytwo 若证实是 UTC 日界，填 0 即生效", () => {
    // UTC 日界下，UTC 20:00 仍未跨天
    const utcEvening = Date.UTC(2026, 11, 12, 20, 0) / 1000;
    for (let i = 0; i < 3; i += 1) ledger.record("fortytwo", "m", utcEvening, 0);
    expect(ledger.used("fortytwo", "m", utcEvening, 0)).toBe(3);
    // 北京时间下同一天也已跨天（北京 12-13 04:00）
    expect(ledger.used("fortytwo", "m", utcEvening, BEIJING_OFFSET_S)).toBe(0);
  });

  /**
   * fortytwo 实测额度表（2026-12-13 用户截图 + 「就按 utc 算（页面的时间都是 utc）」）。
   *
   * 这些断言锁三件事：
   * ① 六个数字别被后人「顺手改好看」（上游改额度时这里会红，是想要的信号）；
   * ② `offsetS` 必须是 **0（UTC）**，不能误用 mrouter 的北京时区缺省；
   * ③ provider/model 字串必须与 `logical_model.members` 里的写法逐字一致 ——
   *    账本按 (provider, model) 建键，写错一个字符就等于另开一本空账。
   */
  it("FORTYTWO_V41_FLASH_FREE：实测额度表 + UTC 日界", () => {
    expect(FORTYTWO_V41_FLASH_FREE.provider).toBe("fortytwo");
    expect(FORTYTWO_V41_FLASH_FREE.model).toBe("deepseek/deepseek-v4.1-flash-1017:free");
    // 限流三档（不进每日账本，走 backoff）
    expect(FORTYTWO_V41_FLASH_FREE.rpm).toBe(10);
    expect(FORTYTWO_V41_FLASH_FREE.rph).toBe(250);
    expect(FORTYTWO_V41_FLASH_FREE.inputTokensPerHour).toBe(500_000);
    expect(FORTYTWO_V41_FLASH_FREE.outputTokensPerHour).toBe(100_000);
    // 额度两档
    expect(FORTYTWO_V41_FLASH_FREE.inputTokensPerDay).toBe(3_000_000);
    expect(FORTYTWO_V41_FLASH_FREE.outputTokensPerDay).toBe(1_000_000);
    // 日界：UTC（不是北京时间）
    expect(FORTYTWO_V41_FLASH_FREE.offsetS).toBe(0);
    expect(FORTYTWO_V41_FLASH_FREE.offsetS).not.toBe(BEIJING_OFFSET_S);
  });

  it("fortytwo 用常量里的 offsetS 记账：UTC 20:00 当天计数，北京已翻页", () => {
    const { provider, model, offsetS } = FORTYTWO_V41_FLASH_FREE;
    const utcEvening = Date.UTC(2026, 11, 12, 20, 0) / 1000;
    ledger.record(provider, model, utcEvening, offsetS);
    ledger.record(provider, model, utcEvening, offsetS);
    // 同一 UTC 天内累加
    expect(ledger.used(provider, model, utcEvening, offsetS)).toBe(2);
    // 换成北京时区读 → 已是新的一天（这是「日界取错」的探针）
    expect(ledger.used(provider, model, utcEvening, BEIJING_OFFSET_S)).toBe(0);
  });

  it("seed 可按当天已用量播种（进程重启后不白丢计数）", () => {
    ledger.seed("mrouter", "deepseek-v4-1-flash", 498, AT_0930_BJ);
    expect(ledger.used("mrouter", "deepseek-v4-1-flash", AT_0930_BJ)).toBe(498);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 500 })).toBeNull();
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    ledger.record("mrouter", "deepseek-v4-1-flash", AT_0930_BJ);
    expect(ledger.blockedUntil("mrouter", "deepseek-v4-1-flash", AT_0930_BJ, { daily: 500 })).toBe(AT_MIDNIGHT_BJ);
  });

  it("seed 传非正数视为无数据，不建条目", () => {
    ledger.seed("mrouter", "m", 0, AT_0930_BJ);
    expect(ledger.used("mrouter", "m", AT_0930_BJ)).toBe(0);
  });
});
