/**
 * 设置面板 —— 可复用组件(2026-11 用户 m02265/m02331 定案:升格为主组件)。
 *
 * SettingsPage.tsx 是本组件的薄包装,App.tsx 的「设置」入口保持不变。
 * `filter` 供外部嵌入式页面只显示某个 tab / 某些设置段(默认全量)。
 *
 * 结构(逐元素对齐 Settings.vue):
 * - 页头 h1.ui-page-title「设置」+ p.ui-page-desc;busy → p.hint「加载中…」,err → p.ui-err;
 * - .ui-layout:仅 .ui-content(2026-10-25 m14922 移除左侧 sticky nav.ui-nav,
 *   所有卡片纵向铺满全宽);
 * - 四卡:外部数据刷新 / 调度规则(可视化四组编辑器 + 原始 JSON 折叠视图)/
 *   重试策略(两小节 + 内联退避曲线 SVG)/ 界面;
 * - 请求日志卡(独立端点,change 即保存)+ 只读信息卡;
 * - 底部 sticky 保存栏(.ui-content 内):「N 项未保存」/「没有未保存的改动」+ 放弃改动 + 保存设置。
 *
 * 数据契约(以 As One 契约实际字段为准,不编造):
 * - getSettings():sections 内层键是完整点号键(如 "ui.recent_limit");specs 为扁平数组,
 *   specOf 按完整键名匹配,section 由键名前缀推导(字段表见 src/main/assembly.ts SETTING_FIELDS)。
 * - 契约缺 real.wait_budget_s:「重试次数与冷却」组按现有规格渲染(pick 同款过滤),不留空位提示。
 * - RequestLogStatus.content_modes 为 {value,label}:option 显示中文 label(不再摆机器值)。
 * - 请求日志卡无「开关」(2026-10-27 用户 m17413:移除开关,档位即全部控制 —— off=不写明细,仅统计聚合)。
 * - master_key 未设置 → 空态文案「未设置 ONE_API_KEY:当前无鉴权(所有请求放行)」。
 * - saveSettings → msg = r.message || "已保存";changedPayload 逐键 JSON.stringify diff。
 * - As One 的 setRequestLog 诚实返回 {ok:false}(未实现落盘):照既有交互渲染,
 *   r.message 经 logMsg 展示,不隐藏失败。
 */
import React from "react";
import { rendererApi } from "../api";
import {
  CooldownRuleRow,
  RULES_PRIORITY_KEYS,
  RuleRow,
  freshGroups,
  parseProfiles,
  parseRules,
  ruleCard,
  rulesProblem,
  serializeCooldowns,
  serializeGroups,
  serializeProfiles,
  serializeRulesByKey,
} from "./settings-rules";
import type { CooldownRule, RuleGroups, TierRule, WindowProfileRow } from "./settings-rules";
import { moveItemTo, insertIndexAt, outsideRect } from "../components/logical-model-dnd.js";
import { PopoverField } from "../components/PopoverField.js";
import { PickerButton, SettingsSelect, SuggestionInput } from "../components/SettingsSelect.js";
import {
  BotFileLibraryCard,
  SessionCreateButton,
} from "../components/BotBindingTools.js";
import type {
  BotBindingsRead,
  BotBindingView,
  BotFileEntry,
  BotFileKind,
  BotSettingsRead,
  BotTargetList,
  DeploymentItem,
  LogicalModelGroup,
  RequestLogContentMode,
  RequestLogStatus,
  SettingSpec,
  SettingsRead,
} from "../api";

/** 设置面板过滤参数:外部可指定只显示某 tab / 某些段(默认全量)。 */
export interface SettingsPanelProps {
  filter?: {
    tab?: "scheduler" | "policy" | "misc" | "bot";
    sections?: string[];
  };
}

/* ── 常量(与既有设定逐字对齐) ─────────────────────── */

const SECTION_TITLES: Record<string, { title: string }> = {
  // ⚠️ 这些 key 必须与后端 sections 的段名一字不差。
  gateway: {
    title: "网关",
  },
  external_refresh: {
    title: "外部数据刷新",
  },
  // 「调度规则」不再是总卡:五档 + 冷却各自拆成平级面板(见 TIER_PANELS)。
  retry: {
    title: "重试策略",
  },
  ui: {
    title: "界面",
  },
  // 出站图片压缩（用户 2026-12-01 定案，src/image-compress.ts）：三项在
  // panel/constants.ts 已登记，但页面此前完全没有渲染入口（段联合类型缺 image）。
  image: {
    title: "图片压缩",
  },
};

/**
 * 调度规则面板清单 —— 每档一张与「外部数据刷新」同级的独立卡片。
 *
 * 2026-11-03 用户定案:移除「调度规则」总卡框,P1~P4 / 禁用 / 冷却全部拆开。
 * 2026-11-03 用户定案(二):标题口径统一 —— P1~P4 的副标题一律「调度优先级」,
 * 2026-11-07 删除各档行为说明文字:档位差异只由徽标(P1/P2/P3/P4)承载,
 * 不再有说明文字;「禁用」只留徽标、副标题留空。
 */
const TIER_PANELS = [
  { badge: "P1", key: "free", title: "调度优先级" },
  { badge: "P2", key: "expiry", title: "调度优先级" },
  { badge: "P3", key: "consume", title: "调度优先级" },
  { badge: "P4", key: "degrade", title: "调度优先级" },
  { badge: "禁用", key: "disabled", title: "" },
] as const;

/**
 * 设置页顶层分段(2026-11-18 重设计):一次只显示一个任务域,不恢复左侧固定导航。
 * 卡片内部一律「标签左 / 控件右」的紧凑行(settings-row),无说明段落。
 */
/**
 * 二级导航(2026-11 用户定案):原先「集成 / 界面 / 系统」三组各只有一两个
 * 零散设置项,单独成 tab 太空。**合并成一个「其他」**。
 */
const SETTINGS_TABS = [
  { key: "scheduler", label: "调度" },
  { key: "policy", label: "策略" },
  { key: "misc", label: "其他" },
  { key: "bot", label: "Bot" },
] as const;
type SettingsTab = (typeof SETTINGS_TABS)[number]["key"];

/** 设置卡的任务导语（2026-11-30「重新设计交互与页面显示」）：每屏先说明这一卡影响什么，
 *  再把字段分组；不再让用户只看技术键名猜操作后果。 */
const SETTINGS_CARD_INTRO: Record<string, string> = {
  gateway: "控制网关监听与访问方式；修改后保存设置。",
  external_refresh: "控制外部数据多久刷新一次，避免请求过于频繁。",
  retry: "决定请求失败后的重试力度与退避节奏；下方曲线随草稿实时变化。",
  ui: "调整列表与历史记录的显示容量。",
  image: "出站图片超限时先压缩再发送；预算保持字节单位，6 MiB ≈ 6291456 字节。",
};


/* ── 退避曲线(与 backoffChart computed 对齐,草稿值实时重算) ── */

interface BackoffChart {
  W: number;
  H: number;
  padL: number;
  padR: number;
  padT: number;
  padB: number;
  N: number;
  seq: number[];
  jit: number;
  bandW: number;
  dashX: number;
  x: (i: number) => number;
  y: (v: number) => number;
  seqText: string;
  budgetKText: string;
  budgetMText: string;
  yTop: number;
  yTicks: { v: number; y: number }[];
  fmtAxis: (v: number) => string;
}

function niceCeil(v: number): number {
  if (!(v > 0)) return 1;
  const mag = Math.pow(10, Math.floor(Math.log10(v)));
  const norm = v / mag;
  const step = norm <= 1 ? 1 : norm <= 2 ? 2 : norm <= 2.5 ? 2.5 : norm <= 5 ? 5 : 10;
  return step * mag;
}

