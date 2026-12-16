/**
 * 「最近一条完成通知 → 会话」跨行记录的单测（task-117 补充单，lead m06651）。
 *
 * 覆盖要点：按 route 隔离（A 的通知不串到 B）、空值忽略、清理。
 */
import { beforeEach, describe, expect, it } from "vitest";
import {
	activeNoticeUntilOf,
	clearActiveNotice,
	clearActiveNotices,
	clearNoticeSessions,
	noticeSessionOf,
	rememberActiveNotice,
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

/**
 * 活跃通知窗口（2026-12-16 用户报障：bot 消息被投递到两处）——
 * 窗口期内 chat 让出该 route 的入站帧，由 notify 独占；过期自动失效。
 */
describe("bot-notice-store：活跃通知窗口", () => {
	beforeEach(() => {
		clearActiveNotices();
	});

	it("写入后能读回未过期的窗口（返回 until 值）", () => {
		const until = Date.now() + 60_000;
		rememberActiveNotice("private:owner-openid-aaa", until);
		expect(activeNoticeUntilOf("private:owner-openid-aaa")).toBe(until);
	});

	it("窗口过期后自动失效（返回 0，不永久屏蔽 chat）", () => {
		rememberActiveNotice("private:owner-openid-aaa", Date.now() - 1);
		expect(activeNoticeUntilOf("private:owner-openid-aaa")).toBe(0);
	});

	it("按 route 隔离：A 的窗口不屏蔽 B", () => {
		rememberActiveNotice("private:owner-openid-aaa", Date.now() + 60_000);
		expect(activeNoticeUntilOf("private:owner-openid-aaa")).toBeGreaterThan(0);
		expect(activeNoticeUntilOf("private:owner-openid-bbb")).toBe(0);
	});

	it("群聊口径一致：group:<openid> 同样生效", () => {
		const until = Date.now() + 60_000;
		rememberActiveNotice("group:group-openid-ggg", until);
		expect(activeNoticeUntilOf("group:group-openid-ggg")).toBe(until);
	});

	it("单 route 清只清这条（别的 route 窗口保留）", () => {
		const untilA = Date.now() + 60_000;
		const untilB = Date.now() + 60_000;
		rememberActiveNotice("private:a", untilA);
		rememberActiveNotice("private:b", untilB);
		clearActiveNotice("private:a");
		expect(activeNoticeUntilOf("private:a")).toBe(0);
		expect(activeNoticeUntilOf("private:b")).toBe(untilB);
	});

	it("空 route / 非法 until 忽略", () => {
		rememberActiveNotice("", Date.now() + 60_000);
		rememberActiveNotice("  ", Date.now() + 60_000);
		rememberActiveNotice("private:a", 0);
		rememberActiveNotice("private:a", Number.NaN);
		expect(activeNoticeUntilOf("")).toBe(0);
		expect(activeNoticeUntilOf("private:a")).toBe(0);
	});

	it("clearActiveNotices 全清", () => {
		rememberActiveNotice("private:a", Date.now() + 60_000);
		rememberActiveNotice("private:b", Date.now() + 60_000);
		clearActiveNotices();
		expect(activeNoticeUntilOf("private:a")).toBe(0);
		expect(activeNoticeUntilOf("private:b")).toBe(0);
	});
});
