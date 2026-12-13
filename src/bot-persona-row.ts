/**
 * bot-persona 行 —— 人设文件读取 + chat 档投递前缀（用户 m05438 定案）。
 *
 * patch 行 `@bvbhu/as-one/bot-persona`。人设内容存成文件（缺省 ~/.as-one/persona.md），
 * 设置页可配置文件路径；运行时读文件内容作为提示词注入 chat 档投递文本。
 * DSH 自带 dsh-persona 走全局挂载会与注册表相撞，而 bot 会话是已存在会话，
 * 投递时拼文本即可，故由本插件自己做注入（不做第二真源：路径存 bot_setting
 * 表，内容真源是文件本身）。
 * 用户 2026-11-29 定案：删除独立启停开关 bot.persona.enabled，路径非空即启用。
 *
 * 消费方：bot-chat 行 inject 本行 provide 的 `asOneBotPersona`，在
 * `relay.deliver` 前把 personaPrefix() 前置到入站文本。
 *
 * ⚠️ 2026-12-13 更正：原注释写「chat 档专用，assistant 档不拼人设」——
 * **档位概念已于 2026-12-04（m25000）整体删除**（见 src/bot-chat-row.ts:10-13），
 * 现在**所有绑定**都用这里的人设：绑定没写 personaPath 时用本行的全局默认，
 * 写了就用该绑定自己的文件（见 src/bot-bindings.ts:146-153）。
 *
 * 跨行契约（只 import type / 共享模块，零运行时依赖其他行）：
 *   - asOneCore 提供 runtime.db.botSetting（bot 组配置统一真源，用户 m02265 定案）；
 *   - webServer 注册 /as-one/persona 路由供设置页人设卡展示文件内容。
 */

import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import type { AsOneBotPersonaService } from "./bot-channel-service.js";

export const name = "@bvbhu/as-one/bot-persona";

/** 等待 bot 组配置真源（bot_setting 表）与宿主 webServer。 */
export const inject = ["asOneCore", "webServer"];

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

export function apply(ctx: Context): void {
	const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
		| AsOneCoreService
		| undefined;
	/** bot 组配置统一真源 = bot_setting 表（用户 m02265/m02331 定案）。 */
	const botSetting = core?.runtime?.db?.botSetting;
	if (!botSetting || typeof botSetting.get !== "function") {
		ctx.logger?.warn?.("[as-one] bot persona source unavailable, bot-persona row skipped");
		return;
	}

	/** 读 bot_setting 键（表读不到按空处理，不让单键故障掀翻整行）。 */
	const read = (key: string): string | null => {
		try {
			const v = botSetting.get(key)?.v;
			return typeof v === "string" ? v : null;
		} catch {
			return null;
		}
	};

	/** 文件内容缓存（path + mtime 双条件：改路径或改文件都触发重读）。 */
	const fileCache = { path: "", mtimeMs: -1, text: "" };

	/** 人设文件绝对路径：绝对路径原样；相对路径按宿主主目录解析（缺省落 ~/.as-one/）。 */
	const resolvePath = (raw: string): string => {
		const p = raw.trim();
		if (p === "") return "";
		return isAbsolute(p) ? p : join(homeDir(), ".as-one", p);
	};

	/** 读人设文件内容（stat 失败 / 读失败一律空串，静默降级）。 */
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
		/** 用户 2026-11-29 定案：路径非空即启用（残留 bot.persona.enabled 键不再读取）。 */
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

	ctx.provide("asOneBotPersona", service);

	// 人设内容展示路由（设置页人设卡 fetch 展示；handler 抛错会被宿主 catch
	// 成 400，所以全程 try 兜底，与 bot-notify 的 chime 轮询路由同款）。
	ctx.effect(
		() =>
			ctx.webServer.register({
				kind: "exact",
				path: "/as-one/persona",
				handler: (_req, res) => {
					try {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(
							JSON.stringify({
								enabled: service.personaEnabled(),
								path: service.personaPath(),
								text: service.personaText(),
							}),
						);
					} catch (err) {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ enabled: false, path: "", text: "", error: String(err) }));
					}
				},
			}),
		"@bvbhu/as-one/bot-persona: persona route",
	);
}
