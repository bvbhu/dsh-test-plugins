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
 *   - 2026-11-27 定案：回复统一走 deliver_message 工具直发（私聊/群聊都算），
 *     中继只兜底——回合结束时若模型没调用工具，先把会话输出发回 QQ，
 *     再投一条催复指令要求模型用工具回复（每条新消息只催一次）；
 *   - 用户 2026-12-04 m25000 定案移除档位：原来「聊天档不兜底 / 助理档兜底」
 *     的分叉随之消失，统一保留兜底 + 催复（见 turn/end 分支注释）。
 */
import { randomUUID } from "node:crypto";
import { wasDelivered } from "./bot-reply.js";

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

/**
 * 装配级探测：当前会话此刻是否真的看得见 deliver_message（task-45）：
 * 行创建 relay 时把本函数接进 probeTools，替 relay 走一遍
 * `agents.get(sessionId) → (agent.session.requestHeader() | agent.ctx.tools.get)`
 * 的会话级工具可见性查询。
 *
 * 依据（DSH 0.2.2-rc.5 安装包源码，app.asar 可直读；两条链都验证过，任一生效即可）：
 *   - @deepseek-ai/dsh-session lib/index.js：`session.requestHeader()` 是同步
 *     缓存 fold，返回的 `header.tools` 即最近一次请求的**精确工具集**
 *     （dsh-agent-loop toolsChanged 事件用的同一份，arch-audit 复核）；
 *   - @deepseek-ai/dsh-agent-loop lib/index.js：ReactLoopAgent 持有 `session`
 *     字段（`this.session.id` / `session.requestContext()` 同款访问路径）；
 *   - @deepseek-ai/dsh-agent src/index.ts:155-158：`ctx.agents.get(id)` 返回
 *     **裸 Agent**（句柄只暴露给创建者）；
 *   - @deepseek-ai/dsh-agent src/index.ts:270-275：Agent 带 agent 作用域的
 *     `ctx`（typert `contexts.registerHost('agent', … resolve: id => this.get(id)?.ctx)`）；
 *   - @deepseek-ai/dsh-tools src/index.ts:229-241：`tools.get(name, scope)` 返回
 *     该作用域解析到的定义（scoped shadowing / restrict 之后），不可见为 undefined。
 *     不用 `executable`：它对无 toolSet 的条件注册一律当 absent（:251-255），
 *     会高估「工具消失」；`get` 只答「模型此刻看不看得见」。
 *
 * 查询顺序：先 arch-audit 复核的 requestHeader 链（精确工具集口径），
 * 拿不到（老版本形状 / 抛错）再退 ctx.tools.get 链；两条都拿不到 →
 * undefined，relay 按 fail-open 维持催复现状，绝不因探测失败误跳。
 */
