/**
 * 人设「完整注入一次」（用户 2026-12-01 定案，batch2 §三.2/§三.3）。
 *
 * 背景：人设段落以前每条消息都前置，会话里每轮都重复；定案改为——
 * 投递前算人设文本指纹 `sha1(personaText).slice(0,12)`，与「该会话已注入的指纹」
 * 比对：未注入过 / 指纹变了（换人设或文件内容变了）才前置完整人设段并记录新指纹；
 * 之后的消息不再重复前置。指纹持久化在 bot_setting（`bot.persona.fp.<sessionId>`）。
 *
 * 人设来源（按入站来源 bot）：
 * - dsh → `bot.channel.qqbot.persona`（缺省 `deepseek-qq.md` 大肥鱼）；
 * - yunzai → `bot.mhy.persona`（缺省 `cyrene.md`）；
 *   键存在但为空串 = 显式不注入。
 * - 绑定级 `personaPath`（老机制）仍最高优先：由 bindingPromptPrefixOf 处理，
 *   本模块在绑定显式配置人设时不介入（返回空段，避免双份人设）。
 *
 * 用户 2026-12-04 m25000 定案「移除档位概念」：原来助理/超级助理档按
 * `bot.mode.assistant.persona` / `bot.mode.super.persona` + `bot.mode.*.personaInject`
 * 开关选人设，这部分整段删除（设置项一并移除）；本模块只剩「聊天人设 + 注入一次」。
 */
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";

/** 消息来源机器人（与 AsOneBotFrame.bot 同口径）。 */
export type BotSource = "dsh" | "yunzai";

/** 机器人来源 → 聊天人设 key（用户 2026-12-01 定案：按来源 bot 选键）。 */
export function chatPersonaKeyOf(bot: BotSource): string {
	return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
}

/** 聊天人设缺省文件名（设置页默认值；键缺失时后端也用这个兜底）。 */
export function chatPersonaDefaultNameOf(bot: BotSource): string {
	return bot === "yunzai" ? "cyrene.md" : "deepseek-qq.md";
}

/** 人设指纹：sha1 前 12 位（用户定案口径）。 */
export function sha1Fingerprint(text: string): string {
	return createHash("sha1").update(String(text ?? ""), "utf8").digest("hex").slice(0, 12);
}

/** 人设段落头（与 bot-persona 行同款）。 */
const PERSONA_HEADER = "【人设】";

/** 人设文本 → 完整投递段（空文本 = 空串）。 */
export function personaSegmentOf(text: string): string {
	const t = String(text ?? "").trim();
	if (t === "") return "";
	return `${PERSONA_HEADER}\n${t}\n\n`;
}

/** 人设注入依赖（行里注入 bot_setting 读写 + personas 文件读取）。 */
export interface PersonaInjectorDeps {
	/** 读 bot_setting（缺失 → undefined）。 */
	settings: (key: string) => string | undefined;
	/** 写 bot_setting（记录指纹用；缺失 = 无法持久化 → 每次都会注入）。 */
	setSetting?: (key: string, value: string) => void;
	/** personas 文件名 → 文件内容（读不到 → 空串）。 */
	readPersonaFile: (name: string) => string;
}

/** 组装人设注入器。 */
export interface PersonaInjector {
	/**
	 * 取本次投递要前置的人设段：需要注入时返回完整段并记录指纹；否则空串。
	 * @param sessionId 目标会话（指纹按会话记录）
	 * @param bot 入站来源机器人（按来源选人设 key）
	 * @param bindingPersonaPath 绑定级人设（undefined=未配置；已配置由调用方处理，本模块不介入）
	 */
	segmentFor(
		sessionId: string,
		bot: BotSource,
		bindingPersonaPath?: string,
	): string;
}

/** 指纹持久化 key（bot_setting）。 */
export function fingerprintKeyOf(sessionId: string): string {
	return `bot.persona.fp.${sessionId}`;
}

/**
 * 解析「该机器人」当前应使用的人设文件名：
 * - undefined = 键缺失（用缺省名）；
 * - "" = 显式不注入；
 * - 非空 = 文件名。
 */
export function personaFileNameOf(
	bot: BotSource,
	settings: (key: string) => string | undefined,
): string | undefined {
	const raw = settings(chatPersonaKeyOf(bot));
	if (raw === undefined) return chatPersonaDefaultNameOf(bot);
	return String(raw).trim();
}

export function createPersonaInjector(deps: PersonaInjectorDeps): PersonaInjector {
	return {
		segmentFor(sessionId, bot, bindingPersonaPath) {
			// 绑定级人设显式配置（含空串）时由 bindingPromptPrefixOf 处理，本模块不介入，
			// 避免同一段人设被拼两次。
			if (bindingPersonaPath !== undefined) return "";
			const name = personaFileNameOf(bot, deps.settings);
			if (name === undefined || name === "") return ""; // 未配置 / 显式不注入
			const text = deps.readPersonaFile(name);
			const segment = personaSegmentOf(text);
			if (segment === "") return ""; // 文件不存在/空内容
			const fingerprint = sha1Fingerprint(text);
			const key = fingerprintKeyOf(sessionId);
			if (String(deps.settings(key) ?? "") === fingerprint) return ""; // 已注入同指纹
			deps.setSetting?.(key, fingerprint);
			return segment;
		},
	};
}

/** 从 personas 目录读文件（行里用；读不到返回空串）。 */
export function readPersonaFileFromDir(dir: string, name: string): string {
	try {
		// 只允许简单文件名，防路径穿越到 personas 目录外。
		if (name === "" || /[/\\]/.test(name) || name.includes("..")) return "";
		return readFileSync(join(dir, name), "utf8").trim();
	} catch {
		return "";
	}
}
