/**
 * Qoder 签到领取流水（credential.raw_json.qoder_checkin）单测。
 *
 * 覆盖 2026-11-30 修复的核心场景：**签到中断后，最早到期必须按真实领取时刻算**，
 * 不能按「连续签到」的 FIFO 阶梯外推。
 */
import { describe, it, expect } from "vitest";
import {
  earliestExpiryMsOf,
  markQoderCheckin,
  qoderEntryExpiryMs,
  readQoderCheckin,
  type QoderCheckinEntry,
} from "./qoder-checkin-store.js";

const DAY_MS = 86_400_000;
// 固定 now（与 panel/qoder.test.ts 同口径）：本地 2026-11-05 12:00
const NOW = new Date(2026, 10, 5, 12, 0, 0, 0).getTime();

function entry(claimedDaysAgo: number, validityDays = 30): QoderCheckinEntry {
  return {
    claimed_at_ms: NOW - claimedDaysAgo * DAY_MS,
    credit: 100,
    validity_days: validityDays,
  };
}

describe("readQoderCheckin", () => {
  it("从 JSON 字符串读出签到流水", () => {
    const entries = readQoderCheckin(
      JSON.stringify({
        pat: "pt-x",
        qoder_checkin: { entries: [{ claimed_at_ms: 1_790_000_000_000, credit: 100, validity_days: 30 }] },
      }),
    );
    expect(entries).toEqual([
      { claimed_at_ms: 1_790_000_000_000, credit: 100, validity_days: 30 },
    ]);
  });

  it("坏 JSON / 无 qoder_checkin / 空 entries → null（调用方回退阶梯）", () => {
    expect(readQoderCheckin("{bad")).toBeNull();
    expect(readQoderCheckin({ pat: "pt-x" })).toBeNull();
    expect(readQoderCheckin({ qoder_checkin: {} })).toBeNull();
    expect(readQoderCheckin({ qoder_checkin: { entries: [] } })).toBeNull();
    expect(readQoderCheckin(null)).toBeNull();
  });

  it("坏条目被丢弃，validity_days 缺失按 30 兜底", () => {
    const entries = readQoderCheckin({
      qoder_checkin: {
        entries: [
          { claimed_at_ms: "x", credit: 100, validity_days: 30 }, // claim 时刻非法 → 丢
          { claimed_at_ms: 1_790_000_000_000, credit: 100 }, // validity 缺失 → 30
          { claimed_at_ms: 1_790_000_000_000, credit: 100, validity_days: -5 }, // 非法 → 30
          null,
        ],
      },
    });
    expect(entries).toEqual([
      { claimed_at_ms: 1_790_000_000_000, credit: 100, validity_days: 30 },
      { claimed_at_ms: 1_790_000_000_000, credit: 100, validity_days: 30 },
    ]);
  });
});

describe("earliestExpiryMsOf（中断场景核心）", () => {
  it("中断场景：最早到期 = 最早那笔的领取时刻 + 30 天，不是阶梯外推", () => {
    // 池里 2 笔：5 天前领的、3 天前领的（中间断过 1 天）。
    // 阶梯口径会说 31−2 = 29 天后；真实最早到期 = 5 天前那笔 → 25 天后。
    const earliest = earliestExpiryMsOf([entry(5), entry(3)], NOW)!;
    expect(earliest).toBe(NOW + 25 * DAY_MS);
  });

  it("连续签到场景：流水与阶梯一致（回归保护）", () => {
    // 最近 3 天各领一笔 → 最早 28 天后，与阶梯 31−3 = 28 一致。
    const earliest = earliestExpiryMsOf([entry(2), entry(1), entry(0)], NOW)!;
    expect(earliest).toBe(NOW + 28 * DAY_MS);
  });

  it("已过期的条目不在池内，被跳过", () => {
    // 31 天前领的那笔已作废；池内只剩 2 天前那笔 → 28 天后。
    const earliest = earliestExpiryMsOf([entry(31), entry(2)], NOW)!;
    expect(earliest).toBe(NOW + 28 * DAY_MS);
  });

  it("validity_days 缺省/非法按 30 兜底", () => {
    expect(qoderEntryExpiryMs({ claimed_at_ms: NOW, credit: 100, validity_days: 0 })).toBe(
      NOW + 30 * DAY_MS,
    );
  });

  it("流水全过期 → null（不虚报「无到期」之外的时刻）", () => {
    expect(earliestExpiryMsOf([entry(31), entry(30)], NOW)).toBeNull();
  });
});

describe("markQoderCheckin", () => {
  it("追加流水并保留 raw_json 原有字段；读回一致", () => {
    let stored: string | null = JSON.stringify({ pat: "pt-x", note: "keep-me" });
    const db = {
      credential: {
        get: () => ({ provider: "qoder", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const alive = markQoderCheckin(db, "qoder", "u", {
      claimedAtMs: 1_790_000_000_000,
      credit: 100,
      validityDays: 30,
    });
    expect(alive).toHaveLength(1);
    const raw = JSON.parse(stored as string);
    expect(raw.note).toBe("keep-me"); // 原有字段保留
    expect(raw.qoder_checkin.entries[0]?.claimed_at_ms).toBe(1_790_000_000_000);
    expect(readQoderCheckin(raw)).toEqual(alive);
  });

  it("写入时裁剪已过期条目并封顶 60 条", () => {
    let stored: string | null = JSON.stringify({
      qoder_checkin: { entries: [entry(31)] }, // 已过期 → 首次写入时裁掉
    });
    const db = {
      credential: {
        get: () => ({ provider: "qoder", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    // 连写 61 条（领取时刻从 60 天前到今天递增）。最后一次写入以「今天」为参照
    // 裁剪：到期严格晚于「今天」的才存活 → 30 条（NOW-29d … NOW）。
    for (let i = 0; i < 61; i++) {
      markQoderCheckin(db, "qoder", "u", {
        claimedAtMs: NOW - (60 - i) * DAY_MS,
        credit: 100,
        validityDays: 30,
      });
    }
    const entries = readQoderCheckin(stored as string)!;
    expect(entries).toHaveLength(30);
    // 最老一条是 29 天前（NOW-30d 那笔到期恰为 NOW，被裁），最新一条是今天
    expect(entries[0]?.claimed_at_ms).toBe(NOW - 29 * DAY_MS);
    expect(entries[29]?.claimed_at_ms).toBe(NOW);
  });

  it("窗口裁剪不生效时仍封顶 60 条（validity 远超窗口）", () => {
    let stored: string = "";
    const db = {
      credential: {
        get: () => ({ provider: "qoder", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    // 从最老写到最新：数组顺序 = 时间递增，slice(-60) 恒定裁掉最老一条。
    for (let i = 0; i < 61; i++) {
      markQoderCheckin(db, "qoder", "u", {
        claimedAtMs: NOW - (60 - i) * DAY_MS,
        credit: 100,
        validityDays: 400, // 400 天有效 → 任何条目都不过期，只剩封顶约束
      });
    }
    const entries = readQoderCheckin(stored as string)!;
    expect(entries).toHaveLength(60);
    expect(entries[0]?.claimed_at_ms).toBe(NOW - 59 * DAY_MS);
    expect(entries[59]?.claimed_at_ms).toBe(NOW);
  });

  it("凭据不存在 → 抛错（不静默丢流水）", () => {
    const db = {
      credential: {
        get: () => null,
        update: () => {},
      },
    } as never;
    expect(() =>
      markQoderCheckin(db, "qoder", "ghost", { claimedAtMs: 1, credit: 100, validityDays: 30 }),
    ).toThrow(/凭据不存在/);
  });
});
