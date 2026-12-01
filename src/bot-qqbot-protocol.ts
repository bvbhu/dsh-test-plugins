/**
 * QQ 官方机器人（QQ 开放平台）协议纯函数 —— 无 I/O，便于单测。
 *
 * 背景（用户 m11099/m11110 定案，2026-12-01）：SnowLuma（OneBot v11）彻底移除，
 * bot-channel 行只保留 QQ 官方机器人一种通道。官方平台限制（平台行为，不在代码
 * 里补偿）：群聊只有 @机器人 的消息才会送达（GROUP_AT_MESSAGE_CREATE），私聊
 * （C2C）全部送达 —— 群场景的唤醒词机制天然失效。
 *
 * 协议事实来源（逐条核对过官方文档，注释记录出处，避免凭记忆写错）：
 * - 事件订阅 Intents：<https://bot.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html>
 *   `GROUP_AND_C2C_EVENT (1 << 25)` 同时覆盖 `C2C_MESSAGE_CREATE` 与
 *   `GROUP_AT_MESSAGE_CREATE`（`INTERACTION` 才是 1<<26）。任务文档原稿把
 *   群@写成 1<<26 是记错了，这里以官方文档为准。
 * - 网关鉴权：同页「登录鉴权获得 Session」——Identify 是 `op: 2`，`shard` 是
 *   `[0, 1]` 两元数组，`token` 形如 `QQBot {AccessToken}`（先用 AppID +
 *   ClientSecret 调 `getAppAccessToken` 换 access_token，TTL 7200s）。
 * - 下行消息发包结构：`{id, op, d, s, t}`；`s` 是心跳要回带的序号，`t` 是事件名。
 */
import type { AsOneBotFrame, BotTarget } from "./bot-channel-service.js";

/** 官方机器人网关地址（频道/群机器人的 sgroup 网关）。 */
export const QQBOT_GATEWAY_URL = "wss://api.sgroup.qq.com/websocket";
/** 获取 access_token 的地址（AppID + ClientSecret → access_token，TTL 7200s）。 */
export const QQBOT_ACCESS_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
/** 发送消息的 HTTP API 根（官方 2026-08-10 统一为 api.bot.qq.com）。 */
export const QQBOT_API_BASE = "https://api.bot.qq.com";
/** READY 未给心跳间隔时的缺省值 41s（官方示例 45s；41s 是 botpy 缺省）。 */
export const QQBOT_DEFAULT_HEARTBEAT_MS = 41_000;

/**
 * 事件订阅 intents（官方文档：GROUP_AND_C2C_EVENT 1<<25 覆盖两类消息事件；
 * INTERACTION 1<<26 覆盖按钮交互 INTERACTION_CREATE）。
 */
export const QQBOT_INTENTS = {
  /** 用户单聊发消息给机器人（官方文档 GROUP_AND_C2C_EVENT 位）。 */
  C2C_MESSAGE_CREATE: 1 << 25,
  /** 用户在群里 @机器人（与单聊同属 GROUP_AND_C2C_EVENT，官方文档同一位）。 */
  GROUP_AT_MESSAGE_CREATE: 1 << 25,
  /** 按钮/内联键盘交互（官方 INTERACTION 位，用户 2026-12-01 定案接入）。 */
  INTERACTION_CREATE: 1 << 26,
} as const;

/** 本行订阅的 intents（消息事件 + 按钮交互）。 */
export const QQBOT_SUBSCRIBE_INTENTS =
  QQBOT_INTENTS.C2C_MESSAGE_CREATE |
  QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE |
  QQBOT_INTENTS.INTERACTION_CREATE;

/** Identify 帧（op=2）：网关鉴权。 */
export interface QqbotIdentifyFrame {
  op: 2;
  d: {
    token: string;
    intents: number;
    shard: [number, number];
    properties: Record<string, string>;
  };
}

/** 心跳帧（op=1）：d = 最近一次下行 s（未收到过为 null）。 */
export interface QqbotHeartbeatFrame {
  op: 1;
  d: number | null;
}

/**
 * 组 Identify 帧：`token` = `QQBot {accessToken}`（官方文档要求先换 access_token，
 * 不是直接拼 appId:secret —— 后者会被网关 invalid session 拒绝）。
 */
