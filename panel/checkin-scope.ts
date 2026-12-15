/**
 * 「全部签到」的渠道范围判定（2026-12-15 修）。
 *
 * 背景：六渠道插件化后 provider 的 `protocol` 恒为 `"plugin"`，而
 * `checkinSupported(protocol)` 判的是 provider **名**是否在 CHECKIN_PROVIDERS
 * 里 —— 对插件渠道永远 false。于是 `checkinAll` 的循环把**每个**渠道都
 * `continue` 掉，概览里明明显示「待签」，点「全部签到」却报
 * 「没有可签到的渠道(未配置或没有账号)」，当天奖励一个都领不到。
 *
 * 正确口径（与概览卡 `pluginCheckinRowOf`、渠道域 `pluginCheckinClaimOf`
 * 同一口径）：**先看是不是插件渠道**（绑定了插件）→ 是就交给插件的
 * `auth.checkin` 钩子；不是插件渠道才走原生 `checkinSupported(protocol)` 那道门。
 *
 * 这里是纯判定（不碰 DB / 不打上游），方便单测钉住口径。
 */

/** 判定所需的最小事实。 */
export interface CheckinScopeFacts {
  /** 该 provider 在注册表里存在（不存在 → 不在范围内）。 */
  providerExists: boolean;
  /** 该 provider 的 protocol（小写）。 */
  protocol: string;
  /** 该 provider 是否绑定了插件渠道（宿主 `ctx.pluginChannelOf` 判定）。 */
  pluginBound: boolean;
}

/** 该 provider 是否在 CHECKIN_PROVIDERS 里（provider **名**口径）。 */
export type CheckinSupported = (protocol: string) => boolean;

/**
 * 「全部签到」这一轮是否要处理该渠道。
 *
 * - provider 不在注册表 → 不处理（false）；
 * - 插件渠道 → 处理（true）：插件的签到钩子自己决定领不领；
 * - 非插件渠道 → 按 `checkinSupported(protocol)` 的原生判定（行为逐字不变）。
 */
export function inCheckinScope(
  facts: CheckinScopeFacts,
  checkinSupported: CheckinSupported,
): boolean {
  if (!facts.providerExists) return false;
  if (facts.pluginBound) return true;
  return checkinSupported(facts.protocol);
}
