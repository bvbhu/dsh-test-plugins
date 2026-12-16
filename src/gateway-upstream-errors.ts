/**
 * 上游错误归类与冷却 —— 从 gateway-upstream.ts 拆出(重构第八刀)。
 *
 * 职责:上游抛出来的东西(HTTP 状态、各家错误体、网络异常)统一收口成
 * {@link UpstreamError},并算出要不要冷却、冷却多久、能不能换档。
 */

import {
  UpstreamError,
  UpstreamErrorKind,
  type Upstream,
} from "@as-one/core/src/gateway/types.js";
import { isStickyNoSwitchProvider } from "@as-one/core/src/scheduler/sticky.js";
import type { RetryPolicy } from "@as-one/core/src/scheduler/backoff.js";
import { isChannelRejectDetail } from "@as-one/core/src/connectors/workbuddy-gate.js";
// 每供应商重试/冷却策略引擎(2026-12-15 接线,任务卡 §3.4/§6.1):
// 消息级规则的裁决从这里进入网关 —— failoverDecision(换挡)与
// router.finish(冷却)各消费一半。
import {
  decideRetry,
  failureMessageOf,
  isGatewaySelfError,
  parseResetEpochFromMessage,
  type CooldownChoice,
  type CompiledProviderRetryPolicy,
  type RetryDecision,
} from "@as-one/core/src/scheduler/retry-policy.js";

/**
 * 连接器错误 kind → 网关错误 kind。
 *
 * ⚠️ `pool_saturated` / `pool_exhausted` 映射到 **RateLimit(429)** 而不是
 * Upstream(502)(2026-10-24 用户定案 m08405):这两个 kind 都是**上游 429
 * (tpm/rpm 超限)** 的收口结论,只是「换号是否有用」的判断不同。
 * - 映射成 Upstream(502)会丢 429 语义:面板显示 502、重试策略按 502 走;
 * - 映射成 RateLimit(429)后:sensenova 的 tpm/rpm 超限**照常参与设置里的
 *   重试策略**(`retry.codes` 含 429),并保留「退避后重试」的语义。
 */
export const CONNECTOR_KIND_TO_GATEWAY: Record<string, import("@as-one/core/src/gateway/types.js").UpstreamErrorKindName> = {
  rate_limit: UpstreamErrorKind.RateLimit,
  auth: UpstreamErrorKind.Auth,
  auth_challenge: UpstreamErrorKind.AuthChallenge,
  upstream: UpstreamErrorKind.Upstream,
  bad_request: UpstreamErrorKind.BadRequest,
  timeout: UpstreamErrorKind.Timeout,
  connection: UpstreamErrorKind.Connection,
  pool_saturated: UpstreamErrorKind.RateLimit,
  pool_exhausted: UpstreamErrorKind.RateLimit,
  // 额度耗尽**不能**映射成 RateLimit:粘性供应商(sensenova)对 RateLimit 的规则是
  // 「同号有界硬等、不换档」,而额度耗尽必须换账号才有意义。
  quota_exhausted: UpstreamErrorKind.QuotaExhausted,
};

/**
 * 上游业务码 11140(WorkBuddy「账号存在异常行为,已被限制使用」)。
 *
 * ⚠️ 判据是 `detail` 里的 `code 11140`,因为 `classify_workbuddy_error`(core 纯函数)
 * 已经把这个码写进了 message —— 它必须保持纯函数,不该为了网关多一个字段。
 * 边界匹配:111401 / 1114000 不算。
 *
 * 语义:**账号级终态**。看到它必须立刻停手(用户的定案是物理删除凭据 + 熔断渠道,
 * 见 `workbuddy-breaker.ts`),所以它既**不重试**、也**不换号/换成员** ——
 * 换号继续打同一台设备正是「设备指纹连坐」的触发条件
 * (`workbuddy2api-hub` `note_restricted` 原文)。
 */
export function isWorkbuddyBanError(err: Pick<UpstreamError, "detail">): boolean {
  return /(?<!\d)11140(?!\d)/.test(err.detail);
}

/**
 * 这次失败是不是「11128 渠道校验拦截」—— **不是账号的错**。
 *
 * 调研结论(`TROUBLESHOOTING-11-128.md`):11128 是**请求内容/客户端身份**没过
 * 渠道校验,换账号换 Key 都不改变结果。所以:
 * - 不换号(`canFailover` 早就按 bad_request 挡住了);
 * - **也不该罚这个端点的健康记录** —— 计一次失败会让这个账号吃 15 分钟冷却,
 *   那等于「内容不合规」把账号打进冷宫,下一个无关请求反而无端失败。
 *
 * 判据只对 **protocol=workbuddy** 的端点生效(闸门/线格式都由它决定),
 * 别的渠道出现同样的字面量只当普通文本。
 */
export function isWorkbuddyChannelReject(err: UpstreamError, protocol: string): boolean {
  if (protocol !== "workbuddy") return false;
  if (err.kind !== UpstreamErrorKind.BadRequest) return false;
  return isChannelRejectDetail(err.detail);
}

