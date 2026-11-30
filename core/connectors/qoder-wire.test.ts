/**
 * qoder-wire 解析单测 —— addOn 资源包明细（2026-11-30 用户截图实证字段）。
 */
import { describe, it, expect } from "vitest";
import { parseUsage } from "./qoder-wire.js";

describe("parseUsage 的 addOnPacks 明细解析", () => {
  it("packs 键：逐包 credits + 到期（秒）", () => {
    const usage = parseUsage({
      addOnQuota: {
        total: 1800,
        used: 700,
        remaining: 1100,
        packs: [
          { credits: 100, expiresAt: 1796_000_000 }, // 12/18
          { credits: 0, expiresAt: 1795_900_000 }, // 已用尽
          { credits: 100, expiresAt: 1795_760_000 }, // 12/03（缺口场景最早未用尽）
        ],
      },
    });
    expect(usage.addOnPacks).toEqual([
      { credits: 100, expiresAtSec: 1796_000_000 },
      { credits: 0, expiresAtSec: 1795_900_000 },
      { credits: 100, expiresAtSec: 1795_760_000 },
    ]);
  });

  it("到期给毫秒（13 位）→ 自动归一成秒", () => {
    const usage = parseUsage({
      addOnQuota: {
        remaining: 100,
        packs: [{ credits: 100, expiresAt: 1_795_760_000_000 }],
      },
    });
    expect(usage.addOnPacks?.[0]?.expiresAtSec).toBe(1_795_760_000);
  });

  it("候选键兜底：packs 缺失时用 resourcePackages", () => {
    const usage = parseUsage({
      addOnQuota: {
        remaining: 100,
        resourcePackages: [{ amount: 100, expireAt: 1_795_760_000 }],
      },
    });
    expect(usage.addOnPacks).toEqual([{ credits: 100, expiresAtSec: 1_795_760_000 }]);
  });

  it("无明细 / 明细不像资源包 → undefined（走估算兜底）", () => {
    expect(parseUsage({ addOnQuota: { remaining: 100 } }).addOnPacks).toBeUndefined();
    expect(
      parseUsage({ addOnQuota: { remaining: 100, packs: [{ note: "x" }] } }).addOnPacks,
    ).toBeUndefined();
    expect(parseUsage({}).addOnPacks).toBeUndefined();
  });
});
