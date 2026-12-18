/**
 * trae 凭据的**一次性自动续期**(2026-12-06 用户定案:「trae 由你确定方案」)。
 *
 * ## 为什么需要
 *
 * `bvbhu` 账号本地 `expires_at = 2026-12-15`(还有 9 天),但上游**已经吊销**了
 * token,于是聊天一路 401。`core/config/credentials.ts` 的 `needsRefresh()` 只看
 * 本地到期时间 —— 它**抓不到提前吊销**。这类失效只能由「真吃到 401」来发现,
 * 所以触发点是网关的错误出口(见 `src/gateway-upstream.ts` 的
 * `onTraeAuthExpired` 钩子),而不是到期窗口。
 *
 * ## 与 minimax / sensenova 的差别
 *
 * 结构照 `panel/minimax-renew.ts`(单飞表 + vault.rotate + 确定失败抛可操作指引),
 * 但有两处是这里独有的:
 *
 * 1. **复用 `refreshTraeToken()`**(`panel/refresh.ts`)—— **不新写 DeviceProof**。
 *    仓库里存在两套互不一致的 DeviceProof 实现(core 的 `device_proof()` 用
 *    「machine:device:毫秒」冒号连接,panel 的 `traeDeviceProof()` 用
 *    「POST\npath\nclientId\nrefreshToken\nts\nnonce」换行连接),真实上游哪一套
 *    能刷通**尚未实测**。面板的刷新(`refresh_run`)走的正是 `panel/refresh.ts`
 *    那条路 —— 它是目前**唯一已知能跑通**的路径,所以这里原样调它,不去碰
 *    任何一套签名。
 * 2. **失败退避**(模块级 5 分钟窗口)。trae 的 401 是**每个请求**都会发生的,
 *    不像 minimax 只在面板方法里偶发:没有退避的话,一个 refresh_token 已作废的
 *    账号会被每个进来的请求各打一次上游 —— 既刷不出结果,又白吃风控。
 *
 * ## 并发
 *
 * 同一个账号可能被多个在途请求同时撞上 401。并发续期会让上游把同一个
 * refresh_token 用两次 —— 上游会**轮换** refresh_token,第二次极可能被判重放
 * (与 minimax 同一顾虑)。所以用**单飞表**按 `provider/username` 合并。
 *
 * ## 不做「内联重试」
 *
 * 网关那侧**不等**这里(见 `gateway-upstream.ts` 的钩子注释):401 那次照常
 * 落冷却 + 换档,这里在后台把新 token 写回库,续期成功再把这个账号的冷却解掉
 * ⇒ 下一跳即用新 token。为什么不原地等:
 * - trae 的续期虽然只是**一次** ExchangeToken 请求(~1s),但它**不是**总能在
 *   这一次请求里救回来的 —— 直连真实模型的尝试预算 `maxAttempts` 夹了链长
 *   (`gateway-upstream.ts:703`),单账号 trae 时链长 = 1 ⇒ 预算就是 1 次,
 *   「等续期完成再重发一次」在这条最常见的链上**根本没有第二次机会**;
 * - 为一个多数情况下用不上的重发,给每次 401 都硬等 1s 的 TTFT 不划算。
 */

import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { CheckinError } from "@as-one/core/src/connectors/checkin.js";

import { refreshTraeToken, type RefreshOutcome } from "./refresh.js";

// ---------------------------------------------------------------------------
// 退避参数
// ---------------------------------------------------------------------------

/**
 * 一次续期失败后,**多少毫秒内不再打上游**。
 *
 * 取 5 分钟依据:
 * - `dingminhua/dsh-connect-trae` 的实现就是「刷新失败记忆 5 分钟」—— 这是本仓库
 *   参考过的现成口径;
 * - 固定窗口而**不做指数递增**:401 这条路本身已经被网关的账号冷却挡着
 *   (`router.finish` 已按 auth 落冷却),窗口只是再加一道「别在冷却期内反复
 *   试上游」;指数递增会让「一次网络抖动」把恢复时间推到几十分钟之后,
 *   而 refresh_token 真作废时无论等多久都得人工重新登录 —— 递增没有收益。
 */
export const TRAE_RENEW_BACKOFF_MS = 5 * 60_000;

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** 续期所需的依赖:凭据库 + 这条凭据的行主键。 */
export interface TraeRenewDeps {
  vault: CredentialVault;
  /** 该账号在库里的 provider(通常就是 "trae")。 */
  provider: string;
  /** 该账号的 username(credential 表主键之一)。 */
  username: string;
}

/** 续期成功后的新凭据(可供调用方重试/展示用;库已原子写回)。 */
export interface TraeRenewResult {
  /** 新 access token(桶里写的是这个)。 */
  secret: string;
  /**
   * 库里现在的 refresh token。
   * 上游轮换时是**新值**;没轮换时是旧值(rotate 的语义是「只在拿到新值时覆盖」)。
   */
  refreshSecret: string | null;
  /** 新到期时刻(epoch **秒**);`null` = 上游没给到期(库里旧值保留)。 */
  expiresAt: number | null;
}

