/**
 * 把 `scheduler.cooldown_overrides` 转成各 provider 的**兜底规则**
 * （2026-12-15 用户定案「移除 provider 默认冷却，用四项全空的规则代替」）。
 *
 * ## 为什么需要
 *
 * 旧语义：`scheduler.cooldown_overrides[provider]` 是 provider 级冷却兜底
 * （压过规则）。新语义（`docs/retry-decision-order.md` §六）：
 *
 * ```
 * 规则匹配上   ⇒ 规则的处置
 * 规则没匹配上 ⇒ 全局 retry.logical_cooldown（缺省 15 分钟）
 * ```
 *
 * ⇒ `cooldown_overrides` 退出了冷却链，**那 6 条日界冷却会全部失效**：
 * mrouter / openrouter / codearts / amdtokenfactory / workrally 回落 15 分钟，
 * 而它们是**按日界重置**的额度（mrouter 北京 0 点、openrouter UTC 0 点）
 * ⇒ 15 分钟根本不够，会反复白撞。
 *
 * ⇒ 把每条转成该 provider 的**兜底规则**（`match: {}` = 四项全空 = 匹配一切），
 *   追加到 `retry.provider_policies` 的 rules **末尾**（首个命中即止）。
 *
 * ## 形态映射
 *
 * | 旧值（分钟/时刻） | 兜底规则 `action.cooldown` |
 * |---|---|
 * | `1`（分钟） | `60`（**秒** —— 新语义数字是秒！） |
 * | `"00:00"` | `"00:00"`（北京时间点） |
 * | `"utc 00:00"` | `"utc 00:00"`（UTC 时间点） |
 *
 * ⚠️ **单位换算**：旧的 `cooldown_overrides` 数字是**分钟**，新的
 * `action.cooldown` 数字是**秒** ⇒ 分钟 ×60。别把「1 分钟」写成「1 秒」。
 *
 * ## 不做的事
 *
 * - **不删** `scheduler.cooldown_overrides`：它仍是 `cooldown:"long"` 档的
 *   **日界来源**（用户定案 (i) 方案）。
 * - **不加** `action.retry`：兜底规则只管冷却，重试与否由
 *   `retry.codes` / `retryableCodes` 决定。
 *
 * ## 幂等
 *
 * 同 provider 已有兜底规则（`match` 是空对象）⇒ **更新**它的
 * `action.cooldown`，不重复追加。
 *
 * 用法：node scripts/migrate-cooldown-to-fallback-rules.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const FROM_KEY = "scheduler.cooldown_overrides";
const TO_KEY = "retry.provider_policies";

/** 空对象 match = 四项全空 = 匹配该 provider 的一切错误。 */
function isFallbackMatch(match) {
  if (match === null || typeof match !== "object" || Array.isArray(match)) return false;
  return Object.keys(match).length === 0;
}

/**
 * 旧值 → 新 `action.cooldown`。
 * @returns 秒数 | 时间点字符串 | null（无法转换）
 */
function toActionCooldown(value) {
  if (typeof value === "number") {
    if (!Number.isFinite(value) || value <= 0) return null;
    return Math.round(value * 60); // 分钟 → 秒
  }
  if (typeof value === "string") {
    const t = value.trim();
    if (t === "") return null;
    // "HH:MM"（北京）或 "utc HH:MM" / "beijing HH:MM"
    const m = /^(?:(utc|beijing)\s+)?(\d{1,2}):(\d{2})$/i.exec(t);
    if (m === null) return null;
    const hh = Number(m[2]);
    const mm = Number(m[3]);
    if (hh > 23 || mm > 59) return null;
    const at = `${String(hh).padStart(2, "0")}:${String(mm).padStart(2, "0")}`;
    const tz = (m[1] ?? "").toLowerCase();
    if (tz === "utc") return `utc ${at}`;
    if (tz === "beijing") return at;
    return at; // 裸写 = 北京
  }
  return null;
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

  const srcRow = db.prepare("SELECT v FROM setting WHERE k = ?").get(FROM_KEY);
  if (srcRow === undefined) {
    console.log(`库里没有 ${FROM_KEY} —— 无需迁移。`);
    db.close();
    return;
  }
  let overrides;
  try {
    overrides = JSON.parse(String(srcRow.v ?? "{}"));
  } catch {
    console.error(`${FROM_KEY} 不是合法 JSON，放弃迁移（不静默修正）。`);
    db.close();
    process.exitCode = 1;
    return;
  }
  if (overrides === null || typeof overrides !== "object" || Array.isArray(overrides)) {
    console.error(`${FROM_KEY} 不是对象，放弃迁移。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  const toRow = db.prepare("SELECT v FROM setting WHERE k = ?").get(TO_KEY);
  let policies = [];
  if (toRow !== undefined && String(toRow.v ?? "").trim() !== "") {
    try {
      policies = JSON.parse(String(toRow.v));
    } catch {
      console.error(`${TO_KEY} 不是合法 JSON，放弃迁移（不静默修正）。`);
      db.close();
      process.exitCode = 1;
      return;
    }
  }
  if (!Array.isArray(policies)) {
    console.error(`${TO_KEY} 不是数组，放弃迁移。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  // 深拷贝，避免原地改动影响「改前」展示
  const before = JSON.parse(JSON.stringify(policies));
  const next = JSON.parse(JSON.stringify(policies));

  const plans = [];
  for (const [provider, value] of Object.entries(overrides)) {
    const cooldown = toActionCooldown(value);
    if (cooldown === null) {
      console.warn(`⚠️ ${provider} 的值 ${JSON.stringify(value)} 无法转换，跳过`);
      continue;
    }
    let entry = next.find((p) => p && typeof p === "object" && p.provider === provider);
    if (entry === undefined) {
      entry = { provider, rules: [] };
      next.push(entry);
    }
    if (!Array.isArray(entry.rules)) entry.rules = [];

    const existing = entry.rules.find((r) => r && isFallbackMatch(r.match));
    if (existing !== undefined) {
      // 幂等：更新已有兜底规则，不重复追加
      existing.action = { ...(existing.action ?? {}), cooldown };
      plans.push({ provider, action: "更新已有兜底规则", cooldown });
    } else {
      // 追加到末尾（首个命中即止 ⇒ 兜底必须在最后）
      entry.rules.push({ match: {}, action: { cooldown } });
      plans.push({ provider, action: "新增兜底规则（追加到末尾）", cooldown });
    }
  }

  if (plans.length === 0) {
    console.log("无需迁移。");
    db.close();
    return;
  }
  console.log(`=== 计划迁移 ${plans.length} 条 ===`);
  for (const p of plans) {
    console.log(`  ${p.provider.padEnd(18)} → action.cooldown = ${JSON.stringify(p.cooldown)}   （${p.action}）`);
  }
  console.log("\n=== 改后的 provider_policies ===");
  console.log(JSON.stringify(next, null, 2));

  if (!apply) {
    console.log("\n(dry-run；加 --apply 真改)");
    db.close();
    return;
  }
  db.prepare("UPDATE setting SET v = ? WHERE k = ?").run(JSON.stringify(next, null, 2), TO_KEY);
  db.close();
  console.log(`\n✓ 已写入 ${TO_KEY}（${plans.length} 条兜底规则）。`);
  console.log(`⚠️ ${FROM_KEY} **保留未动**（它是 cooldown:"long" 档的日界来源）。`);
}

main();
