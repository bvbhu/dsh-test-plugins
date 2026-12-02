import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AS_ONE_HOME_ENV,
	BINDINGS_ENV,
	DEFAULT_WAKE_WORDS,
	asOneHome,
	bindingFor,
	bindingPromptPrefixOf,
	bindingsFilePath,
	chatKeyOf,
	formatInterval,
	loadBindings,
	matchWakeWord,
	modeDescKeyOf,
	modeDescTextOf,
	modePersonaKeyOf,
	modePersonaPrefixOf,
	normalizeBinding,
	parseBindings,
	parseInterval,
	parseWakeWords,
	resolveSessionRef,
	searchSessions,
	targetOfRoute,
	workspaceOfSession,
} from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";

const temps: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-bind-"));
	temps.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

describe("间隔与唤醒词", () => {
	it("间隔解析与格式化", () => {
		expect(parseInterval("90s")).toBe(90);
		expect(parseInterval("30m")).toBe(1800);
		expect(parseInterval("2h")).toBe(7200);
		expect(parseInterval("1d")).toBe(86_400);
		expect(parseInterval("600")).toBe(600);
		expect(parseInterval("abc")).toBeNull();
		expect(formatInterval(1800)).toBe("30 分钟");
	});

	it("唤醒词：数组/字符串去重，最长命中优先", () => {
		expect(parseWakeWords(["爱莉", "爱莉", "昔涟"])).toEqual(["爱莉", "昔涟"]);
		expect(parseWakeWords("爱莉，昔涟")).toEqual(["爱莉", "昔涟"]);
		expect(matchWakeWord("你好，爱莉希雅在吗", DEFAULT_WAKE_WORDS)).toBe("爱莉希雅");
		expect(matchWakeWord("HELLO ELYSIA", DEFAULT_WAKE_WORDS)).toBe("elysia");
		expect(matchWakeWord("今天天气不错", DEFAULT_WAKE_WORDS)).toBe("");
	});

	it("路由键互逆", () => {
		expect(chatKeyOf("group", "664364260")).toBe("group:664364260");
		expect(targetOfRoute("private:3187192488")).toEqual({ kind: "private", id: "3187192488" });
		expect(targetOfRoute("nope")).toBeNull();
	});
});

describe("绑定条目归一化", () => {
	it("缺省 mode=chat、无唤醒词走默认、schedule 字符串", () => {
		const { binding, error } = normalizeBinding(
			{ route: "group:1", session: "session-a", schedule: "30m" },
			0,
		);
		expect(error).toBe("");
		expect(binding).toMatchObject({ route: "group:1", session: "session-a", mode: "chat", wakeWords: [] });
		expect(binding!.schedule?.everySeconds).toBe(1800);
	});

	it("schedule 对象带提示词", () => {
		const { binding } = normalizeBinding(
			{ route: "private:2", session: "session-b", mode: "assistant", schedule: { every: "2h", prompt: "说一句" } },
			1,
		);
		expect(binding!.mode).toBe("personal-assistant");
		expect(binding!.schedule).toEqual({ everySeconds: 7200, prompt: "说一句" });
	});

	it("三档：chat / group-assistant / personal-assistant；旧 assistant 迁移；未知值落 chat", () => {
		expect(normalizeBinding({ route: "private:1", session: "s", mode: "chat" }, 0).binding!.mode).toBe("chat");
		expect(normalizeBinding({ route: "private:1", session: "s", mode: "group-assistant" }, 0).binding!.mode).toBe(
			"group-assistant",
		);
		expect(normalizeBinding({ route: "private:1", session: "s", mode: "personal-assistant" }, 0).binding!.mode).toBe(
			"personal-assistant",
		);
		expect(normalizeBinding({ route: "private:1", session: "s", mode: "assistant" }, 0).binding!.mode).toBe(
			"personal-assistant",
		);
		expect(normalizeBinding({ route: "private:1", session: "s", mode: "乱写" }, 0).binding!.mode).toBe("chat");
		expect(normalizeBinding({ route: "private:1", session: "s" }, 0).binding!.mode).toBe("chat");
	});

	it("workspace：非空保留，空/缺失省略", () => {
		expect(normalizeBinding({ route: "private:1", session: "s", workspace: "D:\\projects\\as-one" }, 0).binding).toMatchObject({
			workspace: "D:\\projects\\as-one",
		});
		expect(normalizeBinding({ route: "private:1", session: "s", workspace: "  " }, 0).binding).not.toHaveProperty("workspace");
		expect(normalizeBinding({ route: "private:1", session: "s" }, 0).binding).not.toHaveProperty("workspace");
	});

	it("非法 route 报错", () => {
		expect(normalizeBinding({ route: "x", session: "s" }, 0).error).toContain("route");
	});

	it("空 session 放行（用户 m08493 定案：语义 = 未配置/静默，消费方按未绑定处理）", () => {
		const result = normalizeBinding({ route: "group:1", session: "" }, 1);
		expect(result.error).toBe("");
		expect(result.binding).toMatchObject({ route: "group:1", session: "", mode: "chat" });
		// 消费方侧：resolveSessionRef("") === "" → 各唤醒/定时路径跳过该行。
		expect(resolveSessionRef("")).toBe("");
	});

	it("parseBindings 汇总错误", () => {
		const { bindings, errors } = parseBindings({
			bindings: [{ route: "private:1", session: "session-a" }, { route: "bad" }],
		});
		expect(bindings).toHaveLength(1);
		expect(errors).toHaveLength(1);
	});

	it("bindingFor 按路由取", () => {
		const { bindings } = parseBindings({ bindings: [{ route: "private:1", session: "session-a" }] });
		expect(bindingFor(bindings, "private:1")?.session).toBe("session-a");
		expect(bindingFor(bindings, "private:2")).toBeUndefined();
	});
});

