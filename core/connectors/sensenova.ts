/**
 * SenseNova 连接器 —— 协议要点。
 *
 * 这个文件现在只剩**连接器本体**（`SensenovaAdapter`）。原来 1798 行的实现按职责
 * 拆成了四个文件（重构第九刀），本文件仍 re-export 其余三组的全部符号，所以
 * `import ... from "./sensenova.js"` 的老写法一行都不用改：
 *
 * | 文件 | 职责 |
 * | --- | --- |
 * | `sensenova-usage.ts` | 429 归因、可计费 token 折算、pool-usage 解析、JWT 到期（纯函数） |
 * | `sensenova-auth.ts` | OAuth2 + PKCE + JWE 登录、JWT 刷新、API key 的列出/新建/删除/替换 |
 * | `sensenova-pool.ts` | 账号池运行时与钉连接（`SensenovaAccountRuntime` / `SensenovaAccountPool`） |
 * | 本文件 | `SensenovaAdapter`：把池 + 传输接到连接器契约上 |
 *
 * ## 认证流程（细节在 sensenova-auth.ts）
 * 1. PKCE S256：verifier = base64url(random 32), challenge = base64url(sha256(verifier 字符串的 ASCII))
 * 2. 密码 JWE：RSA-OAEP(SHA-1!) + A256GCM
 * 3. 登录：GET OIDC_AUTH → 跟随重定向 → 拿 login_challenge → POST iam/login with JWE password
 *    → 跟随重定向 → 拿 code → POST OIDC_TOKEN with code_verifier → JWT(3h)
 * 4. apiKeys：GET IAM_BASE/iam/idp/v1/apiKeys with Bearer console JWT → 找 enabled + api_key
 *
 * ## 连接器
 * - `Authorization: Bearer <api_key>`（从池中选择）
 * - 端点：`/chat/completions`, 恒走 SSE
 *
 * ## 429 双码（归因逻辑在 sensenova-usage.ts）
 * - code=8 → ATTR_RPM（账号级限流）
 * - code=429003 → ATTR_SHARED（上游共享容量）
 *
 * ⚠️ 两种归因都**不换号**：一次请求只用拿到的那一个账号（用户 m23215 定案，
 * 见 {@link SensenovaAdapter} 类注释）。
 */

import {
  AuthConnector,
  ConnectorCredentials,
  RequestDecoration,
  TokenState,
  UpstreamError,
  upstreamRawResponse,
} from "./types.js";
import {
  ATTR_ENTITLEMENT,
  ATTR_RPM,
  ATTR_SHARED,
  POOL_EXHAUSTED,
  POOL_SATURATED,
  billable_tokens,
  classify_rate_limit,
} from "./sensenova-usage.js";
import {
  BILLABLE_WINDOW_S,
  COOLDOWN_ON_HOLD,
  DEFAULT_QUOTA_EXHAUST_MS,
  MAX_HOLD_DELAY_S,
  SensenovaAccountPool,
  SensenovaAccountRuntime,
  WINDOW_RETRY_BACKOFF_S,
  pinnedPostJson,
  sensenovaKeyFingerprint,
  sensenovaSnippet,
} from "./sensenova-pool.js";
import { resetAtOf } from "./openai-compat.js";
import type { SensenovaAccount } from "./sensenova-pool.js";
export {
  ATTR_ENTITLEMENT,
  ATTR_RPM,
  ATTR_SHARED,
  ATTR_UNKNOWN,
  CODE_RPM_RE,
  CODE_SHARED_RE,
  DEFAULT_BASE_URL,
  FLASH_LITE_MODEL_RE,
  PLATFORM_BASE,
  POOL_EXHAUSTED,
  POOL_SATURATED,
  POOL_USAGE_URL,
  billable_tokens,
  classify_rate_limit,
  display_window_of,
  intRound,
  isFlashLiteModel,
  jwt_expiry_epoch_s,
  modelPoolOf,
  numOrNull,
  parse_pool_usage,
  poolWindowsAvailable,
  schedule_expiry_of,
  sensenova_username,
  toEpochSeconds,
  windowOf,
} from "./sensenova-usage.js";
export type {
  SensenovaModelPoolLike,
  SensenovaPoolUsageParsed,
  SensenovaPoolWindow,
  SensenovaPoolWindowsLike,
  SensenovaQuotaPoolParsed,
  SensenovaScheduleInput,
  SensenovaScheduleWindow,
} from "./sensenova-usage.js";
export {
  APIKEYS_URL,
  CLIENT_ID,
  CookieJar,
  IAM_BASE,
  JWKS_KID,
  JWKS_URL,
  OIDC_AUTH,
  OIDC_TOKEN,
  REDIRECT_URI,
  SCOPE,
  SENSENOVA_UA,
  SensenovaAuthFlow,
  base64url,
  encrypt_password_jwe,
  pkce,
} from "./sensenova-auth.js";
export {
  BILLABLE_WINDOW_S,
  COOLDOWN_ON_HOLD,
  HEALTH_WINDOW_S,
  LOG_LOW_TPM_THRESHOLD,
  MAX_HOLD_DELAY_S,
  SensenovaAccountPool,
  SensenovaAccountRuntime,
  WINDOW_RETRY_BACKOFF_S,
  pinnedPostJson,
  sensenovaKeyFingerprint,
  sensenovaSnippet,
} from "./sensenova-pool.js";
export type {
  SensenovaAccount,
  SensenovaApiKey,
} from "./sensenova-pool.js";
// ---------------------------------------------------------------------------
// SenseNova 连接器
// ---------------------------------------------------------------------------

