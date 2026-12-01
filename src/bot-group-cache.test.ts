/**
 * 群 group_openid 自动登记表单测 —— 用户 2026-12-01 定案（batch3 §A）。
 *
 * 覆盖：帧到达自动登记、持久化与上限淘汰、命中/直传/未命中三种解析、
 * 旧键一次性迁移、以及「重建行（重启）后仍命中」。
 */
import { describe, expect, it } from "vitest";
import {
  GROUP_CACHE_KEY,
  GROUP_CACHE_LIMIT,
  LEGACY_GROUP_MAP_KEY,
  looksLikeGroupOpenId,
  mergeLegacyGroupMap,
  parseGroupCache,
  parseLegacyGroupMap,
  pruneGroupCache,
  resolveGroupOpenId,
  touchGroup,
} from "./bot-group-cache.js";

const OPEN_A = "3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A";
const OPEN_B = "7A3B9C1D5E2F4A6B8C0D1E3F5A7B9C2D";

describe("键名与上限常量", () => {
  it("持久化键 / 旧键 / 上限", () => {
    expect(GROUP_CACHE_KEY).toBe("bot.channel.qqbot.groups");
    expect(LEGACY_GROUP_MAP_KEY).toBe("bot.channel.qqbot.groupMap");
    expect(GROUP_CACHE_LIMIT).toBe(200);
  });
});

describe("openid 形态判定", () => {
  it("非纯数字 / 20 位以上纯数字 = openid；短纯数字 = 群号", () => {
    expect(looksLikeGroupOpenId(OPEN_A)).toBe(true);
    expect(looksLikeGroupOpenId("group-abc")).toBe(true);
    expect(looksLikeGroupOpenId("12345678901234567890")).toBe(true); // 20 位
    expect(looksLikeGroupOpenId("1234567890123456789")).toBe(false); // 19 位仍算群号
    expect(looksLikeGroupOpenId("123456")).toBe(false);
    expect(looksLikeGroupOpenId("")).toBe(false);
  });
});

describe("parseGroupCache / parseLegacyGroupMap", () => {
  it("合法 JSON 对象；坏 JSON / 数组 / 非对象 → 空表（绝不抛）", () => {
    expect(parseGroupCache(`{"${OPEN_A}":"2026-12-01T10:00:00.000Z"}`)).toEqual({
      [OPEN_A]: "2026-12-01T10:00:00.000Z",
    });
    expect(parseGroupCache('{"  A  ":"  x  "}')).toEqual({ A: "x" }); // trim
    expect(parseGroupCache("not json")).toEqual({});
    expect(parseGroupCache("[]")).toEqual({});
    expect(parseGroupCache("null")).toEqual({});
    expect(parseGroupCache(undefined)).toEqual({});
    expect(parseLegacyGroupMap('{"123456":"OPEN_A"}')).toEqual({ "123456": "OPEN_A" });
    expect(parseLegacyGroupMap("bad")).toEqual({});
  });
});

describe("resolveGroupOpenId 三档", () => {
  const cache = { [OPEN_A]: "2026-12-01T10:00:00.000Z" };

  it("第 1 档：自动缓存命中 → 直接用", () => {
    expect(resolveGroupOpenId(OPEN_A, cache)).toBe(OPEN_A);
  });

  it("第 2 档：openid 形态直传（不在缓存也能用）", () => {
    expect(resolveGroupOpenId(OPEN_B, {})).toBe(OPEN_B);
    expect(resolveGroupOpenId("group-abc", {})).toBe("group-abc");
    expect(resolveGroupOpenId("12345678901234567890", {})).toBe("12345678901234567890");
  });

  it("第 3 档：纯数字群号且未登记 → null（不猜，调用方 warn 提示等群 @ 一次）", () => {
    expect(resolveGroupOpenId("123456", {})).toBeNull();
    expect(resolveGroupOpenId("123456", cache)).toBeNull(); // 缓存里也没有这个群号
    expect(resolveGroupOpenId("", cache)).toBeNull();
  });

  it("端到端：解析结果可直接拼官方 URL", () => {
    const openId = resolveGroupOpenId(OPEN_A, cache)!;
    expect(`https://api.bot.qq.com/v2/groups/${openId}/members`).toContain(`/groups/${OPEN_A}/members`);
  });
});

