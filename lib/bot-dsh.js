import {
  createBotSessionViaHost,
  workspaceMainDirectoryOf
} from "./chunk-32RXPGTZ.js";
import {
  COMMAND_PANEL_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  GLOBAL_WAKEUP_SETTING_KEY,
  GROUP_BIND_CONFIRM_TTL_MS,
  NOTIFY_OPENIDS_SETTING_KEY,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  OWNER_OPENID_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  autoSessionTitleOf,
  buildGroupBindConfirmText,
  frameRoute,
  handoffOnce,
  isBindingCredentialValid,
  isGroupBindRefusal,
  parseBindingCommand,
  parseEnabledFlag,
  parseNotifyTargets,
  parseStoredNotifyTargets,
  readAutoSessionsFile,
  renderNotifyTargets,
  resolveChatWorkspace,
  resolveNotifyOpenId,
  splitSessionRef,
  workspaceDirFor,
  writeAutoSessionsFile
} from "./chunk-NWSQZSTN.js";
import {
  IdentityNoFriendError,
  IdentityStore,
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_API_BASE,
  QQBOT_BINARY_UPLOAD_LIMIT,
  QQBOT_DEFAULT_HEARTBEAT_MS,
  QQBOT_FILE_TYPE,
  QQBOT_GATEWAY_URL,
  buildGatewayMenu,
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
} from "./chunk-H5MLXRUC.js";
import {
  BINDINGS_ENV,
  DEFAULT_WAKE_WORDS,
  asOneHome,
  bindingFor,
  bindingPromptPrefixOf,
  bindingsFilePath,
  chatKeyOf,
  isSubagentSession,
  listAllSessions,
  loadBindings,
  matchWakeWord,
  parseBindings,
  resolveSessionRef,
  searchSessions,
  sessionTitleOf,
  targetOfRoute,
  upsertBinding
} from "./chunk-AT2HJ5SF.js";

// src/bot-dsh-row.ts
import { createHash as createHash2 } from "node:crypto";
import { existsSync as existsSync2, mkdirSync, readdirSync as readdirSync2, readFileSync as readFileSync4, statSync as statSync3, unlinkSync, writeFileSync as writeFileSync2 } from "node:fs";
import { homedir as homedir2 } from "node:os";
import { join as join6 } from "node:path";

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

// src/bot-ack-recall.ts
var entries = /* @__PURE__ */ new Map();
var logger;
function setAckRecallLogger(next) {
  logger = next;
}
function runRecall(entry) {
  void Promise.resolve().then(() => entry.recall(entry.messageId)).catch((err) => {
    logger?.warn?.(`[as-one] 「收到」回执撤回失败（${entry.routeKey}）:`, err);
  });
}
function scheduleAckRecall(entry) {
  const previous = entries.get(entry.routeKey);
  if (previous) {
    clearTimeout(previous.timer);
    entries.delete(entry.routeKey);
    runRecall(previous);
  }
  const timer = setTimeout(() => {
    if (entries.get(entry.routeKey)?.messageId === entry.messageId) {
      entries.delete(entry.routeKey);
      runRecall(entry);
    }
  }, entry.delayMs);
  timer.unref?.();
  entries.set(entry.routeKey, { ...entry, timer });
}
function flushAckRecall(routeKey) {
  const entry = entries.get(routeKey);
  if (!entry) return;
  clearTimeout(entry.timer);
  entries.delete(routeKey);
  runRecall(entry);
}
function clearAckRecall(routeKey) {
  const entry = entries.get(routeKey);
  if (!entry) return;
  clearTimeout(entry.timer);
  entries.delete(routeKey);
}
function ackRecallRouteKeysForTest() {
  return [...entries.keys()];
}

// src/bot-relay.ts
import { randomUUID } from "node:crypto";

