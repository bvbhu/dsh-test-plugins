/**
 * QQ 官方机器人协议纯函数单测（用户 m11099/m11110 定案，2026-12-01）。
 *
 * 钉住：intents 位值（两类消息事件同属 1<<25，官方文档核实）、Identify/心跳帧形状、
 * 下行事件 → AsOneBotFrame 映射（含 openid 兜底）、发送 URL/body、错误码校验、
 * access_token 响应规范化。全部纯函数，不发网络。
 */
import { describe, expect, it } from "vitest";

import {
  buildGatewayMenu,
  buildHeartbeat,
  buildIdentify,
  buildKeyboard,
  menuBody,
  menuUrl,
  parseAccessTokenResponse,
  parseGatewayEvent,
  parseMessageIdx,
  parseQuoted,
  parseQuotedText,
  parseQuotedUserId,
  parseSceneExt,
  parseSendResponse,
  QQBOT_INTENTS,
  QQBOT_MENU_MAX_ITEMS,
  QQBOT_MENU_NAME_MAX,
  QQBOT_SUBSCRIBE_INTENTS,
  panelTextWidth,
  resolveFaceTags,
  sendBody,
  sendCardBody,
  sendMarkdownBody,
  sendMediaBody,
  sendWithButtonsBody,
  sendUrl,
  withReplyFields,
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

// ---------------------------------------------------------------------------
// 被动回复字段（用户 2026-12-17 定案：除通知推送外的回复都走被动回复）。
// QQ 官方 v2 各消息类型 body 都支持顶层 msg_id/msg_seq；群聊主动无权限（40034105），
// 富媒体/Markdown/卡片必须带 msg_id 才发得进群。
// ---------------------------------------------------------------------------
describe("withReplyFields / 各 body 的 reply 参数", () => {
  it("sendMediaBody 带 reply → msg_type=7 + media.file_info + msg_id/msg_seq", () => {
    expect(sendMediaBody("fi-1", { msgId: "MSG-1", seq: 2 })).toEqual({
      msg_type: 7,
      media: { file_info: "fi-1" },
      msg_id: "MSG-1",
      msg_seq: 2,
    });
  });

  it("不带 reply → 形状与旧版逐字一致（主动消息）", () => {
    expect(sendMediaBody("fi-1")).toEqual({ msg_type: 7, media: { file_info: "fi-1" } });
    expect(sendMarkdownBody("# 标题")).toEqual({ msg_type: 2, markdown: { content: "# 标题" } });
    expect(sendWithButtonsBody("hi", [{ id: "b1", label: "点我", data: "d" }])).toEqual({
      msg_type: 0,
      content: "hi",
      keyboard: { content: { rows: [ { buttons: [expect.objectContaining({ id: "b1" })] } ] } },
    });
  });

  it("sendMarkdownBody / sendWithButtonsBody / sendCardBody 带 reply → 合入 msg_id/msg_seq", () => {
    expect(sendMarkdownBody("md", { msgId: "M", seq: 3 })).toMatchObject({ msg_id: "M", msg_seq: 3 });
    expect(
      sendWithButtonsBody("hi", [{ id: "b", label: "x", data: "y" }], { reply: { msgId: "M", seq: 1 } }),
    ).toMatchObject({ msg_id: "M", msg_seq: 1 });
    expect(sendCardBody({ title: "t", content: "c" }, { msgId: "M", seq: 4 })).toMatchObject({
      msg_type: 8,
      msg_id: "M",
      msg_seq: 4,
    });
  });

  it("withReplyFields：空 reply / 空 msgId 原样返回（不塞空字段）", () => {
    expect(withReplyFields({ a: 1 })).toEqual({ a: 1 });
    expect(withReplyFields({ a: 1 }, null)).toEqual({ a: 1 });
    expect(withReplyFields({ a: 1 }, { msgId: "" })).toEqual({ a: 1 });
    expect(withReplyFields({ a: 1 }, { msgId: "M" })).toEqual({ a: 1, msg_id: "M", msg_seq: undefined });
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

describe("resolveFaceTags（task-56 A 方案，规则照抄 @zaofan/dsh-qqbot@1.13.45）", () => {
  it("ext base64 JSON 的 text 非空 → 【表情: {text}】", () => {
    const ext = Buffer.from(JSON.stringify({ text: "可爱捏" })).toString("base64");
    expect(
      resolveFaceTags(`<faceType=3,faceId="0",ext="${ext}">`),
    ).toBe("【表情: 可爱捏】");
  });

  it("faceType=6（图片贴纸）且 ext 无 text → 【图片表情】，绝不查经典表（faceId=0 不得错成微笑）", () => {
    expect(resolveFaceTags(`<faceType=6,faceId="0",ext="">`)).toBe("【图片表情】");
    expect(resolveFaceTags(`<faceType=6,faceId="0">`)).toBe("【图片表情】");
  });

  it("faceType=6 但 ext 有 text → 以 text 为准", () => {
    const ext = Buffer.from(JSON.stringify({ text: "胖三斤" })).toString("base64");
    expect(resolveFaceTags(`<faceType=6,faceId="0",ext="${ext}">`)).toBe("【表情: 胖三斤】");
  });

  it("经典表情 faceId 查表 → 【表情: {名}】", () => {
    expect(resolveFaceTags(`<faceType=0,faceId="0",ext="">`)).toBe("【表情: 微笑】");
    expect(resolveFaceTags(`<faceType=0,faceId="66",ext="">`)).toBe("【表情: 爱心】");
  });

  it("经典表外的 faceId → 【表情: id{n}】；无 faceId → 【表情】", () => {
    expect(resolveFaceTags(`<faceType=0,faceId="999",ext="">`)).toBe("【表情: id999】");
    expect(resolveFaceTags(`<faceType=0,ext="">`)).toBe("【表情】");
  });

  it("老格式 [<face,id=N/>] 同样文本化", () => {
    expect(resolveFaceTags("[<face,id=0/>]")).toBe("【表情: 微笑】");
    expect(resolveFaceTags("[<face,id=66/>]")).toBe("【表情: 爱心】");
    expect(resolveFaceTags("[<face,id=999/>]")).toBe("【表情】");
  });

  it("混合正文与多标签", () => {
    expect(
      resolveFaceTags(`你好<faceType=0,faceId="0",ext="">，再看<faceType=0,faceId="1",ext="">`),
    ).toBe("你好【表情: 微笑】，再看【表情: 撇嘴】");
  });

  it("无标签原文不动；ext 不可解走兜底", () => {
    expect(resolveFaceTags("普通文字")).toBe("普通文字");
    expect(resolveFaceTags(`<faceType=0,faceId="0",ext="!!!not-base64-json!!!">`)).toBe(
      "【表情: 微笑】",
    );
  });
});

describe("parseGatewayEvent：表情标签文本化 + 脱敏取证日志", () => {
  it("content 里的标签被文本化，segments 与 text 一致", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: `贴纸<faceType=6,faceId="0",ext="">来了`, author: { user_openid: "U1" } },
    })!;
    expect(frame.text).toBe("贴纸【图片表情】来了");
    expect(frame.segments).toEqual([{ type: "text", data: { text: "贴纸【图片表情】来了" } }]);
  });

  it("取证日志：含标签时打一条，只含事件类型/前 120 字/附件信息，绝不含 url 与 openid", () => {
    const lines: string[] = [];
    parseGatewayEvent(
      {
        op: 0,
        t: "C2C_MESSAGE_CREATE",
        d: {
          content: `贴纸<faceType=6,faceId="0",ext="">`,
          author: { user_openid: "SECRET-OPENID" },
          attachments: [
            {
              filename: "sticker.png",
              content_type: "image/png",
              url: "https://url.cn/image.png?rkey=SECRET-RKEY",
            },
          ],
        },
      },
      { logger: { info: (s) => lines.push(s) } },
    );
    expect(lines).toHaveLength(1);
    const line = lines[0]!;
    expect(line).toContain("C2C_MESSAGE_CREATE");
    expect(line).toContain("贴纸<faceType=6");
    expect(line).toContain("附件=1");
    expect(line).toContain("image/png(sticker.png)");
    expect(line).not.toContain("rkey");
    expect(line).not.toContain("SECRET-OPENID");
    expect(line).not.toContain("url.cn");
  });

  it("无标签不打取证日志；无 logger 也不炸", () => {
    const lines: string[] = [];
    parseGatewayEvent(
      { op: 0, t: "C2C_MESSAGE_CREATE", d: { content: "普通", author: { user_openid: "U" } } },
      { logger: { info: (s) => lines.push(s) } },
    );
    expect(lines).toHaveLength(0);
    expect(
      parseGatewayEvent(
        { op: 0, t: "C2C_MESSAGE_CREATE", d: { content: "普通", author: { user_openid: "U" } } },
      ),
    ).not.toBeNull();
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

// ---------------------------------------------------------------------------
// 引用消息解析（task-66，用户 2026-12-03 21:59 定案 B 方案）。
// 真实 payload 形状尚未真机验证 → 三种形态都要兜；取不到返回空、绝不抛。
// ---------------------------------------------------------------------------
describe("parseQuoted：引用消息解析（task-66）", () => {
  it("形态 (a)：103 条目的嵌套 msg_elements 里带正文", () => {
    const d = {
      content: "#总结",
      msg_elements: [
        {
          msg_idx: "1",
          message_type: 103,
          msg_elements: [{ msg_idx: "0", message_type: 0, content: "✅ 会话完成：as-one：asone9" }],
        },
        { msg_idx: "2", message_type: 0, content: "#总结" },
      ],
    };
    expect(parseQuoted(d)).toEqual({ quoted: true, text: "✅ 会话完成：as-one：asone9", userId: "" });
    expect(parseQuotedText(d)).toBe("✅ 会话完成：as-one：asone9");
  });

  it("形态 (b)：103 条目自身带 content（嵌套缺失时）", () => {
    const d = {
      msg_elements: [{ message_type: 103, content: "被引用的正文" }],
    };
    expect(parseQuotedText(d)).toBe("被引用的正文");
  });

  it("形态 (a) 优先于 (b)：两者都有时取嵌套正文", () => {
    const d = {
      msg_elements: [
        {
          message_type: 103,
          content: "103 自带（不该用）",
          msg_elements: [{ message_type: 0, content: "嵌套正文" }],
        },
      ],
    };
    expect(parseQuotedText(d)).toBe("嵌套正文");
  });

  it("嵌套里多段 text 按顺序拼接；非文本类型跳过", () => {
    const d = {
      msg_elements: [
        {
          message_type: 103,
          msg_elements: [
            { message_type: 0, content: "甲" },
            { message_type: 3, content: "ARK 不该进" },
            { message_type: 0, content: "乙" },
          ],
        },
      ],
    };
    expect(parseQuotedText(d)).toBe("甲乙");
  });

  it("message_type 是字符串（'103' / '0'）同样识别", () => {
    const d = {
      msg_elements: [
        { message_type: "103", msg_elements: [{ message_type: "0", content: "字符串类型正文" }] },
      ],
    };
    expect(parseQuotedText(d)).toBe("字符串类型正文");
  });

  it("元素缺 message_type 但 content 是字符串 → 当正文（官方字段可能省略）", () => {
    const d = { msg_elements: [{ message_type: 103, msg_elements: [{ content: "无类型字段" }] }] };
    expect(parseQuotedText(d)).toBe("无类型字段");
  });

  it("引用了但读不到正文 → quoted=true 且 text 为空（不能当没引用）", () => {
    const d = { msg_elements: [{ message_type: 103, msg_idx: "9" }] };
    expect(parseQuoted(d)).toEqual({ quoted: true, text: "", userId: "" });
  });

  it("形态 (c)：顶层 msg_elements 就是正文，且 message_scene.ext 带 ref_msg_idx", () => {
    const d = {
      msg_elements: [{ message_type: 0, content: "✅ 会话完成：as-one：asone9" }],
      message_scene: { ext: "msg_idx=1&ref_msg_idx=2&auth_token=xxx" },
    };
    expect(parseQuotedText(d)).toBe("✅ 会话完成：as-one：asone9");
  });

  it("没有 ref_msg_idx 时绝不把本条消息当引用内容（防误判）", () => {
    const d = {
      msg_elements: [{ message_type: 0, content: "用户本条消息" }],
      message_scene: { ext: "msg_idx=1&auth_token=xxx" },
    };
    expect(parseQuoted(d)).toEqual({ quoted: false, text: "", userId: "" });
  });

  it("非引用消息 / 无 msg_elements → quoted=false、空串", () => {
    expect(parseQuoted({ content: "普通消息" })).toEqual({ quoted: false, text: "", userId: "" });
    expect(parseQuoted({ msg_elements: [] })).toEqual({ quoted: false, text: "", userId: "" });
    expect(parseQuoted({ msg_elements: [{ message_type: 0, content: "只有自己" }] })).toEqual({
      quoted: false,
      text: "",
      userId: "",
    });
  });

  it("脏数据不抛：非对象 / 元素是 null / ext 编码坏掉", () => {
    expect(parseQuotedText(null)).toBe("");
    expect(parseQuotedText("bad")).toBe("");
    expect(parseQuotedText({ msg_elements: [null, 42, "x"] })).toBe("");
    expect(
      parseQuotedText({
        msg_elements: [{ message_type: 0, content: "正文" }],
        message_scene: { ext: "%E0%A4%A&ref_msg_idx=2" },
      }),
    ).toBe("正文");
  });

  it("quotedUserId：作者在 103 条目里才填，拿不到留空（不编）", () => {
    expect(
      parseQuotedUserId({
        msg_elements: [
          { message_type: 103, author: { user_openid: "QUOTED-U" }, msg_elements: [{ message_type: 0, content: "x" }] },
        ],
      }),
    ).toBe("QUOTED-U");
    expect(parseQuotedUserId({ msg_elements: [{ message_type: 103, content: "x" }] })).toBe("");
  });
});

describe("parseGatewayEvent：引用字段落到 AsOneBotFrame（task-66）", () => {
  it("C2C 引用通知 → extras 带 quotedText（值 = 被引用正文）", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: {
        id: "m1",
        content: "#总结",
        author: { user_openid: "U1" },
        msg_elements: [
          { message_type: 103, msg_elements: [{ message_type: 0, content: "✅ 会话完成：as-one：asone9" }] },
        ],
      },
    })!;
    expect(frame.text).toBe("#总结");
    expect(frame.quotedText).toBe("✅ 会话完成：as-one：asone9");
  });

  it("群@ 引用同样带 quotedText", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: {
        content: "#总结",
        group_openid: "G1",
        author: { member_openid: "M1" },
        msg_elements: [{ message_type: 103, content: "群里的被引用正文" }],
      },
    })!;
    expect(frame.quotedText).toBe("群里的被引用正文");
  });

  it("引用了但没读到正文 → quotedText 是**空串字段**（区分「没读到」与「没引用」）", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "#总结", author: { user_openid: "U1" }, msg_elements: [{ message_type: 103 }] },
    })!;
    expect("quotedText" in frame).toBe(true);
    expect(frame.quotedText).toBe("");
  });

  it("没引用 → 帧上不出现 quotedText 字段（老行为不变）", () => {
    const frame = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "#总结", author: { user_openid: "U1" } },
    })!;
    expect("quotedText" in frame).toBe(false);
    expect("quotedUserId" in frame).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// 自定义菜单 switch 回传解析（task-102 F 项，用户 m25000 定案）。
