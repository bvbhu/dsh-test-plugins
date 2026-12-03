/**
 * bot_identity 纯逻辑 + store —— openid → 昵称/群名本地缓存
 *
 * 用户 2026-12-02 23:24 定案:界面所有 openid 位置显示昵称,拿不到才回落
 * 「好友 8069C8」/「群 B07027」(后 6 位短标识),永不显示完整 openid。
 *
 * 为什么本地缓存:官方接口有 10 QPS 配额且要带 access_token;界面渲染
 * 绝不能等网络——一律读这张表。入站消息触发异步登记(source=event),
 * TTL 7 天;面板「刷新昵称」强制回查(source=api,含 no_friend 重试一次)。
 * state=no_friend(40184001 无好友关系)永久不再自动重试。
 *
 * 本文件不依赖宿主:fetch/token 由 src/ 行注入(IdentityStoreDeps),
 * 面板读路径只调纯函数,零网络。
 */

/** TTL:7 天(用户定案;昵称变更低频,7 天足够新鲜)。 */
export const IDENTITY_TTL_MS = 7 * 24 * 60 * 60 * 1000;

/** unknown 态 30 分钟后才可再试(避免接口抖动时反复打)。 */
export const IDENTITY_UNKNOWN_RETRY_MS = 30 * 60 * 1000;

/** 官方 10 QPS → 全局请求间隔至少 100ms(串行队列里强制)。 */
export const IDENTITY_QPS_INTERVAL_MS = 100;

export type IdentityKind = "private" | "group";
export type IdentityState = "ok" | "no_friend" | "unknown";

/** 与 core/db BotIdentityRow 同形的最小行接口(store 不直接依赖 db 类型)。 */
export interface IdentityRowLike {
	kind: IdentityKind;
	openid: string;
	nickname: string | null;
	avatar: string | null;
	allow_proactive_msg: number | null;
	state: IdentityState;
	source: "event" | "api";
	updated_at: number;
}

/**
 * 回查官方接口(由 src/ 行注入):成功返回解析后的字段;
 * no_friend(40184001)与网络失败由实现抛 `IdentityNoFriendError` / 普通 Error,
 * store 据此落 state。任何实现细节不外泄。
 */
export interface IdentityFetchInfo {
	(
		kind: IdentityKind,
		openid: string,
		token: string,
	): Promise<{
		nickname: string | null;
		avatar: string | null;
		allowProactiveMsg: number | null;
	}>;
}

/** 40184001:对方不是机器人好友(私聊场景)。 */
export class IdentityNoFriendError extends Error {}

export interface IdentityStoreDeps {
	/** db.botIdentity:get/set/list。 */
	db: {
		botIdentity: {
			get(kind: IdentityKind, openid: string): IdentityRowLike | undefined;
			set(row: IdentityRowLike): void;
			list(): IdentityRowLike[];
		};
	};
	/** 官方接口回查(带 token)。 */
	fetchInfo: IdentityFetchInfo;
	/** access_token 提供器(store 串行队列里调用)。 */
	tokenProvider: () => Promise<string>;
	logger?: { warn?(msg: string): void; info?(msg: string): void };
}

/** route key:与 bot-channel-row 的 inboundKey 同口径。 */
export function identityKeyOf(kind: IdentityKind, openid: string): string {
	return `${kind}:${openid}`;
}

/** ok 且 7 天内 → 可直接用于界面渲染。 */
export function isIdentityUsable(
	row: IdentityRowLike | undefined,
	now: number = Date.now(),
): boolean {
	return row?.state === "ok" && now - row.updated_at < IDENTITY_TTL_MS;
}

/** 是否值得再回查一次:没行→true;unknown 满 30 分钟→true;其余一律 false。 */
export function canRetryIdentity(
	row: IdentityRowLike | undefined,
	now: number = Date.now(),
): boolean {
	if (!row) return true;
	return row.state === "unknown" && now - row.updated_at >= IDENTITY_UNKNOWN_RETRY_MS;
}

