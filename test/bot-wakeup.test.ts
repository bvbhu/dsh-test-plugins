import { describe, expect, it } from "vitest";
import { GLOBAL_WAKEUP_SETTING_KEY, handoffOnce, parseEnabledFlag } from "../src/bot-channel-service.js";

describe("bot wakeup strict switch（用户 2026-11-29 定案：独立唤醒/静默名单机制已删）", () => {
  it("全局唤醒开关键仍是唯一开关（bot.wakeup.enabled）", () => {
    expect(GLOBAL_WAKEUP_SETTING_KEY).toBe("bot.wakeup.enabled");
  });

  it("关闭值识别", () => {
    expect(parseEnabledFlag("0")).toBe(false);
    expect(parseEnabledFlag("off")).toBe(false);
    expect(parseEnabledFlag("false")).toBe(false);
    expect(parseEnabledFlag("no")).toBe(false);
    expect(parseEnabledFlag("1")).toBe(true);
    expect(parseEnabledFlag(null)).toBe(true);
  });

  it("handoffOnce 只投递一次：steer 存在时绝不追加 followup", () => {
    let steerCount = 0;
    let followupCount = 0;
    handoffOnce({ steer: () => steerCount++, followup: () => followupCount++ }, { text: "x" });
    expect(steerCount).toBe(1);
    expect(followupCount).toBe(0);
    handoffOnce({ followup: () => followupCount++ }, { text: "x" });
    expect(followupCount).toBe(1);
  });
});
