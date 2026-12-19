/**
 * panel-host 一键建会话接线（用户 m03784/m04053 复核；m25000 删档位后校验按位置类型）：
 * - createPanelHost 的 listWorkspaces 注入必须一路传到 createAndBindBotSession
 *   的校验层 —— 漏传时所有 workspace 位置永远拿到 []，真实宿主会拒绝任何创建；
 * - workspace 位置只接受 registry 条目里的路径；未注入时如实拒绝（不磁盘扫描冒充）；
 * - 宿主 createBotSession 返回的 warning（标题设置失败）必须原样透传给 UI，
 *   真实 sessionId 不丢。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { quotaHub } from "@as-one/core/src/datahub/index.js";
import { BINDINGS_ENV, invalidateBindingsCache } from "../src/bot-bindings.js";
import { notifyCredentialChanged } from "../src/plugin-login-host.js";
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

/**
 * 2026-12-19：登录成功 → 额度缓存失效 + 强制重探的接线。
 *
 * 用户报「和 wb 的问题是登录成功后没有自动更新页面上的剩余积分」：登录落库
 * 成功后 chQuotaCache 还是登录前的旧快照（channelOverview 的 fetchedAtMs
 * 停在登录前），冷却闸还挡住重探。修法：登录宿主 finishSuccess 经
 * onCredentialChanged 通知 → panel-host 注册的实现（invalidateQuotaCacheOf
 * 删旧快照 + syncChannelQuota(force=true) 强制重探）。
 *
 * 这里钉住接线本身：通知一到，旧快照**立刻**消失、重探**以 force 发起**。
 */
describe("panel-host 登录成功 → 额度缓存失效 + 强制重探接线（2026-12-19）", () => {
	it("onCredentialChanged → 删该账号额度快照 + 调 syncChannelQuota(force=true)", async () => {
		const f = await fixture({});
		try {
			const key = "workbuddy/u-wiring";
			quotaHub.set(key, {
				fetchedAtMs: 1,
				snapshot: {
					credentialKey: key,
					remaining: null,
					limit: null,
					expires_at: null,
					fetched_at: 1,
					packs: [],
					error: "该账号的 refresh_token 已被上游作废，需重新授权",
				},
			});
			// 打桩 syncChannelQuota：断言「重探以 force 发起」而不真打上游
			//（纪律：单元测试不发真实网络）。
			const spy = vi.spyOn(f.host.panel, "syncChannelQuota");
			try {
				notifyCredentialChanged("workbuddy", "u-wiring");
				// ① 旧快照已被面板实现的 invalidateQuotaCacheOf 删掉。
				expect(quotaHub.get(key)).toBeUndefined();
				// ② 重探以 force=true 发起（绕过冷却闸）。
				expect(spy).toHaveBeenCalledWith("workbuddy", true);
			} finally {
				spy.mockRestore();
				quotaHub.delete(key);
			}
		} finally {
			f.dispose();
		}
	});
});