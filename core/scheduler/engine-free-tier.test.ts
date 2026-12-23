/**
 * 免费档(P1)名单语义测试 —— task-65(用户 m19385 定案,2026-12-03)。
 *
 * 覆盖四组:
 *  ① P1 允许只填 provider(通配 "*" = 该 provider 全部模型进免费档);
 *  ② 带 model 的 P1 行为不变(点名条目照旧);
 *  ③ P1 内部按 **成员列表顺序** 排,不按到期时间(旧口径按规则解析序);
 *  ④ 通配与点名混用时顺序仍以成员序为准。
 *
 * 另含 task-65 验收断言:只填 provider 的 P1 条目带 expires_at 时,reason
 * 应为 `T1 免费档(名单第 N 位)` 而不是掉进 P2/T3(lead m13086 实测缺陷)。
 */
import { describe, expect, it } from "vitest";
import { InMemoryRepo, Scheduler } from "./engine.js";
import type { RawEndpointRow } from "./types.js";

/** 本地时间 epoch 秒(day=7 周三)。 */
function at(hour: number, minute = 0, day = 7): number {
  return new Date(2026, 11, day, hour, minute, 0, 0).getTime() / 1000;
}

/** endpoint_chain 行:member + endpoint(v4 形状)。 */
function endpointRow(provider: string, model: string, username: string): RawEndpointRow {
  return {
    member: { provider, model },
    endpoint: {
      provider_id: provider,
      upstream_id: model,
      credential_key: [provider, username],
      concurrency: 1,
      supports_vision: false,
    },
  };
}

/** 播种一个 due-first 逻辑模型 + 成员表 + 端点链。 */
function seedModel(
  repo: InMemoryRepo,
  name: string,
  members: Array<[string, string]>,
  seats: Record<string, string> = {},
): void {
  repo.setLogicalModel(name, { strategy: "due-first" });
  repo.setMembers(name, members.map(([p, m]) => ({ provider: p, model: m })));
  repo.setChain(
    name,
    members.map(([p, m]) => endpointRow(p, m, seats[p] ?? p)),
  );
}

/** 直接写 scheduler.rules_p1 键(键名即档位,元素不带 priority)。 */
function seedP1(repo: InMemoryRepo, rules: unknown[]): void {
  repo.setSetting("scheduler.rules_p1", JSON.stringify(rules));
}

