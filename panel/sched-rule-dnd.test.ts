/**
 * 调度优先级「让位预览」的纯逻辑契约 —— 预览顺序必须与 dragMoveRule 落定后的
 * 真实顺序一致,位移按实测行高算,否则松手会跳变。
 */
import { describe, expect, it } from "vitest";
import { moveItemTo } from "../panel-ui/components/logical-model-dnd.js";
import {
  previewOrderOf,
  slotDeltasOf,
  type PlacedRow,
  type SchedDropTarget,
  type SchedDragSrc,
} from "../panel-ui/components/sched-rule-dnd.js";

/** 三段各三条规则(均匀高 40,gap 8);源行 = free:1。 */
const GROUPS: Record<string, readonly unknown[]> = {
  free: ["a", "b", "c"],
  expiry: ["d", "e", "f"],
  degrade: ["g", "h", "i"],
};
const SRC: SchedDragSrc = { tier: "free", index: 1 };

/** 按 GROUPS 顺序生成占槽行:段内 40 高 + 8 gap 累加,段与段之间也连续累加。 */
function placedOf(): Record<string, PlacedRow[]> {
  const out: Record<string, PlacedRow[]> = {};
  let top = 0;
  for (const tier of Object.keys(GROUPS)) {
    out[tier] = GROUPS[tier]!.map((_, i) => {
      const row = { tier, index: i, height: 40, origTop: top };
      top += 40 + 8;
      return row;
    });
  }
  return out;
}

/** 段起始 Y = 该段首行的 origTop(未变换)。 */
function startYOf(placed: Record<string, PlacedRow[]>): Record<string, number> {
  const out: Record<string, number> = {};
  for (const tier of Object.keys(GROUPS)) out[tier] = placed[tier]![0]!.origTop;
  return out;
}

function deltaMap(deltas: { row: { tier: string; index: number }; delta: number }[]): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of deltas) out[`${d.row.tier}:${d.row.index}`] = d.delta;
  return out;
}

/** 按 ref **自身所在段**取规则项(跨段时 src ref 的 tier 是源段,不能按目标段映射)。 */
function itemsOf(
  orders: Record<string, readonly { tier: string; index: number }[]>,
  groups: Record<string, readonly unknown[]>,
): Record<string, unknown[]> {
  const out: Record<string, unknown[]> = {};
  for (const tier of Object.keys(orders)) {
    out[tier] = orders[tier]!.map((r) => groups[r.tier]![r.index]);
  }
  return out;
}

/** free 段槽位:a=0,b=48,c=96;expiry 段:d=168,e=216,f=264;degrade:g=312,h=360,i=408。 */
const UNIFORM = {
  "free:0": 0,
  "free:1": 0,
  "free:2": 0,
  "expiry:0": 0,
  "expiry:1": 0,
  "expiry:2": 0,
  "degrade:0": 0,
  "degrade:1": 0,
  "degrade:2": 0,
};

describe("previewOrderOf:预览顺序与落定后真实顺序一致", () => {
  it("同段缝隙=自身(insertAt=from):顺序不变,delta 全 0", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 1 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(["a", "b", "c"]);
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(moveItemTo(["a", "b", "c"], 1, 1));
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    expect(deltas.every((d) => d.delta === 0)).toBe(true);
  });

  it("同段上移(跨多行):b 插到 a 前,c 仍跟在 b 后", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 0 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(["b", "a", "c"]);
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(moveItemTo(["a", "b", "c"], 1, 0));
  });

  it("同段下移(跨多行):b 插到 c 之后(缝隙 3),a 不动、c 上移让位", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 3 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(["a", "c", "b"]);
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(moveItemTo(["a", "b", "c"], 1, 3));
  });

  it("同段末位缝隙:与原位等价,delta 全 0", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 2 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    expect(orders.free.map((r) => GROUPS.free![r.index])).toEqual(["a", "b", "c"]);
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    expect(deltas.every((d) => d.delta === 0)).toBe(true);
  });

  it("跨段到非空段:free 去掉 b 合拢,expiry 在缝隙 1 插入", () => {
    const tgt: SchedDropTarget = { tier: "expiry", insertAt: 1 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    // 与 dragMoveRule 跨段分支逐段一致:目标段 splice(insertAt,0,rule)。
    const real = [...GROUPS.expiry];
    real.splice(1, 0, GROUPS.free![SRC.index]);
    expect(itemsOf(orders, GROUPS)).toEqual({
      free: ["a", "c"],
      expiry: real,
      degrade: ["g", "h", "i"],
    });
  });

  it("跨段到空段:规则落进只有分隔条的段,占位滑到分隔条下方", () => {
    const empty: Record<string, readonly unknown[]> = {
      free: ["a", "b", "c"],
      expiry: [],
      degrade: ["g", "h", "i"],
    };
    const tgt: SchedDropTarget = { tier: "expiry", insertAt: 0 };
    const orders = previewOrderOf(empty, SRC, tgt)!;
    expect(orders.expiry).toEqual([{ tier: "free", index: 1 }]);
    expect(orders.free).toEqual([
      { tier: "free", index: 0 },
      { tier: "free", index: 2 },
    ]);
    // 空段起始 Y 由调用方给(分隔条 bottom + gap),这里直接给 100。
    const placed: Record<string, PlacedRow[]> = {
      free: empty.free.map((_, i) => ({
        tier: "free",
        index: i,
        height: 40,
        origTop: i * 48,
      })),
      expiry: [],
      degrade: empty.degrade.map((_, i) => ({
        tier: "degrade",
        index: i,
        height: 40,
        origTop: 200 + i * 48,
      })),
    };
    const deltas = slotDeltasOf(orders, placed, { free: 0, expiry: 100, degrade: 200 }, 8);
    // b 从 free 槽 48 滑到空段槽 100;c 上移合拢(-48);其余不动。
    expect(deltaMap(deltas)).toEqual({
      "free:0": 0,
      "free:1": 52,
      "free:2": -48,
      "degrade:0": 0,
      "degrade:1": 0,
      "degrade:2": 0,
    });
  });

  it("insertAt 越界(负/超长)夹到 [0,len],与落定一致", () => {
    for (const insertAt of [-3, 99]) {
      const tgt: SchedDropTarget = { tier: "expiry", insertAt };
      const orders = previewOrderOf(GROUPS, SRC, tgt)!;
      // 与 dragMoveRule 同口径夹到 [0,len]:负 → 头部,超长 → 末尾。
      const real = [...GROUPS.expiry];
      const at = Math.max(0, Math.min(real.length, insertAt));
      real.splice(at, 0, GROUPS.free![SRC.index]);
      expect(itemsOf(orders, GROUPS)).toEqual({
        free: ["a", "c"],
        expiry: real,
        degrade: ["g", "h", "i"],
      });
    }
  });

  it("源 index 越界 / 段不存在 → null(不画预览)", () => {
    expect(previewOrderOf(GROUPS, { tier: "free", index: 9 }, { tier: "free", insertAt: 0 })).toBeNull();
    expect(previewOrderOf(GROUPS, { tier: "nope", index: 0 }, { tier: "free", insertAt: 0 })).toBeNull();
    expect(previewOrderOf(GROUPS, SRC, { tier: "nope", insertAt: 0 })).toBeNull();
  });
});

