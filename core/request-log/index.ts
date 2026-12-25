/**
 * 请求日志聚合注册 —— 对齐 `log_requests` /
 * `_prepare_row` / `_write_stats` / `_detail` /
 * `_content_mode`。
 *
 * 一条完成行 → 库内 `stats_daily` 聚合(**复用注入的 `statsDaily.record`**,
 * 不自己写 SQL;NULL logical_model 的 UPDATE-IS-NULL 先试语义已在 record 内处理)
 * + 按 `content_mode` 决定是否写当天 JSONL 明细。
 */

import { endpointIdOf } from "../scheduler/engine.js";
import {
  CONTENT_MODES,
  MAX_PAYLOAD_BYTES,
  dayKey,
  edges,
  parseMs,
  skeleton,
  trim,
  type ContentMode,
  type RequestLogWriter,
} from "./writer.js";
import {
  createRequestLogJanitor,
  parseMaxTotalMb,
  parseRetentionDays,
  pruneRequestLogs,
  retentionPolicyOf,
  type RequestLogJanitor,
  type RequestLogRetentionPolicy,
} from "./retention.js";

export {
  CONTENT_MODES,
  EDGE_CHARS,
  MAX_PAYLOAD_BYTES,
  RequestLogWriter,
  dayKey,
  edges,
  parseMs,
  payloadChars,
  skeleton,
  trim,
  type ContentMode,
} from "./writer.js";
export {
  createRequestLogJanitor,
  parseMaxTotalMb,
  parseRetentionDays,
  pruneRequestLogs,
  retentionPolicyOf,
  type RequestLogJanitor,
  type RequestLogRetentionPolicy,
} from "./retention.js";

// ---------------------------------------------------------------------------
// 完成行输入(_prepare_row 的入参,宽松形状)
// ---------------------------------------------------------------------------

export interface RequestLogRow {
  /** 完成时刻 epoch 秒;缺省 now。 */
  ts?: unknown;
  /** 明细按天的键 `YYYY-MM-DD`;缺省 dayKey(ts)。 */
  day?: unknown;
  /** 真实模型 id `provider/model`(与 real_model_id 同义)。 */
  real_model_id?: unknown;
  /** real_model_id 的别名(`row.get("real_model_id") or row.get("id")`)。 */
  id?: unknown;
  /** 逻辑模型名;可为 null(直连即真实模型)。 */
  logical_model?: unknown;
  provider?: unknown;
  model?: unknown;
  /** 账号名;容忍 (provider, username) 二元组(取第 2 项)。 */
  username?: unknown;
  account_id?: unknown;
  credential_key?: unknown;
  session_id?: unknown;
  /** 网关**丢弃**(透传不了)的顶层字段名 —— 用户 m09081 要求「可能需要额外记录
   *  丢弃了哪些字段」。空 = 全部字段都处理了。 */
  discarded_fields?: unknown;
  /** 缓存路由键(`prompt_cache_key`,billion-context)—— 用于端点亲和的内部键,
   *  **不进上游 body**。 */
  prompt_cache_key?: unknown;
  status?: unknown;
  ok?: unknown;
  /** 失败详情原文(不截断)。 */
  error?: unknown;
  error_kind?: unknown;
  error_status?: unknown;
  request_id?: unknown;
  latency_ms?: unknown;
  /** 到首块耗时 ms;None 时 ttft_requests 不计数。
   *  ⚠️ = 现有首块口径（保持不变）；新分析请用 first_content_ms。 */
  ttft_ms?: unknown;
  /** 三段计时（用户 2026-12-09 定案，任务卡 O）：只进 JSONL，不进 stats_daily。 */
  first_byte_ms?: unknown;
  first_content_ms?: unknown;
  first_reasoning_ms?: unknown;
  /** 派单延迟（任务卡 Q）：进网关→真正发出；非流式 null。 */
  dispatch_ms?: unknown;
  requests?: unknown;
  fails?: unknown;
  /** usage{prompt,cached,completion} 语义(或逐 token 字段直接给)。 */
  usage?: unknown;
  prompt_tokens?: unknown;
  cached_tokens?: unknown;
  completion_tokens?: unknown;
  /** 请求正文(payload 优先,request 兜底 —— `payload or request`)。 */
  payload?: unknown;
  request?: unknown;
  /** 请求来源(2026-12-10 用户定案):bill(billion-context/DSH 带 x-bili-* 头或文本启发式命中) / direct。 */
  origin?: unknown;
  /** bill 请求用途:header 原值或启发式判定的 compaction;非 bill 为 null。 */
  purpose?: unknown;
  /** x-bili-plugin-agent 原值。 */
  agent?: unknown;
  /** x-bili-plugin-conversation 原值(DSH 会话 id)。 */
  conversation?: unknown;
  /** purpose 的判定依据:header / heuristic / null。 */
  purpose_source?: unknown;
}

