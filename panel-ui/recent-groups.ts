/**
 * 实时日志分组纯函数（用户 2026-12-10 定案，任务卡S + 来源列追加）。
 *
 * 三种分组模式（OverviewPage 的选择器记忆在 localStorage）：
 * - conv        按对话（conv 为 null/0 的按 real_model_id 归类）—— 现状默认；
 * - real_model  按真实模型（组标签 = provider 徽标 + 模型名）；
 * - logical_model 按逻辑模型（null → 「直连」）。
 *
 * 组摘要指标：条数/OK/FAIL、TTFT p50+max（有样本才算，非流式显示 —）、
 * latency p50+max、tok/s 均值、缓存命中率（cached_sum/prompt_sum）、最近活动，
 * 以及压缩摘要计数（purpose === "compaction"，可选字段，旧数据缺字段按非摘要）。
 * 有失败的组置顶；组内按 real_model_id 二级折叠。
 *
 * 本模块不依赖 React，便于单测（test/overview-grouping.test.ts）。
 */
import type { InflightLease, RecentRequest } from "../panel/types.js";

/** 「直连」文案：逻辑模型为空 = 客户端直接调真实模型。 */
export const DIRECT_LABEL = "直连";

/** 实时日志分组模式。 */
export type RecentGroupMode = "session" | "conv" | "real_model" | "logical_model";

/** 组内二级折叠行（按 real_model_id 聚合；real_model 模式下不产生）。 */
export interface RecentSubGroup {
  id: string;
  realModel: string;
  rows: RecentRequest[];
  okCount: number;
  failCount: number;
  ttftP50: number | null;
  ttftMax: number | null;
}

/** 分组卡（三种模式共用形状）。 */
export interface RecentGroup {
  id: string;
  label: string;
  /** 组的真实模型全名（real_model/logical 模式即组标签，conv 模式取首条）。 */
  model: string;
  /** 按真实模型聚合的二级行；real_model 模式下为空（组本身就是真实模型）。 */
  subs: RecentSubGroup[];
  rows: RecentRequest[];
  okCount: number;
  failCount: number;
  hasFail: boolean;
  firstError: string;
  ttftP50: number | null;
  ttftMax: number | null;
  latencyP50: number | null;
  latencyMax: number | null;
  tpsAvg: number | null;
  promptSum: number;
  completionSum: number;
  cachedSum: number;
  finishedSago: number;
  /** 压缩摘要请求条数（purpose === "compaction"，可选字段）。 */
  compactCount: number;
  /** 组内涉及的会话数（conversation / conv 去重）。 */
  sessionCount: number;
}

/** 中位数（空数组 NaN）。 */
export function median(values: number[]): number {
  if (values.length === 0) return Number.NaN;
  const sorted = [...values].sort((a, b) => a - b);
  const mid = Math.floor(sorted.length / 2);
  return sorted.length % 2 === 1 ? sorted[mid] : (sorted[mid - 1] + sorted[mid]) / 2;
}

/** 缓存命中率（百分比）：cached_sum / prompt_sum；无 prompt 样本 → null。 */
export function cacheHitRate(cachedSum: number, promptSum: number): number | null {
  if (promptSum <= 0) return null;
  return (cachedSum / promptSum) * 100;
}

/**
 * 请求来源（compact-fix 追加的可选字段，用户 2026-12-10「区分 bill 压缩摘要」定案）。
 * panel/types.ts 当前可能尚未带这些字段，故用本地最小接口 + 断言读取：
 * 字段缺失一律按「直连 / 非摘要」处理，旧数据渲染不报错。
 */
type OriginFields = {
  origin?: "bill" | "direct";
  purpose?: "compaction" | "conversation" | null;
  agent?: string | null;
  conversation?: string | null;
  purpose_source?: "header" | "heuristic" | null;
};
function originOf(r: RecentRequest): OriginFields {
  return r as RecentRequest & OriginFields;
}

/** 是否为压缩摘要请求（purpose === "compaction"；旧数据缺字段按否）。 */
export function isCompaction(r: RecentRequest): boolean {
  return originOf(r).purpose === "compaction";
}

/** 一组里压缩摘要请求的条数。 */
export function compactionCount(rows: RecentRequest[]): number {
  return rows.reduce((n, r) => n + (isCompaction(r) ? 1 : 0), 0);
}

