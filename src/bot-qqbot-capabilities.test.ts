/**
 * 官方机器人能力拓展的协议纯函数单测 —— 用户 2026-12-01 定案
 * （docs/qqbot-capabilities-impl-task.md：群成员/富媒体/Markdown/按钮/卡片/撤回）。
 */
import { describe, expect, it } from "vitest";
import {
  buildKeyboard,
  groupMembersUrl,
  parseAttachments,
  parseGroupMap,
  parseGroupMembersResponse,
  parseInteractionEvent,
  parseSentMessageId,
  parseUploadResponse,
  recallUrl,
  resolveGroupOpenId,
  sendCardBody,
  sendMarkdownBody,
  sendMediaBody,
  sendWithButtonsBody,
  uploadMediaByBinaryBody,
  uploadMediaUrl,
  QQBOT_FILE_TYPE,
} from "./bot-qqbot-protocol.js";
import { parseGatewayEvent } from "./bot-qqbot-protocol.js";

describe("群号 → group_openid 映射（用户 2026-12-01 定案）", () => {
  it("parseGroupMap：合法 JSON 对象；坏 JSON / 数组 / 空值条目忽略", () => {
    expect(parseGroupMap('{"123456":"OPEN_A","654321":"OPEN_B"}')).toEqual({
      "123456": "OPEN_A",
      "654321": "OPEN_B",
    });
    expect(parseGroupMap('{"123456":""}')).toEqual({}); // 空值丢弃
    expect(parseGroupMap('{" 123 ":" OPEN "}')).toEqual({ "123": "OPEN" }); // trim
    expect(parseGroupMap("not json")).toEqual({});
    expect(parseGroupMap("[]")).toEqual({});
    expect(parseGroupMap(undefined)).toEqual({});
    expect(parseGroupMap("")).toEqual({});
  });

  it("resolveGroupOpenId：映射命中 → 用映射值", () => {
    expect(resolveGroupOpenId("123456", { "123456": "OPEN_A" })).toBe("OPEN_A");
    // 即使是 openid 形态，映射命中优先
    expect(resolveGroupOpenId("ABC123", { ABC123: "OPEN_X" })).toBe("OPEN_X");
  });

  it("resolveGroupOpenId：未命中且是纯数字群号 → null（不猜）", () => {
    expect(resolveGroupOpenId("123456", {})).toBeNull();
    expect(resolveGroupOpenId("987654321012", { "123456": "OPEN_A" })).toBeNull();
  });

  it("resolveGroupOpenId：openid 形态直传（非纯数字 / 超长）", () => {
    expect(resolveGroupOpenId("3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A", {})).toBe("3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A");
    expect(resolveGroupOpenId("group-abc", {})).toBe("group-abc");
    expect(resolveGroupOpenId("12345678901234567890", {})).toBe("12345678901234567890"); // 20 位纯数字按 openid
    expect(resolveGroupOpenId("", {})).toBeNull();
  });

  it("端到端：resolveGroupOpenId 的结果用于 groupMembersUrl", () => {
    const openId = resolveGroupOpenId("123456", { "123456": "OPEN_A" })!;
    expect(groupMembersUrl(openId)).toBe("https://api.bot.qq.com/v2/groups/OPEN_A/members");
  });
});

describe("群成员列表（官方 /v2/groups/{group_openid}/members）", () => {
  it("URL：cursor 空串不拼查询；非空编码", () => {
    expect(groupMembersUrl("G1")).toBe("https://api.bot.qq.com/v2/groups/G1/members");
    expect(groupMembersUrl("G1", "abc")).toBe("https://api.bot.qq.com/v2/groups/G1/members?cursor=abc");
    expect(groupMembersUrl("a/b", "x y")).toContain("/v2/groups/a%2Fb/members?cursor=x%20y");
  });

  it("解析 members[] / next_cursor；缺 member_openid 丢弃", () => {
    const r = parseGroupMembersResponse({
      members: [
        { member_openid: "M1", username: "甲", member_role: "owner", bot: false },
        { member_openid: "M2" },
        { username: "无openid" },
      ],
      next_cursor: "next-1",
    });
    expect(r.members).toEqual([
      { id: "M1", name: "甲", role: "owner", bot: false },
      { id: "M2" },
    ]);
    expect(r.nextCursor).toBe("next-1");
  });

  it("异常响应 → 空列表 + 空游标（不抛）", () => {
    expect(parseGroupMembersResponse(null)).toEqual({ members: [], nextCursor: "" });
    expect(parseGroupMembersResponse({ members: "bad" })).toEqual({ members: [], nextCursor: "" });
  });
});

