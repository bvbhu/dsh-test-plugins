/**
 * bot-mode-policy 行：按绑定档位在运行时裁剪 bot 会话的工具权限（用户 m04768 定案）。
 *
 * 机制：全局注册一个 tools guard（dsh-tools 的单调同步守卫，dispatch 前执行；
 * 守卫无 allow 结果，deny 不可被后续监听器翻案）。guard 拿 execution.agent 的
 * 会话 id → 查 bot-bindings.json 的档位 → 命中禁用表则返回拒绝理由。
 *
 * 为什么用 guard 而不是 restrict：restrict 需要 agent.ctx 作用域并在会话启动时
 * 调用（要挂生命周期钩子），guard 一次注册覆盖所有会话、按调用即时分支，改绑定
 * 档位后下一条工具调用即生效（loadBindings 按 mtime 热读）。
 *
 * 档位策略（用户 m08547 定案）：聊天档禁用四个跨会话工具（deliver_message 放行：
 * 聊天档必须用它回复消息，用户 2026-12-01 批 4 定案）；群助理档只做本群对话，仅禁用
 * send_to_session / read_session（跨会话投递/读取仅「超级助理」可用）；个人助理档全放行。
 */
import type { Context } from "./context-types.js";
import { loadBindings, modeDisplayName, resolveSessionRef, type BotBindMode } from "./bot-bindings.js";

export const name = "@bvbhu/as-one/bot-mode-policy";
export const inject = ["tools"];

/** 聊天档禁用的工具：bot-session-tools 的四个跨会话工具；deliver_message 放行（聊天档回复通道）。 */
const CHAT_DENY_TOOLS = ["search_sessions", "send_to_session", "read_session", "qq_recent_history"] as const;

/** 群助理档禁用的工具：跨会话投递/读取仅「超级助理」可用（用户 m08547 定案）。 */
const GROUP_ASSISTANT_DENY_TOOLS = ["send_to_session", "read_session"] as const;

/** 档位 → 禁用工具表。 */
const MODE_DENY: Record<BotBindMode, readonly string[]> = {
	chat: CHAT_DENY_TOOLS,
	"group-assistant": GROUP_ASSISTANT_DENY_TOOLS,
	"personal-assistant": [],
};

/** 从 exec.agent 取当前会话 id（Agent 结构未随包发布 d.ts，按结构窄投影）。 */
function sessionIdOf(exec: unknown): string {
	const agent = (exec as { agent?: { session?: { header?: { id?: unknown } } } } | undefined)?.agent;
	const id = agent?.session?.header?.id;
	return typeof id === "string" ? id : "";
}

/** 会话 id → 绑定档位（先全等，未命中再按引用解析兜底；空 session 视为未绑定）。 */
function modeOfSession(sessionId: string): BotBindMode | undefined {
	const { bindings } = loadBindings();
	const hit =
		bindings.find((binding) => binding.session.trim() !== "" && binding.session === sessionId) ??
		bindings.find((binding) => binding.session.trim() !== "" && resolveSessionRef(binding.session) === sessionId);
	return hit?.mode;
}

/** tools 服务的 guard 窄投影。 */
interface ToolsGuardApi {
	guard(guard: (exec: unknown) => string | undefined): () => void;
}

export function apply(ctx: Context): void {
	const services = ctx as unknown as { tools?: ToolsGuardApi } | undefined;
	if (!services?.tools?.guard) return; // 无 tools 服务（老宿主/测试替身）：行静默跳过，不抛错
	services.tools.guard((exec) => {
		const sessionId = sessionIdOf(exec);
		if (sessionId === "") return undefined;
		const mode = modeOfSession(sessionId);
		if (mode === undefined) return undefined;
		const denied = MODE_DENY[mode];
		if (denied.length === 0) return undefined;
		const toolName = (exec as { name?: unknown }).name;
		if (typeof toolName !== "string" || !denied.includes(toolName)) return undefined;
		const label = modeDisplayName(mode);
		if (mode === "chat") {
			return `当前会话是「${label}」机器人，不开放跨会话工具「${toolName}」——直接和用户对话即可。`;
		}
		return `当前会话是「${label}」机器人，不开放跨会话工具「${toolName}」——跨会话工具仅「超级助理 / Super Assistant」可用。`;
	});
}
