/**
 * backoff_delay 纯函数与 RetryPolicy —— 移植自 `backoff.py`。
 * 公式/常数逐字保留;唯一差异是随机源抽象为注入的 {@link Rng}。
 */
import type {
  BackoffParams,
  RetryableErrorLike,
  Rng,
  RetryPolicyData,
  SettingsRepo,
} from "./types.js";

/**
 * 指数退避的底数(= 全局序列的倍率)。
 *
 * 🔧 2026-12-15 起由设置项 `retry.factor` 提供(用户定案「任何策略都必须在配置中
 * 体现」):本常量降级为**零配置缺省**,由 `RetryPolicy.of` 读取设置后使用 ——
 * 缺省时逐字等于本值,行为不变。
 */
export const DEFAULT_FACTOR = 2.0;

/**
 * should_retry 忽略 reset_deadline 的最小提前量(秒)。
 *
 * 🔧 2026-12-15 起由设置项 `retry.reset_deadline_min_lead_s` 提供(用户定案
 * 「任何策略都必须在配置中体现」):本常量降级为**零配置缺省**,由
 * `RetryPolicy.of` 读取设置后使用 —— 缺省时逐字等于本值,行为不变。
 */
export const RESET_DEADLINE_MIN_LEAD_S = 60.0;

/** 播种用 7 个 retry 设置键(顺序即播种顺序)。
 *
 * ⚠️ 429 三项**不在**这里 —— 它们由 `rateLimitBackoffParams()` 各自按需播种
 * (零配置时读到的就是下面的常量缺省),不进这 7 键老清单,避免动到
 * `core/config/types.test.ts` 锁死的「7 键」契约。 */
export const RETRY_KEYS: readonly string[] = [
  "retry.base_backoff_s",
  "retry.max_backoff_s",
  "retry.jitter_ratio",
  "retry.codes",
  "retry.logical_max",
  "retry.real_max",
  "retry.logical_cooldown",
];

/**
 * 缺省值(与上游 RETRY_DEFAULTS 逐字一致;== `core/config/types.ts` 的 7 键)。
 *
 * 429 三项的**缺省值**另见 `RATE_LIMIT_BACKOFF_*` 常量:它们是相对新键
 * `retry.rate_limit_{floor,base,cap}_s`,不属这 7 键,`retrySetting()` 仍可通过
 * 下面 `RETRY_DEFAULTS` 的扩展项读取(播种列表 RETRY_KEYS 不含它们)。
 */
export const RETRY_DEFAULTS: Record<string, number | string> = {
  "retry.base_backoff_s": 1.0,
  "retry.max_backoff_s": 15.0,
  "retry.jitter_ratio": 0.2,
  "retry.codes": "timeout,connection,429,500,502,503,504",
  "retry.logical_max": 1,
  "retry.real_max": 10,
  "retry.logical_cooldown": 15,
  // 429 专用等待参数(2026-12-15 用户定案「所有重试策略可见化」,默认值 == 旧常量)。
  "retry.rate_limit_floor_s": 40,
  "retry.rate_limit_base_s": 50,
  "retry.rate_limit_cap_s": 600,
  "retry.rate_limit_factor": 2,
  // 全局序列倍率与 reset_deadline 提前量(2026-12-15 策略可配置化审计,同款做法:
  // 进 RETRY_DEFAULTS供 retrySetting() 读,**不进 RETRY_KEYS** —— 后者被
  // core/config/types.test.ts 锁死 7 键,加键会红;面板播种走 SETTING_FIELDS,
  // 与 RETRY_KEYS 无关,不受影响)。
  "retry.factor": 2,
  "retry.reset_deadline_min_lead_s": 60,
};

/** 缺省可重试码(与 DEFAULT_CODES 逐字一致)。 */
export const DEFAULT_CODES =
  "timeout,connection,429,500,502,503,504";

// ---------------------------------------------------------------------------
// backoff_delay
// ---------------------------------------------------------------------------

/**
 * 指数退避的延迟秒数。
 *
 * ```
 * n   = max(1, int(attempt))
 * raw = min(cap_s, base_s * factor ** (n - 1))
 * jitter_ratio <= 0 → raw(确定性)
 * jitter_ratio >  1 → 1.0(夹紧)
 * 否则              → uniform(raw * (1 - ratio), raw)   # 抖动只向下
 * ```
 */
