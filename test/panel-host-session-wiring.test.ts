/**
 * panel-host 一键建会话接线（用户 m03784/m04053 复核；m25000 删档位后校验按位置类型）：
 * - createPanelHost 的 listWorkspaces 注入必须一路传到 createAndBindBotSession
 *   的校验层 —— 漏传时所有 workspace 位置永远拿到 []，真实宿主会拒绝任何创建；
 * - workspace 位置只接受 registry 条目里的路径；未注入时如实拒绝（不磁盘扫描冒充）；
 * - 宿主 createBotSession 返回的 warning（标题设置失败）必须原样透传给 UI，
 *   真实 sessionId 不丢。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BINDINGS_ENV, invalidateBindingsCache } from "../src/bot-bindings.js";
import { createPanelHost } from "../src/panel-host.js";
import type { PanelHostOptions } from "../src/panel-host.js";
import { setupAsOne } from "../src/setup.js";

const temps: string[] = [];
afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env[BINDINGS_ENV];
	invalidateBindingsCache();
});

async function fixture(options: PanelHostOptions) {
	const dir = mkdtempSync(join(tmpdir(), "as-one-panel-host-wiring-"));
	temps.push(dir);
	const file = join(dir, "bot-bindings.json");
	writeFileSync(file, `${JSON.stringify({ bindings: [] }, null, 2)}\n`, "utf8");
	process.env[BINDINGS_ENV] = file;
	invalidateBindingsCache();
	const rt = await setupAsOne({ dbPath: join(dir, "as-one.db"), env: {} });
	const host = createPanelHost(rt, { gatewayPort: 4000, ...options });
	return { dir, host, dispose: () => rt.dispose() };
}

describe("panel-host 一键建会话接线（m03784 复核 / m25000 删档位）", () => {
	it("listWorkspaces 注入一路传到校验层：workspace 位置能创建并带 workspaceId", async () => {
		const dir = mkdtempSync(join(tmpdir(), "as-one-ws-"));
		temps.push(dir);
		let captured: { location: { kind: string; path: string; workspaceId?: string } } | undefined;
		const f = await fixture({
			createBotSession: async (a) => {
				captured = a;
				return { ok: true, sessionId: "session-ws" };
			},
			listWorkspaces: () => [{ id: "ws-1", name: "工作区", path: dir }],
		});
		try {
			const result = await f.host.panel.createAndBindBotSession({
				location: { kind: "workspace", path: dir, workspaceId: "ws-1" },
				binding: { route: "group:1" },
			});
			expect(result.ok).toBe(true);
			expect(result.sessionId).toBe("session-ws");
			expect(captured?.location.kind).toBe("workspace");
			expect(captured?.location.workspaceId).toBe("ws-1");
		} finally {
			f.dispose();
		}
	});

	it("未注入工作区列表：workspace 位置拒绝创建（不再用磁盘扫描冒充真实工作区）", async () => {
		let called = false;
		const f = await fixture({
			createBotSession: async () => {
				called = true;
				return { ok: true, sessionId: "session-x" };
			},
		});
		try {
			const result = await f.host.panel.createAndBindBotSession({
				location: { kind: "workspace", path: f.dir },
				binding: { route: "group:1" },
			});
			expect(result.ok).toBe(false);
			expect(result.error).toContain("真实 DSH 工作区");
			expect(called).toBe(false);
		} finally {
			f.dispose();
		}
	});

	it("宿主 returning warning（标题设置失败）原样透传，真实 sessionId 保留", async () => {
		const f = await fixture({
			createBotSession: async () => ({ ok: true, sessionId: "session-warn", warning: "会话已创建，但标题设置失败：拒绝" }),
			listWorkspaces: () => [],
		});
		try {
			const result = await f.host.panel.createAndBindBotSession({
				location: { kind: "cwd", path: f.dir },
				binding: { route: "private:1" },
				title: "标题",
			});
			expect(result.ok).toBe(true);
			expect(result.sessionId).toBe("session-warn");
			expect(result.warning).toContain("标题设置失败");
		} finally {
			f.dispose();
		}
	});
});