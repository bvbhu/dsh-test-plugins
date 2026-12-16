/**
 * SenseNova 配额与限流口径 —— 从 sensenova.ts 拆出(重构第九刀)。
 *
 * 职责:把上游 429 报文归类(账号级 vs 池级)、把 usage 折算成可计费 token、
 * 解析 pool-usage 的额度池窗口、读 JWT 到期时间。这一层**纯函数**,不碰网络。
 *
 * 零跨组依赖 —— auth / pool / adapter 都可以安全引用它。
 */

/** 默认 API 地址(已含 /v1)。 */
export const DEFAULT_BASE_URL = "https://token.sensenova.cn/v1";
/** 控制台(platform)基础地址 —— 积分池等控制台接口都挂在它下面。 */
export const PLATFORM_BASE = "https://platform.sensenova.cn";
/** 积分池用量接口(控制台 JWT Bearer;约 3 小时过期的 access token)。 */
export const POOL_USAGE_URL = `${PLATFORM_BASE}/lite/console/v1/tokenplan/pool-usage`;
// ---------------------------------------------------------------------------
// 429 归因
// ---------------------------------------------------------------------------

/**
 * 账号级**限流**(code=8,`resource pool [instance] tpm|rpm exhausted`)。
 *
 * ⚠️ 与下面的 {@link ATTR_ENTITLEMENT} 同为 code=8/`quota_exceeded_error`,
 * 但语义完全不同 —— 必须**先判额度耗尽**再判限流(见 classify_rate_limit)。
 */
export const ATTR_RPM = "rpm_exhausted";
/**
 * 账号**额度耗尽**(code=8,`token plan entitlement exhausted`)。
 *
 * 用户 2026-12-12 定案:**只认这个字符串**,其它 message 一律不算额度耗尽。
 *
 * 与限流的区别(处置完全不同):
 * - 限流(tpm/rpm)= 窗口滑走就恢复 → 同号有界硬等是对的;
 * - 额度耗尽 = 等多久都不会变好 → **必须轮换账号**,硬等只是浪费。
 */
export const ATTR_ENTITLEMENT = "entitlement_exhausted";
/** 池级限流（code=429003） */
export const ATTR_SHARED = "shared_or_transient";
/** 未知归因 */
export const ATTR_UNKNOWN = "unknown";
/** 池饱和 */
export const POOL_SATURATED = "pool_saturated";
/** 池耗尽 */
export const POOL_EXHAUSTED = "pool_exhausted";
/** 共享码正则 */
export const CODE_SHARED_RE = /429003|tpm\/rpm\s+limit/i;
/**
 * 额度耗尽正则 —— **只认 `token plan entitlement exhausted`**(用户 2026-12-12 定案)。
 *
 * 刻意不写成宽松的 `/entitlement/i`:上游别处也可能出现 entitlement 字样,
 * 而这条判据决定「是否放弃当前账号」,误判会把健康账号踢出轮换。
 */