export function buildIdentify(
  accessToken: string,
  intents: number = QQBOT_SUBSCRIBE_INTENTS,
): QqbotIdentifyFrame {
  return {
    op: 2,
    d: {
      token: `QQBot ${accessToken}`,
      intents,
      shard: [0, 1],
      properties: { $os: "linux", $browser: "as-one", $device: "as-one" },
    },
  };
}

/** 组心跳帧（首帧 seq 为空时 d 传 null，官方文档明示）。 */
export function buildHeartbeat(seq: number | null): QqbotHeartbeatFrame {
  return { op: 1, d: seq };
}

/** 取 payload.d.author 里的 openid（按给定优先字段顺序，逐级兜底）。 */
function authorOpenId(author: unknown, order: readonly string[]): string {
  if (!author || typeof author !== "object") return "";
  const a = author as Record<string, unknown>;
  for (const key of order) {
    const v = a[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return "";
}

/**
 * 把官方网关下行 payload 映射为下游统一帧 `AsOneBotFrame`；非消息事件返回 null。
 *
 * 覆盖：
 * - `C2C_MESSAGE_CREATE` → private 帧，targetId/userId = 用户 openid；
 * - `GROUP_AT_MESSAGE_CREATE` → group 帧，targetId = 群 openid、userId = 群成员 openid、atBot=true；
 * - 其余（READY / RESUMED / GUILD_* / INTERACTION_CREATE / 心跳回执等）→ null。
 *
 * 官方不给昵称/群名，只有 openid；`content` 已由平台处理（群@消息的 @前缀已剥）。
 */
export function parseGatewayEvent(payload: unknown): AsOneBotFrame | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.op !== 0 || typeof p.t !== "string") return null;
  const d = p.d !== null && typeof p.d === "object" ? (p.d as Record<string, unknown>) : null;
  if (!d) return null;
  const content = typeof d.content === "string" ? d.content : "";
  const segments: unknown[] = [{ type: "text", data: { text: content } }];
  // 能力拓展（用户 2026-12-01 定案）：附件只透传元数据（URL/MIME/文件名），不下载。
  const attachments = parseAttachments(d.attachments);
  const messageId = typeof d.id === "string" && d.id !== "" ? d.id : undefined;
  const extras = {
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(messageId !== undefined ? { messageId } : {}),
  };

  if (p.t === "C2C_MESSAGE_CREATE") {
    // 单聊：author.user_openid 是标准字段；兼容 author.id 兜底。
    const openId = authorOpenId(d.author, ["user_openid", "id"]);
    if (openId === "") return null;
    return {
      messageType: "private",
      targetId: openId,
      userId: openId,
      text: content,
      segments,
      atBot: false,
      raw: payload,
      ...extras,
    };
  }

  if (p.t === "GROUP_AT_MESSAGE_CREATE") {
    // 群@：group_openid 是群标识，author.member_openid 是发言人；兜底 id/user_openid。
    const groupId = typeof d.group_openid === "string" ? d.group_openid : "";
    const memberId = authorOpenId(d.author, ["member_openid", "id", "user_openid"]);
    if (groupId === "" || memberId === "") return null;
    return {
      messageType: "group",
      targetId: groupId,
      userId: memberId,
      text: content,
      segments,
      atBot: true,
      raw: payload,
      ...extras,
    };
  }

  return null;
}

