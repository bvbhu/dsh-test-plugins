/**
 * bot-session-tools 行装配测试 —— 用户 2026-12-02 反馈「QQ 发送工具整个消失」。
 *
 * 根因：bot-channel 行把 asOneBotChannel provide 在异步 effect 末尾，重载时
 * db 已 dispose 抛错 → provide 永不执行 → 本行 inject 拿不到服务 → 整行
 * return → deliver_message 消失。修复后：通道缺席时工具仍注册、send 抛明确
 * 错误、deliver_message 返回明确文案、qq_recent_history 保持降级文案。
 *
 * 用户 2026-12-04 m25000 定案「移除跨会话工具」：`search_sessions` /
 * `send_to_session` / `read_session` 已整段删除，本行只剩 2 个工具。
 *
 * 纪律：node 环境、不发网络；ctx 用最小 mock（tools.register 捕获定义）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context-types.js";
import { apply, inject } from "./bot-session-tools.js";
import { setReplyChannel } from "./bot-reply.js";

interface CapturedTool {
	name: string;
	description?: string;
	execute?: (args: Record<string, unknown>, exec: unknown) => unknown;
}

function makeCtx(channel: unknown, extra: { sessionQuery?: unknown } = {}): {
	ctx: Context;
	tools: { defs: Map<string, CapturedTool>; register(def: CapturedTool): () => void };
} {
	const defs = new Map<string, CapturedTool>();
	const tools = {
		defs,
		register(def: CapturedTool): () => void {
			defs.set(def.name, def);
			return () => defs.delete(def.name);
		},
	};
	const ctx = {
		logger: { warn: () => {}, info: () => {}, error: () => {} },
		get(name: string): unknown {
			if (name === "asOneBotChannel") return channel;
			if (name === "sessionQuery") return extra.sessionQuery;
			return undefined;
		},
		effect: (fn: () => unknown): (() => void) => {
			const dispose = fn() as (() => void) | undefined;
			return () => dispose?.();
		},
		on: () => () => {},
		events: { on: () => () => {} },
		provide: () => {},
	} as unknown as Context;
	(ctx as unknown as { tools: unknown }).tools = tools;
	return { ctx, tools };
}

/** exec 形状：工具在会话内被调用。 */
function execOf(sessionId = "sess-1"): unknown {
	return { agent: { session: { header: { id: sessionId } } }, signal: {} };
}

describe("bot-session-tools apply（通道缺席不整行消失）", () => {
	afterEach(() => {
		// setReplyChannel 是模块单例：测试间复位，避免互相污染。
		setReplyChannel(undefined, undefined);
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("只注册 deliver_message 与 qq_recent_history（跨会话工具已按 m25000 移除）", () => {
		const { ctx, tools } = makeCtx({ send: async () => {} });
		apply(ctx as Context);
		expect([...tools.defs.keys()].sort()).toEqual(["deliver_message", "qq_recent_history"]);
		// 三个跨会话工具不得回来（模型不得自行读写别的会话）。
		for (const gone of ["search_sessions", "send_to_session", "read_session"]) {
			expect(tools.defs.has(gone), gone).toBe(false);
		}
	});

	it("inject 只剩 tools（agents / sessionQuery 只服务已删的跨会话工具）", () => {
		expect(inject).toEqual(["tools"]);
	});

	it("通道缺席时 apply 仍注册全部工具（用户反馈：不能整行消失）", () => {
		const { ctx, tools } = makeCtx(undefined);
		apply(ctx as Context);
		expect(tools.defs.size).toBe(2);
		expect(tools.defs.has("deliver_message")).toBe(true);
	});

	it("deliver_message 通道缺席返回明确文案（不静默）", async () => {
		const { ctx, tools } = makeCtx(undefined);
		apply(ctx as Context);
		const deliver = tools.defs.get("deliver_message")!;
		const result = await deliver.execute!({ text: "hi" }, execOf());
		expect(typeof result).toBe("string");
		expect(result).toContain("QQ 通道未就绪");
		expect(result).toContain("重启 DSH");
	});

	it("qq_recent_history 通道缺席保持原有降级文案", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-session-tools-"));
		writeFileSync(
			join(dir, "bot-bindings.json"),
			JSON.stringify({
				bindings: [
					{
						session: "sess-1",
						route: "private:OPENID1",
						title: "测试会话",
					},
				],
			}),
			"utf8",
		);
		process.env.AS_ONE_BOT_BINDINGS = join(dir, "bot-bindings.json");
		const { ctx, tools } = makeCtx(undefined);
		apply(ctx as Context);
		const history = tools.defs.get("qq_recent_history")!;
		const result = await history.execute!({ limit: 5 }, execOf());
		expect(result).toContain("不支持读取聊天记录");
	});
});
