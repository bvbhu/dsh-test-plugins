/**
 * 米游社签到通知内容生成（按接收者区分内容）—— 纯函数，便于单测。
 *
 * 用户 2026-12-01 定案（docs/bot-settings-page-impl.md §三.2）：数据源
 * sign-all-last.json 的 `results[]`（每条含 qq / ltuid / status / ok / message）：
 * - 主人：全部账号逐行名单（qq + 通行证 + 状态）；
 * - 私聊好友：只列 `qq == 该好友` 的条目（没有则返回 null，调用方跳过并记日志）；
 * - 群：只列 `qq ∈ 该群成员` 的条目；成员名单不可得 → 只发汇总 + warn（不猜）。
 */

/** 签到结果条目（sign-all-last.json results[] 的最小投影）。 */
export interface SigninEntry {
  qq: string;
  ltuid?: string;
  status?: string;
  ok?: boolean;
  message?: string;
}

/** 结果条目调用方从 JSON 读出来时的宽容投影（字段缺失全部按空处理）。 */
export interface RawSigninEntry {
  qq?: unknown;
  ltuid?: unknown;
  status?: unknown;
  ok?: unknown;
  message?: unknown;
}

/** 把原始 results[] 投影成 SigninEntry[]（qq 缺失的条目直接丢弃）。 */
export function normalizeSigninEntries(raw: unknown): SigninEntry[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: SigninEntry[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const rec = item as RawSigninEntry;
    const qq = typeof rec.qq === "string" ? rec.qq.trim() : typeof rec.qq === "number" ? String(rec.qq) : "";
    if (qq === "") continue;
    out.push({
      qq,
      ...(typeof rec.ltuid === "string" || typeof rec.ltuid === "number" ? { ltuid: String(rec.ltuid) } : {}),
      ...(typeof rec.status === "string" ? { status: rec.status } : {}),
      ...(typeof rec.ok === "boolean" ? { ok: rec.ok } : {}),
      ...(typeof rec.message === "string" ? { message: rec.message } : {}),
    });
  }
  return out;
}

/** 条目状态文字：成功 / 失败（原因取 message 首个非空行，截断防刷屏）。 */
export function entryStatusText(entry: SigninEntry): string {
  if (entry.ok === true) return "成功";
  const reason =
    String(entry.message ?? "")
      .split("\n")
      .map((s) => s.trim())
      .find(Boolean) ?? "";
  return reason === "" ? "失败" : `失败：${reason.slice(0, 80)}`;
}

/** 单条 → 一行「QQ x | 通行证 y | 状态」。 */
export function entryLine(entry: SigninEntry): string {
  const parts = [`QQ ${entry.qq}`];
  if (entry.ltuid !== undefined && entry.ltuid !== "") parts.push(`通行证 ${entry.ltuid}`);
  parts.push(entryStatusText(entry));
  return `- ${parts.join(" | ")}`;
}

/** 汇总行（所有接收者共享的头部）。 */
export function summaryLine(stamp: string, entries: readonly SigninEntry[]): string {
  const okCount = entries.filter((e) => e.ok === true).length;
  const failed = entries.length - okCount;
  if (entries.length === 0) return `米游社签到（${stamp}）：没有签到记录`;
  if (failed === 0) return `米游社签到完成（${stamp}）：${okCount} 个通行证已签到`;
  return `米游社签到完成（${stamp}）：成功 ${okCount} 个，失败 ${failed} 个`;
}

/** 主人：全部账号逐行名单。 */
export function masterMessage(stamp: string, entries: readonly SigninEntry[]): string {
  const lines = [summaryLine(stamp, entries), ...entries.map(entryLine)];
  if (entries.length === 0) lines.push("- （无账号记录）");
  return lines.join("\n");
}