/**
 * trae 的**风控码 `4015` / `4019`** —— 命中它「不刷新凭据、不重放」(2026-12-06)。
 *
 * 依据 `shuishuipingan/trae2api-hub` 的口径:普通 401/403 才走「刷新凭据 → 重试/
 * 换号」,而 `4015` / `4019` 是**风控**(请求行为被判异常),刷新凭据既无效、又会
 * 把风控触发得更勤 —— 那边对它们只做冷却/换号。
 *
 * ⚠️ **为什么要连 `raw` 一起看**:trae 连接器的 `classifyError` 在 HTTP 401/403 时
 * 只给一句「认证失败」(`core/connectors/trae.ts:586`),上游 body 留在 `raw` 里
 * 而**不在 `detail` 里**(`detail` 优先取连接器 message,见
 * `gateway-upstream-peers.ts` 的 `classifyResponse`)。只看 `detail` 会漏判,
 * 于是「风控被当成凭据失效」→ 白续期一次 + 加重风控。
 *
 * 判据只对 **provider = trae** 的端点有意义(调用方自己闸门);别的渠道出现同样
 * 字面量只当普通文本。边界匹配:`40151` / `140159` 不算。
 */
export function isTraeRiskControl(err: UpstreamError): boolean {
  if (/(?<!\d)401[59](?!\d)/.test(err.detail)) return true;
  const rawText = err.raw?.text;
  return typeof rawText === "string" && /(?<!\d)401[59](?!\d)/.test(rawText);
}

/**
 * 上游给的 `Retry-After` **最多认多久**(秒)—— 对齐
 * `MAX_HONORED_RETRY_AFTER_S = 86400`(一天)。
 *
 * ⚠️ 必须封顶:上游偶尔会回 `retry_after: 604800`(一周)甚至一个荒谬的大数,
 * 照抄等于把这个端点单方面下线到「用户以为坏了」。超过一天的,一律按一天算。
 *
 * 🔧 2026-12-15 起暴露成设置项 `retry.max_honored_retry_after_s`(用户定案
 * 「任何策略都必须在配置中体现」):本常量降级为**零配置缺省**,由网关装配层
 * 读设置后经 {@link engineCooldownOptsOf} 的参数传入 —— 未注入/缺省时逐字
 * 等于本值,行为不变。封顶**本身**是不变量(必须有),变的只是顶多高。
 */
export const MAX_HONORED_RETRY_AFTER_S = 86_400;

/**
 * 上游错误 → **绝对**冷却截止时刻(epoch 秒)。
 *
 * 上游给了 `retry_after`(clawbrain 的 503 body、OpenAI 的 `Retry-After` 头)
 * 就按它算 —— 这就是「**优先按上游给出的时间**」:上游明说「30 秒后重试」,
 * 就没有理由拿全局 15 分钟熔断去压它。没给 → `undefined`,调用方回落
 * router 的 provider 覆盖 / 全局 floor(见 `CooldownHint` 的优先级)。
 *
 * ⚠️ **瞬时故障也照算**(2026-11-23 用户 m03723 定案为折中口径):这里返回的
 * 时刻一律标 `untilSource: "upstream"`(见调用点),而 `noteFailure` 的瞬时豁免
 * 只压得过**网关自己推算**的时刻,压不过上游明确给的 —— 上游都明说「到 X
 * 之前别来」了,就没有「这是瞬时抖动」的解释空间。所以不能在这里按 kind
 * 提前返回 `undefined`,否则会把上游的权威值悄悄丢掉。
 *
 * ⚠️ **`resetAt` 优先于 `retryAfter`**(2026-12-15 用户报「sensenova 额度耗尽
 * 的信息有没有附带重置时间」):`resetAt` 是**绝对时刻**(连接器真读到的额度
 * 窗口重置点,来自 `x-as-one-reset-at`),比「时长 + now」的推算精确得多 ——
 * 两者同时存在时用绝对时刻(它就是「冷到几点」本身)。
 * ⚠️ 已经在过去的 `resetAt` 一律当「没给」:过期的时刻没有意义,让网关按
 * 自己的冷却算(它知道「现在」)。
 *
 * @param maxHonoredRetryAfterS 上游 `Retry-After` 的封顶(秒,设置项
 *   `retry.max_honored_retry_after_s`);缺省 = {@link MAX_HONORED_RETRY_AFTER_S}
 *   —— 纯函数不读库,设置由调用方(gateway-upstream 装配层)读好递进来。
 */
export function cooldownUntilOf(
  gerr: UpstreamError,
  maxHonoredRetryAfterS: number = MAX_HONORED_RETRY_AFTER_S,
): number | undefined {
  // ⚠️ **绝对恢复时刻优先**（见上方说明）：它是「冷到几点」本身，不需要推算。
  if (typeof gerr.resetAt === "number" && Number.isFinite(gerr.resetAt) && gerr.resetAt > 0) {
    const nowSec = Date.now() / 1000;
    if (gerr.resetAt > nowSec) return gerr.resetAt;
  }
  if (gerr.retryAfter === undefined) return undefined;
  const secs = Number(gerr.retryAfter);
  if (!Number.isFinite(secs) || secs < 0) return undefined;
  const cap = Number.isFinite(maxHonoredRetryAfterS) && maxHonoredRetryAfterS >= 0
    ? maxHonoredRetryAfterS
    : MAX_HONORED_RETRY_AFTER_S;
  return Date.now() / 1000 + Math.min(secs, cap);
}

