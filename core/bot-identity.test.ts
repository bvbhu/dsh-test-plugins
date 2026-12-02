import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import {
	IdentityNoFriendError,
	IdentityStore,
	canRetryIdentity,
	IDENTITY_TTL_MS,
	IDENTITY_UNKNOWN_RETRY_MS,
	isIdentityUsable,
	targetLabelOf,
	type IdentityRowLike,
} from "./bot-identity.js";

/** 假 fetchInfo：记录调用次数，按 kind 返回昵称；可切换为抛错。 */
function fakeFetchInfo(opts: { nickname?: string; fail?: boolean } = {}) {
	const calls: Array<{ kind: string; openid: string }> = [];
	const fetchInfo = async (kind: "private" | "group", openid: string) => {
		calls.push({ kind, openid });
		if (opts.fail) throw new Error("network down");
		return { nickname: opts.nickname ?? "昵称A", avatar: null, allowProactiveMsg: null };
	};
	return { fetchInfo, calls };
}

function storeOf(db: AsOneDatabase, fetchInfo: ReturnType<typeof fakeFetchInfo>["fetchInfo"]) {
	return new IdentityStore({
		db,
		fetchInfo,
		tokenProvider: async () => "token-x",
		logger: { warn: () => {}, info: () => {} },
	});
}

/** 造一行 ok 记录。 */
function rowOf(
	over: Partial<IdentityRowLike> = {},
): IdentityRowLike {
	return {
		kind: "private",
		openid: "OPENID-1234567890",
		nickname: null,
		avatar: null,
		allow_proactive_msg: null,
		state: "ok",
		source: "event",
		updated_at: Date.now(),
		...over,
	};
}

describe("bot-identity 纯函数", () => {
	it("TTL 判断：ok 7 天内可用；超 7 天要回查", () => {
		const fresh = rowOf({ updated_at: Date.now() });
		const stale = rowOf({ updated_at: Date.now() - IDENTITY_TTL_MS - 1 });
		expect(isIdentityUsable(fresh)).toBe(true);
		expect(isIdentityUsable(stale)).toBe(false);
	});

	it("TTL 判断：非 ok 一律不可用（no_friend / unknown）", () => {
		expect(isIdentityUsable(rowOf({ state: "no_friend" }))).toBe(false);
		expect(isIdentityUsable(rowOf({ state: "unknown" }))).toBe(false);
		expect(isIdentityUsable(undefined)).toBe(false);
	});

	it("重试闸：unknown 满 30 分钟才重试；no_friend 永久不重试", () => {
		const unknownFresh = rowOf({ state: "unknown", updated_at: Date.now() });
		const unknownOld = rowOf({ state: "unknown", updated_at: Date.now() - IDENTITY_UNKNOWN_RETRY_MS - 1 });
		const noFriend = rowOf({ state: "no_friend" });
		expect(canRetryIdentity(unknownFresh)).toBe(false);
		expect(canRetryIdentity(unknownOld)).toBe(true);
		expect(canRetryIdentity(noFriend)).toBe(false);
		expect(canRetryIdentity(rowOf({ state: "ok" }))).toBe(false);
		expect(canRetryIdentity(undefined)).toBe(true);
	});

	it("target_label 五种情形（用户 2026-12-03 m18599 修订：第5情形不再占位）", () => {
		// 1) 私聊有昵称 → 昵称
		expect(targetLabelOf(rowOf({ kind: "private", nickname: "小明" }))).toBe("小明");
		// 2) 私聊无名 → 好友 后6位
		expect(targetLabelOf(rowOf({ kind: "private", nickname: null }))).toBe("好友 567890");
		// 3) 群有群名 → 群名
		expect(targetLabelOf(rowOf({ kind: "group", nickname: "测试群" }))).toBe("测试群");
		// 4) 群无名 → 群 后6位
		expect(targetLabelOf(rowOf({ kind: "group", nickname: null }))).toBe("群 567890");
		// 5) 完全没行 → 空串（前端显示「—」；占位符没信息，用户明确否掉）
		expect(targetLabelOf(undefined)).toBe("");
		// 6) 有行但 openid 空（不该发生）→ 空串，不截占位
		expect(targetLabelOf(rowOf({ kind: "private", openid: "", nickname: null }))).toBe("");
	});
});

