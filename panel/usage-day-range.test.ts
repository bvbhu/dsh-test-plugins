/**
 * `getUsageHistory(range)` 的「今天 / 昨天」单日档（用户 2026-12-14 定案
 * 「用量统计页添加昨天和今天」）。
 *
 * 必须钉死的口径：
 * 1. `today` / `yesterday` 按**北京时间自然日**算（不是宿主本地时区 —— 跨时区
 *    一致地「翻页」；库里的 day 键是宿主本地日，本机 TZ=Asia/Shanghai 时一致）。
 * 2. 窗口 `from === to === 当天`，**不被 clampDay 拉宽** —— 昨天早于库首日就是
 *    空，不能变成 `[库首日, 昨天]`。
 * 3. `to` 取北京今天，**不是**库里最后有数据的那天（否则「今天没请求」会被
 *    画成上一次有数据那天，页面说谎）。
 * 4. 空表也能返回窗口（今天/昨天都是空）。
 * 5. 单日档按月粒度被强制降级成按天（后端兜底）。
 *
 * 用 `vi.setSystemTime` 固定「现在」的两个时刻（北京 00:00 前后）来钉翻页 ——
 * 不依赖运行机器的时区。
 */

import { describe, expect, it, vi } from "vitest";
import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";
import type { StatsDailyRow, StatsExternalRow } from "../core/db/types.js";

function ctxWith(gateway: StatsDailyRow[], external: StatsExternalRow[]): PanelContext {
	const fake = {
		db: {
			statsDaily: {
				range: (from: string, to: string) => gateway.filter((r) => r.day >= from && r.day <= to),
			},
			statsExternalDaily: {
				range: (from: string, to: string) => external.filter((r) => r.day >= from && r.day <= to),
			},
			logicalModel: { get: () => undefined },
			// getUsageHistory 读取侧归并要读 external_usage.provider_renames(缺键 = 用内置表)。
			setting: { get: () => undefined },
		},
	};
	return fake as unknown as PanelContext;
}

function domainOf(gateway: StatsDailyRow[], external: StatsExternalRow[]) {
	return createOverviewDomain(ctxWith(gateway, external), { realModelMap: () => new Map() });
}

function gw(over: Partial<StatsDailyRow>): StatsDailyRow {
	return {
		day: "2026-12-14",
		logical_model: null,
		provider: "sensenova",
		model: "deepseek-flash",
		requests: 1,
		fails: 0,
		prompt_tokens: 100,
		cached_tokens: 80,
		completion_tokens: 10,
		latency_sum_ms: 500,
		ttft_sum_ms: 100,
		ttft_requests: 1,
		...over,
	};
}

function ext(over: Partial<StatsExternalRow>): StatsExternalRow {
	return {
		day: "2026-12-14",
		provider: "yn",
		model: "deepseek-v4.1-flash",
		calls: 1,
		prompt_tokens: 100,
		cached_tokens: 80,
		completion_tokens: 10,
		last_seen: 1_000,
		...over,
	};
}

/**
 * 北京 2026-12-15 00:00 的 epoch ms = 2026-12-14T16:00:00Z。
 * 用它前后各一小时做「北京翻页」边界（UTC 还是 14 日，北京已到 15 日）。
 */
const BEIJING_MIDNIGHT_MS = Date.parse("2026-12-14T16:00:00Z");

