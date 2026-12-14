/**
 * 任务卡 L：聊天模式自动建会话的默认模型。
 *
 * 场景：解析、应用到新会话、配置空跳过、失败 fail-open、宿主返回失败。
 * 2026-12-14：QQ 自动会话改普通根会话后 selectModel 走原生口，无 pending 分支。
 */
import { describe, expect, it, vi } from "vitest";
import {
	applyDefaultChatModel,
	parseDefaultChatModel,
} from "./bot-chat-default-model.js";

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
		const selectModel = vi.fn().mockResolvedValue({ ok: true as const });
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

	it("宿主返回 ok:false → failed + warn,不抛", async () => {
		const warn = vi.fn();
		const selectModel = vi.fn().mockResolvedValue({ ok: false as const, error: "模型不存在" });
		const result = await applyDefaultChatModel({ selectModel, logger: { warn } }, "s-denied", {
			provider: "bad",
			model: "bad",
		});
		expect(result).toBe("failed");
		expect(warn).toHaveBeenCalledTimes(1);
		// failed 不记幂等：配置修好后下次建会话还能再试。
		const result2 = await applyDefaultChatModel({ selectModel }, "s-denied", {
			provider: "bad",
			model: "bad",
		});
		expect(result2).toBe("failed");
		expect(selectModel).toHaveBeenCalledTimes(2);
	});
});
