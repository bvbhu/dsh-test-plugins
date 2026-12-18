// src/plugin-builtin-trae.ts
import { randomUUID as randomUUID3 } from "node:crypto";

// core/connectors/trae.ts
import { createDecipheriv, createHash, createSign, randomBytes } from "node:crypto";

// core/gateway/types.ts
var RAW_BODY_MAX = 256 * 1024;

// core/connectors/types.ts
var UpstreamError = class extends Error {
  kind;
  retryable;
  httpStatus;
  retryAfter;
  /**
   * **绝对**恢复时刻(epoch 秒)—— 上游/连接器明说的「到 X 之前别来」。
   *
   * ⚠️ 与 {@link retryAfter} **语义不同，勿混用**：
   * - `retryAfter` 是**时长**（秒，「再等 N 秒」）；
   * - `resetAt` 是**绝对时刻**（epoch 秒，「冷到几点」）。
   * 混用会让「冷到 12-16 00:00」变成「冷到 00:00 + 那个值秒」—— 直接错到
   * 第二天。
   *
   * 谁会给它（2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带重置时间」）：
   * sensenova 的 429 body 里**只有文案、没有时间戳、也没有 Retry-After**
   * （实测原文：`{"error":{"message":"resource pool tpm exhausted",
   * "type":"quota_exceeded_error","code":"8"}}`）⇒ 恢复时刻由**连接器**从额度
   * 窗口的 `reset_at` 读出来，经 `x-as-one-reset-at` header 带回来。
   *
   * 缺省 undefined = 不知道什么时候恢复 ⇒ 网关按自己的冷却口径算。
   */
  resetAt;
  /**
   * 上游响应的**原件**(有上游答复时才带)。
   *
   * 连接器把上游原文改写进了 `message`(「认证失败 — 上游:…」),那对日志有用、
   * 对客户端是误导。带上原件后,网关出口(`upstreamErrorToHttp`)可以逐字写回
   * 上游的状态码与响应体,分类结果只用于内部的换档/冷却 —— 用户 m36329
   * 「只要上游有返回值,就返回上游返回的原始内容,不做修改」。
   *
   * 自造错误(缺凭据、池耗尽、客户端断开)没有原件,保持 undefined。
   */
  raw;
  constructor(kind, message, retryable, httpStatus, retryAfter, raw, resetAt) {
    super(message);
    this.name = "UpstreamError";
    this.kind = kind;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    if (retryAfter !== void 0) this.retryAfter = retryAfter;
    if (raw !== void 0) this.raw = raw;
    if (resetAt !== void 0) this.resetAt = resetAt;
  }
};
function upstreamRawResponse(status, body) {
  let text;
  let json;
  if (typeof body === "string") {
    text = body;
    const trimmed = body.trim();
    if (trimmed.startsWith("{") || trimmed.startsWith("[")) {
      try {
        json = JSON.parse(trimmed);
      } catch {
      }
    }
  } else {
    json = body ?? void 0;
    try {
      text = JSON.stringify(body ?? null);
    } catch {
      text = String(body);
    }
  }
  const raw = {
    text: text.length > RAW_BODY_MAX ? text.slice(0, RAW_BODY_MAX) : text,
    status
  };
  if (json !== void 0) raw.json = json;
  return raw;
}

// core/connectors/trae.ts
var APP_ID = "6eefa01c-1036-4c7e-9ca5-d891f63bfcd8";
var DEFAULT_IDE_VERSION = "0.1.50";
var DEFAULT_IDE_VERSION_CODE = "20260811";
var DEFAULT_API_BASE_CN = "https://trae-api-cn.mchost.guru";
var DEFAULT_API_BASE_AI = "https://coresg-normal.trae.ai";
var REGION_BASES = {
  cn: DEFAULT_API_BASE_CN,
  ai: DEFAULT_API_BASE_AI
};
var REGION_ALIASES = {
  cn: "cn",
  ai: "ai",
  sg: "ai",
  global: "ai",
  intl: "ai"
};
var HEADER_AES = Buffer.from([116, 99, 5, 16, 0, 0]);
var HEADER_AES_PRIVATE = Buffer.from([18, 57, 32, 32, 2, 3]);
var SALT_A = Buffer.from([
  82,
  9,
  106,
  213,
  48,
  54,
  165,
  56,
  191,
  64,
  163,
  158,
  129,
  243,
  215,
  251,
  124,
  227,
  57,
  130,
  155,
  47,
  255,
  135,
  52,
  142,
  67,
  68,
  196,
  222,
  233,
  203,
  84,
  123,
  148,
  50,
  166,
  194,
  35,
  61,
  238,
  76,
  149,
  11,
  66,
  250,
  195,
  78,
  8,
  46,
  161,
  102,
  40,
  217,
  36,
  178,
  118,
  91,
  162,
  73,
  109,
  139,
  209,
  37
]);
var SALT_B = Buffer.from([
  31,
  221,
  168,
  51,
  136,
  7,
  199,
  49,
  177,
  18,
  16,
  89,
  39,
  128,
  236,
  95,
  96,
  81,
  127,
  169,
  25,
  181,
  74,
  13,
  45,
  229,
  122,
  159,
  147,
  201,
  156,
  239,
  160,
  224,
  59,
  77,
  174,
  42,
  245,
  176,
  200,
  235,
  187,
  60,
  131,
  83,
  153,
  97,
  23,
  43,
  4,
  126,
  186,
  119,
  214,
  38,
  225,
  105,
  20,
  99,
  85,
  33,
  12,
  125
]);
var SALT_C = Buffer.from([
  191,
  192,
  216,
  250,
  122,
  246,
  220,
  97,
  31,
  254,
  98,
  27,
  8,
  72,
  71,
  176,
  135,
  99,
  96,
  18,
  127,
  101,
  203,
  104,
  211,
  102,
  191,
  125,
  37,
  72,
  150,
  156,
  51,
  229,
  121,
  35,
  17,
  153,
  141,
  177,
  110,
  131,
  150,
  128,
  172,
  255,
  254,
  6,
  18,
  140,
  55,
  62,
  236,
  249,
  135,
  64,
  135,
  12,
  117,
  4,
  89,
  149,
  168,
  209
]);
var SALT_D = Buffer.from([
  246,
  204,
  26,
  232,
  232,
  70,
  129,
  109,
  223,
  146,
  169,
  242,
  23,
  241,
  105,
  145,
  50,
  196,
  165,
  42,
  254,
  120,
  3,
  54,
  244,
  207,
  209,
  85,
  53,
  6,
  138,
  106,
  175,
  148,
  31,
  204,
  186,
  186,
  165,
  182,
  87,
  142,
  49,
  10,
  39,
  110,
  26,
  154,
  86,
  56,
  173,
  125,
  18,
  64,
  198,
  225,
  99,
  99,
  83,
  82,
  191,
  134,
  76,
  170
]);
function normalize_region(region) {
  const key = (region ?? "").trim().toLowerCase();
  return REGION_ALIASES[key] ?? "cn";
}
function resolve_api_base(base_url, region, extra) {
  if (base_url && base_url.trim()) {
    return base_url.trim().replace(/\/+$/, "");
  }
  const extraBase = extra?.["api_base"];
  if (typeof extraBase === "string" && extraBase.trim()) {
    return extraBase.trim().replace(/\/+$/, "");
  }
  return REGION_BASES[normalize_region(region)];
}
function resolve_identity(api_key, extra) {
  const machine_id = extra?.["machine_id"] ?? createHash("sha256").update(`trae-machine\0${api_key}`).digest("hex");
  const device_id = extra?.["device_id"] ?? createHash("sha256").update(`trae-device\0${api_key}`).digest("hex").slice(0, 32);
  const user_id = extra?.["user_id"] ?? extra?.["uid"] ?? "";
  return { machine_id, device_id, user_id };
}
var TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY = "trae.checkin.derived_device_id";
function deriveTraeCheckinDeviceId(machine, account) {
  const digest = createHash("sha256").update(`trae-checkin-device\0${machine}\0${account}`).digest();
  return (digest.readBigUInt64BE(0) % 10000000000000000n).toString().padStart(16, "0");
}
function build_headers(api_key, identity, request_id) {
  const rid = request_id ?? randomBytes(16).toString("hex");
  const trace_id = rid.replace("-", "").slice(0, 32);
  return {
    Authorization: `Cloud-IDE-JWT ${api_key}`,
    "X-Cloudide-Token": api_key,
    "X-Ide-Token": api_key,
    // x-uid 必须是真实 user_id(计费/签到接口校验;发整串 JWT 会 401)
    "x-uid": identity.user_id ?? "",
    "x-app-id": APP_ID,
    "x-machine-id": identity.machine_id,
    "x-device-id": identity.device_id,
    "x-device-type": "windows",
    "x-os-version": "Windows 10",
    "x-app-version": DEFAULT_IDE_VERSION,
    "x-ide-version": DEFAULT_IDE_VERSION,
    "x-app-version-code": DEFAULT_IDE_VERSION_CODE,
    "x-ide-version-code": DEFAULT_IDE_VERSION_CODE,
    "x-ide-version-type": "stable",
    "request-traffic-type": "prod",
    "package-type": "stable_cn",
    "x-custom-trace-id": trace_id,
    "x-flow-traceparent": `04-${trace_id}-${trace_id.slice(0, 16)}-01`,
    "x-request-id": rid,
    "x-trae-request-id": rid,
    "User-Agent": `Trae/${DEFAULT_IDE_VERSION}`,
    "Content-Type": "application/json",
    Accept: "text/event-stream"
  };
}

