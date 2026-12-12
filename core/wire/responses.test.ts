/**
 * Responses 线族编解码回归。
 *
 * 钉死三件容易漂移的事：
 * 1. chat → responses 的白名单字段映射（尤其 stop 丢弃、tools 扁平化）；
 * 2. 思维链增量与正文增量**绝不混流**；
 * 3. 非流式聚合只读 output[]，不被顶层空 output_text 骗。
 */

import { describe, expect, it } from "vitest";
import {
  createResponsesChunkTranslator,
  DEFAULT_RESPONSES_QUIRKS,
  parseResponsesCompletion,
  parseResponsesSseEvent,
  responsesErrorOf,
  responsesUsageOf,
  toResponsesRequest,
} from "./responses.js";

const META = { completionId: "resp_abc12345", created: 123, model: "spark-x2.6-4b" };

describe("toResponsesRequest", () => {
  it("system 多条 join、user 文本/图片、assistant 回放丢弃 reasoning_content", () => {
    const out = toResponsesRequest(
      {
        messages: [
          { role: "system", content: "规则 A" },
          { role: "developer", content: "规则 B" },
          {
            role: "user",
            content: [
              { type: "text", text: "看图" },
              { type: "image_url", image_url: { url: "https://example.com/a.png" } },
            ],
          },
          { role: "assistant", content: "上次的回答", reasoning_content: "不该回放的思考" },
        ],
        max_tokens: 800,
        stop: ["END"],
        temperature: 0.3,
        top_p: 0.9,
      },
      "spark-x2.6-4b",
    );
    expect(out["model"]).toBe("spark-x2.6-4b");
    expect(out["instructions"]).toBe("规则 A\n\n规则 B");
    expect(out["stream"]).toBe(true);
    expect(out["max_output_tokens"]).toBe(800);
    expect(out["temperature"]).toBe(0.3);
    expect(out["top_p"]).toBe(0.9);
    expect(out["stop"]).toBeUndefined();
    expect(out["max_tokens"]).toBeUndefined();
    const input = out["input"] as Array<Record<string, unknown>>;
    expect(input[0]).toEqual({ role: "user", content: [
      { type: "input_text", text: "看图" },
      { type: "input_image", image_url: "https://example.com/a.png" },
    ] });
    expect(input[1]).toEqual({ role: "assistant", content: [{ type: "output_text", text: "上次的回答" }] });
    expect(JSON.stringify(input)).not.toContain("不该回放的思考");
  });

  it("tool_calls → function_call、role=tool → function_call_output、tools 扁平、tool_choice 直传", () => {
    const out = toResponsesRequest(
      {
        messages: [
          { role: "assistant", content: "", tool_calls: [
            { id: "call_1", type: "function", function: { name: "get_weather", arguments: '{"city":"北京"}' } },
          ] },
          { role: "tool", tool_call_id: "call_1", content: "晴 25 度" },
        ],
        tools: [{ type: "function", function: { name: "get_weather", description: "天气", parameters: { type: "object" } } }],
        tool_choice: { type: "function", name: "get_weather" },
      },
      "spark-x2.6-4b",
      "high",
    );
    expect(out["input"]).toEqual([
      { type: "function_call", call_id: "call_1", name: "get_weather", arguments: '{"city":"北京"}' },
      { type: "function_call_output", call_id: "call_1", output: "晴 25 度" },
    ]);
    expect(out["tools"]).toEqual([
      { type: "function", name: "get_weather", description: "天气", parameters: { type: "object" } },
    ]);
    expect(out["tool_choice"]).toEqual({ type: "function", name: "get_weather" });
    expect(out["reasoning"]).toEqual({ effort: "high" });
  });

  it("quirks：systemField=input 不写 instructions、sendTools=false 不写 tools、effortShape=none 不写 reasoning", () => {
    const out = toResponsesRequest(
      {
        messages: [{ role: "system", content: "S" }, { role: "user", content: "Q" }],
        tools: [{ type: "function", function: { name: "T" } }],
      },
      "m",
      "low",
      { systemField: "input", sendTools: false, effortShape: "none", imageShape: "object" },
    );
    expect(out["instructions"]).toBeUndefined();
    expect(out["tools"]).toBeUndefined();
    expect(out["tool_choice"]).toBeUndefined();
    expect(out["reasoning"]).toBeUndefined();
    expect((out["input"] as Array<Record<string, unknown>>)[0]).toEqual({
      role: "system", content: [{ type: "input_text", text: "S" }],
    });
    expect(DEFAULT_RESPONSES_QUIRKS.systemField).toBe("instructions");
  });

  it("imageShape=object 时 image_url 是 {url}；未知字段不进请求体", () => {
    const out = toResponsesRequest(
      {
        messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: "http://x/y.png" } }] }],
        prompt_cache_key: "secret",
        extra: { session_id: "s1" },
      },
      "m",
      undefined,
      { imageShape: "object" },
    );
    expect((out["input"] as Array<Record<string, unknown>>)[0]).toEqual({
      role: "user",
      content: [{ type: "input_image", image_url: { url: "http://x/y.png" } }],
    });
    expect(out["prompt_cache_key"]).toBeUndefined();
    expect(out["extra"]).toBeUndefined();
    expect(out["store"]).toBeUndefined();
  });
});

