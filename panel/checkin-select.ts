/**
 * 签到账号选择 —— 纯函数,便于单测(2026-12-02 新增,当日下午按用户 m16865 修订)。
 *
 * 背景:凭据里可能有**已停用**的账号(典型:被上游作废的旧 WorkBuddy 令牌,
 * 用户重新登录后通过「自动发现」导入了新账号,旧的只是 disable 掉)。停用账号
 * 仍留在 vault 里,`checkinAccountsOf` 是按 vault 顺序列出的,于是:
 *   - `checkinStatus` 的「代表账号」语义(序号最小的带令牌账号)会一直落在它
 *     身上,面板与概览因此长期显示 `HTTP 401`,看起来像「渠道坏了」;
 *   - 旧版 `checkinClaim` 的批量模式只挑启用账号,漏掉停用但可能仍可签的号。
 *
 * 所以现在两种语义分开:
 *   - `checkinStatus` 仍「启用优先」(只挑代表账号,不实际领取);
 *   - `checkinClaim` 无 index 时**签全部账号**(含停用),无令牌者由上层
 *     checkinClaimOne 跳过。失效旧账号 330134472138 已从 DB 物理删除,故放开
 *     全签不会签出 401(用户 m16865 / db-cleanup-wb 定案)。
 * 显式给了 index 时两处都照办(用户点了那一行,尊重他的选择)。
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
 * `checkinClaim` 的批量目标(用户 m16865:签到签全部账号)。
 *
 * - 给了 `index`:只跑那一个(显式点名);
 * - 没给:返回全部账号,含停用;没有令牌的由调用方 `checkinClaimOne` 跳过。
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
  return { targets: accounts, reason: null };
}
