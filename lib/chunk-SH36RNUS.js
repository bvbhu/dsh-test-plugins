// src/bot-bindings.ts
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
function modeDisplayName(mode) {
  switch (mode) {
    case "chat":
      return "聊天 / Chat";
    case "group-assistant":
      return "助理 / Assistant";
    case "personal-assistant":
      return "超级助理 / Super Assistant";
  }
}
var DEFAULT_WAKE_WORDS = ["爱莉", "爱莉希雅", "昔涟", "elysia", "cyrene"];
var DEFAULT_SCHEDULE_PROMPT = "（定时唤醒）现在主动说一句话，像平常一样自然。";
var DEFAULT_MODE_PROMPTS = {
  chat: [
    "你正在通过 QQ 与真人对话：消息由 bot 转发而来，可能带引用上下文与群聊来源标记。",
    "回复要口语化、简短自然，像聊天；不必复述模式说明本身。",
    "工具调用结果照常汇报，不要向用户解释内部机制。",
    ""
  ].join("\n"),
  "group-assistant": [
    "你是一个群助理：消息来自 QQ 群聊转发（可能带发送者与群号标记）。",
    "面向群里多位成员发言，回复简洁得体；被点名时优先回应点名者。",
    "工具调用结果照常汇报；不确定时先问再做，不要臆测群成员意图。",
    ""
  ].join("\n"),
  "personal-assistant": [
    "你是一个超级助理：消息来自 QQ 私聊转发，服务对象是单一主人。",
    "可以主动安排与跟进事项；遇到需要其他会话/专门对话处理的任务，",
    "优先建议主人转交对应会话，而不是在本会话硬做完。",
    "工具调用结果照常汇报；回复自然、像私人助手。",
    ""
  ].join("\n")
};
var PERSONA_HEADER = "【人设】";
var promptFileCache = /* @__PURE__ */ new Map();
function resolveBindingPath(raw, env = process.env) {
  const p = raw.trim();
  if (p === "") return "";
  return isAbsolute(p) ? p : join(asOneHome(env), p);
}
function readPromptFile(path) {
  try {
    const st = statSync(path);
    const cached = promptFileCache.get(path);
    if (cached && cached.mtimeMs === st.mtimeMs) return cached.text;
    const text = readFileSync(path, "utf8").trim();
    promptFileCache.set(path, { mtimeMs: st.mtimeMs, text });
    return text;
  } catch {
    return "";
  }
}
function personaPrefixOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER}
${t}

`;
}
function modeDescKeyOf(mode) {
  if (mode === "group-assistant") return "bot.mode.assistant.desc";
  if (mode === "personal-assistant") return "bot.mode.super.desc";
  return `bot.mode.${mode}.desc`;
}
function modePersonaKeyOf(mode, bot = "dsh") {
  if (mode === "chat") return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
  return mode === "group-assistant" ? "bot.mode.assistant.persona" : "bot.mode.super.persona";
}
function personasDirOf(opts) {
  const injected = String(opts?.personasDir ?? "").trim();
  return injected !== "" ? injected : join(asOneHome(), "personas");
}
function modeDescTextOf(mode, opts) {
  const raw = String(opts?.settings?.(modeDescKeyOf(mode)) ?? "").trim();
  return raw !== "" ? raw : DEFAULT_MODE_PROMPTS[mode] ?? "";
}
function modePersonaPrefixOf(mode, opts) {
  const name = String(opts?.settings?.(modePersonaKeyOf(mode, opts?.bot ?? "dsh")) ?? "").trim();
  if (name === "") return "";
  return personaPrefixOf(readPromptFile(resolveBindingPath(join(personasDirOf(opts), name))));
}
function bindingPromptPrefixOf(binding, opts) {
  const customMode = binding.modePromptPath === void 0 ? void 0 : String(binding.modePromptPath).trim();
  const modeText = customMode === void 0 ? modeDescTextOf(binding.mode, opts) : customMode === "" ? "" : customMode.startsWith("mode:") ? DEFAULT_MODE_PROMPTS[customMode.slice(5)] ?? DEFAULT_MODE_PROMPTS[binding.mode] ?? "" : readPromptFile(resolveBindingPath(customMode));
  const modeSegment = modeText !== "" ? `【模式说明】
${modeText}