/** _prepare_row 之后的定型行。 */
export interface PreparedRequestLogRow {
  ts: number;
  day: string;
  logical_model: string | null;
  provider: string;
  model: string;
  username: string;
  endpoint_id: string | null;
  session_id: unknown;
  status: unknown;
  ok: boolean;
  error: unknown;
  error_kind: unknown;
  error_status: unknown;
  request_id: unknown;
  latency_ms: number;
  ttft_ms: number | null;
  first_byte_ms: number | null;
  first_content_ms: number | null;
  first_reasoning_ms: number | null;
  /** 派单延迟（任务卡 Q）：进网关→真正发出；非流式 null。 */
  dispatch_ms: number | null;
  requests: number;
  fails: number;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  payload: unknown;
  /** 网关**丢弃**的顶层字段名(用户 m09081:不能处理就丢弃,但要能查到丢了什么)。 */
  discarded_fields: unknown;
  /** 缓存路由键(`prompt_cache_key`,billion-context)—— 用于端点亲和的内部键。 */
  prompt_cache_key: unknown;
  /** 请求来源五字段(2026-12-10):只进 JSONL 明细，不进 stats_daily 聚合。 */
  origin: "bill" | "direct" | null;
  purpose: string | null;
  agent: string | null;
  conversation: string | null;
  purpose_source: "header" | "heuristic" | null;
}

// ---------------------------------------------------------------------------
// _prepare_row(L1079-1136)
// ---------------------------------------------------------------------------

/** 拆 `provider/model`(按第一个 `/`;无斜杠 → (null, text))。 */
export function splitModelId(value: unknown): [string | null, string | null] {
  if (typeof value !== "string" || value.length === 0) return [null, null];
  const idx = value.indexOf("/");
  if (idx < 0) return [null, value];
  return [value.slice(0, idx), value.slice(idx + 1)];
}

