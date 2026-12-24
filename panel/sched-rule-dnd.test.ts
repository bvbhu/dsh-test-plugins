/**
 * 调度优先级「扁平让位」的纯逻辑契约(v2 修复版)—— 几何全部来自拖动开始时
 * 的静态快照,拖动期间不读 DOM;整条 ul 当一个流,sep 也让位;坐标系统一到
 * 「源洞合拢后」。下面 9 例为 task-78 手工验证过的数值样例。
 */
import { describe, expect, it } from "vitest";
import { moveItemTo } from "../panel-ui/components/logical-model-dnd.js";
import {
  flatItemDeltas,
  pointerYInStartViewport,
  previewOrderOf,
  slotTopOf,
  type FlatItem,
  type SchedDragSrc,
} from "../panel-ui/components/sched-rule-dnd.js";

const GAP = 8;

/** 顶层项下标 → 期望 delta;只放非零项(map 里也只有非零项)。 */
function deltaRecord(m: Map<number, number>): Record<number, number> {
  const out: Record<number, number> = {};
  for (const [i, d] of m) out[i] = d;
  return out;
}

/**
 * 复刻 SettingsPanel.writeFlatDeltas 的调用序列(纯几何部分):
 * tierRows(含源行) → tierStartY 取原始首行 top → 按行身份去掉源行 → slotTopOf
 * → flatItemDeltas。保持与页面实现同一口径,单测才算真回归。
 */
function pageDeltas(
  items: readonly FlatItem[],
  src: { tier: string; index: number },
  target: { tier: string; insertAt: number },
  sepOf: Record<string, number>,
): Map<number, number> {
  const srcFlat = items.findIndex((it) => it.tier === src.tier && it.rowIndex === src.index);
  const srcTop = items[srcFlat]!.top;
  const occupy = items[srcFlat]!.height + GAP;
  const tierRows = items.filter((it) => it.tier === target.tier);
  const rowsExSrc =
    target.tier === src.tier
      ? tierRows.filter((it) => !(it.tier === src.tier && it.rowIndex === src.index))
      : tierRows;
  const sepIdx = sepOf[target.tier];
  const sep = sepIdx !== undefined ? items[sepIdx] : undefined;
  const tierStartY = tierRows[0]?.top ?? (sep !== undefined ? sep.top + sep.height + GAP : 0);
  const insertAtAdj = target.tier === src.tier && target.insertAt > src.index ? target.insertAt - 1 : target.insertAt;
  const slotTop = slotTopOf(rowsExSrc, insertAtAdj, tierStartY, GAP, srcTop, occupy);
  return flatItemDeltas(items, srcTop, slotTop, occupy);
}

/** 自由段(前面有 sep)四行各 40 高,行 top 0/48/96/144。 */
function fourRows(heights: number[] = [40, 40, 40, 40]): FlatItem[] {
  const out: FlatItem[] = [];
  let y = 0;
  heights.forEach((h, i) => {
    out.push({ top: y, height: h, tier: "free", rowIndex: i });
    y += h + GAP;
  });
  return out;
}

