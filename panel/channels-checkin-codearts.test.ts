/**
 * CodeArts 签到 already 分支的时间落库（2026-12-02 daily-banwatch 根因修复）。
 *
 * 根因：面板 already 分支把 `claimedAtMs` 无条件传成**点击时刻**，
 * store 层再按「改写后 claimed + 24h」推到期 → 到期整体后移。
 * 修复后：already=今日已签 → store 保留既有 claimed/expire，只刷新 credit/day。
 *
 * 这里走**真实装配**（createChannelsDomain → checkinClaim → checkinClaimOne →
 * markCodeartsCheckin），只 mock 上游 `codeartsIdeCheckin` 与 db/vault。
 */
import { describe, expect, it, vi } from "vitest";
import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

vi.mock("@as-one/core/src/connectors/codearts-ide.js", () => ({
	CODEARTS_IDE_CONFLICT_CODE: 40001,
	codeartsIdeCheckin: vi.fn(async () => ({
		ok: false,
		code: 40001,
		already: true,
		credit: 100,
		expireAt: null, // 上游没给绝对值：旧代码会按「点击时刻 + 24h」推
		message: "今日已签(上游回报并发冲突/重复领取)",
	})),
}));

// 真实领取时刻（早上签到）与到期时刻；面板点击时刻比它晚。
const CLAIMED_AT_MS = 1_795_391_581_431;
const EXPIRE_AT_MS = CLAIMED_AT_MS + 86_400_000;

function makeCtx(existingCheckin: Record<string, unknown> | null): {
	ctx: PanelContext;
	stored: () => Record<string, unknown> | null;
} {
	let raw: Record<string, unknown> = {
		accessKey: "ak",
		secretKey: "sk",
		...(existingCheckin ? { checkin: existingCheckin } : {}),
	};
	const ctx = {
		db: {
			credential: {
				get: () => ({ provider: "codearts", username: "u", raw_json: JSON.stringify(raw) }),
				update: (row: { raw_json: string }) => {
					raw = JSON.parse(row.raw_json) as Record<string, unknown>;
				},
			},
			setting: { get: () => null },
		},
		registry: {
			getProvider: () => ({ protocol: "codearts", baseUrl: null }),
			// 2026-12-02:签到要读账号启用状态(停用账号不进批量签到),这里给「查不到配置」。
			getAccount: () => null,
			// 签到前刷新闸门（m16921）会按 provider 调 autoRefreshTick；这里没有可刷新账号。
			listProviders: () => [],
		},
		vault: {
			list: async () => [{ provider: "codearts", username: "u", raw }],
			secret: async () => "sk",
		},
	} as unknown as PanelContext;
	return { ctx, stored: () => raw };
}

function makeDomain(ctx: PanelContext) {
	return createChannelsDomain(ctx, {
		realModelMap: () => new Map(),
		modelViewOf: () => undefined,
		stripMemberFromLogicalModels: () => 0,
	});
}

describe("CodeArts already 分支不移动领取/到期时刻", () => {
	it("同日 already → claimed_at_ms / expire_at_ms 保持不变（只刷新 credit/day）", async () => {
		const { ctx, stored } = makeCtx({
			claimed_at_ms: CLAIMED_AT_MS,
			expire_at_ms: EXPIRE_AT_MS,
			credit: 100,
			// 与 store 口径一致：按「今天」写 day（生产里记录就是当天签到的）
			day: new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" }),
		});
		const domain = makeDomain(ctx);
		const res = await domain.methods.checkinClaim("codearts", true);
		expect(res.ok).toBe(true);
		const accounts = (res.accounts ?? []) as unknown as Array<Record<string, unknown>>;
		const row = accounts[0];
		expect(row?.["status"]).toBe("already");
		const checkin = (stored()?.["checkin"] ?? {}) as Record<string, unknown>;
		expect(checkin["claimed_at_ms"]).toBe(CLAIMED_AT_MS); // 不是点击时刻
		expect(checkin["expire_at_ms"]).toBe(EXPIRE_AT_MS); // 不是点击时刻 + 24h
	});

	it("claimed（真领取）→ 领取时刻 = 本次领取时刻（回归：不误冻）", async () => {
		const { ctx, stored } = makeCtx(null);
		const domain = makeDomain(ctx);
		// 覆盖 mock：真领取成功
		const { codeartsIdeCheckin } = await import("@as-one/core/src/connectors/codearts-ide.js");
		(codeartsIdeCheckin as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			ok: true,
			code: 0,
			already: false,
			credit: 100,
			expireAt: null,
			message: "领取成功",
		});
		const res = await domain.methods.checkinClaim("codearts", true);
		expect(res.ok).toBe(true);
		const checkin = (stored()?.["checkin"] ?? {}) as Record<string, unknown>;
		expect(Number(checkin["claimed_at_ms"])).toBeGreaterThan(0);
		expect(Number(checkin["expire_at_ms"])).toBe(Number(checkin["claimed_at_ms"]) + 86_400_000);
	});
});

