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
  leaseOriginLabel,
  sessionGroupKey,
  shortSessionId,
  inflightRows,
  logicalModelSummary,
  median,
  parseExpandedGroups,
  prettySessionTitle,
  realModelSummary,
  repeatCountOf,
  repeatTotal,
  sessionLabel,
  sortRecentGroups,
  sourceLabel,
  sourceSummary,
  subGroupsByRealModel,
  DIRECT_LABEL,
  UNTITLED_GROUP_ID,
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

describe("repeatCountOf / repeatTotal：连续相同失败的折叠计数（2026-12-16）", () => {
  it("缺省 / 1 / 非法值都按 1；>1 取整数", () => {
    expect(repeatCountOf(req({ seq: 1 }))).toBe(1);
    expect(repeatCountOf(req({ seq: 1, repeat_count: 1 }))).toBe(1);
    expect(repeatCountOf(req({ seq: 1, repeat_count: 0 }))).toBe(1);
    expect(repeatCountOf(req({ seq: 1, repeat_count: Number.NaN }))).toBe(1);
    expect(repeatCountOf(req({ seq: 1, repeat_count: 8 }))).toBe(8);
  });

  it("repeatTotal 把一行代表的实际请求次数加总", () => {
    const rows = [
      req({ seq: 3, repeat_count: 8 }),
      req({ seq: 2 }),
      req({ seq: 1, repeat_count: 2 }),
    ];
    expect(repeatTotal(rows)).toBe(11);
    expect(repeatTotal([])).toBe(0);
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
    ttft_ms: null,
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
    // 无 title 无 sid（直连/探针）→ 来源为空，调用方不渲染来源位。
    expect(rows[0].origin).toBe("");
    expect(inflightRows(undefined)).toEqual([]);
    expect(rows[0].ttftMs).toBeNull();
    expect(rows[0].elapsedS).toBe(3);
    expect(rows[1].ttftMs).toBeNull();
    expect(rows[1].elapsedS).toBe(12);
  });

  it("在途行映射首字节 TTFT 与实时已耗时（2026-12-23 用户定案）", () => {
    const rows = inflightRows([
      lease({ seq: 1, elapsed_s: 46.2, ttft_ms: 730 }),
      lease({ seq: 2, elapsed_s: 12.5, ttft_ms: null }),
    ]);
    expect(rows[0].ttftMs).toBe(730);
    expect(rows[0].elapsedS).toBe(46.2);
    expect(rows[0].time).toBe("46s");
    expect(rows[1].ttftMs).toBeNull();
    expect(rows[1].elapsedS).toBe(12.5);
  });

  it("同一真实模型 2 条在途租约 → 2 行：key 不同、来源同显「—」、各自耗时（2026-12-19 定案）", () => {
    // 用户定案：面板必须反映真实请求情况 —— 2 条在途就显示 2 条，不能按真实
    // 模型折叠成「deepseek-flash ×2」一行。key = lease:<seq>:<endpoint_id>。
    const rows = inflightRows([
      lease({
        seq: 11,
        real_model_id: "amdtokenfactory/DeepSeek-V4.1-Flash",
        session_id: "auto:lnx-218fe4179aeca7c1",
        elapsed_s: 3,
      }),
      lease({
        seq: 12,
        real_model_id: "amdtokenfactory/DeepSeek-V4.1-Flash",
        session_id: "auto:lnx-9a2bc3d4e5f60718",
        elapsed_s: 8,
      }),
    ]);
    expect(rows.length).toBe(2);
    expect(rows[0].realModel).toBe("amdtokenfactory/DeepSeek-V4.1-Flash");
    expect(rows[1].realModel).toBe("amdtokenfactory/DeepSeek-V4.1-Flash");
    expect(rows[0].key).toBe("lease:11:ep1");
    expect(rows[1].key).toBe("lease:12:ep1");
    expect(rows[0].key).not.toBe(rows[1].key);
    // 来源标签：两条都无标题 → 按 2026-12-19 口径统一「—」（不再用短 id 冒充信息）；
    // 行与行的区分靠 key / 耗时，来源列如实反映「读不到」。
    expect(rows[0].origin).toBe("—");
    expect(rows[1].origin).toBe("—");
    expect(rows[0].origin).toBe(rows[1].origin);
    // 各自耗时独立。
    expect(rows[0].time).toBe("3s");
    expect(rows[1].time).toBe("8s");
  });

  it("在途行来源：有 title 用 title，无 title → —（与日志组头同口径），都没有 → 空", () => {
    const rows = inflightRows([
      lease({ seq: 1, session_title: "清理回收站", session_id: "auto:lnx-218fe4179aeca7c1" }),
      lease({ seq: 2, session_title: null, session_id: "65051dc6-090b-4ace-9f2e-1a2b3c4d5e6f" }),
      lease({ seq: 3, session_title: null, session_id: null }),
    ]);
    expect(rows[0].origin).toBe("清理回收站");
    // 无标题且有 sid → 「—」，不再回退 shortSessionId 短 id。
    expect(rows[1].origin).toBe("—");
    expect(rows[2].origin).toBe("");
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
 * 在途租约来源标签（2026-12-18 修复：`session_id.slice(0,8)` 把
 * `auto:lnx-<hash>` 全截成 `auto:lnx`，同屏 7 条在途租约无法区分；
 * 2026-12-19 用户新定案：来源列与实时日志组头同口径 —— bill 压缩 / 标题 /
 * 读不到标题显「—」，不再回退短 id）。
 */
describe("在途租约来源标签（2026-12-18 / 2026-12-19 口径）", () => {
  it("shortSessionId:auto:lnx-<hash> 露 hash 前 8 位，两个不同 hash 得到不同标签", () => {
    // 根因场景：as-one 派生的会话号形如 auto:lnx-218fe4179aeca7c1，
    // slice(0,8) 正好被 auto:lnx 吃光（旧实现的 bug）。
    expect(shortSessionId("auto:lnx-218fe4179aeca7c1")).toBe("auto:218fe417");
    expect(shortSessionId("auto:lnx-9a2bc3d4e5f60718")).toBe("auto:9a2bc3d4");
    // 同一前缀、不同 hash → 必须不同
    expect(shortSessionId("auto:lnx-218fe4179aeca7c1")).not.toBe(
      shortSessionId("auto:lnx-9a2bc3d4e5f60718"),
    );
    // 换挡前缀同理（maas/spark-x2.6-4b:lnx-…）
    expect(shortSessionId("maas/spark-x2.6-4b:lnx-79bbd4e3")).toBe("maas/spark-x2.6-4b:79bbd4e3");
  });

  it("shortSessionId:裸 lnx-<hash>（无逻辑模型前缀）直接露 hash 前 8 位", () => {
    expect(shortSessionId("lnx-218fe4179aeca7c1")).toBe("218fe417");
    expect(shortSessionId("free:lnx-6761ca")).toBe("free:6761ca");
  });

  it("shortSessionId:非 lnx 形态（uuid）取末段 8 位；短 id 原样；空串给空", () => {
    expect(shortSessionId("65051dc6-090b-4ace-9f2e-1a2b3c4d5e6f")).toBe("3c4d5e6f");
    expect(shortSessionId("abc")).toBe("abc");
    expect(shortSessionId("")).toBe("");
    expect(shortSessionId("   ")).toBe("");
  });

  it("leaseOriginLabel:有 title 优先 title（现状不变）", () => {
    expect(leaseOriginLabel({ session_title: "清理回收站", session_id: null })).toBe("清理回收站");
    // 模板话术标题经 prettySessionTitle 规整（与组头同口径）
    expect(leaseOriginLabel({ session_title: "六项交接包：①**任务文件**", session_id: null })).toBe("①任务文件");
    // 两者都没有（直连/探针）→ 空串
    expect(leaseOriginLabel({ session_title: null, session_id: null })).toBe("");
  });

  it("leaseOriginLabel:无 title → 「—」（2026-12-19 定案：不再用短 id 冒充信息）", () => {
    expect(leaseOriginLabel({ session_title: null, session_id: "auto:lnx-218fe4179aeca7c1" })).toBe(
      "—",
    );
    expect(leaseOriginLabel({ session_title: null, session_id: "65051dc6-090b-4ace-9f2e-1a2b3c4d5e6f" })).toBe(
      "—",
    );
    // 换挡前缀同样不是 bill：无标题一律「—」。
    expect(leaseOriginLabel({ session_title: null, session_id: "maas/spark-x2.6-4b:lnx-79bbd4e3" })).toBe(
      "—",
    );
  });

  it("leaseOriginLabel:bill 压缩（free* 前缀）→ 「bill 压缩」，与日志组头同口径", () => {
    expect(leaseOriginLabel({ session_title: null, session_id: "free:lnx-6761ca" })).toBe("bill 压缩");
    expect(leaseOriginLabel({ session_title: null, session_id: "free-200k:lnx-6761ca" })).toBe(
      "bill 压缩",
    );
    expect(leaseOriginLabel({ session_title: null, session_id: "free-1m:lnx-af7b742e" })).toBe(
      "bill 压缩",
    );
    // 换挡重试拼的前缀不是 bill → 仍走「无标题 → —」。
    expect(leaseOriginLabel({ session_title: null, session_id: "maas/spark-x2.6-4b:lnx-79bbd4e3" })).toBe(
      "—",
    );
    expect(leaseOriginLabel({ session_title: null, session_id: "openrouter/openrouter/free:lnx-765e" })).toBe(
      "—",
    );
  });

  it("leaseOriginLabel:bill 优先于标题（bill 是后台噪声，组头口径同此）", () => {
    expect(leaseOriginLabel({ session_title: "清理回收站", session_id: "free:lnx-6761ca" })).toBe(
      "bill 压缩",
    );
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
    // 有标题 → 按 session_id 独立成组（2026-12-13 起：无标题才归并）
    expect(sessionGroupKey(req({ seq: 9, session_id: "65051dc6-090b", session_title: "清理回收站" }))).toBe(
      "s:65051dc6-090b",
    );
    // 无标题 → 统一归并到 untitled（2026-12-13 用户「读不到的也单列一组」）
    expect(sessionGroupKey(sid("65051dc6-090b"))).toBe(UNTITLED_GROUP_ID);
    expect(sessionGroupKey(req({ seq: 2, session_id: null, conv: "7" }))).toBe(UNTITLED_GROUP_ID);
    expect(sessionGroupKey(req({ seq: 3, session_id: null, conv: null }))).toBe(UNTITLED_GROUP_ID);
  });

  it("session 模式分组：bill 合成一组且标签为「bill 压缩」", () => {
    const rows = [
      req({ seq: 1, session_id: "aaa11111-x", session_title: "清理回收站" }),
      req({ seq: 2, session_id: "aaa11111-x", session_title: "清理回收站" }),
      req({ seq: 3, session_id: "bbb22222-y", session_title: "本地部署" }),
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
    // 有标题 → 组头用标题
    expect(a?.label).toBe("清理回收站");
  });

  it("无标题行归并成一组，组头写「—」（= 没有该数据）", () => {
    const rows = [
      req({ seq: 1, session_id: "aaa11111-x" }),
      req({ seq: 2, session_id: "bbb22222-y" }),
      req({ seq: 3, session_id: null, conv: "7" }),
      req({ seq: 4, session_id: null, conv: null }),
    ];
    const groups = groupRecentRequests(rows, "session");
    expect(groups.length).toBe(1);
    expect(groups[0]?.id).toBe(UNTITLED_GROUP_ID);
    // 2026-12-13 用户定案：组头就是「—」，不写「无标题会话 · N 个」
    expect(groups[0]?.label).toBe("—");
    expect(groups[0]?.rows.length).toBe(4);
  });

  it("无标题归并组：单个会话也是「—」", () => {
    const groups = groupRecentRequests([req({ seq: 1, session_id: "aaa11111-x" })], "session");
    expect(groups[0]?.label).toBe("—");
  });

  it("sortRecentGroups：无标题组垫底但排在 bill 之前", () => {
    const rows = [
      req({ seq: 1, session_id: "aaa11111-x", session_title: "清理回收站", finished_s_ago: 100 }),
      req({ seq: 2, session_id: "bbb22222-y", finished_s_ago: 0 }),
      req({ seq: 3, session_id: "free-200k:lnx-1", finished_s_ago: 0 }),
    ];
    const sorted = sortRecentGroups(groupRecentRequests(rows, "session"));
    expect(sorted.map((g) => g.id)).toEqual(["s:aaa11111-x", UNTITLED_GROUP_ID, "bill"]);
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

/**
 * 会话组头标签规整（2026-12-13，subagent-title-fix）—— DSH 标题=提示词首行，
 * subagent 交接包/分派话术原样占满组头，同质化且难看；规则实现见
 * panel-ui/recent-groups.ts 的 prettySessionTitle（纯函数）。
 *
 * 样本取自 lead 2026-12-13 实测近 40 个会话的真实标题。
 */
describe("会话组头标签规整（2026-12-13）", () => {
  it("真实 subagent 样本：剥模板话术前缀与 Markdown 噪声", () => {
    expect(prettySessionTitle("六项交接包： ①**仓库**：`D:\\p")).toBe("①仓库：D:\\p");
    expect(prettySessionTitle("六项交接包： ①**任务文件**")).toBe("①任务文件");
    expect(prettySessionTitle("任务：为 as-one 设计**完整兼容")).toBe("为 as-one 设计完整兼容");
    expect(prettySessionTitle("调研任务：为 as-one 新增 **豆")).toBe("为 as-one 新增豆");
    expect(prettySessionTitle("修一个真缺陷：**通过「自动")).toBe("修一个真缺陷：通过「自动");
    expect(prettySessionTitle("你负责分析：**为什么请求日")).toBe("为什么请求日");
    expect(prettySessionTitle("在仓库 `D:\\projects\\as-one`（分支")).toBe("在仓库 D:\\projects\\as-one（分支");
    expect(prettySessionTitle("你的任务：调研「如何在 Window")).toBe("调研「如何在 Window");
    // 共性钉死：不残留模板前缀、强调符、反引号。
    for (const t of [
      "六项交接包： ①**仓库**：`D:\\p",
      "任务：为 as-one 设计**完整兼容",
      "你的任务：调研「如何在 Window",
      "你负责分析：**为什么请求日",
    ]) {
      const out = prettySessionTitle(t);
      expect(out).not.toContain("**");
      expect(out).not.toContain("`");
      expect(out.startsWith("任务")).toBe(false);
    }
  });

  it("角色声明整行剥净后为空 → 空串（调用方走 sid 回退，不显示空标签）", () => {
    expect(prettySessionTitle("你是 as-one 仓库的调研子代理")).toBe("");
    expect(prettySessionTitle("任务：")).toBe("");
  });

  it("主会话短标题原样保留（不截断、不改写）", () => {
    for (const t of ["清理回收站", "本地部署", "asone10", "整理dsh工具", "模型请求测试", "视频", "部署巡检"]) {
      expect(prettySessionTitle(t)).toBe(t);
    }
    // 长而有效的主会话标题（29 码点）整体保留 —— 上限取 32 正是为此。
    const long = "读取并执行 D:\\projects\\as-one\\docs\\";
    expect(prettySessionTitle(long)).toBe(long);
  });

  it("子代理 label 原样保留、组头直出任务名（用户 2026-12-15 截图定案）", () => {
    // 2026-12-15 起 session_title 对子代理会话取 subagent.identity.label，
    // 不再是 fork 继承的父会话短名（asone10）；label 是无模板前缀的任务名，
    // prettySessionTitle 不该改写它。
    for (const label of [
      "Yunzai 设置页分卡改造",
      "收到回执改造",
      "magpie B 方案插件桥接",
      "verify + build + lib 自检",
      "同步 as-one 安装态",
      "每日巡检签到",
    ]) {
      expect(prettySessionTitle(label)).toBe(label);
    }
    // 组头 + 分组键：按 label 独立成组、组头就是任务名，不落进「读不到标题」归并组。
    const rows: RecentRequest[] = [
      req({ seq: 1, session_id: "sid-a", session_title: "Yunzai 设置页分卡改造" }),
      req({ seq: 2, session_id: "sid-b", session_title: "magpie B 方案插件桥接" }),
      // 同一 fork 子代理的旧行为（继承父短名）不再出现；这里钉死 label 型标题不被归并。
      req({ seq: 3, session_id: "sid-c", session_title: "asone10" }),
    ];
    expect(sessionGroupKey(rows[0])).toBe("s:sid-a");
    expect(sessionGroupKey(rows[1])).toBe("s:sid-b");
    const groups = groupRecentRequests(rows, "session");
    const byId = new Map(groups.map((g) => [g.id, g]));
    expect(byId.get("s:sid-a")!.label).toBe("Yunzai 设置页分卡改造");
    expect(byId.get("s:sid-b")!.label).toBe("magpie B 方案插件桥接");
    // 主会话短名仍然独立成组（不是「读不到标题」）。
    expect(byId.get("s:sid-c")!.label).toBe("asone10");
    expect(byId.get(UNTITLED_GROUP_ID)).toBeUndefined();
  });

  it("超长截断到 32 码点带…；恰好 32 不截断", () => {
    const cjk40 = "一二三四五六七八九十".repeat(4);
    const out = prettySessionTitle(cjk40);
    expect(Array.from(out).length).toBe(32);
    expect(out.endsWith("…")).toBe(true);
    expect(out.startsWith("一二三四五六七八九十".repeat(3))).toBe(true);
    const exact32 = "一二三四五六七八九十".repeat(3) + "一二";
    expect(prettySessionTitle(exact32)).toBe(exact32);
  });

  it("组头：有标题→规整标题；纯噪声标题（任务：）视同没标题→归并到无标题组", () => {
    const groups = groupRecentRequests(
      [
        req({ seq: 1, session_id: "65051dc6-090b-4ace", session_title: "六项交接包： ①**任务文件**" }),
        req({ seq: 2, session_id: "fffffff1-0000", session_title: "任务：" }),
      ],
      "session",
    );
    const labels = new Map(groups.map((g) => [g.id, g.label]));
    expect(labels.get("s:65051dc6-090b-4ace")).toBe("①任务文件");
    // 标题只含话术 → prettyTitleOf 为 null → 归入无标题组，组头「—」
    expect(labels.get(UNTITLED_GROUP_ID)).toBe("—");
  });

  it("组头：空标题归并到「无标题会话」，不再逐个显示 sid/conv/模型", () => {
    const groups = groupRecentRequests(
      [
        req({ seq: 1, session_id: "65051dc6-090b-4ace", session_title: null }),
        req({ seq: 2, session_id: null, session_title: null, conv: "7" }),
        req({ seq: 3, session_id: null, session_title: null, conv: null }),
      ],
      "session",
    );
    // 三条无标题行合并成一组（2026-12-13 用户「读不到的也单列一组」）
    expect(groups.length).toBe(1);
    expect(groups[0]?.id).toBe(UNTITLED_GROUP_ID);
    expect(groups[0]?.rows.length).toBe(3);
  });

  it("消歧：两个会话同标题 → 末尾各附 sid 短名（shortSessionId），组头可区分；唯一标题不附加", () => {
    const rows = [
      req({ seq: 1, session_id: "aaa11111-x", session_title: "六项交接包： ①**任务文件**" }),
      req({ seq: 2, session_id: "bbb22222-y", session_title: "六项交接包： ①**任务文件**" }),
      req({ seq: 3, session_id: "ccc33333-z", session_title: "清理回收站" }),
    ];
    const groups = groupRecentRequests(rows, "session");
    const label = (sid: string): string => groups.find((g) => g.id === `s:${sid}`)!.label;
    // 同标题的两组互不相同，且各带自己 sid 的短名（非 lnx 形态取末段 8 位）。
    expect(label("aaa11111-x")).not.toBe(label("bbb22222-y"));
    expect(label("aaa11111-x")).toBe("①任务文件 ·a11111-x");
    expect(label("bbb22222-y")).toBe("①任务文件 ·b22222-y");
    // 唯一标题不附加尾缀。
    expect(label("ccc33333-z")).toBe("清理回收站");
  });

  it("规整只影响会话模式组头；conv 模式标签仍是 #n", () => {
    const rows = [req({ seq: 1, conv: "7", session_id: "aaa1-x", session_title: "六项交接包： ①**任务文件**" })];
    expect(groupRecentRequests(rows, "conv")[0].label).toBe("#7");
  });
});