describe("flatItemDeltas + slotTopOf:task-78 的 9 个数值样例", () => {
  it("1. 同段首行下移一格:r1 -48(→0),r2/r3 0 —— 不是全 0(bug① 回归)", () => {
    const rows = fourRows();
    const d = pageDeltas(rows, { tier: "free", index: 0 }, { tier: "free", insertAt: 2 }, {});
    expect(deltaRecord(d)).toEqual({ 1: -48 });
    // 源槽 48..88:r1 滑到 0 占住原首行位置。
    expect(rows[1]!.top + (d.get(1) ?? 0)).toBe(0);
  });

  it("2. 同段首行拖到段末(insertAt=4):r1/r2/r3 全 -48", () => {
    const d = pageDeltas(fourRows(), { tier: "free", index: 0 }, { tier: "free", insertAt: 4 }, {});
    expect(deltaRecord(d)).toEqual({ 1: -48, 2: -48, 3: -48 });
  });

  it("3. 同段下移跨变高行(源行 h60):r1 -68(→0),r2/r3 0", () => {
    const rows = fourRows([60, 40, 40, 40]);
    expect(rows.map((r) => r.top)).toEqual([0, 68, 116, 164]);
    const d = pageDeltas(rows, { tier: "free", index: 0 }, { tier: "free", insertAt: 2 }, {});
    expect(deltaRecord(d)).toEqual({ 1: -68 });
    expect(rows[1]!.top + (d.get(1) ?? 0)).toBe(0); // r1 → 0 占住原首行位置
  });

  it("4. 同段最后一行上移(insertAt=1):r0 0,r1/r2 +48", () => {
    const d = pageDeltas(fourRows(), { tier: "free", index: 3 }, { tier: "free", insertAt: 1 }, {});
    expect(deltaRecord(d)).toEqual({ 1: 48, 2: 48 });
  });

  it("5. 跨段下移(含 sep):s0 不应 +occupy(bug③ 回归)", () => {
    // tier1 r0(0,h40) r1(48,h40);sep2(96,h30);tier2 s0(134,h40) s1(182,h40)
    const items: FlatItem[] = [
      { top: 0, height: 40, tier: "free", rowIndex: 0 }, // 0 r0(源)
      { top: 48, height: 40, tier: "free", rowIndex: 1 }, // 1 r1
      { top: 96, height: 30, sepTier: "expiry" }, // 2 sep2
      { top: 134, height: 40, tier: "expiry", rowIndex: 0 }, // 3 s0
      { top: 182, height: 40, tier: "expiry", rowIndex: 1 }, // 4 s1
    ];
    const d = pageDeltas(items, { tier: "free", index: 0 }, { tier: "expiry", insertAt: 1 }, { expiry: 2 });
    expect(deltaRecord(d)).toEqual({ 1: -48, 2: -48, 3: -48 });
    // 合拢后:s0 134-48=86 < slotTop 134 → 不加 occupy;s1 182 保持。
    // 槽在 s0 合拢后的 bottom(86+40=126)+gap=134。
    expect(134 - 48).toBe(86);
    expect(d.get(3)).toBe(-48);
    expect(d.get(4)).toBeUndefined();
  });

  it("6. 跨段到空段:sep2 -48(新 bottom 78,+8=86=slot),后续净 0", () => {
    // tier1 r0(0,h40) r1(48,h40);sep2(96,h30);tier2 无行 → tierStartY=134;slot=134-48=86
    const items: FlatItem[] = [
      { top: 0, height: 40, tier: "free", rowIndex: 0 }, // 0 r0(源)
      { top: 48, height: 40, tier: "free", rowIndex: 1 }, // 1 r1
      { top: 96, height: 30, sepTier: "expiry" }, // 2 sep2
    ];
    const d = pageDeltas(items, { tier: "free", index: 0 }, { tier: "expiry", insertAt: 0 }, { expiry: 2 });
    expect(deltaRecord(d)).toEqual({ 1: -48, 2: -48 });
    expect(96 - 48 + 30 + GAP).toBe(86); // sep 新 bottom + gap = slotTop
  });

  it("7. 跨段上移(源是 target 段最后一项):a0 0、源跳过、后续净 0", () => {
    // a0(0,h40),a1(48,h40),sep2(96,h30),b0(134,h40)【源】,b1(182,h40)
    const items: FlatItem[] = [
      { top: 0, height: 40, tier: "free", rowIndex: 0 }, // 0 a0
      { top: 48, height: 40, tier: "free", rowIndex: 1 }, // 1 a1
      { top: 96, height: 30, sepTier: "expiry" }, // 2 sep2
      { top: 134, height: 40, tier: "expiry", rowIndex: 0 }, // 3 b0(源)
      { top: 182, height: 40, tier: "expiry", rowIndex: 1 }, // 4 b1
    ];
    const d = pageDeltas(items, { tier: "expiry", index: 0 }, { tier: "free", insertAt: 1 }, { expiry: 2 });
    // 目标段首行 a0 不在源下方 → postBottom=40 → slotTop=48;a0 0;a1 让开 +48;其后 close -48 + open +48 = 0。
    // sep2 的 top 96 不在源下方 → close 0,post 96 ≥ slot 48 → 也让开 +48(它夹在插入槽与源之间)。
    expect(deltaRecord(d)).toEqual({ 1: 48, 2: 48 });
    expect(d.get(3)).toBeUndefined(); // 源行跳过
    expect(d.get(4)).toBeUndefined(); // b1 净 0
  });

  it("8. 落回原位(同段 insertAt=srcIndex / srcIndex+1):Map 为空(全 0 不写)", () => {
    const rows = fourRows();
    expect(pageDeltas(rows, { tier: "free", index: 0 }, { tier: "free", insertAt: 0 }, {}).size).toBe(0);
    expect(pageDeltas(rows, { tier: "free", index: 0 }, { tier: "free", insertAt: 1 }, {}).size).toBe(0);
    expect(pageDeltas(rows, { tier: "free", index: 2 }, { tier: "free", insertAt: 2 }, {}).size).toBe(0);
  });

  it("9. sep 与行同为顶层项;变行高 occupy=srcHeight+gap", () => {
    // 变高源行(h60, occupy 68):跨段上移,sep 也参与让位。
    const items: FlatItem[] = [
      { top: 0, height: 30, sepTier: "free" }, // 0 sep1
      { top: 38, height: 40, tier: "free", rowIndex: 0 }, // 1 a0
      { top: 86, height: 30, sepTier: "expiry" }, // 2 sep2
      { top: 124, height: 60, tier: "expiry", rowIndex: 0 }, // 3 b0(源,h60)
      { top: 192, height: 40, tier: "expiry", rowIndex: 1 }, // 4 b1
    ];
    const d = pageDeltas(items, { tier: "expiry", index: 0 }, { tier: "free", insertAt: 1 }, { expiry: 2 });
    // 插到 a0 之后:slotTop=86;a0 不动(在槽上方);sep2 让开 +68;b1 净 0。
    expect(deltaRecord(d)).toEqual({ 2: 68 });
  });
});

