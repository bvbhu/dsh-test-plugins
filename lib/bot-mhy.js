import {
  parseNotifyTargets
} from "./chunk-O2V7QHAS.js";

// src/bot-mhy-row.ts
import { spawn, spawnSync } from "node:child_process";
import { connect as netConnect } from "node:net";
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { join as join2 } from "node:path";

// src/bot-mhy-signin.ts
function normalizeSigninEntries(raw) {
  const list = Array.isArray(raw) ? raw : [];
  const out = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const qq = typeof rec.qq === "string" ? rec.qq.trim() : typeof rec.qq === "number" ? String(rec.qq) : "";
    if (qq === "") continue;
    out.push({
      qq,
      ...typeof rec.ltuid === "string" || typeof rec.ltuid === "number" ? { ltuid: String(rec.ltuid) } : {},
      ...typeof rec.status === "string" ? { status: rec.status } : {},
      ...typeof rec.ok === "boolean" ? { ok: rec.ok } : {},
      ...typeof rec.message === "string" ? { message: rec.message } : {}
    });
  }
  return out;
}
function entryStatusText(entry) {
  if (entry.ok === true) return "成功";
  const reason = String(entry.message ?? "").split("\n").map((s) => s.trim()).find(Boolean) ?? "";
  return reason === "" ? "失败" : `失败：${reason.slice(0, 80)}`;
}
function entryLine(entry) {
  const parts = [`QQ ${entry.qq}`];
  if (entry.ltuid !== void 0 && entry.ltuid !== "") parts.push(`通行证 ${entry.ltuid}`);
  parts.push(entryStatusText(entry));
  return `- ${parts.join(" | ")}`;
}
function summaryLine(stamp, entries) {
  const okCount = entries.filter((e) => e.ok === true).length;
  const failed = entries.length - okCount;
  if (entries.length === 0) return `米游社签到（${stamp}）：没有签到记录`;
  if (failed === 0) return `米游社签到完成（${stamp}）：${okCount} 个通行证已签到`;
  return `米游社签到完成（${stamp}）：成功 ${okCount} 个，失败 ${failed} 个`;
}
function masterMessage(stamp, entries) {
  const lines = [summaryLine(stamp, entries), ...entries.map(entryLine)];
  if (entries.length === 0) lines.push("- （无账号记录）");
  return lines.join("\n");
}
function friendMessage(stamp, entries, qq) {
  const id = String(qq).trim();
  if (id === "") return null;
  const mine = entries.filter((e) => e.qq === id);
  if (mine.length === 0) return null;
  return [summaryLine(stamp, entries), ...mine.map(entryLine)].join("\n");
}
function groupMessage(stamp, entries, members) {
  if (members === null) {
    return { text: summaryLine(stamp, entries), filtered: false };
  }
  const set = new Set(members.map((m) => String(m).trim()).filter(Boolean));
  const mine = entries.filter((e) => set.has(e.qq));
  const lines = [summaryLine(stamp, entries)];
  if (mine.length === 0) lines.push("- （本群成员今天没有签到记录）");
  else lines.push(...mine.map(entryLine));
  return { text: lines.join("\n"), filtered: true };
}
async function buildSigninDeliveries(a) {
  const deliveries = [];
  const warnings = [];
  const masterId = String(a.masterQQ ?? "").trim();
  const seen = /* @__PURE__ */ new Set();
  if (masterId !== "") {
    deliveries.push({ kind: "private", id: masterId, text: masterMessage(a.stamp, a.entries) });
    seen.add(`private:${masterId}`);
  }
  for (const target of a.targets) {
    const id = String(target.id ?? "").trim();
    if (id === "") continue;
    const key = `${target.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (target.kind === "group") {
      const members = await a.membersOf(id);
      const built = groupMessage(a.stamp, a.entries, members);
      if (!built.filtered) {
        warnings.push(`[as-one] bot-mhy: 群 ${id} 拿不到成员名单，只发签到汇总（不猜成员）`);
      }
      deliveries.push({ kind: "group", id, text: built.text });
    } else {
      const text = friendMessage(a.stamp, a.entries, id);
      if (text === null) {
        warnings.push(`[as-one] bot-mhy: 好友 ${id} 今天没有签到记录，跳过不发送`);
        continue;
      }
      deliveries.push({ kind: "private", id, text });
    }
  }
  return { deliveries, warnings };
}

// src/bot-signin-push.ts
import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
var ACCESS_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
var API_BASE = "https://api.bot.qq.com";
var DEFAULT_TIMEOUT_MS = 1e4;
function parseQqbotYamlToken(text) {
  const lines = String(text ?? "").split(/\r?\n/);
  let inToken = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    const trimmed = line.trim();
    if (trimmed === "") continue;
    if (/^token\s*:/i.test(trimmed)) {
      inToken = true;
      const inline = trimmed.slice(trimmed.indexOf(":") + 1).replace(/^\[/, "").trim();
      if (inline !== "" && inline !== "[]") {
        const parsed2 = parseTokenEntry(inline.replace(/^-\s*/, "").replace(/["',\]]+$/g, ""));
        if (parsed2) return parsed2;
      }
      continue;
    }
    if (!inToken) continue;
    if (!/^\s/.test(rawLine) && !/^-/.test(trimmed)) break;
    if (!trimmed.startsWith("-")) continue;
    const value = trimmed.slice(1).trim().replace(/["',\]]+$/g, "");
    const parsed = parseTokenEntry(value);
    if (parsed) return parsed;
  }
  return null;
}
function parseTokenEntry(value) {
  const parts = String(value).trim().split(":");
  if (parts.length >= 4) {
    const appId = parts[1]?.trim() ?? "";
    const secret = parts[3]?.trim() ?? "";
    if (appId !== "" && secret !== "") return { appId, secret };
    return null;
  }
  if (parts.length === 2) {
    const appId = parts[0].trim();
    const secret = parts[1].trim();
    if (appId !== "" && secret !== "") return { appId, secret };
  }
  return null;
}
function readYunzaiQqbotCredential(yunzaiDir) {
  try {
    const file = join(yunzaiDir, "config", "QQBot.yaml");
    if (!existsSync(file)) return null;
    return parseQqbotYamlToken(readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}
function resolvePushCredential(settingToken, yunzaiDir, settings) {
  const appId = String(settings?.appId ?? "").trim();
  const secret = String(settings?.secret ?? "").trim();
  if (appId !== "" && secret !== "") return { appId, secret };
  const raw = String(settingToken ?? "").trim();
  if (raw !== "") {
    const parsed = parseTokenEntry(raw) ?? parseQqbotYamlToken(`token:
  - ${raw}`);
    if (parsed) return parsed;
  }
  return readYunzaiQqbotCredential(yunzaiDir);
}
async function fetchJson(url, init, doFetch, timeoutMs) {
  const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  try {
    return JSON.parse(text);
  } catch {
    throw new Error(`QQ 官方机器人：响应不是 JSON（HTTP ${res.status}）`);
  }
}
async function fetchAccessToken(credential, doFetch = fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const resp = await fetchJson(
    ACCESS_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: credential.appId, clientSecret: credential.secret })
    },
    doFetch,
    timeoutMs
  );
  const token = typeof resp?.access_token === "string" ? resp.access_token : "";
  if (token === "") {
    const detail = resp?.message ?? resp?.msg ?? resp?.code ?? "unknown";
    throw new Error(`QQ 官方机器人 access_token 获取失败（${String(detail)}）`);
  }
  return token;
}
function signinPushUrl(kind, openId) {
  const seg = kind === "group" ? "groups" : "users";
  return `${API_BASE}/v2/${seg}/${encodeURIComponent(openId)}/messages`;
}
async function pushSigninMessage(a, doFetch = fetch, timeoutMs = DEFAULT_TIMEOUT_MS) {
  const resp = await fetchJson(
    signinPushUrl(a.kind, a.openId),
    {
      method: "POST",
      headers: {
        Authorization: `QQBot ${a.accessToken}`,
        "X-Union-Appid": a.credential.appId,
        "Content-Type": "application/json"
      },
      body: JSON.stringify({ msg_type: 0, content: a.text })
    },
    doFetch,
    timeoutMs
  );
  const errcode = resp?.errcode ?? resp?.err_code;
  if (typeof errcode === "number" && errcode !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(resp?.errmsg ?? errcode)}`);
  }
  const code = resp?.code;
  if (typeof code === "number" && code !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(resp?.message ?? code)}`);
  }
}
function scanOpenIds(dbFile) {
  const out = /* @__PURE__ */ new Map();
  let db = null;
  try {
    db = new DatabaseSync(`file:${dbFile.replace(/\\/g, "/")}?mode=ro`, { readOnly: true });
    const tables = db.prepare("SELECT name FROM sqlite_master WHERE type='table'").all();
    for (const t of tables) {
      const name2 = typeof t.name === "string" ? t.name : "";
      if (name2 === "" || name2.startsWith("sqlite_")) continue;
      let cols = [];
      try {
        cols = db.prepare(`PRAGMA table_info("${name2.replace(/"/g, '""')}")`).all().map((c) => typeof c.name === "string" ? c.name.toLowerCase() : "");
      } catch {
        continue;
      }
      const openidCol = cols.find((c) => c === "openid");
      const qqCol = cols.find((c) => ["uin", "qq", "botqq", "user_id", "userid"].includes(c));
      if (openidCol === void 0 || qqCol === void 0) continue;
      try {
        const rows = db.prepare(
          `SELECT "${openidCol}" AS openid, "${qqCol}" AS uin FROM "${name2.replace(/"/g, '""')}" LIMIT 5000`
        ).all();
        for (const r of rows) {
          const openid = typeof r.openid === "string" ? r.openid.trim() : "";
          const uin = typeof r.uin === "string" ? r.uin.trim() : typeof r.uin === "number" ? String(r.uin) : "";
          if (openid !== "" && uin !== "" && !out.has(uin)) out.set(uin, openid);
        }
      } catch {
      }
    }
  } catch {
    return out;
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
  return out;
}
function collectYunzaiOpenIds(yunzaiDir) {
  const out = /* @__PURE__ */ new Map();
  const candidates = [];
  const walk = (dir, depth) => {
    if (depth > 4 || candidates.length >= 20) return;
    let names;
    try {
      names = readdirSync(dir);
    } catch {
      return;
    }
    for (const name2 of names) {
      if (candidates.length >= 20) return;
      const full = join(dir, name2);
      if (/\.(db|sqlite|sqlite3)$/i.test(name2)) candidates.push(full);
      else walk(full, depth + 1);
    }
  };
  walk(join(yunzaiDir, "data"), 0);
  walk(yunzaiDir, 0);
  for (const file of candidates) {
    const map = scanOpenIds(file);
    for (const [qq, openid] of map) if (!out.has(qq)) out.set(qq, openid);
  }
  return out;
}

