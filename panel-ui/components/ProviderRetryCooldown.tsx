/**
 * 每供应商「重试与冷却策略」编辑器 —— 渠道页 / 兼容供应商页共用的通用组件
 * (2026-12-15 用户定案:逐供应商设置跟供应商走,不放设置页)。
 *
 * ⚠️ 为什么必须通用:同一份数据要在两类入口出现 —— 渠道页(trae/workbuddy/
 * minimax/codearts/astudio/插件渠道,ChannelPage)与兼容供应商页(qiniu/
 * sensenova/openrouter/…,ProvidersPage)。两边各写一套必然漂移。
 *
 * ## 数据落点(两个全局键,组件只编辑「当前 provider」那一份)
 * - `retry.provider_policies`:JSON 数组,引擎(core/scheduler/retry-policy.ts)
 *   只认这一个键。本组件只改数组里 `provider === 当前渠道` 的**第一个**条目的
 *   `rules`,其余条目**原样保留** —— merge 时绝不能按 UI 过滤后写回,否则会把
 *   别的供应商的策略删掉。
 * - `scheduler.cooldown_overrides`:{"<provider>": 冷却覆盖},只读写当前 provider
 *   那一项。2026-12-15 起值扩成三种形态(用户定案「固定时间段 + 固定时间点 +
 *   北京时间」,docs/cooldown-persistence-task.md §3.1):正数分钟 / `"HH:MM"` 北京
 *   时间点 / `"utc HH:MM"` UTC 时间点。时间点语义是「下一个该时刻」(mrouter 北京
 *   0 点、openrouter UTC 0 点这类日界额度用它;固定时长硬凑固定时刻,早上 8 点撞
 *   了冷到 8:10,而真正恢复点是次日 0 点,中间还要白撞 8 次)。
 *
 * ## 为什么规则要支持「消息匹配」(实测 requests-20261215.jsonl,984 种失败形态)
 * 同一 kind/status 下语义完全不同,只看错误码无法分流:
 * - sensenova 429 / `resource pool tpm exhausted`(33×)→ 短退避重试;
 * - workbuddy 429 / `code=6004 … 将在 2026-12-15 02:40:55 UTC+8 重置`(5×)
 *   → 勾「按消息时刻冷却」+ 不重试;
 * - workrally 402 / `积分不足`(7×)、codearts 400 / `TM.00001050 积分已耗尽`(3×)
 *   → 长冷却(额度耗尽,等它恢复前反复撞墙没有意义);
 * - trae 400 / `expr_path=usage`(2×)→ 不重试不冷却(我们自己的报文 bug)。
 *
 * ## 交互口径(与全站一致)
 * - **没有保存按钮**(用户 2026-10-31 定案):下拉/勾选 change 即存,文本框
 *   blur / 回车提交 —— 与 ChannelPage 的 ModelTable 同款「实时保存」契约。
 * - 本地基底**乐观更新**:连续快速编辑时后一次 merge 必须包含前一次的改动
 *   (否则 latest-wins 会把前一次丢掉);保存失败则 load() 从库里重读 = 回滚,
 *   界面不撒谎。
 * - 一行规则四个匹配条件全空时不允许保存(空 match 会命中该供应商的一切错误,
 *   后端深校验也会拦;前端先拦,免得整卡报错)。
 *
 * ## 已知限制(有意为之,范围约束)
 * 规则级只序列化本组件认识的字段;手写进库的规则级未知字段在下次保存时会被
 * 收敛成本组件的形状。**策略级**字段(model/maxRetries/backoff/retryableCodes)
 * 原样保留 —— 它们的编辑入口不在本组件(引擎按数组择优,手写仍有效)。
 *
 * ⚠️ 样式纪律(同 PluginAccountAccess):只用既有类名(.chan-card / .rows /
 * .rowCard / .ruleRowLine / .ruleField / .ruleUnit / .rule-err / .btn / .input
 * / .selectInput / .setting-check),不引入新类 —— 本任务的写入范围不含
 * panel-ui/styles.css。
 */
import React from "react";
import { rendererApi } from "../api";

/** 消息正则长度上限 —— 与引擎 MAX_MESSAGE_REGEX_LENGTH 一字不差(另写一份必漂移)。 */
const MAX_MESSAGE_REGEX_LENGTH = 512;

