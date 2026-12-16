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
 *     { "route": "private:10001", "session": "session-4ead55ce",
 *       "wakeWords": ["爱莉", "爱莉希雅"], "schedule": { "every": "30m", "prompt": "主动说一句" } }
 *   ]
 * }
 *
 * 字段：
 *   route    必填，`private:<QQ号>` 或 `group:<群号>`
 *   session  可选，会话 ID（可只写前 8 位以上的唯一前缀）或会话标题；**允许为空**
 *            （用户 m08493 定案：空 = 该路由未配置/静默，等效于没有这一行，
 *            不能唤醒、不能定时、不能跨会话；运行期消费方一律按未绑定处理）
 *   workspace 可选，绑定会话的工作区（projcache cwd 或 slug）；面板显示「工作区短名/标题」用
 *   wakeWords 可选，群聊唤醒词；缺省用默认词表
 *   schedule 可选，定时唤醒：字符串间隔（如 "30m"）或 { every: "30m", prompt: "..." }
 *   personaPath 可选，人设文件（用户 2026-11-30 定案）：缺省 = 继承全局默认人设
 *            （bot.persona.path）；"" = 显式不注入；非空 = 该绑定
 *            自己的文件（下一条消息热切换）。库内文件存相对名，
 *            绝对路径原样；重命名由文件库同步更新本字段。
 *   modePromptPath 可选，模式说明：缺省 = **不注入**（2026-12-16 用户定案，
 *            见函数注释）；"" = 显式不注入；
 *            文件名 = 文件内容注入。与人设卡两段独立。
 *            （用户 2026-12-04 m25000 定案：档位概念移除后不再支持 "mode:<m>" 选内置文案。）
 *
 * 读取按 mtime 缓存：改文件后下一条消息即生效，无需重启。
 */
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
// 会话日志是 zstd 压缩的 JSONL（DSH 默认 zstd 后端）；只用命名空间引入并做能力探测，
// 免得在没编入 zstd 的旧 Node 上因为具名导入直接加载失败。
import * as nodeZlib from "node:zlib";

/** 默认唤醒词（与旧版角色卡一致；群聊命中任一即唤醒）。 */
export const DEFAULT_WAKE_WORDS = ["爱莉", "爱莉希雅", "昔涟", "elysia", "cyrene"];

/** 默认定时唤醒提示词。 */
export const DEFAULT_SCHEDULE_PROMPT = "（定时唤醒）现在主动说一句话，像平常一样自然。";

/**
 * 内置默认模式说明（用户 2026-11-30 定案：两段提示词之一，与人设卡独立）。
 * 每条投递前拼在入站文本前，告诉会话「这是 QQ 转发来的任务」以及行为约定。
 * modePromptPath 非空时文件内容替换本文案。
 *
 * 用户 2026-12-04 m25000 定案「移除档位概念，只按绑定会话的预设」：三档
 * （chat / group-assistant / personal-assistant）合并为一套，这里只剩一份文案；
 * 档位键 `bot.mode.*.desc` 一并删除，设置页不再有这段配置入口。
 *
 * ⚠️ **2026-12-16 用户定案：值与注入都归零** —— 用户原话「移除 bot 额外注入的
 * （一个或两个）模式说明，因为行为和自带预设完全一致」。DSH 自带预设本身已包含
 * 「这是 QQ 转发来的消息 + 口语化 + 不复述模式说明」这些行为约定，bot 再注入一遍
 * 是**重复**：每条消息多占 token、还可能在上下文里干扰模型。⇒ `bindingPromptPrefixOf`
 * 对 `modePromptPath === undefined` 不再拼这段文案，也不产生 `【模式说明】` header。
 *
 * **保留这个常量（值为空串）只是兼容引用**：它的名字与上面这段历史定案链是
 * 「日记」，`customMode === undefined` 分支引用它即可（值已空，语义即「不注入」）。
 * 别再往这里填文案 —— 想注入就显式配 `modePromptPath` 文件。
 */
export const DEFAULT_MODE_PROMPT = "";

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

