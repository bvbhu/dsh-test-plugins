import {
  IdentityNoFriendError,
  IdentityStore
} from "./chunk-HHTQWLYB.js";
import {
  DEFAULT_OWNER_QQ,
  GLOBAL_WAKEUP_SETTING_KEY,
  GROUP_BIND_CONFIRM_TTL_MS,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  OWNER_OPENID_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  buildGroupBindConfirmText,
  frameRoute,
  isBindingCredentialValid,
  isGroupBindRefusal,
  parseBindingCommand,
  parseEnabledFlag,
  parseNotifyTargets,
  parseStoredNotifyTargets,
  renderNotifyTargets
} from "./chunk-T5VKUJMZ.js";
import {
  renderMarkdownPages
} from "./chunk-VF3VTPSN.js";
import {
  BINDINGS_ENV,
  asOneHome,
  chatKeyOf,
  invalidateBindingsCache,
  parseBindings,
  searchSessions,
  sessionTitleOf
} from "./chunk-6RLKES46.js";

// src/bot-channel-row.ts
import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

// src/bot-ws-client.ts
import { connect as netConnect } from "node:net";
import { connect as tlsConnect } from "node:tls";
import { randomBytes } from "node:crypto";
function parseWsUrl(url) {
  const m = /^(wss?):\/\/([^/:]+)(?::(\d+))?([^?]*)(?:\?(.*))?$/.exec(url.trim());
  if (!m) throw new Error(`MiniWebSocket: bad url ${url}`);
  const secure = m[1] === "wss";
  const port = m[3] ? Number(m[3]) : secure ? 443 : 80;
  return { secure, host: m[2], port, path: m[4] + (m[5] ? `?${m[5]}` : "") };
}
var MiniWebSocket = class {
  sock = null;
  state = 0;
  // 0 CONNECTING 1 OPEN 2 CLOSING 3 CLOSED
  buf = Buffer.alloc(0);
  handshaking = true;
  fragments = [];
  listeners = {};
  host;
  port;
  path;
  secure;
  constructor(url) {
    const parts = parseWsUrl(url);
    this.host = parts.host;
    this.port = parts.port;
    this.path = parts.path;
    this.secure = parts.secure;
    this.connect();
  }
  get readyState() {
    return this.state;
  }
  on(event, fn) {
    (this.listeners[event] ??= []).push(fn);
    return this;
  }
  off(event, fn) {
    const arr = this.listeners[event];
    if (arr) this.listeners[event] = arr.filter((f) => f !== fn);
    return this;
  }
  send(data) {
    this.writeFrame(1, Buffer.from(data, "utf8"));
  }
  close() {
    if (this.state === 2 || this.state === 3) return;
    this.state = 2;
    try {
      this.writeFrame(8, Buffer.alloc(0));
    } catch {
    }
    this.destroy();
  }
  connect() {
    const sock = this.secure ? tlsConnect({ host: this.host, port: this.port, servername: this.host }) : netConnect({ host: this.host, port: this.port });
    this.sock = sock;
    sock.on("error", (err) => {
      this.state = 3;
      this.emit("error", err);
      this.destroy();
    });
    sock.on("data", (chunk) => {
      this.buf = this.buf.length ? Buffer.concat([this.buf, chunk]) : chunk;
      if (this.handshaking) this.parseHandshake();
      else this.parseFrames();
    });
    sock.on("close", () => {
      this.state = 3;
      this.emit("close");
      this.destroy();
    });
    sock.on("secureConnect", () => {
      if (this.secure) this.sendHandshake();
    });
    sock.on("connect", () => {
      if (!this.secure) this.sendHandshake();
    });
  }
  /** 发 RFC 6455 升级请求（ws/wss 共用；TLS 在 secureConnect 后才发）。 */
  sendHandshake() {
    const sock = this.sock;
    if (!sock) return;
    const hostHeader = this.secure && this.port === 443 || !this.secure && this.port === 80 ? this.host : `${this.host}:${this.port}`;
    const key = randomBytes(16).toString("base64");
    sock.write(
      `GET ${this.path} HTTP/1.1\r
Host: ${hostHeader}\r
Upgrade: websocket\r
Connection: Upgrade\r
Sec-WebSocket-Key: ${key}\r
Sec-WebSocket-Version: 13\r
\r
`
    );
  }
  parseHandshake() {
    const idx = this.buf.indexOf("\r\n\r\n");
    if (idx === -1) {
      if (this.buf.length > 16 * 1024) this.fail(new Error("handshake header too long"));
      return;
    }
    const head = this.buf.subarray(0, idx).toString();
    this.buf = this.buf.subarray(idx + 4);
    this.handshaking = false;
    if (!/^HTTP\/1\.1 101/.test(head)) {
      this.fail(new Error(`handshake rejected: ${head.split("\r\n")[0]}`));
      return;
    }
    this.state = 1;
    this.emit("open");
    this.parseFrames();
  }
  parseFrames() {
    while (this.buf.length >= 2) {
      const fin = (this.buf[0] & 128) !== 0;
      const opcode = this.buf[0] & 15;
      const lenByte = this.buf[1];
      let payloadLen = lenByte & 127;
      let offset = 2;
      if (payloadLen === 126) {
        if (this.buf.length < 4) return;
        payloadLen = this.buf.readUInt16BE(2);
        offset = 4;
      } else if (payloadLen === 127) {
        if (this.buf.length < 10) return;
        payloadLen = Number(this.buf.readBigUInt64BE(2));
        offset = 10;
      }
      if (this.buf.length < offset + payloadLen) return;
      const payload = this.buf.subarray(offset, offset + payloadLen);
      this.buf = this.buf.subarray(offset + payloadLen);
      this.handleFrame(fin, opcode, payload);
    }
  }
  handleFrame(fin, opcode, payload) {
    if (opcode === 9) {
      this.writeFrame(10, payload);
      return;
    }
    if (opcode === 10) return;
    if (opcode === 8) {
      if (this.state !== 2) {
        this.writeFrame(8, payload);
        this.state = 3;
        this.emit("close");
      }
      this.destroy();
      return;
    }
    if (opcode === 1 || opcode === 2 || opcode === 0) {
      this.fragments.push(payload);
      if (fin) {
        const text = Buffer.concat(this.fragments).toString("utf8");
        this.fragments = [];
        this.state = 1;
        this.emit("message", { data: text });
      }
    }
  }
  writeFrame(opcode, payload) {
    if (!this.sock || this.state === 3) return;
    const mask = randomBytes(4);
    const masked = Buffer.alloc(payload.length);
    for (let i = 0; i < payload.length; i++) masked[i] = payload[i] ^ mask[i % 4];
    let header;
    if (payload.length < 126) {
      header = Buffer.from([128 | opcode, 128 | payload.length]);
    } else if (payload.length < 65536) {
      header = Buffer.alloc(4);
      header[0] = 128 | opcode;
      header[1] = 128 | 126;
      header.writeUInt16BE(payload.length, 2);
    } else {
      header = Buffer.alloc(10);
      header[0] = 128 | opcode;
      header[1] = 128 | 127;
      header.writeBigUInt64BE(BigInt(payload.length), 2);
    }
    this.sock.write(Buffer.concat([header, mask, masked]));
  }
  fail(err) {
    this.state = 3;
    this.emit("error", err);
    this.destroy();
  }
  destroy() {
    this.sock?.destroy();
    this.sock = null;
  }
  emit(event, ...args) {
    for (const fn of this.listeners[event] ?? []) fn(...args);
  }
};

