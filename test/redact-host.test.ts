/**
 * API key 占位替换 —— 宿主接线单测（零网络）。
 *
 * 覆盖：请求侧替换（含 image 段不动）、回复侧还原、流式跨 chunk、
 * fail-closed、日志不含原值、设置项解析。
 */

import { describe, expect, it, vi } from "vitest";
import type {
  ChatCompletion,
  ChatCompletionChunk,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import {
  defaultKeyVault,
  defaultRedactStats,
  type RedactObservation,
} from "@as-one/core/src/redact/api-keys.js";
import {
  readRedactSettings,
  RedactRejectedError,
  redactLogLine,
  redactRequestForLog,
  wrapRedactedUpstream,
} from "../src/wire.js";

const KEY = "sk-abcdefghijklmnopqrstuvwx";

const baseReq: UpstreamRequest = {
  model: "logical-model",
  messages: [
    { role: "user", content: `key=${KEY}` },
    {
      role: "user",
      content: [
        { type: "text", text: KEY },
        { type: "image_url", image_url: { url: "data:image/png;base64,AAAA" } },
      ],
    },
    {
      role: "assistant",
      content: "",
      tool_calls: [
        { type: "function", function: { name: "run", arguments: `{"key":"${KEY}"}` } },
      ],
    },
  ],
  stream: false,
};

function settings(overrides: Record<string, string> = {}): (key: string) => string | null {
  const rows = new Map<string, string>(Object.entries(overrides));
  return (key) => rows.get(key) ?? null;
}

function chunkOf(content: string, finish: string | null = null): ChatCompletionChunk {
  return {
    id: "c",
    object: "chat.completion.chunk",
    created: 0,
    model: "m",
    choices: [{ index: 0, delta: { content }, finish_reason: finish }],
  };
}

function completionOf(message: Record<string, unknown>): ChatCompletion {
  return {
    id: "c",
    object: "chat.completion",
    created: 0,
    model: "m",
    choices: [{ index: 0, message: { role: "assistant", ...message }, finish_reason: "stop" }],
  } as ChatCompletion;
}

describe("wrapRedactedUpstream：请求侧替换 + 回复侧还原", () => {
  it("complete：prompt / 工具参数里的 key 被替换，model 与 image 段不动；回复换回真值", async () => {
    const placeholder = defaultKeyVault.placeholderFor(KEY);
    let sent: UpstreamRequest | undefined;
    const up: Upstream = {
      async complete(got) {
        sent = got;
        return completionOf({
          content: `replied ${placeholder}`,
          tool_calls: [
            { type: "function", function: { name: "run", arguments: `{"k":"${placeholder}"}` } },
          ],
        });
      },
      stream(): AsyncIterable<ChatCompletionChunk> {
        throw new Error("not used");
      },
    };
    const result = await wrapRedactedUpstream(up, undefined).complete(baseReq);
    const json = JSON.stringify(sent);
    expect(json).not.toContain(KEY);
    expect(json).toContain(placeholder);
    expect(sent!.model).toBe("logical-model");
    // 图片段未被改动（image_url.url 原样）。
    expect(json).toContain("data:image/png;base64,AAAA");
    expect(result.choices[0]!.message.content).toBe(`replied ${KEY}`);
    expect(result.choices[0]!.message.tool_calls![0]!.function.arguments).toBe(`{"k":"${KEY}"}`);
  });

  it("流式：占位符跨 chunk 分裂仍还原", async () => {
    const placeholder = defaultKeyVault.placeholderFor(KEY);
    const parts = [placeholder.slice(0, 7), placeholder.slice(7, 18), placeholder.slice(18)];
    const up: Upstream = {
      stream() {
        return (async function* () {
          for (const p of parts) yield chunkOf(p);
          yield chunkOf("", "stop");
        })();
      },
      complete(): Promise<ChatCompletion> {
        throw new Error("not used");
      },
    };
    let text = "";
    for await (const chunk of wrapRedactedUpstream(up, undefined).stream({
      model: "m",
      messages: [{ role: "user", content: "hi" }],
      stream: true,
    })) {
      text += chunk.choices[0]?.delta?.content ?? "";
    }
    expect(text).toBe(KEY);
  });
});

describe("fail-closed", () => {
  it("RedactRejectedError 是 5xx 拒绝错误的契约", () => {
    const err = new RedactRejectedError();
    expect(err.status).toBe(500);
    expect(err.message).toMatch(/fail-closed/);
  });

  it("脱敏逻辑抛错且 fail-closed=1 → wrap 后拒绝请求（不调用上游）", async () => {
    let called = false;
    // 注入一个会抛的占位符分配器，模拟「脱敏逻辑异常」。
    const brokenVault = {
      placeholderFor(): string {
        throw new Error("vault exploded");
      },
      valueFor(): string | undefined {
        return undefined;
      },
      clear(): void {},
      get size(): number {
        return 0;
      },
    } as unknown as typeof defaultKeyVault;
    const up: Upstream = {
      complete() {
        called = true;
        return Promise.resolve(completionOf({ content: "" }));
      },
      stream(): AsyncIterable<ChatCompletionChunk> {
        called = true;
        return (async function* () {})();
      },
    };
    const wrapped = wrapRedactedUpstream(up, settings({ "redact.fail_closed": "1" }), {
      vault: brokenVault,
    });
    await expect(wrapped.complete(baseReq)).rejects.toBeInstanceOf(RedactRejectedError);
    expect(called).toBe(false);
  });

  it("关闭脱敏时原样透传（不替换、不还原）", async () => {
    let sent: UpstreamRequest | undefined;
    const up: Upstream = {
      complete(got) {
        sent = got;
        return Promise.resolve(completionOf({ content: "{{API_KEY_0000000000}}" }));
      },
      stream(): AsyncIterable<ChatCompletionChunk> {
        throw new Error("not used");
      },
    };
    const result = await wrapRedactedUpstream(up, settings({ "redact.enabled": "0" })).complete(baseReq);
    expect(JSON.stringify(sent!.messages)).toContain(KEY);
    expect(result.choices[0]!.message.content).toBe("{{API_KEY_0000000000}}");
  });
});

describe("日志不泄密", () => {
  it("redactLogLine 只含类型 + 数量，不含 key 原值或占位符", () => {
    const obs: RedactObservation[] = [
      { type: "openai", length: KEY.length, prefix: "sk-a", suffix: "uvwx" },
      { type: "aws", length: 20, prefix: "AKIA", suffix: "5678" },
    ];
    const line = redactLogLine(obs);
    expect(line).toContain("openai×1");
    expect(line).toContain("aws×1");
    expect(line).not.toContain(KEY);
    expect(line).not.toContain("{{API_KEY_");
  });

  it("请求日志落盘前替换原值", () => {
    const logged = redactRequestForLog({ model: "m", prompt: `key=${KEY}` }, undefined);
    expect(JSON.stringify(logged)).not.toContain(KEY);
    expect(JSON.stringify(logged)).toContain("{{API_KEY_");
  });

  it("wrapRedactedUpstream 命中时只打一行汇总日志（spy 抓 console）", async () => {
    const warn = vi.fn();
    const up: Upstream = {
      complete: () => Promise.resolve(completionOf({ content: "" })),
      stream(): AsyncIterable<ChatCompletionChunk> {
        throw new Error("not used");
      },
    };
    await wrapRedactedUpstream(up, undefined, { logger: { warn } }).complete(baseReq);
    expect(warn).toHaveBeenCalledTimes(1);
    expect(warn.mock.calls[0]![0]).not.toContain(KEY);
  });
});

describe("设置项 / 面板观测", () => {
  it("读设置：开关关闭、fail-closed、额外规则、白名单", () => {
    const s = readRedactSettings(
      settings({
        "redact.enabled": "0",
        "redact.fail_closed": "0",
        "redact.extra_patterns": '[{"name":"x","pattern":"X_\\\\d+"}]',
        "redact.allowlist": "foo,bar",
      }),
    );
    expect(s.enabled).toBe(false);
    expect(s.failClosed).toBe(false);
    expect(s.extraPatterns).toHaveLength(1);
    expect(s.allowlist).toEqual(["foo", "bar"]);
  });

  it("默认观测 ring buffer 不含原值", () => {
    defaultRedactStats.clear();
    defaultRedactStats.record(Date.now(), [
      { type: "openai", length: KEY.length, prefix: "sk-a", suffix: "uvwx" },
    ]);
    const recent = defaultRedactStats.recent(5);
    expect(recent).toHaveLength(1);
    expect(JSON.stringify(recent)).not.toContain(KEY);
    defaultRedactStats.clear();
  });
});
