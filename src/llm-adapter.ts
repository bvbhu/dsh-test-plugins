/**
 * As One 的 DSH LLM adapter —— 把网关的模型嵌进 DSH 原生模型选择器。
 *
 * 为什么需要它:`dsh-api-session-controller` 的 `buildModelCatalog` 只认
 * `ctx.llm.listProviders()` → 每个 provider 的 `listModels()`,GUI 的模型
 * 下拉就是这份数据。As One 的模型此前只在 `/v1/models` 与自己的面板里,
 * DSH 选择器看不到。注册这个 adapter 后**前端零改动**。
 *
 * 三条硬规矩(逐条对着宿主源码核过,违反就是整条链路报错):
 * 1. **流语法**:宿主 `validateStream` 要求 block-start / delta / block-end 配平,
 *    `finish` 唯一且收尾时不得有未关闭块。上游是 OpenAI delta 形态(没有块概念),
 *    所以**块由本文件合成**。
 * 2. **错误形状**:宿主 `normalizeLlmFailure` 只在「own `failure` 且
 *    `failure.code === own code`」时复用失败信息,否则一律 `UNKNOWN` ——
 *    状态码与 Retry-After 全丢。所以抛错必须用 {@link AsOneLlmError}。
 * 3. **元数据边界**:`contextWindow` / `defaultMaxTokens` 必须是正安全整数,
 *    `reasoning.efforts` 不得是空数组(空 → `INVALID_MODEL_REASONING`),
 *    所以拿不准的一律**不给**,让宿主用默认值。
 *
 * 关于 `attributionHeaders()`:基类文档要求每个 provider HTTP 请求带归因头。
 * 本 adapter 不发公网 HTTP —— 它调的是**同进程内**的 As One 上游
 * (`rt.resolveUpstream`),归因头由真正的出口(各连接器)在上游侧负责。
 */

