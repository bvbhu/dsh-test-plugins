/**
 * 请求日志滚动清理单测（用户 2026-12-25 定案：保留天数 + 总大小上限）。
 *
 * 覆盖：
 * 1. 按天边界：retentionDays=5 → 删 day < 今天-4（保留今天 + 前 4 天共 5 天）；
 * 2. 总量上限：先按天数删，再最旧优先删，直到 ≤ 上限；当天活动文件永不删；
 * 3. 非 requests-*.jsonl 文件（手动放置/别的日志）永不碰；
 * 4. 设置缺失/非法用默认值（5 天 / 16MB），越界夹取；
 * 5. 删除失败（目录读不到 / unlink 失败）不抛；
 * 6. writer.pruneRetention 先关句柄再删，删完当天文件仍可续写；
 * 7. 节流器：60s 内 check 只真扫一次，checkNow 强制。
 *
 * 全部走 mkdtempSync 临时目录，不碰真实 ~/.as-one/logs。
 */

import { mkdirSync, mkdtempSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  createRequestLogJanitor,
  parseMaxTotalMb,
  parseRetentionDays,
  planRequestLogPrune,
  pruneRequestLogs,
  retentionCutoffDay,
  retentionPolicyOf,
  type RequestLogFileEntry,
} from "./retention.js";
import { RequestLogWriter, dayKey } from "./writer.js";

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-reqlog-retention-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true });
});

/** 造一个 requests-YYYYMMDD.jsonl 文件（size 字节）。 */
function makeLog(day: string, size: number): string {
  const name = `requests-${day.replaceAll("-", "")}.jsonl`;
  writeFileSync(join(dir, name), "x".repeat(size));
  return name;
}

/** 造一个**不匹配**清理规则的文件（永不删）。 */
function makeOther(name: string, size = 10): string {
  writeFileSync(join(dir, name), "x".repeat(size));
  return name;
}

// ---------------------------------------------------------------------------
// 按天边界
// ---------------------------------------------------------------------------

describe("planRequestLogPrune：按天边界", () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0); // 2026-12-25 中午（本地时区无关，用 dayKey 推期望）
  const today = dayKey(now);

  it("retentionDays=5：删 day < 今天-4，保留今天 + 前 4 天共 5 个文件", () => {
    const days = [0, 1, 2, 3, 4, 5, 6, 10].map((k) => dayKey(now - k * 86_400_000));
    const entries: RequestLogFileEntry[] = days.map((day) => ({
      name: makeLog(day, 100),
      day,
      size: 100,
    }));
    const plan = planRequestLogPrune(entries, {
      cutoffDay: retentionCutoffDay(now, 5), // 2026-12-21
      todayDay: today,
      maxTotalBytes: Number.MAX_SAFE_INTEGER,
    });
    // 12-25 时保留 21/22/23/24/25 共 5 个；12-20（days[5]）及更早删。
    expect(retentionCutoffDay(now, 5)).toBe(dayKey(now - 4 * 86_400_000));
    expect(plan.deleted).toEqual([makeLog(days[7], 100), makeLog(days[6], 100), makeLog(days[5], 100)]);
    expect(plan.kept).toBe(5);
    expect(plan.totalBytes).toBe(500);
  });

  it("retentionDays=1：只保留当天", () => {
    const days = [0, 1, 2].map((k) => dayKey(now - k * 86_400_000));
    const entries: RequestLogFileEntry[] = days.map((day) => ({
      name: makeLog(day, 100),
      day,
      size: 100,
    }));
    const plan = planRequestLogPrune(entries, {
      cutoffDay: retentionCutoffDay(now, 1),
      todayDay: today,
      maxTotalBytes: Number.MAX_SAFE_INTEGER,
    });
    expect(retentionCutoffDay(now, 1)).toBe(today);
    expect(plan.deleted).toEqual([makeLog(days[2], 100), makeLog(days[1], 100)]);
    expect(plan.kept).toBe(1);
  });

  it("文件名 day 与目录内日期一致（用真实 pruneRequestLogs 验证落盘）", () => {
    const now2 = Date.now();
    for (const k of [0, 3, 4, 5, 30]) makeLog(dayKey(now2 - k * 86_400_000), 100);
    makeOther("manual-notes.txt", 999);
    makeOther("requests-2024011.jsonl", 999); // 7 位数字：不匹配
    makeOther("requests-20240101.txt", 999); // 扩展名不对
    const plan = pruneRequestLogs(dir, { retentionDays: 5, now: now2 });
    // 4 天前保留（今天 + 前 4 天 = 5 天）；5 天前与 30 天前删。
    expect(plan.deleted).toEqual([
      makeLog(dayKey(now2 - 30 * 86_400_000), 100),
      makeLog(dayKey(now2 - 5 * 86_400_000), 100),
    ]);
    expect(plan.kept).toBe(3);
    expect(statSync(join(dir, makeLog(dayKey(now2 - 4 * 86_400_000), 100))).size).toBe(100);
    // 非匹配文件原样保留
    expect(statSync(join(dir, "manual-notes.txt")).size).toBe(999);
    expect(statSync(join(dir, "requests-2024011.jsonl")).size).toBe(999);
    expect(statSync(join(dir, "requests-20240101.txt")).size).toBe(999);
  });
});