// core/connectors/trae-wire.ts
import { createHash as createHash2, randomUUID } from "node:crypto";
var CHAT_PATH = "/api/agent/v3/llm_utils_chat";
var WORKSPACE_ID = "e04cdd";
var DEFAULT_MAX_TOKENS = 4096;
var PROMPT_MAX_TOKENS = 168e3;
var DEFAULT_FUNCTION = "solo_work_remote";
var _IMAGE_PLACEHOLDER = "[图片未发送:trae 通道无法确认该模型支持图像输入]";
function env(name, fallback) {
  if (typeof process === "undefined") return fallback;
  const v = process.env[name];
  return v && v.trim() ? v : fallback;
}
function convertContent(content) {
  if (content === null || content === void 0) return [{ type: "text", text: "" }];
  if (typeof content === "string") return [{ type: "text", text: content }];
  if (!Array.isArray(content)) return [{ type: "text", text: String(content) }];
  const parts = [];
  let dropped = 0;
  for (const part of content) {
    if (!part || typeof part !== "object") {
      dropped += 1;
      continue;
    }
    const p = part;
    if (typeof p.text === "string") {
      parts.push({ type: "text", text: p.text });
      continue;
    }
    const url = imageUrlOf(p);
    if (url !== null) {
      parts.push({ type: "image_url", image_url: { url } });
      continue;
    }
    dropped += 1;
  }
  if (dropped > 0) {
    parts.push({
      type: "text",
      text: _IMAGE_PLACEHOLDER + (dropped > 1 ? `×${dropped}` : "")
    });
  }
  if (parts.length === 0) return [{ type: "text", text: "" }];
  return parts;
}
function imageUrlOf(part) {
  const inner = part.image_url;
  const url = inner && typeof inner === "object" ? inner.url : part.url;
  if (typeof url === "string" && url.trim() !== "") return url;
  return null;
}
function convertHistoryToolCalls(toolCalls) {
  if (!Array.isArray(toolCalls)) return [];
  const out = [];
  for (const tc of toolCalls) {
    if (!tc || typeof tc !== "object") continue;
    const t = tc;
    const fn = t.function_call ?? t.function;
    if (!fn || typeof fn !== "object") continue;
    const f = fn;
    if (typeof f.name !== "string" || f.name === "") continue;
    out.push({
      id: typeof t.id === "string" ? t.id : null,
      type: "function",
      function_call: { name: f.name, arguments: typeof f.arguments === "string" ? f.arguments : "" }
    });
  }
  return out;
}
function convertMessages(messages) {
  if (!Array.isArray(messages)) return [];
  const out = [];
  for (const msg of messages) {
    if (!msg || typeof msg !== "object") continue;
    const m = msg;
    const role = typeof m.role === "string" ? m.role : "user";
    const entry = { role, content: convertContent(m.content) };
    if (role === "assistant") {
      const converted = convertHistoryToolCalls(m.tool_calls);
      if (converted.length > 0) entry.tool_calls = converted;
    }
    if (role === "tool" && typeof m.tool_call_id === "string") {
      entry.tool_call_id = m.tool_call_id;
    }
    if (typeof m.name === "string") entry.name = m.name;
    out.push(entry);
  }
  return out;
}
function normalizeTools(tools) {
  if (!Array.isArray(tools) || tools.length === 0) return null;
  const out = [];
  for (const tool of tools) {
    if (!tool || typeof tool !== "object") continue;
    const t = tool;
    if (!t.function || typeof t.function !== "object") continue;
    const fn = { ...t.function };
    if (typeof fn.parameters === "object" && fn.parameters !== null) {
      fn.parameters = JSON.stringify(fn.parameters);
    }
    out.push({ type: typeof t.type === "string" ? t.type : "function", function: fn });
  }
  return out.length > 0 ? out : null;
}
function normalizeToolChoice(toolChoice) {
  if (!toolChoice || typeof toolChoice !== "object" || Array.isArray(toolChoice)) return null;
  const tc = toolChoice;
  const fn = tc.function;
  const name = fn && typeof fn === "object" ? fn.name : tc.name;
  if (typeof name === "string" && name.trim() !== "") return name.trim();
  return null;
}
function stableSessionId(sessionKey) {
  if (sessionKey === void 0 || sessionKey === "") return randomUUID();
  const h = createHash2("sha256").update(`trae-session|${sessionKey}`, "utf-8").digest();
  const b = Buffer.from(h.subarray(0, 16));
  b[6] = b[6] & 15 | 64;
  b[8] = b[8] & 63 | 128;
  const hex = b.toString("hex");
  return `${hex.slice(0, 8)}-${hex.slice(8, 12)}-${hex.slice(12, 16)}-${hex.slice(16, 20)}-${hex.slice(20)}`;
}
function buildUpstreamBody(model, messages, identity, optional, requestId) {
  const cleanModel = model.startsWith("trae/") ? model.split("/", 2)[1] ?? model : model;
  const sessionId = stableSessionId(optional.sessionKey);
  const tools = normalizeTools(optional.tools);
  const body = {
    messages: convertMessages(messages),
    model: cleanModel,
    config_name: cleanModel,
    model_name: `${cleanModel}__dev`,
    // ⚠️ 上游必填(见 optional.usage 的长注释):真实模型的缺省是 chat_completion。
    usage: optional.usage ?? "chat_completion",
    function: env("TRAE_FUNCTION", DEFAULT_FUNCTION),
    stream: true,
    max_tokens: optional.max_tokens ?? optional.max_completion_tokens ?? DEFAULT_MAX_TOKENS,
    conversation_id: sessionId,
    session_id: sessionId,
    request_id: requestId ?? sessionId,
    user_id: identity.user_id ?? "",
    device_id: identity.device_id,
    machine_id: identity.machine_id,
    project_id: randomUUID(),
    workspace_id: WORKSPACE_ID,
    prompt_max_tokens: PROMPT_MAX_TOKENS,
    mode: "FunctionCall",
    ide_version: env("TRAE_IDE_VERSION", DEFAULT_IDE_VERSION),
    ide_version_code: env("TRAE_IDE_VERSION_CODE", DEFAULT_IDE_VERSION_CODE),
    app_id: env("TRAE_APP_ID", APP_ID),
    package_type: "stable_cn"
  };
  if (tools) body.tools = tools;
  const choice = normalizeToolChoice(optional.tool_choice);
  if (choice) body.tool_choice = choice;
  if (typeof optional.temperature === "number" && Number.isFinite(optional.temperature)) {
    body.temperature = optional.temperature;
  }
  if (typeof optional.reasoning_effort === "string" && optional.reasoning_effort !== "") {
    body.reasoning_effort = optional.reasoning_effort;
  }
  return body;
}
function resolveChatUrl(baseUrl, region, extra) {
  return resolve_api_base(baseUrl, region, extra) + CHAT_PATH;
}
function decodeTraeEvent(event, data) {
  if (data.trim() === "[DONE]") return { kind: "done", finish_reason: null };
  let payload;
  try {
    payload = JSON.parse(data);
  } catch {
    return { kind: "unknown", event };
  }
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) {
    return { kind: "unknown", event };
  }
  const p = payload;
  if (event === "request_wait_in_queue") {
    return {
      kind: "queue",
      position: typeof p.position === "number" && Number.isFinite(p.position) ? p.position : null
    };
  }
  if (event === "progress_notice") return { kind: "progress", notice: payload };
  if (event === "token_usage") {
    return { kind: "usage", usage: toOpenAIUsage(payload) };
  }
  if (event === "done" || typeof p.finish_reason === "string" && p.response === void 0) {
    return { kind: "done", finish_reason: typeof p.finish_reason === "string" ? p.finish_reason : "stop" };
  }
  if (event === "error" || (typeof p.code === "number" || typeof p.code === "bigint") && Number(p.code) >= 4e3) {
    return {
      kind: "error",
      code: typeof p.code === "number" ? Number(p.code) : null,
      message: typeof p.message === "string" ? p.message : "",
      extra: p.extra
    };
  }
  if (event === "output" || "response" in p || "reasoning_content" in p) {
    return {
      kind: "delta",
      text: typeof p.response === "string" ? p.response : "",
      reasoning: typeof p.reasoning_content === "string" ? p.reasoning_content : null,
      tool_calls: p.tool_calls
    };
  }
  return { kind: "unknown", event };
}
function toOpenAIUsage(payload) {
  if (!payload || typeof payload !== "object" || Array.isArray(payload)) return {};
  const p = payload;
  const usage = {};
  for (const key of ["prompt_tokens", "completion_tokens", "total_tokens"]) {
    const v = p[key];
    if (typeof v === "number" && Number.isFinite(v) && typeof v !== "boolean") {
      usage[key] = Math.trunc(v);
    }
  }
  const firstPositive = (keys, nested) => {
    for (const k of keys) {
      const v = (nested ?? p)[k];
      if (typeof v === "number" && Number.isFinite(v) && v !== 0) return Math.trunc(v);
    }
    return null;
  };
  const details = {};
  const rt = p["reasoning_tokens"];
  if (typeof rt === "number" && Number.isFinite(rt) && rt !== 0) {
    details["reasoning_tokens"] = Math.trunc(rt);
  }
  const ptd = p["prompt_tokens_details"] !== null && typeof p["prompt_tokens_details"] === "object" ? p["prompt_tokens_details"] : null;
  const cached = firstPositive([
    "cache_read_input_tokens",
    "cached_tokens",
    "prompt_cache_hit_tokens",
    "cache_read_tokens",
    "cache_hit_tokens"
  ]) ?? (ptd !== null ? firstPositive(["cached_tokens", "cache_read_input_tokens"], ptd) : null);
  if (cached !== null) details["cached_tokens"] = cached;
  const write = firstPositive([
    "cache_creation_input_tokens",
    "cache_write_tokens",
    "prompt_cache_miss_tokens"
  ]);
  if (write !== null) details["cache_write_tokens"] = write;
  if (Object.keys(details).length > 0) {
    usage["prompt_tokens_details"] = details;
  }
  return usage;
}
function normalizeToolCallDelta(raw, fallbackIndex, ids, idPrefix) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw;
  const fnRaw = r.function_call ?? r.function;
  const fn = fnRaw && typeof fnRaw === "object" ? fnRaw : {};
  const index = typeof r.index === "number" && Number.isInteger(r.index) ? r.index : fallbackIndex;
  const rawId = typeof r.id === "string" && r.id !== "" ? r.id : null;
  if (rawId && !ids.has(index)) ids.set(index, rawId);
  const callId = ids.get(index) ?? `call_${idPrefix}_${index}`;
  ids.set(index, callId);
  const name = typeof fn.name === "string" && fn.name !== "" ? fn.name : null;
  const args = typeof fn.arguments === "string" && fn.arguments !== "" ? fn.arguments : "";
  return {
    index,
    id: callId,
    type: "function",
    function: name !== null ? { name, arguments: args } : { arguments: args }
  };
}
function makeChunk(completionId, created, model, delta, finishReason = null, usage = null) {
  return {
    id: completionId,
    object: "chat.completion.chunk",
    created,
    model,
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    usage
  };
}
var TraeSseParser = class {
  buffer = "";
  event = null;
  data = [];
  /** 喂入 chunk,返回完整事件对列表(可能为空)。 */
  push(chunk) {
    this.buffer += chunk;
    const out = [];
    let match;
    const newline = /\r?\n/;
    while ((match = newline.exec(this.buffer)) !== null) {
      const line = this.buffer.slice(0, match.index);
      this.buffer = this.buffer.slice(match.index + match[0].length);
      const ev = this.consumeLine(line);
      if (ev) out.push(ev);
    }
    return out;
  }
  /** 流结束:冲刷残余缓冲。 */
  finish() {
    const out = [];
    if (this.buffer !== "") {
      const ev = this.consumeLine(this.buffer);
      if (ev) out.push(ev);
      this.buffer = "";
    }
    const dispatched = this.dispatch();
    if (dispatched) out.push(dispatched);
    return out;
  }
  consumeLine(line) {
    if (line === "") return this.dispatch();
    if (line.startsWith(":")) return null;
    const colon = line.indexOf(":");
    const field = colon === -1 ? line : line.slice(0, colon);
    const value = colon === -1 ? "" : line.slice(colon + 1).replace(/^ /, "");
    if (field === "event") {
      this.event = value;
      return null;
    }
    if (field === "data") {
      this.data.push(value);
      return null;
    }
    return null;
  }
  dispatch() {
    if (this.data.length === 0) {
      this.event = null;
      return null;
    }
    const result = [this.event ?? "", this.data.join("\n")];
    this.event = null;
    this.data = [];
    return result;
  }
};
var TraeChunkBuilder = class {
  constructor(completionId, created, model) {
    this.completionId = completionId;
    this.created = created;
    this.model = model;
    this.idPrefix = completionId.replace(/^chatcmpl-/, "").slice(0, 16);
  }
  completionId;
  created;
  model;
  sawToolCalls = false;
  usage = null;
  ids = /* @__PURE__ */ new Map();
  idPrefix;
  opened = false;
  finished = false;
  /** 喂入解码事件,产出 chunk(可能为空数组)。 */
  feed(events) {
    if (this.finished) return [];
    const out = [];
    for (const decoded of events) {
      if (this.finished) return out;
      if (decoded.kind === "delta") {
        const delta = {};
        if (decoded.reasoning && decoded.reasoning !== "") {
          delta.reasoning_content = decoded.reasoning;
        }
        const text = decoded.text ?? "";
        if (text !== "") delta.content = text;
        let normalized = [];
        if (Array.isArray(decoded.tool_calls)) {
          for (let i = 0; i < decoded.tool_calls.length; i++) {
            const norm = normalizeToolCallDelta(decoded.tool_calls[i], i, this.ids, this.idPrefix);
            if (norm) normalized.push(norm);
          }
        }
        if (normalized.length > 0) {
          delta.tool_calls = normalized;
          this.sawToolCalls = true;
        }
        if (Object.keys(delta).length === 0) continue;
        if (!this.opened) {
          this.opened = true;
          const withRole = { role: "assistant", ...delta };
          out.push(makeChunk(this.completionId, this.created, this.model, withRole));
        } else {
          out.push(makeChunk(this.completionId, this.created, this.model, delta));
        }
      } else if (decoded.kind === "usage") {
        this.usage = decoded.usage ?? {};
      } else if (decoded.kind === "done") {
        let finishReason = decoded.finish_reason ?? "stop";
        if (this.sawToolCalls && finishReason === "stop") finishReason = "tool_calls";
        this.finished = true;
        out.push(makeChunk(this.completionId, this.created, this.model, {}, finishReason, this.usage));
      } else if (decoded.kind === "error") {
        throw this.soloError(decoded);
      }
    }
    return out;
  }
  /** 整条流读完后再调:补发收尾块。 */
  finish() {
    if (this.finished) return [];
    this.finished = true;
    return [
      makeChunk(
        this.completionId,
        this.created,
        this.model,
        {},
        this.sawToolCalls ? "tool_calls" : "stop",
        this.usage
      )
    ];
  }
  soloError(decoded) {
    if (typeof decoded.code === "number") {
      return classifySoloError(decoded.code);
    }
    return new UpstreamError("bad_request", decoded.message || "trae 流内错误", false, 400);
  }
};
function classifySoloError(code) {
  if (code === 1005) return new UpstreamError("rate_limit", "套餐额度耗尽", true, 429);
  if (code === 4017) {
    return new UpstreamError(
      "rate_limit",
      "账号临时限制(上游 4017),已切换到其它账号",
      true,
      429
    );
  }
  if (code === 4001 || code === 4002) return new UpstreamError("bad_request", "模型配置错误", false, 400);
  if (code === 401 || code === 403) return new UpstreamError("auth", "账号已失效", false, 401);
  if (code === 4008 || code === 4011 || code === 429) return new UpstreamError("rate_limit", "请求过于频繁", true, 429);
  if (code >= 500) return new UpstreamError("upstream", "上游错误", true, code);
  return new UpstreamError("bad_request", "请求错误", false, 400);
}
function prepareTraeRequest(w) {
  const url = resolveChatUrl(w.baseUrl, w.region, w.extra);
  const sessionKey = (typeof w.req.prompt_cache_key === "string" && w.req.prompt_cache_key !== "" ? w.req.prompt_cache_key : void 0) ?? (typeof w.extra?.["session_id"] === "string" && w.extra["session_id"] !== "" ? w.extra["session_id"] : void 0);
  const body = buildUpstreamBody(
    w.req.model,
    w.req.messages,
    w.identity,
    {
      temperature: w.req.temperature,
      max_tokens: w.req.max_tokens,
      tools: w.req.tools,
      tool_choice: w.req.tool_choice,
      reasoning_effort: w.req.reasoning_effort,
      sessionKey
    },
    w.requestId
  );
  return { url, body };
}

