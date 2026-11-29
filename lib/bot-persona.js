// src/bot-persona-row.ts
import { readFileSync, statSync } from "node:fs";
import { isAbsolute, join } from "node:path";
var name = "@bvbhu/as-one/bot-persona";
var inject = ["asOneCore", "webServer"];
var PERSONA_ENABLED_KEY = "bot.persona.enabled";
var PERSONA_PATH_KEY = "bot.persona.path";
var PERSONA_HEADER = "【人设】";
function homeDir() {
  return process.env.USERPROFILE || process.env.HOME || "";
}
function personaPrefixOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER}
${t}

`;
}
function apply(ctx) {
  const core = ctx.get("asOneCore");
  const botSetting = core?.runtime?.db?.botSetting;
  if (!botSetting || typeof botSetting.get !== "function") {
    ctx.logger?.warn?.("[as-one] bot persona source unavailable, bot-persona row skipped");
    return;
  }
  const read = (key) => {
    try {
      const v = botSetting.get(key)?.v;
      return typeof v === "string" ? v : null;
    } catch {
      return null;
    }
  };
  const fileCache = { path: "", mtimeMs: -1, text: "" };
  const resolvePath = (raw) => {
    const p = raw.trim();
    if (p === "") return "";
    return isAbsolute(p) ? p : join(homeDir(), ".as-one", p);
  };
  const readPersonaFile = (path) => {
    try {
      const st = statSync(path);
      if (st.mtimeMs !== fileCache.mtimeMs || path !== fileCache.path) {
        fileCache.path = path;
        fileCache.mtimeMs = st.mtimeMs;
        fileCache.text = readFileSync(path, "utf8").trim();
      }
      return fileCache.text;
    } catch {
      return "";
    }
  };
  const service = {
    personaEnabled: () => {
      const v = read(PERSONA_ENABLED_KEY);
      return v === null || v === void 0 || v.trim() === "" ? false : v.trim().toLowerCase() !== "0";
    },
    personaPath: () => resolvePath(String(read(PERSONA_PATH_KEY) ?? "")),
    personaText: () => {
      if (!service.personaEnabled()) return "";
      const path = service.personaPath();
      if (path === "") return "";
      return readPersonaFile(path);
    },
    personaPrefix: () => personaPrefixOf(service.personaText())
  };
  ctx.provide("asOneBotPersona", service);
  ctx.effect(
    () => ctx.webServer.register({
      kind: "exact",
      path: "/as-one/persona",
      handler: (_req, res) => {
        try {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(
            JSON.stringify({
              enabled: service.personaEnabled(),
              path: service.personaPath(),
              text: service.personaText()
            })
          );
        } catch (err) {
          res.writeHead(200, { "Content-Type": "application/json" });
          res.end(JSON.stringify({ enabled: false, path: "", text: "", error: String(err) }));
        }
      }
    }),
    "@bvbhu/as-one/bot-persona: persona route"
  );
}
export {
  apply,
  inject,
  name,
  personaPrefixOf
};
//# sourceMappingURL=bot-persona.js.map