describe("P1 免费档:provider 级规则(task-65,用户 m19385)", () => {
  it("① 只填 provider 的 P1 规则命中该 provider 全部模型(通配)", () => {
    const repo = new InMemoryRepo();
    seedModel(repo, "auto", [
      ["mrouter", "Qwen3.8-Flash-Next"],
      ["mrouter", "other-model"],
      ["otherprov", "paid-model"],
    ]);
    seedP1(repo, [{ provider: "mrouter", expires_at: "2027-03-02" }]);
    const sched = new Scheduler(repo);
    const plan = sched.planMembers("auto", { now: at(10, 0) });

    // mrouter 两个成员都进免费档(T1),otherprov 不在 P1 → T3
    const mrouterNext = plan.find((m) => m.realModelId === "mrouter/Qwen3.8-Flash-Next")!;
    const mrouterOther = plan.find((m) => m.realModelId === "mrouter/other-model")!;
    const paid = plan.find((m) => m.realModelId === "otherprov/paid-model")!;
    expect(mrouterNext.free).toBe(true);
    expect(mrouterOther.free).toBe(true);
    expect(paid.free).toBe(false);
    // 缺陷验收:reason 是 T1 免费档,不是「T3 消耗档 到期 2027-03-02」
    expect(mrouterNext.reason).toBe("T1 免费档(名单第 1 位)");
    expect(mrouterNext.reason).not.toContain("T3");
    // 免费档整体居首,paid-model 沉到 T3
    expect(plan[0]!.realModelId).toBe("mrouter/Qwen3.8-Flash-Next");
    expect(plan[plan.length - 1]!.realModelId).toBe("otherprov/paid-model");
    expect(paid.reason).toContain("T3");
  });

  it("② 带 model 的 P1 行为不变(点名条目照旧,不受通配影响)", () => {
    const repo = new InMemoryRepo();
    seedModel(repo, "auto", [
      ["prov-a", "model-a"],
      ["prov-a", "model-b"],
      ["prov-b", "model-c"],
    ]);
    seedP1(repo, [{ provider: "prov-a", model: "model-a" }]);
    const sched = new Scheduler(repo);
    const plan = sched.planMembers("auto", { now: at(10, 0) });

    const a = plan.find((m) => m.realModelId === "prov-a/model-a")!;
    const b = plan.find((m) => m.realModelId === "prov-a/model-b")!;
    const c = plan.find((m) => m.realModelId === "prov-b/model-c")!;
    expect(a.free).toBe(true);
    // 通配没开:同 provider 的 model-b 不算免费
    expect(b.free).toBe(false);
    expect(c.free).toBe(false);
    expect(a.reason).toBe("T1 免费档(名单第 1 位)");
  });

  it("③ P1 内部按成员列表顺序排,不按到期时间(旧口径=规则解析序)", () => {
    const repo = new InMemoryRepo();
    // 成员序:model-x → model-y;规则序故意反过来(先登记 model-y,且 model-y
    // 到期最晚 2027-12-31)—— 旧口径会按规则解析序把 model-y 排最前,新口径
    // 必须按成员序;到期日只影响「是否过期」,不影响免费档内部位次。
    seedModel(repo, "auto", [
      ["prov", "model-x"],
      ["prov", "model-y"],
      ["prov", "model-z"],
    ]);
    seedP1(repo, [
      { provider: "prov", model: "model-y", expires_at: "2027-12-31" },
      { provider: "prov", model: "model-x", expires_at: "2026-12-15" },
      { provider: "prov", model: "model-z" },
    ]);
    const sched = new Scheduler(repo);
    const plan = sched.planMembers("auto", { now: at(10, 0) });

    expect(plan.map((m) => m.realModelId)).toEqual([
      "prov/model-x",
      "prov/model-y",
      "prov/model-z",
    ]);
    // 三条都免费,但位次按成员序:名单第 1/2/3 位
    expect(plan[0]!.reason).toBe("T1 免费档(名单第 1 位)");
    expect(plan[1]!.reason).toBe("T1 免费档(名单第 2 位)");
    expect(plan[2]!.reason).toBe("T1 免费档(名单第 3 位)");
  });

  it("④ 通配与点名混用时顺序仍以成员序为准", () => {
    const repo = new InMemoryRepo();
    // 成员序:m2 → m1;点名条目登记的是 m1,通配覆盖 m2 —— 两者都免费,
    // 位次必须跟成员序(m2 在前),而不是「点名先登记所以 m1 在前」。
    seedModel(repo, "auto", [
      ["prov", "m2"],
      ["prov", "m1"],
      ["prov", "m3"],
    ]);
    seedP1(repo, [{ provider: "prov", model: "m1" }, { provider: "prov" }]);
    const sched = new Scheduler(repo);
    const plan = sched.planMembers("auto", { now: at(10, 0) });

    expect(plan.map((m) => m.realModelId)).toEqual([
      "prov/m2",
      "prov/m1",
      "prov/m3",
    ]);
    expect(plan.every((m) => m.free)).toBe(true);
    expect(plan[0]!.reason).toBe("T1 免费档(名单第 1 位)");
    expect(plan[1]!.reason).toBe("T1 免费档(名单第 2 位)");
    expect(plan[2]!.reason).toBe("T1 免费档(名单第 3 位)");
  });

  it("⑤ P1 到期语义:条目 expires_at 已过 → 退回消耗档(与旧口径一致)", () => {
    const repo = new InMemoryRepo();
    seedModel(repo, "auto", [["prov", "model-a"]]);
    seedP1(repo, [{ provider: "prov", model: "model-a", expires_at: "2026-01-01" }]);
    const sched = new Scheduler(repo);
    const plan = sched.planMembers("auto", { now: at(10, 0) });
    expect(plan[0]!.free).toBe(false);
    expect(plan[0]!.reason).toContain("T3");
  });

  it("⑥ 带时段的 P1:命中时段=免费档(T1),时段外回落正常档位;不再误降级(2026-12-13 修)", () => {
    const repo = new InMemoryRepo();
    seedModel(repo, "auto", [
      ["prov", "model-a"],
      ["prov", "model-b"],
    ]);
    seedP1(repo, [
      { provider: "prov", model: "model-a", window: { times: [["08:00", "12:00"]] } },
      { provider: "prov" },
    ]);
    const sched = new Scheduler(repo);
    // 13:00 在 model-a 的时段外,但 provider 级通配条目兜底 → 两条都免费,按成员序排。
    const plan = sched.planMembers("auto", { now: at(13, 0) });
    const a = plan.find((m) => m.realModelId === "prov/model-a")!;
    const b = plan.find((m) => m.realModelId === "prov/model-b")!;
    expect(a.free).toBe(true);
    expect(b.free).toBe(true);
    expect(a.reason).toBe("T1 免费档(名单第 1 位)");
    // 10:00 命中 model-a 的时段:免费档照旧生效 —— 旧 bug 在此刻把 P1 的时段段
    // 登记成 degrade,reason 被写成「命中降级规则」,model-a 反而沉底(2026-12-13 修)。
    const plan10 = sched.planMembers("auto", { now: at(10, 0) });
    const a10 = plan10.find((m) => m.realModelId === "prov/model-a")!;
    expect(a10.free).toBe(true);
    expect(a10.reason).toBe("T1 免费档(名单第 1 位)");
    expect(a10.reason).not.toContain("降级");
    expect(plan10[0]!.realModelId).toBe("prov/model-a");
  });

  it("⑦ 无到期渠道(codearts/workrally)默认 T3/P3，但 P1 规则命中时照常进免费档 T1（2026-12-23 用户定案：手动设定优先）", () => {
    const repo = new InMemoryRepo();
    seedModel(repo, "auto", [
      ["codearts", "codearts-model"],
      ["workrally", "workrally-model"],
    ]);
    // 展示/调度快照都无 expires_at（放弃插件估算），即与兼容供应商一样的无到期渠道。
    repo.setQuota("codearts/seat", { fetched_at: Math.floor(at(10, 0)) });
    repo.setQuota("workrally/seat", { fetched_at: Math.floor(at(10, 0)) });

    // 无 P1 覆盖：两条都落 T3 无到期档。
    const baseline = new Scheduler(repo).planMembers("auto", { now: at(10, 0) });
    expect(baseline.every((m) => m.free === false)).toBe(true);
    expect(baseline.every((m) => m.reason.startsWith("T3 无到期档 "))).toBe(true);

    // 设置页 P1 规则命中 codearts → 手动设定优先，进免费档 T1；
    // 未命中的 workrally 仍按无到期落 T3。
    seedP1(repo, [{ provider: "codearts" }]);
    const plan = new Scheduler(repo).planMembers("auto", { now: at(10, 0) });
    const c = plan.find((m) => m.realModelId === "codearts/codearts-model")!;
    const w = plan.find((m) => m.realModelId === "workrally/workrally-model")!;
    expect(c.free).toBe(true);
    expect(c.reason).toBe("T1 免费档(名单第 1 位)");
    expect(w.free).toBe(false);
    expect(w.reason).toContain("T3");
    expect(plan[0]!.realModelId).toBe("codearts/codearts-model");
  });
});
