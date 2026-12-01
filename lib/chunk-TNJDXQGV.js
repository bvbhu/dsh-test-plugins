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
function normalizeArg(raw) {
  return String(raw ?? "").replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 65248)).replace(/^[\s"'“”‘’`\[\]【】「」『』（）()]+|[\s"'“”‘’`\]】」』（）()]+$/g, "").trim();
}
function parseBindingCommand(text) {
  const raw = normalizeArg(text);
  if (!raw.startsWith("#")) return { kind: "none" };
  const body = raw.slice(1).trim();
  const lower = body.toLowerCase();
  if (lower === "解绑" || lower === "unbind") return { kind: "unbind" };
  if (lower === "状态" || lower === "status") return { kind: "status" };
  if (lower === "绑定" || lower === "bind") return { kind: "bind", sessionRef: "" };
  const m = body.match(/^(?:绑定|bind)[\s:：]+(.+)$/i);
  if (m?.[1]) return { kind: "bind", sessionRef: normalizeArg(m[1]) };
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
    if (kind !== "private" && kind !== "group") continue;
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
    targets.map((t) => {
      const out = { kind: t.kind, id: String(t.id ?? "").trim() };
      if (typeof t.remark === "string" && t.remark.trim() !== "") out.remark = t.remark.trim();
      return out;
    })
  );
}

export {
  OWNER_OPENID_SETTING_KEY,
  NOTIFY_OPENIDS_SETTING_KEY,
  isBindingCredentialValid,
  parseBindingCommand,
  parseStoredNotifyTargets,
  resolveNotifyOpenId,
  frameRoute,
  renderNotifyTargets
};
//# sourceMappingURL=chunk-TNJDXQGV.js.map
