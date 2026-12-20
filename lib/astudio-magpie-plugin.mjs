// core/plugin-protocol/builtin-factory.ts
var NPM_OF_FAMILY = {
  chat: "@ai-sdk/openai-compatible",
  anthropic: "@ai-sdk/anthropic",
  responses: "@ai-sdk/openai"
};
var PATH_OF_FAMILY = {
  chat: "/chat/completions",
  anthropic: "/v1/messages",
  responses: "/responses"
};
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
function extraOf(snapshot) {
  const raw = snapshot["raw"];
  return raw && typeof raw === "object" ? raw : snapshot;
}
function accessOf(snapshot) {
  const a = snapshot["access"];
  if (typeof a === "string" && a.trim() !== "") return a.trim();
  const k = snapshot["key"];
  if (typeof k === "string" && k.trim() !== "") return k.trim();
  return "";
}
function resetsAtOf(snapshot) {
  const at = snapshot.expires_at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : void 0;
}
function makeBuiltinPlugin(spec2) {
  const npm = NPM_OF_FAMILY[spec2.family];
  const path = spec2.endpointPath ?? PATH_OF_FAMILY[spec2.family];
  return {
    id: spec2.providerId,
    server(_input, options = {}) {
      const hostFetch = typeof options["fetch"] === "function" ? options["fetch"] : globalThis.fetch.bind(globalThis);
      const renewCredential = typeof options["renewCredential"] === "function" ? options["renewCredential"] : void 0;
      const accountOf = async (getAuth) => {
        const snapshot = await getAuth();
        const access = accessOf(snapshot);
        if (access === "") {
          throw new Error(`[${spec2.providerId}-plugin] 账号快照里没有 access token`);
        }
        const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
        return { access, extra: extraOf(snapshot), username };
      };
      const hookContextOf = async (getAuth) => {
        const { access, extra, username } = await accountOf(getAuth);
        return {
          baseURL: spec2.baseUrlOf(extra),
          access,
          extra,
          username,
          ...renewCredential ? { renewCredential } : {}
        };
      };
      return {
        /** 静态描述：npm 决定线族。 */
        config(cfg) {
          const providers = cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {};
          cfg["provider"] = providers;
          providers[spec2.providerId] = {
            name: spec2.name,
            npm,
            api: spec2.baseUrlOf({})
          };
        },
        auth: {
          /**
           * 登录方式（2026-12-16）：spec 声明的 `authMethods` 原样编进 `auth.methods`
           * —— 面板「接入账号」区按 `pluginMethods` 通用渲染，声明即出现。
           * authorize 包装成 `(inputs, opts) => m.authorize(hostFetch)`：宿主登录链
           * （plugin-login-host）调它拿重定向/成功形状，hostFetch 在这里注入。
           */
          ...spec2.authMethods && spec2.authMethods.length > 0 ? {
            methods: spec2.authMethods.map((m) => ({
              type: m.type,
              label: m.label,
              ...m.keyless ? { keyless: true } : {},
              authorize: (_inputs, _opts) => m.authorize(hostFetch)
            }))
          } : {},
          /** 网关取凭据快照 → 造 fetch（改写 URL + 头，body/响应由桥处理）。 */
          async loader(getAuth) {
            const { access, extra, username } = await accountOf(getAuth);
            const baseURL = spec2.baseUrlOf(extra);
            const headers = dedupeHeaders({
              ...spec2.headersOf(access, extra),
              "Content-Type": "application/json"
            });
            const baseFetch = async (_input2, init) => {
              const url = `${baseURL.replace(/\/+$/, "")}${path}`;
              let outHeaders = headers;
              const overrideAuth = init?.headers instanceof Headers ? init.headers.get("Authorization") : init?.headers && typeof init.headers === "object" ? init.headers["Authorization"] ?? init.headers["authorization"] : void 0;
              if (typeof overrideAuth === "string" && overrideAuth !== "") {
                outHeaders = dedupeHeaders({ ...headers, Authorization: overrideAuth });
              }
              return hostFetch(url, {
                method: "POST",
                headers: outHeaders,
                body: typeof init?.body === "string" ? init.body : "{}",
                ...init?.signal ? { signal: init.signal } : {}
              });
            };
            const fetchFn = spec2.fetchOf ? spec2.fetchOf(
              baseFetch,
              () => ({
                baseURL,
                access,
                extra,
                username,
                ...renewCredential ? { renewCredential } : {}
              }),
              hostFetch
            ) : baseFetch;
            return { baseURL, fetch: fetchFn };
          },
          /** 面板额度（可选）。 */
          ...spec2.usageOf ? {
            async usage(getAuth) {
              return spec2.usageOf(getAuth, hostFetch, await hookContextOf(getAuth));
            }
          } : {},
          /** 面板签到（可选）。 */
          ...spec2.checkinOf ? {
            async checkin(getAuth) {
              return spec2.checkinOf(getAuth, hostFetch, await hookContextOf(getAuth));
            }
          } : {}
        },
        provider: {
          id: spec2.providerId,
          /** 面板模型目录（可选——不实现则由面板走 real_model）。 */
          async models(_provider, ctx) {
            void ctx;
            return { models: [] };
          }
        }
      };
    }
  };
}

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