/** 私聊好友：只列本人账号；没有任何相关条目 → null（调用方跳过并记日志）。 */
export function friendMessage(stamp: string, entries: readonly SigninEntry[], qq: string): string | null {
  const id = String(qq).trim();
  if (id === "") return null;
  const mine = entries.filter((e) => e.qq === id);
  if (mine.length === 0) return null;
  return [summaryLine(stamp, entries), ...mine.map(entryLine)].join("\n");
}

/**
 * 群：只列该群成员的账号；成员名单不可得（null）→ 只发汇总（不猜成员）。
 * 返回 { text, filtered }：filtered=false 表示走了「无成员名单」的汇总口径。
 */
export function groupMessage(
  stamp: string,
  entries: readonly SigninEntry[],
  members: readonly string[] | null,
): { text: string; filtered: boolean } {
  if (members === null) {
    return { text: summaryLine(stamp, entries), filtered: false };
  }
  const set = new Set(members.map((m) => String(m).trim()).filter(Boolean));
  const mine = entries.filter((e) => set.has(e.qq));
  const lines = [summaryLine(stamp, entries)];
  if (mine.length === 0) lines.push("- （本群成员今天没有签到记录）");
  else lines.push(...mine.map(entryLine));
  return { text: lines.join("\n"), filtered: true };
}

/** 一条待推送的签到通知。 */
export interface SigninDelivery {
  kind: "private" | "group";
  id: string;
  text: string;
}

export interface BuildSigninDeliveriesArgs {
  stamp: string;
  entries: readonly SigninEntry[];
  /** 主人 QQ（bot.mhy.master；空则不额外发主人副本）。 */
  masterQQ: string;
  /** 通知目标（bot.mhy.notify.targets；与主人重复的私聊目标会去重）。 */
  targets: readonly { kind: "private" | "group"; id: string }[];
  /**
   * 群成员名单；不可得返回 null（该群只发汇总并记 warning）。
   * 能力拓展（用户 2026-12-01 定案 §1）：成员来自官方
   * `GET /v2/groups/{group_openid}/members`，是异步的，故允许 Promise。
   */
  membersOf: (groupId: string) => readonly string[] | null | Promise<readonly string[] | null>;
}

/**
 * 按接收者生成待推送内容（用户 2026-12-01 定案 §三.2）：
 * 主人=全部名单；私聊好友=本人账号；群=群内成员账号（不可得→汇总+warn）。
 * 返回 deliveries 与 warnings（warnings 由调用方记 warn 日志，不猜数据）。
 *
 * 成员名单允许异步（官方群成员接口）—— 只有含群目标时才需要 await。
 */
export async function buildSigninDeliveries(a: BuildSigninDeliveriesArgs): Promise<{
  deliveries: SigninDelivery[];
  warnings: string[];
}> {
  const deliveries: SigninDelivery[] = [];
  const warnings: string[] = [];
  const masterId = String(a.masterQQ ?? "").trim();
  const seen = new Set<string>();
  if (masterId !== "") {
    deliveries.push({ kind: "private", id: masterId, text: masterMessage(a.stamp, a.entries) });
    seen.add(`private:${masterId}`);
  }
  for (const target of a.targets) {
    const id = String(target.id ?? "").trim();
    if (id === "") continue;
    const key = `${target.kind}:${id}`;
    if (seen.has(key)) continue;
    seen.add(key);
    if (target.kind === "group") {
      const members = await a.membersOf(id);
      const built = groupMessage(a.stamp, a.entries, members);
      if (!built.filtered) {
        warnings.push(`[as-one] bot-mhy: 群 ${id} 拿不到成员名单，只发签到汇总（不猜成员）`);
      }
      deliveries.push({ kind: "group", id, text: built.text });
    } else {
      const text = friendMessage(a.stamp, a.entries, id);
      if (text === null) {
        warnings.push(`[as-one] bot-mhy: 好友 ${id} 今天没有签到记录，跳过不发送`);
        continue;
      }
      deliveries.push({ kind: "private", id, text });
    }
  }
  return { deliveries, warnings };
}
