/**
 * 刷新语义拆分回归(用户 2026-11-07 定案:「拆分原来合并的刷新语义……签到仍然是手动」)。
 *
 * 用 spy 把三段**互不越界**锁死:
 *   - `syncChannelQuota` / `syncAllQuota` 绝不能调 `chAwaitCatalog`/`checkinAccountsOf`;
 *   - `syncChannelCatalog` 绝不能调 `chAwaitQuota`/`checkinAccountsOf`;
 *   - `syncChannel`(兼容壳)仍三段全跑,`missing`/`catalog`/`checkin` 组装口径不变。
 * 否则后人很容易「顺手」在某个新方法里又把签到/目录塞回来。
 */
import { describe, expect, it, vi } from "vitest";
import type { CatalogEntry, CatalogResult } from "@as-one/core/src/collector/catalog.js";
import type { QuotaSnapshot } from "@as-one/core/src/collector/quota.js";
import type { Credential } from "@as-one/core/src/config/types.js";
import { createChannelsMethods } from "./channels-methods.js";
import type { ChannelsMethodsDeps } from "./channels-methods.js";
import { CH_CATALOG_PROVIDERS, CH_QUOTA_PROVIDERS } from "./constants.js";
import type { PanelContext } from "./context.js";

/** 一条能让目录段 / 额度段都走通的假账号(字段不完整,测试只关心 username)。 */
function fakeAccount(username: string) {
  return { index: 0, cred: { username } as unknown as Credential };
}

/** 一份「剩余 123」的额度快照。 */
const quotaSnap: QuotaSnapshot = {
  credentialKey: "trae/u1",
  remaining: 123,
  limit: 1000,
  expires_at: 1_800_000_000,
  fetched_at: 1_800_000_000,
  packs: [],
  error: null,
};

/** 一份能过目录段的上游目录结果。 */
function catalogResult(entriesCount = 1): CatalogResult {
  const entries = Array.from({ length: entriesCount }, (_, i) => ({ model: `m-${i}` }) as unknown as CatalogEntry);
  return { provider: "sensenova", entries, source: "api", fetched_at: 1_800_000_000, warnings: [] };
}

/** 造齐 27 个 closeures 的 deps;测试只关心被 spy 的那几个。 */
function makeDeps(overrides: Record<string, unknown> = {}): ChannelsMethodsDeps {
  const deps: Record<string, unknown> = {
    chQuotaCache: new Map(),
    realModelMap: vi.fn(() => new Map()),
    modelViewOf: vi.fn(() => undefined),
    stripMemberFromLogicalModels: vi.fn(() => 0),
    accountsWithKey: vi.fn(async () => []),
    autoAdoptTrae: vi.fn(async () => ""),
    catalogCooldownStateOf: vi.fn(() => ({})),
    catalogFetchedAt: new Map(),
    catalogRows: new Map(),
    chAwaitCatalog: vi.fn(async () => catalogResult()),
    chAwaitQuota: vi.fn(async () => null),
    chCreditsOf: vi.fn(() => ({})),
    chMaybeFetchQuota: vi.fn(() => undefined),
    channelAccountsOf: vi.fn(async () => []),
    checkinAccountsOf: vi.fn(async () => []),
    checkinBaseOf: vi.fn(() => null),
    checkinClaimOne: vi.fn(async () => ({})),
    doRefreshRun: vi.fn(async () => ({})),
    getClientPathsImpl: vi.fn(async () => ({})),
    mergeCatalog: vi.fn(() => 0),
    mergedChannelModels: vi.fn(() => []),
    modelsSourceOf: vi.fn(() => ""),
    probeClientPath: vi.fn(async () => ({})),
    probeProviderModels: vi.fn(async () => ({})),
    rawStrOf: vi.fn(() => null),
    refreshAccountsOf: vi.fn(async () => []),
    refreshInFlight: new Map(),
    refreshLedger: new Map(),
    refreshRowBase: vi.fn(() => ({})),
    safeExists: vi.fn(() => false),
    serializeReasoningEfforts: vi.fn(() => null),
  };
  return Object.assign(deps, overrides) as unknown as ChannelsMethodsDeps;
}

