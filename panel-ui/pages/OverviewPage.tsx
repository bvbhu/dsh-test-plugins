/**
 * 总览频道。
 *
 * 页面结构:状态行(标题 + 运行时长 + 就绪/健康计数) →「运行中」在途租约卡片
 * →「实时日志」表格(顶部固定在途行 + 可折叠分组行,统一 8 列表格 / 平铺无分组)。
 * 供应商概览与指标表在原实现里已整块删除(2026-10-12),本页同样不放回。
 * (原总览页的「跳过响应较慢的模型」TTFT 分级开关已随 fast-due-first 策略于
 *  2026-12-12 移除。)
 *
 * 数据契约(见 panel/types.ts):rendererApi.getStatus() → GatewayStatus;
 * rendererApi.getRuntime() → RuntimeSnapshot(含 in_flight_total / leases /
 * recent / recent_limit)。轮询拆两路:运行时明细(运行中 + 实时日志)1s,
 * 网关状态/健康统计(重)仍 5s;两路各自防重入。
 * 顶部运行时长不用 5s 快照原地等待:以最近一次 `uptime_s` 为基线,每秒本地推进,
 * 下次快照到来时再校准(2026-12-19 用户定案)。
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
} from "../api";
import { fmtCount, fmtDuration } from "../format";
import {
  DIRECT_LABEL,
  EXPANDED_GROUPS_KEY,
  groupRecentRequests,
  inflightRows,
  isBillCompaction,
  parseExpandedGroups,
  repeatCountOf,
  repeatTotal,
  sortRecentGroups,
} from "../recent-groups";

/** 实时日志条数设置的兜底默认值(与后端 Router._recent_limit 默认一致)。 */
const DEFAULT_LIMIT = 50;

/** 顶部网关状态/健康统计的刷新周期(重查询,保持原 5s)。 */
const STATUS_REFRESH_MS = 5_000;

/** 运行中卡片与实时日志的刷新周期(轻查询,2026-12-19 用户定案约 1s)。 */
const RUNTIME_REFRESH_MS = 1_000;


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

/**
 * 缓存命中率：`cached / prompt`，**保留一位小数 + `%`**（2026-12-13 用户定案
 * 「显示输入/输出/缓存命中率（%，保留一位小数）」）。
 *
 * 为什么分母是 `prompt_tokens` 而不是 `cached + prompt`：上游口径里
 * `prompt_tokens` **已经包含**缓存命中的部分（`cached_tokens` 是它的子集），
 * 与 `recent-groups.ts:chipCacheRate` 的既有算法同源（`cached / prompt`）。
 *
 * 无输入（或为 0）→ `—`：没有样本时写 0% 会让人误以为「缓存完全没命中」。
 */
function fmtRate(prompt: number | null | undefined, cached: number | null | undefined): string {
  if (prompt == null || prompt <= 0) return "—";
  const hit = cached == null ? 0 : cached;
  return `${((hit / prompt) * 100).toFixed(1)}%`;
}

/**
 * 距结束秒数 → 结束时刻 hh:mm:ss(本机时区)。
 * 契约只给 finished_s_ago、没有绝对时间戳,这里用「当前时间 - 距结束秒数」反推;
 * 1s 轮询下误差不超过一个轮询周期,日志列表够用。空值给「—」。
 */
