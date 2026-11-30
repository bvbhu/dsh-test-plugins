import {
  createRelay
} from "./chunk-EVBLH23J.js";
import {
  createBotSessionViaHost
} from "./chunk-3ELVPRHL.js";
import {
  DEFAULT_WAKE_WORDS,
  bindingFor,
  bindingPromptPrefixOf,
  chatKeyOf,
  isChatWakeMode,
  loadBindings,
  matchWakeWord,
  resolveSessionRef,
  targetOfRoute
} from "./chunk-MJAJP24K.js";

// src/bot-auto-session.ts
function titleOf(key) {
  return `QQ ${key}`;
}
function createAutoSessions(deps) {
  const cache = /* @__PURE__ */ new Map();
  const enabled = () => deps.workspace().trim() !== "";
  const sessionFor = async (key) => {
    if (!enabled()) return "";
    const cached = cache.get(key);
    if (cached !== void 0) {
      const alive = deps.isAlive?.(cached);
      if (alive === false) {
        cache.delete(key);
      } else {
        return cached;
      }
    }
    const workspace = deps.workspace().trim();
    try {
      const created = await deps.create({ workspace, title: titleOf(key) });
      if (!created.ok || !created.sessionId) {
        deps.log?.(
          `[as-one] bot chat 自动建会话失败（${key}）：${created.error ?? "未知原因"}（本条消息丢弃）`
        );
        return "";
      }
      cache.set(key, created.sessionId);
      return created.sessionId;
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动建会话异常（${key}）：${err instanceof Error ? err.message : String(err)}`
      );
      return "";
    }
  };
  return {
    enabled,
    sessionFor,
    invalidate: (key) => {
      cache.delete(key);
    },
    snapshot: () => new Map(cache)
  };
}

// src/bot-chat-row.ts
var name = "@bvbhu/as-one/bot-chat";
var inject = ["asOneBotChannel", "asOneBotConfig", "asOneBotPersona", "agents"];
var SCHEDULE_TICK_MS = 3e4;
function botSettingOf(ctx) {
  try {
    const core = ctx.get("asOneCore");
    const db = core?.runtime?.db?.botSetting;
    return db && typeof db.get === "function" ? db : void 0;
  } catch {
    return void 0;
  }
}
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
    const botSetting = botSettingOf(ctx);
    const settings = (key) => {
      try {
        return botSetting?.get(key)?.v ?? void 0;
      } catch {
        return void 0;
      }
    };
    const hostSessionDeps = {};
    const injectSessionDeps = () => {
      const inject2 = ctx.inject;
      if (typeof inject2 !== "function") return;
      inject2.call(ctx, ["sessionController", "workspaceRegistry"], (child) => {
        const sc = child.get("sessionController");
        const ws = child.get("workspaceRegistry");
        if (sc && typeof sc.create === "function") {
          hostSessionDeps.createSession = async (a) => {
            try {
              const res = await sc.create(a);
              return { ok: true, sessionId: res.sessionId };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        if (sc && typeof sc.rename === "function") {
          hostSessionDeps.renameSession = async (a) => {
            try {
              await sc.rename(a);
              return { ok: true };
            } catch (err) {
              return { ok: false, error: err instanceof Error ? err.message : String(err) };
            }
          };
        }
        if (ws && typeof ws.list === "function") {
          hostSessionDeps.findWorkspaceByPath = (path) => {
            const norm = (p) => p.replace(/[\\/]+/g, "/").replace(/\/+$/, "").toLowerCase();
            for (const entry of ws.list()) {
              if (norm(entry.path) === norm(path)) return { id: entry.id, name: entry.title, path: entry.path };
            }
            return void 0;
          };
        }
      });
    };
    injectSessionDeps();
    const autoSessions = createAutoSessions({
      workspace: () => settings("bot.mhy.workspace") ?? "",
      create: (a) => createBotSessionViaHost(
        { mode: "chat", location: { kind: "workspace", path: a.workspace }, title: a.title },
        hostSessionDeps
      ),
      log: (message) => ctx.logger?.warn?.(message)
    });
    const personaPrefixOf = () => persona?.personaPrefix() ?? "";
    const promptPrefixOf = (binding) => bindingPromptPrefixOf(binding, { globalPersonaPrefix: personaPrefixOf, settings });
    const logged = /* @__PURE__ */ new Map();
    const logOnce = (key, message) => {
      const last = logged.get(key) ?? 0;
      if (Date.now() - last < 6e5) return;
      logged.set(key, Date.now());
      ctx.logger?.info?.(message);
    };
    const sessionOf = (binding) => {
      const resolved = resolveSessionRef(binding.session);
      if (resolved === "" && binding.session.trim() !== "") {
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
      const woken = f.messageType === "group" ? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== "" : true;
      if (!woken) return;
      const target = { kind: f.messageType, id: f.targetId };
      const deliverText = promptPrefixOf(binding) + incomingText(f);
      if (autoSessions.enabled()) {
        const autoKey = chatKeyOf(f.messageType, f.targetId);
        void (async () => {
          let sessionId2 = await autoSessions.sessionFor(autoKey);
          if (sessionId2 === "") {
            sessionId2 = sessionOf(binding);
            if (sessionId2 === "") return;
          }
          try {
            await relay.deliver(sessionId2, target, deliverText);
          } catch (err) {
            autoSessions.invalidate(autoKey);
            ctx.logger?.warn?.(`[as-one] bot-chat 自动会话投递失败，重建后重试（${autoKey}）：`, err);
            const retry = await autoSessions.sessionFor(autoKey);
            if (retry === "") return;
            try {
              await relay.deliver(retry, target, deliverText);
            } catch (err2) {
              ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${retry}):`, err2);
            }
          }
        })();
        return;
      }
      const sessionId = sessionOf(binding);
      if (sessionId === "") return;
      void relay.deliver(sessionId, target, deliverText).catch((err) => {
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
          const sessionId = sessionOf(binding);
          if (sessionId === "") continue;
          lastFired.set(binding.route, now);
          void relay.deliver(sessionId, target, promptPrefixOf(binding) + binding.schedule.prompt).catch((err) => {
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