describe("富媒体（官方 /v2/{users|groups}/{openid}/files + msg_type=7）", () => {
  it("上传 URL 按单聊/群聊隔离", () => {
    expect(uploadMediaUrl({ kind: "private", id: "U1" })).toBe("https://api.bot.qq.com/v2/users/U1/files");
    expect(uploadMediaUrl({ kind: "group", id: "G1" })).toBe("https://api.bot.qq.com/v2/groups/G1/files");
  });

  it("file_type 枚举与二进制上传 body", () => {
    expect(QQBOT_FILE_TYPE).toEqual({ image: 1, video: 2, voice: 3, file: 4 });
    expect(uploadMediaByBinaryBody("a.png", 1, "base64data")).toEqual({
      file_type: 1,
      file_name: "a.png",
      file_data: "base64data",
    });
  });

  it("解析上传响应：file_info + ttl；缺 file_info 抛错", () => {
    expect(parseUploadResponse({ file_info: "FI", ttl: 300 })).toEqual({ fileInfo: "FI", ttlSec: 300 });
    expect(parseUploadResponse({ file_info: "FI", ttl: "bad" }).ttlSec).toBe(0);
    expect(() => parseUploadResponse({ message: "上传失败" })).toThrow(/上传失败/);
  });

  it("发送 body：msg_type=7 + media.file_info", () => {
    expect(sendMediaBody("FI")).toEqual({ msg_type: 7, media: { file_info: "FI" } });
  });
});

describe("入站附件投影（只透传元数据，不下载）", () => {
  it("attachments[] → {url, contentType, filename}；缺 url 丢弃", () => {
    const list = parseAttachments([
      { url: "https://cdn/x.png", content_type: "image/png", filename: "x.png" },
      { url: "https://cdn/y.silk", content_type: "voice/silk" },
      { filename: "无url" },
      null,
    ]);
    expect(list).toEqual([
      { url: "https://cdn/x.png", contentType: "image/png", kind: "image/png", filename: "x.png" },
      { url: "https://cdn/y.silk", contentType: "voice/silk", kind: "voice/silk" },
    ]);
    expect(parseAttachments(undefined)).toEqual([]);
  });

  it("parseGatewayEvent 带附件与 messageId", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: {
        id: "msg-1",
        content: "看这张图",
        author: { user_openid: "U1" },
        attachments: [{ url: "https://cdn/a.png", content_type: "image/png", filename: "a.png" }],
      },
    })!;
    expect(frame.messageId).toBe("msg-1");
    expect(frame.attachments).toEqual([
      { url: "https://cdn/a.png", contentType: "image/png", kind: "image/png", filename: "a.png" },
    ]);
    // 无附件 → 字段省略（老帧形状不变）
    const plain = parseGatewayEvent({ op: 0, t: "C2C_MESSAGE_CREATE", d: { content: "x", author: { user_openid: "U" } } })!;
    expect(plain.attachments).toBeUndefined();
    expect(plain.messageId).toBeUndefined();
  });
});

describe("Markdown（msg_type=2）", () => {
  it("body 是 markdown.content", () => {
    expect(sendMarkdownBody("# 标题")).toEqual({ msg_type: 2, markdown: { content: "# 标题" } });
  });
});

