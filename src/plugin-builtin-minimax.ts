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

import { randomUUID } from "node:crypto";

import { makeBuiltinPlugin } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import type { BuiltinChannelSpec, BuiltinHookContext } from "@as-one/core/src/plugin-protocol/builtin-factory.js";import { probe_minimax_quota } from "@as-one/core/src/collector/quota.js";
import {
  minimaxDeviceChallenge,
  minimaxDeviceToken,
  minimaxMembershipIdentity,
  minimaxSigninClaim,
  minimaxSigninStatus,
  type MinimaxAccount,
} from "@as-one/core/src/connectors/minimax-signin.js";
import { minimaxAccountOf, MINIMAX_IDENTITY_TIMEOUT_MS } from "@as-one/core/src/connectors/minimax-signin.js";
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
 * 把宿主续期通道（`renewCredential`）转成 core 网络层的 `onAuthExpired` 回调。
 *
 * 为什么这样接：`probe_minimax_quota` 与 `minimaxSigninStatus` 都已经内建
 * 「401/403 → 调 onAuthExpired → 用新 token 重试一次」的语义（`minimax-signin.ts:109-128`）：
 * 续期回调只需返回带新 token 的账号。这里按显式 username 让宿主续期（复用
 * `renewMinimaxAccount` 的单飞 + `vault.rotate`），把新 token 塞回账号副本。
 *
 * ⚠️ 只认 401/403 是 core 的判定，插件这层不猜「探测失败 = token 过期」——
 * 网络抖动不会触发续期，避免浪费 refresh / 触发限流。
 */
function renewHookOf(
  ctx:
    | {
        access: string;
        extra: Record<string, unknown>;
        username: string;
        renewCredential?: (username: string) => Promise<{ access: string } | null>;
      }
    | undefined,
): ((account: MinimaxAccount) => Promise<MinimaxAccount | null>) | undefined {
  const renew = ctx?.renewCredential;
  if (renew === undefined || !ctx || ctx.username === "") return undefined;
  return async (account: MinimaxAccount): Promise<MinimaxAccount | null> => {
    const out = await renew(ctx.username);
    if (out === null) return null;
    // bearer 跟随 kind=oauth 的 token 一起换（桌面凭据），否则下次请求仍用旧 token。
    return { ...account, token: out.access, bearer: account.bearer ? out.access : null };
  };
}

/**
 * 面板「额度」：minimax 计费接口 → 窗口。
 *
 * ⚠️ 凭据构造必须走 `probe_minimax_quota`（内部 `minimaxAccountOf`）：
 * kind=oauth 的行没有 bearer 字段，手搓字段会走 web JWT 路径直接 401
 * （2026-11-07 修，core/collector/quota.ts:629-633 有完整依据）。
 *
 * 凭据续期（2026-12-16，用户报「minimax 为什么老是账号登录失效」）：access token
 * 约 12 小时过期，refresh_secret 长期有效。**模型请求路径**已由本插件的 `fetchOf`
 * 接上「401/403 → 请求宿主 `options.renewCredential(username)` 续期 → 重试一次」；
 * 这里给额度路径接同一个通道（通过 probe 的 `onAuthExpired`）。面板额度探测路径的
 * 原生续期（`probe_minimax_quota` 在 panel/channels-sync.ts 的 onAuthExpired）行为不变。
 */
async function usageOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
  ctx?: BuiltinHookContext,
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
    {
      fetchFn: hostFetch,
      ...(renewHookOf(ctx) ? { onAuthExpired: renewHookOf(ctx)! } : {}),
    },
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
    // 上游账号身份（task-25，2026-12-19 用户实测「修了判重仍重复出座位」）：
    // probe 每轮打 membership，快照带回 op_group_id；宿主 pluginUsage 收到后
    // 回填写进 raw —— 判重链第 1 级（op_group_id 命中已有座位）只认 raw.opGroupId，
    // 历史座位没有它 ⇒ 同账号重登每轮堆 #N。值没变宿主不写库。
    ...(result.opGroupId ? { opGroupId: result.opGroupId } : {}),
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
 *
 * 凭据续期（2026-12-16）：token 过期时 `minimaxSigninStatus` 回 401 ⇒
 * 「签到查询失败」。接宿主 `renewCredential`，401/403 时由 core 内建的
 * `onAuthExpired` 续期并重试一次（网络抖动不触发续期）。
 */
