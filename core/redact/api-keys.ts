/**
 * API key 脱敏（占位符替换）纯逻辑 —— 参考 magpie 的产品语义实现。
 *
 * 用户 2026-12-17 定案（用户原话「主要识别替换 apikey」）：
 * 1. **本地替换**：请求发上游前把 prompt / 工具调用参数里的 API key 换成
 *    `{{API_KEY_<id>}}` 占位符，上游只看到占位符；
 * 2. **回复换回**：上游流式文本增量 / 工具调用参数增量 / 非流式文本中的
 *    占位符必须换回真值（流式要处理占位符跨 chunk 分裂）；
 * 3. **从不落盘**：原值只存在进程内存；日志/统计/审计只记「类型 + 长度 +
 *    前后几个字符」，绝不打印原值；仓库与 DB 都不入库；
 * 4. **同值稳定**：同一个 key 每次替换出的占位符相同（否则提示词缓存 / thinking
 *    签名会抖）。进程级 `value → placeholder` 映射 + TTL（默认 24h）+ 上限（500，
 *    超了淘汰最旧）。
 *
 * 本文件只依赖 `node:crypto`，不依赖宿主（core 契约）。
 */

import { createHash } from "node:crypto";

/** 识别类型。 */
export type ApiKeyType =
  | "openai"
  | "modelscope"
  | "anthropic"
  | "github"
  | "google"
  | "aws"
  | "jwt"
  | "bearer"
  | "private_key"
  | "custom"
  | "generic";

/** 一条命中（排序后给出，供替换与观测使用）。 */
export interface ApiKeyHit {
  type: ApiKeyType;
  /** 在原文中的起止下标（含首不含尾）。 */
  start: number;
  end: number;
}

/** 一条自定义规则（设置项 `redact.extra_patterns` 的 JSON 元素）。 */
export interface ExtraPattern {
  name: string;
  pattern: RegExp;
  source: string;
  flags: string;
}

/** 观测用命中摘要：只有类型 + 长度 + 前后几个字符，**绝不含原值**。 */
export interface RedactObservation {
  type: ApiKeyType;
  length: number;
  prefix: string;
  suffix: string;
}

/** 占位符格式：`{{API_KEY_xxxxxxxxxx}}`，id 为 10 位 base36 hash 截断。 */
export const PLACEHOLDER_RE = /\{\{API_KEY_[a-z0-9]{10}\}\}/g;
/** 占位符最大长度（`{{API_KEY_` 10 + id 10 + `}}` 2 = 22）。流式保留尾部用它。 */
export const PLACEHOLDER_MAX_LEN = 22;
/** 占位符固定前缀（流式「半个占位符」判据）。 */
export const PLACEHOLDER_PREFIX = "{{API_KEY_";
/** 占位符 id 固定长度（10）。 */
const PLACEHOLDER_ID_LEN = 10;
/** 默认映射 TTL（毫秒）= 24h。 */
export const DEFAULT_TTL_MS = 24 * 60 * 60 * 1000;
/** 默认映射上限；超出淘汰最旧的条目。 */
export const DEFAULT_MAX_ENTRIES = 500;

// ---------------------------------------------------------------------------
// 识别规则（只做 API key，别扩到邮箱/银行卡/身份证）
// ---------------------------------------------------------------------------

interface PatternRule {
  type: ApiKeyType;
  rule: RegExp;
}

/**
 * 内置规则表 —— 顺序有意义：更具体的规则先匹配，通用高熵兜底最后。
 * 用 `g` 标志逐条扫描，命中区间去重（长串优先）后合并。
 */
export const BUILTIN_RULES: readonly PatternRule[] = [
  // 0. PEM 私钥块整块替换（可选，先做，避免后续规则把块内 base64 拆碎）。
  {
    type: "private_key",
    rule: /-----BEGIN [A-Z0-9 ]*PRIVATE KEY-----[\s\S]*?-----END [A-Z0-9 ]*PRIVATE KEY-----/g,
  },
  // 1. Anthropic `sk-ant-...`（比 OpenAI 更具体，先匹配）。
  {
    type: "anthropic",
    rule: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g,
  },
  // 2. OpenAI 风格 `sk-` / `sk-proj-`（≥20 字符）。
  {
    type: "openai",
    rule: /\bsk-(?:proj-)?[A-Za-z0-9_-]{20,}\b/g,
  },
  // 3. as-one 自己用的 `ms-`（modelscope，39 位）。
  {
    type: "modelscope",
    rule: /\bms-[A-Za-z0-9_-]{36,}\b/g,
  },
  // 4. GitHub `ghp_` / `gho_` / `ghs_` / `github_pat_`。
  {
    type: "github",
    rule: /\b(?:ghp_|gho_|ghs_|github_pat_)[A-Za-z0-9_]{20,}\b/g,
  },
  // 5. Google AIza...（39 位）。
  {
    type: "google",
    rule: /\bAIza[0-9A-Za-z_-]{35}\b/g,
  },
  // 6. AWS AKIA / ASIA + 16 位大写字母数字。
  {
    type: "aws",
    rule: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g,
  },
  // 7. JWT：三段 base64url，前两段以 eyJ 开头。
  {
    type: "jwt",
    rule: /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\b/g,
  },
  // 8. Bearer token：只替换 token 部分，不替换 `Bearer ` 前缀。
  {
    type: "bearer",
    rule: /\bBearer[ \t]+([A-Za-z0-9._~+/-]{16,}=*)/g,
  },
];

