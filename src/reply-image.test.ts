import { describe, expect, it } from "vitest";
import { hasMarkdownFeatures, REPLY_IMAGE_MIN_CHARS, shouldRenderReplyImage } from "./reply-image.js";

describe("shouldRenderReplyImage", () => {
	it("短纯文本直接输出文字", () => {
		expect(shouldRenderReplyImage("好的")).toEqual({ image: false, reason: null });
		expect(shouldRenderReplyImage("收到，马上处理")).toEqual({ image: false, reason: null });
	});

	it("恰好阈值（200 字纯文本）→ 仍输出文字", () => {
		const text = "字".repeat(REPLY_IMAGE_MIN_CHARS);
		expect(text).toHaveLength(200);
		expect(shouldRenderReplyImage(text)).toEqual({ image: false, reason: null });
	});

	it("超阈值（201 字纯文本）→ 转图片（reason=length）", () => {
		const text = "字".repeat(REPLY_IMAGE_MIN_CHARS + 1);
		expect(text).toHaveLength(201);
		expect(shouldRenderReplyImage(text)).toEqual({ image: true, reason: "length" });
	});

	it.each([
		["标题", "## 标题\n正文", true, "markdown"],
		["粗体", "这是 **粗体** 内容", true, "markdown"],
		["列表", "- 列表项", true, "markdown"],
		["有序列表", "1. 第一步", true, "markdown"],
		["引用", "> 引用内容", true, "markdown"],
		["行内代码", "用 `code` 包裹", true, "markdown"],
		["表格", "| a | b |", true, "markdown"],
		["围栏代码", "```\ncode\n```", true, "markdown"],
		["缩进代码", "    indented code", true, "markdown"],
	])("Markdown 特征 %s → 转图片", (_name, text, image, reason) => {
		expect(shouldRenderReplyImage(text)).toEqual({ image, reason });
	});

	it("行中出现的 C# 不是标题（必须行首 + 空白）", () => {
		expect(shouldRenderReplyImage("用 C# 写代码")).toEqual({ image: false, reason: null });
		expect(shouldRenderReplyImage("#tag 井号标签")).toEqual({ image: false, reason: null });
	});

	it("单个连字符（字符合并）不是列表", () => {
		expect(shouldRenderReplyImage("a-b-c")).toEqual({ image: false, reason: null });
	});

	it("空串 / 纯空白 → 不渲染（调用方按既有逻辑拒绝）", () => {
		expect(shouldRenderReplyImage("")).toEqual({ image: false, reason: null });
		// 纯空格（不含 Tab 行——单独一个 Tab 行按规则算缩进代码块）。
		expect(shouldRenderReplyImage("   \n  ")).toEqual({ image: false, reason: null });
	});

	it("Tab 缩进代码块命中转图片（行首锚定）", () => {
		// 单行 Tab 开头 → 缩进代码块特征。
		expect(shouldRenderReplyImage("\t缩进代码")).toEqual({ image: true, reason: "markdown" });
		// 多行里任一行 Tab 开头即命中（实现按行拆分逐行判定，非只看首行）。
		expect(shouldRenderReplyImage("正常文本\n\tTab 开头第二行")).toEqual({
			image: true,
			reason: "markdown",
		});
		// Tab 出现在行中不是代码块（不误判）。
		expect(shouldRenderReplyImage("句子中间的\tTab")).toEqual({ image: false, reason: null });
	});

	it("hasMarkdownFeatures 单独导出可用", () => {
		expect(hasMarkdownFeatures("## 标题")).toBe(true);
		expect(hasMarkdownFeatures("普通一句话")).toBe(false);
	});
});
