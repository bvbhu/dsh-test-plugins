/**
 * 增量配置 provider 日界冷却规则（2026-12-16 用户定案）。
 *
 * 用户原话：「openrouter / mrouter / codearts / workrally 的日界规则暂时按你给的配」
 *
 * ## 规则（按 provider，首个命中生效）
 *
 * | provider | match | action |
 * |---|---|---|
 * | openrouter | `{kind:"rate_limit"}` | `{retry:true, cooldown:"utc 00:00"}` |
 * | mrouter / codearts / workrally | `{kind:"rate_limit"}` | `{retry:true, cooldown:"00:00"}` |
 *
 * ⚠️ **不碰其它已有规则**（qiniu / sensenova / workbuddy / fortytwo / amdtokenfactory）。
 * ⚠️ 同 provider 已有日界规则 ⇒ **更新**它，不重复加（幂等）。
 * ⚠️ `cooldown` 时间点字符串：裸写 `"00:00"` = 北京；`"utc 00:00"` = UTC。
 *
 * 用法：node scripts/configure-day-boundary-rules.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEY = "retry.provider_policies";

/** 日界规则：provider → 时间点。 */
const BOUNDARIES = {
  openrouter: "utc 00:00",
  mrouter: "00:00",
  codearts: "00:00",
  workrally: "00:00",
};

/** 仅供脚本标识：日界规则 = 无消息/无状态码，只按 kind 匹配。 */
const isDayBoundaryRule = (r) =>
  r &&
  typeof r === "object" &&
  r.match &&
  typeof r.match === "object" &&
  r.match.kind === "rate_limit" &&
  r.match.status === undefined &&
  r.match.code === undefined &&
  r.match.message === undefined &&
  typeof r.action?.cooldown === "string" &&
  /^(?:utc\s+)?\d{1,2}:\d{2}$/i.test(r.action.cooldown.trim());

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
  const row = db.prepare("SELECT v FROM setting WHERE k = ?").get(KEY);
  let policies = [];
  if (row !== undefined && String(row.v ?? "").trim() !== "") {
    try {
      policies = JSON.parse(String(row.v));
    } catch {
      console.error(`${KEY} 不是合法 JSON，放弃。`);
      db.close();
      process.exitCode = 1;
      return;
    }
  }
  if (!Array.isArray(policies)) {
    console.error(`${KEY} 不是数组，放弃。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  const next = JSON.parse(JSON.stringify(policies));
  const plans = [];
  for (const [provider, boundary] of Object.entries(BOUNDARIES)) {
    let entry = next.find((p) => p && typeof p === "object" && p.provider === provider);
    if (entry === undefined) {
      entry = { provider, rules: [] };
      next.push(entry);
    }
    if (!Array.isArray(entry.rules)) entry.rules = [];
    const existing = entry.rules.find(isDayBoundaryRule);
    const rule = {
      match: { kind: "rate_limit" },
      action: { retry: true, cooldown: boundary },
    };
    if (existing !== undefined) {
      const changed = existing.action.cooldown !== boundary;
      existing.action.cooldown = boundary;
      existing.action.retry = true;
      plans.push({ provider, boundary, action: changed ? "更新时间点" : "已存在，保持一致" });
    } else {
      // 追加到末尾（首个命中即止 ⇒ 具体规则在前、日界兜底在后）
      entry.rules.push(rule);
      plans.push({ provider, boundary, action: "新增（追加到末尾）" });
    }
  }

  console.log("=== 计划 ===");
  for (const p of plans) {
    console.log(`  ${p.provider.padEnd(18)} → cooldown "${p.boundary}"  (${p.action})`);
  }
  console.log("\n=== 改后完整规则 ===");
  console.log(JSON.stringify(next, null, 2));

  if (!apply) {
    console.log("\n(dry-run；加 --apply 真写)");
    db.close();
    return;
  }
  db.prepare("UPDATE setting SET v = ? WHERE k = ?").run(JSON.stringify(next, null, 2), KEY);
  db.close();
  console.log("\n✓ 已写入。");
}

main();