// src/bot-mhy-row.ts
var name = "@bvbhu/as-one/bot-mhy";
var inject = ["asOneBotChannel", "asOneCore"];
var DEFAULT_YUNZAI_DIR = "D:\\projects\\bot\\yunzai-qqbot\\app";
var DEFAULT_YUNZAI_PORT = 2536;
var DEFAULT_HEARTBEAT_MS = 6e4;
var HEARTBEAT_MIN_MS = 5e3;
var HEARTBEAT_MAX_MS = 36e5;
var PORT_MISS_LIMIT = 3;
var PROBE_TIMEOUT_MS = 2e3;
var DEFAULT_SIGNIN_TIME = "00:02";
var DEFAULT_OWNER_QQ = "3187192488";
var SIGN_ALL_REL = join2("plugins", "xiaoyao-cvs-plugin", "sign-all.mjs");
var SIGN_RESULT_REL = join2("plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
function probePort(port, timeoutMs = PROBE_TIMEOUT_MS) {
  return new Promise((resolve) => {
    let settled = false;
    const done = (open) => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {
      }
      resolve(open);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    const socket = netConnect({ port, host: "127.0.0.1" });
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}
function configuredYunzaiPort(appDir) {
  try {
    const text = readFileSync2(join2(appDir, "config", "config", "server.yaml"), "utf-8");
    const m = /^port:\s*(\d+)/m.exec(text);
    if (m) {
      const port = Number(m[1]);
      if (Number.isInteger(port) && port > 0 && port <= 65535) return port;
    }
  } catch {
  }
  return DEFAULT_YUNZAI_PORT;
}
function isPidAlive(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "tasklist",
      ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"],
      { windowsHide: true, encoding: "utf-8", timeout: 5e3 }
    );
    if (res.status !== 0) return false;
    const out = `${res.stdout ?? ""}`;
    return out.includes(`,"${pid}",`) || out.includes(`,"${pid}"`);
  } catch {
    return false;
  }
}
function killTree(pid) {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, timeout: 1e4 }
    );
    return res.status === 0;
  } catch {
    return false;
  }
}
function readBotSetting(db, key) {
  try {
    return db.get(key)?.v ?? void 0;
  } catch {
    return void 0;
  }
}
function parseMhyNotifyTargets(raw) {
  if (raw === void 0) return void 0;
  const text = String(raw).trim();
  if (text === "") return void 0;
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return void 0;
  }
  if (!Array.isArray(parsed)) return void 0;
  const out = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if (rec.kind !== "private" && rec.kind !== "group" || id === "") continue;
    out.push({
      kind: rec.kind,
      id,
      ...typeof rec.remark === "string" && rec.remark.trim() !== "" ? { remark: rec.remark.trim() } : {}
    });
  }
  return out;
}
async function resolveConfig(db) {
  const str = (key, fallback) => readBotSetting(db, key) ?? fallback;
  const yunzaiDir = str("bot.mhy.yunzai.dir", DEFAULT_YUNZAI_DIR).trim() || DEFAULT_YUNZAI_DIR;
  const port = Number(str("bot.mhy.yunzai.port", String(configuredYunzaiPort(yunzaiDir))).trim());
  const heartbeatMs = Number(str("bot.mhy.yunzai.heartbeatMs", String(DEFAULT_HEARTBEAT_MS)).trim());
  const signinTime = str("bot.mhy.signin.time", DEFAULT_SIGNIN_TIME).trim();
  const mhyTargets = parseMhyNotifyTargets(readBotSetting(db, "bot.mhy.notify.targets"));
  return {
    yunzaiDir,
    yunzaiPort: Number.isInteger(port) && port > 0 && port <= 65535 ? port : DEFAULT_YUNZAI_PORT,
    yunzaiAutoStart: str("bot.mhy.yunzai.autoStart", "1") !== "0",
    heartbeatMs: Number.isFinite(heartbeatMs) ? Math.min(Math.max(heartbeatMs, HEARTBEAT_MIN_MS), HEARTBEAT_MAX_MS) : DEFAULT_HEARTBEAT_MS,
    signinEnabled: str("bot.mhy.signin.enabled", "1") !== "0",
    signinTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(signinTime) ? signinTime : DEFAULT_SIGNIN_TIME,
    signinScript: join2(yunzaiDir, SIGN_ALL_REL),
    notifyTargets: mhyTargets ?? // 与 bot-notify 同链（用户 m08493 定案）：targets → notify.qq →
    // 历史 signin.ownerQQ → 缺省单私聊；旧键只作兼容回退。
    parseNotifyTargets(
      readBotSetting(db, "bot.notify.targets"),
      readBotSetting(db, "bot.notify.qq"),
      str("bot.mhy.signin.ownerQQ", DEFAULT_OWNER_QQ)
    ),
    // 用户 2026-12-01 定案：主人 QQ（bot.mhy.master），空则回退历史 bot.owner.qq。
    masterQQ: (readBotSetting(db, "bot.mhy.master") ?? "").trim() || (readBotSetting(db, "bot.owner.qq") ?? "").trim() || DEFAULT_OWNER_QQ,
    chatPersona: (readBotSetting(db, "bot.mhy.persona") ?? "").trim(),
    chatWorkspace: (readBotSetting(db, "bot.mhy.workspace") ?? "").trim(),
    qqbotToken: (readBotSetting(db, "bot.mhy.qqbot.token") ?? "").trim(),
    qqbotAppId: (readBotSetting(db, "bot.mhy.qqbot.appId") ?? "").trim(),
    qqbotSecret: (readBotSetting(db, "bot.mhy.qqbot.secret") ?? "").trim()
  };
}
function startYunzaiSupervisor(ctx, cfg) {
  let child = null;
  let owns = false;
  let portMisses = 0;
  let stopped = false;
  let timer = null;
  const spawnChild = async (why) => {
    if (stopped) return;
    if (await probePort(cfg.yunzaiPort)) {
      ctx.logger?.info?.(
        `[as-one] bot-mhy: port ${cfg.yunzaiPort} already serving, skip spawn (${why})`
      );
      return;
    }
    try {
      const c = spawn(process.execPath, ["app.js"], {
        cwd: cfg.yunzaiDir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"]
      });
      child = c;
      owns = true;
      portMisses = 0;
      c.stdout?.on("data", (d) => {
        ctx.logger?.debug?.(`[yunzai] ${d.toString().trim()}`);
      });
      c.stderr?.on("data", (d) => {
        ctx.logger?.warn?.(`[yunzai] ${d.toString().trim()}`);
      });
      c.on("exit", (code, signal) => {
        ctx.logger?.warn?.(`[as-one] bot-mhy: yunzai exited code=${code} signal=${signal}`);
        child = null;
      });
      ctx.logger?.info?.(`[as-one] bot-mhy: yunzai spawned pid=${c.pid} (${why})`);
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-mhy: yunzai spawn failed (${why}):`, err);
    }
  };
  const heartbeat = async () => {
    if (stopped || !owns) return;
    const alive = child !== null && child.exitCode === null && child.signalCode === null && isPidAlive(child.pid ?? 0);
    if (!alive) {
      ctx.logger?.warn?.("[as-one] bot-mhy: yunzai process gone, respawning");
      void spawnChild("heartbeat: process gone");
      return;
    }
    if (await probePort(cfg.yunzaiPort)) {
      portMisses = 0;
      return;
    }
    portMisses += 1;
    ctx.logger?.warn?.(
      `[as-one] bot-mhy: yunzai port ${cfg.yunzaiPort} dark (${portMisses}/${PORT_MISS_LIMIT})`
    );
    if (portMisses >= PORT_MISS_LIMIT) {
      const pid = child?.pid;
      child = null;
      ctx.logger?.warn?.("[as-one] bot-mhy: yunzai wedged, killing tree and respawning");
      if (pid !== void 0 && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-mhy: taskkill failed pid=${pid}, will retry next tick`);
      }
      void spawnChild(`heartbeat: port dark x${PORT_MISS_LIMIT}`);
      portMisses = 0;
    }
  };
  void (async () => {
    if (await probePort(cfg.yunzaiPort)) {
      ctx.logger?.info?.(
        `[as-one] bot-mhy: port ${cfg.yunzaiPort} already serving (dev pm2?), supervisor idle`
      );
      return;
    }
    if (!cfg.yunzaiAutoStart) {
      ctx.logger?.info?.("[as-one] bot-mhy: yunzai.autoStart off, not spawning");
      return;
    }
    await spawnChild("initial");
  })();
  timer = setInterval(() => void heartbeat(), cfg.heartbeatMs);
  timer.unref();
  return {
    stop() {
      stopped = true;
      if (timer) clearInterval(timer);
      const pid = child?.pid;
      child = null;
      if (pid !== void 0 && owns && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-mhy: dispose taskkill failed pid=${pid}`);
      }
    }
  };
}
function delayToNextDaily(hhmm) {
  const [hh, mm] = hhmm.split(":").map((n) => Number.parseInt(n, 10));
  const now = /* @__PURE__ */ new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh ?? 0, mm ?? 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}
function scheduleDaily(run, hhmm, ctx) {
  const timer = setTimeout(() => {
    void run().catch((err) => ctx.logger?.warn?.("[as-one] bot-mhy: signin run failed:", err)).finally(() => scheduleDaily(run, hhmm, ctx));
  }, delayToNextDaily(hhmm));
  timer.unref();
}
function readSignResult(cwd) {
  try {
    const file = join2(cwd, SIGN_RESULT_REL);
    if (!existsSync2(file)) return null;
    const data = JSON.parse(readFileSync2(file, "utf-8"));
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}
function starRailSigned(message) {
  const lines = String(message).split("\n");
  let inSection = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\*\*(崩坏)?星穹铁道\*\*$/u.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && line.startsWith("**")) break;
    if (inSection && /已签到|签到成功/u.test(line)) return true;
  }
  return false;
}
function summarizeSignin(cwd, exitCode, tail) {
  const stamp = (/* @__PURE__ */ new Date()).toLocaleString("sv-SE");
  const data = readSignResult(cwd);
  if (!data) {
    return {
      ok: false,
      summary: `米游社签到失败（${stamp}）：未生成签到结果文件，无法确认签到成功${tail ? `；${tail}` : ""}`
    };
  }
  const results = Array.isArray(data.results) ? data.results : [];
  const entryOk = (r) => r && r.ok === true && r.status === "ok" || starRailSigned(String(r?.message ?? ""));
  let okCount;
  let failed;
  if (results.length > 0) {
    okCount = results.filter(entryOk).length;
    failed = results.filter((r) => !entryOk(r)).map((r) => ({
      qq: r.qq,
      ltuid: r.ltuid,
      reason: String(r.message ?? "").trim().split("\n").find(Boolean) ?? "未说明原因"
    }));
  } else {
    okCount = typeof data.okCount === "number" ? data.okCount : 0;
    failed = Array.isArray(data.failed) ? data.failed : [];
  }
  const ok = results.length > 0 ? okCount > 0 && failed.length === 0 : data.ok === true && okCount > 0 && failed.length === 0;
  if (ok) {
    return {
      ok: true,
      summary: `米游社签到完成（${stamp}）：${okCount} 个通行证已签到`
    };
  }
  const details = failed.slice(0, 5).map((f) => `通行证${f.ltuid ?? "?"}(QQ ${f.qq ?? "?"})：${String(f.reason ?? "未说明原因").replace(/\s+/g, " ").slice(0, 120)}`).join("；");
  const more = failed.length > 5 ? `；另有 ${failed.length - 5} 个失败` : "";
  return {
    ok: false,
    summary: `米游社签到失败（${stamp}）：成功 ${okCount} 个，失败 ${failed.length} 个${details ? `；${details}` : ""}${more}${!details && tail ? `；${tail}` : ""}`
  };
}
function runSignScript(script, cwd) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const c = spawn(process.execPath, [script], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"]
    });
    c.stdout?.on("data", (d) => {
      out += d.toString();
    });
    c.stderr?.on("data", (d) => {
      err += d.toString();
    });
    c.on("error", (e) => {
      resolve({ ok: false, summary: `签到脚本拉起失败：${e.message}` });
    });
    c.on("exit", (code) => {
      const tail = (err.trim() || out.trim()).split("\n").filter(Boolean).slice(-3).join(" | ").slice(0, 300);
      resolve(summarizeSignin(cwd, code, tail));
    });
  });
}
function apply(ctx) {
  const core = ctx.get("asOneCore");
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, bot-mhy row skipped");
    return;
  }
  ctx.effect(
    async () => {
      const cfg = await resolveConfig(core.runtime.db.botSetting);
      const yunzai = startYunzaiSupervisor(ctx, cfg);
      if (cfg.signinEnabled) {
        const membersOf = async (groupId) => {
          const channel = ctx.get("asOneBotChannel");
          if (typeof channel?.listGroupMembers !== "function") return null;
          try {
            const members = await channel.listGroupMembers(groupId);
            if (members === null) return null;
            return members.map((m) => m.id);
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] bot-mhy: 群 ${groupId} 成员列表获取异常：${err instanceof Error ? err.message : String(err)}`
            );
            return null;
          }
        };
        const credential = resolvePushCredential(cfg.qqbotToken, cfg.yunzaiDir, {
          appId: cfg.qqbotAppId,
          secret: cfg.qqbotSecret
        });
        let pushCredentialWarned = false;
        const signin = async () => {
          const res = await runSignScript(cfg.signinScript, cfg.yunzaiDir);
          ctx.emit("as-one:bot:mhy-signin", { ok: res.ok, summary: res.summary });
          const file = readSignResult(cfg.yunzaiDir);
          const stamp = (/* @__PURE__ */ new Date()).toLocaleString("sv-SE");
          const entries = normalizeSigninEntries(file?.results);
          const { deliveries, warnings } = await buildSigninDeliveries({
            stamp,
            entries,
            masterQQ: cfg.masterQQ,
            targets: cfg.notifyTargets,
            membersOf
          });
          for (const w of warnings) ctx.logger?.warn?.(w);
          if (!res.ok) ctx.logger?.warn?.(`[as-one] bot-mhy: ${res.summary}`);
          if (!credential) {
            if (!pushCredentialWarned) {
              pushCredentialWarned = true;
              ctx.logger?.warn?.(
                "[as-one] bot-mhy: 未配置 yunzai 官方机器人凭据（bot.mhy.qqbot.token / config/QQBot.yaml），签到通知不推送"
              );
            }
            return;
          }
          let accessToken;
          try {
            accessToken = await fetchAccessToken(credential);
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] bot-mhy: 签到通知获取 access_token 失败：${err instanceof Error ? err.message : String(err)}`
            );
            return;
          }
          const openIds = collectYunzaiOpenIds(cfg.yunzaiDir);
          for (const delivery of deliveries) {
            const raw = String(delivery.id ?? "").trim();
            const openId = /^\d+$/.test(raw) ? openIds.get(raw) ?? "" : raw;
            if (openId === "") {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 拿不到 ${delivery.kind} ${delivery.id} 的 openid，签到通知跳过该目标`
              );
              continue;
            }
            try {
              await pushSigninMessage({
                credential,
                accessToken,
                kind: delivery.kind,
                openId,
                text: delivery.text
              });
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 签到通知推送到 ${delivery.kind} ${delivery.id} 失败：${err instanceof Error ? err.message : String(err)}`
              );
            }
          }
          ctx.logger?.info?.(`[as-one] bot-mhy: signin ${res.ok ? "ok" : "failed"} → ${res.summary}`);
        };
        scheduleDaily(signin, cfg.signinTime, ctx);
        ctx.logger?.info?.(`[as-one] bot-mhy: yunzai=${cfg.yunzaiDir} port=${cfg.yunzaiPort} heartbeat=${cfg.heartbeatMs}ms signin=${cfg.signinTime}`);
      } else {
        ctx.logger?.info?.("[as-one] bot-mhy: signin disabled (bot.mhy.signin.enabled=0)");
      }
      return () => {
        yunzai.stop();
      };
    },
    "@bvbhu/as-one/bot-mhy: yunzai supervisor + daily signin"
  );
}
export {
  apply,
  inject,
  name,
  parseMhyNotifyTargets,
  resolveConfig,
  starRailSigned,
  summarizeSignin
};
//# sourceMappingURL=bot-mhy.js.map