interface FailureRecord {
  /** 上次失败的时刻(epoch 毫秒)。 */
  failedAt: number;
  /** 连续失败次数(只用于文案与诊断)。 */
  attempts: number;
}

// ---------------------------------------------------------------------------
// 模块级状态
// ---------------------------------------------------------------------------

/** 单飞表:`provider/username` → 进行中的续期 Promise。 */
const inflight = new Map<string, Promise<TraeRenewResult | null>>();

/** 失败退避表:`provider/username` → 上次失败记录。 */
const failures = new Map<string, FailureRecord>();

// ---------------------------------------------------------------------------
// 退避
// ---------------------------------------------------------------------------

/** 记一次失败(覆盖 failedAt,累加 attempts)。 */
function noteFailure(key: string, now: number): void {
  const prev = failures.get(key);
  failures.set(key, { failedAt: now, attempts: (prev?.attempts ?? 0) + 1 });
}

/** 成功则清掉退避记录(下次 401 立刻可以再试)。 */
function clearFailure(key: string): void {
  failures.delete(key);
}

/**
 * 退避窗口检查。
 *
 * @returns 窗口内的**跳过文案**(已含「N 分钟内不再重试」)/ 窗口外 `null`
 */
function backoffMessageOf(key: string, now: number): string | null {
  const rec = failures.get(key);
  if (rec === undefined) return null;
  const leftMs = rec.failedAt + TRAE_RENEW_BACKOFF_MS - now;
  if (leftMs <= 0) {
    failures.delete(key); // 窗口过了:清掉,下次真再试
    return null;
  }
  // 向上取整:剩 30 秒也报「1 分钟」,不报「0 分钟」(那看起来像可以立刻重试)。
  const minutes = Math.max(1, Math.ceil(leftMs / 60_000));
  return (
    `trae 自动续期已连续失败 ${rec.attempts} 次,${minutes} 分钟内不再重试` +
    `(窗口内继续请求只会白打上游)。若 refresh_token 已被作废,` +
    `需在 Trae 客户端重新登录并重新导入凭据(含 user_id/uid)。`
  );
}

// ---------------------------------------------------------------------------
// 失败原因归类
// ---------------------------------------------------------------------------

/**
 * 上游/凭据层的**确定失败**(重试无意义,必须人工重新授权)vs **暂时失败**。
 *
 * 判据来自 `panel/refresh.ts` 与 core 的现有文案:
 * - `refresh token is not matched to the client`(上游 040004,edition 判错或
 *   refresh_token 已被换掉);
 * - `invalid_grant` / `this refresh token can no longer be used`(作废);
 * - `expired`(已过期);
 * - `无 refresh token` / `没有 user_id/uid` / `device_id` / `machine_id` /
 *   `device_keypair`(凭据**形态**不够,重导才补得上)。
 */
const DEFINITIVE_FAILURE_RE =
  /invalid_grant|not matched|no longer|invalid.?refresh|expired|作废|重新登录|重新导入|无 refresh token|user_id|device_id|machine_id|device_keypair|缺少/i;

/** 失败归因后拼出的可操作文案。 */
function describeFailure(detail: string): string {
  if (DEFINITIVE_FAILURE_RE.test(detail)) {
    return (
      `trae 自动续期失败:${detail} —— 需在 Trae 客户端重新登录并重新导入凭据` +
      `(含 user_id/uid);凭据缺失/作废时刷新救不回来。`
    );
  }
  return (
    `trae 自动续期失败:${detail} —— 上游或网络暂时失败,` +
    `已暂停自动续期 ${Math.round(TRAE_RENEW_BACKOFF_MS / 60_000)} 分钟,` +
    `期间请按原 401 处理;若持续失败,需在 Trae 客户端重新登录并重新导入凭据。`
  );
}

// ---------------------------------------------------------------------------
// 主流程
// ---------------------------------------------------------------------------

/**
 * 用 refresh_token 续期一次并**原子写回库**。
 *
 * ⚠️ 必须在成功时把 `refreshSecret` 一起写回:trae 的 ExchangeToken **轮换**
 * refresh_token,只写 secret 不写 refresh ⇒ 下次刷新必挂(旧 refresh_token 已作废)。
 *
 * @returns 新凭据;`null` = 库里根本没有 `refresh_token`
 *          (此时**不重试**,让调用方按原 401 报错 —— 没有的东西刷不出来)
 * @throws {@link CheckinError} 上游拒绝 / 网络失败 / 写库失败 / 仍在退避窗口内。
 *         消息里带上游原因 + 可操作指引,由调用方决定怎么记日志。
 */
