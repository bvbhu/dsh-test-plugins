/**
 * `getUsageHistory` 读取侧供应商归并单测 —— 与写入侧**同一张表**
 * (`core/usage/rename.ts` 的 `EXTERNAL_PROVIDER_RENAMES` +
 * `external_usage.provider_renames` 设置覆盖)。
 *
 * 钉死的口径(2026-12-19 用户定案:trae 与 trae-cn 合并):
 * 1. 库里历史外部行(写入侧归并生效前落库的 `trae-cn`)不改数据,读取侧归并后
 *    与 `trae` 并成一行 —— 不 UPDATE 库;
 * 2. tokens/calls 是两行之和;
 * 3. 设置覆盖优先于内置表;
 * 4. 外部 `trae` 与网关 `trae` 合并后仍是同一 provider 行。
 */

import { describe, expect, it } from "vitest";
import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";
import type { StatsDailyRow, StatsExternalRow } from "../core/db/types.js";

/** setting 表假实现:key → v;未登记键返回 undefined(= 没配)。 */
function settingFake(map: Record<string, string>) {
	return {
		get: (key: string) => (key in map ? { k: key, v: map[key] } : undefined),
	};
}

function ctxWith(
	gateway: StatsDailyRow[],
	external: StatsExternalRow[],
	settings: Record<string, string> = {},
): PanelContext {
	const fake = {
		db: {
			statsDaily: {
				range: (from: string, to: string) => gateway.filter((r) => r.day >= from && r.day <= to),
			},
			statsExternalDaily: {
				range: (from: string, to: string) => external.filter((r) => r.day >= from && r.day <= to),
			},
			logicalModel: { get: () => undefined },
			setting: settingFake(settings),
		},
	};
	return fake as unknown as PanelContext;
}

function domainOf(
	gateway: StatsDailyRow[],
	external: StatsExternalRow[],
	settings: Record<string, string> = {},
) {
	return createOverviewDomain(ctxWith(gateway, external, settings), {
		realModelMap: () => new Map(),
	});
}

function gw(over: Partial<StatsDailyRow>): StatsDailyRow {
	return {
		day: "2026-12-19",
		logical_model: null,
		provider: "trae",
		model: "deepseek-v4.1-flash",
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
		day: "2026-12-19",
		provider: "trae",
		model: "deepseek-v4.1-flash",
		calls: 1,
		prompt_tokens: 100,
		cached_tokens: 80,
		completion_tokens: 10,
		last_seen: 1_000,
		...over,
	};
}

describe("getUsageHistory 读取侧供应商归并(trae-cn → trae)", () => {
	it("外部表同时有 trae 与 trae-cn → 只剩一个 trae 行,数值是两者之和", async () => {
		const d = domainOf([], [
			ext({ provider: "trae", calls: 138, prompt_tokens: 20_783_130, completion_tokens: 0 }),
			ext({ provider: "trae-cn", calls: 2915, prompt_tokens: 528_772_291, completion_tokens: 1_000_000 }),
		]);
		const out = await d.methods.getUsageHistory("all", "day", "model", "external");
		// 两个原始行 → 一条归并后的 trae 行
		expect(out.series).toHaveLength(1);
		expect(out.series[0]).toMatchObject({
			key: "trae/deepseek-v4.1-flash",
			tokens: 20_783_130 + 528_772_291 + 1_000_000,
			requests: 138 + 2915,
		});
		expect(out.providers.map((p) => p.provider)).toEqual(["trae"]);
		expect(out.totals).toMatchObject({
			tokens: 20_783_130 + 528_772_291 + 1_000_000,
			requests: 138 + 2915,
			prompt_tokens: 20_783_130 + 528_772_291,
		});
	});

	it("设置覆盖 {\"trae-cn\":\"my-trae\"} 时按覆盖走(内置表被打底)", async () => {
		const d = domainOf(
			[],
			[ext({ provider: "trae-cn", calls: 5, prompt_tokens: 50, completion_tokens: 5 })],
			{ "external_usage.provider_renames": '{"trae-cn":"my-trae"}' },
		);
		const out = await d.methods.getUsageHistory("all", "day", "model", "external");
		expect(out.series.map((s) => s.key)).toEqual(["my-trae/deepseek-v4.1-flash"]);
		expect(out.providers.map((p) => p.provider)).toEqual(["my-trae"]);
	});

	it("外部 trae 与网关 trae 合并后仍是同一 provider 行", async () => {
		const d = domainOf(
			[gw({ requests: 3, prompt_tokens: 100, completion_tokens: 10 })],
			[ext({ calls: 7, prompt_tokens: 50, completion_tokens: 5 })],
		);
		const out = await d.methods.getUsageHistory("all", "day", "model", "all");
		// 两张表同 provider → 一条 series、一条 provider 榜
		expect(out.series).toHaveLength(1);
		expect(out.series[0]).toMatchObject({ key: "trae/deepseek-v4.1-flash", tokens: 165, requests: 10 });
		expect(out.providers).toHaveLength(1);
		expect(out.providers[0]).toMatchObject({ provider: "trae", tokens: 165, requests: 10 });
	});

	it("归并表未登记的名字原样保留(不误伤其它供应商)", async () => {
		const d = domainOf([], [ext({ provider: "some-other", calls: 1, prompt_tokens: 10, completion_tokens: 1 })]);
		const out = await d.methods.getUsageHistory("all", "day", "model", "external");
		expect(out.series.map((s) => s.key)).toEqual(["some-other/deepseek-v4.1-flash"]);
	});

	it("坏 JSON 设置 → 回退内置表(不崩、不误归并)", async () => {
		const d = domainOf(
			[],
			[ext({ provider: "trae-cn", calls: 1, prompt_tokens: 10, completion_tokens: 1 })],
			{ "external_usage.provider_renames": "{not-json" },
		);
		const out = await d.methods.getUsageHistory("all", "day", "model", "external");
		expect(out.series.map((s) => s.key)).toEqual(["trae/deepseek-v4.1-flash"]);
	});
});
