/**
 * QQ 回复发送（bot-dsh 行的中继兜底与桥接共享）。
 *
 * 2026-12-08 用户定案：`deliver_message` 工具删除，长文/Markdown 转图能力
 * 下沉为 `sendReply()`，由 bot-relay 的 turn/end 兜底直接调用（见 bot-relay.ts）。
 *
 * 规则：
 *   - 每个「新到的人类消息」只能成功发送一次（跨工具与兜底共用同一去重）；
 *     只有真人消息刷新次数（本插件自己投的 as-one-bot: 消息也视为新消息；
 *     工具自投的 as-one-tool: 消息不刷新，避免无限自我投递）；
 *   - 无格式纯文字且 ≤200 字走文本；其它（Markdown 或超长）转图逐页发送；
 *   - 控制器短回执（/绑定 等）走 send，不经本路径。
 *
 * 进程内单例：bot-dsh 行（合并后的唯一 bot 行）多处 import 本模块，
 * 天然共享同一份状态；不要复制第二份真源。
 */
import type { RelayRoute } from "./bot-relay.js";
import {
	bindingFor,
	loadBindings,
	resolveSessionRef,
	targetOfRoute,
} from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";
import { renderMarkdownPages } from "./md-image.js";
import { shouldRenderReplyImage } from "./reply-image.js";

/**
 * 传输层可重试失败判定（与 bot-dsh-row.ts 的 isTransientNetworkError 同口径，
 * 用户 2026-12-09 定案）。本模块是共享模块不能 import 行文件（arch R1 行间零互
 * import），故在此内联一份纯函数；两处口径必须同步修改。
 */
function isTransientNetworkError(err: unknown): boolean {
	if (!err || typeof err !== "object") return false;
	const e = err as Error & { code?: string; cause?: unknown };
	if (typeof e.name === "string" && e.name === "TimeoutError") return true;
	if (
		typeof e.name === "string" &&
		e.name === "TypeError" &&
		typeof e.message === "string" &&
		e.message.includes("fetch failed")
	) {
		return true;
	}
	const codes = [e.code, (e.cause as { code?: string } | undefined)?.code];
	for (const code of codes) {
		if (typeof code !== "string") continue;
		if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(code)) return true;
		if (code.startsWith("UND_ERR_")) return true;
	}
	return false;
}

/** 工具/中继自投消息的认领前缀（防止自我投递刷新次数）。 */
export const TOOL_RPC_PREFIX = "as-one-tool:";

/** 发送失败/被拒时的结构化结果。 */
export interface ReplyResult {
	ok: boolean;
	/** 失败时的中文原因（兜底只记日志，不加给用户第二份回执）。 */
	error?: string;
}

/** 发送通道（与 bot-relay 的 RelayChannel 同形）。 */
export interface ReplyChannel {
	/**
	 * send 的第三参透传被动回复选项（replyTo，用户 2026-12-02 批准）：
	 * 催复/回执类回复用缺省 "auto"（有新鲜入站 msg_id 就带），主动推送由
	 * 调用方显式传 "none"。
	 */
	send(route: RelayRoute, text: string, opts?: { replyTo?: "auto" | "none" | { msgId: string } }): Promise<void>;
	/**
	 * 模型回复正文专用：除「无格式纯文字且 ≤200 字」外的正文渲染成图片发送
	 * （用户 2026-12-03 09:24 定案「一律转图」，11:50 调整为短纯文字直接发文字）。
	 * 只由 sendReply 调用；控制器回执（/绑定 等）走 send，不经此路。
	 *
	 * 2026-12-17 用户定案：图片回复也走被动回复（opts.replyTo 透传，缺省 "auto"）——
	 * 群聊没有主动消息权限（40034105），不 msg_id 的图片发不进群。
	 */
	sendImage?(route: RelayRoute, png: Uint8Array, opts?: { replyTo?: "auto" | "none" | { msgId: string } }): Promise<unknown>;
}

/** 日志窄接口。 */
export interface ReplyLogger {
	warn?(...args: unknown[]): void;
	info?(...args: unknown[]): void;
}

/**
 * sessionId → 本回合是否已工具回复。
 *
 * ⚠️ 进程内可变单例（review P3）：delivered / channel / logger 都活在这个
 * 模块实例上，语义依赖「每进程恰好一份」。host bundle 用 esbuild splitting
 * 把多行共用模块收进共享 chunk（单实例），所以行之间共享没问题；**不要**把
 * 本文件复制成第二份真源（旧 gateway-upstream parity 副本就是这么漂移的），
 * 否则两份 delivered 各记各的，工具回复去重会漏。
 */
const delivered = new Map<string, boolean>();

/** 已注册的发送通道（行挂载时注入；未注入时所有发送按失败处理）。 */
let channel: ReplyChannel | undefined;

/** 日志。 */
let logger: ReplyLogger | undefined;

/** 行挂载时注入通道（幂等）。 */
export function setReplyChannel(next: ReplyChannel | undefined, log?: ReplyLogger): void {
	channel = next;
	logger = log ?? logger;
}

/**
 * 当前会话 → 绑定（先按文件原值全等匹配，再走解析器兜底）。
 * lead m01991 定案：空 session 绑定（用户 m08493：语义 = 未配置/静默）一律
 * 视为未绑定，避免 resolveSessionRef("") 的边界行为把空行当成命中。
 */