describe("slotTopOf:合拢后坐标(单测直接调)", () => {
  const rows = [
    { top: 100, height: 40 },
    { top: 148, height: 40 },
    { top: 196, height: 60 },
  ];

  it("源行在目标段上方时:段首 / 中间 / 末位都减 occupy", () => {
    expect(slotTopOf(rows, 0, 100, 8, 0, 48)).toBe(52); // 目标段已上移 48 → 100-48
    expect(slotTopOf(rows, 1, 100, 8, 0, 48)).toBe(100); // 前一行 100 合拢到 52,bottom 92,+8
    expect(slotTopOf(rows, 2, 100, 8, 0, 48)).toBe(148); // 前一行 148 合拢到 100,bottom 140,+8
    expect(slotTopOf(rows, 3, 100, 8, 0, 48)).toBe(196 - 48 + 60 + 8);
  });

  it("源行在目标段下方时:原始坐标(不减 occupy)", () => {
    expect(slotTopOf(rows, 0, 100, 8, 500, 48)).toBe(100);
    expect(slotTopOf(rows, 1, 100, 8, 500, 48)).toBe(148);
    expect(slotTopOf(rows, 2, 100, 8, 500, 48)).toBe(196);
  });

  it("越界夹到 [0,len];空段 → tierStartY - (下方 ? occupy : 0)", () => {
    expect(slotTopOf(rows, 99, 100, 8, 0, 48)).toBe(196 - 48 + 60 + 8);
    expect(slotTopOf(rows, -5, 100, 8, 0, 48)).toBe(52);
    expect(slotTopOf([], 0, 300, 8, 0, 48)).toBe(252);
    expect(slotTopOf([], 0, 300, 8, 500, 48)).toBe(300);
  });
});

describe("pointerYInStartViewport:指针 Y → 起始视口坐标系(与快照 items.top 同系)", () => {
  it("不滚动时等于 clientY", () => {
    expect(pointerYInStartViewport(300, 0, 0)).toBe(300);
    expect(pointerYInStartViewport(300, 120, 120)).toBe(300);
  });

  it("向下滚动 100px 时等于 clientY + 100(项相对指针上移)", () => {
    expect(pointerYInStartViewport(300, 100, 0)).toBe(400);
    // 反向滚动:内容下移,同一 clientY 对应起始视口里更小的 Y。
    expect(pointerYInStartViewport(300, 0, 100)).toBe(200);
  });
});

