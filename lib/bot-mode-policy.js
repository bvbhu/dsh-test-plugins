import {
  loadBindings,
  modeDisplayName,
  resolveSessionRef
} from "./chunk-6BOW75NN.js";

// src/bot-mode-policy-row.ts
var name = "@bvbhu/as-one/bot-mode-policy";
var inject = ["tools"];
var CHAT_DENY_TOOLS = ["search_sessions", "deliver_message", "send_to_session", "read_session", "qq_recent_history"];
var GROUP_ASSISTANT_DENY_TOOLS = ["send_to_session", "read_session"];
var MODE_DENY = {
  chat: CHAT_DENY_TOOLS,
  "group-assistant": GROUP_ASSISTANT_DENY_TOOLS,
  "personal-assistant": []
};
function sessionIdOf(exec) {
  const agent = exec?.agent;
  const id = agent?.session?.header?.id;
  return typeof id === "string" ? id : "";
}
function modeOfSession(sessionId) {
  const { bindings } = loadBindings();
  const hit = bindings.find((binding) => binding.session.trim() !== "" && binding.session === sessionId) ?? bindings.find((binding) => binding.session.trim() !== "" && resolveSessionRef(binding.session) === sessionId);
  return hit?.mode;
}
function apply(ctx) {
  const services = ctx;
  if (!services?.tools?.guard) return;
  services.tools.guard((exec) => {
    const sessionId = sessionIdOf(exec);
    if (sessionId === "") return void 0;
    const mode = modeOfSession(sessionId);
    if (mode === void 0) return void 0;
    const denied = MODE_DENY[mode];
    if (denied.length === 0) return void 0;
    const toolName = exec.name;
    if (typeof toolName !== "string" || !denied.includes(toolName)) return void 0;
    const label = modeDisplayName(mode);
    if (mode === "chat") {
      return `当前会话是「${label}」机器人，不开放跨会话工具「${toolName}」——直接和用户对话即可。`;
    }
    return `当前会话是「${label}」机器人，不开放跨会话工具「${toolName}」——跨会话工具仅「超级助理 / Super Assistant」可用。`;
  });
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=bot-mode-policy.js.map
