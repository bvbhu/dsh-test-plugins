/**
 * 通用「自有渠道插件」工厂 —— 把 as-one 已有的原生 wire 实现包装成 magpie 插件。
 *
 * 为什么要有这个工厂（2026-12-14 用户 m79283 定案）：
 * 第三方 magpie 插件的问题不在「插件」，在**它模拟的客户端身份**——
 * 第三方 `opencode-trae-auth` 以 SOLO/app 身份发请求 → Trae 拒（4011 长拒绝）；
 * as-one 原生连接器以 IDE 身份发请求 → 同一账号 HTTP 200。
 * 所以方向是：**保留 as-one 已有的原生 wire 实现与凭据，只把对外接口包装成 magpie 插件**。
 * 本工厂就是那个「包装层」——每接一个渠道只需给一份 spec，不写重复的插件骨架。
 *
 * 为什么 provider id 直接用 provider 行 id（不用 `<vendor>-ide`）：
 * 凭据表按 **provider 行 id** 存取（`core/config/setup.ts:837` 的 `vault.secretsFor(pdef.id)`、
 * `core/config/channels-sync.ts:363` 的 `vault.get(pid, username)`），**没有「插件 id」这一层**。
 * 用行 id 则凭据/网关/额度三处零改动自动对齐；用 `-ide` 后缀则必须额外加映射。
 *
 * 线族（family）由 spec 声明的 npm 决定（`familyOfNpm`），桥据此：
 * - chat 族 → body 原样透传、URL 拼 `/chat/completions`、响应原样回
 * - anthropic 族 → 桥把 OpenAI body 转 Anthropic（`toAnthropicRequest`）、URL 拼 `/v1/messages`、响应翻回 OpenAI chunk
 * - responses 族 → 同理（`toResponsesRequest`）
 * ⇒ **插件只需改写 URL + 头，body/响应翻译由桥做**。
 */

import type { PluginFamily } from "./normalize.js";

/**
 * 续期通道（2026-12-16）：按**显式账号名**向宿主请求「用 refresh_secret 换新 token
 * 并写回凭据库」。返回 `{access}` = 已续期可重试一次；`null` = 无 refresh_secret /
 * 不可续期；抛错 = 上游拒绝的真实原因。缺省 = 宿主没接续期通道。
 */
export type RenewCredentialFn = (username: string) => Promise<{ access: string } | null>;

/**
 * 插件钩子（usage/checkin/fetch）可拿到的**账号上下文**（2026-12-16）。
 *
 * 与 `fetchOf` 的 getContext 同款口径：账号快照里的 access/extra/username +
 * 宿主注入的 `renewCredential`。usage/checkin 也要能续期 —— 早先只给
 * `(getAuth, hostFetch)`，token 过期时额度/签到路径 401 只能如实报错。
 */
export interface BuiltinHookContext {
  baseURL: string;
  access: string;
  extra: Record<string, unknown>;
  username: string;
  renewCredential?: RenewCredentialFn;
}