export const CODE_ENTITLEMENT_RE = /token\s+plan\s+entitlement\s+exhausted/i;
/** 账号级码正则 */
export const CODE_RPM_RE = /code["\s:=]+8\b|rpm\s+exhausted/i;
/**
 * 429 报文 → 归因类别。
 *
 * ⚠️ **判定顺序**(三条都踩过坑,别调换):
 * 1. 额度耗尽 `token plan entitlement exhausted` —— 最具体,先判;
 * 2. 池级共享码 `429003` —— 报文里同时出现 `tpm/rpm limit` 与数字码,
 *    顺序反了会把「池满」误判成「这个号没额度」;
 * 3. 账号级限流 `code=8` / `rpm exhausted` —— 最宽,最后判。
 *
 * 把 1 放最前是因为 1 与 3 同为 code=8 + `quota_exceeded_error`,
 * 只有 message 能区分;而两者的处置相反(轮换账号 vs 同号硬等)。
 */
export function classify_rate_limit(body: string): string {
  const text = body || "";
  if (CODE_ENTITLEMENT_RE.test(text)) {
    return ATTR_ENTITLEMENT;
  }
  if (CODE_SHARED_RE.test(text)) {
    return ATTR_SHARED;
  }
  if (CODE_RPM_RE.test(text)) {
    return ATTR_RPM;
  }
  return ATTR_UNKNOWN;
}
// ---------------------------------------------------------------------------
// 可计费 token
// ---------------------------------------------------------------------------

/**
 * 上游 usage → 可计费 token（**命中 prompt cache 的 input 不计**）。
 */
export function billable_tokens(usage: unknown): number {
  if (!usage || typeof usage !== "object") {
    return 0;
  }
  const u = usage as Record<string, unknown>;
  const prompt = Number(u["prompt_tokens"] ?? 0);
  const details = u["prompt_tokens_details"] as Record<string, unknown> | undefined;
  const cached =
    details && typeof details === "object"
      ? Number(details["cached_tokens"] ?? 0)
      : 0;
  const completion = Number(u["completion_tokens"] ?? 0);
  return Math.max(0, prompt - cached) + completion;
}
/**
 * 归一 sensenova 用户名：`sensenova-xxx` → `xxx`。
 */
export function sensenova_username(name: string): string {
  return name.replace(/^sensenova-/, "");
}
// ---------------------------------------------------------------------------
// 模型 → 生效额度池(Flash-Lite 专属池)
// ---------------------------------------------------------------------------

/**
 * Flash-Lite 系列模型 id 的判据 —— **大小写不敏感 + 容忍分隔符变体**。
 *
 * 用户 2026-12-16 定案:「调整 sensenova 渠道,Flash Lite(正则匹配模型 id 中的
 * flash lite)系列模型不受显示的通用积分额度影响(通用积分额度为 0 时不拦截
 * Flash Lite 模型调用)」。上游把额度拆成两个池:
 * - 「通用积分池」(`pool_type === "default"`):所有 Free 模型共用;
 * - 「Flash-Lite专属积分池」(`pool_type === "dedicated"`):只有 Flash-Lite 能花。
 * 所以通用池见底 **≠** Flash-Lite 跑不了 —— 拿通用池的余量去拦 Flash-Lite 调用
 * 会误拦(实测专属池满额 120,000 却一个请求都发不出去)。
 *
 * 匹配的是 **id 里的这一段**(`test`,不是等值),所以 `6.8-flash-lite`、
 * `sensenova-6.8-flash-lite`、`nov-6.8-flash_lite` 都命中;`flashlite` 也命中
 * (`*` 允许零分隔符)。刻意不会误伤 `flashlight`:`flash` 后必须紧跟 `lite`。
 */
export const FLASH_LITE_MODEL_RE = /flash[\s_-]*lite/i;

/** 模型 id 是否属于 Flash-Lite 系列(空/未知 → false,按普通模型处理)。 */
export function isFlashLiteModel(model: string | null | undefined): boolean {
  return typeof model === "string" && FLASH_LITE_MODEL_RE.test(model);
}

/** 挑生效额度池所需的最小池形状(`parse_pool_usage` 与面板快照都能映射到)。 */
export interface SensenovaModelPoolLike {
  /** 机器池类型:`default`(通用)/ `dedicated`(专属)。 */
  pool_type: string | null | undefined;
  /** 人话池名(如「Flash-Lite专属积分池」)—— 用来认出专属池归属哪个模型系列。 */
  pool_name: string | null | undefined;
}

/**
 * 这个模型该看**哪一个池**的余量(纯函数)。
 *
 * - Flash-Lite 系列 → `dedicated` 专属池。一个账号可能挂多个专属池,所以先找
 *   池名里也带 flash lite 的那个,找不到再退回第一个 dedicated。
 *   **一个 dedicated 都没有 → `null`(未知,由调用方 fail-open 放行)**:上游没给
 *   专属池数据时不能拿通用池的数字冒充,否则正好复现用户要解掉的误拦。
 * - 其它模型 → `pool_type === "default"` 的通用池。这里**严格**只认 `default`
 *   (不写成「非 dedicated」),与本次改动前的判定口径逐字一致:parsed 会把缺失的
 *   `pool_type` 回落成池名,那种行以前不算通用池,现在也不变。
 */
export function modelPoolOf<T extends SensenovaModelPoolLike>(
  pools: readonly T[] | null | undefined,
  model: string | null | undefined,
): T | null {
  if (!pools || pools.length === 0) return null;
  if (!isFlashLiteModel(model)) {
    for (const p of pools) {
      if (p && p.pool_type === "default") return p;
    }
    return null;
  }
  const dedicated = pools.filter((p) => p && p.pool_type === "dedicated");
  if (dedicated.length === 0) return null;
  for (const p of dedicated) {
    if (isFlashLiteModel(p.pool_name ?? "")) return p;
  }
  return dedicated[0]!;
}

/** 判「还有余量」所需的最小窗口形状(面板快照与 `parse_pool_usage` 的窗口都能映射)。 */
export interface SensenovaPoolWindowsLike {
  w5_remaining: number | null;
  w7_remaining: number | null;
}

/**
 * 池的两个窗口余量 → 三态可用性:`true` 有余量 / `false` 明确没了 / `null` 未知。
 *
 * 判据与调度侧 `schedule_expiry_of` 一致:两个窗口是「与」关系,**任一窗口见底**
 * 就跑不动,所以取 `min(5h余, 周余) > 0`。
 *
 * ⚠️ `null` 绝不能当成 `false`:上游没给该窗口 / 探针没采到都是「未知」。
 * 脏值(NaN/Infinity)同样当「没数据」—— `NaN > 0` 是 false,直接靠它判定会把
 * 「读不到」误判成「没额度」。
 */
export function poolWindowsAvailable(pool: SensenovaPoolWindowsLike | null | undefined): boolean | null {
  if (!pool) return null;
  const num = (v: unknown): number | null =>
    typeof v === "number" && Number.isFinite(v) ? v : null;
  const w5 = num(pool.w5_remaining);
  const w7 = num(pool.w7_remaining);
  if (w5 === null && w7 === null) return null;
  const minRem = w5 !== null && w7 !== null ? Math.min(w5, w7) : (w5 ?? w7)!;
  return minRem > 0;
}
// ---------------------------------------------------------------------------
// 控制台积分池(pool-usage)解析
// ---------------------------------------------------------------------------

/** 单个窗口(5h / 7d)的用量;上游没给该窗口时整体为 null。 */
export interface SensenovaPoolWindow {
  limit: number | null;
  used: number | null;
  remaining: number | null;
  /** 重置时刻(epoch 秒;窗口重置≠过期)。 */
  reset_at: number | null;
}
/** 单个池解析结果(窗口字段可空,「没有数据 ≠ 0」)。 */
export interface SensenovaQuotaPoolParsed {
  /** 机器值(default / dedicated),不是人话名。 */
  pool_type: string | null;
  /** 人话池名(如「通用积分池」);上游缺省回落 pool_type / "(未命名)"。 */
  pool_name: string | null;
  /** 活动固定积分;null = 上游没给,0 = 明确没有(两者不混淆)。 */
  grant_balance: number | null;
  grant_expiry: number | null;
  grant_expiring_balance: number | null;
  w5: SensenovaPoolWindow | null;
  w7: SensenovaPoolWindow | null;
}
/** pool-usage 报文解析结果。 */
export interface SensenovaPoolUsageParsed {
  plan_name: string | null;
  plan_type: string | null;
  pools: SensenovaQuotaPoolParsed[];
  /** 已知发放合计(round);没有已知发放 → null。**只算通用池**。 */
  grant_total: number | null;
  /** 是否至少有一个**通用池**明确给了发放数字(区分「没给」与「为 0」)。 */
  grant_known: boolean;
  /**
   * 总余量 = round((grant_total || 0) + 周窗口余量);都未知 → null。
   *
   * ⚠️ **只统计通用池(default)**,不含专属池(dedicated)。
   * 专属池一般绑定了模型白名单(如「Flash-Lite积分池」只能跑 Flash-Lite),
   * 把它加进来会让这个数字既不等于「能随便用多少」,也不等于任何单池余额
   * —— 用户 2026-11-07 明确要求「不要把通用积分池和专属积分池合并,
   * 因为后者有模型限制,可以只显示前者」。专属池的余额仍在 `pools` 里逐条可见。
   */
  remaining: number | null;
  /** 周窗口上限(>0 才有意义);未知 → null。**只算通用池**。 */
  limit: number | null;
  /**
   * 专属池的已知发放合计;没有专属池或都没给数 → null。
   * 仅用于「按池展示」,绝不并入 `remaining`(见上)。
   */
  dedicated_grant_total: number | null;
  /** 是否至少有一个专属池明确给了发放数字。 */
  dedicated_grant_known: boolean;
}
/** 数字或数字字符串 → number;空/非数字 → null。 */
export function numOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}
/** 任意数值 → epoch 秒;0 / 未知 → null;毫秒(>=1e11)折成秒。 */
export function toEpochSeconds(value: unknown): number | null {
  const n = numOrNull(value);
  if (n === null) return null;
  if (n === 0) return null;
  return n >= 1e11 ? Math.round(n / 1000) : n;
}
export function intRound(value: number | null): number | null {
  return value === null ? null : Math.round(value);
}
export function windowOf(raw: unknown): SensenovaPoolWindow | null {
  if (!raw || typeof raw !== "object") return null;
  const w = raw as Record<string, unknown>;
  const limit = numOrNull(w["limit"]);
  const used = numOrNull(w["used"] ?? w["used_tokens"]);
  const givenRemain = numOrNull(w["remaining"] ?? w["remain"]);
  // 上游只给 limit/used 时按「max(0, limit - used)」补余量(collector 同款兜底)。
  const remaining =
    givenRemain !== null ? givenRemain : limit !== null && used !== null ? Math.max(0, limit - used) : null;
  return {
    limit,
    used,
    remaining,
    reset_at: toEpochSeconds(w["reset_at"]),
  };
}
/**
 * 解析积分池报文(纯函数,可测)。
 *
 * `data.pools` 可能是数组或 dict(取 values);每池读 grant_balance /
 * nearest_grant_expiry / nearest_grant_expiring_balance 与 window_5h /
 * window_7d 两个窗口;总余量只取 7d 窗口(5h 是周额度内部短时限流,
 * 相加会高估近一倍),无 7d 时退 5h,再退池级 week_balance/week_limit。
 */
