/**
 * bot-session-tools 行 —— bot 会话共用的两个工具：
 *   deliver_message：把本会话的回复直接发回绑定的 QQ 路由
 *                    （2026-11-27 用户定案：私聊与群聊的回复都是调用工具输出，
 *                     而不是中继回读会话输出；每条新消息只能成功发送一次，
 *                     上限 3000 字；未绑定会话一律拒绝）；
 *   qq_recent_history：读取**本会话自己**绑定的 QQ 聊天（群/私聊）最近的消息
 *                    （2026-11-27 移植自旧桥；唤醒只带触发那条消息，
 *                    需要上下文时用它回顾之前聊过什么）。
 *
 * 用户 2026-12-04 m25000 定案「移除跨会话工具」：模型不得自行读写别的会话，
 * `search_sessions` / `send_to_session` / `read_session` 三个工具整段删除
 * （连 schema、执行体与准入判断 isCrossSessionAllowed）。投递到别的会话改由
 * as-one 指令层实现，不再交给模型自由调用。
 *
 * 挂载位置：用户 profile 的单一 bot 预设 plugins 列表（m04768 定案：所有绑定
 * 合并为这一个预设；用户 m25000 定案后不再按档位在运行时裁剪工具权限 ——
 * bot-mode-policy 行已删除）。
 *
 * 跨行契约：bot-channel 行 provide `asOneBotChannel`；次数状态与 bot-reply
 * 共享（同模块单例）；事件订阅与 bot-chat 行同签名。
 *
 * ⚠️ 通道服务**不在 inject 里**（用户 2026-12-02 反馈修复）：inject 会让本行
 * 等 bot-channel 行先 provide，而 bot-channel 的 provide 在其异步 effect
 * 末尾——插件重载窗口里 core db 已 dispose 时它抛错，asOneBotChannel 永不
 * provide，本行因 inject 失败整行跳过，工具全部消失（界面反复催复「回复没有
 * 通过 deliver_message 工具发送」）。改为调用时经 ctx.get 惰性解析：工具无条件
 * 注册，通道缺席时 deliver_message 返回明确文案而不是让工具凭空消失。
 *
 * 同理 inject 只剩 `tools`：`agents` / `sessionQuery` 原先只服务已删的跨会话
 * 工具，留着会让本行无谓依赖两个宿主服务（缺失时整行不挂载）。
 */
import type { Context } from "./context-types.js";
import { bindingForSession, setReplyChannel, tryDeliver, onUserMessage } from "./bot-reply.js";
import { formatHistoryLines, normalizeHistoryMessages } from "./bot-history.js";
import { targetOfRoute } from "./bot-bindings.js";

export const name = "@bvbhu/as-one/bot-session-tools";
// 不 inject asOneBotChannel：见文件头「通道服务不在 inject 里」注释。
export const inject = ["tools"];

/** 工具注册表窄投影。 */
interface SessionToolsRegistry {
	register(definition: unknown): () => void;
}

/** 聊天通道窄投影（send 与 bot-reply 的 ReplyChannel 同形；recentHistory 为只读历史）。 */
interface SessionToolsChannel {
	send(
		route: { kind: "private" | "group"; id: string },
		text: string,
		opts?: { replyTo?: "auto" | "none" | { msgId: string } },
	): Promise<void>;
	recentHistory?(target: { kind: "private" | "group"; id: string }, limit?: number): Promise<unknown[]>;
	status?(): { connected: boolean; qq: string | null };
	sendImage?(route: { kind: "private" | "group"; id: string }, png: Uint8Array): Promise<unknown>;
}

/** 工具输出渲染：统一渲染成一条文本块。 */
function renderText(value: unknown): unknown[] {
	return [{ type: "text", text: typeof value === "string" ? value : JSON.stringify(value) }];
}

/** 从 exec.agent 取当前会话 id（Agent 结构未随包发布 d.ts，按结构窄投影）。 */
function sessionIdOf(exec: unknown): string {
	const agent = (exec as { agent?: { session?: { header?: { id?: unknown } } } } | undefined)?.agent;
	const id = agent?.session?.header?.id;
	return typeof id === "string" ? id : "";
}

