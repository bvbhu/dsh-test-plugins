// core/bot-identity.ts
var IDENTITY_TTL_MS = 7 * 24 * 60 * 60 * 1e3;
var IDENTITY_UNKNOWN_RETRY_MS = 30 * 60 * 1e3;
var IDENTITY_QPS_INTERVAL_MS = 100;
var IdentityNoFriendError = class extends Error {
};
function identityKeyOf(kind, openid) {
  return `${kind}:${openid}`;
}
function isIdentityUsable(row, now = Date.now()) {
  return row?.state === "ok" && now - row.updated_at < IDENTITY_TTL_MS;
}
function canRetryIdentity(row, now = Date.now()) {
  if (!row) return true;
  return row.state === "unknown" && now - row.updated_at >= IDENTITY_UNKNOWN_RETRY_MS;
}
function targetLabelOf(row) {
  const nickname = row?.nickname?.trim();
  if (nickname) return nickname;
  const openid = row?.openid;
  if (!openid) return "";
  const short = openid.slice(-6);
  return row?.kind === "group" ? `群 ${short}` : `好友 ${short}`;
}
var IdentityStore = class {
  constructor(deps) {
    this.deps = deps;
  }
  deps;
  queue = Promise.resolve();
  inflight = /* @__PURE__ */ new Map();
  warned = /* @__PURE__ */ new Set();
  /** 上次请求发出时刻(QPS 间隔用)。 */
  lastFetchAtMs = 0;
  /** 入站登记(fire-and-forget):ok 新鲜/no_friend/unknown 未到 30 分钟直接跳过。 */
  registerInbound(kind, openid) {
    const key = identityKeyOf(kind, openid);
    const existing = this.deps.db.botIdentity.get(kind, openid);
    if (isIdentityUsable(existing)) return;
    if (existing?.state === "no_friend") return;
    if (!canRetryIdentity(existing)) return;
    void this.enqueue(key, () => this.fetchOne(kind, openid)).catch((err) => {
      this.deps.logger?.warn?.(
        `[as-one] 身份登记队列异常（${kind}/${openid.slice(-6)}）：${err instanceof Error ? err.message : String(err)}`
      );
    });
  }
  /**
   * 面板「刷新昵称」:强制回查全部已知 openid(忽略 TTL,no_friend 也重试一次)。
   * knownOpenids:来自 bot_setting(主人 + 通知目标)+ 绑定表 route 的 openid
   * 列表——表里没有的也会登记并查询,避免表空时 refreshed=0(用户 m18681 反馈)。
   * 返回汇总:refreshed=成功更新行数,failed=失败行数(错误只在 warn 里)。
   */
  async refreshAll(knownOpenids) {
    const seen = /* @__PURE__ */ new Set();
    const targets = [];
    for (const row of this.deps.db.botIdentity.list()) {
      const key = identityKeyOf(row.kind, row.openid);
      if (!seen.has(key)) {
        seen.add(key);
        targets.push({ kind: row.kind, openid: row.openid });
      }
    }
    if (knownOpenids) {
      for (const item of knownOpenids) {
        const key = identityKeyOf(item.kind, item.openid);
        if (!seen.has(key)) {
          seen.add(key);
          targets.push({ kind: item.kind, openid: item.openid });
        }
      }
    }
    let refreshed = 0;
    let failed = 0;
    for (const item of targets) {
      const key = identityKeyOf(item.kind, item.openid);
      const updated = await this.enqueue(
        key,
        () => this.fetchOne(item.kind, item.openid, true)
      );
      if (updated) refreshed++;
      else failed++;
    }
    return { ok: failed === 0, refreshed, failed };
  }
  /**
   * 强制回查单个 openid(忽略 TTL,no_friend 也重试一次;用户 2026-12-03 m18599:
   * chat 自动会话标题后台补昵称)。返回 { nickname } 或 null(查询失败/no_friend/
   * 通道异常);不抛——调用方按拿不到处理。
   */
  async resolveOnce(kind, openid) {
    try {
      await this.enqueue(
        identityKeyOf(kind, openid),
        () => this.fetchOne(kind, openid, true)
      );
      const row = this.deps.db.botIdentity.get(kind, openid);
      const nickname = row?.nickname?.trim();
      return nickname ? { nickname } : null;
    } catch {
      return null;
    }
  }
  /** 串行 + 单飞:同 key 复用进行中的 promise;不同 key 也排队保序。 */
  enqueue(key, task) {
    const previous = this.queue;
    let release;
    const gate = new Promise((resolve) => release = resolve);
    this.queue = previous.then(() => gate);
    const existing = this.inflight.get(key);
    if (existing) {
      this.queue = this.queue.then(() => existing);
      return existing;
    }
    const run = (async () => {
      await previous;
      try {
        return await task();
      } finally {
        release();
        this.inflight.delete(key);
      }
    })();
    this.inflight.set(key, run);
    return run;
  }
  /**
   * 回查一个 openid;ignoreTtl(面板刷新)时 no_friend/unknown 也重试。
   * 返回是否真的写库(跳过的不算)。
   */
  async fetchOne(kind, openid, ignoreTtl = false) {
    const row = this.deps.db.botIdentity.get(kind, openid);
    if (!ignoreTtl) {
      if (isIdentityUsable(row)) return false;
      if (row?.state === "no_friend") return false;
      if (!canRetryIdentity(row)) return false;
    }
    const wait = IDENTITY_QPS_INTERVAL_MS - (Date.now() - this.lastFetchAtMs);
    if (wait > 0) await new Promise((r) => setTimeout(r, wait));
    this.lastFetchAtMs = Date.now();
    try {
      const token = await this.deps.tokenProvider();
      const info = await this.deps.fetchInfo(kind, openid, token);
      this.deps.db.botIdentity.set({
        kind,
        openid,
        nickname: info.nickname,
        avatar: info.avatar,
        allow_proactive_msg: info.allowProactiveMsg,
        state: "ok",
        source: ignoreTtl ? "api" : "event",
        updated_at: Date.now()
      });
      return true;
    } catch (err) {
      if (err instanceof IdentityNoFriendError) {
        this.deps.db.botIdentity.set({
          kind,
          openid,
          nickname: row?.nickname ?? null,
          avatar: row?.avatar ?? null,
          allow_proactive_msg: row?.allow_proactive_msg ?? null,
          state: "no_friend",
          source: ignoreTtl ? "api" : "event",
          updated_at: Date.now()
        });
        return false;
      }
      const key = identityKeyOf(kind, openid);
      if (!this.warned.has(key)) {
        this.warned.add(key);
        this.deps.logger?.warn?.(
          `[as-one] bot_identity 回查失败(${kind} ${openid.slice(-6)}):${err instanceof Error ? err.message : String(err)}`
        );
      }
      this.deps.db.botIdentity.set({
        kind,
        openid,
        nickname: row?.nickname ?? null,
        avatar: row?.avatar ?? null,
        allow_proactive_msg: row?.allow_proactive_msg ?? null,
        state: "unknown",
        source: ignoreTtl ? "api" : "event",
        updated_at: Date.now()
      });
      return false;
    }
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
  const name = QQ_FACE_NAMES[faceId];
  if (name !== void 0) return `【表情: ${name}】`;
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
    const name = QQ_FACE_NAMES[id];
    return name !== void 0 ? `【表情: ${name}】` : "【表情】";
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
var QQBOT_MENU_SWITCH_IDS = ["notify"];
function safeDecode(text) {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}
function decodeSceneExt(scene) {
  if (!scene || typeof scene !== "object") return "";
  const ext = scene.ext;
  if (typeof ext !== "string" || ext === "") return "";
  return safeDecode(ext);
}
function sceneExtPairs(scene) {
  if (!scene || typeof scene !== "object") return [];
  const ext = scene.ext;
  if (Array.isArray(ext)) return ext.filter((it) => typeof it === "string");
  if (typeof ext !== "string" || ext === "") return [];
  return safeDecode(ext).split("&");
}
function parseSceneExt(scene) {
  const decoded = decodeSceneExt(scene);
  if (decoded === "") return { notify: false, switches: [], isSwitchEvent: false };
  const on = /* @__PURE__ */ new Set();
  for (const pair of decoded.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    if (value !== "1" || key === "") continue;
    on.add(key);
  }
  const switches = QQBOT_MENU_SWITCH_IDS.filter((id) => on.has(id));
  return {
    notify: switches.includes("notify"),
    switches,
    // 只要出现本插件认识的 switch 键，就算菜单开关事件
    // （将来加别的 switch_id 时在 QQBOT_MENU_SWITCH_IDS 里登记即可）。
    isSwitchEvent: switches.length > 0
  };
}
function parseMessageIdx(scene) {
  for (const pair of sceneExtPairs(scene)) {
    const text = safeDecode(pair).trim();
    const eq = text.indexOf("=");
    if (eq <= 0) continue;
    if (text.slice(0, eq).trim() !== "msg_idx") continue;
    const value = text.slice(eq + 1).trim();
    if (value !== "") return value;
  }
  return void 0;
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
  const scene = parseSceneExt(d.message_scene);
  const emptyBodySwitchOff = p.t === "C2C_MESSAGE_CREATE" && content === "" && attachments.length === 0 && scene.switches.length === 0;
  const isSwitchEvent = scene.isSwitchEvent || emptyBodySwitchOff;
  const extras = {
    ...attachments.length > 0 ? { attachments } : {},
    ...messageId !== void 0 ? { messageId } : {},
    ...quote.quoted ? { quotedText: quote.text } : {},
    ...quote.userId !== "" ? { quotedUserId: quote.userId } : {},
    // 开关事件才带这两项，避免给所有帧塞无意义字段。
    ...isSwitchEvent ? { switches: scene.switches, notify: scene.notify } : {}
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
function withReplyFields(body, reply) {
  if (reply === null || reply === void 0 || reply.msgId === void 0 || reply.msgId === "") return body;
  return { ...body, msg_id: reply.msgId, msg_seq: reply.seq };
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
function sendMediaBody(fileInfo, reply) {
  return withReplyFields({ msg_type: 7, media: { file_info: fileInfo } }, reply);
}
function sendMarkdownBody(content, reply) {
  return withReplyFields({ msg_type: 2, markdown: { content } }, reply);
}
function sendCardBody(card, reply) {
  return withReplyFields({
    msg_type: 8,
    card: {
      type: card.type ?? "image_text",
      title: card.title,
      content: card.content,
      ...card.image !== void 0 ? { image: card.image } : {},
      ...card.link !== void 0 ? { link: card.link } : {},
      ...card.subtitle !== void 0 ? { subtitle: card.subtitle } : {}
    }
  }, reply);
}
function buildKeyboard(buttons) {
  const rows = [];
  const rowIndex = /* @__PURE__ */ new Map();
  for (const b of buttons) {
    const key = typeof b.row === "number" && Number.isFinite(b.row) ? Math.trunc(b.row) : 0;
    let at = rowIndex.get(key);
    if (at === void 0) {
      at = rows.length;
      rowIndex.set(key, at);
      rows.push([]);
    }
    const action = {
      type: b.callback === true ? 1 : 2,
      permission: { type: 2 },
      data: b.data,
      unsupport_tips: b.unsupportTips ?? "当前版本不支持该操作，请升级 QQ"
    };
    if (b.callback === true && typeof b.groupId === "string" && b.groupId !== "") {
      action.group_id = b.groupId;
    }
    rows[at].push({
      id: b.id,
      render_data: {
        label: b.label,
        visited_label: b.visitedLabel ?? b.label,
        style: b.style ?? 0
      },
      action
    });
  }
  return { content: { rows: rows.map((buttonsInRow) => ({ buttons: buttonsInRow })) } };
}
function sendWithButtonsBody(text, buttons, opts = {}) {
  const keyboard = buildKeyboard(buttons);
  if (opts.markdown === true) {
    return { ...sendMarkdownBody(text, opts.reply), keyboard };
  }
  return withReplyFields({ msg_type: 0, content: text, keyboard }, opts.reply);
}
function interactionAckUrl(interactionId) {
  return `${QQBOT_API_BASE}/interactions/${encodeURIComponent(interactionId)}`;
}
function interactionAckBody(code = 0) {
  return { code };
}
function recallUrl(target, messageId, hideTip = false) {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/messages/${encodeURIComponent(messageId)}?hidetip=${hideTip}`;
}
var QQBOT_PANEL_SCOPES = ["c2c", "group"];
var PANEL_FULLWIDTH_RE = /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;
function panelCharWidth(char) {
  return PANEL_FULLWIDTH_RE.test(char) ? 2 : 1;
}
function clipPanelText(text, max) {
  const chars = Array.from(String(text ?? "").trim().replace(/\s+/g, " "));
  const out = [];
  let width = 0;
  for (const char of chars) {
    const w = panelCharWidth(char);
    if (width + w > max) break;
    out.push(char);
    width += w;
  }
  return out.join("");
}
function panelListUrl(scope) {
  return `${QQBOT_API_BASE}/v2/panels?scope=${scope}`;
}
function panelErrorOf(resp) {
  if (!resp || typeof resp !== "object") return null;
  const r = resp;
  const code = typeof r.err_code === "number" ? r.err_code : typeof r.errcode === "number" ? r.errcode : void 0;
  if (code === void 0) return null;
  return { code, message: typeof r.err_message === "string" ? r.err_message : typeof r.message === "string" ? r.message : "" };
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
  const scene = typeof d.scene === "string" ? d.scene.trim().toLowerCase() : "";
  const chatTypeRaw = d.chat_type;
  const chatTypeNum = typeof chatTypeRaw === "number" ? chatTypeRaw : typeof chatTypeRaw === "string" && /^\d+$/.test(chatTypeRaw.trim()) ? Number(chatTypeRaw.trim()) : void 0;
  const chatTypeStr = typeof chatTypeRaw === "string" ? chatTypeRaw.trim().toLowerCase() : "";
  const isGroup = scene === "group" || chatTypeNum === 1 || chatTypeStr === "group" || // 兜底：官方群交互一定带 group_openid；没有 scene/chat_type 时按它判。
  chatTypeNum === void 0 && chatTypeStr === "" && typeof d.group_openid === "string";
  const messageType = isGroup ? "group" : "private";
  const groupOpenId = typeof d.group_openid === "string" ? d.group_openid : "";
  const userOpenId = typeof d.user_openid === "string" ? d.user_openid : "";
  const targetId = messageType === "group" ? groupOpenId : userOpenId;
  if (targetId === "") return null;
  const clickerOpenId = userOpenId !== "" ? userOpenId : typeof d.group_member_openid === "string" && d.group_member_openid !== "" ? d.group_member_openid : typeof d.member_openid === "string" ? d.member_openid : "";
  return {
    id,
    data,
    userId: clickerOpenId === "" ? targetId : clickerOpenId,
    targetId,
    messageType
  };
}
function menuUrl() {
  return `${QQBOT_API_BASE}/v2/menu`;
}
function buildGatewayMenu() {
  return [
    { type: "send_message", name: "会话列表", data: "/列表" },
    { type: "send_message", name: "总结", data: "/总结" },
    { type: "switch", name: "接收通知", switch: { switch_id: "notify", default: false } }
  ];
}
function menuErrorOf(resp) {
  return panelErrorOf(resp);
}

export {
  IdentityNoFriendError,
  targetLabelOf,
  IdentityStore,
  QQBOT_GATEWAY_URL,
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_API_BASE,
  QQBOT_DEFAULT_HEARTBEAT_MS,
  buildIdentify,
  buildHeartbeat,
  parseMessageIdx,
  parseGatewayEvent,
  sendUrl,
  sendBody,
  parseSendResponse,
  parseAccessTokenResponse,
  groupMembersUrl,
  parseGroupMembersResponse,
  QQBOT_FILE_TYPE,
  uploadMediaUrl,
  uploadMediaByBinaryBody,
  QQBOT_BINARY_UPLOAD_LIMIT,
  parseUploadResponse,
  sendMediaBody,
  sendMarkdownBody,
  sendCardBody,
  sendWithButtonsBody,
  interactionAckUrl,
  interactionAckBody,
  recallUrl,
  QQBOT_PANEL_SCOPES,
  clipPanelText,
  panelListUrl,
  parseSentMessageId,
  parseInteractionEvent,
  menuUrl,
  buildGatewayMenu,
  menuErrorOf
};
//# sourceMappingURL=chunk-H5MLXRUC.js.map