describe("绑定表文件加载", () => {
	it("默认路径在 as-one 持久化根目录（~/.as-one）", () => {
		expect(asOneHome({} as NodeJS.ProcessEnv)).toContain(join(".as-one"));
		expect(bindingsFilePath({} as NodeJS.ProcessEnv)).toBe(join(asOneHome({} as NodeJS.ProcessEnv), "bot-bindings.json"));
		const custom = join(mkTmp(), "custom-root");
		expect(bindingsFilePath({ [AS_ONE_HOME_ENV]: custom } as NodeJS.ProcessEnv)).toBe(
			join(custom, "bot-bindings.json"),
		);
		expect(bindingsFilePath({ [BINDINGS_ENV]: "X:/exact.json" } as NodeJS.ProcessEnv)).toBe("X:/exact.json");
	});

	it("文件不存在 → 自动写模板；随后按内容热读", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		const first = loadBindings(env);
		expect(first.bindings).toEqual([]);
		writeFileSync(
			file,
			JSON.stringify({ bindings: [{ route: "private:3187192488", session: "session-x", mode: "chat" }] }, null, 2),
			"utf8",
		);
		const second = loadBindings(env);
		expect(second.bindings).toHaveLength(1);
		expect(second.bindings[0]!.route).toBe("private:3187192488");
	});

	it("损坏 JSON → 空表 + 错误，不抛异常", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		writeFileSync(file, "{ not json", "utf8");
		const result = loadBindings({ [BINDINGS_ENV]: file } as NodeJS.ProcessEnv);
		expect(result.bindings).toEqual([]);
		expect(result.errors[0]).toContain("解析失败");
	});
});

describe("会话引用解析", () => {
	function homeWithSession(id: string, title = "", cwd = ""): string {
		const home = mkTmp();
		mkdirSync(join(home, "sessions", "slug-a", id), { recursive: true });
		if (title !== "" || cwd !== "") {
			const proj = join(home, "storages", "session_projcache", "sessions");
			mkdirSync(proj, { recursive: true });
			writeFileSync(
				join(proj, `${id}.json`),
				JSON.stringify({
					record: {
						rows: { title: { ver: 1, seq: 1, val: title } },
						identity: cwd !== "" ? { cwd } : {},
					},
				}),
				"utf8",
			);
		}
		return home;
	}

	it("全 ID / 唯一前缀 / 标题都能解析", () => {
		const home = homeWithSession("session-abc12345", "键盘调试");
		const env = { DSH_HOME: home } as NodeJS.ProcessEnv;
		expect(resolveSessionRef("session-abc12345", env)).toBe("session-abc12345");
		expect(resolveSessionRef("session-abc", env)).toBe("session-abc12345");
		expect(resolveSessionRef("键盘调试", env)).toBe("session-abc12345");
		expect(resolveSessionRef("不存在", env)).toBe("");
	});

	it("工作区：projcache cwd 优先；缺 cwd 回退 slug 解码", () => {
		const home = mkTmp();
		mkdirSync(join(home, "sessions", "slug-a", "session-cwd0001"), { recursive: true });
		mkdirSync(join(home, "sessions", "--D-projects-as-one--", "session-slugonly"), { recursive: true });
		const proj = join(home, "storages", "session_projcache", "sessions");
		mkdirSync(proj, { recursive: true });
		writeFileSync(
			join(proj, "session-cwd0001.json"),
			JSON.stringify({ record: { identity: { cwd: "D:\\projects\\as-one" } } }),
			"utf8",
		);
		const env = { DSH_HOME: home } as NodeJS.ProcessEnv;
		expect(workspaceOfSession("session-cwd0001", env)).toBe("D:\\projects\\as-one");
		expect(workspaceOfSession("session-slugonly", env)).toBe("D-projects-as-one");
		expect(workspaceOfSession("session-不存在", env)).toBe("");
		expect(workspaceOfSession("", env)).toBe("");
	});

	it("searchSessions 结果带工作区", () => {
		const home = homeWithSession("session-sr00001", "标题甲", "D:\\projects\\bot");
		const env = { DSH_HOME: home } as NodeJS.ProcessEnv;
		const hits = searchSessions("标题甲", env);
		expect(hits).toHaveLength(1);
		expect(hits[0]).toMatchObject({ id: "session-sr00001", title: "标题甲", workspace: "D:\\projects\\bot" });
	});
});

