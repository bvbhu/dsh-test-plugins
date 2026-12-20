import { describe, expect, it } from "vitest";
import traePlugin from "../src/plugin-builtin-trae.js";

describe("Trae stream keepalive", () => {
  it("emits SSE comments during upstream silence, then converts the response normally", async () => {
    const encoder = new TextEncoder();
    const upstream = new ReadableStream<Uint8Array>({
      async start(controller) {
        // 用短时长代替生产环境的 20s 静默；不发起真实网络请求。
        await new Promise((resolve) => setTimeout(resolve, 55));
        controller.enqueue(encoder.encode('event: output\ndata: {"response":"hello"}\n\n'));
        controller.enqueue(encoder.encode('event: done\ndata: {"finish_reason":"stop"}\n\n'));
        controller.close();
      },
    });
    const plugin = traePlugin.server(undefined, {
      keepaliveIntervalMs: 10,
      fetch: async () => new Response(upstream, { headers: { "content-type": "text/event-stream" } }),
    }) as {
      auth: {
        loader: (getAuth: () => Record<string, unknown>) => Promise<{ fetch: typeof fetch }>;
      };
    };
    const auth = await plugin.auth.loader(() => ({ access: "dummy", region: "cn" }));
    const response = await auth.fetch("http://unused.test", {
      method: "POST",
      body: JSON.stringify({ model: "trae-test", messages: [], stream: true }),
    });
    const text = await response.text();

    const comments = text.match(/^: keep-alive$/gm) ?? [];
    expect(comments.length).toBeGreaterThanOrEqual(3);
    // 静默期必须产生首字节，且第一条真实 chunk 之前一直有注释保活。
    expect(text.indexOf(": keep-alive")).toBeLessThan(text.indexOf('data: {"id":'));
    expect(text).toContain('"content":"hello"');
    expect(text).toContain('"finish_reason":"stop"');
    expect(text).toContain("data: [DONE]");
  });
});
