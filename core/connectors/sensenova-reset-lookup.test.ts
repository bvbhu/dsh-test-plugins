/**
 * 限流恢复时刻的**取数编排**（A 读缓存 / B 兜底现查 + 60s 节流）。
 *
 * 2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带重置时间；没有就由
 * 连接器读」—— 上游 429 body 里没有任何时间信息，恢复时刻只在额度接口的
 * `reset_at` 里。
 *
 * 纪律：零真实网络（B 路径的查账函数是测试替身）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import { quotaHub } from "../datahub/quota.js";
import {
  clearSensenovaResetLookupCache,
  sensenovaRateLimitResetAt,
  sensenovaResetAtFromHub,
  SENSENOVA_RESET_LOOKUP_THROTTLE_MS,
} from "./sensenova-reset.js";

const NOW = 1_800_000_000;

/** 在额度中心里放一条 sensenova 快照（模拟额度刷新写过）。 */
function seedSnapshot(
  username: string,
  snapshot: {
    expires_at?: number | null;
    w5_remaining?: number | null;
    w7_remaining?: number | null;
    w5_reset_at?: number | null;
    w7_reset_at?: number | null;
  },
): void {
  quotaHub.set(`sensenova/${username}`, {
    fetchedAtMs: Date.now(),
    snapshot: {
      credentialKey: `sensenova/${username}`,
      remaining: null,
      limit: null,
      expires_at: null,
      fetched_at: Math.floor(Date.now() / 1000),
      packs: [],
      error: null,
      ...snapshot,
    },
  });
}

afterEach(() => {
  quotaHub.clear();
  clearSensenovaResetLookupCache();
  vi.useRealTimers();
});

