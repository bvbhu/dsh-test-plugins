/**
 * 每日额度账本 —— 纯逻辑，不摸网络、不摸调度器、不依赖宿主。
 *
 * 用户 2026-12-12 定案：「mrouter 每日 deepseek-v4-1-flash 免费调用，北京时间零点刷新」，
 * 并明确 **SenseNova 主要是限流、不是额度限制**。
 *
 * ⚠️ 当时还记了一句「**fortytwo 的窗口他不掌握**」—— 该记录已于 **2026-12-13 失效**：
 * 用户给了 fortytwo Usage 页截图（页头明写 `Times in UTC`）与模型额度表，
 * 实测值已落成 {@link FORTYTWO_V41_FLASH_FREE}，日界确认为 **UTC 零点**。
 * 留着旧记录会让后来者以为 fortytwo 仍不可知，故在此显式更正。
 *
 * 由此确立一条贯穿性区分（这是现在请求效率低的主因）：
 *
 * | 性质 | 例子 | 正确处置 |
 * |---|---|---|
 * | **限流**（RPM/TPM） | sensenova 429、fortytwo 10 rpm / 250 rph | **等一等再打**（秒级退避），不要长冷却 |
 * | **额度**（用完了就没了） | mrouter 每日免费次数、fortytwo 每日 300 万入 / 100 万出 token | **冷到重置时刻**，再打是纯浪费 |
 *
 * 两者搞混的代价：
 * - 限流被当故障冷 10 小时 → 白丢一整天产能；
 * - 额度被当限流 → 每个退避周期白撞一次上游，且把「今天没了」误报成「暂时抖动」。
 *
 * 本模块只负责**额度**那一半：按日界计数 + 算出「下一次可用时刻」。
 * 调用方（调度层）拿 `blockedUntil` 决定要不要把这个端点排除出候选。
 */

/** 北京时间相对 UTC 的偏移（秒）。额度按**北京时间零点**刷新（用户定案）。 */
export const BEIJING_OFFSET_S = 8 * 3600;

/** 一天秒数。 */
export const DAY_S = 86400;

/**
 * 某一时刻落在**北京时区**的哪一天（`YYYY-MM-DD`）。
 *
 * 为什么不用 UTC 日界：mrouter 明确按北京时间零点刷新，用 UTC 会把刷新时刻
 * 错成北京时间 08:00 —— 每次换日都晚 8 小时恢复，或早 8 小时开始白撞。
 */
export function beijingDayKey(epochS: number): string {
  const shifted = epochS + BEIJING_OFFSET_S;
  const days = Math.floor(shifted / DAY_S);
  // 由「epoch 天数」反推 Y-M-D：不做时区库依赖，纯整数运算。
  const date = new Date(days * DAY_S * 1000);
  const y = date.getUTCFullYear();
  const m = String(date.getUTCMonth() + 1).padStart(2, "0");
  const d = String(date.getUTCDate()).padStart(2, "0");
  return `${y}-${m}-${d}`;
}

/**
 * 下一个**北京时间零点**的时刻（epoch 秒）—— 即「今天额度用完后，什么时候恢复」。
 *
 * 边界：正好站在零点上时返回**明天**零点（今天的额度此刻已经刷新过，
 * 下一次刷新必然是明天）—— 与「现在用完 → 明天再来」的直觉一致。
 */
export function nextBeijingMidnight(epochS: number): number {
  const shifted = epochS + BEIJING_OFFSET_S;
  const days = Math.floor(shifted / DAY_S);
  // 下一天的 00:00（北京）= (days + 1) 天起点 - 偏移
  return (days + 1) * DAY_S - BEIJING_OFFSET_S;
}

/** 单个 (provider, model) 的每日额度配置。 */
export interface DailyQuotaLimit {
  /** 每日允许次数；非正数 / 缺省 = 不限额（该 provider 不参与额度闸门）。 */
  daily?: number | null;
  /**
   * 重置时区偏移（秒）。缺省用北京时间（mrouter 的定案）。
   * fortytwo 实测是 **UTC 日界**（见 {@link FORTYTWO_V41_FLASH_FREE}），填 0。
   */
  offsetS?: number | null;
}

/**
 * fortytwo `deepseek/deepseek-v4.1-flash-1017:free` 的实测额度（2026-12-13 用户截图）。
 *
 * | 维度 | 上限 |
 * |---|---|
 * | Requests/min | 10 |
 * | Requests/hour | 250 |
 * | Input tokens/hour | 50 万 |
 * | Output tokens/hour | 10 万 |
 * | Input tokens/day | 300 万 |
 * | Output tokens/day | 100 万 |
 *
 * ## 为什么要把这些数写进代码
 *
 * 用户 2026-12-12 定案时记录的是「fortytwo 的窗口他不掌握」—— 那是当时的未知，
 * 现在有实测表了，**未知必须变成已知**，否则调度层只能把它当「限流」处理
 * （429 → 秒级退避 → 再撞 → 再退避），而它其实是**额度**：日 token 用完就是
 * 确定性耗尽，等几分钟不会变好，只会白撞一整天。
 *
 * ## 两条口径（本文件只吃第二条）
 *
 * - **RPM / 小时窗口**是**限流**：撞上了等一等就好（`backoff.ts` 的
 *   `retry.codes` 已含 429），**不该**进每日账本。
 * - **日 token 上限**是**额度**：用于 {@link DailyQuotaLedger}。
 *   ⚠️ 账本当前按「次数」计（`daily` 是次数上限），**不是按 token**。
 *   日 token 上限（输入 300 万 / 输出 100 万）是上游对 token 的约束，
 *   本账本无法直接表达 —— 真正耗尽时会由上游报错，届时按额度语义冷到日界。
 *   这里先把实测表落成常量，供调用方自行取用（面板展示 / 预估 / 未来按 token 记账）。
 */
