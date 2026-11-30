/**
 * bot-chat 行 —— 已绑定路由（chat 档）的 QQ 消息 → 人工创建的聊天会话。
 *
 * patch 行 `@bvbhu/as-one/bot-chat`。2026-11-27 用户定案：
 *   - 绑定表维护在配置文件 `~/.as-one/bot-bindings.json` 的 `bindings` 列表里（改完即生效）；
 *   - 只处理 mode=chat 的绑定；未绑定 → 消息直接丢弃；mode=assistant → bot-assistant 行；
 *   - 唤醒规则（chat 档）：私聊视为 @ 全部唤醒；群聊被 @ 或命中唤醒词；定时唤醒另计；
 *   - 投递走 bot-relay（只 steer 一次；只把本回合回复发回 QQ）。
 *
 * 跨行契约（只 import type / 共享模块，零运行时依赖其他行）：
 *   - bot-channel 行 provide `asOneBotChannel` 与 `asOneBotConfig`；
 *   - bot-persona 行 provide `asOneBotPersona`（人设段落，chat 档投递前拼接）；
 *   - 入站帧事件 `asOne:bot-message`（本行订阅）；出站经 bot-relay → channel.send。
 */

import type {
	AsOneBotChannelService,
	AsOneBotConfigService,
	AsOneBotFrame,
	AsOneBotPersonaService,
} from "./bot-channel-service.js";
import type { Context } from "./context-types.js";
import {
	DEFAULT_WAKE_WORDS,
	bindingFor,
	bindingPromptPrefixOf,
	chatKeyOf,
	loadBindings,
	matchWakeWord,
	resolveSessionRef,
	targetOfRoute,
	isChatWakeMode,
} from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";
import { createRelay } from "./bot-relay.js";
import type { RelayAgents, RelayRoute } from "./bot-relay.js";
import { createAutoSessions } from "./bot-auto-session.js";
import { createBotSessionViaHost } from "./bot-session-host.js";
import type { HostSessionDeps } from "./bot-session-host.js";

export const name = "@bvbhu/as-one/bot-chat";
export const inject = ["asOneBotChannel", "asOneBotConfig", "asOneBotPersona", "agents"];

/** 定时唤醒巡检间隔。 */
const SCHEDULE_TICK_MS = 30_000;

/** bot_setting 读取器窄投影（用户 2026-12-01 定案：模式说明/人设改读 bot_setting）。 */
type BotSettingDb = { get(key: string): { v?: string | null } | undefined };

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
	return `${quoted}[群 ${f.targetId}] ${name}：${f.text.trim()}`;
}

