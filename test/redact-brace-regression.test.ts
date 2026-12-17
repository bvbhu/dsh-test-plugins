import { describe, expect, it } from "vitest";
import type { ChatCompletion, ChatCompletionChunk, Upstream } from "@as-one/core/src/gateway/types.js";
import { StreamingRestorer } from "@as-one/core/src/redact/api-keys.js";
import { wrapRedactedUpstream } from "../src/wire.js";

function chunkOf(content: string, finish: string | null = null): ChatCompletionChunk {
  return {
    id: "c",
    object: "chat.completion.chunk",
    created: 0,
    model: "m",
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  } as ChatCompletionChunk;
}

function upstreamOf(parts: string[]): Upstream {
  return {
    stream() {
      return (async function* () {
        for (let i = 0; i < parts.length; i += 1) {
          yield chunkOf(parts[i], i === parts.length - 1 ? "stop" : null);
        }
      })();
    },
    complete(): Promise<ChatCompletion> {
      throw new Error("not used");
    },
  };
}

async function collect(parts: string[]): Promise<string> {
  let text = "";
  for await (const chunk of wrapRedactedUpstream(upstreamOf(parts), undefined).stream({
    model: "m",
    messages: [{ role: "user", content: "hi" }],
    stream: true,
  })) {
    text += chunk.choices[0]?.delta?.content ?? "";
  }
  return text;
}

describe("redact streaming brace regression", () => {
  it("restorer keeps plain braces across one-char chunks", () => {
    const full = "const text = await r.text();\nreturn { ms: 1, status: r.status, text };";
    const r = new StreamingRestorer();
    let out = "";
    for (let i = 0; i < full.length; i += 1) out += r.push(full[i]);
    out += r.finish();
    expect(out).toBe(full);
  });

  it("finish chunk ending with an opening brace keeps order", async () => {
    const L = String.fromCharCode(123);
    const R = String.fromCharCode(125);
    const full = "obj = " + L;
    expect(await collect([full])).toBe(full);
    const full2 = "if (ok) " + L + " run(); " + R;
    expect(await collect([full2.slice(0, 10), full2.slice(10)])).toBe(full2);
  });

  it("chunk ending with a brace followed by another chunk keeps order", async () => {
    const L = String.fromCharCode(123);
    const R = String.fromCharCode(125);
    const full = "if (x) " + L + " y(); " + R;
    expect(await collect(["if (x) " + L, " y(); " + R])).toBe(full);
  });

  it("full placeholder still restores after brace text", async () => {
    const L = String.fromCharCode(123);
    const R = String.fromCharCode(125);
    const key = "sk-abcdefghijklmnopqrstuvwxyz0123456789";
    const placeholder = (await import("@as-one/core/src/redact/api-keys.js")).defaultKeyVault.placeholderFor(key);
    const full = "return " + L + " key: \"" + placeholder + "\" " + R + ";";
    expect(await collect([full.slice(0, 12), full.slice(12)])).toBe(
      "return " + L + " key: \"" + key + "\" " + R + ";",
    );
  });
});