/** 发送消息 URL：私聊走 /v2/users/{openid}/messages，群聊走 /v2/groups/{openid}/messages。 */
export function sendUrl(target: BotTarget): string {
  const kind = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${kind}/${encodeURIComponent(target.id)}/messages`;
}

/** 发送纯文本消息 body（msg_type=0 文本；先只做纯文本，与现状一致）。 */
export function sendBody(text: string): { msg_type: 0; content: string } {
  return { msg_type: 0, content: text };
}

/**
 * 校验发送响应：官方成功帧无错误码（返回 {id,timestamp}）；错误帧带
 * `errcode/errmsg` 或 `code/message`。任一错误码非 0 → 抛带错误信息的 Error。
 */
export function parseSendResponse(resp: unknown): void {
  if (!resp || typeof resp !== "object") return;
  const r = resp as Record<string, unknown>;
  const errcode = r.errcode ?? r.err_code;
  if (typeof errcode === "number" && errcode !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.errmsg ?? r.err_message ?? errcode)}`);
  }
  const code = r.code;
  if (typeof code === "number" && code !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.message ?? code)}`);
  }
}

/** getAppAccessToken 响应规范化：{access_token, expires_in}；失败抛错。 */
export function parseAccessTokenResponse(resp: unknown): { accessToken: string; expiresInSec: number } {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：access_token 响应为空");
  const r = resp as Record<string, unknown>;
  const token = typeof r.access_token === "string" ? r.access_token : "";
  if (token === "") {
    const detail = r.message ?? r.msg ?? r.code ?? "unknown";
    throw new Error(`QQ 官方机器人：access_token 获取失败（${String(detail)}）`);
  }
  const expires = Number(r.expires_in);
  return { accessToken: token, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 7200 };
}

// ---------------------------------------------------------------------------
// 能力拓展（用户 2026-12-01 定案，docs/qqbot-capabilities-impl-task.md）
// 官方文档出处逐条注明；全部纯函数，便于单测。
// ---------------------------------------------------------------------------

/**
 * 群成员列表 URL。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html>
 * `GET /v2/groups/{group_openid}/members?cursor=`，每次最多 30 条，`next_cursor` 空串=末页；
 * 命中无权限时上游回 errorCode 11253（白名单接口）—— 调用方降级为 null。
 */
export function groupMembersUrl(groupOpenId: string, cursor = ""): string {
  const q = cursor === "" ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return `${QQBOT_API_BASE}/v2/groups/${encodeURIComponent(groupOpenId)}/members${q}`;
}

/** 群成员（官方响应 members[] 的投影；官方只给 openid + 昵称）。 */
export interface QqbotGroupMember {
  id: string;
  name?: string;
  /** member / owner / admin（官方 member_role）。 */
  role?: string;
  /** 是否机器人。 */
  bot?: boolean;
}

/**
 * 群号 → group_openid 显式映射表（bot_setting `bot.channel.qqbot.groupMap`）。
 *
 * 为什么需要它（用户 2026-12-01 定案）：官方群成员接口按 **group_openid** 取，
 * 而签到通知目标里写的是 **QQ 群号**；官方群消息帧又只给 group_openid、不给群号，
 * 无法自动反推。所以由用户显式配置 `{"<QQ群号>":"<group_openid>"}`。
 *
 * 解析顺序（`resolveGroupOpenId`）：
 * 1. 映射表命中 → 用映射值；
 * 2. 入参本身像 openid（非纯数字 / 长度明显超过群号）→ 直传；
 * 3. 都不满足 → null（调用方 warn 一次并提示去配置映射，**不猜**）。
 */
export function parseGroupMap(raw: string | undefined | null): Record<string, string> {
  const text = String(raw ?? "").trim();
  if (text === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = String(k).trim();
    const value = typeof v === "string" ? v.trim() : "";
    if (key !== "" && value !== "") out[key] = value;
  }
  return out;
}

/**
 * 群号/openid → 官方 group_openid。
 * 见 parseGroupMap 的解析顺序说明；返回 null 表示「查不到，别猜」。
 */
export function resolveGroupOpenId(
  groupId: string,
  groupMap: Readonly<Record<string, string>>,
): string | null {
  const id = String(groupId ?? "").trim();
  if (id === "") return null;
  const mapped = groupMap[id];
  if (typeof mapped === "string" && mapped !== "") return mapped;
  // 纯数字 = QQ 群号形态（群号通常 6–12 位数字），必须有映射才能用；
  // 含字母/符号或长度 ≥ 20 视为 openid 形态，可直传。
  const looksLikeOpenId = !/^\d+$/.test(id) || id.length >= 20;
  return looksLikeOpenId ? id : null;
}

/** 解析群成员列表响应：{members, next_cursor} → 成员数组 + 下一页游标。 */
export function parseGroupMembersResponse(resp: unknown): {
  members: QqbotGroupMember[];
  nextCursor: string;
} {
  if (!resp || typeof resp !== "object") return { members: [], nextCursor: "" };
  const r = resp as Record<string, unknown>;
  const list = Array.isArray(r.members) ? r.members : [];
  const members: QqbotGroupMember[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const id = typeof m.member_openid === "string" ? m.member_openid : "";
    if (id === "") continue;
    members.push({
      id,
      ...(typeof m.username === "string" && m.username !== "" ? { name: m.username } : {}),
      ...(typeof m.member_role === "string" ? { role: m.member_role } : {}),
      ...(typeof m.bot === "boolean" ? { bot: m.bot } : {}),
    });
  }
  return { members, nextCursor: typeof r.next_cursor === "string" ? r.next_cursor : "" };
}

/** 富媒体文件类型（官方 file_type：1 图片 / 2 视频 / 3 语音 / 4 文件）。 */
export const QQBOT_FILE_TYPE = { image: 1, video: 2, voice: 3, file: 4 } as const;
export type QqbotMediaKind = keyof typeof QQBOT_FILE_TYPE;

/**
 * 富媒体上传 URL（单聊/群聊隔离，官方文档「单聊与群聊隔离」一节）。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html>
 */
export function uploadMediaUrl(target: BotTarget): string {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/files`;
}