/** bindingPromptPrefixOf 的注入选项（全局默认人设回落 + 绑定级两段提示词）。 */
export interface BindingPromptOptions {
	/** 全局默认人设前缀（bot.persona.path 启用时的 personaPrefix()）；缺省视为无。 */
	globalPersonaPrefix?: () => string;
	/**
	 * bot_setting 读取器（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.5）。
	 * 用户 2026-12-04 m25000 定案删掉档位后，这里只用于测试/兼容透传，
	 * 不再读 `bot.mode.*`（那些键已从设置页移除）。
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
 * 绑定级两段提示词前缀（用户 2026-11-30 定案：模式说明 + 人设卡，独立可配）。
 *
 * 用户 2026-12-04 m25000 定案「移除档位概念，只按绑定会话的预设」：
 * 模式说明不再按档位读 `bot.mode.*.desc`（设置项已删），只剩一条来源 ——
 * 绑定 `modePromptPath` 指的文件（内置 DEFAULT_MODE_PROMPT 已归零，2026-12-16 定案）。
 *
 * ⚠️ **2026-12-16 用户定案：内置模式说明不再注入**（「行为和自带预设完全
 * 一致」—— DSH 自带预设已含这些行为约定，重复注入只占 token、干扰上下文）：
 * - 模式说明：**undefined = 不注入**（DEFAULT_MODE_PROMPT 已归零）、
 *   "" = 显式不注入（同义）、非空 = 读文件注入（唯一会注入的形态）；
 * - 人设卡：绑定 personaPath 定义时按绑定（""=不注入、非空=本绑定文件）；
 *   未定义 → 调用方给出的 personaSegmentOverride → 全局默认；
 * - 两段各自为空则不拼；文件按 mtime 缓存，下一条消息热切换。
 */
export function bindingPromptPrefixOf(binding: BotBinding, opts?: BindingPromptOptions): string {
	// undefined 与 "" 语义现在都收敛为「不注入」（2026-12-16 定案）；undefined
	// 走 DEFAULT_MODE_PROMPT 引用（值已空），"" 直接空串 —— 分支保留是为了
	// 语义分明与历史对照，别合并。
	const customMode = binding.modePromptPath === undefined ? undefined : String(binding.modePromptPath).trim();
	const modeText = customMode === undefined
		? DEFAULT_MODE_PROMPT
		: customMode === ""
			? ""
			: readPromptFile(resolveBindingPath(customMode));
	const modeSegment = modeText !== "" ? `【模式说明】\n${modeText}\n\n` : "";
	let personaSegment = "";
	if (binding.personaPath === undefined) {
		// 用户 2026-12-01 定案：「完整注入一次」由调用方按会话指纹控制，提供
		// personaSegmentOverride 时直接采用（空串 = 本次不注入）；未提供才走全局默认。
		personaSegment = opts?.personaSegmentOverride ?? (opts?.globalPersonaPrefix?.() ?? "");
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
	 * 运行时按 mtime 缓存读取，下一条消息热切换。
	 */
	personaPath?: string;
	/**
	 * 模式说明文件（用户 2026-11-30 定案）：undefined = 不注入模式段
	 * （2026-12-16 用户定案：内置模式说明已移除，行为与 DSH 自带预设一致，
	 * 重复注入只占 token）；"" = 显式不注入模式段；非空 = 文件内容注入。
	 * 与人设卡两段独立、各自可编辑。
	 */
	modePromptPath?: string;
	/**
	 * 本绑定是不是 bot-chat **自动建会话**写下的（2026-12-14 用户定案：QQ 预设
	 * 改用 DSH chat 预设后，会话投影里的 agentPreset 不再能区分自动聊天会话与
	 * 人工绑的长任务会话 —— 判据改记在这里）。缺省/旧行 = 人工绑定。
	 */
	auto?: boolean;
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
		"唤醒规则：私聊视为 @ 全部唤醒；群聊需 @ 或命中唤醒词；schedule 另计。",
		"wakeWords / schedule 可选；schedule 支持 \"30m\" 或 { \"every\": \"30m\", \"prompt\": \"...\" }。",
	],
	_示例: {
		route: "private:<QQ号>" /* 如 private:10001 */,
		session: "session-xxxxxxxx（会话 ID 前缀或标题）",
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
	const entry = raw as { route?: unknown; session?: unknown; workspace?: unknown; wakeWords?: unknown; schedule?: unknown; personaPath?: unknown; modePromptPath?: unknown; auto?: unknown };
	const route = String(entry.route ?? "").trim();
	const session = String(entry.session ?? "").trim();
	if (!/^(private|group):.+$/.test(route)) {
		return { binding: null, error: `bindings[${index}] route 必须是 private:<QQ号> 或 group:<群号>` };
	}
	// 用户 m08493 定案：session 允许为空 —— 语义 = 该路由未配置/静默（等效于
	// 没有这一行）：不能唤醒、不能定时、不能跨会话。运行期所有消费方按
	// resolveSessionRef("") === "" 判未绑定，无需特判。
	// 用户 2026-12-04 m25000 定案移除档位：旧文件里的 `mode` 字段直接忽略（不再读出），
	// 这样用户现存的 bot-bindings.json 不必手工清理也能照常加载。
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
			...(workspace !== "" ? { workspace } : {}),
			// 自动建会话标记（bot-chat 的 autoBindAndDeliver 写 true）：长任务回执判据用。
			...(entry.auto === true ? { auto: true } : {}),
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
 * 写一条绑定（用户 2026-12-04 m25000 定案「未绑定自动建会话」用；
 * task-103 B 项起也是 `/绑定` 指令的唯一写入口）。
 *
 * 语义是 **upsert**：
 * - 同 route 的旧行**保留其已有字段**（wakeWords / schedule / personaPath /
 *   modePromptPath / workspace / auto …），只把 `session` 换成新值 —— 重新绑定会话不该
 *   顺手清掉用户给这条路由配的唤醒词与定时任务；
 * - 新 route 写最小完整行 `{route, session, wakeWords: [], schedule: null}`（+
 *   `auto: true` 当调用方声明自动建会话；与模板同形，缺省值显式落地，避免读的时候靠 normalize 兜底）；
 * - 其它行与文档里 `_说明`/`_示例` 等字段原样保留（按原始行对象写回，不做
 *   normalizeBinding 重写，避免把用户手写的扩展字段洗掉）；
 * - 写成功清空加载缓存，下一条消息立刻读到。
 *
 * 失败（读不出/解析不了/写不进）一律如实返回 error，由调用方降级——
 * **绝不**在解析失败时用空表覆盖，那样会丢掉用户全部绑定。
 */
export function upsertBinding(
	route: string,
	sessionId: string,
	env: NodeJS.ProcessEnv = process.env,
	/** true = 这条绑定由 bot-chat 自动建会话写下（旧行为里靠 agentPreset="bot" 区分）。 */
	auto = false,
): { ok: boolean; error?: string } {
	const key = String(route ?? "").trim();
	const session = String(sessionId ?? "").trim();
	if (!/^(private|group):.+$/.test(key)) return { ok: false, error: `route 无效：${key}` };
	if (session === "") return { ok: false, error: "session 不能为空" };
	const file = bindingsFilePath(env);
	let doc: Record<string, unknown> = { ...BINDINGS_TEMPLATE };
	if (existsSync(file)) {
		try {
			const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				doc = { ...(parsed as Record<string, unknown>) };
			} else {
				return { ok: false, error: `绑定表结构不是对象，未写入 ${file}` };
			}
		} catch (err) {
			return { ok: false, error: `绑定表解析失败（不覆盖）：${(err as Error).message}` };
		}
	}
	const rows = Array.isArray(doc.bindings)
		? (doc.bindings as unknown[]).filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row))
		: [];
	const kept: Array<Record<string, unknown>> = [];
	/** 同 route 的旧行：保留它的字段，只换 session（见上面「不清掉唤醒词」注释）。 */
	let previous: Record<string, unknown> | undefined;
	for (const row of rows) {
		if (String(row.route ?? "").trim() === key) {
			previous ??= row;
			continue;
		}
		kept.push(row);
	}
	kept.push({
		wakeWords: [],
		schedule: null,
		...(previous ?? {}),
		route: key,
		session,
		...(auto ? { auto: true } : {}),
	});
	try {
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(file, `${JSON.stringify({ ...doc, bindings: kept }, null, 2)}\n`, "utf8");
		invalidateBindingsCache();
		return { ok: true };
	} catch (err) {
		return { ok: false, error: `绑定表写入失败：${(err as Error).message}` };
	}
}

