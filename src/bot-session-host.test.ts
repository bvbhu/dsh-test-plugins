/**
 * 宿主侧会话创建单测（用户 m03784/m04053 定案）：
 * - workspace 位置必须解析真实 registry id 并以 workspaceId 创建（不传 cwd）；
 * - cwd 位置只传 cwd（绝不冒充工作区）；
 * - 标题创建后走 rename；rename 失败保留真实 sessionId 并给 warning；
 * - 能力缺失（无 sessionController / 无 workspaceRegistry）如实报错，不假成功。
 */
import { describe, expect, it } from "vitest";
import { existsSync, mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createBotSessionViaHost, listWorkspaceEntries, workspaceMainDirectoryOf } from "./bot-session-host.js";
import type { BotWorkspaceEntry, HostSessionDeps, HostWorkspaceShape } from "./bot-session-host.js";

const dirs: string[] = [];
function mkDir(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-session-host-"));
	dirs.push(dir);
	return dir;
}

function cleanup(): void {
	for (const dir of dirs.splice(0)) rmSync(dir, { recursive: true, force: true });
}

interface Recorder {
	deps: HostSessionDeps;
	calls: Array<{ kind: "create" | "rename"; args: Record<string, unknown> }>;
}

interface RecorderOptions {
	created?: { ok: boolean; sessionId?: string; error?: string };
	rename?: { ok: boolean; error?: string };
	renameThrows?: string;
	findWorkspaceByPath?: (path: string) => BotWorkspaceEntry | undefined;
}

function recorder(options: RecorderOptions = {}): Recorder {
	const calls: Recorder["calls"] = [];
	const deps: HostSessionDeps = {
		createSession: async (a) => {
			calls.push({ kind: "create", args: a });
			return options.created ?? { ok: true, sessionId: "session-1" };
		},
		renameSession: async (a) => {
			calls.push({ kind: "rename", args: a });
			if (options.renameThrows !== undefined) throw new Error(options.renameThrows);
			return options.rename ?? { ok: true };
		},
		findWorkspaceByPath: options.findWorkspaceByPath,
	};
	return { deps, calls };
}

