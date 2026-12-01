/**
 * 聊天档「自动会话」管理器（用户 2026-12-01 定案，docs/bot-settings-page-impl.md §三.4；
 * batch5 §D/E3 扩展）。
 *
 * 背景：`bot.chat.workspace`（新键；旧 `bot.mhy.workspace` 兼容读）非空时，聊天档收到
 * 入站消息不再依赖人工预建绑定会话，而是按「聊天对象」（private:<openid> /
 * group:<openid>）在目标工作区自动建一个会话并缓存 sessionId；每次投递前校验会话
 * 状态，归档/删除/损坏 → 重建后再投递。workspace 为空 → 返回 ""，调用方退回旧绑定行为。
 *
 * batch5 §E3：自动建出的会话**不写** `bot-bindings.json`（避免每天新增绑定行），
 * 改存 `~/.as-one/bot-auto-sessions.json`（`{"private:<openid>":"<sessionId>"}`）；
 * 落盘/读盘由调用方注入（`storage`），本模块只做纯逻辑，便于单测。
 *
 * batch5 §D1：工作区按**消息来源机器人**分 `<workspace>/dsh/`、`<workspace>/yunzai/`；
 * `workspace(bot)` 由调用方按 bot 返回子目录。
 */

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
	 * 目标工作区路径（bot.chat.workspace + 按 bot 的子目录；空串 = 不启用自动会话）。
	 * 入参是消息来源机器人（batch5 §D1：dsh / yunzai 各一个子目录）。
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
		load: () => Record<string, string>;
		save: (entries: Record<string, string>) => void;
	};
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
}

/** 缓存 title 的前缀（DSH 会话列表里能看出是哪个聊天对象）。 */
function defaultTitleOf(key: string): string {
	return `QQ ${key}`;
}

export function createAutoSessions(deps: AutoSessionDeps): AutoSessions {
	const cache = new Map<string, string>();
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
				const sid = String(value ?? "").trim();
				if (key.trim() !== "" && sid !== "") cache.set(key, sid);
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
			storage.save(Object.fromEntries(cache));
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

	const sessionFor = async (key: string, bot?: AutoSessionBot): Promise<string> => {
		ensureLoaded();
		if (!enabled(bot)) return "";
		const cached = cache.get(key);
		if (cached !== undefined) {
			const alive = deps.isAlive?.(cached);
			if (alive === false) {
				cache.delete(key);
				persist();
			} else {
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
			if (cache.delete(key)) persist();
		},
		snapshot: () => new Map(cache),
	};
}
