// core/connectors/workbuddy.ts
import { createHash, randomBytes, randomUUID } from "node:crypto";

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

// core/connectors/workbuddy.ts
var REGION_BASES = {
  cn: "https://copilot.tencent.com",
  global: "https://www.workbuddy.ai"
};
var REGION_ALIASES = {
  intl: "global",
  cn: "cn"
};
var IDENTITY_VERSIONS = {
  cn: {
    ide: "5.8.3",
    ua: "WorkBuddy/5.8.3 WorkBuddy/5.8.3 CLI/2.161.0"
  },
  global: {
    ide: "5.9.4",
    ua: "WorkBuddy/5.9.4 workbuddy-ai/5.9.4 CLI/2.165.0"
  }
};
var CLI_IDENTITY = {
  ide: "2.168.2",
  ua: "CLI/2.168.2 CodeBuddy/2.168.2"
};
function normalize_identity(value) {
  const key = typeof value === "string" ? value.trim().toLowerCase() : "";
  return key === "cli" ? "cli" : "desktop";
}
function normalize_region(region) {
  const key = (region ?? "").trim().toLowerCase();
  return REGION_ALIASES[key] ?? "global";
}
function _jwt_claims(token) {
  try {
    const segment = token.split(".")[1];
    const padded = segment + "=".repeat((4 - segment.length % 4) % 4);
    const decoded = Buffer.from(padded, "base64url").toString("utf-8");
    return JSON.parse(decoded);
  } catch {
    return {};
  }
}
function jwt_claim(token, key) {
  const claims = _jwt_claims(token);
  const value = claims[key];
  return value != null ? String(value) : "";
}
function derive_id(uid, salt) {
  return createHash("md5").update(`${salt}:${uid || "anonymous"}`).digest("hex").slice(0, 36);
}
function new_request_id_hex(nowMs = Date.now()) {
  const ms = Math.trunc(nowMs) % 2 ** 48;
  return `${ms.toString(16).padStart(12, "0")}${randomBytes(10).toString("hex")}`;
}
function build_identity_headers(token, region, uid, domain, enterprise_id, conversation_id, identity) {
  const realm = normalize_region(region);
  const kind = normalize_identity(identity);
  const effectiveDomain = domain || (realm === "cn" ? "copilot.tencent.com" : "www.workbuddy.ai");
  const effectiveUid = uid || jwt_claim(token, "sub") || "anonymous";
  const conv = conversation_id || randomUUID();
  const convRequestId = new_request_id_hex();
  const messageId = new_request_id_hex();
  if (kind === "cli") {
    const headers2 = {
      "Content-Type": "application/json",
      "X-Agent-Intent": "craft",
      "X-Agent-Purpose": "conversation",
      "X-Agent-Runtime": "other",
      "X-Agent-Type": "main",
      "X-IDE-Name": "CLI",
      "X-IDE-Type": "CLI",
      "X-IDE-Version": CLI_IDENTITY.ide,
      "X-Product": "SaaS",
      "X-Domain": effectiveDomain,
      "User-Agent": CLI_IDENTITY.ua,
      "X-User-Id": effectiveUid,
      Authorization: `Bearer ${token}`,
      "X-Conversation-ID": conv,
      "X-Conversation-Request-ID": convRequestId,
      "X-Root-Request-ID": convRequestId,
      "X-Conversation-Message-ID": messageId,
      "X-Request-ID": messageId
    };
    if (enterprise_id) {
      headers2["X-Enterprise-Id"] = enterprise_id;
      headers2["X-Tenant-Id"] = enterprise_id;
    }
    return headers2;
  }
  const cfg = IDENTITY_VERSIONS[realm];
  const headers = {
    "Content-Type": "application/json",
    "X-Agent-Intent": "craft",
    "X-Agent-Purpose": "conversation",
    "X-Agent-Type": "main",
    "X-IDE-Name": "WorkBuddy",
    "X-IDE-Type": "WorkBuddy",
    "X-IDE-Version": cfg.ide,
    "X-Private-Data": enterprise_id ? "true" : "false",
    "X-Product": "SaaS",
    "X-Domain": effectiveDomain,
    "User-Agent": cfg.ua,
    "X-User-Id": effectiveUid,
    Authorization: `Bearer ${token}`,
    "X-Conversation-ID": conv,
    "X-Conversation-Request-ID": convRequestId,
    "X-Root-Request-ID": convRequestId,
    "X-Conversation-Message-ID": messageId,
    "X-Request-ID": messageId
  };
  if (enterprise_id) {
    headers["X-Enterprise-Id"] = enterprise_id;
    headers["X-Tenant-Id"] = enterprise_id;
  }
  return headers;
}
function build_chat_headers(token, region, uid, domain, enterprise_id, identity) {
  const realm = normalize_region(region);
  const origin = REGION_BASES[realm];
  const kind = normalize_identity(identity);
  const base = build_identity_headers(token, realm, uid, domain, enterprise_id, void 0, kind);
  if (kind === "cli") {
    return { ...base, Accept: "application/json" };
  }
  return {
    ...base,
    // --- 浏览器会话包装（官方桌面端对话确有这些头）---
    Accept: "application/json, text/plain, */*",
    "X-Requested-With": "XMLHttpRequest",
    Origin: origin,
    Referer: `${origin}/`,
    "X-CodeBuddy-Request": "1",
    "Accept-Language": realm === "cn" ? "zh-CN" : "en-US"
  };
}

