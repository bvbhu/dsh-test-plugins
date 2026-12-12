/**
 * AStudio 签到状态持久化（2026-12-12）。
 *
 * 为什么单独一个 store：签到结果是「当天已领 +100」这种一次性事件，余额里的积分
 * 会随时被消费掉，无法反推「今天领没领」。沿用 codearts/qoder 的方案 B 教训：
 * 同日重复签到只刷新 credit，**绝不移动 claimed_at_ms**（否则探测重跑会把领取时间
 * 往后推，下次判断「今日已签」就靠不住了）。
 *
 * 为什么键名是 `astudio_checkin`：`raw_json.checkin` 已被 codearts 占用，按渠道前缀隔离。
 */
import type { AsOneDatabase } from "../db/database.js";

/** 签到记录（Asia/Shanghai 的 `YYYY-MM-DD`，不需要 expire_at——额度探针查积分到期更权威）。 */
export interface AstudioCheckinRecord {
  claimed_at_ms: number;
  day: string;
  credit: number;
}

/** mark 输入。 */
export interface AstudioCheckinInput {
  claimedAtMs?: number;
  credit: number;
  day?: string;
  already?: boolean;
}

/** raw_json 的最小形状。 */
type RawJson = Record<string, unknown> | string | null | undefined;

/** 安全解析 raw_json（坏 JSON → 空对象，与 codearts-checkin-store.ts:58-69 同口径）。 */
function parseRaw(rawJson: RawJson): Record<string, unknown> {
  if (typeof rawJson === "string") {
    if (rawJson.trim() === "") return {};
    try {
      const v: unknown = JSON.parse(rawJson);
      return v !== null && typeof v === "object" && !Array.isArray(v)
        ? (v as Record<string, unknown>)
        : {};
    } catch {
      return {};
    }
  }
  return rawJson !== null && typeof rawJson === "object" && !Array.isArray(rawJson)
    ? (rawJson as Record<string, unknown>)
    : {};
}

/**
 * 取北京时间当天 `YYYY-MM-DD`。
 * sv-SE 的 toLocaleDateString 输出正好是 YYYY-MM-DD，用它避免手工补零。
 */
export function astudioCheckinDay(atMs: number = Date.now()): string {
  return new Date(atMs).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}

/** 从凭据 raw_json 读签到记录；没有/损坏 → null（不抛，探测可继续）。 */
export function readAstudioCheckin(raw: RawJson): AstudioCheckinRecord | null {
  const value = parseRaw(raw)["astudio_checkin"];
  if (value === null || value === undefined || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const claimed = Number(r["claimed_at_ms"]);
  const credit = Number(r["credit"]);
  const day = typeof r["day"] === "string" ? r["day"] : "";
  if (!Number.isFinite(claimed) || claimed <= 0 || day === "" || !Number.isFinite(credit)) return null;
  return { claimed_at_ms: claimed, day, credit };
}

/**
 * 写签到记录（幂等）：同日 already 不移动 claimed_at_ms；跨日覆盖为新领取。
 *
 * 为什么同日 already 仍更新 credit/day：上游偶尔把 credits 修正（补发/扣减），
 * 以最新探测为准；但领取时刻是历史事实，保留第一次的。
 */
export function markAstudioCheckin(
  db: AsOneDatabase,
  username: string,
  input: AstudioCheckinInput,
): AstudioCheckinRecord {
  const row = db.credential.get("astudio", username);
  if (row === null || row === undefined) throw new Error(`astudio 凭据不存在: ${username}`);
  const raw = parseRaw(row.raw_json);
  const now = Date.now();
  const claimedAtMs = input.claimedAtMs ?? now;
  const day = input.day ?? astudioCheckinDay(claimedAtMs);
  const previous = readAstudioCheckin(raw);
  // 方案 B（2026-12-02 codearts 根因修复）：already=今日已签时，探测传的是**点击时刻**，
  // 无条件覆盖会把真实领取时刻往后推。同日已有记录 → 保留既有 claimed，只更新 credit/day。
  // day 为空的老记录无法判断「同日」，同样保留（宁可日期陈旧，不可整体后移）。
  const record: AstudioCheckinRecord =
    input.already === true && previous !== null && (previous.day === day || previous.day === "")
      ? {
          claimed_at_ms: previous.claimed_at_ms,
          day,
          credit: Math.max(0, Math.round(input.credit)),
        }
      : {
          claimed_at_ms: claimedAtMs,
          day,
          credit: Math.max(0, Math.round(input.credit)),
        };
  raw["astudio_checkin"] = record;
  db.credential.update({ provider: "astudio", username, raw_json: JSON.stringify(raw) });
  return record;
}
