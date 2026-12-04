import {
  buildGatewayMenu
} from "./chunk-2UYCNWPO.js";
import {
  NOTIFY_OPENIDS_SETTING_KEY,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  frameRoute,
  handoffOnce,
  parseNotifyTargets,
  resolveNotifyOpenId
} from "./chunk-UOGZLNKJ.js";
import {
  buildUserMessage
} from "./chunk-NL5XSDWD.js";
import "./chunk-S5K6F7YS.js";
import {
  renderMarkdownPages
} from "./chunk-NYWG7TLP.js";
import {
  bindingFor,
  bindingsFilePath,
  chatKeyOf,
  loadBindings
} from "./chunk-VPSLYMPG.js";

// src/bot-notify-row.ts
import { readFileSync, statSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
var OWNER_QQ_FALLBACK = "3187192488";
var BUILTIN_SOUNDS = {
  done: "chime-done.mp3",
  question: "chime-question.mp3",
  error: "chime-error.mp3",
  bubble: "bubble-chime.wav",
  ringtone: "turn-music-ringtone.mp3",
  "notify-turn": "sound-notify-turn.wav",
  "notify-intervention": "sound-notify-intervention.wav"
};
var ASSET_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "sounds");
var AUDIO_CONTENT_TYPES = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac"
};
function expandHome(p) {
  const t = p.trim();
  if (t === "~" || t.startsWith("~\\") || t.startsWith("~/")) {
    const home = process.env.USERPROFILE || process.env.HOME || "";
    return join(home, t.slice(1).replace(/^[/\\]+/, ""));
  }
  return t;
}
function isAbsolutePath(p) {
  return /^[a-z]:/i.test(p) || p.startsWith("\\") || p.startsWith("/");
}
var REPLY_WINDOW_MS = 10 * 6e4;
function routesOf(keys) {
  return keys.map((key) => {
    const at = key.indexOf(":");
    const kind = key.slice(0, at) === "group" ? "group" : "private";
    return { kind, id: key.slice(at + 1) };
  });
}
function sessionIdOf(value) {
  const v = value;
  const fromHeader = v?.header?.id;
  if (typeof fromHeader === "string" && fromHeader !== "") return fromHeader;
  const direct = v?.id;
  return typeof direct === "string" ? direct : "";
}
function sessionHeaderOf(value) {
  const header = value?.header;
  return {
    origin: typeof header?.origin === "string" ? header.origin : "",
    parentSession: typeof header?.parentSession === "string" ? header.parentSession : ""
  };
}
function shouldSkipCompletionForSubagents(session, subagentSessions, childrenByParent) {
  const header = sessionHeaderOf(session);
  if (header.origin === "subagent") return true;
  const sessionId = sessionIdOf(session);
  if (sessionId === "") return false;
  const children = childrenByParent.get(sessionId);
  if (!children) return false;
  for (const child of children) {
    if (subagentSessions.has(child)) return true;
  }
  return false;
}
function clip(text, max = 80) {
  const flat = String(text ?? "").replace(/\s+/g, " ").trim();
  return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}