// src/md-image.ts
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
var MdImageUnavailableError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "MdImageUnavailableError";
  }
};
var fontPathsProvider;
function setMdFontPathsProvider(next) {
  fontPathsProvider = next;
}
function fontPathsOf(deps) {
  if (deps.fontPaths) return deps.fontPaths;
  if (!fontPathsProvider) return {};
  try {
    return fontPathsProvider() ?? {};
  } catch {
    return {};
  }
}
var MD_DEFAULTS = {
  width: 1140,
  fontPx: 26,
  lineHeightRatio: 1.55,
  /** 标题行高比例（比正文紧：大字号自带留白，再按 1.55 会散开）。 */
  headingLineHeightRatio: 1.3,
  /** 代码块行高比例（比正文松：等宽字折行后需要一眼分清行）。 */
  codeLineHeightRatio: 1.5,
  padding: 36,
  maxHeight: 5400,
  maxPages: 3,
  /** h1..h6 字号（task-119）：h4-h6 以前全按 19 画，图上分不出层级。
   *  现在六档**严格递减**（26/23/20/18/17/16，与 GitHub 的 h6 < 正文同思路），
   *  h6 比正文小一号但仍加粗，靠「粗 + 略小」保住「这是标题」的语义。
   *  task-121 整体 ×1.5 → 39/35/30/27/26/24（正文 26、h6 24 仍小于正文）。 */
  headingSizes: [39, 35, 30, 27, 26, 24],
  codeFontPx: 23,
  timeoutMs: 8e3,
  truncatedSuffix: "…（已截断）",
  /** 行内代码底色内边距（左右/上下，px）。 */
  codePadX: 5,
  codePadY: 3,
  /** 圆角半径（px）：代码块外框、行内代码底色。 */
  codeRadius: 9,
  inlineCodeRadius: 5
};
var MD_SPACING = {
  /** 段落/块之间的间距（原 8px → 12px）。 */
  blockGap: 12,
  /** 分隔线占位高度（原 16px → 24px）。 */
  ruleHeight: 24,
  /** 代码块与前一段的间距（原 6px → 9px；与 codePadY 一起决定框外留白）。 */
  codeGapTop: 9,
  /** 代码块与后一段的间距（原 8px → 12px）。 */
  codeGapBottom: 12,
  /** 表格单元格左右内边距合计（原 12px → 18px，左右各一半）。 */
  tableCellPadX: 18,
  /** 表格单元格文字的基线偏移（原 4px → 6px，即行内顶部留白）。 */
  tableCellBaseline: 6,
  /** 列表每层缩进（原 18px → 27px，最多 3 层）。 */
  listIndentPerLevel: 27,
  /** 引用块缩进（原 14px → 21px）。 */
  quoteIndent: 21,
  /** 引用块竖条相对左边距的偏移（原 4px → 6px：竖条↔文字的间距同步等比）。 */
  quoteBarOffsetX: 6,
  /** 引用块竖条的上下内缩（原 2px → 3px）。 */
  quoteBarInsetY: 3,
  /** 装饰竖条粗细（原 3px → 4px，与放大后的正文成比例）。 */
  barWidth: 4,
  /** 代码块左侧强调竖条粗细（原 3px → 4px）。 */
  codeBarWidth: 4,
  /** 代码块强调竖条的圆角半径（原 1.5 → 2）。 */
  codeBarRadius: 2,
  /** 标题下方额外留白（原 12px → 18px）。 */
  titleGap: 18,
  /** 绘制侧标题带高度里，标题文字之外的额外留白（原 14px → 21px）。 */
  titleHeaderGap: 21
};
var MD_THEME = {
  background: "#ffffff",
  /** 正文：比纯黑柔一点，长文不刺眼。 */
  text: "#1f2328",
  /** 标题：比正文更实（配合字号形成层级）。 */
  heading: "#111418",
  /** 引用正文（灰）。 */
  quoteText: "#57606a",
  /** 引用块左侧竖线。 */
  quoteBar: "#d0d7de",
  /** 代码文字。 */
  codeText: "#24292f",
  /** 代码块底 / 行内代码底（行内更浅一档，避免和代码块撞色）。 */
  codeBlockBg: "#f6f8fa",
  inlineCodeBg: "#eff1f3",
  /** 行内代码文字（偏红棕，和正文明确区分）。 */
  inlineCodeText: "#953800",
  /** 代码块左侧强调竖条。 */
  codeBar: "#c9d1d9",
  /** 代码块圆角边框。 */
  codeBorder: "#e1e4e8",
  /** 代码块语言标签。 */
  codeLangText: "#8b949e",
  /** 表格表头底 / 斑马纹底。 */
  tableHeadBg: "#f2f4f6",
  tableStripeBg: "#fafbfc",
  /** 表格外框（比内线深一档，一眼看出表格边界）。 */
  tableBorder: "#c9d1d9",
  /** 表格内线。 */
  tableInnerBorder: "#e4e7eb",
  /** 分隔线：比原来 #ccc 更淡，只作节奏感。 */
  rule: "#e6e8eb",
  /** 链接文字 + 下划线。 */
  link: "#0969da"
};
function isWideChar(ch) {
  const c = ch.codePointAt(0) ?? 0;
  return c >= 4352 && c <= 4447 || c >= 11904 && c <= 42191 || c >= 44032 && c <= 55203 || c >= 63744 && c <= 64255 || c >= 65072 && c <= 65135 || c >= 65280 && c <= 65376 || c >= 65504 && c <= 65510 || c >= 131072 && c <= 262143;
}
function measureWidth(text, fontPx = MD_DEFAULTS.fontPx, mono = false, _bold = false, _italic = false) {
  const unit = mono ? fontPx * 0.62 : fontPx * 0.55;
  let w = 0;
  for (const ch of text) w += isWideChar(ch) ? fontPx : unit;
  return w;
}
function fontFor(fontPx, family, bold = false, italic = false) {
  return `${italic ? "italic " : ""}${bold ? "bold " : ""}${fontPx}px "${family}"`;
}
function makeCanvasMeasure(ctx, cjkFamily, monoFamily) {
  const cache = /* @__PURE__ */ new Map();
  return (text, fontPx = MD_DEFAULTS.fontPx, mono = false, bold = false, italic = false) => {
    const key = `${mono ? "m" : "n"}|${bold ? "b" : ""}${italic ? "i" : ""}|${fontPx}|${text}`;
    const hit = cache.get(key);
    if (hit !== void 0) return hit;
    ctx.font = fontFor(fontPx, mono ? monoFamily : cjkFamily, bold, italic);
    const w = ctx.measureText(text).width;
    cache.set(key, w);
    return w;
  };
}
var TOKEN_CHARS = /[A-Za-z0-9._:\-/+#@%&=?]/;
function atomizeRuns(runs) {
  const atoms = [];
  for (const run of runs) {
    let buf = "";
    for (const ch of run.text) {
      if (TOKEN_CHARS.test(ch)) buf += ch;
      else {
        if (buf !== "") {
          atoms.push({ text: buf, run });
          buf = "";
        }
        atoms.push({ text: ch, run });
      }
    }
    if (buf !== "") atoms.push({ text: buf, run });
  }
  return atoms;
}
function mergeRuns(runs) {
  const out = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && !!last.bold === !!run.bold && !!last.italic === !!run.italic && !!last.code === !!run.code && !!last.quote === !!run.quote && !!last.link === !!run.link) {
      last.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}
function wrapRuns(runs, maxWidth, measure = measureWidth, fontPx = MD_DEFAULTS.fontPx) {
  const atoms = atomizeRuns(runs);
  const out = [];
  let line = [];
  let width = 0;
  const flush = () => {
    while (line.length > 0 && /^\s+$/.test(line[line.length - 1].text)) line.pop();
    if (line.length > 0) out.push(mergeRuns(line));
    line = [];
    width = 0;
  };
  for (const atom of atoms) {
    const mono = !!atom.run.code;
    const bold = !!atom.run.bold;
    const italic = !!atom.run.italic;
    const aw = measure(atom.text, fontPx, mono, bold, italic);
    if (aw > maxWidth && [...atom.text].length > 1) {
      flush();
      for (const ch of atom.text) {
        const cw = measure(ch, fontPx, mono, bold, italic);
        if (width + cw > maxWidth && line.length > 0) flush();
        line.push({ ...atom.run, text: ch });
        width += cw;
      }
      continue;
    }
    if (line.length === 0 && /^\s$/.test(atom.text) && atoms.length > 1) continue;
    if (width + aw > maxWidth && line.length > 0) flush();
    line.push({ ...atom.run, text: atom.text });
    width += aw;
  }
  flush();
  return out.length > 0 ? out : [[]];
}
function inlineRuns(tokens, inherited = {}) {
  const out = [];
  for (const tok of tokens ?? []) {
    if (tok.type === "text" || tok.type === "escape" || tok.type === "del") {
      if (tok.tokens?.length) {
        out.push(...inlineRuns(tok.tokens, inherited));
      } else {
        out.push({ text: tok.text ?? "", ...inherited });
      }
    } else if (tok.type === "strong") {
      out.push(...inlineRuns(tok.tokens, { ...inherited, bold: true }));
    } else if (tok.type === "em") {
      out.push(...inlineRuns(tok.tokens, { ...inherited, italic: true }));
    } else if (tok.type === "codespan") {
      out.push({ text: tok.text ?? "", ...inherited, code: true });
    } else if (tok.type === "link" || tok.type === "linkImage" || tok.type === "image") {
      if (tok.type === "link") {
        const linkRuns = inlineRuns(tok.tokens, { ...inherited, link: true });
        out.push(...linkRuns.length ? linkRuns : [{ text: tok.text ?? "", ...inherited, link: true }]);
      } else {
        out.push(...inlineRuns(tok.tokens, inherited));
        if (tok.text && !tok.tokens?.length) out.push({ text: tok.text, ...inherited });
      }
    } else if (tok.type === "br") {
      out.push({ text: "\n", ...inherited });
    } else if (tok.tokens?.length) {
      out.push(...inlineRuns(tok.tokens, inherited));
    } else if (tok.text) {
      out.push({ text: tok.text, ...inherited });
    }
  }
  return out;
}
function splitNewlines(runs) {
  const out = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part !== "") out[out.length - 1].push({ ...run, text: part });
    });
  }
  return out;
}
function repairMarkdown(md) {
  const lines = String(md ?? "").split("\n");
  const out = [...lines];
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1] ?? "";
    const cur = lines[i] ?? "";
    if (cur.trim() !== "" && cur.includes("|") && isDelimiterLine(next)) {
      const width = cellsOf(cur).length;
      if (width > 0) {
        out[i] = normalizeHeader(cur);
        out[i + 1] = delimiterOf(width);
      }
      i += 1;
      continue;
    }
    if (isDelimiterLine(cur) && cur.includes("|")) {
      out[i] = normalizeDelimiter(cur);
    }
  }
  return out.join("\n");
}
function isDelimiterLine(line) {
  const t = line.trim();
  if (t === "") return false;
  if (!/[—–－-]/.test(t)) return false;
  return /^[|:—–－\- ]*$/.test(t);
}
function cellsOf(line) {
  const parts = line.trim().split("|");
  if (parts.length > 0 && parts[0].trim() === "") parts.shift();
  if (parts.length > 0 && parts[parts.length - 1].trim() === "") parts.pop();
  return parts.map((c) => c.trim());
}
function delimiterOf(width) {
  return `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
}
function normalizeDelimiter(line) {
  const width = cellsOf(line).length;
  return width > 0 ? delimiterOf(width) : line;
}
function normalizeHeader(line) {
  const cells = cellsOf(line);
  if (cells.length === 0) return line;
  return `| ${cells.join(" | ")} |`;
}
function tokensToOps(tokens) {
  const ops = [];
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case "heading": {
        const depth = Math.min(6, Math.max(1, tok.depth ?? 1));
        ops.push({ kind: "heading", depth, runs: inlineRuns(tok.tokens) });
        break;
      }
      case "paragraph":
      case "text":
      case "html": {
        const runs = inlineRuns(tok.tokens);
        const fallback = runs.length ? runs : [{ text: (tok.text ?? tok.raw ?? "").replace(/<[^>]+>/g, "") }];
        for (const seg of splitNewlines(fallback)) if (seg.length) ops.push({ kind: "paragraph", runs: seg });
        break;
      }
      case "table": {
        const cellsOfRow = (cells) => (cells ?? []).map((cell) => {
          const runs = inlineRuns(cell.tokens);
          return runs.length ? runs : [{ text: cell.text ?? "" }];
        });
        const headerCells = cellsOfRow(tok.header);
        const width = headerCells.length;
        if (width > 0) {
          ops.push({ kind: "tableRow", cells: headerCells, headerRow: true });
          for (const row of tok.rows ?? []) {
            const cells = cellsOfRow(row);
            const padded = cells.slice(0, width);
            while (padded.length < width) padded.push([]);
            ops.push({ kind: "tableRow", cells: padded, headerRow: false });
          }
        } else {
          const fallback = [{ text: (tok.text ?? tok.raw ?? "").replace(/<[^>]+>/g, "") }];
          for (const seg of splitNewlines(fallback)) if (seg.length) ops.push({ kind: "paragraph", runs: seg });
        }
        break;
      }
      case "blockquote": {
        for (const inner of tok.tokens ?? []) {
          for (const op of tokensToOps([inner])) {
            if (op.kind === "paragraph" || op.kind === "heading") {
              ops.push({ kind: "quote", runs: op.runs.map((r) => ({ ...r, quote: true })) });
            } else {
              ops.push(op);
            }
          }
        }
        break;
      }
      case "list": {
        const listDepth = Math.max(0, Math.min(3, tok.depth ?? 0));
        (tok.items ?? []).forEach((item, i) => {
          const marker = tok.ordered ? `${(tok.depth ?? 0) + i + 1}. ` : "• ";
          const runs = [{ text: marker }];
          const inline = [];
          for (const it of item.tokens ?? []) {
            if (it.type === "code") {
              ops.push({ kind: "codeblock", code: String(it.text ?? ""), ...it.lang ? { lang: String(it.lang) } : {} });
            } else if (it.type === "list") {
              ops.push({ kind: "listItem", ordered: !!tok.ordered, marker, runs: [...runs, ...inlineRuns(inline)], listDepth });
              inline.length = 0;
              runs.length = 1;
              ops.push(...tokensToOps([it]));
              return;
            } else {
              inline.push(it);
            }
          }
          runs.push(...inlineRuns(inline));
          ops.push({ kind: "listItem", ordered: !!tok.ordered, marker, runs, listDepth });
        });
        break;
      }
      case "code": {
        ops.push({ kind: "codeblock", code: String(tok.text ?? ""), ...tok.lang ? { lang: String(tok.lang) } : {} });
        break;
      }
      case "hr": {
        ops.push({ kind: "rule" });
        break;
      }
      case "space":
      case "def":
        break;
      // 空行不画（段落间距由 gap 统一给）
      default: {
        if (tok.text && tok.text.trim() !== "") ops.push({ kind: "paragraph", runs: [{ text: tok.text }] });
      }
    }
    if (tok.type !== "space" && tok.type !== "def" && tok.type !== "code") {
      ops.push({ kind: "gap", height: MD_SPACING.blockGap });
    }
  }
  return ops;
}
function layoutDocument(ops, opts) {
  const measure = opts.measure ?? measureWidth;
  const inner = opts.width - opts.padding * 2;
  const bodyLh = Math.ceil(opts.fontPx * opts.lineHeightRatio);
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const codeLhRatio = opts.codeLineHeightRatio ?? MD_DEFAULTS.codeLineHeightRatio;
  const codePadX = MD_DEFAULTS.codePadX;
  const codePadY = MD_DEFAULTS.codePadY;
  const lines = [];
  let blockSeq = 0;
  for (const op of ops) {
    if (op.kind === "gap") {
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: op.height });
      continue;
    }
    if (op.kind === "rule") {
      lines.push({ kind: "rule", fontSize: 0, lineHeight: 0, height: MD_SPACING.ruleHeight });
      continue;
    }
    if (op.kind === "codeblock") {
      const group = `code-${blockSeq++}`;
      const codeIndent = codePadX * 2;
      const codeInner = Math.max(1, inner - codeIndent);
      const codeLh = Math.ceil(opts.codeFontPx * codeLhRatio);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapTop });
      const codeLines = [];
      const rawLines = op.code.replace(/\r?\n+$/, "").split(/\r?\n/);
      for (const [li, codeLine] of rawLines.entries()) {
        const wrapped = wrapRuns([{ text: codeLine, code: true }], codeInner, measure, opts.codeFontPx);
        for (const [wi, w] of wrapped.entries()) {
          codeLines.push({
            kind: "code",
            runs: w,
            fontSize: opts.codeFontPx,
            lineHeight: codeLh,
            indent: codeIndent,
            blockGroup: group,
            // 语言标签只挂在块内第一行（绘制侧在右上角画一次）。
            ...li === 0 && wi === 0 && op.lang ? { codeLang: op.lang } : {}
          });
        }
      }
      if (codeLines.length === 0) {
        codeLines.push({
          kind: "code",
          runs: [],
          fontSize: opts.codeFontPx,
          lineHeight: codeLh,
          indent: codeIndent,
          blockGroup: group,
          ...op.lang ? { codeLang: op.lang } : {}
        });
      }
      codeLines[0].blockFirst = true;
      codeLines[codeLines.length - 1].blockLast = true;
      lines.push(...codeLines);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapBottom });
      continue;
    }
    if (op.kind === "tableRow") {
      const colW = op.cells.length > 0 ? inner / op.cells.length : inner;
      const cellW = Math.max(1, colW - MD_SPACING.tableCellPadX);
      const cellLines = op.cells.map((cell) => wrapRuns(cell, cellW, measure, opts.fontPx));
      const maxRows = Math.max(1, ...cellLines.map((cl) => cl.length));
      lines.push({
        kind: "table",
        cells: op.cells,
        cellLines,
        headerRow: op.headerRow,
        fontSize: opts.fontPx,
        lineHeight: bodyLh,
        height: maxRows * bodyLh,
        indent: 0
      });
      continue;
    }
    const depth = op.kind === "heading" ? Math.min(opts.headingSizes.length, Math.max(1, op.depth)) : 0;
    const fontPx = depth ? opts.headingSizes[depth - 1] : opts.fontPx;
    const lh = Math.ceil(fontPx * (depth ? headingLhRatio : opts.lineHeightRatio));
    const listIndent = op.kind === "listItem" ? Math.max(0, Math.min(3, op.listDepth ?? 0)) * MD_SPACING.listIndentPerLevel : 0;
    const availWidth = Math.max(1, inner - listIndent);
    const opRuns = depth ? op.runs.map((r) => ({ ...r, bold: true })) : op.runs;
    const quoteGroup = op.kind === "quote" ? `quote-${blockSeq++}` : void 0;
    const quoteLines = [];
    for (const seg of splitNewlines(opRuns)) {
      const wrapped = wrapRuns(seg, availWidth, measure, fontPx);
      for (const w of wrapped) {
        quoteLines.push({
          kind: op.kind === "heading" ? "heading" : op.kind === "listItem" ? "list" : op.kind === "quote" ? "quote" : "body",
          runs: w,
          fontSize: fontPx,
          lineHeight: lh,
          indent: op.kind === "quote" ? MD_SPACING.quoteIndent : listIndent,
          depth: depth || void 0,
          ...op.kind === "listItem" ? { listDepth: op.listDepth ?? 0 } : {},
          ...quoteGroup ? { blockGroup: quoteGroup } : {}
        });
      }
    }
    if (quoteGroup && quoteLines.length > 0) {
      quoteLines[0].blockFirst = true;
      quoteLines[quoteLines.length - 1].blockLast = true;
    }
    lines.push(...quoteLines);
  }
  return lines;
}
function paginateLines(lines, opts) {
  const maxPages = opts.maxPages ?? MD_DEFAULTS.maxPages;
  const suffix = opts.suffix ?? MD_DEFAULTS.truncatedSuffix;
  const fontPx = opts.fontPx ?? MD_DEFAULTS.headingSizes[0];
  const titleHeight = opts.title ? Math.ceil(fontPx * MD_DEFAULTS.lineHeightRatio) + MD_SPACING.titleGap : 0;
  const pages = [];
  let cur = [];
  let height = titleHeight;
  for (const line of lines) {
    const h = "height" in line && typeof line.height === "number" ? line.height : line.lineHeight;
    if (cur.length > 0 && height + h > opts.maxHeight) {
      pages.push(cur);
      cur = [];
      height = titleHeight;
    }
    cur.push(line);
    height += h;
  }
  if (cur.length > 0) pages.push(cur);
  const capped = pages.slice(0, maxPages);
  if (pages.length > maxPages && capped.length > 0) {
    capped[capped.length - 1] = [
      ...capped[capped.length - 1],
      {
        kind: "truncated",
        runs: [{ text: suffix }],
        fontSize: MD_DEFAULTS.fontPx,
        lineHeight: Math.ceil(MD_DEFAULTS.fontPx * MD_DEFAULTS.lineHeightRatio)
      }
    ];
  }
  return capped;
}
var SYSTEM_FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\msyhbd.ttc",
  "C:\\Windows\\Fonts\\simhei.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/System/Library/Fonts/PingFang.ttc"
];
function userFontDirOf(deps = {}) {
  return deps.userFontDir ?? join(homedir(), ".as-one", "fonts");
}
function fontFilesFromPath(path) {
  const bold = boldSiblingPathOf(path);
  return bold ? { regular: path, bold } : { regular: path };
}
function toFontResolution(files) {
  return {
    path: files.regular,
    family: "AsOneCjk",
    ...files.bold ? { boldPath: files.bold } : {}
  };
}
function resolveFontFiles(deps = {}) {
  const configured = fontPathsOf(deps);
  const regularRaw = (configured.regular ?? "").trim();
  if (regularRaw !== "") {
    if (!existsSync(regularRaw)) {
      throw new MdImageUnavailableError(
        `字体路径不存在（设置项 bot.md.font.regular）：${regularRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`
      );
    }
    const boldRaw = (configured.bold ?? "").trim();
    if (boldRaw !== "") {
      if (!existsSync(boldRaw)) {
        throw new MdImageUnavailableError(
          `字体路径不存在（设置项 bot.md.font.bold）：${boldRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`
        );
      }
      return { regular: regularRaw, bold: boldRaw };
    }
    return { regular: regularRaw, bold: boldSiblingPathOf(regularRaw) };
  }
  const userPath = userFontPathOf(deps);
  if (userPath) return { regular: userPath, bold: boldSiblingPathOf(userPath) };
  const systemPath = systemFontPathOf(deps);
  if (systemPath) return { regular: systemPath, bold: boldSiblingPathOf(systemPath) };
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`
  );
}
function boldSiblingPathOf(regularPath) {
  const base = basename(regularPath);
  const ext = extname(base);
  const stem = base.slice(0, base.length - ext.length);
  if (!/regular/i.test(stem)) return void 0;
  const candidate = join(dirname(regularPath), `${stem.replace(/regular/i, "Bold")}${ext}`);
  try {
    if (existsSync(candidate)) return candidate;
  } catch {
  }
  return void 0;
}
function userFontPathOf(deps = {}) {
  const userDir = userFontDirOf(deps);
  try {
    const names = readdirSync(userDir).filter((name2) => /\.(ttf|otf|ttc)$/i.test(name2) && !name2.startsWith(".")).sort((a, b) => {
      const ra = /regular/i.test(a) ? 0 : 1;
      const rb = /regular/i.test(b) ? 0 : 1;
      return ra - rb || a.localeCompare(b);
    });
    for (const name2 of names) {
      const path = join(userDir, name2);
      if (existsSync(path)) return path;
    }
  } catch {
  }
  return null;
}
function systemFontPathOf(deps = {}) {
  for (const path of deps.systemFonts ?? SYSTEM_FONT_CANDIDATES) {
    if (existsSync(path)) return path;
  }
  return null;
}
var NATIVE_CJK_FAMILIES = [
  "Microsoft YaHei",
  "Microsoft YaHei UI",
  "PingFang SC",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "Noto Sans SC",
  "WenQuanYi Micro Hei",
  "Heiti SC",
  "SimHei"
];
function nativeCjkFamilyOf(canvas) {
  const families = (canvas.GlobalFonts?.families ?? []).map((f) => String(f.family));
  const lower = families.map((f) => f.toLowerCase());
  for (const want of NATIVE_CJK_FAMILIES) {
    const idx = lower.indexOf(want.toLowerCase());
    if (idx >= 0) return families[idx];
  }
  return "";
}
function registerFontPath(canvas, font) {
  registerFace(canvas, font.path, font.family, 400);
  if (font.boldPath && font.boldPath !== font.path) {
    registerFace(canvas, font.boldPath, font.family, 700);
  }
  return font.family;
}
function registerFace(canvas, path, family, weight) {
  const label = weight === 700 ? "粗体字体注册失败" : "字体注册失败";
  try {
    const registered = canvas.GlobalFonts.registerFromPath(path, family, {
      weight,
      style: "normal"
    });
    if (registered) return;
  } catch (error) {
    throw new MdImageUnavailableError(
      `${label}（${path}）：${error instanceof Error ? error.message : String(error)}`
    );
  }
  throw new MdImageUnavailableError(`${label}（${path}）：canvas 未返回 family`);
}
function registerCjkFont(canvas, deps = {}) {
  if (deps.resolveFont) return registerFontPath(canvas, deps.resolveFont(deps));
  const configured = fontPathsOf(deps);
  if ((configured.regular ?? "").trim() !== "") {
    return registerFontPath(canvas, toFontResolution(resolveFontFiles(deps)));
  }
  const userPath = userFontPathOf(deps);
  if (userPath) return registerFontPath(canvas, toFontResolution(fontFilesFromPath(userPath)));
  const native = nativeCjkFamilyOf(canvas);
  if (native) return native;
  const systemPath = systemFontPathOf(deps);
  if (systemPath) return registerFontPath(canvas, toFontResolution(fontFilesFromPath(systemPath)));
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`
  );
}
function monoFamilyOf(canvas, cjkFamily) {
  const families = new Set((canvas.GlobalFonts?.families ?? []).map((f) => String(f.family).toLowerCase()));
  for (const want of [
    "Cascadia Code",
    "Cascadia Mono",
    "Consolas",
    "JetBrains Mono",
    "Menlo",
    "Source Code Pro",
    "DejaVu Sans Mono",
    "Courier New"
  ]) {
    if (families.has(want.toLowerCase())) return want;
  }
  return cjkFamily;
}
var CANVAS_SPEC = ["@napi-rs", "canvas"].join("/");
var MARKED_SPEC = "marked";
async function loadCanvas(deps) {
  try {
    return deps.importers?.canvas ? await deps.importers.canvas() : await import(CANVAS_SPEC);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 @napi-rs/canvas（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`
    );
  }
}
async function loadMarked(deps) {
  try {
    return deps.importers?.marked ? await deps.importers.marked() : await import(MARKED_SPEC);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 marked（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`
    );
  }
}
function fillRounded(ctx, x, y, w, h, r, fill) {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = fill;
  if (typeof ctx.roundRect === "function" && typeof ctx.fill === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, w, h);
}
function strokeRounded(ctx, x, y, w, h, r, color) {
  if (w <= 0 || h <= 0) return;
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = 1;
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y);
  ctx.stroke();
}
function hLine(ctx, x1, x2, y, color, width = 1) {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}
function vLine(ctx, x, y1, y2, color, width = 1) {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y1);
  ctx.lineTo(x, y2);
  ctx.stroke();
}
function drawPage(canvas, lines, opts, cjkFamily, monoFamily, totalPages, pageIndex, measure = measureWidth) {
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const header = opts.title ? Math.ceil(opts.headingSizes[0] * headingLhRatio) + MD_SPACING.titleHeaderGap : 0;
  const lineHeightOf = (l) => "height" in l && typeof l.height === "number" ? l.height : l.lineHeight;
  const bodyHeight = lines.reduce((sum, l) => sum + lineHeightOf(l), 0);
  const height = Math.max(1, Math.ceil(header + bodyHeight + opts.padding * 2));
  const surface = canvas.createCanvas(opts.width, height);
  const ctx = surface.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = MD_THEME.background;
  ctx.fillRect(0, 0, surface.width, surface.height);
  const inner = opts.width - opts.padding * 2;
  const left = opts.padding;
  const right = opts.width - opts.padding;
  let y = opts.padding;
  if (opts.title) {
    ctx.font = fontFor(opts.headingSizes[0], cjkFamily, true);
    ctx.fillStyle = MD_THEME.heading;
    const label = totalPages > 1 ? `${opts.title}（${pageIndex + 1}/${totalPages}）` : opts.title;
    ctx.fillText(label, left, y);
    y += header;
  }
  const tops = [];
  let acc = y;
  for (const line of lines) {
    tops.push(acc);
    acc += lineHeightOf(line);
  }
  let tableRowSeq = 0;
  const tableGroups = [];
  {
    let i = 0;
    while (i < lines.length) {
      if (lines[i].kind === "table") {
        const first = i;
        while (i < lines.length && lines[i].kind === "table") i += 1;
        tableGroups.push({ first, last: i - 1 });
        continue;
      }
      i += 1;
    }
  }
  const groupRange = /* @__PURE__ */ new Map();
  lines.forEach((line, i) => {
    const g = line.blockGroup;
    if (!g) return;
    const hit = groupRange.get(g);
    if (hit) hit.last = i;
    else groupRange.set(g, { first: i, last: i, kind: line.kind });
  });
  for (const [, range] of groupRange) {
    const firstLine = lines[range.first];
    const lastLine = lines[range.last];
    const top = tops[range.first];
    const bottom = tops[range.last] + lineHeightOf(lastLine);
    if (range.kind === "code") {
      const bh = bottom - top + MD_DEFAULTS.codePadY * 2;
      const by = top - MD_DEFAULTS.codePadY;
      fillRounded(ctx, left, by, inner, bh, MD_DEFAULTS.codeRadius, MD_THEME.codeBlockBg);
      strokeRounded(ctx, left, by, inner, bh, MD_DEFAULTS.codeRadius, MD_THEME.codeBorder);
      fillRounded(
        ctx,
        left,
        by + 1,
        MD_SPACING.codeBarWidth,
        Math.max(1, bh - 2),
        MD_SPACING.codeBarRadius,
        MD_THEME.codeBar
      );
      if (firstLine.codeLang) {
        const lang = firstLine.codeLang.trim();
        if (lang !== "") {
          ctx.font = fontFor(11, monoFamily, false);
          ctx.fillStyle = MD_THEME.codeLangText;
          const w = measure(lang, 11, true, false, false);
          ctx.fillText(lang, right - 10 - w, by + 4);
        }
      }
      continue;
    }
    if (range.kind === "quote") {
      vLine(
        ctx,
        left + MD_SPACING.quoteBarOffsetX,
        top + MD_SPACING.quoteBarInsetY,
        bottom - MD_SPACING.quoteBarInsetY,
        MD_THEME.quoteBar,
        MD_SPACING.barWidth
      );
    }
  }
  for (const [i, line] of lines.entries()) {
    const h = lineHeightOf(line);
    const top = tops[i];
    if (line.kind === "rule") {
      hLine(ctx, left, right, top + h / 2, MD_THEME.rule);
      continue;
    }
    if (line.kind === "gap") continue;
    if (line.kind === "table") {
      const cells = line.cells ?? [];
      if (cells.length > 0) {
        const colW = inner / cells.length;
        const rowIndex = line.headerRow ? -1 : tableRowSeq;
        if (line.headerRow) {
          ctx.fillStyle = MD_THEME.tableHeadBg;
          ctx.fillRect(left, top, inner, h);
        } else if (rowIndex % 2 === 1) {
          ctx.fillStyle = MD_THEME.tableStripeBg;
          ctx.fillRect(left, top, inner, h);
        }
        if (!line.headerRow) tableRowSeq += 1;
        const rows = line.cellLines ?? cells.map((cell) => [cell]);
        let cx = left + MD_SPACING.tableCellPadX / 2;
        for (let ci = 0; ci < cells.length; ci++) {
          const cellRows = rows[ci] ?? [];
          for (let ri = 0; ri < cellRows.length; ri++) {
            let tx = cx;
            for (const run of cellRows[ri]) {
              const family = run.code ? monoFamily : cjkFamily;
              const bold = !!line.headerRow || !!run.bold;
              ctx.font = fontFor(line.fontSize, family, bold, !!run.italic);
              ctx.fillStyle = run.quote ? MD_THEME.quoteText : run.code ? MD_THEME.inlineCodeText : MD_THEME.text;
              ctx.fillText(run.text, tx, top + ri * line.lineHeight + MD_SPACING.tableCellBaseline);
              tx += measure(run.text, line.fontSize, !!run.code, bold, !!run.italic);
            }
          }
          cx += colW;
        }
        hLine(ctx, left, right, top + h - 0.5, MD_THEME.tableInnerBorder);
        if (line.headerRow) hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
        for (let ci = 1; ci < cells.length; ci++) {
          vLine(ctx, left + colW * ci, top, top + h, MD_THEME.tableInnerBorder);
        }
        y = top + h;
        continue;
      }
    }
    let x = left + (line.indent ?? 0);
    const underlineWidths = [];
    const inCodeBlock = line.kind === "code";
    for (const run of line.runs ?? []) {
      const family = run.code ? monoFamily : cjkFamily;
      const bold = !!run.bold;
      const italic = !!run.italic;
      const w = measure(run.text, line.fontSize, !!run.code, bold, italic);
      ctx.font = fontFor(line.fontSize, family, bold, italic);
      if (run.code && !inCodeBlock) {
        fillRounded(
          ctx,
          x - MD_DEFAULTS.codePadX,
          top - MD_DEFAULTS.codePadY + 1,
          w + MD_DEFAULTS.codePadX * 2,
          line.fontSize + MD_DEFAULTS.codePadY * 2,
          MD_DEFAULTS.inlineCodeRadius,
          MD_THEME.inlineCodeBg
        );
        ctx.font = fontFor(line.fontSize, family, bold, italic);
      }
      ctx.fillStyle = run.link ? MD_THEME.link : run.quote ? MD_THEME.quoteText : inCodeBlock ? MD_THEME.codeText : run.code ? MD_THEME.inlineCodeText : line.kind === "heading" ? MD_THEME.heading : MD_THEME.text;
      ctx.fillText(run.text, x, top);
      if (run.link) underlineWidths.push({ x, w });
      x += w;
    }
    if (underlineWidths.length > 0) {
      const uy = top + Math.round(line.fontSize * 1.16);
      for (const u of underlineWidths) hLine(ctx, u.x, u.x + u.w, uy, MD_THEME.link, 1);
    }
    y = top + h;
  }
  for (const g of tableGroups) {
    const lastLine = lines[g.last];
    const top = tops[g.first];
    const bottom = tops[g.last] + lineHeightOf(lastLine);
    hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
    hLine(ctx, left, right, bottom - 0.5, MD_THEME.tableBorder);
    vLine(ctx, left + 0.5, top, bottom, MD_THEME.tableBorder);
    vLine(ctx, right - 0.5, top, bottom, MD_THEME.tableBorder);
  }
  return surface.toBuffer("image/png", { compressionLevel: 1, filters: 8 });
}
async function renderWithDeps(md, opts, deps) {
  const [canvas, marked] = await Promise.all([loadCanvas(deps), loadMarked(deps)]);
  const cjkFamily = registerCjkFont(canvas, deps);
  const monoFamily = monoFamilyOf(canvas, cjkFamily);
  const measureCtx = canvas.createCanvas(1, 1).getContext("2d");
  const measure = makeCanvasMeasure(measureCtx, cjkFamily, monoFamily);
  const tokens = marked.lexer(repairMarkdown(String(md ?? "")));
  const ops = tokensToOps(tokens);
  if (opts.title && ops[0]?.kind === "heading") {
    const h1 = ops[0].runs.map((r) => r.text).join("").trim();
    if (h1 === opts.title.trim()) ops.shift();
  }
  const lines = layoutDocument(ops, {
    width: opts.width,
    padding: MD_DEFAULTS.padding,
    fontPx: MD_DEFAULTS.fontPx,
    lineHeightRatio: MD_DEFAULTS.lineHeightRatio,
    headingLineHeightRatio: MD_DEFAULTS.headingLineHeightRatio,
    codeLineHeightRatio: MD_DEFAULTS.codeLineHeightRatio,
    headingSizes: MD_DEFAULTS.headingSizes,
    codeFontPx: MD_DEFAULTS.codeFontPx,
    measure
  });
  const pages = paginateLines(lines, {
    maxHeight: opts.maxHeight,
    title: opts.title,
    maxPages: MD_DEFAULTS.maxPages
  });
  if (pages.length === 0) throw new MdImageUnavailableError("Markdown 内容为空，无法生成图片");
  return pages.map(
    (page, i) => drawPage(
      canvas,
      page,
      {
        width: opts.width,
        padding: MD_DEFAULTS.padding,
        title: opts.title,
        fontPx: MD_DEFAULTS.fontPx,
        headingSizes: MD_DEFAULTS.headingSizes,
        lineHeightRatio: MD_DEFAULTS.lineHeightRatio,
        headingLineHeightRatio: MD_DEFAULTS.headingLineHeightRatio
      },
      cjkFamily,
      monoFamily,
      pages.length,
      i,
      measure
    )
  );
}
async function withTimeout(work, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new MdImageUnavailableError(`渲染超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function renderMarkdownPages(md, opts, deps = {}) {
  let work;
  if (deps.renderPages) {
    work = Promise.resolve().then(() => deps.renderPages(md, opts));
  } else if (deps.render) {
    work = Promise.resolve().then(() => deps.render(md, opts)).then((one) => [one]);
  } else {
    work = renderWithDeps(md, opts, deps);
  }
  return withTimeout(work, deps.timeoutMs ?? MD_DEFAULTS.timeoutMs);
}

// src/reply-image.ts
var REPLY_IMAGE_MIN_CHARS = 200;
var HEADING_RE = /^#{1,6}\s/;
var LIST_RE = /^[-*+]\s/;
var ORDERED_LIST_RE = /^\d+\.\s/;
var QUOTE_RE = /^>\s/;
var INDENT_CODE_RE = /^(?: {4}|\t)/;
function hasMarkdownFeatures(text) {
  const lines = String(text ?? "").split("\n");
  for (const line of lines) {
    if (HEADING_RE.test(line)) return true;
    if (LIST_RE.test(line)) return true;
    if (ORDERED_LIST_RE.test(line)) return true;
    if (QUOTE_RE.test(line)) return true;
    if (INDENT_CODE_RE.test(line)) return true;
    if (line.includes("```") || line.includes("~~~")) return true;
    if (line.includes("**") || line.includes("__")) return true;
    if (line.includes("`")) return true;
    if (line.includes("|")) return true;
  }
  return false;
}
function shouldRenderReplyImage(text) {
  const body = String(text ?? "");
  if (hasMarkdownFeatures(body)) return { image: true, reason: "markdown" };
  if (body.length > REPLY_IMAGE_MIN_CHARS) return { image: true, reason: "length" };
  return { image: false, reason: null };
}

// src/bot-reply.ts
function isTransientNetworkError(err) {
  if (!err || typeof err !== "object") return false;
  const e = err;
  if (typeof e.name === "string" && e.name === "TimeoutError") return true;
  if (typeof e.name === "string" && e.name === "TypeError" && typeof e.message === "string" && e.message.includes("fetch failed")) {
    return true;
  }
  const codes = [e.code, e.cause?.code];
  for (const code of codes) {
    if (typeof code !== "string") continue;
    if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(code)) return true;
    if (code.startsWith("UND_ERR_")) return true;
  }
  return false;
}
var TOOL_RPC_PREFIX = "as-one-tool:";
var delivered = /* @__PURE__ */ new Map();
var channel;
var logger2;
function setReplyChannel(next, log) {
  channel = next;
  logger2 = log ?? logger2;
}
function bindingForSession(sessionId) {
  const { bindings } = loadBindings();
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (binding.session === sessionId) return binding;
  }
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (resolveSessionRef(binding.session) === sessionId) return binding;
  }
  return void 0;
}
function onUserMessage(sessionId, rpcId) {
  if (typeof rpcId === "string" && rpcId.startsWith(TOOL_RPC_PREFIX)) return;
  delivered.set(sessionId, false);
}
function wasDelivered(sessionId) {
  return delivered.get(sessionId) === true;
}
async function sendReply(sessionId, text) {
  if (sessionId === "") return { ok: false, error: "无法确定当前会话" };
  const body = String(text ?? "").trim();
  if (body === "") return { ok: false, error: "发送内容不能为空" };
  const binding = bindingForSession(sessionId);
  const target = binding ? targetOfRoute(binding.route) : null;
  if (!target) {
    return { ok: false, error: "当前会话未绑定 QQ 路由（检查 ~/.as-one/bot-bindings.json），无法发送" };
  }
  if (delivered.get(sessionId) === true) {
    return { ok: false, error: "本回合已发送过一次消息；只有新的用户消息才会刷新次数" };
  }
  if (!channel) {
    return { ok: false, error: "QQ 通道未就绪（插件行未挂载），发送失败" };
  }
  const route = { kind: target.kind, id: target.id };
  const decision = shouldRenderReplyImage(body);
  if (decision.image) {
    if (!channel.sendImage) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 sendImage（bot-channel 行未就绪），请重启 DSH"
      };
    }
    let rendered = false;
    try {
      const pngs = await renderMarkdownPages(body, { width: 1140, maxHeight: 5400 });
      if (pngs.length === 0) throw new Error("渲染结果为空");
      rendered = true;
      for (const png of pngs) await channel.sendImage(route, png, { replyTo: "auto" });
    } catch (err) {
      logger2?.warn?.(`[as-one] bot-reply 回复转图片失败 (${sessionId}):`, err);
      const raw = err instanceof Error ? err.message : String(err);
      const reason = raw.length > 180 ? `${raw.slice(0, 180)}…` : raw;
      const error = rendered && isTransientNetworkError(err) ? `❌ 回复发送失败：${reason}（已重试 1 次）` : `❌ 回复转图片失败：${reason}（原文 ${body.length} 字，未发送，请重试或让模型精简）`;
      return { ok: false, error };
    }
  } else {
    if (!channel.send) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 send（bot-channel 行未就绪），请重启 DSH"
      };
    }
    try {
      await channel.send(route, body);
    } catch (err) {
      logger2?.warn?.(`[as-one] bot-reply send failed (${sessionId}):`, err);
      return { ok: false, error: `发送失败：${err.message ?? String(err)}` };
    }
  }
  delivered.set(sessionId, true);
  return { ok: true };
}

