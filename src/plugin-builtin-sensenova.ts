/**
 * 自带 SenseNova 插件（task-26，2026-12-14）：把 as-one 已验证可用的原生
 * SenseNova wire（`token.sensenova.cn/v1/chat/completions` + Bearer api_key）
 * 包成 magpie 插件。
 *
 * 为什么自研（用户 m79283 定案）：复刻原生请求形态，上游看到的就是它认识的客户端。
 *
 * 凭据：沿用 credential.provider='sensenova' 的行 —— **secret 槽就是 api_key**
 * （panel/sensenova.ts:245「密码 → refreshSecret 槽，key → secret 槽，
 * JWT → raw.console_jwt」），**不改 credential 表、不新增登录**。
 *
 * 方言：chat 族（`@ai-sdk/openai-compatible`）—— 推理端点是 OpenAI 兼容的
 * `/v1/chat/completions`，body 由桥原样透传，插件只改写 URL + 换 Bearer 头。
 */

import {
  makeBuiltinPlugin,
  resetsAtOf,
  type BuiltinChannelSpec,
} from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import { SensenovaAuthFlow } from "@as-one/core/src/connectors/sensenova-auth.js";
import {
  parse_pool_usage,
  display_window_of,
  jwt_expiry_epoch_s,
  classify_rate_limit,
  ATTR_ENTITLEMENT,
  ATTR_RPM,
  ATTR_SHARED,
} from "@as-one/core/src/connectors/sensenova-usage.js";
import {
  COOLDOWN_ON_HOLD,
  MAX_HOLD_DELAY_S,
  WINDOW_RETRY_BACKOFF_S,
} from "@as-one/core/src/connectors/sensenova-pool.js";
import { sensenovaRateLimitResetAt } from "@as-one/core/src/connectors/sensenova-reset.js";
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";

export const PLUGIN_ID = "sensenova";

/**
 * 限流/额度耗尽时携带「恢复时刻」的响应头（2026-12-15 用户报
 * 「sensenova 额度耗尽的信息有没有附带重置时间；没有就由连接器读」）。
 *
 * ⚠️ **为什么用 header 而不是改 body**：
 * - 上游的 429 body **必须原样交回**（用户 2026-11-18 定案：网关要看到上游
 *   真实错误，不能被我们改写）；
 * - header 天然与上游 body 分离 ⇒ **可区分**（这是 lead 的硬要求）；
 * - 网关侧 `core/connectors/plugin-bridge.ts` 已经把响应 headers 收进
 *   分类器（`classifyWith(text, status, headers, classifier)`）⇒ 链路现成。
 *
 * ⚠️ **值是绝对时刻（epoch 秒），不是时长**：网关要的是「冷到几点」，
 * 不是「再等几秒」。混用会让「冷到 12-16 00:00」变成「冷到 00:00 + 那个值秒」。
 *
 * 命名：`x-as-one-` 前缀标明是 **as-one 自己加的**（上游没这字段），
 * `-at` 后缀标明是绝对时刻。
 */
export const SENSENOVA_RESET_AT_HEADER = "x-as-one-reset-at";

/**
 * 429 同号退避表(用户 2026-11-28 m15681 定案，2026-12-14 补回)：
 * 窗口型(tpm/rpm 码)走 5s→10s，末位停在 10s；瞬时型(归因未知)5s。
 * 单次等待硬顶 10s，与重构前 `sensenova.ts` 的 `WINDOW_RETRY_BACKOFF_S` /
 * `MAX_HOLD_DELAY_S` / `COOLDOWN_ON_HOLD` 逐字同值。
 */
const RETRY_BACKOFF_S = WINDOW_RETRY_BACKOFF_S;
const TRANSIENT_BACKOFF_S = COOLDOWN_ON_HOLD;
const MAX_BACKOFF_S = MAX_HOLD_DELAY_S;

