/**
 * 用量统计的「每请求平均耗时」(`avg_latency_ms`,2026-12-17 用户要求
 * 「用量统计中添加模型的每请求耗时」)。
 *
 * 必须钉死的口径:
 * 1. 耗时**只来自网关行**(`stats_daily.latency_sum_ms`);外部表
 *    (`stats_external_daily`)没有耗时列,外部调用**不进分母** —— 否则同键
 *    混入的外部调用会把平均耗时拉低,读数撒谎。
 * 2. `avg = latencySum / latencyReq`,round 1 位;`latencyReq = 0`
 *    (序列只有外部行)→ null,**不写 0**(与比率字段同口径:没有样本显示
 *    「—」而不是 0ms)。
 * 3. 多行(不同天)按 (provider, model) 累加后再平均,不是逐行平均。
 * 4. 层级全覆盖:series / series.models / folded / providers /
 *    providers.models / folded,每层都带字段。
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

/** 网关 2 请求共 1000ms + 3 请求共 1500ms(不同天,同 provider/model)→ 平均 500ms。 */
const MULTI_GW = [
	gw({ day: "2026-12-13", requests: 2, latency_sum_ms: 1000 }),
	gw({ day: "2026-12-14", requests: 3, latency_sum_ms: 1500 }),
];

describe("getUsageHistory 每请求平均耗时 avg_latency_ms", () => {
	it("网关行:avg = latency_sum_ms / requests,多行按 (provider,model) 累加后再平均", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-12-14T16:00:00Z") + 60_000);
		try {
			const d = domainOf(MULTI_GW, []);
			const h = await d.methods.getUsageHistory("all", "day", "model", "all");
			expect(h.series).toHaveLength(1);
			expect(h.series[0].avg_latency_ms).toBe(500); // (1000+1500)/(2+3)
		} finally {
			vi.useRealTimers();
		}
	});

	it("网关 + 外部混合:外部调用不进分母,avg 仍按网关行算", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-12-14T16:00:00Z") + 60_000);
		try {
			// 同键的外部行 10 次调用:若混进分母,平均会被稀释成 1000/12 ≈ 83ms。
			const d = domainOf(
				[gw({ requests: 2, latency_sum_ms: 1000 })],
				[ext({ provider: "sensenova", model: "deepseek-flash", calls: 10 })],
			);
			const h = await d.methods.getUsageHistory("all", "day", "model", "all");
			expect(h.series).toHaveLength(1);
			expect(h.series[0].requests).toBe(12); // tokens/请求数仍含外部
			expect(h.series[0].avg_latency_ms).toBe(500); // 耗时只按网关 2 请求
		} finally {
			vi.useRealTimers();
		}
	});

	it("纯外部序列 → avg_latency_ms = null(不写 0)", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-12-14T16:00:00Z") + 60_000);
		try {
			const d = domainOf([], [ext({ calls: 7 })]);
			const h = await d.methods.getUsageHistory("all", "day", "model", "all");
			expect(h.series).toHaveLength(1);
			expect(h.series[0].avg_latency_ms).toBeNull();
		} finally {
			vi.useRealTimers();
		}
	});

	it("层级全覆盖:series / models / folded / providers / providers.models / folded 都带字段", async () => {
		vi.useFakeTimers();
		vi.setSystemTime(Date.parse("2026-12-14T16:00:00Z") + 60_000);
		try {
			// 12 个网关模型 → 前 10 成条、后 2 折进「其他」;6 个供应商 → 第 6 个折进「其他」。
			const gateway = Array.from({ length: 12 }, (_, i) =>
				gw({ provider: `prov${i % 6}`, model: `model-${i}`, requests: 1, latency_sum_ms: 300 + i }),
			);
			const d = domainOf(gateway, []);
			const h = await d.methods.getUsageHistory("all", "day", "model", "all");

			// head 序列 + 「其他」行。
			expect(h.series).toHaveLength(11);
			for (const s of h.series) {
				expect(s.avg_latency_ms).toBeTypeOf("number");
				for (const m of s.models) expect(m.avg_latency_ms).toBeTypeOf("number");
			}
			const other = h.series.find((s) => s.is_other)!;
			expect(other).toBeTruthy();
			expect(other.folded).toHaveLength(2);
			for (const f of other.folded!) {
				expect(f.avg_latency_ms).toBeTypeOf("number");
			}

			// 供应商:前 5 成条、第 6 个折进「其他」;每层都带字段。
			expect(h.providers).toHaveLength(6);
			for (const p of h.providers) {
				expect(p.avg_latency_ms).toBeTypeOf("number");
				for (const m of p.models) expect(m.avg_latency_ms).toBeTypeOf("number");
			}
			const pother = h.providers.find((p) => p.is_other)!;
			expect(pother).toBeTruthy();
			expect(pother.folded).toHaveLength(1);
			expect(pother.folded![0].avg_latency_ms).toBeTypeOf("number");
		} finally {
			vi.useRealTimers();
		}
	});
});
