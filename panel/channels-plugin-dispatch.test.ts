/**
 * 插件渠道的三处派发点（2026-12-14，channel 试点的最后一块）。
 *
 * 覆盖任务书 `docs/plugin-channel-dispatch-task.md` 要求的五类：
 *   ① 插件渠道 `chQuotaFetch` → QuotaSnapshot（expires_at / remaining 映射）
 *   ② 插件渠道 `chCatalogFetch` → 目录（逐模型方言字段）
 *   ③ 插件**未配置** → 回落原生（断言与改动前一致）
 *   ④ 原生渠道回归：trae / workbuddy / sensenova 三家 quota 结果不变
 *   ⑤ 插件渠道签到 status / claim（假 `auth.checkin`）
 *
 * 纪律：零真实网络（探针全部 vi.mock 或走 127.0.0.1:9），零真实插件
 * （`pluginAuth` / `pluginChannelOf` 是本地假实现）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

const state = vi.hoisted(() => ({
  traeCalled: 0,
  workbuddyCalled: 0,
  /** minimax 探针替身：本轮要抛的错（null = 回默认成功快照）。 */
  minimaxQuotaError: null as Error | null,
}));

vi.mock("@as-one/core/src/collector/quota.js", async (importOriginal) => {
  const actual = await importOriginal<Record<string, unknown>>();
  return {
    ...actual,
    probe_trae_quota: async () => {
      state.traeCalled += 1;
      return {
        credentialKey: "trae/u",
        remaining: 111,
        limit: 222,
        expires_at: 1_900_000_000,
        fetched_at: 1_800_000_000,
        packs: [],
        error: null,
      };
    },
    probe_workbuddy_quota: async () => {
      state.workbuddyCalled += 1;
      return {
        credentialKey: "workbuddy/u",
        remaining: 7,
        limit: 30,
        expires_at: null,
        fetched_at: 1_800_000_001,
        packs: [],
        error: null,
      };
    },
    // minimax 原生探针（task-25）：每轮打 membership，快照带回 op_group_id ——
    // chQuotaFetch 的原生分支据此把 raw.opGroupId 回填写进历史座位（判重链
    // 第 1 级只认 raw.opGroupId，历史行没有它 ⇒ 同账号重登堆 #N）。
    probe_minimax_quota: async () => {
      if (state.minimaxQuotaError) throw state.minimaxQuotaError;
      return {
        credentialKey: "minimax/u",
        remaining: 4736.295,
        limit: null,
        expires_at: null,
        fetched_at: 1_800_000_000,
        packs: [],
        error: null,
        opGroupId: "2113583107994030795",
      };
    },
  };
});

import { QuotaHub } from "@as-one/core/src/datahub/quota.js";
import { beijingDayEndSecondsOf, SCHEDULER_DAY_END_PROVIDERS } from "./channels-sync.js";
import { SCHEDULER_DAY_END_PROVIDERS as HUB_DAY_END_PROVIDERS } from "@as-one/core/src/datahub/quota.js";
import { NO_CATALOG_CAPABILITY } from "@as-one/core/src/plugin-protocol/login.js";
import { fetch_codearts_catalog } from "@as-one/core/src/collector/catalog.js";
import type { PanelContext } from "./context.js";
import { createChannelsSyncDomain } from "./channels-sync.js";
import { createChannelsDomain } from "./channels.js";

/** 插件 provider id → 绑定的假实现（模拟 setup.ts 的 pluginChannelOf）。 */
function makeCtx(options: {
  binding?: { pluginProvider: string; vendor: string };
  pluginAuth?: PanelContext["pluginAuth"];
}): PanelContext {
  return {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined },
      credential: { get: async () => null },
    },
    registry: {
      getProvider: () => ({ protocol: "plugin", baseUrl: "http://127.0.0.1:9" }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    vault: { get: async () => null, list: async () => [] },
    scheduler: { invalidate: () => {} },
    ...(options.binding ? { pluginChannelOf: () => options.binding } : {}),
    ...(options.pluginAuth ? { pluginAuth: options.pluginAuth } : {}),
  } as unknown as PanelContext;
}

function makeSync(ctx: PanelContext) {
  return createChannelsSyncDomain(ctx, {
    stripMemberFromLogicalModels: () => 0,
    chQuotaCache: new QuotaHub(),
    chQuotaGate: new Map<string, number>(),
    chQuotaInflight: new Map(),
  });
}

const pluginAuthWith = (over: Partial<NonNullable<PanelContext["pluginAuth"]>>): NonNullable<PanelContext["pluginAuth"]> =>
  ({
    pluginMethods: async () => ({ ok: false }),
    pluginLogin: async () => ({ ok: false }),
    pluginLoginCallback: async () => ({ ok: false }),
    pluginLoginCancel: async () => ({ ok: false }),
    pluginModels: async () => ({ ok: false }),
    pluginUsage: async () => ({ ok: false }),
    pluginAction: async () => ({ ok: false }),
    pluginReload: async () => ({ ok: false }),
    pluginCheckin: async () => ({ ok: true, supported: false }),
    ...over,
  }) as NonNullable<PanelContext["pluginAuth"]>;