/**
 * 通用高熵串兜底 —— **宁可少替换，不可误伤**。
 *
 * 误伤普通长标识（trace id / 模型名 / 图片 data URL）比漏判更糟。所以要求：
 * - 长度 ≥32 且同时含大小写+数字；或纯 hex ≥40；
 * - 香农熵（按字符分布）≥ 3.5 bits/char —— 普通英文句串 / 模型名熵不够；
 * - 排除已知非机密形态（data URL、UUID、纯 base64 图片、模型名常见分隔形式）。
 */
export function looksHighEntropyGeneric(token: string): boolean {
  if (token.length < 32) return false;
  // data URL / UUID / 普通路径不当作 key。
  if (/^data:/i.test(token) || /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(token)) {
    return false;
  }
  // 2026-12-18 用户报「脱敏工具误伤」：带 `/` 的串是**路径/URL 片段**，不是 key。
  // 实测误伤 `52903/as-one/api/getProviderPage`（本机接口路径，32 位、大小写+数字齐全、
  // 熵与字符种类都过线）→ 整个端口号被换成占位符，用户无法复现命令。
  // 真实 key 由上面的前缀规则（sk-/ms-/ghp_/AIza/JWT/Bearer…）负责；
  // 带 `/` 的 base64 key 属罕见形态，需要时用 `redact.extra_patterns` 显式加，
  // 这里按项目原则「宁可少替换，不可误伤」直接排除。
  if (token.includes("/")) return false;
  // 纯 hex 一律不当 key（2026-12-18 用户报）：40 位 git commit hash、64 位
  // sha256 摘要是最常见的长 hex 文本，误替换会让模型日志/提交号不可读。
  if (/^[0-9a-fA-F]+$/.test(token)) return false;
  const hasUpper = /[A-Z]/.test(token);
  const hasLower = /[a-z]/.test(token);
  const hasDigit = /[0-9]/.test(token);
  const mixed = hasUpper && hasLower && hasDigit;
  if (!mixed) return false;
  // 阈值同步收紧（3.5 → 4.0；种类 12 → 16）：兜底规则只兜真正的随机串。
  if (shannonEntropy(token) < 4.0) return false;
  // 常见模型名 / 普通英文长词可能混合大小写但没有数字，已被 mixed 拦下；
  // 这里再排除「只有少量数字、大量重复字母」的普通标识。
  const distinct = new Set(token).size;
  if (distinct < 16) return false;
  return true;
}

/** 香农熵（按字符出现频率，bits/char）。 */
export function shannonEntropy(token: string): number {
  if (token.length === 0) return 0;
  const counts = new Map<string, number>();
  for (const ch of token) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const count of counts.values()) {
    const p = count / token.length;
    h -= p * Math.log2(p);
  }
  return h;
}

/**
 * 解析设置项 `redact.extra_patterns`（JSON 字符串或数组）。
 * 每项 `{name, pattern}`；坏条目跳过并 `logger.warn`（不抛），与其它策略设置同纪律。
 * 返回编译后的规则，供 {@link findApiKeys} 使用。
 */
