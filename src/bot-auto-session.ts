/**
 * 聊天档「自动会话」管理器（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.4；
 * batch5 §D/E3 扩展；2026-12-03 m18599 加后台补昵称 rename）。
 *
 * 背景：`bot.chat.workspace`（新键；旧 `bot.mhy.workspace` 兼容读）非空时，聊天档收到
 * 入站消息不再依赖人工预建绑定会话，而是按「聊天对象」（private:<openid> /
 * group:<openid>）在目标工作区自动建一个会话并缓存 sessionId；每次投递前校验会话
 * 状态，归档/删除/损坏 → 重建后再投递。workspace 为空 → 返回 ""，调用方退回旧绑定行为。
 *
 * batch5 §E3：自动建出的会话**不写** `bot-bindings.json`（避免每天新增绑定行），
 * 改存 `~/.as-one/bot-auto-sessions.json`；落盘/读盘由调用方注入（`storage`），
 * 本模块只做纯逻辑，便于单测。
 *
 * 2026-12-03 m18599：条目扩 `retitled` 幂等标记——标题先用降级值（缓存无昵称），
 * 后台拿到昵称再 rename 一次；rename 成功调 markRetitled，避免每次消息都重试。
 *
 * 2026-12-06 用户定案：dshbot 直接在 `bot.chat.workspace` 根目录建会话，
 * yunzai 不参与自动建会话（此前 batch5 §D1 按 bot 分子目录的旧行为已废弃）。
 */

import type { AutoSessionEntry } from "./bot-chat-workspace.js";

/** 会话来源机器人（与 AsOneBotFrame.bot 同口径）。 */
export type AutoSessionBot = "dsh" | "yunzai";

/** 创建会话参数（工作区路径 + 标题）。 */
export interface AutoSessionCreateArgs {
	workspace: string;
	title: string;
}

/** 宿主能力注入（行里由 sessionController/workspaceRegistry 包装）。 */
export interface AutoSessionDeps {
	/**
	 * 目标工作区路径（2026-12-06 定案：`bot.chat.workspace` 根目录；空串 = 不启用）。
	 * 入参保留 bot 以兼容既有调用点，yunzai 由调用方在自动建会话前排除。
	 */
	workspace: (bot?: AutoSessionBot) => string;
	/** 创建工作区会话；失败返回 ok:false + error。 */
	create: (a: AutoSessionCreateArgs) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
	/**
	 * 会话是否仍可用：false = 归档/删除/损坏（调用方重建）；
	 * true/undefined = 可用或无法校验（乐观保留，避免每条消息都重建）。
	 */
	isAlive?: (sessionId: string) => boolean | undefined;
	/**
	 * 会话标题（batch5 §D2：群聊 `群(<群号>)` / 私聊 `<昵称>(<QQ号>)`）。
	 * 缺省 → 旧的 `QQ <key>`（保持既有调用点行为）。
	 */
	titleFor?: (key: string) => string | Promise<string>;
	/**
	 * 会话表持久化（batch5 §E3：`~/.as-one/bot-auto-sessions.json`）。
	 * load 读全量；save 写全量。缺省 → 纯内存（既有测试口径）。
	 */
	storage?: {
		load: () => Record<string, AutoSessionEntry>;
		save: (entries: Record<string, AutoSessionEntry>) => void;
	};
	/**
	 * 后台补昵称（用户 2026-12-03 m18599 定案）：会话新建或复用后，若标题仍是
	 * 降级值（本地缓存无昵称），fire-and-forget 触发一次昵称查询；查询成功并
	 * rename 后由实现方调 `markRetitled(key)` 标记幂等。查询失败/no_friend →
	 * 永不 rename（保持降级标题）。实现方自行保证不阻塞、不抛。
	 */
	afterCreate?: (key: string, sessionId: string) => void;
	/** 日志（warn 级）。 */
	log?: (message: string) => void;
}

/** 自动会话管理器。 */
export interface AutoSessions {
	/** 是否配置了工作区（未配置 = 调用方走旧绑定逻辑）。 */
	enabled(): boolean;
	/** 按聊天对象取会话 id；未启用/创建失败 → ""。 */
	sessionFor(key: string, bot?: AutoSessionBot): Promise<string>;
	/** 丢弃某对象的缓存（投递失败/会话损坏时调用，下次重建）。 */
	invalidate(key: string): void;
	/** 当前缓存快照（key → sessionId，测试/诊断用）。 */
	snapshot(): ReadonlyMap<string, string>;
	/**
	 * 后台补昵称 rename 成功后标记（幂等；持久化 retitled: true 到 storage）。
	 * 2026-12-03 m18599：避免每次消息都重试 rename。
	 */
	markRetitled(key: string): void;
}