export function prepareRow(row: RequestLogRow): PreparedRequestLogRow {
  const ts = parseMs(row.ts, 0) || Date.now() / 1000;
  const day = String(row.day ?? "") || dayKey(Math.round(ts * 1000));
  const [p1, m1] = splitModelId(row.real_model_id ?? row.id);
  const provider = String(row.provider ?? p1 ?? "");
  const model = String(row.model ?? m1 ?? "");
  const logical = row.logical_model === null || row.logical_model === undefined
    ? null
    : String(row.logical_model);
  const usernameRaw = row.username ?? row.account_id ?? row.credential_key ?? "";
  const username = Array.isArray(usernameRaw) && usernameRaw.length === 2
    ? String(usernameRaw[1])
    : String(usernameRaw);
  const usage = row.usage && typeof row.usage === "object" && !Array.isArray(row.usage)
    ? (row.usage as Record<string, unknown>)
    : {};
  const ttft = row.ttft_ms === undefined || row.ttft_ms === null
    ? null
    : parseMs(row.ttft_ms, 0);
  // 三段计时（任务卡 O）：缺省/非法 → null，与 ttft 同口径；不参与 stats 聚合。
  const parseOptional = (v: unknown): number | null =>
    v === undefined || v === null ? null : parseMs(v, 0);
  const error = row.error ?? null;
  const status = parseMs(row.status, 200);
  // ok 显式给了就用;否则 无错误 && status<400 默认真(`ok or` 语义)。
  const ok = row.ok !== undefined ? Boolean(row.ok) : !error && status < 400;
  const endpointId = provider && model ? endpointIdOf(provider, model, username) : null;
  return {
    ts,
    day,
    logical_model: logical,
    provider,
    model,
    username,
    endpoint_id: endpointId,
    session_id: row.session_id ?? null,
    status: row.status ?? null,
    ok,
    error,
    error_kind: row.error_kind ?? null,
    error_status: row.error_status ?? null,
    request_id: row.request_id ?? null,
    latency_ms: parseMs(row.latency_ms, 0),
    ttft_ms: ttft,
    first_byte_ms: parseOptional(row.first_byte_ms),
    first_content_ms: parseOptional(row.first_content_ms),
    first_reasoning_ms: parseOptional(row.first_reasoning_ms),
    dispatch_ms: parseOptional(row.dispatch_ms),
    requests: parseMs(row.requests, 1),
    fails: parseMs(row.fails, ok ? 0 : 1),
    prompt_tokens: parseMs(row.prompt_tokens, parseMs(usage.prompt_tokens, 0)),
    cached_tokens: parseMs(row.cached_tokens, parseMs(usage.cached_tokens, 0)),
    completion_tokens: parseMs(row.completion_tokens, parseMs(usage.completion_tokens, 0)),
    payload: row.payload !== undefined ? row.payload : row.request,
    discarded_fields: row.discarded_fields ?? null,
    prompt_cache_key: row.prompt_cache_key ?? null,
    origin: row.origin === "bill" || row.origin === "direct" ? row.origin : null,
    purpose: typeof row.purpose === "string" && row.purpose.length > 0 ? row.purpose : null,
    agent: typeof row.agent === "string" && row.agent.length > 0 ? row.agent : null,
    conversation: typeof row.conversation === "string" && row.conversation.length > 0 ? row.conversation : null,
    purpose_source:
      row.purpose_source === "header" || row.purpose_source === "heuristic" ? row.purpose_source : null,
  };
}

// ---------------------------------------------------------------------------
// _write_stats(L1168-1197):按 (day, logical, provider, model) 分组累加 8 计数器
// ---------------------------------------------------------------------------

/** stats_daily 增量(structural;与 db StatsDelta 形状兼容,避免包间类型耦合)。 */
export interface StatsDeltaLike {
  day: string;
  logical_model: string | null;
  provider: string;
  model: string;
  requests: number;
  fails: number;
  prompt_tokens: number;
  cached_tokens: number;
  completion_tokens: number;
  latency_sum_ms: number;
  ttft_sum_ms: number;
  ttft_requests: number;
}

export type StatsRecorder = (delta: StatsDeltaLike) => void;

/**
 * 分组累加计数器(顺序与上游 acc 一致):requests / prompt / cached /
 * completion / latency / ttft(0 兜底) / ttft_requests(仅在 ttft_ms 非空时 +1)。
 *
 * ⚠️ **失败的请求不进统计**(用户 m11736 定案):`ok === false` 的行整条跳过 ——
 * 既不进 `requests`,也不进 token/延迟。理由:「失败」在不同上游的含义差太多
 * (重试后成功的换档也算失败),拿它算成功率只会得出一个没有意义的数字。
 * 但**明细日志照写**(`logs/requests-*.jsonl` 仍保留失败行,排障要看的就是它)。
 *
 * **没有真实 provider/model 的行跳过 stats**(诚实降级:不伪造)。
 */
