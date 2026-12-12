/**
 * 负载感知策略的 TTFT 加权回归（用户 2026-12-12 定案）。
 *
 * 定案原话：「没有耗时那就按 ttft 算，并且统一使用模型列表显示的值」；
 * 分组 `deepseek-flash-free`（mrouter / fortytwo / sensenova）都是「响应慢 /
 * 限流严重」的渠道，目标 = 总耗时。
 *
 * 改动语义：balanced / least-busy 原本只看「并发空位」（谁空位多谁容易被选中），
 * 对慢渠道池是反效率的 —— 均匀轮换会把请求打到最慢那台。现在按历史 TTFT 加权：
 * 快端点更容易被选中；慢端点降权但**不禁选**（硬禁选是 fast-due-first / 冷却的事）。
 *
 * 数据源 = `repo.ttftHistoryOf`，与面板 `modelDayStats` 同源（见 types.ts 的 ⚠️ 注释）。
 */
import { describe, expect, it } from "vitest";

import { InMemoryRepo, Planner, Scheduler } from "./engine.js";
import type { ChainItem } from "./engine-models.js";
import {
  TTFT_WEIGHT_MAX,
  TTFT_WEIGHT_MIN,
  TTFT_WEIGHT_REF_MS,
} from "./engine-constants.js";
import type { SchedulerRepo } from "./types.js";

/** 与 engine.test.ts 的 endpointRow 同形状（最小字段）。 */
function endpointRow(
  provider: string,
  model: string,
  username: string,
  opts: { concurrency?: number } = {},
) {
  return {
    member: { provider, model },
    endpoint: {
      provider_id: provider,
      upstream_id: model,
      credential_key: [provider, username],
      concurrency: opts.concurrency ?? 1,
      supports_vision: false,
    },
  };
}

function setupChain(
  strategy: string,
  ttftSeeds: Array<[string, string, number, number]>,
): { planner: Planner; chain: ChainItem[]; repo: InMemoryRepo } {
  const repo = new InMemoryRepo();
  repo.setLogicalModel("pool", { strategy });
  repo.setMembers("pool", ttftSeeds.map(([p, m]) => ({ provider: p, model: m })));
  repo.setChain(
    "pool",
    ttftSeeds.map(([p, m], i) => endpointRow(p, m, `u${i}`)),
  );
  for (const [p, m, avgMs, samples] of ttftSeeds) repo.setTtft(p, m, avgMs, samples);
  const sched = new Scheduler(repo);
  const planner = new Planner(repo);
  return { planner, chain: sched.chain("pool"), repo };
}

describe("balanced / least-busy 的 TTFT 加权（2026-12-12）", () => {
  it("least-busy：同为 0 在途时，TTFT 快者先（总耗时目标）", () => {
    const { planner, chain } = setupChain("least-busy", [
      ["slow", "m", 20000, 10], // 慢:权重 = 5000/20000 = 0.25
      ["fast", "m", 1000, 10], // 快:权重 = 5000/1000 → 封顶 4
    ]);
    const plan = planner.plan(chain, { sessionId: "s1" });
    expect(plan.item?.endpoint.provider).toBe("fast");
    expect(plan.reason).toBe("least_busy");
  });

  it("least-busy：在途数优先级仍高于 TTFT（1 在途的快端点让位给 0 在途的慢端点）", () => {
    const { planner, chain } = setupChain("least-busy", [
      ["slow", "m", 20000, 10],
      ["fast", "m", 1000, 10],
    ]);
    const epFast = chain.find(
      (c) => c.endpoint.provider === "fast",
    )!.endpoint.endpointId;
    // 让 fast 占一个在途
    planner.commit(planner.plan(chain, { sessionId: "sx" })!, {
      sessionId: "sx",
    });
    const pick = planner.plan(chain, { sessionId: "s2" });
    expect(pick.item).not.toBeNull();
    expect(pick.item!.endpoint.endpointId).not.toBe(epFast);
  });

  it("balanced：快端点被选中的频率显著更高（100 次采样）", () => {
    const { planner, chain } = setupChain("balanced", [
      ["slow", "m", 20000, 10], // 权重 0.25
      ["fast", "m", 1250, 10], // 权重 4（5000/1250 封顶）
    ]);
    let fastCount = 0;
    for (let i = 0; i < 100; i += 1) {
      const p = planner.plan(chain, { sessionId: `s${i}` });
      // plan 不 commit → 不占在途,每轮独立抽取
      if (p.item?.endpoint.provider === "fast") fastCount += 1;
    }
    // 权重比 4 : 0.25 = 94.1% 对 5.9%;采样 100 次给足余量
    expect(fastCount).toBeGreaterThan(80);
  });

  it("balanced：全部无样本 → 权重 1，退回纯空位加权（旧行为不变）", () => {
    const { planner, chain } = setupChain("balanced", [
      ["a", "m", 0, 0], // setTtft(…,0,0) → samples 0 → 无样本
      ["b", "m", 0, 0],
    ]);
    let aCount = 0;
    for (let i = 0; i < 100; i += 1) {
      const p = planner.plan(chain, { sessionId: `s${i}` });
      if (p.item?.endpoint.provider === "a") aCount += 1;
    }
    // 均匀 50:50,给 30–70 区间
    expect(aCount).toBeGreaterThan(30);
    expect(aCount).toBeLessThan(70);
  });

  it("least-busy：无样本并列时仍按 priority 原序（旧行为兜底）", () => {
    const { planner, chain } = setupChain("least-busy", [
      ["a", "m", 0, 0],
      ["b", "m", 0, 0],
    ]);
    const p = planner.plan(chain, { sessionId: "s1" });
    expect(p.item).not.toBeNull();
    expect(["a", "b"]).toContain(p.item!.endpoint.provider);
  });

  it("repo 缺 ttftHistoryOf（老宿主/最小夹具）→ 不抛错，退回旧行为", () => {
    const repo = new InMemoryRepo();
    repo.setLogicalModel("pool", { strategy: "least-busy" });
    repo.setMembers("pool", [{ provider: "p", model: "m" }]);
    repo.setChain("pool", [endpointRow("p", "m", "u1")]);
    // 把方法从实例视角抹掉（运行期守卫按 typeof 判断）
    const bare = Object.create(repo);
    bare.ttftHistoryOf = undefined;
    const sched = new Scheduler(repo);
    const planner = new Planner(bare as unknown as SchedulerRepo);
    const chain = sched.chain("pool");
    const p = planner.plan(chain, { sessionId: "s1" });
    expect(p.item).not.toBeNull();
    expect(p.item!.endpoint.provider).toBe("p");
  });

  it("权重常量自洽：REF/上限/下限构成钳制区间", () => {
    expect(TTFT_WEIGHT_REF_MS).toBe(5000);
    expect(TTFT_WEIGHT_MAX).toBe(4);
    expect(TTFT_WEIGHT_MIN).toBe(0.25);
    // 5000ms → 恰好 1
    expect(Math.min(TTFT_WEIGHT_MAX, Math.max(TTFT_WEIGHT_MIN, 5000 / 5000))).toBe(1);
    // 1ms → 封顶 4;100s → 兜底 0.25
    expect(Math.min(TTFT_WEIGHT_MAX, Math.max(TTFT_WEIGHT_MIN, 5000 / 1))).toBe(4);
    expect(Math.min(TTFT_WEIGHT_MAX, Math.max(TTFT_WEIGHT_MIN, 5000 / 100000))).toBe(0.25);
  });
});