/**
 * 哪些失败**不值得换档**(对齐 `_REQUEST_LEVEL_KINDS`)。
 *
 * - `bad_request`:请求本身有问题(参数错 / 上下文超限),换成员必然同样失败;
 * - `auth_challenge`:验证码类,要人介入,换号只是把风控触发得更勤。
 *
 * ⚠️ 这是**第一层**判据;第二层是 `RetryPolicy.shouldRetry`(可重试白名单 +
 * `retryable` 显式否决 + reset_deadline 远期否决)。两层都过才换档。
 *
 * ⚠️ 第三层(2026-10-30):**「粘性期间不换号」一族**(sensenova)的限流
 * 失败**不换档**。换档会重新 plan,而重新 plan 在「同模型多账号」的链上必然
 * 落到另一个账号端点 —— 等于绕过了连接器与 planner 两层的「不换号」约定。
 * 正确形态是把这个 429(带 `Retry-After`)原样交给客户端:会话粘性期内重试
 * 仍然是同一个账号。`auth`/`bad_request` 仍按原口径判(凭据坏了换号才有意义)。
 *
 * 🔒 **为什么不暴露成设置项**(2026-12-15 策略可配置化审计定案):
 * 族挡是**安全闸**而不是偏好 —— 把它交给配置等于允许「确定失败的请求
 * 反复换档烧光所有账号」(bad_request 换 N 台 = N 次必败调用);而且用户真想
 * 按消息放行换档时,已有**供应商规则**这条正道(`retry.provider_policies`
 * 的 `retry:true` 终审,见 {@link canFailoverByRule}),不需要动兜底族挡。
 * 同理保持不可配置的还有 `isWorkbuddyBanError`(11140 设备指纹连坐)与
 * 粘性供应商 429 不换号(渠道纪律)—— 见 canFailoverByRule 注释。
 */
export function canFailover(gerr: UpstreamError, provider?: string): boolean {
  // ⚠️ 账号级封禁(11140)**任何情况下都不换档**(2026-11-08 用户定案):
  // 直连路径上 `auth.retryable=false` 本来就会让 `RetryPolicy.shouldRetry` 否决,
  // 但这里显式再挡一次 —— 白名单是**设置项**(`retry.codes` 可被改成含 auth/401),
  // 一旦用户把 auth 加进可重试码,封号处理就会退化成「换号继续打」。
  if (isWorkbuddyBanError(gerr)) return false;
  if (
    isStickyNoSwitchProvider(provider) &&
    gerr.kind === UpstreamErrorKind.RateLimit
  ) {
    return false;
  }
  return gerr.kind !== UpstreamErrorKind.BadRequest && gerr.kind !== UpstreamErrorKind.AuthChallenge;
}

/**
 * **逻辑模型**(抽象模型:auto / free / 用户自建的档链)的成员换档判据 ——
 * 2026-11-01 用户定案:「逻辑模型内出现错误自动切换模型,失败时不报错,
 * 直接换成员模型」。
 *
 * 与 {@link canFailover} 的差别只有两条,但都关键:
 *
 * 1. **不受 `RetryPolicy` 白名单约束**。直连真实模型的换档是「换一把钥匙」,
 *    值不值得试取决于错误码(`retry.codes`);逻辑模型的换档是「换一个**模型**」
 *    —— 成员之间连厂商都不同,上一台的 401(`retryable=false`)只说明**那一把
 *    钥匙坏了**,下一台完全可能正常。用错误码白名单去否决换成员,等于把
 *    「链上还有 5 个健康成员」这种情况也判成整体失败。
 * 2. **粘性供应商的 429 在「链上还有别家成员没试」时允许换档**。
 *    {@link isStickyNoSwitchProvider} 的语义是「换**账号**没意义」;而这里换的是
 *    **成员模型**,可能根本是另一个渠道。
 *
 * ⚠️ **2026-12-14 用户定案(全面放宽)**：「逻辑模型遇到任何错误都应该先换挡/
 * 重试」。原实现有两类错误直接判 `false`,于是错误原样落回 DSH:
 *   · `bad_request`(4xx)—— 但 4xx 里混着「这一家没额度了」(402 积分不足、
 *     WorkRally `insufficient_quota`),换一家完全可能好;
 *   · 限流在「链上只剩同一家成员」时被收窄 —— workbuddy `code 6004` 就这样
 *     连吃两次后把错误交回 DSH,而链上 `amdtokenfactory` 明明可用。
 *
 * 现在**一律换挡**:只要链上还有没试过的端点就换过去(网关侧已把 `tried`
 * 显式从链里剔除,保证每次都是一台没试过的端点),直到全部试完才把**最后
 * 一次**上游错误交出去。
 *
 * 唯一的例外仍是 {@link isWorkbuddyBanError}(11140 账号级封禁):那是**设备级**
 * 的处置,换厂商没用、换同渠道账号只会加重指纹连坐。
 */
export function canFailoverMember(
  gerr: UpstreamError,
  opts: { provider: string; alternativeChannel: boolean },
): boolean {
  // ⚠️ 11140 账号级封禁:**逻辑模型的换成员也一律禁止**(2026-11-08)。
  // 「换成员」在链上往往就是「同一个 workbuddy 渠道的另一个账号」——
  // 那正是 `note_restricted` 说的「换号继续打同一台设备 → 指纹连坐」。
  // 这一条必须放在**所有**放宽之前:`canFailoverMember` 的本意是「换到别的
  // 厂商的钥匙不算换号」,但封号是**设备级**的,换厂商没用、换同渠道账号有害。
  if (isWorkbuddyBanError(gerr)) return false;
  // 2026-12-14:其余一律换挡 —— 见函数头注释。
  return true;
}

