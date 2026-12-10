/**
 * 总览频道。
 *
 * 页面结构:状态行(标题 + 运行时长 + 就绪/健康与冷却计数)→
 * 「运行中」在途租约卡片(按逻辑模型分卡,直连高亮)→「实时日志」按对话分组
 * 的可展开卡片列表(固定按时间排序 / 条数输入 / 默认折叠)。供应商概览与指标表在
 * 原实现里已整块删除(2026-10-12),本页同样不放回。
 *
 * 数据契约(见 src/renderer/src/api.ts):rendererApi.getStatus() →
 * GatewayStatus;rendererApi.getRuntime() → RuntimeSnapshot(含
 * in_flight_total / by_logical_model / leases / recent / recent_limit)。
 * 轮询沿用固定 5s 间隔。
 *
 * ⚠️ 既有前端自己给 recent/lease 补的 ``conv``(整数)在 As One 契约里是
 * 后端直出的 ``string | null``(装配层 ``String(convNo)``,"0" = 无会话 id,
 * 与 ``conv === 0`` 同义),页面直接消费,不再本地派生。契约允许的
 * 真 null(防御分支)按用户定案「conv 为 null 的按 real_model_id 归类」处理。
 */
import React from "react";
import { rendererApi } from "../api";
import type {
  GatewayStatus,
  InflightLogicalGroup,
  RecentRequest,
  RuntimeSnapshot,
} from "../api";
import { fmtCount, fmtDuration } from "../format";
import {
  DIRECT_LABEL,
  filterRecentRequests,
  groupRecentRequests,
  sortRecentGroups,
  type RecentFilterMode,
  type RecentGroup,
  type RecentGroupMode,
} from "../recent-groups";

/** 实时日志条数设置的兜底默认值(与后端 Router._recent_limit 默认一致)。 */
const DEFAULT_LIMIT = 50;

/** 分组模式选择记忆的 localStorage 键(用户 2026-12-10 定案,任务卡S)。 */
const GROUP_MODE_KEY = "as-one.overview.recentGroupMode";

// ── 实时日志排序:只按时间(最新在前),不再提供排序档选择器(2026-10-25 定案) ──

/** 毫秒 → 「2.6s」(一位小数);空值给「—」。 */
function fmtMs(ms: number | null | undefined): string {
  if (ms == null) return "—";
  return `${(Math.round(ms) / 1000).toFixed(1)}s`;
}

/** TPS:最多一位小数。 */
function fmtTps(tps: number | null | undefined): string {
  if (tps == null) return "—";
  return `${Number(tps).toFixed(1)} tok/s`;
}

