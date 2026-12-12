/**
 * AStudio 签到流水落库单测：raw_json.astudio_checkin 幂等写入。
 * 用内存假 DB（与 qoder-checkin-store.test.ts 同口径），零真实 DB/网络。
 */
import { describe, it, expect } from "vitest";
import {
  astudioCheckinDay,
  markAstudioCheckin,
  readAstudioCheckin,
  type AstudioCheckinRecord,
} from "./astudio-checkin-store.js";

function fakeDb(initial?: string | null): {
  db: never;
  stored: () => string | null;
} {
  let stored: string | null = initial ?? null;
  const db = {
    credential: {
      get: (provider: string, username: string) =>
        provider === "astudio" && username === "u" ? { provider, username, raw_json: stored } : undefined,
      update: (row: { provider: string; username: string; raw_json: string }) => {
        stored = row.raw_json;
      },
    },
  };
  return { db: db as never, stored: () => stored };
}

describe("astudioCheckinDay", () => {
  it("按 Asia/Shanghai 出 YYYY-MM-DD（跨 UTC 日边界也稳定）", () => {
    expect(astudioCheckinDay(Date.UTC(2026, 0, 1, 15, 0, 0))).toBe("2026-01-01");
    expect(astudioCheckinDay(Date.UTC(2026, 0, 1, 16, 0, 0))).toBe("2026-01-02");
  });
});

describe("readAstudioCheckin", () => {
  it("从 raw_json 字符串/对象读出记录", () => {
    const record: AstudioCheckinRecord = { claimed_at_ms: 1_790_000_000_000, day: "2026-12-12", credit: 100 };
    expect(readAstudioCheckin(JSON.stringify({ note: "x", astudio_checkin: record }))).toEqual(record);
    expect(readAstudioCheckin({ astudio_checkin: record })).toEqual(record);
  });

  it("坏 JSON / 无 astudio_checkin / 缺字段 → null", () => {
    expect(readAstudioCheckin("{bad")).toBeNull();
    expect(readAstudioCheckin(null)).toBeNull();
    expect(readAstudioCheckin({ astudio_checkin: {} })).toBeNull();
    expect(readAstudioCheckin({ astudio_checkin: { claimed_at_ms: 1, day: "x" } })).toBeNull();
  });
});

describe("markAstudioCheckin", () => {
  it("写入签到记录并保留 raw_json 原有字段；读回一致", () => {
    const { db, stored } = fakeDb(JSON.stringify({ ssoSessionId: "s", note: "keep-me" }));
    const rec = markAstudioCheckin(db, "u", { claimedAtMs: 1_790_000_000_000, credit: 100, day: "2026-12-12" });
    expect(rec).toEqual({ claimed_at_ms: 1_790_000_000_000, day: "2026-12-12", credit: 100 });
    const raw = JSON.parse(stored()!);
    expect(raw.ssoSessionId).toBe("s");
    expect(raw.note).toBe("keep-me");
    expect(readAstudioCheckin(raw)).toEqual(rec);
  });

  it("同日 already：不移动 claimed_at_ms，只刷新 credit（方案 B 教训）", () => {
    const first = { claimed_at_ms: 1_790_000_000_000, day: "2026-12-12", credit: 100 };
    const { db, stored } = fakeDb(JSON.stringify({ astudio_checkin: first }));
    const later = markAstudioCheckin(db, "u", {
      claimedAtMs: first.claimed_at_ms + 3_600_000,
      credit: 50,
      day: "2026-12-12",
      already: true,
    });
    expect(later.claimed_at_ms).toBe(first.claimed_at_ms);
    expect(later.credit).toBe(50);
    expect(readAstudioCheckin(stored()!)!.claimed_at_ms).toBe(first.claimed_at_ms);
  });

  it("跨日 already：按新领取时刻覆盖", () => {
    const first = { claimed_at_ms: 1_790_000_000_000, day: "2026-12-11", credit: 100 };
    const { db, stored } = fakeDb(JSON.stringify({ astudio_checkin: first }));
    const later = markAstudioCheckin(db, "u", {
      claimedAtMs: 1_790_000_000_000 + 86_400_000,
      credit: 100,
      day: "2026-12-12",
      already: true,
    });
    expect(later.claimed_at_ms).toBe(1_790_000_000_000 + 86_400_000);
    expect(readAstudioCheckin(stored()!)!.day).toBe("2026-12-12");
  });

  it("凭据不存在 → 抛错（不静默丢流水）", () => {
    const { db } = fakeDb();
    expect(() => markAstudioCheckin(db, "missing", { credit: 100 })).toThrow(/凭据不存在/);
  });
});