export function parseExtraPatterns(
  raw: unknown,
  logger?: { warn?(message: string): void },
): ExtraPattern[] {
  let items: unknown[] = [];
  if (Array.isArray(raw)) {
    items = raw;
  } else if (typeof raw === "string") {
    const trimmed = raw.trim();
    if (trimmed === "") return [];
    try {
      const parsed = JSON.parse(trimmed) as unknown;
      if (Array.isArray(parsed)) items = parsed;
      else logger?.warn?.("[redact] redact.extra_patterns 不是数组,已忽略");
    } catch {
      logger?.warn?.("[redact] redact.extra_patterns 不是合法 JSON,已忽略");
      return [];
    }
  } else {
    return [];
  }
  const out: ExtraPattern[] = [];
  for (const item of items) {
    if (!item || typeof item !== "object") continue;
    const obj = item as Record<string, unknown>;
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

/**
 * 解析白名单（设置项 `redact.allowlist`）：按换行或逗号分隔。
 * 每项是字面量或正则；命中则**不替换**（含前后文都保留原样，不脱敏）。
 * 这里保持原样字符串，调用方逐项 `new RegExp` 兜底字面量匹配。
 */
export function parseAllowlist(raw: unknown): string[] {
  if (Array.isArray(raw)) return raw.filter((x): x is string => typeof x === "string" && x.trim() !== "").map((x) => x.trim());
  if (typeof raw !== "string") return [];
  return raw
    .split(/[\r\n,]+/)
    .map((s) => s.trim())
    .filter((s) => s !== "");
}

function compileAllowlist(entries: readonly string[]): Array<(text: string) => boolean> {
  return entries.map((entry) => {
    try {
      const re = new RegExp(entry);
      return (text: string) => re.test(text);
    } catch {
      return (text: string) => text.includes(entry);
    }
  });
}

/**
 * 找出一段文本里的全部 API key 命中（排序、去重）。
 *
 * @param text 待检查文本
 * @param opts.extraPatterns 用户自定义规则（优先于内置？——自定义先跑，命中区间标 custom）
 * @param opts.allowlist 白名单：命中（值本身或所在文本）则不替换
 */
export function findApiKeys(
  text: string,
  opts: { extraPatterns?: readonly ExtraPattern[]; allowlist?: readonly string[] } = {},
): ApiKeyHit[] {
  if (typeof text !== "string" || text.length < 16) return [];
  const candidates: Array<ApiKeyHit & { priority: number }> = [];
  const allow = compileAllowlist(opts.allowlist ?? []);
  // data URL 区间：base64 图本身就是高熵串，绝不能当成 key（误伤比漏判更糟）。
  //
  // ⚠️ payload 字符类必须含 `\s`（2026-12-18 端到端复现的 sensenova 400）：
  // bill 的摘要 lane 把 PNG data URL 以**纯文本**塞进 content，且 base64 按
  // MIME 76 列**带换行**。旧正则遇换行即止 → dataUrlRanges 只保护第一行，
  // 后续 base64 行被高熵兜底当成 key 打成 {{API_KEY_xxx}} 空洞 → 上游收残缺
  // PNG 回 `image decode error: png: invalid format: too much pixel data`。
  // `_` 保留在字符类里：URL-safe base64 偶尔出现，去掉反而缩小保护区。
  const dataUrlRanges: Array<{ start: number; end: number }> = [];
  const dataUrlRe = /data:[A-Za-z0-9.+-]+\/[A-Za-z0-9.+-]+;base64,[A-Za-z0-9+/_\\s=-]+/g;
  let dm: RegExpExecArray | null;
  while ((dm = dataUrlRe.exec(text)) !== null) {
    dataUrlRanges.push({ start: dm.index, end: dm.index + dm[0].length });
  }
  // insideDataUrl 直接消费上面同一份 dataUrlRanges（同一 regex 扫出的区间），
  // 没有独立的第二份 range 计算 —— 改 dataUrlRe 即两处一致。
  const insideDataUrl = (start: number, end: number): boolean =>
    dataUrlRanges.some((r) => start < r.end && end > r.start);

  const push = (hit: ApiKeyHit, priority: number): void => {
    const value = text.slice(hit.start, hit.end);
    if (allow.some((fn) => fn(value))) return;
    candidates.push({ ...hit, priority });
  };

  // 自定义规则（用户明确要求，优先级最高）。
  for (const extra of opts.extraPatterns ?? []) {
    extra.pattern.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = extra.pattern.exec(text)) !== null) {
      if (m[0] === "") break;
      push({ type: "custom", start: m.index, end: m.index + m[0].length }, 0);
    }
  }

  // 内置规则。
  for (let i = 0; i < BUILTIN_RULES.length; i += 1) {
    const { type, rule } = BUILTIN_RULES[i]!;
    rule.lastIndex = 0;
    let m: RegExpExecArray | null;
    while ((m = rule.exec(text)) !== null) {
      if (m[0] === "") break;
      if (type === "bearer") {
        // 只替换 token 部分，不替换 `Bearer ` 前缀。
        const token = m[1] ?? "";
        const tokenStart = m.index + m[0].length - token.length;
        if (token.length >= 16) push({ type, start: tokenStart, end: tokenStart + token.length }, i + 1);
      } else {
        push({ type, start: m.index, end: m.index + m[0].length }, i + 1);
      }
    }
  }

  // 通用高熵兜底：按「候选 token」切分，避免把整句当 key。
  const tokenRe = /[A-Za-z0-9_+/=-]{32,}/g;
  let tm: RegExpExecArray | null;
  while ((tm = tokenRe.exec(text)) !== null) {
    const token = tm[0];
    if (insideDataUrl(tm.index, tm.index + token.length)) continue;
    if (looksHighEntropyGeneric(token)) {
      push({ type: "generic", start: tm.index, end: tm.index + token.length }, 100);
    }
  }

  if (candidates.length === 0) return [];
  // 排序：按起点、再按优先级（具体规则优先）、再按长度（长者优先）。
  candidates.sort((a, b) => {
    if (a.start !== b.start) return a.start - b.start;
    if (a.priority !== b.priority) return a.priority - b.priority;
    return b.end - b.start - (a.end - a.start);
  });
  // 去重叠：保留起点最早的；若同一区间或包含关系，优先级高 / 更长者胜。
  const merged: ApiKeyHit[] = [];
  for (const c of candidates) {
    const last = merged[merged.length - 1];
    if (last === undefined || c.start >= last.end) {
      merged.push({ type: c.type, start: c.start, end: c.end });
      continue;
    }
    // 与上一条重叠：若 c 优先（更具体 / 更长），替换上一条；否则忽略（被包含）。
    const lastLen = last.end - last.start;
    const cLen = c.end - c.start;
    if (c.priority < 0 || cLen > lastLen) {
      merged[merged.length - 1] = { type: c.type, start: c.start, end: c.end };
    }
  }
  return merged;
}

