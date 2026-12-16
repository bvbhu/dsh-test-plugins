/**
 * 清掉 minimax 全部凭据行（用户 2026-12-16 定案：「清掉我后续重新登录」）。
 *
 * 背景：1118 / 7565 的 refresh_token 早被上游作废；minimax / minimax#2 是我裸调
 * `minimaxRefreshToken` 探测时消耗掉轮换 token 搞坏的（没写回）。四个都不可用，
 * 用户选择全部清掉、之后自己重新授权。
 *
 * 先备份 as-one.db（WAL 模式要同时拷 -wal/-shm），再删行；打印删掉的行供核对。
 * 用法：node scripts/clear-minimax-credentials.mjs [--apply]
 */
import { copyFileSync, existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const APPLY = process.argv.includes("--apply");
const DB = process.env.AS_ONE_DB ?? join(homedir(), ".as-one", "as-one.db");
const PROVIDER = "minimax";

if (!existsSync(DB)) {
  console.error(`找不到数据库：${DB}`);
  process.exit(1);
}

const db = new DatabaseSync(DB);
const rows = db.prepare("SELECT username, expires_at FROM credential WHERE provider = ? ORDER BY username").all(PROVIDER);
if (rows.length === 0) {
  console.log("没有 minimax 凭据行，无需清理。");
  db.close();
  process.exit(0);
}

console.log(`将删除 ${rows.length} 行 minimax 凭据：`);
for (const r of rows) {
  const exp = r.expires_at ? new Date(Number(r.expires_at) * 1000).toLocaleString("zh-CN") : "(无)";
  console.log(`  ${r.username}  expires_at=${exp}`);
}

if (!APPLY) {
  console.log("\n(dry-run；加 --apply 真删)");
  db.close();
  process.exit(0);
}

// 备份：主库 + WAL/SHM（不备份就可能在 checkpoint 前丢最近写入）。
const stamp = new Date().toISOString().replace(/[:.]/g, "-");
const backup = `${DB}.bak-minimax-${stamp}`;
copyFileSync(DB, backup);
for (const suffix of ["-wal", "-shm"]) {
  if (existsSync(`${DB}${suffix}`)) copyFileSync(`${DB}${suffix}`, `${backup}${suffix}`);
}
console.log(`\n已备份到：${backup}`);

const deleted = db.prepare("DELETE FROM credential WHERE provider = ?").run(PROVIDER);
console.log(`✓ 删除 ${deleted.changes} 行 minimax 凭据。`);
const left = db.prepare("SELECT COUNT(*) AS n FROM credential WHERE provider = ?").get(PROVIDER);
console.log(`剩余 minimax 凭据行：${left.n}`);
db.close();