/** 只给同步三段用到的 `registry.getProvider`(protocol 直接当 provider 名)。 */
function makeCtx(): PanelContext {
  return {
    registry: {
      getProvider: (pid: string) => ({ provider: pid, protocol: pid, baseUrl: null }),
    },
  } as unknown as PanelContext;
}

describe("syncChannelQuota:打开页/点刷新只刷额度", () => {
  it("chAwaitQuota 真探针,且绝不碰目录/签到", async () => {
    const chAwaitQuota = vi.fn(async () => quotaSnap);
    const chAwaitCatalog = vi.fn(async () => catalogResult());
    const checkinAccountsOf = vi.fn(async () => []);
    const refreshAccountsOf = vi.fn(async () => [fakeAccount("u1")]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, chAwaitCatalog, checkinAccountsOf, refreshAccountsOf }),
    );

    const r = await methods.syncChannelQuota("trae");

    expect(refreshAccountsOf).toHaveBeenCalledWith("trae");
    // ⚠️ 2026-12-24 用户定案:自动路径（不传 force）守「外部数据刷新时间」周期
    // —— syncChannelQuota 收到 false,chAwaitQuota 冷却闸内直接回缓存、不打上游。
    expect(chAwaitQuota).toHaveBeenCalledWith("trae", "u1", false);
    expect(chAwaitCatalog).not.toHaveBeenCalled();
    expect(checkinAccountsOf).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.errors).toMatchObject({});
    expect(r.quota).toMatchObject({ status: "ok" });
  });

  it("显式 force=true（用户手点）→ chAwaitQuota 收到 true（绕过冷却）", async () => {
    const chAwaitQuota = vi.fn(async () => quotaSnap);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, refreshAccountsOf: vi.fn(async () => [fakeAccount("u1")]) }),
    );

    await methods.syncChannelQuota("trae", true);

    expect(chAwaitQuota).toHaveBeenCalledWith("trae", "u1", true);
  });

  it("额度打不到 → ok=false 且逐账号记 errors", async () => {
    const chAwaitQuota = vi.fn(async () => ({ ...quotaSnap, remaining: null, error: "401" }));
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, refreshAccountsOf: vi.fn(async () => [fakeAccount("u1")]) }),
    );

    const r = await methods.syncChannelQuota("trae");

    expect(r.ok).toBe(false);
    expect(r.errors).toMatchObject({ "trae/u1": "401" });
    // 2026-11-16：一个都没成功 → `failed`（不再是 `partial`）。
    // `partial` 现在专指「部分成功」，零成功属于整体失败。
    expect(r.quota).toMatchObject({ status: "failed" });
  });
});