// core/connectors/workbuddy-gate.ts
var WORKBUDDY_NEUTRAL_HEAD = "You are a helpful assistant.";
function isTextPart(part) {
  return part !== null && typeof part === "object" && !Array.isArray(part) && typeof part.text === "string";
}
function isScannedRole(role) {
  return role === "system" || role === "developer" || role === "assistant";
}
var HOST_IDENTITY_REWRITES = [
  // 宿主自述的 ACP/记账标记(`<acp tokens="1.7K" type="text">m35968</acp>`):
  // 它既不是散文也不在身份句里,整条剥掉。先做,免得下面的空行压缩被它干扰。
  [/<acp\b[^>]*>[\s\S]*?<\/acp>/giu, ""],
  [/<acp\b[^>]*\/>/giu, ""],
  // ③ Web GUI 自述。**先于**通用品牌替换:那条会把句子改成
  // 「the the deployment assistant Web GUI」的病句。
  [
    /\byou\s+are\s+interacting\s+with\s+the\s+user\s+through\s+the\s+deepseek\s+harness(?:\s+web\s+gui)?\b/giu,
    "You are interacting with the user through the web interface"
  ],
  // ①② agent 身份从句(含 `a coding agent powered by <model> model` 这种
  // 模型插值形态)。匹配到句号之前,句号留在原文里,重写后仍是完整句子。
  [/\byou\s+are\s+(?:an?\s+)?[\w-]*\s*agent\s+powered\s+by\s+[^.\n]{1,160}/giu, WORKBUDDY_NEUTRAL_HEAD],
  // ②的**同族变体**:上游对「自我介绍句式 + 品牌」只要求「句式在前、品牌在后」,
  // 动词搭配每加一条就能再造一次 11128。参考实现 `workbuddy2api-hub`
  // (`SANITIZE_IDENTITY_VERBS`,#533/#537/#539)已实测出的其余搭配都收在这里:
  // `built on` / `built by` / `created by` / `developed by` / `made by` /
  // `trained by`(如 `You are Example Agent, built by Example Corp.`)。
  // `powered by` 已由上面那条覆盖,这里不重复,免得两条抢同一段文本。
  [
    /\byou\s+are\s+(?:an?\s+|the\s+)?(?:[\w.-]+\s+){0,3}?(?:agent|assistant|model|ai|llm)?[\s,]{0,2}(?:built\s+on|built\s+by|created\s+by|developed\s+by|made\s+by|trained\s+by)[^.\n]{0,160}/giu,
    WORKBUDDY_NEUTRAL_HEAD
  ],
  // ③b 上游黑名单里的另一条第三方 agent 身份句(2026-11-26 补,用户已授权
  // 改写系统提示词)。`running within the Claude Agent SDK` 是同一条指纹的尾巴,
  // 一起吃掉;整句换成中性头,发出去的报文里不再有这条自述。
  [
    /\byou\s+are\s+claude\s+code,\s*anthropic'?s\s+official\s+cli\s+for\s+claude(?:,\s*running\s+within\s+the\s+claude\s+agent\s+sdk)?\.?/giu,
    WORKBUDDY_NEUTRAL_HEAD
  ],
  // ④ `@` 文件引用说明段 —— 官方插件 `@deepseek-ai/dsh-file-reference`
  // (packages/context/file-reference)注入的 `FILE_REFERENCE_PROMPT`。
  //
  // 2026-10-28 参考实现在 CN 号池实测的边界(见其 #684 / #677 / #675):
  // **整段连续文本**才是指纹 —— 只发 A+B 两句 → 200;整段五句连排 → 400(稳定);
  // 整段里 A 句补一个 `that` → 200。也就是说匹配单位是整段,不是某个单词。
  //
  // 修法取最小改动:只在 A 句 `paths the user` 中间补 `that`,
  // B 句及其后所有句子逐字保留,语义不变;`(?!that )` 保证幂等。
  // 不改成别的措辞:这段话在提示词里有实际语义(告诉模型 `@` 前缀是路径),
  // 删掉或换句会改变模型对 `@` 的理解。
  [
    /(tokens\s+prefixed\s+with\s+@\s+are\s+paths\s+)(?!that\s)(the\s+user\s+explicitly\s+referenced\.)/giu,
    "$1that $2"
  ],
  // 兜底:品牌短语的其它出现(门 B 的精确子串)。放在最后,不抢上面那条的活。
  //
  // ⚠️ 2026-11-26:先吃掉前置的 "the",否则 DSH 的
  // `The runtime context names the DeepSeek Harness implementation checkout.`
  // 会被改成 `names the the deployment assistant …`(the the 病句)。
  // 两条都保留 "the deployment assistant" 这个替换值 —— 与既有测试/语义一致。
  [/\bthe\s+deepseek\s+harness\b/giu, "the deployment assistant"],
  [/\bdeepseek\s+harness\b/giu, "the deployment assistant"]
];
function rewriteHostIdentityText(text) {
  let out = text;
  for (const [pattern, replacement] of HOST_IDENTITY_REWRITES) {
    out = out.replace(pattern, replacement);
  }
  if (out === text) return text;
  return out.replace(/\n{3,}/g, "\n\n").trim();
}
function rewriteHostIdentity(messages) {
  if (!Array.isArray(messages)) return messages;
  let changed = false;
  const out = messages.map((m) => {
    if (!m || typeof m !== "object" || Array.isArray(m)) return m;
    const msg = m;
    if (!isScannedRole(msg.role)) return m;
    if (typeof msg.content === "string") {
      const next = rewriteHostIdentityText(msg.content);
      if (next === msg.content) return m;
      changed = true;
      return { ...msg, content: next };
    }
    if (Array.isArray(msg.content)) {
      let any = false;
      const parts = msg.content.map((part) => {
        if (!isTextPart(part)) return part;
        const next = rewriteHostIdentityText(part.text);
        if (next === part.text) return part;
        any = true;
        return { ...part, text: next };
      });
      if (!any) return m;
      changed = true;
      return { ...msg, content: parts };
    }
    return m;
  });
  return changed ? out : messages;
}

// core/connectors/trae-login.ts
import { createHash as createHash4, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes as randomBytes3 } from "node:crypto";
import { createServer } from "node:http";
import { hostname } from "node:os";

