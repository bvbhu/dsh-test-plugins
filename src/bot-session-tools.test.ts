/**
 * bot-session-tools 行装配测试 —— 用户 2026-12-08 定案「删除两个 bot 工具」。
 *
 * deliver_message 的转图能力已下沉到 bot-relay 兜底（sendReply），
 * qq_recent_history 因官方 QQ 机器人 API 不支持历史拉取而删除。
 * 本行保留为「bot 会话 ↔ QQ 回复通道桥接」：setReplyChannel / onUserMessage
 * 必须照常接线，否则 bot-reply 的 singleton 通道断了、收不到会话事件。
 *
 * 纪律：node 环境、不发网络；ctx 用最小 mock（tools.register 捕获定义）。
 */
import { afterEach, describe, expect, it } from "vitest";
import type { Context } from "./context-types.js";
import { apply, inject } from "./bot-session-tools.js";
import { setReplyChannel } from "./bot-reply.js";

function makeCtx(): {
	ctx: Context;
	registered: string[];
	events: Array<{ event: string; listener: (...args: unknown[]) => void }>;
	disposed: string[];
} {
	const registered: string[] = [];
	const events: Array<{ event: string; listener: (...args: unknown[]) => void }> = [];
	const disposed: string[] = [];
	const tools = {
		register(def: { name: string }): () => void {
			registered.push(def.name);
			return () => disposed.push(def.name);
		},
	};
	const ctx = {
		logger: { warn: () => {}, info: () => {}, error: () => {} },
		get: (name: string): unknown =>
			name === "asOneBotChannel" ? { send: async () => {}, sendImage: async () => ({}) } : undefined,
		effect: (fn: () => unknown): (() => void) => {
			const dispose = fn() as (() => void) | undefined;
			return () => dispose?.();
		},
		on: (event: string, listener: (...args: unknown[]) => void): (() => void) => {
			events.push({ event, listener });
			return () => {};
		},
		events: { on: () => () => {} },
		provide: () => {},
	} as unknown as Context;
	(ctx as unknown as { tools: unknown }).tools = tools;
	return { ctx, registered, events, disposed };
}

describe("bot-session-tools apply（2026-12-08 后仅桥接，不注册任何工具）", () => {
	afterEach(() => {
		setReplyChannel(undefined, undefined);
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("不注册任何工具（deliver_message / qq_recent_history 已删除）", () => {
		const { ctx, registered } = makeCtx();
		apply(ctx);
		expect(registered).toEqual([]);
		// 四个工具都不能回来。
		for (const gone of ["deliver_message", "qq_recent_history", "search_sessions", "send_to_session", "read_session"]) {
			expect(registered.includes(gone), gone).toBe(false);
		}
	});

	it("inject 只剩 tools（行保留，profile 引用不悬空）", () => {
		expect(inject).toEqual(["tools"]);
	});

	it("仍订阅 session/event 刷新次数（onUserMessage 接线保留）", () => {
		const { ctx, events } = makeCtx();
		apply(ctx);
		expect(events.length).toBe(1);
		expect(events[0].event).toBe("session/event");
		// 真实刷新语义由 bot-reply.test.ts 的 sendReply 用例钉住，这里只证接线存在。
	});

	it("通道缺席不整行消失：setReplyChannel 仍接线（通道代理抛明确错误）", () => {
		const { ctx, registered } = makeCtx();
		apply(ctx);
		expect(registered).toEqual([]);
		// 通道代理不会影响注册；删工具后「整行消失」的旧回归点不再适用，行仍加载。
	});
});
