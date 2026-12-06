/**
 * 渠道页「这张卡要不要渲染」的判据 —— 纯函数,单独成文件只是为了能单测。
 *
 * 两个判据(顺序无关,任一不满足即不渲染):
 * 1. **渠道开着**(2026-12-06 用户定案):开关的唯一真源是 **DSH 子组件行**,
 *    后端投影成 `card.enabled`。子组件被用户在插件列表里关掉 → 行没装载 →
 *    `enabled:false` → 不渲染。这就是「qoder 关闭后渠道页仍显示」的修法:
 *    以前这里只看账号数,开关根本没进判据(见 `channel-row-factory` 的注释)。
 *    用 `!== false` 而不是 `=== true`:老后端/旧缓存里没有这个字段时按「开」处理,
 *    不能让整页渠道凭空消失。
 * 2. **配了凭据**(2026-11-13 用户定案):凭据一律由 Agent 直接写 `credential` 表,
 *    「一个凭据都没有的渠道」对用户**不存在** —— 摆一张空卡只会让人以为是故障。
 *    判据用凭据列表长度,与签到 chip 的 `accounts > 0` 同一口径。
 *
 * `undefined`(首帧 `channelOverview` 还没回来)= 不渲染:宁可短暂空白,
 * 也不要闪出几张空卡再消失。
 */
export function isChannelCardVisible(
  card: { enabled?: boolean; accounts: readonly unknown[] } | undefined,
): boolean {
  if (card === undefined) return false;
  if (card.enabled === false) return false;
  return card.accounts.length > 0;
}