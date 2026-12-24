/**
 * 调度优先级拖动的「让位」纯逻辑(不含 DOM / React,便于在 node 环境单测)。
 *
 * 2026-12-24 用户定案(v2):设置页「调度优先级」列表的拖动排序动画从
 * 「一条 2px 插入蓝线」改成「其它行滑开、空出插入位置」。v1(原生 HTML5 DnD
 * + 每段各自让位)被用户否了(错误空位、抽搐),v2 学习 dnd-kit / SortableJS:
 * 拖动开始时**一次性快照**所有顶层 li 的几何,之后**不再读 DOM**(没有反馈
 * 回路),位移全部纯计算;整条 `<ul>` 当**一个扁平流** —— 段分隔条 `.sched-sep`
 * 也让位,不再出现「目标段最后一行压到下一个段标题」的错误空位。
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
 * 指针 Y → **起始视口坐标系**(与拖动开始时快照的 `items[i].top` 同一坐标系)。
 *
 * ⚠️ 不能减 `ulRect.top`:快照 top 是「拖动开始那一刻的视口坐标」,不是相对
 * ul 的局部坐标;页面滚动 Δ = scrollYNow - scrollY0 后,项的当前视口 top 变成
 * `item.top - Δ`,指针相对项 = `clientY - (item.top - Δ)`,所以等价于把
 * `clientY + Δ` 与 `item.top` 比较。v2 初版减了 ulRect.top(≈250px)才把插入槽
 * 算到指针上方好几行。
 */
export function pointerYInStartViewport(clientY: number, scrollYNow: number, scrollY0: number): number {
  return clientY + (scrollYNow - scrollY0);
}

/** 扁平流里的一个顶层项(段分隔条或规则行),几何来自拖动开始时的静态快照。 */
export interface FlatItem {
  /** 实测高度(px;带 .rule-err 的行更高,绝不能写死)。 */
  height: number;
  /** 未变换的 top(px,视口坐标,拖动开始时测;拖动期间不再读 DOM)。 */
  top: number;
  /** 规则行属哪个段(段分隔条无此字段,用 sepTier)。 */
  tier?: string;
  /** 分隔条属哪个段。 */
  sepTier?: string;
  /** 规则行在该段的原始下标。 */
  rowIndex?: number;
}

/**
 * 扁平让位:整条 `<ul>` 当一个流,输出每个顶层项的 translateY。
 *
 * ⚠️ 坐标系必须统一到「**源洞合拢后**」:源行下方的项先上移 occupy(合拢),
 * 合拢后的位置 post = top - close;再用 post 与 slotTop 比较是否「在插入槽
 * 之下」→ 让开 +occupy。v2 初版拿原始 top 与 slotTop 比,会把「刚好在插入点
 * 前一行」的项多推一格(跨段时目标段首行 s0 会错 +occupy)。
 *
 * - 源行自身(|top - srcTop| ≤ 0.5)不写 transform(调用方也跳过)。
 * - 「插入点之后」两项都命中 → 净位移 0(列表整体平移,中间项上移一槽)。
 * - sep(段分隔条)也是顶层项,同样参与让位。
 *
 * slotTop = 目标段插入槽在「合拢后坐标」里的 top(由 slotTopOf 给出)。
 */
export function flatItemDeltas(
  items: readonly FlatItem[],
  srcTop: number,
  slotTop: number,
  occupy: number,
): Map<number, number> {
  const out = new Map<number, number>();
  items.forEach((it, i) => {
    if (Math.abs(it.top - srcTop) <= 0.5) return; // 源行自身:不参与让位
    const close = it.top > srcTop + 0.5 ? occupy : 0; // 源洞合拢
    const post = it.top - close; // 合拢后的 top
    const open = post >= slotTop - 0.5 ? occupy : 0; // 在插入槽之下 → 让开
    const delta = open - close;
    if (delta !== 0) out.set(i, delta);
  });
  return out;
}

/**
 * 目标段的插入槽 top(px),**合拢后坐标系**。
 *
 * rows = 目标段**不含源行**的原始行({top,height});insertAt 已换算成该数组
 * 的缝隙下标(同段拖动时调用方先去掉源行,与 moveItemTo 的 insertAt 语义对齐)。
 * - 插到段首(at=0):tierStartY(该段**原始**首行 top;空段 = sep.bottom+gap);
 *   目标段在源行下方时整段已上移 occupy → 减掉;同段且源行是首行时
 *   tierStartY == srcTop → 不减 → slotTop = srcTop ✓。
 * - 否则:插入点前一行合拢后的 bottom + gap。
 */
export function slotTopOf(
  rows: readonly { top: number; height: number }[],
  insertAt: number,
  tierStartY: number,
  gap: number,
  srcTop: number,
  occupy: number,
): number {
  const at = Math.max(0, Math.min(rows.length, insertAt));
  if (at === 0) return tierStartY - (tierStartY > srcTop + 0.5 ? occupy : 0);
  const prev = rows[at - 1]!;
  const prevPostBottom = prev.top + prev.height - (prev.top > srcTop + 0.5 ? occupy : 0);
  return prevPostBottom + gap;
}
