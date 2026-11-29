// src/bot-channel-service.ts
var GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";
var OWNER_QQ_SETTING_KEY = "bot.owner.qq";
var DEFAULT_OWNER_QQ = "3187192488";
var NOTIFY_QQ_SETTING_KEY = "bot.notify.qq";
var NOTIFY_TARGETS_SETTING_KEY = "bot.notify.targets";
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

export {
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  parseNotifyTargets,
  parseEnabledFlag,
  handoffOnce
};
//# sourceMappingURL=chunk-WE2BMOOP.js.map
