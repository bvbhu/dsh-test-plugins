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

/**
 * session_id → 短展示名（纯函数，2026-12-18 修复）。
 *
 * ⚠️ 为什么不能用 `slice(0, 8)`：as-one 派生的会话号形如
 * `auto:lnx-218fe4179aeca7c1`（core/gateway/session.ts 的 deriveSessionId 产出
 * `lnx-<sha256 前 32 位>`，前面再拼逻辑模型名 `auto:`）。前 8 位正好被
 * `auto:lnx` 前缀吃光，哈希一个字符都没露出来 —— 同屏 7 条在途租约全部截成
 * `auto:lnx`，用户无法区分是哪个会话（本 bug 的根因）。
 *
 * 规则：
 * - `<前缀>:lnx-<hash>` → `<前缀>:<hash 前 8 位>`（如 `auto:218fe417`）；
 * - 其它含 `lnx-<hash>` 的 → hash 前 8 位；
 * - 都不是 → 取末段 8 位（uuid 类 id 的末段天然互异）；
 *   id 本身 ≤ 8 位就原样返回。
 */
export function shortSessionId(sid: string): string {
  const s = sid.trim();
  // 形如 <前缀>:lnx-<hash>：保留前缀（它承载逻辑模型名信息），露 hash 前 8 位。
  const prefixed = /^([^:]+):lnx-([0-9a-fA-F]+)$/.exec(s);
  if (prefixed) {
    const hash = prefixed[2];
    return `${prefixed[1]}:${hash.slice(0, 8)}`;
  }
  // 裸 lnx-<hash>（无前缀）：直接露 hash 前 8 位。
  const bare = /(?:^|:)lnx-([0-9a-fA-F]+)/.exec(s);
  if (bare) return bare[1].slice(0, 8);
  // 退化：非 lnx 形态（uuid / 自定义 id）取末段 8 位；短 id 原样。
  return s.length <= 8 ? s : s.slice(-8);
}

/**
 * 在途租约 → 会话来源标签（2026-12-13 用户定案「运行中的请求也标注来源」；
 * 2026-12-18 修复 sid 回退被前缀吃掉的 bug 后从 OverviewPage 抽成纯函数导出）。
 *
 * 优先级 = 会话标题（prettySessionTitle 规整）→ session_id 短名（shortSessionId，
 * 保证不同会话截出不同字符串）→ 空串（调用方不渲染）。
 *
 * ⚠️ 标题规整复用 `prettySessionTitle`：subagent 的 DSH 标题就是提示词首行
 * （`六项交接包：①**任务文件**`），不规整的话「运行中」卡片会被这类噪声撑爆
 * —— 与组头共用同一个纯函数才能保证两处显示一致。
 */
export function leaseOriginLabel(l: Pick<InflightLease, "session_title" | "session_id">): string {
  const title = typeof l.session_title === "string" ? l.session_title.trim() : "";
  if (title !== "") return prettySessionTitle(title);
  const sid = typeof l.session_id === "string" ? l.session_id.trim() : "";
  return sid !== "" ? shortSessionId(sid) : "";
}

/**
 * 一组在途租约 → 去重后的来源标签列表（同一真实模型下展示用）。
 *
 * 去重按**标签**，但要保证「不同会话不被合并成一条」：
 * 两个不同会话可能撞出同一个标签（标题相同，或短名撞车）—— 这时按会话号消歧，
 * 追加 `·<短会话号>`，与「实时日志」同名组消歧（disambiguateSessionLabels）同一套做法。
 * 没有 session_id 的那一档（直连/探针）不追加后缀。
 */
export function leaseOriginLabels(leases: readonly Pick<InflightLease, "session_title" | "session_id">[]): string[] {
  // 标签 → 出现过的不同 session_id（保序）。
  const groups = new Map<string, string[]>();
  for (const l of leases) {
    const label = leaseOriginLabel(l);
    if (label === "") continue;
    const sid = typeof l.session_id === "string" ? l.session_id.trim() : "";
    const sids = groups.get(label) ?? [];
    if (!sids.includes(sid)) sids.push(sid);
    groups.set(label, sids);
  }
  const out: string[] = [];
  for (const [label, sids] of groups) {
    // 只有一个会话（或拿不到会话号）→ 标签本身够区分，不加后缀。
    if (sids.length <= 1) {
      out.push(label);
      continue;
    }
    for (const sid of sids) {
      out.push(sid === "" ? label : `${label} ·${shortSessionId(sid)}`);
    }
  }
  return out;
}

/**
 * 「读不到标题」归并组的 id（2026-12-13 用户定案）。
 *
 * 这类行的组头只能显示 sid 前 8 位 / #conv / 真实模型 —— 全是无信息量的 id。
 * 实测同一屏能刷出十几个 `workrally` 组头，把真会话全挤下去，所以合并成一组。
 */
export const UNTITLED_GROUP_ID = "untitled";

/** 该行是不是 bill 压缩调用。 */
export function isBillCompaction(r: RecentRequest): boolean {
  return typeof r.session_id === "string" && BILL_SESSION_RE.test(r.session_id);
}