describe("touchGroup：登记与活跃时间刷新", () => {
  it("新群登记 + 已有群刷新活跃时间", () => {
    const t1 = new Date("2026-12-01T10:00:00.000Z");
    const one = touchGroup({}, OPEN_A, t1);
    expect(one).toEqual({ [OPEN_A]: "2026-12-01T10:00:00.000Z" });

    const t2 = new Date("2026-12-01T11:00:00.000Z");
    const two = touchGroup(one, OPEN_A, t2);
    expect(two[OPEN_A]).toBe("2026-12-01T11:00:00.000Z");
    // 不改入参（纯函数）
    expect(one[OPEN_A]).toBe("2026-12-01T10:00:00.000Z");
  });

  it("空 id 忽略（不产生空键）", () => {
    expect(touchGroup({}, "")).toEqual({});
    expect(touchGroup({}, "   ")).toEqual({});
  });
});

describe("上限淘汰（200 条，按活跃时间）", () => {
  it("超过上限保留最新，淘汰最旧", () => {
    let cache: Record<string, string> = {};
    // 造 205 条，时间递增
    for (let i = 0; i < 205; i += 1) {
      const at = new Date(Date.UTC(2026, 11, 1, 0, i, 0));
      cache = touchGroup(cache, `GROUP_OPENID_${String(i).padStart(4, "0")}`, at);
    }
    expect(Object.keys(cache)).toHaveLength(GROUP_CACHE_LIMIT);
    // 最新的 4 条在
    expect(cache["GROUP_OPENID_0204"]).toBeDefined();
    expect(cache["GROUP_OPENID_0200"]).toBeDefined();
    // 最旧的被淘汰
    expect(cache["GROUP_OPENID_0000"]).toBeUndefined();
    expect(cache["GROUP_OPENID_0004"]).toBeUndefined();
  });

  it("时间解析不了的条目当最旧优先淘汰", () => {
    const cache: Record<string, string> = {};
    for (let i = 0; i < GROUP_CACHE_LIMIT; i += 1) {
      cache[`OK_${i}`] = new Date(Date.UTC(2026, 11, 1, 0, 0, i)).toISOString();
    }
    cache["BROKEN"] = "not-a-date";
    const pruned = pruneGroupCache(cache);
    expect(Object.keys(pruned)).toHaveLength(GROUP_CACHE_LIMIT);
    expect(pruned["BROKEN"]).toBeUndefined();
  });

  it("未超上限时原样（键序无关）", () => {
    const cache = { A: "2026-12-01T00:00:00.000Z", B: "2026-12-01T01:00:00.000Z" };
    expect(pruneGroupCache(cache)).toEqual(cache);
  });
});

describe("旧人工映射表一次性迁移", () => {
  it("只搬 openid 值，键（QQ群号）不进新表", () => {
    const legacy = { "123456": OPEN_A, "654321": OPEN_B };
    const merged = mergeLegacyGroupMap({}, legacy, new Date("2026-12-01T12:00:00.000Z"));
    expect(Object.keys(merged).sort()).toEqual([OPEN_A, OPEN_B].sort());
    expect(merged["123456"]).toBeUndefined(); // 群号不作键
    expect(merged[OPEN_A]).toBe("2026-12-01T12:00:00.000Z");
  });

  it("已有真实活跃时间的条目不覆盖", () => {
    const cache = { [OPEN_A]: "2026-12-01T10:00:00.000Z" };
    const merged = mergeLegacyGroupMap(cache, { "123456": OPEN_A }, new Date("2026-12-01T12:00:00.000Z"));
    expect(merged[OPEN_A]).toBe("2026-12-01T10:00:00.000Z");
  });

  it("空值/坏表 → 表不变", () => {
    expect(mergeLegacyGroupMap({}, {})).toEqual({});
    expect(mergeLegacyGroupMap({}, { "123456": "" })).toEqual({});
  });
});

describe("重启（重建行）后仍能解析", () => {
  it("持久化字符串 → 重新解析 → resolveGroupOpenId 仍命中", () => {
    // 模拟：行内登记 → 落盘（JSON 字符串）
    const inMemory = touchGroup({}, OPEN_A, new Date("2026-12-01T10:00:00.000Z"));
    const persisted = JSON.stringify(inMemory);

    // 模拟：重启后新行只拿到 bot_setting 里的字符串
    const reloaded = parseGroupCache(persisted);
    expect(resolveGroupOpenId(OPEN_A, reloaded)).toBe(OPEN_A);
    expect(resolveGroupOpenId(OPEN_B, reloaded)).toBe(OPEN_B); // openid 形态直传
    expect(resolveGroupOpenId("123456", reloaded)).toBeNull(); // 群号仍未登记
  });

  it("迁移 + 落盘 + 重启后旧表条目仍可用", () => {
    const migrated = mergeLegacyGroupMap({}, { "123456": OPEN_A }, new Date("2026-12-01T12:00:00.000Z"));
    const reloaded = parseGroupCache(JSON.stringify(migrated));
    expect(resolveGroupOpenId(OPEN_A, reloaded)).toBe(OPEN_A);
  });
});