// 唤醒规则按绑定会话的预设区分（用户 2026-12-04 m25000 定案移除档位）：
// 私聊视为 @ 全部唤醒；群聊需 @ 或命中唤醒词；定时唤醒另计。
// 原 isChatWakeMode() 恒 true，三个调用点已按 2026-12-13 定案删除。

/** 会话 id / 前缀 / 标题解析缓存（按 DSH_HOME 分键，30 秒）。 */
const resolveCache = {
	home: "",
	at: 0,
	ids: [] as string[],
	titles: new Map<string, string>(),
	/** 会话 → 工作区（projcache cwd 优先，回退 slug 解码；面板「工作区短名」用）。 */
	workspaces: new Map<string, string>(),
	/** 会话 → 最后活跃时间（会话日志 mtime，毫秒）；`/列表` 按它倒序。 */
	updatedAt: new Map<string, number>(),
	/** `/列表` 可见子集（已排除子代理 / 已归档 / as-one 自建 `qq-*`）。 */
	visibleIds: [] as string[],
	/** 磁盘上判定为「子代理」的会话（projcache identity 优先，缺条目时读会话头兜底）。 */
	subagentIds: new Set<string>(),
	/**
	 * 磁盘上出现过的**全部**会话工作区（含已归档/子代理/qq-*）。
	 * 与 `workspaces`（只含可见会话）分开：`listWorkspaces` 是一键创建会话的「选位置」
	 * 数据源，工作区里只要还有任何会话（哪怕都归档了）就该能选到，不能因为过滤而消失。
	 */
	allWorkspaces: [] as string[],
};

