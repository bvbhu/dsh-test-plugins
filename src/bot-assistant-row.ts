/**
 * bot-assistant 行 —— 已绑定路由（assistant 档）的 QQ 消息 → 人工创建的助理会话。
 *
 * patch 行 `@bvbhu/as-one/bot-assistant`。2026-11-27 用户定案：
 *   - 绑定表维护在配置文件 `~/.as-one/bot-bindings.json` 的 `bindings` 列表里（改完即生效）；
 *   - 只处理 mode=assistant 的绑定；未绑定 → 消息直接丢弃；mode=chat → bot-chat 行；
 *   - 唤醒规则（助理档，刻意简单）：私聊 → 直接唤醒；群聊 → 仅被 @ 唤醒；
 *   - 投递走 bot-relay（只 steer 一次；只把本回合回复发回 QQ）。
 *
 * 跨行契约：只 import type / 共享模块，零运行时依赖其他行。
 */

import type { AsOneBotChannelService, AsOneBotFrame, AsOneBotPersonaService } from "./bot-channel-service.js";
import type { Context } from "./context-types.js";
import { bindingFor, bindingPromptPrefixOf, chatKeyOf, loadBindings, resolveSessionRef } from "./bot-bindings.js";
import type { BotBinding, BotBindMode } from "./bot-bindings.js";
import { createRelay, probeDeliverMessageOfSession } from "./bot-relay.js";
import type { RelayAgents, RelayRoute } from "./bot-relay.js";
import { createPersonaInjector, readPersonaFileFromDir } from "./bot-persona-inject.js";
import { asOneHome } from "./bot-bindings.js";
import { join } from "node:path";

export const name = "@bvbhu/as-one/bot-assistant";
// bot-persona 注入（用户 2026-11-30 定案：三档模式均可选注入人设 —— assistant
// 档此前不拼人设，现在 personaPath 缺省回落全局默认时必须能拿到全局段落）。
export const inject = ["asOneBotChannel", "asOneBotPersona", "agents"];

/** 本行负责的档位（个人助理；旧 'assistant' 值已在 normalizeBinding 迁移到此档）。 */
const MODE: BotBindMode = "personal-assistant";

/** 引用上下文前缀（QQ「回复」一条消息时，让会话知道在回复什么）。 */
function quotedPrefix(f: AsOneBotFrame): string {
	if (!f.quotedText) return "";
	const scope = f.quotedGroupId ?? (f.messageType === "group" ? f.targetId : undefined);
	const where = scope !== undefined ? `[引用 群 ${scope}]` : "[引用]";
	return `${where} ${f.quotedUserId || "未知"}：${f.quotedText}\n`;
}

/** 入站文本 → 投递文本：群聊带发送者与来源，私聊保持原样；引用回复带被引用上下文。 */
function incomingText(f: AsOneBotFrame): string {
	const quoted = quotedPrefix(f);
	if (f.messageType !== "group") return quoted + f.text.trim();
	const sender = f.raw as { sender?: { card?: unknown; nickname?: unknown } } | null | undefined;
	const name = String(sender?.sender?.card ?? sender?.sender?.nickname ?? "").trim() || f.userId;
	return `${quoted}[群 ${f.targetId} @] ${name}：${f.text.trim()}`;
}

/** bot_setting 读取器窄投影（用户 2026-12-01 定案：模式说明/人设改读 bot_setting）。 */
type BotSettingDb = {
	get(key: string): { v?: string | null } | undefined;
	set?(key: string, value: string): void;
};

/** 从宿主 core 服务取 bot_setting；缺失返回 undefined（读不到按未配置处理）。 */
function botSettingOf(ctx: Context): BotSettingDb | undefined {
	try {
		const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
			| { runtime?: { db?: { botSetting?: BotSettingDb } } }
			| undefined;
		const db = core?.runtime?.db?.botSetting;
		return db && typeof db.get === "function" ? db : undefined;
	} catch {
		return undefined;
	}
}

