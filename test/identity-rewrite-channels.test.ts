import { describe, expect, it } from "vitest";
import { rewriteHostIdentityText } from "@as-one/core/src/connectors/workbuddy-gate.js";

const DSH_SYSTEM = [
  "You are an AI agent powered by DeepSeek Harness.",
  "The runtime context names the DeepSeek Harness implementation checkout.",
  "You are interacting with the user through the DeepSeek Harness Web GUI at http://127.0.0.1:1.",
  "Tokens prefixed with @ are paths the user explicitly referenced. Relative paths resolve from the workspace root; absolute paths identify files or directories on the host.",
].join("\n\n");

describe("出站身份改写（2026-11-26）", () => {
  it("改写幂等：同一段文本重写两次不再变化", () => {
    const once = rewriteHostIdentityText(DSH_SYSTEM);
    expect(rewriteHostIdentityText(once)).toBe(once);
    expect(once.toLowerCase()).not.toContain("deepseek harness");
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