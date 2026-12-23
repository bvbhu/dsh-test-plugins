import { describe, expect, it } from "vitest";
import { buildTierPositions } from "../panel-ui/pages/models/LogicalModelsPage";

describe("buildTierPositions", () => {
  it("maps due-first reasons to P1..P4 within-tier ranks, not configuration indexes (2026-12-23 徽章与设置页一致)", () => {
    const positions = buildTierPositions("logic", [
      { provider: "p", model: "free-1", reason: "T1 免费档(名单第 1 位)" },
      { provider: "p", model: "free-2", reason: "T1 免费档(名单第 2 位)" },
      { provider: "p", model: "due-1", reason: "T2 到期档 到期 2026-12-19" },
      { provider: "p", model: "due-2", reason: "T2 到期档 到期 2026-12-20" },
      { provider: "p", model: "unknown", reason: "T3 无到期档 到期未知" },
      { provider: "p", model: "degraded", reason: "命中降级规则(P4 或时段),降至最末" },
      { provider: "p", model: "random", reason: "随机打散" },
      { provider: "p", model: "unstable", reason: "T1 不认识的排序文案" },
    ]);
    expect(positions.get("logic\0p/free-1")).toBe("P1 1");
    expect(positions.get("logic\0p/free-2")).toBe("P1 2");
    expect(positions.get("logic\0p/due-1")).toBe("P2 1");
    expect(positions.get("logic\0p/due-2")).toBe("P2 2");
    expect(positions.get("logic\0p/unknown")).toBe("P3 1");
    expect(positions.get("logic\0p/degraded")).toBe("P4 1");
    expect(positions.has("logic\0p/random")).toBe(false);
    expect(positions.has("logic\0p/unstable")).toBe(false);
  });
});
