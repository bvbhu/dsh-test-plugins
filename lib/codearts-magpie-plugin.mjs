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

// core/connectors/codearts.ts
var CODEARTS_BASE_CN = "https://snap-access.cn-north-4.myhuaweicloud.com";
var CODEARTS_CHAT_PATH = "/api/v2/chat/completions";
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
import { createHash, createHmac } from "node:crypto";
function encodeRfc3986(value) {
  let out = "";
  for (const byte of Buffer.from(value, "utf8")) {
    const ch = String.fromCharCode(byte);
    if (/[A-Za-z0-9\-._~]/.test(ch)) {
      out += ch;
    } else {
      out += `%${byte.toString(16).toUpperCase().padStart(2, "0")}`;
    }
  }
  return out;
}
function canonicalUri(pathname) {
  const raw = pathname === "" ? "/" : pathname;
  const encoded = raw.split("/").map((seg) => encodeRfc3986(seg)).join("/");
  return encoded.endsWith("/") ? encoded : `${encoded}/`;
}
function canonicalQuery(search) {
  if (!search || search === "?") return "";
  const pairs = [];
  for (const part of search.replace(/^\?/, "").split("&")) {
    if (part === "") continue;
    const eq = part.indexOf("=");
    const k = eq < 0 ? part : part.slice(0, eq);
    const v = eq < 0 ? "" : part.slice(eq + 1);
    pairs.push([decodeURIComponent(k), decodeURIComponent(v)]);
  }
  pairs.sort((a, b) => a[0] === b[0] ? a[1] < b[1] ? -1 : a[1] > b[1] ? 1 : 0 : a[0] < b[0] ? -1 : 1);
  return pairs.map(([k, v]) => `${encodeRfc3986(k)}=${encodeRfc3986(v)}`).join("&");
}
function sha256Hex(data) {
  return createHash("sha256").update(data, "utf8").digest("hex");
}
function hmacSha256Hex(key, data) {
  return createHmac("sha256", key).update(data, "utf8").digest("hex");
}
function sdkDateOf(now = Date.now()) {
  const d = new Date(now);
  const p = (n, w = 2) => String(n).padStart(w, "0");
  return `${d.getUTCFullYear()}${p(d.getUTCMonth() + 1)}${p(d.getUTCDate())}T${p(d.getUTCHours())}${p(d.getUTCMinutes())}${p(d.getUTCSeconds())}Z`;
}
function defaultSignedHeaderNames(securityToken) {
  const names = ["host", "x-sdk-date"];
  if (securityToken) names.push("x-security-token");
  return names;
}
function buildCanonicalRequest(input) {
  const u = new URL(input.url);
  const method = input.method.toUpperCase();
  const lowerHeaders = {};
  for (const [k, v] of Object.entries(input.headers)) lowerHeaders[k.toLowerCase()] = v;
  if (!("host" in lowerHeaders)) lowerHeaders["host"] = u.host;
  const names = (input.signedNames ?? defaultSignedHeaderNames(lowerHeaders["x-security-token"])).map((n) => n.toLowerCase()).sort();
  const canonicalHeaders = names.map((n) => `${n}:${(lowerHeaders[n] ?? "").trim()}
`).join("");
  const signedHeaders = names.join(";");
  const bodySigned = method === "PUT" || method === "PATCH" || method === "POST";
  const payloadHash = sha256Hex(bodySigned && input.body ? input.body : "");
  return `${method}
${canonicalUri(u.pathname)}
${canonicalQuery(u.search)}
${canonicalHeaders}
${signedHeaders}
${payloadHash}`;
}
function buildStringToSign(sdkDate, canonicalRequest) {
  return `SDK-HMAC-SHA256
${sdkDate}
${sha256Hex(canonicalRequest)}`;
}
function signCodeartsRequest(opts) {
  const sdkDate = opts.sdkDate ?? sdkDateOf(opts.now);
  const headers = { ...opts.headers, "X-Sdk-Date": sdkDate };
  if (opts.securityToken) headers["X-Security-Token"] = opts.securityToken;
  const canonicalRequest = buildCanonicalRequest({
    method: opts.method,
    url: opts.url,
    headers,
    body: opts.body ?? null,
    ...opts.signedNames ? { signedNames: opts.signedNames } : {}
  });
  const stringToSign = buildStringToSign(sdkDate, canonicalRequest);
  const signature = hmacSha256Hex(opts.secretKey, stringToSign);
  const signedNames = (opts.signedNames ?? defaultSignedHeaderNames(opts.securityToken)).map((n) => n.toLowerCase()).sort();
  headers["Authorization"] = `SDK-HMAC-SHA256 Access=${opts.accessKey}, SignedHeaders=${signedNames.join(";")}, Signature=${signature}`;
  return { headers, signedHeaders: signedNames, canonicalRequest };
}

