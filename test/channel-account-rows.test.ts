/**
 * 渠道页账号行「剩余额度 + 最近到期」纯逻辑（用户 2026-12-21 渠道页 6 条定案的 ①）。
 *
 * 钉住：
 * - 每个账号摆**自己的**逐账号快照（不是第一行 provider 级窗口抄到所有行）；
 * - 没有到期时间显式显示 `-`（用户原话）；
 * - 没有逐账号快照时**只有第一行**回落插件 provider 级窗口徽章；
 * - `not_applicable`（渠道无额度子系统）不摆徽章（无数据 ≠ 0）。
 */
import { describe, expect, it } from "vitest";
import {
  EXPIRY_PLACEHOLDER,
  accountRowCreditsRight,
  fmtCreditsNumber,
  fmtExpiryMs,
  pickAccountRowRight,
} from "../panel-ui/pages/models/channel-account-rows.js";
import type { ChannelCredits } from "../panel-ui/types.js";
import type { AccountRowRight } from "../panel-ui/components/AccountRows.js";

function credits(over: Partial<ChannelCredits> = {}): ChannelCredits {
  return {
    left: 1234,
    total: 4500,
    expires_at_ms: Date.UTC(2026, 11, 17, 15, 59, 59),
    fetched_at_ms: Date.UTC(2026, 11, 16, 0, 0, 0),
    packages: [],
    expiring_soon: null,
    not_applicable: false,
    error: null,
    ...over,
  };
}

describe("fmtExpiryMs / fmtCreditsNumber", () => {
  it("缺失到期时间 → `-`（用户定案：没有到期时间显示 -）", () => {
    expect(fmtExpiryMs(null)).toBe(EXPIRY_PLACEHOLDER);
    expect(fmtExpiryMs(undefined)).toBe("-");
    expect(fmtExpiryMs(0)).toBe("-");
    expect(fmtExpiryMs(Number.NaN)).toBe("-");
  });

  it("剩余额度 null → `—`（未知不是 0）；数字千分位最多两位小数", () => {
    expect(fmtCreditsNumber(null)).toBe("—");
    expect(fmtCreditsNumber(undefined)).toBe("—");
    expect(fmtCreditsNumber(1234.567)).toBe((1234.567).toLocaleString(undefined, { maximumFractionDigits: 2 }));
    expect(fmtCreditsNumber(0)).toBe("0");
  });
});

describe("accountRowCreditsRight：逐账号快照 → 账号行右侧", () => {
  it("有剩余 + 有到期 → 剩余积分徽章 + 最近到期", () => {
    const r = accountRowCreditsRight(credits());
    expect(r).not.toBeNull();
    expect(r!.key).toBe("剩余积分");
    expect(r!.value).toBe(fmtCreditsNumber(1234));
    expect(r!.sub).toBe(`最近到期 ${new Date(Date.UTC(2026, 11, 17, 15, 59, 59)).toLocaleString()}`);
    expect(r!.tone).toBe("ok");
  });

  it("有剩余但没到期 → 显式「最近到期 -」", () => {
    const r = accountRowCreditsRight(credits({ expires_at_ms: null }));
    expect(r!.sub).toBe("最近到期 -");
    expect(r!.tone).toBe("ok");
  });

  it("剩余未知（null）仍摆徽章，但用 warn 色调（不把未知当 0）", () => {
    const r = accountRowCreditsRight(credits({ left: null, expires_at_ms: null }));
    expect(r!.value).toBe("—");
    expect(r!.sub).toBe("最近到期 -");
    expect(r!.tone).toBe("warn");
  });

  it("无额度子系统的渠道（not_applicable）与没有快照 → null", () => {
    expect(accountRowCreditsRight(credits({ not_applicable: true }))).toBeNull();
    expect(accountRowCreditsRight(null)).toBeNull();
    expect(accountRowCreditsRight(undefined)).toBeNull();
  });
});

describe("pickAccountRowRight：所有账号各摆自己的，回落只给第一行", () => {
  const providerBadge: AccountRowRight = { key: "5h", value: "已用 42%", sub: "重置 12:00" };

  it("有逐账号快照 → 无论第几行都用它自己的（不拿 provider 窗口顶替）", () => {
    const own = pickAccountRowRight({ credits: credits(), index: 2, providerBadges: [providerBadge] });
    expect(own!.key).toBe("剩余积分");
    const first = pickAccountRowRight({ credits: credits(), index: 0, providerBadges: [providerBadge] });
    expect(first!.key).toBe("剩余积分");
  });

  it("没有逐账号快照 → 仅第一行回落 provider 级窗口徽章；其余行留空", () => {
    expect(pickAccountRowRight({ credits: null, index: 0, providerBadges: [providerBadge] })).toEqual(providerBadge);
    expect(pickAccountRowRight({ credits: null, index: 1, providerBadges: [providerBadge] })).toBeNull();
  });

  it("既没有快照也没有 provider 徽章 → null（右侧留空，不编数字）", () => {
    expect(pickAccountRowRight({ credits: null, index: 0, providerBadges: [] })).toBeNull();
  });
});
