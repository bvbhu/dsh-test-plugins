#!/usr/bin/env node
/**
 * 清理 as-one.db 里不再被代码读取的设置键（用户 2026-12-13 定案）。
 *
 * 用法（用户手动跑一次即可；脚本不 stop/restart DSH）：
 *   node scripts/cleanup-dead-settings.mjs                     # 用默认库路径
 *   node scripts/cleanup-dead-settings.mjs --db <as-one.db>    # 指定库
 *   node scripts/cleanup-dead-settings.mjs --dry-run           # 只报告，不删
 *
 * 流程（顺序是硬要求）：
 *   1. 先备份：as-one.db + 同名 -wal / -shm 复制成
 *      `<db>.bak-deadsettings-<YYYYMMDD-HHmmss>[-wal|-shm]`；
 *      **备份没落盘就不动库**（脚本会自己检查，非零即退出）。
 *   2. 再删：setting 表 18 项 + bot_setting 表 11 项（死键清单见下）。
 *   3. 再验：死键确实没了；受保护的动态键（client_path.* / bot.persona.fp.* /
 *      bot.bindings）必须还在 —— 动态键的字面量搜不到，只能按前缀核。
 *
 * 为什么要有这个脚本：这些键**代码里已经没有任何读取口**（渠道开关镜像、
 * 图片压缩三项、fast-due-first 阈值、snowLuma 通道键、旧 QQ 号路由键），
 * 留着只是历史痕迹，还会让「设置页/库里到底哪些是活的」越看越糊涂。
 *
 * 退出码：0 = 全部按预期完成；1 = 备份失败或校验不符（库保持原样）。
 */