describe("① 插件渠道 chQuotaFetch → QuotaSnapshot", () => {
  it("auth.usage 的窗口按 quotaSnapshotOf 映射（amount=已用 ⇒ remaining=limit-amount / 最早到期）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "minimax-code", vendor: "minimax" },
        pluginAuth: pluginAuthWith({
          pluginUsage: async (providerId) => ({
            ok: true,
            providerId,
            // magpie 契约：amount = 已用、limit = 总量（2026-12-23 修）。
            windows: [
              { name: "5h", used: 75, amount: 750, limit: 1000, unit: "req", resetsAt: 1_900_000_000_000 },
              { name: "7d", used: 10, amount: 900, limit: 1000, unit: "req", resetsAt: 1_950_000_000_000 },
            ],
          }),
        }),
      }),
    );
    const snap = await sync.chQuotaFetch("minimax-code", "u");
    expect(snap).not.toBeNull();
    expect(snap).toMatchObject({
      // 账号标识跟**插件 provider id** 走（凭据作用域），不是 vendorId `minimax`。
      credentialKey: "minimax-code/u",
      // (1000-750) + (1000-900) = 350（magpie 契约 amount=已用）。
      remaining: 350,
      limit: 2000,
      expires_at: 1_900_000_000,
      packs: [],
      error: null,
    });
  });

  it("只有百分比时折算 0-100（via quotaSnapshotOf 同口径）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "minimax-code", vendor: "minimax" },
        pluginAuth: pluginAuthWith({
          pluginUsage: async () => ({ ok: true, windows: [{ name: "plan", used: 70 }] }),
        }),
      }),
    );
    const snap = await sync.chQuotaFetch("minimax-code", "u");
    expect(snap).toMatchObject({ remaining: 30, limit: 100, expires_at: null });
  });

  it("插件 usage 报错时如实记 error，不伪造数字", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "astudio", vendor: "astudio" },
        pluginAuth: pluginAuthWith({
          pluginUsage: async () => ({ ok: false, error: "登录已失效" }),
        }),
      }),
    );
    const snap = await sync.chQuotaFetch("astudio", "u");
    expect(snap).toMatchObject({ remaining: null, limit: null, error: "登录已失效" });
  });

  it("插件自报 error（ok:true 但读不全）也带进快照", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "workbuddy", vendor: "workbuddy" },
        pluginAuth: pluginAuthWith({
          pluginUsage: async () => ({ ok: true, windows: [], error: "额度接口超时" }),
        }),
      }),
    );
    const snap = await sync.chQuotaFetch("workbuddy", "u");
    expect(snap?.error).toBe("额度接口超时");
  });

  // ── 2026-12-16 用户报「MiniMax 7565 未采集」───────────────────────────────
  // 实测：7565 的 refresh_token 已被上游作废（HTTP 400 invalid），探测 401 失败。
  // 但插件分支的**失败快照没写进 chQuotaCache**（原生分支无论成败都写）⇒ 总览页
  // 读不到该账号 ⇒ `left: null` ⇒ 显示「未采集」。用户看到像「没探过」，
  // 实际是「探了、失败了」，失败原因（需重新授权）完全看不见。
  // ─────────────────────────────────────────────────────────────────────────

  it("插件 usage 失败也要写缓存（否则总览显示「未采集」而不是失败原因）", async () => {
    const cache = new QuotaHub();
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax", vendor: "minimax" },
      pluginAuth: pluginAuthWith({
        pluginUsage: async () => ({
          ok: false,
          error: "minimax credit 鉴权失败(HTTP 401):凭据可能已过期",
        }),
      }),
    });
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    const snap = await sync.chQuotaFetch("minimax", "7565");
    expect(snap).toMatchObject({ remaining: null, error: "minimax credit 鉴权失败(HTTP 401):凭据可能已过期" });
    // ⚠️ 关键：失败快照进了缓存 ⇒ 总览页能读到 error（而不是「未采集」）。
    const cached = cache.get("minimax/7565");
    expect(cached).toBeDefined();
    expect(cached?.snapshot.error).toContain("401");
    expect(cached?.snapshot.remaining).toBeNull();
  });

  it("插件 usage 抛异常也要写缓存（同口径）", async () => {
    const cache = new QuotaHub();
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax", vendor: "minimax" },
      pluginAuth: pluginAuthWith({
        pluginUsage: async () => {
          throw new Error("插件钩子炸了");
        },
      }),
    });
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    const snap = await sync.chQuotaFetch("minimax", "7565");
    expect(snap?.error).toContain("插件钩子炸了");
    expect(cache.get("minimax/7565")?.snapshot.error).toContain("插件钩子炸了");
  });

  // ── task-9（2026-12-18）：死号标记跳过探测 ──────────────────────────────────
  // 续期被上游确定拒绝（invalid_grant）后，minimax-renew 会把 raw.signIn =
  // "expired" 写进凭据行（结论）。这里锁死：额度探测读到该标记**不再打上游**
  // —— 直接回「需重新授权」失败快照并写缓存（面板看得见原因），而不是反复撞
  // 401。重新授权（设备码登录就地覆盖）会清掉标记，探测自然恢复。
  it("死号（raw.signIn=expired）跳过探测：不打 pluginUsage，回「需重新授权」快照", async () => {
    const cache = new QuotaHub();
    let usageCalled = false;
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax", vendor: "minimax" },
      pluginAuth: pluginAuthWith({
        pluginUsage: async () => {
          usageCalled = true;
          return { ok: true, windows: [{ name: "额度", used: 0, amount: 100 }] };
        },
      }),
    });
    // vault.get 回「带 expired 标记的凭据行」（领域形态，raw 已解析成对象）。
    (ctx as { vault: { get: unknown } }).vault.get = async () => ({
      provider: "minimax",
      username: "7565",
      secret: "mmoat_dead",
      refreshSecret: "rt_dead",
      expiresAt: null,
      raw: { region: "cn", kind: "oauth", signIn: "expired" },
    });
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    const snap = await sync.chQuotaFetch("minimax", "7565");
    expect(usageCalled).toBe(false); // 没打上游
    expect(snap).not.toBeNull();
    expect(snap?.error).toContain("重新授权");
    expect(snap?.remaining).toBeNull();
    // 失败快照进缓存（面板看得见原因，不是「未采集」）。
    expect(cache.get("minimax/7565")?.snapshot.error).toContain("重新授权");
  });

  it("两个号各探一次：一个成功一个失败，缓存里两个号都在（互不拖累）", async () => {
    const cache = new QuotaHub();
    const calls: string[] = [];
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax", vendor: "minimax" },
      pluginAuth: pluginAuthWith({
        pluginUsage: async (_providerId, account) => {
          calls.push(account ?? "");
          if (account === "1118") {
            return {
              ok: true,
              windows: [{ name: "额度", used: null, amount: 4635.19, resetsAt: 1_799_251_200_000 }],
            };
          }
          return { ok: false, error: "minimax credit 鉴权失败(HTTP 401):凭据可能已过期" };
        },
      }),
    });
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    const a = await sync.chQuotaFetch("minimax", "1118");
    const b = await sync.chQuotaFetch("minimax", "7565");
    expect(calls).toEqual(["1118", "7565"]);
    expect(a?.remaining).toBeCloseTo(4635.19, 2);
    expect(a?.error).toBeNull();
    expect(b?.remaining).toBeNull();
    expect(b?.error).toContain("401");
    // ⚠️ 两个号都在缓存里：失败的号不能被成功的号「覆盖掉」成缺席。
    expect(cache.get("minimax/1118")?.snapshot.remaining).toBeCloseTo(4635.19, 2);
    expect(cache.get("minimax/7565")?.snapshot.error).toContain("401");
  });
});

