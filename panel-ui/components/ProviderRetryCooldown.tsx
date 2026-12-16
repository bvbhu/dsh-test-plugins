/**
 * 每供应商「重试与冷却策略」编辑器 —— 渠道页 / 兼容供应商页共用的通用组件
 * (2026-12-15 用户定案:逐供应商设置跟供应商走,不放设置页)。
 *
 * ⚠️ 为什么必须通用:同一份数据要在两类入口出现 —— 渠道页(trae/workbuddy/
 * minimax/codearts/astudio/插件渠道,ChannelPage)与兼容供应商页(qiniu/
 * sensenova/openrouter/…,ProvidersPage)。两边各写一套必然漂移。
 *
 * ## 数据落点(一个全局键,组件只编辑「当前 provider」那一份)
 * - `retry.provider_policies`:JSON 数组,引擎(core/scheduler/retry-policy.ts)
 *   只认这一个键。本组件只改数组里 `provider === 当前渠道` 的**第一个**条目的
 *   `rules`,其余条目**原样保留** —— merge 时绝不能按 UI 过滤后写回,否则会把
 *   别的供应商的策略删掉。
 * - `scheduler.cooldown_overrides` 本组件**不读不写**(2026-12-16 用户定案):
 *   该键不再承载 provider 冷却,引擎只把它当 `long` 档日界来源读。想要「冷到
 *   下一个日界」就在规则里给时间点形态的 `action.cooldown`(`"00:00"` 北京 /
 *   `"utc 00:00"`)—— 通过**匹配机制**表达,而不是隐式的全局覆盖表。
 *
 * ## ⚠️ 2026-12-16 用户定案「删除兜底规则和对应机制,只通过匹配机制匹配主要错误」
 * - 「兜底规则」(`match:{}`)机制已删:本组件不再有「兜底冷却」编辑块;库里
 *   残留的空匹配规则读入时**丢弃**(正式清理走 `scripts/remove-fallback-rules.mjs`),
 *   保存后自然消失 —— 与用户「清掉,兜底规则也清」一致。
 * - 429 的等待间隔 = 规则 `action.cooldown` 秒数(没配走通用退避);全局
 *   `retry.rate_limit_*` 四项设置已删。
 *
 * ## ⚠️ 2026-12-16 用户定案:三个下拉的语义
 * - **冷却下拉 7 项**(替换原来的「不限/不冷却/短/长/自定义秒数」):
 *   默认(全局 N 分钟，N 取 `retry.logical_cooldown`，读不到按 15)/
 *   指定时长（秒）→ `action.cooldown: <秒数>` /
 *   指定时长（分钟）→ `×60` 转秒存 /
 *   指定时间（UTC）→ `"utc HH:MM"`（冷到下一个该 UTC 时刻）/
 *   指定时间（北京）→ `"HH:MM"`（裸写即北京）/
 *   不冷却（不熔断）→ `"none"` /
 *   从消息中读取 → `cooldownFromMessage: true`（独立字段，引擎里优先级最高）。
 *   旧档 `short`/`long` 仅在库里真是它时才出现在下拉里（手写规则不丢）。
 * - **重试下拉只剩两项**(重试/不重试):库里没写 `retry` 的显示为「重试」选中,
 *   不动它保存时**不写键**（不改规则语义）。
 * - **续期下拉移除**(用户:「续期直接移除，固定让插件处理」):草稿字段
 *   `refreshCredential` 保留为不可见透传 —— 手写的 `false` 被编辑抹掉会
 *   让风控码误触发续期(内置规则 trae-risk-control-4015 就锁了它)。
 *
 * ## 为什么规则要支持「消息匹配」(实测 requests-20261215.jsonl,984 种失败形态)
 * 同一 kind/status 下语义完全不同,只看错误码无法分流:
 * - sensenova 429 / `resource pool tpm exhausted`(33×)→ 短退避重试;
 * - workbuddy 429 / `code=6004 … 将在 2026-12-15 02:40:55 UTC+8 重置`(5×)
 *   → 冷却选「从消息中读取」+ 不重试;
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
 * - 一行规则四个匹配条件全空时不允许保存(不限条件规则要靠手写 JSON 表达,
 *   后端深校验接受它,但 UI 不主动生成 —— 免得「新增规则」一键写出吃掉全部
 *   窄规则的宽规则)。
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

/* ── 空匹配规则(已废弃)的识别 ── */