// core/connectors/discover.ts
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { createHash as createHash3 } from "node:crypto";

// core/connectors/trae.ts
import { createDecipheriv, createHash as createHash2, createSign, randomBytes as randomBytes2 } from "node:crypto";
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
var CheckinRegionError = class extends CheckinError {
  kind = "region";
  constructor(message) {
    super(message);
    this.name = "CheckinRegionError";
  }
};
var CheckinCredentialError = class extends CheckinError {
  kind = "credential";
  constructor(message) {
    super(message);
    this.name = "CheckinCredentialError";
  }
};
var WbHttpCheckinError = class extends CheckinError {
  constructor(message, httpStatus, upstreamCode, upstreamMessage) {
    super(message);
    this.httpStatus = httpStatus;
    this.upstreamCode = upstreamCode;
    this.upstreamMessage = upstreamMessage;
    this.name = "WbHttpCheckinError";
  }
  httpStatus;
  upstreamCode;
  upstreamMessage;
  kind = "wb_http";
};
function isNumber(v) {
  return typeof v === "number" && !Number.isNaN(v);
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
var WB_CN_BILLING_BASE = "https://www.codebuddy.cn";
var WB_CHECKIN_STATUS_PATH = "/v2/billing/meter/checkin-activity-status";
var WB_CHECKIN_CLAIM_PATH = "/v2/billing/meter/daily-checkin";
var WB_GLOBAL_BASE = "https://www.workbuddy.ai";
var WB_GLOBAL_BASE_CODEBUDDY = "https://www.codebuddy.ai";
var WB_CHECKIN_TIMEOUT_MS = 3e4;
var WB_CODE_ALREADY_CHECKED_IN = 10001;
var GLOBAL_DOMAINS = ["workbuddy.ai", "codebuddy.ai"];
function wbRegionOf(domain) {
  let d = (domain ?? "").toString().trim().toLowerCase();
  if (d.startsWith("www.")) d = d.slice(4);
  if (GLOBAL_DOMAINS.some((g) => d === g || d.endsWith(`.${g}`))) return "global";
  return "cn";
}
function wbBillingBase(domain) {
  if (wbRegionOf(domain) === "global") {
    const d = (domain ?? "").toString().toLowerCase();
    return d.includes("codebuddy.ai") ? WB_GLOBAL_BASE_CODEBUDDY : WB_GLOBAL_BASE;
  }
  return WB_CN_BILLING_BASE;
}
function wbCheckinHeaders(token, uid, domain, enterpriseId) {
  const headers = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    // 计费域是 openresty/APISIX 前置的独立站点，桌面端计费接口要带浏览器身份头。
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Origin: "https://www.workbuddy.cn",
    Referer: "https://www.workbuddy.cn/"
  };
  if (uid && uid.length > 0) headers["X-User-Id"] = uid;
  if (enterpriseId && enterpriseId.length > 0) {
    headers["X-Enterprise-Id"] = enterpriseId;
    headers["X-Tenant-Id"] = enterpriseId;
  }
  if (domain && domain.length > 0) headers["X-Domain"] = domain;
  return headers;
}
function num(v) {
  return isNumber(v) ? v : 0;
}
function wbEnvelopeMessage(envelope) {
  const message = (typeof envelope["message"] === "string" && envelope["message"].length > 0 ? envelope["message"] : "") || (typeof envelope["msg"] === "string" && envelope["msg"].length > 0 ? envelope["msg"] : "");
  return message;
}
async function wbPost(opts, path, account) {
  const base = (opts.baseUrl ?? wbBillingBase(account.domain)).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const r = await rawPost(
    opts.fetchFn ?? fetch,
    url,
    wbCheckinHeaders(account.token ?? "", account.uid, account.domain, account.enterprise_id),
    opts.timeoutMs ?? WB_CHECKIN_TIMEOUT_MS
  );
  const snippet = r.text.slice(0, 300);
  let payload;
  try {
    payload = JSON.parse(r.text);
  } catch {
    if (r.status < 200 || r.status >= 300) {
      throw new WbHttpCheckinError(`workbuddy 签到端点 ${path} 返回 HTTP ${r.status}: ${snippet}`, r.status, null, "");
    }
    throw new CheckinError(`workbuddy 签到端点 ${path} 应答不是合法 JSON: ${snippet}`);
  }
  if (typeof payload !== "object" || payload === null) {
    throw new CheckinError(`workbuddy 签到端点 ${path} 应答不是对象`);
  }
  const envelope = payload;
  const code = isNumber(envelope["code"]) ? envelope["code"] : null;
  const message = wbEnvelopeMessage(envelope);
  if (r.status < 200 || r.status >= 300) {
    const detail = code !== null || message.length > 0 ? `（code=${code === null ? "None" : code}${message.length > 0 ? `: ${message}` : ""}）` : `: ${snippet}`;
    throw new WbHttpCheckinError(`workbuddy 签到端点 ${path} 返回 HTTP ${r.status}${detail}`, r.status, code, message);
  }
  const data = envelope["data"];
  return {
    envelope,
    data: typeof data === "object" && data !== null ? data : {},
    code,
    message
  };
}
async function wbCheckinStatus(account, opts = {}) {
  if (wbRegionOf(account.domain) !== "cn") {
    throw new CheckinRegionError("国际版无签到(订阅制,额度走 payStatus)");
  }
  const res = await wbPost(opts, WB_CHECKIN_STATUS_PATH, account);
  if (res.code !== null && res.code !== 0) {
    throw new CheckinError(
      `workbuddy 签到状态业务失败 code=${res.code}${res.message.length > 0 ? `: ${res.message}` : ""}`
    );
  }
  const d = res.data;
  const dates = d["checkin_dates"];
  return {
    active: d["active"] === true,
    today_checked_in: d["today_checked_in"] === true,
    streak_days: num(d["streak_days"]),
    daily_credit: num(d["daily_credit"]),
    today_credit: num(d["today_credit"]),
    is_streak_day: d["is_streak_day"] === true,
    checkin_dates: Array.isArray(dates) ? dates.filter((x) => typeof x === "string" && x.length > 0) : [],
    end_time: typeof d["end_time"] === "string" && d["end_time"].length > 0 ? d["end_time"] : null
  };
}
async function wbCheckinClaim(account, opts = {}) {
  if (!account.token) {
    throw new CheckinCredentialError("该账号没有可用令牌");
  }
  if (wbRegionOf(account.domain) !== "cn") {
    throw new CheckinRegionError("国际版无签到(订阅制,额度走 payStatus)");
  }
  let res;
  try {
    res = await wbPost(opts, WB_CHECKIN_CLAIM_PATH, account);
  } catch (err) {
    if (err instanceof WbHttpCheckinError && err.httpStatus === 400 && err.upstreamCode === WB_CODE_ALREADY_CHECKED_IN && /已签到|已签/.test(err.upstreamMessage)) {
      return {
        already: true,
        credit: 0,
        streak_days: 0,
        is_streak_day: false,
        message: err.upstreamMessage
      };
    }
    throw err;
  }
  if (res.code === WB_CODE_ALREADY_CHECKED_IN && /已签到|已签/.test(res.message)) {
    return { already: true, credit: 0, streak_days: 0, is_streak_day: false, message: res.message };
  }
  if (res.code === null || res.code !== 0) {
    throw new CheckinError(`workbuddy 业务失败 code=${res.code === null ? "None" : res.code}: ${res.message}`);
  }
  return {
    already: false,
    credit: num(res.data["credit"]),
    streak_days: num(res.data["streak_days"]),
    is_streak_day: res.data["is_streak_day"] === true,
    message: res.message
  };
}