export function parse_pool_usage(data: unknown): SensenovaPoolUsageParsed {
  const root =
    data && typeof data === "object" ? (data as Record<string, unknown>) : {};
  const planRaw =
    root["plan"] && typeof root["plan"] === "object"
      ? (root["plan"] as Record<string, unknown>)
      : {};
  const poolsRaw = root["pools"];
  const poolList: unknown[] = Array.isArray(poolsRaw)
    ? poolsRaw
    : poolsRaw && typeof poolsRaw === "object"
      ? Object.values(poolsRaw as Record<string, unknown>)
      : [];

  const pools: SensenovaQuotaPoolParsed[] = [];
  // 通用池(default)的累计量 —— 进 `remaining` / `limit`。
  let grantKnown = false;
  let grantSum = 0;
  let weekLimit = 0;
  let weekRemaining = 0;
  let weekFound = false;
  // 专属池(dedicated)的累计量 —— 只做展示,绝不并入 remaining。
  let dedicatedKnown = false;
  let dedicatedSum = 0;

  for (const item of poolList) {
    if (!item || typeof item !== "object") continue;
    const pool = item as Record<string, unknown>;
    const typeRaw =
      typeof pool["pool_type"] === "string" ? pool["pool_type"].trim() : "";
    const nameRaw =
      typeof pool["name"] === "string" && pool["name"].trim() !== ""
        ? pool["name"].trim()
        : typeRaw !== ""
          ? typeRaw
          : "(未命名)";

    // 专属池(有模型白名单)单独累计,不参与总余量。
    const isDedicated = typeRaw === "dedicated";

    const grant = intRound(numOrNull(pool["grant_balance"]));
    if (grant !== null) {
      if (isDedicated) {
        dedicatedKnown = true;
        dedicatedSum += grant;
      } else {
        grantKnown = true;
        grantSum += grant;
      }
    }
    const w5 = windowOf(pool["window_5h"]);
    const w7 = windowOf(pool["window_7d"]);
    // 周窗口:7d 优先,5h 兜底,再退池级 week_* 字段(collector 同款)。
    // 专属池的周窗口同样不进总余量(它的额度花不出去在通用模型上)。
    const week = w7 ?? w5;
    if (isDedicated) {
      // 专属池只记 pools[],累计量不动。
    } else if (week) {
      if (week.limit !== null) weekLimit += week.limit;
      if (week.remaining !== null) {
        weekRemaining += week.remaining;
        weekFound = true;
      }
    } else {
      const fallbackLimit = numOrNull(pool["week_limit"]);
      const fallbackRemain = numOrNull(pool["week_balance"] ?? pool["week_remaining"]);
      if (fallbackLimit !== null) weekLimit += fallbackLimit;
      if (fallbackRemain !== null) {
        weekRemaining += fallbackRemain;
        weekFound = true;
      }
    }

    pools.push({
      pool_type: typeRaw !== "" ? typeRaw : nameRaw,
      pool_name: nameRaw,
      grant_balance: grant,
      grant_expiry: toEpochSeconds(pool["nearest_grant_expiry"]),
      // 在途发放**不取整**(collector 同款):round(0.53)=1 会凭空造数字。
      grant_expiring_balance: numOrNull(pool["nearest_grant_expiring_balance"]),
      w5,
      w7,
    });
  }

  // grantTotal / remaining / limit 只来自通用池 —— 专属池有模型白名单,
  // 并进来会让「可用余额」既不能随便花、也不等于任何单池余额。
  const grantTotal = grantKnown ? grantSum : null;
  const remaining =
    grantKnown || weekFound
      ? Math.round((grantTotal ?? 0) + weekRemaining)
      : null;
  const limit = weekLimit > 0 ? Math.round(weekLimit) : null;

  return {
    plan_name: typeof planRaw["name"] === "string" ? planRaw["name"] : null,
    plan_type: typeof planRaw["type"] === "string" ? planRaw["type"] : null,
    pools,
    grant_total: grantTotal,
    grant_known: grantKnown,
    remaining,
    limit,
    dedicated_grant_total: dedicatedKnown ? dedicatedSum : null,
    dedicated_grant_known: dedicatedKnown,
  };
}
/**
 * 控制台 JWT 的 exp(epoch 秒);解析不出(坏段/坏 base64/无 exp) → null。
 *
 * 与 collector/sensenova.py 的 _jwt_expired 同一口径:只认标准三段 JWT,
 * 读不出 exp 一律视为「不知道过期」。
 */
