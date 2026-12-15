/**
 * HealthRegistry —— `endpointId -> EndpointHealth` 的内存表
 * (从 `router.py:HealthRegistry` 移植,取代已删的 `endpoint_health` 表)。
 *
 * **没有记录 = 可用**(D19 的语义,也是这里的默认):进程刚起来时表是空的,
 * 所有端点一律健康,不需要任何「先写一份健康基线」的初始化。
 *
 * ⚠️ 纯函数化的记账逻辑在 `types.ts` 的 `noteSuccess` / `noteFailure` /
 * `inCooldown`,这里只负责**存**与**查**(表本身是可变的,记录是不可变的)。
 */

import type { EndpointHealth, RetryPolicy } from "./types.js";
import { emptyHealth, inCooldown, noteFailure, noteSuccess } from "./types.js";

/**
 * 冷却状态的持久化后端(2026-12-15 用户定案「持久化按端点」,任务卡 §3.3)。
 *
 * 为什么需要:HealthRegistry 原先是纯内存 Map,DSH 每次行重载(HMR)都把全部
 * 端点的冷却清零 —— 刚冷却 15 分钟的端点立刻又被选中,重新撞一遍(qiniu 429
 * 被这个放大:撞 429 → 冷却 → 热重载 → 冷却没了 → 又撞)。
 *
 * 契约(全部**容错**:任何一个方法抛错都只 warn,绝不拖垮请求路径 ——
 * 持久化是可用性增强,不是正确性前提;读写失败的最坏结果 = 回到旧行为):
 * - {@link CooldownStore.load}:启动时读回全部端点行(坏行跳过,不让一条
 *   脏数据挡住整个表);
 * - {@link CooldownStore.save}:变更即落库(upsert);
 * - {@link CooldownStore.remove}:记录清零 / 清除时删行 —— 「没有记录 = 可用」,
 *   留着 fails=0 的空行没有意义,删掉还能控制表大小。
 */
export interface CooldownStore {
  /** 持久化行(`cooldownUntil` 为 epoch 秒,与 EndpointHealth 同口径)。 */
  load(): Array<{
    endpointId: string;
    cooldownUntil: number;
    fails: number;
    lastKind: string | null;
    lastStatus: number | null;
    lastError: string | null;
    updatedAt: number;
  }>;
  save(entry: {
    endpointId: string;
    cooldownUntil: number;
    fails: number;
    lastKind: string | null;
    lastStatus: number | null;
    lastError: string | null;
    updatedAt: number;
  }): void;
  remove(endpointId: string): void;
}

export interface HealthRegistryOptions {
  /** 墙钟(epoch 秒);测试注入固定时钟。 */
  wallNow?: () => number;
  /** 持久化后端;缺省 = 纯内存(旧行为,测试 / 离线场景)。 */
  store?: CooldownStore | null;
}

export class HealthRegistry {
  private readonly items = new Map<string, EndpointHealth>();
  private readonly wallNow: () => number;
  private readonly store: CooldownStore | null;

  constructor(opts: HealthRegistryOptions = {}) {
    this.wallNow = opts.wallNow ?? (() => Date.now() / 1000);
    this.store = opts.store ?? null;
    if (this.store !== null) {
      this.seedFromStore();
    }
  }

