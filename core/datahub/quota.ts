/**
 * 运行时数据门面 —— **额度/到期/比例的唯读写口**。
 *
 * ## 为什么要它（2026-11-18 用户定案「同步到所有使用面，保证数据唯一」）
 *
 * 改造前，同一份「运行期额度快照」散在 `@as-one/panel` 的三个模块级 Map：
 * `chQuotaCache`（探针结果）、`snRatioCache`（sensenova 窗口比例）、
 * 再经一个手工拼接的 `chQuotaTableForScheduler()` 投影给调度器。
 * 数据源是同一份，但：
 *
 * - **投影逻辑只有一份、却挂在 panel 包的模块顶层** —— `src/` 侧要读只能靠
 *   `@as-one/panel` 的导出，等于让"调度"反向依赖"面板"；
 * - **没有就绪语义** —— 进程刚启动时表是空的，谁先读到谁就按空表排（due-first
 *   退化成配置序），而"该不该先去刷一轮"这个判断散落在各个调用点；
 * - 多写入口（各渠道 probe 各写各的）+ 多处 `invalidate()` 手工通知。
 *
 * 现在统一成这个模块：**存储、投影、新鲜度、就绪门、变更通知**都在这里，
 * 上层只经它读写。`core/` 是 `panel/` 与 `src/` 的共同底层，依赖方向不再倒挂。
 *
 * ## 边界
 *
 * - 本模块**只管运行期额度**（探针能刷出来的、会过时的那些）。
 * - SQLite 里的 provider/credential/real_model 等**持久化配置不进来**：
 *   那些有 repo 层，再包一层只会多一层转发。
 * - Router 的 `ledger`/`health` 是调度内核的运行态，也不进来（它们是"在途/健康"，
 *   不是"额度"，语义与刷新周期完全不同）。
 *
 * @module @as-one/core/src/datahub/quota
 */

import type { QuotaSnapshot } from "../collector/quota.js";
import type { QuotaSnapshot as SchedulerQuotaSnapshot } from "../scheduler/types.js";
import { beijingDayEndSecondsOf } from "./day-end.js";

/**
 * 调度投影里「按本日北京 23:59:59 到期」的渠道(用户 2026-12-23 新定案)。
 *
 * 用户原话:「考虑放弃插件的估算值,因为上游读不到准确值不如不提供;这样,
 * workrally 也放弃计算到期时间和积分,调度时视为本日 23:59;未计算时显示 '-' 即可」。
 *
 * **展示与调度分离**:`panel/channels-sync.ts` 已把 codearts/workrally 的插件
 * 估算到期/积分抹成 null(面板显示 '-'),不写死 23:59 再靠前端区分真假;
 * 而 due-first 需要知道这两家其实是**每日刷新**的,不能沉进「到期未知」末位,
 * 所以在 `table()` 投影这一层单独给它们的行补本日北京 23:59:59 到期。
 * 展示缓存(`quotaHub.get`)一字不动,只有调度表(`quotaHub.table`)看到日界。
 *
 * 名单与 `panel/channels-sync.ts` 的 `DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS`
 * 逐字同源(刻意各写一份字面常量,避免 core 反向依赖 panel —— 改名单时两处
 * 必须同步,见对应测试)。
 */
export const SCHEDULER_DAY_END_PROVIDERS = new Set(["codearts", "workrally"]);

/** 缓存条目：快照 + 写入时刻（毫秒）。 */
export interface QuotaEntry {
  fetchedAtMs: number;
  snapshot: QuotaSnapshot;
}

/** 通用池窗口剩余比例（0~1；读不到给 null）。 */
export interface PoolRatios {
  w5: number | null;
  w7: number | null;
}

/** 多账号渠道的 provider 级聚合（到期取最早、积分求和）。 */
export interface QuotaRollup {
  remaining: number | null;
  limit: number | null;
  expires_at: number | null;
  fetched_at: number | null;
  /** 参与聚合的账号数。 */
  accounts: number;
}

