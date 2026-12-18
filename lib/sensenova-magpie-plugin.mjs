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

// core/connectors/sensenova-auth.ts
import {
  createCipheriv,
  createHash as createHash2,
  createPublicKey,
  publicEncrypt,
  randomBytes
} from "node:crypto";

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

// core/connectors/sensenova-usage.ts
var PLATFORM_BASE = "https://platform.sensenova.cn";
var POOL_USAGE_URL = `${PLATFORM_BASE}/lite/console/v1/tokenplan/pool-usage`;
var ATTR_RPM = "rpm_exhausted";
var ATTR_ENTITLEMENT = "entitlement_exhausted";
var ATTR_SHARED = "shared_or_transient";
var ATTR_UNKNOWN = "unknown";
var CODE_SHARED_RE = /429003|tpm\/rpm\s+limit/i;
var CODE_ENTITLEMENT_RE = /token\s+plan\s+entitlement\s+exhausted/i;
var CODE_RPM_RE = /code["\s:=]+8\b|rpm\s+exhausted/i;
function classify_rate_limit(body) {
  const text = body || "";
  if (CODE_ENTITLEMENT_RE.test(text)) {
    return ATTR_ENTITLEMENT;
  }
  if (CODE_SHARED_RE.test(text)) {
    return ATTR_SHARED;
  }
  if (CODE_RPM_RE.test(text)) {
    return ATTR_RPM;
  }
  return ATTR_UNKNOWN;
}
function sensenova_username(name) {
  return name.replace(/^sensenova-/, "");
}
function numOrNull(value) {
  if (value === null || value === void 0 || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}
function toEpochSeconds(value) {
  const n = numOrNull(value);
  if (n === null) return null;
  if (n === 0) return null;
  return n >= 1e11 ? Math.round(n / 1e3) : n;
}
function intRound(value) {
  return value === null ? null : Math.round(value);
}
function windowOf(raw) {
  if (!raw || typeof raw !== "object") return null;
  const w = raw;
  const limit = numOrNull(w["limit"]);
  const used = numOrNull(w["used"] ?? w["used_tokens"]);
  const givenRemain = numOrNull(w["remaining"] ?? w["remain"]);
  const remaining = givenRemain !== null ? givenRemain : limit !== null && used !== null ? Math.max(0, limit - used) : null;
  return {
    limit,
    used,
    remaining,
    reset_at: toEpochSeconds(w["reset_at"])
  };
}
function parse_pool_usage(data) {
  const root = data && typeof data === "object" ? data : {};
  const planRaw = root["plan"] && typeof root["plan"] === "object" ? root["plan"] : {};
  const poolsRaw = root["pools"];
  const poolList = Array.isArray(poolsRaw) ? poolsRaw : poolsRaw && typeof poolsRaw === "object" ? Object.values(poolsRaw) : [];
  const pools = [];
  let grantKnown = false;
  let grantSum = 0;
  let weekLimit = 0;
  let weekRemaining = 0;
  let weekFound = false;
  let dedicatedKnown = false;
  let dedicatedSum = 0;
  for (const item of poolList) {
    if (!item || typeof item !== "object") continue;
    const pool = item;
    const typeRaw = typeof pool["pool_type"] === "string" ? pool["pool_type"].trim() : "";
    const nameRaw = typeof pool["name"] === "string" && pool["name"].trim() !== "" ? pool["name"].trim() : typeRaw !== "" ? typeRaw : "(未命名)";
    const isDedicated = typeRaw === "dedicated";
    const grant = intRound(numOrNull(pool["grant_balance"]));
    if (grant !== null) {
      if (isDedicated) {
        dedicatedKnown = true;
        dedicatedSum += grant;
      } else {
        grantKnown = true;
        grantSum += grant;
      }
    }
    const w5 = windowOf(pool["window_5h"]);
    const w7 = windowOf(pool["window_7d"]);
    const week = w7 ?? w5;
    if (isDedicated) {
    } else if (week) {
      if (week.limit !== null) weekLimit += week.limit;
      if (week.remaining !== null) {
        weekRemaining += week.remaining;
        weekFound = true;
      }
    } else {
      const fallbackLimit = numOrNull(pool["week_limit"]);
      const fallbackRemain = numOrNull(pool["week_balance"] ?? pool["week_remaining"]);
      if (fallbackLimit !== null) weekLimit += fallbackLimit;
      if (fallbackRemain !== null) {
        weekRemaining += fallbackRemain;
        weekFound = true;
      }
    }
    pools.push({
      pool_type: typeRaw !== "" ? typeRaw : nameRaw,
      pool_name: nameRaw,
      grant_balance: grant,
      grant_expiry: toEpochSeconds(pool["nearest_grant_expiry"]),
      // 在途发放**不取整**(collector 同款):round(0.53)=1 会凭空造数字。
      grant_expiring_balance: numOrNull(pool["nearest_grant_expiring_balance"]),
      w5,
      w7
    });
  }
  const grantTotal = grantKnown ? grantSum : null;
  const remaining = grantKnown || weekFound ? Math.round((grantTotal ?? 0) + weekRemaining) : null;
  const limit = weekLimit > 0 ? Math.round(weekLimit) : null;
  return {
    plan_name: typeof planRaw["name"] === "string" ? planRaw["name"] : null,
    plan_type: typeof planRaw["type"] === "string" ? planRaw["type"] : null,
    pools,
    grant_total: grantTotal,
    grant_known: grantKnown,
    remaining,
    limit,
    dedicated_grant_total: dedicatedKnown ? dedicatedSum : null,
    dedicated_grant_known: dedicatedKnown
  };
}
function jwt_expiry_epoch_s(token) {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf-8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const exp = payload["exp"];
  const n = Number(exp);
  return Number.isFinite(n) && n > 0 ? n : null;
}
function display_window_of(input) {
  const w5 = input?.w5 ?? null;
  const w7 = input?.w7 ?? null;
  if (w5 === null && w7 === null) return null;
  if (w5 === null) return w7;
  if (w7 === null) return w5;
  const r5 = w5.remaining;
  const r7 = w7.remaining;
  if (r5 === null && r7 === null) return w5;
  if (r5 === null) return w7;
  if (r7 === null) return w5;
  return r5 <= r7 ? w5 : w7;
}
function rate_limit_reset_at(snapshot, nowEpochS) {
  if (!snapshot) return null;
  const w5Spent = snapshot.w5_remaining === 0;
  const w7Spent = snapshot.w7_remaining === 0;
  const candidates = [];
  if (w5Spent && typeof snapshot.w5_reset_at === "number" && snapshot.w5_reset_at > 0) {
    candidates.push(snapshot.w5_reset_at);
  }
  if (w7Spent && typeof snapshot.w7_reset_at === "number" && snapshot.w7_reset_at > 0) {
    candidates.push(snapshot.w7_reset_at);
  }
  if (candidates.length > 0) {
    const picked = Math.max(...candidates);
    return picked > nowEpochS ? picked : null;
  }
  if (typeof snapshot.expires_at === "number" && snapshot.expires_at > 0) {
    return snapshot.expires_at > nowEpochS ? snapshot.expires_at : null;
  }
  return null;
}

// core/connectors/sensenova-pool.ts
import { createHash } from "node:crypto";
import { Agent as HttpsAgent, request as httpsRequest } from "node:https";
import { Readable } from "node:stream";
var COOLDOWN_ON_HOLD = 5;
var WINDOW_RETRY_BACKOFF_S = [5, 10];
var MAX_HOLD_DELAY_S = 10;
var DEFAULT_QUOTA_EXHAUST_MS = 5 * 3600 * 1e3;
function sensenovaSnippet(body) {
  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  return text.replace(/\s+/g, " ").slice(0, 160);
}

// core/connectors/sensenova-auth.ts
var IAM_BASE = "https://iam.sensecoreapi.cn";
var OIDC_AUTH = "https://platform.sensenova.cn/oauth2/auth";
var OIDC_TOKEN = "https://signin.sensecore.cn/oauth2/token";
var JWKS_URL = "https://signin.sensecore.cn/.well-known/jwks.json";
var APIKEYS_URL = `${IAM_BASE}/iam/idp/v1/apiKeys`;
var SENSENOVA_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/152.0.0.0 Safari/537.36";
var CLIENT_ID = "nova";
var REDIRECT_URI = "https://platform.sensenova.cn";
var SCOPE = "openid offline offline_access";
var JWKS_KID = "public:hydra.openid.id-token";
function pkce() {
  const verifier = base64url(randomBytes(32));
  const challenge = base64url(createHash2("sha256").update(verifier, "ascii").digest());
  return { verifier, challenge };
}
function encrypt_password_jwe(password, jwk) {
  const modulus = Buffer.from(jwk.n, "base64url");
  const exponent = Buffer.from(jwk.e, "base64url");
  const publicKey = createPublicKey({
    key: {
      kty: "RSA",
      n: modulus.toString("base64url"),
      e: exponent.toString("base64url")
    },
    format: "jwk"
  });
  const protectedHeader = { alg: "RSA-OAEP", enc: "A256GCM" };
  const protectedB64 = base64url(
    Buffer.from(JSON.stringify(protectedHeader), "utf-8")
  );
  const cek = randomBytes(32);
  const iv = randomBytes(12);
  const encryptedKey = publicEncrypt(
    {
      key: publicKey,
      padding: 4,
      // RSA_PKCS1_OAEP_PADDING
      oaepHash: "sha1"
    },
    cek
  );
  const cipher = createCipheriv("aes-256-gcm", cek, iv);
  cipher.setAAD(Buffer.from(protectedB64, "utf-8"));
  const ciphertext = Buffer.concat([
    cipher.update(password, "utf-8"),
    cipher.final()
  ]);
  const tagBytes = cipher.getAuthTag();
  return [
    protectedB64,
    base64url(encryptedKey),
    base64url(iv),
    base64url(ciphertext),
    base64url(tagBytes)
  ].join(".");
}
function base64url(buf) {
  return buf.toString("base64url");
}
var SensenovaAuthFlow = class {
  constructor(fetchFn = fetch) {
    this.fetchFn = fetchFn;
  }
  fetchFn;
  jwks = null;
  jwtCache = /* @__PURE__ */ new Map();
  /**
   * refresh_token 缓存(`username → token`)。
   *
   * ⚠️ 登录时申请的 scope 含 `offline_access`,所以平台会**同时**发一个
   * refresh_token 出来。它的用处:控制台 JWT 只有约 3 小时有效期,到期后
   * 常规恢复路径是「用密码重新登录一遍」—— 但那要求用户把密码**明文**留在
   * 机器上。有 refresh_token 就不需要:拿它换一个新的 JWT 即可,密码可以不留。
   *
   * 上游没发 refresh_token 时这里就是空的,行为回落到「用密码重登」。
   */
  refreshTokenCache = /* @__PURE__ */ new Map();
  /**
   * 账号密码 → JWT（3h）。
   *
   * ⚠️ 每次登录用**独立的新 client**（登录完关闭）：平台把 OAuth 会话
   * 粘在连接上，复用单例 client 跨账号连续登录时会失败。
   */
  async login(account, username, password) {
    const name = sensenova_username(account) || sensenova_username(username);
    if (!username || !password) {
      throw new UpstreamError("auth", "登录需要 username 与 password", false, 401);
    }
    const { verifier, challenge } = pkce();
    const state = base64url(randomBytes(16));
    const jar = new CookieJar();
    const authUrl = `${OIDC_AUTH}?client_id=${CLIENT_ID}&code_challenge=${challenge}&code_challenge_method=S256&redirect_uri=${REDIRECT_URI}&response_type=code&scope=${SCOPE.replace(/ /g, "%20")}&state=${state}`;
    const challengeUrl = await this._followUntil(
      authUrl,
      (u) => u.includes("login_challenge="),
      8,
      jar
    );
    const url = new URL(challengeUrl);
    const loginChallenge = url.searchParams.get("login_challenge");
    if (!loginChallenge) {
      throw new UpstreamError("auth", "未能解析 login_challenge", false, 401);
    }
    const jwk = await this._pubkey();
    const encrypted = encrypt_password_jwe(password, jwk);
    const loginHeaders = {
      "Content-Type": "application/json",
      Origin: "https://platform.sensenova.cn",
      Referer: "https://platform.sensenova.cn/",
      "User-Agent": SENSENOVA_UA,
      Accept: "*/*"
    };
    const loginCookie = jar.header();
    if (loginCookie) loginHeaders["Cookie"] = loginCookie;
    const loginResp = await this.fetchFn(`${IAM_BASE}/iam/authn/v1/auth/nova/login`, {
      method: "POST",
      headers: loginHeaders,
      body: JSON.stringify({
        username,
        password: encrypted,
        challenge: loginChallenge,
        is_encrypt: true
      })
    });
    jar.absorb(loginResp);
    const loginBody = await loginResp.json();
    const redirect = loginBody["redirect"];
    if (!redirect) {
      const msg = loginBody["message"] ?? loginBody["error"] ?? "无 redirect 字段";
      throw new UpstreamError("auth", `登录失败: ${msg}`, false, 401);
    }
    const codeUrl = await this._followUntil(redirect, (u) => u.includes("code="), 8, jar);
    const codeParsed = new URL(codeUrl);
    const code = codeParsed.searchParams.get("code");
    if (!code) {
      throw new UpstreamError("auth", "未能从回调地址解析 code", false, 401);
    }
    const tokenResp = await this.fetchFn(OIDC_TOKEN, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        "User-Agent": SENSENOVA_UA
      },
      body: new URLSearchParams({
        grant_type: "authorization_code",
        code,
        code_verifier: verifier,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        scope: SCOPE
      })
    });
    const token = await tokenResp.json();
    const access = token["access_token"];
    if (!access) {
      const err = token["error_description"] ?? token["error"] ?? "未知";
      throw new UpstreamError("auth", `未返回 access_token: ${err}`, false, 401);
    }
    this.jwtCache.set(sensenova_username(account), access);
    const refresh = token["refresh_token"];
    if (typeof refresh === "string" && refresh !== "") {
      this.refreshTokenCache.set(sensenova_username(account), refresh);
    }
    return access;
  }
  /** 本次登录拿到的 refresh_token(没有则 undefined)。 */
  refreshTokenFor(account) {
    return this.refreshTokenCache.get(sensenova_username(account));
  }
  /**
   * 用 refresh_token 换一个新的控制台 JWT —— **不需要密码**。
   *
   * ⚠️ 为什么要有这条路:控制台 JWT 约 3 小时过期,常规恢复是「用存下来的密码
   * 重新登录一遍」。那要求用户把**明文密码**留在机器上;而 refresh_token 是
   * 平台专门为「离线续期」发的凭证(scope 里就写了 `offline_access`),用它换
   * JWT 既安全又省一次风控敏感的登录。
   *
   * 平台没发 refresh_token / 它已失效 → 抛 `auth` 错,调用方回落到「用密码重登」。
   */
  async refreshConsoleJwt(account, refreshToken) {
    if (!refreshToken) {
      throw new UpstreamError("auth", "没有 refresh_token", false, 401);
    }
    const resp = await this.fetchFn(OIDC_TOKEN, {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body: new URLSearchParams({
        grant_type: "refresh_token",
        refresh_token: refreshToken,
        client_id: CLIENT_ID,
        redirect_uri: REDIRECT_URI,
        scope: SCOPE
      })
    });
    const token = await resp.json();
    const access = token["access_token"];
    if (!access) {
      const err = token["error_description"] ?? token["error"] ?? "未知";
      throw new UpstreamError("auth", `刷新 JWT 失败: ${err}`, false, 401);
    }
    this.jwtCache.set(sensenova_username(account), access);
    const next = token["refresh_token"];
    if (typeof next === "string" && next !== "") {
      this.refreshTokenCache.set(sensenova_username(account), next);
    }
    return access;
  }
  /**
   * 用 JWT 枚举账号 API key（明文 sk-），返回 `(key, 总数)`。
   */
  async fetch_api_key(account) {
    const jwt = this.jwtCache.get(sensenova_username(account));
    if (!jwt) {
      throw new UpstreamError("auth", `账号 ${account} 没有可用 JWT`, false, 401);
    }
    const resp = await this.fetchFn(`${APIKEYS_URL}?page_size=100`, {
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/json",
        Referer: "https://platform.sensenova.cn/console"
      }
    });
    if (resp.status !== 200) {
      throw new UpstreamError("auth", `apiKeys 拉取失败 HTTP ${resp.status}`, false, resp.status);
    }
    const body = await resp.json();
    const keys = body["api_keys"] ?? [];
    const enabled = keys.filter(
      (k) => k["status"] === "enabled" && k["api_key"]
    );
    const picked = enabled.find((k) => k["type"] === "nova.tokenplan.v1") ?? enabled[0];
    if (!picked) {
      throw new UpstreamError("auth", "账号下没有可用的 API key", false, 401);
    }
    return {
      apiKey: picked["api_key"],
      total: keys.length
    };
  }
  /**
   * 用 JWT 列出现有 API key(**不含** api_key 明文之外的筛选)。
   *
   * 与 {@link fetch_api_key} 的区别:这里把每一把都交出去(含 id / status /
   * 是否默认),交给装配层判断「有没有、能不能用」。创建前的探查与创建后的
   * 核对都用它 —— 网关不该为「列一把」和「列全部」各写一个接口。
   */
  async list_api_keys(account) {
    const jwt = this.jwtCache.get(sensenova_username(account));
    if (!jwt) {
      throw new UpstreamError("auth", `账号 ${account} 没有可用 JWT`, false, 401);
    }
    const resp = await this.fetchFn(`${APIKEYS_URL}?page_size=100`, {
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/json",
        Referer: "https://platform.sensenova.cn/console"
      }
    });
    if (resp.status !== 200) {
      throw new UpstreamError("auth", `apiKeys 拉取失败 HTTP ${resp.status}`, false, resp.status);
    }
    const body = await resp.json();
    const raw = body["api_keys"] ?? [];
    return raw.map((k) => ({
      id: typeof k["id"] === "string" ? k["id"] : "",
      displayname: typeof k["displayname"] === "string" ? k["displayname"] : "",
      api_key: typeof k["api_key"] === "string" ? k["api_key"] : "",
      status: typeof k["status"] === "string" ? k["status"] : "",
      type: typeof k["type"] === "string" ? k["type"] : "",
      is_default: k["is_default"] === true
    }));
  }
  /**
   * 用 JWT 新建一把 API key,返回**明文 sk-**(平台只在创建响应里给一次)。
   *
   * ⚠️ 字段名是 `displayname`(不是 `name`):上游 400 会明说
   * `invalid APIKey.Displayname`,用 `name` 一律被拒。
   * ⚠️ 上游不认 `type` / `content`,创建的 key `type` 为空串 —— 所以
   * {@link fetch_api_key} 里「优先 type=nova.tokenplan.v1」的选择逻辑在新 key
   * 上不生效,但仍能取到(回落 `enabled[0]`)。
   */
  async create_api_key(account, displayname) {
    const jwt = this.jwtCache.get(sensenova_username(account));
    if (!jwt) {
      throw new UpstreamError("auth", `账号 ${account} 没有可用 JWT`, false, 401);
    }
    const name = displayname && displayname.trim() !== "" ? displayname.trim().slice(0, 64) : `as-one-${(/* @__PURE__ */ new Date()).toISOString().slice(0, 10)}`;
    const resp = await this.fetchFn(APIKEYS_URL, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${jwt}`,
        "Content-Type": "application/json",
        Accept: "application/json",
        Referer: "https://platform.sensenova.cn/console"
      },
      body: JSON.stringify({ displayname: name })
    });
    if (resp.status !== 200) {
      const text = await resp.text().catch(() => "");
      throw new UpstreamError(
        "auth",
        `创建 API key 失败 HTTP ${resp.status}${text ? `: ${sensenovaSnippet(text)}` : ""}`,
        false,
        resp.status
      );
    }
    const body = await resp.json();
    const key = body["api_key"];
    if (typeof key !== "string" || key === "") {
      throw new UpstreamError("auth", "创建成功但响应里没有 api_key", false, 502);
    }
    return key;
  }
  /**
   * 删掉一把 API key(按 id)。
   *
   * 平台对「遗失的 key」的处置就是删除重建,所以清理失败的那把是正道 ——
   * 但删不掉不能算致命:旧 key 留在账号下不影响新 key 可用,如实抛给上层
   * 让它决定要不要继续。
   */
  async delete_api_key(account, id) {
    if (!id) return;
    const jwt = this.jwtCache.get(sensenova_username(account));
    if (!jwt) {
      throw new UpstreamError("auth", `账号 ${account} 没有可用 JWT`, false, 401);
    }
    const resp = await this.fetchFn(`${APIKEYS_URL}/${encodeURIComponent(id)}`, {
      method: "DELETE",
      headers: {
        Authorization: `Bearer ${jwt}`,
        Accept: "application/json",
        Referer: "https://platform.sensenova.cn/console"
      }
    });
    if (resp.status !== 200) {
      const text = await resp.text().catch(() => "");
      throw new UpstreamError(
        "auth",
        `删除 API key 失败 HTTP ${resp.status}${text ? `: ${sensenovaSnippet(text)}` : ""}`,
        false,
        resp.status
      );
    }
  }
  /**
   * 「确保有一把能用的 key」—— 自愈链的收口。
   *
   * 与 {@link ensure_api_key} 的区别:除了新建,还会**把无效的旧 key 删掉**。
   * 平台对「遗失/失效的 key」的处置就是删除重建,留着旧 key 只是占位
   * (列表里它仍然 `enabled`,下次 ensure 又会挑到它 —— 死循环)。
   *
   * 顺序:
   * 1. 列出全部,挑 enabled(优先套餐那把);
   * 2. 一把都没有 → 新建;
   * 3. `dropIds` 里点名的旧 key → 建完新的再删(先建后删,绝不出现
   *    「删了但没建成」的窗口);删不掉不算失败,回执里如实说。
   */
  async ensure_api_key_replacing(account, dropIds = [], displayname) {
    const keys = await this.list_api_keys(account);
    const enabled = keys.filter((k) => k.status === "enabled" && k.api_key !== "");
    const picked = enabled.find((k) => k.type === "nova.tokenplan.v1") ?? enabled[0];
    if (picked && dropIds.length === 0) {
      return { apiKey: picked.api_key, total: keys.length, created: false, dropped: [] };
    }
    const apiKey = await this.create_api_key(account, displayname);
    const dropped = [];
    for (const id of dropIds) {
      try {
        await this.delete_api_key(account, id);
        dropped.push(id);
      } catch {
      }
    }
    const after = await this.list_api_keys(account).catch(() => []);
    return { apiKey, total: after.length || keys.length + 1, created: true, dropped };
  }
  async ensure_api_key(account, displayname) {
    const keys = await this.list_api_keys(account);
    const enabled = keys.filter((k) => k.status === "enabled" && k.api_key !== "");
    const picked = enabled.find((k) => k.type === "nova.tokenplan.v1") ?? enabled[0];
    if (picked) {
      return { apiKey: picked.api_key, total: keys.length, created: false };
    }
    const apiKey = await this.create_api_key(account, displayname);
    const after = await this.list_api_keys(account).catch(() => keys);
    return { apiKey, total: after.length + 1, created: true };
  }
  /** 获取缓存的 JWT */
  jwtFor(account) {
    return this.jwtCache.get(sensenova_username(account));
  }
  /**
   * 拉取控制台积分池用量(pool-usage)。
   *
   * `jwt` 可不传:优先用显式传入的 JWT,否则回落本实例登录时缓存的 JWT
   * (登录后同一实例直接调用即可)。响应体原样返回,解析交给
   * {@link parse_pool_usage}(纯函数,层间解耦)。
   */
  async fetch_pool_usage(account, jwt) {
    const token = jwt ?? this.jwtCache.get(sensenova_username(account));
    if (!token) {
      throw new UpstreamError("auth", `账号 ${account} 没有可用 JWT`, false, 401);
    }
    const resp = await this.fetchFn(POOL_USAGE_URL, {
      headers: {
        Authorization: `Bearer ${token}`,
        Accept: "application/json",
        Referer: "https://platform.sensenova.cn/console",
        "User-Agent": SENSENOVA_UA
      }
    });
    if (resp.status >= 400) {
      throw new UpstreamError("auth", `sensenova 积分池接口 HTTP ${resp.status}`, false, resp.status);
    }
    return resp.json();
  }
  /** 拉取 JWKS 公钥 */
  async _pubkey() {
    if (this.jwks) return this.jwks;
    const resp = await this.fetchFn(JWKS_URL);
    if (resp.status !== 200) {
      throw new UpstreamError("auth", `JWKS 拉取失败 HTTP ${resp.status}`, false, resp.status);
    }
    const body = await resp.json();
    const keys = body["keys"] ?? [];
    const jwk = keys.find((k) => k["kid"] === JWKS_KID);
    if (!jwk) {
      throw new UpstreamError("auth", `JWKS 中没有 ${JWKS_KID}`, false, 401);
    }
    this.jwks = { n: jwk["n"], e: jwk["e"] };
    return this.jwks;
  }
  /**
   * 手动跟随重定向直到 predicate 成立。
   *
   * ⚠️ 必须带上 cookie jar:登录链的前几跳
   * (OIDC_AUTH → … → iam 登录页)会下发 `Set-Cookie`,**POST `/nova/login`
   * 必须把那条 session cookie 带回去**,否则服务端拿不到 CSRF 值,直接
   * 回 `InvalidArgument`(已知坑:
   * 「缺少 session cookie 时报 No CSRF value available in the session cookie」)。
   */
  async _followUntil(start, predicate, maxHops = 8, jar) {
    let location = start;
    for (let i = 0; i < maxHops; i++) {
      if (location && predicate(location)) {
        return location;
      }
      const headers = { Accept: "*/*", "User-Agent": SENSENOVA_UA };
      const cookie = jar?.header();
      if (cookie) headers["Cookie"] = cookie;
      const resp = await this.fetchFn(location, { redirect: "manual", headers });
      jar?.absorb(resp);
      const loc = resp.headers.get("location");
      if (loc) {
        location = new URL(loc, location).toString();
        continue;
      }
      if (resp.status === 200 || resp.status === 201) {
        const text = await resp.text();
        const next = this._nextFromHtml(text);
        if (next) {
          location = new URL(next, location).toString();
          continue;
        }
      }
      break;
    }
    if (location && predicate(location)) {
      return location;
    }
    throw new UpstreamError("auth", "登录回调链中断:未取到 authorization code", false, 401);
  }
  /**
   * 从 HTML 响应体里找下一跳。
   *
   * 只认 `url=` 太窄:真实登录页给的是 `code=` 的完整 URL、`<meta http-equiv
   * ="refresh">`,或 `window.location.replace(...)` 这类 JS 跳转。少一种形态
   * 就会在中间页断链,报「登录回调链中断」。
   */
  _nextFromHtml(html) {
    if (!html) return null;
    const codeUrl = html.match(/(https?:\/\/[^"'\s<>]+[?&]code=[^&"'\s<>]+)/);
    if (codeUrl) return codeUrl[1];
    const meta = html.match(
      /<meta[^>]+http-equiv=["']refresh["'][^>]+url=["']([^"']+)/i
    );
    if (meta) return meta[1].replace(/&amp;/g, "&");
    for (const pattern of [
      /window\.location\.replace\(["']([^"']+)["']\)/,
      /window\.location\.href\s*=\s*["']([^"']+)["']/,
      /location\.href\s*=\s*["']([^"']+)["']/,
      /window\.location\s*=\s*["']([^"']+)["']/
    ]) {
      const js = html.match(pattern);
      if (js) return js[1].replace(/&amp;/g, "&");
    }
    return null;
  }
};
var CookieJar = class {
  cookies = /* @__PURE__ */ new Map();
  absorb(resp) {
    const withSet = resp.headers;
    const lines = typeof withSet.getSetCookie === "function" ? withSet.getSetCookie() : [];
    const raw = lines.length > 0 ? lines : [resp.headers.get("set-cookie") ?? ""];
    for (const line of raw) {
      if (!line) continue;
      const pair = line.split(";")[0];
      const eq = pair.indexOf("=");
      if (eq > 0) this.cookies.set(pair.slice(0, eq).trim(), pair);
    }
  }
  header() {
    return [...this.cookies.values()].join("; ");
  }
};

// core/datahub/quota.ts
function quotaRollupOf(snapshots) {
  const acc = /* @__PURE__ */ new Map();
  for (const snap of snapshots) {
    if (!snap || typeof snap !== "object") continue;
    const key = snap.credentialKey;
    if (typeof key !== "string" || key === "") continue;
    const provider = key.split("/")[0] ?? "";
    if (provider === "") continue;
    const current = acc.get(provider) ?? {
      remaining: null,
      limit: null,
      expires_at: null,
      fetched_at: null,
      accounts: 0
    };
    current.accounts += 1;
    if (typeof snap.remaining === "number") {
      current.remaining = (current.remaining ?? 0) + snap.remaining;
    }
    if (typeof snap.limit === "number") {
      current.limit = (current.limit ?? 0) + snap.limit;
    }
    if (typeof snap.expires_at === "number" && snap.expires_at > 0) {
      current.expires_at = current.expires_at === null ? snap.expires_at : Math.min(current.expires_at, snap.expires_at);
    }
    if (typeof snap.fetched_at === "number" && snap.fetched_at > 0) {
      current.fetched_at = current.fetched_at === null ? snap.fetched_at : Math.max(current.fetched_at, snap.fetched_at);
    }
    acc.set(provider, current);
  }
  return acc;
}
var QuotaHub = class {
  /** 账号快照（键 = `provider/username`）。 */
  store = /* @__PURE__ */ new Map();
  /** sensenova 通用池窗口比例（键 = username）。 */
  ratios = /* @__PURE__ */ new Map();
  /* ---------------------------------------------------------- 存储 */
  get(key) {
    return this.store.get(key);
  }
  has(key) {
    return this.store.has(key);
  }
  set(key, entry) {
    this.store.set(key, entry);
  }
  delete(key) {
    return this.store.delete(key);
  }
  keys() {
    return this.store.keys();
  }
  /** 全量条目迭代（键 + 快照 + 写入时刻）。 */
  entries() {
    return this.store.entries();
  }
  /** 快照迭代（只给值，调用方基本只要 snapshot）。 */
  *snapshots() {
    for (const entry of this.store.values()) {
      if (entry.snapshot && typeof entry.snapshot === "object") yield entry.snapshot;
    }
  }
  get size() {
    return this.store.size;
  }
  clear() {
    this.store.clear();
    this.ratios.clear();
  }
  /* -------------------------------------------------- sensenova 比例 */
  setPoolRatios(username, ratios) {
    this.ratios.set(username, ratios);
  }
  poolRatios() {
    return new Map(this.ratios);
  }
  /* ---------------------------------------------------------- 投影 */
  /**
   * 快照表 → 调度器的额度表（`AppSchedulerRepo.quotas()` 的**唯一**实现）。
   *
   * 包含三段：
   * 1. 逐账号一行（键 `provider/username`，与调度侧 `quotaKey(row)` 同构；
   *    sensenova 的分层窗口剩余 `w5_remaining`/`w7_remaining` 也在这一段
   *    白名单透传 —— 平局裁决用，见下方写入处注释）；
   * 2. 多账号渠道的 provider 级聚合行（键 = 裸 provider id，到期取最早）；
   * 3. sensenova 通用池的窗口剩余比例（只补 `w5_ratio`/`w7_ratio`，
   *    **不覆盖** remaining/limit —— 这条路上本来就没有那些字段，不伪造）。
   */
  table() {
    const out = {};
    const collected = [];
    for (const { snapshot } of this.store.values()) {
      if (!snapshot || typeof snapshot !== "object") continue;
      const k = snapshot.credentialKey;
      if (typeof k !== "string" || k === "") continue;
      collected.push(snapshot);
      const row = {};
      if (typeof snapshot.remaining === "number") row.remaining = snapshot.remaining;
      if (typeof snapshot.limit === "number") row.limit = snapshot.limit;
      if (typeof snapshot.expires_at === "number" && snapshot.expires_at > 0) {
        row.expires_at = snapshot.expires_at;
      }
      if (typeof snapshot.fetched_at === "number") row.fetched_at = snapshot.fetched_at;
      if (snapshot.error !== null) row.error = snapshot.error;
      if (typeof snapshot.w5_remaining === "number") row.w5_remaining = snapshot.w5_remaining;
      if (typeof snapshot.w7_remaining === "number") row.w7_remaining = snapshot.w7_remaining;
      out[k] = row;
    }
    for (const [provider, rollup] of quotaRollupOf(collected)) {
      out[provider] = {
        remaining: rollup.remaining ?? void 0,
        limit: rollup.limit ?? void 0,
        expires_at: rollup.expires_at ?? void 0,
        fetched_at: rollup.fetched_at ?? void 0
      };
    }
    for (const [username, ratios] of this.ratios) {
      const k = `sensenova/${username}`;
      const prev = out[k] ?? {};
      out[k] = {
        ...prev,
        ...ratios.w5 !== null ? { w5_ratio: ratios.w5 } : {},
        ...ratios.w7 !== null ? { w7_ratio: ratios.w7 } : {}
      };
    }
    return out;
  }
  /* -------------------------------------------------------- 新鲜度 */
  /**
   * 额度快照是否「可用来排序」（三条全满足才算新鲜）：
   * 1. 至少一条带 `expires_at > 0` —— 那是 due-first 的排序键；
   * 2. 最新一条 `fetched_at` 距今不超过 `maxAgeMs`；
   * 3. 最新那条不是 error 态。
   *
   * ⚠️ 必须廉价：每个请求调度前都会调，只读内存绝不打上游。
   * 与 `src/quota-freshness.ts` 的 `evaluateQuotaFreshness` 同口径 ——
   * 后者保留给纯函数单测，这里直接复用它的输入形状。
   */
  snapshotsForFreshness() {
    const out = [];
    for (const { snapshot } of this.store.values()) {
      if (!snapshot || typeof snapshot !== "object") continue;
      out.push({
        expires_at: snapshot.expires_at,
        fetched_at: snapshot.fetched_at,
        error: snapshot.error
      });
    }
    return out;
  }
  /* -------------------------------------------------------- 诊断 */
  /** 一行摘要（面板/日志用）：多少条、几条有到期、最新一条多久前。 */
  summary(now) {
    let withExpiry = 0;
    let newestAtMs = null;
    for (const entry of this.store.values()) {
      if (typeof entry.snapshot?.expires_at === "number" && entry.snapshot.expires_at > 0) withExpiry += 1;
      if (newestAtMs === null || entry.fetchedAtMs > newestAtMs) newestAtMs = entry.fetchedAtMs;
    }
    return {
      total: this.store.size,
      withExpiry,
      newestAgeMs: newestAtMs === null ? null : Math.max(0, now - newestAtMs)
    };
  }
};
var quotaHub = new QuotaHub();

// core/connectors/sensenova-reset.ts
var SENSENOVA_RESET_LOOKUP_THROTTLE_MS = 6e4;
var lastLookupAtMs = /* @__PURE__ */ new Map();
async function sensenovaRateLimitResetAt(username, nowEpochS, lookup) {
  const cached = quotaHub.get(`sensenova/${username}`)?.snapshot ?? null;
  const fromCache = rate_limit_reset_at(cached, nowEpochS);
  if (fromCache !== null) return fromCache;
  if (lookup === void 0) return null;
  const last = lastLookupAtMs.get(username);
  const nowMs = Date.now();
  if (last !== void 0 && nowMs - last < SENSENOVA_RESET_LOOKUP_THROTTLE_MS) {
    return null;
  }
  lastLookupAtMs.set(username, nowMs);
  let fresh = null;
  try {
    fresh = await lookup(username);
  } catch {
    return null;
  }
  if (fresh === null) return null;
  return rate_limit_reset_at(fresh, nowEpochS);
}

// core/config/credentials.ts
import { createHash as createHash3 } from "node:crypto";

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
  readFileSync,
  readdirSync,
  renameSync,
  rmSync,
  statSync,
  writeFileSync
} from "node:fs";
import { basename, dirname, join } from "node:path";

// core/config/credentials.ts
var SENSENOVA_LOGIN_STATE = {
  /** 是否冻结 sensenova 的密码登录尝试（true = 冻结）。 */
  frozen: true
};

// src/plugin-builtin-sensenova.ts
var PLUGIN_ID = "sensenova";
var SENSENOVA_RESET_AT_HEADER = "x-as-one-reset-at";
var RETRY_BACKOFF_S = WINDOW_RETRY_BACKOFF_S;
var TRANSIENT_BACKOFF_S = COOLDOWN_ON_HOLD;
var MAX_BACKOFF_S = MAX_HOLD_DELAY_S;
function isRetryableRateLimit(status, bodyText) {
  return status === 429 && classify_rate_limit(bodyText) !== ATTR_ENTITLEMENT;
}
function backoffSeconds(bodyText, windowedRounds) {
  const attr = classify_rate_limit(bodyText);
  const windowed = attr === ATTR_RPM || attr === ATTR_SHARED;
  const step = windowed ? RETRY_BACKOFF_S[Math.min(windowedRounds, RETRY_BACKOFF_S.length - 1)] : TRANSIENT_BACKOFF_S;
  return Math.min(step, MAX_BACKOFF_S);
}
function waitAbortable(ms, signal) {
  if (signal?.aborted) return Promise.resolve();
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done() {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}
var SN_LOGIN_FAIL_BACKOFF_MS = 5 * 6e4;
var snLoginFailAt = /* @__PURE__ */ new Map();
async function usageOf(getAuth, hostFetch) {
  const snapshot = await getAuth();
  const raw = snapshot;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const account = `sensenova/${username}`;
  const consoleJwt = typeof raw["console_jwt"] === "string" ? raw["console_jwt"] : "";
  const refreshToken = typeof raw["console_refresh_token"] === "string" ? raw["console_refresh_token"] : "";
  const password = typeof snapshot["refresh"] === "string" ? snapshot["refresh"] : "";
  const flow = new SensenovaAuthFlow(hostFetch);
  const exp = consoleJwt ? jwt_expiry_epoch_s(consoleJwt) : null;
  const expired = exp !== null && exp <= Math.floor(Date.now() / 1e3) + 30;
  let lastLoginRejected = "";
  let backoffActive = false;
  let jwt = consoleJwt;
  let renewedConsoleJwt = "";
  if (!jwt || expired) {
    let renewed = "";
    if (refreshToken) {
      try {
        renewed = await flow.refreshConsoleJwt(account, refreshToken);
      } catch {
        renewed = "";
      }
    }
    if (!renewed && password) {
      if (SENSENOVA_LOGIN_STATE.frozen) {
        lastLoginRejected = "上游风控中，登录尝试已临时冻结";
      } else {
        const lastFailMs = snLoginFailAt.get(account);
        if (lastFailMs !== void 0 && Date.now() - lastFailMs < SN_LOGIN_FAIL_BACKOFF_MS) {
          lastLoginRejected = "上次登录刚被拒（5 分钟退避内，不再自动重试）";
          backoffActive = true;
        } else {
          try {
            const fresh = await flow.login(account, username, password);
            renewed = typeof fresh === "string" ? fresh : "";
            if (renewed) snLoginFailAt.delete(account);
          } catch (err) {
            lastLoginRejected = err instanceof Error ? err.message : String(err);
            snLoginFailAt.set(account, Date.now());
          }
        }
      }
    }
    jwt = renewed;
    if (jwt !== "") renewedConsoleJwt = jwt;
  }
  if (!jwt) {
    let error;
    if (!password) {
      error = "该账号未保存密码，无法自动重登：请在面板为该账号补存密码（「登录并抓 key」或「只保存密码」入口）后重试";
    } else if (SENSENOVA_LOGIN_STATE.frozen) {
      error = "上游风控中，sensenova 登录尝试已临时冻结：暂不再自动重试，请稍后手动重试或换网络";
    } else if (backoffActive) {
      error = `上游拒绝登录（疑似风控）：${lastLoginRejected}`;
    } else {
      error = `上游拒绝登录（疑似风控）：${lastLoginRejected} —— 请稍后重试或换网络`;
    }
    return {
      windows: [],
      error,
      signIn: "expired"
    };
  }
  const parsed = parse_pool_usage(await flow.fetch_pool_usage(account, jwt));
  const general = parsed.pools.find((p) => p.pool_type === "default");
  const window = display_window_of({
    w5: general?.w5 ? { remaining: general.w5.remaining, reset_at: general.w5.reset_at, limit: general.w5.limit } : null,
    w7: general?.w7 ? { remaining: general.w7.remaining, reset_at: general.w7.reset_at, limit: general.w7.limit } : null
  });
  const remaining = window?.remaining ?? null;
  const limit = window?.limit ?? null;
  const used = limit !== null && limit > 0 && remaining !== null ? Math.max(0, Math.min(100, Math.round((limit - remaining) / limit * 100))) : null;
  const resetsAt = resetsAtOf({ expires_at: window?.reset_at ?? null });
  const renewedRefreshToken = renewedConsoleJwt !== "" ? flow.refreshTokenFor(account) : "";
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
    // ⚠️ 本轮真的换到了新 JWT 才回 "renewed"（不是 kept）的用意：宿主据此把
    // 新令牌写回 vault。旧实现新令牌只在内存用 ⇒ 上轮换发 refresh_token 后
    // 库里旧值失效，每轮额度探测都重打 refresh → 回落密码重登 → 「反复登录」
    // （task-19，2026-12-19 用户痛点「不想反复登录」）。
    signIn: renewedConsoleJwt !== "" ? "renewed" : "kept",
    ...renewedConsoleJwt !== "" ? {
      renewed: {
        consoleJwt: renewedConsoleJwt,
        ...renewedRefreshToken !== "" ? { consoleRefreshToken: renewedRefreshToken } : {}
      }
    } : {}
  };
}
var spec = {
  providerId: PLUGIN_ID,
  vendorId: "sensenova",
  name: "SenseNova",
  family: "chat",
  baseUrlOf: () => "https://token.sensenova.cn/v1",
  headersOf: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`
  }),
  /** 面板额度：控制台 pool-usage（要 JWT，不是推理用的 api_key）。 */
  usageOf,
  /**
   * 2026-12-14 用户定案（task-32）：恢复重构前的「连接器内部一直重试」。
   *
   * 为什么放在插件 fetch 里：c1cc2a1 删掉网关的原生 `runSensenova` 分支后，
   * sensenova 已以 `protocol=plugin` 跑在这一层；这里就是它真正的连接器边界。
   * 语义与旧 `runWithAccount` 完全一致：同账号/同请求体/同模型，429 按
   * [5,10]s 退避反复重试，唯一终止条件是外层 signal（网关用 `real.wait_budget_s`
   * 的剩余预算驱动）；预算耗尽时把最近一次真实 429 原样交回，让网关按错误分类
   * 收尾——不伪造 timeout。非 429 / 额度耗尽不重试（凭据/请求问题等也没用）。
   */
  fetchOf: (baseFetch, getContext, hostFetchIn) => {
    const hostFetch = hostFetchIn ?? globalThis.fetch.bind(globalThis);
    return async (_input, init) => {
      const signal = init?.signal ?? void 0;
      let windowedRounds = 0;
      let lastRateLimitBody = null;
      const resetAtOf = async () => {
        const ctx = getContext();
        if (ctx.username === "") return null;
        const jwt = typeof ctx.extra["console_jwt"] === "string" ? ctx.extra["console_jwt"] : "";
        return await sensenovaRateLimitResetAt(
          ctx.username,
          Math.floor(Date.now() / 1e3),
          jwt === "" ? void 0 : async () => {
            const flow = new SensenovaAuthFlow(hostFetch);
            const parsed = parse_pool_usage(
              await flow.fetch_pool_usage(`sensenova/${ctx.username}`, jwt)
            );
            const general = parsed.pools.find((p) => p.pool_type === "default");
            if (general === void 0) return null;
            return {
              w5_remaining: general.w5?.remaining ?? null,
              w7_remaining: general.w7?.remaining ?? null,
              w5_reset_at: general.w5?.reset_at ?? null,
              w7_reset_at: general.w7?.reset_at ?? null
            };
          }
        );
      };
      const withResetAt = async (body) => {
        const resetAt = classify_rate_limit(body) === ATTR_ENTITLEMENT ? await resetAtOf() : null;
        return new Response(body, {
          status: 429,
          headers: {
            "content-type": "application/json",
            ...resetAt !== null ? { [SENSENOVA_RESET_AT_HEADER]: String(resetAt) } : {}
          }
        });
      };
      for (; ; ) {
        if (signal?.aborted && lastRateLimitBody !== null) {
          return await withResetAt(lastRateLimitBody);
        }
        try {
          const response = await baseFetch(_input, init);
          if (response.ok) return response;
          if (response.status !== 429) return response;
          const bodyText = await response.clone().text().catch(() => "");
          lastRateLimitBody = bodyText;
          if (!isRetryableRateLimit(response.status, bodyText)) {
            return classify_rate_limit(bodyText) === ATTR_ENTITLEMENT ? await withResetAt(bodyText) : response;
          }
          const attr = classify_rate_limit(bodyText);
          if (attr === ATTR_RPM || attr === ATTR_SHARED) windowedRounds += 1;
          const delay = backoffSeconds(bodyText, Math.max(0, windowedRounds - 1));
          await waitAbortable(delay * 1e3, signal);
        } catch (err) {
          if (signal?.aborted) {
            return await withResetAt(
              lastRateLimitBody ?? JSON.stringify({ error: { message: "sensenova 请求总超时预算耗尽" } })
            );
          }
          throw err;
        }
      }
    };
  }
};
var plugin = makeBuiltinPlugin(spec);
var plugin_builtin_sensenova_default = plugin;
export {
  PLUGIN_ID,
  SENSENOVA_RESET_AT_HEADER,
  plugin_builtin_sensenova_default as default
};
//# sourceMappingURL=sensenova-magpie-plugin.mjs.map