/**
 * 逻辑模型换档前的**等待**秒数(每次尝试递增)。
 *
 * 直连路径用 `RetryPolicy.delayFor()`(指数退避,默认 1s→2s→4s…):那是
 * 「同一台机器再敲一次门」,等一等有意义。逻辑模型的换档是「换一台机器」,
 * 退避只变成用户白等 —— 链上 3 个成员就是 4.5 秒的纯等待,而且往往第 2 个
 * 成员立刻就能应答。所以这里只留一个**递增的短间隔**(200ms/400ms/…),
 * 足够让出事件循环、避免紧循环打上游,又不至于把 TTFT 拖长。
 *
 * 🔧 2026-12-15 起暴露成设置项 `retry.logical_switch_delay_s`(用户定案
 * 「任何策略都必须在配置中体现」):本常量降级为**零配置缺省**,由网关装配层
 * 读设置后经 {@link failoverDecision} 的 `logicalSwitchDelayS` 参数传入;
 * 未注入/缺省时逐字等于本值。「间隔随尝试次数递增」是不变量,变的是基数。
 */
export const LOGICAL_SWITCH_DELAY_S = 0.2;

// ---------------------------------------------------------------------------
// 每供应商重试策略引擎接线(2026-12-15,任务卡 docs/provider-retry-policy-task.md)
// ---------------------------------------------------------------------------

/**
 * 对一条上游失败算出引擎裁决(`decideRetry` 的网关适配层)。
 *
 * 输入侧从 `UpstreamError` 摘四维:kind / httpStatus / detail / raw.text
 * (拼接口径见引擎的 `failureMessageOf`);`policies` 由调用方**请求开头一次读齐**
 * (与 `retryPolicy` 同款理由:请求内前后一致),`globalCodes` 直接复用当次请求
 * 的 `RetryPolicy.codes` —— 它就是 `retry.codes` 的解析结果,不另读一遍。
 *
 * ⚠️ `code` 维度(上游业务码)在这里**不喂**:UpstreamError 没有结构化业务码
 * 字段,各家码都写在 detail/raw 文案里,用户规则用 `message` 正则匹配即可
 * (任务卡 §2.2 的实测样例全部这么配)。
 */
export function providerDecisionOf(
  gerr: UpstreamError,
  provider: string,
  opts: {
    model?: string;
    policies?: readonly CompiledProviderRetryPolicy[];
    globalCodes?: ReadonlySet<string>;
  } = {},
): RetryDecision {
  return decideRetry(
    {
      provider,
      ...(opts.model === undefined ? {} : { model: opts.model }),
      kind: gerr.kind,
      // ⚠️ 用**原始上游状态码**(statusCode)而不是 kind 派生的 httpStatus:
      // UpstreamError.httpStatus 按 KIND_SPEC 归一(bad_request 一律 400),
      // 而 workrally 的「积分不足」是 402 —— 用户规则按日志里的真实状态码
      // (402)写,拿 400 去匹配就永远配不上(任务卡 §2.2 的验收样例就是 402)。
      status: gerr.statusCode ?? gerr.httpStatus,
      detail: gerr.detail,
      rawText: gerr.raw?.text,
    },
    {
      ...(opts.policies === undefined ? {} : { policies: opts.policies }),
      ...(opts.globalCodes === undefined ? {} : { globalCodes: opts.globalCodes }),
    },
  );
}

/** `router.finish` 的冷却三参数(引擎裁决 → 健康账本的桥)。 */
export interface EngineCooldownOpts {
  /** 绝对冷却截止(epoch 秒);不给 = 无时刻(走 floor / 档位)。 */
  cooldownUntil?: number;
  /** `cooldownUntil` 的出处(决定压不压得过瞬时豁免)。 */
  cooldownUntilSource?: "upstream" | "gateway";
  /** 冷却档位(透传给 router.finish 的 `cooldown`)。 */
  cooldown?: CooldownChoice;
}

/** 引擎没裁决冷却时的现有口径:只有上游 `Retry-After` 才给绝对时刻。 */
function retryAfterCooldownOpts(
  gerr: UpstreamError,
  maxHonoredRetryAfterS?: number,
): EngineCooldownOpts {
  const until = cooldownUntilOf(gerr, maxHonoredRetryAfterS);
  return until === undefined ? {} : { cooldownUntil: until, cooldownUntilSource: "upstream" };
}

