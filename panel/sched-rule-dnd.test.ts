/**
 * 调度优先级「扁平让位」的纯逻辑契约(v2)—— 几何全部来自拖动开始时的静态
 * 快照,拖动期间不读 DOM;整条 ul 当一个流,sep 也让位。
 */
import { describe, expect, it } from "vitest";
import { moveItemTo } from "../panel-ui/components/logical-model-dnd.js";
import {
  flatItemDeltas,
  previewOrderOf,
  slotTopOf,
  type FlatItem,
  type SchedDropTarget,
  type SchedDragSrc,
} from "../panel-ui/components/sched-rule-dnd.js";

/** 三段各两条行 + 三个分隔条,行高 40、gap 8(与 CSS .sched-rows 一致)。 */
const FLAT: FlatItem[] = [
  { top: 0, height: 30 }, // 0 sep P1
  { top: 38, height: 40 }, // 1 P1 r0
  { top: 86, height: 40 }, // 2 P1 r1
  { top: 134, height: 30 }, // 3 sep P2
  { top: 172, height: 40 }, // 4 P2 r0(源行)
  { top: 220, height: 40 }, // 5 P2 r1
  { top: 268, height: 30 }, // 6 sep P4
  { top: 306, height: 40 }, // 7 P4 r0
  { top: 354, height: 60 }, // 8 P4 r1(带 .rule-err,更高)
];
const SRC_TOP = 172; // P2 r0
const OCCUPY = 48; // 40 + 8

function deltasOf(srcTop: number, slotTop: number): Record<number, number> {
  const m = flatItemDeltas(FLAT, srcTop, slotTop, OCCUPY);
  // map 只装非零位移;断言「净位移 0」= 缺项,补零再比。
  const out: Record<number, number> = {};
  FLAT.forEach((_, i) => (out[i] = 0));
  for (const [i, d] of m) out[i] = d;
  return out;
}

describe("flatItemDeltas:扁平流让位(sep 也让位)", () => {
  it("跨段上移(P2r0 → P1 头部):中间项下移让开,插入点之后净位移 0", () => {
    // slotTop = P1 段首 = 38
    const d = deltasOf(SRC_TOP, 38);
    expect(d[1]).toBe(48); // P1 r0 下移
    expect(d[2]).toBe(48); // P1 r1 下移
    expect(d[3]).toBe(48); // sep P2 下移(sep 也参与让位)
    expect(d[4]).toBe(48); // 源行自身命中「让开」——调用方跳过不写(透明占位)
    expect(d[5]).toBe(0); // P2 r1:合拢 -48 + 让开 +48 = 0
    expect(d[6]).toBe(0); // sep P4:净位移 0
    expect(d[7]).toBe(0);
    expect(d[8]).toBe(0);
    expect(d[0]).toBe(0); // sep P1 不动
  });

  it("跨段下移(P2r0 → P4 末尾):源洞合拢,插入点在最末无「让开」项", () => {
    // slotTop = P4 最后一行 bottom + gap = 354+60+8 = 422
    const d = deltasOf(SRC_TOP, 422);
    expect(d[5]).toBe(-48); // P2 r1 上移合拢
    expect(d[6]).toBe(-48); // sep P4 上移合拢
    expect(d[7]).toBe(-48); // P4 r0 上移合拢
    expect(d[8]).toBe(-48); // P4 r1 上移合拢(插入点在它之后)
    expect(d[3]).toBe(0); // sep P2:插入点之前,不动
  });

  it("同段下移跨多行(P2r0 → P2r1 之后):被跨过的行上移,之后净位移 0", () => {
    // slotTop = P2r1 bottom + gap = 220+40+8 = 268
    const d = deltasOf(SRC_TOP, 268);
    expect(d[5]).toBe(-48); // P2 r1 上移合拢
    expect(d[6]).toBe(0); // sep P4:合拢 -48 + 让开 +48 = 0
    expect(d[7]).toBe(0);
    expect(d[8]).toBe(0);
    expect(d[1]).toBe(0);
    expect(d[2]).toBe(0);
  });

  it("同段上移跨多行(P4r1 → P4 头部):中间项下移让开", () => {
    const d = deltasOf(354, 306);
    expect(d[7]).toBe(48); // P4 r0 下移
    expect(d[8]).toBe(48); // 源行自身(调用方跳过)
    expect(d[6]).toBe(0); // sep P4 之前不动
    expect(d[5]).toBe(0);
  });

  it("落回原位:map 为空(全 0 不写)", () => {
    // 同段去掉源行后 rows=[P2r1],insertAt=0 → tierStartY=220
    expect(flatItemDeltas(FLAT, SRC_TOP, 220, OCCUPY).size).toBe(0);
  });

  it("变行高:occupy 按源行实测高度算(60 高的错误行)", () => {
    const d = flatItemDeltas(FLAT, 354, 306, 68); // occupy = 60 + 8
    expect(d.get(7)).toBe(68);
  });

  it("同段下移一行(P1r0 → P1r1 之后):被跨过的行上移,sep 净位移 0", () => {
    const d = deltasOf(38, 134); // slotTop = 86+40+8
    expect(d[2]).toBe(-48); // P1 r1 上移
    expect(d[3]).toBe(0); // sep P2:合拢 + 让开 = 0
    expect(d[4]).toBe(0); // 源行:两项都命中 = 0
    expect(d[5]).toBe(0);
  });
});

describe("slotTopOf:插入槽几何", () => {
  const rows = [
    { top: 100, height: 40 },
    { top: 148, height: 40 },
    { top: 196, height: 60 },
  ];

  it("段首 → tierStartY", () => {
    expect(slotTopOf(rows, 0, 100, 8)).toBe(100);
  });

  it("中间缝隙 = 前一行 bottom + gap", () => {
    expect(slotTopOf(rows, 1, 100, 8)).toBe(148);
    expect(slotTopOf(rows, 2, 100, 8)).toBe(196);
  });

  it("末位 = 最后一行 bottom + gap;越界夹到 [0,len]", () => {
    expect(slotTopOf(rows, 3, 100, 8)).toBe(264);
    expect(slotTopOf(rows, 99, 100, 8)).toBe(264);
    expect(slotTopOf(rows, -5, 100, 8)).toBe(100);
  });

  it("空段:rows 为空 → tierStartY(调用方给 sep.bottom + gap)", () => {
    expect(slotTopOf([], 0, 300, 8)).toBe(300);
  });
});

describe("previewOrderOf:预览顺序与落定后真实顺序一致(v1 保留的断言)", () => {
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
    // 跨段时 src ref 的 tier 是**源段**,必须按 ref 自身段取项。
    const itemsOf = (orders: Record<string, readonly { tier: string; index: number }[]>) =>
      Object.fromEntries(
        Object.entries(orders).map(([tier, refs]) => [
          tier,
          refs.map((r) => GROUPS[r.tier]![r.index]),
        ]),
      );
    const real = [...GROUPS.expiry];
    real.splice(1, 0, GROUPS.free![SRC.index]);
    expect(itemsOf(cross)).toEqual({
      free: ["a", "c"],
      expiry: real,
      degrade: ["g", "h", "i"],
    });
  });

  it("源 index 越界 → null", () => {
    expect(previewOrderOf(GROUPS, { tier: "free", index: 9 }, { tier: "free", insertAt: 0 })).toBeNull();
  });
});