// core/connectors/openai-compat.ts
function retryAfterOf(body, headers) {
  const fromBody = numberFrom(body);
  if (fromBody !== void 0) return fromBody;
  if (!headers) return void 0;
  const raw = pickHeader(headers, "retry-after");
  if (raw === void 0) return void 0;
  const secs = Number(raw);
  if (raw.trim() !== "" && Number.isFinite(secs)) {
    return secs >= 0 ? Math.ceil(secs) : void 0;
  }
  const at = Date.parse(raw);
  if (Number.isFinite(at)) {
    const delta = Math.ceil((at - Date.now()) / 1e3);
    return delta >= 0 ? delta : void 0;
  }
  return void 0;
}
function pickHeader(headers, name) {
  if (!headers) return void 0;
  const want = name.toLowerCase();
  for (const [k, v] of Object.entries(headers)) {
    if (k.toLowerCase() !== want) continue;
    const text = Array.isArray(v) ? v[0] : v;
    if (typeof text === "string") return text;
  }
  return void 0;
}
function numberFrom(body) {
  if (!body || typeof body !== "object") return void 0;
  const b = body;
  for (const key of ["retry_after", "retryAfter", "retry-after", "retry_in", "retryIn"]) {
    const v = b[key];
    if (typeof v === "number" && Number.isFinite(v)) {
      return v >= 0 ? Math.ceil(v) : void 0;
    }
    if (typeof v === "string") {
      const n = Number(v.trim());
      if (v.trim() !== "" && Number.isFinite(n)) return n >= 0 ? Math.ceil(n) : void 0;
    }
  }
  const err = b["error"];
  if (err && typeof err === "object") return numberFrom(err);
  return void 0;
}