export function backoffDelay(params: BackoffParams): number {
  const factor = params.factor ?? DEFAULT_FACTOR;
  const n = Math.max(1, Math.trunc(params.attempt));
  const raw = Math.min(params.capS, params.baseS * Math.pow(factor, n - 1));
  const ratio = params.jitterRatio;
  if (ratio <= 0) return raw;
  const r = ratio > 1 ? 1 : ratio;
  const rng: Rng = params.rng ?? MathRng;
  return rng.uniform(raw * (1 - r), raw);
}

// ---------------------------------------------------------------------------
// RateLimit(429) 专用退避(2026-12-15,docs/cooldown-persistence-task.md §2.7)
// ---------------------------------------------------------------------------

/**
 * RateLimit(429) 退避的**地板**(秒)—— 实测 p50 39.7s(2026-12-15,qiniu 当日
 * 745 个 429 样本:429 → 下一次成功的间隔 p50 39.7s / p90 64.8s / max 8355s;
 * <5s 恢复仅 1%、<30s 占 34%;「429 后同模型 120s 内重试:成功 137 / 连续
 * 失败 555」)。等不够这个地板就重试,大概率是白撞一轮上游 —— 所以无论
 * jitter 怎么向下抖,都不许把 429 的等待抖穿它。
 */
export const RATE_LIMIT_BACKOFF_FLOOR_S = 40;

/**
 * RateLimit(429) 退避的底数(秒):50 × 2^(n-1),jitter(0.2 缺省,只向下)
 * ⇒ 首延迟 ∈ [40,50],踩在 p50 39.7s 之后。刻意**不取** 30 一类的小底数:
 * 首延迟若低于 p50,一半以上的重试仍然落在恢复窗口内,正是本次要修的白撞。
 */
export const RATE_LIMIT_BACKOFF_BASE_S = 50;

/** RateLimit(429) 退避的指数因子(与全局序列一致)。 */
export const RATE_LIMIT_BACKOFF_FACTOR = 2;

/**
 * RateLimit(429) 退避的上限(秒)。刻意**不复用** `retry.max_backoff_s`
 * (用户库现值 24s < 地板 40s —— 拿它当上限等于宣布 429 永远等不到 p50)。
 * 600s(10 分钟)是对实测 max 8355s 的截断:更长的等待没有请求预算背书,
 * 把错误交回客户端更诚实。
 */
export const RATE_LIMIT_BACKOFF_CAP_S = 600;

/**
 * 429 等待参数(2026-12-15 用户定案「所有重试策略可见化,避免黑盒」):
 * 零配置时逐字等于上面的三个常量 —— 有设置则用设置值。
 * 每一项都由 `retrySetting()` 走「缺失播种 / 坏值写回缺省」的同一条链。
 */
export interface RateLimitBackoffParams {
  floorS: number;
  baseS: number;
  capS: number;
  factor: number;
}

/** 读 429 四项设置 → 退避参数(零配置 == 原常量,行为逐字不变)。 */
export function rateLimitBackoffParams(repo: SettingsRepo): RateLimitBackoffParams {
  return {
    floorS: retrySetting(repo, "retry.rate_limit_floor_s"),
    baseS: retrySetting(repo, "retry.rate_limit_base_s"),
    capS: retrySetting(repo, "retry.rate_limit_cap_s"),
    factor: retrySetting(repo, "retry.rate_limit_factor"),
  };
}

/**
 * RateLimit(429) 的专用退避秒数 —— 公式与 {@link backoffDelay} 相同
 * (含「抖动只向下」),但底数/上限是 429 专用,且**用地板兜底**:任何
 * jitter_ratio 配置都不许把延迟抖进白撞区(< p50)。
 *
 * 序列(jitter_ratio=0.2 缺省):40~50 → 80~100 → 160~200 → … → 600 封顶。
 * 与 5xx/timeout 的全局序列**不混用**:5xx 的恢复是秒级(上游自愈,1.5s
 * 起步合理),429 的恢复窗口是分钟级(限流/额度窗口),同一组参数必然顾此失彼。
 *
 * ⚠️ 零配置逐字等于三常量:传 `params` 覆盖时用自定义值(设置化入口见
 * {@link rateLimitBackoffParams});不传时仍走常量,老调用方/单测的
 * 「默认序列」断言逐字不变。
 */
