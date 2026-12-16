/**
 * 用量统计页缓存命中率折线的分段与夹紧单测(2026-12-16,issue #28 方案 1/2/3)。
 *
 * 修的是两类事故:① null 桶被丢弃后连成跨空档的伪趋势;② Catmull-Rom 控制点
 * 不夹紧 ⇒ y 越出 0–100% 刻度、x 折返(同一 x 两个 y)。
 *
 * 2026-12-17 用户定案更新:① 反转为「跨空档直连」—— 大量无数据日期把折线切成
 * 碎片读不出趋势,改为跳过 null 桶、两侧非空点直接连线(空档桶仍无点、无值,
 * 语义不变);② 夹紧保持不变,保证跨大空档段 x 单调、y 不越界。
 *
 * 落点 test/(不是 panel-ui/ 旁):scripts/check-repo-hygiene.mjs 的 TEST_ROOTS 只允许
 * src/ core/ panel/ test/ 四个根;node 环境直接 import panel-ui TSX 模块有先例
 * (test/provider-retry-cooldown-draft.test.ts),bridge.ts / rendererApi 全惰性。
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";
import { hitRateSegments, smoothPath } from "../panel-ui/pages/UsageStatsPage.js";

const here = dirname(fileURLToPath(import.meta.url));

/** 拆出路径里全部 C 段:每段带起点 p1(上一段端点或 M 起点)。 */
function segmentsOf(d: string): Array<{
  p1: [number, number];
  c1: [number, number];
  c2: [number, number];
  p2: [number, number];
}> {
  const out: Array<{
    p1: [number, number];
    c1: [number, number];
    c2: [number, number];
    p2: [number, number];
  }> = [];
  // 多段子路径以 "M " 拼接;孤点子路径只有 "M x y"、无 C 段,跳过。
  for (const body of d.split("M ").slice(1)) {
    const toks = body.split(/\s+/).filter(Boolean);
    if (toks.length < 3 || toks[2] !== "C") continue;
    // 每个 C 命令占 7 个 token:"C" + 6 个数(c1x c1y c2x c2y p2x p2y)。
    let p1: [number, number] = [Number(toks[0]), Number(toks[1])];
    for (let i = 2; i + 7 <= toks.length; i += 7) {
      out.push({
        p1,
        c1: [Number(toks[i + 1]), Number(toks[i + 2])],
        c2: [Number(toks[i + 3]), Number(toks[i + 4])],
        p2: [Number(toks[i + 5]), Number(toks[i + 6])],
      });
      p1 = [Number(toks[i + 5]), Number(toks[i + 6])];
    }
  }
  return out;
}

/** 三次贝塞尔:标量坐标 p1 → c1 → c2 → p2,参数 t。 */
function bez(p1: number, c1: number, c2: number, p2: number, t: number): number {
  const u = 1 - t;
  return u * u * u * p1 + 3 * u * u * t * c1 + 3 * u * t * t * c2 + t * t * t * p2;
}

describe("smoothPath 控制点夹紧(issue #28 方案 3)", () => {
  it("y 控制点落在两端点之间,曲线采样全程不越出", () => {
    const d = smoothPath([
      { x: 0, y: 100 },
      { x: 10, y: 20 },
      { x: 20, y: 90 },
      { x: 30, y: 10 },
      { x: 40, y: 80 },
    ]);
    expect(segmentsOf(d).length).toBe(4);
    for (const s of segmentsOf(d)) {
      const lo = Math.min(s.p1[1], s.p2[1]);
      const hi = Math.max(s.p1[1], s.p2[1]);
      expect(s.c1[1]).toBeGreaterThanOrEqual(lo);
      expect(s.c1[1]).toBeLessThanOrEqual(hi);
      expect(s.c2[1]).toBeGreaterThanOrEqual(lo);
      expect(s.c2[1]).toBeLessThanOrEqual(hi);
      for (let k = 0; k <= 20; k++) {
        const y = bez(s.p1[1], s.c1[1], s.c2[1], s.p2[1], k / 20);
        expect(y).toBeGreaterThanOrEqual(lo - 1e-9);
        expect(y).toBeLessThanOrEqual(hi + 1e-9);
      }
    }
  });

  it("x(t) 单调:悬殊空档不再折返(未夹紧会 c1x > c2x 的回归)", () => {
    // 模拟 issue hour 模式:12/15T11 → 12/16T13 跨 26 桶(空档 26·dx),
    // 紧跟的 T13 → T14 段在未夹紧公式下 c1x = p1x + 28dx/6 > p2x,曲线折返。
    const gap = 26;
    const d = smoothPath([
      { x: 0, y: 50 },
      { x: 1, y: 98 },
      { x: 1 + gap, y: 20 },
      { x: 2 + gap, y: 20 },
      { x: 3 + gap, y: 60 },
    ]);
    const segs = segmentsOf(d);
    expect(segs.length).toBe(4);
    // 未夹紧公式会在 T13→T14 段算出 c1x > c2x(折返);夹紧后必须单调。
    expect(segs[2].c1[0]).toBeLessThanOrEqual(segs[2].c2[0]);
    for (const s of segs) {
      expect(s.c1[0]).toBeLessThanOrEqual(s.c2[0]);
      let prev = -Infinity;
      for (let k = 0; k <= 40; k++) {
        const x = bez(s.p1[0], s.c1[0], s.c2[0], s.p2[0], k / 40);
        expect(x).toBeGreaterThanOrEqual(prev - 1e-9);
        prev = x;
      }
    }
  });
});