/**
 * 把逐账号快照聚合成 **provider 级**一行（键 = 裸 provider id）。
 *
 * 为什么需要：调度侧 `_expiryOf()` 在凭据级快照拿不到到期时，会回落到
 * `quotas["<provider>"]` 这一行。一个 provider 有 N 个号时，探针只对部分号
 * 拿得到 `expires_at`（另一些是新加的 / 那次探针失败），只看凭据级快照的话
 * 那些号 expiry 恒 null，只能落进「到期未知」档。
 *
 * 口径（用户 2026-10-30 定案）：**到期取最早、积分取总和**。
 * 没有任何有效到期 → `expires_at: null`（宁可未知也不虚报）。
 *
 * ⚠️ 有 error 的快照**照样参与聚合**：它可能只是这一轮探针失败，而
 * remaining/expires_at 是上一轮的真值；把失败账号整条丢掉会让总和偏小。
 */
export function quotaRollupOf(snapshots: Iterable<QuotaSnapshot>): Map<string, QuotaRollup> {
  const acc = new Map<string, QuotaRollup>();
  for (const snap of snapshots) {
    if (!snap || typeof snap !== "object") continue;
    const key = snap.credentialKey;
    if (typeof key !== "string" || key === "") continue;
    const provider = key.split("/")[0] ?? "";
    if (provider === "") continue;
    const current = acc.get(provider) ?? {
      remaining: null,
      limit: null,
      expires_at: null,
      fetched_at: null,
      accounts: 0,
    };
    current.accounts += 1;
    // 积分：只对**读到了数字**的号求和；全是 null 就保持 null（不是 0）。
    if (typeof snap.remaining === "number") {
      current.remaining = (current.remaining ?? 0) + snap.remaining;
    }
    if (typeof snap.limit === "number") {
      current.limit = (current.limit ?? 0) + snap.limit;
    }
    // 到期：取**最早**。0 / null 视为「未知」，不参与比较。
    if (typeof snap.expires_at === "number" && snap.expires_at > 0) {
      current.expires_at =
        current.expires_at === null ? snap.expires_at : Math.min(current.expires_at, snap.expires_at);
    }
    if (typeof snap.fetched_at === "number" && snap.fetched_at > 0) {
      current.fetched_at =
        current.fetched_at === null ? snap.fetched_at : Math.max(current.fetched_at, snap.fetched_at);
    }
    acc.set(provider, current);
  }
  return acc;
}

/**
 * 运行期额度中心 —— 进程级单例（`quotaHub`）。
 *
 * ⚠️ 单例而非实例注入：调度器在 `setupAsOne` 里构造，比面板早；两边必须看
 * **同一份**数据，所以只能有一个存储。（历史教训：`chQuotaCache` 当初正是
 * 因为"两处各存一份"才出现「面板显示了、调度没读到」。）
 */
export class QuotaHub {
  /** 账号快照（键 = `provider/username`）。 */
  private readonly store = new Map<string, QuotaEntry>();
  /** sensenova 通用池窗口比例（键 = username）。 */
  private readonly ratios = new Map<string, PoolRatios>();

  /* ---------------------------------------------------------- 存储 */

  get(key: string): QuotaEntry | undefined {
    return this.store.get(key);
  }

  has(key: string): boolean {
    return this.store.has(key);
  }

  set(key: string, entry: QuotaEntry): void {
    this.store.set(key, entry);
  }

  delete(key: string): boolean {
    return this.store.delete(key);
  }

  keys(): IterableIterator<string> {
    return this.store.keys();
  }

  /** 全量条目迭代（键 + 快照 + 写入时刻）。 */
  entries(): IterableIterator<[string, QuotaEntry]> {
    return this.store.entries();
  }

  /** 快照迭代（只给值，调用方基本只要 snapshot）。 */
  *snapshots(): IterableIterator<QuotaSnapshot> {
    for (const entry of this.store.values()) {
      if (entry.snapshot && typeof entry.snapshot === "object") yield entry.snapshot;
    }
  }