// ---------------------------------------------------------------------------
// 占位符映射（进程级，带 TTL / 上限）
// ---------------------------------------------------------------------------

interface MappingEntry {
  placeholder: string;
  createdAt: number;
  lastUsedAt: number;
}

/**
 * 进程级 `value → placeholder` 映射。
 * 同一 key 永远映射到同一个占位符（同质 hash 截断），TTL 24h，上限 500 条，
 * 超出淘汰最旧（lastUsedAt 最小）。
 */
export class KeyPlaceholderVault {
  private readonly byValue = new Map<string, MappingEntry>();
  private readonly byPlaceholder = new Map<string, string>();
  private readonly ttlMs: number;
  private readonly maxEntries: number;

  constructor(opts: { ttlMs?: number; maxEntries?: number } = {}) {
    this.ttlMs = opts.ttlMs ?? DEFAULT_TTL_MS;
    this.maxEntries = opts.maxEntries ?? DEFAULT_MAX_ENTRIES;
  }

  /** 取占位符（没有则分配并登记）；顺带清理过期条目。 */
  placeholderFor(value: string, now: number = Date.now()): string {
    this.prune(now);
    const existing = this.byValue.get(value);
    if (existing !== undefined) {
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
  valueFor(placeholder: string, now: number = Date.now()): string | undefined {
    this.prune(now);
    return this.byPlaceholder.get(placeholder);
  }

  /** 清空（测试用 / 重置）。 */
  clear(): void {
    this.byValue.clear();
    this.byPlaceholder.clear();
  }

  get size(): number {
    return this.byValue.size;
  }

  private makePlaceholder(value: string): string {
    // 同值稳定：hash 截断。碰撞概率可忽略（10 位 hex ≈ 40 bits）。
    // hex ⊆ [a-z0-9]，正好满足占位符 id 的格式约束。
    const digest = createHash("sha256").update(value, "utf8").digest("hex");
    const id = digest.slice(0, PLACEHOLDER_ID_LEN).toLowerCase();
    return `{{API_KEY_${id}}}`;
  }

  private prune(now: number): void {
    for (const [value, entry] of this.byValue) {
      if (now - entry.lastUsedAt > this.ttlMs) {
        this.byValue.delete(value);
        this.byPlaceholder.delete(entry.placeholder);
      }
    }
  }

  private evictIfNeeded(): void {
    if (this.byValue.size <= this.maxEntries) return;
    // 按 lastUsedAt 升序淘汰最旧，直到回到上限。
    const ordered = [...this.byValue.entries()].sort((a, b) => a[1].lastUsedAt - b[1].lastUsedAt);
    const excess = this.byValue.size - this.maxEntries;
    for (let i = 0; i < excess; i += 1) {
      const [value, entry] = ordered[i]!;
      this.byValue.delete(value);
      this.byPlaceholder.delete(entry.placeholder);
    }
  }
}

/** 默认进程级 vault（宿主、页面测试共用一份）。 */
export const defaultKeyVault = new KeyPlaceholderVault();

/** 观测摘要：前缀/后缀只保留少量字符，绝不给原值。 */
export function observeKey(type: ApiKeyType, value: string): RedactObservation {
  const prefix = value.slice(0, 4);
  const suffix = value.length > 8 ? value.slice(-4) : "";
  return { type, length: value.length, prefix, suffix };
}

// ---------------------------------------------------------------------------
// 替换（请求侧）
// ---------------------------------------------------------------------------

export interface RedactOptions {
  extraPatterns?: readonly ExtraPattern[];
  allowlist?: readonly string[];
  vault?: KeyPlaceholderVault;
}

export interface RedactResult {
  text: string;
  observations: RedactObservation[];
  total: number;
}

/**
 * 把文本里的 API key 替换成占位符。返回新文本 + 观测摘要。
 * 白名单命中的整段保持原样（不替换）。
 */
export function redactApiKeys(text: string, opts: RedactOptions = {}): RedactResult {
  const vault = opts.vault ?? defaultKeyVault;
  const hits = findApiKeys(text, opts);
  if (hits.length === 0) return { text, observations: [], total: 0 };
  let out = "";
  let cursor = 0;
  const observations: RedactObservation[] = [];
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

// ---------------------------------------------------------------------------
// 还原（回复侧）
// ---------------------------------------------------------------------------

/**
 * 把文本里的占位符换回真值。
 *
 * 默认（`strict` 省略/false）用于上游回复的常规还原：未知占位符保持原样，
 * 避免把上游恰好输出的字面量当成错误；但**模型输出回给 DSH/客户端的最后一跳**
 * 必须传 `strict: true`（见 {@link restoreOutputText}）—— 用户 2026-12-21 定案：
 * 占位符绝不能泄漏到 DSH 的会话记录里（例如 tool 参数被当成真实 URL 执行），
 * 找不到真值时宁可显式失败、也不要静默透传。
 */
export function restorePlaceholders(
  text: string,
  opts: { vault?: KeyPlaceholderVault; strict?: boolean } = {},
): string {
  if (typeof text !== "string" || !text.includes("{{API_KEY_")) return text;
  const vault = opts.vault ?? defaultKeyVault;
  let missing: string | undefined;
  const out = text.replace(PLACEHOLDER_RE, (match) => {
    const value = vault.valueFor(match);
    if (value !== undefined) return value;
    missing ??= match;
    return match;
  });
  if (opts.strict === true && missing !== undefined) {
    // 只报占位符 ID 的哈希（它本来就是 hash 截断），绝不打印真值。
    throw new UnresolvedPlaceholderError(missing);
  }
  return out;
}

/** 输出边界还原失败：vault 里找不到占位符对应的真值（进程重启/TTL/上限淘汰）。 */
export class UnresolvedPlaceholderError extends Error {
  readonly placeholder: string;
  constructor(placeholder: string) {
    super(`[as-one] 输出还原失败：占位符 ${placeholder} 已不在内存映射中（进程重启或映射过期/淘汰），拒绝向 DSH 透传占位符`);
    this.name = "UnresolvedPlaceholderError";
    this.placeholder = placeholder;
  }
}

/**
 * 模型输出回给 DSH/客户端之前的**严格**还原：未知占位符直接抛
 * {@link UnresolvedPlaceholderError}，绝不静默透传。
 *
 * 为什么必须严格（用户 2026-12-21 定案）：DSH 会把模型输出记进会话历史，
 * 并在下一轮原样发回；一旦占位符漏进工具参数（如 `browser_tabs open` 的 url），
 * 浏览器会去访问 `{{API_KEY_...}}` 这种无效地址，且脱敏上下文永久污染。
 * 「真值找不回来」是明确的错误，应该让本次调用失败并提示重试，而不是把
 * 坏数据悄悄写进会话。
 */
export function restoreOutputText(text: string, opts: { vault?: KeyPlaceholderVault } = {}): string {
  return restorePlaceholders(text, { ...opts, strict: true });
}

/**
 * 流式还原器 —— 处理占位符跨 chunk 分裂。
 *
 * 算法（rolling tail buffer）：每来一个 delta 拼到缓冲；若缓冲尾部含未闭合的
 * `{{API_KEY_`，整段尾部保留等待下一个 chunk；否则保留尾部至多
 * `PLACEHOLDER_MAX_LEN - 1` 个字符（可能含半个占位符起点），其余前缀确定不含
 * 半个占位符，立即 flush（完整占位符在此换回真值）。流结束 flush 全部剩余。
 */
export class StreamingRestorer {
  private buffer = "";
  private readonly vault: KeyPlaceholderVault;
  private readonly strict: boolean;

  constructor(opts: { vault?: KeyPlaceholderVault; strict?: boolean } = {}) {
    this.vault = opts.vault ?? defaultKeyVault;
    this.strict = opts.strict === true;
  }

  /** 喂入一个增量，返回**现在可以安全输出**的文本（可能为空串）。 */
  push(delta: string): string {
    // 即便 delta 为空也要跑一次 flush：finish 块可能带空 delta，之前的
    // 尾巴需要按新数据重新判定是否安全输出。
    this.buffer += delta;
    return this.flush(false);
  }

  /** 流结束：把剩余缓冲全部输出（替换其中的完整占位符）。 */
  finish(): string {
    return this.flush(true);
  }

  private flush(final: boolean): string {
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
  private holdLength(): number {
    if (this.buffer === "") return 0;
    const earliest = Math.max(0, this.buffer.length - PLACEHOLDER_MAX_LEN);
    for (let i = earliest; i < this.buffer.length; i += 1) {
      if (isPartialPlaceholder(this.buffer.slice(i))) return this.buffer.length - i;
    }
    return 0;
  }
}

/**
 * `suffix` 是否可能是某个占位符的**前缀**（尚未闭合）。
 * - `{` / `{{` / `{{API_` … `{{API_KEY_` 都算；
 * - `{{API_KEY_` 后接 0~10 位 id 字符也算（还没出现 `}}`）；
 * - 已含 `}}` 的完整占位符**不算**（它已经可以还原了）。
 */
export function isPartialPlaceholder(suffix: string): boolean {
  if (suffix === "" || suffix.length > PLACEHOLDER_MAX_LEN) return false;
  if (suffix.includes("}}")) return false;
  if (PLACEHOLDER_PREFIX.startsWith(suffix)) return true;
  if (!suffix.startsWith(PLACEHOLDER_PREFIX)) return false;
  // id 尚未满 10 位，或已经出现**一个** `}`（还差最后一个 `}`）都算半个占位符。
  // 两个 `}` 的情况由上面的 includes 判掉 —— 那是完整占位符，必须立即还原。
  const id = suffix.slice(PLACEHOLDER_PREFIX.length);
  return /^[a-z0-9]{0,10}\}?$/.test(id);
}

// ---------------------------------------------------------------------------
// 请求侧消息改写（src 侧调用；纯函数、不改原对象）
// ---------------------------------------------------------------------------

export interface RedactStatsEntry {
  at: number;
  hits: RedactObservation[];
  total: number;
}

/** 环形记录：最近 N 次请求的观测摘要（不含原值）。 */
export class RedactStats {
  private readonly entries: RedactStatsEntry[] = [];
  private readonly limit: number;

  constructor(limit = 50) {
    this.limit = limit;
  }

  record(at: number, observations: readonly RedactObservation[]): void {
    if (observations.length === 0) return;
    this.entries.push({ at, hits: [...observations], total: observations.length });
    while (this.entries.length > this.limit) this.entries.shift();
  }

  recent(limit?: number): RedactStatsEntry[] {
    const n =
      limit === undefined || !Number.isFinite(limit) || limit <= 0 ? this.entries.length : Math.floor(limit);
    return this.entries.slice(-n);
  }

  clear(): void {
    this.entries.length = 0;
  }
}

const DEFAULT_REDACT_STATS_LIMIT = 50;

/** 默认进程级观测统计（最近 50 次有命中的请求）。 */
export const defaultRedactStats = new RedactStats(DEFAULT_REDACT_STATS_LIMIT);

/**
 * 改写单条消息内容里的文本：
 * - `content` 字符串 → redact；
 * - `content` 数组 → 只处理 `type: "text"` 的 text 字段（image_url 不动）；
 * - `reasoning_content`（部分上游回带）→ redact；
 * - `tool_calls[].function.arguments` → redact；
 * - tool 结果文本（role=tool 的 content 已由上面处理）。
 * 不改 `model` / `tools` 定义里的 schema。
 */
export function redactMessages<T extends { messages?: Array<Record<string, unknown>> }>(
  req: T,
  opts: RedactOptions & { stats?: RedactStats; at?: number } = {},
): { request: T; observations: RedactObservation[] } {
  const messages = req.messages;
  if (!Array.isArray(messages)) return { request: req, observations: [] };
  const all: RedactObservation[] = [];
  const next = messages.map((msg) => {
    if (!msg || typeof msg !== "object") return msg;
    const copy: Record<string, unknown> = { ...msg };
    if (typeof copy.content === "string") {
      const r = redactApiKeys(copy.content, opts);
      copy.content = r.text;
      all.push(...r.observations);
    } else if (Array.isArray(copy.content)) {
      copy.content = copy.content.map((part) => {
        if (!part || typeof part !== "object") return part;
        const p = part as Record<string, unknown>;
        if (p.type === "text" && typeof p.text === "string") {
          const r = redactApiKeys(p.text, opts);
          all.push(...r.observations);
          return { ...p, text: r.text };
        }
        // image_url / 其它段一字不动。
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
        const c = call as Record<string, unknown>;
        const fn = c.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn as Record<string, unknown>;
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
  const request = { ...req, messages: next as T["messages"] } as T;
  if (all.length > 0 && opts.stats) opts.stats.record(opts.at ?? Date.now(), all);
  return { request, observations: all };
}

/**
 * Messages 线族的块投影（`UpstreamRequest.blocks`）脱敏。
 *
 * Anthropic Messages 渠道直接发块投影；只脱敏 `messages` 会让 key 从 `blocks`
 * 这条路径原样上上游。图片块（`type: "image"` / 带 `url`）不动；工具定义
 * （`tools`）也不动（改 schema 会破坏工具名/结构）。
 */
export function redactBlocksRequest<T extends {
  system?: string;
  messages?: Array<Record<string, unknown>>;
}>(
  req: T,
  opts: RedactOptions = {},
): { request: T; observations: RedactObservation[] } {
  const all: RedactObservation[] = [];
  const out: Record<string, unknown> = { ...req };
  if (typeof out.system === "string") {
    const r = redactApiKeys(out.system, opts);
    out.system = r.text;
    all.push(...r.observations);
  }
  if (Array.isArray(out.messages)) {
    out.messages = out.messages.map((msg) => {
      if (!msg || typeof msg !== "object") return msg;
      const copy: Record<string, unknown> = { ...msg };
      if (Array.isArray(copy.content)) {
        copy.content = copy.content.map((block) => {
          if (!block || typeof block !== "object") return block;
          const b = block as Record<string, unknown>;
          const type = typeof b.type === "string" ? b.type : "";
          // 图片 / 非文本块不动。
          if (type === "image" || type === "image_url" || type === "document") return block;
          if (typeof b.text === "string") {
            const r = redactApiKeys(b.text, opts);
            all.push(...r.observations);
            return { ...b, text: r.text };
          }
          // tool_use.input 是参数对象（可能含 key）；tool_result.content 可能是
          // 字符串或文本块数组。
          if (b.input !== undefined) {
            const r = redactUnknownStrings(b.input, opts);
            all.push(...r.observations);
            return { ...b, input: r.value };
          }
          if (b.content !== undefined) {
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
  return { request: out as T, observations: all };
}

/**
 * 递归脱敏任意 JSON 值里的字符串（用于块投影的 input/content 与请求日志）。
 * 只读不改原对象；对象/数组逐层复制。命中统计一并返回。
 */
export function redactUnknownStrings(
  value: unknown,
  opts: RedactOptions = {},
  depth = 0,
): { value: unknown; observations: RedactObservation[] } {
  if (depth > 12) return { value, observations: [] };
  if (typeof value === "string") {
    const r = redactApiKeys(value, opts);
    return { value: r.text, observations: r.observations };
  }
  if (Array.isArray(value)) {
    const observations: RedactObservation[] = [];
    const next = value.map((item) => {
      const r = redactUnknownStrings(item, opts, depth + 1);
      observations.push(...r.observations);
      return r.value;
    });
    return { value: next, observations };
  }
  if (value !== null && typeof value === "object") {
    const observations: RedactObservation[] = [];
    const next: Record<string, unknown> = {};
    for (const [key, item] of Object.entries(value as Record<string, unknown>)) {
      const r = redactUnknownStrings(item, opts, depth + 1);
      observations.push(...r.observations);
      next[key] = r.value;
    }
    return { value: next, observations };
  }
  return { value, observations: [] };
}

// ---------------------------------------------------------------------------
// 回复侧：非流式 / 流式 chunk 还原（src 侧调用；纯函数）
// ---------------------------------------------------------------------------

/**
 * 非流式 completion 还原：choices[].message.content / reasoning_content /
 * tool_calls[].function.arguments；以及块形状（Blocks 方言的 blocks 是入站
 * 投影，不回写）。
 */
export function restoreCompletion<T extends { choices?: unknown }>(
  payload: T,
  opts: { vault?: KeyPlaceholderVault; strict?: boolean } = {},
): T {
  if (!payload || typeof payload !== "object") return payload;
  const choices = (payload as { choices?: unknown }).choices;
  if (!Array.isArray(choices)) return payload;
  const restore = (text: string): string => restorePlaceholders(text, opts);
  const restored = choices.map((choice) => {
    if (!choice || typeof choice !== "object") return choice;
    const c = choice as Record<string, unknown>;
    const msg = c.message;
    if (!msg || typeof msg !== "object") return choice;
    const m = { ...(msg as Record<string, unknown>) };
    if (typeof m.content === "string") m.content = restore(m.content);
    if (typeof m.reasoning_content === "string") m.reasoning_content = restore(m.reasoning_content);
    if (m.reasoning !== undefined && typeof m.reasoning === "string") m.reasoning = restore(m.reasoning);
    if (Array.isArray(m.tool_calls)) {
      m.tool_calls = (m.tool_calls as unknown[]).map((call) => {
        if (!call || typeof call !== "object") return call;
        const tc = call as Record<string, unknown>;
        const fn = tc.function;
        if (!fn || typeof fn !== "object") return call;
        const f = fn as Record<string, unknown>;
        if (typeof f.arguments === "string") f.arguments = restore(f.arguments);
        return { ...tc, function: f };
      });
    }
    return { ...c, message: m };
  });
  return { ...(payload as object), choices: restored } as T;
}

/**
 * 流式 chunk 还原器。每个 chunk 可调用 {@link restoreChunk}；同一段文本/工具
 * 参数跨 chunk 的占位符通过内部 {@link StreamingRestorer} 缓冲。
 *
 * 注意：一个 chunk 里的 content 与每个 tool_call 的 arguments 各自独立缓冲，
 * 因为它们的增量语义是分开的（不同 index 的 tool_calls 不能拼在一起）。
 */
export class StreamRestoreSession {
  private readonly text: StreamingRestorer;
  private readonly reasoning: StreamingRestorer;
  private readonly vault: KeyPlaceholderVault;
  private readonly strict: boolean;
  private readonly tools = new Map<number, StreamingRestorer>();

  constructor(opts: { vault?: KeyPlaceholderVault; strict?: boolean } = {}) {
    this.vault = opts.vault ?? defaultKeyVault;
    this.strict = opts.strict === true;
    this.text = new StreamingRestorer({ vault: this.vault, strict: this.strict });
    this.reasoning = new StreamingRestorer({ vault: this.vault, strict: this.strict });
  }

  restoreChunk<T extends Record<string, unknown>>(chunk: T): T {
    if (!chunk || typeof chunk !== "object") return chunk;
    const choices = chunk.choices;
    if (!Array.isArray(choices)) return chunk;
    const out = choices.map((choice) => {
      if (!choice || typeof choice !== "object") return choice;
      const c = choice as Record<string, unknown>;
      const delta = c.delta;
      if (!delta || typeof delta !== "object") return choice;
      const d = { ...(delta as Record<string, unknown>) };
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
        d.tool_calls = (d.tool_calls as unknown[]).map((call) => {
          if (!call || typeof call !== "object") return call;
          const tc = call as Record<string, unknown>;
          const tcIndex = typeof tc.index === "number" ? tc.index : 0;
          const fn = tc.function;
          if (!fn || typeof fn !== "object") return call;
          const f = fn as Record<string, unknown>;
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
    return { ...chunk, choices: out } as T;
  }

  /** 流结束时调用：flush 文本/推理/工具参数的剩余缓冲（返回需要额外发出的块）。 */
  finishAll(): ChatCompletionChunkLike[] {
    const extras: ChatCompletionChunkLike[] = [];
    const textTail = this.text.finish();
    const reasoningTail = this.reasoning.finish();
    if (textTail !== "" || reasoningTail !== "") {
      extras.push({
        choices: [
          {
            index: 0,
            delta: {
              ...(reasoningTail !== "" ? { reasoning_content: reasoningTail } : {}),
              ...(textTail !== "" ? { content: textTail } : {}),
            },
            finish_reason: null,
          },
        ],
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
                { index: toolIndex, function: { arguments: tail } },
              ],
            },
            finish_reason: null,
          },
        ],
      });
    }
    return extras;
  }
}

/** 流结束时补发的增量块（OpenAI chunk 形状的最小子集）。 */
export interface ChatCompletionChunkLike {
  choices: Array<{
    index: number;
    delta: Record<string, unknown>;
    finish_reason: string | null;
  }>;
  [key: string]: unknown;
}
