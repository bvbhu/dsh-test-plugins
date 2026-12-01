/**
 * 签到通知推送走 yunzai 官方机器人（appid 1905667918）—— 用户 2026-12-01 定案
 * （docs/bot-settings-page-impl.md §三.3）。
 *
 * 不再用 asOneBotChannel.send（那是 as-one 自己的机器人通道）。这里独立走
 * QQ 官方 HTTP API：
 * 1. token 解析：优先 `bot.mhy.qqbot.token`（`appId:secret` 或 yunzai 的
 *    `id:appid:Token:secret:1:0` 六段格式），否则读 yunzai 目录
 *    `config/QQBot.yaml` 的 `token` 条目（同样六段，appid=第 2 段、secret=第 4 段）；
 * 2. `POST https://bots.qq.com/app/getAppAccessToken` 换 access_token；
 * 3. `POST https://api.bot.qq.com/v2/{users|groups}/{openid}/messages`。
 *
 * openid：官方机器人只认 openid，不认 QQ 号/群号。本机尽力从 yunzai 的
 * sqlite 库里读 `qq → openid` 映射（icqq/QQBot 插件缓存）；读不到就不猜——
 * 调用方跳过该目标并 warn。
 */

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** 官方机器人凭据（appId + secret）。 */
export interface QqbotPushCredential {
  appId: string;
  secret: string;
}

/** getAppAccessToken 响应（TTL 7200s）。 */
const ACCESS_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const API_BASE = "https://api.bot.qq.com";
const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * 解析 yunzai `config/QQBot.yaml` 里的 token 条目。
 *
 * yunzai 条目形如 `- 1000:1905667918:TokenValue:SecretValue:1:0`
 * （id:appid:token:secret:1:0）。也接受 `appId:secret` 两段简写。
 * 返回第一个可解析的条目；没有 → null。
 */
