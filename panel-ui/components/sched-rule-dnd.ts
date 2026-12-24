/**
 * 调度优先级拖动的「让位预览」纯逻辑(不含 DOM / React,便于在 node 环境单测)。
 *
 * 2026-12-24 用户定案:设置页「调度优先级」列表的拖动排序动画从
 * 「一条 2px 插入蓝线」改成「其它行滑开、空出插入位置」——拖动源行
 * 保持半透明占位并滑到目标槽,被跨过的行按实测行高平移让位。
 *
 * 为什么不重排 DOM:HTML5 拖拽中原生 drag source 被 React 移动会导致
 * 拖拽中断,所以 DOM 顺序不动,全部位移用 transform 表达,松手后才真正
 * 改数据。预览顺序与 SettingsPanel.dragMoveRule 落定后的真实顺序
 * **逐段一致**,所以松手时「预览位置 == 真实落位」,没有视觉跳变。
 *
 * 与 logical-model-dnd.ts 的关系:那个文件服务逻辑模型档链(仍是蓝线,
 * 本次不动);本文件只服务调度优先级列表。唯独搬移语义复用它的
 * moveItemTo(缝隙下标口径必须两边一致,否则预览与落定会对不上)。
 */

import { moveItemTo } from "./logical-model-dnd.js";

/** 一行规则在它原本所在段里的位置(拖动期间数据不变,足以唯一定位 DOM 行)。 */
export interface RowRef {
  tier: string;
  index: number;
}

/** 预览中占槽的一行:带它原本的段/下标与实测几何。 */
export interface PlacedRow extends RowRef {
  /** 行高(px,实测;带 .rule-err 的行更高,绝不能写死)。 */
  height: number;
  /** 未变换的 top(px,视口坐标;测量时已减去当前 translateY)。 */
  origTop: number;
}

export interface PreviewDelta {
  row: RowRef;
  /** translateY 偏移(px):正数下移、负数上移。 */
  delta: number;
}

export interface SchedDragSrc {
  tier: string;
  index: number;
}

export interface SchedDropTarget {
  tier: string;
  /**
   * 缝隙下标(与 moveItemTo 同一语义:搬移前数组的 0..len)。
   * 跨段时它就是目标段(不含源行)的插入下标,落定时同样夹到 [0,len]。
   */
  insertAt: number;
}

/**
 * 预览顺序:每段的新排列(元素为 RowRef,按预览后的先后)。
 *
 * 语义与 SettingsPanel.dragMoveRule 落定后的真实结果**逐段一致**:
 * - 同段:moveItemTo(list, from, insertAt)(insertAt 是搬移前的缝隙下标);
 * - 跨段:源段去掉该行,目标段在夹到 [0,len] 的 insertAt 处插入。
 *
 * 源 index 越界 / 源段或目标段不存在 → 返回 null(调用方不画预览,保持原状)。
 */
export function previewOrderOf(
  groups: Record<string, readonly unknown[]>,
  src: SchedDragSrc,
  target: SchedDropTarget,
): Record<string, RowRef[]> | null {
  const srcList = groups[src.tier];
  if (srcList === undefined) return null;
  if (!Number.isInteger(src.index) || src.index < 0 || src.index >= srcList.length) return null;
  const out: Record<string, RowRef[]> = {};
  for (const key of Object.keys(groups)) {
    out[key] = groups[key]!.map((_, i) => ({ tier: key, index: i }));
  }
  if (src.tier === target.tier) {
    out[src.tier] = moveItemTo(
      groups[src.tier]!.map((_, i) => ({ tier: src.tier, index: i })),
      src.index,
      target.insertAt,
    );
    return out;
  }
  const tgtList = groups[target.tier];
  if (tgtList === undefined) return null;
  out[src.tier] = out[src.tier]!.filter((r) => r.index !== src.index);
  const at = Math.max(0, Math.min(out[target.tier]!.length, target.insertAt));
  out[target.tier] = [
    ...out[target.tier]!.slice(0, at),
    { tier: src.tier, index: src.index },
    ...out[target.tier]!.slice(at),
  ];
  return out;
}

/**
 * 预览位移:按每段的预览顺序累加槽位几何,输出每行的 translateY。
 *
 * 槽位 Y 从 startY[tier] 起按「占槽行高 + gap」累加 —— 行高必须实测
 * (带 .rule-err 的行更高),gap 与 .sched-rows 的 CSS gap 保持一致(8px)。
 * startY 由调用方给:该段有行 = 首行未变换 top;空段 = 分隔条 bottom + gap
 * (空段也能落规则:占位滑到分隔条下方,松手即落进该段)。
 *
 * 未变化的段 delta 全 0(调用方可据此不写 inline style)。
 */
export function slotDeltasOf(
  orders: Record<string, readonly RowRef[]>,
  placed: Record<string, readonly PlacedRow[]>,
  startY: Record<string, number>,
  gap: number,
): PreviewDelta[] {
  // 行表按**行自身身份**键(tier:index)而不是所在段的键:跨段拖动时源行的
  // 几何在源段的 placed 里、槽却在目标段的 order 里,两边不能各查各的。
  const byRow = new Map<string, PlacedRow>();
  for (const tier of Object.keys(placed)) {
    for (const p of placed[tier]!) byRow.set(`${p.tier}:${p.index}`, p);
  }
  // 槽位表同样按行自身身份键(跨段时源行的槽在目标段,按段键查会撞名)。
  const slotY = new Map<string, number>();
  for (const tier of Object.keys(orders)) {
    const order = orders[tier]!;
    if (order.length === 0) continue;
    const first = byRow.get(`${order[0]!.tier}:${order[0]!.index}`);
    let y = startY[tier] ?? (first !== undefined ? first.origTop : 0);
    for (const ref of order) {
      slotY.set(`${ref.tier}:${ref.index}`, y);
      y += byRow.get(`${ref.tier}:${ref.index}`)?.height ?? 0;
      y += gap;
    }
  }
  const deltas: PreviewDelta[] = [];
  for (const tier of Object.keys(placed)) {
    for (const p of placed[tier]!) {
      const target = slotY.get(`${p.tier}:${p.index}`) ?? p.origTop;
      deltas.push({ row: { tier: p.tier, index: p.index }, delta: target - p.origTop });
    }
  }
  return deltas;
}