/**
 * 是不是「空匹配规则」(`match` 四项全空)。
 *
 * ⚠️ 2026-12-16 用户定案「删除兜底规则和对应机制」:这种规则不再由 UI 生成,
 * 库里残留的(迁移脚本 `migrate-cooldown-to-fallback-rules.mjs` 写入的或手写的)
 * 读入时**丢弃** —— 保存后自然消失;正式清理走 `scripts/remove-fallback-rules.mjs`。
 * 判据与引擎 `matchesRuleMatch` 一致:四个条件全是 undefined ⇒ 匹配一切。
 */
function isUnconditionalRuleJson(rule: unknown): boolean {
  if (rule === null || typeof rule !== "object" || Array.isArray(rule)) return false;
  const match = (rule as Record<string, unknown>)["match"];
  if (match === null || typeof match !== "object" || Array.isArray(match)) return false;
  return Object.keys(match as Record<string, unknown>).length === 0;
}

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
  /** 是否重试的三态:空 = 规则不写 retry(读回显示为「重试」;不动它保存就不写键)。 */
  retry: "" | "yes" | "no";
  /**
   * 冷却处置(2026-12-16 用户定案五项 + 「不冷却」):
   * - `""` = 默认(不写键,交下一层:全局 retry.logical_cooldown);
   * - `"seconds"` / `"minutes"` = 指定时长(分钟 ×60 转秒存);
   * - `"time-utc"` / `"time-beijing"` = 冷到**下一个**该时刻;
   * - `"none"` = 不冷却(只记账不熔断);
   * - `"short"` / `"long"` = 旧档,仅读回时保留(库里手写的),UI 不主动提供。
   */
  cooldown: "" | "none" | "seconds" | "minutes" | "time-utc" | "time-beijing" | "short" | "long";
  /** cooldown === "seconds" 时的秒数文本。 */
  cooldownSeconds: string;
  /** cooldown === "minutes" 时的分钟文本。 */
  cooldownMinutes: string;
  /** time-utc / time-beijing 时的时刻文本(HH:MM,24 小时制)。 */
  cooldownTime: string;
  /** 从消息解析重置时刻(workbuddy 6004 那种「将在 X 重置」)。冷却下拉「从消息中读取」的落库形态。 */
  cooldownFromMessage: boolean;
  /**
   * 后台续期凭据。⚠️ 2026-12-16 用户定案「续期直接移除,固定让插件处理」:
   * UI 不再暴露(续期由各渠道插件 + 内置规则 trae-risk-control-4015 决定),
   * 但**草稿字段保留为不可见透传** —— 手写规则里的 refreshCredential:false
   * 若被编辑抹掉,风控码就会误触发续期;引擎判据(gateway-upstream.ts 的
   * `!== false`)与内置规则都继续读这个字段。
   */
  refreshCredential: "" | "yes" | "no";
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
    cooldownMinutes: "",
    cooldownTime: "",
    cooldownFromMessage: false,
    refreshCredential: "",
  };
}

/* ── 时间点形态的冷却(与引擎 core/scheduler/cooldown-target.ts 的
 * parseCooldownOverride 同口径;panel-ui 不 import core —— client bundle
 * 不因此膨胀。改引擎那份时这里要同步)。── */

