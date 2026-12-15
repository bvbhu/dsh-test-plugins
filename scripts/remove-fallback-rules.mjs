/**
 * 清理「兜底规则」与 `scheduler.cooldown_overrides`（2026-12-16 用户定案）。
 *
 * ## 用户定案
 * 「**删除兜底规则和对应机制，只通过匹配机制匹配主要错误**」
 * 「**清掉，兜底规则也清**」
 *
 * ## 做什么
 * - 从 `retry.provider_policies` 的每个 provider 的 rules 里**删掉 match 是空对象的那条**
 *   （空匹配 = 之前的「兜底规则」）。
 * - 清掉 `scheduler.cooldown_overrides`（设为 `{}`）。
 * - **保留**真实规则（如 amdtokenfactory 的 `{kind:rate_limit,status:429 → retry:true, cooldown:60}`）。
 *
 * ## 幂等
 * 重跑时没有空匹配规则、`cooldown_overrides` 已是 `{}` ⇒ 什么也不做。
 *
 * 用法：node scripts/remove-fallback-rules.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const POLICIES_KEY = "retry.provider_policies";
const OVERRIDES_KEY = "scheduler.cooldown_overrides";

function isEmptyMatch(match) {
  if (match === null || typeof match !== "object" || Array.isArray(match)) return false;
  return Object.keys(match).length === 0;
}

function dbPath() {
  if (process.env.AS_ONE_DB && existsSync(process.env.AS_ONE_DB)) return process.env.AS_ONE_DB;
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

  // ── 1. 删兜底规则 ──
  const polRow = db.prepare("SELECT v FROM setting WHERE k = ?").get(POLICIES_KEY);
  let policies = [];
  if (polRow !== undefined && String(polRow.v ?? "").trim() !== "") {
    try {
      policies = JSON.parse(String(polRow.v));
    } catch {
      console.error(`${POLICIES_KEY} 不是合法 JSON，放弃清理。`);
      db.close();
      process.exitCode = 1;
      return;
    }
  }
  if (!Array.isArray(policies)) {
    console.error(`${POLICIES_KEY} 不是数组，放弃清理。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  const dropped = [];
  const next = [];
  for (const entry of policies) {
    if (!entry || typeof entry !== "object") continue;
    const rules = Array.isArray(entry.rules) ? entry.rules : [];
    const kept = [];
    for (const r of rules) {
      if (r && isEmptyMatch(r.match)) {
        dropped.push({ provider: entry.provider, action: r.action });
      } else {
        kept.push(r);
      }
    }
    if (kept.length === 0 && entry.rules && entry.rules.length > 0) {
      // 整个 provider 的规则全是兜底 ⇒ 该 provider 的条目也删掉
      continue;
    }
    next.push({ ...entry, rules: kept });
  }

  // ── 2. 清 cooldown_overrides ──
  const ovRow = db.prepare("SELECT v FROM setting WHERE k = ?").get(OVERRIDES_KEY);
  const ovNow = ovRow ? String(ovRow.v ?? "{}") : "{}";
  const ovEmpty = ovNow.trim() === "{}" || ovNow.trim() === "";

  console.log(`=== 计划清理 ===`);
  console.log(`  兜底规则（match:{}）共 ${dropped.length} 条：`);
  for (const d of dropped) console.log(`     - ${d.provider}  ${JSON.stringify(d.action)}`);
  console.log(`  cooldown_overrides: ${ovEmpty ? "已是 {}，无需清" : JSON.stringify(JSON.parse(ovNow || "{}"))}`);
  console.log(`\n=== 清理后的 provider_policies ===`);
  console.log(JSON.stringify(next, null, 2));

  if (dropped.length === 0 && ovEmpty) {
    console.log("\n无需清理。");
    db.close();
    return;
  }
  if (!apply) {
    console.log("\n(dry-run；加 --apply 真改)");
    db.close();
    return;
  }
  db.prepare("UPDATE setting SET v = ? WHERE k = ?").run(JSON.stringify(next, null, 2), POLICIES_KEY);
  if (!ovEmpty) db.prepare("UPDATE setting SET v = ? WHERE k = ?").run("{}", OVERRIDES_KEY);
  db.close();
  console.log(`\n✓ 已清理（删 ${dropped.length} 条兜底规则，cooldown_overrides 置 {}）。`);
}

main();
