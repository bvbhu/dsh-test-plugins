// src/bot-session-host.ts
import { resolve } from "node:path";
function workspaceMainDirectoryOf(ws, environments) {
  const direct = typeof ws.path === "string" ? ws.path.trim() : "";
  if (direct !== "") return direct;
  const envId = ws.defaultEnvironmentId;
  if (typeof envId === "string" && envId !== "" && environments && typeof environments.mainDirectory === "function") {
    try {
      const dir = environments.mainDirectory(envId);
      if (typeof dir === "string" && dir.trim() !== "") return dir;
    } catch {
    }
  }
  return void 0;
}
function listWorkspaceEntries(list, environments) {
  const out = [];
  for (const ws of list()) {
    const path = workspaceMainDirectoryOf(ws, environments);
    if (path === void 0) continue;
    out.push({ id: ws.id, name: ws.title, path });
  }
  return out;
}
async function createBotSessionViaHost(a, deps) {
  if (!deps.createSession) {
    return { ok: false, error: "会话创建能力不可用：宿主未注入 sessionController" };
  }
  const rawPath = String(a.location?.path ?? "").trim();
  if (rawPath === "") return { ok: false, error: "请选择会话位置（必须指定已有目录）" };
  const expanded = resolve(rawPath);
  const preset = String(a.agentPreset ?? "").trim();
  let workspaceId;
  if (a.location?.kind === "workspace") {
    if (a.location.workspaceId) {
      workspaceId = a.location.workspaceId;
    } else {
      if (!deps.findWorkspaceByPath) {
        return { ok: false, error: "工作区能力不可用：宿主未注入 workspaceRegistry，不能创建工作区会话" };
      }
      const entry = deps.findWorkspaceByPath(expanded);
      if (!entry) {
        return { ok: false, error: `该路径不在真实 DSH 工作区列表中：${expanded}，请从候选项选择` };
      }
      workspaceId = entry.id;
    }
  }
  const created = await deps.createSession(
    workspaceId !== void 0 ? { workspaceId, ...preset !== "" ? { agentPreset: preset } : {} } : { cwd: expanded, ...preset !== "" ? { agentPreset: preset } : {} }
  );
  if (!created.ok || !created.sessionId) return created;
  const title = String(a.title ?? "").trim();
  if (title !== "" && deps.renameSession) {
    try {
      const renamed = await deps.renameSession({ sessionId: created.sessionId, title });
      if (!renamed.ok) {
        return {
          ...created,
          warning: `会话已创建，但标题设置失败：${renamed.error ?? "未知原因"}（真实会话 ${created.sessionId} 已保留）`
        };
      }
    } catch (err) {
      return {
        ...created,
        warning: `会话已创建，但标题设置异常：${err instanceof Error ? err.message : String(err)}（真实会话 ${created.sessionId} 已保留）`
      };
    }
  }
  return created;
}

export {
  workspaceMainDirectoryOf,
  listWorkspaceEntries,
  createBotSessionViaHost
};
//# sourceMappingURL=chunk-32RXPGTZ.js.map