// 官方语义：切换后 QQ 发消息，message_scene.ext 带 `notify=1`；关闭不携带。
// ---------------------------------------------------------------------------
describe("parseSceneExt：message_scene.ext → 开关投影（task-102）", () => {
  it("ext 带 notify=1 → notify=true，switches=[notify]，是开关事件", () => {
    const r = parseSceneExt({ ext: "msg_idx=1&notify=1&auth_token=x" });
    expect(r).toEqual({ notify: true, switches: ["notify"], isSwitchEvent: true });
  });

  it("ext 不带 notify → notify=false，且**不是**开关事件（不能当成用户关了通知）", () => {
    // 关键语义：官方只在「开启」时携带该键。所以「没有这个键」在普通消息里
    // 不能解读为「用户关闭了通知」，只有 switches 存在时才进入开关处理。
    const r = parseSceneExt({ ext: "msg_idx=1&ref_msg_idx=2" });
    expect(r).toEqual({ notify: false, switches: [], isSwitchEvent: false });
  });

  it("ext 含多个开关 → switches 只收白名单内的（平台键 msg_idx 不算）", () => {
    // 关键：ext 里还混着 msg_idx/auth_token 等平台键，不能一律当开关。
    const r = parseSceneExt({ ext: "notify=1&msg_idx=1&other=1&third=0" });
    expect(r.switches).toEqual(["notify"]);
    expect(r.notify).toBe(true);
  });

  it("URL 编码的 ext 会被解码后再解析", () => {
    expect(parseSceneExt({ ext: "notify%3D1%26msg_idx%3D2" }).notify).toBe(true);
  });

  it("非法/缺失 ext 不抛，返回空投影", () => {
    expect(parseSceneExt(undefined)).toEqual({ notify: false, switches: [], isSwitchEvent: false });
    expect(parseSceneExt({})).toEqual({ notify: false, switches: [], isSwitchEvent: false });
    expect(parseSceneExt({ ext: "" })).toEqual({ notify: false, switches: [], isSwitchEvent: false });
    expect(parseSceneExt({ ext: "%%%%" }).notify).toBe(false);
    expect(parseSceneExt("bad")).toEqual({ notify: false, switches: [], isSwitchEvent: false });
  });

  it("值不是 1（=true / =0 / 空）不算开启", () => {
    expect(parseSceneExt({ ext: "notify=true" }).notify).toBe(false);
    expect(parseSceneExt({ ext: "notify=0" }).notify).toBe(false);
    expect(parseSceneExt({ ext: "notify=" }).notify).toBe(false);
  });

  it("parseGatewayEvent：开关事件的帧上带 switches + notify；普通消息不带这两个字段", () => {
    const on = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "", author: { user_openid: "U1" }, message_scene: { ext: "notify=1" } },
    })!;
    expect(on.switches).toEqual(["notify"]);
    expect(on.notify).toBe(true);

    const plain = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "普通消息", author: { user_openid: "U1" } },
    })!;
    expect("switches" in plain).toBe(false);
    expect("notify" in plain).toBe(false);
  });

  // 2026-12-05 修「能开不能关」：官方文档（PUT /v2/menu 的 Switch 表）写明
  // 「用户切换开关状态后会发送一条消息」，打开带 `switch_id=1`、**关闭不携带**。
  // 所以关闭也是一条消息，只是正文为空（QQ 客户端不允许发空消息）且 ext 里没那个键。
  // 原实现只认 ext 里的键，把关闭动作当普通消息丢了 → 点了没回执、关不掉。
  it("parseGatewayEvent：关闭开关（空正文 + 无附件 + 单聊 + ext 无开关键）也识别为开关事件", () => {
    const off = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: { content: "", author: { user_openid: "U1" }, message_scene: { ext: "msg_idx=7" } },
    })!;
    // 关键：帧上必须带 switches（空数组）+ notify=false，调用方据此进开关处理分支。
    expect(off.switches).toEqual([]);
    expect(off.notify).toBe(false);
  });

  it("parseGatewayEvent：空正文但有附件 → 不是开关关闭（纯图片消息）", () => {
    const img = parseGatewayEvent({
      op: 0,
      t: "C2C_MESSAGE_CREATE",
      d: {
        content: "",
        author: { user_openid: "U1" },
        attachments: [{ url: "https://cdn/a.png", content_type: "image/png", filename: "a.png" }],
      },
    })!;
    expect("switches" in img).toBe(false);
  });

  it("parseGatewayEvent：群聊空正文不当作开关关闭（群不参与通知推送）", () => {
    const grp = parseGatewayEvent({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      d: { content: "", author: { member_openid: "M1" }, group_openid: "G1" },
    })!;
    expect("switches" in grp).toBe(false);
  });
});