/**
 * 429 归因 → 下次重试前的等待秒数(受单次/剩余预算 clamp)。
 *
 * 用户定案 2026-11-28(m15681):「重试总时长按设置项请求总超时时间 600(秒),
 * 等待时间最长 10s(每分钟 6 次而已)」。窗口型走快节奏递增退避
 * ({@link WINDOW_RETRY_BACKOFF_S} = [5,10],末位停在 10s),瞬时型保持
 * COOLDOWN_ON_HOLD=5s。无论哪种,单次等待都硬顶 {@link MAX_HOLD_DELAY_S}=10s,
 * 总时长由设置项 `real.wait_budget_s` 驱动的外层 signal 控制 —— 不再设轮数上限。
 *
 * 返回 `Math.max(0, Math.min(step, MAX_HOLD_DELAY_S, waitLeft))`:预算只剩
 * 一半时等一半,预算耗尽返回 0(调用方重置预算继续等同一个号,不 sleep;
 * 唯一终止条件是外层 signal)。
 *
 * @param rawBody 429 的原始响应体(归因只认它,空串按瞬时型处理)。
 * @param waitLeft 本轮剩余的同号等待预算(秒)。
 * @param windowedRounds 已发生的窗口型 429 轮数(取退避表下标;缺省 0)。
 */
export function holdDelaySeconds(
  rawBody: string,
  waitLeft: number,
  windowedRounds = 0,
): number {
  const attribution = classify_rate_limit(rawBody || "");
  const windowed = attribution === ATTR_RPM || attribution === ATTR_SHARED;
  const step = windowed
    ? WINDOW_RETRY_BACKOFF_S[Math.min(windowedRounds, WINDOW_RETRY_BACKOFF_S.length - 1)]
    : COOLDOWN_ON_HOLD;
  return Math.max(0, Math.min(step, MAX_HOLD_DELAY_S, waitLeft));
}

/**
 * SenseNova 上游偶发的「伪 400」判定 —— 2026-11-28 生产故障。
 *
 * 同一份 470 条消息、1,621,926 字符、4 张完整图的 payload（MD5 全同），在真实
 * 会话里连续拿到 400 `{"error":{"message":"inference request is invalid",
 * "type":"invalid_request_error","code":"InvalidParameter"}}` ×4，夹杂 429
 * 与断连；限流解除后**原样直连重放第 3 次就 200**（前两次仍是 429）。证明这条
 * 400 是上游在高负载 / 限流时用统一文案表达的**瞬态失败**，不是请求非法 ——
 * 按普通 400 直接抛会把本该成功的会话打死。
 *
 * 只认 `InvalidParameter` 这一形态：`code:"3"` 的同文案 400 另有「坏图」等
 * 真错误语义（见 core/gateway/image-bridge.ts 的 data:image 校验），不能一起重试，
 * 否则真坏请求会一直重试到外层超时。
 */
export function isTransientInvalidParameter(httpStatus: number, body: unknown): boolean {
  if (httpStatus !== 400) return false;
  const text = typeof body === "string" ? body : JSON.stringify(body ?? "");
  return text.includes("inference request is invalid") && /InvalidParameter/i.test(text);
}

/** 伪 400 的单次请求重试上限:超过就交还原始 400,不把总预算烧光。 */
export const MAX_TRANSIENT_400_RETRIES = 3;

/**
 * SenseNova 连接器 —— 实现 {@link AuthConnector} 契约。
 *
 * 认证:`Authorization: Bearer <api_key>`
 * 端点:`/chat/completions`, 恒走 SSE
 *
 * ## 账号调度:单账号,粘性绑**真实模型**级(用户 m23215 定案:绝不换号)
 *
 * 429 时**不换号**,同号同模型继续请求;等待按**轮**推进:
 * 1. 429 → **同号硬等**:窗口型限流(tpm/rpm,60s 滑动)走**快节奏递增退避**
 *    ({@link WINDOW_RETRY_BACKOFF_S} = [5,10]s,末位停在 10s —— 上游繁忙与
 *    自耗同码,5-10s 每分 ≤6 次,窗口自然滑走),瞬时型保持 COOLDOWN_ON_HOLD;
 *    单次等待硬顶 {@link MAX_HOLD_DELAY_S}=10s(用户 m15681 定案);
 * 2. **总时长由设置项控制**:不再设轮数上限。设置项 `real.wait_budget_s`
 *    (请求总超时时间,默认 60s / 用户设 600s)驱动外层 signal —— 外层
 *    `armConnectTimeout` 在 `runSensenova` 之前 armed、返回之后才 clear,
 *    确实覆盖连接器内部 429 循环;撑满预算 abort 后交回**上一次的真实 429**。
 *    这样既不会「轮数用尽后空转到超时」,也不会「重置预算无限等」;
 * 3. **会话粘性由 Router 的 session pin 负责**(`scheduler.pin_seconds`),粘的是
 *    **真实模型**;
 * 4. 单账号单并发(`inflight` 标记)+ 一条钉连接 —— 前缀缓存按 1024-token 块
 *    存在推理节点本地,keep-alive 顺序请求稳定命中;
 * 5. 日志纪律:**只有窗口可计费 token < 16384 却仍 429**(什么都没发就被限流)
 *    才写 warn;常规 429 / 连续失败不写。
 */
