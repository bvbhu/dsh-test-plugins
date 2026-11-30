import { afterEach, beforeEach, describe, expect, it } from "vitest";

import { openDatabase, type AsOneDatabase } from "@as-one/core/src/db/database.js";
import type { QoderCatalogModel, QoderUsage } from "@as-one/core/src/connectors/qoder-wire.js";
import { QODER_REGION_CONFIGS } from "@as-one/core/src/connectors/qoder-wire.js";

import {
  anchorLadderExpirySec,
  checkinEach,
  createQoderDomain,
  earliestPackExpirySec,
  ensureQoderProviderRow,
  estimatedAddOnExpirySec,
  healQoderWindows,
  manualExpiryFromTierRules,
  parseManualExpiryMs,
  stripMemberFromLogicalModels,
  syncSelectedRealModels,
  viewExpiresAt,
} from "./qoder.js";
import { earliestExpiryMsOf } from "@as-one/core/src/connectors/qoder-checkin-store.js";
import type { PanelContext } from "./context.js";

let db: AsOneDatabase;

beforeEach(() => {
  db = openDatabase(":memory:");
});

afterEach(() => {
  db.close();
});

/** 造一条上游目录行(只给测试关心的字段,其余按不涉及处理)。 */
function catalogModel(key: string, over: Partial<QoderCatalogModel> = {}): QoderCatalogModel {
  return {
    key,
    displayName: `name-${key}`,
    enable: true,
    isDefault: false,
    isVl: false,
    isReasoning: false,
    isFree: false,
    priceFactor: undefined,
    maxInputTokens: 200_000,
    maxContextTokens: undefined,
    maxOutputTokens: 32_000,
    raw: {},
    ...over,
  };
}

