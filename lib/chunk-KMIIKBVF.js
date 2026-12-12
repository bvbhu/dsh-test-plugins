// core/scheduler/backoff.ts
var DEFAULT_FACTOR = 2;
var RESET_DEADLINE_MIN_LEAD_S = 60;
var RETRY_KEYS = [
  "retry.base_backoff_s",
  "retry.max_backoff_s",
  "retry.jitter_ratio",
  "retry.codes",
  "retry.logical_max",
  "retry.real_max",
  "retry.logical_cooldown"
];
var RETRY_DEFAULTS = {
  "retry.base_backoff_s": 1,
  "retry.max_backoff_s": 15,
  "retry.jitter_ratio": 0.2,
  "retry.codes": "timeout,connection,429,500,502,503,504",
  "retry.logical_max": 1,
  "retry.real_max": 10,
  "retry.logical_cooldown": 15
};
function backoffDelay(params) {
  const factor = params.factor ?? DEFAULT_FACTOR;
  const n = Math.max(1, Math.trunc(params.attempt));
  const raw = Math.min(params.capS, params.baseS * Math.pow(factor, n - 1));
  const ratio = params.jitterRatio;
  if (ratio <= 0) return raw;
  const r = ratio > 1 ? 1 : ratio;
  const rng = params.rng ?? MathRng;
  return rng.uniform(raw * (1 - r), raw);
}
function coerceNumber(raw, key3) {
  if (raw === null || raw === void 0 || raw === "") return null;
  const value = Number(raw);
  if (Number.isNaN(value) || value < 0) return null;
  const def = RETRY_DEFAULTS[key3];
  return Number.isInteger(def) ? Math.trunc(value) : value;
}
function retrySetting(repo, key3) {
  if (!(key3 in RETRY_DEFAULTS)) {
    throw new Error(`unknown retry setting: ${key3}`);
  }
  if (key3 === "retry.codes") {
    throw new Error("use retryCodes() for retry.codes");
  }
  let raw = repo.getSetting(key3);
  if (raw === null || raw === void 0) {
    repo.setSetting(key3, String(RETRY_DEFAULTS[key3]));
    raw = repo.getSetting(key3);
  }
  const coerced = coerceNumber(raw, key3);
  if (coerced === null) {
    repo.setSetting(key3, String(RETRY_DEFAULTS[key3]));
    raw = repo.getSetting(key3);
  }
  return coerceNumber(raw, key3) ?? Number(RETRY_DEFAULTS[key3]);
}
function retryCodes(repo) {
  let raw = repo.getSetting("retry.codes");
  if (raw === null || raw === void 0) {
    repo.setSetting("retry.codes", String(RETRY_DEFAULTS["retry.codes"]));
    raw = repo.getSetting("retry.codes");
  }
  let parts = splitCodes(raw);
  if (parts.size === 0) {
    repo.setSetting("retry.codes", String(RETRY_DEFAULTS["retry.codes"]));
    raw = repo.getSetting("retry.codes");
    parts = splitCodes(raw);
  }
  return parts;
}
function splitCodes(raw) {
  return new Set(
    String(raw ?? "").split(",").map((part) => part.trim().toLowerCase()).filter((part) => part.length > 0)
  );
}
function seedRetrySettings(repo) {
  for (const key3 of RETRY_KEYS) {
    const raw = repo.getSetting(key3);
    if (raw === null || raw === void 0) {
      try {
        repo.setSetting(key3, String(RETRY_DEFAULTS[key3]));
      } catch {
      }
    }
  }
}
var RetryPolicy = class _RetryPolicy {
  maxAttempts;
  cooldownFloorS;
  baseS;
  factor;
  capS;
  jitterRatio;
  codes;
  constructor(data) {
    this.maxAttempts = data.maxAttempts;
    this.cooldownFloorS = data.cooldownFloorS;
    this.baseS = data.baseS;
    this.factor = data.factor;
    this.capS = data.capS;
    this.jitterRatio = data.jitterRatio;
    this.codes = data.codes;
  }
  /** 从设置构建:abstract → retry.logical_max(1),否则 retry.real_max(10)。 */
  static of(repo, opts) {
    return new _RetryPolicy({
      maxAttempts: opts.abstract ? retrySetting(repo, "retry.logical_max") : retrySetting(repo, "retry.real_max"),
      cooldownFloorS: retrySetting(repo, "retry.logical_cooldown") * 60,
      baseS: retrySetting(repo, "retry.base_backoff_s"),
      factor: DEFAULT_FACTOR,
      capS: retrySetting(repo, "retry.max_backoff_s"),
      jitterRatio: retrySetting(repo, "retry.jitter_ratio"),
      codes: retryCodes(repo)
    });
  }
  /**
   * 三分支判定:
   * 1. reset_deadline > now + 60 → False(上游即将复位,不重试);
   * 2. retryable 显式 false → False;retryable 真值 → True;
   * 3. 否则 kind(http 名/枚举)与 http_status/status_code 与 codes 求交。
   */
  shouldRetry(exc, now) {
    const t = now ?? Date.now() / 1e3;
    if (typeof exc.reset_deadline === "number" && exc.reset_deadline > t + RESET_DEADLINE_MIN_LEAD_S) {
      return false;
    }
    if (exc.retryable !== void 0 && exc.retryable !== null && !exc.retryable) {
      return false;
    }
    if (exc.retryable) {
      return true;
    }
    const lowered = this.codes;
    let kind = "";
    if (typeof exc.kind === "string") {
      kind = exc.kind;
    } else if (exc.kind && typeof exc.kind === "object") {
      kind = exc.kind.value ?? exc.kind.name ?? "";
    }
    if (kind && lowered.has(kind.toLowerCase())) return true;
    const status = exc.http_status ?? exc.status_code;
    if (status !== void 0 && status !== null) {
      if (lowered.has(String(status))) return true;
    }
    return false;
  }
  /** 该尝试次数的退避秒数(无 rng → 系统随机源,抖动向下)。 */
  delayFor(attempt) {
    return backoffDelay({
      attempt,
      baseS: this.baseS,
      factor: this.factor,
      capS: this.capS,
      jitterRatio: this.jitterRatio
    });
  }
};
var MathRng = {
  random: () => Math.random(),
  uniform: (min, max) => min + (max - min) * Math.random(),
  shuffle: (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  }
};
var SeededRng = class {
  state;
  constructor(seed = 49734321) {
    this.state = seed >>> 0;
  }
  random() {
    let t = this.state = this.state + 1831565813 >>> 0;
    t = Math.imul(t ^ t >>> 15, t | 1);
    t ^= t + Math.imul(t ^ t >>> 7, t | 61);
    return ((t ^ t >>> 14) >>> 0) / 4294967296;
  }
  uniform(min, max) {
    return min + (max - min) * this.random();
  }
  shuffle(arr) {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j];
      arr[j] = tmp;
    }
  }
};

// core/config/concurrency-defaults.ts
var DEFAULT_CONCURRENCY = 3;
var PROVIDER_CONCURRENCY_DEFAULTS = {
  // 硬约束:每账号 maxSockets=1,抬并发没有意义。
  sensenova: 1,
  // 风控:国际版 WAF 更紧,保持 2。
  workbuddy: 2
};
function defaultConcurrencyOf(provider) {
  const hit = PROVIDER_CONCURRENCY_DEFAULTS[provider];
  if (hit === void 0) return DEFAULT_CONCURRENCY;
  return Number.isFinite(hit) && hit >= 1 ? Math.trunc(hit) : DEFAULT_CONCURRENCY;
}

// core/config/types.ts
var PROVIDER_PROTOCOLS = [
  "openai",
  "anthropic",
  "workbuddy",
  "trae",
  "sensenova",
  "qoder",
  "minimax",
  "codearts",
  "plugin"
];
var DEFAULT_PROVIDER_PROTOCOL = "openai";
function isProviderProtocol(value) {
  return typeof value === "string" && PROVIDER_PROTOCOLS.includes(value);
}
var SCHEDULER_STRATEGIES = [
  "due-first",
  "random",
  "ordered-fallback",
  "least-busy",
  "balanced",
  // ⚠️ 必须与 `core/scheduler/engine-constants.ts` 的 `STRATEGIES` **保持一致**
  // (用户 2026-12-10 报的 bug:调度器加了 fast-due-first、这张表没加,于是面板
  // 保存时 `normalizeStrategy` 认不出 → 静默退回 `random`,页面显示成「随机」)。
  // 两条清单的一致性由 `core/config/strategy-lists.test.ts` 钉死。
  "fast-due-first"
];
var DEFAULT_SCHEDULER_STRATEGY = "random";
var STRATEGY_ALIASES = {
  "最先到期 due first": "due-first",
  "due first": "due-first",
  "cheapest-then-expiry": "due-first",
  nexus: "due-first",
  "simple-shuffle": "random",
  "随机": "random",
  "usage-based-routing-v2": "least-busy",
  "usage-balanced-routing-v2": "least-busy",
  "usage balanced": "least-busy",
  "usage-balanced": "least-busy",
  "用量平衡": "least-busy",
  "按序降级链": "ordered-fallback",
  ordered: "ordered-fallback",
  "最少在途": "least-busy",
  "cost-based-routing": "least-busy",
  "provider-budget-routing": "due-first",
  "平均使用": "balanced",
  "首字优先": "fast-due-first",
  "fast due first": "fast-due-first",
  "fast-due": "fast-due-first"
};
function normalizeStrategy(value) {
  if (value === null || value === void 0 || typeof value !== "string") {
    return { strategy: DEFAULT_SCHEDULER_STRATEGY, fellBack: true };
  }
  const text = value.trim();
  if (!text) return { strategy: DEFAULT_SCHEDULER_STRATEGY, fellBack: true };
  if (SCHEDULER_STRATEGIES.includes(text)) {
    return { strategy: text, fellBack: false };
  }
  const mapped = STRATEGY_ALIASES[text] ?? STRATEGY_ALIASES[text.toLowerCase()];
  if (mapped) return { strategy: mapped, fellBack: false };
  return { strategy: DEFAULT_SCHEDULER_STRATEGY, fellBack: true };
}
var MILLIS_THRESHOLD = 1e11;
function normalizeExpiresSeconds(value) {
  if (typeof value === "number" && Number.isFinite(value)) {
    if (value <= 0) return null;
    return value >= MILLIS_THRESHOLD ? value / 1e3 : value;
  }
  if (typeof value === "string" && value.trim()) {
    const num = Number(value);
    if (Number.isFinite(num) && num > 0) {
      return num >= MILLIS_THRESHOLD ? num / 1e3 : num;
    }
  }
  return null;
}
var DEFAULT_PRIORITY = 3;
var SCHEDULER_PROFILE_PEAK = "lwf";
var SCHEDULER_PROFILE_VALLEY = "lwg";
var WEEKDAYS_WORKDAYS = [1, 2, 3, 4, 5];
var WEEKDAYS_WEEKEND = [6, 7];
var DEFAULT_SCHEDULER_WINDOW_PROFILES = [
  {
    id: SCHEDULER_PROFILE_PEAK,
    name: "梁文峰",
    segments: [
      {
        weekdays: [...WEEKDAYS_WORKDAYS],
        times: [
          ["09:00", "12:00"],
          ["14:00", "18:00"]
        ]
      }
    ]
  },
  {
    id: SCHEDULER_PROFILE_VALLEY,
    name: "梁文谷",
    segments: [
      {
        weekdays: [...WEEKDAYS_WORKDAYS],
        times: [
          ["00:00", "09:00"],
          ["12:00", "14:00"],
          ["18:00", "24:00"]
        ]
      },
      {
        weekdays: [...WEEKDAYS_WEEKEND],
        // 周末全天:显式 00:00-24:00,便于在 UI 里看见「不是漏配」。
        times: [["00:00", "24:00"]]
      }
    ]
  }
];
var COMPONENT_DEFAULTS = {
  "subagentLimit.enabled": "true",
  "subagentLimit.defaultLimit": "4",
  "subagentLimit.limits": "[]",
  "subagentLimit.countMainAgent": "true",
  "compaction.enabled": "true",
  "compaction.logicalModel": "",
  "compaction.promptMode": "default",
  "compaction.tiers": "[]"
};
var COMPONENT_KEYS = Object.keys(COMPONENT_DEFAULTS);
var systemWallClock = () => Date.now() / 1e3;

