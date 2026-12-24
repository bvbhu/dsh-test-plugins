import {
  BUSY_DETAIL,
  CODEARTS_IMAGE_COMPRESS,
  GatewayHttpError,
  RAW_BODY_MAX,
  RedactRejectedError,
  UpstreamError,
  applyApiInterface,
  bodyFor,
  cacheRoutingKeyOf,
  classifyRequestFields,
  clientDisconnectSignal,
  estimateMessagesTokens,
  estimateTextTokens,
  forwardStream,
  internalForwardHeaderOf,
  readJsonBody,
  readRedactSettings,
  redactRequestForLog,
  requireKey,
  rerouteModel,
  restoreOutChunk,
  sessionIdHeaderOf,
  toUpstreamRequest,
  upstreamErrorToHttp,
  wrapRedactedUpstream,
  writeJson
} from "./chunk-43VDS5CK.js";

// src/gateway-port-server.ts
import { createServer } from "node:http";

// core/gateway/session.ts
var HASH_LIMIT = 4e3;
function textOf(content) {
  if (typeof content === "string") return content;
  if (Array.isArray(content)) {
    const parts = [];
    for (const item of content) {
      if (typeof item === "string") {
        parts.push(item);
      } else if (item !== null && typeof item === "object") {
        const text = item["text"];
        if (typeof text === "string") parts.push(text);
      }
    }
    return parts.join("\n");
  }
  return "";
}
function sha256Hex(text) {
  const nodeCrypto = globalThis.require;
  try {
    if (typeof nodeCrypto === "function") {
      const mod = nodeCrypto("node:crypto");
      if (mod?.createHash) {
        return mod.createHash("sha256").update(text, "utf-8").digest("hex");
      }
    }
  } catch {
  }
  let h1 = 2166136261;
  let h2 = 16777619;
  for (let i = 0; i < text.length; i += 1) {
    const c = text.charCodeAt(i);
    h1 = Math.imul(h1 ^ c, 16777619) >>> 0;
    h2 = Math.imul(h2 ^ c + i, 2246822507) >>> 0;
  }
  return h1.toString(16).padStart(8, "0") + h2.toString(16).padStart(8, "0");
}
function deriveSessionId(messages, limit = HASH_LIMIT) {
  if (!Array.isArray(messages)) return "";
  for (const msg of messages) {
    if (msg === null || typeof msg !== "object") continue;
    const role = msg["role"];
    if (String(role ?? "") !== "user") continue;
    const text = textOf(msg["content"]).trim();
    if (!text) continue;
    const digest = sha256Hex(text.slice(0, limit));
    return `lnx-${digest.slice(0, 32)}`;
  }
  return "";
}
function sessionIdOf(body, model = "") {
  if (body === null || typeof body !== "object") return void 0;
  const b = body;
  const meta = b["metadata"];
  if (meta !== null && typeof meta === "object") {
    const value = meta["session_id"] ?? meta["user"];
    if (value) return String(value);
  }
  for (const field of ["litellm_metadata", "user"]) {
    const holder = b[field];
    if (holder !== null && typeof holder === "object") {
      const value = holder["session_id"];
      if (value) return String(value);
    }
  }
  const derived = deriveSessionId(b["messages"]);
  if (derived === "") return void 0;
  return model ? `${model}:${derived}` : derived;
}

// core/connectors/workbuddy-breaker.ts
var WB_BREAKER_SETTING_KEY = "provider.workbuddy.breaker";
var WB_BAN_CODE = 11140;
function readWorkbuddyBreaker(db) {
  const row = db.setting.get(WB_BREAKER_SETTING_KEY);
  const raw = row?.v;
  if (typeof raw !== "string" || raw.trim() === "") return null;
  try {
    const parsed = JSON.parse(raw);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const rec = parsed;
    return {
      trippedAtMs: typeof rec["trippedAtMs"] === "number" ? rec["trippedAtMs"] : 0,
      reason: typeof rec["reason"] === "string" ? rec["reason"] : "",
      removedAccounts: typeof rec["removedAccounts"] === "number" ? rec["removedAccounts"] : 0
    };
  } catch {
    return null;
  }
}
function isWorkbuddyBreakerTripped(db) {
  return readWorkbuddyBreaker(db) !== null;
}
async function tripWorkbuddyBreaker(db, vault, provider, reason) {
  const creds = await vault.list(provider).catch(() => []);
  let removed = 0;
  const failed = [];
  for (const c of creds) {
    try {
      if (await vault.remove(provider, c.username)) removed += 1;
    } catch {
      failed.push(c.username);
    }
  }
  const state = {
    trippedAtMs: Date.now(),
    reason: reason.slice(0, 500),
    removedAccounts: removed
  };
  db.setting.set(WB_BREAKER_SETTING_KEY, JSON.stringify(state));
  return { state, removedAccounts: removed, failedAccounts: failed };
}
function isWorkbuddyBanMessage(message) {
  return message.includes(`code ${WB_BAN_CODE}`);
}

// src/routes.ts
function usageOf(usage) {
  if (!usage) return null;
  const details = usage.prompt_tokens_details ?? {};
  const num = (v) => {
    const n = typeof v === "number" ? v : Number(v);
    return Number.isFinite(n) ? n : 0;
  };
  return {
    prompt_tokens: num(usage.prompt_tokens),
    cached_tokens: num(details.cached_tokens),
    completion_tokens: num(usage.completion_tokens)
  };
}
function buildGatewayRoutes(rt, opts = {}) {
  const logger = opts.logger ?? console;
  const awaitWarmup = async () => {
    if (!opts.warmup) return;
    try {
      const outcome = await opts.warmup.wait();
      if (outcome && outcome.ok === false && !outcome.timedOut) {
        logger.warn?.(
          `[as-one] 额度刷新失败，本轮按降级快照选路（到期排序不可用）：${outcome.error ?? "未知原因"}`
        );
      }
    } catch (err) {
      logger.error?.("[as-one] 额度预热未完成，拒绝按未刷新快照选路", err);
      throw err;
    }
  };
  const authGuard = (req, res) => {
    const denied = requireKey(req, rt.keyProvider);
    if (denied) {
      writeJson(res, denied.status, denied.body);
      return true;
    }
    return false;
  };
  const done = (info) => {
    try {
      rt.onRequestDone({ ...info, request: redactRequestForLog(info.request, rt.getSetting) });
    } catch (err) {
      logger.error?.("[as-one] onRequestDone failed", err);
    }
  };
  const modelIncludesWorkbuddyMember = (modelId) => {
    try {
      const chain = rt.scheduler.chain(modelId);
      return chain.some((item) => item.endpoint.provider === "workbuddy");
    } catch {
      return false;
    }
  };
  const tripBreakerQuietly = async (reason) => {
    try {
      const r = await tripWorkbuddyBreaker(rt.db, rt.vault, "workbuddy", reason);
      logger.warn?.(
        `[as-one] WorkBuddy 11140 → 已彻底熔断:删除 ${r.removedAccounts} 个凭据` + (r.failedAccounts.length > 0 ? `,${r.failedAccounts.length} 个删除失败(见凭据列表)` : "") + "。恢复需人工清除熔断标记并重新导入账号。"
      );
      try {
        rt.syncRegistry();
      } catch {
      }
    } catch (err) {
      logger.error?.("[as-one] WorkBuddy 熔断失败(凭据可能未删除)", err);
    }
  };
  const rejectIfBreakerTripped = (res) => {
    if (!isWorkbuddyBreakerTripped(rt.db)) return false;
    const state = readWorkbuddyBreaker(rt.db);
    writeJson(res, 503, {
      error: {
        type: "service_unavailable",
        code: "workbuddy_channel_broken",
        message: "WorkBuddy 渠道因上游 11140(账号异常行为)已彻底熔断,凭据已删除。需人工恢复:清除熔断标记后重新从 WorkBuddy 客户端导入账号。",
        tripped_at_ms: state?.trippedAtMs ?? null,
        reason: state?.reason ?? null
      }
    });
    return true;
  };
  const api = applyApiInterface({
    // ⚠️ 不在这里包脱敏：两个 handler（chat.ts / message.ts）各自在拿到 upstream
    // 后包一次。若这里再包，/v1/messages 会被包两层 —— 观测/日志重复计数。
    resolveUpstream: (model) => rt.resolveUpstream(model),
    // 会话派生沿用宿主口径：Anthropic 的 messages 里 `content[].text` 与 chat 的
    // 文本块对 `sessionIdOf` 同形，所以两种入站共享同一个派生结果。
    deriveSessionId: (body) => sessionIdOf(body, String(body.model ?? "")) ?? void 0,
    // 额度预热：必须在 resolveUpstream（内部就是 scheduler.chain()）之前完成。
    beforeResolve: awaitWarmup,
    // 渠道级熔断：与 chat 路由同一判据（模型前缀 + 逻辑模型成员）。
    guard: (model, _req, res) => (model.startsWith("workbuddy/") || modelIncludesWorkbuddyMember(model)) && rejectIfBreakerTripped(res),
    // 上游报「账号异常行为」时与 chat 路由一样彻底熔断该渠道。
    onFailure: async (exc) => {
      if (exc instanceof UpstreamError && isWorkbuddyBanMessage(exc.message)) {
        await tripBreakerQuietly(exc.message);
      }
    },
    logger,
    getSetting: (key) => rt.getSetting(key),
    onRequestDone: done
  });
  const messagesRoute = api.routeOf("/v1/messages");
  if (messagesRoute === void 0) {
    throw new Error("[as-one] api-interface 未装配 /v1/messages 路由");
  }
  return [
    {
      kind: "exact",
      path: "/v1/models",
      handler: async (req, res) => {
        const nreq = req;
        const nres = res;
        if ((nreq.method ?? "GET").toUpperCase() !== "GET") {
          writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} GET` });
          return;
        }
        if (authGuard(nreq, nres)) return;
        writeJson(nres, 200, { object: "list", data: await rt.listModels() });
      }
    },
    {
      kind: "exact",
      path: "/v1/chat/completions",
      handler: async (req, res) => {
        const nreq = req;
        const nres = res;
        let model = "";
        let stream = false;
        let sessionId = null;
        let cacheKey = null;
        let discarded = null;
        let body = {};
        const internalForward = internalForwardHeaderOf(nreq.headers);
        const recordDone = internalForward ? () => {
        } : done;
        const t0 = Date.now();
        try {
          if ((nreq.method ?? "POST").toUpperCase() !== "POST") {
            writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} POST` });
            return;
          }
          if (authGuard(nreq, nres)) return;
          body = await readJsonBody(req);
          model = String(body.model ?? "").trim();
          if (!model) throw new GatewayHttpError(400, { detail: "缺少 model" });
          stream = Boolean(body.stream);
          sessionId = sessionIdHeaderOf(nreq.headers) ?? sessionIdOf(body, model) ?? null;
          cacheKey = cacheRoutingKeyOf(body) ?? null;
          const fields = classifyRequestFields(body);
          discarded = fields.discarded.length > 0 ? fields.discarded : null;
          await awaitWarmup();
          {
            const touchesWorkbuddy = model.startsWith("workbuddy/") || modelIncludesWorkbuddyMember(model);
            if (touchesWorkbuddy && rejectIfBreakerTripped(nres)) return;
          }
          const upstream = rt.resolveUpstream(model);
          if (!upstream) throw new GatewayHttpError(404, { detail: `未知模型: ${model}` });
          const redactedUpstream = wrapRedactedUpstream(upstream, rt.getSetting, { logger });
          const signal = clientDisconnectSignal(nreq, nres);
          const upstreamReq = toUpstreamRequest(body, stream);
          upstreamReq.prompt_cache_key = cacheKey ?? void 0;
          upstreamReq.discarded_fields = discarded ?? void 0;
          upstreamReq.extra = { ...upstreamReq.extra ?? {}, session_id: sessionId ?? void 0 };
          if (stream) {
            await forwardStream(
              nres,
              redactedUpstream,
              upstreamReq,
              signal,
              (outcome, usage, firstChunkMs, totalMs2, streamTiming) => {
                if (outcome !== "ok") {
                  logger.warn?.(
                    `[as-one] stream ${outcome} model=${model} ttft=${firstChunkMs ?? "-"}ms total=${totalMs2}ms`
                  );
                }
                recordDone({
                  model,
                  stream: true,
                  // 已发字节后失败:状态码仍是 200(客户端拿到的是断流);
                  // 客户端断开(未发响应)= 0,与 core 口径一致。
                  ok: outcome === "ok",
                  status: outcome === "client_disconnected" ? 0 : 200,
                  error: outcome === "ok" ? null : outcome === "client_disconnected" ? "客户端断开" : "流式传输中断",
                  error_kind: outcome === "ok" ? null : outcome === "client_disconnected" ? "connection" : "timeout",
                  latency_ms: Math.round(totalMs2),
                  ttft_ms: firstChunkMs === void 0 ? null : Math.round(firstChunkMs),
                  // 三段计时（用户 2026-12-09 定案，任务卡 O）：缺失回落 null，
                  // ttft_ms 语义保持不变（仍是现有首块口径）。
                  first_byte_ms: streamTiming?.firstByteMs ?? null,
                  first_content_ms: streamTiming?.firstContentMs ?? null,
                  first_reasoning_ms: streamTiming?.firstReasoningMs ?? null,
                  usage: usageOf(usage),
                  session_id: sessionId,
                  prompt_cache_key: cacheKey,
                  discarded_fields: discarded,
                  request: body
                });
              }
            );
            return;
          }
          const payload = await redactedUpstream.complete(upstreamReq);
          const totalMs = Date.now() - t0;
          writeJson(nres, 200, payload);
          recordDone({
            model,
            stream: false,
            ok: true,
            status: 200,
            error: null,
            error_kind: null,
            latency_ms: totalMs,
            ttft_ms: null,
            usage: usageOf(payload.usage),
            session_id: sessionId,
            prompt_cache_key: cacheKey,
            discarded_fields: discarded,
            request: body
          });
        } catch (exc) {
          if (exc instanceof RedactRejectedError) {
            writeJson(nres, exc.status, { detail: exc.message });
            recordDone({
              model,
              stream,
              ok: false,
              status: exc.status,
              error: exc.message,
              error_kind: null,
              latency_ms: Date.now() - t0,
              ttft_ms: null,
              usage: null,
              session_id: sessionId,
              prompt_cache_key: cacheKey,
              discarded_fields: discarded,
              // request 原文不进日志（可能含 key）。
              request: null
            });
            return;
          }
          if (exc instanceof UpstreamError && isWorkbuddyBanMessage(exc.message)) {
            await tripBreakerQuietly(exc.message);
          }
          const mapped = exc instanceof GatewayHttpError ? exc : exc instanceof UpstreamError ? upstreamErrorToHttp(exc) : null;
          if (mapped) {
            writeJson(nres, mapped.status, mapped.body, mapped.headers, mapped.rawBody);
          } else {
            logger.error?.("[as-one] chat completions internal error", exc);
            writeJson(nres, 500, { detail: "Internal Server Error" });
          }
          recordDone({
            model,
            stream,
            ok: false,
            status: mapped ? mapped.status : 500,
            error: exc instanceof Error ? exc.message : String(exc),
            error_kind: exc instanceof UpstreamError ? exc.kind : null,
            latency_ms: Date.now() - t0,
            ttft_ms: null,
            usage: null,
            session_id: sessionId,
            prompt_cache_key: cacheKey,
            discarded_fields: discarded,
            request: body
          });
        }
      }
    },
    {
      kind: "exact",
      path: "/v1/messages",
      /**
       * Anthropic Messages 入站（组件 `api-interface/message.ts`）。
       *
       * 鉴权与 chat 同一套（`authGuard` → `requireKey`）；错误体沿用仓库约定
       * `{"detail": {error: {type, message}}}`。流式事件与断开语义由组件负责，
       * 这里只管宿主面的方法判定与错误出口。
       */
      handler: async (req, res) => {
        const nreq = req;
        const nres = res;
        if ((nreq.method ?? "POST").toUpperCase() !== "POST") {
          writeJson(nres, 405, { detail: `Method Not Allowed: ${nreq.method} POST` });
          return;
        }
        if (authGuard(nreq, nres)) return;
        try {
          await messagesRoute.handle(nreq, nres);
        } catch (exc) {
          const mapped = exc instanceof GatewayHttpError ? exc : exc instanceof UpstreamError ? upstreamErrorToHttp(exc) : null;
          if (mapped) {
            writeJson(nres, mapped.status, mapped.body, mapped.headers, mapped.rawBody);
          } else {
            logger.error?.("[as-one] messages internal error", exc);
            writeJson(nres, 500, { detail: "Internal Server Error" });
          }
        }
      }
    }
  ];
}

