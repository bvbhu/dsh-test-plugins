/**
 * batch5 §D：工作区键/目录/会话标题 + 自动会话表文件测试。
 */
import { mkdtempSync, readFileSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import {
	CHAT_WORKSPACE_KEY,
	LEGACY_CHAT_WORKSPACE_KEY,
	autoSessionTargetId,
	autoSessionTitleOf,
	autoSessionsFilePath,
	readAutoSessionsFile,
	resolveChatWorkspace,
	workspaceDirFor,
	writeAutoSessionsFile,
} from "./bot-chat-workspace.js";

describe("resolveChatWorkspace（§D1 键改名 + 兼容读）", () => {
	it("新键非空优先；新键为空回退旧键", () => {
		expect(
			resolveChatWorkspace((k) =>
				k === CHAT_WORKSPACE_KEY ? "D:\\new" : k === LEGACY_CHAT_WORKSPACE_KEY ? "D:\\old" : undefined,
			),
		).toBe("D:\\new");
		expect(
			resolveChatWorkspace((k) => (k === LEGACY_CHAT_WORKSPACE_KEY ? "D:\\old" : undefined)),
		).toBe("D:\\old");
	});

	it("两键都空 → 空串（不启用自动会话）", () => {
		expect(resolveChatWorkspace(() => undefined)).toBe("");
		expect(resolveChatWorkspace((k) => (k === CHAT_WORKSPACE_KEY ? "  " : ""))).toBe("");
	});
});

describe("workspaceDirFor（2026-12-06 用户定案：dsh 根目录 / yunzai 不自动建会话）", () => {
	it("dsh 直接使用根目录；尾部斜杠归一", () => {
		expect(workspaceDirFor("D:\\ws", "dsh")).toBe("D:\\ws");
		expect(workspaceDirFor("D:\\ws\\", "dsh")).toBe("D:\\ws");
	});

	it("yunzai 无自动建会话功能 → 空串", () => {
		expect(workspaceDirFor("D:\\ws", "yunzai")).toBe("");
	});

	it("空工作区 → 空串", () => {
		expect(workspaceDirFor("", "dsh")).toBe("");
	});
});

describe("autoSessionTitleOf（§D2 标题规则 + 2026-12-03 m18599 昵称规则）", () => {
	it("群聊：yunzai 有群号 → 群(号)；官方帧有群名 → 群名；都没有 → 群<openid 前 8>", () => {
		expect(autoSessionTitleOf("group:123456789", { bot: "yunzai" })).toBe("群(123456789)");
		expect(autoSessionTitleOf("group:ABCDEFGHIJKLMNOP", { bot: "dsh", nick: "测试群" })).toBe("测试群");
		expect(autoSessionTitleOf("group:ABCDEFGHIJKLMNOP", { bot: "dsh" })).toBe("群ABCDEFGH");
	});

	it("私聊：yunzai 有昵称 → 昵称(号)；官方帧有昵称 → 昵称；都没有 → 私聊<前8>", () => {
		expect(autoSessionTitleOf("private:123456789", { bot: "yunzai", nick: "小明" })).toBe("小明(123456789)");
		expect(autoSessionTitleOf("private:123456789", { bot: "yunzai" })).toBe("123456789(123456789)");
		expect(autoSessionTitleOf("private:ABCDEFGHIJKLMNOP", { bot: "dsh", nick: "小明" })).toBe("小明");
		expect(autoSessionTitleOf("private:ABCDEFGHIJKLMNOP", { bot: "dsh" })).toBe("私聊ABCDEFGH");
	});

	it("autoSessionTargetId 取冒号后的 id", () => {
		expect(autoSessionTargetId("private:abc")).toBe("abc");
		expect(autoSessionTargetId("group:xyz")).toBe("xyz");
	});
});

describe("自动会话表文件（§E3 + 2026-12-03 m18599 retitled 条目）", () => {
	it("路径在 ~/.as-one/bot-auto-sessions.json（尊重 AS_ONE_HOME）", () => {
		expect(autoSessionsFilePath({ AS_ONE_HOME: "D:\\home" })).toBe(
			join("D:\\home", "bot-auto-sessions.json"),
		);
	});

	it("读写往返（条目形态）；旧纯字符串值兼容；坏文件/缺失 → 空对象", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-auto-"));
		const env = { AS_ONE_HOME: home };
		writeAutoSessionsFile(
			{ "private:a": { sessionId: "s1", retitled: true }, "group:b": { sessionId: "s2" } },
			env,
		);
		expect(readAutoSessionsFile(env)).toEqual({
			"private:a": { sessionId: "s1", retitled: true },
			"group:b": { sessionId: "s2" },
		});
		expect(readFileSync(autoSessionsFilePath(env), "utf8")).toContain("private:a");

		// 旧形态：value 是纯字符串 sessionId → 读时包成条目（retitled 不存在）。
		writeFileSync(autoSessionsFilePath(env), JSON.stringify({ "private:c": "s3" }), "utf8");
		expect(readAutoSessionsFile(env)).toEqual({ "private:c": { sessionId: "s3" } });

		writeFileSync(autoSessionsFilePath(env), "{不是JSON", "utf8");
		expect(readAutoSessionsFile(env)).toEqual({});

		writeFileSync(autoSessionsFilePath(env), JSON.stringify({ "private:c": { sessionId: "" } }), "utf8");
		expect(readAutoSessionsFile(env)).toEqual({});
	});
});
