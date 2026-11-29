import {
  normalizeHistoryMessages
} from "./chunk-DCI3G7JH.js";
import {
  ASSISTANT_ROUTES_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  DISABLED_WAKEUP_ROUTES_SETTING_KEY,
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  SEED_DISABLED_WAKEUPS,
  botTierSettingKey,
  botWakeupEnabledSettingKey,
  isWakeupEnabledFor,
  parseBotTier,
  parseEnabledFlag,
  readConfiguredRoutes
} from "./chunk-IJRLADZ5.js";

// src/bot-channel-row.ts
import { spawn, spawnSync } from "node:child_process";
import { connect as netConnect2 } from "node:net";
import { existsSync } from "node:fs";

// src/bot-ws-client.ts
import { connect as netConnect } from "node:net";
import { randomBytes } from "node:crypto";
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
  constructor(url) {
    const m = /^ws:\/\/([^/:]+)(?::(\d+))?([^?]*)(?:\?(.*))?$/.exec(url.trim());
    if (!m) throw new Error(`MiniWebSocket: bad url ${url}`);
    this.host = m[1];
    this.port = m[2] ? Number(m[2]) : 80;
    this.path = m[3] + (m[4] ? `?${m[4]}` : "");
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
    const sock = netConnect({ host: this.host, port: this.port });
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
    sock.on("connect", () => {
      const key = randomBytes(16).toString("base64");
      sock.write(
        `GET ${this.path} HTTP/1.1\r
Host: ${this.host}\r
Upgrade: websocket\r
Connection: Upgrade\r
Sec-WebSocket-Key: ${key}\r
Sec-WebSocket-Version: 13\r
\r
`
      );
    });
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

// src/bot-channel-row.ts
var name = "as-one-bot-channel";
var inject = ["webServer", "asOneCore"];
var SNOWLUMA_WS_TOKEN = "27wDFiCfgJuxYCIqmAa3NOEepqewVC-R2oaUD7nbjoM";
var DEFAULT_SNOWLUMA_PORT = 63717;
var DEFAULT_SNOWLUMA_DIR = "D:\\projects\\bot\\SnowLuma-v1.14.13-win-x64-lite";
var SNOWLUMA_ENTRY = "index.mjs";
var DEFAULT_SNOWLUMA_HEARTBEAT_MS = 6e4;
var SNOWLUMA_HEARTBEAT_MIN_MS = 5e3;
var SNOWLUMA_HEARTBEAT_MAX_MS = 36e5;
var SNOWLUMA_PORT_MISS_LIMIT = 3;
var SNOWLUMA_PROBE_TIMEOUT_MS = 2e3;
var RECONNECT_BASE_MS = 500;
var RECONNECT_MAX_MS = 3e4;
var SOCKET_OPEN = 1;
var SEND_TIMEOUT_MS = 1e4;
var SEED_ASSISTANTS = {
  private: [],
  group: []
};
function makeConfigService(core) {
  const botSetting = core.runtime.db.botSetting;
  const written = /* @__PURE__ */ new Set();
  const configuredAssistantRoutes = () => {
    let raw = null;
    try {
      raw = botSetting.get(ASSISTANT_ROUTES_SETTING_KEY)?.v ?? null;
    } catch {
    }
    return readConfiguredRoutes((key) => key === ASSISTANT_ROUTES_SETTING_KEY ? raw : null, ASSISTANT_ROUTES_SETTING_KEY);
  };
  const configuredDisabledRoutes = () => {
    let raw = null;
    try {
      raw = botSetting.get(DISABLED_WAKEUP_ROUTES_SETTING_KEY)?.v ?? null;
    } catch {
    }
    return readConfiguredRoutes((key) => key === DISABLED_WAKEUP_ROUTES_SETTING_KEY ? raw : null, DISABLED_WAKEUP_ROUTES_SETTING_KEY);
  };
  const isSeed = (scope, id) => configuredAssistantRoutes().some((e) => e.scope === scope && e.id === id) || SEED_ASSISTANTS[scope].includes(id);
  const rawTier = (scope, id) => {
    try {
      return botSetting.get(botTierSettingKey(scope, id))?.v ?? null;
    } catch {
      return null;
    }
  };
  const resolveScope = (id) => rawTier("group", id) !== null || isSeed("group", id) ? "group" : "private";
  return {
    getTier(id, scope) {
      const explicit = rawTier(scope, id);
      if (explicit !== null) return parseBotTier(explicit);
      return isSeed(scope, id) ? "assistant" : "chat";
    },
    listTiers() {
      const assistants = /* @__PURE__ */ new Set();
      const chats = /* @__PURE__ */ new Set();
      for (const scope of ["private", "group"]) {
        const seeds = [
          ...SEED_ASSISTANTS[scope],
          ...configuredAssistantRoutes().filter((e) => e.scope === scope).map((e) => e.id)
        ];
        for (const id of seeds) {
          if (rawTier(scope, id) === null && !written.has(botTierSettingKey(scope, id))) {
            assistants.add(id);
          }
        }
      }
      for (const row of botSetting.entries("bot.tier.")) {
        const match = /^bot\.tier\.(private|group)\.(.+)$/.exec(row.k);
        if (!match) continue;
        const scope = match[1];
        const id = match[2];
        const tier = parseBotTier(row.v);
        if (tier === "assistant") assistants.add(id);
        else chats.add(id);
      }
      return { assistants: [...assistants], chats: [...chats] };
    },
    setTier(id, tier) {
      const scope = resolveScope(id);
      const key = botTierSettingKey(scope, id);
      botSetting.set(key, tier);
      written.add(key);
    },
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
    isWakeupEnabled(id, scope) {
      try {
        return isWakeupEnabledFor(scope, id, (key) => botSetting.get(key)?.v ?? null);
      } catch {
        return true;
      }
    },
    setWakeupEnabled(id, scope, enabled) {
      botSetting.set(botWakeupEnabledSettingKey(scope, id), enabled ? "1" : "0");
    },
    listDisabledWakeups() {
      const out = [];
      const configuredDisabled = configuredDisabledRoutes();
      for (const scope of ["private", "group"]) {
        const seeds = [
          ...SEED_DISABLED_WAKEUPS[scope],
          ...configuredDisabled.filter((e) => e.scope === scope).map((e) => e.id)
        ];
        for (const id of seeds) {
          if (!this.isWakeupEnabled(id, scope)) out.push({ scope, id });
        }
      }
      for (const row of botSetting.entries("bot.wakeup.enabled.")) {
        const match = /^bot\.wakeup\.enabled\.(private|group)\.(.+)$/.exec(row.k);
        if (!match) continue;
        const scope = match[1];
        const id = match[2];
        if (!this.isWakeupEnabled(id, scope) && !out.some((e) => e.scope === scope && e.id === id)) {
          out.push({ scope, id });
        }
      }
      return out;
    },
    ownerQQ() {
      try {
        const raw = botSetting.get(OWNER_QQ_SETTING_KEY)?.v;
        const text = raw === null || raw === void 0 ? "" : String(raw).trim();
        return text !== "" ? text : DEFAULT_OWNER_QQ;
      } catch {
        return DEFAULT_OWNER_QQ;
      }
    }
  };
}
function probeSnowLumaPort(port, timeoutMs = SNOWLUMA_PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
      }
      resolve(open);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    const socket = netConnect2({ port, host: "127.0.0.1" });
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "tasklist",
      ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"],
      { windowsHide: true, encoding: "utf-8", timeout: 5e3 }
    );
    if (res.status !== 0) return false;
    const out = `${res.stdout ?? ""}`;
    return out.includes(`,"${pid}",`) || out.includes(`,"${pid}"`);
  } catch {
    return false;
  }
}
function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, timeout: 1e4 }
    );
    return res.status === 0;
  } catch {
    return false;
  }
}
function resolveNodeExe() {
  const candidates = [];
  const dshNode = process.env.DSH_NODE;
  if (dshNode) {
    candidates.push(dshNode.startsWith("\\\\?\\") ? dshNode.slice(4) : dshNode);
  }
  try {
    const res = spawnSync("where", ["node"], { windowsHide: true, encoding: "utf-8", timeout: 5e3 });
    if (res.status === 0) {
      const first = (res.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) candidates.push(first);
    }
  } catch {
  }
  candidates.push("D:\\Program Files\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node.exe");
  for (const p of candidates) {
    try {
      if (existsSync(p)) return p;
    } catch {
    }
  }
  return process.execPath;
}
function readBotSetting(db, key) {
  try {
    return db.get(key)?.v ?? void 0;
  } catch {
    return void 0;
  }
}
function resolveSnowLumaConfig(db) {
  const str = (key, fallback) => readBotSetting(db, key) ?? fallback;
  const autoStartRaw = str("bot.channel.snowLuma.autoStart", "1");
  const port = Number(str("bot.channel.snowLuma.port", String(DEFAULT_SNOWLUMA_PORT)).trim());
  const heartbeat = Number(
    str("bot.channel.snowLuma.heartbeatMs", String(DEFAULT_SNOWLUMA_HEARTBEAT_MS)).trim()
  );
  return {
    autoStart: autoStartRaw !== "0",
    port: Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_SNOWLUMA_PORT,
    dir: str("bot.channel.snowLuma.dir", DEFAULT_SNOWLUMA_DIR).trim() || DEFAULT_SNOWLUMA_DIR,
    heartbeatMs: Number.isFinite(heartbeat) ? Math.min(Math.max(heartbeat, SNOWLUMA_HEARTBEAT_MIN_MS), SNOWLUMA_HEARTBEAT_MAX_MS) : DEFAULT_SNOWLUMA_HEARTBEAT_MS
  };
}
function startSnowLumaSupervisor(ctx, cfg) {
  if (!cfg.autoStart) {
    ctx.logger?.info?.("[as-one] bot-channel: snowluma.autoStart off, not spawning");
    return { stop: () => {
    } };
  }
  if (!existsSync(cfg.dir)) {
    ctx.logger?.warn?.(
      "[as-one] bot-channel: snowluma.autoStart on but dir missing, skip (set bot.channel.snowLuma.dir)"
    );
    return { stop: () => {
    } };
  }
  let child = null;
  let owns = false;
  let portMisses = 0;
  let stopped = false;
  let timer = null;
  const spawnChild = async (why) => {
    if (stopped) return;
    if (await probeSnowLumaPort(cfg.port)) {
      if (stopped) return;
      ctx.logger?.info?.(
        `[as-one] bot-channel: snowluma port ${cfg.port} already serving, skip spawn (${why})`
      );
      return;
    }
    try {
      if (stopped) return;
      const nodeExe = resolveNodeExe();
      const c = spawn(nodeExe, [SNOWLUMA_ENTRY], {
        cwd: cfg.dir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      child = c;
      owns = true;
      portMisses = 0;
      c.stdout?.on("data", (d) => {
        ctx.logger?.debug?.(`[snowluma] ${d.toString().trim()}`);
      });
      c.stderr?.on("data", (d) => {
        ctx.logger?.warn?.(`[snowluma] ${d.toString().trim()}`);
      });
      c.on("exit", (code, signal) => {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma exited code=${code} signal=${signal}`);
        child = null;
      });
      ctx.logger?.info?.(`[as-one] bot-channel: snowluma spawned pid=${c.pid} via ${nodeExe} (${why})`);
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-channel: snowluma spawn failed (${why}):`, err);
    }
  };
  const heartbeat = async () => {
    if (stopped || !owns) return;
    const alive = child !== null && child.exitCode === null && child.signalCode === null && isPidAlive(child.pid ?? 0);
    if (!alive) {
      ctx.logger?.warn?.("[as-one] bot-channel: snowluma process gone, respawning");
      void spawnChild("heartbeat: process gone");
      return;
    }
    if (await probeSnowLumaPort(cfg.port)) {
      portMisses = 0;
      return;
    }
    portMisses += 1;
    ctx.logger?.warn?.(
      `[as-one] bot-channel: snowluma port ${cfg.port} dark (${portMisses}/${SNOWLUMA_PORT_MISS_LIMIT})`
    );
    if (portMisses >= SNOWLUMA_PORT_MISS_LIMIT) {
      const pid = child?.pid;
      child = null;
      ctx.logger?.warn?.("[as-one] bot-channel: snowluma wedged, killing tree and respawning");
      if (pid !== void 0 && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma taskkill failed pid=${pid}, will retry next tick`);
      }
      void spawnChild(`heartbeat: port dark x${SNOWLUMA_PORT_MISS_LIMIT}`);
      portMisses = 0;
    }
  };
  timer = setInterval(() => void heartbeat(), cfg.heartbeatMs);
  timer.unref();
  void (async () => {
    if (await probeSnowLumaPort(cfg.port)) {
      ctx.logger?.info?.(
        `[as-one] bot-channel: snowluma port ${cfg.port} already serving (external?), supervisor idle`
      );
      return;
    }
    await spawnChild("initial");
  })();
  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      const pid = child?.pid;
      child = null;
      if (pid !== void 0 && owns && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma dispose taskkill failed pid=${pid}`);
      }
    }
  };
}
var MAX_QUOTED_TEXT = 500;
function parseSegments(segments, selfId) {
  let text = "";
  let atBot = false;
  let replyTo;
  for (const seg of segments) {
    if (!seg || typeof seg !== "object") continue;
    const s = seg;
    if (s.type === "text" && s.data && typeof s.data === "object") {
      const d = s.data;
      if (typeof d.text === "string") text += d.text;
    } else if (s.type === "at" && s.data && typeof s.data === "object") {
      const d = s.data;
      const qq = typeof d.qq === "string" ? d.qq : typeof d.qq === "number" ? String(d.qq) : void 0;
      if (selfId !== void 0 && qq === selfId) atBot = true;
    } else if (s.type === "reply" && s.data && typeof s.data === "object") {
      const d = s.data;
      const id = typeof d.id === "string" ? d.id : typeof d.id === "number" ? String(d.id) : void 0;
      if (id !== void 0 && replyTo === void 0) replyTo = id;
    }
  }
  return { text, atBot, replyTo };
}
function toBotFrame(frame, selfIdRef) {
  if (!frame || typeof frame !== "object") return null;
  const raw = frame;
  const selfId = typeof raw.self_id === "string" ? raw.self_id : typeof raw.self_id === "number" ? String(raw.self_id) : void 0;
  if (selfId !== void 0) selfIdRef.current = selfId;
  if (raw.post_type !== "message") return null;
  const messageType = raw.message_type === "group" ? "group" : "private";
  const segments = Array.isArray(raw.message) ? raw.message : [];
  if (messageType === "private" && segments.length === 0 && typeof raw.raw_message === "string") {
    segments.push({ type: "text", data: { text: raw.raw_message } });
  }
  const { text, atBot, replyTo } = parseSegments(segments, selfId);
  const userId = typeof raw.user_id === "string" ? raw.user_id : typeof raw.user_id === "number" ? String(raw.user_id) : "";
  const groupId = typeof raw.group_id === "string" ? raw.group_id : typeof raw.group_id === "number" ? String(raw.group_id) : "";
  return {
    messageType,
    targetId: messageType === "group" ? groupId : userId,
    userId,
    text,
    segments,
    atBot: messageType === "group" ? atBot : false,
    raw: frame,
    ...replyTo !== void 0 ? { replyTo } : {}
  };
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
      const snowLumaCfg = resolveSnowLumaConfig(core.runtime.db.botSetting);
      const snowLuma = startSnowLumaSupervisor(ctx, snowLumaCfg);
      const snowLumaWsUrl = `ws://127.0.0.1:${snowLumaCfg.port}/?access_token=${SNOWLUMA_WS_TOKEN}`;
      let socket = null;
      let disposed = false;
      let reconnectTimer = null;
      let reconnectBackoff = RECONNECT_BASE_MS;
      let warnedOffline = false;
      let quotedWarned = false;
      const selfIdRef = { current: null };
      const pending = /* @__PURE__ */ new Map();
      let echoSeq = 0;
      const warnOfflineOnce = () => {
        if (warnedOffline) return;
        warnedOffline = true;
        ctx.logger?.warn?.("[as-one] bot channel offline; send dropped");
      };
      const rejectPending = (err) => {
        for (const { reject } of pending.values()) reject(err);
        pending.clear();
      };
      const onOpen = () => {
        reconnectBackoff = RECONNECT_BASE_MS;
        warnedOffline = false;
        ctx.logger?.info?.("[as-one] bot channel connected to SnowLuma OneBot WS");
      };
      const callApi = (action, params) => new Promise((resolve, reject) => {
        if (!socket || socket.readyState !== SOCKET_OPEN) {
          warnOfflineOnce();
          reject(new Error("OneBot connection closed"));
          return;
        }
        const echo = `as-one-api-${++echoSeq}`;
        const payload = JSON.stringify({ action, params, echo });
        const timer = setTimeout(() => {
          pending.delete(echo);
          reject(new Error(`OneBot action ${action} timed out`));
        }, SEND_TIMEOUT_MS);
        pending.set(echo, {
          resolve: (value) => {
            clearTimeout(timer);
            resolve(value);
          },
          reject: (err) => {
            clearTimeout(timer);
            reject(err);
          }
        });
        try {
          socket.send(payload);
        } catch (err) {
          pending.delete(echo);
          clearTimeout(timer);
          reject(err instanceof Error ? err : new Error(String(err)));
        }
      });
      const fetchQuoted = async (replyTo) => {
        try {
          const resp = await callApi("get_message", { message_id: replyTo });
          const data = resp && typeof resp === "object" ? resp.data : null;
          if (!data || typeof data !== "object") return null;
          const d = data;
          const segs = Array.isArray(d.message) ? d.message : [];
          const { text } = parseSegments(segs, void 0);
          if (!text.trim()) return null;
          const userId = typeof d.user_id === "string" ? d.user_id : typeof d.user_id === "number" ? String(d.user_id) : "";
          const groupId = typeof d.group_id === "string" ? d.group_id : typeof d.group_id === "number" ? String(d.group_id) : void 0;
          return {
            text: text.length > MAX_QUOTED_TEXT ? `${text.slice(0, MAX_QUOTED_TEXT)}…` : text,
            userId,
            groupId
          };
        } catch (err) {
          if (!quotedWarned) {
            quotedWarned = true;
            ctx.logger?.warn?.(
              `[as-one] bot channel get_message failed (reply ${replyTo}): ${err instanceof Error ? err.message : String(err)}`
            );
          }
          return null;
        }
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
        if (typeof obj.echo === "string" && pending.has(obj.echo)) {
          const p = pending.get(obj.echo);
          pending.delete(obj.echo);
          const ok = obj.status === "ok" && (obj.retcode === 0 || obj.retcode === void 0);
          if (ok) p.resolve(obj);
          else p.reject(new Error(`OneBot action failed: ${JSON.stringify(obj)}`));
          return;
        }
        const postType = obj.post_type;
        if (postType === "message") {
          const botFrame = toBotFrame(parsed, selfIdRef);
          if (!botFrame) return;
          if (botFrame.replyTo !== void 0) {
            void fetchQuoted(botFrame.replyTo).then((q) => {
              if (q) {
                botFrame.quotedText = q.text;
                botFrame.quotedUserId = q.userId;
                if (q.groupId !== void 0) botFrame.quotedGroupId = q.groupId;
              }
              emitter.emit("asOne:bot-message", botFrame);
            });
          } else {
            emitter.emit("asOne:bot-message", botFrame);
          }
        } else if (postType === "notice" || postType === "request") {
          ctx.logger?.info?.(`[as-one] bot channel ${postType} frame ignored`);
        }
      };
      const onClose = () => {
        socket = null;
        rejectPending(new Error("OneBot connection closed"));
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
        const ws = new MiniWebSocket(snowLumaWsUrl);
        socket = ws;
        ws.on("open", onOpen);
        ws.on("message", (m) => onMessage({ data: m.data }));
        ws.on("close", onClose);
        ws.on("error", onError);
      };
      const channel = {
        send(target, text) {
          if (!socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return Promise.resolve();
          }
          const action = target.kind === "group" ? "send_group_msg" : "send_private_msg";
          const params = target.kind === "group" ? { group_id: target.id, message: [{ type: "text", data: { text } }] } : { user_id: target.id, message: [{ type: "text", data: { text } }] };
          const echo = `as-one-${++echoSeq}`;
          const payload = JSON.stringify({ action, params, echo });
          return new Promise((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(echo);
              reject(new Error(`OneBot action ${action} timed out`));
            }, SEND_TIMEOUT_MS);
            pending.set(echo, {
              resolve: () => {
                clearTimeout(timer);
                resolve();
              },
              reject: (err) => {
                clearTimeout(timer);
                reject(err);
              }
            });
            try {
              socket.send(payload);
            } catch (err) {
              pending.delete(echo);
              clearTimeout(timer);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
        status() {
          return { connected: !!socket && socket.readyState === SOCKET_OPEN, qq: selfIdRef.current };
        },
        /**
         * 读取目标聊天最近消息（OneBot get_group_msg_history / get_friend_msg_history，只读）。
         * 连接不可用时 reject（callApi 语义；调用方降级为提示文案）。
         */
        async recentHistory(target, limit = 20) {
          const action = target.kind === "group" ? "get_group_msg_history" : "get_friend_msg_history";
          const params = target.kind === "group" ? { group_id: target.id, message_seq: 0, count: limit } : { user_id: target.id, message_seq: 0, count: limit };
          const resp = await callApi(action, params);
          const data = resp && typeof resp === "object" ? resp.data : null;
          const list = data && typeof data === "object" && Array.isArray(data.messages) ? data.messages : [];
          return normalizeHistoryMessages(list, { limit });
        }
      };
      ctx.provide("asOneBotChannel", channel);
      ctx.provide("asOneBotConfig", botConfig);
      connect();
      return () => {
        disposed = true;
        snowLuma.stop();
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
        rejectPending(new Error("OneBot connection closed"));
      };
    },
    "as-one-bot-channel"
  );
}
export {
  apply,
  inject,
  name,
  resolveSnowLumaConfig
};
//# sourceMappingURL=bot-channel.js.map
