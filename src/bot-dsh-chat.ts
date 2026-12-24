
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
		upsertBinding,
} from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";
import { createRelay, assistantTextOf } from "./bot-relay.js";
import type { RelayAgents, RelayRoute } from "./bot-relay.js";
import { createAutoSessions } from "./bot-auto-session.js";
import type { AutoSessionDeps, AutoSessions } from "./bot-auto-session.js";
import {
	autoSessionTitleOf,
	readAutoSessionsFile,
	resolveChatWorkspace,
	workspaceDirFor,
	writeAutoSessionsFile,
} from "./bot-chat-workspace.js";
import type { ChatSessionBot } from "./bot-chat-workspace.js";
import { createBotSessionViaHost, workspaceMainDirectoryOf } from "./bot-session-host.js";
import type { HostSessionDeps } from "./bot-session-host.js";
import { applyDefaultChatModel, parseDefaultChatModel } from "./bot-chat-default-model.js";
// 「回复通知」等待窗口（2026-12-16）：通知行打开的窗口期内，本行让出入站帧，
// 由 notify 行独占 —— 见监听入口的检查。
import { activeNoticeUntilOf } from "./bot-notice-store.js";
import {
	chatPersonaKeyOf,
	createPersonaInjector,
	readPersonaFileFromDir,
} from "./bot-persona-inject.js";
import type { BotSource } from "./bot-persona-inject.js";
import { chatFrameOf, checkBotChatAuth, parseBotChatRequest } from "./bot-chat-api.js";
import { readFileSync } from "node:fs";
import { join } from "node:path";
import { asOneHome } from "./bot-bindings.js";


/**
 * 未绑定自动建会话时下发的预设 id。
 *
 * 2026-12-14 用户定案：改用 DSH 自带的 **chat** 预设（`"chat"`）—— 原自建 preset-bot
 * 行连同其精简工具集一并移除，QQ 聊天会话与其它普通会话完全同形。代价是失去 preset-bot
 * 里挂的 present 类工具（用户明确接受）。「这是不是自动聊天会话」的判据随之从会话投影的
 * agentPreset 改记绑定行的 `auto` 标记（见 bot-bindings.ts 的 BotBinding.auto）。
 */
const BOT_AGENT_PRESET = "chat";

/** 定时唤醒巡检间隔。 */
const SCHEDULE_TICK_MS = 30_000;

/** 聊天 HTTP 接口路径（yunzai 侧插件调用）。 */
export const CHAT_API_PATH = "/as-one/api/bot/chat";

/** 接口回复等待上限（毫秒）：会话回合超时返回空回复，不挂住 yunzai 侧请求。 */
const CHAT_API_WAIT_MS = 120_000;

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

/** bot_identity 读取器窄投影（用户 2026-12-03 m18599：标题先用本地缓存昵称）。 */
type BotIdentityDb = {
	get(kind: "private" | "group", openid: string): { nickname?: string | null } | undefined;
};

/** 从宿主 core 服务取 bot_identity；缺失返回 undefined（按未登记处理）。 */
function botIdentityOf(ctx: Context): BotIdentityDb | undefined {
	try {
		const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
			| { runtime?: { db?: { botIdentity?: BotIdentityDb } } }
			| undefined;
		const db = core?.runtime?.db?.botIdentity;
		return db && typeof db.get === "function" ? db : undefined;
	} catch {
		return undefined;
	}
}

/** key（`private:<openid>` / `group:<openid>`）→ kind+openid；非法返回 undefined。 */
function parseAutoSessionKey(key: string): { kind: "private" | "group"; openid: string } | undefined {
	const raw = String(key ?? "").trim();
	const sep = raw.indexOf(":");
	if (sep < 0) return undefined;
	const kind = raw.slice(0, sep);
	const openid = raw.slice(sep + 1);
	if ((kind !== "private" && kind !== "group") || openid.trim() === "") return undefined;
	return { kind, openid };
}