/** 错误串截断:卡片里放不下,完整内容在 title 属性里。 */
function truncate(text: string, max: number): string {
  const s = String(text || "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 「运行中」卡片里的真实模型 → 在途条数行(条数自同卡 leases 前端计数)。 */function realModelRows(lm: InflightLogicalGroup): Array<{ real_model: string; n: number }> {
  const counts = new Map<string, number>();
  for (const l of lm.leases) {
    counts.set(l.real_model_id, (counts.get(l.real_model_id) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([real_model, n]) => ({ real_model, n }))
    .sort((a, b) => b.n - a.n || a.real_model.localeCompare(b.real_model));
}

export default function OverviewPage(): React.JSX.Element {
  const [status, setStatus] = React.useState<GatewayStatus | null>(null);
  const [error, setError] = React.useState("");
  /** 在途明细拿不到**不**算页面故障:只有拿到才渲染运行中/实时日志两块。 */
  const [inflight, setInflight] = React.useState<RuntimeSnapshot | null>(null);
  const [recentLimit, setRecentLimit] = React.useState<string>(String(DEFAULT_LIMIT));
  const [recentLimitSaved, setRecentLimitSaved] = React.useState(DEFAULT_LIMIT);
  const [recentLimitSaving, setRecentLimitSaving] = React.useState(false);
  const [recentLimitError, setRecentLimitError] = React.useState("");
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(new Set());
  /** 分组模式(任务卡S):按对话=现状默认;localStorage 记忆上次选择。 */
  const [groupMode, setGroupMode] = React.useState<RecentGroupMode>(() => {
    const saved = window.localStorage.getItem(GROUP_MODE_KEY);
    return saved === "real_model" || saved === "logical_model" ? saved : "conv";
  });
  /** 轻量过滤(任务卡S §5):全部 / 仅失败 / 仅流式 + 模型名搜索。 */
  const [filterMode, setFilterMode] = React.useState<RecentFilterMode>("all");
  const [modelQuery, setModelQuery] = React.useState("");
  /** 组内二级折叠(按 real_model_id 聚合)的展开态。 */
  const [expandedSubGroups, setExpandedSubGroups] = React.useState<Set<string>>(new Set());

  const load = React.useCallback(async () => {
    //: 独立 try/catch:在途明细失败不该把网关状态一起刷掉。
    try {
      setStatus(await rendererApi.getStatus());
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
    try {
      setInflight(await rendererApi.getRuntime());
    } catch {
      setInflight(null);
    }
  }, []);

  /** 条数设置的初值只拉一次(它不会自己变;改了也是本页写回去的)。 */
  const loadRecentLimit = React.useCallback(async () => {
    try {
      const r = await rendererApi.getSettings();
      //: sections 的内层键是完整点号键 "ui.recent_limit"(与既有实现一致)。
      const n = Number(
        r.sections?.["ui"]?.["ui.recent_limit"] ?? r.sections?.["ui"]?.["recent_limit"],
      );
      if (Number.isFinite(n) && n >= 1) {
        setRecentLimit(String(n));
        setRecentLimitSaved(n);
      }
    } catch {
      /* 静默:读不到时保持 50 兜底 */
    }
  }, []);

  React.useEffect(() => {
    void load();
    void loadRecentLimit();
    //: 沿用固定 5s 轮询。
    const timer = window.setInterval(() => {
      void load();
    }, 5000);
    return () => window.clearInterval(timer);
  }, [load, loadRecentLimit]);

  /**
   * 保存条数 —— 时机是失焦 / 回车(React 的 onChange 是每键击,与 Vue 的
   * @change 语义不同,这里显式挂 onBlur / onKeyDown-Enter)。范围对齐后端
   * min 1 / max 500;空值静默还原,超范围给提示;成功后立刻重拉一次。
   */
  const saveRecentLimit = React.useCallback(async () => {
    const raw = recentLimit;
    const n = raw.trim() === "" ? NaN : Math.trunc(Number(raw));
    if (!Number.isFinite(n)) {
      setRecentLimit(String(recentLimitSaved));
      setRecentLimitError("");
      return;
    }
    if (n < 1 || n > 500) {
      setRecentLimitError("条数需为 1–500 的整数");
      return;
    }
    setRecentLimit(String(n));
    setRecentLimitError("");
    setRecentLimitSaving(true);
    try {
      await rendererApi.saveSettings({ ui: { recent_limit: String(n) } });
      setRecentLimitSaved(n);
      await load();
    } catch (e) {
      setRecentLimitError(`保存失败:${e instanceof Error ? e.message : String(e)}`);
    } finally {
      setRecentLimitSaving(false);
    }
  }, [recentLimit, recentLimitSaved, load]);

  const toggleGroup = React.useCallback((id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** 网关健康摘要:就绪 / 运行秒数 / 健康与冷却模型数。 */
  const summary = status
    ? {
        ready: status.ready,
        reason: status.reason,
        uptime_s: status.uptime_s,
        healthy: status.healthy_count,
        cooldown: status.cooldown_count,
      }
    : null;

  const toggleSubGroup = React.useCallback((id: string) => {
    setExpandedSubGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /**
   * 实时日志分组(任务卡S):先按过滤条件筛行,再按所选模式分组 ——
   * 过滤后的组只包含命中行,组摘要口径随之成立。
   * 组排序:有失败的置顶,其余按最近活动;conv 模式无对话组垫底。
   */
  const recentGroups = React.useMemo<RecentGroup[]>(() => {
    const list = inflight?.recent ?? [];
    const filtered = filterRecentRequests(list, filterMode, modelQuery);
    const grouped = groupRecentRequests(filtered, groupMode);
    return sortRecentGroups(grouped);
  }, [inflight, filterMode, groupMode, modelQuery]);

  /** 明细行:字段与旧表格逐列一致(编号/逻辑模型/真实模型/结果/延迟/TTFT/TPS/
   *  token 三格/结束),二级折叠打开后逐条渲染。 */
  const renderRecentRow = (r: RecentRequest): React.JSX.Element => (
    <div key={r.seq} className={`ov-recentConvRow${!r.ok ? " fail" : ""}`}>
      <span
        className="ov-mono ov-recentConvSeq"
        title={`第 ${r.conv ?? 0} 个对话的第 ${r.seq} 个请求`}
      >
        #{r.conv ?? 0}#{r.seq}
      </span>
      {/* 空逻辑模型 = 直连,与「运行中」卡片同一文案。 */}
      <span className={`ov-mono ov-recentConvLm${!r.logical_model ? " direct" : ""}`}>
        {r.logical_model || DIRECT_LABEL}
      </span>
      <span className="ov-mono ov-dim ov-recentConvRm" title={r.real_model_id}>
        {r.real_model_id}
      </span>
      <span className="ov-recentConvRes">
        <span className={`ov-badge${r.ok ? " ok" : " bad"}`}>
          {r.ok ? r.status || "OK" : r.status || "失败"}
        </span>
        {!r.ok && r.error ? (
          <span className="ov-errText" title={r.error}>{truncate(r.error, 80)}</span>
        ) : null}
      </span>
      <span className="ov-num">{fmtMs(r.latency_ms)}</span>
      {/* 「首字」列（用户 2026-12-09 定案，任务卡 O）：读 first_byte_ms
          （首字节，非正文），缺失回落 ttft_ms；tooltip 写清口径。 */}
      <span
        className="ov-num"
        title={
          r.dispatch_ms != null
            ? `首字节（非正文）：${fmtMs(r.first_byte_ms ?? r.ttft_ms)}；派单(进网关→发出) ${fmtMs(r.dispatch_ms)}，出站到首帧 ${fmtMs((r.first_byte_ms ?? r.ttft_ms ?? 0) - (r.dispatch_ms ?? 0))}`
            : "首字节（非正文）：收到第一个 SSE data 帧；缺失回落 ttft_ms（现有首块口径）"
        }
      >
        {fmtMs(r.first_byte_ms ?? r.ttft_ms)}
      </span>
      <span className="ov-num">{fmtTps(r.tps)}</span>
      <span className="ov-num ov-dim">
        {fmtCount(r.prompt_tokens || 0)} / {fmtCount(r.completion_tokens || 0)}{" "}
        / {fmtCount(r.cached_tokens || 0)}
      </span>
      <span className="ov-num ov-dim">
        {r.finished_s_ago == null ? "—" : `${r.finished_s_ago}s 前`}
      </span>
    </div>
  );

  return (
    <React.Fragment>
      <h1 className="page-title">As One 管理面板</h1>
      {summary ? (
        <p>
          {summary.ready ? (
            <>
              网关运行中 · 运行 {fmtDuration(summary.uptime_s)} · 可用 {summary.healthy} / 冷却{" "}
              {summary.cooldown}
            </>
          ) : (
            <>网关未就绪:{summary.reason ?? "未知原因"}</>
          )}
        </p>
      ) : (
        <p className="na">加载中…</p>
      )}

      {error ? (
        <div className="ov-err">
          {error}
          {error.includes("401") ? (
            <span>
              {" "}
              —— 请在网址后追加 <code>?key=&lt;ONE_API_KEY&gt;</code>
            </span>
          ) : null}
        </div>
      ) : null}

      {inflight ? (
        <>
          {/* ── 运行中:此刻哪些逻辑模型在用哪些真实模型(5s 刷新) ── */}
          <div className="ov-inflight">
            <div className="ov-inflightHead">
              <h2>运行中</h2>
              <span className="count">{inflight.in_flight_total} 条在途</span>
            </div>
            {inflight.in_flight_total === 0 ? null : (
              <div className="ov-inflightGrid">
                {/* 按逻辑模型:谁在用谁。空逻辑模型 = 直连,套 ov-inflightDirect 高亮。 */}
                {inflight.by_logical_model.map((lm) => (
                  <div
                    key={lm.logical_model}
                    className={`ov-inflightCard${lm.logical_model === "" ? " ov-inflightDirect" : ""}`}
                  >
                    <div className="ov-inflightCardHead">
                      {/* 直连卡给固定文案 + 解释(title),别露一个空白标题让人猜。 */}
                      {lm.logical_model === "" ? (
                        <span
                          className="ov-inflightLm"
                          title="客户端直接调用真实模型(provider/model),未经过逻辑模型"
                        >
                          {DIRECT_LABEL}
                        </span>
                      ) : (
                        <span className="ov-inflightLm">{lm.logical_model}</span>
                      )}
                      <span className="count">{lm.in_flight}</span>
                    </div>
                    <ul className="ov-inflightMap">
                      {/* 每行带该真实模型的在途条数(leases 前端计数),条数降序。 */}
                      {realModelRows(lm).map((rm) => (
                        <li key={rm.real_model}>
                          <span className="ov-mono">→ {rm.real_model}</span>
                          <span className="ov-inflightRmN ov-mono">×{rm.n}</span>
                        </li>
                      ))}
                    </ul>
                    <div className="ov-inflightLeases">
                      {lm.leases.map((l) => (
                        <span
                          key={l.seq}
                          className="ov-lease"
                          title={`${l.real_model_id} · ${l.stream ? "流式" : "非流式"} · 已跑 ${l.elapsed_s}s`}
                        >
                          #{l.conv ?? 0}#{l.seq}
                        </span>
                      ))}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>

          {/* ── 实时日志(已结束的请求,固定条数可配置,5s 刷新) ── */}
          <div className="ov-recentBlock">
            <div className="ov-inflightHead">
              <h2>实时日志</h2>
              <span className="count">{inflight.recent?.length ?? 0} 条</span>
              <label
                className="ov-recentLimit"
                title="实时日志最多显示几条;同时决定后端保留区容量(ui.recent_limit)"
              >
                最多
                <input
                  type="number"
                  min={1}
                  max={500}
                  step={1}
                  value={recentLimit}
                  disabled={recentLimitSaving}
                  onChange={(e) => setRecentLimit(e.target.value)}
                  onBlur={() => void saveRecentLimit()}
                  onKeyDown={(e) => {
                    if (e.key === "Enter") void saveRecentLimit();
                  }}
                />
                条
              </label>
              {recentLimitError ? <span className="ov-recentLimitErr">{recentLimitError}</span> : null}
            </div>
            {/* 分组模式选择器 + 轻量过滤(任务卡S):纯前端,模式记 localStorage。 */}
            <div className="ov-recentTools">
              <div className="ov-seg" role="tablist" aria-label="实时日志分组方式">
                {(["conv", "real_model", "logical_model"] as const).map((m) => (
                  <button
                    key={m}
                    type="button"
                    role="tab"
                    aria-selected={groupMode === m}
                    className={`ov-segBtn${groupMode === m ? " on" : ""}`}
                    onClick={() => {
                      setGroupMode(m);
                      window.localStorage.setItem(GROUP_MODE_KEY, m);
                    }}
                  >
                    {m === "conv" ? "按对话" : m === "real_model" ? "按真实模型" : "按逻辑模型"}
                  </button>
                ))}
              </div>
              <div className="ov-seg">
                {(["all", "fail", "stream"] as const).map((f) => (
                  <button
                    key={f}
                    type="button"
                    className={`ov-segBtn${filterMode === f ? " on" : ""}`}
                    onClick={() => setFilterMode(f)}
                  >
                    {f === "all" ? "全部" : f === "fail" ? "仅失败" : "仅流式"}
                  </button>
                ))}
              </div>
              <input
                className="input ov-modelQuery"
                type="search"
                placeholder="搜索模型名"
                value={modelQuery}
                onChange={(e) => setModelQuery(e.target.value)}
              />
            </div>
            {!inflight.recent?.length ? (
              <p className="hint on">暂无已结束的请求。</p>
            ) : recentGroups.length === 0 ? (
              <p className="hint on">没有符合过滤条件的请求。</p>
            ) : (
              <div className="ov-recentConvList">
                {/* 一张卡一个组:卡头汇总(p50 口径)+ 组内二级折叠/逐条(默认收起)。 */}
                {recentGroups.map((g) => (
                  <div
                    key={g.id}
                    className={`ov-recentConv${g.hasFail ? " hasFail" : ""}${expandedGroups.has(g.id) ? " open" : ""}`}
                  >
                    <div
                      className="ov-recentConvHead"
                      title={expandedGroups.has(g.id) ? "收起明细" : "展开明细"}
                      onClick={() => toggleGroup(g.id)}
                    >
                      <span className="ov-recentConvHeadId">
                        <span className="ov-recentConvCaret">
                          {expandedGroups.has(g.id) ? "▾" : "▸"}
                        </span>
                        {/* 模型名不做中间截断:title 保留全名,列宽不足尾部省略(CSS)。 */}
                        {groupMode === "real_model" ? (
                          <span className="ov-recentConvTitle ov-mono" title={g.label}>
                            <span className="ov-provider">{g.label.split("/")[0]}</span>
                            {g.label.split("/").slice(1).join("/") || g.label}
                          </span>
                        ) : (
                          <span className="ov-recentConvTitle ov-mono" title={g.label}>
                            {g.label}
                          </span>
                        )}
                      </span>
                      <span className="ov-recentConvRes">
                        <span className="ov-recentConvN">{g.rows.length} 条</span>
                        <span className={`ov-badge${g.failCount ? " bad" : " ok"}`}>OK ×{g.okCount}</span>
                        {/* 有失败的组置顶并给红色 FAIL×n 徽标(任务卡S §4)。 */}
                        {g.hasFail ? (
                          <span className="ov-failBadge" title={g.firstError}>
                            FAIL×{g.failCount}
                          </span>
                        ) : null}
                        {g.firstError ? (
                          <span className="ov-errText" title={g.firstError}>
                            {truncate(g.firstError, 80)}
                          </span>
                        ) : null}
                      </span>
                      <span
                        className="ov-num"
                        title={`延迟 p50 ${fmtMs(g.latencyP50)} / 最大 ${fmtMs(g.latencyMax)}`}
                      >
                        延迟 {fmtMs(g.latencyP50)}/{fmtMs(g.latencyMax)}
                      </span>
                      <span
                        className="ov-num"
                        title="TTFT 首字延迟 p50/最大(有样本才算;非流式无样本显示 —)"
                      >
                        TTFT {fmtMs(g.ttftP50)}/{fmtMs(g.ttftMax)}
                      </span>
                      <span className="ov-num">{fmtTps(g.tpsAvg)}</span>
                      <span className="ov-num" title="缓存命中率 = cached_sum / prompt_sum">
                        {g.promptSum > 0 ? `${((g.cachedSum / g.promptSum) * 100).toFixed(1)}%` : "—"}
                      </span>
                      <span className="ov-num ov-dim">{g.finishedSago}s 前</span>
                    </div>
                    {expandedGroups.has(g.id)
                      ? g.subs.length > 0
                        ? /* 组内二级折叠:按 real_model_id 聚合(任务卡S §2)。 */
                          g.subs.map((sub) => (
                            <div key={sub.id}>
                              <div
                                className="ov-subGroupHead"
                                title={expandedSubGroups.has(sub.id) ? "收起请求" : "展开请求"}
                                onClick={() => toggleSubGroup(sub.id)}
                              >
                                <span className="ov-mono ov-subGroupModel">{sub.realModel}</span>
                                <span className="ov-dim">
                                  {sub.rows.length} 条 · OK×{sub.okCount}
                                  {sub.failCount > 0 ? ` / FAIL×${sub.failCount}` : ""} · TTFT{" "}
                                  {fmtMs(sub.ttftP50)}/{fmtMs(sub.ttftMax)}
                                </span>
                              </div>
                              {expandedSubGroups.has(sub.id)
                                ? sub.rows.map((r) => renderRecentRow(r))
                                : null}
                            </div>
                          ))
                        : g.rows.map((r) => renderRecentRow(r))
                      : null}
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}
    </React.Fragment>
  );
}

export { OverviewPage };