describe("createResponsesChunkTranslator", () => {
  it("reasoning delta 与正文 delta 分流；in_progress / *.done / part.added 不产 chunk", () => {
    const tr = createResponsesChunkTranslator(META);
    expect(tr.handle({ type: "response.created" })[0]?.choices[0]?.delta).toEqual({ role: "assistant" });
    expect(tr.handle({ type: "response.in_progress" })).toEqual([]);
    expect(tr.handle({ type: "response.reasoning_summary_part.added" })).toEqual([]);
    expect(tr.handle({ type: "response.reasoning_summary_text.delta", delta: "想 " })[0]?.choices[0]?.delta)
      .toEqual({ reasoning_content: "想 " });
    expect(tr.handle({ type: "response.reasoning_summary_text.done", text: "想 完整" })).toEqual([]);
    expect(tr.handle({ type: "response.output_text.delta", delta: "答 " })[0]?.choices[0]?.delta)
      .toEqual({ content: "答 " });
    expect(tr.handle({ type: "response.output_text.done", text: "答 完整" })).toEqual([]);
    expect(tr.finished).toBe(false);
  });

  it("function_call：arguments delta 缓冲 → output_item.done 产出整段 tool_calls", () => {
    const tr = createResponsesChunkTranslator(META);
    expect(tr.handle({
      type: "response.output_item.added",
      item: { type: "function_call", item_id: "item_1", name: "lookup" },
    })).toEqual([]);
    expect(tr.handle({
      type: "response.function_call_arguments.delta",
      item_id: "item_1",
      delta: '{"q":',
    })).toEqual([]);
    expect(tr.handle({
      type: "response.function_call_arguments.delta",
      item_id: "item_1",
      delta: '"rose"}',
    })).toEqual([]);
    const done = tr.handle({
      type: "response.output_item.done",
      item: { type: "function_call", item_id: "item_1", call_id: "call_9", name: "lookup" },
    });
    expect(done).toHaveLength(1);
    expect(done[0]?.choices[0]?.delta.tool_calls).toEqual([
      { index: 0, id: "call_9", type: "function", function: { name: "lookup", arguments: '{"q":"rose"}' } },
    ]);
  });

  it("completed → usage + finish stop；incomplete max_output_tokens → length", () => {
    const tr = createResponsesChunkTranslator(META);
    const done = tr.handle({
      type: "response.completed",
      response: { usage: { input_tokens: 12, output_tokens: 8, total_tokens: 20 } },
    });
    expect(done[0]?.choices[0]?.finish_reason).toBe("stop");
    expect(done[0]?.usage).toEqual({ prompt_tokens: 12, completion_tokens: 8, total_tokens: 20 });
    expect(tr.finished).toBe(true);

    const tr2 = createResponsesChunkTranslator(META);
    const cut = tr2.handle({
      type: "response.incomplete",
      response: { incomplete_details: { reason: "max_output_tokens" } },
    });
    expect(cut[0]?.choices[0]?.finish_reason).toBe("length");
    const tr3 = createResponsesChunkTranslator(META);
    expect(tr3.handle({ type: "response.incomplete", response: {} })[0]?.choices[0]?.finish_reason).toBe("stop");
  });

  it("failed / error 帧抛流中错误（kind=upstream），带上游原文", () => {
    const tr = createResponsesChunkTranslator(META);
    expect(() => tr.handle({ type: "response.failed", response: { error: { code: "boom", message: "上游炸了" } } }))
      .toThrow(/上游炸了/);
    expect(tr.finished).toBe(true);
    expect(responsesErrorOf({ type: "error", error: { message: "限流" } })).toBe("限流");
    expect(responsesErrorOf({ type: "response.completed" })).toBeNull();
  });
});

