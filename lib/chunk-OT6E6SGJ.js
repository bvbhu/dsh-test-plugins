// src/bot-bindings.ts
import { closeSync, existsSync, mkdirSync, openSync, readdirSync, readFileSync, readSync, statSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, isAbsolute, join } from "node:path";
import * as nodeZlib from "node:zlib";
var DEFAULT_WAKE_WORDS = ["爱莉", "爱莉希雅", "昔涟", "elysia", "cyrene"];
var DEFAULT_SCHEDULE_PROMPT = "（定时唤醒）现在主动说一句话，像平常一样自然。";
var DEFAULT_MODE_PROMPT = [
  "你正在通过 QQ 与真人对话：消息由 bot 转发而来，可能带引用上下文与群聊来源标记。",
  "回复要口语化、简短自然，像聊天；不必复述模式说明本身。",
  "工具调用结果照常汇报，不要向用户解释内部机制。",
  ""
].join("\n");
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
function bindingPromptPrefixOf(binding, opts) {
  const customMode = binding.modePromptPath === void 0 ? void 0 : String(binding.modePromptPath).trim();
  const modeText = customMode === void 0 ? DEFAULT_MODE_PROMPT : customMode === "" ? "" : readPromptFile(resolveBindingPath(customMode));
  const modeSegment = modeText !== "" ? `【模式说明】
${modeText}

` : "";
  let personaSegment = "";
  if (binding.personaPath === void 0) {
    personaSegment = opts?.personaSegmentOverride ?? (opts?.globalPersonaPrefix?.() ?? "");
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
    "唤醒规则：私聊视为 @ 全部唤醒；群聊需 @ 或命中唤醒词；schedule 另计。",
    'wakeWords / schedule 可选；schedule 支持 "30m" 或 { "every": "30m", "prompt": "..." }。'
  ],
  _示例: {
    route: "private:<QQ号>",
    session: "session-xxxxxxxx（会话 ID 前缀或标题）",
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
      ...workspace !== "" ? { workspace } : {},
      // 自动建会话标记（bot-chat 的 autoBindAndDeliver 写 true）：长任务回执判据用。
      ...entry.auto === true ? { auto: true } : {},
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
function upsertBinding(route, sessionId, env = process.env, auto = false) {
  const key = String(route ?? "").trim();
  const session = String(sessionId ?? "").trim();
  if (!/^(private|group):.+$/.test(key)) return { ok: false, error: `route 无效：${key}` };
  if (session === "") return { ok: false, error: "session 不能为空" };
  const file = bindingsFilePath(env);
  let doc = { ...BINDINGS_TEMPLATE };
  if (existsSync(file)) {
    try {
      const parsed = JSON.parse(readFileSync(file, "utf8"));
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
        doc = { ...parsed };
      } else {
        return { ok: false, error: `绑定表结构不是对象，未写入 ${file}` };
      }
    } catch (err) {
      return { ok: false, error: `绑定表解析失败（不覆盖）：${err.message}` };
    }
  }
  const rows = Array.isArray(doc.bindings) ? doc.bindings.filter((row) => !!row && typeof row === "object" && !Array.isArray(row)) : [];
  const kept = [];
  let previous;
  for (const row of rows) {
    if (String(row.route ?? "").trim() === key) {
      previous ??= row;
      continue;
    }
    kept.push(row);
  }
  kept.push({
    wakeWords: [],
    schedule: null,
    ...previous ?? {},
    route: key,
    session,
    ...auto ? { auto: true } : {}
  });
  try {
    mkdirSync(dirname(file), { recursive: true });
    writeFileSync(file, `${JSON.stringify({ ...doc, bindings: kept }, null, 2)}
`, "utf8");
    invalidateBindingsCache();
    return { ok: true };
  } catch (err) {
    return { ok: false, error: `绑定表写入失败：${err.message}` };
  }
}
var resolveCache = {
  home: "",
  at: 0,
  ids: [],
  titles: /* @__PURE__ */ new Map(),
  /** 会话 → 工作区（projcache cwd 优先，回退 slug 解码；面板「工作区短名」用）。 */
  workspaces: /* @__PURE__ */ new Map(),
  /** 会话 → 最后活跃时间（会话日志 mtime，毫秒）；`/列表` 按它倒序。 */
  updatedAt: /* @__PURE__ */ new Map(),
  /** `/列表` 可见子集（已排除子代理 / 已归档 / as-one 自建 `qq-*`）。 */
  visibleIds: [],
  /** 磁盘上判定为「子代理」的会话（projcache identity 优先，缺条目时读会话头兜底）。 */
  subagentIds: /* @__PURE__ */ new Set(),
  /**
   * 磁盘上出现过的**全部**会话工作区（含已归档/子代理/qq-*）。
   * 与 `workspaces`（只含可见会话）分开：`listWorkspaces` 是一键创建会话的「选位置」
   * 数据源，工作区里只要还有任何会话（哪怕都归档了）就该能选到，不能因为过滤而消失。
   */
  allWorkspaces: []
};
function dshHomeOf(env) {
  return String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
}
var SESSION_LOG_RE = /^session(?:\.v\d+)?\.jsonl(?:\.zstd)?$/;
var LEGACY_FLAT_LOG_RE = /^(.+)\.jsonl(?:\.zstd)?$/;
function decodeSessionDirName(name) {
  return name.replace(/~([0-9A-Fa-f]{4})/g, (_all, hex) => String.fromCharCode(parseInt(hex, 16)));
}
function readArchivedSessionIds(home) {
  const out = /* @__PURE__ */ new Set();
  try {
    const raw = JSON.parse(readFileSync(join(home, "storages", "workspace.json"), "utf8"));
    const list = raw?.global?.archivedSessionIds;
    if (Array.isArray(list)) {
      for (const id of list) if (typeof id === "string" && id.trim() !== "") out.add(id.trim());
    }
  } catch {
  }
  return out;
}
function readSessionHeaderFlags(target) {
  const decode = (buf) => {
    if (!target.endsWith(".zstd")) return buf.toString("utf8");
    const dec = nodeZlib.zstdDecompressSync;
    if (typeof dec !== "function") return null;
    try {
      return dec(buf).toString("utf8");
    } catch {
      return null;
    }
  };
  const parse = (text) => {
    const nl = text.indexOf("\n");
    const first = nl >= 0 ? text.slice(0, nl) : text;
    try {
      const h = JSON.parse(first);
      if (h?.type !== "session") return null;
      const depth = typeof h.delegationDepth === "number" ? h.delegationDepth : 0;
      return {
        subagent: h.origin === "subagent" || depth > 0,
        ...typeof h.cwd === "string" && h.cwd.trim() !== "" ? { cwd: h.cwd.trim() } : {}
      };
    } catch {
      return null;
    }
  };
  try {
    const size = statSync(target).size;
    const fd = openSync(target, "r");
    try {
      const head = Buffer.alloc(Math.min(size, 1 << 20));
      readSync(fd, head, 0, head.length, 0);
      const text2 = decode(head);
      if (text2 !== null) {
        const parsed = parse(text2);
        if (parsed !== null) return parsed;
      }
    } finally {
      closeSync(fd);
    }
    const text = decode(readFileSync(target));
    return text === null ? null : parse(text);
  } catch {
    return null;
  }
}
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
  const disk = /* @__PURE__ */ new Map();
  try {
    const sessionsDir = join(home, "sessions");
    for (const slug of readdirSync(sessionsDir)) {
      let entries = [];
      try {
        entries = readdirSync(join(sessionsDir, slug), { withFileTypes: true }).map((e) => ({
          name: e.name,
          isDir: e.isDirectory(),
          isFile: e.isFile()
        }));
      } catch {
        continue;
      }
      for (const entry of entries) {
        const full = join(sessionsDir, slug, entry.name);
        if (entry.isDir) {
          let updatedAt2 = 0;
          let logPath = "";
          try {
            for (const file of readdirSync(full)) {
              if (!SESSION_LOG_RE.test(file)) continue;
              const candidate = join(full, file);
              const mtime = statSync(candidate).mtimeMs;
              if (logPath === "" || mtime >= updatedAt2) {
                logPath = candidate;
                updatedAt2 = mtime;
              }
            }
          } catch {
          }
          const id2 = decodeSessionDirName(entry.name);
          if (!disk.has(id2)) disk.set(id2, { slug, logPath, updatedAt: updatedAt2 });
          continue;
        }
        if (!entry.isFile) continue;
        const legacy = LEGACY_FLAT_LOG_RE.exec(entry.name);
        const id = legacy !== null ? legacy[1] : entry.name;
        if (id === "" || id.startsWith(".")) continue;
        if (!disk.has(id)) {
          disk.set(id, { slug, logPath: full, updatedAt: statSync(full).mtimeMs });
        }
      }
    }
  } catch {
  }
  const archived = readArchivedSessionIds(home);
  const titles = /* @__PURE__ */ new Map();
  const workspaces = /* @__PURE__ */ new Map();
  const subagentIds = /* @__PURE__ */ new Set();
  const projDir = join(home, "storages", "session_projcache", "sessions");
  for (const [id, info] of disk) {
    let rec;
    let hasRecord = false;
    try {
      rec = JSON.parse(readFileSync(join(projDir, `${id}.json`), "utf8"));
      hasRecord = true;
    } catch {
      hasRecord = false;
    }
    if (hasRecord) {
      const record = rec?.record;
      const rawTitle = record?.rows?.title;
      const title = typeof rawTitle === "string" ? rawTitle : rawTitle?.val;
      if (typeof title === "string" && title.trim() !== "") titles.set(id, title.trim());
      const cwd = record?.identity?.cwd;
      if (typeof cwd === "string" && cwd.trim() !== "") workspaces.set(id, cwd.trim());
      const subVal = record?.rows?.subagent?.val;
      if (subVal?.identity !== void 0) subagentIds.add(id);
      continue;
    }
    if (info.logPath === "") continue;
    const header = readSessionHeaderFlags(info.logPath);
    if (header === null) continue;
    if (header.subagent) subagentIds.add(id);
    if (header.cwd !== void 0 && !workspaces.has(id)) workspaces.set(id, header.cwd);
  }
  const allIds = [];
  const visibleIds = [];
  const keptTitles = /* @__PURE__ */ new Map();
  const keptWorkspaces = /* @__PURE__ */ new Map();
  const updatedAt = /* @__PURE__ */ new Map();
  const allWorkspaces = /* @__PURE__ */ new Set();
  for (const [id, info] of disk) {
    const workspace = workspaces.get(id) ?? decodeWorkspaceSlug(info.slug);
    if (workspace !== "") {
      allWorkspaces.add(workspace);
      keptWorkspaces.set(id, workspace);
    }
    const title = titles.get(id);
    if (title !== void 0) keptTitles.set(id, title);
    updatedAt.set(id, info.updatedAt);
    allIds.push(id);
    if (id.startsWith("qq-")) continue;
    if (archived.has(id)) continue;
    if (subagentIds.has(id)) continue;
    visibleIds.push(id);
  }
  resolveCache.ids = allIds;
  resolveCache.visibleIds = visibleIds;
  resolveCache.titles = keptTitles;
  resolveCache.workspaces = keptWorkspaces;
  resolveCache.updatedAt = updatedAt;
  resolveCache.subagentIds = subagentIds;
  resolveCache.allWorkspaces = [...allWorkspaces].sort((a, b) => a.localeCompare(b));
}
function isSubagentSession(id, env = process.env) {
  const key = String(id ?? "").trim();
  if (key === "") return false;
  refreshSessionIndex(env);
  if (resolveCache.subagentIds.has(key)) return true;
  try {
    const dir = join(dshHomeOf(env), "storages", "session_projcache", "sessions");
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
function listAllSessions(env = process.env) {
  refreshSessionIndex(env);
  const out = [];
  for (const id of resolveCache.visibleIds) {
    const title = resolveCache.titles.get(id) ?? "";
    out.push({
      id,
      title,
      workspace: resolveCache.workspaces.get(id) ?? "",
      updatedAt: resolveCache.updatedAt.get(id) ?? 0
    });
  }
  out.sort((a, b) => {
    const at = a.updatedAt ?? 0;
    const bt = b.updatedAt ?? 0;
    if (bt !== at) return bt - at;
    const atitle = a.title.trim();
    const btitle = b.title.trim();
    if (atitle !== btitle) return atitle.localeCompare(btitle);
    return a.id.localeCompare(b.id);
  });
  return out;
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
  upsertBinding,
  isSubagentSession,
  searchSessions,
  listAllSessions,
  resolveSessionRef,
  sessionTitleOf
};
//# sourceMappingURL=chunk-OT6E6SGJ.js.map