/**
 * 这条响应是否值得在连接器内部重试(2026-12-14 用户定案：
 * 「sensenova 的请求策略是内部一直重试，总时间是请求超时时间」)。
 * - 仅 429；401/403/普通 400 是凭据/请求问题，重试无意义；
 * - 额度耗尽(ATTR_ENTITLEMENT)除外——它要立刻交回，让网关换另一个套餐的账号。
 */
function isRetryableRateLimit(status: number, bodyText: string): boolean {
  return status === 429 && classify_rate_limit(bodyText) !== ATTR_ENTITLEMENT;
}

/** 等待秒数：窗口型按 [5,10] 递增(末位停 10s)，瞬时型 5s；都硬顶 10s。 */
function backoffSeconds(bodyText: string, windowedRounds: number): number {
  const attr = classify_rate_limit(bodyText);
  const windowed = attr === ATTR_RPM || attr === ATTR_SHARED;
  const step = windowed
    ? RETRY_BACKOFF_S[Math.min(windowedRounds, RETRY_BACKOFF_S.length - 1)]!
    : TRANSIENT_BACKOFF_S;
  return Math.min(step, MAX_BACKOFF_S);
}

/** 可被 abort 打断的等待——总预算(clientSignal/网关 timer)一到立刻放行重试循环。 */
function waitAbortable(ms: number, signal: AbortSignal | undefined): Promise<void> {
  if (signal?.aborted) return Promise.resolve();
  if (!signal) return new Promise((resolve) => setTimeout(resolve, ms));
  return new Promise((resolve) => {
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    signal.addEventListener("abort", done, { once: true });
  });
}

/**
 * 密码登录失败的退避闸门（账号 → 上次失败时刻，毫秒）—— 插件路径专用。
 *
 * ⚠️ 为什么需要它（2026-12-18 用户报「sensenova 触发风控」）：插件路径的
 * usageOf 每次探针都会重走一遍「JWT 过期 → 密码重登」，旧实现**无任何退避**
 * —— 冷却只闸额度数据（5h），登录失败照样每轮探针重打 `/nova/login`。
 * 风控看频率 ⇒ 这条退避把重登压到「每 5 分钟至多一次」，与原生侧
 * `panel/sensenova.ts` 的 `SN_JWT_RENEW_FAIL_BACKOFF_MS` 同级。
 *
 * 进程内存，重启即清（重启后至多再打一次，风控窗口按分钟计，影响可忽略）。
 */
const SN_LOGIN_FAIL_BACKOFF_MS = 5 * 60_000;
const snLoginFailAt = new Map<string, number>();

/**
 * 面板「额度」（2026-12-14 补，task-28）：控制台 pool-usage → 窗口。
 *
 * ⚠️ sensenova 的额度形态与其它五家**不同**：它要**控制台 JWT**（不是推理用的
 * api_key），JWT 只有约 3 小时寿命。原生路径的探针在 `panel/sensenova.ts` 的
 * `snQuotaFetch` 里（会做 refresh_token 续期 / 密码重登），但那是**装配层**的
 * 私有实现，插件侧拿不到 —— 所以这里用 core 的 `SensenovaAuthFlow` 复用同一套
 * 凭据材料（`raw.console_jwt` / `raw.console_refresh_token` / `refreshSecret` 密码）。
 *
 * ⚠️ **JWT 过期时不能静默降级**：宁可如实报 error（面板显示「读不到」），也不要
 * 拿一个假的到期时间糊过去 —— due-first 的排序键全靠它。
 *
 * ⚠️ **「令牌不可用」的文案必须区分状态**（2026-12-18 用户报：三个号全部
 * 报「无 JWT、续期与密码重登都没成功」，实际是**从来没存过密码** ——
 * `refresh_secret_len=10`）：冻结态优先说「登录已冻结：上游风控中，暂不
 * 自动登录」；解冻后「未保存密码」要说清「去面板补存密码」，「密码已存但
 * 登录被拒」要说清「上游疑似风控、稍后重试」，并受退避/冻结闸约束。
 * ⚠️ 冻结期间 refresh_token 续期也一并冻结（2026-12-20 lead 收窄）——
 * JWT 仍有效时直读 pool-usage 不受影响，那不是登录尝试。
 */
