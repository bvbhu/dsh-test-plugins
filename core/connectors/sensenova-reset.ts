/**
 * SenseNova 限流/额度耗尽 ⇒ **恢复时刻**的取数（2026-12-15 用户报
 * 「sensenova 额度耗尽的信息有没有附带重置时间；如果没有，由连接器读」）。
 *
 * ## 问题
 *
 * 上游的 429 响应**没有任何时间信息**：body 只有
 * `{"error":{"message":"resource pool tpm exhausted","type":"quota_exceeded_error",
 * "code":"8"}}`，既没有时间戳，也没有 `Retry-After` 头（实测最近 5 天
 * 4055 条 sensenova 请求、226 条失败、109 条耗尽类，原文全是这个形态）。
 * ⇒ 网关拿不到「什么时候能恢复」，只能按默认冷却猜 —— 要么醒得太早继续
 * 撞，要么睡得太久浪费额度。
 *
 * ## 真相在别处
 *
 * 额度接口（控制台 pool-usage）给每个窗口一个 `reset_at`，那才是**真正的
 * 恢复时刻**。运行期额度中心（`core/datahub/quota.ts` 的 `quotaHub`）里
 * `sensenova/<username>` 那一行已经存着它 —— 额度刷新时写的。
 *
 * ## 取数策略（A 优先 + B 兜底，lead 2026-12-15 定案）
 *
 * - **A（读缓存）**：零额外上游调用。命中「哪个窗口耗尽」就取那个窗口的
 *   `reset_at`（判据见 {@link rate_limit_reset_at}）。
 * - **B（兜底现查）**：**缓存里没有这个账号 / 读不到时刻**时才现查一次
 *   pool-usage，并且**同一账号 60 秒内只查一次**（进程内节流）。
 *   ⚠️ 必须限流：429 连发时每次现查都会再打一次上游，那正是把风控打疼的
 *   时候；缓存几乎总是有值（额度刷新周期 1h，撞限流时大概率刚刷过）。
 *
 * ## 边界
 *
 * - 给不出 ⇒ `null`（**绝不编**一个时刻）。网关据此走自己的冷却口径。
 * - 时刻已在过去 ⇒ `null`（过期时刻没有意义）。
 * - 本模块**只读**运行期缓存 + （必要时）打一次上游额度接口；
 *   **不写**凭据、不改配额表。
 */
import { quotaHub } from "../datahub/quota.js";
import { rate_limit_reset_at, type SensenovaResetSnapshot } from "./sensenova-usage.js";

/**
 * **只读**从运行期额度中心取某账号的限流恢复时刻（epoch 秒）；给不出 ⇒ null。
 *
 * 与 {@link sensenovaRateLimitResetAt} 的区别：本函数**只走 A 路径**（读 quotaHub
 * 缓存），**不兜底现查** pool-usage。用途是插件迁出后由宿主经 `options.resetAtOf`
 * 注入给插件（2026-12-20）—— 插件在自己的 429 错误路径上只想要一个「缓存里有就给、
 * 没有就 null」的只读查询，不该为了查重置时刻再打一次上游（那正是风控时最不该做的）。
 *
 * 判据与 A 路径一致（{@link rate_limit_reset_at}）：窗口见底取较晚的 reset_at，
 * 否则回落被选中窗口的 expires_at，已过期 ⇒ null。
 */
export function sensenovaResetAtFromHub(
  username: string,
  nowEpochS: number,
): number | null {
  const cached = quotaHub.get(`sensenova/${username}`)?.snapshot ?? null;
  return rate_limit_reset_at(cached, nowEpochS);
}

/** 兜底现查的节流窗口（毫秒）—— 同一账号在这个窗口内只查一次。 */
export const SENSENOVA_RESET_LOOKUP_THROTTLE_MS = 60_000;

/** 上一次兜底现查的时刻（账号 → epoch ms）。进程级。 */
const lastLookupAtMs = new Map<string, number>();

/** 清空节流表（测试用；换账号/换凭据后不该留着旧时刻）。 */
export function clearSensenovaResetLookupCache(): void {
  lastLookupAtMs.clear();
}

/**
 * 取某账号的限流恢复时刻（epoch 秒）；给不出 ⇒ null。
 *
 * @param username sensenova 账号名。
 * @param nowEpochS 「现在」（epoch 秒）—— 用来判断时刻是否已过去。
 * @param lookup 兜底现查（默认不查 ⇒ 只走 A 路径）。给定时才会被调用，
 *   且受 60s 节流保护。
 * @returns 绝对时刻（epoch 秒）或 null。
 */
export async function sensenovaRateLimitResetAt(
  username: string,
  nowEpochS: number,
  lookup?: (username: string) => Promise<SensenovaResetSnapshot | null>,
): Promise<number | null> {
  // ── A：读运行期缓存（零上游调用）────────────────────────────────────────
  const cached = quotaHub.get(`sensenova/${username}`)?.snapshot ?? null;
  const fromCache = rate_limit_reset_at(cached, nowEpochS);
  if (fromCache !== null) return fromCache;

  // ── B：兜底现查（有节流）───────────────────────────────────────────────
  if (lookup === undefined) return null;
  // ⚠️ 「从未查过」用 **undefined** 表示，**不能用 0**：`Date.now()` 在测试的
  // 冻结时钟下可能正好是 0，用 0 当「上次时刻」会让**第一次**调用被误判成
  // 「刚查过」而跳过 —— 兜底路径整个失效。
  const last = lastLookupAtMs.get(username);
  const nowMs = Date.now();
  if (last !== undefined && nowMs - last < SENSENOVA_RESET_LOOKUP_THROTTLE_MS) {
    // 节流窗口内不重复打上游 ⇒ 返回缓存里能给的（上面已经算过，这里是 null）。
    return null;
  }
  lastLookupAtMs.set(username, nowMs);
  let fresh: SensenovaResetSnapshot | null = null;
  try {
    fresh = await lookup(username);
  } catch {
    // 查不到就查不到 —— 绝不因为「查重置时刻失败」而影响请求本身。
    return null;
  }
  if (fresh === null) return null;
  // ⚠️ 现查到的结果**写回缓存**吗？**不写** —— 缓存的形状由额度刷新路径维护
  // （它还带 limit/packs/expires_at 等字段），这里只有窗口信息；写进去会
  // 把「部分快照」冒充「完整快照」，反而害了卡片头与调度器。
  return rate_limit_reset_at(fresh, nowEpochS);
}