function backoffChart(draft: Record<string, Record<string, string>>): BackoffChart {
  const retry = draft.retry ?? {};
  const read = (key: string, fb: number): number => {
    const v = retry[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    const n = typeof v === "string" ? Number(v) : NaN;
    return Number.isFinite(n) ? n : fb;
  };
  const base = Math.max(0.001, read("retry.base_backoff_s", 1.0));
  const cap = Math.max(base, read("retry.max_backoff_s", 15.0));
  const jit = Math.min(1, Math.max(0, read("retry.jitter_ratio", 0.2)));
  const realMax = Math.trunc(read("retry.real_max", 10));
  const logicalMax = Math.max(1, Math.trunc(read("retry.logical_max", 1)));
  const unlimited = realMax <= 0;
  // 确定性序列:n = 1..min(real_max, 12);real_max<=0(不限制)按 12 档显示。
  const N = unlimited ? 12 : Math.min(Math.max(realMax, 1), 12);
  const raw = (n: number): number => Math.min(cap, base * Math.pow(2, n - 1));
  const seq: number[] = [];
  for (let n = 1; n <= N; n++) seq.push(raw(n));
  const maxV = Math.max(...seq, 0.001);
  const sumUpTo = (k: number): number => {
    let s = 0;
    for (let n = 1; n <= k; n++) s += raw(n);
    return s;
  };
  const W = 560;
  const H = 150;
  const padL = 46;
  const padR = 10;
  const padT = 16;
  const padB = 24;
  const x = (i: number): number =>
    padL + (N === 1 ? (W - padL - padR) / 2 : (i * (W - padL - padR)) / (N - 1));
  const yTop = niceCeil(maxV);
  const y = (v: number): number => padT + (H - padT - padB) * (1 - v / yTop);
  // 刻度文案带单位「s」——纵轴是秒,不写单位就得靠读者猜;尾随零去掉。
  const fmtAxis = (v: number): string => {
    if (v === 0) return "0s";
    if (v >= 10) return `${Math.round(v)}s`;
    return `${v.toFixed(2).replace(/\.?0+$/, "")}s`;
  };
  const yTicks = [0, yTop / 2, yTop].map((v) => ({ v, y: y(v) }));
  const bandW = Math.max(6, Math.min(18, ((W - padL - padR) / N) * 0.7));
  const dashX = x(Math.min(Math.max(logicalMax, 1), N) - 1);
  const truncated = unlimited || realMax > 12;
  const fmt1 = (n: number): string => {
    if (!Number.isFinite(n)) return "0";
    if (Math.abs(n) >= 10000) return n.toLocaleString("en-US", { maximumFractionDigits: 1 });
    return n.toFixed(1);
  };
  const seqText = `序列：${seq.map((v) => `${fmt1(v)}s`).join(" → ")}${truncated ? " …" : ""}（共 ${N} 档${truncated ? "，显示前 12 档" : ""}）`;
  const sumK = sumUpTo(logicalMax);
  const budgetKText = `预算（逻辑模型成员，${logicalMax} 档）：累计 ${fmt1(sumK * (1 - jit))}s~${fmt1(sumK)}s（含抖动区间）`;
  let budgetMText: string;
  if (unlimited) {
    const s = sumUpTo(12);
    budgetMText = `预算（直连，档数不限制）：按前 12 档估算累计 ${fmt1(s * (1 - jit))}s~${fmt1(s)}s（含抖动区间）`;
  } else {
    const s = sumUpTo(realMax);
    budgetMText = `预算（直连，${realMax} 档）：累计 ${fmt1(s * (1 - jit))}s~${fmt1(s)}s（含抖动区间）`;
  }
  return {
    W, H, padL, padR, padT, padB, N, seq, jit, bandW, dashX, x, y,
    seqText, budgetKText, budgetMText, yTop, yTicks, fmtAxis,
  };
}

/* ── 组件 ──────────────────────────────────────────────────── */

function cloneSections(s: Record<string, Record<string, string>>): Record<string, Record<string, string>> {
  const out: Record<string, Record<string, string>> = {};
  for (const k of Object.keys(s)) out[k] = { ...s[k] };
  return out;
}

function errText(e: unknown): string {
  return e instanceof Error ? e.message : String(e);
}

const WEEKDAY_LABELS = ["一", "二", "三", "四", "五", "六", "日"];

/** 一条时段子规则的摘要:`工作日 09:00-12:00、14:00-18:00`。 */
function segSummary(seg: { weekdays: number[]; times: Array<{ start: string; end: string }> }): string {
  const days =
    seg.weekdays.length === 0
      ? "每天"
      : seg.weekdays.length === 5 && [1, 2, 3, 4, 5].every((d) => seg.weekdays.includes(d))
        ? "工作日"
        : seg.weekdays.length === 2 && seg.weekdays.includes(6) && seg.weekdays.includes(7)
          ? "周末"
          : seg.weekdays.map((d) => WEEKDAY_LABELS[d - 1]).join("、");
  const times =
    seg.times.length === 0 ? "全天" : seg.times.map((t) => `${t.start}-${t.end}`).join("、");
  return `${days} ${times}`;
}

/**
 * 一条命名时段卡 —— **常展开**，内部可有**多条子规则**。
 *
 * 用户 2026-11 要求「不需要拆分」：梁文谷 = 工作日非高峰 + 周末全天，必须是一条
 * 时段里的两段子规则，而不是两个独立时段。所以这里每张卡渲染
 * 「名称 + 若干子规则（各自的星期方块 + 时间段）」，＋/× 增删子规则。
 */
function ProfileCard(props: {
  profile: WindowProfileRow;
  onPatch: (patch: Partial<WindowProfileRow>) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const p = props.profile;
  const setSegs = (segs: WindowProfileRow["segments"]): void => props.onPatch({ segments: segs });
  const patchSeg = (i: number, patch: Partial<WindowProfileRow["segments"][number]>): void =>
    setSegs(p.segments.map((s, at) => (at === i ? { ...s, ...patch } : s)));
  const toggleDay = (i: number, d: number): void => {
    const cur = p.segments[i].weekdays;
    patchSeg(i, { weekdays: cur.includes(d) ? cur.filter((x) => x !== d) : [...cur, d].sort() });
  };
  const patchTime = (i: number, ti: number, patch: Partial<{ start: string; end: string }>): void =>
    patchSeg(i, { times: p.segments[i].times.map((t, at) => (at === ti ? { ...t, ...patch } : t)) });

  return (
    <li className="profileRow">
      <div className="profileTop">
        <input
          className="input profileName"
          value={p.name}
          aria-label="时段名称"
          title="时段名称(规则下拉里显示这个名字)"
          onChange={(ev) => props.onPatch({ name: ev.target.value })}
        />
        <button type="button" className="rowBtn danger profileDel" onClick={props.onRemove}>
          删除
        </button>
      </div>

      {p.segments.map((seg, i) => (
        <div className="profileSeg" key={i}>
          <div className="profileSegDays">
            <div className="rr-day-set" role="group" aria-label="生效星期">
              {WEEKDAY_LABELS.map((label, di) => {
                const d = di + 1;
                const on = seg.weekdays.includes(d);
                return (
                  <button
                    type="button"
                    key={d}
                    className={"rr-day" + (on ? " on" : "")}
                    aria-pressed={on}
                    aria-label={`周${label}`}
                    onClick={() => toggleDay(i, d)}
                  >
                    {label}
                  </button>
                );
              })}
            </div>
            {seg.weekdays.length === 0 ? <span className="profileNote">每天</span> : null}
          </div>
          <div className="profileSegTimes">
            {seg.times.map((t, ti) => (
              <span className="profileTime" key={ti}>
                <input
                  type="time"
                  className="input"
                  value={t.start}
                  aria-label="开始时间"
                  onChange={(ev) => patchTime(i, ti, { start: ev.target.value })}
                />
                <span className="profileNote">–</span>
                <input
                  type="time"
                  className="input"
                  value={t.end}
                  aria-label="结束时间"
                  onChange={(ev) => patchTime(i, ti, { end: ev.target.value })}
                />
                <button
                  type="button"
                  className="rowBtn danger"
                  aria-label="删除该时间段"
                  onClick={() => patchSeg(i, { times: seg.times.filter((_, at) => at !== ti) })}
                >
                  ×
                </button>
              </span>
            ))}
            <button
              type="button"
              className="rowBtn"
              onClick={() => patchSeg(i, { times: [...seg.times, { start: "09:00", end: "18:00" }] })}
            >
              ＋ 时间段
            </button>
          </div>
        </div>
      ))}

      <div className="profileActions">
        <button
          type="button"
          className="rowBtn"
          onClick={() => setSegs([...p.segments, { weekdays: [], times: [] }])}
        >
          ＋ 添加子规则
        </button>
        {p.segments.length > 1 ? (
          <button
            type="button"
            className="rowBtn danger"
            onClick={() => setSegs(p.segments.slice(0, -1))}
          >
            删除最后一段
          </button>
        ) : null}
      </div>
    </li>
  );
}

/** seconds → 人读文案（与后端 formatInterval 的口径一致）。 */
function formatScheduleEvery(seconds: number): string {
  if (seconds % 86400 === 0) return `${seconds / 86400}d`;
  if (seconds % 3600 === 0) return `${seconds / 3600}h`;
  if (seconds % 60 === 0) return `${seconds / 60}m`;
  return `${seconds}s`;
}

/** 工作区路径 → 短名（末段；Windows 反斜杠与正斜杠都吃）。 */
function shortWorkspace(cwd: string): string {
  const seg = cwd.split(/[\\/]/).filter(Boolean).pop();
  return seg && seg.trim() !== "" ? seg : cwd;
}

/** 与 loadBot 同款的容错解析：只保留 private/group 目标，供保存时比较。 */
function parseNotifyTargetDraft(raw: string): Array<{ kind: "private" | "group"; id: string; remark: string }> | null {
  try {
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return null;
    return parsed.flatMap((item): Array<{ kind: "private" | "group"; id: string; remark: string }> => {
      if (item === null || typeof item !== "object") return [];
      const row = item as Record<string, unknown>;
      const kind = row.kind === "group" ? "group" : row.kind === "private" ? "private" : null;
      if (kind === null) return [];
      return [{ kind, id: String(row.id ?? "").trim(), remark: String(row.remark ?? "") }];
    });
  } catch {
    return null;
  }
}

/** SL 列表短缓存：同一页多个绑定/通知目标共用一次读取，避免打开 Bot 页时并发刷 SL。 */
let botTargetsCache: { at: number; value: BotTargetList } | null = null;
let botTargetsInflight: Promise<BotTargetList> | null = null;
async function readBotTargets(force = false): Promise<BotTargetList> {
  if (!force && botTargetsCache && Date.now() - botTargetsCache.at < 5000) return botTargetsCache.value;
  if (botTargetsInflight) return botTargetsInflight;
  botTargetsInflight = rendererApi.listBotTargets()
    .then((value) => {
      botTargetsCache = { at: Date.now(), value };
      return value;
    })
    .finally(() => {
      botTargetsInflight = null;
    });
  return botTargetsInflight;
}

interface TargetChoice {
  kind: "private" | "group";
  id: string;
  name: string;
  remark: string;
  originalName: string;
}

/** 目标显示统一「备注优先 → 原名称 → ID」（用户 2026-11-30 定案）。
 *  选中项无需保留 remark 做持久化：QQ 列表加载后从 id 实时解析显示。 */
function targetLabel(choice: Pick<TargetChoice, "name" | "remark" | "originalName" | "id">): string {
  return choice.remark.trim() || choice.name.trim() || choice.originalName.trim() || choice.id;
}

function targetChoices(targets: BotTargetList | null): TargetChoice[] {
  if (targets === null) return [];
  return [
    ...targets.friends.map((item): TargetChoice => ({
      kind: "private",
      id: item.id,
      name: item.name,
      remark: item.remark,
      originalName: item.nickname,
    })),
    ...targets.groups.map((item): TargetChoice => ({
      kind: "group",
      id: item.id,
      name: item.name,
      remark: item.remark,
      originalName: item.groupName,
    })),
  ];
}

function findTargetChoice(targets: BotTargetList | null, kind: "private" | "group", id: string): TargetChoice | undefined {
  const source: TargetChoice[] = targets === null ? [] : targetChoices(targets);
  return source.find((item) => item.kind === kind && item.id === id);
}

/** 组合目标选择器（用户 2026-11-30 优化）：好友与群聊合并搜索/浏览，不再靠 Route 切换过滤。
 *  选中项同步 route/kind；备注显示在目标字段，原名称只在弹层辅助行出现；手填回退保留。 */
function TargetPicker(props: {
  value: string;
  initialKind: "private" | "group";
  onChange: (target: { kind: "private" | "group"; id: string; remark?: string }) => void;
  busy: boolean;
}): React.JSX.Element {
  const [targets, setTargets] = React.useState<BotTargetList | null>(null);
  const [loading, setLoading] = React.useState(false);
  const [open, setOpen] = React.useState(false);
  const [query, setQuery] = React.useState("");
  const [kind, setKind] = React.useState<"private" | "group">(props.initialKind);
  const [loadError, setLoadError] = React.useState("");
  const [activeIndex, setActiveIndex] = React.useState(0);
  const requestId = React.useRef(0);
  const anchorRef = React.useRef<HTMLInputElement>(null);
  const anchorContainerRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const searchFocusRef = React.useRef(false);
  const popoverId = React.useId();
  const optionsId = `${popoverId}-options`;
  const close = React.useCallback((): void => {
    searchFocusRef.current = false;
    setOpen(false);
  }, []);

  React.useEffect(() => setKind(props.initialKind), [props.initialKind]);

  const load = React.useCallback(async (force = false): Promise<void> => {
    const id = ++requestId.current;
    setLoading(true);
    setLoadError("");
    try {
      const value = await readBotTargets(force);
      if (id === requestId.current) setTargets(value);
    } catch (e) {
      if (id === requestId.current) {
        setLoadError(errText(e));
        setTargets(null);
      }
    } finally {
      if (id === requestId.current) setLoading(false);
    }
  }, []);

  React.useEffect(() => {
    void load();
  }, [load]);

  const items = React.useMemo(() => {
    const source = targetChoices(targets);
    const q = query.trim().toLowerCase();
    if (q === "") return source;
    return source.filter((item) =>
      [item.id, item.name, item.remark, item.originalName, item.kind === "private" ? "好友" : "群聊"]
        .some((text) => String(text).toLowerCase().includes(q)),
    );
  }, [query, targets]);

  React.useEffect(() => setActiveIndex(0), [query]);
  React.useLayoutEffect(() => {
    if (open && searchFocusRef.current) {
      const timer = window.setTimeout(() => searchRef.current?.focus(), 0);
      return () => window.clearTimeout(timer);
    }
    if (!open) setQuery("");
  }, [open]);

  const selected = findTargetChoice(targets, kind, props.value);
  const display = selected === undefined ? props.value : targetLabel(selected);
  const choose = (item: TargetChoice): void => {
    setKind(item.kind);
    props.onChange({ kind: item.kind, id: item.id, remark: targetLabel(item) });
    setQuery("");
    close();
    anchorRef.current?.focus();
  };

  return (
    <div className="binding-field target-field">
      <span>目标 / Target</span>
      <div ref={anchorContainerRef} className="picker-input-shell">
        <input
          ref={anchorRef}
          className="input"
          role="combobox"
          aria-label="目标 / Target"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? optionsId : undefined}
          aria-activedescendant={open && activeIndex >= 0 ? `${optionsId}-option-${activeIndex}` : undefined}
          aria-autocomplete="list"
          placeholder="搜索 QQ 备注 / 好友 / 群聊，或输入 ID"
          value={display}
          disabled={props.busy}
          title={selected === undefined ? props.value : `${targetLabel(selected)} · ${selected.kind === "private" ? "好友" : "群聊"} · ${selected.id}`}
          onFocus={() => {
            // Escape/选择后会程序化把焦点还给输入框；本次渲染 open 仍为 true，不能因此重开。
            if (open) return;
            searchFocusRef.current = true;
            setOpen(true);
          }}
          onBlur={() => {
            // 仅把可视的 QQ 备注还原成 ID；没有列表命中时才保留用户手填。
            if (selected !== undefined && display.trim() !== props.value) props.onChange({ kind, id: selected.id, remark: display });
          }}
          onChange={(event) => {
            const raw = event.target.value;
            if (selected !== undefined && raw === display) {
              props.onChange({ kind, id: props.value, remark: display });
              return;
            }
            props.onChange({ kind, id: raw });
          }}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              if (items.length > 0) {
                searchFocusRef.current = false;
                setActiveIndex(event.key === "ArrowDown" ? 0 : items.length - 1);
              }
            } else if (event.key === "Enter" && open && items[activeIndex] !== undefined) {
              event.preventDefault();
              choose(items[activeIndex]);
            } else if (event.key === "Escape" && open) {
              event.preventDefault();
              close();
            }
          }}
        />
        <PickerButton
          open={open}
          loading={loading}
          disabled={props.busy}
          onClick={() => {
            if (open) {
              close();
              return;
            }
            searchFocusRef.current = false;
            setOpen(true);
            void load(true);
          }}
        />
      </div>
      <PopoverField open={open} anchorRef={anchorRef} anchorContainerRef={anchorContainerRef} labelId={optionsId} ariaLabel="QQ 好友与群聊目标" onClose={close} className="settings-picker-popover" minWidth={340} maxHeight={360} presentation>
        <div className="target-popover-search">
          <input
            ref={searchRef}
            className="input"
            role="combobox"
            aria-label="搜索 QQ 备注、名称或 ID"
            aria-haspopup="listbox"
            aria-expanded="true"
            aria-controls={optionsId}
            aria-activedescendant={items[activeIndex] === undefined ? undefined : `${optionsId}-option-${activeIndex}`}
            aria-autocomplete="list"
            placeholder="搜索备注 / 好友 / 群聊 / ID"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (items.length === 0) return;
                const next = event.key === "ArrowDown"
                  ? (activeIndex + 1) % items.length
                  : activeIndex <= 0 ? items.length - 1 : activeIndex - 1;
                setActiveIndex(next);
                searchRef.current?.focus();
              } else if (event.key === "Enter" && items[activeIndex] !== undefined) {
                event.preventDefault();
                choose(items[activeIndex]);
              }
            }}
          />
          <span className="target-popover-count">{items.length} 个目标</span>
        </div>
        {loading && targets === null ? <div className="picker-status"><span className="settings-picker-spinner" aria-hidden="true" />正在读取 QQ 列表…</div> : null}
        {loadError ? <div className="picker-status is-error">SL 列表读取失败：{loadError}；可继续手填 ID。</div> : null}
        {!loadError && !targets?.connected ? <div className="picker-status">SL 未连接{targets?.error ? `：${targets.error}` : ""}；可继续手填 ID。</div> : null}
        {!loading && !loadError && targets?.connected && items.length === 0 ? <div className="picker-status">{query ? "没有匹配的好友或群聊" : "QQ 列表为空"}（仍可手填 ID）</div> : null}
        <div id={optionsId} className="settings-picker-options" role="listbox" aria-label="QQ 好友与群聊目标">
          {items.map((item, index) => (
            <div
              key={`${item.kind}:${item.id}`}
              id={`${popoverId}-options-option-${index}`}
              role="option"
              aria-selected={item.kind === kind && item.id === props.value}
              tabIndex={-1}
              className={`settings-select-option settings-target-option${index === activeIndex ? " is-active" : ""}${item.kind === kind && item.id === props.value ? " is-selected" : ""}`}
              onPointerMove={() => setActiveIndex(index)}
              onClick={() => choose(item)}
            >
              <span className={`target-kind-icon${item.kind === "group" ? " is-group" : ""}`} aria-hidden="true">
                {item.kind === "private" ? "友" : "群"}
              </span>
              <span className="settings-select-option-main">
                <span className="settings-select-option-label">{targetLabel(item)}</span>
                <span className="settings-select-option-desc">
                  {item.kind === "private" ? "好友" : "群聊"} · {item.id}
                  {item.originalName && item.originalName !== targetLabel(item) ? ` · ${item.originalName}` : ""}
                </span>
              </span>
              {item.kind === kind && item.id === props.value ? (
                <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
              ) : null}
            </div>
          ))}
        </div>
        <div className="picker-status target-popover-help">↑↓ 选择 · Enter 确认 · Esc 关闭；SL 不可用时可直接输入 ID</div>
      </PopoverField>
    </div>
  );
}

interface SessionPickerResult {
  id: string;
  title: string;
  workspace: string;
}

function sessionWorkspaceLabel(workspace: string): string {
  const normalized = workspace.replace(/\\/g, "/").replace(/\/+$/, "");
  const leaf = normalized.split("/").filter(Boolean).pop() ?? workspace;
  return `${leaf || workspace}  ·  ${workspace}`;
}

/** 会话选择器（用户 2026-11-30 交互重设计）：弹层内按工作区分组，再按标题搜索。
 *  分组只是视图筛选，存储仍只提交完整 session id；空 session 始终表示静默。 */
