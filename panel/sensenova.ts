/**
 * sensenova 面板域 —— 从 assembly.ts 的 createPanel 闭包拆出(重构第四刀)。
 *
 * 职责:createPanel 里所有 `sn*` 闭包(登录串行化/自愈换 key/积分池)与
 * 10 个 `sensenova*` / `getSensenova*` 面板方法。两处共享状态仍在本文件:
 *   - `snRepairKey` 是唯一活出处;assembly.ts 的模块级钩子 `sensenovaKeyRepair`
 *     由本工厂的调用方在 createPanel 里赋值(挂给网关 onSensenovaKeyInvalid)。
 *   - 账号池不在这里:`syncSensenovaPool` 是 assembly.ts 模块级函数(池是进程级
 *     单例,不能搬),通过 {@link SensenovaDomainDeps} 传入。
 */

import { quotaHub } from "@as-one/core/src/datahub/index.js";
import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
// ⚠️ 2026-12-18 用户定案「至少不再尝试登录」：原生侧三处打 `/nova/login` 的
// 入口必须和插件侧共用同一个冻结闸。`core/config/credentials.ts` 的注释早就
// 写了「原生 snQuotaFetch 的回落分支」也在冻结范围内 —— 但代码里一直没接线，
// 原生路径照打，风控因此一直在被我们自己加重。这里补上。
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import type { AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import type { InflightLedger as RouterLedger } from "@as-one/core/src/router/inflight-ledger.js";
import type { HealthRegistry as RouterHealthRegistry } from "@as-one/core/src/router/health.js";
import type { Router } from "@as-one/core/src/router/router.js";
import type { Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { wallNow, endpointIdOf } from "@as-one/core/src/scheduler/engine.js";
import type { Credential } from "@as-one/core/src/config/types.js";
import {
  SensenovaAuthFlow,
  sensenova_username,
  parse_pool_usage,
  schedule_expiry_of,
  display_window_of,
  jwt_expiry_epoch_s,
  modelPoolOf,
  poolWindowsAvailable,
  type SensenovaPoolUsageParsed,
} from "@as-one/core/src/connectors/sensenova.js";
import { UpstreamError } from "@as-one/core/src/connectors/types.js";
import type { QuotaSnapshot } from "@as-one/core/src/collector/quota.js";
import type { CatalogEntry, CatalogResult } from "@as-one/core/src/collector/catalog.js";
import { fpOf, round1 } from "./utils.js";
import { strOf } from "./refresh.js";
import type {
  ApiResult,
  CatalogModel,
  RefreshAccountRow,
  SensenovaAccount,
  SensenovaAccountRow,
  SensenovaCatalogRow,
  SensenovaQuota,
  SensenovaStatus,
} from "./types.js";
import type { ModelView } from "./modelview.js";
import type { PanelContext } from "./context.js";

/** createPanel 需要传给 sensenova 域的闭包/函数(都在 createPanel 与模块级定义)。 */
export interface SensenovaDomainDeps {
  /** 最近统计日(yyyy-MM-dd),null = 无统计。getSensenovaStatus 用它筛当日行。 */
  lastStatsDay: () => string | null;
  /** 注册表投影(已登记真实模型)。 */
  realModelMap: (pid?: string) => Map<string, ModelView>;
  /** 单模型查找。 */
  modelViewOf: (provider: string, model: string) => ModelView | undefined;
  /** 上游目录 ∪ 已登记(渠道页口径)。getSensenovaModels 用它。 */
  mergedChannelModels: (pid: string) => CatalogModel[];
  /** 目录内存缓存(账号→结果)。sensenovaRefresh 它 peeking。 */
  chCatalogCache: Map<string, { fetchedAtMs: number; result: CatalogResult }>;
  /** 目录冷却闸门(账号→上次拉取时刻)。 */
  chCatalogGate: Map<string, number>;
  /** 拉上游模型目录(带冷却/单飞)。 */
  chAwaitCatalog: (pid: string, username: string, force?: boolean) => Promise<CatalogResult>;
  /** 目录落库(只更新不插入)。 */
  /** 目录落库：不插入新模型；非空目录里消失的已登记行按用户定案删除。 */
  mergeCatalog: (pid: string, entries: CatalogEntry[], baseUrl: string | null, protocol: string) => number;
  /** 账号池重灌(模块级,进程级单例的唯一操作入口)。 */
  syncSensenovaPool: (vault: CredentialVault) => Promise<void>;
}

/** 修复结果({@link snRepairKey} 的返回)。 */
export interface SnKeyRepairReport {
  ok: boolean;
  message: string;
  created: boolean;
  dropped: string[];
}

/** 领域产物:10 个面板方法 + 自愈入口(snRepairKey 挂模块级钩子用)。 */
export interface SensenovaDomain {
  snRepairKey: (username: string, reason: string) => Promise<SnKeyRepairReport>;
  /**
   * 单账号额度探针,供 `syncAllQuota` 的 warmup 门使用(2026-12-12)。
   *
   * 为什么必须暴露:`runQuotaSegment` 只认 `CH_QUOTA_PROVIDERS` 里的渠道,
   * sensenova 原先不在其中 —— 于是重启后 warmup 门刷不到它,到期恒 null,
   * `due-first` 把它沉到末位,第一条请求打到积分已耗尽的 codearts 吃 400。
   *
   * 与 `sensenovaQuotaCached()` 的区别:那个只读缓存、不打上游;这个会**真的
   * 去拉**(走 `snQuotaFetch` 的登录/续期路径),返回调度器要的快照形状。
   * 失败返回带 `error` 的快照而不是抛错 —— 额度探针失败不该升级成请求失败。
   */
  probeQuota: (username: string) => Promise<QuotaSnapshot | null>;
  /**
   * `username → 下一个窗口重置点(epoch ms)`;`null` = 没有快照。
   *
   * 用户 2026-12-12 定案:「sensenova 会把请求送到没额度的账号」不允许。
   * 连接器捕获 `token plan entitlement exhausted` 后要禁掉该号,禁到何时由
   * 这个口子回答(5h/周重置里较近的那个)。只读缓存,不打上游。
   *
   * 2026-12-16 加 `model`:Flash-Lite 系列花的是专属积分池,该等它自己的重置点。
   */
  poolResetHintOf: (username: string, model: string) => number | null;
  /**
   * `username → 还有没有额度`;`true` 有 / `false` 没有 / `null` 未知。
   *
   * 用户 2026-12-12 定案:「sensenova 会把请求送到没额度的账号」不允许。
   * 连接器选号阶段就用它跳过已见底的号,不必等吃一次 429 才学会。
   * 未知一律 fail-open(探针失败不该让整池缩水)。
   *
   * 2026-12-16 加 `model`(用户定案「Flash Lite 不受通用积分额度影响」):
   * Flash-Lite 系列看专属池,其它模型看通用池,由 {@link modelPoolOf} 挑。
   */
  poolAvailableOf: (username: string, model: string) => boolean | null;
  methods: {
    getSensenovaAccounts(): Promise<{ accounts: SensenovaAccountRow[]; count: number }>;
    getSensenovaStatus(): Promise<SensenovaStatus>;
    sensenovaRefresh(_force?: boolean, _segments?: { catalog?: boolean; quota?: boolean }): Promise<ApiResult>;
    getSensenovaModels(): Promise<SensenovaCatalogRow[]>;
    setSensenovaExposure(provider: string, model: string, exposed: boolean): Promise<ApiResult>;
    sensenovaLogin(account: string, username: string | null, password: string, fetchKey?: boolean): Promise<ApiResult>;
    sensenovaSavePassword(account: string, username: string, password: string): Promise<ApiResult>;
    sensenovaRefetchKey(account: string): Promise<ApiResult>;
    sensenovaAddAccount(username: string, password?: string, apiKey?: string): Promise<ApiResult>;
    sensenovaRemoveAccount(account: string): Promise<ApiResult>;
    /** 渠道卡折叠态的缓存读数(不打上游)。 */
    sensenovaQuotaCached(): Array<{ username: string; fetchedAtMs: number; quota: SensenovaQuota }>;
  };
}

// ── 通用池窗口比例(模块级,2026-11-10 用户定案)──────────────────────
//
// ⚠️ 这三块**必须是模块级的**:`chQuotaTableForScheduler()`(channels.ts 的
// 模块级导出)要读它们,而 `snQuotaCache` 在 `createSensenovaDomain` 闭包里 ——
// 所以单独存一份只含比例的缓存,由域内刷新时写入、由 channels.ts 读取。

/**
 * user → 通用池的窗口剩余比例(`{w5, w7}`,0~1)。
 *
 * 写入点:`snQuotaFetch` 成功拿到 quota 时。
 * 读取点:`snPoolRatiosTable()` → `chQuotaTableForScheduler` → 调度器闸门。
 */
// ⚠️ 2026-11-18 重构：存储已移到 `quotaHub`（core/datahub），这里不再持模块级 Map。
// 写入口统一走 `quotaHub.setPoolRatios()`，读入口 `quotaHub.poolRatios()`。

/**
 * 从 quota 里算**通用池**的窗口剩余比例。
 *
 * ⚠️ 只认 `pool_type === "default"`(通用池):专属池(`dedicated`,如 Flash-Lite)
 * 额度互不影响,不参与判定;一个账号可能有多个池,通用池才是「所有模型共用」
 * 的那一个 —— 也正是 glm/kimi 会挤占 deepseek 的那一个。
 *
 * `limit` 缺失/为 0 → 该项给 `null`(调度器按 fail-open 放行)。
 */
function ratiosOfQuota(quota: SensenovaQuota): { w5: number | null; w7: number | null } {
  const ratioOf = (remaining: number | null, limit: number | null): number | null => {
    if (typeof remaining !== "number" || typeof limit !== "number" || limit <= 0) return null;
    // 夹到 [0,1]:上游偶尔给超额(used > limit)或负剩余,别让比例跳出去。
    return Math.min(1, Math.max(0, remaining / limit));
  };
  const pools = quota?.pools ?? [];
  const general = pools.find((p) => p.pool_type === "default");
  if (general === undefined) return { w5: null, w7: null };
  return {
    w5: ratioOf(general.w5_remaining, general.w5_limit),
    w7: ratioOf(general.w7_remaining, general.w7_limit),
  };
}

/**
 * `parse_pool_usage` 的解析结果 → 调度排序用的「到期时刻」(用户 2026-12-12 定案)。
 *
 * 只取**通用池**(`pool_type === "default"`)的两个窗口:专属池的额度绑模型白名单,
 * 与「这个账号还能不能跑」无关(同 {@link ratiosOfQuota} 的口径)。
 *
 * 返回 null = 排本层末位(额度未知/已用光/没有重置点),绝不用 0 冒充。
 */
function snScheduleExpiryOf(parsed: SensenovaPoolUsageParsed): number | null {
  const general = parsed.pools.find((p) => p.pool_type === "default");
  if (general === undefined) return null;
  return schedule_expiry_of({
    w5: general.w5 ? { remaining: general.w5.remaining, reset_at: general.w5.reset_at } : null,
    w7: general.w7 ? { remaining: general.w7.remaining, reset_at: general.w7.reset_at } : null,
  });
}

/**
 * 面板额度快照 → 选池判定用的最小视图。
 *
 * 面板快照把池名放在 `name`(`SensenovaPool`),而 core 的 `modelPoolOf` 认
 * `pool_name`(与 `parse_pool_usage` 的解析结果一致)—— 在这里映射一次,
 * 「哪个池说了算」的判定就只留 core 一份,两处不会各挑各的池。
 *
 * 导出只为单测锁住这个映射(见 `panel/sensenova.test.ts`)。
 */
export function snQuotaPoolViewsOf(quota: SensenovaQuota) {
  return quota.pools.map((p) => ({ ...p, pool_name: p.name }));
}

/**
 * 快照 + 模型 → 「该账号对**这个模型**还有没有额度」(供连接器选号跳过)。
 *
 * 2026-12-12 首版只看通用池;2026-12-16 用户定案「通用积分额度为 0 时不拦截
 * Flash Lite 模型调用」后改成**按模型选池**:Flash-Lite 系列看专属池
 * (`dedicated`),其它模型看通用池(`default`)。选池口径见 core 的 `modelPoolOf`。
 *
 * 判据与调度侧 `schedule_expiry_of` 一致:`min(5h余, 周余) > 0`。
 *
 * 三态:`true` 有余量 / `false` 明确没余量(选号跳过) / `null` 未知(fail-open)。
 *
 * ⚠️ 「未知」绝不能当成「没额度」:一次探针失败会让整池缩水,比偶尔吃一次 429 更糟。
 * Flash-Lite 但上游没给专属池数据 → 也是 `null`:不能拿通用池的数字冒充专属池。
 */
export function snQuotaAvailableOf(
  quota: SensenovaQuota | null | undefined,
  model: string,
): boolean | null {
  if (!quota) return null;
  return poolWindowsAvailable(modelPoolOf(snQuotaPoolViewsOf(quota), model));
}

/**
 * 快照 + 模型 → 下一个窗口重置点(epoch ms)—— 供连接器标记「额度耗尽」用。
 *
 * 用户 2026-12-12 定案:「sensenova 会把请求送到没额度的账号」不允许。连接器捕获
 * `token plan entitlement exhausted` 后要把该号禁到**恢复时刻**,而恢复时刻就是
 * 5h/周窗口重置点里较近的那个(与调度侧 `schedule_expiry_of` 同一口径)。
 *
 * 池的选择与 {@link snQuotaAvailableOf} 同一口径(2026-12-16):Flash-Lite 系列等
 * **专属池**的重置点,其它模型等通用池的 —— 同一个号两个池的窗口未必同时到点。
 *
 * 没有快照 / 找不到生效池 → `null`,由连接器回落到 5h 保守值。
 * ⚠️ 只读缓存,**不打上游** —— 这个函数会在错误处理路径上被调用。
 */
export function snQuotaResetHintOf(
  quota: SensenovaQuota | null | undefined,
  model: string,
): number | null {
  if (!quota) return null;
  // `pool` = 对这个模型**生效**的那个池(通用池 / Flash-Lite 专属池),不一定叫「通用池」。
  const pool = modelPoolOf(snQuotaPoolViewsOf(quota), model);
  if (!pool) return null;
  // 有额度的那一侧才有意义:5h 用光时恢复点是 5h 重置,周用光时是周重置。
  // 两侧余量都未知 → 无法判断,交给连接器兜底。
  const cands: number[] = [];
  const rem5 = pool.w5_remaining;
  const rem7 = pool.w7_remaining;
  if (typeof pool.w5_reset_at === "number" && pool.w5_reset_at > 0 && (rem5 === null || rem5 <= 0)) {
    cands.push(pool.w5_reset_at * 1000);
  }
  if (typeof pool.w7_reset_at === "number" && pool.w7_reset_at > 0 && (rem7 === null || rem7 <= 0)) {
    cands.push(pool.w7_reset_at * 1000);
  }
  // 只有一侧用光 → 用那一侧的重置点;两侧都用光 → 取较近的(先恢复的那个)。
  if (cands.length > 0) return Math.min(...cands);
  // 余量读不到但知道重置点:保守用较近的那个。
  const fallback: number[] = [];
  if (typeof pool.w5_reset_at === "number" && pool.w5_reset_at > 0) fallback.push(pool.w5_reset_at * 1000);
  if (typeof pool.w7_reset_at === "number" && pool.w7_reset_at > 0) fallback.push(pool.w7_reset_at * 1000);
  return fallback.length > 0 ? Math.min(...fallback) : null;
}

/**
 * **通用池窗口剩余比例表** → 调度器闸门用。
 *
 * 键 = 账号 username;值 = `{w5, w7}`,0~1,读不到给 null。
 * 由 `chQuotaTableForScheduler()` 调用,写进调度器的 quota 表
 * (键 `sensenova/<username>`),驱动 `expensive-models.ts` 的闸门。
 */
export function snPoolRatiosTable(): Map<string, { w5: number | null; w7: number | null }> {
  return quotaHub.poolRatios();
}

/**
 * 控制台 JWT 是否需要在 `leadS` 内续期（2026-12-17 用户报「jwt到期没有更新」）。
 *
 * ## 为什么单独抽成纯函数
 *
 * JWT 续期原本只在 `snQuotaFetch` 里发生，而它被额度缓存的 5h 冷却闸挡住 ——
 * 控制台 JWT 只有约 3h 寿命 ⇒ 过期后还有约 2h 窗口内**不会**自动续期。
 * 现在状态轮询要先判 JWT 快到期就绕过冷却立即续期，判据必须独立可测。
 *
 * ## 口径
 *
 * - 无 JWT / 空串 → `true`：要先拿一个（此时 `snQuotaFetch` 会走 refresh_token
 *   或密码重登）。
 * - 标准三段 JWT 且能解析出 `exp` → `exp <= nowS + leadS` 才续期。
 * - 解析不出 `exp`（畸形/非标准 JWT）→ `false`：**别为此反复登录** —— 与
 *   {@link jwt_expiry_epoch_s} 的口径一致（只认标准三段，读不出 exp 视为
 *   「不知道过期」），不能把「读不懂」误判成「已过期」而触发登录风暴。
 *
 * @param leadS 提前量（秒）；缺省 300s（5 分钟）。为什么不是 30s：
 *   `snQuotaFetch` 内部旧的 +30s 太贴边 —— 续期+拉取本身要几秒，30s 提前量
 *   一来就过期，等于每次都撞过期窗口。5 分钟够一次续期+重试而不过于频繁。
 */
export function jwtNeedsRenewal(
  jwt: string | null | undefined,
  nowS: number,
  leadS = 300,
): boolean {
  if (typeof jwt !== "string" || jwt.trim() === "") return true;
  const exp = jwt_expiry_epoch_s(jwt);
  if (exp === null) return false; // 畸形 JWT：读不出 = 不知道过期，别反复登录
  return exp <= nowS + leadS;
}

export function createSensenovaDomain(ctx: PanelContext, deps: SensenovaDomainDeps): SensenovaDomain {
/** 归一 SenseNova 用户名(`_sensenova_username_of` 同款):
 *  「sensenova/user」取第一个斜杠后段;「sensenova-user」剥前缀;裸名原样。 */
const snUserOf = (name: string): string => {
  const s = String(name ?? "").trim();
  const slash = s.indexOf("/");
  if (slash >= 0 && s.slice(0, slash) === "sensenova") return s.slice(slash + 1);
  return sensenova_username(s);
};

/** 串行登录闸门(锁 + wait_s=2.0 间隔,避免平台风控)。
 *  链式 Promise 实现「同一时刻至多一个登录;上一个完成后等 2s 才放行下一个」;
 *  失败不打断链条(running 在 finally 归零)。 */
const snLoginState = {
  chain: Promise.resolve() as Promise<unknown>,
  lastDoneAtMs: 0,
  running: 0,
  waitMs: 2000,
};
const snSerialized = <T>(fn: () => Promise<T>): Promise<T> => {
  snLoginState.running++;
  const run = snLoginState.chain.then(async () => {
    const gapMs = Math.max(0, snLoginState.lastDoneAtMs + snLoginState.waitMs - Date.now());
    if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
    try {
      return await fn();
    } finally {
      snLoginState.lastDoneAtMs = Date.now();
      snLoginState.running--;
    }
  });
  snLoginState.chain = run.then(() => undefined, () => undefined);
  return run;
};

/** SenseNova「刷新」在跑的计数(与 snLoginState.running 一起构成 refresh.running)。 */
const snRefreshState = { running: 0 };

/** SenseNova 最近一次登录/重抓记账(进程内存,refresh 字段展示用)。
 *
 * `result` 初值是 **null** 而不是一句「尚未执行过登录或刷新」:那句话会被页面当成
 * 一条**结论**显示出来(还带上「未刷新」字样),刷新失败或没刷过时看起来都一样。
 * null 表示「没有可说的」,页面就不显示 —— 由页面自己回答「这次点得怎么样」。 */
const snLedger = {
  startedAtMs: null as number | null,
  lastRunAtMs: null as number | null,
  lastElapsedS: null as number | null,
  lastOk: null as boolean | null,
  lastError: null as string | null,
  result: null as string | null,
  lastRunAccounts: [] as RefreshAccountRow[],
};

/** 凭据行读写(密码 → refreshSecret 槽,key → secret 槽,JWT → raw.console_jwt)。 */
const snCred = (username: string) => ctx.vault.get("sensenova", username);
const snStorePassword = async (username: string, password: string): Promise<void> => {
  if (!password) return; // 空密码不清除
  await ctx.vault.put({ provider: "sensenova", username, refreshSecret: password });
};
const snStoreKey = async (username: string, apiKey: string): Promise<void> => {
  await ctx.vault.put({ provider: "sensenova", username, secret: apiKey });
};

/**
 * 拿到一个「已认证」的 flow —— 自愈链的第一步(2026-10-26 用户 m16204)。
 *
 * 三级回落,越靠前越不打扰用户:
 * 1. 库里存的控制台 JWT 还没过期 → 直接灌进 flow(零网络往返);
 * 2. 过期/缺失但有 `console_refresh_token` → 免密码换一个;
 * 3. 都没有但存了密码 → 走一次完整登录(串行队列内,避免并发撞风控)。
 *
 * ⚠️ 只解决「有没有 JWT」,**不碰 key** —— `flow` 交给调用方去 list/create/delete。
 * 拿不到就抛,抛的文案要能直接给用户看(缺什么、该点哪个按钮)。
 */
const snAuthFlow = async (username: string): Promise<SensenovaAuthFlow> => {
  const account = `sensenova/${username}`;
  const cred = await snCred(username);
  const rawJwt = cred?.raw?.console_jwt;
  const rawRefresh = cred?.raw?.console_refresh_token;
  const hasRefresh = typeof rawRefresh === "string" && rawRefresh !== "";

  // ① JWT 还在有效期(留 30s 提前量)
  if (typeof rawJwt === "string" && rawJwt !== "") {
    const exp = jwt_expiry_epoch_s(rawJwt);
    if (exp === null || exp > wallNow() + 30) {
      const f = new SensenovaAuthFlow();
      // jwtCache 是私有的;这里是唯一需要「拿现成 JWT 造 flow」的地方。
      (f as unknown as { jwtCache: Map<string, string> }).jwtCache.set(
        sensenova_username(account),
        rawJwt,
      );
      return f;
    }
  }
  // ② refresh_token 免密码续期
  // ⚠️ 冻结闸放在 ② 之前（2026-12-20 lead 收窄）：拿新 JWT 的**所有**拿法
  // （refresh 续期 / 密码重登）都是登录尝试，冻结期间一次都不打 —— 旧实现
  // 把闸放在 ③ 前面，refresh 续期照旧每轮探针打 token 端点（三个号都没有
  // 可用 refresh_token，注定失败，纯加重风控）。① 的 valid-JWT 短路不受
  // 影响：拿现成 JWT 直读 pool-usage 不是登录尝试。
  if (SENSENOVA_LOGIN_STATE.frozen) {
    throw new UpstreamError(
      "auth",
      "登录已冻结：上游风控中，暂不自动登录 —— 等网页端能正常登录后解冻(SENSENOVA_LOGIN_STATE.frozen = false)",
      false,
      401,
    );
  }
  if (hasRefresh) {
    try {
      const f = new SensenovaAuthFlow();
      const fresh = await f.refreshConsoleJwt(account, rawRefresh as string);
      await snStoreConsoleJwt(username, fresh);
      return f;
    } catch {
      /* 续期失败 → 回落密码重登,那里的报错更有信息量 */
    }
  }
  // ③ 用存下来的密码重登(与 snQuotaFetch 同一条路径)
  const pwd = cred?.refreshSecret ?? null;
  if (!pwd) {
    throw new UpstreamError(
      "auth",
      "既没有可用的控制台令牌/续期凭证,也没有已保存密码 —— 请点「登录并抓 key」输一次密码(之后会存下来)",
      false,
      401,
    );
  }
  const f = await snSerialized(async () => {
    const nf = new SensenovaAuthFlow();
    await nf.login(account, username, pwd);
    return nf;
  });
  const jwt = f.jwtFor(account);
  if (jwt) {
    try {
      await snStoreConsoleJwt(username, jwt);
    } catch {
      /* 存失败不阻断 */
    }
  }
  const rt = f.refreshTokenFor(account);
  if (rt) {
    try {
      await snStoreConsoleRefreshToken(username, rt);
    } catch {
      /* 同上 */
    }
  }
  return f;
};

/**
 * 探一把 key 还灵不灵 —— 打 token 站的 `/v1/models`(只读、不烧额度)。
 *
 * 判定很保守:**只有 401/403 才算「key 无效」**。其它状态(429 限流、
 * 5xx 上游抖、网络不通)一律算「未知」—— 那些不是 key 的问题,拿它去
 * 删 key 重建只会把账号下的 key 越删越少。
 *
 * ⚠️ `waitForNew` —— 新建的 key 在 IAM 侧**不是立刻生效**:实测同一把 key
 * 在 t+0/2/4/6s 连打 `/v1/models` 都是 401,t+8s 才转 200(2026-10-27 实测)。
 * 拿新建的 key 立刻探会把它误判成「无效」,于是一把一把地建下去 —— 这正是
 * 我第一次跑通自愈链时把账号下 6 把 key 全建出来的原因。所以:
 *   · 探**现存的** key(判要不要修)→ 探一次就定,不等;
 *   · 探**刚建的** key(验活)→ 重试到 {@link SN_KEY_PROBE_WAIT_S} 秒。
 */
const SN_KEY_PROBE_WAIT_S = 12;
const snProbeKey = async (
  apiKey: string,
  waitForNew = false,
): Promise<"ok" | "invalid" | "unknown"> => {
  if (!apiKey) return "invalid";
  const deadline = Date.now() + SN_KEY_PROBE_WAIT_S * 1000;
  for (;;) {
    let status = 0;
    try {
      const res = await fetch("https://token.sensenova.cn/v1/models", {
        headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" },
      });
      status = res.status;
    } catch {
      return "unknown"; // 网络不通 ≠ key 失效
    }
    if (status === 200) return "ok";
    if (status !== 401 && status !== 403) return "unknown";
    // 401/403:新建的再等等,现存的直接判无效
    if (!waitForNew || Date.now() >= deadline) return "invalid";
    await new Promise((r) => setTimeout(r, 2000));
  }
};

/**
 * 修复结果:`ok` = 凭据现在能用了(新建或捞到现成的都算);
 * `created` = 这次真的新建了一把;`dropped` = 顺手删掉的旧 key id。
 */
interface SnKeyRepairResult {
  ok: boolean;
  message: string;
  created: boolean;
  dropped: string[];
}

/**
 * **单飞闸门**:同一账号同时只允许一次修复在跑(见 {@link snRepairKey})。
 *
 * 只在「修复进行中」期间存在 —— 结束就从表里摘掉,所以下一次失败会重新跑,
 * 不会把「修过一次」记成永久状态。
 */
const snRepairInflight = new Map<string, Promise<SnKeyRepairResult>>();

/**
 * 「key 无效或没有 key 就建一个」—— 用户 m16204 要的错误处理路径。
 *
 * 顺序:
 * 1. 没 key → 直接建(或捞现成的);
 * 2. 有 key → 先探:ok 就不动,**unknown 也不动**(那不是 key 的锅);
 * 3. 探出 invalid → 在控制台列表里按明文反查出这把 key 的 id,然后
 *    `ensure_api_key_replacing` **先建新的、再删旧的**(顺序反了会出现
 *    「删了没建成」的空窗,账号就彻底没 key 了);
 * 4. 新 key 落库 + 重灌账号池。
 *
 * 返回 `{ ok, message, created, dropped }` —— 拿不到就 ok:false 并把原因
 * 写进 message(没密码 / 登录失败 / 创建被拒),让用户看得见**为什么**没修好,
 * 而不是一句「失败」。
 */
const snRepairKeyRun = async (
  username: string,
  reason: string,
): Promise<SnKeyRepairResult> => {
  const cred = await snCred(username);
  const current = cred?.secret?.trim() ?? "";

  // ① key 还在:先探,好的就别动
  if (current !== "") {
    const verdict = await snProbeKey(current);
    if (verdict === "ok") {
      return {
        ok: false,
        message: `API key 实测可用(探针 200),本次失败原因不是 key:${reason} —— 未改动凭据`,
        created: false,
        dropped: [],
      };
    }
    if (verdict === "unknown") {
      return {
        ok: false,
        message: `探不清 API key 是否有效(非 401/403 响应或网络不通),不擅自删 key:${reason} —— 未改动凭据`,
        created: false,
        dropped: [],
      };
    }
  }

  try {
    const account = `sensenova/${username}`;
    const flow = await snAuthFlow(username);
    // 反查失效那把的 id(平台只认 id 删除,不认明文)
    let staleIds: string[] = [];
    if (current !== "") {
      const keys = await flow.list_api_keys(account).catch(() => []);
      staleIds = keys.filter((k) => k.api_key === current).map((k) => k.id);
    }
    const r = await flow.ensure_api_key_replacing(account, staleIds);
    // ⚠️ 新建的 key 要等 IAM 生效(实测 ~8s)才能验活;这里验的是「修好了没」,
    // 不是「该不该修」—— 判据用的是 waitForNew=true。
    const verdict = r.created ? await snProbeKey(r.apiKey, true) : await snProbeKey(r.apiKey);
    await snStoreKey(username, r.apiKey);
    await deps.syncSensenovaPool(ctx.vault);
    const msg = staleIds.length > 0
      ? `原 API key 已失效,已新建 1 把并删除失效的那把(${r.dropped.length}/${staleIds.length} 个已删)`
      : r.created
        ? "账号下没有可用 API key,已新建 1 把"
        : "已重新取回账号下的 API key";
    // 验活失败也要如实说:key 已经建出来并落库了,但还没被上游认 —— 让用户
    // 知道「等一会儿就好」,而不是误以为修好了。
    if (r.created && verdict !== "ok") {
      return {
        ok: true,
        message: `${msg};已等 ${SN_KEY_PROBE_WAIT_S}s 仍${verdict === "unknown" ? "探不清" : "未生效"},请稍候重试`,
        created: r.created,
        dropped: r.dropped,
      };
    }
    return { ok: true, message: msg, created: r.created, dropped: r.dropped };
  } catch (err) {
    const detail = err instanceof Error ? err.message : String(err);
    return { ok: false, message: `修复 API key 失败:${detail}`, created: false, dropped: [] };
  }
};

/**
 * **带单飞的修复入口**(用户 m16528:key 失效 → 照常走标准冷却 + 冷却期间
 * 后台自动更新 key)。
 *
 * 网关在首块前拿到 401/403 时**不阻塞**地通知(`onSensenovaKeyInvalid`),
 * 通知落到这里。同一账号同时只允许一次修复在跑:
 *
 * ⚠️ 没有这个闸门会怎样 —— 我第一次跑通自愈链时把 buhhuv 账号下建出了
 * **6 把 key**:新 key 在 IAM 侧有约 8 秒传播延迟(t+0/2/4/6s 打 `/v1/models`
 * 全是 401,t+8s 才 200),第一轮「验活失败」还没返回,下一批并发请求
 * 又各自判「key 无效」→ 各自建一把。`ensure_api_key_replacing` 只看
 * 「有没有 enabled 的 key」,不看「是不是正在建」,于是雪崩式建 key。
 *
 * 有闸门之后:并发请求共用一个修复 Promise,谁先建成就算谁的,后到的复用结果。
 * 修复**结束后**就从表里摘掉 —— 下一次真的失效时会重新跑,不会把
 * 「刚修过」记成永久状态。
 */
const snRepairKey = async (
  username: string,
  reason: string,
): Promise<SnKeyRepairResult> => {
  const existing = snRepairInflight.get(username);
  if (existing) return existing;
  const p = snRepairKeyRun(username, reason)
    .catch(
      (err): SnKeyRepairResult => ({
        ok: false,
        message: `修复 API key 异常:${err instanceof Error ? err.message : String(err)}`,
        created: false,
        dropped: [],
      }),
    )
    .finally(() => snRepairInflight.delete(username));
  snRepairInflight.set(username, p);
  return p;
};

// 挂模块级钩子的事由调用方(createPanel)做:sensenovaKeyRepair 定义在
// assembly.ts 模块级,网关注入点(assemble 的 buildResolveUpstream)读它。
// 本文件只暴露 snRepairKey,createPanel 拿返回值后 `sensenovaKeyRepair = snn.snRepairKey`。

/**
 * 控制台 refresh_token 落库(`raw.console_refresh_token`)。
 *
 * ⚠️ 它是「控制台 JWT 过期后不用密码也能续期」的凭证(scope 含
 * `offline_access`,平台登录时一并下发)。有了它,用户不必把明文密码留在机器上。
 */
const snStoreConsoleRefreshToken = async (
  username: string,
  token: string,
): Promise<void> => {
  const existing = await snCred(username);
  await ctx.vault.put({
    provider: "sensenova",
    username,
    raw: { ...(existing?.raw ?? {}), console_refresh_token: token },
  });
};

const snStoreConsoleJwt = async (username: string, jwt: string): Promise<void> => {
  const existing = await snCred(username);
  // put 的 raw 是整体替换 → 先读现 raw 再合并
  await ctx.vault.put({
    provider: "sensenova",
    username,
    raw: { ...(existing?.raw ?? {}), console_jwt: jwt },
  });
};

/**
 * 续期成功后若 flow 拿到了新的 refresh_token，顺手落库（2026-12-17）。
 *
 * ⚠️ 为什么重要：实测 3 个账号的 `console_refresh_token` 全为空 ⇒ 每次 JWT
 * 过期只能走密码重登（触风控、且有密码泄露面）。平台登录 scope 含
 * `offline_access`，上游这次若下发 refresh_token 就存下来 ⇒ 下次免密码续期。
 * 存失败不阻断 —— 这次的 JWT 已经拿到了，不该因为落库失败就报废。
 */
const snStoreFlowRefreshToken = async (
  username: string,
  flow: SensenovaAuthFlow,
): Promise<void> => {
  try {
    const rt = flow.refreshTokenFor(`sensenova/${username}`);
    if (typeof rt === "string" && rt !== "") {
      await snStoreConsoleRefreshToken(username, rt);
    }
  } catch {
    /* 落库失败不阻断续期结果 */
  }
};

/**
 * 积分池冷却毫秒 —— 读设置 `external_refresh.interval_hours`(与 channels-sync.ts 的
 * `chQuotaCooldownMs()` 同形),源头是 `_refresh_cooldown_s`。
 *
 * ⚠️ 它**只闸自动刷新**:status 轮询发现缓存缺失/过期才按这个间隔补拉。
 * 用户点「刷新」走的是 sensenovaRefresh 里的 `snQuotaGate.delete(username)` +
 * 直接 snQuotaFetch —— 等价 force=True,先清闸门再拉,**完全绕过**本函数。
 * 别把清闸门那两行删了,否则「点刷新没反应」会回来。
 *
 * ⚠️ 回退值取 5h,不取 channels-sync.ts 的 24h:constants.ts 给这个键登记的
 * `def` 就是 "5"(既有文档口径),键缺失/非法时保持本域既有行为不变。
 */
const snQuotaCooldownMs = (): number => {
  const raw = ctx.db.setting.get("external_refresh.interval_hours")?.v ?? "5";
  const hours = Number(raw);
  const h = Number.isFinite(hours) && hours > 0 ? hours : 5;
  return h * 3600 * 1000;
};

/** 积分池缓存:每账号 {fetchedAtMs, quota},冷却时长见 {@link snQuotaCooldownMs}。 */
const snQuotaCache = new Map<string, { fetchedAtMs: number; quota: SensenovaQuota }>();


const snQuotaGate = new Map<string, number>(); // 上次尝试拉取时刻(冷却闸门)
const snQuotaInflight = new Map<string, Promise<SensenovaQuota | null>>();
/** 上次拉取失败的原因(账号 → 文案)。snQuotaFetch 吞异常返回 null,页面要看得见原因。 */
const snQuotaError = new Map<string, string>();
/**
 * **JWT 续期失败的退避闸门**(账号 → 上次失败时刻,毫秒)。
 *
 * ⚠️ 为什么需要它(2026-12-17 用户报「jwt到期没有更新」修复的追加修):
 * `snSerialized`(锁 + 2s 间隔)只能防**并发**登录,防不了**高频** ——
 * 风控看的是频率。JWT 续期失败时 JWT 仍然过期 ⇒ 下一次状态轮询(页面开着时
 * 每几秒一次)又满足 `jwtNeedsRenewal` ⇒ 每轮一次密码登录。5 分钟退避把它
 * 压到每 5 分钟至多一次。
 *
 * ⚠️ 只闸「JWT 续期」这条:额度数据的常规补拉仍走 `snQuotaGate`(5h 冷却),
 * 两者语义不混 —— 续期失败不代表额度数据有问题。
 */
const SN_JWT_RENEW_FAIL_BACKOFF_MS = 5 * 60_000;
const snJwtRenewFailGate = new Map<string, number>();

/** 记下失败原因并如实返回 null（绝不抛、也绝不伪造成功）。 */
const snBail = (username: string, reason: string): null => {
  snQuotaError.set(username, reason);
  return null;
};

/**
 * **只续期控制台 JWT，不查积分池**（2026-12-24 用户定案「打开页面时，有 1h 内
 * 的数据不重新请求上游」）。
 *
 * 为什么要拆：控制台 JWT 约 3h 寿命，而额度冷却默认 5h（用户可设 1h）——
 * 旧实现把续期绑死在 `snQuotaFetch` 里，续期轮**顺带查池**，于是周期 1h 时
 * JWT 每到续期点就把几分钟前刚查过的积分池再打一遍（违反「1h 内不重打」）。
 * 拆开后语义是：**额度端点遵守 external_refresh.interval_hours 周期；JWT
 * 续期不受周期约束**（不然 JWT 3h 一过、冷却 5h，自动续期永远轮不上，
 * 面板只能显示「读不到额度」—— 2026-12-17 修过的老故障）。
 *
 * 成功 = 拿到可用 JWT（含 flow，查池要用）；失败 = null（原因已写 snQuotaError）。
 */
const snRenewConsoleJwt = async (username: string): Promise<
  { jwt: string; flow: SensenovaAuthFlow } | null
> => {
  const account = `sensenova/${username}`;
  const cred = await snCred(username);
  const rawJwt = cred?.raw?.console_jwt;
  const rawRefresh = cred?.raw?.console_refresh_token;
  const hasRefresh = typeof rawRefresh === "string" && rawRefresh !== "";
  const exp = typeof rawJwt === "string" && rawJwt !== "" ? jwt_expiry_epoch_s(rawJwt) : null;
  const expired = exp !== null && exp <= wallNow() + 30;
  // ⚠️ 冻结闸（用户 2026-12-18 定案，2026-12-20 lead 收窄）：JWT 缺失/过期时，
  // 拿新 JWT 的**所有**拿法（refresh 续期 / 密码重登）都是登录尝试，冻结期间
  // 一次都不打 —— 旧实现只闸了 ② 的密码重登，① 的 refresh 续期照旧每轮探针
  // 打 token 端点（三个号都没有可用 refresh_token，注定失败，纯加重风控）。
  // JWT 仍有效时只读 pool-usage，不属于登录尝试，不受此闸约束；畸形 JWT
  // （读不出 exp）按「不知道过期」处理，与 jwtNeedsRenewal 同口径，也不闸。
  if (SENSENOVA_LOGIN_STATE.frozen && (expired || typeof rawJwt !== "string" || rawJwt === "")) {
    return snBail(username, "登录已冻结：上游风控中，暂不自动登录 —— 等网页端能正常登录后解冻（把 SENSENOVA_LOGIN_STATE.frozen 改回 false）");
  }
  if (typeof rawJwt !== "string" || rawJwt === "") {
    // ⚠️ 有 refresh_token 就能**不用密码**换一个 JWT —— 别在这里就劝用户输密码。
    if (hasRefresh) {
      try {
        const f = new SensenovaAuthFlow();
        const fresh = await f.refreshConsoleJwt(account, rawRefresh);
        await snStoreConsoleJwt(username, fresh);
        await snStoreFlowRefreshToken(username, f); // 上游若给了新 refresh_token，一并落库
        return { jwt: fresh, flow: f };
      } catch (err) {
        return snBail(
          username,
          `没有控制台令牌,自动续期也失败:${err instanceof Error ? err.message : String(err)}` +
            " —— 请在下方「登录并抓 key」重新登录一次",
        );
      }
    }
    return snBail(username, "没有控制台令牌 —— 请在下方「登录并抓 key」"); // 无 JWT,查不了
  }
  let flow = new SensenovaAuthFlow();
  let jwt: string | undefined = expired ? undefined : rawJwt;
  if (expired) {
    // ① 先试 refresh_token(不用密码、不触风控)
    if (hasRefresh) {
      try {
        const f = new SensenovaAuthFlow();
        jwt = await f.refreshConsoleJwt(account, rawRefresh);
        await snStoreConsoleJwt(username, jwt);
        await snStoreFlowRefreshToken(username, f);
        flow = f;
      } catch (err) {
        jwt = undefined;
        void err; // 回落密码重登,那里的报错更有信息量
      }
    }
    // ② 回落「用密码重新登录」(同款路径)。冻结闸已前移到函数开头（见上），
    // 这里不再重复判 —— 冻结期间根本进不到这一支。
    if (!jwt) {
      const pwd = cred?.refreshSecret ?? null;
      if (!pwd) {
        return snBail(
          username,
          `控制台令牌已于 ${exp !== null ? new Date(exp * 1000).toLocaleString() : "?"} 过期` +
            ",且没有可用的续期凭证或已保存密码 —— 请「登录并抓 key」或「只保存密码」",
        );
      }
      try {
        flow = await snSerialized(async () => {
          const f = new SensenovaAuthFlow();
          await f.login(account, username, pwd);
          return f;
        });
        jwt = flow.jwtFor(account);
        if (jwt) await snStoreConsoleJwt(username, jwt); // 续期落库,下次免登录
        await snStoreFlowRefreshToken(username, flow); // 密码重登也可能下发 refresh_token
      } catch (err) {
        return snBail(
          username,
          `控制台令牌已过期,自动续期失败:${err instanceof Error ? err.message : String(err)}` +
            " —— 请在下方「登录并抓 key」重新登录一次",
        );
      }
    }
  }
  if (!jwt) return snBail(username, "拿不到控制台令牌");
  return { jwt, flow };
};

/** 拿 JWT 打积分池接口并解析(成功 → 快照;失败 → 如实报错)。 */
const fetchPoolWith = async (
  username: string,
  f: SensenovaAuthFlow,
  token: string,
): Promise<SensenovaQuota | null> => {
  const account = `sensenova/${username}`;
  try {
    const raw = await f.fetch_pool_usage(account, token);
    const parsed = parse_pool_usage(raw);
    const quota: SensenovaQuota = {
      account: username,
      pools: parsed.pools.map((p) => ({
        pool_type: p.pool_type ?? "",
        name: p.pool_name ?? "(未命名)",
        w5_limit: p.w5?.limit ?? null,
        w5_used: p.w5?.used ?? null,
        w5_remaining: p.w5?.remaining ?? null,
        w5_reset_at: p.w5?.reset_at ?? null,
        w7_limit: p.w7?.limit ?? null,
        w7_used: p.w7?.used ?? null,
        w7_remaining: p.w7?.remaining ?? null,
        w7_reset_at: p.w7?.reset_at ?? null,
        grant_balance: p.grant_balance,
        grant_expiry: p.grant_expiry,
        grant_expiring_balance: p.grant_expiring_balance,
      })),
      grant_balance: parsed.grant_total,
      plan: parsed.plan_name,
      fetched_at: Date.now(),
      remaining: parsed.remaining,
      // 调度用的「到期时刻」= 通用池窗口的重置点(用户 2026-12-12 定案):
      // 还有额度(min(5h余,周余) > 0)时取 5h/周 重置里**较近**的那个;
      // 没额度给 null(沉到本层末位)。
      //
      // ⚠️ 旧值恒为 `Date.now() + 3h`(控制台 JWT 的换新时刻),与额度无关 ——
      // 三个 sensenova 账号因此到期值完全并列,due-first 排序退化成配置序。
      expires_at: snScheduleExpiryOf(parsed),
    };
      snQuotaCache.set(username, { fetchedAtMs: Date.now(), quota });
      // ⚠️ **必须把快照写进 quotaHub.store**,否则调度器永远看不到这个号的到期
      // (2026-12-12 修)。此前这里只写 `setPoolRatios`,于是:
      //   - `table()` 里没有 `sensenova/<账号>` 这一行 → 逐账号 expires_at 丢失;
      //   - `quotaRollupOf()` 收不到 sensenova 的快照 → 连裸 `sensenova` 聚合行
      //     都不生成(对比 codearts/minimax/trae/workbuddy 都有裸键)。
      // 结果是 due-first 一律显示「到期未知(排本层末)」,改 `expires_at` 的计算
      // 完全不生效 —— 值算对了,但没进调度器的表。
      //
      // 键形状与 `quotaKey(row)` 同构(`provider/username`),`remaining`/`limit`
      // 直接沿用 pool-usage 的解析结果(它是通用池周窗口口径,与面板显示一致)。
      // 分层窗口剩余(用户 2026-12-13 定案:同到期按剩余额度平局裁决,sensenova
      // 先 5h 后周):从通用池(`pool_type === "default"`,与 ratiosOfQuota 同口径)
      // 抄进快照,经 `quotaHub.table()` 白名单透传给调度器做选号平局裁决 ——
      // 与 w5_ratio/w7_ratio 同一条通路。null = 该窗口读不到(≠ 0),调度器
      // 按「未知排已知后」处理。通用池不存在时两个字段都给 null:平局裁决
      // 退回通用 remaining 口径,而不是拿专属池(dedicated)的数字冒充。
      const generalPool = quota.pools.find((p) => p.pool_type === "default") ?? null;
      // ⚠️ **面板展示口径**（用户 2026-12-15 报「SenseNova 卡头显示 1,111,501」）：
      // `quota.remaining` = `parse_pool_usage` 的 `grant_total + 周窗口余量`
      // —— **两窗口累加**（实测 grant=0、w7=1,111,501 ⇒ 1,111,501）。
      // 用户要的是「5h/7d 里**剩余较小**的那个」（先见底的窗口才是真上限），
      // 所以这里改用 `display_window_of` 算出的窗口，与**插件路径**
      // （`panel/channels-sync.ts` 的 `pluginQuotaSnapshotOf` → `usageOf` →
      // 同一个 `display_window_of`）**算同一个数**。
      //
      // 为什么必须两边一致：两条路径写的是**同一个缓存键**
      // `sensenova/<username>`，而卡头只读这一个键 ⇒ 谁后写谁说了算。
      // 口径不一致时，卡头显示的数取决于「刷新顺序」，而不是「哪个口径对」。
      //
      // `expires_at` 同理改用**被选中窗口自己的** `reset_at`（用户 2026-12-14
      // 定案：显示「较小值 + **该值对应的**到期时间」）。
      const displayWindow = display_window_of({
        w5: generalPool?.w5_remaining !== null && generalPool?.w5_remaining !== undefined
          ? {
              remaining: generalPool.w5_remaining,
              reset_at: generalPool.w5_reset_at,
              limit: generalPool.w5_limit,
            }
          : null,
        w7: generalPool?.w7_remaining !== null && generalPool?.w7_remaining !== undefined
          ? {
              remaining: generalPool.w7_remaining,
              reset_at: generalPool.w7_reset_at,
              limit: generalPool.w7_limit,
            }
          : null,
      });
      quotaHub.set(`sensenova/${username}`, {
        fetchedAtMs: Date.now(),
        snapshot: {
          credentialKey: `sensenova/${username}`,
          // ⚠️ 展示口径的「可用」= 5h/7d 较小值（不是两窗口累加）。
          remaining: displayWindow?.remaining ?? null,
          limit: displayWindow?.limit ?? null,
          // ⚠️ 到期 = **被选中窗口自己的**重置点（与那个数同源）。
          expires_at: displayWindow?.reset_at ?? null,
          fetched_at: Math.floor(Date.now() / 1000),
          packs: [],
          error: null,
          w5_remaining: generalPool?.w5_remaining ?? null,
          w7_remaining: generalPool?.w7_remaining ?? null,
          // ⚠️ **两个窗口各自的重置时刻**(2026-12-15 用户报「额度耗尽的信息
          // 有没有附带重置时间」):限流时上游 429 body **没有时间戳也没有
          // Retry-After**(实测原文只有 `resource pool tpm exhausted` + code 8),
          // 真正的恢复时刻只存在于 pool-usage 的 `reset_at` 里。
          // 存下**两个**窗口的 reset_at ⇒ 命中限流时能按**耗尽的那个窗口**
          // 给出恢复时刻（5h 耗尽给 5h 的、7d 耗尽给 7d 的）。
          w5_reset_at: generalPool?.w5_reset_at ?? null,
          w7_reset_at: generalPool?.w7_reset_at ?? null,
        },
      });
      // 顺手把**通用池窗口比例**写进模块级表(供 chQuotaTableForScheduler 读):
      // 调度器的高消耗模型闸门按它决定要不要跳过 glm/kimi 端点。
      // ⚠️ 只在拿到 quota 时写 —— 拉取失败不动旧值(它代表「上次已知的比例」)。
      quotaHub.setPoolRatios(username, ratiosOfQuota(quota));
      snQuotaError.delete(username);
      return quota;
    } catch (err) {
      return snBail(username, `拉取积分池失败:${err instanceof Error ? err.message : String(err)}`);
    }
};

/**
 * 单账号拉积分池（续期 + 查池）。续期失败 → null（原因已写 snQuotaError）；
 * 查池失败 → null。绝不抛、绝不伪造成功。上线前已知上游接口需要控制台 JWT
 * （有效约 3h），这是它的唯一入口。
 */
const snQuotaFetch = async (username: string): Promise<SensenovaQuota | null> => {
  const renewed = await snRenewConsoleJwt(username);
  if (renewed === null) return null;
  return fetchPoolWith(username, renewed.flow, renewed.jwt);
};

/**
 * 冷却闸门拉取并等待（force 语义与 channels-sync 的 chAwaitQuota 同构）：
 * `force=true` 绕过冷却（显式刷新）；`force=false` 缓存新鲜 → 直接回缓存，
 * 不打上游（2026-12-24 用户定案「打开页面时，有 1h 内的数据不重新请求上游」），
 * 周期外才真拉。冷却内且无缓存 → 等待在途单飞，没有则如实回 null。
 */
const snAwaitQuota = async (username: string, force: boolean): Promise<SensenovaQuota | null> => {
  const now = Date.now();
  const cd = snQuotaCooldownMs();
  const cached = snQuotaCache.get(username);
  if (!force && cached && now - cached.fetchedAtMs < cd) return cached.quota;
  if (!force && now - (snQuotaGate.get(username) ?? 0) < cd) {
    if (cached) return cached.quota;
    const inflight = snQuotaInflight.get(username);
    if (inflight) return inflight;
    return null;
  }
  snQuotaGate.set(username, now);
  const p = snQuotaFetch(username).finally(() => snQuotaInflight.delete(username));
  snQuotaInflight.set(username, p);
  return p;
};

/** 冷却闸门拉取(单飞):冷却期内只试一次;status 轮询不重复打上游。
  *  冷却时长随设置 external_refresh.interval_hours(见 {@link snQuotaCooldownMs})。
  *
  * ⚠️ **续期与额度端点解耦**（2026-12-17 用户报「jwt到期没有更新」拆出续期绕过，
  * 2026-12-24 用户定案「1h 内不重新请求上游」再拆额度端点）：
  * 控制台 JWT 约 3h 寿命，而额度冷却默认 5h（用户可设 1h）。旧实现把续期绑死在
  * `snQuotaFetch` 里，续期轮**顺带查积分池**，于是周期 1h 时 JWT 每到续期点就把
  * 几分钟前刚查过的池再打一遍。现在：
  *   ① JWT 快到期（{@link jwtNeedsRenewal}，5 分钟提前量）→ **只续期**
  *     （{@link snRenewConsoleJwt}：refresh_token → 密码重登并落库），
  *     **额度端点打不打由下面的周期闸决定**（缓存新鲜就不打）；
  *   ② JWT 健康 → 走额度数据冷却（external_refresh.interval_hours）。
  * 续期仍**不受周期约束**（不然 JWT 3h 一过、冷却 5h，自动续期永远轮不上，
  * 面板只能显示「读不到额度」—— 2026-12-17 修过的老故障）。
  *
  * 防抖仍靠 `snQuotaInflight` 单飞：3 个账号状态轮询同时命中也不会并发登录
  * 同一个号；密码登录本身再走 `snSerialized` 全局串行（避免风控）。
  *
  * ⚠️ **续期失败要退避**（2026-12-17 追加）：`snSerialized` 只防并发、防不了
  * 高频（风控看频率）。续期失败时 JWT 仍过期 ⇒ 每轮 status 都命中
  * `jwtNeedsRenewal` ⇒ 每轮一次密码登录。所以失败后 `snJwtRenewFailGate`
  * 记下时刻，`SN_JWT_RENEW_FAIL_BACKOFF_MS`（5 分钟）内不再尝试；续期成功
  * 则清掉退避。退避期间不发请求，但 `snQuotaError` 仍保留上次失败原因
  * （状态里的 `last_error` 照样能看到）。
  *
  * ⚠️ 这是 fire-and-forget（调用方不 await）：内部异步读凭据，续期/拉取都吞
  * 异常（snQuotaFetch 承诺不抛），绝不让状态轮询 500。 */
const snMaybeFetchQuota = (username: string): void => {
  const run = async (): Promise<void> => {
    const now = Date.now();
    const cooldownMs = snQuotaCooldownMs();
    const cached = snQuotaCache.get(username);
    // ① 先判 JWT：快到期/已到期 ⇒ 这是**续期**请求。
    const cred = await snCred(username).catch(() => null);
    const rawJwt = cred?.raw?.console_jwt;
    const jwtForCheck = typeof rawJwt === "string" ? rawJwt : null;
    const needsRenewal = jwtNeedsRenewal(jwtForCheck, Math.floor(now / 1000));
    // ② 续期失败的退避：窗口内不再尝试（这是给「续期路径」单独加的闸，
    //    与下面 ③ 的额度冷却互不影响 —— 续期失败不等于额度数据有问题）。
    if (needsRenewal) {
      const failedAt = snJwtRenewFailGate.get(username) ?? 0;
      if (now - failedAt < SN_JWT_RENEW_FAIL_BACKOFF_MS) return;
      // 2026-12-24 用户定案：**只续期、不查额度端点**。续期成功（或本就无需
      // 续期）就落到下面的额度冷却按周期决定打不打池；续期失败则本轮到此为止
      //（额度端点也不打，失败原因已在 snQuotaError 里）。
      const renewed = await snRenewConsoleJwt(username).catch(() => null);
      if (renewed === null) {
        snJwtRenewFailGate.set(username, Date.now());
        return;
      }
      snJwtRenewFailGate.delete(username);
    }
    // ③ 额度端点冷却（external_refresh.interval_hours）：缓存新鲜就不打上游。
    if (cached && now - cached.fetchedAtMs < cooldownMs) return;
    if (now - (snQuotaGate.get(username) ?? 0) < cooldownMs) {
      if (cached) return;
      const inflight = snQuotaInflight.get(username);
      if (inflight) return;
      return;
    }
    snQuotaGate.set(username, now);
    if (!snQuotaInflight.has(username)) {
      const p = snQuotaFetch(username)
        // 续期结果 → 更新退避闸门：成功清掉（下次 JWT 过期可立即续），
        // 失败记下时刻（5 分钟内不再尝试）。只在「需要续期」的轮次记失败 ——
        // JWT 健康的常规额度补拉失败不该闸住续期。
        .then((quota) => {
          if (quota !== null) snJwtRenewFailGate.delete(username);
          else if (needsRenewal) snJwtRenewFailGate.set(username, Date.now());
          return quota;
        })
        .finally(() => snQuotaInflight.delete(username));
      snQuotaInflight.set(username, p);
    }
  };
  // fire-and-forget：内部全链路吞异常，这里兜一层只为绝对不让轮询抛。
  void run().catch(() => undefined);
};

/** 登录:密码为空 → 400 文案;登录 401 →「登录失败:…」;
 *  其他 →「登录异常:Type: …」;登录成功才存密码(输错不覆盖);
 *  fetchKey=true 时抓 key,JWT 尽力落库(失败不阻断)。串行化,不并发登录。 */
const snLogin = async (
  account: string,
  username: string,
  password: string,
  fetchKey = true,
): Promise<ApiResult> => {
  const user = snUserOf(username || account);
  if (!user || !password) {
    return { ok: false, message: "账号与密码均为必填(密码不回显)" };
  }
  const t0 = Date.now();
  // ⚠️ 入口即写「开始时刻」:登录/自动续期进行中,refresh.running 已为 true,
  // 页面「已用 Ns」要能从本轮开始计时 —— 旧实现只在 record()(结束)才写,
  // 进行中读到 null → 「刷新计时一直 0.0 秒」。
  snLedger.startedAtMs = t0;
  const record = (ok: boolean, result: string, message: string, totalKeys?: number) => {
    const now = Date.now();
    snLedger.startedAtMs = t0;
    snLedger.lastRunAtMs = now;
    snLedger.lastElapsedS = Math.round(((now - t0) / 1000) * 10) / 10;
    snLedger.lastOk = ok;
    snLedger.lastError = ok ? null : message;
    snLedger.result = result;
  };
  // ⚠️ 2026-12-18 用户定案「至少不再尝试登录」:冻结期间**手动**入口也不打
  // `/nova/login` —— 「以为只冻了自动、手动照打」正是风控加深的来源。解冻 =
  // 把 SENSENOVA_LOGIN_STATE.frozen 改回 false。
  if (SENSENOVA_LOGIN_STATE.frozen) {
    const frozenMsg = "登录已冻结：上游风控中，暂不自动登录（解冻后重试）";
    record(false, "login:frozen", frozenMsg);
    return { ok: false, message: frozenMsg };
  }
  try {
    const flow = await snSerialized(async () => {
      const f = new SensenovaAuthFlow();
      await f.login(account, user, password); // 失败在此抛(不落密码)
      return f;
    });
    await snStorePassword(user, password); // 登录成功才写库
    // 控制台 JWT 尽力落库(额度查询要它;存失败不阻断登录)
    const jwt = flow.jwtFor(account);
    if (jwt) {
      try {
        await snStoreConsoleJwt(user, jwt);
      } catch {
        /* 仅警告,不让登录失败 */
      }
    }
    // refresh_token 一并落库:控制台 JWT 只有约 3 小时有效期,有了它就能
    // **不用密码**续期(用户不必把明文密码留在机器上)。
    const refreshToken = flow.refreshTokenFor(account);
    if (refreshToken) {
      try {
        await snStoreConsoleRefreshToken(user, refreshToken);
      } catch {
        /* 仅警告 */
      }
    }
    if (!fetchKey) {
      record(true, "登录成功(按要求未抓取 API key)", "登录成功(按要求未抓取 API key)");
      return { ok: true, account, username: user, logged_in: true, key_updated: false, has_password: true, message: "登录成功(按要求未抓取 API key)" };
    }
    try {
      // ⚠️ 用 ensure_api_key 而不是 fetch_api_key:账号下**一把 key 都没有**
      // 时(新号 / 全被删)直接新建一把,而不是报「抓 key 失败」让用户手动去
      // 控制台点一下 —— 2026-10-26 用户 m16204 定案的自愈路径。
      const { apiKey, total, created } = await flow.ensure_api_key(account);
      await snStoreKey(user, apiKey);
      const message = created
        ? `登录成功,账号下没有可用 API key,已自动新建 1 把(现共 ${total} 把)`
        : `登录成功,已抓取 API key(账号下共 ${total} 把)`;
      record(true, message, message, total);
      void snQuotaFetch(user); // 登录后立即刷新额度(绕过冷却闸门)
      return { ok: true, account, username: user, logged_in: true, key_updated: true, total_keys: total, has_password: true, message };
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      const message =
        e instanceof UpstreamError
          ? `登录成功,但抓 API key 失败:${detail}`
          : `登录成功,但抓 key 异常:${e instanceof Error ? e.constructor.name : typeof e}: ${detail}`;
      record(false, message, message);
      return { ok: false, account, username: user, logged_in: true, key_updated: false, has_password: true, message };
    }
  } catch (e) {
    const detail = e instanceof Error ? e.message : String(e);
    let message: string;
    if (e instanceof UpstreamError && e.kind === "auth") {
      // core 的 auth 错误消息自带「登录失败:」前缀,剥掉避免重复
      message = `登录失败:${detail.replace(/^登录失败[:：]\s*/, "")}`;
    } else {
      message = `登录异常:${e instanceof Error ? e.constructor.name : typeof e}: ${detail}`;
    }
    record(false, message, message);
    return { ok: false, account, username: user, logged_in: false, key_updated: false, has_password: false, message };
  }
};

  const methods = {
    // ── SenseNova 登录与账号管理(/sensenova/login、/refetch-key、/accounts)──
    /**
     * SenseNova 账号列表(对齐 `GET /sensenova/accounts`)。
     *
     * 凭据投影,**无明文**。
     */
    async getSensenovaAccounts(): Promise<{ accounts: SensenovaAccountRow[]; count: number }> {
      const creds = await ctx.vault.list("sensenova").catch(() => []);
      const accounts: SensenovaAccountRow[] = [];
      for (let i = 0; i < creds.length; i += 1) {
        const username = snUserOf(creds[i].username);
        const full = await ctx.vault.get("sensenova", creds[i].username);
        const secret = await ctx.vault.secret("sensenova", creds[i].username);
        accounts.push({
          index: i,
          account: username,
          username,
          // D2/D6:没有停用开关;不可用 = 删这一行
          enabled: true,
          has_key: Boolean(secret),
          key_hint: fpOf(secret),
          has_password: Boolean(full?.refreshSecret),
        });
      }
      return { accounts, count: accounts.length };
    },
    async getSensenovaStatus(): Promise<SensenovaStatus> {
      const pid = "sensenova";
      const pdef = ctx.registry.getProvider(pid);
      const creds = await ctx.vault.list(pid);
      const configAccounts = ctx.registry.listAccounts(pid);
      const enabledByRef = new Map(
        configAccounts.map((a) => [a.credentialRef, ctx.accountOverlay.get(a.credentialRef) ?? a.enabled]),
      );
      const lastDay = deps.lastStatsDay();
      const snRows = lastDay ? ctx.db.statsDaily.range(lastDay, lastDay).filter((r) => r.provider === pid) : [];
      let requests = 0, fails = 0, prompt = 0, completion = 0, cached = 0;
      let latencySum = 0, ttftSum = 0, ttftReq = 0;
      for (const r of snRows) {
        requests += r.requests;
        fails += r.fails;
        prompt += r.prompt_tokens;
        completion += r.completion_tokens;
        cached += r.cached_tokens;
        latencySum += r.latency_sum_ms;
        ttftSum += r.ttft_sum_ms;
        ttftReq += r.ttft_requests;
      }
      const genMs = latencySum - ttftSum;
      const nowS = wallNow();
      const leases = ctx.ledger.detail();
      const accounts: SensenovaAccount[] = [];
      for (let i = 0; i < creds.length; i++) {
        const cred = creds[i];
        const secret = await ctx.vault.secret(pid, cred.username);
        const full = await ctx.vault.get(pid, cred.username);
        const hasPassword = Boolean(full?.refreshSecret);
        const enabled = enabledByRef.get(cred.key) ?? true;
        const inflight = leases.filter((l) => l.endpointId.endsWith(`@${pid}/${cred.username}`)).length;
        // 冷却:该账户任意端点冷却即算
        let cooling = false;
        let cooldownRemaining: number | null = null;
        let lastError: string | null = null;
        let lastKind: string | null = null;
        let lastUsedAt: number | null = null;
        for (const mv of deps.realModelMap(pid).values()) {
          const epId = endpointIdOf(pid, mv.model, cred.username);
          const rec = ctx.health.get(epId);
          if (rec.cooldownUntil > 0 && rec.cooldownUntil > nowS) {
            cooling = true;
            const rem = Math.round((rec.cooldownUntil - nowS) * 10) / 10;
            if (cooldownRemaining === null || rem > cooldownRemaining) cooldownRemaining = rem;
          }
          if (rec.lastError) {
            lastError = rec.lastError || null;
            lastKind = rec.lastKind || null;
          }
          if (rec.updatedAt > 0 && (lastUsedAt === null || rec.updatedAt * 1000 > lastUsedAt)) {
            lastUsedAt = Math.round(rec.updatedAt * 1000);
          }
        }
        // 额度:读内存缓存(冷却期内不重复打上游);缺/旧时后台按冷却闸门补拉。
        // 「旧」的判据与闸门同一个来源(设置 external_refresh.interval_hours),
        // 否则会出现「页面标着过期、闸门却还拦着不拉」的自相矛盾。
        const q = snQuotaCache.get(cred.username);
        const quotaStale = q !== undefined && Date.now() - q.fetchedAtMs > snQuotaCooldownMs();
        // ⚠️ 每轮状态轮询都要调 snMaybeFetchQuota（2026-12-17）：它内部先判 JWT
        // 快到期就绕过冷却续期。旧实现只在这行「q 缺/旧」时才调 —— 那等于把
        // JWT 续期又绑回额度新鲜度：额度刚刷过（<5h）但 JWT 快过期时根本不会
        // 进 snMaybeFetchQuota ⇒ 续期永远不会提前发生。现在无条件调用，由
        // snMaybeFetchQuota 自己判「JWT 续期（绕过冷却）」还是「额度补拉（守冷却）」。
        snMaybeFetchQuota(cred.username);
        accounts.push({
          account: cred.username,
          username: cred.username,
          enabled,
          key_hint: fpOf(secret),
          has_password: hasPassword,
          has_key: secret !== null,
          slots: 0,
          inflight,
          inflight_is_pool_total: null,
          parallel_cap: null,
          // ⚠️ 成功率恒 100%(用户 m11736):失败请求不再进统计 → `requests` 本身就是
          // 成功数,再算「成功数 / 总数」没有意义。字段保留是为了契约兼容,
          // 值不再有信息量 —— 面板也不再展示它。
          success_rate: requests > 0 ? 100 : null,
          avg_ttft_ms: ttftReq > 0 ? round1(ttftSum / ttftReq) : null,
          avg_tps: completion > 0 && genMs > 0 ? round1(completion / (genMs / 1000)) : null,
          cache_hit_rate: prompt > 0 ? Math.min(1, cached / prompt) : null,
          requests,
          // 同 success_rate:失败请求不进统计,这里恒 0(历史行可能仍是旧值,不再展示)
          errors: 0,
          cooling,
          cooldown_remaining_s: cooldownRemaining,
          // ⚠️ 续期/额度拉取失败（snQuotaError）也要进 last_error（2026-12-17）：
          // 它不是端点冷却，但用户得看得见「JWT 到期续期失败」的真实原因，
          // 否则面板只显示旧额度 + 无错误，看起来像「啥都没发生」。
          last_error: lastError ?? snQuotaError.get(cred.username) ?? null,
          last_error_kind: lastKind,
          last_used_at: lastUsedAt,
          quota: q?.quota ?? null,
          quota_stale: quotaStale,
        });
      }
      return {
        accounts,
        pool: null,
        base_url: pdef?.baseUrl ?? null,
        refresh: {
          // 登录队列在跑,或「刷新」在跑 —— 两者都是这一行状态要反映的忙碌态。
          running: snLoginState.running > 0 || snRefreshState.running > 0,
          started_at_ms: snLedger.startedAtMs,
          last_run_at_ms: snLedger.lastRunAtMs,
          last_elapsed_s: snLedger.lastElapsedS,
          last_ok: snLedger.lastOk,
          last_error: snLedger.lastError,
          result: snLedger.result,
          count: snLedger.lastRunAccounts.length,
          last_run_accounts: snLedger.lastRunAccounts,
        },
        auto_refresh: null,
        uptime_s: Math.round(((Date.now() - ctx.startedAtMs) / 1000) * 10) / 10,
        note: null,
      };
    },
    /**
     * SenseNova「刷新」—— 页面那个按钮以前只 `load()` 本地库(所以「刷了没反应」)。
     * 现在真干两件事(都是**不烧额度**的元数据/控制台接口):
     *   ① 上游模型目录:`token.sensenova.cn/v1/models`(API key 认证)→ 落 db.real_model;
     *   ② 积分池:force=true 清空冷却闸门重拉(JWT 过期且已存密码 → 串行免登录
     *      续期再拉);force=false(打开页面的自动路径)守 external_refresh.interval_hours
     *      周期 —— 缓存新鲜就回缓存、不打上游(2026-12-24 用户定案)。
     */
    async sensenovaRefresh(
      _force?: boolean,
      segments?: { catalog?: boolean; quota?: boolean },
    ): Promise<ApiResult> {
      const pid = "sensenova";
      const force = _force !== false;
      // 2026-11-08 用户定案:**刷新语义拆干净** ——
      //   - 页面「全部刷新」只刷积分余额 → `{ catalog: false }`;
      //   - 模型目录那一段归「刷新模型列表」按钮 → `{ quota: false }`。
      // 两者都不传 = 老行为(目录 + 积分池),仅供旧调用方使用。
      const wantCatalog = segments?.catalog !== false;
      const wantQuota = segments?.quota !== false;
      const t0 = Date.now();
      // 入口即写「开始时刻」:sensenovaRefresh 进行中状态轮询就能读到它,
      // 页面「已用 Ns」从本轮开始计时(旧实现结束时才写 lastRunAtMs,进行中
      // 读到旧值/null → 「刷新计时一直 0 秒」)。
      snLedger.startedAtMs = t0;
      /**
       * 统一落账 —— **每条出口都必须过这里**。
       *
       * 以前只有「跑完循环」那一条出口写账:中途抛错(或账号池读不出来)就直接
       * 冒出去变成 500,账本停在上一轮 / 初始值。页面读回执时看到的是「尚未
       * 刷新」,用户看到的是「刷了等于没刷」。
       */
      const record = (ok: boolean, message: string, rows: RefreshAccountRow[]): ApiResult => {
        const elapsed = Math.round(((Date.now() - t0) / 1000) * 10) / 10;
        snLedger.lastRunAtMs = Date.now();
        snLedger.lastElapsedS = elapsed;
        snLedger.lastOk = ok;
        snLedger.lastError = ok ? null : message;
        snLedger.result = `${ok ? "成功" : "失败"}:${message}`;
        snLedger.lastRunAccounts = rows;
        return { ok, provider: pid, count: rows.length, message, accounts: rows };
      };

      let creds: { username: string }[];
      try {
        creds = await ctx.vault.list(pid);
      } catch (err) {
        return record(false, `读取账号池失败:${err instanceof Error ? err.message : String(err)}`, []);
      }
      if (creds.length === 0) {
        return record(false, "SenseNova 下没有账号,无法刷新", []);
      }
      snRefreshState.running += 1;
      const rows: RefreshAccountRow[] = [];
      const catalogErrs: string[] = [];
      const quotaErrs: string[] = [];
      let catalogCount = 0;
      let catalogWarn = "";
      let quotaOk = 0;
      try {
        const pdef = ctx.registry.getProvider(pid);
        for (let i = 0; i < creds.length; i++) {
          const username = creds[i].username;
          // ⓪ 自愈前置:没有 key / key 失效 → 先建一把(用户 m16204)。
          //    只在这一轮刷新开始时判一次,不每个账号反复探。
          //    ⚠️ 逐账号兜住异常:补 key 会把登录/建 key 串起来,其中任一步抛错
          //    都不该让整轮刷新中断(那会让后面账号一个都不刷,还没回执)。
          //    ⚠️ 只在**要拉目录**时才补 key:补 key 是目录的前提,与积分池无关。
          try {
            const preCred = wantCatalog ? await ctx.vault.get(pid, username) : null;
            if (wantCatalog && !preCred?.secret?.trim()) {
              const rep = await snRepairKey(username, "账号下没有 API key");
              if (rep.ok) {
                // 修好了:清掉这个账号的目录缓存(它可能是「没密钥」的旧失败态)
                deps.chCatalogCache.delete(`${pid}/${username}`);
                deps.chCatalogGate.delete(`${pid}/${username}`);
              } else {
                catalogErrs.push(`${username}:${rep.message}`);
              }
            }
          } catch (err) {
            catalogErrs.push(`${username}:自动补 key 失败:${err instanceof Error ? err.message : String(err)}`);
          }
          // ① 模型目录(第一个能拉到的账号即可 —— 目录是账号无关的)
          //    ⚠️ `{ catalog: false }`(页面「全部刷新」)时整段跳过:那条路只刷积分池。
          if (wantCatalog) try {
            const res = await deps.chAwaitCatalog(pid, username, force);
            catalogCount = Math.max(
              catalogCount,
              deps.mergeCatalog(pid, res.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid),
            );
            if (catalogWarn === "" && res.warnings.length > 0) catalogWarn = res.warnings[0];
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            // key 被判无效(401/403)→ 建新的再试一次。别的状态不重试:
            // 429 是限流、5xx 是上游抖,换了 key 也一样。
            const authFailed = /401|403|Unauthorized|Forbidden|invalid.*key|没有可用密钥/i.test(detail);
            if (authFailed) {
              try {
                const rep = await snRepairKey(username, detail);
                if (rep.ok) {
                  const res2 = await deps.chAwaitCatalog(pid, username, true);
                  catalogCount = Math.max(
                    catalogCount,
                    deps.mergeCatalog(pid, res2.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid),
                  );
                } else {
                  catalogErrs.push(`${username}:${rep.message}`);
                }
              } catch (err2) {
                catalogErrs.push(
                  `${username}:重建 key 后仍失败:${err2 instanceof Error ? err2.message : String(err2)}`,
                );
              }
            } else {
              catalogErrs.push(`${username}:${detail}`);
            }
          }
          // ② 积分池（force 决定守不守冷却闸门）。
          //   - force=true（用户点「全部刷新」）：清闸门真拉 —— 冷却只该约束
          //     自动刷新，不能拦手动的。
          //   - force=false（打开渠道页 / 展开的 auto 路径）：**冷却闸内直接回
          //     缓存快照，不打上游**（2026-12-24 用户定案「打开页面时，有 1h 内
          //     的数据不重新请求上游」）—— 旧实现这里无视 force，每轮都清闸
          //     重打积分池。
          // ⚠️ 同样逐账号兜住：`snQuotaFetch` 自己承诺不抛，但它的**调用方**（落库、
          //    读凭据）会;一个账号炸掉不该连累剩下的账号与整轮回执。
          // ⚠️ `{ quota: false }`（页面「刷新模型列表」）时整段跳过。
          let quota: SensenovaQuota | null = null;
          if (wantQuota) {
            try {
              if (force) snQuotaGate.delete(username);
              quota = await snAwaitQuota(username, force);
              if (quota === null) quotaErrs.push(`${username}:${snQuotaError.get(username) ?? "未拉取到"}`);
            } catch (err) {
              const detail = err instanceof Error ? err.message : String(err);
              quotaErrs.push(`${username}:拉取积分池异常:${detail}`);
              snQuotaError.set(username, detail);
            }
            if (quota !== null) quotaOk += 1;
          }
          const full = await ctx.vault.get(pid, username).catch(() => null);
          rows.push({
            index: i,
            account: `sensenova/${username}`,
            username,
            uid: strOf(full?.raw ?? {}, "uid"),
            region: strOf(full?.raw ?? {}, "region"),
            has_refresh_token: Boolean(full?.refreshSecret),
            token_expires_at_ms: null,
            needs_refresh: false,
            status: !wantQuota || quota ? "ok" : "failed",
            message: !wantQuota
              ? "仅刷新模型目录(未动积分池)"
              : quota
                ? `积分池已刷新(${quota.pools.length} 个池)`
                : (snQuotaError.get(username) ?? "积分池未拉取到"),
          });
        }
      } catch (err) {
        // 兜底:没预料到的异常(取不到 provider / 注册表投影失败 / 上游抛了没
        // 接住的错)也要落成一条**回执**,不能冒到路由变成 500 —— 那样页面连
        // 失败原因都拿不到,note 只能退回陈旧值。
        catalogErrs.push(`刷新中断:${err instanceof Error ? err.message : String(err)}`);
      } finally {
        snRefreshState.running -= 1;
      }
      const parts: string[] = [];
      // 只报**这次真做了的**那几段:同时上屏「模型目录」和「积分池」会让
      // 「全部刷新」看起来也刷了目录(2026-11-08 拆分语义后不许再这么写)。
      if (wantCatalog) {
        parts.push(
          catalogCount > 0
            ? `模型目录:上游 ${catalogCount} 个,已写入库${catalogWarn ? `(降级:${catalogWarn})` : ""}`
            : `模型目录:未拉到(${catalogErrs[0] ?? "无可用密钥"})`,
        );
      }
      if (wantQuota) {
        parts.push(
          quotaOk > 0 ? `积分池:${quotaOk}/${creds.length} 个账号` : `积分池:未拉到(${quotaErrs[0] ?? "无账号"})`,
        );
      }
      const message = parts.join("; ") || "未指定刷新内容";
      const ok = (wantCatalog && catalogCount > 0) || (wantQuota && quotaOk > 0);
      return record(ok, message, rows);
    },
    async getSensenovaModels(): Promise<SensenovaCatalogRow[]> {
      const pid = "sensenova";
      // ⚠️ 与渠道页同一口径:上游目录 ∪ 已登记(deps.mergedChannelModels)。
      // 以前只读 deps.realModelMap(已登记),刷新拉到的上游新模型永远不出现
      // (「刷新不会更新模型列表」)—— 现在目录里未登记行也显示,勾选 = 登记。
      return deps.mergedChannelModels(pid).map((m) => ({
        id: m.id,
        name: m.name,
        context_window: m.context_window,
        max_output: m.max_output,
        input_modalities: m.vision ? ["text", "image"] : ["text"],
        vision_upstream: m.default_vision ?? m.vision,
        vision: m.vision,
        registered: m.registered,
        available: m.available,
      }));
    },
    async setSensenovaExposure(provider: string, model: string, exposed: boolean): Promise<ApiResult> {
      const pid = String(provider ?? "").trim();
      const mid = String(model ?? "").trim();
      if (!pid || !mid) return { ok: false, message: "provider/model 不能为空" };
      const mv = deps.modelViewOf(pid, mid);
      if (!mv) return { ok: false, message: `未知模型 ${pid}/${mid}` };
      // 与 setModelExposure 同语义:exposed=true ⇔ hidden=0,真写 db.real_model.hidden。
      ctx.db.realModel.update({ provider: pid, model: mid, hidden: exposed ? 0 : 1 });
      ctx.syncRegistry();
      return {
        ok: true,
        message: exposed ? `已暴露 ${pid}/${mid}` : `已隐藏 ${pid}/${mid}`,
        changed: [`${pid}/${mid}`],
      };
    },
    async sensenovaLogin(
      account: string,
      username: string | null,
      password: string,
      fetchKey = true,
    ): Promise<ApiResult> {
      if (typeof fetchKey !== "boolean") fetchKey = true;
      const user = snUserOf((username != null && username !== "") ? username : String(account ?? ""));
      return snLogin(String(account ?? ""), user, String(password ?? ""), fetchKey);
    },
    async sensenovaSavePassword(account: string, username: string, password: string): Promise<ApiResult> {
      const user = snUserOf(String(username || account || ""));
      if (!user) return { ok: false, message: "账号与密码均为必填(密码不回显)" };
      // 保证有一行(INSERT ON CONFLICT DO NOTHING 语义)
      await ctx.vault.put({ provider: "sensenova", username: user });
      await snStorePassword(user, String(password ?? ""));
      await deps.syncSensenovaPool(ctx.vault);
      const hasPassword = Boolean(password);
      const message = hasPassword ? "已保存密码(未登录)" : "空密码不写入,未清除已有密码";
      snLedger.lastRunAtMs = Date.now();
      snLedger.result = message;
      return {
        ok: true,
        account: `sensenova/${user}`,
        username: user,
        has_password: hasPassword,
        message,
      };
    },
    async sensenovaRefetchKey(account: string): Promise<ApiResult> {
      const user = snUserOf(String(account ?? ""));
      if (!user) return { ok: false, message: "缺少账号" };
      const cred = await ctx.vault.get("sensenova", user);
      if (!cred?.refreshSecret && !cred?.raw?.console_refresh_token) {
        const msg = "该账号既没有保存密码也没有续期凭证,无法免登录重抓 —— 请点「登录并抓 key」输一次密码(之后会存下来,以后重抓与刷新都不再需要手输)";
        snLedger.lastRunAtMs = Date.now();
        snLedger.lastOk = false;
        snLedger.lastError = msg;
        snLedger.result = msg;
        return {
          ok: false,
          account: `sensenova/${user}`,
          has_key: cred?.secret != null,
          key_updated: false,
          message: msg,
        };
      }
      // ⚠️ 走自愈链而不是「无脑重登」:先探现有 key 还灵不灵。
      // 有效 → 不动(白跑一次登录只会触发风控);无效/缺失 → 建新的并删掉失效那把。
      const r = await snRepairKey(user, "手动重抓");
      snLedger.lastRunAtMs = Date.now();
      snLedger.lastOk = r.ok;
      snLedger.lastError = r.ok ? null : r.message;
      snLedger.result = r.message;
      return {
        ok: r.ok,
        account: `sensenova/${user}`,
        has_key: true,
        key_updated: r.created || r.dropped.length > 0,
        message: r.message,
      };
    },
    async sensenovaAddAccount(username: string, password?: string, apiKey?: string): Promise<ApiResult> {
      const user = snUserOf(String(username ?? ""));
      if (!user) return { ok: false, message: "缺少用户名" };
      const key = String(apiKey ?? "").trim();
      const pwd = String(password ?? "");
      // 建行 + 存 key/密码(账号 upsert 语义)。
      await ctx.vault.put({
        provider: "sensenova",
        username: user,
        ...(key ? { secret: key } : {}),
      });
      await snStorePassword(user, pwd);
      await deps.syncSensenovaPool(ctx.vault);
      const saved = {
        ok: true,
        created: true,
        account: `sensenova/${user}`,
        username: user,
        has_password: Boolean(pwd),
        has_key: Boolean(key),
        key_hint: key ? fpOf(key) : null,
      };
      // 给了密码就顺带登录并抓 key(payload.login===True 的语义);
      // 登录失败不整单失败:「账号已保存,但登录失败:…」。
      if (pwd) {
        const login = await snLogin(`sensenova/${user}`, user, pwd, true);
        if (login.ok) {
          return { ...saved, ...login, login_ok: true, logged_in: true, has_password: true };
        }
        return {
          ...saved,
          login_ok: false,
          logged_in: false,
          message: `账号已保存,但${login.message ?? "登录失败"}`,
        };
      }
      return { ...saved, login_ok: false, logged_in: false };
    },
    async sensenovaRemoveAccount(account: string): Promise<ApiResult> {
      const user = snUserOf(String(account ?? ""));
      if (!user) return { ok: false, message: "缺少用户名" };
      const models = ctx.db.realModel.listByProvider("sensenova").length;
      const removed = await ctx.vault.remove("sensenova", user);
      await deps.syncSensenovaPool(ctx.vault);
      const accountsLeft = (await ctx.vault.list("sensenova")).length;
      // 清掉该账号的内存额度缓存/闸门。
      snQuotaCache.delete(user);
      snQuotaGate.delete(user);
      snQuotaInflight.delete(user);
      const message = removed
        ? `已删除 sensenova/${user};该渠道 ${models} 个真实模型各少一个端点(端点 = 真实模型 × 凭据行,D5)。`
        : `sensenova/${user} 没有凭据行,未删除`;
      return {
        ok: removed,
        account: user,
        count: accountsLeft,
        removed_endpoints: models,
        message,
      };
    },
    /**
     * 渠道卡折叠态的**缓存读数**(不打上游、不补拉):`snQuotaCache` 里有什么
     * 就返回什么。没拉过的账号不在结果里(卡头显示「未采集」)。
     */
    sensenovaQuotaCached(): Array<{ username: string; fetchedAtMs: number; quota: SensenovaQuota }> {
      const out: Array<{ username: string; fetchedAtMs: number; quota: SensenovaQuota }> = [];
      for (const [username, entry] of snQuotaCache) out.push({ username, ...entry });
      return out;
    },
  };

  /**
   * 单账号额度探针(2026-12-12):给 `syncAllQuota` 的 warmup 门用。
   *
   * 为什么必须暴露:`runQuotaSegment` 只认 `CH_QUOTA_PROVIDERS` 里的渠道,
   * sensenova 原先不在其中 —— 重启后 warmup 门刷不到它,到期恒 null,
   * `due-first` 把它沉到末位(实测第一条请求打到积分已耗尽的 codearts 吃 400)。
   *
   * 与 `sensenovaQuotaCached()` 的区别:那个只读缓存不打上游;这个**真的去拉**
   * (走 `snQuotaFetch`,含 JWT 过期自动续期)。失败返回带 error 的快照而不抛错 ——
   * 额度探针失败不该升级成请求失败。
   */
  const probeQuota = async (username: string): Promise<QuotaSnapshot | null> => {
    const quota = await snQuotaFetch(username);
    if (quota === null) {
      const err = snQuotaError.get(username) ?? "额度未知";
      return {
        credentialKey: `sensenova/${username}`,
        remaining: null,
        limit: null,
        expires_at: null,
        fetched_at: Math.floor(Date.now() / 1000),
        packs: [],
        error: err,
      };
    }
    // `quotaHub.set()` 已在 `fetchPoolWith` 里写过(带 remaining/limit);
    // 这里返回同一份数据供 `runQuotaSegment` 判「有没有到期」。
    const general = quota.pools.find((p) => p.pool_type === "default");
    // ⚠️ **展示口径**（用户 2026-12-15 报「卡头显示 1,111,501」）：与
    // `fetchPoolWith` 写进 `quotaHub` 的那一份**保持一致** —— 「5h/7d 较小值
    // + 该窗口自己的 reset_at」。这里若还回 `quota.remaining`（两窗口累加），
    // `runQuotaSegment` 判「有没有到期」用的就是另一套口径，两处对不上。
    const displayWindow = display_window_of({
      w5: general?.w5_remaining !== null && general?.w5_remaining !== undefined
        ? {
            remaining: general.w5_remaining,
            reset_at: general.w5_reset_at,
            limit: general.w5_limit,
          }
        : null,
      w7: general?.w7_remaining !== null && general?.w7_remaining !== undefined
        ? {
            remaining: general.w7_remaining,
            reset_at: general.w7_reset_at,
            limit: general.w7_limit,
          }
        : null,
    });
    return {
      credentialKey: `sensenova/${username}`,
      remaining: displayWindow?.remaining ?? null,
      limit: displayWindow?.limit ?? null,
      expires_at: displayWindow?.reset_at ?? null,
      fetched_at: Math.floor((quota.fetched_at ?? Date.now()) / 1000),
      packs: [],
      error: null,
      // 分层窗口剩余(调度器平局裁决用):两窗口各一份,不参与展示口径的取小。
      w5_remaining: general?.w5_remaining ?? null,
      w7_remaining: general?.w7_remaining ?? null,
      // 两窗口各自的重置时刻(限流时给出恢复时刻用,见 quotaHub.set 处的注释)。
      w5_reset_at: general?.w5_reset_at ?? null,
      w7_reset_at: general?.w7_reset_at ?? null,
    };
  };

/** 连接器要的额度查询(读缓存快照,不打上游)。 */
const poolAvailableOf = (username: string, model: string): boolean | null =>
  snQuotaAvailableOf(snQuotaCache.get(username)?.quota, model);

/** 连接器要的「恢复到何时」查询(读缓存快照,不打上游)。 */
const poolResetHintOf = (username: string, model: string): number | null =>
  snQuotaResetHintOf(snQuotaCache.get(username)?.quota, model);

  return { snRepairKey, probeQuota, poolResetHintOf, poolAvailableOf, methods };
}
