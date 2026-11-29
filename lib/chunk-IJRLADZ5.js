// src/bot-routing-config.ts
var ASSISTANT_ROUTES_SETTING_KEY = "bot.tier.assistantRoutes";
var DISABLED_WAKEUP_ROUTES_SETTING_KEY = "bot.wakeup.disabledRoutes";
function parseRouteEntry(raw) {
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") return null;
    const m = /^(private|group):(.+)$/.exec(text);
    if (m) return { scope: m[1], id: m[2].trim() };
    return /^\d+$/.test(text) ? { scope: "private", id: text } : null;
  }
  if (raw && typeof raw === "object") {
    const obj = raw;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!id) return null;
    const scope = obj.scope === "group" ? "group" : "private";
    return { scope, id };
  }
  return null;
}
function readConfiguredRoutes(read, key) {
  const text = read(key);
  if (text === null || text === void 0 || String(text).trim() === "") return [];
  try {
    const parsed = JSON.parse(String(text));
    if (!Array.isArray(parsed)) return [];
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const raw of parsed) {
      const entry = parseRouteEntry(raw);
      if (!entry) continue;
      const k = `${entry.scope}:${entry.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

// src/bot-channel-service.ts
function botTierSettingKey(scope, id) {
  return `bot.tier.${scope}.${id}`;
}
function parseBotTier(value) {
  return value === "assistant" ? "assistant" : "chat";
}
var GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";
var OWNER_QQ_SETTING_KEY = "bot.owner.qq";
var DEFAULT_OWNER_QQ = "3187192488";
function botWakeupEnabledSettingKey(scope, id) {
  return `bot.wakeup.enabled.${scope}.${id}`;
}
var SEED_DISABLED_WAKEUPS = {
  private: [],
  group: []
};
function parseEnabledFlag(value, fallback = true) {
  if (value === null || value === void 0 || String(value).trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
}
function isWakeupEnabledFor(scope, id, read) {
  if (!parseEnabledFlag(read(GLOBAL_WAKEUP_SETTING_KEY))) return false;
  const explicit = read(botWakeupEnabledSettingKey(scope, id));
  if (explicit !== null && explicit !== void 0 && String(explicit).trim() !== "") {
    return parseEnabledFlag(explicit);
  }
  const disabled = readConfiguredRoutes(read, DISABLED_WAKEUP_ROUTES_SETTING_KEY);
  if (disabled.some((entry) => entry.scope === scope && entry.id === id)) return false;
  return !SEED_DISABLED_WAKEUPS[scope].includes(id);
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
  ASSISTANT_ROUTES_SETTING_KEY,
  DISABLED_WAKEUP_ROUTES_SETTING_KEY,
  readConfiguredRoutes,
  botTierSettingKey,
  parseBotTier,
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  botWakeupEnabledSettingKey,
  SEED_DISABLED_WAKEUPS,
  parseEnabledFlag,
  isWakeupEnabledFor,
  handoffOnce
};
//# sourceMappingURL=chunk-IJRLADZ5.js.map