/**
 * 界面 label(用户 2026-12-03 m18599 定案修订):
 *  1) private + 昵称非空 → 昵称
 *  2) private + 昵称空 → 「好友 567890」(openid 后 6 位)
 *  3) group + 群名非空 → 群名
 *  4) group + 群名空 → 「群 567890」
 *  5) 完全没行/没 openid → 空串(前端显示「—」;占位符 ?????? 没信息,用户明确否掉)
 * 任何位置不出现完整 openid。
 */
export function targetLabelOf(row: IdentityRowLike | undefined): string {
	const nickname = row?.nickname?.trim();
	if (nickname) return nickname;
	const openid = row?.openid;
	if (!openid) return "";
	const short = openid.slice(-6);
	return row?.kind === "group" ? `群 ${short}` : `好友 ${short}`;
}

/**
 * openid → 昵称缓存 store。
 *
 * 并发模型:全局串行队列(严格保序,天然满足 10 QPS 间隔)+ 单飞
 * (同 key 并发只跑一次,其余等同一个 promise)+ warn-once(同 openid 只 warn 一次)。
 * 任何失败都不冒泡——登记路径 fire-and-forget,刷新路径汇总计数。
 */
export class IdentityStore {
	private queue: Promise<unknown> = Promise.resolve();
	private inflight = new Map<string, Promise<unknown>>();
	private warned = new Set<string>();
	/** 上次请求发出时刻(QPS 间隔用)。 */
	private lastFetchAtMs = 0;

	constructor(private readonly deps: IdentityStoreDeps) {}

	/** 入站登记(fire-and-forget):ok 新鲜/no_friend/unknown 未到 30 分钟直接跳过。 */
	registerInbound(kind: IdentityKind, openid: string): void {
		const key = identityKeyOf(kind, openid);
		const existing = this.deps.db.botIdentity.get(kind, openid);
		if (isIdentityUsable(existing)) return;
		if (existing?.state === "no_friend") return;
		if (!canRetryIdentity(existing)) return;
		// fire-and-forget:fetchOne 内部已兜底,这里再吞一次防止队列机械故障变未捕获 rejection。
		// 用户 2026-12-03 定案:兜底要留日志(带 kind/openid),不能静默吞。
		void this.enqueue(key, () => this.fetchOne(kind, openid)).catch((err) => {
			this.deps.logger?.warn?.(
				`[as-one] 身份登记队列异常（${kind}/${openid.slice(-6)}）：${err instanceof Error ? err.message : String(err)}`,
			);
		});
	}

	/**
	 * 面板「刷新昵称」:强制回查全部已知 openid(忽略 TTL,no_friend 也重试一次)。
	 * knownOpenids:来自 bot_setting(主人 + 通知目标)+ 绑定表 route 的 openid
	 * 列表——表里没有的也会登记并查询,避免表空时 refreshed=0(用户 m18681 反馈)。
	 * 返回汇总:refreshed=成功更新行数,failed=失败行数(错误只在 warn 里)。
	 */
	async refreshAll(
		knownOpenids?: ReadonlyArray<{ kind: IdentityKind; openid: string }>,
	): Promise<{ ok: boolean; refreshed: number; failed: number }> {
		// 合并已有行 + 调用方传入的已知 openid,按 key 去重。
		const seen = new Set<string>();
		const targets: Array<{ kind: IdentityKind; openid: string }> = [];
		for (const row of this.deps.db.botIdentity.list()) {
			const key = identityKeyOf(row.kind, row.openid);
			if (!seen.has(key)) {
				seen.add(key);
				targets.push({ kind: row.kind, openid: row.openid });
			}
		}
		if (knownOpenids) {
			for (const item of knownOpenids) {
				const key = identityKeyOf(item.kind, item.openid);
				if (!seen.has(key)) {
					seen.add(key);
					targets.push({ kind: item.kind, openid: item.openid });
				}
			}
		}
		let refreshed = 0;
		let failed = 0;
		for (const item of targets) {
			const key = identityKeyOf(item.kind, item.openid);
			const updated = await this.enqueue(key, () =>
				this.fetchOne(item.kind, item.openid, true),
			);
			if (updated) refreshed++;
			else failed++;
		}
		return { ok: failed === 0, refreshed, failed };
	}

