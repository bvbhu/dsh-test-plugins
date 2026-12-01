/**
 * 通知恢复（用户 m11906 定案）的纯逻辑：通知目标解析与指令绑定文本解析。
 *
 * 2026-12-01 官方 bot 迁移后的事实：C2C 入站帧的 targetId/userId 都是
 * `user_openid`，官方接口不返回 QQ 号。因此：
 * - 通知目标写 openid 直接可用；
 * - 历史纯数字 QQ 号项保留兼容，但找不到 openid 映射时**跳过 + warn 一次**，
 *   绝不把 QQ 号当 openid 发给官方接口（用户 2026-12-01 定案）；
 * - QQ 号→openid 的登记只由 D 节指令绑定完成，不从日志/DB 猜。
 *
 * 本模块只放纯函数，行文件之间仍不互相 import（arch.test R1）。
 */

import { parseNotifyTargets } from "./bot-channel-service.js";
import type { NotifyTarget } from "./bot-channel-service.js";

/** 主人 openid（D.3：首次 `#绑定`/`#解绑` 的发指令者自动成为主人）。 */
export const OWNER_OPENID_SETTING_KEY = "bot.owner.openid";

/** QQ号 → openid 兼容映射（仅供老配置，指令绑定不再写它）。 */
export const NOTIFY_OPENIDS_SETTING_KEY = "bot.notify.openids";

/** 通知路由字符串（与 `chatKeyOf(kind, id)` 同形）。 */
export type NotifyRouteKey = `${"private" | "group"}:${string}`;

/** 指令解析结果：`none` = 非指令，按普通聊天处理。 */
export type BindingCommand =
	| { kind: "none" }
	| { kind: "bind"; sessionRef: string }
	| { kind: "unbind" }
	| { kind: "status" };

/** 老配置里的 QQ 号 → openid 映射（由主人手工写入 bot_setting，不猜）。 */
export type NotifyOpenIdMap = Readonly<Record<string, string>>;

/** 中文/ASCII 全半角空格与常见引号都归一，便于 `#绑定　会话` / `#绑定「标题」`。 */
function normalizeArg(raw: string): string {
	return String(raw ?? "")
		.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
		.replace(/^[\s"'“”‘’`\[\]【】「」『』（）()]+|[\s"'“”‘’`\]】」』（）()]+$/g, "")
		.trim();
}

/**
 * 解析指令：仅识别 `#` 前缀（兼容全角＃）；大小写不敏感；群聊由调用方要求 atBot。
 * `#绑定 [会话标识]` 不带标识也合法（只登记通知目标，不动会话绑定）。
 */
export function parseBindingCommand(text: string): BindingCommand {
	const raw = normalizeArg(text);
	if (!raw.startsWith("#")) return { kind: "none" };
	const body = raw.slice(1).trim();
	const lower = body.toLowerCase();
	if (lower === "解绑" || lower === "unbind") return { kind: "unbind" };
	if (lower === "状态" || lower === "status") return { kind: "status" };
	if (lower === "绑定" || lower === "bind") return { kind: "bind", sessionRef: "" };
	const m = body.match(/^(?:绑定|bind)[\s:：]+(.+)$/i);
	if (m?.[1]) return { kind: "bind", sessionRef: normalizeArg(m[1]) };
	return { kind: "none" };
}

/**
 * 通知目标 → 可用路由：openid 原样，纯数字 QQ 号查映射；
 * 查不到返回 `null`（调用方 warn 一次并跳过），避免误发。
 *
 * 空配置（`bot.notify.targets=[]`）返回空数组 —— 用户显式删空就是不发通知
 * （parseNotifyTargets 的既有语义），D 节绑定会重新写入目标。
 */
export function resolveNotifyRoutes(
	rawTargets: string | null | undefined,
	rawSingle: string | null | undefined,
	rawLegacy: string | null | undefined,
	map: NotifyOpenIdMap,
	fallbackQQ = "3187192488",
): NotifyRouteKey[] {
	const targets = parseNotifyTargets(rawTargets, rawSingle, rawLegacy, fallbackQQ);
	const routes: NotifyRouteKey[] = [];
	const seen = new Set<string>();
	for (const target of targets) {
		const id = resolveNotifyOpenId(target, map);
		if (id === null) continue;
		const route = `${target.kind}:${id}`;
		if (seen.has(route)) continue;
		seen.add(route);
		routes.push(route as NotifyRouteKey);
	}
	return routes;
}

/**
 * 读 `bot.notify.targets` 的**已落盘**内容（不套 parseNotifyTargets 的缺省回落）。
 *
 * 为什么要单独一个函数：`parseNotifyTargets` 在键缺失时会回落到 `bot.owner.qq`
 * 再回落到缺省 3187192488，那是「没配置时也要能通知」的老语义。指令绑定（D 节）
 * 判断「是否首次绑定 / 已登记了哪些」必须看**真实写入过的东西**，否则默认号会被
 * 当成已经登记，首次 `#绑定` 会被误判为「已有主人」。
 *
 * 返回 `null` = 键缺失/空串/非法 JSON/非数组（视为还没写过）；数组（含 `[]`）原样。
 */
export function parseStoredNotifyTargets(raw: string | null | undefined): NotifyTarget[] | null {
	if (raw === null || raw === undefined) return null;
	const text = String(raw).trim();
	if (text === "") return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const out: NotifyTarget[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as { kind?: unknown; id?: unknown; remark?: unknown };
		const kind = rec.kind;
		const id = typeof rec.id === "string" ? rec.id.trim() : "";
		if (kind !== "private" && kind !== "group") continue;
		if (id === "") continue;
		const target: NotifyTarget = { kind, id };
		if (typeof rec.remark === "string" && rec.remark.trim() !== "") target.remark = rec.remark.trim();
		out.push(target);
	}
	return out;
}

/** 单个目标解析：openid 直用，QQ 号查映射（映射也要 trim，空串视为没有）。 */
export function resolveNotifyOpenId(target: NotifyTarget, map: NotifyOpenIdMap): string | null {
	const id = String(target.id ?? "").trim();
	if (id === "") return null;
	if (!/^\d+$/.test(id)) return id; // openid 可能含字母/下划线；长度不猜，交给官方接口
	const openId = String(map[id] ?? "").trim();
	return openId === "" ? null : openId;
}

/** 入站帧 → 通知路由字符串（私聊用 userId=openid，缺省退回 targetId；群用 targetId）。 */
export function frameRoute(
	messageType: "private" | "group" | string | undefined,
	targetId: string | undefined,
	userId: string | undefined,
): NotifyRouteKey {
	const kind = messageType === "group" ? "group" : "private";
	const id = kind === "group" ? String(targetId ?? "") : String(userId || targetId || "");
	return `${kind}:${id}`;
}

/** JSON 数组 persist（与 bot.notify.targets 既有格式一致，remark 保留）。 */
export function renderNotifyTargets(targets: readonly NotifyTarget[]): string {
	return JSON.stringify(
		targets.map((t) => {
			const out: NotifyTarget = { kind: t.kind, id: String(t.id ?? "").trim() };
			if (typeof t.remark === "string" && t.remark.trim() !== "") out.remark = t.remark.trim();
			return out;
		}),
	);
}