// core/connectors/astudio.ts
var ASTUDIO_MODEL_BASE = "https://astronstudio-api-volces-prod.xf-yun.com";
var ASTUDIO_RESPONSES_PATH = "/model-gateway/v1/responses";
var ASTUDIO_AGENT_BASE = "https://agent.xfyun.cn/xingchen-studio";
var ASTUDIO_POINTS_BALANCE_PATH = "/points/balance";
var ASTUDIO_MEMBERSHIP_PATH = "/membership/me";
var ASTUDIO_POPUPS_PENDING_PATH = "/client-popups/pending";
var ASTUDIO_POPUPS_COMPLETE_PATH = "/client-popups/complete";
var ASTUDIO_POINTS_DETAILS_PATH = "/points/details";
var ASTUDIO_CLIENT_TYPE = "21";
var ASTUDIO_STUDIO_VERSION = "3.7.3";
var ASTUDIO_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AStudio/3.7.3 Chrome/140.0.0.0 Safari/537.36";
var ASTUDIO_QUIRKS = Object.freeze({
  systemField: "instructions",
  sendTools: true,
  imageShape: "string",
  effortShape: "reasoning_effort"
});
function errorCodeOf(body) {
  if (body === null || typeof body !== "object") return "";
  const root = body;
  const candidates = [root["code"], root["type"], root["error_code"]];
  const nested = [root["error"], root["data"], root["response"]];
  for (const n of nested) {
    if (n === null || typeof n !== "object") continue;
    const r = n;
    candidates.push(r["code"], r["type"], r["error_code"], r["message"]);
  }
  for (const c of candidates) {
    if (typeof c === "string" && c.trim() !== "") return c.trim();
    if (typeof c === "number" && Number.isFinite(c)) return String(c);
  }
  return "";
}
function bodyTextOf(body) {
  if (typeof body === "string") return body;
  if (body === null || body === void 0) return "";
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}
function withRaw(err, status, body) {
  err.raw = upstreamRawResponse(status, body);
  return err;
}
function classify_astudio_error(httpStatus, body, headers) {
  const code = errorCodeOf(body);
  const text = bodyTextOf(body);
  const haystack = `${code} ${text}`;
  const retryAfter = retryAfterOf(body, headers);
  const suffix = text === "" ? "" : ` — ${text.slice(0, 300)}`;
  if (httpStatus === 401 || httpStatus === 403) {
    return withRaw(
      new UpstreamError("auth", `[astudio] 鉴权失败(HTTP ${httpStatus})${suffix}`, false, httpStatus),
      httpStatus,
      body
    );
  }
  if (httpStatus === 429) {
    if (/astron_points_exhausted/i.test(haystack)) {
      return withRaw(
        new UpstreamError(
          "quota_exhausted",
          `[astudio] 积分耗尽(HTTP 429)${suffix}`,
          false,
          httpStatus,
          void 0
        ),
        httpStatus,
        body
      );
    }
    return withRaw(
      new UpstreamError("rate_limit", `[astudio] 上游限流(HTTP 429)${suffix}`, true, 429, retryAfter),
      httpStatus,
      body
    );
  }
  if (httpStatus === 400) {
    return withRaw(
      new UpstreamError("bad_request", `[astudio] 请求被拒(HTTP 400)${suffix}`, false, 400),
      httpStatus,
      body
    );
  }
  if (httpStatus >= 500) {
    return withRaw(
      new UpstreamError("upstream", `[astudio] 上游错误(HTTP ${httpStatus})${suffix}`, true, httpStatus, retryAfter),
      httpStatus,
      body
    );
  }
  return withRaw(
    new UpstreamError("upstream", `[astudio] 意外的 HTTP ${httpStatus}${suffix}`, true, httpStatus),
    httpStatus,
    body
  );
}
function build_astudio_model_headers(token, stream) {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "clientType": ASTUDIO_CLIENT_TYPE,
    "studioVersion": ASTUDIO_STUDIO_VERSION,
    "clientVersion": ASTUDIO_STUDIO_VERSION,
    "X-Client-Type": "8",
    "X-Requested-With": "XMLHttpRequest",
    "lang-code": "zh",
    "User-Agent": ASTUDIO_USER_AGENT,
    ...stream ? { Accept: "text/event-stream" } : {}
  };
}
function build_astudio_agent_headers(extra = {}) {
  return {
    "Content-Type": "application/json",
    "clientType": ASTUDIO_CLIENT_TYPE,
    "studioVersion": ASTUDIO_STUDIO_VERSION,
    "clientVersion": ASTUDIO_STUDIO_VERSION,
    "X-Client-Type": "8",
    "X-Requested-With": "XMLHttpRequest",
    "lang-code": "zh",
    "User-Agent": ASTUDIO_USER_AGENT,
    ...extra
  };
}
function build_astudio_agent_cookies(cookies) {
  return [
    `ssoSessionId=${cookies.ssoSessionId}`,
    `account_id=${cookies.accountId}`,
    `token=${cookies.token}`
  ].join("; ");
}
var exchangeTail = Promise.resolve("");

// core/collector/quota.ts
import { randomBytes as randomBytes5 } from "node:crypto";

// core/connectors/trae.ts
import { createDecipheriv, createHash, createSign, randomBytes } from "node:crypto";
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

// core/connectors/workbuddy.ts
import { createHash as createHash2, randomBytes as randomBytes2, randomUUID } from "node:crypto";

// core/connectors/minimax-wire.ts
import { createHash as createHash3 } from "node:crypto";

// core/connectors/minimax-signin.ts
import { createHash as createHash6, randomBytes as randomBytes4 } from "node:crypto";

// core/connectors/trae-login.ts
import { createHash as createHash5, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes as randomBytes3 } from "node:crypto";
import { createServer } from "node:http";
import { hostname } from "node:os";

// core/connectors/discover.ts
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { createHash as createHash4 } from "node:crypto";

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
var CheckinCredentialError = class extends CheckinError {
  kind = "credential";
  constructor(message) {
    super(message);
    this.name = "CheckinCredentialError";
  }
};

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
import { createHash as createHash7, createHmac } from "node:crypto";

