import {
  renderMarkdownPages
} from "./chunk-XVTOQH6Z.js";
import {
  bindingFor,
  loadBindings,
  resolveSessionRef,
  targetOfRoute
} from "./chunk-ZHVRSOMF.js";

// src/reply-image.ts
var REPLY_IMAGE_MIN_CHARS = 200;
var HEADING_RE = /^#{1,6}\s/;
var LIST_RE = /^[-*+]\s/;
var ORDERED_LIST_RE = /^\d+\.\s/;
var QUOTE_RE = /^>\s/;
var INDENT_CODE_RE = /^(?: {4}|\t)/;
function hasMarkdownFeatures(text) {
  const lines = String(text ?? "").split("\n");
  for (const line of lines) {
    if (HEADING_RE.test(line)) return true;
    if (LIST_RE.test(line)) return true;
    if (ORDERED_LIST_RE.test(line)) return true;
    if (QUOTE_RE.test(line)) return true;
    if (INDENT_CODE_RE.test(line)) return true;
    if (line.includes("```") || line.includes("~~~")) return true;
    if (line.includes("**") || line.includes("__")) return true;
    if (line.includes("`")) return true;
    if (line.includes("|")) return true;
  }
  return false;
}
function shouldRenderReplyImage(text) {
  const body = String(text ?? "");
  if (hasMarkdownFeatures(body)) return { image: true, reason: "markdown" };
  if (body.length > REPLY_IMAGE_MIN_CHARS) return { image: true, reason: "length" };
  return { image: false, reason: null };
}

// src/bot-reply.ts
var TOOL_RPC_PREFIX = "as-one-tool:";
var delivered = /* @__PURE__ */ new Map();
var channel;
var logger;
function setReplyChannel(next, log) {
  channel = next;
  logger = log ?? logger;
}
function bindingForSession(sessionId) {
  const { bindings } = loadBindings();
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (binding.session === sessionId) return binding;
  }
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (resolveSessionRef(binding.session) === sessionId) return binding;
  }
  return void 0;
}
function onUserMessage(sessionId, rpcId) {
  if (typeof rpcId === "string" && rpcId.startsWith(TOOL_RPC_PREFIX)) return;
  delivered.set(sessionId, false);
}
function wasDelivered(sessionId) {
  return delivered.get(sessionId) === true;
}
async function tryDeliver(sessionId, text) {
  if (sessionId === "") return { ok: false, error: "无法确定当前会话" };
  const body = String(text ?? "").trim();
  if (body === "") return { ok: false, error: "发送内容不能为空" };
  const binding = bindingForSession(sessionId);
  const target = binding ? targetOfRoute(binding.route) : null;
  if (!target) {
    return { ok: false, error: "当前会话未绑定 QQ 路由（检查 ~/.as-one/bot-bindings.json），无法发送" };
  }
  if (delivered.get(sessionId) === true) {
    return { ok: false, error: "本回合已发送过一次消息；只有新的用户消息才会刷新次数，请直接结束回合" };
  }
  if (!channel) {
    return { ok: false, error: "QQ 通道未就绪（插件行未挂载），发送失败" };
  }
  const route = { kind: target.kind, id: target.id };
  const decision = shouldRenderReplyImage(body);
  if (decision.image) {
    if (!channel.sendImage) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 sendImage（bot-channel 行未就绪），请重启 DSH"
      };
    }
    try {
      const pngs = await renderMarkdownPages(body, { width: 760, maxHeight: 3600 });
      if (pngs.length === 0) throw new Error("渲染结果为空");
      for (const png of pngs) await channel.sendImage(route, png);
    } catch (err) {
      logger?.warn?.(`[as-one] bot-reply 回复转图片失败 (${sessionId}):`, err);
      const raw = err instanceof Error ? err.message : String(err);
      const reason = raw.length > 180 ? `${raw.slice(0, 180)}…` : raw;
      return { ok: false, error: `❌ 回复转图片失败：${reason}（原文 ${body.length} 字，未发送，请重试或让模型精简）` };
    }
  } else {
    if (!channel.send) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 send（bot-channel 行未就绪），请重启 DSH"
      };
    }
    try {
      await channel.send(route, body);
    } catch (err) {
      logger?.warn?.(`[as-one] bot-reply send failed (${sessionId}):`, err);
      return { ok: false, error: `发送失败：${err.message ?? String(err)}` };
    }
  }
  delivered.set(sessionId, true);
  return { ok: true };
}

