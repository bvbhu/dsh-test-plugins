/**
 * 「收到」回执的撤回调度（2026-12-08 用户截图定案：回复送达 / 会话结束即撤，60s 只作兜底）。
 *
 * 为什么单独成模块：回执由 bot-channel 行发出，而「回复送达」与「会话结束」发生在
 * bot-relay（辅助模块）里。行文件之间禁止直接 import（arch.test R1），两边都 import
 * 这个中立辅助模块即可共享同一份撤回登记，不产生行↔行依赖。
 *
 * 语义：
 * - scheduleAckRecall 登记一条回执 + 起 delayMs 兜底定时器（timer.unref，不阻止进程退出）；
 *   同 routeKey 已有未撤条目时**先立即撤旧的**再登记新的（同一路由新消息覆盖旧回执）；
 * - flushAckRecall 提前撤回：清定时器 → recall → 删条目；不存在则 no-op，连调幂等；
 *   recall 失败只 warn，绝不抛（撤回是 UX 清理，不该影响主投递/回执流程）；
 * - clearAckRecall 只清登记与定时器（不 recall），供行卸载时释放定时器；
 * - 全部状态进程内单例（与 bot-reply 的 delivered 同款口径，host bundle 共享 chunk
 *   保证每进程一份），不要复制第二份真源。
 */

/** 一条回执撤回登记所需的最小入参。 */
export interface AckRecallEntry {
	/** 路由键，形如 `private:<openid>` / `group:<openid>`（与 inboundKeyOf / targetOfRoute 同形）。 */
	routeKey: string;
	/** 「收到」这条回执的消息 id（撤回用）。 */
	messageId: string;
	/** 兜底延时（ms）；到点仍未 flush 就撤回。 */
	delayMs: number;
	/** 撤回动作（闭包里捕获 target，走既有 channel.recall）。 */
	recall: (messageId: string) => Promise<void> | void;
}

interface Scheduled extends AckRecallEntry {
	timer: ReturnType<typeof setTimeout>;
}

const entries = new Map<string, Scheduled>();

/** 日志窄接口（只取 warn）。 */
export interface AckRecallLogger {
	warn?(...args: unknown[]): void;
}

let logger: AckRecallLogger | undefined;

/** 注入日志（行挂载时调用一次；缺省静默）。 */
export function setAckRecallLogger(next: AckRecallLogger | undefined): void {
	logger = next;
}

/** 真正执行一次撤回：catch 所有异常，只 warn，不抛。 */
function runRecall(entry: AckRecallEntry): void {
	void Promise.resolve()
		.then(() => entry.recall(entry.messageId))
		.catch((err: unknown) => {
			logger?.warn?.(`[as-one] 「收到」回执撤回失败（${entry.routeKey}）:`, err);
		});
}

/** 登记回执并起兜底定时器；同 routeKey 的旧条目先立即撤回。 */
export function scheduleAckRecall(entry: AckRecallEntry): void {
	const previous = entries.get(entry.routeKey);
	if (previous) {
		clearTimeout(previous.timer);
		entries.delete(entry.routeKey);
		// 同一路由的新消息取代旧回执：旧的立即撤，避免两条「收到」同时挂着。
		runRecall(previous);
	}
	const timer = setTimeout(() => {
		// 兜底到点：只有条目还属于本次登记才撤（防止与 flush 竞争时重复撤）。
		if (entries.get(entry.routeKey)?.messageId === entry.messageId) {
			entries.delete(entry.routeKey);
			runRecall(entry);
		}
	}, entry.delayMs);
	timer.unref?.();
	entries.set(entry.routeKey, { ...entry, timer });
}

/** 提前撤回：清定时器 → recall → 删条目；不存在/已撤则 no-op（幂等）。 */
export function flushAckRecall(routeKey: string): void {
	const entry = entries.get(routeKey);
	if (!entry) return;
	clearTimeout(entry.timer);
	entries.delete(routeKey);
	runRecall(entry);
}

/** 只清定时器与条目（不发 recall），供行卸载释放资源。 */
export function clearAckRecall(routeKey: string): void {
	const entry = entries.get(routeKey);
	if (!entry) return;
	clearTimeout(entry.timer);
	entries.delete(routeKey);
}

/** 清空全部登记（仅供测试隔离；生产不要调，避免撤掉别的行的回执）。 */
export function resetAckRecallForTest(): void {
	for (const entry of entries.values()) clearTimeout(entry.timer);
	entries.clear();
	logger = undefined;
}

/** 本模块当前登记的 routeKey（测试断言用）。 */
export function ackRecallRouteKeysForTest(): string[] {
	return [...entries.keys()];
}