describe("qoder 勾选写库(real_model)", () => {
  it("勾上目录里的模型:建 provider 行 + real_model 行,能力字段来自目录", () => {
    const applied = syncSelectedRealModels(
      db,
      "qoder",
      [catalogModel("Qwen3.8-Max", { isVl: true, isReasoning: true, maxInputTokens: 1_000_000 })],
      new Set(["Qwen3.8-Max"]),
    );

    expect(applied).toEqual({ added: 1, kept: 0, skipped: [], removed: 0, stripped: 0 });

    const provider = db.provider.get("qoder");
    expect(provider).toBeDefined();
    expect(provider?.protocol).toBe("qoder");
    expect(provider?.base_url).toBe(QODER_REGION_CONFIGS.qoder.gateway);

    const row = db.realModel.get("qoder", "Qwen3.8-Max");
    expect(row).toBeDefined();
    expect(row?.name).toBe("name-Qwen3.8-Max");
    expect(row?.supports_vision).toBe(1);
    expect(row?.hidden).toBe(0);
    // 2026-11-08 用户定案:除 sensenova=1 / workbuddy=2 外统一 3,qoder 新行取 3。
    expect(row?.concurrency).toBe(3);
    expect(row?.max_input_tokens).toBe(1_000_000);
    expect(row?.max_output_tokens).toBe(32_000);
    // 思考模型 → supported_reasoning_efforts 留 null(不拦,交给上游)
    expect(row?.supported_reasoning_efforts).toBeNull();
  });

  it("非思考模型把 supported_reasoning_efforts 写成 \"[]\"(网关一律不传 effort)", () => {
    syncSelectedRealModels(
      db,
      "qoder",
      [catalogModel("Qwen3.8-Flash", { isReasoning: false })],
      new Set(["Qwen3.8-Flash"]),
    );
    expect(db.realModel.get("qoder", "Qwen3.8-Flash")?.supported_reasoning_efforts).toBe("[]");
  });

  it("目录里没有的 key 不瞎建,记进 skipped", () => {
    const applied = syncSelectedRealModels(
      db,
      "qoder",
      [catalogModel("known")],
      new Set(["known", "ghost"]),
    );
    expect(applied.added).toBe(1);
    expect(applied.skipped).toEqual(["ghost"]);
    expect(db.realModel.get("qoder", "ghost")).toBeUndefined();
  });

  it("取消勾选:删 real_model 行,并从逻辑模型档链里摘掉", () => {
    db.logicalModel.insert({
      name: "fast",
      strategy: "due-first",
      members: JSON.stringify([
        { provider: "qoder", model: "keep-me" },
        { provider: "qoder", model: "drop-me" },
      ]),
    });
    syncSelectedRealModels(
      db,
      "qoder",
      [catalogModel("keep-me"), catalogModel("drop-me")],
      new Set(["keep-me", "drop-me"]),
    );

    const applied = syncSelectedRealModels(db, "qoder", [], new Set(["keep-me"]));

    expect(applied.removed).toBe(1);
    expect(applied.stripped).toBe(1);
    expect(db.realModel.get("qoder", "drop-me")).toBeUndefined();
    expect(db.realModel.get("qoder", "keep-me")).toBeDefined();
    expect(JSON.parse(db.logicalModel.get("fast")!.members ?? "[]")).toEqual([
      { provider: "qoder", model: "keep-me" },
    ]);
  });

  it("已登记行的字段以库里为准(用户手改过的名字/并发不被目录覆盖)", () => {
    // real_model.provider 有外键指向 provider.id,先建行。
    ensureQoderProviderRow(db, "qoder");
    db.realModel.set({
      provider: "qoder",
      model: "Qwen3.8-Max",
      name: "我自己改的名字",
      supports_vision: 0,
      max_input_tokens: null,
      max_output_tokens: null,
      hidden: 0,
      concurrency: 4,
      supported_reasoning_efforts: null,
      reasoning_allows_off: true,
    });

    const applied = syncSelectedRealModels(
      db,
      "qoder",
      [catalogModel("Qwen3.8-Max", { name: "上游名", isVl: true } as never)],
      new Set(["Qwen3.8-Max"]),
    );

    expect(applied).toEqual({ added: 0, kept: 1, skipped: [], removed: 0, stripped: 0 });
    const row = db.realModel.get("qoder", "Qwen3.8-Max");
    expect(row?.name).toBe("我自己改的名字");
    expect(row?.concurrency).toBe(4);
    expect(row?.reasoning_allows_off).toBe(1);
    // 库里是 NULL 的字段才由目录补
    expect(row?.max_input_tokens).toBe(200_000);
  });

  it("provider 行已存在但协议不是 qoder:纠回 qoder,不动 base_url", () => {
    db.provider.insert({ id: "qoder", base_url: "https://my-proxy.example/v1", protocol: "openai" });

    ensureQoderProviderRow(db, "qoder");

    const row = db.provider.get("qoder");
    expect(row?.protocol).toBe("qoder");
    expect(row?.base_url).toBe("https://my-proxy.example/v1");
  });

  it("stripMemberFromLogicalModels 支持字符串形式的成员", () => {
    db.logicalModel.insert({
      name: "any",
      strategy: "due-first",
      members: JSON.stringify(["qoder/a", "trae/b"]),
    });
    expect(stripMemberFromLogicalModels(db, "qoder", "a")).toBe(1);
    // parseDbMembers 会把 "p/m" 串归一成 {provider, model} 对象再写回。
    expect(JSON.parse(db.logicalModel.get("any")!.members ?? "[]")).toEqual([
      { provider: "trae", model: "b" },
    ]);
  });
});

/**
 * 模型清单变更通知（用户 m08547 指向的 issue #3 原因 C；2026-11-29）。
 *
 * DSH 客户端模型选择器缓存只在收到 `llm/models-updated` / `llm/adapters-updated`
 * 时重拉。这里用最小 mock ctx 走 domain 的 qoderSetModelEnabled 全路径，断言
 * 写库成功后会经 notifyModelsUpdated 通知 'as-one'；通知抛错也不能影响保存。
 * 用「取消勾选」路径：预置 real_model 行 + 勾选偏好，不接上游目录/网络。
 */
