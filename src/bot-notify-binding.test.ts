import { describe, expect, it } from "vitest";
import {
  frameRoute,
  parseBindingCommand,
  parseStoredNotifyTargets,
  renderNotifyTargets,
  resolveNotifyOpenId,
  resolveNotifyRoutes,
} from "./bot-notify-binding.js";

describe("parseBindingCommand（用户 2026-12-01 12:03 定案 D）", () => {
  it("识别 #绑定 / #解绑 / #状态（全角空格、大小写、引号）", () => {
    expect(parseBindingCommand("#绑定 会话")).toEqual({ kind: "bind", sessionRef: "会话" });
    expect(parseBindingCommand("＃绑定　「标题」")).toEqual({ kind: "bind", sessionRef: "标题" });
    expect(parseBindingCommand("#BIND abc")).toEqual({ kind: "bind", sessionRef: "abc" });
    expect(parseBindingCommand("#绑定")).toEqual({ kind: "bind", sessionRef: "" });
    expect(parseBindingCommand("#解绑")).toEqual({ kind: "unbind" });
    expect(parseBindingCommand("#状态")).toEqual({ kind: "status" });
  });

  it("非指令帧返回 none（含普通文字与未知指令）", () => {
    expect(parseBindingCommand("111")).toEqual({ kind: "none" });
    expect(parseBindingCommand("#别的")).toEqual({ kind: "none" });
  });
});

describe("resolveNotifyRoutes / resolveNotifyOpenId（A 节）", () => {
  it("openid 直用；纯数字 QQ 号查映射；无映射跳过；显式空数组不发", () => {
    expect(
      resolveNotifyRoutes(
        JSON.stringify([
          { kind: "private", id: "openid-abc" },
          { kind: "private", id: "3187192488" },
          { kind: "group", id: "group-openid" },
        ]),
        undefined,
        undefined,
        { "3187192488": "mapped-openid" },
      ),
    ).toEqual(["private:openid-abc", "private:mapped-openid", "group:group-openid"]);
    expect(
      resolveNotifyRoutes(JSON.stringify([{ kind: "private", id: "3187192488" }]), undefined, undefined, {}),
    ).toEqual([]);
    expect(resolveNotifyRoutes("[]", undefined, undefined, {})).toEqual([]);
  });

  it("单个目标解析：空白 QQ 映射视为没有", () => {
    expect(resolveNotifyOpenId({ kind: "private", id: "abc" }, {})).toBe("abc");
    expect(resolveNotifyOpenId({ kind: "private", id: "123" }, { "123": "  " })).toBeNull();
    expect(resolveNotifyOpenId({ kind: "private", id: "123" }, { "123": "xyz" })).toBe("xyz");
  });
});

describe("parseStoredNotifyTargets（首次绑定判定用，不套缺省回落）", () => {
  it("缺失/空串/坏 JSON/非数组 → null（视为还没写过）", () => {
    expect(parseStoredNotifyTargets(undefined)).toBeNull();
    expect(parseStoredNotifyTargets(null)).toBeNull();
    expect(parseStoredNotifyTargets("   ")).toBeNull();
    expect(parseStoredNotifyTargets("{bad")).toBeNull();
    expect(parseStoredNotifyTargets('{"a":1}')).toBeNull();
  });

  it("合法数组原样（含显式 []），非法元素丢弃", () => {
    expect(parseStoredNotifyTargets("[]")).toEqual([]);
    expect(
      parseStoredNotifyTargets(
        JSON.stringify([{ kind: "private", id: " openid " }, { kind: "bad", id: "x" }, { kind: "group", id: "" }]),
      ),
    ).toEqual([{ kind: "private", id: "openid" }]);
  });
});

describe("frameRoute / renderNotifyTargets", () => {
  it("私聊用 userId，群用 targetId；渲染保留 remark", () => {
    expect(frameRoute("private", "u-openid", "u-openid")).toBe("private:u-openid");
    expect(frameRoute("group", "g-openid", "member-openid")).toBe("group:g-openid");
    expect(renderNotifyTargets([{ kind: "private", id: "openid", remark: " 主人 " }])).toBe(
      JSON.stringify([{ kind: "private", id: "openid", remark: "主人" }]),
    );
  });
});
