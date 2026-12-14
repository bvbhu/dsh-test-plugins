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
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import type { BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";import { probe_minimax_quota } from "@as-one/core/src/collector/quota.js";
import {
  minimaxSigninClaim,
  minimaxSigninStatus,
} from "@as-one/core/src/connectors/minimax-signin.js";
import { minimaxAccountOf } from "@as-one/core/src/connectors/minimax-signin.js";
import {
  panelClaimedToday,
  panelTodayPoints,
} from "@as-one/core/src/connectors/minimax-wire.js";

const MINIMAX_BASE_CN = "https://agent.minimaxi.com";
const MINIMAX_BASE_GLOBAL = "https://agent.minimax.io";

/**
 * 凭据快照 → minimax 签名账号（凭据构造的唯一真源，勿手搓字段）。
 *
 * ⚠️ 快照形状是 magpie 的 auth 对象：`{ type, key, access, cookie, username, ...raw }`
 * —— **没有 `secret` 字段**（`src/plugin-login-host.ts:393-405` 的 accountSnapshotOf）。
 * secret 同时塞在 key/access/cookie 三处，不同插件读不同字段 —— 这里三处都认。
 */
function minimaxAccountOfSnapshot(snapshot: Record<string, unknown>) {
  const raw = (snapshot["raw"] && typeof snapshot["raw"] === "object"
    ? snapshot["raw"]
    : {}) as Record<string, unknown>;
  // ⚠️ raw 的字段直接摊在快照顶层（accountSnapshotOf 把 row.raw 展开在最外层），
  // 所以 `raw` 这个键通常**不存在** —— 真数据就在快照本身。
  const flat = snapshot as Record<string, unknown>;
  const token =
    typeof snapshot["access"] === "string" && snapshot["access"] !== ""
      ? snapshot["access"]
      : typeof snapshot["key"] === "string" && snapshot["key"] !== ""
        ? snapshot["key"]
        : typeof snapshot["cookie"] === "string" && snapshot["cookie"] !== ""
          ? snapshot["cookie"]
          : typeof snapshot["secret"] === "string"
            ? snapshot["secret"]
            : "";
  const region = typeof flat["region"] === "string" ? flat["region"] : "cn";
  return {
    account: minimaxAccountOf({ token, region, extra: flat }),
    raw: flat,
  };
}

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
  const { account, raw } = minimaxAccountOfSnapshot(snapshot);
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await probe_minimax_quota(
    {
      credentialKey: `minimax/${username}`,
      provider: "minimax",
      username,
      token: account.token,
      region: account.region,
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
        // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
        // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
        // 成功」、due-first 排序键全并列。口径：probe 快照的 `expires_at` 是唯一来源
        // （minimax 的 `earliestGrantExpiry` 已算好「还有余额的发放里最早到期」）。
        ...(resetsAtOf(result) !== undefined ? { resetsAt: resetsAtOf(result) } : {}),
      },
    ],
    signIn: "kept",
  };
}

/**
 * 面板「签到」：查 7 天签到面板 → 今日状态（2026-12-14 补）。
 *
 * ⚠️ 插件协议把「查状态 / 领取」压成同一个钩子（宿主不传 claim 标志），
 * 所以这里自己判：已签 → done；没签 → 领一次（claim 幂等，已领时上游回
 * `claim_result=2`，不报错）。
 *
 * ⚠️ 签到接口要**签名 + 设备查询串**（`x-signature`/`yy`/`device_platform`），
 * 与 LLM 端点不同 —— 凭据必须走 `minimaxAccountOf` 构造。
 */
async function checkinOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  const { account } = minimaxAccountOfSnapshot(snapshot);
  const opts = { fetchFn: hostFetch };
  const panel = await minimaxSigninStatus(account, opts);
  if (panelClaimedToday(panel)) {
    return {
      outcome: "done",
      credit: panelTodayPoints(panel),
      message: "今日已签到",
    };
  }
  const claim = await minimaxSigninClaim(account, opts);
  return {
    outcome: "claimed",
    credit: claim.points,
    message: "已签到",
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
  /** 面板签到：复用 core 的 minimax 签到面板（已签 → done；未签 → 领一次）。 */
  checkinOf,
};

export default makeBuiltinPlugin(spec);
