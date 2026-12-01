/**
 * 签到账号选择 —— 纯函数,便于单测(2026-12-02 新增)。
 *
 * 背景:凭据里可能有**已停用**的账号(典型:被上游作废的旧 WorkBuddy 令牌,
 * 用户重新登录后通过「自动发现」导入了新账号,旧的只是 disable 掉)。停用账号
 * 仍留在 vault 里,`checkinAccountsOf` 是按 vault 顺序列出的,于是:
 *   - `checkinStatus` 的「代表账号」语义(序号最小的带令牌账号)会一直落在它
 *     身上,面板与概览因此长期显示 `HTTP 401`,看起来像「渠道坏了」;
 *   - `checkinClaim` 的批量模式会继续拿它去打上游,天天换回一个 401,还污染
 *     当日签到报告。
 *
 * 所以两处选择都改成「启用优先」:显式给了 `index` 就照办(用户点了那一行,
 * 尊重他的选择);没给就只在启用账号里挑,一个都没有才退回全部。
 */

/** 选择所需的最小账号形状(与 `CheckinInputAccount` 结构兼容)。 */
export interface SelectableAccount {
  index: number;
  token: string | null;
  enabled: boolean;
}

/**
 * `checkinStatus` 的「代表账号」。
 *
 * - 给了 `index`:就找那一个(不管启用与否,调用方明确要它);
 * - 没给:启用且有令牌的优先;都停用才退回「有令牌的第一个」(诚实反映仍会失败)。
 */
export function pickRepresentativeAccount<T extends SelectableAccount>(
  withToken: T[],
  index?: number,
): { account: T | null; reason: string | null } {
  if (index !== undefined) {
    const hit = withToken.find((a) => a.index === index);
    return hit
      ? { account: hit, reason: null }
      : { account: null, reason: `账号序号不存在: ${String(index)}` };
  }
  const enabled = withToken.filter((a) => a.enabled);
  const chosen = enabled[0] ?? withToken[0] ?? null;
  return { account: chosen, reason: chosen ? null : "该渠道没有带令牌的凭据,无法查询签到" };
}

/**
 * `checkinClaim` 的批量目标。
 *
 * - 给了 `index`:只跑那一个(显式点名,即使已停用);
 * - 没给:只跑启用账号;全都停用时返回空并给出原因,不再拿失效令牌打上游。
 */
export function claimTargetsOf<T extends SelectableAccount>(
  accounts: T[],
  index?: number,
): { targets: T[]; reason: string | null } {
  if (index !== undefined) {
    const targets = accounts.filter((a) => a.index === index);
    return targets.length > 0
      ? { targets, reason: null }
      : { targets: [], reason: `账号序号不存在: ${String(index)}` };
  }
  const enabled = accounts.filter((a) => a.enabled);
  if (enabled.length > 0) return { targets: enabled, reason: null };
  return { targets: [], reason: "该渠道没有启用的凭据(全部已停用),跳过签到" };
}