// ---------------------------------------------------------------------------
// parseMessageIdx：出站引用块 `message_reference.message_id` 的取值来源。
//
// 官方 MessageReference 说明原文：「被引用消息 ID，例如 REFIDX_xxxxxx；
// 非机器人发的消息，从消息事件的 MessageScene 的 ext 数组，msg_idx 字段中获取；
// 机器人自己发的消息，从发消息请求响应 ext_info.ref_idx 获取」。
// 出处：https://bot.qq.com/wiki/develop/api-v2/server-inter/message/send-receive/rich-media.html
// ---------------------------------------------------------------------------
describe("parseMessageIdx：引用块目标 msg_idx（官方 message_reference）", () => {
  it("官方数组形态：ext 数组里的 msg_idx 项", () => {
    expect(parseMessageIdx({ ext: ["msg_idx=REFIDX_abc123==", "auth_token=x"] })).toBe("REFIDX_abc123==");
  });

  it("字符串形态也认（本插件早期只见过这种）", () => {
    expect(parseMessageIdx({ ext: "msg_idx=REFIDX_abc123==&auth_token=x" })).toBe("REFIDX_abc123==");
  });

  it("URL 编码的值会被解码（%3D%3D → ==）", () => {
    expect(parseMessageIdx({ ext: "msg_idx=REFIDX_abc%3D%3D" })).toBe("REFIDX_abc==");
  });

  it("没有 msg_idx / ext 缺失 / 形态不认识 → undefined（调用方降级，不带引用块）", () => {
    expect(parseMessageIdx({ ext: ["auth_token=x"] })).toBeUndefined();
    expect(parseMessageIdx({ ext: "ref_msg_idx=2" })).toBeUndefined();
    expect(parseMessageIdx({})).toBeUndefined();
    expect(parseMessageIdx(undefined)).toBeUndefined();
    expect(parseMessageIdx("bad")).toBeUndefined();
  });

  it("msg_idx 值为空串时不当成有效引用目标", () => {
    expect(parseMessageIdx({ ext: "msg_idx=" })).toBeUndefined();
  });
});

