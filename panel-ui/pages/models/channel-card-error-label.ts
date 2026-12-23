/**
 * 渠道卡头「这个账号为什么没有余额数」的**短标签** —— 纯函数，单独成文件只为能单测。
 *
 * ## 为什么需要（2026-12-16 用户报「MiniMax 7565 未采集」）
 *
 * 探测失败时账号的 `remaining` 也是 null ⇒ 卡头旧渲染一律说「未采集」。
 * 用户以为「还没探过」（于是去点刷新），实际是「**登录失效**」（该去重新授权）。
 * 实测 7565 的 refresh_token 被上游作废（HTTP 400 `this refresh token can no
 * longer be used, start a new authorization`），探测 401 失败。
 *
 * ## 为什么要短标签而不是照抄错误
 *
 * 上游原文可能很长（`minimax credit 鉴权失败(HTTP 401):凭据可能已过期(自动续期
 * 未成功: …HTTP 400: …)`）—— 塞进卡头的紧凑列会把整行撑爆。完整原文放 `title`
 * （hover 可见），卡头只给一句**该怎么办**。
 */
export function shortChannelErrorLabel(error: string): string {
  // ⚠️ 先 trim：全空白也会原样透传（卡头会显示成「7565 」看着像没渲染）。
  const text = String(error ?? "").trim();
  if (text === "") return "读取失败";
  if (/(401|403|鉴权失败|凭据可能已过期|refresh ?token|自动续期失败|重新授权)/i.test(text)) {
    return "登录失效";
  }
  if (/(超时|timeout|abort)/i.test(text)) return "超时";
  if (/(未加载|钩子|not.*function)/i.test(text)) return "未加载";
  // 其余：剥掉「XXX 失败(HTTP 4xx):」这类前缀，取正文前 8 字。
  const body = text.replace(/^[^:：]*[:：]\s*/, "");
  const head = body.slice(0, 8);
  return head.length > 0 ? head : "读取失败";
}

/**
 * 卡头账号余额的**占位/错误文本**（2026-12-23 用户定案「未计算时显示 '-' 即可」）。
 *
 * 判据顺序（错误优先的既有纪律不能破）：
 * 1. 登录冻结（sensenova 未开启「是否登录」）→ `-`（原因由旁边的开关表达，原文留 title）；
 * 2. 有 error 且 left=null → `shortChannelErrorLabel(error)`（登录失效 / 超时）；
 * 3. left=null 且无 error（codearts / workrally 放弃估算、未计算）→ `-`；
 * 4. 有 left → 千分位取整（由调用方拼接到期时间）。
 *
 * 纯函数单独成文件以便单测：无 jsdom / React 渲染测试基建。
 */
export function channelBalanceTextOf(account: {
  left: number | null;
  error: string | null;
  frozenLogin: boolean;
}): string {
  if (account.frozenLogin) return "-";
  if (account.error !== null && account.left === null) {
    return shortChannelErrorLabel(account.error);
  }
  if (account.left === null) return "-";
  return Math.round(account.left).toLocaleString("en-US");
}