/** 来源列文案：压缩摘要 > bill > 直连；heuristic 标记用于 title 提示。 */
export function sourceLabel(r: RecentRequest): { text: string; heuristic: boolean } {
  const o = originOf(r);
  if (o.purpose === "compaction") {
    return { text: "压缩摘要", heuristic: o.purpose_source === "heuristic" };
  }
  if (o.origin === "bill") return { text: "bill", heuristic: false };
  return { text: "直连", heuristic: false };
}

/**
 * bill 压缩产生的会话 id（2026-12-11 实测确认）。
 *
 * bill(billion-context) 调 `free*` 逻辑模型做外部摘要时，session_id 形如
 * `free-200k:lnx-6761ca` / `free-1m:lnx-af7b742e` —— 前缀是**逻辑模型名**。
 *
 * ⚠️ 不能按「带前缀」判 bill：换挡重试也会拼前缀
 * （`maas/spark-x2.6-4b:lnx-…`、`openrouter/openrouter/free:lnx-…`），
 * 当天 329 条带前缀的记录里绝大多数是换挡，不是 bill。只有前缀是 `free*`
 * 才是 bill —— 这是唯一可靠的判据（`origin`/`purpose` 那五个字段全是 null）。
 */
export const BILL_SESSION_RE = /^free[^:]*:/;

/** 该行是不是 bill 压缩调用。 */
export function isBillCompaction(r: RecentRequest): boolean {
  return typeof r.session_id === "string" && BILL_SESSION_RE.test(r.session_id);
}

/** 会话分组键：bill 归一组；其余按 session_id，缺失回落 conv / 真实模型。 */
export function sessionGroupKey(r: RecentRequest): string {
  if (isBillCompaction(r)) return "bill";
  const sid = r.session_id;
  if (typeof sid === "string" && sid !== "") return `s:${sid}`;
  const conv = r.conv;
  if (conv !== null && conv !== "0" && conv !== "") return `conv:${conv}`;
  return `rm:${r.real_model_id}`;
}
/**
 * 会话列文案（用户 2026-12-11 定案「会话列尝试识别会话标题」）：
 *
 * 优先级 = 会话标题 → `conversation`（来源字段）→ `#conv` → —。
 *
 * 标题来自 DSH 投影缓存（后端 `session-title.ts` 填 `session_title`）。
 * 拿不到就退下一档 —— 这一列**只会显示得更具体，不会因此变空**。
 */
export function sessionLabel(r: RecentRequest): string {
  const title = r.session_title;
  if (typeof title === "string" && title !== "") return title;
  const o = originOf(r);
  if (o.conversation) return o.conversation;
  const conv = r.conv;
  return conv && conv !== "0" ? `#${conv}` : "—";
}

/** 一组里涉及的会话数（按 conversation / conv 去重，无会话不计）。 */
export function recentSessionCount(rows: RecentRequest[]): number {
  const ids = new Set<string>();
  for (const r of rows) {
    const o = originOf(r);
    const id = o.conversation ? `c:${o.conversation}` : r.conv && r.conv !== "0" ? `v:${r.conv}` : "";
    if (id) ids.add(id);
  }
  return ids.size;
}

/** 组头真实模型：主模型 +N（多模型时）；空组 → —。 */
export function realModelSummary(rows: RecentRequest[]): string {
  const counts = new Map<string, number>();
  for (const r of rows) counts.set(r.real_model_id, (counts.get(r.real_model_id) ?? 0) + 1);
  const sorted = [...counts.entries()].sort((a, b) => b[1] - a[1] || a[0].localeCompare(b[0]));
  if (sorted.length === 0) return "—";
  return sorted.length === 1 ? sorted[0][0] : `${sorted[0][0]} +${sorted.length - 1}`;
}

/** 组头逻辑模型：主逻辑模型 +N（多模型时）；空逻辑模型按「直连」。 */
export function logicalModelSummary(rows: RecentRequest[]): string {
  const values = rows.map((r) => r.logical_model || DIRECT_LABEL);
  const distinct = [...new Set(values)];
  if (distinct.length === 0) return "—";
  return distinct.length === 1 ? distinct[0] : `${distinct[0]} +${distinct.length - 1}`;
}

/** 组头来源：全摘要 → 压缩摘要；混合 → 含摘要；否则取首条来源。 */
export function sourceSummary(rows: RecentRequest[]): string {
  if (rows.length === 0) return "—";
  const n = compactionCount(rows);
  if (n === rows.length) return "压缩摘要";
  if (n > 0) return "含摘要";
  return sourceLabel(rows[0]).text;
}

