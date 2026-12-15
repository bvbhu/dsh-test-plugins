/**
 * 把历史 `trae-cn` 统计归并回 `trae`（2026-12-15 用户定案「统计的 trae-cn 还原 trae」）。
 *
 * ## 为什么
 *
 * `trae-cn` 是 **2026-12-14 之前的 provider id**（提交 `2390360`「移除 trae/trae-cn
 * 重复渠道与第三方别名」之后统一叫 `trae`）。但 `stats_daily` 里的**历史行**仍记着
 * `trae-cn`，于是统计页会出现两个「trae」：老的叫 trae-cn、新的叫 trae。
 *
 * ⚠️ 用户的原话是「移除映射」—— 即**数据层面归并**，不是显示层改名。
 * 显示层改名会让历史数据继续挂在假 provider 名下（导出/对账仍对不上）。
 *
 * ## 归并口径
 *
 * - `stats_daily` 的主键是 `(day, logical_model, provider, model)`。
 *   把 `provider='trae-cn'` 的行改成 `'trae'` 时，若目标键**已存在**，就要把两行的
 *   计数**相加**（requests/fails/prompt_tokens/cached_tokens/completion_tokens/
 *   latency_sum_ms/ttft_sum_ms/ttft_requests）再删掉源行 —— 否则会撞主键报错，
 *   或者用 UPDATE 覆盖丢掉一边的量。
 * - `logical_model` 也要一起看：源行与目标行的 logical_model 不同 ⇒ 是不同的键，
 *   直接改名即可（不合并）。
 * - 幂等：跑第二遍没有 `trae-cn` 行，什么也不做。
 * - dry-run 默认；加 --apply 真改。
 *
 * 用法：node scripts/merge-trae-cn-into-trae.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const FROM = "trae-cn";
const TO = "trae";

/** 要相加的计数字段（整数口径，全是「累加」语义）。 */
const SUM_COLS = [
  "requests",
  "fails",
  "prompt_tokens",
  "cached_tokens",
  "completion_tokens",
  "latency_sum_ms",
  "ttft_sum_ms",
  "ttft_requests",
];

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

  const src = db
    .prepare(
      "SELECT day, logical_model, provider, model, " +
        SUM_COLS.join(", ") +
        " FROM stats_daily WHERE provider = ? ORDER BY day, logical_model, model",
    )
    .all(FROM);

  if (src.length === 0) {
    console.log(`没有 ${FROM} 的统计行 —— 无需归并。`);
    db.close();
    return;
  }

  // ⚠️ `logical_model` 在这张表里是 **TEXT**(绝大多数行非 NULL),所以键匹配
  // 必须用 `=` —— SQLite 的 `IS` 只在**两边都是 NULL** 时才为真,用 `IS` 会
  // 一行都匹配不到(第一版就是这么静默没生效的)。NULL 那一档单独用 `IS NULL`。
  const selSrc = db.prepare(
    "SELECT " + SUM_COLS.join(", ") + " FROM stats_daily WHERE day = ? AND logical_model = ? AND provider = ? AND model = ?",
  );
  const selTgt = db.prepare(
    "SELECT " + SUM_COLS.join(", ") + " FROM stats_daily WHERE day = ? AND logical_model = ? AND provider = ? AND model = ?",
  );
  const selTgtNull = db.prepare(
    "SELECT " + SUM_COLS.join(", ") + " FROM stats_daily WHERE day = ? AND logical_model IS NULL AND provider = ? AND model = ?",
  );
  const upd = db.prepare(
    "UPDATE stats_daily SET " +
      "provider = ?, " +
      SUM_COLS.map((c) => `${c} = ?`).join(", ") +
      " WHERE day = ? AND logical_model = ? AND provider = ? AND model = ?",
  );
  const updNull = db.prepare(
    "UPDATE stats_daily SET " +
      "provider = ?, " +
      SUM_COLS.map((c) => `${c} = ?`).join(", ") +
      " WHERE day = ? AND logical_model IS NULL AND provider = ? AND model = ?",
  );
  const del = db.prepare(
    "DELETE FROM stats_daily WHERE day = ? AND logical_model = ? AND provider = ? AND model = ?",
  );
  const delNull = db.prepare(
    "DELETE FROM stats_daily WHERE day = ? AND logical_model IS NULL AND provider = ? AND model = ?",
  );

  const merged = [];
  const renamed = [];
  let totalReq = 0;
  for (const row of src) {
    const key = [row.day, row.logical_model, row.model];
    totalReq += Number(row.requests || 0);
    const isNull = row.logical_model === null || row.logical_model === undefined;
    // ⚠️ 查询的参数顺序同样是 `day, logical_model, provider, model`。
    const tgt = isNull
      ? selTgtNull.get(row.day, TO, row.model)
      : selTgt.get(row.day, row.logical_model, TO, row.model);
    if (tgt === undefined) {
      renamed.push({ row, key });
      continue;
    }
    const sums = SUM_COLS.map((c, i) => Number(tgt[c] || 0) + Number(row[c] || 0));
    merged.push({ row, key, sums });
  }

  console.log(`${FROM} 统计行 ${src.length} 条，共 ${totalReq} 次请求。`);
  console.log(`  → 直接改名（目标不存在）: ${renamed.length} 条`);
  console.log(`  → 与 ${TO} 同行合并计数: ${merged.length} 条`);

  if (!apply) {
    console.log("\n=== 预览（前 12 条）===");
    for (const m of merged.slice(0, 12)) {
      console.log(
        `  ${m.key[0]} | lm=${m.key[1] ?? "(null)"} | ${m.key[2]} → ${TO} | requests ${m.row.requests} + ${m.row.requests} ⇒ ${m.sums[0]}`,
      );
    }
    for (const r of renamed.slice(0, 6)) {
      console.log(`  ${r.key[0]} | lm=${r.key[1] ?? "(null)"} | ${r.key[2]} → ${TO} | requests ${r.row.requests}（改名）`);
    }
    console.log("\n(dry-run；加 --apply 真改)");
    db.close();
    return;
  }

  db.exec("BEGIN IMMEDIATE");
  try {
    for (const r of renamed) {
      const isNull = r.key[1] === null || r.key[1] === undefined;
      const vals = SUM_COLS.map((c) => Number(r.row[c] || 0));
      if (isNull) {
        updNull.run(TO, ...vals, r.key[0], FROM, r.key[2]);
        delNull.run(r.key[0], FROM, r.key[2]);
      } else {
        // ⚠️ WHERE 的参数顺序是 `day, logical_model, provider, model` ——
        // `r.key` 是 `[day, logical_model, model]`,provider 要**单独补在 model 前面**。
        // (第一版把 FROM 放在最后,于是 provider 落到了 model 的位置 ⇒
        //  只有 logical_model IS NULL 的那几行碰巧命中,其余 52 行静默没动。)
        upd.run(TO, ...vals, r.key[0], r.key[1], FROM, r.key[2]);
        del.run(r.key[0], r.key[1], FROM, r.key[2]);
      }
    }
    for (const m of merged) {
      const isNull = m.key[1] === null || m.key[1] === undefined;
      if (isNull) {
        updNull.run(TO, ...m.sums, m.key[0], FROM, m.key[2]);
        delNull.run(m.key[0], FROM, m.key[2]);
      } else {
        upd.run(TO, ...m.sums, m.key[0], m.key[1], FROM, m.key[2]);
        del.run(m.key[0], m.key[1], FROM, m.key[2]);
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
  console.log(`\n✓ 已归并 ${renamed.length + merged.length} 行（${totalReq} 次请求）到 ${TO}。`);
}

main();
