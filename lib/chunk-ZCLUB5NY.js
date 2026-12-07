import {
  renderMarkdownPages
} from "./chunk-UN2ZAM24.js";
import {
  loadBindings,
  resolveSessionRef,
  targetOfRoute
} from "./chunk-DOFPR7X3.js";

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
      const pngs = await renderMarkdownPages(body, { width: 1140, maxHeight: 5400 });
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

export {
  setReplyChannel,
  bindingForSession,
  onUserMessage,
  wasDelivered,
  tryDeliver
};
//# sourceMappingURL=chunk-ZCLUB5NY.js.map