/** 分组键：conv 模式 conv 为 null/0 时按 real_model_id 归类（用户定案）。 */
function groupKey(mode: RecentGroupMode, r: RecentRequest): string {
  if (mode === "session") return sessionGroupKey(r);
  if (mode === "real_model") return `rm:${r.real_model_id}`;
  if (mode === "logical_model") return `lm:${r.logical_model ?? DIRECT_LABEL}`;
  const conv = r.conv;
  return conv === null || conv === "0" ? `rm:${r.real_model_id}` : `conv:${conv}`;
}

/** 组标签：conv → #n；real_model → 真实模型全名；logical_model → 逻辑模型或「直连」。 */
function groupLabel(mode: RecentGroupMode, rows: RecentRequest[]): string {
  if (mode === "session") {
    const first = rows[0];
    if (first === undefined) return "—";
    if (isBillCompaction(first)) return "bill 压缩";
    // 有标题用标题(用户要的「识别会话标题」);没标题才退成 id 前 8 位。
    const title = first.session_title;
    if (typeof title === "string" && title !== "") return title;
    const sid = first.session_id;
    if (typeof sid === "string" && sid !== "") return sid.slice(0, 8);
    const conv = first.conv;
    if (conv !== null && conv !== "0" && conv !== "") return `#${conv}`;
    return first.real_model_id;
  }
  if (mode === "real_model") return rows[0]?.real_model_id ?? "—";
  if (mode === "logical_model") return rows[0]?.logical_model || DIRECT_LABEL;
  const conv = rows[0]?.conv;
  if (conv === null || conv === "0") return rows[0]?.real_model_id || "无对话";
  return `#${conv}`;
}

/** 组内按 real_model_id 二级折叠（条数降序，同条数按名字序）。 */
export function subGroupsByRealModel(rows: RecentRequest[]): RecentSubGroup[] {
  const byModel = new Map<string, RecentRequest[]>();
  for (const r of rows) {
    const bucket = byModel.get(r.real_model_id);
    if (bucket) bucket.push(r);
    else byModel.set(r.real_model_id, [r]);
  }
  return [...byModel.entries()]
    .map(([realModel, subRows]) => {
      const ttft = subRows.map((r) => r.ttft_ms).filter((v): v is number => v != null);
      return {
        id: `sub:${realModel}`,
        realModel,
        rows: subRows,
        okCount: subRows.filter((r) => r.ok).length,
        failCount: subRows.length - subRows.filter((r) => r.ok).length,
        ttftP50: ttft.length ? median(ttft) : null,
        ttftMax: ttft.length ? Math.max(...ttft) : null,
      };
    })
    .sort((a, b) => b.rows.length - a.rows.length || a.realModel.localeCompare(b.realModel));
}

/** 三种模式分组 + 组摘要指标。 */
export function groupRecentRequests(rows: RecentRequest[], mode: RecentGroupMode): RecentGroup[] {
  const byKey = new Map<string, RecentRequest[]>();
  for (const r of rows) {
    const key = groupKey(mode, r);
    const bucket = byKey.get(key);
    if (bucket) bucket.push(r);
    else byKey.set(key, [r]);
  }
  const groups: RecentGroup[] = [];
  for (const [key, groupRows] of byKey) {
    // 后端 recent 是「最近结束」优先，seq 降序即时间倒序。
    groupRows.sort((a, b) => b.seq - a.seq);
    const ttft = groupRows.map((r) => r.ttft_ms).filter((v): v is number => v != null);
    const lat = groupRows.map((r) => r.latency_ms).filter((v): v is number => v != null);
    const tps = groupRows.map((r) => r.tps).filter((v): v is number => v != null);
    const fago = groupRows.map((r) => r.finished_s_ago).filter((v): v is number => v != null);
    const failCount = groupRows.length - groupRows.filter((r) => r.ok).length;
    groups.push({
      id: key,
      label: groupLabel(mode, groupRows),
      model: groupRows[0]?.real_model_id ?? "",
      subs: mode === "real_model" ? [] : subGroupsByRealModel(groupRows),
      rows: groupRows,
      okCount: groupRows.length - failCount,
      failCount,
      hasFail: failCount > 0,
      firstError: groupRows.find((r) => !r.ok && r.error)?.error ?? "",
      ttftP50: ttft.length ? median(ttft) : null,
      ttftMax: ttft.length ? Math.max(...ttft) : null,
      latencyP50: lat.length ? median(lat) : null,
      latencyMax: lat.length ? Math.max(...lat) : null,
      tpsAvg: tps.length ? tps.reduce((a, b) => a + b, 0) / tps.length : null,
      promptSum: groupRows.reduce((a, r) => a + (r.prompt_tokens || 0), 0),
      completionSum: groupRows.reduce((a, r) => a + (r.completion_tokens || 0), 0),
      cachedSum: groupRows.reduce((a, r) => a + (r.cached_tokens || 0), 0),
      finishedSago: fago.length ? Math.min(...fago) : 0,
      compactCount: compactionCount(groupRows),
      sessionCount: recentSessionCount(groupRows),
    });
  }
  return groups;
}