/** HH:MM(允许单位数小时 "8:00")→ 当日分钟数 0..1439;不合法 → null。 */
export function parseHHMM(text: string): number | null {
  const m = /^(\d{1,2}):(\d{2})$/.exec(text.trim());
  if (m === null) return null;
  const hour = Number(m[1]);
  const minute = Number(m[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 补零归一(8:0 → 08:00;与引擎 padHHMM 输出同形,同一时刻不同书写落库同形)。 */
function padHHMM(minuteOfDay: number): string {
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * 存储值 → 时间点草稿。认 `"HH:MM"`(裸写 = 北京)/ `"utc HH:MM"` /
 * `"beijing HH:MM"`(与引擎 parseCooldownOverride 一致);其余(含裸数字串、
 * 非法时刻)→ null —— 引擎对不认识的字符串整条丢弃,这里读回时不冒充。
 */
export function parseTimepointCooldown(
  value: string,
): { tz: "beijing" | "utc"; at: string } | null {
  const text = value.trim();
  if (text === "") return null;
  const prefixed = /^(beijing|utc)\s+(.+)$/i.exec(text);
  const tz: "beijing" | "utc" =
    prefixed !== null && prefixed[1]!.toLowerCase() === "utc" ? "utc" : "beijing";
  const at = (prefixed === null ? text : prefixed[2]!.trim());
  if (parseHHMM(at) === null) return null;
  return { tz, at };
}

/* ── 草稿 ↔ JSON ── */

/** 存储里的规则 → 草稿(读入)。导出供单测(序列化往返锁死)。 */
export function ruleFromJson(rule: unknown): RuleDraft {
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
      // 秒 → 显示形态:整除 60 且 >0 用「分钟」(900 → 15 分钟);其余用「秒」
      // (90 → 90 秒;0 特判为秒 —— 0 分钟无意义)。存储值不歧义,只选展示形态。
      if (cd > 0 && Number.isInteger(cd) && cd % 60 === 0) {
        d.cooldown = "minutes";
        d.cooldownMinutes = String(cd / 60);
      } else {
        d.cooldown = "seconds";
        d.cooldownSeconds = String(cd);
      }
    } else if (cd === "none" || cd === "short" || cd === "long") {
      d.cooldown = cd;
    } else if (typeof cd === "string") {
      // 时间点形态("00:00" 北京 / "utc 00:00"):读回还原成草稿,别显示成乱值。
      const tp = parseTimepointCooldown(cd);
      if (tp !== null) {
        d.cooldown = tp.tz === "utc" ? "time-utc" : "time-beijing";
        d.cooldownTime = tp.at;
      }
      // 认不出的字符串(引擎会整条丢弃)不还原 —— 规则表按空白行处理,
      // 保存时收敛成用户明确表达的形态(与「未知字段收敛」同一既有纪律)。
    }
    d.cooldownFromMessage = a["cooldownFromMessage"] === true;
    if (a["refreshCredential"] === true) d.refreshCredential = "yes";
    else if (a["refreshCredential"] === false) d.refreshCredential = "no";
  }
  return d;
}

/** 草稿 → 存储规则。只写「用户明确表达了的」字段,空串一律不落键。导出供单测。 */
export function ruleToJson(d: RuleDraft): RetryRuleJson {
  const match: Record<string, unknown> = {};
  if (d.kind !== "") match.kind = d.kind;
  if (d.status.trim() !== "") match.status = Number(d.status.trim());
  if (d.code.trim() !== "") match.code = d.code.trim();
  if (d.message.trim() !== "") match.message = d.message.trim();
  const action: Record<string, unknown> = {};
  if (d.retry === "yes") action.retry = true;
  else if (d.retry === "no") action.retry = false;
  if (d.cooldown === "seconds") action.cooldown = Number(d.cooldownSeconds.trim());
  else if (d.cooldown === "minutes") {
    // 用户填分钟 ⇒ ×60 转秒存(引擎 action.cooldown 的数字语义是秒)。
    action.cooldown = Number(d.cooldownMinutes.trim()) * 60;
  } else if (d.cooldown === "time-utc" || d.cooldown === "time-beijing") {
    // 归一成补零写法("8:0" → "08:00");UTC 带前缀,北京裸写 ——
    // 与引擎 parseCooldownOverride 的存储形态一致。
    const minuteOfDay = parseHHMM(d.cooldownTime)!;
    action.cooldown =
      d.cooldown === "time-utc" ? `utc ${padHHMM(minuteOfDay)}` : padHHMM(minuteOfDay);
  }
  else if (d.cooldown !== "") action.cooldown = d.cooldown;
  if (d.cooldownFromMessage) action.cooldownFromMessage = true;
  if (d.refreshCredential === "yes") action.refreshCredential = true;
  else if (d.refreshCredential === "no") action.refreshCredential = false;
  return { match, action };
}

/** 行级校验(保存前的前端闸;后端深校验兜底同一套口径)。返回 null = 通过。导出供单测。 */
export function ruleProblem(r: RuleDraft): string | null {
  if (r.kind === "" && r.status.trim() === "" && r.code.trim() === "" && r.message.trim() === "") {
    return "至少填一个匹配条件(要匹配该供应商的一切错误,手写 match:{} 的 JSON)";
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
  if (cooldownProblem(r) !== null) return cooldownProblem(r);
  return null;
}

/** 冷却字段的单独校验(切「从消息中读取」时用来判断隐藏字段是否可保留)。导出供单测。 */
export function cooldownProblem(r: RuleDraft): string | null {
  if (r.cooldown === "seconds") {
    const n = Number(r.cooldownSeconds.trim());
    if (r.cooldownSeconds.trim() === "" || !Number.isInteger(n) || n < 0) {
      return "指定时长（秒）必须是非负整数";
    }
  }
  if (r.cooldown === "minutes") {
    const n = Number(r.cooldownMinutes.trim());
    if (r.cooldownMinutes.trim() === "" || !Number.isInteger(n) || n < 1) {
      return "指定时长（分钟）必须是 ≥1 的整数(要 0 就用秒)";
    }
  }
  if ((r.cooldown === "time-utc" || r.cooldown === "time-beijing") &&
      parseHHMM(r.cooldownTime) === null) {
    return "时刻必须是 HH:MM(00:00–23:59,如 00:00 / 08:30)";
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
  /** 该 provider 的规则草稿。 */
  const [rules, setRules] = React.useState<RuleDraft[]>([]);
  /**
   * 全局泛用冷却(`retry.logical_cooldown`,分钟)—— 只用于「默认」选项的
   * label 显示(用户 2026-12-16:「默认」要显示当前设置值,别让用户猜);
   * 读不到按引擎缺省 15。设置页已不露出该项(hidden),这里读值不提供编辑。
   */
  const [globalCooldownMin, setGlobalCooldownMin] = React.useState("15");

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
    entryIndex: number | null;
  }>({ policies: [], entryIndex: null });

  /**
   * 待写队列(latest-wins):最新一次 commit 的落库文本。保存是异步的,而
   * 实时保存允许连续触发(下拉一路选下去);在途保存结束时若队列又有新值,再冲
   * 一次 —— 保证最后一次操作的值最终落库,且不会乱序。
   */
  const pendingRef = React.useRef<{ policies?: string } | null>(null);
  const busyRef = React.useRef(false);

  /** 从库里读一次初始值;只在挂载与「失败回滚」时调用(setting 表是本地库,不打上游)。 */
  async function load(): Promise<void> {
    try {
      const read = await rendererApi.getSettings();
      const policies = parsePolicies(read.values["retry.provider_policies"]);
      setGlobalCooldownMin((read.values["retry.logical_cooldown"] ?? "").trim() || "15");
      const entryIndex = policies.findIndex((e) => e["provider"] === provider);
      baseRef.current = { policies, entryIndex: entryIndex >= 0 ? entryIndex : null };
      const entryRules: unknown =
        entryIndex >= 0 ? (policies[entryIndex]!["rules"] as unknown) : undefined;
      const list: unknown[] = Array.isArray(entryRules) ? (entryRules as unknown[]) : [];
      // 空匹配规则(已废弃的「兜底规则」,2026-12-16 删除)读入时丢弃:
      // UI 不再有它的编辑块,留在表里只会挡保存(全空行不合法)。
      const normal = list.filter((r) => !isUnconditionalRuleJson(r));
      setRules(normal.map((r) => ruleFromJson(r)));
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

  /** 把规则数组写回策略数组(merge:其它 provider 的条目原样带走)。 */
  function writeRules(nextRules: RuleDraft[]): void {
    const base = baseRef.current;
    const jsonRules = nextRules.map(ruleToJson);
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
   * 提交规则表(实时保存的 commit 点:下拉/勾选 change、文本框 blur/回车、删除行)。
   * 有任何一行不过校验 → 只更新草稿、不落库(行内提示已经指明问题)。
   */
  function commitRules(nextRules: RuleDraft[]): void {
    setRules(nextRules);
    if (nextRules.some((r) => ruleProblem(r) !== null)) return;
    writeRules(nextRules);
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
          {/* 消息级规则表(2026-12-16 用户定案「只通过匹配机制匹配主要错误」:
              一行一条,按序首个命中生效,优先于错误码白名单)。 */}
          {rules.length > 0 ? (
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
                    {/* 处置一行:重试 / 冷却(五项 + 不冷却 + 从消息中读取) / 删除。
                        续期下拉已按 2026-12-16 用户定案移除(固定由插件/内置规则处理);
                        草稿字段保留为不可见透传,手写的 refreshCredential 不被编辑抹掉。 */}
                    <div className="ruleRowLine">
                      {(() => {
                        // 下拉的显示值:重试三态里 ""(库里没写 retry)显示为「重试」
                        // 选中 —— 不动它保存就不写键,不改规则语义。
                        const retryShown = r.retry === "" ? "yes" : r.retry;
                        // 冷却下拉的显示值:从消息中读取(优先级最高)压过档位;
                        // 旧档(short/long)仅当真在该值上时才出现在下拉里。
                        const cdShown = r.cooldownFromMessage ? "from-message" : r.cooldown;
                        return (
                          <>
                      <select
                        className="input selectInput ruleField"
                        title="是否重试/换档。旧规则没写 retry 的按可重试错误码白名单判定 —— 此处显示为「重试」;不动它保存时不会改写该字段"
                        value={retryShown}
                        onChange={(ev) =>
                          commitPatch(i, { retry: ev.target.value as "yes" | "no" })
                        }
                      >
                        <option value="yes">重试</option>
                        <option value="no">不重试</option>
                      </select>
                      <select
                        className="input selectInput ruleField"
                        title="默认 = 交全局冷却;指定时长(分钟按 ×60 转秒存);指定时间 = 冷到下一个该时刻(今天已过就是明天);不冷却 = 只记账不熔断;从消息中读取 = 解析错误文案里的重置时刻(引擎里优先级最高)"
                        value={cdShown}
                        onChange={(ev) => {
                          const v = ev.target.value as RuleDraft["cooldown"] | "from-message";
                          if (v === "from-message") {
                            // 保留原档位草稿不写丢:引擎里消息解析失败会回落到
                            // action.cooldown(级联,非互斥)。
                            commitPatch(i, { cooldownFromMessage: true });
                          } else {
                            // 切走时清标记;档位/数值字段原样留着(切回来还在)。
                            commitPatch(i, { cooldown: v, cooldownFromMessage: false });
                          }
                        }}
                      >
                        <option value="">默认（全局{globalCooldownMin}分钟）</option>
                        <option value="seconds">指定时长（秒）</option>
                        <option value="minutes">指定时长（分钟）</option>
                        <option value="time-utc">指定时间（UTC）</option>
                        <option value="time-beijing">指定时间（北京）</option>
                        <option value="none">不冷却（不熔断）</option>
                        <option value="from-message">从消息中读取</option>
                        {r.cooldown === "short" ? (
                          <option value="short">短冷却（旧档）</option>
                        ) : null}
                        {r.cooldown === "long" ? (
                          <option value="long">长冷却（旧档,到日界）</option>
                        ) : null}
                      </select>
                      {!r.cooldownFromMessage && r.cooldown === "seconds" ? (
                        <input
                          type="number"
                          min={0}
                          className="input ruleField ruleNum"
                          title="冷却秒数(429 的重试等待也用它)"
                          placeholder="秒"
                          value={r.cooldownSeconds}
                          onChange={(ev) => patchRule(i, { cooldownSeconds: ev.target.value })}
                          onBlur={() => commitRuleText(i)}
                          onKeyDown={onRuleKeyDown}
                        />
                      ) : null}
                      {!r.cooldownFromMessage && r.cooldown === "minutes" ? (
                        <input
                          type="number"
                          min={1}
                          className="input ruleField ruleNum"
                          title="冷却分钟数;保存时 ×60 转秒存(引擎的数字语义是秒)"
                          placeholder="分钟"
                          value={r.cooldownMinutes}
                          onChange={(ev) => patchRule(i, { cooldownMinutes: ev.target.value })}
                          onBlur={() => commitRuleText(i)}
                          onKeyDown={onRuleKeyDown}
                        />
                      ) : null}
                      {!r.cooldownFromMessage && (r.cooldown === "time-utc" || r.cooldown === "time-beijing") ? (
                          <input
                            type="text"
                            className="input ruleField ruleNum"
                            title={r.cooldown === "time-utc"
                              ? "UTC 时刻(HH:MM,24 小时制)。语义是「冷到下一个该 UTC 时刻」:今天已过就是明天 —— UTC 重置的日界额度(如 openrouter)用它;落库成 utc HH:MM"
                              : "北京时刻(HH:MM,24 小时制)。语义是「冷到下一个该北京时刻」:今天已过就是明天 —— 北京重置的日界额度用它;落库成裸 HH:MM"}
                            placeholder="00:00"
                            value={r.cooldownTime}
                            onChange={(ev) => patchRule(i, { cooldownTime: ev.target.value })}
                            onBlur={() => commitRuleText(i)}
                            onKeyDown={onRuleKeyDown}
                          />
                      ) : null}
                          </>
                        );
                      })()}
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
          ) : null}

          <div className="rowHead">
            <button type="button" className="btn btn-sm" onClick={addRule}>
              ＋ 新增规则
            </button>
            {/* 顺序语义(2026-12-15「所有策略可见化」):一行说清,别堆大段文字。 */}
            <span className="chan-hint">
              规则按顺序首个命中；封号等内置规则优先且不可覆盖。
            </span>
          </div>
        </>
      )}
    </article>
  );
}