describe("qoder 勾选写库后通知 DSH 模型选择器刷新(issue #3 原因 C)", () => {
  function seedSelectedRow(): void {
    ensureQoderProviderRow(db, "qoder");
    db.realModel.set({
      provider: "qoder",
      model: "m1",
      name: null,
      supports_vision: 0,
      max_input_tokens: null,
      max_output_tokens: null,
      hidden: 0,
      concurrency: 3,
    });
    db.setting.set("qoder.models", JSON.stringify({ version: 1, selected: { qoder: ["m1"] } }));
  }

  function mockCtx(notify?: (provider: string) => void): {
    ctx: PanelContext;
    notifies: string[];
    synced: () => number;
  } {
    const notifies: string[] = [];
    let syncCount = 0;
    const ctx = {
      db,
      accountOverlay: new Map<string, boolean>(),
      vault: { list: async () => [] },
      scheduler: { invalidate: () => undefined },
      syncRegistry: () => { syncCount += 1; },
      notifyModelsUpdated: notify ?? ((provider: string) => { notifies.push(provider); }),
    } as unknown as PanelContext;
    return { ctx, notifies, synced: () => syncCount };
  }

  it("applySelectionToDb 落库成功后通知 notifyModelsUpdated('as-one')", async () => {
    seedSelectedRow();
    const { ctx, notifies, synced } = mockCtx();

    const result = await createQoderDomain(ctx).methods.qoderSetModelEnabled("qoder", "m1", false);

    expect(result.ok).toBe(true);
    expect(db.realModel.get("qoder", "m1")).toBeUndefined(); // 取消勾选确实落库了
    expect(synced()).toBe(1); // syncRegistry 之后才通知
    expect(notifies).toEqual(["as-one"]);
    // 通知只发模型清单刷新事件，不改勾选偏好之外的路由拓扑：偏好按取消结果写回。
    expect(JSON.parse(db.setting.get("qoder.models")?.v ?? "{}").selected.qoder).toEqual([]);
  });

  it("通知回调抛错不影响保存结果(try/catch 兜底)", async () => {
    seedSelectedRow();
    const { ctx, synced } = mockCtx(() => { throw new Error("emit failed"); });

    const result = await createQoderDomain(ctx).methods.qoderSetModelEnabled("qoder", "m1", false);

    expect(result.ok).toBe(true);
    expect(db.realModel.get("qoder", "m1")).toBeUndefined();
    expect(synced()).toBe(1);
    expect(JSON.parse(db.setting.get("qoder.models")?.v ?? "{}").selected.qoder).toEqual([]);
  });
});

/**
 * 上下文窗口自愈 —— 旧版同步把上游「默认档」写进库,而 `??` 链让旧值永远压住
 * 后面的「最大档」候选,于是那次「取最大档」的修复对已登记行从不生效。
 * 实测 qfmodel 卡在 180000(默认档)而上游同模型有 1M 档,连带把 auto 逻辑模型
 * 的窗口(取各成员最小值)也压成 180000 —— 用户看到的「auto 只有 180k」。
 */
describe("qoder 上下文窗口自愈(默认档残留)", () => {
  const TIERS = { maxInputTokens: 180_000, maxContextTokens: 1_000_000 };

  /** 只写测试关心的字段,其余按 real_model 的常规缺省填满。 */
  function seed(model: string, maxInputTokens: number | null): void {
    // real_model 对 provider 有外键,先把 provider 行建出来。
    ensureQoderProviderRow(db, "qoder");
    db.realModel.set({
      provider: "qoder",
      model,
      name: null,
      supports_vision: 0,
      max_input_tokens: maxInputTokens,
      max_output_tokens: null,
      hidden: 0,
      concurrency: 1,
    });
  }

  it("库里是上游默认档 + 上游有更大档 → 升级到最大档", () => {
    seed("qfmodel", 180_000);
    const healed = healQoderWindows(db, "qoder", [catalogModel("qfmodel", TIERS)]);
    expect(healed).toBe(1);
    expect(db.realModel.get("qoder", "qfmodel")?.max_input_tokens).toBe(1_000_000);
  });

  it("用户手改过的其它值原样保留(不被误覆盖)", () => {
    seed("qfmodel", 500_000);
    const healed = healQoderWindows(db, "qoder", [catalogModel("qfmodel", TIERS)]);
    expect(healed).toBe(0);
    expect(db.realModel.get("qoder", "qfmodel")?.max_input_tokens).toBe(500_000);
  });

  it("上游没有更大档时不升级(没有可比的最大档)", () => {
    seed("qfmodel", 200_000);
    const healed = healQoderWindows(db, "qoder", [
      catalogModel("qfmodel", { maxInputTokens: 200_000, maxContextTokens: undefined }),
    ]);
    expect(healed).toBe(0);
    expect(db.realModel.get("qoder", "qfmodel")?.max_input_tokens).toBe(200_000);
  });

  it("库里为 NULL → 补上游最大档", () => {
    seed("qfmodel", null);
    const healed = healQoderWindows(db, "qoder", [catalogModel("qfmodel", TIERS)]);
    expect(healed).toBe(1);
    expect(db.realModel.get("qoder", "qfmodel")?.max_input_tokens).toBe(1_000_000);
  });

  it("目录里没有该 key → 不动", () => {
    seed("gone", 180_000);
    const healed = healQoderWindows(db, "qoder", []);
    expect(healed).toBe(0);
    expect(db.realModel.get("qoder", "gone")?.max_input_tokens).toBe(180_000);
  });
});