/** 组排序：有失败的置顶（组内仍按时间倒序）；其余按最近活动；conv 模式无对话组垫底。 */
export function sortRecentGroups(groups: RecentGroup[]): RecentGroup[] {
  // bill 压缩单独一组、**永远垫底**（2026-12-11 用户「bill 的压缩单独一组」）：
  // 它是后台噪声 —— 一次对话能触发几十次摘要，混在真会话中间会把它们全挤下去。
  const bill = groups.filter((g) => g.id === "bill");
  const others = groups.filter((g) => g.id !== "bill");
  const noConv = others.filter((g) => g.id.startsWith("rm:"));
  const conv = others.filter((g) => !g.id.startsWith("rm:"));
  const pinned = conv.filter((g) => g.hasFail);
  const rest = conv.filter((g) => !g.hasFail);
  const byActivity = (a: RecentGroup, b: RecentGroup): number => a.finishedSago - b.finishedSago;
  return [...pinned.sort(byActivity), ...rest.sort(byActivity), ...noConv.sort(byActivity), ...bill];
}

/**
 * 在途行（用户 2026-12-10 定案）：固定顶部、不可折叠，只用现有 InflightLease 字段。
 * 状态只显示「进行中」；TTFT/首字节/派单/缓存/tok/s 等后端尚无的字段留 —。
 */
export interface InflightRow {
  key: string;
  /** DSH 会话 id（在途行也可查标题；空 = 客户端没给）。 */
  sessionId: string | null;
  time: string;
  logicalModel: string;
  realModel: string;
  session: string;
  status: string;
  stream: boolean;
  elapsedS: number;
}

export function inflightRows(leases: InflightLease[] | undefined): InflightRow[] {
  return (leases ?? []).map((l) => ({
    key: `lease:${l.seq}:${l.endpoint_id}`,
    sessionId: l.session_id ?? null,
    time: `${Math.round(l.elapsed_s)}s`,
    logicalModel: l.logical_model || DIRECT_LABEL,
    realModel: l.real_model_id,
    session: l.conv && l.conv !== "0" ? `#${l.conv}` : "—",
    status: "进行中",
    stream: l.stream,
    elapsedS: l.elapsed_s,
  }));
}

/** 展开态 localStorage 键（用户强制折叠：默认空集=全折叠，展开的组 id 记忆）。 */
export const EXPANDED_GROUPS_KEY = "as-one.overview.recentExpandedGroups";

export function parseExpandedGroups(raw: string | null): Set<string> {
  try {
    const value: unknown = raw ? JSON.parse(raw) : null;
    if (!Array.isArray(value)) return new Set();
    return new Set(value.filter((x): x is string => typeof x === "string"));
  } catch {
    return new Set();
  }
}

/** 轻量前端过滤（任务卡S §5 + 压缩摘要过滤）：全部/仅失败/仅流式/仅压缩摘要/排除压缩摘要 + 模型名子串搜索。 */
export type RecentFilterMode = "all" | "fail" | "stream" | "compact" | "no_compact";

export function filterRecentRequests(
  rows: RecentRequest[],
  filter: RecentFilterMode,
  query: string,
): RecentRequest[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter === "fail" && r.ok) return false;
    if (filter === "stream" && !r.stream) return false;
    if (filter === "compact" && !isCompaction(r)) return false;
    if (filter === "no_compact" && isCompaction(r)) return false;
    if (q !== "") {
      const o = originOf(r);
      const haystack = `${r.real_model_id} ${r.logical_model ?? ""} ${o.conversation ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