export function writeStats(items: readonly PreparedRequestLogRow[], record: StatsRecorder): void {
  interface Group {
    day: string;
    logical: string | null;
    provider: string;
    model: string;
    acc: [number, number, number, number, number, number, number];
  }
  const byKey = new Map<string, Group>();
  for (const it of items) {
    if (!it.provider || !it.model) continue; // 诚实降级:无法归属真实模型的请求不进聚合
    if (!it.ok) continue; // 失败请求不进统计(明细日志仍写,见函数头注释)
    const key = [it.day, it.logical_model ?? "", it.provider, it.model].join("\u0000");
    let g = byKey.get(key);
    if (!g) {
      g = { day: it.day, logical: it.logical_model, provider: it.provider, model: it.model, acc: [0, 0, 0, 0, 0, 0, 0] };
      byKey.set(key, g);
    }
    g.acc[0] += it.requests;
    g.acc[1] += it.prompt_tokens;
    g.acc[2] += it.cached_tokens;
    g.acc[3] += it.completion_tokens;
    g.acc[4] += it.latency_ms;
    g.acc[5] += it.ttft_ms ?? 0;
    g.acc[6] += it.ttft_ms === null ? 0 : 1;
  }
  for (const g of byKey.values()) {
    const a = g.acc;
    record({
      day: g.day,
      logical_model: g.logical,
      provider: g.provider,
      model: g.model,
      requests: a[0],
      // fails 恒 0:失败请求不再单独计数(历史行仍留着旧值,面板不再展示)
      fails: 0,
      prompt_tokens: a[1],
      cached_tokens: a[2],
      completion_tokens: a[3],
      latency_sum_ms: a[4],
      ttft_sum_ms: a[5],
      ttft_requests: a[6],
    });
  }
}

// ---------------------------------------------------------------------------
// _detail(L1199-1233):逐请求明细行(元数据永远写全,正文按档位裁剪)
// ---------------------------------------------------------------------------

