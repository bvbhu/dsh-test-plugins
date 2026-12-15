/**
 * 合并 workbuddy 同账号的两个座位（2026-12-15 用户授权）。
 *
 * ## 现状（两条同一 uid = d6daadce-…，是同一个账号）
 *
 *   - `1118`      = 桌面端导入，access 到期 12-29，refresh 到 12-31，**昵称空**
 *   - `workbuddy` = 扫码登录，  access 到期 01-12，refresh 到 01-13，昵称 167****1118
 *
 * ## 用户定案
 *
 * 1. 删重复：保留**扫码登录**那条（到期晚 14 天 + 独立会话，桌面端换号不会吊销它）
 * 2. 保留的那条用 **`1118`** 作昵称/username —— **不使用渠道名 `workbuddy`**
 *
 * ## 硬约束
 *
 * - 只合并**同一 uid** 的重复座位；uid 不同（如「石英的石英块」）绝不动
 * - 保留行取扫码登录的 token（更优），只把 username / nickname 改成 `1118`
 * - 单事务：DELETE + UPDATE 原子完成，不留主键冲突
 * - 幂等：重跑时若重复已不存在，什么也不做
 * - dry-run 默认；加 --apply 真改
 *
 * 用法：node scripts/remove-duplicate-workbuddy.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const PROVIDER = "workbuddy";
const KEEP_SOURCE = "workbuddy-qr-login";
const DROP_SOURCE = "workbuddy-desktop-auth";
/** 用户定案：保留行用这个名字（不用渠道名 workbuddy）。 */
const KEEP_USERNAME = "1118";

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
  const rows = db
    .prepare("SELECT username, secret, refresh_secret, expires_at, raw_json FROM credential WHERE provider = ?")
    .all(PROVIDER);

  // 按 uid 分组（无 uid 的不动）
  const byUid = new Map();
  const noUid = [];
  for (const row of rows) {
    let raw = {};
    try { raw = JSON.parse(row.raw_json || "{}"); } catch {}
    const uid = typeof raw.uid === "string" && raw.uid ? raw.uid : null;
    if (uid === null) { noUid.push(row.username); continue; }
    const item = { ...row, source: raw.source ?? "", raw };
    const list = byUid.get(uid) ?? [];
    list.push(item);
    byUid.set(uid, list);
  }

  const plans = [];
  for (const [uid, list] of byUid) {
    if (list.length < 2) continue;
    const keep = list.find((r) => r.source === KEEP_SOURCE);
    const drops = list.filter((r) => r.source === DROP_SOURCE);
    if (!keep || drops.length === 0) {
      console.warn(`⚠️ uid=${uid.slice(0, 12)}… 的重复组不是「扫码 + 桌面端」组合，跳过（需人工确认）`);
      continue;
    }
    // 其它来源的重复行不擅动
    const others = list.filter((r) => r !== keep && !drops.includes(r));
    if (others.length > 0) {
      console.warn(`⚠️ uid=${uid.slice(0, 12)}… 有未知来源重复行 ${others.map((r) => r.username).join(",")}，跳过整组`);
      continue;
    }
    plans.push({ uid, keep, drops });
  }

  console.log(`workbuddy 凭据 ${rows.length} 条，按 uid 分组 ${byUid.size} 组。`);
  if (noUid.length > 0) console.log(`无 uid（不动）: ${noUid.join(", ")}`);
  if (plans.length === 0) {
    console.log("无需合并。");
    db.close();
    return;
  }

  console.log("\n=== 计划 ===");
  for (const p of plans) {
    console.log(`  uid=${p.uid.slice(0, 12)}…`);
    for (const d of p.drops) console.log(`    删  ${d.username}  (${d.source})`);
    const rename = p.keep.username === KEEP_USERNAME ? "(已是目标名)" : `→ 改名 ${KEEP_USERNAME}`;
    console.log(`    留  ${p.keep.username}  (${p.keep.source}, 到期 ${new Date(p.keep.expires_at * 1000).toISOString().slice(0, 10)}) ${rename}`);
    console.log(`    nickname → ${KEEP_USERNAME}`);
  }
  if (!apply) {
    console.log("\n(dry-run；加 --apply 真改)");
    db.close();
    return;
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    const del = db.prepare("DELETE FROM credential WHERE provider = ? AND username = ?");
    const upd = db.prepare("UPDATE credential SET username = ?, raw_json = ? WHERE provider = ? AND username = ?");
    for (const p of plans) {
      for (const d of p.drops) del.run(PROVIDER, d.username);
      // 保留行的 raw_json：nickname 改成 1118，其余字段（uid/source/uin/refresh 等）原样保留。
      const raw = { ...p.keep.raw };
      raw.nickname = KEEP_USERNAME;
      if (p.keep.username !== KEEP_USERNAME) {
        upd.run(KEEP_USERNAME, JSON.stringify(raw), PROVIDER, p.keep.username);
      } else {
        db.prepare("UPDATE credential SET raw_json = ? WHERE provider = ? AND username = ?")
          .run(JSON.stringify(raw), PROVIDER, KEEP_USERNAME);
      }
    }
    db.exec("COMMIT");
  } catch (err) {
    db.exec("ROLLBACK");
    db.close();
    console.error("事务失败，已回滚：", err instanceof Error ? err.message : err);
    process.exitCode = 1;
    return;
  }
  db.close();
  console.log(`\n✓ 已合并 ${plans.length} 组；保留行 = ${KEEP_USERNAME}（扫码 token）。`);
}

main();
