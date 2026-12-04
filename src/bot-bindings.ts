/**
 * QQ 路由 → DSH 会话的绑定表（配置文件维护，2026-11-27 用户定案）。
 *
 * 文件：`~/.as-one/bot-bindings.json`（与 as-one 的库/日志同目录，持久化统一存放；
 * 可用环境变量 `AS_ONE_HOME` 改根目录、`AS_ONE_BOT_BINDINGS` 直接指文件）。
 * 首次加载时若文件不存在，会自动写入一份带说明的空模板，用户按格式维护 `bindings` 列表。
 *
 * 格式：
 * {
 *   "bindings": [
 *     { "route": "private:10001", "session": "session-4ead55ce", "mode": "chat",
 *       "wakeWords": ["爱莉", "爱莉希雅"], "schedule": { "every": "30m", "prompt": "主动说一句" } }
 *   ]
 * }
 *
 * 字段：
 *   route    必填，`private:<QQ号>` 或 `group:<群号>`
 *   session  可选，会话 ID（可只写前 8 位以上的唯一前缀）或会话标题；**允许为空**
 *            （用户 m08493 定案：空 = 该路由未配置/静默，等效于没有这一行，
 *            不能唤醒、不能定时、不能跨会话；运行期消费方一律按未绑定处理）
 *   mode     'chat'（聊天档，缺省）| 'group-assistant'（群助理档）| 'personal-assistant'（个人助理档；
 *            旧值 'assistant' 按个人助理档迁移）
 *   workspace 可选，绑定会话的工作区（projcache cwd 或 slug）；面板显示「工作区短名/标题」用
 *   wakeWords 可选，聊天档群聊唤醒词；缺省用默认词表
 *   schedule 可选，定时唤醒：字符串间隔（如 "30m"）或 { every: "30m", prompt: "..." }
 *   personaPath 可选，人设文件（用户 2026-11-30 定案）：缺省 = 继承全局默认人设
 *            （bot.persona.path，chat 档旧行为）；"" = 显式不注入；非空 = 该绑定
 *            自己的文件（三档模式均可选，下一条消息热切换）。库内文件存相对名，
 *            绝对路径原样；重命名由文件库同步更新本字段。
 *   modePromptPath 可选，模式说明：缺省 = 内置默认模式说明（见 DEFAULT_MODE_PROMPTS）；
 *            "" = 显式不注入；"mode:<m>" = 指定内置说明；文件名 = 文件内容替换内置
 *            文案。与人设卡两段独立。
 *
 * 读取按 mtime 缓存：改文件后下一条消息即生效，无需重启。
 */
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";

/** 绑定档位（用户 m04768 定案：聊天 / 群助理 / 个人助理三档；旧 'assistant' 迁移为 personal-assistant）。 */
export type BotBindMode = "chat" | "group-assistant" | "personal-assistant";

/**
 * 档位用户可见显示名（用户 m08547 定案统一文案；机器 mode 值保持稳定不迁移，
 * 避免破坏既有绑定）：chat→聊天 / Chat，group-assistant→助理 / Assistant，
 * personal-assistant→超级助理 / Super Assistant。旧称「群助理 / 个人助理」
 * 仅存在于历史注释，新文案一律用新称。
 */
export function modeDisplayName(mode: BotBindMode): string {
	switch (mode) {
		case "chat":
			return "聊天 / Chat";
		case "group-assistant":
			return "助理 / Assistant";
		case "personal-assistant":
			return "超级助理 / Super Assistant";
	}
}

/** 默认唤醒词（与旧版角色卡一致；群聊命中任一即唤醒）。 */
export const DEFAULT_WAKE_WORDS = ["爱莉", "爱莉希雅", "昔涟", "elysia", "cyrene"];

/** 默认定时唤醒提示词。 */
export const DEFAULT_SCHEDULE_PROMPT = "（定时唤醒）现在主动说一句话，像平常一样自然。";

/**
 * 内置默认模式说明（用户 2026-11-30 定案：两段提示词之一，与人设卡独立）。
 * 每条投递前拼在入站文本前，告诉会话「这是 QQ 转发来的任务」以及各档位的行为约定。
 * modePromptPath 非空时文件内容替换本文案。
 */
