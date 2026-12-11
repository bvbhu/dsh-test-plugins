import { describe, expect, it } from "vitest";
import {
  cacheHitRate,
  compactionCount,
  EXPANDED_GROUPS_KEY,
  filterRecentRequests,
  BILL_SESSION_RE,
  groupRecentRequests,
  isBillCompaction,
  isCompaction,
  sessionGroupKey,
  inflightRows,
  logicalModelSummary,
  median,
  parseExpandedGroups,
  realModelSummary,
  sessionLabel,
  sortRecentGroups,
  sourceLabel,
  sourceSummary,
  subGroupsByRealModel,
  DIRECT_LABEL,
  type RecentGroup,
} from "../panel-ui/recent-groups";
// RecentRequest 定义在 panel/types.ts（recent-groups 只 import 不 re-export）。
import type { InflightLease, RecentRequest } from "../panel/types.js";

/** 请求来源可选字段（compact-fix 在后端追加，panel/types.ts 可能尚未同步）。 */
type OriginFields = {
  origin?: "bill" | "direct";
  purpose?: "compaction" | "conversation" | null;
  agent?: string | null;
  conversation?: string | null;
  purpose_source?: "header" | "heuristic" | null;
};

/** 构造一条 RecentRequest（字段按任务卡S需要覆盖的填）。 */
function req(over: Partial<RecentRequest> & { seq: number }): RecentRequest {
  return {
    conv: null,
    session_id: null,
    session_title: null,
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

/** 给请求挂来源字段（用断言写入，模拟后端新字段）。 */
function withOrigin(r: RecentRequest, origin: OriginFields): RecentRequest {
  return Object.assign(r, origin);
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
    // 新增的组头列：压缩摘要计数 / 会话数。
    expect(conv7.compactCount).toBe(0);
    expect(conv7.sessionCount).toBe(1); // conv=7 三条同会话。
  });
});

describe("sortRecentGroups:失败置顶", () => {
  it("有失败的组排最前,组内仍按时间倒序;无对话组垫底", () => {
    const okGroup: RecentGroup = {
      id: "conv:1", label: "#1", model: "codearts/a", subs: [], rows: [],
      okCount: 2, failCount: 0, hasFail: false, firstError: "",
      ttftP50: null, ttftMax: null, latencyP50: null, latencyMax: null,
      tpsAvg: null, promptSum: 0, completionSum: 0, cachedSum: 0, finishedSago: 10,
      compactCount: 0, sessionCount: 1,
    };
    const failGroup: RecentGroup = { ...okGroup, id: "conv:2", label: "#2", failCount: 1, hasFail: true, firstError: "boom", finishedSago: 30 };
    const noConv: RecentGroup = { ...okGroup, id: "rm:x/y", label: "x/y", finishedSago: 1 };
    const sorted = sortRecentGroups([okGroup, noConv, failGroup]);
    expect(sorted.map((g) => g.id)).toEqual(["conv:2", "conv:1", "rm:x/y"]);
  });
});

describe("filterRecentRequests:轻量过滤 + 模型名/会话搜索", () => {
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

  it("仅压缩摘要 / 排除压缩摘要;旧数据缺字段按非摘要(不误伤)", () => {
    const plain = req({ seq: 1 });
    const compact = withOrigin(req({ seq: 2 }), {
      purpose: "compaction",
      purpose_source: "header",
      origin: "bill",
      conversation: "summary-1",
    });
    const bill = withOrigin(req({ seq: 3 }), { origin: "bill" });
    const rows = [plain, compact, bill];
    expect(isCompaction(compact)).toBe(true);
    expect(isCompaction(plain)).toBe(false);
    expect(filterRecentRequests(rows, "compact", "").map((r) => r.seq)).toEqual([2]);
    expect(filterRecentRequests(rows, "no_compact", "").map((r) => r.seq)).toEqual([1, 3]);
    // 会话名搜索走 conversation 可选字段。
    expect(filterRecentRequests(rows, "all", "summary-1").map((r) => r.seq)).toEqual([2]);
  });
});