describe("previewOrderOf:预览顺序与落定后真实顺序一致(保留)", () => {
  const GROUPS: Record<string, readonly unknown[]> = {
    free: ["a", "b", "c"],
    expiry: ["d", "e", "f"],
    degrade: ["g", "h", "i"],
  };
  const SRC: SchedDragSrc = { tier: "free", index: 1 };

  it("同段/跨段顺序与 moveItemTo / splice 一致", () => {
    const same = previewOrderOf(GROUPS, SRC, { tier: "free", insertAt: 0 })!;
    expect(same.free.map((r) => GROUPS.free![r.index])).toEqual(moveItemTo(["a", "b", "c"], 1, 0));
    const cross = previewOrderOf(GROUPS, SRC, { tier: "expiry", insertAt: 1 })!;
    // 跨段时 src ref 的 tier 是源段,必须按 ref 自身段取项。
    const itemsOf = (orders: Record<string, readonly { tier: string; index: number }[]>) =>
      Object.fromEntries(
        Object.entries(orders).map(([tier, refs]) => [tier, refs.map((r) => GROUPS[r.tier]![r.index])]),
      );
    const real = [...GROUPS.expiry];
    real.splice(1, 0, GROUPS.free![SRC.index]);
    expect(itemsOf(cross)).toEqual({ free: ["a", "c"], expiry: real, degrade: ["g", "h", "i"] });
  });

  it("源 index 越界 → null", () => {
    expect(previewOrderOf(GROUPS, { tier: "free", index: 9 }, { tier: "free", insertAt: 0 })).toBeNull();
  });
});

/**
 * 逻辑模型档链(LogicalModelEditor)单列场景:gap=6、行高 28(可传变高),
 * 末尾还有一个「＋ 添加档位」按钮参与快照。复刻组件 writeFlatDeltas 序列
 * (含 insertAtAdj)。返回扁平下标 → 非零 delta;行下标 0..n-1,按钮在 n。
 */
function nodeColumnDeltas(
  srcIndex: number,
  insertAt: number,
  heights: number[] = [28, 28, 28],
  withButton = true,
): Map<number, number> {
  const gap = 6;
  const items: FlatItem[] = [];
  let y = 0;
  heights.forEach((h, i) => {
    items.push({ top: y, height: h, rowIndex: i });
    y += h + gap;
  });
  const buttonFlat = withButton ? items.length : -1;
  if (withButton) items.push({ top: y, height: 28 }); // addModelButton
  const srcFlat = srcIndex; // 行从下标 0 开始(无 sep)
  const srcTop = items[srcFlat]!.top;
  const occupy = items[srcFlat]!.height + gap;
  const rowItems = items.filter((it) => it.rowIndex !== undefined);
  const rowsExSrc = rowItems.filter((it) => it.rowIndex !== srcIndex);
  const tierStartY = rowItems[0]?.top ?? 0;
  const insertAtAdj = insertAt > srcIndex ? insertAt - 1 : insertAt;
  const slotTop = slotTopOf(rowsExSrc, insertAtAdj, tierStartY, gap, srcTop, occupy);
  const deltas = flatItemDeltas(items, srcTop, slotTop, occupy);
  // 组件跳过 srcFlat;按钮在流末,公式下净位移为 0(由最后一行让位贴合)。
  deltas.delete(srcFlat);
  void buttonFlat;
  return deltas;
}

describe("逻辑模型档链:单列扁平让位(含末尾添加按钮)", () => {
  it("首行下移一格:r1 -34(→0),r2/按钮 0", () => {
    expect(deltaRecord(nodeColumnDeltas(0, 2))).toEqual({ 1: -34 });
  });

  it("末行上移:r1 +34(下移补源槽),r0/按钮 0", () => {
    expect(deltaRecord(nodeColumnDeltas(2, 1))).toEqual({ 1: 34 });
  });

  it("首行拖到段末:r1/r2 各 -34,按钮净 0(贴在新末行之后)", () => {
    expect(deltaRecord(nodeColumnDeltas(0, 3))).toEqual({ 1: -34, 2: -34 });
  });

  it("中间行拖到末位:只有 r2 -34(合拢上移),按钮不动", () => {
    expect(deltaRecord(nodeColumnDeltas(1, 3))).toEqual({ 2: -34 });
  });

  it("落回原位(insertAt=srcIndex 或 srcIndex+1):Map 为空", () => {
    expect(nodeColumnDeltas(0, 0).size).toBe(0);
    expect(nodeColumnDeltas(0, 1).size).toBe(0);
    expect(nodeColumnDeltas(2, 2).size).toBe(0);
  });

  it("变行高(中间行 h44):首行下移时 r1 仍 -34 上移到 0,后续净 0", () => {
    // r0=0,h28;r1=34,h44(错误/冷却行更高);r2=84,h28
    const d = nodeColumnDeltas(0, 2, [28, 44, 28]);
    expect(deltaRecord(d)).toEqual({ 1: -34 });
  });

  it("无按钮时同样成立(空 catalog 不渲染添加按钮的边界由调用方决定)", () => {
    expect(deltaRecord(nodeColumnDeltas(0, 2, [28, 28, 28], false))).toEqual({ 1: -34 });
  });
});