describe("按钮 / 内联键盘", () => {
  it("buildKeyboard：action.type=2 + permission + unsupport_tips 必填", () => {
    const kb = buildKeyboard([{ id: "1", label: "新建", data: "/new", style: 1 }]);
    expect(kb.content.rows).toHaveLength(1);
    const btn = kb.content.rows[0]!.buttons[0]!;
    expect(btn).toMatchObject({
      id: "1",
      render_data: { label: "新建", visited_label: "新建", style: 1 },
      action: { type: 2, permission: { type: 2 }, data: "/new" },
    });
    expect(typeof btn["action"]).toBe("object");
    expect((btn["action"] as Record<string, unknown>)["unsupport_tips"]).toBeTypeOf("string");
  });

  it("sendWithButtonsBody：纯文本或 markdown 挂 keyboard", () => {
    const text = sendWithButtonsBody("选一个", [{ id: "a", label: "A", data: "/a" }]);
    expect(text).toMatchObject({ msg_type: 0, content: "选一个" });
    expect(text["keyboard"]).toBeTruthy();

    const md = sendWithButtonsBody("# 标题", [{ id: "a", label: "A", data: "/a" }], { markdown: true });
    expect(md).toMatchObject({ msg_type: 2, markdown: { content: "# 标题" } });
    expect(md["keyboard"]).toBeTruthy();
  });

  it("visitedLabel / unsupportTips 可覆盖", () => {
    const kb = buildKeyboard([{ id: "1", label: "L", data: "/d", visitedLabel: "已点", unsupportTips: "升级" }]);
    const btn = kb.content.rows[0]!.buttons[0]!;
    expect((btn["render_data"] as Record<string, unknown>)["visited_label"]).toBe("已点");
    expect((btn["action"] as Record<string, unknown>)["unsupport_tips"]).toBe("升级");
  });
});

describe("交互事件 INTERACTION_CREATE", () => {
  it("群交互 → {id,data,userId,targetId,messageType}", () => {
    const r = parseInteractionEvent({
      op: 0,
      t: "INTERACTION_CREATE",
      d: {
        id: "int-1",
        chat_type: "group",
        group_openid: "G1",
        user_openid: "U1",
        data: { resolved: { button_data: "/new" } },
      },
    })!;
    expect(r).toEqual({ id: "int-1", data: "/new", userId: "U1", targetId: "G1", messageType: "group" });
  });

  it("单聊交互 + button_id 兜底；非交互事件 → null", () => {
    const r = parseInteractionEvent({
      op: 0,
      t: "INTERACTION_CREATE",
      d: { id: "i2", chat_type: "c2c", user_openid: "U2", data: { resolved: { button_id: "btn-1" } } },
    })!;
    expect(r.messageType).toBe("private");
    expect(r.targetId).toBe("U2");
    expect(r.data).toBe("btn-1");

    expect(parseInteractionEvent({ op: 0, t: "READY", d: {} })).toBeNull();
    expect(parseInteractionEvent({ op: 0, t: "INTERACTION_CREATE", d: {} })).toBeNull(); // 缺 id
    expect(parseInteractionEvent(null)).toBeNull();
  });
});

describe("图文卡片（msg_type=8）与撤回", () => {
  it("sendCardBody：image_text + 可选字段", () => {
    expect(sendCardBody({ title: "标题", content: "正文" })).toEqual({
      msg_type: 8,
      card: { type: "image_text", title: "标题", content: "正文" },
    });
    const full = sendCardBody({ title: "T", content: "C", image: "https://i", link: "https://l", subtitle: "S" });
    expect(full.card).toMatchObject({ type: "image_text", title: "T", content: "C", image: "https://i", link: "https://l", subtitle: "S" });
  });

  it("recallUrl：DELETE 路径 + hidetip", () => {
    expect(recallUrl({ kind: "private", id: "U1" }, "m1")).toBe(
      "https://api.bot.qq.com/v2/users/U1/messages/m1?hidetip=false",
    );
    expect(recallUrl({ kind: "group", id: "G1" }, "m2", true)).toBe(
      "https://api.bot.qq.com/v2/groups/G1/messages/m2?hidetip=true",
    );
  });

  it("parseSentMessageId：成功帧 id / 缺失 undefined", () => {
    expect(parseSentMessageId({ id: "m1", timestamp: 1 })).toBe("m1");
    expect(parseSentMessageId({})).toBeUndefined();
    expect(parseSentMessageId(null)).toBeUndefined();
  });
});
