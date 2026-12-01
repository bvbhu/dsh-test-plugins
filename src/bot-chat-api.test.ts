/**
 * 聊天 HTTP 接口（as-one 半边）单测 —— 用户 2026-12-01 定案（batch2 §三.1）。
 * 只测纯函数（请求解析 + 最小鉴权 + 帧构造）；HTTP 端到端由 bot-chat 行的行测试覆盖。
 */
import { describe, expect, it } from "vitest";
import {
  chatFrameOf,
  checkBotChatAuth,
  isLoopbackRemote,
  parseBotChatRequest,
} from "./bot-chat-api.js";

describe("parseBotChatRequest", () => {
  it("合法请求：bot/target/userId/text", () => {
    const r = parseBotChatRequest({
      bot: "yunzai",
      target: { kind: "private", id: " 10001 " },
      userId: "10001",
      text: " 在吗 ",
    });
    expect(r).toEqual({
      ok: true,
      request: { bot: "yunzai", target: { kind: "private", id: "10001" }, userId: "10001", text: "在吗" },
    });
  });

  it("userId 缺失 → 回落 target.id；数字 id 转字符串", () => {
    const r = parseBotChatRequest({ bot: "dsh", target: { kind: "group", id: 20002 }, text: "hi" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.request.target.id).toBe("20002");
      expect(r.request.userId).toBe("20002");
    }
  });

  it("非法输入逐项报错（不猜）", () => {
    expect(parseBotChatRequest(null).ok).toBe(false);
    expect(parseBotChatRequest([]).ok).toBe(false);
    expect(parseBotChatRequest({ bot: "snowluma", target: { kind: "private", id: "1" }, text: "x" }).ok).toBe(false);
    expect(parseBotChatRequest({ bot: "dsh", text: "x" }).ok).toBe(false);
    expect(parseBotChatRequest({ bot: "dsh", target: { kind: "guild", id: "1" }, text: "x" }).ok).toBe(false);
    expect(parseBotChatRequest({ bot: "dsh", target: { kind: "private", id: "" }, text: "x" }).ok).toBe(false);
    expect(parseBotChatRequest({ bot: "dsh", target: { kind: "private", id: "1" }, text: "   " }).ok).toBe(false);
  });
});

describe("最小鉴权", () => {
  it("isLoopbackRemote 只认回环（含 IPv4-mapped）", () => {
    expect(isLoopbackRemote("127.0.0.1")).toBe(true);
    expect(isLoopbackRemote("::1")).toBe(true);
    expect(isLoopbackRemote("::ffff:127.0.0.1")).toBe(true);
    expect(isLoopbackRemote("192.168.1.10")).toBe(false);
    expect(isLoopbackRemote("8.8.8.8")).toBe(false);
    expect(isLoopbackRemote(undefined)).toBe(false);
  });

  it("非回环 → 403（裸奔防护第一道）", () => {
    const r = checkBotChatAuth({ remoteAddress: "192.168.1.10", tokenHeader: "x", configuredToken: "" });
    expect(r.ok).toBe(false);
    expect(r.status).toBe(403);
  });

  it("配置了 token：缺失/不匹配 → 401；匹配 → 通过", () => {
    const cfg = "secret-token";
    expect(checkBotChatAuth({ remoteAddress: "127.0.0.1", tokenHeader: undefined, configuredToken: cfg }).status).toBe(401);
    expect(checkBotChatAuth({ remoteAddress: "127.0.0.1", tokenHeader: "wrong", configuredToken: cfg }).status).toBe(401);
    expect(checkBotChatAuth({ remoteAddress: "127.0.0.1", tokenHeader: cfg, configuredToken: cfg }).ok).toBe(true);
  });

  it("未配置 token：仅回环边界即可通过", () => {
    expect(checkBotChatAuth({ remoteAddress: "127.0.0.1", tokenHeader: undefined, configuredToken: "" }).ok).toBe(true);
    expect(checkBotChatAuth({ remoteAddress: "127.0.0.1", tokenHeader: undefined, configuredToken: "  " }).ok).toBe(true);
  });
});

describe("chatFrameOf", () => {
  it("请求 → 入站帧：bot 标记、群聊 atBot=true、text 段", () => {
    const frame = chatFrameOf({
      bot: "yunzai",
      target: { kind: "group", id: "20002" },
      userId: "10001",
      text: "在吗",
    });
    expect(frame).toMatchObject({
      messageType: "group",
      targetId: "20002",
      userId: "10001",
      text: "在吗",
      atBot: true,
      bot: "yunzai",
    });
    expect(frame.segments).toEqual([{ type: "text", data: { text: "在吗" } }]);

    const priv = chatFrameOf({ bot: "dsh", target: { kind: "private", id: "1" }, userId: "1", text: "x" });
    expect(priv.atBot).toBe(false);
  });
});