/** 通用渠道插件 spec —— 每渠道一份，工厂据此生成插件。 */
export interface BuiltinChannelSpec {
  /** 插件里的 provider id = provider 行 id（如 "minimax"）。 */
  providerId: string;
  /** credential.provider（如 "minimax"）—— 与 providerId 相同，用于日志/分类器查找。 */
  vendorId: string;
  /** 展示名（config 钩子里写 `name`）。 */
  name: string;
  /** 线族（决定 npm 与 URL 后缀）。 */
  family: PluginFamily;
  /** 从凭据 raw 取/算 base URL。 */
  baseUrlOf(extra: Record<string, unknown>): string;
  /** 构造请求头（apiKey = 凭据 secret，extra = 凭据 raw）。 */
  headersOf(apiKey: string, extra: Record<string, unknown>): Record<string, string>;
  /**
   * 端点路径覆盖（如 minimax 是 `/mavis/api/v1/llm/v1/messages` 而非标准 `/v1/messages`）。
   * 不给则用 `pathOfFamily(family)` 的标准后缀。
   */
  endpointPath?: string;
  /**
   * 登录方式（2026-12-16，用户报「minimax 没有手动触发的登录功能」）：声明后工厂
   * 把它编进 `auth.methods`，面板「接入账号」区（`pluginMethods` 驱动的通用渲染）
   * **自动出现登录入口**，无需改 panel-ui。
   *
   * `authorize(hostFetch)` 只拿宿主 fetch（设备码申请等出站请求走它，用户代理生效）；
   * 落库由宿主登录链路负责（`plugin-login-host.ts` 的 persistSuccess 写 vault），
   * 插件不碰库。返回重定向形状（`{url, method:"auto", opened:false, callback}`）
   * 时 callback 由宿主在后台轮询 —— 与 workbuddy 扫码登录同一模式。
   */
  authMethods?: Array<{
    type: "oauth" | "api";
    label: string;
    keyless?: boolean;
    authorize(
      hostFetch: typeof fetch,
    ): Promise<Record<string, unknown>> | Record<string, unknown>;
  }>;
  /** 面板额度探针（复用现有 core/collector 实现）。第二参 = 宿主 fetch（测试注入位）。 */
  usageOf?(
    getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    hostFetch: typeof fetch,
    /**
     * 账号上下文 + 续期通道（2026-12-16，可选）：不接第三参的旧插件照旧只拿两参。
     * 接到 `renewCredential` 的插件可在 401/403 时续期并用新 token 重探一次。
     */
    ctx?: BuiltinHookContext,
  ): Promise<Record<string, unknown>>;
  /** 面板签到探针（同 usageOf 的第二参口径）。 */
  checkinOf?(
    getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    hostFetch: typeof fetch,
    ctx?: BuiltinHookContext,
  ): Promise<Record<string, unknown>>;
  /**
   * 出站 fetch 的可选包装点（2026-12-14 task-32）：个别渠道需要「连接器内部重试」——
   * 例如 sensenova 的 429 同号退避，总时长由外层 signal(请求超时时间)控制。
   * 返回的 fetch 由工厂注入 URL/头，宿主 fetch 由第二参传入（测试替换位）。
   * 不提供时逐字保持原行为（其它五家插件完全不受影响）。
   */
  fetchOf?(
    baseFetch: typeof fetch,
    /**
     * 出站上下文。
     *
     * ⚠️ `username` 是 2026-12-15 加的：插件在**错误路径**上要按账号查额度
     * 窗口的重置时刻（sensenova 的 `x-as-one-reset-at`），而账号名只在凭据
     * 快照顶层（不在 raw 里）。给空串 = 插件拿不到账号（照旧行为）。
     *
     * ⚠️ `renewCredential` 是 2026-12-16 加的：401/403 时按**显式账号名**向宿主
     * 请求「用 refresh_secret 换新 token 并写回凭据库」（宿主注入的
     * `options.renewCredential`）。返回 `{access}` = 已续期可重试一次；`null` =
     * 无 refresh_secret / 不可续期；抛错 = 上游拒绝的真实原因。缺省 = 宿主没接
     * 续期通道 → 插件照旧直接交回 401。
     */
    getContext: () => BuiltinHookContext,
    /**
     * 宿主 fetch（测试替换位；与 `usageOf` 的第二参同款）。
     *
     * ⚠️ 2026-12-15 加：插件在**错误路径**上可能要自己打一次上游
     * （sensenova 查额度窗口的重置时刻）—— 那次调用必须走**同一个**宿主
     * fetch（否则测试替身不生效、真机上还会绕过桥的拦截）。
     */
    hostFetch?: typeof fetch,
  ): typeof fetch;
}

/** npm 包名按线族取（`familyOfNpm` 的反向映射）。 */
const NPM_OF_FAMILY: Record<PluginFamily, string> = {
  chat: "@ai-sdk/openai-compatible",
  anthropic: "@ai-sdk/anthropic",
  responses: "@ai-sdk/openai",
};

/** 标准端点后缀（`pathOfFamily` 的内联版，避免跨文件依赖）。 */
const PATH_OF_FAMILY: Record<PluginFamily, string> = {
  chat: "/chat/completions",
  anthropic: "/v1/messages",
  responses: "/responses",
};

