/**
 * thinking-control 单测 —— 三种协议的思考开关/强度入站解析。
 *
 * 用户 m19037 给的对照表是唯一验收标准:
 * - OpenAI:   {"thinking":{"type":"enabled"|"disabled"}} + {"reasoning_effort":"low"|"high"|"max"}
 * - Anthropic:{"thinking":{...}}                         + {"output_config":{"effort":"low"|"high"|"max"}}
 * - Responses:{"reasoning":{"effort":"none"|"low"|"high"|"max"}}   (none = 关闭)
 */
import { describe, expect, it } from "vitest";

import { inboundReasoningEffort, thinkingControlOf } from "./thinking-control.js";

describe("thinkingControlOf:三种协议的思考开关", () => {
  it("OpenAI 写法:thinking.type=disabled → off", () => {
    expect(thinkingControlOf({ thinking: { type: "disabled" } })).toEqual({
      off: true,
      source: "thinking",
    });
  });

  it("Anthropic 写法:thinking.type=disabled → off(同字段,大小写不敏感)", () => {
    expect(thinkingControlOf({ thinking: { type: "Disabled" } }).off).toBe(true);
  });

  it("thinking.type=enabled 且无档位 → 不指定强度(交给上游默认)", () => {
    const tc = thinkingControlOf({ thinking: { type: "enabled", budget_tokens: 4096 } });
    expect(tc.off).toBe(false);
    expect(tc.requested).toBeUndefined();
  });

  it("Responses 写法:reasoning.effort=none → off", () => {
    expect(thinkingControlOf({ reasoning: { effort: "none" } })).toEqual({
      off: true,
      source: "reasoning",
    });
  });

  it("reasoning_effort=none 也算关(OpenAI 口径)", () => {
    expect(thinkingControlOf({ reasoning_effort: "none" }).off).toBe(true);
  });

  it("disabled 优先于同时给出的强度", () => {
    const tc = thinkingControlOf({
      thinking: { type: "disabled" },
      reasoning_effort: "high",
    });
    expect(tc.off).toBe(true);
    expect(tc.requested).toBeUndefined();
  });

  it("三种协议的强度取值都能识别", () => {
    expect(thinkingControlOf({ reasoning_effort: "low" })).toEqual({
      requested: "low",
      off: false,
      source: "reasoning_effort",
    });
    expect(thinkingControlOf({ output_config: { effort: "high" } })).toEqual({
      requested: "high",
      off: false,
      source: "output_config",
    });
    expect(thinkingControlOf({ reasoning: { effort: "max" } })).toEqual({
      requested: "max",
      off: false,
      source: "reasoning",
    });
  });

  it("camelCase 别名 reasoningEffort 仍然接受", () => {
    expect(thinkingControlOf({ reasoningEffort: "high" }).requested).toBe("high");
  });

  it("都没给 → none(一个字段都不发)", () => {
    expect(thinkingControlOf({ model: "x", messages: [] })).toEqual({ off: false, source: "none" });
  });

  it("非对象 / 脏值不抛错,退化成未指定", () => {
    expect(thinkingControlOf(null)).toEqual({ off: false, source: "none" });
    expect(thinkingControlOf("nope")).toEqual({ off: false, source: "none" });
    expect(thinkingControlOf({ thinking: 3, reasoning_effort: 42 }).off).toBe(false);
    expect(thinkingControlOf({ thinking: { type: "disabled" } }).off).toBe(true);
    // 空串不算「指定了强度」
    expect(thinkingControlOf({ reasoning_effort: "   " }).requested).toBeUndefined();
  });
});

describe("inboundReasoningEffort:归一成内部 reasoning_effort", () => {
  it("关思考 → 'none'(再由 offWireValue 决定报文取值)", () => {
    expect(inboundReasoningEffort({ thinking: { type: "disabled" } })).toBe("none");
    expect(inboundReasoningEffort({ reasoning: { effort: "none" } })).toBe("none");
  });

  it("强度原样交出,不做拼写翻译", () => {
    expect(inboundReasoningEffort({ output_config: { effort: "xhigh" } })).toBe("xhigh");
    expect(inboundReasoningEffort({ reasoning_effort: "high" })).toBe("high");
  });

  it("未指定 → undefined(调用方连键都不加)", () => {
    expect(inboundReasoningEffort({})).toBeUndefined();
    expect(inboundReasoningEffort({ thinking: { type: "enabled" } })).toBeUndefined();
  });
});
