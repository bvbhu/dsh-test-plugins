/**
 * 顶部签到 chip 的渠道选择（2026-12-23 渠道页缺陷①：缺 workbuddy-ai）。
 *
 * 缺陷：chip 渲染遍历的是 `visibleCards`（只含原生卡），插件卡在 `allCards` 里
 * ⇒ 后端 `checkinOverview` 明明有 workbuddy-ai 一行，渠道页顶部却只有五枚原生 chip。
 *
 * 修法：遍历 `allCards`（原生 + 插件）+ 后端概览数据驱动（`checkinById` 里出现才出），
 * 不再用本地渠道集合硬筛。判据纯函数化（无 jsdom 渲染基建）以便单测。
 */
import { describe, expect, it } from "vitest";

import {
  checkinChipProvidersOf,
  type CheckinChipCard,
  type CheckinChipStatus,
} from "../panel-ui/pages/models/channel-checkin-chips.js";

const cards: CheckinChipCard[] = [
  { provider: "trae" },
  { provider: "workbuddy" },
  { provider: "minimax" },
  { provider: "codearts" },
  { provider: "astudio" },
  // 插件渠道（运行期才知道的 id）。
  { provider: "workbuddy-ai" },
  { provider: "workrally" },
];

function statusMap(entries: Array<[string, number]>): Map<string, CheckinChipStatus> {
  return new Map(entries.map(([provider, accounts]) => [provider, { accounts }]));
}

describe("checkinChipProvidersOf：chip 遍历 allCards（原生 + 插件），数据驱动", () => {
  it("插件渠道在概览里出现且有账号 ⇒ 出 chip（缺陷①回归）", () => {
    const checkinById = statusMap([
      ["trae", 2],
      ["workbuddy-ai", 1],
    ]);
    expect(checkinChipProvidersOf(cards, checkinById, false)).toEqual(["trae", "workbuddy-ai"]);
  });

  it("概览里没出现的渠道不出（数据驱动，不看本地集合）", () => {
    const checkinById = statusMap([["trae", 2]]);
    expect(checkinChipProvidersOf(cards, checkinById, false)).toEqual(["trae"]);
  });

  it("accounts === 0 不摆 chip（2026-11-09 定案，0 账号隐藏）", () => {
    const checkinById = statusMap([["workbuddy", 0], ["workrally", 0]]);
    expect(checkinChipProvidersOf(cards, checkinById, false)).toEqual([]);
  });

  it("加载中（未命中）放行，由调用方渲染「…」而不是首帧闪没", () => {
    const checkinById = statusMap([["trae", 2]]);
    expect(checkinChipProvidersOf(cards, checkinById, true)).toEqual(["trae"]);
  });

  it("概览为空且未加载 ⇒ 无 chip（不摆空壳）", () => {
    expect(checkinChipProvidersOf(cards, new Map(), true)).toEqual([]);
  });
});