// core/collector/quota.ts
import { randomBytes as randomBytes5 } from "node:crypto";

// core/connectors/minimax-wire.ts
import { createHash as createHash5 } from "node:crypto";

// core/connectors/minimax-signin.ts
import { createHash as createHash6, randomBytes as randomBytes4 } from "node:crypto";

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
  const num2 = number_of(value);
  if (num2 !== null) {
    if (num2 >= 1e11) return Math.round(num2 / 1e3);
    return Math.round(num2);
  }
  if (typeof value === "string") {
    const d = new Date(value);
    if (!Number.isNaN(d.getTime())) return Math.round(d.getTime() / 1e3);
  }
  return null;
}
function precise_number(raw, preciseKey, numberKey) {
  for (const key of [preciseKey, numberKey]) {
    const v = number_of(raw?.[key]);
    if (v !== null) return Math.max(0, v);
  }
  return 0;
}
var WORKBUDDY_BILLING_BASES = {
  cn: "https://www.codebuddy.cn",
  global: "https://www.workbuddy.ai"
};
var WORKBUDDY_RESOURCE_PATH = "/v2/billing/meter/get-user-resource";
var WORKBUDDY_MONTHLY_CAPACITY_TYPE = 4;
var WORKBUDDY_BILLING_UA = "CodeBuddy/2.63.2 CLI/2.63.2";
var WORKBUDDY_WINDOW_MS = 100 * 365.25 * 86400 * 1e3;
var WORKBUDDY_QUOTA_TIMEOUT_MS = 3e4;
function workbuddy_request_body(now = /* @__PURE__ */ new Date()) {
  const end = new Date(now.getTime() + WORKBUDDY_WINDOW_MS);
  const fmt = (d) => {
    const pad = (n) => String(n).padStart(2, "0");
    return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())} ${pad(d.getHours())}:${pad(d.getMinutes())}:${pad(d.getSeconds())}`;
  };
  return {
    PageNumber: 1,
    PageSize: 100,
    ProductCode: "p_tcaca",
    Status: [0, 3],
    PackageEndTimeRangeBegin: fmt(now),
    PackageEndTimeRangeEnd: fmt(end)
  };
}
function wb_accounts_of(data) {
  try {
    const wrapped = data["data"] ?? {};
    const response = wrapped?.["Response"];
    const inner = response?.["Data"];
    const accounts = inner?.["Accounts"];
    return Array.isArray(accounts) ? accounts : [];
  } catch {
    return [];
  }
}
function parse_workbuddy(data, credentialKey, fetched_at, now = Date.now() / 1e3) {
  const accounts = wb_accounts_of(data);
  const now_s = now;
  let total = 0;
  let nearest = null;
  const packs = [];
  for (const acc of accounts) {
    if (typeof acc !== "object" || acc === null) continue;
    const a = acc;
    const monthly = a["CapacityType"] === WORKBUDDY_MONTHLY_CAPACITY_TYPE;
    let remain;
    let size;
    let expires_s;
    let refresh_s;
    if (monthly) {
      remain = precise_number(a, "CycleCapacityRemainPrecise", "CycleCapacityRemain");
      size = precise_number(a, "CycleCapacitySizePrecise", "CycleCapacitySize");
      expires_s = null;
      refresh_s = to_epoch_seconds(a["CycleEndTime"]);
    } else {
      remain = precise_number(a, "CapacityRemainPrecise", "CapacityRemain");
      size = precise_number(a, "CapacitySizePrecise", "CapacitySize");
      expires_s = to_epoch_seconds(a["ExpiredTime"]) ?? to_epoch_seconds(a["CycleEndTime"]);
      refresh_s = null;
    }
    if (!monthly && (remain <= 0 || expires_s !== null && expires_s <= now_s)) {
      continue;
    }
    total += remain;
    if (expires_s !== null) {
      if (nearest === null || expires_s < nearest) nearest = expires_s;
    }
    packs.push({
      name: typeof a["PackageName"] === "string" && a["PackageName"] !== "" ? String(a["PackageName"]) : "(未命名)",
      limit: size !== null ? Math.round(size * 100) / 100 : null,
      used: null,
      remain: Math.round(remain * 100) / 100,
      expires_at: expires_s,
      counts_for_expiry: expires_s !== null,
      extra: {
        monthly,
        refresh_at: refresh_s
      }
    });
  }
  return {
    credentialKey,
    remaining: Math.round(total),
    limit: null,
    // 跨周期总额无意义(dsh 只展示余量)
    expires_at: nearest,
    // 无可用包 → null = 未知,不虚报
    fetched_at,
    packs,
    error: null
  };
}
function workbuddyQuotaHeaders(account, region) {
  const realm = region === "cn" ? "cn" : "global";
  const origin = WORKBUDDY_BILLING_BASES[realm];
  const headers = build_chat_headers(
    account.token,
    realm,
    account.uid ?? void 0,
    void 0,
    account.enterprise_id ?? void 0
  );
  headers["Origin"] = origin;
  headers["Referer"] = `${origin}/`;
  headers["User-Agent"] = WORKBUDDY_BILLING_UA;
  headers["Accept"] = "application/json";
  const uid = account.uid || jwt_claim(account.token, "sub") || "anonymous";
  headers["X-Machine-ID"] = derive_id(uid, "machine");
  headers["X-Session-ID"] = derive_id(uid, "session");
  if (account.enterprise_id) {
    headers["X-Enterprise-Id"] = account.enterprise_id;
    headers["X-Tenant-Id"] = account.enterprise_id;
  } else {
    headers["X-No-Enterprise-Id"] = "1";
  }
  return headers;
}
async function probe_workbuddy_quota(account, opts = {}) {
  const region = (account.region ?? "").toString().trim().toLowerCase() || detectRegionOfToken(account.token);
  const realm = region === "cn" ? "cn" : "global";
  const base = (opts.baseUrl ?? WORKBUDDY_BILLING_BASES[realm]).replace(/\/+$/, "");
  const url = `${base}${WORKBUDDY_RESOURCE_PATH}`;
  const body = JSON.stringify(workbuddy_request_body());
  const timeoutMs = opts.timeoutMs ?? WORKBUDDY_QUOTA_TIMEOUT_MS;
  const fetchFn = opts.fetchFn ?? fetch;
  let resp;
  try {
    resp = await fetchFn(url, {
      method: "POST",
      headers: workbuddyQuotaHeaders(account, realm),
      body,
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    const name = err instanceof Error ? err.name : "";
    if (name === "TimeoutError" || name === "AbortError") {
      throw new QuotaError(`workbuddy 额度查询超时(${timeoutMs}ms)`);
    }
    throw new QuotaError(`workbuddy 额度查询连接失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  let text;
  try {
    text = await resp.text();
  } catch (err) {
    throw new QuotaError(`workbuddy 额度响应读取失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  if (resp.status >= 400) {
    throw new QuotaError(`workbuddy 计费接口 HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new QuotaError(`workbuddy 额度响应不是 JSON(HTTP ${resp.status}): ${text.replace(/[^\x20-\x7e\u4e00-\u9fff\n]/g, "?").slice(0, 120)}`);
  }
  if (typeof payload !== "object" || payload === null) {
    throw new QuotaError("workbuddy 额度响应不是对象");
  }
  return parse_workbuddy(payload, account.credentialKey, Math.floor(Date.now() / 1e3));
}
function detectRegionOfToken(token) {
  try {
    const seg = token.split(".")[1] ?? "";
    const padded = seg + "=".repeat((4 - seg.length % 4) % 4);
    const claims = JSON.parse(Buffer.from(padded, "base64url").toString("utf-8"));
    const iss = String(claims["iss"] ?? "").toLowerCase();
    if (iss.includes("copilot.tencent.com") || iss.includes("codebuddy.cn") || iss.includes("workbuddy.cn")) {
      return "cn";
    }
  } catch {
  }
  return "global";
}