// ---------------------------------------------------------------------------
// 总量上限
// ---------------------------------------------------------------------------

describe("planRequestLogPrune：总量上限", () => {
  const now = Date.UTC(2026, 11, 25, 12, 0, 0);
  const today = dayKey(now);

  it("先按天数删，再最旧优先删到 ≤ 上限", () => {
    // 今天 100B + 前 3 天各 100B（都在保留窗内），总量 400B > 上限 250B
    const days = [0, 1, 2, 3].map((k) => dayKey(now - k * 86_400_000));
    const entries: RequestLogFileEntry[] = days.map((day) => ({
      name: makeLog(day, 100),
      day,
      size: 100,
    }));
    const plan = planRequestLogPrune(entries, {
      cutoffDay: retentionCutoffDay(now, 5),
      todayDay: today,
      maxTotalBytes: 250,
    });
    // 400 > 250：删 day-3 → 300 仍 > 250 → 再删 day-2 → 200 ≤ 250 停
    expect(plan.deleted).toEqual([makeLog(days[3], 100), makeLog(days[2], 100)]);
    expect(plan.totalBytes).toBe(200);
  });

  it("当天活动文件自己就超上限也不删", () => {
    const entries: RequestLogFileEntry[] = [
      { name: makeLog(today, 10_000), day: today, size: 10_000 },
    ];
    const plan = planRequestLogPrune(entries, {
      cutoffDay: retentionCutoffDay(now, 5),
      todayDay: today,
      maxTotalBytes: 100,
    });
    expect(plan.deleted).toEqual([]);
    expect(plan.kept).toBe(1);
    expect(plan.totalBytes).toBe(10_000);
  });

  it("只剩当天文件且仍超上限：停止删除（不再删任何东西）", () => {
    const entries: RequestLogFileEntry[] = [
      { name: makeLog(dayKey(now - 1 * 86_400_000), 50), day: dayKey(now - 1 * 86_400_000), size: 50 },
      { name: makeLog(today, 10_000), day: today, size: 10_000 },
    ];
    const plan = planRequestLogPrune(entries, {
      cutoffDay: retentionCutoffDay(now, 5),
      todayDay: today,
      maxTotalBytes: 100,
    });
    // day-1 被删（50+10000 > 100 → 删最旧非当天），随后只剩当天 → 停
    expect(plan.deleted).toEqual([makeLog(dayKey(now - 1 * 86_400_000), 50)]);
    expect(plan.totalBytes).toBe(10_000);
  });
});

// ---------------------------------------------------------------------------
// 解析与默认值
// ---------------------------------------------------------------------------

describe("解析：缺失/非法用默认值，越界夹取", () => {
  it("parseRetentionDays：缺失/非数字 → 5；越界夹到 [1, 365]", () => {
    expect(parseRetentionDays(undefined)).toBe(5);
    expect(parseRetentionDays(null)).toBe(5);
    expect(parseRetentionDays("")).toBe(5);
    expect(parseRetentionDays("abc")).toBe(5);
    expect(parseRetentionDays("0")).toBe(5);
    expect(parseRetentionDays("-3")).toBe(5);
    expect(parseRetentionDays("366")).toBe(365);
    expect(parseRetentionDays("400")).toBe(365);
    expect(parseRetentionDays("30")).toBe(30);
  });

  it("parseMaxTotalMb：缺失/非数字 → 16；越界夹到 [1, 4096]", () => {
    expect(parseMaxTotalMb(undefined)).toBe(16);
    expect(parseMaxTotalMb(null)).toBe(16);
    expect(parseMaxTotalMb("NaN")).toBe(16);
    expect(parseMaxTotalMb("0")).toBe(16);
    expect(parseMaxTotalMb("5000")).toBe(4096);
    expect(parseMaxTotalMb("2.5")).toBe(2.5);
  });

  it("retentionPolicyOf：键缺失 → 5 天 / 16MB（字节换算）", () => {
    const policy = retentionPolicyOf(() => null);
    expect(policy.retentionDays).toBe(5);
    expect(policy.maxTotalBytes).toBe(16 * 1024 * 1024);
  });

  it("retentionPolicyOf：库里有值就用库里的（运行时改设置无需重启）", () => {
    const store = new Map<string, string>([
      ["request_log.retention_days", "30"],
      ["request_log.max_total_mb", "100"],
    ]);
    const policy = retentionPolicyOf((key) => store.get(key) ?? null);
    expect(policy).toEqual({ retentionDays: 30, maxTotalBytes: 100 * 1024 * 1024 });
  });
});

