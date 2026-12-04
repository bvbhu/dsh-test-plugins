/**
 * bili 重签臂自动判定 + 三态开关单测（task-77）。
 *
 * 零真实网络/文件：IO 全部注入假实现。
 */

import { beforeEach, describe, expect, it, vi } from "vitest";

import {
  BILI_RESIGN_CACHE_TTL_MS,
  biliResignAvailable,
  configDeclaresCodearts,
  parseBiliResignMode,
  resetBiliResignCache,
  resolveBiliResign,
  type BiliLivenessProbe,
} from "./bili-resign.js";

const GOOD_ORIGIN = JSON.stringify({
  origin: "http://127.0.0.1:18791",
  pid: 54540,
  host: "127.0.0.1",
  port: 18791,
  lane: "dsh",
  startedAt: 1_796_277_775_319,
});

interface ProbeOptions {
  origin?: string | null;
  pidAlive?: boolean;
  portReachable?: boolean;
  config?: string | null;
}

function makeProbe(opts: ProbeOptions = {}): BiliLivenessProbe & {
  readOriginFile: ReturnType<typeof vi.fn>;
  isPidAlive: ReturnType<typeof vi.fn>;
  isPortReachable: ReturnType<typeof vi.fn>;
} {
  return {
    readOriginFile: vi.fn(() => (opts.origin === undefined ? GOOD_ORIGIN : opts.origin)),
    isPidAlive: vi.fn(() => opts.pidAlive ?? true),
    isPortReachable: vi.fn(async () => opts.portReachable ?? true),
    ...(opts.config === undefined ? {} : { readConfigFile: vi.fn(() => opts.config) }),
  } as BiliLivenessProbe & {
    readOriginFile: ReturnType<typeof vi.fn>;
    isPidAlive: ReturnType<typeof vi.fn>;
    isPortReachable: ReturnType<typeof vi.fn>;
  };
}

const NOW = 1_800_000_000_000;

beforeEach(() => resetBiliResignCache());

describe("biliResignAvailable：存活判定", () => {
  it("proxy-origin 不可读 → false", async () => {
    const r = await biliResignAvailable(makeProbe({ origin: null }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("不可读");
  });

  it("JSON 坏 → false", async () => {
    const r = await biliResignAvailable(makeProbe({ origin: "{not json" }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("JSON");
  });

  it("lane 非 dsh → false", async () => {
    const origin = JSON.stringify({ pid: 1, port: 1, lane: "claude", startedAt: NOW - 1000 });
    const r = await biliResignAvailable(makeProbe({ origin }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("lane");
  });

  it("pid 不活 → false", async () => {
    const r = await biliResignAvailable(makeProbe({ pidAlive: false }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("不存活");
  });

  it("端口不可连 → false", async () => {
    const r = await biliResignAvailable(makeProbe({ portReachable: false }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("不可连");
  });

  it("startedAt 是未来时间 → false（合理范围校验）", async () => {
    const origin = JSON.stringify({ pid: 1, port: 1, host: "127.0.0.1", lane: "dsh", startedAt: NOW + 120_000 });
    const r = await biliResignAvailable(makeProbe({ origin }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("startedAt");
  });

  it("全满足（未提供配置读取口）→ true", async () => {
    const r = await biliResignAvailable(makeProbe(), NOW);
    expect(r).toEqual({ available: true, reason: expect.stringContaining("bili 在跑") });
  });
});

describe("biliResignAvailable：接管安全前置（提供配置读取口时）", () => {
  it("bili 在跑但配置未声明 modelEndpointPatterns → false（防 SK 直发）", async () => {
    const r = await biliResignAvailable(makeProbe({ config: "{}" }), NOW);
    expect(r.available).toBe(false);
    expect(r.reason).toContain("modelEndpointPatterns");
  });

  it("配置声明了 CodeArts 域 → true", async () => {
    const cfg = JSON.stringify({
      modelEndpointPatterns: [{ match: "https://snap-access.cn-north-4.myhuaweicloud.com", wire: "openai" }],
    });
    const r = await biliResignAvailable(makeProbe({ config: cfg }), NOW);
    expect(r.available).toBe(true);
  });
});

describe("configDeclaresCodearts", () => {
  it("缺省/坏 JSON/无该键 → false", () => {
    expect(configDeclaresCodearts(null)).toBe(false);
    expect(configDeclaresCodearts("bad")).toBe(false);
    expect(configDeclaresCodearts("{}")).toBe(false);
  });
  it("match 前缀命中 → true；不同域 → false", () => {
    const hit = JSON.stringify({ modelEndpointPatterns: [{ match: "https://snap-access.cn-north-4.myhuaweicloud.com/api", wire: "openai" }] });
    expect(configDeclaresCodearts(hit)).toBe(true);
    const miss = JSON.stringify({ modelEndpointPatterns: [{ match: "https://other.example.com", wire: "openai" }] });
    expect(configDeclaresCodearts(miss)).toBe(false);
  });
});

describe("缓存（10–15s 单例）", () => {
  it("TTL 内连续两次只探测一次；超过 TTL 重新探测", async () => {
    const probe = makeProbe();
    await biliResignAvailable(probe, NOW);
    await biliResignAvailable(probe, NOW + 1_000);
    expect(probe.readOriginFile).toHaveBeenCalledTimes(1);

    await biliResignAvailable(probe, NOW + BILI_RESIGN_CACHE_TTL_MS + 1);
    expect(probe.readOriginFile).toHaveBeenCalledTimes(2);
  });

  it("失败结果也缓存（bili 未装时不每请求超时）", async () => {
    const probe = makeProbe({ origin: null });
    await biliResignAvailable(probe, NOW);
    await biliResignAvailable(probe, NOW + 500);
    expect(probe.readOriginFile).toHaveBeenCalledTimes(1);
  });
});

describe("三态设置", () => {
  it("parseBiliResignMode", () => {
    expect(parseBiliResignMode(undefined)).toBe("auto");
    expect(parseBiliResignMode("")).toBe("auto");
    expect(parseBiliResignMode("auto")).toBe("auto");
    expect(parseBiliResignMode("1")).toBe("on");
    expect(parseBiliResignMode("true")).toBe("on");
    expect(parseBiliResignMode("0")).toBe("off");
    expect(parseBiliResignMode("false")).toBe("off");
  });

  it("auto → 探测", async () => {
    const probe = makeProbe();
    const r = await resolveBiliResign("auto", probe, NOW);
    expect(r.mode).toBe("auto");
    expect(r.available).toBe(true);
    expect(probe.readOriginFile).toHaveBeenCalledTimes(1);
  });

  it("1 强制真且不探测", async () => {
    const probe = makeProbe();
    const r = await resolveBiliResign("1", probe, NOW);
    expect(r).toMatchObject({ mode: "on", available: true });
    expect(probe.readOriginFile).not.toHaveBeenCalled();
  });

  it("0 强制假且不探测", async () => {
    const probe = makeProbe();
    const r = await resolveBiliResign("0", probe, NOW);
    expect(r).toMatchObject({ mode: "off", available: false });
    expect(probe.readOriginFile).not.toHaveBeenCalled();
  });
});
