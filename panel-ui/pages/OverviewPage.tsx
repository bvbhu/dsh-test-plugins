/**
 * 总览频道。
 *
 * 页面结构:状态行(标题 + 运行时长 + 就绪/健康计数)→ TTFT 分级手动开关 →
 * 「运行中」在途租约卡片 →「实时日志」表格(顶部固定在途行 + 可折叠分组行,
 * 统一 11 列 grid / 默认折叠 / 展开态记忆)。供应商概览与指标表在原实现里
 * 已整块删除(2026-10-12),本页同样不放回。
 *
 * 数据契约(见 panel/types.ts):rendererApi.getStatus() → GatewayStatus;
 * rendererApi.getRuntime() → RuntimeSnapshot(含 in_flight_total / leases /
 * recent / recent_limit)。轮询沿用固定 5s 间隔。
 *
 * ⚠️ conv 是后端直出的 string | null(装配层 String(convNo),"0" = 无会话 id)。
 * 来源相关字段(origin/purpose/conversation…)由 compact-fix 追加为可选字段,
 * 旧数据缺字段一律按「直连 / 非摘要」处理,不在前端编造。
 */
import React from "react";
import { rendererApi } from "../api";
import type {
  GatewayStatus,
  InflightLogicalGroup,
  RecentRequest,
  RuntimeSnapshot,
  TtftOffState,
} from "../api";
import { fmtCount, fmtDuration } from "../format";
import {
  cacheHitRate,
  compactionCount,
  DIRECT_LABEL,
  EXPANDED_GROUPS_KEY,
  filterRecentRequests,
  groupRecentRequests,
  inflightRows,
  logicalModelSummary,
  parseExpandedGroups,
  realModelSummary,
  sessionLabel,
  sortRecentGroups,
  sourceLabel,
  sourceSummary,
  subGroupsByRealModel,
  type RecentFilterMode,
  type RecentGroup,
  type RecentGroupMode,
} from "../recent-groups";

/** 实时日志条数设置的兜底默认值(与后端 Router._recent_limit 默认一致)。 */
const DEFAULT_LIMIT = 50;

/** 分组模式选择记忆的 localStorage 键(用户 2026-12-10 定案,任务卡S)。 */
const GROUP_MODE_KEY = "as-one.overview.recentGroupMode";

/** 来源过滤档(与 全部/仅失败/仅流式 正交,叠加生效)。 */
type CompactFilterMode = "all" | "compact" | "no_compact";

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

/** p50/max 同格:两侧都空给「—」。 */
function fmtRange(p50: number | null, max: number | null): string {
  if (p50 == null && max == null) return "—";
  return `${fmtMs(p50)}/${fmtMs(max)}`;
}

/** 错误串截断:表格放不下,完整内容在 title 属性里。 */
function truncate(text: string, max: number): string {
  const s = String(text || "");
  return s.length > max ? `${s.slice(0, max)}…` : s;
}

/** 后端 ttftOffState().source → 状态小字(原样映射,不在前端推断)。 */
function ttftSourceText(source: TtftOffState["source"] | undefined): string {
  if (source === "auto_off_window") return "自动（夜间关闭时段）";
  if (source === "auto_day") return "自动（白天）";
  if (source === "manual") return "手动";
  return "—";
}

/** 「运行中」卡片里的真实模型 → 在途条数行(条数自同卡 leases 前端计数)。 */
function realModelRows(lm: InflightLogicalGroup): Array<{ real_model: string; n: number }> {
  const counts = new Map<string, number>();
  for (const l of lm.leases) {
    counts.set(l.real_model_id, (counts.get(l.real_model_id) ?? 0) + 1);
  }
  return [...counts.entries()]
    .map(([real_model, n]) => ({ real_model, n }))
    .sort((a, b) => b.n - a.n || a.real_model.localeCompare(b.real_model));
}