describe("qoder 多账号签到(checkinEach)", () => {
  const targets = [
    { name: "a", pat: "pt-a" },
    { name: "b", pat: "pt-b" },
    { name: "c", pat: "pt-c" },
  ];

  it("整个账号池逐个签:可领的正常领,已领的如实标 already-claimed", async () => {
    const seen: string[] = [];
    const rows = await checkinEach("qoder", targets, async (pat) => {
      seen.push(pat);
      if (pat === "pt-b") return { status: "already-claimed", nextRefreshAtMs: 1_793_584_740_000 };
      return { status: "claimed", amount: 100, validityDays: 30, nextRefreshAtMs: 1_793_584_740_000 };
    });

    // 关键:三个账号都打了一遍(以前只签第一个)
    expect(seen).toEqual(["pt-a", "pt-b", "pt-c"]);
    expect(rows.map((r) => [r.account, r.status])).toEqual([
      ["a", "claimed"],
      ["b", "already-claimed"],
      ["c", "claimed"],
    ]);
    expect(rows[0]?.amount).toBe(100);
    expect(rows[0]?.validityDays).toBe(30);
    expect(rows[0]?.message).toContain("100 Credits");
    expect(rows[1]?.amount).toBeNull();
    expect(rows[1]?.message).toBe("今日已领取");
  });

  it("一个账号抛错不拖累后面的账号(失败只记在它自己那条上)", async () => {
    const rows = await checkinEach("qoder", targets, async (pat) => {
      if (pat === "pt-a") throw new Error("凭据已过期");
      return { status: "claimed", amount: 100, validityDays: 30, nextRefreshAtMs: undefined };
    });

    expect(rows).toHaveLength(3);
    expect(rows[0]).toMatchObject({ account: "a", status: "unavailable", message: "凭据已过期" });
    expect(rows[1]).toMatchObject({ account: "b", status: "claimed" });
    expect(rows[2]).toMatchObject({ account: "c", status: "claimed" });
  });

  it("上游说没活动 → unavailable，明确是账号没活动而非设备限制", async () => {
    const rows = await checkinEach("qoder", [targets[0]!], async () => ({
      status: "unavailable",
      message: "上游今日没有下发可领取的签到活动",
    }));
    expect(rows[0]).toMatchObject({
      account: "a",
      status: "unavailable",
      message: "该账号当前没有签到活动（上游未下发，非设备限制）",
    });
  });

  it("amount 缺失写成 null(页面渲染「—」,不写成 0)", async () => {
    const rows = await checkinEach("qoder", [targets[0]!], async () => ({
      status: "claimed",
      amount: undefined,
      validityDays: undefined,
      nextRefreshAtMs: undefined,
    }));
    expect(rows[0]).toMatchObject({ status: "claimed", amount: null, validityDays: null, nextRefreshAtMs: null });
    expect(rows[0]?.message).toBe("已领取");
  });

  it("没有可用账号时不做任何上游请求", async () => {
    let called = 0;
    const rows = await checkinEach("qoder", [], async () => {
      called += 1;
      return { status: "claimed", amount: 1, validityDays: 1, nextRefreshAtMs: undefined };
    });
    expect(rows).toEqual([]);
    expect(called).toBe(0);
  });
});

