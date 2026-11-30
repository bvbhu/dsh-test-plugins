/**
 * Qoder 签到领取流水（写进 credential.raw_json.qoder_checkin）。
 *
 * ## 为什么存在（2026-11-30 修复「签到中断 → 积分到期算晚」）
 * 面板原来用 FIFO 阶梯估算最早到期（`estimatedAddOnExpirySec`：n = ceil(remaining/100)，
 * daysLeft = 31 − n）。该模型**隐含假设每天连续签到**：池里 n 笔 = 最近 n 天各领一笔。
 * 一旦签到中断若干天，池内笔数不变，但最早那笔的领取时刻远早于「连续签到」推算，
 * 阶梯会**把最早到期算晚**（中断 d 天 → 晚算约 d 天）。
 *
 * 上游 `sash/api/v2/me/usage` 只给 addon 聚合 remaining，不给每笔领取时刻/到期，
 * 所以只能自己记：每次真实领取（claim 成功）追加一条流水，到期 = 领取时刻 +
 * 活动 validityDays（上游 `campaigns.benefit.validity.days`，实测 30）。
 *
 * ## 与 2026-11-05「不记流水」定案的关系
 * 定案保留：阶梯仍是**无流水时的兜底**（老数据/坏 JSON/未签到过的账号行为不变）。
 * 流水只是**新增的优先证据**，有流水时以真实领取时刻为准 —— 口径从「纯估算」
 * 扩展为「能记则记、记不到才估」，不推翻原定案；删掉本文件与 panel 侧接线即可
 * 完全回退。
 *
 * ## 存哪里
 * 与 codearts 的 `raw_json.checkin` 同一模式：存进该 PAT 凭据行的
 * `raw_json.qoder_checkin` 子对象。不污染 `credential.expires_at`（那是凭据自身
 * 过期时间，语义不同）；raw_json 本就是各 provider 附加字段的家，坏 JSON 已有
 * 安全解析兜底。键名 `qoder_checkin`：这段 raw_json 只属于 qoder，不与 codearts
 * 的 `checkin` 混。
 *
 * ## 规模控制
 * 签到积分 30 天有效，流水里已过期的条目对「最早未到期」无贡献；写入时按
 * 「到期晚于 now」裁剪并封顶 MAX_ENTRIES 条，不会随天数无限膨胀。
 */
import type { AsOneDatabase } from "../db/database.js";

/** 一条签到领取流水（存进 raw_json.qoder_checkin.entries）。时间单位 epoch 毫秒。 */
export interface QoderCheckinEntry {
  /** 实际领取（claim 成功）的时刻。 */
  claimed_at_ms: number;
  /** 本次领到的积分（上游 benefitAmount，缺失按 100 兜底）。 */
  credit: number;
  /** 上游活动 validity.days（缺失按 30 兜底，与面板常量一致）。 */
  validity_days: number;
}

const DAY_MS = 86_400_000;
/** 封顶条数：30 天有效 + 中断余量，60 条足够；超出从头部裁掉最老的。 */
const MAX_ENTRIES = 60;

/** 单条流水的到期时刻（领取时刻 + validityDays 天；validityDays 缺失/非法按 30）。 */
export function qoderEntryExpiryMs(entry: QoderCheckinEntry): number {
  const days = Number.isFinite(entry.validity_days) && (entry.validity_days as number) > 0
    ? Math.floor(entry.validity_days as number)
    : 30;
  return entry.claimed_at_ms + Math.max(1, days) * DAY_MS;
}

/**
 * 从流水算「最早未到期」（epoch 毫秒）。
 *
 * 已过期的条目不在池内（上游会作废），跳过；全部过期或流水为空 → null
 * （调用方回退阶梯或按「无到期」展示，不虚报）。
 */
