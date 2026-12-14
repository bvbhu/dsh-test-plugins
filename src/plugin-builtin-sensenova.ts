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
} from "@as-one/core/src/connectors/sensenova-usage.js";

export const PLUGIN_ID = "sensenova";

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
  let jwt = consoleJwt;
  // JWT 过期（约 3h）→ 先试 refresh_token 换新（不用密码、不触风控）。
  const exp = consoleJwt ? jwt_expiry_epoch_s(consoleJwt) : null;
  const expired = exp !== null && exp <= Math.floor(Date.now() / 1000) + 30;
  if (!jwt || expired) {
    if (refreshToken) {
      try {
        jwt = await flow.refreshConsoleJwt(account, refreshToken);
      } catch {
        jwt = "";
      }
    }
    // 回落「用密码重新登录」（与原生 snQuotaFetch 同一条路径）。
    if (!jwt && password) {
      try {
        const fresh = await flow.login(account, username, password);
        jwt = typeof fresh === "string" ? fresh : "";
      } catch {
        jwt = "";
      }
    }
  }
  if (!jwt) {
    // 如实报「读不到」：不伪造额度数字，也不给假到期时间。
    return {
      windows: [],
      error: "sensenova 控制台令牌不可用（无 JWT、续期与密码重登都没成功）",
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
    signIn: "kept",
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
};

const plugin = makeBuiltinPlugin(spec);
export default plugin;