describe("hitRateSegments 空档直连 + 孤点圆点(2026-12-17 定案)", () => {
  it("[有,有,null,null,有] ⇒ 1 条路径贯穿 3 点(跨空档直连),dots 落在实际桶位", () => {
    const { paths, dots } = hitRateSegments([
      { x: 0, y: 10 },
      { x: 10, y: 20 },
      null,
      null,
      { x: 40, y: 30 },
    ]);
    expect(paths).toHaveLength(1);
    expect(paths[0]).toMatch(/^M 0\.00 10\.00 C /);
    // 跨空档直连:最后一个非空点 (40,30) 接在同一条路径末尾。
    const segs = segmentsOf(paths[0]);
    expect(segs[segs.length - 1].p2).toEqual([40, 30]);
    expect(dots).toEqual([{ x: 0, y: 10 }, { x: 10, y: 20 }, { x: 40, y: 30 }]);
  });

  it("[null,有,null] 孤点 ⇒ 1 段(只画得出圆点)", () => {
    const { paths, dots } = hitRateSegments([null, { x: 10, y: 50 }, null]);
    expect(paths).toEqual(["M 10.00 50.00"]);
    expect(dots).toEqual([{ x: 10, y: 50 }]);
  });

  it("全空 ⇒ 无段无点;连续两点 ⇒ 1 段", () => {
    expect(hitRateSegments([null, null])).toEqual({ paths: [], dots: [] });
    expect(hitRateSegments([{ x: 0, y: 1 }, { x: 5, y: 2 }]).paths).toHaveLength(1);
  });

  it("中间夹 null 桶仍连线:[有,null,有,null,null,有] ⇒ 1 段贯穿 3 点", () => {
    const { paths, dots } = hitRateSegments([
      { x: 0, y: 10 },
      null,
      { x: 20, y: 20 },
      null,
      null,
      { x: 50, y: 30 },
    ]);
    expect(paths).toHaveLength(1);
    const segs = segmentsOf(paths[0]);
    expect(segs).toHaveLength(2); // 3 个非空点 → 2 段连线
    expect(segs[0].p1).toEqual([0, 10]);
    expect(segs[0].p2).toEqual([20, 20]);
    expect(segs[1].p2).toEqual([50, 30]); // 连跨 2 个空档直连
    expect(dots).toEqual([{ x: 0, y: 10 }, { x: 20, y: 20 }, { x: 50, y: 30 }]);
  });
});

describe("真实数据回归(day 模式,2026-12-17 直连口径)", () => {
  it("30 桶 8 点、空档 [10,2,3,3,5]:1 条连续路径、x 单调、y 全程在绘图区内", () => {
    // 几何照抄页面:GEO w=720 padL=46 padR=65,h=220 padT=10 padB=26。
    const bottom = 194;
    const PLOT_H = 184;
    const n = 30;
    const pitch = (720 - 46 - 65) / (n - 1);
    const xOf = (i: number) => 46 + i * pitch;
    const rates: Array<number | null> = [
      0.901,
      null, null, null, null, null, null, null, null, null, null, null,
      0.9291, 0.7241, null, 0, null, null, 0, null, null, 0,
      null, null, null, null, null, null, 0.9254, 0.1458,
    ];
    expect(rates).toHaveLength(30);
    const pts = rates.map((r, i) => (r == null ? null : { x: xOf(i), y: bottom - r * PLOT_H }));
    const { paths, dots } = hitRateSegments(pts);
    // 直连口径:8 个非空点连成 1 条路径(7 段 C);0% 是有数据的点,不是空档。
    expect(paths).toHaveLength(1);
    expect(segmentsOf(paths[0])).toHaveLength(7);
    expect(dots).toHaveLength(8);
    for (const s of segmentsOf(paths[0])) {
      expect(s.c1[0]).toBeLessThanOrEqual(s.c2[0]);
      for (let k = 0; k <= 40; k++) {
        const t = k / 40;
        const x = bez(s.p1[0], s.c1[0], s.c2[0], s.p2[0], t);
        const y = bez(s.p1[1], s.c1[1], s.c2[1], s.p2[1], t);
        expect(x).toBeGreaterThanOrEqual(Math.min(s.p1[0], s.p2[0]) - 1e-9);
        expect(x).toBeLessThanOrEqual(Math.max(s.p1[0], s.p2[0]) + 1e-9);
        expect(y).toBeGreaterThanOrEqual(10 - 1e-9);
        expect(y).toBeLessThanOrEqual(194 + 1e-9);
      }
    }
  });
});

describe("页面接线(静态钉)", () => {
  it("UsageStatsPage:分段 path + 常驻圆点 + clipPath 兜底", () => {
    const src = readFileSync(join(here, "..", "panel-ui", "pages", "UsageStatsPage.tsx"), "utf8");
    expect(src).toContain("hitRateSegments");
    expect(src).toContain('clipPath="url(#usage-hitrate-clip)"');
    expect(src).toContain('id="usage-hitrate-clip"');
    // 直连实现是「循环收非空点 + 单条 smoothPath」;这两条钉的是 2026-12-16 前
    // 旧实现的字面量残留,新实现同样不含它们。
    expect(src).not.toContain(".filter((p): p is { x: number; y: number }");
    expect(src).not.toContain("path: smoothPath(pts)");
  });
});