export class SensenovaAdapter implements AuthConnector {
  readonly vendorId = "sensenova";

  /** 账号池(跨请求存活 —— tpm/rpm 记账与冷却都挂在这里)。 */
  private readonly pool = new SensenovaAccountPool();

  /**
   * 账号池版本号:`setAccounts` 每次调用 +1。
   *
   * `getToken` 在选号前比对 —— 凭据在两次请求之间被改过(面板增删账号)
   * 就立刻重投影一次。没有它,新加的账号要等下一次 `setAccounts` 才生效。
   */
  private poolVersion = 0;

  /**
   * 窗口重置点查询钩子(装配层注入,`(username, model) → resetAtMs | null`)。
   *
   * 为什么由装配层注入:重置点来自面板的额度快照(`quotaHub` 的
   * `w5_reset_at`/`w7_reset_at`),而连接器层是纯逻辑、不依赖面板。
   * 拿不到(没注入 / 没有快照)时回落 {@link DEFAULT_QUOTA_EXHAUST_MS}。
   *
   * 为什么要 `model`(2026-12-16):Flash-Lite 系列花的是**专属积分池**,
   * 它见底后该等的是专属池的重置点,不是通用池的 —— 同一个号两个池的窗口
   * 未必同时到点。
   */
  private quotaResetHint: ((username: string, model: string) => number | null) | null = null;

  /**
   * 账号**是否还有额度**的查询钩子(装配层注入,`(username, model) → boolean`)。
   *
   * 为什么需要它(2026-12-12 补):只靠「收到 entitlement 错误后才禁」是不够的 ——
   * 额度快照**本来就知道**那个号 5h 余量是 0,选号时却照样选它,非要先吃一次
   * 429 才学会。实测 `buhhuv` 5h 余 0、两个健康号闲着,请求仍被送到它上面。
   *
   * 为什么带 `model`(2026-12-16,用户定案「Flash Lite 不受通用积分额度影响」):
   * 平台有两个积分池,通用池(default)供所有 Free 模型用,专属池(dedicated)
   * 只有 Flash-Lite 系列能花。只看通用池余量会把「专属池满额」的 Flash-Lite
   * 请求也拦掉。选哪个池由装配层决定(见 `modelPoolOf`),连接器只负责把
   * **当前请求的模型**如实传过去。
   *
   * 返回值语义:
   * - `true`  = 明确有余量 → 可选;
   * - `false` = 明确没余量 → **跳过**;
   * - `null`  = 未知(没快照/没注入)→ 放行(fail-open,别因探针没采到就锁死)。
   */
  private quotaAvailable: ((username: string, model: string) => boolean | null) | null = null;

  /** 装配层注入「账号还有没有额度」查询(2026-12-12;2026-12-16 加模型上下文)。 */
  setQuotaAvailable(fn: ((username: string, model: string) => boolean | null) | null): void {
    this.quotaAvailable = fn;
  }

  /**
   * 该账号对**这个模型**是否**明确没额度**(快照说生效池的 5h 或周窗口见底)。
   *
   * 未知一律按「有」处理(fail-open):探针失败不该让整池缩水。
   */
  private isQuotaEmpty(name: string, model: string): boolean {
    try {
      return this.quotaAvailable?.(name, model) === false;
    } catch {
      return false;
    }
  }

  /** 装配层注入窗口重置点查询(2026-12-12)。 */
  setQuotaResetHint(fn: ((username: string, model: string) => number | null) | null): void {
    this.quotaResetHint = fn;
  }

  /**
   * 额度耗尽后**何时可能恢复**(epoch ms)。
   *
   * 优先用注入的真实 5h/周重置点(较近那个);拿不到就保守取
   * {@link DEFAULT_QUOTA_EXHAUST_MS}(5h)—— 宁可多跳过一个窗口,
   * 也不要因为「不知道什么时候恢复」而把这个号永久误禁。
   */
  private quotaResetHintOf(name: string, model: string): number {
    const now = Date.now();
    try {
      const hint = this.quotaResetHint?.(name, model) ?? null;
      if (typeof hint === "number" && hint > now) return hint;
    } catch {
      /* 钩子抛错不影响主流程:回落到保守值 */
    }
    return now + DEFAULT_QUOTA_EXHAUST_MS;
  }

  constructor(
    private accounts: SensenovaAccount[] = [],
    private readonly fetchFn: typeof fetch = fetch,
  ) {
    this.pool.setAccounts(accounts);
  }

  /**
   * 替换账号池(整池替换,**保留已存在账号的运行态**)。
   *
   * 装配层在凭据变化时调用(面板增删 sensenova 账号 / 刷新任务写完新 key)。
   */
  setAccounts(accounts: SensenovaAccount[]): void {
    this.accounts = accounts;
    this.pool.setAccounts(accounts);
    this.poolVersion += 1;
  }

