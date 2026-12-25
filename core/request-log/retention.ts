/**
 * 请求日志滚动清理 —— 保留天数 + 总大小上限（用户 2026-12-25 定案）。
 *
 * 纯逻辑 + node:fs：不 import 宿主、不 import writer（避免与 writer 循环依赖），
 * 只依赖 node 内建与本目录的 `dayKey`。writer.ts 反过来 import 本模块的
 * `planRequestLogPrune` / `pruneRequestLogs`（单向依赖）。
 *
 * 语义（任务卡 §A）：
 * - 只处理 `/^requests-\d{8}\.jsonl$/` 的文件；其它文件（手动放置的说明、别的日志）
 *   **永不删**。
 * - 按天保留 `retentionDays` 天：`day < cutoffDay` 删，
 *   `cutoffDay = 本地日期(now) - (retentionDays - 1)`（共用 helper `retentionCutoffDay`）。
 *   即保留「今天 + 前 retentionDays-1 天」共 retentionDays 天
 *   （retentionDays=5 → 今天 + 前 4 天 = 5 个文件；例：12-25 时保留 21/22/23/24/25，12-20 删）。
 * - 总量上限：先按天数删，再按文件最旧优先删历史文件，直到总量 ≤ 上限；
 *   **当天活动文件不删**（哪怕它自己就超上限）。
 * - 不在内存里读整个文件：只 `statSync` 取 size。
 */

import { readdirSync, statSync, unlinkSync } from "node:fs";
import { join } from "node:path";
import { dayKey, LOG_FILE_RE } from "./writer.js";

/** 缺省保留天数（用户 2026-12-25 定案：5 天）。 */
export const DEFAULT_RETENTION_DAYS = 5;

/** 缺省总大小上限 MB（用户 2026-12-25 定案：16 MB）。 */
export const DEFAULT_MAX_TOTAL_MB = 16;

/** 保留天数上限（面板 min/max 与本模块夹取同值）。 */
export const MAX_RETENTION_DAYS = 365;

/** 总大小上限 MB 上限（面板 min/max 与本模块夹取同值）。 */
export const MAX_TOTAL_MB_LIMIT = 4096;

/** `YYYYMMDD` → `YYYY-MM-DD`（与 writer 的 dayKey 输出同格式）。 */
function dayOfName(name: string): string | null {
  const m = LOG_FILE_RE.exec(name);
  if (!m) return null;
  const digits = m[1];
  return `${digits.slice(0, 4)}-${digits.slice(4, 6)}-${digits.slice(6, 8)}`;
}

/** 解析保留天数：缺失/非法/非正整数 → 默认 5；>365 夹到 365。 */
export function parseRetentionDays(raw: unknown): number {
  // Number(null) === 0、Number("") === 0 —— 若直接 Number 会把「缺失」夹成 1，
  // 必须先拦掉 null/undefined/空串，否则默认 5 天失效。
  if (raw === undefined || raw === null) return DEFAULT_RETENTION_DAYS;
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (text === "" || typeof text === "boolean") return DEFAULT_RETENTION_DAYS;
  const n = Number(text);
  if (!Number.isFinite(n) || !Number.isInteger(n) || n < 1) return DEFAULT_RETENTION_DAYS;
  return Math.min(n, MAX_RETENTION_DAYS);
}

/** 解析总大小上限 MB：缺失/非法/非正数 → 默认 16；>4096 夹到 4096。 */
export function parseMaxTotalMb(raw: unknown): number {
  if (raw === undefined || raw === null) return DEFAULT_MAX_TOTAL_MB;
  const text = typeof raw === "string" ? raw.trim() : raw;
  if (text === "" || typeof text === "boolean") return DEFAULT_MAX_TOTAL_MB;
  const n = Number(text);
  if (!Number.isFinite(n) || n < 1) return DEFAULT_MAX_TOTAL_MB;
  return Math.min(n, MAX_TOTAL_MB_LIMIT);
}

/**
 * 保留边界日期（唯一真源）：`cutoffDay = 本地日期(now) - (retentionDays - 1)`，
 * 删 `day < cutoffDay` → 恰好保留「今天 + 前 retentionDays-1 天」共 retentionDays 天。
 *
 * 2026-12-25 复核修正：此前写成 `now - retentionDays * 86400000` 会多留一天
 * （5 天实际留 6 个文件），且 `pruneRequestLogs` 与 `writer.pruneRetention`
 * 两处各算一遍。统一走本 helper，避免漂移。
 */
export function retentionCutoffDay(now: number, retentionDays: number): string {
  return dayKey(now - Math.max(1, Math.floor(retentionDays)) * 86_400_000 + 86_400_000);
}

/** 清理策略（每次现读设置：改动后无需重启即生效）。 */
export interface RequestLogRetentionPolicy {
  retentionDays: number;
  maxTotalBytes: number;
}

/** 从 getSetting 读清理策略（键：`request_log.retention_days` / `request_log.max_total_mb`）。 */
export function retentionPolicyOf(getSetting: (key: string) => string | null | undefined): RequestLogRetentionPolicy {
  const days = parseRetentionDays(getSetting("request_log.retention_days"));
  const mb = parseMaxTotalMb(getSetting("request_log.max_total_mb"));
  return { retentionDays: days, maxTotalBytes: Math.round(mb * 1024 * 1024) };
}

/** 一个候选清理文件（只 stat，不读内容）。 */
export interface RequestLogFileEntry {
  name: string;
  day: string;
  size: number;
}

