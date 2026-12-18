/**
 * 自带 workbuddy 插件（task-26 渠道插件化，OpenAI 兼容 chat 族）。
 *
 * 为什么不用通用工厂：workbuddy 有一条**出站前提示词改写**的硬要求
 * （2026-11-15 用户定案）——上游对 system/assistant 提示做内容指纹扫描
 * （HTTP 400 / code 11128），宿主身份句必须整段重写成中性形态再发出去。
 * 工厂 loader 把 body 原样透传，改写得在 fetch 里做，所以这里手写 server。
 *
 * 事实（`core/connectors/workbuddy.ts` 实测）：
 * - 端点：`REGION_BASES[region] + /v2/chat/completions`（cn: copilot.tencent.com）。
 * - 头：`build_chat_headers(token, region, uid, domain)`（desktop 身份，
 *   带 Origin/Referer/X-Requested-With/X-CodeBuddy-Request/Accept-Language）。
 * - 凭据：沿用 `provider='workbuddy'` 的现有行（两账号，secret 即 access token），
 *   不改 credential、不让用户重登。
 */
import {
  build_chat_headers,
  normalize_region,
  REGION_BASES,
} from "@as-one/core/src/connectors/workbuddy.js";
import { rewriteHostIdentity } from "@as-one/core/src/connectors/workbuddy-gate.js";
import {
  wbCheckinClaim,
  wbCheckinStatus,
} from "@as-one/core/src/connectors/checkin.js";
import { probe_workbuddy_quota } from "@as-one/core/src/collector/quota.js";
import { resetsAtOf } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import {
  cancelWorkbuddyLogin,
  pollWorkbuddyLogin,
  startWorkbuddyLogin,
  WORKBUDDY_LOGIN_TIMEOUT_MS,
} from "@as-one/core/src/connectors/workbuddy-login.js";
const PLUGIN_ID = "workbuddy";
/**
 * 账号会话是否已被上游拒绝（**只读**判别，2026-12-18 workbuddy 401 排查）。
 *
 * 为什么需要它：计费探针 401 时面板只会显示一条 openresty HTML，用户看成
 * 「额度接口坏了」；真实原因是这个账号的会话被上游吊销了（模型接口同样 401）。
 * 需要在**不消耗任何令牌**的前提下区分「计费接口单独 401」与「整个会话已死」。
 *
 * ⚠️ 绝不能拿 refresh 端点当探测：上游的 refresh token 是**单次轮换**的，
 * 调一次就把库里存的 refresh_token 作废（本次诊断实测：调一次后 12153
 * refresh token revoked，且旧 access token 随即失效）。所以这里只打
 * `GET /v2/plugin/account` —— 纯读会话资料。网关鉴权在路由之前，所以
 * 会话活着时返回 200（或路由结果），会话死了返回 401。
 */
async function probeSessionDead(
  fetchFn: typeof fetch,
  access: string,
  extra: Record<string, unknown>,
): Promise<"dead" | "alive" | "unknown"> {
  const region = normalize_region(String(extra["region"] ?? "cn"));
  const base = (REGION_BASES[region] ?? "https://copilot.tencent.com").replace(/\/+$/, "");
  const headers: Record<string, string> = {
    Authorization: `Bearer ${access}`,
    Accept: "application/json",
  };
  if (typeof extra["domain"] === "string" && extra["domain"] !== "") {
    headers["X-Domain"] = extra["domain"];
  }
  if (typeof extra["uid"] === "string" && extra["uid"] !== "") {
    headers["X-User-Id"] = extra["uid"];
  }
  let resp: Response;
  try {
    resp = await fetchFn(`${base}/v2/plugin/account`, {
      method: "GET",
      headers,
      signal: AbortSignal.timeout(15_000),
    });
  } catch {
    return "unknown";
  }
  // 401 = 网关鉴权层拒绝了这张令牌（与模型接口同一个鉴权层）。
  if (resp.status === 401) return "dead";
  return "alive";
}

/**
 * 扫码登录的轮询间隔(2026-12-14)。
 *
 * 3 秒:上游 pending 应答是轻量 JSON(实测 `{"code":11217,"msg":"login ing..."}`),
 * 但登录本身是**分钟级**动作;1 秒一轮对用户没有实际收益,只会白白多打上游。
 */
const WORKBUDDY_LOGIN_POLL_INTERVAL_MS = 3000;

