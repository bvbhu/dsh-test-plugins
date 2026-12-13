import {
  asOneHome
} from "./chunk-YE5QYI36.js";

// src/bot-channel-service.ts
var GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";
var OWNER_QQ_SETTING_KEY = "bot.owner.qq";
var DEFAULT_OWNER_QQ = "3187192488";
var NOTIFY_QQ_SETTING_KEY = "bot.notify.qq";
var NOTIFY_TARGETS_SETTING_KEY = "bot.notify.targets";
var COMMAND_PANEL_SETTING_KEY = "bot.commandpanel.enabled";
function parseNotifyTargets(rawTargets, rawSingle, rawLegacy, fallbackQQ = DEFAULT_OWNER_QQ) {
  const parseList = (raw) => {
    if (raw === null || raw === void 0) return null;
    const text = String(raw).trim();
    if (text === "") return null;
    let parsed;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed)) return null;
    const out = [];
    let droppedGroups = 0;
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item;
      const kind = rec.kind;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      if (kind === "group") {
        droppedGroups += 1;
        continue;
      }
      if (kind !== "private") continue;
      if (id === "") continue;
      const target = { kind, id };
      if (typeof rec.remark === "string" && rec.remark.trim() !== "") target.remark = rec.remark.trim();
      out.push(target);
    }
    if (out.length === 0 && droppedGroups > 0) return null;
    return out;
  };
  const fromList = parseList(rawTargets);
  if (fromList !== null) return fromList;
  const single = String(rawSingle ?? "").trim();
  if (single !== "") return [{ kind: "private", id: single }];
  const legacy = String(rawLegacy ?? "").trim();
  if (legacy !== "") return [{ kind: "private", id: legacy }];
  return [{ kind: "private", id: fallbackQQ }];
}
function parseEnabledFlag(value, fallback = true) {
  if (value === null || value === void 0 || String(value).trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
}
function handoffOnce(agent, message) {
  const a = agent;
  if (!a || typeof a !== "object") return;
  if (typeof a.steer === "function") {
    a.steer(message);
    return;
  }
  if (typeof a.followup === "function") {
    a.followup(message);
  }
}

// src/bot-notify-binding.ts
var OWNER_OPENID_SETTING_KEY = "bot.owner.openid";
var NOTIFY_OPENIDS_SETTING_KEY = "bot.notify.openids";
function isBindingCredentialValid(raw, env = process.env) {
  const expected = String(env.one_api_key ?? env.ONE_API_KEY ?? "").trim();
  if (expected === "") return false;
  const actual = String(raw ?? "").trim();
  if (actual === "") return false;
  if (actual.length !== expected.length) return false;
  let diff = 0;
  for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
  return diff === 0;
}
var GROUP_BIND_CONFIRM_TTL_MS = 3e5;
var GROUP_BIND_REFUSAL_WORDS = /* @__PURE__ */ new Set([
  "拒绝",
  "取消",
  "否",
  "不",
  "不要",
  "拒绝绑定",
  "cancel",
  "no",
  "reject"
]);
function isGroupBindRefusal(text) {
  return GROUP_BIND_REFUSAL_WORDS.has(String(text ?? "").trim().toLowerCase());
}
function buildGroupBindConfirmText(groupOpenId, sessionId) {
  return [
    "🔐 群绑定请求",
    `群 openid：${groupOpenId}`,
    `会话：${sessionId}`,
    "请回复本消息确认绑定（回复任意内容，拒绝请回复「拒绝」）"
  ].join("\n");
}
function normalizeArg(raw) {
  return String(raw ?? "").replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248)).replace(/^[\s"'“”‘’`\[\]【】「」『』（）()]+|[\s"'“”‘’`\]】」』（）()]+$/g, "").trim();
}
function splitSessionRef(text) {
  const raw = String(text ?? "").trim();
  const m = raw.match(
    /^(session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})([\s:：]*)([\s\S]*)$/i
  );
  if (!m) return { id: "", rest: raw };
  if (/^[0-9a-z_-]/i.test(raw.slice(m[1].length))) return { id: "", rest: raw };
  return { id: m[1], rest: m[3] };
}
function parseBindingCommand(text) {
  const original = String(text ?? "").trim();
  const normalized = normalizeArg(original);
  if (!(normalized.startsWith("/") || normalized.startsWith("／") || normalized.startsWith("#") || normalized.startsWith("＃"))) {
    return { kind: "none" };
  }
  const body = original.slice(1).trim();
  const normalizedBody = normalized.slice(1).trim();
  if (body === "") return { kind: "none" };
  const lower = normalizedBody.toLowerCase();
  if (lower === "总结" || lower === "summary") return { kind: "summary", ref: "" };
  const summaryMatch = normalizedBody.match(/^(?:总结|summary)[\s:：]+(.+)$/i);
  if (summaryMatch?.[1]) return { kind: "summary", ref: normalizeArg(summaryMatch[1]) };
  if (lower === "绑定" || lower === "bind") return { kind: "bind", sessionRef: "" };
  const m = normalizedBody.match(/^(?:绑定|bind)[\s:：]+(.+)$/i);
  if (m?.[1]) return { kind: "bind", sessionRef: normalizeArg(m[1]) };
  if (lower === "列表") return { kind: "list", page: 1 };
  const listMatch = normalizedBody.match(/^(?:列表)[\s:：]+(.+)$/i);
  if (listMatch?.[1]) {
    const n = Number.parseInt(normalizeArg(listMatch[1]), 10);
    return { kind: "list", page: Number.isFinite(n) && n > 0 ? n : 1 };
  }
  if (lower === "追问") return { kind: "deliver", sessionRef: "", rest: "" };
  const deliverMatch = body.match(/^(?:追问)[\s:：]+([\s\S]+)$/i);
  if (deliverMatch?.[1]) {
    const split = splitSessionRef(deliverMatch[1]);
    return { kind: "deliver", sessionRef: split.id, rest: split.rest };
  }
  if (lower === "开启通知" || lower === "通知开" || lower === "通知开启") {
    return { kind: "notify", action: "on" };
  }
  if (lower === "关闭通知" || lower === "通知关" || lower === "通知关闭") {
    return { kind: "notify", action: "off" };
  }
  if (lower === "通知" || lower === "notify") return { kind: "notify", action: "list" };
  const notifyAction = normalizedBody.match(/^(?:通知|notify)[\s:：]*(开|关|on|off)$/i);
  if (notifyAction?.[1]) {
    const action = notifyAction[1].toLowerCase();
    return { kind: "notify", action: action === "开" || action === "on" ? "on" : "off" };
  }
  return { kind: "none" };
}
function parseStoredNotifyTargets(raw) {
  if (raw === null || raw === void 0) return null;
  const text = String(raw).trim();
  if (text === "") return null;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return null;
  }
  if (!Array.isArray(parsed)) return null;
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object" || Array.isArray(item)) continue;
    const rec = item;
    const kind = rec.kind;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (kind !== "private") continue;
    if (id === "") continue;
    const target = { kind, id };
    if (typeof rec.remark === "string" && rec.remark.trim() !== "") target.remark = rec.remark.trim();
    out.push(target);
  }
  return out;
}
function resolveNotifyOpenId(target, map) {
  const id = String(target.id ?? "").trim();
  if (id === "") return null;
  if (!/^\d+$/.test(id)) return id;
  const openId = String(map[id] ?? "").trim();
  return openId === "" ? null : openId;
}
function frameRoute(messageType, targetId, userId) {
  const kind = messageType === "group" ? "group" : "private";
  const id = kind === "group" ? String(targetId ?? "") : String(userId || targetId || "");
  return `${kind}:${id}`;
}
function renderNotifyTargets(targets) {
  return JSON.stringify(
    targets.filter((t) => t.kind === "private").map((t) => {
      const out = { kind: "private", id: String(t.id ?? "").trim() };
      if (typeof t.remark === "string" && t.remark.trim() !== "") out.remark = t.remark.trim();
      return out;
    })
  );
}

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
  if (bot === "yunzai") return "";
  return String(root ?? "").trim().replace(/[\\/]+$/u, "");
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
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  COMMAND_PANEL_SETTING_KEY,
  parseNotifyTargets,
  parseEnabledFlag,
  handoffOnce,
  OWNER_OPENID_SETTING_KEY,
  NOTIFY_OPENIDS_SETTING_KEY,
  isBindingCredentialValid,
  GROUP_BIND_CONFIRM_TTL_MS,
  isGroupBindRefusal,
  buildGroupBindConfirmText,
  splitSessionRef,
  parseBindingCommand,
  parseStoredNotifyTargets,
  resolveNotifyOpenId,
  frameRoute,
  renderNotifyTargets,
  resolveChatWorkspace,
  workspaceDirFor,
  readAutoSessionsFile,
  writeAutoSessionsFile,
  autoSessionTitleOf
};
//# sourceMappingURL=chunk-6RBRESYQ.js.map
