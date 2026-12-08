/**
 * bot-session-tools 行 —— 现在只做「bot 会话 ↔ QQ 回复通道桥接」：
 *   - apply 时把通道代理注入 bot-reply（send / sendImage 经 ctx.get 惰性解析
 *     asOneBotChannel，通道缺席时抛明确错误而非静默 resolve）；
 *   - 订阅 session/event 的 user/message，把人类消息喂给 bot-reply 的
 *     onUserMessage 以刷新「每回合只发一次」的去重计数。
 *
 * 工具已按 2026-12-08 用户定案全部删除：
 *   - `deliver_message`：转图能力下沉到 bot-relay 兜底的 sendReply；
 *   - `qq_recent_history`：官方 QQ 机器人通道不支持历史消息拉取，
 *     见 src/bot-channel-row.ts recentHistory() 直接抛错，无可行数据源。
 * 更早（2026-12-04 m25000）已删 search_sessions / send_to_session / read_session。
 *
 * ⚠️ **不要删这一行**：profile 的单一 bot 预设 plugins 列表仍引用
 * `@bvbhu/as-one/bot-session-tools`（m04768 定案），删行会让 profile 悬空、
 * 且 bot-reply 的通道桥接断开（兜底发图/发文本全部失败）。
 *
 * 跨行契约：bot-channel 行 provide `asOneBotChannel`；次数状态与 bot-reply
 * 共享（同模块单例）；事件订阅与 bot-chat 行同签名。
 *
 * inject 保留 `tools`（m04768 预设装载口径）：本行已不注册工具，但保留注入
 * 避免改动 profile / 装载顺序；通道服务仍惰性经 ctx.get 解析，不进 inject。
 */
import type { Context } from "./context-types.js";
import { setReplyChannel, onUserMessage } from "./bot-reply.js";

export const name = "@bvbhu/as-one/bot-session-tools";
// 不 inject asOneBotChannel：通道服务惰性经 ctx.get 解析（见文件头注释）。
export const inject = ["tools"];

/** 聊天通道窄投影（send / sendImage 与 bot-reply 的 ReplyChannel 同形）。 */
interface SessionToolsChannel {
	send(
		route: { kind: "private" | "group"; id: string },
		text: string,
		opts?: { replyTo?: "auto" | "none" | { msgId: string } },
	): Promise<void>;
	sendImage?(route: { kind: "private" | "group"; id: string }, png: Uint8Array): Promise<unknown>;
}

export function apply(ctx: Context): void {
	/** 通道服务惰性取值：bot-channel 行 provide 之前/失败时返回 undefined。 */
	const channelOf = (): SessionToolsChannel | undefined =>
		(ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as
			| SessionToolsChannel
			| undefined;

	// 次数状态与 bot-chat 行共享（同模块单例）。
	// 通道缺失也照设：代理 send 在通道不在时抛明确错误，bot-reply 的
	// sendReply 会把它变成失败文案，且不消耗「每回合只发一次」的次数预算
	// （静默 resolve 会被误记为已发送）。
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
				// replyTo 被动回复选项原样透传：缺省 "auto" 挂最近入站 msg_id。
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

		return () => {
			offEvent();
		};
	});
}