// core/scheduler/engine-constants.ts
var STRATEGIES = [
  "due-first",
  "random",
  "ordered-fallback",
  "least-busy",
  "balanced",
  // fast-due-first:用户 2026-12-10 定案 —— 不要最快,只要 TTFT 在阈值内。
  // 一层内策略:跨层 due-first 逻辑一字不改,只在同层内按历史 TTFT 分级重排。
  "fast-due-first"
];
var ORDER_STRATEGIES = /* @__PURE__ */ new Set([
  "ordered-fallback"
]);
var DEFAULT_STRATEGY = "due-first";
var CACHEABLE_STRATEGIES = /* @__PURE__ */ new Set([
  "due-first",
  "ordered-fallback",
  "least-busy",
  "balanced"
]);
var LOAD_AWARE_STRATEGIES = /* @__PURE__ */ new Set([
  "least-busy",
  "balanced"
]);
var DEFAULT_TTL_SECONDS = 300;
var QUOTA_REFRESH_PROVIDERS = ["trae", "workbuddy"];
var FREE_TIER = 1;
var GRANT_TIER = 2;
var CONSUME_TIER = 3;
var DEGRADED_TIER = 4;
var TIER_NAMES = {
  1: "T1 免费档",
  2: "T2 赠送额度",
  3: "T3 消耗档",
  4: "T4 高峰期降级(排末)"
};
var GRANT_TIERS = [];
var FREE_TIER_ENTRIES = [];
var FREE_MODEL_PREFIXES = FREE_TIER_ENTRIES.map(
  (e) => `${e.provider}/${e.model}`
);
var STRING_SETTING_DEFAULTS = {
  "fast.ttft_off_at": "01:00",
  "fast.ttft_on_at": "06:00"
};
var CONFIG_TTL_SECONDS = 5;
var TRANSIENT_KINDS = /* @__PURE__ */ new Set([
  "timeout",
  "connection"
]);
var SPORADIC_STATUS_GRACE = /* @__PURE__ */ new Map([
  ["codearts", /* @__PURE__ */ new Set([502])]
]);
function isSporadicGraceStatus(provider, status) {
  if (!provider) return false;
  const set = SPORADIC_STATUS_GRACE.get(provider.trim().toLowerCase());
  return set !== void 0 && set.has(status);
}
var CONFIG_DEFAULT_RULES = [];
var CONFIG_DEFAULT_COOLDOWN_OVERRIDES = {};
var CONFIG_DEFAULTS_JSON = JSON.stringify({ rules: CONFIG_DEFAULT_RULES });
var COOLDOWN_DEFAULTS_JSON = JSON.stringify(CONFIG_DEFAULT_COOLDOWN_OVERRIDES);
var SETTING_WINDOW_PROFILES = "scheduler.window_profiles";
var WINDOW_PROFILES_DEFAULTS_JSON = JSON.stringify(DEFAULT_SCHEDULER_WINDOW_PROFILES);
var RULES_PRIORITY_KEYS = [1, 2, 3, 4, 0];

