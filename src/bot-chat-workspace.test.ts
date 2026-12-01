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

describe("workspaceDirFor（§D1 按 bot 分目录）", () => {
	it("dsh / yunzai 各一个子目录；尾部斜杠归一", () => {
		expect(workspaceDirFor("D:\\ws", "dsh")).toBe(join("D:\\ws", "dsh"));
		expect(workspaceDirFor("D:\\ws", "yunzai")).toBe(join("D:\\ws", "yunzai"));
		expect(workspaceDirFor("D:\\ws\\", "dsh")).toBe(join("D:\\ws", "dsh"));
	});

	it("空工作区 → 空串", () => {
		expect(workspaceDirFor("", "dsh")).toBe("");
	});
});

describe("autoSessionTitleOf（§D2 标题规则）", () => {
	it("群聊：有群号 → 群(号)；没有群号 → 群<openid 前 8>", () => {
		expect(autoSessionTitleOf("group:123456789", { bot: "yunzai" })).toBe("群(123456789)");
		expect(autoSessionTitleOf("group:ABCDEFGHIJKLMNOP", { bot: "dsh" })).toBe("群ABCDEFGH");
	});

	it("私聊：有昵称 → 昵称(号)；没昵称有号 → openid(号)；都没有 → 私聊<前8>", () => {
		expect(autoSessionTitleOf("private:123456789", { bot: "yunzai", nick: "小明" })).toBe("小明(123456789)");
		expect(autoSessionTitleOf("private:123456789", { bot: "yunzai" })).toBe("123456789(123456789)");
		expect(autoSessionTitleOf("private:ABCDEFGHIJKLMNOP", { bot: "dsh" })).toBe("私聊ABCDEFGH");
	});

	it("autoSessionTargetId 取冒号后的 id", () => {
		expect(autoSessionTargetId("private:abc")).toBe("abc");
		expect(autoSessionTargetId("group:xyz")).toBe("xyz");
	});
});

describe("自动会话表文件（§E3）", () => {
	it("路径在 ~/.as-one/bot-auto-sessions.json（尊重 AS_ONE_HOME）", () => {
		expect(autoSessionsFilePath({ AS_ONE_HOME: "D:\\home" })).toBe(
			join("D:\\home", "bot-auto-sessions.json"),
		);
	});

	it("读写往返；坏文件/缺失 → 空对象", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-auto-"));
		const env = { AS_ONE_HOME: home };
		writeAutoSessionsFile({ "private:a": "s1", "group:b": "s2" }, env);
		expect(readAutoSessionsFile(env)).toEqual({ "private:a": "s1", "group:b": "s2" });
		expect(readFileSync(autoSessionsFilePath(env), "utf8")).toContain("private:a");

		writeFileSync(autoSessionsFilePath(env), "{不是JSON", "utf8");
		expect(readAutoSessionsFile(env)).toEqual({});

		writeFileSync(autoSessionsFilePath(env), JSON.stringify({ "private:c": "" }), "utf8");
		expect(readAutoSessionsFile(env)).toEqual({});
	});
});
