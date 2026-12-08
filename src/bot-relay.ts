/**
 * QQ ↔ DSH 会话投递中继（bot-chat 行使用）。
 *
 * 职责：把一条 QQ 消息投进**已绑定**的 DSH 会话，并把该会话本回合的最终回复发回 QQ。
 *
 * 规则（与旧桥 fork 的差距，均按用户定案）：
 *   - 只投到人工创建、已被绑定的会话；**不创建会话**、不挂预设、不改模型；
 *   - 会话没在内存里就 resume 一次（resume 不传 agentOptions，沿用会话自己记住的模型）；
 *   - 投递只 steer 一次（steer 无返回值，绝不补 followup，避免重复回复）；
 *   - 回复只发**由 QQ 投递触发的内容**：主路径是消息自带的 source.rpcId 认领
 *     （插话不产生新 turn/start 也能认领），turn/start 时的 FIFO 只做兜底；
 *     回合以错误/取消结束时**不**回传（不打扰 QQ）；
 *   - 2026-12-08 定案：deliver_message 工具删除，回复统一由本中继的 turn/end
 *     兜底发回 QQ —— 调 `sendReply(sessionId, text)`，长文/Markdown 转图、
 *     短文走文本；每回合只发一次（sendReply 内部去重）；
 *   - 旧的「探测模型是否看得见发送工具 + 催复」逻辑已随工具删除（无意义，
 *     且每回合刷 warn）。
 */
import { randomUUID } from "node:crypto";
import { flushAckRecall } from "./bot-ack-recall.js";
import { sendReply, wasDelivered } from "./bot-reply.js";

/** 与 bot-channel-row.inboundKeyOf 同形的路由键（接回执登记）。 */
function ackRouteKey(route: { kind: "private" | "group"; id: string }): string {
	return `${route.kind}:${route.id}`;
}

/** 投递进会话的用户消息结构（dsh-llm createUserMessage 的形状 + 认领标记）。 */
export function buildUserMessage(
	text: string,
	rpcId?: string,
): {
	id: string;
	role: "user";
	content: { type: "text"; text: string }[];
	source: { kind: "user"; rpcId?: string };
} {
	return {
		id: randomUUID(),
		role: "user",
		content: [{ type: "text", text }],
		source: rpcId === undefined ? { kind: "user" } : { kind: "user", rpcId },
	};
}

/** assistant/message 事件里的助手文本（content 里 type=text 的拼接）。 */
export function assistantTextOf(event: { data?: { message?: { content?: unknown[] } } }): string {
	const content = event?.data?.message?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part): part is { type: string; text?: string } => typeof part === "object" && part !== null)
		.filter((part) => part.type === "text")
		.map((part) => (typeof part.text === "string" ? part.text : ""))
		.join("");
}

/** QQ 发送目标。 */
export interface RelayRoute {
	kind: "private" | "group";
	id: string;
}

/** 宿主 agents 服务的结构镜像（只取本模块用到的成员）。 */
export interface RelayAgents {
	get?(sessionId: string): unknown;
	resume?(options: { resumeSessionId: string }): Promise<RelayHandle>;
}

/** 宿主 agent 句柄（resume 的返回值）结构镜像。 */
export interface RelayHandle {
	agent?: AgentLike;
	dispose?(): void | Promise<void>;
}

/** 投递所需的 agent 能力面。 */
export interface AgentLike {
	steer?(message: unknown): unknown;
	followup?(message: unknown): unknown;
	cancel?(reason?: unknown): void;
}

/** 聊天通道（channel.send 的窄投影）。 */
export interface RelayChannel {
	send(route: RelayRoute, text: string): Promise<void>;
	/**
	 * Markdown 发送（能力拓展，用户 2026-12-01 定案）：通道提供且开启时优先走它，
	 * 失败由实现自己降级纯文本；缺失 → 回落 send（旧通道不受影响）。
	 */
	sendMarkdown?(route: RelayRoute, text: string): Promise<{ messageId?: string }>;
}