/** 上传 body：URL 上传（平台自动下载转存）。 */
export function uploadMediaByUrlBody(url: string, fileType: number): Record<string, unknown> {
  return { file_type: fileType, url };
}

/**
 * 上传 body：二进制直传（官方限制 5MB 以内，超过须走分片；`file_data` 为 base64）。
 * 出处：同上「三、注意事项 / 二进制上传」示例。
 */
export function uploadMediaByBinaryBody(
  fileName: string,
  fileType: number,
  base64: string,
): Record<string, unknown> {
  return { file_type: fileType, file_name: fileName, file_data: base64 };
}

/**
 * 二进制直传上限（官方 5MB）。
 *
 * 用户 2026-12-01 定案：**超过 5MB 的分片上传暂不做**——调用方如实报错，
 * 不静默截断。后续可选补法（官方四步）：
 * `upload_prepare` → 按 `block_size` 逐片 PUT 预签名 URL →
 * `upload_part_finish` → 带 `upload_id` 调 `/files` 合并拿 `file_info`。
 */
export const QQBOT_BINARY_UPLOAD_LIMIT = 5 * 1024 * 1024;

/** 解析上传响应：{file_info, ttl, ...}；缺 file_info → 抛错。 */
export function parseUploadResponse(resp: unknown): { fileInfo: string; ttlSec: number } {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：上传响应为空");
  const r = resp as Record<string, unknown>;
  const fileInfo = typeof r.file_info === "string" ? r.file_info : "";
  if (fileInfo === "") {
    const detail = r.message ?? r.msg ?? r.errcode ?? "unknown";
    throw new Error(`QQ 官方机器人：富媒体上传失败（${String(detail)}）`);
  }
  const ttl = Number(r.ttl);
  return { fileInfo, ttlSec: Number.isFinite(ttl) && ttl > 0 ? ttl : 0 };
}

/** 富媒体发送 body（msg_type=7 + media.file_info）。 */
export function sendMediaBody(fileInfo: string): { msg_type: 7; media: { file_info: string } } {
  return { msg_type: 7, media: { file_info: fileInfo } };
}

/** Markdown 发送 body（msg_type=2 + markdown.content）。 */
export function sendMarkdownBody(content: string): { msg_type: 2; markdown: { content: string } } {
  return { msg_type: 2, markdown: { content } };
}

/** 图文卡片发送 body（msg_type=8 + card）。 */
export function sendCardBody(card: {
  type?: string;
  title: string;
  content: string;
  image?: string;
  link?: string;
  subtitle?: string;
}): { msg_type: 8; card: Record<string, unknown> } {
  return {
    msg_type: 8,
    card: {
      type: card.type ?? "image_text",
      title: card.title,
      content: card.content,
      ...(card.image !== undefined ? { image: card.image } : {}),
      ...(card.link !== undefined ? { link: card.link } : {}),
      ...(card.subtitle !== undefined ? { subtitle: card.subtitle } : {}),
    },
  };
}

/** 内联键盘按钮（官方 action.type=2 指令按钮，点击直接回发 data）。 */
export interface QqbotButton {
  id: string;
  label: string;
  /** 点击后回发的指令文本（action.data）。 */
  data: string;
  /** 样式 0 灰 / 1 蓝（render_data.style）。 */
  style?: 0 | 1;
  /** 点击过后的文案（缺省用 label）。 */
  visitedLabel?: string;
  /** 不可用提示（官方必填，缺省给通用文案）。 */
  unsupportTips?: string;
}