/** 引用上下文前缀（QQ「回复」一条消息时，让会话知道在回复什么）。 */
function quotedPrefix(f: AsOneBotFrame): string {
	if (!f.quotedText) return "";
	const scope = f.quotedGroupId ?? (f.messageType === "group" ? f.targetId : undefined);
	const where = scope !== undefined ? `[引用 群 ${scope}]` : "[引用]";
	return `${where} ${f.quotedUserId || "未知"}：${f.quotedText}\n`;
}

/**
 * 入站文本 → 投递文本：群聊带发送者与来源，私聊保持原样；引用回复带被引用上下文。
 *
 * 群聊标记 `[群 <id> @]` 原本是 bot-assistant 行的格式；用户 2026-12-04 m25000 删档位
 * 后两行合并，统一用带 `@` 的这个格式（原 chat 行是 `[群 <id>]`）。副作用：群聊绑定
 * 收到的历史标记会从无 `@` 变成带 `@`，只有文本差异，不影响解析。
 */
function incomingText(f: AsOneBotFrame): string {
	const quoted = quotedPrefix(f);
	if (f.messageType !== "group") return quoted + f.text.trim();
	const sender = f.raw as { sender?: { card?: unknown; nickname?: unknown } } | null | undefined;
	const name = String(sender?.sender?.card ?? sender?.sender?.nickname ?? "").trim() || f.userId;
	return `${quoted}[群 ${f.targetId} @] ${name}：${f.text.trim()}`;
}

