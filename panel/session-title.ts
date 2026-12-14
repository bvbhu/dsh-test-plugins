/**
 * 会话标题读取 —— 面板「实时日志」分组标签用（用户 2026-12-11 定案：
 * 「会话列尝试识别会话标题」）。
 *
 * 数据源：DSH 投影缓存
 * `~/.dsh/storages/session_projcache/sessions/<sessionId>.json` 的 `record.rows`。
 * 取值规则（用户 2026-12-15 报「实时日志的子代理标题不是可见标题」定案）：
 *
 * 1. **子代理会话 → `subagent.val.identity.label`**（DSH「子智能体」列表里显示的
 *    就是它；实测 label 与截图逐字一致，如「Yunzai 设置页分卡改造」）。subagent
 *    的 session title 会原样继承父会话（fork 语义），常常是 `asone10` 这种短名 ——
 *    这就是用户看到「子代理标题不对」的根因。
 * 2. **普通会话 → 既有 `title`**（string 或 `{val:string}` 两种形态都见过，
 *    见 `src/bot-bindings.ts:735` 同款注释）。DSH 的 title 投影就是「client-visible
 *    标题」，不要拿 `titleInput.first.text` 整段替换（那是首条用户消息全文，
 *    DSH 自己只取前 8 词 / 96 字节做 fallback）。
 * 3. 旧缓存/手写夹具没有 title 时，回落到 `titleSnapshot.val.title`，再回落到
 *    `titleInput.val.first.text` 首行 —— 尽量给出能认的标题，拿不到就空串。
 *
 * ⚠️ 用户截图定案的子代理标题 = DSH 子智能体列表的 label，与会话 title 是两回事；
 *    优先 label 才不会把 fork 继承的父标题写进实时日志。
 *
 * 边界（重要）：
 * - **只读、绝不 mkdir**：这个目录归 DSH 所有，as-one 只是借读；用户删了缓存
 *   不该被我们重建出来。
 * - **失败一律返回空串**（文件不存在 / JSON 坏 / 字段不认识）：标题是锦上添花，
 *   拿不到就退回 session_id 短名，绝不能因为读标题把整块日志渲染打挂。
 * - **带 mtime 缓存**：`getRuntime` 是 5s 轮询、每次几十行，不缓存就是每 5s
 *   几十次同步磁盘读，会拖慢主线程。缓存键 = 会话 id，失效判据 = 文件 mtime
 *   变化（标题只在会话初期生成一次，改标题后 mtime 会变，能跟上）。
 */

import { readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

/** 标题缓存上限：超过就整体清空（简单、无 LRU，够用且不会缓慢泄漏）。 */
const CACHE_MAX = 1024;

interface CacheEntry {
  mtimeMs: number;
  title: string;
}

const cache = new Map<string, CacheEntry>();

/** DSH 投影缓存目录（`DSH_HOME` 优先，与 bot 侧同口径）。 */
export function projCacheDir(env: NodeJS.ProcessEnv = process.env): string {
  const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
  return join(home, "storages", "session_projcache", "sessions");
}

/** 从 projcache 记录里挖「可见标题」；看不懂就空串。
 *
 * 优先级（用户 2026-12-15 截图定案）：
 * ① 子代理会话的 `subagent.val.identity.label` —— DSH 子智能体列表显示的就是它，
 *    与截图逐字一致；subagent 的 title 会继承父会话的短名（如 `asone10`），
 *    拿 title 就是用户报的「子代理标题不对」。
 * ② `title`（string / `{val}` 两形态）—— DSH client-visible 标题，普通会话走它。
 * ③ `titleSnapshot.val.title` ④ `titleInput.val.first.text` 首行 —— 旧缓存/夹具回落。
 */
export function titleOfRecord(raw: unknown): string {
  const record = (raw as { record?: { rows?: Record<string, unknown> } } | undefined)?.record;
  const rows = record?.rows;
  if (!rows) return "";

  // ① 子代理身份 label（吹掉 fork 继承的父会话标题）。
  const label = stringVal(rows.subagent, "identity", "label");
  if (label !== "") return label;

  // ② DSH 的 client-visible 标题。
  const title = stringOf(rows.title);
  if (title !== "") return title;

  // ③ 旧快照里的标题。
  const snapTitle = stringVal(rows.titleSnapshot, "title");
  if (snapTitle !== "") return snapTitle;

  // ④ 首条人类消息的首行（最后的回落；不让整条日志因为没标题而空白）。
  const firstText = stringVal(rows.titleInput, "first", "text");
  if (firstText !== "") {
    const line = firstText.split(/\r?\n/).find((l) => l.trim() !== "");
    if (line !== undefined) return line.trim();
  }
  return "";
}

/** `{val}` 包装或是裸 string 都接受；其它一律空串。 */
function stringOf(value: unknown): string {
  if (typeof value === "string") return value.trim();
  const val = (value as { val?: unknown } | undefined)?.val;
  return typeof val === "string" ? val.trim() : "";
}

/**
 * 按路径逐层取字符串（中间任意一层缺/非对象 → 空串）。
 *
 * `valueOf` 会拆掉每一层的 `{ver,seq,val}` 投影包装 —— projcache 的行键
 * 都是这个形态，所以 path 里**不要**再写 `"val"`（会多拆一层、取到 undefined）。
 */
function stringVal(root: unknown, ...path: string[]): string {
  let v: unknown = root;
  for (const key of path) {
    v = valueOf(v);
    if (v === null || typeof v !== "object") return "";
    v = (v as Record<string, unknown>)[key];
  }
  v = valueOf(v);
  return typeof v === "string" ? v.trim() : "";
}

/** `{val}` 行包装拆一层；非对象原样返回。 */
function valueOf(v: unknown): unknown {
  if (v !== null && typeof v === "object" && "val" in (v as Record<string, unknown>)) {
    return (v as { val: unknown }).val;
  }
  return v;
}

/**
 * 读会话标题；拿不到返回空串（绝不抛）。
 *
 * @param sessionId DSH 会话 id（与网关记账的 `session_id` 同字段）。
 * @param env 仅测试用，正常走 `process.env`。
 */
export function sessionTitleOf(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
  if (sessionId === "") return "";
  const file = join(projCacheDir(env), `${sessionId}.json`);
  let mtimeMs: number;
  try {
    mtimeMs = statSync(file).mtimeMs;
  } catch {
    // 文件不存在/无权限：连缓存条目一起丢掉，免得会话被重新创建后还读旧标题。
    cache.delete(sessionId);
    return "";
  }
  const hit = cache.get(sessionId);
  if (hit !== undefined && hit.mtimeMs === mtimeMs) return hit.title;
  let title = "";
  try {
    title = titleOfRecord(JSON.parse(readFileSync(file, "utf8")) as unknown);
  } catch {
    title = "";
  }
  if (cache.size >= CACHE_MAX) cache.clear();
  cache.set(sessionId, { mtimeMs, title });
  return title;
}

/**
 * 批量补标题（省掉调用方逐个处理"拿不到就原样"的样板）。
 *
 * 入参是任意可迭代的会话 id，返回 id → 标题的 Map，**只含真的有标题的**。
 * 同一次调用内重复 id 只读一次盘（`sessionTitleOf` 内部也有缓存兜底）。
 */
export function sessionTitlesOf(
  sessionIds: Iterable<string | null>,
  env: NodeJS.ProcessEnv = process.env,
): Map<string, string> {
  const out = new Map<string, string>();
  for (const id of sessionIds) {
    if (id === null || id === "" || out.has(id)) continue;
    const title = sessionTitleOf(id, env);
    if (title !== "") out.set(id, title);
  }
  return out;
}

/** 测试用：清空缓存（生产代码不要调）。 */
export function clearSessionTitleCache(): void {
  cache.clear();
}
