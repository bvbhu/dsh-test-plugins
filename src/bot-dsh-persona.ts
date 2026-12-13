/**
 * bot-dsh 的人设读取模块（非行模块，2026-12-13 四行合一）。
 *
 * 用户 2026-12-13 定案：bot-persona 行并入 bot-dsh。该行 provide 的
 * `asOneBotPersona.personaPrefix()` 原本就是运行期死路径（`bot-bindings.ts`
 * 的 `??` 右侧永不可达），但 `bot.persona.path` 仍被文件库保护/面板引用，
 * `/as-one/persona` 路由也保留兼容，所以把纯文件读取逻辑搬到这里，
 * 由 bot-dsh 行的 apply 装配，不再单起一个 Cordis 行。
 *
 * 真源仍是 `bot.channel.qqbot.persona` / `bot.mhy.persona`（bot-persona-inject.ts）。
 */
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import type { AsOneBotPersonaService } from "./bot-channel-service.js";

/** bot_setting 键：人设文件路径（用户 2026-11-29 定案：路径非空即启用，无独立启停键）。 */
const PERSONA_PATH_KEY = "bot.persona.path";

/** 人设段落头（投递时拼在用户消息前；让会话明确这是设定而非用户发言）。 */
const PERSONA_HEADER = "【人设】";

/** 宿主主目录（USERPROFILE 优先，与 bot-notify 行同口径）。 */
function homeDir(): string {
	return process.env.USERPROFILE || process.env.HOME || "";
}

/** 纯函数：人设文本 → 投递前缀段落（空文本不拼，避免每条消息带空头）。 */
export function personaPrefixOf(text: string): string {
	const t = String(text ?? "").trim();
	if (t === "") return "";
	return `${PERSONA_HEADER}\n${t}\n\n`;
}

export interface BotPersonaAssembly {
	service: AsOneBotPersonaService;
	/** `/as-one/persona` 路由 handler 供 bot-dsh 行统一注册。 */
	routeHandler(): { enabled: boolean; path: string; text: string; error?: string };
}

/**
 * 构造人设读取服务；bot-dsh 行的 apply 内调用（core 已确保可用）。
 * 不自行 ctx.provide —— 合并后服务在本行本地消费，provide 仅为外部兼容。
 */
export function createBotPersona(core: AsOneCoreService | undefined): BotPersonaAssembly | undefined {
	if (!core) return undefined;
	const botSetting = core.runtime.db.botSetting;
	if (!botSetting || typeof botSetting.get !== "function") return undefined;

	const read = (key: string): string | null => {
		try {
			const v = botSetting.get(key)?.v;
			return typeof v === "string" ? v : null;
		} catch {
			return null;
		}
	};
	const fileCache = { path: "", mtimeMs: -1, text: "" };
	const resolvePath = (raw: string): string => {
		const p = raw.trim();
		if (p === "") return "";
		return isAbsolute(p) ? p : join(homeDir(), ".as-one", p);
	};
	const readPersonaFile = (path: string): string => {
		try {
			const st = statSync(path);
			if (st.mtimeMs !== fileCache.mtimeMs || path !== fileCache.path) {
				fileCache.path = path;
				fileCache.mtimeMs = st.mtimeMs;
				fileCache.text = readFileSync(path, "utf8").trim();
			}
			return fileCache.text;
		} catch {
			return "";
		}
	};

	const service: AsOneBotPersonaService = {
		personaEnabled: () => service.personaPath() !== "",
		personaPath: () => resolvePath(String(read(PERSONA_PATH_KEY) ?? "")),
		personaText: () => {
			if (!service.personaEnabled()) return "";
			const path = service.personaPath();
			if (path === "") return "";
			return readPersonaFile(path);
		},
		personaPrefix: () => personaPrefixOf(service.personaText()),
	};

	return {
		service,
		routeHandler: () => {
			try {
				return { enabled: service.personaEnabled(), path: service.personaPath(), text: service.personaText() };
			} catch (err) {
				return { enabled: false, path: "", text: "", error: String(err) };
			}
		},
	};
}

/**
 * 供单测钉住人设读取契约的装配函数（生产路径由 bot-dsh 行调用 createBotPersona）。
 * 不注册路由、不 provide —— 只返回服务，保持非行模块的纯装配边界。
 */
export function apply(ctx: Context): AsOneBotPersonaService | undefined {
	return createBotPersona(coreOf(ctx))?.service;
}

/** 从 ctx 取 core 服务（兼容旧人设单测的 fixture 口径）。 */
export function coreOf(ctx: Context): AsOneCoreService | undefined {
	return (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
		| AsOneCoreService
		| undefined;
}
