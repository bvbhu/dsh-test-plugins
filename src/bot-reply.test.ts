import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { onUserMessage, resetReplyState, setReplyChannel, sendReply, wasDelivered } from "./bot-reply.js";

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

		const sent: Array<{ kind: string; id: string; text: string }> = [];
		setReplyChannel({
			send: async (route, text) => {
				sent.push({ kind: route.kind, id: route.id, text });
			},
		});
		// 短纯文字走文本通道（11:50 定案），这里只验证次数/刷新机制。
		const first = await sendReply("session-reply-1", "第一条回复");
		expect(first.ok).toBe(true);
		expect(sent).toEqual([{ kind: "private", id: PRIVATE_ID, text: "第一条回复" }]);
		expect(wasDelivered("session-reply-1")).toBe(true);

		const second = await sendReply("session-reply-1", "第二条回复");
		expect(second.ok).toBe(false);
		expect(second.error).toContain("已发送过一次");
		expect(sent).toHaveLength(1);

		// 新的用户消息刷新次数
		onUserMessage("session-reply-1");
		expect(wasDelivered("session-reply-1")).toBe(false);
		const third = await sendReply("session-reply-1", "新消息后的回复");
		expect(third.ok).toBe(true);
		expect(sent).toHaveLength(2);
	});

	it("群聊绑定：允许通过工具发送（群聊回复同样走工具）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `group:${GROUP_ID}`, session: "session-reply-2", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const sent: Array<{ kind: string; id: string; text: string }> = [];
		setReplyChannel({
			send: async (route, text) => {
				sent.push({ kind: route.kind, id: route.id, text });
			},
		});
		const result = await sendReply("session-reply-2", "发到群里");
		expect(result.ok).toBe(true);
		expect(sent).toEqual([{ kind: "group", id: GROUP_ID, text: "发到群里" }]);
	});

	it("未绑定会话：拒绝发送并提示检查绑定表", async () => {
		const dir = mkTmp();
		writeBindings(dir, []);
		process.env.AS_ONE_HOME = dir;

		setReplyChannel({ send: async () => {} });
		const result = await sendReply("session-nobody", "hi");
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
			send: async (_r, text) => {
				sent.push(text);
			},
		});
		const first = await sendReply("session-reply-4", "第一次");
		expect(first.ok).toBe(true);
		// 工具自己投的 as-one-tool: 消息 → 不刷新（delivered 保持 true）
		onUserMessage("session-reply-4", "as-one-tool:def");
		expect(wasDelivered("session-reply-4")).toBe(true);
		// 插件自己投的 as-one-bot: 消息 → 刷新（delivered 复位）
		onUserMessage("session-reply-4", "as-one-bot:abc");
		expect(wasDelivered("session-reply-4")).toBe(false);
		// 刷新后还能再发一次
		const second = await sendReply("session-reply-4", "第二次");
		expect(second.ok).toBe(true);
		expect(sent).toHaveLength(2);
	});

	it("转图片路径缺 sendImage（bot-channel 行未就绪）：大声失败、不消耗次数", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: "session-reply-noimg", mode: "chat" },
		]);
		process.env.AS_ONE_HOME = dir;

		const send = vi.fn(async () => {});
		setReplyChannel({ send });
		// 带 Markdown 特征 → 判 image:true，缺 sendImage 即大声失败（短纯文字会走文本通道）。
		const result = await sendReply("session-reply-noimg", "# 标题");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("QQ 通道未提供 sendImage");
		expect(result.error).toContain("请重启 DSH");
		expect(send).not.toHaveBeenCalled();
		expect(wasDelivered("session-reply-noimg")).toBe(false);
	});

	it("短纯文字（≤200 无格式）→ 直接走文本 send，sendImage 零调用（11:50 定案）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-text", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;

		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const result = await sendReply("session-reply-text", "好的，马上处理");
		expect(result.ok).toBe(true);
		expect(send).toHaveBeenCalledTimes(1);
		expect(sendImage).not.toHaveBeenCalled();
		expect(wasDelivered("session-reply-text")).toBe(true);
	});

	it("长纯文本（>200 字）→ 转图片，文本 send 零调用（11:50 定案）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-long", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([PNG]);
		try {
			const result = await sendReply("session-reply-long", "字".repeat(201));
			expect(result.ok).toBe(true);
			expect(sendImage).toHaveBeenCalledTimes(1);
			expect(send).not.toHaveBeenCalled();
		} finally {
			spy.mockRestore();
		}
	});

	it("带 Markdown 特征 → 转图片：sendImage 一次、不调文本 send（09:24/11:50 定案）", async () => {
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
			const result = await sendReply("session-reply-img", "# 一段回复");
			expect(result.ok).toBe(true);
			expect(sendImage).toHaveBeenCalledTimes(1);
			// 2026-12-17 用户定案：图片回复也走被动回复（opts.replyTo:"auto"），群聊无主动权限。
			expect(sendImage).toHaveBeenCalledWith(expect.anything(), expect.anything(), { replyTo: "auto" });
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
			// 带 Markdown 特征 → 判 image:true，渲染失败大声报错（不回落文字）。
			const body = "# 渲染失败测试原文";
			const result = await sendReply("session-reply-fail", body);
			expect(result.ok).toBe(false);
			expect(result.error).toContain("❌ 回复转图片失败：缺少依赖 @napi-rs/canvas");
			expect(result.error).toContain(`原文 ${body.length} 字，未发送`);
			expect(result.error!.length).toBeLessThanOrEqual(300);
			expect(send).not.toHaveBeenCalled();
			expect(sendImage).not.toHaveBeenCalled();
			expect(wasDelivered("session-reply-fail")).toBe(false);
		} finally {
			spy.mockRestore();
		}
	});

	it("sendImage 传输层失败（fetch failed）→ 归「发送失败」，不报「转图失败」（用户 2026-12-09 定案）", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-netfail", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => {
			throw Object.assign(new TypeError("fetch failed"), { cause: { code: "ECONNRESET" } });
		});
		setReplyChannel({ send, sendImage });
		const result = await sendReply("session-reply-netfail", "# 网络抖动测试");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("❌ 回复发送失败");
		expect(result.error).not.toContain("转图片失败");
		expect(send).not.toHaveBeenCalled();
		expect(wasDelivered("session-reply-netfail")).toBe(false);
	});

	it("空回复不渲染，走原有逻辑", async () => {
		const dir = mkTmp();
		writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: "session-reply-empty", mode: "chat" }]);
		process.env.AS_ONE_HOME = dir;
		const send = vi.fn(async () => {});
		const sendImage = vi.fn(async () => ({ messageId: "img" }));
		setReplyChannel({ send, sendImage });
		const result = await sendReply("session-reply-empty", "   \n  ");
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
		const result = await sendReply("session-reply-5", "没通道");
		expect(result.ok).toBe(false);
		expect(result.error).toContain("通道未就绪");
		expect(wasDelivered("session-reply-5")).toBe(false);
	});
});