/**
 * 连续相同失败的折叠次数（2026-12-16 用户定案「相同错误不连续记」）。
 *
 * 缺省 / 旧数据 / 非法值一律按 1 —— 面板绝不能因为少一个可选字段就少显示一行。
 */
export function repeatCountOf(r: RecentRequest): number {
  const n = r.repeat_count;
  return typeof n === "number" && Number.isFinite(n) && n > 1 ? Math.trunc(n) : 1;
}

/** 一组里「实际请求次数」= 各行折叠次数之和（组头/元信息用）。 */
export function repeatTotal(rows: RecentRequest[]): number {
  return rows.reduce((n, r) => n + repeatCountOf(r), 0);
}

/** 会话分组键：bill 归一组；读不到标题的再归一组；其余按 session_id，缺失回落 conv / 真实模型。 */
export function sessionGroupKey(r: RecentRequest): string {
  if (isBillCompaction(r)) return "bill";
  // 读不到标题的合并成一组（2026-12-13 用户定案「读不到的也单列一组」）。
  // 判定与 groupLabel 的回退链同源：标题剥完为空 = 读不到，这类会话的组头只能
  // 显示 sid 前 8 位 / #conv / 真实模型，混在真标题中间既无信息量又刷屏。
  // ⚠️ 必须用 prettyTitleOf 而不是直接看 session_title：剥完只剩话术的标题
  // 在组头上同样退化成 id，属于「实质读不到」，要和真空标题同组。
  if (prettyTitleOf(r) === null) return UNTITLED_GROUP_ID;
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

// ─────────────── 会话标题规整（subagent 交接包话术，2026-12-13） ───────────────

/**
 * 模板话术前缀表（2026-12-13，用户定案「模板话术不该占据显示位」）：
 * DSH 把「提示词首行」存成会话标题 —— 主会话首行是短主题（清理回收站 / 本地
 * 部署），subagent 首行却是交接包/分派话术，而这类话术对每个子代理都一样，
 * 原样占满组头既难看又让多个会话无法区分。
 *
 * 刻意只收**实测出现过**的话术（「六项交接包」是 AGENTS.md 规定的派单开场），
 * 不做通用 NLP 猜测：自用插件宁可漏剥，也不误伤真标题。
 */
const TITLE_TEMPLATE_PREFIXES: readonly RegExp[] = [
  // 六项交接包：AGENTS.md 规定的派单开场，每个 subagent 会话首行都是它。
  /^六项交接包[：:]\s*/,
  // 任务：/调研任务：
  /^(?:调研)?任务[：:]\s*/,
  // 你的任务：
  /^你的任务[：:]\s*/,
  // 你负责分析：/你负责调研：… 中间夹的动词超过 8 个字就不像话术，按内容保留。
  /^你负责[^：:\n]{0,8}[：:]\s*/,
  // 角色声明整句（声明本身不是任务内容）：剥掉后常跟着「任务：…」由循环继续剥。
  // 已知代价：「你是哪个子代理」这类真标题会被剥空 → 走 sid 回退，可接受。
  /^你是[^，。：:\n]{0,24}?子代理[，,。：:]?\s*/,
];

/** 组头标签上限（2026-12-13）：含结尾省略号共 32 码点。取 32 而非更短，是为了
 *  「读取并执行 D:\projects\as-one\docs\」这类长而有效的主会话标题（29 码点）整条保留。 */
const SESSION_LABEL_MAX_CHARS = 32;

/**
 * 会话标题 → 组头显示标签（纯函数、不碰 IO；2026-12-13）。
 *
 * 步骤：剥 Markdown 噪声（`**`/反引号 —— 含 DSH 把首行截断在强调符中间留下的
 * 残半对）→ 循环套剥模板前缀（话术可能叠加）→ 空白收敛、压掉中文之间的空格
 * （中文无词间空格，剥噪声残留的空格是残渣；ASCII 两侧空格保留，如「为 as-one 设计」）
 * → 超长截断到 32 码点 +「…」，短标题原样不动。
 *
 * 剥完为空（标题全是话术）返回空串 —— 调用方据此走 sid 回退链，绝不显示空标签。
 */
export function prettySessionTitle(raw: string): string {
  let s = raw.trim();
  // Markdown 噪声先剥：前缀匹配要贴行首，「**六项交接包：」这类被强调符包裹的
  // 话术也得认得。
  s = s.replace(/[*`]+/g, "");
  // 套剥：如「你是…子代理，任务：xxx」一轮剥角色句、下一轮剥任务前缀。
  for (let i = 0; i < 4; i++) {
    const before = s;
    for (const re of TITLE_TEMPLATE_PREFIXES) s = s.replace(re, "");
    if (s === before) break;
  }
  s = s
    .replace(/\s+/g, " ")
    .replace(
      /([\u4e00-\u9fff\u3000-\u303f\uff00-\uffef]) (?=[\u4e00-\u9fff\u3000-\u303f\uff00-\uffef])/g,
      "$1",
    );
  const chars = Array.from(s);
  if (chars.length > SESSION_LABEL_MAX_CHARS) {
    // 截断点落在空格上时去掉尾空白，避免「xxx …」。
    return chars.slice(0, SESSION_LABEL_MAX_CHARS - 1).join("").trimEnd() + "…";
  }
  return s;
}

/**
 * 首行 → 规整标题；没标题、或标题剥完只剩话术 → null（调用方走既有回退链：
 * sid 前 8 位 → #conv → 真实模型，语义逐字保留）。
 */
function prettyTitleOf(first: RecentRequest): string | null {
  const title = first.session_title;
  if (typeof title !== "string" || title === "") return null;
  const pretty = prettySessionTitle(title);
  return pretty === "" ? null : pretty;
}

/** 组标签：conv → #n；real_model → 真实模型全名；logical_model → 逻辑模型或「直连」。 */
function groupLabel(mode: RecentGroupMode, rows: RecentRequest[]): string {
  if (mode === "session") {
    const first = rows[0];
    if (first === undefined) return "—";
    if (isBillCompaction(first)) return "bill 压缩";
    // 读不到标题的归并组（2026-12-13 用户定案「无标题会话→-（-表示没有该数据）」）：
    // 组头写「—」= 这一格没有数据，不再写「无标题会话 · N 个」—— 条数/最后时间
    // 已由组元信息那行给足，组头再报一次是重复，且「无标题会话」本身也是废话。
    if (prettyTitleOf(first) === null) return "—";
    // 有标题用标题(用户要的「识别会话标题」);没标题才退成 id 前 8 位。
    // 2026-12-13:标题=提示词首行,先经 prettySessionTitle 规整(剥模板话术/
    // Markdown/超长截断);剥完为空视同没标题,继续走既有 sid→conv→模型回退链。
    const pretty = prettyTitleOf(first);
    if (pretty !== null) return pretty;
    const sid = first.session_id;
    // ⚠️ 2026-12-18:必须走 `shortSessionId`,不能用 `slice(0, 8)` ——
    // as-one 派生的会话号形如 `auto:lnx-218fe4179aeca7c1`,前 8 位被
    // `auto:lnx` 前缀吃光,同屏多组会显示成同一个名字。
    if (typeof sid === "string" && sid !== "") return shortSessionId(sid);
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

/**
 * 同名会话组消歧（2026-12-13）：交接包话术剥净后，多个 subagent 会话可能剩下
 * 完全相同的短标签（如都叫「①任务文件」），组头无法区分。对**标签来自标题**
 * 且重名的组，末尾附 session_id 前 8 位 —— 与「无标题回退」同位宽，视觉一致；
 * 唯一标题不附加。sid/conv 回退的标签天然唯一，bill 组标签固定，都不参与。
 */
function disambiguateSessionLabels(groups: RecentGroup[]): void {
  const counts = new Map<string, number>();
  for (const g of groups) {
    const first = g.rows[0];
    if (g.id === "bill" || g.id === UNTITLED_GROUP_ID || first === undefined || prettyTitleOf(first) === null) continue;
    counts.set(g.label, (counts.get(g.label) ?? 0) + 1);
  }
  for (const g of groups) {
    if ((counts.get(g.label) ?? 0) < 2) continue;
    const sid = g.rows[0]?.session_id;
    // 同 2026-12-18 修复:走 `shortSessionId`,否则 `auto:lnx-*` 会话的
    // 消歧后缀全是 `auto:lnx`,等于没消歧。
    if (typeof sid === "string" && sid !== "") g.label = `${g.label} ·${shortSessionId(sid)}`;
  }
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
  // 只有会话模式会出现「多个组同标题」（交接包话术同质化）→ 需要消歧（2026-12-13）。
  if (mode === "session") disambiguateSessionLabels(groups);
  return groups;
}

/** 组排序：有失败的置顶（组内仍按时间倒序）；其余按最近活动；conv 模式无对话组垫底。 */
export function sortRecentGroups(groups: RecentGroup[]): RecentGroup[] {
  // bill 压缩单独一组、**永远垫底**（2026-12-11 用户「bill 的压缩单独一组」）：
  // 它是后台噪声 —— 一次对话能触发几十次摘要，混在真会话中间会把它们全挤下去。
  const bill = groups.filter((g) => g.id === "bill");
  // 读不到标题的也垫底（2026-12-13 用户「读不到的也单列一组」）：这类组头只有
  // id，没有可辨认信息，放在真标题前面等于把有用的组全推下去。排在 bill 之前，
  // 因为它至少还是真请求，而 bill 是纯后台噪声。
  const untitled = groups.filter((g) => g.id === UNTITLED_GROUP_ID);
  const others = groups.filter((g) => g.id !== "bill" && g.id !== UNTITLED_GROUP_ID);
  const noConv = others.filter((g) => g.id.startsWith("rm:"));
  const conv = others.filter((g) => !g.id.startsWith("rm:"));
  const pinned = conv.filter((g) => g.hasFail);
  const rest = conv.filter((g) => !g.hasFail);
  const byActivity = (a: RecentGroup, b: RecentGroup): number => a.finishedSago - b.finishedSago;
  return [...pinned.sort(byActivity), ...rest.sort(byActivity), ...noConv.sort(byActivity), ...untitled, ...bill];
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