/** 日志窄接口。 */
export interface RelayLogger {
	warn?(...args: unknown[]): void;
	info?(...args: unknown[]): void;
}

/** 会话事件（只取本模块关心的字段）。 */
export interface RelayEvent {
	type?: string;
	data?: {
		message?: { source?: { rpcId?: unknown } };
		inserted?: unknown[];
		reason?: { kind?: unknown };
	};
}

/** 认领标记前缀（只有本插件投递的消息才认）。 */
const CLAIM_PREFIX = "as-one-bot:";

/** QQ 引用回复解读指引：incomingText 产出的「[引用 …]」前缀消息投递时追加。 */
export const QUOTE_GUIDE =
	"（说明：消息开头以「[引用 …]」标注的若干行是用户引用的原消息，其后才是用户真正想说的话。" +
	"请先针对被引用的内容回应，再谈自己的观点；不要复述引用全文。）";

/** FIFO 兜底记账的有效期：超过这个时间还没 turn/start 的，视为用户自己发起的回合。 */
const PENDING_TTL_MS = 10 * 60_000;

/** 每个会话最多积压的记账（防止异常情况下无限增长）。 */
const MAX_PENDING = 8;

/** 认领表上限与过期时间。 */
const MAX_CLAIMS = 200;
const CLAIM_TTL_MS = 15 * 60_000;

/** 取裸 agent：resume 句柄可能包一层，agents.get 返回裸实例。 */
function rawAgentOf(entry: unknown): AgentLike | undefined {
	if (!entry || typeof entry !== "object") return undefined;
	const handle = entry as RelayHandle;
	return (handle.agent ?? entry) as AgentLike;
}

/**
 * 通用取 agent 助手（2026-12-08 用户截图 / 任务卡I）：live `agents.get` 拿不到时
 * **resume 一次**空闲会话（DSH 里 `agents.get` 只返回正在跑的 agent，空闲会话返回空，
 * 并不代表会话不存在），再解包成裸 agent；任何失败都返回 undefined、绝不抛。
 *
 * 与 createRelay 内部 ensureAgent 的关系：口径完全一致（live → resume → 解包），
 * 这里独立成模块级导出给**非 relay 行**（bot-channel 行的 `/追问`）复用，避免复制
 * 第二份「get + resume」逻辑造成口径漂移（用户 2026-12-08 截图正是两种口径不一致
 * ——relay 能投进去，行却误报「会话没打开」）。
 *
 * 不做跨调用缓存：不同调用方的 agents 服务实例/会话状态可能不同，缓存句柄反而
 * 把上一次的服务绑死；后面每次都先 live get、再 resume（resume 由宿主内部幂等）。
 */
export async function ensureSessionAgent(
	agents: RelayAgents | undefined,
	sessionId: string,
): Promise<AgentLike | undefined> {
	try {
		const live = agents?.get?.(sessionId);
		if (live) return rawAgentOf(live);
	} catch {
		// get 抛错按未找到处理，继续走 resume。
	}
	if (typeof agents?.resume !== "function") return undefined;
	try {
		const handle = await agents.resume({ resumeSessionId: sessionId });
		return rawAgentOf(handle);
	} catch {
		// resume 失败（会话不存在 / 宿主拒绝 / 服务不可用）一律按拿不到处理，不抛。
		return undefined;
	}
}

/** 回合结束原因是否算「正常完成」（缺省也算）。 */
function isCleanEnd(reason: { kind?: unknown } | undefined): boolean {
	const kind = reason?.kind;
	return kind === undefined || kind === null || kind === "completed";
}

/**
 * 建一个中继。返回的 deliver/onSessionEvent/dispose 由行在 effect 里持有。
 */