describe("sensenovaRateLimitResetAt：A 读缓存优先", () => {
  it("缓存里有 5h 见底 ⇒ 直接用缓存，**不打上游**", async () => {
    seedSnapshot("u1", {
      w5_remaining: 0,
      w7_remaining: 500_000,
      w5_reset_at: NOW + 600,
      w7_reset_at: NOW + 86_400,
      expires_at: NOW + 600,
    });
    const lookup = vi.fn(async () => null);
    const at = await sensenovaRateLimitResetAt("u1", NOW, lookup);
    expect(at).toBe(NOW + 600);
    // ⚠️ A 路径命中 ⇒ 零上游调用。
    expect(lookup).not.toHaveBeenCalled();
  });

  it("缓存里没有该账号 ⇒ 走 B 兜底现查", async () => {
    const lookup = vi.fn(async () => ({
      w5_remaining: 0,
      w7_remaining: 100,
      w5_reset_at: NOW + 300,
      w7_reset_at: NOW + 86_400,
    }));
    const at = await sensenovaRateLimitResetAt("u1", NOW, lookup);
    expect(at).toBe(NOW + 300);
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("B 兜底：同一账号 60s 内第二次限流 ⇒ **不再打**上游（节流生效）", async () => {
    const lookup = vi.fn(async () => ({
      w5_remaining: 0,
      w7_remaining: 100,
      w5_reset_at: NOW + 300,
      w7_reset_at: NOW + 86_400,
    }));
    const first = await sensenovaRateLimitResetAt("u1", NOW, lookup);
    expect(first).toBe(NOW + 300);
    expect(lookup).toHaveBeenCalledTimes(1);

    // 第二次（限流风暴里的下一次）⇒ 节流 ⇒ 不打上游，给不出时刻。
    const second = await sensenovaRateLimitResetAt("u1", NOW + 1, lookup);
    expect(second).toBeNull();
    expect(lookup).toHaveBeenCalledTimes(1);
  });

  it("节流窗口过后 ⇒ 允许再查一次", async () => {
    vi.useFakeTimers();
    vi.setSystemTime(0);
    const lookup = vi.fn(async () => ({
      w5_remaining: 0,
      w7_remaining: 100,
      w5_reset_at: NOW + 300,
      w7_reset_at: NOW + 86_400,
    }));
    await sensenovaRateLimitResetAt("u1", NOW, lookup);
    expect(lookup).toHaveBeenCalledTimes(1);
    // 推进超过节流窗口。
    vi.advanceTimersByTime(SENSENOVA_RESET_LOOKUP_THROTTLE_MS + 1);
    await sensenovaRateLimitResetAt("u1", NOW + 1, lookup);
    expect(lookup).toHaveBeenCalledTimes(2);
  });

  it("B 兜底抛错 ⇒ 如实给不出（null），**不影响请求本身**", async () => {
    const lookup = vi.fn(async () => {
      throw new Error("上游 500");
    });
    const at = await sensenovaRateLimitResetAt("u1", NOW, lookup);
    expect(at).toBeNull();
  });

  it("没有兜底函数（只有 A 路径）⇒ 缓存读不到就给 null", async () => {
    expect(await sensenovaRateLimitResetAt("u1", NOW)).toBeNull();
  });

  it("B 兜底查到的结果**不写回缓存**（缓存形状由额度刷新路径维护）", async () => {
    const lookup = vi.fn(async () => ({
      w5_remaining: 0,
      w5_reset_at: NOW + 300,
    }));
    await sensenovaRateLimitResetAt("u1", NOW, lookup);
    // 缓存里仍然没有这个账号 —— 免得「部分快照」冒充「完整快照」。
    expect(quotaHub.get("sensenova/u1")).toBeUndefined();
  });
});

/**
 * `sensenovaResetAtFromHub`：**只读 A 路径**的包装（2026-12-20 插件迁出用）。
 *
 * 产物要移植到插件后，宿主经 `options.resetAtOf` 把这份只读查询交给插件：
 * 插件在自己的 429 错误路径上只读缓存，**不兜底现查**（风控时不该再打上游）。
 * 本组锁住：读什么、怎么取时刻、已过期给 null、无兜底函数。
 */
describe("sensenovaResetAtFromHub：只读缓存（不兜底现查）", () => {
  it("缓存里 5h 见底 ⇒ 返回该窗口 reset_at（epoch 秒）", () => {
    seedSnapshot("u2", {
      w5_remaining: 0,
      w7_remaining: 500_000,
      w5_reset_at: NOW + 600,
      w7_reset_at: NOW + 86_400,
      expires_at: NOW + 600,
    });
    expect(sensenovaResetAtFromHub("u2", NOW)).toBe(NOW + 600);
  });

  it("两窗口都见底 ⇒ 取**较晚**的 reset_at（两侧都回满才恢复）", () => {
    seedSnapshot("u2", {
      w5_remaining: 0,
      w7_remaining: 0,
      w5_reset_at: NOW + 600,
      w7_reset_at: NOW + 86_400,
      expires_at: NOW + 600,
    });
    expect(sensenovaResetAtFromHub("u2", NOW)).toBe(NOW + 86_400);
  });

  it("窗口未耗尽 ⇒ 回落 expires_at", () => {
    seedSnapshot("u2", {
      w5_remaining: 100,
      w7_remaining: 100,
      w5_reset_at: NOW + 600,
      w7_reset_at: NOW + 86_400,
      expires_at: NOW + 300,
    });
    expect(sensenovaResetAtFromHub("u2", NOW)).toBe(NOW + 300);
  });

  it("时刻已过去 ⇒ null", () => {
    seedSnapshot("u2", {
      w5_remaining: 0,
      w5_reset_at: NOW - 1,
      expires_at: NOW - 1,
    });
    expect(sensenovaResetAtFromHub("u2", NOW)).toBeNull();
  });

  it("缓存里没有该账号 ⇒ null（**不兜底现查**）", () => {
    expect(sensenovaResetAtFromHub("nobody", NOW)).toBeNull();
  });
});