/** DSH 存储根（`DSH_HOME` 可覆盖；默认 `~/.dsh`）。 */
function dshHomeOf(env: NodeJS.ProcessEnv): string {
	return String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
}

/**
 * 「这个会话真的有落盘日志」的判据 —— 与 DSH `dsh-session-persistence-jsonl` 的
 * canonical 文件名对齐（2026-12-05 从安装内实现核对，不靠猜）：
 * v0 = `session.jsonl`，vN = `session.vN.jsonl`，zstd 后端再加 `.zstd` 后缀。
 * 备份/临时产物（`*.corrupt-bak`、`*.bak-leadforward`）不匹配，不会被当会话。
 */
const SESSION_LOG_RE = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/;

/** 旧扁平布局的日志名：`<id>.jsonl[.zstd]`（DSH 早期把日志直接放在项目目录下）。 */
const LEGACY_FLAT_LOG_RE = /^(.+)\.jsonl(?:\.zstd)?$/;

/**
 * `sessions/<slug>/<目录名>` 的目录名是 `encodeSegment(id)`：安全字符原样保留，
 * 其余（含 `:`、`~`）编码成 `~XXXX`。还原成真实会话 id 才能与 projcache / 绑定表对齐。
 */
function decodeSessionDirName(name: string): string {
	return name.replace(/~([0-9A-Fa-f]{4})/g, (_all, hex: string) => String.fromCharCode(parseInt(hex, 16)));
}

/**
 * 读 DSH 的**归档**集合（2026-12-05 从安装内实现核对）：真源是 workspace 域的
 * `global.archivedSessionIds`（`~/.dsh/storages/workspace.json`），**registry 全局**。
 * 归档**不删会话日志**（解除归档要恢复原位置），所以只靠扫目录是排不掉的，必须显式排除。
 */
function readArchivedSessionIds(home: string): Set<string> {
	const out = new Set<string>();
	try {
		const raw = JSON.parse(readFileSync(join(home, "storages", "workspace.json"), "utf8")) as {
			global?: { archivedSessionIds?: unknown };
		};
		const list = raw?.global?.archivedSessionIds;
		if (Array.isArray(list)) {
			for (const id of list) if (typeof id === "string" && id.trim() !== "") out.add(id.trim());
		}
	} catch {
		// 没有 workspace.json / 坏掉 → 当作没有归档集合（不误伤全部会话）。
	}
	return out;
}

/**
 * 读一个会话目录（或旧扁平日志文件）的**会话头**，只取两件与判定有关的事：
 * 是否子代理、cwd。header 是日志第一行，所以优先只解压前缀，避免为 300 字节的
 * 头把几十 MB 的日志整份读进内存。
 *
 * 子代理依据（与 DSH `archived-session-gate` / 会话头字段一致）：
 * `origin === "subagent"` 或 `delegationDepth > 0`。
 * zstd 在旧 Node（<22.15）上不存在时返回 null —— 调用方按「非子代理」处理，不误伤。
 */
