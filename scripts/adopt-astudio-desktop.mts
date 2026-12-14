/**
 * AStudio 桌面 session 重新采纳 —— 覆盖库里的旧网页登录态。
 *
 * 为什么需要（用户 2026-12-15 实测）：AStudio 客户端一直登录着，但库里存的是
 * **网页登录**时代（2026-12-12）的 cookie，上游回 `80000 登录异常，请重新登录`
 * ⇒ 渠道页显示「AStudio 签到查询失败」。而桌面 session 文件
 * （`%LOCALAPPDATA%\Programs\AStudio Data\userdata\astron-session.json`）里是
 * **当前**的会话（`ssoSessionId` / `modelBearerToken`），发现逻辑本身是好的
 * （`discoverAstudioDesktopAccounts()` 能找到）—— 缺的只是「把桌面 session 写进库」。
 *
 * 流程：备份 DB → 读桌面 session → upsert credential 行（provider=astudio）
 * → 打印库内现状。凭据只进 credential 表（唯一真源，AGENTS.md）。
 *
 * 用法：`npx tsx scripts/adopt-astudio-desktop.mts`
 */
import { DatabaseSync } from "node:sqlite";
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { discoverAstudioDesktopAccounts } from "../core/connectors/astudio-at-rest.js";

const dataDir = join(homedir(), ".as-one");
const dbPath = join(dataDir, "as-one.db");
const stamp = new Date().toISOString().replace(/[:.]/g, "-").slice(0, 19);
const bakDir = join(dataDir, "backup", `astudio-adopt-${stamp}`);
mkdirSync(bakDir, { recursive: true });
for (const suffix of ["", "-wal", "-shm"]) {
  const f = dbPath + suffix;
  if (existsSync(f)) copyFileSync(f, join(bakDir, `as-one.db${suffix}`));
}
console.log("备份 →", bakDir);

const sessions = await discoverAstudioDesktopAccounts();
const s = sessions[0];
if (!s) throw new Error("未发现 AStudio 桌面 session");
console.log("桌面 session:", s.sessionPath, "uid:", s.uid, "accountId:", s.accountId);

// JWT exp（毫秒）
const jwtExpMs = (jwt) => {
  try {
    const part = String(jwt).split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
    const exp = payload.exp;
    return typeof exp === "number" && exp > 0 ? Math.round(exp * 1000) : null;
  } catch {
    return null;
  }
};

const raw = {
  ssoSessionId: s.ssoSessionId ?? null,
  account_id: s.accountId,
  accountId: s.accountId,
  token: s.token,
  cookie_token: s.token,
  uid: s.uid ?? null,
  source: "astudio-desktop",
};
const expiresMs = jwtExpMs(s.modelBearerToken);

const db = new DatabaseSync(dbPath);
db.exec("BEGIN IMMEDIATE");
db.prepare(
  `INSERT INTO credential (provider, username, secret, refresh_secret, expires_at, raw_json)
   VALUES (?, ?, ?, ?, ?, ?)
   ON CONFLICT(provider, username) DO UPDATE SET
     secret = excluded.secret,
     refresh_secret = excluded.refresh_secret,
     expires_at = excluded.expires_at,
     raw_json = excluded.raw_json`,
).run(
  "astudio",
  s.uid ?? s.accountId,
  s.modelBearerToken,
  null,
  expiresMs === null ? null : Math.floor(expiresMs / 1000),
  JSON.stringify(raw),
);
db.exec("COMMIT");
const row = db.prepare("SELECT username, length(secret), expires_at FROM credential WHERE provider='astudio'").all();
console.log("库内 astudio 凭据:", JSON.stringify(row));
db.close();
