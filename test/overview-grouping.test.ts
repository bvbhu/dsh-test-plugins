import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  filterRecentRequests,
  groupRecentRequests,
  median,
  sortRecentGroups,
  subGroupsByRealModel,
  DIRECT_LABEL,
  type RecentGroup,
} from "../panel-ui/recent-groups";
// RecentRequest 定义在 panel/types.ts（recent-groups 只 import 不 re-export）。
import type { RecentRequest } from "../panel/types.js";

/** 构造一条 RecentRequest（字段按任务卡S需要覆盖的填）。 */
function req(over: Partial<RecentRequest> & { seq: number }): RecentRequest {
  return {
    conv: null,
    real_model_id: "codearts/model-a",
    logical_model: null,
    endpoint_id: "ep1",
    stream: true,
    ok: true,
    status: 200,
    error: null,
    latency_ms: 1000,
    ttft_ms: 200,
    first_byte_ms: 150,
    first_content_ms: 300,
    first_reasoning_ms: null,
    dispatch_ms: 50,
    prompt_tokens: 100,
    completion_tokens: 20,
    cached_tokens: 40,
    tps: 50,
    finished_s_ago: 5,
    ...over,
  };
}

describe("median / cacheHitRate", () => {
  it("中位数:奇数取中位,偶数取中间两数均值,空数组 NaN", () => {
    expect(median([1, 2, 3])).toBe(2);
    expect(median([1, 2, 3, 4])).toBe(2.5);
    expect(Number.isNaN(median([]))).toBe(true);
  });

  it("缓存命中率:cached_sum / prompt_sum 百分比;无 prompt 样本 → null", () => {
    expect(cacheHitRate(40, 100)).toBe(40);
    expect(cacheHitRate(0, 0)).toBeNull();
    expect(cacheHitRate(33, 100)).toBeCloseTo(33, 5);
  });
});

describe("groupRecentRequests:三种模式", () => {
  const rows: RecentRequest[] = [
    req({ seq: 1, conv: "7", logical_model: "auto", real_model_id: "codearts/a", ttft_ms: 100, latency_ms: 1000, cached_tokens: 50, prompt_tokens: 100 }),
    req({ seq: 2, conv: "7", logical_model: "auto", real_model_id: "maas/b", ttft_ms: 300, latency_ms: 2000, cached_tokens: 10, prompt_tokens: 100 }),
    req({ seq: 3, conv: "7", logical_model: "auto", real_model_id: "codearts/a", ttft_ms: null, latency_ms: 900, stream: false, cached_tokens: 50, prompt_tokens: 100 }),
    req({ seq: 4, conv: null, logical_model: "free", real_model_id: "trae/c", ttft_ms: 500, latency_ms: 3000, cached_tokens: 0, prompt_tokens: 100 }),
    req({ seq: 5, conv: null, logical_model: null, real_model_id: "sensenova/d", ttft_ms: 50, latency_ms: 800, ok: false, error: "fetch failed", cached_tokens: 0, prompt_tokens: 100 }),
  ];

  it("按对话:conv 分组,无对话按 real_model_id 归类,组标签 #n / 模型名", () => {
    const groups = groupRecentRequests(rows, "conv");
    const byId = new Map(groups.map((g) => [g.id, g]));
    expect(byId.get("conv:7")).toBeTruthy();
    expect(byId.get("conv:7")!.label).toBe("#7");
    expect(byId.get("rm:trae/c")!.label).toBe("trae/c");
    // conv:7 组内按 real_model_id 二级折叠。
    const conv7 = byId.get("conv:7")!;
    expect(conv7.subs.map((s) => s.realModel).sort()).toEqual(["codearts/a", "maas/b"]);
    expect(conv7.subs.find((s) => s.realModel === "codearts/a")!.rows.length).toBe(2);
  });

  it("按真实模型:一组一模型;按逻辑模型:logical_model 分组,null → 直连", () => {
    const real = groupRecentRequests(rows, "real_model");
    expect(real.map((g) => g.label).sort()).toEqual(["codearts/a", "maas/b", "sensenova/d", "trae/c"]);
    // real_model 模式下不产生二级折叠(组本身就是真实模型)。
    expect(real.every((g) => g.subs.length === 0)).toBe(true);

    const logical = groupRecentRequests(rows, "logical_model");
    const labels = logical.map((g) => g.label).sort();
    expect(labels).toEqual(["auto", "free", DIRECT_LABEL]);
    expect(logical.find((g) => g.label === DIRECT_LABEL)!.rows.length).toBe(1);
  });

  it("组摘要:TTFT p50(非流式 null 不计入)、latency p50/max、tok/s、缓存命中率", () => {
    const groups = groupRecentRequests(rows, "conv");
    const conv7 = groups.find((g) => g.id === "conv:7")!;
    // ttft 样本 [100, 300](seq3 非流式 ttft_ms=null 不计入)→ p50=200,max=300。
    expect(conv7.ttftP50).toBe(200);
    expect(conv7.ttftMax).toBe(300);
    expect(conv7.latencyP50).toBe(1000);
    expect(conv7.latencyMax).toBe(2000);
    expect(conv7.promptSum).toBe(300);
    expect(conv7.cachedSum).toBe(110);
    expect(cacheHitRate(conv7.cachedSum, conv7.promptSum)).toBeCloseTo(110 / 3, 5);
    expect(conv7.okCount).toBe(3);
    expect(conv7.failCount).toBe(0);
  });
});

