import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	AS_ONE_HOME_ENV,
	BINDINGS_ENV,
	DEFAULT_MODE_PROMPT,
	DEFAULT_WAKE_WORDS,
	asOneHome,
	bindingFor,
	bindingPromptPrefixOf,
	bindingsFilePath,
	chatKeyOf,
	formatInterval,
	isSubagentSession,
	listAllSessions,
	listWorkspaces,
	loadBindings,
	matchWakeWord,
	normalizeBinding,
	parseBindings,
	parseInterval,
	parseWakeWords,
	resolveSessionRef,
	searchSessions,
	targetOfRoute,
	upsertBinding,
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
	it("缺省无唤醒词走默认、schedule 字符串", () => {
		const { binding, error } = normalizeBinding(
			{ route: "group:1", session: "session-a", schedule: "30m" },
			0,
		);
		expect(error).toBe("");
		expect(binding).toMatchObject({ route: "group:1", session: "session-a", wakeWords: [] });
		expect(binding!.schedule?.everySeconds).toBe(1800);
	});

	it("schedule 对象带提示词", () => {
		const { binding } = normalizeBinding(
			{ route: "private:2", session: "session-b", schedule: { every: "2h", prompt: "说一句" } },
			1,
		);
		expect(binding!.schedule).toEqual({ everySeconds: 7200, prompt: "说一句" });
	});

	it("旧文件里的 mode 字段被忽略（用户 m25000 定案删档位，现存绑定表不必手工清理）", () => {
		for (const mode of ["chat", "group-assistant", "personal-assistant", "assistant", "乱写"]) {
			const { binding, error } = normalizeBinding({ route: "private:1", session: "s", mode }, 0);
			expect(error).toBe("");
			expect(binding).not.toHaveProperty("mode");
		}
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
		expect(result.binding).toMatchObject({ route: "group:1", session: "" });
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

describe("upsertBinding（未绑定自动建会话写回绑定表）", () => {
	it("新 route 追加一行，其它行与 _说明/_示例 原样保留", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		writeFileSync(
			file,
			JSON.stringify({
				_说明: ["保留我"],
				_示例: { route: "private:<QQ号>" },
				bindings: [{ route: "group:1", session: "session-old", wakeWords: ["爱莉"] }],
			}),
			"utf8",
		);
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		const result = upsertBinding("private:2", "session-new", env);
		expect(result.ok).toBe(true);
		const doc = JSON.parse(readFileSync(file, "utf8")) as Record<string, unknown>;
		expect(doc._说明).toEqual(["保留我"]);
		expect(doc._示例).toEqual({ route: "private:<QQ号>" });
		// 其它行的手写扩展字段（wakeWords）不得被 normalizeBinding 洗掉；
		// 新行写最小完整形状（缺省值显式落地，与模板同形）。
		expect(doc.bindings).toEqual([
			{ route: "group:1", session: "session-old", wakeWords: ["爱莉"] },
			{ route: "private:2", session: "session-new", wakeWords: [], schedule: null },
		]);
	});

	it("同 route 已存在 → 替换 session 但保留该行其它字段（不清唤醒词/定时）", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		writeFileSync(
			file,
			JSON.stringify({
				bindings: [
					{ route: "private:1", session: "old", wakeWords: ["爱莉"], schedule: { everySeconds: 1800, prompt: "说话" }, personaPath: "a.md" },
				],
			}),
			"utf8",
		);
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		expect(upsertBinding("private:1", "new", env).ok).toBe(true);
		const doc = JSON.parse(readFileSync(file, "utf8")) as { bindings: Array<Record<string, unknown>> };
		// 只换 session；同一路由的唤醒词/定时/人设在重新绑定时必须留着。
		expect(doc.bindings).toEqual([
			{
				route: "private:1",
				session: "new",
				wakeWords: ["爱莉"],
				schedule: { everySeconds: 1800, prompt: "说话" },
				personaPath: "a.md",
			},
		]);
	});

	it("同 route 重复写同一行不会产生重复（幂等）", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		expect(upsertBinding("private:1", "s1", env).ok).toBe(true);
		expect(upsertBinding("private:1", "s1", env).ok).toBe(true);
		const doc = JSON.parse(readFileSync(file, "utf8")) as { bindings: unknown[] };
		expect(doc.bindings).toHaveLength(1);
	});

	it("绑定表损坏 → 如实报错且**不覆盖**文件（绝不丢用户全部绑定）", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		writeFileSync(file, "{ 坏掉的", "utf8");
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		const result = upsertBinding("private:1", "session-new", env);
		expect(result.ok).toBe(false);
		expect(result.error).toContain("解析失败");
		expect(readFileSync(file, "utf8")).toBe("{ 坏掉的");
	});

	it("非法 route / 空 session → 拒绝且不写盘", () => {
		const dir = mkTmp();
		const file = join(dir, "bot-bindings.json");
		const env = { [BINDINGS_ENV]: file } as NodeJS.ProcessEnv;
		expect(upsertBinding("nope", "s", env).ok).toBe(false);
		expect(upsertBinding("private:1", "  ", env).ok).toBe(false);
		expect(existsSync(file)).toBe(false);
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

describe("提示词前缀：模式说明按绑定 / 聊天人设按来源 bot（用户 2026-12-04 m25000 删档位）", () => {
	it("端到端：缺省不注入模式说明；modePromptPath 文件仍注入；人设由调用方以 personaSegmentOverride 传入", () => {
		const home = mkTmp();
		const personas = join(home, "personas");
		mkdirSync(personas, { recursive: true });
		writeFileSync(join(personas, "聊天.md"), "聊天人设", "utf8");
		writeFileSync(join(home, "说明.md"), "自定义说明", "utf8");
		const settings = (key: string) => ({ "bot.channel.qqbot.persona": "聊天.md" })[key as string];
		const binding = { route: "private:1", session: "s", wakeWords: [], schedule: null } as BotBinding;
		// resolveBindingPath 的相对名按 AS_ONE_HOME 解析，需把它指到临时 home。
		const prevHome = process.env.AS_ONE_HOME;
		process.env.AS_ONE_HOME = home;
		try {
			// 生产接线（bot-dsh-chat 的 promptPrefixOf）：人设段由 personaInjector 决定
			// 「注入一次」后以 personaSegmentOverride 传入 —— 本函数自己不读 personas 目录。
			const injected = "【人设】\n聊天人设\n\n";
			const opts = { settings, personasDir: personas, bot: "dsh" as const, personaSegmentOverride: injected };

			// 2026-12-16 用户定案：缺省（modePromptPath undefined）不注入模式段 ——
			// 既无「【模式说明】」header，也无旧内置文案；只剩人设段。
			const text = bindingPromptPrefixOf(binding, opts);
			expect(text).not.toContain("【模式说明】");
			expect(text).not.toContain("你正在通过 QQ 与真人对话");
			expect(text.endsWith(injected)).toBe(true);

			// 绑定 modePromptPath 文件替换内置说明（人设仍在后）
			const custom = bindingPromptPrefixOf({ ...binding, modePromptPath: "说明.md" }, opts);
			expect(custom.startsWith("【模式说明】\n自定义说明\n\n")).toBe(true);
			expect(custom.endsWith(injected)).toBe(true);

			// 未提供 override 时回落全局默认（这里没给 → 两段都不注入 → 空串）
			expect(bindingPromptPrefixOf(binding, { settings, personasDir: personas, bot: "dsh" })).toBe("");

			// 绑定级 personaPath 非空：本绑定自己的文件
			const own = bindingPromptPrefixOf({ ...binding, personaPath: "说明.md" }, { settings, personasDir: personas, bot: "dsh" });
			expect(own).toContain("自定义说明");

			// 绑定级 personaPath="" 显式不注入；modePromptPath="" 不注入模式段 → 空串
			expect(bindingPromptPrefixOf({ ...binding, personaPath: "", modePromptPath: "" }, opts)).toBe("");
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME;
			else process.env.AS_ONE_HOME = prevHome;
		}
	});
});

describe("内置模式说明已归零（2026-12-16 用户定案：行为与自带预设完全一致）", () => {
	it("DEFAULT_MODE_PROMPT 为空串；缺省不注入；显式文件仍注入；\"\" 不注入；人设段不受影响", () => {
		// ① 常量本身为空（保留名字只为兼容引用 + 历史定案链，别再填文案）。
		expect(DEFAULT_MODE_PROMPT).toBe("");
		// ② modePromptPath undefined ⇒ 不含「【模式说明】」也不含旧内置文案。
		const binding = { route: "private:2", session: "s2", wakeWords: [], schedule: null } as BotBinding;
		const bare = bindingPromptPrefixOf(binding);
		expect(bare).not.toContain("【模式说明】");
		expect(bare).not.toContain("你正在通过 QQ 与真人对话");
		expect(bare).toBe("");
		// ③ modePromptPath="" ⇒ 不注入（与 undefined 现在同义，逐字空串）。
		expect(bindingPromptPrefixOf({ ...binding, modePromptPath: "" })).toBe("");
		// ④ 显式文件 ⇒ 仍注入该文件内容 + 【模式说明】 header（唯一会注入的形态）。
		const home = mkTmp();
		const prevHome = process.env.AS_ONE_HOME;
		process.env.AS_ONE_HOME = home;
		try {
			writeFileSync(join(home, "mode.md"), "显式模式说明", "utf8");
			const custom = bindingPromptPrefixOf({ ...binding, modePromptPath: "mode.md" });
			expect(custom.startsWith("【模式说明】\n显式模式说明\n\n")).toBe(true);
			// ⑤ 人设段逐字不变：personaPath 文件照旧带【人设】header；显式模式段仍在其前。
			writeFileSync(join(home, "p.md"), "我的角色", "utf8");
			const both = bindingPromptPrefixOf({ ...binding, modePromptPath: "mode.md", personaPath: "p.md" });
			expect(both.startsWith("【模式说明】\n显式模式说明\n\n")).toBe(true);
			expect(both.endsWith("【人设】\n我的角色\n\n")).toBe(true);
			// personaPath="" 仍显式不注入人设（逐字不变）。
			expect(bindingPromptPrefixOf({ ...binding, personaPath: "" })).toBe("");
		} finally {
			if (prevHome === undefined) delete process.env.AS_ONE_HOME;
			else process.env.AS_ONE_HOME = prevHome;
		}
	});
});

/**
 * 会话识别数据源修正（用户 m21113 实测：`/列表` 报 588，实际不到 100）。
 *
 * 权威口径（2026-12-05 读 DSH 安装内实现核对，不靠猜）：
 * - 「会话存在」= `~/.dsh/sessions/<slug>/<id>/session[.vN].jsonl[.zstd]` 这份落盘日志；
 *   projcache 只是投影缓存，用户手删日志/目录后条目仍留着 → 必须**以磁盘为准**。
 * - 目录名两种都有：`session-<uuid>` 与**裸 `<uuid>`**。
 * - 子代理：projcache `rows.subagent.val.identity` 优先，缺条目时读会话头
 *   `origin:"subagent"` / `delegationDepth>0` 兜底。
 * - 已归档：`~/.dsh/storages/workspace.json` 的 `global.archivedSessionIds`
 *   （归档**不删日志**，所以必须显式排除）。
 */
describe("会话索引：以磁盘真实会话为准（m21113）", () => {
	/** 造 projcache 条目（title/cwd；subagent=true 写 identity）。 */
	function writeProj(
		home: string,
		items: Array<{ id: string; title?: string; cwd?: string; subagent?: boolean }>,
	): void {
		const proj = join(home, "storages", "session_projcache", "sessions");
		mkdirSync(proj, { recursive: true });
		for (const it of items) {
			const rows: Record<string, unknown> = {
				title: { ver: 1, seq: 1, val: it.title ?? "" },
				subagent: it.subagent
					? { ver: 2, seq: 1, val: { identity: { mode: "continuable" } } }
					: { ver: 2, seq: 1, val: {} },
			};
			writeFileSync(
				join(proj, `${it.id}.json`),
				JSON.stringify({ record: { rows, identity: it.cwd !== undefined ? { cwd: it.cwd } : {} } }),
				"utf8",
			);
		}
	}
	/** 写 workspace.json 的归档集合（DSH 的归档真源）。 */
	function writeArchived(home: string, ids: string[]): void {
		mkdirSync(join(home, "storages"), { recursive: true });
		writeFileSync(
			join(home, "storages", "workspace.json"),
			JSON.stringify({ global: { archivedSessionIds: ids } }),
			"utf8",
		);
	}
	/** 新布局会话目录：目录名 = 会话 id，里面放一份明文 JSONL 日志（首行=会话头）。 */
	function mkSessionDir(home: string, slug: string, id: string, header: Record<string, unknown> = {}): string {
		const dir = join(home, "sessions", slug, id);
		mkdirSync(dir, { recursive: true });
		const line = JSON.stringify({
			type: "session",
			version: 4,
			id,
			createdAt: 1,
			isSeeded: false,
			delegationDepth: 0,
			...header,
		});
		writeFileSync(join(dir, "session.v4.jsonl"), `${line}\n`, "utf8");
		return dir;
	}
	const envOf = (home: string): NodeJS.ProcessEnv => ({ DSH_HOME: home } as NodeJS.ProcessEnv);

	it("projcache 有条目但磁盘没有会话目录 → 不计入（幽灵条目）", () => {
		const home = mkTmp();
		writeProj(home, [
			{ id: "session-ghost1", title: "幽灵一号", cwd: "D:\\projects\\gone" },
			{ id: "session-ghost2", title: "幽灵二号" },
		]);
		expect(listAllSessions(envOf(home))).toEqual([]);
		// 幽灵条目也不该被搜索/前缀解析命中（绑定到一个不存在的会话等于静默失效）。
		expect(searchSessions("幽灵", envOf(home))).toEqual([]);
		expect(resolveSessionRef("session-ghost1", envOf(home))).toBe("");
	});

	it("裸 uuid 与 session- 前缀两种目录名都认（旧代码只扫 session- 会漏掉裸 uuid）", () => {
		const home = mkTmp();
		const bare = "59aef3e5-0a30-458e-afff-cc2b037b64b2";
		mkSessionDir(home, "--D-projects-as-one--", bare);
		mkSessionDir(home, "--D-projects-as-one--", "session-prefixed1");
		writeProj(home, [
			{ id: bare, title: "裸 uuid 会话", cwd: "D:\\projects\\as-one" },
			{ id: "session-prefixed1", title: "带前缀会话", cwd: "D:\\projects\\as-one" },
		]);
		const ids = listAllSessions(envOf(home)).map((s) => s.id);
		expect(ids).toContain(bare);
		expect(ids).toContain("session-prefixed1");
		expect(ids).toHaveLength(2);
	});

	it("子代理（projcache rows.subagent.val.identity）→ 排除", () => {
		const home = mkTmp();
		mkSessionDir(home, "--tmp--", "session-sub1");
		mkSessionDir(home, "--tmp--", "session-user1");
		writeProj(home, [
			{ id: "session-sub1", title: "子代理", subagent: true },
			{ id: "session-user1", title: "真会话" },
		]);
		const env = envOf(home);
		expect(listAllSessions(env).map((s) => s.id)).toEqual(["session-user1"]);
		expect(isSubagentSession("session-sub1", env)).toBe(true);
		expect(isSubagentSession("session-user1", env)).toBe(false);
	});

	it("子代理（projcache 缺条目 → 读会话头 origin/delegationDepth 兜底）→ 排除", () => {
		const home = mkTmp();
		mkSessionDir(home, "--tmp--", "session-headsub", { origin: "subagent", delegationDepth: 1 });
		mkSessionDir(home, "--tmp--", "session-plain");
		// 故意不写 projcache：只能靠解压/读取会话头判定。
		const env = envOf(home);
		expect(listAllSessions(env).map((s) => s.id)).toEqual(["session-plain"]);
		expect(isSubagentSession("session-headsub", env)).toBe(true);
	});

	it("已归档（workspace.json global.archivedSessionIds）→ 排除", () => {
		const home = mkTmp();
		mkSessionDir(home, "--tmp--", "session-archived1");
		mkSessionDir(home, "--tmp--", "session-live1");
		writeProj(home, [
			{ id: "session-archived1", title: "归档了" },
			{ id: "session-live1", title: "在用的" },
		]);
		writeArchived(home, ["session-archived1"]);
		expect(listAllSessions(envOf(home)).map((s) => s.id)).toEqual(["session-live1"]);
	});

	it("as-one 自建 qq-* 桥接会话 → 不进 /列表，但工作区仍可被「选位置」列出", () => {
		const home = mkTmp();
		// 目录名是 encodeSegment(id)：`:` → `~003A`。
		mkSessionDir(home, "_no-cwd", "qq-chat~003Aprivate~003A3187192488");
		mkSessionDir(home, "--tmp--", "session-real1");
		writeProj(home, [{ id: "session-real1", title: "真会话", cwd: "D:\\projects\\real" }]);
		const env = envOf(home);
		const ids = listAllSessions(env).map((s) => s.id);
		expect(ids).toEqual(["session-real1"]);
		// qq-* 的目录名解码回真实 id（`:` 还原）—— 不会以编码形态混进来。
		expect(ids).not.toContain("qq-chat~003Aprivate~003A3187192488");
		// 工作区列表不受过滤影响（qq-* 那个会话没有 cwd → 只有真会话的工作区）。
		expect(listWorkspaces(env)).toContain("D:\\projects\\real");
	});

	it("排序：最近活跃倒序（会话日志 mtime），同时间戳按标题再按 id", () => {
		const home = mkTmp();
		const older = mkSessionDir(home, "--tmp--", "session-old");
		const newer = mkSessionDir(home, "--tmp--", "session-new");
		writeProj(home, [
			{ id: "session-old", title: "乙" },
			{ id: "session-new", title: "甲" },
		]);
		const base = new Date(Date.now() - 5 * 60_000);
		utimesSync(join(older, "session.v4.jsonl"), base, base);
		utimesSync(join(newer, "session.v4.jsonl"), new Date(base.getTime() + 60_000), new Date(base.getTime() + 60_000));
		const list = listAllSessions(envOf(home));
		expect(list.map((s) => s.id)).toEqual(["session-new", "session-old"]);
		expect(list[0]!.updatedAt).toBeGreaterThan(list[1]!.updatedAt!);
	});
});