export function detail(
  item: PreparedRequestLogRow,
  mode: ContentMode,
  fullLimit: number = MAX_PAYLOAD_BYTES,
): Record<string, unknown> {
  // errors 档作为精简模式：成功与失败都保留可诊断的白名单元数据，绝不带入
  // request/payload、字段结构、缓存路由键、来源标记或账号凭据。
  if (mode === "errors") {
    return {
      ts: Math.round(item.ts * 1_000_000) / 1_000_000,
      day: item.day,
      logical_model: item.logical_model,
      endpoint_id: item.endpoint_id,
      session_id: item.session_id ?? null,
      status: item.status ?? null,
      ok: item.ok,
      // 双请求归因(2026-12-22 用户定案):errors 档也要留下来源三字段。
      // 它们只是 header 原值/枚举,不含请求正文;没有它们就无法把「主回合」
      // 和「压缩」分开,面板上两条在途永远只能猜。字段仍与正文/凭据隔离,
      // 不写 conversation/agent 之外的自由文本。agent 是 bill 插件名,不是
      // 用户贴的密钥,按现有 request-source 口径落盘。
      origin: item.origin ?? null,
      purpose: item.purpose ?? null,
      agent: item.agent ?? null,
      ...(item.ok ? {} : {
        provider: item.provider,
        model: item.model,
        error: safeErrorDetail(item.error, item.error_kind, mode),
        error_kind: item.error_kind,
        error_status: item.error_status,
        request_id: item.request_id,
      }),
      latency_ms: Math.round(item.latency_ms),
      ttft_ms: item.ttft_ms === null ? null : Math.round(item.ttft_ms),
      first_byte_ms: item.first_byte_ms === null ? null : Math.round(item.first_byte_ms),
      first_content_ms: item.first_content_ms === null ? null : Math.round(item.first_content_ms),
      first_reasoning_ms: item.first_reasoning_ms === null ? null : Math.round(item.first_reasoning_ms),
      dispatch_ms: item.dispatch_ms === null ? null : Math.round(item.dispatch_ms),
      usage: {
        prompt_tokens: item.prompt_tokens,
        cached_tokens: item.cached_tokens,
        completion_tokens: item.completion_tokens,
      },
      content_mode: mode,
    };
  }
  const record: Record<string, unknown> = {
    ts: Math.round(item.ts * 1_000_000) / 1_000_000, // 6 位小数(repo.py round 语义)
    day: item.day,
    logical_model: item.logical_model,
    provider: item.provider,
    model: item.model,
    endpoint_id: item.endpoint_id,
    username: item.username || null,
    session_id: item.session_id ?? null,
    status: item.status ?? null,
    ok: item.ok,
    // raw upstream error JSON 有时会回显 messages/凭据；errors 档只保留错误分类，
    // 不把未经脱敏的上游响应正文写入磁盘。
    error: safeErrorDetail(item.error, item.error_kind, mode),
    error_kind: item.error_kind,
    error_status: item.error_status,
    request_id: item.request_id,
    latency_ms: Math.round(item.latency_ms),
    ttft_ms: item.ttft_ms === null ? null : Math.round(item.ttft_ms),
    // 三段计时（任务卡 O）：integer ms 或 null；ttft_ms 语义不变。
    first_byte_ms: item.first_byte_ms === null ? null : Math.round(item.first_byte_ms),
    first_content_ms: item.first_content_ms === null ? null : Math.round(item.first_content_ms),
    first_reasoning_ms: item.first_reasoning_ms === null ? null : Math.round(item.first_reasoning_ms),
    // 派单延迟（任务卡 Q）：integer ms 或 null；非流式 null。
    dispatch_ms: item.dispatch_ms === null ? null : Math.round(item.dispatch_ms),
    usage: {
      prompt_tokens: item.prompt_tokens,
      cached_tokens: item.cached_tokens,
      completion_tokens: item.completion_tokens,
    },
    content_mode: mode,
    // 字段处置(用户 m09081):**丢弃清单**与**缓存路由键**要能在明细里查到 ——
    // 否则一个客户端参数静默消失,排查成本极高(「我明明传了 X,上游说没收到」)。
    discarded_fields: item.discarded_fields ?? null,
    prompt_cache_key: item.prompt_cache_key ?? null,
    // 请求来源五字段(2026-12-10):bill/billion-context 压缩摘要识别。
    origin: item.origin ?? null,
    purpose: item.purpose ?? null,
    agent: item.agent ?? null,
    conversation: item.conversation ?? null,
    purpose_source: item.purpose_source ?? null,
  };
  // metadata 档:正文三字段一律不写 —— 失败摘要走 error 保留(便于排障)。
  // metadata 沿用旧语义，error 是上游自由文本，仍可能含上游自行回显内容；
  // 需要严格避免错误原文落盘时请用 errors 档。
  // 成功响应正文本就不进 request-log,见 writer.ts CONTENT_MODES 注释。
  if (mode === "metadata") {
    // 仅元数据:不写 payload / payload_edges / structure。
  } else if (mode === "full") {
    record.payload = trim(item.payload, fullLimit);
  } else if (mode === "edges") {
    record.payload_edges = edges(item.payload);
  } else {
    record.structure = skeleton(item.payload);
  }
  return record;
}

