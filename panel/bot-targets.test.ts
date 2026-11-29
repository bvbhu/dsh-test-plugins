/**
 * SL 好友/群列表面板方法回归（用户 m08493 定案：前端面板选择通知目标/绑定路由用）。
 *
 * 钉住：
 * 1. 宿主未注入 botTargets 能力 → connected:false + 明确错误文案，前端据此显示空态。
 * 2. list() 抛错（连接不可用等）→ connected:false + error=String(err)，不抛给 IPC 层。
 * 3. 成功时透传 friends/groups/connected/qq 给前端。
 */
import { describe, expect, it } from "vitest";

import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";

const deps = { realModelMap: () => new Map() };

function ctxWith(botTargets?: PanelContext["botTargets"]): PanelContext {
	return {
		db: {
			setting: { entries: () => [], get: () => undefined, set: () => undefined },
			botSetting: { entries: () => [], get: () => undefined, set: () => undefined },
		},
		keyProvider: { getKey: () => "sk-test" },
		scheduler: { invalidate: () => undefined },
		syncRegistry: () => undefined,
		...(botTargets ? { botTargets } : {}),
	} as unknown as PanelContext;
}

const okList = {
	friends: [{ id: "10001", name: "备注甲", remark: "备注甲", nickname: "甲" }],
	groups: [{ id: "11111", name: "群甲", remark: "", groupName: "群甲" }],
	connected: true,
	qq: "3187192488",
};

describe("listBotTargets", () => {
	it("宿主未注入 botTargets：connected:false + 明确错误", async () => {
		const dom = createOverviewDomain(ctxWith(), deps);
		const result = await dom.methods.listBotTargets();
		expect(result.connected).toBe(false);
		expect(result.qq).toBeNull();
		expect(result.error).toContain("SL 列表能力不可用");
		expect(result.friends).toEqual([]);
		expect(result.groups).toEqual([]);
	});

	it("list() 抛错：connected:false + error=String(err)，不抛给 IPC 层", async () => {
		const dom = createOverviewDomain(
			ctxWith({ list: () => Promise.reject(new Error("OneBot connection closed")) }),
			deps,
		);
		const result = await dom.methods.listBotTargets();
		expect(result.connected).toBe(false);
		expect(result.error).toContain("OneBot connection closed");
	});

	it("成功：透传 friends/groups/connected/qq", async () => {
		const dom = createOverviewDomain(ctxWith({ list: () => Promise.resolve(okList) }), deps);
		const result = await dom.methods.listBotTargets();
		expect(result).toEqual(okList);
	});
});
