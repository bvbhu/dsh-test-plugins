// src/plugin-builtin-minimax.ts
import { randomUUID as randomUUID2 } from "node:crypto";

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

// core/collector/quota.ts
import { randomBytes as randomBytes5 } from "node:crypto";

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
var SIGNIN_SIGNATURE_SALT = "I*7Cf%WZ#S&%1RlZJ&C2";
var SIGNIN_SIGNATURE_SUFFIX = "ooui";
var OP_TICKET_LITERAL = "undefined";
var MINIMAX_BASE_CN = "https://agent.minimaxi.com";
var MINIMAX_BASE_GLOBAL = "https://agent.minimax.io";
var MINIMAX_SIGNIN_STATUS_PATH = "/minimax-cloud/api/v1/signin/status";
var MINIMAX_SIGNIN_CLAIM_PATH = "/minimax-cloud/api/v1/signin/claim";
var MINIMAX_CREDIT_PATH = "/matrix/api/v1/commerce/get_membership_info";
var MINIMAX_CREDIT_DETAILS_PATH = "/minimax-cloud/api/v1/credit/details";
var MINIMAX_WEB_USER_AGENT = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/141.0.0.0 Safari/537.36";
var MINIMAX_DESKTOP_USER_AGENT = "MiniMaxAgent Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) MiniMaxAgent/{version} Chrome/148.0.7778.280 Safari/537.36";
var MINIMAX_DESKTOP_VERSION = "3.0.73";
var MINIMAX_TIMEOUT_MS = 6e4;
var DEFAULT_MINIMAX_SIGNIN_PROFILE = {
  lang: "en",
  osName: "Windows",
  browserName: "Chrome",
  browserLanguage: "en-US",
  browserPlatform: "Win32",
  timezoneOffsetMin: 480,
  deviceMemory: 16,
  cpuCoreNum: 8,
  screenWidth: 1920,
  screenHeight: 1080
};
function md5Hex(value) {
  return createHash3("md5").update(value, "utf8").digest("hex");
}
function formEncode(value) {
  return encodeURIComponent(value).replace(/%20/g, "+");
}
function xSignature(unixSeconds, body) {
  return md5Hex(`${unixSeconds}${SIGNIN_SIGNATURE_SALT}${body}`);
}
function yy(signUrl, body, unixMs) {
  return md5Hex(
    `${encodeURIComponent(signUrl)}_${body}${md5Hex(String(unixMs))}${SIGNIN_SIGNATURE_SUFFIX}`
  );
}
function baseUrlOf(cred) {
  const explicit = (cred.baseUrl ?? "").trim();
  if (explicit) return explicit.replace(/\/+$/, "");
  return cred.region === "cn" ? MINIMAX_BASE_CN : MINIMAX_BASE_GLOBAL;
}
function userAgentOf(cred) {
  return cred.bearer ? MINIMAX_DESKTOP_USER_AGENT.replace("{version}", MINIMAX_DESKTOP_VERSION) : MINIMAX_WEB_USER_AGENT;
}
function numericUserIdOf(userId) {
  const value = String(userId ?? "").trim();
  return /^\d+$/.test(value) ? value : "0";
}
function buildSigninQuery(cred, unixMs, forSignature, profile = DEFAULT_MINIMAX_SIGNIN_PROFILE) {
  const width = cred.screenWidth || profile.screenWidth;
  const height = cred.screenHeight || profile.screenHeight;
  const pairs = [
    ["device_platform", "web"],
    ["biz_id", "3"],
    ["app_id", "3001"],
    ["version_code", "22201"],
    ["unix", String(unixMs)],
    ["timezone_offset", String(profile.timezoneOffsetMin * 60)],
    ["sys_language", profile.lang],
    ["lang", profile.lang],
    ["uuid", cred.uuid],
    ["device_id", cred.deviceId],
    ["os_name", profile.osName],
    ["browser_name", profile.browserName],
    ["device_memory", String(profile.deviceMemory)],
    ["cpu_core_num", String(profile.cpuCoreNum)],
    ["browser_language", profile.browserLanguage],
    ["browser_platform", profile.browserPlatform],
    ["user_id", numericUserIdOf(cred.userId)],
    ["op_ticket", OP_TICKET_LITERAL],
    ["screen_width", String(width)],
    ["screen_height", String(height)],
    ["token", cred.bearer ? "" : cred.token],
    ["client", "web"]
  ];
  const out = [];
  for (const [key, value] of pairs) {
    if (key === "op_ticket" && !forSignature) continue;
    if (!value && key !== "op_ticket") continue;
    out.push(`${key}=${formEncode(value)}`);
  }
  return out.join("&");
}
function signinTarget(cred, path, opts = {}, profile = DEFAULT_MINIMAX_SIGNIN_PROFILE) {
  const unixMs = opts.unixMs ?? Date.now();
  const method = opts.method ?? "GET";
  const body = opts.body ?? "";
  const signed = `${path}?${buildSigninQuery(cred, unixMs, true, profile)}`;
  const wire = `${path}?${buildSigninQuery(cred, unixMs, false, profile)}`;
  return {
    method,
    url: `${baseUrlOf(cred)}${wire}`,
    signUrl: signed,
    unixMs,
    body,
    checkin: true
  };
}
function minimaxHeaders(cred, target) {
  const base = baseUrlOf(cred);
  const unixSeconds = Math.floor(target.unixMs / 1e3);
  const yyBody = target.checkin ? "{}" : target.body;
  const headers = {
    accept: target.checkin ? "*/*" : "application/json, text/plain, */*",
    "content-type": "application/json",
    origin: base,
    referer: `${base}/`,
    "user-agent": userAgentOf(cred),
    token: cred.token,
    "x-timestamp": String(unixSeconds),
    "x-signature": xSignature(unixSeconds, target.body),
    yy: yy(target.signUrl, yyBody, target.unixMs)
  };
  if (cred.bearer) {
    headers["Authorization"] = `Bearer ${cred.bearer}`;
    delete headers["token"];
  }
  return headers;
}
function num(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value;
  if (typeof value === "string") {
    const n = Number(value);
    return Number.isFinite(n) ? n : 0;
  }
  return 0;
}
function str(value) {
  return typeof value === "string" ? value : "";
}
function coreOf(payload) {
  const data = payload["data"];
  return typeof data === "object" && data !== null && !Array.isArray(data) ? data : payload;
}
function parseSigninPanel(core) {
  const days = [];
  const raw = core["days"];
  if (Array.isArray(raw)) {
    for (const item of raw) {
      if (typeof item !== "object" || item === null) continue;
      const rec = item;
      days.push({
        dayNo: num(rec["day_no"]),
        points: num(rec["points"]),
        status: num(rec["status"]),
        isToday: rec["is_today"] === true
      });
    }
  }
  return { scene: num(core["scene"]), days };
}
function panelClaimedToday(panel) {
  const today = panel.days.find((d) => d.isToday);
  return today !== void 0 && today.status === 3;
}
function panelTodayPoints(panel) {
  const today = panel.days.find((d) => d.isToday);
  return today ? today.points : 0;
}
function parseSigninClaim(core) {
  const panelRaw = core["panel"];
  return {
    claimId: num(core["claim_id"]),
    result: num(core["claim_result"]),
    dayNo: num(core["day_no"]),
    points: num(core["points"]),
    panel: typeof panelRaw === "object" && panelRaw !== null && !Array.isArray(panelRaw) ? parseSigninPanel(panelRaw) : null
  };
}
function parseCredit(core) {
  const summary = core["op_credit_summary"];
  let credit;
  if (typeof summary === "object" && summary !== null && !Array.isArray(summary)) {
    const s = summary;
    credit = {
      planName: str(core["plan_name"]),
      planType: num(core["plan_type"]),
      total: num(s["total_remaining_amount"]),
      free: num(s["free_remaining_amount"]),
      purchased: num(s["purchased_remaining_amount"])
    };
  } else {
    credit = {
      planName: str(core["plan_name"]),
      planType: num(core["plan_type"]),
      total: num(core["opcredit_balance"]) || num(core["total_remains_credit"]),
      free: 0,
      purchased: 0
    };
  }
  const opGroupId = str(core["op_group_id"]);
  if (opGroupId !== "") credit.opGroupId = opGroupId;
  return credit;
}
function epochSeconds(value) {
  const n = num(value);
  if (n <= 0) return 0;
  return n > 1e11 ? Math.floor(n / 1e3) : n;
}
function parseCreditGrants(core) {
  const raw = core["details"];
  if (!Array.isArray(raw)) return [];
  const out = [];
  for (const item of raw) {
    if (typeof item !== "object" || item === null) continue;
    const rec = item;
    out.push({
      grantedAt: epochSeconds(rec["granted_at_ms"] ?? rec["granted_at"]),
      expiresAt: epochSeconds(rec["expire_at_ms"] ?? rec["expires_at"] ?? rec["expire_at"]),
      granted: num(rec["granted_amount"] ?? rec["granted"]),
      remaining: num(rec["remaining_amount"] ?? rec["remaining"])
    });
  }
  return out;
}
function earliestGrantExpiry(grants) {
  let best = null;
  for (const g of grants) {
    if (g.remaining <= 0) continue;
    if (g.expiresAt <= 0) continue;
    if (best === null || g.expiresAt < best) best = g.expiresAt;
  }
  return best;
}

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