describe("来源列 / 会话列 / 组头摘要", () => {
  it("来源:压缩摘要(bill + heuristic 标记) > bill > 直连", () => {
    const compactHeuristic = withOrigin(req({ seq: 1 }), {
      purpose: "compaction", purpose_source: "heuristic", origin: "bill",
    });
    const compactHeader = withOrigin(req({ seq: 2 }), {
      purpose: "compaction", purpose_source: "header",
    });
    const bill = withOrigin(req({ seq: 3 }), { origin: "bill" });
    expect(sourceLabel(compactHeuristic)).toEqual({ text: "压缩摘要", heuristic: true });
    expect(sourceLabel(compactHeader)).toEqual({ text: "压缩摘要", heuristic: false });
    expect(sourceLabel(bill).text).toBe("bill");
    expect(sourceLabel(req({ seq: 4 })).text).toBe("直连");
  });

  it("会话列:优先 conversation,其次 #conv,都没有 → —", () => {
    const withConv = withOrigin(req({ seq: 1, conv: "7" }), { conversation: "当前会话" });
    expect(sessionLabel(withConv)).toBe("当前会话");
    expect(sessionLabel(req({ seq: 2, conv: "9" }))).toBe("#9");
    expect(sessionLabel(req({ seq: 3, conv: null }))).toBe("—");
  });

  it("组头:真实模型 +N、逻辑模型 +N、来源摘要(含摘要/压缩摘要)", () => {
    const rows = [
      withOrigin(req({ seq: 1, conv: "7", real_model_id: "codearts/a", logical_model: "auto" }), {
        purpose: "compaction",
      }),
      withOrigin(req({ seq: 2, conv: "7", real_model_id: "maas/b", logical_model: "free" }), {
        origin: "bill",
      }),
    ];
    expect(realModelSummary(rows)).toBe("codearts/a +1");
    expect(logicalModelSummary(rows)).toBe("auto +1");
    expect(sourceSummary(rows)).toBe("含摘要");
    expect(compactionCount(rows)).toBe(1);
    expect(sourceSummary([rows[0]])).toBe("压缩摘要");
  });

  it("conv 模式组头同时给出模型与会话:即便按对话分组也不只剩 #n", () => {
    const rows = [
      req({ seq: 1, conv: "7", real_model_id: "codearts/a", logical_model: "auto" }),
      req({ seq: 2, conv: "7", real_model_id: "maas/b", logical_model: "auto" }),
    ];
    const group = groupRecentRequests(rows, "conv").find((g) => g.id === "conv:7")!;
    expect(realModelSummary(group.rows)).toContain("codearts/a");
    expect(sessionLabel(group.rows[0])).toBe("#7");
    expect(group.sessionCount).toBe(1);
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

/** 在途租约（只用现有字段，不请求 status/ttft 等后端字段）。 */
function lease(over: Partial<InflightLease> & { seq: number }): InflightLease {
  return {
    conv: null,
    session_id: null,
    session_title: null,
    real_model_id: "codearts/a",
    logical_model: "auto",
    endpoint_id: "ep1",
    stream: true,
    elapsed_s: 3,
    ...over,
  };
}

describe("在途区 + 展开记忆", () => {
  it("在途行状态固定「进行中」,只用现有字段,缺会话显示 —", () => {
    const rows = inflightRows([lease({ seq: 1 }), lease({ seq: 2, conv: "7", logical_model: null, stream: false, elapsed_s: 12 })]);
    expect(rows.length).toBe(2);
    expect(rows[0].status).toBe("进行中");
    expect(rows[0].session).toBe("—");
    expect(rows[1].session).toBe("#7");
    expect(rows[1].logicalModel).toBe(DIRECT_LABEL);
    expect(rows[1].time).toBe("12s");
    expect(rows[1].stream).toBe(false);
    expect(inflightRows(undefined)).toEqual([]);
  });

  it("展开态 localStorage:默认空(全折叠);可记忆多个组;坏数据回退空", () => {
    expect(EXPANDED_GROUPS_KEY).toBe("as-one.overview.recentExpandedGroups");
    expect(parseExpandedGroups(null).size).toBe(0);
    expect(parseExpandedGroups('["conv:7","rm:trae/c"]')).toEqual(new Set(["conv:7", "rm:trae/c"]));
    expect(parseExpandedGroups("not json").size).toBe(0);
    expect(parseExpandedGroups('[1,"conv:8"]')).toEqual(new Set(["conv:8"]));
  });
});

/**
 * 按会话分组 + bill 压缩独立组（用户 2026-12-11 定案）。
 *
 * 判据来自真实日志实测：bill 调 free* 逻辑模型时 session_id 形如
 * `free-200k:lnx-<hash>`；而**换挡重试**也会拼前缀
 * （`maas/spark-x2.6-4b:lnx-…`），所以绝不能按「带前缀」判 bill。
 */
describe("会话分组 + bill 独立组（2026-12-11）", () => {
  const sid = (session_id: string | null) => req({ seq: 1, session_id });

  it("bill 判据只认 free* 前缀，换挡前缀不算 bill", () => {
    expect(isBillCompaction(sid("free-200k:lnx-6761ca"))).toBe(true);
    expect(isBillCompaction(sid("free-1m:lnx-af7b742e"))).toBe(true);
    expect(isBillCompaction(sid("free:lnx-abc"))).toBe(true);
    // 换挡重试的前缀 —— 不是 bill
    expect(isBillCompaction(sid("maas/spark-x2.6-4b:lnx-79bbd4e3"))).toBe(false);
    expect(isBillCompaction(sid("openrouter/openrouter/free:lnx-765e"))).toBe(false);
    expect(isBillCompaction(sid("sensenova/sensenova-6.8-flash:lnx-b09b"))).toBe(false);
    // 真会话 / 无 session
    expect(isBillCompaction(sid("65051dc6-090b-4ace"))).toBe(false);
    expect(isBillCompaction(sid(null))).toBe(false);
  });

  it("BILL_SESSION_RE 不会把 free 开头的真会话误判（必须带冒号）", () => {
    expect(BILL_SESSION_RE.test("freebird-session-1")).toBe(false);
    expect(BILL_SESSION_RE.test("free-200k:lnx-1")).toBe(true);
  });

  it("sessionGroupKey：bill 归同一组，真会话按 session_id，缺 session 回落", () => {
    expect(sessionGroupKey(sid("free-200k:lnx-1"))).toBe("bill");
    expect(sessionGroupKey(sid("free-1m:lnx-2"))).toBe("bill");
    expect(sessionGroupKey(sid("65051dc6-090b"))).toBe("s:65051dc6-090b");
    expect(sessionGroupKey(req({ seq: 2, session_id: null, conv: "7" }))).toBe("conv:7");
    expect(sessionGroupKey(req({ seq: 3, session_id: null, conv: null }))).toBe("rm:codearts/model-a");
  });

  it("session 模式分组：bill 合成一组且标签为「bill 压缩」", () => {
    const rows = [
      req({ seq: 1, session_id: "aaa11111-x" }),
      req({ seq: 2, session_id: "aaa11111-x" }),
      req({ seq: 3, session_id: "bbb22222-y" }),
      req({ seq: 4, session_id: "free-200k:lnx-1" }),
      req({ seq: 5, session_id: "free-1m:lnx-2" }),
    ];
    const groups = groupRecentRequests(rows, "session");
    expect(groups.length).toBe(3);
    const bill = groups.find((g) => g.id === "bill");
    expect(bill?.label).toBe("bill 压缩");
    expect(bill?.rows.length).toBe(2);
    const a = groups.find((g) => g.id === "s:aaa11111-x");
    expect(a?.rows.length).toBe(2);
    // 标签取 session_id 前 8 位（标题由前端另行解析）
    expect(a?.label).toBe("aaa11111");
  });

  it("sortRecentGroups：bill 组永远垫底，即使它最新", () => {
    const rows = [
      req({ seq: 10, session_id: "free-200k:lnx-1", finished_s_ago: 0 }),
      req({ seq: 9, session_id: "aaa11111-x", finished_s_ago: 90 }),
    ];
    const sorted = sortRecentGroups(groupRecentRequests(rows, "session"));
    expect(sorted[sorted.length - 1].id).toBe("bill");
  });
});