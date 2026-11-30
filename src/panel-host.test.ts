/**
 * panel-host 绑定写入安全单测（用户 2026-11-30 定案）：
 * - upsertCurrentBinding 已知字段全量替换：personaPath 改回「继承默认」（字段省略）
 *   时旧路径必须删除，清空 wakeWords/schedule 同理；未知扩展字段保留。
 * - readBindingRows 读不到/解析失败 → 拒绝创建绑定，绝不静默丢弃其它 route。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createAndBindBotSession, bindBotSession } from "./panel-host.js";

const temps: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-panelhost-"));
	temps.push(dir);
	return dir;
}

function envFor(home: string, bindingsFile: string): NodeJS.ProcessEnv {
	return { AS_ONE_HOME: home, AS_ONE_BOT_BINDINGS: bindingsFile } as NodeJS.ProcessEnv;
}

function writeBindings(file: string, bindings: unknown[]): void {
	writeFileSync(file, JSON.stringify({ bindings }, null, 2), "utf8");
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

const location = { kind: "cwd" as const, path: process.cwd() };

describe("createAndBindBotSession 已知字段全量替换", () => {
	it("personaPath 改回继承默认时删除旧路径，清空 wakeWords/schedule，未知字段保留，其它 route 不动", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeBindings(bindingsFile, [
			{ route: "private:1", session: "s-old", mode: "chat", personaPath: "personas/old.md", wakeWords: ["爱莉"], schedule: { every: "30m", prompt: "p" }, customField: "保留我" },
			{ route: "private:2", session: "s-other", mode: "chat" },
		]);
		const env = envFor(home, bindingsFile);
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			const created = await createAndBindBotSession(
				{
					mode: "chat",
					location,
					binding: { route: "private:1", session: "ignored", mode: "chat" },
				},
				async () => ({ ok: true, sessionId: "session-new" }),
				{ listWorkspaces: () => [] },
			);
			expect(created.ok).toBe(true);
			expect(created.bindSaved).toBe(true);
			const doc = JSON.parse(readFileSync(bindingsFile, "utf8")) as { bindings: Array<Record<string, unknown>> };
			const row = doc.bindings.find((r) => r.route === "private:1");
			expect(row?.session).toBe("session-new");
			expect(row?.personaPath).toBeUndefined();
			expect(row?.wakeWords).toBeUndefined();
			expect(row?.schedule).toBeUndefined();
			expect(row?.customField).toBe("保留我");
			expect(doc.bindings.find((r) => r.route === "private:2")).toEqual({ route: "private:2", session: "s-other", mode: "chat" });
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});
});

describe("group-assistant 真实工作区校验（m03784 复核）", () => {
	it("真实 registry 条目命中时把位置（含 workspaceId）传给宿主创建口", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeBindings(bindingsFile, []);
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			let captured: { mode: string; location: { kind: string; path: string; workspaceId?: string } } | undefined;
			const result = await createAndBindBotSession(
				{
					mode: "group-assistant",
					location: { kind: "workspace", path: process.cwd(), workspaceId: "ws-1" },
					binding: { route: "group:1", mode: "group-assistant" },
				},
				async (a) => { captured = a; return { ok: true, sessionId: "session-ws" }; },
				{ listWorkspaces: () => [{ id: "ws-1", name: "工作区", path: process.cwd() }] },
			);
			expect(result.ok).toBe(true);
			expect(captured?.location.kind).toBe("workspace");
			expect(captured?.location.workspaceId).toBe("ws-1");
			expect(captured?.location.path).toBe(process.cwd());
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});

	it("未注入真实工作区列表时助理档拒绝创建（不再用磁盘扫描冒充）", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeBindings(bindingsFile, []);
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			let createCalled = false;
			const result = await createAndBindBotSession(
				{ mode: "group-assistant", location: { kind: "workspace", path: process.cwd() }, binding: { route: "group:1", mode: "group-assistant" } },
				async () => { createCalled = true; return { ok: true, sessionId: "session-ws" }; },
			);
			expect(result.ok).toBe(false);
			expect(result.error).toContain("真实 DSH 工作区");
			expect(createCalled).toBe(false);
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});

	it("标题设置失败时保留真实 sessionId + warning（不丢会话）", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeBindings(bindingsFile, []);
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			const result = await createAndBindBotSession(
				{ mode: "chat", location, binding: { route: "private:1", mode: "chat" }, title: "标题" },
				async () => ({ ok: true, sessionId: "session-new", warning: "会话已创建，但标题设置失败：x" }),
				{ listWorkspaces: () => [] },
			);
			expect(result.ok).toBe(true);
			expect(result.sessionId).toBe("session-new");
			expect(result.warning).toContain("标题设置失败");
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});
});

describe("绑定表损坏拒绝创建", () => {
	it("解析失败时不调用 createSession、不覆盖文件", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeFileSync(bindingsFile, "{ 坏掉的 json", "utf8");
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			let createCalled = false;
			const result = await createAndBindBotSession(
				{ mode: "chat", location, binding: { route: "private:1", mode: "chat" } },
				async () => { createCalled = true; return { ok: true, sessionId: "session-new" }; },
				{ listWorkspaces: () => [] },
			);
			expect(result.ok).toBe(false);
			expect(result.error).toContain("绑定表文件读取/解析失败");
			expect(createCalled).toBe(false);
			expect(readFileSync(bindingsFile, "utf8")).toBe("{ 坏掉的 json");
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});

	it("bindBotSession 同样拒绝：损坏文件不重建为单行", async () => {
		const home = mkTmp();
		const bindingsFile = join(home, "bot-bindings.json");
		writeFileSync(bindingsFile, "not-json-at-all", "utf8");
		const prevHome = process.env.AS_ONE_HOME;
		const prevBindings = process.env.AS_ONE_BOT_BINDINGS;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
		try {
			const result = await bindBotSession({ sessionId: "session-new", binding: { route: "private:1", mode: "chat" } });
			expect(result.ok).toBe(false);
			expect(result.error).toContain("绑定表文件读取/解析失败");
			expect(readFileSync(bindingsFile, "utf8")).toBe("not-json-at-all");
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME; else process.env.AS_ONE_HOME = prevHome;
			if (prevBindings === undefined) delete process.env.AS_ONE_BOT_BINDINGS; else process.env.AS_ONE_BOT_BINDINGS = prevBindings;
		}
	});
});