// core/scheduler/engine-utils.ts
import { performance } from "node:perf_hooks";
function rulesKeyOf(priority) {
  return `scheduler.rules_p${priority}`;
}
function rulesDefaultsJson(priority) {
  const rules = CONFIG_DEFAULT_RULES.filter((r) => (r.priority ?? DEFAULT_PRIORITY) === priority).map(({ priority: _p, ...rest }) => rest);
  return JSON.stringify(rules, null, 2);
}
function cooldownDefaultsJson() {
  return COOLDOWN_DEFAULTS_JSON;
}
function windowProfilesDefaultsJson() {
  return WINDOW_PROFILES_DEFAULTS_JSON;
}
function wallNow() {
  return Date.now() / 1e3;
}
function monotonic() {
  return performance.now() / 1e3;
}
function pad2(n) {
  return String(n).padStart(2, "0");
}
function fmtMinute(epoch) {
  const d = new Date(epoch * 1e3);
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())}T${pad2(d.getHours())}:${pad2(d.getMinutes())}`;
}
function formatLocal(epoch) {
  const d = new Date(epoch * 1e3);
  return `${String(d.getFullYear()).padStart(4, "0")}-${pad2(d.getMonth() + 1)}-${pad2(d.getDate())} ${pad2(d.getHours())}:${pad2(d.getMinutes())}:${pad2(d.getSeconds())}`;
}
function isRecord(v) {
  return v !== null && typeof v === "object" && !Array.isArray(v);
}
function toInt(value, fallback) {
  const n = Number(value ?? fallback);
  return Number.isFinite(n) ? Math.trunc(n) : fallback;
}
function round1(x) {
  return Math.round(x * 10) / 10;
}
function hhmm(value) {
  const s = String(value);
  const idx = s.indexOf(":");
  if (idx < 0) throw new Error("invalid hhmm");
  const h = Number(s.slice(0, idx));
  const m = Number(s.slice(idx + 1));
  if (Number.isNaN(h) || Number.isNaN(m)) throw new Error("invalid hhmm");
  return h * 60 + m;
}
function fmtHhmm(minute) {
  const m = Math.max(0, Math.min(1440, minute));
  return `${pad2(Math.floor(m / 60))}:${pad2(m % 60)}`;
}
function expiryEpoch(value) {
  const text = String(value).trim();
  const full = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(text);
  if (full) {
    const d = new Date(
      Number(full[1]),
      Number(full[2]) - 1,
      Number(full[3]),
      Number(full[4]),
      Number(full[5]),
      Number(full[6])
    );
    return d.getTime() / 1e3;
  }
  const day = /^(\d{4})-(\d{2})-(\d{2})$/.exec(text);
  if (day) {
    const d = new Date(Number(day[1]), Number(day[2]) - 1, Number(day[3]), 0, 0, 0);
    return d.getTime() / 1e3;
  }
  return null;
}
function complementSpans(avail) {
  const parsed = [];
  for (const span of avail) {
    let s;
    let e;
    try {
      s = hhmm(span[0]);
      e = hhmm(span[1]);
    } catch {
      continue;
    }
    if (s === e) continue;
    if (s < e) parsed.push([s, e]);
    else {
      parsed.push([s, 1440]);
      parsed.push([0, e]);
    }
  }
  if (parsed.length === 0) return [];
  parsed.sort((a, b) => a[0] - b[0]);
  const merged = [];
  for (const [s, e] of parsed) {
    const last = merged[merged.length - 1];
    if (last && s <= last[1]) last[1] = Math.max(last[1], e);
    else merged.push([s, e]);
  }
  const out = [];
  let cur = 0;
  for (const [s, e] of merged) {
    if (cur < s) out.push([fmtHhmm(cur), fmtHhmm(s)]);
    cur = Math.max(cur, e);
  }
  if (cur < 1440) out.push([fmtHhmm(cur), fmtHhmm(1440)]);
  return out;
}
function isBlackout(windows, now) {
  if (!windows || windows.length === 0) return false;
  const d = new Date(now * 1e3);
  const weekday = d.getDay() === 0 ? 7 : d.getDay();
  const minute = d.getHours() * 60 + d.getMinutes();
  for (const win of windows) {
    if (!win || typeof win !== "object") continue;
    const days = win.weekdays;
    if (days && days.length > 0 && !days.includes(weekday)) continue;
    for (const span of win.times ?? []) {
      let start;
      let end;
      try {
        start = hhmm(span[0]);
        end = hhmm(span[1]);
      } catch {
        continue;
      }
      if (start <= end) {
        if (start <= minute && minute < end) return true;
      } else if (minute >= start || minute < end) {
        return true;
      }
    }
  }
  return false;
}
function stableBy(keys) {
  const decorated = keys.map((k, i) => [...k, i]);
  decorated.sort(tupleCompare);
  return decorated.map((row) => row[row.length - 1]);
}
function tupleCompare(a, b) {
  const n = Math.min(a.length, b.length);
  for (let i = 0; i < n; i++) {
    if (a[i] < b[i]) return -1;
    if (a[i] > b[i]) return 1;
  }
  return a.length - b.length;
}
function key(provider, model) {
  return `${provider}/${model}`;
}
function splitModelId(mid) {
  const idx = mid.indexOf("/");
  if (idx < 0) return null;
  const p = mid.slice(0, idx);
  const m = mid.slice(idx + 1);
  if (!p || !m) return null;
  return [p, m];
}
function memberPair(member) {
  if (!isRecord(member)) return null;
  const provider = member.provider ?? member.provider_id;
  const model = member.model ?? member.upstream_id;
  if (provider && model) return [String(provider), String(model)];
  return splitModelId(String(member.real_model_id ?? ""));
}
function rowMember(row) {
  const pair = memberPair(row.member);
  if (pair) return pair;
  const endpoint = isRecord(row.endpoint) ? row.endpoint : null;
  const pair2 = memberPair(endpoint);
  if (pair2) return pair2;
  return splitModelId(String(row.real_model_id ?? ""));
}
function quotaKey(row, pair) {
  const endpoint = isRecord(row.endpoint) ? row.endpoint : {};
  const cred = endpoint.credential_key;
  if (Array.isArray(cred) && cred.length >= 2) {
    return key(cred[0] ? String(cred[0]) : pair[0], String(cred[1] ?? ""));
  }
  if (typeof cred === "string" && cred !== "") {
    return cred;
  }
  const username = endpoint.username ?? endpoint.account_id;
  if (username) return key(pair[0], String(username));
  return null;
}
var LEGACY_STRATEGY = [
  ["最先到期 due first", "due-first"],
  ["最先到期", "due-first"],
  ["due first", "due-first"],
  ["random", "random"],
  ["简单打散", "random"],
  ["simple-shuffle", "random"],
  ["用量平衡", "least-busy"],
  ["usage-balanced", "least-busy"],
  ["usage-based-routing-v2", "least-busy"],
  ["usage-based-routing", "least-busy"],
  ["按序降级链", "ordered-fallback"],
  ["ordered-fallback", "ordered-fallback"],
  ["最少在途", "least-busy"],
  ["least-busy", "least-busy"],
  ["平均使用", "balanced"],
  ["balanced", "balanced"]
];
var STRATEGY_HINTS = [
  ["least-busy", "least-busy"],
  ["busy", "least-busy"],
  ["在途", "least-busy"],
  ["ordered", "ordered-fallback"],
  ["fallback", "ordered-fallback"],
  ["按序", "ordered-fallback"],
  ["usage", "least-busy"],
  ["用量", "least-busy"],
  ["平均", "balanced"],
  ["shuffle", "random"],
  ["random", "random"],
  ["随机", "random"],
  ["due", "due-first"],
  ["到期", "due-first"]
];
function normalizeStrategy2(raw) {
  if (!raw) return DEFAULT_STRATEGY;
  const value = String(raw).trim();
  if (value === "") return DEFAULT_STRATEGY;
  if (STRATEGIES.includes(value)) return value;
  const lowered = value.toLowerCase();
  for (const [legacy, machine] of LEGACY_STRATEGY) {
    if (lowered === legacy) return machine;
  }
  for (const [hint, machine] of STRATEGY_HINTS) {
    if (lowered.includes(hint)) return machine;
  }
  return DEFAULT_STRATEGY;
}
function isGrantTier(provider, model) {
  return GRANT_TIERS.some(([p, m]) => p === provider && m === model);
}
function numSettingOf(repo, key3, def) {
  const raw = repo.getSetting(key3);
  if (raw === null || raw === void 0) return def;
  const v = Number.parseFloat(String(raw));
  return Number.isFinite(v) ? v : def;
}
function stringSettingOf(repo, key3) {
  const raw = repo.getSetting(key3);
  return raw === null || raw === void 0 ? STRING_SETTING_DEFAULTS[key3] ?? "" : raw;
}
function parseClockHHMM(raw) {
  const m = /^(\d{1,2}):(\d{2})$/.exec(String(raw ?? "").trim());
  if (!m) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  return hour >= 0 && hour <= 23 && minute >= 0 && minute <= 59 ? { hour, minute } : null;
}
function inClockWindow(now, startRaw, endRaw) {
  const s = parseClockHHMM(startRaw);
  const e = parseClockHHMM(endRaw);
  const label = `${String(startRaw).trim()}-${String(endRaw).trim()}`;
  if (!s || !e) return { active: false, valid: false, label };
  const cur = now.getHours() * 60 + now.getMinutes();
  const from = s.hour * 60 + s.minute;
  const to = e.hour * 60 + e.minute;
  if (from === to) return { active: false, valid: false, label };
  const active = from < to ? cur >= from && cur < to : cur >= from || cur < to;
  return { active, valid: true, label };
}
function msToNextClockBoundary(now, startRaw, endRaw) {
  const s = parseClockHHMM(startRaw);
  const e = parseClockHHMM(endRaw);
  if (!s || !e || s.hour * 60 + s.minute === e.hour * 60 + e.minute) return Infinity;
  const cur = now.getHours() * 60 + now.getMinutes() + now.getSeconds() / 60;
  const candidates = [s, e].map((x) => (x.hour * 60 + x.minute - cur + 1440) % 1440);
  return Math.min(...candidates) * 6e4;
}
function jsonSetting(raw, defaultJson) {
  if (raw === null || raw === void 0 || raw.trim() === "") {
    return JSON.parse(defaultJson);
  }
  try {
    return JSON.parse(raw);
  } catch {
    return JSON.parse(defaultJson);
  }
}
function validSpans(spans) {
  if (!Array.isArray(spans) || spans.length === 0) return false;
  for (const span of spans) {
    if (!Array.isArray(span) || span.length !== 2) return false;
    try {
      hhmm(span[0]);
      hhmm(span[1]);
    } catch {
      return false;
    }
  }
  return true;
}
function validRules(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    if (typeof entry.provider !== "string" || entry.provider.trim() === "") continue;
    const rule = { provider: entry.provider.trim() };
    if (entry.model !== void 0 && entry.model !== null) {
      if (typeof entry.model === "string" && entry.model.trim() !== "") rule.model = entry.model.trim();
    }
    if (entry.expires_at !== void 0 && entry.expires_at !== null) {
      if (typeof entry.expires_at === "string" && expiryEpoch(entry.expires_at) !== null) {
        rule.expires_at = entry.expires_at;
      }
    }
    const winSrc = isRecord(entry.window) ? entry.window : entry;
    const window = {};
    const timesRaw = winSrc.times;
    if (timesRaw !== void 0 && timesRaw !== null && validSpans(timesRaw)) {
      window.times = timesRaw;
    }
    const wdRaw = winSrc.weekdays;
    if (Array.isArray(wdRaw) && wdRaw.length > 0 && wdRaw.every((w) => typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= 7)) {
      window.weekdays = wdRaw;
    }
    const profRaw = winSrc.profile;
    if (typeof profRaw === "string" && profRaw.trim() !== "") {
      rule.window = { profile: profRaw.trim() };
    } else if (window.times !== void 0 || window.weekdays !== void 0) {
      rule.window = window;
    }
    if (entry.priority !== void 0 && entry.priority !== null) {
      if (typeof entry.priority === "number" && Number.isInteger(entry.priority) && entry.priority >= 0) {
        rule.priority = entry.priority;
      }
    }
    out.push(rule);
  }
  return out;
}
function validWindowProfiles(raw) {
  if (!Array.isArray(raw)) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const entry of raw) {
    if (!isRecord(entry)) continue;
    const id = typeof entry.id === "string" ? entry.id.trim() : "";
    if (id === "" || seen.has(id)) continue;
    const prof = {
      id,
      name: typeof entry.name === "string" && entry.name.trim() !== "" ? entry.name.trim() : id,
      segments: []
    };
    const rawSegs = Array.isArray(entry.segments) ? entry.segments : [{ weekdays: entry.weekdays, times: entry.times }];
    for (const seg of rawSegs) {
      if (!isRecord(seg)) continue;
      const item = {};
      const timesRaw = seg.times;
      if (timesRaw !== void 0 && timesRaw !== null && validSpans(timesRaw)) {
        item.times = timesRaw;
      }
      const wdRaw = seg.weekdays;
      if (Array.isArray(wdRaw) && wdRaw.length > 0 && wdRaw.every((w) => typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= 7)) {
        item.weekdays = wdRaw;
      }
      if (Object.keys(item).length > 0) prof.segments.push(item);
    }
    seen.add(id);
    out.push(prof);
  }
  return out;
}
function windowProfilesMap(repo) {
  const map = /* @__PURE__ */ new Map();
  const fallback = validWindowProfiles(JSON.parse(WINDOW_PROFILES_DEFAULTS_JSON));
  let rows = fallback;
  try {
    const raw = repo.getSetting(SETTING_WINDOW_PROFILES);
    if (raw !== null && raw !== void 0 && raw.trim() !== "") {
      const parsed = JSON.parse(raw);
      const got = validWindowProfiles(parsed);
      if (Array.isArray(parsed)) rows = got;
    }
  } catch {
    rows = fallback;
  }
  for (const p of rows) map.set(p.id, p);
  return map;
}
function legacySectionsToRules(legacy) {
  const out = [];
  const free = legacy.free_models;
  if (Array.isArray(free)) {
    for (const e of free) {
      if (!isRecord(e)) continue;
      const { provider, model } = e;
      if (typeof provider !== "string" || provider === "" || typeof model !== "string" || model === "") {
        continue;
      }
      const item = { provider, model, priority: 1 };
      const exp = e.expires_at;
      if (typeof exp === "string" && expiryEpoch(exp) !== null) item.expires_at = exp;
      out.push(item);
      const win = e.window;
      if (Array.isArray(win) && validSpans(win)) {
        const spans = complementSpans(win);
        if (spans.length > 0) {
          out.push({ provider, model, window: { times: spans }, priority: 0 });
        }
      }
    }
  }
  const credit = legacy.credit_expiry;
  if (isRecord(credit)) {
    for (const [k, v] of Object.entries(credit)) {
      if (typeof v === "string" && expiryEpoch(v) !== null) {
        out.push({ provider: k, expires_at: v, priority: 2 });
      }
    }
  }
  const windows = legacy.time_windows;
  if (Array.isArray(windows)) {
    for (const r of windows) {
      if (!isRecord(r)) continue;
      const { provider, model } = r;
      if (typeof provider !== "string" || provider === "" || typeof model !== "string" || model === "") {
        continue;
      }
      const times = r.times ?? r.window;
      if (!validSpans(times)) continue;
      const item = {
        provider,
        model,
        window: { times },
        priority: r.mode === "degrade" ? 4 : 0
      };
      const wd = r.weekdays;
      if (Array.isArray(wd) && wd.length > 0 && wd.every((w) => typeof w === "number" && Number.isInteger(w) && w >= 1 && w <= 7)) {
        item.window.weekdays = wd;
      }
      out.push(item);
    }
  }
  return out;
}
function endpointIdOf(provider, model, username) {
  return `${provider}/${model}@${provider}/${username}`;
}
function credentialKeyOf(data, provider) {
  const cred = data.credential_key;
  if (Array.isArray(cred) && cred.length >= 2) {
    return [cred[0] ? String(cred[0]) : provider, cred[1] != null ? String(cred[1]) : ""];
  }
  if (typeof cred === "string" && cred !== "") {
    const idx = cred.indexOf("/");
    if (idx >= 0) {
      const head = cred.slice(0, idx);
      const tail = cred.slice(idx + 1);
      return [head || provider, tail];
    }
    return [provider, cred];
  }
  const username = data.username ?? data.account_id;
  if (username) return [provider, String(username)];
  return [provider, ""];
}

// core/config/expensive-models.ts
var EXPENSIVE_MODEL_GATES = {
  "sensenova/glm-5.3": { minW5Ratio: 0.1, minW7Ratio: 0.15 },
  "sensenova/kimi-k3": { minW5Ratio: 0.1, minW7Ratio: 0.15 }
};
function expensiveModelGateOf(provider, model) {
  return EXPENSIVE_MODEL_GATES[`${provider}/${model}`] ?? null;
}
function isQuotaShortFor(gate, ratios) {
  if (typeof ratios.w5 === "number" && ratios.w5 < gate.minW5Ratio) return true;
  if (typeof ratios.w7 === "number" && ratios.w7 < gate.minW7Ratio) return true;
  return false;
}

// core/request-log/tps.ts
var TPS_MIN_GEN_MS = 50;
var TPS_MIN_GEN_RATIO = 0.05;
var TPS_NORMAL_MAX = 512;
function round12(n) {
  return Math.round(n * 10) / 10;
}
function tpsOf(input) {
  const ct = input.completionTokens;
  const latencyMs = input.latencyMs;
  if (!Number.isFinite(ct) || ct <= 0) return { tps: null, endToEnd: false };
  if (!Number.isFinite(latencyMs) || latencyMs <= 0) return { tps: null, endToEnd: false };
  const ttftMs = input.ttftMs !== null && Number.isFinite(input.ttftMs) && input.ttftMs > 0 ? Math.min(input.ttftMs, latencyMs) : null;
  const genMs = ttftMs !== null ? latencyMs - ttftMs : 0;
  const minGenMs = Math.max(TPS_MIN_GEN_MS, latencyMs * TPS_MIN_GEN_RATIO);
  if (genMs >= minGenMs) {
    const genTps = ct / (genMs / 1e3);
    if (genTps <= TPS_NORMAL_MAX) {
      return { tps: round12(genTps), endToEnd: false };
    }
  }
  const endToEndTps = ct / (latencyMs / 1e3);
  if (endToEndTps > TPS_NORMAL_MAX) {
    return { tps: null, endToEnd: false };
  }
  return { tps: round12(endToEndTps), endToEnd: true };
}
function computeTps(input) {
  return tpsOf(input).tps;
}

// core/scheduler/engine-health.ts
var EndpointHealth = class _EndpointHealth {
  fails = 0;
  cooldownUntil = 0;
  lastError = "";
  updatedAt = 0;
  lastKind = "";
  lastStatus = 0;
  /** 从快照数据重建(Endpoint ctor 注入 health 用)。 */
  static fromData(data) {
    const h = new _EndpointHealth();
    h.fails = data.fails;
    h.cooldownUntil = data.cooldownUntil;
    h.lastError = data.lastError;
    h.updatedAt = data.updatedAt;
    h.lastKind = data.lastKind;
    h.lastStatus = data.lastStatus;
    return h;
  }
  inCooldown(now) {
    if (this.cooldownUntil <= 0) return false;
    return this.cooldownUntil > (now ?? wallNow());
  }
  noteSuccess(now) {
    const t = now ?? wallNow();
    this.fails = 0;
    this.cooldownUntil = 0;
    this.lastError = "";
    this.lastKind = "";
    this.lastStatus = 0;
    this.updatedAt = t;
  }
  /**
   * 记失败:until 给 → cooldown_until 精确等于 until(绝对);kind 属瞬时
   * (timeout/connection) → 不熔断;否则 cooldown_until = now + floor(无策略 = 0)。
   */
  noteFailure(opts) {
    const t = opts.now ?? wallNow();
    const wasClean = this.fails === 0;
    this.fails += 1;
    this.lastError = (opts.error ?? "").slice(0, 200);
    this.lastKind = opts.kind ?? "";
    this.lastStatus = Math.trunc(opts.status ?? 0);
    this.updatedAt = t;
    if (opts.until !== void 0 && opts.until !== null) {
      this.cooldownUntil = opts.until;
      return;
    }
    if (TRANSIENT_KINDS.has(this.lastKind)) return;
    if (wasClean && isSporadicGraceStatus(opts.provider, this.lastStatus)) return;
    this.cooldownUntil = t + (opts.policy ? opts.policy.cooldownFloorS : 0);
  }
  toData() {
    return {
      fails: this.fails,
      cooldownUntil: this.cooldownUntil,
      lastError: this.lastError,
      updatedAt: this.updatedAt,
      lastKind: this.lastKind,
      lastStatus: this.lastStatus
    };
  }
};

// core/scheduler/engine-models.ts
var Endpoint = class _Endpoint {
  endpointId;
  provider;
  model;
  credentialKey;
  protocol;
  baseUrl;
  region;
  concurrency;
  supportsVision;
  maxInputTokens;
  maxOutputTokens;
  cooldownUntil;
  health;
  constructor(data) {
    this.endpointId = data.endpointId;
    this.provider = data.provider;
    this.model = data.model;
    this.credentialKey = data.credentialKey;
    this.protocol = data.protocol;
    this.baseUrl = data.baseUrl;
    this.region = data.region;
    this.concurrency = data.concurrency;
    this.supportsVision = data.supportsVision;
    this.maxInputTokens = data.maxInputTokens;
    this.maxOutputTokens = data.maxOutputTokens;
    this.cooldownUntil = data.cooldownUntil;
    this.health = data.health ? EndpointHealth.fromData(data.health) : null;
  }
  static fromData(data) {
    const provider = String(data.provider ?? data.provider_id ?? "");
    const model = String(data.model ?? data.upstream_id ?? "");
    const credential = credentialKeyOf(data, provider);
    const endpointId = data.endpoint_id ? String(data.endpoint_id) : endpointIdOf(provider, model, credential[1]);
    return new _Endpoint({
      endpointId,
      provider,
      model,
      credentialKey: credential,
      protocol: String(data.protocol ?? "openai"),
      baseUrl: String(data.base_url ?? ""),
      region: String(data.region ?? ""),
      // ⚠️ 2026-11-08:并发是**每凭据**的;行里没带就按供应商缺省
      // (workbuddy=2,其余 1),不要在这里写死 1。
      concurrency: toInt(data.concurrency, defaultConcurrencyOf(provider)),
      supportsVision: Boolean(data.supports_vision),
      maxInputTokens: toInt(data.max_input_tokens, 0),
      maxOutputTokens: toInt(data.max_output_tokens, 0),
      cooldownUntil: Number(data.cooldown_until ?? 0) || 0,
      health: null
    });
  }
  get realModelKey() {
    return key(this.provider, this.model);
  }
  get username() {
    return this.credentialKey[1];
  }
  withHealth(health) {
    return new _Endpoint({ ...this.toData(), health });
  }
  inCooldown(now) {
    const t = now ?? wallNow();
    if (this.health) return this.health.inCooldown(t);
    if (this.cooldownUntil <= 0) return false;
    return this.cooldownUntil > t;
  }
  toData() {
    return {
      endpointId: this.endpointId,
      provider: this.provider,
      model: this.model,
      credentialKey: this.credentialKey,
      protocol: this.protocol,
      baseUrl: this.baseUrl,
      region: this.region,
      concurrency: this.concurrency,
      supportsVision: this.supportsVision,
      maxInputTokens: this.maxInputTokens,
      maxOutputTokens: this.maxOutputTokens,
      cooldownUntil: this.cooldownUntil,
      health: this.health ? this.health.toData() : null
    };
  }
};
var ChainItem = class _ChainItem {
  endpoint;
  priority;
  blackout;
  strategy;
  /** 命中降级规则(P4 / 时段 degrade):选路器可据此少用它。 */
  degraded;
  /** 直连条目(m02240):commit 走抢占式 acquireDirect。 */
  direct;
  constructor(data) {
    this.endpoint = new Endpoint(data.endpoint);
    this.priority = data.priority;
    this.blackout = data.blackout;
    this.strategy = data.strategy;
    this.degraded = data.degraded ?? false;
    this.direct = data.direct ?? false;
  }
  static fromData(data) {
    const endpointData = data.endpoint && typeof data.endpoint === "object" ? data.endpoint : {};
    const priorityRaw = data.priority == null ? 0 : Number(data.priority);
    const priority = Number.isFinite(priorityRaw) ? Math.trunc(priorityRaw) : 0;
    const blackout = data.blackout;
    return new _ChainItem({
      endpoint: Endpoint.fromData(endpointData),
      priority,
      blackout: blackout ?? null,
      strategy: data.strategy ? String(data.strategy) : "",
      degraded: data.degraded === true,
      direct: data.direct === true
    });
  }
};

// core/scheduler/sticky.ts
var STICKY_NO_SWITCH_PROVIDERS = /* @__PURE__ */ new Set(["sensenova"]);
function isStickyNoSwitchProvider(provider) {
  if (typeof provider !== "string" || provider === "") return false;
  return STICKY_NO_SWITCH_PROVIDERS.has(provider.toLowerCase());
}

// core/scheduler/engine.ts
function sortReason(m) {
  if (m.reason) return m.reason;
  if (m.free) return "免费档(名单序)";
  return m.expiresAt ? "积分到期" : "积分到期未知(排末)";
}
var DEGRADED_REASON = "命中降级规则(P4 或时段),降至最末";
var Scheduler = class {
  ttl;
  repo;
  lastPlan = {};
  _cache = /* @__PURE__ */ new Map();
  _quotas = {};
  _quotasAt = 0;
  _rng;
  _quotaRefresher = null;
  _refreshAt = 0;
  _refreshTriggers = 0;
  _cfgCache = null;
  _cfgAt = 0;
  _now;
  /** TTFT 分级手动覆盖(纯内存,不落库);{ value, untilMs }。 */
  _ttftOffManual = null;
  /** 可注入时钟(测试手动边界失效用);缺省 Date。 */
  _clockDate;
  constructor(repo, opts = {}) {
    this.repo = repo;
    this.ttl = opts.ttlSeconds ?? DEFAULT_TTL_SECONDS;
    this._now = opts.now ?? (() => Date.now() / 1e3);
    this._clockDate = opts.clockDate ?? (() => /* @__PURE__ */ new Date());
    this._rng = opts.seed !== void 0 ? new SeededRng(opts.seed) : MathRng;
    this._seedConfigSettings();
    this._seedRetrySettings();
    this._seedMiscSettings();
  }
  now() {
    return this._now();
  }
  /**
   * 手动覆盖 TTFT 分级(总览页开关;纯内存,不落库、不持久化)。
   * null=取消手动、回到自动;手动值只在下一个时段边界前有效,过边界自动失效。
   */
  setTtftOffManual(value) {
    if (value === null) {
      this._ttftOffManual = null;
      return;
    }
    const now = this._clockDate();
    const offAt = stringSettingOf(this.repo, "fast.ttft_off_at");
    const onAt = stringSettingOf(this.repo, "fast.ttft_on_at");
    const untilMs = now.getTime() + msToNextClockBoundary(now, offAt, onAt);
    this._ttftOffManual = { value, untilMs };
  }
  /** 面板显示用:当前分级关闭态 + 来源(手动优先,其次自动窗口)。 */
  ttftOffState() {
    const now = this._clockDate();
    const offAt = stringSettingOf(this.repo, "fast.ttft_off_at");
    const onAt = stringSettingOf(this.repo, "fast.ttft_on_at");
    const auto = inClockWindow(now, offAt, onAt);
    const manual = this._ttftOffManual;
    if (manual !== null) {
      if (now.getTime() < manual.untilMs) {
        return { effective_off: manual.value, source: "manual" };
      }
      this._ttftOffManual = null;
    }
    return {
      effective_off: auto.valid && auto.active,
      source: auto.valid && auto.active ? "auto_off_window" : "auto_day"
    };
  }
  // ------------------------------------------------------------- 播种
  _seedConfigSettings() {
    if (this.repo.getSetting(SETTING_WINDOW_PROFILES) === null) {
      this.repo.setSetting(SETTING_WINDOW_PROFILES, WINDOW_PROFILES_DEFAULTS_JSON);
    }
    const anyKey = RULES_PRIORITY_KEYS.some((p) => this.repo.getSetting(rulesKeyOf(p)) !== null);
    if (anyKey) {
      if (this.repo.getSetting("scheduler.cooldown_overrides") === null) {
        this.repo.setSetting("scheduler.cooldown_overrides", JSON.stringify(CONFIG_DEFAULT_COOLDOWN_OVERRIDES));
      }
      return;
    }
    const legacyRaw = this.repo.getSetting("scheduler.rules");
    if (legacyRaw !== null && legacyRaw !== void 0 && legacyRaw.trim() !== "") {
      let parsed;
      try {
        parsed = JSON.parse(legacyRaw);
      } catch {
        parsed = null;
      }
      const cfgObj = isRecord(parsed) ? parsed : {};
      let legacyRules = [];
      if ("rules" in cfgObj) legacyRules = validRules(cfgObj.rules);
      else legacyRules = legacySectionsToRules(cfgObj);
      this._seedRulesByPriority(legacyRules);
    } else {
      let rows = {};
      try {
        rows = this.repo.settings();
      } catch {
        rows = {};
      }
      const legacy = {};
      for (const [key3, field] of [
        ["free.models", "free_models"],
        ["credit.expiry", "credit_expiry"],
        ["time.windows", "time_windows"]
      ]) {
        const raw = rows[key3];
        if (raw === null || raw === void 0) continue;
        try {
          legacy[field] = JSON.parse(String(raw));
        } catch {
        }
      }
      if (Object.keys(legacy).length > 0) {
        this._seedRulesByPriority(legacySectionsToRules(legacy));
      } else {
        this._seedRulesByPriority(CONFIG_DEFAULT_RULES);
      }
    }
    if (this.repo.getSetting("scheduler.cooldown_overrides") === null) {
      this.repo.setSetting("scheduler.cooldown_overrides", JSON.stringify(CONFIG_DEFAULT_COOLDOWN_OVERRIDES));
    }
  }
  /** 把一份扁平 rules 按 priority 分组写进 5 个档位键(元素剥掉 priority,键名即档位)。 */
  _seedRulesByPriority(rules) {
    const byPriority = /* @__PURE__ */ new Map();
    for (const r of rules) {
      const p = typeof r.priority === "number" ? r.priority : DEFAULT_PRIORITY;
      if (!byPriority.has(p)) byPriority.set(p, []);
      const { priority: _drop, ...rest } = r;
      byPriority.get(p).push(rest);
    }
    for (const p of RULES_PRIORITY_KEYS) {
      this.repo.setSetting(rulesKeyOf(p), JSON.stringify(byPriority.get(p) ?? []));
    }
  }
  _seedRetrySettings() {
    try {
      seedRetrySettings(this.repo);
    } catch {
    }
  }
  _seedMiscSettings() {
    for (const [k, v] of [
      ["ui.recent_limit", "50"],
      ["abstract.timeout_s", "25"]
    ]) {
      if (this.repo.getSetting(k) === null || this.repo.getSetting(k) === void 0) {
        try {
          this.repo.setSetting(k, v);
        } catch {
        }
      }
    }
  }
  // ------------------------------------------------------------- 配置
  _config() {
    const now = this._now();
    if (this._cfgCache !== null && now - this._cfgAt < CONFIG_TTL_SECONDS) {
      return this._cfgCache;
    }
    const cfg = this._readConfig();
    this._cfgCache = cfg;
    this._cfgAt = now;
    return cfg;
  }
  _readConfig() {
    let rules = this._readRulesFromKeys();
    if (rules === null) {
      const raw = jsonSetting(this.repo.getSetting("scheduler.rules"), CONFIG_DEFAULTS_JSON);
      const cfgObj = isRecord(raw) ? raw : JSON.parse(CONFIG_DEFAULTS_JSON);
      rules = "rules" in cfgObj ? validRules(cfgObj.rules) : legacySectionsToRules(cfgObj);
    }
    const freeModels = [];
    const creditExpiry = {};
    const creditExpiryByModel = {};
    const timeWindows = [];
    const staticRules = [];
    const profiles = windowProfilesMap(this.repo);
    const resolveWindows = (w) => {
      if (w === void 0) return [];
      const id = w.profile;
      if (id === void 0) return [w];
      const prof = profiles.get(id);
      if (prof === void 0) {
        return [];
      }
      const out = [];
      for (const seg of prof.segments) {
        const item = {};
        if (seg.weekdays !== void 0) item.weekdays = [...seg.weekdays];
        if (seg.times !== void 0) item.times = [...seg.times];
        if (Object.keys(item).length > 0) out.push(item);
      }
      return out;
    };
    for (const rule of rules) {
      const provider = rule.provider;
      const model = rule.model;
      const priority = rule.priority;
      const windows = resolveWindows(rule.window);
      if (windows.length > 0 && windows.some((x) => x.times !== void 0)) {
        for (const win of windows) {
          if (win.times === void 0) continue;
          timeWindows.push({
            logical: "*",
            provider,
            model: model ?? "",
            times: win.times,
            // 2026-10-24:五个档位键都允许时段规则。
            // 语义按档位分:priority 0 = 时段内**禁用**(整条从链里剔除),
            // 其余档位(1/2/3/4)= 时段内**降级**(仍在链里,排到链末)。
            mode: priority === 0 ? "exclude" : "degrade",
            priority: typeof priority === "number" ? priority : 0,
            weekdays: win.weekdays
          });
        }
        if (priority === 1) {
          freeModels.push({ provider, model: model ?? "*", expiresAt: rule.expires_at ?? null });
        }
        if (rule.expires_at !== void 0) {
          if (model) creditExpiryByModel[`${provider}/${model}`] = rule.expires_at;
          else creditExpiry[provider] = rule.expires_at;
        }
        continue;
      }
      if (priority === 1) {
        freeModels.push({ provider, model: model ?? "*", expiresAt: rule.expires_at ?? null });
        continue;
      }
      if (rule.expires_at !== void 0) {
        if (model) creditExpiryByModel[`${provider}/${model}`] = rule.expires_at;
        else creditExpiry[provider] = rule.expires_at;
        continue;
      }
      if (priority === 0 || priority === 4) {
        const segs = windows.length > 0 ? windows : [void 0];
        for (const seg of segs) {
          const staticRule = {
            provider,
            model: model ?? "",
            mode: priority === 0 ? "exclude" : "degrade"
          };
          if (seg?.weekdays !== void 0) staticRule.weekdays = seg.weekdays;
          staticRules.push(staticRule);
        }
        continue;
      }
    }
    return { rules, freeModels, creditExpiry, creditExpiryByModel, timeWindows, staticRules, windowProfiles: [...profiles.values()] };
  }
  /** 读 5 个档位键合并成扁平 rules(键名即档位,注入 priority);5 键全空 → null。 */
  _readRulesFromKeys() {
    const out = [];
    let any = false;
    for (const p of RULES_PRIORITY_KEYS) {
      const raw = this.repo.getSetting(rulesKeyOf(p));
      if (raw === null || raw === void 0 || raw.trim() === "") continue;
      any = true;
      let parsed;
      try {
        parsed = JSON.parse(raw);
      } catch {
        continue;
      }
      if (!Array.isArray(parsed)) continue;
      for (const r of validRules(parsed)) {
        out.push({ ...r, priority: p });
      }
    }
    return any ? out : null;
  }
  _freeEntries() {
    return this._config().freeModels;
  }
  /**
   * 免费档命中判定(2026-12-03 task-65 起支持通配)。
   *
   * `realModelId` 形如 "provider/model"。条目 `model === "*"` 表示该 provider
   * 全部模型(用户 m19385 定案:P1 只填 provider = 该 provider 全部模型进 P1)。
   * 拆分按**第一个** "/" —— 与 `key()` 的拼接口径一致(provider 名含 "/" 的
   * 既有假设同 creditExpiryByModel 的键形态)。
   */
  _freeEntryOf(realModelId) {
    const slash = realModelId.indexOf("/");
    const provider = slash === -1 ? realModelId : realModelId.slice(0, slash);
    const model = slash === -1 ? "" : realModelId.slice(slash + 1);
    for (const e of this._freeEntries()) {
      if (e.provider !== provider) continue;
      if (e.model === "*" || e.model === model) return e;
    }
    return null;
  }
  _isFreeModel(realModelId, now) {
    const entry = this._freeEntryOf(realModelId);
    if (entry === null) return false;
    if (entry.expiresAt) {
      const epoch = expiryEpoch(entry.expiresAt);
      if (epoch !== null && now >= epoch) return false;
    }
    return true;
  }
  /**
   * 免费档内排序位次(2026-12-03 task-65 改口径,用户 m19385 定案)。
   *
   * 旧口径:返回 `freeModels` 数组下标 = **规则解析序** —— 用户在 P1 卡里
   * 点的顺序,与「成员列表顺序」无关,同名不同序会让人困惑。
   * 新口径:按 `logical_model.members` 的顺序取序号(`_members()` 优先读
   * `logical_model.members`,故即成员列表原序);provider 通配条目覆盖的
   * 多模型也保持成员原序,通配与点名混用时同样以成员序为准。
   *
   * 非免费档 → 返回 entries.length(排在本档末,与旧口径一致)。
   * 免费但不在成员表(理论上不发生,`_order` 只排成员)→ 同样落末位兜底。
   */
  _freeRankOf(members, realModelId) {
    if (this._freeEntryOf(realModelId) === null) return this._freeEntries().length;
    const idx = members.findIndex(([p, m]) => key(p, m) === realModelId);
    return idx === -1 ? this._freeEntries().length : idx;
  }
  _isFreeTier(provider, model, now) {
    return this._isFreeModel(key(provider, model), now);
  }
  _creditExpiry() {
    return this._config().creditExpiry;
  }
  /** (provider/model) 级静态到期 —— 带 model 的 P2 规则(2026-11-21 修)。 */
  _creditExpiryByModel() {
    return this._config().creditExpiryByModel;
  }
  _windowRules() {
    return this._config().timeWindows;
  }
  /** 命中当前时段黑名单的规则(weekdays 过滤 + 时段右开判定)。 */
  _rulesFor(logical, provider, model, now) {
    const out = [];
    for (const rule of this._windowRules()) {
      const rl = rule.logical || "*";
      if (rl !== "*" && rl !== logical) continue;
      if (rule.provider !== provider || rule.model !== model) continue;
      const windows = [{ weekdays: rule.weekdays, times: rule.times }];
      if (isBlackout(windows, now)) out.push(rule);
    }
    return out;
  }
  _degraded(pair, logical, now) {
    if (this._staticRulesFor(pair[0], pair[1], now).some((r) => r.mode === "degrade")) return true;
    return this._rulesFor(logical, pair[0], pair[1], now).some((r) => r.mode === "degrade");
  }
  /**
   * 命中该 provider/model 的静态档位规则(静态 P0 禁用于 chain()、静态 P4 用于降级)。
   *
   * 只带 `weekdays` 的规则按星期过滤;只带 `times` 的规则走 `timeWindows`(不在此表)。
   */
  _staticRulesFor(provider, model, now) {
    const weekday = new Date(now * 1e3).getDay() || 7;
    return this._config().staticRules.filter(
      (r) => r.provider === provider && (r.model === "" || r.model === model) && (r.weekdays === void 0 || r.weekdays.length === 0 || r.weekdays.includes(weekday))
    );
  }
  _strategyOf(logicalName) {
    let raw = null;
    if (typeof this.repo.logicalModelRow === "function") {
      try {
        const row = this.repo.logicalModelRow(logicalName);
        if (row && typeof row === "object") {
          raw = row.strategy ?? null;
        }
      } catch {
      }
    }
    if (!raw) {
      try {
        raw = this.repo.getSetting(`strategy.${logicalName}`);
      } catch {
        raw = null;
      }
    }
    return normalizeStrategy2(raw);
  }
  /** 成员列表:members_of 优先(去重保首次),否则从行派生(先见序)。 */
  _members(logicalName, rows) {
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    if (typeof this.repo.membersOf === "function") {
      const list2 = this.repo.membersOf(logicalName);
      if (list2) {
        for (const member of list2) {
          const pair = memberPair(member);
          if (pair) {
            const k = key(pair[0], pair[1]);
            if (!seen.has(k)) {
              seen.add(k);
              out.push(pair);
            }
          }
        }
      }
    }
    if (out.length > 0) return out;
    const list = rows ?? this.repo.endpointChain(logicalName);
    if (list) {
      for (const row of list) {
        const pair = rowMember(row);
        if (pair) {
          const k = key(pair[0], pair[1]);
          if (!seen.has(k)) {
            seen.add(k);
            out.push(pair);
          }
        }
      }
    }
    return out;
  }
  // ------------------------------------------------------------- 额度
  _quotaMap(now, force) {
    const current = this._quotas;
    const fresh = !force && now - this._quotasAt < this.ttl && current !== null && Object.keys(current).length > 0;
    if (fresh) return current;
    const quotas = this.repo.quotas() ?? {};
    if (Object.keys(quotas).length > 0) {
      this._quotas = { ...quotas };
      this._quotasAt = now;
    } else {
      this._quotas = {};
    }
    return this._quotas;
  }
  _quotaAgeOf(providers, quotas, now) {
    const wanted = new Set(providers);
    let newest = null;
    for (const [qkey, snap] of Object.entries(quotas ?? {})) {
      const head = qkey.split("/")[0];
      if (!wanted.has(head)) continue;
      if (!snap || typeof snap !== "object") continue;
      const at = snap.fetched_at;
      if (typeof at === "number" && at > 0) newest = newest === null ? at : Math.max(newest, at);
    }
    if (newest === null) return null;
    return Math.max(0, now - newest);
  }
  _quotaRefreshProvidersOf(members) {
    const wanted = /* @__PURE__ */ new Set();
    for (const [p] of members) {
      if (QUOTA_REFRESH_PROVIDERS.includes(p)) wanted.add(p);
    }
    return [...wanted].sort();
  }
  /** fire-and-forget:额度太旧且距上次刷新超过 TTL → 触发一次(回调抛异常不升级)。 */
  _maybeRefreshQuotas(members, quotas, now) {
    if (this._quotaRefresher === null) return [];
    const wanted = this._quotaRefreshProvidersOf(members);
    if (wanted.length === 0) return [];
    const age = this._quotaAgeOf(wanted, quotas, now);
    if (age === null) return [];
    if (age < this.ttl || now - this._refreshAt < this.ttl) return [];
    this._refreshAt = now;
    this._refreshTriggers += 1;
    try {
      this._quotaRefresher(wanted);
    } catch {
      return [];
    }
    return wanted;
  }
  setQuotaRefresher(fn) {
    this._quotaRefresher = fn;
    return this;
  }
  /**
   * 该逻辑模型是否值得预取配额:仅 due-first、有 trae/workbuddy 成员、
   * 且快照够旧。⚠️ 不看 _refreshAt(请求路径每份过期快照最多等一次)。
   */
  pendingQuotaRefresh(logicalName, now) {
    const t = now ?? this._now();
    if (this._strategyOf(logicalName) !== "due-first") return [];
    const wanted = this._quotaRefreshProvidersOf(this._members(logicalName));
    if (wanted.length === 0) return [];
    const age = this._quotaAgeOf(wanted, this._quotaMap(t, false), t);
    if (age === null || age < this.ttl) return [];
    return wanted;
  }
  /** 清空记忆化/额度/配置缓存。⚠️ 不清 _refreshAt(否则会每请求触发刷新)。 */
  invalidate() {
    this._cache.clear();
    this._quotas = {};
    this._quotasAt = 0;
    this._cfgCache = null;
    this._cfgAt = 0;
  }
  // ------------------------------------------------------------- 排序
  _expiryOf(row, quotas, pair) {
    const p = pair ?? rowMember(row) ?? ["", ""];
    const qkey = quotaKey(row, p);
    if (qkey) {
      const snapshot = quotas[qkey];
      if (snapshot && typeof snapshot === "object") {
        const exp = snapshot.expires_at;
        if (typeof exp === "number" && exp > 0) return exp;
      }
    }
    if (p[0] !== "") {
      const rollup = quotas[p[0]];
      if (rollup && typeof rollup === "object") {
        const exp = rollup.expires_at;
        if (typeof exp === "number" && exp > 0) return exp;
      }
    }
    if (p[0] !== "" && p[1] !== "") {
      const modelExp = this._creditExpiryByModel()[`${p[0]}/${p[1]}`];
      if (modelExp) {
        const epoch = expiryEpoch(modelExp);
        if (epoch !== null) return epoch;
      }
    }
    const staticExp = this._creditExpiry()[p[0]];
    if (staticExp) {
      const epoch = expiryEpoch(staticExp);
      if (epoch !== null) return epoch;
    }
    const tokenExp = row.endpoint?.credential_expires_at;
    if (typeof tokenExp === "number" && tokenExp > 0) return tokenExp;
    return null;
  }
  /** 每个真实模型取各凭据里**最早**的到期。 */
  _expiryMap(rows, quotas) {
    const out = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const pair = rowMember(row);
      if (!pair) continue;
      const exp = this._expiryOf(row, quotas, pair);
      if (exp === null) continue;
      const mid = key(pair[0], pair[1]);
      const cur = out.get(mid);
      if (cur === void 0 || exp < cur) out.set(mid, exp);
    }
    return out;
  }
  /**
   * 五策略档序:
   *  - ordered-fallback:数组顺序即档链;
   *  - random:每次随机打散(不缓存);
   *  - least-busy / balanced:调度器只出配置序 + 策略标签(真实选择在 Planner);
   *  - due-first:T1 免费(名单序)→ T2 赠送 → T3 消耗(到期升序,未知排末)→ T4 降级。
   *
   * 2026-11-07(用户报 P4 未生效)起,**降级对全部策略生效**:策略先出各自
   * 的基础序,再把命中降级规则的成员**稳定下沉到末尾**。此前只有 due-first
   * 看 `_degraded`,其余四种策略(含缺省策略 random)完全忽略降级规则 ——
   * 于是用户配了 P4 却仍被优先调用(rand 打散里降级项一样有机会排第一)。
   */
  _order(strategy, logicalName, members, expiry, now) {
    const n = members.length;
    const midOf = (i) => key(members[i][0], members[i][1]);
    const configOrder = (reason) => {
      const idx = Array.from({ length: n }, (_, i) => i);
      const reasons = /* @__PURE__ */ new Map();
      for (let i = 0; i < n; i++) reasons.set(midOf(i), reason);
      return { order: idx, reasons };
    };
    const sinkDegraded = (base) => {
      const keep = [];
      const sunk = [];
      for (const src of base.order) {
        if (this._degraded(members[src], logicalName, now)) {
          sunk.push(src);
          base.reasons.set(midOf(src), DEGRADED_REASON);
        } else {
          keep.push(src);
        }
      }
      return { order: [...keep, ...sunk], reasons: base.reasons };
    };
    if (strategy === "ordered-fallback") return sinkDegraded(configOrder("数组顺序(按序降级链)"));
    if (strategy === "random") {
      const idx = Array.from({ length: n }, (_, i) => i);
      this._rng.shuffle(idx);
      const reasons = /* @__PURE__ */ new Map();
      for (let i = 0; i < n; i++) reasons.set(midOf(i), "随机打散");
      return sinkDegraded({ order: idx, reasons });
    }
    if (strategy === "least-busy") {
      return sinkDegraded(configOrder("最少在途:由选路器按实时在途数裁决"));
    }
    if (strategy === "balanced") {
      return sinkDegraded(configOrder("平均使用:由选路器按剩余空位加权随机"));
    }
    if (strategy === "due-first") return this._dueFirstOrder(members, logicalName, expiry, now);
    if (strategy === "fast-due-first") {
      return this._fastDueFirstOrder(members, logicalName, expiry, now);
    }
    return this._dueFirstOrder(members, logicalName, expiry, now);
  }
  /**
   * due-first 档序(基础序):T1 免费(名单序)→ T2 赠送 → T3 消耗(到期升序,未知排末)
   * → T4 降级。
   *
   * ⚠️ **到期未知(null)排本层末位**(排序键 Infinity),不是最前 —— 定案 2026-11-08:
   * 「先到期优先」的语义是**先用快过期的**;把 null 当成「永不过期」而排最前,
   * 等于让永远不过期的号先被用光、快过期的烂在池里(与用户 m34799「到期取最早值」
   * 的定案也相反)。`stableBy` 是升序稳定排序,Infinity 天然落尾,并列保持配置序。
   */
  _dueFirstOrder(members, logicalName, expiry, now) {
    const UNKNOWN_EXPIRY = Number.POSITIVE_INFINITY;
    const keys = [];
    for (let i = 0; i < members.length; i++) {
      const mid = key(members[i][0], members[i][1]);
      const hasExpiry = expiry.has(mid);
      if (this._degraded(members[i], logicalName, now)) keys.push([DEGRADED_TIER, 0, Infinity]);
      else if (this._isFreeTier(members[i][0], members[i][1], now))
        keys.push([FREE_TIER, this._freeRankOf(members, mid), 0]);
      else if (isGrantTier(members[i][0], members[i][1]) || hasExpiry)
        keys.push([GRANT_TIER, 0, expiry.get(mid) ?? UNKNOWN_EXPIRY]);
      else keys.push([CONSUME_TIER, 0, expiry.get(mid) ?? UNKNOWN_EXPIRY]);
    }
    const order = stableBy(keys);
    const reasons = /* @__PURE__ */ new Map();
    for (const src of order) {
      const mid = key(members[src][0], members[src][1]);
      if (this._degraded(members[src], logicalName, now)) {
        reasons.set(mid, DEGRADED_REASON);
        continue;
      }
      if (this._isFreeTier(members[src][0], members[src][1], now)) {
        reasons.set(mid, `T1 免费档(名单第 ${this._freeRankOf(members, mid) + 1} 位)`);
        continue;
      }
      const tier = isGrantTier(members[src][0], members[src][1]) ? GRANT_TIER : CONSUME_TIER;
      const exp = expiry.get(mid);
      if (exp !== void 0 && exp !== null && Number.isFinite(exp)) {
        reasons.set(mid, `${TIER_NAMES[tier]} 到期 ${formatLocal(exp)}`);
      } else {
        reasons.set(mid, `${TIER_NAMES[tier]} 到期未知(排本层末)`);
      }
    }
    return { order, reasons };
  }
  /**
   * fast-due-first(用户 2026-12-10 定案):「我要求并非最快,而是 ttft 在阈值内即可」。
   *
   * 做法:**先按 due-first 档序出基础序**(跨层顺序一字不改),再只在**同层内**
   * 按历史 TTFT 分级重排:合格(avg ≤ 阈值) > 待探测(无样本) > 超阈值(未禁选)
   * > 禁选(avg > 阈值 × ratio)。每档内保持 due-first 原序 —— **禁止**按 TTFT
   * 升序重排(那会变成「最快优先」,与定案相反)。
   *
   * 兜底(与任务卡 §一逐字对齐):
   *  - 有合格 → 合格(due 序)打头,其余按 待探测 > 超阈值 > 禁选;
   *  - 无合格 → 待探测(due 序)打头;
   *  - 无合格无样本 → 非禁选集里选 avg 最小(并列按 due 序);
   *  - 连待探测都没有 → due-first 原序兜底。
   *
   * ⚠️ 四个 fast.* 阈值**每次选号现读**(repo.getSetting),不缓存、不持久化任何
   * 禁用状态:阈值调大后先前被 ratio 禁选的端点立刻重新参与(用户会运行中来回改)。
   * 历史取 stats_daily(不新建表、不加 EWMA);无样本 = 待探测。
   */
  _fastDueFirstOrder(members, logicalName, expiry, now) {
    const base = this._dueFirstOrder(members, logicalName, expiry, now);
    const maxMs = numSettingOf(this.repo, "fast.ttft_max_ms", 8e3);
    const excludeRatio = numSettingOf(this.repo, "fast.ttft_exclude_ratio", 2);
    const offState = this.ttftOffState();
    if (offState.effective_off) {
      const reasons2 = /* @__PURE__ */ new Map();
      const label = `TTFT 分级已关闭(${stringSettingOf(this.repo, "fast.ttft_off_at")}-${stringSettingOf(this.repo, "fast.ttft_on_at")})`;
      for (const src of base.order) {
        const mid = key(members[src][0], members[src][1]);
        const baseReason = base.reasons.get(mid) ?? "";
        reasons2.set(mid, baseReason ? `${baseReason}; ${label}` : label);
      }
      return { order: base.order, reasons: reasons2 };
    }
    const hist = this.repo.ttftHistoryOf(
      members.map((m) => [m[0], m[1]])
    );
    const eligible = [];
    const probeable = [];
    const slow = [];
    const excluded = [];
    const slowAvg = /* @__PURE__ */ new Map();
    for (const src of base.order) {
      const mid = key(members[src][0], members[src][1]);
      const h = hist.get(mid);
      if (h === void 0 || h.samples === 0) {
        probeable.push(src);
        continue;
      }
      if (h.avgMs > maxMs * excludeRatio) {
        excluded.push(src);
        continue;
      }
      if (h.avgMs <= maxMs) {
        eligible.push(src);
        continue;
      }
      slow.push(src);
      slowAvg.set(src, h.avgMs);
    }
    let order;
    if (eligible.length > 0) {
      order = [...eligible, ...probeable, ...slow, ...excluded];
    } else if (probeable.length > 0) {
      order = [...probeable, ...slow, ...excluded];
    } else if (slow.length > 0) {
      order = [
        ...slow.toSorted((a, b) => slowAvg.get(a) - slowAvg.get(b) || a - b),
        ...excluded
      ];
    } else {
      order = base.order;
    }
    const reasons = /* @__PURE__ */ new Map();
    for (const src of order) {
      const mid = key(members[src][0], members[src][1]);
      const baseReason = base.reasons.get(mid) ?? "";
      const h = hist.get(mid);
      const note = h === void 0 || h.samples === 0 ? "无历史 TTFT(待探测)" : h.avgMs > maxMs * excludeRatio ? `历史 TTFT ${Math.round(h.avgMs)}ms > 阈值×${excludeRatio}(禁选)` : h.avgMs <= maxMs ? `历史 TTFT ${Math.round(h.avgMs)}ms ≤ ${Math.round(maxMs)}ms(合格)` : `历史 TTFT ${Math.round(h.avgMs)}ms > ${Math.round(maxMs)}ms(超阈值沉底)`;
      reasons.set(mid, baseReason ? `${baseReason}; ${note}` : note);
    }
    return { order, reasons };
  }
  /** 排序视角的档链(命中剔除规则的成员仍在此列;剔除只发生在 chain)。 */
  planMembers(logicalName, opts) {
    return this._plan(logicalName, null, opts?.now ?? this._now(), opts?.force ?? false);
  }
  _plan(logicalName, rows, now, force) {
    const strategy = this._strategyOf(logicalName);
    const cacheable = CACHEABLE_STRATEGIES.has(strategy);
    const minute = fmtMinute(now);
    if (cacheable && !force) {
      const hit = this._cache.get(logicalName);
      const quotaFresh = this._quotasAt > 0 && now - this._quotasAt < this.ttl && Object.keys(this._quotas).length > 0;
      if (hit && hit.minute === minute && hit.strategy === strategy && quotaFresh && hit.quotasAt === this._quotasAt) {
        return hit.members;
      }
    }
    const rowList = rows ?? this.repo.endpointChain(logicalName) ?? [];
    const members = this._members(logicalName, rowList);
    const quotas = this._quotaMap(now, force);
    const refreshed = this._maybeRefreshQuotas(members, quotas, now);
    const expiry = this._expiryMap(rowList, quotas);
    const { order, reasons } = this._order(strategy, logicalName, members, expiry, now);
    const result = order.map((src, pos) => {
      const mid = key(members[src][0], members[src][1]);
      return {
        realModelId: mid,
        provider: members[src][0],
        model: members[src][1],
        priority: pos,
        free: this._isFreeTier(members[src][0], members[src][1], now),
        expiresAt: expiry.get(mid) ?? null,
        reason: reasons.get(mid) ?? "",
        strategy
      };
    });
    if (cacheable && this._quotasAt > 0 && Object.keys(this._quotas).length > 0) {
      this._cache.set(logicalName, {
        minute,
        strategy,
        members: result,
        quotasAt: this._quotasAt
      });
    }
    this.lastPlan = {
      logical_model: logicalName,
      at: minute,
      strategy,
      cached: cacheable,
      quota_age_s: this._quotasAt > 0 ? round1(now - this._quotasAt) : null,
      quota_refreshed: [...refreshed],
      order: result.map((m) => ({
        real_model: m.realModelId,
        priority: m.priority,
        free: m.free,
        reason: sortReason(m)
      }))
    };
    return result;
  }
  /** 端点链:已按档序排序、已剔除时段禁用项;直接模型走凭据序。 */
  chain(logicalName, opts) {
    const now = opts?.now ?? this._now();
    const rows = this.repo.endpointChain(logicalName) ?? [];
    const members = this._members(logicalName, rows);
    if (members.length === 0) {
      const direct = this.repo.directChain(logicalName) ?? [];
      return direct.map((row) => ChainItem.fromData({ endpoint: row, direct: true }));
    }
    const plan = this._plan(logicalName, rows, now, opts?.force ?? false);
    const order = new Map(plan.map((m) => [m.realModelId, m.priority]));
    const strategy = this._strategyOf(logicalName);
    const items = [];
    const keyExpiry = /* @__PURE__ */ new Map();
    for (const row of rows) {
      const pair = rowMember(row);
      if (!pair) continue;
      const mid = key(pair[0], pair[1]);
      if (!order.has(mid)) continue;
      const rules = this._rulesFor(logicalName, pair[0], pair[1], now);
      if (rules.some((r) => r.mode === "exclude") || this._staticRulesFor(pair[0], pair[1], now).some((r) => r.mode === "exclude"))
        continue;
      const windows = rules.map((r) => ({
        weekdays: r.weekdays,
        times: r.times
      }));
      const gate = expensiveModelGateOf(pair[0], pair[1]);
      if (gate !== null) {
        const qkey = quotaKey(row, pair);
        const snap = (qkey !== null ? this._quotas[qkey] : void 0) ?? this._quotas[pair[0]];
        const ratios = {
          w5: typeof snap?.w5_ratio === "number" ? snap.w5_ratio : null,
          w7: typeof snap?.w7_ratio === "number" ? snap.w7_ratio : null
        };
        if (isQuotaShortFor(gate, ratios)) continue;
      }
      const item = ChainItem.fromData({
        ...row,
        priority: order.get(mid) ?? 0,
        blackout: windows,
        strategy,
        // least-busy / balanced 不看链序,必须显式告诉选路器「这台该少用」。
        degraded: this._degraded(pair, logicalName, now)
      });
      const exp = this._expiryOf(row, this._quotas, pair);
      keyExpiry.set(item.endpoint.endpointId, exp ?? Number.POSITIVE_INFINITY);
      items.push(item);
    }
    items.sort((a, b) => {
      const pa = a.priority - b.priority;
      if (pa !== 0) return pa;
      const ea = keyExpiry.get(a.endpoint.endpointId) ?? Number.POSITIVE_INFINITY;
      const eb = keyExpiry.get(b.endpoint.endpointId) ?? Number.POSITIVE_INFINITY;
      return ea - eb;
    });
    return items;
  }
  snapshot() {
    const freeEntries = this._freeEntries();
    const prefixes = freeEntries.map((e) => `${e.provider}/${e.model}`);
    return {
      ttl_seconds: this.ttl,
      quota_loaded: this._quotasAt > 0,
      quota_age_s: this._quotasAt > 0 ? round1(this._now() - this._quotasAt) : null,
      strategies: [...STRATEGIES],
      default_strategy: DEFAULT_STRATEGY,
      free_prefixes: prefixes,
      free_order: prefixes,
      credit_expiry: { ...this._creditExpiry() },
      windows: [...this._windowRules()],
      load_aware_strategies: [...LOAD_AWARE_STRATEGIES],
      quota_refresh: {
        providers: [...QUOTA_REFRESH_PROVIDERS],
        wired: this._quotaRefresher !== null,
        min_interval_s: this.ttl,
        last_at: this._refreshAt > 0 ? this._refreshAt : null,
        triggers: this._refreshTriggers
      },
      last_plan: { ...this.lastPlan }
    };
  }
  logicalHint(members) {
    const parts = members.map(([p, m]) => key(p, m));
    return parts.length > 0 ? parts.join(",") : "(空档链)";
  }
};

// core/request-log/writer.ts
import {
  closeSync,
  existsSync,
  mkdirSync,
  openSync,
  readdirSync,
  unlinkSync,
  writeSync
} from "node:fs";
import { join } from "node:path";
var MAX_PAYLOAD_BYTES = 256 * 1024;
var EDGE_CHARS = 100;
var CONTENT_MODES = ["off", "structure", "full", "edges"];
var LOG_FILE_RE = /^requests-(\d{8})\.jsonl$/;
function numValue(v) {
  const n = typeof v === "number" ? v : Number(v);
  return Number.isFinite(n) ? n : 0;
}
function parseMs(value, fallback = 0) {
  if (value === void 0 || value === null) return numValue(fallback);
  const text = typeof value === "string" ? value.trim() : value;
  if (text === "") return numValue(fallback);
  const n = typeof text === "number" ? text : Number(text);
  return Number.isFinite(n) ? n : numValue(fallback);
}
function dayKey(epochMs) {
  const d = epochMs === void 0 ? /* @__PURE__ */ new Date() : new Date(epochMs);
  const y = String(d.getFullYear());
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${y}-${m}-${day}`;
}
function stringifyJson(value) {
  try {
    return JSON.stringify(value, (_k, v) => typeof v === "bigint" ? String(v) : v);
  } catch {
    return JSON.stringify({ _error: "request-log: 记录无法序列化为 JSON" });
  }
}
function dumpText(value) {
  try {
    const s = JSON.stringify(value, (_k, v) => typeof v === "bigint" ? String(v) : v);
    return s === void 0 ? String(value) : s;
  } catch {
    return String(value);
  }
}
function parseJson(raw, fallback) {
  if (typeof raw !== "string" || raw === "") return fallback;
  try {
    return JSON.parse(raw);
  } catch {
    return fallback;
  }
}
function payloadChars(value) {
  if (value === null || value === void 0) return 0;
  if (typeof value === "string") return value.length;
  return dumpText(value).length;
}
function sortedKeys(obj) {
  return Object.keys(obj).sort();
}
function typeName(value) {
  if (value === null) return "NoneType";
  if (Array.isArray(value)) return "list";
  const t = typeof value;
  if (t === "object") return "dict";
  if (t === "string") return "str";
  if (t === "number") return Number.isInteger(value) ? "int" : "float";
  return t === "boolean" ? "bool" : t;
}
function skeleton(value, depth = 0) {
  if (value === null || value === void 0) return null;
  if (typeof value === "string") {
    return parseJson(value, { _raw_chars: value.length });
  }
  if (Array.isArray(value)) {
    if (depth >= 2) return { _len: value.length };
    return value.map((v) => skeleton(v, depth + 1));
  }
  if (typeof value === "object") {
    const obj = value;
    if (Array.isArray(obj.messages) && depth === 0) {
      const out2 = obj.messages.map((msg) => {
        if (msg !== null && typeof msg === "object" && !Array.isArray(msg)) {
          const m = msg;
          return {
            role: m.role ?? null,
            chars: payloadChars(m.content),
            keys: sortedKeys(m)
          };
        }
        return { _type: typeName(msg) };
      });
      return { messages: out2, keys: sortedKeys(obj) };
    }
    if (depth >= 2) return { _keys: sortedKeys(obj) };
    const out = {};
    for (const k of sortedKeys(obj)) out[String(k)] = skeleton(obj[k], depth + 1);
    return out;
  }
  return { _type: typeName(value) };
}
function trim(value, limit = MAX_PAYLOAD_BYTES) {
  if (value === null || value === void 0) return null;
  const text = typeof value === "string" ? value : dumpText(value);
  if (text.length <= limit) return typeof value === "string" ? text : value;
  const head = text.slice(0, Math.floor(limit / 2));
  const tail = text.slice(-Math.floor(limit / 4));
  return `${head}
...[截断 ${text.length - head.length - tail.length} 字节]...
${tail}`;
}
function edges(value, n = EDGE_CHARS) {
  if (value === null || value === void 0) return null;
  const text = typeof value === "string" ? value : dumpText(value);
  if (text.length <= n) return { head: text, tail: null, chars: text.length };
  return { head: text.slice(0, n), tail: text.slice(-n), chars: text.length };
}
var RequestLogWriter = class {
  root = null;
  /** 已打开文件路径 → fd(按天缓存,复用到 close/prune)。 */
  handles = /* @__PURE__ */ new Map();
  constructor(root) {
    if (root !== void 0 && root !== null) this.root = root;
  }
  /** 重定向日志根目录(`configure`):先关旧句柄再换根。 */
  configure(root) {
    this.close();
    this.root = root ?? null;
  }
  fileName(day) {
    return `requests-${String(day).replaceAll("-", "")}.jsonl`;
  }
  /** 某天文件的完整路径(未配置根目录时按空路径拼接)。 */
  pathFor(day) {
    return join(this.root ?? "", this.fileName(day));
  }
  handle(day) {
    if (!this.root) {
      throw new Error("RequestLogWriter 未配置日志目录(先调用 configure)");
    }
    const file = this.pathFor(day);
    const opened = this.handles.get(file);
    if (opened !== void 0) return opened;
    if (!existsSync(this.root)) mkdirSync(this.root, { recursive: true });
    const fd = openSync(file, "a");
    this.handles.set(file, fd);
    return fd;
  }
  /** 写一组记录(某天),立即落盘;空数组不创建文件。 */
  write(day, records) {
    if (!records || records.length === 0) return;
    const blob = records.map((r) => `${stringifyJson(r)}
`).join("");
    const fd = this.handle(day);
    writeSync(fd, Buffer.from(blob, "utf8"));
  }
  /** 删除 day < cutoffDay 的文件(对齐 `prune`);删不掉仅警告不抛。 */
  prune(cutoffDay) {
    if (!this.root) return;
    let names;
    try {
      names = readdirSync(this.root);
    } catch {
      return;
    }
    for (const name of names) {
      const m = LOG_FILE_RE.exec(name);
      if (!m) continue;
      const day = `${m[1].slice(0, 4)}-${m[1].slice(4, 6)}-${m[1].slice(6, 8)}`;
      if (day >= cutoffDay) continue;
      const file = join(this.root, name);
      const fd = this.handles.get(file);
      if (fd !== void 0) {
        try {
          closeSync(fd);
        } catch {
        }
        this.handles.delete(file);
      }
      try {
        unlinkSync(file);
      } catch (exc) {
        console.warn(
          `清理旧请求日志失败(${file}): ${exc instanceof Error ? exc.message : String(exc)}`
        );
      }
    }
  }
  /** 关闭全部句柄(atexit 同款收尾;Assembly.dispose 调用)。 */
  close() {
    for (const fd of this.handles.values()) {
      try {
        closeSync(fd);
      } catch {
      }
    }
    this.handles.clear();
  }
};

