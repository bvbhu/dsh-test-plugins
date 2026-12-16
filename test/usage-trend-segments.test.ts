/**
 * 用量统计页缓存命中率折线的分段与夹紧单测(2026-12-16,issue #28 方案 1/2/3)。
 *
 * 修的是两类事故:① null 桶被丢弃后连成跨空档的伪趋势;② Catmull-Rom 控制点
 * 不夹紧 ⇒ y 越出 0–100% 刻度、x 折返(同一 x 两个 y)。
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

describe("hitRateSegments 空档断线 + 孤点圆点(issue #28 方案 1/2)", () => {
  it("[有,有,null,null,有] ⇒ 2 段,dots 落在实际桶位", () => {
    const { paths, dots } = hitRateSegments([
      { x: 0, y: 10 },
      { x: 10, y: 20 },
      null,
      null,
      { x: 40, y: 30 },
    ]);
    expect(paths).toHaveLength(2);
    expect(paths[0]).toMatch(/^M 0\.00 10\.00 C /);
    expect(paths[1]).toMatch(/^M 40\.00 30\.00$/);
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
});

describe("issue #28 真实数据回归(day 模式)", () => {
  it("30 桶 8 点、空档 [10,2,3,3,5]:2 段、x 单调、y 全程在绘图区内", () => {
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
    // 6 段:[11/21]、[12/01,12/02]、[12/04]、[12/07]、[12/10]、[12/15,12/16]。
    // (0% 是有数据的点,各自成段;issue 里「2 段」是把 0% 日误当无数据。)
    expect(paths).toHaveLength(6);
    expect(dots).toHaveLength(8);
    for (const s of segmentsOf(paths.join(" "))) {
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
    // 旧实现:filter 掉 null 桶、单个 smoothPath 跨空档 —— 定案后必须消失。
    expect(src).not.toContain(".filter((p): p is { x: number; y: number }");
    expect(src).not.toContain("path: smoothPath(pts)");
  });
});