// core/collector/quota.ts
var QuotaError = class extends Error {
  kind = "quota";
  constructor(message) {
    super(message);
    this.name = "QuotaError";
  }
};
var WORKBUDDY_WINDOW_MS = 100 * 365.25 * 86400 * 1e3;

// core/config/credentials.ts
import { createHash as createHash8 } from "node:crypto";

// core/config/types.ts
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
  "compaction.promptMode": "default"
};
var COMPONENT_KEYS = Object.keys(COMPONENT_DEFAULTS);

// core/config/store.ts
import { realpathSync, watch } from "node:fs";
import {
  closeSync,
  fsyncSync,
  openSync,
  readFileSync as readFileSync2,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join as join2 } from "node:path";

// core/config/credentials.ts
function credentialKey(provider, username) {
  return `${provider}/${username}`;
}

// core/connectors/astudio-usage.ts
var ASTUDIO_DAILY_REWARD_DIALOG = "DAILY_REWARD_DIALOG";
var ASTUDIO_DAILY_GRANT_TITLE = "每日登录赠送";
var ASTUDIO_USAGE_TIMEOUT_MS = 15e3;
function numberOrNull(value) {
  if (value === null || value === void 0 || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}
function expirySeconds(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value.length === 19 ? `${value}+08:00` : value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1e3) : null;
}
function balanceData(balance) {
  const root = balance !== null && typeof balance === "object" ? balance : {};
  const d = root["data"];
  return d !== null && typeof d === "object" ? d : root;
}
function parse_astudio_points(balance, membership, credentialKey2, fetched_at) {
  const d = balanceData(balance);
  const pools = [
    { name: "活动积分", field: "activityBalance", expiryField: "activityNextExpireTime", display: true },
    { name: "会员积分", field: "memberBalance", expiryField: "memberNextExpireTime", display: true },
    { name: "购买积分", field: "buyBalance", expiryField: "buyNextExpireTime", display: true },
    { name: "星火分池", field: "sparkTotalBalance", expiryField: "sparkNextExpireTime", display: false }
  ];
  const packs = [];
  let remaining = 0;
  let remainingKnown = false;
  let earliest = null;
  for (const pool of pools) {
    const remain = numberOrNull(d[pool.field]);
    if (remain !== null && pool.display) {
      remaining += remain;
      remainingKnown = true;
      if (remain > 0) {
        const end = expirySeconds(d[pool.expiryField]);
        if (end !== null && (earliest === null || end < earliest)) earliest = end;
      }
    }
    packs.push({
      name: pool.name,
      limit: null,
      used: pool.display ? numberOrNull(d[pool.field === "activityBalance" ? "activityTotal" : ""]) ?? null : null,
      remain: remain ?? 0,
      expires_at: expirySeconds(d[pool.expiryField]),
      counts_for_expiry: pool.display,
      extra: { kind: "points", field: pool.field }
    });
  }
  const memRaw = membership !== null && typeof membership === "object" ? membership : {};
  const memData = memRaw["data"] !== null && typeof memRaw["data"] === "object" ? memRaw["data"] : memRaw;
  const planName = typeof memData["planName"] === "string" && memData["planName"].trim() !== "" ? memData["planName"].trim() : typeof memData["plan_name"] === "string" && memData["plan_name"].trim() !== "" ? memData["plan_name"].trim() : "会员计划";
  packs.push({
    name: planName,
    limit: null,
    used: null,
    remain: null,
    expires_at: null,
    counts_for_expiry: false,
    extra: {
      kind: "membership",
      planCode: memData["planCode"] ?? memData["plan_code"] ?? null,
      active: memData["active"] === true
    }
  });
  return {
    credentialKey: credentialKey2,
    remaining: remainingKnown ? Math.round(remaining) : null,
    limit: null,
    expires_at: earliest,
    fetched_at,
    packs,
    error: null
  };
}
function cookieInput(extras) {
  const ssoSessionId = typeof extras["ssoSessionId"] === "string" ? String(extras["ssoSessionId"]) : "";
  const accountId = typeof extras["accountId"] === "string" ? String(extras["accountId"]) : "";
  const token = typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== "" ? String(extras["cookie_token"]) : typeof extras["token"] === "string" ? String(extras["token"]) : "";
  return { ssoSessionId, accountId, token };
}
async function usageGet(pathWithQuery, opts) {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${pathWithQuery}`, {
      method: "GET",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      signal: controller.signal
    });
  } catch (err) {
    throw new QuotaError(
      controller.signal.aborted ? `AStudio ${pathWithQuery} 超时(${timeoutMs}ms)` : `AStudio ${pathWithQuery} 连接失败:${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw classify_astudio_error(resp.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new QuotaError(`AStudio ${pathWithQuery} 响应不是 JSON: ${text.slice(0, 200)}`);
  }
}
async function astudioProbeQuota(account, opts = {}) {
  const extras = account.extras ?? {};
  const cookies = cookieInput(extras);
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new QuotaError("astudio 账号缺少 ssoSessionId/accountId/token，拉不了积分余额");
  }
  const [balance, membership] = await Promise.all([
    usageGet(ASTUDIO_POINTS_BALANCE_PATH, { ...opts, cookies }),
    usageGet(ASTUDIO_MEMBERSHIP_PATH, { ...opts, cookies })
  ]);
  const id = account.username || account.uid || cookies.accountId;
  return parse_astudio_points(balance, membership, credentialKey("astudio", String(id ?? "")), Math.floor(Date.now() / 1e3));
}
function parse_astudio_pending_popups(body) {
  const root = body !== null && typeof body === "object" ? body : {};
  const list = Array.isArray(root["data"]) ? root["data"] : Array.isArray(root["popups"]) ? root["popups"] : [];
  const out = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const r = item;
    const componentType = typeof r["componentType"] === "string" ? r["componentType"] : "";
    if (componentType !== ASTUDIO_DAILY_REWARD_DIALOG) continue;
    const popupId = Number(r["popupId"]);
    const instanceKey = typeof r["instanceKey"] === "string" ? r["instanceKey"] : "";
    if (!Number.isInteger(popupId) || popupId <= 0 || instanceKey.trim() === "") continue;
    out.push({ popupId, instanceKey, componentType });
  }
  return out;
}
function astudioDailyGrantExists(body) {
  const root = body !== null && typeof body === "object" ? body : {};
  const data = root["data"] !== null && typeof root["data"] === "object" ? root["data"] : root;
  const rows = Array.isArray(data["items"]) ? data["items"] : Array.isArray(data["list"]) ? data["list"] : Array.isArray(data["records"]) ? data["records"] : [];
  const today = (/* @__PURE__ */ new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const r = row;
    const title = typeof r["title"] === "string" ? r["title"] : typeof r["reason"] === "string" ? r["reason"] : "";
    const when = typeof r["createTime"] === "string" ? r["createTime"] : typeof r["time"] === "string" ? r["time"] : "";
    const op = String(r["operation"] ?? r["type"] ?? "").toUpperCase();
    if (op !== "GRANT") continue;
    if (!title.includes(ASTUDIO_DAILY_GRANT_TITLE)) continue;
    if (when !== "" && !when.startsWith(today)) continue;
    return true;
  }
  return false;
}
async function checkinGet(pathWithQuery, opts) {
  try {
    return await usageGet(pathWithQuery, opts);
  } catch (err) {
    if (err instanceof QuotaError) throw new CheckinError(err.message);
    throw err;
  }
}
async function checkinPost(path, body, opts) {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${path}`, {
      method: "POST",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (err) {
    throw new CheckinError(
      controller.signal.aborted ? `AStudio ${path} 超时(${timeoutMs}ms)` : `AStudio ${path} 连接失败:${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw classify_astudio_error(resp.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`AStudio ${path} 响应不是 JSON: ${text.slice(0, 200)}`);
  }
}
async function astudioCheckin(account, opts) {
  const extras = account.extras ?? {};
  const cookies = {
    ssoSessionId: account.ssoSessionId ?? (typeof extras["ssoSessionId"] === "string" ? extras["ssoSessionId"] : ""),
    accountId: account.accountId ?? (typeof extras["accountId"] === "string" ? extras["accountId"] : ""),
    token: account.token ?? (typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== "" ? extras["cookie_token"] : typeof extras["token"] === "string" ? extras["token"] : "")
  };
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new CheckinCredentialError("该 astudio 账号缺少 ssoSessionId/accountId/token Cookie");
  }
  const o = { ...opts, cookies };
  const day = (/* @__PURE__ */ new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const base = {
    provider: "astudio",
    username: account.username,
    index: account.index,
    day,
    credit: 0
  };
  const details = await checkinGet(`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`, o);
  if (astudioDailyGrantExists(details)) {
    return {
      ...base,
      claimed: false,
      already: true,
      would_claim: false,
      enabled: true,
      code: null,
      message: "今日已领取每日登录赠送（明细已入账）",
      popup: null
    };
  }
  const pending = await checkinGet(ASTUDIO_POPUPS_PENDING_PATH, o);
  const popups = parse_astudio_pending_popups(pending);
  const popup = popups[0] ?? null;
  if (popup === null) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: false,
      enabled: false,
      code: null,
      // 文案明确说「今天没发」而不是「报错」——用户看到「没有可领取的弹窗」会以为
      // 是接口出错；「今日未收到签到奖励」才是他要的结论（2026-12-15 定案）。
      message: "今日未收到签到奖励（明细无每日登录赠送）",
      popup: null
    };
  }
  if (!opts.confirm) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: true,
      enabled: true,
      code: null,
      message: "今日可签到；需显式确认(confirm=true)才会领取",
      popup
    };
  }
  const result = await checkinPost(ASTUDIO_POPUPS_COMPLETE_PATH, {
    popupId: popup.popupId,
    instanceKey: popup.instanceKey
  }, o);
  const body = result !== null && typeof result === "object" ? result : {};
  const envelopeCode = Number(body["code"] ?? body["status"] ?? 0);
  if (Number.isFinite(envelopeCode) && envelopeCode !== 0) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: false,
      enabled: true,
      code: envelopeCode,
      message: typeof body["message"] === "string" ? body["message"] : "领取失败",
      popup
    };
  }
  return {
    ...base,
    claimed: true,
    already: false,
    would_claim: false,
    enabled: true,
    code: 0,
    message: typeof body["message"] === "string" && body["message"] !== "" ? body["message"] : "领取成功",
    credit: 100,
    popup
  };
}