describe("签到积分「参考到期」估算(estimatedAddOnExpirySec / viewExpiresAt)", () => {
  // 固定 now:本地 2026-11-05 12:00:00(无时区后缀 → 按运行环境本地时区解析,与实现一致)
  const NOW = new Date(2026, 10, 5, 12, 0, 0, 0).getTime(); // 2026-11-05 12:00 本地
  const DAY = 86400;

  it("387 分(4 笔,100×3+87) → 最早一笔 27 天后(2026-12-02)", () => {
    const sec = estimatedAddOnExpirySec(387, NOW)!;
    const d = new Date(sec * 1000);
    // NOW 本地 2026-11-05 → 27 天后 = 2026-12-02
    expect(d.getFullYear()).toBe(2026);
    expect(d.getMonth()).toBe(11); // 12 月(0-based)
    expect(d.getDate()).toBe(2);
  });

  it("阶梯边界:每满一档 100 分,最早到期天数 -1", () => {
    const day = (sec: number): string => {
      const d = new Date(sec * 1000);
      return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    };
    const dayOf = (plusDays: number): string => {
      const d = new Date(2026, 10, 5); // 本地 2026-11-05
      d.setDate(d.getDate() + plusDays);
      return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
    };

    // 1 笔(≤100)→ 30 天后 = 12-05
    expect(day(estimatedAddOnExpirySec(100, NOW)!)).toBe(dayOf(30));
    // 2 笔(101..200)→ 29 天后 = 12-04
    expect(day(estimatedAddOnExpirySec(200, NOW)!)).toBe(dayOf(29));
    // 3 笔(201..300)→ 28 天后 = 12-03
    expect(day(estimatedAddOnExpirySec(300, NOW)!)).toBe(dayOf(28));
    // 4 笔(301..400)→ 27 天后 = 12-02
    expect(day(estimatedAddOnExpirySec(400, NOW)!)).toBe(dayOf(27));
    // 30 笔(2901..3000)→ 1 天后
    expect(day(estimatedAddOnExpirySec(3000, NOW)!)).toBe(dayOf(1));
  });

  it("remaining ≤0 或缺失 → null(不虚报)", () => {
    expect(estimatedAddOnExpirySec(0, NOW)).toBeNull();
    expect(estimatedAddOnExpirySec(-5, NOW)).toBeNull();
    expect(estimatedAddOnExpirySec(null, NOW)).toBeNull();
    expect(estimatedAddOnExpirySec(undefined, NOW)).toBeNull();
  });

  it("viewExpiresAt:只看签到积分估算,不用套餐 expiresAt(套餐有值也忽略)", () => {
    // userQuota 有余额、expiresAt 也给 —— 但按定案只返回 addOn 的估算。
    // 该用例造 addOn 存在 → 返回估算值,证明没用套餐值(估算≠1790…套餐值)。
    const sec = viewExpiresAt(
      { userQuota: { total: 300, used: 100, remaining: 200, percentage: 0.33 }, addOnQuota: { total: 700, used: 313, remaining: 387, percentage: 0.45 }, expiresAt: 1_800_000_000 } as never,
      NOW,
    );
    expect(sec).toBe(anchorLadderExpirySec(387, NOW));
    expect(sec).not.toBe(1_800_000_000);
  });

  it("viewExpiresAt:addOn 无余额 → 回退上游套餐 expiresAt(用户 m11099 定案)", () => {
    const sec = viewExpiresAt(
      { userQuota: { total: 300, used: 100, remaining: 200, percentage: 0.33 }, addOnQuota: { total: 0, used: 0, remaining: 0, percentage: 0 }, expiresAt: 1_800_000_000 } as never,
      NOW,
    );
    expect(sec).toBe(1_800_000_000);
  });

  it("viewExpiresAt:addOn 缺失 → null", () => {
    const sec = viewExpiresAt(
      { userQuota: { total: 300, used: 100, remaining: 200, percentage: 0.33 } } as never,
      NOW,
    );
    expect(sec).toBeNull();
  });
});