export const DEFAULT_MODE_PROMPTS: Record<BotBindMode, string> = {
	chat: [
		"你正在通过 QQ 与真人对话：消息由 bot 转发而来，可能带引用上下文与群聊来源标记。",
		"回复要口语化、简短自然，像聊天；不必复述模式说明本身。",
		"工具调用结果照常汇报，不要向用户解释内部机制。",
		"",
	].join("\n"),
	"group-assistant": [
		"你是一个群助理：消息来自 QQ 群聊转发（可能带发送者与群号标记）。",
		"面向群里多位成员发言，回复简洁得体；被点名时优先回应点名者。",
		"工具调用结果照常汇报；不确定时先问再做，不要臆测群成员意图。",
		"",
	].join("\n"),
	"personal-assistant": [
		"你是一个超级助理：消息来自 QQ 私聊转发，服务对象是单一主人。",
		"可以主动安排与跟进事项；遇到需要其他会话/专门对话处理的任务，",
		"优先建议主人转交对应会话，而不是在本会话硬做完。",
		"工具调用结果照常汇报；回复自然、像私人助手。",
		"",
	].join("\n"),
};

/** 人设段落头（与 bot-persona 行同款：让会话明确这是设定而非用户发言）。 */
const PERSONA_HEADER = "【人设】";

/** 提示词文件内容缓存（按绝对路径 + mtime 双条件，改文件即重读）。 */
const promptFileCache = new Map<string, { mtimeMs: number; text: string }>();

/**
 * 绑定提示词文件的绝对路径：绝对路径原样；相对名按 ~/.as-one/ 解析
 * （与 bot-persona 行 resolvePath 同口径，文件库里的相对名落这里）。
 */
function resolveBindingPath(raw: string, env: NodeJS.ProcessEnv = process.env): string {
	const p = raw.trim();
	if (p === "") return "";
	return isAbsolute(p) ? p : join(asOneHome(env), p);
}

/** 读提示词文件内容（stat/读失败一律空串，静默降级，不抛给消息路径）。 */
function readPromptFile(path: string): string {
	try {
		const st = statSync(path);
		const cached = promptFileCache.get(path);
		if (cached && cached.mtimeMs === st.mtimeMs) return cached.text;
		const text = readFileSync(path, "utf8").trim();
		promptFileCache.set(path, { mtimeMs: st.mtimeMs, text });
		return text;
	} catch {
		return "";
	}
}

/** 人设文本 → 投递前缀段落（空文本不拼，避免每条消息带空头）。 */
export function personaPrefixOf(text: string): string {
	const t = String(text ?? "").trim();
	if (t === "") return "";
	return `${PERSONA_HEADER}\n${t}\n\n`;
}

/** bindingPromptPrefixOf 的注入选项（全局默认人设回落 + bot_setting 模式说明/人设）。 */
export interface BindingPromptOptions {
	/** 全局默认人设前缀（bot.persona.path 启用时的 personaPrefix()）；缺省视为无。 */
	globalPersonaPrefix?: () => string;
	/**
	 * bot_setting 读取器（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.5）：
	 * 模式说明读 `bot.mode.*.desc`，人设读 `bot.mhy.persona` /
	 * `bot.mode.assistant.persona` / `bot.mode.super.persona`。
	 * 缺省（undefined）时全部回落到内置默认/全局人设，行为不变。
	 */
	settings?: (key: string) => string | undefined;
	/** 人设文件目录（缺省 ~/.as-one/personas；文件库里的相对名落这里）。 */
	personasDir?: string;
	/**
	 * 入站来源机器人（用户 2026-12-01 定案：聊天人设按来源 bot 选键）。
	 * 缺省按 "dsh" 处理。
	 */
	bot?: "dsh" | "yunzai";
	/**
	 * 预解析的人设段落（「完整注入一次」由调用方按会话指纹控制）：
	 * 提供时直接使用（空串 = 本次不注入），覆盖内部人设来源逻辑。
	 */
	personaSegmentOverride?: string;
}

/**
 * 模式 → 设置页「模式说明」键（用户 2026-12-01 定案）。
 *
 * 2026-12-02 修复（task-52，用户 m17388 截图）：这里曾直接拼 `bot.mode.${mode}.desc`，
 * 而 BotBindMode 的值是 group-assistant / personal-assistant，拼出
 * `bot.mode.group-assistant.desc` / `bot.mode.personal-assistant.desc` ——
 * 设置页（panel/constants.ts）与 DB 实际写的是 `bot.mode.assistant.desc` /
 * `bot.mode.super.desc`，用户配置永远读不到、一直回落内置默认。
 * 与 modePersonaKeyOf 同口径特判；设置页键名不动，以它为准。
 */
