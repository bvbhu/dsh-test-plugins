/**
 * 聊天档工作区与会话命名（用户 2026-12-01 晚间定案 batch5 §D）—— 纯函数。
 *
 * - 键：新键 `bot.chat.workspace`；旧键 `bot.mhy.workspace` 仅兼容读（新键非空优先）。
 * - 目录（2026-12-06 用户定案）：dshbot 直接在 `bot.chat.workspace` 根目录建会话，
 *   yunzai 不参与自动建会话（原按 bot 分子目录 `<workspace>/dsh|yunzai/` 已废弃）。
 * - 标题（§D2）：
 *   - 群聊：`群(<群号>)`；群号拿不到 → `群<group_openid 前 8 位>`；
 *   - 私聊：`<昵称>(<QQ号>)`；昵称拿不到 → `<openid>(<QQ号>)`；
 *     两者都拿不到 → `私聊<openid 前 8 位>`。
 *   官方机器人**没有**私聊好友列表接口（2026-12-01 核实，见 src/bot-channel-row.ts
 *   头注释），所以私聊昵称不编造；群成员昵称可用 `groupMembersUrl` 查（§D2 已核实）。
 *
 * 自动会话表（§E3）：`~/.as-one/bot-auto-sessions.json`，与人工绑定表
 * `bot-bindings.json` 分开，避免每天新增绑定行。
 */

import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asOneHome } from "./bot-bindings.js";

/** 新键：所有机器人的聊天会话工作区（batch5 §D1）。 */
export const CHAT_WORKSPACE_KEY = "bot.chat.workspace";
/** 旧键：yunzai 专用工作区，仅兼容读（设置页只暴露新键）。 */
export const LEGACY_CHAT_WORKSPACE_KEY = "bot.mhy.workspace";

/** 消息来源机器人（与 AsOneBotFrame.bot 同口径）。 */
export type ChatSessionBot = "dsh" | "yunzai";

/**
 * 读聊天工作区：新键非空优先，否则回退旧键。
 * 返回空串 = 未配置（不启用自动会话）。
 */
export function resolveChatWorkspace(
	read: (key: string) => string | undefined,
): string {
	const fresh = String(read(CHAT_WORKSPACE_KEY) ?? "").trim();
	if (fresh !== "") return fresh;
	return String(read(LEGACY_CHAT_WORKSPACE_KEY) ?? "").trim();
}

/**
 * 自动建会话工作区（2026-12-06 用户定案）：dsh 直接用配置的根目录，不再按 bot 分子目录；
 * yunzai 无自动建会话功能，返回空串以阻止任何自动建会话路径误用。
 */
export function workspaceDirFor(root: string, bot: ChatSessionBot = "dsh"): string {
	if (bot === "yunzai") return "";
	return String(root ?? "").trim().replace(/[\\/]+$/u, "");
}

/** 自动会话表路径：`~/.as-one/bot-auto-sessions.json`（可被 AS_ONE_HOME 覆盖）。 */
export function autoSessionsFilePath(env: NodeJS.ProcessEnv = process.env): string {
	return join(asOneHome(env), "bot-auto-sessions.json");
}

/** 自动会话表条目（用户 2026-12-03 m18599 定案）：sessionId + retitled 幂等标记
 *  （后台补昵称 rename 成功后置 true，避免每次消息都重试）。 */
export interface AutoSessionEntry {
	sessionId: string;
	/** 已按昵称 rename 过（标题不再是降级值）。 */
	retitled?: boolean;
}

/** 读自动会话表（文件不存在/损坏 → 空对象；不抛）。兼容旧纯字符串值形态。 */
export function readAutoSessionsFile(env: NodeJS.ProcessEnv = process.env): Record<string, AutoSessionEntry> {
	try {
		const raw = JSON.parse(readFileSync(autoSessionsFilePath(env), "utf8")) as unknown;
		if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
		const out: Record<string, AutoSessionEntry> = {};
		for (const [key, value] of Object.entries(raw as Record<string, unknown>)) {
			if (key.trim() === "") continue;
			// 旧形态：value 是 sessionId 字符串 → 包一层（retitled=false）。
			if (typeof value === "string") {
				const sid = value.trim();
				if (sid !== "") out[key] = { sessionId: sid };
				continue;
			}
			const entry = value as AutoSessionEntry | null;
			if (entry && typeof entry.sessionId === "string") {
				const sid = entry.sessionId.trim();
				if (sid !== "") out[key] = { ...entry, sessionId: sid };
			}
		}
		return out;
	} catch {
		return {};
	}
}

/** 写自动会话表（全量覆盖；失败不抛，由调用方决定是否 warn）。 */
export function writeAutoSessionsFile(
	entries: Record<string, AutoSessionEntry>,
	env: NodeJS.ProcessEnv = process.env,
): void {
	const file = autoSessionsFilePath(env);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, JSON.stringify(entries, null, 2), "utf8");
}

/** 前 8 位（用于降级标题；空串保持空）。 */
function head8(id: string): string {
	const s = String(id ?? "").trim();
	return s.length <= 8 ? s : s.slice(0, 8);
}

/** 会话标题参数。 */
export interface AutoSessionTitleArgs {
	/** 消息来源机器人（决定私聊是否有 QQ 号、群号是否可得）。 */
	bot: ChatSessionBot;
	/** 群成员/其它来源查到的昵称（拿不到传空串）。 */
	nick?: string;
}

/**
 * 按 §D2 生成会话标题。key 形如 `private:<openid>` / `group:<group_openid>`。
 *
 * 昵称来源（用户 2026-12-03 m18599 定案）：官方机器人现在有 bot_identity 本地
 * 缓存（入站消息异步登记，TTL 7 天），私聊昵称/群名拿得到——标题直接用昵称；
 * 拿不到（no_friend/未登记）时降级 `私聊XXXX` / `群XXXX`，后台拿到再 rename。
 * yunzai 帧的 QQ 号仍保留在标题里（`昵称(QQ号)` / `群(群号)`），现状不变。
 */
export function autoSessionTitleOf(key: string, args: AutoSessionTitleArgs): string {
	const raw = String(key ?? "").trim();
	const sep = raw.indexOf(":");
	const kind = sep >= 0 ? raw.slice(0, sep) : "";
	const id = sep >= 0 ? raw.slice(sep + 1) : raw;
	const nick = String(args.nick ?? "").trim();
	const qqNumber = args.bot === "yunzai" ? id : "";
	if (kind === "group") {
		// yunzai 帧保留现状「群(群号)」；官方帧有群名用群名，否则降级群XXXX。
		if (qqNumber !== "") return `群(${qqNumber})`;
		return nick !== "" ? nick : `群${head8(id)}`;
	}
	// 私聊：yunzai 帧保留「昵称(QQ号)」/「id(QQ号)」；官方帧有昵称用昵称，否则降级私聊XXXX。
	if (qqNumber !== "") return nick !== "" ? `${nick}(${qqNumber})` : `${id}(${qqNumber})`;
	return nick !== "" ? nick : `私聊${head8(id)}`;
}

/** 从 key 取 openid/target id（`private:<x>` → x）。 */
export function autoSessionTargetId(key: string): string {
	const raw = String(key ?? "").trim();
	const sep = raw.indexOf(":");
	return sep >= 0 ? raw.slice(sep + 1) : raw;
}
