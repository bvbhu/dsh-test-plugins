// src/bot-persona-inject.ts
import { createHash } from "node:crypto";
import { readFileSync } from "node:fs";
import { join } from "node:path";
function chatPersonaKeyOf(bot) {
  return bot === "yunzai" ? "bot.mhy.persona" : "bot.channel.qqbot.persona";
}
function chatPersonaDefaultNameOf(bot) {
  return bot === "yunzai" ? "cyrene.md" : "deepseek-qq.md";
}
function personaInjectKeyOf(mode) {
  return mode === "group-assistant" ? "bot.mode.assistant.personaInject" : "bot.mode.super.personaInject";
}
function modePersonaFileKeyOf(mode) {
  return mode === "group-assistant" ? "bot.mode.assistant.persona" : "bot.mode.super.persona";
}
function sha1Fingerprint(text) {
  return createHash("sha1").update(String(text ?? ""), "utf8").digest("hex").slice(0, 12);
}
var PERSONA_HEADER = "【人设】";
function personaSegmentOf(text) {
  const t = String(text ?? "").trim();
  if (t === "") return "";
  return `${PERSONA_HEADER}
${t}

`;
}
function fingerprintKeyOf(sessionId) {
  return `bot.persona.fp.${sessionId}`;
}
function personaFileNameOf(mode, bot, settings) {
  if (mode === "chat") {
    const raw2 = settings(chatPersonaKeyOf(bot));
    if (raw2 === void 0) return chatPersonaDefaultNameOf(bot);
    return String(raw2).trim();
  }
  const raw = settings(modePersonaFileKeyOf(mode));
  return raw === void 0 ? void 0 : String(raw).trim();
}
function personaInjectEnabledOf(mode, settings) {
  const raw = String(settings(personaInjectKeyOf(mode)) ?? "").trim();
  return raw !== "0";
}
function createPersonaInjector(deps) {
  return {
    segmentFor(sessionId, mode, bot, bindingPersonaPath) {
      if (bindingPersonaPath !== void 0) return "";
      if (mode !== "chat" && !personaInjectEnabledOf(mode, deps.settings)) return "";
      const name = personaFileNameOf(mode, bot, deps.settings);
      if (name === void 0 || name === "") return "";
      const text = deps.readPersonaFile(name);
      const segment = personaSegmentOf(text);
      if (segment === "") return "";
      const fingerprint = sha1Fingerprint(text);
      const key = fingerprintKeyOf(sessionId);
      if (String(deps.settings(key) ?? "") === fingerprint) return "";
      deps.setSetting?.(key, fingerprint);
      return segment;
    }
  };
}
function readPersonaFileFromDir(dir, name) {
  try {
    if (name === "" || /[/\\]/.test(name) || name.includes("..")) return "";
    return readFileSync(join(dir, name), "utf8").trim();
  } catch {
    return "";
  }
}

export {
  createPersonaInjector,
  readPersonaFileFromDir
};
//# sourceMappingURL=chunk-USEWURGC.js.map