export function bindingForSession(sessionId: string): BotBinding | undefined {
	const { bindings } = loadBindings();
	for (const binding of bindings) {
		if (binding.session.trim() === "") continue;
		if (binding.session === sessionId) return binding;
	}
	for (const binding of bindings) {
		if (binding.session.trim() === "") continue;
		if (resolveSessionRef(binding.session) === sessionId) return binding;
	}
	return undefined;
}

/** 人类消息到达：刷新次数（工具自投的 as-one-tool: 消息除外）。 */
export function onUserMessage(sessionId: string, rpcId?: unknown): void {
	if (typeof rpcId === "string" && rpcId.startsWith(TOOL_RPC_PREFIX)) return;
	delivered.set(sessionId, false);
}

/** 本回合是否已通过 sendReply 回复（中继兜底判断用；未初始化按未回复）。 */
export function wasDelivered(sessionId: string): boolean {
	return delivered.get(sessionId) === true;
}

/**
 * 通用回复发送入口（deliver_message 工具删除后，由 bot-relay 兜底直接调用）：
 *   - 校验会话绑定存在（私聊/群聊路由均可）；
 *   - 校验次数（本回合未发送过）；
 *   - 成功发送后消耗次数。
 * 未绑定/通道未就绪被拒时**不**消耗次数（下一次兜底仍可尝试）。
 */
export async function sendReply(sessionId: string, text: string): Promise<ReplyResult> {
	if (sessionId === "") return { ok: false, error: "无法确定当前会话" };
	const body = String(text ?? "").trim();
	if (body === "") return { ok: false, error: "发送内容不能为空" };
	const binding = bindingForSession(sessionId);
	const target = binding ? targetOfRoute(binding.route) : null;
	if (!target) {
		return { ok: false, error: "当前会话未绑定 QQ 路由（检查 ~/.as-one/bot-bindings.json），无法发送" };
	}
	if (delivered.get(sessionId) === true) {
		return { ok: false, error: "本回合已发送过一次消息；只有新的用户消息才会刷新次数" };
	}
	if (!channel) {
		return { ok: false, error: "QQ 通道未就绪（插件行未挂载），发送失败" };
	}
	const route = { kind: target.kind, id: target.id };
	// 用户 2026-12-03 09:24 定案「一律转图」→ 11:50 调整为：**无格式纯文字且 ≤200 字直接输出
	// 文字**，其它一切（Markdown 特征或超长）转图片；空回复走原有逻辑（上面 body==="" 已拦）。
	// 控制器短回执（/绑定 等）不经 sendReply，保持文本。阈值常量在 src/reply-image.ts。
	const decision = shouldRenderReplyImage(body);
	if (decision.image) {
		if (!channel.sendImage) {
			return {
				ok: false,
				error: "❌ 回复发送失败：QQ 通道未提供 sendImage（bot-channel 行未就绪），请重启 DSH",
			};
		}
		let rendered = false;
		try {
			// task-121（用户 m25732 选 C2 = 真 1.5x）：画布 1140×1.5，字号同步 ×1.5。
			const pngs = await renderMarkdownPages(body, { width: 1140, maxHeight: 5400 });
			if (pngs.length === 0) throw new Error("渲染结果为空");
			rendered = true;
			for (const png of pngs) await channel.sendImage(route, png, { replyTo: "auto" });
		} catch (err) {
			logger?.warn?.(`[as-one] bot-reply 回复转图片失败 (${sessionId}):`, err);
			const raw = err instanceof Error ? err.message : String(err);
			// 2026-12-09 定案：渲染已完成（rendered）之后 sendImage 的传输层失败
			// （undici fetch failed / 超时等）与转图无关 → 归「发送失败」并提示已重试
			// 一次（sendMediaFromBytes 内部已重试）。渲染阶段的错误仍归「转图失败」。
			const reason = raw.length > 180 ? `${raw.slice(0, 180)}…` : raw;
			const error =
				rendered && isTransientNetworkError(err)
					? `❌ 回复发送失败：${reason}（已重试 1 次）`
					: `❌ 回复转图片失败：${reason}（原文 ${body.length} 字，未发送，请重试或让模型精简）`;
			return { ok: false, error };
		}
	} else {
		// 短纯文字直接走文本通道。≤REPLY_IMAGE_MIN_CHARS(200) 的文本不可能超过 3000 字，
		// 文本路径不需要长度上限保护；若将来阈值调大，记得回来补上限（用户 m12816 提示）。
		if (!channel.send) {
			return {
				ok: false,
				error: "❌ 回复发送失败：QQ 通道未提供 send（bot-channel 行未就绪），请重启 DSH",
			};
		}
		try {
			await channel.send(route, body);
		} catch (err) {
			logger?.warn?.(`[as-one] bot-reply send failed (${sessionId}):`, err);
			return { ok: false, error: `发送失败：${(err as Error).message ?? String(err)}` };
		}
	}
	delivered.set(sessionId, true);
	return { ok: true };
}

/** 清理（测试用）。 */
export function resetReplyState(): void {
	delivered.clear();
	channel = undefined;
	logger = undefined;
}
