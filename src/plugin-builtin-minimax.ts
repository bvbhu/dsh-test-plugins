/**
 * MiniMax 自有 magpie 插件 —— 复用 as-one 已有的原生 wire 与凭据，零手工登录。
 *
 * 为什么用 Anthropic 族（不是 chat 族）：
 * minimax 的 LLM 端点 `POST {base}/mavis/api/v1/llm/v1/messages` 是 **Anthropic Messages** 形态
 * （`core/connectors/minimax.ts:6-9` 真机实测），不是 OpenAI chat completions。
 * 桥对 anthropic 族插件会自动把 OpenAI body 转 Anthropic（`toAnthropicRequest`）、
 * 把 SSE 翻译回 OpenAI chunk —— 所以插件只需改写 URL + 头。
 *
 * 凭据复用：`credential.provider = "minimax"`（已有 `minimax/1118`、`minimax/7565`），
 * raw 里 `region` 决定 base URL（cn → `https://agent.minimaxi.com`）。
 *
 * ⚠️ 与签到接口的区别：LLM 端点**不签名、不带设备查询串**（`x-signature`/`yy`/`device_platform`
 * 只属于 `/minimax-cloud/api/v1/*`）。access token 是不透明令牌（`mmoat_…`），约 12 小时过期。
 */

import { makeBuiltinPlugin } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import type { BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import { probe_minimax_quota } from "@as-one/core/src/collector/quota.js";

const MINIMAX_BASE_CN = "https://agent.minimaxi.com";
const MINIMAX_BASE_GLOBAL = "https://agent.minimax.io";

/**
 * 面板「额度」：minimax 计费接口 → 窗口。
 *
 * ⚠️ 凭据构造必须走 `probe_minimax_quota`（内部 `minimaxAccountOf`）：
 * kind=oauth 的行没有 bearer 字段，手搓字段会走 web JWT 路径直接 401
 * （2026-11-07 修，core/collector/quota.ts:629-633 有完整依据）。
 *
 * ⚠️ 首版不接 `onAuthExpired`：插件 usage 钩子拿不到凭据库写回位，
 * token 约 12 小时过期 —— 401 时如实报错，由用户重新登录。
 */
async function usageOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const token = typeof snapshot["secret"] === "string" ? snapshot["secret"] : "";
  const raw = (snapshot["raw"] && typeof snapshot["raw"] === "object"
    ? snapshot["raw"]
    : {}) as Record<string, unknown>;
  const region = typeof raw["region"] === "string" ? raw["region"] : "cn";
  const result = await probe_minimax_quota(
    {
      credentialKey: `minimax/${username}`,
      provider: "minimax",
      username,
      token,
      region,
      // uuid / device_id 都在 raw 里（probe 内部 minimaxAccountOf 要用它们签名）。
      extras: raw,
    },
    { fetchFn: hostFetch },
  );
  return {
    windows: [
      {
        name: "额度",
        // minimax 没有「总额」概念（充值/活动发放），limit 恒 null ——
        // used 百分比算不出来，只摆余额（probe 已按同口径给 limit:null）。
        used: null,
        amount: result.remaining ?? undefined,
        limit: result.limit ?? undefined,
      },
    ],
    signIn: "kept",
  };
}

/** minimax spec —— provider id = `minimax`（provider 行 id）。 */
const spec: BuiltinChannelSpec = {
  providerId: "minimax",
  vendorId: "minimax",
  name: "MiniMax",
  family: "anthropic",
  /** 从凭据 raw 的 `region` 取 base URL。 */
  baseUrlOf(extra: Record<string, unknown>): string {
    const region = typeof extra["region"] === "string" ? extra["region"] : "cn";
    return region === "global" ? MINIMAX_BASE_GLOBAL : MINIMAX_BASE_CN;
  },
  /** minimax LLM 端点只认 Bearer + anthropic-version（不签名、不带设备查询串）。 */
  headersOf(apiKey: string, _extra: Record<string, unknown>): Record<string, string> {
    return {
      Authorization: `Bearer ${apiKey}`,
      "anthropic-version": "2023-06-01",
    };
  },
  /** minimax 的 LLM 端点路径不是标准 `/v1/messages`，而是 `/mavis/api/v1/llm/v1/messages`。 */
  endpointPath: "/mavis/api/v1/llm/v1/messages",
  /** 面板额度：复用 core 的 minimax 计费探针（签名凭据由 probe 内部构造）。 */
  usageOf,
};

export default makeBuiltinPlugin(spec);
