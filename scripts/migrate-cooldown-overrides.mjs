/**
 * 把 `scheduler.cooldown_overrides` 按新语义改写（2026-12-15 用户定案）。
 *
 * ## 为什么需要这个脚本
 *
 * 旧的覆盖表值只有一种形态：「分钟数」（`{"mrouter": 600}` = 冷却 10 分钟）。
 * 但上游额度的恢复点多数是**日界**，拿固定时长硬凑日界会白撞：
 * `mrouter: 600` ⇒ 早上 8 点撞了冷到 8:10，而真正恢复点是次日 0 点，
 * 中间还要撞 8 次。
 *
 * 新语义支持三种形态（`core/scheduler/cooldown-target.ts`）：
 *   - 正数分钟        → 固定时长（`15`）
 *   - `"HH:MM"`       → 北京时间点（裸写 = 北京）
 *   - `"utc HH:MM"`   → UTC 时间点
 *
 * ## 本脚本做的事
 *
 * 把旧的分钟数按**用户定案的日界**换成时间点形态；已经是时间点形态的**不动**。
 * 幂等：重跑不会二次转换（判定依据是「值是不是数字」）。
 *
 * ## 用法
 *
 *   node scripts/migrate-cooldown-overrides.mjs            # 先看会改什么（dry-run）
 *   node scripts/migrate-cooldown-overrides.mjs --apply    # 真改
 *
 * ⚠️ 改的是 `as-one.db` 的 `setting` 表 —— 那是**运行期配置**，改完需要
 * as-one 重新读设置才生效（设置项是每次读现值，不需要重启）。
 */

import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEY = "scheduler.cooldown_overrides";

/**
 * 用户定案的日界（2026-12-15）。
 *
 * ⚠️ 这些是**配置**，不是代码常量 —— 脚本只负责把旧值换成这个形态，
 * 之后用户可以在面板里随时改回去。
 */
const DAY_BOUNDARY = {
  // 用户定案：mrouter 额度按北京 0 点重置。
  mrouter: "00:00",
  // 用户定案：openrouter/free 的日额度按 UTC 0 点
  // （官方文档印证：free_model_daily_requests = "per UTC day"）。
  openrouter: "utc 00:00",
  // 用户定案：amdtokenfactory 按北京 0 点。
  amdtokenfactory: "00:00",
  // 用户定案：codearts / workrally 都按北京 0 点。
  codearts: "00:00",
  workrally: "00:00",
};

/**
 * 保持分钟形态的 provider（2026-12-15 用户定案 / 实测依据）。
 *
 * - sensenova：实测 `resource pool tpm exhausted` / `inference exceeds tpm/rpm limit`
 *   ⇒ TPM/RPM 限流，秒级恢复，1 分钟正确。
 * - fortytwo：用户定案 1 小时（放弃插件化，见任务卡 §2.7）。
 */
const KEEP_MINUTES = {
  sensenova: 1,
  fortytwo: 60,
};

function dbPath() {
  const override = process.env.AS_ONE_DB;
  if (override !== undefined && override !== "" && existsSync(override)) return override;
  return join(homedir(), ".as-one", "as-one.db");
}

function main() {
  const apply = process.argv.includes("--apply");
  const path = dbPath();
  if (!existsSync(path)) {
    console.error(`找不到数据库：${path}`);
    process.exitCode = 1;
    return;
  }
  const db = new DatabaseSync(path);
  const row = db.prepare("SELECT v FROM setting WHERE k = ?").get(KEY);
  if (row === undefined) {
    console.log(`库里没有 ${KEY} —— 无需迁移。`);
    db.close();
    return;
  }
  let parsed;
  try {
    parsed = JSON.parse(String(row.v ?? "{}"));
  } catch {
    console.error(`${KEY} 不是合法 JSON，放弃迁移（不静默修正）。`);
    db.close();
    process.exitCode = 1;
    return;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    console.error(`${KEY} 不是对象，放弃迁移。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  const before = { ...parsed };
  const after = { ...parsed };
  const changes = [];

  for (const [provider, value] of Object.entries(parsed)) {
    // 已经是时间点形态 ⇒ 不动（幂等）。
    if (typeof value === "string") continue;
    if (typeof value !== "number") continue;

    if (provider in KEEP_MINUTES) {
      const minutes = KEEP_MINUTES[provider];
      if (value === minutes) continue;
      after[provider] = minutes;
      changes.push(`${provider}: ${value} → ${minutes}（分钟，定案保持分钟形态）`);
      continue;
    }
    if (provider in DAY_BOUNDARY) {
      const at = DAY_BOUNDARY[provider];
      after[provider] = at;
      changes.push(`${provider}: ${value} → ${JSON.stringify(at)}（日界）`);
      continue;
    }
    // 没定案的 provider：原样保留，并提示。
    console.warn(`⚠️ ${provider} 没有定案日界，保持原值 ${value}`);
  }

  if (changes.length === 0) {
    console.log("无需改动。");
    db.close();
    return;
  }
  console.log(`=== 计划改动（${changes.length} 项） ===`);
  for (const c of changes) console.log("  " + c);
  console.log("\n=== 改前 ===");
  console.log(JSON.stringify(before, null, 2));
  console.log("=== 改后 ===");
  console.log(JSON.stringify(after, null, 2));

  if (!apply) {
    console.log("\n(dry-run；加 --apply 真改)");
    db.close();
    return;
  }
  db.prepare("UPDATE setting SET v = ? WHERE k = ?").run(JSON.stringify(after, null, 2), KEY);
  db.close();
  console.log("\n✓ 已写入。");
}

main();
