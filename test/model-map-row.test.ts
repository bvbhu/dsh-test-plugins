import { describe, expect, it } from "vitest";
import {
  changeMapModel,
  changeMapProvider,
  composeMapFrom,
  findHalfFromRow,
  mapModelOptions,
  mapProviderOptions,
  splitMapFrom,
} from "../panel-ui/pages/model-map-row.js";

const PROVIDERS = ["deepseek", "openai", "sensenova"];
const LOGICAL = ["auto", "fast", "vision"];
const MODELS_OF_DEEPSEEK = ["deepseek-chat", "deepseek-reasoner"];

describe("子代理映射卡左列两级选择", () => {
  describe("splitMapFrom / composeMapFrom（回填与合成的互逆）", () => {
    it("provider/model 拆成两级，再合成回原值", () => {
      expect(splitMapFrom("deepseek/deepseek-chat")).toEqual({
        provider: "deepseek",
        model: "deepseek-chat",
      });
      expect(composeMapFrom("deepseek", "deepseek-chat")).toBe("deepseek/deepseek-chat");
    });

    it("无 / 视为逻辑名（provider 任意）", () => {
      expect(splitMapFrom("auto")).toEqual({ provider: "", model: "auto" });
      expect(composeMapFrom("", "auto")).toBe("auto");
    });

    it("只按第一个 / 拆分（model 里允许出现 /）", () => {
      expect(splitMapFrom("prov/a/b")).toEqual({ provider: "prov", model: "a/b" });
      expect(composeMapFrom("prov", "a/b")).toBe("prov/a/b");
    });
  });

  describe("上表五行回填（lead m12944 口径）", () => {
    it("deepseek/deepseek-chat → deepseek + deepseek-chat，候选无需并入", () => {
      const row = splitMapFrom("deepseek/deepseek-chat");
      expect(mapProviderOptions("deepseek/deepseek-chat", PROVIDERS)).toEqual(PROVIDERS);
      expect(mapModelOptions("deepseek/deepseek-chat", LOGICAL, MODELS_OF_DEEPSEEK)).toEqual([
        "deepseek-chat",
        "deepseek-reasoner",
      ]);
      expect(composeMapFrom(row.provider, row.model)).toBe("deepseek/deepseek-chat");
    });

    it("auto（逻辑名）→ 任意 + auto，保存回 auto", () => {
      const row = splitMapFrom("auto");
      expect(row).toEqual({ provider: "", model: "auto" });
      expect(mapProviderOptions("auto", PROVIDERS)).toEqual(PROVIDERS);
      expect(mapModelOptions("auto", LOGICAL, MODELS_OF_DEEPSEEK)).toEqual(LOGICAL);
      expect(composeMapFrom(row.provider, row.model)).toBe("auto");
    });

    it("已下线模型（不在任何候选）→ 任意 provider + model 并入末尾，保存原样保留", () => {
      // 无 "/" → provider=任意，历史值并入第二级（Model）候选末尾。
      expect(mapProviderOptions("已下线模型", PROVIDERS)).toEqual(PROVIDERS);
      expect(mapModelOptions("已下线模型", LOGICAL, MODELS_OF_DEEPSEEK)).toEqual([
        ...LOGICAL,
        "已下线模型",
      ]);
      expect(composeMapFrom("", "已下线模型")).toBe("已下线模型");
    });

    it("oldprov/已下线模型 → oldprov 并入 provider 末尾 + model 并入，保存原样保留", () => {
      expect(mapProviderOptions("oldprov/已下线模型", PROVIDERS)).toEqual([...PROVIDERS, "oldprov"]);
      expect(mapModelOptions("oldprov/已下线模型", LOGICAL, [])).toEqual(["已下线模型"]);
      expect(composeMapFrom("oldprov", "已下线模型")).toBe("oldprov/已下线模型");
    });

    it("空 from（新加行）→ 任意 + 空，保存仍空（parseModelMap 丢弃该行）", () => {
      expect(splitMapFrom("")).toEqual({ provider: "", model: "" });
      expect(mapProviderOptions("", PROVIDERS)).toEqual(PROVIDERS);
      expect(mapModelOptions("", LOGICAL, MODELS_OF_DEEPSEEK)).toEqual(LOGICAL);
      expect(composeMapFrom("", "")).toBe("");
    });
  });

  describe("切换交互", () => {
    it("用户改 Provider → Model 置空（旧 model 不属于新 provider）", () => {
      expect(changeMapProvider("deepseek/deepseek-chat", "openai")).toBe("openai/");
      // 任意 → 逻辑模式，from 清空（用户随后选逻辑模型）。
      expect(changeMapProvider("deepseek/deepseek-chat", "")).toBe("");
    });

    it("回填不触发置空：选回当前 provider 原样返回", () => {
      expect(changeMapProvider("deepseek/deepseek-chat", "deepseek")).toBe(
        "deepseek/deepseek-chat",
      );
      expect(changeMapProvider("auto", "")).toBe("auto");
    });

    it("用户改 Model → 按当前 provider 合成 from", () => {
      expect(changeMapModel("deepseek/deepseek-chat", "deepseek-reasoner")).toBe(
        "deepseek/deepseek-reasoner",
      );
      expect(changeMapModel("auto", "fast")).toBe("fast");
      expect(changeMapModel("openai/", "gpt-4o")).toBe("openai/gpt-4o");
    });
  });

  describe("保存前校验 findHalfFromRow（lead m13018）", () => {
    it("只选 Provider 没选模型 → 返回行号（1-based），合法行不拦", () => {
      const raw = JSON.stringify([
        { from: "auto", to: "fast" },
        { from: "openai/", to: "fast" },
        { from: "deepseek/deepseek-chat", to: "fast" },
      ]);
      expect(findHalfFromRow(raw)).toBe(2);
    });

    it("空 from / 逻辑名 / 空表 → 放行", () => {
      expect(findHalfFromRow("[]")).toBe(0);
      expect(findHalfFromRow(JSON.stringify([{ from: "", to: "fast" }]))).toBe(0);
      expect(findHalfFromRow(JSON.stringify([{ from: "auto", to: "fast" }]))).toBe(0);
      expect(findHalfFromRow("")).toBe(0);
    });

    it("非法 JSON / 非数组 → 放行（后端 parseModelMap 丢弃并 warn）", () => {
      expect(findHalfFromRow("{oops")).toBe(0);
      expect(findHalfFromRow('{"from":"openai/"}')).toBe(0);
    });
  });
});