/** errors 档不落自由文本；仅提取 JSON 信封里的安全错误元数据。 */
function safeErrorDetail(error: unknown, errorKind: unknown, mode: ContentMode): unknown {
  if (mode !== "errors" || error === null || error === undefined) return error;
  let value: unknown = error;
  if (typeof value === "string") {
    try { value = JSON.parse(value) as unknown; }
    catch { return typeof errorKind === "string" && errorKind ? errorKind : "失败详情已省略"; }
  }
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return typeof errorKind === "string" && errorKind ? errorKind : "失败详情已省略";
  }
  const envelope = value as Record<string, unknown>;
  const nested = envelope.error !== null && typeof envelope.error === "object" && !Array.isArray(envelope.error)
    ? envelope.error as Record<string, unknown>
    : envelope;
  const obj = nested;
  const out: Record<string, unknown> = {};
  const unsafeKeys = /prompt|messages|body|request|response|authorization|api[_-]?key|token|secret|credential|content/i;
  const hasUnsafeNestedData = (node: unknown, depth = 0): boolean => {
    if (depth > 8 || node === null || typeof node !== "object") return false;
    if (Array.isArray(node)) return node.some((entry) => hasUnsafeNestedData(entry, depth + 1));
    return Object.entries(node as Record<string, unknown>).some(
      ([key, child]) => unsafeKeys.test(key) || hasUnsafeNestedData(child, depth + 1),
    );
  };
  const omitMessage = hasUnsafeNestedData(envelope);
  for (const key of ["message", "code", "type", "request_id", "requestId", "status"]) {
    if (key === "message" && (omitMessage || (typeof obj[key] === "string" && unsafeKeys.test(obj[key] as string)))) continue;
    const field = obj[key];
    if (typeof field === "number" || typeof field === "boolean") out[key] = field;
    else if (typeof field === "string" && !/[\r\n]/.test(field)) out[key] = field.slice(0, 512);
  }
  // IDs commonly live alongside the nested error object.
  for (const key of ["request_id", "requestId"]) {
    const id = envelope[key];
    if (typeof id === "string" && id.length <= 512) out[key] = id;
  }
  if (!out.code && typeof errorKind === "string" && errorKind) out.code = errorKind;
  return out;
}

// ---------------------------------------------------------------------------
// _content_mode(L1235-1250):5 秒缓存 + enabled 判定
// ---------------------------------------------------------------------------

/** enabled 命中即按 off 处理的值(`in ("0","false","off","no")`)。 */
const OFF_ENABLED = new Set(["0", "false", "off", "no"]);

/** 档位校验:`raw` 洗白(去空格/小写)后必须在四档内,否则回退 fallback。 */
export function parseContentMode(
  raw: string | null | undefined,
  fallback: ContentMode = "structure",
): ContentMode {
  const mode = String(raw ?? "").trim().toLowerCase();
  return (CONTENT_MODES as readonly string[]).includes(mode)
    ? (mode as ContentMode)
    : fallback;
}

export interface GetSetting {
  (key: string): string | null | undefined;
}

function computeMode(getSetting: GetSetting): ContentMode {
  // 面板 set 时默认 off(api_pages.py L5270:`or "off"`);写入端默认 structure。
  const mode = parseContentMode(getSetting("request_log.content_mode"), "structure");
  // enabled 关 → 一律 off(`str(setting or "1") in ("0","false","off","no")`)。
  const enabledRaw = String(getSetting("request_log.enabled") ?? "1").trim().toLowerCase();
  return OFF_ENABLED.has(enabledRaw) ? "off" : mode;
}

/** 立即求解(面板用;无缓存)。 */
export function resolveContentMode(getSetting: GetSetting): ContentMode {
  return computeMode(getSetting);
}

/** 5 秒缓存解析器(`_mode_cache`/`_mode_exp`;ttlMs/tnow 可注入测试)。 */
export function createContentModeResolver(
  getSetting: GetSetting,
  opts: { ttlMs?: number; now?: () => number } = {},
): () => ContentMode {
  const ttlMs = opts.ttlMs ?? 5_000;
  const clock = opts.now ?? Date.now;
  let cached: { mode: ContentMode; at: number } | null = null;
  return () => {
    const now = clock();
    if (cached !== null && now - cached.at < ttlMs) return cached.mode;
    const mode = computeMode(getSetting);
    cached = { mode, at: now };
    return mode;
  };
}

// ---------------------------------------------------------------------------
// log_requests(L1051-1077):完整注册 —— stats 聚合 + 按天明细
// ---------------------------------------------------------------------------