describe("syncChannelCatalog:展开卡片才拉目录", () => {
  it("调 chAwaitCatalog + mergeCatalog,绝不碰额度/签到", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult(5));
    const mergeCatalog = vi.fn(() => 5);
    const chAwaitQuota = vi.fn(async () => quotaSnap);
    const checkinAccountsOf = vi.fn(async () => []);
    const refreshAccountsOf = vi.fn(async () => [fakeAccount("u1")]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitCatalog, mergeCatalog, chAwaitQuota, checkinAccountsOf, refreshAccountsOf }),
    );

    const r = await methods.syncChannelCatalog("sensenova");

    expect(CH_CATALOG_PROVIDERS.has("sensenova")).toBe(true);
    expect(chAwaitCatalog).toHaveBeenCalledWith("sensenova", "u1", true);
    expect(mergeCatalog).toHaveBeenCalledTimes(1);
    expect(chAwaitQuota).not.toHaveBeenCalled();
    expect(checkinAccountsOf).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.written).toBe(1);
    expect(r.count).toBe(5);
  });

  it("minimax 的内置模型目录也走采集合并,不再被判无目录能力(2026-11-08)", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult());
    const mergeCatalog = vi.fn(() => 6);
    const chAwaitQuota = vi.fn(async () => quotaSnap);
    const checkinAccountsOf = vi.fn(async () => []);
    const refreshAccountsOf = vi.fn(async () => [fakeAccount("u1")]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitCatalog, mergeCatalog, chAwaitQuota, checkinAccountsOf, refreshAccountsOf }),
    );

    const r = await methods.syncChannelCatalog("minimax");

    expect(CH_CATALOG_PROVIDERS.has("minimax")).toBe(true);
    expect(chAwaitCatalog).toHaveBeenCalledWith("minimax", "u1", true);
    expect(mergeCatalog).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
    // 额度/签到仍不参与目录段。
    expect(chAwaitQuota).not.toHaveBeenCalled();
    expect(checkinAccountsOf).not.toHaveBeenCalled();
  });

  // ── 2026-12-16 用户定案：插件渠道（如第三方 id `minimax-code`）也走目录段 ──
  // 以前 `CH_CATALOG_PROVIDERS` 门禁直接挡住插件渠道，UI 只能走
  // `pluginModels → setChannelModels` 整批 INSERT（新模型自动勾选）—— 必须去掉。
  it("插件渠道无 vault 凭据也走 catalog 段，不因没有账号跳过", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult(3));
    const mergeCatalog = vi.fn(() => 3);
    const methods = createChannelsMethods(
      {
        registry: { getProvider: (pid: string) => ({ provider: pid, protocol: pid, baseUrl: null }) },
        pluginChannelOf: (pid: string) =>
          pid === "minimax-code" ? { pluginProvider: "minimax-code", vendor: "minimax" } : undefined,
      } as unknown as PanelContext,
      makeDeps({
        chAwaitCatalog,
        mergeCatalog,
        refreshAccountsOf: vi.fn(async () => []), // 插件渠道没有 vault 行
      }),
    );

    const r = await methods.syncChannelCatalog("minimax-code");

    expect(CH_CATALOG_PROVIDERS.has("minimax-code")).toBe(false);
    expect(chAwaitCatalog).toHaveBeenCalledWith("minimax-code", "", true);
    expect(mergeCatalog).toHaveBeenCalledTimes(1);
    expect(r.ok).toBe(true);
    expect(r.count).toBe(3);
  });

  it("非插件渠道原门禁与账号检查逐字不变", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult());
    const mergeCatalog = vi.fn(() => 1);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({
        chAwaitCatalog,
        mergeCatalog,
        refreshAccountsOf: vi.fn(async () => []), // 原生渠道没账号 → skip
      }),
    );

    const r = await methods.syncChannelCatalog("openai");

    expect(chAwaitCatalog).not.toHaveBeenCalled();
    expect(mergeCatalog).not.toHaveBeenCalled();
    expect(r.missing).toEqual(["catalog"]);
  });

  it("原生非插件渠道没账号 → 仍是 skipped（不被插件分支误放开）", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult());
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({
        chAwaitCatalog,
        refreshAccountsOf: vi.fn(async () => []),
      }),
    );

    const r = await methods.syncChannelCatalog("trae");

    expect(chAwaitCatalog).not.toHaveBeenCalled();
    expect(r.catalog).toMatchObject({ status: "skipped" });
  });

});