function readSessionHeaderFlags(target: string): { subagent: boolean; cwd?: string } | null {
	const decode = (buf: Buffer): string | null => {
		if (!target.endsWith(".zstd")) return buf.toString("utf8");
		const dec = (nodeZlib as unknown as { zstdDecompressSync?: (b: Buffer) => Buffer }).zstdDecompressSync;
		if (typeof dec !== "function") return null;
		try {
			return dec(buf).toString("utf8");
		} catch {
			return null;
		}
	};
	const parse = (text: string): { subagent: boolean; cwd?: string } | null => {
		const nl = text.indexOf("\n");
		const first = nl >= 0 ? text.slice(0, nl) : text;
		try {
			const h = JSON.parse(first) as { type?: unknown; origin?: unknown; delegationDepth?: unknown; cwd?: unknown };
			if (h?.type !== "session") return null;
			const depth = typeof h.delegationDepth === "number" ? h.delegationDepth : 0;
			return {
				subagent: h.origin === "subagent" || depth > 0,
				...(typeof h.cwd === "string" && h.cwd.trim() !== "" ? { cwd: h.cwd.trim() } : {}),
			};
		} catch {
			return null;
		}
	};
	// 头部很小，先读 1 MiB 前缀；解压失败（首帧跨过前缀）再退回整份读。
	try {
		const size = statSync(target).size;
		const fd = openSync(target, "r");
		try {
			const head = Buffer.alloc(Math.min(size, 1 << 20));
			readSync(fd, head, 0, head.length, 0);
			const text = decode(head);
			if (text !== null) {
				const parsed = parse(text);
				if (parsed !== null) return parsed;
			}
		} finally {
			closeSync(fd);
		}
		const text = decode(readFileSync(target));
		return text === null ? null : parse(text);
	} catch {
		return null;
	}
}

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