// ---------------------------------------------------------------------------
// 自定义菜单 `PUT /v2/menu`（task-102 G 项，用户 m25000 定案）。
// ---------------------------------------------------------------------------
describe("自定义菜单（task-102）：URL / body / 固定三条", () => {
  it("menuUrl 是 PUT /v2/menu", () => {
    expect(menuUrl()).toBe("https://api.bot.qq.com/v2/menu");
  });

  it("固定三条：会话列表 / 总结 / 接收通知(switch)", () => {
    const items = buildGatewayMenu();
    expect(items).toHaveLength(3);
    expect(items.map((i) => i.type)).toEqual(["send_message", "send_message", "switch"]);
    expect(items.map((i) => i.name)).toEqual(["会话列表", "总结", "接收通知"]);
    // send_message 的 data 是点击后填进输入框的指令文本。
    expect(items[0]!.data).toBe("/列表");
    expect(items[1]!.data).toBe("/总结");
    expect(items[2]!.switch).toEqual({ switch_id: "notify", default: false });
  });

  it("菜单项名字显示宽度 ≤10（中文算 2），不会撞 40030013/40030020", () => {
    for (const item of buildGatewayMenu()) {
      expect(panelTextWidth(item.name)).toBeLessThanOrEqual(QQBOT_MENU_NAME_MAX);
    }
  });

  it("menuBody：switch 与 send_message 按 type 二选一，不发多余字段", () => {
    const body = menuBody(buildGatewayMenu()) as {
      menu: { items: Array<Record<string, unknown>> };
    };
    expect(body.menu.items).toHaveLength(3);
    expect(body.menu.items[0]).toEqual({ type: "send_message", name: "会话列表", send_message: "/列表" });
    expect(body.menu.items[2]).toEqual({
      type: "switch",
      name: "接收通知",
      switch: { switch_id: "notify", default: false },
    });
  });

  it("menuBody：send_message 是**字符串**（用户 m27000 实测：发对象平台回 40011021）", () => {
    // 官方 MenuItem.send_message 类型 = string（官方示例 {"type":"send_message","name":"帮助","send_message":"/help"}）。
    // 我们之前发成 {content:"/list"} → 设置页报「自定义菜单写入失败 40011021 请求参数类型错误」。
    const body = menuBody(buildGatewayMenu()) as {
      menu: { items: Array<{ type: string; send_message?: unknown; switch?: unknown }> };
    };
    const send = body.menu.items.filter((i) => i.type === "send_message");
    expect(send).toHaveLength(2);
    for (const item of send) {
      expect(typeof item.send_message).toBe("string");
      expect(item.send_message).not.toBeNull();
    }
    expect(body.menu.items[0]!.send_message).toBe("/列表");
    expect(body.menu.items[1]!.send_message).toBe("/总结");
  });

  it("menuBody：switch 形状 = {switch_id:string, default:boolean}（钉住官方字段名）", () => {
    const body = menuBody(buildGatewayMenu()) as {
      menu: { items: Array<{ type: string; switch?: { switch_id?: unknown; default?: unknown } }> };
    };
    const sw = body.menu.items.find((i) => i.type === "switch")!;
    expect(Object.keys(sw.switch!).sort()).toEqual(["default", "switch_id"]);
    expect(typeof sw.switch!.switch_id).toBe("string");
    expect(typeof sw.switch!.default).toBe("boolean");
  });

  it("menuBody：超过 10 项会被截断（官方 40030013 上限）", () => {
    const many = Array.from({ length: 15 }, (_, i) => ({ type: "send_message" as const, name: `m${i}`, data: "/x" }));
    const body = menuBody(many) as { menu: { items: unknown[] } };
    expect(body.menu.items).toHaveLength(QQBOT_MENU_MAX_ITEMS);
  });

  it("menuBody：名字超宽按显示宽度截断（中文算 2）", () => {
    const body = menuBody([{ type: "send_message", name: "一二三四五六七八", data: "/x" }]) as {
      menu: { items: Array<{ name: string }> };
    };
    expect(panelTextWidth(body.menu.items[0]!.name)).toBeLessThanOrEqual(QQBOT_MENU_NAME_MAX);
  });
});