// core/plugin-protocol/builtin-factory.ts
function resetsAtOf(snapshot) {
  const at = snapshot.expires_at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : void 0;
}

// core/connectors/workbuddy-login.ts
var WORKBUDDY_PLUGIN_API_PREFIX = "/v2/plugin";
var WORKBUDDY_LOGIN_TIMEOUT_MS = 6e5;
function workbuddyLoginBase(region, explicitBase) {
  if (region === "cn") return "https://www.codebuddy.cn";
  const trimmed = (explicitBase ?? "").trim();
  if (trimmed !== "") return trimmed.replace(/\/+$/, "");
  return "https://www.workbuddy.ai";
}
function isRecord(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}
function envelopeDataOf(document) {
  if (!isRecord(document)) return {};
  const data = document["data"];
  return isRecord(data) ? data : {};
}
function firstStringOf(source, keys) {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}
function optionalStringOf(source, keys) {
  const value = firstStringOf(source, keys);
  return value === "" ? void 0 : value;
}
function expiryMsOf(source, absoluteKeys, ttlKeys, nowMs = Date.now()) {
  for (const key of absoluteKeys) {
    const raw = source[key];
    const value = typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (Number.isFinite(value) && value > 0) {
      return value > 1e12 ? value : value * 1e3;
    }
  }
  for (const key of ttlKeys) {
    const raw = source[key];
    const value = typeof raw === "number" ? raw : NaN;
    if (Number.isFinite(value) && value > 0) return nowMs + value * 1e3;
  }
  return void 0;
}
function parseStateResponse(document) {
  const data = envelopeDataOf(document);
  const state = firstStringOf(data, ["state", "State"]);
  if (state === "") return null;
  const authUrl = firstStringOf(data, ["authUrl", "auth_url", "url", "Url"]);
  return { state, authUrl };
}
function parseTokenResponse(document, nowMs = Date.now()) {
  if (!isRecord(document)) return null;
  const code = typeof document["code"] === "number" ? document["code"] : -1;
  if (code !== 0 && code !== 200) return null;
  const data = envelopeDataOf(document);
  const accessToken = firstStringOf(data, ["accessToken", "access_token", "AccessToken"]);
  if (accessToken === "") return null;
  return { accessToken, data };
}
function jwtIdentityOf(token) {
  const empty = { sub: "", nickname: "", uin: "", preferredUsername: "" };
  if (typeof token !== "string") return empty;
  const parts = token.split(".");
  if (parts.length < 2) return empty;
  let payload;
  try {
    payload = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return empty;
  }
  if (!isRecord(payload)) return empty;
  return {
    sub: firstStringOf(payload, ["sub", "Sub"]),
    nickname: firstStringOf(payload, ["nickname", "NickName"]),
    uin: firstStringOf(payload, ["uin", "Uin"]),
    preferredUsername: firstStringOf(payload, ["preferred_username", "preferredUsername"])
  };
}
function buildLoginSuccess(tokenData, accessToken, profile, nowMs = Date.now()) {
  const jwt = jwtIdentityOf(accessToken);
  const uid = firstStringOf(profile, ["uid", "Uid", "userId", "UserID"]) || jwt.sub;
  if (uid === "") {
    throw new Error(
      "无法识别这个账号:上游没有返回账号资料,登录令牌里也没有可用的身份信息。通常是上游资料接口临时异常,请稍后重新登录;若一直如此,说明这种登录方式不再提供身份信息。"
    );
  }
  const nickname = optionalStringOf(profile, ["nickname", "NickName", "ScreenName"]) ?? optionalStringOf(jwt, ["nickname"]) ?? optionalStringOf(jwt, ["preferredUsername"]);
  const uin = optionalStringOf(profile, ["uin", "Uin"]) ?? optionalStringOf(jwt, ["uin"]);
  const enterpriseId = optionalStringOf(profile, ["enterpriseId", "EnterpriseId"]);
  const refreshToken = firstStringOf(tokenData, ["refreshToken", "refresh_token", "RefreshToken"]);
  const expiresAtMs = expiryMsOf(tokenData, ["expiresAt", "expires_at"], ["expiresIn", "expires_in"], nowMs) ?? 0;
  const refreshExpiresAtMs = expiryMsOf(
    tokenData,
    ["refreshExpiresAt", "refresh_expires_at"],
    ["refreshExpiresIn", "refresh_expires_in"],
    nowMs
  );
  const domain = firstStringOf(tokenData, ["domain", "Domain"]) || firstStringOf(profile, ["domain", "Domain"]);
  return {
    accessToken,
    refreshToken,
    expiresAtMs,
    ...refreshExpiresAtMs === void 0 ? {} : { refreshExpiresAtMs },
    domain,
    uid,
    ...nickname === void 0 ? {} : { nickname },
    ...uin === void 0 ? {} : { uin },
    ...enterpriseId === void 0 ? {} : { enterpriseId }
  };
}
var sessions = /* @__PURE__ */ new Map();
var idCounter = 0;
function defaultLoginId() {
  idCounter += 1;
  return `wb-login-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}
async function readJson(response) {
  try {
    const text = await response.text();
    const parsed = JSON.parse(text);
    return isRecord(parsed) ? parsed : void 0;
  } catch {
    return void 0;
  }
}
function messageOf(error) {
  return error instanceof Error ? error.message : String(error);
}
async function startWorkbuddyLogin(region, deps = {}) {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.requestTimeoutMs ?? 3e4;
  const base = workbuddyLoginBase(region);
  const url = `${base}${WORKBUDDY_PLUGIN_API_PREFIX}/auth/state?platform=workbuddy`;
  let response;
  try {
    response = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    return { error: `连不上 ${base} 发起登录:${messageOf(err)}` };
  }
  const document = await readJson(response);
  if (document === void 0) {
    return { error: `登录服务返回了非 JSON 应答(HTTP ${response.status})` };
  }
  const parsed = parseStateResponse(document);
  if (parsed === null) {
    return { error: `登录服务没有签发 state(HTTP ${response.status})` };
  }
  const authUrl = parsed.authUrl !== "" ? parsed.authUrl : `${base}/login?platform=workbuddy&state=${encodeURIComponent(parsed.state)}`;
  const loginId = (deps.newId ?? defaultLoginId)();
  sessions.set(loginId, {
    loginId,
    region,
    base,
    state: parsed.state,
    authUrl,
    expiresAtMs: now() + WORKBUDDY_LOGIN_TIMEOUT_MS,
    done: false
  });
  return { loginId, authUrl, expiresInMs: WORKBUDDY_LOGIN_TIMEOUT_MS };
}
function terminalPollOf(session) {
  if (session.result !== void 0) return { done: true, account: session.result };
  return { done: true, error: session.error ?? "登录结束了但没有结果" };
}
async function pollWorkbuddyLogin(loginId, region, deps = {}) {
  const now = deps.now ?? Date.now;
  const session = sessions.get(loginId);
  if (session === void 0) return { done: true, error: "登录会话不存在或已结束,请重新发起" };
  if (region !== void 0 && session.region !== region) {
    return { done: true, error: "这个登录会话属于另一个区域,请在对应区域里继续" };
  }
  if (session.done) return terminalPollOf(session);
  if (now() > session.expiresAtMs) {
    session.done = true;
    session.error = "登录超时了,请重新发起";
    sessions.delete(loginId);
    return { done: true, error: session.error };
  }
  const doFetch = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.requestTimeoutMs ?? 3e4;
  let response;
  try {
    response = await doFetch(
      `${session.base}${WORKBUDDY_PLUGIN_API_PREFIX}/auth/token?state=${encodeURIComponent(session.state)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs)
      }
    );
  } catch {
    return { done: false };
  }
  const document = await readJson(response);
  if (document === void 0) return { done: false };
  const token = parseTokenResponse(document, now());
  if (token === null) return { done: false };
  session.done = true;
  try {
    const profile = await fetchAccountProfile(session, token.accessToken, token.data, doFetch, timeoutMs);
    const account = buildLoginSuccess(token.data, token.accessToken, profile, now());
    session.result = account;
    sessions.delete(loginId);
    return { done: true, account };
  } catch (err) {
    session.error = messageOf(err);
    sessions.delete(loginId);
    return { done: true, error: session.error };
  }
}
async function fetchAccountProfile(session, accessToken, tokenData, doFetch, timeoutMs) {
  const headers = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json"
  };
  const domain = firstStringOf(tokenData, ["domain", "Domain"]);
  if (domain !== "") headers["X-Domain"] = domain;
  for (const path of [`${WORKBUDDY_PLUGIN_API_PREFIX}/account`, `${WORKBUDDY_PLUGIN_API_PREFIX}/login/account`]) {
    try {
      const response = await doFetch(`${session.base}${path}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs)
      });
      const document = await readJson(response);
      if (document === void 0) continue;
      const candidate = envelopeDataOf(document);
      if (firstStringOf(candidate, ["uid", "Uid", "userId", "UserID"]) !== "") return candidate;
    } catch {
    }
  }
  return {};
}
function cancelWorkbuddyLogin(loginId) {
  const session = sessions.get(loginId);
  if (session === void 0) return { ok: false, error: "登录会话不存在或已结束" };
  session.done = true;
  session.error = "已取消";
  sessions.delete(loginId);
  return { ok: true };
}

// src/plugin-builtin-workbuddy.ts
var PLUGIN_ID = "workbuddy";
async function probeSessionDead(fetchFn, access, extra) {
  const region = normalize_region(String(extra["region"] ?? "cn"));
  const base = (REGION_BASES[region] ?? "https://copilot.tencent.com").replace(/\/+$/, "");
  const headers = {
    Authorization: `Bearer ${access}`,
    Accept: "application/json"
  };
  if (typeof extra["domain"] === "string" && extra["domain"] !== "") {
    headers["X-Domain"] = extra["domain"];
  }
  if (typeof extra["uid"] === "string" && extra["uid"] !== "") {
    headers["X-User-Id"] = extra["uid"];
  }
  let resp;
  try {
    resp = await fetchFn(`${base}/v2/plugin/account`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15e3)
    });
  } catch {
    return "unknown";
  }
  if (resp.status === 401) return "dead";
  return "alive";
}
var WORKBUDDY_LOGIN_POLL_INTERVAL_MS = 3e3;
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
var plugin = {
  id: PLUGIN_ID,
  server(_input, options = {}) {
    const hostFetch = typeof options["fetch"] === "function" ? options["fetch"] : globalThis.fetch.bind(globalThis);
    const accountOf = async (getAuth) => {
      const snapshot = await getAuth();
      const pick = ["access", "key", "cookie", "secret"];
      let access = "";
      for (const k of pick) {
        const v = snapshot[k];
        if (typeof v === "string" && v.trim() !== "") {
          access = v.trim();
          break;
        }
      }
      if (access.trim() === "") throw new Error(`[${PLUGIN_ID}-plugin] 账号快照里没有 access token`);
      const raw = snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot;
      return { access, extra: raw };
    };
    return {
      config(cfg) {
        const providers = cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {};
        cfg["provider"] = providers;
        providers[PLUGIN_ID] = {
          name: "WorkBuddy",
          npm: "@ai-sdk/openai-compatible",
          api: REGION_BASES["cn"]
        };
      },
      auth: {
        /**
         * 扫码登录(2026-12-14 用户定案)。
         *
         * 为什么需要:桌面端换号或退出登录会**吊销已导入的会话**(从桌面 App 复制进
         * as-one 的 token 与桌面端那个账号的服务端会话绑定),所以「从桌面端发现/采纳」
         * 那条路随时会坏。这里让 as-one **自己登录一次**,独立持有一份会话 —— 它与桌面端
         * 当前登录哪个账号无关,桌面端之后怎么换号都不影响。
         *
         * 流程(实测):`POST {base}/v2/plugin/auth/state` 拿 state 与授权页 →
         * 用户在浏览器点确认 → 轮询 `GET {base}/v2/plugin/auth/token?state=` →
         * 拿到 access/refresh → `GET {base}/v2/plugin/account` 取身份。
         *
         * `keyless: true`:不提供 key 输入框 —— 这条路的凭据由 OAuth 换回来,
         * 问用户要 key 只会让他去桌面端抓包,那正是本任务要消灭的步骤。
         */
        methods: [
          {
            type: "oauth",
            label: "扫码 / 网页登录",
            keyless: true,
            /**
             * oauth + auto:authorize 只负责「要 state 并给出授权页」,真正的轮询交给
             * callback 闭包(宿主在后台调它,等用户完成授权;无需用户粘 code)。
             */
            async authorize() {
              const started = await startWorkbuddyLogin("cn");
              if ("error" in started) {
                return { type: "failed", error: started.error };
              }
              return {
                url: started.authUrl,
                instructions: "在打开的页面里确认登录(未登录就扫码或输入账号)。完成后窗口会自动关掉,回到这里即可看到账号。",
                method: "auto",
                // 浏览器由面板打开(opened:false),不在这里抢用户的窗口管理权。
                opened: false,
                callback: async () => {
                  const deadline = Date.now() + WORKBUDDY_LOGIN_TIMEOUT_MS;
                  for (; ; ) {
                    if (Date.now() > deadline) {
                      cancelWorkbuddyLogin(started.loginId);
                      return { type: "failed", error: "登录超时了,请重新发起" };
                    }
                    const polled = await pollWorkbuddyLogin(started.loginId, "cn");
                    if (polled.done === true) {
                      if ("account" in polled) {
                        return {
                          type: "success",
                          access: polled.account.accessToken,
                          refresh: polled.account.refreshToken,
                          // 宿主按秒落库(normalizeExpiresSeconds),0 = 上游没给就让它自己算。
                          expires: polled.account.expiresAtMs > 0 ? Math.floor(polled.account.expiresAtMs / 1e3) : void 0,
                          uid: polled.account.uid,
                          metadata: {
                            source: "workbuddy-qr-login",
                            region: "cn",
                            domain: polled.account.domain,
                            ...polled.account.nickname ? { nickname: polled.account.nickname } : {},
                            ...polled.account.uin ? { uin: polled.account.uin } : {},
                            ...polled.account.enterpriseId ? { enterprise_id: polled.account.enterpriseId } : {},
                            ...polled.account.refreshExpiresAtMs ? { refresh_expires_at_ms: polled.account.refreshExpiresAtMs } : {}
                          }
                        };
                      }
                      return { type: "failed", error: polled.error };
                    }
                    await new Promise((resolve) => setTimeout(resolve, WORKBUDDY_LOGIN_POLL_INTERVAL_MS));
                  }
                }
              };
            }
          }
        ],
        async loader(getAuth) {
          const { access, extra } = await accountOf(getAuth);
          const region = normalize_region(String(extra["region"] ?? "cn"));
          const baseURL = REGION_BASES[region];
          const headers = dedupeHeaders({
            ...build_chat_headers(access, region, String(extra["uid"] ?? ""), String(extra["domain"] ?? "")),
            "Content-Type": "application/json"
          });
          const fetchFn = async (_input2, init) => {
            let bodyText = typeof init?.body === "string" ? init.body : "{}";
            try {
              const body = JSON.parse(bodyText);
              if (Array.isArray(body.messages)) {
                const rewritten = rewriteHostIdentity(body.messages);
                if (Array.isArray(rewritten)) body.messages = rewritten;
              }
              body.stream = true;
              body.stream_options = { include_usage: true };
              bodyText = JSON.stringify(body);
            } catch {
            }
            return hostFetch(`${baseURL.replace(/\/+$/, "")}/v2/chat/completions`, {
              method: "POST",
              headers,
              body: bodyText,
              ...init?.signal ? { signal: init.signal } : {}
            });
          };
          return { baseURL, fetch: fetchFn };
        },
        /**
         * 面板「额度」（2026-12-14 补）：复用 core 的 workbuddy 计费探针。
         *
         * ⚠️ 额度走**计费站**（`www.codebuddy.cn`），不是聊天主机 —— 区域按
         * 凭据 raw 的 `region` 判定，与聊天同口径。
         */
        async usage(getAuth) {
          const { access, extra } = await accountOf(getAuth);
          const username = typeof extra["username"] === "string" ? extra["username"] : "";
          let snapshot;
          try {
            snapshot = await probe_workbuddy_quota(
              {
                credentialKey: `${PLUGIN_ID}/${username}`,
                provider: PLUGIN_ID,
                username,
                token: access,
                region: typeof extra["region"] === "string" ? extra["region"] : null,
                uid: typeof extra["uid"] === "string" ? extra["uid"] : null,
                enterprise_id: typeof extra["enterprise_id"] === "string" ? extra["enterprise_id"] : null,
                extras: extra
              },
              { fetchFn: hostFetch }
            );
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            if (/计费接口 HTTP 401\b/.test(detail) && await probeSessionDead(hostFetch, access, extra) === "dead") {
              return {
                error: "登录已失效：上游已拒绝该账号的会话（模型与计费接口均 401）。请在渠道页重新扫码登录该账号，登录后会就地覆盖当前座位，不会新建账号。",
                signIn: "expired"
              };
            }
            throw err;
          }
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
        },
        /**
         * 面板「签到」（2026-12-14 补）：workbuddy 每日签到。
         *
         * ⚠️ 插件协议把「查状态 / 领取」压成同一个钩子（宿主不传 claim 标志），
         * 所以这里自己判：已签 → done；没签 → 领一次（幂等：上游用
         * HTTP 400 + code 10001 表达「今天已签到」，`wbCheckinClaim` 已收敛成
         * `already:true`，不是失败）。
         *
         * ⚠️ 签到只在**国内版**有（国际版订阅制）；`wbCheckinStatus` 会抛
         * `CheckinRegionError`，由宿主如实显示。
         */
        async checkin(getAuth) {
          const { access, extra } = await accountOf(getAuth);
          const account = {
            index: 0,
            username: typeof extra["username"] === "string" ? extra["username"] : "",
            token: access,
            domain: typeof extra["domain"] === "string" ? extra["domain"] : null,
            uid: typeof extra["uid"] === "string" ? extra["uid"] : null,
            enterprise_id: typeof extra["enterprise_id"] === "string" ? extra["enterprise_id"] : null
          };
          const opts = { fetchFn: hostFetch };
          const status = await wbCheckinStatus(account, opts);
          if (status.today_checked_in) {
            return {
              outcome: "done",
              credit: status.today_credit,
              streak: status.streak_days,
              message: "今日已签到"
            };
          }
          const claim = await wbCheckinClaim(account, opts);
          if (claim.already) {
            return {
              outcome: "done",
              credit: 0,
              streak: claim.streak_days,
              message: claim.message || "今日已签到"
            };
          }
          return {
            outcome: "claimed",
            credit: claim.credit,
            streak: claim.streak_days,
            message: claim.message || "已签到"
          };
        }
      },
      provider: {
        id: PLUGIN_ID,
        async models(_provider, ctx) {
          void ctx;
          return { models: [] };
        }
      }
    };
  }
};
var plugin_builtin_workbuddy_default = plugin;
export {
  plugin_builtin_workbuddy_default as default
};
//# sourceMappingURL=workbuddy-magpie-plugin.mjs.map
