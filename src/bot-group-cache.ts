/**
 * 群 group_openid 自动登记表（用户 2026-12-01 定案，batch3 §A）。
 *
 * ## 为什么改成自动
 * 官方群成员接口按 **group_openid** 取，而签到通知目标里写的是 **QQ 群号**。
 * 官方群消息帧只给 group_openid、不给群号，无法自动反推 —— 早先的折中是让用户
 * 在设置页手填 JSON 映射表。用户明确否掉：「该功能应该自己维护而不是人工设定」。
 *
 * ## 现在的口径
 * 通道行每收到一条 `GROUP_AT_MESSAGE_CREATE` 帧，就把帧里的 `group_openid`
 * 登记进来（附带最近活跃时间），并持久化到 bot_setting
 * `bot.channel.qqbot.groups`（JSON：`{"<group_openid>":"<ISO 时间>"}`）。
 * **持久化是为了重启后仍能解析** —— 内存 LRU 一重启就没了。
 *
 * 上限 {@link GROUP_CACHE_LIMIT} 条，按活跃时间淘汰最旧。
 *
 * ## 解析（{@link resolveGroupOpenId}）三档
 * 1. 命中自动缓存 → 直接用；
 * 2. 入参本身是 openid 形态（非纯数字，或纯数字但长度 ≥ 20）→ 直传；
 * 3. 纯数字且不在缓存 → null（调用方 warn 一次，提示「等该群 @ 机器人一次即可自动登记」）。
 *
 * ⚠️ 注意「命中」的实际含义：缓存键是 **group_openid**，所以只有调用方**传的就是
 * openid** 时才会命中。如果调用方传的是 QQ 群号，官方帧里根本没有群号 → 永远命中
 * 不了，这时按第 3 档处理（不猜、不伪造映射）。这是官方协议的限制，不是本模块的遗漏。
 */

/** 自动登记的群上限（超出按活跃时间淘汰最旧）。 */
export const GROUP_CACHE_LIMIT = 200;

/** bot_setting 键：自动登记的群 openid → 最近活跃 ISO 时间。 */
export const GROUP_CACHE_KEY = "bot.channel.qqbot.groups";

/** 旧的人工映射键：只作一次性迁移来源，之后忽略。 */
export const LEGACY_GROUP_MAP_KEY = "bot.channel.qqbot.groupMap";

/** 解析 JSON 对象（坏 JSON / 数组 / 非对象 → 空表，绝不抛）。 */
function parseObject(raw: string | undefined | null): Record<string, string> {
  const text = String(raw ?? "").trim();
  if (text === "") return {};
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return {};
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return {};
  const out: Record<string, string> = {};
  for (const [k, v] of Object.entries(parsed as Record<string, unknown>)) {
    const key = String(k).trim();
    const value = typeof v === "string" ? v.trim() : "";
    if (key !== "") out[key] = value;
  }
  return out;
}

/** 解析自动登记表（`{"<group_openid>":"<ISO>"}`）；容错，坏值→空表。 */
export function parseGroupCache(raw: string | undefined | null): Record<string, string> {
  return parseObject(raw);
}

/**
 * 解析旧的人工映射表（`{"<QQ群号>":"<group_openid>"}`）—— **只用于一次性迁移**。
 * 迁移时只搬「值看起来像 openid」的条目；键（QQ 群号）在新缓存里没有意义，
 * 所以新表仍按 openid 建键（见 {@link mergeLegacyGroupMap}）。
 */
export function parseLegacyGroupMap(raw: string | undefined | null): Record<string, string> {
  return parseObject(raw);
}

/** 入参是否 openid 形态（非纯数字，或纯数字但长度 ≥ 20）。 */
export function looksLikeGroupOpenId(id: string): boolean {
  const text = String(id ?? "").trim();
  if (text === "") return false;
  return !/^\d+$/.test(text) || text.length >= 20;
}

/**
 * 群号/openid → 官方 group_openid（**三档**，见文件头说明）。
 * 返回 null = 查不到，调用方 warn 一次即可，**不要猜**。
 */
export function resolveGroupOpenId(
  groupId: string,
  cache: Readonly<Record<string, string>>,
): string | null {
  const id = String(groupId ?? "").trim();
  if (id === "") return null;
  // 第 1 档：自动缓存命中（键即 openid）。
  if (typeof cache[id] === "string") return id;
  // 第 2 档：入参本身已是 openid 形态 → 直传。
  if (looksLikeGroupOpenId(id)) return id;
  // 第 3 档：纯数字群号且未登记 → 不猜。
  return null;
}

/**
 * 登记一次群活跃（返回**新表**，不改入参）。
 *
 * @param cache 现有表
 * @param openId 群 group_openid
 * @param at 活跃时间（缺省 now）
 */
export function touchGroup(
  cache: Readonly<Record<string, string>>,
  openId: string,
  at: Date = new Date(),
): Record<string, string> {
  const id = String(openId ?? "").trim();
  // 空 id 直接忽略（登记一个空键没有意义，还会污染解析）。
  if (id === "") return { ...cache };
  const next: Record<string, string> = { ...cache, [id]: at.toISOString() };
  return pruneGroupCache(next);
}

/** 按活跃时间保留最新 {@link GROUP_CACHE_LIMIT} 条（返回新表）。 */
export function pruneGroupCache(cache: Readonly<Record<string, string>>): Record<string, string> {
  const entries = Object.entries(cache);
  if (entries.length <= GROUP_CACHE_LIMIT) return { ...cache };
  // 时间解析不了的一律当最旧（排前面，优先淘汰）。
  const stampOf = (iso: string): number => {
    const t = Date.parse(iso);
    return Number.isFinite(t) ? t : 0;
  };
  entries.sort((a, b) => stampOf(b[1]) - stampOf(a[1]));
  const kept = entries.slice(0, GROUP_CACHE_LIMIT);
  return Object.fromEntries(kept);
}

/**
 * 一次性迁移：把旧人工映射表里**能识别**的条目并入自动缓存。
 *
 * 旧表形态 `{QQ群号: group_openid}`：群号在新表里没有意义（新表键必须是 openid），
 * 所以只取**值**（openid），登记为「此刻活跃」。旧键本身就此废弃，不再消费。
 * 迁移后调用方应删除旧键（见 bot-channel-row），避免每次启动重跑。
 */
export function mergeLegacyGroupMap(
  cache: Readonly<Record<string, string>>,
  legacy: Readonly<Record<string, string>>,
  at: Date = new Date(),
): Record<string, string> {
  let next: Record<string, string> = { ...cache };
  for (const value of Object.values(legacy)) {
    const openId = String(value ?? "").trim();
    if (openId === "") continue;
    if (next[openId] !== undefined) continue; // 已有更真实的活跃时间，不覆盖
    next = touchGroup(next, openId, at);
  }
  return pruneGroupCache(next);
}
