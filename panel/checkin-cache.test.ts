/**
 * 签到日缓存的周期键与读写语义(2026-11-07 性能定案)。
 *
 * 盯两件事:
 *   1. 周期切分:所有渠道按 0 点切日 —— 昨天的周期在今天 0 点前都算同一天;
 *   2. 失败只缓 1 分钟、成功缓到周期结束、invalidate 立即可重查。
 */
import { afterEach, describe, expect, it } from "vitest";

import {
  CHECKIN_ERROR_RETRY_MS,
  checkinCycleKey,
  getCachedCheckin,
  invalidateCheckinCache,
  setCachedCheckin,
} from "./checkin-cache.js";

/** 本地时刻构造(避开时区歧义:测试全在本机时区跑)。 */
const at = (y: number, mo: number, d: number, h = 0, mi = 0): number =>
  new Date(y, mo - 1, d, h, mi, 0, 0).getTime();

describe("checkinCycleKey", () => {
  it("trae / minimax / workbuddy 以 0 点切日", () => {
    for (const pid of ["trae", "minimax", "workbuddy"]) {
      expect(checkinCycleKey(pid, at(2026, 11, 7, 0, 1))).toBe(checkinCycleKey(pid, at(2026, 11, 7, 23, 59)));
      expect(checkinCycleKey(pid, at(2026, 11, 7, 0, 1))).not.toBe(checkinCycleKey(pid, at(2026, 11, 6, 23, 59)));
    }
  });
});

describe("缓存读写", () => {
  afterEach(() => invalidateCheckinCache());


  it("失败结果只缓 CHECKIN_ERROR_RETRY_MS,过期即让重查", () => {
    const t0 = at(2026, 11, 7, 12, 0);
    setCachedCheckin("trae", { error: "网络抖动" }, true, t0);
    // 重试窗内:仍然返回(调用方拿旧错误,不打上游)
    expect(getCachedCheckin("trae", t0 + 1000)?.failed).toBe(true);
    // 窗外:作废
    expect(getCachedCheckin("trae", t0 + CHECKIN_ERROR_RETRY_MS + 1000)).toBeUndefined();
  });

  it("invalidate 立即生效;按渠道只清自己", () => {
    setCachedCheckin("astudio", 1, false);
    setCachedCheckin("trae", 2, false);
    invalidateCheckinCache("astudio");
    expect(getCachedCheckin("astudio")).toBeUndefined();
    expect(getCachedCheckin("trae")?.value).toBe(2);
    invalidateCheckinCache();
    expect(getCachedCheckin("trae")).toBeUndefined();
  });
});