/**
 * 额度预热门的口径测试。
 *
 * 钉四件事：**只刷一次**（并发共享）、**先刷后放行**（wait 不 resolve 就不许调度）、
 * **超时挡住请求**（刷新未完成时绝不拿旧快照放行）、结果可重复读。
 */

import { describe, expect, it, vi } from "vitest";

import { createWarmupGate } from "./warmup-gate.js";

/** 只收集 warn/info，不往 stdout 打。 */
const quiet = { warn: vi.fn(), info: vi.fn() };

describe("createWarmupGate", () => {
  it("首次 wait 触发刷新，成功则 ok=true", async () => {
    const refresh = vi.fn(async () => undefined);
    const gate = createWarmupGate({ refresh, logger: quiet });
    const out = await gate.wait();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(out.ok).toBe(true);
    expect(out.timedOut).toBe(false);
    expect(out.error).toBeNull();
  });

  it("并发 wait 共享同一次刷新（不打 N 轮上游）", async () => {
    let calls = 0;
    const refresh = async (): Promise<void> => {
      calls += 1;
      await new Promise((r) => setTimeout(r, 20));
    };
    const gate = createWarmupGate({ refresh, logger: quiet });
    const [a, b, c] = await Promise.all([gate.wait(), gate.wait(), gate.wait()]);
    expect(calls).toBe(1);
    expect(a).toBe(b);
    expect(b).toBe(c);
  });

  it("wait 未 resolve 前不许调度（先刷后放行）", async () => {
    let release!: () => void;
    const refresh = (): Promise<void> => new Promise<void>((r) => (release = r));
    const gate = createWarmupGate({ refresh, logger: quiet });
    const pending = gate.wait();
    expect(gate.settled()).toBe(false);
    expect(gate.outcome()).toBeNull();
    release();
    const out = await pending;
    expect(out.ok).toBe(true);
    expect(gate.settled()).toBe(true);
    expect(gate.outcome()).toBe(out);
  });

  it("刷新抛错 → 放行，ok=false 且带原因", async () => {
    const refresh = async (): Promise<void> => {
      throw new Error("上游 502");
    };
    const gate = createWarmupGate({ refresh, logger: quiet });
    const out = await gate.wait();
    expect(out.ok).toBe(false);
    expect(out.timedOut).toBe(false);
    expect(out.error).toContain("上游 502");
  });

  it("超时 → 挡住请求，绝不拿旧快照放行（刷新仍后台跑）", async () => {
    let release!: () => void;
    const refresh = (): Promise<void> => new Promise<void>((r) => (release = r));
    const gate = createWarmupGate({ refresh, logger: quiet, timeoutMs: 10 });
    const pending = gate.wait();
    // 超时诊断先到，但 wait() 一直挂着：绝不在 refresh 未完成时放行请求。
    let rejected = false;
    pending.catch(() => { rejected = true; });
    await new Promise((r) => setTimeout(r, 25));
    expect(rejected).toBe(false);
    expect(gate.settled()).toBe(false);
    // 后台刷新结束后门才真正 settled；此前的挂起就是「不放行」。
    release();
    await pending;
    expect(gate.settled()).toBe(true);
    expect(gate.outcome()?.timedOut).toBe(false);
  });

  it("失败后再次 wait 不重试（结果稳定，不反复打上游）", async () => {
    const refresh = vi.fn(async () => {
      throw new Error("boom");
    });
    const gate = createWarmupGate({ refresh, logger: quiet });
    const first = await gate.wait();
    const again = await gate.wait();
    expect(refresh).toHaveBeenCalledTimes(1);
    expect(first.ok).toBe(false);
    expect(again.ok).toBe(false);
  });

  it("elapsedMs 用注入时钟算（不依赖真实时间）", async () => {
    let t = 1000;
    const refresh = async (): Promise<void> => {
      t += 250;
    };
    const gate = createWarmupGate({ refresh, logger: quiet, now: () => t });
    const out = await gate.wait();
    expect(out.elapsedMs).toBe(250);
  });

  // ── 2026-12-15「会话空转」三道护栏（单飞 / 到点放行 / 失败退避）──

  it("单飞：已有一轮在跑时，后到的 wait 并入而不开第二轮", async () => {
    let release!: () => void;
    let calls = 0;
    const refresh = (): Promise<void> => {
      calls += 1;
      return new Promise<void>((r) => (release = r));
    };
    const gate = createWarmupGate({ refresh, needsRefresh: () => true, logger: quiet });
    const first = gate.wait();
    const second = gate.wait();
    await new Promise((r) => setTimeout(r, 5));
    expect(calls).toBe(1);
    release();
    const [a, b] = await Promise.all([first, second]);
    expect(a).toBe(b);
    expect(calls).toBe(1);
  });

  it("failOpenMs 到点放行，不 throw；刷新留后台跑完", async () => {
    let release!: () => void;
    const refresh = vi.fn((): Promise<void> => new Promise<void>((r) => (release = r)));
    const gate = createWarmupGate({ refresh, logger: quiet, failOpenMs: 10 });
    const out = await gate.wait();
    expect(out.ok).toBe(false);
    expect(out.timedOut).toBe(true);
    expect(out.error).toContain("放行");
    // 放行 ≠ 结束：后台那一轮还在跑，门本身仍是未 settled。
    expect(gate.settled()).toBe(false);
    expect(refresh).toHaveBeenCalledTimes(1);
    release();
    await new Promise((r) => setTimeout(r, 5));
    expect(gate.settled()).toBe(true);
    expect(gate.outcome()?.ok).toBe(true);
  });

  it("连续失败按指数退避（60s → 120s），不给上游自加压", async () => {
    let t = 1_000_000;
    const refresh = vi.fn(async (): Promise<void> => {
      throw new Error("刷新不完整");
    });
    const gate = createWarmupGate({
      refresh,
      needsRefresh: () => true,
      logger: quiet,
      now: () => t,
      retryAfterMs: 60_000,
    });
    await gate.wait(); // 首次：刷一轮（失败）
    expect(refresh).toHaveBeenCalledTimes(1);
    t += 30_000;
    await gate.wait(); // 退避内
    expect(refresh).toHaveBeenCalledTimes(1);
    t += 31_000;
    await gate.wait(); // 累计 61s ≥ 60s → 第二轮
    expect(refresh).toHaveBeenCalledTimes(2);
    t += 61_000;
    const skipped = await gate.wait(); // 两连败 → 退避翻到 120s
    expect(refresh).toHaveBeenCalledTimes(2);
    expect(skipped.reason).toBe("throttled");
    t += 61_000;
    await gate.wait(); // 累计 122s ≥ 120s → 第三轮
    expect(refresh).toHaveBeenCalledTimes(3);
  });
});
