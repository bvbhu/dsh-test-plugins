/**
 * 本日北京时间 23:59:59 的 epoch 秒 —— 纯函数，供调度投影与面板共用。
 *
 * 为什么不能直接 `periodEndSecondsOf(今天)`：`periodEndSecondsOf` 返回的是
 * **UTC** 23:59:59，比北京 23:59:59 晚 8 小时 —— 直接喂会把到期错后 8 小时
 * （北京 12-16 的 UTC 23:59:59 = 北京 12-17 07:59:59）。所以先取北京日界
 * (`beijingDayKey`，mrouter 每日额度同一口径)，再减偏移。
 *
 * 解析失败（理论不可能：beijingDayKey 恒回合法日期）返回 null，调用方按
 * 「未知」处理，不虚报。
 *
 * 用户 2026-12-23 定案「放弃插件的估算值，展示未计算显示 '-'，调度视为本日
 * 23:59」后，`panel/channels-sync.ts` 与 `core/datahub/quota.ts` 共用本函数，
 * 保证两处北京日界算法逐字同源（与原生 codearts 探针的
 * `codeartsFallbackExpirySeconds` 同口径）。
 */
import { periodEndSecondsOf } from "../collector/quota.js";
import { beijingDayKey, BEIJING_OFFSET_S } from "../scheduler/daily-quota.js";

export function beijingDayEndSecondsOf(now: number): number | null {
  const dayEnd = periodEndSecondsOf(beijingDayKey(now));
  return dayEnd === null ? null : dayEnd - BEIJING_OFFSET_S;
}
