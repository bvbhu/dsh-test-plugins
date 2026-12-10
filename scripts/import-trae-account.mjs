/**
 * 从**任意** Trae profile 的 `storage.json` 导入一个账号到 as-one 凭据库。
 *
 * 为什么需要它：`discoverTraeAccounts()` 只扫标准目录
 * （`%APPDATA%\Trae CN|Trae|TRAE SOLO CN|TRAE SOLO\User\globalStorage\storage.json`）。
 * 多实例方案（`--user-data-dir=D:\trae-profiles\acct2`）的 profile 在别处，
 * 标准发现看不到，所以给一个显式路径入口 —— 复用同一条解析链
 * （`parseTraeDesktopStorage` → `adoptVaultFields`），不另写解密/字段映射。
 *
 * 实现说明：仓库内部的连接器/凭据模块是 TypeScript（`core/**` / `panel/**` 且内部
 * import 写的是 `.js` 说明符），普通 node 无法直接 import。本脚本因此先用 esbuild
 * 把内联 TS 入口打成临时 ESM 再执行 —— 与开发期 `pnpm verify` 的跑法一致，
 * 不引入新依赖（esbuild 已是 devDependency）。
 *
 * 用法：
 *   node scripts/import-trae-account.mjs --path "D:\trae-profiles\acct2\User\globalStorage\storage.json" --name bvbhu7565
 *   node scripts/import-trae-account.mjs --dir D:\trae-profiles\acct2 --name bvbhu7565   # 自动拼 User/globalStorage/storage.json
 *   node scripts/import-trae-account.mjs --dir "C:\Users\me\AppData\Roaming\Trae CN" --dry-run
 *
 * 安全：
 * - 不打印 token 明文（只给长度/前 12 字符 + JWT 的 uid/exp）；
 * - 目标用户名已存在且 `user_id` 不同 → **拒绝**（同名不同号保护，2026-12-10 事故）；
 * - 同名同 user_id → 视为更新令牌（正常覆盖）；
 * - 写库前自动 `VACUUM INTO` 备份整库。
 */
import { existsSync, mkdtempSync, writeFileSync, rmSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { pathToFileURL, fileURLToPath } from "node:url";

function arg(name, fallback) {
	const i = process.argv.indexOf(`--${name}`);
	return i > 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const dryRun = process.argv.includes("--dry-run");
const name = arg("name", "");
const pathArg = arg("path", "");
const dirArg = arg("dir", "");
const dbPath = arg("db", join(homedir(), ".as-one", "as-one.db"));

const storagePath = pathArg
	? resolve(pathArg)
	: dirArg
		? join(resolve(dirArg), "User", "globalStorage", "storage.json")
		: "";
if (!storagePath) throw new Error("需要 --path <storage.json> 或 --dir <profile 目录>");
if (!existsSync(storagePath)) throw new Error(`找不到 ${storagePath}`);
if (!name && !dryRun) throw new Error("需要 --name <用户名>（如 bvbhu7565）");

// 内联 TS 入口：只在临时目录存在，跑完即删。
const entry = `
import { parseTraeDesktopStorage } from ${JSON.stringify(fileURLToPath(new URL("../core/connectors/discover.ts", import.meta.url)).replace(/\\\\/g, "/"))};
import { adoptVaultFields } from ${JSON.stringify(fileURLToPath(new URL("../panel/adopt-fields.ts", import.meta.url)).replace(/\\\\/g, "/"))};
import { openDatabase } from ${JSON.stringify(fileURLToPath(new URL("../core/db/database.ts", import.meta.url)).replace(/\\\\/g, "/"))};
import { CredentialVault } from ${JSON.stringify(fileURLToPath(new URL("../core/config/credentials.ts", import.meta.url)).replace(/\\\\/g, "/"))};
import { DbCredentialBackend } from ${JSON.stringify(fileURLToPath(new URL("../core/db/credential-backend.ts", import.meta.url)).replace(/\\\\/g, "/"))};
import { wallNow } from ${JSON.stringify(fileURLToPath(new URL("../core/scheduler/engine.ts", import.meta.url)).replace(/\\\\/g, "/"))};

const storagePath = ${JSON.stringify(storagePath)};
const name = ${JSON.stringify(name)};
const dbPath = ${JSON.stringify(dbPath)};
const dryRun = ${dryRun ? "true" : "false"};

const acc = parseTraeDesktopStorage(storagePath, "cn");
let claims = {};
try { claims = JSON.parse(Buffer.from(String(acc.token).split(".")[1], "base64url").toString("utf8")); } catch {}
console.log("解析结果:", {
  path: storagePath,
  display_name: acc.username,
  user_id: acc.user_id,
  region: acc.region,
  host: acc.host,
  token_len: acc.token ? acc.token.length : 0,
  token_head: acc.token ? String(acc.token).slice(0, 12) + "..." : null,
  jwt_uid: claims?.data?.id ?? null,
  jwt_exp: claims?.exp ? new Date(claims.exp * 1000).toISOString() : null,
  has_refresh: Boolean(acc.extra && acc.extra.refresh_token),
});
if (dryRun) process.exit(0);

const db = openDatabase(dbPath);
const backup = dbPath + ".bak-" + new Date().toISOString().replace(/[:.]/g, "-");
db.raw.exec("VACUUM INTO '" + backup.replace(/'/g, "''") + "'");
console.log("备份 ->", backup);

const existing = db.raw.prepare("SELECT username, raw_json FROM credential WHERE provider='trae' AND username=?").get(name);
if (existing) {
  const raw = JSON.parse(existing.raw_json ?? "{}");
  if (raw.user_id && acc.user_id && raw.user_id !== acc.user_id) {
    throw new Error("用户名 " + name + " 已被另一个账号占用(user_id=" + raw.user_id + ")，拒绝覆盖；请换一个 --name");
  }
}

const extra = {
  ...(acc.extra ?? {}),
  source: acc.source,
  edition: acc.edition ?? null,
  user_id: acc.user_id ?? null,
  host: acc.host ?? null,
  domain: acc.host ? new URL(acc.host).hostname : null,
  token_expires_at_ms: acc.token_expires_at_ms ?? null,
  adopted_from: "script:" + storagePath,
};
const fields = adoptVaultFields({ nowSec: wallNow(), region: acc.region ?? undefined, extra });
const vault = new CredentialVault(new DbCredentialBackend(db));
await vault.put({
  provider: "trae",
  username: name,
  secret: acc.token,
  refreshSecret: fields.refreshSecret,
  expiresAt: fields.expiresAt,
  raw: fields.raw,
});
console.log("已导入:", name);
console.log("当前 trae 账号:", db.raw.prepare("SELECT username, expires_at FROM credential WHERE provider='trae' ORDER BY username").all());
db.close();
`;

const { build } = await import("esbuild");
const tmp = mkdtempSync(join(tmpdir(), "as-one-trae-import-"));
const entryFile = join(tmp, "entry.ts");
const outFile = join(tmp, "entry.mjs");
writeFileSync(entryFile, entry, "utf8");
try {
	await build({
		entryPoints: [entryFile],
		bundle: true,
		platform: "node",
		format: "esm",
		outfile: outFile,
		logLevel: "error",
	});
	await import(pathToFileURL(outFile).href);
} finally {
	rmSync(tmp, { recursive: true, force: true });
}