// src/bot-relay.ts
function ackRouteKey(route) {
  return `${route.kind}:${route.id}`;
}
function buildUserMessage(text, rpcId) {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: rpcId === void 0 ? { kind: "user" } : { kind: "user", rpcId }
  };
}
function assistantTextOf(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => typeof part === "object" && part !== null).filter((part) => part.type === "text").map((part) => typeof part.text === "string" ? part.text : "").join("");
}
var CLAIM_PREFIX = "as-one-bot:";
var QUOTE_GUIDE = "（说明：消息开头以「[引用 …]」标注的若干行是用户引用的原消息，其后才是用户真正想说的话。请先针对被引用的内容回应，再谈自己的观点；不要复述引用全文。）";
var PENDING_TTL_MS = 10 * 6e4;
var MAX_PENDING = 8;
var MAX_CLAIMS = 200;
var CLAIM_TTL_MS = 15 * 6e4;
function rawAgentOf(entry) {
  if (!entry || typeof entry !== "object") return void 0;
  const handle = entry;
  return handle.agent ?? entry;
}
async function ensureSessionAgent(agents, sessionId) {
  try {
    const live = agents?.get?.(sessionId);
    if (live) return rawAgentOf(live);
  } catch {
  }
  if (typeof agents?.resume !== "function") return void 0;
  try {
    const handle = await agents.resume({ resumeSessionId: sessionId });
    return rawAgentOf(handle);
  } catch {
    return void 0;
  }
}
function isCleanEnd(reason) {
  const kind = reason?.kind;
  return kind === void 0 || kind === null || kind === "completed";
}
function createRelay(options) {
  const { agents, channel: channel2, logger: logger3 } = options;
  const handles = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const claims = /* @__PURE__ */ new Map();
  const claimed = /* @__PURE__ */ new Set();
  const lastText = /* @__PURE__ */ new Map();
  const routes = /* @__PURE__ */ new Map();
  const pushPending = (sessionId, at) => {
    const list = pending.get(sessionId) ?? [];
    list.push(at);
    while (list.length > MAX_PENDING) list.shift();
    pending.set(sessionId, list);
  };
  const claimMessage = (sessionId, route) => {
    claimed.add(sessionId);
    routes.set(sessionId, route);
  };
  const ensureAgent = async (sessionId) => {
    try {
      const live = agents?.get?.(sessionId);
      if (live) return rawAgentOf(live);
    } catch {
    }
    const cached = handles.get(sessionId);
    if (cached) return rawAgentOf(cached);
    if (typeof agents?.resume !== "function") return void 0;
    try {
      const handle = await agents.resume({ resumeSessionId: sessionId });
      handles.set(sessionId, handle);
      return rawAgentOf(handle);
    } catch (err) {
      logger3?.warn?.(`[as-one] bot relay resume failed (${sessionId}):`, err);
      return void 0;
    }
  };
  const pruneClaims = () => {
    const now = Date.now();
    for (const [id, claim] of claims) {
      if (now - claim.at > CLAIM_TTL_MS) claims.delete(id);
    }
    if (claims.size > MAX_CLAIMS) {
      const extra = claims.size - MAX_CLAIMS;
      let index = 0;
      for (const id of claims.keys()) {
        if (index >= extra) break;
        claims.delete(id);
        index += 1;
      }
    }
  };
  return {
    /** 投递一条 QQ 消息到已绑定会话；返回是否成功唤起。 */
    async deliver(sessionId, route, text) {
      const body = String(text ?? "").trim();
      if (sessionId === "" || body === "") return false;
      const payload = body.startsWith("[引用") ? `${body}
${QUOTE_GUIDE}` : body;
      routes.set(sessionId, route);
      const agent = await ensureAgent(sessionId);
      if (!agent) {
        logger3?.warn?.(`[as-one] bot relay: session not found (${sessionId})`);
        return false;
      }
      const claimId = `${CLAIM_PREFIX}${randomUUID()}`;
      claims.set(claimId, { sessionId, route, at: Date.now() });
      pruneClaims();
      const message = buildUserMessage(payload, claimId);
      pushPending(sessionId, Date.now());
      try {
        if (typeof agent.steer === "function") agent.steer(message);
        else if (typeof agent.followup === "function") agent.followup(message);
        else {
          logger3?.warn?.(`[as-one] bot relay: agent has no steer/followup (${sessionId})`);
          return false;
        }
        return true;
      } catch (err) {
        logger3?.warn?.(`[as-one] bot relay steer failed (${sessionId}):`, err);
        return false;
      }
    },
    /** 订阅 session/event 后按会话喂进来。 */
    onSessionEvent(sessionId, event) {
      const type = event?.type;
      if (type === "user/message" || type === "agent/inbox/spliced") {
        const list = type === "user/message" ? [event.data] : event.data?.inserted ?? [];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const rpcId = item.source?.rpcId;
          if (typeof rpcId !== "string" || !rpcId.startsWith(CLAIM_PREFIX)) continue;
          const claim = claims.get(rpcId);
          if (!claim) continue;
          claims.delete(rpcId);
          claimMessage(sessionId, claim.route);
        }
        return;
      }
      if (type === "turn/start") {
        if (claimed.has(sessionId)) return;
        const list = pending.get(sessionId);
        while (list !== void 0 && list.length > 0 && Date.now() - (list[0] ?? 0) > PENDING_TTL_MS) list.shift();
        const at = list?.shift();
        if (at !== void 0 && Date.now() - at <= PENDING_TTL_MS && routes.has(sessionId)) {
          claimMessage(sessionId, routes.get(sessionId));
        }
        return;
      }
      if (type === "assistant/message") {
        if (!claimed.has(sessionId)) return;
        const text = assistantTextOf(event);
        if (text.trim() !== "") lastText.set(sessionId, text);
        return;
      }
      if (type === "turn/end") {
        if (!claimed.has(sessionId)) return;
        claimed.delete(sessionId);
        const ackRoute = routes.get(sessionId);
        if (ackRoute) flushAckRecall(ackRouteKey(ackRoute));
        const text = lastText.get(sessionId);
        lastText.delete(sessionId);
        const route = routes.get(sessionId);
        if (text === void 0 || text.trim() === "" || route === void 0) return;
        if (!isCleanEnd(event.data?.reason)) return;
        if (wasDelivered(sessionId)) return;
        void sendReply(sessionId, text).then((result) => {
          if (result.ok && ackRoute) flushAckRecall(ackRouteKey(ackRoute));
          if (!result.ok && result.error) {
            logger3?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, result.error);
          }
        }).catch((err) => {
          logger3?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, err);
        });
      }
    },
    /** 行卸载：取消并释放本中继 resume 出来的句柄。 */
    dispose() {
      for (const handle of handles.values()) {
        try {
          handle.agent?.cancel?.({ kind: "user" });
        } catch {
        }
        try {
          void Promise.resolve(handle.dispose?.()).catch(() => {
          });
        } catch {
        }
      }
      handles.clear();
      pending.clear();
      claims.clear();
      claimed.clear();
      lastText.clear();
      routes.clear();
    }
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
  const entries2 = Object.entries(cache);
  if (entries2.length <= GROUP_CACHE_LIMIT) return { ...cache };
  const stampOf = (iso) => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : 0;
  };
  entries2.sort((a, b) => stampOf(b[1]) - stampOf(a[1]));
  const kept = entries2.slice(0, GROUP_CACHE_LIMIT);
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

