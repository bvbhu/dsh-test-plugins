import {
  asOneHome
} from "./chunk-ZHVRSOMF.js";

// src/bot-chat-workspace.ts
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
var CHAT_WORKSPACE_KEY = "bot.chat.workspace";
var LEGACY_CHAT_WORKSPACE_KEY = "bot.mhy.workspace";
function resolveChatWorkspace(read) {
  const fresh = String(read(CHAT_WORKSPACE_KEY) ?? "").trim();
  if (fresh !== "") return fresh;
  return String(read(LEGACY_CHAT_WORKSPACE_KEY) ?? "").trim();
}
function workspaceDirFor(root, bot = "dsh") {
  const base = String(root ?? "").trim().replace(/[\\/]+$/u, "");
  if (base === "") return "";
  return join(base, bot === "yunzai" ? "yunzai" : "dsh");
}
function autoSessionsFilePath(env = process.env) {
  return join(asOneHome(env), "bot-auto-sessions.json");
}
function readAutoSessionsFile(env = process.env) {
  try {
    const raw = JSON.parse(readFileSync(autoSessionsFilePath(env), "utf8"));
    if (!raw || typeof raw !== "object" || Array.isArray(raw)) return {};
    const out = {};
    for (const [key, value] of Object.entries(raw)) {
      if (key.trim() === "") continue;
      if (typeof value === "string") {
        const sid = value.trim();
        if (sid !== "") out[key] = { sessionId: sid };
        continue;
      }
      const entry = value;
      if (entry && typeof entry.sessionId === "string") {
        const sid = entry.sessionId.trim();
        if (sid !== "") out[key] = { ...entry, sessionId: sid };
      }
    }
    return out;
  } catch {
    return {};
  }
}
function writeAutoSessionsFile(entries, env = process.env) {
  const file = autoSessionsFilePath(env);
  mkdirSync(dirname(file), { recursive: true });
  writeFileSync(file, JSON.stringify(entries, null, 2), "utf8");
}
function head8(id) {
  const s = String(id ?? "").trim();
  return s.length <= 8 ? s : s.slice(0, 8);
}
function autoSessionTitleOf(key, args) {
  const raw = String(key ?? "").trim();
  const sep = raw.indexOf(":");
  const kind = sep >= 0 ? raw.slice(0, sep) : "";
  const id = sep >= 0 ? raw.slice(sep + 1) : raw;
  const nick = String(args.nick ?? "").trim();
  const qqNumber = args.bot === "yunzai" ? id : "";
  if (kind === "group") {
    if (qqNumber !== "") return `群(${qqNumber})`;
    return nick !== "" ? nick : `群${head8(id)}`;
  }
  if (qqNumber !== "") return nick !== "" ? `${nick}(${qqNumber})` : `${id}(${qqNumber})`;
  return nick !== "" ? nick : `私聊${head8(id)}`;
}

export {
  resolveChatWorkspace,
  workspaceDirFor,
  readAutoSessionsFile,
  writeAutoSessionsFile,
  autoSessionTitleOf
};
//# sourceMappingURL=chunk-SMQWL43H.js.map
