/**
 * 通用 Responses 兼容供应商的端到端形状账（零网络）。
 *
 * 用户 2026-12-19 授权「为兼容供应商提供 Responses API 支持」：
 * 下游仍用 chat 请求体，网关内部翻译成 Responses 体并 POST `{base}/responses`，
 * Responses SSE 再翻回 OpenAI chunk；不透传服务端状态字段。
 */

import { describe, expect, it } from "vitest";
import { bodyForProtocol } from "../src/gateway-upstream-body.js";
import { iterUpstreamChunks } from "../src/gateway-upstream-stream.js";
import { preparePeer } from "../src/gateway-upstream-peers.js";

const req = {
  model: "gpt-x",
  messages: [
    { role: "system" as const, content: "S" },
    { role: "user" as const, content: "hi" },
  ],
  stream: true,
  previous_response_id: "resp_123",
  store: true,
};

function sseStream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

describe("responses 兼容供应商协议", () => {
  it("chat 请求 → Responses body：URL /responses、服务端状态字段丢弃", async () => {
    const peer = await preparePeer(
      {
        endpoint: {
          protocol: "responses",
          provider: "acme",
          baseUrl: "https://api.example.com/v1",
          credentialKey: ["acme", "u1"],
        },
      } as never,
      {
        secret: async () => "sk-test",
        get: async () => ({ raw: {} }),
      } as never,
    );
    expect(peer.url).toBe("https://api.example.com/v1/responses");

    const body = bodyForProtocol("acme", "responses", req, {}) as Record<string, unknown>;
    expect(body).toMatchObject({
      model: "gpt-x",
      instructions: "S",
      stream: true,
      input: [{ role: "user", content: [{ type: "input_text", text: "hi" }] }],
    });
    expect(body).not.toHaveProperty("messages");
    expect(body).not.toHaveProperty("previous_response_id");
    expect(body).not.toHaveProperty("store");
  });

  it("Responses SSE → OpenAI chunk：文本 + reasoning + usage，流中错误抛断", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "response.reasoning_summary_text.delta", delta: "想" })}\n\n` +
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "答" })}\n\n` +
      `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 3, output_tokens: 4 } } })}\n\n`;
    const out = [];
    for await (const c of iterUpstreamChunks(
      sseStream(sse),
      "responses",
      { completionId: "chatcmpl-t", created: 1, model: "gpt-x" },
      "acme",
    )) {
      out.push(c);
    }
    expect(out.map((c) => c.choices[0]?.delta?.reasoning_content ?? "").join("")).toBe("想");
    expect(out.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("答");
    expect(out.some((c) => c.usage?.total_tokens === 7)).toBe(true);
    expect(out.some((c) => c.choices[0]?.finish_reason === "stop")).toBe(true);
  });

  it("流中 error 帧必须抛断（不能给客户端半截回答 + HTTP 200）", async () => {
    const sse = `data: ${JSON.stringify({ type: "error", error: { message: "上游拒绝" } })}\n\n`;
    await expect(async () => {
      for await (const _ of iterUpstreamChunks(
        sseStream(sse),
        "responses",
        { completionId: "chatcmpl-t", created: 1, model: "gpt-x" },
        "acme",
      )) void _;
    }).rejects.toThrow(/上游拒绝/);
  });
});