function fmtFinishedClock(sAgo: number | null | undefined): string {
  if (sAgo == null || !Number.isFinite(sAgo)) return "—";
  const d = new Date(Date.now() - sAgo * 1000);
  const p = (n: number): string => String(n).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`;
}

/** p50/max 同格:两侧都空给「—」。 */
function fmtRange(p50: number | null, max: number | null): string {
  if (p50 == null && max == null) return "—";
  return `${fmtMs(p50)}/${fmtMs(max)}`;
}

/**
 * 由最新 `uptime_s` 快照和本地秒表算展示值。
 *
 * 为什么要 localElapsedMs:运行时长每 5s 才从后端拿一次,直接用快照值会看到
 * 「5s 一跳」。这里用「快照值 + 快照之后流逝的本地时间」填补空档;后端新快照
 * 一到就重新校准,不会累积漂移。非有限/负值不参与,回退到原快照值。
 */
export function uptimeFromSnapshot(
  uptimeS: number | null | undefined,
  localElapsedMs: number,
): number | null | undefined {
  if (uptimeS == null || !Number.isFinite(uptimeS) || uptimeS < 0) return uptimeS;
  const advance = Number.isFinite(localElapsedMs) ? Math.max(0, localElapsedMs) / 1000 : 0;
  return uptimeS + advance;
}

/**
 * 复制文本到剪贴板(用户 2026-12-11:错误串太长不该占宽度,改成短截断 + 一键复制)。
 * 非安全上下文 / 旧内核没有 clipboard 时退化为 textarea + execCommand。
 */
async function copyText(text: string): Promise<boolean> {
  try {
    if (navigator.clipboard && window.isSecureContext) {
      await navigator.clipboard.writeText(text);
      return true;
    }
  } catch {
    /* 落到下面的退化路径 */
  }
  try {
    const ta = document.createElement("textarea");
    ta.value = text;
    ta.style.position = "fixed";
    ta.style.opacity = "0";
    document.body.appendChild(ta);
    ta.select();
    const ok = document.execCommand("copy");
    document.body.removeChild(ta);
    return ok;
  } catch {
    return false;
  }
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
  /** 刚复制成功/失败的那一行 key(临时态,1.2s 后自动清空)。 */
  const [copiedKey, setCopiedKey] = React.useState("");

  /** 两路轮询共用的防重入标记(避免慢响应叠加,让 5s/1s 都是「至少」间隔)。 */
  const statusInFlight = React.useRef(false);
  const runtimeInFlight = React.useRef(false);
  /**
   * 运行时长基线:`uptime_s` 快照时间(ms)与快照值。只由 getStatus 回包校准,
   * 1s 的本地秒表只改 nowMs、绝不重拉后端,因此不会把重查询拉成 1s。
   */
  const uptimeBaseRef = React.useRef<{ atMs: number; valueS: number } | null>(null);
  const [nowMs, setNowMs] = React.useState<number>(() => Date.now());

  /** 单路轮询:已有在途请求就跳过该拍,避免慢响应叠加成并发调用。 */
  const pollOne = React.useCallback(
    async (
      inFlight: React.MutableRefObject<boolean>,
      loadOne: () => Promise<void>,
    ): Promise<void> => {
      if (inFlight.current) return;
      inFlight.current = true;
      try {
        await loadOne();
      } finally {
        inFlight.current = false;
      }
    },
    [],
  );

  /** 顶部网关状态:重路径(getStatus 要算部署/健康/冷却),仍按 5s 轮询。 */
  const loadStatus = React.useCallback(async () => {
    try {
      const next = await rendererApi.getStatus();
      setStatus(next);
      // 每次快照都重置基线,避免本地秒表与后端时钟长期漂移。
      if (typeof next.uptime_s === "number" && Number.isFinite(next.uptime_s) && next.uptime_s >= 0) {
        uptimeBaseRef.current = { atMs: Date.now(), valueS: next.uptime_s };
      } else {
        uptimeBaseRef.current = null;
      }
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    }
  }, []);

  /** 运行中 + 实时日志:轻路径(getRuntime 读账本/最近请求),1s 轮询。 */
  const loadRuntime = React.useCallback(async () => {
    try {
      setInflight(await rendererApi.getRuntime());
    } catch {
      setInflight(null);
    }
  }, []);

  /** 手动动作后要两路一起重拉;同一路已有在途请求就跳过,避免并发打后端。 */
  const load = React.useCallback(async () => {
    const statusTask = pollOne(statusInFlight, loadStatus);
    const runtimeTask = pollOne(runtimeInFlight, loadRuntime);
    await Promise.all([statusTask, runtimeTask]);
  }, [pollOne, loadStatus, loadRuntime]);

  const poll = React.useCallback(
    (which: "status" | "runtime") => {
      if (which === "status") void pollOne(statusInFlight, loadStatus);
      else void pollOne(runtimeInFlight, loadRuntime);
    },
    [pollOne, loadStatus, loadRuntime],
  );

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
    void loadRecentLimit();
    //: 2026-12-19 用户定案「运行中卡片 + 实时日志每秒刷新」——只把轻路径
    //  提到 1s;重路径 getStatus 不动,仍是 5s。两路独立 timer + 独立防重入,
    //  所以某次慢响应不会让同路的下一拍叠加,也不会拖慢另一路。
    poll("status");
    poll("runtime");
    const statusTimer = window.setInterval(() => poll("status"), STATUS_REFRESH_MS);
    const runtimeTimer = window.setInterval(() => poll("runtime"), RUNTIME_REFRESH_MS);
    // 仅推进本地秒表:运行时长显示每秒前进,status 仍按 5s 拉。
    const clockTimer = window.setInterval(() => setNowMs(Date.now()), RUNTIME_REFRESH_MS);
    return () => {
      window.clearInterval(statusTimer);
      window.clearInterval(runtimeTimer);
      window.clearInterval(clockTimer);
    };
  }, [loadRecentLimit, poll]);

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

  /** 实时日志原始行(后端「最近结束」顺序)。 */
  const recentRows = React.useMemo<RecentRequest[]>(() => inflight?.recent ?? [], [inflight]);

  /**
   * 按**会话**分组(2026-12-11 用户定案「按会话分组折叠,bill 的压缩单独一组」)。
   *
   * ⚠️ 在途请求**不参与分组**(用户同日追加「在途请求不合进分组,摊开显示」)——
   * 它们固定平铺在表格顶部;分组只作用于已结束的行。
   *
   * 折叠态 = `EXPANDED_GROUPS_KEY` 里的集合(存**展开**的组 id,默认空 = 全折叠)。
   */
  const [expanded, setExpanded] = React.useState<Set<string>>(() =>
    parseExpandedGroups(typeof localStorage === "undefined" ? null : localStorage.getItem(EXPANDED_GROUPS_KEY)),
  );
  const toggleGroup = React.useCallback((id: string) => {
    setExpanded((prev) => {
      const next = new Set(prev);
      if (next.has(id)) next.delete(id);
      else next.add(id);
      try {
        localStorage.setItem(EXPANDED_GROUPS_KEY, JSON.stringify([...next]));
      } catch {
        /* 隐私模式下写不了,折叠态退化成仅本次会话有效 */
      }
      return next;
    });
  }, []);

  const recentGroups = React.useMemo(
    () => sortRecentGroups(groupRecentRequests(recentRows, "session")),
    [recentRows],
  );

  /** 单条请求行:8 列 <td>,列宽由 table-layout:fixed 的 colgroup 统一决定。 */
  const renderRecentRow = (r: RecentRequest): React.JSX.Element => {
    const repeats = repeatCountOf(r);
    return (
      <tr key={`req:${r.seq}:${r.endpoint_id}`} className={`ov-logDetail${!r.ok ? " fail" : ""}`}>
        <td className="ov-num ov-dim" title="结束时间">
          {fmtFinishedClock(r.finished_s_ago)}
        </td>
        <td className={`ov-mono ov-logLm${!r.logical_model ? " direct" : ""}`} title={r.logical_model || DIRECT_LABEL}>
          {r.logical_model || DIRECT_LABEL}
        </td>
        <td><RealModelCell id={r.real_model_id} /></td>
        <td className="ov-logStatus">
          {/* 用户 2026-12-11 定案:表格里**不显示**错误文本,只留状态码徽标。
              徽标本身就是复制按钮(点击复制完整报错),完整错误串只在 title 里悬浮可见。
              这样状态列宽度恒等于 colgroup 决定的 18%,任何长错误都撑不宽表格。 */}
          {!r.ok && r.error ? (
            <button
              type="button"
              className="ov-badge bad ov-copyBtn"
              title={`${r.error}\n\n(点击复制完整错误)`}
              onClick={() => copyError(`${r.seq}:${r.endpoint_id}`, r.error ?? "")}
            >
              {copiedKey === `${r.seq}:${r.endpoint_id}`
                ? "已复制"
                : copiedKey === `${r.seq}:${r.endpoint_id}:fail`
                  ? "复制失败"
                  : r.status || "失败"}
            </button>
          ) : (
            <span className={`ov-badge${r.ok ? " ok" : " bad"}`} title={r.error ?? undefined}>
              {r.ok ? r.status || "OK" : r.status || "失败"}
            </span>
          )}
          {repeats > 1 ? (
            <span
              className="ov-repeatBadge"
              title={`连续 ${repeats} 次相同错误，已合并为一行`}
            >
              ×{repeats}
            </span>
          ) : null}
        </td>
        <td className="ov-num" title="TTFT 首字延迟（首块口径）">{fmtMs(r.ttft_ms)}</td>
        <td className="ov-num" title="耗时(端到端)">{fmtMs(r.latency_ms)}</td>
        <td className="ov-num ov-dim" title="生成阶段输出速率 tok/s">{fmtTps(r.tps)}</td>
        <td
          className="ov-num ov-dim"
          title={`输入 ${fmtCount(r.prompt_tokens)} / 输出 ${fmtCount(r.completion_tokens)} / 缓存命中 ${fmtCount(r.cached_tokens)}（命中率 ${fmtRate(r.prompt_tokens, r.cached_tokens)}）`}
        >
          {fmtCount(r.prompt_tokens)} / {fmtCount(r.completion_tokens)} /{" "}
          {fmtRate(r.prompt_tokens, r.cached_tokens)}
        </td>
      </tr>
    );
  };


  /** 一键复制错误原文:表格只显示短截断,完整内容靠这个按钮(用户 2026-12-11)。 */
  const copyError = React.useCallback((key: string, text: string) => {
    void copyText(text).then((ok) => {
      setCopiedKey(ok ? key : `${key}:fail`);
      window.setTimeout(() => {
        setCopiedKey((cur) => (cur === key || cur === `${key}:fail` ? "" : cur));
      }, ok ? 1200 : 1800);
    });
  }, []);

  const inflightRowList = inflightRows(inflight?.leases);

  /** 网关健康摘要:就绪 / 运行秒数 / 健康与冷却模型数。 */
  const uptimeBase = uptimeBaseRef.current;
  const uptimeS = uptimeFromSnapshot(
    status?.uptime_s,
    uptimeBase ? nowMs - uptimeBase.atMs : 0,
  );
  const summary = status
    ? {
        ready: status.ready,
        reason: status.reason,
        uptime_s: uptimeS,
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

      {/* TTFT 分级开关(原总览页「跳过响应较慢的模型」)已随 fast-due-first 策略
          于 2026-12-12 整体移除。 */}

      {inflight && inflight.in_flight_total > 0 ? (
        <>{/* ── 运行中:每个在途租约一条(1s 刷新) ── */}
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
                      {/* 逐条渲染每个在途租约（用户 2026-12-19 定案「面板必须反映真实
                          请求情况，2 条在途就显示 2 条」）：一行 = 一条 lease，不再按真实
                          模型折叠；同模型多条就多行，来源与耗时各行独立。 */}
                      {inflightRows(lm.leases).map((l) => (
                        <li key={l.key}>
                          <span className="ov-mono">→ <RealModelCell id={l.realModel} /></span>
                          {/* 会话来源（2026-12-13 用户定案「运行中的请求也标注来源」）：
                              leaseOriginLabel：title 优先 / shortSessionId 兜底，
                              读不到来源（直连/探针）时整行不渲染。 */}
                          {l.origin ? (
                            <span className="ov-inflightOrigin" title={`来源会话：${l.origin}`}>
                              {l.origin}
                            </span>
                          ) : null}
                          <span className="ov-inflightRmN ov-mono" title="已耗时（秒）">
                            {l.time}
                          </span>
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
        <>{/* ── 实时日志(已结束的请求,固定条数可配置,1s 刷新) ── */}
          <div className="ov-recentBlock">
            {/* 条数上限放回标题行(用户 2026-12-11:回退到重做之前的样式 ——
                之前被塞进独立控制区行,现在与「实时日志 N 条」同一行右对齐)。 */}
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

            {/* 真正的 <table>:用户 2026-12-11「依旧是不对齐」—— 之前每行各自是一个
                CSS Grid,fr 列在行内独立计算,内容一变列边界就错开。table-layout:fixed
                由整张表算一次列宽,所有行共用,才可能真正对齐。 */}
            <div className="ov-logTable">
              <table className="ov-logTbl">
                <colgroup>
                  <col className="c-time" />
                  <col className="c-lm" />
                  <col className="c-real" />
                  <col className="c-status" />
                  <col className="c-ttft" />
                  <col className="c-lat" />
                  <col className="c-tps" />
                  <col className="c-tokens" />
                </colgroup>
                <thead>
                  <tr className="ov-logHead">
                    <th>时间</th>
                    <th>逻辑模型</th>
                    <th>供应商/真实模型</th>
                    <th>状态</th>
                    <th title="TTFT 首字延迟（首块口径；在途 = 首字节后显示）">TTFT</th>
                    <th title="耗时(端到端；在途 = 已耗时)">耗时</th>
                    <th title="输出速率(生成阶段 tok/s)">TPS</th>
                    <th title="输入 / 输出 / 缓存命中率（缓存命中 token ÷ 输入 token）">token</th>
                  </tr>
                </thead>
                <tbody>
                  {/* 在途区:固定顶部。2026-12-23 用户定案：TTFT 首字节到达即显示、
                      耗时显示实时已耗时（随 1s 轮询增长）；TPS/token 后端没有仍 —。 */}
                  {inflightRowList.map((l) => (
                    <tr key={l.key} className="ov-logLive">
                      <td className="ov-num ov-dim" title="开始时间">{fmtFinishedClock(l.elapsedS)}</td>
                      <td className={`ov-mono ov-logLm${l.logicalModel === DIRECT_LABEL ? " direct" : ""}`}>{l.logicalModel}</td>
                      <td><RealModelCell id={l.realModel} /></td>
                      <td><span className="ov-badge live">进行中{l.stream ? " · 流式" : ""}</span></td>
                      <td className={`ov-num${l.ttftMs == null ? " ov-dim" : ""}`}>{fmtMs(l.ttftMs)}</td>
                      <td className="ov-num">{fmtMs(l.elapsedS * 1000)}</td>
                      <td className="ov-dim">—</td>
                      <td className="ov-dim">—</td>
                    </tr>
                  ))}
                  {recentGroups.length === 0 && inflightRowList.length === 0 ? (
                    <tr>
                      <td className="ov-logEmpty" colSpan={8}>暂无请求</td>
                    </tr>
                  ) : null}
                  {/* 已结束的行按**会话**折叠(默认全折叠);在途行不参与分组,固定在顶部。 */}
                  {recentGroups.map((g) => {
                    const open = expanded.has(g.id);
                    const isBill = g.id === "bill";
                    const totalRepeats = repeatTotal(g.rows);
                    return (
                      <React.Fragment key={`grp:${g.id}`}>
                        <tr
                          className={`ov-logGroup${g.hasFail ? " fail" : ""}${isBill ? " bill" : ""}`}
                          onClick={() => toggleGroup(g.id)}
                          title={open ? "点击折叠" : "点击展开"}
                        >
                          <td colSpan={8}>
                            <span className="ov-logGroupCaret">{open ? "▾" : "▸"}</span>
                            <span className="ov-logGroupName">{g.label}</span>
                            <span className="ov-logGroupMeta">
                              {g.rows.length} 条
                              {totalRepeats > g.rows.length ? ` · 共 ${totalRepeats} 次` : ""}
                              {g.failCount > 0 ? ` · 失败 ${g.failCount}` : ""}
                              {` · 最后 ${fmtFinishedClock(g.finishedSago)}`}
                            </span>
                          </td>
                        </tr>
                        {open ? g.rows.map((r) => renderRecentRow(r)) : null}
                      </React.Fragment>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </>
      ) : null}
    </React.Fragment>
  );
}

export { OverviewPage };
