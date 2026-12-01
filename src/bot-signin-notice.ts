/**
 * 米游社签到通知内容（用户 2026-12-01 晚间定案 batch5 §B2/B3；2026-12-02 调整格式）—— 纯函数。
 *
 * 数据源：`sign-all-last.json` 的 `results[]`。优先读 C3 新增的结构化
 * `games[]`（game/uid/nick/status/text）；旧文件没有 `games[]` 时回退解析
 * `message` 文本（`**原神**` 段 + `昵称-UID：状态` 行）。
 *
 * 展示口径（用户给定样例，逐字照做）：
 * - 账号头只写 `米游社 ltuid`（昵称不再放账号头，昵称属于游戏条目）；
 * - 每行 = `游戏名 游戏昵称 ✅ 状态`，游戏名按 {@link SIGNIN_GAME_DISPLAY} 缩短；
 * - 只列**签到成功**的游戏；账号下所有游戏都失败才显示 `⚠️ 签到失败`；
 * - 账号之间空一行；
 * - `未绑定` 既不算成功也不算失败，不显示；
 * - 状态判定：成功 = 含「签到成功 / 已签到」（含「今日已签到~」这类带尾巴的），
 *   失败 = 含「维护中 / 失败 / 错误」，未绑定 = 含「未绑定」。
 */

/** 单个游戏签到结果。 */
export interface SigninGame {
	game: string;
	uid: string;
	nick: string;
	status: "success" | "failed" | "unbound";
	text: string;
}

/** 一个通行证（账号）的签到结果。 */
export interface SigninAccount {
	ltuid: string;
	/** 账号昵称：优先取成功条目的昵称（B2 规则）；新格式不再展示在账号头。 */
	nick: string;
	games: SigninGame[];
	/** B3 口径：一个游戏成功即该账号成功。 */
	ok: boolean;
}

/** results[] 的最小投影（含 C3 结构化 games[]）。 */
export interface SigninResultLike {
	qq?: unknown;
	ltuid?: unknown;
	ok?: unknown;
	message?: unknown;
	games?: unknown;
}

const SUCCESS_RE = /签到成功|已签到/u;
const FAILED_RE = /维护中|失败|错误/u;
const UNBOUND_RE = /未绑定/u;

/** 通知里显示的游戏名（用户 2026-12-02 定案：星穹铁道显示为「星铁」，其余照原文）。 */
const SIGNIN_GAME_DISPLAY: Record<string, string> = { 崩坏星穹铁道: "星铁" };

/** 通知里的游戏显示名；未登记的照原文。 */
export function signinGameDisplayName(game: string): string {
	return SIGNIN_GAME_DISPLAY[game] ?? game;
}

/** 判定一行状态文本。顺序：未绑定 → 成功 → 失败 → 未知按失败。 */
export function classifySigninStatus(text: string): SigninGame["status"] {
	const t = String(text ?? "");
	if (UNBOUND_RE.test(t)) return "unbound";
	if (SUCCESS_RE.test(t)) return "success";
	if (FAILED_RE.test(t)) return "failed";
	return "failed";
}

/** 状态文本 → 通知里显示的文字（去掉尾部「~」等装饰，保留「今日已签到」原样）。 */
export function signinStatusLabel(text: string): string {
	const t = String(text ?? "").replace(/[\s~～。.!！]+$/u, "").trim();
	if (t === "") return "签到成功";
	// 「…签到成功」统一显示为「签到成功」（样例如是）。
	if (SUCCESS_RE.test(t) && /签到成功/u.test(t)) return "签到成功";
	return t;
}

/** 从 multiSign 的 message 文本解析（`**原神**` 段 + `昵称-UID：状态` 行）。 */
export function parseSigninMessage(message: string): SigninGame[] {
	const games: SigninGame[] = [];
	let section = "";
	for (const raw of String(message ?? "").split("\n")) {
		const line = raw.trim();
		if (line === "") continue;
		const header = /^\*\*(.+?)\*\*$/u.exec(line);
		if (header) {
			section = header[1]!.trim();
			continue;
		}
		// 昵称-UID：状态（容忍半角冒号与全角冒号）
		const m = /^(.+?)-(\d+)\s*[：:]\s*(.*)$/u.exec(line);
		if (!m) continue;
		const nick = m[1]!.trim();
		const uid = m[2]!.trim();
		const text = m[3]!.trim();
		games.push({ game: section, uid, nick, status: classifySigninStatus(text), text });
	}
	return games;
}

/** 把一条 results[] 条目解析成 SigninAccount（结构化 games 优先，message 回退）。 */
export function toSigninAccount(entry: SigninResultLike): SigninAccount {
	const ltuid = entry?.ltuid === undefined || entry?.ltuid === null ? "" : String(entry.ltuid).trim();
	let games: SigninGame[] = [];
	if (Array.isArray(entry?.games)) {
		for (const g of entry.games) {
			if (!g || typeof g !== "object") continue;
			const rec = g as Record<string, unknown>;
			const status = String(rec.status ?? "");
			const text = typeof rec.text === "string" ? rec.text : typeof rec.message === "string" ? rec.message : "";
			games.push({
				game: typeof rec.game === "string" ? rec.game.trim() : "",
				uid: typeof rec.uid === "string" ? rec.uid.trim() : typeof rec.uid === "number" ? String(rec.uid) : "",
				nick: typeof rec.nick === "string" ? rec.nick.trim() : "",
				status: status === "success" || status === "failed" || status === "unbound" ? status : classifySigninStatus(text),
				text,
			});
		}
	}
	if (games.length === 0 && typeof entry?.message === "string") {
		games = parseSigninMessage(entry.message);
	}
	const ok = games.some((g) => g.status === "success");
	const nick = (games.find((g) => g.status === "success" && g.nick !== "") ?? games.find((g) => g.nick !== ""))?.nick ?? "";
	return { ltuid, nick, games, ok };
}

/**
 * 生成通知文本（2026-12-02 用户调整格式，逐字照做）。
 *
 * 空数组 → 返回 `米游社签到：没有签到记录`（调用方一般不会走到）。
 */
export function formatSigninNotice(accounts: readonly SigninAccount[]): string {
	if (accounts.length === 0) return "米游社签到：没有签到记录";
	const blocks: string[] = [];
	for (const acct of accounts) {
		const lines: string[] = [`米游社 ${acct.ltuid}`];
		const success = acct.games.filter((g) => g.status === "success");
		if (success.length > 0) {
			for (const g of success) {
				const game = signinGameDisplayName(g.game);
				const nick = g.nick !== "" ? ` ${g.nick}` : "";
				lines.push(`  ${game}${nick}  ✅ ${signinStatusLabel(g.text)}`.replace(/\s+$/u, ""));
			}
		} else {
			lines.push(" ⚠️ 签到失败");
		}
		blocks.push(lines.join("\n"));
	}
	return blocks.join("\n\n");
}

/**
 * `results[]` → 账号数组（保持文件顺序）。
 * 每个账号 ok 按 B3 口径（一个游戏成功即成功）；顶层 ok 也按「至少一个账号成功」。
 */
export function buildSigninAccounts(results: readonly SigninResultLike[]): SigninAccount[] {
	return results.map((r) => toSigninAccount(r));
}

/** 顶层/账号级 ok 汇总（B3 口径）。 */
export function signinOverallOk(accounts: readonly SigninAccount[]): boolean {
	return accounts.some((a) => a.ok);
}