  /** 账号池快照(**不含明文 key**)—— 面板展示。 */
  poolSnapshot(): Record<string, Record<string, unknown>> {
    return this.pool.snapshot();
  }

  /** 账号名 → api_key(仅进程内使用;测试与面板诊断)。 */
  accountKeyOf(username: string): string | undefined {
    return this.accounts.find((a) => a.username === username)?.api_key;
  }

  /** 池外 api_key 的临时运行态(按 key 摘要做键,绝不把 key 本身当键名)。 */
  private readonly adhoc = new Map<string, SensenovaAccountRuntime>();
  private adhocRuntime(apiKey: string): SensenovaAccountRuntime {
    const fp = sensenovaKeyFingerprint(apiKey);
    let rt = this.adhoc.get(fp);
    if (!rt) {
      rt = new SensenovaAccountRuntime();
      rt.name = fp;
      this.adhoc.set(fp, rt);
    }
    rt.key = apiKey;
    return rt;
  }

  /**
   * 本轮请求**起始**用哪一个账号(单账号;换号在 {@link runWithAccount} 里发生)。
   *
   * 分支(优先级从高到低):
   * 1. `creds.sensenova_account` 钉死 → 只有它(池里没有 → 400);
   * 2. 池空 → 只用 `creds.apiKey`(单账号,按 key 摘要建临时运行态);
   * 3. `creds.apiKey` 属池 → **从它开始**(网关注入哪号就先试哪号);
   * 4. `creds.apiKey` 不在池 → 只用它(池外身份,不拿别的身份顶替);
   * 5. 都没带 → 从池里挑**一个空闲账号**({@link pickIdle})。
   *
   * ⚠️ 分支 3 只决定**起点**。429 时 {@link runWithAccount} 会换到池内其它空闲
   * 账号(用户 2026-11-01 定案:缓存跨账号共享,粘性绑真实模型级)。
   * 分支 4 的池外 key **不参与换号** —— 池里没有它,也就没有第二个身份可选。
   *
   * @param model 本轮请求的模型 id —— 只用于「该账号对这个模型还有没有额度」
   *   的判定(见 {@link isQuotaEmpty}:Flash-Lite 看专属池,其它看通用池)。
   */
  private accountFor(creds: ConnectorCredentials, model: string): SensenovaAccountRuntime {
    const pinned =
      typeof creds["sensenova_account"] === "string" ? String(creds["sensenova_account"]) : "";
    if (pinned) {
      try {
        return this.pool.runtime(pinned);
      } catch {
        throw new UpstreamError(
          "bad_request",
          `[sensenova] 账号池里没有 ${pinned};可用:${this.pool.names().join(", ") || "(空)"}`,
          false,
          400,
        );
      }
    }
    const apiKey = creds.apiKey;
    if (this.pool.size === 0) {
      if (!apiKey) {
        throw new UpstreamError("auth", "[sensenova] 账号池为空且请求未带 api_key", false, 401);
      }
      return this.adhocRuntime(apiKey);
    }
    if (apiKey) {
      const name = this.pool.nameByKey(apiKey);
      // 池外 key 也按单账号处理(不建池内运行态,避免日志/快照留明文)。
      if (name === null) return this.adhocRuntime(apiKey);
      const rt = this.pool.runtime(name);
      // 🚫 **钉死的 key 若已没额度,改为从池里另挑一个**(2026-12-12 用户报
      // 「重试 3/5 次仍打同一个号」的真根因:网关粘性 pin 把 apiKey 钉在某个号上,
      // 每次重试都从这里进来、原样返回它,根本不走 pickIdle 的检查)。
      //
      // 语义边界:这只改变**起点**,不改变身份 —— 池内换号本来就是既有行为
      // (用户 2026-11-01 定案:缓存跨账号共享,粘性绑真实模型级)。
      // 若整池都没额度/都忙,pickIdle 会抛 POOL_EXHAUSTED(可重试),那是对的。
      if (this.isQuotaEmpty(rt.name, model) || rt.isQuotaExhausted(Date.now())) {
        return this.pickIdle(model);
      }
      return rt;
    }
    return this.pickIdle(model);
  }