export function applyChatAssembly(
  ctx: Context,
  channel: AsOneBotChannelService,
  config: AsOneBotConfigService | undefined,
  persona: AsOneBotPersonaService | undefined,
): () => void {
  // 用户 2026-12-13 定案：合并后三个服务由 bot-dsh 行本地传入，不再 ctx.get 跨行解析。
  // agents 缺失时降级为「不装配 chat 子功能」，不能连累 bot-dsh 的通道 WS
  // （原 bot-chat 行缺 agents 时也是 skipped，不影响通道行）。宿主可能把 agents
  // 挂在 ctx.agents 或 ctx.get("agents") 两种位置，两处都要认。
  const agentsValue =
    (ctx as unknown as { agents?: unknown }).agents ??
    (ctx as unknown as { get(name: string): unknown }).get("agents");
  if (agentsValue === undefined) {
    return () => {};
  }
  const dispose = (() => {
		const agents = agentsValue as RelayAgents;
		// 用户 2026-12-04 m25000 定案删档位后，bot-dsh 行是唯一的 QQ 会话入口，
		// turn/end 兜底对所有绑定生效（2026-12-08 工具删除后不再探测/催复）。
		const relay = createRelay({ agents, channel, logger: ctx.logger });

		/**
		 * bot_setting 读取器（用户 2026-12-01 定案）。用户 2026-12-04 m25000 删档位后
		 * 只剩聊天人设键（bot.mhy.persona / bot.channel.qqbot.persona）与指纹记录用；
		 * 读不到按未配置处理。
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
		 * 自动会话（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.4；
		 * 用户 2026-12-04 m25000 定案改为「未绑定也自动建会话 + 写绑定」）：
		 * bot.chat.workspace 非空时按「聊天对象」自动建会话并缓存；每次投递前校验，
		 * 归档/删除/损坏 → 重建后再投递。workspace 为空 → 退回绑定会话。
		 */
		const hostSessionDeps: HostSessionDeps = {};
		const injectSessionDeps = (): void => {
			const inject = (ctx as unknown as { inject?: (names: string[], cb: (child: { get(name: string): unknown }) => void) => void }).inject;
			if (typeof inject !== "function") return;
			inject.call(ctx, ["sessionController", "workspaceRegistry"], (child) => {
				const sc = child.get("sessionController") as
					| {
							create: (req: { workspaceId?: string; cwd?: string; agentPreset?: string }) => Promise<{ sessionId: string }>;
							rename?: (req: { sessionId: string; title: string }) => Promise<void>;
					  }
					| undefined;
				const ws = child.get("workspaceRegistry") as
					| {
							list: () => Array<{ id: string; title: string; path?: string; defaultEnvironmentId?: string }>;
							/** DSH 0.4 的 environments 服务（mainDirectory 读主目录）；0.3 下没有该属性。 */
							environments?: { mainDirectory(id: string): string };
					  }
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
			// 模型切换（bot.chat.default_model 的应用口）：QQ 自动建的是**普通根会话**，
			// 原生 sessionController.selectModel 可用（不像子代理会话那样被硬拒绝）。
			const scSelectModel = sc
				? (sc as { selectModel?: (req: { sessionId: string; provider: string; model: string }) => Promise<void> }).selectModel
				: undefined;
			if (typeof scSelectModel === "function") {
				hostSessionDeps.selectModel = async (a) => {
					try {
						await scSelectModel(a);
						return { ok: true as const };
					} catch (err) {
						return { ok: false as const, error: err instanceof Error ? err.message : String(err) };
					}
				};
			}
				if (ws && typeof ws.list === "function") {
					hostSessionDeps.findWorkspaceByPath = (path) => {
						const norm = (p: string) => p.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
						// 0.3 读 entry.path / 0.4 读 environments.mainDirectory(defaultEnvironmentId)，
						// 取不到的条目跳过（详见 bot-session-host.ts 的 workspaceMainDirectoryOf）。
						for (const entry of ws.list()) {
							const resolved = workspaceMainDirectoryOf(entry, ws.environments);
							if (resolved === undefined) continue;
							if (norm(resolved) === norm(path)) return { id: entry.id, name: entry.title, path: resolved };
						}
						return undefined;
					};
				}
			});
		};
		injectSessionDeps();
		/**
		 * batch5 §D/E3（用户 2026-12-01 晚间定案）+ 2026-12-03 m18599（昵称标题）：
		 * - 工作区键改 `bot.chat.workspace`（旧 `bot.mhy.workspace` 兼容读）；
		 * - 2026-12-06 用户定案：dshbot 直接在 `bot.chat.workspace` 根目录建会话，
		 *   yunzai 不参与自动建会话；
		 * - 自动会话写 `~/.as-one/bot-auto-sessions.json`（不污染人工绑定表）；
		 * - 标题先用 bot_identity 缓存昵称（零阻塞）；缓存空 → 降级标题，
		 *   创建后后台补昵称 rename 一次（afterCreate + markRetitled 幂等）。
		 */
		// afterCreate 在会话触发时才被调用（异步），故 deps 对象先建、管理器后挂钩子。
		const autoSessionsDeps: AutoSessionDeps = {
			workspace: (bot) => workspaceDirFor(resolveChatWorkspace(settings), bot ?? "dsh"),
			create: (a) =>
				createBotSessionViaHost(
					{ location: { kind: "workspace", path: a.workspace }, title: a.title },
					hostSessionDeps,
				),
			storage: {
				load: () => readAutoSessionsFile(),
				save: (entries) => writeAutoSessionsFile(entries),
			},
			titleFor: async (key) => {
				const raw = String(key ?? "");
				const bot: ChatSessionBot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
				const rest = raw.slice(raw.indexOf(":") + 1);
				// 昵称（用户 2026-12-03 m18599 定案）：官方机器人现在有 bot_identity
				// 本地缓存（入站消息异步登记），标题直接用缓存昵称；拿不到降级。
				const parsed = parseAutoSessionKey(raw);
				const cachedNick = parsed
					? botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim()
					: undefined;
				return autoSessionTitleOf(rest, { bot, nick: cachedNick ?? "" });
			},
			log: (message) => ctx.logger?.warn?.(message),
		};
		const autoSessions = createAutoSessions(autoSessionsDeps);
		autoSessionsDeps.afterCreate = (key, sessionId) => {
			const parsed = parseAutoSessionKey(key);
			if (!parsed) return;
			void (async () => {
				// 强制回查一次昵称（忽略 TTL；失败/no_friend → null → 永不 rename）。
				const res = await channel.resolveBotIdentity?.(parsed.kind, parsed.openid);
				const nickname = res?.nickname?.trim();
				if (!nickname) return;
				const raw = String(key ?? "");
				const bot: ChatSessionBot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
				const rest = raw.slice(raw.indexOf(":") + 1);
				const renamed = await hostSessionDeps.renameSession?.({
					sessionId,
					title: autoSessionTitleOf(rest, { bot, nick: nickname }),
				});
				if (renamed && renamed.ok) {
					autoSessions.markRetitled(key);
				} else {
					ctx.logger?.warn?.(
						`[as-one] bot chat 后台补昵称 rename 失败（${key}）：${renamed?.error ?? "未知原因"}`,
					);
				}
			})().catch((err: unknown) => {
				ctx.logger?.warn?.(
					`[as-one] bot chat 后台补昵称异常（${key}）：${err instanceof Error ? err.message : String(err)}`,
				);
			});
		};

		/** 人设段落（启用且文件可读时非空；投递前拼接）。 */
		const personaPrefixOf = (): string => (persona?.personaPrefix() ?? "");

		/** bot_setting 写入（记录人设指纹；缺 set 时退化为每次注入）。 */
		const setSetting = (key: string, value: string): void => {
			try {
				botSetting?.set?.(key, value);
			} catch {
				/* 写失败不阻断投递 */
			}
		};

		/**
		 * 人设「完整注入一次」（用户 2026-12-01 定案）：按会话记录 sha1 指纹，
		 * 未注入/指纹变化才前置完整人设；换人设或文件内容变了会重注入。
		 */
		const personasDir = join(asOneHome(), "personas");
		const personaInjector = createPersonaInjector({
			settings,
			setSetting,
			readPersonaFile: (name) => readPersonaFileFromDir(personasDir, name),
		});

		/**
		 * 绑定级两段提示词（用户 2026-11-30 定案，2026-12-01 修订）：模式说明 =
		 * 绑定 modePromptPath 文件（2026-12-16 定案：未配置 = 不注入内置文案，
		 * 行为与 DSH 自带预设一致）；
		 * 人设按来源 bot 选键（bot.mhy.persona / bot.channel.qqbot.persona）→
		 * 未配置回落全局默认；绑定级 personaPath / modePromptPath 仍最高优先。
		 * 人设段由 personaInjector 决定「注入一次」。
		 */
		const promptPrefixOf = (binding: BotBinding, sessionId: string, bot: BotSource): string => {
			const personaSegment = personaInjector.segmentFor(sessionId, bot, binding.personaPath);
			return bindingPromptPrefixOf(binding, {
				globalPersonaPrefix: personaPrefixOf,
				settings,
				bot,
				personaSegmentOverride: personaSegment,
			});
		};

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

		/** route → 本地缓存的昵称（bot_identity；拿不到返回空串，标题降级）。 */
		const nickOf = (route: string): string => {
			const parsed = parseAutoSessionKey(route);
			if (!parsed) return "";
			try {
				return botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim() ?? "";
			} catch {
				return "";
			}
		};

		/**
		 * 未绑定 → 自动建会话 + 写绑定 + 投递本条（用户 2026-12-04 m25000 定案：
		 * 「未绑定时自动建 chat 模式的对话」，私聊与群都建；一个 route 只一个会话，
		 * 已有绑定就复用；建会话用预设 `"bot"`）。
		 *
		 * 失败 fail-open：回一条 `⚠️ 无法创建会话：<原因>`，同一 route 只 warn 一次，
		 * 不反复重试建（避免刷屏 + 避免连点建出一堆会话）。
		 *
		 * 绑定写失败不阻塞消息（降级为一次性会话）：写盘失败只在日志里留痕，
		 * 消息仍照常投递。
		 */
		const unboundCreateFailed = new Set<string>();
		const autoBindAndDeliver = async (f: AsOneBotFrame, route: string, bot: BotSource): Promise<void> => {
			const target: RelayRoute = { kind: f.messageType, id: f.targetId };
			// 工作区（2026-12-06 定案）：dsh 配了 bot.chat.workspace 就直接用根目录；
			// yunzai 无自动建会话功能，workspaceDirFor 返回空串 → 退回进程 cwd
			// （DSH createSession 的 cwd 分支，不冒充工作区）。绝不空跑到 resolve("")。
			const configured = workspaceDirFor(resolveChatWorkspace(settings), bot);
			const cwd = configured !== "" ? configured : process.cwd();
			const created = await createBotSessionViaHost(
				{
					location: { kind: "cwd", path: cwd },
					title: autoSessionTitleOf(route, { bot, nick: nickOf(route) }),
					agentPreset: BOT_AGENT_PRESET,
				},
				hostSessionDeps,
			);
			if (!created.ok || !created.sessionId) {
				const reason = created.error ?? created.warning ?? "未知原因";
				if (!unboundCreateFailed.has(route)) {
					unboundCreateFailed.add(route);
					ctx.logger?.warn?.(`[as-one] bot-chat 自动建会话失败（${route}）：${reason}`);
					// 明确回执：让用户在 QQ 里看到失败原因，而不是消息石沉大海。
					void Promise.resolve()
						.then(() => channel.send(target, `⚠️ 无法创建会话：${reason}`))
						.catch((err: unknown) => {
							ctx.logger?.warn?.(`[as-one] bot-chat 建会话失败回执发送失败（${route}）：`, err);
						});
				}
				return;
			}
			unboundCreateFailed.delete(route);
			const sessionId = created.sessionId;
			// 任务卡 L（用户 2026-12-08 定案）：自动建会话后按 `bot.chat.default_model`
			// 设置默认模型。QQ 自动会话是普通根会话，直接走宿主 selectModel
			// （2026-12-14：subagent-model-api 机制随子代理模型机制一并移除）。
			// 配置为空完全不动，失败只 warn、绝不阻塞绑定与投递（fail-open）。
			const defaultChatModel = parseDefaultChatModel(settings("bot.chat.default_model"));
			if (defaultChatModel !== null) {
				// 2026-12-16 用户报障（默认模型未生效）：这里原来是 `void` —— 首条消息
				// 投递时 selectModel 可能还没跑完，这条消息在**旧模型**上跑。改成 await：
				// 建会话后多一次本地宿主往返，换「首条消息就用上新模型」。fail-open 不变
				//（applyDefaultChatModel 内部已吞错只 warn，await 不会抛）。
				await applyDefaultChatModel(
					{ selectModel: (req) => hostSessionDeps.selectModel!(req), logger: ctx.logger },
					sessionId,
					defaultChatModel,
				);
			}
			// 写绑定表（唯一真源）：失败只降级为一次性会话，不阻塞本条消息。
			// auto=true：标记这是 bot-chat 自动建会话（「收到」回执判据，见 bot-dsh-row）。
			const saved = upsertBinding(route, sessionId, undefined, true);
			if (!saved.ok) {
				ctx.logger?.warn?.(`[as-one] bot-chat 自动绑定写入失败（${route}）：${saved.error ?? "未知原因"}`);
			}
			// 本条消息也要带人设：新建会话后指纹未写，segmentFor 会完整注入一次。
			const freshBinding = bindingFor(loadBindings().bindings, route);
			const deliverText =
				freshBinding !== undefined
					? promptPrefixOf(freshBinding, sessionId, bot) + incomingText(f)
					: incomingText(f);
			try {
				await relay.deliver(sessionId, target, deliverText);
			} catch (err) {
				ctx.logger?.warn?.(`[as-one] bot-chat 自动会话投递失败（${sessionId}）：`, err);
			}
		};

		const offInbound = (ctx as unknown as {
			on(event: string, listener: (payload: unknown) => void): () => void;
		}).on("asOne:bot-message", (frame: unknown) => {
			const f = frame as AsOneBotFrame;
			if (!f || (f.messageType !== "private" && f.messageType !== "group")) return;
			if (typeof f.text !== "string" || f.text.trim() === "") return;

			const route = chatKeyOf(f.messageType, f.targetId);
			// 2026-12-16 用户报障（bot 消息被投递到两处）：通知行打开「回复通知」
			// 等待窗口（✅ 完成通知后 REPLY_WINDOW_MS 内）时，这条入站帧由 notify
			// 行独占 —— 用户是在回那条通知，chat 让出。窗口过期自动失效，窗口外
			// 行为逐字不变。查在 route 算出之后、绑定查找之前：chat 先注册先执行，
			// 查的时候窗口还在（notify 尚未消费）⇒ 正确跳过。
			if (activeNoticeUntilOf(route) > 0) return;
			const bot: BotSource = f.bot === "yunzai" ? "yunzai" : "dsh";
			const { bindings } = loadBindings();
			const binding = bindingFor(bindings, route);
			if (!binding) {
				// 用户 2026-12-04 m25000 定案：未绑定不再丢弃，改为自动建会话 + 写绑定。
				// 群聊仍需 @（否则等于把群里每句闲聊都投进会话）。
				if (f.messageType === "group" && !f.atBot) return;
				void autoBindAndDeliver(f, route, bot);
				return;
			}
			// 用户 2026-12-06 定案：绑定路由优先走绑定会话，不进 autoSessions，
			// 避免 bot.chat.workspace 命中「笔记」时覆盖人工绑定。
			// 用户 2026-11-29 定案：绑定存在即可唤醒（独立唤醒名单机制已删除）。

			// 私聊视为 @：全部唤醒；群聊看 @ 与唤醒词。
			const woken =
				f.messageType === "group"
					? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== ""
					: true;
			if (!woken) return;

			void (async () => {
				const target: RelayRoute = { kind: f.messageType, id: f.targetId };
				// 用户 2026-12-06 定案：人工绑定优先于 bot.chat.workspace 的自动会话，
				// 防止已绑定群聊被默认工作区的「笔记」会话接管。
				const sessionId = sessionOf(binding);
				if (sessionId === "") return;
				const deliverText = promptPrefixOf(binding, sessionId, bot) + incomingText(f);
				try {
					await relay.deliver(sessionId, target, deliverText);
				} catch (err) {
					ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${sessionId}):`, err);
				}
			})();
		});

		/** 会话事件 → 中继记账（回答只发回由 QQ 投递触发的回合）。 */
		const offEvent = (ctx as unknown as {
			on(event: string, listener: (session: unknown, event: unknown) => void): () => void;
		}).on("session/event", (session: unknown, event: unknown) => {
			const ev = event as { type?: string; data?: { reason?: { kind?: unknown } } };
			if (!ev?.type) return;
			const ref = session as { id?: unknown; header?: { id?: unknown } } | null | undefined;
			const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
			if (sessionId === "") return;
			relay.onSessionEvent(sessionId, ev);
			// 聊天 HTTP 接口的回复捕获（用户 2026-12-01 定案：接口返回回复文本）。
			const waiter = apiWaiters.get(sessionId);
			if (waiter) {
				if (ev.type === "assistant/message") {
					const text = assistantTextOf(ev as never);
					if (text.trim() !== "") waiter.texts.push(text);
				} else if (ev.type === "turn/end") {
					const kind = ev.data?.reason?.kind;
					settleWaiter(sessionId, kind === undefined || kind === null || kind === "completed");
				}
			}
		});

		/**
		 * 聊天 HTTP 接口（用户 2026-12-01 定案，batch2 §三.1）：yunzai 机器人聊天
		 * 走本机接口，复用本行绑定/唤醒/自动会话逻辑；返回本回合回复文本。
		 * 最小鉴权：仅回环地址 + 可选 `bot.api.token`。
		 */
		const apiWaiters = new Map<
			string,
			{ texts: string[]; resolve: (t: string) => void; timer: ReturnType<typeof setTimeout> }
		>();
		const settleWaiter = (sessionId: string, ok: boolean): void => {
			const w = apiWaiters.get(sessionId);
			if (!w) return;
			apiWaiters.delete(sessionId);
			clearTimeout(w.timer);
			w.resolve(ok ? w.texts.join("") : "");
		};
		const waitReply = (sessionId: string, timeoutMs = CHAT_API_WAIT_MS): Promise<string> =>
			new Promise((resolve) => {
				const timer = setTimeout(() => {
					apiWaiters.delete(sessionId);
					resolve("");
				}, timeoutMs);
				timer.unref?.();
				apiWaiters.set(sessionId, { texts: [], resolve, timer });
			});

		const webServer = (ctx as unknown as {
			webServer?: {
				register(route: {
					kind: "exact";
					path: string;
					auth?: "anonymous" | "required" | "deny";
					handler: (req: unknown, res: unknown) => void;
				}): () => void;
			};
		}).webServer;
		const handleChatApi = async (reqRaw: unknown, resRaw: unknown): Promise<void> => {
			type Req = {
				method?: string;
				headers?: Record<string, unknown>;
				socket?: { remoteAddress?: string };
				on(event: string, cb: (chunk?: unknown) => void): void;
			};
			type Res = { writeHead(code: number, headers?: Record<string, string>): void; end(body?: string): void };
			const req = reqRaw as Req;
			const res = resRaw as Res;
			const reply = (status: number, body: unknown): void => {
				res.writeHead(status, { "Content-Type": "application/json" });
				res.end(JSON.stringify(body));
			};
			const auth = checkBotChatAuth({
				remoteAddress: req.socket?.remoteAddress,
				tokenHeader: typeof req.headers?.["x-as-one-bot-token"] === "string" ? String(req.headers["x-as-one-bot-token"]) : undefined,
				configuredToken: settings("bot.api.token") ?? "",
			});
			if (!auth.ok) {
				reply(auth.status, { ok: false, error: auth.error });
				return;
			}
			if (String(req.method ?? "").toUpperCase() !== "POST") {
				reply(405, { ok: false, error: "只支持 POST" });
				return;
			}
			const rawBody = await new Promise<string>((resolve) => {
				let text = "";
				let done = false;
				const finish = (): void => {
					if (done) return;
					done = true;
					resolve(text);
				};
				req.on("data", (chunk?: unknown) => {
					if (typeof chunk === "string") text += chunk;
					else if (chunk instanceof Uint8Array) text += Buffer.from(chunk).toString("utf8");
					if (text.length > 64 * 1024) finish();
				});
				req.on("end", finish);
				req.on("error", finish);
			});
			let parsed: unknown;
			try {
				parsed = JSON.parse(rawBody);
			} catch {
				reply(400, { ok: false, error: "请求体不是合法 JSON" });
				return;
			}
			const body = parseBotChatRequest(parsed);
			if (!body.ok) {
				reply(400, { ok: false, error: body.error });
				return;
			}
			const request = body.request;
			const route = chatKeyOf(request.target.kind, request.target.id);
			const { bindings } = loadBindings();
			const binding = bindingFor(bindings, route);
			// 行为由绑定会话的预设区分（用户 2026-12-04 m25000 定案：档位概念删除）。未绑定 → 404，其余照常处理。
			// 用户 2026-12-06 定案：绑定路由优先，自动会话只服务未绑定路由。
		const botKey = `${request.bot}:${route}`;
		let sessionId = binding ? sessionOf(binding) : "";
		// 本次会话是不是自动建的（决定要不要套默认模型：绑定会话的模型由用户
		// 在会话里自己选，自动会话才用 bot.chat.default_model）。
		let autoCreated = false;
		if (sessionId === "" && autoSessions.enabled()) sessionId = await autoSessions.sessionFor(botKey, request.bot);
		if (sessionId !== "" && (binding === undefined || sessionOf(binding) === "")) autoCreated = true;
		if (sessionId === "") {
			reply(404, { ok: false, error: `路由 ${route} 未绑定会话且未配置聊天工作区（bot.chat.workspace）` });
			return;
		}
		// 2026-12-16 用户报障（默认模型未生效）的 chat API 侧：自动建会话后同样要
		// 先 selectModel 再投递（与 bot-message 路径的 autoBindAndDeliver 对称）。
		// await：首条消息必须用上新模型；fail-open 不变（内部已吞错只 warn）。
		const defaultChatModel = parseDefaultChatModel(settings("bot.chat.default_model"));
		if (defaultChatModel !== null && autoCreated) {
			await applyDefaultChatModel(
				{ selectModel: (req) => hostSessionDeps.selectModel!(req), logger: ctx.logger },
				sessionId,
				defaultChatModel,
			);
		}
		const prefix = binding ? promptPrefixOf(binding, sessionId, request.bot) : "";
			const frame = chatFrameOf(request);
			const pendingReply = waitReply(sessionId);
			const delivered = await relay.deliver(sessionId, { kind: request.target.kind, id: request.target.id }, prefix + incomingText(frame));
			if (!delivered) {
				settleWaiter(sessionId, false);
				reply(502, { ok: false, error: "投递失败：会话不可用" });
				return;
			}
			const replyText = await pendingReply;
			if (replyText.trim() === "") {
				reply(200, { ok: false, error: "会话本回合没有产生回复（超时或回合失败）" });
				return;
			}
			reply(200, { ok: true, reply: replyText });
		};
		const disposeRoute = webServer?.register({
			kind: "exact",
			path: CHAT_API_PATH,
			// 2026-12-15：DSH 0.3.0-rc.2 起宿主 webServer 路由默认要浏览器 cookie；
			// yunzai 侧插件是**本机进程调用**（无 cookie），必须走匿名豁免，
			// 自带的回环 + bot.api.token 鉴权（checkBotChatAuth）仍在 handler 里照常执行。
			auth: "anonymous",
			handler: (req, res) => {
				void handleChatApi(req, res).catch((err: unknown) => {
					ctx.logger?.warn?.("[as-one] bot-chat HTTP 接口异常:", err);
					try {
						(res as { writeHead(code: number, headers?: Record<string, string>): void; end(body?: string): void }).writeHead(500, {
							"Content-Type": "application/json",
						});
						(res as { end(body?: string): void }).end(JSON.stringify({ ok: false, error: "内部错误" }));
					} catch {}
				});
			},
		});

		/** 定时唤醒：内存里记每个路由上次触发时间（重启后从启动时刻起算）。 */
		const lastFired = new Map<string, number>();
		const timer = setInterval(() => {
			try {
				if (config?.isWakeupGloballyEnabled && !config.isWakeupGloballyEnabled()) return;
				const { bindings } = loadBindings();
				const now = Date.now();
				for (const binding of bindings) {
          if (binding.schedule === null) continue;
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
						.deliver(sessionId, target, promptPrefixOf(binding, sessionId, "dsh") + binding.schedule.prompt)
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
			disposeRoute?.();
			for (const sessionId of [...apiWaiters.keys()]) settleWaiter(sessionId, false);
			relay.dispose();
		};
	  })();
  return dispose;
}