describe("syncAllQuota:打开渠道页则对每个额度渠道各刷一次", () => {
  it("三段互不越界:只跑额度段,绝不拉目录/签到", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult());
    const chAwaitQuota = vi.fn(async (pid: string) => ({ ...quotaSnap, credentialKey: `${pid}/u` }));
    const checkinAccountsOf = vi.fn(async () => []);
    const refreshAccountsOf = vi.fn(async (pid: string) => [fakeAccount(`${pid}-u`)]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitCatalog, chAwaitQuota, checkinAccountsOf, refreshAccountsOf }),
    );

    const r = await methods.syncAllQuota();

    expect(r.count).toBe(CH_QUOTA_PROVIDERS.size);
    expect(r.channels).toHaveLength(CH_QUOTA_PROVIDERS.size);
    expect(r.probed).toBe(CH_QUOTA_PROVIDERS.size);
    expect(r.written).toBe(CH_QUOTA_PROVIDERS.size);
    for (const pid of CH_QUOTA_PROVIDERS) {
      // ⚠️ 2026-12-24:自动路径（不传 force）守周期 —— chAwaitQuota 收到 false。
      expect(chAwaitQuota).toHaveBeenCalledWith(pid, `${pid}-u`, false);
    }
    expect(chAwaitCatalog).not.toHaveBeenCalled();
    expect(checkinAccountsOf).not.toHaveBeenCalled();
    expect(r.ok).toBe(true);
  });

  it("缺到期时间 → 不算成功(2026-11-16 定案:非 openai 渠道必须全部读到)", async () => {
    // 有额度数字、但没有 expires_at —— 正是启动后 due-first 失效的那种快照。
    // ⚠️ codearts 除外（2026-12-24 定案：它的 remaining 是上游真实值、到期是估算
    // 不采信，读到剩余即算读到）—— 它给正常快照，不参与本用例的「缺到期」场景。
    const noExpiry = { ...quotaSnap, expires_at: null };
    const chAwaitQuota = vi.fn(async (pid: string) =>
      pid === "codearts" ? { ...quotaSnap, credentialKey: "codearts/u" } : { ...noExpiry, credentialKey: `${pid}/u` },
    );
    const refreshAccountsOf = vi.fn(async (pid: string) => [fakeAccount(`${pid}-u`)]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, refreshAccountsOf }),
    );

    const r = await methods.syncAllQuota();

    // 除 codearts（2026-12-24 例外：remaining 真实、读到即算读到）外，有额度但
    // 缺到期 = 没读到 ⇒ 整体仍不完整、ok=false（codearts 单独算成功）。
    expect(r.written).toBe(1);
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain("不完整");
    const codeartsRow = ((r as { channels?: Array<{ provider: string; written: number }> }).channels ?? []).find(
      (c) => c.provider === "codearts",
    );
    expect(codeartsRow?.written).toBe(1);
  });

  it("非 openai 渠道只要有一个没全部读到 → 整体 ok=false", async () => {
    // trae 两个账号、其中一个失败；其余渠道全部正常。
    const chAwaitQuota = vi.fn(async (pid: string, username: string) =>
      pid === "trae" && username === "bad"
        ? { ...quotaSnap, remaining: null, error: "401" }
        : { ...quotaSnap, credentialKey: `${pid}/${username}` },
    );
    const refreshAccountsOf = vi.fn(async (pid: string) =>
      pid === "trae" ? [fakeAccount("ok"), fakeAccount("bad")] : [fakeAccount(`${pid}-u`)],
    );
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, refreshAccountsOf }),
    );

    const r = await methods.syncAllQuota();

    expect(r.written).toBeGreaterThan(0);
    // 关键：不能因为「有账号刷到了」就报 ok。
    expect(r.ok).toBe(false);
    expect(String(r.message)).toContain("不完整");
    expect(String(r.message)).toContain("trae");
  });
});

describe("syncChannel:兼容壳仍三段全跑", () => {
  /**
   * sensenova 的额度**不再是「缺项」**(2026-12-12)。
   *
   * 旧断言 `r.quota.status === "missing"` 锁的是「sensenova 没有额度协议」这个
   * 事实错误 —— 它明明有控制台 pool-usage 探针,只是没进 `CH_QUOTA_PROVIDERS`。
   * 后果不是少显示一个数字,而是:重启后 warmup 门刷不到它 → 到期恒 null →
   * `due-first` 把它沉到末位,第一条请求打到积分已耗尽的 codearts 吃 400。
   *
   * 现在它入集合、探针由装配层注入;本测试的 deps 不注入探针,所以走的是
   * 「有协议但拿不到数据」分支 —— 这正是要验的:它**不该再被判成无协议**。
   */
  it("sensenova:目录能拉、额度有协议(未注入探针→无数据)、无签到能力", async () => {
    const chAwaitCatalog = vi.fn(async () => catalogResult(5));
    const mergeCatalog = vi.fn(() => 5);
    const refreshAccountsOf = vi.fn(async () => [fakeAccount("u1")]);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitCatalog, mergeCatalog, refreshAccountsOf }),
    );

    const r = await methods.syncChannel("sensenova");

    expect(chAwaitCatalog).toHaveBeenCalledTimes(1);
    // quota 不再是 missing(它有协议);checkin 仍然缺项(它确实没有签到)。
    expect(r.missing).toEqual(["checkin"]);
    expect(r.catalog).toMatchObject({ status: "ok", count: 5, source: "api" });
    expect(r.checkin).toMatchObject({ supported: false });
    expect((r.quota as { status: string }).status).not.toBe("missing");
  });
});

