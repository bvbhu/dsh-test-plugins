/**
 * 档链「供应商 → 模型」下拉联动的回归测试（2026-12-22）。
 *
 * 守的是用户报的「选择器通病」：切换左侧供应商后右侧模型 select 不刷新。
 * 根因是旧代码 `modelsOf(provider, cur)` 会把上一个 provider 的已选模型
 * 强行塞回选项列表（"已选模型始终在列" 的兜底），于是看起来没变。
 */
import { describe, expect, it } from "vitest";

import {
  modelListForRow,
  modelsForProvider,
  nextModelOnProviderChange,
  normalizeMemberSelection,
} from "../panel-ui/components/logical-model-selection.js";

const CATALOG = [
  { provider: "workbuddy-ai", model: "deepseek-v4.1-flash-official" },
  { provider: "workbuddy-ai", model: "glm-5.3-flash" },
  { provider: "sensenova", model: "deepseek-flash" },
  { provider: "qiniu", model: "qiniu/conatus-free" }, // 模型名自带斜杠，不能拆分
  { provider: "trae", model: "deepseek-v4.1-flash-1214" },
];

describe("modelsForProvider", () => {
  it("只返回该供应商的模型，顺序与目录一致", () => {
    expect(modelsForProvider("workbuddy-ai", CATALOG)).toEqual([
      "deepseek-v4.1-flash-official",
      "glm-5.3-flash",
    ]);
  });

  it("模型名里的斜杠原样保留（不按 / 拆供应商）", () => {
    expect(modelsForProvider("qiniu", CATALOG)).toEqual(["qiniu/conatus-free"]);
  });

  it("目录里没有的供应商返回空数组", () => {
    expect(modelsForProvider("nope", CATALOG)).toEqual([]);
  });

  it("目录重复项去重", () => {
    const dup = [...CATALOG, { provider: "qiniu", model: "qiniu/conatus-free" }];
    expect(modelsForProvider("qiniu", dup)).toEqual(["qiniu/conatus-free"]);
  });
});

describe("nextModelOnProviderChange", () => {
  it("新供应商只有一个模型 → 直接选中它", () => {
    expect(nextModelOnProviderChange("sensenova", CATALOG)).toBe("deepseek-flash");
  });

  it("新供应商有多个模型 → 清空（等用户选），绝不保留旧模型", () => {
    expect(nextModelOnProviderChange("workbuddy-ai", CATALOG)).toBe("");
  });

  it("新供应商目录里没有 → 清空", () => {
    expect(nextModelOnProviderChange("unknown", CATALOG)).toBe("");
  });
});

describe("★ 切换供应商后模型列表必须刷新（本次 bug 的回归护栏）", () => {
  it("从 workbuddy-ai 切到 sensenova：旧模型不得再出现在列表里", () => {
    const list = modelListForRow("sensenova", "", CATALOG);
    expect(list).toEqual(["deepseek-flash"]);
    expect(list).not.toContain("deepseek-v4.1-flash-official");
  });

  it("从 sensenova 切到 workbuddy-ai：旧模型 deepseek-flash 不再出现", () => {
    // 旧实现 modelsOf("workbuddy-ai", "deepseek-flash") 会把 deepseek-flash
    // 塞回选项列表 —— 正是用户看到的「没刷新」。
    // 切换后 onProviderChange 会先把 model 清空，所以这里用 cur="" 断言
    // 新 provider 的完整列表（旧模型不得混进来）。
    const list = modelListForRow("workbuddy-ai", "", CATALOG);
    expect(list).not.toContain("deepseek-flash");
    expect(list).toEqual(["deepseek-v4.1-flash-official", "glm-5.3-flash"]);
  });

  it("未选供应商时返回空列表", () => {
    expect(modelListForRow("", "", CATALOG)).toEqual([]);
  });
});

describe("normalizeMemberSelection（历史脏数据兜底）", () => {
  it("provider 已改、model 还是旧供应商的 → 归一成新供应商的可选项", () => {
    const fixed = normalizeMemberSelection(
      { provider: "sensenova", model: "deepseek-v4.1-flash-official" },
      CATALOG,
    );
    expect(fixed).toEqual({ provider: "sensenova", model: "deepseek-flash" });
  });

  it("合法的 provider/model 原样保留", () => {
    const same = { provider: "workbuddy-ai", model: "glm-5.3-flash" };
    expect(normalizeMemberSelection(same, CATALOG)).toBe(same);
  });

  it("未选供应商时不动模型", () => {
    const m = { provider: "", model: "whatever" };
    expect(normalizeMemberSelection(m, CATALOG)).toBe(m);
  });

  it("目录里没有该供应商时不擅自改写", () => {
    const m = { provider: "unknown", model: "x" };
    expect(normalizeMemberSelection(m, CATALOG)).toBe(m);
  });
});