describe("getUsageHistory 单日档 today / yesterday", () => {
	it("北京 00:00 刚过：today=15 号、yesterday=14 号（UTC 仍停在 14 号也必须翻页）", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 60_000);
		try {
			const d = domainOf(
				[gw({ day: "2026-12-14", prompt_tokens: 10, completion_tokens: 0 })],
				[],
			);
			const today = await d.methods.getUsageHistory("today", "day", "model", "all");
			expect(today.from).toBe("2026-12-15");
			expect(today.to).toBe("2026-12-15");
			// 15 号没有行 → 空窗，而不是回落成 14 号。
			expect(today.totals.tokens).toBe(0);

			const yesterday = await d.methods.getUsageHistory("yesterday", "day", "model", "all");
			expect(yesterday.from).toBe("2026-12-14");
			expect(yesterday.to).toBe("2026-12-14");
			expect(yesterday.totals.tokens).toBe(10);
		} finally {
			vi.useRealTimers();
		}
	});

	it("北京 00:00 前一小时（UTC 14 日 15 点）：today 仍是 14 号", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS - 3_600_000);
		try {
			const d = domainOf(
				[gw({ day: "2026-12-14", prompt_tokens: 10, completion_tokens: 0 })],
				[],
			);
			const today = await d.methods.getUsageHistory("today", "day", "model", "all");
			expect(today.from).toBe("2026-12-14");
			expect(today.to).toBe("2026-12-14");
			expect(today.totals.tokens).toBe(10);
		} finally {
			vi.useRealTimers();
		}
	});

	it("today 只含当天行；昨天的行不串进来", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000); // 北京 15 号 01:00
		try {
			const d = domainOf(
				[
					gw({ day: "2026-12-13", prompt_tokens: 1_000, completion_tokens: 0 }),
					gw({ day: "2026-12-14", prompt_tokens: 500, completion_tokens: 0 }),
					gw({ day: "2026-12-15", prompt_tokens: 7, completion_tokens: 0 }),
				],
				[ext({ day: "2026-12-15", prompt_tokens: 3, completion_tokens: 0 })],
			);
			const today = await d.methods.getUsageHistory("today", "day", "model", "all");
			expect(today.from).toBe("2026-12-15");
			expect(today.to).toBe("2026-12-15");
			expect(today.totals.tokens).toBe(10); // 网关 7 + 网关外 3
			expect(today.axis).toEqual(["2026-12-15"]);

			const y = await d.methods.getUsageHistory("yesterday", "day", "model", "all");
			expect(y.from).toBe("2026-12-14");
			expect(y.to).toBe("2026-12-14");
			expect(y.totals.tokens).toBe(500);
			expect(y.axis).toEqual(["2026-12-14"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("昨天早于库首日 → 空，不被 clampDay 拉宽成 [库首日, 昨天]", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000);
		try {
			// 库里只有今天的数据，昨天没有任何行。
			const d = domainOf([gw({ day: "2026-12-15", prompt_tokens: 7, completion_tokens: 0 })], []);
			const y = await d.methods.getUsageHistory("yesterday", "day", "model", "all");
			expect(y.from).toBe("2026-12-14");
			expect(y.to).toBe("2026-12-14");
			expect(y.totals.tokens).toBe(0);
			expect(y.axis).toEqual(["2026-12-14"]);
			expect(y.series).toEqual([]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("今天没有请求 → to 仍是北京今天（不回落成库里有数据的最后一天）", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000); // 15 号 01:00
		try {
			// 库里有数据的最后一天是 12 号（比「今天」早三天）。
			const d = domainOf([gw({ day: "2026-12-13", prompt_tokens: 10, completion_tokens: 0 })], []);
			const today = await d.methods.getUsageHistory("today", "day", "model", "all");
			expect(today.from).toBe("2026-12-15");
			expect(today.to).toBe("2026-12-15");
			expect(today.last_day).toBe("2026-12-13");
			expect(today.totals.tokens).toBe(0);
		} finally {
			vi.useRealTimers();
		}
	});

	it("空表也返回窗口（今天/昨天都是空）", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000);
		try {
			const d = domainOf([], []);
			const today = await d.methods.getUsageHistory("today", "day", "model", "all");
			expect(today.from).toBe("2026-12-15");
			expect(today.to).toBe("2026-12-15");
			expect(today.last_day).toBeNull();
			expect(today.axis).toEqual(["2026-12-15"]);
			expect(today.totals.tokens).toBe(0);

			const y = await d.methods.getUsageHistory("yesterday", "day", "model", "all");
			expect(y.from).toBe("2026-12-14");
			expect(y.to).toBe("2026-12-14");
			expect(y.axis).toEqual(["2026-12-14"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("单日档按月粒度 → 强制降级为按天（轴键是日期不是月份）", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000);
		try {
			const d = domainOf([gw({ day: "2026-12-15", prompt_tokens: 7, completion_tokens: 0 })], []);
			const today = await d.methods.getUsageHistory("today", "month", "model", "all");
			expect(today.axis).toEqual(["2026-12-15"]);
			// 非单日档仍按月份聚合（回归保护）。
			const all = await d.methods.getUsageHistory("all", "month", "model", "all");
			expect(all.axis).toEqual(["2026-12"]);
		} finally {
			vi.useRealTimers();
		}
	});

	it("白名单放行 today / yesterday，非法档仍回 all", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(BEIJING_MIDNIGHT_MS + 3_600_000);
		try {
			const d = domainOf([gw({ day: "2026-12-15", prompt_tokens: 7, completion_tokens: 0 })], []);
			// 非法输入的运行时行为（TS 类型外）：一律回落 all。
			const junk = await d.methods.getUsageHistory("nonsense" as never, "day", "model", "all");
			expect(junk.range).toBe("all");
			const valid = await d.methods.getUsageHistory("yesterday", "day", "model", "all");
			expect(valid.range).toBe("yesterday");
		} finally {
			vi.useRealTimers();
		}
	});
});
