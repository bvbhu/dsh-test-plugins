// src/bot-channel-service.ts
var GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";
var OWNER_QQ_SETTING_KEY = "bot.owner.qq";
var DEFAULT_OWNER_QQ = "3187192488";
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
  parseEnabledFlag,
  handoffOnce
};
//# sourceMappingURL=chunk-5XK4M56J.js.map