// src/gateway-port-server.ts
var GATEWAY_PORT_SETTING = "gateway.port";
var GATEWAY_HOST_SETTING = "gateway.host";
var DEFAULT_GATEWAY_PORT = 4e3;
var DEFAULT_GATEWAY_HOST = "127.0.0.1";
function readGatewayPort(db) {
  const raw = db.setting.get(GATEWAY_PORT_SETTING)?.v;
  const n = raw === void 0 || raw === null || raw === "" ? NaN : Number(raw);
  if (Number.isInteger(n) && n >= 1 && n <= 65535) return n;
  if (raw === void 0 || raw === null || raw === "") {
    db.setting.set(GATEWAY_PORT_SETTING, String(DEFAULT_GATEWAY_PORT));
    return DEFAULT_GATEWAY_PORT;
  }
  return DEFAULT_GATEWAY_PORT;
}
function readGatewayHost(db) {
  const raw = db.setting.get(GATEWAY_HOST_SETTING)?.v;
  const host = typeof raw === "string" ? raw.trim() : "";
  return host.length > 0 ? host : DEFAULT_GATEWAY_HOST;
}
function normalizePath(raw) {
  return (raw ?? "/").replace(/\/+$/, "") || "/";
}
function sendNotFound(res, method, path) {
  res.writeHead(404, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ detail: `Not Found: ${method} ${path}` }));
}
function sendServerError(res, err) {
  if (res.headersSent || res.writableEnded) return;
  const message = err instanceof Error ? err.message : String(err);
  res.writeHead(500, { "Content-Type": "application/json" });
  res.end(JSON.stringify({ detail: message }));
}
function startGatewayPortServer(opts) {
  const logger = opts.logger;
  const port = readGatewayPort(opts.core.runtime.db);
  const host = readGatewayHost(opts.core.runtime.db);
  const routes = buildGatewayRoutes(opts.core.runtime, {
    logger,
    warmup: opts.core.warmup
  });
  const byPath = new Map(routes.map((route) => [route.path, route]));
  const server = createServer((req, res) => {
    void (async () => {
      const method = req.method ?? "GET";
      const path = normalizePath(req.url);
      const route = byPath.get(path);
      if (!route) {
        sendNotFound(res, method, path);
        return;
      }
      try {
        await route.handler(
          req,
          res
        );
      } catch (err) {
        logger?.error?.("[/v1] handler failed:", err);
        sendServerError(res, err);
      }
    })();
  });
  const onError = (err) => {
    if (err.code === "EADDRINUSE") {
      logger?.error?.(
        `[as-one] gateway port ${port} already in use (EADDRINUSE); external API unavailable. 请在「设置页 → 其他 → 网关端口」修改后重载插件。`
      );
    } else {
      logger?.error?.("[as-one] gateway server error:", err);
    }
  };
  server.on("error", onError);
  server.listen(port, host, () => {
    const address = server.address();
    const bound = typeof address === "object" && address ? address.port : port;
    logger?.info?.(`[as-one] external gateway listening on ${host}:${bound}`);
  });
  return {
    port,
    host,
    dispose: async () => {
      await new Promise((resolve) => {
        server.close(() => resolve());
      });
      server.off("error", onError);
    }
  };
}

