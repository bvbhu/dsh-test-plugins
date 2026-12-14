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
function makeBuiltinPlugin(spec2) {
  const npm = NPM_OF_FAMILY[spec2.family];
  const path = spec2.endpointPath ?? PATH_OF_FAMILY[spec2.family];
  return {
    id: spec2.providerId,
    server(_input, options = {}) {
      const hostFetch = typeof options["fetch"] === "function" ? options["fetch"] : globalThis.fetch.bind(globalThis);
      const accountOf = async (getAuth) => {
        const snapshot = await getAuth();
        const access = accessOf(snapshot);
        if (access === "") {
          throw new Error(`[${spec2.providerId}-plugin] 账号快照里没有 access token`);
        }
        return { access, extra: extraOf(snapshot) };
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
          /** 网关取凭据快照 → 造 fetch（改写 URL + 头，body/响应由桥处理）。 */
          async loader(getAuth) {
            const { access, extra } = await accountOf(getAuth);
            const baseURL = spec2.baseUrlOf(extra);
            const headers = dedupeHeaders({
              ...spec2.headersOf(access, extra),
              "Content-Type": "application/json"
            });
            const fetchFn = async (_input2, init) => {
              const url = `${baseURL.replace(/\/+$/, "")}${path}`;
              const response = await hostFetch(url, {
                method: "POST",
                headers,
                body: typeof init?.body === "string" ? init.body : "{}",
                ...init?.signal ? { signal: init.signal } : {}
              });
              return response;
            };
            return { baseURL, fetch: fetchFn };
          },
          /** 面板额度（可选）。 */
          ...spec2.usageOf ? {
            async usage(getAuth) {
              return spec2.usageOf(getAuth);
            }
          } : {},
          /** 面板签到（可选）。 */
          ...spec2.checkinOf ? {
            async checkin(getAuth) {
              return spec2.checkinOf(getAuth);
            }
          } : {}
        },
        provider: {
          id: spec2.providerId,
          /** 面板模型目录（可选——不实现则由面板走 real_model）。 */
          async models(_provider, ctx) {
            const snapshot = await ctx.auth ?? {};
            const extra = extraOf(snapshot);
            return { models: [], extra };
          }
        }
      };
    }
  };
}

// core/connectors/workbuddy.ts
import { createHash, randomBytes, randomUUID } from "node:crypto";

// core/gateway/types.ts
var RAW_BODY_MAX = 256 * 1024;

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

// src/plugin-builtin-workbuddy.ts
var PLUGIN_ID = "workbuddy";
var spec = {
  providerId: PLUGIN_ID,
  vendorId: "workbuddy",
  name: "WorkBuddy",
  family: "chat",
  /** chat 端点是 `/v2/chat/completions`（非标准 `/chat/completions`）。 */
  endpointPath: "/v2/chat/completions",
  baseUrlOf: (extra) => REGION_BASES[normalize_region(String(extra["region"] ?? "cn"))],
  headersOf: (apiKey, extra) => build_chat_headers(
    apiKey,
    normalize_region(String(extra["region"] ?? "cn")),
    String(extra["uid"] ?? ""),
    String(extra["domain"] ?? "")
  )
};
var plugin_builtin_workbuddy_default = makeBuiltinPlugin(spec);
export {
  plugin_builtin_workbuddy_default as default
};
//# sourceMappingURL=workbuddy-magpie-plugin.mjs.map