// src/bot-notice-store.ts
var lastNotice = /* @__PURE__ */ new Map();
function rememberNoticeSession(routeKey, sessionId) {
  const key = String(routeKey ?? "").trim();
  const sid = String(sessionId ?? "").trim();
  if (key === "" || sid === "") return;
  lastNotice.set(key, sid);
}
function noticeSessionOf(routeKey) {
  return lastNotice.get(String(routeKey ?? "").trim()) ?? "";
}
function clearNoticeSessions() {
  lastNotice.clear();
}
var activeNotices = /* @__PURE__ */ new Map();
function rememberActiveNotice(routeKey, untilMs) {
  const key = String(routeKey ?? "").trim();
  if (key === "") return;
  if (!Number.isFinite(untilMs) || untilMs <= 0) return;
  activeNotices.set(key, untilMs);
}
function activeNoticeUntilOf(routeKey) {
  const key = String(routeKey ?? "").trim();
  if (key === "") return 0;
  const until = activeNotices.get(key) ?? 0;
  return Number.isFinite(until) && until > Date.now() ? until : 0;
}
function clearActiveNotice(routeKey) {
  activeNotices.delete(String(routeKey ?? "").trim());
}

// src/bot-auto-session.ts
function defaultTitleOf(key) {
  return `QQ ${key}`;
}
function createAutoSessions(deps) {
  const cache = /* @__PURE__ */ new Map();
  const retitled = /* @__PURE__ */ new Set();
  const retitleInflight = /* @__PURE__ */ new Set();
  let loaded = false;
  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    const storage = deps.storage;
    if (!storage) return;
    try {
      const raw = storage.load();
      for (const [key, value] of Object.entries(raw)) {
        const v = value;
        const sid = typeof v === "string" ? v.trim() : String(v?.sessionId ?? "").trim();
        if (key.trim() !== "" && sid !== "") {
          cache.set(key, sid);
          if (v && typeof v === "object" && v.retitled) {
            retitled.add(key);
          }
        }
      }
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动会话表读取失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  const persist = () => {
    const storage = deps.storage;
    if (!storage) return;
    try {
      const entries2 = {};
      for (const [key, sid] of cache) {
        entries2[key] = { sessionId: sid, ...retitled.has(key) ? { retitled: true } : {} };
      }
      storage.save(entries2);
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动会话表写入失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  const enabled = (bot) => deps.workspace(bot).trim() !== "";
  const titleOf = async (key) => {
    const custom = deps.titleFor;
    if (!custom) return defaultTitleOf(key);
    try {
      const title = String(await custom(key)).trim();
      return title !== "" ? title : defaultTitleOf(key);
    } catch {
      return defaultTitleOf(key);
    }
  };
  const maybeAfterCreate = (key, sessionId) => {
    if (!deps.afterCreate || retitled.has(key) || retitleInflight.has(key)) return;
    retitleInflight.add(key);
    void Promise.resolve().then(() => deps.afterCreate(key, sessionId)).catch((err) => {
      deps.log?.(
        `[as-one] bot chat 后台补昵称失败（${key}）：${err instanceof Error ? err.message : String(err)}`
      );
    }).finally(() => retitleInflight.delete(key));
  };
  const sessionFor = async (key, bot) => {
    ensureLoaded();
    if (bot === "yunzai") return "";
    if (!enabled(bot)) return "";
    const cached = cache.get(key);
    if (cached !== void 0) {
      const alive = deps.isAlive?.(cached);
      if (alive === false) {
        cache.delete(key);
        retitled.delete(key);
        persist();
      } else {
        maybeAfterCreate(key, cached);
        return cached;
      }
    }
    const workspace = deps.workspace(bot).trim();
    try {
      const created = await deps.create({ workspace, title: await titleOf(key) });
      if (!created.ok || !created.sessionId) {
        deps.log?.(
          `[as-one] bot chat 自动建会话失败（${key}）：${created.error ?? "未知原因"}（本条消息丢弃）`
        );
        return "";
      }
      cache.set(key, created.sessionId);
      persist();
      maybeAfterCreate(key, created.sessionId);
      return created.sessionId;
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动建会话异常（${key}）：${err instanceof Error ? err.message : String(err)}`
      );
      return "";
    }
  };
  return {
    enabled: () => enabled(),
    sessionFor,
    invalidate: (key) => {
      if (cache.delete(key)) {
        retitled.delete(key);
        persist();
      }
    },
    snapshot: () => new Map(cache),
    markRetitled: (key) => {
      if (!retitled.has(key)) {
        retitled.add(key);
        persist();
      }
    }
  };
}

// src/bot-chat-default-model.ts
function parseDefaultChatModel(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "") return null;
  const parts = value.split("/");
  if (parts.length !== 2) return null;
  const [provider, model] = parts;
  if (provider.trim() === "" || model.trim() === "") return null;
  return { provider, model };
}
var appliedSessions = /* @__PURE__ */ new Set();
async function applyDefaultChatModel(deps, sessionId, cfg) {
  if (cfg === null) return "skipped";
  if (appliedSessions.has(sessionId)) return "applied";
  try {
    const result = await deps.selectModel({ sessionId, provider: cfg.provider, model: cfg.model });
    if (result.ok) {
      appliedSessions.add(sessionId);
      return "applied";
    }
    deps.logger?.warn?.("[as-one] bot-chat 默认模型设置失败：", result.error ?? "未知原因");
    return "failed";
  } catch (error) {
    deps.logger?.warn?.("[as-one] bot-chat 默认模型设置失败：", error);
    return "failed";
  }
}

// src/bot-persona-inject.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join as join2 } from "node:path";
function chatPersonaKeyOf(bot) {
  return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
}
function chatPersonaDefaultNameOf(bot) {
  return bot === "yunzai" ? "cyrene.md" : "deepseek-qq.md";
}
function sha1Fingerprint(text) {
  return createHash("sha1").update(String(text ?? ""), "utf8").digest("hex").slice(0, 12);
}
var PERSONA_HEADER = "【人设】";
function personaSegmentOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER}
${t}

`;
}
function fingerprintKeyOf(sessionId) {
  return `bot.persona.fp.${sessionId}`;
}
function personaFileNameOf(bot, settings) {
  const raw = settings(chatPersonaKeyOf(bot));
  if (raw === void 0) return chatPersonaDefaultNameOf(bot);
  return String(raw).trim();
}
function createPersonaInjector(deps) {
  return {
    segmentFor(sessionId, bot, bindingPersonaPath) {
      if (bindingPersonaPath !== void 0) return "";
      const name2 = personaFileNameOf(bot, deps.settings);
      if (name2 === void 0 || name2 === "") return "";
      const text = deps.readPersonaFile(name2);
      const segment = personaSegmentOf(text);
      if (segment === "") return "";
      const fingerprint = sha1Fingerprint(text);
      const key = fingerprintKeyOf(sessionId);
      if (String(deps.settings(key) ?? "") === fingerprint) return "";
      deps.setSetting?.(key, fingerprint);
      return segment;
    }
  };
}
function readPersonaFileFromDir(dir, name2) {
  try {
    if (name2 === "" || /[/\\]/.test(name2) || name2.includes("..")) return "";
    return readFileSync(join2(dir, name2), "utf8").trim();
  } catch {
    return "";
  }
}

// src/bot-chat-api.ts
function parseBotChatRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const body = raw;
  const bot = body.bot;
  if (bot !== "dsh" && bot !== "yunzai") {
    return { ok: false, error: 'bot 必须是 "dsh" 或 "yunzai"' };
  }
  const targetRaw = body.target;
  if (!targetRaw || typeof targetRaw !== "object" || Array.isArray(targetRaw)) {
    return { ok: false, error: "缺少 target" };
  }
  const t = targetRaw;
  const kind = t.kind;
  if (kind !== "private" && kind !== "group") {
    return { ok: false, error: 'target.kind 必须是 "private" 或 "group"' };
  }
  const id = typeof t.id === "string" ? t.id.trim() : typeof t.id === "number" ? String(t.id) : "";
  if (id === "") return { ok: false, error: "target.id 不能为空" };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text === "") return { ok: false, error: "text 不能为空" };
  const userId = typeof body.userId === "string" ? body.userId.trim() : typeof body.userId === "number" ? String(body.userId) : id;
  return { ok: true, request: { bot, target: { kind, id }, userId: userId === "" ? id : userId, text } };
}
function isLoopbackRemote(addr) {
  const a = String(addr ?? "").trim();
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}
function checkBotChatAuth(a) {
  if (!isLoopbackRemote(a.remoteAddress)) {
    return { ok: false, status: 403, error: "仅允许本机回环地址访问" };
  }
  const configured = String(a.configuredToken ?? "").trim();
  if (configured !== "") {
    if (String(a.tokenHeader ?? "") !== configured) {
      return { ok: false, status: 401, error: "鉴权失败：x-as-one-bot-token 不匹配" };
    }
  }
  return { ok: true, status: 200 };
}
function chatFrameOf(request) {
  return {
    messageType: request.target.kind,
    targetId: request.target.id,
    userId: request.userId,
    text: request.text,
    segments: [{ type: "text", data: { text: request.text } }],
    atBot: request.target.kind === "group",
    raw: request,
    bot: request.bot
  };
}

// src/bot-dsh-chat.ts
import { join as join3 } from "node:path";
var BOT_AGENT_PRESET = "chat";
var SCHEDULE_TICK_MS = 3e4;
var CHAT_API_PATH = "/as-one/api/bot/chat";
var CHAT_API_WAIT_MS = 12e4;
function botSettingOf(ctx) {
  try {
    const core = ctx.get("asOneCore");
    const db = core?.runtime?.db?.botSetting;
    return db && typeof db.get === "function" ? db : void 0;
  } catch {
    return void 0;
  }
}
function botIdentityOf(ctx) {
  try {
    const core = ctx.get("asOneCore");
    const db = core?.runtime?.db?.botIdentity;
    return db && typeof db.get === "function" ? db : void 0;
  } catch {
    return void 0;
  }
}
function parseAutoSessionKey(key) {
  const raw = String(key ?? "").trim();
  const sep = raw.indexOf(":");
  if (sep < 0) return void 0;
  const kind = raw.slice(0, sep);
  const openid = raw.slice(sep + 1);
  if (kind !== "private" && kind !== "group" || openid.trim() === "") return void 0;
  return { kind, openid };
}
function quotedPrefix(f) {
  if (!f.quotedText) return "";
  const scope = f.quotedGroupId ?? (f.messageType === "group" ? f.targetId : void 0);
  const where = scope !== void 0 ? `[引用 群 ${scope}]` : "[引用]";
  return `${where} ${f.quotedUserId || "未知"}：${f.quotedText}
`;
}
function incomingText(f) {
  const quoted = quotedPrefix(f);
  if (f.messageType !== "group") return quoted + f.text.trim();
  const sender = f.raw;
  const name2 = String(sender?.sender?.card ?? sender?.sender?.nickname ?? "").trim() || f.userId;
  return `${quoted}[群 ${f.targetId} @] ${name2}：${f.text.trim()}`;
}
function applyChatAssembly(ctx, channel2, config, persona) {
  const agentsValue = ctx.agents ?? ctx.get("agents");
  if (agentsValue === void 0) {
    return () => {
    };
  }
  const dispose = (() => {
    const agents = agentsValue;
    const relay = createRelay({ agents, channel: channel2, logger: ctx.logger });
    const botSetting = botSettingOf(ctx);
    const settings = (key) => {
      try {
        return botSetting?.get(key)?.v ?? void 0;
      } catch {
        return void 0;
      }
    };
    const hostSessionDeps = {};
    const injectSessionDeps = () => {
      const inject2 = ctx.inject;
      if (typeof inject2 !== "function") return;
      inject2.call(ctx, ["sessionController", "workspaceRegistry"], (child) => {
        const sc = child.get("sessionController");
        const ws = child.get("workspaceRegistry");
        if (sc && typeof sc.create === "function") {
          hostSessionDeps.createSession = async (a) => {
            try {
              const res = await sc.create(a);
              return { ok: true, sessionId: res.sessionId };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        if (sc && typeof sc.rename === "function") {
          hostSessionDeps.renameSession = async (a) => {
            try {
              await sc.rename(a);
              return { ok: true };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        const scSelectModel = sc ? sc.selectModel : void 0;
        if (typeof scSelectModel === "function") {
          hostSessionDeps.selectModel = async (a) => {
            try {
              await scSelectModel(a);
              return { ok: true };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        if (ws && typeof ws.list === "function") {
          hostSessionDeps.findWorkspaceByPath = (path) => {
            const norm = (p) => p.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
            for (const entry of ws.list()) {
              const resolved = workspaceMainDirectoryOf(entry, ws.environments);
              if (resolved === void 0) continue;
              if (norm(resolved) === norm(path)) return { id: entry.id, name: entry.title, path: resolved };
            }
            return void 0;
          };
        }
      });
    };
    injectSessionDeps();
    const autoSessionsDeps = {
      workspace: (bot) => workspaceDirFor(resolveChatWorkspace(settings), bot ?? "dsh"),
      create: (a) => createBotSessionViaHost(
        { location: { kind: "workspace", path: a.workspace }, title: a.title },
        hostSessionDeps
      ),
      storage: {
        load: () => readAutoSessionsFile(),
        save: (entries2) => writeAutoSessionsFile(entries2)
      },
      titleFor: async (key) => {
        const raw = String(key ?? "");
        const bot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
        const rest = raw.slice(raw.indexOf(":") + 1);
        const parsed = parseAutoSessionKey(raw);
        const cachedNick = parsed ? botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim() : void 0;
        return autoSessionTitleOf(rest, { bot, nick: cachedNick ?? "" });
      },
      log: (message) => ctx.logger?.warn?.(message)
    };
    const autoSessions = createAutoSessions(autoSessionsDeps);
    autoSessionsDeps.afterCreate = (key, sessionId) => {
      const parsed = parseAutoSessionKey(key);
      if (!parsed) return;
      void (async () => {
        const res = await channel2.resolveBotIdentity?.(parsed.kind, parsed.openid);
        const nickname = res?.nickname?.trim();
        if (!nickname) return;
        const raw = String(key ?? "");
        const bot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
        const rest = raw.slice(raw.indexOf(":") + 1);
        const renamed = await hostSessionDeps.renameSession?.({
          sessionId,
          title: autoSessionTitleOf(rest, { bot, nick: nickname })
        });
        if (renamed && renamed.ok) {
          autoSessions.markRetitled(key);
        } else {
          ctx.logger?.warn?.(
            `[as-one] bot chat 后台补昵称 rename 失败（${key}）：${renamed?.error ?? "未知原因"}`
          );
        }
      })().catch((err) => {
        ctx.logger?.warn?.(
          `[as-one] bot chat 后台补昵称异常（${key}）：${err instanceof Error ? err.message : String(err)}`
        );
      });
    };
    const personaPrefixOf2 = () => persona?.personaPrefix() ?? "";
    const setSetting = (key, value) => {
      try {
        botSetting?.set?.(key, value);
      } catch {
      }
    };
    const personasDir = join3(asOneHome(), "personas");
    const personaInjector = createPersonaInjector({
      settings,
      setSetting,
      readPersonaFile: (name2) => readPersonaFileFromDir(personasDir, name2)
    });
    const promptPrefixOf = (binding, sessionId, bot) => {
      const personaSegment = personaInjector.segmentFor(sessionId, bot, binding.personaPath);
      return bindingPromptPrefixOf(binding, {
        globalPersonaPrefix: personaPrefixOf2,
        settings,
        bot,
        personaSegmentOverride: personaSegment
      });
    };
    const logged = /* @__PURE__ */ new Map();
    const logOnce = (key, message) => {
      const last = logged.get(key) ?? 0;
      if (Date.now() - last < 6e5) return;
      logged.set(key, Date.now());
      ctx.logger?.info?.(message);
    };
    const sessionOf = (binding) => {
      const resolved = resolveSessionRef(binding.session);
      if (resolved === "" && binding.session.trim() !== "") {
        logOnce(
          `unresolved:${binding.route}`,
          `[as-one] bot-chat: binding ${binding.route} 的 session「${binding.session}」解析不到（检查 ~/.as-one/bot-bindings.json）`
        );
      }
      return resolved;
    };
    const wakeWordsOf = (binding) => binding.wakeWords.length > 0 ? binding.wakeWords : DEFAULT_WAKE_WORDS;
    const nickOf = (route) => {
      const parsed = parseAutoSessionKey(route);
      if (!parsed) return "";
      try {
        return botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim() ?? "";
      } catch {
        return "";
      }
    };
    const unboundCreateFailed = /* @__PURE__ */ new Set();
    const autoBindAndDeliver = async (f, route, bot) => {
      const target = { kind: f.messageType, id: f.targetId };
      const configured = workspaceDirFor(resolveChatWorkspace(settings), bot);
      const cwd = configured !== "" ? configured : process.cwd();
      const created = await createBotSessionViaHost(
        {
          location: { kind: "cwd", path: cwd },
          title: autoSessionTitleOf(route, { bot, nick: nickOf(route) }),
          agentPreset: BOT_AGENT_PRESET
        },
        hostSessionDeps
      );
      if (!created.ok || !created.sessionId) {
        const reason = created.error ?? created.warning ?? "未知原因";
        if (!unboundCreateFailed.has(route)) {
          unboundCreateFailed.add(route);
          ctx.logger?.warn?.(`[as-one] bot-chat 自动建会话失败（${route}）：${reason}`);
          void Promise.resolve().then(() => channel2.send(target, `⚠️ 无法创建会话：${reason}`)).catch((err) => {
            ctx.logger?.warn?.(`[as-one] bot-chat 建会话失败回执发送失败（${route}）：`, err);
          });
        }
        return;
      }
      unboundCreateFailed.delete(route);
      const sessionId = created.sessionId;
      const defaultChatModel = parseDefaultChatModel(settings("bot.chat.default_model"));
      if (defaultChatModel !== null) {
        await applyDefaultChatModel(
          { selectModel: (req) => hostSessionDeps.selectModel(req), logger: ctx.logger },
          sessionId,
          defaultChatModel
        );
      }
      const saved = upsertBinding(route, sessionId, void 0, true);
      if (!saved.ok) {
        ctx.logger?.warn?.(`[as-one] bot-chat 自动绑定写入失败（${route}）：${saved.error ?? "未知原因"}`);
      }
      const freshBinding = bindingFor(loadBindings().bindings, route);
      const deliverText = freshBinding !== void 0 ? promptPrefixOf(freshBinding, sessionId, bot) + incomingText(f) : incomingText(f);
      try {
        await relay.deliver(sessionId, target, deliverText);
      } catch (err) {
        ctx.logger?.warn?.(`[as-one] bot-chat 自动会话投递失败（${sessionId}）：`, err);
      }
    };
    const offInbound = ctx.on("asOne:bot-message", (frame) => {
      const f = frame;
      if (!f || f.messageType !== "private" && f.messageType !== "group") return;
      if (typeof f.text !== "string" || f.text.trim() === "") return;
      const route = chatKeyOf(f.messageType, f.targetId);
      if (activeNoticeUntilOf(route) > 0) return;
      const bot = f.bot === "yunzai" ? "yunzai" : "dsh";
      const { bindings } = loadBindings();
      const binding = bindingFor(bindings, route);
      if (!binding) {
        if (f.messageType === "group" && !f.atBot) return;
        void autoBindAndDeliver(f, route, bot);
        return;
      }
      const woken = f.messageType === "group" ? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== "" : true;
      if (!woken) return;
      void (async () => {
        const target = { kind: f.messageType, id: f.targetId };
        const sessionId = sessionOf(binding);
        if (sessionId === "") return;
        const deliverText = promptPrefixOf(binding, sessionId, bot) + incomingText(f);
        try {
          await relay.deliver(sessionId, target, deliverText);
        } catch (err) {
          ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${sessionId}):`, err);
        }
      })();
    });
    const offEvent = ctx.on("session/event", (session, event) => {
      const ev = event;
      if (!ev?.type) return;
      const ref = session;
      const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
      if (sessionId === "") return;
      relay.onSessionEvent(sessionId, ev);
      const waiter = apiWaiters.get(sessionId);
      if (waiter) {
        if (ev.type === "assistant/message") {
          const text = assistantTextOf(ev);
          if (text.trim() !== "") waiter.texts.push(text);
        } else if (ev.type === "turn/end") {
          const kind = ev.data?.reason?.kind;
          settleWaiter(sessionId, kind === void 0 || kind === null || kind === "completed");
        }
      }
    });
    const apiWaiters = /* @__PURE__ */ new Map();
    const settleWaiter = (sessionId, ok) => {
      const w = apiWaiters.get(sessionId);
      if (!w) return;
      apiWaiters.delete(sessionId);
      clearTimeout(w.timer);
      w.resolve(ok ? w.texts.join("") : "");
    };
    const waitReply = (sessionId, timeoutMs = CHAT_API_WAIT_MS) => new Promise((resolve) => {
      const timer2 = setTimeout(() => {
        apiWaiters.delete(sessionId);
        resolve("");
      }, timeoutMs);
      timer2.unref?.();
      apiWaiters.set(sessionId, { texts: [], resolve, timer: timer2 });
    });
    const webServer = ctx.webServer;
    const handleChatApi = async (reqRaw, resRaw) => {
      const req = reqRaw;
      const res = resRaw;
      const reply = (status, body2) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body2));
      };
      const auth = checkBotChatAuth({
        remoteAddress: req.socket?.remoteAddress,
        tokenHeader: typeof req.headers?.["x-as-one-bot-token"] === "string" ? String(req.headers["x-as-one-bot-token"]) : void 0,
        configuredToken: settings("bot.api.token") ?? ""
      });
      if (!auth.ok) {
        reply(auth.status, { ok: false, error: auth.error });
        return;
      }
      if (String(req.method ?? "").toUpperCase() !== "POST") {
        reply(405, { ok: false, error: "只支持 POST" });
        return;
      }
      const rawBody = await new Promise((resolve) => {
        let text = "";
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(text);
        };
        req.on("data", (chunk) => {
          if (typeof chunk === "string") text += chunk;
          else if (chunk instanceof Uint8Array) text += Buffer.from(chunk).toString("utf8");
          if (text.length > 64 * 1024) finish();
        });
        req.on("end", finish);
        req.on("error", finish);
      });
      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        reply(400, { ok: false, error: "请求体不是合法 JSON" });
        return;
      }
      const body = parseBotChatRequest(parsed);
      if (!body.ok) {
        reply(400, { ok: false, error: body.error });
        return;
      }
      const request = body.request;
      const route = chatKeyOf(request.target.kind, request.target.id);
      const { bindings } = loadBindings();
      const binding = bindingFor(bindings, route);
      const botKey = `${request.bot}:${route}`;
      let sessionId = binding ? sessionOf(binding) : "";
      let autoCreated = false;
      if (sessionId === "" && autoSessions.enabled()) sessionId = await autoSessions.sessionFor(botKey, request.bot);
      if (sessionId !== "" && (binding === void 0 || sessionOf(binding) === "")) autoCreated = true;
      if (sessionId === "") {
        reply(404, { ok: false, error: `路由 ${route} 未绑定会话且未配置聊天工作区（bot.chat.workspace）` });
        return;
      }
      const defaultChatModel = parseDefaultChatModel(settings("bot.chat.default_model"));
      if (defaultChatModel !== null && autoCreated) {
        await applyDefaultChatModel(
          { selectModel: (req2) => hostSessionDeps.selectModel(req2), logger: ctx.logger },
          sessionId,
          defaultChatModel
        );
      }
      const prefix = binding ? promptPrefixOf(binding, sessionId, request.bot) : "";
      const frame = chatFrameOf(request);
      const pendingReply = waitReply(sessionId);
      const delivered2 = await relay.deliver(sessionId, { kind: request.target.kind, id: request.target.id }, prefix + incomingText(frame));
      if (!delivered2) {
        settleWaiter(sessionId, false);
        reply(502, { ok: false, error: "投递失败：会话不可用" });
        return;
      }
      const replyText = await pendingReply;
      if (replyText.trim() === "") {
        reply(200, { ok: false, error: "会话本回合没有产生回复（超时或回合失败）" });
        return;
      }
      reply(200, { ok: true, reply: replyText });
    };
    const disposeRoute = webServer?.register({
      kind: "exact",
      path: CHAT_API_PATH,
      // 2026-12-15：DSH 0.3.0-rc.2 起宿主 webServer 路由默认要浏览器 cookie；
      // yunzai 侧插件是**本机进程调用**（无 cookie），必须走匿名豁免，
      // 自带的回环 + bot.api.token 鉴权（checkBotChatAuth）仍在 handler 里照常执行。
      auth: "anonymous",
      handler: (req, res) => {
        void handleChatApi(req, res).catch((err) => {
          ctx.logger?.warn?.("[as-one] bot-chat HTTP 接口异常:", err);
          try {
            res.writeHead(500, {
              "Content-Type": "application/json"
            });
            res.end(JSON.stringify({ ok: false, error: "内部错误" }));
          } catch {
          }
        });
      }
    });
    const lastFired = /* @__PURE__ */ new Map();
    const timer = setInterval(() => {
      try {
        if (config?.isWakeupGloballyEnabled && !config.isWakeupGloballyEnabled()) return;
        const { bindings } = loadBindings();
        const now = Date.now();
        for (const binding of bindings) {
          if (binding.schedule === null) continue;
          const target = targetOfRoute(binding.route);
          if (!target) continue;
          const last = lastFired.get(binding.route);
          if (last === void 0) {
            lastFired.set(binding.route, now);
            continue;
          }
          if (now - last < binding.schedule.everySeconds * 1e3) continue;
          const sessionId = sessionOf(binding);
          if (sessionId === "") continue;
          lastFired.set(binding.route, now);
          void relay.deliver(sessionId, target, promptPrefixOf(binding, sessionId, "dsh") + binding.schedule.prompt).catch((err) => {
            ctx.logger?.warn?.(`[as-one] bot-chat scheduled wake failed (${binding.route}):`, err);
          });
        }
      } catch (err) {
        ctx.logger?.warn?.("[as-one] bot-chat schedule tick failed:", err);
      }
    }, SCHEDULE_TICK_MS);
    ctx.logger?.info?.("[as-one] bot-chat row mounted (bindings from ~/.as-one/bot-bindings.json)");
    return () => {
      clearInterval(timer);
      offInbound();
      offEvent();
      disposeRoute?.();
      for (const sessionId of [...apiWaiters.keys()]) settleWaiter(sessionId, false);
      relay.dispose();
    };
  })();
  return dispose;
}

// src/bot-dsh-notify.ts
import { readFileSync as readFileSync2, statSync } from "node:fs";
import { basename as basename2, dirname as dirname2, extname as extname2, join as join4 } from "node:path";
import { fileURLToPath } from "node:url";
var OWNER_QQ_FALLBACK = "3187192488";
var BUILTIN_SOUNDS = {
  done: "chime-done.mp3",
  question: "chime-question.mp3",
  error: "chime-error.mp3",
  bubble: "bubble-chime.wav",
  ringtone: "turn-music-ringtone.mp3",
  "notify-turn": "sound-notify-turn.wav",
  "notify-intervention": "sound-notify-intervention.wav"
};
var ASSET_DIR = join4(dirname2(fileURLToPath(import.meta.url)), "..", "assets", "sounds");
var AUDIO_CONTENT_TYPES = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac"
};
function expandHome(p) {
  const t = p.trim();
  if (t === "~" || t.startsWith("~\\") || t.startsWith("~/")) {
    const home = process.env.USERPROFILE || process.env.HOME || "";
    return join4(home, t.slice(1).replace(/^[/\\]+/, ""));
  }
  return t;
}
function isAbsolutePath(p) {
  return /^[a-z]:/i.test(p) || p.startsWith("\\") || p.startsWith("/");
}
var REPLY_WINDOW_MS = 10 * 6e4;
var FAILURE_NOTICE_MIN_INTERVAL_MS = 6e4;
function isCleanTurnEnd(kind) {
  return kind === void 0 || kind === null || kind === "completed";
}
var FAILURE_KIND_LABELS = {
  error: "出错",
  aborted: "被中断",
  blocked: "被阻断",
  "max-tokens": "超出最大 token",
  interrupted: "异常中断",
  forked: "分支关闭"
};
function failureReasonText(reason) {
  const raw = reason?.kind;
  const kind = typeof raw === "string" && raw.trim() !== "" ? raw : "unknown";
  let human = FAILURE_KIND_LABELS[kind] ?? kind;
  if (kind === "aborted") {
    const cause = reason?.reason;
    const causeKind = typeof cause?.kind === "string" && cause.kind.trim() !== "" ? cause.kind : "";
    const causeReason = typeof cause?.reason === "string" ? cause.reason.trim() : "";
    const detail = causeReason || causeKind;
    if (detail !== "" && !human.includes(detail)) human += `（${detail}）`;
  }
  return `${human}（${kind}）`;
}
function routesOf(keys) {
  return keys.map((key) => {
    const at = key.indexOf(":");
    const kind = key.slice(0, at) === "group" ? "group" : "private";
    return { kind, id: key.slice(at + 1) };
  });
}
function sessionIdOf(value) {
  const v = value;
  const fromHeader = v?.header?.id;
  if (typeof fromHeader === "string" && fromHeader !== "") return fromHeader;
  const direct = v?.id;
  return typeof direct === "string" ? direct : "";
}
function sessionHeaderOf(value) {
  const header = value?.header;
  return {
    origin: typeof header?.origin === "string" ? header.origin : "",
    parentSession: typeof header?.parentSession === "string" ? header.parentSession : ""
  };
}
function shouldSkipCompletionForSubagents(session, subagentSessions, childrenByParent) {
  const header = sessionHeaderOf(session);
  if (header.origin === "subagent") return true;
  const sessionId = sessionIdOf(session);
  if (sessionId === "") return false;
  const children = childrenByParent.get(sessionId);
  if (!children) return false;
  for (const child of children) {
    if (subagentSessions.has(child)) return true;
  }
  return false;
}
function hasLiveSubagentChild(agents, session) {
  if (typeof agents?.list !== "function") return false;
  const sessionId = sessionIdOf(session);
  if (sessionId === "") return false;
  let live;
  try {
    live = agents.list();
  } catch {
    return false;
  }
  if (!Array.isArray(live)) return false;
  for (const agent of live) {
    const header = agent?.session?.header;
    if (header?.origin !== "subagent") continue;
    if (typeof header.parentSession === "string" && header.parentSession === sessionId) return true;
  }
  return false;
}
function clip(text, max = 80) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}
function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || "";
}
function sessionCwdOf(session) {
  const v = session;
  const direct = v?.header?.cwd;
  if (typeof direct === "string" && direct.trim() !== "") return direct;
  const meta = v?.header?.meta?.cwd;
  return typeof meta === "string" ? meta : "";
}
function projectionVal(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof value.val === "string") {
    return value.val;
  }
  return "";
}
function sessionTitleOf2(ctx, session, sessionId) {
  try {
    const projections = ctx.sessionProjections;
    const snap = projections?.getProjections?.(session, ["title"]);
    const raw2 = projectionVal(snap?.values?.title);
    if (raw2.trim() !== "") return clip(raw2, 80);
  } catch {
  }
  try {
    const bare = sessionId.startsWith("session-") ? sessionId.slice("session-".length) : sessionId;
    for (const candidate of [sessionId, bare === sessionId ? `session-${sessionId}` : bare]) {
      const file = join4(homeDir(), ".dsh", "storages", "session_projcache", "sessions", `${candidate}.json`);
      const row = JSON.parse(readFileSync2(file, "utf8"))?.record?.rows?.title;
      const raw2 = projectionVal(row);
      if (raw2.trim() !== "") return clip(raw2, 80);
    }
  } catch {
  }
  const v = session;
  const raw = v?.header?.title ?? v?.title ?? v?.meta?.title;
  return typeof raw === "string" ? clip(raw, 80) : "";
}
function formatCompletionLabel(workspaceTitle, sessionTitle, sessionId) {
  const ws = String(workspaceTitle ?? "").trim() || "未关联工作区";
  const title = String(sessionTitle ?? "").trim() || (String(sessionId ?? "").trim().slice(0, 12) || "未命名会话");
  return `${ws}：${title}`;
}
function rawAgentOf2(agents, sessionId) {
  const entry = agents?.get(sessionId);
  if (!entry || typeof entry !== "object") return void 0;
  const agent = entry.agent;
  return agent ?? entry;
}
function queuedInputCountOf(agent) {
  const inbox = agent?.inbox;
  if (!inbox || typeof inbox !== "object") return void 0;
  const count = (list) => Array.isArray(list) ? list.length : 0;
  return count(inbox.nextTurn) + count(inbox.nextStep);
}
function assistantTextOf2(event) {
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => typeof part === "object" && part !== null).filter((part) => part.type === "text").map((part) => typeof part.text === "string" ? part.text : "").join("");
}
function applyNotifyAssembly(ctx, channel2, config) {
  if (ctx.webServer === void 0) {
    return () => {
    };
  }
  const core = ctx.get("asOneCore");
  const subagentSessions = core?.subagentSessions ?? /* @__PURE__ */ new Set();
  const botSetting = core?.runtime?.db?.botSetting;
  const childrenByParent = /* @__PURE__ */ new Map();
  const bot = channel2 ?? ctx.get("asOneBotChannel");
  if (!bot || typeof bot.send !== "function") {
    ctx.logger?.warn?.(
      "[as-one] bot channel service unavailable, bot-notify row runs degraded (notifications skipped until channel returns)"
    );
  }
  const configService = config ?? ctx.get("asOneBotConfig");
  const agents = ctx.agents;
  const warnedNumericTargets = /* @__PURE__ */ new Set();
  const notifyTargetsWithMap = () => {
    const mapRaw = readChimeKey(NOTIFY_OPENIDS_SETTING_KEY) ?? "";
    let map = {};
    try {
      const parsed = JSON.parse(mapRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        map = parsed;
      }
    } catch {
    }
    let targets = [];
    try {
      const fromService = configService?.notifyTargets?.();
      if (Array.isArray(fromService)) {
        targets = fromService.map((t) => ({ kind: t.kind, id: String(t.id ?? "") }));
      } else {
        targets = parseNotifyTargets(
          readChimeKey(NOTIFY_TARGETS_SETTING_KEY),
          readChimeKey(NOTIFY_QQ_SETTING_KEY),
          readChimeKey(OWNER_QQ_SETTING_KEY),
          OWNER_QQ_FALLBACK
        );
      }
    } catch {
      targets = [];
    }
    return { targets, map };
  };
  const notifyRoutes = () => {
    const { targets, map } = notifyTargetsWithMap();
    const routes = [];
    const seen = /* @__PURE__ */ new Set();
    for (const target of targets) {
      const id = String(target.id ?? "").trim();
      if (id === "") continue;
      const openId = resolveNotifyOpenId(target, map);
      if (openId === null) {
        if (!warnedNumericTargets.has(id)) {
          warnedNumericTargets.add(id);
          ctx.logger?.warn?.(
            `[as-one] 通知目标 ${id} 是 QQ号，缺少 openid 映射（${NOTIFY_OPENIDS_SETTING_KEY}）：已跳过；私聊机器人发 /绑定 即可登记 openid`
          );
        }
        continue;
      }
      const key = `${target.kind}:${openId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(key);
    }
    return routes;
  };
  const turnText = /* @__PURE__ */ new Map();
  const sessionLabels = /* @__PURE__ */ new Map();
  let pendingNotice = null;
  const lastFailureNoticeAt = /* @__PURE__ */ new Map();
  const workspaceCache = { at: 0, bySession: /* @__PURE__ */ new Map(), byPath: /* @__PURE__ */ new Map() };
  function readWorkspaceIndex() {
    const now = Date.now();
    if (workspaceCache.at !== 0 && now - workspaceCache.at < 5e3) return workspaceCache;
    const bySession = /* @__PURE__ */ new Map();
    const byPath = /* @__PURE__ */ new Map();
    try {
      const data = JSON.parse(readFileSync2(join4(homeDir(), ".dsh", "storages", "workspace.json"), "utf8"));
      const raw = data?.tables?.workspaces;
      const list = Array.isArray(raw) ? raw : Object.values(raw ?? {});
      for (const ws of list) {
        if (!ws || typeof ws !== "object") continue;
        const info = {
          title: String(ws.title ?? ""),
          path: String(ws.path ?? "")
        };
        if (info.path) byPath.set(info.path.toLowerCase(), info);
        const ids = ws.sessionIds;
        if (Array.isArray(ids)) for (const id of ids) bySession.set(String(id), info);
      }
    } catch {
    }
    workspaceCache.at = now;
    workspaceCache.bySession = bySession;
    workspaceCache.byPath = byPath;
    return workspaceCache;
  }
  function workspaceOf(session, sessionId) {
    const index = readWorkspaceIndex();
    const hit = index.bySession.get(sessionId);
    if (hit) return hit;
    const cwd = sessionCwdOf(session);
    if (cwd) return index.byPath.get(cwd.toLowerCase()) ?? { title: basename2(cwd), path: cwd };
    return { title: "", path: "" };
  }
  function rememberLabel(session, sessionId) {
    if (sessionId === "") return;
    sessionLabels.set(
      sessionId,
      formatCompletionLabel(workspaceOf(session, sessionId).title, sessionTitleOf2(ctx, session, sessionId), sessionId)
    );
  }
  function labelOf(sessionId) {
    return sessionLabels.get(sessionId) ?? (sessionId.slice(0, 12) || "未命名会话");
  }
  const chimePending = [];
  const readChimeKey = (key) => {
    try {
      const v = botSetting?.get(key)?.v;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  };
  const chimeEnabled = () => {
    const v = readChimeKey("bot.chime.enabled");
    if (v === null || v.trim() === "") return true;
    return !["0", "false", "off", "no"].includes(v.trim().toLowerCase());
  };
  const chimeSoundOf = (event) => {
    const raw = (readChimeKey(`bot.chime.sound.${event}`) ?? "").trim();
    if (raw.toLowerCase() === "none") return null;
    const name2 = raw === "" ? event : raw;
    const builtin = BUILTIN_SOUNDS[name2.toLowerCase()];
    if (builtin) return { url: `/as-one/chime/sounds/${builtin}` };
    const expanded = expandHome(raw);
    if (expanded !== "" && isAbsolutePath(expanded)) {
      return { url: `/as-one/chime/external?path=${encodeURIComponent(expanded)}` };
    }
    return null;
  };
  const pushChimeEvent = (event) => {
    if (!chimeEnabled()) return;
    const sound = chimeSoundOf(event);
    if (sound === null) return;
    chimePending.push({ url: sound.url, at: Date.now() });
    if (chimePending.length > 30) chimePending.splice(0, chimePending.length - 30);
  };
  const hasActiveBinding = (route) => {
    const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
    return binding !== void 0 && binding.session.trim() !== "";
  };
  const boundNotifyRoutes = () => routesOf(notifyRoutes()).filter(hasActiveBinding);
  const resolveNoticeSession = (route, notice) => {
    const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
    if (binding !== void 0 && binding.session.trim() !== "") {
      return binding.session.trim() === notice.sessionId ? notice.sessionId : null;
    }
    return notice.sessionId;
  };
  const deliverableNotifyRoutes = () => routesOf(notifyRoutes());
  const shouldSendFailureNotice = (sessionId, now) => {
    const last = lastFailureNoticeAt.get(sessionId);
    if (last !== void 0 && now - last < FAILURE_NOTICE_MIN_INTERVAL_MS) return false;
    if (deliverableNotifyRoutes().length === 0) return false;
    lastFailureNoticeAt.set(sessionId, now);
    return true;
  };
  const sendOwner = (text, chimeEvent, onlyRoute) => {
    const routes = (onlyRoute !== void 0 ? [onlyRoute] : deliverableNotifyRoutes()).filter(
      (route) => route.kind === "private"
    );
    if (!bot || typeof bot.send !== "function") return;
    for (const route of routes) {
      if (chimeEvent !== void 0) pushChimeEvent(chimeEvent);
      void Promise.resolve(bot.send(route, text, { replyTo: "none" })).catch((err) => {
        ctx.logger?.warn?.("[as-one] bot-notify send failed:", err);
      });
    }
  };
  const summaryOf = (text, sessionId) => {
    const body = String(text ?? "").trim();
    return body || `会话 ${labelOf(sessionId)} 还没有可总结的助手回复`;
  };
  const disposeChimeRoutes = (() => {
    const disposePoll = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/chime/poll",
      // 2026-12-15：DSH 0.3.0-rc.2 起 webServer 路由默认要浏览器 cookie；
      // chime 轮询/资产是 client 半在**本机会话**里取的，走匿名豁免（来源检查仍生效）。
      auth: "anonymous",
      handler: (_req, res) => {
        try {
          const now = Date.now();
          const fresh = chimePending.filter((p) => now - p.at <= 15e3);
          chimePending.length = 0;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ sounds: fresh.map((p) => ({ url: p.url })) }));
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ sounds: [], error: String(err) }));
        }
      }
    });
    const disposeAssets = ctx.webServer.register({
      kind: "prefix",
      path: "/as-one/chime/sounds/",
      auth: "anonymous",
      handler: (req, res) => {
        try {
          const file = String(req.url ?? "").slice("/as-one/chime/sounds/".length);
          if (file === "" || file.includes("/") || file.includes("\\") || file.includes("..")) {
            res.statusCode = 404;
            res.end();
            return;
          }
          const abs = join4(ASSET_DIR, file);
          const buf = readFileSync2(abs);
          res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname2(abs).toLowerCase()] ?? "application/octet-stream" });
          res.end(buf);
        } catch {
          res.statusCode = 404;
          res.end();
        }
      }
    });
    const disposeExternal = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/chime/external",
      auth: "anonymous",
      handler: (req, res) => {
        try {
          const qs = String(req.url ?? "").split("?")[1] ?? "";
          const m = qs.match(/(?:^|&)path=([^&]*)/);
          const raw = m ? decodeURIComponent(m[1]) : "";
          const abs = expandHome(raw);
          if (!isAbsolutePath(abs)) {
            res.statusCode = 400;
            res.end();
            return;
          }
          const buf = readFileSync2(abs);
          res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname2(abs).toLowerCase()] ?? "application/octet-stream" });
          res.end(buf);
        } catch {
          res.statusCode = 404;
          res.end();
        }
      }
    });
    return () => {
      disposeExternal();
      disposeAssets();
      disposePoll();
    };
  })();
  const disposeMenuRoutes = (() => {
    const readState = () => {
      const enabled = configService?.isCommandPanelEnabled?.() ?? true;
      let fingerprint = "";
      try {
        const file = bindingsFilePath();
        const st = statSync(file);
        fingerprint = `${st.mtimeMs}:${st.size}`;
      } catch {
      }
      let bindings = [];
      try {
        bindings = loadBindings().bindings.map((b) => ({
          route: String(b.route ?? ""),
          session: String(b.session ?? "")
        }));
      } catch {
      }
      const menu = buildGatewayMenu();
      return {
        enabled,
        fingerprint,
        // items 保留旧字段名（面板 UI 已经在读），值是菜单项预览。
        items: menu.map((m) => ({ type: m.type, name: m.name, desc: m.data ?? "" })),
        bindings: bindings.length
      };
    };
    const disposeStatus = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/bot/commands",
      // 2026-12-15：本机诊断/脚本直接读，无 cookie；来源检查仍生效。
      auth: "anonymous",
      handler: (_req, res) => {
        try {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, ...readState() }));
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      }
    });
    const disposeSync = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/bot/commands/sync",
      auth: "anonymous",
      handler: (_req, res) => {
        void (async () => {
          try {
            if (!bot || typeof bot.syncBotMenu !== "function") {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "当前通道不支持自定义菜单同步" }));
              return;
            }
            if (!(configService?.isCommandPanelEnabled?.() ?? true)) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "自定义菜单同步已关闭", results: [] }));
              return;
            }
            const result = await bot.syncBotMenu();
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, results: [result] }));
          } catch (err) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: String(err) }));
          }
        })();
      }
    });
    return () => {
      disposeSync();
      disposeStatus();
    };
  })();
  const deliverToSession = (sessionId, text) => {
    const agent = rawAgentOf2(agents, sessionId);
    if (!agent || typeof agent !== "object") {
      sendOwner(`会话 ${labelOf(sessionId)} 现在没打开，投不进去：先在 DSH 里打开它，再回复通知。`);
      return;
    }
    try {
      handoffOnce(agent, buildUserMessage(text));
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-notify deliver failed (${sessionId}):`, err);
      sendOwner(`投递到会话 ${labelOf(sessionId)} 失败：${String(err)}`);
    }
  };
  const disposeSessionObservers = (() => {
    const offSession = ctx.on("session/event", (session, event) => {
      const ev = event;
      const sessionId = sessionIdOf(session);
      if (sessionId === "" || ev?.type === void 0) return;
      if (ev.type === "assistant/message") {
        const text = assistantTextOf2(ev);
        if (text.trim() !== "") turnText.set(sessionId, text);
        rememberLabel(session, sessionId);
        return;
      }
      if (ev.type === "turn/start") {
        turnText.delete(sessionId);
        return;
      }
      if (ev.type === "turn/end") {
        const finished = String(turnText.get(sessionId) ?? "").trim();
        turnText.delete(sessionId);
        if (sessionId.startsWith("qq-")) return;
        if (shouldSkipCompletionForSubagents(session, subagentSessions, childrenByParent)) return;
        if (hasLiveSubagentChild(agents, session)) return;
        const reason = ev.data?.reason;
        const okEnd = isCleanTurnEnd(reason?.kind);
        const queued = queuedInputCountOf(rawAgentOf2(agents, sessionId));
        if (queued === void 0 || queued > 0) return;
        if (!okEnd) {
          if (!shouldSendFailureNotice(sessionId, Date.now())) return;
          rememberLabel(session, sessionId);
          sendOwner(
            `❌ 会话失败：${labelOf(sessionId)}（${failureReasonText(reason)}）`,
            "error"
          );
          return;
        }
        const routes = routesOf(notifyRoutes()).filter((route) => route.kind === "private");
        pendingNotice = {
          sessionId,
          routes,
          until: Date.now() + REPLY_WINDOW_MS,
          text: finished
        };
        for (const route of routes) {
          rememberActiveNotice(chatKeyOf(route.kind, route.id), pendingNotice.until);
        }
        rememberLabel(session, sessionId);
        for (const route of routes) {
          rememberNoticeSession(chatKeyOf(route.kind, route.id), sessionId);
        }
        sendOwner(`✅ 会话完成：${labelOf(sessionId)}`, "done");
        return;
      }
      if (ev.type === "tool/call") {
        const data = ev.data;
        if (data?.name !== "ask_user_question") return;
        rememberLabel(session, sessionId);
        sendOwner(`🔔 会话在等你回答：${labelOf(sessionId)}（去 DSH 界面回答）`, "question");
        return;
      }
      if (ev.type === "approval/asked") {
        const data = ev.data;
        const tool = String(data?.toolName ?? "").trim() || "某工具";
        rememberLabel(session, sessionId);
        sendOwner(`🔐 ${labelOf(sessionId)} 请求授权：${tool}`, "question");
        return;
      }
    });
    const offFrame = ctx.on("asOne:bot-message", (frame) => {
      const f = frame;
      const notice = pendingNotice;
      if (!notice || Date.now() >= notice.until) return;
      const fromRoute = frameRoute(f?.messageType, f?.targetId, f?.userId);
      const matched = notice.routes.find((r) => chatKeyOf(r.kind, r.id) === fromRoute);
      if (!f || !matched) return;
      const targetSessionId = resolveNoticeSession(matched, notice);
      if (targetSessionId === null) return;
      const text = String(f.text ?? "").trim();
      pendingNotice = null;
      clearActiveNotice(chatKeyOf(matched.kind, matched.id));
      if (text.length <= 1) {
        sendOwner(summaryOf(notice.text, targetSessionId), void 0, matched);
        return;
      }
      deliverToSession(targetSessionId, text);
    });
    const offCreated = ctx.on("agent/created", ({ agent }) => {
      const header = agent?.session?.header;
      if (header?.origin !== "subagent") return;
      const child = agent?.id ?? agent?.session?.id;
      const parent = typeof header.parentSession === "string" ? header.parentSession : "";
      if (!child || !parent) return;
      const children = childrenByParent.get(parent) ?? /* @__PURE__ */ new Set();
      children.add(child);
      childrenByParent.set(parent, children);
    });
    const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
      const child = agent?.id ?? agent?.session?.id;
      if (!child) return;
      for (const [parent, children] of childrenByParent) {
        children.delete(child);
        if (children.size === 0) childrenByParent.delete(parent);
      }
    });
    return () => {
      offDisposed();
      offCreated();
      offFrame();
      offSession();
    };
  })();
  return () => {
    disposeSessionObservers();
    disposeMenuRoutes();
    disposeChimeRoutes();
  };
}

// src/bot-dsh-persona.ts
import { readFileSync as readFileSync3, statSync as statSync2 } from "node:fs";
import { isAbsolute, join as join5 } from "node:path";
var PERSONA_PATH_KEY = "bot.persona.path";
var PERSONA_HEADER2 = "【人设】";
function homeDir2() {
  return process.env.USERPROFILE || process.env.HOME || "";
}
function personaPrefixOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER2}
${t}

`;
}
function createBotPersona(core) {
  if (!core) return void 0;
  const botSetting = core.runtime.db.botSetting;
  if (!botSetting || typeof botSetting.get !== "function") return void 0;
  const read = (key) => {
    try {
      const v = botSetting.get(key)?.v;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  };
  const fileCache = { path: "", mtimeMs: -1, text: "" };
  const resolvePath = (raw) => {
    const p = raw.trim();
    if (p === "") return "";
    return isAbsolute(p) ? p : join5(homeDir2(), ".as-one", p);
  };
  const readPersonaFile = (path) => {
    try {
      const st = statSync2(path);
      if (st.mtimeMs !== fileCache.mtimeMs || path !== fileCache.path) {
        fileCache.path = path;
        fileCache.mtimeMs = st.mtimeMs;
        fileCache.text = readFileSync3(path, "utf8").trim();
      }
      return fileCache.text;
    } catch {
      return "";
    }
  };
  const service = {
    personaEnabled: () => service.personaPath() !== "",
    personaPath: () => resolvePath(String(read(PERSONA_PATH_KEY) ?? "")),
    personaText: () => {
      if (!service.personaEnabled()) return "";
      const path = service.personaPath();
      if (path === "") return "";
      return readPersonaFile(path);
    },
    personaPrefix: () => personaPrefixOf(service.personaText())
  };
  return {
    service,
    routeHandler: () => {
      try {
        return { enabled: service.personaEnabled(), path: service.personaPath(), text: service.personaText() };
      } catch (err) {
        return { enabled: false, path: "", text: "", error: String(err) };
      }
    }
  };
}

// src/bot-dsh-row.ts
var name = "as-one-bot-dsh";
var inject = ["webServer", "asOneCore", "agents"];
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
function isTransientNetworkError2(err) {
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
    files = readdirSync2(dir).filter((name2) => OWN_MEDIA_NAME_RE.test(name2) && existsSync2(join6(dir, name2))).map((name2) => ({ name: name2, mtimeMs: statMtimeMs(join6(dir, name2)) }));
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
      unlinkSync(join6(dir, name2));
      removed += 1;
    } catch {
    }
  }
  return removed;
}
function statMtimeMs(path) {
  try {
    return statSync3(path).mtimeMs;
  } catch {
    return 0;
  }
}
var SESSION_LOG_PREFIX = "session.";
function sessionActivityIndex(env = process.env) {
  const home = String(env.DSH_HOME ?? "").trim() || join6(homedir2(), ".dsh");
  const out = /* @__PURE__ */ new Map();
  const touch = (id, ms) => {
    const prev = out.get(id);
    if (prev === void 0 || ms > prev) out.set(id, ms);
  };
  try {
    const sessionsDir = join6(home, "sessions");
    for (const slug of readdirSync2(sessionsDir)) {
      const dir = join6(sessionsDir, slug);
      let entries2 = [];
      try {
        entries2 = readdirSync2(dir);
      } catch {
        continue;
      }
      for (const name2 of entries2) {
        const path = join6(dir, name2);
        let isDir = false;
        try {
          isDir = statSync3(path).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) {
          touch(name2, statMtimeMs(path));
          continue;
        }
        let inner = [];
        try {
          inner = readdirSync2(path);
        } catch {
          continue;
        }
        for (const file of inner) {
          if (!file.startsWith(SESSION_LOG_PREFIX)) continue;
          touch(name2, statMtimeMs(join6(path, file)));
        }
      }
    }
  } catch {
  }
  try {
    const projDir = join6(home, "storages", "session_projcache", "sessions");
    for (const name2 of readdirSync2(projDir)) {
      if (!name2.endsWith(".json")) continue;
      touch(name2.slice(0, -".json".length), statMtimeMs(join6(projDir, name2)));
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
  const dir = deps.mediaDir ?? join6(asOneHome(), "media");
  const doFetch = deps.fetch ?? fetch;
  const done = enrichedUrlsByFrame.get(frame) ?? /* @__PURE__ */ new Set();
  let downloaded = 0;
  for (const att of images) {
    if (!att.url.startsWith("https://")) continue;
    if (done.has(att.url)) continue;
    try {
      const buf = await downloadImage(att.url, doFetch);
      const hash = createHash2("sha256").update(buf).digest("hex");
      const file = join6(dir, `${hash}.${imageExtOf(att.contentType)}`);
      mkdirSync(dir, { recursive: true });
      if (!existsSync2(file)) writeFileSync2(file, buf);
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
function resolveReply(opts, routeKey, logger3) {
  const mode = opts?.replyTo ?? "auto";
  if (mode === "none") return {};
  if (typeof mode === "object" && mode.msgId !== void 0) {
    const explicitMsgId = mode.msgId;
    const seq2 = (replySeqs.get(explicitMsgId) ?? 0) + 1;
    if (seq2 > MAX_REPLIES_PER_MSG_ID) {
      if (!replyLimitWarned.has(explicitMsgId)) {
        replyLimitWarned.add(explicitMsgId);
        logger3?.warn?.(`[as-one] msg_id ${explicitMsgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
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
      logger3?.warn?.(`[as-one] msg_id ${entry.msgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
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
var ACK_QUOTE_MAX = 30;
function longTaskSessionOf(routeKey, env = process.env) {
  let session = "";
  let auto = false;
  try {
    if (!existsSync2(bindingsFilePath(env))) return "";
    const binding = bindingFor(loadBindings(env).bindings, routeKey);
    session = String(binding?.session ?? "").trim();
    auto = binding?.auto === true;
  } catch {
    return "";
  }
  if (session === "") return "";
  if (auto) return "";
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
      let channel2 = null;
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
          void Promise.resolve().then(() => channel2.send(route, text)).catch((err) => {
            ctx.logger?.warn?.("[as-one] 指令绑定回执发送失败:", err);
          });
        };
        const CONFIRM_SEND_FAILED_TEXT = "⚠️ 无法向主人发送确认请求（对方未添加机器人为好友？）；如已加好友请稍后重试";
        const sendGroupConfirm = (route, ownerId, confirmText, successText) => {
          void Promise.resolve().then(() => channel2.send({ kind: "private", id: ownerId }, confirmText, { replyTo: "none" })).then(() => commandReply(route, successText)).catch((err) => {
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
          return override !== "" ? override : join6(asOneHome(process.env), "bot-bindings.json");
        };
        const writeBindings = (routeKey, sessionId) => {
          const result = upsertBinding(routeKey, sessionId, process.env);
          if (!result.ok) {
            ctx.logger?.warn?.(`[as-one] 指令绑定写 bindings 失败：${result.error ?? "未知原因"}`);
          }
        };
        const parseBindingsSafe = () => {
          try {
            return parseBindings(JSON.parse(readFileSync4(bindingsPath(), "utf8"))).bindings;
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
          const home = String(process.env.DSH_HOME ?? "").trim() || join6(homedir2(), ".dsh");
          const sessionsDir = join6(home, "sessions");
          let slugs = [];
          try {
            slugs = readdirSync2(sessionsDir);
          } catch {
            return false;
          }
          for (const slug of slugs) {
            let entries2 = [];
            try {
              entries2 = readdirSync2(join6(sessionsDir, slug));
            } catch {
              continue;
            }
            if (entries2.includes(want)) return true;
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
          const hash = createHash2("sha1").update(raw).digest("hex").slice(0, 8);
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
          const bot = channel2;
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
            void Promise.resolve().then(() => channel2.send(ownerRoute, text, { replyTo: { msgId: groupMsgId } })).catch((err) => {
              ctx.logger?.warn?.("[as-one] 群绑定私聊回执被动回复失败，回落主动消息:", err);
              void Promise.resolve().then(() => channel2.send(ownerRoute, text)).catch(() => {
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
            recall: (id) => channel2.recall?.({ ...route }, id)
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
                const bot = channel2;
                if (!bot?.sendImage) throw new Error("QQ 通道未就绪（无法发送图片）");
                for (const png of pngs) await bot.sendImage(route, png);
              } catch (err) {
                const reason = err instanceof Error ? err.message : String(err);
                ctx.logger?.warn?.("[as-one] /总结 失败:", reason);
                const unavailable = isTransientNetworkError2(err) ? `❌ 会话总结图片发送失败：${reason}（已重试 1 次）` : reason.includes("缺少依赖") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("未找到可用中文字体") || reason.includes("字体注册失败") || reason.includes("字体路径不存在") ? `❌ 会话总结图片渲染不可用：${reason}` : reason.includes("发送失败") || reason.includes("QQ 通道未就绪") ? `❌ 会话总结图片发送失败：${reason}` : `❌ 会话总结图片渲染失败：${reason}`;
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
        const sendMediaFromBytes = async (target, kind, bytes, fileName, opts) => {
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
            if (!isTransientNetworkError2(err)) throw err;
            ctx.logger?.warn?.(
              "[as-one] QQ 媒体上传首次失败（传输层），400ms 后重试一次",
              err
            );
            await new Promise((resolve) => setTimeout(resolve, 400));
            uploaded = await attemptUpload(UPLOAD_RETRY_TIMEOUT_MS);
          }
          const { fileInfo } = parseUploadResponse(uploaded);
          const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
          const resp = await fetchJson(
            sendUrl(target),
            {
              method: "POST",
              headers: auth,
              body: JSON.stringify(sendMediaBody(fileInfo, reply))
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
              void deliverToSession(deliverTarget, String(frame.text ?? ""), frame);
              return;
            }
            if (typeof frame.noticeSessionId === "string" && frame.noticeSessionId.trim() !== "") {
              rememberLastNotice(frameRoute(frame.messageType, frame.targetId, frame.userId), frame.noticeSessionId.trim());
              return;
            }
            emitter.emit("asOne:bot-message", frame);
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
        channel2 = {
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
          async sendMarkdown(target, text, opts) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            if (!markdownEnabled()) {
              await channel2.send(target, text, opts);
              return {};
            }
            const token = await ensureAccessToken();
            try {
              const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
              const resp = await fetchJson(sendUrl(target), {
                method: "POST",
                headers: {
                  Authorization: `QQBot ${token}`,
                  "X-Union-Appid": credential.appId,
                  "Content-Type": "application/json"
                },
                body: JSON.stringify(sendMarkdownBody(text, reply))
              });
              parseSendResponse(resp);
              const messageId = parseSentMessageId(resp);
              if (messageId !== void 0) rememberSent(messageId);
              return messageId !== void 0 ? { messageId } : {};
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] QQ 官方机器人 Markdown 发送失败，降级纯文本：${err instanceof Error ? err.message : String(err)}`
              );
              await channel2.send(target, text, opts);
              return {};
            }
          },
          /**
           * 带内联键盘按钮的消息（用户 2026-12-01 定案 §4）：msg_type=0 + content + keyboard，
           * 或 markdown 开启时挂 msg_type=2（官方 keyboard 结构见 buildKeyboard）。
           * 与 sendMarkdown 不同：这里**失败不降级**（按钮语义降级就丢了），如实抛给调用方。
           */
          async sendWithButtons(target, text, buttons, opts) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            if (buttons.length === 0) throw new Error("QQ 官方机器人：sendWithButtons 至少需要一个按钮");
            const token = await ensureAccessToken();
            const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
            const body = sendWithButtonsBody(text, buttons, { markdown: markdownEnabled(), reply });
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
          async sendCard(target, card, opts) {
            if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
              warnOfflineOnce();
              return {};
            }
            const token = await ensureAccessToken();
            const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
            const resp = await fetchJson(sendUrl(target), {
              method: "POST",
              headers: {
                Authorization: `QQBot ${token}`,
                "X-Union-Appid": credential.appId,
                "Content-Type": "application/json"
              },
              body: JSON.stringify(sendCardBody(card, reply))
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
          async sendImage(target, png, opts) {
            return sendMediaFromBytes(target, "image", png, void 0, opts);
          },
          async sendFile(target, name2, bytes, opts) {
            return sendMediaFromBytes(target, "file", bytes, name2, opts);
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
        ctx.provide("asOneBotChannel", channel2);
        ctx.provide("asOneBotConfig", botConfig);
        const runtime = core.runtime;
        if (runtime) {
          runtime.botChannel = channel2;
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
        const replyChannel = channel2;
        const mergedDisposers = [];
        const personaAssembly = createBotPersona(core);
        const safeAssemble = (label, fn) => {
          try {
            mergedDisposers.push(fn());
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] bot-dsh ${label} assembly failed（通道仍可用）：${err instanceof Error ? err.message : String(err)}`
            );
          }
        };
        safeAssemble("chat", () => applyChatAssembly(ctx, replyChannel, botConfig, personaAssembly?.service));
        safeAssemble("notify", () => applyNotifyAssembly(ctx, replyChannel, botConfig));
        if (personaAssembly) {
          ctx.provide("asOneBotPersona", personaAssembly.service);
          const personaRouteDispose = ctx.webServer.register({
            kind: "exact",
            path: "/as-one/persona",
            // 2026-12-15：本机脚本/诊断（无浏览器 cookie）要读人设卡；宿主来源检查仍生效。
            auth: "anonymous",
            handler: (_req, res) => {
              try {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify(personaAssembly.routeHandler()));
              } catch (err) {
                res.writeHead(200, { "Content-Type": "application/json" });
                res.end(JSON.stringify({ enabled: false, path: "", text: "", error: String(err) }));
              }
            }
          });
          mergedDisposers.push(personaRouteDispose);
        }
        setReplyChannel(
          {
            send: async (route, text, opts) => {
              return replyChannel.send(route, text, opts);
            },
            sendImage: async (route, png, opts) => {
              if (typeof replyChannel.sendImage !== "function") {
                throw new Error("QQ 通道未就绪：asOneBotChannel.sendImage 不可用");
              }
              return replyChannel.sendImage(route, png, opts);
            }
          },
          {
            warn: (...args) => {
              const log = ctx.logger?.warn;
              if (!log) return;
              log(args[0], ...args.slice(1));
            }
          }
        );
        const offDshSession = ctx.on("session/event", (session, event) => {
          const ev = event;
          if (ev?.type !== "user/message") return;
          const ref = session;
          const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
          if (sessionId === "") return;
          onUserMessage(sessionId, ev?.data?.message?.source?.rpcId);
        });
        mergedDisposers.push(() => {
          offDshSession();
          setReplyChannel(void 0, void 0);
        });
        return () => {
          for (const dispose of mergedDisposers.reverse()) {
            try {
              dispose();
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-dsh merged dispose failed: ${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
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
        if (channel2 === null) {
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
  sessionRunStateOf,
  sessionTitleFromQuote
};
//# sourceMappingURL=bot-dsh.js.map
