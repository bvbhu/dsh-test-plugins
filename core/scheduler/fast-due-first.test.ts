/**
 * fast-due-first 策略测试(用户 2026-12-10 定案,任务卡 docs/fast-due-first-task.md)。
 *
 * 语义:跨层 due-first 顺序一字不改,只在同层内按历史 TTFT 分级重排 ——
 *   合格(avg ≤ fast.ttft_max_ms) > 待探测(无样本) > 超阈值(未禁选) > 禁选
 *   (avg > 阈值 × fast.ttft_exclude_ratio);每档内 due-first 原序,**禁止**按
 *   TTFT 升序重排;无合格→待探测→再无→非禁选集 avg 最小;连待探测都没有→
 *   due-first 原序兜底。四个 fast.* 阈值每次选号现读(不缓存、不持久化)。
 */
import { describe, expect, it } from "vitest";
import { InMemoryRepo, Scheduler } from "./engine.js";

/** 成员 [provider, model];同层内 base 序 = 配置序(无额度 → 全消耗档并列)。 */
const MEMBERS: Array<[string, string]> = [
  ["p1", "m1"],
  ["p2", "m2"],
  ["p3", "m3"],
  ["p4", "m4"],
];

function makeRepo() {
  const repo = new InMemoryRepo();
  repo.setLogicalModel("lm", { name: "lm", strategy: "fast-due-first", members: MEMBERS });
  repo.setMembers("lm", MEMBERS.map(([provider, model]) => ({ provider, model })));
  repo.setChain("lm", MEMBERS.map(([provider, model]) => endpointRow(provider, model, "u")));
  // 对照组:同一批成员,due-first 策略(用于等价性断言)。
  repo.setLogicalModel("lm-due", { name: "lm-due", strategy: "due-first", members: MEMBERS });
  repo.setMembers("lm-due", MEMBERS.map(([provider, model]) => ({ provider, model })));
  repo.setChain("lm-due", MEMBERS.map(([provider, model]) => endpointRow(provider, model, "u")));
  return repo;
}