export function createRelay(options: {
	agents: RelayAgents | undefined;
	channel: RelayChannel;
	logger?: RelayLogger;
}): {
	deliver(sessionId: string, route: RelayRoute, text: string): Promise<boolean>;
	onSessionEvent(sessionId: string, event: RelayEvent): void;
	dispose(): void;
} {
	const { agents, channel, logger } = options;

	/** sessionId → resume 出来的句柄（由本中继持有，丢弃时释放）。 */
	const handles = new Map<string, RelayHandle>();
	/** sessionId → 投递记账 FIFO（时间戳），turn/start 兜底用。 */
	const pending = new Map<string, number[]>();
	/** rpcId → 认领记录（消息级，主路径）。 */
	const claims = new Map<string, { sessionId: string; route: RelayRoute; at: number }>();
	/** sessionId → 本回合是否归 QQ 投递。 */
	const claimed = new Set<string>();
	/** sessionId → 本回合最后一条助手文本（回合结束时统一发一条）。 */
	const lastText = new Map<string, string>();
	/** sessionId → 最近一次投递的路由（回复发回这里）。 */
	const routes = new Map<string, RelayRoute>();

	const pushPending = (sessionId: string, at: number): void => {
		const list = pending.get(sessionId) ?? [];
		list.push(at);
		while (list.length > MAX_PENDING) list.shift();
		pending.set(sessionId, list);
	};

	/** 认领一条消息：标记本回合归 QQ，并记住回复路由。 */
	const claimMessage = (sessionId: string, route: RelayRoute): void => {
		claimed.add(sessionId);
		routes.set(sessionId, route);
	};

	/** 取会话 agent：live 直接用；否则 resume 一次并缓存句柄。失败返回 undefined。 */
	const ensureAgent = async (sessionId: string): Promise<AgentLike | undefined> => {
		try {
			const live = agents?.get?.(sessionId);
			if (live) return rawAgentOf(live);
		} catch {
			// get 抛错按未找到处理。
		}
		const cached = handles.get(sessionId);
		if (cached) return rawAgentOf(cached);
		if (typeof agents?.resume !== "function") return undefined;
		try {
			const handle = await agents.resume({ resumeSessionId: sessionId });
			handles.set(sessionId, handle);
			return rawAgentOf(handle);
		} catch (err) {
			logger?.warn?.(`[as-one] bot relay resume failed (${sessionId}):`, err);
			return undefined;
		}
	};

	/** 认领表清理：过期 + 超上限。 */
	const pruneClaims = (): void => {
		const now = Date.now();
		for (const [id, claim] of claims) {
			if (now - claim.at > CLAIM_TTL_MS) claims.delete(id);
		}
		if (claims.size > MAX_CLAIMS) {
			const extra = claims.size - MAX_CLAIMS;
			let index = 0;
			for (const id of claims.keys()) {
				if (index >= extra) break;
				claims.delete(id);
				index += 1;
			}
		}
	};

	return {
		/** 投递一条 QQ 消息到已绑定会话；返回是否成功唤起。 */
		async deliver(sessionId: string, route: RelayRoute, text: string): Promise<boolean> {
			const body = String(text ?? "").trim();
			if (sessionId === "" || body === "") return false;
			// QQ 引用回复解读指引：incomingText 产出的「[引用 …]」前缀消息投递时追加，
			// 让会话知道如何解读引用上下文（普通消息与定时唤醒不受影响）。
			const payload = body.startsWith("[引用") ? `${body}\n${QUOTE_GUIDE}` : body;
			routes.set(sessionId, route);
			const agent = await ensureAgent(sessionId);
			if (!agent) {
				logger?.warn?.(`[as-one] bot relay: session not found (${sessionId})`);
				return false;
			}
			const claimId = `${CLAIM_PREFIX}${randomUUID()}`;
			claims.set(claimId, { sessionId, route, at: Date.now() });
			pruneClaims();
			const message = buildUserMessage(payload, claimId);
			pushPending(sessionId, Date.now());
			try {
				// 只投一次：steer 无返回值，绝不因为 undefined 补 followup。
				if (typeof agent.steer === "function") agent.steer(message);
				else if (typeof agent.followup === "function") agent.followup(message);
				else {
					logger?.warn?.(`[as-one] bot relay: agent has no steer/followup (${sessionId})`);
					return false;
				}
				return true;
			} catch (err) {
				logger?.warn?.(`[as-one] bot relay steer failed (${sessionId}):`, err);
				return false;
			}
		},

		/** 订阅 session/event 后按会话喂进来。 */
		onSessionEvent(sessionId: string, event: RelayEvent): void {
			const type = event?.type;

			// 主路径：消息级认领（user/message 的 data 就是 UserMessage）。
			if (type === "user/message" || type === "agent/inbox/spliced") {
				const list = type === "user/message" ? [event.data] : (event.data?.inserted ?? []);
				for (const item of list) {
					if (!item || typeof item !== "object") continue;
					const rpcId = (item as { source?: { rpcId?: unknown } }).source?.rpcId;
					if (typeof rpcId !== "string" || !rpcId.startsWith(CLAIM_PREFIX)) continue;
					const claim = claims.get(rpcId);
					if (!claim) continue;
					claims.delete(rpcId);
					claimMessage(sessionId, claim.route);
				}
				return;
			}

			if (type === "turn/start") {
				// 已有消息级认领时不再消费 FIFO，避免把后面的记账提前消耗掉。
				if (claimed.has(sessionId)) return;
				const list = pending.get(sessionId);
				while (list !== undefined && list.length > 0 && Date.now() - (list[0] ?? 0) > PENDING_TTL_MS) list.shift();
				const at = list?.shift();
				if (at !== undefined && Date.now() - at <= PENDING_TTL_MS && routes.has(sessionId)) {
					claimMessage(sessionId, routes.get(sessionId)!);
				}
				return;
			}

			if (type === "assistant/message") {
				if (!claimed.has(sessionId)) return;
				const text = assistantTextOf(event as never);
				if (text.trim() !== "") lastText.set(sessionId, text);
				return;
			}

			if (type === "turn/end") {
				if (!claimed.has(sessionId)) return;
				claimed.delete(sessionId);
				// 2026-12-08 用户截图定案：会话一结束就撤「收到」（哪怕这回合没发
				// 任何回复给用户，也不让回执继续挂在 QQ 上）。bot-ack-recall 是
				// 非行的辅助模块，import 不违反行间零互 import（arch R1）。
				const ackRoute = routes.get(sessionId);
				if (ackRoute) flushAckRecall(ackRouteKey(ackRoute));
				const text = lastText.get(sessionId);
				lastText.delete(sessionId);
				const route = routes.get(sessionId);
				if (text === undefined || text.trim() === "" || route === undefined) return;
				// 错误/取消的回合不回传（不打扰 QQ，细节留在界面里看）。
				if (!isCleanEnd(event.data?.reason)) return;
				// sendReply 内部也做一次去重（双保险）；本回合已发过则不重复回传。
				if (wasDelivered(sessionId)) return;
				// 2026-12-08 用户定案：兜底直接走 sendReply —— 长文/Markdown 转图、
				// 短文走文本；失败只 warn（错误文案已在 sendReply 内部处理，
				// 不再向会话追加催复指令：工具已删、催了也做不到）。
				void sendReply(sessionId, text).then((result) => {
					// 回复真的送达（文本或长文转图）才提前撤「收到」；失败则保留回执，
					// 让 60s 兜底接管，至少用户看得到一条确认。
					if (result.ok && ackRoute) flushAckRecall(ackRouteKey(ackRoute));
					if (!result.ok && result.error) {
						logger?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, result.error);
					}
				}).catch((err: unknown) => {
					logger?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, err);
				});
			}
		},

		/** 行卸载：取消并释放本中继 resume 出来的句柄。 */
		dispose(): void {
			for (const handle of handles.values()) {
				try {
					handle.agent?.cancel?.({ kind: "user" });
				} catch {
					// 取消失败不影响释放。
				}
				try {
					void Promise.resolve(handle.dispose?.()).catch(() => {});
				} catch {
					// 释放失败只记日志即可。
				}
			}
			handles.clear();
			pending.clear();
			claims.clear();
			claimed.clear();
			lastText.clear();
			routes.clear();
		},
	};
}