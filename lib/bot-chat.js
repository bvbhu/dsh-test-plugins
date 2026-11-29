import {
  createRelay
} from "./chunk-BDEBP5WA.js";
import {
  DEFAULT_WAKE_WORDS,
  bindingFor,
  chatKeyOf,
  isChatWakeMode,
  loadBindings,
  matchWakeWord,
  resolveSessionRef,
  targetOfRoute
} from "./chunk-KU6KS44H.js";

// src/bot-chat-row.ts
var name = "@bvbhu/as-one/bot-chat";
var inject = ["asOneBotChannel", "asOneBotConfig", "asOneBotPersona", "agents"];
var SCHEDULE_TICK_MS = 3e4;
function quotedPrefix(f) {
  if (!f.quotedText) return "";
  const scope = f.quotedGroupId ?? (f.messageType === "group" ? f.targetId : void 0);
  const where = scope !== void 0 ? `[引用 群 ${scope}]` : "[引用]";
  return `${where} ${f.quotedUserId || "未知"}：${f.quotedText}
`;
}
function incomingText(f) {
  const quoted = quotedPrefix(f);
  if (f.messageType !== "group") return quoted + f.text.trim();
  const sender = f.raw;
  const name2 = String(sender?.sender?.card ?? sender?.sender?.nickname ?? "").trim() || f.userId;
  return `${quoted}[群 ${f.targetId}] ${name2}：${f.text.trim()}`;
}
function apply(ctx) {
  const channel = ctx.get("asOneBotChannel");
  if (!channel || typeof channel.send !== "function") {
    ctx.logger?.warn?.("[as-one] bot channel service unavailable, bot-chat row skipped");
    return;
  }
  const config = ctx.get("asOneBotConfig");
  const persona = ctx.get("asOneBotPersona");
  ctx.effect(() => {
    const agents = ctx.agents;
    const relay = createRelay({ agents, channel, logger: ctx.logger });
    const personaPrefixOf = () => persona?.personaPrefix() ?? "";
    const logged = /* @__PURE__ */ new Map();
    const logOnce = (key, message) => {
      const last = logged.get(key) ?? 0;
      if (Date.now() - last < 6e5) return;
      logged.set(key, Date.now());
      ctx.logger?.info?.(message);
    };
    const sessionOf = (binding) => {
      const resolved = resolveSessionRef(binding.session);
      if (resolved === "") {
        logOnce(
          `unresolved:${binding.route}`,
          `[as-one] bot-chat: binding ${binding.route} 的 session「${binding.session}」解析不到（检查 ~/.as-one/bot-bindings.json）`
        );
      }
      return resolved;
    };
    const wakeWordsOf = (binding) => binding.wakeWords.length > 0 ? binding.wakeWords : DEFAULT_WAKE_WORDS;
    const offInbound = ctx.on("asOne:bot-message", (frame) => {
      const f = frame;
      if (!f || f.messageType !== "private" && f.messageType !== "group") return;
      if (typeof f.text !== "string" || f.text.trim() === "") return;
      const route = chatKeyOf(f.messageType, f.targetId);
      const { bindings } = loadBindings();
      const binding = bindingFor(bindings, route);
      if (!binding) {
        logOnce(`unbound:${route}`, `[as-one] bot-chat: route ${route} 未绑定（~/.as-one/bot-bindings.json），消息丢弃`);
        return;
      }
      if (!isChatWakeMode(binding.mode)) return;
      if (config?.isWakeupEnabled && !config.isWakeupEnabled(f.targetId, f.messageType)) return;
      const woken = f.messageType === "group" ? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== "" : true;
      if (!woken) return;
      const sessionId = sessionOf(binding);
      if (sessionId === "") return;
      const target = { kind: f.messageType, id: f.targetId };
      void relay.deliver(sessionId, target, personaPrefixOf() + incomingText(f)).catch((err) => {
        ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${sessionId}):`, err);
      });
    });
    const offEvent = ctx.on("session/event", (session, event) => {
      const ev = event;
      if (!ev?.type) return;
      const ref = session;
      const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
      if (sessionId === "") return;
      relay.onSessionEvent(sessionId, ev);
    });
    const lastFired = /* @__PURE__ */ new Map();
    const timer = setInterval(() => {
      try {
        if (config?.isWakeupGloballyEnabled && !config.isWakeupGloballyEnabled()) return;
        const { bindings } = loadBindings();
        const now = Date.now();
        for (const binding of bindings) {
          if (!isChatWakeMode(binding.mode) || binding.schedule === null) continue;
          const target = targetOfRoute(binding.route);
          if (!target) continue;
          const last = lastFired.get(binding.route);
          if (last === void 0) {
            lastFired.set(binding.route, now);
            continue;
          }
          if (now - last < binding.schedule.everySeconds * 1e3) continue;
          if (config?.isWakeupEnabled && !config.isWakeupEnabled(target.id, target.kind)) continue;
          const sessionId = sessionOf(binding);
          if (sessionId === "") continue;
          lastFired.set(binding.route, now);
          void relay.deliver(sessionId, target, personaPrefixOf() + binding.schedule.prompt).catch((err) => {
            ctx.logger?.warn?.(`[as-one] bot-chat scheduled wake failed (${binding.route}):`, err);
          });
        }
      } catch (err) {
        ctx.logger?.warn?.("[as-one] bot-chat schedule tick failed:", err);
      }
    }, SCHEDULE_TICK_MS);
    ctx.logger?.info?.("[as-one] bot-chat row mounted (bindings from ~/.as-one/bot-bindings.json)");
    return () => {
      clearInterval(timer);
      offInbound();
      offEvent();
      relay.dispose();
    };
  }, "@bvbhu/as-one/bot-chat: bound chat sessions");
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=bot-chat.js.map
