import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { apply } from "./bot-mode-policy-row.js";
import type { Context } from "./context-types.js";

const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

/** 绑定表夹具：写临时 bot-bindings.json 并指给环境变量。 */
function fixture(bindings: unknown[]): string {
	const home = mkdtempSync(join(tmpdir(), "as-one-mode-policy-"));
	temps.push(home);
	const file = join(home, "bot-bindings.json");
	writeFileSync(file, JSON.stringify({ bindings }), "utf8");
	return file;
}

/** 极简 Context 替身：tools.guard 捕获守卫，其余忽略。传 null 模拟无 tools 服务。 */
function fakeCtx(tools: unknown = { guard: null }): { ctx: Context; guards: Array<(exec: unknown) => string | undefined> } {
	const guards: Array<(exec: unknown) => string | undefined> = [];
	const ctx = {
		logger: { info: (): void => {}, warn: (): void => {} },
		tools: tools === null ? undefined : { guard: (g: (exec: unknown) => string | undefined) => { guards.push(g); return () => {}; } },
	} as unknown as Context;
	return { ctx, guards };
}

/** exec 替身：agent.session.header.id + 工具名。 */
function execOf(sessionId: string, tool: string): unknown {
	return { name: tool, agent: { session: { header: { id: sessionId } } } };
}

describe("bot-mode-policy 行：档位工具裁剪", () => {
	it("无 tools 服务：apply 静默跳过", () => {
		const { ctx } = fakeCtx();
		expect(() => apply(ctx)).not.toThrow();
	});

	it("聊天档：禁用四个跨会话工具，deliver_message 放行（聊天档回复通道）", () => {
		const file = fixture([{ route: "group:1", session: "session-chat", mode: "chat" }]);
		const { ctx, guards } = fakeCtx();
		apply(ctx);
		expect(guards).toHaveLength(1);
		process.env.AS_ONE_BOT_BINDINGS = file;
		expect(guards[0]!(execOf("session-chat", "search_sessions"))).toContain("不开放跨会话工具");
		expect(guards[0]!(execOf("session-chat", "send_to_session"))).toContain("不开放跨会话工具");
		expect(guards[0]!(execOf("session-chat", "deliver_message"))).toBeUndefined();
		expect(guards[0]!(execOf("session-chat", "web_search"))).toBeUndefined();
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("群助理档：仅禁用 send_to_session / read_session，其余放行", () => {
		const file = fixture([{ route: "group:2", session: "session-group", mode: "group-assistant" }]);
		const { ctx, guards } = fakeCtx();
		apply(ctx);
		process.env.AS_ONE_BOT_BINDINGS = file;
		expect(guards[0]!(execOf("session-group", "send_to_session"))).toContain("不开放跨会话工具");
		expect(guards[0]!(execOf("session-group", "read_session"))).toContain("不开放跨会话工具");
		expect(guards[0]!(execOf("session-group", "search_sessions"))).toBeUndefined();
		expect(guards[0]!(execOf("session-group", "web_search"))).toBeUndefined();
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("个人助理档（超级助理）：跨会话工具全放行", () => {
		const file = fixture([{ route: "private:3", session: "session-personal", mode: "personal-assistant" }]);
		const { ctx, guards } = fakeCtx();
		apply(ctx);
		process.env.AS_ONE_BOT_BINDINGS = file;
		expect(guards[0]!(execOf("session-personal", "send_to_session"))).toBeUndefined();
		expect(guards[0]!(execOf("session-personal", "read_session"))).toBeUndefined();
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("未绑定会话：放行", () => {
		const file = fixture([{ route: "group:1", session: "session-chat", mode: "chat" }]);
		const { ctx, guards } = fakeCtx();
		apply(ctx);
		process.env.AS_ONE_BOT_BINDINGS = file;
		expect(guards[0]!(execOf("session-other", "search_sessions"))).toBeUndefined();
		delete process.env.AS_ONE_BOT_BINDINGS;
	});

	it("会话引用只写前缀：索引可解析时兜底命中档位", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-mode-policy-"));
		temps.push(home);
		mkdirSync(join(home, "sessions", "slug-x", "session-pre"), { recursive: true });
		const file = join(home, "bot-bindings.json");
		writeFileSync(file, JSON.stringify({ bindings: [{ route: "group:1", session: "session-p", mode: "chat" }] }), "utf8");
		const { ctx, guards } = fakeCtx();
		apply(ctx);
		process.env.DSH_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = file;
		expect(guards[0]!(execOf("session-pre", "search_sessions"))).toContain("不开放跨会话工具");
		delete process.env.AS_ONE_BOT_BINDINGS;
		delete process.env.DSH_HOME;
	});
});
