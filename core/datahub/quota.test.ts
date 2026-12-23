import { describe, it, expect, beforeEach } from "vitest";
import { afterEach, vi } from "vitest";
import { QuotaHub, quotaRollupOf, SCHEDULER_DAY_END_PROVIDERS } from "./quota.js";
import { beijingDayEndSecondsOf } from "./day-end.js";
import type { QuotaSnapshot } from "../collector/quota.js";

function snap(over: Partial<QuotaSnapshot> & { credentialKey: string }): QuotaSnapshot {
  return {
    remaining: null,
    limit: null,
    expires_at: null,
    fetched_at: 1000,
    packs: [],
    error: null,
    ...over,
  };
}

describe("quotaRollupOf", () => {
  it("到期取最早、积分取总和、error 快照照样参与", () => {
    const map = quotaRollupOf([
      snap({ credentialKey: "trae/a", remaining: 100, expires_at: 2000, error: "429" }),
      snap({ credentialKey: "trae/b", remaining: 50, expires_at: 1500 }),
      snap({ credentialKey: "trae/c", remaining: null, expires_at: null }),
    ]);
    const r = map.get("trae")!;
    expect(r.accounts).toBe(3);
    expect(r.remaining).toBe(150); // 100 + 50，null 不累加
    expect(r.expires_at).toBe(1500); // 最早
    expect(r.fetched_at).toBe(1000);
  });

  it("全是 null 时 remaining/expires_at 保持 null（不谎报 0）", () => {
    const r = quotaRollupOf([snap({ credentialKey: "astudio/a" })]).get("astudio")!;
    expect(r.remaining).toBeNull();
    expect(r.expires_at).toBeNull();
  });
});