// core/connectors/checkin.ts
var CheckinError = class extends Error {
  kind = "checkin";
  constructor(message) {
    super(message);
    this.name = "CheckinError";
  }
};
var CheckinRegionError = class extends CheckinError {
  kind = "region";
  constructor(message) {
    super(message);
    this.name = "CheckinRegionError";
  }
};
var TRAE_PAY_BASE_CN = "https://api.trae.cn";
var TRAE_CHECKIN_STATUS_PATH = "/trae/api/v2/ug/checkin_credits/status";
var TRAE_CHECKIN_CLAIM_PATH = "/trae/api/v2/ug/checkin_credits/claim";
var TRAE_CODE_NO_DEVICE = 9004;
var TRAE_CODE_DEVICE_ALREADY = 9095;
var TRAE_CODE_AUTH_FAILED = 1001;
var TRAE_CODE_CHECKIN_REFUSED = 4014;
var TRAE_AUTH_HINTS = [
  "not able to authenticate",
  "unable to authenticate",
  "authenticate you",
  "unauthorized",
  "登录失效",
  "重新登录"
];
function isTraeAuthFailure(code, message) {
  if (code === TRAE_CODE_AUTH_FAILED) return true;
  const m = (message ?? "").toLowerCase();
  return TRAE_AUTH_HINTS.some((h) => m.includes(h.toLowerCase()));
}
var TRAE_CHECKIN_TIMEOUT_MS = 15e3;
var TRAE_RETRYABLE_HINTS = [
  "参与用户太多",
  "稍后再试",
  "请稍后",
  "系统繁忙",
  "服务繁忙",
  "请求过于频繁",
  "too many",
  "try again",
  "later",
  "busy"
];
var TRAE_NON_RETRYABLE_CODES = /* @__PURE__ */ new Set([TRAE_CODE_NO_DEVICE, TRAE_CODE_DEVICE_ALREADY]);
var TRANSIENT_ERROR_HINTS = [
  "超时",
  "timeout",
  "连接",
  "connection",
  "econnreset",
  "socket",
  "http 429",
  "http 500",
  "http 502",
  "http 503",
  "http 504"
];
function isRetryableCheckinFailure(message, code) {
  if (typeof code === "number" && Number.isFinite(code) && TRAE_NON_RETRYABLE_CODES.has(code)) {
    return false;
  }
  const m = (message ?? "").toLowerCase();
  if (m === "") return false;
  return TRAE_RETRYABLE_HINTS.some((h) => m.includes(h.toLowerCase()));
}
function isTransientCheckinError(err) {
  const m = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return TRANSIENT_ERROR_HINTS.some((h) => m.includes(h));
}
var DEFAULT_CHECKIN_RETRY = {
  attempts: 2,
  baseDelayMs: 5e3,
  maxDelayMs: 2e4,
  jitterRatio: 0.3
};
function checkinBackoffMs(attempt, p = {}) {
  const base = p.baseDelayMs ?? DEFAULT_CHECKIN_RETRY.baseDelayMs;
  const max = p.maxDelayMs ?? DEFAULT_CHECKIN_RETRY.maxDelayMs;
  const ratio = p.jitterRatio ?? DEFAULT_CHECKIN_RETRY.jitterRatio;
  const step = Math.max(0, attempt);
  const raw = Math.min(max, base * Math.pow(2, step));
  return Math.round(Math.min(max, raw + raw * ratio * Math.random()));
}
async function defaultSleep(ms) {
  await new Promise((r) => setTimeout(r, ms));
}
function traeCheckinHeaders(token, device_id) {
  const headers = {
    Authorization: `Cloud-IDE-JWT ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0",
    Origin: "https://www.trae.cn",
    Referer: "https://www.trae.cn/"
  };
  if (device_id && device_id.length > 0) {
    headers["x-device-id"] = device_id;
  }
  return headers;
}
function isNumber(v) {
  return typeof v === "number" && !Number.isNaN(v);
}
function parseTraeStatus(payload) {
  if (typeof payload !== "object" || payload === null) {
    return {
      checked_in: false,
      credits: 0,
      enable: true,
      did_checked_in: false,
      extra_credits: null,
      code: null,
      message: ""
    };
  }
  const p = payload;
  return {
    checked_in: p["checked_in"] === true,
    credits: isNumber(p["credits"]) ? p["credits"] : 0,
    enable: p["enable"] !== false,
    did_checked_in: p["did_checked_in"] === true,
    extra_credits: isNumber(p["extra_credits"]) && p["extra_credits"] > 0 ? p["extra_credits"] : null,
    code: isNumber(p["code"]) ? p["code"] : null,
    message: typeof p["message"] === "string" ? p["message"] : ""
  };
}
function parseTraeClaim(payload) {
  if (typeof payload !== "object" || payload === null) {
    return { claimed: false, code: -1, message: "claim 应答不是 JSON 对象" };
  }
  const p = payload;
  const code = isNumber(p["code"]) ? p["code"] : -1;
  return {
    claimed: code === 0,
    code,
    message: typeof p["message"] === "string" ? p["message"].slice(0, 200) : ""
  };
}
async function rawPost(fetchFn, url, headers, timeoutMs) {
  let resp;
  try {
    resp = await fetchFn(url, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new CheckinError(`签到请求超时(${timeoutMs}ms)`);
    }
    throw new CheckinError(`签到请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  let text;
  try {
    text = await resp.text();
  } catch (err) {
    throw new CheckinError(`签到应答读取失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { status: resp.status, text };
}
function requireCNCheckinAccount(account, action = "签到") {
  const region = (account.region ?? "").toString().trim().toLowerCase();
  if (region && region !== "cn") {
    throw new CheckinRegionError(
      `${action}:国际版(区域 ${region})没有签到功能 —— 国际版是订阅制,额度走 payStatus 接口。`
    );
  }
}
function resolveTraeDevice(account) {
  const fromExtra = account.extra?.["device_id"];
  if (typeof fromExtra === "string" && fromExtra.trim() !== "") return fromExtra.trim();
  const explicit = account.device_id;
  if (typeof explicit === "string" && explicit.trim() !== "") return explicit.trim();
  return resolve_identity(account.token, {}).device_id;
}
async function traeCheckinStatus(account, opts = {}) {
  requireCNCheckinAccount(account, "签到状态");
  const deviceId = resolveTraeDevice(account);
  const base = (opts.baseUrl ?? TRAE_PAY_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${TRAE_CHECKIN_STATUS_PATH}`;
  const r = await rawPost(
    opts.fetchFn ?? fetch,
    url,
    traeCheckinHeaders(account.token, deviceId),
    opts.timeoutMs ?? TRAE_CHECKIN_TIMEOUT_MS
  );
  if (r.status < 200 || r.status >= 300) {
    throw new CheckinError(`trae 签到端点 ${TRAE_CHECKIN_STATUS_PATH} 返回 HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  }
  let payload;
  try {
    payload = JSON.parse(r.text);
  } catch (err) {
    throw new CheckinError(`trae 签到应答不是合法 JSON:${err instanceof Error ? err.message : String(err)}`);
  }
  return parseTraeStatus(payload);
}
async function traeCheckinClaim(account, opts) {
  const confirm = opts.confirm === true;
  requireCNCheckinAccount(account, "签到");
  const status = await traeCheckinStatus(account, opts);
  const base = { provider: "trae", username: account.username, index: account.index };
  const settled = (over) => ({ attempts: 0, retries: 0, ...base, ...over });
  if (status.enable === false) {
    if (status.code === TRAE_CODE_CHECKIN_REFUSED) {
      return settled({
        claimed: false,
        enabled: false,
        would_claim: false,
        auth_failed: true,
        code: status.code,
        message: `上游拒绝该账号参与签到(上游 code ${TRAE_CODE_CHECKIN_REFUSED}${status.message ? `:${status.message}` : ""}) —— 额度查询仍正常,说明**不是登录失效**;疑为账号级限制或签到资格不符,请在 Trae 官方客户端确认该账号能否签到,或改用其他账号`,
        checkin: status
      });
    }
    if (isTraeAuthFailure(status.code, status.message)) {
      return settled({
        claimed: false,
        enabled: false,
        would_claim: false,
        auth_failed: true,
        code: status.code,
        message: `登录已失效(上游 code ${status.code ?? "?"}${status.message ? `:${status.message}` : ""}) —— 请在 Trae 客户端重新登录后重新导入账号`,
        checkin: status
      });
    }
    const detail = status.code !== null && status.code !== 0 || status.message !== "" ? `(上游 code ${status.code ?? "?"}${status.message ? `:${status.message}` : ""})` : "";
    return settled({
      claimed: false,
      enabled: false,
      would_claim: false,
      code: status.code,
      message: `该账号未启用签到${detail}`,
      checkin: status
    });
  }
  if (status.checked_in) {
    return settled({ claimed: false, enabled: true, would_claim: false, already_checked_in: true, code: null, message: "今日已签到", checkin: status });
  }
  if (status.did_checked_in) {
    return settled({
      claimed: false,
      enabled: true,
      would_claim: false,
      device_checked_in: true,
      code: TRAE_CODE_DEVICE_ALREADY,
      // ⚠️ 文案要说清**这是设备级限制**(2026-11-10 实测):上游按设备放行每日签到,
      // 同一台机器上多账号时只有第一个能签,其余一律 9095。
      // 写成「本设备今日已签」+ 原因,用户才知道该等明天、而不是反复重试。
      message: `本设备今日已签到(上游 code ${TRAE_CODE_DEVICE_ALREADY}) —— trae 按**设备**放行每日签到:同一台机器上的多个账号,一天只有第一个能签上`,
      checkin: status
    });
  }
  if (!confirm) {
    return settled({ claimed: false, enabled: true, would_claim: true, code: null, message: "今日可签到;需显式确认(confirm=True)才会领取", checkin: status });
  }
  const deviceId = resolveTraeDevice(account);
  const baseUrl = (opts.baseUrl ?? TRAE_PAY_BASE_CN).replace(/\/+$/, "");
  const claimUrl = `${baseUrl}${TRAE_CHECKIN_CLAIM_PATH}`;
  const policy = opts.retry === null ? null : opts.retry ?? DEFAULT_CHECKIN_RETRY;
  const maxAttempts = policy === null ? 1 : Math.max(1, Math.trunc(policy.attempts ?? DEFAULT_CHECKIN_RETRY.attempts));
  const sleep = policy?.sleepFn ?? defaultSleep;
  const postClaim = async () => {
    const r = await rawPost(
      opts.fetchFn ?? fetch,
      claimUrl,
      traeCheckinHeaders(account.token, deviceId),
      opts.timeoutMs ?? TRAE_CHECKIN_TIMEOUT_MS
    );
    if (r.status < 200 || r.status >= 300) {
      throw new CheckinError(`trae 签到端点 ${TRAE_CHECKIN_CLAIM_PATH} 返回 HTTP ${r.status}: ${r.text.slice(0, 300)}`);
    }
    let payload;
    try {
      payload = JSON.parse(r.text);
    } catch (err) {
      throw new CheckinError(`trae 签到应答不是合法 JSON:${err instanceof Error ? err.message : String(err)}`);
    }
    return parseTraeClaim(payload);
  };
  let parsed = null;
  let lastError = null;
  let tries = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(checkinBackoffMs(attempt - 1, policy ?? void 0));
      tries += 1;
    }
    try {
      parsed = await postClaim();
    } catch (err) {
      lastError = err;
      if (!(err instanceof CheckinError) || !isTransientCheckinError(err)) break;
      continue;
    }
    lastError = null;
    if (parsed.claimed) break;
    if (!isRetryableCheckinFailure(parsed.message, parsed.code)) break;
  }
  if (parsed === null) {
    throw lastError instanceof Error ? lastError : new CheckinError(String(lastError ?? "trae 领取失败"));
  }
  const attemptsMade = tries + 1;
  if (!parsed.claimed) {
    const retried = tries > 0 ? `(已重试 ${tries} 次仍失败)` : "";
    return settled({
      claimed: false,
      enabled: true,
      would_claim: false,
      code: parsed.code,
      message: `${parsed.message || "上游拒绝领取"}${retried}`,
      checkin: status,
      attempts: attemptsMade,
      retries: tries
    });
  }
  let fresh = status;
  try {
    fresh = await traeCheckinStatus(account, opts);
  } catch {
  }
  const got = fresh.credits > 0 ? `领取成功,当前积分 ${fresh.credits}` : "领取成功";
  return settled({
    claimed: true,
    enabled: true,
    would_claim: false,
    code: 0,
    message: parsed.message || got,
    checkin: fresh,
    attempts: attemptsMade,
    retries: tries
  });
}

// core/connectors/stream-aggregate.ts
function normalizeUsageInts(usage) {
  const prompt = toIntOrZero(usage?.prompt_tokens);
  const completion = toIntOrZero(usage?.completion_tokens);
  const totalRaw = toIntOrZero(usage?.total_tokens);
  const out = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: totalRaw > 0 ? totalRaw : prompt + completion
  };
  const completionDetails = usage?.completion_tokens_details;
  if (isMapping(completionDetails) && Object.keys(completionDetails).length > 0) {
    out.completion_tokens_details = normalizeDetails(completionDetails);
  }
  const promptDetails = usage?.prompt_tokens_details;
  if (isMapping(promptDetails) && Object.keys(promptDetails).length > 0) {
    out.prompt_tokens_details = normalizeDetails(promptDetails);
  }
  return out;
}
function toIntOrZero(v) {
  return typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : 0;
}
function isMapping(v) {
  return typeof v === "object" && v !== null && !Array.isArray(v);
}
function normalizeDetails(details) {
  const out = {};
  for (const [k, v] of Object.entries(details)) {
    out[k] = typeof v === "number" && Number.isFinite(v) ? Math.trunc(v) : v;
  }
  return out;
}
function mergeToolCall(acc, order, raw) {
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) return;
  const r = raw;
  const idx = typeof r.index === "number" && Number.isInteger(r.index) ? r.index : 0;
  let slot = acc.get(idx);
  if (!slot) {
    slot = { id: null, type: "function", function: { name: "", arguments: "" } };
    acc.set(idx, slot);
    order.push(idx);
  }
  if (typeof r.id === "string" && r.id !== "" && slot.id === null) {
    slot.id = r.id;
  }
  const fn = r.function;
  if (typeof fn === "object" && fn !== null && !Array.isArray(fn)) {
    const f = fn;
    if (typeof f.name === "string" && f.name !== "" && slot.function.name === "") {
      slot.function.name = f.name;
    }
    if (typeof f.arguments === "string" && f.arguments !== "") {
      slot.function.arguments += f.arguments;
    }
  }
}
async function aggregateCompletion(chunks, options) {
  const { model, completionId, created } = options;
  const textParts = [];
  const reasoningParts = [];
  const toolCalls = /* @__PURE__ */ new Map();
  const order = [];
  let finishReason = null;
  let usage = null;
  for await (const chunk of chunks) {
    if (chunk.usage && typeof chunk.usage === "object") {
      usage = normalizeUsageInts(chunk.usage);
    }
    const choices = chunk.choices ?? [];
    if (choices.length === 0) continue;
    const choice = choices[0];
    if (typeof choice.finish_reason === "string" && choice.finish_reason !== "") {
      finishReason = choice.finish_reason;
    }
    const delta = choice.delta ?? {};
    if (typeof delta.content === "string" && delta.content !== "") {
      textParts.push(delta.content);
    }
    if (typeof delta.reasoning_content === "string" && delta.reasoning_content !== "") {
      reasoningParts.push(delta.reasoning_content);
    }
    for (const tc of delta.tool_calls ?? []) {
      mergeToolCall(toolCalls, order, tc);
    }
  }
  const message = {
    role: "assistant",
    content: textParts.join("") || null
  };
  if (reasoningParts.length > 0) {
    message.reasoning_content = reasoningParts.join("");
  }
  if (toolCalls.size > 0) {
    const suffix = completionId.replace(/^chatcmpl-/, "").slice(0, 8);
    message.tool_calls = order.map((i, n) => {
      const merged = toolCalls.get(i);
      return {
        id: merged.id ?? `call_${suffix}_${n}`,
        type: "function",
        function: merged.function
      };
    });
  }
  return {
    id: completionId,
    object: "chat.completion",
    created,
    model,
    choices: [
      {
        index: 0,
        message,
        finish_reason: finishReason ?? (toolCalls.size > 0 ? "tool_calls" : "stop")
      }
    ],
    usage: usage ?? void 0
  };
}

// core/collector/catalog.ts
import { randomBytes as randomBytes5 } from "node:crypto";

// core/connectors/workbuddy.ts
import { createHash as createHash3, randomBytes as randomBytes2, randomUUID as randomUUID2 } from "node:crypto";

// core/collector/quota.ts
import { randomBytes as randomBytes4 } from "node:crypto";

// core/connectors/minimax-wire.ts
import { createHash as createHash4 } from "node:crypto";

// core/connectors/minimax-signin.ts
import { createHash as createHash5, randomBytes as randomBytes3 } from "node:crypto";

// core/connectors/codearts.ts
var CODEARTS_IMAGE_COMPRESS = {
  enabled: true,
  maxDim: 1568,
  maxTotalBytes: 6 * 1024 * 1024
};
var CODEARTS_IDENTITY = {
  pluginName: "codemate_vscode",
  pluginVersion: "26.9.902",
  ideName: "VSCode",
  ideVersion: "26.9.902",
  appId: "CodeAgent3.0",
  language: "zh-cn",
  clientType: "IDE",
  functionName: "agent-general"
};
function hexOf(bytes) {
  const buf = new Uint8Array(bytes);
  for (let i = 0; i < bytes; i += 1) buf[i] = Math.floor(Math.random() * 256);
  return Array.from(buf, (b) => b.toString(16).padStart(2, "0")).join("");
}
function codeartsSessionId(accessKey, domainId) {
  const seed = `${domainId ?? ""}|${accessKey}`;
  let h = 2166136261;
  for (let i = 0; i < seed.length; i += 1) {
    h ^= seed.charCodeAt(i);
    h = Math.imul(h, 16777619) >>> 0;
  }
  return `ses_${h.toString(16).padStart(8, "0")}${accessKey.slice(-4).toLowerCase()}`;
}
function codeartsIdentityHeaders(input) {
  const headers = {
    "content-type": "application/json",
    accept: "application/json",
    "plugin-name": CODEARTS_IDENTITY.pluginName,
    "plugin-version": CODEARTS_IDENTITY.pluginVersion,
    "ide-name": CODEARTS_IDENTITY.ideName,
    "ide-version": CODEARTS_IDENTITY.ideVersion,
    "app-id": CODEARTS_IDENTITY.appId,
    "X-Language": CODEARTS_IDENTITY.language,
    "X-Requested-With": "XMLHttpRequest",
    "x-ot-client-type": CODEARTS_IDENTITY.clientType,
    "x-ot-function": CODEARTS_IDENTITY.functionName,
    "x-ot-session-id": codeartsSessionId(input.accessKey, input.domainId),
    "user-session-id": codeartsSessionId(input.accessKey, input.domainId),
    "x-ot-trace-id": hexOf(16),
    "x-ot-span-id": hexOf(8),
    "x-snap-traceid": hexOf(16),
    "user-msg-id": `msg_${hexOf(8)}`,
    "created-time": new Date(input.now ?? Date.now()).toISOString()
  };
  if (input.model !== void 0 && input.model !== "") {
    headers["model-id"] = input.model;
    headers["model-name"] = input.model;
  }
  return headers;
}
var CODEARTS_CREDENTIAL_CODES = [
  "APIG.0301",
  "APIG.0303",
  // 2026-11-25 实测：AK 被 IAM 停用（不是删除）时上游回 400 + APIG.0602
  // "the access key is inactive"——也是凭据类故障，必须计入账号故障。
  "APIG.0602",
  "STS5.1804",
  "STS5.1806",
  "invalid_grant"
];
var CODEARTS_TRANSIENT_CODES = ["TM.00001041"];
function statusFromCode(code) {
  if (code === null || code === void 0) return 400;
  const segs = String(code).trim().split(".");
  const tail = segs[segs.length - 1] ?? "";
  const n = Number(tail);
  if (Number.isInteger(n) && n >= 400 && n <= 599) return n;
  return 400;
}
function codeartsErrorOf(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const rec = body;
  const rawCode = rec["error_code"] ?? rec["errorCode"] ?? rec["code"];
  if (rawCode === void 0 || rawCode === null) {
    if (typeof rec["code"] === "number" && rec["code"] !== 0) {
      const code2 = String(rec["code"]);
      return {
        code: code2,
        message: String(rec["error_msg"] ?? rec["message"] ?? rec["msg"] ?? "上游业务错误"),
        status: statusFromCode(code2)
      };
    }
    return null;
  }
  const code = String(rawCode);
  if (code === "0" || code === "") return null;
  const details = rec["details"];
  const detailMsg = Array.isArray(details) && details.length > 0 && typeof details[0] === "object" ? String(details[0]["error_msg"] ?? "") : "";
  const message = String(
    detailMsg || rec["error_msg"] || rec["errorMsg"] || rec["message"] || rec["msg"] || "上游业务错误"
  );
  return { code, message, status: statusFromCode(code) };
}
function codeartsProxyRefusalOf(body) {
  if (body === null || typeof body !== "object" || Array.isArray(body)) return null;
  const rec = body;
  const err = rec["error"];
  if (err === null || typeof err !== "object" || Array.isArray(err)) return null;
  const e = err;
  const code = typeof e["code"] === "string" ? e["code"] : "";
  const type = typeof e["type"] === "string" ? e["type"] : "";
  if (!`${code} ${type}`.toLowerCase().includes("resign")) return null;
  const message = String(e["message"] ?? e["msg"] ?? "上游代理拒收签名请求");
  return { code: code || type || "proxy_resign_refused", message };
}
var CODEARTS_BODY_SNIPPET_MAX = 300;
function codeartsBodySnippet(body, max = CODEARTS_BODY_SNIPPET_MAX) {
  let text;
  if (typeof body === "string") {
    text = body;
  } else if (body === void 0 || body === null) {
    text = "";
  } else {
    try {
      const json = JSON.stringify(body);
      text = typeof json === "string" ? json : String(body);
    } catch {
      text = String(body);
    }
  }
  const cleaned = text.replace(/[\u0000-\u001f\u007f]+/g, " ").replace(/\s+/g, " ").trim();
  if (cleaned === "") return "（响应体为空）";
  return cleaned.length > max ? `${cleaned.slice(0, max)}…` : cleaned;
}
function codeartsErrorKind(code, status) {
  const c = String(code);
  if (CODEARTS_CREDENTIAL_CODES.includes(c)) return "auth";
  if (CODEARTS_TRANSIENT_CODES.includes(c)) return "rate_limit";
  if (status === 429) return "rate_limit";
  if (status >= 500) return "upstream";
  if (status === 401 || status === 403) return "auth";
  return "bad_request";
}
function requireCodeartsKeys(creds) {
  const c = creds ?? {};
  const accessKey = typeof c.accessKey === "string" ? c.accessKey.trim() : "";
  const secretKey = typeof c.secretKey === "string" ? c.secretKey.trim() : "";
  if (accessKey === "" || secretKey === "") {
    throw new UpstreamError(
      "auth",
      "CodeArts 凭据不完整：需要 accessKey + secretKey（请重新登录 CodeArts）",
      false,
      401
    );
  }
  return { accessKey, secretKey };
}
var CodeartsAdapter = class {
  vendorId = "codearts";
  async getToken(creds) {
    const c = creds ?? {};
    const { accessKey } = requireCodeartsKeys(c);
    const expiresAt = typeof c.expiresAtMs === "number" && Number.isFinite(c.expiresAtMs) ? Math.floor(c.expiresAtMs / 1e3) : Math.floor(Date.now() / 1e3) + 2 * 60 * 60;
    return {
      accessToken: accessKey,
      expiresAt,
      ...typeof c.refreshToken === "string" && c.refreshToken !== "" ? { refreshToken: c.refreshToken } : {}
    };
  }
  decorateRequest(base, _token, creds) {
    const c = creds ?? {};
    const { accessKey } = requireCodeartsKeys(c);
    const headers = codeartsIdentityHeaders({
      accessKey,
      ...typeof c.domainId === "string" ? { domainId: c.domainId } : {}
    });
    return { headers: { ...headers, ...base.headers } };
  }
  /**
   * 错误分类。
   *
   * 上游用 `200 + error_code` 表达失败，所以**先看业务码、再看 HTTP 状态**：
   * 只看状态码会把「参数越界」当账号故障、把「并发上限」当封号。
   */
  classifyError(httpStatus, body, _headers) {
    const biz = codeartsErrorOf(body);
    const code = biz?.code ?? "";
    const status = biz ? biz.status : httpStatus;
    const raw = upstreamRawResponse(httpStatus, body);
    if (biz) {
      const kind = codeartsErrorKind(code, status);
      const retryable = kind === "rate_limit" || kind === "upstream" || kind === "timeout";
      return new UpstreamError(kind, `CodeArts 上游错误 ${code}: ${biz.message}`, retryable, status, void 0, raw);
    }
    const refusal = codeartsProxyRefusalOf(body);
    if (refusal) {
      return new UpstreamError(
        "upstream",
        `CodeArts 请求被上游代理拒收（签名覆盖请求体，代理无法重签）：${refusal.code} ${refusal.message} —— 这不是 AK/SK 鉴权失败，无需更换凭据；请在上下文压缩代理上开启 sdk-hmac-sha256 的 passthrough，或把 codearts 账号注册进宿主凭据服务以便代理重签`,
        false,
        httpStatus,
        void 0,
        raw
      );
    }
    if (httpStatus >= 200 && httpStatus < 300) {
      return new UpstreamError("upstream", "CodeArts 上游返回成功", false, httpStatus, void 0, raw);
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new UpstreamError(
        "auth",
        `CodeArts AK/SK 鉴权失败（上游 HTTP ${httpStatus}）：请检查 accessKey/secretKey 是否正确、是否被禁用或轮换；若用的是 STS 临时凭据请重新导入（含 securityToken）。注意：若上游响应体不是华为云的错误格式，也可能是中间代理拒收了这条签名请求 —— 那种情况下凭据本身没问题，换凭据无用；上游响应：${codeartsBodySnippet(body)}`,
        false,
        httpStatus,
        void 0,
        raw
      );
    }
    if (httpStatus === 429) {
      return new UpstreamError(
        "rate_limit",
        `CodeArts 上游限流（HTTP 429）：${codeartsBodySnippet(body)}`,
        true,
        httpStatus,
        void 0,
        raw
      );
    }
    if (httpStatus >= 500) {
      return new UpstreamError(
        "upstream",
        `CodeArts 上游 ${httpStatus}：${codeartsBodySnippet(body)}`,
        true,
        httpStatus,
        void 0,
        raw
      );
    }
    return new UpstreamError(
      "bad_request",
      `CodeArts 请求被拒（HTTP ${httpStatus}）：${codeartsBodySnippet(body)}`,
      false,
      httpStatus,
      void 0,
      raw
    );
  }
};
var CODEARTS_ADAPTER = new CodeartsAdapter();

// core/connectors/codearts-sign.ts
import { createHash as createHash6, createHmac } from "node:crypto";

// core/collector/quota.ts
var QuotaError = class extends Error {
  kind = "quota";
  constructor(message) {
    super(message);
    this.name = "QuotaError";
  }
};
function number_of(value) {
  if (typeof value === "boolean" || value === null || value === void 0) return null;
  if (typeof value === "number") {
    return Number.isFinite(value) ? value : null;
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (text === "") return null;
    const n = Number(text);
    return Number.isFinite(n) ? n : null;
  }
  return null;
}
function to_epoch_seconds(value) {
  const num = number_of(value);
  if (num !== null) {
    if (num >= 1e11) return Math.round(num / 1e3);
    return Math.round(num);
  }
  if (typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return Math.round(d.getTime() / 1e3);
  }
  return null;
}
var TRAE_PAY_BASE = "https://api.trae.cn";
var TRAE_USAGE_PATH = "/trae/api/v2/pay/web_user_ent_usage";
var TRAE_PAY_STATUS_PATH = "/trae/api/v1/pay/ide_user_pay_status";
var TRAE_QUOTA_TIMEOUT_MS = 15e3;
var TRAE_ORIGIN = "https://www.trae.cn";
function earliest_expiry(packs) {
  const out = [];
  let best = null;
  const list = Array.isArray(packs) ? packs : [];
  for (const pack of list) {
    if (typeof pack !== "object" || pack === null) continue;
    const p = pack;
    const base = p["entitlement_base_info"] ?? {};
    const quota = base["quota"] ?? {};
    const usage = p["usage"] ?? {};
    const end_s = to_epoch_seconds(base["end_time"]);
    const limit = number_of(quota["credits_limit"]);
    const used = number_of(usage["credits_amount"]) ?? 0;
    const name = typeof base["name"] === "string" && base["name"] !== "" ? base["name"] : typeof p["display_desc"] === "string" ? String(p["display_desc"]) : "(未命名)";
    if (limit === null || limit <= 0) continue;
    const remain = Math.max(0, limit - used);
    const counts = remain > 0;
    if (counts && end_s !== null && end_s > 0) {
      if (best === null || end_s < best) best = end_s;
    }
    out.push({
      name,
      limit: Math.round(limit * 1e4) / 1e4,
      used: Math.round(used * 1e4) / 1e4,
      remain: Math.round(remain * 1e4) / 1e4,
      expires_at: end_s,
      counts_for_expiry: counts
    });
  }
  return { expires_at: best, packs: out };
}
function parse_trae_usage(data, credentialKey, fetched_at) {
  const packsRaw = data["user_entitlement_pack_list"];
  const summary = data["usage_summary"] ?? {};
  const total = number_of(summary["total_amount"]);
  const consumed = number_of(summary["consumed_amount"]);
  const { expires_at, packs } = earliest_expiry(packsRaw);
  let remaining = null;
  let limit = null;
  if (total !== null) {
    limit = Math.round(total);
    const spent = consumed !== null ? consumed : 0;
    remaining = Math.round(Math.max(0, total - spent));
  }
  if (remaining === null) {
    let fallback_limit = 0;
    let fallback_left = 0;
    for (const p of packs) {
      fallback_limit += p.limit ?? 0;
      fallback_left += p.remain ?? 0;
    }
    if (fallback_limit > 0) {
      remaining = Math.round(fallback_left);
      limit = Math.round(fallback_limit);
    }
  }
  return {
    credentialKey,
    remaining,
    limit,
    expires_at,
    fetched_at,
    packs,
    error: null
  };
}
function parse_trae_pay_status(data, credentialKey, fetched_at) {
  const trial = data["trial_status"] ?? {};
  const expires_s = to_epoch_seconds(trial["trial_end_time"]);
  const expires_at = expires_s !== null && expires_s > 0 ? expires_s : null;
  const status = typeof trial["trial_status"] === "string" ? trial["trial_status"] : typeof data["status"] === "string" ? String(data["status"]) : "";
  return {
    credentialKey,
    remaining: null,
    limit: null,
    expires_at,
    fetched_at,
    packs: [{
      name: "订阅试用",
      limit: null,
      used: null,
      remain: null,
      expires_at,
      counts_for_expiry: false,
      extra: { kind: "trial", status }
    }],
    error: null
  };
}
function traeQuotaHeaders(token, extras) {
  const identity = resolve_identity(token, extras ?? {});
  const requestId = randomBytes4(16).toString("hex");
  const headers = build_headers(token, identity, requestId);
  headers["Origin"] = TRAE_ORIGIN;
  headers["Referer"] = `${TRAE_ORIGIN}/`;
  headers["Accept"] = "application/json";
  return headers;
}
async function probe_trae_quota(account, opts = {}) {
  const region = (account.region ?? "cn").toString().trim().toLowerCase();
  const base = (opts.baseUrl ?? TRAE_PAY_BASE).replace(/\/+$/, "");
  const path = region === "cn" ? TRAE_USAGE_PATH : TRAE_PAY_STATUS_PATH;
  const url = `${base}${path}`;
  const body = region === "cn" ? JSON.stringify({ require_usage: true }) : "{}";
  const timeoutMs = opts.timeoutMs ?? TRAE_QUOTA_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? fetch;
  let resp;
  try {
    resp = await fetchFn(url, {
      method: "POST",
      headers: traeQuotaHeaders(account.token, account.extras),
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new QuotaError(`trae 额度查询超时(${timeoutMs}ms)`);
    }
    throw new QuotaError(`trae 额度查询连接失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  let text;
  try {
    text = await resp.text();
  } catch (err) {
    throw new QuotaError(`trae 额度响应读取失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (resp.status >= 400) {
    throw new QuotaError(`trae 计费接口 HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new QuotaError(`trae 额度响应不是 JSON(HTTP ${resp.status}): ${text.replace(/[^\x20-\x7e\u4e00-\u9fff\n]/g, "?").slice(0, 120)}`);
  }
  if (typeof parsed !== "object" || parsed === null) {
    throw new QuotaError("trae 额度响应不是对象");
  }
  const authCode = number_of(parsed["code"]);
  if (authCode === 1001) {
    const msg = String(parsed["message"] ?? "").slice(0, 200);
    throw new QuotaError(`trae 计费接口认证失败(code 1001): ${msg || "authenticate you"}`);
  }
  const fetched_at = Math.floor(Date.now() / 1e3);
  if (region === "cn") {
    return parse_trae_usage(parsed, account.credentialKey, fetched_at);
  }
  return parse_trae_pay_status(parsed, account.credentialKey, fetched_at);
}
var WORKBUDDY_WINDOW_MS = 100 * 365.25 * 86400 * 1e3;

// core/gateway/reasoning-effort.ts
var LADDER_RANK = {
  off: -1,
  low: 0,
  medium: 1,
  high: 2,
  max: 3
};
function canonicalEffort(name) {
  const n = name.trim().toLowerCase().replace(/[-_\s.]/g, "");
  if (n === "off" || n === "none" || n === "disabled" || n === "false" || n === "no") return "off";
  if (n === "low" || n === "minimal" || n === "min" || n === "light" || n === "thinkinglow") {
    return "low";
  }
  if (n === "medium" || n === "med" || n === "default" || n === "mid" || n === "thinkingmedium") {
    return "medium";
  }
  if (n === "high" || n === "thinkinghigh") return "high";
  if (n === "max" || n === "xhigh" || n === "ultra" || n === "extreme" || n === "highest" || n === "thinkingmax" || // trae 的目录用 `light` / `high` / `extra_high` 三档(2026-11-08 实测
  // `reasoning_effort_config.options`),`extra_high` 就是它的最高档。
  n === "extrahigh" || n === "veryhigh" || n === "superhigh") {
    return "max";
  }
  return null;
}
function orderRawLevels(list) {
  const seen = /* @__PURE__ */ new Set();
  const out = [];
  for (const item of list) {
    const raw = String(item ?? "").trim();
    if (raw === "") continue;
    const key = raw.toLowerCase();
    if (seen.has(key)) continue;
    const level = canonicalEffort(raw);
    if (level === null || level === "off") continue;
    seen.add(key);
    out.push({ raw, rank: LADDER_RANK[level] });
  }
  return out.sort((a, b) => a.rank - b.rank).map((e) => e.raw);
}

// core/gateway/model-catalog.ts
function reasoning_field_of(raw) {
  for (const key of [
    "reasoning",
    "reasoning_config",
    "reasoningConfig",
    "thinking",
    "thinking_config",
    "thinkingConfig",
    // trae wire 目录:`{"default_level":"high","options":["light","high","extra_high"],
    // "support_thinking":true}`(2026-11-08 实测 get_detail_param)
    "reasoning_effort_config",
    "reasoningEffortConfig"
  ]) {
    const v = raw[key];
    if (v !== void 0 && v !== null && typeof v !== "boolean") return v;
  }
  for (const key of ["reasoning_efforts", "supported_reasoning_efforts", "supportedReasoningEfforts"]) {
    const v = raw[key];
    if (typeof v === "string" && v.trim() !== "") {
      const parts = v.split(/[,，;；|]/).map((s) => s.trim()).filter(Boolean);
      return parts.length > 0 ? { supportedEfforts: parts } : null;
    }
    const list = Array.isArray(v) ? v : [];
    if (list.length > 0) {
      const parts = list.map((x) => String(x ?? "").trim()).filter(Boolean);
      if (parts.length > 0) return { supportedEfforts: parts };
    }
  }
  return null;
}
function reasoning_efforts_of(reasoning, supports_reasoning = void 0) {
  if (reasoning !== null && reasoning !== void 0) {
    const r = reasoning && typeof reasoning === "object" && !Array.isArray(reasoning) ? reasoning : {};
    if (r["support_thinking"] === false || r["supports_thinking"] === false) return [];
    const rawList = Array.isArray(r["supportedEfforts"]) && r["supportedEfforts"] || Array.isArray(r["supported_efforts"]) && r["supported_efforts"] || Array.isArray(r["options"]) && r["options"] || Array.isArray(r["efforts"]) && r["efforts"] || [];
    const levels = orderRawLevels(rawList.map((x) => String(x ?? "")));
    if (levels.length > 0) return levels;
    const single = String(r["effort"] ?? r["default_effort"] ?? r["defaultEffort"] ?? "").trim();
    return single ? orderRawLevels([single]) : [];
  }
  return supports_reasoning === true ? null : [];
}
function reasoning_allows_off_of(reasoning) {
  if (!reasoning || typeof reasoning !== "object" || Array.isArray(reasoning)) return null;
  const r = reasoning;
  const v = r["canDisableThinking"];
  if (v === true) return true;
  if (v === false) return false;
  const mandatory = r["mandatory"];
  if (mandatory === true) return false;
  if (mandatory === false) return true;
  const efforts = Array.isArray(r["supportedEfforts"]) && r["supportedEfforts"] || Array.isArray(r["supported_efforts"]) && r["supported_efforts"] || Array.isArray(r["options"]) && r["options"] || [];
  for (const raw of efforts) {
    const name = String(raw ?? "").trim().toLowerCase();
    if (name === "none" || name === "off" || name === "disabled" || name === "disable") return true;
  }
  const supportThinking = r["support_thinking"] ?? r["supports_thinking"];
  if (supportThinking === true) return false;
  if (supportThinking === false) return null;
  return null;
}

// core/connectors/astudio.ts
var ASTUDIO_QUIRKS = Object.freeze({
  systemField: "instructions",
  sendTools: true,
  imageShape: "string",
  effortShape: "reasoning_effort"
});
var exchangeTail = Promise.resolve("");

// core/collector/catalog.ts
var CatalogError = class extends Error {
  kind = "catalog";
  constructor(message) {
    super(message);
    this.name = "CatalogError";
  }
};
function positive_int(value) {
  const num = number_of(value);
  if (num === null || !Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}
function nonempty_str(value) {
  return typeof value === "string" ? value.trim() : "";
}
function rate_of(value, allowZero = false) {
  const num = number_of(value);
  if (num === null || !Number.isFinite(num) || num < 0) return null;
  if (num === 0 && !allowZero) return null;
  return num;
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}
function is_list(value) {
  return Array.isArray(value) ? value : [];
}
var CATALOG_TIMEOUT_MS = 8e3;
var TRAE_REMOTE_BASES = {
  cn: "https://solo.trae.cn/api/remote/v1",
  ai: "https://coresg-normal.trae.ai/api/remote/v1"
};
var TRAE_WIRE_PATH = "/api/ide/v1/get_detail_param";
var TRAE_WIRE_FUNCTIONS = {
  cn: ["solo_work_remote"],
  ai: ["solo_work_remote"]
};
var TRAE_REMOTE_FUNCTIONS = ["solo_work_remote"];
function trae_region_dressing(region) {
  if (region === "ai") {
    return {
      referer: "https://coresg-normal.trae.ai/",
      timezone: "Asia/Singapore",
      language: "en"
    };
  }
  return {
    referer: "https://solo.trae.cn/",
    timezone: "Asia/Shanghai",
    language: "zh-cn"
  };
}
function trae_wire_body(fn) {
  return {
    function: fn,
    config_names: null,
    need_prompt: false,
    current_config_info: null,
    poly_prompt: true,
    mode_type: null,
    agent_type: null
  };
}
function wire_credit_multiplier(config) {
  const raw = config["display_contact_config"];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const consumption = record(record(parsed)["consumption_rate"]);
  if (consumption["enable"] !== true) return null;
  return rate_of(record(consumption["data"])["rate"]);
}
function parse_trae_wire_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["config_name"]);
  if (!mid) return null;
  const display = record(raw["display_config"]);
  const details = raw["model_detail_list"];
  const detail = is_list(details).length > 0 ? record(is_list(details)[0]) : {};
  const tokens = record(raw["context_window_tokens"]);
  const context = positive_int(tokens["max"]) ?? positive_int(tokens["dev"]) ?? positive_int(detail["prompt_max_tokens"]);
  return {
    id: mid,
    name: nonempty_str(display["display_name"]) || mid,
    vision: raw["multimodal"] === true,
    context_window: context,
    max_output: positive_int(detail["max_tokens"]),
    rate: wire_credit_multiplier(raw),
    origin: "wire",
    callable: true,
    // trae 的能力字段散在 display_config 与 model_detail_list 里,字段名也没有共识,
    // 所以走通用探测(见 `reasoning_field_of`)—— 探不到就是 `[]`/`null`,不猜。
    reasoning_efforts: reasoning_efforts_of(
      reasoning_field_of(raw) ?? reasoning_field_of(display) ?? reasoning_field_of(detail)
    ),
    reasoning_allows_off: reasoning_allows_off_of(
      reasoning_field_of(raw) ?? reasoning_field_of(display) ?? reasoning_field_of(detail)
    )
  };
}
function parse_trae_remote_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["name"]);
  if (!mid) return null;
  const tokens = record(raw["context_window_tokens"]);
  const context = positive_int(tokens["max"]) ?? positive_int(tokens["dev"]);
  let features = {};
  if (typeof raw["features"] === "string") {
    try {
      features = record(JSON.parse(raw["features"]));
    } catch {
      features = {};
    }
  }
  const consumption = record(features["consumption_rate"]);
  const rate = consumption["enable"] === true ? rate_of(record(consumption["data"])["rate"]) : null;
  return {
    id: mid,
    name: nonempty_str(raw["display_name"]) || mid,
    vision: raw["multimodal"] === true,
    context_window: context,
    // 远程目录不给输出上限 —— 宁可空着也不猜。
    max_output: null,
    rate,
    origin: "remote",
    callable: false,
    reasoning_efforts: reasoning_efforts_of(reasoning_field_of(raw) ?? reasoning_field_of(features)),
    reasoning_allows_off: reasoning_allows_off_of(
      reasoning_field_of(raw) ?? reasoning_field_of(features)
    )
  };
}
function prefer_stronger(neu, old) {
  if (old === void 0) return neu;
  const newCtx = neu.context_window ?? 0;
  const oldCtx = old.context_window ?? 0;
  if (newCtx > oldCtx) return neu;
  if (newCtx === oldCtx && (neu.max_output ?? 0) > (old.max_output ?? 0)) return neu;
  return old;
}
function display_key(name) {
  return (name || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}
function merge_trae(remote, wire) {
  const wireByDisplay = /* @__PURE__ */ new Map();
  for (const entry of Object.values(wire)) {
    if (!wireByDisplay.has(display_key(entry.id))) wireByDisplay.set(display_key(entry.id), entry);
    if (!wireByDisplay.has(display_key(entry.name))) wireByDisplay.set(display_key(entry.name), entry);
  }
  const entries = [];
  for (const up of Object.values(remote)) {
    let hit = wire[up.id];
    if (hit === void 0) {
      hit = wireByDisplay.get(display_key(up.id)) ?? wireByDisplay.get(display_key(up.name));
    }
    if (hit === void 0) {
      entries.push({ ...up, callable: false });
      continue;
    }
    entries.push({
      id: hit.id,
      name: up.name || hit.name,
      vision: Boolean(up.vision || hit.vision),
      context_window: hit.context_window ?? up.context_window,
      max_output: hit.max_output ?? up.max_output,
      rate: hit.rate ?? up.rate,
      origin: "wire",
      callable: true,
      // ⚠️ 思考档位只在 wire 行里有(2026-11-08:`reasoning_effort_config`),
      // 合成时**必须带过来** —— 漏了它,「从上游获取思考强度」对 trae 永远是
      // 「上游没给档位」,尽管上游明明给了 light/high/extra_high。
      reasoning_efforts: hit.reasoning_efforts ?? up.reasoning_efforts,
      reasoning_allows_off: hit.reasoning_allows_off ?? up.reasoning_allows_off
    });
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return entries;
}
async function fetch_trae_catalog(account, opts = {}) {
  const region = normalize_region(account.region ?? void 0);
  const extras = account.extras ?? {};
  const identity = resolve_identity(account.token, extras);
  const chatBase = opts.baseUrl ?? account.baseUrl ?? resolve_api_base(void 0, region, extras);
  const warnings = [];
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const wireHeaders = build_headers(account.token, identity, randomBytes5(16).toString("hex"));
  wireHeaders["Accept"] = "application/json";
  const wire = {};
  for (const fn of TRAE_WIRE_FUNCTIONS[region] ?? TRAE_WIRE_FUNCTIONS.cn) {
    let payload;
    try {
      const res = await fetchFn(`${chatBase.replace(/\/+$/, "")}${TRAE_WIRE_PATH}`, {
        method: "POST",
        headers: wireHeaders,
        body: JSON.stringify(trae_wire_body(fn)),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
      payload = JSON.parse(await res.text());
    } catch (err) {
      warnings.push(`trae ${fn} 名单失败:${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const rows = record(payload)["config_info_list"];
    for (const raw of is_list(rows)) {
      const entry = parse_trae_wire_model(raw);
      if (entry === null) continue;
      wire[entry.id] = prefer_stronger(entry, wire[entry.id]);
    }
  }
  const remote = {};
  const dress = trae_region_dressing(region);
  const remoteHeaders = {
    Authorization: `Cloud-IDE-JWT ${account.token}`,
    Accept: "application/json",
    "x-trae-client-type": "web",
    "x-trae-user-timezone": dress.timezone,
    "x-preferenced-language": dress.language,
    Referer: dress.referer,
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
  };
  try {
    const base = TRAE_REMOTE_BASES[region] ?? TRAE_REMOTE_BASES.cn;
    const u = new URL(`${base.replace(/\/+$/, "")}/models`);
    u.searchParams.set("functions", TRAE_REMOTE_FUNCTIONS.join(","));
    const res = await fetchFn(u.toString(), { headers: remoteHeaders, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
    const payload = JSON.parse(await res.text());
    const groups = record(record(payload)["data"])["list"];
    for (const group of is_list(groups)) {
      for (const raw of is_list(record(group)["models"])) {
        const entry = parse_trae_remote_model(raw);
        if (entry === null) continue;
        remote[entry.id] = prefer_stronger(entry, remote[entry.id]);
      }
    }
  } catch (err) {
    warnings.push(`trae 远程目录失败:${err instanceof Error ? err.message : String(err)}`);
  }
  let entries;
  if (Object.keys(remote).length === 0 && Object.keys(wire).length > 0) {
    warnings.push(
      "trae 远程目录没取到,改用 chat 名单;这份清单可能含 IDE 内部条目(custom_model_*/search_agent_*)"
    );
    entries = Object.values(wire).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  } else {
    entries = merge_trae(remote, wire);
  }
  return {
    provider: "trae",
    entries,
    source: entries.length > 0 ? "api" : "empty",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings
  };
}

// core/plugin-protocol/builtin-factory.ts
function resetsAtOf(snapshot) {
  const at = snapshot.expires_at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : void 0;
}

// src/plugin-builtin-trae.ts
var PLUGIN_ID = "trae";
var TRAE_CHAT_PATH = "/api/agent/v3/llm_utils_chat";
function strOf(source, key) {
  const value = source[key];
  return typeof value === "string" ? value : "";
}
function numberOf(value) {
  return typeof value === "number" && Number.isFinite(value) ? value : void 0;
}
function accountViewOf(account) {
  const raw = account ?? {};
  return {
    access: strOf(raw, "access") || strOf(raw, "apiKey") || strOf(raw, "key"),
    username: strOf(raw, "username"),
    region: normalize_region(strOf(raw, "region")),
    userId: strOf(raw, "user_id") || strOf(raw, "uid"),
    deviceId: strOf(raw, "device_id"),
    machineId: strOf(raw, "machine_id"),
    raw
  };
}
function identityOf(view) {
  const extra = {};
  if (view.userId) extra["user_id"] = view.userId;
  if (view.deviceId) extra["device_id"] = view.deviceId;
  if (view.machineId) extra["machine_id"] = view.machineId;
  return resolve_identity(view.access, extra);
}
function identityExtraOf(view) {
  const extra = {};
  if (view.userId) extra["user_id"] = view.userId;
  if (view.deviceId) extra["device_id"] = view.deviceId;
  if (view.machineId) extra["machine_id"] = view.machineId;
  if (view.region) extra["region"] = view.region;
  return extra;
}
function fetchOf(options) {
  const candidate = options["fetch"];
  if (typeof candidate === "function") return candidate;
  return globalThis.fetch.bind(globalThis);
}
function headersToObject(headers) {
  if (!headers) return {};
  const out = {};
  new Headers(headers).forEach((value, key) => {
    out[key] = value;
  });
  return out;
}
function withoutAuthorization(headers) {
  const out = {};
  for (const [key, value] of Object.entries(headers)) {
    if (key.toLowerCase() === "authorization") continue;
    out[key] = value;
  }
  return out;
}
function dedupeHeaders(headers) {
  const out = {};
  const seen = /* @__PURE__ */ new Map();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    if (existing !== void 0) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}
function splitTraeDoneEvents(pairs) {
  const before = [];
  for (const [event, data] of pairs) {
    const decoded = decodeTraeEvent(event, data);
    if (decoded.kind === "done") return { before, done: true };
    before.push(decoded);
  }
  return { before, done: false };
}
async function* traeChunks(body, model, completionId) {
  const parser = new TraeSseParser();
  const builder = new TraeChunkBuilder(completionId, Math.floor(Date.now() / 1e3), model);
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const feed = (pairs) => {
    const events = pairs.map(([event, data]) => decodeTraeEvent(event, data));
    return builder.feed(events);
  };
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      const pairs = parser.push(decoder.decode(value, { stream: true }));
      const { before, done: sawDone } = splitTraeDoneEvents(pairs);
      for (const chunk of builder.feed(before)) yield chunk;
      if (sawDone) {
        for (const chunk of builder.finish()) yield chunk;
        void reader.cancel().catch(() => {
        });
        break;
      }
    }
    for (const chunk of feed(parser.finish())) yield chunk;
    for (const chunk of builder.finish()) yield chunk;
  } finally {
    try {
      reader.releaseLock();
    } catch {
    }
  }
}
function keepaliveFramesOf(encoder, events) {
  const frames = [];
  for (const ev of events) {
    if (ev.kind === "queue") {
      const position = typeof ev.position === "number" ? String(ev.position) : "?";
      frames.push(encoder.encode(`: trae queue position=${position}

`));
    } else if (ev.kind === "progress") {
      frames.push(encoder.encode(": trae waiting\n\n"));
    }
  }
  return frames;
}
function completionIdOf() {
  return `chatcmpl-${randomUUID3().replace(/-/g, "")}`;
}
function openAiChunkStream(body, model, signal) {
  const encoder = new TextEncoder();
  const reader = body.getReader();
  const decoder = new TextDecoder();
  const parser = new TraeSseParser();
  const builder = new TraeChunkBuilder(completionIdOf(), Math.floor(Date.now() / 1e3), model);
  let flushed = false;
  let controllerRef = null;
  const emit = (controller, chunks) => {
    for (const chunk of chunks) {
      controller.enqueue(encoder.encode(`data: ${JSON.stringify(chunk)}

`));
    }
  };
  const onAbort = () => {
    void reader.cancel().catch(() => {
    });
    controllerRef?.error(new DOMException("The operation was aborted.", "AbortError"));
  };
  if (signal) {
    if (signal.aborted) onAbort();
    else signal.addEventListener("abort", onAbort, { once: true });
  }
  return new ReadableStream({
    async pull(controller) {
      controllerRef = controller;
      if (signal?.aborted) {
        onAbort();
        return;
      }
      try {
        if (!flushed) {
          const { done, value } = await reader.read();
          if (done) {
            flushed = true;
            const tail = parser.finish();
            const tailEvents = tail.map(([event, data]) => decodeTraeEvent(event, data));
            for (const frame of keepaliveFramesOf(encoder, tailEvents)) controller.enqueue(frame);
            emit(controller, builder.feed(tailEvents));
            emit(controller, builder.finish());
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            return;
          }
          const pairs = parser.push(decoder.decode(value, { stream: true }));
          const { before, done: sawDone } = splitTraeDoneEvents(pairs);
          for (const frame of keepaliveFramesOf(encoder, before)) controller.enqueue(frame);
          emit(controller, builder.feed(before));
          if (sawDone) {
            flushed = true;
            emit(controller, builder.finish());
            controller.enqueue(encoder.encode("data: [DONE]\n\n"));
            controller.close();
            void reader.cancel().catch(() => {
            });
          }
          return;
        }
      } catch (err) {
        controller.error(err instanceof Error ? err : new Error(String(err)));
      }
    },
    cancel(reason) {
      if (signal) signal.removeEventListener("abort", onAbort);
      void reader.cancel(reason).catch(() => {
      });
    }
  });
}
async function pluginFetchOf(view, sessionIdOf, hostFetch) {
  const identity = identityOf(view);
  const baseUrl = REGION_BASES[view.region] ?? DEFAULT_API_BASE_CN;
  return async (_input, init) => {
    const rawBody = typeof init?.body === "string" ? init.body : "{}";
    let payload = {};
    try {
      payload = rawBody ? JSON.parse(rawBody) : {};
    } catch {
      payload = {};
    }
    const model = strOf(payload, "model");
    const streaming = payload["stream"] === true;
    const req = {
      model,
      messages: payload["messages"] ?? [],
      stream: streaming,
      temperature: numberOf(payload["temperature"]),
      max_tokens: numberOf(payload["max_tokens"]),
      tools: payload["tools"],
      tool_choice: payload["tool_choice"],
      reasoning_effort: typeof payload["reasoning_effort"] === "string" ? payload["reasoning_effort"] : void 0
    };
    const extra = identityExtraOf(view);
    const sessionId = sessionIdOf();
    if (sessionId) extra["session_id"] = sessionId;
    const { body } = prepareTraeRequest({
      req,
      identity,
      baseUrl,
      region: view.region,
      extra
    });
    const url = `${baseUrl.replace(/\/+$/, "")}${TRAE_CHAT_PATH}`;
    const headers = dedupeHeaders({
      ...withoutAuthorization(headersToObject(init?.headers)),
      // ⚠️ 覆盖桥给的 `Authorization: Bearer …`：trae 认的是 `Cloud-IDE-JWT`。
      ...build_headers(view.access, identity, randomUUID3())
    });
    const response = await hostFetch(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      ...init?.signal ? { signal: init.signal } : {}
    });
    if (!response.ok) return response;
    const contentType = response.headers.get("content-type") ?? "";
    if (!contentType.includes("text/event-stream")) return response;
    if (!response.body) return response;
    if (!streaming) {
      const completionId = completionIdOf();
      const completion = await aggregateCompletion(
        traeChunks(response.body, model, completionId),
        {
          model,
          completionId,
          created: Math.floor(Date.now() / 1e3)
        }
      );
      return new Response(JSON.stringify(completion), {
        status: 200,
        headers: { "content-type": "application/json" }
      });
    }
    return new Response(openAiChunkStream(response.body, model, init?.signal ?? void 0), {
      status: 200,
      headers: { "content-type": "text/event-stream", "cache-control": "no-cache" }
    });
  };
}
async function modelsOf(view, hostFetch) {
  const result = await fetch_trae_catalog(
    {
      provider: PLUGIN_ID,
      username: view.username,
      token: view.access,
      region: view.region,
      uid: view.userId,
      extras: identityExtraOf(view)
    },
    { fetchFn: hostFetch }
  );
  const out = {};
  for (const entry of result.entries) {
    out[entry.id] = {
      name: entry.name || entry.id,
      limit: {
        context: entry.context_window ?? void 0,
        output: entry.max_output ?? void 0
      },
      capabilities: { input: { image: entry.vision === true } }
    };
  }
  return out;
}
async function usageOf(view, hostFetch) {
  const snapshot = await probe_trae_quota(
    {
      credentialKey: `${PLUGIN_ID}/${view.username}`,
      provider: PLUGIN_ID,
      username: view.username,
      token: view.access,
      region: view.region,
      uid: view.userId,
      extras: identityExtraOf(view)
    },
    { fetchFn: hostFetch }
  );
  const limit = snapshot.limit;
  const remaining = snapshot.remaining;
  const used = limit !== null && limit > 0 && remaining !== null ? Math.max(0, Math.min(100, Math.round((limit - remaining) / limit * 100))) : null;
  const resetsAt = resetsAtOf(snapshot);
  return {
    windows: [
      {
        name: "额度",
        used,
        amount: remaining ?? void 0,
        limit: limit ?? void 0,
        ...resetsAt !== void 0 ? { resetsAt } : {}
      }
    ],
    signIn: "kept"
  };
}
async function checkinOf(view, hostFetch, settingOf) {
  const derivedDevice = settingOf?.(TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY) === "1" ? deriveTraeCheckinDeviceId(view.deviceId || view.machineId || "", view.username) : null;
  const account = {
    index: 0,
    username: view.username,
    token: view.access,
    region: view.region,
    // 派生开启时**两处都要覆盖**（resolveTraeDevice 的优先序是
    // extra.device_id > account.device_id > 按 token 派生），只改一处会被
    // 另一处盖回去；machine_id/user_id/region 等其余 extra 原样保留。
    device_id: derivedDevice ?? (view.deviceId || null),
    extra: derivedDevice ? { ...identityExtraOf(view), device_id: derivedDevice } : identityExtraOf(view)
  };
  const status = await traeCheckinStatus(account, { fetchFn: hostFetch });
  if (status.checked_in || status.did_checked_in) {
    return { outcome: "done", credit: status.credits, message: status.message || "今日已签到" };
  }
  const claim = await traeCheckinClaim(account, { confirm: true, fetchFn: hostFetch });
  return {
    outcome: claim.claimed ? "claimed" : "failed",
    credit: claim.checkin.credits,
    message: claim.message
  };
}
function server(_input, options = {}) {
  const hostFetch = fetchOf(options);
  const settingOf = typeof options["settingOf"] === "function" ? options["settingOf"] : null;
  const state = { sessionId: "" };
  const accountOf = async (getAuth) => {
    const snapshot = await getAuth();
    const view = accountViewOf(snapshot);
    if (!view.access) {
      throw new Error("[trae-plugin] 账号快照里没有 access token");
    }
    return view;
  };
  return {
    /** 静态描述：npm 决定线族（openai-compatible → chat）。 */
    config(cfg) {
      const providers = cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {};
      cfg["provider"] = providers;
      providers[PLUGIN_ID] = {
        name: "Trae IDE",
        npm: "@ai-sdk/openai-compatible",
        api: DEFAULT_API_BASE_CN
      };
    },
    auth: {
      /** 网关取凭据快照 → 造 IDE 身份的 fetch。 */
      async loader(getAuth) {
        const view = await accountOf(getAuth);
        return {
          baseURL: REGION_BASES[view.region] ?? DEFAULT_API_BASE_CN,
          fetch: await pluginFetchOf(view, () => state.sessionId, hostFetch)
        };
      },
      /** 面板额度。 */
      async usage(getAuth) {
        const view = await accountOf(getAuth);
        return usageOf(view, hostFetch);
      },
      /** 面板签到。 */
      async checkin(getAuth) {
        const view = await accountOf(getAuth);
        return checkinOf(view, hostFetch, settingOf);
      }
    },
    provider: {
      id: PLUGIN_ID,
      /** 面板模型目录。 */
      async models(_provider, ctx) {
        const snapshot = await ctx.auth;
        const view = accountViewOf(snapshot);
        if (!view.access) {
          throw new Error("[trae-plugin] 模型目录需要账号快照");
        }
        return modelsOf(view, hostFetch);
      }
    },
    /**
     * magpie 请求头链第四层（字面键名 `"chat.headers"`）：把 DSH 会话号留下来。
     *
     * 桥只在有 providerId 时调它；钩子异常会被桥吞掉（不影响请求）。
     */
    "chat.headers"(input) {
      if (typeof input?.sessionID === "string" && input.sessionID !== "") {
        state.sessionId = input.sessionID;
      }
    }
  };
}
var plugin_builtin_trae_default = {
  id: PLUGIN_ID,
  server
};
export {
  plugin_builtin_trae_default as default
};
//# sourceMappingURL=trae-magpie-plugin.mjs.map