describe("viewExpiresAt 锚点倒序补丁优先（用户 m10311，2026-11-30）", () => {
  const DAY_MS = 86_400_000;
  // 本地 2026-11-30 12:00；默认锚点 2026-12-18 00:00（UTC+8）
  const NOW2 = new Date(2026, 10, 30, 12, 0, 0, 0).getTime();
  const usage = {
    addOnQuota: { total: 1800, used: 700, remaining: 1100, percentage: 0.61 },
  } as unknown as QoderUsage;

  it("remaining=1100 → n=11 → 最早 = 12/18 − 10 天 = 2026-12-08（用户样例）", () => {
    expect(anchorLadderExpirySec(1100, NOW2)).toBe(1_796_659_200); // 2026-12-08 00:00 UTC+8
    expect(viewExpiresAt(usage, NOW2)).toBe(1_796_659_200);
  });

  it("remaining=1800 → n=18 → 最早 = 12/18 − 17 天 = 2026-12-01（落在 12/01~02 区间）", () => {
    expect(anchorLadderExpirySec(1800, NOW2)).toBe(1_796_054_400); // 2026-12-01 00:00 UTC+8
  });

  it("remaining=0 / null / undefined → null（无未用尽包）", () => {
    expect(anchorLadderExpirySec(0, NOW2)).toBeNull();
    expect(anchorLadderExpirySec(-5, NOW2)).toBeNull();
    expect(anchorLadderExpirySec(null, NOW2)).toBeNull();
    expect(anchorLadderExpirySec(undefined, NOW2)).toBeNull();
    expect(viewExpiresAt({ ...usage, addOnQuota: { ...usage.addOnQuota!, remaining: 0 } }, NOW2)).toBeNull();
  });

  it("流水推导锚点：最新一笔领取 11-18 → 锚点 12/18，1100 → 12/08（锚点不写死）", () => {
    const ledger = [{ claimed_at_ms: new Date(2026, 10, 18, 9, 0, 0, 0).getTime(), credit: 100, validity_days: 30 }];
    // 最新一笔到期 = 11-18 + 30 = 12-18 09:00；n=11 → 最早 12-08 09:00
    expect(anchorLadderExpirySec(1100, NOW2, ledger)).toBe(1_796_691_600);
  });

  it("流水里最新一笔更晚 → 锚点跟着走（11-20 领 → 锚点 12-20，1100 → 12-10）", () => {
    const ledger = [{ claimed_at_ms: new Date(2026, 10, 20, 9, 0, 0, 0).getTime(), credit: 100, validity_days: 30 }];
    expect(anchorLadderExpirySec(1100, NOW2, ledger)).toBe(1_796_864_400); // 2026-12-10 09:00 UTC+8
  });

  it("非整包 remaining（1150 → n=12）按 ceil 取包数", () => {
    expect(anchorLadderExpirySec(1150, NOW2)).toBe(1_796_572_800); // 12-18 − 11 天 = 12-07
  });
});

describe("viewExpiresAt 签到流水兜底（锚点补丁之下）", () => {
  const DAY_MS = 86_400_000;
  const NOW = new Date(2026, 10, 5, 12, 0, 0, 0).getTime(); // 与上一 describe 同口径
  // 池里 2 笔（remaining=200）：5 天前领的 + 3 天前领的（中间断过 1 天）
  const interrupted = [
    { claimed_at_ms: NOW - 5 * DAY_MS, credit: 100, validity_days: 30 },
    { claimed_at_ms: NOW - 3 * DAY_MS, credit: 100, validity_days: 30 },
  ];
  const usage = {
    addOnQuota: { total: 200, used: 0, remaining: 200, percentage: 1 },
  } as never;

  it("锚点补丁优先：中断流水按最新一笔锚定（26 天后），流水最早值(25 天)让位", () => {
    // 锚点 = 最新一笔(NOW-3d)+30 = NOW+27d；n=2 → 最早 = NOW+26d
    const sec = viewExpiresAt(usage, NOW, interrupted)!;
    expect(sec * 1000).toBe(NOW + 26 * DAY_MS);
    // 反证：旧流水口径（earliestExpiryMsOf）给 NOW+25d；锚点补丁口径为 26d
    expect(earliestExpiryMsOf(interrupted, NOW)!).toBe(NOW + 25 * DAY_MS);
  });

  it("无流水 → 锚点补丁用默认锚点 12/18（n=2 → 12/17），不再直接走阶梯", () => {
    expect(viewExpiresAt(usage, NOW, null)).toBe(anchorLadderExpirySec(200, NOW));
    expect(viewExpiresAt(usage, NOW, undefined)).toBe(anchorLadderExpirySec(200, NOW));
    expect(viewExpiresAt(usage, NOW, null)!).toBe(1_797_436_800); // 2026-12-17 00:00 UTC+8
  });

  it("流水全过期 → 无锚点证据，用默认锚点（remaining>0 时不虚报 null）", () => {
    const allExpired = [{ claimed_at_ms: NOW - 31 * DAY_MS, credit: 100, validity_days: 30 }];
    expect(viewExpiresAt(usage, NOW, allExpired)).toBe(anchorLadderExpirySec(200, NOW, allExpired));
  });

  it("连续签到场景：锚点补丁与流水口径一致（28 天后）", () => {
    // 连续 2 笔（remaining=200 → n=2）：最新 NOW-1d 领的，锚点 = NOW+29d
    const continuous = [
      { claimed_at_ms: NOW - 2 * DAY_MS, credit: 100, validity_days: 30 },
      { claimed_at_ms: NOW - 1 * DAY_MS, credit: 100, validity_days: 30 },
    ];
    // 锚点补丁：NOW+29d − 1d = NOW+28d；流水最早值：NOW-2d+30d = NOW+28d，一致
    expect(viewExpiresAt(usage, NOW, continuous)! * 1000).toBe(NOW + 28 * DAY_MS);
    expect(earliestExpiryMsOf(continuous, NOW)!).toBe(NOW + 28 * DAY_MS);
  });
});