  /**
   * 启动读回(模拟「进程重启后冷却仍在」)。
   *
   * 逐行清洗:数字列非法 / endpointId 为空的行直接跳过 —— 一条脏数据不该
   * 挡住整个表的恢复。读回失败(库打不开 / 表损坏)只 warn,内存表按空表
   * 起步:**持久化挂了 ≠ 网关挂了**。
   */
  private seedFromStore(): void {
    let rows: ReturnType<CooldownStore["load"]>;
    try {
      rows = this.store!.load();
    } catch (err) {
      console.warn(
        "[as-one] endpoint_cooldown 读回失败(冷却不持久化,按空表起步):",
        err instanceof Error ? err.message : err,
      );
      return;
    }
    for (const row of rows) {
      if (typeof row.endpointId !== "string" || row.endpointId === "") continue;
      const cooldownUntil = Number(row.cooldownUntil);
      const fails = Number(row.fails);
      if (!Number.isFinite(cooldownUntil) || !Number.isFinite(fails)) continue;
      this.items.set(row.endpointId, {
        fails: Math.max(0, Math.trunc(fails)),
        // 过期行读回后 inCooldown 自然为 false(cooldownUntil > now 不成立),
        // 不必在这里清 —— 记录保留 fails/lastError 的诊断价值。
        cooldownUntil: Number.isFinite(cooldownUntil) ? cooldownUntil : 0,
        lastError: typeof row.lastError === "string" ? row.lastError : "",
        lastKind: typeof row.lastKind === "string" ? row.lastKind : "",
        lastStatus: Number.isFinite(Number(row.lastStatus)) ? Math.trunc(Number(row.lastStatus)) : 0,
        updatedAt: Number.isFinite(Number(row.updatedAt)) ? Number(row.updatedAt) : 0,
      });
    }
  }

  /**
   * 取(或建)**不落表**的记录 —— 只读查询不该让表无限增长。
   *
   * 返回的是**表内那条**(调用方若改了它,表就跟着变);表里没有则返回一个
   * 全新的空记录(表不变)。与 Python 版一致:调用方要落库得显式调 `put` / `note`。
   */
  get(endpointId: string): EndpointHealth {
    const rec = this.items.get(endpointId);
    return rec === undefined ? emptyHealth() : rec;
  }

  /** 表里是否**真的**有这条记录(`get` 会凭空造一条,这个方法不会)。 */
  known(endpointId: string): boolean {
    return this.items.has(endpointId);
  }

  /** 显式写入一条记录(表内替换 / 新增;非空记录变更即落库,空记录删行)。 */
  put(endpointId: string, rec: EndpointHealth): void {
    this.items.set(endpointId, rec);
    this.persist(endpointId, rec);
  }

  /** 记一次成败(成功清零并解冻;失败 +1 并进入冷却)。 */
  note(
    endpointId: string,
    opts: {
      ok: boolean;
      error?: string;
      kind?: string;
      status?: number;
      policy?: RetryPolicy | null;
      until?: number | null;
      now?: number;
      /** 失败端点的 provider —— 用于「偶发 5xx 一次性豁免」按供应商收窄。 */
      provider?: string;
    },
  ): EndpointHealth {
    const now = opts.now ?? this.wallNow();
    const base = this.items.get(endpointId) ?? emptyHealth();
    const rec = opts.ok
      ? noteSuccess(base, now)
      : noteFailure(base, {
          error: opts.error,
          kind: opts.kind,
          status: opts.status,
          now,
          hint: { until: opts.until ?? null, policy: opts.policy ?? null },
          provider: opts.provider,
        });
    this.put(endpointId, rec);
    return rec;
  }

  /** 强制解冻(凭据刷新成功后由维护循环调用)—— 直接删记录,回到「没有记录 = 可用」。 */
  clear(endpointId: string): void {
    this.items.delete(endpointId);
    this.storeRemove(endpointId);
  }

  /**
   * **批量解冻**:删掉所有满足 `pred` 的记录,返回删掉的条数。
   *
   * 用于「某个账号的凭据换新了 —— 它在**所有**真实模型上的冷却都该解除」
   * ({@link Router.thawAccount}):一把失效的 key 会在多个模型端点上各落
   * 一次冷却,只清当前这一台的话,换档到同账号的别的模型还是被挡着。
   *
   * ⚠️ 与 `clear` 同语义:**删记录 = 回到未知/可用**,不是「记一次成功」。
   * 换新凭据后若仍不灵,下一轮请求会重新落冷却 —— 不掩盖真实故障。
   */
  clearWhere(pred: (endpointId: string) => boolean): number {
    let n = 0;
    for (const key of [...this.items.keys()]) {
      let hit = false;
      try {
        hit = pred(key);
      } catch {
        hit = false;
      }
      if (!hit) continue;
      this.items.delete(key);
      this.storeRemove(key);
      n += 1;
    }
    return n;
  }