// src/bot-relay.ts
import { randomUUID } from "node:crypto";
function buildUserMessage(text, rpcId) {
  return {
    id: randomUUID(),
    role: "user",
    content: [{ type: "text", text }],
    source: rpcId === void 0 ? { kind: "user" } : { kind: "user", rpcId }
  };
}
function assistantTextOf(event) {
  const content = event?.data?.message?.content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => typeof part === "object" && part !== null).filter((part) => part.type === "text").map((part) => typeof part.text === "string" ? part.text : "").join("");
}
function probeDeliverMessageOfSession(agents, sessionId) {
  if (!agents || typeof agents.get !== "function") return void 0;
  let entry;
  try {
    entry = agents.get(sessionId);
  } catch {
    return void 0;
  }
  const agent = entry !== null && typeof entry === "object" && "agent" in entry ? entry.agent : entry;
  try {
    const header = agent?.session?.requestHeader?.();
    const tools = header?.tools;
    if (tools !== void 0 && tools !== null) {
      return Array.isArray(tools) && tools.some((t) => t?.name === "deliver_message");
    }
  } catch {
  }
  try {
    const tools = agent?.ctx?.tools;
    if (!tools || typeof tools.get !== "function") return void 0;
    return tools.get("deliver_message", agent) !== void 0;
  } catch {
    return void 0;
  }
}
var CLAIM_PREFIX = "as-one-bot:";
var QUOTE_GUIDE = "（说明：消息开头以「[引用 …]」标注的若干行是用户引用的原消息，其后才是用户真正想说的话。请先针对被引用的内容回应，再谈自己的观点；不要复述引用全文。）";
var NUDGE_TEXT = "（系统提示）你刚才的回复没有通过 deliver_message 工具发送，QQ 用户没有收到。请立即调用 deliver_message 工具，把给用户的回复发出去（简洁：结论与要点即可，细节留在会话里）；如果没有新内容可发，就发一句简短的确认。";
var PENDING_TTL_MS = 10 * 6e4;
var MAX_PENDING = 8;
var MAX_CLAIMS = 200;
var CLAIM_TTL_MS = 15 * 6e4;
function rawAgentOf(entry) {
  if (!entry || typeof entry !== "object") return void 0;
  const handle = entry;
  return handle.agent ?? entry;
}
function isCleanEnd(reason) {
  const kind = reason?.kind;
  return kind === void 0 || kind === null || kind === "completed";
}
function createRelay(options) {
  const { agents, channel: channel2, logger: logger2 } = options;
  const handles = /* @__PURE__ */ new Map();
  const pending = /* @__PURE__ */ new Map();
  const claims = /* @__PURE__ */ new Map();
  const claimed = /* @__PURE__ */ new Set();
  const nudged = /* @__PURE__ */ new Set();
  const lastText = /* @__PURE__ */ new Map();
  const routes = /* @__PURE__ */ new Map();
  const pushPending = (sessionId, at) => {
    const list = pending.get(sessionId) ?? [];
    list.push(at);
    while (list.length > MAX_PENDING) list.shift();
    pending.set(sessionId, list);
  };
  const claimMessage = (sessionId, route) => {
    claimed.add(sessionId);
    routes.set(sessionId, route);
    nudged.delete(sessionId);
  };
  const ensureAgent = async (sessionId) => {
    try {
      const live = agents?.get?.(sessionId);
      if (live) return rawAgentOf(live);
    } catch {
    }
    const cached = handles.get(sessionId);
    if (cached) return rawAgentOf(cached);
    if (typeof agents?.resume !== "function") return void 0;
    try {
      const handle = await agents.resume({ resumeSessionId: sessionId });
      handles.set(sessionId, handle);
      return rawAgentOf(handle);
    } catch (err) {
      logger2?.warn?.(`[as-one] bot relay resume failed (${sessionId}):`, err);
      return void 0;
    }
  };
  const pruneClaims = () => {
    const now = Date.now();
    for (const [id, claim] of claims) {
      if (now - claim.at > CLAIM_TTL_MS) claims.delete(id);
    }
    if (claims.size > MAX_CLAIMS) {
      const extra = claims.size - MAX_CLAIMS;
      let index = 0;
      for (const id of claims.keys()) {
        if (index >= extra) break;
        claims.delete(id);
        index += 1;
      }
    }
  };
  return {
    /** 投递一条 QQ 消息到已绑定会话；返回是否成功唤起。 */
    async deliver(sessionId, route, text) {
      const body = String(text ?? "").trim();
      if (sessionId === "" || body === "") return false;
      const payload = body.startsWith("[引用") ? `${body}
${QUOTE_GUIDE}` : body;
      routes.set(sessionId, route);
      const agent = await ensureAgent(sessionId);
      if (!agent) {
        logger2?.warn?.(`[as-one] bot relay: session not found (${sessionId})`);
        return false;
      }
      const claimId = `${CLAIM_PREFIX}${randomUUID()}`;
      claims.set(claimId, { sessionId, route, at: Date.now() });
      pruneClaims();
      const message = buildUserMessage(payload, claimId);
      pushPending(sessionId, Date.now());
      try {
        if (typeof agent.steer === "function") agent.steer(message);
        else if (typeof agent.followup === "function") agent.followup(message);
        else {
          logger2?.warn?.(`[as-one] bot relay: agent has no steer/followup (${sessionId})`);
          return false;
        }
        return true;
      } catch (err) {
        logger2?.warn?.(`[as-one] bot relay steer failed (${sessionId}):`, err);
        return false;
      }
    },
    /** 订阅 session/event 后按会话喂进来。 */
    onSessionEvent(sessionId, event) {
      const type = event?.type;
      if (type === "user/message" || type === "agent/inbox/spliced") {
        const list = type === "user/message" ? [event.data] : event.data?.inserted ?? [];
        for (const item of list) {
          if (!item || typeof item !== "object") continue;
          const rpcId = item.source?.rpcId;
          if (typeof rpcId !== "string" || !rpcId.startsWith(CLAIM_PREFIX)) continue;
          const claim = claims.get(rpcId);
          if (!claim) continue;
          claims.delete(rpcId);
          claimMessage(sessionId, claim.route);
        }
        return;
      }
      if (type === "turn/start") {
        if (claimed.has(sessionId)) return;
        const list = pending.get(sessionId);
        while (list !== void 0 && list.length > 0 && Date.now() - (list[0] ?? 0) > PENDING_TTL_MS) list.shift();
        const at = list?.shift();
        if (at !== void 0 && Date.now() - at <= PENDING_TTL_MS && routes.has(sessionId)) {
          claimMessage(sessionId, routes.get(sessionId));
        }
        return;
      }
      if (type === "assistant/message") {
        if (!claimed.has(sessionId)) return;
        const text = assistantTextOf(event);
        if (text.trim() !== "") lastText.set(sessionId, text);
        return;
      }
      if (type === "turn/end") {
        if (!claimed.has(sessionId)) return;
        claimed.delete(sessionId);
        const text = lastText.get(sessionId);
        lastText.delete(sessionId);
        const route = routes.get(sessionId);
        if (text === void 0 || text.trim() === "" || route === void 0) return;
        if (!isCleanEnd(event.data?.reason)) return;
        if (wasDelivered(sessionId)) return;
        const mode = bindingFor(loadBindings().bindings, `${route.kind}:${route.id}`)?.mode;
        if (mode === "chat") return;
        const sending = typeof channel2.sendMarkdown === "function" ? channel2.sendMarkdown(route, text).then(() => void 0) : Promise.resolve(channel2.send(route, text));
        void sending.catch((err) => {
          logger2?.warn?.(`[as-one] bot relay reply failed (${sessionId}):`, err);
        });
        if (!nudged.has(sessionId)) {
          nudged.add(sessionId);
          const relaxable = mode === "personal-assistant" || mode === "assistant";
          let toolsAvailable;
          if (relaxable) {
            try {
              toolsAvailable = options.probeTools?.(sessionId);
            } catch {
              toolsAvailable = void 0;
            }
          }
          if (toolsAvailable === false) {
            logger2?.warn?.(
              `[as-one] bot relay: session ${sessionId.slice(0, 8)} 缺 deliver_message，跳过催复指令（兜底回复已发送）`
            );
          } else {
            void ensureAgent(sessionId).then((agent) => {
              if (!agent?.steer) return;
              try {
                agent.steer(buildUserMessage(NUDGE_TEXT));
              } catch (err) {
                logger2?.warn?.(`[as-one] bot relay nudge failed (${sessionId}):`, err);
              }
            });
          }
        }
      }
    },
    /** 行卸载：取消并释放本中继 resume 出来的句柄。 */
    dispose() {
      for (const handle of handles.values()) {
        try {
          handle.agent?.cancel?.({ kind: "user" });
        } catch {
        }
        try {
          void Promise.resolve(handle.dispose?.()).catch(() => {
          });
        } catch {
        }
      }
      handles.clear();
      pending.clear();
      claims.clear();
      claimed.clear();
      nudged.clear();
      lastText.clear();
      routes.clear();
    }
  };
}

export {
  setReplyChannel,
  bindingForSession,
  onUserMessage,
  tryDeliver,
  buildUserMessage,
  assistantTextOf,
  probeDeliverMessageOfSession,
  createRelay
};
//# sourceMappingURL=chunk-SVQWGAOH.js.map
