/**
 * 「额度快照是否还有效」的判定 —— 预热门用它在每个请求前决定要不要重刷。
 *
 * 用户 2026-11-16 定案：**没有有效数据时，先更新再调度**。
 *
 * 「有效」的定义（三条都要满足，任一不满足就算无效）：
 * 1. **至少有一条带到期时间的快照**（`expires_at > 0`）—— due-first 的排序键
 *    就是这个，一条都没有等于「排序键全空」，此时按链序排是错的；
 * 2. 没有过期：**带到期时间的最新一条** `fetched_at` 距今不超过 `maxAgeMs`
 *    （默认跟随设置项 `external_refresh.interval_hours`，即「外部数据刷新时间」）；
 * 3. 不是错误态：**带到期时间的最新一条**不是 `error`（上游挂了时探针会写
 *    error 快照，那不是「有效数据」）。
 *
 * ⚠️ 判据只看**带到期时间**的快照（2026-12-15 修「会话空转」）：
 * 旧实现拿「全表最新一条」判 2/3 两条，于是任何**本来就不报到期时间**的渠道
 * （astudio / minimax / workbuddy，实测每轮都读不到 `expires_at`）只要最后写入
 * 一条 error 快照，整张表就被判无效 —— 而失败探针恰好最慢、总是最后写完，
 * 结果变成「每次判定都无效 → 每个请求先刷一轮 11 渠道 → 刷新 60~900s →
 * 模型请求发不出去 → 会话空转无任何反应」（用户 2026-12-15 报 3 条会话）。
 * 排序键只存在于带 `expires_at` 的行里，那 2/3 两条当然也只该由它们判。
 *
 * ⚠️ 这个函数**必须廉价**：每个请求调度前都会调一次，所以只读内存表，
 * 绝不打上游。
 */

/** 判定需要的最小快照形状（与 `chQuotaCache` 的值同形，只取用到的字段）。 */
export interface QuotaFreshnessSnapshot {
  expires_at?: number | null;
  fetched_at?: number | null;
  error?: string | null;
}

export interface QuotaFreshnessInput {
  /** 全部快照（`chQuotaCache` 的 values，或任何同形集合）。 */
  snapshots: Iterable<QuotaFreshnessSnapshot>;
  /** 现在（毫秒）。 */
  now: number;
  /** 快照最大年龄（毫秒）；超过就算过期。 */
  maxAgeMs: number;
}

export interface QuotaFreshness {
  /** 是否有效（true = 不需要重刷）。 */
  fresh: boolean;
  /** 人话原因（fresh=true 时为空串）。 */
  reason: string;
  /** 带到期时间的快照条数。 */
  withExpiry: number;
  /** 快照总数。 */
  total: number;
  /** 最新一条的 fetched_at（毫秒；没有则 null）。 */
  newestAtMs: number | null;
}

/** 判定快照是否还有效。 */
export function evaluateQuotaFreshness(input: QuotaFreshnessInput): QuotaFreshness {
  let total = 0;
  let withExpiry = 0;
  /** **带到期时间**的快照里最新一条的 fetched_at（排序键靠它，见文件头）。 */
  let newestAtMs: number | null = null;
  /** 那条是不是 error（只有「带到期时间的最新一条」是 error 才算无效）。 */
  let newestIsError = false;
  /** 带到期时间、但缺 `fetched_at` 的行数：判不了新鲜度，也要如实报出来。 */
  let keyedWithoutTime = 0;

  for (const snap of input.snapshots) {
    if (!snap || typeof snap !== "object") continue;
    total += 1;
    const exp = snap.expires_at;
    // 没有到期时间的行**不参与**新鲜度判定（它们不提供 due-first 的排序键）。
    if (!(typeof exp === "number" && exp > 0)) continue;
    withExpiry += 1;
    const at = snap.fetched_at;
    if (typeof at !== "number" || at <= 0) {
      keyedWithoutTime += 1;
      continue;
    }
    if (newestAtMs === null || at > newestAtMs) {
      newestAtMs = at;
      newestIsError = typeof snap.error === "string" && snap.error !== "";
    }
  }

  if (total === 0) {
    return { fresh: false, reason: "没有任何额度快照（进程刚启动 / 从未刷新）", withExpiry, total, newestAtMs };
  }
  if (withExpiry === 0) {
    return {
      fresh: false,
      reason: "没有任何带到期时间的快照，due-first 的排序键为空",
      withExpiry,
      total,
      newestAtMs,
    };
  }
  if (newestAtMs === null) {
    return {
      fresh: false,
      reason:
        keyedWithoutTime > 0
          ? "快照缺少 fetched_at，无法判断新鲜度"
          : "带到期时间的快照缺少 fetched_at，无法判断新鲜度",
      withExpiry,
      total,
      newestAtMs,
    };
  }
  const age = input.now - newestAtMs;
  if (age > input.maxAgeMs) {
    const hours = (age / 3_600_000).toFixed(1);
    return {
      fresh: false,
      reason: `快照已过期（最新一条 ${hours} 小时前，上限 ${(input.maxAgeMs / 3_600_000).toFixed(1)} 小时）`,
      withExpiry,
      total,
      newestAtMs,
    };
  }
  if (newestIsError && newestAtMs !== null) {
    return {
      fresh: false,
      reason: "带到期时间的最新快照是 error 态（全部失败），没有可用到期数据",
      withExpiry,
      total,
      newestAtMs,
    };
  }
  return { fresh: true, reason: "", withExpiry, total, newestAtMs };
}
