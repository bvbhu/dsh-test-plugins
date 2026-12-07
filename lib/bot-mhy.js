import {
  OWNER_OPENID_SETTING_KEY,
  parseNotifyTargets
} from "./chunk-R6EXPBHN.js";
import {
  resolveChatWorkspace
} from "./chunk-M3LJP57I.js";
import "./chunk-DOFPR7X3.js";

// src/bot-mhy-row.ts
import { spawn, spawnSync } from "node:child_process";
import { connect as netConnect } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";

// src/bot-signin-notice.ts
var SUCCESS_RE = /签到成功|已签到/u;
var FAILED_RE = /维护中|失败|错误/u;
var UNBOUND_RE = /未绑定/u;
var SIGNIN_GAME_DISPLAY = { 崩坏星穹铁道: "星铁" };
function signinGameDisplayName(game) {
  return SIGNIN_GAME_DISPLAY[game] ?? game;
}
function classifySigninStatus(text) {
  const t = String(text ?? "");
  if (UNBOUND_RE.test(t)) return "unbound";
  if (SUCCESS_RE.test(t)) return "success";
  if (FAILED_RE.test(t)) return "failed";
  return "failed";
}
function signinStatusLabel(text) {
  const t = String(text ?? "").replace(/[\s~～。.!！]+$/u, "").trim();
  if (t === "") return "签到成功";
  if (SUCCESS_RE.test(t) && /签到成功/u.test(t)) return "签到成功";
  return t;
}
function parseSigninMessage(message) {
  const games = [];
  let section = "";
  for (const raw of String(message ?? "").split("\n")) {
    const line = raw.trim();
    if (line === "") continue;
    const header = /^\*\*(.+?)\*\*$/u.exec(line);
    if (header) {
      section = header[1].trim();
      continue;
    }
    const m = /^(.+?)-(\d+)\s*[：:]\s*(.*)$/u.exec(line);
    if (!m) continue;
    const nick = m[1].trim();
    const uid = m[2].trim();
    const text = m[3].trim();
    games.push({ game: section, uid, nick, status: classifySigninStatus(text), text });
  }
  return games;
}
function toSigninAccount(entry) {
  const ltuid = entry?.ltuid === void 0 || entry?.ltuid === null ? "" : String(entry.ltuid).trim();
  let games = [];
  if (Array.isArray(entry?.games)) {
    for (const g of entry.games) {
      if (!g || typeof g !== "object") continue;
      const rec = g;
      const status = String(rec.status ?? "");
      const text = typeof rec.text === "string" ? rec.text : typeof rec.message === "string" ? rec.message : "";
      games.push({
        game: typeof rec.game === "string" ? rec.game.trim() : "",
        uid: typeof rec.uid === "string" ? rec.uid.trim() : typeof rec.uid === "number" ? String(rec.uid) : "",
        nick: typeof rec.nick === "string" ? rec.nick.trim() : "",
        status: status === "success" || status === "failed" || status === "unbound" ? status : classifySigninStatus(text),
        text
      });
    }
  }
  if (games.length === 0 && typeof entry?.message === "string") {
    games = parseSigninMessage(entry.message);
  }
  const ok = games.some((g) => g.status === "success");
  const nick = (games.find((g) => g.status === "success" && g.nick !== "") ?? games.find((g) => g.nick !== ""))?.nick ?? "";
  return { ltuid, nick, games, ok };
}
function formatSigninNotice(accounts) {
  if (accounts.length === 0) return "米游社签到：没有签到记录";
  const blocks = [];
  for (const acct of accounts) {
    const lines = [`米游社 ${acct.ltuid}`];
    const success = acct.games.filter((g) => g.status === "success");
    if (success.length > 0) {
      for (const g of success) {
        const game = signinGameDisplayName(g.game);
        const nick = g.nick !== "" ? ` ${g.nick}` : "";
        lines.push(`  ${game}${nick}  ✅ ${signinStatusLabel(g.text)}`.replace(/\s+$/u, ""));
      }
    } else {
      lines.push(" ⚠️ 签到失败");
    }
    blocks.push(lines.join("\n"));
  }
  return blocks.join("\n\n");
}
function buildSigninAccounts(results) {
  return results.map((r) => toSigninAccount(r));
}
function signinOverallOk(accounts) {
  return accounts.some((a) => a.ok);
}

