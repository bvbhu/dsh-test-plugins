/**
 * 冷却目标 —— 「固定时长 / 北京时间点 / UTC 时间点」三种形态的解析与绝对时刻换算。
 *
 * 用户 2026-12-15 定案:「配置的冷却包括固定时间段(如 15min)和固定时间点
 * (如 0 点)」「使用我更习惯的北京时间」「可选:配置时支持固定时间(分钟)/
 * 北京时间 / utc 时间(小时)」(任务卡 docs/cooldown-persistence-task.md)。
 *
 * ## 为什么需要「时间点」形态(实测依据,不是猜测)
 *
 * `mrouter: 600`(10 分钟)是在拿「固定时长」硬凑「固定时刻」—— mrouter 的
 * 额度按**北京 0 点**重置:早上 8 点撞了,冷却到 8:10,而真正的恢复点是次日
 * 0 点,中间还要白撞 8 次。时间点形态让配置直接写 `"00:00"`,冷却一次到位。
 *
 * ⚠️ 时区换算(任务卡 §一,实测已对齐):北京 = UTC+8。
 * UTC 0 点 = 北京 8 点;北京 0 点 = UTC 前一天 16:00。
 * (用户口头曾问「UTC 0 点对应北京 18 点吗」—— 不是,是 8 点,别算反。)
 *
 * ## 语义:「下一个」该时刻
 *
 * 时间点指「下一个该时刻」—— 今天的那个点已过就落到明天;**正好站在点上时
 * 返回次日**(与 `nextBeijingMidnight` 的既有口径一致:此刻额度已刷新过,下一
 * 次刷新必然是明天的同一时刻)。北京与 UTC 都没有夏令时,纯整数偏移永远安全。
 */
import { BEIJING_OFFSET_S, DAY_S, nextBeijingMidnight } from "./daily-quota.js";

/** 固定时刻形态的时区。 */
export type CooldownTz = "beijing" | "utc";

/**
 * `scheduler.cooldown_overrides` 单条值的形态(2026-12-15 起;**旧值纯数字
 * 分钟继续可用**,升级不要求用户改配置):
 *
 * - `number`         → 固定时长(分钟),通用限流(TPM/RPM)用;
 * - `{tz, at}`       → 固定时刻:`"08:00"` = 北京时间点;`"utc 05:30"` = UTC
 *   时间点。日界额度(mrouter 北京 0 点 / fortytwo UTC 0 点)用。
 */
export type CooldownOverride =
  | number
  | { tz: CooldownTz; at: string };

/** 统一前缀(日志检索「配置为什么没生效」时先 grep 这个)。 */
function warn(message: string): void {
  console.warn(`[cooldown-target] ${message}`);
}

/** `"HH:MM"` → 当日分钟数(0..1439);不合法 → null。允许单位数小时(`"8:00"`)。 */
function minuteOfDayOf(at: string): number | null {
  const match = /^(\d{1,2}):(\d{2})$/.exec(at.trim());
  if (match === null) return null;
  const hour = Number(match[1]);
  const minute = Number(match[2]);
  if (!Number.isInteger(hour) || !Number.isInteger(minute)) return null;
  if (hour < 0 || hour > 23 || minute < 0 || minute > 59) return null;
  return hour * 60 + minute;
}

/** 分钟数 → 补零的 `"HH:MM"`(归一形态,存储与面板回显都吃这个)。 */
function padHHMM(minuteOfDay: number): string {
  const hh = String(Math.floor(minuteOfDay / 60)).padStart(2, "0");
  const mm = String(minuteOfDay % 60).padStart(2, "0");
  return `${hh}:${mm}`;
}

/**
 * 解析一条冷却覆盖值(坏值 → `null` + warn,**绝不抛** —— 配置来自 setting 表,
 * 一条写错不能拖垮请求路径)。
 *
 * | 写法 | 形态 |
 * |---|---|
 * | `15`(正数) | 固定时长(分钟) |
 * | `"08:00"` | 北京时间点 |
 * | `"utc 05:30"` | UTC 时间点 |
 * | `"beijing 08:00"` | 北京时间点(显式前缀,与裸写等价) |
 *
 * 0 / 负数 / 非法时刻(`"25:00"` / `"12:60"`) / 非法时区 / 其它类型 → `null`。
 */