/** 供应商/真实模型拆列:provider 淡色 + 模型名;title 保留全名。 */
function RealModelCell({ id }: { id: string }): React.JSX.Element {
  const slash = id.indexOf("/");
  const provider = slash > 0 ? id.slice(0, slash) : "";
  const model = slash > 0 ? id.slice(slash + 1) : id;
  return (
    <span className="ov-mono ov-logReal" title={id}>
      {provider ? <span className="ov-provider">{provider}/</span> : null}
      {model}
    </span>
  );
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
  /** 展开的组 id 集合(用户强制折叠:默认空=全折叠,展开态记 localStorage)。 */
  const [expandedGroups, setExpandedGroups] = React.useState<Set<string>>(() =>
    parseExpandedGroups(window.localStorage.getItem(EXPANDED_GROUPS_KEY)),
  );
  /** 分组模式(任务卡S):按对话=默认;localStorage 记忆上次选择。 */
  const [groupMode, setGroupMode] = React.useState<RecentGroupMode>(() => {
    const saved = window.localStorage.getItem(GROUP_MODE_KEY);
    return saved === "real_model" || saved === "logical_model" ? saved : "conv";
  });
  const [filterMode, setFilterMode] = React.useState<RecentFilterMode>("all");
  const [compactMode, setCompactMode] = React.useState<CompactFilterMode>("all");
  const [modelQuery, setModelQuery] = React.useState("");
  /** 组内二级折叠(按 real_model_id 聚合)的展开态。 */
  const [expandedSubGroups, setExpandedSubGroups] = React.useState<Set<string>>(new Set());
  /** TTFT 分级手动开关状态(依赖 compact-fix 的后端方法,缺失只提示不崩)。 */
  const [ttftState, setTtftState] = React.useState<TtftOffState | null>(null);
  const [ttftBusy, setTtftBusy] = React.useState(false);
  const [ttftError, setTtftError] = React.useState("");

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
    // TTFT 分级状态:旧宿主没有该方法时静默留空(不崩页面)。
    if (rendererApi.ttftOffState) {
      try {
        setTtftState(await rendererApi.ttftOffState());
      } catch {
        setTtftState(null);
      }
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

  /** 展开/收起一个分组,并把展开 id 集合写回 localStorage。 */
  const toggleGroup = React.useCallback((id: string) => {
    setExpandedGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      window.localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify([...next]));
      return next;
    });
  }, []);

  const toggleSubGroup = React.useCallback((id: string) => {
    setExpandedSubGroups((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      return next;
    });
  }, []);

  /** TTFT 分级开关:off=true 关 / false 开 / null 恢复自动;点击后立即刷新。 */
  const setTtft = React.useCallback(
    async (off: boolean | null) => {
      if (!rendererApi.setTtftOffManual) {
        setTtftError("当前宿主不支持 TTFT 分级开关（依赖 compact-fix 后端方法）");
        return;
      }
      setTtftBusy(true);
      setTtftError("");
      try {
        await rendererApi.setTtftOffManual(off);
        await load();
      } catch (e) {
        setTtftError(`切换失败:${e instanceof Error ? e.message : String(e)}`);
      } finally {
        setTtftBusy(false);
      }
    },
    [load],
  );

  /**
   * 实时日志:先按过滤条件筛行(来源过滤与 全部/失败/流式 正交叠加),再分组 ——
   * 过滤后的组只包含命中行,组摘要口径随之成立。
   */
  const recentGroups = React.useMemo<RecentGroup[]>(() => {
    const list = inflight?.recent ?? [];
    let filtered = filterRecentRequests(list, filterMode, modelQuery);
    if (compactMode !== "all") filtered = filterRecentRequests(filtered, compactMode, "");
    const grouped = groupRecentRequests(filtered, groupMode);
    return sortRecentGroups(grouped);
  }, [inflight, filterMode, compactMode, groupMode, modelQuery]);

  /** 单条请求行:11 列与表头/组头共用 .ov-logRow 网格,逐列对齐。 */
  const renderRecentRow = (r: RecentRequest): React.JSX.Element => {
    const src = sourceLabel(r);
    return (
      <div key={`req:${r.seq}:${r.endpoint_id}`} className={`ov-logRow ov-logDetail${!r.ok ? " fail" : ""}`}>
        <span className="ov-num ov-dim" title="距结束时间">
          {r.finished_s_ago == null ? "—" : `${r.finished_s_ago}s 前`}
        </span>
        <span className={`ov-mono ov-logLm${!r.logical_model ? " direct" : ""}`} title={r.logical_model || DIRECT_LABEL}>
          {r.logical_model || DIRECT_LABEL}
        </span>
        <RealModelCell id={r.real_model_id} />
        <span className={`ov-logSource${src.heuristic ? " heuristic" : ""}`} title={src.heuristic ? "按文本特征识别" : src.text}>
          {src.text}
          {src.heuristic ? "?" : ""}
        </span>
        <span className="ov-mono ov-dim" title={sessionLabel(r)}>{sessionLabel(r)}</span>
        <span className="ov-logStatus">
          <span className={`ov-badge${r.ok ? " ok" : " bad"}`} title={r.error ?? undefined}>
            {r.ok ? r.status || "OK" : r.status || "失败"}
          </span>
          {!r.ok && r.error ? (
            <span className="ov-errText" title={r.error}>{truncate(r.error, 80)}</span>
          ) : null}
        </span>
        <span className="ov-num">{fmtMs(r.latency_ms)}</span>
        <span className="ov-num" title="TTFT 首字延迟（首块口径）">{fmtMs(r.ttft_ms)}</span>
        <span className="ov-num ov-dim">
          {fmtCount(r.prompt_tokens)} / {fmtCount(r.completion_tokens)}
        </span>
        <span className="ov-num" title="缓存命中率 = cached / prompt">
          {cacheHitRate(r.cached_tokens ?? 0, r.prompt_tokens ?? 0) == null
            ? "—"
            : `${cacheHitRate(r.cached_tokens ?? 0, r.prompt_tokens ?? 0)!.toFixed(1)}%`}
        </span>
        <span className="ov-num">{fmtTps(r.tps)}</span>
      </div>
    );
  };

  /** 折叠态组头:11 列全部填有效信息(不出现只有 #n / 只有模型名的空行)。 */
  const renderGroupHead = (g: RecentGroup, open: boolean): React.JSX.Element => {
    const nCompact = compactionCount(g.rows);
    const sourceText =
      nCompact > 0
        ? nCompact === g.rows.length
          ? `压缩摘要 ${nCompact} 条`
          : `含摘要 ${nCompact} 条`
        : sourceSummary(g.rows);
    // 按对话分组:会话列给 #n;按真实/逻辑模型分组:会话列给涉及会话数。
    const sessionCell =
      g.id.startsWith("conv:")
        ? g.label
        : g.sessionCount > 0
          ? `${g.sessionCount} 会话`
          : "—";
    return (
      <div
        className={`ov-logRow ov-logGroup${g.hasFail ? " hasFail" : ""}${open ? " open" : ""}`}
        title={open ? "收起明细" : "展开明细"}
        onClick={() => toggleGroup(g.id)}
      >
        <span className="ov-num ov-dim" title={open ? "收起明细" : "展开明细"}>
          <span className="ov-groupCaret">{open ? "▾" : "▸"}</span>
          {g.finishedSago}s 前
          {/* 条数跟着时间走:状态列只有 20ch,塞进「N 条」会把 OK×/FAIL× 挤到下一列(串列)。 */}
          <span className="ov-recentConvN">{g.rows.length} 条</span>
        </span>
        <span className="ov-mono ov-logLm" title={logicalModelSummary(g.rows)}>
          {logicalModelSummary(g.rows)}
        </span>
        <RealModelCell id={realModelSummary(g.rows)} />
        <span className="ov-logSource" title={g.firstError || sourceText}>{sourceText}</span>
        <span className="ov-mono" title={sessionCell}>{sessionCell}</span>
        <span className="ov-logStatus">
          <span className={`ov-badge${g.failCount ? " bad" : " ok"}`}>OK×{g.okCount}</span>
          {g.hasFail ? (
            <span className="ov-failBadge" title={g.firstError}>FAIL×{g.failCount}</span>
          ) : null}
        </span>
        <span className="ov-num" title="延迟 p50/max">{fmtRange(g.latencyP50, g.latencyMax)}</span>
        <span className="ov-num" title="TTFT p50/max（非流式无样本不算）">
          {fmtRange(g.ttftP50, g.ttftMax)}
        </span>
        <span className="ov-num ov-dim">
          {fmtCount(g.promptSum)} / {fmtCount(g.completionSum)}
        </span>
        <span className="ov-num" title="缓存命中率 = cached_sum / prompt_sum">
          {cacheHitRate(g.cachedSum, g.promptSum) == null
            ? "—"
            : `${cacheHitRate(g.cachedSum, g.promptSum)!.toFixed(1)}%`}
        </span>
        <span className="ov-num">{fmtTps(g.tpsAvg)}</span>
      </div>
    );
  };

  /** 组内二级折叠头(按 real_model_id),对齐到同一网格。 */
  const renderSubGroup = (g: RecentGroup): React.JSX.Element[] => {
    if (g.subs.length === 0) return g.rows.map((r) => renderRecentRow(r));
    return g.subs.map((sub) => {
      const open = expandedSubGroups.has(sub.id);
      return (
        <React.Fragment key={sub.id}>
          <div className="ov-logRow ov-logSub" title={open ? "收起请求" : "展开请求"} onClick={() => toggleSubGroup(sub.id)}>
            <span className="ov-num ov-dim"><span className="ov-groupCaret">{open ? "▾" : "▸"}</span></span>
            <span className="ov-mono ov-dim">—</span>
            <RealModelCell id={sub.realModel} />
            <span className="ov-dim">—</span>
            <span className="ov-dim">—</span>
            <span className="ov-logStatus">
              <span className="ov-recentConvN">{sub.rows.length} 条</span>
              <span className={`ov-badge${sub.failCount ? " bad" : " ok"}`}>OK×{sub.okCount}</span>
              {sub.failCount > 0 ? <span className="ov-failBadge">FAIL×{sub.failCount}</span> : null}
            </span>
            <span className="ov-dim">—</span>
            <span className="ov-num" title="TTFT p50/max">{fmtRange(sub.ttftP50, sub.ttftMax)}</span>
            <span className="ov-dim">—</span>
            <span className="ov-dim">—</span>
            <span className="ov-dim">—</span>
          </div>
          {open ? sub.rows.map((r) => renderRecentRow(r)) : null}
        </React.Fragment>
      );
    });
  };

  const inflightRowList = inflightRows(inflight?.leases);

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

      {/* TTFT 分级手动开关(用户要求放总览页;依赖 compact-fix 后端方法,失败只提示)。 */}
      <div className="ov-ttftCtl">
        <span
          className="ov-ttftLabel"
          title={ttftState ? `当前：${ttftState.off ? "已关闭" : "已开启"}（${ttftSourceText(ttftState.source)}；时间窗或手动，手动后到下一个时间点恢复自动）` : "状态未知"}
        >
          TTFT 分级：
          {/* 用户 2026-12-11:「无法显示当前状态」—— 之前只有两个按钮、没有任何高亮,
              也没有文字说明现在到底是开还是关。这里直接把状态写出来,按钮再用 on 类高亮。 */}
          <strong className={`ov-ttftState${ttftState === null ? " unknown" : ttftState.off ? " off" : " on"}`}>
            {ttftState === null ? "读取中" : ttftState.off ? "已关闭" : "已开启"}
          </strong>
        </span>
        <div className="ov-seg" role="group" aria-label="TTFT 分级开关">
          <button
            type="button"
            className={`ov-segBtn${ttftState !== null && !ttftState.off ? " on" : ""}`}
            disabled={ttftBusy || !ttftState || !ttftState.off}
            onClick={() => void setTtft(false)}
          >
            开
          </button>
          <button
            type="button"
            className={`ov-segBtn${ttftState !== null && ttftState.off ? " on" : ""}`}
            disabled={ttftBusy || !ttftState || ttftState.off}
            onClick={() => void setTtft(true)}
          >
            关
          </button>
        </div>
        <span className="ov-ttftSource" title="状态来源由后端返回">{ttftSourceText(ttftState?.source)}</span>
        {ttftError ? <span className="ov-ttftErr" title={ttftError}>⚠ {truncate(ttftError, 40)}</span> : null}
      </div>

      {inflight && inflight.in_flight_total > 0 ? (
        <>{/* ── 运行中:此刻哪些逻辑模型在用哪些真实模型(5s 刷新) ── */}
          <div className="ov-inflight">
            <div className="ov-inflightHead">
              <h2>运行中</h2>
              <span className="count">{inflight.in_flight_total} 条在途</span>
            </div>
            {inflight.in_flight_total === 0 ? null : (
              <div className="ov-inflightGrid">
                {inflight.by_logical_model.map((lm) => (
                  <div
                    key={lm.logical_model}
                    className={`ov-inflightCard${lm.logical_model === "" ? " ov-inflightDirect" : ""}`}
                  >
                    <div className="ov-inflightCardHead">
                      {lm.logical_model === "" ? (
                        <span className="ov-inflightLm" title="客户端直接调用真实模型(provider/model),未经过逻辑模型">
                          {DIRECT_LABEL}
                        </span>
                      ) : (
                        <span className="ov-inflightLm">{lm.logical_model}</span>
                      )}
                      <span className="count">{lm.in_flight}</span>
                    </div>
                    <ul className="ov-inflightMap">
                      {realModelRows(lm).map((rm) => (
                        <li key={rm.real_model}>
                          <span className="ov-mono">→ {rm.real_model}</span>
                          <span className="ov-inflightRmN ov-mono">×{rm.n}</span>
                        </li>
                      ))}
                    </ul>
                  </div>
                ))}
              </div>
            )}
          </div>
        </>
      ) : null}

      {inflight ? (
        <>{/* ── 实时日志(已结束的请求,固定条数可配置,5s 刷新) ── */}
          <div className="ov-recentBlock">
            <div className="ov-inflightHead">
              <h2>实时日志</h2>
              <span className="count">{inflight.recent?.length ?? 0} 条</span>
            </div>
            {/* 控制区两行(用户 2026-12-11 定案:9 chip 不再挤一行):
                 第一行 = 分组模式 + 搜索 + 条数上限;第二行 = 状态过滤 + 来源过滤。
                 纯前端,模式记 localStorage;窄屏自动换行,不压缩 chip 文字。 */}
            <div className="ov-recentTools">
              <div className="ov-toolsRow">
                <span className="ov-toolsLabel">分组：</span>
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
                <input
                  className="input ov-modelQuery"
                  type="search"
                  placeholder="搜索模型名/会话"
                  value={modelQuery}
                  onChange={(e) => setModelQuery(e.target.value)}
                />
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
              <div className="ov-toolsRow">
                <span className="ov-toolsLabel">状态：</span>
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
                <span className="ov-toolsLabel">来源：</span>
                <div className="ov-seg" role="group" aria-label="压缩摘要过滤">
                  {(["all", "compact", "no_compact"] as const).map((c) => (
                    <button
                      key={c}
                      type="button"
                      className={`ov-segBtn${compactMode === c ? " on" : ""}`}
                      onClick={() => setCompactMode(c)}
                    >
                      {c === "all" ? "全部来源" : c === "compact" ? "仅压缩摘要" : "排除压缩摘要"}
                    </button>
                  ))}
                </div>
              </div>
            </div>

            {/* 统一 11 列表头:组头 / 明细 / 在途共用 .ov-logRow 网格,逐列对齐。 */}
            <div className="ov-logTable">
              <div className="ov-logRow ov-logHead" aria-hidden="true">
                <span>时间</span><span>逻辑模型</span><span>供应商/真实模型</span><span>来源</span>
                <span>会话</span><span>状态</span><span>延迟</span><span>TTFT</span>
                <span>prompt/completion</span><span>缓存</span><span>tok/s</span>
              </div>

              {/* 在途区:固定顶部、不可折叠,只用现有 lease 字段,缺失格 —。 */}
              {inflightRowList.length > 0 ? (
                <div className="ov-logInflight">
                  {inflightRowList.map((l) => (
                    <div key={l.key} className="ov-logRow ov-logLive">
                      <span className="ov-num ov-dim">{l.time}</span>
                      <span className={`ov-mono ov-logLm${l.logicalModel === DIRECT_LABEL ? " direct" : ""}`}>{l.logicalModel}</span>
                      <RealModelCell id={l.realModel} />
                      <span className="ov-dim">—</span>
                      <span className="ov-mono ov-dim">{l.session}</span>
                      <span className="ov-logStatus"><span className="ov-badge live">进行中{l.stream ? " · 流式" : ""}</span></span>
                      <span className="ov-dim">—</span><span className="ov-dim">—</span>
                      <span className="ov-dim">—</span><span className="ov-dim">—</span>
                      <span className="ov-dim">—</span>
                    </div>
                  ))}
                </div>
              ) : null}

              {/* 空态区分(用户 2026-12-11 定案):后端没返回任何请求 → 「暂无请求」;
                  返了但全被过滤掉 → 「没有符合过滤条件的请求。」 */}
              {(inflight.recent?.length ?? 0) === 0 ? (
                <p className="hint on">暂无请求</p>
              ) : recentGroups.length === 0 ? (
                <p className="hint on">没有符合过滤条件的请求。</p>
              ) : (
                <div className="ov-logGroups">
                  {recentGroups.map((g) => {
                    const open = expandedGroups.has(g.id);
                    return (
                      <div key={g.id} className={`ov-logGroupWrap${g.hasFail ? " hasFail" : ""}`}>
                        {renderGroupHead(g, open)}
                        {open ? renderSubGroup(g) : null}
                      </div>
                    );
                  })}
                </div>
              )}
            </div>
          </div>
        </>
      ) : null}
    </React.Fragment>
  );
}

export { OverviewPage };