  /** 当前处于冷却中的记录(按 `endpointId` 排序,与面板契约形状一致)。 */
  cooled(now: number = this.wallNow()): EndpointHealth[] {
    return [...this.items.entries()]
      .filter(([, rec]) => inCooldown(rec, now))
      .sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))
      .map(([, rec]) => rec);
  }

  /** 健康账本快照(排障 / 面板用)。 */
  snapshot(now: number = this.wallNow()): {
    tracked: number;
    cooling: number;
    items: Record<string, EndpointHealth>;
  } {
    const items: Record<string, EndpointHealth> = {};
    let cooling = 0;
    for (const key of [...this.items.keys()].sort()) {
      const rec = this.items.get(key);
      if (rec === undefined) {
        continue;
      }
      items[key] = rec;
      if (inCooldown(rec, now)) {
        cooling += 1;
      }
    }
    return { tracked: this.items.size, cooling, items };
  }

  /**
   * 丢掉「早就冷却完了又一直没被选中」的记录,避免表无限增长。
   * @returns 丢掉的条数
   */
  purgeExpired(now: number = this.wallNow()): number {
    const stale = [...this.items.entries()]
      .filter(([, rec]) => rec.fails > 0 && !inCooldown(rec, now))
      .map(([key]) => key);
    for (const key of stale) {
      this.items.delete(key);
      this.storeRemove(key);
    }
    return stale.length;
  }

  // ---------------- 持久化(全部容错:写挂了只 warn,不影响内存态) ----------------

  /**
   * 单条落库 / 删行。
   *
   * 「空记录」判据 = **这个端点确实没有任何失败痕迹**(fails / 冷却 / 错误摘要 /
   * kind / 状态码全空)才删行 —— 它与「没有记录」在所有读路径上等价(get 缺表
   * 返回的就是空记录),留着只会让表越长越大。
   *
   * ⚠️ 判据必须**逐字段查全**:一个「失败过但此刻不冷却」的记录
   * (fails=1、cooldownUntil=0,例如瞬时故障豁免后的记账)仍然是**有记录**的
   * —— 若只看 cooldownUntil 就会把它当空行删掉,下次重启连续失败数归零、
   * 诊断信息(错误摘要)也丢了。只看「冷却截止」是错的。
   */
  private persist(endpointId: string, rec: EndpointHealth): void {
    const store = this.store;
    if (store === null) return;
    const empty =
      rec.fails <= 0 &&
      rec.cooldownUntil <= 0 &&
      rec.lastError === "" &&
      rec.lastKind === "" &&
      rec.lastStatus === 0;
    try {
      if (empty) {
        store.remove(endpointId);
      } else {
        store.save({
          endpointId,
          cooldownUntil: rec.cooldownUntil,
          fails: rec.fails,
          lastKind: rec.lastKind === "" ? null : rec.lastKind,
          lastStatus: rec.lastStatus === 0 ? null : rec.lastStatus,
          lastError: rec.lastError === "" ? null : rec.lastError,
          updatedAt: rec.updatedAt,
        });
      }
    } catch (err) {
      console.warn(
        `[as-one] endpoint_cooldown 写回失败(${endpointId};内存态不受影响):`,
        err instanceof Error ? err.message : err,
      );
    }
  }

  /** 删行的容错包装(删除失败不影响内存态)。 */
  private storeRemove(endpointId: string): void {
    const store = this.store;
    if (store === null) return;
    try {
      store.remove(endpointId);
    } catch (err) {
      console.warn(
        `[as-one] endpoint_cooldown 删行失败(${endpointId};内存态不受影响):`,
        err instanceof Error ? err.message : err,
      );
    }
  }
}
