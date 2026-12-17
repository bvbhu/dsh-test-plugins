/**
 * 多值输入控件(`retry.codes`)的纯逻辑测试 —— 2026-12-17 EditHere 批注:
 * 「使用输入框或优化下拉框，这里是多个值不是单个值」。
 *
 * 三件要锁死的事:
 * 1. 解析:逗号/中文逗号/顿号/空白混排都能拆,去重、忽略空项;
 * 2. 序列化:回逗号拼接串(存储格式不变,引擎 splitCodes 按逗号切);
 * 3. 增删:addCode 去重、removeCode 按下标删。
 */
import { describe, expect, it } from "vitest";
import {
  addCode,
  parseCodes,
  removeCode,
  serializeCodes,
} from "../panel-ui/components/MultiValueInput";

describe("parseCodes", () => {
  it("英文逗号:trim 并保序", () => {
    expect(parseCodes("timeout, connection ,429")).toEqual(["timeout", "connection", "429"]);
  });

  it("中文逗号 / 顿号 / 空白混排都认", () => {
    expect(parseCodes("rate_limit，429、500 502\n503\ttimeout")).toEqual([
      "rate_limit",
      "429",
      "500",
      "502",
      "503",
      "timeout",
    ]);
  });

  it("去重保序 + 忽略空项", () => {
    expect(parseCodes(",timeout,,429,timeout, ,429,")).toEqual(["timeout", "429"]);
  });

  it("空串 / 空白 → 空数组", () => {
    expect(parseCodes("")).toEqual([]);
    expect(parseCodes("   ")).toEqual([]);
    expect(parseCodes(null as unknown as string)).toEqual([]);
  });

  it("纯数字 429 这类值原样保留", () => {
    expect(parseCodes("429,500")).toEqual(["429", "500"]);
  });
});

describe("serializeCodes", () => {
  it("值数组 → 英文逗号拼接串(存储格式不变)", () => {
    expect(serializeCodes(["timeout", "connection", "429"])).toBe("timeout,connection,429");
  });

  it("空数组 → 空串", () => {
    expect(serializeCodes([])).toBe("");
  });

  it("往返:parseCodes → serializeCodes → parseCodes 幂等", () => {
    const src = "timeout, connection ,429,500";
    const once = serializeCodes(parseCodes(src));
    expect(once).toBe("timeout,connection,429,500");
    expect(parseCodes(once)).toEqual(parseCodes(src));
  });
});

describe("addCode / removeCode", () => {
  it("追加新值;重复值 / 空值不重复加入(返回等值新数组)", () => {
    expect(addCode(["timeout"], "429")).toEqual(["timeout", "429"]);
    expect(addCode(["timeout"], "timeout")).toEqual(["timeout"]);
    expect(addCode(["timeout"], "  ")).toEqual(["timeout"]);
  });

  it("追加时 trim", () => {
    expect(addCode([], " 429 ")).toEqual(["429"]);
  });

  it("按下标删除", () => {
    expect(removeCode(["a", "b", "c"], 1)).toEqual(["a", "c"]);
    expect(removeCode(["a"], 0)).toEqual([]);
    // 越界 = 无变化
    expect(removeCode(["a"], 9)).toEqual(["a"]);
  });
});
