/**
 * 聊天模式自动建会话的默认模型（任务卡 L，用户 2026-12-08 定案）。
 *
 * 设置键 `bot.chat.default_model` 由 settings-page 行写入，值形如
 * `provider/model`（例：`codearts/deepseek-v4.1-flash-1017`）；空/不合法 = 不设置。
 * 应用逻辑复用 `subagent-model-api.ts` 的 `subagentModelDepsOf` / `selectModel`
 * 与 `subagent_model_pending` 持久化机制 —— 会话休眠时 selectModel 返回
 * `pending: true`（写 pending 表），不唤醒会话、不阻塞投递。
 *
 * 失败一律被吞（只 warn）：本模块是投递链路的旁路增益，绝不因模型设置失败
 * 让会话创建或消息投递失败（fail-open）。
 */
import type { SubagentModelDeps } from "./subagent-model-api.js";

/** 配置解析结果：provider + model 的精确路由。 */
export interface DefaultChatModel {
	provider: string;
	model: string;
}

/**
 * 解析 `bot.chat.default_model` 的值：`provider/model` → {provider, model}；
 * 空 / 格式不对（无斜杠、多斜杠、任一段空白）→ null（调用方 warn 一次，不抛）。
 */
export function parseDefaultChatModel(raw: string | undefined | null): DefaultChatModel | null {
	if (typeof raw !== "string") return null;
	const value = raw.trim();
	if (value === "") return null;
	const parts = value.split("/");
	if (parts.length !== 2) return null;
	const [provider, model] = parts as [string, string];
	if (provider.trim() === "" || model.trim() === "") return null;
	return { provider, model };
}

/** 应用结果，便于测试与日志区分。 */
export type ApplyDefaultChatModelResult = "applied" | "pending" | "skipped" | "failed";

/**
 * 幂等记忆：同一 sessionId 成功应用过就不再重复（跨重启由 pending 表兜住）。
 * 只记录 applied / pending，failed 不记（下次建会话配置修好了还能再试）。
 */
const appliedSessions = new Set<string>();

/**
 * 把配置里的默认模型应用到刚建好的自动会话。
 * - cfg 为空 → "skipped"，完全不动；
 * - selectModel 成功且 live → "applied"；
 * - 休眠会话返回 pending → "pending"（selectModel 内部已写 pending 表）；
 * - 抛错 → warn 一次并返回 "failed"，绝不抛到投递链路。
 *
 * deps 由调用方用 `subagentModelDepsOf(ctx, pendingStore)` 装配（复用现成能力，
 * 不新造 sessionController / pending 读写）。
 */
export async function applyDefaultChatModel(
	deps: Pick<SubagentModelDeps, "selectModel" | "logger">,
	sessionId: string,
	cfg: DefaultChatModel | null,
): Promise<ApplyDefaultChatModelResult> {
	if (cfg === null) return "skipped";
	if (appliedSessions.has(sessionId)) return "applied";
	try {
		const result = await deps.selectModel({ sessionId, provider: cfg.provider, model: cfg.model });
		appliedSessions.add(sessionId);
		return result.pending === true ? "pending" : "applied";
	} catch (error) {
		deps.logger?.warn?.("[as-one] bot-chat 默认模型设置失败：", error);
		return "failed";
	}
}
