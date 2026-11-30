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
 * 事件订阅 intents（官方文档：GROUP_AND_C2C_EVENT 1<<25 覆盖两类消息事件）。
 * 两个名字同值，保留语义可读性；订阅值取位或即可。
 */
export const QQBOT_INTENTS = {
  /** 用户单聊发消息给机器人（官方文档 GROUP_AND_C2C_EVENT 位）。 */
  C2C_MESSAGE_CREATE: 1 << 25,
  /** 用户在群里 @机器人（与单聊同属 GROUP_AND_C2C_EVENT，官方文档同一位）。 */
  GROUP_AT_MESSAGE_CREATE: 1 << 25,
} as const;

/** 本行订阅的 intents（只订阅消息事件类）。 */
export const QQBOT_SUBSCRIBE_INTENTS =
  QQBOT_INTENTS.C2C_MESSAGE_CREATE | QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE;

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
