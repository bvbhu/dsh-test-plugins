/**
 * 自带 astudio 插件（responses 族，task-26）。
 *
 * 事实（`core/connectors/astudio.ts` 实测）：
 * - 端点：`ASTUDIO_MODEL_BASE` + `ASTUDIO_RESPONSES_PATH`（`/model-gateway/v1/responses`）。
 * - 头：`build_astudio_model_headers(token, stream)` —— Bearer + 风控头
 *   （clientType=21 / studioVersion / X-Client-Type / lang-code / User-Agent）。
 * - 凭据：secret 槽就是 **modelBearerToken**（长期 token，无 refresh；
 *   `getToken` 直接用 `creds.secret`，L294-306）。raw 里的 ssoSessionId/cookie_token
 *   是计费站与 agent 端点用的，模型端点不需要。
 * - wire：responses 族（`@ai-sdk/openai`），body 与响应翻译由桥侧
 *   `toResponsesRequest` / `createResponsesChunkTranslator` 做。
 *
 * ⚠️ 已知缺口：桥侧 `toResponsesRequest(base, model)` 用**默认 quirks**
 * （`core/connectors/plugin-bridge.ts:572`），astudio 方言开关
 * （`ASTUDIO_QUIRKS`：systemField=instructions / sendTools / imageShape=string /
 * effortShape=reasoning_effort）未透传 —— 若上游 400，先补桥的 quirks 透传
 * 再做插件侧调整（记录在 task-26 剩余风险）。
 */
import { makeBuiltinPlugin, type BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import {
  ASTUDIO_MODEL_BASE,
  ASTUDIO_RESPONSES_PATH,
  build_astudio_model_headers,
} from "@as-one/core/src/connectors/astudio.js";
import { astudioCheckin, astudioProbeQuota } from "@as-one/core/src/connectors/astudio-usage.js";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";

/**
 * 面板「额度」（2026-12-14 补）：复用 core 的 AStudio 积分余额探针。
 *
 * ⚠️ 额度走**计费站**，用 raw 里的 Cookie 三件套（ssoSessionId/accountId/token）。
 *
 * ⚠️ 快照形状是 magpie 的 auth 对象：`{ type, key, access, cookie, username, ...raw }`
 * —— raw 的字段**摊在顶层**、没有 `secret` 键（`src/plugin-login-host.ts:393-405`）。
 */
async function usageOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  const raw = snapshot as Record<string, unknown>;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await astudioProbeQuota(
    {
      credentialKey: `astudio/${username}`,
      provider: "astudio",
      username,
      token:
        typeof snapshot["access"] === "string" && snapshot["access"] !== ""
          ? snapshot["access"]
          : typeof snapshot["key"] === "string"
            ? snapshot["key"]
            : typeof snapshot["cookie"] === "string"
              ? snapshot["cookie"]
              : "",
      extras: raw,
    },
    { fetchFn: hostFetch },
  );
  const limit = result.limit;
  const remaining = result.remaining;
  const used =
    limit !== null && limit > 0 && remaining !== null
      ? Math.max(0, Math.min(100, Math.round(((limit - remaining) / limit) * 100)))
      : null;
  // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
  // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
  // 成功」、due-first 排序键全并列。口径：probe 快照的 `expires_at` 是唯一来源
  // （astudio 探针取「有余额池中最早的 NextExpireTime」）。
  const resetsAt = resetsAtOf(result);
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

/**
 * 面板「签到」（2026-12-14 补）：AStudio 每日登录赠送。
 *
 * ⚠️ 签到走**计费站**（不是模型端点），用的是 raw 里的
 * ssoSessionId/accountId/cookie_token —— 凭据快照里原样带着。
 */
async function checkinOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  // ⚠️ raw 的字段摊在快照顶层（accountSnapshotOf 展开 row.raw），
  // 没有 `raw` 键、也没有 `secret` 键。
  const raw = snapshot as Record<string, unknown>;
  const username = typeof snapshot["username"] === "string" ? snapshot["username"] : "";
  const result = await astudioCheckin(
    {
      index: 0,
      username,
      ssoSessionId: typeof raw["ssoSessionId"] === "string" ? raw["ssoSessionId"] : null,
      accountId: typeof raw["accountId"] === "string" ? raw["accountId"] : null,
      token:
        typeof raw["cookie_token"] === "string" && raw["cookie_token"] !== ""
          ? raw["cookie_token"]
          : typeof raw["token"] === "string" && raw["token"] !== ""
            ? raw["token"]
            : typeof snapshot["cookie"] === "string" && snapshot["cookie"] !== ""
              ? snapshot["cookie"]
              : typeof snapshot["access"] === "string"
                ? snapshot["access"]
                : null,
      extras: raw,
    },
    { fetchFn: hostFetch, confirm: true },
  );
  if (result.already) {
    return { outcome: "done", credit: result.credit, message: result.message };
  }
  if (result.claimed) {
    return { outcome: "claimed", credit: result.credit, message: result.message };
  }
  return { outcome: "failed", message: result.message };
}

const spec: BuiltinChannelSpec = {
  providerId: "astudio",
  vendorId: "astudio",
  name: "AStudio",
  family: "responses",
  baseUrlOf: () => ASTUDIO_MODEL_BASE,
  endpointPath: ASTUDIO_RESPONSES_PATH,
  headersOf: (apiKey) => build_astudio_model_headers(apiKey, true),
  /** 面板额度：积分余额 + 会员状态（走计费站，凭据用 raw 里的 Cookie 三件套）。 */
  usageOf,
  /** 面板签到：每日登录赠送（走计费站，凭据用 raw 里的 Cookie 三件套）。 */
  checkinOf,
};

const plugin = makeBuiltinPlugin(spec);

export default plugin;
