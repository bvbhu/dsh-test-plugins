/**
 * 会话标题读取 —— 面板「实时日志」分组标签用（用户 2026-12-11 定案：
 * 「会话列尝试识别会话标题」）。
 *
 * 数据源只有一个：DSH 投影缓存
 * `~/.dsh/storages/session_projcache/sessions/<sessionId>.json` 的
 * `record.rows.title`。两种形态都见过（见 `src/bot-bindings.ts:735` 同款注释）：
 * - `{ val: string }` —— DSH 正常写入的形态；
 * - `string` —— 早期/手写夹具。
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

/** 从 projcache 记录里挖标题；看不懂就空串。 */
export function titleOfRecord(raw: unknown): string {
  const record = (raw as { record?: { rows?: Record<string, unknown> } } | undefined)?.record;
  const rawTitle = record?.rows?.title;
  const title =
    typeof rawTitle === "string" ? rawTitle : (rawTitle as { val?: unknown } | undefined)?.val;
  return typeof title === "string" ? title.trim() : "";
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