export function rateLimitBackoffDelay(
  attempt: number,
  jitterRatio: number,
  rng?: Rng,
  params?: RateLimitBackoffParams,
): number {
  const floorS = params?.floorS ?? RATE_LIMIT_BACKOFF_FLOOR_S;
  const baseS = params?.baseS ?? RATE_LIMIT_BACKOFF_BASE_S;
  const capS = params?.capS ?? RATE_LIMIT_BACKOFF_CAP_S;
  const factor = params?.factor ?? RATE_LIMIT_BACKOFF_FACTOR;
  const raw = backoffDelay({
    attempt,
    baseS,
    factor,
    capS,
    jitterRatio,
    ...(rng === undefined ? {} : { rng }),
  });
  // 地板兜底:抖动只许在 [floor, raw] 里取值,不许把 429 的等待抖回 1.5s
  // 时代的白撞区(用户把 jitter_ratio 调大也不行)。
  return Math.max(floorS, raw);
}

// ---------------------------------------------------------------------------
// 设置读取(带播种/纠错,行为对齐 retry_setting / retry_codes)
// ---------------------------------------------------------------------------

function coerceNumber(raw: string | null, key: string): number | null {
  if (raw === null || raw === undefined || raw === "") return null;
  const value = Number(raw);
  if (Number.isNaN(value) || value < 0) return null;
  // 默认值是整数的键(logical_max/real_max/logical_cooldown)按整数归一整。
  const def = RETRY_DEFAULTS[key];
  return Number.isInteger(def) ? Math.trunc(value) : value;
}

/**
 * 读单个 retry 数值设置:缺失 → 播种缺省并重读;坏值 → 写回缺省并重读;
 * 仍无效 → 内存缺省。`retry.codes` 走 {@link retryCodes}。
 */
export function retrySetting(repo: SettingsRepo, key: string): number {
  if (!(key in RETRY_DEFAULTS)) {
    throw new Error(`unknown retry setting: ${key}`);
  }
  if (key === "retry.codes") {
    throw new Error("use retryCodes() for retry.codes");
  }
  let raw = repo.getSetting(key);
  if (raw === null || raw === undefined) {
    repo.setSetting(key, String(RETRY_DEFAULTS[key]));
    raw = repo.getSetting(key);
  }
  const coerced = coerceNumber(raw, key);
  if (coerced === null) {
    repo.setSetting(key, String(RETRY_DEFAULTS[key]));
    raw = repo.getSetting(key);
  }
  return coerceNumber(raw, key) ?? Number(RETRY_DEFAULTS[key]);
}

/** 读 retry.codes → 小写去空格集合;缺失/空集 → 播种缺省并重读。 */
export function retryCodes(repo: SettingsRepo): ReadonlySet<string> {
  let raw = repo.getSetting("retry.codes");
  if (raw === null || raw === undefined) {
    repo.setSetting("retry.codes", String(RETRY_DEFAULTS["retry.codes"]));
    raw = repo.getSetting("retry.codes");
  }
  let parts = splitCodes(raw);
  if (parts.size === 0) {
    repo.setSetting("retry.codes", String(RETRY_DEFAULTS["retry.codes"]));
    raw = repo.getSetting("retry.codes");
    parts = splitCodes(raw);
  }
  return parts;
}

function splitCodes(raw: string | null): Set<string> {
  return new Set(
    String(raw ?? "")
      .split(",")
      .map((part) => part.trim().toLowerCase())
      .filter((part) => part.length > 0),
  );
}

/** 幂等播种 7 个 retry 键(缺失才写,绝不覆盖用户值)。 */
export function seedRetrySettings(repo: SettingsRepo): void {
  for (const key of RETRY_KEYS) {
    const raw = repo.getSetting(key);
    if (raw === null || raw === undefined) {
      try {
        repo.setSetting(key, String(RETRY_DEFAULTS[key]));
      } catch {
        // 播种失败仅告警,不影响调度器启动
      }
    }
  }
}

// ---------------------------------------------------------------------------
// RetryPolicy
// ---------------------------------------------------------------------------

/**
 * 错误是不是限流:kind 为 rate_limit,或状态码恰为 429(kind 缺失时的兜底)。
 *
 * ⚠️ 网关的 `UpstreamError` 只有 `httpStatus`(camel)属性,`shouldRetry` 读的是
 * snake 口径(`http_status`/`status_code`)—— 所以对网关错误**只有 kind 判据**
 * 真正生效;状态码兜底留给裸对象调用方(测试 / 未来接线),两边都保留。
 */