// core/connectors/codearts-ide.ts
import { createHash as createHash5 } from "node:crypto";

// core/connectors/trae-login.ts
import { createHash as createHash4, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes as randomBytes2 } from "node:crypto";
import { createServer } from "node:http";
import { hostname } from "node:os";

// core/connectors/discover.ts
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { createHash as createHash3 } from "node:crypto";

// core/connectors/trae.ts
import { createDecipheriv, createHash as createHash2, createSign, randomBytes } from "node:crypto";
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

// core/connectors/trae-login.ts
var TRAE_LOGIN_TIMEOUT_MS = 5 * 6e4;

// core/connectors/checkin.ts
var CheckinError = class extends Error {
  kind = "checkin";
  constructor(message) {
    super(message);
    this.name = "CheckinError";
  }
};

// core/connectors/codearts-ide.ts
var CODEARTS_IDE_DELIVERY_PATH = "/v1/ops/delivery?channel=IDE";
var CODEARTS_IDE_CLAIM_PATH = "/v1/ops/claim";
var CODEARTS_IDE_CONFIRM_PATH = "/v1/ops/confirm";
var CODEARTS_IDE_CHECKIN_TYPE = "USER_LOGIN";
var CODEARTS_IDE_CONFLICT_CODE = 40001;
var CODEARTS_IDE_SIGNED_STATUSES = /* @__PURE__ */ new Set(["CONFIRMED", "CONSUMED"]);
var CODEARTS_IDE_TIMEOUT_MS = 2e4;
function identityHeaders(account) {
  return {
    ...codeartsIdentityHeaders({
      accessKey: account.accessKey,
      ...account.domainId ? { domainId: account.domainId } : {}
    }),
    "Agent-Type": "PromptCenter"
  };
}
async function ideGet(account, path, label, opts) {
  const base = (opts.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const signed = signCodeartsRequest({
    accessKey: account.accessKey,
    secretKey: account.secretKey,
    ...account.securityToken ? { securityToken: account.securityToken } : {},
    method: "GET",
    url,
    headers: identityHeaders(account)
  });
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CODEARTS_IDE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchFn(url, { method: "GET", headers: signed.headers, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CheckinError(
      controller.signal.aborted ? `${label}超时(${timeoutMs}ms)` : `${label}连接失败: ${msg}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (!resp.ok) {
    throw new CheckinError(`${label} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`${label}响应不是 JSON(HTTP ${resp.status})`);
  }
}
async function idePost(account, path, body, label, opts) {
  const base = (opts.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const bodyText = JSON.stringify(body);
  const signed = signCodeartsRequest({
    accessKey: account.accessKey,
    secretKey: account.secretKey,
    ...account.securityToken ? { securityToken: account.securityToken } : {},
    method: "POST",
    url,
    headers: identityHeaders(account),
    body: bodyText
  });
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CODEARTS_IDE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchFn(url, { method: "POST", headers: signed.headers, body: bodyText, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CheckinError(
      controller.signal.aborted ? `${label}超时(${timeoutMs}ms)` : `${label}连接失败: ${msg}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (!resp.ok) {
    throw new CheckinError(`${label} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`${label}响应不是 JSON(HTTP ${resp.status})`);
  }
}
async function codeartsIdeCampaigns(account, opts = {}) {
  const payload = await ideGet(account, CODEARTS_IDE_DELIVERY_PATH, "活动列表", opts);
  const code = typeof payload["code"] === "number" ? payload["code"] : Number(payload["code"]);
  if (code !== 0) {
    throw new CheckinError(`活动列表业务失败(code ${payload["code"]})`);
  }
  const data = payload["data"];
  const items = data !== null && typeof data === "object" && Array.isArray(data["items"]) ? data["items"] : null;
  if (items === null) throw new CheckinError("活动列表缺少 data.items(上游应答形态变了)");
  const out = [];
  for (const raw of items) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw;
    const campaignId = Number(item["campaignId"]);
    if (!Number.isFinite(campaignId) || campaignId <= 0) continue;
    const extra = item["extra"] !== null && typeof item["extra"] === "object" ? item["extra"] : null;
    const isoSecondsOf = (v) => {
      if (typeof v !== "string" || v.trim() === "") return null;
      const ms = Date.parse(v);
      return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
    };
    out.push({
      campaignId,
      title: typeof item["title"] === "string" ? item["title"] : "",
      type: typeof item["type"] === "string" ? item["type"] : "",
      benefitAmount: Number(item["benefitAmount"]) || 0,
      claimable: item["claimable"] === true,
      status: typeof item["status"] === "string" ? item["status"] : null,
      startAt: isoSecondsOf(extra?.["startTime"]),
      endAt: isoSecondsOf(extra?.["endTime"])
    });
  }
  return out;
}
function pickIdeCheckinCampaign(campaigns) {
  return campaigns.find((c) => c.type.toUpperCase() === CODEARTS_IDE_CHECKIN_TYPE) ?? campaigns.find((c) => c.title.includes("签到"));
}
async function codeartsIdeCheckin(account, opts = {}) {
  const confirm = opts.confirm !== false;
  const campaigns = await codeartsIdeCampaigns(account, opts);
  const campaign = pickIdeCheckinCampaign(campaigns);
  if (campaign === void 0) {
    return { ok: false, code: -1, message: "没有签到活动(USER_LOGIN)", credit: 0, expireAt: null, already: false };
  }
  const today = typeof campaign.status === "string" ? campaign.status.toUpperCase() : "";
  if (CODEARTS_IDE_SIGNED_STATUSES.has(today)) {
    return { ok: false, code: 0, message: "今日已签到(已确认入账)", credit: campaign.benefitAmount, expireAt: null, already: true };
  }
  if (today === "CLAIMED") {
    if (!confirm) {
      return { ok: false, code: -1, message: "干跑:已领取但未确认", credit: 0, expireAt: null, already: true };
    }
    const ack = await idePost(account, CODEARTS_IDE_CONFIRM_PATH, { campaignId: campaign.campaignId }, "领取确认", opts);
    const code = typeof ack["code"] === "number" ? ack["code"] : -1;
    if (code !== 0) {
      return {
        ok: false,
        code,
        message: `补确认被拒(code ${code})${businessDetailOf(ack)} —— 积分未入账`,
        credit: 0,
        expireAt: null,
        already: true
      };
    }
    const data = ack["data"] ?? {};
    return {
      ok: true,
      code: 0,
      message: "补确认成功,积分应已入账",
      credit: Number(data["totalAmount"]) || campaign.benefitAmount,
      expireAt: isoToSeconds(data["expireAt"]),
      already: true
    };
  }
  if (!confirm) {
    return {
      ok: false,
      code: -1,
      message: `可领取 ${campaign.benefitAmount} 积分(干跑,未写)`,
      credit: campaign.benefitAmount,
      expireAt: null,
      already: false
    };
  }
  const claim = await idePost(
    account,
    CODEARTS_IDE_CLAIM_PATH,
    { campaignId: campaign.campaignId, channel: "IDE" },
    "领取",
    opts
  );
  const claimCode = typeof claim["code"] === "number" ? claim["code"] : -1;
  if (claimCode === CODEARTS_IDE_CONFLICT_CODE) {
    return { ok: false, code: claimCode, message: "今日已签(上游回报并发冲突/重复领取)", credit: 0, expireAt: null, already: true };
  }
  if (claimCode !== 0) {
    return {
      ok: false,
      code: claimCode,
      message: `claim 被拒(code ${claimCode})${businessDetailOf(claim)}`,
      credit: 0,
      expireAt: null,
      already: false
    };
  }
  const claimData = claim["data"] ?? {};
  const claimStatus = typeof claimData["status"] === "string" ? claimData["status"] : "";
  const credit = Number(claimData["totalAmount"]) || campaign.benefitAmount;
  const expireAt = isoToSeconds(claimData["expireAt"]);
  if (claimStatus === "CLAIMED") {
    const ack = await idePost(account, CODEARTS_IDE_CONFIRM_PATH, { campaignId: campaign.campaignId }, "领取确认", opts);
    const confirmCode = typeof ack["code"] === "number" ? ack["code"] : -1;
    if (confirmCode !== 0) {
      return {
        ok: false,
        code: confirmCode,
        message: `claim 成功但 confirm 被拒(code ${confirmCode})${businessDetailOf(ack)} —— 积分未入账`,
        credit,
        expireAt,
        already: false
      };
    }
    const confirmData = ack["data"] ?? {};
    return {
      ok: true,
      code: 0,
      message: `领取成功,获得 ${credit} 积分${expireAt !== null ? "(次日同期作废,签到积分只有24小时)" : ""}`,
      credit,
      expireAt: isoToSeconds(confirmData["expireAt"]) ?? expireAt,
      already: false
    };
  }
  return { ok: false, code: -1, message: `claim 返回异常状态 ${claimStatus}`, credit, expireAt, already: false };
}
function businessDetailOf(payload) {
  const msg = typeof payload["message"] === "string" ? payload["message"].trim() : "";
  if (msg !== "") return `:${msg}`;
  try {
    const raw = JSON.stringify(payload);
    if (raw !== "" && raw !== "{}" && raw !== "null") return `:${raw.slice(0, 300)}`;
  } catch {
  }
  return "";
}
function isoToSeconds(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
}

// core/collector/quota.ts
import { randomBytes as randomBytes5 } from "node:crypto";

// core/connectors/workbuddy.ts
import { createHash as createHash6, randomBytes as randomBytes3, randomUUID } from "node:crypto";

// core/connectors/minimax-wire.ts
import { createHash as createHash7 } from "node:crypto";

// core/connectors/minimax-signin.ts
import { createHash as createHash8, randomBytes as randomBytes4 } from "node:crypto";

// core/connectors/codearts-checkin-store.ts
var DAY_MS = 864e5;
function expireMsOf(rawExpire, claimedAtMs) {
  const n = typeof rawExpire === "number" ? rawExpire : Number(rawExpire);
  if (Number.isFinite(n) && n > 0) {
    const ms = n < 1e11 ? Math.round(n * 1e3) : Math.round(n);
    if (ms > claimedAtMs) return ms;
  }
  return claimedAtMs + DAY_MS;
}
function parseRaw(rawJson) {
  if (rawJson === null || rawJson === void 0 || rawJson.trim() === "") return {};
  try {
    const v = JSON.parse(rawJson);
    return v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
  } catch {
    return {};
  }
}
function readCodeartsCheckin(raw) {
  const obj = typeof raw === "string" ? parseRaw(raw) : raw ?? {};
  const c = obj["checkin"];
  if (c === null || c === void 0 || typeof c !== "object" || Array.isArray(c)) return null;
  const v = c;
  const claimed = Number(v["claimed_at_ms"]);
  const expire = Number(v["expire_at_ms"]);
  const credit = Number(v["credit"]);
  if (!Number.isFinite(claimed) || claimed <= 0) return null;
  const expireMs = expireMsOf(v["expire_at_ms"], claimed);
  return {
    claimed_at_ms: claimed,
    expire_at_ms: expireMs,
    credit: Number.isFinite(credit) && credit > 0 ? credit : 0,
    day: typeof v["day"] === "string" ? v["day"] : ""
  };
}

// core/collector/quota.ts
var QuotaError = class extends Error {
  kind = "quota";
  constructor(message) {
    super(message);
    this.name = "QuotaError";
  }
};
var WORKBUDDY_WINDOW_MS = 100 * 365.25 * 86400 * 1e3;
var CODEARTS_PACKAGE_OVERVIEW_PATH = "/snap-manager/v1/package/overview";
var CODEARTS_STATISTICS_PLUGIN_PATH = "/snap-manager/v1/statistics/plugin";
function periodEndSecondsOf(value) {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value.trim());
  if (m === null) return null;
  const ms = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3]), 23, 59, 59);
  return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
}
var CODEARTS_QUOTA_TIMEOUT_MS = 2e4;
function parse_codearts_credits(payload) {
  const num = (v) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : null;
  };
  const record = (v) => v !== null && typeof v === "object" && !Array.isArray(v) ? v : null;
  const total = record(payload["all_credit_package"]);
  if (total !== null) {
    const remain2 = num(total["package_credit_remain"]);
    const amount2 = num(total["package_credit_amount"]);
    if (remain2 === null || amount2 === null) {
      throw new QuotaError("codearts 积分总览缺少 package_credit_remain / package_credit_amount");
    }
    return {
      remaining: remain2,
      limit: amount2,
      used: num(total["package_credit_used"]) ?? Math.max(0, amount2 - remain2),
      expiring: num(total["expiring_credit_amount"]) ?? 0
    };
  }
  let remain = 0;
  let amount = 0;
  let used = 0;
  let expiring = 0;
  let found = 0;
  for (const key of ["basic_package", "bonus_credit_package", "ondemand_credit_package"]) {
    const pkg = record(payload[key]);
    if (pkg === null) continue;
    const r = num(pkg["package_credit_remain"]);
    const a = num(pkg["package_credit_amount"]);
    if (r === null || a === null) continue;
    remain += r;
    amount += a;
    used += num(pkg["package_credit_used"]) ?? 0;
    expiring += num(pkg["expiring_credit_amount"]) ?? 0;
    found += 1;
  }
  if (found === 0) {
    throw new QuotaError("codearts 积分总览缺少 all_credit_package（上游应答形态变了）");
  }
  return { remaining: remain, limit: amount, used, expiring };
}
async function probe_codearts_quota(account, opts = {}) {
  const raw = account.extras ?? {};
  const accessKey = String(raw["accessKey"] ?? "");
  const secretKey = String(raw["secretKey"] ?? "");
  const securityToken = String(raw["securityToken"] ?? "");
  const domainId = String(raw["domainId"] ?? "");
  if (accessKey === "" || secretKey === "") {
    throw new QuotaError("codearts 账号缺少 accessKey / secretKey");
  }
  const base = (opts.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const timeoutMs = opts.timeoutMs ?? CODEARTS_QUOTA_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? fetch;
  const get = async (path) => {
    const url = `${base}${path}`;
    const signed = signCodeartsRequest({
      accessKey,
      secretKey,
      ...securityToken !== "" ? { securityToken } : {},
      method: "GET",
      url,
      headers: {
        ...codeartsIdentityHeaders({
          accessKey,
          ...domainId !== "" ? { domainId } : {}
        }),
        // `/v1/ops/*` 必须带这个头（签名后追加），否则 400「请求头Agent-Type为空」。
        "Agent-Type": "PromptCenter"
      }
    });
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);
    let resp;
    try {
      resp = await fetchFn(url, { method: "GET", headers: signed.headers, signal: controller.signal });
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      throw new QuotaError(
        controller.signal.aborted ? `codearts 额度查询超时(${timeoutMs}ms)` : `codearts 额度查询连接失败: ${msg}`
      );
    } finally {
      clearTimeout(timer);
    }
    const text = await resp.text();
    if (!resp.ok) throw new QuotaError(`codearts ${path} HTTP ${resp.status}: ${text.slice(0, 300)}`);
    try {
      return JSON.parse(text);
    } catch {
      throw new QuotaError(
        `codearts ${path} 响应不是 JSON(HTTP ${resp.status}): ${text.replace(/[^\x20-\x7e\u4e00-\u9fff]/g, "?").slice(0, 120)}`
      );
    }
  };
  const payload = await get(CODEARTS_PACKAGE_OVERVIEW_PATH);
  const credits = parse_codearts_credits(payload);
  const fetchedAt = Math.floor(Date.now() / 1e3);
  let expiresAt = null;
  let expiryBasis = "unknown";
  if (credits.expiring > 0) {
    let fromCheckin = null;
    try {
      const rec = readCodeartsCheckin(raw);
      if (rec !== null) {
        const sec = Math.floor(rec.expire_at_ms / 1e3);
        if (sec > fetchedAt) fromCheckin = sec;
      }
    } catch {
    }
    expiresAt = fromCheckin ?? fetchedAt + 86400;
    expiryBasis = fromCheckin !== null ? "checkin-record" : "expiring-tomorrow";
  } else {
    try {
      const stats = await get(CODEARTS_STATISTICS_PLUGIN_PATH);
      const endDate = typeof stats["end_date"] === "string" ? stats["end_date"] : "";
      const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(endDate.trim());
      if (m !== null) {
        const dayStart = Date.UTC(Number(m[1]), Number(m[2]) - 1, Number(m[3])) / 1e3;
        const prevDay = periodEndSecondsOf(
          new Date((dayStart - 86400) * 1e3).toISOString().slice(0, 10)
        );
        if (prevDay !== null && prevDay > fetchedAt) {
          expiresAt = prevDay;
          expiryBasis = "period-end";
        }
      }
    } catch {
    }
    if (expiresAt === null) {
      const now = new Date(fetchedAt * 1e3);
      const nextMonthStart = new Date(Date.UTC(now.getUTCFullYear(), now.getUTCMonth() + 1, 1));
      expiresAt = periodEndSecondsOf(
        new Date(nextMonthStart.getTime() - 86400 * 1e3).toISOString().slice(0, 10)
      );
      expiryBasis = "period-end-fallback";
    }
  }
  if (expiresAt === null || expiresAt <= fetchedAt) {
    expiresAt = null;
    expiryBasis = "unknown";
  }
  return {
    credentialKey: account.credentialKey,
    remaining: credits.remaining,
    limit: credits.limit,
    expires_at: expiresAt,
    fetched_at: fetchedAt,
    packs: [
      {
        name: "credit_package",
        limit: credits.limit,
        used: credits.used,
        remain: credits.remaining,
        expires_at: expiresAt,
        counts_for_expiry: credits.remaining > 0,
        extra: { expiring: credits.expiring, expiry_basis: expiryBasis }
      }
    ],
    // 到期是估算（见上），不算错误：只有积分总览本身读不到才会在上面抛 QuotaError。
    error: null
  };
}