export function jwt_expiry_epoch_s(token: string): number | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1]!, "base64url").toString("utf-8"));
  } catch {
    return null;
  }
  if (!payload || typeof payload !== "object") return null;
  const exp = (payload as Record<string, unknown>)["exp"];
  const n = Number(exp);
  return Number.isFinite(n) && n > 0 ? n : null;
}


// ---------------------------------------------------------------------------
// 调度用「到期时刻」
// ---------------------------------------------------------------------------

/** 调度排序只关心这几个字段(与 panel 的 SensenovaQuota 解耦,便于单测)。 */
export interface SensenovaScheduleWindow {
  remaining: number | null;
  reset_at: number | null;
  /** 该窗口自己的上限（展示百分比用；调度排序不读，可缺省）。 */
  limit?: number | null;
}
export interface SensenovaScheduleInput {
  /** 通用池(default)的 5h 窗口;没给 → null。 */
  w5: SensenovaScheduleWindow | null;
  /** 通用池(default)的 7d 窗口;没给 → null。 */
  w7: SensenovaScheduleWindow | null;
}

/**
 * 调度用的**到期时刻**(epoch 秒)—— 用户 2026-12-12 定案:
 *
 * > 按剩余额度(5h 和周额度取较小值)> 0 的账号的 5h 重置/周重置中较近的值。
 *
 * 语义解释:
 * 1. **先看还有没有额度**:`min(5h余, 周余) > 0` 才算「这个号现在能用」。
 *    取 min 是因为两个窗口都得有余量才真能继续跑 —— 任一窗口见底就卡住。
 * 2. **有额度 → 用「下一个重置点」中较近的那个**。理由:`due-first` 是
 *    到期升序,越近越先被用。对「还有额度」的号,重置点近 = 很快会回满,
 *    早用它、把余量留在手里是划算的。
 * 3. **没额度(min <= 0)→ 返回 null**(排本层末位)。这些号要等到重置才
 *    恢复,`due-first` 的「到期未知」档正好把它们沉底,而不是排在最前。
 *
 * 与旧实现的区别:旧值恒为 `Date.now() + 3h`(控制台 JWT 的换新时刻),
 * 与额度毫无关系 —— 三个 sensenova 账号因此完全并列,排序退化成配置序。
 *
 * 边界:
 * - 任一侧 `remaining` 为 null(上游没给数)→ 视为**未知**,不用它做「有额度」判断;
 *   两侧都未知 → 无法证明有额度,返回 null(沉底,不虚报)。
 * - `reset_at` 为 null(没给重置点)→ 该侧不参与「较近」比较;两侧都没有 → null。
 * - 返回 null 一律表示「排本层末」,绝不用 `0` 冒充(0 会被当成「立刻到期」而置顶)。
 */
