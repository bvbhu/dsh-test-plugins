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
 * 流程：备份 DB → 读桌面 session → 经 **vault** upsert credential 行（provider=astudio）
 * → 打印库内现状。凭据只进 credential 表（唯一真源，AGENTS.md）。
 *
 * ⚠️ **为什么必须走 vault 而不是裸 SQL**（2026-12-15 修，task-31 凭据统一化）：
 * 旧实现直接 `INSERT ... ON CONFLICT DO UPDATE SET raw_json = excluded.raw_json`，
 * 有两个副作用：
 * 1. **整体覆盖 raw**：库里已有的 `astudio_checkin`（签到记录）、`region` 等字段
 *    会被一键抹掉 —— 账号看着「刚采纳过」，签到历史却丢了；
 * 2. **绕开 vault**：不经过 `DbCredentialBackend` 的 `credential.set` upsert 语义，
 *    也不发 `CredentialVault` 的变更事件，将来 vault 换后端（文件/DSH）时这条路径会
 *    静默失联。
 * 改成 `openDatabase + DbCredentialBackend + vault.put` 后，secret/refreshSecret/
 * expiresAt 是「给了才覆盖」，raw 由本脚本**显式合并**（vault.put 的 raw 是整体替换，
 * 所以先读现有 raw 再 spread），签到记录等既有字段得以保留。
 *
 * 用法：`npx tsx scripts/adopt-astudio-desktop.mts`
 * 测试用：`AS_ONE_DB=<临时库路径> npx tsx scripts/adopt-astudio-desktop.mts`
 * （只换库文件，桌面 session 仍读本机真值；用来验证 raw 合并不会丢既有字段。）
 */
import { copyFileSync, existsSync, mkdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { discoverAstudioDesktopAccounts } from "../core/connectors/astudio-at-rest.js";
import { CredentialVault } from "../core/config/credentials.js";
import { DbCredentialBackend } from "../core/db/credential-backend.js";
import { openDatabase } from "../core/db/database.js";

const dataDir = join(homedir(), ".as-one");
// 默认就是生产库；`AS_ONE_DB` 只给「验证 raw 合并」的一次性临时库用，
// 避免为了证明合并语义而去动生产库里的真实凭据。
const dbPath = process.env["AS_ONE_DB"]?.trim() || join(dataDir, "as-one.db");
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

/** 模型 Bearer 的 JWT exp（毫秒）；解析不出 → null（未知，不虚报）。 */
const jwtExpMs = (jwt: string): number | null => {
  try {
    const part = String(jwt).split(".")[1];
    if (!part) return null;
    const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8")) as { exp?: unknown };
    const exp = payload.exp;
    return typeof exp === "number" && exp > 0 ? Math.round(exp * 1000) : null;
  } catch {
    return null;
  }
};

const username = s.uid ?? s.accountId;
const expiresMs = jwtExpMs(s.modelBearerToken);

// 只放**本次确实读到**的字段：null/undefined 不写，避免把库里已知的好值抹成空。
const fresh: Record<string, unknown> = {
  ...(s.ssoSessionId ? { ssoSessionId: s.ssoSessionId } : {}),
  account_id: s.accountId,
  accountId: s.accountId,
  ...(s.token ? { token: s.token, cookie_token: s.token } : {}),
  ...(s.uid ? { uid: s.uid } : {}),
  source: "astudio-desktop",
};

const db = openDatabase(dbPath);
const vault = new CredentialVault(new DbCredentialBackend(db));
try {
  // 先确认 provider 行在（credential.provider 是外键，缺了会报错且信息不直观）。
  if (!db.provider.get("astudio")) {
    throw new Error("provider 行 astudio 不存在 —— credential.provider 是外键，先建 provider 再采纳");
  }
  // ⚠️ vault.put 的 raw 是**整体替换**（`core/config/credentials.ts:658`），
  // 所以合并要在这里做：保留库里已有的 astudio_checkin / region / adopted_at_ms 等。
  const existing = await vault.get("astudio", username);
  const raw: Record<string, unknown> = { ...(existing?.raw ?? {}), ...fresh };
  await vault.put({
    provider: "astudio",
    username,
    secret: s.modelBearerToken,
    // refreshSecret 不传 = 保留库里原值（AStudio 是长期 token，没有 refresh）。
    ...(expiresMs === null ? {} : { expiresAt: Math.floor(expiresMs / 1000) }),
    raw,
  });
  const row = db.raw
    .prepare("SELECT username, length(secret) AS secret_len, expires_at FROM credential WHERE provider='astudio'")
    .all();
  console.log("库内 astudio 凭据:", JSON.stringify(row));
  // 三件套自检：渠道额度/签到都靠它们（`src/plugin-builtin-astudio.ts:95-119`）。
  const keys = ["ssoSessionId", "accountId", "cookie_token"] as const;
  const missing = keys.filter((k) => raw[k] === undefined || raw[k] === null || raw[k] === "");
  console.log(
    missing.length === 0
      ? "raw 三件套齐备: ssoSessionId / accountId / cookie_token ✓"
      : `⚠️ raw 缺字段: ${missing.join(", ")}`,
  );
  if (missing.length > 0) process.exitCode = 1;
} finally {
  vault.close();
  db.close();
}
