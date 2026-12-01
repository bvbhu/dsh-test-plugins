/**
 * 自动签到名单的展示数据（用户 2026-12-01 定案 batch5 §C2）—— 纯函数。
 *
 * 真源是 bot_setting 的 `bot.mhy.signin.ltuids`（JSON 数组字符串，空数组=不签到）；
 * yunzai 插件最近一次结果 `sign-all-last.json` 只用于**补昵称与游戏 UID**：
 * 有则显示、无则不显示，不为此额外请求米游社 API。
 *
 * 读结果的字段优先级（与 compact-fix 的 C3 契约对齐）：
 * 1. `results[].games[]`（C3 新加的结构化字段：`{game,uid,nick,status,text}`）——
 *    就绪后无需解析文本；
 * 2. 回退 `results[].message`（C3 之前只有它）：按 `**游戏名**` 分段，段内每行
 *    `昵称-UID：状态文本`。未绑定行（`签到: 未绑定…信息`，无 UID）直接跳过。
 *
 * 状态口径与 B2 一致：含「签到成功 / 已签到」= 成功；含「维护中 / 失败 / 错误」= 失败；
 * 含「未绑定」= 不显示。
 */

/** 官网展示的一条账号。 */
export interface BotSigninAccountView {
  ltuid: string;
  /** 昵称（最近一次结果里任一条目的「昵称」；拿不到为 null）。 */
  nick: string | null;
  /** 该账号下的游戏与 UID（只列拿到 UID 的条目）。 */
  games: Array<{ game: string; uid: string }>;
}

/** 只读展示包（面板端 getBotSigninAccounts 的返回形状）。 */
export interface BotSigninAccountsRead {
  /** bot.mhy.signin.ltuids 解析出的名单（空数组 = 不签到）。 */
  ltuids: string[];
  /** 按 ltuids 顺序的展示信息（结果文件里没有的账号 nick/games 为空）。 */
  accounts: BotSigninAccountView[];
  /** 结果文件里的 time（最近一次签到时间；无文件为 null）。 */
  resultTime: string | null;
  /** 结果文件顶层 ok（无文件为 null）。 */
  resultOk: boolean | null;
  /** 结果文件读不到时的说明（ltuids 仍照常返回，不阻塞展示）。 */
  error?: string;
}

/** 解析 `bot.mhy.signin.ltuids`：只认字符串数组元素，去重保持顺序。 */
export function parseSigninLtuids(raw: unknown): string[] {
  let list: unknown = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out: string[] = [];
  const seen = new Set<string>();
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : typeof item === "number" ? String(item) : "";
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}

/** 一行「昵称-UID：状态」→ {nick, uid, text}；不匹配返回 null。 */
function parseUidLine(line: string): { nick: string; uid: string; text: string } | null {
  const m = /^(.*?)-(\d{4,})\s*[：:]\s*(.*)$/u.exec(line.trim());
  if (!m) return null;
  const nick = (m[1] ?? "").trim();
  const uid = (m[2] ?? "").trim();
  const text = (m[3] ?? "").trim();
  if (uid === "") return null;
  return { nick, uid, text };
}

/** 从 message 文本解析游戏段（`**原神**` 分段 + `昵称-UID：状态` 行）。 */
export function gamesFromMessage(message: string): {
  games: Array<{ game: string; uid: string }>;
  nick: string | null;
} {
  const games: Array<{ game: string; uid: string }> = [];
  let nick: string | null = null;
  let game = "";
  for (const rawLine of String(message ?? "").split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const head = /^\*\*(.+?)\*\*$/u.exec(line);
    if (head) {
      game = (head[1] ?? "").trim();
      continue;
    }
    // 「共计 N 个账号」这类汇总行没有 UID，解析器自然跳过。
    const hit = parseUidLine(line);
    if (!hit || hit.uid === "") continue;
    if (nick === null && hit.nick !== "") nick = hit.nick;
    // 同一游戏同一 UID 只留一条（message 里偶尔有重复行）。
    if (!games.some((g) => g.game === game && g.uid === hit.uid)) {
      games.push({ game, uid: hit.uid });
    }
  }
  return { games, nick };
}

/** 单条 results[] 的结构化 games[]（C3）；不合法返回 null。 */
function gamesFromStructured(entry: Record<string, unknown>): {
  games: Array<{ game: string; uid: string }>;
  nick: string | null;
} | null {
  const raw = entry.games;
  if (!Array.isArray(raw)) return null;
  const games: Array<{ game: string; uid: string }> = [];
  let nick: string | null = null;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { game?: unknown; uid?: unknown; nick?: unknown; status?: unknown };
    const game = typeof rec.game === "string" ? rec.game.trim() : "";
    const uid = typeof rec.uid === "string" ? rec.uid.trim() : typeof rec.uid === "number" ? String(rec.uid) : "";
    if (uid === "") continue;
    // `status: "unbound"` 就是「未绑定」，B2 口径下不显示。
    if (rec.status === "unbound") continue;
    if (nick === null && typeof rec.nick === "string" && rec.nick.trim() !== "") nick = rec.nick.trim();
    if (!games.some((g) => g.game === game && g.uid === uid)) games.push({ game, uid });
  }
  return { games, nick };
}

/** 从 sign-all-last.json 原始对象里取某个 ltuid 的昵称与游戏 UID。 */
function accountOfResult(entry: Record<string, unknown>): { games: Array<{ game: string; uid: string }>; nick: string | null } {
  const structured = gamesFromStructured(entry);
  if (structured !== null && structured.games.length > 0) return structured;
  const fromText = gamesFromMessage(typeof entry.message === "string" ? entry.message : "");
  // 结构化 games[] 为空但有 nick 时也保留 nick。
  if (structured !== null && fromText.nick === null) return { games: [], nick: structured.nick };
  return fromText;
}

/**
 * 组装展示包：ltuids 是「谁要签到」，结果文件只补昵称/游戏 UID。
 *
 * `raw` 为 sign-all-last.json 解析后的对象（读不到时传 null）。
 */
export function buildSigninAccounts(
  ltuids: readonly string[],
  raw: unknown,
): BotSigninAccountsRead {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : null;
  const results = source !== null && Array.isArray(source.results) ? source.results : [];
  const byLtuid = new Map<string, { games: Array<{ game: string; uid: string }>; nick: string | null }>();
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const entry = item as Record<string, unknown>;
    const ltuid = typeof entry.ltuid === "string" ? entry.ltuid.trim() : typeof entry.ltuid === "number" ? String(entry.ltuid) : "";
    if (ltuid === "" || byLtuid.has(ltuid)) continue;
    byLtuid.set(ltuid, accountOfResult(entry));
  }
  const accounts: BotSigninAccountView[] = ltuids.map((ltuid) => {
    const hit = byLtuid.get(ltuid);
    return { ltuid, nick: hit?.nick ?? null, games: hit?.games ?? [] };
  });
  const resultTime = source !== null && typeof source.time === "string" ? source.time : null;
  const resultOk = source !== null && typeof source.ok === "boolean" ? source.ok : null;
  return { ltuids: [...ltuids], accounts, resultTime, resultOk };
}