export async function renewTraeAccount(deps: TraeRenewDeps): Promise<TraeRenewResult | null> {
  const key = `${deps.provider}/${deps.username}`;

  // ① 单飞:同账号的并发 401 只打一次上游(顺序很重要 —— 退避检查排在后面,
  //    否则「正在续期」的那几百毫秒内进来的第二个请求会被误报成「在退避窗口内」)。
  const running = inflight.get(key);
  if (running !== undefined) return running;

  // ② 退避:上次失败还没过窗口 → 直接跳过,不去打上游。
  const blocked = backoffMessageOf(key, Date.now());
  if (blocked !== null) throw new CheckinError(blocked);

  const run = (async (): Promise<TraeRenewResult | null> => {
    const stored = await deps.vault.get(deps.provider, deps.username).catch(() => null);
    const refreshSecret = stored?.refreshSecret ?? "";
    if (!refreshSecret) return null; // 无 refresh_token:不重试,按原 401 报错

    let outcome: RefreshOutcome;
    try {
      // ⚠️ **复用**面板既有刷新路径(契约按 edition、应答解析复用 core 的
      // parse_refresh_response)。**不要**在这里另写 DeviceProof。
      outcome = await refreshTraeToken({
        provider: deps.provider,
        username: deps.username,
        secret: stored?.secret ?? null,
        refreshSecret,
        expiresAt: stored?.expiresAt ?? null,
        raw: stored?.raw ?? {},
      });
    } catch (err) {
      noteFailure(key, Date.now());
      const detail = err instanceof Error ? err.message : String(err);
      // task-21(2026-12-19,用户「不想反复登录」):上游**确定**拒绝(DEFINITIVE_FAILURE_RE
      // 命中,invalid_grant 等)⇒ 把结论写进凭据 raw(`raw.signIn = "expired"`),调度
      // (src/repo.ts:223 的 isExpiredCredentialRaw)读到标记后**跳过该行** —— 不再
      // 只靠 15 分钟冷却 + 5 分钟退避把死号反复拉出来撞 401。链路复用 minimax
      // (panel/minimax-renew.ts:88-99)。用户从 Trae 客户端重新登录重导凭据时
      // `vault.put` 整体替换 raw,标记随之清掉,账号自然回池。
      // ⚠️ **只在确定失败时写**:瞬时网络错误没有证据说 refresh_token 作废,
      // 标死会让活号被调度踢出候选池。写库失败不挡报错(报错优先),下次续期
      // 失败还会再试写。
      if (DEFINITIVE_FAILURE_RE.test(detail)) {
        await deps.vault
          .rotate(deps.provider, deps.username, { rawPatch: { signIn: "expired" } })
          .catch(() => {
            /* 写标记失败不影响本次如实报错 */
          });
      }
      throw new CheckinError(describeFailure(detail));
    }

    // expiresAtMs 是**毫秒**;vault 契约是**秒**(见 CredentialVault.rotate)。
    const expiresAtSec =
      outcome.expiresAtMs !== null && Number.isFinite(outcome.expiresAtMs)
        ? Math.floor(outcome.expiresAtMs / 1000)
        : null;

    try {
      await deps.vault.rotate(deps.provider, deps.username, {
        secret: outcome.accessToken,
        // 上游轮换才覆盖;没给就保留旧值(rotate 的 `undefined` = 保留)。
        refreshSecret: outcome.refreshToken ?? undefined,
        expiresAt: expiresAtSec ?? undefined,
      });
    } catch (err) {
      // 这一步失败比上游失败更糟:上游**已经把** refresh_token 轮换掉了,
      // 而新令牌没落盘 ⇒ 库里那条 refresh_token 可能已经作废 —— 必须说清楚
      // 「要重新授权」,而不是让人以为等一会儿就好。
      noteFailure(key, Date.now());
      throw new CheckinError(
        `trae 续期已拿到新令牌但写回凭据失败:` +
          `${err instanceof Error ? err.message : String(err)} —— ` +
          `新令牌未落盘,且上游已轮换 refresh_token,下次请求仍会 401;` +
          `请检查数据库是否可写,必要时在 Trae 客户端重新登录并重新导入凭据(含 user_id/uid)。`,
      );
    }

    clearFailure(key); // 成功了:退避记录作废
    return {
      secret: outcome.accessToken,
      refreshSecret: outcome.refreshToken ?? refreshSecret,
      expiresAt: expiresAtSec,
    };
  })().finally(() => inflight.delete(key));

  inflight.set(key, run);
  return run;
}

// ---------------------------------------------------------------------------
// 测试/诊断
// ---------------------------------------------------------------------------

/**
 * 清空模块级状态(单飞表 + 退避表)。
 *
 * ⚠️ 只给**测试**用:模块级状态在进程内共享,用例之间必须清干净,
 * 否则「上一条用例的失败记录」会把下一条的续期直接挡在退避窗口外。
 */
export function resetTraeRenewState(): void {
  inflight.clear();
  failures.clear();
}