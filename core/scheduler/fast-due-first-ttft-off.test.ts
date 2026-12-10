/**
 * fast-due-first 的 TTFT 自动关闭时段 + 手动覆盖(2026-12-10 用户定案)。
 *
 * 规则: `fast.ttft_off_at` / `fast.ttft_on_at` 是本地 HH:MM;当前时间落在
 * `[off_at, on_at)`(支持跨零点)时不做分级,直接 due-first 原序。任一为空/
 * 非法/相等 = 完全不自动切换。手动覆盖只在下一个时段边界前有效。
 */
import { describe, expect, it } from "vitest";

import { InMemoryRepo, Scheduler } from "./engine.js";

const MEMBERS: Array<[string, string]> = [
  ["p1", "m1"],
  ["p2", "m2"],
  ["p3", "m3"],
];

function makeRepo(): InMemoryRepo {
  const repo = new InMemoryRepo();
  repo.setLogicalModel("lm", { name: "lm", strategy: "fast-due-first", members: MEMBERS });
  repo.setMembers("lm", MEMBERS.map(([provider, model]) => ({ provider, model })));
  repo.setChain("lm", MEMBERS.map(([provider, model]) => endpointRow(provider, model)));
  repo.setSetting("fast.ttft_max_ms", "8000");
  repo.setSetting("fast.ttft_exclude_ratio", "2.0");
  // 让 p1 合格、p2 超阈值、p3 待探测 → 正常分级与 due-first 原序不同。
  repo.setTtft("p1", "m1", 5000, 10);
  repo.setTtft("p2", "m2", 12000, 10);
  return repo;
}

function endpointRow(provider: string, model: string) {
  return {
    member: { provider, model },
    endpoint: {
      provider_id: provider,
      upstream_id: model,
      credential_key: [provider, "u"],
      concurrency: 1,
      supports_vision: false,
    },
  };
}

function at(y: number, mon: number, d: number, h: number, min = 0): Date {
  return new Date(y, mon - 1, d, h, min, 0, 0);
}

function orderOf(repo: InMemoryRepo, clock: () => Date): string[] {
  return new Scheduler(repo, { clockDate: clock }).chain("lm").map((c) => c.endpoint.realModelKey);
}

describe("fast-due-first TTFT 时段开关", () => {
  it("夜间窗内 → 关闭分级,等价 due-first(与 ttft_max_ms=999999 逐项一致)", () => {
    const repo = makeRepo();
    const night = () => at(2026, 12, 11, 2, 0);
    expect(orderOf(repo, night)).toEqual(["p1/m1", "p2/m2", "p3/m3"]);
    repo.setSetting("fast.ttft_max_ms", "999999");
    expect(orderOf(repo, () => at(2026, 12, 11, 12, 0))).toEqual(["p1/m1", "p2/m2", "p3/m3"]);
  });

  it("窗外 → 正常按阈值分桶", () => {
    const repo = makeRepo();
    expect(orderOf(repo, () => at(2026, 12, 11, 12, 0))).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
  });

  it("手动关(值为 true) → 立即等价 due-first;过时段边界自动失效回自动规则", () => {
    const repo = makeRepo();
    let now = at(2026, 12, 11, 2, 0); // 夜间窗内(自动关闭)
    const sched = new Scheduler(repo, { clockDate: () => now });
    sched.setTtftOffManual(true); // 手动关闭分级
    expect(sched.ttftOffState()).toEqual({ effective_off: true, source: "manual" });
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p2/m2", "p3/m3"]);
    now = at(2026, 12, 11, 6, 1); // 过 06:00 边界 → 手动失效;auto_day → 正常分桶
    expect(sched.ttftOffState()).toEqual({ effective_off: false, source: "auto_day" });
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
  });

  it("手动开(值为 false) → 夜间也按规则分桶;过边界恢复自动来源", () => {
    const repo = makeRepo();
    let now = at(2026, 12, 11, 2, 0); // 夜间会自动关闭
    const sched = new Scheduler(repo, { clockDate: () => now });
    sched.setTtftOffManual(false); // 手动开分级(覆盖夜间关闭)
    expect(sched.ttftOffState()).toEqual({ effective_off: false, source: "manual" });
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
    now = at(2026, 12, 11, 6, 1); // 过 06:00 边界 → 手动失效,回到 auto_day
    expect(sched.ttftOffState()).toEqual({ effective_off: false, source: "auto_day" });
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
  });

  it("跨零点窗口 23:00→07:00:凌晨关闭、中午正常", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_off_at", "23:00");
    repo.setSetting("fast.ttft_on_at", "07:00");
    expect(orderOf(repo, () => at(2026, 12, 11, 2, 0))).toEqual(["p1/m1", "p2/m2", "p3/m3"]);
    expect(orderOf(repo, () => at(2026, 12, 11, 12, 0))).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
  });

  it("非法/空/相等时间 → 完全不自动关闭", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_off_at", "abc");
    repo.setSetting("fast.ttft_on_at", "06:00");
    expect(orderOf(repo, () => at(2026, 12, 11, 2, 0))).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
    repo.setSetting("fast.ttft_off_at", "02:00");
    repo.setSetting("fast.ttft_on_at", "02:00");
    expect(orderOf(repo, () => at(2026, 12, 11, 2, 0))).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
    repo.setSetting("fast.ttft_off_at", "");
    repo.setSetting("fast.ttft_on_at", "06:00");
    expect(orderOf(repo, () => at(2026, 12, 11, 2, 0))).toEqual(["p1/m1", "p3/m3", "p2/m2"]);
  });
});