export function modeDescKeyOf(mode: BotBindMode): string {
	if (mode === "group-assistant") return "bot.mode.assistant.desc";
	if (mode === "personal-assistant") return "bot.mode.super.desc";
	return `bot.mode.${mode}.desc`;
}

/** 模式 → 设置页「人设」键（聊天按来源 bot 选键；助理/超级助理按模式分列）。 */
export function modePersonaKeyOf(mode: BotBindMode, bot: "dsh" | "yunzai" = "dsh"): string {
	if (mode === "chat") return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
	return mode === "group-assistant" ? "bot.mode.assistant.persona" : "bot.mode.super.persona";
}

/** 人设文件目录：调用方注入优先，缺省 <as-one 根目录>/personas。 */
function personasDirOf(opts: BindingPromptOptions | undefined): string {
	const injected = String(opts?.personasDir ?? "").trim();
	return injected !== "" ? injected : join(asOneHome(), "personas");
}

/**
 * 模式说明文本（用户 2026-12-01 定案）：`bot.mode.*.desc` 非空优先；
 * 未配置 → 回落内置 DEFAULT_MODE_PROMPTS（保持旧行为）。
 */
export function modeDescTextOf(mode: BotBindMode, opts?: BindingPromptOptions): string {
	const raw = String(opts?.settings?.(modeDescKeyOf(mode)) ?? "").trim();
	return raw !== "" ? raw : (DEFAULT_MODE_PROMPTS[mode] ?? "");
}

/** 模式人设段落：文件名（含扩展名）→ 内容 → 【人设】段落；未配置/读不到 → 空串。 */
export function modePersonaPrefixOf(mode: BotBindMode, opts?: BindingPromptOptions): string {
	const name = String(opts?.settings?.(modePersonaKeyOf(mode, opts?.bot ?? "dsh")) ?? "").trim();
	if (name === "") return "";
	return personaPrefixOf(readPromptFile(resolveBindingPath(join(personasDirOf(opts), name))));
}

/**
 * 绑定级两段提示词前缀（用户 2026-11-30 定案：模式说明 + 人设卡，独立可配；
 * 2026-12-01 修订：模式说明改读 bot.mode.*.desc、人设改读 bot.mhy.persona /
 * bot.mode.assistant.persona / bot.mode.super.persona，绑定级字段仍最高优先）。
 *
 * - 模式说明：绑定 modePromptPath 定义时按绑定（undefined=设置页 desc / 内置、
 *   ""=不注入、"mode:<m>"=指定内置、非空=读文件）；未定义 → 设置页 desc → 内置；
 * - 人设卡：绑定 personaPath 定义时按绑定（""=不注入、非空=本绑定文件）；
 *   未定义 → 模式人设键（bot.mhy.persona / bot.mode.*.persona）→ 全局默认；
 * - 两段各自为空则不拼；文件按 mtime 缓存，下一条消息热切换。
 */
export function bindingPromptPrefixOf(binding: BotBinding, opts?: BindingPromptOptions): string {
	// undefined 与 "" 语义不同：undefined=继承设置页/内置说明，""=显式不注入模式段。
	const customMode = binding.modePromptPath === undefined ? undefined : String(binding.modePromptPath).trim();
	const modeText = customMode === undefined
		? modeDescTextOf(binding.mode, opts)
		: customMode === ""
			? ""
			: customMode.startsWith("mode:")
				? (DEFAULT_MODE_PROMPTS[customMode.slice(5) as BotBindMode] ?? DEFAULT_MODE_PROMPTS[binding.mode] ?? "")
				: readPromptFile(resolveBindingPath(customMode));
	const modeSegment = modeText !== "" ? `【模式说明】\n${modeText}\n\n` : "";
	let personaSegment = "";
	if (binding.personaPath === undefined) {
		// 用户 2026-12-01 定案：「完整注入一次」由调用方按会话指纹控制，提供
		// personaSegmentOverride 时直接采用（空串 = 本次不注入）；未提供才走内部来源。
		personaSegment =
			opts?.personaSegmentOverride !== undefined
				? opts.personaSegmentOverride
				: modePersonaPrefixOf(binding.mode, opts) || (opts?.globalPersonaPrefix?.() ?? "");
	} else if (binding.personaPath !== "") {
		personaSegment = personaPrefixOf(readPromptFile(resolveBindingPath(binding.personaPath)));
	}
	return modeSegment + personaSegment;
}