export function schedule_expiry_of(
  input: SensenovaScheduleInput | null | undefined,
): number | null {
  const w5 = input?.w5 ?? null;
  const w7 = input?.w7 ?? null;

  const rem5 = w5?.remaining ?? null;
  const rem7 = w7?.remaining ?? null;
  // 「剩余额度」= 两个窗口里较小的那个。未知(null)不参与取小:
  // 只有一侧有数时就用那一侧,两侧都没数才判定为「未知」。
  let minRemaining: number | null = null;
  if (rem5 !== null && rem7 !== null) minRemaining = Math.min(rem5, rem7);
  else if (rem5 !== null) minRemaining = rem5;
  else if (rem7 !== null) minRemaining = rem7;

  // 额度未知 → 无法证明「还有额度」,沉底。
  if (minRemaining === null) return null;
  // 额度用光(或上游给了负数)→ 要等重置,同样沉底。
  if (minRemaining <= 0) return null;

  // 还有额度 → 取两个重置点里较近的(小的)。
  const candidates: number[] = [];
  if (typeof w5?.reset_at === "number" && w5.reset_at > 0) candidates.push(w5.reset_at);
  if (typeof w7?.reset_at === "number" && w7.reset_at > 0) candidates.push(w7.reset_at);
  if (candidates.length === 0) return null;
  return Math.min(...candidates);
}

