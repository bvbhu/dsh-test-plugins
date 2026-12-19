/**
 * 插件描述的线族 → 既有族分支（docs/magpie-host-design.md §2.2 第 4 条）。
 *
 * 判据：`bodyForProtocol` / `iterUpstreamChunks` 新增的 `familyOverride` 必须
 *  ① 不传时行为与改动前**逐字一致**；
 *  ② 传 anthropic / responses 时走到既有 wire 编解码器与 SSE 翻译分支。
 * 不联网：响应体是本地构造的 SSE 字符串。
 */

import { describe, expect, it } from "vitest";
import { bodyForProtocol } from "./gateway-upstream-body.js";
import { iterUpstreamChunks } from "./gateway-upstream-stream.js";
import type { ChatCompletionChunk } from "@as-one/core/src/gateway/types.js";

const req = {
  model: "plugin-model",
  messages: [
    { role: "system" as const, content: "sys" },
    { role: "user" as const, content: "hi" },
  ],
  stream: true,
};

function sseStream(text: string): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new TextEncoder().encode(text));
      controller.close();
    },
  });
}

const meta = { completionId: "chatcmpl-test", created: 1, model: "plugin-model" };

describe("bodyForProtocol 的插件线族覆盖", () => {
  it("不传 familyOverride：plugin 仍走通用 OpenAI 形状（逐字不变）", () => {
    const body = bodyForProtocol("p", "plugin", req, {}) as Record<string, unknown>;
    expect(body).toEqual({
      model: "plugin-model",
      messages: req.messages,
      stream: true,
      stream_options: { include_usage: true },
    });
  });

  it("family=anthropic：复用 toAnthropicRequest（messages/system 块/max_tokens）", () => {
    const body = bodyForProtocol("p", "plugin", req, {}, "anthropic") as Record<string, unknown>;
    // 走的是 wire/index.ts 的 ANTHROPIC_CODEC（自建渠道口径：system 为文本块、
    // max_tokens 默认 8192），与 MiniMax 内建渠道的 quirks 不同。
    expect(body).toMatchObject({
      model: "plugin-model",
      stream: true,
      max_tokens: 8192,
      system: [{ type: "text", text: "sys" }],
    });
    expect(Array.isArray(body.messages)).toBe(true);
    expect(body).not.toHaveProperty("stream_options");
  });

  it("family=responses：复用 toResponsesRequest（instructions/input）", () => {
    const body = bodyForProtocol("p", "plugin", req, {}, "responses") as Record<string, unknown>;
    expect(body).toMatchObject({ model: "plugin-model", stream: true, instructions: "sys" });
    expect(Array.isArray(body.input)).toBe(true);
    expect(body).not.toHaveProperty("messages");
  });

  it("family=chat 与不传完全等价", () => {
    expect(bodyForProtocol("p", "plugin", req, {}, "chat")).toEqual(
      bodyForProtocol("p", "plugin", req, {}),
    );
  });

  it("通用 responses 协议无需 familyOverride 就走 Responses body", () => {
    const body = bodyForProtocol("p", "responses", req, {}) as Record<string, unknown>;
    expect(body).toMatchObject({ model: "plugin-model", stream: true, instructions: "sys" });
    expect(Array.isArray(body.input)).toBe(true);
    expect(body).not.toHaveProperty("messages");
  });
});

describe("iterUpstreamChunks 的插件线族覆盖", () => {
  it("不传 familyOverride：plugin 按 openai 通用分支解析", async () => {
    const sse =
      `data: ${JSON.stringify({ choices: [{ index: 0, delta: { content: "a" }, finish_reason: null }] })}\n\n` +
      "data: [DONE]\n\n";
    const out: ChatCompletionChunk[] = [];
    for await (const c of iterUpstreamChunks(sseStream(sse), "plugin", meta)) out.push(c);
    expect(out.map((c) => c.choices[0]?.delta?.content).join("")).toBe("a");
  });

  it("family=anthropic：走 anthropic 翻译分支", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "message_start", message: { usage: { input_tokens: 1 } } })}\n\n` +
      `data: ${JSON.stringify({ type: "content_block_delta", index: 0, delta: { type: "text_delta", text: "你" } })}\n\n` +
      `data: ${JSON.stringify({ type: "message_delta", delta: { stop_reason: "end_turn" }, usage: { output_tokens: 1 } })}\n\n` +
      `data: ${JSON.stringify({ type: "message_stop" })}\n\n`;
    const out: ChatCompletionChunk[] = [];
    for await (const c of iterUpstreamChunks(sseStream(sse), "plugin", meta, "p", "anthropic")) out.push(c);
    expect(out.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("你");
    expect(out.some((c) => c.choices[0]?.finish_reason === "stop")).toBe(true);
  });

  it("family=responses：走 responses 翻译分支", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "好" })}\n\n` +
      `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`;
    const out: ChatCompletionChunk[] = [];
    for await (const c of iterUpstreamChunks(sseStream(sse), "plugin", meta, "p", "responses")) out.push(c);
    expect(out.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("好");
  });

  it("通用 responses 协议无需 familyOverride 就走 responses 流翻译", async () => {
    const sse =
      `data: ${JSON.stringify({ type: "response.output_text.delta", delta: "好" })}\n\n` +
      `data: ${JSON.stringify({ type: "response.completed", response: { usage: { input_tokens: 1, output_tokens: 1 } } })}\n\n`;
    const out: ChatCompletionChunk[] = [];
    for await (const c of iterUpstreamChunks(sseStream(sse), "responses", meta, "p")) out.push(c);
    expect(out.map((c) => c.choices[0]?.delta?.content ?? "").join("")).toBe("好");
    expect(out.some((c) => c.usage?.total_tokens === 2)).toBe(true);
  });

  it("anthropic 流内 error 帧必须抛断（否则客户端收到半截且 200）", async () => {
    const sse = `data: ${JSON.stringify({ type: "error", error: { message: "额度耗尽" } })}\n\n`;
    await expect(async () => {
      for await (const _ of iterUpstreamChunks(sseStream(sse), "plugin", meta, "p", "anthropic")) void _;
    }).rejects.toThrow(/额度耗尽/);
  });
});