// src/bot-qqbot-protocol.ts
var QQBOT_GATEWAY_URL = "wss://api.sgroup.qq.com/websocket";
var QQBOT_ACCESS_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
var QQBOT_API_BASE = "https://api.bot.qq.com";
var QQBOT_DEFAULT_HEARTBEAT_MS = 41e3;
var QQBOT_INTENTS = {
  /** 用户单聊发消息给机器人（官方文档 GROUP_AND_C2C_EVENT 位）。 */
  C2C_MESSAGE_CREATE: 1 << 25,
  /** 用户在群里 @机器人（与单聊同属 GROUP_AND_C2C_EVENT，官方文档同一位）。 */
  GROUP_AT_MESSAGE_CREATE: 1 << 25,
  /** 按钮/内联键盘交互（官方 INTERACTION 位，用户 2026-12-01 定案接入）。 */
  INTERACTION_CREATE: 1 << 26
};
var QQBOT_SUBSCRIBE_INTENTS = QQBOT_INTENTS.C2C_MESSAGE_CREATE | QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE | QQBOT_INTENTS.INTERACTION_CREATE;
function buildIdentify(accessToken, intents = QQBOT_SUBSCRIBE_INTENTS) {
  return {
    op: 2,
    d: {
      token: `QQBot ${accessToken}`,
      intents,
      shard: [0, 1],
      properties: { $os: "linux", $browser: "as-one", $device: "as-one" }
    }
  };
}
function buildHeartbeat(seq) {
  return { op: 1, d: seq };
}
function authorOpenId(author, order) {
  if (!author || typeof author !== "object") return "";
  const a = author;
  for (const key of order) {
    const v = a[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return "";
}
var QQ_FACE_NAMES = {
  "0": "微笑",
  "1": "撇嘴",
  "2": "色",
  "3": "发呆",
  "4": "得意",
  "5": "流泪",
  "6": "害羞",
  "7": "闭嘴",
  "8": "睡",
  "9": "大哭",
  "10": "尴尬",
  "11": "发怒",
  "12": "调皮",
  "13": "呲牙",
  "14": "惊讶",
  "15": "难过",
  "16": "酷",
  "17": "冷汗",
  "18": "抓狂",
  "19": "吐",
  "20": "偷笑",
  "21": "可爱",
  "22": "白眼",
  "23": "傲慢",
  "24": "饥饿",
  "25": "困",
  "26": "惊恐",
  "27": "流汗",
  "28": "憨笑",
  "29": "悠闲",
  "30": "奋斗",
  "31": "咒骂",
  "32": "疑问",
  "33": "嘘",
  "34": "晕",
  "35": "狂躁",
  "36": "衰",
  "37": "骷髅",
  "38": "敲打",
  "39": "再见",
  "40": "擦汗",
  "41": "抠鼻",
  "42": "鼓掌",
  "43": "糗大了",
  "44": "坏笑",
  "45": "左哼哼",
  "46": "右哼哼",
  "47": "哈欠",
  "48": "鄙视",
  "49": "委屈",
  "50": "快哭了",
  "51": "阴险",
  "52": "亲亲",
  "53": "吓",
  "54": "可怜",
  "55": "菜刀",
  "56": "西瓜",
  "57": "啤酒",
  "58": "篮球",
  "59": "乒乓",
  "60": "咖啡",
  "61": "饭",
  "62": "猪头",
  "63": "玫瑰",
  "64": "凋谢",
  "65": "示爱",
  "66": "爱心",
  "67": "心碎",
  "68": "蛋糕",
  "69": "闪电",
  "70": "炸弹",
  "71": "刀",
  "72": "足球",
  "73": "便便",
  "74": "月亮",
  "75": "太阳",
  "76": "礼物",
  "77": "拥抱",
  "78": "强",
  "79": "弱",
  "80": "握手",
  "81": "胜利",
  "82": "抱拳",
  "83": "勾引",
  "84": "拳头",
  "85": "差劲",
  "86": "爱你",
  "87": "NO",
  "88": "OK",
  "89": "爱情",
  "90": "飞吻",
  "91": "跳跳",
  "92": "发抖",
  "93": "怄火",
  "94": "转圈",
  "95": "磕头",
  "96": "回头",
  "97": "跳绳",
  "98": "挥手",
  "99": "激动",
  "100": "街舞",
  "101": "献吻",
  "102": "左太极",
  "103": "右太极",
  "104": "双喜",
  "105": "鞭炮",
  "106": "灯笼",
  "107": "发财",
  "108": "K歌",
  "109": "购物",
  "110": "邮件",
  "111": "帅",
  "112": "喝彩",
  "113": "祈祷",
  "114": "爆筋",
  "115": "棒棒糖",
  "116": "喝奶",
  "117": "下面",
  "118": "香蕉",
  "119": "飞机",
  "120": "开车",
  "121": "左车头",
  "122": "车厢",
  "123": "右车头",
  "124": "多云",
  "125": "下雨",
  "126": "钞票",
  "127": "熊猫",
  "128": "灯泡",
  "129": "风车",
  "130": "闹钟",
  "131": "打伞",
  "132": "彩球",
  "133": "钻戒",
  "134": "沙发",
  "135": "纸巾",
  "136": "药",
  "137": "手枪",
  "138": "茶",
  "139": "眨眼",
  "140": "泪奔",
  "141": "无奈",
  "142": "托腮",
  "143": "卖萌",
  "144": "斜眼笑",
  "145": "doge",
  "146": "惊喜",
  "147": "骚扰",
  "148": "小纠结",
  "149": "赞",
  "150": "无语",
  "151": "献花",
  "152": "撇嘴2",
  "153": "暗送秋波",
  "154": "挑眉",
  "155": "委屈2",
  "156": "吓哭",
  "157": "财神",
  "158": "右太极",
  "159": "歌唱",
  "160": "水",
  "161": "猪头2"
};
function faceTagAttrs(inner) {
  const pick = (re) => {
    const m = inner.match(re);
    return m ? m[1] : "";
  };
  const faceType = /^(\d+)/.exec(inner)?.[1] ?? pick(/faceType="?(\d+)/);
  return {
    faceType,
    faceId: pick(/faceId="([^"]*)"/),
    ext: pick(/ext="([^"]*)"/)
  };
}
function decodeFaceTag(faceType, faceId, ext) {
  if (ext !== "") {
    try {
      const decoded = Buffer.from(ext, "base64").toString("utf-8");
      const parsed = JSON.parse(decoded);
      const t = typeof parsed?.text === "string" ? parsed.text.trim() : "";
      if (t !== "") return `【表情: ${t}】`;
    } catch {
    }
  }
  if (faceType === "6") return "【图片表情】";
  const name2 = QQ_FACE_NAMES[faceId];
  if (name2 !== void 0) return `【表情: ${name2}】`;
  return faceId !== "" ? `【表情: id${faceId}】` : "【表情】";
}
var NEW_FACE_TAG_RE = /<faceType=([^>]*)>/g;
var OLD_FACE_TAG_RE = /\[<face,id=(\d+)\/>\]/g;
var FACE_TAG_TEST_RE = /<faceType=|\[<face,id=/;
function containsFaceTag(text) {
  return FACE_TAG_TEST_RE.test(text);
}
function resolveFaceTags(text) {
  if (text === "") return text;
  return text.replace(NEW_FACE_TAG_RE, (_m, inner) => {
    const { faceType, faceId, ext } = faceTagAttrs(inner);
    return decodeFaceTag(faceType, faceId, ext);
  }).replace(OLD_FACE_TAG_RE, (_m, id) => {
    const name2 = QQ_FACE_NAMES[id];
    return name2 !== void 0 ? `【表情: ${name2}】` : "【表情】";
  });
}
var MSG_TYPE_TEXT = 0;
var MSG_TYPE_QUOTE = 103;
function msgTypeIs(raw, want) {
  return raw === want || raw === String(want);
}
function elementText(list) {
  if (!Array.isArray(list)) return "";
  const parts = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const el = item;
    const content = typeof el.content === "string" ? el.content : "";
    if (content === "") continue;
    if (el.message_type !== void 0 && !msgTypeIs(el.message_type, MSG_TYPE_TEXT)) continue;
    parts.push(content);
  }
  return parts.join("");
}
function elementsOf(node) {
  return Array.isArray(node.msg_elements) ? node.msg_elements : [];
}
function hasRefMsgIdx(scene) {
  if (!scene || typeof scene !== "object") return false;
  const ext = scene.ext;
  if (typeof ext !== "string" || ext === "") return false;
  let decoded = ext;
  try {
    decoded = decodeURIComponent(ext);
  } catch {
  }
  return /(?:^|&)ref_msg_idx=[^&]+/.test(decoded);
}
function parseQuoted(d) {
  const none = { quoted: false, text: "", userId: "" };
  if (!d || typeof d !== "object") return none;
  const node = d;
  const top = elementsOf(node);
  const quoteEl = top.find((it) => {
    if (!it || typeof it !== "object") return false;
    return msgTypeIs(it.message_type, MSG_TYPE_QUOTE);
  });
  if (quoteEl) {
    const nested = elementText(elementsOf(quoteEl)).trim();
    const own = typeof quoteEl.content === "string" ? quoteEl.content.trim() : "";
    const text = nested !== "" ? nested : own;
    let userId = "";
    const author = quoteEl.author;
    if (author && typeof author === "object") {
      const a = author;
      for (const key of ["user_openid", "member_openid", "id"]) {
        const v = a[key];
        if (typeof v === "string" && v !== "") {
          userId = v;
          break;
        }
      }
    }
    if (userId === "" && typeof quoteEl.user_id === "string") userId = quoteEl.user_id;
    return { quoted: true, text, userId };
  }
  if (hasRefMsgIdx(node.message_scene)) {
    return { quoted: true, text: elementText(top).trim(), userId: "" };
  }
  return none;
}
function parseGatewayEvent(payload, opts) {
  if (!payload || typeof payload !== "object") return null;
  const p = payload;
  if (p.op !== 0 || typeof p.t !== "string") return null;
  const d = p.d !== null && typeof p.d === "object" ? p.d : null;
  if (!d) return null;
  const rawContent = typeof d.content === "string" ? d.content : "";
  const content = resolveFaceTags(rawContent);
  if (rawContent !== "" && containsFaceTag(rawContent) && opts?.logger) {
    const attachments2 = parseAttachments(d.attachments);
    const detail = attachments2.length === 0 ? "无附件" : attachments2.map((a) => `${a.contentType ?? "?"}${a.filename ? `(${a.filename})` : ""}`).join(" ");
    opts.logger.info?.(
      `[as-one] QQ 官方机器人表情标签取证：事件=${p.t} content="${rawContent.slice(0, 120)}" 附件=${attachments2.length}（${detail}）`
    );
  }
  const segments = [{ type: "text", data: { text: content } }];
  const attachments = parseAttachments(d.attachments);
  const messageId = typeof d.id === "string" && d.id !== "" ? d.id : void 0;
  const quote = parseQuoted(d);
  const extras = {
    ...attachments.length > 0 ? { attachments } : {},
    ...messageId !== void 0 ? { messageId } : {},
    ...quote.quoted ? { quotedText: quote.text } : {},
    ...quote.userId !== "" ? { quotedUserId: quote.userId } : {}
  };
  if (p.t === "C2C_MESSAGE_CREATE") {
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
      ...extras
    };
  }
  if (p.t === "GROUP_AT_MESSAGE_CREATE") {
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
      ...extras
    };
  }
  return null;
}
function sendUrl(target) {
  const kind = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${kind}/${encodeURIComponent(target.id)}/messages`;
}
function sendBody(text) {
  return { msg_type: 0, content: text };
}
function parseSendResponse(resp) {
  if (!resp || typeof resp !== "object") return;
  const r = resp;
  const errcode = r.errcode ?? r.err_code;
  if (typeof errcode === "number" && errcode !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.errmsg ?? r.err_message ?? errcode)}`);
  }
  const code = r.code;
  if (typeof code === "number" && code !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.message ?? code)}`);
  }
}
function parseAccessTokenResponse(resp) {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：access_token 响应为空");
  const r = resp;
  const token = typeof r.access_token === "string" ? r.access_token : "";
  if (token === "") {
    const detail = r.message ?? r.msg ?? r.code ?? "unknown";
    throw new Error(`QQ 官方机器人：access_token 获取失败（${String(detail)}）`);
  }
  const expires = Number(r.expires_in);
  return { accessToken: token, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 7200 };
}
function groupMembersUrl(groupOpenId, cursor = "") {
  const q = cursor === "" ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return `${QQBOT_API_BASE}/v2/groups/${encodeURIComponent(groupOpenId)}/members${q}`;
}
function parseGroupMembersResponse(resp) {
  if (!resp || typeof resp !== "object") return { members: [], nextCursor: "" };
  const r = resp;
  const list = Array.isArray(r.members) ? r.members : [];
  const members = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item;
    const id = typeof m.member_openid === "string" ? m.member_openid : "";
    if (id === "") continue;
    members.push({
      id,
      ...typeof m.username === "string" && m.username !== "" ? { name: m.username } : {},
      ...typeof m.member_role === "string" ? { role: m.member_role } : {},
      ...typeof m.bot === "boolean" ? { bot: m.bot } : {}
    });
  }
  return { members, nextCursor: typeof r.next_cursor === "string" ? r.next_cursor : "" };
}
var QQBOT_FILE_TYPE = { image: 1, video: 2, voice: 3, file: 4 };
function uploadMediaUrl(target) {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/files`;
}
function uploadMediaByBinaryBody(fileName, fileType, base64) {
  return { file_type: fileType, file_name: fileName, file_data: base64 };
}
var QQBOT_BINARY_UPLOAD_LIMIT = 5 * 1024 * 1024;
function parseUploadResponse(resp) {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：上传响应为空");
  const r = resp;
  const fileInfo = typeof r.file_info === "string" ? r.file_info : "";
  if (fileInfo === "") {
    const detail = r.message ?? r.msg ?? r.errcode ?? "unknown";
    throw new Error(`QQ 官方机器人：富媒体上传失败（${String(detail)}）`);
  }
  const ttl = Number(r.ttl);
  return { fileInfo, ttlSec: Number.isFinite(ttl) && ttl > 0 ? ttl : 0 };
}
function sendMediaBody(fileInfo) {
  return { msg_type: 7, media: { file_info: fileInfo } };
}
function sendMarkdownBody(content) {
  return { msg_type: 2, markdown: { content } };
}
function sendCardBody(card) {
  return {
    msg_type: 8,
    card: {
      type: card.type ?? "image_text",
      title: card.title,
      content: card.content,
      ...card.image !== void 0 ? { image: card.image } : {},
      ...card.link !== void 0 ? { link: card.link } : {},
      ...card.subtitle !== void 0 ? { subtitle: card.subtitle } : {}
    }
  };
}
function buildKeyboard(buttons) {
  const row = {
    buttons: buttons.map((b) => ({
      id: b.id,
      render_data: {
        label: b.label,
        visited_label: b.visitedLabel ?? b.label,
        style: b.style ?? 0
      },
      action: {
        type: 2,
        permission: { type: 2 },
        data: b.data,
        unsupport_tips: b.unsupportTips ?? "当前版本不支持该操作，请升级 QQ"
      }
    }))
  };
  return { content: { rows: [row] } };
}
function sendWithButtonsBody(text, buttons, opts = {}) {
  const keyboard = buildKeyboard(buttons);
  if (opts.markdown === true) {
    return { ...sendMarkdownBody(text), keyboard };
  }
  return { msg_type: 0, content: text, keyboard };
}
function recallUrl(target, messageId, hideTip = false) {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/messages/${encodeURIComponent(messageId)}?hidetip=${hideTip}`;
}
function parseAttachments(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const a = item;
    const url = typeof a.url === "string" ? a.url : "";
    if (url === "") continue;
    const contentType = typeof a.content_type === "string" ? a.content_type : void 0;
    out.push({
      url,
      ...contentType !== void 0 ? { contentType, kind: contentType } : {},
      ...typeof a.filename === "string" && a.filename !== "" ? { filename: a.filename } : {}
    });
  }
  return out;
}
function parseSentMessageId(resp) {
  if (!resp || typeof resp !== "object") return void 0;
  const r = resp;
  return typeof r.id === "string" && r.id !== "" ? r.id : void 0;
}
function parseInteractionEvent(payload) {
  if (!payload || typeof payload !== "object") return null;
  const p = payload;
  if (p.op !== 0 || p.t !== "INTERACTION_CREATE") return null;
  const d = p.d !== null && typeof p.d === "object" ? p.d : null;
  if (!d) return null;
  const id = typeof d.id === "string" ? d.id : "";
  if (id === "") return null;
  const resolved = d.data !== null && typeof d.data === "object" ? d.data : null;
  const r = resolved?.resolved !== null && typeof resolved?.resolved === "object" ? resolved.resolved : null;
  const data = typeof r?.button_data === "string" ? r.button_data : typeof r?.button_id === "string" ? r.button_id : "";
  const chatType = typeof d.chat_type === "string" ? d.chat_type : "";
  const messageType = chatType === "group" ? "group" : "private";
  const groupOpenId = typeof d.group_openid === "string" ? d.group_openid : "";
  const userOpenId = typeof d.user_openid === "string" ? d.user_openid : "";
  const targetId = messageType === "group" ? groupOpenId : userOpenId;
  if (targetId === "") return null;
  const author = d.user_openid !== void 0 ? void 0 : d.member_openid;
  const userId = userOpenId !== "" ? userOpenId : typeof author === "string" ? author : "";
  return {
    id,
    data,
    userId: userId === "" ? targetId : userId,
    targetId,
    messageType
  };
}

// src/bot-group-cache.ts
var GROUP_CACHE_LIMIT = 200;
var GROUP_CACHE_KEY = "bot.channel.qqbot.groups";
var LEGACY_GROUP_MAP_KEY = "bot.channel.qqbot.groupMap";
function parseObject(raw) {
  const text = String(raw ?? "").trim();
  if (text === "") return {};
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out = {};
  for (const [k, v] of Object.entries(parsed)) {
    const key = String(k).trim();
    const value = typeof v === "string" ? v.trim() : "";
    if (key !== "") out[key] = value;
  }
  return out;
}
function parseGroupCache(raw) {
  return parseObject(raw);
}
function parseLegacyGroupMap(raw) {
  return parseObject(raw);
}
function looksLikeGroupOpenId(id) {
  const text = String(id ?? "").trim();
  if (text === "") return false;
  return !/^\d+$/.test(text) || text.length >= 20;
}
function resolveGroupOpenId(groupId, cache) {
  const id = String(groupId ?? "").trim();
  if (id === "") return null;
  if (typeof cache[id] === "string") return id;
  if (looksLikeGroupOpenId(id)) return id;
  return null;
}
function touchGroup(cache, openId, at = /* @__PURE__ */ new Date()) {
  const id = String(openId ?? "").trim();
  if (id === "") return { ...cache };
  const next = { ...cache, [id]: at.toISOString() };
  return pruneGroupCache(next);
}
function pruneGroupCache(cache) {
  const entries = Object.entries(cache);
  if (entries.length <= GROUP_CACHE_LIMIT) return { ...cache };
  const stampOf = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : 0;
  };
  entries.sort((a, b) => stampOf(b[1]) - stampOf(a[1]));
  const kept = entries.slice(0, GROUP_CACHE_LIMIT);
  return Object.fromEntries(kept);
}
function mergeLegacyGroupMap(cache, legacy, at = /* @__PURE__ */ new Date()) {
  let next = { ...cache };
  for (const value of Object.values(legacy)) {
    const openId = String(value ?? "").trim();
    if (openId === "") continue;
    if (next[openId] !== void 0) continue;
    next = touchGroup(next, openId, at);
  }
  return pruneGroupCache(next);
}

// src/bot-channel-row.ts
var name = "as-one-bot-channel";
var inject = ["webServer", "asOneCore"];
var RECONNECT_BASE_MS = 500;
var RECONNECT_MAX_MS = 3e4;
var SEND_TIMEOUT_MS = 1e4;
var SOCKET_OPEN = 1;
var MAX_SEEN_TARGETS = 500;
function makeConfigService(core) {
  const botSetting = core.runtime.db.botSetting;
  return {
    isWakeupGloballyEnabled() {
      try {
        return parseEnabledFlag(botSetting.get(GLOBAL_WAKEUP_SETTING_KEY)?.v);
      } catch {
        return true;
      }
    },
    setWakeupGloballyEnabled(enabled) {
      botSetting.set(GLOBAL_WAKEUP_SETTING_KEY, enabled ? "1" : "0");
    },
    notifyTargets() {
      try {
        return parseNotifyTargets(
          botSetting.get(NOTIFY_TARGETS_SETTING_KEY)?.v,
          botSetting.get(NOTIFY_QQ_SETTING_KEY)?.v,
          botSetting.get(OWNER_QQ_SETTING_KEY)?.v
        );
      } catch {
        return [{ kind: "private", id: DEFAULT_OWNER_QQ }];
      }
    }
  };
}
function readBotSetting(db, key) {
  try {
    return db.get(key)?.v ?? void 0;
  } catch {
    return void 0;
  }
}
function resolveQqbotCredential(db) {
  return {
    appId: (readBotSetting(db, "bot.channel.qqbot.appId") ?? "").trim(),
    secret: (readBotSetting(db, "bot.channel.qqbot.secret") ?? "").trim()
  };
}
async function fetchJson(url, init, timeoutMs = SEND_TIMEOUT_MS) {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`QQ 官方机器人：响应不是 JSON（HTTP ${res.status}）`);
  }
}
var IMAGE_DOWNLOAD_TIMEOUT_MS = 1e4;
var IMAGE_MAX_BYTES = 8 * 1024 * 1024;
var MEDIA_LRU_MAX = 200;
function imageExtOf(contentType) {
  const ct = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (ct === "image/jpeg" || ct === "image/jpg") return "jpg";
  if (ct.startsWith("image/")) return ct.slice("image/".length) || "img";
  return "img";
}
async function downloadImage(url, doFetch) {
  const res = await doFetch(url, { signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) throw new Error("超过 8MiB 上限");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > IMAGE_MAX_BYTES) throw new Error("超过 8MiB 上限");
  return buf;
}
function appendImageNote(frame, note) {
  const sep = frame.text === "" ? "" : "\n";
  frame.text = `${frame.text}${sep}${note}`;
  const seg = frame.segments?.[0];
  if (seg && typeof seg.data?.text === "string") seg.data.text = frame.text;
}
var OWN_MEDIA_NAME_RE = /^[0-9a-f]{64}\.[A-Za-z0-9]+$/;
function pruneMediaDir(dir, opts = {}) {
  const maxCount = opts.maxCount ?? MEDIA_LRU_MAX;
  const maxDays = opts.maxDays ?? 0;
  let files;
  try {
    files = readdirSync(dir).filter((name2) => OWN_MEDIA_NAME_RE.test(name2) && existsSync(join(dir, name2))).map((name2) => ({ name: name2, mtimeMs: statMtimeMs(join(dir, name2)) }));
  } catch {
    return 0;
  }
  if ((maxCount === 0 || maxCount >= files.length) && maxDays === 0) return 0;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const cutoffMs = maxDays > 0 ? Date.now() - maxDays * 864e5 : null;
  const victims = /* @__PURE__ */ new Set();
  if (cutoffMs !== null) {
    for (const f of files) {
      if (f.mtimeMs < cutoffMs) victims.add(f.name);
    }
  }
  if (maxCount > 0) {
    const remaining = files.filter((f) => !victims.has(f.name));
    if (remaining.length > maxCount) {
      for (const f of remaining.slice(0, remaining.length - maxCount)) victims.add(f.name);
    }
  }
  let removed = 0;
  for (const name2 of victims) {
    try {
      unlinkSync(join(dir, name2));
      removed += 1;
    } catch {
    }
  }
  return removed;
}
function statMtimeMs(path) {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}
var enrichedUrlsByFrame = /* @__PURE__ */ new WeakMap();
async function enrichFrameImages(frame, deps = {}) {
  const attachments = frame.attachments;
  if (!attachments || attachments.length === 0) return;
  const images = attachments.filter((a) => {
    const ct = a.contentType ?? a.content_type ?? "";
    return ct.startsWith("image/");
  });
  if (images.length === 0) return;
  const dir = deps.mediaDir ?? join(asOneHome(), "media");
  const doFetch = deps.fetch ?? fetch;
  const done = enrichedUrlsByFrame.get(frame) ?? /* @__PURE__ */ new Set();
  let downloaded = 0;
  for (const att of images) {
    if (!att.url.startsWith("https://")) continue;
    if (done.has(att.url)) continue;
    try {
      const buf = await downloadImage(att.url, doFetch);
      const hash = createHash("sha256").update(buf).digest("hex");
      const file = join(dir, `${hash}.${imageExtOf(att.contentType)}`);
      mkdirSync(dir, { recursive: true });
      if (!existsSync(file)) writeFileSync(file, buf);
      appendImageNote(frame, `[图片: ${file}]`);
      done.add(att.url);
      downloaded += 1;
    } catch {
      deps.logger?.warn?.("[as-one] QQ 官方机器人：入站图片下载失败，降级为 [图片]");
      appendImageNote(frame, "[图片]");
    }
  }
  enrichedUrlsByFrame.set(frame, done);
  if (downloaded > 0) {
    const removed = pruneMediaDir(dir, deps.keep);
    if (removed > 0) {
      deps.logger?.info?.(
        `[as-one] media prune: removed ${removed} (count=${deps.keep?.maxCount ?? MEDIA_LRU_MAX} days=${deps.keep?.maxDays ?? 0})`
      );
    }
  }
}
var REPLY_TTL_MS = 60 * 60 * 1e3;
var MAX_REPLY_ENTRIES = 200;
var MAX_REPLIES_PER_MSG_ID = 5;
var lastInbound = /* @__PURE__ */ new Map();
var replySeqs = /* @__PURE__ */ new Map();
var replyLimitWarned = /* @__PURE__ */ new Set();
function inboundKeyOf(messageType, targetId) {
  return `${messageType}:${targetId}`;
}
function recordInboundMessageId(messageType, targetId, msgId) {
  const key = inboundKeyOf(messageType, targetId);
  const now = Date.now();
  lastInbound.set(key, { msgId, at: now });
  if (lastInbound.size > MAX_REPLY_ENTRIES) {
    let oldestKey;
    let oldestAt = Infinity;
    for (const [k, v] of lastInbound) {
      if (v.at < oldestAt) {
        oldestAt = v.at;
        oldestKey = k;
      }
    }
    if (oldestKey !== void 0) lastInbound.delete(oldestKey);
  }
}
function resolveReply(opts, routeKey, logger) {
  const mode = opts?.replyTo ?? "auto";
  if (mode === "none") return {};
  if (typeof mode === "object" && mode.msgId !== void 0) {
    const explicitMsgId = mode.msgId;
    const seq2 = (replySeqs.get(explicitMsgId) ?? 0) + 1;
    if (seq2 > MAX_REPLIES_PER_MSG_ID) {
      if (!replyLimitWarned.has(explicitMsgId)) {
        replyLimitWarned.add(explicitMsgId);
        logger?.warn?.(`[as-one] msg_id ${explicitMsgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
      }
      return {};
    }
    replySeqs.set(explicitMsgId, seq2);
    return { msgId: explicitMsgId, seq: seq2 };
  }
  const entry = lastInbound.get(routeKey);
  if (!entry) return {};
  if (Date.now() - entry.at > REPLY_TTL_MS) return {};
  const seq = (replySeqs.get(entry.msgId) ?? 0) + 1;
  if (seq > MAX_REPLIES_PER_MSG_ID) {
    if (!replyLimitWarned.has(entry.msgId)) {
      replyLimitWarned.add(entry.msgId);
      logger?.warn?.(`[as-one] msg_id ${entry.msgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
    }
    return {};
  }
  replySeqs.set(entry.msgId, seq);
  return { msgId: entry.msgId, seq };
}
function buildSendBody(text, reply) {
  return reply.msgId !== void 0 ? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq } : sendBody(text);
}
function resetReplyStateForTest() {
  lastInbound.clear();
  replySeqs.clear();
  replyLimitWarned.clear();
}
function backdateInboundForTest(routeKey, at) {
  const entry = lastInbound.get(routeKey);
  if (entry) entry.at = at;
}
function sessionTitleFromQuote(raw) {
  const text = String(raw ?? "").trim();
  if (text === "" || !text.includes("会话完成")) return "";
  let rest = text.replace(/会话完成/g, " ").replace(/^[\s✅☑️✔️·•\-—]+/u, "").trim();
  rest = rest.replace(/^[：:\s]+/, "").trim();
  if (rest === "") return "";
  const cut = Math.max(rest.lastIndexOf("："), rest.lastIndexOf(":"));
  return (cut < 0 ? rest : rest.slice(cut + 1)).trim();
}
function clipQuoteText(text, max = 60) {
  const t = String(text ?? "").replace(/\s+/g, " ").trim();
  return t.length <= max ? t : `${t.slice(0, max)}…`;
}
function apply(ctx) {
  const core = ctx.get("asOneCore");
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, bot channel row skipped");
    return;
  }
  ctx.effect(
    async () => {
      let channel = null;
      try {
        const botConfig = makeConfigService(core);
        const emitter = ctx;
        const credential = resolveQqbotCredential(core.runtime.db.botSetting);
        const seen = /* @__PURE__ */ new Map();
        let socket = null;
        let disposed = false;
        let reconnectTimer = null;
        let reconnectBackoff = RECONNECT_BASE_MS;
        let warnedOffline = false;
        let accessToken = null;
        let accessTokenExpiryMs = 0;
        let lastSeq = null;
        let botId = null;
        let ready = false;
        let heartbeatTimer = null;
        let heartbeatMs = QQBOT_DEFAULT_HEARTBEAT_MS;
        let membersWarned = false;
        let groupMapWarned = false;
        let groupCache = {};
        const botSetting = () => core.runtime.db.botSetting;
        const readSetting = (key) => {
          try {
            return botSetting()?.get(key)?.v ?? void 0;
          } catch {
            return void 0;
          }
        };
        const mediaKeep = () => {
          const rawCount = String(readSetting("bot.media.keep.count") ?? "").trim();
          const parsedCount = rawCount === "" ? NaN : Number(rawCount);
          const maxCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : MEDIA_LRU_MAX;
          const rawDays = String(readSetting("bot.media.keep.days") ?? "").trim();
          const parsedDays = rawDays === "" ? NaN : Number(rawDays);
          const maxDays = Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.floor(parsedDays) : 0;
          return { maxCount, maxDays };
        };
        const writeSetting = (key, value) => {
          try {
            botSetting()?.set?.(key, value);
          } catch {
          }
        };
        let groupCacheWriteWarned = false;
        const persistGroupCache = () => {
          try {
            writeSetting(GROUP_CACHE_KEY, JSON.stringify(groupCache));
          } catch (err) {
            if (!groupCacheWriteWarned) {
              groupCacheWriteWarned = true;
              ctx.logger?.warn?.(
                `[as-one] QQ 群登记表持久化失败（重启后需重新等群 @ 机器人）：${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
        };
        const loadGroupCache = () => {
          groupCache = parseGroupCache(readSetting(GROUP_CACHE_KEY));
          const legacy = parseLegacyGroupMap(readSetting(LEGACY_GROUP_MAP_KEY));
          if (Object.keys(legacy).length > 0) {
            groupCache = mergeLegacyGroupMap(groupCache, legacy);
            persistGroupCache();
            try {
              botSetting()?.delete?.(LEGACY_GROUP_MAP_KEY);
            } catch {
            }
            ctx.logger?.info?.(
              `[as-one] 已把旧群映射（bot.channel.qqbot.groupMap）并入自动登记表，旧键不再使用`
            );
          }
        };
        loadGroupCache();
        const touchGroupCache = (openId) => {
          const id = String(openId ?? "").trim();
          if (id === "") return;
          const before = groupCache[id];
          groupCache = touchGroup(groupCache, id);
          if (groupCache[id] !== before) persistGroupCache();
        };
        let markdownWarned = false;
        const commandReply = (route, text) => {
          void Promise.resolve(channel.send(route, text)).catch((err) => {
            ctx.logger?.warn?.("[as-one] 指令绑定回执发送失败:", err);
          });
        };
        const readNotifyTargetsRaw = () => {
          try {
            return parseStoredNotifyTargets(readSetting(NOTIFY_TARGETS_SETTING_KEY)) ?? [];
          } catch {
            return [];
          }
        };
        const writeNotifyTargets = (targets) => {
          writeSetting(NOTIFY_TARGETS_SETTING_KEY, renderNotifyTargets(targets));
        };
        const ownerOpenId = () => String(readSetting(OWNER_OPENID_SETTING_KEY) ?? "").trim();
        const isOwner = (userId) => {
          const owner = ownerOpenId();
          return owner !== "" && owner === userId;
        };
        const bindingsPath = () => {
          const override = String(process.env[BINDINGS_ENV] ?? "").trim();
          return override !== "" ? override : join(asOneHome(process.env), "bot-bindings.json");
        };
        const writeBindings = (routeKey, sessionId, mode = "chat") => {
          try {
            const file = bindingsPath();
            let raw = {};
            try {
              raw = JSON.parse(readFileSync(file, "utf8"));
            } catch {
            }
            const parsed = parseBindings(raw);
            const list = parsed.bindings.filter((b) => b.route !== routeKey);
            if (sessionId !== null && sessionId !== "") {
              list.push({
                route: routeKey,
                session: sessionId,
                // batch5 §E2（用户 2026-12-01 定案）：默认模式按绑定场景定，
                // 不再硬编码 "chat"：主人私聊 → personal-assistant；
                // 他人私聊 / 群（经主人确认）→ group-assistant。
                mode,
                wakeWords: [],
                schedule: null
              });
            }
            writeFileSync(file, JSON.stringify({ ...raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}, bindings: list }, null, 2), "utf8");
            invalidateBindingsCache();
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] 指令绑定写 bindings 失败：${err instanceof Error ? err.message : String(err)}`
            );
          }
        };
        const parseBindingsSafe = () => {
          try {
            return parseBindings(JSON.parse(readFileSync(bindingsPath(), "utf8"))).bindings;
          } catch {
            return [];
          }
        };
        const sessionLabelOf = (id) => {
          const title = sessionTitleOf(id, process.env).trim();
          return title !== "" ? title : id;
        };
        const sessionQueryOf = () => {
          try {
            return ctx.get("sessionQuery");
          } catch {
            return void 0;
          }
        };
        const textPartsOf = (content) => Array.isArray(content) ? content.filter((p) => typeof p === "object" && p !== null).filter((p) => p.type === "text").map((p) => typeof p.text === "string" ? p.text : "").join("") : "";
        const lastAssistantTextOf = (events) => {
          for (let i = events.length - 1; i >= 0; i--) {
            const ev = events[i];
            if (!ev || typeof ev !== "object") continue;
            if (ev.type !== "assistant/message") continue;
            const text = textPartsOf(ev.data?.message?.content).trim();
            if (text !== "") return text;
          }
          return "";
        };
        let summaryBusy = false;
        const exactSessionId = (id) => {
          const want = String(id ?? "").trim();
          if (want === "") return false;
          const home = String(process.env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
          const sessionsDir = join(home, "sessions");
          let slugs = [];
          try {
            slugs = readdirSync(sessionsDir);
          } catch {
            return false;
          }
          for (const slug of slugs) {
            let entries = [];
            try {
              entries = readdirSync(join(sessionsDir, slug));
            } catch {
              continue;
            }
            if (entries.includes(want)) return true;
          }
          return false;
        };
        const pendingGroupBinds = /* @__PURE__ */ new Map();
        const handleGroupBindConfirmation = (frame) => {
          if (frame.messageType !== "private") return false;
          if (pendingGroupBinds.size === 0) return false;
          const owner = ownerOpenId();
          if (owner === "" || String(frame.userId ?? "") !== owner) return false;
          const now = Date.now();
          let pickedKey = "";
          let picked = null;
          for (const [key, entry] of pendingGroupBinds) {
            if (entry.expiresAt <= now) continue;
            if (!picked || entry.createdAt > picked.createdAt) {
              picked = entry;
              pickedKey = key;
            }
          }
          if (!picked) return false;
          clearTimeout(picked.timer);
          pendingGroupBinds.delete(pickedKey);
          const groupRoute = { kind: "group", id: pickedKey };
          const ownerRoute = { kind: "private", id: String(frame.userId ?? "") };
          const groupTail = pickedKey.slice(-6);
          const replyOwnerReceipt = (text) => {
            if (!picked.groupMsgId) {
              commandReply(ownerRoute, text);
              return;
            }
            void Promise.resolve(channel.send(ownerRoute, text, { replyTo: { msgId: picked.groupMsgId } })).catch((err) => {
              ctx.logger?.warn?.("[as-one] 群绑定私聊回执被动回复失败，回落主动消息:", err);
              void Promise.resolve(channel.send(ownerRoute, text)).catch(() => {
              });
            });
          };
          if (isGroupBindRefusal(String(frame.text ?? ""))) {
            commandReply(groupRoute, "❌ 主人拒绝了群绑定请求");
            replyOwnerReceipt(`❌ 已拒绝群绑定请求（群 ${groupTail}）`);
            return true;
          }
          writeBindings(chatKeyOf("group", pickedKey), picked.sessionId, "group-assistant");
          commandReply(groupRoute, `✅ 已绑定会话：${sessionLabelOf(picked.sessionId)}（消息会直接转发到该会话）`);
          replyOwnerReceipt(`✅ 群绑定成功：${sessionLabelOf(picked.sessionId)}（群 ${groupTail}，档位：群助理）`);
          return true;
        };
        const handleBindingCommand = (frame) => {
          const group = frame.messageType === "group";
          if (group && !frame.atBot) return false;
          const cmd = parseBindingCommand(String(frame.text ?? ""));
          if (cmd.kind === "none") return false;
          const routeKey = frameRoute(frame.messageType, frame.targetId, frame.userId);
          const kind = group ? "group" : "private";
          const id = group ? String(frame.targetId ?? "") : String(frame.userId || frame.targetId || "");
          const route = { kind, id };
          if (id === "") {
            commandReply(route, "⚠️ 无法识别当前路由");
            return true;
          }
          const actorId = String(frame.userId || frame.targetId || "");
          if (cmd.kind === "summary") {
            if (ownerOpenId() === "" || !isOwner(actorId)) {
              commandReply(route, "⛔ 仅主人可操作");
              return true;
            }
            if (summaryBusy) {
              commandReply(route, "⏳ 上一条总结还在生成，请稍后再试");
              return true;
            }
            const ref = cmd.ref.trim();
            let sessionId = "";
            if (ref !== "") {
              sessionId = exactSessionId(ref) ? ref : "";
              if (sessionId === "") {
                commandReply(route, "⚠️ 未找到该完整 session id");
                return true;
              }
            } else if (typeof frame.quotedText === "string") {
              const quotedText = String(frame.quotedText).trim();
              if (quotedText === "") {
                commandReply(route, "⚠️ 识别到引用但没解析出正文，请把这条反馈给开发者");
                return true;
              }
              const title = sessionTitleFromQuote(quotedText);
              if (title === "") {
                commandReply(route, `⚠️ 引用的不是会话完成通知：读到「${clipQuoteText(quotedText)}」`);
                return true;
              }
              const hits = searchSessions(title, process.env);
              const top = hits[0];
              if (!top || top.title.trim().toLowerCase() !== title.toLowerCase()) {
                commandReply(
                  route,
                  `⚠️ 引用文本没定位到会话：读到「${clipQuoteText(quotedText)}」，匹配到 ${hits.length} 条`
                );
                return true;
              }
              sessionId = top.id;
            } else {
              sessionId = parseBindingsSafe().find((b) => b.route === routeKey)?.session ?? "";
              if (sessionId === "") {
                commandReply(route, "⚠️ 当前路由未绑定会话，请发 #总结 <完整 session id>");
                return true;
              }
            }
            summaryBusy = true;
            void (async () => {
              try {
                const engine = sessionQueryOf();
                if (!engine) throw new Error("会话查询服务未就绪");
                const snapshot = await engine.readSession(sessionId);
                const summary = lastAssistantTextOf(snapshot.events ?? []);
                if (summary === "") throw new Error("该会话暂无助手回复");
                const title = sessionLabelOf(sessionId);
                const pngs = await renderMarkdownPages(summary, {
                  width: 760,
                  maxHeight: 3600,
                  title: `会话总结：${title}`
                });
                if (pngs.length === 0) throw new Error("渲染结果为空");
                const bot = channel;
                if (!bot?.sendImage) throw new Error("QQ 通道未就绪（无法发送图片）");
                for (const png of pngs) await bot.sendImage(route, png);
                commandReply(route, "📄 已生成会话总结图片");
              } catch (err) {
                const reason = err instanceof Error ? err.message : String(err);
                ctx.logger?.warn?.("[as-one] #总结 失败:", reason);
                const unavailable = reason.includes("缺少依赖") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("未找到可用中文字体") || reason.includes("字体注册失败") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("发送失败") || reason.includes("QQ 通道未就绪") ? `❌ 会话总结图片发送失败：${reason}` : `❌ 会话总结图片渲染失败：${reason}`;
                commandReply(route, unavailable);
              } finally {
                summaryBusy = false;
              }
            })();
            return true;
          }
          if (group && cmd.kind === "bind") {
            if (parseBindingsSafe().some((b) => b.route === routeKey)) {
              commandReply(route, "⛔ 该群已绑定会话，如需更换请在 DSH 设置页解绑");
              return true;
            }
            if (cmd.sessionRef !== "") {
              const ownerId = ownerOpenId();
              if (ownerId === "") {
                commandReply(route, "⚠️ 主人未绑定，无法发起群绑定确认（请先在私聊发 #绑定 <凭证> 认主）");
                return true;
              }
              if (!exactSessionId(cmd.sessionRef)) {
                commandReply(route, "⚠️ 未找到该完整 session id");
                return true;
              }
              const prev = pendingGroupBinds.get(id);
              if (prev) clearTimeout(prev.timer);
              const entry = {
                sessionId: cmd.sessionRef,
                actorId,
                expiresAt: Date.now() + GROUP_BIND_CONFIRM_TTL_MS,
                createdAt: Date.now(),
                groupMsgId: frame.messageId,
                timer: setTimeout(() => {
                  const cur = pendingGroupBinds.get(id);
                  if (cur !== entry) return;
                  pendingGroupBinds.delete(id);
                  commandReply(
                    { kind: "group", id },
                    "⏰ 确认超时，绑定请求已失效，请重新发送 #绑定 <完整 session id>"
                  );
                }, GROUP_BIND_CONFIRM_TTL_MS)
              };
              entry.timer.unref?.();
              pendingGroupBinds.set(id, entry);
              void Promise.resolve(
                // 主动推送（replyTo "none"）：确认请求不是对某条消息的回复，不能挂 msg_id。
                channel.send({ kind: "private", id: ownerId }, buildGroupBindConfirmText(id, cmd.sessionRef), {
                  replyTo: "none"
                })
              ).catch((err) => {
                ctx.logger?.warn?.("[as-one] 群绑定确认请求发送失败:", err);
              });
              commandReply(route, "⏳ 已向主人发送确认请求（5 分钟内有效）");
              return true;
            }
          }
          const owner = ownerOpenId();
          let justClaimed = false;
          if (owner === "") {
            if (group) {
              commandReply(route, "⚠️ 请先在私聊里发 #绑定 <凭证> 认主（群里的成员标识与私聊 openid 不同源）");
              return true;
            }
            if (readNotifyTargetsRaw().length > 0) {
              commandReply(route, "⛔ 仅主人可操作");
              return true;
            }
            if (cmd.kind !== "bind" || !isBindingCredentialValid(cmd.sessionRef, process.env)) {
              if (String(process.env.one_api_key ?? "").trim() === "") {
                ctx.logger?.warn?.("[as-one] 首次绑定被拒：one_api_key 未配置");
              }
              commandReply(route, "⛔ 凭证无效");
              return true;
            }
            writeSetting(OWNER_OPENID_SETTING_KEY, actorId);
            justClaimed = true;
          } else if (!isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          const targets = readNotifyTargetsRaw();
          if (!targets.some((t) => t.kind === kind && t.id === id)) {
            targets.push({ kind, id });
          }
          writeNotifyTargets(targets);
          if (cmd.sessionRef === "" || justClaimed) {
            commandReply(route, "✅ 已登记通知目标（未绑定会话）");
            return true;
          }
          if (!exactSessionId(cmd.sessionRef)) {
            commandReply(route, "⚠️ 未找到该完整 session id");
            return true;
          }
          const defaultMode = group ? "group-assistant" : isOwner(actorId) ? "personal-assistant" : "group-assistant";
          writeBindings(routeKey, cmd.sessionRef, defaultMode);
          commandReply(route, `✅ 已绑定会话：${sessionLabelOf(cmd.sessionRef)}（消息会直接转发到该会话）`);
          return true;
        };
        const sentAt = /* @__PURE__ */ new Map();
        const RECALL_WINDOW_MS = 115e3;
        const rememberSent = (messageId) => {
          sentAt.set(messageId, Date.now());
          const cutoff = Date.now() - RECALL_WINDOW_MS;
          for (const [id, at] of sentAt) if (at < cutoff) sentAt.delete(id);
        };
        const markdownEnabled = () => {
          try {
            return parseEnabledFlag(core.runtime.db.botSetting.get("bot.channel.qqbot.markdown")?.v, true);
          } catch {
            return true;
          }
        };
        const sendMediaFromBytes = async (target, kind, bytes, fileName) => {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return {};
          }
          if (bytes.byteLength > QQBOT_BINARY_UPLOAD_LIMIT) {
            throw new Error(
              `QQ 官方机器人：二进制直传上限 5MB，当前 ${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB（大文件需走分片上传，本实现未接）`
            );
          }
          const token = await ensureAccessToken();
          const auth = {
            Authorization: `QQBot ${token}`,
            "X-Union-Appid": credential.appId,
            "Content-Type": "application/json"
          };
          const name2 = fileName ?? (kind === "image" ? "image.png" : "file.bin");
          const base64 = Buffer.from(bytes).toString("base64");
          const uploaded = await fetchJson(uploadMediaUrl(target), {
            method: "POST",
            headers: auth,
            body: JSON.stringify(uploadMediaByBinaryBody(name2, QQBOT_FILE_TYPE[kind], base64))
          });
          const { fileInfo } = parseUploadResponse(uploaded);
          const resp = await fetchJson(sendUrl(target), {
            method: "POST",
            headers: auth,
            body: JSON.stringify(sendMediaBody(fileInfo))
          });
          parseSendResponse(resp);
          const messageId = parseSentMessageId(resp);
          if (messageId !== void 0) rememberSent(messageId);
          return messageId !== void 0 ? { messageId } : {};
        };
        const warnOfflineOnce = () => {
          if (warnedOffline) return;
          warnedOffline = true;
          ctx.logger?.warn?.("[as-one] QQ 官方机器人通道未就绪；消息已丢弃");
        };
        const ensureAccessToken = async () => {
          const now = Date.now();
          if (accessToken !== null && now < accessTokenExpiryMs) return accessToken;
          const resp = await fetchJson(QQBOT_ACCESS_TOKEN_URL, {
            method: "POST",
            headers: { "Content-Type": "application/json" },
            body: JSON.stringify({ appId: credential.appId, clientSecret: credential.secret })
          });
          const parsed = parseAccessTokenResponse(resp);
          accessToken = parsed.accessToken;
          accessTokenExpiryMs = now + Math.max(60, parsed.expiresInSec - 300) * 1e3;
          return accessToken;
        };
        const identityStore = new IdentityStore({
          db: { botIdentity: core.runtime.db.botIdentity },
          fetchInfo: async (kind, openid, token) => {
            const path = kind === "group" ? "groups" : "users";
            const body = await fetchJson(`${QQBOT_API_BASE}/v2/${path}/${encodeURIComponent(openid)}/info`, {
              method: "GET",
              headers: { Authorization: `QQBot ${token}` }
            });
            if (body && typeof body === "object" && "err_code" in body) {
              const err = body;
              if (err.err_code === 40184001) throw new IdentityNoFriendError(err.err_message ?? "对方不是机器人好友");
              throw new Error(`QQ 官方机器人：${path} 信息接口错误 ${err.err_code} ${err.err_message ?? ""}`.trim());
            }
            const info = body ?? {};
            return {
              nickname: kind === "group" ? info.group_name?.trim() || null : info.username?.trim() || null,
              avatar: typeof info.avatar === "string" && info.avatar ? info.avatar : null,
              allowProactiveMsg: typeof info.allow_proactive_msg === "number" ? info.allow_proactive_msg : null
            };
          },
          tokenProvider: ensureAccessToken,
          logger: ctx.logger
        });
        const stopHeartbeat = () => {
          if (heartbeatTimer !== null) {
            clearInterval(heartbeatTimer);
            heartbeatTimer = null;
          }
        };
        const startHeartbeat = () => {
          stopHeartbeat();
          heartbeatTimer = setInterval(() => {
            if (!socket || socket.readyState !== SOCKET_OPEN) return;
            try {
              socket.send(JSON.stringify(buildHeartbeat(lastSeq)));
            } catch {
            }
          }, heartbeatMs);
          heartbeatTimer.unref?.();
        };
        const sendIdentify = async () => {
          if (!socket || socket.readyState !== SOCKET_OPEN) return;
          try {
            const token = await ensureAccessToken();
            socket.send(JSON.stringify(buildIdentify(token)));
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] QQ 官方机器人鉴权失败：${err instanceof Error ? err.message : String(err)}`
            );
            try {
              socket?.close();
            } catch {
            }
          }
        };
        const recordSeen = (frame) => {
          const key = `${frame.messageType}:${frame.targetId}`;
          if (seen.has(key)) seen.delete(key);
          seen.set(key, { kind: frame.messageType });
          while (seen.size > MAX_SEEN_TARGETS) {
            const oldest = seen.keys().next().value;
            if (oldest === void 0) break;
            seen.delete(oldest);
          }
          if (frame.messageType === "group") touchGroupCache(frame.targetId);
        };
        const onOpen = () => {
          reconnectBackoff = RECONNECT_BASE_MS;
          warnedOffline = false;
          ctx.logger?.info?.("[as-one] QQ 官方机器人网关已连接，等待 Hello");
        };
        const onMessage = async (event) => {
          const data = event?.data;
          if (typeof data !== "string") return;
          let parsed;
          try {
            parsed = JSON.parse(data);
          } catch {
            return;
          }
          if (!parsed || typeof parsed !== "object") return;
          const obj = parsed;
          if (typeof obj.s === "number") lastSeq = obj.s;
          const op = obj.op;
          if (op === 10) {
            const d = obj.d !== null && typeof obj.d === "object" ? obj.d : null;
            const interval = Number(d?.heartbeat_interval);
            heartbeatMs = Number.isFinite(interval) && interval > 0 ? interval : QQBOT_DEFAULT_HEARTBEAT_MS;
            void sendIdentify();
            return;
          }
          if (op === 11) return;
          if (op === 7) {
            ctx.logger?.info?.("[as-one] QQ 官方机器人网关要求重连（op=7）");
            try {
              socket?.close();
            } catch {
            }
            return;
          }
          if (op === 9) {
            ready = false;
            ctx.logger?.warn?.("[as-one] QQ 官方机器人鉴权被拒（invalid session），请核对 appId/secret/intents");
            try {
              socket?.close();
            } catch {
            }
            return;
          }
          if (op === 0 && obj.t === "READY") {
            const d = obj.d !== null && typeof obj.d === "object" ? obj.d : null;
            const user = d?.user !== null && typeof d?.user === "object" ? d.user : null;
            botId = user && (typeof user.id === "string" || typeof user.id === "number") ? String(user.id) : botId;
            ready = true;
            warnedOffline = false;
            startHeartbeat();
            ctx.logger?.info?.(`[as-one] QQ 官方机器人已就绪 bot=${botId ?? "?"}`);
            return;
          }
          const frame = parseGatewayEvent(obj, { logger: ctx.logger });
          if (frame) {
            recordSeen(frame);
            if (frame.messageId !== void 0) {
              recordInboundMessageId(frame.messageType, frame.targetId, frame.messageId);
              identityStore.registerInbound(frame.messageType, frame.targetId);
            }
            await enrichFrameImages(frame, { keep: mediaKeep(), logger: ctx.logger });
            if (handleGroupBindConfirmation(frame)) return;
            if (handleBindingCommand(frame)) return;
            emitter.emit("asOne:bot-message", frame);
            return;
          }
          const interaction = parseInteractionEvent(obj);
          if (interaction) emitter.emit("asOne:bot-interaction", interaction);
        };
        const onClose = () => {
          socket = null;
          ready = false;
          stopHeartbeat();
          if (disposed) return;
          warnOfflineOnce();
          const delay = reconnectBackoff;
          reconnectBackoff = Math.min(reconnectBackoff * 2, RECONNECT_MAX_MS);
          reconnectTimer = setTimeout(connect, delay);
        };
        const onError = () => {
          warnOfflineOnce();
        };
        const connect = () => {
          if (disposed) return;
          reconnectTimer = null;
          const ws = new MiniWebSocket(QQBOT_GATEWAY_URL);
          socket = ws;
          ws.on("open", onOpen);
          ws.on("message", (m) => {
            void onMessage({ data: m.data });
          });
          ws.on("close", onClose);
          ws.on("error", onError);
        };
        channel = {
          async send(target, text, opts) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return;
            }
            const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
            const token = await ensureAccessToken();
            const body = JSON.stringify(
              reply.msgId !== void 0 ? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq } : sendBody(text)
            );
            const resp = await fetchJson(sendUrl(target), {
              method: "POST",
              headers: {
                Authorization: `QQBot ${token}`,
                "X-Union-Appid": credential.appId,
                "Content-Type": "application/json"
              },
              body
            });
            parseSendResponse(resp);
          },
          status() {
            return { connected: ready && !!socket && socket.readyState === SOCKET_OPEN, qq: botId };
          },
          async recentHistory() {
            throw new Error("QQ 官方机器人不支持历史消息拉取");
          },
          async listBotTargets() {
            const friends = [];
            const groups = [];
            for (const [key, meta] of seen) {
              const id = key.slice(key.indexOf(":") + 1);
              if (meta.kind === "group") {
                groups.push({ id, name: id, remark: "", groupName: id });
              } else {
                friends.push({ id, name: id, remark: "", nickname: id });
              }
            }
            return {
              friends,
              groups,
              connected: ready && !!socket && socket.readyState === SOCKET_OPEN,
              qq: botId
            };
          },
          // ---- 能力拓展（用户 2026-12-01 定案，docs/qqbot-capabilities-impl-task.md）----
          /**
           * 群成员列表（官方 `GET /v2/groups/{group_openid}/members`，每次最多 30 条，
           * `next_cursor` 空串=末页）。本接口是**白名单能力**（无权限回 11253），
           * 失败/无权限一律返回 null 并 warn 一次，不抛（下游降级为只发汇总）。
           *
           * groupId 可以是自动登记表里的 group_openid，或本身已是 openid 形态（直传）；
           * 纯数字群号且未登记 → null + warn（提示等该群 @ 一次机器人，**不猜**）。
           * 用户 2026-12-01 定案 batch3 §A：映射改自动维护，不再读人工 JSON。
           */
          async listGroupMembers(groupId) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return null;
            }
            const openId = resolveGroupOpenId(groupId, groupCache);
            if (openId === null) {
              if (!groupMapWarned) {
                groupMapWarned = true;
                ctx.logger?.warn?.(
                  `[as-one] QQ 官方机器人：群 ${groupId} 尚未登记 group_openid，无法取成员 —— 等该群 @ 机器人一次即可自动登记（无需手工配置）`
                );
              }
              return null;
            }
            touchGroupCache(openId);
            try {
              const token = await ensureAccessToken();
              const out = [];
              let cursor = "";
              for (let page = 0; page < 20; page += 1) {
                const resp = await fetchJson(groupMembersUrl(openId, cursor), {
                  method: "GET",
                  headers: { Authorization: `QQBot ${token}`, "X-Union-Appid": credential.appId }
                });
                parseSendResponse(resp);
                const parsed = parseGroupMembersResponse(resp);
                for (const m of parsed.members) {
                  out.push(m.name !== void 0 ? { id: m.id, name: m.name } : { id: m.id });
                }
                if (parsed.nextCursor === "") break;
                cursor = parsed.nextCursor;
              }
              return out;
            } catch (err) {
              if (!membersWarned) {
                membersWarned = true;
                ctx.logger?.warn?.(
                  `[as-one] QQ 官方机器人群成员列表不可用（通常是无 11253 白名单权限）：${err instanceof Error ? err.message : String(err)}`
                );
              }
              return null;
            }
          },
          /**
           * Markdown 回复（官方 msg_type=2，`markdown.content`）。
           * 2026/04/23 起单聊/群聊自定义 Markdown 全量开放，但仍可能受机器人权限影响，
           * 失败自动降级为纯文本重发（用户 2026-12-01 定案）。
           */
          async sendMarkdown(target, text) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            if (!markdownEnabled()) {
              await channel.send(target, text);
              return {};
            }
            const token = await ensureAccessToken();
            try {
              const resp = await fetchJson(sendUrl(target), {
                method: "POST",
                headers: {
                  Authorization: `QQBot ${token}`,
                  "X-Union-Appid": credential.appId,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify(sendMarkdownBody(text))
              });
              parseSendResponse(resp);
              const messageId = parseSentMessageId(resp);
              if (messageId !== void 0) rememberSent(messageId);
              return messageId !== void 0 ? { messageId } : {};
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] QQ 官方机器人 Markdown 发送失败，降级纯文本：${err instanceof Error ? err.message : String(err)}`
              );
              await channel.send(target, text);
              return {};
            }
          },
          /**
           * 带内联键盘按钮的消息（用户 2026-12-01 定案 §4）：msg_type=0 + content + keyboard，
           * 或 markdown 开启时挂 msg_type=2（官方 keyboard 结构见 buildKeyboard）。
           * 与 sendMarkdown 不同：这里**失败不降级**（按钮语义降级就丢了），如实抛给调用方。
           */
          async sendWithButtons(target, text, buttons) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            if (buttons.length === 0) throw new Error("QQ 官方机器人：sendWithButtons 至少需要一个按钮");
            const token = await ensureAccessToken();
            const body = sendWithButtonsBody(text, buttons, { markdown: markdownEnabled() });
            const resp = await fetchJson(sendUrl(target), {
              method: "POST",
              headers: {
                Authorization: `QQBot ${token}`,
                "X-Union-Appid": credential.appId,
                "Content-Type": "application/json"
              },
              body: JSON.stringify(body)
            });
            parseSendResponse(resp);
            const messageId = parseSentMessageId(resp);
            if (messageId !== void 0) rememberSent(messageId);
            return messageId !== void 0 ? { messageId } : {};
          },
          /**
           * 图文卡片（用户 2026-12-01 定案 §5）：msg_type=8 + `card`（image_text）。
           * 失败如实抛错（卡片没有纯文本等价物，不假装成功）。
           */
          async sendCard(target, card) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            const token = await ensureAccessToken();
            const resp = await fetchJson(sendUrl(target), {
              method: "POST",
              headers: {
                Authorization: `QQBot ${token}`,
                "X-Union-Appid": credential.appId,
                "Content-Type": "application/json"
              },
              body: JSON.stringify(sendCardBody(card))
            });
            parseSendResponse(resp);
            const messageId = parseSentMessageId(resp);
            if (messageId !== void 0) rememberSent(messageId);
            return messageId !== void 0 ? { messageId } : {};
          },
          /**
           * 发图片：先 `POST /v2/{users|groups}/{openid}/files`（二进制直传）
           * 拿 file_info，再 msg_type=7 发送。
           * 用户 2026-12-01 定案：>5MB 的分片上传暂不做，超限如实抛错（见 sendMediaFromBytes）。
           */
          async sendImage(target, png) {
            return sendMediaFromBytes(target, "image", png);
          },
          async sendFile(target, name2, bytes) {
            return sendMediaFromBytes(target, "file", bytes, name2);
          },
          /** 撤回（官方限 2 分钟内；超时上游报错，这里如实抛）。 */
          async recall(target, messageId) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return;
            }
            const token = await ensureAccessToken();
            const resp = await fetchJson(recallUrl(target, messageId), {
              method: "DELETE",
              headers: { Authorization: `QQBot ${token}`, "X-Union-Appid": credential.appId }
            });
            parseSendResponse(resp);
            sentAt.delete(messageId);
          },
          /**
           * 强制回查昵称/群名（用户 2026-12-03 m18599 定案：chat 自动会话标题后台补昵称）。
           * 忽略 TTL 与 no_friend 闸；拿不到返回 null（不抛，调用方保持降级标题）。
           */
          async resolveBotIdentity(kind, openid) {
            if (!ready) return null;
            return identityStore.resolveOnce(kind, openid);
          }
        };
        ctx.provide("asOneBotChannel", channel);
        ctx.provide("asOneBotConfig", botConfig);
        const runtime = core.runtime;
        if (runtime) {
          runtime.botChannel = channel;
          runtime.botIdentity = {
            refresh: (known) => identityStore.refreshAll(known)
          };
        }
        if (credential.appId === "" || credential.secret === "") {
          ctx.logger?.warn?.(
            "[as-one] QQ 官方机器人凭据未配置（bot.channel.qqbot.appId/secret），通道不连接"
          );
        } else {
          connect();
        }
        return () => {
          disposed = true;
          ready = false;
          stopHeartbeat();
          if (reconnectTimer !== null) clearTimeout(reconnectTimer);
          for (const [type, listener] of [
            ["open", onOpen],
            ["message", onMessage],
            ["close", onClose],
            ["error", onError]
          ]) {
            socket?.off(type, listener);
          }
          socket?.close();
          socket = null;
        };
      } catch (err) {
        if (channel === null) {
          ctx.provide("asOneBotChannel", {
            send: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            status: () => ({ connected: false, qq: null }),
            recentHistory: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            listBotTargets: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            listGroupMembers: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendImage: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendFile: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendMarkdown: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendWithButtons: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendCard: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            recall: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            resolveBotIdentity: () => Promise.resolve(null)
          });
        }
        ctx.logger?.warn?.(
          `[as-one] bot channel init failed, channel stays not-ready (restart DSH to recover): ${err.message ?? String(err)}`
        );
        return () => {
        };
      }
    },
    "as-one-bot-channel"
  );
}
export {
  apply,
  backdateInboundForTest,
  buildSendBody,
  enrichFrameImages,
  inject,
  name,
  pruneMediaDir,
  recordInboundMessageId,
  resetReplyStateForTest,
  resolveQqbotCredential,
  resolveReply,
  sessionTitleFromQuote
};
//# sourceMappingURL=bot-channel.js.map