function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || "";
}
function sessionCwdOf(session) {
  const v = session;
  const direct = v?.header?.cwd;
  if (typeof direct === "string" && direct.trim() !== "") return direct;
  const meta = v?.header?.meta?.cwd;
  return typeof meta === "string" ? meta : "";
}
function projectionVal(value) {
  if (typeof value === "string") return value;
  if (value && typeof value === "object" && typeof value.val === "string") {
    return value.val;
  }
  return "";
}
function sessionTitleOf(ctx, session, sessionId) {
  try {
    const projections = ctx.sessionProjections;
    const snap = projections?.snapshot?.(session, ["title"]);
    const raw2 = projectionVal(snap?.values?.title);
    if (raw2.trim() !== "") return clip(raw2, 80);
  } catch {
  }
  try {
    const bare = sessionId.startsWith("session-") ? sessionId.slice("session-".length) : sessionId;
    for (const candidate of [sessionId, bare === sessionId ? `session-${sessionId}` : bare]) {
      const file = join(homeDir(), ".dsh", "storages", "session_projcache", "sessions", `${candidate}.json`);
      const row = JSON.parse(readFileSync(file, "utf8"))?.record?.rows?.title;
      const raw2 = projectionVal(row);
      if (raw2.trim() !== "") return clip(raw2, 80);
    }
  } catch {
  }
  const v = session;
  const raw = v?.header?.title ?? v?.title ?? v?.meta?.title;
  return typeof raw === "string" ? clip(raw, 80) : "";
}
function formatCompletionLabel(workspaceTitle, sessionTitle, sessionId) {
  const ws = String(workspaceTitle ?? "").trim() || "未关联工作区";
  const title = String(sessionTitle ?? "").trim() || (String(sessionId ?? "").trim().slice(0, 12) || "未命名会话");
  return `${ws}：${title}`;
}
function rawAgentOf(agents, sessionId) {
  const entry = agents?.get(sessionId);
  if (!entry || typeof entry !== "object") return void 0;
  const agent = entry.agent;
  return agent ?? entry;
}
function queuedInputCountOf(agent) {
  const inbox = agent?.inbox;
  if (!inbox || typeof inbox !== "object") return void 0;
  const count = (list) => Array.isArray(list) ? list.length : 0;
  return count(inbox.nextTurn) + count(inbox.nextStep);
}
function assistantTextOf(event) {
  const content = event.data?.message?.content;
  if (!Array.isArray(content)) return "";
  return content.filter((part) => typeof part === "object" && part !== null).filter((part) => part.type === "text").map((part) => typeof part.text === "string" ? part.text : "").join("");
}
var name = "@bvbhu/as-one/bot-notify";
var inject = ["asOneBotChannel", "asOneBotConfig", "asOneCore", "agents", "webServer"];
function apply(ctx) {
  const core = ctx.get("asOneCore");
  const subagentSessions = core?.subagentSessions ?? /* @__PURE__ */ new Set();
  const botSetting = core?.runtime?.db?.botSetting;
  const childrenByParent = /* @__PURE__ */ new Map();
  const bot = ctx.get(
    "asOneBotChannel"
  );
  if (!bot || typeof bot.send !== "function") {
    ctx.logger?.warn?.(
      "[as-one] bot channel service unavailable, bot-notify row runs degraded (notifications skipped until channel returns)"
    );
  }
  const config = ctx.get(
    "asOneBotConfig"
  );
  const agents = ctx.agents;
  const warnedNumericTargets = /* @__PURE__ */ new Set();
  const notifyTargetsWithMap = () => {
    const mapRaw = readChimeKey(NOTIFY_OPENIDS_SETTING_KEY) ?? "";
    let map = {};
    try {
      const parsed = JSON.parse(mapRaw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        map = parsed;
      }
    } catch {
    }
    let targets = [];
    try {
      const fromService = config?.notifyTargets?.();
      if (Array.isArray(fromService)) {
        targets = fromService.map((t) => ({ kind: t.kind, id: String(t.id ?? "") }));
      } else {
        targets = parseNotifyTargets(
          readChimeKey(NOTIFY_TARGETS_SETTING_KEY),
          readChimeKey(NOTIFY_QQ_SETTING_KEY),
          readChimeKey(OWNER_QQ_SETTING_KEY),
          OWNER_QQ_FALLBACK
        );
      }
    } catch {
      targets = [];
    }
    return { targets, map };
  };
  const notifyRoutes = () => {
    const { targets, map } = notifyTargetsWithMap();
    const routes = [];
    const seen = /* @__PURE__ */ new Set();
    for (const target of targets) {
      const id = String(target.id ?? "").trim();
      if (id === "") continue;
      const openId = resolveNotifyOpenId(target, map);
      if (openId === null) {
        if (!warnedNumericTargets.has(id)) {
          warnedNumericTargets.add(id);
          ctx.logger?.warn?.(
            `[as-one] 通知目标 ${id} 是 QQ号，缺少 openid 映射（${NOTIFY_OPENIDS_SETTING_KEY}）：已跳过；私聊机器人发 /绑定 即可登记 openid`
          );
        }
        continue;
      }
      const key = `${target.kind}:${openId}`;
      if (seen.has(key)) continue;
      seen.add(key);
      routes.push(key);
    }
    return routes;
  };
  const turnText = /* @__PURE__ */ new Map();
  const sessionLabels = /* @__PURE__ */ new Map();
  let pendingNotice = null;
  const workspaceCache = { at: 0, bySession: /* @__PURE__ */ new Map(), byPath: /* @__PURE__ */ new Map() };
  function readWorkspaceIndex() {
    const now = Date.now();
    if (workspaceCache.at !== 0 && now - workspaceCache.at < 5e3) return workspaceCache;
    const bySession = /* @__PURE__ */ new Map();
    const byPath = /* @__PURE__ */ new Map();
    try {
      const data = JSON.parse(readFileSync(join(homeDir(), ".dsh", "storages", "workspace.json"), "utf8"));
      const raw = data?.tables?.workspaces;
      const list = Array.isArray(raw) ? raw : Object.values(raw ?? {});
      for (const ws of list) {
        if (!ws || typeof ws !== "object") continue;
        const info = {
          title: String(ws.title ?? ""),
          path: String(ws.path ?? "")
        };
        if (info.path) byPath.set(info.path.toLowerCase(), info);
        const ids = ws.sessionIds;
        if (Array.isArray(ids)) for (const id of ids) bySession.set(String(id), info);
      }
    } catch {
    }
    workspaceCache.at = now;
    workspaceCache.bySession = bySession;
    workspaceCache.byPath = byPath;
    return workspaceCache;
  }
  function workspaceOf(session, sessionId) {
    const index = readWorkspaceIndex();
    const hit = index.bySession.get(sessionId);
    if (hit) return hit;
    const cwd = sessionCwdOf(session);
    if (cwd) return index.byPath.get(cwd.toLowerCase()) ?? { title: basename(cwd), path: cwd };
    return { title: "", path: "" };
  }
  function rememberLabel(session, sessionId) {
    if (sessionId === "") return;
    sessionLabels.set(
      sessionId,
      formatCompletionLabel(workspaceOf(session, sessionId).title, sessionTitleOf(ctx, session, sessionId), sessionId)
    );
  }
  function labelOf(sessionId) {
    return sessionLabels.get(sessionId) ?? (sessionId.slice(0, 12) || "未命名会话");
  }
  const chimePending = [];
  const readChimeKey = (key) => {
    try {
      const v = botSetting?.get(key)?.v;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  };
  const chimeEnabled = () => {
    const v = readChimeKey("bot.chime.enabled");
    if (v === null || v.trim() === "") return true;
    return !["0", "false", "off", "no"].includes(v.trim().toLowerCase());
  };
  const chimeSoundOf = (event) => {
    const raw = (readChimeKey(`bot.chime.sound.${event}`) ?? "").trim();
    if (raw.toLowerCase() === "none") return null;
    const name2 = raw === "" ? event : raw;
    const builtin = BUILTIN_SOUNDS[name2.toLowerCase()];
    if (builtin) return { url: `/as-one/chime/sounds/${builtin}` };
    const expanded = expandHome(raw);
    if (expanded !== "" && isAbsolutePath(expanded)) {
      return { url: `/as-one/chime/external?path=${encodeURIComponent(expanded)}` };
    }
    return null;
  };
  const pushChimeEvent = (event) => {
    if (!chimeEnabled()) return;
    const sound = chimeSoundOf(event);
    if (sound === null) return;
    chimePending.push({ url: sound.url, at: Date.now() });
    if (chimePending.length > 30) chimePending.splice(0, chimePending.length - 30);
  };
  const hasActiveBinding = (route) => {
    const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
    return binding !== void 0 && binding.session.trim() !== "";
  };
  const boundNotifyRoutes = () => routesOf(notifyRoutes()).filter(hasActiveBinding);
  const resolveNoticeSession = (route, notice) => {
    const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
    if (binding !== void 0 && binding.session.trim() !== "") {
      return binding.session.trim() === notice.sessionId ? notice.sessionId : null;
    }
    return notice.sessionId;
  };
  const deliverableNotifyRoutes = () => routesOf(notifyRoutes());
  const sendOwner = (text, chimeEvent, onlyRoute) => {
    const routes = (onlyRoute !== void 0 ? [onlyRoute] : deliverableNotifyRoutes()).filter(
      (route) => route.kind === "private"
    );
    if (!bot || typeof bot.send !== "function") return;
    for (const route of routes) {
      if (chimeEvent !== void 0) pushChimeEvent(chimeEvent);
      void Promise.resolve(bot.send(route, text, { replyTo: "none" })).catch((err) => {
        ctx.logger?.warn?.("[as-one] bot-notify send failed:", err);
      });
    }
  };
  const summaryOf = (text, sessionId) => {
    const body = String(text ?? "").trim();
    return body || `会话 ${labelOf(sessionId)} 还没有可总结的助手回复`;
  };
  const summaryPushBusy = /* @__PURE__ */ new Set();
  const skippedGroupRoutes = /* @__PURE__ */ new Set();
  const sendFailureText = (route, reason) => {
    try {
      void Promise.resolve(
        bot?.send?.(route, `⚠️ 会话完成总结推送失败：${reason}（可发 /总结 重试）`, {
          replyTo: "none"
        })
      ).catch((e) => ctx.logger?.warn?.("[as-one] 失败文案也发不出去:", e));
    } catch (e) {
      ctx.logger?.warn?.("[as-one] 失败文案也发不出去:", e);
    }
  };
  const pushCompletionSummary = (sessionId, roundText) => {
    if (summaryPushBusy.has(sessionId)) return;
    const text = String(roundText ?? "").trim();
    if (text === "") return;
    const targets = boundNotifyRoutes();
    if (targets.length === 0) return;
    const pushable = targets.filter((route) => route.kind !== "group");
    for (const route of targets) {
      if (route.kind === "private") continue;
      const key = chatKeyOf(route.kind, route.id);
      if (skippedGroupRoutes.has(key)) continue;
      skippedGroupRoutes.add(key);
      ctx.logger?.info?.(
        `[as-one] 完成总结跳过群路由 ${key}：QQ 群主动消息无权限（40034105），群不参与推送`
      );
    }
    if (pushable.length === 0) return;
    summaryPushBusy.add(sessionId);
    void (async () => {
      try {
        let pngs;
        try {
          pngs = await renderMarkdownPages(text, {
            width: 760,
            maxHeight: 3600,
            title: `会话总结：${labelOf(sessionId)}`
          });
          if (pngs.length === 0) throw new Error("渲染结果为空");
          if (!bot?.sendImage) throw new Error("QQ 通道未就绪（无法发送图片）");
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          ctx.logger?.warn?.(`[as-one] 完成推送总结失败（${sessionId}）:`, reason);
          sendFailureText(pushable[0], reason.slice(0, 120));
          return;
        }
        const failures = [];
        let sent = 0;
        for (const route of pushable) {
          try {
            for (const png of pngs) await bot.sendImage(route, png);
            sent += 1;
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            failures.push(`${route.id}: ${reason}`);
            ctx.logger?.warn?.(`[as-one] 完成总结推送失败（${sessionId} → ${route.id}）:`, reason);
          }
        }
        if (sent === 0) {
          sendFailureText(pushable[0], failures.join("；").slice(0, 200) || "未知原因");
        }
      } finally {
        summaryPushBusy.delete(sessionId);
      }
    })();
  };
  ctx.effect(() => {
    const disposePoll = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/chime/poll",
      handler: (_req, res) => {
        try {
          const now = Date.now();
          const fresh = chimePending.filter((p) => now - p.at <= 15e3);
          chimePending.length = 0;
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ sounds: fresh.map((p) => ({ url: p.url })) }));
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ sounds: [], error: String(err) }));
        }
      }
    });
    const disposeAssets = ctx.webServer.register({
      kind: "prefix",
      path: "/as-one/chime/sounds/",
      handler: (req, res) => {
        try {
          const file = String(req.url ?? "").slice("/as-one/chime/sounds/".length);
          if (file === "" || file.includes("/") || file.includes("\\") || file.includes("..")) {
            res.statusCode = 404;
            res.end();
            return;
          }
          const abs = join(ASSET_DIR, file);
          const buf = readFileSync(abs);
          res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream" });
          res.end(buf);
        } catch {
          res.statusCode = 404;
          res.end();
        }
      }
    });
    const disposeExternal = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/chime/external",
      handler: (req, res) => {
        try {
          const qs = String(req.url ?? "").split("?")[1] ?? "";
          const m = qs.match(/(?:^|&)path=([^&]*)/);
          const raw = m ? decodeURIComponent(m[1]) : "";
          const abs = expandHome(raw);
          if (!isAbsolutePath(abs)) {
            res.statusCode = 400;
            res.end();
            return;
          }
          const buf = readFileSync(abs);
          res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream" });
          res.end(buf);
        } catch {
          res.statusCode = 404;
          res.end();
        }
      }
    });
    return () => {
      disposeExternal();
      disposeAssets();
      disposePoll();
    };
  }, "@bvbhu/as-one/bot-notify: chime routes");
  ctx.effect(() => {
    const readState = () => {
      const enabled = config?.isCommandPanelEnabled?.() ?? true;
      let fingerprint = "";
      try {
        const file = bindingsFilePath();
        const st = statSync(file);
        fingerprint = `${st.mtimeMs}:${st.size}`;
      } catch {
      }
      let bindings = [];
      try {
        bindings = loadBindings().bindings.map((b) => ({
          route: String(b.route ?? ""),
          session: String(b.session ?? "")
        }));
      } catch {
      }
      const menu = buildGatewayMenu();
      return {
        enabled,
        fingerprint,
        // items 保留旧字段名（面板 UI 已经在读），值是菜单项预览。
        items: menu.map((m) => ({ type: m.type, name: m.name, desc: m.data ?? "" })),
        bindings: bindings.length
      };
    };
    const disposeStatus = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/bot/commands",
      handler: (_req, res) => {
        try {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: true, ...readState() }));
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ ok: false, error: String(err) }));
        }
      }
    });
    const disposeSync = ctx.webServer.register({
      kind: "exact",
      path: "/as-one/bot/commands/sync",
      handler: (_req, res) => {
        void (async () => {
          try {
            if (!bot || typeof bot.syncBotMenu !== "function") {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "当前通道不支持自定义菜单同步" }));
              return;
            }
            if (!(config?.isCommandPanelEnabled?.() ?? true)) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ ok: false, error: "自定义菜单同步已关闭", results: [] }));
              return;
            }
            const result = await bot.syncBotMenu();
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: true, results: [result] }));
          } catch (err) {
            res.writeHead(200, { "Content-Type": "application/json" });
            res.end(JSON.stringify({ ok: false, error: String(err) }));
          }
        })();
      }
    });
    return () => {
      disposeSync();
      disposeStatus();
    };
  }, "@bvbhu/as-one/bot-notify: bot menu routes");
  const deliverToSession = (sessionId, text) => {
    const agent = rawAgentOf(agents, sessionId);
    if (!agent || typeof agent !== "object") {
      sendOwner(`会话 ${labelOf(sessionId)} 现在没打开，投不进去：先在 DSH 里打开它，再回复通知。`);
      return;
    }
    try {
      handoffOnce(agent, buildUserMessage(text));
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-notify deliver failed (${sessionId}):`, err);
      sendOwner(`投递到会话 ${labelOf(sessionId)} 失败：${String(err)}`);
    }
  };
  ctx.effect(
    () => {
      const offSession = ctx.on("session/event", (session, event) => {
        const ev = event;
        const sessionId = sessionIdOf(session);
        if (sessionId === "" || ev?.type === void 0) return;
        if (ev.type === "assistant/message") {
          const text = assistantTextOf(ev);
          if (text.trim() !== "") turnText.set(sessionId, text);
          rememberLabel(session, sessionId);
          return;
        }
        if (ev.type === "turn/start") {
          turnText.delete(sessionId);
          return;
        }
        if (ev.type === "turn/end") {
          const finished = String(turnText.get(sessionId) ?? "").trim();
          turnText.delete(sessionId);
          if (sessionId.startsWith("qq-")) return;
          if (shouldSkipCompletionForSubagents(session, subagentSessions, childrenByParent)) return;
          const reason = ev.data?.reason;
          const okEnd = !reason || !reason.kind || reason.kind === "completed";
          if (!okEnd) return;
          const queued = queuedInputCountOf(rawAgentOf(agents, sessionId));
          if (queued === void 0 || queued > 0) return;
          const routes = routesOf(notifyRoutes()).filter((route) => route.kind === "private");
          pendingNotice = {
            sessionId,
            routes,
            until: Date.now() + REPLY_WINDOW_MS,
            text: finished
          };
          rememberLabel(session, sessionId);
          sendOwner(`✅ 会话完成：${labelOf(sessionId)}`, "done");
          pushCompletionSummary(sessionId, finished);
          return;
        }
        if (ev.type === "tool/call") {
          const data = ev.data;
          if (data?.name !== "ask_user_question") return;
          rememberLabel(session, sessionId);
          sendOwner(`🔔 会话在等你回答：${labelOf(sessionId)}（去 DSH 界面回答）`, "question");
          return;
        }
        if (ev.type === "approval/asked") {
          const data = ev.data;
          const tool = String(data?.toolName ?? "").trim() || "某工具";
          rememberLabel(session, sessionId);
          sendOwner(`🔐 ${labelOf(sessionId)} 请求授权：${tool}`, "question");
          return;
        }
      });
      const offFrame = ctx.on("asOne:bot-message", (frame) => {
        const f = frame;
        const notice = pendingNotice;
        if (!notice || Date.now() >= notice.until) return;
        const fromRoute = frameRoute(f?.messageType, f?.targetId, f?.userId);
        const matched = notice.routes.find((r) => chatKeyOf(r.kind, r.id) === fromRoute);
        if (!f || !matched) return;
        const targetSessionId = resolveNoticeSession(matched, notice);
        if (targetSessionId === null) return;
        const text = String(f.text ?? "").trim();
        pendingNotice = null;
        if (text.length <= 1) {
          sendOwner(summaryOf(notice.text, targetSessionId), void 0, matched);
          return;
        }
        deliverToSession(targetSessionId, text);
      });
      const offCreated = ctx.on("agent/created", ({ agent }) => {
        const header = agent?.session?.header;
        if (header?.origin !== "subagent") return;
        const child = agent?.id ?? agent?.session?.id;
        const parent = typeof header.parentSession === "string" ? header.parentSession : "";
        if (!child || !parent) return;
        const children = childrenByParent.get(parent) ?? /* @__PURE__ */ new Set();
        children.add(child);
        childrenByParent.set(parent, children);
      });
      const offDisposed = ctx.on("agent/disposed", ({ agent }) => {
        const child = agent?.id ?? agent?.session?.id;
        if (!child) return;
        for (const [parent, children] of childrenByParent) {
          children.delete(child);
          if (children.size === 0) childrenByParent.delete(parent);
        }
      });
      return () => {
        offDisposed();
        offCreated();
        offFrame();
        offSession();
      };
    },
    "@bvbhu/as-one/bot-notify: session observers"
  );
}
export {
  apply,
  formatCompletionLabel,
  inject,
  name,
  shouldSkipCompletionForSubagents
};
//# sourceMappingURL=bot-notify.js.map
