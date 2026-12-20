/**
 * 网关 resolveUpstream 注入 —— 把「调度器链 → Router 选路 → 凭据 → 连接器装饰 →
 * fetch 上游」串成 gateway 需要的 Upstream(stream/complete/hasModel)。
 *
 * 契约:packages/core/src/gateway/types.ts 的 Upstream / UpstreamRequest /
 * UpstreamError(网关版,kind+detail);注入方负责真实网络(网关核心零网络)。
 *
 * 流程图(每请求):
 *   resolveUpstream(model) → scheduler.chain(model) 取链
 *   → upstream.stream/complete: router.plan({chain, sessionId, needsVision})
 *     → plan.item 为空 ⇒ 抛 UpstreamError(无可用上游)
 *     → router.commit(占并发) → 连接器 getToken/decorateRequest → fetch
 *     → router.finish(记结果/释放) → scheduler.invalidate()(清 TTL 缓存)
 *
 * 上游线层(wire)按协议分派,URL/报文体/SSE 解析全在
 * packages/core/src/connectors/{trae,workbuddy}-wire.ts 与
 * stream-aggregate.ts 里(纯函数可测),本文件只 import 不编辑 core:
 * - openai(兼容):${base}/chat/completions,bodyFor,SSE data 行;
 * - trae:        resolve_api_base + /api/agent/v3/llm_utils_chat,
 *                trae 专用报文体,SseParser+decode+ChunkBuilder;
 * - workbuddy:   REGION_BASES + /v2/chat/completions,stream_options,
 *                data 行 + XML 工具副本过滤;
 * - sensenova:   DEFAULT_BASE_URL + /chat/completions,data 行 + 心跳丢块。
 */

import { UpstreamError, UpstreamErrorKind } from "@as-one/core/src/gateway/types.js";
import { allBusyError, GatewayHttpError } from "@as-one/core/src/gateway/server.js";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import type { ChainItem, Scheduler } from "@as-one/core/src/scheduler/engine.js";
import { chainItemFrom } from "@as-one/core/src/router/types.js";
import type { ChainItem as RouterChainItem } from "@as-one/core/src/router/types.js";
import type { Router } from "@as-one/core/src/router/router.js";
import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { getConnector } from "@as-one/core/src/connectors/index.js";
import { wireShapeOf } from "@as-one/core/src/wire/index.js";
// 连接复用(任务卡 T):热路径统一走 undici keep-alive 的 httpFetch,而非每步重建的全局 fetch。
import { httpFetch } from "@as-one/core/src/net/http.js";
import type { ProviderRegistry } from "@as-one/core/src/config/providers.js";
import { aggregateCompletion } from "@as-one/core/src/connectors/stream-aggregate.js";
import {
  createPluginFetch,
  type PluginBridgeHooks,
} from "@as-one/core/src/connectors/plugin-bridge.js";
import type { ChannelPluginBinding } from "@as-one/core/src/plugin-protocol/channel-binding.js";
import { DEFAULT_FACTOR, RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import { internalSwitch } from "./compact-trigger.js";
import type { RerouteSettings } from "./reroute.js";
import {
  FREE_PARSE_CANNOT_COMPLETE,
  FREE_PARSE_PROMPT,
  IMAGE_HARD_LIMIT,
  imagePartIndices,
  normalizeInlineImages,
  shouldBridgeImages,
  tryParseImages,
  type BridgeMessage,
  type ContentPart,
} from "@as-one/core/src/gateway/image-bridge.js";
import {
  isWorkbuddyWire,
} from "@as-one/core/src/connectors/workbuddy-gate.js";
import { CACHE_ROUTING_KEY_FIELD } from "@as-one/core/src/gateway/request-fields.js";
// 思考强度映射(精确 → 就近 → 保底)放在 core 里,这样能用例钉死(electron 无测试运行器)。
import { resolveReasoningEffort } from "@as-one/core/src/gateway/reasoning-effort.js";
// 库里的档位表是 NULL(上游目录没给档位)时**一个字段都不发** —— 不猜、不造默认梯。
// 「关闭思考」在报文里写什么(openai 口径 = `none`)属于协议方言,见 reasoning-wire.ts。
import { offWireValue } from "@as-one/core/src/gateway/reasoning-wire.js";

/**
 * 上游请求侧的上下文(由装配层组装注入)。
 *
 * ``registry`` 保留在接口里(装配层已持有,且未来 base_url / 协议查询仍会用到),
 * 但**请求路径不再读它**:区域与身份字段全部来自凭据 raw_json —— 见
 * {@link connectorExtra} 的说明(provider id 当 region 是曾经的 bug)。
 */
export interface UpstreamRuntime {
  scheduler: Scheduler;
  router: Router;
  /** 仅确实会继续换档/重试的失败 attempt 通知；不参与路由统计或冷却。 */
  onRequestAttemptFailure?(info: {
    model: string;
    real_model_id: string;
    username: string;
    stream: boolean;
    status: number;
    error: unknown;
    error_kind: string;
    error_status: number;
    request_id?: string | null;
    latency_ms: number;
    session_id?: string | null;
    prompt_cache_key?: string | null;
    origin?: "bill" | "direct" | null;
    purpose?: string | null;
    agent?: string | null;
    conversation?: string | null;
    purpose_source?: "header" | "heuristic" | null;
  }): void;
  /**
   * **额度就绪门**(2026-12-12 修):`router.plan()` 之前先等一次额度刷新。
   *
   * 为什么必须在这里:调度读的是 `repo.quotas()`(进程内存快照),进程刚起来
   * 时它是**空的** —— 于是 `due-first` 的到期键全并列,排序退化成「按 members
   * 数组序」,策略等于失效。实测:重启后第一条请求选中 codearts(配置序第 8),
   * 而不是到期最近的 sensenova。
   *
   * ⚠️ 这个门本来就有(`src/warmup-gate.ts`),但此前**只有面板 API 调它**
   * (`panel-host.ts` 的 `awaitQuota`),请求路径从不调用 —— 于是它保护的只是
   * 「面板诊断看到的排序」,真实请求照旧用空快照排。那个门里写的注释
   * 「路由在真正 resolveUpstream 之前 await gate.wait()」是**未兑现的设计意图**。
   *
   * 幂等:门内部共享同一个 Promise,并发进来的 N 个请求只触发一次刷新。
   * 缺省 → 不等待(测试/无面板环境保持旧行为)。
   */
  awaitQuota?: () => Promise<void>;
  /** 见 {@link UpstreamRuntime} 说明:请求路径不读它。 */
  registry: ProviderRegistry;
  vault: CredentialVault;
  /**
   * 重路由设置的**现读口**(来自 `setting` 表,见 `reroute.ts`)。
   *
   * 这里只消费 `vision`:图像桥要把图转成文字,必须有一条**真的能看图**的车道。
   * **没配 = 没有图像解析**(带图请求原样放行),而不是偷偷用主模型 ——
   * 主模型能不能看图是上游的事实,网关不猜。
   */
  routes?: () => RerouteSettings;
  /**
   * 逻辑模型的**最大输出上限** = 成员链中最小的 `max_output_tokens`
   * (原实现 `_logical_output_cap`)。用于 `max_tokens` 钳制的「逻辑模型级上限」
   * 判定 —— 装配层注入(它才拿得到 registry + db)。
   *
   * 缺省 → 不提供(钳制退回保守的 `min(clientMax, memberCap)`)。
   */
  logicalOutputCap?: (logicalName: string) => number | null;
  /**
   * 本次请求的重试策略(次数上限 + 退避参数 + 可重试白名单)。
   *
   * 装配层注入(它才拿得到 settings 表)。缺省 → 用 {@link DEFAULT_RETRY_POLICY}
   * 的内置缺省(次数 1/10、退避 base 1s ×2、封顶 15s、抖动 0.2、白名单同上)。
   */
  retryPolicy?: (abstract: boolean) => RetryPolicy;
  /**
   * 每供应商重试/冷却策略(`retry.provider_policies`,2026-12-15 接线)。
   *
   * 装配层注入(它才拿得到 setting 表):返回解析后的策略表 —— 坏条目已在
   * 解析期跳过并 warn,这里不会再抛。缺省 → 空表(零配置 = 引擎判定全部
   * 回落,行为与接入前逐字一致)。
   *
   * ⚠️ 调用方(stream/complete)在**请求开头读一次**,请求内前后一致 ——
   * 与 {@link retryPolicy} 同款理由:同一条请求的两次换档若读到两份策略,
   * 行为就无法解释。
   */
  providerRetryPolicies?: () => readonly CompiledProviderRetryPolicy[];
  /**
   * **换档重试的预算策略**(2026-12-17 精简后只剩 Retry-After 封顶一项,
   * 见 {@link FailoverLimits})。
   *
   * 装配层注入(它才拿得到 settings 表):每次请求**开头读一次** —— 与
   * retryPolicy 同款理由:同一条请求的前后两次换档若读到两份预算,行为就
   * 无法解释。缺省 → {@link DEFAULT_FAILOVER_LIMITS}(零配置逐字等于旧常量)。
   */
  failoverLimits?: () => FailoverLimits;
  /**
   * 某个真实模型**支持**的思考强度档位(2026-10-24 用户定案 m09328/m09937/m10437)。
   *
   * 返回值三态:
   * - `null` ⇒ 上游没给档位表 ⇒ **不传**(不拦,让它自己决定);
   * - `[]`   ⇒ 上游明说不支持思考 ⇒ **不传**;
   * - `[...]` ⇒ 交给**统一钳制算法**解析(精确命中 → 最近档位;见
   *   `core/gateway/reasoning-effort.ts`)。
   *
   * 装配层注入(它才拿得到 db.real_model)。缺省 → 不拦(等价于「未知也放行」)。
   */
  reasoningEffortsOf?: (provider: string, model: string) => readonly string[] | null;
  /**
   * 该模型是否允许**关闭思考**(`off`);`null` = 上游没说(按「允许」处理)。
   * 缺省 → `null`。
   */
  reasoningAllowsOffOf?: (provider: string, model: string) => boolean | null;
  /**
   * 「这个模型实测不接受 `reasoning_effort`」的学习结果回调(2026-10-24 用户定案 m09328:
   * 「上游报相关错误则移除字段再测试,如果可以请求,则清空字段」)。
   *
   * 由注入方在**成功且本轮丢过参**时调用;装配层据此把
   * `real_model.supported_reasoning_efforts` 清空。缺省 → 不写回。
   */
  onReasoningEffortLearned?: (provider: string, model: string) => void;
  /**
   * **整个请求的总尝试时间**(秒)—— 含所有换档 / 重试 / 连接器内部等待。
   *
   * 装配层注入(它才拿得到 settings 表):设置页「请求总超时时间(秒)」
   * = `real.wait_budget_s`。0 / 负数 = **不设总超时**(等上游自己回)。
   * 缺省 → {@link STREAM_CONNECT_TIMEOUT_MS}。
   *
   * ⚠️ 2026-11-18 语义变更(用户定案):它**不再是**单次连接额度。每次真发上游
   * 前的连接超时取「剩余总预算」(见 `remainingBudgetS`),归零即总预算耗尽。
   *
    * ⚠️ 对单次调用只覆盖「拿到响应头之前」;头到手后 timer 就被清掉,之后的
    * 流式读取靠 {@link STREAM_IDLE_TIMEOUT_MS} 那条路(见 stream() 里的
    * `armStreamIdleTimeout` / `resetStreamIdleTimeout`),那是真实接线的空闲超时。
   */
  requestTimeoutMs?: () => number;
  /**
   * (firstTokenTimeoutMs 首字停滞跳号声明已随 fast-due-first 策略于 2026-12-12
   *  移除;用户定案「first_token_timeout_ms 也是本策略一起带来的,也删除」。)
   */
  /**
   * magpie / OpenCode 插件桥：按 provider 取已加载的插件钩子（用户 m02230 定案「都做」）。
   * 没有返回钩子的 provider 走原路径；返回了钩子的 plugin provider 把请求委托给
   * `hooks.auth.loader().fetch`，不在 as-one 侧重写签名逻辑。
   */
  pluginHooksOf?: (provider: string) => PluginBridgeHooks | undefined;
  /**
   * magpie 插件的**线族**（用户 2026-12-13 定案「接大量渠道」→ 必须支持非 chat 方言）。
   *
   * 来源是插件 `config` 钩子写的 `cfg.provider[id].npm`，经 `familyOfNpm` 归一：
   * `@ai-sdk/openai-compatible`→chat、`@ai-sdk/openai`→responses、
   * `@ai-sdk/anthropic`→anthropic。返回 `undefined` = 非插件或未知 → 调用方按
   * `wireFamilyOf(protocol)` 走既有路径，**行为与改动前逐字一致**。
   *
   * 为什么要在网关这一层注入、而不是让 plugin-bridge 自己决定：body 构造
   * （`bodyForProtocol`）与流解析（`iterUpstreamChunks`）都在网关侧按族分派，
   * 而族的信息只有加载插件时才知道（descriptor 由 plugin-host 缓存）。
   */
  pluginFamilyOf?: (provider: string) => WireFamily | undefined;
  /**
   * 插件的**逐模型**线族（2026-12-13，缺口 B）。
   *
   * 为什么 provider 级不够：workbuddy 插件把 Claude 系列挂 Anthropic Messages、
   * 其余模型仍走 chat，并在 `config.provider[id].models[<model>].provider.npm`
   * 逐模型声明（插件 `index.mjs:5617-5619`）。只按 provider 选方言 → Claude 模型
   * 被发去 `/chat/completions`，上游 500。
   *
   * 返回 `undefined` = 该模型没有覆盖 → 回落到 {@link pluginFamilyOf}。
   * **绝不猜**：插件没声明的模型不进覆盖表。
   */
  pluginModelFamilyOf?: (provider: string, model: string) => WireFamily | undefined;
  /**
   * 插件 `getAuth()` 的账号快照（2026-12-14 改 async）。
   *
   * 为什么必须能 await：无显式 `config.account` 时要去 credential 表按 secret
   * 组装 OAuth 账号（trae 只认 `{type:"oauth", access, refresh, deviceId…}`）。
   * 旧的同步签名逼得装配层只能读显式配置 → 网关兜底成 `{type:"api", key}` →
   * 插件 loader 返回 `{}` → baseURL 空 → URL 变相对路径 `/chat/completions`。
   * 优先级见 `PluginHost.accountOf`：显式配置 > credential 按 secret 匹配 > 兜底。
   */
  pluginAccountOf?: (
    provider: string,
    secret: string | null,
  ) => Promise<Record<string, unknown> | undefined> | Record<string, unknown> | undefined;
  /** 插件模型 id 改写表（避免把 as-one 的 provider/ 前缀发给上游）。 */
  pluginModelMapOf?: (provider: string) => Record<string, string> | ((model: string) => string | undefined) | undefined;
  /**
   * 渠道 → 插件绑定（2026-12-14，channel 试点派发点用；面板经 runtime 取）。
   *
   * 由装配层（setup.ts）实现，判定「该 provider 是否已由插件驱动」：
   * 显式绑定 → 已知表自动认领 → 且插件真的加载成功。
   * 返回 `undefined` = 未绑定 → 面板/网关走原生路径（行为逐字不变）。
   */
  pluginChannelOf?: (provider: string) => ChannelPluginBinding | undefined;
  /**
   * 「这个 sensenova 账号的 API key 不灵了」的通知(**不阻塞**,fire-and-forget)。
   *
   * 语义:网关在**首块之前**拿到 401/403(凭据类错误)时通知装配层,装配层
   * 去**后台**新建一把 key 并落库;网关自己**不等** —— 这一次照常落冷却、
   * 照常换档继续。
   *
   * ⚠️ 为什么不等:新 key 在 IAM 侧有约 8 秒传播延迟(2026-10-27 实测
   * t+0/2/4/6s 全 401,t+8s 才 200)。原地等它生效等于把这次请求的 TTFT
   * 硬拖 8 秒起跳;而换档去别的账号是**立刻**能试的。
   *
   * ⚠️ 为什么冷却照走:用户 m16528 定案 —— key 失效仍然**走一波标准冷却**
   * (按 `scheduler.cooldown_overrides` 里 sensenova 的设置值,当前 1 分钟)。
   * 端点是真的失败了,不该因为它「能自愈」就免罚;后台修好 + 冷却到期时
   * 下一跳即可用新 key。
   */
  onSensenovaKeyInvalid?: (username: string) => void;
  /**
   * 「这个 trae 账号的 token 被上游**提前吊销**了」的通知(**不阻塞**,fire-and-forget)。
   *
   * 语义:网关在**首块之前**拿到 trae 的 401/403 时通知装配层,装配层在后台跑
   * 一次 `renewTraeAccount`(ExchangeToken 换新 token + `vault.rotate` 原子写回);
   * 网关自己**不等** —— 这一次照常落冷却、照常换档继续,续期成功时装配层再把
   * 这个账号的冷却解掉 ⇒ 下一跳即用新 token。
   *
   * ⚠️ 为什么需要它:`core/config/credentials.ts` 的 `needsRefresh()` 只看**本地
   * 到期时间**,抓不到「本地还有 9 天、上游已经吊销」这种提前失效(2026-12-06
   * `bvbhu` 账号实测:一路 401)。这类失效只能靠真吃到 401 来发现。
   *
   * ⚠️ **风控码 4015 / 4019 不通知**(见 {@link isTraeRiskControl}):那两条刷新
   * 凭据无效,只会把风控触发得更勤。
   */
  onTraeAuthExpired?: (username: string) => void;
  /**
   * WorkBuddy **账号级出站节流**(2026-11-08 用户定案 A1)。
   *
   * 语义:「这个账号现在要发一次上限请求,**等它允许再发**」。实现是
   * `@as-one/core/router/account-throttle` 的 `AccountThrottle`(装配层注入,
   * 间隔**写死**在 core 的 `ACCOUNT_MIN_INTERVAL_MS` = 4 秒,不是设置项)。
   *
   * ⚠️ 调用点在 **router.commit 之前**(见 `stream` / `complete` 的
   * `reserveWorkbuddySlot`):等待期**不占并发租约**。放在 `preparePeer`
   * (commit 之后)会把排队请求全堵在并发槽位上,变成 503「并发已满」。
   *
   * 缺省 → 不节流(插件测试/无装配环境保持原有行为)。
   */
  workbuddyThrottle?: (username: string, signal?: AbortSignal) => Promise<void>;
}

/** 从上游错误 envelope 中提取 request id；不扫描错误文案或请求正文。 */
function requestIdOf(err: UpstreamError): string | null {
  const envelope = err.raw?.json;
  if (envelope === null || typeof envelope !== "object" || Array.isArray(envelope)) return null;
  const root = envelope as Record<string, unknown>;
  const nested = root.error !== null && typeof root.error === "object" && !Array.isArray(root.error)
    ? root.error as Record<string, unknown>
    : null;
  const value = root.request_id ?? root.requestId ?? nested?.request_id ?? nested?.requestId;
  return typeof value === "string" && value.length <= 512 ? value : null;
}

/**
 * 内置缺省重试策略 —— 与 `core/backoff.py:RETRY_DEFAULTS` 同值。
 * 装配层没注入 `retryPolicy` 时用它兜底(行为与默认设置一致)。
 */
export function DEFAULT_RETRY_POLICY(abstract: boolean): RetryPolicy {
  return new RetryPolicy({
    maxAttempts: abstract ? 1 : 10,
    cooldownFloorS: 15 * 60,
    baseS: 1,
    factor: DEFAULT_FACTOR,
    capS: 15,
    jitterRatio: 0.2,
    codes: new Set(
      "timeout,connection,429,500,502,503,504"
        .split(",")
        .map((s) => s.trim().toLowerCase())
        .filter((s) => s !== ""),
    ),
  });
}

/**
 * 单次请求的换档 / 429 重试预算策略。
 *
 * 2026-12-17 用户定案精简重试策略后,这里只剩**一项**:
 * `maxHonoredRetryAfterS`(设置项 `retry.max_honored_retry_after_s`,默认 86400)。
 *
 * 已移除(用户定案,不再有对应设置项/常量):
 * - `retry.max_failover_attempts`(直连换档次数硬顶)→ 换档次数统一为
 *   `max(policy.maxAttempts, 链长)`;
 * - `retry.rate_limit_max_retries`(429 同端点重试上限)→ 改为跟随 `maxAttempts`;
 * - `retry.logical_switch_delay_s`(逻辑模型换档间隔)→ 固定无间隔(0)。
 *
 * 零配置缺省 = 旧常量(见 {@link DEFAULT_FAILOVER_LIMITS})。
 */
export interface FailoverLimits {
  /** 上游 `Retry-After` 的封顶秒数(设置项 `retry.max_honored_retry_after_s`,默认 86400)。 */
  maxHonoredRetryAfterS: number;
}

/** 零配置缺省(「零配置不变」的对照基准)。 */
export const DEFAULT_FAILOVER_LIMITS: FailoverLimits = {
  maxHonoredRetryAfterS: MAX_HONORED_RETRY_AFTER_S,
};

/**
 * 缺省的连接超时(毫秒)—— 与设置项 `real.wait_budget_s` 的缺省值一致(60s)。
 */
const STREAM_CONNECT_TIMEOUT_MS = 60_000;
const STREAM_IDLE_TIMEOUT_MS = 300_000;

/**
 * **等首字节**的超时(毫秒)—— 与 {@link STREAM_IDLE_TIMEOUT_MS} 分开的短闸门。
 *
 * 2026-12-18 用户报(requests-20261218.jsonl 23 条):trae 流式请求拿到 200 头后
 * 一个字节都不吐,旧口径要等满 5 分钟空闲超时才 abort → `EMPTY_RESPONSE` 500,
 * 这 5 分钟里并发租约被占着,别的请求全被判「并发已满」(同期 62 条 503)。
 * DSH 一个回合等 5 分钟才报错,用户视角就是卡死。
 *
 * ⚠️ 只覆盖「**一个字节都还没到**」那一段:首块到达后立刻切回
 * {@link STREAM_IDLE_TIMEOUT_MS}(长思考只要在吐 reasoning/字节就不受 90s 限制)。
 * 取值 90s:比长思考的首 token 通常耗时宽裕(实测 TTFT 分布 p99 < 60s),又远短于
 * 5 分钟的用户可感知卡死阈值;慢但正常的思考不会「零字节」—— 多数上游先吐
 * reasoning 帧,字节一出现就切到 300s 空闲闸门。
 */
const STREAM_FIRST_BYTE_TIMEOUT_MS = 90_000;

/**
 * 装上连接超时的闸门(到期就 abort 掉这一轮上游调用)。
 *
 * ⚠️ 返回 `null` 而不是裸 timer:调用点随后要 `clearTimeout(timer)`,而
 * 「不设超时」(0 / 负数)时**根本没有句柄可清** —— `clearTimeout(null)` 在
 * TypeScript 里会报 TS2769(参数类型是 `number | Timeout`,不接受 null)。
 * 所以「不设超时」一律用 `null` 表达,调用点判 `timer !== null` 再清。
 */
function armConnectTimeout(abort: AbortController, seconds: number): ReturnType<typeof setTimeout> | null {
  if (!(seconds > 0)) return null;
  return setTimeout(() => abort.abort(), Math.round(seconds * 1000));
}

/**
 * 流式读取的**真实空闲超时**：拿到响应头后另起一根计时器，每收到一块就重置。
 *
 * ⚠️ 为什么不能用连接超时那根：连接超时在拿到响应头时就被 `clearTimeout` 了，
 * 而 trae 等上游说完内容后 socket 常挂着不 FIN（任务卡 trae-stream-livelock）；
 * 没有这根兜底，生成器会一直悬在 `await reader.read()`，租约不释放 → 同模型
 * 新请求 503「并发已满」。`STREAM_IDLE_TIMEOUT_MS` 以前只是个没接线的常量。
 *
 * ⚠️ 语义是「空闲」而不是「总时长」：每块数据都重置，长流只要持续有字节
 * 就不受影响；只有连续 5 分钟没有任何新 chunk 才 abort 这一轮上游调用。
 * abort 会让 `reader.read()` 抛错，落进既有 catch → `router.finish` 归还租约、
 * 按 timeout 记账换档，不另造一套收尾逻辑。
 *
 * 返回 `null` 表达「没有句柄可清」，与 `armConnectTimeout` 同款（避免
 * `clearTimeout(null)` 的 TS2769），调用点必须在所有退出路径清掉它。
 */
function armStreamIdleTimeout(
  abort: AbortController,
  ms: number = STREAM_IDLE_TIMEOUT_MS,
  onFire?: () => void,
): ReturnType<typeof setTimeout> {
  return setTimeout(() => {
    onFire?.();
    abort.abort();
  }, ms);
}

/**
 * 把空闲计时器清零后重新计时；有数据时调用，相当于续期。
 *
 * `ms` 缺省 = {@link STREAM_IDLE_TIMEOUT_MS}(流中途的 5 分钟空闲);
 * 首字节阶段用 {@link STREAM_FIRST_BYTE_TIMEOUT_MS} 那根短闸门单独装(见 stream()).
 */
function resetStreamIdleTimeout(
  timer: ReturnType<typeof setTimeout> | null,
  abort: AbortController,
  ms: number = STREAM_IDLE_TIMEOUT_MS,
): ReturnType<typeof setTimeout> {
  if (timer !== null) clearTimeout(timer);
  return armStreamIdleTimeout(abort, ms);
}

/**
 * 选路失败 → 该抛给客户端的错误 —— 对齐 `_busy_or_upstream`。
 *
 * ⚠️ 以前两种情况都抛 `UpstreamError(upstream, …)`,而 kind=upstream 的
 * `httpStatus` 是 **502**。于是:
 * - 「并发打满了」在客户端眼里等于「上游挂了」—— 用户看到 502 只会去查上游,
 *   而真相是他自己把并发打满了;
 * - 「全在冷却」也被压成 502,丢掉了上游原始状态码(429/503 全变成 502)。
 *
 * 口径:
 * - `all_busy`     → **已有失败史时交出上一次真实错误**(与 all_cooldown 同口径,
 *   2026-12-16 修:实测事故里「两台 429 额度耗尽 + 一台被并发长请求占着」被
 *   误报成「并发已满」,用户按容量排查,真相是额度窗口没恢复);只有首档就满
 *   (`lastError == null`)才是真容量,给 503「并发已满」(**不带 Retry-After**
 *   —— 不排队就没有「到点一定腾位置」的承诺);
 * - `all_cooldown` / 其它 → 把**最后一次上游错误的原始状态码**交出去
 *   (换号失败不该伪装成容量问题);没有 lastError(第一轮就没选出来)→
 *   502 connection。
 *
 * ⚠️ 2026-12-17 用户定案「如果确实请求了上游,那么返回上游原始报错,不自造错误」:
 * 一切 `lastError` **原样交出**(HTTP 状态码 / kind / detail / raw 全保留),
 * 不再转成「结论式」自有码;`all_busy` 且已有失败史时也交出上一次真实错误,
 * 只有 `lastError == null`(首档就没选出来,没请求过上游)才是真容量 503。
 *
 * ⚠️ 返回错误对象而不是自己 throw:调用点写 `throw planErrorOf(...)`,
 * 这样 `if (!planItem) throw …` 的 never 语义由 `throw` 保证,TS 能正常窄化
 * `planItem`(写成 `if (!x) helper()` 时 TS 不认 const 箭头函数的 never 返回)。
 */
export function planErrorOfError(
  reason: string,
  lastError: UpstreamError | null,
  opts: { model: string; describeBusy: () => string },
): UpstreamError | GatewayHttpError {
  if (reason === "all_busy") {
    // 🧾 P1 诊断:「并发已满」是唯一把「为什么」整个盖住的失败形态 ——
    // 打一行每端点的并发/在途/冷却,下次再出现能立刻分清「真容量满」
    // 还是「租约泄漏/冷却」还是「两台报错+一台在途」的混合形态。
    console.warn(`[as-one] plan all_busy model=${opts.model}: ${opts.describeBusy()}`);
    // 2026-12-17:lastError 一律原样交出(不再结论化);只有首档就没选出来
    // (lastError == null,没请求过上游)才给 503「并发已满」。
    return lastError ?? allBusyError();
  }
  if (lastError !== null) return lastError;
  return new UpstreamError(
    UpstreamErrorKind.Connection,
    `无可用上游:${reason || "no endpoint"}`,
    { statusCode: 502 },
  );
}

/**
 * 给上游响应体包一层「读到字节就回调」的探针 —— 空闲计时器靠它续期。
 *
 * ⚠️ 为什么按**字节**而不是按**解析出来的 chunk**续期：心跳/注释帧
 * （`:` 注释、空 keep-alive）在 SSE 层不产 chunk，但它们证明上游**还活着**。
 * 只按 chunk 续期会把「上游在慢慢说话」的长流误判成挂死而砍掉。
 * ⚠️ 字节口径也不会漏判：真挂住时上游一个字节都发不出来。
 *
 * `cancel` 必须透传给底层 reader —— `rawLines()` 见到 `data: [DONE]` 就
 * `reader.cancel()`，不透传的话上游 socket 收不掉（那正是老 TTFT 事故的成因）。
 */
function tapStreamBytes(
  body: ReadableStream<Uint8Array>,
  onBytes: () => void,
): ReadableStream<Uint8Array> {
  const reader = body.getReader();
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      const { done, value } = await reader.read();
      if (done) {
        controller.close();
        return;
      }
      onBytes();
      controller.enqueue(value);
    },
    cancel(reason) {
      void reader.cancel(reason).catch(() => {});
    },
  });
}

