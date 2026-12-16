/**
 * 修正「retry:true + 时间点冷却」的自相矛盾规则（2026-12-16）。
 *
 * ## 问题（实测）
 * 上一版给 mrouter / codearts / workrally / openrouter 配的是：
 *   `{kind:"rate_limit"} → {retry:true, cooldown:"00:00"}`
 *
 * 这两半互相打架：
 * - `cooldown:"00:00"` ⇒ 端点冷却到**下一个北京 0 点**（几小时）；
 * - `retry:true` ⇒ 网关 1 秒后重试；
 * - 重试时端点**还在冷却** ⇒ `plan` 找不到可用端点 ⇒ 返回 `all_busy`
 *   ⇒ 客户端看到 **503「并发已满」**（`core/gateway/http.ts` 的 BUSY_DETAIL）。
 *
 * 实测证据：`endpoint_cooldown` 表里 `mrouter/deepseek-v4-1-flash@mrouter/mrouter-0`
 * 的 `cooldown_until=1797436800`（= 北京 0 点，剩 6.6 小时），期间所有 mrouter
 * 请求都会 503。
 *
 * ## 修法
 * 日界额度耗尽**本来就不该重试**（当天额度没了，重试只会白撞）⇒ 改成 `retry:false`。
 * 冷却照旧到日界。
 *
 * ⚠️ sensenova 的 `{retry:true, cooldown:8}` **不动**：8 秒冷却 + 8 秒后重试是
 * 自洽的（冷却会先过期）。但引擎侧还有一处边界竞争要修（sleep 与 cooldown 同值），
 * 那是代码问题，不在本脚本。
 *
 * 用法：node scripts/fix-day-boundary-rules.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEY = "retry.provider_policies";

/** 日界额度：不重试 + 冷到日界。 */
const FIX = {
  openrouter: "utc 00:00",
  mrouter: "00:00",
  codearts: "00:00",
  workrally: "00:00",
};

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
  for (const [provider, boundary] of Object.entries(FIX)) {
    const entry = next.find((p) => p && typeof p === "object" && p.provider === provider);
    if (entry === undefined) {
      plans.push({ provider, action: "跳过（库里没有该 provider）" });
      continue;
    }
    const rules = Array.isArray(entry.rules) ? entry.rules : [];
    // 找「只按 kind 匹配 + 时间点冷却」的那条日界规则
    const target = rules.find(
      (r) =>
        r &&
        r.match &&
        typeof r.match === "object" &&
        r.match.kind === "rate_limit" &&
        r.match.status === undefined &&
        r.match.code === undefined &&
        r.match.message === undefined &&
        typeof r.action?.cooldown === "string",
    );
    if (target === undefined) {
      plans.push({ provider, action: "跳过（没有日界规则）" });
      continue;
    }
    const before = JSON.stringify(target.action);
    target.action = { retry: false, cooldown: boundary };
    plans.push({ provider, action: `${before} → ${JSON.stringify(target.action)}` });
  }

  console.log("=== 计划 ===");
  for (const p of plans) console.log(`  ${p.provider.padEnd(14)} ${p.action}`);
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
