/**
 * 模型回复「转图片 vs 直接发文字」的判定纯函数。
 *
 * 用户 2026-12-03 11:50 定案（调整 09:24 的「一律转图」口径）：
 *   - 文本**不含 Markdown 特征** 且 **长度 ≤ REPLY_IMAGE_MIN_CHARS** → 直接输出文字；
 *   - 其它一切情况（含 Markdown 特征，或长度 > 阈值）→ 渲染成图片发送。
 * 阈值先按 200 字跑起来看体感，不合适再调——只改本文件常量，别散落。
 */

/** 纯文本直接输出的长度上限（按 String.length 数字符，不做 token/字节估算）。 */
export const REPLY_IMAGE_MIN_CHARS = 200;

export interface ReplyImageDecision {
	image: boolean;
	reason: "markdown" | "length" | null;
}

const HEADING_RE = /^#{1,6}\s/;
const LIST_RE = /^[-*+]\s/;
const ORDERED_LIST_RE = /^\d+\.\s/;
const QUOTE_RE = /^>\s/;
const INDENT_CODE_RE = /^(?: {4}|\t)/;

/**
 * Markdown 特征判定（够用即可，不过度设计）。命中任一即「有格式」：
 *   - 行首 `#`~`######` + 空白（标题；行中出现的 `C#` 不算）
 *   - ``` 或 ~~~ 围栏
 *   - `**` / `__`（粗体，行内任意位置）
 *   - 行首 `- ` / `* ` / `+ `（无序列表）
 *   - 行首 `\d+. `（有序列表）
 *   - 行首 `> `（引用）
 *   - 行内反引号 `` ` ``
 *   - 行内表格竖线 `|`
 *   - 行首 4 空格 / Tab 缩进（代码块）
 * 注意：单个连字符（如 "a-b"）不是列表特征，不算格式。
 */
export function hasMarkdownFeatures(text: string): boolean {
	const lines = String(text ?? "").split("\n");
	for (const line of lines) {
		if (HEADING_RE.test(line)) return true;
		if (LIST_RE.test(line)) return true;
		if (ORDERED_LIST_RE.test(line)) return true;
		if (QUOTE_RE.test(line)) return true;
		if (INDENT_CODE_RE.test(line)) return true;
		if (line.includes("```") || line.includes("~~~")) return true;
		if (line.includes("**") || line.includes("__")) return true;
		if (line.includes("`")) return true;
		if (line.includes("|")) return true;
	}
	return false;
}

/** 判定一条回复正文该发文字还是转图片。空串/纯空白按调用方既有逻辑处理（不渲染）。 */
export function shouldRenderReplyImage(text: string): ReplyImageDecision {
	const body = String(text ?? "");
	if (hasMarkdownFeatures(body)) return { image: true, reason: "markdown" };
	if (body.length > REPLY_IMAGE_MIN_CHARS) return { image: true, reason: "length" };
	return { image: false, reason: null };
}