/**
 * 退避等待(毫秒)。用 `setTimeout` 而不是忙等 —— 事件循环要继续跑别的请求。
 *
 * ⚠️ signal 可中断(2026-12-16,P0-1):客户端断开后,重试等待若还睡满,
 * 已离开的客户端会拖着这条请求多转几轮 —— 每轮还要再 commit 一次租约、
 * 为它再打一次注定失败的 fetch。abort 时**立即 resolve**(不是 reject ——
 * 调用方按既有 `clientGone` / `aborted` 分支收尾,不引入新的异常路径);
 * 睡醒后由调用方复查 signal 再决定是否继续。
 */
export function sleepMs(ms: number, signal?: AbortSignal): Promise<void> {
  if (!(ms > 0)) return Promise.resolve();
  return new Promise((resolve) => {
    // ⚠️ 2026-12-18:abort 时**立即** resolve(不是 reject —— 调用方按既有
    // `clientGone` / `aborted` 分支收尾,不引入新的异常路径),但**先复查
    // signal.aborted 再 resolve**:旧实现先 resolve、后在调用方复查时才发现
    // 已 aborted —— 对「首字节超时我们自己 abort」这条路径,await 一落地
    // 就被 `if (abort.signal.aborted) return;` 拦死,换档根本走不到。
    // 这里把「已 aborted」直接表达成「等完」,由调用方拿到结果后自行判断。
    const timer = setTimeout(done, ms);
    function done(): void {
      clearTimeout(timer);
      signal?.removeEventListener("abort", done);
      resolve();
    }
    if (signal?.aborted) {
      done();
      return;
    }
    signal?.addEventListener("abort", done, { once: true });
  });
}





/**
 * 按**当轮成员**的输出上限钳制 `max_tokens`（O1，对齐 `_clamp_max_tokens`）。
 *
 * 规则表：
 * ```
 * 客户端缺(mtClient 未带)          → 补成成员上限
 * 客户端带了 + 成员上限有            → min(mtClient, cap)
 * 客户端带了 + 成员上限 None         → mtClient 原样(不放大也不缩小)
 * 成员上限 None                     → 不钳制(缺 / 带都一样透传)
 * 客户端带 == 逻辑模型最大输出上限    → 用**真实成员**的上限(放大到成员能力)
 * ```
 *
 * 最后一条是 2026-10-20 用户定案：harness 带的 `max_tokens` 是**逻辑模型级**
 * 上限（成员最小值，见 {@link logicalOutputCapOf}）。路由到某个真实成员时,
 * 该成员自己的 `max_output_tokens` 只可能 ≥ 逻辑最小值,于是 `min` 会把能跑的
 * 成员压到最弱成员的水平 —— 比如链 [A(64000), B(32000)],harness 带 32000,
 * 路由到 A 时正确行为是用 A 的 64000。
 *
 * 为什么必须补发：客户端常常不带 `max_tokens`,而上游各自的行为很差 ——
 * workbuddy 大 prompt 会隐式截断在 1861、trae 被上游强制 4096、longcat 小预算
 * 时 reasoning 抢占生成额度。带上成员真实上限就是把这些「隐式行为」显式化。
 *
 * ⚠️ **重复钳制防护（关键）**：多档重试时每轮都必须从**客户端原始值**
 * `maxTokensClient` 重新算,不能拿上一轮已经钳过的 `max_tokens` 继续 `min` ——
 * 否则 A 档 64000 钳过之后,B 档 262144 就永远回不去。
 */
export function clampMaxTokens(
  clientMax: number | undefined,
  memberCap: number | null | undefined,
  logicalCap: number | null | undefined,
): number | undefined {
  if (
    memberCap === null ||
    memberCap === undefined ||
    !Number.isFinite(memberCap) ||
    memberCap <= 0
  ) {
    // 成员上限缺失(trae 的远程目录拉不到 / 端点没带该字段):不钳制 ——
    // 客户端带了就原样发,没带就保持 undefined,让上游用自己的缺省。
    //
    // ⚠️ `<= 0` 与 `null` **同等对待**(2026-10-31 用户 m40778 报的真 bug):
    // 库里 `real_model.max_output_tokens` 允许为 NULL,而调度层把它归一成 `0`
    // (`engine-models.ts` 的 `toInt(data.max_output_tokens, 0)`)。若把 0 当成
    // 一个真实上限,客户端没带 max_tokens 时这一层就会返回 0,body 里于是出现
    // `"max_tokens": 0` —— 讯飞 maas 直接回
    // `400 {"code":10005,"message":"invalid request"}`(错误码文档:用户参数值有错误)。
    return clientMax;
  }
  if (clientMax === undefined) return memberCap; // 客户端没带 → 用成员真实上限
  if (logicalCap !== null && logicalCap !== undefined && clientMax === logicalCap) {
    return memberCap; // 客户端带的是逻辑模型级上限 → 放开到真实成员的能力
  }
  return Math.min(clientMax, memberCap);
}

/**
 * 链上是否还有**别的渠道**、且**还没试过**的成员 —— 逻辑模型判 429 换档用。
 *
 * 为什么需要它:粘性供应商(`isStickyNoSwitchProvider`)的 429 原本一律不换档,
 * 因为「换账号」在同一额度池里没意义。但逻辑模型换的是**成员模型**,可能整个换成
 * 另一家渠道 —— 那种情况下 429 恰恰应该换。判据因此收窄成:只有「剩下的成员全是
 * 同一家」时才不换(换过去只会再吃一次同样的限流)。
 */
function hasAlternativeChannel(
  chain: readonly RouterChainItem[],
  tried: ReadonlySet<string>,
  provider: string,
): boolean {
  return chain.some(
    (it) => it.endpoint.provider !== provider && !tried.has(it.endpoint.endpointId),
  );
}

/**
 * **逻辑模型最大输出上限** = 成员链中**最小的** `max_output_tokens`。
 *
 * 2026-10-20 用户定案：客户端(harness)带 `max_tokens` 时带的是**逻辑模型级**
 * 的上限 —— 它能期望的生成长度被最弱的那个成员钉死,所以取成员最小值。
 *
 * 任一成员查不到上限 → `null` = **不确定**。拿不准就宁可不放大,退回
 * `min(mtClient, cap)` 的保守钳制。
 */