  /**
   * 从池里挑**一个空闲账号**(新会话 / 粘性过期时的选号,用户 m23215)。
   *
   * 判据只有两条:
   * - `inflight === 0`(没在途请求 —— 上游要求单账号单并发);
   * - 账号级没冷却(`isAccountCooling`,键 `""` 那一格)。
   *
   * **不看模型** —— 不同模型可以用同一个账号;按 (账号,模型) 的冷却记录只作
   * 面板展示,不参与选号(旧实现会因某模型冷却就把该号排除,甚至误判池空)。
   *
   * 一个都没有 → 池空(`POOL_EXHAUSTED`,可重试 429):等占用释放 / 冷却过期,
   * **不换身份**(这里本来就是在挑号,没有「换」的概念)。
   *
   * ⚠️ 「不看模型」指的是**冷却/占用**不分模型;额度判定必须分模型
   * (2026-12-16:Flash-Lite 花专属池,通用池见底不代表它跑不了),所以
   * `model` 照实传给 {@link isQuotaEmpty}。
   */
  private pickIdle(model: string): SensenovaAccountRuntime {
    const now = Date.now();
    const idle = this.pool
      .names()
      .map((n) => this.pool.runtime(n))
      .filter(
        (rt) =>
          rt.inflight === 0 &&
          !rt.isAccountCooling(now) &&
          // 🚫 额度耗尽的号**不参与选号**(用户 2026-12-12 定案「不要把请求送到
          // 没额度的账号」)。它要等 5h/周窗口重置才恢复 —— 选它只会换来一次
          // `token plan entitlement exhausted`。
          !rt.isQuotaExhausted(now) &&
          // 🚫 **快照说没额度就直接跳过**(2026-12-12):不必等吃一次 429 才学会。
          // 未知(fail-open)按「有」处理。
          !this.isQuotaEmpty(rt.name, model),
      );
    if (idle.length === 0) {
      throw new UpstreamError(
        POOL_EXHAUSTED,
        "[sensenova] 没有空闲账号(全部单并发占用中或账号级冷却中),请退避约 15s",
        true,
        429,
        15,
      );
    }
    // 空闲随机:并发新会话不要都压第一个号(也没有别的轮转机制了)。
    return idle[Math.floor(Math.random() * idle.length)]!;
  }

  /**
   * 429 换号:从池里挑一个**没试过**的空闲未冷却账号(没有 → `null`)。
   *
   * 为什么允许换号(用户 2026-11-01 定案,修正 m23215 的「绝不换号」):
   * sensenova 的上游**前缀缓存跨账号共享**(按推理节点存放,与凭证无关),
   * 所以换账号不会丢缓存亲和 —— 粘性只需要绑在**真实模型**一级,账号是
   * 同模型下的负载分担。rpm/rps/tpm 都是**账号级**限流,换一个号就能继续,
   * 死等同一个号只会把 100s 预算烧光(实测)。
   *
   * `tried` 由调用方维护:防 A→B→A 打转。池外 adhoc 账号(`name === ""`)
   * 不参与换号 —— 没有池就没有第二个身份可选。
   */
  private pickOtherAccount(
    tried: ReadonlySet<string>,
    now: number,
    model: string,
  ): SensenovaAccountRuntime | null {
    const idle = this.pool
      .names()
      .map((n) => this.pool.runtime(n))
      .filter(
        (rt) =>
          rt.inflight === 0 &&
          !rt.isAccountCooling(now) &&
          !tried.has(rt.name) &&
          // 换号时同样不能换到没额度的号(同上)。
          !rt.isQuotaExhausted(now) &&
          // 🚫 **快照说没额度就直接跳过**(2026-12-12):不必等吃一次 429 才学会。
          // 未知(fail-open)按「有」处理。
          !this.isQuotaEmpty(rt.name, model),
      );
    if (idle.length === 0) return null;
    return idle[Math.floor(Math.random() * idle.length)]!;
  }

  /**
   * 取**本轮请求**要用的账号并占用它(单并发 +1)。
   *
   * 调用方必须配对 {@link releaseFor}(`runWithAccount` 里在 finally)。
   *
   * ⚠️ 钉死/网关注入的账号**不判冷却**:它只是本轮的**起点**,429 时
   * {@link runWithAccount} 仍会换到池内其它空闲号(见 {@link pickOtherAccount})。
   * 只有 {@link pickIdle} 这条「挑一个新号」的路才会在选号阶段就跳过
   * 占用中 / 账号级冷却的号。
   */
  private acquireFor(creds: ConnectorCredentials, model: string): SensenovaAccountRuntime {
    const rt = this.accountFor(creds, model);
    rt.inflight += 1;
    return rt;
  }

  private releaseFor(rt: SensenovaAccountRuntime): void {
    if (rt.inflight > 0) rt.inflight -= 1;
  }

  /**
   * 取一次上游调用要用的账号(运行时),**不发起请求**。
   *
   * 供装配层/测试直接验证调度判据;请求路径走 {@link runWithAccount}。
   *
   * @param model 额度判定用的模型 id(可省略 —— 省略即按普通模型看通用池)。
   */
  runtimeFor(creds: ConnectorCredentials, model = ""): SensenovaAccountRuntime {
    return this.acquireFor(creds, model);
  }

  /**
   * 补记一次成功请求的可计费 token(SSE 尾块拿到 usage 后调用)。
   *
   * @param username 池内账号名(池外 adhoc 传运行时 name)。
   */
  recordSpendFor(username: string, usage: unknown, ttftMs: number): void {
    let rt: SensenovaAccountRuntime | undefined;
    try {
      rt = this.pool.runtime(username);
    } catch {
      rt = undefined;
    }
    if (!rt) rt = this.adhoc.get(username);
    if (!rt) return;
    const now = Date.now();
    rt.recordSpend(billable_tokens(usage), now);
    rt.recordOutcome(true, ttftMs, now);
  }

  /**
   * 账号运行态快照(面板诊断)—— **不含明文 key**。
   */
  runtimeSnapshot(username: string): Record<string, unknown> | null {
    try {
      return this.pool.runtime(username).snapshot();
    } catch {
      return null;
    }
  }

  // -------------------------------------------------------------------------
  // 上游请求 + 单账号调度(**不含**换号循环)
  // -------------------------------------------------------------------------