/** 一条绑定。 */
export interface BotBinding {
	route: string;
	/** 文件里写的原值（ID / 前缀 / 标题）。 */
	session: string;
	mode: BotBindMode;
	/**
	 * 绑定会话的工作区（projcache record.identity.cwd，回退 slug 目录名）。
	 * 面板显示「工作区短名/标题」用；旧绑定缺省时由 workspaceOfSession 兜底解析。
	 */
	workspace?: string;
	wakeWords: string[];
	schedule: { everySeconds: number; prompt: string } | null;
	/**
	 * 人设文件（用户 2026-11-30 定案）：缺省 = 继承全局默认人设；"" = 显式不注入；
	 * 非空 = 本绑定自己的文件（相对名按 ~/.as-one/ 解析，绝对路径原样）。
	 * 三档模式均可选，运行时按 mtime 缓存读取，下一条消息热切换。
	 */
	personaPath?: string;
	/**
	 * 模式说明文件（用户 2026-11-30 定案）：undefined = 内置默认模式说明；
	 * "" = 显式不注入模式段；"mode:<m>" = 指定内置说明；非空 = 文件内容替换内置
	 * 文案。与人设卡两段独立、各自可编辑。
	 */
	modePromptPath?: string;
}

/** 加载结果。 */
export interface BindingsLoad {
	file: string;
	bindings: BotBinding[];
	errors: string[];
}

/** 环境变量：as-one 持久化根目录（缺省 ~/.as-one，与库/日志同目录）。 */
export const AS_ONE_HOME_ENV = "AS_ONE_HOME";

/** 环境变量：绑定表路径覆盖。 */
export const BINDINGS_ENV = "AS_ONE_BOT_BINDINGS";

/** as-one 持久化根目录：AS_ONE_HOME 或 ~/.as-one。 */
export function asOneHome(env: NodeJS.ProcessEnv = process.env): string {
	const override = String(env[AS_ONE_HOME_ENV] ?? "").trim();
	return override !== "" ? override : join(homedir(), ".as-one");
}

/** 绑定表路径：<as-one 根目录>/bot-bindings.json，可被 AS_ONE_BOT_BINDINGS 覆盖。 */
export function bindingsFilePath(env: NodeJS.ProcessEnv = process.env): string {
	const override = String(env[BINDINGS_ENV] ?? "").trim();
	if (override !== "") return override;
	return join(asOneHome(env), "bot-bindings.json");
}

/** 空模板（自动创建时写入；`_说明` 为纯提示，解析时忽略）。 */
export const BINDINGS_TEMPLATE = {
	_说明: [
		"as-one 的 QQ 路由 → DSH 会话绑定表（与 as-one.db / logs 同在 ~/.as-one）。",
		"改完保存即生效（按文件修改时间热读，无需重启）。",
		"route: private:<QQ号> 或 group:<群号>；未列出的聊天不会唤醒任何会话（消息直接丢弃）。",
		"session: DSH 会话 ID（可写前 8 位以上的唯一前缀）或会话标题；留空 = 该路由静默（未配置，不能唤醒/定时/跨会话，用户 m08493 定案）。",
		"mode: chat（聊天 / Chat：私聊视为 @ 全部唤醒；群聊需 @ 或命中唤醒词）| group-assistant（助理 / Assistant：群聊需 @ 或命中唤醒词）| personal-assistant（超级助理 / Super Assistant：私聊唤醒、群聊仅 @；旧值 assistant 按此档迁移）。",
		"wakeWords / schedule 可选；schedule 支持 \"30m\" 或 { \"every\": \"30m\", \"prompt\": \"...\" }。",
	],
	_示例: {
		route: "private:<QQ号>" /* 如 private:10001 */,
		session: "session-xxxxxxxx（会话 ID 前缀或标题）",
		mode: "chat",
		wakeWords: ["爱莉", "爱莉希雅"],
		schedule: { every: "30m", prompt: "主动说一句话" },
	},
	bindings: [],
};

/** 解析间隔：90s / 30m / 2h / 1d / 纯秒数。 */
export function parseInterval(raw: string): number | null {
	const text = String(raw ?? "").trim().toLowerCase();
	const match = /^(\d+(?:\.\d+)?)\s*(s|秒|m|分|h|时|d|天)?$/.exec(text);
	if (!match) return null;
	const value = Number(match[1]);
	if (!Number.isFinite(value) || value <= 0) return null;
	const unit = match[2] ?? "s";
	const factor = unit === "m" || unit === "分" ? 60 : unit === "h" || unit === "时" ? 3600 : unit === "d" || unit === "天" ? 86_400 : 1;
	return Math.max(30, Math.round(value * factor));
}