// src/compact-chunk.ts
function lineTokens(line) {
  return Math.max(1, estimateTextTokens(line));
}
function stage0Clean(lines) {
  const out = [];
  let last = "";
  for (const raw of lines) {
    const line = raw.replace(/\x1b\[[0-9;]*[A-Za-z]/g, "").replace(/\r/g, "");
    if (line.trim() === "" && (out.length === 0 || out[out.length - 1].trim() === "")) continue;
    if (line === last && line.trim() !== "") continue;
    out.push(line);
    last = line;
  }
  return out;
}
var TRIM_HEAD_CHARS = 900;
var TRIM_TAIL_CHARS = 300;
function trimToolOutputs(messages, limit) {
  if (!(limit > 0)) return { messages: [...messages], trimmedChars: 0 };
  let trimmed = 0;
  const out = messages.map((message) => {
    if (message.role !== "tool") return message;
    const content = message.content;
    if (typeof content !== "string") return message;
    if (content.length <= Math.max(limit, TRIM_HEAD_CHARS + TRIM_TAIL_CHARS)) return message;
    const head = content.slice(0, TRIM_HEAD_CHARS);
    const tail = content.slice(content.length - TRIM_TAIL_CHARS);
    const removed = content.length - head.length - tail.length;
    trimmed += removed;
    return {
      ...message,
      content: `${head}
…[As One:压缩时省略 ${removed} 字符工具输出]…
${tail}`
    };
  });
  return { messages: out, trimmedChars: trimmed };
}
function flattenMessages(messages) {
  const lines = [];
  for (const message of messages) {
    lines.push(`[${message.role}]`);
    const content = message.content;
    if (typeof content === "string") {
      lines.push(...content.split("\n"));
      continue;
    }
    if (!Array.isArray(content)) continue;
    for (const part of content) {
      if (part.type === "text") {
        lines.push(...String(part.text ?? "").split("\n"));
      } else if (part.type === "image_url") {
        const url = String(part.image_url?.url ?? "");
        const ref = url.startsWith("data:") ? `attachment:${url.slice(0, 64)}` : url || "attachment:unknown";
        lines.push(`[image: ${ref}]`);
      } else {
        lines.push(`[${String(part.type ?? "unknown")}]`);
      }
    }
  }
  return lines;
}
function digestBudgetFor(regionTokens, ceiling = 8192) {
  if (!(regionTokens > 0)) return 48;
  return Math.max(48, Math.min(ceiling, Math.floor(regionTokens * 0.25)));
}
function planCompactChunks(messages, options) {
  const trimmed = trimToolOutputs(messages, options.toolOutputChars ?? 1200);
  const lines = stage0Clean(flattenMessages(trimmed.messages));
  const ratio = options.chunkRatio ?? 0.8;
  const overlap = options.overlapRatio ?? 0.08;
  const coreBudget = Math.max(
    1,
    Math.floor(Math.max(0, options.inputBudgetTokens) * ratio)
  );
  const tokens = lines.map(lineTokens);
  const total = tokens.reduce((a, b) => a + b, 0);
  const digestBudget = options.digestBudgetTokens ?? digestBudgetFor(total);
  if (!(coreBudget > 0) || total <= coreBudget) {
    return {
      chunks: [
        {
          lines,
          capTokens: Math.max(48, Math.min(digestBudget, digestBudgetFor(total))),
          tokens: total
        }
      ],
      split: false,
      totalLines: lines.length,
      regionTokens: total,
      trimmedChars: trimmed.trimmedChars
    };
  }
  const chunks = [];
  let start = 0;
  while (start < lines.length) {
    let used = 0;
    let end = start;
    while (end < lines.length && used + tokens[end] <= coreBudget) {
      used += tokens[end];
      end += 1;
    }
    if (end === start) {
      const line = lines[start] ?? "";
      const pieceChars = Math.max(512, Math.floor(coreBudget * 3));
      for (let from = 0; from < line.length; from += pieceChars) {
        const piece = line.slice(from, from + pieceChars);
        chunks.push({ lines: [piece], capTokens: 0, tokens: lineTokens(piece) });
      }
      start += 1;
      continue;
    }
    chunks.push({ lines: lines.slice(start, end), capTokens: 0, tokens: used });
    if (end >= lines.length) break;
    const back = Math.max(1, Math.floor((end - start) * overlap));
    start = Math.max(end - back, start + 1);
  }
  const weight = chunks.reduce((a, c) => a + c.lines.length, 0) || 1;
  for (const chunk of chunks) {
    const share = Math.floor(digestBudget * chunk.lines.length / weight);
    chunk.capTokens = Math.max(48, Math.min(share, Math.floor(chunk.tokens * 0.4)));
  }
  return {
    chunks,
    split: chunks.length > 1,
    totalLines: lines.length,
    regionTokens: total,
    trimmedChars: trimmed.trimmedChars
  };
}
function needsMerge(chunkCount, degenerate = false) {
  return chunkCount > 1 || degenerate;
}
function joinDigests(digests) {
  if (digests.length === 1) return digests[0] ?? "";
  return digests.map((digest, i) => `## 片段 ${i + 1}/${digests.length}
${digest}`).join("\n\n");
}
function cleanDigest(text) {
  const lines = stage0Clean(text.split("\n"));
  const seen = /* @__PURE__ */ new Map();
  const out = [];
  for (const line of lines) {
    const key = line.trim();
    if (key.length >= 40) {
      const n = (seen.get(key) ?? 0) + 1;
      seen.set(key, n);
      if (n > 2) continue;
    }
    out.push(line);
  }
  const cleaned = out.join("\n").trim();
  return { text: cleaned, removedChars: Math.max(0, text.length - cleaned.length) };
}
function buildMergePrompt(digests) {
  const parts = digests.map(
    (digest, i) => `## 分块 ${i + 1}/${digests.length}
${digest}`
  );
  return [
    "把下列分块摘要**整理归并成一份**连贯的会话检查点。要求:",
    "1. 按主题重组,去掉跨块重复、同一句话的反复复制和任何机械重复的行;",
    "2. 删掉工具输出原文、逐行代码/日志罗列,以及摘要模型自己的分析过程与自言自语",
    "   (例如「Okay, I can see...」「让我查看...」),只保留结论;",
    "3. 保留精确文件路径、命令、错误原文、标识符、数值、提交号与未完成任务;",
    "4. 输出语言与会话主体一致(中文会话用中文);专有名词、路径、命令、错误原文一律不翻译;",
    "5. 用户明确否定、暂缓或要求人工确认的事项(如「不要推送」「先不测」「X 后续再做」)",
    "   必须逐字保留,并标明是「禁止/暂缓」而不是「待办」——这决定下一轮不能做什么;",
    "6. 按「已定案决策 → 当前状态 → 待办 → 关键事实」的顺序组织,可用简短小标题,",
    "   但不要为每一节凑内容;末尾用**一行**说明省略了哪些类别的内容(不要列举具体内容);",
    "7. 输出必须明显短于输入;不要复述本指令,不要输出额外解释、标题前缀或总结语。",
    "",
    ...parts
  ].join("\n");
}

// src/image-compress.ts
var IMAGE_COMPRESS_DEFAULTS = {
  /** 永不缩放（2026-12-25 用户定案：坐标按截图像素算，分辨率不可变）。 */
  maxDim: CODEARTS_IMAGE_COMPRESS.maxDim,
  /** 质量阶梯：从好到差逐个试。 */
  qualities: [0.85, 0.7, 0.55, 0.4],
  /** 单次请求图片总量预算 6 MiB（低于 bili 8 MiB 闸门，留余量）。 */
  maxTotalBytes: CODEARTS_IMAGE_COMPRESS.maxTotalBytes,
  /** 省不到 20% 就不换（避免小图变大 / 无意义的质量损失）。 */
  minSavingRatio: 0.2,
  /** 预算超限后的二次压缩档位：**只降 JPEG 质量，同分辨率**（绝不降尺寸）。 */
  tightQualities: [0.4, 0.3, 0.25]
};
var IMAGE_COUNT_WARN_THRESHOLD = 20;
var DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|bmp);base64,(.*)$/is;
function parseDataUrl(url) {
  const m = DATA_URL_RE.exec(String(url ?? "").trim());
  if (!m) return null;
  const mediaType = `image/${m[1].toLowerCase() === "jpg" ? "jpeg" : m[1].toLowerCase()}`;
  const base64 = m[2].replace(/\s+/g, "");
  if (base64 === "") return null;
  let bytes;
  try {
    bytes = new Uint8Array(Buffer.from(base64, "base64"));
  } catch {
    return null;
  }
  if (bytes.byteLength === 0) return null;
  return { mediaType, base64, bytes };
}
function toJpegDataUrl(bytes) {
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
}
function channelEnabled(channel) {
  return CODEARTS_IMAGE_COMPRESS.enabled && channel === "codearts";
}
function imageCompressDefaults() {
  return {
    maxDim: CODEARTS_IMAGE_COMPRESS.maxDim,
    maxTotalBytes: CODEARTS_IMAGE_COMPRESS.maxTotalBytes
  };
}
function fitInside(width, height, maxDim) {
  const longest = Math.max(width, height);
  if (!(longest > maxDim) || longest <= 0) return { width, height, scaled: false };
  const ratio = maxDim / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true
  };
}
async function loadJimpCodec() {
  try {
    const specifier = "jimp";
    const mod = await import(
      /* @vite-ignore */
      specifier
    );
    return jimpCodecFromModule(mod);
  } catch {
    return null;
  }
}
function jimpCodecFromModule(mod) {
  const maybeDefault = mod?.["default"];
  const candidate = typeof maybeDefault === "function" ? maybeDefault : mod?.["Jimp"];
  if (typeof candidate !== "function") return null;
  const Jimp = candidate;
  const mimeModule = mod?.["JimpMime"];
  const jpegMime = (typeof mimeModule?.jpeg === "string" ? mimeModule.jpeg : void 0) ?? Jimp.MIME_JPEG ?? "image/jpeg";
  return {
    async transcodeToJpeg(bytes, _mimeType, opts) {
      try {
        const image = await Jimp.read(Buffer.from(bytes));
        const w = Number(image.bitmap?.width ?? 0);
        const h = Number(image.bitmap?.height ?? 0);
        if (w <= 0 || h <= 0) return null;
        const target = fitInside(w, h, opts.maxDim);
        const out = target.scaled && typeof image.resize === "function" ? image.resize({ w: target.width, h: target.height }) : image;
        const quality = Math.round(opts.quality * 100);
        let buf;
        if (typeof out.getBuffer === "function") {
          buf = await out.getBuffer(jpegMime, { quality });
        } else if (typeof out.getBufferAsync === "function") {
          if (typeof out.quality === "function") out.quality(quality);
          buf = await out.getBufferAsync(jpegMime);
        }
        if (buf === void 0) return null;
        const outBytes = new Uint8Array(buf);
        if (outBytes.byteLength === 0) return null;
        return {
          bytes: outBytes,
          width: Number(out.bitmap?.width ?? w),
          height: Number(out.bitmap?.height ?? h)
        };
      } catch {
        return null;
      }
    }
  };
}
async function compressDataUrl(url, opts = {}) {
  const original = String(url ?? "");
  const parsed = parseDataUrl(original);
  if (!parsed) return { url: original, compressed: false, beforeBytes: 0, afterBytes: 0 };
  const beforeBytes = parsed.bytes.byteLength;
  const codec = opts.codec === void 0 ? await loadJimpCodec() : opts.codec;
  if (!codec) {
    warnJimpUnavailableOnce(opts.logger);
    return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }
  const maxDim = opts.maxDim ?? IMAGE_COMPRESS_DEFAULTS.maxDim;
  let best = null;
  for (const quality of IMAGE_COMPRESS_DEFAULTS.qualities) {
    let out = null;
    try {
      out = await codec.transcodeToJpeg(parsed.bytes, parsed.mediaType, { maxDim, quality });
    } catch {
      out = null;
    }
    if (!out || out.bytes.byteLength === 0) continue;
    if (best === null || out.bytes.byteLength < best.bytes.byteLength) best = out;
    if (out.bytes.byteLength <= beforeBytes * (1 - IMAGE_COMPRESS_DEFAULTS.minSavingRatio)) break;
  }
  if (best === null) return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  const afterBytes = best.bytes.byteLength;
  if (afterBytes > beforeBytes * (1 - IMAGE_COMPRESS_DEFAULTS.minSavingRatio)) {
    return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }
  return { url: toJpegDataUrl(best.bytes), compressed: true, beforeBytes, afterBytes };
}
function collectImageSlots(request) {
  const slots = [];
  if (!request || typeof request !== "object") return slots;
  const visit = (content) => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const p = part;
      if (p.type !== "image_url") continue;
      const url = p.image_url?.url;
      if (typeof url !== "string" || url === "") continue;
      slots.push({
        url,
        apply: (next) => {
          p.image_url = { ...p.image_url ?? {}, url: next };
        }
      });
    }
  };
  const req = request;
  for (const m of Array.isArray(req.messages) ? req.messages : []) visit(m?.content);
  const blockMessages = Array.isArray(req.blocks) ? req.blocks : req.blocks?.messages;
  for (const b of Array.isArray(blockMessages) ? blockMessages : []) visit(b?.content);
  return slots;
}
var jimpWarnedLoggers = /* @__PURE__ */ new WeakSet();
var jimpWarnedWithoutLogger = false;
var JIMP_UNAVAILABLE_WARNING = "[as-one] 出站图片压缩不可用：宿主未提供 jimp，图片将原样发送";
function warnJimpUnavailableOnce(logger) {
  if (logger !== void 0 && typeof logger === "object") {
    if (jimpWarnedLoggers.has(logger)) return;
    jimpWarnedLoggers.add(logger);
  } else {
    if (jimpWarnedWithoutLogger) return;
    jimpWarnedWithoutLogger = true;
  }
  logger?.warn?.(JIMP_UNAVAILABLE_WARNING);
}
async function compressRequestImages(request, opts = {}) {
  const stats = { count: 0, before: 0, after: 0 };
  const slots = collectImageSlots(request);
  if (slots.length === 0) return { request, stats };
  if (slots.length > IMAGE_COUNT_WARN_THRESHOLD) {
    opts.logger?.warn?.(
      `[as-one] 出站图片张数偏高：本次 ${slots.length} 张（无上限，仅提示）`
    );
  }
  if (opts.channel !== void 0 && !channelEnabled(opts.channel)) return { request, stats };
  const codec = opts.codec === void 0 ? await loadJimpCodec() : opts.codec;
  if (!codec) {
    warnJimpUnavailableOnce(opts.logger);
    return { request, stats };
  }
  const maxTotalBytes = opts.maxTotalBytes ?? IMAGE_COMPRESS_DEFAULTS.maxTotalBytes;
  const maxDim = opts.maxDim ?? IMAGE_COMPRESS_DEFAULTS.maxDim;
  const current = slots.map((slot) => ({
    slot,
    originalUrl: slot.url,
    originalBytes: parseDataUrl(slot.url)?.bytes.byteLength ?? 0,
    bytes: parseDataUrl(slot.url)?.bytes.byteLength ?? 0
  }));
  const cache = /* @__PURE__ */ new Map();
  const compressOnce = async (url, dim) => {
    const cached = cache.get(url);
    if (cached) return cached;
    const result = await compressDataUrl(url, { codec, maxDim: dim });
    cache.set(url, result);
    return result;
  };
  try {
    for (const entry of current) {
      const result = await compressOnce(entry.originalUrl, maxDim);
      if (result.compressed) {
        entry.slot.apply(result.url);
        entry.bytes = result.afterBytes;
      }
    }
    let total = current.reduce((sum, c) => sum + c.bytes, 0);
    if (total > maxTotalBytes) {
      const order = [...current].sort((a, b) => b.bytes - a.bytes);
      for (const quality of IMAGE_COMPRESS_DEFAULTS.tightQualities) {
        if (total <= maxTotalBytes) break;
        for (const entry of order) {
          if (total <= maxTotalBytes) break;
          const extra = await compressWith(entry.originalUrl, {
            codec,
            maxDim,
            quality
          });
          if (!extra.compressed || extra.afterBytes >= entry.bytes) continue;
          entry.slot.apply(extra.url);
          total -= entry.bytes - extra.afterBytes;
          entry.bytes = extra.afterBytes;
        }
      }
    }
    const unique = /* @__PURE__ */ new Map();
    for (const entry of current) {
      if (entry.originalBytes === 0) continue;
      const prev = unique.get(entry.originalUrl);
      if (prev === void 0) unique.set(entry.originalUrl, { before: entry.originalBytes, after: entry.bytes });
      else prev.after = Math.min(prev.after, entry.bytes);
    }
    stats.count = [...unique.values()].filter((v) => v.after < v.before).length;
    stats.before = [...unique.values()].reduce((sum, v) => sum + v.before, 0);
    stats.after = [...unique.values()].reduce((sum, v) => sum + v.after, 0);
    if (total > maxTotalBytes) {
      opts.logger?.warn?.(
        `[as-one] 图片压缩后仍超预算（${(total / 1024 / 1024).toFixed(1)} MiB > ${(maxTotalBytes / 1024 / 1024).toFixed(1)} MiB），已尽力，原样放行`
      );
    }
    if (stats.count > 0) {
      opts.logger?.info?.(
        `[as-one] 出站图片压缩 ${stats.count} 张：${(stats.before / 1024).toFixed(0)} KiB → ${(stats.after / 1024).toFixed(0)} KiB`
      );
    }
  } catch (err) {
    opts.logger?.warn?.(
      `[as-one] 图片压缩失败（fail-open，原样发送）：${err instanceof Error ? err.message : String(err)}`
    );
  }
  return { request, stats };
}
async function compressWith(url, opts) {
  const parsed = parseDataUrl(url);
  if (!parsed) return { url, compressed: false, beforeBytes: 0, afterBytes: 0 };
  const beforeBytes = parsed.bytes.byteLength;
  try {
    const out = await opts.codec.transcodeToJpeg(parsed.bytes, parsed.mediaType, {
      maxDim: opts.maxDim,
      quality: opts.quality
    });
    if (!out || out.bytes.byteLength === 0) {
      return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
    }
    if (out.bytes.byteLength >= beforeBytes) {
      return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
    }
    return { url: toJpegDataUrl(out.bytes), compressed: true, beforeBytes, afterBytes: out.bytes.byteLength };
  } catch {
    return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }
}