export function parseCooldownOverride(raw: unknown): CooldownOverride | null {
  if (typeof raw === "number") {
    if (Number.isFinite(raw) && raw > 0) return raw;
    warn(`固定时长形态必须是正数分钟,已丢弃:${JSON.stringify(raw)}`);
    return null;
  }
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") {
      warn("时间点形态必须是非空字符串,已丢弃");
      return null;
    }
    // 前缀 "utc" / "beijing"(不区分大小写);裸写 = beijing(用户定案
    // 「使用我更习惯的北京时间」,裸写零前缀是给最常用形态的捷径)。
    let tz: CooldownTz = "beijing";
    let body = text;
    const prefixed = /^(beijing|utc)\s+(\S.*)$/i.exec(text);
    if (prefixed !== null) {
      tz = prefixed[1]!.toLowerCase() === "utc" ? "utc" : "beijing";
      body = prefixed[2]!;
    }
    const minuteOfDay = minuteOfDayOf(body);
    if (minuteOfDay === null) {
      warn(`时间点形态必须是 "HH:MM"(可带 utc/beijing 前缀),已丢弃:${JSON.stringify(raw)}`);
      return null;
    }
    return { tz, at: padHHMM(minuteOfDay) };
  }
  warn(`不支持的冷却覆盖形态(数字分钟 / "HH:MM" / "utc HH:MM"),已丢弃:${JSON.stringify(raw)}`);
  return null;
}

/**
 * 冷却覆盖 → **绝对**截止时刻(epoch 秒)。
 *
 * - 时长形态 → `now + 分钟 × 60`;
 * - 时刻形态 → 「下一个」该时刻(今天已过 → 明天;**正好在点上 → 次日**)。
 *
 * 纯整数换算(与 `nextBeijingMidnight` 同一口径):先平移到目标时区的墙钟,
 * 按天取整定位今天,再选「今天该时刻(未过)/ 明天该时刻(已过或正点)」,
 * 平移回 UTC。北京与 UTC 都没有夏令时,固定偏移永远成立。
 */
export function cooldownTargetOf(override: CooldownOverride, now: number): number {
  if (typeof override === "number") {
    return now + override * 60;
  }
  const offsetS = override.tz === "beijing" ? BEIJING_OFFSET_S : 0;
  const minuteOfDay = minuteOfDayOf(override.at);
  // parseCooldownOverride 已保证合法;这里再兜一层,坏值按「不冷却」处理
  // (返回 now,`inCooldown(now)` 为 false)而不是抛。
  if (minuteOfDay === null) {
    warn(`时间点 ${JSON.stringify(override.at)} 不合法,按不冷却处理`);
    return now;
  }
  const targetSecOfDay = minuteOfDay * 60;
  // 平移到目标时区墙钟后的「今天起点」与「当日已过秒数」。
  const shifted = now + offsetS;
  const dayStart = Math.floor(shifted / DAY_S) * DAY_S;
  const secOfDay = shifted - dayStart;
  // 「正好站在点上 → 次日」:<= 而不是 <(此刻刚刷新过,下一次必然是明天)。
  const next = secOfDay >= targetSecOfDay ? DAY_S : 0;
  return dayStart + next + targetSecOfDay - offsetS;
}

/**
 * 北京零点形态的便捷常量 —— `long` 档的**缺省**日界(任务卡 §3.4)。
 *
 * ⚠️ 这是「缺省,不是实测」:mrouter 的北京零点日界是 2026-12-12 的调研结论
 * (非实机日志证据),`amdtokenfactory` / `openrouter` 连调研结论都没有。
 * 各 provider 的真实日界要按上游 Usage 页确认后,在 `cooldown_overrides` 里
 * 显式配时间点形态,不要把这个缺省当普适真相。
 */
export const DEFAULT_LONG_DAY_BOUNDARY: Readonly<{ tz: CooldownTz; at: string }> = {
  tz: "beijing",
  at: "00:00",
};

/**
 * 「下一个北京零点」的直通(等价 `cooldownTargetOf({tz:"beijing",at:"00:00"}, now)`)。
 *
 * 与 `daily-quota.ts` 的 {@link nextBeijingMidnight} 既有口径完全一致 —— 留这个
 * 导出是为了让两条实现可以互相校验(cooldown-target.test.ts 里有等价断言),
 * 也让 `long` 档的缺省日界有一个**单一出处**。
 */
export function nextBeijingMidnightViaTarget(now: number): number {
  return cooldownTargetOf({ ...DEFAULT_LONG_DAY_BOUNDARY }, now);
}