/**
 * 头去重：**同名字段大小写不同只留一份**（调用方那份让位给插件自己的）。
 *
 * ⚠️ 2026-12-14 实测（trae 插件化踩的坑，task-25）：桥的 `createPluginFetch`
 * 组装头时用 `{"Content-Type":"application/json", ...opts.headers}`（**大写** C），
 * 而插件再叠加自己的 `Content-Type`（也是大写）；但桥在 `upstreamHeaders()`
 * 里给的 `content-type`（**小写** c）会原样带进 `init.headers`。
 * 于是发出去时 `content-type` 与 `Content-Type` **并存**，Node fetch 把两者合并成
 * `content-type: application/json, application/json` ⇒ **上游 400**，
 * 错误文案误导性极强（如 trae 的 `bad request: binding: expr_path=usage`）。
 *
 * 与 `src/gateway-upstream-body.ts` 的 `mergeHeaders()` 同一件事——那边是连接器
 * 路径的去重，插件路径没有，所以在这里统一补上（所有自有插件共用）。
 */
function dedupeHeaders(headers: Record<string, string>): Record<string, string> {
  const out: Record<string, string> = {};
  const seen = new Map<string, string>();
  for (const [key, value] of Object.entries(headers)) {
    const lower = key.toLowerCase();
    const existing = seen.get(lower);
    // 同名字段（大小写不同）只留**后到**的那份 —— 调用方先展开、插件自己的后展开。
    if (existing !== undefined) delete out[existing];
    out[key] = value;
    seen.set(lower, key);
  }
  return out;
}

/** 从账号快照取凭据 raw（`accountSnapshotOf` 组装时 raw 展开在最前）。 */
function extraOf(snapshot: Record<string, unknown>): Record<string, unknown> {
  const raw = (snapshot as Record<string, unknown>)["raw"];
  return (raw && typeof raw === "object" ? raw : snapshot) as Record<string, unknown>;
}

/** 从账号快照取 access token（secret / access / key 任一）。 */
function accessOf(snapshot: Record<string, unknown>): string {
  const a = snapshot["access"];
  if (typeof a === "string" && a.trim() !== "") return a.trim();
  const k = snapshot["key"];
  if (typeof k === "string" && k.trim() !== "") return k.trim();
  return "";
}

/**
 * probe 快照的 `expires_at` → usage 窗口的 `resetsAt`（epoch 秒）。
 *
 * 为什么必须有这一步（2026-12-14 修，task-28）：
 * 自有插件的 `usage` 钩子只回 `windows:[{name,used,amount,limit}]`，
 * **不带 `resetsAt`** ⇒ `normalizeUsageWindows`（`normalize.ts:196-202`）
 * 收不到重置点 ⇒ `quotaSnapshotOf`（`channel-binding.ts:411-458`）算出的
 * `expires_at` 恒 null ⇒ 面板 `runQuotaSegment` 判「到期时间是必读项」
 * ⇒ 该账号记「已取到额度但缺到期时间」、`written` 不增 ⇒
 * `syncAllQuota` 报「0/11 个账号成功」、due-first 排序键全并列。
 *
 * 口径：**以 probe 快照的 `expires_at` 为唯一来源**（不自己算窗口）——
 * 各家 probe 已经把「还有余额的池里最早到期」算好了（`earliest_expiry`、
 * `schedule_expiry_of` 等），插件侧再算一遍必然漂移。
 *
 * 返回 `undefined` = 没有到期信息（未知）—— 宁可不报也不虚报。
 */
export function resetsAtOf(
  snapshot: { expires_at?: number | null },
): number | undefined {
  const at = snapshot.expires_at;
  return typeof at === "number" && Number.isFinite(at) && at > 0 ? at : undefined;
}

/**
 * 通用工厂：按 spec 生成 `{ id, server() }`（magpie 插件形状）。
 *
 * `server(_input, options)` 的第二参是宿主注入的代理 fetch（`options.fetch`），
 * 所有出站请求都走它（用户配的代理才生效）。
 */
