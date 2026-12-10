/**
 * 总览页 TTFT 分级开关接线回归（lead 2026-12-11 指派：panel-ui/api.ts 已调
 * `ttftOffState` / `setTtftOffManual`，面板数据层此前没有这两个方法，dispatch
 * 落到 default 显示「未知面板方法」，开关点不动）。
 *
 * 钉住：
 * 1. 两个方法在 OverviewDomain 上存在且 setTtftOffManual 成功后 invalidate。
 * 2. dispatchPanel 的两个 case 透传参数——尤其 `null` 不能被当成 `false`。
 * 3. ttftOffState() 在 06:37（窗外、未手动）返回 source=auto_day。
 * 4. RecentRequest 的 origin/purpose/agent/conversation/purpose_source 从账本
 *    行 → toRecentRequests 确实带出来。
 */
import { describe, expect, it, vi } from "vitest";

import { dispatchPanel } from "./panel.js";
import { createOverviewDomain } from "./overview.js";
import { InMemoryRepo, Scheduler } from "@as-one/core/src/scheduler/engine.js";
import type { PanelContext } from "./context.js";

const deps = { realModelMap: () => new Map() };

function ctxWith(scheduler: unknown, recentRows: unknown[]): PanelContext {
	return {
		db: {
			setting: { entries: () => [], get: () => undefined, set: () => undefined },
			botSetting: { entries: () => [], get: () => undefined, set: () => undefined },
		},
		keyProvider: { getKey: () => "sk-test" },
		scheduler: scheduler as unknown as PanelContext["scheduler"],
		syncRegistry: () => undefined,
		ledger: { recentRows: () => recentRows },
	} as unknown as PanelContext;
}

describe("TTFT 分级面板接线", () => {
	it("setTtftOffManual(true/false/null) 都转发并 invalidate;null 不当 false", async () => {
		const invalidate = vi.fn();
		const setTtftOffManual = vi.fn((value: boolean | null) => undefined);
		const ctx = ctxWith({ invalidate, setTtftOffManual, ttftOffState: () => ({ effective_off: false, source: "auto_day" }) }, []);
		const dom = createOverviewDomain(ctx, deps);

		const off = await dom.methods.setTtftOffManual(true);
		const on = await dom.methods.setTtftOffManual(false);
		const cancel = await dom.methods.setTtftOffManual(null);

		expect(off.ok).toBe(true);
		expect(on.ok).toBe(true);
		expect(cancel.ok).toBe(true);
		expect(setTtftOffManual.mock.calls).toEqual([[true], [false], [null]]);
		expect(invalidate).toHaveBeenCalledTimes(3);
	});

	it("dispatchPanel 两个 case 到位；setTtftOffManual(null) 走 null", async () => {
		const seen: Array<boolean | null> = [];
		const panel = {
			ttftOffState: async () => ({ off: true, source: "manual" }),
			setTtftOffManual: async (value: boolean | null) => {
				seen.push(value);
				return { ok: true, message: "ok" };
			},
		};
		const state = await dispatchPanel(panel as unknown as Parameters<typeof dispatchPanel>[0], "ttftOffState", []);
		const result = await dispatchPanel(panel as unknown as Parameters<typeof dispatchPanel>[0], "setTtftOffManual", [null]);
		expect(state).toEqual({ off: true, source: "manual" });
		expect(result).toEqual({ ok: true, message: "ok" });
		expect(seen).toEqual([null]);
	});

	it("06:37（窗外、未手动）→ source=auto_day", () => {
		const sched = new Scheduler(new InMemoryRepo(), {
			clockDate: () => new Date("2026-12-11T06:37:00+08:00"),
		});
		expect(sched.ttftOffState()).toEqual({ effective_off: false, source: "auto_day" });
	});

	it("RecentRequest 五字段从账本行透传到 getRecentRequests", async () => {
		const row = {
			lease: { seq: 7, convNo: "c1", realModelId: "p/m", logicalModel: "lm", endpointId: "e", stream: true },
			ok: true,
			latencyMs: 100,
			origin: "bill",
			purpose: "compaction",
			agent: "dsh",
			conversation: "sess-1",
			purposeSource: "header",
		};
		const dom = createOverviewDomain(ctxWith({ invalidate: () => undefined }, [row]), deps);
		const rows = await dom.methods.getRecentRequests(10);
		expect(rows[0]?.origin).toBe("bill");
		expect(rows[0]?.purpose).toBe("compaction");
		expect(rows[0]?.agent).toBe("dsh");
		expect(rows[0]?.conversation).toBe("sess-1");
		expect(rows[0]?.purpose_source).toBe("header");
	});
});