describe("createBotSessionViaHost", () => {
	it("workspace 位置：解析真实 registry id，create 只传 workspaceId、不传 cwd", async () => {
		const dir = mkDir();
		const entry: BotWorkspaceEntry = { id: "ws-1", name: "工作区", path: dir };
		const { deps, calls } = recorder({ findWorkspaceByPath: (p) => (p === dir ? entry : undefined) });
		const result = await createBotSessionViaHost({ location: { kind: "workspace", path: dir } }, deps);
		expect(result.ok).toBe(true);
		expect(result.sessionId).toBe("session-1");
		expect(calls.filter((c) => c.kind === "create")).toHaveLength(1);
		const create = calls.find((c) => c.kind === "create")!;
		expect(create.args).toEqual({ workspaceId: "ws-1" });
		expect("cwd" in create.args).toBe(false);
		cleanup();
	});

	it("workspace 位置自带 workspaceId：直接使用，不再查 registry", async () => {
		const dir = mkDir();
		let looked = 0;
		const { deps, calls } = recorder({ findWorkspaceByPath: () => { looked++; return undefined; } });
		const result = await createBotSessionViaHost({ location: { kind: "workspace", path: dir, workspaceId: "ws-9" } }, deps);
		expect(result.ok).toBe(true);
		expect(looked).toBe(0);
		expect(calls.find((c) => c.kind === "create")!.args).toEqual({ workspaceId: "ws-9" });
		cleanup();
	});

	it("cwd 位置：create 只传 cwd（规范化路径），绝不传 workspaceId", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder();
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: dir } }, deps);
		expect(result.ok).toBe(true);
		expect(calls.find((c) => c.kind === "create")!.args).toEqual({ cwd: dir });
		cleanup();
	});

	it("空路径：先判空再 resolve（resolve('') 会落到进程 cwd，守卫不能被绕过）", async () => {
		const { deps, calls } = recorder();
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: "   " } }, deps);
		expect(result.ok).toBe(false);
		expect(result.error).toContain("请选择会话位置");
		expect(calls.filter((c) => c.kind === "create")).toHaveLength(0);
	});

	it("标题：创建后 rename({sessionId,title})", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder();
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, title: "我的会话" }, deps);
		expect(result.ok).toBe(true);
		const kinds = calls.map((c) => c.kind);
		expect(kinds).toEqual(["create", "rename"]);
		expect(calls[1].args).toEqual({ sessionId: "session-1", title: "我的会话" });
		cleanup();
	});

	it("rename 失败：保留真实 sessionId + warning，不假成功也不丢会话", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder({ rename: { ok: false, error: "标题被拒绝" } });
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, title: "x" }, deps);
		expect(result.ok).toBe(true);
		expect(result.sessionId).toBe("session-1");
		expect(result.warning).toContain("标题设置失败");
		expect(result.warning).toContain("标题被拒绝");
		expect(calls.filter((c) => c.kind === "rename")).toHaveLength(1);
		cleanup();
	});

	it("rename 抛错同样保留 sessionId + warning", async () => {
		const dir = mkDir();
		const { deps } = recorder({ renameThrows: "宿主异常" });
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, title: "x" }, deps);
		expect(result.ok).toBe(true);
		expect(result.sessionId).toBe("session-1");
		expect(result.warning).toContain("宿主异常");
		cleanup();
	});

	it("无 sessionController：如实报能力不可用", async () => {
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: process.cwd() } }, {});
		expect(result.ok).toBe(false);
		expect(result.error).toContain("sessionController");
	});

	it("workspace 位置但无 workspaceRegistry：拒绝，不磁盘扫描冒充", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder({ findWorkspaceByPath: undefined });
		const result = await createBotSessionViaHost({ location: { kind: "workspace", path: dir } }, deps);
		expect(result.ok).toBe(false);
		expect(result.error).toContain("workspaceRegistry");
		expect(calls.filter((c) => c.kind === "create")).toHaveLength(0);
		cleanup();
	});

	it("workspace 路径不在 registry：拒绝并提示从候选项选择", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder({ findWorkspaceByPath: () => undefined });
		const result = await createBotSessionViaHost({ location: { kind: "workspace", path: dir } }, deps);
		expect(result.ok).toBe(false);
		expect(result.error).toContain("不在真实 DSH 工作区列表中");
		expect(calls.filter((c) => c.kind === "create")).toHaveLength(0);
		cleanup();
	});

	it("创建失败：透传 error，不调用 rename", async () => {
		const dir = mkDir();
		const { deps, calls } = recorder({ created: { ok: false, error: "上游拒绝" } });
		const result = await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, title: "x" }, deps);
		expect(result.ok).toBe(false);
		expect(result.error).toBe("上游拒绝");
		expect(calls.filter((c) => c.kind === "rename")).toHaveLength(0);
		cleanup();
	});

	it("agentPreset：传了就出现在 create 请求里（cwd 与 workspace 两条路都带）", async () => {
		const dir = mkDir();
		const entry: BotWorkspaceEntry = { id: "ws-1", name: "工作区", path: dir };
		const cwdRec = recorder();
		await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, agentPreset: "bot" }, cwdRec.deps);
		expect(cwdRec.calls.find((c) => c.kind === "create")!.args).toEqual({ cwd: dir, agentPreset: "bot" });

		const wsRec = recorder({ findWorkspaceByPath: (p) => (p === dir ? entry : undefined) });
		await createBotSessionViaHost({ location: { kind: "workspace", path: dir }, agentPreset: "bot" }, wsRec.deps);
		expect(wsRec.calls.find((c) => c.kind === "create")!.args).toEqual({ workspaceId: "ws-1", agentPreset: "bot" });
		cleanup();
	});

	it("agentPreset：不传/空串/空白 → 请求里不带该字段（保持旧行为）", async () => {
		const dir = mkDir();
		for (const preset of [undefined, "", "   "]) {
			const { deps, calls } = recorder();
			await createBotSessionViaHost({ location: { kind: "cwd", path: dir }, ...(preset !== undefined ? { agentPreset: preset } : {}) }, deps);
			const args = calls.find((c) => c.kind === "create")!.args;
			expect("agentPreset" in args).toBe(false);
		}
		cleanup();
	});
});