` : "";
  let personaSegment = "";
  if (binding.personaPath === void 0) {
    personaSegment = opts?.personaSegmentOverride !== void 0 ? opts.personaSegmentOverride : modePersonaPrefixOf(binding.mode, opts) || (opts?.globalPersonaPrefix?.() ?? "");
  } else if (binding.personaPath !== "") {
    personaSegment = personaPrefixOf(readPromptFile(resolveBindingPath(binding.personaPath)));
  }
  return modeSegment + personaSegment;
}
var AS_ONE_HOME_ENV = "AS_ONE_HOME";
var BINDINGS_ENV = "AS_ONE_BOT_BINDINGS";
function asOneHome(env = process.env) {
  const override = String(env[AS_ONE_HOME_ENV] ?? "").trim();
  return override !== "" ? override : join(homedir(), ".as-one");
}
function bindingsFilePath(env = process.env) {
  const override = String(env[BINDINGS_ENV] ?? "").trim();
  if (override !== "") return override;
  return join(asOneHome(env), "bot-bindings.json");
}
var BINDINGS_TEMPLATE = {
  _说明: [
    "as-one 的 QQ 路由 → DSH 会话绑定表（与 as-one.db / logs 同在 ~/.as-one）。",
    "改完保存即生效（按文件修改时间热读，无需重启）。",
    "route: private:<QQ号> 或 group:<群号>；未列出的聊天不会唤醒任何会话（消息直接丢弃）。",
    "session: DSH 会话 ID（可写前 8 位以上的唯一前缀）或会话标题；留空 = 该路由静默（未配置，不能唤醒/定时/跨会话，用户 m08493 定案）。",
    "mode: chat（聊天 / Chat：私聊视为 @ 全部唤醒；群聊需 @ 或命中唤醒词）| group-assistant（助理 / Assistant：群聊需 @ 或命中唤醒词）| personal-assistant（超级助理 / Super Assistant：私聊唤醒、群聊仅 @；旧值 assistant 按此档迁移）。",
    'wakeWords / schedule 可选；schedule 支持 "30m" 或 { "every": "30m", "prompt": "..." }。'
  ],
  _示例: {
    route: "private:<QQ号>",
    session: "session-xxxxxxxx（会话 ID 前缀或标题）",
    mode: "chat",
    wakeWords: ["爱莉", "爱莉希雅"],
    schedule: { every: "30m", prompt: "主动说一句话" }
  },
  bindings: []
};
function parseInterval(raw) {
  const text = String(raw ?? "").trim().toLowerCase();
  const match = /^(\d+(?:\.\d+)?)\s*(s|秒|m|分|h|时|d|天)?$/.exec(text);
  if (!match) return null;
  const value = Number(match[1]);
  if (!Number.isFinite(value) || value <= 0) return null;
  const unit = match[2] ?? "s";
  const factor = unit === "m" || unit === "分" ? 60 : unit === "h" || unit === "时" ? 3600 : unit === "d" || unit === "天" ? 86400 : 1;
  return Math.max(30, Math.round(value * factor));
}
function formatInterval(seconds) {
  if (seconds % 86400 === 0) return `${seconds / 86400} 天`;
  if (seconds % 3600 === 0) return `${seconds / 3600} 小时`;
  if (seconds % 60 === 0) return `${seconds / 60} 分钟`;
  return `${seconds} 秒`;
}
function parseWakeWords(raw) {
  const list = Array.isArray(raw) ? raw : typeof raw === "string" ? raw.split(/[,，、\s]+/) : [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of list) {
    const word = String(item ?? "").trim();
    if (word === "") continue;
    const lower = word.toLowerCase();
    if (seen.has(lower)) continue;
    seen.add(lower);
    out.push(word);
  }
  return out;
}
function matchWakeWord(text, words) {
  const haystack = String(text ?? "").toLowerCase();
  if (haystack.trim() === "") return "";
  let best = "";
  for (const word of words) {
    const needle = word.trim().toLowerCase();
    if (needle === "" || !haystack.includes(needle)) continue;
    if (needle.length > best.length) best = word;
  }
  return best;
}
function chatKeyOf(messageType, targetId) {
  return `${messageType}:${targetId}`;
}
function normalizeBindingFilePath(raw) {
  if (typeof raw !== "string") return void 0;
  const v = raw.trim();
  if (v === "") return "";
  if (isAbsolute(v)) return v;
  if (v === "." || v === ".." || v.startsWith("/") || v.startsWith(".")) return void 0;
  if (/[\\]/.test(v) || /\.\./.test(v)) return void 0;
  return v;
}
function targetOfRoute(route) {
  const match = /^(private|group):(.+)$/.exec(route);
  if (!match) return null;
  return { kind: match[1], id: match[2] };
}
function normalizeBinding(raw, index) {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) {
    return { binding: null, error: `bindings[${index}] 不是对象` };
  }
  const entry = raw;
  const route = String(entry.route ?? "").trim();
  const session = String(entry.session ?? "").trim();
  if (!/^(private|group):.+$/.test(route)) {
    return { binding: null, error: `bindings[${index}] route 必须是 private:<QQ号> 或 group:<群号>` };
  }
  const modeRaw = String(entry.mode ?? "").trim();
  const mode = modeRaw === "group-assistant" || modeRaw === "personal-assistant" || modeRaw === "assistant" ? modeRaw === "assistant" ? "personal-assistant" : modeRaw : "chat";
  const workspace = typeof entry.workspace === "string" ? entry.workspace.trim() : "";
  const wakeWords = parseWakeWords(entry.wakeWords);
  const personaPath = normalizeBindingFilePath(entry.personaPath);
  const modePromptPath = normalizeBindingFilePath(entry.modePromptPath);
  let schedule = null;
  const rawSchedule = entry.schedule;
  if (typeof rawSchedule === "string" && rawSchedule.trim() !== "") {
    const every = parseInterval(rawSchedule);
    if (every !== null) schedule = { everySeconds: every, prompt: DEFAULT_SCHEDULE_PROMPT };
  } else if (rawSchedule && typeof rawSchedule === "object" && !Array.isArray(rawSchedule)) {
    const obj = rawSchedule;
    const every = parseInterval(String(obj.every ?? ""));
    if (every !== null) {
      const prompt = typeof obj.prompt === "string" && obj.prompt.trim() !== "" ? obj.prompt.trim() : DEFAULT_SCHEDULE_PROMPT;
      schedule = { everySeconds: every, prompt };
    }
  }
  return {
    binding: {
      route,
      session,
      mode,
      ...workspace !== "" ? { workspace } : {},
      wakeWords,
      schedule,
      ...personaPath !== void 0 ? { personaPath } : {},
      ...modePromptPath !== void 0 ? { modePromptPath } : {}
    },
    error: ""
  };
}
function parseBindings(raw) {
  const errors = [];
  const bindings = [];
  if (raw === null || typeof raw !== "object") return { bindings, errors: ["绑定表不是对象"] };
  const list = raw.bindings;
  if (!Array.isArray(list)) return { bindings, errors: ["缺少 bindings 数组"] };
  list.forEach((item, index) => {
    const result = normalizeBinding(item, index);
    if (result.binding) bindings.push(result.binding);
    else errors.push(result.error);
  });
  return { bindings, errors };
}
var loadCache = /* @__PURE__ */ new Map();
function invalidateBindingsCache() {
  loadCache.clear();
}
function loadBindings(env = process.env) {
  const file = bindingsFilePath(env);
  let stat = null;
  try {
    stat = statSync(file);
  } catch {
    stat = null;
  }
  if (stat === null) {
    try {
      mkdirSync(dirname(file), { recursive: true });
      if (!existsSync(file)) writeFileSync(file, `${JSON.stringify(BINDINGS_TEMPLATE, null, 2)}
