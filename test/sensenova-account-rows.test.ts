/**
 * SenseNova 展开页账号行「剩余额度 + 最近到期」纯逻辑（用户 2026-12-21 渠道页 6 条定案的 ①
 * 「…包括 sensenova」）。
 *
 * 钉住：
 * - 所有账号都摆「最近到期」（主数字所属窗口 `bindingWindow` 的重置时刻，与卡头同源）；
 * - 没有到期时间显式 `-`（用户原话）；
 * - 一条额度数据都没有（冻结 / 未采集）也摆「剩余额度 —」+「最近到期 -」，右侧不空着。
 */
import { describe, expect, it } from "vitest";
import {
  SENSENOVA_EXPIRY_PLACEHOLDER,
  sensenovaAccountRights,
  sensenovaExpiryAt,
  sensenovaExpiryText,
} from "../panel-ui/pages/models/sensenova-account-rows.js";
import type { GeneralPoolSummary } from "../panel/sensenova-pool.js";

const NOW = Date.UTC(2026, 11, 21, 4, 0, 0); // 2026-12-21 12:00 北京时间

function pool(over: Partial<GeneralPoolSummary> = {}): GeneralPoolSummary {
  return {
    remaining: 119839,
    limit: 120000,
    weekRemaining: 914851,
    weekLimit: 1200000,
    w5ResetAt: Math.floor(Date.UTC(2026, 11, 21, 9, 45, 0) / 1000), // 当天 17:45 北京（24h 内）
    w7ResetAt: Math.floor(Date.UTC(2026, 11, 27, 16, 0, 0) / 1000), // 12-28 00:00 北京（24h 外）
    bindingWindow: "w5",
    ...over,
  };
}

describe("sensenovaExpiryText：到期时间文本", () => {
  it("缺失 → `-`（用户定案）", () => {
    expect(sensenovaExpiryText(null, NOW)).toBe(SENSENOVA_EXPIRY_PLACEHOLDER);
    expect(sensenovaExpiryText(undefined, NOW)).toBe("-");
    expect(sensenovaExpiryText(0, NOW)).toBe("-");
    expect(sensenovaExpiryText(Number.NaN, NOW)).toBe("-");
  });

  it("24 小时内给 HH:mm，更远给 MM-DD（本地时区）", () => {
    const hhmm = sensenovaExpiryText(Math.floor(NOW / 1000) + 3600, NOW);
    expect(hhmm).toMatch(/^\d{2}:\d{2}$/);
    const mmdd = sensenovaExpiryText(Math.floor(NOW / 1000) + 5 * 24 * 3600, NOW);
    expect(mmdd).toMatch(/^\d{2}-\d{2}$/);
  });

  it("已经过去的时间 → 仍给 MM-DD（不显示 `-`，过期时刻要能看见）", () => {
    expect(sensenovaExpiryText(Math.floor(NOW / 1000) - 3600, NOW)).toMatch(/^\d{2}-\d{2}$/);
  });
});

describe("sensenovaExpiryAt：主数字所属窗口的重置点（与卡头同源）", () => {
  it("bindingWindow=w5 → 取 w5ResetAt；=w7 → 取 w7ResetAt；没有池 → null", () => {
    const p = pool();
    expect(sensenovaExpiryAt(p)).toBe(p.w5ResetAt);
    expect(sensenovaExpiryAt(pool({ bindingWindow: "w7" }))).toBe(pool().w7ResetAt);
    expect(sensenovaExpiryAt(pool({ bindingWindow: null }))).toBeNull();
    expect(sensenovaExpiryAt(null)).toBeNull();
  });
});

describe("sensenovaAccountRights：账号行徽章", () => {
  it("有通用池：5h可用 + 周可用 + 最近到期（跟 bindingWindow 走）", () => {
    const rights = sensenovaAccountRights(pool(), NOW);
    expect(rights.map((r) => r.key)).toEqual(["5h可用", "周可用", "最近到期"]);
    expect(rights[0]!.value).toBe("119,839");
    expect(rights[0]!.tone).toBe("ok");
    expect(rights[1]!.value).toBe("914,851");
    expect(rights[1]!.tone).toBe("warn");
    expect(rights[2]!.value).toBe(sensenovaExpiryText(pool().w5ResetAt, NOW));
    expect(rights[2]!.value).toMatch(/^\d{2}:\d{2}$/);
  });

  it("bindingWindow=w7 时「最近到期」取周窗口重置点", () => {
    const p = pool({ bindingWindow: "w7" });
    const rights = sensenovaAccountRights(p, NOW);
    expect(rights[2]!.value).toBe(sensenovaExpiryText(p.w7ResetAt, NOW));
    expect(rights[2]!.value).toMatch(/^\d{2}-\d{2}$/);
  });

  it("池存在但两个窗口都没数 → 剩余额度 — + 最近到期 -（最近到期仍显式出现）", () => {
    const rights = sensenovaAccountRights(
      pool({ remaining: null, weekRemaining: null, bindingWindow: null }),
      NOW,
    );
    expect(rights).toEqual([
      { key: "剩余额度", value: "—" },
      { key: "最近到期", value: "-" },
    ]);
  });

  it("没有任何额度数据（冻结 / 未采集）→ 剩余额度 — + 最近到期 -", () => {
    const rights = sensenovaAccountRights(null, NOW);
    expect(rights).toEqual([
      { key: "剩余额度", value: "—" },
      { key: "最近到期", value: "-" },
    ]);
  });
});
