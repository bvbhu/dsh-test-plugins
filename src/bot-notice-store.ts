/**
 * 「最近一条完成通知」对应的会话记录（task-117 补充单，lead m06651）。
 *
 * 背景：`/总结` 的第 3 级回落（用户 m21119 定案）—— 既没带 session id、也没引用
 * 某条通知时，回落到**最近一条完成通知对应的会话**。
 *
 * 为什么放在共享模块里：完成通知是 **bot-notify 行**发的（`sendOwner("✅ 会话完成：…")`），
 * 而 `/总结` 的回落判断在 **bot-dsh-row 行**里。两行不能互相 import
 * （arch.test R1：行间零互 import），宿主事件里也没有通知类事件
 * （`src/context-types.ts` 只有 `asOne:bot-message` / `session/event` /
 * `as-one:bot:mhy-signin`），所以这份记录只能落在**共享纯模块**：通知行写、通道行读。
 *
 * 为什么按 route 记：两个通知目标（两个 QQ）各自最后看到的完成通知可能不同；
 * 跨 route 共用一份会让 A 的 `/总结` 总结到 B 刚完成的会话。
 *
 * 路由键口径与通道行一致：`chatKeyOf(kind, id)` == `frameRoute(messageType, targetId, userId)`，
 * 即 `private:<user_openid>`（QQ 官方 C2C 帧的 targetId/userId 都是 openid）。
 *
 * 已知限制（用户 m21119 已确认可接受）：**纯内存、不持久化** —— DSH 重启后第一条
 * `/总结` 若既不带 id 也没引用，会回「请引用通知或指定 id」。
 */

/** 路由键（`private:<openid>`）。 */
export type NoticeRouteKey = string;

/** route → 最近一条完成通知对应的会话 id。 */
const lastNotice = new Map<NoticeRouteKey, string>();

/**
 * 记「这个 route 最近看到的完成通知对应哪个会话」（通知行发完成通知时调用）。
 *
 * 空 route / 空 sessionId 一律忽略：写进去会让 `/总结` 回落到一个不存在的会话。
 */
export function rememberNoticeSession(routeKey: NoticeRouteKey, sessionId: string): void {
	const key = String(routeKey ?? "").trim();
	const sid = String(sessionId ?? "").trim();
	if (key === "" || sid === "") return;
	lastNotice.set(key, sid);
}

/** 该 route 最近一条完成通知对应的会话 id；没有返回空串。 */
export function noticeSessionOf(routeKey: NoticeRouteKey): string {
	return lastNotice.get(String(routeKey ?? "").trim()) ?? "";
}

/** 清空记录（测试重置用）。 */
export function clearNoticeSessions(): void {
	lastNotice.clear();
}

// ---------------------------------------------------------------------------
// 活跃通知窗口（2026-12-16 用户报障：bot 消息被投递到两处）
// ---------------------------------------------------------------------------

/**
 * 「回复通知」等待窗口 —— 通知行打开 `pendingNotice`（`✅ 会话完成` 之后等主人
 * 回「总结」或带字回复）的那段时间里，**bot-chat 行必须让出**这条入站帧：
 * 用户是在「回复那条通知」，投给绑定会话等于同一条消息进两处。
 *
 * 为什么需要这份记录：`asOne:bot-message` 上两个行都挂了监听（bot-dsh-row 里
 * chat 先注册、notify 后注册），chat 投递到绑定会话后 notify 再投递到通知
 * 会话 —— chat 完全不知道 notify 已经消费了这条帧。窗口期由 notify 独占，
 * 窗口外 chat 照常 —— 语义上「回复通知」就是「回那条通知」，不该再进聊天会话。
 *
 * 与「最近完成通知的会话」共用本模块的理由同前：通知行写、通道行读，行间零互 import。
 */

/** route → 活跃通知窗口的过期时刻（epoch ms；0/不存在 = 无窗口）。 */
const activeNotices = new Map<NoticeRouteKey, number>();

/**
 * 打开一个活跃通知窗口（通知行置 `pendingNotice` 时调用）。
 *
 * `untilMs` = 通知过期时刻（`REPLY_WINDOW_MS` 之后）；空 route 忽略。
 */
export function rememberActiveNotice(routeKey: NoticeRouteKey, untilMs: number): void {
	const key = String(routeKey ?? "").trim();
	if (key === "") return;
	if (!Number.isFinite(untilMs) || untilMs <= 0) return;
	activeNotices.set(key, untilMs);
}

/**
 * 该 route 是否有**未过期**的活跃通知窗口：返回过期时刻（epoch ms）；
 * 无记录或已过期返回 0（过期自动失效 —— 不能因为 until 过去就永久屏蔽 chat）。
 */
export function activeNoticeUntilOf(routeKey: NoticeRouteKey): number {
	const key = String(routeKey ?? "").trim();
	if (key === "") return 0;
	const until = activeNotices.get(key) ?? 0;
	return Number.isFinite(until) && until > Date.now() ? until : 0;
}

/** 关闭该 route 的活跃通知窗口（通知行消费 `pendingNotice` 后调用）。 */
export function clearActiveNotice(routeKey: NoticeRouteKey): void {
	activeNotices.delete(String(routeKey ?? "").trim());
}

/** 清空全部活跃窗口（测试重置用）。 */
export function clearActiveNotices(): void {
	activeNotices.clear();
}