async function usageOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  const raw = snapshot as Record<string, unknown>;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const account = `sensenova/${username}`;

  const consoleJwt = typeof raw["console_jwt"] === "string" ? raw["console_jwt"] : "";
  const refreshToken =
    typeof raw["console_refresh_token"] === "string" ? raw["console_refresh_token"] : "";
  const password = typeof snapshot["refresh"] === "string" ? snapshot["refresh"] : "";

  const flow = new SensenovaAuthFlow(hostFetch);
  // JWT 过期（约 3h）→ 解冻时才走 refresh_token 换新 / 密码重登；冻结期间
  // 这两条**一条都不发**（见下方 frozen 分支，2026-12-20 lead 收窄范围）。
  const exp = consoleJwt ? jwt_expiry_epoch_s(consoleJwt) : null;
  const expired = exp !== null && exp <= Math.floor(Date.now() / 1000) + 30;
  /** 上一次密码登录被拒的原文（退避期内展示用）。 */
  let lastLoginRejected = "";
  /** 本轮是否因退避/冻结而没发起登录（决定被拒文案的口径）。 */
  let backoffActive = false;
  let jwt = consoleJwt;
  /** 本轮续期/重登拿到的**新**控制台 JWT（回给宿主落库，见尾部返回注释）。 */
  let renewedConsoleJwt = "";
  if (!jwt || expired) {
    if (SENSENOVA_LOGIN_STATE.frozen) {
      // 冻结中：不打 /nova/login，**也不打** refresh_token 续期端点（2026-12-20
      // lead 收窄：续期同样是「拿新 JWT」的登录尝试，且三个号都没有可用
      // refresh_token，留着只会每轮探针多打一次注定失败的 token 请求）。
      // 上游风控已确认，用户 2026-12-18 定案「至少不再尝试登录」。
      lastLoginRejected = "登录已冻结：上游风控中，暂不自动登录";
      backoffActive = true;
      // ⚠️ 换新没发生就**空着**：绝不用过期 JWT 冒充有效去打 pool-usage ——
      // 那只会多打一次上游 401，把「登录已冻结」藏成「接口失败」。
      jwt = "";
    } else {
      let renewed = "";
      if (refreshToken) {
        try {
          renewed = await flow.refreshConsoleJwt(account, refreshToken);
        } catch {
          renewed = "";
        }
      }
      // 回落「用密码重新登录」（与原生 snQuotaFetch 同一条路径）。
      if (!renewed && password) {
        // 退避：上次被拒后 5 分钟内不再自动重打 —— 风控看频率，
        // 每 5 分钟一次的自动重登正是加重风控的来源（与原生侧
        // panel/sensenova.ts 的 SN_JWT_RENEW_FAIL_BACKOFF_MS 同级）。
        const lastFailMs = snLoginFailAt.get(account);
        if (lastFailMs !== undefined && Date.now() - lastFailMs < SN_LOGIN_FAIL_BACKOFF_MS) {
          lastLoginRejected = "上次登录刚被拒（5 分钟退避内，不再自动重试）";
          backoffActive = true;
        } else {
          try {
            const fresh = await flow.login(account, username, password);
            renewed = typeof fresh === "string" ? fresh : "";
            if (renewed) snLoginFailAt.delete(account);
          } catch (err) {
            lastLoginRejected = err instanceof Error ? err.message : String(err);
            snLoginFailAt.set(account, Date.now());
          }
        }
      }
      // ⚠️ 换新失败就**空着**：绝不用过期 JWT 冒充有效去打 pool-usage ——
      // 那只会多打一次上游 401，把「令牌不可用」藏成「接口失败」。
      jwt = renewed;
      if (jwt !== "") renewedConsoleJwt = jwt;
    }
  }
  if (!jwt) {
    // 如实报「读不到」：不伪造额度数字，也不给假到期时间。
    // ⚠️ 文案分层（2026-12-18 用户报 + 2026-12-20 lead 收窄）：冻结态**优先**于
    // 「没配密码」—— 冻结期间面板登录入口同样被闸住，提示「去补存密码」用户
    // 无从下手；先说「登录已冻结：上游风控中，暂不自动登录」，解冻后再谈补密码。
    // 旧文案「无 JWT、续期与密码重登都没成功」把「没存密码」与「被拒」混成一句，
    // 用户以为密码错，实际是三个号**从来没存过密码**（refresh_secret_len=10）。
    let error: string;
    if (SENSENOVA_LOGIN_STATE.frozen) {
      error = "登录已冻结：上游风控中，暂不自动登录（解冻后自动恢复）";
    } else if (!password) {
      error =
        "该账号未保存密码，无法自动重登：请在面板为该账号补存密码" +
        "（「登录并抓 key」或「只保存密码」入口）后重试";
    } else if (backoffActive) {
      error = `上游拒绝登录（疑似风控）：${lastLoginRejected}`;
    } else {
      error = `上游拒绝登录（疑似风控）：${lastLoginRejected} —— 请稍后重试或换网络`;
    }
    return {
      windows: [],
      error,
      signIn: "expired",
    };
  }

  const parsed = parse_pool_usage(await flow.fetch_pool_usage(account, jwt));
  // 渠道页显示口径（用户 2026-12-14 定案，截图 `.tmp-shot-2.png`）：
  // 通用池(default)只取 5h/7d 里**剩余较小**的窗口 + **它自己的**重置时刻。
  // ⚠️ 必须只回一个窗口：若两个都回，桥的 quotaSnapshotOf 会把同单位的
  // amount/limit 累加（`core/plugin-protocol/channel-binding.ts:411-458`），
  // 显示成两窗口之和（如 201,259），既不是较小值也不是任何真实窗口余额。
  // 这里预聚合（只针对 sensenova），不动桥的通用聚合逻辑。
  const general = parsed.pools.find((p) => p.pool_type === "default");
  const window = display_window_of({
    w5: general?.w5 ? { remaining: general.w5.remaining, reset_at: general.w5.reset_at, limit: general.w5.limit } : null,
    w7: general?.w7 ? { remaining: general.w7.remaining, reset_at: general.w7.reset_at, limit: general.w7.limit } : null,
  });
  const remaining = window?.remaining ?? null;
  // limit 用被选中窗口自己的上限（与「可用」同源）；旧代码用 parsed.limit（周窗口
  // 聚合）配 5h 的可用，算出来的 used 百分比会张冠李戴。
  const limit = window?.limit ?? null;
  const used =
    limit !== null && limit > 0 && remaining !== null
      ? Math.max(0, Math.min(100, Math.round(((limit - remaining) / limit) * 100)))
      : null;
  // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
  // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
  // 成功」、due-first 排序键全并列。口径：到期时刻 = 选中窗口自己的 reset_at
  // （用户 2026-12-14 定案：显示「较小值 + 该值对应重置时间」）。
  const resetsAt = resetsAtOf({ expires_at: window?.reset_at ?? null });
  // 本轮续期/重登若拿到**新** refresh_token（上游轮换时会下发），一并回给宿主
  // 落库 —— 与原生 panel/sensenova.ts 的 snStoreFlowRefreshToken 同口径。
  // flow 是本轮新建的实例，refreshTokenFor 只会拿到本轮登录/续期缓存的那把，
  // 不会把库里的旧值原样回写。
  const renewedRefreshToken =
    renewedConsoleJwt !== "" ? flow.refreshTokenFor(account) : "";
  return {
    windows: [
      {
        name: "额度",
        used,
        amount: remaining ?? undefined,
        limit: limit ?? undefined,
        ...(resetsAt !== undefined ? { resetsAt } : {}),
      },
    ],
    // ⚠️ 本轮真的换到了新 JWT 才回 "renewed"（不是 kept）的用意：宿主据此把
    // 新令牌写回 vault。旧实现新令牌只在内存用 ⇒ 上轮换发 refresh_token 后
    // 库里旧值失效，每轮额度探测都重打 refresh → 回落密码重登 → 「反复登录」
    // （task-19，2026-12-19 用户痛点「不想反复登录」）。
    signIn: renewedConsoleJwt !== "" ? "renewed" : "kept",
    ...(renewedConsoleJwt !== ""
      ? {
          renewed: {
            consoleJwt: renewedConsoleJwt,
            ...(renewedRefreshToken !== "" ? { consoleRefreshToken: renewedRefreshToken } : {}),
          },
        }
      : {}),
  };
}