describe("QuotaHub", () => {
  let hub: QuotaHub;
  beforeEach(() => {
    hub = new QuotaHub();
  });

  it("table(): 逐账号行 + provider 聚合行", () => {
    hub.set("trae/a", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "trae/a", remaining: 100, expires_at: 2000 }),
    });
    hub.set("trae/b", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "trae/b", remaining: 50, expires_at: 1500 }),
    });
    const t = hub.table();
    expect(t["trae/a"]?.expires_at).toBe(2000);
    expect(t["trae"]?.expires_at).toBe(1500); // 聚合取最早
    expect(t["trae"]?.remaining).toBe(150);
  });

  it("table(): sensenova 比例只补 w5/w7，不伪造 remaining/limit", () => {
    hub.setPoolRatios("u1", { w5: 0.5, w7: null });
    const t = hub.table();
    expect(t["sensenova/u1"]).toEqual({ w5_ratio: 0.5 });
    expect(t["sensenova/u1"]?.remaining).toBeUndefined();
  });

  it("table(): sensenova 比例与已有快照合并，不覆盖 remaining", () => {
    hub.set("sensenova/u1", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "sensenova/u1", remaining: 7, expires_at: 3000 }),
    });
    hub.setPoolRatios("u1", { w5: 0.5, w7: 0.25 });
    const t = hub.table();
    expect(t["sensenova/u1"]?.remaining).toBe(7);
    expect(t["sensenova/u1"]?.w5_ratio).toBe(0.5);
    expect(t["sensenova/u1"]?.w7_ratio).toBe(0.25);
  });

  /**
   * 回归(2026-12-12):**只写比例、不写快照 → 调度器看不到这个号的到期**。
   *
   * 真实故障:`panel/sensenova.ts` 的 `fetchPoolWith` 曾经只调 `setPoolRatios`,
   * 于是 `table()` 里既没有 `sensenova/<账号>` 行,`quotaRollupOf()` 也收不到
   * 快照 → 连裸 `sensenova` 聚合行都不生成(due-first 一律「到期未知」)。
   * 当时改了 `expires_at` 的计算却完全不生效 —— 值算对了,但没进表。
   */
  it("只写比例不写快照 → 没有逐账号行、也没有 provider 聚合行(必须同时写快照)", () => {
    hub.setPoolRatios("u1", { w5: 0.5, w7: 0.5 });
    hub.setPoolRatios("u2", { w5: 0.5, w7: 0.5 });
    const t = hub.table();
    // 逐账号行只有比例字段,没有 expires_at
    expect(t["sensenova/u1"]?.expires_at).toBeUndefined();
    expect(t["sensenova/u2"]?.expires_at).toBeUndefined();
    // ⚠️ 关键:没有裸 provider 聚合行 —— 这正是「到期未知」的根因
    expect(t["sensenova"]).toBeUndefined();
  });

  it("写了快照之后 → 逐账号行有 expires_at,且生成 provider 聚合行", () => {
    hub.set("sensenova/u1", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "sensenova/u1", remaining: 100, expires_at: 3000 }),
    });
    hub.set("sensenova/u2", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "sensenova/u2", remaining: 50, expires_at: 2000 }),
    });
    hub.setPoolRatios("u1", { w5: 0.5, w7: 0.5 });
    const t = hub.table();
    expect(t["sensenova/u1"]?.expires_at).toBe(3000);
    expect(t["sensenova/u2"]?.expires_at).toBe(2000);
    // 聚合行存在,到期取最早
    expect(t["sensenova"]?.expires_at).toBe(2000);
    // 比例仍与快照合并在同一行,互不覆盖
    expect(t["sensenova/u1"]?.w5_ratio).toBe(0.5);
    expect(t["sensenova/u1"]?.remaining).toBe(100);
  });

  it("expires_at 为 null 的快照 → 不写该字段(不能变成 0)", () => {
    // 额度用光的号给 null 表示「沉底」;写成 0 会被 due-first 当成「立刻到期」置顶。
    hub.set("sensenova/u1", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "sensenova/u1", remaining: 0, expires_at: null }),
    });
    const t = hub.table();
    expect(t["sensenova/u1"]?.expires_at).toBeUndefined();
  });

  it("table(): sensenova 分层窗口剩余 w5/w7 白名单透传,null 不谎报(2026-12-13)", () => {
    // 用户 2026-12-13 定案:同到期按剩余额度平局裁决(sensenova 先 5h 后周)。
    // panel 侧把通用池窗口剩余写进快照,table() 必须按字段名透传给调度器,
    // 否则值算对了却进不了 `_quotas`(同 w5_ratio/w7_ratio 的通路教训)。
    hub.set("sensenova/u1", {
      fetchedAtMs: 1000,
      snapshot: snap({
        credentialKey: "sensenova/u1",
        remaining: 900,
        expires_at: 3000,
        w5_remaining: 119839,
        w7_remaining: 914851,
      }),
    });
    hub.set("sensenova/u2", {
      fetchedAtMs: 1000,
      snapshot: snap({
        credentialKey: "sensenova/u2",
        remaining: 50,
        expires_at: 3000,
        // 窗口读不到 → null:不能透传成 0(调度器会当「剩余 0」参与降序比较)
        w5_remaining: null,
        w7_remaining: null,
      }),
    });
    const t = hub.table();
    expect(t["sensenova/u1"]?.w5_remaining).toBe(119839);
    expect(t["sensenova/u1"]?.w7_remaining).toBe(914851);
    expect(t["sensenova/u2"]?.w5_remaining).toBeUndefined();
    expect(t["sensenova/u2"]?.w7_remaining).toBeUndefined();
    // ⚠️ provider 聚合行**不**带分层字段:跨账号窗口求和无意义,
    // 凭据级读不到时调度器按「未知」处理(排已知之后,不惩罚成 0)。
    expect(t["sensenova"]?.w5_remaining).toBeUndefined();
    expect(t["sensenova"]?.remaining).toBe(950);
  });

  it("snapshotsForFreshness / summary 读的是同一份存储", () => {
    hub.set("workbuddy/a", {
      fetchedAtMs: 1000,
      snapshot: snap({ credentialKey: "workbuddy/a", expires_at: 2000 }),
    });
    const fresh = hub.snapshotsForFreshness();
    expect(fresh).toHaveLength(1);
    expect(fresh[0]?.expires_at).toBe(2000);
    expect(hub.summary(5000)).toEqual({ total: 1, withExpiry: 1, newestAgeMs: 4000 });
  });

  it("delete / clear 清理所有状态（含 sensenova 比例）", () => {
    hub.set("a/b", { fetchedAtMs: 1, snapshot: snap({ credentialKey: "a/b" }) });
    hub.setPoolRatios("u", { w5: 1, w7: 1 });
    expect(hub.delete("a/b")).toBe(true);
    hub.clear();
    expect(hub.poolRatios().size).toBe(0);
    expect(hub.size).toBe(0);
  });
});