// src/plugin-builtin-astudio.ts
async function usageOf(getAuth, hostFetch) {
  const snapshot = await getAuth();
  const raw = snapshot;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await astudioProbeQuota(
    {
      credentialKey: `astudio/${username}`,
      provider: "astudio",
      username,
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
}
async function checkinOf(getAuth, hostFetch) {
  const snapshot = await getAuth();
  const raw = snapshot;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await astudioCheckin(
    {
      index: 0,
      username,
      ssoSessionId: typeof raw["ssoSessionId"] === "string" ? raw["ssoSessionId"] : null,
      accountId: typeof raw["accountId"] === "string" ? raw["accountId"] : null,
      token: typeof raw["cookie_token"] === "string" && raw["cookie_token"] !== "" ? raw["cookie_token"] : typeof raw["token"] === "string" && raw["token"] !== "" ? raw["token"] : typeof snapshot["cookie"] === "string" && snapshot["cookie"] !== "" ? snapshot["cookie"] : typeof snapshot["access"] === "string" ? snapshot["access"] : null,
      extras: raw
    },
    { fetchFn: hostFetch, confirm: true }
  );
  if (result.already) {
    return { outcome: "done", credit: result.credit, message: result.message };
  }
  if (result.claimed) {
    return { outcome: "claimed", credit: result.credit, message: result.message };
  }
  return { outcome: "failed", message: result.message };
}
var spec = {
  providerId: "astudio",
  vendorId: "astudio",
  name: "AStudio",
  family: "responses",
  baseUrlOf: () => ASTUDIO_MODEL_BASE,
  endpointPath: ASTUDIO_RESPONSES_PATH,
  headersOf: (apiKey) => build_astudio_model_headers(apiKey, true),
  /** 面板额度：积分余额 + 会员状态（走计费站，凭据用 raw 里的 Cookie 三件套）。 */
  usageOf,
  /** 面板签到：每日登录赠送（走计费站，凭据用 raw 里的 Cookie 三件套）。 */
  checkinOf
};
var plugin = makeBuiltinPlugin(spec);
var plugin_builtin_astudio_default = plugin;
export {
  plugin_builtin_astudio_default as default
};
//# sourceMappingURL=astudio-magpie-plugin.mjs.map