export function parseQqbotYamlToken(text: string): QqbotPushCredential | null {
  const lines = String(text ?? "").split(/\r?\n/);
  let inToken = false;
  for (const rawLine of lines) {
    const line = rawLine.replace(/\t/g, "  ");
    const trimmed = line.trim();
    if (trimmed === "") continue;
    // 进入 token: 段（支持 `token:` 后同行写数组的第一项）。
    if (/^token\s*:/i.test(trimmed)) {
      inToken = true;
      const inline = trimmed.slice(trimmed.indexOf(":") + 1).replace(/^\[/, "").trim();
      if (inline !== "" && inline !== "[]") {
        const parsed = parseTokenEntry(inline.replace(/^-\s*/, "").replace(/["',\]]+$/g, ""));
        if (parsed) return parsed;
      }
      continue;
    }
    if (!inToken) continue;
    // 顶层键（非缩进、非列表项）→ token 段结束。
    if (!/^\s/.test(rawLine) && !/^-/.test(trimmed)) break;
    if (!trimmed.startsWith("-")) continue;
    const value = trimmed.slice(1).trim().replace(/["',\]]+$/g, "");
    const parsed = parseTokenEntry(value);
    if (parsed) return parsed;
  }
  return null;
}

/** 单条 token 文本 → 凭据：六段（id:appid:token:secret:1:0）或两段（appId:secret）。 */
export function parseTokenEntry(value: string): QqbotPushCredential | null {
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

/** 读 yunzai 目录下的 config/QQBot.yaml → 凭据；文件缺失/无条目 → null。 */
export function readYunzaiQqbotCredential(yunzaiDir: string): QqbotPushCredential | null {
  try {
    const file = join(yunzaiDir, "config", "QQBot.yaml");
    if (!existsSync(file)) return null;
    return parseQqbotYamlToken(readFileSync(file, "utf-8"));
  } catch {
    return null;
  }
}

/**
 * 解析凭据（用户 2026-12-01 定案，三档优先级）：
 * 1. `bot.mhy.qqbot.appId` + `bot.mhy.qqbot.secret`（设置页「机器人账号」卡填的，
 *    拼成 `appId:secret` —— UI 新键，此前后端不读，用户填了不生效）；
 * 2. `bot.mhy.qqbot.token`（手填 token，两段 `appId:secret` 或 yunzai 六段格式皆可）；
 * 3. yunzai 目录 `config/QQBot.yaml` 的 token 首条目；
 * 三步都空 → null（调用方 warn 一次「凭据未配置」，不猜）。
 */
export function resolvePushCredential(
  settingToken: string | undefined,
  yunzaiDir: string,
  settings?: { appId?: string; secret?: string },
): QqbotPushCredential | null {
  const appId = String(settings?.appId ?? "").trim();
  const secret = String(settings?.secret ?? "").trim();
  if (appId !== "" && secret !== "") return { appId, secret };
  const raw = String(settingToken ?? "").trim();
  if (raw !== "") {
    const parsed = parseTokenEntry(raw) ?? parseQqbotYamlToken(`token:\n  - ${raw}`);
    if (parsed) return parsed;
  }
  return readYunzaiQqbotCredential(yunzaiDir);
}

type FetchLike = (url: string, init?: {
  method?: string;
  headers?: Record<string, string>;
  body?: string;
  signal?: AbortSignal;
}) => Promise<{ ok: boolean; status: number; text(): Promise<string> }>;

/** JSON HTTP 请求（fetch + 超时）；非 JSON → 抛错。 */
async function fetchJson(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
  doFetch: FetchLike,
  timeoutMs: number,
): Promise<unknown> {
  const res = await doFetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`QQ 官方机器人：响应不是 JSON（HTTP ${res.status}）`);
  }
}

/** 换 access_token（POST getAppAccessToken {appId, clientSecret} → {access_token}）。 */
export async function fetchAccessToken(
  credential: QqbotPushCredential,
  doFetch: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<string> {
  const resp = (await fetchJson(
    ACCESS_TOKEN_URL,
    {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ appId: credential.appId, clientSecret: credential.secret }),
    },
    doFetch,
    timeoutMs,
  )) as Record<string, unknown> | null;
  const token = typeof resp?.access_token === "string" ? resp.access_token : "";
  if (token === "") {
    const detail = resp?.message ?? resp?.msg ?? resp?.code ?? "unknown";
    throw new Error(`QQ 官方机器人 access_token 获取失败（${String(detail)}）`);
  }
  return token;
}

/** 发送 URL：私聊 /v2/users/{openid}/messages，群 /v2/groups/{openid}/messages。 */
export function signinPushUrl(kind: "private" | "group", openId: string): string {
  const seg = kind === "group" ? "groups" : "users";
  return `${API_BASE}/v2/${seg}/${encodeURIComponent(openId)}/messages`;
}

/** 发送一条纯文本消息（msg_type=0）；错误码非 0 → 抛错。 */
export async function pushSigninMessage(
  a: {
    credential: QqbotPushCredential;
    accessToken: string;
    kind: "private" | "group";
    openId: string;
    text: string;
  },
  doFetch: FetchLike = fetch as unknown as FetchLike,
  timeoutMs = DEFAULT_TIMEOUT_MS,
): Promise<void> {
  const resp = (await fetchJson(
    signinPushUrl(a.kind, a.openId),
    {
      method: "POST",
      headers: {
        Authorization: `QQBot ${a.accessToken}`,
        "X-Union-Appid": a.credential.appId,
        "Content-Type": "application/json",
      },
      body: JSON.stringify({ msg_type: 0, content: a.text }),
    },
    doFetch,
    timeoutMs,
  )) as Record<string, unknown> | null;
  const errcode = resp?.errcode ?? resp?.err_code;
  if (typeof errcode === "number" && errcode !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(resp?.errmsg ?? errcode)}`);
  }
  const code = resp?.code;
  if (typeof code === "number" && code !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(resp?.message ?? code)}`);
  }
}

/**
 * 尽力从 yunzai 的 sqlite 库里读 qq → openid 映射。
 *
 * icqq/QQBot 插件把「QQ 号 ↔ 官方 openid」缓存在 `data/**` 的 sqlite 库里
 * （表名/列名随插件版本变化，常见 openid + uin/qq/botQQ）。这里只做保守扫描：
 * 找到「有 openid 列 + 有 uin/qq 列」的表就读出来；任何异常都返回空表（不猜）。
 * 调用方对拿不到 openid 的目标跳过并 warn。
 */
export function scanOpenIds(dbFile: string): Map<string, string> {
  const out = new Map<string, string>();
  let db: DatabaseSync | null = null;
  try {
    db = new DatabaseSync(`file:${dbFile.replace(/\\/g, "/")}?mode=ro`, { readOnly: true });
    const tables = db
      .prepare("SELECT name FROM sqlite_master WHERE type='table'")
      .all() as Array<{ name?: unknown }>;
    for (const t of tables) {
      const name = typeof t.name === "string" ? t.name : "";
      if (name === "" || name.startsWith("sqlite_")) continue;
      let cols: string[] = [];
      try {
        cols = (
          db.prepare(`PRAGMA table_info("${name.replace(/"/g, '""')}")`).all() as Array<{ name?: unknown }>
        ).map((c) => (typeof c.name === "string" ? c.name.toLowerCase() : ""));
      } catch {
        continue;
      }
      const openidCol = cols.find((c) => c === "openid");
      const qqCol = cols.find((c) => ["uin", "qq", "botqq", "user_id", "userid"].includes(c));
      if (openidCol === undefined || qqCol === undefined) continue;
      try {
        const rows = db
          .prepare(
            `SELECT "${openidCol}" AS openid, "${qqCol}" AS uin FROM "${name.replace(/"/g, '""')}" LIMIT 5000`,
          )
          .all() as Array<{ openid?: unknown; uin?: unknown }>;
        for (const r of rows) {
          const openid = typeof r.openid === "string" ? r.openid.trim() : "";
          const uin = typeof r.uin === "string" ? r.uin.trim() : typeof r.uin === "number" ? String(r.uin) : "";
          if (openid !== "" && uin !== "" && !out.has(uin)) out.set(uin, openid);
        }
      } catch {
        /* 单表失败不影响其余表 */
      }
    }
  } catch {
    return out;
  } finally {
    try {
      db?.close();
    } catch {}
  }
  return out;
}

/** 扫 yunzai 目录下 data/** 与顶层 *.db 的候选 sqlite 库（最多 20 个文件）。 */
export function collectYunzaiOpenIds(yunzaiDir: string): Map<string, string> {
  const out = new Map<string, string>();
  const candidates: string[] = [];
  const walk = (dir: string, depth: number): void => {
    if (depth > 4 || candidates.length >= 20) return;
    let names: string[];
    try {
      names = readdirSync(dir);
    } catch {
      return; // 不是目录（文件）或不可读 → 跳过
    }
    for (const name of names) {
      if (candidates.length >= 20) return;
      const full = join(dir, name);
      if (/\.(db|sqlite|sqlite3)$/i.test(name)) candidates.push(full);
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