/** endpoint_chain 行:member + endpoint(v4 形状)。 */
function endpointRow(provider: string, model: string, username: string) {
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

/** 白天固定时钟:TTFT 时段开关默认 01:00-06:00 关闭分级;既有分级用例必须跑在窗外。 */
const dayClock = () => new Date(2026, 11, 11, 12, 0, 0, 0);

/** due-first 对照链序(同 repo、同成员)。 */
function dueOrder(repo: InMemoryRepo): string[] {
  return new Scheduler(repo, { clockDate: dayClock }).chain("lm-due").map((c) => c.endpoint.realModelKey);
}

/** 链序 = 成员顺序(realModelKey 保序)。 */
function orderOf(repo: InMemoryRepo): string[] {
  return new Scheduler(repo, { clockDate: dayClock }).chain("lm").map((c) => c.endpoint.realModelKey);
}

describe("fast-due-first", () => {
  it("① 阈值极大(999999)时与 due-first 逐项一致 —— 设计意图,不是缺陷", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "999999");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    // 历史 TTFT 差异巨大,但阈值极大 → 无人超标 → 与 due-first 完全等价。
    repo.setTtft("p1", "m1", 5000, 10);
    repo.setTtft("p2", "m2", 30000, 10);
    repo.setTtft("p3", "m3", 12000, 10);
    repo.setTtft("p4", "m4", 9000, 10);

    const due = dueOrder(repo);
    const fast = orderOf(repo);
    expect(fast).toEqual(due);
    expect(fast).toEqual(["p1/m1", "p2/m2", "p3/m3", "p4/m4"]);
  });

  it("② 阈值生效且**不按 TTFT 重排**:合格打头,超阈值沉底,无样本居中", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    repo.setTtft("p1", "m1", 5000, 10); // 合格
    repo.setTtft("p2", "m2", 12000, 10); // 超阈值(未禁选)
    repo.setTtft("p4", "m4", 30000, 10); // 禁选(> 8000×2)
    // p3 无历史 → 待探测
    expect(orderOf(repo)).toEqual(["p1/m1", "p3/m3", "p2/m2", "p4/m4"]);
  });

  it("②-b 阈值动态生效:同一 planner 连续改阈值,三次选号三次生效(不重启不重建)", () => {
    const repo = makeRepo();
    repo.setTtft("p1", "m1", 5000, 10);
    repo.setTtft("p2", "m2", 12000, 10);
    const sched = new Scheduler(repo, { clockDate: dayClock });
    repo.setSetting("fast.ttft_max_ms", "8000");
    // p1 合格;p3/p4 无样本=待探测(优先于超阈值);p2 超阈值沉底。
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p3/m3", "p4/m4", "p2/m2"]);
    repo.setSetting("fast.ttft_max_ms", "999999");
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p1/m1", "p2/m2", "p3/m3", "p4/m4"]);
    repo.setSetting("fast.ttft_max_ms", "4000");
    // p1/p2 都超阈值;p3/p4 待探测 → 待探测先,超阈值按 avg 升序。
    expect(sched.chain("lm").map((c) => c.endpoint.realModelKey)).toEqual(["p3/m3", "p4/m4", "p1/m1", "p2/m2"]);
  });

  it("③ ratio 禁选:avg > 阈值×ratio 的端点沉到最后,永不探测", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    repo.setTtft("p2", "m2", 16001, 10); // 8000×2=16000 → 禁选
    // 其余无历史 → 全部待探测,禁选的 m2 垫底
    expect(orderOf(repo)).toEqual(["p1/m1", "p3/m3", "p4/m4", "p2/m2"]);
  });

  it("④ 无合格:待探测优先于超阈值,超阈值按 avg 升序", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    repo.setTtft("p1", "m1", 9000, 10);
    repo.setTtft("p2", "m2", 15000, 10);
    repo.setTtft("p3", "m3", 12000, 10);
    // 无合格:p4 无样本=待探测,先探;三个超阈值保持 due 原序(avg 升序仅在
    // 「连待探测都没有」时才接管,见 ④-b)。
    expect(orderOf(repo)).toEqual(["p4/m4", "p1/m1", "p2/m2", "p3/m3"]);
  });

  it("④-b 全部有样本且无合格、无待探测 → 非禁选集按 avg 最小", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    repo.setTtft("p1", "m1", 9000, 10);
    repo.setTtft("p2", "m2", 15000, 10);
    repo.setTtft("p3", "m3", 12000, 10);
    repo.setTtft("p4", "m4", 20000, 10);
    // 无合格、无样本、无待探测 → 非禁选集按 avg 升序:9000 → 12000 → 15000 → 20000。
    expect(orderOf(repo)).toEqual(["p1/m1", "p3/m3", "p2/m2", "p4/m4"]);
  });

  it("⑤ 无历史样本 → 全部待探测,等价于 due-first(不探测、不禁选)", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    const due = dueOrder(repo);
    expect(orderOf(repo)).toEqual(due);
    expect(orderOf(repo)).toEqual(["p1/m1", "p2/m2", "p3/m3", "p4/m4"]);
  });

  it("⑥-b 全被 ratio 禁选 → due-first 原序兜底(绝不无端点)", () => {
    const repo = makeRepo();
    repo.setSetting("fast.ttft_max_ms", "8000");
    repo.setSetting("fast.ttft_exclude_ratio", "2.0");
    repo.setTtft("p1", "m1", 99999, 10);
    repo.setTtft("p2", "m2", 99999, 10);
    repo.setTtft("p3", "m3", 99999, 10);
    repo.setTtft("p4", "m4", 99999, 10);
    expect(orderOf(repo)).toEqual(["p1/m1", "p2/m2", "p3/m3", "p4/m4"]);
  });
});