export const FORTYTWO_V41_FLASH_FREE = {
  /** 提供商 id（`provider` 表主键）。 */
  provider: "fortytwo",
  /** 模型 id（与 `logical_model.members` 里的写法一致）。 */
  model: "deepseek/deepseek-v4.1-flash-1017:free",
  /** 每分钟请求数上限（**限流**，不是额度）。 */
  rpm: 10,
  /** 每小时请求数上限（**限流**）。 */
  rph: 250,
  /** 每小时输入 token 上限（**限流**）。 */
  inputTokensPerHour: 500_000,
  /** 每小时输出 token 上限（**限流**）。 */
  outputTokensPerHour: 100_000,
  /** 每日输入 token 上限（**额度**）。 */
  inputTokensPerDay: 3_000_000,
  /** 每日输出 token 上限（**额度**）。 */
  outputTokensPerDay: 1_000_000,
  /**
   * 日界时区偏移（秒）：**UTC，即 0**（用户 2026-12-13 定案「就按 utc 算（页面的时间都是 utc）」）。
   *
   * 上一版这里写 `null`（未知，按北京时间兜底），是因为额度截图本身没标时区。
   * 用户看过 Usage 页后确认**该站所有时间戳都以 UTC 显示**（页头明写
   * `Times in UTC`，`From 2026/11/13 00:00 → To 2026/12/13 12:02`），
   * 故日界按 UTC 零点 —— 与 mrouter 的北京时间零点**不同**，两者不能共用缺省。
   */
  offsetS: 0,
} as const;

/** 一个 (provider, model) 的当日计数。 */
interface DailyCounter {
  day: string;
  used: number;
}

/**
 * 每日额度账本。
 *
 * 口径：**只记「成功发出的调用」**（由调用方在请求真正发出去后记一次）。
 * 不记失败尝试 —— 额度是「上游认的计费调用」，被 429 挡回来的不算。
 *
 * 内存态，进程重启归零：这与上游的真实计数不同步，但代价可接受 ——
 * 重启后最多多发几次，随后被上游 429/额度拒绝纠正（不会超发成灾）。
 * 想持久化就由调用方在启动时 `seed()` 一次。
 */
export class DailyQuotaLedger {
  private readonly counters = new Map<string, DailyCounter>();

  private static keyOf(provider: string, model: string): string {
    return `${provider}\u0000${model}`;
  }

  private static dayOf(epochS: number, offsetS: number): string {
    if (offsetS === BEIJING_OFFSET_S) return beijingDayKey(epochS);
    const shifted = epochS + offsetS;
    const days = Math.floor(shifted / DAY_S);
    const date = new Date(days * DAY_S * 1000);
    const y = date.getUTCFullYear();
    const m = String(date.getUTCMonth() + 1).padStart(2, "0");
    const d = String(date.getUTCDate()).padStart(2, "0");
    return `${y}-${m}-${d}`;
  }

  private static resetOf(epochS: number, offsetS: number): number {
    const shifted = epochS + offsetS;
    const days = Math.floor(shifted / DAY_S);
    return (days + 1) * DAY_S - offsetS;
  }

  /** 记一次已发生的调用（同一天内累加；跨天自动归零）。 */
  record(provider: string, model: string, epochS: number, offsetS = BEIJING_OFFSET_S): void {
    const k = DailyQuotaLedger.keyOf(provider, model);
    const day = DailyQuotaLedger.dayOf(epochS, offsetS);
    const cur = this.counters.get(k);
    if (cur === undefined || cur.day !== day) {
      this.counters.set(k, { day, used: 1 });
      return;
    }
    cur.used += 1;
  }

  /** 当天已用次数（跨天读取自然为 0）。 */
  used(provider: string, model: string, epochS: number, offsetS = BEIJING_OFFSET_S): number {
    const cur = this.counters.get(DailyQuotaLedger.keyOf(provider, model));
    if (cur === undefined) return 0;
    return cur.day === DailyQuotaLedger.dayOf(epochS, offsetS) ? cur.used : 0;
  }

  /** 启动时按当天已有数据播种（持久化来源由调用方决定）。 */
  seed(provider: string, model: string, used: number, epochS: number, offsetS = BEIJING_OFFSET_S): void {
    if (used <= 0) return;
    this.counters.set(DailyQuotaLedger.keyOf(provider, model), {
      day: DailyQuotaLedger.dayOf(epochS, offsetS),
      used,
    });
  }

  /**
   * 该端点**下一次可用时刻**（epoch 秒）；`null` = 现在就能用。
   *
   * 只在「已用 >= 上限」时返回**下一个日界**，而不是「等几分钟」——
   * 额度用完是确定性事件，等多久都不会变好（用户定案「直接冷却到第二天刷新」）。
   */
  blockedUntil(
    provider: string,
    model: string,
    epochS: number,
    limit: DailyQuotaLimit | undefined,
  ): number | null {
    const cap = limit?.daily;
    if (typeof cap !== "number" || !Number.isFinite(cap) || cap <= 0) return null;
    const offsetS = typeof limit?.offsetS === "number" ? limit.offsetS : BEIJING_OFFSET_S;
    if (this.used(provider, model, epochS, offsetS) < cap) return null;
    return DailyQuotaLedger.resetOf(epochS, offsetS);
  }

  /** 测试用：清空。 */
  clear(): void {
    this.counters.clear();
  }
}