describe("IdentityStore", () => {
	it("registerInbound：ok 新鲜行直接跳过，不打网络", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ nickname: "小明" }));
			const { fetchInfo, calls } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 10));
			expect(calls).toHaveLength(0);
			db.close();
		} finally {
			// 清理临时目录略（同其它 core 测试风格，目录留在 tmpdir）
		}
	});

	it("registerInbound：no_friend 永久不再自动重试", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ state: "no_friend", nickname: null, updated_at: 0 }));
			const { fetchInfo, calls } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 10));
			expect(calls).toHaveLength(0);
			db.close();
		} finally {
		}
	});

	it("registerInbound：unknown 未到 30 分钟跳过；满 30 分钟回查成功落 ok", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ state: "unknown", updated_at: Date.now() - 60_000 }));
			const { fetchInfo, calls } = fakeFetchInfo({ nickname: "新昵称" });
			const store = storeOf(db, fetchInfo);
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 10));
			expect(calls).toHaveLength(0); // 未到 30 分钟

			db.botIdentity.set(rowOf({ state: "unknown", updated_at: Date.now() - IDENTITY_UNKNOWN_RETRY_MS - 1 }));
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 10));
			expect(calls).toHaveLength(1);
			expect(db.botIdentity.get("private", "OPENID-1234567890")?.state).toBe("ok");
			expect(db.botIdentity.get("private", "OPENID-1234567890")?.nickname).toBe("新昵称");
			db.close();
		} finally {
		}
	});

	it("单飞去重：同 openid 并发 registerInbound 只打一次网络", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			const { fetchInfo, calls } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			// 无行 → 两条入站并发触发（同一 route）
			store.registerInbound("private", "OPENID-1234567890");
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 20));
			expect(calls).toHaveLength(1);
			db.close();
		} finally {
		}
	});

	it("refreshAll：强制回查全表（忽略 TTL），汇总 ok/refreshed/failed", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ kind: "private", openid: "OPENID-A", nickname: null }));
			db.botIdentity.set(rowOf({ kind: "group", openid: "OPENID-B", nickname: null }));
			const { fetchInfo } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			const summary = await store.refreshAll();
			expect(summary).toEqual({ ok: true, refreshed: 2, failed: 0 });
			expect(db.botIdentity.get("private", "OPENID-A")?.state).toBe("ok");
			expect(db.botIdentity.get("group", "OPENID-B")?.state).toBe("ok");
			expect(db.botIdentity.get("group", "OPENID-B")?.source).toBe("api");
			db.close();
		} finally {
		}
	});

	it("refreshAll：no_friend 也重试一次（面板「刷新昵称」语义）", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ state: "no_friend", nickname: null }));
			const { fetchInfo } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			const summary = await store.refreshAll();
			expect(summary.refreshed).toBe(1);
			expect(db.botIdentity.get("private", "OPENID-1234567890")?.state).toBe("ok");
			db.close();
		} finally {
		}
	});

	it("refreshAll：knownOpenids 表里没有的也登记并查询（用户 m18681 反馈刷新 0 个）", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			// 表空——模拟主人/通知目标从未入站过
			const { fetchInfo } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			const summary = await store.refreshAll([
				{ kind: "private", openid: "OWNER-123456" },
				{ kind: "group", openid: "GROUP-789012" },
			]);
			expect(summary).toEqual({ ok: true, refreshed: 2, failed: 0 });
			expect(db.botIdentity.get("private", "OWNER-123456")?.state).toBe("ok");
			expect(db.botIdentity.get("group", "GROUP-789012")?.state).toBe("ok");
			db.close();
		} finally {
		}
	});

	it("fetchInfo 抛 40184001 → state=no_friend（永久不自动重试）", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			const fetchInfo = async () => {
				throw new IdentityNoFriendError("对方不是机器人好友");
			};
			const store = storeOf(db, fetchInfo);
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 10));
			const row = db.botIdentity.get("private", "OPENID-1234567890");
			expect(row?.state).toBe("no_friend");
			expect(canRetryIdentity(row)).toBe(false);
			db.close();
		} finally {
		}
	});

	it("fetchInfo 普通失败 → state=unknown + warn 只一次；30 分钟后可再试", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			const warns: string[] = [];
			const fetchInfo = async () => {
				throw new Error("network down");
			};
			const store = new IdentityStore({
				db,
				fetchInfo,
				tokenProvider: async () => "token-x",
				logger: { warn: (m) => warns.push(m) },
			});
			store.registerInbound("private", "OPENID-1234567890");
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 20));
			expect(db.botIdentity.get("private", "OPENID-1234567890")?.state).toBe("unknown");
			expect(warns.filter((w) => w.includes("回查失败"))).toHaveLength(1);

			// 满 30 分钟 → 再登记一次真的重试（失败再来一次，但 warn 仍只一次）
			db.botIdentity.set(rowOf({ state: "unknown", updated_at: Date.now() - IDENTITY_UNKNOWN_RETRY_MS - 1 }));
			store.registerInbound("private", "OPENID-1234567890");
			await new Promise((r) => setTimeout(r, 20));
			expect(warns.filter((w) => w.includes("回查失败"))).toHaveLength(1);
			db.close();
		} finally {
		}
	});

	it("refreshAll：部分失败汇总 failed>0、ok=false（错误原文只在 warn）", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			db.botIdentity.set(rowOf({ kind: "private", openid: "OPENID-A", nickname: null }));
			db.botIdentity.set(rowOf({ kind: "private", openid: "OPENID-B", nickname: null }));
			const { fetchInfo } = fakeFetchInfo();
			const store = storeOf(db, fetchInfo);
			// 只让第一个成功：第二次抛错（fetchInfo 依据 openid 切换）
			const failing = async (kind: "private" | "group", openid: string) => {
				if (openid === "OPENID-B") throw new Error("boom");
				return { nickname: "A昵称", avatar: null, allowProactiveMsg: null };
			};
			const store2 = new IdentityStore({
				db,
				fetchInfo: failing,
				tokenProvider: async () => "token-x",
				logger: { warn: () => {}, info: () => {} },
			});
			const summary = await store2.refreshAll();
			expect(summary).toEqual({ ok: false, refreshed: 1, failed: 1 });
			db.close();
		} finally {
		}
	});

	it("10 QPS 间隔：两次回查至少隔 100ms（串行队列保序）", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-identity-"));
		try {
			const db = openDatabase(join(dir, "identity.db"));
			const stamps: number[] = [];
			const fetchInfo = async (kind: "private" | "group", openid: string) => {
				stamps.push(Date.now());
				return { nickname: "N", avatar: null, allowProactiveMsg: null };
			};
			const store = new IdentityStore({
				db,
				fetchInfo,
				tokenProvider: async () => "token-x",
			});
			db.botIdentity.set(rowOf({ kind: "private", openid: "OPENID-A", nickname: null }));
			db.botIdentity.set(rowOf({ kind: "private", openid: "OPENID-B", nickname: null }));
			await store.refreshAll();
			expect(stamps.length).toBe(2);
			expect(stamps[1]! - stamps[0]!).toBeGreaterThanOrEqual(90);
			db.close();
		} finally {
		}
	});
});
