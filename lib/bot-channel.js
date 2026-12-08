import {
  clearNoticeSessions,
  noticeSessionOf,
  rememberNoticeSession
} from "./chunk-AH7A7IG2.js";
import {
  IdentityNoFriendError,
  IdentityStore
} from "./chunk-HHTQWLYB.js";
import {
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_API_BASE,
  QQBOT_BINARY_UPLOAD_LIMIT,
  QQBOT_DEFAULT_HEARTBEAT_MS,
  QQBOT_FILE_TYPE,
  QQBOT_GATEWAY_URL,
  buildHeartbeat,
  buildIdentify,
  clipPanelText,
  groupMembersUrl,
  interactionAckBody,
  interactionAckUrl,
  parseAccessTokenResponse,
  parseGatewayEvent,
  parseGroupMembersResponse,
  parseInteractionEvent,
  parseMessageIdx,
  parseSendResponse,
  parseSentMessageId,
  parseUploadResponse,
  recallUrl,
  sendBody,
  sendCardBody,
  sendMarkdownBody,
  sendMediaBody,
  sendUrl,
  sendWithButtonsBody,
  uploadMediaByBinaryBody,
  uploadMediaUrl
} from "./chunk-W4MVJXM4.js";
import {
  COMMAND_PANEL_SETTING_KEY,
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
  renderNotifyTargets,
  splitSessionRef
} from "./chunk-R6EXPBHN.js";
import {
  ackRecallRouteKeysForTest,
  clearAckRecall,
  ensureSessionAgent,
  scheduleAckRecall,
  setAckRecallLogger
} from "./chunk-UDKYGWSO.js";
import {
  renderMarkdownPages,
  setMdFontPathsProvider
} from "./chunk-2IAQ4J5N.js";
import {
  BINDINGS_ENV,
  asOneHome,
  bindingFor,
  bindingsFilePath,
  chatKeyOf,
  isSubagentSession,
  listAllSessions,
  loadBindings,
  parseBindings,
  searchSessions,
  sessionTitleOf,
  upsertBinding
} from "./chunk-DOFPR7X3.js";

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
var UPLOAD_TIMEOUT_MS = 1e4;
var UPLOAD_RETRY_TIMEOUT_MS = 2e4;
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
    },
    isCommandPanelEnabled() {
      try {
        return parseEnabledFlag(botSetting.get(COMMAND_PANEL_SETTING_KEY)?.v);
      } catch {
        return true;
      }
    },
    setCommandPanelEnabled(enabled) {
      botSetting.set(COMMAND_PANEL_SETTING_KEY, enabled ? "1" : "0");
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
function isTransientNetworkError(err) {
  if (!err || typeof err !== "object") return false;
  const e = err;
  if (typeof e.name === "string" && e.name === "TimeoutError") return true;
  if (typeof e.name === "string" && e.name === "TypeError" && typeof e.message === "string" && e.message.includes("fetch failed")) return true;
  const codes = [e.code, e.cause?.code];
  for (const code of codes) {
    if (typeof code !== "string") continue;
    if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(code)) return true;
    if (code.startsWith("UND_ERR_")) return true;
  }
  return false;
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
var SESSION_LOG_PREFIX = "session.";
function sessionActivityIndex(env = process.env) {
  const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
  const out = /* @__PURE__ */ new Map();
  const touch = (id, ms) => {
    const prev = out.get(id);
    if (prev === void 0 || ms > prev) out.set(id, ms);
  };
  try {
    const sessionsDir = join(home, "sessions");
    for (const slug of readdirSync(sessionsDir)) {
      const dir = join(sessionsDir, slug);
      let entries = [];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name2 of entries) {
        const path = join(dir, name2);
        let isDir = false;
        try {
          isDir = statSync(path).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) {
          touch(name2, statMtimeMs(path));
          continue;
        }
        let inner = [];
        try {
          inner = readdirSync(path);
        } catch {
          continue;
        }
        for (const file of inner) {
          if (!file.startsWith(SESSION_LOG_PREFIX)) continue;
          touch(name2, statMtimeMs(join(path, file)));
        }
      }
    }
  } catch {
  }
  try {
    const projDir = join(home, "storages", "session_projcache", "sessions");
    for (const name2 of readdirSync(projDir)) {
      if (!name2.endsWith(".json")) continue;
      touch(name2.slice(0, -".json".length), statMtimeMs(join(projDir, name2)));
    }
  } catch {
  }
  return out;
}
function agentStatusOf(entry) {
  if (!entry || typeof entry !== "object") return void 0;
  const agent = "agent" in entry ? entry.agent : entry;
  if (!agent || typeof agent !== "object") return void 0;
  const status = agent.status;
  return typeof status === "string" ? status : void 0;
}
function sessionRunStateOf(agents, sessionId) {
  try {
    const status = agentStatusOf(agents?.get?.(sessionId));
    if (status === "running") return "running";
    if (status === "idle") return "idle";
    return "unknown";
  } catch {
    return "unknown";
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
function buildSendBody(text, reply, referenceId) {
  const ref = String(referenceId ?? "").trim();
  const reference = ref === "" ? void 0 : { message_reference: { message_id: ref } };
  return reply.msgId !== void 0 ? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq, ...reference } : { ...sendBody(text), ...reference };
}
var CHAT_AUTO_AGENT_PRESET = "bot";
var ACK_QUOTE_MAX = 30;
function sessionAgentPreset(sessionId, env = process.env) {
  try {
    const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
    const file = join(home, "storages", "session_projcache", "sessions", `${sessionId}.json`);
    const raw = JSON.parse(readFileSync(file, "utf8"));
    const val = raw.record?.rows?.agentPreset?.val;
    return typeof val === "string" ? val : "";
  } catch {
    return "";
  }
}
function longTaskSessionOf(routeKey, env = process.env) {
  let session = "";
  try {
    if (!existsSync(bindingsFilePath(env))) return "";
    session = String(bindingFor(loadBindings(env).bindings, routeKey)?.session ?? "").trim();
  } catch {
    return "";
  }
  if (session === "") return "";
  if (sessionAgentPreset(session, env) === CHAT_AUTO_AGENT_PRESET) return "";
  return session;
}
function ackTextOf(text, referenceId) {
  if (String(referenceId ?? "").trim() !== "") return "收到";
  const raw = String(text ?? "").replace(/\s+/g, " ").trim();
  if (raw === "") return "收到";
  return `> ${raw.slice(0, ACK_QUOTE_MAX)}
收到`;
}
function messageSceneOf(frame) {
  const raw = frame.raw;
  return raw?.d?.message_scene;
}
function resetReplyStateForTest() {
  lastInbound.clear();
  replySeqs.clear();
  replyLimitWarned.clear();
  clearNoticeSessions();
}
function rememberLastNotice(routeKey, sessionId) {
  rememberNoticeSession(routeKey, sessionId);
}
function lastNoticeOf(routeKey) {
  return noticeSessionOf(routeKey);
}
function rememberLastNoticeForTest(routeKey, sessionId) {
  rememberLastNotice(routeKey, sessionId);
}
var CHAT_PREFIX_STRIP = /^(?:bind|deliver|send|list)[\s:：]+\S/i;
function stripChatCommandPrefix(text) {
  const raw = String(text ?? "").trim();
  if (raw === "" || raw.startsWith("/") || raw.startsWith("／") || raw.startsWith("#") || raw.startsWith("＃")) return raw;
  if (!CHAT_PREFIX_STRIP.test(raw)) return raw;
  const rest = raw.replace(/^[A-Za-z]+[\s:：]+/, "").trim();
  return rest === "" ? raw : rest;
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
        setMdFontPathsProvider(() => ({
          regular: (readSetting("bot.md.font.regular") ?? "").trim(),
          bold: (readSetting("bot.md.font.bold") ?? "").trim()
        }));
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
          void Promise.resolve().then(() => channel.send(route, text)).catch((err) => {
            ctx.logger?.warn?.("[as-one] 指令绑定回执发送失败:", err);
          });
        };
        const CONFIRM_SEND_FAILED_TEXT = "⚠️ 无法向主人发送确认请求（对方未添加机器人为好友？）；如已加好友请稍后重试";
        const sendGroupConfirm = (route, ownerId, confirmText, successText) => {
          void Promise.resolve().then(() => channel.send({ kind: "private", id: ownerId }, confirmText, { replyTo: "none" })).then(() => commandReply(route, successText)).catch((err) => {
            ctx.logger?.warn?.("[as-one] 群操作确认请求发送失败:", err);
            const pending = pendingGroupBinds.get(route.id);
            if (pending !== void 0) {
              clearTimeout(pending.timer);
              pendingGroupBinds.delete(route.id);
            }
            commandReply(route, CONFIRM_SEND_FAILED_TEXT);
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
        const writeBindings = (routeKey, sessionId) => {
          const result = upsertBinding(routeKey, sessionId, process.env);
          if (!result.ok) {
            ctx.logger?.warn?.(`[as-one] 指令绑定写 bindings 失败：${result.error ?? "未知原因"}`);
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
        const commandWordOf = (cmd) => {
          switch (cmd.kind) {
            case "summary":
              return "总结";
            case "list":
              return "列表";
            case "deliver":
              return "追问";
            case "notify":
              return "通知";
            case "bind":
              return "绑定";
            default:
              return "该指令";
          }
        };
        const resolveSessionIdFromQuote = (frame, route) => {
          if (typeof frame.quotedText !== "string") {
            return { errorText: "⚠️ 请引用某条「会话完成」通知，或直接用 /总结 <sessionId>" };
          }
          const quotedText = String(frame.quotedText).trim();
          if (quotedText === "") {
            return { errorText: "⚠️ 识别到引用但没解析出正文，请把这条反馈给开发者" };
          }
          const title = sessionTitleFromQuote(quotedText);
          if (title === "") {
            return { errorText: `⚠️ 引用的不是会话完成通知：读到「${clipQuoteText(quotedText)}」` };
          }
          const hits = searchSessions(title, process.env);
          const candidates = hits.filter((h) => !isSubagentSession(h.id));
          const exact = candidates.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
          if (exact.length === 0) {
            const subagentTitles = hits.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
            return {
              errorText: subagentTitles.length > 0 ? `⚠️ 只找到同名的子代理会话，请用完整 session id 指定：${clipQuoteText(quotedText)}` : `⚠️ 引用文本没定位到会话：读到「${clipQuoteText(quotedText)}」，匹配到 ${hits.length} 条`
            };
          }
          if (exact.length > 1) {
            return {
              errorText: `⚠️ 引用文本匹配到 ${exact.length} 个同名会话，请用完整 session id 指定：${exact.slice(0, 5).map((h) => h.id).join("、")}`
            };
          }
          return { sessionId: exact[0].id };
        };
        const SESSION_PAGE_SIZE = 5;
        const SESSION_RECENT_LIMIT = 20;
        const RUNNING_MARKER = "▶ ";
        const SESSION_TITLE_MAX = 18;
        const clipTitle = (text) => clipPanelText(text, SESSION_TITLE_MAX);
        const shortSessionId = (id) => id.replace(/^session-/, "").slice(0, 8);
        const BUTTON_ID_MAX = 40;
        const buttonId = (prefix, sessionId) => {
          const raw = `${prefix}:${sessionId}`;
          if (raw.length <= BUTTON_ID_MAX) return raw;
          const hash = createHash("sha1").update(raw).digest("hex").slice(0, 8);
          return `${raw.slice(0, BUTTON_ID_MAX - 9)}-${hash}`;
        };
        const sendSessionListCard = (route, page) => {
          let sessions = [];
          try {
            sessions = listAllSessions();
          } catch (err) {
            ctx.logger?.warn?.("[as-one] /列表 读取会话列表失败:", err);
            commandReply(route, "❌ 读取会话列表失败，请查看日志");
            return;
          }
          if (sessions.length === 0) {
            commandReply(route, "当前没有可用会话");
            return;
          }
          const activity = sessionActivityIndex();
          const ranked = sessions.map((s) => ({ s, at: activity.get(s.id) ?? 0 })).sort((a, b) => {
            if (b.at !== a.at) return b.at - a.at;
            const at = a.s.title.trim();
            const bt = b.s.title.trim();
            if (at !== bt) return at.localeCompare(bt);
            return a.s.id.localeCompare(b.s.id);
          });
          const total = ranked.length;
          const recent = ranked.slice(0, SESSION_RECENT_LIMIT).map((r) => r.s);
          const totalPages = Math.max(1, Math.ceil(recent.length / SESSION_PAGE_SIZE));
          const safePage = Math.min(Math.max(1, page), totalPages);
          const slice = recent.slice((safePage - 1) * SESSION_PAGE_SIZE, safePage * SESSION_PAGE_SIZE);
          const base = (safePage - 1) * SESSION_PAGE_SIZE;
          const agentsService = (() => {
            try {
              return ctx.get("agents");
            } catch {
              return void 0;
            }
          })();
          const runStates = slice.map((s) => sessionRunStateOf(agentsService, s.id));
          const bodyLines = slice.map((s, i) => {
            const n = base + i + 1;
            const title = s.title.trim();
            const short = shortSessionId(s.id);
            const marker = runStates[i] === "running" ? RUNNING_MARKER : "";
            return title ? `${n}. ${marker}${clipTitle(title)}（${short}）` : `${n}. ${marker}${short}`;
          });
          const buttons = [];
          slice.forEach((s, i) => {
            buttons.push({
              id: buttonId("sum", s.id),
              label: "总结",
              data: `/总结 ${s.id}`,
              style: 1,
              row: i
            });
            buttons.push({
              id: buttonId("ask", s.id),
              label: "追问",
              data: `/追问 ${s.id}`,
              row: i
            });
          });
          const runningCount = runStates.filter((x) => x === "running").length;
          const head = `📋 最近活跃 ${SESSION_PAGE_SIZE} 个 · 第 ${safePage}/${totalPages} 页（共 ${total} 个）` + (runningCount > 0 ? ` · ${RUNNING_MARKER.trim()} 运行中` : "");
          const cardText = `${head}
${bodyLines.join("\n")}`;
          const bot = channel;
          if (!bot?.sendWithButtons) {
            commandReply(route, `${cardText}
（当前通道不支持按钮，请用 /总结 <session id>）`);
            return;
          }
          void Promise.resolve().then(() => bot.sendWithButtons(route, cardText, buttons)).catch((err) => {
            ctx.logger?.warn?.("[as-one] /列表 按钮卡片发送失败:", err);
            commandReply(route, `❌ 会话列表卡片发送失败：${err instanceof Error ? err.message : String(err)}`);
          });
        };
        const deliverMode = /* @__PURE__ */ new Map();
        const DELIVER_MODE_TTL_MS = 5 * 6e4;
        const enterDeliverMode = (routeKey, sessionId) => {
          deliverMode.set(routeKey, { sessionId, expiresAt: Date.now() + DELIVER_MODE_TTL_MS });
        };
        const takeDeliverTarget = (routeKey) => {
          const entry = deliverMode.get(routeKey);
          if (entry === void 0) return "";
          deliverMode.delete(routeKey);
          return entry.expiresAt > Date.now() ? entry.sessionId : "";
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
            const groupMsgId = picked.groupMsgId;
            if (groupMsgId === void 0) {
              commandReply(ownerRoute, text);
              return;
            }
            void Promise.resolve().then(() => channel.send(ownerRoute, text, { replyTo: { msgId: groupMsgId } })).catch((err) => {
              ctx.logger?.warn?.("[as-one] 群绑定私聊回执被动回复失败，回落主动消息:", err);
              void Promise.resolve().then(() => channel.send(ownerRoute, text)).catch(() => {
              });
            });
          };
          if (isGroupBindRefusal(String(frame.text ?? ""))) {
            commandReply(groupRoute, "❌ 主人拒绝了群请求");
            replyOwnerReceipt(`❌ 已拒绝群请求（群 ${groupTail}）`);
            return true;
          }
          writeBindings(chatKeyOf("group", pickedKey), picked.sessionId);
          commandReply(groupRoute, `✅ 已绑定会话：${sessionLabelOf(picked.sessionId)}（消息会直接转发到该会话）`);
          replyOwnerReceipt(`✅ 群绑定成功：${sessionLabelOf(picked.sessionId)}（群 ${groupTail}）`);
          return true;
        };
        const ACK_RECALL_DELAY_MS = 6e4;
        setAckRecallLogger(ctx.logger);
        const sendTextWithReceipt = async (target, text, referenceId) => {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) return void 0;
          const reply = resolveReply({ replyTo: "auto" }, inboundKeyOf(target.kind, target.id), ctx.logger);
          const token = await ensureAccessToken();
          const body = JSON.stringify(buildSendBody(text, reply, referenceId));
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
          const id = parseSentMessageId(resp);
          if (id !== void 0) rememberSent(id);
          return id;
        };
        const ackReceived = async (frame) => {
          const route = { kind: frame.messageType, id: String(frame.targetId ?? "") };
          if (route.id === "") return;
          if (longTaskSessionOf(inboundKeyOf(frame.messageType, route.id)) === "") return;
          const referenceId = parseMessageIdx(messageSceneOf(frame));
          let messageId;
          try {
            messageId = await sendTextWithReceipt(route, ackTextOf(frame.text, referenceId), referenceId);
          } catch (err) {
            ctx.logger?.warn?.("[as-one] 「收到」回执发送失败:", err);
            return;
          }
          if (messageId === void 0) return;
          scheduleAckRecall({
            routeKey: inboundKeyOf(frame.messageType, route.id),
            messageId,
            delayMs: ACK_RECALL_DELAY_MS,
            recall: (id) => channel.recall?.({ ...route }, id)
          });
        };
        const deliverToSession = async (sessionId, text, frame) => {
          const route = { kind: frame.messageType, id: String(frame.targetId ?? "") };
          const agents = (() => {
            try {
              return ctx.get("agents");
            } catch {
              return void 0;
            }
          })();
          try {
            const agent = await ensureSessionAgent(agents, sessionId);
            if (!agent) {
              commandReply(route, `⚠️ 无法打开会话「${sessionLabelOf(sessionId)}」：宿主未提供 agents 服务或会话无法恢复（会话不存在 / resume 失败）`);
              return;
            }
            const message = {
              id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
              role: "user",
              content: [{ type: "text", text }],
              source: { kind: "user" }
            };
            const steer = agent.steer;
            if (typeof steer === "function") {
              steer.call(agent, message);
            } else if (typeof agent.followup === "function") {
              agent.followup.call(agent, message);
            } else {
              throw new Error("该会话不接受输入（steer/followup 都不可用）");
            }
            commandReply(route, `📮 已追问「${sessionLabelOf(sessionId)}」（结果不自动回，看结果请用 /总结）`);
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            ctx.logger?.warn?.(`[as-one] /追问 失败（${sessionId}）:`, reason);
            commandReply(route, `❌ 追问失败：${reason.slice(0, 120)}`);
          }
        };
        const handleMenuSwitch = (frame) => {
          if (frame.switches === void 0) return false;
          const kind = frame.messageType;
          const id = String(frame.targetId ?? "");
          if (id === "") return false;
          commandReply(
            { kind, id },
            "ℹ️ 菜单开关已停用：请直接发 /开启通知 或 /关闭通知"
          );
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
          if (group && cmd.kind !== "bind") {
            commandReply(route, `⛔ /${commandWordOf(cmd)} 仅限私聊使用，群聊只支持 /绑定 <session id>`);
            return true;
          }
          if (cmd.kind === "list") {
            if (ownerOpenId() === "" || !isOwner(actorId)) {
              commandReply(route, "⛔ 仅主人可操作");
              return true;
            }
            sendSessionListCard(route, cmd.page);
            return true;
          }
          if (cmd.kind === "deliver") {
            if (ownerOpenId() === "" || !isOwner(actorId)) {
              commandReply(route, "⛔ 仅主人可操作");
              return true;
            }
            const rest = cmd.rest ?? "";
            let target = cmd.sessionRef.trim();
            if (target === "") {
              const resolved = resolveSessionIdFromQuote(frame, route);
              if ("errorText" in resolved) {
                commandReply(route, resolved.errorText);
                return true;
              }
              target = resolved.sessionId;
            } else if (!exactSessionId(target)) {
              commandReply(route, "⚠️ 未找到该完整 session id");
              return true;
            }
            if (rest !== "") {
              void deliverToSession(target, rest, frame);
            } else {
              enterDeliverMode(routeKey, target);
              const viaLabel = cmd.sessionRef.trim() === "" ? "（引用）" : "";
              commandReply(route, `📮 下一条消息将追问「${sessionLabelOf(target)}」${viaLabel}（只转发，结果不自动回）`);
            }
            return true;
          }
          if (cmd.kind === "summary") {
            if (group) {
              commandReply(route, "⛔ /总结 仅限私聊使用，群聊不可用");
              return true;
            }
            if (ownerOpenId() === "" || !isOwner(actorId)) {
              commandReply(route, "⛔ 仅主人可操作");
              return true;
            }
            if (summaryBusy) {
              commandReply(route, "⏳ 上一条总结还在生成，请稍后再试");
              return true;
            }
            const ref = cmd.ref.trim();
            const summarySplit = splitSessionRef(ref);
            let sessionId = "";
            if (ref !== "") {
              sessionId = summarySplit.id !== "" && summarySplit.rest === "" && exactSessionId(summarySplit.id) ? summarySplit.id : "";
              if (sessionId === "") {
                commandReply(route, "⚠️ 未找到该完整 session id");
                return true;
              }
            } else if (typeof frame.quotedText === "string") {
              const resolved = resolveSessionIdFromQuote(frame, route);
              if ("errorText" in resolved) {
                commandReply(route, resolved.errorText);
                return true;
              }
              sessionId = resolved.sessionId;
            } else {
              sessionId = lastNoticeOf(routeKey);
              if (sessionId === "") {
                commandReply(route, "⚠️ 请引用某条「会话完成」通知，或直接用 /总结 <sessionId>");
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
                  width: 1140,
                  maxHeight: 5400,
                  title: `会话总结：${title}`
                });
                if (pngs.length === 0) throw new Error("渲染结果为空");
                const bot = channel;
                if (!bot?.sendImage) throw new Error("QQ 通道未就绪（无法发送图片）");
                for (const png of pngs) await bot.sendImage(route, png);
              } catch (err) {
                const reason = err instanceof Error ? err.message : String(err);
                ctx.logger?.warn?.("[as-one] /总结 失败:", reason);
                const unavailable = isTransientNetworkError(err) ? `❌ 会话总结图片发送失败：${reason}（已重试 1 次）` : reason.includes("缺少依赖") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("未找到可用中文字体") || reason.includes("字体注册失败") || reason.includes("字体路径不存在") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("发送失败") || reason.includes("QQ 通道未就绪") ? `❌ 会话总结图片发送失败：${reason}` : `❌ 会话总结图片渲染失败：${reason}`;
                commandReply(route, unavailable);
              } finally {
                summaryBusy = false;
              }
            })();
            return true;
          }
          if (cmd.kind === "notify") {
            const targets = readNotifyTargetsRaw();
            const inList = targets.some((t) => t.kind === kind && t.id === id);
            const mask = (openid) => openid.length > 8 ? `${openid.slice(0, 4)}…${openid.slice(-4)}` : openid;
            if (cmd.action === "list") {
              const list = targets.map((t) => `${t.kind === "group" ? "群" : "私聊"} ${mask(t.id)}`).join("、");
              commandReply(
                route,
                `📋 通知目标：${targets.length} 个（${list || "无"}）；当前聊天${inList ? "在内" : "不在内"}
开关请用输入框上方的「开启通知」/「关闭通知」菜单，或直接发 /开启通知、/关闭通知`
              );
              return true;
            }
            const want = cmd.action === "on";
            if (group) {
              commandReply(route, "⛔ 接收通知仅在私聊可用（群不参与通知推送）");
              return true;
            }
            if (want === inList) {
              commandReply(route, `✅ 通知已${want ? "开启" : "关闭"}（当前聊天）`);
              return true;
            }
            const next = want ? [...targets, { kind, id }] : targets.filter((t) => !(t.kind === kind && t.id === id));
            const before = readSetting(NOTIFY_TARGETS_SETTING_KEY);
            writeNotifyTargets(next);
            const after = readSetting(NOTIFY_TARGETS_SETTING_KEY);
            if (before === after && after !== renderNotifyTargets(next)) {
              ctx.logger?.warn?.("[as-one] 通知开关写通知目标失败：写库未生效");
              commandReply(route, "❌ 通知开关写库失败，请查看日志");
              return true;
            }
            commandReply(route, `✅ 已${want ? "开启" : "关闭"}当前聊天的通知`);
            return true;
          }
          if (group && cmd.kind === "bind") {
            if (cmd.sessionRef !== "" && parseBindingsSafe().some((b) => b.route === routeKey)) {
              commandReply(route, "⛔ 该群已绑定会话，如需更换请先在 DSH 设置页解绑，或用 /通知 管理通知目标");
              return true;
            }
            if (cmd.sessionRef !== "") {
              const ownerId = ownerOpenId();
              if (ownerId === "") {
                commandReply(route, "⚠️ 主人未绑定，无法发起群绑定确认（请先在私聊发 /绑定 <凭证> 认主）");
                return true;
              }
              if (!exactSessionId(cmd.sessionRef)) {
                commandReply(route, "⚠️ 未找到该完整 session id");
                return true;
              }
              const prev = pendingGroupBinds.get(id);
              if (prev) clearTimeout(prev.timer);
              const entry = {
                intent: "session",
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
                    "⏰ 确认超时，绑定请求已失效，请重新发送 /绑定 <完整 session id>"
                  );
                }, GROUP_BIND_CONFIRM_TTL_MS)
              };
              entry.timer.unref?.();
              pendingGroupBinds.set(id, entry);
              sendGroupConfirm(
                route,
                ownerId,
                buildGroupBindConfirmText(id, cmd.sessionRef),
                "⏳ 已向主人发送确认请求（5 分钟内有效）"
              );
              return true;
            }
          }
          const owner = ownerOpenId();
          let justClaimed = false;
          if (owner === "") {
            if (group) {
              commandReply(route, "⚠️ 请先在私聊里发 /绑定 <凭证> 认主（群里的成员标识与私聊 openid 不同源）");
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
            const claimTargets = readNotifyTargetsRaw();
            if (!claimTargets.some((t) => t.kind === "private" && t.id === actorId)) {
              claimTargets.push({ kind: "private", id: actorId });
              writeNotifyTargets(claimTargets);
            }
          } else if (!isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          if (justClaimed) {
            commandReply(route, "✅ 已认主并登记私聊通知目标，请用 /绑定 <完整 session id> 绑定会话");
            return true;
          }
          if (cmd.sessionRef === "") {
            commandReply(route, "⚠️ 请发 /绑定 <完整 session id>；通知目标请用 /通知 管理");
            return true;
          }
          if (!exactSessionId(cmd.sessionRef)) {
            commandReply(route, "⚠️ 未找到该完整 session id");
            return true;
          }
          writeBindings(routeKey, cmd.sessionRef);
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
          const attemptUpload = async (timeoutMs) => fetchJson(
            uploadMediaUrl(target),
            {
              method: "POST",
              headers: auth,
              body: JSON.stringify(uploadMediaByBinaryBody(name2, QQBOT_FILE_TYPE[kind], base64))
            },
            timeoutMs
          );
          let uploaded;
          try {
            uploaded = await attemptUpload(UPLOAD_TIMEOUT_MS);
          } catch (err) {
            if (!isTransientNetworkError(err)) throw err;
            ctx.logger?.warn?.(
              "[as-one] QQ 媒体上传首次失败（传输层），400ms 后重试一次",
              err
            );
            await new Promise((resolve) => setTimeout(resolve, 400));
            uploaded = await attemptUpload(UPLOAD_RETRY_TIMEOUT_MS);
          }
          const { fileInfo } = parseUploadResponse(uploaded);
          const resp = await fetchJson(
            sendUrl(target),
            {
              method: "POST",
              headers: auth,
              body: JSON.stringify(sendMediaBody(fileInfo))
            },
            UPLOAD_TIMEOUT_MS
          );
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
            const inboundCommand = parseBindingCommand(String(frame.text ?? ""));
            ctx.logger?.info?.(
              `[as-one] 入站 messageType=${frame.messageType} targetId尾6=${frame.targetId.slice(-6)} atBot=${frame.atBot} text="${String(frame.text ?? "").slice(0, 40)}" 解析=${inboundCommand.kind}`
            );
            recordSeen(frame);
            if (frame.messageId !== void 0) {
              recordInboundMessageId(frame.messageType, frame.targetId, frame.messageId);
              identityStore.registerInbound(frame.messageType, frame.targetId);
            }
            await enrichFrameImages(frame, { keep: mediaKeep(), logger: ctx.logger });
            try {
              if (handleGroupBindConfirmation(frame)) return;
              if (handleMenuSwitch(frame)) return;
              if (handleBindingCommand(frame)) return;
            } catch (err) {
              const reason = err instanceof Error ? err.message : String(err);
              ctx.logger?.warn?.("[as-one] 指令处理失败:", reason);
              commandReply(
                { kind: frame.messageType, id: String(frame.targetId ?? "") },
                `❌ 指令处理失败：${reason.slice(0, 120)}`
              );
              return;
            }
            const deliverRouteKey = frameRoute(frame.messageType, frame.targetId, frame.userId);
            const deliverTarget = takeDeliverTarget(deliverRouteKey);
            if (deliverTarget !== "") {
              void deliverToSession(deliverTarget, stripChatCommandPrefix(String(frame.text ?? "")), frame);
              return;
            }
            if (typeof frame.noticeSessionId === "string" && frame.noticeSessionId.trim() !== "") {
              rememberLastNotice(frameRoute(frame.messageType, frame.targetId, frame.userId), frame.noticeSessionId.trim());
              return;
            }
            const chatText = stripChatCommandPrefix(String(frame.text ?? ""));
            if (chatText !== frame.text) emitter.emit("asOne:bot-message", { ...frame, text: chatText });
            else emitter.emit("asOne:bot-message", frame);
            void ackReceived(frame);
            return;
          }
          const interaction = parseInteractionEvent(obj);
          if (interaction) {
            void ackInteraction(interaction.id).catch((err) => {
              ctx.logger?.warn?.("[as-one] 交互 ACK 失败:", err);
            });
            emitter.emit("asOne:bot-interaction", interaction);
          }
        };
        const ackInteraction = async (interactionId) => {
          const token = await ensureAccessToken();
          await fetchJson(interactionAckUrl(interactionId), {
            method: "PUT",
            headers: {
              Authorization: `QQBot ${token}`,
              "X-Union-Appid": credential.appId,
              "Content-Type": "application/json"
            },
            body: JSON.stringify(interactionAckBody(0))
          });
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
          },
          /**
           * 自定义菜单**同步**（task-102 G 项，用户 m25000 定案；task-115 用户 m21111 改版）。
           *
           * 用户 m21111 定案：**不再由插件写菜单**（`PUT /v2/menu` 移除），菜单改由
           * QQ 开发后台手动维护。早期注册的指令面板也已按用户定案「全部删除、不再注册」
           * 清空（`src/bot-menu.ts` 现在只剩只读的 `readGatewayMenu`，写能力整个移除）。
           *
           * 所以本方法不再发任何写请求：保留它只为**契约不破**（面板「同步自定义菜单」按钮
           * 与 `/as-one/bot/commands/sync` 路由都还调它）。返回值说明为什么是空操作，
           * 让按钮点击有可读结果，而不是假装成功做了些什么。
           */
          async syncBotMenu() {
            return { status: "unchanged", items: 0 };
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
          setMdFontPathsProvider(void 0);
          for (const key of ackRecallRouteKeysForTest()) clearAckRecall(key);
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
            resolveBotIdentity: () => Promise.resolve(null),
            syncBotMenu: () => Promise.resolve({ status: "failed", items: 0, error: "QQ 通道未就绪" })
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
  ackTextOf,
  apply,
  backdateInboundForTest,
  buildSendBody,
  enrichFrameImages,
  inject,
  longTaskSessionOf,
  messageSceneOf,
  name,
  pruneMediaDir,
  recordInboundMessageId,
  rememberLastNoticeForTest,
  resetReplyStateForTest,
  resolveQqbotCredential,
  resolveReply,
  sessionActivityIndex,
  sessionAgentPreset,
  sessionRunStateOf,
  sessionTitleFromQuote,
  stripChatCommandPrefix
};
//# sourceMappingURL=bot-channel.js.map