describe("responsesUsageOf", () => {
  it("input/output → prompt/completion，total 缺省补和；details 容错读", () => {
    expect(responsesUsageOf({ input_tokens: 3, output_tokens: 4 })).toEqual({
      prompt_tokens: 3,
      completion_tokens: 4,
      total_tokens: 7,
    });
    expect(responsesUsageOf({
      input_tokens: 5,
      output_tokens: 6,
      total_tokens: 99,
      input_tokens_details: { cached_tokens: 2 },
      output_tokens_details: { reasoning_tokens: 3 },
    })).toEqual({
      prompt_tokens: 5,
      completion_tokens: 6,
      total_tokens: 99,
      prompt_tokens_details: { cached_tokens: 2 },
      completion_tokens_details: { reasoning_tokens: 3 },
    });
  });
});

describe("parseResponsesCompletion", () => {
  it("遍历 output[] 拼 reasoning/content，忽略顶层空 output_text 与空 text 分片", () => {
    const got = parseResponsesCompletion({
      id: "resp_1",
      status: "completed",
      output_text: "",
      output: [
        { type: "reasoning", summary: [{ type: "summary_text", text: "思考 A" }, { text: "思考 B" }] },
        { type: "message", content: [{ type: "output_text", text: "正文 A" }, { text: "" }] },
      ],
      usage: { input_tokens: 10, output_tokens: 20 },
    }, { model: "m" });
    expect(got.choices[0]?.message.content).toBe("正文 A");
    expect(got.choices[0]?.message.reasoning_content).toBe("思考 A思考 B");
    expect(got.choices[0]?.finish_reason).toBe("stop");
    expect(got.usage).toEqual({ prompt_tokens: 10, completion_tokens: 20, total_tokens: 30 });
  });

  it("output[] 里的 function_call 收进 tool_calls，incomplete max_output_tokens → length", () => {
    const got = parseResponsesCompletion({
      status: "incomplete",
      incomplete_details: { reason: "max_output_tokens" },
      output: [{ type: "function_call", call_id: "c1", name: "fn", arguments: '{"a":1}' }],
    }, { model: "m", completionId: "chatcmpl-zzzzzzzz" });
    expect(got.choices[0]?.message.tool_calls).toEqual([
      { index: 0, id: "c1", type: "function", function: { name: "fn", arguments: '{"a":1}' } },
    ]);
    expect(got.choices[0]?.finish_reason).toBe("length");
  });
});

describe("parseResponsesSseEvent", () => {
  it("data JSON 自带 type 时直接返回（实测路径）", () => {
    expect(parseResponsesSseEvent('data: {"type":"response.output_text.delta","delta":"hi"}\n'))
      .toEqual({ type: "response.output_text.delta", delta: "hi" });
  });

  it("缺 type 时用上一个 event: 行兜底配对", () => {
    const state = {};
    expect(parseResponsesSseEvent("event: response.output_text.delta\r", state)).toBeNull();
    expect(parseResponsesSseEvent('data: {"delta":"yo"}', state))
      .toEqual({ delta: "yo", type: "response.output_text.delta" });
  });
});
