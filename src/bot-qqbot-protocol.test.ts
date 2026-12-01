/**
 * QQ 官方机器人协议纯函数单测（用户 m11099/m11110 定案，2026-12-01）。
 *
 * 钉住：intents 位值（两类消息事件同属 1<<25，官方文档核实）、Identify/心跳帧形状、
 * 下行事件 → AsOneBotFrame 映射（含 openid 兜底）、发送 URL/body、错误码校验、
 * access_token 响应规范化。全部纯函数，不发网络。
 */
import { describe, expect, it } from "vitest";

import {
  buildHeartbeat,
  buildIdentify,
  parseAccessTokenResponse,
  parseGatewayEvent,
  parseSendResponse,
  QQBOT_INTENTS,
  QQBOT_SUBSCRIBE_INTENTS,
  sendBody,
  sendUrl,
} from "./bot-qqbot-protocol.js";

describe("QQBOT_INTENTS（官方文档核对）", () => {
  it("C2C 与群@消息同属 GROUP_AND_C2C_EVENT（1<<25）；交互单独占 1<<26", () => {
    // 出处：https://bot.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html
    expect(QQBOT_INTENTS.C2C_MESSAGE_CREATE).toBe(1 << 25);
    expect(QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE).toBe(1 << 25);
    expect(QQBOT_INTENTS.INTERACTION_CREATE).toBe(1 << 26);
    // 订阅值 = 消息位 | 交互位（用户 2026-12-01 定案：接入按钮交互）
    expect(QQBOT_SUBSCRIBE_INTENTS).toBe((1 << 25) | (1 << 26));
  });
});

describe("buildIdentify / buildHeartbeat", () => {
  it("Identify 是 op=2，token=`QQBot {accessToken}`，shard=[0,1]", () => {
    const frame = buildIdentify("tok-123");
    expect(frame.op).toBe(2);
    expect(frame.d.token).toBe("QQBot tok-123");
    expect(frame.d.intents).toBe(QQBOT_SUBSCRIBE_INTENTS);
    expect(frame.d.shard).toEqual([0, 1]);
    expect(frame.d.properties).toBeTypeOf("object");
  });

  it("自定义 intents", () => {
    expect(buildIdentify("t", 1).d.intents).toBe(1);
  });

  it("心跳帧：op=1，d 为最近序号（未收到过为 null）", () => {
    expect(buildHeartbeat(null)).toEqual({ op: 1, d: null });
    expect(buildHeartbeat(42)).toEqual({ op: 1, d: 42 });
  });
});

describe("parseGatewayEvent：下行事件 → AsOneBotFrame", () => {
  it("C2C_MESSAGE_CREATE → private 帧（openid 取 author.user_openid）", () => {
    const payload = {
      op: 0,
      s: 7,
      t: "C2C_MESSAGE_CREATE",
      d: { id: "msg1", content: "你好", author: { user_openid: "U1" } },
    };
    const frame = parseGatewayEvent(payload)!;
    expect(frame).toMatchObject({
      messageType: "private",
      targetId: "U1",
      userId: "U1",
      text: "你好",
      atBot: false,
    });
    expect(frame.segments).toEqual([{ type: "text", data: { text: "你好" } }]);
    expect(frame.raw).toBe(payload);
  });

  it("C2C openid 兜底 author.id", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "x", author: { id: "U2" } },
    })!;
    expect(frame.targetId).toBe("U2");
    expect(frame.userId).toBe("U2");
  });

  it("GROUP_AT_MESSAGE_CREATE → group 帧（群 openid + 成员 openid，atBot=true）", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: { content: "在吗", group_openid: "G1", author: { member_openid: "M1" } },
    })!;
    expect(frame).toMatchObject({
      messageType: "group",
      targetId: "G1",
      userId: "M1",
      text: "在吗",
      atBot: true,
    });
  });

  it("群成员 openid 兜底链 member_openid → id → user_openid", () => {
    const f1 = parseGatewayEvent({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: { content: "x", group_openid: "G", author: { id: "M2" } },
    })!;
    expect(f1.userId).toBe("M2");
    const f2 = parseGatewayEvent({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: { content: "x", group_openid: "G", author: { user_openid: "M3" } },
    })!;
    expect(f2.userId).toBe("M3");
  });

  it("非消息事件 / 缺字段 → null", () => {
    expect(parseGatewayEvent({ op: 0, t: "READY", d: { user: { id: "1" } } })).toBeNull();
    expect(parseGatewayEvent({ op: 10, d: { heartbeat_interval: 45000 } })).toBeNull();
    expect(parseGatewayEvent({ op: 11 })).toBeNull();
    expect(parseGatewayEvent({ op: 0, t: "INTERACTION_CREATE", d: {} })).toBeNull();
    expect(parseGatewayEvent({ op: 0, t: "C2C_MESSAGE_CREATE", d: { content: "x" } })).toBeNull(); // 无 author
    expect(parseGatewayEvent({ op: 0, t: "GROUP_AT_MESSAGE_CREATE", d: { content: "x", author: { member_openid: "M" } } })).toBeNull(); // 无群 openid
    expect(parseGatewayEvent(null)).toBeNull();
    expect(parseGatewayEvent("bad")).toBeNull();
  });
});

describe("sendUrl / sendBody", () => {
  it("私聊 /v2/users/{id}/messages；群聊 /v2/groups/{id}/messages", () => {
    expect(sendUrl({ kind: "private", id: "U1" })).toBe("https://api.bot.qq.com/v2/users/U1/messages");
    expect(sendUrl({ kind: "group", id: "G1" })).toBe("https://api.bot.qq.com/v2/groups/G1/messages");
  });

  it("id 会被 URL 编码", () => {
    expect(sendUrl({ kind: "private", id: "a/b" })).toContain("/v2/users/a%2Fb/messages");
  });

  it("sendBody 是纯文本 msg_type=0", () => {
    expect(sendBody("hello")).toEqual({ msg_type: 0, content: "hello" });
  });
});

describe("parseSendResponse：错误码校验", () => {
  it("成功帧（无错误码 / errcode=0）不抛", () => {
    expect(() => parseSendResponse({ id: "m1", timestamp: 123 })).not.toThrow();
    expect(() => parseSendResponse({ errcode: 0 })).not.toThrow();
    expect(() => parseSendResponse(undefined)).not.toThrow();
  });

  it("errcode 非 0 抛带 errmsg 的错", () => {
    expect(() => parseSendResponse({ errcode: 11244, errmsg: "无权限" })).toThrow(/无权限/);
  });

  it("code 非 0 抛带 message 的错", () => {
    expect(() => parseSendResponse({ code: 40054, message: "bad request" })).toThrow(/bad request/);
  });
});

describe("parseAccessTokenResponse", () => {
  it("正常返回 access_token + expires_in", () => {
    expect(parseAccessTokenResponse({ access_token: "tok", expires_in: 7200 })).toEqual({
      accessToken: "tok",
      expiresInSec: 7200,
    });
  });

  it("缺 token 抛错；expires_in 非法回落 7200", () => {
    expect(() => parseAccessTokenResponse({ message: "denied" })).toThrow(/denied/);
    expect(parseAccessTokenResponse({ access_token: "t", expires_in: "bad" }).expiresInSec).toBe(7200);
  });
});