  get size(): number {
    return this.store.size;
  }

  clear(): void {
    this.store.clear();
    this.ratios.clear();
  }

  /* -------------------------------------------------- sensenova 比例 */

  setPoolRatios(username: string, ratios: PoolRatios): void {
    this.ratios.set(username, ratios);
  }

  poolRatios(): Map<string, PoolRatios> {
    return new Map(this.ratios);
  }

  /* ---------------------------------------------------------- 投影 */

  /**
   * 调度投影专用的到期：`SCHEDULER_DAY_END_PROVIDERS` 用本日北京 23:59:59，
   * 其余渠道用快照原值；失败快照一律不补。展示缓存本身不动。
   */
  private schedulerExpiresAtOf(snapshot: QuotaSnapshot, dayEnd: number | null): number | null {
    if (snapshot.error) return typeof snapshot.expires_at === "number" ? snapshot.expires_at : null;
    const provider = typeof snapshot.credentialKey === "string"
      ? snapshot.credentialKey.split("/")[0] ?? ""
      : "";
    if (dayEnd !== null && SCHEDULER_DAY_END_PROVIDERS.has(provider)) return dayEnd;
    return typeof snapshot.expires_at === "number" ? snapshot.expires_at : null;
  }

  /**
   * 快照表 → 调度器的额度表（`AppSchedulerRepo.quotas()` 的**唯一**实现）。
   *
   * 包含三段：
   * 1. 逐账号一行（键 `provider/username`，与调度侧 `quotaKey(row)` 同构；
   *    sensenova 的分层窗口剩余 `w5_remaining`/`w7_remaining` 也在这一段
   *    白名单透传 —— 平局裁决用，见下方写入处注释）；
   * 2. 多账号渠道的 provider 级聚合行（键 = 裸 provider id，到期取最早）；
   * 3. sensenova 通用池的窗口剩余比例（只补 `w5_ratio`/`w7_ratio`，
   *    **不覆盖** remaining/limit —— 这条路上本来就没有那些字段，不伪造）。
   */
  table(): Record<string, SchedulerQuotaSnapshot> {
    const out: Record<string, SchedulerQuotaSnapshot> = {};
    const collected: QuotaSnapshot[] = [];
    const dayEnd = beijingDayEndSecondsOf(Math.floor(Date.now() / 1000));
    for (const { snapshot } of this.store.values()) {
      if (!snapshot || typeof snapshot !== "object") continue;
      const k = snapshot.credentialKey;
      if (typeof k !== "string" || k === "") continue;
      collected.push(snapshot);
      // 展示层不采信插件估算 ⇒ 缓存里的 expires_at / remaining 是 null；
      // 调度投影按「本日北京 23:59:59」补到期（失败快照不补），其余字段原样透传。
      const effectiveExpiresAt = this.schedulerExpiresAtOf(snapshot, dayEnd);
      const row: SchedulerQuotaSnapshot = {};
      if (typeof snapshot.remaining === "number") row.remaining = snapshot.remaining;
      if (typeof snapshot.limit === "number") row.limit = snapshot.limit;
      if (typeof effectiveExpiresAt === "number" && effectiveExpiresAt > 0) {
        row.expires_at = effectiveExpiresAt;
      }
      if (typeof snapshot.fetched_at === "number") row.fetched_at = snapshot.fetched_at;
      if (snapshot.error !== null) row.error = snapshot.error;
      // sensenova 分层窗口剩余(用户 2026-12-13 定案:同到期按剩余额度平局裁决,
      // sensenova 先 5h 后周):与 w5_ratio/w7_ratio 同一条通路,按字段名白名单
      // 透传给调度器。⚠️ 只在**逐账号行**透传 —— provider 聚合行不聚合它们:
      // 跨账号求和无意义,凭据级读不到时调度器按「未知」(排已知之后)处理即可。
      if (typeof snapshot.w5_remaining === "number") row.w5_remaining = snapshot.w5_remaining;
      if (typeof snapshot.w7_remaining === "number") row.w7_remaining = snapshot.w7_remaining;
      out[k] = row;
    }
    for (const [provider, rollup] of quotaRollupOf(collected)) {
      // 同一 provider 下只要有成功快照就按日界排；全失败时不补（与逐账号行同纪律）。
      const hasSuccess = collected.some(
        (s) => typeof s.credentialKey === "string" && s.credentialKey.split("/")[0] === provider
          && this.schedulerExpiresAtOf(s, dayEnd) === dayEnd,
      );
      const schedulerDayEnd = dayEnd !== null && SCHEDULER_DAY_END_PROVIDERS.has(provider) && hasSuccess
        ? dayEnd
        : null;
      out[provider] = {
        remaining: rollup.remaining ?? undefined,
        limit: rollup.limit ?? undefined,
        expires_at: (schedulerDayEnd ?? rollup.expires_at) ?? undefined,
        fetched_at: rollup.fetched_at ?? undefined,
      };
    }
    for (const [username, ratios] of this.ratios) {
      const k = `sensenova/${username}`;
      const prev = out[k] ?? {};
      out[k] = {
        ...prev,
        ...(ratios.w5 !== null ? { w5_ratio: ratios.w5 } : {}),
        ...(ratios.w7 !== null ? { w7_ratio: ratios.w7 } : {}),
      };
    }
    return out;
  }

