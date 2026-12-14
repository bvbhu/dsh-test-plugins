// core/gateway/types.ts
var RAW_BODY_MAX = 256 * 1024;

// core/connectors/types.ts
var UpstreamError = class extends Error {
  kind;
  retryable;
  httpStatus;
  retryAfter;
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
  constructor(kind, message, retryable, httpStatus, retryAfter, raw) {
    super(message);
    this.name = "UpstreamError";
    this.kind = kind;
    this.retryable = retryable;
    this.httpStatus = httpStatus;
    if (retryAfter !== void 0) this.retryAfter = retryAfter;
    if (raw !== void 0) this.raw = raw;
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
      }
    },
    provider: {
      id: PLUGIN_ID,
      /** 面板模型目录（复用 real_model 的 codearts 行）。 */
      async models() {
        return { models: [{ id: "deepseek-v4.1-flash-1017", name: "DeepSeek-V4.1-Flash" }] };
      }
    }
  };
}
var plugin_builtin_codearts_default = { id: PLUGIN_ID, server };
export {
  PLUGIN_ID,
  plugin_builtin_codearts_default as default
};
//# sourceMappingURL=codearts-magpie-plugin.mjs.map