// 工作区主目录解析（DSH 0.3/0.4 双兼容，v0.4.0-alpha.1/workspace-environment）：
// 0.3 的 Workspace.path 直接读；0.4 移除 path，改读 environments.mainDirectory(defaultEnvironmentId)；
// 两者都取不到 → undefined（跳过该条），任何分支都不抛。
describe("workspaceMainDirectoryOf / listWorkspaceEntries", () => {
	it("0.3 形状：直接读 ws.path（environments 缺席也不影响）", () => {
		expect(workspaceMainDirectoryOf({ id: "ws-1", title: "t", path: "D:\\ws" })).toBe("D:\\ws");
		expect(workspaceMainDirectoryOf({ id: "ws-1", title: "t", path: "D:\\ws" }, undefined)).toBe("D:\\ws");
	});

	it("0.4 形状：无 path 时读 environments.mainDirectory(defaultEnvironmentId)", () => {
		const ws: HostWorkspaceShape = { id: "ws-1", title: "t", defaultEnvironmentId: "env-1" };
		const environments = { mainDirectory: (id: string) => (id === "env-1" ? "D:\\ws\\main" : "D:\\other") };
		expect(workspaceMainDirectoryOf(ws, environments)).toBe("D:\\ws\\main");
	});

	it("0.3 优先：path 与 environments 同时存在时 path 胜出（运行时仍带 path 则兼容优先）", () => {
		const ws: HostWorkspaceShape = { id: "ws-1", title: "t", path: "D:\\ws", defaultEnvironmentId: "env-1" };
		const environments = { mainDirectory: () => "D:\\ws\\main" };
		expect(workspaceMainDirectoryOf(ws, environments)).toBe("D:\\ws");
	});

	it("0.4 主目录取不到（mainDirectory 抛错 / 返回空）→ undefined，不抛", () => {
		const ws: HostWorkspaceShape = { id: "ws-1", title: "t", defaultEnvironmentId: "env-1" };
		expect(workspaceMainDirectoryOf(ws, { mainDirectory: () => { throw new Error("EnvironmentUnknownError"); } })).toBeUndefined();
		expect(workspaceMainDirectoryOf(ws, { mainDirectory: () => "  " })).toBeUndefined();
		expect(workspaceMainDirectoryOf(ws, undefined)).toBeUndefined();
		expect(workspaceMainDirectoryOf({ id: "ws-1", title: "t", path: "", defaultEnvironmentId: "env-1" }, { mainDirectory: () => "D:\\ws" })).toBe("D:\\ws");
	});

	it("listWorkspaceEntries：0.3 形状整列映射；0.4 形状按 mainDirectory 映射", () => {
		const v3 = [
			{ id: "ws-1", title: "a", path: "D:\\a" },
			{ id: "ws-2", title: "b", path: "D:\\b" },
		];
		expect(listWorkspaceEntries(() => v3)).toEqual([
			{ id: "ws-1", name: "a", path: "D:\\a" },
			{ id: "ws-2", name: "b", path: "D:\\b" },
		]);

		const v4 = [
			{ id: "ws-1", title: "a", defaultEnvironmentId: "e1" },
			{ id: "ws-2", title: "b", defaultEnvironmentId: "e2" },
			{ id: "ws-3", title: "坏条目", defaultEnvironmentId: "missing" }, // mainDirectory 抛错 → 跳过
		];
		const environments = {
			mainDirectory: (id: string) => {
				if (id === "e1") return "D:\\a";
				if (id === "e2") return "D:\\b";
				throw new Error("EnvironmentUnknownError");
			},
		};
		expect(listWorkspaceEntries(() => v4, environments)).toEqual([
			{ id: "ws-1", name: "a", path: "D:\\a" },
			{ id: "ws-2", name: "b", path: "D:\\b" },
		]);
	});

	it("listWorkspaceEntries：整列都取不到 → 空表（调用方按能力缺失如实报错，不抛）", () => {
		expect(listWorkspaceEntries(() => [{ id: "ws-1", title: "a", defaultEnvironmentId: "e1" }], undefined)).toEqual([]);
	});
});