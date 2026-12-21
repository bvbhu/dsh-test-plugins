/**
 * 渠道页账号行右侧「剩余额度 + 最近到期」的纯逻辑 —— 单独成文件只为能单测（无 jsdom 基建）。
 *
 * ## 用户 2026-12-21 定案（渠道页截图 6 条里的 ①）
 * 「尽量在这里显示所有账号的剩余额度和到期时间；没有到期时间的可以显示为 -，包括 sensenova」。
 *
 * ## 口径
 * - 逐账号快照 `ChannelAccount.credits`（后端 `accountsWithCredits` 读 `chQuotaCache`，
 *   已覆盖 trae / workbuddy / minimax / codearts / sensenova / astudio 六家）优先：
 *   一个账号一行、各摆各的「剩余积分 + 最近到期」—— 不再把第一行的 provider 级窗口
 *   抄到所有行（那是撒谎）。
 * - 没有到期时间（`expires_at_ms == null`）显式显示 `-`（用户原话），不再留空。
 * - 账号自身没有快照时，**只给第一行**回落插件 provider 级窗口徽章（`auth.usage`
 *   是按 provider 问的，抄到每一行等于把一个数说成多个）。
 */
import type { ChannelCredits } from "../../types";
import type { AccountRowRight } from "../../components/AccountRows";

/** 缺失到期时间的占位（用户 2026-12-21 原话「显示为 -」）。 */
export const EXPIRY_PLACEHOLDER = "-";

/** epoch 毫秒 → 本地时间；缺失/非法 → `-`（用户定案：没有到期时间显示 `-`）。 */
export function fmtExpiryMs(ms: number | null | undefined): string {
  if (!ms) return EXPIRY_PLACEHOLDER;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return EXPIRY_PLACEHOLDER;
  return d.toLocaleString();
}

/** 数字人话（千分位，最多两位小数）；null / undefined → `—`（未知不是 0）。 */
export function fmtCreditsNumber(v: number | null | undefined): string {
  if (v === null || v === undefined) return "—";
  return Number(v).toLocaleString(undefined, { maximumFractionDigits: 2 });
}

/**
 * 单账号额度快照 → 账号行右侧徽章；`null` = 这个账号没有可用快照（渠道无额度子系统，
 * 或还没拉过）。
 *
 * `not_applicable=true`（渠道没有额度能力）一律不摆徽章 —— 「无数据 ≠ 0」。
 */
export function accountRowCreditsRight(
  credits: ChannelCredits | null | undefined,
): AccountRowRight | null {
  if (credits === null || credits === undefined || credits.not_applicable) return null;
  return {
    key: "剩余积分",
    value: fmtCreditsNumber(credits.left),
    // 没到期时间也显式写 `最近到期 -`（用户 2026-12-21 定案）。
    sub: `最近到期 ${fmtExpiryMs(credits.expires_at_ms)}`,
    tone: credits.left !== null && credits.left !== undefined ? "ok" : "warn",
  };
}

/**
 * 选出一行账号右侧摆什么：
 * 1. 该账号自己的额度快照（所有账号都摆）；
 * 2. 没有快照时，**仅第一行**回落插件 provider 级窗口徽章（`auth.usage` 按 provider 问）；
 * 3. 都没有 → `null`（右侧留空，不编数字）。
 */
export function pickAccountRowRight(args: {
  credits: ChannelCredits | null | undefined;
  index: number;
  providerBadges: ReadonlyArray<AccountRowRight>;
}): AccountRowRight | null {
  const own = accountRowCreditsRight(args.credits);
  if (own !== null) return own;
  if (args.index !== 0) return null;
  return args.providerBadges[0] ?? null;
}
