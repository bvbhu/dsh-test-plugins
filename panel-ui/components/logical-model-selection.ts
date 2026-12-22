/**
 * 逻辑模型档链「供应商 → 模型」两个下拉联动（2026-12-22 修）。
 *
 * 背景（用户报的「选择器通病」）：在档链里切换左侧供应商后，右侧模型下拉
 * 仍然保留上一个供应商的模型 —— 而且那个已不存在的模型会被 `modelsOf`
 * 的「已选模型始终在列」兜底逻辑重新塞回选项里，看起来像「没刷新」。
 *
 * 修法：换供应商时必须把旧 provider 的模型清掉（或换成新 provider 的可选模型）。
 * 这里把联动规则抽成纯函数，便于单测；组件只负责调用。
 */

/** 目录里某供应商下的可选模型（去重、保持目录顺序）。 */
export function modelsForProvider(
  provider: string,
  catalog: ReadonlyArray<{ provider: string; model: string }>,
): string[] {
  const out: string[] = [];
  for (const c of catalog) {
    if (c.provider !== provider) continue;
    if (!out.includes(c.model)) out.push(c.model);
  }
  return out;
}

/**
 * 某一行当前应该显示的可选模型清单。
 *
 * ⚠️ `cur` 只在**仍属于该供应商目录**时才保留在列表里（防止受控 select 的
 * value 不在 options 里而显示空白）；换过供应商后 `cur` 已不属于当前 provider，
 * 绝不能靠「已选模型始终在列」被重新加回来 —— 那正是本次 bug 的形态。
 */
export function modelListForRow(
  provider: string,
  cur: string,
  catalog: ReadonlyArray<{ provider: string; model: string }>,
): string[] {
  const list = modelsForProvider(provider, catalog);
  if (cur && !list.includes(cur)) {
    // 历史脏数据（比如旧版本存下的错位 provider/model）仍允许显示，
    // 但换供应商后的调用方应先把 model 清空，不会走到这里。
    return [cur, ...list];
  }
  return list;
}

/**
 * 切换供应商后该行的新 model。
 *
 * - 新供应商下**只有一个**模型 → 直接选上（省一次点击）；
 * - 否则 → **清空**，等用户从新列表里选。
 */
export function nextModelOnProviderChange(
  provider: string,
  catalog: ReadonlyArray<{ provider: string; model: string }>,
): string {
  const same = modelsForProvider(provider, catalog);
  return same.length === 1 ? same[0]! : "";
}

/**
 * 兜底守卫：若某行的 model 不在当前 provider 的目录里，返回该行的修正版本。
 *
 * 用于首次渲染历史脏数据（provider 已改、model 还是旧的）时，至少不要把
 * 别的 provider 的模型展示成可选项。provider 为空（未选）时不动 model。
 */
export function normalizeMemberSelection(
  member: { provider: string; model: string },
  catalog: ReadonlyArray<{ provider: string; model: string }>,
): { provider: string; model: string } {
  if (member.provider === "") return member;
  const list = modelsForProvider(member.provider, catalog);
  if (list.length === 0) return member;
  if (list.includes(member.model)) return member;
  return { provider: member.provider, model: nextModelOnProviderChange(member.provider, catalog) };
}
