/**
 * Trae 上游真实流的首字节语义回归钉（2026-12-20）。
 *
 * 审核订正：不能按固定周期吐注释帧——那会持续触发网关首字节闸门，
 * 上游真正静默时 90s 闸门永不触发，租约会被长期占用。
 * 只有上游明确发来排队/进度事件时才由 keepaliveFramesOf 吐注释帧。
 * 本文件用同步 abort 断言「完全静默 ⇒ 插件不自己产生周期字节，
 * 且 abort 能打断包装流」；不发真实网络。
 */
import { describe, expect, it } from "vitest";
import traePlugin from "../src/plugin-builtin-trae.js";

describe("Trae 上游静默不产生周期保活字节", () => {
  it("完全静默时被 abort 立刻打断，输出流里没有 keep-alive 注释帧", async () => {
    const upstream = new ReadableStream<Uint8Array>({
      // 既不 enqueue 也不 close：上游真实静默形态（测试内无真实网络、无长等待）。
      start() {},
    });
    const controller = new AbortController();
    const plugin = traePlugin.server(undefined, {
      fetch: async () => new Response(upstream, { headers: { "content-type": "text/event-stream" } }),
    }) as {
      auth: {
        loader: (getAuth: () => Record<string, unknown>) => Promise<{ fetch: typeof fetch }>;
      };
    };
    const auth = await plugin.auth.loader(() => ({ access: "dummy", region: "cn" }));
    const responsePromise = auth.fetch("http://unused.test", {
      method: "POST",
      body: JSON.stringify({ model: "trae-test", messages: [], stream: true }),
      signal: controller.signal,
    });
    const response = await responsePromise;
    const reader = response.body?.getReader();
    expect(reader).toBeDefined();
    const firstRead = reader!.read();
    // 首字节闸门在 90s 后 abort；这里立即触发，验证包装流确实透传 abort。
    controller.abort();
    await expect(firstRead).rejects.toThrow();
  });
});
