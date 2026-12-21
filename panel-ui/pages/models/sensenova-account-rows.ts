/**
 * SenseNova 展开页账号行右侧的「剩余额度 + 最近到期」—— 纯逻辑，单独成文件只为能单测
 * （无 jsdom 基建）。
 *
 * ## 用户 2026-12-21 定案（渠道页截图 6 条里的 ①）
 * 「尽量在这里显示所有账号的剩余额度和到期时间；没有到期时间的可以显示为 -，包括 sensenova」。
 *
 * ## 口径
 * - 5h / 周可用两枚徽章保留（2026-11-08 用户定案：两个窗口各带名字、互不相加）；
 * - **所有账号**都补一枚「最近到期」= 主数字（5h/周余量较小值）所属窗口的重置时刻
 *   （`bindingWindow` 指哪个窗口就用哪个的 resetAt，与卡头同源）；
 * - 没有到期时间 → 显式 `-`（用户原话）；
 * - 一条额度数据都没有（quota 未采集 / 登录冻结）→ 也摆「剩余额度 —」+「最近到期 -」，
 *   不再让账号行右侧空着（「尽量显示所有账号的剩余额度和到期时间」）。
 */
import type { GeneralPoolSummary } from "@as-one/panel/src/sensenova-pool.js";
import type { AccountRowRight } from "../../components/AccountRows";

/** 缺失到期时间的占位（用户 2026-12-21 原话「显示为 -」）。 */
export const SENSENOVA_EXPIRY_PLACEHOLDER = "-";

/** 数值取整 + 千分位；null/undefined → `—`（未知不是 0，与 SenseNovaPage 的 n() 同口径）。 */
function numText(value: number | null | undefined): string {
  if (value === null || value === undefined) return "—";
  return Math.round(value).toLocaleString("en-US");
}

/** epoch 秒 → 「HH:mm」（5h 窗口重置，当天内给到分钟才有意义）。 */
function tsTime(value: number | null | undefined): string {
  if (!value) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const d = new Date(value * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getHours())}:${p(d.getMinutes())}`;
}

/** epoch 秒 → 「MM-DD」（周窗口重置，给到分钟只是噪音）。 */
function tsDate(value: number | null | undefined): string {
  if (!value) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const d = new Date(value * 1000);
  const p = (x: number) => String(x).padStart(2, "0");
  return `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/**
 * 账号「最近到期」的显示文本：`resetAt`（epoch 秒）→ 24 小时内 `HH:mm`，更远 `MM-DD`，
 * 缺失 → `-`。
 *
 * 口径与渠道卡头 / `panel-ui/components/plugin-usage-view.ts` 的 `resetTextOf` 一致
 * （24 小时分界），但这里是**纯函数且可注入 nowMs**，便于单测固定时刻。
 */
export function sensenovaExpiryText(
  resetAtSec: number | null | undefined,
  nowMs: number = Date.now(),
): string {
  // 0 / 缺失 / 非有限数都当「没有到期时间」（epoch 0 不是真实重置点，与旧 tsTime/tsDate 的 falsy 口径一致）。
  if (!resetAtSec || !Number.isFinite(resetAtSec)) {
    return SENSENOVA_EXPIRY_PLACEHOLDER;
  }
  const ms = resetAtSec * 1000;
  const d = new Date(ms);
  if (Number.isNaN(d.getTime())) return SENSENOVA_EXPIRY_PLACEHOLDER;
  const p = (x: number) => String(x).padStart(2, "0");
  const within24h = ms - nowMs <= 24 * 3600 * 1000 && ms >= nowMs;
  return within24h
    ? `${p(d.getHours())}:${p(d.getMinutes())}`
    : `${p(d.getMonth() + 1)}-${p(d.getDate())}`;
}

/** 主数字所属窗口（bindingWindow）的重置时刻（epoch 秒）；没有数据 → null。 */
export function sensenovaExpiryAt(pool: GeneralPoolSummary | null): number | null {
  if (pool === null) return null;
  if (pool.bindingWindow === "w5") return pool.w5ResetAt;
  if (pool.bindingWindow === "w7") return pool.w7ResetAt;
  return null;
}

/**
 * 一个 SenseNova 账号 → 右侧徽章列表。
 *
 * - 有通用池余量：摆 5h可用 / 周可用（各带自己的重置时间，原版式不变）；
 * - 一条都没有：摆「剩余额度 —」（未知不是 0）；
 * - 再多摆一枚「最近到期」= 主数字所属窗口的重置时刻，缺失 → `-`（用户 2026-12-21 定案）。
 */
export function sensenovaAccountRights(
  pool: GeneralPoolSummary | null,
  nowMs: number = Date.now(),
): AccountRowRight[] {
  const rights: AccountRowRight[] = [];
  if (pool !== null && pool.remaining !== null) {
    rights.push({
      key: "5h可用",
      value: numText(pool.remaining),
      sub: pool.w5ResetAt ? `重置 ${tsTime(pool.w5ResetAt)}` : null,
      subPlain: true,
      // 卡头那个「较小值」来自 5h 窗口时，这枚就是主数字 → 用 ok 色调强调它。
      tone: pool.bindingWindow === "w5" ? "ok" : "warn",
    });
  }
  if (pool !== null && pool.weekRemaining !== null) {
    rights.push({
      key: "周可用",
      value: numText(pool.weekRemaining),
      sub: pool.w7ResetAt ? `重置 ${tsDate(pool.w7ResetAt)}` : null,
      subPlain: true,
      tone: pool.bindingWindow === "w7" ? "ok" : "warn",
    });
  }
  if (rights.length === 0) {
    // 没拉到余量（冻结 / 未采集）也显式摆「剩余额度 —」，不编数字（不是 0）。
    rights.push({ key: "剩余额度", value: numText(null) });
  }
  rights.push({
    key: "最近到期",
    value: sensenovaExpiryText(sensenovaExpiryAt(pool), nowMs),
  });
  return rights;
}
