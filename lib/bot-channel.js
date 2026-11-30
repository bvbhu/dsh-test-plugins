import {
  DEFAULT_OWNER_QQ,
  GLOBAL_WAKEUP_SETTING_KEY,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  parseEnabledFlag,
  parseNotifyTargets
} from "./chunk-WE2BMOOP.js";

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
  GROUP_AT_MESSAGE_CREATE: 1 << 25
};
var QQBOT_SUBSCRIBE_INTENTS = QQBOT_INTENTS.C2C_MESSAGE_CREATE | QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE;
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
function parseGatewayEvent(payload) {
  if (!payload || typeof payload !== "object") return null;
  const p = payload;
  if (p.op !== 0 || typeof p.t !== "string") return null;
  const d = p.d !== null && typeof p.d === "object" ? p.d : null;
  if (!d) return null;
  const content = typeof d.content === "string" ? d.content : "";
  const segments = [{ type: "text", data: { text: content } }];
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
      raw: payload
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
      raw: payload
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
function apply(ctx) {
  const core = ctx.get("asOneCore");
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, bot channel row skipped");
    return;
  }
  ctx.effect(
    async () => {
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
      };
      const onOpen = () => {
        reconnectBackoff = RECONNECT_BASE_MS;
        warnedOffline = false;
        ctx.logger?.info?.("[as-one] QQ 官方机器人网关已连接，等待 Hello");
      };
      const onMessage = (event) => {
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
        const frame = parseGatewayEvent(obj);
        if (!frame) return;
        recordSeen(frame);
        emitter.emit("asOne:bot-message", frame);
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
        ws.on("message", (m) => onMessage({ data: m.data }));
        ws.on("close", onClose);
        ws.on("error", onError);
      };
      const channel = {
        async send(target, text) {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return;
          }
          const token = await ensureAccessToken();
          const body = JSON.stringify(sendBody(text));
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
        }
      };
      ctx.provide("asOneBotChannel", channel);
      ctx.provide("asOneBotConfig", botConfig);
      const runtime = core.runtime;
      if (runtime) runtime.botChannel = channel;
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
    },
    "as-one-bot-channel"
  );
}
export {
  apply,
  inject,
  name,
  resolveQqbotCredential
};
//# sourceMappingURL=bot-channel.js.map