// ── 落库失败不能静默（2026-12-05 用户定案）──────────────────────────────
//
// 背景：旧实现落库失败只 `console.error` 一行，面板上完全看不出来。后果是额度探针
// 读不到真实领取时刻，只能从**查询时刻**粗估 24h 积分到期，误差可达一天，而用户
// 毫无线索。
//
// 关键语义（别改坏）：积分**已经真实到账**，所以 `status` 必须保持 claimed/already，
// 绝不能因为「记账坏了」就把成功签到判成 failed —— 那会让用户去重试一件已完成的事。
// 只把原因挂到 `persist_warning` 上，由汇总文案提示。
describe("CodeArts 签到落库失败要可见", () => {
	it("落库抛错 → status 仍是 claimed，且带 persist_warning（积分已到账不能判失败）", async () => {
		let credentialsBroken = false;
		const ctx = {
			db: {
				credential: {
					get: () => ({ provider: "codearts", username: "u", raw_json: JSON.stringify({ accessKey: "ak", secretKey: "sk" }) }),
					// 模拟写库抛错（磁盘满 / 库锁 / schema 漂移）
					update: () => {
						credentialsBroken = true;
						throw new Error("database is locked");
					},
				},
				setting: { get: () => null },
			},
			registry: {
				getProvider: () => ({ protocol: "codearts", baseUrl: null }),
				getAccount: () => null,
				listProviders: () => [],
			},
			vault: {
				list: async () => [
					{ provider: "codearts", username: "u", raw: { accessKey: "ak", secretKey: "sk" } },
				],
				secret: async () => "sk",
			},
		} as unknown as PanelContext;

		const domain = makeDomain(ctx);
		const { codeartsIdeCheckin } = await import("@as-one/core/src/connectors/codearts-ide.js");
		(codeartsIdeCheckin as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			ok: true,
			code: 0,
			already: false,
			credit: 100,
			expireAt: null,
			message: "领取成功",
		});

		// console.error 会打一行（保留现场），这里静音避免污染测试输出。
		const spy = vi.spyOn(console, "error").mockImplementation(() => {});
		try {
			const res = await domain.methods.checkinClaim("codearts", true);
			const row = ((res.accounts ?? []) as unknown as Array<Record<string, unknown>>)[0];
			expect(credentialsBroken).toBe(true);
			// 核心断言 1：签到本身算成功（积分确实领到了）
			expect(row?.["status"]).toBe("claimed");
			expect(row?.["credit"]).toBe(100);
			// 核心断言 2：记账坏了必须暴露出来
			expect(String(row?.["persist_warning"] ?? "")).toContain("database is locked");
			// 核心断言 3：现场仍然要留日志
			expect(spy).toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	it("落库成功 → 不带 persist_warning（不能误报）", async () => {
		const { ctx } = makeCtx(null);
		const domain = makeDomain(ctx);
		const { codeartsIdeCheckin } = await import("@as-one/core/src/connectors/codearts-ide.js");
		(codeartsIdeCheckin as ReturnType<typeof vi.fn>).mockResolvedValueOnce({
			ok: true,
			code: 0,
			already: false,
			credit: 100,
			expireAt: null,
			message: "领取成功",
		});
		const res = await domain.methods.checkinClaim("codearts", true);
		const row = ((res.accounts ?? []) as unknown as Array<Record<string, unknown>>)[0];
		expect(row?.["status"]).toBe("claimed");
		expect("persist_warning" in (row ?? {})).toBe(false);
	});
});