/** 间隔 → 人读文案。 */
export function formatInterval(seconds: number): string {
	if (seconds % 86_400 === 0) return `${seconds / 86_400} 天`;
	if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
	if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
	return `${seconds} 秒`;
}

/** 唤醒词字符串/数组 → 去重词表。 */
export function parseWakeWords(raw: unknown): string[] {
	const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,，、\s]+/) : [];
	const out: string[] = [];
	const seen = new Set<string>();
	for (const item of list) {
		const word = String(item ?? "").trim();
		if (word === "") continue;
		const lower = word.toLowerCase();
		if (seen.has(lower)) continue;
		seen.add(lower);
		out.push(word);
	}
	return out;
}

/** 唤醒词匹配：大小写不敏感子串；命中取**最长**的词，未命中返回空串。 */
export function matchWakeWord(text: string, words: string[]): string {
	const haystack = String(text ?? "").toLowerCase();
	if (haystack.trim() === "") return "";
	let best = "";
	for (const word of words) {
		const needle = word.trim().toLowerCase();
		if (needle === "" || !haystack.includes(needle)) continue;
		if (needle.length > best.length) best = word;
	}
	return best;
}

/** 路由键。 */
export function chatKeyOf(messageType: "private" | "group", targetId: string): string {
	return `${messageType}:${targetId}`;
}

/**
 * 绑定引用的文件名规范化（人设/模式说明共用）：字符串 → trim；空串合法
 * （显式不注入）；否则必须是纯文件名（无分隔符、不以点开头、不含 ".."）。
 * 非法值丢弃为 undefined（回落缺省语义），不报错 —— 手写 JSON 里多写一个
 * 字段不该让整条绑定报废。
 */
function normalizeBindingFilePath(raw: unknown): string | undefined {
	if (typeof raw !== "string") return undefined;
	const v = raw.trim();
	if (v === "") return "";
	// 绝对路径原样接受（Windows 盘符或 POSIX 前导斜杠）；库内相对名允许
	// "personas/x.md" 形式（resolveBindingPath 按 ~/.as-one/ 拼接）。
	if (isAbsolute(v)) return v;
	if (v === "." || v === ".." || v.startsWith("/") || v.startsWith(".")) return undefined;
	if (/[\\]/.test(v) || /\.\./.test(v)) return undefined;
	return v;
}

/** 路由键 → {kind,id}（定时唤醒用）。 */
export function targetOfRoute(route: string): { kind: "private" | "group"; id: string } | null {
	const match = /^(private|group):(.+)$/.exec(route);
	if (!match) return null;
	return { kind: match[1] as "private" | "group", id: match[2] };
}