describe("viewExpiresAt 暂时优先级：临时补丁压过上游明细（用户 m05404，2026-12-01）", () => {
  const DAY_MS = 86_400_000;
  // 本地 2026-11-30 12:00；阶梯外推 11 笔会算成 31−11=20 天后 = 12-20
  const NOW2 = new Date(2026, 10, 30, 12, 0, 0, 0).getTime();
  const usage = {
    addOnQuota: { total: 1800, used: 700, remaining: 1100, percentage: 0.61 },
  } as unknown as QoderUsage;
  // 18 包：12/18…12/03（12/13 缺口、同日多笔），后 7 包已 0 credits
  const packs = [
    { credits: 100, expiresAtSec: 1_795_760_000 }, // 2026-12-03 —— 最早未用尽
    { credits: 100, expiresAtSec: 1_795_846_400 }, // 12-07
    { credits: 0, expiresAtSec: 1_795_932_800 }, // 已用尽，不参与
    { credits: 100, expiresAtSec: 1_796_870_400 }, // 12-18
  ];

  it("暂时口径：无手动值时临时补丁压过真实明细（12/20，而非 12/03）", () => {
    expect(earliestPackExpirySec(packs)).toBe(1_795_760_000);
    // 临时补丁优先于上游明细（用户 m05404 暂时定案；移除补丁后明细升回）
    expect(viewExpiresAt({ ...usage, addOnPacks: packs }, NOW2)).toBe(
      anchorLadderExpirySec(1100, NOW2),
    );
    // 反证：阶梯口径（无明细）会算成 20 天后 —— 补丁正是对齐它的口径
    expect(estimatedAddOnExpirySec(1100, NOW2)!).toBe(Math.floor(NOW2 / 1000) + 20 * 86400);
  });

  it("全用尽但 addOn 仍有余额（积分另有来源）→ 明细给不出，回退锚点补丁", () => {
    const allUsed = [
      { credits: 0, expiresAtSec: 1_795_760_000 },
      { credits: 0, expiresAtSec: 1_796_870_400 },
    ];
    expect(earliestPackExpirySec(allUsed)).toBeNull();
    expect(viewExpiresAt({ ...usage, addOnPacks: allUsed }, NOW2)).toBe(
      anchorLadderExpirySec(1100, NOW2),
    );
  });

  it("明细存在但无到期日 → 无法排序，回退锚点补丁（流水锚点优先）", () => {
    const noDates = [{ credits: 100, expiresAtSec: undefined }];
    const ledger = [{ claimed_at_ms: NOW2 - 5 * DAY_MS, credit: 100, validity_days: 30 }];
    // 流水锚点 = NOW2-5d+30d = NOW2+25d；n=11 → 最早 = NOW2+15d
    expect(viewExpiresAt({ ...usage, addOnPacks: noDates }, NOW2, ledger)! * 1000).toBe(
      NOW2 + 15 * DAY_MS,
    );
  });

  it("无明细 → 锚点补丁（默认锚点 12/18，1100 → 12/08），阶梯仅作更低兜底", () => {
    expect(viewExpiresAt(usage, NOW2, null)).toBe(anchorLadderExpirySec(1100, NOW2));
    expect(viewExpiresAt(usage, NOW2, undefined)).toBe(anchorLadderExpirySec(1100, NOW2));
    expect(viewExpiresAt(usage, NOW2, null)).toBe(1_796_659_200);
  });
});

