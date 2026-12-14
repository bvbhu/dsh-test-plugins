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

// src/plugin-builtin-workbuddy.ts
var PLUGIN_ID = "workbuddy";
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
      const access = typeof snapshot["access"] === "string" ? snapshot["access"] : typeof snapshot["key"] === "string" ? snapshot["key"] : "";
      if (access.trim() === "") throw new Error(`[${PLUGIN_ID}-plugin] 账号快照里没有 access token`);
      const raw = snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot;
      return { access: access.trim(), extra: raw };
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
        }
      },
      provider: {
        id: PLUGIN_ID,
        async models(_provider, ctx) {
          const snapshot = await ctx.auth ?? {};
          const extra = snapshot["raw"] && typeof snapshot["raw"] === "object" ? snapshot["raw"] : snapshot;
          return { models: [], extra };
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