	/**
	 * 强制回查单个 openid(忽略 TTL,no_friend 也重试一次;用户 2026-12-03 m18599:
	 * chat 自动会话标题后台补昵称)。返回 { nickname } 或 null(查询失败/no_friend/
	 * 通道异常);不抛——调用方按拿不到处理。
	 */
	async resolveOnce(kind: IdentityKind, openid: string): Promise<{ nickname: string | null } | null> {
		try {
			await this.enqueue(identityKeyOf(kind, openid), () =>
				this.fetchOne(kind, openid, true),
			);
			const row = this.deps.db.botIdentity.get(kind, openid);
			const nickname = row?.nickname?.trim();
			return nickname ? { nickname } : null;
		} catch {
			return null;
		}
	}

	/** 串行 + 单飞:同 key 复用进行中的 promise;不同 key 也排队保序。 */
	private enqueue<T>(key: string, task: () => Promise<T>): Promise<T> {
		const previous = this.queue;
		let release!: () => void;
		const gate = new Promise<void>((resolve) => (release = resolve));
		this.queue = previous.then(() => gate);
		const existing = this.inflight.get(key);
		if (existing) {
			this.queue = this.queue.then(() => existing);
			return existing as Promise<T>;
		}
		const run = (async () => {
			await previous;
			try {
				return await task();
			} finally {
				release();
				this.inflight.delete(key);
			}
		})();
		this.inflight.set(key, run);
		return run;
	}

	/**
	 * 回查一个 openid;ignoreTtl(面板刷新)时 no_friend/unknown 也重试。
	 * 返回是否真的写库(跳过的不算)。
	 */
	private async fetchOne(
		kind: IdentityKind,
		openid: string,
		ignoreTtl = false,
	): Promise<boolean> {
		const row = this.deps.db.botIdentity.get(kind, openid);
		if (!ignoreTtl) {
			if (isIdentityUsable(row)) return false;
			if (row?.state === "no_friend") return false;
			if (!canRetryIdentity(row)) return false;
		}
		// 10 QPS:两次请求至少隔 100ms(串行队列保证不会并发,这里管间隔)。
		const wait = IDENTITY_QPS_INTERVAL_MS - (Date.now() - this.lastFetchAtMs);
		if (wait > 0) await new Promise((r) => setTimeout(r, wait));
		this.lastFetchAtMs = Date.now();
		try {
			const token = await this.deps.tokenProvider();
			const info = await this.deps.fetchInfo(kind, openid, token);
			this.deps.db.botIdentity.set({
				kind,
				openid,
				nickname: info.nickname,
				avatar: info.avatar,
				allow_proactive_msg: info.allowProactiveMsg,
				state: "ok",
				source: ignoreTtl ? "api" : "event",
				updated_at: Date.now(),
			});
			return true;
		} catch (err) {
			if (err instanceof IdentityNoFriendError) {
				this.deps.db.botIdentity.set({
					kind,
					openid,
					nickname: row?.nickname ?? null,
					avatar: row?.avatar ?? null,
					allow_proactive_msg: row?.allow_proactive_msg ?? null,
					state: "no_friend",
					source: ignoreTtl ? "api" : "event",
					updated_at: Date.now(),
				});
				// no_friend 是「查到了但没好友」——拿不到昵称,不算刷新成功。
				return false;
			}
			const key = identityKeyOf(kind, openid);
			if (!this.warned.has(key)) {
				this.warned.add(key);
				this.deps.logger?.warn?.(
					`[as-one] bot_identity 回查失败(${kind} ${openid.slice(-6)}):` +
						`${err instanceof Error ? err.message : String(err)}`,
				);
			}
			this.deps.db.botIdentity.set({
				kind,
				openid,
				nickname: row?.nickname ?? null,
				avatar: row?.avatar ?? null,
				allow_proactive_msg: row?.allow_proactive_msg ?? null,
				state: "unknown",
				source: ignoreTtl ? "api" : "event",
				updated_at: Date.now(),
			});
			// 失败:state=unknown + 30 分钟重试闸;不算刷新成功。
			return false;
		}
	}
}
