// src/bot-notice-store.ts
var lastNotice = /* @__PURE__ */ new Map();
function rememberNoticeSession(routeKey, sessionId) {
  const key = String(routeKey ?? "").trim();
  const sid = String(sessionId ?? "").trim();
  if (key === "" || sid === "") return;
  lastNotice.set(key, sid);
}
function noticeSessionOf(routeKey) {
  return lastNotice.get(String(routeKey ?? "").trim()) ?? "";
}
function clearNoticeSessions() {
  lastNotice.clear();
}

export {
  rememberNoticeSession,
  noticeSessionOf,
  clearNoticeSessions
};
//# sourceMappingURL=chunk-AH7A7IG2.js.map