  /**
   * 打一次上游 chat 请求。
   *
   * 账号策略(用户 m23215 定案:**单账号,绝不换号**):
   * - 粘性绑定在真实模型一级;429 时**不换号**,同号同模型继续请求;
   * - 429 同号硬等:窗口型限流(tpm/rpm,60s 滑动)走**快节奏递增退避**
   *   ({@link WINDOW_RETRY_BACKOFF_S} = [5,10]s,末位停在 10s —— 上游繁忙
   *   与自耗同码,5-10s 每分 ≤6 次,窗口自然滑走),瞬时型保持
   *   COOLDOWN_ON_HOLD 短间隔;单次等待硬顶 {@link MAX_HOLD_DELAY_S}=10s;
   * - **总时长由设置项控制,不设轮数上限**:设置项 `real.wait_budget_s`
   *   (请求总超时时间,默认 60s / 用户设 600s)驱动外层 signal;撑满预算
   *   abort 后交回**上一次的真实 429**(「不要无意义等待:要么持续重试到
   *   成功,要么把错误码交回去」);
   * - **例外**:`isTransientInvalidParameter()` 认出的 400 是上游限流期的
   *   伪 400(见该函数注释),按 429 同号短等待重试,有独立次数上限;
   * - 非 429 的其它错误(401/403/普通 400)直接抛:凭据/请求问题,等也没用。
   *
   * ⏱️ 等待时间由调用方计入 TTFT:客户端请求进入网关那一刻就是起点。
   */
  async runWithAccount(
    url: string,
    body: Record<string, unknown>,
    model: string,
    creds: ConnectorCredentials,
    signal?: AbortSignal,
    /** 单轮等待预算(秒):默认一个完整计费窗口;测试传 0 跳过真实等待。总时长以 signal 为准。 */
    waitBudgetSeconds: number = BILLABLE_WINDOW_S,
  ): Promise<{ res: Response; runtime: SensenovaAccountRuntime }> {
    // ⚠️ `model` 一路传到选号(`acquireFor` → `accountFor`/`pickIdle`):
    // 额度判定必须知道这次请求的模型(2026-12-16,Flash-Lite 走专属池)。
    const rt = this.acquireFor(creds, model);
    let waitLeft = Math.max(0, waitBudgetSeconds);
    let waitedS = 0;
    /** 窗口型 429 已发生的同号等待次数(取退避表下标,末位停在 10s)。 */
    let windowedRounds = 0;
    /** 伪 400 已重试次数(独立于 429 等待预算,避免一条错误吃掉 100s)。 */
    let transient400Retries = 0;
    /** 最近一次真实上游错误:总预算耗尽时优先把它交还给调用方。 */
    let lastError: Error | undefined;
    try {
      for (;;) {
        // 外层总预算耗尽（或客户端断开）→ 交回**上一次的真实错误**；没有就报超时。
        if (signal?.aborted) throw lastError ?? this.budgetExhausted(rt, waitedS);
        // ⚠️ **走钉连接**(不是全局 fetchFn):前缀缓存按推理节点本地存放,
        // 连接换了节点就换,缓存块丢一半(见 pinnedHttpAgent 注释)。
        // ⚠️ abort（总预算耗尽 / 客户端断开）时 fetch 抛的是原生 AbortError，
        // 必须在这里统一成「上一次的真实错误，没有才超时」——
        // 否则调用方会看到一条裸 "aborted"，与用户定案的口径不符。
        let res: Response;
        try {
          res = await this.pinnedFetch(rt, url, body, signal);
        } catch (fetchErr) {
          if (signal?.aborted) throw lastError ?? this.budgetExhausted(rt, waitedS);
          throw fetchErr;
        }
        if (res.ok) return { res, runtime: rt };

        const text = await res.text().catch(() => "");
        const err = this.classifyError(res.status, text);
        rt.recordOutcome(false, 0, Date.now());

        // 上游限流期的伪 400:按 429 同样处理(同号短等待重试,有独立次数上限),
        // 不换号 —— 换号掩盖不了上游容量问题,直连实测同号第 3 次即成功。
        const transient400 = isTransientInvalidParameter(res.status, text);
        if (transient400) {
          if (transient400Retries >= MAX_TRANSIENT_400_RETRIES) throw err;
          transient400Retries += 1;
          lastError = err;
          const delay = Math.min(COOLDOWN_ON_HOLD, Math.max(0, waitLeft));
          if (delay <= 0) {
            // 本轮预算耗尽:重置预算继续等同一个号(外层 signal 是唯一终止条件)。
            waitLeft = Math.max(0, waitBudgetSeconds);
            continue;
          }
          rt.coolFor(delay, sensenovaSnippet(text), model, Date.now());
          await this.sleep(delay * 1000, signal);
          waitLeft = Math.max(0, waitLeft - delay);
          waitedS += delay;
          continue;
        }

        if (res.status !== 429) throw err; // 非限流:401/403/普通 400 是凭据/请求问题,换号也无用

        // ⚠️ **额度耗尽必须立刻抛出,不能进下面的同号硬等**(用户 2026-12-12):
        // 它与限流同为 429,但「等」对它是纯浪费 —— 这个账号的 token plan 已经
        // 用完,等到预算耗尽(默认 600s)再报错,等于把 10 分钟白扔进去。
        // 抛出后网关看到 kind=quota_exhausted(不是 rate_limit),会绕过粘性规则
        // 换下一个账号 —— 另一把 key 可能是另一个套餐。
        if (classify_rate_limit(text || "") === ATTR_ENTITLEMENT) {
          // 🚫 **把这个号标成额度耗尽**,让后续选号跳过它(用户 2026-12-12 定案
          // 「sensenova 会把请求送到没额度的账号」—— 那正是这里漏了标记)。
          //
          // 到期时刻 = 5h/周窗口重置点里较近的那个(与调度侧 `schedule_expiry_of`
          // 同一口径)。读不到就用保守上限,避免账号被永久误禁:
          // 面板的额度快照就在 `quotaHub`,这里拿不到 —— 交给装配层经
          // `noteQuotaExhausted` 回填;此处先用 5h(最常见的窗口)兜底。
          const resetAt = this.quotaResetHintOf(rt.name, model);
          rt.markQuotaExhausted(resetAt, sensenovaSnippet(text), Date.now());
          throw err;
        }

        const now = Date.now();
        // 记住这次真实错误 —— 总预算耗尽时优先交还它（用户定案：
        // 「返回上一次的报错信息，没有才返回超时」）。
        lastError = err;

        // 429：**同号同模型继续请求**（用户 2026-11-18 定案：不换号）。
        // 窗口型走快节奏递增退避（上游繁忙与自耗同码，[5,10]s 末位停在 10s，
        // 每分 ≤6 次让窗口自然滑走），瞬时型保持 COOLDOWN_ON_HOLD 短间隔。
        // 不再设轮数上限 —— 总时长由设置项 `real.wait_budget_s` 驱动的外层
        // signal 控制：撑满预算 abort 时把 lastError（真实 429）交回去。
        const windowed =
          classify_rate_limit(text || "") === ATTR_RPM ||
          classify_rate_limit(text || "") === ATTR_SHARED;
        if (windowed) windowedRounds += 1;
        // 一轮节奏窗口用尽:重置计时接着等同一个号(外层 signal 是唯一终止)。
        if (waitLeft <= 0) {
          rt.coolAccountFor(BILLABLE_WINDOW_S, sensenovaSnippet(text), now);
          waitLeft = Math.max(0, waitBudgetSeconds);
          waitedS = 0;
        }
        // 同号硬等:窗口型按递增退避 [5,10]s 快节奏重试(见 holdDelaySeconds /
        // WINDOW_RETRY_BACKOFF_S),瞬时型保持 COOLDOWN_ON_HOLD 短间隔;单次
        // 等待硬顶 MAX_HOLD_DELAY_S=10s。
        const delay = holdDelaySeconds(text, waitLeft, windowed ? windowedRounds - 1 : 0);
        rt.coolFor(delay, sensenovaSnippet(text), model, now);
        await this.sleep(delay * 1000, signal);
        waitLeft -= delay;
        waitedS += delay;
      }
    } finally {
      this.releaseFor(rt);
    }
  }