// ---------------------------------------------------------------------------
// 键盘分行（task-108，用户 m27000 定案：`/list` 一行一个会话）。
// ---------------------------------------------------------------------------
describe("buildKeyboard 分行（task-108）", () => {
  it("不给 row → 全部按钮仍在同一行（旧行为不变）", () => {
    const kb = buildKeyboard([
      { id: "a", label: "A", data: "/a" },
      { id: "b", label: "B", data: "/b" },
    ]);
    expect(kb.content.rows).toHaveLength(1);
    expect(kb.content.rows[0]!.buttons).toHaveLength(2);
  });

  it("给 row → 同号一行，行序 = row 号首次出现顺序", () => {
    const kb = buildKeyboard([
      { id: "s1", label: "总结", data: "/总结 s1", row: 0 },
      { id: "d1", label: "投递", data: "/投递 s1", row: 0 },
      { id: "s2", label: "总结", data: "/总结 s2", row: 1 },
      { id: "d2", label: "投递", data: "/投递 s2", row: 1 },
      { id: "next", label: "下一页", data: "/list 2", row: 2 },
    ]);
    expect(kb.content.rows).toHaveLength(3);
    expect(kb.content.rows[0]!.buttons.map((b) => b["id"])).toEqual(["s1", "d1"]);
    expect(kb.content.rows[1]!.buttons.map((b) => b["id"])).toEqual(["s2", "d2"]);
    expect(kb.content.rows[2]!.buttons.map((b) => b["id"])).toEqual(["next"]);
  });

  it("行序按首次出现顺序，而不是按 row 号大小（调用方乱给号也不乱序）", () => {
    const kb = buildKeyboard([
      { id: "b", label: "B", data: "/b", row: 7 },
      { id: "a", label: "A", data: "/a", row: 2 },
    ]);
    expect(kb.content.rows.map((r) => r.buttons.map((x) => x["id"]))).toEqual([["b"], ["a"]]);
  });

  it("行内按钮仍是官方 action.type=2 结构（label/render_data 不变）", () => {
    const kb = buildKeyboard([{ id: "s1", label: "总结", data: "/总结 s1", row: 0 }]);
    const btn = kb.content.rows[0]!.buttons[0]!;
    expect(btn["render_data"]).toMatchObject({ label: "总结", visited_label: "总结", style: 0 });
    expect(btn["action"]).toMatchObject({ type: 2, permission: { type: 2 }, data: "/总结 s1" });
  });
});