function SessionPicker(props: {
  value: string;
  onChange: (session: string) => void;
  busy: boolean;
  mode: "chat" | "group-assistant" | "personal-assistant";
  binding: BotBindingView;
  onCreateSession: (result: { sessionId: string; bindSaved: boolean; error?: string }) => Promise<{ ok: boolean; message?: string }>;
}): React.JSX.Element {
  const [results, setResults] = React.useState<SessionPickerResult[]>([]);
  const [open, setOpen] = React.useState(false);
  const [searched, setSearched] = React.useState(false);
  const [loading, setLoading] = React.useState(false);
  const [activeIndex, setActiveIndex] = React.useState(0);
  const [query, setQuery] = React.useState("");
  const [workspaceFilter, setWorkspaceFilter] = React.useState("");
  const [activeWorkspace, setActiveWorkspace] = React.useState("");
  const timer = React.useRef<number | undefined>(undefined);
  const requestId = React.useRef(0);
  const anchorRef = React.useRef<HTMLInputElement>(null);
  const anchorContainerRef = React.useRef<HTMLDivElement>(null);
  const searchRef = React.useRef<HTMLInputElement>(null);
  const searchFocusRef = React.useRef(false);
  const popoverId = React.useId();
  const optionsId = `${popoverId}-options`;
  const close = React.useCallback((): void => {
    searchFocusRef.current = false;
    setOpen(false);
  }, []);

  const search = React.useCallback(async (term: string): Promise<void> => {
    const id = ++requestId.current;
    setLoading(true);
    try {
      const hits = await rendererApi.searchBotSessions(term, 200);
      if (id === requestId.current) setResults(hits);
    } catch {
      if (id === requestId.current) setResults([]);
    } finally {
      if (id === requestId.current) {
        setLoading(false);
        setSearched(true);
      }
    }
  }, []);

  // value 命中搜索结果（全等或前缀）→ 视为已解析；空值不标红。
  const resolved = React.useMemo(() => {
    const value = props.value.trim();
    if (value === "") return null;
    const hits = results.filter((hit) => hit.id === value || hit.id.startsWith(value));
    return hits.length > 0 ? hits : null;
  }, [props.value, results]);

  // 输入仍提交原始值；只有从候选中选择才改为完整 id，保留 m04768 手填语义。
  React.useEffect(() => {
    if (timer.current !== undefined) window.clearTimeout(timer.current);
    if (props.value.trim() === "") {
      setResults([]);
      setSearched(false);
      return;
    }
    timer.current = window.setTimeout(() => void search(props.value), 300);
    return () => {
      if (timer.current !== undefined) window.clearTimeout(timer.current);
    };
  }, [props.value, search]);

  const workspaces = React.useMemo(() => {
    const counts = new Map<string, { workspace: string; count: number }>();
    for (const hit of results) {
      const entry = counts.get(hit.workspace) ?? { workspace: hit.workspace, count: 0 };
      entry.count += 1;
      counts.set(hit.workspace, entry);
    }
    return [...counts.values()].sort((a, b) => a.workspace.localeCompare(b.workspace, "zh-CN"));
  }, [results]);

  React.useEffect(() => {
    if (workspaceFilter !== "" && !workspaces.some((entry) => entry.workspace === workspaceFilter)) setWorkspaceFilter("");
  }, [workspaceFilter, workspaces]);

  const options = React.useMemo(() => {
    const q = query.trim().toLowerCase();
    const scope = workspaceFilter || activeWorkspace;
    const selectedId = props.value.trim();
    // 搜索时保留已选会话，避免用户只搜「反馈」却看不到当前已绑定的其他会话。
    return results.filter((hit) => {
      const matchesWorkspace = scope === "" || hit.workspace === scope;
      const isSelected = selectedId !== "" && (hit.id === selectedId || hit.id.startsWith(selectedId));
      const matchesQuery = q === "" || `${hit.id} ${hit.title} ${hit.workspace}`.toLowerCase().includes(q);
      return matchesWorkspace && (matchesQuery || isSelected);
    });
  }, [activeWorkspace, props.value, query, results, workspaceFilter]);

  React.useEffect(() => setActiveIndex(0), [query, results, workspaceFilter]);
  React.useLayoutEffect(() => {
    if (open) {
      if (searchFocusRef.current) window.setTimeout(() => searchRef.current?.focus(), 0);
      return;
    }
    setQuery("");
  }, [open]);

  const display = resolved ? `${shortWorkspace(resolved[0]!.workspace)} / ${resolved[0]!.title}` : props.value;
  const choose = (hit: SessionPickerResult | null): void => {
    props.onChange(hit?.id ?? "");
    close();
    anchorRef.current?.focus();
  };
  const browse = (): void => {
    if (open) {
      close();
      return;
    }
    searchFocusRef.current = false;
    setOpen(true);
    void search("");
  };
  const optionId = (index: number): string => `${optionsId}-option-${index}`;

  return (
    <div className={`binding-field session-field${resolved === null && searched && props.value.trim() !== "" ? " invalid" : ""}`}>
      <span>会话 / Session</span>
      <SessionCreateButton mode={props.mode} binding={props.binding} busy={props.busy} onCreated={props.onCreateSession} />
      <div ref={anchorContainerRef} className="picker-input-shell">
        <input
          ref={anchorRef}
          className="input"
          role="combobox"
          aria-label="会话 / Session"
          aria-haspopup="listbox"
          aria-expanded={open}
          aria-controls={open ? optionsId : undefined}
          aria-activedescendant={open ? activeIndex === 0 ? `${optionsId}-silent` : optionId(activeIndex) : undefined}
          aria-autocomplete="list"
          placeholder="会话 ID / 前缀 / 标题，或点右侧浏览"
          value={props.value.trim() === "" ? "不选择（静默）" : display}
          disabled={props.busy}
          title={resolved?.[0]?.id ?? props.value}
          onFocus={() => {
            // Escape/选择后会程序化把焦点还给输入框；本次渲染 open 仍为 true，不能因此重开。
            if (open) return;
            searchFocusRef.current = true;
            setOpen(true);
          }}
          onChange={(event) => props.onChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === "ArrowDown" || event.key === "ArrowUp") {
              event.preventDefault();
              setOpen(true);
              if (options.length > 0) {
                searchFocusRef.current = false;
                setActiveIndex(event.key === "ArrowDown" ? 0 : options.length);
              }
            } else if (event.key === "Enter" && open) {
              event.preventDefault();
              if (activeIndex === 0) choose(null);
              else choose(options[activeIndex - 1]);
            } else if (event.key === "Escape" && open) {
              event.preventDefault();
              close();
            }
          }}
        />
        <PickerButton open={open} loading={loading} disabled={props.busy} onClick={browse} />
      </div>
      <PopoverField open={open} anchorRef={anchorRef} anchorContainerRef={anchorContainerRef} labelId={optionsId} ariaLabel="会话候选" onClose={close} className="settings-session-popover" minWidth={420} maxHeight={360} presentation>
        <div className="session-picker-toolbar">
          <input
            ref={searchRef}
            className="input"
            role="combobox"
            aria-label="搜索会话标题或 ID"
            aria-haspopup="listbox"
            aria-expanded="true"
            aria-controls={optionsId}
            aria-activedescendant={activeIndex === 0 ? `${optionsId}-silent` : optionId(activeIndex)}
            aria-autocomplete="list"
            placeholder="搜索会话标题 / ID"
            value={query}
            onChange={(event) => setQuery(event.target.value)}
            onKeyDown={(event) => {
              if (event.key === "ArrowDown" || event.key === "ArrowUp") {
                event.preventDefault();
                if (options.length === 0) {
                  setActiveIndex(0);
                  return;
                }
                const next = event.key === "ArrowDown"
                  ? (activeIndex + 1) % (options.length + 1)
                  : activeIndex <= 0 ? options.length : activeIndex - 1;
                setActiveIndex(next);
                searchRef.current?.focus();
              } else if (event.key === "Enter") {
                event.preventDefault();
                if (activeIndex === 0) choose(null);
                else choose(options[activeIndex - 1]);
              }
            }}
          />
          <span className="target-popover-count">{options.length} 个会话</span>
        </div>
        <div className="session-workspace-filter" role="group" aria-label="按工作区筛选">
          <button type="button" className={workspaceFilter === "" ? "is-active" : ""} onClick={() => { setWorkspaceFilter(""); setActiveWorkspace(""); }}>
            全部 <span>{results.length}</span>
          </button>
          {workspaces.map((entry) => (
            <button
              key={entry.workspace}
              type="button"
              className={workspaceFilter === entry.workspace ? "is-active" : ""}
              title={entry.workspace}
              onClick={() => { setWorkspaceFilter(entry.workspace); setActiveWorkspace(entry.workspace); }}
            >
              {shortWorkspace(entry.workspace)} <span>{entry.count}</span>
            </button>
          ))}
        </div>
        {loading && results.length === 0 ? <div className="picker-status"><span className="settings-picker-spinner" aria-hidden="true" />正在读取会话…</div> : null}
        <div id={optionsId} className="settings-picker-options" role="listbox" aria-label="会话候选">
          <div
            id={`${optionsId}-silent`}
            role="option"
            aria-selected={props.value.trim() === ""}
            tabIndex={-1}
            className={`settings-select-option settings-session-silent${props.value.trim() === "" ? " is-selected" : ""}`}
            onPointerMove={() => setActiveIndex(0)}
            onClick={() => choose(null)}
          >
            <span className="settings-select-option-main">
              <span className="settings-select-option-label">不选择（静默）</span>
              <span className="settings-select-option-desc">不路由任何消息 · 保存时写入空会话</span>
            </span>
            {props.value.trim() === "" ? (
              <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
            ) : null}
          </div>
          {options.map((hit, index) => {
            const optionIndex = index + 1;
            return (
              <div
                key={hit.id}
                id={optionId(optionIndex)}
                role="option"
                aria-selected={hit.id === props.value}
                tabIndex={-1}
                className={`settings-select-option${optionIndex === activeIndex ? " is-active" : ""}${hit.id === props.value ? " is-selected" : ""}`}
                onPointerMove={() => setActiveIndex(optionIndex)}
                onClick={() => choose(hit)}
              >
                <span className="settings-select-option-main">
                  <span className="settings-select-option-label">{hit.title}</span>
                  <span className="settings-select-option-desc">{sessionWorkspaceLabel(hit.workspace)}</span>
                  <span className="settings-session-id">{hit.id}</span>
                </span>
                {hit.id === props.value ? (
                  <svg width="14" height="14" viewBox="0 0 16 16" aria-hidden="true"><path d="m3.5 8 3 3 6-6" fill="none" stroke="currentColor" strokeWidth="1.7" strokeLinecap="round" strokeLinejoin="round" /></svg>
                ) : null}
              </div>
            );
          })}
        </div>
        {!loading && options.length === 0 ? <div className="picker-status">没有匹配会话；可更换工作区、清空搜索，或直接在上方输入 ID。</div> : null}
        <div className="picker-status">↑↓ 选择 · Enter 确认 · Esc 关闭；工作区仅筛选展示，不改变存储值</div>
      </PopoverField>
      {props.value.trim() === "" ? <span className="hint">静默：此绑定不会路由消息。可从上方浏览选择具体会话。</span> : null}
      {resolved === null && searched && props.value.trim() !== "" ? <span className="hint">未在会话索引中匹配到，仍可按原样保存</span> : null}
    </div>
  );
}

/** 通知接收目标编辑器（人+群）—— 全局 bot.notify.targets 与 Yunzai 独立的
 *  bot.mhy.notify.targets 共用同一套行（用户 2026-12-01 定案：复用现有组件）。 */
function NotifyTargetsEditor(props: {
  rows: Array<{ kind: "private" | "group"; id: string; remark: string }>;
  onChange: React.Dispatch<React.SetStateAction<Array<{ kind: "private" | "group"; id: string; remark: string }>>>;
  busy: boolean;
  emptyHint: string;
}): React.JSX.Element {
  return (
    <>
      <div className="notify-target-toolbar">
        <button
          type="button"
          className="rowBtn"
          disabled={props.busy}
          onClick={() => props.onChange((rows) => [...rows, { kind: "private", id: "", remark: "" }])}
        >
          ＋ 添加目标
        </button>
      </div>
      {props.rows.length === 0 ? (
        <div className="hint">{props.emptyHint}</div>
      ) : (
        <ul className="notify-target-list">
          {props.rows.map((target, index) => (
            <li key={index} className="notify-target-row">
              <TargetPicker
                initialKind={target.kind}
                value={target.id}
                busy={props.busy}
                onChange={({ kind, id, remark }) =>
                  props.onChange((rows) =>
                    rows.map((row, i) =>
                      i === index ? { ...row, kind, id, remark: id.trim() === "" ? row.remark : (remark ?? row.remark) } : row,
                    ),
                  )
                }
              />
              <label className="binding-field">
                <span>备注</span>
                <input
                  className="input"
                  placeholder="可选，仅用于显示"
                  value={target.remark}
                  disabled={props.busy}
                  onChange={(ev) =>
                    props.onChange((rows) =>
                      rows.map((row, i) => (i === index ? { ...row, remark: ev.target.value } : row)),
                    )
                  }
                />
              </label>
              <button
                type="button"
                className="rowBtn danger"
                disabled={props.busy}
                onClick={() => props.onChange((rows) => rows.filter((_, i) => i !== index))}
              >
                删除
              </button>
            </li>
          ))}
        </ul>
      )}
    </>
  );
}

/** 密钥输入框（password 型 + 可切换显示）—— 机器人账号卡专用，
 *  用户 2026-12-01 定案：secret 不得明文常显，但允许临时查看/替换。 */