describe("viewExpiresAt 积分用尽回退链（用户 m11099，2026-11-30）", () => {
  const NOW = new Date(2026, 10, 30, 12, 0, 0, 0).getTime();
  const exhausted = {
    addOnQuota: { total: 100, used: 100, remaining: 0, percentage: 0 },
    expiresAt: 1_800_000_000,
  } as unknown as QoderUsage;
  const manualMs = new Date(2027, 0, 1, 8, 30, 0, 0).getTime();

  it("手动配置优先于上游套餐 expiresAt", () => {
    expect(viewExpiresAt(exhausted, NOW, null, manualMs)).toBe(Math.floor(manualMs / 1000));
  });

  it("无手动值时回退上游套餐 expiresAt", () => {
    expect(viewExpiresAt(exhausted, NOW, null, null)).toBe(1_800_000_000);
    expect(viewExpiresAt(exhausted, NOW, null, undefined)).toBe(1_800_000_000);
  });

  it("手动值与套餐 expiresAt 都没有 → null", () => {
    expect(viewExpiresAt({ ...exhausted, expiresAt: undefined }, NOW, null, null)).toBeNull();
  });

  it("手动值优先于锚点补丁（用户 m11099 2026-12-01 修正策略）", () => {
    const withCredits = {
      addOnQuota: { total: 1800, used: 700, remaining: 1100, percentage: 0.61 },
    } as unknown as QoderUsage;
    expect(viewExpiresAt(withCredits, NOW, null, manualMs)).toBe(Math.floor(manualMs / 1000));
  });

  it("手动值优先于上游资源包明细（用户 m05404 暂时优先级）", () => {
    const withPacks = {
      addOnQuota: { total: 1800, used: 700, remaining: 1100, percentage: 0.61 },
      addOnPacks: [{ credits: 100, expiresAtSec: 1_795_760_000 }],
    } as unknown as QoderUsage;
    expect(viewExpiresAt(withPacks, NOW, null, manualMs)).toBe(Math.floor(manualMs / 1000));
  });

  it("解析函数：合法两种格式；空/非法按未设置", () => {
    expect(parseManualExpiryMs("2027-01-01")).toBe(
      new Date(2027, 0, 1, 0, 0, 0, 0).getTime(),
    );
    expect(parseManualExpiryMs("2027-01-01 08:30")).toBe(manualMs);
    expect(parseManualExpiryMs("")).toBeNull();
    expect(parseManualExpiryMs("   ")).toBeNull();
    expect(parseManualExpiryMs("2027-13-01")).toBeNull();
    expect(parseManualExpiryMs("2027-01-32")).toBeNull();
    expect(parseManualExpiryMs("2027/01/01")).toBeNull();
    expect(parseManualExpiryMs(null)).toBeNull();
    expect(parseManualExpiryMs(undefined)).toBeNull();
  });
});

describe("manualExpiryFromTierRules 复用 P2 规则（用户 m05365，2026-12-01）", () => {
  const manualMs = new Date(2027, 0, 1, 8, 30, 0, 0).getTime();

  it("provider=qoder 的规则到期日即手动到期；其它 provider 忽略", () => {
    const raw = JSON.stringify([
      { provider: "trae", model: "x", expires_at: "2026-12-03" },
      { provider: "qoder", model: "", expires_at: "2027-01-01" },
    ]);
    expect(manualExpiryFromTierRules(raw)).toBe(new Date(2027, 0, 1).getTime());
  });

  it("取第一条带合法到期日的 qoder 规则；无到期日的跳过", () => {
    const raw = JSON.stringify([
      { provider: "qoder", model: "a" },
      { provider: "qoder", model: "b", expires_at: "2027-01-01 08:30" },
      { provider: "qoder", model: "c", expires_at: "2027-02-01" },
    ]);
    expect(manualExpiryFromTierRules(raw)).toBe(manualMs);
  });

  it("没有 qoder 规则 / 空串 / 坏 JSON / 非数组 → null（按未配置）", () => {
    expect(manualExpiryFromTierRules("")).toBeNull();
    expect(manualExpiryFromTierRules(null)).toBeNull();
    expect(manualExpiryFromTierRules("not json")).toBeNull();
    expect(manualExpiryFromTierRules(JSON.stringify({ provider: "qoder" }))).toBeNull();
    expect(
      manualExpiryFromTierRules(JSON.stringify([{ provider: "qoder", expires_at: "bad" }])),
    ).toBeNull();
    expect(manualExpiryFromTierRules(JSON.stringify([{ provider: "trae" }]))).toBeNull();
  });
});