/**
 * 渠道页「额度」显示口径（用户 2026-12-14 定案，截图 `.tmp-shot-2.png`）：
 *
 * > 只显示 5h/7d 两个窗口里**剩余较小**的那个「可用」，并且显示**同一个窗口**
 * > 自己的重置时刻 —— 不是两个重置里较早的那个。
 *
 * 与 {@link schedule_expiry_of} 的区别（别混用）：调度排序看「账号还有没有额度 +
 * 最近什么时候回满」，所以取 min(remaining) 判可用后取两窗口 reset 的较早值；
 * 页面展示要回答「我看到的这个可用数什么时候刷新」，必须可用数与重置时刻**同源**。
 * 若把两个窗口都回给插件桥，`quotaSnapshotOf` 会把同单位的 amount/limit **累加**
 * （`core/plugin-protocol/channel-binding.ts:411-458`）⇒ 显示成两窗口之和，
 * 既不是较小值也不是任何真实窗口的余额 —— 所以用本函数在 usageOf 里**预聚合**成
 * 单窗口（只针对 sensenova，其它渠道的累加语义不动）。
 *
 * 边界：
 * - 只有一侧有数 → 用那一侧；两侧都没数 → null（未知，不虚报）。
 * - 两侧相等 → 取 5h（更近的窗口，先刷新）；避免结果随上游字段顺序漂移。
 */