export function apply(ctx: Context): void {
	const channel =
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as
			| AsOneBotChannelService
			| undefined;
	if (!channel || typeof channel.send !== "function") {
		ctx.logger?.warn?.("[as-one] bot channel service unavailable, bot-chat row skipped");
		return;
	}
	const config =
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotConfig") as
			| AsOneBotConfigService
			| undefined;
	/** 人设段落（bot-persona 行 provide；未注入/未启用时为空串，chat 档投递前拼接）。 */
	const persona =
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotPersona") as
			| AsOneBotPersonaService
			| undefined;

	ctx.effect(() => {
		const agents = (ctx as unknown as { agents?: RelayAgents }).agents;
		const relay = createRelay({ agents, channel, logger: ctx.logger });

		/**
		 * bot_setting 读取器（用户 2026-12-01 定案）：模式说明读 bot.mode.*.desc、
		 * 人设读 bot.mhy.persona / bot.mode.*.persona；读不到按未配置处理。
		 */
		const botSetting = botSettingOf(ctx);
		const settings = (key: string): string | undefined => {
			try {
				return botSetting?.get(key)?.v ?? undefined;
			} catch {
				return undefined;
			}
		};

		/**
		 * 聊天档自动会话（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.4）：
		 * bot.mhy.workspace 非空时按「聊天对象」自动建会话并缓存；每次投递前校验，
		 * 归档/删除/损坏 → 重建后再投递。workspace 为空 → 退回绑定会话。
		 */
		const hostSessionDeps: HostSessionDeps = {};
		const injectSessionDeps = (): void => {
			const inject = (ctx as unknown as { inject?: (names: string[], cb: (child: { get(name: string): unknown }) => void) => void }).inject;
			if (typeof inject !== "function") return;
			inject.call(ctx, ["sessionController", "workspaceRegistry"], (child) => {
				const sc = child.get("sessionController") as
					| {
							create: (req: { workspaceId?: string; cwd?: string }) => Promise<{ sessionId: string }>;
							rename?: (req: { sessionId: string; title: string }) => Promise<void>;
					  }
					| undefined;
				const ws = child.get("workspaceRegistry") as
					| { list: () => Array<{ id: string; title: string; path: string }> }
					| undefined;
				if (sc && typeof sc.create === "function") {
					hostSessionDeps.createSession = async (a) => {
						try {
							const res = await sc.create(a);
							return { ok: true as const, sessionId: res.sessionId };
						} catch (err) {
							return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
						}
					};
				}
				if (sc && typeof sc.rename === "function") {
					hostSessionDeps.renameSession = async (a) => {
						try {
							await sc.rename!(a);
							return { ok: true as const };
						} catch (err) {
							return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
						}
					};
				}
				if (ws && typeof ws.list === "function") {
					hostSessionDeps.findWorkspaceByPath = (path) => {
						const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
						for (const entry of ws.list()) {
							if (norm(entry.path) === norm(path)) return { id: entry.id, name: entry.title, path: entry.path };
						}
						return undefined;
					};
				}
			});
		};
		injectSessionDeps();
		const autoSessions = createAutoSessions({
			workspace: () => settings("bot.mhy.workspace") ?? "",
			create: (a) =>
				createBotSessionViaHost(
					{ mode: "chat", location: { kind: "workspace", path: a.workspace }, title: a.title },
					hostSessionDeps,
				),
			log: (message) => ctx.logger?.warn?.(message),
		});

		/** 人设段落（启用且文件可读时非空；chat 档投递前拼接；assistant 档不消费本行）。 */
		const personaPrefixOf = (): string => (persona?.personaPrefix() ?? "");

		/**
		 * 绑定级两段提示词（用户 2026-11-30 定案，2026-12-01 修订）：模式说明读
		 * bot.mode.*.desc、人设读 bot.mhy.persona（聊天档）→ 未配置回落全局默认；
		 * 绑定级 personaPath / modePromptPath 仍最高优先。
		 */
		const promptPrefixOf = (binding: BotBinding): string =>
			bindingPromptPrefixOf(binding, { globalPersonaPrefix: personaPrefixOf, settings });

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
					`[as-one] bot-chat: binding ${binding.route} 的 session「${binding.session}」解析不到（检查 ~/.as-one/bot-bindings.json）`,
				);
			}
			return resolved;
		};

		const wakeWordsOf = (binding: BotBinding): string[] =>
			binding.wakeWords.length > 0 ? binding.wakeWords : DEFAULT_WAKE_WORDS;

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
				logOnce(`unbound:${route}`, `[as-one] bot-chat: route ${route} 未绑定（~/.as-one/bot-bindings.json），消息丢弃`);
				return;
			}
			if (!isChatWakeMode(binding.mode)) return; // 个人助理档 → bot-assistant 行
			// 用户 2026-11-29 定案：绑定存在即可唤醒（独立唤醒名单机制已删除）。

			// 私聊视为 @：全部唤醒；群聊看 @ 与唤醒词。
			const woken =
				f.messageType === "group"
					? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== ""
					: true;
			if (!woken) return;

			const target: RelayRoute = { kind: f.messageType, id: f.targetId };
			const deliverText = promptPrefixOf(binding) + incomingText(f);
			// 用户 2026-12-01 定案：配置了聊天工作区 → 按聊天对象自动建/维护会话；
			// 投递失败（归档/删除/损坏）→ 丢弃缓存重建后重试一次。
			if (autoSessions.enabled()) {
				const autoKey = chatKeyOf(f.messageType, f.targetId);
				void (async () => {
					let sessionId = await autoSessions.sessionFor(autoKey);
					if (sessionId === "") {
						// 自动会话不可用（能力缺失/建失败）→ 退回绑定会话，别把消息吞掉。
						sessionId = sessionOf(binding);
						if (sessionId === "") return;
					}
					try {
						await relay.deliver(sessionId, target, deliverText);
					} catch (err) {
						autoSessions.invalidate(autoKey);
						ctx.logger?.warn?.(`[as-one] bot-chat 自动会话投递失败，重建后重试（${autoKey}）：`, err);
						const retry = await autoSessions.sessionFor(autoKey);
						if (retry === "") return;
						try {
							await relay.deliver(retry, target, deliverText);
						} catch (err2) {
							ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${retry}):`, err2);
						}
					}
				})();
				return;
			}

			const sessionId = sessionOf(binding);
			if (sessionId === "") return;
			void relay.deliver(sessionId, target, deliverText).catch((err: unknown) => {
				ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${sessionId}):`, err);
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

		/** 定时唤醒：内存里记每个路由上次触发时间（重启后从启动时刻起算）。 */
		const lastFired = new Map<string, number>();
		const timer = setInterval(() => {
			try {
				if (config?.isWakeupGloballyEnabled && !config.isWakeupGloballyEnabled()) return;
				const { bindings } = loadBindings();
				const now = Date.now();
				for (const binding of bindings) {
					if (!isChatWakeMode(binding.mode) || binding.schedule === null) continue;
					const target = targetOfRoute(binding.route);
					if (!target) continue;
					const last = lastFired.get(binding.route);
					if (last === undefined) {
						lastFired.set(binding.route, now);
						continue;
					}
					if (now - last < binding.schedule.everySeconds * 1000) continue;
					// 用户 2026-11-29 定案：绑定存在即可唤醒（独立唤醒名单机制已删除）。
					const sessionId = sessionOf(binding);
					if (sessionId === "") continue;
					lastFired.set(binding.route, now);
					void relay
						.deliver(sessionId, target, promptPrefixOf(binding) + binding.schedule.prompt)
						.catch((err: unknown) => {
							ctx.logger?.warn?.(`[as-one] bot-chat scheduled wake failed (${binding.route}):`, err);
						});
				}
			} catch (err) {
				ctx.logger?.warn?.("[as-one] bot-chat schedule tick failed:", err);
			}
		}, SCHEDULE_TICK_MS);

		ctx.logger?.info?.("[as-one] bot-chat row mounted (bindings from ~/.as-one/bot-bindings.json)");
		return () => {
			clearInterval(timer);
			offInbound();
			offEvent();
			relay.dispose();
		};
	}, "@bvbhu/as-one/bot-chat: bound chat sessions");
}