// core/request-log/index.ts
function splitModelId2(value) {
  if (typeof value !== "string" || value.length === 0) return [null, null];
  const idx = value.indexOf("/");
  if (idx < 0) return [null, value];
  return [value.slice(0, idx), value.slice(idx + 1)];
}
function prepareRow(row) {
  const ts = parseMs(row.ts, 0) || Date.now() / 1e3;
  const day = String(row.day ?? "") || dayKey(Math.round(ts * 1e3));
  const [p1, m1] = splitModelId2(row.real_model_id ?? row.id);
  const provider = String(row.provider ?? p1 ?? "");
  const model = String(row.model ?? m1 ?? "");
  const logical = row.logical_model === null || row.logical_model === void 0 ? null : String(row.logical_model);
  const usernameRaw = row.username ?? row.account_id ?? row.credential_key ?? "";
  const username = Array.isArray(usernameRaw) && usernameRaw.length === 2 ? String(usernameRaw[1]) : String(usernameRaw);
  const usage = row.usage && typeof row.usage === "object" && !Array.isArray(row.usage) ? row.usage : {};
  const ttft = row.ttft_ms === void 0 || row.ttft_ms === null ? null : parseMs(row.ttft_ms, 0);
  const parseOptional = (v) => v === void 0 || v === null ? null : parseMs(v, 0);
  const error = row.error ?? null;
  const status = parseMs(row.status, 200);
  const ok = row.ok !== void 0 ? Boolean(row.ok) : !error && status < 400;
  const endpointId = provider && model ? endpointIdOf(provider, model, username) : null;
  return {
    ts,
    day,
    logical_model: logical,
    provider,
    model,
    username,
    endpoint_id: endpointId,
    session_id: row.session_id ?? null,
    status: row.status ?? null,
    ok,
    error,
    error_kind: row.error_kind ?? null,
    error_status: row.error_status ?? null,
    latency_ms: parseMs(row.latency_ms, 0),
    ttft_ms: ttft,
    first_byte_ms: parseOptional(row.first_byte_ms),
    first_content_ms: parseOptional(row.first_content_ms),
    first_reasoning_ms: parseOptional(row.first_reasoning_ms),
    dispatch_ms: parseOptional(row.dispatch_ms),
    requests: parseMs(row.requests, 1),
    fails: parseMs(row.fails, ok ? 0 : 1),
    prompt_tokens: parseMs(row.prompt_tokens, parseMs(usage.prompt_tokens, 0)),
    cached_tokens: parseMs(row.cached_tokens, parseMs(usage.cached_tokens, 0)),
    completion_tokens: parseMs(row.completion_tokens, parseMs(usage.completion_tokens, 0)),
    payload: row.payload !== void 0 ? row.payload : row.request,
    discarded_fields: row.discarded_fields ?? null,
    prompt_cache_key: row.prompt_cache_key ?? null,
    origin: row.origin === "bill" || row.origin === "direct" ? row.origin : null,
    purpose: typeof row.purpose === "string" && row.purpose.length > 0 ? row.purpose : null,
    agent: typeof row.agent === "string" && row.agent.length > 0 ? row.agent : null,
    conversation: typeof row.conversation === "string" && row.conversation.length > 0 ? row.conversation : null,
    purpose_source: row.purpose_source === "header" || row.purpose_source === "heuristic" ? row.purpose_source : null
  };
}
function writeStats(items, record) {
  const byKey = /* @__PURE__ */ new Map();
  for (const it of items) {
    if (!it.provider || !it.model) continue;
    if (!it.ok) continue;
    const key3 = [it.day, it.logical_model ?? "", it.provider, it.model].join("\0");
    let g = byKey.get(key3);
    if (!g) {
      g = { day: it.day, logical: it.logical_model, provider: it.provider, model: it.model, acc: [0, 0, 0, 0, 0, 0, 0] };
      byKey.set(key3, g);
    }
    g.acc[0] += it.requests;
    g.acc[1] += it.prompt_tokens;
    g.acc[2] += it.cached_tokens;
    g.acc[3] += it.completion_tokens;
    g.acc[4] += it.latency_ms;
    g.acc[5] += it.ttft_ms ?? 0;
    g.acc[6] += it.ttft_ms === null ? 0 : 1;
  }
  for (const g of byKey.values()) {
    const a = g.acc;
    record({
      day: g.day,
      logical_model: g.logical,
      provider: g.provider,
      model: g.model,
      requests: a[0],
      // fails 恒 0:失败请求不再单独计数(历史行仍留着旧值,面板不再展示)
      fails: 0,
      prompt_tokens: a[1],
      cached_tokens: a[2],
      completion_tokens: a[3],
      latency_sum_ms: a[4],
      ttft_sum_ms: a[5],
      ttft_requests: a[6]
    });
  }
}
function detail(item, mode, fullLimit = MAX_PAYLOAD_BYTES) {
  const record = {
    ts: Math.round(item.ts * 1e6) / 1e6,
    // 6 位小数(repo.py round 语义)
    day: item.day,
    logical_model: item.logical_model,
    provider: item.provider,
    model: item.model,
    endpoint_id: item.endpoint_id,
    username: item.username || null,
    session_id: item.session_id ?? null,
    status: item.status ?? null,
    ok: item.ok,
    error: item.error,
    error_kind: item.error_kind,
    error_status: item.error_status,
    latency_ms: Math.round(item.latency_ms),
    ttft_ms: item.ttft_ms === null ? null : Math.round(item.ttft_ms),
    // 三段计时（任务卡 O）：integer ms 或 null；ttft_ms 语义不变。
    first_byte_ms: item.first_byte_ms === null ? null : Math.round(item.first_byte_ms),
    first_content_ms: item.first_content_ms === null ? null : Math.round(item.first_content_ms),
    first_reasoning_ms: item.first_reasoning_ms === null ? null : Math.round(item.first_reasoning_ms),
    // 派单延迟（任务卡 Q）：integer ms 或 null；非流式 null。
    dispatch_ms: item.dispatch_ms === null ? null : Math.round(item.dispatch_ms),
    usage: {
      prompt_tokens: item.prompt_tokens,
      cached_tokens: item.cached_tokens,
      completion_tokens: item.completion_tokens
    },
    content_mode: mode,
    // 字段处置(用户 m09081):**丢弃清单**与**缓存路由键**要能在明细里查到 ——
    // 否则一个客户端参数静默消失,排查成本极高(「我明明传了 X,上游说没收到」)。
    discarded_fields: item.discarded_fields ?? null,
    prompt_cache_key: item.prompt_cache_key ?? null,
    // 请求来源五字段(2026-12-10):bill/billion-context 压缩摘要识别。
    origin: item.origin ?? null,
    purpose: item.purpose ?? null,
    agent: item.agent ?? null,
    conversation: item.conversation ?? null,
    purpose_source: item.purpose_source ?? null
  };
  if (mode === "full") {
    record.payload = trim(item.payload, fullLimit);
  } else if (mode === "edges") {
    record.payload_edges = edges(item.payload);
  } else {
    record.structure = skeleton(item.payload);
  }
  return record;
}
var OFF_ENABLED = /* @__PURE__ */ new Set(["0", "false", "off", "no"]);
function parseContentMode(raw, fallback = "structure") {
  const mode = String(raw ?? "").trim().toLowerCase();
  return CONTENT_MODES.includes(mode) ? mode : fallback;
}
function computeMode(getSetting) {
  const mode = parseContentMode(getSetting("request_log.content_mode"), "structure");
  const enabledRaw = String(getSetting("request_log.enabled") ?? "1").trim().toLowerCase();
  return OFF_ENABLED.has(enabledRaw) ? "off" : mode;
}
function createContentModeResolver(getSetting, opts = {}) {
  const ttlMs = opts.ttlMs ?? 5e3;
  const clock = opts.now ?? Date.now;
  let cached = null;
  return () => {
    const now = clock();
    if (cached !== null && now - cached.at < ttlMs) return cached.mode;
    const mode = computeMode(getSetting);
    cached = { mode, at: now };
    return mode;
  };
}
function logRequests(rows, deps) {
  const items = (rows ?? []).map((r) => prepareRow(r));
  if (items.length === 0) return 0;
  writeStats(items, deps.record);
  const mode = deps.getContentMode ? deps.getContentMode() : computeMode(deps.getSetting);
  if (mode !== "off") {
    const rawLimit = Number(deps.getSetting("request_log.max_payload_bytes"));
    const fullLimit = Number.isFinite(rawLimit) && rawLimit > MAX_PAYLOAD_BYTES ? Math.floor(rawLimit) : MAX_PAYLOAD_BYTES;
    const byDay = /* @__PURE__ */ new Map();
    for (const it of items) {
      const list = byDay.get(it.day) ?? [];
      list.push(detail(it, mode, fullLimit));
      byDay.set(it.day, list);
    }
    for (const [day, records] of byDay) deps.writer.write(day, records);
  }
  return items.length;
}

export {
  DEFAULT_FACTOR,
  RetryPolicy,
  PROVIDER_PROTOCOLS,
  DEFAULT_PROVIDER_PROTOCOL,
  isProviderProtocol,
  DEFAULT_SCHEDULER_STRATEGY,
  normalizeStrategy,
  normalizeExpiresSeconds,
  systemWallClock,
  defaultConcurrencyOf,
  ORDER_STRATEGIES,
  RULES_PRIORITY_KEYS,
  rulesKeyOf,
  rulesDefaultsJson,
  cooldownDefaultsJson,
  windowProfilesDefaultsJson,
  wallNow,
  monotonic,
  splitModelId,
  validRules,
  endpointIdOf,
  computeTps,
  isStickyNoSwitchProvider,
  Scheduler,
  dayKey,
  RequestLogWriter,
  parseContentMode,
  createContentModeResolver,
  logRequests
};
//# sourceMappingURL=chunk-KMIIKBVF.js.map
