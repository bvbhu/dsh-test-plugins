/**
 * task-89：bili 重签臂判定日志——只加日志，不改判定逻辑。
 * 现场问题：codearts.bili_resign=auto、静态条件全过但请求未带 x-bili-resign* 头；
 * 这条诊断日志用来定位 resolveBiliResign 到底在哪一步判 false。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import {
  logBiliResignDecisionOnce,
  resetBiliResignDecisionLog,
} from "./gateway-upstream.js";

describe("bili 重签臂判定诊断日志（task-89）", () => {
  let infoSpy: ReturnType<typeof vi.spyOn>;

  beforeEach(() => {
    resetBiliResignDecisionLog();
    infoSpy = vi.spyOn(console, "info").mockImplementation(() => {});
  });
  afterEach(() => {
    infoSpy.mockRestore();
    resetBiliResignDecisionLog();
  });

  it("同一组合只打一次，不同 reason 各打一次", () => {
    logBiliResignDecisionOnce("auto", false, "bili proxy-origin 不可读");
    logBiliResignDecisionOnce("auto", false, "bili proxy-origin 不可读");
    logBiliResignDecisionOnce("auto", false, "bili lane=cli");
    logBiliResignDecisionOnce("1", true, "强制开");
    expect(infoSpy).toHaveBeenCalledTimes(3);
    const texts = infoSpy.mock.calls.map((c: unknown[]) => String(c[0]));
    expect(texts[0]).toContain("设置=auto available=false reason=bili proxy-origin 不可读");
    expect(texts[1]).toContain("reason=bili lane=cli");
    expect(texts[2]).toContain("设置=1 available=true reason=强制开");
  });

  it("codearts-in-chain=false 分支也能打（链上没有 codearts）", () => {
    logBiliResignDecisionOnce("auto", false, "codearts-in-chain=false");
    expect(infoSpy).toHaveBeenCalledTimes(1);
    expect(String(infoSpy.mock.calls[0]?.[0])).toContain("codearts-in-chain=false");
  });

  it("日志本身不读取/拼接 AK/SK/token（reason 由 core 脱敏，这里只断言日志中无凭据字样）", () => {
    // 即使外部误把敏感串塞进 raw（设置值），诊断日志只回显设置值；
    // 真正的判定 reason 来自 core/bili-resign，已脱敏。这里用脱敏 reason 验证格式。
    const safeReason = "bili lane=cli";
    logBiliResignDecisionOnce("auto", false, safeReason);
    expect(infoSpy).toHaveBeenCalledTimes(1);
    const text = String(infoSpy.mock.calls[0]?.[0]);
    expect(text).toContain("bili 重签臂判定:");
    expect(text).not.toMatch(/AK|SECRET|token=|eyJ/);
  });
});