export function earliestExpiryMsOf(
  entries: readonly QoderCheckinEntry[],
  nowMs: number,
): number | null {
  let best: number | null = null;
  for (const e of entries) {
    if (!Number.isFinite(e.claimed_at_ms) || (e.claimed_at_ms as number) <= 0) continue;
    const end = qoderEntryExpiryMs(e);
    if (end <= nowMs) continue;
    if (best === null || end < best) best = end;
  }
  return best;
}

/** 安全解析 raw_json（坏 JSON → 空对象，与 codearts store 同口径）。 */
function parseRaw(rawJson: string | null | undefined): Record<string, unknown> {
  if (rawJson === null || rawJson === undefined || rawJson.trim() === "") return {};
  try {
    const v: unknown = JSON.parse(rawJson);
    return v !== null && typeof v === "object" && !Array.isArray(v)
      ? (v as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

/** 从 raw（已解析对象或 JSON 字符串）读签到流水；无/坏 → null（调用方走阶梯兜底）。 */
export function readQoderCheckin(
  raw: Record<string, unknown> | string | null | undefined,
): QoderCheckinEntry[] | null {
  const obj = typeof raw === "string" ? parseRaw(raw) : (raw ?? {});
  const ledger = obj["qoder_checkin"];
  if (ledger === null || ledger === undefined || typeof ledger !== "object" || Array.isArray(ledger)) {
    return null;
  }
  const rows = (ledger as Record<string, unknown>)["entries"];
  if (!Array.isArray(rows)) return null;
  const out: QoderCheckinEntry[] = [];
  for (const r of rows as unknown[]) {
    if (typeof r !== "object" || r === null) continue;
    const v = r as Record<string, unknown>;
    const claimed = Number(v["claimed_at_ms"]);
    const credit = Number(v["credit"]);
    const validityDays = Number(v["validity_days"]);
    if (!Number.isFinite(claimed) || claimed <= 0) continue;
    out.push({
      claimed_at_ms: claimed,
      credit: Number.isFinite(credit) && credit > 0 ? credit : 0,
      validity_days: Number.isFinite(validityDays) && validityDays > 0 ? validityDays : 30,
    });
  }
  return out.length > 0 ? out : null;
}

/**
 * 签到成功后追加一条流水（幂等语义：同一天重复领取由上游 already-claimed 挡住，
 * 不会重复写；写失败只记日志，不影响签到结果本身）。
 *
 * @param db 面板 context 的数据库
 * @param provider 凭据 provider 键（qoder 区域名，即 "qoder"）
 * @param username 凭据用户名
 * @param input 本次领取信息；`validityDays` 传上游活动 validity.days，缺省 30
 */
export function markQoderCheckin(
  db: AsOneDatabase,
  provider: string,
  username: string,
  input: {
    claimedAtMs?: number;
    credit: number;
    validityDays?: number;
  },
): QoderCheckinEntry[] {
  const row = db.credential.get(provider, username);
  if (row === null || row === undefined) {
    throw new Error(`qoder 凭据不存在: ${username}`);
  }
  const raw = parseRaw(row.raw_json);
  const claimedAtMs = input.claimedAtMs ?? Date.now();
  const entries = readQoderCheckin(raw) ?? [];
  entries.push({
    claimed_at_ms: claimedAtMs,
    credit: Math.max(0, Math.round(input.credit)),
    validity_days:
      Number.isFinite(input.validityDays) && (input.validityDays as number) > 0
        ? Math.floor(input.validityDays as number)
        : 30,
  });
  // 裁剪：只保留「到期晚于本次领取时刻」的条目（过期的已作废，不参与最早到期），
  // 并封顶条数。以 claimedAtMs 为参照而非 Date.now()：既贴合「刚领完」的真实
  // 时刻，也让测试可用固定时钟断言。
  const alive = entries
    .filter((e) => qoderEntryExpiryMs(e) > claimedAtMs)
    .slice(-MAX_ENTRIES);
  raw["qoder_checkin"] = { entries: alive };
  db.credential.update({ provider, username, raw_json: JSON.stringify(raw) });
  return alive;
}