// ---------------------------------------------------------------------------
// 失败不抛
// ---------------------------------------------------------------------------

describe("pruneRequestLogs：失败不抛", () => {
  it("目录不存在 → 空计划，不抛", () => {
    const plan = pruneRequestLogs(join(dir, "not-exists"), {});
    expect(plan).toEqual({ deleted: [], kept: 0, totalBytes: 0 });
  });

  it("unlink 失败（同名目录）也只告警不抛，计划仍含它", () => {
    mkdirSync(join(dir, "requests-20240101.jsonl"));
    const plan = pruneRequestLogs(dir, { retentionDays: 5, now: Date.UTC(2026, 0, 10) });
    expect(plan.deleted).toContain("requests-20240101.jsonl");
    expect(plan.kept).toBe(0);
  });
});

// ---------------------------------------------------------------------------
// writer 集成
// ---------------------------------------------------------------------------

describe("RequestLogWriter.pruneRetention", () => {
  it("先关句柄再删，删完当天文件仍可续写；非匹配文件不动；5 天前删、4 天前留", () => {
    const w = new RequestLogWriter(dir);
    const now = Date.now();
    const today = dayKey(now);
    w.write(today, [{ a: 1 }]); // 打开当天句柄
    makeLog(dayKey(now - 4 * 86_400_000), 100); // 4 天前：保留
    makeLog(dayKey(now - 5 * 86_400_000), 200); // 5 天前：到期
    makeOther("keepme.txt", 5);
    const plan = w.pruneRetention({ retentionDays: 5, now });
    expect(plan.deleted).toEqual([makeLog(dayKey(now - 5 * 86_400_000), 200)]);
    expect(statSync(join(dir, makeLog(dayKey(now - 4 * 86_400_000), 100))).size).toBe(100);
    // 当天句柄还在：续写不炸
    w.write(today, [{ b: 2 }]);
    expect(statSync(join(dir, `requests-${today.replaceAll("-", "")}.jsonl`)).size).toBeGreaterThan(0);
    expect(statSync(join(dir, "keepme.txt")).size).toBe(5);
    w.close();
  });

  it("总量上限裁剪同样生效（最旧优先）", () => {
    const now = Date.now();
    for (const k of [0, 1, 2]) makeLog(dayKey(now - k * 86_400_000), 100);
    const w = new RequestLogWriter(dir);
    const plan = w.pruneRetention({ retentionDays: 365, maxTotalBytes: 150, now });
    expect(plan.deleted).toEqual([
      makeLog(dayKey(now - 2 * 86_400_000), 100),
      makeLog(dayKey(now - 1 * 86_400_000), 100),
    ]);
    expect(plan.totalBytes).toBe(100);
    w.close();
  });
});

// ---------------------------------------------------------------------------
// 节流器
// ---------------------------------------------------------------------------

describe("createRequestLogJanitor：节流", () => {
  it("60s 内 check 只真扫一次；checkNow 强制", () => {
    const prune = vi.fn();
    let clock = 1_000;
    const janitor = createRequestLogJanitor(() => null, prune, { now: () => clock, minIntervalMs: 60_000 });
    janitor.check();
    janitor.check();
    expect(prune).toHaveBeenCalledTimes(1);
    janitor.checkNow();
    expect(prune).toHaveBeenCalledTimes(2);
    clock += 120_000;
    janitor.check();
    expect(prune).toHaveBeenCalledTimes(3);
  });

  it("每次真扫都现读设置（改设置无需重启）", () => {
    let days = "5";
    const prune = vi.fn((policy: { retentionDays: number }) => {
      expect(policy.retentionDays).toBe(Number(days));
    });
    const janitor = createRequestLogJanitor((key) => (key === "request_log.retention_days" ? days : null), prune);
    janitor.checkNow();
    days = "30";
    janitor.checkNow();
    expect(prune).toHaveBeenCalledTimes(2);
  });
});