import {
  affinityKeyOf,
  bodyForProtocol,
  completionIdOf,
  createdOf,
  hasVision,
  sessionOf,
  toRouterChain,
  upstreamHeaders,
} from "./gateway-upstream-body.js";
import {
  MAX_HONORED_RETRY_AFTER_S,
  engineCooldownOptsOf,
  failoverDecision,
  httpStatusOf,
  isReasoningEffortRejection,
  isWorkbuddyChannelReject,
  providerDecisionOf,
  toGatewayError,
} from "./gateway-upstream-errors.js";
// 引擎策略表的类型(运行时经 gateway-upstream-errors 的适配函数进入,这里只要类型)。
import type { CompiledProviderRetryPolicy } from "@as-one/core/src/scheduler/retry-policy.js";
import {
  classifyResponse,
  preparePeer,
} from "./gateway-upstream-peers.js";
import { iterUpstreamChunks } from "./gateway-upstream-stream.js";
// 插件线族（2026-12-13）：`pluginFamilyOf` 的签名用，类型只在编译期存在。
import type { WireFamily } from "@as-one/core/src/wire/index.js";
// 插件出口代理（2026-12-13）：**只给插件渠道**用 —— Node fetch 不读系统代理，
// 而 duck.ai 等站按出口 IP 做地区限制。既有渠道（trae/workbuddy/sensenova/…）
// 各有成熟直连实现，用户定案「其他渠道尽量保持直连不走代理」，故不在此注入。
import { pluginProxyFetch } from "./plugin-proxy.js";
// 缺口 E（2026-12-13）：插件渠道的非 2xx 用**它自己那家**连接器分类。
import { pluginErrorClassifierOf } from "./plugin-error-classifier.js";
import {
  counterForModel,
  describeMaskedOverflow,
  effectiveWindowTokens,
  estimateRequestTokens,
  fitForEndpoint,
  isContextOverflow,
  isMaskedOverflow,
  noteContextOverflow,
  notePromptUsage,
  promptScale,
} from "./gateway-upstream-context.js";

/**
 * 端点协议 → **流解析**协议。
 *
 * 插件桥的响应由连接器翻译成 OpenAI chunk 流(`runWithAccount` 合成的本地
 * SSE),所以流解析要按 openai 口径走;codearts 有自己的累计帧翻译分支
 * (gateway-upstream-stream.ts 的 codearts 分支);其它协议一一对应。
 */
function wireProtocolOf(protocol: string): string {
  // magpie/OpenCode 插件桥返回标准 OpenAI SSE。
  return protocol === "plugin" ? "openai" : protocol;
}

/**
 * 这条请求该用哪种插件方言：**逐模型覆盖优先，其次 provider 级**（缺口 B）。
 *
 * 为什么必须是「模型优先」：workbuddy 插件把 Claude 系列挂 Anthropic Messages、
 * 其余模型仍走 chat（插件 `index.mjs:208-210` 的 nativeOf + `:5617-5619` 的
 * 逐模型 `provider.npm`）。只按 provider 选 → Claude 模型发去 /chat/completions。
 *
 * 非 plugin 协议直接返回 undefined：既有渠道的方言由 `wireFamilyOf(protocol)`
 * 决定，这里**不参与**（保证既有行为逐字不变）。
 */
function pluginFamilyForOf(
  runtime: UpstreamRuntime,
  provider: string,
  protocol: string,
  model: string,
): WireFamily | undefined {
  if (protocol !== "plugin") return undefined;
  const perModel = runtime.pluginModelFamilyOf?.(provider, model);
  if (perModel !== undefined) return perModel;
  return runtime.pluginFamilyOf?.(provider);
}

