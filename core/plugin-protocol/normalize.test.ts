/**
 * normalize 收窄回归测试（docs/magpie-host-design.md §2.1 钩子适配层）。
 *
 * 判据：插件返回的不规则结构必须被收窄成 as-one 可用形状，坏数据一律降级
 * 而不是抛错——因为插件是第三方代码，版本漂移/字段缺失都会发生（§5 风险 #5）。
 * 全程纯函数，不联网、不碰文件系统。
 */

import { describe, expect, it } from "vitest";
import {
  descriptorOf,
  familyOfNpm,
  normalizeUsageWindows,
  pathOfFamily,
} from "./normalize.js";

describe("familyOfNpm", () => {
  it("三种 AI SDK 包名映射到三种线族", () => {
    expect(familyOfNpm("@ai-sdk/openai-compatible")).toBe("chat");
    expect(familyOfNpm("@ai-sdk/openai")).toBe("responses");
    expect(familyOfNpm("@ai-sdk/anthropic")).toBe("anthropic");
  });

  it("未知包、缺失、大小写/空白变体按契约降级", () => {
    expect(familyOfNpm("@ai-sdk/custom")).toBeNull();
    expect(familyOfNpm(undefined)).toBeNull();
    expect(familyOfNpm("")).toBeNull();
    // 容错：包名大小写不敏感，兼容插件带版本号/空白。
    expect(familyOfNpm("  @AI-SDK/OpenAI-compatible  ")).toBe("chat");
  });
});

describe("pathOfFamily", () => {
  it("三条线族端点后缀对齐 magpie gateway 的 pathOf", () => {
    expect(pathOfFamily("chat")).toBe("/chat/completions");
    expect(pathOfFamily("responses")).toBe("/responses");
    expect(pathOfFamily("anthropic")).toBe("/v1/messages");
  });
});

describe("descriptorOf", () => {
  it("正常 descriptor：npm → 线族，静态模型表取 key", () => {
    const d = descriptorOf("scnet", {
      npm: "@ai-sdk/openai-compatible",
      models: { "model-a": {}, "model-b": {} },
      passthrough: false,
    });
    expect(d).toEqual({
      id: "scnet",
      npm: "@ai-sdk/openai-compatible",
      family: "chat",
      models: ["model-a", "model-b"],
      passthrough: false,
      modelFamilies: {},
    });
  });

  it("models 也接受字符串数组（§0.4 静态表写法）", () => {
    const d = descriptorOf("marvis", { npm: "@ai-sdk/anthropic", models: ["m1", "m2"] });
    expect(d.family).toBe("anthropic");
    expect(d.models).toEqual(["m1", "m2"]);
    // 字符串数组没有逐模型元数据 → 逐模型表为空（调用方用 provider 级方言）。
    expect(d.modelFamilies).toEqual({});
  });

  it("缺字段/坏类型不抛错：npm 与 family 为 null，models 为空，passthrough 严格 true", () => {
    expect(descriptorOf("unknown", {})).toEqual({
      id: "unknown",
      npm: null,
      family: null,
      models: [],
      passthrough: false,
      modelFamilies: {},
    });
    expect(descriptorOf("bad", { npm: 123, models: "not-an-object", passthrough: "true" })).toEqual({
      id: "bad",
      npm: null,
      family: null,
      models: [],
      passthrough: false,
      modelFamilies: {},
    });
    expect(descriptorOf("null", null).npm).toBeNull();
    expect(descriptorOf("arr", []).models).toEqual([]);
  });

  it("未知 npm 包名保留原串但 family 为 null，由调用方按 chat 降级", () => {
    const d = descriptorOf("custom", { npm: "@ai-sdk/custom", passthrough: true });
    expect(d.npm).toBe("@ai-sdk/custom");
    expect(d.family).toBeNull();
    expect(d.passthrough).toBe(true);
  });

  it("逐模型方言：workbuddy 的 Claude 模型走 anthropic，其余不覆盖（缺口 B）", () => {
    // 形状取自 workbuddy 插件 index.mjs:5611-5621 —— 模型级 npm 写在
    // `models[<id>].provider.npm`（OpenCode/magpie 的读法），不是 models[<id>].npm。
    const d = descriptorOf("workbuddy", {
      npm: "@ai-sdk/openai-compatible",
      models: {
        "claude-opus-5.5": { provider: { npm: "@ai-sdk/anthropic", api: "https://x/v1" } },
        "glm-5.3": {},
        "gpt-5.5": { provider: { npm: "@ai-sdk/openai-compatible" } },
        // 认不出的 npm 不进表：不猜方言。
        "odd-model": { provider: { npm: "@ai-sdk/custom" } },
        // 顶层 npm 也收（少数插件这么写）。
        "deepseek-v4": { npm: "@ai-sdk/anthropic" },
      },
    });
    expect(d.family).toBe("chat");
    expect(d.modelFamilies).toEqual({
      "claude-opus-5.5": "anthropic",
      "gpt-5.5": "chat",
      "deepseek-v4": "anthropic",
    });
    // 没有覆盖的模型必须**不在表里**（调用方回落 provider 级），不是给个默认值。
    expect(d.modelFamilies["glm-5.3"]).toBeUndefined();
    expect(d.modelFamilies["odd-model"]).toBeUndefined();
  });
});

describe("normalizeUsageWindows", () => {
  it("正常窗口保留进度条字段与模型圈定", () => {
    const windows = normalizeUsageWindows([
      {
        name: "5h",
        used: 42.5,
        amount: 10,
        limit: 100,
        unit: "credits",
        resetsAt: "2026-12-13T08:00:00.000Z",
        models: ["m1", "m2"],
        free: true,
      },
      { name: "weekly", used: null, resetsAt: 1765600000000 },
    ]);
    expect(windows).toEqual([
      {
        name: "5h",
        used: 42.5,
        amount: 10,
        limit: 100,
        unit: "credits",
        resetsAt: "2026-12-13T08:00:00.000Z",
        models: ["m1", "m2"],
      },
      { name: "weekly", used: null, resetsAt: 1765600000000 },
    ]);
  });

  it("越界 used / 非数字 / NaN 整项剔除，不画假进度条", () => {
    expect(
      normalizeUsageWindows([
        { name: "over", used: 101 },
        { name: "negative", used: -1 },
        { name: "nan", used: Number.NaN },
        { name: "string", used: "50" },
        { name: "ok", used: 0 },
        { name: "edge", used: 100 },
      ]),
    ).toEqual([
      { name: "ok", used: 0 },
      { name: "edge", used: 100 },
    ]);
  });

  it("缺 name / 空 name / 非对象项剔除", () => {
    expect(
      normalizeUsageWindows([
        { used: 10 },
        { name: "", used: 10 },
        { name: "  ", used: 10 },
        null,
        "string",
        { name: "valid", used: 10 },
      ]),
    ).toEqual([{ name: "valid", used: 10 }]);
  });

  it("非数组输入返回空数组，不抛错", () => {
    expect(normalizeUsageWindows(undefined)).toEqual([]);
    expect(normalizeUsageWindows(null)).toEqual([]);
    expect(normalizeUsageWindows({ name: "x", used: 10 })).toEqual([]);
  });
});
