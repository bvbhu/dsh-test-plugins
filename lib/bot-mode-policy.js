import {
  loadBindings,
  resolveSessionRef
} from "./chunk-KU6KS44H.js";

// src/bot-mode-policy-row.ts
var name = "@bvbhu/as-one/bot-mode-policy";
var inject = ["tools"];
var CHAT_DENY_TOOLS = ["search_sessions", "deliver_message", "send_to_session", "read_session", "qq_recent_history"];
var MODE_DENY = {
  chat: CHAT_DENY_TOOLS,
  "group-assistant": [],
  "personal-assistant": []
};
function sessionIdOf(exec) {
  const agent = exec?.agent;
  const id = agent?.session?.header?.id;
  return typeof id === "string" ? id : "";
}
function modeOfSession(sessionId) {
  const { bindings } = loadBindings();
  const hit = bindings.find((binding) => binding.session === sessionId) ?? bindings.find((binding) => resolveSessionRef(binding.session) === sessionId);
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
    return `当前会话是「聊天档」机器人，不开放跨会话工具「${toolName}」——直接和用户对话即可。`;
  });
}
export {
  apply,
  inject,
  name
};
//# sourceMappingURL=bot-mode-policy.js.map
