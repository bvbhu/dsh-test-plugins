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
// 子代理映射卡左列两级选择（父会话模型 = Provider + Model）的纯函数。
import {
  changeMapModel,
  changeMapProvider,
  findHalfFromRow,
  mapModelOptions,
  mapProviderOptions,
  splitMapFrom,
} from "./model-map-row.js";
import { moveItemTo, insertIndexAt, outsideRect } from "../components/logical-model-dnd.js";
import { sanitizeBoundedInt, BOT_SETTING_FIELDS } from "../../panel/constants.js";
import { SettingsSelect, SuggestionInput } from "../components/SettingsSelect.js";
import { PopoverField } from "../components/PopoverField.js";
import { BotFileLibraryCard } from "../components/BotBindingTools.js";
import type {
  BotBindingsRead,
  BotFileEntry,
  BotFileKind,
  BotSettingsRead,
  BotSessionMode,
  BotTargetList,
  BotWorkspaceEntry,
  CommandPanelStateRead,
  CommandPanelSyncRead,
  DeploymentItem,
  LogicalModelGroup,
  RequestLogContentMode,
  RequestLogStatus,
  SettingSpec,
  SettingsRead,
} from "../api";
// task-38 签到候选契约走共享转出（compact-fix 在 panel/types.ts 定义），
// 与 rendererApi 的薄封装对齐，不重复声明。
import type { BotSigninCandidateAccountsRead } from "../types";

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


/* 通知接收目标编辑器（人+群）已随全局/Yunzai 两张卡一起下线（用户 2026-12-01
   EditHere 标注 8/3）。bot.notify.targets 与 bot.mhy.notify.targets 仍是后端真源，
   改由 QQ `/绑定` 命令自动登记，页面不再有编辑入口。 */

/** 密钥输入框（恒为 password 型）—— 机器人账号卡专用。
 *  用户 2026-12-01 定案（EditHere 标注 10/11）：移除「显示」按钮，页面不再有任何
 *  明文回显路径；替换密钥直接覆盖输入框内容即可。 */
function SecretInput(props: {
  value: string;
  busy?: boolean;
  placeholder: string;
  onChange: (value: string) => void;
}): React.JSX.Element {
  return (
    <input
      className="input"
      type="password"
      autoComplete="off"
      spellCheck={false}
      value={props.value}
      disabled={props.busy}
      placeholder={props.placeholder}
      onChange={(ev) => props.onChange(ev.target.value)}
    />
  );
}

/** 绑定行草稿：personaPath / modePromptPath 在绑定级独立保存，
 *  这里用 UI 局部别名避免并行开发时对 panel/** 的重复声明。 */
type BindingDraftRow = BotBindingsRead["bindings"][number] & {
  personaPath?: string;
  modePromptPath?: string;
};

/** 一条绑定：目标/会话只读，**模式可编辑**（用户 2026-12-01 定案 batch5 §E1）。
 *  绑定关系本身由聊天指令（`/绑定`）维护；页面能改的只有模式这一格，
 *  改动先落草稿、点「保存绑定」才整表写回 bot-bindings.json（沿用既有保存路径）。 */
function BindingRow(props: {
  row: BindingDraftRow;
  /** 会话标题（任务 B）：由 loadSessionTitles 经 searchBotSessions 补全，取不到为空串。 */
  sessionTitle?: string;
  onUnbind: (row: BindingDraftRow) => void;
  onModeChange: (row: BindingDraftRow, mode: BindingDraftRow["mode"]) => void;
  onCopyError?: (message: string) => void;
}): React.JSX.Element {
  const row = props.row;
  // 昵称投影（用户 2026-12-02 23:24 定案）：后端下发 target_label（昵称优先、
  // 回落短标识；查不到为空串）。空串/缺失 → 「—」，不显示问号占位。
  const rawTargetLabel = (row.target_label ?? "").trim();
  const targetLabel = rawTargetLabel !== "" ? rawTargetLabel : "—";
  const session = row.session.trim();
  // 长 id 收敛为前 8 位 + …；完整值放 title 属性，复制按钮复制原值。
  const shortSession = session === "" ? "" : session.length > 8 ? `${session.slice(0, 8)}…` : session;
  const title = session === "" ? "" : (props.sessionTitle ?? "");
  const modeLabel =
    row.mode === "chat" ? "聊天" : row.mode === "group-assistant" ? "助理" : "超级助理";
  return (
    <li className="binding-row binding-row-readonly">
      <div className="binding-readonly-grid">
        <div className="binding-readonly-cell">
          <span className="binding-readonly-label">目标</span>
          <div className="binding-readonly-value-row">
            <span className="binding-readonly-value" title={row.route}>
              {targetLabel}
            </span>
            <CopyButton value={row.route} onError={props.onCopyError} />
          </div>
        </div>
        <div className="binding-readonly-cell">
          <span className="binding-readonly-label">会话</span>
          <div className="binding-readonly-value-row">
            <span className="binding-readonly-value" title={row.session}>
              {session === "" ? "（静默，不路由）" : title !== "" ? title : shortSession}
            </span>
            {session !== "" ? <CopyButton value={session} onError={props.onCopyError} /> : null}
            {title !== "" && session !== "" ? (
              <span className="binding-readonly-secondary" title={row.session}>
                {shortSession}
              </span>
            ) : null}
          </div>
        </div>
        <div className="binding-readonly-cell">
          <span className="binding-readonly-label">模式</span>
          <span className="binding-mode-select">
            <SettingsSelect
              label="模式"
              value={row.mode}
              busy={false}
              popoverClassName="bot-popover"
              emptyLabel={modeLabel}
              options={BINDING_MODE_OPTIONS}
              onChange={(next) => props.onModeChange(row, next as BindingDraftRow["mode"])}
            />
          </span>
        </div>
      </div>
      {/* 解除绑定只移除该 route 的绑定行，不动会话本身（用户 2026-12-01 追加需求 m06908）。 */}
      <button type="button" className="rowBtn danger binding-unbind" onClick={() => props.onUnbind(row)}>
        解除绑定
      </button>
    </li>
  );
}

/** 绑定模式下拉键值（batch5 §E1：聊天/助理/超级助理）。 */
const BINDING_MODE_OPTIONS: Array<{ value: string; label: string }> = [
  { value: "chat", label: "聊天" },
  { value: "group-assistant", label: "助理" },
  { value: "personal-assistant", label: "超级助理" },
];

/** 复制小按钮（任务 B，lead m09058）：navigator.clipboard 优先，失败降级
 *  document.execCommand；成功后 1.2 秒内按钮文案变「已复制」。
 *  静止文案统一为「复制id」（用户 2026-12-03 07:56 明确要求）——复制的确实是
 *  完整 id/值（完整 route、sessionId、openid、master_key），按钮文案说清「id」。 */
function CopyButton(props: { value: string; onError?: (message: string) => void }): React.JSX.Element {
  const [copied, setCopied] = React.useState(false);
  const timerRef = React.useRef<number | undefined>(undefined);
  async function copy(): Promise<void> {
    const value = props.value;
    let ok = false;
    try {
      await navigator.clipboard.writeText(value);
      ok = true;
    } catch {
      try {
        const area = document.createElement("textarea");
        area.value = value;
        area.style.position = "fixed";
        area.style.opacity = "0";
        document.body.appendChild(area);
        area.select();
        ok = document.execCommand("copy");
        document.body.removeChild(area);
      } catch {
        ok = false;
      }
    }
    if (ok) {
      setCopied(true);
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
      timerRef.current = window.setTimeout(() => setCopied(false), 1200);
    } else {
      props.onError?.("复制失败：浏览器拒绝了剪贴板访问");
    }
  }
  React.useEffect(
    () => () => {
      if (timerRef.current !== undefined) window.clearTimeout(timerRef.current);
    },
    [],
  );
  return (
    <button
      type="button"
      className={copied ? "copy-btn is-copied" : "copy-btn"}
      title="复制完整 id"
      onClick={() => void copy()}
    >
      {copied ? "已复制" : "复制id"}
    </button>
  );
}

/**
 * QQ 指令面板同步区（task-80 / 用户 m20069 定案「加按钮 + 开关」）：
 * 只读状态（开关/绑定表指纹/将会写入的元素预览）+「同步指令面板」按钮。
 * 平台写接口 10 QPM 且并发会报 40030009，同步只由按钮触发，默认路径不发
 * 任何写请求；开关切换后重拉只读状态；失败如实显示后端原文，不吞不假成功。
 */
function CommandPanelSyncSection(props: { enabled: boolean }): React.JSX.Element {
  const [state, setState] = React.useState<CommandPanelStateRead | null>(null);
  const [syncing, setSyncing] = React.useState(false);
  const [results, setResults] = React.useState<CommandPanelSyncRead | null>(null);
  const [syncMsg, setSyncMsg] = React.useState("");

  async function loadState(): Promise<void> {
    try {
      setState(await rendererApi.commandPanelState());
    } catch {
      setState({ ok: false, error: "读取指令面板状态失败" });
    }
  }

  React.useEffect(() => {
    void loadState();
  }, [props.enabled]);

  async function syncNow(): Promise<void> {
    setSyncing(true);
    setSyncMsg("");
    try {
      const r = await rendererApi.syncCommandPanel();
      if (r.ok) {
        setResults(r);
        void loadState();
      } else {
        setResults(null);
        setSyncMsg(r.error || "同步失败");
      }
    } catch (err) {
      setResults(null);
      setSyncMsg(`同步请求失败：${err instanceof Error ? err.message : String(err)}`);
    } finally {
      setSyncing(false);
    }
  }

  const scopeLabel = (scope: "c2c" | "group"): string =>
    scope === "c2c" ? "单聊" : "群聊";
  return (
    <div className="command-panel-sync">
      <p className="setting-card-intro">
        {state === null
          ? "读取中…"
          : state.ok
            ? `指令面板同步：${state.enabled ? "已开启" : "已关闭"} · 当前绑定 ${state.bindings} 条 · 将写入 ${state.items} 项`
            : `读取失败：${state.error}`}
        {state !== null && state.ok && state.fingerprint !== ""
          ? `（绑定表指纹 ${state.fingerprint}）`
          : ""}
      </p>
      <div className="command-panel-actions">
        <button
          type="button"
          className="primary"
          disabled={syncing || !state?.ok}
          onClick={() => void syncNow()}
        >
          {syncing ? "同步中…" : "同步指令面板"}
        </button>
      </div>
      {syncMsg !== "" ? (
        <p className="ui-err command-panel-msg">{syncMsg}</p>
      ) : null}
      {results !== null && results.ok
        ? results.results.map((r, i) => (
            <p
              key={i}
              className={
                r.status === "failed" ? "ui-err command-panel-result" : "command-panel-result"
              }
            >
              {scopeLabel(r.scope)}：
              {r.status === "updated"
                ? `已更新（${r.items} 项）`
                : r.status === "unchanged"
                  ? "无变化"
                  : `失败 — ${r.error || "未知错误"}`}
            </p>
          ))
        : null}
    </div>
  );
}