import type {
  ChatCompletionChunk,
  ChatContentPart,
  ChatMessage,
  ChatMessageContent,
  ChatToolCall,
  ChatToolDefinition,
  ModelEntry,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import { UpstreamError } from "@as-one/core/src/gateway/types.js";
import { BUSY_DETAIL, GatewayHttpError } from "@as-one/core/src/gateway/server.js";
import type { BlockMessage, BlockRequest, WireBlock } from "@as-one/core/src/wire/anthropic.js";
import type { AsOneRuntime } from "./setup.js";
import { buildMergePrompt, cleanDigest, joinDigests, needsMerge, planCompactChunks } from "./compact-chunk.js";
import { estimateMessagesTokens } from "./gateway-upstream-context.js";
import { rerouteModel, type RerouteSettings } from "./reroute.js";
import {
  readRedactSettings,
  redactRequestForLog,
  restoreOutChunk,
  wrapRedactedUpstream,
} from "./wire.js";
import { createLocalPortUpstream, withLocalPortFallback } from "./port-upstream.js";
import { DEFAULT_GATEWAY_PORT, parseGatewayMode, readGatewayPort } from "./gateway-port-server.js";
import type {
  DshAttachmentService,
  DshCatalogModelInfo,
  DshContentBlock,
  DshFailure,
  DshFinishReason,
  DshGenerateOptions,
  DshImageAttachmentRef,
  DshImageTarget,
  DshLlmAdapter,
  DshMessage,
  DshPreparedCall,
  DshRequestImage,
  DshResolvedModelInfo,
  DshStreamChunk,
  DshUsage,
} from "./llm-types.js";

/** 注册用的 provider id —— 必须与 `registerAdapter(["as-one"], …)` 逐字一致。 */
export const AS_ONE_PROVIDER = "as-one";
/** 选择器里显示的组名。 */
export const AS_ONE_PROVIDER_NAME = "As One · 合一";

/**
 * 单次请求序列化图片总预算(6 MiB base64 字符,2026-12-25 用户定案)。
 *
 * 与 CodeArts 6MiB 口径一致,远低于实测 26 张全尺寸 PNG 的 >100MB;保证单请求
 * 图片总量可控,加上文本/工具仍能低于 workbuddy-ai 等上游的 413 阈值。超出时
 * 抛 `IMAGE_OFFLOAD_REQUIRED` 让宿主 image-offload 标最旧 N 张并自动重试。
 */
export const AS_ONE_REQUEST_IMAGE_BUDGET_BYTES = 6 * 1024 * 1024;

/**
 * 单张请求图片的**总像素预算**(用户 2026-12-25 11:41 定案「本地完全可以缩小」)。
 *
 * 口径直接对齐 DeepSeek 官方图像理解文档:模型进入前会把更大的图保持长宽比
 * 缩小,缩小后的总像素约相当于 1300×1300(文档原文),每张图 token 上限 1024。
 * 既然上游最终也是按这个视觉预算看图,本地先缩到同一量级并不损失「模型实际
 * 能用的精度」,只省掉传输体积与 prefill 成本;反过来,送 1920×1080 原图给
 * 一个按 1300² 归一化的模型,多出来的像素只是白烧带宽。
 *
 * ⚠️ 这条**取代**了 2026-12-25 早间「全渠道保留原始分辨率」的临时口径:
 * 用户看过上游文档后改判「本地可以缩」。截图的**坐标语义不变** —— DSH 的
 * CUA 坐标按**最终编码后的尺寸**映射(`readImageRequest` 返回的宽高),不是按
 * 原图,所以等比缩小不会让点击错位。
 */
export const AS_ONE_IMAGE_PIXEL_BUDGET = 1300 * 1300;

/**
 * 单张请求图片的**长边上限**(像素)。
 *
 * 4096 是 DeepSeek 文档里「单请求含 15 张及以上图片」时的单边硬限(单张时 8192)。
 * 这里一律按更严的 4096 执行:会话里图片数会随轮次涨到 15 张以上,提前按更严
 * 的限缩好,就不会出现「聊到第 16 张时同一张图突然被上游拒」的悬崖。
 */
export const AS_ONE_IMAGE_MAX_DIMENSION = 4096;

/**
 * 单张请求图片的**软字节目标**(2 MiB)。
 *
 * 与 DSH 官方 DeepSeek 适配器的 `DEFAULT_REQUEST_IMAGE_TARGET_BYTES` 一致。
 * DSH attachment 服务自带 85/75/60 三档质量阶梯:先在**已缩好的尺寸**上按
 * 软目标挑质量,超软目标**不会**继续缩分辨率(契约原文「exceeding only this
 * target does not reduce resolution」)。所以这里的语义是「在 1300² 的总像素
 * 内挑一个不太伤画质的 JPEG 质量」,不是「压到 2 MiB 为止」。
 */
export const AS_ONE_IMAGE_TARGET_BYTES = 2 * 1024 * 1024;

/**
 * 单张请求图片的**硬字节上限**(32 MiB),即 `maxImageBytes`。
 *
 * 取 DeepSeek 文档的单图硬限(内联 base64 / 外部 URL 都是 32 MiB)。只有质量
 * 阶梯压到最低档仍然超它,宿主才会继续缩尺寸 —— 正常情况下 1300² 的 JPEG
 * 远低于此,这条只是兜底闸。
 */
export const AS_ONE_IMAGE_MAX_BYTES = 32 * 1024 * 1024;

/**
 * 按上游视觉预算把一张图**等比缩小**到「总像素 ≤ maxPixels 且长边 ≤ maxSide」。
 *
 * 为什么是纯函数:这是每次带图请求都会走的热路径,也是「缩小会不会把图缩歪」
 * 的唯一判据,必须有单测钉住;放在 adapter 里会让测试被迫装配整个运行时。
 *
 * 规则(与上游口径一致):
 * - **小图绝不放大**(只缩不放,避免糊图);
 * - 同时受**总像素**与**长边**两条约束,取更严的那个缩放比;
 * - 宽高比保持不变(只受取整误差影响),且结果**永不小于 1×1**;
 * - 宽高非正 / 非有限(宿主给了坏元数据)→ 原样返回,由调用方按原值继续,
 *   绝不在这里抛错(图片解析失败不该阻断整条请求)。
 *
 * @param width 原图宽(像素)
 * @param height 原图高(像素)
 * @param maxPixels 总像素预算(缺省 {@link AS_ONE_IMAGE_PIXEL_BUDGET})
 * @param maxSide 长边上限(缺省 {@link AS_ONE_IMAGE_MAX_DIMENSION})
 * @returns 请求时要用的宽高
 */
export function projectRequestImageDimensions(
  width: number,
  height: number,
  maxPixels: number = AS_ONE_IMAGE_PIXEL_BUDGET,
  maxSide: number = AS_ONE_IMAGE_MAX_DIMENSION,
): { width: number; height: number } {
  const w = Number.isFinite(width) ? Math.floor(width) : 0;
  const h = Number.isFinite(height) ? Math.floor(height) : 0;
  // 坏元数据:原样交回(调用方拿到的就是它给的东西),不在解析层抛错。
  if (w <= 0 || h <= 0) return { width, height };
  const budget = Number.isFinite(maxPixels) && maxPixels > 0 ? maxPixels : w * h;
  const side = Number.isFinite(maxSide) && maxSide > 0 ? maxSide : Math.max(w, h);
  const longSide = Math.max(w, h);
  if (w * h <= budget && longSide <= side) return { width: w, height: h };
  const scale = Math.min(1, Math.sqrt(budget / (w * h)), side / longSide);
  const nw = Math.max(1, Math.floor(w * scale));
  const nh = Math.max(1, Math.floor(h * scale));
  // 取整可能让乘积略微越线(浮点 + floor 的组合),再按长边兜一次。
  if (nw * nh <= budget && Math.max(nw, nh) <= side) return { width: nw, height: nh };
  const shrink = Math.min(1, Math.sqrt(budget / (nw * nh)), side / Math.max(nw, nh));
  return {
    width: Math.max(1, Math.floor(nw * shrink)),
    height: Math.max(1, Math.floor(nh * shrink)),
  };
}

// ---------------------------------------------------------------------------
// 错误
// ---------------------------------------------------------------------------

/**
 * 与宿主 `LlmError` **同形**的失败(不能 import,所以自己实现)。
 *
 * 校验口径抄自 `dsh-llm/lib/index.js` 的 `failureSnapshot`:message/code 非空、
 * `status` ∈ [100,599] 整数、`providerRetryAfterMs` 正有限数、`requestId` 非空。
 * 任一项不合规就整项丢掉 —— 宁可少给,不能因为一个坏字段让宿主把**整份** failure
 * 作废(那样状态码和退避时间一起没了)。
 */
export class AsOneLlmError extends Error {
  readonly code: string;
  readonly failure: DshFailure;

  constructor(
    message: string,
    code: string,
    extra: {
      status?: number;
      providerRetryAfterMs?: number;
      requestId?: string;
      offloadImages?: number;
    } = {},
  ) {
    super(message);
    this.name = "LlmError";
    this.code = code;
    const failure: Record<string, unknown> = { message, code };
    if (
      typeof extra.status === "number" &&
      Number.isInteger(extra.status) &&
      extra.status >= 100 &&
      extra.status <= 599
    ) {
      failure.status = extra.status;
    }
    if (
      typeof extra.providerRetryAfterMs === "number" &&
      Number.isFinite(extra.providerRetryAfterMs) &&
      extra.providerRetryAfterMs > 0
    ) {
      failure.providerRetryAfterMs = extra.providerRetryAfterMs;
    }
    if (typeof extra.requestId === "string" && extra.requestId.length > 0) {
      failure.requestId = extra.requestId;
    }
    // 2026-12-25 接 DSH 图片 offload 契约:宿主 `dsh-compaction-image-offload`
    // 只认正安全整数的 `failure.offloadImages`,坏值宁可不写(写了会让整份 failure 作废)。
    if (
      typeof extra.offloadImages === "number" &&
      Number.isSafeInteger(extra.offloadImages) &&
      extra.offloadImages > 0
    ) {
      failure.offloadImages = extra.offloadImages;
    }
    this.failure = Object.freeze(failure) as unknown as DshFailure;
  }
}

/** 上游 kind → 宿主错误码表(`harnessErrorCode` 的那几个常量)。 */
const KIND_TO_CODE: Record<string, string> = {
  rate_limit: "RATE_LIMIT",
  auth: "AUTH",
  auth_challenge: "AUTH",
  bad_request: "INVALID_REQUEST",
  timeout: "TIMEOUT",
  connection: "TRANSPORT",
  upstream: "SERVER",
  already_streaming: "INVALID_REQUEST",
};

/**
 * 「本网关并发已满」的宿主错误码(`all_busy`,**不是**上游 5xx)。
 *
 * 为什么必须单列一个码:网关的 all_busy 出口是 `503 + {"type":"capacity"}`
 * (见 `core/gateway/server.ts` 的 `allBusyError()`),它**不是** `UpstreamError`,
 * 以前落到 {@link toLlmError} 的兜底 `SERVER` 上。而宿主 `dsh-llm-retry` 的判据
 * 只有一句 `policy.retryableCodes.includes(failure.code)`
 * (`packages/llm/llm-retry/src/index.ts`),默认名单恰好含 `SERVER`
 * (`DEFAULT_RETRYABLE_CODES = EMPTY_RESPONSE / RATE_LIMIT / SERVER / TIMEOUT /
 * TRANSPORT`,`packages/llm/llm/src/retry-policy.ts`) ⇒ 一次本地并发打满会被
 * 宿主**自动重试 5 次**,每次都继续撞满并发;界面表现为「已重试模型请求 (5/5) ·
 * 8s」「重试延迟 7307 毫秒」(500ms 起指数退避 + 10% 抖动)。
 *
 * 语义:并发满是**本地调度器的瞬时状态**,稍后再试确实有用,但「何时再试」该由
 * 用户/客户端决定,不该让宿主立刻连打五发。所以给一个**默认不重试**的自有码
 * (不是宿主内置码,不在任何默认名单里;用户在设置里明确勾选它才会自动重试)。
 * 码名与网关错误体的 `type: "capacity"` 对齐,面板/日志里能直接对上。
 */
export const CAPACITY_CODE = "CAPACITY";

/**
 * 网关自造的「并发已满」错误体判据。
 *
 * 形状固定为 `{"detail":{"error":{"type":"capacity","message":…}}}`;有上游原件时
 * 走的是逐字透传(`upstreamErrorToHttp`),**不存在**这个形状,所以命中即「本地
 * 容量」而不是上游答复。message 用错误体里的中文原文(即 {@link BUSY_DETAIL}),
 * 客户端读得懂,也知道稍后重试有用。
 */
function capacityFailureOf(err: GatewayHttpError): { message: string; status: number } | undefined {
  const detail = err.body?.detail;
  if (typeof detail !== "object" || detail === null) return undefined;
  const inner = (detail as { error?: unknown }).error;
  if (typeof inner !== "object" || inner === null) return undefined;
  if ((inner as { type?: unknown }).type !== "capacity") return undefined;
  const message = (inner as { message?: unknown }).message;
  return {
    message: typeof message === "string" && message.length > 0 ? message : BUSY_DETAIL,
    status: err.status,
  };
}

/** 把 As One 侧的任意异常翻译成宿主认得的失败。 */
export function toLlmError(err: unknown, fallbackMessage: string): AsOneLlmError {
  if (err instanceof AsOneLlmError) return err;
  // ⚠️ 2026-12-17 用户定案「如果确实请求了上游,那么返回上游原始报错,不自造错误」:
  // 原先的 `ConclusionError` 分支(额度用完 → `QUOTA_EXHAUSTED` 自造文案 +
  // 自有非重试码)已随 `ConclusionError`/`conclusionErrorOf` 整段删除。
  // 现在**所有**经过了上游的失败都落到下面的 `UpstreamError` 分支:
  // 消息 = 上游原文(raw.text 优先),code = KIND_TO_CODE 映射(kind 不在表里 →
  // 兜底 `SERVER`,这是既有兜底,不为 quota_exhausted 新造码)。
  // ⚠️ 网关自造错误不是 UpstreamError:并发已满必须落到非重试的 `CAPACITY`,
  // 否则兜底成 `SERVER` 会让宿主自动重试(见 CAPACITY_CODE 的说明)。
  if (err instanceof GatewayHttpError) {
    const capacity = capacityFailureOf(err);
    if (capacity !== undefined) {
      return new AsOneLlmError(capacity.message, CAPACITY_CODE, { status: capacity.status });
    }
    // 2026-12-25:本地固定端口网关的 `413 {"detail":"请求体过大"}` 同样按溢出处理 ——
    // 让 dsh-compaction-basic 尝试一次摘要压缩后重试(与官方 pi-ai 同口径)。
    if (err.status === 413) {
      const detail = (err.body as { detail?: unknown } | undefined)?.detail;
      const message = typeof detail === "string" && detail.length > 0 ? detail : err.message;
      return new AsOneLlmError(message, "CONTEXT_WINDOW_EXCEEDED", { status: 413 });
    }
  }
  if (err instanceof UpstreamError) {
    const code = KIND_TO_CODE[err.kind] ?? "SERVER";
    const status = typeof err.statusCode === "number"
      ? err.statusCode
      : typeof err.httpStatus === "number"
        ? err.httpStatus
        : undefined;
    // 有原件就带上游原文:分类器为了「人能读懂」重写过 detail,但调用方想看的是
    // 上游到底回了什么(与网关对外「原样透传」同一条定案)。
    const message = err.raw?.text?.trim() || err.detail || err.kind;
    // 与 DSH 官方 pi-ai adapter 同口径:HTTP 413 视为上下文溢出(而非普通 SERVER),
    // 让 dsh-compaction-basic 的 overflow 恢复路径做一次摘要压缩并重试。
    // 不映射成 IMAGE_OFFLOAD_REQUIRED —— 图片预算由 stream() 里的主动检查负责。
    const failureCode = status === 413 ? "CONTEXT_WINDOW_EXCEEDED" : code;
    return new AsOneLlmError(message, failureCode, {
      status,
      requestId: requestIdFromUpstream(err),
      providerRetryAfterMs:
        typeof err.retryAfter === "number" ? Math.round(err.retryAfter * 1000) : undefined,
    });
  }
  const message = err instanceof Error && err.message ? err.message : fallbackMessage;
  return new AsOneLlmError(message, "SERVER");
}

// ---------------------------------------------------------------------------
// 模型元数据
// ---------------------------------------------------------------------------

/** 正安全整数才给(宿主 `normalizeModelInfo` 的硬条件)。 */
function positiveInt(v: number | undefined): number | undefined {
  return typeof v === "number" && Number.isSafeInteger(v) && v > 0 ? v : undefined;
}

/** 档位 id → 模型选择器里的显示名(id 必须保持规范英文,网关按 id 认档)。 */
const EFFORT_LABELS: Record<string, string> = {
  off: "Off",
  low: "Low",
  medium: "Medium",
  high: "High",
  max: "Max",
};

/**
 * 窗口未知时的兜底值(真实模型的 `max_input_tokens` 常常是 NULL —— 上游清单
 * 不给这个字段,库里就只能空着)。
 *
 * 为什么必须有兜底(2026-11-15 用户实测「Cannot switch to as-one/workbuddy/
 * glm-5.3-flash」):宿主的 `compaction-basic` 在 `context === undefined` 时
 * **直接抛错**并拒绝这次模型切换(`no context capacity … configure contextWindow`),
 * 比"窗口报小一点"严重得多 —— 后者只是压缩早一点,前者整条车道不可用。
 *
 * 值怎么定:宿主还要求 `contextWindow > 输出预留 + headroom`(`resolveCompactSpec`
 * 里 `messageBudget = window - reservedCompletion` 必须为正),所以兜底必须同时
 * 盖住 `defaultMaxTokens`(= `max_output_tokens`),否则会撞另一条错
 * 「leaving no message budget」。取 `max(128k, 2×输出上限)`:
 * 真实探测值永远优先,兜底只保证宿主算得出容量、压缩能跑。
 */
const UNKNOWN_CONTEXT_WINDOW = 128_000;

function fallbackContextWindow(maxOutputTokens: number | undefined): number {
  return Math.max(UNKNOWN_CONTEXT_WINDOW, (maxOutputTokens ?? 0) * 2);
}

/**
 * `ModelEntry` → 宿主元数据。
 *
 * 思考强度:`reasoning_efforts` 为 `null`/`[]`/缺省 时**不声明** `reasoning` ——
 * 声明了就必须给非空 efforts,而空数组在宿主侧直接 `INVALID_MODEL_REASONING`。
 * `reasoning_allows_off === true` 才追加一档 `off`(三态里 `null` 是「上游没说」,
 * 不等同于「可以关」)。档位 id 原样透传给网关(它按规范阶梯认值),显示名固定
 * 英文(Off/Low/Medium/High/Max)—— 用户定案「思考强度都只显示英文」。
 */
export function modelInfoOf(
  entry: ModelEntry,
  provider = AS_ONE_PROVIDER,
  /** 图像桥是否开启:`route.vision` 配了非空模型即开启。见下方声明口径。 */
  bridgeEnabled = false,
): DshResolvedModelInfo {
  const info: DshResolvedModelInfo = {
    provider,
    id: entry.id,
    // 选择器上显示的就是这个字段(宿主 buildModelCatalog 取 model.name)。
    // 优先用清单算好的 `display_name` —— 它是**整张表**去重后的名字;裸 `name`
    // 单独看没问题,摆在一起会和逻辑模型撞车(用户 m44638)。
    name: entry.display_name ?? entry.name ?? entry.id,
    description:
      entry.litenexus_kind === "logical"
        ? `逻辑模型 · 由 ${entry.owned_by} 调度`
        : `真实模型 · ${entry.owned_by}`,
    // 输入模态的声明口径(用户 2026-11-29 定案):
    //
    // **图像桥开启时**(配了 `route.vision`)→ 一律声明 `["text","image"]`。
    //   这里声明的是「这个路由**接受**图片附件」,不是「上游模型自己看得见图」。
    //   宿主按 `inputModalities` 决定要不要把图片交给模型:不声明 image 时它会
    //   把整块图**替换成** `[image omitted because this model accepts text only;
    //   …]`(`projectImagesForTextModel`),`read_image` 工具更是直接拒绝 ——
    //   于是图像桥**永远收不到图**,这条能力被客户端那一行声明直接掐死。
    //   桥接正是为「看不见图的模型」准备的:图要先到网关,再由网关逐张转文字证据。
    //
    // **图像桥关闭时** → 只有 `supports_vision === true` 的模型声明 image。
    //   此时图不会被网关转换,文本模型声明 image 只会收到一张它看不见的图,
    //   报「模型读不了图」。出问题的正是少数非视觉模型(大部分模型都支持图像,
    //   所以之前没暴露)—— 与其让它们空收图,不如声明 text,让宿主把图替换成
    //   占位文本,模型至少知道「这里原本有一张图」。
    //
    // 两条路的分工不变:链上有 `supportsVision` 端点 → 透传原生读;没有 → 桥接。
    // `supports_vision` 基本准确,所以桥关着时按它声明。
    inputModalities: bridgeEnabled || entry.supports_vision === true ? ["text", "image"] : ["text"],
    systemPromptUpdate: "in-history",
    toolUpdate: "in-history",
  };
  // 窗口**必须**声明:宿主的 compaction-basic 没有 `context` 就拒绝切换模型 /
  // 拒绝压力压缩(`no context capacity … configure contextWindow`)。
  // 库里有探测值就用它;NULL(上游清单不给)时给保守兜底 —— 见常量注释。
  const out = positiveInt(entry.max_output_tokens);
  const ctx = positiveInt(entry.max_input_tokens) ?? fallbackContextWindow(out);
  info.context = { contextWindow: ctx };
  if (out !== undefined) info.defaultMaxTokens = out;
  const efforts = Array.isArray(entry.reasoning_efforts) ? entry.reasoning_efforts : [];
  if (efforts.length > 0) {
    const list = efforts
      .filter((e): e is string => typeof e === "string" && e.length > 0)
      .map((id) => ({ id, name: EFFORT_LABELS[id] ?? id }));
    if (entry.reasoning_allows_off === true) list.push({ id: "off", name: EFFORT_LABELS.off });
    if (list.length > 0) info.reasoning = { efforts: list };
  }
  return info;
}

// ---------------------------------------------------------------------------
// 请求方向:DSH 消息 → OpenAI messages
// ---------------------------------------------------------------------------

/** 取一个内容块的可见文本(非文本块返回空串)。 */
function blockText(block: DshContentBlock): string {
  if (block.type === "text" || block.type === "reasoning") {
    const t = (block as { text?: unknown }).text;
    return typeof t === "string" ? t : "";
  }
  return "";
}

/**
 * 一条 DSH 消息的**正文**文本。
 *
 * ⚠️ 只取 `text` 块,不含 `reasoning` —— 助手消息里思考内容与正文是并列的两种块,
 * 若一起拼进 `content`,同一段思考会被**同时**写进 `content` 和
 * `reasoning_content`(上游对这种重复的处理不可预测,而且白白翻倍 token)。
 */
function messageText(message: DshMessage): string {
  return (message.content ?? [])
    .filter((b) => b.type === "text")
    .map(blockText)
    .filter((s) => s.length > 0)
    .join("\n");
}

/**
 * 从一个图片内容块里挖出可发给上游的 URL(挖不到返回 `null`)。
 *
 * ⚠️ **宽容探测**的理由:宿主下发图片块的字段名不是单一约定(`image` / `image_url`
 * 块里可能是 `{url}` / `{src}` / `{source:{url|data}}` / `{data}` / `{data_url}`,
 * 还可能是纯 base64 字符串)。宁可多试几个键,也不要因为猜错形状把图片丢了 ——
 * 但**绝不编造**:全都没命中就返回 null,由调用方跳过该块(丢一张图好过整个请求失败)。
 *
 * data URL 与 http(s) URL 都原样透传:上游 OpenAI 形状接受两者
 * (`image_url.url` 可以是 `data:image/png;base64,…` 也可以是公网地址)。
 */
function imageUrlOf(block: DshContentBlock): string | null {
  const b = block as Record<string, unknown>;
  const str = (v: unknown): string | null =>
    typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  // 直接是字符串字段的几个常见位置。
  const direct = str(b["url"]) ?? str(b["src"]) ?? str(b["data_url"]) ?? str(b["image_url"]);
  if (direct !== null) {
    // `image_url` 也可能是对象({url}) —— 上面 str() 对对象返回 null,交给下面。
    if (direct.startsWith("data:") || /^https?:\/\//i.test(direct)) return direct;
  }
  // `image_url` / `source` 是对象的情况。
  for (const key of ["image_url", "source", "image"] as const) {
    const obj = b[key];
    if (typeof obj !== "object" || obj === null) continue;
    const inner = obj as Record<string, unknown>;
    const found = str(inner["url"]) ?? str(inner["data_url"]) ?? str(inner["data"]);
    if (found !== null) {
      // `data` 可能是裸 base64(没有 data: 前缀)→ 补成 data URL 才能被上游识别。
      if (found.startsWith("data:") || /^https?:\/\//i.test(found)) return found;
      return `data:image/png;base64,${found}`;
    }
  }
  // 裸 base64 字符串(块本身就是字符串形态的 data)。
  const raw = str(b["data"]);
  if (raw !== null) {
    if (raw.startsWith("data:") || /^https?:\/\//i.test(raw)) return raw;
    return `data:image/png;base64,${raw}`;
  }
  // ⚠️ `attachment` 里可能**直接带 url / data**(2026-11-10):多数宿主只给
  // `{attachmentId, mediaType, bytes, width, height}`(必须走 readImageRequest),
  // 但有的部署会顺手把兑好的 data URL 塞进同一个对象。能直读就别去读服务 ——
  // 少一次附件服务往返,也避免「服务没挂 → 图丢掉」。
  const att = b["attachment"];
  if (typeof att === "object" && att !== null) {
    const inner = att as Record<string, unknown>;
    // ⚠️ 下划线与驼峰**都要认**:DSH 的 JSON 走 snake_case(`data_url`),
    // 而宿主内存里的对象可能已经是 camelCase(`dataUrl`)。只认一种就会漏。
    const found =
      str(inner["url"]) ?? str(inner["data_url"]) ?? str(inner["dataUrl"]) ?? str(inner["data"]);
    if (found !== null) {
      if (found.startsWith("data:") || /^https?:\/\//i.test(found)) return found;
      // 裸 base64:要求够长(短串多半是 id/哈希,不是图)才当图。
      if (found.length >= 64) return `data:image/png;base64,${found}`;
    }
  }
  return null;
}

/**
 * 把一块**附件引用**形态的图片解析成内联 data URL(解析不了 → null)。
 *
 * `read_image` 工具的结果与用户附件在 DSH 消息里都是 `ImageBlock`:
 * `{type:"image", attachment:{attachmentId, mediaType, bytes, width, height}}`
 * —— **没有 url**。不解析就发不出去;解析成 data URL 后既有的
 * {@link imageUrlOf} 与网关图像桥都能直接消费。
 *
 * 同一附件在一次请求里只派生一次(缓存),重复出现的图不会重复解码。
 */
async function attachmentImageUrl(
  block: DshContentBlock,
  attachments: DshAttachmentService,
  targetOf: (ref: DshImageAttachmentRef) => DshImageTarget,
  cache: Map<string, string | null>,
  signal: AbortSignal | undefined,
): Promise<string | null> {
  const ref = (block as { attachment?: Partial<DshImageAttachmentRef> }).attachment;
  if (ref === undefined || typeof ref.attachmentId !== "string" || ref.attachmentId === "") {
    // ⚠️ 块类型是 image,却没有附件引用、也没有 url —— 形状不认识。
    // 记一条日志:这是「客户端换了图片块的形状」的第一现场,不记就无从排查。
    // 只打**键名与类型**,绝不打内容(图里可能是用户的隐私画面)。
    const shape = Object.entries(block as Record<string, unknown>)
      .map(([k, v]) => {
        if (k === "attachment" && typeof v === "object" && v !== null) {
          const keys = Object.keys(v as Record<string, unknown>).join("|");
          return `attachment{${keys}}`;
        }
        return `${k}:${v === null ? "null" : typeof v}`;
      })
      .join(", ");
    console.warn(`[as-one] 图片块形状不认识(既无 url 也无 attachmentId):{${shape}}`);
    return null;
  }
  const hit = cache.get(ref.attachmentId);
  if (hit !== undefined) return hit;
  try {
    const full: DshImageAttachmentRef = {
      attachmentId: ref.attachmentId,
      mediaType: typeof ref.mediaType === "string" && ref.mediaType !== "" ? ref.mediaType : "image/png",
      bytes: typeof ref.bytes === "number" && ref.bytes > 0 ? ref.bytes : 0,
      width: typeof ref.width === "number" && ref.width > 0 ? ref.width : 0,
      height: typeof ref.height === "number" && ref.height > 0 ? ref.height : 0,
    };
    const version = await attachments.readImageRequest(full, targetOf(full), signal);
    const mediaType =
      typeof version.mediaType === "string" && version.mediaType !== "" ? version.mediaType : full.mediaType;
    const url = `data:${mediaType};base64,${Buffer.from(version.data).toString("base64")}`;
    cache.set(ref.attachmentId, url);
    return url;
  } catch (err) {
    // ⚠️ **必须记日志**(2026-11-10):旧实现把异常整个吞掉,于是「图读不到」
    // 在日志里毫无痕迹,只能靠猜。现在留下附件 id 与原因 ——
    // 「附件已不在」「后端不支持派生」「target 不匹配」三种失败一眼能分开。
    console.warn(
      `[as-one] 图片附件读取失败(attachmentId=${ref.attachmentId.slice(0, 12)}…): ${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    // 丢掉这张图好过整条请求 400 —— 调用方会把它换成一条占位文本。
    cache.set(ref.attachmentId, null);
    return null;
  }
}

/**
 * 附件读不到时的**占位文本块**(2026-11-10 用户报「无法读取会话附图」)。
 *
 * 为什么不是「删掉这块」:删了之后模型完全不知道用户发过图,只会说「你没发图」;
 * 而用户明明贴了。留一条占位,模型就能如实回答「这张图我这边读不到,请重发」,
 * 这是**可恢复的错误**,而不是静默丢失。
 *
 * ⚠️ 文案刻意写成**中性陈述**,不带请求动作 —— 模型可以自己决定怎么跟用户讲。
 */
function imageUnreadableBlock(reason: string): DshContentBlock {
  return {
    type: "text",
    text: `[图片: 附件未能读取(${reason})。这张图本轮不可见。]`,
  } as unknown as DshContentBlock;
}

/**
 * DSH `offloaded:true` 图片块的**确定性文字占位**(2026-12-25 接官方 offload 契约)。
 *
 * 等价 DSH 宿主 `projectOffloadedImages` + `offloadedImageText`(as-one 不 import 宿主,
 * 所以在此按同一语义实现):保留 attachmentId / mediaType / 宽高 / bytes 等身份信息,
 * 说明图片已被省略以适配请求大小上限、原图仍在会话附件里可按 id 找回或重发。
 * 同一张图恒得同一文案(不含轮次/时间戳),块数保持不变 —— 宿主 image-offload
 * 插件按模型请求顺序标最旧 N 张,下一轮本 adapter 不读附件字节直接占位化,
 * 请求总量自然回落到预算内。
 */
function offloadedImageBlock(block: DshContentBlock): DshContentBlock {
  const b = block as Record<string, unknown>;
  const att = (b["attachment"] ?? b["image"] ?? {}) as Record<string, unknown>;
  const id = typeof att["attachmentId"] === "string" ? att["attachmentId"] : "unknown";
  const mediaType = typeof att["mediaType"] === "string" ? att["mediaType"] : "unknown";
  const bytes = typeof att["bytes"] === "number" ? att["bytes"] : "unknown";
  const width = typeof att["width"] === "number" ? att["width"] : "unknown";
  const height = typeof att["height"] === "number" ? att["height"] : "unknown";
  const name = typeof att["name"] === "string" && att["name"] !== "" ? ` name=${att["name"]}` : "";
  return {
    type: "text",
    text:
      `[image omitted to fit request image limits; attachmentId=${id}${name} ` +
      `mediaType=${mediaType} width=${width} height=${height} bytes=${bytes}. ` +
      `原图仍在会话附件里，可让用户重发或按 attachmentId 找回。]`,
  } as unknown as DshContentBlock;
}

/**
 * 把消息里的图片块解析成**内联数据 URL**(只动 image 块,其余原样返回)。
 *
 * ⚠️ 为什么必需:DSH 的图片块只带附件引用,宿主对 adapter 的图片契约
 * (`imageRequestTarget`)只给宽/高/字节数、**不给字节内容** —— 想要字节必须
 * 自己经 `ctx.attachments.readImageRequest()` 读。不解析 = 图永远到不了网关
 * (用户「会话模型看不到图」的根因)。
 *
 * 已经能直接取到 URL 的块(自带 url/data_url/裸 base64)原样保留,交给
 * {@link imageUrlOf} 的宽容探测。没有附件服务(纯 Web 宿主)时图片块按旧行为
 * 丢弃 —— 文字照常。
 */
export async function resolveImagesInMessages(
  messages: DshMessage[],
  attachments: DshAttachmentService | undefined,
  targetOf: (ref: DshImageAttachmentRef) => DshImageTarget,
  signal?: AbortSignal,
): Promise<DshMessage[]> {
  const anyImage = messages.some((m) => (m.content ?? []).some((b) => b.type === "image"));
  if (!anyImage) return messages;
  const cache = new Map<string, string | null>();
  const out: DshMessage[] = [];
  for (const message of messages) {
    const blocks = message.content ?? [];
    if (!blocks.some((b) => b.type === "image")) {
      out.push(message);
      continue;
    }
    const next: DshContentBlock[] = [];
    for (const block of blocks) {
      if (block.type !== "image") {
        next.push(block);
        continue;
      }
      // ⚠️ **先判 `offloaded === true` 再判 url**(2026-12-25):宿主 image-offload
      // 插件标旧图时可能在块上同时留下 url/data_url;若先走 imageUrlOf 就会把
      // 本该省略的整张图又读回请求里,预算永远降不下来。占位不读任何附件。
      if ((block as { offloaded?: unknown }).offloaded === true) {
        next.push(offloadedImageBlock(block));
        continue;
      }
      if (imageUrlOf(block) !== null) {
        next.push(block);
        continue;
      }
      // ⚠️ **读不到附件时留占位,不静默删块**(2026-11-10 用户报「无法读取会话附图」)。
      //
      // 旧行为:直接 `continue` 把块丢掉 —— 结果模型**完全不知道用户发过图**,
      // 于是它只会说「你没发图」或者干脆忽略,用户却明明贴了图。
      // 这与「网关丢图」是同一类症状的另一种成因:不是图被裁掉,是图从来没到。
      //
      // 现在换成一条明确的占位文本:模型能如实说「这张图我这边读不到」,
      // 用户也就能判断该重发或改走文件路径。
      if (attachments === undefined) {
        next.push(imageUnreadableBlock("当前宿主没有附件服务"));
        console.warn("[as-one] 图片附件未解析:宿主没有 attachments 服务(resolveAttachments 返回 undefined)");
        continue;
      }
      const url = await attachmentImageUrl(block, attachments, targetOf, cache, signal);
      if (url === null) {
        next.push(imageUnreadableBlock("附件读取失败"));
        continue;
      }
      next.push({ ...(block as { type: string }), url } as unknown as DshContentBlock);
    }
    out.push({ ...message, content: next });
  }
  return out;
}

/** 图片预算命中时交给宿主 image-offload 插件的裁决。 */
export interface RequestImageOffloadFailure {
  /** 需省略的**最旧**图片张数(≥1,宿主按模型请求顺序标 offloaded:true)。 */
  offloadImages: number;
  /** 当前请求里全部可省略图片的序列化字节合计。 */
  totalBytes: number;
  /** 预算上限(默认 {@link AS_ONE_REQUEST_IMAGE_BUDGET_BYTES})。 */
  budgetBytes: number;
}

/**
 * 请求图片总量预算检查 → 需 offload 的最旧图片张数(2026-12-25 用户定案)。
 *
 * 口径与 DSH 官方 base64 预算一致:按**请求顺序**收集所有可省略的图片出现 ——
 * `role !== "assistant"` 的消息里 `type === "image"` 且 `offloaded !== true` 且
 * `imageUrlOf(block)` 是 data URL;每张大小 = 该 data URL 字符串长度(已含派生后
 * 版本与 base64 开销)。非 data URL(http)计 0;`offloaded:true` 块已由
 * {@link resolveImagesInMessages} 占位化成 text,不在这里重复计数。
 *
 * ⚠️ **最新(最后一张)保留图永不省略**(2026-12-25 用户定案「单张大图问题面向
 * 所有渠道和供应商」):
 * - 单图(count==1)超预算 → 返回 undefined,不抛 IMAGE_OFFLOAD_REQUIRED,让全尺寸
 *   原图照常发上游(不能靠 offload 省略最新图,也不能降分辨率/重压画质;若上游仍
 *   413,由网关 413 换档找可接收的成员/端点,或映射 CONTEXT_WINDOW_EXCEEDED
 *   触发一次摘要压缩兜底;需要逐像素细节时可对原图局部裁剪后再读,非本仓库范围)。
 * - 多图超预算 → 从**最旧**开始省略直到剩余 ≤ budget,返回张数 N(≤ count-1);
 *   即使减到只剩最新 1 张仍超预算也停手,返回 count-1(永不全删)。
 * 该判据与 channel/provider 无关,对 as-one 所有模型/逻辑模型/直连成员统一生效。
 *
 * @param budgetBytes 预算上限;非正/非有限预算视为不限制(不报错)
 */
export function requestImageOffloadFailure(
  messages: DshMessage[],
  budgetBytes: number = AS_ONE_REQUEST_IMAGE_BUDGET_BYTES,
): RequestImageOffloadFailure | undefined {
  if (!Number.isFinite(budgetBytes) || budgetBytes <= 0) return undefined;
  const sizes: number[] = [];
  for (const message of messages ?? []) {
    if (message.role === "assistant") continue;
    for (const block of message.content ?? []) {
      if (block.type !== "image") continue;
      if ((block as { offloaded?: unknown }).offloaded === true) continue;
      const url = imageUrlOf(block);
      if (url === null) continue;
      sizes.push(url.startsWith("data:") ? url.length : 0);
    }
  }
  const totalBytes = sizes.reduce((a, b) => a + b, 0);
  if (totalBytes <= budgetBytes) return undefined;
  // 单图豁免:最新那张也是唯一那张,绝不 offload。
  if (sizes.length <= 1) return undefined;
  let remaining = totalBytes;
  let offloadImages = 0;
  // 只省略到「还剩最新 1 张」为止(N ≤ count-1),最后一张永远保留。
  for (let i = 0; i < sizes.length - 1; i += 1) {
    if (remaining <= budgetBytes) break;
    remaining -= sizes[i]!;
    offloadImages += 1;
  }
  return { offloadImages, totalBytes, budgetBytes };
}

/**
 * 一条 user 消息 → OpenAI 多模态 content(文本 + 图片分段)。
 *
 * 无图时返回**纯字符串**(保持历史消息的最小形状,不给上游多余结构);
 * 有图时返回分段数组,顺序沿用 DSH 的块序(文本段保留原文,图片段转 image_url)。
 *
 * ⚠️ 只在 user 消息上做:assistant / tool / system 的 content 形状保持不变
 * (见 toChatMessages 的其余分支)。
 */
function userContentOf(message: DshMessage): ChatMessageContent {
  const parts: ChatContentPart[] = [];
  for (const block of message.content ?? []) {
    if (block.type === "text") {
      const text = blockText(block);
      if (text !== "") parts.push({ type: "text", text });
      continue;
    }
    const url = imageUrlOf(block);
    if (url !== null) parts.push({ type: "image_url", image_url: { url } });
  }
  // 没有图片段 → 退回纯字符串(哪怕为空,与旧行为一致)。
  const hasImage = parts.some((p) => p.type === "image_url");
  if (!hasImage) {
    const text = messageText(message);
    return text;
  }
  return parts;
}

/**
 * DSH 消息历史 → OpenAI `messages`。
 *
 * `options.system` 是**独立字段**(不在 messages 里),而历史里也可能带 system /
 * developer 块(in-history 语义)。这里统一收拢成**一条**前置 system —— 与参考
 * 实现 `[options.system, historySystem].filter(Boolean).join("\n\n")` 同口径。
 */
export function toChatMessages(options: DshGenerateOptions): ChatMessage[] {
  const systemParts: string[] = [];
  if (typeof options.system === "string" && options.system.trim()) systemParts.push(options.system);

  const messages: ChatMessage[] = [];
  for (const message of options.messages ?? []) {
    switch (message.role) {
      case "system":
      case "developer": {
        const text = messageText(message);
        if (text) systemParts.push(text);
        break;
      }
      case "assistant": {
        const text = messageText(message);
        const reasoning = (message.content ?? [])
          .filter((b) => b.type === "reasoning")
          .map((b) => blockText(b))
          .join("");
        const toolCalls: ChatToolCall[] = (message.content ?? [])
          .filter((b) => b.type === "tool-call")
          .map((b) => ({
            id: String((b as { id?: unknown }).id ?? ""),
            type: "function" as const,
            function: {
              name: String((b as { name?: unknown }).name ?? ""),
              arguments: String((b as { arguments?: unknown }).arguments ?? ""),
            },
          }))
          .filter((tc) => tc.id !== "" || tc.function.name !== "");
        messages.push({
          role: "assistant",
          // 只有 tool_calls 没有正文时给空串:`ChatMessageContent` 不收 null,
          // 而上游对 `content: ""` + `tool_calls` 的接受度比 null 更好。
          content: text,
          ...(reasoning ? { reasoning_content: reasoning } : {}),
          ...(toolCalls.length > 0 ? { tool_calls: toolCalls } : {}),
        });
        break;
      }
      case "tool": {
        // tool 结果可能带图 —— `read_image` 的返回就是「文字信封 + 图片块」。只取
        // text 会丢掉图,所以这里走与 user 消息同一套分段:有图时 content 是
        // OpenAI 多模态数组(网关图像桥按段扫描;视觉端点则原样透传)。
        const parts: ChatContentPart[] = [];
        const toolText = messageText(message);
        if (toolText !== "") parts.push({ type: "text", text: toolText });
        for (const block of message.content ?? []) {
          if (block.type !== "image") continue;
          const url = imageUrlOf(block);
          if (url !== null) parts.push({ type: "image_url", image_url: { url } });
        }
        messages.push({
          role: "tool",
          // 无图时保持纯字符串(历史消息的最小形状不变)。
          content: parts.some((p) => p.type === "image_url") ? parts : toolText,
          tool_call_id: message.toolCallId ?? "",
        });
        break;
      }
      default: {
        // user 消息:可能带图片块 → 转 OpenAI 多模态 content(无图时仍是纯字符串)。
        messages.push({ role: "user", content: userContentOf(message) });
      }
    }
  }

  if (systemParts.length > 0) messages.unshift({ role: "system", content: systemParts.join("\n\n") });
  return messages;
}

/**
 * DSH 消息 → **块投影**（`UpstreamRequest.blocks`）。
 *
 * 为什么带它：网关内部是 chat 形状，而 Messages 线族要块。没有块投影时，
 * DSH → minimax 是「blocks → chat → messages」两次形状转换；带上之后，
 * Messages 渠道直接「blocks → messages」一次落地（跳数账见计划 §2）。
 *
 * 只做**形状搬运**，不做协议判断：要不要用、怎么落字段由 `core/wire` 决定。
 * 图片沿用 `resolveImagesInMessages` 已经解析好的 data URL / http(s) 地址。
 */
export function toWireBlocks(options: DshGenerateOptions): BlockRequest {
  const messages: BlockMessage[] = [];
  for (const message of options.messages ?? []) {
    const content: WireBlock[] = [];
    if (message.role === "tool") {
      const text = messageText(message);
      if (text !== "") content.push({ type: "text", text });
      for (const block of message.content ?? []) {
        if (block.type !== "image") continue;
        const url = imageUrlOf(block);
        if (url !== null) content.push({ type: "image", url });
      }
      messages.push({
        role: "tool",
        content,
        ...(message.toolCallId !== undefined && message.toolCallId !== "" ? { toolCallId: message.toolCallId } : {}),
      });
      continue;
    }
    for (const block of message.content ?? []) {
      if (block.type === "text" || block.type === "reasoning") {
        const text = blockText(block);
        if (text !== "") content.push({ type: block.type, text });
      } else if (block.type === "image") {
        const url = imageUrlOf(block);
        if (url !== null) content.push({ type: "image", url });
      } else if (block.type === "tool-call") {
        const call = block as { id?: unknown; name?: unknown; arguments?: unknown };
        content.push({
          type: "tool-call",
          id: String(call.id ?? ""),
          name: String(call.name ?? ""),
          arguments: String(call.arguments ?? ""),
        });
      }
    }
    messages.push({ role: message.role, content });
  }
  const tools = (options.tools ?? [])
    .filter((t) => typeof t?.name === "string" && t.name.length > 0)
    .map((t) => ({ name: t.name, description: t.description, parameters: t.parameters }));
  return {
    ...(typeof options.system === "string" && options.system.trim() !== "" ? { system: options.system } : {}),
    messages,
    ...(tools.length > 0 ? { tools } : {}),
  };
}

/** DSH 工具定义 → OpenAI function 形状。 */function toChatTools(options: DshGenerateOptions): ChatToolDefinition[] | undefined {
  const tools = options.tools;
  if (!Array.isArray(tools) || tools.length === 0) return undefined;
  return tools
    .filter((t) => typeof t?.name === "string" && t.name.length > 0)
    .map((t) => ({
      type: "function" as const,
      function: { name: t.name, description: t.description, parameters: t.parameters },
    }));
}

/**
 * `GenerateOptions` → 上游请求。
 *
 * ⚠️ `max_tokens` 与 `maxTokensClient` 都要给:前者是本轮发往上游的预算,
 * 后者是**未钳制**的客户端原值 —— 换档重试时 `clampMaxTokens` 必须从原值重算
 * (拿上一轮钳过的值再 min 会越试越小)。
 */
export function toUpstreamRequestFromOptions(options: DshGenerateOptions): UpstreamRequest {
  const maxTokens = positiveInt(options.maxTokens);
  return {
    model: options.model,
    messages: toChatMessages(options),
    // 块投影：Messages 线族据此「blocks → messages」一次落地（chat 族不读它）。
    blocks: toWireBlocks(options),
    stream: true,
    temperature: options.temperature,
    max_tokens: maxTokens,
    maxTokensClient: maxTokens,
    stop: Array.isArray(options.stop) && options.stop.length > 0 ? options.stop : undefined,
    tools: toChatTools(options),
    ...(options.reasoningEffort ? { reasoning_effort: options.reasoningEffort } : {}),
    // 会话亲和:宿主每个会话给一个 sessionId,与 /v1 路由侧的 session_id 同义。
    prompt_cache_key: options.sessionId,
    extra: { session_id: options.sessionId },
    clientSignal: options.signal,
  };
}

// ---------------------------------------------------------------------------
// 响应方向:OpenAI chunk → DSH StreamChunk
// ---------------------------------------------------------------------------

/**
 * 上游 usage → 宿主 usage(字段名完全不同,必须逐字段搬)。
 *
 * ⚠️ **口径差**:宿主的 `inputTokens` 是**未缓存输入**(Anthropic 语义,
 * `uncachedInputTokens: usage.inputTokens` 直接照搬),而 OpenAI 的
 * `prompt_tokens` 是**含** cached 的超集。原样搬过去会让宿主的命中率
 * `cacheRead / (input + cacheRead)` 把缓存算两遍 —— 实测真实 45.6% 被显示成
 * 31.3%(单条 99.96% 显示成 50%)。所以这里先减掉 cached 再给宿主,
 * `totalTokens` 仍取上游 `total_tokens`(= prompt + completion),两者自洽。
 *
 * 负数兜底:个别渠道把 cached 报得比 prompt 还大,钳到 0 而不是给负值。
 */
function usageFromOpenAI(usage: Record<string, unknown>): DshUsage {
  const num = (v: unknown): number => (typeof v === "number" && Number.isFinite(v) ? v : 0);
  const details = (usage.prompt_tokens_details ?? {}) as Record<string, unknown>;
  const completionDetails = (usage.completion_tokens_details ?? {}) as Record<string, unknown>;
  const promptTokens = num(usage.prompt_tokens);
  const outputTokens = num(usage.completion_tokens);
  /**
   * 缓存拆分(M1):messages 方言会额外带 Anthropic 原名字段。
   * 有就按「读/写分列」处理(那正是 DSH `DshUsage` 的口径),没有才回落到
   * OpenAI 的 `cached_tokens` 单格。
   */
  const explicitRead = typeof usage.cache_read_input_tokens === "number" ? num(usage.cache_read_input_tokens) : undefined;
  const explicitWrite = typeof usage.cache_creation_input_tokens === "number" ? num(usage.cache_creation_input_tokens) : undefined;
  const cacheReadTokens = explicitRead ?? num(details.cached_tokens);
  const cacheWriteTokens = explicitWrite ?? 0;
  const inputTokens = Math.max(0, promptTokens - cacheReadTokens - cacheWriteTokens);
  const out: DshUsage = {
    inputTokens,
    outputTokens,
    totalTokens: num(usage.total_tokens) || promptTokens + outputTokens,
  };
  if (cacheReadTokens > 0) out.cacheReadTokens = cacheReadTokens;
  if (cacheWriteTokens > 0) out.cacheWriteTokens = cacheWriteTokens;
  const reasoningTokens = num(completionDetails.reasoning_tokens);
  if (reasoningTokens > 0) out.reasoningTokens = reasoningTokens;
  return out;
}

/** OpenAI `finish_reason` → 宿主 finish kind。 */
export function finishKindOf(reason: string | null | undefined): DshFinishReason["kind"] {
  if (reason === "length") return "max-tokens";
  if (reason === "tool_calls" || reason === "function_call") return "tool-calls";
  return "stop";
}

/** 一个已打开块的累积状态。 */
interface OpenBlock {
  index: number;
  type: "text" | "reasoning" | "tool-call";
  text: string;
  toolCallId?: string;
  toolName?: string;
}

/**
 * OpenAI delta 流 → DSH 块流。
 *
 * 上游没有「块」的概念,所以这里按**出现顺序**给每种内容分配 index:
 * 同一种内容(如 reasoning)始终占同一个 index,换类型才开新 index。
 * 收尾时按 index 升序关闭所有块 —— 宿主 `validateStream` 要求 finish 时
 * `open.size === 0`。
 */
/** abort 信号 → 一个立即 reject 的 Promise(与 `iter.next()` 赛跑用)。 */
function abortSignalPromise(signal: AbortSignal): Promise<never> {
  return new Promise((_resolve, reject) => {
    if (signal.aborted) {
      reject(abortError());
      return;
    }
    signal.addEventListener("abort", () => reject(abortError()), { once: true });
  });
}

export async function* translateStream(
  source: AsyncIterable<ChatCompletionChunk>,
  modelName: string,
  signal?: AbortSignal,
  redactEnabled = true,
): AsyncGenerator<DshStreamChunk> {
  const blocks = new Map<string, OpenBlock>(); // key: "text" | "reasoning" | `tool:${n}`
  const order: OpenBlock[] = [];
  let usage: DshUsage | undefined;
  let finishReason: string | null = null;
  let toolSeq = 0;

  const openBlock = function* (key: string, type: OpenBlock["type"]): Generator<DshStreamChunk> {
    const existing = blocks.get(key);
    if (existing) return;
    const block: OpenBlock = { index: order.length, type, text: "" };
    blocks.set(key, block);
    order.push(block);
    yield { type: "block-start", index: block.index, blockType: type };
  };

  const iterator = source[Symbol.asyncIterator]();
  try {
    for (;;) {
      // ⚠️ DSH 停止会话的**主动**检查(用户 2026-11-06「终止会话不要等过久」)。
      // `for await` 的问题是它阻塞在 `await next()` 上 —— 本地合成流
      // (sensenova 由连接器内存拼块)若在等上游数据,循环体里的检查
      // 永远轮不到。这里用 Promise.race 让 abort 与「取下一块」赛跑:
      // 命中 abort 立即抛,不等生成器吐完。
      const next: Promise<IteratorResult<ChatCompletionChunk>> =
        signal === undefined ? iterator.next() : Promise.race([iterator.next(), abortSignalPromise(signal)]);
      const { done, value: chunk } = await next;
      if (done) break;
      // 🔐 输出边界还原（用户 2026-12-21 定案）：占位符必须在模型输出回给 DSH
      // 的那一刻换回真值，DSH 记录/看到的是原文。translateStream 是所有 DSH
      // 模型输出的唯一汇聚点（4000 端口转发 / 直连兜底都走这里），在这一层
      // 兜底还原，避免任何一层 wrap 被绕过时把 `{{API_KEY_...}}` 写进会话。
      // 脱敏关闭时 restoreOutChunk 是 no-op（不会误还原用户输入里的字面量）。
      const restored = restoreOutChunk(chunk, { enabled: redactEnabled });
      if (restored.usage) usage = usageFromOpenAI(restored.usage as unknown as Record<string, unknown>);
      const choice = restored.choices?.[0];
      if (!choice) continue;
      if (choice.finish_reason) finishReason = choice.finish_reason;
      const delta = choice.delta ?? {};

      if (typeof delta.reasoning_content === "string" && delta.reasoning_content.length > 0) {
        yield* openBlock("reasoning", "reasoning");
        const block = blocks.get("reasoning")!;
        block.text += delta.reasoning_content;
        yield { type: "reasoning-delta", index: block.index, text: delta.reasoning_content };
      }

      if (typeof delta.content === "string" && delta.content.length > 0) {
        yield* openBlock("text", "text");
        const block = blocks.get("text")!;
        block.text += delta.content;
        yield { type: "text-delta", index: block.index, text: delta.content };
      }

      for (const call of delta.tool_calls ?? []) {
        // 上游用 `index` 区分并行工具调用;缺省时按出现顺序自己编号。
        const slot = typeof call.index === "number" ? call.index : toolSeq++;
        const key = `tool:${slot}`;
        let block = blocks.get(key);
        if (!block) {
          yield* openBlock(key, "tool-call");
          block = blocks.get(key)!;
        }
        const id = call.id ?? "";
        const name = call.function?.name ?? "";
        const args = call.function?.arguments ?? "";
        if (id) block.toolCallId = id;
        if (name) block.toolName = name;
        block.text += args;
        yield {
          type: "tool-call-delta",
          index: block.index,
          id: block.toolCallId ?? `call-${block.index}`,
          ...(block.toolName ? { name: block.toolName } : {}),
          argumentsDelta: args,
        };
      }
    }
  } catch (err) {
    // 已经开过块就必须关掉,否则 finish 会因为 open.size>0 被宿主判失败。
    for (const block of order) yield blockEndOf(block);
    throw toLlmError(err, `As One 上游流中断(${modelName})`);
  }

  for (const block of order) yield blockEndOf(block);

  const kind = finishKindOf(finishReason);
  // 与参考实现同一判据:零块就是「上游什么都没回」。宿主对这种流不会报错
  // (语法合法),但它会拼出一条空白的助手消息 —— 那是更难查的故障,所以在
  // 这里以 EMPTY_RESPONSE 显式失败(该码在宿主默认退避名单里,会重试)。
  // 2026-12-01 放宽:不再要求 kind === "stop"。零内容 + finish_reason:"length"
  //(被上游截断到空)同样不可用 —— 判据只看「有没有任何内容块」。
  if (order.length === 0) {
    throw new AsOneLlmError(`As One 未返回任何内容(${modelName})`, "EMPTY_RESPONSE");
  }
  if (usage) yield { type: "usage", usage };
  yield { type: "finish", reason: { kind } };
}

/** 关闭一个块:`block-end` 带的是**累积后的完整内容**。 */
function blockEndOf(block: OpenBlock): DshStreamChunk {
  const content: DshContentBlock =
    block.type === "tool-call"
      ? {
          type: "tool-call",
          id: block.toolCallId ?? `call-${block.index}`,
          name: block.toolName ?? "",
          arguments: block.text,
        }
      : { type: block.type, text: block.text };
  return { type: "block-end", index: block.index, block: content };
}

// ---------------------------------------------------------------------------
// 压缩请求(compact)
// ---------------------------------------------------------------------------

/**
 * compact 分块的输入预算(按目标模型的窗口现算,不写死)。
 *
 * 上一版写死 24,000 → 块预算 19,200,一个 3M token 的会话要切 **179 块**,
 * 串行跑完要几十分钟。窗口的 50% 封顶 160k:再大单块的 prefill 也会被上游
 * 按 TPM 拦(实测 `inference exceeds tpm/rpm limit`),而且归并压力更大。
 */
const COMPACT_BUDGET_RATIO = 0.5;
const COMPACT_BUDGET_MIN = 16_000;
const COMPACT_BUDGET_MAX = 160_000;
/** 窗口未知(逻辑模型的 `max_input_tokens` 常常是空)时的保守预算。 */
const COMPACT_BUDGET_FALLBACK = 48_000;
/** 同时跑几块 —— 每块一次独立上游调用,并发受调度器的端点容量约束。 */
const COMPACT_CONCURRENCY = 3;
/** 块很多(大区域)时的并发上限:并发才是几十块场景里真正省时间的东西。 */
const COMPACT_CONCURRENCY_MAX = 6;
/**
 * 归并输出上限。
 *
 * 4,096 而不是 8,192:归并是一次**串行尾延迟**(要等所有块出来才能开始),
 * 输出 token 数直接换成墙钟时间。8,192 tok 的输出在 50 tok/s 的模型上就是
 * 160 秒 —— 比整个分块阶段还长,而检查点写 8k 还是 4k 对后续对话几乎没差别。
 */
const COMPACT_MERGE_TOKENS = 4_096;
const COMPACT_CHUNK_PROMPT =
  "把下列会话片段压缩成简洁要点。只输出要点本身:保留精确文件路径、命令、错误原文、" +
  "标识符、数值与提交号;不要输出你的分析过程、推理或自言自语,不要复述工具输出原文或逐行代码," +
  "不要重复同一句话,不要输出额外解释。" +
  "输出语言与会话主体保持一致(中文会话用中文),专有名词、路径、命令、错误原文一律不翻译;" +
  "用户明确否定、暂缓或要求人工确认的事项必须逐字保留,并标明是「禁止/暂缓」而非「待办」" +
  "(这决定下一轮不能做什么)。\n\n";

/** 模型窗口 → 分块输入预算。 */
export function compactInputBudget(windowTokens: number | undefined): number {
  if (!(typeof windowTokens === "number") || !Number.isFinite(windowTokens) || windowTokens <= 0) {
    return COMPACT_BUDGET_FALLBACK;
  }
  return Math.max(
    COMPACT_BUDGET_MIN,
    Math.min(COMPACT_BUDGET_MAX, Math.floor(windowTokens * COMPACT_BUDGET_RATIO)),
  );
}

/**
 * 有上限的并发池:按 `limit` 逐批推,失败不打断其它块。
 *
 * 刻意不用「一次发 N 个 Promise.all」——块数可能上百,一次全发会把调度器的
 * 并发账本打满、把用户的下一条消息挤死,还会同时撞上游 TPM。
 */
async function eachLimit<T>(
  items: readonly T[],
  limit: number,
  run: (item: T, index: number) => Promise<void>,
): Promise<void> {
  const width = Math.max(1, Math.min(Math.trunc(limit) || 1, items.length));
  let cursor = 0;
  const worker = async (): Promise<void> => {
    for (;;) {
      const index = cursor;
      cursor += 1;
      if (index >= items.length) return;
      await run(items[index] as T, index);
    }
  };
  await Promise.all(Array.from({ length: width }, () => worker()));
}

const sleepMs = (ms: number): Promise<void> => new Promise((resolve) => setTimeout(resolve, ms));

/**
 * 把一组行对半切开(单行时按字符切)。切不动 → null。
 *
 * 「切不动」只发生在字符级也已经很短时 —— 那种情况再切只会得到一个
 * 无意义的片段,不如如实报失败。
 */
function splitLinesInHalf(lines: readonly string[]): [string[], string[]] | null {
  if (lines.length >= 2) {
    const mid = Math.ceil(lines.length / 2);
    return [lines.slice(0, mid), lines.slice(mid)];
  }
  const line = lines[0] ?? "";
  if (line.length < 512) return null;
  const mid = Math.floor(line.length / 2);
  return [[line.slice(0, mid)], [line.slice(mid)]];
}

/** 客户端有没有走掉(包一层是为了每次都现读,不被上一处 `=== true` 收窄类型)。 */
function abortedNow(signal: AbortSignal | undefined): boolean {
  return signal?.aborted === true;
}

// ---------------------------------------------------------------------------
// adapter
// ---------------------------------------------------------------------------

export interface AsOneLlmAdapterOptions {
  /** 覆盖注册 id(测试用)。 */
  provider?: string;
  /** 覆盖显示名。 */
  providerName?: string;
  /**
   * 宿主 `attachments` 服务的惰性取用口(每次请求现取 —— 服务可能晚于本 adapter
   * 挂载,或者根本没有;没有时 adapter 如实降级丢掉图片块)。
   *
   * 用**回调**而不是直接传服务实例:插件 `ctx.inject(["llm"], …)` 注册 adapter
   * 时 attachments 可能还没挂,拿一次快照会永远拿不到。
   */
  resolveAttachments?: () => DshAttachmentService | undefined;
  /**
   * 重路由设置的**现读口**(来自 `setting` 表,见 `reroute.ts`)。
   *
   * 传函数而不是快照:面板保存设置后,下一个请求就要换车道,不能等重载。
   * **缺省 = 不重路由**:任何 `purpose` 都按客户端给的模型走。
   */
  reroutes?: () => RerouteSettings;
  /**
   * 额度预热门（启动后首个请求先刷新到期时间再选路）。
   *
   * ⚠️ **必须注入**（2026-11-16 用户反复报「启动后首个请求仍走 trae」的真根因）：
   * DSH 的请求**不走** HTTP 路由 —— 宿主 `ctx.inject(["llm"])` 注册本 adapter 后，
   * 对话请求是**进程内** `adapter.stream()` 直接调 `rt.resolveUpstream()`。
   * 所以 `routes.ts` 里那句 `await awaitWarmup()` 对 DSH 自己的请求**完全不起作用**：
   * 进程刚启动时额度表是空的，due-first 退化成 members 配置序（`deepseek-flash`
   * 配置序第一个正是 `trae`），而 HTTP 路由上的预热只影响外部 `/v1/*` 调用方。
   *
   * 接入口径与 HTTP 路由一致：**每次** stream 前 await（门内部幂等，只有第一次
   * 真等刷新，之后 `needsRefresh()` 无效才重刷，其余直接返回）。
   */
  warmup?: { wait(): Promise<unknown> };
  /**
   * 2026-12-17 用户定案：DSH 的模型请求默认改走本地 4000 网关（让 bili/bill
   * 在出口 fetch 上看到 `http://127.0.0.1:4000`）。传 false 可关闭、回落进程内直连。
   * 缺省开启；网关没起来/连接失败时自动回落直连，并在首次失败告警一次。
   */
  localPortForward?: boolean;
}

/**
 * 适配器本体。一个实例对应一个 As One 运行时。
 *
 * ⚠️ **不是"实现五个必需方法就行"**。宿主 `LlmAdapter` 基类虽然为 `providerInfo`
 * / `providerRetryPolicy` / `imageRequestPricing` / `imageRequestTarget` /
 * `listModels` / `resolveModel` / `prepareCall` / `stream` 都写了默认实现,
 * 但本类是**普通类**(宿主包只有 .js 没有 .d.ts,运行时不 import),继承链不存在
 * ⇒ 基类默认实现**一个都不会生效**。宿主调用处大量写成
 * `adapter.xxx(...)`(可选链只护前面的 `get()`),漏一个方法就是
 * `TypeError: ... is not a function` —— 2026-11-01 的
 * `imageRequestPricing is not a function` 就是这么来的(声明了 image 模态之后,
 * 宿主的 token meter 才开始调它)。新增能力时**先把基类方法表对一遍**。
 */
export class AsOneLlmAdapter implements DshLlmAdapter {
  private readonly provider: string;
  private readonly providerName: string;
  private readonly resolveAttachments: (() => DshAttachmentService | undefined) | undefined;
  private readonly reroutes: () => RerouteSettings;
  private readonly warmup: { wait(): Promise<unknown> } | undefined;
  private readonly localPortForward: boolean;
  constructor(
    private readonly rt: Pick<
      AsOneRuntime,
      "listModels" | "resolveModelEntry" | "resolveUpstream" | "onRequestDone"
    > & {
      /** 设置只读口（脱敏开关/规则/白名单/fail-closed）；测试可不传。 */
      getSetting?(key: string): string | null;
      /**
       * 网关 key 的来源（与 4000 固定端口的 requireKey 同源）。
       *
       * 2026-12-18 实测回归：DSH 请求转发到本地 4000 后没带 Authorization，
       * 被 `requireKey` 401「缺少凭据的网关 key」。`src/index.ts` 传的是完整
       * runtime（自带 keyProvider），但这里 Pick 太窄没带上；测试/窄装配点
       * 可以不给，缺省按「无网关 key」处理（未配置 ONE_API_KEY 时服务端放行）。
       */
      keyProvider?: { getKey?(): string | null | undefined };
    },
    opts: AsOneLlmAdapterOptions = {},
  ) {
    this.provider = opts.provider ?? AS_ONE_PROVIDER;
    this.providerName = opts.providerName ?? AS_ONE_PROVIDER_NAME;
    this.resolveAttachments = opts.resolveAttachments;
    this.reroutes = opts.reroutes ?? (() => ({}));
    this.warmup = opts.warmup;
    this.localPortForward = opts.localPortForward !== false;
  }

  /**
   * 模型 → 渠道名（供图片压缩的「只压 CodeArts」判定）。
   *
   * ModelEntry 对真实模型的 `owned_by` 就是 provider 名（见 panel/modelcatalog.ts
   * 的 `owned_by: provider`）；逻辑模型的 `owned_by` 是 "as-one"，不含渠道信息，
   * 此时回落 adapter 自己的 provider（as-one）—— 逻辑模型的实际落点是运行时
   * 选路的结果，压缩按渠道判定无法确定，故不做特殊处理。
   */
  private channelOf(model: string): string {
    try {
      const entry = this.rt.resolveModelEntry?.(model);
      const owner = typeof entry?.owned_by === "string" ? entry.owned_by.trim() : "";
      return owner !== "" && owner !== "as-one" ? owner : this.provider;
    } catch {
      return this.provider;
    }
  }

  /**
   * 等一次额度预热（启动后首个请求先刷新到期时间，再 `resolveUpstream`）。
   *
   * ⚠️ **位置关键**：必须在 `rt.resolveUpstream()` 之前 —— 那一步内部就是
   * `scheduler.chain()`，due-first 的到期排序就在那一刻算。晚一步就等于
   * 「用空快照排完再刷」。
   *
   * 门自己吞掉「刷新失败」并放行（预热是优化，不是可用性前提）；这里只兜住
   * 门实现被替换成会抛的版本，避免把一次预热异常升级成「模型不可用」。
   */
  private async awaitWarmup(): Promise<void> {
    if (this.warmup === undefined) return;
    try {
      await this.warmup.wait();
    } catch (err) {
      console.warn("[as-one] 额度预热等待失败，已放行请求", err);
    }
  }

  /**
   * 图像桥是否开启 —— 只读**重路由设置的 `vision`**,不额外存一份开关。
   *
   * `modelInfoOf` 的输入模态声明要据此分叉(用户 2026-11-29 定案):
   * 桥开着时一律声明 image(图要先进网关再桥接);桥关着时只对
   * `supports_vision` 为真的模型声明 image。
   *
   * 为什么现读而不是构造时固定:面板保存 `route.vision` 后要**下一个请求**就生效,
   * 与 `reroute.ts` 的「现读」口径一致。
   */
  private bridgeEnabled(): boolean {
    return this.reroutes().vision !== undefined;
  }

  /** `id` 必须**逐字**等于注册时的 provider,否则宿主判 `INVALID_ADAPTER`。 */
  providerInfo(provider: string): { id: string; name: string } {
    return { id: provider, name: this.providerName };
  }

  /** 退避策略交给宿主默认(`{mode:"normal", maxRetries:5, …}`)。 */
  providerRetryPolicy(): undefined {
    return undefined;
  }

  /**
   * 本路由的**图片计价**声明 —— 宿主 token meter 每次测量都同步调它。
   *
   * ⚠️ **这个方法不写就整条链路崩**:宿主调用处是
   * `this.adapters.get(provider)?.adapter.imageRequestPricing(provider, model)`,
   * 可选链只护前面的 `get()`;方法本身不存在时抛的是
   * `TypeError: ... imageRequestPricing is not a function`,而且发生在**计量
   * 阶段** —— 用户看到的是"请求发不出去",日志里却在 llm runtime 深处。
   * 宿主基类 `LlmAdapter` 给了默认实现(`return undefined`),但本 adapter 是
   * 普通类、不继承宿主基类(宿主只有 .js 没有 .d.ts),默认实现落不到这里。
   *
   * 为什么返回 `undefined` 而不是一套单价:As One 的上游计费口径各不相同
   * (按次 / 按图块 / 按 token),拿不出一份对所有渠道都成立的视觉 token 换算;
   * 声明一个假单价会让宿主算出一个理直气壮的错数,比"不声明、由计量方回落
   * 中性估算"更糟。
   */
  imageRequestPricing(_provider: string, _model: string): undefined {
    return undefined;
  }

  /**
   * 本路由发出去的图片尺寸/字节目标。
   *
   * 2026-12-25 11:41 用户定案「本地完全可以缩小」(看过 DeepSeek 图像理解文档后
   * 改判,取代同日早间「保留原始分辨率」的临时口径):宽高按
   * {@link projectRequestImageDimensions} 等比缩到「总像素 ≤ 1300×1300 且长边
   * ≤ 4096」,对齐上游自己做的视觉归一化;**只缩不放**,小图原样。
   *
   * 画质交给宿主:DSH attachment 服务自带 85/75/60 质量阶梯,在**已缩好的尺寸**
   * 上按 `imageTargetBytes`(2 MiB,与官方 DeepSeek 适配器同值)挑档,超软目标
   * 不缩分辨率;只有最低档仍超 `maxImageBytes`(32 MiB,DeepSeek 单图硬限)才
   * 继续缩尺寸。CodeArts 专用压缩器已整体移除 —— 全渠道走同一条 target。
   *
   * 超量兜底仍是 6 MiB 总量预算 + offload 整图省略最旧图(最新单张豁免)。
   *
   * ⚠️ 2026-12-14 修 DSH 0.3.0-rc.2 兼容(用户报「图片读不了」):宿主的
   * `attachments.readImageRequest(ref, target)` 内部读的是 `target.maxImageBytes`
   * 与 `target.imageTargetBytes`,而旧实现只填了 `maxBytes` ⇒ 两个字段都是
   * `undefined` ⇒ 宿主派生图片时抛错 ⇒ 图片块被换成占位文本「附件未能读取」。
   * 必须显式存在(`ctx.llm.imageRequestTarget()` 对 `undefined` 抛 is not a function),
   * `maxBytes` 保留给仍在读旧字段的旧宿主(与原图字节一致)。
   */
  imageRequestTarget(
    _provider: string,
    _model: string,
    image: DshRequestImage,
  ): DshImageTarget {
    const projected = projectRequestImageDimensions(image.width, image.height);
    return {
      width: projected.width,
      height: projected.height,
      maxImageBytes: AS_ONE_IMAGE_MAX_BYTES,
      imageTargetBytes: AS_ONE_IMAGE_TARGET_BYTES,
      maxBytes: image.bytes,
    };
  }

  async listModels(): Promise<DshCatalogModelInfo[]> {
    const entries = await this.rt.listModels();
    const bridge = this.bridgeEnabled();
    return entries.map((entry) => {
      const info = modelInfoOf(entry, this.provider, bridge);
      return {
        provider: this.provider,
        id: info.id,
        name: info.name,
        description: info.description,
        inputModalities: info.inputModalities,
      };
    });
  }

  async resolveModel(provider: string, model: string): Promise<DshResolvedModelInfo> {
    // ⚠️ 运行期解析**不能**用 GUI 清单(listModels):它过滤 hidden、要求凭据在场,
    // 压缩组件直连隐藏成员(如 maas/spark-x2.6-4b)会 404「As One 没有这个模型」
    // (2026-11-21 web profile 实测,free 三成员全挂 → 兜底走原生压缩)。
    // resolveModelEntry 不过滤 hidden,专门给运行期用。
    const entry = this.rt.resolveModelEntry(model);
    if (!entry) {
      throw new AsOneLlmError(`As One 没有这个模型:${model}`, "INVALID_REQUEST", { status: 404 });
    }
    return modelInfoOf(entry, provider || this.provider, this.bridgeEnabled());
  }

  async prepareCall(provider: string, model: string, signal?: AbortSignal): Promise<DshPreparedCall> {
    const resolved = await this.resolveModel(provider, model);
    if (signal?.aborted) throw abortError();
    return {
      model: resolved,
      stream: (options) => this.stream(options),
    };
  }

  /**
   * 重路由的辅助请求不读图片像素,只留**可寻址**占位(块数不变)。
   *
   * 为什么不是"删掉图块":删块会缩短块序列,同一条历史在不同轮次产出不同
   * 字节;而占位文本只由附件 id / 文件名决定,同图恒同字节。位置信息也保住了
   * —— 模型仍然知道"这里原本有一张图"。
   */
  private placeholderImages(messages: DshMessage[]): DshMessage[] {
    return messages.map((message) => ({
      ...message,
      content: (message.content ?? []).map((block) => {
        if (block.type !== "image") return block;
        const att = (block as { attachment?: { attachmentId?: string; name?: string } }).attachment;
        const ref = att?.attachmentId ?? att?.name ?? "unknown";
        return { type: "text", text: `[image: ${ref}]` } as unknown as DshContentBlock;
      }),
    }));
  }

  /**
   * 分块摘要 →（必要时）单级归并 → 合成宿主认得的块流(只借用压缩算法)。
   *
   * 2026-11-14 提速重做,五件事:
   * 1. **块预算按目标模型窗口算**(`compactInputBudget`),不再写死 24k;
   * 2. **块并行**(`COMPACT_CONCURRENCY` 路),每块独立会话号,免得同一条亲和
   *    pin 把并发挤成串行(`concurrency=1` 的端点会直接 `all_busy`);
 * 3. **片段必由模型整理归并**(`needsMerge`,2026-11-15 用户定案):压出多个
 *    片段就再让模型重读全部片段、按主题重组去噪,交出一份连贯检查点;
 *    生成退化的长重复行先用 `cleanDigest` 确定性压掉,拼块只作为归并失败
 *    时的降级。归并输出预算按摘要总预算现算,避免小区域写出超长摘要;
   * 4. **单块失败不拖垮整次**:重试一次(限流退避),仍失败就跳过 —— 只要还有
   *    一块成功,就还能交出一份能用的检查点;
   * 5. **会话模型兜底**(`fallbackModel`,2026-11-14 用户定案):压缩车道重试
   *    无门时,块最后落到会话正在用的模型上再试一次 —— 换档前后的真实模型
   *    都在会话逻辑模型的池子里,回落逻辑模型即全覆盖;窗口由会话模型自己的
   *    真实成员把关(块体量照传 `minInputTokens`,装不下的成员路由不选)。
   */
  private async *compactStream(
    upstream: Upstream,
    request: UpstreamRequest,
    model: string,
    fallbackModel?: string,
  ): AsyncGenerator<DshStreamChunk> {
    const started = Date.now();
    const windows = await this.windowsOf(model);
    // 预算按**成员里最大的窗口**算(真实模型就是它自己):块越大往返越少。
    // 不再是「最小成员」—— 那个值会把 1M 成员的块压到 32k,块数翻几倍。
    // 安全由两件事保证:请求上带 `minInputTokens`(选路避开装不下的成员),
    // 以及失败时的减半重试(真落到小窗口成员也不丢内容)。
    const budget = compactInputBudget(windows.max ?? windows.min);
    const plan = planCompactChunks(request.messages, { inputBudgetTokens: budget });
    const baseSession = String(request.extra?.session_id ?? request.prompt_cache_key ?? "anon");
    // 块多的时候把并发抬到上限:大区域(几十块)才是并发真正省时间的地方,
    // 小块区域多开并发只会平白多占端点并发位。
    const width = plan.chunks.length >= 12 ? COMPACT_CONCURRENCY_MAX : COMPACT_CONCURRENCY;
    const concurrency = Math.max(1, Math.min(width, plan.chunks.length));

    const digests: string[] = new Array<string>(plan.chunks.length).fill("");
    let failed = 0;
    /** 走了会话模型兜底才救回来的块数(日志口径,也是兜底机制是否生效的证据)。 */
    let fallbackUses = 0;
    /** 每块一个唯一后缀:并发的两条请求不能共用同一条亲和键。 */
    let slotSeq = 0;

    /** 一块(或切小后的半块)出一次 digest。 */
    const runChunk = async (
      lines: string[],
      capTokens: number,
      depth: number,
      constrain: boolean,
    ): Promise<string> => {
      const slot = slotSeq;
      slotSeq += 1;
      const promptChars = COMPACT_CHUNK_PROMPT.length + lines.join("\n").length;
      let constrainThis = constrain;
      /** 兜底每块只试一次:会话模型也救不回来就该走减半,不能无限叠车道。 */
      let fallbackTried = false;
      for (let attempt = 1; attempt <= 3; attempt += 1) {
        const body: UpstreamRequest = {
          ...request,
          stream: false,
          messages: [{ role: "user", content: COMPACT_CHUNK_PROMPT + lines.join("\n") }],
          max_tokens: Math.max(48, Math.floor(capTokens / (depth + 1))),
          tools: undefined,
          // 选路门槛:这块报文体量多少,就只让装得下它的真实模型参与。
          // 按「字符数 / 3」高估一点(中文 1 token ≈ 1 字),宁可多排除一台。
          minInputTokens: constrainThis ? Math.max(1024, Math.ceil(promptChars / 3)) : undefined,
          // 每块一条独立的亲和键:同一条键会把并发请求排到同一个凭据上,
          // 那个凭据 `concurrency=1` 时后续请求直接 `all_busy`。
          prompt_cache_key: `${baseSession}#${slot}`,
          extra: { ...(request.extra ?? {}), session_id: `${baseSession}#${slot}` },
        };
        if (abortedNow(request.clientSignal)) return "";
        try {
          const result = await upstream.complete(body);
          const text = result.choices?.[0]?.message?.content;
          return typeof text === "string" ? text : "";
        } catch (err) {
          if (abortedNow(request.clientSignal)) return "";
          const kind = err instanceof UpstreamError ? err.kind : "server";
          // 限流要等一个配额窗口再试(2s → 5s)。切小并不能减少总 token,只是
          // 把一次 429 变成两次,所以这里只退避、不切块。
          if (kind === "rate_limit" && attempt < 3) {
            await sleepMs(attempt === 1 ? 2_000 : 5_000);
            continue;
          }
          if (attempt === 1) {
            // ① 先**放宽窗口约束**重试一次:有可能是「装得下的大窗口成员都忙/冷却」,
            //    这时候让路由自由选一台反而更划算(选到小窗口会 400,下一步再减半)。
            await sleepMs(300);
            constrainThis = false;
            continue;
          }
          // 还是失败 → 先试**会话模型兜底**(2026-11-14 用户定案),再按错误性质分流:
          // · 兜底:压缩车道(如 `free` 池)全忙/全冷却/限流时,会话正在用的模型
          //   有**独立配额**,块的体量照传 `minInputTokens`,由会话模型的池子按
          //   真实成员窗口把关 —— 换档前后的成员都在池子里,不需要单独记历史;
          // · 报文被拒(400/422):多半就是「这一块太长」,减半再试,内容一点不丢;
          // · 限流(429,已退避两次)与其它 5xx/连接/鉴权:切小只会把同一个错误
          //   复制两份,如实放弃这一块并记日志。
          if (!fallbackTried) {
            fallbackTried = true;
            const rescued = await this.completeOnFallback(
              fallbackModel,
              body,
              Math.max(1024, Math.ceil(promptChars / 3)),
            );
            if (rescued !== undefined) {
              fallbackUses += 1;
              return rescued;
            }
          }
          const worthSplitting = kind === "bad_request";
          if (!worthSplitting || depth >= 2) {
            failed += 1;
            console.warn(
              `[as-one] compact 分块失败(重试后放弃,这块内容不在摘要里):${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            return "";
          }
          const halves = splitLinesInHalf(lines);
          if (halves === null) {
            failed += 1;
            console.warn(
              `[as-one] compact 分块失败(单行且无法再切,跳过):${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            return "";
          }
          const halfCap = Math.max(48, Math.floor(capTokens / 2));
          const [a, b] = await Promise.all([
            runChunk(halves[0], halfCap, depth + 1, true),
            runChunk(halves[1], halfCap, depth + 1, true),
          ]);
          return [a, b].filter((part) => part.trim() !== "").join("\n\n");
        }
      }
      return "";
    };

    await eachLimit(plan.chunks, concurrency, async (chunk, index) => {
      digests[index] = await runChunk(chunk.lines, chunk.capTokens, 0, true);
    });

    // ── 片段整理 ──
    // 出块模型可能陷入重复退化(同一行复制几百次)。先确定性清理,再交给模型
    // 归并:既压掉噪音,也省归并输入。清理量本身是「这块是否退化」的信号 ——
    // 单块退化时也值得再花一次往返整理。
    const rawKept = digests.filter((d) => d.trim() !== "");
    let removedChars = 0;
    const kept = rawKept
      .map((d) => {
        const cleaned = cleanDigest(d);
        removedChars += cleaned.removedChars;
        return cleaned.text;
      })
      .filter((d) => d.trim() !== "");
    const rawChars = rawKept.reduce((a, d) => a + d.length, 0) || 1;
    const degenerate = removedChars > rawChars * 0.2;
    let summary = joinDigests(kept);
    let merged = false;
    let mergeNeeded = false;
    if (needsMerge(kept.length, degenerate) && !abortedNow(request.clientSignal)) {
      mergeNeeded = true;
      // 归并输出按**摘要总预算**现算,不写死 4096:小块区域(区域本身才几百
      // token)若给它 4096 的输出额度,模型会写出比被替换内容更长的摘要,
      // 直接撞宿主 `summary is not smaller than the shadowed content`。
      const digestCapTotal = plan.chunks.reduce((a, c) => a + c.capTokens, 0);
      const mergeOut = Math.max(
        256,
        Math.min(COMPACT_MERGE_TOKENS, Math.floor(digestCapTotal * 0.9)),
      );
      const mergePrompt = buildMergePrompt(kept);
      try {
        const result = await upstream.complete({
          ...request,
          stream: false,
          messages: [{ role: "user", content: mergePrompt }],
          max_tokens: mergeOut,
          tools: undefined,
          // 归并也按真实模型窗口选路:装不下整理后全部片段的成员不参与。
          minInputTokens: Math.max(1024, Math.ceil(mergePrompt.length / 3)),
          prompt_cache_key: `${baseSession}#merge`,
          extra: { ...(request.extra ?? {}), session_id: `${baseSession}#merge` },
        });
        const text = result.choices?.[0]?.message?.content;
        // 只接受「确实更紧凑」的归并结果:整理后反而明显比拼接还长,说明模型
        // 在扩写/复述,留着清理过的拼接版更可信(也避开宿主的长度校验)。
        if (
          typeof text === "string" &&
          text.trim() &&
          text.length < kept.join("\n").length * 1.2
        ) {
          summary = text;
          merged = true;
        }
      } catch (err) {
        // 归并失败不算失败:手里已经有一份清理过、按块组织的可用摘要。
        console.warn(
          `[as-one] compact 归并失败,改用分块拼接:${
            err instanceof Error ? err.message : String(err)
          }`,
        );
      }
    }
    if (!summary.trim()) throw new AsOneLlmError("compact 摘要为空", "SERVER");

    console.info(
      `[as-one] compact model=${model} 窗口=${windows.min ?? "?"}/${windows.max ?? "?"}` +
        ` 预算=${budget} 块=${plan.chunks.length}(并发 ${concurrency},失败 ${failed},兜底 ${fallbackUses})` +
        ` 区域≈${plan.regionTokens}tok 截断=${plan.trimmedChars}字符 去重=${removedChars}字符` +
        ` 归并=${merged ? "是" : mergeNeeded ? "失败降级" : "否"} 耗时=${Date.now() - started}ms`,
    );

    yield { type: "block-start", index: 0, blockType: "text" };
    yield { type: "text-delta", index: 0, text: summary };
    yield { type: "block-end", index: 0, block: { type: "text", text: summary } as DshContentBlock };
    yield { type: "finish", reason: { kind: "stop" } };
  }

  /**
   * 会话模型兜底:压缩车道救不回来的块,拿到会话正在用的模型上试最后一次。
   *
   * 「按真实模型分配窗口」在这里落地 —— 兜底不是无脑转发:
   * - 会话模型装不下这块(估算体量超过池子里**最大**成员的窗口)→ 直接不试,
   *   省一次注定 400 的往返,交给减半重试;
   * - 装得下 → `minInputTokens` 照传,池子里装不下的真实成员路由不会选,
   *   选中的那台就是「窗口装得下这块的真实模型」。
   *
   * 失败一律返回 `undefined`(调用方继续走减半/放弃),兜底绝不放大故障。
   */
  private async completeOnFallback(
    model: string | undefined,
    body: UpstreamRequest,
    minInputTokens: number,
  ): Promise<string | undefined> {
    if (model === undefined) return undefined;
    const windows = await this.windowsOf(model);
    if (windows.max !== undefined && minInputTokens > windows.max) return undefined;
    // 与 stream() 同口径：兜底选路同样是 resolveUpstream（内部 chain()），
    // 也要在到期排序前先更新额度。门幂等，已预热时零开销。
    await this.awaitWarmup();
    const resolved = this.rt.resolveUpstream(model);
    if (!resolved) {
      console.warn(`[as-one] compact 会话模型兜底不可用(库里没有 ${model})`);
      return undefined;
    }
    const fbUpstream = wrapRedactedUpstream(resolved, (key) => this.rt.getSetting?.(key) ?? null, {
      logger: console,
    });
    try {
      const result = await fbUpstream.complete({ ...body, model, minInputTokens });
      const text = result.choices?.[0]?.message?.content;
      return typeof text === "string" && text.trim() !== "" ? text : undefined;
    } catch (err) {
      console.warn(
        `[as-one] compact 会话模型兜底失败(${model}):${
          err instanceof Error ? err.message : String(err)
        }`,
      );
      return undefined;
    }
  }

  /**
   * 目标模型的窗口,两个口径一起给:
   *
   * - `min` —— 逻辑模型**成员里最小**的那个窗口(保证任何一次选路都装得下);
   * - `max` —— **成员里最大**的那个(压缩分块用它切块,再由请求上的
   *   `minInputTokens` 让选路避开装不下的成员)。
   *
   * 真实模型两者同值。两个都拿不到 → `undefined`,预算走保守兜底。
   */
  private async windowsOf(model: string): Promise<{ min?: number; max?: number }> {
    try {
      const entries = await this.rt.listModels();
      const entry = entries.find((e) => e.id === model);
      if (!entry) return {};
      const min = positiveInt(entry.max_input_tokens);
      const max = positiveInt(entry.max_member_input_tokens) ?? min;
      return { min, max };
    } catch {
      return {};
    }
  }

  /** 唯一的抽象:产出**语法合法**的块流。 */
  async *stream(options: DshGenerateOptions): AsyncGenerator<DshStreamChunk> {
    const startedAt = Date.now();
    let recorded = false;
    try {
      yield* this.streamInner(options, () => { recorded = true; });
    } catch (err) {
      if (!recorded) {
        const failure = err instanceof AsOneLlmError
          ? err
          : toLlmError(err, `As One 调用失败(${options.model})`);
        this.record(options, options.model, false, failure, options.signal?.aborted === true, startedAt, undefined, undefined, undefined);
      }
      throw err;
    }
  }

  /** stream 公共包装器保证 warmup/解析/请求构造等前置失败也进入完成日志。 */
  private async *streamInner(
    options: DshGenerateOptions,
    onRecorded: () => void,
  ): AsyncGenerator<DshStreamChunk> {
    // ⚠️ **先更新到期时间，再调度**（用户 2026-11-16 定案）。
    // 必须在 `rt.resolveUpstream()` 之前：那是 scheduler.chain() 的入口，
    // due-first 的到期排序就在里面算。DSH 的请求走的是这条进程内路径，
    // **不经过** HTTP 路由，所以 routes.ts 里的预热对它们无效 —— 这就是
    // 「启动后首个请求仍走 trae」的真根因。
    await this.awaitWarmup();
    // 辅助请求按设置项重路由;**没配就是没机制** —— 模型、会话号、图片都原样。
    const target = rerouteModel(this.reroutes(), options.purpose);
    let rerouted = target !== undefined;
    let model = target ?? options.model;
    let upstream: Upstream | undefined = this.rt.resolveUpstream(model);
    if (!upstream && rerouted) {
      // 配了但库里没有这条车道:如实回落并告警。半个重路由(换了会话号/图片
      // 占位,模型却没换)最难排查,所以宁可整体当没配。
      console.warn(`[as-one] 重路由目标不可用(${options.purpose}: ${model}),回落 ${options.model}`);
      rerouted = false;
      model = options.model;
      upstream = this.rt.resolveUpstream(model);
    }
    if (!upstream) {
      throw new AsOneLlmError(`As One 未知模型:${model}`, "INVALID_REQUEST", { status: 404 });
    }
    // 重路由的辅助请求不读附件像素、不带工具、不占用户会话的亲和 pin。
    const resolvedMessages = rerouted
      ? this.placeholderImages(options.messages ?? [])
      : await resolveImagesInMessages(
          options.messages ?? [],
          this.resolveAttachments?.(),
          (ref) => this.imageRequestTarget(this.provider, model, ref),
          options.signal,
        );
    // 🖼️ 主动图片预算(2026-12-25):此时图片已按 imageRequestTarget 派生为真实
    // 要发送的 data URL,按序列化长度做预算检查。命中即在发任何上游请求之前
    // 抛 IMAGE_OFFLOAD_REQUIRED + offloadImages,宿主 image-offload 插件会标
    // 最旧 N 张并自动重试(不占 provider retry 预算)。0/非正数绝不抛。
    const offload = requestImageOffloadFailure(resolvedMessages);
    if (offload !== undefined) {
      throw new AsOneLlmError(
        `请求图片总量超出预算: ${Math.round(offload.totalBytes / 1024)} KiB > ${
          Math.round(offload.budgetBytes / 1024)
        } KiB，需省略最早的 ${offload.offloadImages} 张图片`,
        "IMAGE_OFFLOAD_REQUIRED",
        { offloadImages: offload.offloadImages },
      );
    }
    const sessionId = rerouted
      ? `${options.sessionId ?? "anon"}:${String(options.purpose)}`
      : options.sessionId;
    // 2026-12-25:全渠道原图直出,不再做出站压缩/转码,直接同步构造上游请求。
    const request = toUpstreamRequestFromOptions(
      {
        ...options,
        model,
        messages: resolvedMessages,
        provider: this.provider,
        sessionId,
        tools: rerouted ? undefined : options.tools,
      },
    );
    // 🔐 API key 占位替换（用户 2026-12-17 定案「主要识别替换 apikey」）：
    // DSH 会话的请求不走 HTTP 路由，必须在适配器这一层包一次 —— 否则
    // `llm-adapter` 这条入口会把用户贴的 key 明文发给上游。
    // 包在 Upstream 层：压缩分块 / 会话模型兜底同样经过它。
    upstream = wrapRedactedUpstream(upstream, (key) => this.rt.getSetting?.(key) ?? null, {
      logger: console,
    });
    // 2026-12-17 用户定案：DSH 的模型请求默认改走本地固定端口网关，让
    // bili/bill 的出口 fetch 记到 `http://127.0.0.1:4000`。这里只替换出口
    // Upstream：预热/重路由/图片/脱敏/统计仍走原进程内代码；HTTP 侧 handler
    // 再调 rt.resolveUpstream 打真实 provider，不会 self-loop。
    // 2026-12-25 用户定案三值：gateway.mode=all 才经端口；external/off 走进程内
    // 直连（external 端口仍监听供外部请求用）。本地端口没起来/连接失败时
    // withLocalPortFallback 自动回落这条直连 upstream，只告警一次。
    const directUpstream = upstream;
    // 新键优先、旧键作迁移来源：parseGatewayMode 内部处理（"0" → external，
    // 缺失/非法 → all）。测试里 getSetting 只给旧键时同样兼容。
    const gatewayMode = parseGatewayMode(
      this.rt.getSetting?.("gateway.mode") ?? null,
      this.rt.getSetting?.("gateway.dsh_via_port"),
    );
    if (this.localPortForward && gatewayMode === "all") {
      // 端口取自 runtime.db 的 setting（与网关行的 gateway-port-server 同源）；
      // 测试/老装配点没有 db 时按默认 4000。
      const adapterRt = this.rt as unknown as {
        db?: Parameters<typeof readGatewayPort>[0];
        runtime?: { db?: Parameters<typeof readGatewayPort>[0] };
      };
      const runtimeDb = adapterRt.db ?? adapterRt.runtime?.db;
      const port = runtimeDb ? readGatewayPort(runtimeDb) : DEFAULT_GATEWAY_PORT;
      upstream = withLocalPortFallback({
        local: createLocalPortUpstream({
          port,
          host: "127.0.0.1",
          // 4000 的 requireKey 用同一份 keyProvider 校验；不带 key 会 401。
          getKey: () => this.rt.keyProvider?.getKey?.() ?? null,
          logger: console,
        }),
        direct: () => directUpstream,
        logger: console,
      });
    }
    // ⚠️ 不要把 purpose 写进 `extra`:`extra` 除 session_id 外会整体透传进上游
    // 报文体,多一个未知字段就可能被上游 400(见 types.ts 的 extra 说明)。
    if (options.purpose === "compaction") {
      if (rerouted) {
        // 会话模型兜底(2026-11-14 用户定案):route.compact 车道的块失败时,
        // 最后落到**会话正在用的模型**上再试一次。换档(网关内部换真实端点)
        // 前后的模型同属会话逻辑模型的池子,回落逻辑模型 = 两台都能接 ——
        // 不需要单独记「切换前用的是哪台」。没重路由时会话模型就是主车道,
        // 没有第二个车道可兜,不传。
        yield* this.compactStream(
          upstream,
          request,
          model,
          options.model === model ? undefined : options.model,
        );
        return;
      }
      // 🧯 安全网:没配 `route.compact` 时,宿主的原生摘要请求是**整段历史一条
      //    报文**;装得下就原样放行(它的 prompt 比我们的分块更强),装不下才接管。
      //    实测失败长这样:7,390 条消息 / 12.0M 字符 → 3,429,735 token → 400
      //    `context_length_exceeded`,用户看到「Compaction could not produce a
      //    useful summary」。窗口未知时不接管(判不了就别动)。
      const window = (await this.windowsOf(model)).min;
      if (window !== undefined && estimateMessagesTokens(request.messages) > window - 1024) {
        console.warn(
          `[as-one] compact 请求装不下目标窗口(窗口 ${window}),改走分块摘要`,
        );
        yield* this.compactStream(upstream, request, model);
        return;
      }
    }
    const t0 = Date.now();
    const redactEnabled = readRedactSettings((key) => this.rt.getSetting?.(key) ?? null).enabled;
    let firstChunkMs: number | undefined;
    let seen: DshUsage | undefined;
    let ok = false;
    let failure: AsOneLlmError | undefined;
    let yieldedAny = false;
    try {
      for (;;) {
        try {
          for await (const chunk of translateStream(upstream.stream(request), model, options.signal, redactEnabled)) {
            if (chunk.type !== "usage" && chunk.type !== "finish") yieldedAny = true;
            if (firstChunkMs === undefined && chunk.type !== "usage" && chunk.type !== "finish") {
              firstChunkMs = Date.now() - t0;
            }
            if (chunk.type === "usage") seen = chunk.usage;
            yield chunk;
          }
          ok = true;
          break;
        } catch (err) {
          const current = err instanceof AsOneLlmError ? err : toLlmError(err, `As One 调用失败(${model})`);
          failure = current;
          throw current;
        }
      }
    } finally {
      // 与 /v1 路由同一口径记一条明细:面板「实时日志」要能看到 DSH 的调用。
      const aborted = options.signal?.aborted === true;
      this.record(options, model, ok, failure, aborted, t0, firstChunkMs, seen, request);
      onRecorded();
    }
  }

  /** 统计挂钩失败绝不能影响已经发出的响应。 */
  private record(
    options: DshGenerateOptions,
    model: string,
    ok: boolean,
    failure: AsOneLlmError | undefined,
    aborted: boolean,
    t0: number,
    firstChunkMs: number | undefined,
    usage: DshUsage | undefined,
    request: UpstreamRequest | undefined,
  ): void {
    try {
      this.rt.onRequestDone({
        model,
        stream: true,
        ok,
        status: ok ? 200 : aborted ? 0 : (failure?.failure.status ?? 500),
        error: ok ? null : (failure?.message ?? "调用失败"),
        error_kind: ok ? null : aborted ? "connection" : (kindOfFailure(failure) ?? "upstream"),
        request_id: ok ? null : upstreamRequestId(failure),
        latency_ms: Math.round(Date.now() - t0),
        ttft_ms: firstChunkMs === undefined ? null : Math.round(firstChunkMs),
        usage: usage
          ? {
              // ⚠️ 面板/日志的 `prompt_tokens` 是 OpenAI 口径(**含**缓存),
              // 而宿主 usage 的 `inputTokens` 是未缓存量 —— 这里必须加回来,
              // 否则网关自己的统计会把 cached 记成「大于 prompt」。
              prompt_tokens: usage.inputTokens + (usage.cacheReadTokens ?? 0),
              cached_tokens: usage.cacheReadTokens ?? 0,
              completion_tokens: usage.outputTokens,
            }
          : null,
        session_id: typeof request?.extra?.session_id === "string" ? request.extra.session_id : null,
        prompt_cache_key: request?.prompt_cache_key ?? null,
        discarded_fields: null,
        // 双请求归因(2026-12-22):DSH 适配器是进程内路径,不经过 HTTP 入口
        // requestSourceOf,过去 origin/purpose/agent 全落 null;从 options.purpose
        // 与请求来源如实填,purpose 不是 compaction 时保持 null(不猜测)。
        origin: "direct",
        purpose: options.purpose === "compaction" ? "compaction" : null,
        agent: null,
        purpose_source: options.purpose === "compaction" ? "header" : null,
        // DSH 路径的请求日志同样绝不落盘原 key（用户 2026-12-17 定案）。
        request: request === undefined ? undefined : redactRequestForLog(
          { model: request.model, messages: request.messages, stream: true },
          (key) => this.rt.getSetting?.(key) ?? null,
        ),
      });
    } catch {
      /* 统计失败不影响调用 */
    }
  }
}

/** 只从已分类错误的原始 JSON 错误信封读取 request id；不扫描请求/prompt。 */
function upstreamRequestId(failure: AsOneLlmError | undefined): string | null {
  if (!failure) return null;
  const raw = failure.failure.requestId;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

function requestIdFromUpstream(err: UpstreamError): string | undefined {
  const text = err.raw?.text;
  if (typeof text !== "string") return undefined;
  try {
    const envelope: unknown = JSON.parse(text);
    if (envelope !== null && typeof envelope === "object") {
      const obj = envelope as Record<string, unknown>;
      const payloadError = obj.error;
      const nested =
        payloadError !== null && typeof payloadError === "object"
          ? (payloadError as Record<string, unknown>)
          : null;
      const id = obj.request_id ?? obj.requestId ?? nested?.request_id ?? nested?.requestId;
      return typeof id === "string" && id.length > 0 ? id : undefined;
    }
  } catch {
    /* 非 JSON 错误不尝试猜测 */
  }
  return undefined;
}

/** 宿主码 → RequestDoneInfo.error_kind(面板按 kind 分类显示)。 */
function kindOfFailure(failure: AsOneLlmError | undefined): string | null {
  switch (failure?.code) {
    case "RATE_LIMIT":
      return "rate_limit";
    case "AUTH":
      return "auth";
    case "INVALID_REQUEST":
      return "bad_request";
    case "TIMEOUT":
      return "timeout";
    case "TRANSPORT":
      return "connection";
    case "SERVER":
      return "upstream";
    default:
      return null;
  }
}

function abortError(): AsOneLlmError {
  return new AsOneLlmError("调用已取消", "ABORTED");
}