export function probeDeliverMessageOfSession(
	agents: RelayAgents | undefined,
	sessionId: string,
): boolean | undefined {
	if (!agents || typeof agents.get !== "function") return undefined;
	let entry: unknown;
	try {
		entry = agents.get(sessionId);
	} catch {
		return undefined;
	}
	// resume 句柄可能包一层裸 agent（与 rawAgentOf 同口径解包）。
	const agent = (entry !== null && typeof entry === "object" && "agent" in entry
		? (entry as { agent: unknown }).agent
		: entry) as
		| {
				session?: {
					requestHeader?: () => {
						tools?: ReadonlyArray<{ name?: unknown }> | null | undefined;
					};
				};
				ctx?: { tools?: { get?: (name: string, scope?: unknown) => unknown } };
		  }
		| undefined;
	// 链一（arch-audit 复核）：session.requestHeader() 的精确工具集口径。
	try {
		const header = agent?.session?.requestHeader?.();
		const tools = header?.tools;
		if (tools !== undefined && tools !== null) {
			return Array.isArray(tools) && tools.some((t) => t?.name === "deliver_message");
		}
	} catch {
		// 落到链二。
	}
	// 链二：agent 作用域 tools.get 口径。
	try {
		const tools = agent?.ctx?.tools;
		if (!tools || typeof tools.get !== "function") return undefined;
		return tools.get("deliver_message", agent) !== undefined;
	} catch {
		return undefined;
	}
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

/** 模型没调用工具就结束回合时的催复指令（投回会话，要求它用工具回复）。 */
const NUDGE_TEXT =
	"（系统提示）你刚才的回复没有通过 deliver_message 工具发送，QQ 用户没有收到。" +
	"请立即调用 deliver_message 工具，把给用户的回复发出去（简洁：结论与要点即可，细节留在会话里）；" +
	"如果没有新内容可发，就发一句简短的确认。";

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
	/**
	 * 探测当前会话此刻是否真的有 deliver_message（task-42 用户 m17240 截图：
	 * 会话的工具集可能变化、工具整体不在场）。返回 false 才跳过催复；
	 * 返回 true/undefined（探测不到）维持现状。默认不传 = fail-open。
	 *
	 * ⚠️ 用户 m17299 澄清：会话里那次工具调整是**用户另一套插件的自身行为**，
	 * 与 as-one 及「切换模型/preset 工具组」都没有因果关系。所以这里只写
	 * 「工具可能不在场」这个观测事实，不要去推测成因 —— 本修复对「为什么不在」
	 * 保持无意见，只要不在就不催。
	 */
	probeTools?: (sessionId: string) => boolean | undefined;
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
	/** sessionId → 是否已就「没调用工具」发过催复指令（每条新消息重置）。 */
	const nudged = new Set<string>();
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
		nudged.delete(sessionId);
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
				const text = lastText.get(sessionId);
				lastText.delete(sessionId);
				const route = routes.get(sessionId);
				if (text === undefined || text.trim() === "" || route === undefined) return;
				// 错误/取消的回合不回传（不打扰 QQ，细节留在界面里看）。
				if (!isCleanEnd(event.data?.reason)) return;
				// 回复由 deliver_message 工具直发：工具已发过则不再兜底回读会话输出。
				if (wasDelivered(sessionId)) return;
				// 用户 2026-12-04 m25000 定案「移除档位概念」：原来聊天档（chat）不兜底回读、
				// 助理档（assistant）兜底发会话输出再投催复指令。档位删掉后统一按助理档口径
				// ——必须回复：兜底发会话输出，再投催复指令要求用工具。
				// 能力拓展（用户 2026-12-01 定案）：通道提供 sendMarkdown 时优先走它
				// （失败由通道实现自己降级纯文本）；缺失 → 原 send 行为不变。
				const sending =
					typeof channel.sendMarkdown === "function"
						? channel.sendMarkdown(route, text).then(() => undefined)
						: Promise.resolve(channel.send(route, text));
				void sending.catch((err: unknown) => {
					logger?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, err);
				});
				// 每条新消息只催一次（claimMessage 重置），避免催回复环。
				if (!nudged.has(sessionId)) {
					nudged.add(sessionId);
					// task-42：只有探测到缺 deliver_message 才跳过催复（模型没有工具，
					// 催了也照做不了），兜底发送已是终点。探测失败一律 fail-open，维持既有催复行为。
					// 用户 2026-12-04 m25000 定案删档位前，这里只对 personal-assistant/assistant
					// 「放宽档」探测；档位删掉后所有绑定同一口径，探测恒定生效（组内的
					// probeTools 由调用方注入，聊天/助理两个行都注入了同一个探测函数）。
					// 工具为何不在场不在本判断范围内（用户 m17299：那是别的插件行为）。
					let toolsAvailable: boolean | undefined;
					try {
						toolsAvailable = options.probeTools?.(sessionId);
					} catch {
						toolsAvailable = undefined;
					}
					if (toolsAvailable === false) {
						logger?.warn?.(
							`[as-one] bot relay: session ${sessionId.slice(0, 8)} 缺 deliver_message，跳过催复指令（兜底回复已发送）`,
						);
					} else {
						void ensureAgent(sessionId).then((agent) => {
							if (!agent?.steer) return;
							try {
								agent.steer(buildUserMessage(NUDGE_TEXT));
							} catch (err) {
								logger?.warn?.(`[as-one] bot relay nudge failed (${sessionId}):`, err);
							}
						});
					}
				}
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
			nudged.clear();
			lastText.clear();
			routes.clear();
		},
	};
}