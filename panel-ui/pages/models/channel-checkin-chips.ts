/**
 * 顶部签到 chip 要摆哪些渠道（纯函数，2026-12-23 渠道页缺陷①）。
 *
 * ## 为什么抽出来
 *
 * chip 遍历的是 `allCards`（原生卡 + 插件卡），而「该渠道支不支持签到」由后端
 * `checkin` 概览**数据驱动**：`checkinById` 里出现才摆。插件渠道（workbuddy-ai /
 * workrally 等）的 id 运行期才知道，硬编码本地集合必然漏 —— workbuddy-ai 曾因此
 * 丢 chip（后端概览明明有行，渠道页顶部只有五枚原生 chip）。
 *
 * 两条既有判据原样保留：① `checkinById.get(provider) !== undefined` 才出；
 * ② `accounts > 0` 才摆（0 账号不摆）。加载中（未命中且 loading）按既有口径放行，
 * 由调用方渲染「…」。
 *
 * panel-ui 无 jsdom / React 渲染测试基建，判定逻辑留纯函数才能单测
 * （与 channel-card-visibility.ts 同款手法）。
 */

/** chip 遍历的卡（只需要 provider；label 由调用方用后端 label）。 */
export interface CheckinChipCard {
  provider: string;
}

/** 后端签到概览里的一行（chip 只用到 accounts）。 */
export interface CheckinChipStatus {
  accounts: number;
}

/**
 * 本轮要摆 chip 的 provider 列表（保持 `cards` 顺序）。
 *
 * @param cards 全部渠道卡（原生 + 插件）。
 * @param checkinById 后端 `checkinOverview` 的 provider → 状态映射。
 * @param loading 签到状态是否还在取（未命中时放行，渲染「…」而不是闪没）。
 */
export function checkinChipProvidersOf(
  cards: ReadonlyArray<CheckinChipCard>,
  checkinById: ReadonlyMap<string, CheckinChipStatus>,
  loading: boolean,
): string[] {
  return cards
    .filter((spec) => checkinById.get(spec.provider) !== undefined)
    .filter((spec) => {
      const c = checkinById.get(spec.provider);
      if (c === undefined) return loading;
      return c.accounts > 0;
    })
    .map((spec) => spec.provider);
}