/** 解析一条原始绑定（可能来自用户手写，格式不符返回 null + 原因）。 */
export function normalizeBinding(raw: unknown, index: number): { binding: BotBinding | null; error: string } {
	if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
		return { binding: null, error: `bindings[${index}] 不是对象` };
	}
	const entry = raw as { route?: unknown; session?: unknown; mode?: unknown; workspace?: unknown; wakeWords?: unknown; schedule?: unknown; personaPath?: unknown; modePromptPath?: unknown };
	const route = String(entry.route ?? "").trim();
	const session = String(entry.session ?? "").trim();
	if (!/^(private|group):.+$/.test(route)) {
		return { binding: null, error: `bindings[${index}] route 必须是 private:<QQ号> 或 group:<群号>` };
	}
	// 用户 m08493 定案：session 允许为空 —— 语义 = 该路由未配置/静默（等效于
	// 没有这一行）：不能唤醒、不能定时、不能跨会话。运行期所有消费方按
	// resolveSessionRef("") === "" 判未绑定，无需特判。
	// 三档解析：旧 'assistant' 迁移为 personal-assistant；其余未知值落回 chat（聊天档）。
	const modeRaw = String(entry.mode ?? "").trim();
	const mode: BotBindMode =
		modeRaw === "group-assistant" || modeRaw === "personal-assistant" || modeRaw === "assistant"
			? modeRaw === "assistant" ? "personal-assistant" : modeRaw as BotBindMode
			: "chat";
	const workspace = typeof entry.workspace === "string" ? entry.workspace.trim() : "";
	const wakeWords = parseWakeWords(entry.wakeWords);
	// 人设/模式说明文件名（用户 2026-11-30 定案）：只接受纯文件名 ——
	// 库内文件统一放 ~/.as-one/{personas,prompts}/，绑定里存相对名（绝对路径
	// 也接受，运行时 resolveBindingPath 原样用）。带路径分隔符或 ".." 的
	// 手写值直接丢弃，避免绑定指向库外任意文件。
	const personaPath = normalizeBindingFilePath(entry.personaPath);
	const modePromptPath = normalizeBindingFilePath(entry.modePromptPath);
	let schedule: BotBinding["schedule"] = null;
	const rawSchedule = entry.schedule;
	if (typeof rawSchedule === "string" && rawSchedule.trim() !== "") {
		const every = parseInterval(rawSchedule);
		if (every !== null) schedule = { everySeconds: every, prompt: DEFAULT_SCHEDULE_PROMPT };
	} else if (rawSchedule && typeof rawSchedule === "object" && !Array.isArray(rawSchedule)) {
		const obj = rawSchedule as { every?: unknown; prompt?: unknown };
		const every = parseInterval(String(obj.every ?? ""));
		if (every !== null) {
			const prompt = typeof obj.prompt === "string" && obj.prompt.trim() !== "" ? obj.prompt.trim() : DEFAULT_SCHEDULE_PROMPT;
			schedule = { everySeconds: every, prompt };
		}
	}
	return {
		binding: {
			route,
			session,
			mode,
			...(workspace !== "" ? { workspace } : {}),
			wakeWords,
			schedule,
			...(personaPath !== undefined ? { personaPath } : {}),
			...(modePromptPath !== undefined ? { modePromptPath } : {}),
		},
		error: "",
	};
}

/** 解析整份文档（不做文件 IO，便于单测）。 */
export function parseBindings(raw: unknown): { bindings: BotBinding[]; errors: string[] } {
	const errors: string[] = [];
	const bindings: BotBinding[] = [];
	if (raw === null || typeof raw !== "object") return { bindings, errors: ["绑定表不是对象"] };
	const list = (raw as { bindings?: unknown }).bindings;
	if (!Array.isArray(list)) return { bindings, errors: ["缺少 bindings 数组"] };
	list.forEach((item, index) => {
		const result = normalizeBinding(item, index);
		if (result.binding) bindings.push(result.binding);
		else errors.push(result.error);
	});
	return { bindings, errors };
}

/** 加载缓存：同一路径 + 相同 mtime/size 不重复解析。 */
const loadCache = new Map<string, { mtimeMs: number; size: number; result: BindingsLoad }>();

/**
 * 清空加载缓存（面板写回后的主动失效）。
 * 写文件通常靠 mtime/size 变化自动失效，但同一毫秒内等长重写可能不被察觉；
 * 面板保存后显式调一次，保证下一次读取立刻拿到新内容（2026-11-29 定案）。
 */
export function invalidateBindingsCache(): void {
  loadCache.clear();
}