/** 清理计划结果。 */
export interface PrunePlan {
  /** 应删除的文件名。 */
  deleted: string[];
  /** 清理后剩余文件数。 */
  kept: number;
  /** 清理后剩余匹配文件总字节数。 */
  totalBytes: number;
}

/**
 * 纯规划：给定候选文件列表，算出该删哪些（不碰文件系统，可单测）。
 *
 * @param entries 全部匹配 `requests-*.jsonl` 的文件（含当天）。
 * @param cutoffDay 保留边界（`day < cutoffDay` 删）。
 * @param todayDay 当天（永不删）。
 * @param maxTotalBytes 总量上限（字节）。
 */
export function planRequestLogPrune(
  entries: readonly RequestLogFileEntry[],
  opts: { cutoffDay: string; todayDay: string; maxTotalBytes: number },
): PrunePlan {
  const ordered = [...entries].sort((a, b) => (a.day < b.day ? -1 : a.day > b.day ? 1 : 0));
  const deleted = new Set<string>();
  for (const e of ordered) {
    if (e.day < opts.cutoffDay) deleted.add(e.name);
  }
  let kept = ordered.filter((e) => !deleted.has(e.name));
  let totalBytes = kept.reduce((sum, e) => sum + e.size, 0);
  // 总量超上限：从最旧的非当天文件开始删，直到 ≤ 上限或只剩当天文件。
  while (totalBytes > opts.maxTotalBytes) {
    const victim = kept.find((e) => e.day !== opts.todayDay);
    if (!victim) break; // 只剩当天活动文件：即使它自己超上限也不删
    deleted.add(victim.name);
    kept = kept.filter((e) => e !== victim);
    totalBytes -= victim.size;
  }
  // 按文件名升序回传，稳定可测（不依赖 readdir 顺序）。
  return { deleted: [...deleted].sort(), kept: kept.length, totalBytes };
}

/** 列目录并 stat 出全部匹配文件（目录不存在/读不到 → null）。 */
export function listRequestLogFiles(dir: string): RequestLogFileEntry[] | null {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return null; // 目录还不存在 = 没有可清理的
  }
  const out: RequestLogFileEntry[] = [];
  for (const name of names) {
    const day = dayOfName(name);
    if (!day) continue; // 非 requests-*.jsonl：永不碰
    let size = 0;
    try {
      size = statSync(join(dir, name)).size;
    } catch {
      continue; // stat 失败（并发轮转）：跳过，宁可不删
    }
    out.push({ name, day, size });
  }
  return out;
}

/**
 * 执行清理（node:fs；测试用临时目录覆盖）。
 *
 * @param dir 日志目录。
 * @param opts 缺省按默认 5 天 / 16MB；`now` 可注入便于测试。
 * @returns 删除清单与剩余规模；删除失败只告警不抛。
 */
export function pruneRequestLogs(
  dir: string,
  opts: { retentionDays?: number; maxTotalBytes?: number; now?: number } = {},
): PrunePlan {
  const now = opts.now ?? Date.now();
  const retentionDays = opts.retentionDays ?? DEFAULT_RETENTION_DAYS;
  const maxTotalBytes = opts.maxTotalBytes ?? Math.round(DEFAULT_MAX_TOTAL_MB * 1024 * 1024);
  const entries = listRequestLogFiles(dir);
  if (entries === null) return { deleted: [], kept: 0, totalBytes: 0 };
  const todayDay = dayKey(now);
  const cutoffDay = retentionCutoffDay(now, retentionDays);
  const plan = planRequestLogPrune(entries, { cutoffDay, todayDay, maxTotalBytes });
  for (const name of plan.deleted) {
    try {
      unlinkSync(join(dir, name));
    } catch (exc) {
      console.warn(
        `清理旧请求日志失败(${join(dir, name)}): ${exc instanceof Error ? exc.message : String(exc)}`,
      );
    }
  }
  return plan;
}

/** 节流清理器：写入路径调用 `check()`，至少间隔 `minIntervalMs` 才真扫一次目录。 */
export interface RequestLogJanitor {
  /** 写后调用：到点才清理（每次现读设置，改动后无需重启）。 */
  check(): void;
  /** 立即清理一次（设置保存后触发；绕过节流）。 */
  checkNow(): void;
}

export interface CreateJanitorOptions {
  /** 两次真清理的最小间隔（缺省 60 秒）。 */
  minIntervalMs?: number;
  /** 测试注入时钟（epoch ms）。 */
  now?: () => number;
}

/**
 * 造节流清理器。writer 句柄的关闭由 writer.pruneRetention 内部完成，
 * 这里只负责「什么时候值得扫一次目录」。
 */
export function createRequestLogJanitor(
  getSetting: (key: string) => string | null | undefined,
  prune: (policy: RequestLogRetentionPolicy, now: number) => void,
  opts: CreateJanitorOptions = {},
): RequestLogJanitor {
  const intervalMs = opts.minIntervalMs ?? 60_000;
  const clock = opts.now ?? Date.now;
  let lastRunAt = Number.NEGATIVE_INFINITY;
  const run = (force: boolean): void => {
    if (!force && clock() - lastRunAt < intervalMs) return;
    lastRunAt = clock();
    prune(retentionPolicyOf(getSetting), clock());
  };
  return {
    check: () => run(false),
    checkNow: () => run(true),
  };
}