/** 按钮 → 官方 keyboard 结构（keyboard.content.rows[].buttons[]）。 */
export function buildKeyboard(buttons: readonly QqbotButton[]): {
  content: { rows: Array<{ buttons: Array<Record<string, unknown>> }> };
} {
  const row = {
    buttons: buttons.map((b) => ({
      id: b.id,
      render_data: {
        label: b.label,
        visited_label: b.visitedLabel ?? b.label,
        style: b.style ?? 0,
      },
      action: {
        type: 2,
        permission: { type: 2 },
        data: b.data,
        unsupport_tips: b.unsupportTips ?? "当前版本不支持该操作，请升级 QQ",
      },
    })),
  };
  return { content: { rows: [row] } };
}

/** 带按钮的文本消息 body（msg_type=0 + content + keyboard；也可挂 markdown）。 */
export function sendWithButtonsBody(
  text: string,
  buttons: readonly QqbotButton[],
  opts: { markdown?: boolean } = {},
): Record<string, unknown> {
  const keyboard = buildKeyboard(buttons);
  if (opts.markdown === true) {
    return { ...sendMarkdownBody(text), keyboard };
  }
  return { msg_type: 0, content: text, keyboard };
}

/**
 * 撤回 URL。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages_message_id.delete.html>
 * `DELETE /v2/{users|groups}/{openid}/messages/{message_id}?hidetip=false`，限发出后 2 分钟内。
 */
export function recallUrl(target: BotTarget, messageId: string, hideTip = false): string {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/messages/${encodeURIComponent(messageId)}?hidetip=${hideTip}`;
}

/** 入站附件（官方 attachments[] 投影；只透传元数据，不自动下载）。 */
export interface QqbotAttachment {
  /** 腾讯 CDN 临时链接（过期需重新获取，故不落盘）。 */
  url: string;
  /** MIME（image/png、voice/silk 等）。 */
  contentType?: string;
  filename?: string;
  /** 官方 content_type 原值（用于下游判断 image/voice/file）。 */
  kind?: string;
}

/** attachments[] → 附件投影（缺 url 的条目丢弃）。 */
export function parseAttachments(raw: unknown): QqbotAttachment[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: QqbotAttachment[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    const url = typeof a.url === "string" ? a.url : "";
    if (url === "") continue;
    const contentType = typeof a.content_type === "string" ? a.content_type : undefined;
    out.push({
      url,
      ...(contentType !== undefined ? { contentType, kind: contentType } : {}),
      ...(typeof a.filename === "string" && a.filename !== "" ? { filename: a.filename } : {}),
    });
  }
  return out;
}

/** 发送响应里的消息 id（官方成功帧 {id, timestamp}）。 */
export function parseSentMessageId(resp: unknown): string | undefined {
  if (!resp || typeof resp !== "object") return undefined;
  const r = resp as Record<string, unknown>;
  return typeof r.id === "string" && r.id !== "" ? r.id : undefined;
}

/** 交互事件（INTERACTION_CREATE）→ 统一 payload；非该事件返回 null。 */export interface QqbotInteraction {
  id: string;
  /** 按钮 data（官方 d.data.resolved.button_data）。 */
  data: string;
  userId: string;
  targetId: string;
  messageType: "private" | "group";
}

export function parseInteractionEvent(payload: unknown): QqbotInteraction | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.op !== 0 || p.t !== "INTERACTION_CREATE") return null;
  const d = p.d !== null && typeof p.d === "object" ? (p.d as Record<string, unknown>) : null;
  if (!d) return null;
  const id = typeof d.id === "string" ? d.id : "";
  if (id === "") return null;
  const resolved = d.data !== null && typeof d.data === "object" ? (d.data as Record<string, unknown>) : null;
  const r = resolved?.resolved !== null && typeof resolved?.resolved === "object" ? (resolved!.resolved as Record<string, unknown>) : null;
  const data = typeof r?.button_data === "string" ? r.button_data : typeof r?.button_id === "string" ? r.button_id : "";
  const chatType = typeof d.chat_type === "string" ? d.chat_type : "";
  const messageType: "private" | "group" = chatType === "group" ? "group" : "private";
  const groupOpenId = typeof d.group_openid === "string" ? d.group_openid : "";
  const userOpenId = typeof d.user_openid === "string" ? d.user_openid : "";
  const targetId = messageType === "group" ? groupOpenId : userOpenId;
  if (targetId === "") return null;
  const author = d.user_openid !== undefined ? undefined : d.member_openid;
  const userId = userOpenId !== "" ? userOpenId : typeof author === "string" ? author : "";
  return {
    id,
    data,
    userId: userId === "" ? targetId : userId,
    targetId,
    messageType,
  };
}
