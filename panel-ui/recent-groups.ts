/**
 * 实时日志分组纯函数（用户 2026-12-10 定案，任务卡S）。
 *
 * 三种分组模式（OverviewPage 的选择器记忆在 localStorage）：
 * - conv        按对话（conv 为 null/0 的按 real_model_id 归类）—— 现状默认；
 * - real_model  按真实模型（组标签 = provider 徽标 + 模型名）；
 * - logical_model 按逻辑模型（null → 「直连」）。
 *
 * 组摘要指标：条数/OK/FAIL、TTFT p50+max（有样本才算，非流式显示 —）、
 * latency p50+max、tok/s 均值、缓存命中率（cached_sum/prompt_sum）、最近活动。
 * 有失败的组置顶；组内按 real_model_id 二级折叠。
 *
 * 本模块不依赖 React，便于单测（test/overview-grouping.test.ts）。
 */
import type { RecentRequest } from "../panel/types.js";

/** 「直连」文案：逻辑模型为空 = 客户端直接调真实模型。 */
export const DIRECT_LABEL = "直连";

/** 实时日志分组模式。 */
export type RecentGroupMode = "conv" | "real_model" | "logical_model";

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

/** 分组键：conv 模式 conv 为 null/0 时按 real_model_id 归类（用户定案）。 */
function groupKey(mode: RecentGroupMode, r: RecentRequest): string {
  if (mode === "real_model") return `rm:${r.real_model_id}`;
  if (mode === "logical_model") return `lm:${r.logical_model ?? DIRECT_LABEL}`;
  const conv = r.conv;
  return conv === null || conv === "0" ? `rm:${r.real_model_id}` : `conv:${conv}`;
}

/** 组标签：conv → #n；real_model → 真实模型全名；logical_model → 逻辑模型或「直连」。 */
function groupLabel(mode: RecentGroupMode, rows: RecentRequest[]): string {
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
    });
  }
  return groups;
}

/** 组排序：有失败的置顶（组内仍按时间倒序）；其余按最近活动；conv 模式无对话组垫底。 */
export function sortRecentGroups(groups: RecentGroup[]): RecentGroup[] {
  const noConv = groups.filter((g) => g.id.startsWith("rm:"));
  const conv = groups.filter((g) => !g.id.startsWith("rm:"));
  const pinned = conv.filter((g) => g.hasFail);
  const rest = conv.filter((g) => !g.hasFail);
  const byActivity = (a: RecentGroup, b: RecentGroup): number => a.finishedSago - b.finishedSago;
  return [...pinned.sort(byActivity), ...rest.sort(byActivity), ...noConv.sort(byActivity)];
}

/** 轻量前端过滤（任务卡S §5）：全部/仅失败/仅流式 + 模型名子串搜索。 */
export type RecentFilterMode = "all" | "fail" | "stream";

export function filterRecentRequests(
  rows: RecentRequest[],
  filter: RecentFilterMode,
  query: string,
): RecentRequest[] {
  const q = query.trim().toLowerCase();
  return rows.filter((r) => {
    if (filter === "fail" && r.ok) return false;
    if (filter === "stream" && !r.stream) return false;
    if (q !== "") {
      const haystack = `${r.real_model_id} ${r.logical_model ?? ""}`.toLowerCase();
      if (!haystack.includes(q)) return false;
    }
    return true;
  });
}