// ── task-25（2026-12-19 用户实测「修了判重仍重复出座位」）：原生 minimax 探测回填 ──
//
// 判重链第 1 级（op_group_id 命中已有座位）只认 raw.opGroupId，而历史座位 raw 里
// 没有这个字段（7d4b333 才开始写）⇒ 同账号重登每轮堆 #N。minimax 原生探测每轮都打
// membership，快照带回 op_group_id —— chQuotaFetch 据此把 raw.opGroupId 补写进
// 历史座位（值没变不写，避免每轮探测都写库）。
describe("原生 minimax 探测回填 opGroupId（task-25）", () => {
  /** 极简内存 vault：get 回凭据行、rotate 浅合并 rawPatch（本分支只用到这两个）。 */
  function memoryVault(rows: Map<string, { raw: Record<string, unknown> }>) {
    return {
      get: async (_pid: string, username: string) => ({
        provider: "minimax",
        username,
        secret: "mmoat-x",
        raw: rows.get(username)?.raw ?? {},
      }),
      rotate: async (
        _pid: string,
        username: string,
        update: { rawPatch?: Record<string, unknown> },
      ) => {
        const row = rows.get(username) ?? { raw: {} };
        row.raw = { ...row.raw, ...(update.rawPatch ?? {}) };
        rows.set(username, row);
      },
    };
  }

  it("探测带回 op_group_id → 回填写进历史座位 raw（值没变不写）", async () => {
    const rows = new Map<string, { raw: Record<string, unknown> }>();
    const vault = memoryVault(rows);
    const ctx = makeCtx({});
    (ctx as { vault: unknown }).vault = vault;
    const sync = makeSync(ctx);
    // 历史座位（7d4b333 之前落的行）：raw 里没有 opGroupId。
    rows.set("1118", { raw: { region: "cn", kind: "oauth", uuid: "uuid-1", device_id: "dev-1" } });

    const snap = await sync.chQuotaFetch("minimax", "1118");
    expect(snap?.remaining).toBeCloseTo(4736.295, 2);
    expect(snap?.error).toBeNull();
    // ⚠️ 关键验收：opGroupId 补写进 raw —— 判重链第 1 级从此能命中已有座位。
    expect(rows.get("1118")?.raw?.opGroupId).toBe("2113583107994030795");
    // 其余 raw 字段不被抹掉（rawPatch 浅合并）。
    expect(rows.get("1118")?.raw?.region).toBe("cn");

    // 值没变 → 不再写库（每轮探测都 rotate 是纯浪费）。
    const before = JSON.stringify(rows.get("1118")?.raw);
    await sync.chQuotaFetch("minimax", "1118");
    expect(JSON.stringify(rows.get("1118")?.raw)).toBe(before);
  });

  it("探测失败（快照无 opGroupId）→ 不动库", async () => {
    const rows = new Map<string, { raw: Record<string, unknown> }>();
    const vault = memoryVault(rows);
    const ctx = makeCtx({});
    (ctx as { vault: unknown }).vault = vault;
    rows.set("7565", { raw: { region: "cn" } });
    // 探测抛错 → 失败快照（error 带原因），opGroupId 缺省 ⇒ 不回填。
    state.minimaxQuotaError = new Error("minimax credit HTTP 401");
    const sync = makeSync(ctx);
    const snap = await sync.chQuotaFetch("minimax", "7565");
    state.minimaxQuotaError = null;
    expect(snap?.error).toContain("401");
    // ⚠️ 关键验收：身份没读到就不写库（失败快照不带 opGroupId）。
    expect(rows.get("7565")?.raw?.opGroupId).toBeUndefined();
    expect(rows.get("7565")?.raw?.region).toBe("cn");
  });
});

