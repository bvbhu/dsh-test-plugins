/**
 * 图片压缩引擎探测（panel/image-engine.ts）单测。
 *
 * 覆盖三件事：
 * 1. 可用/不可用判定（jimp v1 `default` / v2 `Jimp` / 装了但 API 不对）；
 * 2. 失败与**超时**都按「不可用」处理（不能拖住设置页首屏）；
 * 3. 进程级缓存：第二次调用不再 import。
 */
import { afterEach, describe, expect, it, vi } from "vitest";

import {
  IMAGE_ENGINE_PROBE_TIMEOUT_MS,
  imageEngineStatus,
  imageEngineStatusIfReady,
  jimpAvailable,
  probeImageEngine,
  resetImageEngineStatusCache,
  settleImageEngineStatus,
} from "./image-engine.js";

afterEach(() => {
  resetImageEngineStatusCache();
  vi.useRealTimers();
});

describe("jimpAvailable", () => {
  it("v1 导出 default / v2 导出 Jimp 都算可用", () => {
    expect(jimpAvailable({ default: () => undefined })).toBe(true);
    expect(jimpAvailable({ Jimp: () => undefined })).toBe(true);
  });

  it("没有可用构造器、或模块不是对象 → 不可用", () => {
    expect(jimpAvailable({})).toBe(false);
    expect(jimpAvailable({ default: {} })).toBe(false);
    expect(jimpAvailable(null)).toBe(false);
    expect(jimpAvailable(undefined)).toBe(false);
    expect(jimpAvailable("jimp")).toBe(false);
  });
});

describe("probeImageEngine", () => {
  it("加载成功且 API 匹配 → available=true，engine=jimp", async () => {
    const status = await probeImageEngine({ load: async () => ({ default: () => undefined }) });
    expect(status).toEqual({ available: true, engine: "jimp", error: null });
  });

  it("模块加载抛错（宿主没装 jimp）→ 不可用并带回原因", async () => {
    const status = await probeImageEngine({
      load: async () => {
        throw new Error("Cannot find module 'jimp'");
      },
    });
    expect(status.available).toBe(false);
    expect(status.engine).toBeNull();
    expect(status.error).toContain("Cannot find module");
  });

  it("模块能加载但 API 不匹配 → 不可用（与没装等价：压缩不会发生）", async () => {
    const status = await probeImageEngine({ load: async () => ({ something: 1 }) });
    expect(status.available).toBe(false);
    expect(status.error).toContain("API 不匹配");
  });

  it("探测超时 → 按不可用返回，不让调用方永久挂住", async () => {
    const status = await probeImageEngine({
      load: () => new Promise<never>(() => undefined),
      timeoutMs: 20,
    });
    expect(status.available).toBe(false);
    expect(status.error).toContain("探测超时");
  });

  it("缺省超时是 1.5s（设置页首屏不能等更久）", () => {
    expect(IMAGE_ENGINE_PROBE_TIMEOUT_MS).toBe(1500);
  });
});

describe("imageEngineStatus 进程级缓存", () => {
  it("并发/重复调用共享同一次探测", async () => {
    // 直接验证缓存语义：先探一次拿到结果，第二次必须是同一个 Promise 结果。
    const first = imageEngineStatus();
    const second = imageEngineStatus();
    expect(first).toBe(second);
    const status = await first;
    // 本仓库没有装 jimp（宿主才提供），所以缺省探测结果必然是不可用。
    expect(status.available).toBe(false);
    expect(status.engine).toBeNull();
  });

  it("settleImageEngineStatus：探测慢时先返回 null，完成后同步读数可见", async () => {
    // 注入一个永不 resolve 的探测 → 超小预算只能拿到 null（页面先不画状态）。
    expect(imageEngineStatusIfReady()).toBeNull();
    const early = await settleImageEngineStatus(1, () => new Promise<never>(() => undefined));
    expect(early).toBeNull();
    // 缓存里的同一个 Promise 落地后，同步读数就有了。
    await imageEngineStatus();
    const ready = imageEngineStatusIfReady();
    expect(ready).not.toBeNull();
    expect(ready?.available).toBe(false);
    // 已就绪时 settle 走同步快路径，立即返回同一份读数。
    await expect(settleImageEngineStatus(1)).resolves.toEqual(ready);
  });
});