const spec: BuiltinChannelSpec = {
  providerId: PLUGIN_ID,
  vendorId: "sensenova",
  name: "SenseNova",
  family: "chat",
  baseUrlOf: () => "https://token.sensenova.cn/v1",
  headersOf: (apiKey) => ({
    Authorization: `Bearer ${apiKey}`,
  }),
  /** 面板额度：控制台 pool-usage（要 JWT，不是推理用的 api_key）。 */
  usageOf,
  /**
   * 2026-12-14 用户定案（task-32）：恢复重构前的「连接器内部一直重试」。
   *
   * 为什么放在插件 fetch 里：c1cc2a1 删掉网关的原生 `runSensenova` 分支后，
   * sensenova 已以 `protocol=plugin` 跑在这一层；这里就是它真正的连接器边界。
   * 语义与旧 `runWithAccount` 完全一致：同账号/同请求体/同模型，429 按
   * [5,10]s 退避反复重试，唯一终止条件是外层 signal（网关用 `real.wait_budget_s`
   * 的剩余预算驱动）；预算耗尽时把最近一次真实 429 原样交回，让网关按错误分类
   * 收尾——不伪造 timeout。非 429 / 额度耗尽不重试（凭据/请求问题等也没用）。
   */
  fetchOf: (baseFetch, getContext, hostFetchIn) => {
    // 宿主 fetch（工厂注入；缺失时回落全局 fetch —— 测试可直接替身）。
    const hostFetch = hostFetchIn ?? globalThis.fetch.bind(globalThis);
    return async (_input, init) => {
      const signal = init?.signal ?? undefined;
      let windowedRounds = 0;
      /** 最近一次真实 429 的原文（预算耗尽时原样交回，用户 2026-11-18 定案）。 */
      let lastRateLimitBody: string | null = null;
      /**
       * 取本账号的**限流恢复时刻**（epoch 秒）；给不出 ⇒ null。
       *
       * ⚠️ 走 `sensenovaRateLimitResetAt`（core 侧）：A 路径读运行期额度缓存
       * （零上游调用），B 路径兜底现查 pool-usage（60s 节流）。
       * 兜底要控制台 JWT —— 凭据 raw 里的 `console_jwt` 就是它；没有 JWT
       * 就给不出（B 路径直接跳过，**绝不**为了查重置时刻去重登）。
       */
      const resetAtOf = async (): Promise<number | null> => {
        const ctx = getContext();
        if (ctx.username === "") return null;
        const jwt = typeof ctx.extra["console_jwt"] === "string" ? ctx.extra["console_jwt"] : "";
        return await sensenovaRateLimitResetAt(
          ctx.username,
          Math.floor(Date.now() / 1000),
          jwt === ""
            ? undefined
            : async () => {
                // B 路径兜底：现查一次 pool-usage（节流由 sensenova-reset 管）。
                const flow = new SensenovaAuthFlow(hostFetch);
                const parsed = parse_pool_usage(
                  await flow.fetch_pool_usage(`sensenova/${ctx.username}`, jwt),
                );
                const general = parsed.pools.find((p) => p.pool_type === "default");
                if (general === undefined) return null;
                return {
                  w5_remaining: general.w5?.remaining ?? null,
                  w7_remaining: general.w7?.remaining ?? null,
                  w5_reset_at: general.w5?.reset_at ?? null,
                  w7_reset_at: general.w7?.reset_at ?? null,
                };
              },
        );
      };
      /**
       * 交回 429 时**附上恢复时刻**（2026-12-15）。
       *
       * ⚠️ 上游 body **原样保留**（不改一个字）；恢复时刻走**自定义 header**。
       * 拿不到时刻 ⇒ 不加这个 header（网关照旧用自己的冷却口径）。
       */
      const withResetAt = async (body: string): Promise<Response> => {
        // ⚠️ 2026-12-16 用户定案:「sensenova 需要根据内容判断是额度耗尽还是
        // 繁忙导致的限流」⇒ **只有额度耗尽(ATTR_ENTITLEMENT)才附窗口重置时刻**;
        // 繁忙限流(ATTR_RPM / ATTR_SHARED / ATTR_UNKNOWN)按规则冷却、**不附**
        // 窗口时刻 —— 窗口 `reset_at` 是「额度回满」的时刻,对 TPM/RPM 这种
        // 「过几分钟就缓过来」的繁忙限流毫无意义,附上去只会让网关白冷到窗口刷新。
        const resetAt =
          classify_rate_limit(body) === ATTR_ENTITLEMENT ? await resetAtOf() : null;
        return new Response(body, {
          status: 429,
          headers: {
            "content-type": "application/json",
            ...(resetAt !== null ? { [SENSENOVA_RESET_AT_HEADER]: String(resetAt) } : {}),
          },
        });
      };
      for (;;) {
        // 总预算由外层 signal 唯一控制（网关 armConnectTimeout = 请求超时时间）。
        // abort 时把最近一次真实 429 交回；baseFetch 的 abort 异常也在这里收敛，
        // 不把裸 AbortError 暴露给网关（与重构前 runWithAccount 同口径）。
        if (signal?.aborted && lastRateLimitBody !== null) {
          return await withResetAt(lastRateLimitBody);
        }
        try {
          const response = await baseFetch(_input, init);
          if (response.ok) return response;
          if (response.status !== 429) return response;
          const bodyText = await response.clone().text().catch(() => "");
          lastRateLimitBody = bodyText;
          // 额度耗尽(ATTR_ENTITLEMENT)不内部重试(交给网关换号),但**仍要**把
          // 窗口恢复时刻用 header 带出去 —— 要走 withResetAt(它只对
          // ATTR_ENTITLEMENT 附头)。旧代码直接 return response ⇒ 恰恰把
          // 「额度耗尽」这一种最需要时刻的形态漏掉了(2026-12-16 修)。
          if (!isRetryableRateLimit(response.status, bodyText)) {
            return classify_rate_limit(bodyText) === ATTR_ENTITLEMENT
              ? await withResetAt(bodyText)
              : response;
          }
          const attr = classify_rate_limit(bodyText);
          if (attr === ATTR_RPM || attr === ATTR_SHARED) windowedRounds += 1;
          const delay = backoffSeconds(bodyText, Math.max(0, windowedRounds - 1));
          await waitAbortable(delay * 1000, signal);
        } catch (err) {
          if (signal?.aborted) {
            // 预算耗尽：交回最近一次真实 429 原文（没有才编一条 rate_limit），
            // 让网关看到上游真实错误，而不是裸 AbortError / 泛泛 timeout。
            return await withResetAt(
              lastRateLimitBody ?? JSON.stringify({ error: { message: "sensenova 请求总超时预算耗尽" } }),
            );
          }
          throw err;
        }
      }
    };
  },
};

const plugin = makeBuiltinPlugin(spec);
export default plugin;