// ── 2026-12-23 用户新定案：codearts + workrally 放弃插件估算，展示与调度分离 ──
// 用户原话：「考虑放弃插件的估算值，因为上游读不到准确值不如不提供；这样，
// workrally 也放弃计算到期时间和积分，调度时视为本日 23:59；未计算时显示 '-' 即可」。
//
// 这取代了此前两套展示层策略（2026-12-16 workrally「null 才补」与 2026-12-23
// codearts「无条件改写」）：展示快照的 expires_at/remaining 一律为 null，
// 调度表投影（core/datahub/quota.ts）单独补本日北京 23:59:59 到期。
// ─────────────────────────────────────────────────────────────────────────
describe("codearts + workrally 放弃插件估算（2026-12-23 新定案）", () => {
  /** 北京 2026-12-23 20:18:23 = 2026-12-23T12:18:23Z。 */
  const NOW_MS = Date.parse("2026-12-23T12:18:23Z");
  /** 当日（北京 12-23）23:59:59 = 2026-12-23T15:59:59Z 的 epoch 秒。 */
  const DAY_END_S = Date.parse("2026-12-23T15:59:59Z") / 1000;
  /** 插件相对估算：查询时刻 +24h。 */
  const PLUGIN_ESTIMATE_S = Math.floor(NOW_MS / 1000) + 86400;

  // 前一轮假定时器用例若在 try/finally 外抛错会留下时钟，本轮先复位再跑。
  afterEach(() => vi.useRealTimers());

  /** 直接持有 QuotaHub，断言「覆盖在落库前生效」（quotaRollupOf 才读得到）。 */
  const makeSyncWithCache = (ctx: PanelContext) => {
    const cache = new QuotaHub();
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    return { sync, cache };
  };

  it("beijingDayEndSecondsOf：UTC 日期 ≠ 北京日期时按北京算（不写死 UTC+8）", () => {
    vi.useFakeTimers();
    try {
      // 北京 12-16 21:55:16（UTC 12-16）→ 北京当日 23:59:59。
      expect(beijingDayEndSecondsOf(Math.floor(NOW_MS / 1000))).toBe(DAY_END_S);
      // 北京 12-17 01:00:00（UTC 12-16 17:00）→ UTC 日期还是 12-16，但北京
      // 「当日」已是 12-17 —— 用 UTC 日界会把到期错回前一天。
      expect(beijingDayEndSecondsOf(Date.parse("2026-12-16T17:00:00Z") / 1000)).toBe(
        Date.parse("2026-12-17T15:59:59Z") / 1000,
      );
      // 北京 12-17 00:00:00 整（UTC 12-16 16:00 整）→ 恰在日界上，「当日」= 12-17。
      expect(beijingDayEndSecondsOf(Date.parse("2026-12-16T16:00:00Z") / 1000)).toBe(
        Date.parse("2026-12-17T15:59:59Z") / 1000,
      );
    } finally {
      vi.useRealTimers();
    }
  });

  it("展示层与调度层 provider 名单逐字同源（core 不反向依赖 panel）", () => {
    expect([...HUB_DAY_END_PROVIDERS].sort()).toEqual([...SCHEDULER_DAY_END_PROVIDERS].sort());
    expect([...HUB_DAY_END_PROVIDERS].sort()).toEqual(["codearts", "workrally"]);
  });

  it("workrally 插件给估算积分/无到期 → 展示 expires_at=null、remaining=null（落库也是 null）", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "workrally", vendor: "workrally" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({
              ok: true,
              windows: [
                { name: "今日额度", amount: 60, limit: 100, used: 60 }, // 已用 60 ⇒ 剩余 40
                { name: "积分", used: 100 },
              ],
            }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("workrally", "u");
      expect(snap).toMatchObject({
        credentialKey: "workrally/u",
        expires_at: null,
        remaining: null,
        // 其他真实字段仍保留
        limit: 100,
        error: null,
      });
      // 展示快照（缓存）没有假 23:59，也没假积分
      expect(cache.get("workrally/u")?.snapshot.expires_at).toBeNull();
      expect(cache.get("workrally/u")?.snapshot.remaining).toBeNull();
      // 调度表投影才补本日北京 23:59:59
      expect(cache.table()["workrally/u"]?.expires_at).toBe(DAY_END_S);
      expect(cache.table()["workrally"]?.expires_at).toBe(DAY_END_S);
      expect(cache.get("workrally/u")?.snapshot.expires_at).toBeNull();
    } finally {
      vi.useRealTimers();
    }
  });

  it("其它 provider 不被覆盖（无 resetsAt 照旧 null）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "minimax-code", vendor: "minimax" },
        pluginAuth: pluginAuthWith({
          pluginUsage: async () => ({ ok: true, windows: [{ name: "额度", used: null, amount: 5 }] }),
        }),
      }),
    );
    const snap = await sync.chQuotaFetch("minimax-code", "u");
    expect(snap).toMatchObject({ remaining: 5, expires_at: null });
  });

  it("workrally 自己给了 resetsAt 也一律不采信（展示 null，调度日界）", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "workrally", vendor: "workrally" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({
              ok: true,
              windows: [{ name: "额度", used: null, amount: 1, resetsAt: 1_900_000_000 }],
            }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("workrally", "u");
      expect(snap?.expires_at).toBeNull();
      expect(snap?.remaining).toBeNull();
      expect(cache.table()["workrally/u"]?.expires_at).toBe(DAY_END_S);
    } finally {
      vi.useRealTimers();
    }
  });

  it("失败快照不补日界（失败就是失败，不能伪装 written）", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "workrally", vendor: "workrally" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({ ok: false, error: "登录已失效" }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("workrally", "u");
      expect(snap).toMatchObject({ remaining: null, limit: null, error: "登录已失效" });
      expect(snap?.expires_at).toBeNull();
      expect(cache.get("workrally/u")?.snapshot.expires_at).toBeNull();
      expect(cache.table()["workrally/u"]?.expires_at).toBeUndefined();
      expect(cache.table()["workrally"]?.expires_at).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

// ── 2026-12-23 用户定案：CodeArts 到期不采信插件的相对估算，展示 '-'，调度本日 23:59 ──
// 现场：渠道页显示「最近到期 2026/12/24 20:18:23」，20:18:23 就是当时的查询时刻
// （插件给的是「查询时刻 +24h」）。上游读不到准确到期时不如不提供这个估算值 ⇒
// 展示快照 expires_at/remaining 为 null，调度表投影才补当日北京 23:59:59。
// ─────────────────────────────────────────────────────────────────────────
describe("codearts 放弃插件估算（2026-12-23 定案）", () => {
  /** 北京 2026-12-23 20:18:23 = 2026-12-23T12:18:23Z。 */
  const NOW_MS = Date.parse("2026-12-23T12:18:23Z");
  /** 当日（北京 12-23）23:59:59 = 2026-12-23T15:59:59Z 的 epoch 秒。 */
  const DAY_END_S = Date.parse("2026-12-23T15:59:59Z") / 1000;
  /** 插件相对估算：查询时刻 +24h。 */
  const PLUGIN_ESTIMATE_S = Math.floor(NOW_MS / 1000) + 86400;

  const makeSyncWithCache = (ctx: PanelContext) => {
    const cache = new QuotaHub();
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: cache,
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
    });
    return { sync, cache };
  };

  it("codearts 插件给 now+86400 相对估算 → 展示 null、调度本日北京 23:59:59", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "codearts", vendor: "codearts" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({
              ok: true,
              // amount = 已用 50、limit = 总量 4500 ⇒ 插件估算剩余 4450
              windows: [{ name: "额度", used: null, amount: 50, limit: 4500, resetsAt: PLUGIN_ESTIMATE_S * 1000 }],
            }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("codearts", "u");
      expect(snap).toMatchObject({
        credentialKey: "codearts/u",
        remaining: null,
        limit: 4500,
        expires_at: null,
        error: null,
      });
      expect(cache.get("codearts/u")?.snapshot.expires_at).toBeNull();
      expect(cache.table()["codearts/u"]?.expires_at).toBe(DAY_END_S);
      expect(cache.table()["codearts"]?.expires_at).toBe(DAY_END_S);
    } finally {
      vi.useRealTimers();
    }
  });

  it("codearts 插件没给 resetsAt 时展示同样为 null、调度仍落本日 23:59:59", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "codearts", vendor: "codearts" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({ ok: true, windows: [{ name: "额度", used: 50 }] }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("codearts", "u");
      expect(snap?.expires_at).toBeNull();
      expect(snap?.remaining).toBeNull();
      expect(cache.table()["codearts/u"]?.expires_at).toBe(DAY_END_S);
    } finally {
      vi.useRealTimers();
    }
  });

  it("普通插件渠道（workbuddy-ai）给真 resetsAt → 快照与投影都不被改写", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "workbuddy-ai", vendor: "workbuddy" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({
              ok: true,
              windows: [{ name: "额度", used: null, amount: 7, resetsAt: 1_900_000_000 }],
            }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("workbuddy-ai", "u");
      expect(snap?.expires_at).toBe(1_900_000_000);
      expect(snap?.remaining).toBe(7);
      expect(cache.table()["workbuddy-ai/u"]?.expires_at).toBe(1_900_000_000);
    } finally {
      vi.useRealTimers();
    }
  });

  it("codearts 失败快照仍无 expires_at，调度投影也不补日界", async () => {
    vi.useFakeTimers();
    try {
      vi.setSystemTime(new Date(NOW_MS));
      const { sync, cache } = makeSyncWithCache(
        makeCtx({
          binding: { pluginProvider: "codearts", vendor: "codearts" },
          pluginAuth: pluginAuthWith({
            pluginUsage: async () => ({ ok: false, error: "探针失败" }),
          }),
        }),
      );
      const snap = await sync.chQuotaFetch("codearts", "u");
      expect(snap).toMatchObject({ remaining: null, limit: null, error: "探针失败" });
      expect(snap?.expires_at).toBeNull();
      expect(cache.get("codearts/u")?.snapshot.expires_at).toBeNull();
      expect(cache.table()["codearts/u"]?.expires_at).toBeUndefined();
      expect(cache.table()["codearts"]?.expires_at).toBeUndefined();
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("② 插件渠道 chCatalogFetch → 目录（带逐模型方言）", () => {
  it("provider.models 的模型与能力/方言映射成 CatalogResult", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "workbuddy", vendor: "workbuddy" },
        pluginAuth: pluginAuthWith({
          pluginModels: async (providerId) => ({
            ok: true,
            providerId,
            models: ["glm-5.3", "claude-opus-5"],
            capabilities: {
              "glm-5.3": { name: "GLM 5.3", context: 200000, maxOutput: 8192, vision: false },
              "claude-opus-5": { name: "Claude Opus 5", context: 262144, maxOutput: 32768, vision: true },
            },
            families: { "claude-opus-5": "anthropic" },
          }),
        }),
      }),
    );
    const result = await sync.chCatalogFetch("workbuddy", "u");
    expect(result.source).toBe("api");
    expect(result.provider).toBe("workbuddy");
    expect(result.entries).toHaveLength(2);
    const glm = result.entries[0]!;
    expect(glm).toMatchObject({
      id: "glm-5.3",
      name: "GLM 5.3",
      context_window: 200000,
      max_output: 8192,
      vision: false,
      origin: "config",
      callable: true,
    });
    // 逐模型方言是附加字段（CatalogEntry 本身没有），面板据此显示 anthropic。
    expect((result.entries[1] as { family?: string }).family).toBe("anthropic");
  });

  it("插件条目的 rate 透传到目录（0=免费也保留，2026-12-21）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "workbuddy-ai", vendor: "workbuddy" },
        pluginAuth: pluginAuthWith({
          pluginModels: async (providerId) => ({
            ok: true,
            providerId,
            models: ["fast-model", "free-model", "unknown-model"],
            capabilities: {
              "fast-model": { rate: 0.34 },
              "free-model": { rate: 0 },
            },
          }),
        }),
      }),
    );
    const result = await sync.chCatalogFetch("workbuddy-ai", "u");
    expect(result.entries.map((e) => [e.id, e.rate])).toEqual([
      ["fast-model", 0.34],
      ["free-model", 0],
      ["unknown-model", null],
    ]);
  });

  it("插件目录为空 → source=empty（不冒充拉到了）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "minimax-code", vendor: "minimax" },
        pluginAuth: pluginAuthWith({
          pluginModels: async () => ({ ok: true, models: [] }),
        }),
      }),
    );
    const result = await sync.chCatalogFetch("minimax-code", "u");
    expect(result).toMatchObject({ source: "empty", entries: [] });
  });

  // ── 2026-12-16 用户定案：第三方插件渠道也走候选态（catalogRows）+ 消失删除 ──
  // 真机上插件渠道的 provider id 可能是 `minimax-code` 这种不在原生目录能力清单
  // 里的 id，原生 fetch_catalog 根本不认识它 —— 必须只认插件结果、不调原生。
  it("第三方插件渠道（不在原生能力清单）只合并插件目录，不抛原生不支持", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "third-party", vendor: "third-party" },
        pluginAuth: pluginAuthWith({
          pluginModels: async () => ({
            ok: true,
            models: ["alpha", "beta"],
            capabilities: {
              alpha: { name: "Alpha", context: 128000, maxOutput: 8192, vision: true },
            },
          }),
        }),
      }),
    );
    const result = await sync.chCatalogFetch("third-party", "");
    expect(result.entries.map((e) => e.id)).toEqual(["alpha", "beta"]);
    expect(result.entries[0]).toMatchObject({
      name: "Alpha",
      vision: true,
      context_window: 128000,
      max_output: 8192,
      origin: "config",
    });
  });

  it("插件返回真正的空清单（非无能力签名）→ 仍返回空结果，绝不冒充有目录", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "third-party", vendor: "third-party" },
        pluginAuth: pluginAuthWith({
          pluginModels: async () => ({ ok: true, models: [] }),
        }),
      }),
    );
    const result = await sync.chCatalogFetch("third-party", "");
    expect(result.source).toBe("empty");
    expect(result.entries).toEqual([]);
  });

  it("插件目录调用失败 → 抛错（与原生 chCatalogFetch 同口径）", async () => {
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "minimax-code", vendor: "minimax" },
        pluginAuth: pluginAuthWith({
          pluginModels: async () => ({ ok: false, error: "插件未加载" }),
        }),
      }),
    );
    await expect(sync.chCatalogFetch("minimax-code", "u")).rejects.toThrow(/插件未加载/);
  });

  it("插件没有目录能力（空清单签名）→ 回落原生目录（2026-12-15 修假模型的连带）", async () => {
    // sensenova/minimax/astudio/workbuddy 的自带插件都走工厂默认 `provider.models`
    // —— 修复后如实返回空清单 ⇒ 宿主收窄出 0 个 id ⇒ 回 `NO_CATALOG_CAPABILITY`。
    // 那是「无目录能力」，不是故障：必须回落原生目录（token 站 /v1/models 等），
    // 否则这些渠道的「刷新模型列表」会被「无能力」误伤成刷新失败。
    // 断言方式：错误是**原生路径**给的（本 fixture 没有可用密钥 ⇒
    // 「没有可用密钥」），而不是插件那句「空清单」—— 证明确实回落了原生。
    //
    // ⚠️ 假实现**直接用常量**：判据与文案共用一个来源（core 的
    // `NO_CATALOG_CAPABILITY`），文案漂移就不可能发生 —— 这正是 2026-12-15
    // 「CodeArts 无法刷新」事故的教训。
    const sync = makeSync(
      makeCtx({
        binding: { pluginProvider: "sensenova", vendor: "sensenova" },
        pluginAuth: pluginAuthWith({
          pluginModels: async () => ({ ok: false, error: NO_CATALOG_CAPABILITY }),
        }),
      }),
    );
    await expect(sync.chCatalogFetch("sensenova", "u")).rejects.toThrow(/没有可用密钥/);
  });

  // ── 2026-12-15 用户报「CodeArts 无法刷新模型列表」──────────────────────────
  // codearts 插件曾用**硬编码 1 条**模型冒充上游目录，把原生那条
  // 「真拉 /v1/model/builtin（实测 9 个）」的路径完全遮住。删掉插件那份后
  // 必须**真的打上游** —— 这条测试钉住「请求了 /v1/model/builtin」与
  // 「拿回的是上游那几条模型」。
  // ─────────────────────────────────────────────────────────────────────────

  it("codearts：插件无目录能力 ⇒ 回落原生，真打 /v1/model/builtin 拿回上游模型", async () => {
    const calls: Array<{ url: string; method: string }> = [];
    // 上游实测响应形状（core/collector/catalog.ts 的 parse_codearts_model）。
    const upstream = {
      builtinModels: [
        { model_id: "GLM-5.2", model_name: "GLM-5.2", enable: true, display_enabled: true, supports_images: false, max_tokens: 65536, context_window: 202752 },
        { model_id: "deepseek-v4.1-flash-1017", model_name: "DeepSeek-V4.1-Flash-1017", enable: true, display_enabled: true, supports_images: false, max_tokens: 65536, context_window: 1048576 },
        { model_id: "kimi-k3", model_name: "kimi-k3", enable: true, display_enabled: true, supports_images: false, max_tokens: 65536, context_window: 1048576 },
      ],
    };
    const fetchFn = (async (url: string | URL | Request, init?: RequestInit) => {
      calls.push({ url: String(url), method: init?.method ?? "GET" });
      return new Response(JSON.stringify(upstream), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;

    // ⚠️ **零真实网络**：原生目录探针的 base 是**生产域名**
    // （`CODEARTS_BASE_CN`），不 stub 就会真打上去。把全局 fetch 换成假的 ——
    // 面板那条回落路径与探针那条探针路径共用它。
    vi.stubGlobal("fetch", fetchFn);

    const ctx = makeCtx({
      binding: { pluginProvider: "codearts", vendor: "codearts" },
      pluginAuth: pluginAuthWith({
        // 插件侧「无目录能力」⇒ 宿主回 NO_CATALOG_CAPABILITY。
        pluginModels: async () => ({ ok: false, error: NO_CATALOG_CAPABILITY }),
      }),
    });
    // vault 里放 codearts 的 AK/SK（原生目录探针从 raw.extras 取）。
    (ctx as unknown as { vault: unknown }).vault = {
      get: async (_p: string, u: string) => ({
        provider: "codearts",
        username: u,
        secret: "sk-placeholder",
        raw: { accessKey: "AKTEST1234567890", secretKey: "SKTEST0987654321", domainId: "bv_bhu" },
      }),
      list: async () => [{ provider: "codearts", username: "u" }],
      secret: async () => "sk-placeholder",
    };
    const sync = makeSync(ctx);
    // ⚠️ 面板层：「插件无目录能力 ⇒ 回落原生」—— 插件那句「空清单」**不出现**，
    // 而是真打上游并拿回模型。
    const viaPanel = await sync.chCatalogFetch("codearts", "u");
    expect(viaPanel.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(["GLM-5.2", "deepseek-v4.1-flash-1017", "kimi-k3"]),
    );
    // ⚠️ 请求的是**上游目录接口**（不是插件那份硬编码的 1 条）。
    expect(calls.length).toBeGreaterThan(0);
    for (const c of calls) expect(c.url).toContain("/v1/model/builtin");
    vi.unstubAllGlobals();

    // ⚠️ 原生路径**真的打上游**（假 fetch）：请求的是 `/v1/model/builtin`
    // （不是插件那份硬编码的 1 条），拿回的是上游那几条模型。
    calls.length = 0; // 只看探针这一次打了什么
    const result = await fetch_codearts_catalog(
      {
        // ⚠️ `CatalogAccountInput` 没有 credentialKey（那是 quota 快照的字段）——
        // 凭据的 AK/SK 走 `extras`（与 `catalogAccountOf` 生产路径同形）。
        provider: "codearts",
        username: "u",
        token: "sk-placeholder",
        extras: { accessKey: "AKTEST1234567890", secretKey: "SKTEST0987654321", domainId: "bv_bhu" },
      },
      { fetchFn },
    );
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toContain("/v1/model/builtin");
    expect(result.entries.map((e) => e.id)).toEqual(
      expect.arrayContaining(["GLM-5.2", "deepseek-v4.1-flash-1017", "kimi-k3"]),
    );
    expect(result.source).toBe("api");
    // 窗口能力也从上游来（context_window → context_window）。
    expect(result.entries.find((e) => e.id === "GLM-5.2")?.context_window).toBe(202752);
  });
});

describe("③ 插件未配置 → 回落原生（与改动前逐字一致）", () => {
  it("没有 pluginChannelOf → trae 走原生探针（结果与原生完全一致）", async () => {
    state.traeCalled = 0;
    const ctx = makeCtx({});
    // 原生路径要读凭据：补一个带 secret 的 vault。
    (ctx as unknown as { vault: unknown }).vault = {
      get: async () => ({
        provider: "trae",
        username: "u",
        secret: "tok",
        refresh_secret: null,
        expires_at: null,
        raw: {},
      }),
    };
    const sync = makeSync(ctx);
    const snap = await sync.chQuotaFetch("trae", "u");
    expect(state.traeCalled).toBe(1);
    expect(snap).toMatchObject({
      credentialKey: "trae/u",
      remaining: 111,
      limit: 222,
      expires_at: 1_900_000_000,
    });
  });

  it("pluginChannelOf 返回 undefined（插件未配置/未加载）→ 仍走原生", async () => {
    state.workbuddyCalled = 0;
    const ctx = makeCtx({});
    (ctx as unknown as { pluginChannelOf: unknown }).pluginChannelOf = () => undefined;
    (ctx as unknown as { vault: unknown }).vault = {
      get: async () => ({
        provider: "workbuddy",
        username: "u",
        secret: "tok",
        refresh_secret: null,
        expires_at: null,
        raw: {},
      }),
    };
    const sync = makeSync(ctx);
    const snap = await sync.chQuotaFetch("workbuddy", "u");
    expect(state.workbuddyCalled).toBe(1);
    expect(snap).toMatchObject({ remaining: 7, limit: 30 });
  });

  it("宿主没注入 pluginAuth → 即使绑定了也不报错，回落原生", async () => {
    state.traeCalled = 0;
    const ctx = makeCtx({ binding: { pluginProvider: "minimax-code", vendor: "minimax" } });
    (ctx as unknown as { vault: unknown }).vault = {
      get: async () => ({
        provider: "minimax-code",
        username: "u",
        secret: "tok",
        refresh_secret: null,
        expires_at: null,
        raw: {},
      }),
    };
    const sync = makeSync(ctx);
    // 插件能力缺失 → 原生分支；`minimax-code` 不在 CH_QUOTA_PROVIDERS → null（诚实没读到）。
    await expect(sync.chQuotaFetch("minimax-code", "u")).resolves.toBeNull();
  });
});

describe("④ 原生渠道回归：quota 结果与改动前一致", () => {
  it("trae / workbuddy 两家的原生探针结果原样返回", async () => {
    state.traeCalled = 0;
    state.workbuddyCalled = 0;
    const ctx = makeCtx({});
    (ctx as unknown as { vault: unknown }).vault = {
      get: async (pid: string) => ({
        provider: pid,
        username: "u",
        secret: "tok",
        refresh_secret: null,
        expires_at: null,
        raw: {},
      }),
    };
    const sync = makeSync(ctx);
    const trae = await sync.chQuotaFetch("trae", "u");
    const wb = await sync.chQuotaFetch("workbuddy", "u");
    expect(state.traeCalled).toBe(1);
    expect(state.workbuddyCalled).toBe(1);
    expect(trae).toEqual({
      credentialKey: "trae/u",
      remaining: 111,
      limit: 222,
      expires_at: 1_900_000_000,
      fetched_at: 1_800_000_000,
      packs: [],
      error: null,
    });
    expect(wb).toEqual({
      credentialKey: "workbuddy/u",
      remaining: 7,
      limit: 30,
      expires_at: null,
      fetched_at: 1_800_000_001,
      packs: [],
      error: null,
    });
  });

  it("sensenova 走装配层注入的探针（不受插件分支影响）", async () => {
    let called = 0;
    const ctx = makeCtx({});
    (ctx as unknown as { pluginChannelOf: unknown }).pluginChannelOf = () => undefined;
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: new QuotaHub(),
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
      probeSensenovaQuota: async () => {
        called += 1;
        return {
          credentialKey: "sensenova/u",
          remaining: 5,
          limit: 10,
          expires_at: null,
          fetched_at: 1,
          packs: [],
          error: null,
        };
      },
    });
    const snap = await sync.chQuotaFetch("sensenova", "u");
    expect(called).toBe(1);
    expect(snap).toMatchObject({ remaining: 5, limit: 10 });
  });

  it("sensenova 即使绑定了插件也不走插件 auth.usage：走原生探针（2026-12-21 登录开关即时生效）", async () => {
    // 背景：迁移后的 magpie-sensenova 把 `sensenovaLoginFrozen` 固化成加载时快照，
    // 渠道页「是否登录」开关改的是实时冻结态 —— 走插件额度路径时开关要等 DSH 重载
    // 才生效。所以 pluginQuotaSnapshotOf 对 sensenova 直接返回 undefined → 原生探针。
    let pluginUsageCalled = 0;
    let nativeCalled = 0;
    const ctx = makeCtx({
      binding: { pluginProvider: "sensenova", vendor: "sensenova" },
      pluginAuth: pluginAuthWith({
        pluginUsage: async () => {
          pluginUsageCalled += 1;
          return { ok: true, windows: [{ name: "plan", used: 1 }] };
        },
      }),
    });
    const sync = createChannelsSyncDomain(ctx, {
      stripMemberFromLogicalModels: () => 0,
      chQuotaCache: new QuotaHub(),
      chQuotaGate: new Map<string, number>(),
      chQuotaInflight: new Map(),
      probeSensenovaQuota: async () => {
        nativeCalled += 1;
        return {
          credentialKey: "sensenova/u",
          remaining: 42,
          limit: 100,
          expires_at: null,
          fetched_at: 1,
          packs: [],
          error: null,
        };
      },
    });
    const snap = await sync.chQuotaFetch("sensenova", "u");
    expect(pluginUsageCalled).toBe(0);
    expect(nativeCalled).toBe(1);
    expect(snap).toMatchObject({ remaining: 42, limit: 100 });
  });

  it("不在额度表里的原生渠道仍返回 null（行为不变）", async () => {
    const sync = makeSync(makeCtx({}));
    await expect(sync.chQuotaFetch("sensenova", "u")).resolves.toBeNull();
    await expect(sync.chQuotaFetch("openai", "u")).resolves.toBeNull();
  });
});

