import { afterEach, describe, expect, it, vi } from "vitest";
import {
  ackRecallRouteKeysForTest,
  clearAckRecall,
  flushAckRecall,
  resetAckRecallForTest,
  scheduleAckRecall,
  setAckRecallLogger,
} from "./bot-ack-recall.js";

afterEach(() => {
  resetAckRecallForTest();
  vi.useRealTimers();
});

describe("bot-ack-recall（2026-12-08 回执提前撤回：送达/会话结束即撤，60s 兜底）", () => {
  it("flush 提前撤回：定时器清掉、recall 只调一次、再 flush 幂等", async () => {
    vi.useFakeTimers();
    const recall = vi.fn(async () => {});
    scheduleAckRecall({ routeKey: "private:U1", messageId: "ack-1", delayMs: 60_000, recall });
    expect(ackRecallRouteKeysForTest()).toEqual(["private:U1"]);
    flushAckRecall("private:U1");
    await Promise.resolve();
    expect(recall).toHaveBeenCalledTimes(1);
    expect(recall).toHaveBeenCalledWith("ack-1");
    expect(ackRecallRouteKeysForTest()).toEqual([]);
    // 清掉的定时器不该再触发第二次撤回。
    vi.advanceTimersByTime(120_000);
    await Promise.resolve();
    expect(recall).toHaveBeenCalledTimes(1);
    flushAckRecall("private:U1");
    expect(recall).toHaveBeenCalledTimes(1);
  });

  it("60s 兜底：未 flush 时定时器到点自动撤回，之后 flush 不再重复", async () => {
    vi.useFakeTimers();
    const recall = vi.fn(async () => {});
    scheduleAckRecall({ routeKey: "group:G1", messageId: "ack-2", delayMs: 60_000, recall });
    vi.advanceTimersByTime(59_999);
    await Promise.resolve();
    expect(recall).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    await Promise.resolve();
    expect(recall).toHaveBeenCalledTimes(1);
    expect(ackRecallRouteKeysForTest()).toEqual([]);
  });

  it("同 routeKey 新回执先撤旧回执，再登记新的（同一路由新消息覆盖旧回执）", async () => {
    vi.useFakeTimers();
    const oldRecall = vi.fn(async () => {});
    const newRecall = vi.fn(async () => {});
    scheduleAckRecall({ routeKey: "private:U2", messageId: "ack-old", delayMs: 60_000, recall: oldRecall });
    scheduleAckRecall({ routeKey: "private:U2", messageId: "ack-new", delayMs: 60_000, recall: newRecall });
    await Promise.resolve();
    expect(oldRecall).toHaveBeenCalledTimes(1);
    expect(oldRecall).toHaveBeenCalledWith("ack-old");
    expect(ackRecallRouteKeysForTest()).toEqual(["private:U2"]);
    flushAckRecall("private:U2");
    await Promise.resolve();
    expect(newRecall).toHaveBeenCalledWith("ack-new");
    expect(oldRecall).toHaveBeenCalledTimes(1);
  });

  it("recall 抛错只 warn、不外抛（撤回失败是 UX 清理，不该影响投递）", async () => {
    const warn = vi.fn();
    setAckRecallLogger({ warn });
    scheduleAckRecall({
      routeKey: "private:U3",
      messageId: "ack-3",
      delayMs: 60_000,
      recall: () => { throw new Error("recall failed"); },
    });
    expect(() => flushAckRecall("private:U3")).not.toThrow();
    await Promise.resolve();
    await Promise.resolve();
    expect(warn).toHaveBeenCalledTimes(1);
    expect(ackRecallRouteKeysForTest()).toEqual([]);
  });

  it("clear 只清定时器与条目、不发 recall（行卸载用）", async () => {
    vi.useFakeTimers();
    const recall = vi.fn(async () => {});
    scheduleAckRecall({ routeKey: "private:U4", messageId: "ack-4", delayMs: 60_000, recall });
    clearAckRecall("private:U4");
    expect(ackRecallRouteKeysForTest()).toEqual([]);
    vi.advanceTimersByTime(120_000);
    await Promise.resolve();
    expect(recall).not.toHaveBeenCalled();
  });

  it("reset 清空全部登记与日志（测试隔离）", () => {
    vi.useFakeTimers();
    scheduleAckRecall({ routeKey: "private:U5", messageId: "ack-5", delayMs: 60_000, recall: () => {} });
    resetAckRecallForTest();
    expect(ackRecallRouteKeysForTest()).toEqual([]);
    vi.advanceTimersByTime(120_000);
  });
});
