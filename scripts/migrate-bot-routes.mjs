#!/usr/bin/env node
/**
 * 一次性迁移：把旧的**逐键**分级/唤醒名单折叠进 JSON 名单
 * （用户 2026-11-29 定案：具体 QQ / 群号全部改为可配置项）。
 *
 * 背景：分级/唤醒曾用逐键 `bot.tier.<scope>.<id>` /
 * `bot.wakeup.enabled.<scope>.<id>` 维护，设置页按具体号硬编码字段。
 * 重构后设置页只编辑两个 JSON 名单键：
 *   bot.tier.assistantRoutes   assistant 档路由（其余一律 chat）
 *   bot.wakeup.disabledRoutes  禁用唤醒的路由
 * 消费侧仍兼容读旧逐键，但**设置页已不再展示它们**——不迁移就会出现
 * 「页面显示空名单、旧键却仍在生效」的隐性冲突。本脚本把旧键折叠进
 * 名单并删除旧键，让页面所见即真实行为。
 *
 * 规则：
 *   bot.tier.<scope>.<id> = assistant → 加入 assistantRoutes
 *   bot.tier.<scope>.<id> = chat      → 不入名单（chat 是默认档），删旧键
 *   bot.wakeup.enabled.<scope>.<id> = 0/false/off/no → 加入 disabledRoutes
 *   bot.wakeup.enabled.<scope>.<id> = 1/true/on/yes   → 不入名单（默认启用），删旧键
 *   bot.wakeup.enabled（总开关）不动
 *
 * 用法：
 *   node scripts/migrate-bot-routes.mjs           # 预演（默认只读）
 *   node scripts/migrate-bot-routes.mjs --apply   # 真写（先 VACUUM INTO 备份）
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const ASSISTANT_KEY = "bot.tier.assistantRoutes";
const DISABLED_KEY = "bot.wakeup.disabledRoutes";
const TIER_PREFIX = "bot.tier.";
const WAKEUP_PREFIX = "bot.wakeup.enabled.";

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const apply = process.argv.includes("--apply");
const dbPath = argOf("--db", join(homedir(), ".as-one", "as-one.db"));
const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\..+$/, "");

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到库：${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");

const hasTable =
  db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='bot_setting'").get() !==
  undefined;
if (!hasTable) {
  console.log("✓ 库里没有 bot_setting 表，无需迁移");
  db.close();
  process.exit(0);
}

const rows = db.prepare("SELECT k, v FROM bot_setting ORDER BY k").all();
const byKey = new Map(rows.map((r) => [r.k, r.v]));

/** 现有名单（若已是 JSON 数组则在其基础上并集，幂等）。 */
function readList(key) {
  const raw = byKey.get(key);
  if (raw === undefined || raw === null || String(raw).trim() === "") return [];
  try {
    const parsed = JSON.parse(String(raw));
    return Array.isArray(parsed) ? parsed : [];
  } catch {
    return [];
  }
}

const lensOf = (scope, id) => `${scope}:${id}`;
const assistantRoutes = new Set(readList(ASSISTANT_KEY).map((v) => String(v)));
const disabledRoutes = new Set(readList(DISABLED_KEY).map((v) => String(v)));

const toDelete = [];
const addedAssistant = [];
const addedDisabled = [];

function routeFromKey(prefix, key) {
  const rest = key.slice(prefix.length); // "<scope>.<id>"
  const dot = rest.indexOf(".");
  if (dot <= 0) return null;
  const scope = rest.slice(0, dot);
  const id = rest.slice(dot + 1);
  if ((scope !== "private" && scope !== "group") || !id) return null;
  return { scope, id };
}

const offValues = ["0", "false", "off", "no"];
const onValues = ["1", "true", "on", "yes"];

for (const row of rows) {
  if (row.k.startsWith(TIER_PREFIX) && row.k !== ASSISTANT_KEY) {
    const route = routeFromKey(TIER_PREFIX, row.k);
    if (!route) continue;
    const value = String(row.v ?? "").trim().toLowerCase();
    if (value === "assistant") {
      const entry = lensOf(route.scope, route.id);
      if (!assistantRoutes.has(entry)) addedAssistant.push(entry);
      assistantRoutes.add(entry);
    }
    toDelete.push(row.k);
    continue;
  }
  if (row.k.startsWith(WAKEUP_PREFIX)) {
    const route = routeFromKey(WAKEUP_PREFIX, row.k);
    if (!route) continue;
    const value = String(row.v ?? "").trim().toLowerCase();
    if (offValues.includes(value)) {
      const entry = lensOf(route.scope, route.id);
      if (!disabledRoutes.has(entry)) addedDisabled.push(entry);
      disabledRoutes.add(entry);
    } else if (!onValues.includes(value) && value !== "") {
      // 无法判定的值：保留旧键不动，避免误删用户配置。
      console.log(`! ${row.k} = ${row.v} 无法判定，保留旧键`);
      continue;
    }
    toDelete.push(row.k);
  }
}

const assistantJson = JSON.stringify([...assistantRoutes]);
const disabledJson = JSON.stringify([...disabledRoutes]);

console.log(`库：${dbPath}`);
console.log(`模式：${apply ? "真写（会先备份）" : "预演（只读，不改一个字）"}`);
console.log(`\n将并入 ${ASSISTANT_KEY} = ${assistantJson}`);
console.log(`将并入 ${DISABLED_KEY} = ${disabledJson}`);
console.log(`将删除旧逐键 ${toDelete.length} 个：`);
for (const k of toDelete) console.log(`  - ${k}`);

if (addedAssistant.length === 0 && addedDisabled.length === 0 && toDelete.length === 0) {
  console.log("\n✓ 已无旧逐键需要迁移");
  db.close();
  process.exit(0);
}

if (!apply) {
  console.log("\n（预演结束。确认无误后加 --apply 真写）");
  db.close();
  process.exit(0);
}

const backup = `${dbPath}.bak-${stamp}-bot-routes`;
db.prepare("VACUUM INTO ?").run(backup);
db.close();
console.log(`\n已备份：${backup}`);

const rw = new DatabaseSync(dbPath);
rw.exec("PRAGMA busy_timeout = 5000;");
rw.exec("BEGIN IMMEDIATE");
try {
  const put = rw.prepare(
    "INSERT INTO bot_setting (k, v) VALUES (?, ?) ON CONFLICT (k) DO UPDATE SET v = excluded.v",
  );
  const del = rw.prepare("DELETE FROM bot_setting WHERE k = ?");
  put.run(ASSISTANT_KEY, assistantJson);
  put.run(DISABLED_KEY, disabledJson);
  for (const k of toDelete) del.run(k);
  rw.exec("COMMIT");
  console.log(`✓ 完成：名单已折叠，删除旧键 ${toDelete.length} 个`);
} catch (err) {
  rw.exec("ROLLBACK");
  console.error("✗ 迁移失败，已回滚：", err);
  rw.close();
  process.exit(1);
}

const left = rw
  .prepare("SELECT k FROM bot_setting WHERE k LIKE 'bot.tier.%' OR k LIKE 'bot.wakeup.enabled.%'")
  .all()
  .map((r) => r.k)
  .filter((k) => k !== ASSISTANT_KEY && k !== DISABLED_KEY && k !== "bot.wakeup.enabled");
console.log(left.length === 0 ? "✓ 旧逐键已全部清空" : `! 仍有残留：${left.join(", ")}`);
console.log(`校验：integrity_check = ${rw.prepare("PRAGMA integrity_check").get().integrity_check}`);
rw.close();