describe("⑤ 插件渠道签到（auth.checkin）", () => {
  function checkinCtx(pluginCheckin: NonNullable<PanelContext["pluginAuth"]>["pluginCheckin"]) {
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax-code", vendor: "minimax" },
      pluginAuth: pluginAuthWith({ pluginCheckin }),
    });
    (ctx as unknown as { registry: unknown }).registry = {
      getProvider: () => ({ protocol: "plugin", baseUrl: null }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    };
    (ctx as unknown as { db: unknown }).db = {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined },
      credential: { get: () => null, list: () => [] },
    };
    // ⚠️ vault 里要有**一个账号**(2026-12-15 起 claim 走逐账号):
    // 旧 fixture 空库时 claim 按新逻辑如实返回「没有凭据」,而不是调插件。
    (ctx as unknown as { vault: unknown }).vault = {
      get: async (_p: string, u: string) => ({ provider: "minimax-code", username: u, secret: `sk-${u}`, raw: {} }),
      list: async () => [{ provider: "minimax-code", username: "u" }],
      secret: async (_p: string, u: string) => `sk-${u}`,
    };
    return createChannelsDomain(ctx, {
      realModelMap: () => new Map(),
      modelViewOf: () => undefined,
      stripMemberFromLogicalModels: () => 0,
    });
  }

  /**
   * 多账号场景（2026-12-15 用户报「MiniMax 1/2 已签」）。
   *
   * vault 里两个号 ⇒ `checkinClaim`（不传 index）必须**逐账号**各签一次 ——
   * 旧实现只调一次 `auth.pluginCheckin(providerId, true)`（不传 account），
   * 宿主侧取 rows[0] ⇒ 只有第一个号领到奖励。
   */
  function multiAccountCtx(
    pluginCheckin: NonNullable<PanelContext["pluginAuth"]>["pluginCheckin"],
    usernames: string[],
  ) {
    const ctx = makeCtx({
      binding: { pluginProvider: "minimax", vendor: "minimax" },
      pluginAuth: pluginAuthWith({ pluginCheckin }),
    });
    (ctx as unknown as { registry: unknown }).registry = {
      getProvider: () => ({ protocol: "plugin", baseUrl: null }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    };
    (ctx as unknown as { db: unknown }).db = {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined },
      credential: { get: async () => null, list: () => [] },
    };
    (ctx as unknown as { vault: unknown }).vault = {
      get: async (_p: string, u: string) => ({ provider: "minimax", username: u, secret: `sk-${u}`, raw: {} }),
      list: async () => usernames.map((u) => ({ provider: "minimax", username: u })),
      secret: async (_p: string, u: string) => `sk-${u}`,
    };
    return createChannelsDomain(ctx, {
      realModelMap: () => new Map(),
      modelViewOf: () => undefined,
      stripMemberFromLogicalModels: () => 0,
    });
  }

  it("status：插件说 claimed → 已签 + 积分", async () => {
    const domain = checkinCtx(async () => ({
      ok: true,
      supported: true,
      outcome: "claimed",
      credit: 50,
      streak: 3,
    }));
    const st = await domain.methods.checkinStatus("minimax-code");
    expect(st).toMatchObject({ supported: true, checked_in: true, daily_credit: 50, streak_days: 3 });
  });

  it("status：插件说 done → 今日已签（不是失败）", async () => {
    const domain = checkinCtx(async () => ({ ok: true, supported: true, outcome: "done" }));
    const st = await domain.methods.checkinStatus("minimax-code");
    expect(st).toMatchObject({ supported: true, checked_in: true, did_checked_in: false });
  });

  // ── 2026-12-16 用户报「wb 为什么没有多账号签到」──────────────────────────
  // 旧实现只调一次 `pluginCheckin(provider, false)`（**不传 account**）⇒
  // 宿主取 rows[0] ⇒ 概览只反映第一个号。现在逐账号查 + 聚合计数 + 明细。
  // ─────────────────────────────────────────────────────────────────────────

  it("status（多账号）：两个号都签 ⇒ 2/2 + 两条明细都在（带 username）", async () => {
    const seen: Array<string | undefined> = [];
    const domain = multiAccountCtx(async (_pid, _claim, account) => {
      seen.push(account);
      return { ok: true, supported: true, outcome: "claimed", credit: 400, streak: 2 };
    }, ["1118", "7565"]);
    const st = await domain.methods.checkinStatus("minimax");
    // ⚠️ 逐账号：钩子带 username 调了两次（不传 = rows[0] 只查第一个号）。
    expect(seen).toEqual(["1118", "7565"]);
    expect(st.checked_in_count).toBe(2);
    expect(st.account_count).toBe(2);
    expect(st.accounts?.map((a) => a.username)).toEqual(["1118", "7565"]);
    expect(st.accounts?.every((a) => a.checked_in === true && a.credit === 400)).toBe(true);
    // 老字段仍是代表账号（rows[0]）的值 —— 向后兼容。
    expect(st.checked_in).toBe(true);
    expect(st.daily_credit).toBe(400);
  });

  it("status（多账号）：一个号失败 ⇒ 明细带 error，计数仍 1/2", async () => {
    const domain = multiAccountCtx(async (_pid, _claim, account) =>
      account === "1118"
        ? { ok: true, supported: true, outcome: "claimed", credit: 400 }
        : { ok: true, supported: true, outcome: "failed", message: "上游 500" },
    ["1118", "7565"]);
    const st = await domain.methods.checkinStatus("minimax");
    expect(st.checked_in_count).toBe(1);
    expect(st.account_count).toBe(2);
    // 失败号在明细里带 error，但**不影响整行**（代表账号是好的）。
    expect(st.accounts?.find((a) => a.username === "7565")?.error).toBe("上游 500");
    expect(st.error).toBeNull();
  });

  it("status（单账号）：仍显示 1/1（不因逐账号而变小）", async () => {
    const domain = checkinCtx(async () => ({
      ok: true,
      supported: true,
      outcome: "claimed",
      credit: 50,
    }));
    const st = await domain.methods.checkinStatus("minimax-code");
    expect(st.checked_in_count).toBe(1);
    expect(st.account_count).toBe(1);
    expect(st.accounts).toHaveLength(1);
  });

  it("status：插件无 checkin 钩子 → supported:false + 明确原因（不冒充能力）", async () => {
    const domain = checkinCtx(async () => ({ ok: true, supported: false }));
    const st = await domain.methods.checkinStatus("minimax-code");
    expect(st.supported).toBe(false);
    expect(String(st.reason)).toContain("不支持签到");
  });

  it("status：插件 failed → error 如实带上", async () => {
    const domain = checkinCtx(async () => ({ ok: true, supported: true, outcome: "failed", message: "网络超时" }));
    const st = await domain.methods.checkinStatus("minimax-code");
    expect(st.error).toBe("网络超时");
    expect(st.checked_in).toBeNull();
  });

  it("claim：claimed → ok + 已领取；done → ok + already（幂等重跑不是失败）", async () => {
    const claimed = await checkinCtx(async () => ({
      ok: true,
      supported: true,
      outcome: "claimed",
      credit: 20,
    })).methods.checkinClaim("minimax-code", true);
    expect(claimed.ok).toBe(true);
    expect(claimed.claimed).toBe(1);

    const already = await checkinCtx(async () => ({ ok: true, supported: true, outcome: "done" }))
      .methods.checkinClaim("minimax-code", true);
    expect(already.ok).toBe(true);
    expect(already.already).toBe(1);
  });

  it("claim：未签到（failed）→ ok:false（不把失败包装成成功）", async () => {
    const res = await checkinCtx(async () => ({
      ok: true,
      supported: true,
      outcome: "failed",
      message: "上游 500",
    })).methods.checkinClaim("minimax-code", true);
    expect(res.ok).toBe(false);
    expect(res.message).toContain("500");
  });

  it("claim：干跑明确写明「插件侧无干跑，已调用钩子」", async () => {
    const res = await checkinCtx(async () => ({ ok: true, supported: true, outcome: "done" }))
      .methods.checkinClaim("minimax-code", false);
    expect(res.message).toContain("干跑");
    expect(res.message).toContain("已调用");
  });

  // ── 2026-12-15 修「MiniMax 1/2 已签」：插件渠道必须**逐账号**签 ─────────────

  it("claim（多账号）：两个号各签一次，插件收到的 account 是各自 username", async () => {
    const seen: Array<string | undefined> = [];
    const domain = multiAccountCtx(async (_providerId, _claim, account) => {
      seen.push(account);
      return { ok: true, supported: true, outcome: "claimed", credit: 400 };
    }, ["1118", "7565"]);
    const res = await domain.methods.checkinClaim("minimax", true);
    expect(res.ok).toBe(true);
    // ⚠️ 逐账号：插件钩子被调了**两次**，account 分别是两个 username。
    // 旧实现只调一次（不传 account ⇒ rows[0]）⇒ 面板「1/2 已签」。
    expect(seen).toEqual(["1118", "7565"]);
    expect(res.count).toBe(2);
    expect(res.claimed).toBe(2);
    expect(String(res.message)).toContain("已领取 2 个账号");
    // 积分合计：400 + 400（各账号求和，与原生口径一致）。
    expect(String(res.message)).toContain("800");
  });

  it("claim（多账号）：一个失败不遮蔽另一个（失败原因带账号名）", async () => {
    const domain = multiAccountCtx(async (_providerId, _claim, account) => {
      if (account === "1118") {
        return { ok: true, supported: true, outcome: "claimed", credit: 400 };
      }
      return { ok: true, supported: true, outcome: "failed", message: "上游 500" };
    }, ["1118", "7565"]);
    const res = await domain.methods.checkinClaim("minimax", true);
    expect(res.ok).toBe(false);
    expect(res.claimed).toBe(1);
    // 失败明细必须点名是哪个账号（用户定案：失败要输出完整信息）。
    expect(String(res.message)).toContain("7565");
    expect(String(res.message)).toContain("500");
  });

  it("claim（点名 index）：只签那一个账号（显式选择照办）", async () => {
    const seen: Array<string | undefined> = [];
    const domain = multiAccountCtx(async (_providerId, _claim, account) => {
      seen.push(account);
      return { ok: true, supported: true, outcome: "claimed", credit: 400 };
    }, ["1118", "7565"]);
    // index=1 ⇒ 第二个号（7565）。
    const res = await domain.methods.checkinClaim("minimax", true, 1);
    expect(res.ok).toBe(true);
    expect(seen).toEqual(["7565"]);
    expect(res.count).toBe(1);
    expect(res.claimed).toBe(1);
  });

  it("未绑定插件的渠道仍走原来的「不支持签到」短路（protocol=plugin 但没绑定）", async () => {
    const ctx = makeCtx({});
    (ctx as unknown as { registry: unknown }).registry = {
      getProvider: () => ({ protocol: "plugin", baseUrl: null }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    };
    const domain = createChannelsDomain(ctx, {
      realModelMap: () => new Map(),
      modelViewOf: () => undefined,
      stripMemberFromLogicalModels: () => 0,
    });
    const st = await domain.methods.checkinStatus("some-plugin");
    expect(st.supported).toBe(false);
    expect(String(st.reason)).toContain("不支持签到");
  });
});
