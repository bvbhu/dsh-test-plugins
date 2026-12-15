/**
 * 「全部签到」的渠道范围判定（2026-12-15 修）。
 *
 * 回归防护：六渠道插件化后 protocol 恒为 `"plugin"`，而 `checkinSupported`
 * 判的是 provider **名**是否在 CHECKIN_PROVIDERS 里 —— 对插件渠道永远 false。
 * 于是 `checkinAll` 的循环把每个渠道都 continue 掉：概览里显示「待签」，
 * 「全部签到」却报「没有可签到的渠道」，当天奖励一个都领不到。
 *
 * 这里只测**纯判定**：不碰 DB、不打上游。
 */
import { describe, expect, it } from "vitest";

import { inCheckinScope } from "./checkin-scope.js";
import { CHECKIN_PROVIDERS, checkinSupported } from "@as-one/core/src/connectors/checkin.js";

describe("inCheckinScope（全部签到的渠道范围）", () => {
  it("插件渠道（protocol 恒为 plugin）→ 在范围内（旧口径会整轮跳过）", () => {
    for (const pid of CHECKIN_PROVIDERS) {
      expect(
        inCheckinScope(
          { providerExists: true, protocol: "plugin", pluginBound: true },
          checkinSupported,
        ),
      ).toBe(true);
    }
  });

  it("非插件渠道 → 走原生 checkinSupported（行为逐字不变）", () => {
    // 原生渠道：protocol 本身就是 provider 名，命中 CHECKIN_PROVIDERS → 在范围内
    expect(
      inCheckinScope(
        { providerExists: true, protocol: "trae", pluginBound: false },
        checkinSupported,
      ),
    ).toBe(true);
    // 不支持的协议 → 不在范围内
    expect(
      inCheckinScope(
        { providerExists: true, protocol: "openai", pluginBound: false },
        checkinSupported,
      ),
    ).toBe(false);
  });

  it("provider 不在注册表 → 不在范围（插件绑定也不例外）", () => {
    expect(
      inCheckinScope(
        { providerExists: false, protocol: "plugin", pluginBound: true },
        checkinSupported,
      ),
    ).toBe(false);
  });

  it("插件绑定但 provider 在注册表里 → 在范围（插件的 auth.checkin 自己决定领不领）", () => {
    expect(
      inCheckinScope(
        { providerExists: true, protocol: "plugin", pluginBound: true },
        checkinSupported,
      ),
    ).toBe(true);
  });
});
