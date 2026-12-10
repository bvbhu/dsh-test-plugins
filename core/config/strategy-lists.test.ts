/**
 * 两张策略清单必须一致 —— 用户 2026-12-10 报的 bug 就是它们漂了。
 *
 * 项目里有两套「调度策略机器键」：
 * - `core/scheduler/engine-constants.ts` 的 `STRATEGIES`：调度器实际认识的策略；
 * - `core/config/types.ts` 的 `SCHEDULER_STRATEGIES`：配置/面板写入时用来校验的集合。
 *
 * 面板保存逻辑模型走的是**后者**（`panel/models.ts` 从 `config/types.js` 引
 * `normalizeStrategy`）。task R 只把 `fast-due-first` 加进了前者，于是：
 * 用户在下拉里选中「首字优先」→ 保存时 `normalizeStrategy` 认不出 →
 * `DEFAULT_SCHEDULER_STRATEGY`（`random`）→ 库里落成 `random` → 页面显示「随机」。
 *
 * 这条测试把「漂移」变成红灯，而不是让用户去猜为什么策略没生效。
 */
import { describe, expect, it } from "vitest";

import { SCHEDULER_STRATEGIES, normalizeStrategy } from "./types.js";
import { STRATEGIES } from "../scheduler/engine-constants.js";

describe("策略清单一致性（config / scheduler）", () => {
  it("两套清单的机器键集合完全相同", () => {
    expect([...SCHEDULER_STRATEGIES].sort()).toEqual([...STRATEGIES].sort());
  });

  it("每个策略都能被配置侧 normalizeStrategy 原样接受（不回退）", () => {
    for (const key of SCHEDULER_STRATEGIES) {
      const { strategy, fellBack } = normalizeStrategy(key);
      expect(fellBack, `策略 ${key} 被当成未知值回退了`).toBe(false);
      expect(strategy).toBe(key);
    }
  });

  it("fast-due-first：机器键与中文别名都能归一，未知值才回退 random", () => {
    expect(normalizeStrategy("fast-due-first")).toEqual({ strategy: "fast-due-first", fellBack: false });
    expect(normalizeStrategy("首字优先")).toEqual({ strategy: "fast-due-first", fellBack: false });
    expect(normalizeStrategy("完全没这个策略")).toEqual({ strategy: "random", fellBack: true });
  });
});
