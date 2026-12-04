/**
 * bot-channel-service 纯函数单测：通知目标解析。
 *
 * 用户 2026-12-04 定案（实测 40034105）：**群不作为通知目标** —— QQ 官方机器人
 * 未取得「群主动消息」权限前，往群里主动推消息一律被平台拒。所以读入时就把群
 * 条目丢掉；群聊对话本身不变。
 */
import { describe, expect, it } from "vitest";
import { parseNotifyTargets } from "./bot-channel-service.js";

describe("parseNotifyTargets（通知目标读入）", () => {
  it("群条目被丢弃，只留 private", () => {
    expect(
      parseNotifyTargets(
        JSON.stringify([
          { kind: "group", id: "group-openid", remark: "老群" },
          { kind: "private", id: "owner-openid", remark: " 主人 " },
        ]),
        null,
        null,
      ),
    ).toEqual([{ kind: "private", id: "owner-openid", remark: "主人" }]);
  });

  it("整份列表只剩群 → 当作没配可用目标，回落老通道（自愈，不让通知静默消失）", () => {
    expect(parseNotifyTargets(JSON.stringify([{ kind: "group", id: "g" }]), "10001", null)).toEqual([
      { kind: "private", id: "10001" },
    ]);
  });

  it("显式 [] 仍是空列表（用户删光即静默，既有语义不变）", () => {
    expect(parseNotifyTargets("[]", "10001", "111")).toEqual([]);
  });

  it("缺键 → 回退链不变：notify.qq → 历史 owner.qq → 缺省单私聊", () => {
    expect(parseNotifyTargets(null, " 10001 ", "111")).toEqual([{ kind: "private", id: "10001" }]);
    expect(parseNotifyTargets(null, null, "111")).toEqual([{ kind: "private", id: "111" }]);
    expect(parseNotifyTargets(null, null, null, "999")).toEqual([{ kind: "private", id: "999" }]);
  });

  it("坏 JSON / 非数组 / 空串 → 同样走回退链", () => {
    expect(parseNotifyTargets("{bad", "10001", null)).toEqual([{ kind: "private", id: "10001" }]);
    expect(parseNotifyTargets('{"a":1}', "10001", null)).toEqual([{ kind: "private", id: "10001" }]);
    expect(parseNotifyTargets("   ", "10001", null)).toEqual([{ kind: "private", id: "10001" }]);
  });
});