export function makeBuiltinPlugin(spec: BuiltinChannelSpec): {
  id: string;
  server: (
    _input: unknown,
    options?: Record<string, unknown>,
  ) => Record<string, unknown>;
} {
  const npm = NPM_OF_FAMILY[spec.family];
  const path = spec.endpointPath ?? PATH_OF_FAMILY[spec.family];

  return {
    id: spec.providerId,
    server(_input: unknown, options: Record<string, unknown> = {}): Record<string, unknown> {
      const hostFetch =
        typeof options["fetch"] === "function"
          ? (options["fetch"] as typeof fetch)
          : globalThis.fetch.bind(globalThis);

      // 宿主注入的续期通道（2026-12-16）：`options.renewCredential(username)` →
      // 用库里真值 refresh_token 换新 token 并写回凭据库。插件只拿得到这个函数，
      // 碰不到 vault —— 写回由宿主的 plugin-host/setup 闭包完成。
      const renewCredential =
        typeof options["renewCredential"] === "function"
          ? (options["renewCredential"] as (username: string) => Promise<{ access: string } | null>)
          : undefined;

      const accountOf = async (
        getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
      ): Promise<{ access: string; extra: Record<string, unknown>; username: string }> => {
        const snapshot = await getAuth();
        const access = accessOf(snapshot);
        if (access === "") {
          throw new Error(`[${spec.providerId}-plugin] 账号快照里没有 access token`);
        }
        // ⚠️ **带出 username**（2026-12-15 修「sensenova 限流要给恢复时刻」）：
        // 插件的出站 fetch 在**错误路径**上要按账号去查额度窗口的重置时刻
        // （`x-as-one-reset-at` header），而「哪个账号」只在快照顶层有
        // （`accountSnapshotOf` 放的 `username`），凭据 raw 里没有。
        const username =
          typeof snapshot["username"] === "string" ? snapshot["username"] : "";
        return { access, extra: extraOf(snapshot), username };
      };

      /**
       * usage/checkin 钩子的账号上下文（2026-12-16）：与 fetchOf 的 getContext
       * 同款口径（access/extra/username + renewCredential）。旧 spec 只收两参，
       * 不读第三参也完全不受影响 —— ctx 是**可选**的追加参数。
       */
      const hookContextOf = async (
        getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
      ): Promise<BuiltinHookContext> => {
        const { access, extra, username } = await accountOf(getAuth);
        return {
          baseURL: spec.baseUrlOf(extra),
          access,
          extra,
          username,
          ...(renewCredential ? { renewCredential } : {}),
        };
      };

      return {
        /** 静态描述：npm 决定线族。 */
        config(cfg: Record<string, unknown>): void {
          const providers =
            (cfg["provider"] && typeof cfg["provider"] === "object" ? cfg["provider"] : {}) as Record<
              string,
              unknown
            >;
          cfg["provider"] = providers;
          providers[spec.providerId] = {
            name: spec.name,
            npm,
            api: spec.baseUrlOf({}),
          };
        },

        auth: {
          /**
           * 登录方式（2026-12-16）：spec 声明的 `authMethods` 原样编进 `auth.methods`
           * —— 面板「接入账号」区按 `pluginMethods` 通用渲染，声明即出现。
           * authorize 包装成 `(inputs, opts) => m.authorize(hostFetch)`：宿主登录链
           * （plugin-login-host）调它拿重定向/成功形状，hostFetch 在这里注入。
           */
          ...(spec.authMethods && spec.authMethods.length > 0
            ? {
                methods: spec.authMethods.map((m) => ({
                  type: m.type,
                  label: m.label,
                  ...(m.keyless ? { keyless: true } : {}),
                  authorize: (
                    _inputs: Record<string, unknown>,
                    _opts?: { signal?: AbortSignal },
                  ) => m.authorize(hostFetch),
                })),
              }
            : {}),
          /** 网关取凭据快照 → 造 fetch（改写 URL + 头，body/响应由桥处理）。 */
          async loader(
            getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
          ): Promise<{ baseURL: string; fetch: typeof fetch }> {
            const { access, extra, username } = await accountOf(getAuth);
            const baseURL = spec.baseUrlOf(extra);
            const headers = dedupeHeaders({
              ...spec.headersOf(access, extra),
              "Content-Type": "application/json",
            });
            const baseFetch: typeof fetch = async (
              _input: string | URL | Request,
              init?: RequestInit,
            ): Promise<Response> => {
              const url = `${baseURL.replace(/\/+$/, "")}${path}`;
              // 2026-12-16：续期重试要换 `Authorization` —— 闭包头是 loader 时的旧 token。
              // 只允许 `init.headers` 里的 `Authorization` 覆盖（其余头仍由 spec 决定，
              // 不让调用方改写别的头）：只取这一个键，保持既有行为逐字不变。
              let outHeaders: Record<string, string> = headers;
              const overrideAuth =
                init?.headers instanceof Headers
                  ? init.headers.get("Authorization")
                  : init?.headers && typeof init.headers === "object"
                    ? ((init.headers as Record<string, string>)["Authorization"] ??
                      (init.headers as Record<string, string>)["authorization"])
                    : undefined;
              if (typeof overrideAuth === "string" && overrideAuth !== "") {
                outHeaders = dedupeHeaders({ ...headers, Authorization: overrideAuth });
              }
              return hostFetch(url, {
                method: "POST",
                headers: outHeaders,
                body: typeof init?.body === "string" ? init.body : "{}",
                ...(init?.signal ? { signal: init.signal } : {}),
              });
            };
            // task-32（2026-12-14）：sensenova 需要连接器内部 429 重试；其它渠道
            // 不提供 fetchOf → 直接用 baseFetch，行为逐字不变。
            const fetchFn = spec.fetchOf
              ? spec.fetchOf(
                  baseFetch,
                  () => ({
                    baseURL,
                    access,
                    extra,
                    username,
                    ...(renewCredential ? { renewCredential } : {}),
                  }),
                  hostFetch,
                )
              : baseFetch;
            return { baseURL, fetch: fetchFn as typeof fetch };
          },

          /** 面板额度（可选）。 */
          ...(spec.usageOf
            ? {
                async usage(
                  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
                ): Promise<Record<string, unknown>> {
                  return spec.usageOf!(getAuth, hostFetch, await hookContextOf(getAuth));
                },
              }
            : {}),

          /** 面板签到（可选）。 */
          ...(spec.checkinOf
            ? {
                async checkin(
                  getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
                ): Promise<Record<string, unknown>> {
                  return spec.checkinOf!(getAuth, hostFetch, await hookContextOf(getAuth));
                },
              }
            : {}),
        },

        provider: {
          id: spec.providerId,
          /** 面板模型目录（可选——不实现则由面板走 real_model）。 */
          async models(
            _provider: unknown,
            ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
          ): Promise<Record<string, unknown>> {
            // ⚠️ **无上游目录能力 = 空清单**(2026-12-15 用户报「SenseNova 刷新模型
            // 列表出来 `extra`/`models` 两个假模型」):旧实现返回 `{ models: [], extra }`
            // —— 宿主侧把对象的**键名**当模型 id（`Object.keys()`）⇒ 把 `models`、
            // `extra` 两个协议字段名写进 `real_model`。
            //
            // 这里**不再回传 extra**:它是**凭据 raw**(token/region/…)，根本不是
            // 模型目录,没有任何调用方需要它(全仓 grep 确认:只有本工厂自己构造,
            // 宿主侧 `descriptorOf`/`pluginModelCapabilitiesOf` 都按 `models` 字段读,
            // 不读 `extra`)。
            //
            // 保留 `{ models: [] }` **包装形态**(而不是裸 `[]`):codearts/workbuddy
            // 等插件也用这个形状返回真目录,宿主已统一认它。空数组 ⇒ 宿主收窄出
            // 0 个 id ⇒ `pluginModels` 返回 `ok:false`「空清单」⇒ 面板如实说
            // 「该渠道无上游目录能力」,而不是编两个假模型。
            void ctx; // 不读账号快照:模型目录与凭据无关(无能力就是无能力)
            return { models: [] };
          },
        },
      };
    },
  };
}