// ── 2026-12-23 用户新定案：展示与调度分离 ──
// 「放弃插件的估算值，因为上游读不到准确值不如不提供；workrally 也放弃计算
// 到期时间和积分，调度时视为本日 23:59；未计算时显示 '-' 即可」。
// 展示快照保持 expires_at/remaining = null；只有调度投影 table() 给
// codearts/workrally 补本日北京 23:59:59。
describe("调度投影日界（2026-12-23 新定案）", () => {
  /** 北京 2026-12-23 20:18:23 = 2026-12-23T12:18:23Z。 */
  const NOW_MS = Date.parse("2026-12-23T12:18:23Z");
  const DAY_END_S = Date.parse("2026-12-23T15:59:59Z") / 1000;

  afterEach(() => vi.useRealTimers());

  it("beijingDayEndSecondsOf：UTC 日期 ≠ 北京日期时按北京算", () => {
    expect(beijingDayEndSecondsOf(Math.floor(NOW_MS / 1000))).toBe(DAY_END_S);
    expect(beijingDayEndSecondsOf(Date.parse("2026-12-16T17:00:00Z") / 1000)).toBe(
      Date.parse("2026-12-17T15:59:59Z") / 1000,
    );
  });

  it("codearts/workrally 展示快照 null → 调度表逐账号行与 provider 聚合行都是本日 23:59:59", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_MS));
    const hub = new QuotaHub();
    for (const provider of SCHEDULER_DAY_END_PROVIDERS) {
      hub.set(`${provider}/u`, {
        fetchedAtMs: NOW_MS,
        snapshot: snap({ credentialKey: `${provider}/u`, remaining: null, expires_at: null }),
      });
    }
    const t = hub.table();
    for (const provider of SCHEDULER_DAY_END_PROVIDERS) {
      expect(t[`${provider}/u`]?.expires_at).toBe(DAY_END_S);
      expect(t[provider]?.expires_at).toBe(DAY_END_S);
      // 展示快照一字未动
      expect(hub.get(`${provider}/u`)?.snapshot.expires_at).toBeNull();
      expect(hub.get(`${provider}/u`)?.snapshot.remaining).toBeNull();
    }
    // 新鲜度/摘要也按调度口径看得到到期（否则每请求都会误判「排序键为空」）
    expect(hub.snapshotsForFreshness().map((s) => s.expires_at)).toEqual([DAY_END_S, DAY_END_S]);
    expect(hub.summary(NOW_MS).withExpiry).toBe(2);
  });

  it("普通 provider 与失败快照都不被补日界", () => {
    vi.useFakeTimers();
    vi.setSystemTime(new Date(NOW_MS));
    const hub = new QuotaHub();
    hub.set("workbuddy-ai/u", {
      fetchedAtMs: NOW_MS,
      snapshot: snap({ credentialKey: "workbuddy-ai/u", remaining: 7, expires_at: 1_900_000_000 }),
    });
    hub.set("codearts/failed", {
      fetchedAtMs: NOW_MS,
      snapshot: snap({ credentialKey: "codearts/failed", error: "探针失败" }),
    });
    const t = hub.table();
    expect(t["workbuddy-ai/u"]?.expires_at).toBe(1_900_000_000);
    expect(t["workbuddy-ai"]?.expires_at).toBe(1_900_000_000);
    expect(t["codearts/failed"]?.expires_at).toBeUndefined();
    expect(t["codearts"]?.expires_at).toBeUndefined();
  });
});