  /**
   * sleep(连接器内部等待,不让客户端重试;时长计入 TTFT)。
   *
   * ⚠️ 必须响应 `signal`：同号等待现在是「重置计时继续」而不是抛错，
   * 终止完全依赖外层总预算 abort —— 睡死了就打断不了，请求会一直占着并发租约。
   */
  private sleep(ms: number, signal?: AbortSignal): Promise<void> {
    if (signal === undefined) return new Promise((r) => setTimeout(r, ms));
    if (signal.aborted) return Promise.resolve();
    return new Promise((resolve) => {
      const timer = setTimeout(done, ms);
      function done(): void {
        clearTimeout(timer);
        signal?.removeEventListener("abort", done);
        resolve();
      }
      signal.addEventListener("abort", done, { once: true });
    });
  }  /**
   * 总预算耗尽、且**一次真实上游错误都没拿到**时的兜底错误。
   *
   * 用户定案（2026-11-18）：「返回上一次的报错信息，没有才返回超时」。
   * 所以只有在 `lastError` 为空（一次都没打出去 / 上游没回过错误）时才用它。
   */
  private budgetExhausted(rt: SensenovaAccountRuntime, waitedS: number): UpstreamError {
    return new UpstreamError(
      "timeout",
      `[sensenova] 账号 ${rt.name || "(adhoc)"} 请求总超时预算耗尽（累计等待 ${Math.round(waitedS)}s），` +
        `未拿到有效响应`,
      true,
      504,
    );
  }