/** 插件钩子形状（builtin-factory 未导出该类型，这里按契约局部声明）。 */
type BuiltinPlugin = {
  id: string;
  server: (
    _input: unknown,
    options?: Record<string, unknown>,
  ) => Record<string, unknown>;
};

/** 头去重：同名字段大小写不同只留一份（防 content-type 并存合并，trae 踩过的坑）。 */
function dedupeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    if (existing !== undefined) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}

const plugin: BuiltinPlugin = {
  id: PLUGIN_ID,
  server(_input: unknown, options: Record<string, unknown> = {}) {
    const hostFetch =
      typeof options["fetch"] === "function"
        ? (options["fetch"] as typeof fetch)
        : globalThis.fetch.bind(globalThis);

    const accountOf = async (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ): Promise<{ access: string; extra: Record<string, unknown> }> => {
      const snapshot = await getAuth();
      // ⚠️ 快照形状是 magpie 的 auth 对象：`{ type, key, access, cookie, username, ...raw }`
      // —— raw 的字段**摊在顶层**、没有 `secret` 键（`src/plugin-login-host.ts:393-405`）。
      // secret 同时塞在 key/access/cookie 三处，这里三处都认。
      const pick = ["access", "key", "cookie", "secret"] as const;
      let access = "";
      for (const k of pick) {
        const v = snapshot[k];
        if (typeof v === "string" && v.trim() !== "") {
          access = v.trim();
          break;
        }
      }
      if (access.trim() === "") throw new Error(`[${PLUGIN_ID}-plugin] 账号快照里没有 access token`);
      // ⚠️ raw 摊在顶层 → extra 就是快照本身（`raw` 键通常不存在）。
      const raw = (snapshot["raw"] && typeof snapshot["raw"] === "object"
        ? snapshot["raw"]
        : snapshot) as Record<string, unknown>;
      return { access, extra: raw };
    };

    return {
      config(cfg: Record<string, unknown>): void {
        const providers =
          (cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {}) as Record<string, unknown>;
        cfg["provider"] = providers;
        providers[PLUGIN_ID] = {
          name: "WorkBuddy",
          npm: "@ai-sdk/openai-compatible",
          api: REGION_BASES["cn"],
        };
      },

      auth: {
        /**
         * 扫码登录(2026-12-14 用户定案)。
         *
         * 为什么需要:桌面端换号或退出登录会**吊销已导入的会话**(从桌面 App 复制进
         * as-one 的 token 与桌面端那个账号的服务端会话绑定),所以「从桌面端发现/采纳」
         * 那条路随时会坏。这里让 as-one **自己登录一次**,独立持有一份会话 —— 它与桌面端
         * 当前登录哪个账号无关,桌面端之后怎么换号都不影响。
         *
         * 流程(实测):`POST {base}/v2/plugin/auth/state` 拿 state 与授权页 →
         * 用户在浏览器点确认 → 轮询 `GET {base}/v2/plugin/auth/token?state=` →
         * 拿到 access/refresh → `GET {base}/v2/plugin/account` 取身份。
         *
         * `keyless: true`:不提供 key 输入框 —— 这条路的凭据由 OAuth 换回来,
         * 问用户要 key 只会让他去桌面端抓包,那正是本任务要消灭的步骤。
         */
        methods: [
          {
            type: "oauth" as const,
            label: "扫码 / 网页登录",
            keyless: true,
            /**
             * oauth + auto:authorize 只负责「要 state 并给出授权页」,真正的轮询交给
             * callback 闭包(宿主在后台调它,等用户完成授权;无需用户粘 code)。
             */
            async authorize(): Promise<Record<string, unknown>> {
              const started = await startWorkbuddyLogin("cn");
              if ("error" in started) {
                return { type: "failed", error: started.error };
              }
              return {
                url: started.authUrl,
                instructions:
                  "在打开的页面里确认登录(未登录就扫码或输入账号)。完成后窗口会自动关掉,回到这里即可看到账号。",
                method: "auto" as const,
                // 浏览器由面板打开(opened:false),不在这里抢用户的窗口管理权。
                opened: false,
                callback: async (): Promise<Record<string, unknown>> => {
                  // 轮询到终态或超时:宿主给的 callbackMs(600s)与会话生死线同量级,
                  // 这里自己再兜一层,免得宿主超时先到、错误文案说不清到底怎么了。
                  const deadline = Date.now() + WORKBUDDY_LOGIN_TIMEOUT_MS;
                  for (;;) {
                    if (Date.now() > deadline) {
                      cancelWorkbuddyLogin(started.loginId);
                      return { type: "failed", error: "登录超时了,请重新发起" };
                    }
                    const polled = await pollWorkbuddyLogin(started.loginId, "cn");
                    if (polled.done === true) {
                      if ("account" in polled) {
                        return {
                          type: "success",
                          access: polled.account.accessToken,
                          refresh: polled.account.refreshToken,
                          // 宿主按秒落库(normalizeExpiresSeconds),0 = 上游没给就让它自己算。
                          expires:
                            polled.account.expiresAtMs > 0
                              ? Math.floor(polled.account.expiresAtMs / 1000)
                              : undefined,
                          uid: polled.account.uid,
                          metadata: {
                            source: "workbuddy-qr-login",
                            region: "cn",
                            domain: polled.account.domain,
                            ...(polled.account.nickname ? { nickname: polled.account.nickname } : {}),
                            ...(polled.account.uin ? { uin: polled.account.uin } : {}),
                            ...(polled.account.enterpriseId
                              ? { enterprise_id: polled.account.enterpriseId }
                              : {}),
                            ...(polled.account.refreshExpiresAtMs
                              ? { refresh_expires_at_ms: polled.account.refreshExpiresAtMs }
                              : {}),
                          },
                        };
                      }
                      return { type: "failed", error: polled.error };
                    }
                    await new Promise((resolve) => setTimeout(resolve, WORKBUDDY_LOGIN_POLL_INTERVAL_MS));
                  }
                },
              };
            },
          },
        ],

        async loader(
          getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
        ): Promise<{ baseURL: string; fetch: typeof fetch }> {
          const { access, extra } = await accountOf(getAuth);
          const region = normalize_region(String(extra["region"] ?? "cn"));
          const baseURL = REGION_BASES[region];
          const headers = dedupeHeaders({
            ...build_chat_headers(access, region, String(extra["uid"] ?? ""), String(extra["domain"] ?? "")),
            "Content-Type": "application/json",
          });
          const fetchFn = async (_input: string | URL | Request, init?: RequestInit): Promise<Response> => {
            // ⚠️ 出站前两件硬要求（原生 buildWorkbuddyBody 的口径，插件化后必须
            // 在这里复刻，否则上游 400「请求内容不合法」）：
            // ① 宿主身份句整段重写成中性形态（11128 内容指纹扫描）；
            // ② workbuddy 的 chat 端点**恒走 SSE** —— `stream: true` +
            //    `stream_options: { include_usage: true }` 是它认的形态，
            //    非流式请求透传 stream:false 会被拒。
            let bodyText = typeof init?.body === "string" ? init.body : "{}";
            try {
              const body = JSON.parse(bodyText) as {
                messages?: unknown[];
                stream?: boolean;
                stream_options?: unknown;
              };
              if (Array.isArray(body.messages)) {
                const rewritten = rewriteHostIdentity(body.messages);
                if (Array.isArray(rewritten)) body.messages = rewritten;
              }
              body.stream = true;
              body.stream_options = { include_usage: true };
              bodyText = JSON.stringify(body);
            } catch {
              /* body 不是 JSON 就原样发（桥侧已保证是 JSON，这里只是兜底） */
            }
            return hostFetch(`${baseURL.replace(/\/+$/, "")}/v2/chat/completions`, {
              method: "POST",
              headers,
              body: bodyText,
              ...(init?.signal ? { signal: init.signal } : {}),
            });
          };
          return { baseURL, fetch: fetchFn as typeof fetch };
        },

        /**
         * 面板「额度」（2026-12-14 补）：复用 core 的 workbuddy 计费探针。
         *
         * ⚠️ 额度走**计费站**（`www.codebuddy.cn`），不是聊天主机 —— 区域按
         * 凭据 raw 的 `region` 判定，与聊天同口径。
         */
        async usage(
          getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
        ): Promise<Record<string, unknown>> {
          const { access, extra } = await accountOf(getAuth);
          const username = typeof extra["username"] === "string" ? extra["username"] : "";
          let snapshot;
          try {
            snapshot = await probe_workbuddy_quota(
              {
                credentialKey: `${PLUGIN_ID}/${username}`,
                provider: PLUGIN_ID,
                username,
                token: access,
                region: typeof extra["region"] === "string" ? extra["region"] : null,
                uid: typeof extra["uid"] === "string" ? extra["uid"] : null,
                enterprise_id:
                  typeof extra["enterprise_id"] === "string" ? extra["enterprise_id"] : null,
                extras: extra,
              },
              { fetchFn: hostFetch },
            );
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            // ⚠️ 只有计费接口 **HTTP 401** 才值得怀疑「会话已死」：那通常是
            // openresty/APISIX 在鉴权层拒了这张令牌（不是业务错误）。
            // 再用只读的 /v2/plugin/account 二次确认；确认后回可操作文案 +
            // `signIn:"expired"`，面板显示「登录已失效，请重新接入账号」而不是
            // 一条看不懂的 HTML 401。其它失败（5xx/超时/解析）原样抛出，不猜。
            if (/计费接口 HTTP 401\b/.test(detail) && (await probeSessionDead(hostFetch, access, extra)) === "dead") {
              return {
                error:
                  "登录已失效：上游已拒绝该账号的会话（模型与计费接口均 401）。" +
                  "请在渠道页重新扫码登录该账号，登录后会就地覆盖当前座位，不会新建账号。",
                signIn: "expired",
              };
            }
            throw err;
          }
          const limit = snapshot.limit;
          const remaining = snapshot.remaining;
          const used =
            limit !== null && limit > 0 && remaining !== null
              ? Math.max(0, Math.min(100, Math.round(((limit - remaining) / limit) * 100)))
              : null;
          // ⚠️ **必须带 resetsAt**（2026-12-14 修，task-28）：不带 → 面板额度快照
          // `expires_at` 恒 null → 「到期时间是必读项」判负 → 渠道页报「0/11 个账号
          // 成功」、due-first 排序键全并列。口径：probe 快照的 `expires_at` 是唯一来源。
          const resetsAt = resetsAtOf(snapshot);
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
        },

        /**
         * 面板「签到」（2026-12-14 补）：workbuddy 每日签到。
         *
         * ⚠️ 插件协议把「查状态 / 领取」压成同一个钩子（宿主不传 claim 标志），
         * 所以这里自己判：已签 → done；没签 → 领一次（幂等：上游用
         * HTTP 400 + code 10001 表达「今天已签到」，`wbCheckinClaim` 已收敛成
         * `already:true`，不是失败）。
         *
         * ⚠️ 签到只在**国内版**有（国际版订阅制）；`wbCheckinStatus` 会抛
         * `CheckinRegionError`，由宿主如实显示。
         */
        async checkin(
          getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
        ): Promise<Record<string, unknown>> {
          const { access, extra } = await accountOf(getAuth);
          const account = {
            index: 0,
            username: typeof extra["username"] === "string" ? extra["username"] : "",
            token: access,
            domain: typeof extra["domain"] === "string" ? extra["domain"] : null,
            uid: typeof extra["uid"] === "string" ? extra["uid"] : null,
            enterprise_id:
              typeof extra["enterprise_id"] === "string" ? extra["enterprise_id"] : null,
          };
          const opts = { fetchFn: hostFetch };
          const status = await wbCheckinStatus(account, opts);
          if (status.today_checked_in) {
            return {
              outcome: "done",
              credit: status.today_credit,
              streak: status.streak_days,
              message: "今日已签到",
            };
          }
          const claim = await wbCheckinClaim(account, opts);
          if (claim.already) {
            return {
              outcome: "done",
              credit: 0,
              streak: claim.streak_days,
              message: claim.message || "今日已签到",
            };
          }
          return {
            outcome: "claimed",
            credit: claim.credit,
            streak: claim.streak_days,
            message: claim.message || "已签到",
          };
        },
      },

      provider: {
        id: PLUGIN_ID,
        async models(
          _provider: unknown,
          ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
        ): Promise<Record<string, unknown>> {
          // ⚠️ 与自带插件工厂的默认实现同口径(2026-12-15 修「假模型」):
          // 「没有上游目录能力」= 空清单。旧实现回传 `{ models: [], extra }`,
          // `extra` 是凭据 raw(不是模型目录),宿主侧把对象键名当模型 id ⇒
          // 刷出 `extra`/`models` 两个假模型。这里只回空包装,不回凭据元数据。
          void ctx;
          return { models: [] };
        },
      },
    };
  },
};

export default plugin;