// core/plugin-protocol/builtin-factory.ts
function resetsAtOf(snapshot) {
  const at = snapshot.expires_at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : void 0;
}

// src/plugin-builtin-codearts.ts
var PLUGIN_ID = "codearts";
function viewOf(snapshot) {
  const raw = snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot;
  const accessKey = typeof raw["accessKey"] === "string" ? raw["accessKey"] : typeof snapshot["accessKey"] === "string" ? snapshot["accessKey"] : "";
  const secretKey = typeof raw["secretKey"] === "string" ? raw["secretKey"] : typeof snapshot["secretKey"] === "string" ? snapshot["secretKey"] : "";
  if (!accessKey || !secretKey) {
    throw new Error("[codearts-plugin] 凭据缺 accessKey/secretKey");
  }
  return {
    accessKey,
    secretKey,
    ...typeof raw["securityToken"] === "string" && raw["securityToken"] !== "" ? { securityToken: raw["securityToken"] } : {},
    ...typeof raw["domainId"] === "string" ? { domainId: raw["domainId"] } : {}
  };
}
function server(_input, options = {}) {
  const hostFetch = typeof options.fetch === "function" ? options.fetch.bind(options) : fetch;
  return {
    config(cfg) {
      const providers = cfg["provider"] ?? {};
      providers[PLUGIN_ID] = {
        name: "CodeArts",
        npm: "@ai-sdk/openai-compatible",
        api: CODEARTS_BASE_CN
      };
      cfg["provider"] = providers;
    },
    auth: {
      /**
       * loader 在加载时就取凭据并校验（fail-fast，与通用工厂一致）：
       * 缺 AK/SK 在这里抛，而不是等到第一次请求才炸。
       */
      async loader(getAuth) {
        const view = viewOf(await getAuth());
        const realUrl = `${CODEARTS_BASE_CN.replace(/\/+$/, "")}${CODEARTS_CHAT_PATH}`;
        const fetchFn = async (input, init) => {
          const bodyText = typeof init?.body === "string" ? init.body : "{}";
          let body;
          try {
            body = JSON.parse(bodyText);
          } catch {
            body = {};
          }
          const model = typeof body["model"] === "string" ? body["model"] : "";
          const identity = codeartsIdentityHeaders({
            accessKey: view.accessKey,
            ...model !== "" ? { model } : {},
            ...view.domainId ? { domainId: view.domainId } : {}
          });
          const signed = signCodeartsRequest({
            accessKey: view.accessKey,
            secretKey: view.secretKey,
            ...view.securityToken ? { securityToken: view.securityToken } : {},
            method: "POST",
            url: realUrl,
            headers: identity,
            body: bodyText
          });
          return hostFetch(realUrl, {
            method: "POST",
            headers: signed.headers,
            body: bodyText,
            ...init?.signal ? { signal: init.signal } : {}
          });
        };
        return { baseURL: realUrl, fetch: fetchFn };
      },
      /**
       * 面板「额度」（2026-12-14 补）：复用 core 的 codearts 积分总览探针。
       *
       * ⚠️ 探针自己从 raw 取 AK/SK 构造签名请求（`extras` 传 raw 即可）。
       */
      async usage(getAuth) {
        const snapshot = await getAuth();
        const raw = snapshot;
        const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
        const result = await probe_codearts_quota(
          {
            credentialKey: `${PLUGIN_ID}/${username}`,
            provider: PLUGIN_ID,
            username,
            // ⚠️ codearts 的探针从 extras 取 AK/SK，token 槽只是占位。
            token: typeof snapshot["access"] === "string" && snapshot["access"] !== "" ? snapshot["access"] : typeof snapshot["key"] === "string" ? snapshot["key"] : typeof snapshot["cookie"] === "string" ? snapshot["cookie"] : "",
            extras: raw
          },
          { fetchFn: hostFetch }
        );
        const limit = result.limit;
        const remaining = result.remaining;
        const used = limit !== null && limit > 0 && remaining !== null ? Math.max(0, Math.min(100, Math.round((limit - remaining) / limit * 100))) : null;
        const resetsAt = resetsAtOf(result);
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
      },
      /**
       * 面板「签到」（2026-12-14 补）：CodeArts IDE 每日签到。
       *
       * ⚠️ 签到走 B 族网关的**另一组接口**（delivery/claim/confirm），
       * 复用 core 的 `codeartsIdeCheckin`（签名与推理同源）。
       */
      async checkin(getAuth) {
        const view = viewOf(await getAuth());
        const result = await codeartsIdeCheckin(
          {
            accessKey: view.accessKey,
            secretKey: view.secretKey,
            ...view.securityToken ? { securityToken: view.securityToken } : {},
            ...view.domainId ? { domainId: view.domainId } : {}
          },
          { fetchFn: hostFetch, confirm: true }
        );
        if (result.already) {
          return { outcome: "done", credit: result.credit, message: result.message };
        }
        if (result.ok) {
          return { outcome: "claimed", credit: result.credit, message: result.message };
        }
        return { outcome: "failed", message: result.message };
      }
    },
    provider: {
      id: PLUGIN_ID
      // ⚠️ **故意不实现 `provider.models`**（2026-12-15 用户报「CodeArts 无法刷新
      // 模型列表」）：
      //
      // codearts 有**真上游目录能力** —— `GET /v1/model/builtin`（AK/SK 签名，
      // 实测 200 / 9 个模型），原生路径 `core/collector/catalog.ts` 的
      // `fetch_codearts_catalog` 一直在、能拉到全部模型。
      //
      // 旧实现在这里**硬编码 1 条**（`deepseek-v4.1-flash-1017`），不拉上游 ——
      // 那是**假数据源**：用户点「刷新模型列表」只看到 1 个模型，还以为上游只有
      // 1 个；而 `chCatalogFetch` 的插件分支「成功即返回」，这条假名单把原生
      // 那条能拉 9 个模型的路径**完全遮住**（用户报「无法刷新」的直接来源）。
      //
      // 现在删掉：宿主 `pluginModels` 见「没有 provider.models」⇒ 如实报
      // 「无目录能力」⇒ `panel/channels-sync.ts` 的 `pluginCatalogResultOf`
      // 判定无能力 ⇒ **回落原生**目录（真拉 9 个）。插件不该用硬编码名单冒充
      // 上游目录 —— 有真能力就该让原生那条路说话。
    }
  };
}
var plugin_builtin_codearts_default = { id: PLUGIN_ID, server };
export {
  PLUGIN_ID,
  plugin_builtin_codearts_default as default
};
//# sourceMappingURL=codearts-magpie-plugin.mjs.map