  /* -------------------------------------------------------- 新鲜度 */

  /**
   * 额度快照是否「可用来排序」（三条全满足才算新鲜）：
   * 1. 至少一条带 `expires_at > 0` —— 那是 due-first 的排序键；
   * 2. 最新一条 `fetched_at` 距今不超过 `maxAgeMs`；
   * 3. 最新那条不是 error 态。
   *
   * ⚠️ 必须廉价：每个请求调度前都会调，只读内存绝不打上游。
   * 与 `src/quota-freshness.ts` 的 `evaluateQuotaFreshness` 同口径 ——
   * 后者保留给纯函数单测，这里直接复用它的输入形状。
   */
  snapshotsForFreshness(): Array<{ expires_at?: number | null; fetched_at?: number | null; error?: string | null }> {
    const out: Array<{ expires_at?: number | null; fetched_at?: number | null; error?: string | null }> = [];
    const dayEnd = beijingDayEndSecondsOf(Math.floor(Date.now() / 1000));
    for (const { snapshot } of this.store.values()) {
      if (!snapshot || typeof snapshot !== "object") continue;
      out.push({
        expires_at: this.schedulerExpiresAtOf(snapshot, dayEnd),
        fetched_at: snapshot.fetched_at,
        error: snapshot.error,
      });
    }
    return out;
  }

  /* -------------------------------------------------------- 诊断 */

  /** 一行摘要（面板/日志用）：多少条、几条有到期、最新一条多久前。 */
  summary(now: number): { total: number; withExpiry: number; newestAgeMs: number | null } {
    let withExpiry = 0;
    let newestAtMs: number | null = null;
    const dayEnd = beijingDayEndSecondsOf(Math.floor(now / 1000));
    for (const entry of this.store.values()) {
      if (!entry.snapshot) continue;
      const effectiveExpiresAt = this.schedulerExpiresAtOf(entry.snapshot, dayEnd);
      if (effectiveExpiresAt !== null && effectiveExpiresAt > 0) withExpiry += 1;
      if (newestAtMs === null || entry.fetchedAtMs > newestAtMs) newestAtMs = entry.fetchedAtMs;
    }
    return {
      total: this.store.size,
      withExpiry,
      newestAgeMs: newestAtMs === null ? null : Math.max(0, now - newestAtMs),
    };
  }
}

/** 进程级唯一实例。 */
export const quotaHub = new QuotaHub();
