/**
 * 「最近一条完成通知 → 会话」跨行记录的单测（task-117 补充单，lead m06651）。
 *
 * 覆盖要点：按 route 隔离（A 的通知不串到 B）、空值忽略、清理。
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
	clearNoticeSessions,
	noticeSessionOf,
	rememberNoticeSession,
} from "./bot-notice-store.js";

describe("bot-notice-store：最近完成通知的会话记录", () => {
	beforeEach(() => {
		clearNoticeSessions();
	});

	it("记住后能读回同一个会话 id", () => {
		rememberNoticeSession("private:owner-openid-aaa", "session-a");
		expect(noticeSessionOf("private:owner-openid-aaa")).toBe("session-a");
	});

	it("按 route 隔离：A 的通知不串到 B", () => {
		rememberNoticeSession("private:owner-openid-aaa", "session-a");
		rememberNoticeSession("private:owner-openid-bbb", "session-b");
		expect(noticeSessionOf("private:owner-openid-aaa")).toBe("session-a");
		expect(noticeSessionOf("private:owner-openid-bbb")).toBe("session-b");
	});

	it("同一 route 后写覆盖前写（最近一条生效）", () => {
		rememberNoticeSession("private:owner-openid-aaa", "session-a");
		rememberNoticeSession("private:owner-openid-aaa", "session-b");
		expect(noticeSessionOf("private:owner-openid-aaa")).toBe("session-b");
	});

	it("没有记录的 route 返回空串（不是 undefined）", () => {
		expect(noticeSessionOf("private:nobody")).toBe("");
	});

	it("空 route / 空 sessionId 一律忽略", () => {
		rememberNoticeSession("", "session-a");
		rememberNoticeSession("   ", "session-a");
		rememberNoticeSession("private:owner-openid-aaa", "");
		rememberNoticeSession("private:owner-openid-aaa", "   ");
		expect(noticeSessionOf("")).toBe("");
		expect(noticeSessionOf("private:owner-openid-aaa")).toBe("");
	});

	it("clear 后读回空串", () => {
		rememberNoticeSession("private:owner-openid-aaa", "session-a");
		clearNoticeSessions();
		expect(noticeSessionOf("private:owner-openid-aaa")).toBe("");
	});
});