function SecretInput(props: {
  value: string;
  busy?: boolean;
  placeholder: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  const [show, setShow] = React.useState(false);
  return (
    <span className="secret-input-row">
      <input
        className="input"
        type={show ? "text" : "password"}
        autoComplete="off"
        spellCheck={false}
        value={props.value}
        disabled={props.busy}
        placeholder={props.placeholder}
        onChange={(ev) => props.onChange(ev.target.value)}
      />
      <button type="button" className="rowBtn" disabled={props.busy} onClick={() => setShow((v) => !v)}>
        {show ? "隐藏" : "显示"}
      </button>
    </span>
  );
}

/** 绑定行草稿：personaPath / modePromptPath 在绑定级独立保存，
 *  这里用 UI 局部别名避免并行开发时对 panel/** 的重复声明。 */
type BindingDraftRow = BotBindingsRead["bindings"][number] & {
  personaPath?: string;
  modePromptPath?: string;
};

/** 一条绑定（用户 2026-12-01 定案：表格只留「目标 / 会话 / 模式」三列）。
 *  摘要条、人设/模式说明选择器、唤醒词/定时折叠区全部移除；删除按钮留在行尾。
 *  被移除的字段仍随整表保存原样回写（后端真源不变），后续重做绑定区再谈。 */
function BindingRow(props: {
  row: BindingDraftRow;
  busy: boolean;
  onCreateSession: (result: { sessionId: string; bindSaved: boolean; error?: string }) => Promise<{ ok: boolean; message?: string }>;
  onBound: () => void;
  onPatch: (patch: Partial<BindingDraftRow>) => void;
  onRemove: () => void;
}): React.JSX.Element {
  const [createdMsg, setCreatedMsg] = React.useState("");
  const kind = props.row.route.startsWith("group:") ? "group" : "private";
  const number = kind === "group" ? props.row.route.slice(6) : props.row.route.slice(8);
  return (
    <li className="binding-row binding-row-3col">
      <div className="binding-field-grid">
        <TargetPicker
          initialKind={kind}
          value={number}
          onChange={({ kind: nextKind, id }) => props.onPatch({ route: `${nextKind}:${id}` })}
          busy={props.busy}
        />
        <SessionPicker
          value={props.row.session}
          busy={props.busy}
          mode={props.row.mode}
          binding={props.row}
          onCreateSession={async (result) => {
            if (!result.bindSaved) {
              const retry = await props.onCreateSession(result);
              if (retry.ok) {
                props.onBound();
                props.onPatch({ session: result.sessionId });
                setCreatedMsg(retry.message || `已创建并绑定：${result.sessionId}`);
              }
              return retry;
            }
            // 服务端已写回当前 route；本地草稿必须同步真实 ID，否则随后整表保存会用旧 session 覆盖。
            props.onBound();
            props.onPatch({ session: result.sessionId });
            setCreatedMsg(`已创建并绑定：${result.sessionId}`);
            return { ok: true };
          }}
          onChange={(session) => {
            setCreatedMsg("");
            props.onPatch({ session });
          }}
        />
        <div className="binding-field binding-mode-field">
          <span>模式 / Mode</span>
          <SettingsSelect
            label="模式 / Mode"
            value={props.row.mode}
            busy={props.busy}
            popoverClassName="bot-popover"
            options={[
              { value: "chat", label: "聊天", shortLabel: "聊天" },
              { value: "group-assistant", label: "助理", shortLabel: "助理" },
              { value: "personal-assistant", label: "超级助理", shortLabel: "超级助理" },
            ]}
            onChange={(mode) => props.onPatch({ mode: mode as "chat" | "group-assistant" | "personal-assistant" })}
          />
        </div>
      </div>
      {createdMsg ? <div className="picker-status">{createdMsg}</div> : null}
      <div className="binding-row-actions">
        <button type="button" className="rowBtn danger" disabled={props.busy} onClick={props.onRemove}>
          删除
        </button>
      </div>
    </li>
  );
}

export function SettingsPanel({ filter }: SettingsPanelProps = {}): React.JSX.Element {
  const [data, setData] = React.useState<SettingsRead | null>(null);
  const [draft, setDraft] = React.useState<Record<string, Record<string, string>>>({});
  // Bot 配置(独立 bot_setting 表,用户 m02265/m02331 定案);草稿与主设置分开。
  const [botData, setBotData] = React.useState<BotSettingsRead | null>(null);
  const [botDraft, setBotDraft] = React.useState<Record<string, Record<string, string>>>({});
  const [busy, setBusy] = React.useState(false);
  const [msg, setMsg] = React.useState("");
  const [err, setErr] = React.useState("");
  const [activeTab, setActiveTab] = React.useState<SettingsTab>(filter?.tab ?? "scheduler");

  // 调度规则编辑器状态
  const [ruleGroups, setRuleGroups] = React.useState<RuleGroups>(freshGroups());

  // 部署数据(调度规则编辑器的 provider / 模型候选)
  const [deployments, setDeployments] = React.useState<DeploymentItem[]>([]);

  // 逻辑模型(「辅助请求路由」的候选:重路由只认 as-one 的抽象模型名)
  const [logicalModels, setLogicalModels] = React.useState<LogicalModelGroup[]>([]);

  // 请求日志(独立端点,不在 settings 字段契约里)
  const [reqLog, setReqLog] = React.useState<RequestLogStatus | null>(null);
  const [logMsg, setLogMsg] = React.useState("");

  // 会话绑定表（bot-bindings.json 唯一真源,面板只做编辑入口；2026-11-29 定案）
  const [bindings, setBindings] = React.useState<BotBindingsRead | null>(null);
  const [bindingsDraft, setBindingsDraft] = React.useState<BindingDraftRow[]>([]);
  const [bindingsMsg, setBindingsMsg] = React.useState("");
  /** 一键创建会话成功但绑定保存失败时，保留真实 sessionId 供重试绑定（不造假会话）。 */
  const [pendingBind, setPendingBind] = React.useState<{ sessionId: string; route: string } | null>(null);
  // 文件库（persona / audio / prompt），绑定行选择器与文件库卡共用。
  const [botFiles, setBotFiles] = React.useState<Record<BotFileKind, BotFileEntry[]>>({
    persona: [],
    audio: [],
    prompt: [],
  });
  const [botFilesMsg, setBotFilesMsg] = React.useState("");
  /** 定时间隔的输入草稿：按行存人读文案（30m / 2h / 1d），保存时再解析成秒。 */
  const [scheduleEveryDraft, setScheduleEveryDraft] = React.useState<Record<number, string>>({});
  /** Notification Targets 草稿：仅编辑 specs 暴露的 bot.notify.targets，旧单 QQ 键不在 UI 显示。 */
  const [notifyTargets, setNotifyTargets] = React.useState<Array<{ kind: "private" | "group"; id: string; remark: string }>>([]);
  const [notifyTargetsMsg, setNotifyTargetsMsg] = React.useState("");
  /** Yunzai 独立通知目标（bot.mhy.notify.targets，2026-12-01 定案）：空数组=尊重删空，
   *  缺键=回退全局目标；与全局编辑器同组件、独立草稿。 */
  const [mhyNotifyTargets, setMhyNotifyTargets] = React.useState<Array<{ kind: "private" | "group"; id: string; remark: string }>>([]);
  const [mhyNotifyTargetsMsg, setMhyNotifyTargetsMsg] = React.useState("");

  const [keyCopied, setKeyCopied] = React.useState(false);

  /* ── 数据加载 ── */

  async function load(): Promise<void> {
    setBusy(true);
    setErr("");
    try {
      const r = await rendererApi.getSettings();
      // 深拷贝当前值作为草稿
      const s = cloneSections(r.sections);
      setData(r);
      setDraft(s);
      parseDraftRules(s);
    } catch (e) {
      setErr(`读取失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /** Bot 配置独立读取（与 setting 表解耦,用户 m02265/m02331 定案）。 */
  async function loadBot(): Promise<void> {
    try {
      const r = await rendererApi.getBotSettings();
      setBotData(r);
      const next = cloneSections(r.sections);
      setBotDraft(next);
      // 只展示用户配置的通知目标；旧键仅由后端兼容读取，不在 UI 迁移/显示（m08493）。
      const raw = next["bot.notify"]?.["bot.notify.targets"] ?? "[]";
      const parsedTargets = parseNotifyTargetDraft(raw);
      setNotifyTargets(parsedTargets ?? []);
      setNotifyTargetsMsg(
        parsedTargets === null ? "现有 Notification Targets 不是合法目标数组；添加目标并保存后将重建。" : "",
      );
      // Yunzai 独立目标（bot.mhy.notify.targets）：缺键 → 空数组=继承全局，
      // 这里只做回显，保存时才写；坏 JSON 按「需重建」提示。
      const rawMhy = next["bot.mhy"]?.["bot.mhy.notify.targets"] ?? "[]";
      const parsedMhy = parseNotifyTargetDraft(rawMhy);
      setMhyNotifyTargets(parsedMhy ?? []);
      setMhyNotifyTargetsMsg(
        parsedMhy === null ? "现有 Yunzai 通知目标不是合法数组；添加目标并保存后将重建。" : "",
      );
    } catch (e) {
      setErr(`读取 Bot 配置失败:${errText(e)}`);
    }
  }

  /** 会话绑定表读取（真源是 bot-bindings.json,失败只在本卡提示,不阻塞 Bot 配置保存）。 */
  /** 人设下拉选项：库内人设文件名；空值选项由 emptyLabel 表达（用户 2026-12-01 定案）。 */
  function personaOptions(): Array<{ value: string; label: string }> {
    return botFiles.persona.map((file) => ({ value: file.name, label: file.name }));
  }

  /** bot 下拉行（str 键 + 固定候选 + 空选项）：设置页统一弹层，Bot 页白底。 */
  function botSelectRow(
    section: string,
    key: string,
    label: string,
    emptyLabel: string,
    options: Array<{ value: string; label: string }>,
  ): React.JSX.Element {
    const value = botDraft[section]?.[key] ?? "";
    const opts =
      value !== "" && !options.some((option) => option.value === value)
        ? [{ value, label: value }, ...options]
        : options;
    return (
      <React.Fragment key={key}>
        <span className="k">{label}</span>
        <span className="v">
          <SettingsSelect
            label={label}
            value={value}
            busy={busy}
            emptyLabel={emptyLabel}
            popoverClassName="bot-popover"
            options={opts}
            onChange={(next) => setBotValue(section, { key, kind: "str", label } as SettingSpec, next)}
          />
        </span>
      </React.Fragment>
    );
  }

  /** bot 多行说明行（模式说明文本）。 */
  function botTextareaRow(section: string, key: string, label: string): React.JSX.Element {
    const value = botDraft[section]?.[key] ?? "";
    return (
      <React.Fragment key={key}>
        <span className="k">{label}</span>
        <span className="v">
          <textarea
            className="input bot-mode-desc"
            rows={3}
            value={value}
            disabled={busy}
            title={label}
            onChange={(ev) => setBotValue(section, { key, kind: "str", label } as SettingSpec, ev.target.value)}
          />
        </span>
      </React.Fragment>
    );
  }

  /** bot 密钥行（password + 切换显示 + 已配置状态）—— 机器人账号卡专用。 */
  function botSecretField(section: string, key: string, placeholder: string): React.JSX.Element | null {
    const spec = botSpec(key);
    if (!spec) return null;
    const value = botDraft[section]?.[key] ?? "";
    const configured = value.trim() !== "";
    return (
      <React.Fragment key={key}>
        <span className="k">
          {spec.label} <span className={`pill${configured ? " ok" : ""}`}>{configured ? "已配置" : "未配置"}</span>
        </span>
        <span className="v">
          <SecretInput
            value={value}
            busy={busy}
            placeholder={placeholder}
            onChange={(next) => setBotValue(section, spec, next)}
          />
        </span>
      </React.Fragment>
    );
  }

  /** bot spec 按完整键取（Bot 页新增键不在默认 botField 列表里）。 */
  function botSpec(key: string): SettingSpec | undefined {
    return botData?.specs.find((spec) => !spec.hidden && spec.key === key);
  }

  async function loadBindings(): Promise<void> {
    try {
      const r = await rendererApi.getBotBindings();
      setBindings(r);
      if (r.bindings.length > 0) {
        setBindingsDraft(r.bindings.map((b) => ({ ...b, wakeWords: [...b.wakeWords] }) as BindingDraftRow));
        setScheduleEveryDraft(
          Object.fromEntries(
            r.bindings.flatMap((b, i) =>
              b.schedule ? [[i, formatScheduleEvery(b.schedule.everySeconds)]] : [],
            ),
          ),
        );
        return;
      }
      // 用户 2026-12-01 定案：绑定区重做前先填 3–4 条测试数据供查看。
      // 只进 UI 草稿（未写 bot-bindings.json），不点保存就不会落盘；绑定区结构不动。
      const samples: BindingDraftRow[] = [
        { route: "private:10001", session: "", mode: "chat", wakeWords: [], schedule: null },
        { route: "group:20002", session: "", mode: "chat", wakeWords: [], schedule: null },
        { route: "private:10003", session: "", mode: "personal-assistant", wakeWords: [], schedule: null },
        { route: "group:20004", session: "", mode: "group-assistant", wakeWords: [], schedule: null },
      ];
      setBindingsDraft(samples);
      setScheduleEveryDraft({});
      setBindingsMsg("已填入 4 条测试绑定（仅 UI 草稿，未写入 bot-bindings.json；看完可删除或直接放弃改动）。");
    } catch (e) {
      setBindingsMsg(`读取绑定表失败:${errText(e)}`);
    }
  }

  /** 文件库读取（单类型失败不阻塞其它类型；task-15 绑定选择器依赖）。 */
  async function refreshBotFiles(kind: BotFileKind): Promise<void> {
    try {
      const files = await rendererApi.listBotFiles(kind);
      setBotFiles((prev) => ({ ...prev, [kind]: files }));
    } catch (e) {
      setBotFilesMsg(`读取${kind === "persona" ? "人设" : kind === "audio" ? "音频" : "模式说明"}文件库失败:${errText(e)}`);
    }
  }

  async function refreshAllBotFiles(): Promise<void> {
    await Promise.all([
      refreshBotFiles("persona"),
      refreshBotFiles("audio"),
      refreshBotFiles("prompt"),
    ]);
  }

  function readFileAsBase64(file: File): Promise<string> {
    return new Promise((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(String(reader.result ?? "").split(",")[1] ?? "");
      reader.onerror = () => reject(reader.error);
      reader.readAsDataURL(file);
    });
  }

  /** 导入文件到库；同名由服务端拒绝（不覆盖）。成功后刷新对应类型。 */
  async function handleBotFileUpload(kind: BotFileKind, file: File): Promise<{ ok: boolean; message?: string }> {
    try {
      const base64 = await readFileAsBase64(file);
      const r = await rendererApi.importBotFile(kind, file.name, base64);
      if (!r.ok) {
        setBotFilesMsg(r.message || "导入失败");
        return { ok: false, message: r.message || "导入失败" };
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      return { ok: true };
    } catch (e) {
      const message = `导入失败:${errText(e)}`;
      setBotFilesMsg(message);
      return { ok: false, message };
    }
  }

  async function handleBotFileRename(kind: BotFileKind, oldName: string, newName: string): Promise<void> {
    try {
      const r = await rendererApi.renameBotFile(kind, oldName, newName);
      if (!r.ok) {
        setBotFilesMsg(r.message || "重命名失败");
        return;
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      // 服务端已同步持久化引用；本地草稿只做同名替换，不整表重载丢弃其它未保存编辑。
      setBindingsDraft((rows) => rows.map((row) => {
        if (kind === "persona" && row.personaPath === oldName) return { ...row, personaPath: newName };
        if (kind === "prompt" && row.modePromptPath === oldName) return { ...row, modePromptPath: newName };
        return row;
      }));
    } catch (e) {
      setBotFilesMsg(`重命名失败:${errText(e)}`);
    }
  }

  async function handleBotFileDelete(kind: BotFileKind, name: string): Promise<void> {
    const referenced = bindingsDraft.some((row) =>
      (kind === "persona" && row.personaPath === name) || (kind === "prompt" && row.modePromptPath === name),
    );
    if (referenced && !window.confirm(`当前绑定草稿仍引用「${name}」，删除后该引用将失效。仍要删除吗？`)) return;
    try {
      const r = await rendererApi.deleteBotFile(kind, name);
      if (!r.ok) {
        setBotFilesMsg(r.message || "删除失败");
        return;
      }
      setBotFilesMsg("");
      await refreshBotFiles(kind);
      setBindingsDraft((rows) => rows.map((row) => {
        if (kind === "persona" && row.personaPath === name) return { ...row, personaPath: "" };
        if (kind === "prompt" && row.modePromptPath === name) return { ...row, modePromptPath: "" };
        return row;
      }));
    } catch (e) {
      setBotFilesMsg(`删除失败:${errText(e)}`);
    }
  }

  /** 一键创建会话后只提交当前 route 的绑定；其它 dirty 行不回写（lead 定案）。
   *  失败保留真实 sessionId + route，提示并允许重试，不把创建与全表保存耦合。 */
  async function bindCurrentBinding(sessionId: string, route: string): Promise<{ ok: boolean; message?: string }> {
    setBindingsMsg("");
    setBusy(true);
    try {
      const draftRow = bindingsDraft.find((row) => row.route === route);
      if (draftRow === undefined) {
        const message = "当前绑定行已不存在，无法自动绑定";
        setBindingsMsg(message);
        return { ok: false, message };
      }
      const r = await rendererApi.bindBotSession({ sessionId, binding: draftRow, route });
      if (!r.ok) throw new Error(r.message || "保存失败");
      setPendingBind(null);
      // 只更新当前行真实 ID，保留其它未保存草稿；不整表重载覆盖用户正在编辑的内容。
      setBindingsDraft((rows) => rows.map((row) => (row.route === route ? { ...row, session: sessionId } : row)));
      setBindingsMsg(r.message || "会话已创建并绑定");
      return { ok: true };
    } catch (e) {
      setPendingBind({ sessionId, route });
      const message = `会话已创建，但当前绑定保存失败：${errText(e)}（可点「重试绑定」）`;
      setBindingsMsg(message);
      return { ok: false, message };
    } finally {
      setBusy(false);
    }
  }

  /** 定时间隔文案 → 秒（90s / 30m / 2h / 1d，最小 30s，非法回退 1800）。 */
  function parseScheduleEvery(text: string): number {
    const m = /^(\d+(?:\.\d+)?)\s*(s|m|h|d)?$/i.exec(String(text ?? "").trim());
    if (!m) return 1800;
    const unit = (m[2] ?? "s").toLowerCase();
    const factor = unit === "m" ? 60 : unit === "h" ? 3600 : unit === "d" ? 86400 : 1;
    return Math.max(30, Math.round(Number(m[1]) * factor));
  }

  /** 整份写回绑定表（走服务端 normalizeBinding 校验，成功后重新载入）。 */
  async function saveBindings(): Promise<void> {
    setBusy(true);
    setBindingsMsg("");
    try {
      // 定时间隔输入按人读文案存草稿；写回前统一转成服务端 {every,prompt} 形状。
      const payload = bindingsDraft.map((row, index) => ({
        route: row.route,
        session: row.session,
        mode: row.mode,
        wakeWords: row.wakeWords,
        // personaPath/modePromptPath：undefined=继承默认，""=不注入，非空=库文件/自定义路径。
        personaPath: row.personaPath,
        modePromptPath: row.modePromptPath,
        ...(row.schedule
          ? {
              schedule: {
                every: scheduleEveryDraft[index] ?? formatScheduleEvery(row.schedule.everySeconds),
                prompt: row.schedule.prompt,
              },
            }
          : {}),
      }));
      const r = await rendererApi.saveBotBindings(payload);
      setBindingsMsg(r.message || (r.ok ? "已保存" : "保存失败"));
      if (r.ok) await loadBindings();
    } catch (e) {
      setBindingsMsg(`保存绑定表失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function loadReqLog(): Promise<void> {
    try {
      const r = await rendererApi.getRequestLog();
      setReqLog(r);
    } catch (e) {
      setLogMsg(`读取请求日志状态失败:${errText(e)}`);
    }
  }

  async function loadDeployments(): Promise<void> {
    try {
      const r = await rendererApi.getDeployments();
      setDeployments(r.deployments);
    } catch {
      // 拉不到部署数据不阻塞设置页;规则编辑器只是少了候选补全。
    }
  }

  async function loadLogicalModels(): Promise<void> {
    try {
      setLogicalModels(await rendererApi.getLogicalModels());
    } catch {
      // 同上:候选拉不到时路由卡退化成自由输入的当前值,不影响保存。
    }
  }

  React.useEffect(() => {
    void load();
    void loadBot();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  /* ── 按 tab 懒加载（用户 m03743 反馈设置页加载慢）──
   * 挂载只取两个轻读（getSettings / getBotSettings，DB 查询，供底部保存栏即时算改动数）。
   * 重读取推迟到各自 tab 首次激活再取：getRequestLog 是同步文件 I/O（30 个 jsonl
   * 逐行计数）、getDeployments / getLogicalModels 是 DB 查询、getBotBindings 读
   * bot-bindings.json——都不该在打开页面时就并发发出。每个数据集只取一次，
   * 重新切回该 tab 不重取（设置页数据在会话内不会自己变，保存后各自会重读）。 */
  const tabLoadedRef = React.useRef<Record<string, boolean>>({});
  React.useEffect(() => {
    if (activeTab === "scheduler") {
      if (!tabLoadedRef.current.scheduler) {
        tabLoadedRef.current.scheduler = true;
        void loadDeployments();
        void loadLogicalModels();
      }
    } else if (activeTab === "misc") {
      if (!tabLoadedRef.current.misc) {
        tabLoadedRef.current.misc = true;
        void loadReqLog();
        void loadLogicalModels();
      }
    } else if (activeTab === "bot") {
      if (!tabLoadedRef.current.bot) {
        tabLoadedRef.current.bot = true;
        void loadBindings();
        void refreshAllBotFiles();
      }
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [activeTab]);

  /* ── 草稿 / 保存 ── */

  function setValue(section: string, spec: SettingSpec, raw: string | boolean): void {
    const val = spec.kind === "bool" ? (raw ? "true" : "false") : String(raw);
    setDraft((d) => ({ ...d, [section]: { ...(d[section] ?? {}), [spec.key]: val } }));
  }

  /** Bot 草稿修改:与主设置同款语义,但写进独立的 botDraft。 */
  function setBotValue(section: string, spec: SettingSpec, raw: string | boolean): void {
    const val = spec.kind === "bool" ? (raw ? "true" : "false") : String(raw);
    setBotDraft((d) => ({ ...d, [section]: { ...(d[section] ?? {}), [spec.key]: val } }));
  }

  /** Bot 配置只提交有改动的字段。 */
  function botChangedPayload(): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {};
    if (!botData) return out;
    for (const section of Object.keys(botDraft)) {
      const orig = botData.sections[section] ?? {};
      for (const key of Object.keys(botDraft[section])) {
        if (JSON.stringify(botDraft[section][key]) !== JSON.stringify(orig[key])) {
          (out[section] ??= {})[key] = botDraft[section][key];
        }
      }
    }
    return out;
  }

  function botTotalChanged(): number {
    if (!botData) return 0;
    let n = 0;
    for (const section of Object.keys(botDraft)) {
      const orig = botData.sections[section] ?? {};
      for (const key of Object.keys(botDraft[section])) {
        if (JSON.stringify(botDraft[section][key]) !== JSON.stringify(orig[key])) n++;
      }
    }
    const originalTargets = botData.sections["bot.notify"]?.["bot.notify.targets"] ?? "[]";
    const parsedOriginalTargets = parseNotifyTargetDraft(originalTargets);
    if (parsedOriginalTargets === null || JSON.stringify(notifyTargets) !== JSON.stringify(parsedOriginalTargets)) n++;
    const originalMhyTargets = botData.sections["bot.mhy"]?.["bot.mhy.notify.targets"] ?? "[]";
    const parsedOriginalMhy = parseNotifyTargetDraft(originalMhyTargets);
    if (parsedOriginalMhy === null || JSON.stringify(mhyNotifyTargets) !== JSON.stringify(parsedOriginalMhy)) n++;
    return n;
  }

  /** 保存 Bot 配置(独立端点,不碰 setting 表)。 */
  async function saveBot(): Promise<void> {
    const invalidNotifyIndex = notifyTargets.findIndex((target) => target.id.trim() === "");
    if (invalidNotifyIndex >= 0) {
      setMsg(`通知目标第 ${invalidNotifyIndex + 1} 条未填写 ID`);
      return;
    }
    const invalidMhyIndex = mhyNotifyTargets.findIndex((target) => target.id.trim() === "");
    if (invalidMhyIndex >= 0) {
      setMsg(`Yunzai 通知目标第 ${invalidMhyIndex + 1} 条未填写 ID`);
      return;
    }
    const payload = botChangedPayload();
    // Notification Targets 用专用编辑器写同一 bot_setting 键，仍走原保存端点（m08493）。
    const originalTargets = botData?.sections["bot.notify"]?.["bot.notify.targets"] ?? "[]";
    const parsedOriginalTargets = parseNotifyTargetDraft(originalTargets);
    if (parsedOriginalTargets === null || JSON.stringify(notifyTargets) !== JSON.stringify(parsedOriginalTargets)) {
      payload["bot.notify"] = {
        ...(payload["bot.notify"] ?? {}),
        "bot.notify.targets": JSON.stringify(notifyTargets),
      };
    }
    // Yunzai 独立目标（用户 2026-12-01）：与全局同编辑器；空数组=尊重删空（不回退）。
    const originalMhyTargets = botData?.sections["bot.mhy"]?.["bot.mhy.notify.targets"] ?? "[]";
    const parsedOriginalMhy = parseNotifyTargetDraft(originalMhyTargets);
    if (parsedOriginalMhy === null || JSON.stringify(mhyNotifyTargets) !== JSON.stringify(parsedOriginalMhy)) {
      payload["bot.mhy"] = {
        ...(payload["bot.mhy"] ?? {}),
        "bot.mhy.notify.targets": JSON.stringify(mhyNotifyTargets),
      };
    }
    if (Object.keys(payload).length === 0) {
      setMsg("没有 Bot 配置改动");
      return;
    }
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const r = await rendererApi.saveBotSettings(payload);
      setMsg(r.message || "已保存");
      await loadBot();
    } catch (e) {
      setErr(`保存 Bot 配置失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /** 只提交与初始值不同的字段,避免无谓写盘。 */
  function changedPayload(): Record<string, Record<string, string>> {
    const out: Record<string, Record<string, string>> = {};
    if (!data) return out;
    for (const section of Object.keys(draft)) {
      const orig = data.sections[section] ?? {};
      for (const key of Object.keys(draft[section])) {
        if (JSON.stringify(draft[section][key]) !== JSON.stringify(orig[key])) {
          (out[section] ??= {})[key] = draft[section][key];
        }
      }
    }
    return out;
  }

  /* ── spec / 字段辅助 ── */
  function totalChanged(): number {
    if (!data) return 0;
    let n = 0;
    for (const section of Object.keys(draft)) {
      const orig = data.sections[section] ?? {};
      for (const key of Object.keys(draft[section])) {
        if (JSON.stringify(draft[section][key]) !== JSON.stringify(orig[key])) n++;
      }
    }
    return n;
  }

  async function save(): Promise<void> {
    // 2026-10-24 起无原始 JSON 编辑:直接以卡片视图为准。
    let groups = ruleGroups;
    // 卡片级形状校验(前端只做形状,后端深校验兜底)
    const problem = rulesProblem(groups);
    if (problem) {
      setErr(problem);
      return;
    }
    // 冷却覆盖是独立键:保存时按卡片视图重算,避免 JSON 视图编辑后它与 rules 脱节。
    // ⚠️ 不能只 setDraft 再读 draft —— React 状态是异步的,changedPayload() 会读到旧值。
    const rulesFields = serializeRulesByKey(groups);
    const cooldownJson = serializeCooldowns(groups);
    const profilesJson = serializeProfiles(groups);
    // 用户要求:保存时打印/导出清洗后的最终 JSON(净化:空 model / 空到期时间 / 空 window 均省略)。
    console.log(
      "[调度规则] 保存 - 清洗后最终 JSON:",
      JSON.stringify(
        {
          ...JSON.parse(serializeGroups(groups)),
          "scheduler.cooldown_overrides": JSON.parse(cooldownJson),
          "scheduler.window_profiles": JSON.parse(profilesJson),
        },
        null,
        2,
      ),
    );
    setDraft((d) => ({
      ...d,
      scheduler: {
        ...(d.scheduler ?? {}),
        ...rulesFields,
        "scheduler.cooldown_overrides": cooldownJson,
        "scheduler.window_profiles": profilesJson,
      },
    }));
    const payload = changedPayload();
    // 用刚算出的值覆盖(与初始值不同才提交)。
    const origScheduler = data?.sections["scheduler"] ?? {};
    const schedOut: Record<string, string> = {};
    for (const key of RULES_PRIORITY_KEYS) {
      if (JSON.stringify(rulesFields[key]) !== JSON.stringify(origScheduler[key] ?? "")) {
        schedOut[key] = rulesFields[key];
      }
    }
    if (JSON.stringify(cooldownJson) !== JSON.stringify(origScheduler["scheduler.cooldown_overrides"] ?? "")) {
      schedOut["scheduler.cooldown_overrides"] = cooldownJson;
    }
    if (JSON.stringify(profilesJson) !== JSON.stringify(origScheduler["scheduler.window_profiles"] ?? "")) {
      schedOut["scheduler.window_profiles"] = profilesJson;
    }
    if (Object.keys(schedOut).length > 0) payload["scheduler"] = { ...(payload["scheduler"] ?? {}), ...schedOut };
    if (Object.keys(payload).length === 0) {
      setMsg("没有改动");
      return;
    }
    setBusy(true);
    setMsg("");
    setErr("");
    try {
      const r = await rendererApi.saveSettings(payload);
      setMsg(r.message || "已保存");
      await load();
    } catch (e) {
      setErr(`保存失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /** 放弃改动 = 重新 load()。 */
  function discard(): void {
    void load();
    void loadBot();
  }

  /* ── 请求日志(独立端点,立即生效) ── */

  async function saveReqLog(contentMode?: RequestLogContentMode): Promise<void> {
    setBusy(true);
    setLogMsg("");
    try {
      const r = await rendererApi.setRequestLog({ content_mode: contentMode });
      setLogMsg(r.message ?? "");
      await loadReqLog();
    } catch (e) {
      setLogMsg(`保存失败:${errText(e)}`);
    } finally {
      setBusy(false);
    }
  }

  /* ── 只读信息(一键复制到剪贴板) ── */

  async function copyKey(): Promise<void> {
    if (!data?.master_key) return;
    try {
      await navigator.clipboard.writeText(data.master_key);
      setKeyCopied(true);
      window.setTimeout(() => setKeyCopied(false), 2000);
    } catch {
      setKeyCopied(false);
    }
  }

  /* ── spec / 字段辅助 ── */

  /** 段名:契约给了 `section` 就用它(原设计把 `real.wait_budget_s` 摆在 retry 段),
   *  否则按键名前缀推导。 */
  function sectionOf(spec: SettingSpec): string {
    if (spec.section) return spec.section;
    return spec.key.includes(".") ? spec.key.slice(0, spec.key.indexOf(".")) : spec.key;
  }

  function specsOf(section: string): SettingSpec[] {
    if (!data) return [];
    return data.specs.filter((s) => !s.hidden && sectionOf(s) === section);
  }

  function specOf(key: string): SettingSpec | undefined {
    if (!data) return undefined;
    return data.specs.find((s) => !s.hidden && s.key === key);
  }

  /** Bot 字段筛选:按完整点号键前缀(如 bot.channel / bot.mhy)。 */
  function botSpecsOf(prefix: string): SettingSpec[] {
    if (!botData) return [];
    return botData.specs.filter((s) => !s.hidden && s.key.startsWith(prefix + "."));
  }

  /** Bot 字段行:与 field() 同款渲染,但读写 botDraft / setBotValue。 */
  function botField(section: string, spec: SettingSpec): React.JSX.Element {
    const value = botDraft[section]?.[spec.key] ?? "";
    const on = value === "true" || value === "1";
    let control: React.JSX.Element;
    if (spec.kind === "bool") {
      control = (
        <label className="setting-check">
          <input
            type="checkbox"
            className="checkInput"
            checked={on}
            disabled={busy}
            onChange={(ev) => setBotValue(section, spec, ev.target.checked)}
          />
          {on ? "已启用" : "已关闭"}
        </label>
      );
    } else if (spec.kind === "enum") {
      control = (
        <SettingsSelect
          label={spec.label}
          value={value}
          busy={busy}
          popoverClassName="bot-popover"
          options={(spec.options ?? []).map((opt) => ({ value: opt.value, label: opt.label }))}
          onChange={(next) => setBotValue(section, spec, next)}
        />
      );
    } else if ((spec.suggestions ?? []).length > 0) {
      // 手填路径 + 可搜索候选弹层取代原生 datalist（用户 2026-11-30「重新设计交互」）：
      // 既保留 m07165 的内置音名/外部路径二选一，又让长选项完整可读。
      control = (
        <SuggestionInput
          label={spec.label}
          value={value}
          busy={busy}
          popoverClassName="bot-popover"
          suggestions={(spec.suggestions ?? []).map((option) => ({ value: option.value, label: option.label }))}
          onChange={(next) => setBotValue(section, spec, next)}
        />
      );
    } else {
      control = (
        <input
          className="input"
          type={spec.kind === "int" || spec.kind === "float" ? "number" : "text"}
          min={spec.min}
          max={spec.max}
          value={value}
          disabled={busy}
          onChange={(ev) => setBotValue(section, spec, ev.target.value)}
        />
      );
    }
    return (
      <React.Fragment key={spec.key}>
        <span className="k">{spec.label}</span>
        <span className="v">{control}</span>
      </React.Fragment>
    );
  }

  /* ── 会话绑定编辑辅助（bot-bindings.json 唯一真源；2026-11-29 定案） ── */

  function patchBinding(index: number, patch: Partial<BindingDraftRow>): void {
    setBindingsDraft((rows) => rows.map((row, i) => (i === index ? { ...row, ...patch } : row)));
  }

  function addBinding(): void {
    setBindingsDraft((rows) => [
      ...rows,
      { route: "private:", session: "", mode: "chat", wakeWords: [], schedule: null },
    ]);
  }

  function removeBinding(index: number): void {
    setBindingsDraft((rows) => rows.filter((_, i) => i !== index));
  }

  /** 字段行:复用全站 `.kv-grid`(左 140px 标签 / 右控件),紧凑整齐。 */
  function field(section: string, spec: SettingSpec, wide = false): React.JSX.Element {
    const value = draft[section]?.[spec.key] ?? "";
    const kind = spec.kind;
    const on = value === "true" || value === "1";
    // ⚠️ 2026-11 用户定案:输入框后面**不显示任何单位**(秒/次/条/分钟等)——
    // 有单位的输入框会比没单位的窄一截、右端参差,破坏整列对齐。单位语义由
    // 标签/字段名承载(如「会话粘性时长(s)」的 key 与范围提示),视觉上一律干净。
    let control: React.JSX.Element;
    if (kind === "bool") {
      control = (
        <label className="setting-check">
          <input
            type="checkbox"
            className="checkInput"
            checked={on}
            disabled={busy}
            onChange={(ev) => setValue(section, spec, ev.target.checked)}
          />
          {on ? "已启用" : "已关闭"}
        </label>
      );
    } else if (kind === "enum") {
      control = (
        <SettingsSelect
          label={spec.label}
          value={value}
          busy={busy}
          options={(spec.options ?? []).map((opt) => ({ value: opt.value, label: opt.label }))}
          onChange={(next) => setValue(section, spec, next)}
        />
      );
    } else if (kind === "json") {
      control = (
        <textarea
          className="input setting-json"
          rows={3}
          value={value}
          disabled={busy}
          onChange={(ev) => setValue(section, spec, ev.target.value)}
        />
      );
    } else {
      // 数字/文本输入统一成裸 .input(不再包 .setting-input-unit、不再挂单位后缀),
      // 这样它与下拉框同为 180px、右端严格对齐。
      control = (
        <input
          className="input"
          type={kind === "int" || kind === "float" ? "number" : "text"}
          min={spec.min}
          max={spec.max}
          step={kind === "float" ? "0.1" : undefined}
          value={value}
          disabled={busy}
          onChange={(ev) => setValue(section, spec, ev.target.value)}
        />
      );
    }
    return (
      <React.Fragment key={spec.key}>
        <span className="k">{spec.label}</span>
        <span className="v">{control}</span>
      </React.Fragment>
    );
  }

  /* ── retry 段:两小节(与 retryGroups 对齐) ── */

  function retryGroups(): Array<{ title: string; fields: SettingSpec[] }> {
    const pick = (keys: string[]): SettingSpec[] =>
      keys
        .map((k) => specOf(k))
        .filter((s): s is SettingSpec => s !== undefined);
    return [
      {
        title: "退避形状",
        fields: pick(["retry.base_backoff_s", "retry.max_backoff_s", "retry.jitter_ratio"]),
      },
      // ⭐「请求超时时间」(real.wait_budget_s)归在本小节;契约无此字段时 pick 过滤后自然缺席。
      // ⚠️ 2026-11-09:WorkBuddy 的「账号最小请求间隔」已从设置项**移除**
      // (写死在 core 的 `ACCOUNT_MIN_INTERVAL_MS` = 4 秒)—— 它是账号安全下限,
      // 不该让用户调成 0 把节流关掉(那正是 11140 封号的成因)。
      {
        // ⚠️ `retry.logical_cooldown` **不在这里** —— 2026-11 用户定案移到「冷却」卡
        // （同为「失败后多久不选」的语境）。`specOf` 只按 key 查、不看 section，
        // 所以两边都写就会重复渲染同一个字段。
        title: "重试次数",
        fields: pick(["real.wait_budget_s", "retry.logical_max", "retry.real_max"]),
      },
    ];
  }

  /* ── 调度规则编辑器 ── */

  // provider/model 填写器的候选项 = 已登记的真实模型(按 provider 去重)。
  const providerOptions = [...new Set(deployments.map((d) => d.provider))].sort();

  /** 某 provider 下的可选模型;provider 为空时给全部模型(仍只作提示,可自由填)。 */
  function modelOptionsFor(provider: string): string[] {
    const src = provider ? deployments.filter((d) => d.provider === provider) : deployments;
    return [...new Set(src.map((d) => d.model))].sort();
  }

  /** 规则行引用的命名时段表(只读视图)。 */
  const ruleProfiles = ruleGroups.profiles;

  /* ── 拖动排序状态(与逻辑模型档链同一套手势) ── */
  const schedListRef = React.useRef<HTMLUListElement | null>(null);
  const dragSrcRef = React.useRef<{ tier: TierKey; index: number; handled: boolean } | null>(null);
  /** 最后一次有效落点（同步镜像 `dropTarget` 的 state）—— `dragend` 兜底要用。 */
  const dropTargetRef = React.useRef<{ tier: TierKey; insertAt: number } | null>(null);
  const lastPointRef = React.useRef<{ x: number; y: number } | null>(null);
  const [dragSrc, setDragSrc] = React.useState<{ tier: TierKey; index: number } | null>(null);
  const [dropTarget, setDropTarget] = React.useState<{ tier: TierKey; insertAt: number } | null>(null);
  const [dragOutside, setDragOutside] = React.useState(false);

  React.useEffect(() => {
    if (dragSrc === null) return;
    const onDocDragOver = (e: DragEvent): void => {
      lastPointRef.current = { x: e.clientX, y: e.clientY };
      const rect = schedListRef.current?.getBoundingClientRect();
      setDragOutside(rect ? outsideRect(rect, e.clientX, e.clientY, 8) : false);
    };
    document.addEventListener("dragover", onDocDragOver);
    return () => document.removeEventListener("dragover", onDocDragOver);
  }, [dragSrc]);

  /**
   * 文档级兜底：拖到页外/窗口失焦/浏览器取消拖拽时，行卡上的 `dragend` 可能
   * 根本不派发，`dragSrc` 就一直挂着 → 那一行永远是灰的（用户截图里
   * opencsg 半透明那行的成因）。这里在 drop/dragend 结束信号上统一清一次。
   */
  React.useEffect(() => {
    if (dragSrc === null) return;
    const clear = (): void => {
      dragSrcRef.current = null;
      dropTargetRef.current = null;
      setDragSrc(null);
      setDropTarget(null);
      setDragOutside(false);
    };
    document.addEventListener("dragend", clear);
    document.addEventListener("drop", clear);
    return () => {
      document.removeEventListener("dragend", clear);
      document.removeEventListener("drop", clear);
    };
  }, [dragSrc]);

  /**
   * 某段内各行的上下边界(算插入缝隙)。
   *
   * ⚠️ 直接查 DOM 而不是按 index 存 ref:拖动重排后 index 整体错位,
   * 存下来的 ref 数组会指向旧行,落点就会算到别处(这正是"拖动有 bug"的成因)。
   * 用 `data-tier` 现查,永远与当前渲染顺序一致。
   */
  function bandsOf(tier: TierKey): Array<{ top: number; bottom: number }> {
    const root = schedListRef.current;
    if (root === null) return [];
    return [...root.querySelectorAll<HTMLElement>(`li[data-tier="${tier}"]`)].map((el) => {
      const r = el.getBoundingClientRect();
      return { top: r.top, bottom: r.bottom };
    });
  }

  function onRuleDragStart(tier: TierKey, index: number, e: React.DragEvent<HTMLSpanElement>): void {
    dragSrcRef.current = { tier, index, handled: false };
    dropTargetRef.current = null;
    lastPointRef.current = { x: e.clientX, y: e.clientY };
    setDragSrc({ tier, index });
    setDropTarget(null);
    setDragOutside(false);
    e.dataTransfer.effectAllowed = "move";
    e.dataTransfer.setData("text/plain", `${tier}:${index}`);
  }

  function onSegDragOver(tier: TierKey, e: React.DragEvent<HTMLElement>): void {
    if (dragSrcRef.current === null) return;
    e.preventDefault();
    e.dataTransfer.dropEffect = "move";
    const insertAt = insertIndexAt(bandsOf(tier), e.clientY);
    // state 给渲染用（画蓝线），ref 给 dragend 兜底用（state 是异步的）。
    dropTargetRef.current = { tier, insertAt };
    setDropTarget({ tier, insertAt });
  }

  function onSegDrop(tier: TierKey, e: React.DragEvent<HTMLElement>): void {
    e.preventDefault();
    const d = dragSrcRef.current;
    if (d === null) return;
    d.handled = true;
    const target = { tier, insertAt: insertIndexAt(bandsOf(tier), e.clientY) };
    dropTargetRef.current = null;
    dragMoveRule({ tier: d.tier, index: d.index }, target);
  }

  function onRuleDragEnd(e: React.DragEvent<HTMLSpanElement>): void {
    const d = dragSrcRef.current;
    // ⚠️ 必须在清 ref **之前**取走最后落点。
    const pending = dropTargetRef.current;
    dragSrcRef.current = null;
    dropTargetRef.current = null;
    setDragSrc(null);
    setDropTarget(null);
    setDragOutside(false);
    if (d === null) return;
    // drop 已经处理过 → 不重复移动。
    if (d.handled) return;

    const rect = schedListRef.current?.getBoundingClientRect();
    const p =
      e.clientX !== 0 || e.clientY !== 0
        ? { x: e.clientX, y: e.clientY }
        : (lastPointRef.current ?? null);

    // 1) 拖出整个列表松手 = 删除(与逻辑模型档链同一语义)。
    if (rect && p && outsideRect(rect, p.x, p.y, 8)) {
      removeTier(d.tier, d.index);
      return;
    }
    // 2) **drop 事件没到达时的兜底**。
    //
    // 用户 2026-11 报「拖动 bug 依旧」的实测成因：规则行里全是 <select>/<input>，
    // 鼠标停在它们上面松手时，**表单控件会吞掉 drop 事件**（dragend 照常到达），
    // 于是 handled 永远是 false、顺序一点没变 —— 但蓝线指示器是正常画的
    // （那由 dragover 驱动），所以看起来「有反应却没效果」。
    // 这里用最后一次有效落点补做移动，不依赖 drop。
    if (pending !== null) dragMoveRule({ tier: d.tier, index: d.index }, pending);
  }

  function updateRules(next: RuleGroups): void {
    setRuleGroups(next);
    const rulesFields = serializeRulesByKey(next);
    setDraft((d) => ({
      ...d,
      scheduler: {
        ...(d.scheduler ?? {}),
        ...rulesFields,
        "scheduler.cooldown_overrides": serializeCooldowns(next),
        "scheduler.window_profiles": serializeProfiles(next),
      },
    }));
  }

  /**
   * 拖动换位(2026-11 用户定案:排序**完全靠拖动**,不放 ↑↓ 按钮)。
   *
   * - 段内拖动 = 调整该段内的先后(数组顺序即优先级);
   * - 拖到别的段 = 整条规则改优先级(等价于之前的下拉换档);
   * - 拖出整个列表松手 = 删除该条(与逻辑模型档链同一手势)。
   */
  function dragMoveRule(from: { tier: TierKey; index: number }, to: { tier: TierKey; insertAt: number }): void {
    const fromList = tierList(from.tier);
    const rule = fromList[from.index];
    if (rule === undefined) return;
    if (from.tier === to.tier) {
      updateRules({ ...ruleGroups, [from.tier]: moveItemTo(fromList, from.index, to.insertAt) });
      return;
    }
    const targetList = [...tierList(to.tier)];
    const at = Math.max(0, Math.min(targetList.length, to.insertAt));
    targetList.splice(at, 0, rule);
    updateRules({
      ...ruleGroups,
      [from.tier]: fromList.filter((_, i) => i !== from.index),
      [to.tier]: targetList,
    });
  }

  /** 时段表增删改(设置页「时段配置」卡)。 */
  function patchProfile(id: string, patch: Partial<WindowProfileRow>): void {
    updateRules({
      ...ruleGroups,
      profiles: ruleGroups.profiles.map((p) => (p.id === id ? { ...p, ...patch } : p)),
    });
  }
  function addProfile(): void {
    // id 用时间戳保证唯一(用户可见名可改;id 是规则引用键,不随改名变)。
    const id = `custom-${Date.now().toString(36)}`;
    updateRules({
      ...ruleGroups,
      profiles: [...ruleGroups.profiles, { id, name: "新时段", segments: [] }],
    });
  }
  function removeProfile(id: string): void {
    updateRules({ ...ruleGroups, profiles: ruleGroups.profiles.filter((p) => p.id !== id) });
  }

  // 2026-11 用户定案:五档统一形状;P3 已从界面**移除** —— 没有规则就是 P3(基线档)。
  // 保留 "consume" 键只为解析旧库数据能读到(见 tierList),界面上不再出现。
  const TIER_KEYS = ["free", "expiry", "degrade", "disabled"] as const;
  /** 界面可编辑的四个段(P3 不在其中)。 */
  type TierKey = (typeof TIER_KEYS)[number];
  /** 读取包含 P3(旧库数据的 consume 组仍要能解析与往返保留)。 */
  type AnyTierKey = TierKey | "consume";

  function tierList(key: AnyTierKey): TierRule[] {
    switch (key) {
      case "free":
        return ruleGroups.free;
      case "expiry":
        return ruleGroups.expiry;
      case "consume":
        return ruleGroups.consume;
      case "degrade":
        return ruleGroups.degrade;
      case "disabled":
        return ruleGroups.disabled;
    }
  }
  function patchTier(key: TierKey, i: number, patch: Partial<TierRule>): void {
    const next = { ...ruleGroups, [key]: tierList(key).map((r, at) => (at === i ? { ...r, ...patch } : r)) };
    updateRules(next);
  }
  function addTier(key: TierKey): void {
    updateRules({ ...ruleGroups, [key]: [...tierList(key), { provider: "", model: "", expires_at: "", profile: "" }] });
  }
  function removeTier(key: TierKey, i: number): void {
    updateRules({ ...ruleGroups, [key]: tierList(key).filter((_, at) => at !== i) });
  }
  function patchCooldown(i: number, patch: Partial<CooldownRule>): void {
    updateRules({ ...ruleGroups, cooldown: ruleGroups.cooldown.map((r, at) => (at === i ? { ...r, ...patch } : r)) });
  }
  function addCooldown(): void {
    updateRules({ ...ruleGroups, cooldown: [...ruleGroups.cooldown, { provider: "", cooldown: 15 }] });
  }
  function removeCooldown(i: number): void {
    updateRules({ ...ruleGroups, cooldown: ruleGroups.cooldown.filter((_, at) => at !== i) });
  }

  /** 从独立键 `scheduler.cooldown_overrides` 读冷却覆盖,覆盖 rules 里旧数据搬来的那份。 */
  function parseCooldowns(raw: string | undefined, base: RuleGroups): RuleGroups {
    if (!raw) return base;
    let obj: unknown;
    try {
      obj = JSON.parse(raw);
    } catch {
      return base;
    }
    if (typeof obj !== "object" || obj === null || Array.isArray(obj)) return base;
    const cooldown: CooldownRule[] = [];
    for (const [provider, minutes] of Object.entries(obj as Record<string, unknown>)) {
      if (typeof minutes !== "number" || !Number.isFinite(minutes) || minutes <= 0) continue;
      cooldown.push({ provider, cooldown: minutes });
    }
    return { ...base, cooldown };
  }

  function parseDraftRules(s: Record<string, Record<string, string>>): void {
    // JSON 坏了不炸卡片 —— 卡片保持空/上次(无 JSON 视图后,坏键由保存时后端深校验兜底)。
    // 2026-10-22 拆 5 键:合并 5 个档位键为一个 JSON 文本给 parseRules。
    const merged: Record<string, unknown> = {};
    for (const key of RULES_PRIORITY_KEYS) {
      const raw = s.scheduler?.[key] ?? "";
      if (raw.trim() === "") continue;
      try {
        merged[key] = JSON.parse(raw);
      } catch {
        /* 单键坏了:跳过,卡片空 */
      }
    }
    const raw = JSON.stringify(merged, null, 2);
    const res = parseRules(raw);
    const base = parseCooldowns(s.scheduler?.["scheduler.cooldown_overrides"], res.ok ? res.groups : freshGroups());
    // 命名时段表(独立键):规则通过 window.profile 引用它。
    const groups: RuleGroups = { ...base, profiles: parseProfiles(s.scheduler?.["scheduler.window_profiles"]) };
    setRuleGroups(groups);
  }

  /**
   * 调度列表（2026-11 用户定案：整合成**一个列表**，用分隔占位符分段）。
   *
   * 结构：分隔 · P1 · 分隔 · P2 · 分隔 · P4 · 分隔 · 禁用
   *   - 分隔条既是**段标题**（高优先 / 次优先 / 低优先 / 禁用），也是**添加位**；
   *   - P3 不显示 —— 没有规则就是 P3（引擎里 P3 是基线档）；
   *   - 排序**完全靠拖动**：段内拖动改先后，拖到别的段即改优先级，拖出列表即删除。
   */
  function schedulerPanels(): React.JSX.Element[] {
    const out: React.JSX.Element[] = [];
    const segments: Array<{ key: TierKey; badge: string; title: string }> = [
      { key: "free", badge: "P1", title: "高优先" },
      { key: "expiry", badge: "P2", title: "次优先" },
      { key: "degrade", badge: "P4", title: "低优先" },
      { key: "disabled", badge: "禁用", title: "禁用" },
    ];
    const rows: React.JSX.Element[] = [];
    for (const seg of segments) {
      const list = tierList(seg.key);
      rows.push(
        <li
          key={`sep-${seg.key}`}
          className="sched-sep"
          onDragOver={(e) => onSegDragOver(seg.key, e)}
          onDrop={(e) => onSegDrop(seg.key, e)}
        >
          <span className="rowTag sched-sep-badge">{seg.badge}</span>
          <span className="sched-sep-title">{seg.title}</span>
          <span className="card-extra">{list.length} 条</span>
          <button type="button" className="rowBtn sched-sep-add" onClick={() => addTier(seg.key)}>
            ＋ 添加
          </button>
        </li>,
      );
      for (const [i, r] of list.entries()) {
        rows.push(
          <li
            key={`${seg.key}-${r.provider}-${r.model}-${i}`}
            className="schedRowOuter"
            data-tier={seg.key}
            onDragOver={(e) => onSegDragOver(seg.key, e)}
            onDrop={(e) => onSegDrop(seg.key, e)}
          >
            <RuleRow
              rule={r}
              profiles={ruleProfiles}
              providerOptions={providerOptions}
              modelOptions={modelOptionsFor(r.provider)}
              dragging={dragSrc !== null && dragSrc.tier === seg.key && dragSrc.index === i}
              dropBefore={dropTarget !== null && dropTarget.tier === seg.key && dropTarget.insertAt === i}
              onDragStart={(e) => onRuleDragStart(seg.key, i, e)}
              onDragEnd={onRuleDragEnd}
              onPatch={(patch) => patchTier(seg.key, i, patch)}
              onRemove={() => removeTier(seg.key, i)}
            />
          </li>,
        );
      }
      // 段内末位的落点标记(拖到该段最末)。
      if (dropTarget !== null && dropTarget.tier === seg.key && dropTarget.insertAt === list.length) {
        rows.push(<li key={`drop-${seg.key}`} className="dropMarker" aria-hidden="true" />);
      }
    }
    out.push(
      <section key="sched-list" className="card setting-card">
        <div className="card-head">
          <h2>调度优先级</h2>
          {/* 只保留**动态反馈**(拖出列表时警告);静态说明交给 ⠿ 的 title 悬浮提示。 */}
          {dragOutside ? <span className="chainHint chainHintDanger">松手即删除</span> : null}
        </div>
        <ul
          className={`rows sched-rows${dragOutside ? " schedRowsOutside" : ""}`}
          ref={(el) => {
            schedListRef.current = el;
            if (el === null) return;
            // 每段一个隐藏的「段容器」标记,供 bandsOf 按段取行。
            void el;
          }}
          onDragOver={(e) => {
            // 列表空白处也接受拖动:按指针落在哪段来决定。
            if (dragSrcRef.current === null) return;
            e.preventDefault();
          }}
        >
          {rows}
        </ul>
      </section>,
    );
    return out;
  }

  /**
   * 命名时段配置卡 —— **常展开**,一条时段可含多条子规则。
   *
   * 与「调度优先级」并列成两张主卡(而不是跟会话粘性、路由挤在一起),
   * 因为它是规则的直接依赖:规则行里的「时段」下拉选项就来自这里。
   */
  function profilesCard(): React.JSX.Element {
    const list = ruleGroups.profiles;
    return (
      <section key="profiles" className="card setting-card">
        <div className="card-head">
          <h2>时段配置</h2>
          <button type="button" className="btn btn-sm" onClick={addProfile}>
            ＋ 添加时段
          </button>
        </div>
        {list.length === 0 ? null : (
          <ul className="rows profileRows">
            {list.map((p) => (
              <ProfileCard
                key={p.id}
                profile={p}
                onPatch={(patch) => patchProfile(p.id, patch)}
                onRemove={() => removeProfile(p.id)}
              />
            ))}
          </ul>
        )}
      </section>
    );
  }

  /**
   * 「辅助请求路由」+ 会话粘性 + 压缩模式 —— 合成一张卡。
   *
   * 2026-11 用户定案:
   * - 压缩增强只剩「压缩模式」一个下拉,并进本卡(逻辑模型复用上面的「压缩摘要」);
   * - **不同的项目不分列**:每个字段一行,标签左、控件右,同一组横向铺开;
   * - 不再有子代理并发限制、不再有压缩启用开关/压缩模型/tiers。
   */
  function miscSchedCard(): React.JSX.Element | null {
    const routeSpecs = ROUTE_KEYS.map((k) => specOf(k)).filter((s): s is SettingSpec => s !== undefined);
    const modeSpec = specOf("compaction.promptMode");
    if (pinSecondsSpec === undefined && routeSpecs.length === 0 && modeSpec === undefined) return null;
    const names = logicalModels.map((m) => m.model).filter((m) => m !== "").sort();
    const labelOf = (name: string): string => {
      const hit = logicalModels.find((m) => m.model === name);
      return hit?.display_name && hit.display_name !== name ? `${hit.display_name}(${name})` : name;
    };
    return (
      <section key="misc" className="card setting-card">
        <div className="card-head">
          <h2>辅助请求路由</h2>
        </div>
        <div className="kv-grid kv-wide-grid">
          {/* 三条重路由车道 */}
          {routeSpecs.map((spec) => {
            const value = draft.route?.[spec.key] ?? "";
            // 历史值(库里配的、但当前逻辑模型列表里没有)也要留在选项里,
            // 否则下拉框会显示成第一项「不重路由」,用户一保存就把配置抹了。
            const options = value === "" || names.includes(value) ? names : [value, ...names];
            return (
              <React.Fragment key={spec.key}>
                <span className="k">{spec.label}</span>
                <span className="v">
                  <SettingsSelect
                    label={spec.label}
                    value={value}
                    busy={busy}
                    emptyLabel="不重路由"
                    options={options.map((name) => ({ value: name, label: labelOf(name) }))}
                    onChange={(next) => setValue("route", spec, next)}
                  />
                </span>
              </React.Fragment>
            );
          })}

          {/* 压缩模式(逻辑模型取自上面的「压缩摘要」) */}
          {modeSpec !== undefined ? field("compaction", modeSpec) : null}

          {/* 会话粘性 */}
          {pinSecondsSpec !== undefined ? field("scheduler", pinSecondsSpec) : null}
        </div>
      </section>
    );
  }

  /**
   * 冷却卡 —— 供应商级冷却覆盖 + 逻辑模型成员（冷却分钟），合成一张。
   *
   * 2026-11 用户定案:
   * - 样式参考调度卡（行式，但**没有拖动排序** —— 冷却顺序无意义）;
   * - `retry.logical_cooldown` 从重试卡移到这里（同为「失败后多久不选」语境）。
   */
  function cooldownCard(): React.JSX.Element {
    const g = ruleGroups;
    const memberSpec = specOf("retry.logical_cooldown");
    return (
      <section className="card setting-card">
        <div className="card-head">
          <h2>冷却</h2>
          <button type="button" className="btn btn-sm" onClick={addCooldown}>
            ＋ 添加供应商
          </button>
        </div>
        <ul className="rows sched-rows cooldownRows">
          {/* 逻辑模型成员（冷却分钟）—— 与供应商行**同构**(同一个 .rowCard + .ruleRowLine,
           * 同样带边框、同一列宽,只是没有拖动与删除)。
           * 2026-11 用户定案(参考图):标签本身是**带边框的框**(视觉上等同供应商
           * 下拉框那一格),单位「分钟」落在输入框右侧,与供应商行一致。 */}
          {memberSpec !== undefined ? (
            <li className="rowCard ruleRowCard">
              <div className="ruleRowLine">
                <span className="cooldownFieldLabel" title={memberSpec.label}>
                  {memberSpec.label}
                </span>
                <input
                  type="number"
                  min={memberSpec.min}
                  max={memberSpec.max}
                  className="input ruleField ruleNum"
                  title={`${memberSpec.label}(分钟)`}
                  value={draft[sectionOf(memberSpec)]?.[memberSpec.key] ?? ""}
                  disabled={busy}
                  onChange={(ev) => setValue(sectionOf(memberSpec), memberSpec, ev.target.value)}
                />
                <span className="ruleUnit">分钟</span>
              </div>
            </li>
          ) : null}
          {g.cooldown.map((r, i) => (
            <CooldownRuleRow
              key={i}
              rule={r}
              providerOptions={providerOptions}
              onPatch={(patch) => patchCooldown(i, patch)}
              onRemove={() => removeCooldown(i)}
            />
          ))}
        </ul>
      </section>
    );
  }

  /* ── 辅助请求路由(route.*)─────────────────────────────────────── */

  /**
   * 三张「车道」的字段键 —— 与 `src/reroute.ts` 的 `REROUTE_SETTING_KEYS` 逐字对应。
   *
   * 为什么单独开一张卡:这三个键 2026-11-14 之前只在 `SETTING_FIELDS` 里登记过、
   * 页面上**从来没有渲染入口**(`sectionCard` 只认 external_refresh / retry / ui),
   * 于是一个能改行为的功能变成了只能改库的死开关。
   */
  const ROUTE_KEYS = ["route.compact", "route.vision", "route.session_title"] as const;

  /** 单张设置卡(外部数据刷新 / 重试策略 / 界面 / 图片压缩)。 */
  function sectionCard(
    section: "gateway" | "external_refresh" | "retry" | "ui" | "image",
  ): React.JSX.Element | null {
    const specs = specsOf(section);
    if (specs.length === 0) return null;
    const meta = SECTION_TITLES[section];
    let body: React.JSX.Element;
    if (section === "retry") {
      body = (
        <div className="setting-groups">
          {/* 两个小节**两列并排**(用户 2026-11)。窄屏由 CSS 自动降为一列。 */}
          <div className="setting-group-cols">
            {retryGroups().map((grp) => (
              <div key={grp.title} className="setting-group">
                <div className="setting-group-title">{grp.title}</div>
                <div className="kv-grid">
                  {grp.fields.map((s) => field("retry", s))}
                </div>
              </div>
            ))}
          </div>
          {/* 可重试错误码 —— 标签左/输入框右**同一行**(用户 2026-11:不要分成两行);
              值较长,给它单独一个 .kv-grid,输入框用 .wideInput 撑满剩余宽度。 */}
          {codesField ? (
            <div className="kv-grid">{field("retry", codesField, true)}</div>
          ) : null}
          {chartBlock}
        </div>
      );
    } else if (section === "image") {
      // 图片压缩：字节值手算不友好，输入框右侧给等值 MiB 提示（存储单位不动）；
      // 引擎状态来自 getSettings().image_engine（后端探测 jimp，缓存 + 超时）。
      const engine = data?.image_engine ?? null;
      body = (
        <div className="setting-groups">
          <div className="kv-grid">
            {specs.map((s) => (
              <React.Fragment key={s.key}>{field("image", s)}</React.Fragment>
            ))}
          </div>
          <p className="hint">
            总量预算单位是字节：<code>6291456</code> ≈ 6 MiB，<code>8388608</code> ≈ 8 MiB（bili 直送闸门）。
          </p>
          {/* 运行时状态（用户 2026-12-01 定案）：宿主没给 jimp 时要当场可见，
              否则「压缩开着但没生效」只存在于日志里。
              用专用类而不是 .pill —— .pill 是 inline-block + nowrap，长中文会溢出。 */}
          {engine === null ? null : engine.available ? (
            <p className="image-engine-status is-ok" title={engine.engine ?? ""}>
              压缩引擎：可用（jimp）
            </p>
          ) : (
            <p className="image-engine-status is-warn" title={engine.error ?? ""}>
              压缩引擎不可用（当前宿主未提供 jimp），出站图片将原样发送
            </p>
          )}
        </div>
      );
    } else {
      body = (
        <div className="kv-grid">
          {specs.map((s) => field(section, s))}
        </div>
      );
    }
    return (
      <section key={section} id={section} className="card setting-card">
        <div className="card-head">
          <div>
            <h2>{meta.title}</h2>
            {SETTINGS_CARD_INTRO[section] ? <p className="setting-card-intro">{SETTINGS_CARD_INTRO[section]}</p> : null}
          </div>
          <span className="card-count-pill">{specs.length} 项</span>
        </div>
        {body}
      </section>
    );
  }

  /* ── 主渲染 ── */

  const chart = backoffChart(draft);
  const codesField = specOf("retry.codes");
  const pinSecondsSpec = specOf("scheduler.pin_seconds");

  // 退避曲线(随草稿实时重算,挂在 retry 卡内)
  const chartBlock = (
    <div className="ui-chart-wrap">
      <svg className="ui-chart" viewBox={`0 0 ${chart.W} ${chart.H}`}>
        {/* 纵轴:秒数刻度 + 网格线 */}
        <line className="ui-chart-yaxis" x1={chart.padL} y1={chart.padT} x2={chart.padL} y2={chart.y(0)} />
        {chart.yTicks.map((t) => (
          <g key={`y${t.v}`}>
            <line className="ui-chart-grid" x1={chart.padL} y1={t.y} x2={chart.W - chart.padR} y2={t.y} />
            <text className="ui-chart-label" x={chart.padL - 6} y={t.y} textAnchor="end" dominantBaseline="middle">
              {chart.fmtAxis(t.v)}
            </text>
          </g>
        ))}
        <line className="ui-chart-axis" x1={chart.padL} y1={chart.y(0)} x2={chart.W - chart.padR} y2={chart.y(0)} />
        {/* 抖动带:[raw*(1-j), raw],只向下 */}
        {chart.seq.map((v, i) => (
          <rect
            key={`band${i}`}
            className="ui-chart-band"
            x={chart.x(i) - chart.bandW / 2}
            y={chart.y(v)}
            width={chart.bandW}
            height={Math.max(0, chart.y(v * (1 - chart.jit)) - chart.y(v))}
          />
        ))}
        {/* 虚线竖标:逻辑模型档位 */}
        <line className="ui-chart-dash" x1={chart.dashX} y1={chart.padT} x2={chart.dashX} y2={chart.y(0)} />
        {/* 折线 + 圆点 */}
        <polyline className="ui-chart-line" points={chart.seq.map((v, i) => `${chart.x(i)},${chart.y(v)}`).join(" ")} />
        {chart.seq.map((v, i) => (
          <circle key={`dot${i}`} className="ui-chart-dot" cx={chart.x(i)} cy={chart.y(v)} r={4} />
        ))}
        {/* 档位刻度(值本身画在圆点上) */}
        {chart.seq.map((_v, i) => (
          <text key={`tick${i}`} className="ui-chart-tick" x={chart.x(i)} y={chart.H - 8} textAnchor="middle">
            {i + 1}
          </text>
        ))}
      </svg>
      <div className="ui-chart-text">
        <p>{chart.seqText}</p>
        <p>{chart.budgetKText}</p>
        <p>{chart.budgetMText}</p>
      </div>
    </div>
  );

  // ⚠️ 根节点**不要**再挂 `.content` —— `App.tsx` 的 `<main className="content">`
  // 已经提供了一层（padding 16/20/40 + max-width）。再套一层会让 padding 叠加成
  // 40px 左缩进，设置页的标题 / 导航 / 卡片就比模型页整体偏右 20px
  // （用户 2026-11 报的「边距不一致」）。
  return (
    <div className="settings-page">
      <h1 className="page-title">设置</h1>
      {busy ? <p className="hint">加载中…</p> : null}
      {err ? <p className="ov-err">{err}</p> : null}

      {data ? (
        <>
          {/* 二级导航:与「模型」页的 `.subtabs/.subtab` **同款** ——
              用户 2026-11 定案「统一子标题样式,不要用量统计的 usage-seg」。 */}
          <nav className="subtabs" role="tablist" aria-label="设置分类">
            {SETTINGS_TABS.map((t) => (
              <button
                key={t.key}
                type="button"
                role="tab"
                aria-selected={activeTab === t.key}
                className={`subtab${activeTab === t.key ? " on" : ""}`}
                onClick={() => setActiveTab(t.key)}
              >
                {t.label}
              </button>
            ))}
          </nav>

          <div className="settings-body">
            {/* 调度:选什么模型(优先级列表 / 时段配置 / 其它调度参数) */}
            {activeTab === "scheduler" ? (
              <>
                {schedulerPanels()}
                {profilesCard()}
                {miscSchedCard()}
              </>
            ) : null}
            {/* 策略:怎么请求(重试+退避 / 冷却 / 出站图片压缩) */}
            {activeTab === "policy" ? (
              <>
                {sectionCard("retry")}
                {cooldownCard()}
                {sectionCard("image")}
              </>
            ) : null}
            {/* 其他:原先的「集成 / 界面 / 系统」零散项合并到此 */}
            {activeTab === "misc" ? (
              <>
                {sectionCard("gateway")}
                {sectionCard("external_refresh")}
                {sectionCard("ui")}
                {/* 请求日志(独立端点,立即生效) */}
                {reqLog ? (
                  <section id="request-log" className="card setting-card">
                    <div className="card-head">
                      <h2>请求日志</h2>
                    </div>
                    <div className="kv-grid">
                      <span className="k">记录档位</span>
                      <span className="v">
                        <SettingsSelect
                          label="记录档位"
                          value={reqLog.content_mode}
                          busy={busy}
                          options={reqLog.content_modes.map((mode) => ({ value: mode.value, label: mode.label }))}
                          onChange={(next) => void saveReqLog(next as RequestLogContentMode)}
                        />
                      </span>
                      {/* 落盘位置:标签左 / 内容右,**同一行**(用户 2026-11:不要分行) */}
                      <span className="k">落盘位置</span>
                      <span className="v">
                        <span className="setting-key-row">
                          <code className="setting-key">{reqLog.path}</code>
                          <span className="pill">{reqLog.counters?.written ?? 0} 条</span>
                          <span className="pill">{reqLog.size_bytes} 字节</span>
                        </span>
                        {reqLog.last_error ? <span className="ov-err">上次记录失败:{reqLog.last_error}</span> : null}
                      </span>
                    </div>
                    {logMsg ? <p className="hint">{logMsg}</p> : null}
                  </section>
                ) : null}
                <section id="readonly" className="card setting-card">
                  <div className="card-head">
                    <h2>只读信息</h2>
                  </div>
                  <div className="kv-grid">
                    <span className="k">ONE_API_KEY</span>
                    <span className="v">
                      {data.master_key ? (
                        <span className="setting-key-row">
                          <code className="setting-key">{data.master_key}</code>
                          <button type="button" className="btn btn-sm" disabled={busy} onClick={() => void copyKey()}>
                            {keyCopied ? "已复制 ✓" : "复制"}
                          </button>
                        </span>
                      ) : (
                        <span className="ov-err">未设置</span>
                      )}
                    </span>
                  </div>
                </section>
              </>
            ) : null}
            {/* Bot:bot.* 键独立走 bot_setting 表(用户 m02265/m02331 定案)。 */}
            {activeTab === "bot" ? (
              botData ? (
                <div className="settings-body bot-settings">
                  {/* 机器人账号（用户 2026-12-01 定案）：dsh / yunzai 双机器人凭据并存，
                      各一组 appId+secret；secret 走 password + 显示切换 + 已配置状态。 */}
                  <section id="bot-accounts" className="card setting-card">
                    <div className="card-head"><h2>机器人账号</h2></div>
                    <div className="robot-accounts">
                      <div className="robot-account-card">
                        <div className="robot-account-head">
                          <h3>dsh 机器人（助理）</h3>
                          <span className={`pill${(botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`}>
                            {(botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? "已配置" : "未配置"}
                          </span>
                        </div>
                        <div className="kv-grid">
                          {botSpec("bot.channel.qqbot.appId") ? botField("bot.channel", botSpec("bot.channel.qqbot.appId")!) : null}
                          {botSecretField("bot.channel", "bot.channel.qqbot.secret", "粘贴 dsh 机器人 ClientSecret")}
                          {botSelectRow("bot.channel", "bot.channel.qqbot.persona", "聊天人设（default: 大肥鱼 deepseek-qq.md）", "（不注入）", personaOptions())}
                        </div>
                        {/* 群号 → group_openid 映射（用户 2026-12-01 定案）：官方群成员接口
                            只认 group_openid；查不到映射的群签到只发汇总不列成员。 */}
                        <div className="card-subhead"><h3>群号映射</h3></div>
                        <div className="kv-grid">
                          {botSpec("bot.channel.qqbot.groupMap") ? botField("bot.channel", botSpec("bot.channel.qqbot.groupMap")!) : null}
                        </div>
                        <p className="hint">
                          形如 <code>{'{"123456789":"A1B2C3D4..."}'}</code>；官方群成员接口按 group_openid
                          取成员，群号查不到映射时签到只发汇总不列成员。
                        </p>
                        {/* Markdown 回复开关（用户 2026-12-01 定案）：关闭=一律纯文本；
                            开启时上游拒绝 Markdown 会自动降级，页面不再另做提示。 */}
                        <div className="kv-grid">
                          {botSpec("bot.channel.qqbot.markdown") ? botField("bot.channel", botSpec("bot.channel.qqbot.markdown")!) : null}
                        </div>
                        <p className="hint">关闭后一律用纯文本发送；开启时若上游拒绝 Markdown 会自动降级为纯文本。</p>
                        <p className="hint">dsh 机器人只服务助理/超级助理模式；凭据缺失时该通道不连接。</p>
                      </div>
                      <div className="robot-account-card">
                        <div className="robot-account-head">
                          <h3>yunzai 机器人（聊天）</h3>
                          <span className={`pill${(botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`}>
                            {(botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? "已配置" : "未配置"}
                          </span>
                        </div>
                        <div className="kv-grid">
                          {botSpec("bot.mhy.qqbot.appId") ? botField("bot.mhy", botSpec("bot.mhy.qqbot.appId")!) : null}
                          {botSecretField("bot.mhy", "bot.mhy.qqbot.secret", "粘贴 yunzai 机器人 ClientSecret")}
                        </div>
                        <p className="hint">yunzai 机器人只服务聊天模式；聊天人设在下方 Yunzai 卡。</p>
                      </div>
                    </div>
                    {/* 本地聊天接口令牌（用户 2026-12-01 定案）：yunzai 侧调
                        POST /as-one/api/bot/chat 时带 x-as-one-bot-token；留空只放行 127.0.0.1。 */}
                    <div className="card-subhead"><h3>本地聊天接口</h3></div>
                    <div className="kv-grid">
                      {botSecretField("bot.api", "bot.api.token", "留空 = 只允许 127.0.0.1 调用")}
                    </div>
                    <p className="hint">
                      填了之后 yunzai 侧调用 <code>/as-one/api/bot/chat</code> 需带请求头{" "}
                      <code>x-as-one-bot-token</code>；不填则只允许 127.0.0.1 调用。
                    </p>
                  </section>
                  {/* Notification Targets：私聊 / 群聊多目标，bot.notify.targets 是唯一设置入口（m08493）。
                      旧单 QQ 键仅由后端兼容读取，不在这里显示或迁移。 */}
                  <section id="bot-notify" className="card setting-card">
                    <div className="card-head">
                      <h2>全局通知接收目标</h2>
                    </div>
                    <NotifyTargetsEditor
                      rows={notifyTargets}
                      onChange={setNotifyTargets}
                      busy={busy}
                      emptyHint="未配置目标；缺省私聊 3187192488。"
                    />
                    {notifyTargetsMsg ? <p className="hint">{notifyTargetsMsg}</p> : null}
                  </section>
                  {/* Yunzai：托管 + 签到 + 主人 + 独立通知目标 + 聊天人设/工作区（用户 2026-12-01 定案，
                      docs/bot-settings-page-impl.md「二」）。 */}
                  <section id="bot-yunzai" className="card setting-card">
                    <div className="card-head"><h2>Yunzai</h2></div>
                    <div className="kv-grid">
                      {botSpec("bot.mhy.master") ? botField("bot.mhy", botSpec("bot.mhy.master")!) : null}
                      {botSpecsOf("bot.mhy")
                        .filter((s) => !["bot.mhy.master", "bot.mhy.persona", "bot.mhy.workspace", "bot.mhy.notify.targets"].includes(s.key))
                        .map((s) => botField("bot.mhy", s))}
                      {botSpec("bot.mhy.workspace") ? botField("bot.mhy", botSpec("bot.mhy.workspace")!) : null}
                      {botSelectRow("bot.mhy", "bot.mhy.persona", "聊天人设（default: cyrene）", "（不注入）", personaOptions())}
                    </div>
                    <div className="card-subhead"><h3>通知接收目标（人+群）</h3></div>
                    <NotifyTargetsEditor
                      rows={mhyNotifyTargets}
                      onChange={setMhyNotifyTargets}
                      busy={busy}
                      emptyHint="未配置 Yunzai 独立目标；缺省回退上方全局目标。"
                    />
                    {mhyNotifyTargetsMsg ? <p className="hint">{mhyNotifyTargetsMsg}</p> : null}
                    <p className="hint">签到通知使用这里的目标；留空（无目标）则继承上方全局目标，显式删除后不再继承。</p>
                  </section>
                  {/* 模式说明（用户 2026-12-01 定案）：三种模式各一段说明；助理/超级助理只提供
                      「注入人设」开关（bot.mode.*.personaInject），不再选人设文件；
                      聊天人设按机器人账号各自配置（bot.channel.qqbot.persona / bot.mhy.persona）。 */}
                  <section id="bot-modes" className="card setting-card">
                    <div className="card-head"><h2>模式说明</h2></div>
                    <div className="kv-grid">
                      {botTextareaRow("bot.mode", "bot.mode.chat.desc", "聊天 · 说明")}
                      {botTextareaRow("bot.mode", "bot.mode.assistant.desc", "助理 · 说明")}
                      {botSpec("bot.mode.assistant.personaInject") ? botField("bot.mode", botSpec("bot.mode.assistant.personaInject")!) : null}
                      {botTextareaRow("bot.mode", "bot.mode.super.desc", "超级助理 · 说明")}
                      {botSpec("bot.mode.super.personaInject") ? botField("bot.mode", botSpec("bot.mode.super.personaInject")!) : null}
                    </div>
                    <p className="hint">说明文本会作为该模式的提示段注入投递；助理/超级助理只决定「是否注入人设」，聊天人设按机器人账号各自配置。</p>
                  </section>
                  {/* 提示音：总开关 + 事件→音效映射（用户 m04768 定案，bot_setting 键 bot.chime.*）
                      ⚠️ 本卡片标签带「（内置名或音频文件路径）」长说明，比常规标签长
                      得多；全局标签列 172px + nowrap 会让长标签横向溢出压到右侧
                      输入框（用户 m07563 报「提示音部分有元素重叠」，m08298 二次
                      报同型重叠：minmax(172px, max-content) 在 963px 页面仍压字）。
                      因此单独给 kv-grid 加 chime-grid 分数列布局：标签折行不叠字。 */}
                  <section id="bot-chime" className="card setting-card">
                    <div className="card-head"><h2>提示音</h2></div>
                    <div className="kv-grid chime-grid">
                      {botSpecsOf("bot.chime").map((s) => botField("bot.chime", s))}
                    </div>
                  </section>
                  {/* 文件库：人设卡 / 音频 / 模式说明，绑定行选择器与导入共用。 */}
                  <BotFileLibraryCard
                    files={botFiles}
                    message={botFilesMsg}
                    busy={busy}
                    onRefresh={(kind) => void refreshBotFiles(kind)}
                    onUpload={(kind, file) => { void handleBotFileUpload(kind, file); }}
                    onRename={(kind, oldName, newName) => void handleBotFileRename(kind, oldName, newName)}
                    onDelete={(kind, name) => void handleBotFileDelete(kind, name)}
                  />
                  {/* 会话绑定：bot-bindings.json 为唯一真源，面板编辑后整份写回。 */}
                  <section id="bot-bindings" className="card setting-card">
                    <div className="card-head"><h2>会话绑定</h2></div>
                    {bindings ? (
                      <div className="binding-editor">
                        {bindings.errors.length > 0 ? (
                          <div className="ui-err">{bindings.errors.join("；")}</div>
                        ) : null}
                        {bindingsDraft.length > 0 ? (
                          <ul className="binding-list">
                            {bindingsDraft.map((row, i) => (
                              <BindingRow
                                key={i}
                                row={row}
                                busy={busy}
                                onCreateSession={(result) => bindCurrentBinding(result.sessionId, row.route)}
                                onBound={() => setPendingBind(null)}
                                onPatch={(patch) => patchBinding(i, patch)}
                                onRemove={() => removeBinding(i)}
                              />
                            ))}
                          </ul>
                        ) : (
                          <div className="hint">暂无绑定。添加后私聊 / 群聊才会路由到 DSH 会话。</div>
                        )}
                        <div className="binding-actions">
                          <button type="button" className="secondaryButton" disabled={busy} onClick={addBinding}>
                            添加绑定
                          </button>
                          <button
                            type="button"
                            className="primaryButton"
                            disabled={busy || bindingsDraft.length === 0}
                            onClick={() => void saveBindings()}
                          >
                            保存绑定表
                          </button>
                          {pendingBind ? (
                            <button
                              type="button"
                              className="secondaryButton"
                              disabled={busy}
                              title={`重试绑定真实会话 ${pendingBind.sessionId}`}
                              onClick={() => { void bindCurrentBinding(pendingBind.sessionId, pendingBind.route); }}
                            >
                              重试绑定
                            </button>
                          ) : null}
                          {bindingsMsg ? <span className="setting-savebar-msg" title={bindingsMsg}>{bindingsMsg}</span> : null}
                        </div>
                      </div>
                    ) : (
                      <div className="hint">绑定表读取中…</div>
                    )}
                  </section>
                  {/* 人设注入（用户 m05438 定案，m07761 简化为只留路径，
                      m08677 明确不提供内容预览框）：内容存文件，路径空 = 不注入；
                      chat 档投递前由 bot-persona 行拼人设段落。不在面板拉文件内容，
                      避免多一份旁路真源（AGENTS.md:76「所有状态从 as-one.db 读写」）。
                      ⚠️ 标签「人设 · 文件路径（空 = 不注入；相对路径按 ~/.as-one/ 解析）」
                      很长，固定标签列 + nowrap 会横向溢出压右侧输入框（用户 m07743、
                      m08298 报重叠），因此单独加 persona-grid 分数列布局（标签折行不叠字）。 */}
                  <section id="bot-persona" className="card setting-card">
                    <div className="card-head"><h2>人设</h2></div>
                    <div className="kv-grid persona-grid">
                      {botSpecsOf("bot.persona").map((s) => botField("bot.persona", s))}
                    </div>
                  </section>
                </div>
              ) : null
            ) : null}
          </div>

          {/* 底部保存栏:静态 footer,不遮挡卡片(复用全站按钮)。 */}
          <div className="setting-savebar">
            <span className="setting-savebar-count">
              {totalChanged() > 0 ? (
                <>
                  <span className="setting-savebar-dot" />
                  {totalChanged()} 项未保存
                </>
              ) : (
                "没有未保存的改动"
              )}
              {botTotalChanged() > 0 ? (
                <>
                  {" · "}
                  <span className="setting-savebar-dot" />
                  {botTotalChanged()} 项 Bot 未保存
                </>
              ) : null}
            </span>
            {msg ? <span className="setting-savebar-msg">{msg}</span> : null}
            <span className="setting-savebar-btns">
              <button type="button" className="secondaryButton" disabled={busy} onClick={discard}>
                放弃改动
              </button>
              {/* Bot 设置页保存文案按用户 2026-12-01 定案改为「保存本页设置」；
                  Qoder 手动到期已改在 P2 调度优先级页配置，不再需要调度页双按钮。 */}
              {activeTab === "bot" ? (
                <button
                  type="button"
                  className="primaryButton"
                  disabled={busy || botTotalChanged() === 0}
                  onClick={() => void saveBot()}
                >
                  保存本页设置
                </button>
              ) : (
                <button
                  type="button"
                  className="primaryButton"
                  disabled={busy || totalChanged() === 0}
                  onClick={() => void save()}
                >
                  保存设置
                </button>
              )}
            </span>
          </div>
        </>
      ) : null}
    </div>
  );
}
