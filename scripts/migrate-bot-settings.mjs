#!/usr/bin/env node
/**
 * 一次性数据迁移:把 `setting` 表里的 **bot.\* 键**搬到独立表 `bot_setting`
 * (用户 m02265/m02331 定案:bot 组配置独立建表,与网关 setting 解耦)。
 *
 * 背景:bot 行(通道/mhy)此前读 setting 表的 bot.channel.snowLuma.* /
 * bot.mhy.* / bot.tier.* / bot.wakeup.* 键;重构后统一只读 bot_setting。
 * 旧库升级时若不搬,用户已保存的 bot 配置会"看起来丢了"。
 *
 * ## 规则
 * - 只搬**配置类** bot.* 键(白名单前缀):`bot.channel.` / `bot.mhy.` /
 *   `bot.tier.` / `bot.wakeup.` —— 这四族是 bot 行(通道/mhy/分级/唤醒名单)
 *   的配置,重构后统一只读 bot_setting;
 * - `bot.chat.session.*` / `bot.assistant.session.*` 这类**运行时会话键**仍由
 *   chat/assistant 行读写 setting 表,不在本次迁移范围(报告里会列出,不搬);
 * - bot_setting 里**已存在同键**时:值相同 → 直接删旧行;值不同 →
 *   保留 bot_setting 的值(新真源优先),旧行**不删**并在报告里列出,
 *   由人工确认后处理;
 * - 搬完删 setting 里的旧行,避免双真源。
 *
 * ## 用法
 *
 * ```bash
 * node scripts/migrate-bot-settings.mjs            # 预演(默认,只读)
 * node scripts/migrate-bot-settings.mjs --apply   # 真写(先备份,再单事务)
 * ```
 *
 * 安全措施(与 migrate-provider-names.mjs 同款):
 * - 真写前先 `VACUUM INTO` 备份(库文件是唯一真源,跑前必须留底);
 * - 全程一个 `BEGIN IMMEDIATE` 事务,失败整体回滚;
 * - 跑完做 `PRAGMA integrity_check`。
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const PREFIX = "bot.";
const KEYS_SQL = "substr(k, 1, ?) = ?";
/** 配置类 bot.* 键白名单:这四族随 bot 行重构迁入 bot_setting。 */
const CONFIG_PREFIXES = ["bot.channel.", "bot.mhy.", "bot.tier.", "bot.wakeup."];

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const apply = process.argv.includes("--apply");
const dbPath = argOf("--db", join(homedir(), ".as-one", "as-one.db"));
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到库:${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");

function tableExists(handle, name) {
  return (
    handle.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name = ?").get(name) !==
    undefined
  );
}

console.log(`库:${dbPath}`);
console.log(`模式:${apply ? "真写(会先备份)" : "预演(只读,不改一个字)"}`);

if (!tableExists(db, "setting")) {
  console.log("\n✓ 旧库没有 setting 表,无需迁移");
  db.close();
  process.exit(0);
}

const allBot = db
  .prepare(`SELECT * FROM setting WHERE ${KEYS_SQL} ORDER BY k`)
  .all(PREFIX.length, PREFIX);
const isConfigKey = (row) => CONFIG_PREFIXES.some((p) => String(row.k).startsWith(p));
const candidates = allBot.filter(isConfigKey);
const outOfScope = allBot.filter((r) => !isConfigKey(r));

console.log(`\n── setting 里的 bot.* 键(${allBot.length} 个)──`);
for (const row of allBot) {
  const tag = isConfigKey(row) ? "" : "  ← 运行时会话键,留在 setting";
  console.log(`  ${row.k} = ${row.v}${tag}`);
}

if (!tableExists(db, "bot_setting")) {
  console.log("\n! 库里还没有 bot_setting 表 —— 先升级 schema(openDatabase 建表)再跑本脚本");
  db.close();
  process.exit(2);
}

const conflicts = [];
const moved = [];
for (const row of candidates) {
  const target = db.prepare("SELECT * FROM bot_setting WHERE k = ?").get(row.k);
  if (target === undefined) {
    moved.push(row);
  } else if (target.v === row.v) {
    moved.push(row); // 值相同,直接删旧行即可
  } else {
    conflicts.push({ k: row.k, setting: row.v, botSetting: target.v });
  }
}

if (conflicts.length > 0) {
  console.log(`\n! ${conflicts.length} 个键两边都有且值不同(保留 bot_setting 的值,旧行不动):`);
  for (const c of conflicts) {
    console.log(`  ${c.k}: setting=${c.setting} / bot_setting=${c.botSetting}`);
  }
}

console.log(`\n待搬移:${moved.length} 个;值冲突保留:${conflicts.length} 个`);

if (moved.length === 0 && conflicts.length === 0) {
  console.log("\n✓ 没有需要搬移的行");
  db.close();
  process.exit(0);
}

if (!apply) {
  console.log("\n(预演结束。确认无误后加 --apply 真写)");
  db.close();
  process.exit(0);
}

// ── 备份 → 单事务搬移 ────────────────────────────────────────────────
// 备份用 `VACUUM INTO`:按当前事务快照写出一份完整库文件,不会像直接 copy
// 那样只拷主文件而丢掉还留在 -wal 里的最新提交。
const backup = `${dbPath}.bak-${stamp}-bot-settings`;
db.prepare("VACUUM INTO ?").run(backup);
db.close();
console.log(`\n已备份:${backup}`);

const rw = new DatabaseSync(dbPath);
rw.exec("PRAGMA busy_timeout = 5000;");
rw.exec("BEGIN IMMEDIATE");
try {
  const put = rw.prepare(
    "INSERT INTO bot_setting (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
  );
  const del = rw.prepare("DELETE FROM setting WHERE k = ?");
  for (const row of moved) {
    put.run(row.k, row.v);
    del.run(row.k);
  }
  rw.exec("COMMIT");
  console.log(`✓ 完成:搬移 ${moved.length} 个键,setting 表的配置类 bot.* 键已清空`);
} catch (err) {
  rw.exec("ROLLBACK");
  console.error("✗ 迁移失败,已回滚:", err);
  rw.close();
  process.exit(1);
}

const leftover = rw
  .prepare(`SELECT * FROM setting WHERE ${KEYS_SQL} ORDER BY k`)
  .all(PREFIX.length, PREFIX);
const leftoverConfig = leftover.filter(isConfigKey);
console.log(
  leftoverConfig.length === 0
    ? "\n✓ setting 表的配置类 bot.* 键已全部迁出"
    : `\n! setting 仍有配置类残留(值冲突保留的):${leftoverConfig.map((r) => r.k).join(", ")}`,
);
if (outOfScope.length > 0) {
  console.log(
    `ℹ 运行时会话键 ${outOfScope.length} 个留在 setting(不在本次迁移范围):${outOfScope.map((r) => r.k).join(", ")}`,
  );
}
const inBot = rw.prepare("SELECT COUNT(*) AS n FROM bot_setting").get().n;
console.log(`bot_setting 共 ${inBot} 个键`);
console.log(`校验:integrity_check = ${rw.prepare("PRAGMA integrity_check").get().integrity_check}`);
rw.close();