// src/port-upstream.ts
var LocalPortAuthError = class extends UpstreamError {
  constructor(statusCode, message, raw) {
    super("auth", message, { statusCode, ...raw ? { raw } : {} });
  }
};
var LocalPortUpstreamError = class extends UpstreamError {
  constructor(message, statusCode, raw) {
    super("upstream", message, {
      ...statusCode !== void 0 ? { statusCode } : {},
      ...raw ? { raw } : {}
    });
  }
};
var warnedFallback = false;
function warnFallback(logger, error) {
  if (warnedFallback) return;
  warnedFallback = true;
  const message = error instanceof Error ? error.message : String(error);
  logger?.warn?.(
    `[as-one] DSH 请求走本地 4000 网关失败，已回落进程内直连（本次仅告警一次）：${message}`
  );
}
function localPortBodyOf(req) {
  const body = bodyFor(req);
  if (req.stream === true) {
    body.stream_options = { include_usage: true };
  }
  return body;
}
function headersOf(key, req) {
  const headers = {
    "Content-Type": "application/json",
    "x-as-one-internal-forward": "1"
  };
  if (key) headers.Authorization = `Bearer ${key}`;
  const sessionId = req.extra?.session_id;
  if (typeof sessionId === "string") {
    const trimmed = sessionId.trim();
    if (trimmed.length > 0) headers["x-as-one-session-id"] = trimmed;
  }
  const source = req.requestSource;
  if (source?.purpose) headers["x-bili-plugin-purpose"] = source.purpose;
  if (source?.agent) headers["x-bili-plugin-agent"] = source.agent;
  if (source?.conversation) headers["x-bili-plugin-conversation"] = source.conversation;
  return headers;
}
async function* parseChatSse(body) {
  const decoder = new TextDecoder();
  const reader = body.getReader();
  let buffered = "";
  try {
    for (; ; ) {
      const { done, value } = await reader.read();
      if (done) break;
      buffered += decoder.decode(value, { stream: true });
      buffered = buffered.replace(/\r\n/g, "\n");
      let cut;
      while ((cut = buffered.indexOf("\n\n")) !== -1) {
        const frame = buffered.slice(0, cut);
        buffered = buffered.slice(cut + 2);
        for (const line of frame.split("\n")) {
          if (!line.startsWith("data:")) continue;
          const data = line.slice(5).trim();
          if (data === "" || data === "[DONE]") continue;
          yield JSON.parse(data);
        }
      }
    }
    buffered += decoder.decode();
    for (const line of buffered.split("\n")) {
      if (!line.startsWith("data:")) continue;
      const data = line.slice(5).trim();
      if (data !== "" && data !== "[DONE]") yield JSON.parse(data);
    }
  } finally {
    reader.releaseLock();
  }
}
function aggregateCompletion(chunks, model) {
  const messages = [];
  let usage;
  for (const chunk of chunks) {
    if (chunk.usage) usage = chunk.usage;
    for (const choice of chunk.choices ?? []) {
      const index = choice.index ?? 0;
      const slot = messages[index] ??= { role: "assistant", content: "", tool_calls: [] };
      const delta = choice.delta;
      if (typeof delta?.content === "string") slot.content = `${String(slot.content)}${delta.content}`;
      if (typeof delta?.reasoning_content === "string") {
        slot.reasoning_content = `${String(slot.reasoning_content ?? "")}${delta.reasoning_content}`;
      }
      for (const call of delta?.tool_calls ?? []) {
        slot.tool_calls.push(call);
      }
    }
  }
  return {
    id: `chatcmpl-local-${Date.now()}`,
    object: "chat.completion",
    created: Math.floor(Date.now() / 1e3),
    model,
    choices: messages.slice(0, 1).map((message, index) => ({
      index,
      message: {
        role: "assistant",
        content: String(message.content ?? ""),
        ...message.reasoning_content ? { reasoning_content: message.reasoning_content } : {},
        ...message.tool_calls.length > 0 ? { tool_calls: message.tool_calls } : {}
      },
      finish_reason: "stop"
    })),
    ...usage ? { usage } : {}
  };
}
function createLocalPortUpstream(opts) {
  const host = opts.host ?? "127.0.0.1";
  const base = `http://${host}:${opts.port}/v1/chat/completions`;
  const fetchFn = opts.fetchImpl ?? globalThis.fetch;
  function request(req) {
    const controller = new AbortController();
    const timer = opts.fetchTimeoutMs && opts.fetchTimeoutMs > 0 ? setTimeout(() => controller.abort(), opts.fetchTimeoutMs) : void 0;
    const signal = req.clientSignal ? AbortSignal.any([req.clientSignal, controller.signal]) : controller.signal;
    return fetchFn(base, {
      method: "POST",
      headers: headersOf(opts.getKey?.() ?? void 0, req),
      body: JSON.stringify(localPortBodyOf(req)),
      signal
    }).finally(() => {
      if (timer !== void 0) clearTimeout(timer);
    });
  }
  function toUpstreamError(err) {
    const message = err instanceof Error ? err.message : String(err);
    return new UpstreamError("connection", message, { statusCode: 502 });
  }
  async function checkResponse(res) {
    if (res.ok) return;
    let text = "";
    try {
      text = (await res.text()).slice(0, RAW_BODY_MAX);
    } catch {
    }
    const raw = {
      text,
      status: res.status,
      ...res.headers.get("content-type") ? { contentType: res.headers.get("content-type") } : {}
    };
    try {
      raw.json = JSON.parse(text);
    } catch {
    }
    const message = text || `本地网关 ${base} 返回 ${res.status}`;
    if (res.status === 401 || res.status === 403) {
      throw new LocalPortAuthError(res.status, message, raw);
    }
    throw new LocalPortUpstreamError(message, res.status, raw);
  }
  return {
    stream(req) {
      return (async function* () {
        let res;
        try {
          res = await request({ ...req, stream: true });
          await checkResponse(res);
        } catch (err) {
          if (err instanceof LocalPortAuthError) throw err;
          if (err instanceof LocalPortUpstreamError) throw err;
          throw toUpstreamError(err);
        }
        if (!res.body) throw new LocalPortUpstreamError("本地网关未返回响应体");
        try {
          yield* parseChatSse(res.body);
        } catch (err) {
          throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
        }
      })();
    },
    async complete(req) {
      let res;
      try {
        res = await request({ ...req, stream: false });
        await checkResponse(res);
      } catch (err) {
        if (err instanceof LocalPortAuthError) throw err;
        if (err instanceof LocalPortUpstreamError) throw err;
        throw toUpstreamError(err);
      }
      if (!res.body) throw new LocalPortUpstreamError("本地网关未返回响应体");
      const chunks = [];
      try {
        for await (const chunk of parseChatSse(res.body)) chunks.push(chunk);
      } catch (err) {
        throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
      }
      if (chunks.length > 0) return aggregateCompletion(chunks, req.model);
      try {
        const payload = await res.json();
        return payload;
      } catch (err) {
        throw new LocalPortUpstreamError(err instanceof Error ? err.message : String(err));
      }
    }
  };
}
function withLocalPortFallback(opts) {
  function warn(err) {
    warnFallback(opts.logger, err);
  }
  return {
    stream(req) {
      return (async function* () {
        let yielded = false;
        try {
          for await (const chunk of opts.local.stream(req)) {
            yielded = true;
            yield chunk;
          }
          return;
        } catch (err) {
          if (err instanceof LocalPortAuthError) throw err;
          if (err instanceof LocalPortUpstreamError) throw err;
          if (yielded) throw err;
          warn(err);
          yield* opts.direct().stream(req);
        }
      })();
    },
    async complete(req) {
      try {
        return await opts.local.complete(req);
      } catch (err) {
        if (err instanceof LocalPortAuthError) throw err;
        if (err instanceof LocalPortUpstreamError) throw err;
        warn(err);
        return opts.direct().complete(req);
      }
    }
  };
}

