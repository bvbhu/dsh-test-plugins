/**
 * bot-channel 行：SL 好友/群列表（用户 m08493 定案）回归。
 *
 * 钉住：
 * 1. normalizeFriendList / normalizeGroupList 纯函数规范化（显示名推导 + 兼容字段）。
 * 2. listBotTargets 连接未开 → reject "OneBot connection closed"。
 * 3. listBotTargets 成功路径：并发 get_friend_list / get_group_list，echo 响应帧结算后
 *    返回规范化 friends/groups + connected:true。
 *
 * MiniWebSocket 用 FakeSocket 替身（vi.mock），不连真实 WS；SnowLuma supervisor
 * 用 bot.channel.snowLuma.autoStart="0" 关掉，避免测试 spawn 进程。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { apply, normalizeFriendList, normalizeGroupList } from "./bot-channel-row.js";
import type { Context } from "./context-types.js";

/** 可控假 WS：readyState / sent payload / 手动触发 open / message 事件。 */
const { FakeSocket } = vi.hoisted(() => {
	class FakeSocket {
		static instances: FakeSocket[] = [];
		readyState = 0; // 0 CONNECTING
		sent: string[] = [];
		listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
		constructor(public url: string) {
			FakeSocket.instances.push(this);
		}
		on(event: string, fn: (...args: unknown[]) => void): this {
			(this.listeners[event] ??= []).push(fn);
			return this;
		}
		off(event: string, fn: (...args: unknown[]) => void): void {
			this.listeners[event] = (this.listeners[event] ?? []).filter((l) => l !== fn);
		}
		send(data: string): void {
			this.sent.push(data);
		}
		close(): void {
			this.readyState = 3;
		}
		open(): void {
			this.readyState = 1;
			for (const fn of this.listeners["open"] ?? []) fn();
		}
		message(data: string): void {
			for (const fn of this.listeners["message"] ?? []) fn({ data });
		}
	}
	return { FakeSocket };
});

vi.mock("./bot-ws-client.js", () => ({ MiniWebSocket: FakeSocket }));

/** 极简 Context 替身：core（bot_setting 读）+ effect/provide/emit 捕获。 */
function fakeCtx(settings: Record<string, string> = {}): {
	ctx: Context;
	provided: Record<string, unknown>;
	dispose: () => void;
} {
	const provided: Record<string, unknown> = {};
	const disposers: Array<() => void> = [];
	const core = {
		runtime: {
			db: { botSetting: { get: (key: string) => ({ v: settings[key] ?? null }) } },
		},
	};
	const ctx = {
		logger: { info: (): void => {}, warn: (): void => {}, debug: (): void => {} },
		get: (name: string): unknown => (name === "asOneCore" ? core : undefined),
		effect: (fn: () => unknown): Promise<() => void> =>
			// 行 effect 是 async（返回 disposer 的 Promise），必须等它 settle 再取 disposer。
			Promise.resolve(fn()).then((dispose) => {
				disposers.push(() => (dispose as (() => void) | undefined)?.());
				return () => (dispose as (() => void) | undefined)?.();
			}),
		provide: (name: string, svc: unknown): void => {
			provided[name] = svc;
		},
		emit: (): void => {},
	} as unknown as Context;
	return { ctx, provided, dispose: () => disposers.splice(0).forEach((d) => d()) };
}

afterEach(() => {
	FakeSocket.instances = [];
});

describe("SL 列表规范化（纯函数）", () => {
	it("normalizeFriendList：name=remark||nickname，兼容 uid/user_id/nick", () => {
		expect(normalizeFriendList(undefined)).toEqual([]);
		expect(normalizeFriendList("not-array")).toEqual([]);
		expect(normalizeFriendList([{ uid: 10001, nickname: "甲", remark: "备注甲" }])).toEqual([
			{ id: "10001", name: "备注甲", remark: "备注甲", nickname: "甲" },
		]);
		// 无 remark → name 回落 nickname；user_id 数字键；nick 别名；非法元素丢弃。
		expect(normalizeFriendList([{ user_id: "20002", nickname: "乙" }])).toEqual([
			{ id: "20002", name: "乙", remark: "", nickname: "乙" },
		]);
		expect(normalizeFriendList([{ uid: "30003", nick: "丙" }])).toEqual([
			{ id: "30003", name: "丙", remark: "", nickname: "丙" },
		]);
		expect(normalizeFriendList([{ uid: "" }, null, 42])).toEqual([]);
	});

	it("normalizeGroupList：name=group_remark||group_name，remark=group_remark，groupName=group_name", () => {
		expect(normalizeGroupList(undefined)).toEqual([]);
		expect(normalizeGroupList([{ group_id: "11111", group_name: "群甲", group_remark: "备注甲" }])).toEqual([
			{ id: "11111", name: "备注甲", remark: "备注甲", groupName: "群甲" },
		]);
		// 无 group_remark → name 回落 group_name；group_id 数字；非法元素丢弃。
		expect(normalizeGroupList([{ group_id: 22222, group_name: "群乙" }])).toEqual([
			{ id: "22222", name: "群乙", remark: "", groupName: "群乙" },
		]);
		expect(normalizeGroupList([{ group_id: "" }, "bad"])).toEqual([]);
	});
});

describe("listBotTargets", () => {
	it("连接未开 → reject OneBot connection closed", async () => {
		const { ctx, provided, dispose } = fakeCtx({ "bot.channel.snowLuma.autoStart": "0" });
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			listBotTargets(): Promise<{ friends: unknown[]; groups: unknown[]; connected: boolean; qq: string | null }>;
		};
		expect(FakeSocket.instances).toHaveLength(1);
		await expect(channel.listBotTargets()).rejects.toThrow("OneBot connection closed");
		dispose();
	});

	it("open 后并发拉好友/群列表，echo 响应帧结算 → 规范化结果 + connected:true", async () => {
		const { ctx, provided, dispose } = fakeCtx({ "bot.channel.snowLuma.autoStart": "0" });
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			listBotTargets(): Promise<{
				friends: Array<{ id: string; name: string; remark: string; nickname: string }>;
				groups: Array<{ id: string; name: string; remark: string; groupName: string }>;
				connected: boolean;
				qq: string | null;
			}>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();

		const pending = channel.listBotTargets();
		// 两个 API payload（get_friend_list / get_group_list），按发送顺序回 echo 响应帧。
		expect(sock.sent).toHaveLength(2);
		const friendEcho = JSON.parse(sock.sent[0]!).echo as string;
		const groupEcho = JSON.parse(sock.sent[1]!).echo as string;
		sock.message(
			JSON.stringify({
				echo: friendEcho,
				status: "ok",
				retcode: 0,
				data: [{ uid: 10001, nickname: "甲", remark: "备注甲" }],
			}),
		);
		sock.message(
			JSON.stringify({
				echo: groupEcho,
				status: "ok",
				retcode: 0,
				data: [{ group_id: 11111, group_name: "群甲", group_remark: "备注甲" }],
			}),
		);
		const result = await pending;
		expect(result.friends).toEqual([{ id: "10001", name: "备注甲", remark: "备注甲", nickname: "甲" }]);
		expect(result.groups).toEqual([
			{ id: "11111", name: "备注甲", remark: "备注甲", groupName: "群甲" },
		]);
		expect(result.connected).toBe(true);
		expect(result.qq).toBeNull();
		dispose();
	});
});