export interface RequestLogDeps {
  /** 复用注入的 `statsDaily.record`(增量累加;NULL logical 已在此层处理)。 */
  record: StatsRecorder;
  writer: RequestLogWriter;
  getSetting: GetSetting;
  /** 命中即用(带 5s 缓存);缺省每次现算。 */
  getContentMode?: () => ContentMode;
  /** 测试注入时钟(epoch 秒)。 */
  now?: () => number;
  /**
   * 滚动清理节流器(用户 2026-12-25 定案):每次写明细后调 `check()`,内部
   * 至少间隔 60s 才真扫一次目录 —— 避免每条请求都 readdir+stat。缺省不清理
   * (Electron 等老装配点行为不变)。
   */
  janitor?: RequestLogJanitor;
}

/**
 * 注册一批完成的请求行:先写 stats_daily 聚合,再按 content_mode(≠off)逐天写
 * JSONL 明细。errors 档写精简白名单元数据，且不写请求正文字段。
 * 返回注册行数(同款 return len(items))。
 */
export function logRequests(rows: readonly RequestLogRow[], deps: RequestLogDeps): number {
  const items = (rows ?? []).map((r) => prepareRow(r));
  if (items.length === 0) return 0;
  writeStats(items, deps.record);
  const mode = deps.getContentMode ? deps.getContentMode() : computeMode(deps.getSetting);
  if (mode !== "off") {
    // `full` 档正文上限:设置项 `request_log.max_payload_bytes` 可**放宽**
    // (排障时把完整请求体写下来)。只允许放宽、不允许收紧 —— 调小它等于
    // 悄悄毁掉日志,且会踩到「任何键都返回非空值」的宽松 getSetting 实现。
    const rawLimit = Number(deps.getSetting("request_log.max_payload_bytes"));
    const fullLimit =
      Number.isFinite(rawLimit) && rawLimit > MAX_PAYLOAD_BYTES
        ? Math.floor(rawLimit)
        : MAX_PAYLOAD_BYTES;
    const byDay = new Map<string, unknown[]>();
    for (const it of items) {
      const list = byDay.get(it.day) ?? [];
      list.push(detail(it, mode, fullLimit));
      byDay.set(it.day, list);
    }
    for (const [day, records] of byDay) deps.writer.write(day, records);
  }
  // 滚动清理(用户 2026-12-25 定案):与档位无关 —— 即使 off(不写明细),
  // 历史文件也该按保留策略清掉。节流器内部自己决定这次要不要真扫。
  deps.janitor?.check();
  return items.length;
}

// ---------------------------------------------------------------------------
// 滚动清理装配口（用户 2026-12-25 定案）
// ---------------------------------------------------------------------------

/**
 * 当前装配的清理节流器（宿主 setup 阶段注入；纯面板/测试未注入 = null）。
 *
 * 放 core 而不是让面板直接拿 writer：writer 句柄归宿主半所有，面板只该触发
 * 「现在清一次」，不该碰文件系统 —— 与 botBindings 同款的窄槽思路。
 */
let activeJanitor: RequestLogJanitor | null = null;

/** 注入/摘除清理节流器（宿主 setup 调用；dispose 时传 null）。 */
export function setRequestLogJanitor(janitor: RequestLogJanitor | null): void {
  activeJanitor = janitor;
}

/** 立即清理一次（面板保存清理设置后调用，绕过节流；未装配时静默跳过）。 */
export function pruneRequestLogsNow(): void {
  activeJanitor?.checkNow();
}

/** 只写单条失败尝试；不更新成功请求聚合，且仅 errors 档启用。 */
export function logRequestAttemptFailure(row: RequestLogRow, deps: RequestLogDeps): boolean {
  const mode = deps.getContentMode ? deps.getContentMode() : computeMode(deps.getSetting);
  if (mode !== "errors") return false;
  const item = prepareRow({ ...row, ok: false });
  const fullLimit = MAX_PAYLOAD_BYTES;
  deps.writer.write(item.day, [detail(item, "errors", fullLimit)]);
  deps.janitor?.check();
  return true;
}