// core/connectors/minimax-signin.ts
function targetOf(account, path, opts = {}) {
  const target = signinTarget(account, path, {
    method: opts.method ?? "GET",
    body: opts.body ?? ""
  });
  return {
    url: target.url,
    method: target.method,
    headers: minimaxHeaders(account, target),
    body: target.body === "" ? void 0 : target.body
  };
}
async function callJson(account, path, label, opts = {}) {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? MINIMAX_TIMEOUT_MS;
  const send = async (acct) => {
    const req = targetOf(acct, path, { method: opts.method, body: opts.body });
    try {
      return await fetchFn(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        throw new CheckinError(`minimax ${label} 请求超时(${timeoutMs}ms)`);
      }
      throw new CheckinError(
        `minimax ${label} 请求失败: ${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  let resp = await send(account);
  let renewFailure = null;
  let retriedWithNewToken = false;
  if ((resp.status === 401 || resp.status === 403) && opts.onAuthExpired) {
    try {
      const renewed = await opts.onAuthExpired(account);
      if (renewed !== null) {
        retriedWithNewToken = true;
        resp = await send(renewed);
      } else {
        renewFailure = "没有可用的 refresh_token(续期回调返回 null)";
      }
    } catch (err) {
      renewFailure = err instanceof Error ? err.message : String(err);
    }
  }
  let text;
  try {
    text = await resp.text();
  } catch (err) {
    throw new CheckinError(
      `minimax ${label} 读取响应失败: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  if (resp.status === 401 || resp.status === 403) {
    let suffix = "";
    if (opts.onAuthExpired) {
      suffix = renewFailure !== null ? `(自动续期未成功: ${renewFailure})` : retriedWithNewToken ? "(已用 refresh_token 换新令牌并重试,上游仍拒绝:请检查设备指纹或账号状态)" : "(已尝试用 refresh_token 自动续期,仍失败)";
    }
    throw new CheckinError(
      `minimax ${label} 鉴权失败(HTTP ${resp.status}):凭据可能已过期${suffix}`
    );
  }
  if (resp.status >= 400) {
    throw new CheckinError(`minimax ${label} HTTP ${resp.status}: ${text.slice(0, 200)}`);
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) {
    throw new CheckinError(`minimax ${label} 返回非 JSON: ${trimmed.slice(0, 200)}`);
  }
  let payload;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    throw new CheckinError(`minimax ${label} 返回非法 JSON: ${trimmed.slice(0, 200)}`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new CheckinError(`minimax ${label} 返回非对象`);
  }
  return payload;
}
async function minimaxSigninStatus(account, opts = {}) {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_SIGNIN_STATUS_PATH, "signin status", opts);
  return parseSigninPanel(coreOf(payload));
}
async function minimaxSigninClaim(account, opts = {}) {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_SIGNIN_CLAIM_PATH, "signin claim", {
    ...opts,
    method: "POST",
    body: "{}"
  });
  return parseSigninClaim(coreOf(payload));
}
async function minimaxCredit(account, opts = {}) {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_CREDIT_PATH, "credit", {
    ...opts,
    method: "POST",
    body: "{}"
  });
  return parseCredit(coreOf(payload));
}
async function minimaxCreditGrants(account, opts = {}) {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_CREDIT_DETAILS_PATH, "credit details", opts);
  return parseCreditGrants(coreOf(payload));
}
var MINIMAX_IDENTITY_TIMEOUT_MS = 15e3;
async function minimaxMembershipIdentity(account, opts = {}) {
  try {
    requireDevice(account);
    const payload = await callJson(account, MINIMAX_CREDIT_PATH, "membership identity", {
      fetchFn: opts.fetchFn,
      timeoutMs: opts.timeoutMs ?? MINIMAX_IDENTITY_TIMEOUT_MS,
      method: "POST",
      body: "{}"
    });
    const raw = coreOf(payload)["op_group_id"];
    const opGroupId = typeof raw === "string" ? raw.trim() : "";
    return opGroupId !== "" ? { opGroupId } : null;
  } catch {
    return null;
  }
}
function requireDevice(account) {
  if (!(account.uuid ?? "").trim() || !(account.deviceId ?? "").trim()) {
    throw new CheckinError("minimax 账号缺少 uuid / device_id,无法构造签名请求");
  }
  if (!(account.token ?? "").trim() && !(account.bearer ?? "").trim()) {
    throw new CheckinError("minimax 账号没有可用令牌");
  }
}
var MINIMAX_ACCOUNT_ORIGINS = {
  cn: "https://account.minimax.cn",
  global: "https://account.minimax.io"
};
var MINIMAX_OAUTH_CLIENT_ID = "mcode-public";
var DEVICE_OAUTH_SCOPE = "agent.default";
var DEVICE_OAUTH_AUDIENCE = "agent-backend";
var DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";
function b64url(buf) {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}
function pkcePair() {
  const verifier = b64url(randomBytes4(32));
  const challenge = b64url(createHash6("sha256").update(verifier, "ascii").digest());
  return { verifier, challenge };
}
async function minimaxDeviceChallenge(region, deps = {}) {
  const origin = MINIMAX_ACCOUNT_ORIGINS[region];
  const { verifier, challenge } = pkcePair();
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 3e4;
  let resp;
  try {
    resp = await fetchFn(`${origin}/oauth2/device/code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: MINIMAX_OAUTH_CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: DEVICE_OAUTH_SCOPE,
        audience: DEVICE_OAUTH_AUDIENCE
      }),
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new CheckinError(`minimax 申请设备码超时(${timeoutMs}ms)`);
    }
    throw new CheckinError(
      `minimax 申请设备码失败: ${err instanceof Error ? err.message : String(err)}`
    );
  }
  const text = await resp.text();
  if (resp.status >= 400) {
    throw new CheckinError(`minimax 申请设备码被拒(HTTP ${resp.status}): ${text.slice(0, 300)}`);
  }
  let json;
  try {
    const parsed = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    json = parsed;
  } catch {
    throw new CheckinError(`minimax 设备码响应形状不对: ${text.slice(0, 300)}`);
  }
  const deviceCode = typeof json["device_code"] === "string" ? json["device_code"] : "";
  const userCode = typeof json["user_code"] === "string" ? json["user_code"] : "";
  if (deviceCode === "" || userCode === "") {
    throw new CheckinError(`minimax 设备码响应缺少 device_code/user_code: ${text.slice(0, 300)}`);
  }
  const verifyUrl = typeof json["verification_uri_complete"] === "string" && json["verification_uri_complete"] !== "" ? json["verification_uri_complete"] : `${origin}/oauth-authorize?user_code=${encodeURIComponent(userCode)}`;
  const expiresInRaw = json["expires_in"];
  const intervalRaw = json["interval"];
  return {
    deviceCode,
    userCode,
    verifyUrl,
    verifier,
    expiresInS: typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw) && expiresInRaw > 0 ? expiresInRaw : 300,
    intervalS: typeof intervalRaw === "number" && Number.isFinite(intervalRaw) && intervalRaw > 0 ? intervalRaw : 3
  };
}
function jwtClaimsOf(token) {
  const parts = String(token ?? "").split(".");
  if (parts.length < 2) return {};
  try {
    const parsed = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed) ? parsed : {};
  } catch {
    return {};
  }
}
function claimStringOf(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}
async function minimaxDeviceToken(challenge, region, opts = {}) {
  const origin = MINIMAX_ACCOUNT_ORIGINS[region];
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const sleep = opts.sleep ?? ((ms) => new Promise((resolve) => setTimeout(resolve, ms)));
  let intervalS = Math.max(1, challenge.intervalS || 3);
  const deadline = now() + challenge.expiresInS * 1e3;
  let lastError = "";
  while (now() < deadline) {
    if (opts.signal?.aborted) throw new CheckinError("minimax 设备码授权已取消");
    await sleep(intervalS * 1e3);
    if (opts.signal?.aborted) throw new CheckinError("minimax 设备码授权已取消");
    let resp;
    try {
      resp = await fetchFn(`${origin}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: MINIMAX_OAUTH_CLIENT_ID,
          grant_type: DEVICE_GRANT_TYPE,
          device_code: challenge.deviceCode,
          code_verifier: challenge.verifier
        }).toString(),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 3e4)
      });
    } catch (err2) {
      if (err2 instanceof Error && err2.name === "TimeoutError") {
        lastError = `轮询超时`;
        continue;
      }
      lastError = err2 instanceof Error ? err2.message : String(err2);
      continue;
    }
    const text = await resp.text();
    let json;
    try {
      const parsed = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not object");
      }
      json = parsed;
    } catch {
      lastError = `非 JSON 响应(HTTP ${resp.status}): ${text.slice(0, 200)}`;
      continue;
    }
    const accessToken = typeof json["access_token"] === "string" ? json["access_token"] : "";
    if (accessToken !== "") {
      const idClaims = jwtClaimsOf(typeof json["id_token"] === "string" ? json["id_token"] : "");
      const accessClaims = jwtClaimsOf(accessToken);
      const pick = (keys) => claimStringOf(idClaims, keys) || claimStringOf(accessClaims, keys) || claimStringOf(json, keys);
      const expiresIn = json["expires_in"];
      return {
        accessToken,
        refreshToken: typeof json["refresh_token"] === "string" ? json["refresh_token"] : "",
        expiresInS: typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0 ? expiresIn : null,
        userId: pick(["user_id", "sub", "userId", "uid", "id"]),
        email: pick(["email"]),
        phone: pick(["phone", "phone_number", "mobile", "phoneNumber"])
      };
    }
    const err = typeof json["error"] === "string" ? json["error"] : "";
    if (err === "authorization_pending" || err === "") {
      lastError = "";
      continue;
    }
    if (err === "slow_down") {
      intervalS = Math.min(intervalS + 5, 30);
      lastError = "";
      continue;
    }
    const desc = typeof json["error_description"] === "string" ? json["error_description"] : "";
    throw new CheckinError(
      `minimax 设备授权失败(${err || "unknown"}): ${desc.slice(0, 200)}`
    );
  }
  throw new CheckinError(
    `minimax 设备码在有效期内未被授权${lastError ? `(${lastError})` : ""} —— 请重新发起`
  );
}
function minimaxAccountOf(input) {
  const raw = input.extra ?? {};
  const str2 = (key) => {
    const v = raw[key];
    return typeof v === "string" ? v.trim() : "";
  };
  const numOf = (key) => {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  const token = input.token ?? "";
  const bearer = str2("bearer") || (str2("kind") === "oauth" && token ? token : "");
  return {
    region: (input.region ?? "").trim().toLowerCase() === "global" ? "global" : "cn",
    token,
    bearer: bearer || null,
    uuid: str2("uuid"),
    deviceId: str2("device_id"),
    // ⚠️ **只认 `user_id`,不认 `uid`**(2026-12-16 用户报「minimax 明细接口 400」):
    // `raw.uid` 存的是**显示名**(设备码登录时 phone>email>userId 全都没有时的
    // 哈希兜底,形如 `mm-033ecfc6`),不是账号 user_id。上游只认**纯数字** user_id,
    // 把显示名塞进去 ⇒ 明细接口恒 400 `{"errorCode":50001}`。
    // (wire 层还有一道 `numericUserIdOf` 兜底,这里从源头就不混。)
    userId: str2("user_id") || null,
    baseUrl: str2("base_url") || null,
    screenWidth: numOf("screen_width"),
    screenHeight: numOf("screen_height")
  };
}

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
var MINIMAX_QUOTA_TIMEOUT_MS = 3e4;
async function probe_minimax_quota(account, opts = {}) {
  const raw = account.extras ?? {};
  const cred = minimaxAccountOf({
    token: account.token,
    region: (account.region ?? "").toString().trim().toLowerCase() || "cn",
    extra: raw
  });
  if (!cred.uuid || !cred.deviceId) {
    throw new QuotaError("minimax 账号缺少 uuid / device_id,无法构造签名请求");
  }
  if (opts.baseUrl) cred.baseUrl = opts.baseUrl;
  const fetchedAt = Math.floor(Date.now() / 1e3);
  const httpOpts = {
    fetchFn: opts.fetchFn,
    timeoutMs: opts.timeoutMs ?? MINIMAX_QUOTA_TIMEOUT_MS,
    // 401 时自动 refresh 续期并重试(2026-11-07):token 寿命数小时,
    // 续期由调用方提供(它持有凭据库),这里只透传。
    onAuthExpired: opts.onAuthExpired
  };
  const credit = await minimaxCredit(cred, httpOpts);
  let packs = [];
  let expiresAt = null;
  let grantError = null;
  if (opts.withGrants !== false) {
    try {
      const grants = await minimaxCreditGrants(cred, httpOpts);
      expiresAt = earliestGrantExpiry(grants);
      packs = grants.map((g, i) => ({
        name: `grant#${i + 1}`,
        limit: g.granted,
        used: Math.max(0, g.granted - g.remaining),
        remain: g.remaining,
        expires_at: g.expiresAt > 0 ? g.expiresAt : null,
        counts_for_expiry: g.remaining > 0 && g.expiresAt > 0,
        extra: { granted_at: g.grantedAt }
      }));
    } catch (err) {
      grantError = err instanceof Error ? err.message : String(err);
    }
  }
  return {
    credentialKey: account.credentialKey,
    remaining: credit.total,
    // minimax 没有「总额」概念(充值/活动发放),与 workbuddy 同口径给 null。
    limit: null,
    expires_at: expiresAt,
    fetched_at: fetchedAt,
    packs,
    error: grantError,
    // 上游账号身份(task-25):membership 应答里带回的 op_group_id,宿主据此
    // 回填写进 raw(判重链第 1 级只认 raw.opGroupId —— 历史座位没有它,
    // 同账号重登每轮堆 #N)。没读到就不给键。
    ...credit.opGroupId !== void 0 ? { opGroupId: credit.opGroupId } : {}
  };
}

// src/plugin-builtin-minimax.ts
var MINIMAX_BASE_CN2 = "https://agent.minimaxi.com";
var MINIMAX_BASE_GLOBAL2 = "https://agent.minimax.io";
function minimaxAccountOfSnapshot(snapshot) {
  const raw = snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : {};
  const flat = snapshot;
  const token = typeof snapshot["access"] === "string" && snapshot["access"] !== "" ? snapshot["access"] : typeof snapshot["key"] === "string" && snapshot["key"] !== "" ? snapshot["key"] : typeof snapshot["cookie"] === "string" && snapshot["cookie"] !== "" ? snapshot["cookie"] : typeof snapshot["secret"] === "string" ? snapshot["secret"] : "";
  const region = typeof flat["region"] === "string" ? flat["region"] : "cn";
  return {
    account: minimaxAccountOf({ token, region, extra: flat }),
    raw: flat
  };
}
function renewHookOf(ctx) {
  const renew = ctx?.renewCredential;
  if (renew === void 0 || !ctx || ctx.username === "") return void 0;
  return async (account) => {
    const out = await renew(ctx.username);
    if (out === null) return null;
    return { ...account, token: out.access, bearer: account.bearer ? out.access : null };
  };
}
async function usageOf(getAuth, hostFetch, ctx) {
  const snapshot = await getAuth();
  const { account, raw } = minimaxAccountOfSnapshot(snapshot);
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await probe_minimax_quota(
    {
      credentialKey: `minimax/${username}`,
      provider: "minimax",
      username,
      token: account.token,
      region: account.region,
      // uuid / device_id 都在 raw 里（probe 内部 minimaxAccountOf 要用它们签名）。
      extras: raw
    },
    {
      fetchFn: hostFetch,
      ...renewHookOf(ctx) ? { onAuthExpired: renewHookOf(ctx) } : {}
    }
  );
  return {
    windows: [
      {
        name: "额度",
        // minimax 没有「总额」概念（充值/活动发放），limit 恒 null ——
        // used 百分比算不出来，只摆余额（probe 已按同口径给 limit:null）。
        used: null,
        amount: result.remaining ?? void 0,
        limit: result.limit ?? void 0,
        // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
        // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
        // 成功」、due-first 排序键全并列。口径：probe 快照的 `expires_at` 是唯一来源
        // （minimax 的 `earliestGrantExpiry` 已算好「还有余额的发放里最早到期」）。
        ...resetsAtOf(result) !== void 0 ? { resetsAt: resetsAtOf(result) } : {}
      }
    ],
    signIn: "kept",
    // 上游账号身份（task-25，2026-12-19 用户实测「修了判重仍重复出座位」）：
    // probe 每轮打 membership，快照带回 op_group_id；宿主 pluginUsage 收到后
    // 回填写进 raw —— 判重链第 1 级（op_group_id 命中已有座位）只认 raw.opGroupId，
    // 历史座位没有它 ⇒ 同账号重登每轮堆 #N。值没变宿主不写库。
    ...result.opGroupId ? { opGroupId: result.opGroupId } : {}
  };
}
async function checkinOf(getAuth, hostFetch, ctx) {
  const snapshot = await getAuth();
  const { account } = minimaxAccountOfSnapshot(snapshot);
  const renew = renewHookOf(ctx);
  const opts = {
    fetchFn: hostFetch,
    ...renew ? { onAuthExpired: renew } : {}
  };
  const panel = await minimaxSigninStatus(account, opts);
  if (panelClaimedToday(panel)) {
    return {
      outcome: "done",
      credit: panelTodayPoints(panel),
      message: "今日已签到"
    };
  }
  const claim = await minimaxSigninClaim(account, opts);
  return {
    outcome: "claimed",
    credit: claim.points,
    message: "已签到"
  };
}
var spec = {
  providerId: "minimax",
  vendorId: "minimax",
  name: "MiniMax",
  family: "anthropic",
  /** 从凭据 raw 的 `region` 取 base URL。 */
  baseUrlOf(extra) {
    const region = typeof extra["region"] === "string" ? extra["region"] : "cn";
    return region === "global" ? MINIMAX_BASE_GLOBAL2 : MINIMAX_BASE_CN2;
  },
  /** minimax LLM 端点只认 Bearer + anthropic-version（不签名、不带设备查询串）。 */
  headersOf(apiKey, _extra) {
    return {
      Authorization: `Bearer ${apiKey}`,
      "anthropic-version": "2023-06-01"
    };
  },
  /** minimax 的 LLM 端点路径不是标准 `/v1/messages`，而是 `/mavis/api/v1/llm/v1/messages`。 */
  endpointPath: "/mavis/api/v1/llm/v1/messages",
  /**
   * 设备码登录 / 重新授权（2026-12-16，用户报「minimax 没有手动触发的登录功能」）。
   *
   * 背景：access token 约 12 小时过期，refresh_token 被上游轮换作废后（实测
   * `this refresh token can no longer be used`）只能重新授权；原先唯一入口是
   * 命令行 `scripts/minimax-device-login.mjs`。这里把同一流程（RFC 8628 +
   * PKCE S256）搬进插件 —— 面板「接入账号」区自动出现登录入口，点开即发起。
   *
   * 流程：authorize 申请设备码（一次 POST）→ 面板打开 verification_uri_complete
   * 让用户授权 → 宿主后台跑 callback 轮询 token（`method:"auto"`，与 workbuddy
   * 扫码同一模式）→ 成功后由宿主 persistSuccess 写 vault（插件不碰库）。
   *
   * ⚠️ 设备指纹：每次授权生成**新** uuid / device_id（官方客户端每账号一套，
   * 签名请求要用；旧指纹绑定的旧会话本来就已失效，不复用 —— 脚本同款定案）。
   * ⚠️ 身份：access token 是不透明令牌（`mmoat_…`），uid 按 id_token/access_token
   * 的 claims 取 phone/email/user_id。**全都没有时不写 uid**（task-9，2026-12-18）：
   * 早前的兜底是 access_token 哈希（`mm-<sha256前8>`）—— access_token 每次登录
   * 都变 ⇒ uid 每次都变 ⇒ accountKeyOf 判重永远失败 ⇒ 同一账号每次重登都开新
   * 座位（minimax#2/#3…），旧行被上游作废 refresh_token 变死号。
   * ⚠️ 上游账号身份（task-24，2026-12-19 用户报「我今天早上登录的是两个不同的
   * 账号」）：uid 全空时判重只能按 region，而 region 挡不住「同一账号的两个设备
   * 会话」—— 实测 `minimax` 与 `minimax#3` 的 `op_group_id` 逐字相同（额度、发放
   * 明细也逐字相同）。所以 callback 换到新 token 后**只读**打一次 membership，
   * 取 `op_group_id` 随 metadata 带回，宿主据此优先按它判重（命中已有座位就地
   * 覆盖，不开新座位）。探测失败（网络/401/字段缺失）就不写 opGroupId，宿主
   * 退化到旧判据（region → uid → 新建），登录照常成功。
   * ⚠️ 区域：当前用户两个号都是国内版（account.minimax.cn）；国际版如需再扩。
   */
  authMethods: [
    {
      type: "oauth",
      label: "设备码登录 / 重新授权",
      keyless: true,
      async authorize(hostFetch) {
        const device = await minimaxDeviceChallenge("cn", { fetchFn: hostFetch });
        return {
          url: device.verifyUrl,
          instructions: `在打开的页面里登录并授权（国内版，用户码 ${device.userCode}）。完成后这里会自动继续，无需手动刷新。`,
          method: "auto",
          // 浏览器由面板打开（opened:false），不抢用户的窗口管理权。
          opened: false,
          callback: async (_code, opts) => {
            const tok = await minimaxDeviceToken(device, "cn", {
              fetchFn: hostFetch,
              signal: opts?.signal
            });
            const uid = tok.phone || tok.email || tok.userId || "";
            const metadata = {
              kind: "oauth",
              region: "cn",
              uuid: randomUUID2(),
              device_id: String(Math.floor(1e7 + Math.random() * 89999999)),
              user_id: tok.userId,
              email: tok.email,
              phone: tok.phone,
              source: "device"
            };
            let opGroupId;
            try {
              const identity = await minimaxMembershipIdentity(
                minimaxAccountOf({ token: tok.accessToken, region: "cn", extra: metadata }),
                { fetchFn: hostFetch, timeoutMs: MINIMAX_IDENTITY_TIMEOUT_MS }
              );
              if (identity !== null) opGroupId = identity.opGroupId;
            } catch {
            }
            return {
              type: "success",
              access: tok.accessToken,
              refresh: tok.refreshToken,
              // 宿主按秒落库（normalizeExpiresSeconds）。
              ...tok.expiresInS !== null && tok.expiresInS > 0 ? { expires: Math.floor(Date.now() / 1e3) + tok.expiresInS } : {},
              // 空串时整个键都不给（persistSuccess 对「无 uid + metadata.region」
              // 走座位复用，不会把空串当身份）。
              ...uid !== "" ? { uid } : {},
              metadata: opGroupId !== void 0 ? { ...metadata, opGroupId } : metadata
            };
          }
        };
      }
    }
  ],
  /** 面板额度：复用 core 的 minimax 计费探针（签名凭据由 probe 内部构造）。 */
  usageOf,
  /** 面板签到：复用 core 的 minimax 签到面板（已签 → done；未签 → 领一次）。 */
  checkinOf,
  /**
   * 出站 fetch 包装：**401/403 → 自动续期 → 重试一次**（2026-12-16 用户报
   * 「minimax 为什么老是账号登录失效」）。
   *
   * 根因：access token（`mmoat_…`）约 12 小时过期，refresh_secret 长期有效；
   * 原生额度探测路径早已接了 `onAuthExpired` 自动续期（`panel/minimax-renew.ts`），
   * 但插件化的**模型请求路径**没接 —— 401 只能手动重登。这里补上。
   *
   * 做法：续期能力由宿主经 `options.renewCredential(username)` 注入（宿主闭包
   * 复用 `renewMinimaxAccount`：单飞合并 + `vault.rotate` 写回 + 上游真实原因），
   * 插件只负责「401 时请求续期、拿新 token 重试一次」。
   *
   * ⚠️ 只重试**一次**（与 `minimax-signin.ts:112` 同口径：续期后仍 401 说明
   * refresh_token 也废了，再试无意义）。
   * ⚠️ 续期请求带**显式 username**（凭据快照顶层）——两个账号共用 provider，
   * 不带账号会串号写回。
   * ⚠️ 无 refresh_secret / 续期失败 ⇒ 原样交回 401（不伪造错误体，由桥分类器报）。
   */
  fetchOf: (baseFetch, getContext) => {
    let currentAccess = getContext().access;
    const send = (input, init) => {
      if (init === void 0) return baseFetch(input);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${currentAccess}`);
      return baseFetch(input, { ...init, headers });
    };
    return async (input, init) => {
      const response = await send(input, init);
      if (response.status !== 401 && response.status !== 403) return response;
      const ctx = getContext();
      if (ctx.renewCredential === void 0) return response;
      const username = ctx.username;
      if (username === "") return response;
      let renewed = null;
      try {
        renewed = await ctx.renewCredential(username);
      } catch (err) {
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "authentication_error",
              message: err instanceof Error ? err.message : String(err)
            }
          }),
          { status: response.status, headers: { "content-type": "application/json" } }
        );
      }
      if (renewed === null) return response;
      if (typeof init?.body !== "string" && init?.body !== void 0) return response;
      currentAccess = renewed.access;
      return send(input, init);
    };
  }
};
var plugin_builtin_minimax_default = makeBuiltinPlugin(spec);
export {
  plugin_builtin_minimax_default as default
};
//# sourceMappingURL=minimax-magpie-plugin.mjs.map