function isRateLimitFailure(exc: RetryableErrorLike): boolean {
  let kind = "";
  if (typeof exc.kind === "string") {
    kind = exc.kind;
  } else if (exc.kind && typeof exc.kind === "object") {
    kind = exc.kind.value ?? exc.kind.name ?? "";
  }
  if (kind.toLowerCase() === "rate_limit") return true;
  const status = exc.http_status ?? exc.status_code;
  return Number(status) === 429;
}

/** 不可变重试策略(对齐 RetryPolicy frozen dataclass)。 */
export class RetryPolicy {
  readonly maxAttempts: number;
  readonly cooldownFloorS: number;
  readonly baseS: number;
  readonly factor: number;
  readonly capS: number;
  readonly jitterRatio: number;
  readonly codes: ReadonlySet<string>;
  /** 429 等待参数(可见配置;缺省 == 三常量,零配置行为不变)。 */
  readonly rateLimit: RateLimitBackoffParams;
  /**
   * `reset_deadline` 的最小提前量(秒,设置项 `retry.reset_deadline_min_lead_s`)。
   *
   * 语义:上游明说「到 T 之前别来」时,若 T 离现在还超过这个提前量,本次**不重试**
   * (等不到就白撞)。缺省 = {@link RESET_DEADLINE_MIN_LEAD_S}(60s)——
   * 零配置逐字不变。
   */
  readonly resetDeadlineMinLeadS: number;

  constructor(
    data: RetryPolicyData,
    rateLimit?: RateLimitBackoffParams,
    resetDeadlineMinLeadS: number = RESET_DEADLINE_MIN_LEAD_S,
  ) {
    this.maxAttempts = data.maxAttempts;
    this.cooldownFloorS = data.cooldownFloorS;
    this.baseS = data.baseS;
    this.factor = data.factor;
    this.capS = data.capS;
    this.jitterRatio = data.jitterRatio;
    this.codes = data.codes;
    this.rateLimit = rateLimit ?? {
      floorS: RATE_LIMIT_BACKOFF_FLOOR_S,
      baseS: RATE_LIMIT_BACKOFF_BASE_S,
      capS: RATE_LIMIT_BACKOFF_CAP_S,
      factor: RATE_LIMIT_BACKOFF_FACTOR,
    };
    this.resetDeadlineMinLeadS = resetDeadlineMinLeadS;
  }

  /** 从设置构建:abstract → retry.logical_max(1),否则 retry.real_max(10)。 */
  static of(repo: SettingsRepo, opts: { abstract: boolean }): RetryPolicy {
    return new RetryPolicy(
      {
        maxAttempts: opts.abstract
          ? retrySetting(repo, "retry.logical_max")
          : retrySetting(repo, "retry.real_max"),
        cooldownFloorS: retrySetting(repo, "retry.logical_cooldown") * 60.0,
        baseS: retrySetting(repo, "retry.base_backoff_s"),
        // 🔧 退避倍率现由设置项 `retry.factor` 提供(用户定案「任何策略都必须在
        // 配置中体现」);缺省 == DEFAULT_FACTOR(2.0),零配置行为逐字不变。
        factor: retrySetting(repo, "retry.factor"),
        capS: retrySetting(repo, "retry.max_backoff_s"),
        jitterRatio: retrySetting(repo, "retry.jitter_ratio"),
        codes: retryCodes(repo),
      },
      rateLimitBackoffParams(repo),
      // 🔧 reset_deadline 提前量同理(设置项 `retry.reset_deadline_min_lead_s`)。
      retrySetting(repo, "retry.reset_deadline_min_lead_s"),
    );
  }