/** 引擎认的 kind 族(下拉候选;空 = 不限)。 */
const KIND_OPTIONS = [
  "rate_limit",
  "auth",
  "upstream",
  "bad_request",
  "timeout",
  "connection",
  "quota_exhausted",
] as const;

/* ── 默认冷却覆盖三形态(2026-12-15,与引擎 core/scheduler/cooldown-target.ts 同口径) ── */

/**
 * 冷却覆盖值的形态。
 * - `minutes`:固定时长(分钟),写回时是正数(number);
 * - `beijing`:北京时间点,写回时是 `"HH:MM"`(裸写 = 北京);
 * - `utc`:UTC 时间点,写回时是 `"utc HH:MM"`。
 */
type CooldownMode = "minutes" | "beijing" | "utc";

/** 默认冷却的草稿:形态 + 文本值(空串 = 删除该 provider 的覆盖,回落全局 floor)。 */
interface CooldownDraft {
  mode: CooldownMode;
  value: string;
}

/** HH:MM(允许单位数小时 "8:00")→ 当日分钟数 0..1439;不合法 → null。与引擎 minuteOfDayOf 同口径。 */
function parseHHMM(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (m === null) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 默认冷却草稿 → 前端校验(与后端 validateCooldownOverrides 同口径)。null = 通过。 */
function cooldownDraftProblem(d: CooldownDraft): string | null {
  if (d.value.trim() === "") return null; // 留空 = 删除覆盖(合法)
  if (d.mode === "minutes") {
    const n = Number(d.value.trim());
    if (!Number.isFinite(n) || n <= 0) return "固定时长必须是正数分钟(如 15)";
    return null;
  }
  if (parseHHMM(d.value) === null) {
    return d.mode === "utc"
      ? `UTC 时间点必须是 HH:MM(00:00–23:59),如 00:00`
      : `北京时间点必须是 HH:MM(00:00–23:59),如 00:00`;
  }
  return null;
}

/**
 * 默认冷却草稿 → 写进 `scheduler.cooldown_overrides[provider]` 的值(shape 见引擎
 * `parseCooldownOverride`):时长 → number;北京 → `"HH:MM"`;UTC → `"utc HH:MM"`。
 *
 * 归一化为补零 HH:MM(与引擎的 `padHHMM` 输出一致),让同一时刻的不同写法落库同形。
 */
function cooldownValueOf(d: CooldownDraft): number | string {
  const text = d.value.trim();
  if (d.mode === "minutes") return Number(text);
  const minuteOfDay = parseHHMM(text)!;
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return d.mode === "utc" ? `utc ${hh}:${mm}` : `${hh}:${mm}`;
}

/** 存储值 → 草稿(读入回显);数字 → minutes,字符串 → 解析 utc/beijing 前缀与 HH:MM。 */
function cooldownDraftFromValue(value: unknown): CooldownDraft {
  if (typeof value === "number" && Number.isFinite(value) && value > 0) {
    return { mode: "minutes", value: String(value) };
  }
  if (typeof value === "string") {
    const text = value.trim();
    const prefixed = /^(beijing|utc)\s+(.+)$/i.exec(text);
    if (prefixed !== null) {
      return {
        mode: prefixed[1]!.toLowerCase() === "utc" ? "utc" : "beijing",
        value: prefixed[2]!.trim(),
      };
    }
    if (text !== "") return { mode: "beijing", value: text };
  }
  return { mode: "minutes", value: "" };
}

/** 冷却覆盖的三种形态下拉(标签/值域见 CooldownMode)。 */
const COOLDOWN_MODE_OPTIONS: ReadonlyArray<{ value: CooldownMode; label: string }> = [
  { value: "minutes", label: "固定时长" },
  { value: "beijing", label: "北京时间点" },
  { value: "utc", label: "UTC 时间点" },
];

/* ── 存储形状(引擎 ProviderRetryPolicy 的 JSON 形态;只声明本组件用到的字段) ── */

interface RetryRuleJson {
  match?: Record<string, unknown>;
  action?: Record<string, unknown>;
}

type PolicyEntryJson = Record<string, unknown>;

/* ── 草稿形状(输入框文本态;序列化时才转成 JSON) ── */

/** 一条规则的草稿:全部用 string 存,空串 = 不限/未声明。 */
interface RuleDraft {
  /** 错误族;空 = 不限。 */
  kind: string;
  /** HTTP 状态码文本;空 = 不限。 */
  status: string;
  /** 上游业务码;空 = 不限(11140 / 6004 / TM.00001050)。 */
  code: string;
  /** 消息正则;空 = 不限(匹配 detail + 上游原文,换行拼接)。 */
  message: string;
  /** 是否重试的三态:空 = 不裁决(回落可重试错误码白名单)。 */
  retry: "" | "yes" | "no";
  /** 冷却档位;custom = 显式秒数。 */
  cooldown: "" | "none" | "short" | "long" | "custom";
  /** cooldown === "custom" 时的秒数文本。 */
  cooldownSeconds: string;
  /** 从消息解析重置时刻(workbuddy 6004 那种「将在 X 重置」)。 */
  cooldownFromMessage: boolean;
  /** 丢参重试(reasoning_effort)。 */
  stripReasoningEffort: boolean;
  /** 后台续期凭据;三态:空 = 不裁决。 */
  refreshCredential: "" | "yes" | "no";
  /** 账号级终态(11140 那种:不重试、不换号)。 */
  banAccount: boolean;
}

function blankRule(): RuleDraft {
  return {
    kind: "",
    status: "",
    code: "",
    message: "",
    retry: "",
    cooldown: "",
    cooldownSeconds: "",
    cooldownFromMessage: false,
    stripReasoningEffort: false,
    refreshCredential: "",
    banAccount: false,
  };
}

/* ── 草稿 ↔ JSON ── */

/** 存储里的规则 → 草稿(读入)。 */
function ruleFromJson(rule: unknown): RuleDraft {
  const d = blankRule();
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return d;
  const match = (rule as Record<string, unknown>)["match"];
  const action = (rule as Record<string, unknown>)["action"];
  if (match !== null && typeof match === "object" && !Array.isArray(match)) {
    const m = match as Record<string, unknown>;
    if (typeof m["kind"] === "string") d.kind = m["kind"];
    if (typeof m["status"] === "number") d.status = String(m["status"]);
    if (typeof m["code"] === "string") d.code = m["code"];
    if (typeof m["message"] === "string") d.message = m["message"];
  }
  if (action !== null && typeof action === "object" && !Array.isArray(action)) {
    const a = action as Record<string, unknown>;
    if (a["retry"] === true) d.retry = "yes";
    else if (a["retry"] === false) d.retry = "no";
    const cd = a["cooldown"];
    if (typeof cd === "number") {
      d.cooldown = "custom";
      d.cooldownSeconds = String(cd);
    } else if (cd === "none" || cd === "short" || cd === "long") {
      d.cooldown = cd;
    }
    d.cooldownFromMessage = a["cooldownFromMessage"] === true;
    d.stripReasoningEffort = a["stripReasoningEffort"] === true;
    if (a["refreshCredential"] === true) d.refreshCredential = "yes";
    else if (a["refreshCredential"] === false) d.refreshCredential = "no";
    d.banAccount = a["banAccount"] === true;
  }
  return d;
}

/** 草稿 → 存储规则。只写「用户明确表达了的」字段,空串一律不落键。 */
function ruleToJson(d: RuleDraft): RetryRuleJson {
  const match: Record<string, unknown> = {};
  if (d.kind !== "") match.kind = d.kind;
  if (d.status.trim() !== "") match.status = Number(d.status.trim());
  if (d.code.trim() !== "") match.code = d.code.trim();
  if (d.message.trim() !== "") match.message = d.message.trim();
  const action: Record<string, unknown> = {};
  if (d.retry === "yes") action.retry = true;
  else if (d.retry === "no") action.retry = false;
  if (d.cooldown === "custom") action.cooldown = Number(d.cooldownSeconds.trim());
  else if (d.cooldown !== "") action.cooldown = d.cooldown;
  if (d.cooldownFromMessage) action.cooldownFromMessage = true;
  if (d.stripReasoningEffort) action.stripReasoningEffort = true;
  if (d.refreshCredential === "yes") action.refreshCredential = true;
  else if (d.refreshCredential === "no") action.refreshCredential = false;
  if (d.banAccount) action.banAccount = true;
  return { match, action };
}

/** 行级校验(保存前的前端闸;后端深校验兜底同一套口径)。返回 null = 通过。 */
function ruleProblem(r: RuleDraft): string | null {
  if (r.kind === "" && r.status.trim() === "" && r.code.trim() === "" && r.message.trim() === "") {
    return "至少填一个匹配条件 —— 四项全空的规则会命中该供应商的一切错误";
  }
  if (r.status.trim() !== "" && !/^\d+$/.test(r.status.trim())) {
    return "状态码必须是整数(如 429),留空 = 不限";
  }
  if (r.message.trim() !== "") {
    if (r.message.length > MAX_MESSAGE_REGEX_LENGTH) {
      return `消息正则超过 ${MAX_MESSAGE_REGEX_LENGTH} 字符(实际 ${r.message.length})`;
    }
    try {
      void new RegExp(r.message.trim());
    } catch (e) {
      return `消息正则无法编译:${e instanceof Error ? e.message : String(e)}`;
    }
  }
  if (r.cooldown === "custom") {
    const n = Number(r.cooldownSeconds.trim());
    if (r.cooldownSeconds.trim() === "" || !Number.isInteger(n) || n < 0) {
      return "自定义冷却必须是非负整数秒";
    }
  }
  return null;
}

/** 解析 setting 里的策略 JSON;空串/坏 JSON → 空数组(引擎「按未配置处理」同口径)。 */
function parsePolicies(text: string | undefined): PolicyEntryJson[] {
  const t = (text ?? "").trim();
  if (t === "") return [];
  try {
    const parsed: unknown = JSON.parse(t);
    return Array.isArray(parsed) ? (parsed as PolicyEntryJson[]) : [];
  } catch {
    return [];
  }
}

/** 解析 cooldown_overrides;空串/坏 JSON → 空 map(值是 number | "HH:MM" | "utc HH:MM")。 */
function parseOverrides(text: string | undefined): Record<string, unknown> {
  const t = (text ?? "").trim();
  if (t === "") return {};
  try {
    const parsed: unknown = JSON.parse(t);
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return {};
    return parsed as Record<string, unknown>;
  } catch {
    return {};
  }
}

/**
 * 组件本体。props 只有 provider —— 数据自取自存(getSettings / saveSettings),
 * 不依赖父页面的任何状态(两类入口的数据形态完全不同,组件自包含最稳)。
 */
export function ProviderRetryCooldown(props: { provider: string }): React.JSX.Element {
  const { provider } = props;

  const [loaded, setLoaded] = React.useState(false);
  const [error, setError] = React.useState("");
  /** 保存中(只作状态提示;控件不禁用 —— 实时保存口径下禁用会打断连续输入)。 */
  const [saving, setSaving] = React.useState(false);
  /** 该 provider 的默认冷却草稿(形态 + 值);value 空串 = 未覆盖(回落全局)。 */
  const [cooldownDraft, setCooldownDraft] = React.useState<CooldownDraft>({
    mode: "minutes",
    value: "",
  });
  /** 该 provider 的规则草稿。 */
  const [rules, setRules] = React.useState<RuleDraft[]>([]);

  /**
   * 本地基底 =「最后一次已知一致」的完整数据(乐观更新,保存失败由 load() 重置)。
   * - policies:整个策略数组(merge 时其它 provider 的条目从这里原样带走);
   * - entryIndex:当前 provider 的条目下标;null = 还没有(首次保存时追加)。
   *
   * ⚠️ 引擎的策略选择是「精确匹配首个胜」:多条同名条目是手写配置的病态,这里
   * 编辑**第一条**,其余原样保留 —— merge 永不删别人的数据。
   */
  const baseRef = React.useRef<{
    policies: PolicyEntryJson[];
    overrides: Record<string, unknown>;
    entryIndex: number | null;
  }>({ policies: [], overrides: {}, entryIndex: null });

  /**
   * 待写队列(每键 latest-wins):最新一次 commit 的落库文本。保存是异步的,而
   * 实时保存允许连续触发(下拉一路选下去);在途保存结束时若队列又有新值,再冲
   * 一次 —— 保证最后一次操作的值最终落库,且不会乱序。
   */
  const pendingRef = React.useRef<{ policies?: string; cooldownOverrides?: string } | null>(null);
  const busyRef = React.useRef(false);

  /** 从库里读一次初始值;只在挂载与「失败回滚」时调用(setting 表是本地库,不打上游)。 */
  async function load(): Promise<void> {
    try {
      const read = await rendererApi.getSettings();
      const policies = parsePolicies(read.values["retry.provider_policies"]);
      const overrides = parseOverrides(read.values["scheduler.cooldown_overrides"]);
      const entryIndex = policies.findIndex((e) => e["provider"] === provider);
      baseRef.current = { policies, overrides, entryIndex: entryIndex >= 0 ? entryIndex : null };
      const entryRules: unknown =
        entryIndex >= 0 ? (policies[entryIndex]!["rules"] as unknown) : undefined;
      setRules(Array.isArray(entryRules) ? (entryRules as unknown[]).map((r) => ruleFromJson(r)) : []);
      setCooldownDraft(cooldownDraftFromValue(overrides[provider]));
      setError("");
    } catch (e) {
      setError(e instanceof Error ? e.message : String(e));
    } finally {
      setLoaded(true);
    }
  }

  React.useEffect(() => {
    void load();
    // provider 由父页面传入且组件挂在对应卡片里,正常不换;真换了也按新 id 重读。
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [provider]);

  /** 冲写队列:把 pendingRef 里的最新值真正落库;在途时新 commit 只入队,结束后续冲。 */
  async function flush(): Promise<void> {
    if (busyRef.current) return;
    busyRef.current = true;
    setSaving(true);
    try {
      while (pendingRef.current !== null) {
        const next = pendingRef.current;
        pendingRef.current = null;
        const payload: Record<string, string> = {};
        if (next.policies !== undefined) payload["retry.provider_policies"] = next.policies;
        if (next.cooldownOverrides !== undefined) {
          payload["scheduler.cooldown_overrides"] = next.cooldownOverrides;
        }
        try {
          const r = await rendererApi.saveSettings(payload);
          if (!r.ok) {
            // 深校验拒绝等:重读 = 回滚,界面不撒谎(与 ModelTable.commitEdit 同口径)。
            setError(r.message ?? "保存失败");
            await load();
            return;
          }
        } catch (e) {
          setError(e instanceof Error ? e.message : String(e));
          await load();
          return;
        }
      }
      setError("");
    } finally {
      busyRef.current = false;
      setSaving(false);
    }
  }

  /**
   * 提交规则表(实时保存的 commit 点:下拉/勾选 change、文本框 blur/回车、删除行)。
   * 有任何一行不过校验 → 只更新草稿、不落库(行内提示已经指明问题)。
   */
  function commitRules(nextRules: RuleDraft[]): void {
    setRules(nextRules);
    if (nextRules.some((r) => ruleProblem(r) !== null)) return;
    const jsonRules = nextRules.map(ruleToJson);
    const base = baseRef.current;
    let nextPolicies: PolicyEntryJson[];
    if (base.entryIndex !== null) {
      // 编辑现有条目:保留该条目策略级的其它字段(model/maxRetries/backoff/…)。
      nextPolicies = [...base.policies];
      nextPolicies[base.entryIndex] = { ...base.policies[base.entryIndex]!, rules: jsonRules };
    } else {
      // 首次添加:追加在数组末尾(引擎按「精确 provider > "*"」选择,顺序无歧义)。
      nextPolicies = [...base.policies, { provider, rules: jsonRules }];
      baseRef.current = { ...base, policies: nextPolicies, entryIndex: nextPolicies.length - 1 };
      // ↑ entryIndex 立即指向新条目:同一次 flush 里的后续 commit 才能编辑它。
      // 保存若失败,load() 会重建基底,乐观更新无残留。
    }
    baseRef.current = { ...baseRef.current, policies: nextPolicies };
    pendingRef.current = { ...pendingRef.current, policies: JSON.stringify(nextPolicies) };
    void flush();
  }

  /**
   * 提交默认冷却(空值 = 删除该 provider 的覆盖,回落全局 floor)。
   *
   * 三形态(2026-12-15,与引擎 parseCooldownOverride 同口径):时长 → number;
   * 北京点 → "HH:MM"(裸写 = 北京);UTC 点 → "utc HH:MM"。坏值 → 提示 + **不保存**
   * (保留草稿让用户改,不静默吞掉)。
   */
  function commitCooldown(draft: CooldownDraft): void {
    const problem = cooldownDraftProblem(draft);
    if (problem !== null) {
      // 只在提示行显示问题(见渲染):error 是「保存失败」级别,不拿它当输入提示。
      return;
    }
    if (draft.value.trim() === "") {
      const next: Record<string, unknown> = { ...baseRef.current.overrides };
      delete next[provider];
      baseRef.current = { ...baseRef.current, overrides: next };
      pendingRef.current = { ...pendingRef.current, cooldownOverrides: JSON.stringify(next) };
      void flush();
      return;
    }
    const next = { ...baseRef.current.overrides, [provider]: cooldownValueOf(draft) };
    baseRef.current = { ...baseRef.current, overrides: next };
    pendingRef.current = { ...pendingRef.current, cooldownOverrides: JSON.stringify(next) };
    void flush();
  }

  /* ── 行编辑(patch 只改草稿;文本控件在 blur/回车才 commit 整表) ── */

  function patchRule(i: number, patch: Partial<RuleDraft>): void {
    setRules((rows) => rows.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  /** 文本控件的 commit 点:blur 或回车。非法行不落库(行内已提示)。 */
  function commitRuleText(i: number): void {
    if (rules[i] === undefined) return;
    commitRules(rules);
  }

  /** 回车即提交(与 ModelTable 的回车语义一致:blur 由 onKeyDown 触发)。 */
  function onRuleKeyDown(ev: React.KeyboardEvent): void {
    if (ev.key !== "Enter") return;
    (ev.target as HTMLElement | null)?.blur?.();
  }

  /** patch + commit 的合体(下拉/勾选 change 即存)。 */
  function commitPatch(i: number, patch: Partial<RuleDraft>): void {
    commitRules(rules.map((r, idx) => (idx === i ? { ...r, ...patch } : r)));
  }

  function removeRule(i: number): void {
    commitRules(rules.filter((_r, idx) => idx !== i));
  }

  function addRule(): void {
    // 新行四项全空 = 非法,不会触发保存;填上第一个匹配条件后的第一次 commit
    // 才落库 —— 「+ 新增规则」永远不会写出垃圾规则。
    setRules((rows) => [...rows, blankRule()]);
  }

  /* ── 渲染 ── */

  return (
    <article className="chan-card">
      <header className="chan-head">
        <h3>重试与冷却</h3>
        <span className="pill" title="该供应商的消息级规则条数(按序首个命中生效)">
          {rules.length} 条规则
        </span>
        {saving ? <span className="hint">保存中…</span> : null}
      </header>

      {error ? (
        <p className="chan-hint warn-line" role="alert">
          {error}
        </p>
      ) : null}

      {!loaded ? (
        <p className="chan-hint">加载中…</p>
      ) : (
        <>
          {/* 段一:默认冷却。scheduler.cooldown_overrides 里该 provider 那一项,三形态
              (2026-12-15 用户定案:固定时长 / 北京时间点 / UTC 时间点);空 = 未覆盖
              (全局冷却生效)。时间点语义 = 「下一个该时刻」,日界额度(mrouter 北京 0 点、
              openrouter UTC 0 点)用它,别拿固定时长硬凑。 */}
          <div className="rowHead">
            <label className="chan-hint" htmlFor={`rc-cooldown-${provider}`}>
              默认冷却
            </label>
            <select
              className="input selectInput ruleField"
              aria-label="默认冷却形态"
              title="时长 = 等 N 分钟;时间点 = 等下一个该时刻(早上 8 点撞额度,北京 0 点重置就写 00:00)"
              value={cooldownDraft.mode}
              onChange={(ev) => {
                const mode = ev.target.value as CooldownMode;
                // 形态切换后旧值可能不再合法(如 15 分钟切到北京时间点 → "15" 不是 HH:MM):
                // 不替用户清空/换算,保留原值让提示行说清楚,改对了才保存。
                setCooldownDraft({ ...cooldownDraft, mode });
                commitCooldown({ ...cooldownDraft, mode });
                // 切走时旧形态的「保存失败」横幅已不适用,清掉免得误导。
                setError("");
              }}
            >
              {COOLDOWN_MODE_OPTIONS.map((o) => (
                <option key={o.value} value={o.value}>
                  {o.label}
                </option>
              ))}
            </select>
            <input
              id={`rc-cooldown-${provider}`}
              type={cooldownDraft.mode === "minutes" ? "number" : "text"}
              min={cooldownDraft.mode === "minutes" ? 1 : undefined}
              className="input ruleField ruleNum"
              placeholder={cooldownDraft.mode === "minutes" ? "如 15" : "如 00:00"}
              title={
                cooldownDraft.mode === "minutes"
                  ? "失败后常规冷却分钟数;留空 = 删除覆盖,回落全局冷却"
                  : cooldownDraft.mode === "utc"
                    ? "UTC 时间点(HH:MM):失败后冷到下一个该 UTC 时刻;留空 = 删除覆盖"
                    : "北京时间点(HH:MM,裸写即北京):失败后冷到下一个该北京时刻;留空 = 删除覆盖"
              }
              value={cooldownDraft.value}
              onChange={(ev) => setCooldownDraft({ ...cooldownDraft, value: ev.target.value })}
              onBlur={() => commitCooldown(cooldownDraft)}
              onKeyDown={(ev) => {
                if (ev.key === "Enter") commitCooldown(cooldownDraft);
              }}
            />
            {cooldownDraft.mode === "minutes" ? <span className="ruleUnit">分钟</span> : null}
          </div>
          {cooldownDraftProblem(cooldownDraft) !== null ? (
            <p className="chan-hint warn-line">{cooldownDraftProblem(cooldownDraft)}</p>
          ) : null}

          {/* 段二:消息级规则表。一行一条,按序首个命中生效,优先于错误码白名单。 */}
          {rules.length === 0 ? (
            <p className="chan-hint">
              还没有消息级规则 —— 同一 429 下「tpm 限额」该短退避重试、「积分已耗尽」
              该长冷却换号、「将在 X 重置」该按消息时刻冷却,只看错误码分不出来。
            </p>
          ) : (
            <ul className="rows">
              {rules.map((r, i) => {
                const problem = ruleProblem(r);
                return (
                  <li key={i} className={"rowCard ruleRowCard" + (problem ? " hasError" : "")}>
                    {/* 匹配条件一行:kind / status / code / message(全部满足才命中)。 */}
                    <div className="ruleRowLine">
                      <select
                        className="input selectInput ruleField ruleProvider"
                        title="错误族(kind),与状态码/业务码/消息同时满足才命中;不限 = 任何族"
                        value={r.kind}
                        onChange={(ev) => commitPatch(i, { kind: ev.target.value })}
                      >
                        <option value="">族:不限</option>
                        {KIND_OPTIONS.map((k) => (
                          <option key={k} value={k}>
                            {k}
                          </option>
                        ))}
                      </select>
                      <input
                        type="number"
                        className="input ruleField ruleNum"
                        title="HTTP 状态码(如 429 / 402);留空 = 不限"
                        placeholder="状态码"
                        value={r.status}
                        onChange={(ev) => patchRule(i, { status: ev.target.value })}
                        onBlur={() => commitRuleText(i)}
                        onKeyDown={onRuleKeyDown}
                      />
                      <input
                        type="text"
                        className="input ruleField ruleExpiry"
                        title="上游业务码(如 11140 / 6004 / TM.00001050);留空 = 不限"
                        placeholder="业务码"
                        value={r.code}
                        onChange={(ev) => patchRule(i, { code: ev.target.value })}
                        onBlur={() => commitRuleText(i)}
                        onKeyDown={onRuleKeyDown}
                      />
                      <input
                        type="text"
                        className="input ruleField ruleModel"
                        title="消息正则(匹配错误 detail + 上游原文,换行拼接);留空 = 不限。例:将在.*重置"
                        placeholder="消息正则,如 将在.*重置"
                        value={r.message}
                        onChange={(ev) => patchRule(i, { message: ev.target.value })}
                        onBlur={() => commitRuleText(i)}
                        onKeyDown={onRuleKeyDown}
                      />
                    </div>
                    {/* 处置一行:retry / cooldown / 按消息时刻冷却 / 丢参 / 续期 / 封号。 */}
                    <div className="ruleRowLine">
                      <select
                        className="input selectInput ruleField"
                        title="是否重试/换档;不限 = 回落可重试错误码白名单"
                        value={r.retry}
                        onChange={(ev) =>
                          commitPatch(i, { retry: ev.target.value as RuleDraft["retry"] })
                        }
                      >
                        <option value="">重试:不限</option>
                        <option value="yes">重试</option>
                        <option value="no">不重试</option>
                      </select>
                      <select
                        className="input selectInput ruleField"
                        title="冷却档位:none 只记账不熔断 / short 常规冷却 / long 24 小时(额度耗尽用) / 自定义秒数;不限 = 不裁决"
                        value={r.cooldown}
                        onChange={(ev) =>
                          commitPatch(i, { cooldown: ev.target.value as RuleDraft["cooldown"] })
                        }
                      >
                        <option value="">冷却:不限</option>
                        <option value="none">不冷却</option>
                        <option value="short">短冷却</option>
                        <option value="long">长冷却(24h)</option>
                        <option value="custom">自定义秒数…</option>
                      </select>
                      {r.cooldown === "custom" ? (
                        <input
                          type="number"
                          min={0}
                          className="input ruleField ruleNum"
                          title="自定义冷却秒数"
                          placeholder="秒"
                          value={r.cooldownSeconds}
                          onChange={(ev) => patchRule(i, { cooldownSeconds: ev.target.value })}
                          onBlur={() => commitRuleText(i)}
                          onKeyDown={onRuleKeyDown}
                        />
                      ) : null}
                      <label
                        className="setting-check"
                        title="从错误消息里解析「将在 X 重置」的时刻,冷到那一刻为止(workbuddy 6004 那种)"
                      >
                        <input
                          type="checkbox"
                          checked={r.cooldownFromMessage}
                          onChange={(ev) => commitPatch(i, { cooldownFromMessage: ev.target.checked })}
                        />
                        按消息时刻冷却
                      </label>
                      <label
                        className="setting-check"
                        title="重试时丢掉 reasoning_effort 参数(上游点名拒绝该参数时用)"
                      >
                        <input
                          type="checkbox"
                          checked={r.stripReasoningEffort}
                          onChange={(ev) => commitPatch(i, { stripReasoningEffort: ev.target.checked })}
                        />
                        丢参重试
                      </label>
                      <select
                        className="input selectInput ruleField"
                        title="后台续期凭据;风控类错误要选「不续期」(刷新凭据只会把风控触发得更勤)"
                        value={r.refreshCredential}
                        onChange={(ev) =>
                          commitPatch(i, {
                            refreshCredential: ev.target.value as RuleDraft["refreshCredential"],
                          })
                        }
                      >
                        <option value="">续期:不限</option>
                        <option value="yes">后台续期</option>
                        <option value="no">不续期</option>
                      </select>
                      <label
                        className="setting-check"
                        title="账号级终态:不重试、不换号(11140 那种设备封禁的连坐风险)"
                      >
                        <input
                          type="checkbox"
                          checked={r.banAccount}
                          onChange={(ev) => commitPatch(i, { banAccount: ev.target.checked })}
                        />
                        封号处理
                      </label>
                      <button
                        type="button"
                        className="rowBtn danger ruleDel"
                        title="删除这条规则"
                        onClick={() => removeRule(i)}
                      >
                        删除
                      </button>
                    </div>
                    {problem ? <p className="rule-err">{problem}</p> : null}
                  </li>
                );
              })}
            </ul>
          )}

          <div className="rowHead">
            <button type="button" className="btn btn-sm" onClick={addRule}>
              ＋ 新增规则
            </button>
            {/* 为什么需要消息匹配:一行实测对照,配置者不必翻文档(任务卡 §2.2)。 */}
            <span className="chan-hint">
              例:429 +「积分已耗尽」→ 不重试 + 长冷却;429 +「将在.*重置」→ 不重试 +
              按消息时刻冷却;429 +「tpm exhausted」→ 重试 + 短冷却。
            </span>
          </div>
        </>
      )}
    </article>
  );
}