/** 扫 DSH 会话目录 + 投影缓存，得到 id、标题、工作区与活跃时间索引。 */
function refreshSessionIndex(env: NodeJS.ProcessEnv): void {
	const now = Date.now();
	const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
	if (resolveCache.home === home && now - resolveCache.at < 30_000) return;
	resolveCache.home = home;
	resolveCache.at = now;

	/**
	 * **真实会话存储为准**（用户 m21113 实测：`/列表` 报了 588，实际不到 100）：
	 * 唯一权威来源是 `~/.dsh/sessions/<slug>/<id>/session.vN.jsonl.zstd` 这些落盘会话，
	 * 而不是 projcache 索引 —— 后者只是投影缓存，用户手动删掉日志/目录后条目还会留着，
	 * 于是 1025 条里 690 条纯属幽灵（磁盘上根本没有这个会话）。
	 *
	 * 两种目录名都要认：`session-<uuid>` 与**裸 `<uuid>`**（实测 346 个里 235 个是裸 uuid）。
	 * 旧扁平布局（`sessions/<slug>/<id>.jsonl[.zstd]`）与「项目目录下直接是会话 id 的文件」
	 * 也照旧兼容。
	 *
	 * 值里带 `logPath`（该会话的 canonical 日志文件绝对路径，供「解压会话头兜底」用）
	 * 与 `updatedAt`（日志 mtime）。
	 */
	const disk = new Map<string, { slug: string; logPath: string; updatedAt: number }>();
	try {
		const sessionsDir = join(home, "sessions");
		for (const slug of readdirSync(sessionsDir)) {
			let entries: Array<{ name: string; isDir: boolean; isFile: boolean }> = [];
			try {
				entries = readdirSync(join(sessionsDir, slug), { withFileTypes: true }).map((e) => ({
					name: e.name,
					isDir: e.isDirectory(),
					isFile: e.isFile(),
				}));
			} catch {
				continue;
			}
			for (const entry of entries) {
				const full = join(sessionsDir, slug, entry.name);
				if (entry.isDir) {
					// 新布局：目录名 = encodeSegment(sessionId)，里面的 canonical 日志才是真身。
					let updatedAt = 0;
					let logPath = "";
					try {
						for (const file of readdirSync(full)) {
							if (!SESSION_LOG_RE.test(file)) continue;
							const candidate = join(full, file);
							const mtime = statSync(candidate).mtimeMs;
							// 多代际时取最新那一代（vN 越大越新；mtime 兜底）。
							if (logPath === "" || mtime >= updatedAt) {
								logPath = candidate;
								updatedAt = mtime;
							}
						}
					} catch {
						// 目录读不到 → 活跃时间按 0，但仍算「存在」。
					}
					const id = decodeSessionDirName(entry.name);
					if (!disk.has(id)) disk.set(id, { slug, logPath, updatedAt });
					continue;
				}
				if (!entry.isFile) continue;
				// 旧扁平布局：文件名是 `<id>.jsonl[.zstd]`；夹具/更早布局则是裸 `<id>`。
				const legacy = LEGACY_FLAT_LOG_RE.exec(entry.name);
				const id = legacy !== null ? legacy[1]! : entry.name;
				if (id === "" || id.startsWith(".")) continue;
				if (!disk.has(id)) {
					disk.set(id, { slug, logPath: full, updatedAt: statSync(full).mtimeMs });
				}
			}
		}
	} catch {
		// 没有 sessions 目录：磁盘侧为空（下面的 projcache 只作标题/工作区补充，不再新增会话）。
	}

	/** 归档集合：归档不删日志，必须显式排除（否则 `/列表` 里全是已归档会话）。 */
	const archived = readArchivedSessionIds(home);

	/**
	 * 标题 / cwd / 子代理标记优先取 projcache —— 但**只读磁盘上真的存在的会话**，
	 * 顺便省掉对幽灵条目的几百次死读。projcache 缺条目时才回落到会话头（解压首行）。
	 */
	const titles = new Map<string, string>();
	const workspaces = new Map<string, string>();
	const subagentIds = new Set<string>();
	const projDir = join(home, "storages", "session_projcache", "sessions");
	for (const [id, info] of disk) {
		let rec: unknown;
		let hasRecord = false;
		try {
			rec = JSON.parse(readFileSync(join(projDir, `${id}.json`), "utf8"));
			hasRecord = true;
		} catch {
			hasRecord = false;
		}
		if (hasRecord) {
			const record = (rec as { record?: { rows?: Record<string, unknown>; identity?: { cwd?: unknown } } })?.record;
			// title 两种形态都见过：`rows.title` 直接是字符串（早期/手写夹具），或 `{val}`。
			const rawTitle = record?.rows?.title;
			const title =
				typeof rawTitle === "string" ? rawTitle : (rawTitle as { val?: unknown } | undefined)?.val;
			if (typeof title === "string" && title.trim() !== "") titles.set(id, title.trim());
			const cwd = record?.identity?.cwd;
			if (typeof cwd === "string" && cwd.trim() !== "") workspaces.set(id, cwd.trim());
			// 子代理判据（DSH `rows.subagent.val.identity` 只在子代理会话上才有）。
			const subVal = (record?.rows?.subagent as { val?: { identity?: unknown } } | undefined)?.val;
			if (subVal?.identity !== undefined) subagentIds.add(id);
			continue;
		}
		// projcache 没有这一条（新会话/自建会话）：拿会话头兜底判子代理、补 cwd。
		if (info.logPath === "") continue;
		const header = readSessionHeaderFlags(info.logPath);
		if (header === null) continue;
		if (header.subagent) subagentIds.add(id);
		if (header.cwd !== undefined && !workspaces.has(id)) workspaces.set(id, header.cwd);
	}

	/**
	 * 索引分两层（重要，别合并）：
	 * - `ids` / `titles` / `workspaces` = **磁盘上全部真会话**（含子代理、已归档）。
	 *   `searchSessions` / `resolveSessionRef` 用它 —— 子代理必须仍能被搜到，否则
	 *   「只找到同名的子代理会话」这类提示会退化成「没有会话」；`/绑定 <完整 id>`
	 *   也要能解析到。
	 * - `visibleIds` = `/列表` 用的可见子集：排除子代理、已归档、as-one 自建 `qq-*`。
	 */
	const allIds: string[] = [];
	const visibleIds: string[] = [];
	const keptTitles = new Map<string, string>();
	const keptWorkspaces = new Map<string, string>();
	const updatedAt = new Map<string, number>();
	const allWorkspaces = new Set<string>();
	for (const [id, info] of disk) {
		const workspace = workspaces.get(id) ?? decodeWorkspaceSlug(info.slug);
		if (workspace !== "") {
			allWorkspaces.add(workspace);
			keptWorkspaces.set(id, workspace);
		}
		const title = titles.get(id);
		if (title !== undefined) keptTitles.set(id, title);
		updatedAt.set(id, info.updatedAt);
		allIds.push(id);
		// `qq-` 前缀是 as-one 自己建的桥接会话（bot-chat 自动建会话），不是主人的工作会话；
		// 与 bot-notify「跳过 qq-* 的完成通知」同口径，不进 `/列表`（否则选择器里全是噪音）。
		if (id.startsWith("qq-")) continue;
		if (archived.has(id)) continue; // 已归档：不该出现在会话选择列表
		if (subagentIds.has(id)) continue; // 子代理：不是主人的真会话
		visibleIds.push(id);
	}
	resolveCache.ids = allIds;
	resolveCache.visibleIds = visibleIds;
	resolveCache.titles = keptTitles;
	resolveCache.workspaces = keptWorkspaces;
	resolveCache.updatedAt = updatedAt;
	resolveCache.subagentIds = subagentIds;
	resolveCache.allWorkspaces = [...allWorkspaces].sort((a, b) => a.localeCompare(b));
}

