
import { describe, expect, it } from "vitest";
import { rewriteHostIdentityText } from "@as-one/core/src/connectors/workbuddy-gate.js";
import { bodyForProtocol } from "../src/gateway-upstream-body.js";
import type { UpstreamRequest } from "@as-one/core/src/gateway/types.js";

const DSH_SYSTEM = [
  "You are an AI agent powered by DeepSeek Harness.",
  "The runtime context names the DeepSeek Harness implementation checkout.",
  "You are interacting with the user through the DeepSeek Harness Web GUI at http://127.0.0.1:1.",
  "Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host.",
].join("\n\n");

function request(model: string): UpstreamRequest {
  return {
    model,
    stream: false,
    messages: [
      { role: "system", content: DSH_SYSTEM },
      { role: "user", content: "把 DeepSeek Harness 的请求日志给我" },
      { role: "assistant", content: "好的，DeepSeek Harness 的日志在 logs/ 下。" },
    ],
  } as unknown as UpstreamRequest;
}

const messagesOf = (body: Record<string, unknown>) =>
  body.messages as Array<{ role: string; content: unknown }>;


describe("出站身份改写（2026-11-26）", () => {
  it("改写幂等：同一段文本重写两次不再变化", () => {
    const once = rewriteHostIdentityText(DSH_SYSTEM);
    expect(rewriteHostIdentityText(once)).toBe(once);
    expect(once.toLowerCase()).not.toContain("deepseek harness");
  });

  it("workbuddy 路径保持原有改写行为", () => {
    const body = bodyForProtocol("workbuddy", "workbuddy", request("hy4flash-free"), {});
    const messages = messagesOf(body);
    const scanned = [String(messages[0]?.content ?? ""), String(messages[2]?.content ?? "")].join("\n");
    expect(scanned.toLowerCase()).not.toContain("deepseek harness");
    expect(scanned.toLowerCase()).not.toContain("you are an ai agent powered by");
    // 用户原文照旧不动（只有 system / assistant 被洗）
    expect(String(messages[1]?.content)).toContain("DeepSeek Harness");
  });

  it("不会产生 the the 病句（DSH 的 runtime context 句）", () => {
    const out = rewriteHostIdentityText(
      "The runtime context names the DeepSeek Harness implementation checkout.",
    );
    expect(out.toLowerCase()).not.toContain("deepseek harness");
    expect(out).not.toContain("the the");
    expect(out).toContain("names the deployment assistant implementation checkout");
  });

  it("上游黑名单里的另一条身份句（Claude Code）也被换成中性头", () => {
    const text =
      "You are Claude Code, Anthropic's official CLI for Claude, running within the Claude Agent SDK.\n\n后面的正常指令。";
    const out = rewriteHostIdentityText(text);
    expect(out.toLowerCase()).not.toContain("you are claude code");
    expect(out.toLowerCase()).not.toContain("claude agent sdk");
    expect(out).toContain("You are a helpful assistant.");
    expect(out).toContain("后面的正常指令。");
  });
});