export function display_window_of(
  input: SensenovaScheduleInput | null | undefined,
): SensenovaScheduleWindow | null {
  const w5 = input?.w5 ?? null;
  const w7 = input?.w7 ?? null;
  if (w5 === null && w7 === null) return null;
  if (w5 === null) return w7;
  if (w7 === null) return w5;
  const r5 = w5.remaining;
  const r7 = w7.remaining;
  // 未知的 remaining（null）不参与取小：只有一侧有数就用那一侧。
  if (r5 === null && r7 === null) return w5;
  if (r5 === null) return w7;
  if (r7 === null) return w5;
  return r5 <= r7 ? w5 : w7; // 相等取 5h，口径稳定
}

/**
 * 通用池两个窗口 → **面板展示口径**（剩余较小值 + 该窗口自己的重置时刻）。
 *
 * ⚠️ 为什么要有这层（2026-12-15 用户报「SenseNova 卡头显示 1,111,501」）：
 * sensenova 的额度快照有**两个写入口**，它们写的是同一个缓存键
 * （`sensenova/<username>`）：
 *
 *   - 插件路径（`panel/channels-sync.ts` 的 `pluginQuotaSnapshotOf`）：写
 *     「5h/7d 较小值」+ 该窗口的 `reset_at`；
 *   - 原生路径（`panel/sensenova.ts` 的 `snQuotaFetch`）：写
 *     `parse_pool_usage` 的 `remaining` = **grant_total + 周窗口余量**
 *     （= 1,111,501 那个数 —— 两窗口累加）。
 *
 * 两边语义不同 ⇒ **后写的覆盖先写的** ⇒ 卡头显示的数取决于「谁最后写」，
 * 而不是「哪个口径对」。用户要的是较小值（先见底的那个窗口才是真上限），
 * 所以**两边必须算同一个数**。
 *
 * 本函数是那份「同一个数」的唯一算法：原生路径与插件路径都调它，
 * 于是无论谁后写，卡头显示的都是较小值 + 它自己的重置时刻。
 *
 * 边界：
 * - 只有一个窗口有数 → 用那一侧；
 * - 两侧都没数 → null（未知，不虚报成 0）；
 * - 相等 → 取 5h（更近的窗口先刷新；口径稳定，不随字段顺序漂移）。
 */
export function display_remaining_of(
  input: SensenovaScheduleInput | null | undefined,
): number | null {
  return display_window_of(input)?.remaining ?? null;
}

// ---------------------------------------------------------------------------
// 限流冷却时刻（2026-12-15 用户报「额度耗尽的信息有没有附带重置时间」）
// ---------------------------------------------------------------------------

/**
 * 一条额度快照里与「限流冷却时刻」有关的字段（最小投影）。
 *
 * 来源是运行期额度中心（`core/datahub/quota.ts` 的 `quotaHub`）里
 * `sensenova/<username>` 那一行 —— 额度刷新时写进去的。
 */