describe("slotDeltasOf:按实测行高让位", () => {
  it("同段下移跨多行:b 滑到原 c 的槽(+48),c 上移一个槽(-48)", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 3 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    expect(deltaMap(deltas)).toEqual({
      ...UNIFORM,
      "free:1": 48,
      "free:2": -48,
    });
  });

  it("同段上移跨多行:b 滑到 a 槽(-48),a/c 下移让位", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 0 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    // 槽:b=0,a=48,c=96 → b -48、a +48、c 0。
    expect(deltaMap(deltas)).toEqual({
      ...UNIFORM,
      "free:0": 48,
      "free:1": -48,
    });
  });

  it("变行高:带 .rule-err 的行更高,槽位按实测累加", () => {
    // free 段:c 是 60 高的错误行;把 b 拖到末尾(缝隙 3)。
    const groups: Record<string, readonly unknown[]> = { free: ["a", "b", "c"] };
    const tgt: SchedDropTarget = { tier: "free", insertAt: 3 };
    const orders = previewOrderOf(groups, { tier: "free", index: 1 }, tgt)!;
    const placed: Record<string, PlacedRow[]> = {
      free: [
        { tier: "free", index: 0, height: 40, origTop: 0 },
        { tier: "free", index: 1, height: 40, origTop: 48 },
        { tier: "free", index: 2, height: 60, origTop: 96 },
      ],
    };
    const deltas = slotDeltasOf(orders, placed, { free: 0 }, 8);
    // 槽:a=0,c=48,b=48+60+8=116 → a 0、c -48、b +68(不是写死的 48)。
    expect(deltaMap(deltas)).toEqual({
      "free:0": 0,
      "free:1": 68,
      "free:2": -48,
    });
  });

  it("跨段到非空段:源段合拢,目标段插入点之后的行整体下移一个槽", () => {
    const tgt: SchedDropTarget = { tier: "expiry", insertAt: 1 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    // free 槽:a=0,c=48 → a 不动、c -48;b 滑到 expiry 槽 192(+144)。
    // expiry 槽:d=144,b=192,e=240,f=288 → d 0、e +48、f +48。
    expect(deltaMap(deltas)).toEqual({
      ...UNIFORM,
      "free:1": 144,
      "free:2": -48,
      "expiry:1": 48,
      "expiry:2": 48,
    });
  });

  it("落回原位:delta 全 0", () => {
    const tgt: SchedDropTarget = { tier: "free", insertAt: 1 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    const placed = placedOf();
    const deltas = slotDeltasOf(orders, placed, startYOf(placed), 8);
    expect(deltas.every((d) => d.delta === 0)).toBe(true);
  });

  it("preview 里源行的下标 == 落定 splice 后的下标(松手无跳变的保证)", () => {
    const tgt: SchedDropTarget = { tier: "degrade", insertAt: 1 };
    const orders = previewOrderOf(GROUPS, SRC, tgt)!;
    const real = [...GROUPS.degrade];
    real.splice(1, 0, GROUPS.free![SRC.index]);
    const realIdx = real.indexOf(GROUPS.free![SRC.index]);
    const previewIdx = orders.degrade.findIndex((r) => r.index === SRC.index);
    expect(previewIdx).toBe(realIdx);
  });
});