async function checkinOf(
  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  hostFetch: typeof fetch,
  ctx?: BuiltinHookContext,
): Promise<Record<string, unknown>> {
  const snapshot = await getAuth();
  const { account } = minimaxAccountOfSnapshot(snapshot);
  const renew = renewHookOf(ctx);
  const opts = {
    fetchFn: hostFetch,
    ...(renew ? { onAuthExpired: renew } : {}),
  };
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
  /**
   * 设备码登录 / 重新授权（2026-12-16，用户报「minimax 没有手动触发的登录功能」）。
   *
   * 背景：access token 约 12 小时过期，refresh_token 被上游轮换作废后（实测
   * `this refresh token can no longer be used`）只能重新授权；原先唯一入口是
   * 命令行 `scripts/minimax-device-login.mjs`。这里把同一流程（RFC 8628 +
   * PKCE S256）搬进插件 —— 面板「接入账号」区自动出现登录入口，点开即发起。
   *
   * 流程：authorize 申请设备码（一次 POST）→ 面板打开 verification_uri_complete
   * 让用户授权 → 宿主后台跑 callback 轮询 token（`method:"auto"`，与 workbuddy
   * 扫码同一模式）→ 成功后由宿主 persistSuccess 写 vault（插件不碰库）。
   *
   * ⚠️ 设备指纹：每次授权生成**新** uuid / device_id（官方客户端每账号一套，
   * 签名请求要用；旧指纹绑定的旧会话本来就已失效，不复用 —— 脚本同款定案）。
   * ⚠️ 身份：access token 是不透明令牌（`mmoat_…`），uid 按 id_token/access_token
   * 的 claims 取 phone/email/user_id。**全都没有时不写 uid**（task-9，2026-12-18）：
   * 早前的兜底是 access_token 哈希（`mm-<sha256前8>`）—— access_token 每次登录
   * 都变 ⇒ uid 每次都变 ⇒ accountKeyOf 判重永远失败 ⇒ 同一账号每次重登都开新
   * 座位（minimax#2/#3…），旧行被上游作废 refresh_token 变死号。
   * ⚠️ 上游账号身份（task-24，2026-12-19 用户报「我今天早上登录的是两个不同的
   * 账号」）：uid 全空时判重只能按 region，而 region 挡不住「同一账号的两个设备
   * 会话」—— 实测 `minimax` 与 `minimax#3` 的 `op_group_id` 逐字相同（额度、发放
   * 明细也逐字相同）。所以 callback 换到新 token 后**只读**打一次 membership，
   * 取 `op_group_id` 随 metadata 带回，宿主据此优先按它判重（命中已有座位就地
   * 覆盖，不开新座位）。探测失败（网络/401/字段缺失）就不写 opGroupId，宿主
   * 退化到旧判据（region → uid → 新建），登录照常成功。
   * ⚠️ 区域：当前用户两个号都是国内版（account.minimax.cn）；国际版如需再扩。
   */
  authMethods: [
    {
      type: "oauth" as const,
      label: "设备码登录 / 重新授权",
      keyless: true,
      async authorize(hostFetch: typeof fetch): Promise<Record<string, unknown>> {
        const device = await minimaxDeviceChallenge("cn", { fetchFn: hostFetch });
        return {
          url: device.verifyUrl,
          instructions:
            `在打开的页面里登录并授权（国内版，用户码 ${device.userCode}）。` +
            "完成后这里会自动继续，无需手动刷新。",
          method: "auto" as const,
          // 浏览器由面板打开（opened:false），不抢用户的窗口管理权。
          opened: false,
          callback: async (
            _code?: string,
            opts?: { signal?: AbortSignal },
          ): Promise<Record<string, unknown>> => {
            const tok = await minimaxDeviceToken(device, "cn", {
              fetchFn: hostFetch,
              signal: opts?.signal,
            });
            // 身份优先级与脚本一致：phone > email > user_id。全都没有时**不写 uid**
            // （task-9：不再用 access_token 哈希兜底 —— 它每次登录都变，会让
            // accountKeyOf 判重永远失效、每次重登开新座位；座位复用由宿主按
            // 上游 op_group_id → region 做，见 authMethods 的 docstring）。
            const uid = tok.phone || tok.email || tok.userId || "";
            // metadata → raw_json（persistSuccess）：形状与脚本/既有行逐字对齐。
            const metadata: Record<string, unknown> = {
              kind: "oauth",
              region: "cn",
              uuid: randomUUID(),
              device_id: String(Math.floor(10000000 + Math.random() * 89999999)),
              user_id: tok.userId,
              email: tok.email,
              phone: tok.phone,
              source: "device",
            };
            // 上游账号身份（task-24）：换到新 token 后**只读**打一次 membership，
            // `op_group_id` 是账号级身份（同账号两个设备会话也相同）。写进 metadata
            // ⇒ 随 result.metadata 落进 raw_json，供判重与面板展示。
            // ⚠️ 探测失败（网络/401/超时/字段缺失）**不写** opGroupId —— 宿主退化到
            // 旧判据（region → uid → 新建），登录照常成功；探测绝不触发续期。
            let opGroupId: string | undefined;
            try {
              const identity = await minimaxMembershipIdentity(
                minimaxAccountOf({ token: tok.accessToken, region: "cn", extra: metadata }),
                { fetchFn: hostFetch, timeoutMs: MINIMAX_IDENTITY_TIMEOUT_MS },
              );
              if (identity !== null) opGroupId = identity.opGroupId;
            } catch {
              /* 身份探测失败不影响登录：宿主按旧判据判重 */
            }
            return {
              type: "success" as const,
              access: tok.accessToken,
              refresh: tok.refreshToken,
              // 宿主按秒落库（normalizeExpiresSeconds）。
              ...(tok.expiresInS !== null && tok.expiresInS > 0
                ? { expires: Math.floor(Date.now() / 1000) + tok.expiresInS }
                : {}),
              // 空串时整个键都不给（persistSuccess 对「无 uid + metadata.region」
              // 走座位复用，不会把空串当身份）。
              ...(uid !== "" ? { uid } : {}),
              metadata: opGroupId !== undefined ? { ...metadata, opGroupId } : metadata,
            };
          },
        };
      },
    },
  ],
  /** 面板额度：复用 core 的 minimax 计费探针（签名凭据由 probe 内部构造）。 */
  usageOf,
  /** 面板签到：复用 core 的 minimax 签到面板（已签 → done；未签 → 领一次）。 */
  checkinOf,
  /**
   * 出站 fetch 包装：**401/403 → 自动续期 → 重试一次**（2026-12-16 用户报
   * 「minimax 为什么老是账号登录失效」）。
   *
   * 根因：access token（`mmoat_…`）约 12 小时过期，refresh_secret 长期有效；
   * 原生额度探测路径早已接了 `onAuthExpired` 自动续期（`panel/minimax-renew.ts`），
   * 但插件化的**模型请求路径**没接 —— 401 只能手动重登。这里补上。
   *
   * 做法：续期能力由宿主经 `options.renewCredential(username)` 注入（宿主闭包
   * 复用 `renewMinimaxAccount`：单飞合并 + `vault.rotate` 写回 + 上游真实原因），
   * 插件只负责「401 时请求续期、拿新 token 重试一次」。
   *
   * ⚠️ 只重试**一次**（与 `minimax-signin.ts:112` 同口径：续期后仍 401 说明
   * refresh_token 也废了，再试无意义）。
   * ⚠️ 续期请求带**显式 username**（凭据快照顶层）——两个账号共用 provider，
   * 不带账号会串号写回。
   * ⚠️ 无 refresh_secret / 续期失败 ⇒ 原样交回 401（不伪造错误体，由桥分类器报）。
   */
  fetchOf: (baseFetch, getContext) => {
    /** 当前 token：初始取 loader 快照，续期成功后更新（同一包装 fetch 的后续请求用新 token）。 */
    let currentAccess = getContext().access;
    /** 带**当前** token 发一次：覆盖 `Authorization`（baseFetch 闭包里的头是 loader 时的旧 token）。 */
    const send = (input: string | URL | Request, init?: RequestInit): Promise<Response> => {
      if (init === undefined) return baseFetch(input);
      const headers = new Headers(init.headers);
      headers.set("Authorization", `Bearer ${currentAccess}`);
      return baseFetch(input, { ...init, headers });
    };
    return async (input, init) => {
      const response = await send(input, init);
      if (response.status !== 401 && response.status !== 403) return response;
      const ctx = getContext();
      if (ctx.renewCredential === undefined) return response;
      const username = ctx.username;
      if (username === "") return response;
      let renewed: { access: string } | null = null;
      try {
        renewed = await ctx.renewCredential(username);
      } catch (err) {
        // 续期被拒（invalid_grant 等确定答案）：把真实原因带进交回的错误体，
        // 而不是让用户只看到裸 401（用户报「老是账号登录失效」就是因为看不到原因）。
        //
        // ⚠️ 这里**只透传**宿主的错误文本（task-9，2026-12-18）：宿主续期闭包
        // （setup.renewCredentialOf → renewMinimaxAccount）已经带了
        // 「minimax 自动续期失败: …」前缀，插件再包一层会变成
        // 「minimax 自动续期失败: minimax 自动续期失败: …」双前缀。
        return new Response(
          JSON.stringify({
            type: "error",
            error: {
              type: "authentication_error",
              message: err instanceof Error ? err.message : String(err),
            },
          }),
          { status: response.status, headers: { "content-type": "application/json" } },
        );
      }
      if (renewed === null) return response;
      // 非字符串 body（流/FormData）：不冒险重放，直接交回原 401。
      if (typeof init?.body !== "string" && init?.body !== undefined) return response;
      currentAccess = renewed.access;
      return send(input, init);
    };
  },
};

export default makeBuiltinPlugin(spec);
