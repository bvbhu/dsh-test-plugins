import {
  createBotSessionViaHost
} from "./chunk-2AWV2J3T.js";
import {
  subagentModelDepsOf
} from "./chunk-RO4W5CIK.js";
import "./chunk-3OYENLJG.js";
import "./chunk-5J6D6DS4.js";
import {
  assistantTextOf,
  createRelay
} from "./chunk-UDKYGWSO.js";
import "./chunk-2IAQ4J5N.js";
import {
  autoSessionTitleOf,
  readAutoSessionsFile,
  resolveChatWorkspace,
  workspaceDirFor,
  writeAutoSessionsFile
} from "./chunk-M3LJP57I.js";
import {
  DEFAULT_WAKE_WORDS,
  asOneHome,
  bindingFor,
  bindingPromptPrefixOf,
  chatKeyOf,
  isChatWakeMode,
  loadBindings,
  matchWakeWord,
  resolveSessionRef,
  targetOfRoute,
  upsertBinding
} from "./chunk-DOFPR7X3.js";

// src/bot-auto-session.ts
function defaultTitleOf(key) {
  return `QQ ${key}`;
}
function createAutoSessions(deps) {
  const cache = /* @__PURE__ */ new Map();
  const retitled = /* @__PURE__ */ new Set();
  const retitleInflight = /* @__PURE__ */ new Set();
  let loaded = false;
  const ensureLoaded = () => {
    if (loaded) return;
    loaded = true;
    const storage = deps.storage;
    if (!storage) return;
    try {
      const raw = storage.load();
      for (const [key, value] of Object.entries(raw)) {
        const v = value;
        const sid = typeof v === "string" ? v.trim() : String(v?.sessionId ?? "").trim();
        if (key.trim() !== "" && sid !== "") {
          cache.set(key, sid);
          if (v && typeof v === "object" && v.retitled) {
            retitled.add(key);
          }
        }
      }
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动会话表读取失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  const persist = () => {
    const storage = deps.storage;
    if (!storage) return;
    try {
      const entries = {};
      for (const [key, sid] of cache) {
        entries[key] = { sessionId: sid, ...retitled.has(key) ? { retitled: true } : {} };
      }
      storage.save(entries);
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动会话表写入失败：${err instanceof Error ? err.message : String(err)}`
      );
    }
  };
  const enabled = (bot) => deps.workspace(bot).trim() !== "";
  const titleOf = async (key) => {
    const custom = deps.titleFor;
    if (!custom) return defaultTitleOf(key);
    try {
      const title = String(await custom(key)).trim();
      return title !== "" ? title : defaultTitleOf(key);
    } catch {
      return defaultTitleOf(key);
    }
  };
  const maybeAfterCreate = (key, sessionId) => {
    if (!deps.afterCreate || retitled.has(key) || retitleInflight.has(key)) return;
    retitleInflight.add(key);
    void Promise.resolve().then(() => deps.afterCreate(key, sessionId)).catch((err) => {
      deps.log?.(
        `[as-one] bot chat 后台补昵称失败（${key}）：${err instanceof Error ? err.message : String(err)}`
      );
    }).finally(() => retitleInflight.delete(key));
  };
  const sessionFor = async (key, bot) => {
    ensureLoaded();
    if (bot === "yunzai") return "";
    if (!enabled(bot)) return "";
    const cached = cache.get(key);
    if (cached !== void 0) {
      const alive = deps.isAlive?.(cached);
      if (alive === false) {
        cache.delete(key);
        retitled.delete(key);
        persist();
      } else {
        maybeAfterCreate(key, cached);
        return cached;
      }
    }
    const workspace = deps.workspace(bot).trim();
    try {
      const created = await deps.create({ workspace, title: await titleOf(key) });
      if (!created.ok || !created.sessionId) {
        deps.log?.(
          `[as-one] bot chat 自动建会话失败（${key}）：${created.error ?? "未知原因"}（本条消息丢弃）`
        );
        return "";
      }
      cache.set(key, created.sessionId);
      persist();
      maybeAfterCreate(key, created.sessionId);
      return created.sessionId;
    } catch (err) {
      deps.log?.(
        `[as-one] bot chat 自动建会话异常（${key}）：${err instanceof Error ? err.message : String(err)}`
      );
      return "";
    }
  };
  return {
    enabled: () => enabled(),
    sessionFor,
    invalidate: (key) => {
      if (cache.delete(key)) {
        retitled.delete(key);
        persist();
      }
    },
    snapshot: () => new Map(cache),
    markRetitled: (key) => {
      if (!retitled.has(key)) {
        retitled.add(key);
        persist();
      }
    }
  };
}

// src/bot-chat-default-model.ts
function parseDefaultChatModel(raw) {
  if (typeof raw !== "string") return null;
  const value = raw.trim();
  if (value === "") return null;
  const parts = value.split("/");
  if (parts.length !== 2) return null;
  const [provider, model] = parts;
  if (provider.trim() === "" || model.trim() === "") return null;
  return { provider, model };
}
var appliedSessions = /* @__PURE__ */ new Set();
async function applyDefaultChatModel(deps, sessionId, cfg) {
  if (cfg === null) return "skipped";
  if (appliedSessions.has(sessionId)) return "applied";
  try {
    const result = await deps.selectModel({ sessionId, provider: cfg.provider, model: cfg.model });
    appliedSessions.add(sessionId);
    return result.pending === true ? "pending" : "applied";
  } catch (error) {
    deps.logger?.warn?.("[as-one] bot-chat 默认模型设置失败：", error);
    return "failed";
  }
}

// src/bot-persona-inject.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function chatPersonaKeyOf(bot) {
  return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
}
function chatPersonaDefaultNameOf(bot) {
  return bot === "yunzai" ? "cyrene.md" : "deepseek-qq.md";
}
function sha1Fingerprint(text) {
  return createHash("sha1").update(String(text ?? ""), "utf8").digest("hex").slice(0, 12);
}
var PERSONA_HEADER = "【人设】";
function personaSegmentOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER}
${t}

`;
}
function fingerprintKeyOf(sessionId) {
  return `bot.persona.fp.${sessionId}`;
}
function personaFileNameOf(bot, settings) {
  const raw = settings(chatPersonaKeyOf(bot));
  if (raw === void 0) return chatPersonaDefaultNameOf(bot);
  return String(raw).trim();
}
function createPersonaInjector(deps) {
  return {
    segmentFor(sessionId, bot, bindingPersonaPath) {
      if (bindingPersonaPath !== void 0) return "";
      const name2 = personaFileNameOf(bot, deps.settings);
      if (name2 === void 0 || name2 === "") return "";
      const text = deps.readPersonaFile(name2);
      const segment = personaSegmentOf(text);
      if (segment === "") return "";
      const fingerprint = sha1Fingerprint(text);
      const key = fingerprintKeyOf(sessionId);
      if (String(deps.settings(key) ?? "") === fingerprint) return "";
      deps.setSetting?.(key, fingerprint);
      return segment;
    }
  };
}
function readPersonaFileFromDir(dir, name2) {
  try {
    if (name2 === "" || /[/\\]/.test(name2) || name2.includes("..")) return "";
    return readFileSync(join(dir, name2), "utf8").trim();
  } catch {
    return "";
  }
}

// src/bot-chat-api.ts
function parseBotChatRequest(raw) {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const body = raw;
  const bot = body.bot;
  if (bot !== "dsh" && bot !== "yunzai") {
    return { ok: false, error: 'bot 必须是 "dsh" 或 "yunzai"' };
  }
  const targetRaw = body.target;
  if (!targetRaw || typeof targetRaw !== "object" || Array.isArray(targetRaw)) {
    return { ok: false, error: "缺少 target" };
  }
  const t = targetRaw;
  const kind = t.kind;
  if (kind !== "private" && kind !== "group") {
    return { ok: false, error: 'target.kind 必须是 "private" 或 "group"' };
  }
  const id = typeof t.id === "string" ? t.id.trim() : typeof t.id === "number" ? String(t.id) : "";
  if (id === "") return { ok: false, error: "target.id 不能为空" };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text === "") return { ok: false, error: "text 不能为空" };
  const userId = typeof body.userId === "string" ? body.userId.trim() : typeof body.userId === "number" ? String(body.userId) : id;
  return { ok: true, request: { bot, target: { kind, id }, userId: userId === "" ? id : userId, text } };
}
function isLoopbackRemote(addr) {
  const a = String(addr ?? "").trim();
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}
function checkBotChatAuth(a) {
  if (!isLoopbackRemote(a.remoteAddress)) {
    return { ok: false, status: 403, error: "仅允许本机回环地址访问" };
  }
  const configured = String(a.configuredToken ?? "").trim();
  if (configured !== "") {
    if (String(a.tokenHeader ?? "") !== configured) {
      return { ok: false, status: 401, error: "鉴权失败：x-as-one-bot-token 不匹配" };
    }
  }
  return { ok: true, status: 200 };
}
function chatFrameOf(request) {
  return {
    messageType: request.target.kind,
    targetId: request.target.id,
    userId: request.userId,
    text: request.text,
    segments: [{ type: "text", data: { text: request.text } }],
    atBot: request.target.kind === "group",
    raw: request,
    bot: request.bot
  };
}

// src/bot-chat-row.ts
import { join as join2 } from "node:path";
var name = "@bvbhu/as-one/bot-chat";
var inject = ["asOneBotChannel", "asOneBotConfig", "asOneBotPersona", "agents", "webServer"];
var BOT_AGENT_PRESET = "bot";
var SCHEDULE_TICK_MS = 3e4;
var CHAT_API_PATH = "/as-one/api/bot/chat";
var CHAT_API_WAIT_MS = 12e4;
function botSettingOf(ctx) {
  try {
    const core = ctx.get("asOneCore");
    const db = core?.runtime?.db?.botSetting;
    return db && typeof db.get === "function" ? db : void 0;
  } catch {
    return void 0;
  }
}
function botIdentityOf(ctx) {
  try {
    const core = ctx.get("asOneCore");
    const db = core?.runtime?.db?.botIdentity;
    return db && typeof db.get === "function" ? db : void 0;
  } catch {
    return void 0;
  }
}
function parseAutoSessionKey(key) {
  const raw = String(key ?? "").trim();
  const sep = raw.indexOf(":");
  if (sep < 0) return void 0;
  const kind = raw.slice(0, sep);
  const openid = raw.slice(sep + 1);
  if (kind !== "private" && kind !== "group" || openid.trim() === "") return void 0;
  return { kind, openid };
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
  return `${quoted}[群 ${f.targetId} @] ${name2}：${f.text.trim()}`;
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
    const autoSessionsDeps = {
      workspace: (bot) => workspaceDirFor(resolveChatWorkspace(settings), bot ?? "dsh"),
      create: (a) => createBotSessionViaHost(
        { location: { kind: "workspace", path: a.workspace }, title: a.title },
        hostSessionDeps
      ),
      storage: {
        load: () => readAutoSessionsFile(),
        save: (entries) => writeAutoSessionsFile(entries)
      },
      titleFor: async (key) => {
        const raw = String(key ?? "");
        const bot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
        const rest = raw.slice(raw.indexOf(":") + 1);
        const parsed = parseAutoSessionKey(raw);
        const cachedNick = parsed ? botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim() : void 0;
        return autoSessionTitleOf(rest, { bot, nick: cachedNick ?? "" });
      },
      log: (message) => ctx.logger?.warn?.(message)
    };
    const autoSessions = createAutoSessions(autoSessionsDeps);
    autoSessionsDeps.afterCreate = (key, sessionId) => {
      const parsed = parseAutoSessionKey(key);
      if (!parsed) return;
      void (async () => {
        const res = await channel.resolveBotIdentity?.(parsed.kind, parsed.openid);
        const nickname = res?.nickname?.trim();
        if (!nickname) return;
        const raw = String(key ?? "");
        const bot = raw.startsWith("yunzai:") ? "yunzai" : "dsh";
        const rest = raw.slice(raw.indexOf(":") + 1);
        const renamed = await hostSessionDeps.renameSession?.({
          sessionId,
          title: autoSessionTitleOf(rest, { bot, nick: nickname })
        });
        if (renamed && renamed.ok) {
          autoSessions.markRetitled(key);
        } else {
          ctx.logger?.warn?.(
            `[as-one] bot chat 后台补昵称 rename 失败（${key}）：${renamed?.error ?? "未知原因"}`
          );
        }
      })().catch((err) => {
        ctx.logger?.warn?.(
          `[as-one] bot chat 后台补昵称异常（${key}）：${err instanceof Error ? err.message : String(err)}`
        );
      });
    };
    const personaPrefixOf = () => persona?.personaPrefix() ?? "";
    const setSetting = (key, value) => {
      try {
        botSetting?.set?.(key, value);
      } catch {
      }
    };
    const personasDir = join2(asOneHome(), "personas");
    const personaInjector = createPersonaInjector({
      settings,
      setSetting,
      readPersonaFile: (name2) => readPersonaFileFromDir(personasDir, name2)
    });
    const promptPrefixOf = (binding, sessionId, bot) => {
      const personaSegment = personaInjector.segmentFor(sessionId, bot, binding.personaPath);
      return bindingPromptPrefixOf(binding, {
        globalPersonaPrefix: personaPrefixOf,
        settings,
        bot,
        personaSegmentOverride: personaSegment
      });
    };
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
    const nickOf = (route) => {
      const parsed = parseAutoSessionKey(route);
      if (!parsed) return "";
      try {
        return botIdentityOf(ctx)?.get(parsed.kind, parsed.openid)?.nickname?.trim() ?? "";
      } catch {
        return "";
      }
    };
    const unboundCreateFailed = /* @__PURE__ */ new Set();
    const autoBindAndDeliver = async (f, route, bot) => {
      const target = { kind: f.messageType, id: f.targetId };
      const configured = workspaceDirFor(resolveChatWorkspace(settings), bot);
      const cwd = configured !== "" ? configured : process.cwd();
      const created = await createBotSessionViaHost(
        {
          location: { kind: "cwd", path: cwd },
          title: autoSessionTitleOf(route, { bot, nick: nickOf(route) }),
          agentPreset: BOT_AGENT_PRESET
        },
        hostSessionDeps
      );
      if (!created.ok || !created.sessionId) {
        const reason = created.error ?? created.warning ?? "未知原因";
        if (!unboundCreateFailed.has(route)) {
          unboundCreateFailed.add(route);
          ctx.logger?.warn?.(`[as-one] bot-chat 自动建会话失败（${route}）：${reason}`);
          void Promise.resolve().then(() => channel.send(target, `⚠️ 无法创建会话：${reason}`)).catch((err) => {
            ctx.logger?.warn?.(`[as-one] bot-chat 建会话失败回执发送失败（${route}）：`, err);
          });
        }
        return;
      }
      unboundCreateFailed.delete(route);
      const sessionId = created.sessionId;
      const defaultChatModel = parseDefaultChatModel(settings("bot.chat.default_model"));
      if (defaultChatModel !== null) {
        const modelDeps = subagentModelDepsOf(ctx);
        void applyDefaultChatModel(modelDeps, sessionId, defaultChatModel).then((result) => {
          if (result === "pending") {
            ctx.logger?.warn?.("[as-one] bot-chat 默认模型待唤醒应用");
          }
        });
      }
      const saved = upsertBinding(route, sessionId);
      if (!saved.ok) {
        ctx.logger?.warn?.(`[as-one] bot-chat 自动绑定写入失败（${route}）：${saved.error ?? "未知原因"}`);
      }
      const freshBinding = bindingFor(loadBindings().bindings, route);
      const deliverText = freshBinding !== void 0 ? promptPrefixOf(freshBinding, sessionId, bot) + incomingText(f) : incomingText(f);
      try {
        await relay.deliver(sessionId, target, deliverText);
      } catch (err) {
        ctx.logger?.warn?.(`[as-one] bot-chat 自动会话投递失败（${sessionId}）：`, err);
      }
    };
    const offInbound = ctx.on("asOne:bot-message", (frame) => {
      const f = frame;
      if (!f || f.messageType !== "private" && f.messageType !== "group") return;
      if (typeof f.text !== "string" || f.text.trim() === "") return;
      const route = chatKeyOf(f.messageType, f.targetId);
      const bot = f.bot === "yunzai" ? "yunzai" : "dsh";
      const { bindings } = loadBindings();
      const binding = bindingFor(bindings, route);
      if (!binding) {
        if (f.messageType === "group" && !f.atBot) return;
        void autoBindAndDeliver(f, route, bot);
        return;
      }
      if (!isChatWakeMode()) return;
      const woken = f.messageType === "group" ? f.atBot || matchWakeWord(f.text, wakeWordsOf(binding)) !== "" : true;
      if (!woken) return;
      void (async () => {
        const target = { kind: f.messageType, id: f.targetId };
        const sessionId = sessionOf(binding);
        if (sessionId === "") return;
        const deliverText = promptPrefixOf(binding, sessionId, bot) + incomingText(f);
        try {
          await relay.deliver(sessionId, target, deliverText);
        } catch (err) {
          ctx.logger?.warn?.(`[as-one] bot-chat deliver failed (${sessionId}):`, err);
        }
      })();
    });
    const offEvent = ctx.on("session/event", (session, event) => {
      const ev = event;
      if (!ev?.type) return;
      const ref = session;
      const sessionId = typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
      if (sessionId === "") return;
      relay.onSessionEvent(sessionId, ev);
      const waiter = apiWaiters.get(sessionId);
      if (waiter) {
        if (ev.type === "assistant/message") {
          const text = assistantTextOf(ev);
          if (text.trim() !== "") waiter.texts.push(text);
        } else if (ev.type === "turn/end") {
          const kind = ev.data?.reason?.kind;
          settleWaiter(sessionId, kind === void 0 || kind === null || kind === "completed");
        }
      }
    });
    const apiWaiters = /* @__PURE__ */ new Map();
    const settleWaiter = (sessionId, ok) => {
      const w = apiWaiters.get(sessionId);
      if (!w) return;
      apiWaiters.delete(sessionId);
      clearTimeout(w.timer);
      w.resolve(ok ? w.texts.join("") : "");
    };
    const waitReply = (sessionId, timeoutMs = CHAT_API_WAIT_MS) => new Promise((resolve) => {
      const timer2 = setTimeout(() => {
        apiWaiters.delete(sessionId);
        resolve("");
      }, timeoutMs);
      timer2.unref?.();
      apiWaiters.set(sessionId, { texts: [], resolve, timer: timer2 });
    });
    const webServer = ctx.webServer;
    const handleChatApi = async (reqRaw, resRaw) => {
      const req = reqRaw;
      const res = resRaw;
      const reply = (status, body2) => {
        res.writeHead(status, { "Content-Type": "application/json" });
        res.end(JSON.stringify(body2));
      };
      const auth = checkBotChatAuth({
        remoteAddress: req.socket?.remoteAddress,
        tokenHeader: typeof req.headers?.["x-as-one-bot-token"] === "string" ? String(req.headers["x-as-one-bot-token"]) : void 0,
        configuredToken: settings("bot.api.token") ?? ""
      });
      if (!auth.ok) {
        reply(auth.status, { ok: false, error: auth.error });
        return;
      }
      if (String(req.method ?? "").toUpperCase() !== "POST") {
        reply(405, { ok: false, error: "只支持 POST" });
        return;
      }
      const rawBody = await new Promise((resolve) => {
        let text = "";
        let done = false;
        const finish = () => {
          if (done) return;
          done = true;
          resolve(text);
        };
        req.on("data", (chunk) => {
          if (typeof chunk === "string") text += chunk;
          else if (chunk instanceof Uint8Array) text += Buffer.from(chunk).toString("utf8");
          if (text.length > 64 * 1024) finish();
        });
        req.on("end", finish);
        req.on("error", finish);
      });
      let parsed;
      try {
        parsed = JSON.parse(rawBody);
      } catch {
        reply(400, { ok: false, error: "请求体不是合法 JSON" });
        return;
      }
      const body = parseBotChatRequest(parsed);
      if (!body.ok) {
        reply(400, { ok: false, error: body.error });
        return;
      }
      const request = body.request;
      const route = chatKeyOf(request.target.kind, request.target.id);
      const { bindings } = loadBindings();
      const binding = bindingFor(bindings, route);
      const botKey = `${request.bot}:${route}`;
      let sessionId = binding ? sessionOf(binding) : "";
      if (sessionId === "" && autoSessions.enabled()) sessionId = await autoSessions.sessionFor(botKey, request.bot);
      if (sessionId === "") {
        reply(404, { ok: false, error: `路由 ${route} 未绑定会话且未配置聊天工作区（bot.chat.workspace）` });
        return;
      }
      const prefix = binding ? promptPrefixOf(binding, sessionId, request.bot) : "";
      const frame = chatFrameOf(request);
      const pendingReply = waitReply(sessionId);
      const delivered = await relay.deliver(sessionId, { kind: request.target.kind, id: request.target.id }, prefix + incomingText(frame));
      if (!delivered) {
        settleWaiter(sessionId, false);
        reply(502, { ok: false, error: "投递失败：会话不可用" });
        return;
      }
      const replyText = await pendingReply;
      if (replyText.trim() === "") {
        reply(200, { ok: false, error: "会话本回合没有产生回复（超时或回合失败）" });
        return;
      }
      reply(200, { ok: true, reply: replyText });
    };
    const disposeRoute = webServer?.register({
      kind: "exact",
      path: CHAT_API_PATH,
      handler: (req, res) => {
        void handleChatApi(req, res).catch((err) => {
          ctx.logger?.warn?.("[as-one] bot-chat HTTP 接口异常:", err);
          try {
            res.writeHead(500, {
              "Content-Type": "application/json"
            });
            res.end(JSON.stringify({ ok: false, error: "内部错误" }));
          } catch {
          }
        });
      }
    });
    const lastFired = /* @__PURE__ */ new Map();
    const timer = setInterval(() => {
      try {
        if (config?.isWakeupGloballyEnabled && !config.isWakeupGloballyEnabled()) return;
        const { bindings } = loadBindings();
        const now = Date.now();
        for (const binding of bindings) {
          if (!isChatWakeMode() || binding.schedule === null) continue;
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
          void relay.deliver(sessionId, target, promptPrefixOf(binding, sessionId, "dsh") + binding.schedule.prompt).catch((err) => {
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
      disposeRoute?.();
      for (const sessionId of [...apiWaiters.keys()]) settleWaiter(sessionId, false);
      relay.dispose();
    };
  }, "@bvbhu/as-one/bot-chat: bound chat sessions");
}
export {
  CHAT_API_PATH,
  apply,
  inject,
  name
};
//# sourceMappingURL=bot-chat.js.map
