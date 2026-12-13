/**
 * 插件额度窗口（L2）→ 账号行徽章文案 —— **纯逻辑**。
 *
 * 为什么单独成文件：`used` 的语义是整个 L2 最容易搞错的一处 —— magpie 契约里
 * `used` 是**已用**百分比（host.js:4080-4131：`used: 42` = 已经用掉 42%），
 * 不是剩余。文案写成「剩余 42%」会把用户完全带偏，所以口径钉在纯函数里并单测。
 *
 * 复用既有 `AccountRows` 的徽章版式（`AccountRowRight`）：
 * - `key`   = 窗口名（如「5h」）
 * - `value` = 已用百分比 / 额度数字
 * - `sub`   = 重置时间（纯文本，不是徽章）
 */

/** 额度窗口（面板视图；形状与 api.ts 的 PluginUsageWindow 同形）。 */
export interface PluginUsageWindowLike {
  name: string;
  /** 已用百分比 0-100；null = 插件明确说「不知道」。 */
  used: number | null;
  amount?: number;
  limit?: number;
  unit?: string;
  /** ISO 串或毫秒时间戳。 */
  resetsAt?: string | number;
}

/** 一枚额度徽章（与 AccountRowRight 同形，便于直接塞进 AccountRow.right）。 */
export interface UsageBadge {
  key: string;
  value: string;
  sub: string | null;
  subPlain: boolean;
  tone: "ok" | "warn" | "bad" | undefined;
}

/**
 * 窗口 → 徽章。
 *
 * ⚠️ `used` 是**已用**：文案一律「已用 N%」。插件说不知道（used === null）时，
 * 若给了 amount/limit 就显示「amount/limit unit」，否则只显示窗口名 —— **不编数字**。
 *
 * 色调：已用 ≥ 90% 偏红（快满了），≥ 60% 偏黄，其余正常 —— 只是个提示，
 * 数值本身仍以插件给的为准。
 */
export function usageBadgeOf(window: PluginUsageWindowLike): UsageBadge {
  const key = window.name.trim();
  const value = usageValueOf(window);
  const reset = resetTextOf(window.resetsAt);
  const used = window.used;
  const tone: UsageBadge["tone"] =
    used === null ? undefined : used >= 90 ? "bad" : used >= 60 ? "warn" : "ok";
  return {
    key,
    value,
    sub: reset,
    subPlain: true,
    tone,
  };
}

/** 徽章右侧的数字部分（单独导出便于单测「已用」字样）。 */
export function usageValueOf(window: PluginUsageWindowLike): string {
  if (window.used !== null && Number.isFinite(window.used)) {
    return `已用 ${Math.round(window.used)}%`;
  }
  // 插件没说百分比：只有给了额度数字才显示数字，否则不编。
  if (typeof window.amount === "number" && Number.isFinite(window.amount)) {
    const unit = window.unit ? ` ${window.unit}` : "";
    const limit =
      typeof window.limit === "number" && Number.isFinite(window.limit)
        ? `/${window.limit}`
        : "";
    return `已用 ${window.amount}${limit}${unit}`;
  }
  return "已用 —";
}

/**
 * 重置时间 → 纯文本（本地时区）。
 *
 * 口径与渠道页既有的到期显示一致：24 小时内给 `HH:MM`，更远给 `MM-DD`。
 * 非法时间串一律给 null（不渲染 Invalid Date）。
 */
export function resetTextOf(resetsAt: string | number | undefined): string | null {
  if (resetsAt === undefined || resetsAt === null) return null;
  const d =
    typeof resetsAt === "number"
      ? new Date(resetsAt)
      : new Date(typeof resetsAt === "string" && resetsAt.trim() !== "" ? resetsAt : NaN);
  if (Number.isNaN(d.getTime())) return null;
  const pad = (n: number): string => String(n).padStart(2, "0");
  const within24h = d.getTime() - Date.now() <= 24 * 3600 * 1000 && d.getTime() >= Date.now();
  return within24h
    ? `重置 ${pad(d.getHours())}:${pad(d.getMinutes())}`
    : `重置 ${pad(d.getMonth() + 1)}-${pad(d.getDate())}`;
}

/**
 * 额度区整体文案（读失败 / 登录失效时显示的原因）。
 *
 * ⚠️ 失败时**不摆假数字** —— 只有真读到了窗口才显示徽章。
 */
export function usageErrorText(result: {
  ok: boolean;
  error?: string;
  signIn?: "expired" | "kept" | "renewed";
}): string | null {
  if (result.signIn === "expired") return result.error ?? "登录已失效，请重新接入账号";
  if (!result.ok) return result.error ?? "额度读取失败";
  if (result.error) return result.error;
  return null;
}