export interface SensenovaResetSnapshot {
  /** 被选中窗口的 reset_at（展示口径的「可用」对应的那个窗口）。 */
  expires_at?: number | null;
  /** 5h 窗口剩余。 */
  w5_remaining?: number | null;
  /** 7d 窗口剩余。 */
  w7_remaining?: number | null;
  /** 5h 窗口的 reset_at（epoch 秒）。 */
  w5_reset_at?: number | null;
  /** 7d 窗口的 reset_at（epoch 秒）。 */
  w7_reset_at?: number | null;
}

/**
 * 限流/额度耗尽 ⇒ **恢复时刻**(epoch 秒);给不出 ⇒ null。
 *
 * ## 为什么需要
 *
 * 上游的 429 body **只有文案、没有时间戳、也没有 Retry-After**（实测原文：
 * `{"error":{"message":"resource pool tpm exhausted","type":"quota_exceeded_error",
 * "code":"8"}}`）⇒ 网关拿不到「什么时候能恢复」，只能按默认冷却猜。
 * 但额度接口(pool-usage)给每个窗口一个 `reset_at` —— 那是**真正的恢复时刻**。
 *
 * ## 口径（为什么按「耗尽的那个窗口」给，而不是无脑用 expires_at）
 *
 * 命中限流时，**是哪个窗口耗尽了**决定了什么时候能恢复：
 * - `w5_remaining === 0`（5h 见底）⇒ 给 **5h 的 reset_at**（5h 窗口重置即恢复）；
 * - `w7_remaining === 0`（周见底）⇒ 给 **7d 的 reset_at**；
 * - 两侧都见底 ⇒ 给**较晚**的那个（2026-12-16 用户改主意：两个窗口都见底时
 *   要等**两个都回满**才算真恢复 —— 给较早的那个会在另一个仍见底时醒过来
 *   继续白撞）；
 * - 两侧都没见底（限流但额度还够 —— 典型是 TPM/RPM 限流，不是额度耗尽）
   ⇒ 给 `expires_at`（被选中窗口的 reset_at）：那是**最近的一次窗口刷新**，
   语义上最接近「额度会恢复」；仍拿不到 ⇒ null（不给就是不给，绝不编）。
 *
 * ⚠️ 边界：
 * - `remaining` 是 **null（未知）** 时**不**当「已耗尽」—— 「没有数据 ≠ 0」，
 *   拿未知去挑窗口等于瞎猜（只会落到 expires_at 那条兜底）；
 * - 返回值是**绝对时刻**(epoch 秒)，不是时长 —— 网关要的是「冷到几点」；
 * - 时刻已在过去（reset_at <= now）时返回 null：过期时刻没有意义，
 *   让网关按自己的冷却算（它知道「现在」）。
 */
export function rate_limit_reset_at(
  snapshot: SensenovaResetSnapshot | null | undefined,
  nowEpochS: number,
): number | null {
  if (!snapshot) return null;
  const w5Spent = snapshot.w5_remaining === 0;
  const w7Spent = snapshot.w7_remaining === 0;
  const candidates: number[] = [];
  if (w5Spent && typeof snapshot.w5_reset_at === "number" && snapshot.w5_reset_at > 0) {
    candidates.push(snapshot.w5_reset_at);
  }
  if (w7Spent && typeof snapshot.w7_reset_at === "number" && snapshot.w7_reset_at > 0) {
    candidates.push(snapshot.w7_reset_at);
  }
  // 两侧都见底 ⇒ 等两个窗口都回满（2026-12-16 用户定案：取较晚的 reset_at）。
  // 取较早的那个会在另一个窗口仍见底时醒来继续撞 —— 那正是要避免的白撞。
  if (candidates.length > 0) {
    const picked = Math.max(...candidates);
    return picked > nowEpochS ? picked : null;
  }
  // 没有窗口明确见底（限流但额度还够 / 快照读不到分层）⇒ 回落被选中窗口的
  // reset_at（最近的一次窗口刷新 = 最接近「额度会恢复」的已知时刻）。
  if (typeof snapshot.expires_at === "number" && snapshot.expires_at > 0) {
    return snapshot.expires_at > nowEpochS ? snapshot.expires_at : null;
  }
  return null;
}