`, "utf8");
      stat = statSync(file);
    } catch {
      return { file, bindings: [], errors: [`无法创建绑定表 ${file}`] };
    }
  }
  const cached = loadCache.get(file);
  if (cached && cached.mtimeMs === stat.mtimeMs && cached.size === stat.size) return cached.result;
  let result;
  try {
    const parsed = JSON.parse(readFileSync(file, "utf8"));
    const { bindings, errors } = parseBindings(parsed);
    result = { file, bindings, errors };
  } catch (err) {
    result = { file, bindings: [], errors: [`解析失败：${err.message}`] };
  }
  loadCache.set(file, { mtimeMs: stat.mtimeMs, size: stat.size, result });
  return result;
}
function bindingFor(bindings, route) {
  return bindings.find((binding) => binding.route === route);
}
function isChatWakeMode(mode) {
  return mode === "chat" || mode === "group-assistant";
}
var resolveCache = {
  home: "",
  at: 0,
  ids: [],
  titles: /* @__PURE__ */ new Map(),
  /** 会话 → 工作区（projcache cwd 优先，回退 slug 解码；面板「工作区短名」用）。 */
  workspaces: /* @__PURE__ */ new Map()
};
function decodeWorkspaceSlug(slug) {
  let text = slug;
  if (text.startsWith("--")) text = text.slice(2);
  if (text.endsWith("--")) text = text.slice(0, -2);
  return text.replace(/~0020/g, " ");
}
function refreshSessionIndex(env) {
  const now = Date.now();
  const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
  if (resolveCache.home === home && now - resolveCache.at < 3e4) return;
  resolveCache.home = home;
  resolveCache.at = now;
  const ids = /* @__PURE__ */ new Set();
  const titles = /* @__PURE__ */ new Map();
  const slugOf = /* @__PURE__ */ new Map();
  try {
    const sessionsDir = join(home, "sessions");
    for (const slug of readdirSync(sessionsDir)) {
      const dir = join(sessionsDir, slug);
      let entries = [];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        if (name.startsWith("session-")) {
          ids.add(name);
          if (!slugOf.has(name)) slugOf.set(name, slug);
        }
      }
    }
  } catch {
  }
  const workspaces = /* @__PURE__ */ new Map();
  try {
    const projDir = join(home, "storages", "session_projcache", "sessions");
    for (const name of readdirSync(projDir)) {
      if (!name.endsWith(".json")) continue;
      const id = name.slice(0, -".json".length);
      ids.add(id);
      try {
        const record = JSON.parse(readFileSync(join(projDir, name), "utf8"));
        const raw = record?.record?.rows?.title;
        const title = typeof raw === "string" ? raw : typeof raw?.val === "string" ? raw.val : "";
        if (title.trim() !== "") titles.set(id, title.trim());
        const cwd = record?.record?.identity?.cwd;
        if (typeof cwd === "string" && cwd.trim() !== "") workspaces.set(id, cwd.trim());
      } catch {
      }
    }
  } catch {
  }
  for (const [id, slug] of slugOf) {
    if (workspaces.has(id)) continue;
    workspaces.set(id, decodeWorkspaceSlug(slug));
  }
  resolveCache.ids = [...ids];
  resolveCache.titles = titles;
  resolveCache.workspaces = workspaces;
}
function isSubagentSession(id, env = process.env) {
  const key = String(id ?? "").trim();
  if (key === "") return false;
  try {
    const dir = join(String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh"), "storages", "session_projcache", "sessions");
    const raw = readFileSync(join(dir, `${key}.json`), "utf8");
    const rec = JSON.parse(raw);
    return rec?.record?.rows?.subagent?.val?.identity !== void 0;
  } catch {
    return false;
  }
}
function searchSessions(query, env = process.env, limit = 20) {
  const want = String(query ?? "").trim().toLowerCase();
  if (want === "") return [];
  refreshSessionIndex(env);
  const entries = new Map(resolveCache.titles);
  for (const id of resolveCache.ids) if (!entries.has(id)) entries.set(id, "");
  const out = [];
  for (const [id, title] of entries) {
    const lowerTitle = title.toLowerCase();
    const lowerId = id.toLowerCase();
    let rank = 0;
    if (lowerTitle === want || lowerId === want) rank = 0;
    else if (lowerTitle.startsWith(want) || lowerId.startsWith(want)) rank = 1;
    else if (lowerTitle.includes(want) || lowerId.includes(want)) rank = 2;
    else continue;
    out.push({ id, title, workspace: resolveCache.workspaces.get(id) ?? "", rank });
  }
  out.sort((a, b) => a.rank - b.rank);
  return out.slice(0, Math.max(1, Math.min(100, limit))).map(({ id, title, workspace }) => ({ id, title, workspace }));
}
function resolveSessionRef(ref, env = process.env) {
  const want = String(ref ?? "").trim().replace(/^[`'"]+|[`'"]+$/g, "");
  if (want === "") return "";
  refreshSessionIndex(env);
  const lower = want.toLowerCase();
  const ids = resolveCache.ids;
  if (ids.includes(want)) return want;
  const prefixHits = ids.filter((id) => id.toLowerCase().startsWith(lower));
  if (prefixHits.length === 1) return prefixHits[0];
  const titleExact = [...resolveCache.titles.entries()].filter(([, title]) => title.toLowerCase() === lower);
  if (titleExact.length === 1) return titleExact[0][0];
  const titlePart = [...resolveCache.titles.entries()].filter(([, title]) => title.toLowerCase().includes(lower));
  if (titlePart.length === 1) return titlePart[0][0];
  return "";
}
function sessionTitleOf(id, env = process.env) {
  const want = String(id ?? "").trim();
  if (want === "") return "";
  refreshSessionIndex(env);
  return resolveCache.titles.get(want) ?? "";
}

export {
  modeDisplayName,
  DEFAULT_WAKE_WORDS,
  bindingPromptPrefixOf,
  BINDINGS_ENV,
  asOneHome,
  bindingsFilePath,
  BINDINGS_TEMPLATE,
  formatInterval,
  matchWakeWord,
  chatKeyOf,
  targetOfRoute,
  normalizeBinding,
  parseBindings,
  invalidateBindingsCache,
  loadBindings,
  bindingFor,
  isChatWakeMode,
  isSubagentSession,
  searchSessions,
  resolveSessionRef,
  sessionTitleOf
};
//# sourceMappingURL=chunk-SH36RNUS.js.map