/**
 * 引擎裁决 → `router.finish` 的冷却参数。
 *
 * 消费口径(任务卡 §6.1 的接线版):
 * 1. **网关自造错误** → `cooldown: "none"`(硬闸的一部分,不受任何规则影响);
 * 2. **没有用户规则命中** → 现有口径原样(只有上游 `Retry-After` 给绝对时刻,
 *    provider 覆盖/全局 floor 照走)。⚠️ 内置规则的等价物已由既有路径编码
 *    (11128/超窗 → voidAttempt、11140 → canFailover 硬挡),在这里重复生效
 *    只会破坏「零配置零行为变化」;
 * 3. **用户规则命中** → 引擎裁决优先于 `Retry-After`(用户对这条消息的显式
 *    意志):`cooldownFromMessage` 解析出的绝对时刻 > `cooldown` 档位 > 回落
 *    `Retry-After`。
 *
 * ⚠️ **2026-12-15 调整了一档**（用户报「sensenova 额度耗尽的信息有没有附带
 * 重置时间」后补的连接器读数 `resetAt`）：完整优先级现在是
 *   ① `cooldownFromMessage`（用户在规则里点名「按消息里的时刻」—— 显式意志，最高）
 *   ② **连接器读到的窗口重置**（`resetAt`：上游额度窗口的真实恢复时刻，
 *      比档位精确 —— 档位是「大概等多久」，它是真的「几点恢复」）
 *   ③ `cooldown` 档位（规则的粗粒度档位）
 *   ④ `Retry-After`（上游给的是**时长**，只能推算）
 *   ⑤ 默认冷却 floor
 *
 * 为什么 `resetAt` 压在档位之上：`resetAt` 是**上游额度窗口的真实恢复时刻**
 * （绝对时刻），档位是「大概等多久」的粗粒度 —— 有了精确值就不该再用粗值。
 * 而 `cooldownFromMessage` 仍在它之上：那是用户对这条消息的显式指定。
 *
 * ⚠️ `resetAt` 仍**压不过**「用户规则显式 retry / 换档」那类终审（那是另一条
 * 路径，见 {@link canFailoverByRule}），也**不影响**瞬时豁免的判定 ——
 * sensenova 的 429 是 `kind=RateLimit`，不在瞬时豁免的族里（timeout/connection/
 * client_disconnected），标 `untilSource:"upstream"` 不会让「抖动也进冷却」。
 */
export function engineCooldownOptsOf(
  ed: RetryDecision,
  gerr: UpstreamError,
  opts: { maxHonoredRetryAfterS?: number } = {},
): EngineCooldownOpts {
  if (ed.gatewaySelfError) return { cooldown: "none" };
  if (ed.matchedRule === null) return retryAfterCooldownOpts(gerr, opts.maxHonoredRetryAfterS);
  if (ed.action.cooldownFromMessage === true) {
    // workbuddy 6004 那种:上游在文案里明说了「将在 <时刻> 重置」——
    // 这是上游给的**绝对**时刻,标 "upstream" 才有资格压过瞬时豁免。
    const text = failureMessageOf({ detail: gerr.detail, rawText: gerr.raw?.text });
    const until = parseResetEpochFromMessage(text);
    if (until !== null) return { cooldownUntil: until, cooldownUntilSource: "upstream" };
  }
  // ⚠️ `resetAt`（连接器读到的窗口重置）**先于** `cooldown` 档位（见上方注释
  // 的优先级说明）：精确的绝对时刻 > 粗粒度档位。
  if (typeof gerr.resetAt === "number" && Number.isFinite(gerr.resetAt) && gerr.resetAt > 0) {
    const nowSec = Date.now() / 1000;
    if (gerr.resetAt > nowSec) {
      return { cooldownUntil: gerr.resetAt, cooldownUntilSource: "upstream" };
    }
  }
  if (ed.action.cooldown !== undefined) {
    return { cooldown: ed.action.cooldown };
  }
  return retryAfterCooldownOpts(gerr, opts.maxHonoredRetryAfterS);
}

/**
 * 「规则显式 retry」命中时的换档闸门 —— 与 {@link canFailover} 的差别只有一条:
 * **放行 bad_request / auth_challenge 族挡**。
 *
 * 为什么:族挡是码表时代的兜底(「4xx 多半是请求自己的问题,换台也一样」);
 * 而任务卡 §2.2 的验收场景 —— workrally 402「积分不足」/ codearts 400
 * 「积分已耗尽」—— 是 bad_request 里**换号才有意义**的那一类(另一把 key
 * 可能是另一个套餐),用户用消息级规则点名 `retry: true` 就是终审,族挡让位。
 *
 * 仍然保留的两道闸(与 canFailover 同源,不受规则影响):
 * - **11140 账号封禁**:设备级指纹连坐风险(`note_restricted` 原文:「换号
 *   继续打同一台设备 → 指纹连坐」),换号有害;
 * - **粘性供应商(sensenova)的 429**:「同号有界硬等」是渠道纪律(2026-10-30
 *   定案);重试规则管的是**错误语义**,不该顺带改写粘性行为。
 */
export function canFailoverByRule(gerr: UpstreamError, provider?: string): boolean {
  if (isWorkbuddyBanError(gerr)) return false;
  if (
    isStickyNoSwitchProvider(provider) &&
    gerr.kind === UpstreamErrorKind.RateLimit
  ) {
    return false;
  }
  return true;
}