/** 读绑定表；文件缺失自动写模板；损坏返回空表 + 错误（不抛异常）。 */
export function loadBindings(env: NodeJS.ProcessEnv = process.env): BindingsLoad {
	const file = bindingsFilePath(env);
	let stat = null;
	try {
		stat = statSync(file);
	} catch {
		stat = null;
	}
	if (stat === null) {
		try {
			mkdirSync(dirname(file), { recursive: true });
			if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(BINDINGS_TEMPLATE, null, 2)}\n`, "utf8");
			stat = statSync(file);
		} catch {
			return { file, bindings: [], errors: [`无法创建绑定表 ${file}`] };
		}
	}
	const cached = loadCache.get(file);
	if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.result;
	let result: BindingsLoad;
	try {
		const parsed = JSON.parse(readFileSync(file, "utf8"));
		const { bindings, errors } = parseBindings(parsed);
		result = { file, bindings, errors };
	} catch (err) {
		result = { file, bindings: [], errors: [`解析失败：${(err as Error).message}`] };
	}
	loadCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, result });
	return result;
}

/** 按路由取绑定。 */
export function bindingFor(bindings: BotBinding[], route: string): BotBinding | undefined {
	return bindings.find((binding) => binding.route === route);
}

/**
 * 聊天档唤醒语义：chat 与 group-assistant 共用 bot-chat 行的群唤醒规则
 * （群聊 @ 或命中唤醒词 + 定时唤醒）；personal-assistant 走 bot-assistant 行。
 */
export function isChatWakeMode(mode: BotBindMode): boolean {
	return mode === "chat" || mode === "group-assistant";
}

/** 会话 id / 前缀 / 标题解析缓存（按 DSH_HOME 分键，30 秒）。 */
const resolveCache = {
	home: "",
	at: 0,
	ids: [] as string[],
	titles: new Map<string, string>(),
	/** 会话 → 工作区（projcache cwd 优先，回退 slug 解码；面板「工作区短名」用）。 */
	workspaces: new Map<string, string>(),
};

/**
 * slug 目录名 → 工作区名（best-effort 解码）。
 * DSH 把会话按工作区 slug 分目录，形如 `--D-projects-as-one--`：
 * 外层 `--` 是包裹标记，内部 `\` → `-`、空格 → `~0020`（真实路径里的连字符无法与
 * 路径分隔区分开，因此只做展示级解码，不还原完整路径——精确 cwd 一律以 projcache 为准）。
 */
function decodeWorkspaceSlug(slug: string): string {
	let text = slug;
	if (text.startsWith("--")) text = text.slice(2);
	if (text.endsWith("--")) text = text.slice(0, -2);
	return text.replace(/~0020/g, " ");
}

/** 扫 DSH 会话目录 + 投影缓存，得到 id、标题与工作区索引。 */
function refreshSessionIndex(env: NodeJS.ProcessEnv): void {
	const now = Date.now();
	const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
	if (resolveCache.home === home && now - resolveCache.at < 30_000) return;
	resolveCache.home = home;
	resolveCache.at = now;
	const ids = new Set<string>();
	const titles = new Map<string, string>();
	/** slug → 该 slug 下扫到的会话 id（projcache 缺 cwd 时回退用）。 */
	const slugOf = new Map<string, string>();
	try {
		const sessionsDir = join(home, "sessions");
		for (const slug of readdirSync(sessionsDir)) {
			const dir = join(sessionsDir, slug);
			let entries: string[] = [];
			try {
				entries = readdirSync(dir);
			} catch {
				continue;
			}
			for (const name of entries) {
				if (name.startsWith("session-")) {
					ids.add(name);
					if (!slugOf.has(name)) slugOf.set(name, slug);
				}
			}
		}
	} catch {
		// 没有 sessions 目录：只靠投影缓存。
	}
	const workspaces = new Map<string, string>();
	try {
		const projDir = join(home, "storages", "session_projcache", "sessions");
		for (const name of readdirSync(projDir)) {
			if (!name.endsWith(".json")) continue;
			const id = name.slice(0, -".json".length);
			ids.add(id);
			try {
				const record = JSON.parse(readFileSync(join(projDir, name), "utf8"));
				const raw = record?.record?.rows?.title;
				const title = typeof raw === "string" ? raw : typeof raw?.val === "string" ? raw.val : "";
				if (title.trim() !== "") titles.set(id, title.trim());
				const cwd = record?.record?.identity?.cwd;
				if (typeof cwd === "string" && cwd.trim() !== "") workspaces.set(id, cwd.trim());
			} catch {
				// 单个投影文件坏掉跳过。
			}
		}
	} catch {
		// 没有投影缓存。
	}
	// projcache 没记 cwd 的会话回退 slug 解码（目录 slug 是工作区的展示级名）。
	for (const [id, slug] of slugOf) {
		if (workspaces.has(id)) continue;
		workspaces.set(id, decodeWorkspaceSlug(slug));
	}
	resolveCache.ids = [...ids];
	resolveCache.titles = titles;
	resolveCache.workspaces = workspaces;
}

/** 搜索结果里的一条会话。 */
export interface SessionSummary {
	id: string;
	title: string;
	/** 工作区（projcache cwd 或 slug 解码名）；找不到为空串。 */
	workspace: string;
}

/**
 * 工作区目录列表（一键创建「选位置」用）：session 索引里出现过的 cwd
 * 去重排序。索引 30 秒缓存，与 searchSessions 同源。
 */
export function listWorkspaces(env: NodeJS.ProcessEnv = process.env): string[] {
	refreshSessionIndex(env);
	const seen = new Set<string>();
	const out: string[] = [];
	for (const cwd of resolveCache.workspaces.values()) {
		if (seen.has(cwd)) continue;
		seen.add(cwd);
		out.push(cwd);
	}
	return out.sort((a, b) => a.localeCompare(b));
}

/**
 * 会话是否为子代理（用户 m20800 实证：三个同标题会话里 hits[0] 落到子代理）。
 * 依据 = projcache 的 rows.subagent.val.identity —— 335 个真实会话里 334 个
 * 与会话头 `origin:"subagent"` / `delegationDepth>0` 一致；不解压每个会话文件，
 * 只查已有缓存的索引，给调用方（不改 searchSessions 语义）做精排过滤。
 */
export function isSubagentSession(id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const key = String(id ?? "").trim();
  if (key === "") return false;
  try {
    const dir = join(String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh"), "storages", "session_projcache", "sessions");
    const raw = readFileSync(join(dir, `${key}.json`), "utf8");
    const rec = JSON.parse(raw) as { record?: { rows?: { subagent?: { val?: { identity?: unknown } } } } };
    return rec?.record?.rows?.subagent?.val?.identity !== undefined;
  } catch {
    // 缺索引即无从判定：按普通会话处理，不误伤。
    return false;
  }
}

/** 标题/ID 子串搜索：全等 → 前缀 → 子串，按命中质量排序。 */
export function searchSessions(
	query: string,
	env: NodeJS.ProcessEnv = process.env,
	limit = 20,
): SessionSummary[] {
	const want = String(query ?? "").trim().toLowerCase();
	if (want === "") return [];
	refreshSessionIndex(env);
	// 搜索面 = 标题索引 ∪ 目录扫出的会话 id（projcache 缺标题时 ID 仍可搜）。
	const entries = new Map<string, string>(resolveCache.titles);
	for (const id of resolveCache.ids) if (!entries.has(id)) entries.set(id, "");
	const out: Array<SessionSummary & { rank: number }> = [];
	for (const [id, title] of entries) {
		const lowerTitle = title.toLowerCase();
		const lowerId = id.toLowerCase();
		let rank = 0;
		if (lowerTitle === want || lowerId === want) rank = 0;
		else if (lowerTitle.startsWith(want) || lowerId.startsWith(want)) rank = 1;
		else if (lowerTitle.includes(want) || lowerId.includes(want)) rank = 2;
		else continue;
		out.push({ id, title, workspace: resolveCache.workspaces.get(id) ?? "", rank });
	}
	out.sort((a, b) => a.rank - b.rank);
	return out.slice(0, Math.max(1, Math.min(100, limit))).map(({ id, title, workspace }) => ({ id, title, workspace }));
}

/**
 * 取会话的工作区（projcache cwd 优先，回退 slug 解码）。
 * 绑定里没存 workspace、又要显示「工作区短名」时的兜底（30 秒索引缓存）。
 */
export function workspaceOfSession(id: string, env: NodeJS.ProcessEnv = process.env): string {
	const want = String(id ?? "").trim();
	if (want === "") return "";
	refreshSessionIndex(env);
	return resolveCache.workspaces.get(want) ?? "";
}

/** 会话引用解析：全 ID → 唯一前缀 → 标题（全等优先，其次唯一子串）。 */
export function resolveSessionRef(ref: string, env: NodeJS.ProcessEnv = process.env): string {
	const want = String(ref ?? "").trim().replace(/^[`'"]+|[`'"]+$/g, "");
	if (want === "") return "";
	refreshSessionIndex(env);
	const lower = want.toLowerCase();
	const ids = resolveCache.ids;
	if (ids.includes(want)) return want;
	const prefixHits = ids.filter((id) => id.toLowerCase().startsWith(lower));
	if (prefixHits.length === 1) return prefixHits[0]!;
	const titleExact = [...resolveCache.titles.entries()].filter(([, title]) => title.toLowerCase() === lower);
	if (titleExact.length === 1) return titleExact[0]![0];
	const titlePart = [...resolveCache.titles.entries()].filter(([, title]) => title.toLowerCase().includes(lower));
	if (titlePart.length === 1) return titlePart[0]![0];
	return "";
}

/**
 * 取完整 session id 的标题，仅供 /绑定回执展示（task-43 / 用户 m17240）。
 * 复用与 searchSessions 同源的 DSH 会话索引（30 秒缓存、无网络）；读不到返回空串，
 * 由调用方回退 id。这里**不做**前缀/标题反查——绑定入参仍只接受完整 id。
 */
export function sessionTitleOf(id: string, env: NodeJS.ProcessEnv = process.env): string {
	const want = String(id ?? "").trim();
	if (want === "") return "";
	refreshSessionIndex(env);
	return resolveCache.titles.get(want) ?? "";
}