describe("sortRecentGroups:失败置顶", () => {
  it("有失败的组排最前,组内仍按时间倒序;无对话组垫底", () => {
    const okGroup: RecentGroup = {
      id: "conv:1", label: "#1", model: "codearts/a", subs: [], rows: [],
      okCount: 2, failCount: 0, hasFail: false, firstError: "",
      ttftP50: null, ttftMax: null, latencyP50: null, latencyMax: null,
      tpsAvg: null, promptSum: 0, completionSum: 0, cachedSum: 0, finishedSago: 10,
    };
    const failGroup: RecentGroup = { ...okGroup, id: "conv:2", label: "#2", failCount: 1, hasFail: true, firstError: "boom", finishedSago: 30 };
    const noConv: RecentGroup = { ...okGroup, id: "rm:x/y", label: "x/y", finishedSago: 1 };
    const sorted = sortRecentGroups([okGroup, noConv, failGroup]);
    expect(sorted.map((g) => g.id)).toEqual(["conv:2", "conv:1", "rm:x/y"]);
  });
});

describe("filterRecentRequests:轻量过滤 + 模型名搜索", () => {
  it("仅失败 / 仅流式 / 模型名子串(大小写不敏感)", () => {
    const rows = [
      req({ seq: 1, ok: true, stream: true, real_model_id: "CodeArts/A" }),
      req({ seq: 2, ok: false, error: "x", stream: true, real_model_id: "maas/b" }),
      req({ seq: 3, ok: true, stream: false, real_model_id: "trae/c", logical_model: "auto" }),
    ];
    expect(filterRecentRequests(rows, "fail", "").map((r) => r.seq)).toEqual([2]);
    expect(filterRecentRequests(rows, "stream", "").map((r) => r.seq)).toEqual([1, 2]);
    expect(filterRecentRequests(rows, "all", "codearts").map((r) => r.seq)).toEqual([1]);
    expect(filterRecentRequests(rows, "all", "AUTO").map((r) => r.seq)).toEqual([3]);
    expect(filterRecentRequests(rows, "all", "").length).toBe(3);
  });
});

describe("subGroupsByRealModel", () => {
  it("按 real_model_id 聚合,条数降序,同条数按名字序", () => {
    const subs = subGroupsByRealModel([
      req({ seq: 1, real_model_id: "maas/b" }),
      req({ seq: 2, real_model_id: "codearts/a" }),
      req({ seq: 3, real_model_id: "codearts/a", ok: false, error: "e" }),
    ]);
    expect(subs.map((s) => s.realModel)).toEqual(["codearts/a", "maas/b"]);
    expect(subs[0].rows.length).toBe(2);
    expect(subs[0].failCount).toBe(1);
    expect(subs[0].ttftP50).toBe(200);
  });
});
