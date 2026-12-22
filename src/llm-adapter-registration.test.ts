/**
 * `llm-adapter-registration` 的回归测试。
 *
 * 重点保的是用户 2026-12-21 报的那个故障形态：**HMR 重组期间 adapter 不能消失**。
 * DSH 的顺序固定是「先 dispose 旧行、再 apply 新行」，所以这里按同样顺序模拟，
 * 断言「dispose 之后、新一代注册之前」旧句柄**没有被调用**（注册仍在）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  ADAPTER_HANDOVER_GRACE_MS,
  adapterSlot,
  resetAdapterSlot,
  takeOverAdapterRegistration,
  type AdapterSlot,
} from "./llm-adapter-registration.js";

/** 造一个「宿主侧」的注销句柄：被调用即视为注销。 */
function fakeDisposer(name: string, calls: string[]): () => void {
  return () => {
    calls.push(name);
  };
}

/** 只收集日志的 sink。 */
function logs() {
  const info: string[] = [];
  const warn: string[] = [];
  return {
    info,
    warn,
    sink: {
      info: (m: string) => info.push(m),
      warn: (m: string, ...rest: unknown[]) => warn.push([m, ...rest.map(String)].join(" ")),
    },
  };
}

describe("adapterSlot", () => {
  afterEach(() => {
    resetAdapterSlot();
  });

  it("同一进程重复取到同一个槽（HMR 换模块实例也共享）", () => {
    expect(adapterSlot()).toBe(adapterSlot());
  });

  it("resetAdapterSlot 清空句柄与 stale 标记", () => {
    const slot = adapterSlot();
    slot.handle = () => {};
    slot.stale = true;
    resetAdapterSlot(slot);
    expect(slot.handle).toBeNull();
    expect(slot.stale).toBe(false);
  });
});

describe("takeOverAdapterRegistration", () => {
  let slot: AdapterSlot;

  beforeEach(() => {
    slot = { handle: null, stale: false };
    vi.useFakeTimers();
  });

  afterEach(() => {
    vi.useRealTimers();
    resetAdapterSlot(slot);
  });

  it("首次注册：直接登记句柄，日志用 registered 文案", () => {
    const calls: string[] = [];
    const log = logs();
    const reg = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("first", calls),
      log: log.sink,
    });
    expect(reg.handle).not.toBeNull();
    expect(slot.handle).toBe(reg.handle);
    expect(slot.stale).toBe(false);
    expect(calls).toEqual([]);
    expect(log.info[0]).toContain('registered as "as-one"');
  });

  it("★ dispose 后**不注销**（重建期间注册必须还在）", () => {
    const calls: string[] = [];
    const reg = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen1", calls),
    });
    reg.dispose();
    // 关键断言：此刻旧 adapter 仍在注册表里 —— 这正是原故障的反面。
    expect(calls).toEqual([]);
    expect(slot.handle).toBe(reg.handle);
    expect(slot.stale).toBe(true);
  });

  it("★ 新一代接管：同步「注销旧的 → 注册新的」，日志用接管文案", () => {
    const calls: string[] = [];
    const log = logs();
    const gen1 = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen1", calls),
      log: log.sink,
    });
    gen1.dispose(); // HMR：先 dispose 旧行
    const gen2 = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen2", calls),
      log: log.sink,
    });
    expect(calls).toEqual(["gen1"]); // 旧的在接管时被摘掉
    expect(slot.handle).toBe(gen2.handle);
    expect(slot.stale).toBe(false);
    expect(log.info.at(-1)).toContain("已接管上一代注册");
  });

  it("行被真正卸载（没有新一代）：宽限期后兜底注销", () => {
    const calls: string[] = [];
    const reg = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen1", calls),
    });
    reg.dispose();
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(ADAPTER_HANDOVER_GRACE_MS - 1);
    expect(calls).toEqual([]);
    vi.advanceTimersByTime(1);
    expect(calls).toEqual(["gen1"]);
    expect(slot.handle).toBeNull();
    expect(slot.stale).toBe(false);
  });

  it("宽限期内已有新一代接管 → 兜底定时器不得误摘别人的注册", () => {
    const calls: string[] = [];
    const gen1 = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen1", calls),
    });
    gen1.dispose();
    const gen2 = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen2", calls),
    });
    expect(slot.handle).toBe(gen2.handle);
    vi.advanceTimersByTime(ADAPTER_HANDOVER_GRACE_MS * 2);
    // 只摘过 gen1（接管那一刻），gen2 不能被旧定时器带走。
    expect(calls).toEqual(["gen1"]);
    expect(slot.handle).toBe(gen2.handle);
  });

  it("同宿主第二个实例（旧句柄仍活着）：不抢注册，只记 warn", () => {
    const calls: string[] = [];
    const log = logs();
    const first = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("first", calls),
      log: log.sink,
    });
    // 注意：**没有** first.dispose() —— 这是「两个实例同时活着」，不是 HMR 重组。
    const second = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      // 宿主 registerAdapter 会抛 DUPLICATE_ADAPTER
      register: () => {
        throw new Error("DUPLICATE_ADAPTER");
      },
      log: log.sink,
    });
    expect(second.handle).toBeNull();
    expect(calls).toEqual([]); // 绝不能悄悄把第一个摘掉
    expect(slot.handle).toBe(first.handle);
    expect(log.warn.some((w) => w.includes("registration failed"))).toBe(true);
  });

  it("重复 dispose 只挂一次兜底定时器（幂等）", () => {
    const calls: string[] = [];
    const reg = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => fakeDisposer("gen1", calls),
    });
    reg.dispose();
    reg.dispose();
    vi.advanceTimersByTime(ADAPTER_HANDOVER_GRACE_MS);
    expect(calls).toEqual(["gen1"]);
  });

  it("注册失败（首次就撞重）时句柄为 null 且槽保持原样", () => {
    const log = logs();
    const reg = takeOverAdapterRegistration({
      slot,
      provider: "as-one",
      register: () => {
        throw new Error("DUPLICATE_ADAPTER");
      },
      log: log.sink,
    });
    expect(reg.handle).toBeNull();
    expect(slot.handle).toBeNull();
    expect(log.warn.length).toBe(1);
    // dispose 对「从未注册成功」的一代是 no-op。
    reg.dispose();
    vi.advanceTimersByTime(ADAPTER_HANDOVER_GRACE_MS);
    expect(slot.handle).toBeNull();
  });
});
