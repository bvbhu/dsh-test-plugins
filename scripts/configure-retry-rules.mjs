/**
 * 为频繁 429 的供应商配置重试/冷却规则（2026-12-16 用户定案）。
 *
 * 用户原话：「对于经常 429 的供应商和渠道，帮我配置重试间隔
 *（飞牛=qiniu，sensenova 服务器繁忙类 429 配置 5-10s 重试间隔即可）」
 *
 * ## 实测依据（全部来自 `logs/requests-*.jsonl` 的真实样本）
 *
 * | provider | 429 次数 | 主要文案 |
 * |---|---|---|
 * | qiniu | 1359 | `Today's free quota is exhausted. It resets at 00:00 (Asia/Shanghai).` |
 * | sensenova | 207 | `token plan entitlement exhausted`(136) / `resource pool tpm exhausted`(38) / `inference exceeds tpm/rpm limit`(13) |
 * | workbuddy | 18 | `code=6004 ... 将在 <时刻> UTC+8 重置` |
 * | fortytwo | 10 | `token_quota_exceeded`（rolling window，不给时刻） |
 *
 * ⚠️ **sensenova 的 429 次数被连接器内部重试掩盖**（`plugin-builtin-sensenova.ts`
 * 对「非额度耗尽」的 429 在内部按 5s→10s 重试），所以它看起来比 qiniu 少，
 * 不代表它更健康 —— 用户 2026-12-16 指出这一点。
 *
 * ## 规则设计（数组序，首个命中生效）
 *
 * - **qiniu 日额度耗尽**（文案里明说 resets at 00:00 Asia/Shanghai）⇒ 不重试 + 冷到北京 0 点。
 * - **qiniu 繁忙**（`Too many requests`）⇒ 短退避重试 8s。
 * - **sensenova 额度耗尽**（`entitlement exhausted`）⇒ 不重试；连接器已附
 *   `x-as-one-reset-at` ⇒ 网关冷到那个绝对时刻。
 * - **sensenova 繁忙**（tpm/rpm 类）⇒ 重试 8s（用户要 5-10s）。
 *   ⚠️ **不绑定 kind**：sensenova 的 429 一半被归 `rate_limit`、一半被连接器包成
 *   `upstream`（`上游限流 — 上游:…`）⇒ 绑 kind 会漏掉一半。
 * - **workbuddy 6004**（文案里「将在 X 重置」）⇒ 不重试 + 按消息时刻冷却。
 * - **fortytwo rolling 额度**（不给时刻）⇒ 不重试 + 1 小时（用户 2026-12-15 定案）。
 *
 * ⚠️ `action.cooldown` 的数字单位是**秒**（不是分钟）。
 * ⚠️ 不写 `amdtokenfactory` 的 403 规则（用户还没确认；现有 429 规则保留）。
 *
 * 幂等：按 provider 覆盖 rules 数组（同 provider 重复跑结果一致）。
 * 用法：node scripts/configure-retry-rules.mjs [--apply]
 */
import { DatabaseSync } from "node:sqlite";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

const KEY = "retry.provider_policies";

/** 要写入的规则（provider → rules）。 */
const RULES = {
  qiniu: [
    {
      // 日额度耗尽：文案自己说明「resets at 00:00 (Asia/Shanghai)」⇒ 冷到下一个北京 0 点。
      // 不重试：当天额度已经没了，重试只会白撞（实测 1359 次 429 里绝大多数是这一类）。
      match: { message: "free quota is exhausted" },
      action: { retry: false, cooldown: "00:00" },
    },
    {
      // 免费模型的并发/频率限制：等 8 秒再试（额度还在，只是挤）。
      match: { message: "Too many requests" },
      action: { retry: true, cooldown: 8 },
    },
  ],
  sensenova: [
    {
      // 套餐额度耗尽：不重试。连接器会附 x-as-one-reset-at（额度窗口重置时刻），
      // 网关按那个绝对时刻冷却（untilSource:upstream），不需要这里给秒数。
      match: { message: "entitlement exhausted" },
      action: { retry: false },
    },
    {
      // 服务器繁忙（tpm/rpm 类）：重试 + 等 8 秒（用户要 5-10s）。
      // ⚠️ 刻意不绑 kind：这类 429 一半被归 rate_limit、一半被连接器包成 upstream。
      match: { message: "tpm/rpm limit|tpm exhausted|rpm exhausted" },
      action: { retry: true, cooldown: 8 },
    },
  ],
  workbuddy: [
    {
      // code=6004：文案里有「将在 <时刻> UTC+8 重置」⇒ 按消息里的时刻冷却，不重试。
      match: { message: "6004" },
      action: { retry: false, cooldownFromMessage: true },
    },
  ],
  fortytwo: [
    {
      // rolling token quota：不给时刻、不区分窗口 ⇒ 1 小时（用户 2026-12-15 定案）。
      match: { message: "token_quota_exceeded" },
      action: { retry: false, cooldown: 3600 },
    },
  ],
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
      console.error(`${KEY} 不是合法 JSON，放弃写入。`);
      db.close();
      process.exitCode = 1;
      return;
    }
  }
  if (!Array.isArray(policies)) {
    console.error(`${KEY} 不是数组，放弃写入。`);
    db.close();
    process.exitCode = 1;
    return;
  }

  const next = JSON.parse(JSON.stringify(policies));
  for (const [provider, rules] of Object.entries(RULES)) {
    const entry = next.find((p) => p && typeof p === "object" && p.provider === provider);
    if (entry === undefined) next.push({ provider, rules });
    else entry.rules = rules;
  }

  console.log("=== 写入的规则 ===");
  for (const [provider, rules] of Object.entries(RULES)) {
    console.log(`  ${provider}:`);
    for (const r of rules) {
      console.log(
        `     match ${JSON.stringify(r.match)}  →  ${JSON.stringify(r.action)}`,
      );
    }
  }
  console.log("\n=== 改后的完整 provider_policies ===");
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