/** 通知接收目标只读投影（batch5 §F）：解析 bot.notify.targets JSON，坏值按空列表。 */
function parseNotifyTargetsDisplay(raw: string): Array<{ kind: "private" | "group"; id: string }> {
  const text = String(raw ?? "").trim();
  if (text === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!Array.isArray(parsed)) return [];
  const out: Array<{ kind: "private" | "group"; id: string }> = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { kind?: unknown; id?: unknown };
    const id = typeof rec.id === "string" ? rec.id.trim() : typeof rec.id === "number" ? String(rec.id) : "";
    if (id === "") continue;
    out.push({ kind: rec.kind === "group" ? "group" : "private", id });
  }
  return out;
}

/** 说明首行摘要（模式说明卡片态用）：取第一行、去首尾空白，超 40 字省略。 */
function firstLineSummary(s: string): string {
  const line = s.trim().split("\n")[0]?.trim() ?? "";
  if (line.length > 40) return `${line.slice(0, 40)}…`;
  return line;
}

/** 模式说明卡的一行（批 3，round-004 页 3「弹出面板」）：模式名 + 说明首行摘要
 *  + 注入人设状态 + 右侧「编辑」入口；点编辑弹出 portal 面板编辑全文。 */
function ModeRow(props: {
  name: string;
  desc: string;
  injectOn: boolean | null;
  onEdit: (ref: React.RefObject<HTMLButtonElement>) => void;
}): React.JSX.Element {
  const anchorRef = React.useRef<HTMLButtonElement>(null);
  const summary = firstLineSummary(props.desc);
  return (
    <div className="modes-row">
      <span className="modes-name">{props.name}</span>
      <span className="modes-summary">
        {summary ? summary : <span className="modes-placeholder">未填写</span>}
      </span>
      <span className="modes-inject">
        {props.injectOn === null ? "—" : props.injectOn ? "注入人设：开" : "注入人设：关"}
      </span>
      <button type="button" className="rowBtn modes-edit" ref={anchorRef} onClick={() => props.onEdit(anchorRef)}>
        编辑
      </button>
    </div>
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

  // 会话绑定表（bot-bindings.json 唯一真源）。用户 2026-12-01 批 2 定案：页面改只读，
  // 绑定关系由聊天指令维护；这里只读取 + 展示，不再有草稿编辑与整表写回。
  const [bindings, setBindings] = React.useState<BotBindingsRead | null>(null);
  const [bindingsDraft, setBindingsDraft] = React.useState<BindingDraftRow[]>([]);
  const [bindingsMsg, setBindingsMsg] = React.useState("");
  // 新增绑定（lead m10128 / 用户 2026-12-03 定案）：面板内直接建 route → 会话 + 档位
  // 的绑定，不再依赖 QQ `/绑定` 指令。目标来自 listBotTargets()（昵称显示），
  // 返回空/失败降级手工输入 openid；会话二选一（选已有 / 新建走 createAndBindBotSession）。
  const [newBindingOpen, setAddBindingOpen] = React.useState(false);
  const [targetList, setTargetList] = React.useState<BotTargetList | null>(null);
  const [targetsLoading, setTargetsLoading] = React.useState(false);
  const [addTargetKind, setAddTargetKind] = React.useState<"private" | "group">("private");
  const [addTargetId, setAddTargetId] = React.useState("");
  const [addTargetManual, setAddTargetManual] = React.useState(false);
  const [addSessionSource, setAddSessionSource] = React.useState<"existing" | "new">("existing");
  const [existingSessions, setExistingSessions] = React.useState<Array<{ id: string; title: string; workspace: string }>>([]);
  const [existingQuery, setExistingQuery] = React.useState("");
  const [existingSessionId, setExistingSessionId] = React.useState("");
  const [newTitle, setNewTitle] = React.useState("");
  const [newLocationKind, setNewLocationKind] = React.useState<"workspace" | "cwd">("cwd");
  const [newPath, setNewPath] = React.useState("");
  const [workspaces, setWorkspaces] = React.useState<BotWorkspaceEntry[]>([]);
  const [addMode, setAddMode] = React.useState<BotSessionMode>("chat");
  const [creating, setCreating] = React.useState(false);
  const [newBindingMsg, setAddBindingMsg] = React.useState("");
  // 昵称刷新（用户 2026-12-02 23:24 定案）：refreshBotIdentities 强制回查已知
  // openid，10 QPS 串行限速，目标多时会慢；进行中禁用按钮，不加超时放弃。
  const [identityRefreshing, setIdentityRefreshing] = React.useState(false);
  const [identityMsg, setIdentityMsg] = React.useState("");
  // 任务 B（lead m09058）：绑定会话标题缓存（session id → title），由 searchBotSessions 补全。
  const [sessionTitles, setSessionTitles] = React.useState<Record<string, string>>({});
  // 自动签到名单（用户 m17546 / task-57 重设计）：平铺全部账号，每行一个
  // 「自动签到」开关（初值 = 后端 enabled）+「删除账号」危险按钮；开关只改
  // 本地草稿，仍需点「保存名单」落盘（写 signin-ltuids.json）。
  const [signinCandidates, setSigninCandidates] = React.useState<BotSigninCandidateAccountsRead | null>(null);
  /** 开关本地草稿：ltuid → 是否自动签到。加载候选时按 enabled 初始化。 */
  const [signinEnabledDraft, setSigninEnabledDraft] = React.useState<Record<string, boolean>>({});
  /** 手输添加的 ltuid（后端候选里没有；保存时并入名单）。 */
  const [signinManualRows, setSigninManualRows] = React.useState<string[]>([]);
  const [signinMsg, setSigninMsg] = React.useState("");
  /** 新增 ltuid 输入框（用户 2026-12-02 定案：名单改为数据文件 + 面板可编辑）。 */
  const [signinDraft, setSigninDraft] = React.useState("");
  // 文件库（persona / audio / prompt），文件库卡共用。
  const [botFiles, setBotFiles] = React.useState<Record<BotFileKind, BotFileEntry[]>>({
    persona: [],
    audio: [],
    prompt: [],
  });
  const [botFilesMsg, setBotFilesMsg] = React.useState("");
  // 通知接收目标编辑器已从设置页下线（用户 2026-12-01 EditHere 标注 8/3：全局卡
  // 「整体移除」、Yunzai 子块「暂时移除，因为做不了」）。bot.notify.targets /
  // bot.mhy.notify.targets 仍是后端真源，改由 QQ `/绑定` 命令自动登记，页面不再
  // 提供入口，也不再提交这两个键。
  // 模式说明编辑面板（批 3，round-004 页 3「能否设计为弹出面板」）：卡片态每模式一行，
  // 点「编辑」弹出 portal 面板；edit 为 null 即收起。保存才写回 botDraft，取消丢弃。
  const [modeEdit, setModeEdit] = React.useState<null | {
    anchor: React.RefObject<HTMLButtonElement>;
    chat: string;
    assistant: string;
    super: string;
    assistantInject: boolean;
    superInject: boolean;
  }>(null);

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

  /** 自动签到时间显示值（批 3 合并两项，round-004 标注 2）：启用时取 signin.time，
   *  关闭时空串 —— 页面只暴露一个文本项，enabled 由保存时前端推导写回。 */
  function signinTimeDisplay(d: Record<string, Record<string, string>>): string {
    const enabled = d["bot.mhy"]?.["bot.mhy.signin.enabled"];
    const time = d["bot.mhy"]?.["bot.mhy.signin.time"] ?? "";
    return enabled === "true" || enabled === "1" ? time : "";
  }

  /** bot 密钥行（password + 已配置状态）—— 机器人账号卡专用。
   *  `showStatus=false` 时只渲染标签与输入框（本地聊天接口令牌那一行，标注 5 后半句
   *  要求删掉「已配置/未配置」灰字）。 */
  function botSecretField(section: string, key: string, placeholder: string, showStatus = true): React.JSX.Element | null {
    const spec = botSpec(key);
    if (!spec) return null;
    const value = botDraft[section]?.[key] ?? "";
    const configured = value.trim() !== "";
    return (
      <React.Fragment key={key}>
        <span className="k">
          {spec.label}
          {showStatus ? <span className={`pill${configured ? " ok" : ""}`}>{configured ? "已配置" : "未配置"}</span> : null}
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

  /** 会话标题补全（任务 B，lead m09058）：绑定只读返回没有 title 字段，用既有
   *  searchBotSessions 按 session id 精确匹配补全（纯前端调用，不新增数据层方法）。 */
  async function loadSessionTitles(rows: BindingDraftRow[]): Promise<void> {
    const ids = Array.from(new Set(rows.map((r) => r.session.trim()).filter((s) => s !== "")));
    if (ids.length === 0) {
      setSessionTitles({});
      return;
    }
    const lists = await Promise.all(
      ids.map((id) => rendererApi.searchBotSessions(id).catch(() => [] as Array<{ id: string; title: string; workspace: string }>)),
    );
    const next: Record<string, string> = {};
    ids.forEach((id, i) => {
      const hit = lists[i]?.find((s) => s.id === id);
      if (hit && hit.title.trim() !== "") next[id] = hit.title.trim();
    });
    setSessionTitles(next);
  }

  /** 绑定表读取（只读展示；失败只在卡内提示）。用户 2026-12-01 批 2 定案：
   *  4 条 UI 测试草稿保留（绑定区仍要先能看到行长什么样），但它们只进本地草稿、
   *  页面已无保存入口，因此不会再落盘。 */
  async function loadBindings(): Promise<void> {
    try {
      const r = await rendererApi.getBotBindings();
      setBindings(r);
      if (r.bindings.length > 0) {
        const realRows = r.bindings.map((b) => ({ ...b, wakeWords: [...b.wakeWords] }) as BindingDraftRow);
        setBindingsDraft(realRows);
        setBindingsMsg("");
        void loadSessionTitles(realRows);
        return;
      }
      // 用户 2026-12-01 定案：绑定区重做前先填 3–4 条测试数据供查看。
      // 只进 UI 草稿（未写 bot-bindings.json）；页面已只读，不会再保存。
      const samples: BindingDraftRow[] = [
        { route: "private:10001", session: "", mode: "chat", wakeWords: [], schedule: null },
        { route: "group:20002", session: "", mode: "chat", wakeWords: [], schedule: null },
        { route: "private:10003", session: "", mode: "personal-assistant", wakeWords: [], schedule: null },
        { route: "group:20004", session: "", mode: "group-assistant", wakeWords: [], schedule: null },
      ];
      setBindingsDraft(samples);
      setBindingsMsg("以下为 4 条测试绑定（仅界面示例，未写入 bot-bindings.json）。");
    } catch (e) {
      setBindingsMsg(`读取绑定表失败:${errText(e)}`);
    }
  }

  /** 解除绑定（用户 2026-12-01 追加需求 m06908）：按 route 移除该行后整表写回
   *  bot-bindings.json（服务端复用 normalizeBinding 校验）。这是页面恢复的唯一写路径；
   *  新增绑定仍只由 QQ `/绑定` 指令做，页面侧的行级增改入口一律不恢复。
   *  会话本身不删除，仅解除「路由 → 会话」的映射。 */
  async function unbindBinding(row: BindingDraftRow): Promise<void> {
    if (!window.confirm(`解除绑定「${row.route}」？\n该路由将不再路由任何消息（会话本身不会被删除）。`)) return;
    const next = bindingsDraft.filter((b) => b.route !== row.route);
    setBindingsDraft(next);
    try {
      const r = await rendererApi.saveBotBindings(next);
      if (!r.ok) throw new Error(r.message || "解除失败");
      await loadBindings();
      setBindingsMsg(`已解除「${row.route}」`);
    } catch (e) {
      await loadBindings();
      setBindingsMsg(`解除失败:${errText(e)}`);
    }
  }

  /** 绑定模式改动只落草稿（batch5 §E1）：点「保存绑定」才整表写回。 */
  function setBindingMode(row: BindingDraftRow, mode: BindingDraftRow["mode"]): void {
    setBindingsDraft((rows) => rows.map((b) => (b.route === row.route ? { ...b, mode } : b)));
  }

  /** 整表写回绑定草稿（只暴露模式这一格的编辑；新增仍走 QQ `/绑定` 指令）。 */
  async function saveBindingModes(): Promise<void> {
    if (!bindings) {
      setBindingsMsg("绑定表尚未读取，无法保存");
      return;
    }
    const samples = bindings.bindings.length === 0;
    if (samples) {
      setBindingsMsg("暂无真实绑定（当前 4 行为界面示例），没有可保存的改动");
      return;
    }
    try {
      const r = await rendererApi.saveBotBindings(bindingsDraft);
      if (!r.ok) throw new Error(r.message || "保存失败");
      await loadBindings();
      setBindingsMsg(r.message || "已保存绑定模式");
    } catch (e) {
      setBindingsMsg(`保存失败:${errText(e)}`);
    }
  }

  /** 新增绑定（lead m10128）：打开内联表单即拉 SL 好友/群列表 + 工作区列表；
   *  两者任一失败都不阻塞表单（目标降级手输、工作区列表为空时只能选 cwd）。 */
  async function loadNewBindingData(): Promise<void> {
    setTargetsLoading(true);
    try {
      const [targets, ws] = await Promise.all([rendererApi.listBotTargets(), rendererApi.listBotWorkspaces()]);
      setTargetList(targets);
      setWorkspaces(ws);
    } catch (e) {
      setTargetList(null);
      setAddBindingMsg(`读取 SL 列表失败:${errText(e)}（目标可手工填写 openid）`);
    } finally {
      setTargetsLoading(false);
    }
  }

  function openNewBinding(): void {
    setAddBindingOpen(true);
    setAddBindingMsg("");
    setAddTargetId("");
    setAddTargetManual(false);
    setAddSessionSource("existing");
    setExistingSessions([]);
    setExistingQuery("");
    setExistingSessionId("");
    setNewTitle("");
    setNewPath("");
    setAddMode("chat");
    void loadNewBindingData();
  }

  function closeAddBinding(): void {
    setAddBindingOpen(false);
    setAddBindingMsg("");
  }

  /** 已有会话搜索：searchBotSessions 空 query 返回空（src/bot-bindings.ts:631），
   *  必须先输关键词再搜；结果进下拉供选择。 */
  async function searchExistingSessions(): Promise<void> {
    const q = existingQuery.trim();
    if (q === "") {
      setExistingSessions([]);
      setExistingSessionId("");
      setAddBindingMsg("请先输入会话标题或 ID 关键词");
      return;
    }
    try {
      const rows = await rendererApi.searchBotSessions(q);
      setExistingSessions(rows);
      setExistingSessionId("");
      if (rows.length === 0) setAddBindingMsg("没有匹配的会话（标题/ID 子串）");
    } catch (e) {
      setExistingSessions([]);
      setAddBindingMsg(`搜索会话失败:${errText(e)}`);
    }
  }

  /** 新增绑定保存：选已有会话走 bindBotSession（只绑定不建会话）；新建走
   *  createAndBindBotSession（创建 + 原子绑定当前 route）。后端 error 原文透出。 */
  async function submitNewBinding(): Promise<void> {
    const id = addTargetId.trim();
    const route = addTargetKind === "private" ? `private:${id}` : `group:${id}`;
    if (!/^(private|group):.+$/.test(route)) {
      setAddBindingMsg("请选择或填写目标 openid（好友/群）");
      return;
    }
    if (addSessionSource === "existing" && existingSessionId.trim() === "") {
      setAddBindingMsg("请选择已有会话");
      return;
    }
    if (addSessionSource === "new" && newPath.trim() === "") {
      setAddBindingMsg("请填写会话位置（已有目录）");
      return;
    }
    const binding = { route, mode: addMode };
    setCreating(true);
    setAddBindingMsg("");
    try {
      let r;
      if (addSessionSource === "existing") {
        r = await rendererApi.bindBotSession({ sessionId: existingSessionId.trim(), binding, route });
      } else {
        r = await rendererApi.createAndBindBotSession({
          title: newTitle.trim() || undefined,
          mode: addMode,
          location: { kind: newLocationKind, path: newPath.trim() },
          binding,
          route,
        });
      }
      if (!r.ok) {
        // 两条写路径返回形状不同（ApiResult.message / BotSessionCreateResult.error），
        // 后端原文一律透出，不吞。
        const detail = ("error" in r ? r.error : undefined) || ("message" in r ? r.message : undefined) || "新增绑定失败";
        throw new Error(String(detail));
      }
      setAddBindingMsg(
        r.warning ? `已创建会话（标题未生效）:${r.warning}；绑定「${route}」` : `已新增绑定「${route}」`,
      );
      await loadBindings();
      closeAddBinding();
    } catch (e) {
      // 后端 error 原文不吞（保存失败/位置校验失败/绑定表读取失败都在 message 里）。
      setAddBindingMsg(`新增绑定失败:${errText(e)}`);
    } finally {
      setCreating(false);
    }
  }

  /** 文件库读取（单类型失败不阻塞其它类型；task-15 绑定选择器依赖）。 */  async function refreshBotFiles(kind: BotFileKind): Promise<void> {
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

  /** 签到账号列表读取（task-57）：打开页面自动加载全部账号；失败只在卡内提示，
   *  不影响手输添加。开关草稿按后端 enabled 初始化。 */
  async function loadSigninCandidates(): Promise<void> {
    try {
      const r = await rendererApi.getBotSigninCandidateAccounts();
      setSigninCandidates(r);
      const draft: Record<string, boolean> = {};
      for (const a of r.accounts) draft[a.ltuid] = a.enabled;
      setSigninEnabledDraft(draft);
      if (r.error) setSigninMsg(r.error);
    } catch (e) {
      setSigninCandidates(null);
      setSigninMsg(`读取签到账号列表失败:${errText(e)}`);
    }
  }

  /** 保存自动签到名单（用户 2026-12-02 定案：写数据文件，sign-all.mjs 直接读）：
   *  开关草稿里为 true 的 ltuid（候选 + 手输）排序后落盘，仍不自动保存。 */
  async function saveSigninLtuids(): Promise<void> {
    const all = signinCandidates?.accounts.map((a) => a.ltuid) ?? [];
    const ltuids = Array.from(new Set([...all, ...signinManualRows]))
      .filter((l) => signinEnabledDraft[l] === true)
      .sort();
    try {
      const r = await rendererApi.saveSigninLtuids(ltuids);
      if (!r.ok) throw new Error(r.message || "保存失败");
      setSigninMsg(r.message ?? "");
      await loadSigninCandidates();
    } catch (e) {
      setSigninMsg(`保存自动签到名单失败:${errText(e)}`);
    }
  }

  /** 开关切换：只改本地草稿（标脏），保存才落盘。 */
  function switchSigninEnabled(ltuid: string): void {
    setSigninEnabledDraft((d) => ({ ...d, [ltuid]: d[ltuid] === undefined ? true : !d[ltuid] }));
  }

  /** 删除账号（用户 m17546 定案 / task-57）：写 yunzai 库不可逆，二次确认后
   *  调 deleteSigninAccount；成功重新加载列表，失败如实提示。 */
  async function deleteSigninAccountRow(ltuid: string): Promise<void> {
    if (
      !window.confirm(
        `删除账号「${ltuid}」？\n将从 Yunzai 数据库彻底删除该账号及其登录 CK，不可恢复。`,
      )
    ) {
      return;
    }
    try {
      const r = await rendererApi.deleteSigninAccount(ltuid);
      if (!r.ok) throw new Error(r.message || "删除失败");
      setSigninMsg(r.message ?? "");
      await loadSigninCandidates();
    } catch (e) {
      setSigninMsg(`删除账号失败:${errText(e)}`);
    }
  }

  /** 新增 ltuid（逗号/空白分隔，去重；保存才落盘；未在后端候选中时进手输行）。 */
  function addSigninLtuids(): void {
    const next = String(signinDraft || "")
      .split(/[,\s]+/)
      .map((s) => s.trim())
      .filter(Boolean);
    if (next.length === 0) return;
    const known = new Set((signinCandidates?.accounts ?? []).map((a) => a.ltuid));
    const fresh = next.filter((l) => !known.has(l));
    setSigninManualRows((rows) => Array.from(new Set([...rows, ...fresh])));
    setSigninEnabledDraft((d) => {
      const nd = { ...d };
      for (const l of next) nd[l] = true;
      return nd;
    });
    setSigninDraft("");
  }

  /** 解除主人绑定（batch5 §F）：confirm → bot.owner.openid 写空串 → 刷新。
   *  不提供任何指令解绑入口（拿到手机的人发条消息就把所有权清掉，风险太高）。 */
  async function unbindOwner(): Promise<void> {
    if (
      !window.confirm(
        "解除主人绑定？\n解除后，下一位在私聊发「/绑定 <one_api_key>」的人将成为新主人；此操作不可撤销。",
      )
    ) {
      return;
    }
    try {
      const r = await rendererApi.saveBotSettings({ "bot.owner.openid": "" });
      if (!r.ok) throw new Error(r.message || "解除失败");
      await loadBot();
      setMsg("已解除主人绑定");
    } catch (e) {
      setErr(`解除主人绑定失败:${errText(e)}`);
    }
  }

  /** 刷新昵称（用户 2026-12-02 23:24 定案）：强制回查已知 openid，忽略 TTL；
   *  成功后重拉 getBotSettings + getBotBindings，让主人卡与绑定表即时显示新昵称。
   *  后端 10 QPS 串行限速，目标多时会慢——前端不加超时放弃，如实透出结果。 */
  async function refreshIdentities(): Promise<void> {
    if (identityRefreshing) return;
    setIdentityRefreshing(true);
    setIdentityMsg("");
    let refreshedCount: number;
    let failedCount: number;
    try {
      const r = await rendererApi.refreshBotIdentities();
      // 三种情况必须分开（用户 2026-12-03 报「刷新 0 个」）：ok:false 是后端未接入
      // 刷新能力（overview.ts 的 botIdentityRefresh 未注入），既不是「刷了 0 个」
      // 也不是「刷了全失败」；failed>0 是部分/全部失败；两者都成功且 refreshed===0
      // 才是真的没有可刷的行。
      if (!r.ok) {
        // 后端 ok=false 会带具体原因（如「通道未接入（bot-channel 行未加载）」），
        // 有 error 就原文透出；缺省才回落写死文案（lead m10509 B）。
        const detail = r.error?.trim();
        setIdentityMsg(detail !== undefined && detail !== ""
          ? detail
          : "后端未接入昵称刷新（botIdentityRefresh 未注入），本次未刷新任何昵称");
        setIdentityRefreshing(false);
        return;
      }
      refreshedCount = r.refreshed;
      failedCount = r.failed;
    } catch (e) {
      // IPC 断开 / 后端不可达：catch 住按「后端未响应」提示，不留 unhandled rejection。
      setIdentityMsg(`后端未响应:${errText(e)}`);
      setIdentityRefreshing(false);
      return;
    }
    if (failedCount > 0) {
      setIdentityMsg(`刷新 ${refreshedCount} 个，失败 ${failedCount} 个`);
    } else {
      setIdentityMsg(refreshedCount > 0 ? `已刷新 ${refreshedCount} 个昵称` : "已刷新 0 个昵称（名单为空或均已是最新）");
    }
    try {
      await loadBot();
      await loadBindings();
    } catch (e) {
      // 刷新本身已成功，只是重拉失败——与「刷新本身失败」区分开。
      setIdentityMsg(`昵称已刷新，但重拉设置/绑定失败:${errText(e)}`);
    } finally {
      // 部分失败（failed > 0）或重拉失败都不把按钮卡在「刷新中…」。
      setIdentityRefreshing(false);
    }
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

  /* 一键创建会话 / 绑定级重试 / 整表保存 三条写路径已随会话绑定只读化移除
     （用户 2026-12-01 批 2，EditHere round-003 页 6）。恢复的唯一写路径是
     unbindBinding（用户 2026-12-01 追加需求 m06908）：按 route 解除单行绑定。
     `bot-bindings.json` 的读写后端保持不动。 */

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
        void loadSigninCandidates();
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
    // 自动签到时间（批 3，round-004 标注 2）：页面只暴露一个文本项，enabled/time
    // 两项由前端推导写回 —— 有值 = time=<值> + enabled="1"；清空 = 只写 enabled="0"
    //（time 保留在库里，不删键）。显示值与初始值不同才提交。
    const mhyOrig = botData.sections["bot.mhy"] ?? {};
    const origEnabled = mhyOrig["bot.mhy.signin.enabled"] ?? "1";
    const origDisplay =
      origEnabled === "true" || origEnabled === "1" ? mhyOrig["bot.mhy.signin.time"] ?? "" : "";
    const display = signinTimeDisplay(botDraft);
    if (display !== origDisplay) {
      (out["bot.mhy"] ??= {});
      if (display === "") {
        out["bot.mhy"]["bot.mhy.signin.enabled"] = "0";
      } else {
        out["bot.mhy"]["bot.mhy.signin.time"] = display;
        out["bot.mhy"]["bot.mhy.signin.enabled"] = "1";
      }
    }
    // 图片留存（用户 2026-12-02 定案）：count 0–100000、days 0–3650 整数，0 = 不限；
    // 非法/越界回落默认值。React 状态异步，这里直接在 payload 里覆盖草稿值，
    // 不先 setBotValue 再读 draft（同 rulesFields 的教训）。默认值取 constants
    // 登记表（SettingSpec 契约不带 def）。
    const mediaOrig = botData.sections["bot.media"] ?? {};
    const mediaCountDef = BOT_SETTING_FIELDS.find((s) => s.key === "bot.media.keep.count")?.def ?? "200";
    const mediaDaysDef = BOT_SETTING_FIELDS.find((s) => s.key === "bot.media.keep.days")?.def ?? "0";
    const mediaCount = sanitizeBoundedInt(
      botDraft["bot.media"]?.["bot.media.keep.count"] ?? "",
      mediaCountDef,
      0,
      100000,
    );
    const mediaDays = sanitizeBoundedInt(
      botDraft["bot.media"]?.["bot.media.keep.days"] ?? "",
      mediaDaysDef,
      0,
      3650,
    );
    if (mediaCount !== (mediaOrig["bot.media.keep.count"] ?? "200")) {
      (out["bot.media"] ??= {})["bot.media.keep.count"] = mediaCount;
    }
    if (mediaDays !== (mediaOrig["bot.media.keep.days"] ?? "0")) {
      (out["bot.media"] ??= {})["bot.media.keep.days"] = mediaDays;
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
    return n;
  }

  /** 保存 Bot 配置(独立端点,不碰 setting 表)。 */
  async function saveBot(): Promise<void> {
    // 自动签到时间（批 3，round-004 标注 2）：非空必须是 HH:MM（24 小时制），
    // 非法直接拒绝提交，避免把坏值写进 bot_setting。
    const signinDisplay = signinTimeDisplay(botDraft);
    if (signinDisplay !== "" && !/^([01]\d|2[0-3]):[0-5]\d$/.test(signinDisplay)) {
      setErr("自动签到时间必须是 HH:MM（24 小时制，00:00–23:59）");
      return;
    }
    const payload = botChangedPayload();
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
    // 子代理映射卡形状校验（lead m13018）：切了 Provider 没选 Model 的行（from="openai/"）
    // 永远匹配不上父会话键，留着就是配置静默失效。保存这一刻拦下并指出行号；
    // 只在保存时校验，不阻断编辑（用户切完 Provider 可能马上去选模型）。后端 parseModelMap 再兜一层。
    const mapSpec = specOf("subagent.model_map");
    if (mapSpec !== undefined) {
      const halfRow = findHalfFromRow(draft[sectionOf(mapSpec)]?.[mapSpec.key] ?? "");
      if (halfRow > 0) {
        setErr(`子代理模型映射第 ${halfRow} 行只选了 Provider，没有选模型`);
        return;
      }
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
      // 提示音候选合并用户上传音频（lead m10425）：内置音一组、「自选音频」一组
      // （value 用 ~ 形式，服务端 expandHome 展开，换机器不失效；文件名含空格/
      // 中文原样保留不 slug 化）；「静音」沉底。上传成功后 refreshBotFiles 已重拉
      // botFiles.audio，候选随之刷新。
      const base = (spec.suggestions ?? []).map((option) => ({ value: option.value, label: option.label }));
      const chimeNone = base.find((option) => option.value === "none");
      const suggestions: Array<{ value: string; label: string; group?: string }> =
        section === "bot.chime"
          ? [
              { value: "", label: "内置音", group: "内置音" },
              ...base.filter((option) => option.value !== "none").map((option) => ({ ...option, group: "内置音" })),
              { value: "", label: "自选音频", group: "自选音频" },
              ...botFiles.audio.map((file) => ({
                value: `~/.as-one/audio/${file.name}`,
                label: file.name,
                group: "自选音频",
              })),
              ...(chimeNone !== undefined ? [chimeNone] : []),
            ]
          : base;
      control = (
        <SuggestionInput
          label={spec.label}
          value={value}
          busy={busy}
          popoverClassName="bot-popover"
          suggestions={suggestions.map((option) => ({ value: option.value, label: option.label, group: option.group }))}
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

  /* 会话绑定编辑辅助（patch / add / remove 三条写路径）已随绑定只读化
     移除（用户 2026-12-01 批 2）：绑定关系由 `/绑定` 指令维护。 */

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
   * 子代理卡（用户 2026-12-03 12:24 定案 m10569；14:27 lead 定位卡不渲染根因后改主设置通道）。
   *
   * 三个键都在一张卡里（可视化，不出现裸 JSON 文本框）：
   * - `subagent.default_model` —— 默认模型（下拉，留空 = 跟随父会话）
   * - `subagent.fallback_model` —— 并发超限替代模型（下拉，留空 = 不兜底）
   * - `subagent.model_map` —— 映射表（父会话模型 → 子代理模型，JSON 数组字符串）
   *
   * 优先级四层（src/components/subagent-model-map.ts / subagent-limit.ts 的
   * applyDefaultModel 语义）：显式 arguments.model > 映射表 > 默认模型 > 跟随父会话。
   * **真源是主设置表 setting（SETTING_FIELDS），不是 bot_setting**——三个键登记在
   * SETTING_FIELDS，spec 必须从 data.specs（specOf）取；早期用 botSpec 取 botData.specs，
   * 那里根本没有这三个键，卡片首行 undefined 直接 return null（用户报「卡不存在」的根因）。
   * 三处全部走 setValue 草稿通道，底部「保存设置」统一落盘，不引入第二真源。
   * default_model / fallback_model 在 constants 登记表没有 section 字段
   * （只有 model_map 写了 section:"subagent"），sectionOf 对三个键都推导为 "subagent"，
   * 草稿分区一致。
   * 右列只能选 as-one 逻辑模型（空值 = 跟随会话模型），裸 provider/model 会被后端丢弃。
   */
  function subagentModelMapCard(): React.JSX.Element | null {
    const spec = specOf("subagent.model_map");
    if (spec === undefined) return null;
    const defaultSpec = specOf("subagent.default_model");
    if (defaultSpec === undefined) return null;
    const fallbackSpec = specOf("subagent.fallback_model");
    if (fallbackSpec === undefined) return null;
    const raw = draft[sectionOf(spec)]?.[spec.key] ?? "";
    // 宽容解析：草稿在编辑途中可能是半截 JSON；解析失败按空表渲染，不阻断页面。
    let rows: Array<{ from: string; to: string }> = [];
    if (raw.trim() !== "") {
      try {
        const parsed: unknown = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          rows = parsed.map((item) => {
            const r = (item !== null && typeof item === "object" ? item : {}) as Record<string, unknown>;
            return {
              from: typeof r["from"] === "string" ? r["from"] : "",
              to: typeof r["to"] === "string" ? r["to"] : "",
            };
          });
        }
      } catch {
        rows = [];
      }
    }
    const names = logicalModels.map((m) => m.model).filter((m) => m !== "").sort();
    const labelOf = (name: string): string => {
      const hit = logicalModels.find((m) => m.model === name);
      return hit?.display_name && hit.display_name !== name ? `${hit.display_name}(${name})` : name;
    };
    const commit = (next: Array<{ from: string; to: string }>): void => {
      setValue(sectionOf(spec), spec, JSON.stringify(next));
    };
    const patch = (index: number, key: "from" | "to", value: string): void => {
      commit(rows.map((row, i) => (i === index ? { ...row, [key]: value } : row)));
    };
    // 历史值（库里配的、但当前逻辑模型列表里没有）也要留在选项里，否则下拉框
    // 会显示成空项「跟随父会话模型」，用户一保存就把配置抹了（同 miscSchedCard）。
    const defaultValue = draft[sectionOf(defaultSpec)]?.[defaultSpec.key] ?? "";
    const fallbackValue = draft[sectionOf(fallbackSpec)]?.[fallbackSpec.key] ?? "";
    const modelOptions = (value: string): string[] =>
      value === "" || names.includes(value) ? names : [value, ...names];
    return (
      <section key="subagent-model-map" className="card setting-card" id="subagent-model-map">
        <div className="card-head">
          <h2>子代理</h2>
          <button
            type="button"
            className="btn btn-sm"
            disabled={busy}
            onClick={() => commit([...rows, { from: "", to: "" }])}
          >
            ＋ 添加映射
          </button>
        </div>
        {/* 默认模型：未命中映射时使用；留空则跟随父会话（用户 m10569 定案）。 */}
        <React.Fragment key="default">
          <span className="k">默认模型</span>
          <span className="v">
            <SettingsSelect
              label="默认模型"
              value={defaultValue}
              busy={busy}
              emptyLabel="跟随父会话模型"
              popoverClassName="bot-popover"
              options={modelOptions(defaultValue).map((name) => ({ value: name, label: labelOf(name) }))}
              onChange={(next) => setValue(sectionOf(defaultSpec), defaultSpec, next)}
            />
            <span className="hint subagent-hint">未命中映射时使用；留空则跟随父会话</span>
          </span>
        </React.Fragment>
        {/* 并发超限替代模型：已创建的子代理首帧前 CAPACITY 时临时改用（用户 m10569 定案）。 */}
        <React.Fragment key="fallback">
          <span className="k">并发超限替代模型</span>
          <span className="v">
            <SettingsSelect
              label="并发超限替代模型"
              value={fallbackValue}
              busy={busy}
              emptyLabel="不兜底"
              popoverClassName="bot-popover"
              options={modelOptions(fallbackValue).map((name) => ({ value: name, label: labelOf(name) }))}
              onChange={(next) => setValue(sectionOf(fallbackSpec), fallbackSpec, next)}
            />
            <span className="hint subagent-hint">已创建的子代理遇到首帧前 CAPACITY 时临时改用此模型；留空则不兜底</span>
          </span>
        </React.Fragment>
        <ul className="rows model-map-rows">
          {rows.map((row, i) => (
            <li key={i} className="rowCard model-map-row">
              <div className="model-map-line">
                {/* 左列：父会话模型两级选择（用户 2026-12-03 19:10 定案）。
                    Provider=任意 → from=逻辑名；具体 → from=provider/model（后端 parentModelKeysOf 双键查）。
                    回填只读渲染（splitMapFrom），用户操作才走 changeMap*——老值不会被清。 */}
                <SettingsSelect
                  label="父会话 Provider"
                  value={splitMapFrom(row.from).provider}
                  busy={busy}
                  emptyLabel="（任意 · 逻辑模型）"
                  popoverClassName="bot-popover"
                  options={mapProviderOptions(row.from, providerOptions).map((p) => ({
                    value: p,
                    label: p,
                  }))}
                  onChange={(next) => patch(i, "from", changeMapProvider(row.from, next))}
                />
                <SettingsSelect
                  label="父会话模型"
                  value={splitMapFrom(row.from).model}
                  busy={busy}
                  emptyLabel="选择模型"
                  popoverClassName="bot-popover"
                  options={mapModelOptions(
                    row.from,
                    names,
                    modelOptionsFor(splitMapFrom(row.from).provider),
                  ).map((m) => ({ value: m, label: labelOf(m) }))}
                  onChange={(next) => patch(i, "from", changeMapModel(row.from, next))}
                />
                <span className="model-map-arrow">→</span>
                <SettingsSelect
                  label="子代理模型"
                  value={row.to}
                  busy={busy}
                  emptyLabel="跟随会话模型"
                  popoverClassName="bot-popover"
                  options={names.map((name) => ({ value: name, label: labelOf(name) }))}
                  onChange={(next) => patch(i, "to", next)}
                />
                <button
                  type="button"
                  className="rowBtn danger model-map-remove"
                  disabled={busy}
                  onClick={() => commit(rows.filter((_, j) => j !== i))}
                >
                  删除
                </button>
              </div>
            </li>
          ))}
        </ul>
        {rows.length === 0 ? (
          <p className="hint model-map-empty">未配置时子代理一律跟随父会话模型。</p>
        ) : null}
        {/* 优先级说明（只读小字）：把 applyDefaultModel 的四层语义显式写给用户。 */}
        <p className="hint subagent-priority">显式指定 &gt; 映射表 &gt; 默认模型 &gt; 跟随父会话</p>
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

  /** 主人 openid（batch5 §F；bot.owner.openid，认主由 QQ 私聊 `/绑定` 写入）。 */
  const ownerOpenId = (botDraft["bot.owner"]?.["bot.owner.openid"] ?? "").trim();
  /** 主人昵称投影（用户 2026-12-02 23:24 定案）：后端 getBotSettings 下发 owner.label
   *  （昵称优先、回落短标识；查不到为空串）。label 空串不是 nullish，必须先 trim
   *  再判空，否则「—」会渲染成一片空白；后端未下发 owner 时才回落 openid 短显示。 */
  const ownerLabelRaw = botData?.owner?.label?.trim();
  const ownerLabel =
    ownerLabelRaw !== ""
      ? ownerLabelRaw
      : ownerOpenId !== ""
        ? `好友 ${ownerOpenId.slice(-6)}`
        : "未绑定";
  /** 通知接收目标只读投影（bot.notify.targets，JSON 数组）。 */
  const notifyTargets = parseNotifyTargetsDisplay(botDraft["bot.notify"]?.["bot.notify.targets"] ?? "");
  /** 通知目标昵称投影（用户 2026-12-02 23:24 定案）：后端 notifyTargets 带 label
   *  （查不到为空串）；按 openid 查后端 label，空串/未下发时回落按 kind + 后 6 位短标识。 */
  const backendTargetLabels = new Map(
    (botData?.notifyTargets ?? []).map((t) => [t.openid, t.label.trim()] as const),
  );
  const notifyTargetRows: Array<{ openid: string; label: string }> = notifyTargets.map((t) => {
    const label = backendTargetLabels.get(t.id);
    const fallback = t.kind === "group" ? `群 ${t.id.slice(-6)}` : `好友 ${t.id.slice(-6)}`;
    return { openid: t.id, label: label !== undefined && label !== "" ? label : fallback };
  });
  /** yunzai 进程状态行（batch5 §G；compact-fix 写入 bot.mhy.yunzai.status，空=不显示）。 */
  const yunzaiStatus = (botDraft["bot.mhy"]?.["bot.mhy.yunzai.status"] ?? "").trim();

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
                {subagentModelMapCard()}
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
                          <CopyButton value={data.master_key} />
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
                          <h3>dsh 机器人</h3>
                          <span className={`pill${(botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`}>
                            {(botDraft["bot.channel"]?.["bot.channel.qqbot.appId"] ?? "").trim() !== "" ? "已配置" : "未配置"}
                          </span>
                        </div>
                        <div className="kv-grid">
                          {botSpec("bot.channel.qqbot.appId") ? botField("bot.channel", botSpec("bot.channel.qqbot.appId")!) : null}
                          {botSecretField("bot.channel", "bot.channel.qqbot.secret", "粘贴 dsh 机器人 ClientSecret")}
                          {botSelectRow("bot.channel", "bot.channel.qqbot.persona", "聊天人设", "（不注入）", personaOptions())}
                        </div>
                        {/* Markdown 回复开关（用户 2026-12-01 定案）：关闭=一律纯文本；
                            开启时上游拒绝 Markdown 会自动降级，页面不再另做提示（标注 4 删掉
                            了原两条灰字说明）。
                            群号 → group_openid 映射已改为通道行自动维护（收到群帧即登记
                            并持久化到 bot.channel.qqbot.groups），页面不再提供人工填写。 */}
                        <div className="kv-grid">
                          {botSpec("bot.channel.qqbot.markdown") ? botField("bot.channel", botSpec("bot.channel.qqbot.markdown")!) : null}
                        </div>
                      </div>
                      <div className="robot-account-card">
                        <div className="robot-account-head">
                          <h3>yunzai 机器人</h3>
                          <span className={`pill${(botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? " ok" : ""}`}>
                            {(botDraft["bot.mhy"]?.["bot.mhy.qqbot.appId"] ?? "").trim() !== "" ? "已配置" : "未配置"}
                          </span>
                        </div>
                        <div className="kv-grid">
                          {botSpec("bot.mhy.qqbot.appId") ? botField("bot.mhy", botSpec("bot.mhy.qqbot.appId")!) : null}
                          {botSecretField("bot.mhy", "bot.mhy.qqbot.secret", "粘贴 yunzai 机器人 ClientSecret")}
                          {/* 批 4（round-004 标注「复制」）：dsh 卡那两行原样保留，
                              这里复制人设下拉但键指向 yunzai 自己的键。
                              Markdown 回复开关已摘掉（用户 2026-12-01 定案「先摘掉，以后再做」）：
                              yunzai 通道当前没有 markdown 发送能力（唯一出站路径是
                              bot-signin-push.ts 的 { msg_type: 0, content } 纯文本），
                              留着开关点了没反应比没有更误导；键 bot.mhy.qqbot.markdown 保留作预留。 */}
                          {botSelectRow("bot.mhy", "bot.mhy.persona", "聊天人设", "（不注入）", personaOptions())}
                        </div>
                      </div>
                    </div>
                    {/* 本地聊天接口令牌（用户 2026-12-01 定案）：yunzai 侧调
                        POST /as-one/api/bot/chat 时带 x-as-one-bot-token；留空只放行 127.0.0.1。
                        该行不显示「已配置/未配置」小字（标注 5）。 */}
                    <div className="card-subhead"><h3>本地聊天接口</h3></div>
                    <div className="kv-grid">
                      {botSecretField("bot.api", "bot.api.token", "留空 = 只允许 127.0.0.1 调用", false)}
                    </div>
                    {/* 聊天会话工作区（batch5 §D1）：新键 bot.chat.workspace 是所有机器人的
                        聊天会话根目录（自动建会话按 <根>/dsh、<根>/yunzai 分子目录）；旧键
                        bot.mhy.workspace 只在后端兼容读（新键非空优先），设置页不再投影。 */}
                    <div className="card-subhead"><h3>聊天会话</h3></div>
                    <div className="kv-grid">
                      {botSpec("bot.chat.workspace") ? botField("bot.chat", botSpec("bot.chat.workspace")!) : null}
                    </div>
                    <p className="setting-card-intro">
                      空 = 不自动建会话；填了根目录后，未绑定的聊天会按 <code>&lt;根&gt;/dsh</code>、<code>&lt;根&gt;/yunzai</code> 自动建会话。
                    </p>
                    {/* QQ 指令面板（task-80 / 用户 m20069 定案「加按钮 + 开关」）：
                        平台没有「注册单条指令」的接口，只有 /v2/panels 指令面板，
                        内容由 bot-bindings.json 派生。写接口 10 QPM 且并发会报
                        40030009，所以同步只由「同步指令面板」按钮触发，默认路径
                        不发任何写请求；只读状态（开关/指纹/元素预览）先展示，
                        让用户点之前知道会同步成什么样。开关与按钮同卡就近放置。 */}
                    <div className="card-subhead"><h3>指令面板</h3></div>
                    <div className="kv-grid">
                      {botSpec("bot.commandpanel.enabled") ? botField("bot.commandpanel", botSpec("bot.commandpanel.enabled")!) : null}
                    </div>
                    <CommandPanelSyncSection
                      enabled={(botDraft["bot.commandpanel"]?.["bot.commandpanel.enabled"] ?? "1") !== "0"}
                    />
                  </section>
                  {/* 图片留存（用户 2026-12-02 定案）：bot.media.keep.count / bot.media.keep.days，
                      src/bot-channel-row.ts 的 pruneMediaDir 读取（compact-fix 落地）。
                      bot tab 此前没有媒体/文件分组，就近挂在「机器人账号」卡之后；
                      保存走既有 setBotValue 草稿 + saveBot 通道，非法值回落默认。 */}
                  <section id="bot-media" className="card setting-card">
                    <div className="card-head"><h2>图片留存</h2></div>
                    <div className="media-keep-cols">
                      <label className="media-keep-item">
                        <span className="k">图片最大张数</span>
                        <span className="v media-keep-control">
                          <input
                            className="input"
                            type="number"
                            min={0}
                            max={100000}
                            step={1}
                            value={botDraft["bot.media"]?.["bot.media.keep.count"] ?? "200"}
                            disabled={busy}
                            onChange={(ev) =>
                              setBotValue(
                                "bot.media",
                                botSpec("bot.media.keep.count")!,
                                ev.target.value,
                              )
                            }
                          />
                          <span className="media-keep-unit">张</span>
                        </span>
                      </label>
                      <label className="media-keep-item">
                        <span className="k">图片最长保留天数</span>
                        <span className="v media-keep-control">
                          <input
                            className="input"
                            type="number"
                            min={0}
                            max={3650}
                            step={1}
                            value={botDraft["bot.media"]?.["bot.media.keep.days"] ?? "0"}
                            disabled={busy}
                            onChange={(ev) =>
                              setBotValue(
                                "bot.media",
                                botSpec("bot.media.keep.days")!,
                                ev.target.value,
                              )
                            }
                          />
                          <span className="media-keep-unit">天</span>
                        </span>
                      </label>
                    </div>
                    <p className="setting-card-intro">
                      图片保存在 ~/.as-one/media；超过「最大张数」时先删最早的；填 0 表示该维度不限。
                    </p>
                  </section>
                  {/* 主人绑定（batch5 §F）：bot.owner.openid 读写都在 bot_setting；页面只显示
                      当前主人 + 「解除主人绑定」一个写口（confirm → 写空串 → 刷新），
                      同时只读列出 bot.notify.targets，方便判断「谁是主人、通知发到哪」。 */}
                  <section id="bot-owner" className="card setting-card">
                    <div className="card-head"><h2>主人绑定</h2></div>
                    <div className="kv-grid">
                      <span className="k">当前主人</span>
                      <span className="v">
                        <span className="bot-owner-value">
                          <code className="setting-key" title={ownerOpenId}>
                            {ownerLabel}
                          </code>
                          {ownerOpenId !== "" ? (
                            <CopyButton value={ownerOpenId} onError={(m) => setBindingsMsg(m)} />
                          ) : null}
                          <span className={`pill${ownerOpenId !== "" ? " ok" : ""}`}>
                            {ownerOpenId !== "" ? "已绑定" : "未绑定"}
                          </span>
                        </span>
                      </span>
                      <span className="k">解除主人绑定</span>
                      <span className="v">
                        <button
                          type="button"
                          className="rowBtn danger"
                          disabled={busy || ownerOpenId === ""}
                          onClick={() => void unbindOwner()}
                        >
                          解除主人绑定
                        </button>
                      </span>
                    </div>
                    <p className="setting-card-intro">
                      解绑后，下一位在私聊发 <code>/绑定 &lt;one_api_key&gt;</code> 的人即成为新主人（安全校验沿用既有认主流程）。
                    </p>
                    <div className="card-subhead"><h3>通知接收目标</h3></div>
                    {notifyTargetRows.length > 0 ? (
                      <ul className="bot-owner-targets">
                        {notifyTargetRows.map((t, i) => (
                          <li key={i}>
                            <code className="setting-key" title={t.openid}>{t.label}</code>
                            <CopyButton value={t.openid} onError={(m) => setBindingsMsg(m)} />
                          </li>
                        ))}
                      </ul>
                    ) : (
                      <div className="hint">暂无通知目标（bot.notify.targets 为空）。</div>
                    )}
                    <div className="bot-owner-refresh">
                      <button
                        type="button"
                        className="rowBtn"
                        disabled={identityRefreshing}
                        onClick={() => void refreshIdentities()}
                      >
                        {identityRefreshing ? "刷新中…" : "刷新昵称"}
                      </button>
                      {identityMsg ? <span className="hint">{identityMsg}</span> : null}
                    </div>
                  </section>
                  {/* 全局通知接收目标卡已整体移除（用户 2026-12-01 EditHere 标注 8）：
                      bot.notify.targets 仍由后端读取，改由 QQ `/绑定` 命令自动登记。 */}
                  {/* Yunzai：托管 + 签到 + 聊天人设/工作区（用户 2026-12-01 定案，
                      docs/bot-settings-page-impl.md「二」）。
                      主人 QQ 行与「通知接收目标（人+群）」子块已按标注 1/3 移除；
                      appId/secret 已在「机器人账号」卡出现，这里排除避免重复（标注 2）。 */}
                  <section id="bot-yunzai" className="card setting-card">
                    <div className="card-head"><h2>Yunzai</h2></div>
                    {/* 进程状态（batch5 §G）：compact-fix 在 supervisor 连续失败后写入
                        bot.mhy.yunzai.status；页面只读展示，不提供编辑入口。 */}
                    {yunzaiStatus !== "" ? (
                      <p className="setting-card-intro bot-yunzai-status">进程：{yunzaiStatus}</p>
                    ) : null}
                    <div className="kv-grid">
                      {botSpecsOf("bot.mhy")
                        .filter(
                          (s) =>
                            ![
                              "bot.mhy.master",
                              "bot.mhy.persona",
                              // 旧聊天工作区键（batch5 §D1）：只作后端兼容读（新键
                              // bot.chat.workspace 非空优先），设置页不再投影它。
                              "bot.mhy.workspace",
                              "bot.mhy.notify.targets",
                              "bot.mhy.qqbot.appId",
                              "bot.mhy.qqbot.secret",
                              "bot.mhy.signin.enabled",
                              "bot.mhy.signin.time",
                              "bot.mhy.qqbot.markdown", // yunzai 通道无 markdown 发送能力，UI 不投影（批 4 摘除）
                              "bot.mhy.signin.ltuids", // 只在下面的「自动签到名单」块里展示（batch5 §C2）
                              "bot.mhy.yunzai.status", // 只在卡片顶部显示状态行（batch5 §G）
                            ].includes(s.key),
                        )
                        .map((s) => botField("bot.mhy", s))}
                      {/* 自动签到时间（批 3，round-004 标注 2）：原签到开关与时刻两项
                          在页面上合并为一项文本；enabled 由前端推导写回（有值=启用，
                          清空=关闭，time 保留）。键与后端不动。 */}
                      <span className="k">自动签到时间</span>
                      <span className="v">
                        <input
                          className="input"
                          type="text"
                          inputMode="numeric"
                          placeholder="HH:MM，留空=关闭自动签到"
                          value={signinTimeDisplay(botDraft)}
                          disabled={busy}
                          onChange={(ev) => {
                            const next = ev.target.value;
                            setBotValue("bot.mhy", { key: "bot.mhy.signin.time", kind: "str", label: "自动签到时间" } as SettingSpec, next);
                            setBotValue("bot.mhy", { key: "bot.mhy.signin.enabled", kind: "bool", label: "自动签到时间" } as SettingSpec, next !== "");
                          }}
                        />
                      </span>
                    </div>
                    {/* 自动签到名单（用户 m17546 / task-57 重设计）：平铺全部账号，
                        每行一个「自动签到」开关（初值 = 后端 enabled）+「删除账号」
                        危险按钮；开关只改本地草稿，仍需「保存名单」落盘。手输入口
                        收进「高级/手动添加」折叠区。 */}
                    <div className="card-subhead"><h3>自动签到名单</h3></div>
                    <div className="bot-signin-list">
                      <div className="fieldRow">
                        <button
                          type="button"
                          className="btn"
                          onClick={() => void loadSigninCandidates()}
                        >
                          刷新列表
                        </button>
                        <button
                          type="button"
                          className="btn primary"
                          onClick={saveSigninLtuids}
                        >
                          保存名单
                        </button>
                      </div>
                      <details className="signin-advanced">
                        <summary>高级 / 手动添加</summary>
                        <div className="fieldRow">
                          <input
                            className="field"
                            type="text"
                            placeholder="输入 ltuid（可逗号分隔多个）"
                            value={signinDraft}
                            onChange={(e) => setSigninDraft(e.target.value)}
                          />
                          <button
                            type="button"
                            className="btn"
                            onClick={addSigninLtuids}
                          >
                            添加
                          </button>
                        </div>
                      </details>
                      {signinCandidates === null ? (
                        <div className="hint">签到账号列表读取中…</div>
                      ) : null}
                      {signinCandidates !== null && signinCandidates.accounts.length === 0 ? (
                        <div className="hint">未发现账号（可展开「高级 / 手动添加」手输）。</div>
                      ) : null}
                      {signinCandidates !== null ? (
                        signinCandidates.accounts.map((acc) => (
                          <div className="bot-signin-account" key={acc.ltuid}>
                            <div className="bot-signin-account-name">
                              <span className="signin-account-title">
                                米游社 {acc.ltuid}
                                {acc.nick !== null && acc.nick !== "" ? `（${acc.nick}）` : ""}
                              </span>
                              <label className="signin-toggle">
                                <input
                                  type="checkbox"
                                  checked={signinEnabledDraft[acc.ltuid] === true}
                                  onChange={() => switchSigninEnabled(acc.ltuid)}
                                />
                                自动签到
                              </label>
                              <button
                                type="button"
                                className="rowBtn danger"
                                onClick={() => void deleteSigninAccountRow(acc.ltuid)}
                              >
                                删除账号
                              </button>
                            </div>
                            {acc.games.length > 0 ? (
                              <div className="bot-signin-account-games">
                                {acc.games.map((g) => `${g.game} ${g.uid}`).join(" / ")}
                              </div>
                            ) : null}
                          </div>
                        ))
                      ) : null}
                      {signinMsg !== "" ? <div className="hint">{signinMsg}</div> : null}
                    </div>
                  </section>
                  {/* 模式说明（用户 2026-12-01 定案；批 3 round-004 页 3 改为弹出面板）：
                      卡片态每模式一行（说明首行摘要 + 注入人设状态 + 编辑入口）；
                      点「编辑」弹出 portal 面板编辑全文与注入开关，保存才写回。 */}
                  <section id="bot-modes" className="card setting-card">
                    <div className="card-head"><h2>模式说明</h2></div>
                    <div className="modes-list">
                      <ModeRow
                        name="聊天"
                        desc={botDraft["bot.mode"]?.["bot.mode.chat.desc"] ?? ""}
                        injectOn={null}
                        onEdit={(ref) =>
                          setModeEdit({
                            anchor: ref,
                            chat: botDraft["bot.mode"]?.["bot.mode.chat.desc"] ?? "",
                            assistant: botDraft["bot.mode"]?.["bot.mode.assistant.desc"] ?? "",
                            super: botDraft["bot.mode"]?.["bot.mode.super.desc"] ?? "",
                            assistantInject: botDraft["bot.mode"]?.["bot.mode.assistant.personaInject"] === "true",
                            superInject: botDraft["bot.mode"]?.["bot.mode.super.personaInject"] === "true",
                          })
                        }
                      />
                      <ModeRow
                        name="助理"
                        desc={botDraft["bot.mode"]?.["bot.mode.assistant.desc"] ?? ""}
                        injectOn={botDraft["bot.mode"]?.["bot.mode.assistant.personaInject"] === "true"}
                        onEdit={(ref) =>
                          setModeEdit({
                            anchor: ref,
                            chat: botDraft["bot.mode"]?.["bot.mode.chat.desc"] ?? "",
                            assistant: botDraft["bot.mode"]?.["bot.mode.assistant.desc"] ?? "",
                            super: botDraft["bot.mode"]?.["bot.mode.super.desc"] ?? "",
                            assistantInject: botDraft["bot.mode"]?.["bot.mode.assistant.personaInject"] === "true",
                            superInject: botDraft["bot.mode"]?.["bot.mode.super.personaInject"] === "true",
                          })
                        }
                      />
                      <ModeRow
                        name="超级助理"
                        desc={botDraft["bot.mode"]?.["bot.mode.super.desc"] ?? ""}
                        injectOn={botDraft["bot.mode"]?.["bot.mode.super.personaInject"] === "true"}
                        onEdit={(ref) =>
                          setModeEdit({
                            anchor: ref,
                            chat: botDraft["bot.mode"]?.["bot.mode.chat.desc"] ?? "",
                            assistant: botDraft["bot.mode"]?.["bot.mode.assistant.desc"] ?? "",
                            super: botDraft["bot.mode"]?.["bot.mode.super.desc"] ?? "",
                            assistantInject: botDraft["bot.mode"]?.["bot.mode.assistant.personaInject"] === "true",
                            superInject: botDraft["bot.mode"]?.["bot.mode.super.personaInject"] === "true",
                          })
                        }
                      />
                    </div>
                    {modeEdit ? (
                      <PopoverField
                        open
                        anchorRef={modeEdit.anchor}
                        labelId="modes-edit-label"
                        ariaLabel="编辑模式说明"
                        role="dialog"
                        closeOnTab={false}
                        onClose={() => setModeEdit(null)}
                        className="bot-popover modes-popover"
                        minWidth={560}
                        maxHeight={Math.max(320, Math.round(window.innerHeight * 0.8))}
                      >
                        <div className="modes-form">
                          {/* 任务 A（lead m09058）：内容区独立滚动，按钮区常驻底部不随滚动。 */}
                          <div className="modes-scroll">
                            <label className="modes-field">
                              <span>聊天 · 说明（{modeEdit.chat.length} 字）</span>
                            <textarea
                              className="input"
                              rows={4}
                              value={modeEdit.chat}
                              onChange={(ev) =>
                                setModeEdit((e) => (e ? { ...e, chat: ev.target.value } : e))
                              }
                            />
                          </label>
                          <label className="modes-field">
                            <span>助理 · 说明（{modeEdit.assistant.length} 字）</span>
                            <textarea
                              className="input"
                              rows={4}
                              value={modeEdit.assistant}
                              onChange={(ev) =>
                                setModeEdit((e) => (e ? { ...e, assistant: ev.target.value } : e))
                              }
                            />
                          </label>
                          <label className="modes-field">
                            <span>超级助理 · 说明（{modeEdit.super.length} 字）</span>
                            <textarea
                              className="input"
                              rows={4}
                              value={modeEdit.super}
                              onChange={(ev) =>
                                setModeEdit((e) => (e ? { ...e, super: ev.target.value } : e))
                              }
                            />
                          </label>
                          <div className="modes-checks">
                            <label className="setting-check">
                              <input
                                type="checkbox"
                                className="checkInput"
                                checked={modeEdit.assistantInject}
                              onChange={(ev) =>
                                setModeEdit((e) => (e ? { ...e, assistantInject: ev.target.checked } : e))
                              }
                            />
                            助理 · 注入人设
                          </label>
                          <label className="setting-check">
                            <input
                              type="checkbox"
                              className="checkInput"
                              checked={modeEdit.superInject}
                              onChange={(ev) =>
                                setModeEdit((e) => (e ? { ...e, superInject: ev.target.checked } : e))
                              }
                            />
                            超级助理 · 注入人设
                          </label>
                          </div>
                          </div>
                          <div className="modes-actions">
                            <button type="button" className="rowBtn" onClick={() => setModeEdit(null)}>
                              取消
                            </button>
                            <button
                              type="button"
                              className="primaryButton"
                              onClick={() => {
                                setBotValue("bot.mode", { key: "bot.mode.chat.desc", kind: "str", label: "聊天 · 说明" } as SettingSpec, modeEdit.chat);
                                setBotValue("bot.mode", { key: "bot.mode.assistant.desc", kind: "str", label: "助理 · 说明" } as SettingSpec, modeEdit.assistant);
                                setBotValue("bot.mode", { key: "bot.mode.super.desc", kind: "str", label: "超级助理 · 说明" } as SettingSpec, modeEdit.super);
                                setBotValue("bot.mode", { key: "bot.mode.assistant.personaInject", kind: "bool", label: "助理 · 注入人设" } as SettingSpec, modeEdit.assistantInject);
                                setBotValue("bot.mode", { key: "bot.mode.super.personaInject", kind: "bool", label: "超级助理 · 注入人设" } as SettingSpec, modeEdit.superInject);
                                setModeEdit(null);
                              }}
                            >
                              保存
                            </button>
                          </div>
                        </div>
                      </PopoverField>
                    ) : null}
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
                  {/* 会话绑定：目标/会话只读，模式可编辑（batch5 §E1）；每行仍可「解除绑定」。 */}
                  <section id="bot-bindings" className="card setting-card">
                    <div className="card-head"><h2>会话绑定</h2></div>
                    <p className="setting-card-intro">
                      绑定关系由聊天指令维护：<code>/绑定 &lt;完整 session id&gt;</code>；此处可改模式、解除绑定。
                    </p>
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
                                sessionTitle={sessionTitles[row.session.trim()] ?? ""}
                                onUnbind={(r) => void unbindBinding(r)}
                                onModeChange={setBindingMode}
                                onCopyError={(message) => setBindingsMsg(message)}
                              />
                            ))}
                          </ul>
                        ) : (
                          <div className="hint">暂无绑定；用 QQ 聊天指令 <code>/绑定 &lt;session id&gt;</code> 建立。</div>
                        )}
                        {bindings.bindings.length > 0 ? (
                          <div className="binding-actions">
                            <button type="button" className="primaryButton" disabled={busy} onClick={() => void saveBindingModes()}>
                              保存绑定模式
                            </button>
                            <button type="button" className="rowBtn" onClick={openNewBinding}>
                              新增绑定
                            </button>
                          </div>
                        ) : (
                          <div className="binding-actions">
                            <button type="button" className="rowBtn" onClick={openNewBinding}>
                              新增绑定
                            </button>
                          </div>
                        )}
                        {newBindingOpen ? (
                          <div className="binding-add-form">
                            <div className="binding-add-head">
                              <span>目标</span>
                              <label className="setting-check">
                                <input
                                  type="radio"
                                  name="addTargetKind"
                                  checked={addTargetKind === "private"}
                                  onChange={() => { setAddTargetKind("private"); setAddTargetId(""); }}
                                />
                                好友
                              </label>
                              <label className="setting-check">
                                <input
                                  type="radio"
                                  name="addTargetKind"
                                  checked={addTargetKind === "group"}
                                  onChange={() => { setAddTargetKind("group"); setAddTargetId(""); }}
                                />
                                群
                              </label>
                              {targetList && targetList.connected && (addTargetKind === "private" ? targetList.friends.length > 0 : targetList.groups.length > 0) ? (
                                <SettingsSelect
                                  label="目标"
                                  value={addTargetId}
                                  busy={targetsLoading}
                                  className="binding-add-target-select"
                                  emptyLabel="选择好友/群"
                                  options={addTargetKind === "private"
                                    ? targetList.friends.map((f) => ({ value: f.id, label: f.name, shortLabel: f.name, description: `好友 · remark ${f.remark || "无"}` }))
                                    : targetList.groups.map((g) => ({ value: g.id, label: g.name, shortLabel: g.name, description: `群 · remark ${g.remark || "无"}` }))}
                                  onChange={(next) => { setAddTargetId(next); setAddTargetManual(false); setAddBindingMsg(""); }}
                                />
                              ) : (
                                <input
                                  className="input"
                                  placeholder="手工填写 openid（好友/群）"
                                  value={addTargetId}
                                  onChange={(e) => { setAddTargetId(e.target.value); setAddTargetManual(true); setAddBindingMsg(""); }}
                                />
                              )}
                              {addTargetManual ? <span className="hint">SL 列表未连接或为空，按手工 openid 处理。</span> : null}
                            </div>
                            <div className="binding-add-head">
                              <span>会话</span>
                              <label className="setting-check">
                                <input
                                  type="radio"
                                  name="addSessionSource"
                                  checked={addSessionSource === "existing"}
                                  onChange={() => setAddSessionSource("existing")}
                                />
                                选已有会话
                              </label>
                              <label className="setting-check">
                                <input
                                  type="radio"
                                  name="addSessionSource"
                                  checked={addSessionSource === "new"}
                                  onChange={() => setAddSessionSource("new")}
                                />
                                新建会话
                              </label>
                              {addSessionSource === "existing" ? (
                                <>
                                  <input
                                    className="input"
                                    placeholder="标题或 ID 关键词"
                                    value={existingQuery}
                                    onChange={(e) => setExistingQuery(e.target.value)}
                                  />
                                  <button type="button" className="rowBtn" onClick={() => void searchExistingSessions()} disabled={creating}>
                                    搜索
                                  </button>
                                  {existingSessions.length > 0 ? (
                                    <SettingsSelect
                                      label="会话"
                                      value={existingSessionId}
                                      className="binding-add-session-select"
                                      emptyLabel="选择会话"
                                      options={existingSessions.map((s) => ({ value: s.id, label: s.title || s.id, shortLabel: s.title || s.id.slice(0, 8), description: s.workspace || "未记录工作区" }))}
                                      onChange={(next) => { setExistingSessionId(next); setAddBindingMsg(""); }}
                                    />
                                  ) : null}
                                </>
                              ) : (
                                <>
                                  <input
                                    className="input"
                                    placeholder="会话标题（可选）"
                                    value={newTitle}
                                    onChange={(e) => setNewTitle(e.target.value)}
                                  />
                                  <label className="setting-check">
                                    <input
                                      type="radio"
                                      name="newLocationKind"
                                      checked={newLocationKind === "cwd"}
                                      onChange={() => setNewLocationKind("cwd")}
                                    />
                                    普通目录
                                  </label>
                                  {newLocationKind === "workspace" ? (
                                    <SettingsSelect
                                      label="工作区"
                                      value={newPath}
                                      className="binding-add-workspace-select"
                                      emptyLabel="选择工作区"
                                      options={workspaces.map((w) => ({ value: w.path, label: `${w.name}（${w.id}）`, shortLabel: w.name, description: w.path }))}
                                      onChange={(next) => setNewPath(next)}
                                    />
                                  ) : (
                                    <input
                                      className="input"
                                      placeholder="已有目录绝对路径或 ~/…"
                                      value={newPath}
                                      onChange={(e) => setNewPath(e.target.value)}
                                    />
                                  )}
                                </>
                              )}
                            </div>
                            <div className="binding-add-head">
                              <span>档位</span>
                              <SettingsSelect
                                label="档位"
                                value={addMode}
                                className="binding-add-mode-select"
                                options={BINDING_MODE_OPTIONS}
                                onChange={(next) => setAddMode(next as BotSessionMode)}
                              />
                              <button type="button" className="rowBtn" onClick={closeAddBinding} disabled={creating}>
                                取消
                              </button>
                              <button type="button" className="primaryButton" onClick={() => void submitNewBinding()} disabled={creating}>
                                {creating ? "提交中…" : "保存"}
                              </button>
                            </div>
                            {newBindingMsg ? <div className="ui-err">{newBindingMsg}</div> : null}
                          </div>
                        ) : null}
                        {bindingsMsg ? <span className="setting-savebar-msg" title={bindingsMsg}>{bindingsMsg}</span> : null}
                      </div>
                    ) : (
                      <div className="hint">绑定表读取中…</div>
                    )}
                  </section>
                  {/* 旧「人设」卡已移除（用户 2026-12-01 第三批定案，截图要求删除）：
                      bot.persona.path 不再投影到设置页（后端仍读该键作历史兜底）。
                      人设能力现由「机器人账号」卡的两个聊天人设下拉 +
                      「模式说明」卡的助理/超级助理注入开关承担。 */}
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
