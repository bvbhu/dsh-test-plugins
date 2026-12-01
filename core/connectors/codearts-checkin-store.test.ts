/**
 * CodeArts 签到时间落库（credential.raw_json.checkin）单测。
 */
import { describe, it, expect } from "vitest";
import { readCodeartsCheckin, markCodeartsCheckin } from "./codearts-checkin-store.js";

describe("readCodeartsCheckin", () => {
  it("从 JSON 字符串读出签到记录", () => {
    const rec = readCodeartsCheckin(
      JSON.stringify({
        accessKey: "ak",
        checkin: {
          claimed_at_ms: 1_800_000_000_000,
          expire_at_ms: 1_800_086_400_000,
          credit: 100,
          day: "2026-11-21",
        },
      }),
    );
    expect(rec).toEqual({
      claimed_at_ms: 1_800_000_000_000,
      expire_at_ms: 1_800_086_400_000,
      credit: 100,
      day: "2026-11-21",
    });
  });

  it("缺 expire_at_ms 时按 claimedAt + 24h 兜底", () => {
    const rec = readCodeartsCheckin({
      checkin: { claimed_at_ms: 1_800_000_000_000, credit: 100 },
    });
    expect(rec?.expire_at_ms).toBe(1_800_086_400_000);
  });

  it("老脏数据：expire 早于 claim → 读时按 claimedAt + 24h 兜底", () => {
    // 2026-11-23 实测账号 bv_bhu：上游把过去时刻写进了 expire_at_ms。
    const claimed = 1_795_391_581_431;
    const dirtyExpire = 1_795_368_730_000; // 比 claim 早约 6.35h
    const rec = readCodeartsCheckin({
      checkin: { claimed_at_ms: claimed, expire_at_ms: dirtyExpire, credit: 100, day: "2026-11-23" },
    });
    expect(rec?.expire_at_ms).toBe(claimed + 86_400_000);
  });

  it("坏 JSON / 无 checkin / 坏字段 → null", () => {
    expect(readCodeartsCheckin("{bad")).toBeNull();
    expect(readCodeartsCheckin({ accessKey: "ak" })).toBeNull();
    expect(readCodeartsCheckin({ checkin: { claimed_at_ms: "x" } })).toBeNull();
    expect(readCodeartsCheckin(null)).toBeNull();
  });
});

describe("markCodeartsCheckin", () => {
  it("把签到记录写进凭据 raw_json，且保留原有字段", () => {
    // 用一个最小内存 db 桩（只测 store 与 db.credential 的交互契约）。
    let stored: string | null = JSON.stringify({ accessKey: "ak", secretKey: "sk" });
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const rec = markCodeartsCheckin(db, "u", {
      claimedAtMs: 1_800_000_000_000,
      expireAtMs: 1_800_086_400, // 秒 → 自动转毫秒
      credit: 100,
      day: "2026-11-21",
    });
    expect(rec.expire_at_ms).toBe(1_800_086_400_000);
    const raw = JSON.parse(stored as string);
    expect(raw.accessKey).toBe("ak"); // 原有字段保留
    expect(raw.secretKey).toBe("sk");
    expect(raw.checkin).toEqual(rec);
    expect(readCodeartsCheckin(raw)).toEqual(rec);
  });

  it("上游没给 expireAt → 按 claimedAt + 24h", () => {
    let stored: string | null = null;
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const rec = markCodeartsCheckin(db, "u", { claimedAtMs: 1_800_000_000_000, credit: 100 });
    expect(rec.expire_at_ms).toBe(1_800_086_400_000);
  });

  it("上游给了早于签到的过去 expireAt → 判废回退 claimedAt + 24h", () => {
    let stored: string | null = null;
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const claimed = 1_795_391_581_431;
    const pastExpireSec = Math.floor(1_795_368_730_000 / 1000); // 秒级 + 过去时刻
    const rec = markCodeartsCheckin(db, "u", {
      claimedAtMs: claimed,
      expireAtMs: pastExpireSec,
      credit: 100,
    });
    expect(rec.expire_at_ms).toBe(claimed + 86_400_000);
    expect(JSON.parse(String(stored)).checkin.expire_at_ms).toBe(claimed + 86_400_000);
  });

  it("同日 already 覆盖不移动 claimed_at_ms / expire_at_ms（2026-12-02 根因修复）", () => {
    // daily-banwatch 报告：already 分支把 claimed_at_ms 无条件覆盖成点击时刻，
    // 上游 expireAt 为 null 时按「改写后 claimed + 24h」推 → 到期整体后移。
    const claimed = 1_795_391_581_431;
    const expire = claimed + 86_400_000;
    let stored: string | null = JSON.stringify({
      accessKey: "ak",
      checkin: { claimed_at_ms: claimed, expire_at_ms: expire, credit: 100, day: "2026-11-23" },
    });
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const rec = markCodeartsCheckin(db, "u", {
      claimedAtMs: claimed + 3_600_000, // 点击时刻：晚于真实领取时刻一小时
      expireAtMs: null, // 上游没给绝对值：旧代码会按改写后 claimed + 24h 推
      credit: 100,
      day: "2026-11-23",
      already: true,
    });
    expect(rec.claimed_at_ms).toBe(claimed); // 保留真实领取时刻
    expect(rec.expire_at_ms).toBe(expire); // 保留既有到期时刻
    expect(JSON.parse(String(stored)).checkin).toEqual(rec);
  });

  it("already 但记录是昨天的 → 正常路径（新的一天，领取时刻前进）", () => {
    let stored: string | null = JSON.stringify({
      accessKey: "ak",
      checkin: { claimed_at_ms: 1_700_000_000_000, expire_at_ms: 1_700_086_400_000, credit: 50, day: "2026-11-21" },
    });
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const today = 1_795_391_581_431;
    const rec = markCodeartsCheckin(db, "u", {
      claimedAtMs: today,
      credit: 100,
      day: "2026-11-23",
      already: true,
    });
    expect(rec.claimed_at_ms).toBe(today);
    expect(rec.expire_at_ms).toBe(today + 86_400_000);
  });

  it("already 但当天还没有记录（首次落库）→ 正常路径", () => {
    let stored: string | null = JSON.stringify({ accessKey: "ak" });
    const db = {
      credential: {
        get: () => ({ provider: "codearts", username: "u", raw_json: stored }),
        update: (row: { raw_json: string }) => {
          stored = row.raw_json;
        },
      },
    } as never;
    const today = 1_795_391_581_431;
    const rec = markCodeartsCheckin(db, "u", {
      claimedAtMs: today,
      credit: 100,
      day: "2026-11-23",
      already: true,
    });
    expect(rec.claimed_at_ms).toBe(today);
    expect(rec.expire_at_ms).toBe(today + 86_400_000);
  });
});