  /**
   * 走**该账号的钉连接**发一次请求(返回标准 `Response`,与 fetch 同形)。
   *
   * 为什么不用 `this.fetchFn`(Node 全局 fetch):undici 全局连接池会为同一
   * origin 开多条连接并轮转,每换一条就可能落到不同推理节点 → 上游前缀缓存
   * (按 1024-token 块存在节点本地)**命中率掉一半**。改用
   * `max_connections=1` 的独立 client 钉死节点,这里用 `maxSockets: 1` 的
   * `https.Agent` 达到同样效果。
   *
   * 注入的 `fetchFn`(测试替身)仍然优先 —— 单测不该真的连网。
   */
  private async pinnedFetch(
    rt: SensenovaAccountRuntime,
    url: string,
    body: Record<string, unknown>,
    signal?: AbortSignal,
  ): Promise<Response> {
    const headers = {
      "Content-Type": "application/json",
      Authorization: `Bearer ${rt.key}`,
    };
    // 测试注入的 fetchFn(非全局 fetch)优先:保持既有单测可替换。
    if (this.fetchFn !== fetch) {
      return this.fetchFn(url, {
        method: "POST",
        headers,
        body: JSON.stringify(body),
        signal,
      });
    }
    return pinnedPostJson(url, headers, JSON.stringify(body), rt.pinnedHttpAgent(), signal);
  }

  async getToken(creds: ConnectorCredentials): Promise<TokenState> {
    const apiKey = creds.apiKey;
    if (!apiKey) {
      // 从账号池选第一个 enabled 的(旧路径:装配层不注入账号池时仍可用)
      const enabled = this.accounts.filter((a) => a.enabled !== false);
      if (enabled.length === 0) {
        throw new UpstreamError("auth", "[sensenova] 账号池为空且请求未带 api_key", false, 401);
      }
      return { accessToken: enabled[0].api_key, expiresAt: Number.POSITIVE_INFINITY };
    }
    return { accessToken: apiKey, expiresAt: Number.POSITIVE_INFINITY };
  }

  decorateRequest(base: RequestDecoration, token: TokenState): RequestDecoration {
    return {
      ...base,
      headers: { ...base.headers, Authorization: `Bearer ${token.accessToken}` },
    };
  }

  classifyError(
    httpStatus: number,
    body: unknown,
    headers?: Record<string, string | string[] | undefined> | null,
  ): UpstreamError {
    // ⚠️ 上游原样优先(用户 m05267):sensenova 的报错 body 带 message/displayMsg,
    // 面板/客户端该看到上游那句话,而不是网关的通用文案。这里把 body 摘要
    // 拼在 kind 文案后面 —— 连接器层 UpstreamError 的 message 是给**日志**看的。
    // ⚠️ 客户端看到的是 `raw`(上游原件逐字,用户 m36329):message 里的改写
    // 只影响日志,不影响对外的响应体。
    const raw = sensenovaSnippet(body);
    // ⚠️ JSON.stringify(null)="null"、stringify("")='""' 都不是有效摘要。
    const rawText = raw.replace(/^(null|""|'')$/, "").trim();
    const withRaw = (text: string): string =>
      rawText ? `${text} — 上游:${rawText}` : text;
    const original = upstreamRawResponse(httpStatus, body);
    // ⚠️ **绝对恢复时刻**（2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带
    // 重置时间；没有就由连接器读」）：sensenova 的 429 body 里**没有任何时间
    // 信息**，也没有 `Retry-After`（实测原文只有 message/type/code）⇒ 恢复时刻
    // 由插件侧从额度窗口的 `reset_at` 读出来，用 `x-as-one-reset-at` 头带回。
    //
    // ⚠️ 与 `retryAfter`（**时长**）语义不同，两者分别落到
    // `UpstreamError.resetAt`（**绝对时刻**）/ `UpstreamError.retryAfter`。
    const resetAt = resetAtOf(headers);
    // 429 双码归因
    if (httpStatus === 429) {
      const bodyStr = typeof body === "string" ? body : JSON.stringify(body ?? "");
      const attribution = classify_rate_limit(bodyStr);
      // ⚠️ **额度耗尽必须先判**(用户 2026-12-12):它与限流同为 429/code=8,
      // 但处置相反 —— 限流同号硬等是对的,额度耗尽硬等只是白等。
      // 走独立 kind 是为了绕过粘性供应商的「rate_limit 不换档」规则,
      // 让调度器换下一个账号(key 可能是另一个套餐)。
      if (attribution === ATTR_ENTITLEMENT) {
        return new UpstreamError(
          "quota_exhausted",
          withRaw("token plan 额度耗尽(该账号已无额度,需换账号)"),
          true,
          429,
          undefined,
          original,
          resetAt,
        );
      }
      if (attribution === ATTR_SHARED) {
        return new UpstreamError(POOL_SATURATED, withRaw("整个池子都满"), false, 429, undefined, original, resetAt);
      }
      if (attribution === ATTR_RPM) {
        return new UpstreamError(POOL_EXHAUSTED, withRaw("账号限流(窗口内 tpm/rpm 用尽)"), true, 429, undefined, original, resetAt);
      }
      return new UpstreamError("rate_limit", withRaw("上游限流"), true, 429, undefined, original, resetAt);
    }
    if (httpStatus === 401 || httpStatus === 403) {
      return new UpstreamError("auth", withRaw("认证失败"), false, httpStatus, undefined, original, resetAt);
    }
    if (httpStatus >= 500) {
      return new UpstreamError("upstream", withRaw("上游错误"), true, httpStatus, undefined, original, resetAt);
    }
    if (httpStatus >= 400) {
      return new UpstreamError("bad_request", withRaw("请求错误"), false, httpStatus, undefined, original, resetAt);
    }
    return new UpstreamError("upstream", withRaw("未知错误"), true, httpStatus, undefined, original, resetAt);
  }
}