/**
 * 回归(2026-12-12):**sensenova 必须在额度渠道集合里**。
 *
 * 真实故障:它不在 `CH_QUOTA_PROVIDERS`,`runQuotaSegment` 一进门就判
 * 「该渠道无额度协议」直接返回 —— `syncAllQuota` 从来没刷过它的额度。
 * 于是重启后 warmup 门刷不到 → 到期恒 null → `due-first` 把它沉到末位,
 * 第一条请求打到积分已耗尽的 codearts 上吃 400。
 *
 * 这条断言故意写死名字而不是遍历:漏掉哪个渠道是**具体**的错误,
 * 不是「集合大小不对」。
 */
describe("CH_QUOTA_PROVIDERS 覆盖(2026-12-12)", () => {
  it("含 sensenova —— 它有控制台 pool-usage 探针", () => {
    expect(CH_QUOTA_PROVIDERS.has("sensenova")).toBe(true);
  });

  it("含原有的 trae / workbuddy / minimax / codearts(不能被改回去)", () => {
    for (const pid of ["trae", "workbuddy", "minimax", "codearts"]) {
      expect(CH_QUOTA_PROVIDERS.has(pid)).toBe(true);
    }
  });

  it("含 astudio —— 每日积分需要随 syncAllQuota 刷新", () => {
    expect(CH_QUOTA_PROVIDERS.has("astudio")).toBe(true);
  });
});

/**
 * 回归（2026-12-23）：插件渠道的额度能力不能只看 `CH_QUOTA_PROVIDERS`。
 *
 * 用户报「workbuddy-ai 没有接通剩余额度读取和到期时间」：卡头「未采集」、账号行
 * 没有「剩余额度 / 最近到期」。根因是 runQuotaSegment / getProviderPage / 账号行 /
 * message 四处门禁只认 `CH_QUOTA_PROVIDERS`，而插件渠道（workbuddy-ai / workrally
 * 等运行期才知道 id）永远走不到 `chQuotaFetch` 的 plugin 分支（auth.usage）。
 *
 * 修法：`quotaCapable(pid)` = 内置额度集合 ∪ 已绑定插件渠道；插件没有 auth.usage
 * 时由 `pluginQuotaSnapshotOf` 记真实失败原因，不伪造数字。
 */