/**
 * 失败后「要不要换档 / 换档前等多久」的唯一判据(stream 与 complete 共用)。

 * 两套语义刻意分开:
 * - **直连真实模型**:`canFailover`(错误族)+ `RetryPolicy.shouldRetry`(白名单 /
 *   `retryable` 显式否决 / reset_deadline 远期否决)+ 指数退避 —— **429 例外**:
 *   走专用退避序列 + 预算闸(见 direct 分支,2026-12-15 §2.7 的 429 连打修复);
 * - **逻辑模型**:{@link canFailoverMember}(换成员)+ 短间隔,不走白名单。
 *
 * 🔌 **引擎接线(2026-12-15,任务卡 §6.1 三档合并口径)**:
 * 0. **网关自造错误硬闸**先短路(§3.3-1):这些文案是 as-one 自己在 commit
 *    之前抛的,不是上游故障;有了消息级规则后一条宽泛配置(如 `message:
 *    "并发"`)可能把它们捞进来 —— 不重试、不换档,不受任何规则影响;
 * 1. **规则显式裁决了 retry**(用户规则命中,`retrySource` 是 builtin-rule/
 *    provider-rule)→ **规则终审**,不再问 `RetryPolicy.shouldRetry` ——
 *    KIND_SPEC 的 `retryable=false`(bad_request/auth/auth_challenge)会把
 *    「积分不足 → 换号」这类用户定案全数否决(§6.1 第 2 条);族挡换成收窄版
 *    {@link canFailoverByRule}(11140/粘性 429 仍在,bad_request 放行);
 * 2. 其余(码表层)→ 现有两级原样:`canFailover` + `shouldRetry`。
 *
 * ⚠️ 只认「用户规则在场」(`matchedRule !== null`)才启用第 1 档:零配置时
 * 内置规则的语义已经由 canFailover/shouldRetry/超窗抛错等既有路径完整表达,
 * 这里再生效一遍,11128(重试)/reasoning_effort(直连换档)就会凭空变行为。
 * 有零配置对照单测锁死(test/failover.test.ts「引擎接线:零配置对照」)。
 *
 * ⚠️ **逻辑模型分支不消费规则的重试裁决**:2026-12-14 用户定案「逻辑模型遇到
 * 任何错误都先换挡」—— 而它的动机案例恰恰是 workbuddy 6004(连吃两次后错误
 * 被交回 DSH,而链上别的渠道可用)。规则 `retry:false` 只终审**直连**分支;
 * 「不重试」的意图在逻辑模型上由冷却裁决落实(把出事的账号冷掉,换挡换到的
 * 自然是别的成员)。
 *
 * ⚠️ 调用方仍要自己判 `!alreadyTried && attempt < maxAttempts` —— 「这台试过了」
 * 与次数预算不属于错误语义,放在这里会把两件事搅成一件。
 */
export function failoverDecision(input: {
  gerr: UpstreamError;
  provider: string;
  /** 本次请求是不是**直连真实模型**(整条链都是 direct 条目)。 */
  direct: boolean;
  policy: RetryPolicy;
  attempt: number;
  /** 链上是否还有**别的渠道**、且没试过的成员(逻辑模型判 429 用)。 */
  alternativeChannel: boolean;
  /** 引擎裁决(`providerDecisionOf` 的产物);缺省 = 按纯现有行为走。 */
  engineDecision?: RetryDecision;
  /**
   * 剩余总预算(秒,`real.wait_budget_s` 口径;undefined = 未设总预算)。
   * 2026-12-15 起**直连 429 的退避等待受它约束**:429 专用序列首延迟 ≥40s,
   * 「等够才有意义」与「总预算默认 60s」是一对真冲突 —— 取舍见 direct 分支
   * 的预算闸注释(等得起就等;等不起就立刻交回,不做半截等待)。
   */
  remainingBudgetS?: number;
  /**
   * 逻辑模型换档的间隔基数(秒,设置项 `retry.logical_switch_delay_s`)。
   * 缺省 = {@link LOGICAL_SWITCH_DELAY_S}(0.2)—— 纯函数不读库,设置由
   * 调用方(gateway-upstream 装配层)读好递进来;零配置行为逐字不变。
   */
  logicalSwitchDelayS?: number;
}): { allowed: boolean; delayS: number } {
  // 🔒 网关自造错误硬闸(§3.3-1):即使调用方没接引擎也要挡 —— 判据只看文案,
  // 不依赖任何配置。这些错误实践中在 commit 之前抛出、到不了这里,此闸是
  // 「宽泛规则误伤」的最后一道防线。
  if (
    isGatewaySelfError(
      failureMessageOf({ detail: input.gerr.detail, rawText: input.gerr.raw?.text }),
    )
  ) {
    return { allowed: false, delayS: 0 };
  }
  const ed = input.engineDecision;
  // 「规则显式裁决了 retry」:用户规则命中(matchedRule)且重试裁决来自规则层。
  // 不命中 → null → 走现有两级(见上面 ⚠️:零配置零行为变化)。
  const ruleRetry =
    ed !== undefined &&
    ed.matchedRule !== null &&
    (ed.retrySource === "builtin-rule" || ed.retrySource === "provider-rule")
      ? ed.retry
      : null;
  if (input.direct) {
    // 🔁 限流(429)等待(2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,
    // 按设定间隔重试」):**429 不再有专用退避序列**(40s 地板已废)。等待间隔的
    // 唯一来源是**规则里的 `action.cooldown` 秒数**(规则命中即终审);没配规则
    // (或规则没给数字秒数)`⇒ 走通用退避 `delayFor(attempt)`(base/factor/cap 与
    // 5xx 同一条序列)。只认 kind=RateLimit —— quota_exhausted 对外也是 429,
    // 但它的处置是换号(额度不会自己回来),走这里的同一条等待口径即可。
    if (input.gerr.kind === UpstreamErrorKind.RateLimit) {
      // 规则显式给了数字秒数 cooldown ⇒ 用它当等待间隔(用户「按设定间隔重试」)。
      const ruleCooldownS =
        ed !== undefined &&
        ed.matchedRule !== null &&
        typeof ed.action.cooldown === "number" &&
        Number.isFinite(ed.action.cooldown) &&
        ed.action.cooldown >= 0
          ? ed.action.cooldown
          : null;
      const delayS =
        ruleCooldownS !== null ? ruleCooldownS : input.policy.delayFor(input.attempt);
      // ⏱️ 预算闸(通用原则:不做半截等待):剩余预算 < 本轮等待 ⇒ 立刻交回,
      // 不做半截等待把预算烧光、客户端只是更晚拿到同一个 429。客户端重发自带
      // 全新预算,不损失重试机会。
      if (input.remainingBudgetS !== undefined && input.remainingBudgetS < delayS) {
        return { allowed: false, delayS: 0 };
      }
      if (ruleRetry === null) {
        return {
          allowed:
            canFailover(input.gerr, input.provider) && input.policy.shouldRetry(input.gerr),
          delayS,
        };
      }
      // §6.1 第 2 条:规则终审 —— 判定口径与 5xx 分支相同,只是退避换 429 序列。
      return {
        allowed: ruleRetry && canFailoverByRule(input.gerr, input.provider),
        delayS,
      };
    }
    if (ruleRetry === null) {
      return {
        allowed:
          canFailover(input.gerr, input.provider) && input.policy.shouldRetry(input.gerr),
        delayS: input.policy.delayFor(input.attempt),
      };
    }
    // §6.1 第 2 条:规则终审 —— 不再问 shouldRetry(retryable=false 会否决
    // 「积分不足 → 换号」);族挡交给收窄版 canFailoverByRule。
    return {
      allowed: ruleRetry && canFailoverByRule(input.gerr, input.provider),
      delayS: input.policy.delayFor(input.attempt),
    };
  }
  const switchDelayS = input.logicalSwitchDelayS;
  const switchBase =
    switchDelayS !== undefined && Number.isFinite(switchDelayS) && switchDelayS >= 0
      ? switchDelayS
      : LOGICAL_SWITCH_DELAY_S;
  return {
    allowed: canFailoverMember(input.gerr, {
      provider: input.provider,
      alternativeChannel: input.alternativeChannel,
    }),
    delayS: switchBase * Math.max(1, input.attempt),
  };
}