// src/llm-adapter.ts
var AS_ONE_PROVIDER = "as-one";
var AS_ONE_PROVIDER_NAME = "As One · 合一";
var AS_ONE_IMAGE_TARGET_BYTES = 512 * 1024;
var AS_ONE_REQUEST_IMAGE_BUDGET_BYTES = 6 * 1024 * 1024;
var AsOneLlmError = class extends Error {
  code;
  failure;
  constructor(message, code, extra = {}) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    const failure = { message, code };
    if (typeof extra.status === "number" && Number.isInteger(extra.status) && extra.status >= 100 && extra.status <= 599) {
      failure.status = extra.status;
    }
    if (typeof extra.providerRetryAfterMs === "number" && Number.isFinite(extra.providerRetryAfterMs) && extra.providerRetryAfterMs > 0) {
      failure.providerRetryAfterMs = extra.providerRetryAfterMs;
    }
    if (typeof extra.requestId === "string" && extra.requestId.length > 0) {
      failure.requestId = extra.requestId;
    }
    if (typeof extra.offloadImages === "number" && Number.isSafeInteger(extra.offloadImages) && extra.offloadImages > 0) {
      failure.offloadImages = extra.offloadImages;
    }
    this.failure = Object.freeze(failure);
  }
};
var KIND_TO_CODE = {
  rate_limit: "RATE_LIMIT",
  auth: "AUTH",
  auth_challenge: "AUTH",
  bad_request: "INVALID_REQUEST",
  timeout: "TIMEOUT",
  connection: "TRANSPORT",
  upstream: "SERVER",
  already_streaming: "INVALID_REQUEST"
};
var CAPACITY_CODE = "CAPACITY";
function capacityFailureOf(err) {
  const detail = err.body?.detail;
  if (typeof detail !== "object" || detail === null) return void 0;
  const inner = detail.error;
  if (typeof inner !== "object" || inner === null) return void 0;
  if (inner.type !== "capacity") return void 0;
  const message = inner.message;
  return {
    message: typeof message === "string" && message.length > 0 ? message : BUSY_DETAIL,
    status: err.status
  };
}
function toLlmError(err, fallbackMessage) {
  if (err instanceof AsOneLlmError) return err;
  if (err instanceof GatewayHttpError) {
    const capacity = capacityFailureOf(err);
    if (capacity !== void 0) {
      return new AsOneLlmError(capacity.message, CAPACITY_CODE, { status: capacity.status });
    }
    if (err.status === 413) {
      const detail = err.body?.detail;
      const message2 = typeof detail === "string" && detail.length > 0 ? detail : err.message;
      return new AsOneLlmError(message2, "CONTEXT_WINDOW_EXCEEDED", { status: 413 });
    }
  }
  if (err instanceof UpstreamError) {
    const code = KIND_TO_CODE[err.kind] ?? "SERVER";
    const status = typeof err.statusCode === "number" ? err.statusCode : typeof err.httpStatus === "number" ? err.httpStatus : void 0;
    const message2 = err.raw?.text?.trim() || err.detail || err.kind;
    const failureCode = status === 413 ? "CONTEXT_WINDOW_EXCEEDED" : code;
    return new AsOneLlmError(message2, failureCode, {
      status,
      requestId: requestIdFromUpstream(err),
      providerRetryAfterMs: typeof err.retryAfter === "number" ? Math.round(err.retryAfter * 1e3) : void 0
    });
  }
  const message = err instanceof Error && err.message ? err.message : fallbackMessage;
  return new AsOneLlmError(message, "SERVER");
}
function positiveInt(v) {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : void 0;
}
var EFFORT_LABELS = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  max: "Max"
};
var UNKNOWN_CONTEXT_WINDOW = 128e3;
function fallbackContextWindow(maxOutputTokens) {
  return Math.max(UNKNOWN_CONTEXT_WINDOW, (maxOutputTokens ?? 0) * 2);
}
function modelInfoOf(entry, provider = AS_ONE_PROVIDER, bridgeEnabled = false) {
  const info = {
    provider,
    id: entry.id,
    // 选择器上显示的就是这个字段(宿主 buildModelCatalog 取 model.name)。
    // 优先用清单算好的 `display_name` —— 它是**整张表**去重后的名字;裸 `name`
    // 单独看没问题,摆在一起会和逻辑模型撞车(用户 m44638)。
    name: entry.display_name ?? entry.name ?? entry.id,
    description: entry.litenexus_kind === "logical" ? `逻辑模型 · 由 ${entry.owned_by} 调度` : `真实模型 · ${entry.owned_by}`,
    // 输入模态的声明口径(用户 2026-11-29 定案):
    //
    // **图像桥开启时**(配了 `route.vision`)→ 一律声明 `["text","image"]`。
    //   这里声明的是「这个路由**接受**图片附件」,不是「上游模型自己看得见图」。
    //   宿主按 `inputModalities` 决定要不要把图片交给模型:不声明 image 时它会
    //   把整块图**替换成** `[image omitted because this model accepts text only;
    //   …]`(`projectImagesForTextModel`),`read_image` 工具更是直接拒绝 ——
    //   于是图像桥**永远收不到图**,这条能力被客户端那一行声明直接掐死。
    //   桥接正是为「看不见图的模型」准备的:图要先到网关,再由网关逐张转文字证据。
    //
    // **图像桥关闭时** → 只有 `supports_vision === true` 的模型声明 image。
    //   此时图不会被网关转换,文本模型声明 image 只会收到一张它看不见的图,
    //   报「模型读不了图」。出问题的正是少数非视觉模型(大部分模型都支持图像,
    //   所以之前没暴露)—— 与其让它们空收图,不如声明 text,让宿主把图替换成
    //   占位文本,模型至少知道「这里原本有一张图」。
    //
    // 两条路的分工不变:链上有 `supportsVision` 端点 → 透传原生读;没有 → 桥接。
    // `supports_vision` 基本准确,所以桥关着时按它声明。
    inputModalities: bridgeEnabled || entry.supports_vision === true ? ["text", "image"] : ["text"],
    systemPromptUpdate: "in-history",
    toolUpdate: "in-history"
  };
  const out = positiveInt(entry.max_output_tokens);
  const ctx = positiveInt(entry.max_input_tokens) ?? fallbackContextWindow(out);
  info.context = { contextWindow: ctx };
  if (out !== void 0) info.defaultMaxTokens = out;
  const efforts = Array.isArray(entry.reasoning_efforts) ? entry.reasoning_efforts : [];
  if (efforts.length > 0) {
    const list = efforts.filter((e) => typeof e === "string" && e.length > 0).map((id) => ({ id, name: EFFORT_LABELS[id] ?? id }));
    if (entry.reasoning_allows_off === true) list.push({ id: "off", name: EFFORT_LABELS.off });
    if (list.length > 0) info.reasoning = { efforts: list };
  }
  return info;
}
function blockText(block) {
  if (block.type === "text" || block.type === "reasoning") {
    const t = block.text;
    return typeof t === "string" ? t : "";
  }
  return "";
}
function messageText(message) {
  return (message.content ?? []).filter((b) => b.type === "text").map(blockText).filter((s) => s.length > 0).join("\n");
}
function imageUrlOf(block) {
  const b = block;
  const str = (v) => typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  const direct = str(b["url"]) ?? str(b["src"]) ?? str(b["data_url"]) ?? str(b["image_url"]);
  if (direct !== null) {
    if (direct.startsWith("data:") || /^https?:\/\//i.test(direct)) return direct;
  }
  for (const key of ["image_url", "source", "image"]) {
    const obj = b[key];
    if (typeof obj !== "object" || obj === null) continue;
    const inner = obj;
    const found = str(inner["url"]) ?? str(inner["data_url"]) ?? str(inner["data"]);
    if (found !== null) {
      if (found.startsWith("data:") || /^https?:\/\//i.test(found)) return found;
      return `data:image/png;base64,${found}`;
    }
  }
  const raw = str(b["data"]);
  if (raw !== null) {
    if (raw.startsWith("data:") || /^https?:\/\//i.test(raw)) return raw;
    return `data:image/png;base64,${raw}`;
  }
  const att = b["attachment"];
  if (typeof att === "object" && att !== null) {
    const inner = att;
    const found = str(inner["url"]) ?? str(inner["data_url"]) ?? str(inner["dataUrl"]) ?? str(inner["data"]);
    if (found !== null) {
      if (found.startsWith("data:") || /^https?:\/\//i.test(found)) return found;
      if (found.length >= 64) return `data:image/png;base64,${found}`;
    }
  }
  return null;
}
async function attachmentImageUrl(block, attachments, targetOf, cache, signal) {
  const ref = block.attachment;
  if (ref === void 0 || typeof ref.attachmentId !== "string" || ref.attachmentId === "") {
    const shape = Object.entries(block).map(([k, v]) => {
      if (k === "attachment" && typeof v === "object" && v !== null) {
        const keys = Object.keys(v).join("|");
        return `attachment{${keys}}`;
      }
      return `${k}:${v === null ? "null" : typeof v}`;
    }).join(", ");
    console.warn(`[as-one] 图片块形状不认识(既无 url 也无 attachmentId):{${shape}}`);
    return null;
  }
  const hit = cache.get(ref.attachmentId);
  if (hit !== void 0) return hit;
  try {
    const full = {
      attachmentId: ref.attachmentId,
      mediaType: typeof ref.mediaType === "string" && ref.mediaType !== "" ? ref.mediaType : "image/png",
      bytes: typeof ref.bytes === "number" && ref.bytes > 0 ? ref.bytes : 0,
      width: typeof ref.width === "number" && ref.width > 0 ? ref.width : 0,
      height: typeof ref.height === "number" && ref.height > 0 ? ref.height : 0
    };
    const version = await attachments.readImageRequest(full, targetOf(full), signal);
    const mediaType = typeof version.mediaType === "string" && version.mediaType !== "" ? version.mediaType : full.mediaType;
    const url = `data:${mediaType};base64,${Buffer.from(version.data).toString("base64")}`;
    cache.set(ref.attachmentId, url);
    return url;
  } catch (err) {
    console.warn(
      `[as-one] 图片附件读取失败(attachmentId=${ref.attachmentId.slice(0, 12)}…): ${err instanceof Error ? err.message : String(err)}`
    );
    cache.set(ref.attachmentId, null);
    return null;
  }
}
function imageUnreadableBlock(reason) {
  return {
    type: "text",
    text: `[图片: 附件未能读取(${reason})。这张图本轮不可见。]`
  };
}
function offloadedImageBlock(block) {
  const b = block;
  const att = b["attachment"] ?? b["image"] ?? {};
  const id = typeof att["attachmentId"] === "string" ? att["attachmentId"] : "unknown";
  const mediaType = typeof att["mediaType"] === "string" ? att["mediaType"] : "unknown";
  const bytes = typeof att["bytes"] === "number" ? att["bytes"] : "unknown";
  const width = typeof att["width"] === "number" ? att["width"] : "unknown";
  const height = typeof att["height"] === "number" ? att["height"] : "unknown";
  const name = typeof att["name"] === "string" && att["name"] !== "" ? ` name=${att["name"]}` : "";
  return {
    type: "text",
    text: `[image omitted to fit request image limits; attachmentId=${id}${name} mediaType=${mediaType} width=${width} height=${height} bytes=${bytes}. 原图仍在会话附件里，可让用户重发或按 attachmentId 找回。]`
  };
}
async function resolveImagesInMessages(messages, attachments, targetOf, signal) {
  const anyImage = messages.some((m) => (m.content ?? []).some((b) => b.type === "image"));
  if (!anyImage) return messages;
  const cache = /* @__PURE__ */ new Map();
  const out = [];
  for (const message of messages) {
    const blocks = message.content ?? [];
    if (!blocks.some((b) => b.type === "image")) {
      out.push(message);
      continue;
    }
    const next = [];
    for (const block of blocks) {
      if (block.type !== "image") {
        next.push(block);
        continue;
      }
      if (block.offloaded === true) {
        next.push(offloadedImageBlock(block));
        continue;
      }
      if (imageUrlOf(block) !== null) {
        next.push(block);
        continue;
      }
      if (attachments === void 0) {
        next.push(imageUnreadableBlock("当前宿主没有附件服务"));
        console.warn("[as-one] 图片附件未解析:宿主没有 attachments 服务(resolveAttachments 返回 undefined)");
        continue;
      }
      const url = await attachmentImageUrl(block, attachments, targetOf, cache, signal);
      if (url === null) {
        next.push(imageUnreadableBlock("附件读取失败"));
        continue;
      }
      next.push({ ...block, url });
    }
    out.push({ ...message, content: next });
  }
  return out;
}
function requestImageOffloadFailure(messages, budgetBytes = AS_ONE_REQUEST_IMAGE_BUDGET_BYTES) {
  if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) return void 0;
  const sizes = [];
  for (const message of messages ?? []) {
    if (message.role === "assistant") continue;
    for (const block of message.content ?? []) {
      if (block.type !== "image") continue;
      if (block.offloaded === true) continue;
      const url = imageUrlOf(block);
      if (url === null) continue;
      sizes.push(url.startsWith("data:") ? url.length : 0);
    }
  }
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  if (totalBytes <= budgetBytes) return void 0;
  let remaining = totalBytes;
  let offloadImages = 0;
  for (const size of sizes) {
    if (remaining <= budgetBytes) break;
    remaining -= size;
    offloadImages += 1;
  }
  return { offloadImages: Math.max(1, offloadImages), totalBytes, budgetBytes };
}
function userContentOf(message) {
  const parts = [];
  for (const block of message.content ?? []) {
    if (block.type === "text") {
      const text = blockText(block);
      if (text !== "") parts.push({ type: "text", text });
      continue;
    }
    const url = imageUrlOf(block);
    if (url !== null) parts.push({ type: "image_url", image_url: { url } });
  }
  const hasImage = parts.some((p) => p.type === "image_url");
  if (!hasImage) {
    const text = messageText(message);
    return text;
  }
  return parts;
}
function toChatMessages(options) {
  const systemParts = [];
  if (typeof options.system === "string" && options.system.trim()) systemParts.push(options.system);
  const messages = [];
  for (const message of options.messages ?? []) {
    switch (message.role) {
      case "system":
      case "developer": {
        const text = messageText(message);
        if (text) systemParts.push(text);
        break;
      }
      case "assistant": {
        const text = messageText(message);
        const reasoning = (message.content ?? []).filter((b) => b.type === "reasoning").map((b) => blockText(b)).join("");
        const toolCalls = (message.content ?? []).filter((b) => b.type === "tool-call").map((b) => ({
          id: String(b.id ?? ""),
          type: "function",
          function: {
            name: String(b.name ?? ""),
            arguments: String(b.arguments ?? "")
          }
        })).filter((tc) => tc.id !== "" || tc.function.name !== "");
        messages.push({
          role: "assistant",
          // 只有 tool_calls 没有正文时给空串:`ChatMessageContent` 不收 null,
          // 而上游对 `content: ""` + `tool_calls` 的接受度比 null 更好。
          content: text,
          ...reasoning ? { reasoning_content: reasoning } : {},
          ...toolCalls.length > 0 ? { tool_calls: toolCalls } : {}
        });
        break;
      }
      case "tool": {
        const parts = [];
        const toolText = messageText(message);
        if (toolText !== "") parts.push({ type: "text", text: toolText });
        for (const block of message.content ?? []) {
          if (block.type !== "image") continue;
          const url = imageUrlOf(block);
          if (url !== null) parts.push({ type: "image_url", image_url: { url } });
        }
        messages.push({
          role: "tool",
          // 无图时保持纯字符串(历史消息的最小形状不变)。
          content: parts.some((p) => p.type === "image_url") ? parts : toolText,
          tool_call_id: message.toolCallId ?? ""
        });
        break;
      }
      default: {
        messages.push({ role: "user", content: userContentOf(message) });
      }
    }
  }
  if (systemParts.length > 0) messages.unshift({ role: "system", content: systemParts.join("\n\n") });
  return messages;
}
function toWireBlocks(options) {
  const messages = [];
  for (const message of options.messages ?? []) {
    const content = [];
    if (message.role === "tool") {
      const text = messageText(message);
      if (text !== "") content.push({ type: "text", text });
      for (const block of message.content ?? []) {
        if (block.type !== "image") continue;
        const url = imageUrlOf(block);
        if (url !== null) content.push({ type: "image", url });
      }
      messages.push({
        role: "tool",
        content,
        ...message.toolCallId !== void 0 && message.toolCallId !== "" ? { toolCallId: message.toolCallId } : {}
      });
      continue;
    }
    for (const block of message.content ?? []) {
      if (block.type === "text" || block.type === "reasoning") {
        const text = blockText(block);
        if (text !== "") content.push({ type: block.type, text });
      } else if (block.type === "image") {
        const url = imageUrlOf(block);
        if (url !== null) content.push({ type: "image", url });
      } else if (block.type === "tool-call") {
        const call = block;
        content.push({
          type: "tool-call",
          id: String(call.id ?? ""),
          name: String(call.name ?? ""),
          arguments: String(call.arguments ?? "")
        });
      }
    }
    messages.push({ role: message.role, content });
  }
  const tools = (options.tools ?? []).filter((t) => typeof t?.name === "string" && t.name.length > 0).map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  return {
    ...typeof options.system === "string" && options.system.trim() !== "" ? { system: options.system } : {},
    messages,
    ...tools.length > 0 ? { tools } : {}
  };
}
function toChatTools(options) {
  const tools = options.tools;
  if (!Array.isArray(tools) || tools.length === 0) return void 0;
  return tools.filter((t) => typeof t?.name === "string" && t.name.length > 0).map((t) => ({
    type: "function",
    function: { name: t.name, description: t.description, parameters: t.parameters }
  }));
}
async function toUpstreamRequestFromOptionsAsync(options, compress) {
  const request = toUpstreamRequestFromOptions(options);
  if (compress?.channel === void 0) return request;
  try {
    await compressRequestImages(request, {
      channel: compress.channel,
      logger: compress.logger,
      codec: compress.codec,
      maxDim: compress.maxDim,
      maxTotalBytes: compress.maxTotalBytes
    });
  } catch {
  }
  return request;
}
function toUpstreamRequestFromOptions(options) {
  const maxTokens = positiveInt(options.maxTokens);
  return {
    model: options.model,
    messages: toChatMessages(options),
    // 块投影：Messages 线族据此「blocks → messages」一次落地（chat 族不读它）。
    blocks: toWireBlocks(options),
    stream: true,
    temperature: options.temperature,
    max_tokens: maxTokens,
    maxTokensClient: maxTokens,
    stop: Array.isArray(options.stop) && options.stop.length > 0 ? options.stop : void 0,
    tools: toChatTools(options),
    ...options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {},
    // 会话亲和:宿主每个会话给一个 sessionId,与 /v1 路由侧的 session_id 同义。
    prompt_cache_key: options.sessionId,
    extra: { session_id: options.sessionId },
    clientSignal: options.signal
  };
}
function usageFromOpenAI(usage) {
  const num = (v) => typeof v === "number" && Number.isFinite(v) ? v : 0;
  const details = usage.prompt_tokens_details ?? {};
  const completionDetails = usage.completion_tokens_details ?? {};
  const promptTokens = num(usage.prompt_tokens);
  const outputTokens = num(usage.completion_tokens);
  const explicitRead = typeof usage.cache_read_input_tokens === "number" ? num(usage.cache_read_input_tokens) : void 0;
  const explicitWrite = typeof usage.cache_creation_input_tokens === "number" ? num(usage.cache_creation_input_tokens) : void 0;
  const cacheReadTokens = explicitRead ?? num(details.cached_tokens);
  const cacheWriteTokens = explicitWrite ?? 0;
  const inputTokens = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
  const out = {
    inputTokens,
    outputTokens,
    totalTokens: num(usage.total_tokens) || promptTokens + outputTokens
  };
  if (cacheReadTokens > 0) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens > 0) out.cacheWriteTokens = cacheWriteTokens;
  const reasoningTokens = num(completionDetails.reasoning_tokens);
  if (reasoningTokens > 0) out.reasoningTokens = reasoningTokens;
  return out;
}
function finishKindOf(reason) {
  if (reason === "length") return "max-tokens";
  if (reason === "tool_calls" || reason === "function_call") return "tool-calls";
  return "stop";
}
function abortSignalPromise(signal) {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}
async function* translateStream(source, modelName, signal, redactEnabled = true) {
  const blocks = /* @__PURE__ */ new Map();
  const order = [];
  let usage;
  let finishReason = null;
  let toolSeq = 0;
  const openBlock = function* (key, type) {
    const existing = blocks.get(key);
    if (existing) return;
    const block = { index: order.length, type, text: "" };
    blocks.set(key, block);
    order.push(block);
    yield { type: "block-start", index: block.index, blockType: type };
  };
  const iterator = source[Symbol.asyncIterator]();
  try {
    for (; ; ) {
      const next = signal === void 0 ? iterator.next() : Promise.race([iterator.next(), abortSignalPromise(signal)]);
      const { done, value: chunk } = await next;
      if (done) break;
      const restored = restoreOutChunk(chunk, { enabled: redactEnabled });
      if (restored.usage) usage = usageFromOpenAI(restored.usage);
      const choice = restored.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta ?? {};
      if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
        yield* openBlock("reasoning", "reasoning");
        const block = blocks.get("reasoning");
        block.text += delta.reasoning_content;
        yield { type: "reasoning-delta", index: block.index, text: delta.reasoning_content };
      }
      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield* openBlock("text", "text");
        const block = blocks.get("text");
        block.text += delta.content;
        yield { type: "text-delta", index: block.index, text: delta.content };
      }
      for (const call of delta.tool_calls ?? []) {
        const slot = typeof call.index === "number" ? call.index : toolSeq++;
        const key = `tool:${slot}`;
        let block = blocks.get(key);
        if (!block) {
          yield* openBlock(key, "tool-call");
          block = blocks.get(key);
        }
        const id = call.id ?? "";
        const name = call.function?.name ?? "";
        const args = call.function?.arguments ?? "";
        if (id) block.toolCallId = id;
        if (name) block.toolName = name;
        block.text += args;
        yield {
          type: "tool-call-delta",
          index: block.index,
          id: block.toolCallId ?? `call-${block.index}`,
          ...block.toolName ? { name: block.toolName } : {},
          argumentsDelta: args
        };
      }
    }
  } catch (err) {
    for (const block of order) yield blockEndOf(block);
    throw toLlmError(err, `As One 上游流中断(${modelName})`);
  }
  for (const block of order) yield blockEndOf(block);
  const kind = finishKindOf(finishReason);
  if (order.length === 0) {
    throw new AsOneLlmError(`As One 未返回任何内容(${modelName})`, "EMPTY_RESPONSE");
  }
  if (usage) yield { type: "usage", usage };
  yield { type: "finish", reason: { kind } };
}
function blockEndOf(block) {
  const content = block.type === "tool-call" ? {
    type: "tool-call",
    id: block.toolCallId ?? `call-${block.index}`,
    name: block.toolName ?? "",
    arguments: block.text
  } : { type: block.type, text: block.text };
  return { type: "block-end", index: block.index, block: content };
}
var COMPACT_BUDGET_RATIO = 0.5;
var COMPACT_BUDGET_MIN = 16e3;
var COMPACT_BUDGET_MAX = 16e4;
var COMPACT_BUDGET_FALLBACK = 48e3;
var COMPACT_CONCURRENCY = 3;
var COMPACT_CONCURRENCY_MAX = 6;
var COMPACT_MERGE_TOKENS = 4096;
var COMPACT_CHUNK_PROMPT = "把下列会话片段压缩成简洁要点。只输出要点本身:保留精确文件路径、命令、错误原文、标识符、数值与提交号;不要输出你的分析过程、推理或自言自语,不要复述工具输出原文或逐行代码,不要重复同一句话,不要输出额外解释。输出语言与会话主体保持一致(中文会话用中文),专有名词、路径、命令、错误原文一律不翻译;用户明确否定、暂缓或要求人工确认的事项必须逐字保留,并标明是「禁止/暂缓」而非「待办」(这决定下一轮不能做什么)。\n\n";
function compactInputBudget(windowTokens) {
  if (!(typeof windowTokens === "number") || !Number.isFinite(windowTokens) || windowTokens <= 0) {
    return COMPACT_BUDGET_FALLBACK;
  }
  return Math.max(
    COMPACT_BUDGET_MIN,
    Math.min(COMPACT_BUDGET_MAX, Math.floor(windowTokens * COMPACT_BUDGET_RATIO))
  );
}
async function eachLimit(items, limit, run) {
  const width = Math.max(1, Math.min(Math.trunc(limit) || 1, items.length));
  let cursor = 0;
  const worker = async () => {
    for (; ; ) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await run(items[index], index);
    }
  };
  await Promise.all(Array.from({ length: width }, () => worker()));
}
var sleepMs = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
function splitLinesInHalf(lines) {
  if (lines.length >= 2) {
    const mid2 = Math.ceil(lines.length / 2);
    return [lines.slice(0, mid2), lines.slice(mid2)];
  }
  const line = lines[0] ?? "";
  if (line.length < 512) return null;
  const mid = Math.floor(line.length / 2);
  return [[line.slice(0, mid)], [line.slice(mid)]];
}
function abortedNow(signal) {
  return signal?.aborted === true;
}
function imageCompressArgsOf(channel) {
  if (channel !== "codearts") return {};
  return {
    channel,
    logger: console,
    ...imageCompressDefaults()
  };
}
var AsOneLlmAdapter = class {
  constructor(rt, opts = {}) {
    this.rt = rt;
    this.provider = opts.provider ?? AS_ONE_PROVIDER;
    this.providerName = opts.providerName ?? AS_ONE_PROVIDER_NAME;
    this.resolveAttachments = opts.resolveAttachments;
    this.reroutes = opts.reroutes ?? (() => ({}));
    this.warmup = opts.warmup;
    this.localPortForward = opts.localPortForward !== false;
  }
  rt;
  provider;
  providerName;
  resolveAttachments;
  reroutes;
  warmup;
  localPortForward;
  /**
   * 模型 → 渠道名（供图片压缩的「只压 CodeArts」判定）。
   *
   * ModelEntry 对真实模型的 `owned_by` 就是 provider 名（见 panel/modelcatalog.ts
   * 的 `owned_by: provider`）；逻辑模型的 `owned_by` 是 "as-one"，不含渠道信息，
   * 此时回落 adapter 自己的 provider（as-one）—— 逻辑模型的实际落点是运行时
   * 选路的结果，压缩按渠道判定无法确定，故不做特殊处理。
   */
  channelOf(model) {
    try {
      const entry = this.rt.resolveModelEntry?.(model);
      const owner = typeof entry?.owned_by === "string" ? entry.owned_by.trim() : "";
      return owner !== "" && owner !== "as-one" ? owner : this.provider;
    } catch {
      return this.provider;
    }
  }
  /**
   * 出站图片压缩的注入参数（渠道不是 codearts → `{}` = 不压缩）。
   * 具体透传口径见 {@link imageCompressArgsOf}。
   */
  imageCompressArgs(model) {
    return imageCompressArgsOf(this.channelOf(model));
  }
  /**
   * 等一次额度预热（启动后首个请求先刷新到期时间，再 `resolveUpstream`）。
   *
   * ⚠️ **位置关键**：必须在 `rt.resolveUpstream()` 之前 —— 那一步内部就是
   * `scheduler.chain()`，due-first 的到期排序就在那一刻算。晚一步就等于
   * 「用空快照排完再刷」。
   *
   * 门自己吞掉「刷新失败」并放行（预热是优化，不是可用性前提）；这里只兜住
   * 门实现被替换成会抛的版本，避免把一次预热异常升级成「模型不可用」。
   */
  async awaitWarmup() {
    if (this.warmup === void 0) return;
    try {
      await this.warmup.wait();
    } catch (err) {
      console.warn("[as-one] 额度预热等待失败，已放行请求", err);
    }
  }
  /**
   * 图像桥是否开启 —— 只读**重路由设置的 `vision`**,不额外存一份开关。
   *
   * `modelInfoOf` 的输入模态声明要据此分叉(用户 2026-11-29 定案):
   * 桥开着时一律声明 image(图要先进网关再桥接);桥关着时只对
   * `supports_vision` 为真的模型声明 image。
   *
   * 为什么现读而不是构造时固定:面板保存 `route.vision` 后要**下一个请求**就生效,
   * 与 `reroute.ts` 的「现读」口径一致。
   */
  bridgeEnabled() {
    return this.reroutes().vision !== void 0;
  }
  /** `id` 必须**逐字**等于注册时的 provider,否则宿主判 `INVALID_ADAPTER`。 */
  providerInfo(provider) {
    return { id: provider, name: this.providerName };
  }
  /** 退避策略交给宿主默认(`{mode:"normal", maxRetries:5, …}`)。 */
  providerRetryPolicy() {
    return void 0;
  }
  /**
   * 本路由的**图片计价**声明 —— 宿主 token meter 每次测量都同步调它。
   *
   * ⚠️ **这个方法不写就整条链路崩**:宿主调用处是
   * `this.adapters.get(provider)?.adapter.imageRequestPricing(provider, model)`,
   * 可选链只护前面的 `get()`;方法本身不存在时抛的是
   * `TypeError: ... imageRequestPricing is not a function`,而且发生在**计量
   * 阶段** —— 用户看到的是"请求发不出去",日志里却在 llm runtime 深处。
   * 宿主基类 `LlmAdapter` 给了默认实现(`return undefined`),但本 adapter 是
   * 普通类、不继承宿主基类(宿主只有 .js 没有 .d.ts),默认实现落不到这里。
   *
   * 为什么返回 `undefined` 而不是一套单价:As One 的上游计费口径各不相同
   * (按次 / 按图块 / 按 token),拿不出一份对所有渠道都成立的视觉 token 换算;
   * 声明一个假单价会让宿主算出一个理直气壮的错数,比"不声明、由计量方回落
   * 中性估算"更糟。
   */
  imageRequestPricing(_provider, _model) {
    return void 0;
  }
  /**
   * 本路由发出去的图片尺寸/字节目标。
   *
   * 2026-12-25 用户定案「坐标按截图像素算，分辨率不可变」:**绝不降分辨率** ——
   * width/height 原样返回,maxImageBytes = 原图字节(硬上限不超过原图,避免宿主为
   * 凑字节而降分辨率),imageTargetBytes = min(原图字节, 512KiB) 软字节目标
   * (DSH 契约 "exceeding only this target does not reduce resolution")。
   *
   * ⚠️ 2026-12-14 修 DSH 0.3.0-rc.2 兼容(用户报「图片读不了」):宿主的
   * `attachments.readImageRequest(ref, target)` 内部读的是 `target.maxImageBytes`
   * 与 `target.imageTargetBytes`,而旧实现只填了 `maxBytes` ⇒ 两个字段都是
   * `undefined` ⇒ 宿主派生图片时抛错 ⇒ 图片块被换成占位文本「附件未能读取」。
   * 必须显式存在(`ctx.llm.imageRequestTarget()` 对 `undefined` 抛 is not a function),
   * `maxBytes` 保留给仍在读旧字段的旧宿主(与原图字节一致)。
   */
  imageRequestTarget(_provider, _model, image) {
    return {
      width: image.width,
      height: image.height,
      maxImageBytes: image.bytes,
      imageTargetBytes: Math.min(image.bytes, AS_ONE_IMAGE_TARGET_BYTES),
      maxBytes: image.bytes
    };
  }
  async listModels() {
    const entries = await this.rt.listModels();
    const bridge = this.bridgeEnabled();
    return entries.map((entry) => {
      const info = modelInfoOf(entry, this.provider, bridge);
      return {
        provider: this.provider,
        id: info.id,
        name: info.name,
        description: info.description,
        inputModalities: info.inputModalities
      };
    });
  }
  async resolveModel(provider, model) {
    const entry = this.rt.resolveModelEntry(model);
    if (!entry) {
      throw new AsOneLlmError(`As One 没有这个模型:${model}`, "INVALID_REQUEST", { status: 404 });
    }
    return modelInfoOf(entry, provider || this.provider, this.bridgeEnabled());
  }
  async prepareCall(provider, model, signal) {
    const resolved = await this.resolveModel(provider, model);
    if (signal?.aborted) throw abortError();
    return {
      model: resolved,
      stream: (options) => this.stream(options)
    };
  }
  /**
   * 重路由的辅助请求不读图片像素,只留**可寻址**占位(块数不变)。
   *
   * 为什么不是"删掉图块":删块会缩短块序列,同一条历史在不同轮次产出不同
   * 字节;而占位文本只由附件 id / 文件名决定,同图恒同字节。位置信息也保住了
   * —— 模型仍然知道"这里原本有一张图"。
   */
  placeholderImages(messages) {
    return messages.map((message) => ({
      ...message,
      content: (message.content ?? []).map((block) => {
        if (block.type !== "image") return block;
        const att = block.attachment;
        const ref = att?.attachmentId ?? att?.name ?? "unknown";
        return { type: "text", text: `[image: ${ref}]` };
      })
    }));
  }
  /**
    * 分块摘要 →（必要时）单级归并 → 合成宿主认得的块流(只借用压缩算法)。
    *
    * 2026-11-14 提速重做,五件事:
    * 1. **块预算按目标模型窗口算**(`compactInputBudget`),不再写死 24k;
    * 2. **块并行**(`COMPACT_CONCURRENCY` 路),每块独立会话号,免得同一条亲和
    *    pin 把并发挤成串行(`concurrency=1` 的端点会直接 `all_busy`);
  * 3. **片段必由模型整理归并**(`needsMerge`,2026-11-15 用户定案):压出多个
  *    片段就再让模型重读全部片段、按主题重组去噪,交出一份连贯检查点;
  *    生成退化的长重复行先用 `cleanDigest` 确定性压掉,拼块只作为归并失败
  *    时的降级。归并输出预算按摘要总预算现算,避免小区域写出超长摘要;
    * 4. **单块失败不拖垮整次**:重试一次(限流退避),仍失败就跳过 —— 只要还有
    *    一块成功,就还能交出一份能用的检查点;
    * 5. **会话模型兜底**(`fallbackModel`,2026-11-14 用户定案):压缩车道重试
    *    无门时,块最后落到会话正在用的模型上再试一次 —— 换档前后的真实模型
    *    都在会话逻辑模型的池子里,回落逻辑模型即全覆盖;窗口由会话模型自己的
    *    真实成员把关(块体量照传 `minInputTokens`,装不下的成员路由不选)。
    */
  async *compactStream(upstream, request, model, fallbackModel) {
    const started = Date.now();
    const windows = await this.windowsOf(model);
    const budget = compactInputBudget(windows.max ?? windows.min);
    const plan = planCompactChunks(request.messages, { inputBudgetTokens: budget });
    const baseSession = String(request.extra?.session_id ?? request.prompt_cache_key ?? "anon");
    const width = plan.chunks.length >= 12 ? COMPACT_CONCURRENCY_MAX : COMPACT_CONCURRENCY;
    const concurrency = Math.max(1, Math.min(width, plan.chunks.length));
    const digests = new Array(plan.chunks.length).fill("");
    let failed = 0;
    let fallbackUses = 0;
    let slotSeq = 0;
    const runChunk = async (lines, capTokens, depth, constrain) => {
      const slot = slotSeq;
      slotSeq += 1;
      const promptChars = COMPACT_CHUNK_PROMPT.length + lines.join("\n").length;
      let constrainThis = constrain;
      let fallbackTried = false;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const body = {
          ...request,
          stream: false,
          messages: [{ role: "user", content: COMPACT_CHUNK_PROMPT + lines.join("\n") }],
          max_tokens: Math.max(48, Math.floor(capTokens / (depth + 1))),
          tools: void 0,
          // 选路门槛:这块报文体量多少,就只让装得下它的真实模型参与。
          // 按「字符数 / 3」高估一点(中文 1 token ≈ 1 字),宁可多排除一台。
          minInputTokens: constrainThis ? Math.max(1024, Math.ceil(promptChars / 3)) : void 0,
          // 每块一条独立的亲和键:同一条键会把并发请求排到同一个凭据上,
          // 那个凭据 `concurrency=1` 时后续请求直接 `all_busy`。
          prompt_cache_key: `${baseSession}#${slot}`,
          extra: { ...request.extra ?? {}, session_id: `${baseSession}#${slot}` }
        };
        if (abortedNow(request.clientSignal)) return "";
        try {
          const result = await upstream.complete(body);
          const text = result.choices?.[0]?.message?.content;
          return typeof text === "string" ? text : "";
        } catch (err) {
          if (abortedNow(request.clientSignal)) return "";
          const kind = err instanceof UpstreamError ? err.kind : "server";
          if (kind === "rate_limit" && attempt < 3) {
            await sleepMs(attempt === 1 ? 2e3 : 5e3);
            continue;
          }
          if (attempt === 1) {
            await sleepMs(300);
            constrainThis = false;
            continue;
          }
          if (!fallbackTried) {
            fallbackTried = true;
            const rescued = await this.completeOnFallback(
              fallbackModel,
              body,
              Math.max(1024, Math.ceil(promptChars / 3))
            );
            if (rescued !== void 0) {
              fallbackUses += 1;
              return rescued;
            }
          }
          const worthSplitting = kind === "bad_request";
          if (!worthSplitting || depth >= 2) {
            failed += 1;
            console.warn(
              `[as-one] compact 分块失败(重试后放弃,这块内容不在摘要里):${err instanceof Error ? err.message : String(err)}`
            );
            return "";
          }
          const halves = splitLinesInHalf(lines);
          if (halves === null) {
            failed += 1;
            console.warn(
              `[as-one] compact 分块失败(单行且无法再切,跳过):${err instanceof Error ? err.message : String(err)}`
            );
            return "";
          }
          const halfCap = Math.max(48, Math.floor(capTokens / 2));
          const [a, b] = await Promise.all([
            runChunk(halves[0], halfCap, depth + 1, true),
            runChunk(halves[1], halfCap, depth + 1, true)
          ]);
          return [a, b].filter((part) => part.trim() !== "").join("\n\n");
        }
      }
      return "";
    };
    await eachLimit(plan.chunks, concurrency, async (chunk, index) => {
      digests[index] = await runChunk(chunk.lines, chunk.capTokens, 0, true);
    });
    const rawKept = digests.filter((d) => d.trim() !== "");
    let removedChars = 0;
    const kept = rawKept.map((d) => {
      const cleaned = cleanDigest(d);
      removedChars += cleaned.removedChars;
      return cleaned.text;
    }).filter((d) => d.trim() !== "");
    const rawChars = rawKept.reduce((a, d) => a + d.length, 0) || 1;
    const degenerate = removedChars > rawChars * 0.2;
    let summary = joinDigests(kept);
    let merged = false;
    let mergeNeeded = false;
    if (needsMerge(kept.length, degenerate) && !abortedNow(request.clientSignal)) {
      mergeNeeded = true;
      const digestCapTotal = plan.chunks.reduce((a, c) => a + c.capTokens, 0);
      const mergeOut = Math.max(
        256,
        Math.min(COMPACT_MERGE_TOKENS, Math.floor(digestCapTotal * 0.9))
      );
      const mergePrompt = buildMergePrompt(kept);
      try {
        const result = await upstream.complete({
          ...request,
          stream: false,
          messages: [{ role: "user", content: mergePrompt }],
          max_tokens: mergeOut,
          tools: void 0,
          // 归并也按真实模型窗口选路:装不下整理后全部片段的成员不参与。
          minInputTokens: Math.max(1024, Math.ceil(mergePrompt.length / 3)),
          prompt_cache_key: `${baseSession}#merge`,
          extra: { ...request.extra ?? {}, session_id: `${baseSession}#merge` }
        });
        const text = result.choices?.[0]?.message?.content;
        if (typeof text === "string" && text.trim() && text.length < kept.join("\n").length * 1.2) {
          summary = text;
          merged = true;
        }
      } catch (err) {
        console.warn(
          `[as-one] compact 归并失败,改用分块拼接:${err instanceof Error ? err.message : String(err)}`
        );
      }
    }
    if (!summary.trim()) throw new AsOneLlmError("compact 摘要为空", "SERVER");
    console.info(
      `[as-one] compact model=${model} 窗口=${windows.min ?? "?"}/${windows.max ?? "?"} 预算=${budget} 块=${plan.chunks.length}(并发 ${concurrency},失败 ${failed},兜底 ${fallbackUses}) 区域≈${plan.regionTokens}tok 截断=${plan.trimmedChars}字符 去重=${removedChars}字符 归并=${merged ? "是" : mergeNeeded ? "失败降级" : "否"} 耗时=${Date.now() - started}ms`
    );
    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: summary };
    yield { type: "block-end", index: 0, block: { type: "text", text: summary } };
    yield { type: "finish", reason: { kind: "stop" } };
  }
  /**
   * 会话模型兜底:压缩车道救不回来的块,拿到会话正在用的模型上试最后一次。
   *
   * 「按真实模型分配窗口」在这里落地 —— 兜底不是无脑转发:
   * - 会话模型装不下这块(估算体量超过池子里**最大**成员的窗口)→ 直接不试,
   *   省一次注定 400 的往返,交给减半重试;
   * - 装得下 → `minInputTokens` 照传,池子里装不下的真实成员路由不会选,
   *   选中的那台就是「窗口装得下这块的真实模型」。
   *
   * 失败一律返回 `undefined`(调用方继续走减半/放弃),兜底绝不放大故障。
   */
  async completeOnFallback(model, body, minInputTokens) {
    if (model === void 0) return void 0;
    const windows = await this.windowsOf(model);
    if (windows.max !== void 0 && minInputTokens > windows.max) return void 0;
    await this.awaitWarmup();
    const resolved = this.rt.resolveUpstream(model);
    if (!resolved) {
      console.warn(`[as-one] compact 会话模型兜底不可用(库里没有 ${model})`);
      return void 0;
    }
    const fbUpstream = wrapRedactedUpstream(resolved, (key) => this.rt.getSetting?.(key) ?? null, {
      logger: console
    });
    try {
      const result = await fbUpstream.complete({ ...body, model, minInputTokens });
      const text = result.choices?.[0]?.message?.content;
      return typeof text === "string" && text.trim() !== "" ? text : void 0;
    } catch (err) {
      console.warn(
        `[as-one] compact 会话模型兜底失败(${model}):${err instanceof Error ? err.message : String(err)}`
      );
      return void 0;
    }
  }
  /**
   * 目标模型的窗口,两个口径一起给:
   *
   * - `min` —— 逻辑模型**成员里最小**的那个窗口(保证任何一次选路都装得下);
   * - `max` —— **成员里最大**的那个(压缩分块用它切块,再由请求上的
   *   `minInputTokens` 让选路避开装不下的成员)。
   *
   * 真实模型两者同值。两个都拿不到 → `undefined`,预算走保守兜底。
   */
  async windowsOf(model) {
    try {
      const entries = await this.rt.listModels();
      const entry = entries.find((e) => e.id === model);
      if (!entry) return {};
      const min = positiveInt(entry.max_input_tokens);
      const max = positiveInt(entry.max_member_input_tokens) ?? min;
      return { min, max };
    } catch {
      return {};
    }
  }
  /** 唯一的抽象:产出**语法合法**的块流。 */
  async *stream(options) {
    const startedAt = Date.now();
    let recorded = false;
    try {
      yield* this.streamInner(options, () => {
        recorded = true;
      });
    } catch (err) {
      if (!recorded) {
        const failure = err instanceof AsOneLlmError ? err : toLlmError(err, `As One 调用失败(${options.model})`);
        this.record(options, options.model, false, failure, options.signal?.aborted === true, startedAt, void 0, void 0, void 0);
      }
      throw err;
    }
  }
  /** stream 公共包装器保证 warmup/解析/请求构造等前置失败也进入完成日志。 */
  async *streamInner(options, onRecorded) {
    await this.awaitWarmup();
    const target = rerouteModel(this.reroutes(), options.purpose);
    let rerouted = target !== void 0;
    let model = target ?? options.model;
    let upstream = this.rt.resolveUpstream(model);
    if (!upstream && rerouted) {
      console.warn(`[as-one] 重路由目标不可用(${options.purpose}: ${model}),回落 ${options.model}`);
      rerouted = false;
      model = options.model;
      upstream = this.rt.resolveUpstream(model);
    }
    if (!upstream) {
      throw new AsOneLlmError(`As One 未知模型:${model}`, "INVALID_REQUEST", { status: 404 });
    }
    const resolvedMessages = rerouted ? this.placeholderImages(options.messages ?? []) : await resolveImagesInMessages(
      options.messages ?? [],
      this.resolveAttachments?.(),
      (ref) => this.imageRequestTarget(this.provider, model, ref),
      options.signal
    );
    const offload = requestImageOffloadFailure(resolvedMessages);
    if (offload !== void 0) {
      throw new AsOneLlmError(
        `请求图片总量超出预算: ${Math.round(offload.totalBytes / 1024)} KiB > ${Math.round(offload.budgetBytes / 1024)} KiB，需省略最早的 ${offload.offloadImages} 张图片`,
        "IMAGE_OFFLOAD_REQUIRED",
        { offloadImages: offload.offloadImages }
      );
    }
    const sessionId = rerouted ? `${options.sessionId ?? "anon"}:${String(options.purpose)}` : options.sessionId;
    let request = await toUpstreamRequestFromOptionsAsync(
      {
        ...options,
        model,
        messages: resolvedMessages,
        provider: this.provider,
        sessionId,
        tools: rerouted ? void 0 : options.tools
      },
      {
        // 出站图片压缩（用户 2026-12-01 定案）：渠道 = 该模型的真实 provider
        // （ModelEntry.owned_by 对真实模型就是渠道名）；未注入设置口 = 不压。
        ...this.imageCompressArgs(model),
        logger: console
      }
    );
    upstream = wrapRedactedUpstream(upstream, (key) => this.rt.getSetting?.(key) ?? null, {
      logger: console
    });
    const directUpstream = upstream;
    if (this.localPortForward && this.rt.getSetting?.("gateway.dsh_via_port") !== "0") {
      const adapterRt = this.rt;
      const runtimeDb = adapterRt.db ?? adapterRt.runtime?.db;
      const port = runtimeDb ? readGatewayPort(runtimeDb) : DEFAULT_GATEWAY_PORT;
      upstream = withLocalPortFallback({
        local: createLocalPortUpstream({
          port,
          host: "127.0.0.1",
          // 4000 的 requireKey 用同一份 keyProvider 校验；不带 key 会 401。
          getKey: () => this.rt.keyProvider?.getKey?.() ?? null,
          logger: console
        }),
        direct: () => directUpstream,
        logger: console
      });
    }
    if (options.purpose === "compaction") {
      if (rerouted) {
        yield* this.compactStream(
          upstream,
          request,
          model,
          options.model === model ? void 0 : options.model
        );
        return;
      }
      const window = (await this.windowsOf(model)).min;
      if (window !== void 0 && estimateMessagesTokens(request.messages) > window - 1024) {
        console.warn(
          `[as-one] compact 请求装不下目标窗口(窗口 ${window}),改走分块摘要`
        );
        yield* this.compactStream(upstream, request, model);
        return;
      }
    }
    const t0 = Date.now();
    const redactEnabled = readRedactSettings((key) => this.rt.getSetting?.(key) ?? null).enabled;
    let firstChunkMs;
    let seen;
    let ok = false;
    let failure;
    let yieldedAny = false;
    try {
      for (; ; ) {
        try {
          for await (const chunk of translateStream(upstream.stream(request), model, options.signal, redactEnabled)) {
            if (chunk.type !== "usage" && chunk.type !== "finish") yieldedAny = true;
            if (firstChunkMs === void 0 && chunk.type !== "usage" && chunk.type !== "finish") {
              firstChunkMs = Date.now() - t0;
            }
            if (chunk.type === "usage") seen = chunk.usage;
            yield chunk;
          }
          ok = true;
          break;
        } catch (err) {
          const current = err instanceof AsOneLlmError ? err : toLlmError(err, `As One 调用失败(${model})`);
          failure = current;
          throw current;
        }
      }
    } finally {
      const aborted = options.signal?.aborted === true;
      this.record(options, model, ok, failure, aborted, t0, firstChunkMs, seen, request);
      onRecorded();
    }
  }
  /** 统计挂钩失败绝不能影响已经发出的响应。 */
  record(options, model, ok, failure, aborted, t0, firstChunkMs, usage, request) {
    try {
      this.rt.onRequestDone({
        model,
        stream: true,
        ok,
        status: ok ? 200 : aborted ? 0 : failure?.failure.status ?? 500,
        error: ok ? null : failure?.message ?? "调用失败",
        error_kind: ok ? null : aborted ? "connection" : kindOfFailure(failure) ?? "upstream",
        request_id: ok ? null : upstreamRequestId(failure),
        latency_ms: Math.round(Date.now() - t0),
        ttft_ms: firstChunkMs === void 0 ? null : Math.round(firstChunkMs),
        usage: usage ? {
          // ⚠️ 面板/日志的 `prompt_tokens` 是 OpenAI 口径(**含**缓存),
          // 而宿主 usage 的 `inputTokens` 是未缓存量 —— 这里必须加回来,
          // 否则网关自己的统计会把 cached 记成「大于 prompt」。
          prompt_tokens: usage.inputTokens + (usage.cacheReadTokens ?? 0),
          cached_tokens: usage.cacheReadTokens ?? 0,
          completion_tokens: usage.outputTokens
        } : null,
        session_id: typeof request?.extra?.session_id === "string" ? request.extra.session_id : null,
        prompt_cache_key: request?.prompt_cache_key ?? null,
        discarded_fields: null,
        // 双请求归因(2026-12-22):DSH 适配器是进程内路径,不经过 HTTP 入口
        // requestSourceOf,过去 origin/purpose/agent 全落 null;从 options.purpose
        // 与请求来源如实填,purpose 不是 compaction 时保持 null(不猜测)。
        origin: "direct",
        purpose: options.purpose === "compaction" ? "compaction" : null,
        agent: null,
        purpose_source: options.purpose === "compaction" ? "header" : null,
        // DSH 路径的请求日志同样绝不落盘原 key（用户 2026-12-17 定案）。
        request: request === void 0 ? void 0 : redactRequestForLog(
          { model: request.model, messages: request.messages, stream: true },
          (key) => this.rt.getSetting?.(key) ?? null
        )
      });
    } catch {
    }
  }
};
function upstreamRequestId(failure) {
  if (!failure) return null;
  const raw = failure.failure.requestId;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}
function requestIdFromUpstream(err) {
  const text = err.raw?.text;
  if (typeof text !== "string") return void 0;
  try {
    const envelope = JSON.parse(text);
    if (envelope !== null && typeof envelope === "object") {
      const obj = envelope;
      const payloadError = obj.error;
      const nested = payloadError !== null && typeof payloadError === "object" ? payloadError : null;
      const id = obj.request_id ?? obj.requestId ?? nested?.request_id ?? nested?.requestId;
      return typeof id === "string" && id.length > 0 ? id : void 0;
    }
  } catch {
  }
  return void 0;
}
function kindOfFailure(failure) {
  switch (failure?.code) {
    case "RATE_LIMIT":
      return "rate_limit";
    case "AUTH":
      return "auth";
    case "INVALID_REQUEST":
      return "bad_request";
    case "TIMEOUT":
      return "timeout";
    case "TRANSPORT":
      return "connection";
    case "SERVER":
      return "upstream";
    default:
      return null;
  }
}
function abortError() {
  return new AsOneLlmError("调用已取消", "ABORTED");
}

export {
  startGatewayPortServer,
  AS_ONE_PROVIDER,
  AsOneLlmAdapter
};
//# sourceMappingURL=chunk-JIMEWNSP.js.map