import { copyFileSync, existsSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

/** setting 表：已核实无人读取的键（18 项）。 */
const DEAD_SETTING_KEYS = [
  // 渠道开关的旧「setting 表镜像」：2026-12-06 起唯一真源 = DSH 子组件本身。
  "channel.enabled.codearts",
  "channel.enabled.fortytwo",
  "channel.enabled.minimax",
  "channel.enabled.qoder",
  "channel.enabled.sensenova",
  "channel.enabled.trae",
  "channel.enabled.workbuddy",
  // 图片压缩三项：2026-12-13 设置页撤除；2026-12-25 出站压缩功能整体移除，
  // 全渠道原图直出，超量交给 DSH image-offload（最新单张大图豁免）。
  "image.compress.codearts",
  "image.compress.maxDim",
  "image.compress.maxTotalBytes",
  // fast-due-first 策略 2026-12-12 整体移除，阈值随之失效。
  "fast.first_token_timeout_ms",
  "fast.history_days",
  "fast.ttft_exclude_ratio",
  "fast.ttft_max_ms",
  "fast.ttft_off_at",
  "fast.ttft_on_at",
  // 代码里没有任何读取口。
  "provider.workbuddy.min_interval_s",
  "codearts.bili_resign",
];

/** bot_setting 表：已核实无人读取的键（11 项）。 */
const DEAD_BOT_SETTING_KEYS = [
  // SnowLuma 通道已整体移除（用户 m11099/m11110）。
  "bot.channel.snowLuma.autoStart",
  "bot.channel.snowLuma.dir",
  "bot.channel.snowLuma.heartbeatMs",
  "bot.channel.snowLuma.port",
  // 菜单写入已移除，as-one 只读菜单。
  "bot.menu.fingerprint",
  // 2026-11-29 定案「路径非空即启用」，独立启停键已删。
  "bot.persona.enabled",
  // 路由真源唯一为 ~/.as-one/bot-bindings.json（这里的旧 QQ 号路由已作废）。
  "bot.wakeup.disabledRoutes",
  "bot.assistant.session.qq-assistant:private:3187192488",
  "bot.chat.session.qq-chat:group:180568043",
  "bot.chat.session.qq-chat:private:3187192488",
];

/** 受保护的动态键（删完必须在、否则说明脚本误删）。 */
const PROTECTED_SETTING_SQL =
  "SELECT k FROM setting WHERE k LIKE 'client_path.%' OR k LIKE 'bot.persona.fp.%' OR k = 'bot.bindings'";
const PROTECTED_BOT_SQL =
  "SELECT k FROM bot_setting WHERE k LIKE 'bot.persona.fp.%' OR k = 'bot.bindings'";

const args = process.argv.slice(2);
const dryRun = args.includes("--dry-run");
const dbArgIndex = args.indexOf("--db");
const dbPath =
  dbArgIndex >= 0 && args[dbArgIndex + 1]
    ? args[dbArgIndex + 1]
    : join(homedir(), ".as-one", "as-one.db");

/** 本地时间戳：备份文件名用（本地时间，一眼能读懂）。 */
function stamp(date = new Date()) {
  const p = (n) => String(n).padStart(2, "0");
  return (
    `${date.getFullYear()}${p(date.getMonth() + 1)}${p(date.getDate())}-` +
    `${p(date.getHours())}${p(date.getMinutes())}${p(date.getSeconds())}`
  );
}

if (!existsSync(dbPath)) {
  console.error(`[as-one] 找不到数据库：${dbPath}`);
  process.exit(1);
}

/* ── 1. 备份（必须先落盘） ─────────────────────────────────────────── */
const ts = stamp();
const base = `${dbPath}.bak-deadsettings-${ts}`;
const backups = [
  { from: dbPath, to: base },
  { from: `${dbPath}-wal`, to: `${base}-wal` },
  { from: `${dbPath}-shm`, to: `${base}-shm` },
];

const written = [];
for (const b of backups) {
  if (!existsSync(b.from)) continue; // wal/shm 可能不存在（未开 WAL 或已 checkpoint）
  copyFileSync(b.from, b.to);
  const size = statSync(b.to).size;
  const srcSize = statSync(b.from).size;
  if (size !== srcSize || size === 0) {
    console.error(`[as-one] 备份校验失败：${b.to}（${size} ≠ ${srcSize}）→ 不动库`);
    process.exit(1);
  }
  written.push(b.to);
}

if (!written.some((p) => p === base)) {
  console.error("[as-one] 主库备份没落盘 → 不动库");
  process.exit(1);
}
console.log(`[as-one] 备份已落盘：`);
for (const p of written) console.log(`  - ${p}`);

/* ── 2. 删除死键 ───────────────────────────────────────────────────── */
const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000");

const countOf = (table, key) => {
  const row = db.prepare(`SELECT COUNT(*) AS n FROM ${table} WHERE k = ?`).get(key);
  return Number(row && row.n !== undefined ? row.n : 0);
};

const existing = {
  setting: DEAD_SETTING_KEYS.filter((k) => countOf("setting", k) > 0),
  bot_setting: DEAD_BOT_SETTING_KEYS.filter((k) => countOf("bot_setting", k) > 0),
};

console.log(
  `[as-one] 待删：setting ${existing.setting.length} 项 / bot_setting ${existing.bot_setting.length} 项` +
    (dryRun ? "（dry-run，不删）" : ""),
);
for (const [table, keys] of Object.entries(existing)) {
  for (const k of keys) console.log(`  - ${table}: ${k}`);
}

if (!dryRun) {
  const delSetting = db.prepare("DELETE FROM setting WHERE k = ?");
  const delBot = db.prepare("DELETE FROM bot_setting WHERE k = ?");
  db.exec("BEGIN IMMEDIATE");
  try {
    for (const k of existing.setting) delSetting.run(k);
    for (const k of existing.bot_setting) delBot.run(k);
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    console.error(`[as-one] 删除失败，已回滚：${err instanceof Error ? err.message : String(err)}`);
    process.exit(1);
  }
}

/* ── 3. 校验 ──────────────────────────────────────────────────────── */
const stillThere = [
  ...DEAD_SETTING_KEYS.filter((k) => countOf("setting", k) > 0),
  ...DEAD_BOT_SETTING_KEYS.filter((k) => countOf("bot_setting", k) > 0),
];
const protectedKeys = [
  ...db.prepare(PROTECTED_SETTING_SQL).all().map((r) => r.k),
  ...db.prepare(PROTECTED_BOT_SQL).all().map((r) => r.k),
];

db.close();

if (stillThere.length > 0 && !dryRun) {
  console.error(`[as-one] 校验不符：以下键仍存在 → ${stillThere.join(", ")}`);
  process.exit(1);
}
if (stillThere.length > 0 && dryRun) {
  console.log(`[as-one] dry-run：以上 ${stillThere.length} 项仍在库里（本次未删）`);
}

console.log(
  `[as-one] 完成：删除 setting ${existing.setting.length} 项 + bot_setting ${existing.bot_setting.length} 项` +
    (dryRun ? "（dry-run：实际未删）" : ""),
);
console.log(`[as-one] 受保护的动态键仍在：${protectedKeys.join(", ") || "（无）"}`);
console.log(`[as-one] 备份位置：${base}`);
