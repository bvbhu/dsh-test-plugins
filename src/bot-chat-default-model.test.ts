/**
 * 任务卡 L：聊天模式自动建会话的默认模型。
 *
 * 5 条场景：解析、应用到新会话、配置空跳过、失败 fail-open、休眠 pending。
 */
import { describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	applyDefaultChatModel,
	parseDefaultChatModel,
} from "./bot-chat-default-model.js";
import { subagentModelDepsOf } from "./subagent-model-api.js";
import { openDatabase } from "@as-one/core/src/db/database.js";

function makeDeps(overrides: Record<string, unknown> = {}): any {
	const ctx = {
		get(name: string): unknown {
			return (overrides as Record<string, unknown>)[name];
		},
		on(): void {},
		logger: { warn: vi.fn() },
	};
	return ctx;
}

describe("parseDefaultChatModel", () => {
	it("解析 provider/model", () => {
		expect(parseDefaultChatModel("codearts/deepseek-v4.1-flash-1017")).toEqual({
			provider: "codearts",
			model: "deepseek-v4.1-flash-1017",
		});
	});
	it.each(["", "abc", "a/b/c", "/m", "p/", null, undefined])(
		"非法值 %s → null",
		(raw) => expect(parseDefaultChatModel(raw)).toBeNull(),
	);
});

describe("applyDefaultChatModel", () => {
	it("配置为空 → skipped,selectModel 不调用", async () => {
		const selectModel = vi.fn();
		const result = await applyDefaultChatModel({ selectModel }, "s1", null);
		expect(result).toBe("skipped");
		expect(selectModel).not.toHaveBeenCalled();
	});

	it("配置非空 → selectModel 收到 provider/model/sessionId,applied", async () => {
		const selectModel = vi.fn().mockResolvedValue({ selected: { provider: "codearts", model: "m1" } });
		const cfg = { provider: "codearts", model: "m1" };
		const result = await applyDefaultChatModel({ selectModel }, "s-applied", cfg);
		expect(result).toBe("applied");
		expect(selectModel).toHaveBeenCalledTimes(1);
		expect(selectModel).toHaveBeenCalledWith({ sessionId: "s-applied", ...cfg });
		// 幂等：同一 sessionId 再调一次不再 select。
		await applyDefaultChatModel({ selectModel }, "s-applied", cfg);
		expect(selectModel).toHaveBeenCalledTimes(1);
	});

	it("selectModel 抛错 → failed,不抛出", async () => {
		const warn = vi.fn();
		const selectModel = vi.fn().mockRejectedValue(new Error("校验失败"));
		const result = await applyDefaultChatModel({ selectModel, logger: { warn } }, "s-fail", {
			provider: "bad",
			model: "bad",
		});
		expect(result).toBe("failed");
		expect(warn).toHaveBeenCalledTimes(1);
	});

	it("休眠会话返回 pending → 落 pending 表,pending 不抛", async () => {
		const dbPath = join(mkdtempSync(join(tmpdir(), "as-one-chat-model-")), "as-one.db");
		const db = openDatabase(dbPath);
		const pendingStore = {
			get: (sessionId: string) => db.subagentModelPending.get(sessionId),
			set: (row: Parameters<typeof db.subagentModelPending.set>[0]) => db.subagentModelPending.set(row),
			delete: (sessionId: string) => db.subagentModelPending.delete(sessionId),
		};
		const ctx = makeDeps({
			llm: {
				listProviders: () => [{ id: "codearts" }],
				listModels: async () => [{ id: "m1" }],
				resolveCallConfig: async () => undefined,
			},
			asOnePendingStore: pendingStore,
		});
		// 无 sessions 服务 → selectModel 走休眠分支写 pending。
		const deps = subagentModelDepsOf(ctx);
		const result = await applyDefaultChatModel(deps, "s-sleep", {
			provider: "codearts",
			model: "m1",
		});
		expect(result).toBe("pending");
		expect(db.subagentModelPending.get("s-sleep")?.model).toBe("m1");
		db.close();
	});
});