describe("插件渠道额度能力（2026-12-23 修 workbuddy-ai「未采集」）", () => {
  function ctxWithPlugin(pid: string): PanelContext {
    return {
      ...makeCtx(),
      pluginChannelOf: (p: string) => (p === pid ? { pluginProvider: pid } : undefined),
    } as unknown as PanelContext;
  }

  it("插件渠道 workbuddy-ai 不在 CH_QUOTA_PROVIDERS，syncChannelQuota 仍走额度探针", async () => {
    const chAwaitQuota = vi.fn(async () => ({ ...quotaSnap, credentialKey: "workbuddy-ai/workbuddy-ai" }));
    const methods = createChannelsMethods(
      ctxWithPlugin("workbuddy-ai"),
      makeDeps({ chAwaitQuota, refreshAccountsOf: vi.fn(async () => [fakeAccount("workbuddy-ai")]) }),
    );

    const r = await methods.syncChannelQuota("workbuddy-ai");

    // ⚠️ 2026-12-24 用户定案：不传 force = 守周期（false），探针照走、只是冷却闸
    // 内回缓存不打上游 —— 本用例验的是「插件渠道走额度探针」这条通路本身。
    expect(chAwaitQuota).toHaveBeenCalledWith("workbuddy-ai", "workbuddy-ai", false);
    expect(r.ok).toBe(true);
    expect(r.missing).toEqual([]);
    expect(r.quota).toMatchObject({ status: "ok" });
  });

  it("codearts 读到剩余但无到期（2026-12-24 定案）→ 算读到、ok=true、不记 error", async () => {
    // codearts 的 remaining 是上游真实值（package_credit_remain）、到期是插件
    // 相对估算不采信（expires_at 恒 null）⇒ runQuotaSegment 例外：读到剩余即算
    // 读到，到期未知只在回执 reason 里说明 —— 不让 syncAllQuota 误报「部分未刷新」。
    const noExpirySnap = { ...quotaSnap, credentialKey: "codearts/u", expires_at: null };
    const methods = createChannelsMethods(
      ctxWithPlugin("codearts"),
      makeDeps({
        chAwaitQuota: vi.fn(async () => noExpirySnap),
        refreshAccountsOf: vi.fn(async () => [fakeAccount("u")]),
      }),
    );

    const r = await methods.syncChannelQuota("codearts");

    expect(r.ok).toBe(true);
    expect(r.errors).toMatchObject({});
    expect(r.quota).toMatchObject({ status: "ok" });
    // 到期未知在回执 reason 里说明（不影响 ok 口径）
    expect(String((r.quota as { reason?: string }).reason ?? "")).toContain("到期未知");
  });

  it("非插件且不在 CH_QUOTA_PROVIDERS → 仍判 missing（原门禁不放开）", async () => {
    const chAwaitQuota = vi.fn(async () => null);
    const methods = createChannelsMethods(
      makeCtx(),
      makeDeps({ chAwaitQuota, refreshAccountsOf: vi.fn(async () => [fakeAccount("u")]) }),
    );

    const r = await methods.syncChannelQuota("openrouter");

    expect(chAwaitQuota).not.toHaveBeenCalled();
    expect((r.quota as { status: string }).status).toBe("missing");
    expect(r.missing).toEqual(["quota"]);
  });

  it("getProviderPage 对插件渠道返回 credits 与逐账号额度（不再 not_applicable）", async () => {
    const chQuotaCache = new Map([
      [
        "workbuddy-ai/workbuddy-ai",
        {
          fetchedAtMs: 1_800_000_000_000,
          snapshot: { ...quotaSnap, credentialKey: "workbuddy-ai/workbuddy-ai" },
        },
      ],
    ]);
    const chCreditsOf = vi.fn((snap: QuotaSnapshot) => ({
      left: snap.remaining,
      expires_at_ms: (snap.expires_at ?? 0) * 1000,
    }));
    const chMaybeFetchQuota = vi.fn(() => undefined);
    const methods = createChannelsMethods(
      ctxWithPlugin("workbuddy-ai"),
      makeDeps({
        chQuotaCache,
        chCreditsOf,
        chMaybeFetchQuota,
        accountsWithKey: vi.fn(async () => [{ hasKey: true, username: "workbuddy-ai" }]),
        channelAccountsOf: vi.fn(async () => [
          { label: "workbuddy-ai", credential_key: "workbuddy-ai/workbuddy-ai" },
        ]),
        mergedChannelModels: vi.fn(() => []),
        getClientPathsImpl: vi.fn(async () => ({ channels: [] })),
      }),
    );

    const page = await methods.getProviderPage("workbuddy-ai");

    expect(page.credits?.not_applicable).not.toBe(true);
    expect(chCreditsOf).toHaveBeenCalled();
    expect((page.accounts[0] as { credits?: unknown }).credits).not.toBeNull();
    expect(chMaybeFetchQuota).toHaveBeenCalledWith("workbuddy-ai", "workbuddy-ai", false);
  });
});