/** 搜索结果里的一条会话。 */
export interface SessionSummary {
	id: string;
	title: string;
	/** 工作区（projcache cwd 或 slug 解码名）；找不到为空串。 */
	workspace: string;
	/** 最后活跃时间（会话日志 mtime，毫秒）；`/列表` 按它倒序。取不到时缺省。 */
	updatedAt?: number;
}

/**
 * 工作区目录列表（一键创建「选位置」用）：磁盘上出现过的会话 cwd 去重排序
 * （**不受**「子代理 / 已归档 / qq-*」过滤影响 —— 工作区里有归档会话也要能选到）。
 * 索引 30 秒缓存，与 searchSessions 同源。
 */
export function listWorkspaces(env: NodeJS.ProcessEnv = process.env): string[] {
	refreshSessionIndex(env);
	return [...resolveCache.allWorkspaces];
}

/**
 * 会话是否为子代理。
 *
 * 用户 m20800 实证：三个同标题会话里 hits[0] 落到子代理。判据两级：
 * 1. 索引侧已判定的（`refreshSessionIndex` 用 projcache `rows.subagent.val.identity`
 *    优先、缺条目时读会话头 `origin:"subagent"` / `delegationDepth>0` 兜底）；
 * 2. 不在当前索引里的 id（如已归档/幽灵条目）再单独读一次 projcache —— 缺索引即
 *    无从判定，按普通会话处理，不误伤。
 */
export function isSubagentSession(id: string, env: NodeJS.ProcessEnv = process.env): boolean {
  const key = String(id ?? "").trim();
  if (key === "") return false;
  refreshSessionIndex(env);
  if (resolveCache.subagentIds.has(key)) return true;
  try {
    const dir = join(dshHomeOf(env), "storages", "session_projcache", "sessions");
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
 * 全部会话（task-102 B 项，用户 m25000 定案 `/list` 用）。
 *
 * 与 {@link searchSessions} 的差别：那个按标题/ID **匹配**查询串，空串返回空表；
 * `/list` 要的是「全部」，所以这里直接投影索引（同一份 30 秒缓存，不发网络）。
 *
 * 数据源已按用户 m21113 实测修正：以**磁盘真实会话**为准；这里再用可见子集
 * （`visibleIds`：排除子代理、已归档、as-one 自建 `qq-*`）。排序按**最近活跃倒序**
 * （会话日志 mtime），同时间戳再按标题 → id，保证翻页顺序稳定 —— 否则同一批会话
 * 每次 /list 顺序不同，用户翻页会看到重复/遗漏。
 */
export function listAllSessions(env: NodeJS.ProcessEnv = process.env): SessionSummary[] {
	refreshSessionIndex(env);
	const out: SessionSummary[] = [];
	for (const id of resolveCache.visibleIds) {
		const title = resolveCache.titles.get(id) ?? "";
		out.push({
			id,
			title,
			workspace: resolveCache.workspaces.get(id) ?? "",
			updatedAt: resolveCache.updatedAt.get(id) ?? 0,
		});
	}
	out.sort((a, b) => {
		const at = a.updatedAt ?? 0;
		const bt = b.updatedAt ?? 0;
		if (bt !== at) return bt - at;
		const atitle = a.title.trim();
		const btitle = b.title.trim();
		if (atitle !== btitle) return atitle.localeCompare(btitle);
		return a.id.localeCompare(b.id);
	});
	return out;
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