// ---------------------------------------------------------------------------
// 结论式出口(2026-12-16 用户定案:「限流类错误不送到 DSH,直接在网关内部
// 完成重试」)
// ---------------------------------------------------------------------------

/**
 * 限流/额度类错误的**结论式出口** —— 网关内部重试/换号耗尽后,把「最后一次
 * 上游原文碎片」换成「人能读懂的结论」。
 *
 * ## 为什么要单独一个子类而不是直接改 detail
 *
 * `UpstreamError` 有两类消费者,口径相反:
 * - **对外网关**(`src/routes.ts` 的 `instanceof UpstreamError` 分支):走
 *   `upstreamErrorToHttp` **逐字透传上游原文**(用户 m36329 定案)——
 *   子类 `instanceof UpstreamError` 仍为真,这条路径零改动;
 * - **DSH adapter**(`toLlmError`):该给用户**结论**,不该倒内部碎片。
 *
 * 所以结论只挂在子类上:kind/detail/raw 原样保留(对外网关不受影响、
 * `raw.text` 仍在,日志/面板可追溯),adapter 认子类后翻译成人话 +
 * 非重试自有码。
 */
export class ConclusionError extends UpstreamError {
  /** 宿主出口码(as-one 自有码,不在宿主 `DEFAULT_RETRYABLE_CODES` 里)。 */
  readonly conclusionCode: string;
  /** 给用户看的结论文案(不含上游原文碎片)。 */
  readonly conclusionMessage: string;

  constructor(
    gerr: UpstreamError,
    conclusionCode: string,
    conclusionMessage: string,
  ) {
    super(gerr.kind, conclusionMessage, {
      statusCode: gerr.statusCode,
      ...(gerr.retryAfter !== undefined ? { retryAfter: gerr.retryAfter } : {}),
      ...(gerr.resetAt !== undefined ? { resetAt: gerr.resetAt } : {}),
      ...(gerr.raw !== undefined ? { raw: gerr.raw } : {}),
    });
    this.name = "ConclusionError";
    this.conclusionCode = conclusionCode;
    this.conclusionMessage = conclusionMessage;
  }
}

/** 结论文案:限流(网关已内部换号/重试,仍限流)。 */
const RATE_LIMITED_MESSAGE =
  "该模型当前限流(网关已自动换号/重试仍未恢复),请稍后再试";
/** 结论文案:今日免费额度用完(冷却到每日 0 点,重试无意义)。 */
const QUOTA_EXHAUSTED_MESSAGE =
  "该模型今日免费额度已用完(每日 0 点重置),请稍后再试";

/**
 * 消息级判据:这条上游错误是不是「限流/额度」族(值得结论式出口)。
 *
 * 判据顺序:**kind 先**(结构化信号最可靠),消息正则兜底(有些家把限流
 * 说成别的 kind,文案里却写着 quota/限流)。
 *
 * ⚠️ 只影响**最终出口**的翻译,不参与内部 retry/cooldown 裁决 ——
 * 内部裁决仍走 `decideRetry` 的规则链(繁忙 retry:true+cooldown:8 与
 * 额度用完 retry:false+cooldown:"00:00" 在库里本来就是两条规则,
 * 这里不重复表达、也不会覆盖它)。
 */
const RATE_QUOTA_TEXT_RE =
  /free[_ ]?campaign|too many requests|quota[_ ]?exhausted|rate[_ ]?limit|限流|额度(用完|耗尽)/i;