  /**
   * 三分支判定:
   * 1. reset_deadline > now + 提前量(设置项 `retry.reset_deadline_min_lead_s`,
   *    缺省 60s)→ False(上游即将复位,不重试);
   * 2. retryable 显式 false → False;retryable 真值 → True;
   * 3. 否则 kind(http 名/枚举)与 http_status/status_code 与 codes 求交。
   *
   * 🔁 限流(429)**由 `retry.codes` 白名单决定**(2026-12-15 用户定案):
   * 「填了 429 才重试 429」——任何策略都必须可在配置中,恒真短路会让
   * 用户把 429 从白名单删掉也不生效。默认 `DEFAULT_CODES` 含 429 ⇒
   * **零配置下 429 仍可重试,行为逐字不变**;只有用户显式删掉 429 才关掉。
   * 429 仍有**专用退避**(见 `rateLimitDelayFor`)——「重试」与「等多久」是两件事。
   *
   * ⚠️ 码表层之上还有一层**规则终审**:供应商规则命中且显式给了 `retry` 时,
   * 以规则为准(见 `src/gateway-upstream-errors.ts` 的 `ruleRetry` 分支),
   * 本方法不感知规则,只负责码表这一档。
   */
  shouldRetry(exc: RetryableErrorLike, now?: number): boolean {
    const t = now ?? Date.now() / 1000;
    if (
      typeof exc.reset_deadline === "number" &&
      exc.reset_deadline > t + this.resetDeadlineMinLeadS
    ) {
      return false;
    }
    if (exc.retryable !== undefined && exc.retryable !== null && !exc.retryable) {
      return false;
    }
    // 2026-12-15 用户定案:429 的可重试与否由码表决定 —— 「填了 429 才重试 429」。
    // ⚠️ 网关错误只有 kind=rate_limit(UpstreamError.httpStatus 是 camel 口径,
    // 本方法读 snake,见 isRateLimitFailure 注释),所以这里同时认 "429" 与
    // "rate_limit" 两种写法:DEFAULT_CODES 含 "429" ⇒ 零配置仍重试;用户把
    // 429 从码表删掉 ⇒ 不再重试。规则层终审另算(ruleRetry 分支),这里只管码表。
    if (isRateLimitFailure(exc)) {
      return this.codes.has("429") || this.codes.has("rate_limit");
    }
    if (exc.retryable) {
      return true;
    }
    const lowered = this.codes;
    let kind = "";
    if (typeof exc.kind === "string") {
      kind = exc.kind;
    } else if (exc.kind && typeof exc.kind === "object") {
      kind = exc.kind.value ?? exc.kind.name ?? "";
    }
    if (kind && lowered.has(kind.toLowerCase())) return true;
    const status = exc.http_status ?? exc.status_code;
    if (status !== undefined && status !== null) {
      if (lowered.has(String(status))) return true;
    }
    return false;
  }

  /** 该尝试次数的退避秒数(无 rng → 系统随机源,抖动向下)。 */
  delayFor(attempt: number): number {
    return backoffDelay({
      attempt,
      baseS: this.baseS,
      factor: this.factor,
      capS: this.capS,
      jitterRatio: this.jitterRatio,
    });
  }

  /**
   * RateLimit(429) 的专用退避秒数(依据见 {@link rateLimitBackoffDelay})。
   * 网关只对**直连路径的 429** 用它;5xx/timeout 仍走 {@link delayFor} ——
   * 两族退避刻意不混:5xx 的恢复是秒级(上游自愈),429 的恢复窗口是分钟级
   * (限流/额度窗口),同一组参数必然顾此失彼。
   */
  rateLimitDelayFor(attempt: number): number {
    return rateLimitBackoffDelay(attempt, this.jitterRatio, undefined, this.rateLimit);
  }
}

// ---------------------------------------------------------------------------
// 随机源
// ---------------------------------------------------------------------------

/** 兜底随机源:Math.random(近似 uniform;仅缺省路径使用)。 */
export const MathRng: Rng = {
  random: () => Math.random(),
  uniform: (min, max) => min + (max - min) * Math.random(),
  shuffle: (arr) => {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(Math.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j]!;
      arr[j] = tmp!;
    }
  },
};

/**
 * 确定性 PRNG(mulberry32,32 位种子)。不是 Python random.Random 的 MT 复刻 ——
 * 测试注入它只求「同种子同序列」可复现,不追求与 CPython 同值。
 */
export class SeededRng implements Rng {
  private state: number;

  constructor(seed: number = 0x2f6e2b1) {
    this.state = seed >>> 0;
  }

  random(): number {
    let t = (this.state = (this.state + 0x6d2b79f5) >>> 0);
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  }

  uniform(min: number, max: number): number {
    return min + (max - min) * this.random();
  }

  shuffle<T>(arr: T[]): void {
    for (let i = arr.length - 1; i > 0; i--) {
      const j = Math.floor(this.random() * (i + 1));
      const tmp = arr[i];
      arr[i] = arr[j]!;
      arr[j] = tmp!;
    }
  }
}