export function apply(ctx: Context): void {
	const channel =
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as
			| AsOneBotChannelService
			| undefined;
	if (!channel || typeof channel.send !== "function") {
		ctx.logger?.warn?.("[as-one] bot channel service unavailable, bot-assistant row skipped");
		return;
	}
	/** 人设段落（缺省继承全局默认；personaPath="" 不注入；非空走绑定文件）。 */
	const persona =
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotPersona") as
			| AsOneBotPersonaService
			| undefined;
	const globalPersonaPrefix = (): string => (persona?.personaPrefix() ?? "");

	ctx.effect(() => {
		const agents = (ctx as unknown as { agents?: RelayAgents }).agents;
		// task-45：本行只服务 personal-assistant（超级助理）档 —— 正是 relay 里
		// relaxable、会真正调用 probeTools 的档位。探测链见 probeDeliverMessageOfSession
		// 的依据注释（dsh-agent / dsh-tools 源码行号）；拿不到一律 undefined → fail-open。
		const relay = createRelay({ agents, channel, logger: ctx.logger, probeTools: (sid) => probeDeliverMessageOfSession(agents, sid) });
		/** bot_setting 读取器（模式说明 bot.mode.*.desc / 人设 bot.mode.*.persona）。 */
		const botSetting = botSettingOf(ctx);
		const settings = (key: string): string | undefined => {
			try {
				return botSetting?.get(key)?.v ?? undefined;
			} catch {
				return undefined;
			}
		};
		/**
		 * 人设「完整注入一次」（用户 2026-12-01 定案）：助理/超级助理受
		 * bot.mode.*.personaInject 开关控制；按会话记录 sha1 指纹，换人设/文件变了才重注入。
		 */
		const personaInjector = createPersonaInjector({
			settings,
			setSetting: (key, value) => {
				try {
					botSetting?.set?.(key, value);
				} catch (err) {
					// 用户 2026-12-03 定案：仍不阻断投递，但不再静默——记下 key 便于排查。
					ctx.logger?.warn?.(`[as-one] 人设指纹写入失败（key=${key}），不影响本次投递:`, err);
				}
			},
			readPersonaFile: (name) => readPersonaFileFromDir(join(asOneHome(), "personas"), name),
		});
		/** 两段前缀（模式说明 + 一次注入的人设段）。 */
		const promptPrefixFor = (binding: BotBinding, sessionId: string): string =>
			bindingPromptPrefixOf(binding, {
				globalPersonaPrefix,
				settings,
				personaSegmentOverride: personaInjector.segmentFor(sessionId, binding.mode, "dsh", binding.personaPath),
			});

		/** 未绑定 / 未解析 / 被跳过只记一次日志（避免每条消息刷屏）。 */
		const logged = new Map<string, number>();
		const logOnce = (key: string, message: string): void => {
			const last = logged.get(key) ?? 0;
			if (Date.now() - last < 600_000) return;
			logged.set(key, Date.now());
			ctx.logger?.info?.(message);
		};

		/**
		 * 绑定 → 解析出真正的 sessionId；解析不到返回空串（并记一次日志）。
		 * lead m01991 定案：空 session（用户 m08493：未配置/静默）不记「解析不到」
		 * 错误日志 —— 它不是解析失败，是用户有意留空。
		 */
		const sessionOf = (binding: BotBinding): string => {
			const resolved = resolveSessionRef(binding.session);
			if (resolved === "" && binding.session.trim() !== "") {
				logOnce(
					`unresolved:${binding.route}`,
					`[as-one] bot-assistant: binding ${binding.route} 的 session「${binding.session}」解析不到（检查 ~/.as-one/bot-bindings.json）`,
				);
			}
			return resolved;
		};

		const offInbound = (ctx as unknown as {
			on(event: string, listener: (payload: unknown) => void): () => void;
		}).on("asOne:bot-message", (frame: unknown) => {
			const f = frame as AsOneBotFrame;
			if (!f || (f.messageType !== "private" && f.messageType !== "group")) return;
			if (typeof f.text !== "string" || f.text.trim() === "") return;

			const route = chatKeyOf(f.messageType, f.targetId);
			const { bindings } = loadBindings();
			const binding = bindingFor(bindings, route);
			if (!binding) {
				logOnce(`unbound:${route}`, `[as-one] bot-assistant: route ${route} 未绑定（~/.as-one/bot-bindings.json），消息丢弃`);
				return;
			}
			if (binding.mode !== MODE) return; // 聊天档 → bot-chat 行
			// 用户 2026-11-29 定案：绑定存在即可唤醒（独立唤醒名单机制已删除）。
			// 助理档唤醒规则：私聊直接唤醒；群聊仅被 @ 唤醒。
			if (f.messageType === "group" && !f.atBot) return;

			const sessionId = sessionOf(binding);
			if (sessionId === "") return;
			const target: RelayRoute = { kind: f.messageType, id: f.targetId };
			void relay.deliver(sessionId, target, promptPrefixFor(binding, sessionId) + incomingText(f)).catch((err: unknown) => {
				ctx.logger?.warn?.(`[as-one] bot-assistant deliver failed (${sessionId}):`, err);
			});
		});

		/** 会话事件 → 中继记账（回答只发回由 QQ 投递触发的回合）。 */
		const offEvent = (ctx as unknown as {
			on(event: string, listener: (session: unknown, event: unknown) => void): () => void;
		}).on("session/event", (session: unknown, event: unknown) => {
			const ev = event as { type?: string };
			if (!ev?.type) return;
			const ref = session as { id?: unknown; header?: { id?: unknown } } | null | undefined;
			const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
			if (sessionId === "") return;
			relay.onSessionEvent(sessionId, ev);
		});

		ctx.logger?.info?.("[as-one] bot-assistant row mounted (bindings from ~/.as-one/bot-bindings.json)");
		return () => {
			offInbound();
			offEvent();
			relay.dispose();
		};
	}, "@bvbhu/as-one/bot-assistant: bound assistant sessions");
}