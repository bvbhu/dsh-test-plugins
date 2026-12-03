import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onUserMessage, resetReplyState, setReplyChannel, tryDeliver, wasDelivered } from "./bot-reply.js";

const temps: string[] = [];

/** 伪造的 PNG 字节（渲染被 mock，这里只校验通道调用）。 */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-reply-"));
	temps.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	resetReplyState();
});

function writeBindings(dir: string, bindings: unknown[]): void {
	writeFileSync(
		join(dir, "bot-bindings.json"),
		JSON.stringify({ bindings }, null, 2),
		"utf8",
	);
}

const PRIVATE_ID = "3187192488";
const GROUP_ID = "999999999";

describe("bot-reply 次数与路由限制", () => {
	it("私聊绑定：成功发送一次后拒绝再次发送，新用户消息刷新次数", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: "session-reply-1", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const sent: Array<{ kind: string; id: string }> = [];
		setReplyChannel({
			send: async () => {},
			sendImage: async (route) => {
				sent.push({ kind: route.kind, id: route.id });
			},
		});
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([PNG]);
		try {
			const first = await tryDeliver("session-reply-1", "第一条回复");
			expect(first.ok).toBe(true);
			expect(sent).toEqual([{ kind: "private", id: PRIVATE_ID }]);
			expect(wasDelivered("session-reply-1")).toBe(true);

			const second = await tryDeliver("session-reply-1", "第二条回复");
			expect(second.ok).toBe(false);
			expect(second.error).toContain("已发送过一次");
			expect(sent).toHaveLength(1);

			// 新的用户消息刷新次数
			onUserMessage("session-reply-1");
			expect(wasDelivered("session-reply-1")).toBe(false);
			const third = await tryDeliver("session-reply-1", "新消息后的回复");
			expect(third.ok).toBe(true);
			expect(sent).toHaveLength(2);
		} finally {
			spy.mockRestore();
		}
	});

	it("群聊绑定：允许通过工具发送（群聊回复同样走工具）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `group:${GROUP_ID}`, session: "session-reply-2", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const sent: Array<{ kind: string; id: string }> = [];
		setReplyChannel({
			send: async () => {},
			sendImage: async (route) => {
				sent.push({ kind: route.kind, id: route.id });
			},
		});
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([PNG]);
		try {
			const result = await tryDeliver("session-reply-2", "发到群里");
			expect(result.ok).toBe(true);
			expect(sent).toEqual([{ kind: "group", id: GROUP_ID }]);
		} finally {
			spy.mockRestore();
		}
	});

	it("未绑定会话：拒绝发送并提示检查绑定表", async () => {
		const dir = mkTmp();
		writeBindings(dir, []);
		process.env.AS_ONE_HOME = dir;

		setReplyChannel({ send: async () => {} });
		const result = await tryDeliver("session-nobody", "hi");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("未绑定");
	});

	// 「超长回复 3000 字上限」用例已删：用户 2026-12-03 09:24 定案后正文一律转图片，
	// 文本长度上限分支随 else 死路一并移除（build-verify m12217 清理），超长在渲染侧处理。

	it("工具自投的消息（as-one-tool:）不刷新次数；插件投递的消息刷新", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: "session-reply-4", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const sent: string[] = [];
		setReplyChannel({
			send: async () => {},
			sendImage: async (_r) => {
				sent.push("img");
			},
		});
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([PNG]);
		try {
			const first = await tryDeliver("session-reply-4", "第一次");
			expect(first.ok).toBe(true);
			// 工具自己投的 as-one-tool: 消息 → 不刷新（delivered 保持 true）
			onUserMessage("session-reply-4", "as-one-tool:def");
			expect(wasDelivered("session-reply-4")).toBe(true);
			// 插件自己投的 as-one-bot: 消息 → 刷新（delivered 复位）
			onUserMessage("session-reply-4", "as-one-bot:abc");
			expect(wasDelivered("session-reply-4")).toBe(false);
			// 刷新后还能再发一次
			const second = await tryDeliver("session-reply-4", "第二次");
			expect(second.ok).toBe(true);
			expect(sent).toHaveLength(2);
		} finally {
			spy.mockRestore();
		}
	});

	it("通道只提供 sendImage 缺失（bot-channel 行未就绪）：大声失败、不消耗次数", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: "session-reply-noimg", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const send = vi.fn(async () => {});
		setReplyChannel({ send });
		const result = await tryDeliver("session-reply-noimg", "没有图片通道");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("QQ 通道未提供 sendImage");
		expect(result.error).toContain("请重启 DSH");
		expect(send).not.toHaveBeenCalled();
		expect(wasDelivered("session-reply-noimg")).toBe(false);
	});

	it("模型回复一律转图片：sendImage 一次、不调文本 send（用户 2026-12-03 09:24 定案）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-img", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([png]);
		try {
			const result = await tryDeliver("session-reply-img", "# 一段回复");
			expect(result.ok).toBe(true);
			expect(sendImage).toHaveBeenCalledTimes(1);
			expect(send).not.toHaveBeenCalled();
			expect(wasDelivered("session-reply-img")).toBe(true);
		} finally {
			spy.mockRestore();
		}
	});

	it("渲染失败：只回一条错误、原文未发送、次数不消耗（错误 ≤300 字含长度）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-fail", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockRejectedValue(new Error("缺少依赖 @napi-rs/canvas"));
		try {
			const result = await tryDeliver("session-reply-fail", "原文内容 123");
			expect(result.ok).toBe(false);
			expect(result.error).toContain("❌ 回复转图片失败：缺少依赖 @napi-rs/canvas");
			expect(result.error).toContain(`原文 ${"原文内容 123".length} 字，未发送`);
			expect(result.error!.length).toBeLessThanOrEqual(300);
			expect(send).not.toHaveBeenCalled();
			expect(sendImage).not.toHaveBeenCalled();
			expect(wasDelivered("session-reply-fail")).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it("空回复不渲染，走原有逻辑", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-empty", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const result = await tryDeliver("session-reply-empty", "   \n  ");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("发送内容不能为空");
		expect(sendImage).not.toHaveBeenCalled();
	});

	it("通道未注入：发送失败但不消耗次数", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: "session-reply-5", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;
		// 不 setReplyChannel
		const result = await tryDeliver("session-reply-5", "没通道");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("通道未就绪");
		expect(wasDelivered("session-reply-5")).toBe(false);
	});
});
