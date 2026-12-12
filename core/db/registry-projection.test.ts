/**
 * 逻辑模型策略投影的回归测试(2026-12-12)。
 *
 * ## 为什么有这个测试
 *
 * `registry-projection.ts` 的 `toLogicalModel` 曾写成
 * `row.strategy === "random" ? "random" : "due-first"` —— 除了 random,
 * 其余策略**全部被塌缩成 due-first**。后果:用户在面板把逻辑模型策略改成
 * 「平均使用(balanced)」,库里也确实落了 `balanced`,但装配层经快照拿到的
 * 却是 `due-first`,于是 `engine-planner` 的 TTFT 加权从未执行,用户看到
 * 「策略换了没效果」。
 *
 * 这条测试钉死两件事:
 *  1. 清单内的策略(含 balanced / least-busy / ordered-fallback)**原样穿过**投影;
 *  2. 清单外的值(历史脏值、已删除的 fast-due-first)回退 `due-first`。
 *
 * ⚠️ 回退值必须是 `due-first`(与调度器 DEFAULT_STRATEGY 一致),不是
 * `DEFAULT_SCHEDULER_STRATEGY`(`random`)—— 否则旧行会被静默改成随机。
 */
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { openDatabase, type AsOneDatabase } from "./database.js";
import { snapshotFromDb } from "./registry-projection.js";
import { SCHEDULER_STRATEGIES } from "../config/types.js";

let db: AsOneDatabase;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

/** 造一个带策略的逻辑模型行(成员列表用一条合法成员即可,本测试不关心成员)。 */
function insertLogical(name: string, strategy: string): void {
  db.logicalModel.insert({
    name,
    strategy,
    members: JSON.stringify([{ provider: "workbuddy", model: "gpt-4o" }]),
  });
}

describe("snapshotFromDb 逻辑模型策略投影", () => {
  it("清单内每个策略都原样保留(不再塌缩成 due-first)", () => {
    for (const strategy of SCHEDULER_STRATEGIES) {
      insertLogical(`lm-${strategy}`, strategy);
    }
    const { snapshot } = snapshotFromDb(db);
    for (const strategy of SCHEDULER_STRATEGIES) {
      const def = snapshot.logicalModels.get(`lm-${strategy}`);
      expect(def, `逻辑模型 lm-${strategy} 没进快照`).toBeDefined();
      expect(def!.strategy, `策略 ${strategy} 在投影里被改写了`).toBe(strategy);
    }
  });

  it("balanced / least-busy / ordered-fallback 各自存活(2026-12-12 修复点)", () => {
    // 这三个正是旧实现被压成 due-first 的受害者;单独断言便于定位回归。
    insertLogical("lm-balanced", "balanced");
    insertLogical("lm-least-busy", "least-busy");
    insertLogical("lm-ordered", "ordered-fallback");
    const { snapshot } = snapshotFromDb(db);
    expect(snapshot.logicalModels.get("lm-balanced")?.strategy).toBe("balanced");
    expect(snapshot.logicalModels.get("lm-least-busy")?.strategy).toBe("least-busy");
    expect(snapshot.logicalModels.get("lm-ordered")?.strategy).toBe("ordered-fallback");
  });

  it("清单外的策略回退 due-first(已删除的 fast-due-first / 脏值 / 空串)", () => {
    insertLogical("lm-removed", "fast-due-first");
    insertLogical("lm-garbage", "完全没这个策略");
    insertLogical("lm-empty", "");
    const { snapshot } = snapshotFromDb(db);
    // 回退 due-first,不是 random。
    expect(snapshot.logicalModels.get("lm-removed")?.strategy).toBe("due-first");
    expect(snapshot.logicalModels.get("lm-garbage")?.strategy).toBe("due-first");
    expect(snapshot.logicalModels.get("lm-empty")?.strategy).toBe("due-first");
  });

  it("random 仍保留 random(旧实现唯一支持的策略,不能回归)", () => {
    insertLogical("lm-random", "random");
    const { snapshot } = snapshotFromDb(db);
    expect(snapshot.logicalModels.get("lm-random")?.strategy).toBe("random");
  });
});
