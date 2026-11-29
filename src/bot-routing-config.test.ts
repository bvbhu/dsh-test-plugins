/**
 * bot 分级 / 唤醒名单配置解析回归（2026-11-29 用户定案：具体 QQ / 群号全部可配置）。
 *
 * 钉住：route 字符串/对象两种写法、去重、非法 JSON 容错、序列化规范。
 */
import { describe, expect, it } from "vitest";
import {
  parseRouteEntry,
  readConfiguredRoutes,
  serializeRoutes,
} from "./bot-routing-config.js";

describe("parseRouteEntry", () => {
  it("scope:id 写法；纯数字缺省 private", () => {
    expect(parseRouteEntry("group:873745856")).toEqual({ scope: "group", id: "873745856" });
    expect(parseRouteEntry("private:3187192488")).toEqual({ scope: "private", id: "3187192488" });
    expect(parseRouteEntry("123")).toEqual({ scope: "private", id: "123" });
  });

  it("对象写法：scope 可省（缺省 private），非法输入返回 null", () => {
    expect(parseRouteEntry({ id: "456", scope: "group" })).toEqual({ scope: "group", id: "456" });
    expect(parseRouteEntry({ id: "456" })).toEqual({ scope: "private", id: "456" });
    expect(parseRouteEntry({})).toBeNull();
    expect(parseRouteEntry("chat:abc")).toBeNull();
    expect(parseRouteEntry("")).toBeNull();
    expect(parseRouteEntry(null)).toBeNull();
  });
});

describe("readConfiguredRoutes", () => {
  const read = (key: string) =>
    key === "bot.tier.assistantRoutes" ? '["private:123","group:456","123"]' : null;

  it("解析数组、按 scope:id 去重、保留顺序", () => {
    expect(readConfiguredRoutes(read, "bot.tier.assistantRoutes")).toEqual([
      { scope: "private", id: "123" },
      { scope: "group", id: "456" },
    ]);
  });

  it("空值 / 非法 JSON / 非数组一律当空名单", () => {
    expect(readConfiguredRoutes(() => null, "k")).toEqual([]);
    expect(readConfiguredRoutes(() => "", "k")).toEqual([]);
    expect(readConfiguredRoutes(() => "{oops", "k")).toEqual([]);
    expect(readConfiguredRoutes(() => '{"a":1}', "k")).toEqual([]);
  });
});

describe("serializeRoutes", () => {
  it("规范化去重，输出人读数组字符串", () => {
    expect(serializeRoutes([{ scope: "group", id: "1" }, { scope: "group", id: "1" }])).toBe(
      '["group:1"]',
    );
    expect(serializeRoutes([{ scope: "private", id: "" }])).toBe("[]");
  });
});