// src/bot-mhy-row.ts
var name = "@bvbhu/as-one/bot-mhy";
var inject = ["asOneBotChannel", "asOneCore"];
function defaultYunzaiDir(env = process.env) {
  const override = String(env["AS_ONE_HOME"] ?? "").trim();
  const home = override !== "" ? override : join(homedir(), ".as-one");
  return join(home, "runtimes", "yunzai", "app");
}
var DEFAULT_YUNZAI_DIR = defaultYunzaiDir();
var DEFAULT_YUNZAI_PORT = 2536;
var DEFAULT_HEARTBEAT_MS = 6e4;
var HEARTBEAT_MIN_MS = 5e3;
var HEARTBEAT_MAX_MS = 36e5;
var PORT_MISS_LIMIT = 3;
var PROBE_TIMEOUT_MS = 2e3;
var DEFAULT_SIGNIN_TIME = "00:02";
var DEFAULT_OWNER_QQ = "3187192488";
var SIGN_ALL_REL = join("plugins", "xiaoyao-cvs-plugin", "sign-all.mjs");
var SIGN_RESULT_REL = join("plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
var SIGNIN_LAST_DATE_KEY = "bot.mhy.signin.lastDate";
var SIGNIN_CLAIM_KEY = "bot.mhy.signin.claim";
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
    const text = readFileSync(join(appDir, "config", "config", "server.yaml"), "utf-8");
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
function acquireSigninClaim(raw, lastDateKey, claimKey, today) {
  const stamp = `${today}#${process.pid}#${Date.now()}`;
  if (!raw || typeof raw.exec !== "function" || typeof raw.prepare !== "function") {
    return { acquired: true, reason: "bot_setting 事务接口不可用，放行" };
  }
  let committed = false;
  try {
    raw.exec("BEGIN IMMEDIATE");
    const get = (key) => {
      const row = raw.prepare("SELECT v FROM bot_setting WHERE k = ?").get(key);
      return String(row?.v ?? "").trim();
    };
    const last = get(lastDateKey);
    if (last === today) {
      return { acquired: false, reason: `今日已签到（${lastDateKey}=${today}）` };
    }
    const old = get(claimKey);
    if (old.startsWith(`${today}#`)) {
      return { acquired: false, reason: `今日已被抢占（${claimKey}=${old}）` };
    }
    raw.prepare(
      "INSERT INTO bot_setting (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v"
    ).run(claimKey, stamp);
    raw.exec("COMMIT");
    committed = true;
    return { acquired: true, reason: `抢占成功（${stamp}）` };
  } catch (err) {
    return {
      acquired: true,
      reason: `抢占事务失败，放行：${err instanceof Error ? err.message : String(err)}`
    };
  } finally {
    if (!committed) {
      try {
        raw.exec("ROLLBACK");
      } catch {
      }
    }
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
    signinScript: join(yunzaiDir, SIGN_ALL_REL),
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
    // batch5 §D1：工作区新键 bot.chat.workspace，旧 bot.mhy.workspace 仅兼容读。
    chatWorkspace: resolveChatWorkspace((key) => readBotSetting(db, key)),
    qqbotToken: (readBotSetting(db, "bot.mhy.qqbot.token") ?? "").trim(),
    qqbotAppId: (readBotSetting(db, "bot.mhy.qqbot.appId") ?? "").trim(),
    qqbotSecret: (readBotSetting(db, "bot.mhy.qqbot.secret") ?? "").trim()
  };
}
function stderrSummary(lines) {
  const hit = lines.find((l) => /(?:ERR_[A-Z_]+|Cannot find|Error:|error:)/u.test(l));
  const line = (hit ?? lines.filter(Boolean).slice(-1)[0] ?? "").trim();
  const cleaned = line.replace(/^\[(?:warn|error|yunzai)\]\s*/u, "").trim();
  return cleaned === "" ? "未知原因（无 stderr 输出）" : cleaned.slice(0, 200);
}
function startYunzaiSupervisor(ctx, cfg, setStatus) {
  let child = null;
  let owns = false;
  let portMisses = 0;
  let stopped = false;
  let timer = null;
  let consecutiveFailures = 0;
  let stderrTail = [];
  let lastStatus = "";
  const setStatusOnce = (value) => {
    if (value === lastStatus) return;
    lastStatus = value;
    try {
      setStatus(value);
    } catch {
    }
  };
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
      stderrTail = [];
      c.stdout?.on("data", (d) => {
        ctx.logger?.debug?.(`[yunzai] ${d.toString().trim()}`);
      });
      c.stderr?.on("data", (d) => {
        const text = d.toString();
        for (const line of text.split(/\r?\n/u)) {
          const t = line.trim();
          if (t === "") continue;
          stderrTail.push(t);
        }
        if (stderrTail.length > 20) stderrTail = stderrTail.slice(-20);
        ctx.logger?.warn?.(`[yunzai] ${text.trim()}`);
      });
      c.on("exit", (code, signal) => {
        ctx.logger?.warn?.(`[as-one] bot-mhy: yunzai exited code=${code} signal=${signal}`);
        child = null;
        if (code === 0) {
          consecutiveFailures = 0;
          setStatusOnce("未运行（已退出）");
          return;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          const reason = stderrSummary(stderrTail);
          ctx.logger?.error?.(
            `[as-one] bot-mhy: yunzai 连续 ${consecutiveFailures} 次启动失败（exit=${code}），最后 stderr（最多 20 行）:
${stderrTail.join("\n")}`
          );
          setStatusOnce(`未运行（启动失败：${reason}）`);
        } else {
          ctx.logger?.warn?.(
            `[as-one] bot-mhy: yunzai 启动失败第 ${consecutiveFailures} 次（exit=${code}），连续 3 次会输出 stderr 摘要`
          );
        }
      });
      ctx.logger?.info?.(`[as-one] bot-mhy: yunzai spawned pid=${c.pid} (${why})`);
      setStatusOnce("运行中");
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
      consecutiveFailures = 0;
      setStatusOnce("运行中");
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
      setStatusOnce("运行中（外部实例）");
      return;
    }
    if (!cfg.yunzaiAutoStart) {
      ctx.logger?.info?.("[as-one] bot-mhy: yunzai.autoStart off, not spawning");
      setStatusOnce("未运行（自动启动已关闭）");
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
var SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1e3;
function pad2(n) {
  return n < 10 ? `0${n}` : String(n);
}
function shanghaiClock(now) {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const day = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
  return { day, minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}
function parseHhmm(hhmm) {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}
function planSigninCatchup(params) {
  if (!params.enabled) return { catchup: false, reason: "签到开关关闭" };
  const clock = shanghaiClock(params.now);
  const last = String(params.lastDate ?? "").trim();
  if (last === clock.day) return { catchup: false, reason: "今日已签到" };
  const target = parseHhmm(params.signinTime);
  if (target === null) return { catchup: false, reason: `签到时刻格式非法（${params.signinTime}）` };
  if (clock.minutes < target) return { catchup: false, reason: "尚未到今天的签到时刻" };
  return {
    catchup: true,
    reason: last === "" ? "今日未签到（无签到记录）" : `今日未签到（上次成功 ${last}）`
  };
}
function startCatchupSignin(params) {
  const plan = planSigninCatchup(params);
  if (!plan.catchup) {
    params.logger.info(`[as-one] bot-mhy: 无需补签（${plan.reason}）`);
    return { triggered: false, reason: plan.reason };
  }
  params.logger.info(`[as-one] bot-mhy: 启动补签（${plan.reason}）`);
  try {
    void Promise.resolve(params.run("catchup")).catch((err) => {
      params.logger.warn(
        `[as-one] bot-mhy: 补签失败：${err instanceof Error ? err.message : String(err)}`
      );
    });
  } catch (err) {
    params.logger.warn(
      `[as-one] bot-mhy: 补签发起失败：${err instanceof Error ? err.message : String(err)}`
    );
  }
  return { triggered: true, reason: plan.reason };
}
function readSignResult(cwd) {
  try {
    const file = join(cwd, SIGN_RESULT_REL);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, "utf-8"));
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
  const entryOk = (r) => {
    const games = Array.isArray(r?.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => String(g?.status ?? "") === "success");
    }
    return r && r.ok === true && r.status === "ok" || starRailSigned(String(r?.message ?? ""));
  };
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
  const ok = results.length > 0 ? okCount > 0 : data.ok === true && okCount > 0;
  if (ok && failed.length === 0) {
    return {
      ok: true,
      summary: `米游社签到完成（${stamp}）：${okCount} 个通行证已签到`
    };
  }
  const details = failed.slice(0, 5).map((f) => `通行证${f.ltuid ?? "?"}(QQ ${f.qq ?? "?"})：${String(f.reason ?? "未说明原因").replace(/\s+/g, " ").slice(0, 120)}`).join("；");
  const more = failed.length > 5 ? `；另有 ${failed.length - 5} 个失败` : "";
  if (ok) {
    return {
      ok: true,
      summary: `米游社签到完成（${stamp}）：成功 ${okCount} 个，失败 ${failed.length} 个${details ? `；${details}` : ""}${more}`
    };
  }
  return {
    ok: false,
    summary: `米游社签到失败（${stamp}）：成功 ${okCount} 个，失败 ${failed.length} 个${details ? `；${details}` : ""}${more}${!details && tail ? `；${tail}` : ""}`
  };
}
function runSignScript(script, cwd, env) {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const c = spawn(process.execPath, [script], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...env ? { env: { ...process.env, ...env } } : {}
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
function isResultFresh(file, today) {
  if (file === null) return false;
  const t = String(file.time ?? "").trim();
  if (t === "") return true;
  const ts = Date.parse(t);
  if (Number.isNaN(ts)) return true;
  return shanghaiClock(new Date(ts)).day === today;
}
async function executeSignin(deps, kind, now) {
  if (deps.claim && !deps.claim(kind)) {
    deps.logger.info("[as-one] bot-mhy: 今日签到已被抢占，本次跳过（不通知）");
    return { ok: false, summary: "今日签到已由更早一次抢占，跳过" };
  }
  const res = await deps.runScript();
  deps.emit({ ok: res.ok, summary: res.summary });
  const file = deps.readResult();
  const results = Array.isArray(file?.results) ? file.results : [];
  const accounts = buildSigninAccounts(results);
  const body = formatSigninNotice(accounts);
  const text = kind === "catchup" ? `⚠️ 补签
${body}` : body;
  if (!signinOverallOk(accounts)) deps.logger.warn(`[as-one] bot-mhy: ${res.summary}`);
  if (res.ok) {
    const day = shanghaiClock(now).day;
    if (isResultFresh(file, day)) {
      deps.writeLastDate(day);
    } else {
      deps.logger.warn(
        `[as-one] bot-mhy: 签到结果不是今天的（${file === null ? "文件缺失" : String(file.time ?? "无时间戳")}），不写 lastDate`
      );
    }
  }
  const failedCount = typeof file?.failedCount === "number" ? file.failedCount : Array.isArray(file?.failed) ? file.failed.length : 0;
  const reportedOkCount = typeof file?.okCount === "number" ? file.okCount : null;
  const hasRealFailure = results.some((r) => {
    const games = Array.isArray(r.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => String(g?.status ?? "") === "failed");
    }
    return /维护中|失败|错误/u.test(String(r.message ?? ""));
  });
  const hasRealSuccess = results.some((r) => {
    const games = Array.isArray(r.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => {
        const status = String(g?.status ?? "");
        const label = String(g?.text ?? "");
        return status === "success" && /签到成功/u.test(label) && !/今日已签到/u.test(label);
      });
    }
    return /签到成功/u.test(String(r.message ?? "")) && !/今日已签到/u.test(String(r.message ?? ""));
  });
  const noopOnly = reportedOkCount === 0 && failedCount === 0 && !hasRealSuccess && !hasRealFailure && results.length > 0;
  if (noopOnly) {
    deps.logger.info(
      `[as-one] bot-mhy: ${kind === "catchup" ? "补签" : "签到"}结果全是「今日已签到」/跳过，不发通知`
    );
  } else {
    await deps.notify(text);
  }
  deps.logger.info(
    `[as-one] bot-mhy: signin ${kind === "catchup" ? "补签 " : ""}${res.ok ? "ok" : "failed"}；${res.summary}`
  );
  return res;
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
      const writeYunzaiStatus = (value) => {
        try {
          core.runtime.db.botSetting?.set?.("bot.mhy.yunzai.status", value);
        } catch {
        }
      };
      const yunzai = startYunzaiSupervisor(ctx, cfg, writeYunzaiStatus);
      if (cfg.signinEnabled) {
        const claimOnce = (kind) => {
          if (kind === "catchup") {
            const plan = planSigninCatchup({
              enabled: cfg.signinEnabled,
              lastDate: readBotSetting(core.runtime.db.botSetting, SIGNIN_LAST_DATE_KEY),
              signinTime: cfg.signinTime,
              now: /* @__PURE__ */ new Date()
            });
            if (!plan.catchup) {
              ctx.logger?.info?.(`[as-one] bot-mhy: 无需补签（${plan.reason}）`);
              return false;
            }
          }
          const today = shanghaiClock(/* @__PURE__ */ new Date()).day;
          const result = acquireSigninClaim(
            core.runtime.db.raw,
            SIGNIN_LAST_DATE_KEY,
            SIGNIN_CLAIM_KEY,
            today
          );
          if (!result.acquired) {
            ctx.logger?.info?.(
              `[as-one] bot-mhy: 今日签到已被抢占（${result.reason}），本次跳过`
            );
          }
          return result.acquired;
        };
        const ownerOpenId = () => String(readBotSetting(core.runtime.db.botSetting, OWNER_OPENID_SETTING_KEY) ?? "").trim();
        let ownerWarned = false;
        const deps = {
          runScript: async () => {
            try {
              spawnSync(
                process.execPath,
                [
                  join(
                    dirname(fileURLToPath(import.meta.url)),
                    "..",
                    "scripts",
                    "ensure-sign-all-patch.mjs"
                  ),
                  cfg.yunzaiDir
                ],
                { cwd: join(dirname(fileURLToPath(import.meta.url)), ".."), windowsHide: true, timeout: 15e3 }
              );
            } catch {
            }
            return runSignScript(cfg.signinScript, cfg.yunzaiDir);
          },
          readResult: () => readSignResult(cfg.yunzaiDir),
          notify: async (text) => {
            const owner = ownerOpenId();
            if (owner === "") {
              if (!ownerWarned) {
                ownerWarned = true;
                ctx.logger?.warn?.("[as-one] bot-mhy: 主人未绑定（bot.owner.openid 为空），签到通知不推送");
              }
              return;
            }
            const channel = ctx.get("asOneBotChannel");
            if (typeof channel?.send !== "function") {
              ctx.logger?.warn?.("[as-one] bot-mhy: 机器人通道不可用，签到通知不推送");
              return;
            }
            try {
              await channel.send({ kind: "private", id: owner }, text, { replyTo: "none" });
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 签到通知发送失败：${err instanceof Error ? err.message : String(err)}`
              );
            }
          },
          emit: (payload) => {
            ctx.emit("as-one:bot:mhy-signin", payload);
          },
          /** 跨实例抢占（定时/补签都在 executeSignin 入口调用）。 */
          claim: claimOnce,
          writeLastDate: (day) => {
            try {
              core.runtime.db.botSetting?.set?.(SIGNIN_LAST_DATE_KEY, day);
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 写 ${SIGNIN_LAST_DATE_KEY} 失败：${err instanceof Error ? err.message : String(err)}`
              );
            }
          },
          logger: {
            info: (message) => {
              ctx.logger?.info?.(message);
            },
            warn: (message) => {
              ctx.logger?.warn?.(message);
            }
          }
        };
        let running = false;
        const runSignin = async (kind) => {
          if (running) {
            ctx.logger?.warn?.("[as-one] bot-mhy: 上一次签到仍在进行，本次跳过");
            return;
          }
          running = true;
          try {
            await executeSignin(deps, kind, /* @__PURE__ */ new Date());
          } finally {
            running = false;
          }
        };
        scheduleDaily(() => runSignin("scheduled"), cfg.signinTime, ctx);
        startCatchupSignin({
          enabled: cfg.signinEnabled,
          lastDate: readBotSetting(core.runtime.db.botSetting, SIGNIN_LAST_DATE_KEY),
          signinTime: cfg.signinTime,
          now: /* @__PURE__ */ new Date(),
          run: runSignin,
          logger: {
            info: (message) => {
              ctx.logger?.info?.(message);
            },
            warn: (message) => {
              ctx.logger?.warn?.(message);
            }
          }
        });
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
  SIGNIN_CLAIM_KEY,
  SIGNIN_LAST_DATE_KEY,
  acquireSigninClaim,
  apply,
  defaultYunzaiDir,
  executeSignin,
  inject,
  name,
  parseMhyNotifyTargets,
  planSigninCatchup,
  resolveConfig,
  shanghaiClock,
  starRailSigned,
  startCatchupSignin,
  summarizeSignin
};
//# sourceMappingURL=bot-mhy.js.map
