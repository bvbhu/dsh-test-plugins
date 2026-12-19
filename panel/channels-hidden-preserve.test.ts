/**
 * 渠道模型保存不得重置 `real_model.hidden` 的回归(2026-12-19 用户实测)。
 *
 * 缺陷:`upsertRealModelRow` 被 `setChannelModels`(整批)与 `setChannelModel`
 * (单行实时)共用,却无条件写 `hidden: 0`。用户在部署页把某模型设成 hidden=1
 * (不列入 /v1/models)后,只要在渠道页改名/改窗口/改视觉再保存,这一行就被
 * 强制写回 0,模型重新出现在模型列表。
 *
 * 修法:已存在行保留原 `hidden`,新行才默认 0。真正的 hidden 翻转仍走
 * `setModelExposure` 那条明确动作,不在这里碰,也不改 `exposed` 的登记/删行口径。
 */
import { describe, expect, it, vi } from "vitest";
import { createChannelsMethods } from "./channels-methods.js";
import type { ChannelsMethodsDeps } from "./channels-methods.js";
import type { PanelContext } from "./context.js";

/** 内存版 real_model(与 `core/db/database.ts` 的 facade 同接口)。 */
function makeRealModelDb(
  initial: Array<[string, string, Record<string, unknown>]> = [],
): { db: PanelContext["db"]; rows: Map<string, Record<string, unknown>> } {
  const rows = new Map<string, Record<string, unknown>>();
  const key = (p: string, m: string) => `${p}/${m}`;
  for (const [provider, model, fields] of initial) {
    rows.set(key(provider, model), { provider, model, ...fields });
  }
  const writes = new Map<string, string>();
  const db = {
    setting: {
      get: (k: string) => (writes.has(k) ? { v: writes.get(k) } : undefined),
      set: (k: string, v: string) => {
        writes.set(k, v);
      },
    },
    realModel: {
      get: (p: string, m: string) => rows.get(key(p, m)),
      set: (row: Record<string, unknown>) => {
        rows.set(key(String(row.provider), String(row.model)), row);
      },
      update: (row: Record<string, unknown>) => {
        const k = key(String(row.provider), String(row.model));
        rows.set(k, { ...(rows.get(k) ?? {}), ...row });
      },
      delete: (p: string, m: string) => rows.delete(key(p, m)),
      listByProvider: (p: string) => [...rows.values()].filter((r) => r.provider === p),
    },
  };
  return { db: db as unknown as PanelContext["db"], rows };
}

function makeDeps(): ChannelsMethodsDeps {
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
    chAwaitCatalog: vi.fn(async () => ({ entries: [], source: "api", warnings: [] })),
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
  return deps as unknown as ChannelsMethodsDeps;
}

function setup(initial: Array<[string, string, Record<string, unknown>]> = []) {
  const { db, rows } = makeRealModelDb(initial);
  const ctx = {
    db,
    registry: { getProvider: () => undefined },
    scheduler: { invalidate: vi.fn() },
    syncRegistry: vi.fn(),
  } as unknown as PanelContext;
  return { methods: createChannelsMethods(ctx, makeDeps()), rows };
}

/** 部署页设成 hidden=1 的一行(用户已取消列入 /v1/models)。 */
function hiddenRow(hidden: number): Record<string, unknown> {
  return {
    provider: "workbuddy",
    model: "glm-5.3-flash",
    name: "GLM-5.3-Flash",
    supports_vision: 0,
    max_input_tokens: 1_000_000,
    max_output_tokens: 131_072,
    hidden,
    concurrency: 2,
    supported_reasoning_efforts: null,
    reasoning_allows_off: null,
  };
}

const MODEL = "workbuddy/glm-5.3-flash";

describe("渠道模型保存保留 hidden(不重置部署页的隐藏状态)", () => {
  describe("setChannelModel(单行实时保存)", () => {
    it("保存已有 hidden=1 行(改名/改窗口)后 hidden 仍为 1", async () => {
      const { methods, rows } = setup([["workbuddy", "glm-5.3-flash", hiddenRow(1)]]);
      const r = await methods.setChannelModel("workbuddy", {
        id: MODEL,
        name: "新名字",
        vision: true,
        context_window: 512_000,
        exposed: true,
      });
      expect(r.ok).toBe(true);
      const row = rows.get("workbuddy/glm-5.3-flash")!;
      expect(row.hidden).toBe(1);
      // 声明字段照常落库(确认这确实走了一次 upsert,而不是没动)。
      expect(row.name).toBe("新名字");
      expect(row.max_input_tokens).toBe(512_000);
    });

    it("新建行 hidden=0", async () => {
      const { methods, rows } = setup();
      const r = await methods.setChannelModel("workbuddy", {
        id: MODEL,
        name: "GLM-5.3-Flash",
        exposed: true,
      });
      expect(r.ok).toBe(true);
      expect(rows.get("workbuddy/glm-5.3-flash")!.hidden).toBe(0);
    });

    it("exposed=false 仍删行(删除口径不变)", async () => {
      const { methods, rows } = setup([["workbuddy", "glm-5.3-flash", hiddenRow(1)]]);
      const r = await methods.setChannelModel("workbuddy", { id: MODEL, exposed: false });
      expect(r.ok).toBe(true);
      expect(rows.has("workbuddy/glm-5.3-flash")).toBe(false);
    });
  });

  describe("setChannelModels(整批保存)", () => {
    it("清单内已有 hidden=1 行保存后 hidden 仍为 1", async () => {
      const { methods, rows } = setup([["workbuddy", "glm-5.3-flash", hiddenRow(1)]]);
      const r = await methods.setChannelModels("workbuddy", [
        { id: MODEL, name: "新名字", context_window: 512_000 },
      ]);
      expect(r.ok).toBe(true);
      const row = rows.get("workbuddy/glm-5.3-flash")!;
      expect(row.hidden).toBe(1);
      expect(row.name).toBe("新名字");
      expect(row.max_input_tokens).toBe(512_000);
    });

    it("新建行 hidden=0", async () => {
      const { methods, rows } = setup();
      const r = await methods.setChannelModels("workbuddy", [
        { id: MODEL, name: "GLM-5.3-Flash" },
      ]);
      expect(r.ok).toBe(true);
      expect(rows.get("workbuddy/glm-5.3-flash")!.hidden).toBe(0);
    });

    it("清单外 hidden=1 行仍按整批口径删除", async () => {
      const { methods, rows } = setup([["workbuddy", "glm-5.3-flash", hiddenRow(1)]]);
      const r = await methods.setChannelModels("workbuddy", [
        { id: "workbuddy/other-model" },
      ]);
      expect(r.ok).toBe(true);
      expect(rows.has("workbuddy/glm-5.3-flash")).toBe(false);
    });
  });
});
