/**
 * Trae 签到概览的**逐账号聚合纯函数**(2026-12-16)。
 *
 * 为什么单独成模块:`panel/panel.ts` 的 trae 分支要按账号查 status、汇总出
 * 「已签 N / 共 M / 今日积分 / 单账号值」四个字段,而这几个字段决定顶部 chip
 * 显示成 `已签` 还是 `2/2 已签 · 今日 100×2`。过去测试只在
 * `checkin-overview-scope.test.ts` 里复刻一份同款聚合,生产代码改了测试却还在
 * 测副本 —— 这次把真实现挪出来,测试直接调它,避免口径再次漂移。
 *
 * 口径与 minimax / codearts / 插件渠道一致:
 * - `checkedIn` 只数 `checked_in === true` 的账号(设备短路判「已签」的号不算);
 * - `pending` 只数明确 `checked_in === false` 的账号;查不出(error/null)的跳过;
 * - `dailyCredit` 只累加**真签上**账号的当日额度(未签账号也有额度,不能加);
 * - 各已签账号额度全部相同才给 `perAccountCredit`,前端显示 `今日 100×2`。
 *
 * 纯函数、零 I/O:上游查询由调用方做,这里只接收读数。
 */

/** 单账号的签到读数(由 `checkinStatus("trae", index)` 投影而来)。 */
export interface TraeCheckinReading {
  /** 该账号今日是否签上;null = 查不出(不计入分子/分母)。 */
  checkedIn: boolean | null;
  /** 该账号当日额度;只有真签上时才传值,其余传 null。 */
  points: number | null;
}

export interface TraeCheckinAggregate {
  checkedIn: number;
  pending: number;
  /** 已签账号的今日额度合计;没有任何正数额度时为 null(读不到就别显示 0)。 */
  dailyCredit: number | null;
  /** 已签账号额度全部相同(且多于一个)时的单账号值,否则 null。 */
  perAccountCredit: number | null;
}

export function aggregateTraeCheckin(
  readings: readonly TraeCheckinReading[],
): TraeCheckinAggregate {
  let checkedIn = 0;
  let pending = 0;
  let dailyCredit = 0;
  const credited: number[] = [];
  for (const r of readings) {
    if (r.checkedIn === true) {
      checkedIn += 1;
      if (r.points !== null && r.points > 0) {
        dailyCredit += r.points;
        credited.push(r.points);
      }
    } else if (r.checkedIn === false) {
      pending += 1;
    }
  }
  return {
    checkedIn,
    pending,
    dailyCredit: dailyCredit > 0 ? dailyCredit : null,
    perAccountCredit:
      credited.length > 1 && new Set(credited).size === 1 ? credited[0]! : null,
  };
}
