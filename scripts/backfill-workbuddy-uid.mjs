/**
 * 给存量 workbuddy 凭据行补 `raw_json.uid`（2026-12-15「重复导入客户端的账号」）。
 *
 * ## 为什么需要这个脚本
 *
 * 桌面端发现阶段 2026-12-15 前不产出 uid ⇒ adopt 写进 raw_json 的没有身份字段
 * ⇒ 面板判重（`accountKeyOf` / adopt 复用都按 raw.uid 比对）认不出「同一个账号」
 * ⇒ 扫码登录同一个号时又开了一个座位（实测：`workbuddy/1118` 与
 * `workbuddy/workbuddy` 两条 access token 的 JWT `sub` 完全相同）。
 *
 * 修复后（发现阶段已产出 uid）**新**采纳的行会带上 uid；但**存量**行没有 ——
 * 本脚本从每行的 access token（credential.secret）解出 JWT `sub` 补进
 * `raw_json.uid`。实测依据：workbuddy 的 JWT `sub` 就是账号 uid
 * （`workbuddy/1118` 的 sub = `d6daadce-0265-…` = auth 文件 `account.uid`）。
 *
 * ## 为什么是脚本而不是 adopt 流程里顺手补
 *
 * - 存量行的修复是**一次性数据手术**，只该发生一次；塞进 adopt 每次都跑，
 *  等于在热路径上永久留一段「只有存量才需要」的逻辑。
 * - 用户不一定再点「采纳」—— 指望他们重新采纳来触发补齐，重复行就一直留着。
 * - 仓库有既有先例（`migrate-cooldown-overrides.mjs`：dry-run 默认 + `--apply`）。
 *
 * ## 本脚本**不做**的事
 *
 * - **不删任何凭据、不合并行**（任务卡硬约束：去重逻辑修好后由用户确认才处理存量）。
 * - 只写 `raw_json.uid` 一个键；JWT 解不出（非三段/token 损坏）就跳过并报告。
 *
 * ## 用法
 *
 *   node scripts/backfill-workbuddy-uid.mjs            # dry-run：只看会改什么
 *   node scripts/backfill-workbuddy-uid.mjs --apply    # 真改
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const APPLY = process.argv.includes("--apply");

function dbPath() {
  const override = process.env.AS_ONE_DB;
  if (override !== undefined && override !== "" && existsSync(override)) return override;
  return join(homedir(), ".as-one", "as-one.db");
}

/** JWT 三段中取 payload 的 `sub`；解不出返回 null（不猜）。 */
function jwtSub(token) {
  if (typeof token !== "string") return null;
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const payload = JSON.parse(Buffer.from(parts[1], "base64url").toString("utf8"));
    const sub = payload?.sub;
    return typeof sub === "string" && sub.trim() !== "" ? sub.trim() : null;
  } catch {
    return null;
  }
}

const db = new DatabaseSync(dbPath());
const rows = db
  .prepare("select username, secret, raw_json from credential where provider = 'workbuddy'")
  .all();

const byUid = new Map();
const changes = [];
const skipped = [];
for (const r of rows) {
  let raw;
  try {
    raw = JSON.parse(r.raw_json || "{}");
  } catch {
    skipped.push(`${r.username}: raw_json 不是合法 JSON`);
    continue;
  }
  if (typeof raw.uid === "string" && raw.uid.trim() !== "") {
    byUid.set(raw.uid, [...(byUid.get(raw.uid) ?? []), r.username]);
    skipped.push(`${r.username}: 已有 uid（${raw.uid}），不动`);
    continue;
  }
  const sub = jwtSub(r.secret);
  if (sub === null) {
    skipped.push(`${r.username}: secret 不是可解的 JWT（无 sub），跳过`);
    continue;
  }
  raw.uid = sub;
  byUid.set(sub, [...(byUid.get(sub) ?? []), r.username]);
  changes.push({ username: r.username, uid: sub });
}

console.log(`workbuddy 凭据行共 ${rows.length} 条；${APPLY ? "已写入" : "将写入"} uid ${changes.length} 条：`);
for (const c of changes) console.log(`  ${c.username} ← uid=${c.uid}${APPLY ? "" : " (dry-run)"}`);
if (skipped.length > 0) {
  console.log(`跳过 ${skipped.length} 条：`);
  for (const s of skipped) console.log(`  - ${s}`);
}

// 同 uid 多行 = 同一个账号占多个座位（重复导入的形态）。只**报告**，不删 ——
// 由用户确认后处理（任务卡硬约束）。
const duplicates = [...byUid.entries()].filter(([, names]) => names.length > 1);
if (duplicates.length > 0) {
  console.log(`\n⚠️ 发现 ${duplicates.length} 组同账号多座位（同一 uid 占多行）：`);
  for (const [uid, names] of duplicates) {
    console.log(`  uid=${uid}: ${names.join(" / ")}`);
  }
  console.log("  —— 修复后新的扫码登录会复用其中一行；多余行请用户确认后手动删除（本脚本不删）。");
}

if (!APPLY) {
  console.log("\ndry-run：未写库。确认无误后加 --apply 重跑。");
} else {
  const update = db.prepare("update credential set raw_json = ? where provider = 'workbuddy' and username = ?");
  for (const c of changes) {
    const row = rows.find((r) => r.username === c.username);
    const raw = JSON.parse(row.raw_json || "{}");
    raw.uid = c.uid;
    update.run(JSON.stringify(raw), c.username);
  }
  console.log(`\n已写入 ${changes.length} 条。`);
}
