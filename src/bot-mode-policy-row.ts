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
 * 档位策略（2026-11-29 定案）：聊天档纯聊天，禁用 bot-session-tools 的五个跨会话
 * 工具；群助理 / 个人助理档全放行（后续如需收紧在此表加行）。
 */
import type { Context } from "./context-types.js";
import { bindingFor, loadBindings, resolveSessionRef, type BotBindMode } from "./bot-bindings.js";

export const name = "@bvbhu/as-one/bot-mode-policy";
export const inject = ["tools"];

/** 聊天档禁用的工具：bot-session-tools 注册的五个跨会话工具（纯聊天用不到）。 */
const CHAT_DENY_TOOLS = ["search_sessions", "deliver_message", "send_to_session", "read_session", "qq_recent_history"] as const;

/** 档位 → 禁用工具表（群助理/个人助理当前全放行）。 */
const MODE_DENY: Record<BotBindMode, readonly string[]> = {
	chat: CHAT_DENY_TOOLS,
	"group-assistant": [],
	"personal-assistant": [],
};

/** 从 exec.agent 取当前会话 id（Agent 结构未随包发布 d.ts，按结构窄投影）。 */
function sessionIdOf(exec: unknown): string {
	const agent = (exec as { agent?: { session?: { header?: { id?: unknown } } } } | undefined)?.agent;
	const id = agent?.session?.header?.id;
	return typeof id === "string" ? id : "";
}

/** 会话 id → 绑定档位（先全等，未命中再按引用解析兜底）。 */
function modeOfSession(sessionId: string): BotBindMode | undefined {
	const { bindings } = loadBindings();
	const hit = bindings.find((binding) => binding.session === sessionId) ??
		bindings.find((binding) => resolveSessionRef(binding.session) === sessionId);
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
		return `当前会话是「聊天档」机器人，不开放跨会话工具「${toolName}」——直接和用户对话即可。`;
	});
}
