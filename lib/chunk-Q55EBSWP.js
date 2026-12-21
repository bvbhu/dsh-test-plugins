// core/redact/api-keys.ts
import { createHash } from "node:crypto";
var PLACEHOLDER_RE = /\{\{API_KEY_[a-z0-9]{10}\}\}/g;
var PLACEHOLDER_MAX_LEN = 22;
var PLACEHOLDER_PREFIX = "{{API_KEY_";
var PLACEHOLDER_ID_LEN = 10;
var DEFAULT_TTL_MS = 24 * 60 * 60 * 1e3;
var DEFAULT_MAX_ENTRIES = 500;
var BUILTIN_RULES = [
  // 0. PEM 私钥块整块替换（可选，先做，避免后续规则把块内 base64 拆碎）。
  {
    type: "private_key",
    rule: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g
  },
  // 1. Anthropic `sk-ant-...`（比 OpenAI 更具体，先匹配）。
  {
    type: "anthropic",
    rule: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g
  },
  // 2. OpenAI 风格 `sk-` / `sk-proj-`（≥20 字符）。
  {
    type: "openai",
    rule: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g
  },
  // 3. as-one 自己用的 `ms-`（modelscope，39 位）。
  {
    type: "modelscope",
    rule: /\bms-[A-Za-z0-9_-]{36,}\b/g
  },
  // 4. GitHub `ghp_` / `gho_` / `ghs_` / `github_pat_`。
  {
    type: "github",
    rule: /\b(?:ghp_|gho_|ghs_|github_pat_)[A-Za-z0-9_]{20,}\b/g
  },
  // 5. Google AIza...（39 位）。
  {
    type: "google",
    rule: /\bAIza[0-9A-Za-z_-]{35}\b/g
  },
  // 6. AWS AKIA / ASIA + 16 位大写字母数字。
  {
    type: "aws",
    rule: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g
  },
  // 7. JWT：三段 base64url，前两段以 eyJ 开头。
  {
    type: "jwt",
    rule: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g
  },
  // 8. Bearer token：只替换 token 部分，不替换 `Bearer ` 前缀。
  {
    type: "bearer",
    rule: /\bBearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/g
  }
];
function looksHighEntropyGeneric(token) {
  if (token.length < 32) return false;
  if (/^data:/i.test(token) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
    return false;
  }
  if (token.includes("/")) return false;
  if (/^[0-9a-fA-F]+$/.test(token)) return false;
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigit = /[0-9]/.test(token);
  const mixed = hasUpper && hasLower && hasDigit;
  if (!mixed) return false;
  if (shannonEntropy(token) < 4) return false;
  const distinct = new Set(token).size;
  if (distinct < 16) return false;
  return true;
}
function shannonEntropy(token) {
  if (token.length === 0) return 0;
  const counts = /* @__PURE__ */ new Map();
  for (const ch of token) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    h -= p * Math.log2(p);
  }
  return h;
}
function parseExtraPatterns(raw, logger) {
  let items = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return [];
    try {
      const parsed = JSON.parse(trimmed);
      if (Array.isArray(parsed)) items = parsed;
      else logger?.warn?.("[redact] redact.extra_patterns 不是数组,已忽略");
    } catch {
      logger?.warn?.("[redact] redact.extra_patterns 不是合法 JSON,已忽略");
      return [];
    }
  } else {
    return [];
  }
  const out = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item;
    const name = typeof obj.name === "string" && obj.name.trim() !== "" ? obj.name.trim() : "custom";
    const source = typeof obj.pattern === "string" ? obj.pattern : "";
    if (source === "") continue;
    try {
      const pattern = new RegExp(source, "g");
      out.push({ name, pattern, source, flags: "g" });
    } catch {
      logger?.warn?.(`[redact] redact.extra_patterns 规则 ${name} 不是合法正则,已跳过`);
    }
  }
  return out;
}
function parseAllowlist(raw) {
  if (Array.isArray(raw)) return raw.filter((x) => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  if (typeof raw !== "string") return [];
  return raw.split(/[\r\n,]+/).map((s) => s.trim()).filter((s) => s !== "");
}
function compileAllowlist(entries) {
  return entries.map((entry) => {
    try {
      const re = new RegExp(entry);
      return (text) => re.test(text);
    } catch {
      return (text) => text.includes(entry);
    }
  });
}
function findApiKeys(text, opts = {}) {
  if (typeof text !== "string" || text.length < 16) return [];
  const candidates = [];
  const allow = compileAllowlist(opts.allowlist ?? []);
  const dataUrlRanges = [];
  const dataUrlRe = /data:[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/_\\s=-]+/g;
  let dm;
  while ((dm = dataUrlRe.exec(text)) !== null) {
    dataUrlRanges.push({ start: dm.index, end: dm.index + dm[0].length });
  }
  const insideDataUrl = (start, end) => dataUrlRanges.some((r) => start < r.end && end > r.start);
  const push = (hit, priority) => {
    const value = text.slice(hit.start, hit.end);
    if (allow.some((fn) => fn(value))) return;
    candidates.push({ ...hit, priority });
  };
  for (const extra of opts.extraPatterns ?? []) {
    extra.pattern.lastIndex = 0;
    let m;
    while ((m = extra.pattern.exec(text)) !== null) {
      if (m[0] === "") break;
      push({ type: "custom", start: m.index, end: m.index + m[0].length }, 0);
    }
  }
  for (let i = 0; i < BUILTIN_RULES.length; i += 1) {
    const { type, rule } = BUILTIN_RULES[i];
    rule.lastIndex = 0;
    let m;
    while ((m = rule.exec(text)) !== null) {
      if (m[0] === "") break;
      if (type === "bearer") {
        const token = m[1] ?? "";
        const tokenStart = m.index + m[0].length - token.length;
        if (token.length >= 16) push({ type, start: tokenStart, end: tokenStart + token.length }, i + 1);
      } else {
        push({ type, start: m.index, end: m.index + m[0].length }, i + 1);
      }
    }
  }
  const tokenRe = /[A-Za-z0-9_+/=-]{32,}/g;
  let tm;
  while ((tm = tokenRe.exec(text)) !== null) {
    const token = tm[0];
    if (insideDataUrl(tm.index, tm.index + token.length)) continue;
    if (looksHighEntropyGeneric(token)) {
      push({ type: "generic", start: tm.index, end: tm.index + token.length }, 100);
    }
  }
  if (candidates.length === 0) return [];
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.end - b.start - (a.end - a.start);
  });
  const merged = [];
  for (const c of candidates) {
    const last = merged[merged.length - 1];
    if (last === void 0 || c.start >= last.end) {
      merged.push({ type: c.type, start: c.start, end: c.end });
      continue;
    }
    const lastLen = last.end - last.start;
    const cLen = c.end - c.start;
    if (c.priority < 0 || cLen > lastLen) {
      merged[merged.length - 1] = { type: c.type, start: c.start, end: c.end };
    }
  }
  return merged;
}
var KeyPlaceholderVault = class {
  byValue = /* @__PURE__ */ new Map();
  byPlaceholder = /* @__PURE__ */ new Map();
  ttlMs;
  maxEntries;
  constructor(opts = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }
  /** 取占位符（没有则分配并登记）；顺带清理过期条目。 */
  placeholderFor(value, now = Date.now()) {
    this.prune(now);
    const existing = this.byValue.get(value);
    if (existing !== void 0) {
      existing.lastUsedAt = now;
      return existing.placeholder;
    }
    const placeholder = this.makePlaceholder(value);
    this.byValue.set(value, { placeholder, createdAt: now, lastUsedAt: now });
    this.byPlaceholder.set(placeholder, value);
    this.evictIfNeeded();
    return placeholder;
  }
  /** 占位符 → 原值；不存在返回 undefined。 */
  valueFor(placeholder, now = Date.now()) {
    this.prune(now);
    return this.byPlaceholder.get(placeholder);
  }
  /** 清空（测试用 / 重置）。 */
  clear() {
    this.byValue.clear();
    this.byPlaceholder.clear();
  }
  get size() {
    return this.byValue.size;
  }
  makePlaceholder(value) {
    const digest = createHash("sha256").update(value, "utf8").digest("hex");
    const id = digest.slice(0, PLACEHOLDER_ID_LEN).toLowerCase();
    return `{{API_KEY_${id}}}`;
  }
  prune(now) {
    for (const [value, entry] of this.byValue) {
      if (now - entry.lastUsedAt > this.ttlMs) {
        this.byValue.delete(value);
        this.byPlaceholder.delete(entry.placeholder);
      }
    }
  }
  evictIfNeeded() {
    if (this.byValue.size <= this.maxEntries) return;
    const ordered = [...this.byValue.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    const excess = this.byValue.size - this.maxEntries;
    for (let i = 0; i < excess; i += 1) {
      const [value, entry] = ordered[i];
      this.byValue.delete(value);
      this.byPlaceholder.delete(entry.placeholder);
    }
  }
};
var defaultKeyVault = new KeyPlaceholderVault();
function observeKey(type, value) {
  const prefix = value.slice(0, 4);
  const suffix = value.length > 8 ? value.slice(-4) : "";
  return { type, length: value.length, prefix, suffix };
}
function redactApiKeys(text, opts = {}) {
  const vault = opts.vault ?? defaultKeyVault;
  const hits = findApiKeys(text, opts);
  if (hits.length === 0) return { text, observations: [], total: 0 };
  let out = "";
  let cursor = 0;
  const observations = [];
  for (const hit of hits) {
    out += text.slice(cursor, hit.start);
    const value = text.slice(hit.start, hit.end);
    out += vault.placeholderFor(value);
    observations.push(observeKey(hit.type, value));
    cursor = hit.end;
  }
  out += text.slice(cursor);
  return { text: out, observations, total: observations.length };
}
function restorePlaceholders(text, opts = {}) {
  if (typeof text !== "string" || !text.includes("{{API_KEY_")) return text;
  const vault = opts.vault ?? defaultKeyVault;
  let missing;
  const out = text.replace(PLACEHOLDER_RE, (match) => {
    const value = vault.valueFor(match);
    if (value !== void 0) return value;
    missing ??= match;
    return match;
  });
  if (opts.strict === true && missing !== void 0) {
    throw new UnresolvedPlaceholderError(missing);
  }
  return out;
}
var UnresolvedPlaceholderError = class extends Error {
  placeholder;
  constructor(placeholder) {
    super(`[as-one] 输出还原失败：占位符 ${placeholder} 已不在内存映射中（进程重启或映射过期/淘汰），拒绝向 DSH 透传占位符`);
    this.name = "UnresolvedPlaceholderError";
    this.placeholder = placeholder;
  }
};
function restoreOutputText(text, opts = {}) {
  return restorePlaceholders(text, { ...opts, strict: true });
}
var StreamingRestorer = class {
  buffer = "";
  vault;
  strict;
  constructor(opts = {}) {
    this.vault = opts.vault ?? defaultKeyVault;
    this.strict = opts.strict === true;
  }
  /** 喂入一个增量，返回**现在可以安全输出**的文本（可能为空串）。 */
  push(delta) {
    this.buffer += delta;
    return this.flush(false);
  }
  /** 流结束：把剩余缓冲全部输出（替换其中的完整占位符）。 */
  finish() {
    return this.flush(true);
  }
  flush(final) {
    if (this.buffer === "") return "";
    const keep = final ? 0 : this.holdLength();
    const splitAt = this.buffer.length - keep;
    if (splitAt <= 0) return "";
    const head = this.buffer.slice(0, splitAt);
    this.buffer = this.buffer.slice(splitAt);
    return restorePlaceholders(head, { vault: this.vault, strict: this.strict });
  }
  /**
   * 需要保留的尾部长度 = 缓冲末尾「可能正在形成占位符」的最长后缀长度。
   *
   * 只把**半个占位符**（含 `{{API_KEY_` 前缀 + 未满的 id）当作需等待的后缀；
   * 完整占位符必须立刻 flush 出去换回真值（否则它会被永久卡在尾部缓冲里）。
   */
  holdLength() {
    if (this.buffer === "") return 0;
    const earliest = Math.max(0, this.buffer.length - PLACEHOLDER_MAX_LEN);
    for (let i = earliest; i < this.buffer.length; i += 1) {
      if (isPartialPlaceholder(this.buffer.slice(i))) return this.buffer.length - i;
    }
    return 0;
  }
};
function isPartialPlaceholder(suffix) {
  if (suffix === "" || suffix.length > PLACEHOLDER_MAX_LEN) return false;
  if (suffix.includes("}}")) return false;
  if (PLACEHOLDER_PREFIX.startsWith(suffix)) return true;
  if (!suffix.startsWith(PLACEHOLDER_PREFIX)) return false;
  const id = suffix.slice(PLACEHOLDER_PREFIX.length);
  return /^[a-z0-9]{0,10}\}?$/.test(id);
}
var RedactStats = class {
  entries = [];
  limit;
  constructor(limit = 50) {
    this.limit = limit;
  }
  record(at, observations) {
    if (observations.length === 0) return;
    this.entries.push({ at, hits: [...observations], total: observations.length });
    while (this.entries.length > this.limit) this.entries.shift();
  }
  recent(limit) {
    const n = limit === void 0 || !Number.isFinite(limit) || limit <= 0 ? this.entries.length : Math.floor(limit);
    return this.entries.slice(-n);
  }
  clear() {
    this.entries.length = 0;
  }
};
var DEFAULT_REDACT_STATS_LIMIT = 50;
var defaultRedactStats = new RedactStats(DEFAULT_REDACT_STATS_LIMIT);
function redactMessages(req, opts = {}) {
  const messages = req.messages;
  if (!Array.isArray(messages)) return { request: req, observations: [] };
  const all = [];
  const next = messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const copy = { ...msg };
    if (typeof copy.content === "string") {
      const r = redactApiKeys(copy.content, opts);
      copy.content = r.text;
      all.push(...r.observations);
    } else if (Array.isArray(copy.content)) {
      copy.content = copy.content.map((part) => {
        if (!part || typeof part !== "object") return part;
        const p = part;
        if (p.type === "text" && typeof p.text === "string") {
          const r = redactApiKeys(p.text, opts);
          all.push(...r.observations);
          return { ...p, text: r.text };
        }
        return part;
      });
    }
    if (typeof copy.reasoning_content === "string") {
      const r = redactApiKeys(copy.reasoning_content, opts);
      copy.reasoning_content = r.text;
      all.push(...r.observations);
    }
    if (Array.isArray(copy.tool_calls)) {
      copy.tool_calls = copy.tool_calls.map((call) => {
        if (!call || typeof call !== "object") return call;
        const c = call;
        const fn = c.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn;
        if (typeof f.arguments === "string") {
          const r = redactApiKeys(f.arguments, opts);
          all.push(...r.observations);
          return { ...c, function: { ...f, arguments: r.text } };
        }
        return call;
      });
    }
    return copy;
  });
  const request = { ...req, messages: next };
  if (all.length > 0 && opts.stats) opts.stats.record(opts.at ?? Date.now(), all);
  return { request, observations: all };
}
function redactBlocksRequest(req, opts = {}) {
  const all = [];
  const out = { ...req };
  if (typeof out.system === "string") {
    const r = redactApiKeys(out.system, opts);
    out.system = r.text;
    all.push(...r.observations);
  }
  if (Array.isArray(out.messages)) {
    out.messages = out.messages.map((msg) => {
      if (!msg || typeof msg !== "object") return msg;
      const copy = { ...msg };
      if (Array.isArray(copy.content)) {
        copy.content = copy.content.map((block) => {
          if (!block || typeof block !== "object") return block;
          const b = block;
          const type = typeof b.type === "string" ? b.type : "";
          if (type === "image" || type === "image_url" || type === "document") return block;
          if (typeof b.text === "string") {
            const r = redactApiKeys(b.text, opts);
            all.push(...r.observations);
            return { ...b, text: r.text };
          }
          if (b.input !== void 0) {
            const r = redactUnknownStrings(b.input, opts);
            all.push(...r.observations);
            return { ...b, input: r.value };
          }
          if (b.content !== void 0) {
            const r = redactUnknownStrings(b.content, opts);
            all.push(...r.observations);
            return { ...b, content: r.value };
          }
          return block;
        });
      }
      return copy;
    });
  }
  return { request: out, observations: all };
}
function redactUnknownStrings(value, opts = {}, depth = 0) {
  if (depth > 12) return { value, observations: [] };
  if (typeof value === "string") {
    const r = redactApiKeys(value, opts);
    return { value: r.text, observations: r.observations };
  }
  if (Array.isArray(value)) {
    const observations = [];
    const next = value.map((item) => {
      const r = redactUnknownStrings(item, opts, depth + 1);
      observations.push(...r.observations);
      return r.value;
    });
    return { value: next, observations };
  }
  if (value !== null && typeof value === "object") {
    const observations = [];
    const next = {};
    for (const [key, item] of Object.entries(value)) {
      const r = redactUnknownStrings(item, opts, depth + 1);
      observations.push(...r.observations);
      next[key] = r.value;
    }
    return { value: next, observations };
  }
  return { value, observations: [] };
}
function restoreCompletion(payload, opts = {}) {
  if (!payload || typeof payload !== "object") return payload;
  const choices = payload.choices;
  if (!Array.isArray(choices)) return payload;
  const restore = (text) => restorePlaceholders(text, opts);
  const restored = choices.map((choice) => {
    if (!choice || typeof choice !== "object") return choice;
    const c = choice;
    const msg = c.message;
    if (!msg || typeof msg !== "object") return choice;
    const m = { ...msg };
    if (typeof m.content === "string") m.content = restore(m.content);
    if (typeof m.reasoning_content === "string") m.reasoning_content = restore(m.reasoning_content);
    if (m.reasoning !== void 0 && typeof m.reasoning === "string") m.reasoning = restore(m.reasoning);
    if (Array.isArray(m.tool_calls)) {
      m.tool_calls = m.tool_calls.map((call) => {
        if (!call || typeof call !== "object") return call;
        const tc = call;
        const fn = tc.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn;
        if (typeof f.arguments === "string") f.arguments = restore(f.arguments);
        return { ...tc, function: f };
      });
    }
    return { ...c, message: m };
  });
  return { ...payload, choices: restored };
}
var StreamRestoreSession = class {
  text;
  reasoning;
  vault;
  strict;
  tools = /* @__PURE__ */ new Map();
  constructor(opts = {}) {
    this.vault = opts.vault ?? defaultKeyVault;
    this.strict = opts.strict === true;
    this.text = new StreamingRestorer({ vault: this.vault, strict: this.strict });
    this.reasoning = new StreamingRestorer({ vault: this.vault, strict: this.strict });
  }
  restoreChunk(chunk) {
    if (!chunk || typeof chunk !== "object") return chunk;
    const choices = chunk.choices;
    if (!Array.isArray(choices)) return chunk;
    const out = choices.map((choice) => {
      if (!choice || typeof choice !== "object") return choice;
      const c = choice;
      const delta = c.delta;
      if (!delta || typeof delta !== "object") return choice;
      const d = { ...delta };
      if (typeof d.content === "string") {
        const pushed = this.text.push(d.content);
        if (pushed === "") delete d.content;
        else d.content = pushed;
      }
      if (typeof d.reasoning_content === "string") {
        const pushed = this.reasoning.push(d.reasoning_content);
        if (pushed === "") delete d.reasoning_content;
        else d.reasoning_content = pushed;
      }
      if (Array.isArray(d.tool_calls)) {
        d.tool_calls = d.tool_calls.map((call) => {
          if (!call || typeof call !== "object") return call;
          const tc = call;
          const tcIndex = typeof tc.index === "number" ? tc.index : 0;
          const fn = tc.function;
          if (!fn || typeof fn !== "object") return call;
          const f = fn;
          if (typeof f.arguments === "string" && f.arguments !== "") {
            let restorer = this.tools.get(tcIndex);
            if (!restorer) {
              restorer = new StreamingRestorer({ vault: this.vault, strict: this.strict });
              this.tools.set(tcIndex, restorer);
            }
            const pushed = restorer.push(f.arguments);
            if (pushed === "") delete f.arguments;
            else f.arguments = pushed;
          }
          return { ...tc, function: f };
        });
      }
      return { ...c, delta: d };
    });
    return { ...chunk, choices: out };
  }
  /** 流结束时调用：flush 文本/推理/工具参数的剩余缓冲（返回需要额外发出的块）。 */
  finishAll() {
    const extras = [];
    const textTail = this.text.finish();
    const reasoningTail = this.reasoning.finish();
    if (textTail !== "" || reasoningTail !== "") {
      extras.push({
        choices: [
          {
            index: 0,
            delta: {
              ...reasoningTail !== "" ? { reasoning_content: reasoningTail } : {},
              ...textTail !== "" ? { content: textTail } : {}
            },
            finish_reason: null
          }
        ]
      });
    }
    for (const [toolIndex, restorer] of this.tools) {
      const tail = restorer.finish();
      if (tail === "") continue;
      extras.push({
        choices: [
          {
            index: 0,
            delta: {
              tool_calls: [
                { index: toolIndex, function: { arguments: tail } }
              ]
            },
            finish_reason: null
          }
        ]
      });
    }
    return extras;
  }
};

export {
  PLACEHOLDER_RE,
  PLACEHOLDER_MAX_LEN,
  PLACEHOLDER_PREFIX,
  DEFAULT_TTL_MS,
  DEFAULT_MAX_ENTRIES,
  BUILTIN_RULES,
  looksHighEntropyGeneric,
  shannonEntropy,
  parseExtraPatterns,
  parseAllowlist,
  findApiKeys,
  KeyPlaceholderVault,
  defaultKeyVault,
  observeKey,
  redactApiKeys,
  restorePlaceholders,
  UnresolvedPlaceholderError,
  restoreOutputText,
  StreamingRestorer,
  isPartialPlaceholder,
  RedactStats,
  defaultRedactStats,
  redactMessages,
  redactBlocksRequest,
  redactUnknownStrings,
  restoreCompletion,
  StreamRestoreSession
};
//# sourceMappingURL=chunk-Q55EBSWP.js.map
