#!/usr/bin/env node
/**
 * 一次性数据迁移：把 `plugin.providers` 里 6 个内置插件的 `spec` 从
 * `lib/<name>-magpie-plugin.mjs`（随 as-one 包分发的自带 bundle）改写成
 * 独立插件目录 `~/.as-one/plugins/magpie-<name>/`（2026-12-20 插件迁出）。
 *
 * ## 背景
 *
 * 6 个自带插件（trae/sensenova/workbuddy/minimax/codearts/astudio）已迁出本体，
 * 由独立 magpie 插件目录承载。`spec` 存在 DB setting 表 `plugin.providers` 的
 * JSON 里（不是源码默认值），装机态若还指向 `lib/*-magpie-plugin.mjs`，插件
 * 删掉后就会加载失败。本脚本把指向旧 bundle 的 spec 平移到新目录。
 *
 * ## 改写口径（严格，避免误伤）
 *
 * - 只处理 `plugin.providers` 下这 6 个 provider id；其它 provider 原样不动；
 * - 只改写 **仍指向旧 bundle** 的 spec（正则 `lib/<name>-magpie-plugin.mjs`，
 *   兼容带 `./` 前缀 / 绝对 dataDir 前缀）；已是新目录 / 其它路径的一律跳过；
 * - 新 spec 用 `~` 展开成 `os.homedir()` 的绝对路径（插件宿主 `resolveEntry`
 *   认绝对路径；`~` 不会被它展开），目录必须存在 `index.mjs`，否则报错跳过；
 * - 其余字段（modelMap / account / provider / options / defaultHeaders …）逐字保留；
 *
 * ## 用法
 *
 * ```bash
 * node scripts/migrate-builtin-plugins.mjs                 # 预演（默认，只读）
 * node scripts/migrate-builtin-plugins.mjs --apply         # 真写（先备份，再单事务）
 * node scripts/migrate-builtin-plugins.mjs --db <path>     # 指定库（默认 ~/.as-one/as-one.db）
 * ```
 */
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const KEY = "plugin.providers";

/** 6 个迁出插件：provider id →（旧 bundle 文件名 / 新目录名）。 */
const MIGRATIONS = {
  trae: { bundle: "trae-magpie-plugin.mjs", dir: "magpie-trae" },
  sensenova: { bundle: "sensenova-magpie-plugin.mjs", dir: "magpie-sensenova" },
  workbuddy: { bundle: "workbuddy-magpie-plugin.mjs", dir: "magpie-workbuddy" },
  minimax: { bundle: "minimax-magpie-plugin.mjs", dir: "magpie-minimax" },
  codearts: { bundle: "codearts-magpie-plugin.mjs", dir: "magpie-codearts" },
  astudio: { bundle: "astudio-magpie-plugin.mjs", dir: "magpie-astudio" },
};

const PLUGINS_ROOT = join(homedir(), ".as-one", "plugins");

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const apply = process.argv.includes("--apply");
const dbPath = argOf("--db", join(homedir(), ".as-one", "as-one.db"));
const stamp = new Date()
  .toISOString()
  .replace(/[-:]/g, "")
  .replace(/\..+$/, "");

if (!existsSync(dbPath)) {
  console.error(`✗ 找不到库: ${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath);
db.exec("PRAGMA busy_timeout = 5000;");

const row = db.prepare("SELECT v FROM setting WHERE k = ?").get(KEY);
if (!row) {
  console.log(`✓ 库里没有 ${KEY} 键，无需迁移`);
  db.close();
  process.exit(0);
}

let config;
try {
  config = JSON.parse(row.v);
} catch {
  console.error(`✗ ${KEY} 不是合法 JSON，拒绝改写（请人工核对）`);
  db.close();
  process.exit(3);
}
if (!config || typeof config !== "object" || Array.isArray(config)) {
  console.error(`✗ ${KEY} 不是对象，拒绝改写`);
  db.close();
  process.exit(3);
}

console.log(`库: ${dbPath}`);
console.log(`模式: ${apply ? "真写（会先备份）" : "预演（只读，不改一个字）"}`);
console.log("\n── 待改写 ──");

const changes = [];
for (const [id, { bundle, dir }] of Object.entries(MIGRATIONS)) {
  const entry = config[id];
  if (!entry || typeof entry !== "object" || Array.isArray(entry)) {
    console.log(`  ${id.padEnd(12)} 不存在配置，跳过`);
    continue;
  }
  const spec = entry.spec;
  if (typeof spec !== "string" || !spec.endsWith(bundle)) {
    console.log(`  ${id.padEnd(12)} spec 未指向旧 bundle（当前: ${String(spec)}），跳过`);
    continue;
  }
  const newSpec = join(PLUGINS_ROOT, dir);
  if (!existsSync(join(newSpec, "index.mjs"))) {
    console.error(`  ${id.padEnd(12)} ✗ 新目录缺少 index.mjs: ${newSpec}，跳过`);
    continue;
  }
  console.log(`  ${id.padEnd(12)} ${spec} → ${newSpec}`);
  changes.push({ id, newSpec, oldSpec: spec });
}

if (changes.length === 0) {
  console.log("\n✓ 没有需要改写的 spec");
  db.close();
  process.exit(0);
}

if (!apply) {
  console.log("\n(预演结束。确认无误后加 --apply 真写)");
  db.close();
  process.exit(0);
}

// ── 备份 → 单事务改写 ────────────────────────────────────────────────
// 用 VACUUM INTO 做完整快照（含 -wal 里的未 checkpoint 提交），不是裸 copy。
const backup = `${dbPath}.bak-${stamp}-builtin-plugins`;
db.prepare("VACUUM INTO ?").run(backup);
db.close();
console.log(`\n已备份: ${backup}`);

const rw = new DatabaseSync(dbPath);
rw.exec("PRAGMA busy_timeout = 5000;");
rw.exec("BEGIN IMMEDIATE");
try {
  // 重读，避免备份期间配置被别的进程改动。
  const fresh = rw.prepare("SELECT v FROM setting WHERE k = ?").get(KEY);
  if (!fresh) throw new Error(`${KEY} 在备份期间消失`);
  const freshConfig = JSON.parse(fresh.v);
  let written = 0;
  for (const { id, newSpec, oldSpec } of changes) {
    const entry = freshConfig[id];
    // 只在 spec 仍等于预演时的旧值时改写，防止覆盖并发改动。
    if (!entry || typeof entry !== "object" || entry.spec !== oldSpec) {
      console.log(`  ${id} 配置在备份期间已变，跳过`);
      continue;
    }
    entry.spec = newSpec;
    written += 1;
  }
  rw.prepare("UPDATE setting SET v = ? WHERE k = ?").run(JSON.stringify(freshConfig), KEY);
  rw.exec("COMMIT");
  console.log(`\n✓ 已改写 ${written}/${changes.length} 条 spec`);
} catch (err) {
  rw.exec("ROLLBACK");
  console.error("✗ 改写失败，已回滚:", err);
  process.exitCode = 1;
} finally {
  rw.close();
}