/** 这条错误是否属于「限流/额度」族(见 {@link ConclusionError} 的判据说明)。 */
export function isRateQuotaError(gerr: UpstreamError): boolean {
  if (
    gerr.kind === UpstreamErrorKind.RateLimit ||
    gerr.kind === UpstreamErrorKind.QuotaExhausted
  ) {
    return true;
  }
  const text = `${gerr.detail}\n${gerr.raw?.text ?? ""}`;
  return RATE_QUOTA_TEXT_RE.test(text);
}

/**
 * 最终出口包装:限流/额度族 → {@link ConclusionError}(结论式文案 + 自有码),
 * 其余 → 原样返回(auth/超窗/坏请求等保持既有出口口径)。
 *
 * 返回 `UpstreamError | null`:null = 不需要包装,调用点照常 `throw gerr`。
 */
export function conclusionErrorOf(gerr: UpstreamError): UpstreamError | null {
  if (!isRateQuotaError(gerr)) return null;
  if (gerr.kind === UpstreamErrorKind.QuotaExhausted) {
    return new ConclusionError(gerr, "QUOTA_EXHAUSTED", QUOTA_EXHAUSTED_MESSAGE);
  }
  return new ConclusionError(gerr, "ALL_RATE_LIMITED", RATE_LIMITED_MESSAGE);
}

/**
 * 上游是否**因为 `reasoning_effort`** 拒了请求(用户 m09081:「只原样透传,
 * 上游报相关错误则丢弃」)。
 *
 * 判据只认「错误文案里点名了 reasoning」—— 不做「所有 400 都摘掉 reasoning_effort」
 * 那种宽判据:400 也可能是消息格式、工具定义、图片之类的真问题,盲目摘参数
 * 只会把真实错误藏起来、再多打一轮上游。
 *
 * 典型上游文案:`unsupported value: 'high' for 'reasoning_effort'` /
 * `model does not support reasoning_effort` / `Unsupported parameter: 'reasoning_effort'`。
 */
export function isReasoningEffortRejection(detail: string): boolean {
  if (detail.length === 0) return false;
  return /reasoning[_ ]?effort/i.test(detail) || /unsupported.*(reasoning|thinking)/i.test(detail);
}

export function toGatewayError(err: unknown): UpstreamError {
  if (err instanceof UpstreamError) return err;
  // 连接器层 UpstreamError(4 参 kind/message/retryable/httpStatus/retryAfter)是
  // 独立类,与网关 2 参版不同模块实例 —— 按结构识别并桥接。
  if (
    err !== null &&
    typeof err === "object" &&
    typeof (err as { kind?: unknown }).kind === "string" &&
    typeof (err as { httpStatus?: unknown }).httpStatus === "number"
  ) {
    const ce = err as {
      kind: string;
      message: string;
      httpStatus: number;
      retryAfter?: number;
      resetAt?: number;
      raw?: import("@as-one/core/src/gateway/types.js").UpstreamRawResponse;
    };
    const kind = CONNECTOR_KIND_TO_GATEWAY[ce.kind] ?? UpstreamErrorKind.Upstream;
    return new UpstreamError(kind, ce.message || "上游错误", {
      statusCode: ce.httpStatus,
      ...(typeof ce.retryAfter === "number" ? { retryAfter: ce.retryAfter } : {}),
      // ⚠️ **绝对恢复时刻**（2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带
      // 重置时间」）：连接器层带过来的 `resetAt` 原样透传（它是**绝对时刻**，
      // 与上面的 `retryAfter`（时长）语义不同，两者别混）。
      ...(typeof ce.resetAt === "number" ? { resetAt: ce.resetAt } : {}),
      // 连接器若带了上游原件(逐字透传),原封不动接过去。
      ...(ce.raw !== undefined ? { raw: ce.raw } : {}),
    });
  }
  if (err instanceof Error) {
    // undici 的 fetch 失败把真实网络错误藏在 cause 里(TypeError: fetch failed)。
    const cause = (err as NodeJS.ErrnoException & { cause?: unknown }).cause as
      | NodeJS.ErrnoException
      | undefined;
    const code = (err as NodeJS.ErrnoException).code ?? cause?.code;
    const name = err.name === "TimeoutError" ? "TimeoutError" : cause?.name ?? err.name;
    if (name === "TimeoutError" || code === "UND_ERR_CONNECT_TIMEOUT" || code === "ETIMEDOUT") {
      return new UpstreamError(UpstreamErrorKind.Timeout, err.message, { statusCode: 504 });
    }
    if (
      code === "ECONNREFUSED" ||
      code === "ENOTFOUND" ||
      code === "ECONNRESET" ||
      code === "EPIPE" ||
      code === "EAI_AGAIN" ||
      code === "UND_ERR_SOCKET"
    ) {
      const detail = cause?.message ?? err.message;
      return new UpstreamError(UpstreamErrorKind.Connection, detail, { statusCode: 502 });
    }
    if (name === "AbortError") {
      return new UpstreamError(UpstreamErrorKind.Timeout, `上游连接超时:${err.message}`, {
        statusCode: 504,
      });
    }
  }
  const message = err instanceof Error ? err.message : String(err);
  return new UpstreamError(UpstreamErrorKind.Upstream, message, { statusCode: 502 });
}

export function httpStatusOf(err: UpstreamError): number {
  return err.httpStatus;
}