/** 缓存 title 的前缀（DSH 会话列表里能看出是哪个聊天对象）。 */
function defaultTitleOf(key: string): string {
	return `QQ ${key}`;
}

export function createAutoSessions(deps: AutoSessionDeps): AutoSessions {
	const cache = new Map<string, string>();
	/** 已按昵称 rename 过的 key（幂等闸；随 storage 持久化）。 */
	const retitled = new Set<string>();
	/** 后台补昵称在飞的 key（单飞：同 key 并发只触发一次）。 */
	const retitleInflight = new Set<string>();
	/** 是否已从 storage 装载过（懒加载，避免构造时读盘）。 */
	let loaded = false;

	const ensureLoaded = (): void => {
		if (loaded) return;
		loaded = true;
		const storage = deps.storage;
		if (!storage) return;
		try {
			const raw = storage.load();
			for (const [key, value] of Object.entries(raw)) {
				// 兼容旧纯字符串值形态（readAutoSessionsFile 已归一，这里再兜一层）。
				const v: unknown = value;
				const sid =
					typeof v === "string"
						? v.trim()
						: String((v as AutoSessionEntry | undefined)?.sessionId ?? "").trim();
				if (key.trim() !== "" && sid !== "") {
					cache.set(key, sid);
					if (v && typeof v === "object" && (v as AutoSessionEntry).retitled) {
						retitled.add(key);
					}
				}
			}
		} catch (err) {
			deps.log?.(
				`[as-one] bot chat 自动会话表读取失败：${err instanceof Error ? err.message : String(err)}`,
			);
		}
	};

	const persist = (): void => {
		const storage = deps.storage;
		if (!storage) return;
		try {
			const entries: Record<string, AutoSessionEntry> = {};
			for (const [key, sid] of cache) {
				entries[key] = { sessionId: sid, ...(retitled.has(key) ? { retitled: true } : {}) };
			}
			storage.save(entries);
		} catch (err) {
			deps.log?.(
				`[as-one] bot chat 自动会话表写入失败：${err instanceof Error ? err.message : String(err)}`,
			);
		}
	};

	const enabled = (bot?: AutoSessionBot): boolean => deps.workspace(bot).trim() !== "";

	const titleOf = async (key: string): Promise<string> => {
		const custom = deps.titleFor;
		if (!custom) return defaultTitleOf(key);
		try {
			const title = String(await custom(key)).trim();
			return title !== "" ? title : defaultTitleOf(key);
		} catch {
			return defaultTitleOf(key);
		}
	};

	/** 后台补昵称触发点：未 rename 过且不在飞才触发（fire-and-forget）。 */
	const maybeAfterCreate = (key: string, sessionId: string): void => {
		if (!deps.afterCreate || retitled.has(key) || retitleInflight.has(key)) return;
		retitleInflight.add(key);
		void Promise.resolve()
			.then(() => deps.afterCreate!(key, sessionId))
			.catch((err: unknown) => {
				deps.log?.(
					`[as-one] bot chat 后台补昵称失败（${key}）：${err instanceof Error ? err.message : String(err)}`,
				);
			})
			.finally(() => retitleInflight.delete(key));
	};

	const sessionFor = async (key: string, bot?: AutoSessionBot): Promise<string> => {
		ensureLoaded();
		// 2026-12-06 用户定案：yunzai 无自动建会话功能；即便缓存里有旧 key 也不复用。
		if (bot === "yunzai") return "";
		if (!enabled(bot)) return "";
		const cached = cache.get(key);
		if (cached !== undefined) {
			const alive = deps.isAlive?.(cached);
			if (alive === false) {
				cache.delete(key);
				retitled.delete(key);
				persist();
			} else {
				// 复用会话：若标题还是降级值（上次后台补昵称没成），再触发一次。
				maybeAfterCreate(key, cached);
				return cached;
			}
		}
		const workspace = deps.workspace(bot).trim();
		try {
			const created = await deps.create({ workspace, title: await titleOf(key) });
			if (!created.ok || !created.sessionId) {
				deps.log?.(
					`[as-one] bot chat 自动建会话失败（${key}）：${created.error ?? "未知原因"}（本条消息丢弃）`,
				);
				return "";
			}
			cache.set(key, created.sessionId);
			persist();
			maybeAfterCreate(key, created.sessionId);
			return created.sessionId;
		} catch (err) {
			deps.log?.(
				`[as-one] bot chat 自动建会话异常（${key}）：${err instanceof Error ? err.message : String(err)}`,
			);
			return "";
		}
	};

	return {
		enabled: () => enabled(),
		sessionFor,
		invalidate: (key: string) => {
			if (cache.delete(key)) {
				retitled.delete(key);
				persist();
			}
		},
		snapshot: () => new Map(cache),
		markRetitled: (key: string) => {
			if (!retitled.has(key)) {
				retitled.add(key);
				persist();
			}
		},
	};
}
