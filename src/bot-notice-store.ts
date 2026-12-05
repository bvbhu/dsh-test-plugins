/**
 * 「最近一条完成通知」对应的会话记录（task-117 补充单，lead m06651）。
 *
 * 背景：`/总结` 的第 3 级回落（用户 m21119 定案）—— 既没带 session id、也没引用
 * 某条通知时，回落到**最近一条完成通知对应的会话**。
 *
 * 为什么放在共享模块里：完成通知是 **bot-notify 行**发的（`sendOwner("✅ 会话完成：…")`），
 * 而 `/总结` 的回落判断在 **bot-channel-row 行**里。两行不能互相 import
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