describe("模式说明 / 模式人设改读 bot_setting（用户 2026-12-01 定案）", () => {
	it("键映射：desc 按模式；聊天人设按来源 bot（dsh→bot.channel.qqbot.persona，yunzai→bot.mhy.persona）", () => {
		expect(modeDescKeyOf("chat")).toBe("bot.mode.chat.desc");
		// 2026-12-02 修复（task-52）：设置页写的是 bot.mode.assistant.desc / bot.mode.super.desc，
		// 之前直接拼 mode 值拼出 bot.mode.group-assistant.desc，用户配置永远读不到。
		expect(modeDescKeyOf("group-assistant")).toBe("bot.mode.assistant.desc");
		expect(modeDescKeyOf("personal-assistant")).toBe("bot.mode.super.desc");
		// 用户 2026-12-01 定案（batch2 §三.3）：聊天人设按入站来源 bot 决定键。
		expect(modePersonaKeyOf("chat", "dsh")).toBe("bot.channel.qqbot.persona");
		expect(modePersonaKeyOf("chat", "yunzai")).toBe("bot.mhy.persona");
		expect(modePersonaKeyOf("chat")).toBe("bot.channel.qqbot.persona"); // 缺省 dsh
		expect(modePersonaKeyOf("group-assistant")).toBe("bot.mode.assistant.persona");
		expect(modePersonaKeyOf("personal-assistant")).toBe("bot.mode.super.persona");
	});

	it("desc：设置页文本优先；未配置回落内置默认", () => {
		const settings = (key: string) => (key === "bot.mode.chat.desc" ? "自定义聊天说明" : undefined);
		expect(modeDescTextOf("chat", { settings })).toBe("自定义聊天说明");
		expect(modeDescTextOf("group-assistant", { settings })).toContain("群助理"); // 内置默认
		expect(modeDescTextOf("chat", { settings: () => "  " })).toContain("QQ"); // 空白 → 内置
	});

	it("端到端：settings 提供 bot.mode.super.desc 时 personal-assistant 返回该值（不再回落内置默认）", () => {
		const settings = (key: string) => (key === "bot.mode.super.desc" ? "超级助理说明" : undefined);
		expect(modeDescTextOf("personal-assistant", { settings })).toBe("超级助理说明");
		// group-assistant 同样走 bot.mode.assistant.desc
		const settings2 = (key: string) => (key === "bot.mode.assistant.desc" ? "群助理说明" : undefined);
		expect(modeDescTextOf("group-assistant", { settings: settings2 })).toBe("群助理说明");
	});

	it("模式人设：文件名从 personas 目录读内容并包【人设】；空/不存在 → 空串", () => {
		const home = mkTmp();
		const personas = join(home, "personas");
		mkdirSync(personas, { recursive: true });
		writeFileSync(join(personas, "助手.md"), "你是助理。", "utf8");
		const settings = (key: string) =>
			key === "bot.mode.assistant.persona" ? "助手.md" : key === "bot.mode.super.persona" ? "不存在.md" : undefined;
		expect(modePersonaPrefixOf("group-assistant", { settings, personasDir: personas })).toBe("【人设】\n你是助理。\n\n");
		expect(modePersonaPrefixOf("personal-assistant", { settings, personasDir: personas })).toBe(""); // 文件不存在
		expect(modePersonaPrefixOf("chat", { settings, personasDir: personas })).toBe(""); // 未配置
	});

	it("bindingPromptPrefixOf 接入 bot_setting：模式说明+人设两段；绑定字段仍最高优先", () => {
		const home = mkTmp();
		const personas = join(home, "personas");
		mkdirSync(personas, { recursive: true });
		writeFileSync(join(personas, "聊天.md"), "聊天人设", "utf8");
		const settings = (key: string) =>
			({ "bot.mode.chat.desc": "聊天说明", "bot.channel.qqbot.persona": "聊天.md" })[key as string];
		const binding = {
			route: "private:1",
			session: "s",
			mode: "chat",
			wakeWords: [],
			schedule: null,
		} as BotBinding;
		// 来源 bot=dsh → 聊天人设键 bot.channel.qqbot.persona
		const text = bindingPromptPrefixOf(binding, { settings, personasDir: personas, bot: "dsh" });
		expect(text).toContain("【模式说明】\n聊天说明");
		expect(text).toContain("【人设】\n聊天人设");

		// personaSegmentOverride 优先（「完整注入一次」由调用方控制）
		expect(bindingPromptPrefixOf(binding, { settings, personasDir: personas, bot: "dsh", personaSegmentOverride: "" })).toBe(
			"【模式说明】\n聊天说明\n\n",
		);

		// 绑定级 personaPath="" 显式不注入 → 覆盖模式人设；modePromptPath="" 不注入模式段
		const override = bindingPromptPrefixOf({ ...binding, personaPath: "", modePromptPath: "" }, { settings, personasDir: personas });
		expect(override).toBe("");
	});
});