/** 工厂:gateway 每次调用(每个请求)都会调 resolveUpstream(model)。 */
// (firstTokenGateApplies 首字停滞闸判定已随 fast-due-first 策略于 2026-12-12 移除。)
export function buildResolveUpstream(runtime: UpstreamRuntime): (model: string) => Upstream | undefined {
  const { scheduler, router, vault } = runtime;

  /** 没配 `routes.vision` 时只告警一次 —— 图片密集会话里每轮刷一条没有意义。 */
  let warnedNoVisionRoute = false;

  /**
   * 逻辑模型级输出上限 —— 见 {@link UpstreamRuntime.logicalOutputCap}。
   */
  const logicalOutputCapOf = (logicalName: string): number | null =>
    runtime.logicalOutputCap?.(logicalName) ?? null;

  /**
   * 本次请求的重试策略 —— **一次读齐**(`RetryPolicy` 的 immutability 理由):
   * 一次请求里退避参数必须前后一致。若每次算延迟都回库读一遍,运维在两次重试
   * 之间改了 `retry.base_backoff_s`,这一次请求的退避序列就变成两段不同斜率的
   * 拼接 —— 那种曲线排查起来毫无头绪。
   *
   * 抽象模型(逻辑模型)与直连真实模型取**不同的次数上限**:
   * - 逻辑模型:`retry.logical_max`(默认 1)—— 档链是我们自己编的候选序列,
   *   换档只是换一条规则,第 1 档不成就该尽快把结论交回调用方;
   * - 直连真实模型:`retry.real_max`(默认 10)—— 换档 = 换账号/换端点,是真的
   *   在绕过上游故障,值得多试几次。
   */
  const policyOf = (abstract: boolean): RetryPolicy =>
    runtime.retryPolicy?.(abstract) ?? DEFAULT_RETRY_POLICY(abstract);

  /**
   * 本次请求的预算策略(设置项只有 `retry.max_honored_retry_after_s`)。
   *
   * 每次请求读一次(同 policyOf 的请求内一致口径)。坏值逐项回落默认 ——
   * 「配置写错不能把请求路径炸掉」与引擎其它设置项同一条纪律。
   */
  const failoverLimitsOf = (): FailoverLimits => {
    const given = runtime.failoverLimits?.();
    if (given === undefined || given === null) return DEFAULT_FAILOVER_LIMITS;
    const pick = (value: unknown, fallback: number, min: number): number => {
      const n = Number(value);
      return Number.isFinite(n) && n >= min ? n : fallback;
    };
    return {
      maxHonoredRetryAfterS: pick(
        given.maxHonoredRetryAfterS,
        DEFAULT_FAILOVER_LIMITS.maxHonoredRetryAfterS,
        0,
      ),
    };
  };

  /**
   * 本次上游调用的连接超时(秒)—— 见 {@link UpstreamRuntime.requestTimeoutMs}。
   * 每次调用现读(设置改了立刻生效,不必重启)。
   */
  const requestTimeoutMs = (): number =>
    runtime.requestTimeoutMs?.() ?? STREAM_CONNECT_TIMEOUT_MS / 1000;

  /**
   * **剩余总预算**(秒) —— 单次连接超时就用它（2026-11-18 用户定案：
   * 「单次连接超时 = 剩余总预算」）。
   *
   * `requestTimeoutMs()` 现在表达的是**整个请求的总尝试时间**（含所有换档、
   * 重试、连接器内部的 429 等待），不是单次连接的额度。所以每次真发上游前
   * 要减去已经花掉的，得到这一次还剩多少；归零即视为总预算耗尽。
   */
  const remainingBudgetS = (startedAtMs: number): number => {
    const total = requestTimeoutMs();
    if (!(total > 0)) return 0; // 0 / 负数 = 不设总超时
    const elapsed = (performance.now() - startedAtMs) / 1000;
    return Math.max(0, total - elapsed);
  };

  /**
   * WorkBuddy 账号级节流:在 **router.commit 之前**把这次发送排进账号的时隙。
   *
   * ⚠️ 必须放在 commit 之前:等待期不能占并发租约,否则一串排队请求会把该渠道的
   * 并发槽位全堵死,报 503「并发已满」—— 那是拿可用性去换风控收益(详见
   * `@as-one/core/router/account-throttle` 的文件头)。
   *
   * `signal` 是客户端断开那根线:等待期间客户端走了要立刻抛(与既有的
   * `clientGone` 分支同一口径),不能让它白等完再打上游。
   */
  const reserveWorkbuddySlot = async (
    item: RouterChainItem,
    signal?: AbortSignal,
  ): Promise<void> => {
    const throttle = runtime.workbuddyThrottle;
    // ⚠️ 2026-12-14:workbuddy 已插件化(protocol=plugin),节流判据随之扩到
    // 「插件 workbuddy」——否则插件化后节流静默失效,同一账号可无限连发。
    // 只对 workbuddy 生效:throttle 是 workbuddy 账号级出站节流(4s 间隔),
    // 套到其它插件渠道(trae/minimax/…)会平白加延迟。
    if (
      !throttle ||
      !(isWorkbuddyWire(item.endpoint.protocol) ||
        (item.endpoint.protocol === "plugin" && item.endpoint.provider === "workbuddy"))
    )
      return;
    try {
      await throttle(item.endpoint.credentialKey[1], signal);
    } catch (err) {
      if (err instanceof Error && err.name === "AbortError") {
        throw new UpstreamError(UpstreamErrorKind.Connection, "客户端断开");
      }
      throw toGatewayError(err);
    }
  };

  return function resolveUpstream(model: string): Upstream | undefined {
    let chain: ChainItem[] = [];
    try {
      chain = scheduler.chain(model);
    } catch (err) {
      // 调度器对未知/异常模型不应抛;若抛则视为无此模型。
      console.error(`[as-one] scheduler.chain("${model}") failed:`, err);
      return undefined;
    }
    if (chain.length === 0) return undefined;
    // ⚠️ Router.plan 只认 router 侧构造的链项(withEndpointViews 把 inCooldown /
    // realModelKey / username 挂成不可枚举自有属性;engine 的 Endpoint 类实例是
    // 原型方法,过 withHealth 的 descriptor 拷贝后会丢失 → inCooldown is not a
    // function)。统一经 chainItemFrom 转换。
    const routerChain: RouterChainItem[] = toRouterChain(chain);
    // 直连(真实模型)请求判据:整条链都是 direct 条目。直连请求的冷却
    // **不挡这一次尝试**(m02240)—— 否则一次 503 之后,同一模型在冷却期内
    // 永远返回「无可用上游:all_cooldown」,连上游自己说的 30 秒都不给试。
    const directRequest =
      routerChain.length > 0 && routerChain.every((i) => i.direct === true);
    // 冷却过滤统一交给 Router.plan 实时健康判定：逻辑模型由 plan 按实时
    // inCooldown 跳过冷却端点，直连保留无视冷却语义（ignoreCooldown: directRequest）。
    // 旧实现用请求开始时拍的快照 initiallyCooledIdsOf 补冷却过滤，但快照来自
    // 调度器链构造时的旧健康状态，运行期新写入的冷却不在快照里；plan 又因
    // ignoreCooldown:true 跳过实时 inCooldown 检查 → 逻辑模型再次选中冷却端点
    // （用户 2026-12-20 报「冷却没持久化/逻辑模型无视冷却请求」）。

    /**
     * 解析单张图 —— 发一次「单图解析」请求,成功返回转写文字,失败返回 `null`。
     *
     * ⚠️ **一次定胜负**:不会换提示词 / 换切图方式重试 —— 用户定案是「不做多轮
     * 解析」:读不出来就直接给用户一条可执行的线索(补充信息 / 换原生图像模型),
     * 而不是拿一串不同问法反复问同一张图。
     *
     * 复用**同一套选路 / 换档 / 记账链路**(模型 = 设置项 `routes.vision`),所以
     * 解析请求同样吃冷却、同样记在途、同样有失败换档 —— 不另造一条旁路。
     *
     * ⚠️ 解析用**独立的会话号**(`<sid>:vision-parse`),与主请求的 pin 隔离 ——
     * 解析车道不该被粘到用户会话上,用户会话的亲和 pin 也不该被解析请求占用。
     */
    // 图像解析车道:设置项 `routes.vision`。没配 = 没有解析能力(见 UpstreamRuntime.routes)。
    const visionRoute = runtime.routes?.().vision;

    const parseOneImage = async (
      part: ContentPart,
      sessionId: string,
    ): Promise<string | null> => {
      if (visionRoute === undefined) return null;
      const visionUpstream = resolveUpstream(visionRoute);
      if (!visionUpstream) {
        if (!warnedNoVisionRoute) {
          warnedNoVisionRoute = true;
          console.warn(`[as-one] 图像解析车道不可用:${visionRoute}(库里没有这个模型),带图请求将原样放行`);
        }
        return null;
      }
      const parseSession = `${sessionId}:vision-parse`;
      try {
        const data = await visionUpstream.complete({
          model: visionRoute,
          messages: [
            {
              role: "user",
              content: [
                { type: "text", text: FREE_PARSE_PROMPT },
                part,
              ],
            },
          ],
          stream: false,
          // 「解析时关闭思考」—— 图片解析要的是快和准的证据,不是深度推理。
          // ⚠️ **不传 max_tokens**(用户 m06638①「不限制最大输出 token」,
          // 2026-10-24 定案):以前钉死 768,四段证据经常被截断 —— 截断的证据
          // 比没有更危险(看起来完整,实际丢了一半)。不传时 `clampMaxTokens`
          // 会用该成员的真实 `max_output_tokens` 补(见 clampMaxTokens 文档),
          // 成员上限缺失则保持 undefined,让上游用自己的缺省。
          temperature: 0, // 解析要确定性:同样一张图给同样的描述
          reasoning_effort: "none",
          extra: { session_id: parseSession },
        });
        const content = data.choices?.[0]?.message?.content;
        return typeof content === "string" ? content : null;
      } catch (err) {
        console.warn(`[as-one] 图片解析失败(${visionRoute}):`, err);
        return null;
      }
    };

    /**
     * 请求带图时按需桥接 —— 对齐 `_try_parse_images` 的调用点判据。
     *
     * - **链上没有视觉端点** → 桥接(图转成文字证据);
     * - **图片数超过上游硬限**({@link IMAGE_HARD_LIMIT})→ 桥接,**即使链上有
     *   视觉端点**:否则这条请求是**确定性 400**
     *   (`image num 51 exceeds limit 50`),而且要烧掉一整轮无意义重试;
     * - 否则(链上有视觉端点、图片数不超限)→ **透传**,但图片太多时丢掉最早的
     *   并在消息尾说明(用户定案 2026-10-16):这条路径的档位自己就能看图,降级
     *   成文本白费额度。
     *
     * 桥接**不阻断主请求**:整个动作失败(取不到 `routes.vision` 链等)时原样放行。
     */
    const bridgeImagesIfNeeded = async (
      req: UpstreamRequest,
      sessionId: string,
    ): Promise<UpstreamRequest> => {
      // ⚠️ **先把字符串形态的内联图规范化成标准块**(2026-11-09 用户报「网关扔图」):
      // DSH 会把图片 base64 直接拼进 `content` 字符串(实测单条 3.7MB),而下面
      // 所有逻辑(计数 / 桥接 / 丢超额 / token 估算)都只认 `image_url` 块 ——
      // 不先规范化,这些图会被**当成纯文本**转发,超上限也不丢,最后被上游拒收,
      // 用户看到的就是「网关把图丢了」。
      const normalized = normalizeInlineImages(req.messages as unknown as BridgeMessage[]);
      const reqWithImages =
        normalized === (req.messages as unknown as BridgeMessage[])
          ? req
          : { ...req, messages: normalized as unknown as UpstreamRequest["messages"] };
      const messages = reqWithImages.messages as unknown as BridgeMessage[];
      const imageCount = imagePartIndices(messages).length;
      if (imageCount === 0) return reqWithImages;
      // 没配视觉车道 = 没有桥接能力:图原样交给上游(它能不能看是它的事)。
      if (visionRoute === undefined) {
        if (!warnedNoVisionRoute) {
          warnedNoVisionRoute = true;
          console.warn("[as-one] 未设置 routes.vision:跳过图像桥,带图请求原样放行");
        }
        return reqWithImages;
      }
      const chainHasVision = chain.some(
        (it) => (it.endpoint as { supportsVision?: boolean }).supportsVision === true,
      );
      // ⚠️ **有视觉端点时绝不用图像桥**(2026-11-12 用户报「原生图像模型的
      // 图也被桥接成文字」)。
      //
      // 旧逻辑是 `if (hardOverflow || !chainHasVision)` —— 只要图片数超过硬限
      // (`IMAGE_HARD_LIMIT`=50)就走桥,**哪怕链上有视觉端点**。而 DSH 的历史图
      // 是逐轮累积的,聊久了轻松破 50 张 → 视觉模型被强制降级成文字转述,
      // 用户看到的就是「我的视觉模型怎么开始说『图片是转述的』」。
      //
      // 判据收敛到 `shouldBridgeImages()`(纯函数、有单测):**只看有没有视觉端点**。
      // 有 → 只裁图(裁到 IMAGE_MAX_PASSTHROUGH=20,远低于硬限);
      // 无 → 才转文字。
      if (shouldBridgeImages(chainHasVision)) {
        const bridged = await tryParseImages(messages, {
          parseOne: (part) => parseOneImage(part, sessionId),
          parseModel: visionRoute,
          chainHasVision: false,
          hardOverflow: imageCount > IMAGE_HARD_LIMIT,
        });
        if (bridged.result.replaced > 0 || bridged.result.droppedHistory > 0) {
          console.warn(
            `[as-one] 图像桥:替换 ${bridged.result.replaced} 张(缓存命中 ` +
              `${bridged.result.cacheHits}、失败 ${bridged.result.unparsed}、` +
              `丢历史 ${bridged.result.droppedHistory}、本次实解析 ${bridged.result.parsedNow})`,
          );
        }
        if (JSON.stringify(bridged.messages).includes(FREE_PARSE_CANNOT_COMPLETE)) {
          throw new Error("[as-one] 图像信息不足,无法完成当前任务;请更换具备视觉能力的模型后重试");
        }
        return {
          ...reqWithImages,
          messages: bridged.messages as unknown as UpstreamRequest["messages"],
        };
      }
      // 网关放弃图片裁剪:图片预算交给宿主 compaction 与视觉车道。
      return reqWithImages;
    };

    /**
     * P1 诊断:链上每台端点的「并发/在途/冷却剩余」一行摘要。
     * 为什么在网关层而不是 `Router.plan` 里:plan 是纯选路,测试与压缩分块
     * 高频调用,在那里打日志会刷屏;这里只在「请求真的因选路失败而终止」
     * 时打一次(每个失败请求一行,不是每个 attempt 一行)。
     */
    const describeChainForBusy = (): string => {
      let items: Record<string, { cooldownUntil?: number }> = {};
      try {
        items = (router.snapshot().health.items ?? {}) as Record<
          string,
          { cooldownUntil?: number }
        >;
      } catch {
        /* 诊断读数失败不能拖垮错误路径 */
      }
      const nowS = Date.now() / 1000;
      return routerChain
        .map((it) => {
          let inflight = -1;
          try {
            inflight = router.ledger.inFlight(it.endpoint.endpointId);
          } catch {
            /* 同上 */
          }
          const until = items[it.endpoint.endpointId]?.cooldownUntil ?? 0;
          const coolLeft = Math.max(0, Math.round(until - nowS));
          return `${it.endpoint.endpointId}[conc=${it.endpoint.concurrency},inflight=${inflight},cool=${coolLeft}s]`;
        })
        .join(" ");
    };

    const planErrorOf = (reason: string, lastError: UpstreamError | null) =>
      planErrorOfError(reason, lastError, {
        model,
        describeBusy: describeChainForBusy,
      });

    return {
      async *stream(req: UpstreamRequest): AsyncIterable<ChatCompletionChunk> {
        const sessionId = sessionOf(req);
        // ⚠️ **缓存路由键优先**(m09081):`prompt_cache_key` 表达「前缀相同」,
        // 比会话号更贴近上游前缀缓存的命中条件 —— 同键钉同一端点才有缓存收益。
        // 没有缓存键时回落会话号(DSH 的会话亲和)。
        const affinityKey = affinityKeyOf(req);
        // ⚠️ 图像桥:请求带图且链上看不见图(或图片超上游硬限)时,先把图转成
        // 文字证据再选路 —— 桥接**不阻断**主请求(失败时原样放行)。
        const bridged = await bridgeImagesIfNeeded(req, sessionId ?? "");
        const tried = new Set<string>();
        // ⏱️ TTFT 起点:客户端请求进网关的时刻(`req_t0 = time.monotonic()`
        // 只取一次,不随每档 attempt 重开)。⚠️ 放在 attempt 循环**外**:sensenova
        // 的「429 同号硬等」发生在连接器内部(runWithAccount),那段时间也是
        // 客户端在等首字 —— 用户 m05340 定案「等待的时间也计入 ttft」。
        const t0 = performance.now();
        // ⚠️ **被抢占过的端点**(m02240):抢占是「直连要这个位置」,选回它
        // 只会被再抢一次 —— 反复抢、反复换,直到预算耗尽。换档的语义是
        // 「去**别的**模型」,不是「跟抢占者抢同一个位置」。
        const preemptedEndpoints = new Set<string>();
        // ⚠️ 次数上限取自 `RetryPolicy`(逻辑模型 `retry.logical_max` / 直连
        // `retry.real_max`),不再是硬编码的 3 —— 直连真实模型换档 = 换账号,
        // 值得多试几次(默认 10)。
        const policy = policyOf(!directRequest);
        // 预算策略(Retry-After 封顶项):请求开头读一次(设置改了下次请求生效,
        // 本请求内前后一致)。缺省 = 旧常量(零配置逐字不变)。
        const limits = failoverLimitsOf();
        // 🧹 2026-12-17 用户定案(覆盖 12-15 的分叉):`maxAttempts` **直连与逻辑模型统一**
        // 为 `max(退避/重试次数上限, 链长)`。
        //
        // 语义:只要链上还有没试过的成员就继续试(链长兜底);重试次数取
        // 「用户配置的最大重试次数(retry.logical_max / retry.real_max)」与链长的较大者。
        // 直连的换档硬顶(`retry.max_failover_attempts`)、429 同端点重试上限
        // (`retry.rate_limit_max_retries`)均已随当日精简重试策略一并删除 ——
        // 不再按链长/硬顶夹小。
        // 逻辑模型的 retry.logical_max 是每个凭据的额外重试次数，不是请求全局预算。
        // 总尝试数 = 首次 + 配置重试次数；端点通过 triedAttempts 独立计数。
        const maxAttempts = directRequest
          ? Math.max(1, Math.max(policy.maxAttempts, routerChain.length))
          : 4;
        const triedAttempts = new Map<string, number>();
        // 最后一次上游错误:换档耗尽后要把它原样交出去(all_cooldown 出口
        // 保留上游原始状态码,而不是压成 502)。
        let lastError: UpstreamError | null = null;
        // 本轮**真正发出去**的 prompt 量值(裁剪后),溢出判据要用它。
        let sentPromptTokens = 0;
        // 未校准的原始估算(校准比例用它算,免得越校越偏)。
        let rawPromptTokens = 0;
        // 「上游把装不下说成调用失败」时的诚实提示(2026-11-26);null = 没触发。
        let maskedOverflowNotice: string | null = null;
        // ⚠️ **reasoning_effort 被上游拒过一次就丢掉**(用户 m09081:「只原样透传,
        // 上游报相关错误则丢弃」)。置位后本轮及后续尝试都不带这个字段 —— 网关
        // 不解释档位值,上游说不支持就绕开,而不是把 400 交回客户端。
        let stripReasoningEffort = false;
        // ⚠️ **额度就绪门**(2026-12-12 修):在**第一次**选路之前等额度刷新完成。
        //
        // 为什么必须在循环外:刷新是全渠道的,重试换档不该重刷;而且门本身
        // 幂等(内部共享 Promise),放在这里也只会真正刷一次。
        //
        // 为什么必须等:调度读的是进程内存快照,重启后它是空的 —— 到期键全并列,
        // `due-first` 退化成「按 members 数组序」。实测重启后第一条请求选中
        // codearts(配置序第 8、且积分已耗尽返回 400),而不是到期最近的 sensenova。
        //
        // ⚠️ 门内部**已经**处理了所有失败路径(刷新抛错 → 记降级日志后放行),
        // 这里再兜一层 try/catch,绝不让「额度刷新失败」升级成「请求失败」。
        try {
          await runtime.awaitQuota?.();
        } catch {
          /* 门内部已兜底:额度刷新失败绝不影响请求本身 */
        }
        // 🔌 每供应商策略表:请求开头读一次(`retry.provider_policies`),
        // 请求内前后一致 —— 理由同 retryPolicy:两次换档读到两份策略的行为
        // 无法解释。缺省 = 空表(零配置零行为变化)。
        const retryPolicies = runtime.providerRetryPolicies?.() ?? [];
        for (let attempt = 1; ; attempt += 1) {
          if (attempt > 1 && sessionId) internalSwitch.noteInternalSwitch(String(sessionId));
          // ⚠️ **已试过的端点不再选**(2026-12-14 用户定案「逻辑模型遇到错误
          // 应该在网关内部换挡,不要直接返回 DSH」):换挡必须真的换到**别的**
          // 端点,而不是在同一台上反复吃同一个错。
          //
          // 旧实现只靠「失败端点进冷却」间接排除,有两个洞:
          //   · 冷却有 `cooldown_floor_s` 时长,**同成员模型的另一个凭据**不受
          //     影响(降级判定按 provider/model,不是按端点)→ 又被选中 → 又吃
          //     同一个 429(实测 workbuddy 6004:凭据 1118 → 凭据「石英的石英块」
          //     → 两次 429 后就把错误交回 DSH,而链上 amdtokenfactory 明明可用);
          //   · 冷却到期后同一端点又能被选回来,长请求里反复打同一台。
          //
          // 这里把 `tried` 显式从链里剔掉(与 `preemptedEndpoints` 同款),
          // 保证每一次尝试都是**一台没试过的端点**;链上真的没有未试端点时
          // plan 返回 null → 走 all_cooldown 出口(交出最后一次上游错误)。
          // 逻辑模型:每个端点独立预算 maxAttempts(4),按轮次轮换 —— 本轮试过的
          // 端点先排除,等所有还有预算的端点都试过一轮后清空 tried 再轮回来。
          // 直连:沿用 tried 永久排除(全局换档上限)。
          const exhaustedEndpoints = new Set(
            [...triedAttempts]
              .filter(([, n]) => n >= maxAttempts)
              .map(([id]) => id),
          );
          const available = routerChain.filter(
            (it) =>
              !preemptedEndpoints.has(it.endpoint.endpointId) &&
              !exhaustedEndpoints.has(it.endpoint.endpointId),
          );
          if (
            !directRequest &&
            available.length > 0 &&
            available.every((it) => tried.has(it.endpoint.endpointId))
          ) {
            tried.clear(); // 全部还有预算的端点都试过一轮 → 开新一轮
          }
          const excluded = new Set<string>([
            ...preemptedEndpoints,
            ...(directRequest ? tried : exhaustedEndpoints),
            ...tried,
          ]);
          const plan = router.plan({
            // ⚠️ **被抢占过的端点不再选**(m02240):抢占是「直连要这个位置」,
            // 选回它只会被再抢一次 —— 反复抢、反复换,直到预算耗尽。
            // 换档的语义是「去**别的**模型」,不是「跟抢占者抢同一个位置」。
            chain: excluded.size === 0
              ? routerChain
              : routerChain.filter((it) => !excluded.has(it.endpoint.endpointId)),
            // ⚠️ 亲和键 = 缓存路由键优先(m09081):同前缀 → 同端点 → 上游前缀缓存命中。
            sessionId: affinityKey,
            // ⚠️ 桥接后消息里已无图 → needs_vision 自然为 false,
            // 选路走普通的非视觉池(同一口径)。
            needsVision: hasVision(bridged.messages),
            // ⚠️ 逻辑模型由 Router.plan 实时健康过滤冷却（ignoreCooldown:false）；
            // 直连保留无视冷却语义（ignoreCooldown:true）—— 冷却只挡后续请求，
            // 不挡「直连的这一次」(m02240)。
            ignoreCooldown: directRequest,
            // 压缩分块会填:块大小按真实模型窗口算,选路就不许挑装不下它的端点。
            minInputTokens: req.minInputTokens,
          });
          const item = plan.item;
          if (!item) throw planErrorOf(plan.reason ?? "", lastError);
          const endpointId = item.endpoint.endpointId;
          const endpointAttempt = (triedAttempts.get(endpointId) ?? 0) + 1;
          triedAttempts.set(endpointId, endpointAttempt);
          tried.add(endpointId);
          // ⚠️ **抢占通知**(m02240):本请求的租约若被直连请求挤掉,靠这个
          // 回调打断自己的上游调用。**必须真的中断** —— 只释放账本槽位的话,
          // 受害方的连接还在真实上游占着,直连请求照样被上游限流。
          //
          // `preemptedBy` 记下是谁抢的:抢占**不是**上游故障,收尾时按
          // `preempted: true` 走(不记端点失败、不冷却它),并换一档继续。
          let preemptedBy: string | null = null;
          const abort = new AbortController();
          // ⚠️ **客户端断开**(m04527):客户端中途放弃(关连接 / reader.cancel())
          // 时,网关会把 `req.clientSignal` 递进来 —— 这里把它接到本轮那个
          // abort controller 上,**真的打断上游 fetch**。
          //
          // 为什么必须打断 fetch 而不是让 server 调 `iterator.return?.()`:
          // 生成器悬停在 `await reader.read()`(**await 点**,不是 yield 点),
          // 而 async generator 的 `.return()` 请求要等那个 await 落地才被处理 ——
          // 上游还在持续产块时可以等很久(实测 20s 槽位仍未释放)。只有 fetch
          // 被 abort,生成器才会立刻抛错 → 走进下面的 catch → `router.finish`
          // → `ledger.release(leaseId)`,槽位当场归还。
          //
          // 不接这根线,后果是:客户端一断开,该档位的并发槽位卡到租期
          // (inflight-ledger 600s)被 purge 扫掉,后续请求一律 503「并发已满」。
          let clientGone = false;
          const clientSignal = req.clientSignal;
          const onClientAbort = () => {
            clientGone = true;
            abort.abort();
          };
          if (clientSignal) {
            if (clientSignal.aborted) {
              clientGone = true;
              abort.abort();
            } else {
              clientSignal.addEventListener("abort", onClientAbort, { once: true });
            }
          }
          // A1(2026-11-08):WorkBuddy 账号级最小请求间隔 —— 在 commit **之前**
          // 排队,不占并发租约(理由见 `reserveWorkbuddySlot` 的注释)。
          await reserveWorkbuddySlot(item, abort.signal);
          // ⚠️ 2026-12-16 §6:客户端在**选路/排队期间**离开时,信号已经 fired
          // (或排队那次 await 被打断) —— 此时**不能再 commit**:commit 会占上
          // 一条没人用的租约,而随后的 fetch 只会立刻失败、甚至信号没接到
          // fetch 时对端还在等;更糟的是这条租约要等 600s TTL 才被 purge ⇒
          // 同模型的新请求一路 503「并发已满」。已经走了就当场按断开收尾。
          if (abort.signal.aborted) return;
          const leaseId = router.commit(item, {
            logicalName: model,
            sessionId: affinityKey,
            stream: true,
            onPreempt: (reason) => {
              preemptedBy = reason;
              abort.abort();
            },
          });
          // 直连抢占失败:**该真实模型上全是直连在途**,没有可让的逻辑租约 ——
          // 首档就这样(lastError=null)是货真价实的「容量已满」;但若前面档位
          // 已真实报过错,交出那次错误(2026-12-16 §4:与 all_cooldown 同口径,
          // 不再用「并发已满」盖住真实原因)。
          if (!leaseId) throw planErrorOf("all_busy", lastError);

          // ⚠️ **幂等收尾闸**(2026-12-18):每次 attempt 的 `router.finish`
          // 调用后置 true。`finally` 里若仍为 false,说明这次 attempt 的收尾
          // 被 **`.return()` 的 return completion 绕过 catch** 而漏掉了 ——
          // async generator 的 `.return()` 会走完所有 finally,但**不会进入
          // catch**;客户端断开走 `forwardSseStream` 的 `iterator.return?.()`
          // 时,只有 finally 一定会跑。租约没人归还 → 卡到 600s TTL 被 purge
          // → 面板显示 `lease expired (no outcome reported)`。
          let leaseSettled = false;
          let firstChunkEmitted = false;
          // ⚠️ 2026-12-18:本轮是否**因首字节超时**被我们自己 abort(与「客户端
          // 断开」区分,见 stream() 末尾换档分支的防御复查)。作用域与
          // firstChunkEmitted 同款:catch 与换档分支都要读。
          let idleTimeoutFired = false;
          // ⚠️ 2026-12-19 task-15:本轮是否**收到过任何字节**(字节探针
          // tapStreamBytes 的 onBytes 置位)。与 `idleTimeoutFired` 同款
          // attempt 作用域、声明并列:catch 里的 slowFirstByteTimeout 判据
          // 要读它 —— 「首字节超时」必须是「从未收到任何字节」,不是
          // 「没吐出 chunk」(注释帧 / 畸形帧有字节无 chunk,见 catch 判据注释)。
          let sawFirstByte = false;
          let ttftMs: number | null = null;
          // 三段计时(用户 2026-12-09 定案，任务卡 O)：与 ttftMs 共用同一个 t0，
          // 但终点分别是「首个 SSE data 帧 / 首个正文增量 / 首个推理增量」。
          // 初始 null；iterUpstreamChunks 的 onChunkKind 回调按每类首次写入。
          // 判定失败只留 null + debug warn，绝不因诊断逻辑抛断主流。
          let firstByteMs: number | null = null;
          let firstContentMs: number | null = null;
          let firstReasoningMs: number | null = null;
          let timingWarned = false;
          // 派单延迟（任务卡 Q，用户 2026-12-10 定案）：请求进网关(含排队/租约)
          // → 上游请求真正发出的耗时。firstByteMs − dispatchMs = 出站到首帧。
          let dispatchMs: number | null = null;
          // 诊断位(2026-12-01):iterUpstreamChunks 回调的第一条原始行,
          // 仅用于「上游 200 但零 chunk」的错误详情,不进日志 / 数据库。
          let firstRawLine: string | undefined;
          // 本轮实际发出去的思考强度(m09081 + m09328 + m10437,两条闸):
          // ① 被上游拒过一次 → 不带(stripReasoningEffort);
          // ② 按当轮真实模型的**档位表**走统一钳制 —— 表里存的就是上游自己的
          //    拼写(`xhigh`/`light`/`extra_high`…),钳制选中的那行原文直接发,
          //    不做二次翻译;库里没有表(NULL)就一个字段都不发。
          const effortPlan = stripReasoningEffort
            ? undefined
            : resolveReasoningEffort(
                bridged.reasoning_effort,
                runtime.reasoningEffortsOf?.(item.endpoint.provider, item.endpoint.model) ?? null,
                runtime.reasoningAllowsOffOf?.(item.endpoint.provider, item.endpoint.model) ?? null,
              );
          // 「关闭」不是档位,报文里写什么由协议方言决定(openai 口径 = `none`)。
          const wantedEffort =
            effortPlan === undefined
              ? undefined
              : effortPlan.off
                ? offWireValue(item.endpoint.protocol)
                : effortPlan.value;
          const bodyReq: UpstreamRequest = { ...bridged, reasoning_effort: wantedEffort };
          try {
            // A4:`preparePeer` 可能先跑一次**只读自检**(新账号的首个请求)——
            // 命中 11140 时它直接抛错,这次对话请求根本不会发出去。
            const peer = await preparePeer(item, vault, abort.signal);
            const { url, headers, connector, creds } = peer;
            // ⚠️ O1:按**当轮成员**的输出上限钳 max_tokens。每轮都从**客户端原值**
            // 重算(不能拿上一轮钳过的值继续 min)。
            const clamped = clampMaxTokens(
              bridged.maxTokensClient ?? bridged.max_tokens,
              item.endpoint.maxOutputTokens ?? null,
              logicalOutputCapOf(model),
            );
            // 🧯 上下文守卫:发之前先把报文量到端点预算以内。
            // 超长请求上游只会回 400(`context_length_exceeded` / sensenova 裸
            // `code: 3`),转发过去等于把「装不下」这个事实丢给用户;这里按
            // 「先截工具结果、再丢最老的轮」的顺序裁到装得下为止。
            //
            // 量法按**当轮成员**挑:DeepSeek 系用官方 tokenizer 量精确值,
            // 其它厂商退回字符加权估算(见 `counterForModel`)。
            const measured = counterForModel(item.endpoint.provider, item.endpoint.model);
            const fitted = fitForEndpoint(
              bodyReq.messages,
              item.endpoint.maxInputTokens,
              clamped ?? item.endpoint.maxOutputTokens ?? null,
              item.endpoint.endpointId,
              measured,
            );
            // ⚠️ **量的必须是「真正发出去的东西」**(2026-11-26):
            //   ① 工具定义(`tools`)上游**也**计入 prompt_tokens —— 实测
            //      tokenrhythm/egg-alpha-003:10 个 5K 字符的工具定义 = +36,966
            //      tokens。漏算它 = 系统性低估好几万 token = 把必然失败的请求
            //      发出去;
            //   ② 乘上「按上游 usage 校准过的比例」—— 我们系统性低估约 9%
            //      (实测中文 0.826 tok/字 vs 我们算的 0.75)。
            sentPromptTokens = Math.ceil(
              estimateRequestTokens(fitted.messages, bodyReq.tools, measured.count) *
                promptScale(item.endpoint.endpointId),
            );
            // 未校准的原始估算(校准时用这个:拿「真值 ÷ 原始猜测」当比例)。
            rawPromptTokens = estimateRequestTokens(fitted.messages, bodyReq.tools, measured.count);
            if (fitted.changed) {
              console.warn(
                `[as-one] context trim model=${model} endpoint=${item.endpoint.endpointId} ` +
                  `${fitted.counterName} ${fitted.estimatedBefore}→${fitted.estimatedAfter} tokens ` +
                  `(省略 ${fitted.droppedMessages} 条消息 / 截短 ${fitted.compactedToolResults} 条工具结果)`,
              );
            }
            // 插件线族覆盖（2026-12-13）：非插件 provider 返回 undefined → 走既有
          // `wireCodecFor(protocol)`，行为逐字不变。
          const body = bodyForProtocol(item.endpoint.provider, item.endpoint.protocol, { ...bodyReq, messages: fitted.messages, model: item.endpoint.model, max_tokens: clamped }, creds, pluginFamilyForOf(runtime, item.endpoint.provider, item.endpoint.protocol, item.endpoint.model));
            // 形状账观测(INV-1/2/3):只对非 chat 族打一条 debug,证明本次是
            // 「块投影直接写成 Messages」(crossed=false)还是「chat 体跨族转一次」。
            {
              const shape = wireShapeOf(item.endpoint.protocol, bodyReq.blocks !== undefined);
              if (shape.family !== "chat") {
                console.debug(`[as-one] wire family=${shape.family} source=${shape.source} crossed=${shape.crossed} protocol=${item.endpoint.protocol}`);
              }
            }
            // ⚠️ **复用外层那个 controller**(而不是新建一个):抢占回调中断的
            // 正是它 —— 新建一个的话,抢占只会中断一个没人用的 controller,
            // 本次上游调用照跑不误,抢占等于没做。
            //
            // ⚠️ 超时只覆盖「拿到响应头之前」:头到手后 timer 就被清掉,之后
            // 的流式读取靠 `STREAM_IDLE_TIMEOUT_MS` 那条路(见下面
            // `armStreamIdleTimeout` 的逐块 reset)。
            // ⚠️ 时长来自设置项「请求超时时间(秒)」(`real.wait_budget_s`),
            // 0 = 不设超时 → `armConnectTimeout` 返回 null(没有句柄可清)。
            const timer = armConnectTimeout(abort, remainingBudgetS(t0));
            // (首字停滞跳号 timer 已随 fast-due-first 策略于 2026-12-12 移除;
            //  用户定案「first_token_timeout_ms 也是本策略一起带来的,也删除」。)
            let res: Response;
            try {
              if (item.endpoint.protocol === "plugin") {
                // magpie / OpenCode 插件桥（用户 m02230 定案「都做」）：
                // 签名完全交给插件 auth.loader().fetch；as-one 仍保留选路/并发/
                // 冷却/上下文裁剪，所以只替换「真正发出去」那一步。
                const hooks = runtime.pluginHooksOf?.(item.endpoint.provider);
                if (!hooks) {
                  throw new UpstreamError(
                    UpstreamErrorKind.BadRequest,
                    `[plugin] provider ${item.endpoint.provider} 未加载插件钩子`,
                  );
                }
                const secret = creds.apiKey;
                const account = (await runtime.pluginAccountOf?.(item.endpoint.provider, typeof secret === "string" ? secret : null)) ?? {
                  type: "api",
                  key: typeof secret === "string" ? secret : undefined,
                };
                dispatchMs = Math.round(performance.now() - t0);
                res = await createPluginFetch({
                  hooks,
                  account,
                  provider: creds,
                  baseURL: item.endpoint.baseUrl ?? undefined,
                  modelMap: runtime.pluginModelMapOf?.(item.endpoint.provider),
                  // 缺口 C：URL 后缀必须按方言拼（chat→/chat/completions、
                  // anthropic→/v1/messages、responses→/responses）。缺这一项时
                  // createPluginFetch 默认 chat → anthropic 插件收到错路径，
                  // 上游 404/500（phanthycode 真机踩过）。
                  family: pluginFamilyForOf(runtime, item.endpoint.provider, item.endpoint.protocol, item.endpoint.model),
                  // 缺口 E：非 2xx 用**这家渠道自己的**连接器分类（workbuddy
                  // 11128/11140、sensenova 429 双码、codearts 业务码…），否则冷却/
                  // 换档判据会静默失真。没有同名连接器 → 桥回落通用 OpenAI 分类。
                  classifyError: pluginErrorClassifierOf(item.endpoint.provider),
                  // providerId/sessionId 给 chat.headers 钩子（phanthycode 靠它
                  // 生成上游验签必需的会话头，缺了 = 500 空响应）。直连无会话
                  // 用固定占位 —— 上游只要求非空。
                  providerId: item.endpoint.provider,
                  sessionId: sessionId ?? `asone-direct`,
                  fetch: await pluginProxyFetch(),
                })(url, {
                  method: "POST",
                  headers: upstreamHeaders(headers),
                  body: JSON.stringify(body),
                  signal: abort.signal,
                });
              } else {
                // 派单延迟（任务卡 Q）：此刻是「请求真正发出」—— 排队/租约/选路
                // 已结束，fetch 即将发出。
                // ⚠️ 2026-12-14:codearts 的签名头与 workbuddy 的渠道校验闸门
                // 随插件化删除 —— 两者已走插件路径(createPluginFetch),不再
                // 经过这里。codearts 的签名在插件 fetch 内完成,workbuddy 的
                // 闸门由插件侧请求头链承担。
                dispatchMs = Math.round(performance.now() - t0);
                res = await httpFetch(url, {
                  method: "POST",
                  headers: upstreamHeaders(headers),
                  body: JSON.stringify(body),
                  signal: abort.signal,
                });
              }
            } finally {
              // `null` = 这一轮没设超时(设置成 0)→ 没有句柄可清。
              if (timer !== null) clearTimeout(timer);
            }

            if (!res.ok || !res.body) {
              throw await classifyResponse(res, connector);
            }

          const chunkMeta = {
            completionId: completionIdOf(),
            created: createdOf(),
            model: req.model,
            onFirstRawLine: (line: string) => { firstRawLine = line; },
            // 三段计时的唯一触发点（任务卡 O §1）：每类首次出现时按 t0 计时。
            // 用 try/catch 包住诊断写入，任何异常只记一次 debug warn 并留 null。
            onChunkKind: (kind: "byte" | "content" | "reasoning") => {
              try {
                const elapsed = Math.round(performance.now() - t0);
                if (kind === "byte" && firstByteMs === null) firstByteMs = elapsed;
                else if (kind === "content" && firstContentMs === null) firstContentMs = elapsed;
                else if (kind === "reasoning" && firstReasoningMs === null) firstReasoningMs = elapsed;
              } catch (err) {
                if (!timingWarned) {
                  timingWarned = true;
                  console.debug(`[as-one] stream 三段计时写入失败 (${kind}):`, err);
                }
              }
            },
          };
          // ⚠️ 流式 token 统计:usage-only 尾块(include_usage 的载体)已被
          // iterUpstreamChunks 放行,yield 出来的最后一个 chunk 带着 usage。
          // 以前只给 complete() 传 token 三件套,流式请求的实时日志 token 恒为 0。
          let usage: ChatCompletionChunk["usage"] = null;
          // ⚠️ 拿到响应头后连接超时已清掉 —— 这里才是真正守流式读取的闸门:
          // 上游说完不关 socket / 中途挂住时,连续 STREAM_IDLE_TIMEOUT_MS 没有
          // 新字节就 abort 自己,让下面 for-await 的 read 抛错 → 既有 catch 收尾。
          // timer 用 let:每收到一批字节 resetStreamIdleTimeout 会换成新句柄。
          //
          // ⚠️ 2026-12-18:首字节阶段用**更短**的 STREAM_FIRST_BYTE_TIMEOUT_MS
          // (90s) 单独起闸;第一个字节一到(tapStreamBytes 的 onBytes)立刻切回
          // 300s 的流中途空闲超时。理由见该常量注释。
          //
          // ⚠️ 首字节闸门到期时置 `idleTimeoutFired = true`(声明见 firstChunkEmitted
          // 旁)—— 换档等待醒来后的防御复查必须能区分「我们自己因超时 abort」
          // 与「客户端断开」:前者是**端点失败**,该换档;后者客户端已走。
          let idleTimer: ReturnType<typeof setTimeout> | null = armStreamIdleTimeout(
            abort,
            STREAM_FIRST_BYTE_TIMEOUT_MS,
            () => {
              idleTimeoutFired = true;
            },
          );
          try {
            const tapped = tapStreamBytes(res.body, () => {
              if (!sawFirstByte) {
                sawFirstByte = true;
                idleTimer = resetStreamIdleTimeout(idleTimer, abort, STREAM_IDLE_TIMEOUT_MS);
                return;
              }
              idleTimer = resetStreamIdleTimeout(idleTimer, abort);
            });
            for await (const chunk of iterUpstreamChunks(tapped, wireProtocolOf(item.endpoint.protocol), chunkMeta, item.endpoint.provider, pluginFamilyForOf(runtime, item.endpoint.provider, item.endpoint.protocol, item.endpoint.model))) {
              if (chunk.usage) usage = chunk.usage;
              if (ttftMs === null) ttftMs = performance.now() - t0;
              firstChunkEmitted = true;
              yield chunk;
            }
          } finally {
            // 正常读完 / iter 抛错 / 生成器被 .return() 终止 —— 所有退出路径
            // 都必须清掉计时器,免得一个已结束请求的 timer 去 abort 下一轮。
            // 与 armConnectTimeout 同款:`null` 表示没有句柄(理论分支,防御)。
            if (idleTimer !== null) clearTimeout(idleTimer);
          }

          // ⚠️ **上游 200 但零 chunk**(2026-12-01 用户报 hyperai/deepseek-v4.1-flash
          // 200/4.3s — 0/0/0):假流式 / 中转吞内容时 for-await **正常结束**,
          // 旧代码无条件 finish(ok:true) → 从不进 catch → 从不换档、从不冷却,
          // 坏端点永远被当健康(面板日志实锤:adapter 层却看到 500「未返回任何内容」)。
          // 必须在 notePromptUsage / router.finish **之前**抛:throw 落进既有 catch,
          // noteFailure 记冷却 + failoverDecision 按 502(Upstream)换档。
          //
          // ⚠️ 首字节超时 abort(STREAM_FIRST_BYTE_TIMEOUT_MS)同样落在这里:
          // 零字节挂死 → reader.read() 抛错 → catch 把 AbortError 转成
          // timeout(kind=Upstream,TRANSIENT 不落冷却)→ failoverDecision 判
          // 可换档 —— 「确实打过上游」的失败按端点失败记、换下一个端点,
          // 全部试完才把错误抛给客户端(2026-12-18 定案,见 retry-policy 注释)。
          if (!firstChunkEmitted) {
            throw new UpstreamError(
              UpstreamErrorKind.Upstream,
              `上游 200 但未返回任何内容(${item.endpoint.provider}/${item.endpoint.model})` +
                (firstRawLine === undefined ? "" : `；首个原始行: ${firstRawLine}`),
              { statusCode: 502 },
            );
          }

          // 🧮 **按上游口径校准估算**(2026-11-26):上游回显的 prompt_tokens 是
          // 真值,我们估的是猜的值 —— 拿真的去修猜的,下次就能少低估。
          if (usage?.prompt_tokens) {
            notePromptUsage(item.endpoint.endpointId, rawPromptTokens, usage.prompt_tokens);
          }
          // 三段计时回写到共享对象（任务卡 O §2）：上层路由在流结束后读它，
          // 透传进 request-log(JSONL)。ttftMs 走原来的 firstChunkMs 语义，不动。
          if (req.streamTiming) {
            req.streamTiming.firstByteMs = firstByteMs;
            req.streamTiming.firstContentMs = firstContentMs;
            req.streamTiming.firstReasoningMs = firstReasoningMs;
            // 派单延迟（任务卡 Q）：进网关→真正发出。
            req.streamTiming.dispatchMs = dispatchMs;
          }
          router.finish(item, {
              ...(req.requestSource ?? {}),
            leaseId,
            ok: true,
            status: 200,
            latencyMs: Math.round(performance.now() - t0),
            ttftMs: ttftMs === null ? undefined : Math.round(ttftMs),
            // 三段计时（任务卡 O）：进账本保留区 → 面板「首字」列读取。
            firstByteMs,
            firstContentMs,
            firstReasoningMs,
            // 派单延迟（任务卡 Q）：进账本保留区 → 面板 tooltip 读取。
            dispatchMs,
            // 请求来源五字段(2026-12-10):账本保留区 → 面板来源列读取。
            origin: req.requestSource?.origin ?? null,
            purpose: req.requestSource?.purpose ?? null,
            agent: req.requestSource?.agent ?? null,
            conversation: req.requestSource?.conversation ?? null,
            purposeSource: req.requestSource?.purposeSource ?? null,
            promptTokens: usage?.prompt_tokens,
            completionTokens: usage?.completion_tokens,
            cachedTokens: usage?.prompt_tokens_details?.cached_tokens,
          });
          leaseSettled = true;
          // 「实测这个模型不接受 reasoning_effort」的学习结果(2026-10-24 m09328):
          // 本轮是**丢掉参数之后**才成功的 ⇒ 把库里的能力表清空,下次直接不发。
          if (stripReasoningEffort) {
            runtime.onReasoningEffortLearned?.(item.endpoint.provider, item.endpoint.model);
          }
          // ⚠️ **必须 return**:成功收尾后就该结束这次调用。少了这一行,
          // 外层 `for (attempt…)` 会继续下一轮 → 重新 plan/commit/请求上游
          // → 把**第二个完整回答**的 chunk 继续 yield 进同一个客户端流。
          // 实测症状(m06730②):同一个回答重复 4 遍、整轮 latency 变成
          // 单轮的 4 倍(68s / 128s),客户端首 token 看起来「非常慢」,
          // 而日志里的 ttft 只记第一轮 —— 用户看到的高延迟就是这里放大的。
          return;
          } catch (err) {
            // ⚠️ **被直连请求抢占**(m02240):这不是上游故障,是「直连优先级更高,
            // 你让位」。收尾口径与普通失败**完全不同**:
            //   · 端点**没有失败过** → 不记失败、不冷却它(`preempted: true`);
            //   · 也不解除会话粘性(不是「这个端点坏了」);
            //   · 换一档继续(这正是「打断对话并切换模型」)。
            //
            // ⚠️ 必须**先于** `toGatewayError` 判断:被抢占时 err 是 AbortError,
            // 转成错误会落成 `timeout` —— 那会让网关以为「上游超时」,退避
            // 一次再换档,凭空慢一轮。
            if (preemptedBy !== null) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                preempted: true,
                status: 0,
                error: preemptedBy,
                latencyMs: Math.round(performance.now() - t0),
              });
              leaseSettled = true;
              if (firstChunkEmitted) {
                // ⚠️ 已发过字节 → **不能换档**(客户端已经拿到了半个流,换模型
                // 续上会内容重复/错乱,与「已发字节不改投其它端点」同款)。
                // 只能到此为止:流断在这里。
                console.warn(
                  `[as-one] stream preempted after first chunk (${model}): ${preemptedBy}`,
                );
                return;
              }
              // 首块前被抢占 → 换一档继续(不计入失败预算:抢占不是这台机器的错,
              // 退避也没意义 —— 该让位的是**本档**)。
              //
              // ⚠️ 记下被抢占的端点:下一轮**不再选它** —— 直连要的就是这个
              // 位置,选回去只会被再抢一次(反复抢、反复换,直到预算耗尽)。
              preemptedEndpoints.add(item.endpoint.endpointId);
              console.warn(
                `[as-one] preempted by direct request (${model}) ` +
                  `endpoint=${item.endpoint.endpointId}: ${preemptedBy} → 换档`,
              );
              if (endpointAttempt < maxAttempts) {
                continue;
              }
              throw new UpstreamError(
                UpstreamErrorKind.Upstream,
                `被直连请求抢占,且已无更多档位可换:${preemptedBy}`,
                { statusCode: 503 },
              );
            }
            // ⚠️ 2026-12-18 慢端点降级:本轮因**首字节超时**被我们自己 abort
            // (零字节/极慢)→ 除了换档,还要给端点落一次**短冷却**(全局
            // floor 15 分钟),让 auto 后续不再老是先撞它 —— 否则每次都是
            // 「先等 90s 撞 trae、再换别的」,用户仍然慢。timeout 属
            // TRANSIENT 本来不落冷却;这条是「端点确实极慢」的显式降级,
            // 不是瞬时抖动(用户 2026-12-18 定案)。
            let gerr = toGatewayError(err);
            // ⚠️ 2026-12-19 task-15 复核修:判据必须是「**从未收到任何字节**」,
            // 不是「没吐出 chunk」—— 两者不是一回事:
            // - `firstChunkEmitted` 只在**解析出 chunk** 时置位。字节到了却一个
            //   chunk 都不产的形态真实存在:task-11 的 trae 排队保活就是 SSE
            //   注释帧(`: trae queue position=N`),`sseDataPayload` 对注释行
            //   返回 null → 不产 chunk;畸形帧 / 非 data 行同理。字节探针
            //   (tapStreamBytes)见到它们照样置 `sawFirstByte`、照样解除 90s
            //   闸门 —— 上游**活着**,只是这句还没轮到它说话;
            // - 旧判据 `idleTimeoutFired && !firstChunkEmitted` 会把这种
            //   「有字节但没 chunk」在 90s 后判成首字节超时:错误文案谎称
            //   「90s 无任何字节」,还给活着的端点落 15 分钟短冷却 —— 正是
            //   task-11 要消灭的误杀,只是入口从「排队无字节」换成了
            //   「有保活字节但无正文」。
            // `sawFirstByte` 声明在 attempt 开头(与 `idleTimeoutFired` 并列),
            // 直接复用,不在闸门处重复声明。
            const slowFirstByteTimeout = idleTimeoutFired && !sawFirstByte;
            if (slowFirstByteTimeout) {
              gerr = new UpstreamError(
                UpstreamErrorKind.Timeout,
                `首字节超时(${STREAM_FIRST_BYTE_TIMEOUT_MS / 1000}s 无任何字节):${gerr.detail}`,
                { statusCode: 504 },
              );
            }
            // ⚠️ **客户端已自己断开**(m04527):这是本案里 abort 的真正来源。
            // 必须**立刻收手**,理由有三条:
            //   · 换档毫无意义 —— 客户端已经不在了,新请求只是白占上游一个槽位;
            //   · 不能按上游故障记账 —— 端点是被我们主动打断的,它没做错任何事
            //     (`toGatewayError` 会把 AbortError 落成 `timeout`,虽然那是
            //     TRANSIENT 不落冷却,但会白记一次失败);
            //   · 租约必须在这里归还 —— `router.finish` 里的 `ledger.release`
            //     是本 bug 唯一要保的那一步。
            //
            // 口径沿用首块与否:首块已发 = 这次调用是成功的,只是对端不要了;
            // 首块未发 = 记为 0(与 server 侧 `status: 0` 的 client_disconnected
            // 一致),且不换档、不抛错。
            if (clientGone) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                // ⚠️ 打断**既不算成功也不算上游失败**（2026-11-17 用户报「手动打断
                // 会话也会让模型进冷却」）：`ok:false` + `kind:"client_disconnected"`
                // —— `client_disconnected` 已在 `TRANSIENT_KINDS` 里，所以只记账、
                // 不落冷却。以前首块已发时传 `ok: true`，那是**虚假成功**：它会
                // 顺手把端点之前的连续失败与冷却清零，等于用一次「用户按了停止」
                // 洗掉一个真故障的账。
                ok: false,
                status: firstChunkEmitted ? 200 : 0,
                error: "客户端断开",
                kind: "client_disconnected",
                latencyMs: Math.round(performance.now() - t0),
              });
              leaseSettled = true;
              return;
            }
            // 🧯 **上游说装不下 → 直接给用户可执行的错,不重发**(2026-12-02
            // 用户 m18055 定案:「重发也没用」)。/compact 连试三次全红的死路
            // 已实测:压一半重发救不回贴着窗口的请求,只会再吃一次 400。这里只
            // **学**不**重**:把实测被拒的长度记进 `observedCeilings`
            // (`noteContextOverflow`),后续请求发之前就裁到位 —— 学习免费,
            // 重发白烧配额。
            //
            // 背景:上游回 `400 context_length_exceeded`(sensenova 的
            // `deepseek-v4-flash` 更省事,只回裸 `code: 3`),报文 2337 条消息 /
            // 127 万字符。重发压半后照样装不下(实测),所以把 400 换成能读懂的
            // 文案交回客户端:用户知道该 /compact 或新建会话,而不是对着裸
            // `code: 3` 猜。
            //
            // 口径:`voidAttempt` 收尾 —— 端点没做错任何事(是我们发得太长),
            // 只释放租约,不记失败、不冷却、不动粘性。
            // 🪟 端点**实际**输入窗口(声明值与实测值取小):识别「伪装超限」要用它。
            const windowTokens = effectiveWindowTokens(
              item.endpoint.maxInputTokens,
              item.endpoint.endpointId,
            );
            // 🪟 **上游把「装不下」说成「调用失败」**(2026-11-26 tokenrhythm/
            // egg-alpha-003 实测):越线时上游不回 context_length_exceeded,而回
            // 「模型调用失败,请提供 traceId 联系管理员核查」—— 用户看到只
            // 会去联系厂商,永远不知道自己该 /compact。判据见 isMaskedOverflow:
            // 话术像 **且** 请求确实贴着窗口(小请求上的同款文案是上游故障,
            // 那种该换档,不能算超窗)。
            const maskedOverflow =
              !firstChunkEmitted &&
              isMaskedOverflow(gerr.detail, gerr.kind, sentPromptTokens, windowTokens);
            if (maskedOverflow) {
              maskedOverflowNotice = describeMaskedOverflow(sentPromptTokens, windowTokens);
            }
            const overflow =
              !firstChunkEmitted &&
              isContextOverflow(gerr.detail, gerr.kind, sentPromptTokens, windowTokens);
            if (overflow) noteContextOverflow(item.endpoint.endpointId, sentPromptTokens);
            // 🛡️ **11128 渠道校验拦截不罚账号**(2026-11-08,A3)。
            // 调研结论(`TROUBLESHOOTING-11-128.md`):11128 是**请求内容 / 客户端身份**
            // 没过渠道校验,不是账号健康问题 —— 换号换 Key 都不改变结果。给它记一次
            // 端点失败会让这个账号吃 15 分钟冷却,下一个**无关**请求就被无辜拖下水。
            // 所以这一轮按 `voidAttempt` 收尾:只释放租约,不记失败、不冷却、不动粘性。
            const channelReject = !firstChunkEmitted && isWorkbuddyChannelReject(gerr, item.endpoint.protocol);
            // 🔌 **引擎裁决**(2026-12-15 接线,任务卡 §6.1):每供应商重试/冷却
            // 策略对本条失败**一次性**判定 —— 下面的丢参重试、finish 的冷却、
            // failoverDecision 的换挡、trae 续期通知共用同一份裁决,不会两处
            // 各判各的。零配置时所有结论都回落到既有路径(有对照单测锁死)。
            const ed = providerDecisionOf(gerr, item.endpoint.provider, {
              model: item.endpoint.model,
              policies: retryPolicies,
              globalCodes: policy.codes,
            });
            const engineCooldown = engineCooldownOptsOf(ed, gerr, {
              maxHonoredRetryAfterS: limits.maxHonoredRetryAfterS,
            });
            // ⚠️ **上游因为 `reasoning_effort` 拒了 → 丢掉这个参数重试**(用户 m09081)。
            // 网关**不解释**思考档位值:客户端要 `high`,我们原样透传;上游说这个模型
            // 不支持,那就绕开 —— 而不是把 400 交回客户端(那等于网关替上游做产品决策)。
            // ① 只认「文案点名 reasoning」的错(见 `isReasoningEffortRejection`),
            //    不做「所有 400 都摘」的宽判据:400 也可能是消息/工具/图片的真问题,
            //    盲目摘参数只会把真实错误藏起来、再多打一轮上游;
            // ② `voidAttempt: true` —— 这一轮尝试**作废**:只释放租约,不记失败、
            //    不冷却、不动粘性。端点没做错任何事,是参数不对;
            // ③ 只有还有档位/预算可换时才重来;否则原样交出去。
            if (
              !stripReasoningEffort &&
              !firstChunkEmitted &&
              (isReasoningEffortRejection(gerr.detail) ||
                // 🔌 用户规则也能点名丢参重试(action.stripReasoningEffort);
                // 只认「用户规则在场」,零配置时内置规则的等价物就是上面那个
                // detail 判据(见 failoverDecision 的同款 ⚠️)。
                (ed.matchedRule !== null && ed.action.stripReasoningEffort === true))
            ) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                voidAttempt: true,
                status: 0,
                error: `reasoning_effort 不被支持,丢参重试:${gerr.detail}`,
                latencyMs: Math.round(performance.now() - t0),
              });
              leaseSettled = true;
              stripReasoningEffort = true;
              console.warn(
                `[as-one] reasoning_effort rejected (${model}, ${item.endpoint.endpointId}) → 丢参重试: ${gerr.detail}`,
              );
              if (endpointAttempt < maxAttempts) {
                continue;
              }
            }
            router.finish(item, {
              ...(req.requestSource ?? {}),
              leaseId,
              ok: firstChunkEmitted, // 首块已发则不算上游失败(客户端断开属正常)
              // 上下文超窗且压到底仍被拒 / 11128 渠道校验拦截 → 不记失败
              // (见上面的 `overflow` / `channelReject` 说明:端点没做错)。
              voidAttempt: (overflow && !firstChunkEmitted) || channelReject,
              status: firstChunkEmitted ? 200 : httpStatusOf(gerr),
              error: firstChunkEmitted ? undefined : gerr.detail,
              kind: firstChunkEmitted ? undefined : gerr.kind,
              latencyMs: Math.round(performance.now() - t0),
              // ⚠️ 2026-12-18 慢端点降级:首字节超时落**短冷却**(全局 floor
              // 15 分钟),让 auto 不再先撞它 —— 其余失败沿用引擎/全局口径。
              // ⚠️ 2026-12-19 task-15 复核:`slowFirstByteTimeout` 已收窄成
              // 「从未收到任何字节」(判据见 catch 开头),有保活字节的慢上游
              // 不再吃这 15 分钟。
              ...(slowFirstByteTimeout ? { cooldown: "short" } : {}),
              // 🔌 冷却 = 引擎裁决(engineCooldownOptsOf 的三档:网关自造错误 /
              // 用户规则优先 / 无规则回落 Retry-After 现口径)。引擎给 `cooldown`
              // 档位时 `cooldownUntil` 不出现,由 router 按 provider 覆盖/全局 floor
              // 解析;引擎给绝对时刻时(重置文案/Retry-After)标 `"upstream"` ——
              // 上游明说的时刻才有资格压过瞬时故障豁免。
              ...(firstChunkEmitted || overflow || channelReject
                ? {}
                : engineCooldown),
            });
            leaseSettled = true;
            // ⚠️ **凭据类失败 → 通知装配层后台换 key**(用户 m16528)。
            //    这里是**不阻塞**的:换 key 要登录 + 建 key + 等 IAM 传播
            //    (实测 ~8s),原地等会把这次请求的 TTFT 硬拖 8 秒起跳;
            //    而换档去别的账号**立刻**能试。冷却照常落(按 sensenova 的
            //    设置值),后台修好 + 冷却到期 ⇒ 下一跳即用新 key。
            if (
              !firstChunkEmitted &&
              gerr.kind === UpstreamErrorKind.Auth &&
              item.endpoint.provider === "sensenova"
            ) {
              try {
                runtime.onSensenovaKeyInvalid?.(item.endpoint.credentialKey[1]);
              } catch {
                /* 通知失败不影响请求路径 */
              }
            }
            // ⚠️ **trae 凭据提前吊销 → 后台一次性续期**(2026-12-06 用户定案)。
            //    与 sensenova 同一姿态:**不阻塞**(这一次照常落冷却/换档,续期
            //    在后台跑完再把账号冷却解掉),理由见 UpstreamRuntime 的字段注释。
            //    🔌 风控码 4015/4019 排除在外:那两条续期无效、且会加重风控,
            //    只走原有冷却 —— 判据改用引擎裁决 `action.refreshCredential === false`
            //    (内置 trae-risk-control-4015 规则,零配置等价于原 isTraeRiskControl;
            //    用户规则也能用 refreshCredential:false 对别的消息关续期)。
            if (
              !firstChunkEmitted &&
              gerr.kind === UpstreamErrorKind.Auth &&
              item.endpoint.provider === "trae" &&
              ed.action.refreshCredential !== false
            ) {
              try {
                runtime.onTraeAuthExpired?.(item.endpoint.credentialKey[1]);
              } catch {
                /* 通知失败不影响请求路径 */
              }
            }
            if (firstChunkEmitted) {
            // 首块后断流:客户端断开或上游中途错 —— 不再向外抛(网关流已开)。
            console.warn(`[as-one] stream cut after first chunk (${model}): ${gerr.detail}`);
            return;
          }
          // 🧯 **上游把「装不下」说成「调用失败」**(2026-11-26 tokenrhythm/
          // egg-alpha-003 实测):上游越线时不回 context_length_exceeded,而回
          // 「模型调用失败,请提供 traceId 联系管理员核查」—— 那条措辞会把人
          // 送去联系厂商,而真相是「你这请求太长」。这里换成说实话的版本。
          if (maskedOverflowNotice !== null) {
            throw new UpstreamError(
              UpstreamErrorKind.BadRequest,
              maskedOverflowNotice,
              { statusCode: httpStatusOf(gerr) },
            );
          }
          // 🧯 上下文超窗:换哪个成员都一样装不下,不再换档浪费一轮大请求;
          // 把「装不下」说清楚,让用户知道该 /compact 或新建会话,而不是对着
          // 上游的裸 `code: 3` 猜。不重发(2026-12-02 用户 m18055 定案)。
          if (overflow) {
            throw new UpstreamError(
              UpstreamErrorKind.BadRequest,
              `请求超出模型上下文窗口(本次请求 ${sentPromptTokens} tokens)。` +
                `请执行 /compact 或新建会话再试。上游原文:${gerr.detail}`,
              { statusCode: httpStatusOf(gerr) },
            );
          }
          lastError = gerr;
          // 换档:首块前失败 + 判据允许 + 这台还没试过 + 还有次数预算 → 换一档。
          //
          // ⚠️ 判据分**两套**(2026-11-01 用户定案「逻辑模型内失败不报错,直接换
          // 成员模型」):直连真实模型走「错误族 + RetryPolicy 白名单 + 指数退避」;
          // 逻辑模型走「换成员」口径 —— 不看白名单,429 在有别家成员时也换,间隔
          // 短。两套判据都在 `failoverDecision` 里,见其注释。
          //
          // 「已经试过」这一条专门防 timeout / connection(不落冷却)时在同一台上打转。
          const decision = failoverDecision({
            gerr,
            provider: item.endpoint.provider,
            direct: directRequest,
            policy,
            attempt,
            alternativeChannel: hasAlternativeChannel(
              routerChain,
              new Set([...tried].filter((id) => id !== endpointId)),
              item.endpoint.provider,
            ),
            // 🔌 引擎裁决进换挡判定(§6.1:规则显式 retry 终审;网关自造错误硬闸)。
            engineDecision: ed,
            // ⏱️ 429 的退避等待受剩余总预算约束(§2.7):等不起一次「到 p50」
            // 的退避就不重试,交回最后一次错误。0/负预算由上面那道总预算检查
            // 兜底;`requestTimeoutMs()=0`(不设总超时)时传 undefined(不设闸)。
            remainingBudgetS:
              requestTimeoutMs() > 0 ? remainingBudgetS(t0) : undefined,
          });
          // ⏱️ 总预算检查(2026-11-18 用户定案)：预算用完就**不再换档**，
          // 把上一次的真实错误交回去 —— 「返回上一次的报错信息，没有才返回超时」。
          // 连接器内部的同号等待不受这里约束（它自己响应 abort），预算内继续同号同模型重试。
          if (requestTimeoutMs() > 0 && remainingBudgetS(t0) <= 0) {
            // 🧹 2026-12-17 用户定案「如果确实请求了上游,那么返回上游原始报错,
            // 不自造错误」:原样交出 lastError(不再结论化)。
            throw lastError ?? gerr;
          }
          const sameEndpoint429 =
            directRequest && gerr.kind === UpstreamErrorKind.RateLimit;
          // ⚠️ 2026-12-20 可观测性修复:onRequestAttemptFailure 移出 canRetryEndpoint
          // 分支，让 retry:false 的**可重试**上游失败也写尝试日志（之前只记会继续
          // 换档的）。判据用错误 kind：终态失败（bad_request / auth / auth_challenge）
          // 不记（由 completion 记录），可重试失败（rate_limit / upstream / timeout /
          // connection）无论有没有预算/端点可换都记。抢占/客户端断开/超窗/作废等
          // 早退路径已在上方 return/throw，不会到这。
          if (
            gerr.kind === UpstreamErrorKind.RateLimit ||
            gerr.kind === UpstreamErrorKind.Upstream ||
            gerr.kind === UpstreamErrorKind.Timeout ||
            gerr.kind === UpstreamErrorKind.Connection
          ) {
            runtime.onRequestAttemptFailure?.({
              model,
              real_model_id: `${item.endpoint.provider}/${item.endpoint.model}`,
              username: item.endpoint.credentialKey[1],
              stream: true,
              status: httpStatusOf(gerr),
              error_status: gerr.statusCode ?? httpStatusOf(gerr),
              error: gerr.raw?.json ?? gerr.detail,
              error_kind: gerr.kind,
              request_id: requestIdOf(gerr),
              latency_ms: Math.round(performance.now() - t0),
              session_id: typeof req.extra?.session_id === "string" ? req.extra.session_id : null,
              prompt_cache_key: req.prompt_cache_key ?? null,
              origin: req.requestSource?.origin ?? null,
              purpose: req.requestSource?.purpose ?? null,
              agent: req.requestSource?.agent ?? null,
              conversation: req.requestSource?.conversation ?? null,
              purpose_source: req.requestSource?.purposeSource ?? null,
            });
          }
          const canRetryEndpoint =
            decision.allowed &&
            ((sameEndpoint429 && endpointAttempt < maxAttempts) ||
              routerChain.some(
              (it) =>
                !tried.has(it.endpoint.endpointId) &&
                !preemptedEndpoints.has(it.endpoint.endpointId) &&
                (triedAttempts.get(it.endpoint.endpointId) ?? 0) < maxAttempts,
            ) ||
              (gerr.kind === UpstreamErrorKind.Connection &&
                routerChain.some(
                  (it) =>
                    !preemptedEndpoints.has(it.endpoint.endpointId) &&
                    (triedAttempts.get(it.endpoint.endpointId) ?? 0) < maxAttempts,
                )));
          if (canRetryEndpoint) {
            const delayS = decision.delayS;
            console.warn(
              `[as-one] failover ${attempt}/${maxAttempts} model=${model} ` +
                `endpoint=${item.endpoint.endpointId} kind=${gerr.kind} ` +
                `(${directRequest ? "直连" : "逻辑模型换成员"}${sameEndpoint429 ? "/429同端点重试" : ""}): ${gerr.detail} ` +
                `(等待 ${delayS.toFixed(2)}s 后${sameEndpoint429 ? "重试原端点" : "换档"})`,
            );
            // ⚠️ 2026-12-17:直连 429 的「换档」实际是**同一台重试** ——
            // 等过限流窗口后重敲原端点才是正解(会话亲和还指着它,前缀缓存也在它上面)。
            // 若不从 tried 释放,单凭据直连链长 1 时下一轮 plan 会被 tried 全挡 ⇒
            // 还没重试就把 429 交回 DSH(原先专用 429 预算分支里就有这句 delete)。
            if (sameEndpoint429) tried.delete(item.endpoint.endpointId);
            await sleepMs(delayS * 1000, abort.signal);
            // ⚠️ 睡醒复查(2026-12-16 P0-1):客户端在等待期间离开 ⇒ 不再为它
            // 发下一档上游请求(那只是白占上游槽位、白记一次失败)。本档在
            // catch 里已 finish 过,这里不重复 finish;直接按「客户端断开」
            // 收尾 —— 与 server 侧 signal.aborted 的口径一致(首块已发时
            // 流已断在客户端,首块未发时没有任何字节要补)。
            //
            // ⚠️ 2026-12-18:「signal.aborted」有两个来源 —— **客户端断开**
            // 与**我们自己因首字节超时 abort**(idleTimeoutFired)。后者是
            // 端点失败,换档正是要走的路;只有前者才真的收手。用
            // `idleTimeoutFired` 区分,否则首字节超时换档会被这条防御拦死
            // (实测:换档分支根本进不去,错误直接抛给客户端)。
            if (abort.signal.aborted && !idleTimeoutFired) return;
            continue;
          }
          // 🔁 直连 429 的**同端点退避重试**已并入上方通用分支(2026-12-17 用户
          // 定案「移除 429 同端点重试上限,跟随最大重试次数」):不再有独立的
          // `rate_limit_max_retries` 计数,上限就是 `attempt < maxAttempts`。
          // 对 direct + RateLimit,上方分支会把端点从 tried 释放(等够窗口后重敲
          // 同一台);5xx/timeout 仍按普通换档处理,行为不变。
          // 🧹 原样交出最后一次上游错误(不自造结论式文案)。
          throw gerr;
        } finally {
          try {
            scheduler.invalidate();
          } catch {
            /* 缓存失效失败不影响请求结果 */
          }
          // ⚠️ **幂等收尾闸**(2026-12-18):`.return()` 走 return completion,
          // 绕过 catch —— 只有 finally 一定会跑。若 leaseSettled 仍为 false,
          // 说明这次 attempt 的收尾被 `.return()` 绕过了(catch 里一条
          // router.finish 都没执行),租约仍占着,会卡到 600s TTL 被 purge
          // (面板:lease expired (no outcome reported))。
          //
          // 按**客户端断开**口径补一次收尾:`client_disconnected` 已在
          // `TRANSIENT_KINDS` 里,只记账、不冷却(不能让「用户按了停止」把
          // 端点打进冷却)。
          if (!leaseSettled) {
            try {
              router.finish(item, {
                ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                status: 0,
                error: "客户端断开",
                kind: "client_disconnected",
                latencyMs: Math.round(performance.now() - t0),
              });
            } catch {
              /* 收尾异常不能掩盖原始错误/正常返回 */
            }
          }
        }
        }
      },

      async complete(req: UpstreamRequest): Promise<ChatCompletion> {
        const sessionId = sessionOf(req);
        // ⚠️ **缓存路由键优先**(m09081):同 stream() 口径 —— 亲和键取
        // `prompt_cache_key`,没有才回落会话号。
        const affinityKey = affinityKeyOf(req);
        // ⚠️ 图像桥:请求带图且链上看不见图(或图片超上游硬限)时,先把图转成
        // 文字证据再选路 —— 桥接**不阻断**主请求(失败时原样放行)。
        const bridged = await bridgeImagesIfNeeded(req, sessionId ?? "");
        const tried = new Set<string>();
        // ⚠️ **被抢占过的端点**(m02240):同 stream() 口径 —— 抢占是「直连要这个
        // 位置」,选回它只会被再抢一次。换档 = 去**别的**模型。
        const preemptedEndpoints = new Set<string>();
        // ⚠️ 次数上限取自 `RetryPolicy`(同 stream() 口径)。
        const policy = policyOf(!directRequest);
        // 🔧 预算策略(同 stream() 口径:请求开头读一次)。
        const limits = failoverLimitsOf();
        // 🔌 每供应商策略表:请求开头读一次(理由同 stream() 的 retryPolicies)。
        const retryPolicies = runtime.providerRetryPolicies?.() ?? [];
        // 🧹 2026-12-17 用户定案:maxAttempts 直连与逻辑模型统一为
        // `max(策略上限, 链长)`(同 stream() 口径;直连硬顶与 429 专用上限已删)。
        // 逻辑模型按每个凭据独立预算；直连仍兼容既有的全局换档上限。
        const maxAttempts = directRequest
          ? Math.max(1, Math.max(policy.maxAttempts, routerChain.length))
          : 4;
        const triedAttempts = new Map<string, number>();
        // 最后一次上游错误:换档耗尽后原样交出去(all_cooldown 保留原始状态码)。
        let lastError: UpstreamError | null = null;
        let sentPromptTokens = 0;
        // 未校准的原始估算(校准比例用它算,免得越校越偏)。
        let rawPromptTokens = 0;
        // 「上游把装不下说成调用失败」时的诚实提示(2026-11-26);null = 没触发。
        let maskedOverflowNotice: string | null = null;
        // ⚠️ **reasoning_effort 被上游拒过一次就丢掉**(用户 m09081):同 stream() 口径。
        let stripReasoningEffort = false;
        // ⏱️ TTFT 起点(同 stream()):客户端请求进网关的时刻,不随每档重开 ——
        // sensenova 连接器内部的「429 同号硬等」也算客户端等首字的一部分。
        const t0 = performance.now();
        for (let attempt = 1; ; attempt += 1) {
          if (attempt > 1 && sessionId) internalSwitch.noteInternalSwitch(String(sessionId));
          // ⚠️ **已试过的端点不再选**(2026-12-14 用户定案「逻辑模型遇到错误
          // 应该在网关内部换挡,不要直接返回 DSH」):换挡必须真的换到**别的**
          // 端点,而不是在同一台上反复吃同一个错。
          //
          // 旧实现只靠「失败端点进冷却」间接排除,有两个洞:
          //   · 冷却有 `cooldown_floor_s` 时长,**同成员模型的另一个凭据**不受
          //     影响(降级判定按 provider/model,不是按端点)→ 又被选中 → 又吃
          //     同一个 429(实测 workbuddy 6004:凭据 1118 → 凭据「石英的石英块」
          //     → 两次 429 后就把错误交回 DSH,而链上 amdtokenfactory 明明可用);
          //   · 冷却到期后同一端点又能被选回来,长请求里反复打同一台。
          //
          // 这里把 `tried` 显式从链里剔掉(与 `preemptedEndpoints` 同款),
          // 保证每一次尝试都是**一台没试过的端点**;链上真的没有未试端点时
          // plan 返回 null → 走 all_cooldown 出口(交出最后一次上游错误)。
          const exhaustedEndpoints = new Set(
            [...triedAttempts]
              .filter(([, n]) => n >= maxAttempts)
              .map(([id]) => id),
          );
          const available = routerChain.filter(
            (it) =>
              !preemptedEndpoints.has(it.endpoint.endpointId) &&
              !exhaustedEndpoints.has(it.endpoint.endpointId),
          );
          if (
            !directRequest &&
            available.length > 0 &&
            available.every((it) => tried.has(it.endpoint.endpointId))
          ) {
            tried.clear(); // 全部还有预算的端点都试过一轮 → 开新一轮
          }
          const excluded = new Set<string>([
            ...preemptedEndpoints,
            ...(directRequest ? tried : exhaustedEndpoints),
            ...tried,
          ]);
          const plan = router.plan({
            // ⚠️ **被抢占过的端点不再选**(m02240):同 stream() 口径。
            chain: excluded.size === 0
              ? routerChain
              : routerChain.filter((it) => !excluded.has(it.endpoint.endpointId)),
            sessionId: affinityKey,
            // ⚠️ 桥接后消息里已无图 → needs_vision 自然为 false,
            // 选路走普通的非视觉池(同一口径)。
            needsVision: hasVision(bridged.messages),
            // ⚠️ 逻辑模型由 Router.plan 实时健康过滤冷却（ignoreCooldown:false）；
            // 直连保留无视冷却语义（ignoreCooldown:true）—— 冷却只挡后续请求，
            // 不挡「直连的这一次」(m02240)。
            ignoreCooldown: directRequest,
            // 压缩分块会填:块大小按真实模型窗口算,选路就不许挑装不下它的端点。
            minInputTokens: req.minInputTokens,
          });
          const item = plan.item;
          if (!item) throw planErrorOf(plan.reason ?? "", lastError);
          const endpointId = item.endpoint.endpointId;
          const endpointAttempt = (triedAttempts.get(endpointId) ?? 0) + 1;
          triedAttempts.set(endpointId, endpointAttempt);
          tried.add(endpointId);
          // ⚠️ **抢占通知**(m02240):同 stream() 口径 —— 被直连请求挤掉时
          // 打断自己的上游调用,并在收尾时按「抢占」而非「上游失败」记账。
          let preemptedBy: string | null = null;
          const abort = new AbortController();
          // ⚠️ **客户端断开**(m04527):同 stream() 口径 —— 把网关递进来的
          // `req.clientSignal` 接到本轮 controller 上。非流式下客户端放弃时,
          // 上游 fetch 会被立刻打断,租约当场归还;否则要卡到 600s 租期被 purge。
          //
          // 非流式还有一层意义:响应**尚未发出**,如果不打断,这次调用会一路
          // 跑到换档重试(为一个已经不在的客户端白打上游好几个账号)。
          let clientGone = false;
          const clientSignal = req.clientSignal;
          const onClientAbort = () => {
            clientGone = true;
            abort.abort();
          };
          if (clientSignal) {
            if (clientSignal.aborted) {
              clientGone = true;
              abort.abort();
            } else {
              clientSignal.addEventListener("abort", onClientAbort, { once: true });
            }
          }
          // A1:同 stream() 口径 —— 节流在 commit 之前,不占并发租约。
          await reserveWorkbuddySlot(item, abort.signal);
          // ⚠️ 同 stream() 口径(2026-12-16 §6):选路/排队期间客户端已离开
          // ⇒ 不再 commit(否则先占一条没人用的租约,再等 600s TTL 才清)。
          if (abort.signal.aborted) {
            throw new UpstreamError(UpstreamErrorKind.Connection, "客户端断开");
          }
          const leaseId = router.commit(item, {
            logicalName: model,
            sessionId: affinityKey,
            stream: false,
            onPreempt: (reason) => {
              preemptedBy = reason;
              abort.abort();
            },
          });
          // 同 stream() 口径(2026-12-16 §4):已有失败史时交出上一次真实错误。
          if (!leaseId) throw planErrorOf("all_busy", lastError);
          // 本轮实际发出去的思考强度(m09081 + m09328 + m10437,两条闸):
          // ① 被上游拒过一次 → 不带(stripReasoningEffort);
          // ② 按当轮真实模型的**档位表**走统一钳制 —— 表里存的就是上游自己的
          //    拼写(`xhigh`/`light`/`extra_high`…),钳制选中的那行原文直接发,
          //    不做二次翻译;库里没有表(NULL)就一个字段都不发。
          const effortPlan = stripReasoningEffort
            ? undefined
            : resolveReasoningEffort(
                bridged.reasoning_effort,
                runtime.reasoningEffortsOf?.(item.endpoint.provider, item.endpoint.model) ?? null,
                runtime.reasoningAllowsOffOf?.(item.endpoint.provider, item.endpoint.model) ?? null,
              );
          // 「关闭」不是档位,报文里写什么由协议方言决定(openai 口径 = `none`)。
          const wantedEffort =
            effortPlan === undefined
              ? undefined
              : effortPlan.off
                ? offWireValue(item.endpoint.protocol)
                : effortPlan.value;
          const bodyReq: UpstreamRequest = { ...bridged, reasoning_effort: wantedEffort };
          try {
            const protocol = item.endpoint.protocol;
            // A4:`preparePeer` 可能先跑一次**只读自检**(新账号的首个请求)——
            // 命中 11140 时它直接抛错,这次对话请求根本不会发出去。
            const peer = await preparePeer(item, vault, abort.signal);
            const { url, headers, connector, creds } = peer;
            // ⚠️ O1:同上,按当轮成员钳 max_tokens。
            const clamped = clampMaxTokens(
              bridged.maxTokensClient ?? bridged.max_tokens,
              item.endpoint.maxOutputTokens ?? null,
              logicalOutputCapOf(model),
            );
            // 🧯 上下文守卫(同 stream() 口径):发之前先裁到端点预算以内,
            // 量法同样按当轮成员挑(DeepSeek 系走官方 tokenizer)。
            const measured = counterForModel(item.endpoint.provider, item.endpoint.model);
            const fitted = fitForEndpoint(
              bodyReq.messages,
              item.endpoint.maxInputTokens,
              clamped ?? item.endpoint.maxOutputTokens ?? null,
              item.endpoint.endpointId,
              measured,
            );
            // ⚠️ **量的必须是「真正发出去的东西」**(2026-11-26):
            //   ① 工具定义(`tools`)上游**也**计入 prompt_tokens —— 实测
            //      tokenrhythm/egg-alpha-003:10 个 5K 字符的工具定义 = +36,966
            //      tokens。漏算它 = 系统性低估好几万 token = 把必然失败的请求
            //      发出去;
            //   ② 乘上「按上游 usage 校准过的比例」—— 我们系统性低估约 9%
            //      (实测中文 0.826 tok/字 vs 我们算的 0.75)。
            sentPromptTokens = Math.ceil(
              estimateRequestTokens(fitted.messages, bodyReq.tools, measured.count) *
                promptScale(item.endpoint.endpointId),
            );
            // 未校准的原始估算(校准时用这个:拿「真值 ÷ 原始猜测」当比例)。
            rawPromptTokens = estimateRequestTokens(fitted.messages, bodyReq.tools, measured.count);
            if (fitted.changed) {
              console.warn(
                `[as-one] context trim model=${model} endpoint=${item.endpoint.endpointId} ` +
                  `${fitted.counterName} ${fitted.estimatedBefore}→${fitted.estimatedAfter} tokens ` +
                  `(省略 ${fitted.droppedMessages} 条消息 / 截短 ${fitted.compactedToolResults} 条工具结果)`,
              );
            }
            const body = bodyForProtocol(item.endpoint.provider, protocol, { ...bodyReq, messages: fitted.messages, model: item.endpoint.model, max_tokens: clamped }, creds, pluginFamilyForOf(runtime, item.endpoint.provider, protocol, item.endpoint.model));
            // 形状账观测(同 stream() 口径;complete() 走这条)。
            {
              const shape = wireShapeOf(protocol, bodyReq.blocks !== undefined);
              if (shape.family !== "chat") {
                console.debug(`[as-one] wire family=${shape.family} source=${shape.source} crossed=${shape.crossed} protocol=${protocol}`);
              }
            }
            // ⚠️ **复用外层那个 controller**(同 stream() 口径):抢占要中断的
            // 正是它 —— 新建一个的话,抢占只会中断一个没人用的 controller。
            // ⚠️ 时长来自设置项「请求超时时间(秒)」(`real.wait_budget_s`),
            // 0 = 不设超时 → `armConnectTimeout` 返回 null(没有句柄可清)。
            const timer = armConnectTimeout(abort, remainingBudgetS(t0));
            let res: Response;
            try {
              if (protocol === "plugin") {
                // 非流式同 stream 分支：只替换请求出口，响应仍走下游 OpenAI 直读。
                const hooks = runtime.pluginHooksOf?.(item.endpoint.provider);
                if (!hooks) {
                  throw new UpstreamError(
                    UpstreamErrorKind.BadRequest,
                    `[plugin] provider ${item.endpoint.provider} 未加载插件钩子`,
                  );
                }
                const secret = creds.apiKey;
                const account = (await runtime.pluginAccountOf?.(item.endpoint.provider, typeof secret === "string" ? secret : null)) ?? {
                  type: "api",
                  key: typeof secret === "string" ? secret : undefined,
                };
                res = await createPluginFetch({
                  hooks,
                  account,
                  provider: creds,
                  baseURL: item.endpoint.baseUrl ?? undefined,
                  modelMap: runtime.pluginModelMapOf?.(item.endpoint.provider),
                  // 缺口 C：URL 后缀必须按方言拼（同 stream 分支的理由）。
                  family: pluginFamilyForOf(runtime, item.endpoint.provider, protocol, item.endpoint.model),
                  // 缺口 E：同 stream 分支 —— 用这家渠道自己的连接器分类。
                  classifyError: pluginErrorClassifierOf(item.endpoint.provider),
                  // providerId/sessionId 给 chat.headers 钩子（phanthycode 靠它
                  // 生成上游验签必需的会话头，缺了 = 500 空响应）。直连无会话
                  // 用固定占位 —— 上游只要求非空。
                  providerId: item.endpoint.provider,
                  sessionId: sessionId ?? `asone-direct`,
                  fetch: await pluginProxyFetch(),
                })(url, {
                  method: "POST",
                  headers: upstreamHeaders(headers),
                  body: JSON.stringify(body),
                  signal: abort.signal,
                });
              } else {
                // ⚠️ 2026-12-14:codearts 的签名头与 workbuddy 的渠道校验闸门
                // 随插件化删除 —— 两者已走插件路径(createPluginFetch),不再
                // 经过这里。
                res = await httpFetch(url, {
                  method: "POST",
                  headers: upstreamHeaders(headers),
                  body: JSON.stringify(body),
                  signal: abort.signal,
                });
              }
            } finally {
              // `null` = 这一轮没设超时(设置成 0)→ 没有句柄可清。
              if (timer !== null) clearTimeout(timer);
            }
            if (!res.ok) {
              throw await classifyResponse(res, connector);
            }

            let data: ChatCompletion;
            // 插件线族（2026-12-13）：anthropic/responses 族的插件**恒流式**
            // （wire 层定案，见 core/wire），即使 req.stream=false 上游也回 SSE ——
            // 必须先走 SSE 聚合分支，绝不能 `res.json()`（真机实测：
            // phanthycode 非流式请求报 `Unexpected token 'd', "data: {\"ch"...`）。
            // chat 族保持原样（绝大多数插件回普通 JSON）。
            const pluginFamily = pluginFamilyForOf(runtime, item.endpoint.provider, protocol, item.endpoint.model);
            // ⚠️ 2026-12-14:插件 workbuddy 也是**恒 SSE**（原生 buildWorkbuddyBody
            // 硬编码 stream:true，插件 fetch 复刻了这一点）——非流式请求必须走
            // SSE 聚合分支，直接 res.json() 会报
            // `Unexpected token ':', ": heartbeat..."`（真机实测 502）。
            const pluginAlwaysStreams =
              protocol === "plugin" &&
              (pluginFamily !== undefined && pluginFamily !== "chat" ||
                item.endpoint.provider === "workbuddy");
            const pluginStreamsEvenWhenAsked = pluginAlwaysStreams;
            if ((protocol === "openai" || protocol === "plugin") && !req.stream && !pluginStreamsEvenWhenAsked) {
              // OpenAI 兼容:非流式直接读 JSON。
              // ⚠️ 2026-12-14:workbuddy 已插件化 —— 它恒走 SSE,被上面的
              // pluginAlwaysStreams 排除在本分支之外（原先靠 protocol!=='workbuddy'
              // 隐式落到 else 分支聚合）。
              // codearts 分支判据随插件化删除(它已不是独立 protocol)。
              // 2026-10-31 之前这里带着 `!isWorkbuddyGateFamily(...)`,那是「按名字
              // 放宽」时期的补丁(名字带 wb 的 provider 被套了 workbuddy 报文);
              // 判据收回 protocol 之后,条件恒真,已删。
              data = (await res.json()) as ChatCompletion;
              // ⚠️ **非流式零内容判定**(2026-12-01,与 stream() 同口径):
              // 上游 200 但 usage 缺失且 message 无内容/思考/工具调用 —— 按上游
              // 故障抛,落进 catch 走 noteFailure + failoverDecision。
              // **不**加在 else(SSE 聚合)分支:aggregateCompletion 对空流会合成
              // content:null + stop 的「合法空答」,与真·空答无法区分,误伤正常
              // 零输出。
              const firstChoice = data?.choices?.[0];
              const msg = firstChoice?.message as
                | { content?: unknown; reasoning_content?: unknown; tool_calls?: unknown }
                | undefined;
              const hasAnyContent =
                (typeof msg?.content === "string" && msg.content !== "") ||
                (typeof msg?.reasoning_content === "string" && msg.reasoning_content !== "") ||
                (Array.isArray(msg?.tool_calls) && msg.tool_calls.length > 0);
              if (data?.usage == null && !hasAnyContent) {
                throw new UpstreamError(
                  UpstreamErrorKind.Upstream,
                  `上游 200 但未返回任何内容(${item.endpoint.provider}/${item.endpoint.model})`,
                  { statusCode: 502 },
                );
              }
            } else {
              // trae/workbuddy/sensenova 恒走 SSE(请求体已置 stream:true,
              // 因此:非流式在内部聚合同一条解析路径)。
              const completionId = completionIdOf();
              const created = createdOf();
              // ⚠️ 非流式聚合读的是**同一条 SSE 流** —— 它同样可能挂在
              // `await reader.read()` 上(上游说完不关 socket)。连接超时在拿到
              // 响应头时就清掉了,这里必须自己另起一根空闲计时器,否则租约
              // 同样不释放(与 stream() 同款缺陷、同款修法)。
              // 首字节阶段同样用短闸(2026-12-18):非流式聚合对「200 但永远
              // 零字节」没有别的信号可等 —— 挂满 90s 就 abort,落 catch 换档。
              let sawFirstByte = false;
              let idleTimer: ReturnType<typeof setTimeout> | null = armStreamIdleTimeout(
                abort,
                STREAM_FIRST_BYTE_TIMEOUT_MS,
              );
              try {
                const tapped = tapStreamBytes(res.body!, () => {
                  if (!sawFirstByte) {
                    sawFirstByte = true;
                    idleTimer = resetStreamIdleTimeout(idleTimer, abort, STREAM_IDLE_TIMEOUT_MS);
                    return;
                  }
                  idleTimer = resetStreamIdleTimeout(idleTimer, abort);
                });
                const chunks = iterUpstreamChunks(tapped, wireProtocolOf(protocol), { completionId, created, model: req.model }, item.endpoint.provider, pluginFamilyForOf(runtime, item.endpoint.provider, protocol, item.endpoint.model));
                data = await aggregateCompletion(chunks, { model: req.model, completionId, created });
              } finally {
                if (idleTimer !== null) clearTimeout(idleTimer);
              }
            }
            // 🧮 **按上游口径校准估算**(2026-11-26):同 stream() 口径。
            if (data.usage?.prompt_tokens) {
              notePromptUsage(item.endpoint.endpointId, rawPromptTokens, data.usage.prompt_tokens);
            }
            router.finish(item, {
              ...(req.requestSource ?? {}),
              leaseId,
              ok: true,
              status: 200,
              latencyMs: Math.round(performance.now() - t0),
              // 请求来源五字段(2026-12-10):非流式同样进账本/面板。
              origin: req.requestSource?.origin ?? null,
              purpose: req.requestSource?.purpose ?? null,
              agent: req.requestSource?.agent ?? null,
              conversation: req.requestSource?.conversation ?? null,
              purposeSource: req.requestSource?.purposeSource ?? null,
              promptTokens: data.usage?.prompt_tokens,
              completionTokens: data.usage?.completion_tokens,
              cachedTokens: data.usage?.prompt_tokens_details?.cached_tokens,
            });
            if (stripReasoningEffort) {
              runtime.onReasoningEffortLearned?.(item.endpoint.provider, item.endpoint.model);
            }
            return data;
          } catch (err) {
            // ⚠️ **被直连请求抢占**(m02240):同 stream() 口径 —— 不是上游故障,
            // 不记端点失败、不冷却它,换一档继续。
            // ⚠️ 必须先于 `toGatewayError`:被抢占时 err 是 AbortError,转成
            // 错误会落成 `timeout`,凭空多退避一轮。
            if (preemptedBy !== null) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                preempted: true,
                status: 0,
                error: preemptedBy,
                latencyMs: Math.round(performance.now() - t0),
              });
              // ⚠️ 记下被抢占的端点:下一轮不再选它(同 stream() 口径)。
              preemptedEndpoints.add(item.endpoint.endpointId);
              console.warn(
                `[as-one] preempted by direct request (${model}) ` +
                  `endpoint=${item.endpoint.endpointId}: ${preemptedBy} → 换档`,
              );
              if (endpointAttempt < maxAttempts) {
                continue;
              }
              throw new UpstreamError(
                UpstreamErrorKind.Upstream,
                `被直连请求抢占,且已无更多档位可换:${preemptedBy}`,
                { statusCode: 503 },
              );
            }
            // ⚠️ **客户端已自己断开**(m04527):同 stream() 口径 —— 立刻收手,
            // 不换档(客户端不在了,换档只是白占上游槽位),租约在此归还。
            // 抛 `client_disconnected` 让 server 侧按断连记账(status 0)。
            if (clientGone) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                status: 0,
                error: "客户端断开",
                kind: "client_disconnected",
                latencyMs: Math.round(performance.now() - t0),
              });
              throw new UpstreamError(UpstreamErrorKind.Connection, "客户端断开");
            }
            const gerr = toGatewayError(err);
            // 🧯 **上游说装不下 → 直接给用户可执行的错,不重发**(2026-12-02
            // 用户 m18055 定案,同 stream() 口径:压一半重发救不回贴着窗口的
            // 请求)。这里只**学**不**重**:`noteContextOverflow` 把实测被拒的
            // 长度记进 `observedCeilings`,后续请求发之前就裁到位。
            // 非流式这一路主要是 `/compact` 之类的聚合请求,同样是「压缩上下文
            // 反而被上下文长度打死」的重灾区。
            // 🪟 端点**实际**输入窗口(声明值与实测值取小):同 stream() 口径。
            const windowTokens = effectiveWindowTokens(
              item.endpoint.maxInputTokens,
              item.endpoint.endpointId,
            );
            // 🪟 **上游把「装不下」说成「调用失败」**(2026-11-26):同 stream() 口径。
            const maskedOverflow = isMaskedOverflow(
              gerr.detail,
              gerr.kind,
              sentPromptTokens,
              windowTokens,
            );
            if (maskedOverflow) {
              maskedOverflowNotice = describeMaskedOverflow(sentPromptTokens, windowTokens);
            }
            const overflow = isContextOverflow(
              gerr.detail,
              gerr.kind,
              sentPromptTokens,
              windowTokens,
            );
            if (overflow) noteContextOverflow(item.endpoint.endpointId, sentPromptTokens);
            // 🛡️ 11128 渠道校验拦截不罚账号(同 stream() 口径,见那里的说明)。
            const channelReject = isWorkbuddyChannelReject(gerr, item.endpoint.protocol);
            // 🔌 引擎裁决(同 stream() 口径):一次判定,丢参/冷却/换挡/续期共用。
            const ed = providerDecisionOf(gerr, item.endpoint.provider, {
              model: item.endpoint.model,
              policies: retryPolicies,
              globalCodes: policy.codes,
            });
            const engineCooldown = engineCooldownOptsOf(ed, gerr, {
              maxHonoredRetryAfterS: limits.maxHonoredRetryAfterS,
            });
            // ⚠️ **上游因为 `reasoning_effort` 拒了 → 丢掉这个参数重试**(用户 m09081,
            // 同 stream() 口径)。判据只认「文案点名 reasoning」的错,不做宽判据;
            // 本轮尝试作废(`voidAttempt`),端点没做错任何事 —— 是参数不对。
            if (
              !stripReasoningEffort &&
              (isReasoningEffortRejection(gerr.detail) ||
                (ed.matchedRule !== null && ed.action.stripReasoningEffort === true))
            ) {
              router.finish(item, {
              ...(req.requestSource ?? {}),
                leaseId,
                ok: false,
                voidAttempt: true,
                status: 0,
                error: `reasoning_effort 不被支持,丢参重试:${gerr.detail}`,
                latencyMs: Math.round(performance.now() - t0),
              });
              stripReasoningEffort = true;
              console.warn(
                `[as-one] reasoning_effort rejected (${model}, ${item.endpoint.endpointId}) → 丢参重试: ${gerr.detail}`,
              );
              if (endpointAttempt < maxAttempts) {
                continue;
              }
            }
            router.finish(item, {
              ...(req.requestSource ?? {}),
              leaseId,
              ok: false,
              // 上下文超窗压到底仍被拒 / 11128 渠道校验拦截 → 不记失败
              // (端点没做错:前者是我们发得太长,后者是内容没过渠道校验)。
              voidAttempt: overflow || channelReject,
              status: httpStatusOf(gerr),
              error: gerr.detail,
              kind: gerr.kind,
              latencyMs: Math.round(performance.now() - t0),
              // 🔌 冷却 = 引擎裁决(三档与 stream() 同口径:网关自造错误 /
              // 用户规则优先 / 无规则回落 Retry-After 现口径)。
              ...(overflow || channelReject ? {} : engineCooldown),
            });
            // ⚠️ 与 stream() 同口径:凭据类失败 → 后台换 key(不阻塞)。
            if (gerr.kind === UpstreamErrorKind.Auth && item.endpoint.provider === "sensenova") {
              try {
                runtime.onSensenovaKeyInvalid?.(item.endpoint.credentialKey[1]);
              } catch {
                /* 通知失败不影响请求路径 */
              }
            }
            // ⚠️ 与 stream() 同口径:trae 凭据提前吊销 → 后台一次性续期(不阻塞,
            // 风控码 4015/4019 经引擎裁决 refreshCredential:false 排除)。
            if (
              gerr.kind === UpstreamErrorKind.Auth &&
              item.endpoint.provider === "trae" &&
              ed.action.refreshCredential !== false
            ) {
              try {
                runtime.onTraeAuthExpired?.(item.endpoint.credentialKey[1]);
              } catch {
                /* 通知失败不影响请求路径 */
              }
            }
            // 🧯 **上游把「装不下」说成「调用失败」**(2026-11-26):同 stream() 口径。
            if (maskedOverflowNotice !== null) {
              throw new UpstreamError(
                UpstreamErrorKind.BadRequest,
                maskedOverflowNotice,
                { statusCode: httpStatusOf(gerr) },
              );
            }
            // 🧯 同 stream() 口径:上下文超窗 → 不换档、不重发,直接给出
            // 能读懂的错(原始是裸 code 3 / context_length_exceeded)。
            if (overflow) {
              throw new UpstreamError(
                UpstreamErrorKind.BadRequest,
                `请求超出模型上下文窗口(本次请求 ${sentPromptTokens} tokens)。` +
                  `请执行 /compact 或新建会话再试。上游原文:${gerr.detail}`,
                { statusCode: httpStatusOf(gerr) },
              );
            }
            lastError = gerr;
            // 换档(同 stream() 口径,两套判据见 `failoverDecision`)。
            const decision = failoverDecision({
              gerr,
              provider: item.endpoint.provider,
              direct: directRequest,
              policy,
              attempt,
              alternativeChannel: hasAlternativeChannel(
                routerChain,
                new Set([...tried].filter((id) => id !== endpointId || (triedAttempts.get(id) ?? 0) < maxAttempts)),
                item.endpoint.provider,
              ),
              // 🔌 引擎裁决进换挡判定(§6.1:规则显式 retry 终审;网关自造错误硬闸)。
              engineDecision: ed,
              // ⏱️ 429 的退避等待受剩余总预算约束(§2.7,同 stream() 口径)。
              remainingBudgetS:
                requestTimeoutMs() > 0 ? remainingBudgetS(t0) : undefined,
            });
          // ⏱️ 总预算检查(2026-11-18 用户定案)：预算用完就**不再换档**，
          // 把上一次的真实错误交回去 —— 「返回上一次的报错信息，没有才返回超时」。
          // 连接器内部的同号等待不受这里约束（它自己响应 abort），预算内继续同号同模型重试。
          if (requestTimeoutMs() > 0 && remainingBudgetS(t0) <= 0) {
            // 🧹 2026-12-17:原样交出 lastError(不自造结论式文案)。
            throw lastError ?? gerr;
          }
            const sameEndpoint429 =
              directRequest && gerr.kind === UpstreamErrorKind.RateLimit;
            // ⚠️ 2026-12-20 可观测性修复:onRequestAttemptFailure 移出 canRetryEndpoint
            // 分支，让 retry:false 的**可重试**上游失败也写尝试日志（之前只记会继续
            // 换档的）。判据用错误 kind：终态失败（bad_request / auth / auth_challenge）
            // 不记（由 completion 记录），可重试失败（rate_limit / upstream / timeout /
            // connection）无论有没有预算/端点可换都记。抢占/客户端断开/超窗/作废等
            // 早退路径已在上方 return/throw，不会到这。
            if (
              gerr.kind === UpstreamErrorKind.RateLimit ||
              gerr.kind === UpstreamErrorKind.Upstream ||
              gerr.kind === UpstreamErrorKind.Timeout ||
              gerr.kind === UpstreamErrorKind.Connection
            ) {
              runtime.onRequestAttemptFailure?.({
                model,
                real_model_id: `${item.endpoint.provider}/${item.endpoint.model}`,
                username: item.endpoint.credentialKey[1],
                stream: false,
                status: httpStatusOf(gerr),
                error_status: gerr.statusCode ?? httpStatusOf(gerr),
                error: gerr.raw?.json ?? gerr.detail,
                error_kind: gerr.kind,
                request_id: requestIdOf(gerr),
                latency_ms: Math.round(performance.now() - t0),
                session_id: typeof req.extra?.session_id === "string" ? req.extra.session_id : null,
                prompt_cache_key: req.prompt_cache_key ?? null,
                origin: req.requestSource?.origin ?? null,
                purpose: req.requestSource?.purpose ?? null,
                agent: req.requestSource?.agent ?? null,
                conversation: req.requestSource?.conversation ?? null,
                purpose_source: req.requestSource?.purposeSource ?? null,
              });
            }
            const canRetryEndpoint =
              decision.allowed &&
              ((sameEndpoint429 && endpointAttempt < maxAttempts) ||
                routerChain.some(
                (it) =>
                  !tried.has(it.endpoint.endpointId) &&
                  !preemptedEndpoints.has(it.endpoint.endpointId) &&
                  (triedAttempts.get(it.endpoint.endpointId) ?? 0) < maxAttempts,
              ) ||
                (gerr.kind === UpstreamErrorKind.Connection &&
                  routerChain.some(
                    (it) =>
                      !preemptedEndpoints.has(it.endpoint.endpointId) &&
                      (triedAttempts.get(it.endpoint.endpointId) ?? 0) < maxAttempts,
                  )));
            if (canRetryEndpoint) {
              const delayS = decision.delayS;
              console.warn(
                `[as-one] failover ${attempt}/${maxAttempts} model=${model} ` +
                  `endpoint=${item.endpoint.endpointId} kind=${gerr.kind} ` +
                  `(${directRequest ? "直连" : "逻辑模型换成员"}${sameEndpoint429 ? "/429同端点重试" : ""}): ${gerr.detail} ` +
                  `(等待 ${delayS.toFixed(2)}s 后${sameEndpoint429 ? "重试原端点" : "换档"})`,
              );
              // 同 stream():直连 429 的实际处置是「等窗口后重敲同一台」——
              // 从 tried 释放,下一轮 plan 才不会再选到空链(单凭据直连链长 1)。
              if (sameEndpoint429) tried.delete(item.endpoint.endpointId);
              await sleepMs(delayS * 1000, abort.signal);
              // 同 stream() 口径:客户端在等待期间离开 ⇒ 不再为它发下一档。
              if (abort.signal.aborted) {
                throw new UpstreamError(UpstreamErrorKind.Connection, "客户端断开");
              }
              continue;
            }
            // 🔁 直连 429 的同端点重试已并入上方通用分支(2026-12-17 用户定案:
            // 移除 429 专用上限,跟随 max(策略上限, 链长));不再有独立计数。
            // 🧹 原样交出最后一次上游错误(不自造结论式文案)。
            throw gerr;
          } finally {
            try {
              scheduler.invalidate();
            } catch {
              /* 忽略 */
            }
            // ⚠️ **不需要 stream() 的幂等收尾闸**(2026-12-18):
            // 非流式无 `.return()` 路径 —— complete() 是普通 async 函数,不是
            // 生成器,消费方没有 `iterator.return?.()` 可调;`catch` 一定会跑
            // (正常 return 的出口 `return data` 在 router.finish 之后,失败
            // 出口全在 catch 里 finish 后才 return/throw/continue),不存在
            // 「finally 跑了但 catch 没跑」的绕行路径,不为对称硬加闸。
          }
        }
      },

      // 真实模型直连判 404 用;阶段一统一返回 undefined(未知)。
      hasModel(): boolean | undefined {
        return undefined;
      },
    };
  };
}

// ── 内部工具 ─────────────────────────────────────────────────────────────




















/* ── 上游 SSE 解析(按协议) ─────────────────────────────────────────────── */