export function apply(ctx: Context): void {
	const tools = (ctx as unknown as { tools?: SessionToolsRegistry }).tools;
	/** 通道服务惰性取值：bot-channel 行 provide 之前/失败时返回 undefined。 */
	const channelOf = (): SessionToolsChannel | undefined =>
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as
			| SessionToolsChannel
			| undefined;
	if (!tools || typeof tools.register !== "function") {
		ctx.logger?.warn?.("[as-one] tools service unavailable, bot-session-tools row skipped");
		return;
	}

	// 次数状态与 bot-chat 行共享（同模块单例）。
	// 通道缺失也照设：代理 send 在通道不在时抛明确错误，bot-reply 的
	// tryDeliver 会把它变成给模型的失败文案，且不消耗「每条消息只能发送
	// 一次」的次数预算（静默 resolve 会被误记为已发送）。
	let replyChannelWarned = false;
	setReplyChannel(
		{
			send: async (route, text, opts) => {
				const ch = channelOf();
				if (!ch || typeof ch.send !== "function") {
					if (!replyChannelWarned) {
						replyChannelWarned = true;
						ctx.logger?.warn?.(
							"[as-one] asOneBotChannel 未就绪（bot-channel 行初始化失败），QQ 回复发送将失败；重启 DSH 恢复",
						);
					}
					throw new Error(
						"QQ 通道未就绪：as-one 的 bot-channel 行没提供 asOneBotChannel（通常是插件重载后初始化失败）。重启 DSH 即可恢复",
					);
				}
				// opts（replyTo 被动回复选项）原样透传：deliver_message 是回复类消息，
				// 缺省 "auto" 挂最近入站 msg_id。
				return ch.send(route, text, opts);
			},
			// 用户 2026-12-03 09:24 定案：模型回复正文一律转图片。这里只做
			// 窄代理，不判绑定/权限；控制器回执不经本通道。
			sendImage: async (route, png) => {
				const ch = channelOf();
				if (!ch || typeof ch.sendImage !== "function") {
					throw new Error(
						"QQ 通道未就绪：as-one 的 bot-channel 行没提供 asOneBotChannel.sendImage（通常是插件重载后初始化失败）。重启 DSH 即可恢复",
					);
				}
				return ch.sendImage(route, png);
			},
		},
		{
			warn: (...args: unknown[]) => {
				const log = ctx.logger?.warn;
				if (!log) return;
				log(args[0] as string, ...args.slice(1));
			},
		},
	);

	ctx.effect(() => {
		const offEvent = (ctx as unknown as {
			on(event: string, listener: (session: unknown, event: unknown) => void): () => void;
		}).on("session/event", (session: unknown, event: unknown) => {
			const ev = event as { type?: string; data?: { message?: { source?: { rpcId?: unknown } } } };
			if (ev?.type !== "user/message") return;
			const ref = session as { id?: unknown; header?: { id?: unknown } } | null | undefined;
			const sessionId =
				typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
			if (sessionId === "") return;
			onUserMessage(sessionId, ev?.data?.message?.source?.rpcId);
		});

		/**
		 * ⚠️ 工具 parameters 必须是合法 JSON Schema：顶层 `type: "object"` + `properties`，
		 * 必填项从旧的「属性内 required:true」平移到顶层 `required` 数组。
		 *
		 * 为什么（2026-11-30 缺陷修复）：llm-adapter 的 toChatTools 与 qoder 连接器都
		 * **原样透传** parameters，而 qoder 上游校验严格 —— 旧的裸属性形状
		 * （`{ text: { type: "string", required: true } }`）没有顶层 type，上游直接报
		 * `Invalid schema for function 'deliver_message': schema must be a JSON Schema of
		 * 'type: "object"', got 'type: null'` 并 400，bot 会话在 qoder 车道上全挂。
		 * 在定义处归一而不是在 toChatTools 出口变换：定义是真源，宿主 prompt 渲染
		 * （renderBashExample 按 `parameters.type === "object"` 读取）、PTC 工具模式
		 * 记录与各上游全部受益；出口变换会把定义层缺陷掩盖成运行时魔法。
		 */
		const disposeDeliver = tools.register({
			name: "deliver_message",
			description:
				"把本会话的回复直接发回绑定的 QQ 路由（私聊/群聊专用；未绑定会话会被拒绝）。"
				+ "发给 QQ 的消息要简洁：简要说明即可，不必面面俱到——"
				+ "用户可以直接远程查看 DSH 会话全文，所以不要把完整过程、全文或冗长日志搬进 QQ，"
				+ "只保留关键结论、要点与下一步，细节留在会话里。"
				+ "回复必须通过本工具发送（私聊和群聊都一样）：每条新到用户消息只能成功发送一次，单次上限 3000 字；"
				+ "发送成功即结束回合，不要重复调用。",
			parameters: {
				// JSON Schema 形状（顶层 type:"object"）：见上方注释 ——
				// qoder 上游对工具 schema 校验严格，裸属性形状会整条车道 400。
				type: "object",
				properties: {
					text: {
						type: "string",
						description: "要发回 QQ 的回复正文（≤3000 字）。",
					},
				},
				required: ["text"],
			},
			output: { schema: { type: "string" }, render: renderText },
			async execute(args: { text?: unknown }, exec: unknown) {
				const sessionId = sessionIdOf(exec);
				if (sessionId === "") return "无法确定当前会话（工具未在会话内调用）";
				const text = String(args?.text ?? "").trim();
				if (text === "") return "text 不能为空";
				// 准入 = 当前会话已绑定 QQ 路由（tryDeliver 内部校验，未绑定直接拒）。
				// 跨会话工具已按用户 m25000 定案移除，这里不再有其它权限判断。
				if (!channelOf()?.send) {
					return "QQ 通道未就绪：as-one 的 bot-channel 行没提供 asOneBotChannel（通常是插件重载后初始化失败）。重启 DSH 即可恢复；本回合请勿重复调用。";
				}
				const result = await tryDeliver(sessionId, text);
				if (!result.ok) return result.error ?? "发送失败";
				return `已发送到 QQ（${sessionId}）`;
			},
		});

		const disposeQqHistory = tools.register({
			name: "qq_recent_history",
			description:
				"读取本会话绑定的 QQ 聊天（群/私聊）最近的消息，用于回顾之前聊过什么。"
				+ "唤醒后的会话只能看到触发的那一条消息，需要上下文（之前谁说了什么）时用本工具。"
				+ "返回按时间升序的最近消息列表，含发送者与文本。",
			parameters: {
				type: "object",
				properties: {
					limit: {
						type: "number",
						description: "最近多少条，1–100，缺省 20。",
					},
				},
			},
			output: { schema: { type: "string" }, render: renderText },
			async execute(args: { limit?: unknown }, exec: unknown) {
				const sessionId = sessionIdOf(exec);
				if (sessionId === "") return "无法确定当前会话（工具未在会话内调用）";
				const binding = bindingForSession(sessionId);
				if (!binding) return "当前会话未绑定 QQ 路由（检查 ~/.as-one/bot-bindings.json），无法读取聊天记录";
				const target = targetOfRoute(binding.route);
				if (!target) return `绑定路由 ${binding.route} 无法解析为 QQ 目标，无法读取聊天记录`;
				const histChannel = channelOf();
				if (typeof histChannel?.recentHistory !== "function") {
					return "当前 QQ 通道不支持读取聊天记录（bot-channel 行需重启 DSH 后生效）";
				}
				const rawLimit = Number(args?.limit);
				const limit = Number.isFinite(rawLimit) && rawLimit > 0 ? Math.min(100, Math.round(rawLimit)) : 20;
				let messages: unknown[];
				try {
					messages = await histChannel.recentHistory!(target, limit);
				} catch (err) {
					ctx.logger?.warn?.(`[as-one] bot-session-tools recentHistory failed (${sessionId}):`, err);
					return `读取聊天记录失败：${(err as Error).message ?? String(err)}`;
				}
				return formatHistoryLines(normalizeHistoryMessages(messages, { limit }), {
					selfId: histChannel.status?.().qq ?? undefined,
					title: target.kind === "group" ? "群聊" : "私聊",
				});
			},
		});

		return () => {
			offEvent();
			disposeDeliver();
			disposeQqHistory();
		};
	});
}
