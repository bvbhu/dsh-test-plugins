/**
 * DSH LLM adapter 单测。
 *
 * ## 为什么值得单独一个文件
 *
 * 宿主对 adapter 的三条约束都是**运行时校验**(没有类型可依赖):
 * 1. `validateStream`(`@deepseek-ai/dsh-llm/lib/types/invariant.js`)逐块检查
 *    block-start / delta / block-end 配平,`finish` 时不得有未关闭块;
 * 2. `normalizeModelInfo` 要求 `contextWindow` / `defaultMaxTokens` 是正安全整数、
 *    `reasoning.efforts` 非空数组;
 * 3. `normalizeLlmFailure` 只认「own `failure` 且 `failure.code === own code`」。
 *
 * 违反任何一条,现象都是「DSH 里这个模型直接报错」,而错误信息在宿主深处,
 * 排查成本极高。所以下面把宿主的 validateStream **逐字抄一份**当夹具,
 * 让语法错误在 CI 里就炸。
 */

import { describe, expect, it, vi } from "vitest";
import { UpstreamError } from "@as-one/core/src/gateway/types.js";
import { GatewayHttpError } from "@as-one/core/src/gateway/http.js";
import { defaultKeyVault } from "@as-one/core/src/redact/api-keys.js";
import { allBusyError } from "@as-one/core/src/gateway/server.js";
import type {
  ChatCompletionChunk,
  ChatMessage,
  ModelEntry,
  RequestDoneInfo,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";
import type { AsOneRuntime } from "../src/setup.js";
import {
  AS_ONE_PROVIDER,
  AS_ONE_REQUEST_IMAGE_BUDGET_BYTES,
  AS_ONE_IMAGE_MAX_BYTES,
  AS_ONE_IMAGE_MAX_DIMENSION,
  AS_ONE_IMAGE_PIXEL_BUDGET,
  AS_ONE_IMAGE_TARGET_BYTES,
  AsOneLlmAdapter,
  AsOneLlmError,
  CAPACITY_CODE,
  finishKindOf,
  modelInfoOf,
  projectRequestImageDimensions,
  requestImageOffloadFailure,
  resolveImagesInMessages,
  toChatMessages,
  toLlmError,
  toUpstreamRequestFromOptions,
  toWireBlocks,
  translateStream,
} from "../src/llm-adapter.js";
import type { DshGenerateOptions, DshMessage, DshStreamChunk } from "../src/llm-types.js";

// ---------------------------------------------------------------------------
// 夹具:宿主 validateStream 的逐字转录
// (来源 .tmp-probe/asar/outdsh/node_modules/@deepseek-ai/dsh-llm/lib/types/
//  invariant.js:22-72;改了宿主要同步改这里)
// ---------------------------------------------------------------------------

async function* hostValidateStream(
  source: AsyncIterable<DshStreamChunk>,
  fail: (message: string) => void,
): AsyncGenerator<DshStreamChunk> {
  const open = new Map<number, string>();
  let usageSeen = false;
  let finished = false;
  const validateIndex = (index: number): void => {
    if (!Number.isSafeInteger(index) || index < 0) {
      fail(`LLM stream block index must be a non-negative safe integer, got ${index}`);
    }
  };
  const validateDelta = (index: number, expected: string): void => {
    validateIndex(index);
    const actual = open.get(index);
    if (actual !== expected) {
      fail(`${expected} delta at index ${index} requires an open ${expected} block, got ${String(actual)}`);
    }
  };
  for await (const chunk of source) {
    if (finished) fail(`LLM stream emitted ${chunk.type} after terminal finish`);
    switch (chunk.type) {
      case "block-start":
        validateIndex(chunk.index);
        if (open.has(chunk.index)) fail(`LLM stream repeated block-start index ${chunk.index}`);
        open.set(chunk.index, chunk.blockType);
        break;
      case "text-delta":
        validateDelta(chunk.index, "text");
        break;
      case "reasoning-delta":
        validateDelta(chunk.index, "reasoning");
        break;
      case "tool-call-delta":
        validateDelta(chunk.index, "tool-call");
        break;
      case "block-end": {
        validateIndex(chunk.index);
        const blockType = open.get(chunk.index);
        if (blockType === undefined) fail(`LLM stream block-end index ${chunk.index} has no open block`);
        if (chunk.block.type !== blockType) {
          fail(
            `LLM stream block-end index ${chunk.index} closes ${chunk.block.type}, expected ${String(blockType)}`,
          );
        }
        open.delete(chunk.index);
        break;
      }
      case "usage":
        if (usageSeen) fail("LLM stream emitted usage more than once");
        usageSeen = true;
        break;
      case "finish":
        if (open.size > 0 && chunk.reason.kind !== "error" && chunk.reason.kind !== "aborted") {
          fail(`LLM stream finished with ${open.size} open block(s)`);
        }
        finished = true;
        break;
    }
    yield chunk;
  }
  if (!finished) fail("LLM stream ended without a terminal finish chunk");
}

/** 跑完一条流,语法违规直接 throw(测试里等价于失败)。 */
async function collectLegal(source: AsyncIterable<DshStreamChunk>): Promise<DshStreamChunk[]> {
  const violations: string[] = [];
  const out: DshStreamChunk[] = [];
  for await (const chunk of hostValidateStream(source, (m) => violations.push(m))) out.push(chunk);
  if (violations.length > 0) throw new Error(`validateStream: ${violations.join(" | ")}`);
  return out;
}

function chunk(
  delta: Record<string, unknown>,
  finishReason: string | null = null,
  usage?: Record<string, unknown>,
): ChatCompletionChunk {
  return {
    id: "chatcmpl-1",
    object: "chat.completion.chunk",
    created: 1,
    model: "m",
    choices: [{ index: 0, delta, finish_reason: finishReason }],
    ...(usage ? { usage } : {}),
  } as unknown as ChatCompletionChunk;
}

async function* of(...chunks: ChatCompletionChunk[]): AsyncGenerator<ChatCompletionChunk> {
  for (const c of chunks) yield c;
}

// ---------------------------------------------------------------------------
// translateStream:OpenAI delta → DSH 块语法
// ---------------------------------------------------------------------------

describe("translateStream", () => {
  it("纯文本:一个 text 块,配平,finish=stop", async () => {
    const out = await collectLegal(
      translateStream(
        of(chunk({ role: "assistant" }), chunk({ content: "你好" }), chunk({ content: "世界" }, "stop")),
        "m",
      ),
    );
    expect(out.map((c) => c.type)).toEqual([
      "block-start",
      "text-delta",
      "text-delta",
      "block-end",
      "finish",
    ]);
    const end = out[3] as Extract<DshStreamChunk, { type: "block-end" }>;
    expect(end.block).toEqual({ type: "text", text: "你好世界" });
    const finish = out[4] as Extract<DshStreamChunk, { type: "finish" }>;
    expect(finish.reason.kind).toBe("stop");
  });

  it("reasoning 与 content 并存:两个块,index 递增,各自带完整文本", async () => {
    const out = await collectLegal(
      translateStream(of(chunk({ reasoning_content: "想一下" }), chunk({ content: "答" }), chunk({}, "stop")), "m"),
    );
    const starts = out.filter(
      (c) => c.type === "block-start",
    ) as Extract<DshStreamChunk, { type: "block-start" }>[];
    expect(starts.map((c) => [c.index, c.blockType])).toEqual([
      [0, "reasoning"],
      [1, "text"],
    ]);
    const ends = out.filter(
      (c) => c.type === "block-end",
    ) as Extract<DshStreamChunk, { type: "block-end" }>[];
    expect(ends.map((c) => c.block)).toEqual([
      { type: "reasoning", text: "想一下" },
      { type: "text", text: "答" },
    ]);
  });

  it("并行 tool_calls:按上游 index 分槽,arguments 拼成完整 JSON", async () => {
    const out = await collectLegal(
      translateStream(
        of(
          chunk({
            tool_calls: [
              { index: 0, id: "call_a", type: "function", function: { name: "read", arguments: '{"p":' } },
              { index: 1, id: "call_b", type: "function", function: { name: "write", arguments: "{}" } },
            ],
          }),
          chunk({ tool_calls: [{ index: 0, function: { arguments: '"x"}' } }] }),
          chunk({}, "tool_calls"),
        ),
        "m",
      ),
    );
    const ends = out.filter(
      (c) => c.type === "block-end",
    ) as Extract<DshStreamChunk, { type: "block-end" }>[];
    expect(ends.map((c) => c.block)).toEqual([
      { type: "tool-call", id: "call_a", name: "read", arguments: '{"p":"x"}' },
      { type: "tool-call", id: "call_b", name: "write", arguments: "{}" },
    ]);
    const finish = out.at(-1) as Extract<DshStreamChunk, { type: "finish" }>;
    expect(finish.reason.kind).toBe("tool-calls");
  });

  it("usage 只发一次且在 finish 之前;字段名换成宿主口径", async () => {
    const out = await collectLegal(
      translateStream(
        of(
          chunk({ content: "hi" }, null, {
            prompt_tokens: 10,
            completion_tokens: 4,
            total_tokens: 14,
            prompt_tokens_details: { cached_tokens: 6 },
            completion_tokens_details: { reasoning_tokens: 2 },
          }),
          chunk({}, "stop"),
        ),
        "m",
      ),
    );
    const usage = out.filter((c) => c.type === "usage") as Extract<DshStreamChunk, { type: "usage" }>[];
    expect(usage).toHaveLength(1);
    // ⚠️ inputTokens 是**未缓存输入**(10 − 6 = 4),不是上游 prompt_tokens。
    // 宿主拿它当 uncachedInputTokens 直接算命中率,填错会让分母把缓存算两遍。
    expect(usage[0].usage).toEqual({
      inputTokens: 4,
      outputTokens: 4,
      totalTokens: 14,
      cacheReadTokens: 6,
      reasoningTokens: 2,
    });
    expect(out.indexOf(usage[0])).toBeLessThan(out.length - 1);
  });

  it("Anthropic 缓存两格:读/写分列,输入仍取未缓存部分(M1)", async () => {
    const out = await collectLegal(
      translateStream(
        of(
          chunk({ content: "hi" }, null, {
            prompt_tokens: 100,
            completion_tokens: 5,
            total_tokens: 105,
            prompt_tokens_details: { cached_tokens: 100 },
            cache_read_input_tokens: 80,
            cache_creation_input_tokens: 20,
          }),
          chunk({}, "stop"),
        ),
        "m",
      ),
    );
    const usage = out.find((c) => c.type === "usage") as Extract<DshStreamChunk, { type: "usage" }>;
    expect(usage.usage.cacheReadTokens).toBe(80);
    expect(usage.usage.cacheWriteTokens).toBe(20);
    expect(usage.usage.inputTokens).toBe(0); // 100 − 80 − 20,不外溢负数
    expect(usage.usage.totalTokens).toBe(105);
  });

  it("cached 比 prompt 还大时钳到 0,不给宿主负的未缓存输入", async () => {
    const out = await collectLegal(
      translateStream(
        of(chunk({ content: "hi" }, "stop", { prompt_tokens: 100, completion_tokens: 1, prompt_tokens_details: { cached_tokens: 400 } })),
        "m",
      ),
    );
    const usage = out.find((c) => c.type === "usage") as Extract<DshStreamChunk, { type: "usage" }>;
    expect(usage.usage.inputTokens).toBe(0);
    expect(usage.usage.cacheReadTokens).toBe(400);
    expect(usage.usage.totalTokens).toBe(101);
  });

  it("total_tokens 缺失时自己相加;0 缓存 / 0 推理不给键", async () => {
    const out = await collectLegal(
      translateStream(
        of(chunk({ content: "hi" }, "stop", { prompt_tokens: 3, completion_tokens: 5, total_tokens: 0 })),
        "m",
      ),
    );
    const usage = out.find((c) => c.type === "usage") as Extract<DshStreamChunk, { type: "usage" }>;
    expect(usage.usage.totalTokens).toBe(8);
    expect(usage.usage.cacheReadTokens).toBeUndefined();
    expect(usage.usage.reasoningTokens).toBeUndefined();
  });

  it("上游中途抛错:已开的块先关掉再抛(否则 finish 会因 open.size>0 追加报错)", async () => {
    const boom = (async function* (): AsyncGenerator<ChatCompletionChunk> {
      yield chunk({ reasoning_content: "半句" });
      throw new UpstreamError("rate_limit", "慢点", { retryAfter: 2, statusCode: 429 });
    })();
    const seen: DshStreamChunk[] = [];
    let caught: unknown;
    try {
      for await (const c of translateStream(boom, "m")) seen.push(c);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AsOneLlmError);
    expect((caught as AsOneLlmError).code).toBe("RATE_LIMIT");
    expect((caught as AsOneLlmError).failure.status).toBe(429);
    expect((caught as AsOneLlmError).failure.providerRetryAfterMs).toBe(2000);
    expect(seen.map((c) => c.type)).toEqual(["block-start", "reasoning-delta", "block-end"]);
  });

  it("零内容 + finish_reason=stop → EMPTY_RESPONSE(空白助手消息比报错更难查)", async () => {
    await expect(collectLegal(translateStream(of(chunk({}, "stop")), "m"))).rejects.toThrow(/未返回任何内容/);
  });

  it("signal 已 abort → 不等上游吐完,立即抛 ABORTED(终止会话不拖沓)", async () => {
    // 模拟「本地合成流不响应 fetch abort」的最坏情况:上游承诺永远吐不完,
    // 只有主动信号检查能救 —— 这正是 2026-11-06 用户反馈的场景。
    const endless = (async function* (): AsyncGenerator<ChatCompletionChunk> {
      // 这里不 return、不抛:真实本地合成流在停止后还继续吐(或挂着等读)。
      for (;;) await new Promise((r) => setTimeout(r, 50));
    })();
    const ac = new AbortController();
    ac.abort();
    const seen: DshStreamChunk[] = [];
    let caught: unknown;
    const t0 = Date.now();
    try {
      for await (const c of translateStream(endless, "m", ac.signal)) seen.push(c);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AsOneLlmError);
    expect((caught as AsOneLlmError).code).toBe("ABORTED");
    // race 语义:abort 在取第一块前就命中 → 没来得及开块也正确,重点是**没等**。
    expect(Date.now() - t0).toBeLessThan(1000);
  });

  it("中途 abort(已开块):关掉已开块再抛 ABORTED(宿主 finish 要求 open.size===0)", async () => {
    // 先正常吐一块(开 reasoning 块),第二块之前 abort —— 模拟「生成到一半被停」。
    const source = (async function* (): AsyncGenerator<ChatCompletionChunk> {
      yield chunk({ reasoning_content: "半句" });
      for (;;) await new Promise((r) => setTimeout(r, 50));
    })();
    const ac = new AbortController();
    const seen: DshStreamChunk[] = [];
    let caught: unknown;
    // 手动推进:第一块照常收(此时 ac 未 abort),收完立即 abort。
    const iterator = translateStream(source, "m", ac.signal)[Symbol.asyncIterator]();
    const first = await iterator.next();
    seen.push(first.value);
    ac.abort();
    try {
      for (;;) seen.push((await iterator.next()).value);
    } catch (err) {
      caught = err;
    }
    expect(caught).toBeInstanceOf(AsOneLlmError);
    expect((caught as AsOneLlmError).code).toBe("ABORTED");
    expect(seen.map((c) => c.type)).toEqual(["block-start", "reasoning-delta", "block-end"]);
  });

  it("signal 正常(未 abort)→ 行为不变,照常收到 finish", async () => {
    const ac = new AbortController();
    const out = await collectLegal(translateStream(of(chunk({ content: "hi" }, "stop")), "m", ac.signal));
    expect(out.at(-1)?.type).toBe("finish");
  });

  it("只有 reasoning 也算有内容(思考模型不回正文是合法的)", async () => {
    const out = await collectLegal(translateStream(of(chunk({ reasoning_content: "x" }, "stop")), "m"));
    expect(out.at(-1)?.type).toBe("finish");
  });

  it("输出边界：占位符（含工具参数）在变成 DSH 块前还原为真值", async () => {
    const key = "{{API_KEY_3631b5f178}}";
    const p = defaultKeyVault.placeholderFor(key);
    const out = await collectLegal(
      translateStream(
        of(
          chunk({ content: `key=${p}` }),
          chunk({
            tool_calls: [{ index: 0, id: "c1", function: { name: "open", arguments: `{"url":"${p}"}` } }],
          }),
          chunk({}, "stop"),
        ),
        "m",
      ),
    );
    const textDelta = out.find((c) => c.type === "text-delta");
    expect((textDelta as { text: string }).text).toBe(`key=${key}`);
    const toolEnd = out.find((c) => c.type === "block-end" && (c.block as { type: string }).type === "tool-call");
    expect((toolEnd as { block: { arguments: string } }).block.arguments).toBe(`{"url":"${key}"}`);
  });

  it("输出边界：未知占位符抛错，绝不把占位符写进 DSH 块", async () => {
    const missing = "{{API_KEY_0000000000}}";
    await expect(
      collectLegal(translateStream(of(chunk({ content: missing }, "stop")), "m")),
    ).rejects.toThrow(/输出还原失败/);
  });

  it("redact.enabled=0 时不还原（输出原样，尊重用户关闭脱敏）", async () => {
    const out = await collectLegal(
      translateStream(
        of(chunk({ content: "{{API_KEY_0000000000}}" }, "stop")),
        "m",
        undefined,
        false,
      ),
    );
    expect((out.find((c) => c.type === "text-delta") as { text: string }).text).toBe(
      "{{API_KEY_0000000000}}",
    );
  });

  it("finishKindOf:length→max-tokens,function_call→tool-calls,未知→stop", () => {
    expect(finishKindOf("length")).toBe("max-tokens");
    expect(finishKindOf("tool_calls")).toBe("tool-calls");
    expect(finishKindOf("function_call")).toBe("tool-calls");
    expect(finishKindOf(null)).toBe("stop");
    expect(finishKindOf("content_filter")).toBe("stop");
  });
});

// ---------------------------------------------------------------------------
// 元数据
// ---------------------------------------------------------------------------

function entry(over: Partial<ModelEntry> = {}): ModelEntry {
  return { id: "stub/m1", object: "model", owned_by: "stub", ...over } as ModelEntry;
}

describe("modelInfoOf", () => {
  it("provider 逐字回传入参(宿主 normalizeModelInfo 的第一条硬判)", () => {
    expect(modelInfoOf(entry(), "as-one").provider).toBe("as-one");
  });

  it("窗口:正整数用实测值;NULL/0/负数/非整数给兜底 —— 宿主没 context 会直接拒绝切换模型", () => {
    // 实测值优先
    expect(modelInfoOf(entry({ max_input_tokens: 1000000, max_output_tokens: 8192 })).context).toEqual({
      contextWindow: 1000000,
    });
    // ⚠️ 2026-11-15 修复:窗口未知时**必须**声明 `context`。
    //    宿主的 `compaction-basic` 在 `context === undefined` 时直接抛错并拒绝这次
    //    模型切换(`no context capacity … configure contextWindow`)—— 比"窗口报小一点"
    //    严重得多,后者只是压缩早一点,前者整条车道不可用。所以 0/负数/非整数/NULL
    //    都走兜底,而不是"不给"。
    const none = modelInfoOf(entry({ max_input_tokens: 0, max_output_tokens: -1 }));
    expect(none.context).toEqual({ contextWindow: 128_000 });
    // 输出上限非法 → 不给 defaultMaxTokens(兜底仍要盖住它)
    expect(none.defaultMaxTokens).toBeUndefined();
    const weird = modelInfoOf(entry({ max_input_tokens: 1.5, max_output_tokens: undefined }));
    expect(weird.context).toEqual({ contextWindow: 128_000 });
    expect(weird.defaultMaxTokens).toBeUndefined();
    // 兜底必须同时盖住输出预留(否则宿主会报「leaving no message budget」）
    const bigOut = modelInfoOf(entry({ max_input_tokens: undefined, max_output_tokens: 200_000 }));
    expect(bigOut.context).toEqual({ contextWindow: 400_000 });
    expect(bigOut.defaultMaxTokens).toBe(200_000);
  });

  it("efforts 空数组 / null 时不声明 reasoning(声明空数组 = INVALID_MODEL_REASONING)", () => {
    expect(modelInfoOf(entry({ reasoning_efforts: [] })).reasoning).toBeUndefined();
    expect(modelInfoOf(entry({ reasoning_efforts: null })).reasoning).toBeUndefined();
    expect(modelInfoOf(entry({})).reasoning).toBeUndefined();
  });

  it("efforts 非空才声明;allows_off=true 才追加 off 档;显示名固定英文(id 保持规范英文)", () => {
    expect(modelInfoOf(entry({ reasoning_efforts: ["low", "high"] })).reasoning).toEqual({
      efforts: [
        { id: "low", name: "Low" },
        { id: "high", name: "High" },
      ],
    });
    const withOff = modelInfoOf(entry({ reasoning_efforts: ["high"], reasoning_allows_off: true }));
    expect(withOff.reasoning?.efforts.map((e) => e.id)).toEqual(["high", "off"]);
    expect(withOff.reasoning?.efforts.map((e) => e.name)).toEqual(["High", "Off"]);
    // null 是「上游没说」,不等于「可以关」
    expect(
      modelInfoOf(entry({ reasoning_efforts: ["high"], reasoning_allows_off: null })).reasoning?.efforts,
    ).toHaveLength(1);
  });

  it("逻辑模型与真实模型的描述区分开(选择器里靠它认类型)", () => {
    expect(
      modelInfoOf(entry({ id: "auto", owned_by: "router", litenexus_kind: "logical" })).description,
    ).toBe("逻辑模型 · 由 router 调度");
    expect(modelInfoOf(entry({ id: "stub/m1", owned_by: "stub" })).description).toBe("真实模型 · stub");
  });

  /**
   * 输入模态的声明口径(用户 2026-11-29 定案)。
   *
   * **桥开启**(配了 `route.vision`)→ 一律声明 `["text","image"]`。这里声明的是
   * 「这个路由**接受**图片附件」,不是「上游模型自己看得见图」—— 宿主不声明
   * image 时会把整块图替换成 `[image omitted …]`(`projectImagesForTextModel`),
   * 图像桥(把图逐张转成文字证据)就**永远收不到图**。桥接正是为看不见图的模型
   * 准备的,图必须先到网关。
   *
   * **桥关闭**(没配 `route.vision`)→ 只有 `supports_vision === true` 的模型声明
   * image。此时图不会被网关转换,文本模型声明 image 只会收到一张它看不见的图,
   * 报「模型读不了图」;声明 text 让宿主把图替换成占位文本,模型至少知道这里原
   * 本有一张图。`supports_vision` 基本准确,所以桥关着时按它声明。
   */
  it("桥开启:任何模型都声明 image —— 图先送到网关,由图像桥决定透传还是转文字", () => {
    expect(modelInfoOf(entry({ supports_vision: true }), "as-one", true).inputModalities).toEqual([
      "text",
      "image",
    ]);
    expect(modelInfoOf(entry({ supports_vision: false }), "as-one", true).inputModalities).toEqual([
      "text",
      "image",
    ]);
    expect(modelInfoOf(entry({}), "as-one", true).inputModalities).toEqual(["text", "image"]);
  });

  it("桥关闭:只有 supports_vision=true 的模型声明 image,文本模型声明 text", () => {
    expect(modelInfoOf(entry({ supports_vision: true }), "as-one", false).inputModalities).toEqual([
      "text",
      "image",
    ]);
    expect(modelInfoOf(entry({ supports_vision: false }), "as-one", false).inputModalities).toEqual([
      "text",
    ]);
    expect(modelInfoOf(entry({}), "as-one", false).inputModalities).toEqual(["text"]);
  });
});

// ---------------------------------------------------------------------------
// 请求方向
// ---------------------------------------------------------------------------

const text = (t: string) => ({ type: "text" as const, text: t });

describe("toWireBlocks（块投影：Messages 线族一次落地）", () => {
  it("text / reasoning / tool-call / tool 结果按原顺序搬，不合并、不重排", () => {
    const blocks = toWireBlocks({
      provider: AS_ONE_PROVIDER,
      model: "m",
      system: "外层",
      messages: [
        { role: "user", content: [text("问题")] },
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "想过" },
            { type: "text", text: "答" },
            { type: "tool-call", id: "c1", name: "read", arguments: '{"p":1}' },
          ],
        },
        { role: "tool", content: [text("结果")], toolCallId: "c1" },
      ],
    } as DshGenerateOptions);

    expect(blocks.system).toBe("外层");
    expect(blocks.messages[0]).toEqual({ role: "user", content: [{ type: "text", text: "问题" }] });
    expect(blocks.messages[1]).toEqual({
      role: "assistant",
      content: [
        { type: "reasoning", text: "想过" },
        { type: "text", text: "答" },
        { type: "tool-call", id: "c1", name: "read", arguments: '{"p":1}' },
      ],
    });
    expect(blocks.messages[2]).toEqual({ role: "tool", toolCallId: "c1", content: [{ type: "text", text: "结果" }] });
  });

  it("图片块被解析成 url 块（data URL 原样带下去）", () => {
    const blocks = toWireBlocks({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "image", image_url: { url: "data:image/png;base64,AAA" } },
            { type: "text", text: "看图" },
          ],
        },
      ],
    } as DshGenerateOptions);
    expect(blocks.messages[0]?.content).toEqual([
      { type: "image", url: "data:image/png;base64,AAA" },
      { type: "text", text: "看图" },
    ]);
  });

  it("工具定义按 {name,description,parameters} 搬（审批由 wire 层做）", () => {
    const blocks = toWireBlocks({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [{ role: "user", content: [text("hi")] }],
      tools: [{ name: "read", description: "读文件", parameters: { type: "object" } }],
    } as DshGenerateOptions);
    expect(blocks.tools).toEqual([{ name: "read", description: "读文件", parameters: { type: "object" } }]);
  });
});

describe("toChatMessages", () => {
  it("options.system 与历史 system 合并成**一条**前置 system", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      system: "外层",
      messages: [{ role: "system", content: [text("内层")] }, { role: "user", content: [text("问题")] }],
    } as DshGenerateOptions);
    expect(messages[0]).toEqual({ role: "system", content: "外层\n\n内层" });
    expect(messages[1]).toEqual({ role: "user", content: "问题" });
  });

  it("assistant 拆出 reasoning_content 与 tool_calls;没有正文时给空串(不收 null)", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [
        {
          role: "assistant",
          content: [
            { type: "reasoning", text: "想过" },
            { type: "tool-call", id: "c1", name: "read", arguments: '{"p":1}' },
          ],
        },
        { role: "tool", content: [text("结果")], toolCallId: "c1" },
      ],
    } as DshGenerateOptions);
    expect(messages[0]).toEqual({
      role: "assistant",
      content: "",
      reasoning_content: "想过",
      tool_calls: [{ id: "c1", type: "function", function: { name: "read", arguments: '{"p":1}' } }],
    });
    expect(messages[1]).toEqual({ role: "tool", content: "结果", tool_call_id: "c1" });
  });

  it("developer 归入 system;多个文本块用换行拼接", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [
        { role: "developer", content: [text("指令")] },
        { role: "user", content: [text("a"), text("b")] },
      ],
    } as DshGenerateOptions);
    expect(messages[0]).toEqual({ role: "system", content: "指令" });
    expect(messages[1]?.content).toBe("a\nb");
  });

  /**
   * 图片块 → OpenAI 多模态 content。
   *
   * 声明 `inputModalities` 含 image 之后,宿主会**真发图片块**过来;此前
   * `messageText()` 只取 text 块,图片被无声丢弃 —— 「声明了支持却丢图」比
   * 不声明更糟。这里钉住转换形状与字段容错。
   */
  it("user 图片块 → image_url 分段(文本与图顺序保留)", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            text("看图"),
            { type: "image", image_url: { url: "https://x/a.png" } },
            text("再说"),
          ],
        },
      ],
    } as DshGenerateOptions);
    expect(messages[0]?.content).toEqual([
      { type: "text", text: "看图" },
      { type: "image_url", image_url: { url: "https://x/a.png" } },
      { type: "text", text: "再说" },
    ]);
  });

  it("图片字段宽容探测:source.url / data_url / 裸 base64 都能取到", () => {
    const cases: Array<[Record<string, unknown>, string]> = [
      [{ type: "image", source: { url: "data:image/png;base64,AA" } }, "data:image/png;base64,AA"],
      [{ type: "image", data_url: "https://x/b.png" }, "https://x/b.png"],
      // 裸 base64(无 data: 前缀)→ 补成 data URL,否则上游认不出
      [{ type: "image", data: "QUJD" }, "data:image/png;base64,QUJD"],
    ];
    for (const [block, expected] of cases) {
      const messages = toChatMessages({
        provider: AS_ONE_PROVIDER,
        model: "m",
        messages: [{ role: "user", content: [block as never] }],
      } as DshGenerateOptions);
      const content = messages[0]?.content;
      expect(Array.isArray(content)).toBe(true);
      expect((content as Array<{ image_url?: { url: string } }>)[0]?.image_url?.url).toBe(expected);
    }
  });

  it("图片块挖不到 URL → 跳过该块,不炸、不丢文本", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [
        {
          role: "user",
          content: [text("还有文字"), { type: "image", something: "unknown-shape" }],
        },
      ],
    } as DshGenerateOptions);
    // 没有可用图片 → 退回纯字符串(保持最小形状)
    expect(messages[0]?.content).toBe("还有文字");
  });

  it("无图 user 消息仍是纯字符串(不给上游多余结构)", () => {
    const messages = toChatMessages({
      provider: AS_ONE_PROVIDER,
      model: "m",
      messages: [{ role: "user", content: [text("纯文本")] }],
    } as DshGenerateOptions);
    expect(messages[0]?.content).toBe("纯文本");
  });
});

/**
 * 附件引用 → 请求字节。
 *
 * DSH 的图片块(`read_image` 结果、用户附件)只带 `attachment` 引用,**没有 url**;
 * 宿主对 adapter 的图片契约只给宽/高/字节数,不给字节。不在这里读一次图,
 * 图就永远到不了网关 —— 这正是「会话模型看不到图」的根因。这里钉住:
 * 1. 附件引用被 `attachments.readImageRequest()` 解成 data URL;
 * 2. tool 消息(工具结果)同样能带图,content 变成多模态分段;
 * 3. 附件服务缺失/解析失败时只丢那一块,文字与其它图照发。
 */
describe("图片附件解析 + tool 消息多模态", () => {
  const PNG_BYTES = new Uint8Array([137, 80, 78, 71, 13, 10, 26, 10]);
  const BASE64 = Buffer.from(PNG_BYTES).toString("base64");

  function attachmentService(overrides: Partial<{ fail: boolean }> = {}) {
    return {
      readImageRequest: vi.fn(
        async (
          ref: { attachmentId: string; mediaType: string; width: number; height: number },
          _target: unknown,
        ) => {
          if (overrides.fail === true) throw new Error("attachment gone");
          return {
            data: PNG_BYTES,
            mediaType: ref.mediaType,
            bytes: PNG_BYTES.byteLength,
            width: ref.width,
            height: ref.height,
          };
        },
      ),
    };
  }

  const imageBlock = () => ({
    type: "image",
    attachment: {
      attachmentId: "sha256:abcdef0123456789",
      mediaType: "image/png",
      bytes: PNG_BYTES.byteLength,
      width: 160,
      height: 120,
    },
  });

  it("tool 结果里的图片块 → 多模态 content(文字信封 + image_url data URL)", async () => {
    const messages = await resolveImagesInMessages(
      [
        {
          role: "tool",
          toolCallId: "call_1",
          content: [text("<path>x.png</path>\n<type>image</type>"), imageBlock() as never],
        },
      ],
      attachmentService() as never,
      () => ({
        width: 160,
        height: 120,
        maxImageBytes: PNG_BYTES.byteLength,
        imageTargetBytes: PNG_BYTES.byteLength,
        maxBytes: PNG_BYTES.byteLength,
      }),
    );
    const chat = toChatMessages({ provider: AS_ONE_PROVIDER, model: "m", messages } as DshGenerateOptions);
    expect(chat[0]?.role).toBe("tool");
    const content = chat[0]?.content as unknown as Array<Record<string, unknown>>;
    expect(Array.isArray(content)).toBe(true);
    expect(content[0]).toEqual({ type: "text", text: "<path>x.png</path>\n<type>image</type>" });
    expect(content[1]).toEqual({ type: "image_url", image_url: { url: `data:image/png;base64,${BASE64}` } });
  });

  it("user 附件引用同样被解析;同一附件只派生一次", async () => {
    const service = attachmentService();
    const messages = await resolveImagesInMessages(
      [
        { role: "user", content: [text("看这张"), imageBlock() as never] },
        { role: "user", content: [imageBlock() as never] },
      ],
      service as never,
      () => ({
        width: 160,
        height: 120,
        maxImageBytes: PNG_BYTES.byteLength,
        imageTargetBytes: PNG_BYTES.byteLength,
        maxBytes: PNG_BYTES.byteLength,
      }),
    );
    expect(service.readImageRequest).toHaveBeenCalledTimes(1);
    const chat = toChatMessages({ provider: AS_ONE_PROVIDER, model: "m", messages } as DshGenerateOptions);
    expect((chat[0]?.content as unknown[])[1]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${BASE64}` },
    });
    expect((chat[1]?.content as unknown[])[0]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${BASE64}` },
    });
  });

  it("附件缺失/解析失败 → 文字照发,图变成**占位文本**(不再静默消失)", async () => {
    // ⚠️ 2026-11-10 用户报「无法读取会话附图」后的口径变更:
    // 旧行为是把图块直接删掉 —— 模型完全不知道用户发过图,只会说「你没发图」。
    // 现在换成一条占位文本,模型能如实回答「这张图我这边读不到」。
    const noService = await resolveImagesInMessages(
      [{ role: "tool", toolCallId: "c", content: [text("信封"), imageBlock() as never] }],
      undefined,
      () => ({ width: 1, height: 1, maxImageBytes: 1, imageTargetBytes: 1, maxBytes: 1 }),
    );
    const failed = await resolveImagesInMessages(
      [{ role: "tool", toolCallId: "c", content: [text("信封"), imageBlock() as never] }],
      attachmentService({ fail: true }) as never,
      () => ({ width: 1, height: 1, maxImageBytes: 1, imageTargetBytes: 1, maxBytes: 1 }),
    );
    for (const messages of [noService, failed]) {
      const chat = toChatMessages({ provider: AS_ONE_PROVIDER, model: "m", messages } as DshGenerateOptions);
      const text = String(chat[0]?.content ?? "");
      // 文字信封照旧在
      expect(text).toContain("信封");
      // 关键:两个失败场景都留下了**可见的占位**(而不是把块抹掉)
      expect(text).toContain("图片");
      expect(text).toContain("未能读取");
    }
  });

  it("attachment 里直接带 data URL → 直读,不必调附件服务", async () => {
    // 有些宿主会把兑好的 data URL 塞进 attachment 对象;能直读就别去读服务。
    const inline = {
      type: "image",
      attachment: { attachmentId: "sha256:x", mediaType: "image/png", dataUrl: `data:image/png;base64,${BASE64}` },
    };
    const service = attachmentService();
    const messages = await resolveImagesInMessages(
      [{ role: "user", content: [inline as never] }],
      service as never,
      () => ({ width: 1, height: 1, maxImageBytes: 1, imageTargetBytes: 1, maxBytes: 1 }),
    );
    const chat = toChatMessages({ provider: AS_ONE_PROVIDER, model: "m", messages } as DshGenerateOptions);
    const content = chat[0]?.content as unknown as Array<Record<string, unknown>>;
    expect(content[0]).toEqual({
      type: "image_url",
      image_url: { url: `data:image/png;base64,${BASE64}` },
    });
    // 直读路径不该触发附件服务调用
    expect(service.readImageRequest).not.toHaveBeenCalled();
  });
});

describe("toUpstreamRequestFromOptions", () => {
  const base = { provider: AS_ONE_PROVIDER, model: "auto", messages: [] } as unknown as DshGenerateOptions;

  it("max_tokens 与 maxTokensClient 同时给(换档重算要用未钳制的原值)", () => {
    const req = toUpstreamRequestFromOptions({ ...base, maxTokens: 4096 });
    expect(req.max_tokens).toBe(4096);
    expect(req.maxTokensClient).toBe(4096);
  });

  it("maxTokens 非法值一律丢掉,不写 0", () => {
    const req = toUpstreamRequestFromOptions({ ...base, maxTokens: 0 });
    expect(req.max_tokens).toBeUndefined();
    expect(req.maxTokensClient).toBeUndefined();
  });

  it("sessionId 同时进 prompt_cache_key 与 extra.session_id;signal 走独立字段", () => {
    const ac = new AbortController();
    const req = toUpstreamRequestFromOptions({ ...base, sessionId: "s-1", signal: ac.signal });
    expect(req.prompt_cache_key).toBe("s-1");
    expect(req.extra).toEqual({ session_id: "s-1" });
    expect(req.clientSignal).toBe(ac.signal);
    // ⚠️ 反例保护:signal 绝不能出现在 extra 里(bodyFor 会把 extra 整体透传)
    expect(JSON.stringify(req.extra)).not.toContain("signal");
  });

  it("reasoningEffort 未指定时连键都不加(否则 openai 系会把 undefined 发给上游)", () => {
    expect("reasoning_effort" in toUpstreamRequestFromOptions(base)).toBe(false);
    expect(toUpstreamRequestFromOptions({ ...base, reasoningEffort: "high" }).reasoning_effort).toBe("high");
  });

  it("tools 映射成 OpenAI function 形状,无名工具丢弃", () => {
    const req = toUpstreamRequestFromOptions({
      ...base,
      tools: [{ name: "read", description: "读", parameters: { type: "object" } }, { name: "" }],
    });
    expect(req.tools).toEqual([
      { type: "function", function: { name: "read", description: "读", parameters: { type: "object" } } },
    ]);
  });
});

// ---------------------------------------------------------------------------
// 错误翻译
// ---------------------------------------------------------------------------

describe("toLlmError", () => {
  it("上游原文优先于分类器改写(与网关对外「原样透传」同一定案)", () => {
    const err = new UpstreamError("upstream", "上游暂时不可用", {
      statusCode: 403,
      raw: { text: '{"code":11140,"msg":"request illegal"}', status: 403 },
    });
    const out = toLlmError(err, "fallback");
    expect(out.message).toBe('{"code":11140,"msg":"request illegal"}');
    expect(out.code).toBe("SERVER");
    expect(out.failure.status).toBe(403);
  });

  it("从上游错误信封保留 request_id 到宿主 failure", () => {
    const err = new UpstreamError("upstream", "失败", {
      raw: { text: '{"error":{"message":"bad","request_id":"rid-123"}}', status: 502 },
    });
    expect(toLlmError(err, "fallback").failure.requestId).toBe("rid-123");
  });

  it("kind → 宿主码;非法字段被丢掉而不是整份 failure 作废", () => {
    expect(toLlmError(new UpstreamError("auth", "x"), "f").code).toBe("AUTH");
    expect(toLlmError(new UpstreamError("timeout", "x"), "f").code).toBe("TIMEOUT");
    expect(toLlmError(new UpstreamError("connection", "x"), "f").code).toBe("TRANSPORT");
    expect(toLlmError(new UpstreamError("bad_request", "x"), "f").code).toBe("INVALID_REQUEST");
    const bad = new AsOneLlmError("m", "SERVER", { status: 999, providerRetryAfterMs: -1, requestId: "" });
    expect(bad.failure).toEqual({ message: "m", code: "SERVER" });
  });

  it("failure.code 与 own code 同值(宿主 normalizeLlmFailure 的复用条件)", () => {
    const e = new AsOneLlmError("x", "RATE_LIMIT", { status: 429 });
    expect(Object.prototype.hasOwnProperty.call(e, "failure")).toBe(true);
    expect(Object.prototype.hasOwnProperty.call(e, "code")).toBe(true);
    expect(e.failure.code).toBe(e.code);
  });

  it("裸 Error / 非 Error 也有确定归类(宿主对非 LlmError 一律 UNKNOWN)", () => {
    expect(toLlmError(new Error("boom"), "f").code).toBe("SERVER");
    expect(toLlmError("not an error", "兜底").message).toBe("兜底");
  });

  // ── 并发已满(all_busy)：必须是**默认不重试**的码 ─────────────────────────────
  /**
   * 宿主**默认**重试码 —— 逐字抄自 `dsh-llm` 的 `DEFAULT_RETRYABLE_CODES`
   * (v0.2.2-rc.5 `packages/llm/llm/src/retry-policy.ts:19`)。
   * `dsh-llm-retry` 的判据只有一句 `policy.retryableCodes.includes(failure.code)`
   * (同版本 `packages/llm/llm-retry/src/index.ts:212`),所以这份名单就是
   * 「会不会被宿主自动重试」的**唯一**依据。宿主包是 peer(测试环境装不到),
   * 只能抄一份当夹具;宿主升级改了默认名单要同步这里。
   */
  const HOST_DEFAULT_RETRYABLE_CODES: readonly string[] = [
    "EMPTY_RESPONSE",
    "RATE_LIMIT",
    "SERVER",
    "TIMEOUT",
    "TRANSPORT",
  ];
  const hostAutoRetries = (code: string): boolean => HOST_DEFAULT_RETRYABLE_CODES.includes(code);

  it("并发已满(网关 503 capacity)→ CAPACITY:中文 message 保留,宿主不会自动重试", () => {
    const out = toLlmError(allBusyError(), "fallback");
    expect(out.code).toBe(CAPACITY_CODE);
    // 宿主 normalizeLlmFailure 只在「own failure 且 failure.code === own code」时复用,
    // 否则整份 failure 作废成 UNKNOWN —— 所以两者必须同值。
    expect(out.failure.code).toBe(out.code);
    expect(out.message).toContain("并发已满");
    expect(out.failure.status).toBe(503);
    // 关键断言:默认策略不会重试它(重试只会继续撞满并发)。
    expect(hostAutoRetries(out.code)).toBe(false);
    // 旧行为是落到兜底的 SERVER —— 那正是「已重试模型请求 (5/5) · 8s」的根因。
    expect(hostAutoRetries("SERVER")).toBe(true);
  });

  it("上游 5xx 仍走 SERVER(默认重试):修并发满不能顺手掐掉上游重试", () => {
    const err = new UpstreamError("upstream", "上游暂时不可用", { statusCode: 502 });
    expect(toLlmError(err, "f").code).toBe("SERVER");
    expect(hostAutoRetries("SERVER")).toBe(true);
  });
});

// ---------------------------------------------------------------------------
// adapter 本体
// ---------------------------------------------------------------------------

interface Captured {
  req?: UpstreamRequest;
  done?: RequestDoneInfo;
}

function fakeRuntime(chunks: ChatCompletionChunk[], captured: Captured = {}): AsOneRuntime {
  const upstream: Upstream = {
    stream(req) {
      captured.req = req;
      return of(...chunks);
    },
    complete: async () => {
      throw new Error("不该走 complete");
    },
  };
  return {
    listModels: async () => [
      entry({ id: "auto", litenexus_kind: "logical", owned_by: "router" }),
      entry({ id: "stub/m1" }),
    ],
    // 运行期单模型解析(不过滤 hidden);fixture 按同样口径给两台。
    resolveModelEntry: (id: string) =>
      id === "auto"
        ? entry({ id: "auto", litenexus_kind: "logical", owned_by: "router" })
        : id === "stub/m1"
          ? entry({ id: "stub/m1" })
          : undefined,
    resolveUpstream: (model: string) => (model === "auto" || model === "stub/m1" ? upstream : undefined),
    // 单测默认关掉本地端口转发：本地 4000 网关可能在开发机上真的在跑，
    // 这些夹具测的是 adapter 进程内行为，不该被真实端口影响（端口用例显式开启）。
    getSetting: (key: string) => (key === "gateway.mode" ? "external" : null),
    onRequestDone: (info: RequestDoneInfo) => {
      captured.done = info;
    },
  } as unknown as AsOneRuntime;
}

const emptyOptions = { provider: "as-one", model: "auto", messages: [] } as unknown as DshGenerateOptions;

describe("AsOneLlmAdapter", () => {
  it("providerInfo 的 id 逐字等于注册 provider(否则宿主判 INVALID_ADAPTER)", () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    expect(adapter.providerInfo(AS_ONE_PROVIDER)).toEqual({ id: "as-one", name: "As One · 合一" });
    expect(adapter.providerRetryPolicy()).toBeUndefined();
  });

  /**
   * 宿主 `LlmAdapter` 基类给 `imageRequestPricing` / `imageRequestTarget` 写了
   * 默认实现,但本 adapter 不继承它 —— 方法不存在时宿主调用处
   * (`this.adapters.get(provider)?.adapter.imageRequestPricing(provider, model)`)
   * 抛的是 TypeError,现象是**整条请求在计量阶段失败**,与上游无关。
   *
   * 这两条测试就是那个缺陷的钉死钉:删掉实现 → 立刻变红。
   */
  it("imageRequestPricing 显式返回 undefined(不声明视觉定价,而不是方法不存在)", () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    expect(typeof adapter.imageRequestPricing).toBe("function");
    // 宿主对「未声明」的判据就是 falsy:undefined 触发计量方回落中性估算。
    expect(adapter.imageRequestPricing("as-one", "auto")).toBeUndefined();
  });

  /**
   * 2026-12-25 11:41 用户定案「本地完全可以缩小」:看过 DeepSeek 图像理解文档
   * (更大图片保持长宽比缩小,缩小后总像素约相当于 1300×1300)后改判 —— 本地
   * 先缩到同一量级不损失模型实际能用的精度,只省带宽。取代同日早间「保留原始
   * 分辨率」的临时口径。
   */
  it("projectRequestImageDimensions:等比缩到总像素 ≤ 1300×1300 且长边 ≤ 4096(只缩不放)", () => {
    // 1920×1080 截图 → 1733×975(面积 1689675 ≤ 预算,长宽比保持)。
    const hd = projectRequestImageDimensions(1920, 1080);
    expect(hd).toEqual({ width: 1733, height: 975 });
    expect(hd.width * hd.height).toBeLessThanOrEqual(AS_ONE_IMAGE_PIXEL_BUDGET);
    expect(Math.abs(hd.width / hd.height - 16 / 9)).toBeLessThan(0.01);

    // 小图原样(绝不放大):800×600 与 100×100。
    expect(projectRequestImageDimensions(800, 600)).toEqual({ width: 800, height: 600 });
    expect(projectRequestImageDimensions(100, 100)).toEqual({ width: 100, height: 100 });

    // 恰好等于预算的 1300×1300 原样;多 1 像素就缩。
    expect(projectRequestImageDimensions(1300, 1300)).toEqual({ width: 1300, height: 1300 });
    const over = projectRequestImageDimensions(1301, 1300);
    expect(over.width * over.height).toBeLessThanOrEqual(AS_ONE_IMAGE_PIXEL_BUDGET);
    expect(over.width).toBeLessThanOrEqual(1301);

    // 竖屏同理:1080×1920 → 975×1733(与横屏对称)。
    expect(projectRequestImageDimensions(1080, 1920)).toEqual({ width: 975, height: 1733 });

    // 极端长图:长边先撞 4096 上限(8000×500 → 4096×256)。
    const banner = projectRequestImageDimensions(8000, 500);
    expect(banner).toEqual({ width: 4096, height: 256 });
    expect(Math.max(banner.width, banner.height)).toBeLessThanOrEqual(AS_ONE_IMAGE_MAX_DIMENSION);
    expect(banner.width * banner.height).toBeLessThanOrEqual(AS_ONE_IMAGE_PIXEL_BUDGET);

    // 1×1 与坏元数据:不崩溃、不越界(宽高非正/非有限原样交回)。
    expect(projectRequestImageDimensions(1, 1)).toEqual({ width: 1, height: 1 });
    expect(projectRequestImageDimensions(0, 100)).toEqual({ width: 0, height: 100 });
    expect(projectRequestImageDimensions(-5, 100)).toEqual({ width: -5, height: 100 });
    const nan = projectRequestImageDimensions(Number.NaN, 100);
    expect(Number.isNaN(nan.width)).toBe(true);
  });

  it("imageRequestTarget:宽高按上游视觉预算缩小,字节给 2MiB 软目标 + 32MiB 硬上限", () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    expect(typeof adapter.imageRequestTarget).toBe("function");

    // 小图:宽高原样,字节目标不再跟着原图(宿主按 85/75/60 质量阶梯挑档)。
    expect(adapter.imageRequestTarget("as-one", "auto", { width: 800, height: 600, bytes: 12345 })).toEqual({
      width: 800,
      height: 600,
      maxImageBytes: AS_ONE_IMAGE_MAX_BYTES,
      imageTargetBytes: AS_ONE_IMAGE_TARGET_BYTES,
      maxBytes: 12345,
    });

    // 1920×1080 PNG 3.1MB → 缩到 1733×975,分辨率不再原样透传。
    expect(
      adapter.imageRequestTarget("as-one", "auto", { width: 1920, height: 1080, bytes: 3_100_000 }),
    ).toEqual({
      width: 1733,
      height: 975,
      maxImageBytes: AS_ONE_IMAGE_MAX_BYTES,
      imageTargetBytes: AS_ONE_IMAGE_TARGET_BYTES,
      maxBytes: 3_100_000,
    });

    // 竖屏大图对称。
    expect(
      adapter.imageRequestTarget("as-one", "auto", { width: 1080, height: 1920, bytes: 3_100_000 }),
    ).toMatchObject({ width: 975, height: 1733 });

    // 软目标必须 ≤ 硬上限(宿主按这个不变量挑质量档)。
    expect(AS_ONE_IMAGE_TARGET_BYTES).toBeLessThanOrEqual(AS_ONE_IMAGE_MAX_BYTES);
  });

  it("imageRequestTarget 必须填 DSH 0.3.0-rc.2 的 maxImageBytes/imageTargetBytes(用户 2026-12-14 报「图片读不了」的回归钉)", () => {
    // 宿主 `attachments.readImageRequest(ref, target)` 内部读的是这两个字段；
    // 缺任一个都是 undefined ⇒ 宿主派生图片时抛错 ⇒ 图片块被换成占位文本
    // 「附件未能读取」(用户报的「图片读不了」)。
    // 宿主基类默认实现就是同时填这两个,这里钉死 as-one 也不能少。
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    const target = adapter.imageRequestTarget("as-one", "auto", { width: 800, height: 600, bytes: 12345 });
    expect(target.maxImageBytes).toBe(AS_ONE_IMAGE_MAX_BYTES);
    expect(target.imageTargetBytes).toBe(AS_ONE_IMAGE_TARGET_BYTES);
    expect(target.imageTargetBytes).toBeLessThanOrEqual(target.maxImageBytes);
    // 旧宿主字段仍保留(0.2.x / 0.3.0-rc.1 读它)。
    expect(target.maxBytes).toBe(12345);
  });

  it("宿主会主动调的 adapter 方法表一个都不能缺(基类默认实现不继承)", () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    // 逐字对应宿主 LlmAdapter 的公开方法表(见 llm-types.ts 的 DshLlmAdapter 注释)。
    for (const method of [
      "providerInfo",
      "providerRetryPolicy",
      "imageRequestPricing",
      "imageRequestTarget",
      "listModels",
      "resolveModel",
      "prepareCall",
      "stream",
    ] as const) {
      expect(typeof (adapter as unknown as Record<string, unknown>)[method], method).toBe("function");
    }
  });

  it("listModels:每条 provider 逐字、id 非空不重复(选择器分组的数据源)", async () => {
    const models = await new AsOneLlmAdapter(fakeRuntime([])).listModels();
    expect(models.map((m) => m.id)).toEqual(["auto", "stub/m1"]);
    for (const m of models) {
      expect(m.provider).toBe("as-one");
      expect(m.name.length).toBeGreaterThan(0);
      // 本 fixture 不给 reroutes(桥关)且条目没声明 supports_vision ⇒ 只声明 text
      // (2026-11-29 口径:桥关时按 supports_vision 声明,见 modelInfoOf 的两条用例)。
      expect(m.inputModalities).toEqual(["text"]);
    }
  });

  it("resolveModel 对未知模型抛 INVALID_REQUEST + 404(不是 UNKNOWN)", async () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    await expect(adapter.resolveModel("as-one", "nope")).rejects.toMatchObject({
      code: "INVALID_REQUEST",
      failure: { status: 404 },
    });
  });

  it("prepareCall 返回 {model, stream};stream 产出语法合法的块", async () => {
    const captured: Captured = {};
    const adapter = new AsOneLlmAdapter(
      fakeRuntime(
        [chunk({ content: "回答" }, "stop", { prompt_tokens: 7, completion_tokens: 2, total_tokens: 9 })],
        captured,
      ),
    );
    const prepared = await adapter.prepareCall("as-one", "auto");
    expect(prepared.model.id).toBe("auto");

    const out = await collectLegal(
      prepared.stream({
        provider: "as-one",
        model: "auto",
        messages: [{ role: "user", content: [text("hi")] }],
        system: "s",
        maxTokens: 100,
        sessionId: "sess-1",
      } as unknown as DshGenerateOptions),
    );
    expect((out[1] as Extract<DshStreamChunk, { type: "text-delta" }>).text).toBe("回答");
    expect(captured.req?.max_tokens).toBe(100);
    expect(captured.req?.prompt_cache_key).toBe("sess-1");
    expect(captured.req?.messages[0]).toEqual({ role: "system", content: "s" });
  });

  it("调用结束记一条明细(面板实时日志/统计页要能看到 DSH 的调用)", async () => {
    const captured: Captured = {};
    const adapter = new AsOneLlmAdapter(
      fakeRuntime(
        [
          chunk(
            { content: "ok" },
            "stop",
            {
              prompt_tokens: 5,
              completion_tokens: 3,
              total_tokens: 8,
              prompt_tokens_details: { cached_tokens: 2 },
            },
          ),
        ],
        captured,
      ),
    );
    for await (const _c of adapter.stream(emptyOptions)) {
      /* drain */
    }
    // 上游 prompt 5(含 cached 2)→ 宿主 inputTokens 3 → 记账时**加回来**仍是 5:
    // 网关自己的统计是 OpenAI 口径,不能跟着宿主变成「未缓存量」。
    expect(captured.done).toMatchObject({
      model: "auto",
      stream: true,
      ok: true,
      status: 200,
      error: null,
      usage: { prompt_tokens: 5, cached_tokens: 2, completion_tokens: 3 },
      // 双请求归因:DSH 进程内路径也要留下来源,不能全落 null。
      origin: "direct",
      purpose: null,
      agent: null,
      purpose_source: null,
    });
    expect(captured.done?.latency_ms).toBeGreaterThanOrEqual(0);
  });

  it("purpose=compaction 记入完成行（双请求归因：压缩与主回合可在日志里区分）", async () => {
    const captured: Captured = {};
    const answer: ChatCompletionChunk = {
      id: "c1",
      object: "chat.completion.chunk",
      created: 0,
      model: "auto",
      choices: [{ index: 0, delta: { content: "ok" }, finish_reason: "stop" }],
    };
    const adapter = new AsOneLlmAdapter(fakeRuntime([answer], captured), { localPortForward: false });
    for await (const _c of adapter.stream({ ...emptyOptions, purpose: "compaction" })) {
      /* drain */
    }
    expect(captured.done).toMatchObject({
      origin: "direct",
      purpose: "compaction",
      agent: null,
      purpose_source: "header",
    });
  });

  it("失败路径也记账,且 error_kind 由宿主码反推", async () => {
    const captured: Captured = {};
    const rt = {
      listModels: async () => [entry({ id: "auto" })],
      resolveModelEntry: (id: string) => (id === "auto" ? entry({ id: "auto" }) : undefined),
      resolveUpstream: () =>
        ({
          stream() {
            return (async function* (): AsyncGenerator<ChatCompletionChunk> {
              throw new UpstreamError("rate_limit", "慢点", { statusCode: 429, retryAfter: 1 });
            })();
          },
          complete: async () => {
            throw new Error("no");
          },
        }) as unknown as Upstream,
      // 单测走进程内：本机 4000 可能在跑，别让它把这例的假上游顶掉。
      getSetting: (key: string) => (key === "gateway.mode" ? "external" : null),
      onRequestDone: (info: RequestDoneInfo) => {
        captured.done = info;
      },
    } as unknown as AsOneRuntime;
    const adapter = new AsOneLlmAdapter(rt);
    await expect(
      (async () => {
        for await (const _c of adapter.stream(emptyOptions)) {
          /* drain */
        }
      })(),
    ).rejects.toMatchObject({ code: "RATE_LIMIT" });
    expect(captured.done).toMatchObject({ ok: false, status: 429, error_kind: "rate_limit" });
  });

  it("resolveUpstream 前置失败也只记一次完成行", async () => {
    const captured: RequestDoneInfo[] = [];
    const rt = {
      listModels: async () => [entry({ id: "auto" })],
      resolveModelEntry: (id: string) => (id === "auto" ? entry({ id: "auto" }) : undefined),
      resolveUpstream: () => { throw new Error("resolver failed"); },
      getSetting: (key: string) => (key === "gateway.mode" ? "external" : null),
      onRequestDone: (info: RequestDoneInfo) => captured.push(info),
    } as unknown as AsOneRuntime;
    const adapter = new AsOneLlmAdapter(rt);
    await expect((async () => { for await (const _c of adapter.stream(emptyOptions)) { /* drain */ } })())
      .rejects.toThrow("resolver failed");
    expect(captured).toHaveLength(1);
    expect(captured[0]).toMatchObject({ ok: false, model: "auto", status: 500 });
  });

  it("选路全忙(网关 allBusyError)→ CAPACITY:宿主不会再自动重试,明细仍记 503", async () => {
    const captured: Captured = {};
    const rt = {
      listModels: async () => [entry({ id: "auto" })],
      resolveModelEntry: (id: string) => (id === "auto" ? entry({ id: "auto" }) : undefined),
      resolveUpstream: () =>
        ({
          stream() {
            return (async function* (): AsyncGenerator<ChatCompletionChunk> {
              // 与真实链路同形:gateway-upstream 的 planErrorOf 对 all_busy 抛的就是它。
              throw allBusyError();
            })();
          },
          complete: async () => {
            throw new Error("no");
          },
        }) as unknown as Upstream,
      // 单测走进程内：本机 4000 可能在跑，别让它把这例的假上游顶掉。
      getSetting: (key: string) => (key === "gateway.mode" ? "external" : null),
      onRequestDone: (info: RequestDoneInfo) => {
        captured.done = info;
      },
    } as unknown as AsOneRuntime;
    const adapter = new AsOneLlmAdapter(rt);
    await expect(
      (async () => {
        for await (const _c of adapter.stream(emptyOptions)) {
          /* drain */
        }
      })(),
    ).rejects.toMatchObject({ code: CAPACITY_CODE, failure: { status: 503 } });
    // 明细照记:面板「实时日志」里仍是一条 503 的本地上游失败。
    expect(captured.done).toMatchObject({ ok: false, status: 503 });
    expect(captured.done?.error).toContain("并发已满");
  });

  it("未知模型:stream 抛 INVALID_REQUEST/404,不静默产空流", async () => {
    const adapter = new AsOneLlmAdapter(fakeRuntime([]));
    await expect(
      (async () => {
        for await (const _c of adapter.stream({ ...emptyOptions, model: "ghost" })) {
          /* drain */
        }
      })(),
    ).rejects.toMatchObject({ code: "INVALID_REQUEST", failure: { status: 404 } });
  });

  it("onRequestDone 抛错不能影响已经发出的响应", async () => {
    const rt = fakeRuntime([chunk({ content: "x" }, "stop")]);
    rt.onRequestDone = vi.fn(() => {
      throw new Error("统计挂了");
    });
    const adapter = new AsOneLlmAdapter(rt);
    const out = await collectLegal(adapter.stream(emptyOptions));
    expect(out.at(-1)?.type).toBe("finish");
  });
});

// ---------------------------------------------------------------------------
// compact:分块 / 并行 / 片段整理归并 / 失败降级
// ---------------------------------------------------------------------------

interface CompactCall {
  index: number;
  prompt: string;
  maxTokens: number | undefined;
  session: unknown;
}

/**
 * 造一个只认 `complete` 的运行时:每块回固定长度的摘要,并记下调用顺序。
 * `listModels` 里给窗口 —— 分块预算是按它算的(这是本次改动的核心)。
 */
function compactRuntime(opts: {
  windowTokens?: number;
  calls: CompactCall[];
  fail?: (index: number, attempt: number) => boolean;
  failKind?: "rate_limit" | "connection" | "bad_request";
  digest?: (index: number, prompt: string) => string;
}): AsOneRuntime {
  let counter = 0;
  const upstream: Upstream = {
    stream() {
      throw new Error("compact 不走 stream");
    },
    async complete(req: UpstreamRequest) {
      const index = counter;
      counter += 1;
      const prompt = String(req.messages?.[0]?.content ?? "");
      opts.calls.push({
        index,
        prompt,
        maxTokens: req.max_tokens,
        session: req.extra?.session_id,
      });
      const attempt = opts.calls.filter((c) => c.index === index).length;
      if (opts.fail?.(index, attempt) === true) {
        throw new UpstreamError(opts.failKind ?? "connection", "模拟失败");
      }
      return {
        choices: [{ message: { content: opts.digest?.(index, prompt) ?? `摘要${index}` } }],
      } as never;
    },
  };
  return {
    listModels: async () => [
      entry({ id: "free", litenexus_kind: "logical", owned_by: "router" }),
      entry({ id: "big", max_input_tokens: opts.windowTokens ?? 40_000 }),
    ],
    resolveModelEntry: (id: string) =>
      id === "free"
        ? entry({ id: "free", litenexus_kind: "logical", owned_by: "router" })
        : id === "big"
          ? entry({ id: "big", max_input_tokens: opts.windowTokens ?? 40_000 })
          : undefined,
    resolveUpstream: () => upstream,
    // 同上：compact 单测固定走进程内，不受本机 4000 是否启动影响。
    getSetting: (key: string) => (key === "gateway.mode" ? "external" : null),
    onRequestDone: () => undefined,
  } as unknown as AsOneRuntime;
}

/** 造一条大到必须分块的 user 消息(纯 ASCII,1 token ≈ 3.4 字符)。 */
function bigMessage(chars: number, role: ChatMessage["role"] = "user"): DshMessage {
  return { role, content: [{ type: "text", text: "x".repeat(chars) }] } as unknown as DshMessage;
}

async function drain(adapter: AsOneLlmAdapter, options: DshGenerateOptions): Promise<DshStreamChunk[]> {
  const out: DshStreamChunk[] = [];
  for await (const chunk of adapter.stream(options)) out.push(chunk);
  return out;
}

describe("compactStream", () => {
  it("出块 prompt 也带语言/否定约束要求(出块时丢了,归并再要求也补不回来)", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(3_000)],
    } as DshGenerateOptions);
    const chunk = calls.find((c) => c.prompt.includes("把下列会话片段压缩成简洁要点"));
    expect(chunk).toBeDefined();
    expect(chunk!.prompt).toContain("输出语言与会话主体保持一致");
    expect(chunk!.prompt).toContain("禁止/暂缓");
  });

  it("块预算按目标模型窗口算:40k 窗口 → 20k/块,不再写死 19.2k 的 179 块", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    // 约 35k token 的区域 → 16k/块的硬预算下必须切成多块
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(120_000)],
    } as DshGenerateOptions);
    expect(calls.length).toBeGreaterThanOrEqual(3);
  });

  it("每块一条独立亲和键(同一条键会把并发排队挤成串行)", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(120_000)],
    } as DshGenerateOptions);
    const sessions = calls.map((c) => String(c.session));
    expect(new Set(sessions).size).toBe(sessions.length);
    expect(sessions.every((s) => s.startsWith("s-1:compaction#"))).toBe(true);
  });

  it("压出多个片段必由模型整理归并一次,不再原样拼接(2026-11-15 定案)", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    const chunks = await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(120_000)],
    } as DshGenerateOptions);
    const merge = calls.filter((c) => c.prompt.includes("整理归并成一份"));
    expect(merge).toHaveLength(1);
    expect(String(merge[0]!.session)).toBe("s-1:compaction#merge");
    expect(merge[0]!.prompt).toContain("分块 1/");
    // 归并成功 → 交出去的是一份整理后的摘要,不再是「## 片段 1/N」拼接
    const text = String((chunks.find((c) => c.type === "text-delta") as { text?: string }).text);
    expect(text).not.toContain("片段 1/");
    expect(text).toContain("摘要");
  });

  it("单块区域:一次调用就够,不归并", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(3_000)],
    } as DshGenerateOptions);
    expect(calls).toHaveLength(1);
  });

  it("大区域归并仍只做一次,输出预算按摘要总预算现算", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(400_000)],
    } as DshGenerateOptions);
    const merge = calls.filter((c) => c.prompt.includes("整理归并成一份"));
    expect(merge).toHaveLength(1);
    expect(String(merge[0]!.session)).toBe("s-1:compaction#merge");
    expect(merge[0]!.maxTokens).toBeGreaterThan(0);
    expect(merge[0]!.maxTokens).toBeLessThanOrEqual(4_096);
  });

  it("单块 digest 退化(重复循环)时也补一次整理归并", async () => {
    const line =
      "// 这里的判断逻辑是:display_name 有值 → 只显示模型名;display_name 空 → 显示供应商 + 模型名";
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({
        windowTokens: 40_000,
        calls,
        digest: () => Array(60).fill(line).join("\n"),
      }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(3_000)],
    } as DshGenerateOptions);
    expect(calls.filter((c) => c.prompt.includes("整理归并成一份"))).toHaveLength(1);
  });

  it("归并结果反而明显变长 → 降级到清理后的拼接版", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({
        windowTokens: 40_000,
        calls,
        digest: (index, prompt) =>
          prompt.includes("整理归并成一份") ? "X".repeat(5_000) : `摘要${index}`,
      }),
      { reroutes: () => ({ compact: "big" }) },
    );
    const chunks = await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(120_000)],
    } as DshGenerateOptions);
    const text = String((chunks.find((c) => c.type === "text-delta") as { text?: string }).text);
    expect(text).toContain("片段 1/");
    expect(text).not.toContain("XXXX");
  });

  it("某块第一次失败会重试,不把整次压缩打死", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({
        windowTokens: 40_000,
        calls,
        fail: (index, attempt) => index === 0 && attempt === 1,
      }),
      { reroutes: () => ({ compact: "big" }) },
    );
    const chunks = await drain(adapter, {
      ...emptyOptions,
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(120_000)],
    } as DshGenerateOptions);
    const text = String((chunks.find((c) => c.type === "text-delta") as { text?: string }).text);
    expect(text).toContain("摘要");
  });

  it("没有块成功才报错(否则交出一份能用的摘要)", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(
      compactRuntime({ windowTokens: 40_000, calls, fail: () => true }),
      { reroutes: () => ({ compact: "big" }) },
    );
    await expect(
      drain(adapter, {
        ...emptyOptions,
        purpose: "compaction",
        sessionId: "s-1",
        messages: [bigMessage(3_000)],
      } as DshGenerateOptions),
    ).rejects.toThrow(/摘要为空/);
  });

  it("安全网:没配 route.compact 但请求装不下窗口时也走分块(不再直发 3.4M token)", async () => {
    const calls: CompactCall[] = [];
    const adapter = new AsOneLlmAdapter(compactRuntime({ windowTokens: 40_000, calls }));
    await drain(adapter, {
      ...emptyOptions,
      model: "big",
      purpose: "compaction",
      sessionId: "s-1",
      messages: [bigMessage(400_000)],
    } as DshGenerateOptions);
    expect(calls.length).toBeGreaterThan(1);
  });

  it("安全网不越界:装得下就原样放行宿主的原生摘要请求", async () => {
    const calls: CompactCall[] = [];
    const captured: Captured = {};
    const runtime = compactRuntime({ windowTokens: 40_000, calls });
    const adapter = new AsOneLlmAdapter(runtime);
    // 走 stream 分支 → 用 fakeRuntime 的 stream 记录请求
    const upstream: Upstream = {
      stream(req) {
        captured.req = req;
        return of(...[]);
      },
      complete: async () => {
        throw new Error("不该走 complete");
      },
    };
    (runtime as unknown as { resolveUpstream: () => Upstream }).resolveUpstream = () => upstream;
    await expect(
      drain(adapter, {
        ...emptyOptions,
        model: "big",
        purpose: "compaction",
        sessionId: "s-1",
        messages: [bigMessage(3_000)],
      } as DshGenerateOptions),
    ).rejects.toThrow();
    expect(calls).toHaveLength(0);
    expect(captured.req?.messages).toHaveLength(1);
  });
});

describe("DSH 请求默认走本地 4000 网关（2026-12-17 用户定案；2026-12-25 改三值 gateway.mode）", () => {
  /** 端口用例显式打开转发：fixture 默认关闭以免本机真的有 4000 时干扰其它测试。
   *  2026-12-25：三值模式取代旧复选框 —— 转发只在 gateway.mode=all 时开。 */
  function withPortForward(rt: AsOneRuntime, key?: string): AsOneRuntime {
    return Object.assign({}, rt, {
      getSetting: (k: string) => (k === "gateway.mode" ? "all" : k === "gateway.dsh_via_port" ? "1" : null),
      ...(key === undefined ? {} : { keyProvider: { getKey: () => key } }),
    }) as AsOneRuntime;
  }

  it("gateway.mode=all：把请求 POST 到 http://127.0.0.1:4000/v1/chat/completions，并带 runtime.keyProvider 的 Bearer key", async () => {
    const { resetLocalPortFallbackWarning } = await import("../src/port-upstream.js");
    resetLocalPortFallbackWarning();
    const calls: Array<{ url: string; body: unknown; headers?: HeadersInit }> = [];
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async (input: RequestInfo | URL, init?: RequestInit) => {
      calls.push({ url: String(input), body: JSON.parse(String(init?.body ?? "{}")), headers: init?.headers });
      const sse = [
        `data: ${JSON.stringify({ id: "c1", choices: [{ index: 0, delta: { content: "远端回答" }, finish_reason: "stop" }] })}`,
        "",
        `data: ${JSON.stringify({ id: "c1", choices: [], usage: { prompt_tokens: 3, completion_tokens: 2 } })}`,
        "",
        "data: [DONE]",
        "",
      ].join("\n");
      return new Response(sse, { status: 200, headers: { "content-type": "text/event-stream" } });
    }) as typeof fetch;
    try {
      const adapter = new AsOneLlmAdapter(withPortForward(fakeRuntime([], {}), "gateway-key"), { localPortForward: true });
      const chunks = await drain(adapter, { ...emptyOptions, messages: [] } as DshGenerateOptions);
      expect(calls[0]?.url).toBe("http://127.0.0.1:4000/v1/chat/completions");
      expect((calls[0]?.headers as Record<string, string>)?.Authorization).toBe("Bearer gateway-key");
      expect(chunks.some((c) => c.type === "text-delta" && c.text === "远端回答")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("4000 没起来/连接失败 → 回落进程内直连（不把请求弄挂）", async () => {
    const { resetLocalPortFallbackWarning } = await import("../src/port-upstream.js");
    resetLocalPortFallbackWarning();
    const originalFetch = globalThis.fetch;
    globalThis.fetch = (async () => {
      throw new TypeError("fetch failed");
    }) as typeof fetch;
    try {
      const adapter = new AsOneLlmAdapter(
        withPortForward(fakeRuntime([chunk({ content: "直连回答" }, "stop")], {})),
        { localPortForward: true },
      );
      const chunks = await drain(adapter, { ...emptyOptions, messages: [] } as DshGenerateOptions);
      expect(chunks.some((c) => c.type === "text-delta" && c.text === "直连回答")).toBe(true);
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("本地网关 401 不回落直连（避免同一条请求打两遍），原样报错", async () => {
    const { resetLocalPortFallbackWarning } = await import("../src/port-upstream.js");
    resetLocalPortFallbackWarning();
    const originalFetch = globalThis.fetch;
    let fetchCount = 0;
    globalThis.fetch = (async () => {
      fetchCount += 1;
      return new Response(JSON.stringify({ detail: "缺少凭据的网关 key" }), {
        status: 401, headers: { "content-type": "application/json" },
      });
    }) as typeof fetch;
    try {
      const captured: Captured = {};
      const adapter = new AsOneLlmAdapter(
        withPortForward(fakeRuntime([chunk({ content: "不该走直连" }, "stop")], captured)),
        { localPortForward: true },
      );
      await expect(drain(adapter, { ...emptyOptions, messages: [] } as DshGenerateOptions)).rejects.toThrow();
      expect(fetchCount).toBe(1);
      expect(captured.req).toBeUndefined();
    } finally {
      globalThis.fetch = originalFetch;
    }
  });

  it("gateway.mode=external / off：localPortForward=true 也不走本地 4000，直接进程内直连", async () => {
    for (const mode of ["external", "off"] as const) {
      const originalFetch = globalThis.fetch;
      const fetchSpy = vi.fn(async () => {
        throw new Error("external/off 不该发本地端口请求");
      });
      globalThis.fetch = fetchSpy as unknown as typeof fetch;
      try {
        const rt = Object.assign({}, fakeRuntime([chunk({ content: "直连回答" }, "stop")], {}), {
          getSetting: (k: string) => (k === "gateway.mode" ? mode : null),
        }) as AsOneRuntime;
        const adapter = new AsOneLlmAdapter(rt, { localPortForward: true });
        const chunks = await drain(adapter, { ...emptyOptions, messages: [] } as DshGenerateOptions);
        expect(chunks.some((c) => c.type === "text-delta" && c.text === "直连回答")).toBe(true);
        expect(fetchSpy).not.toHaveBeenCalled();
      } finally {
        globalThis.fetch = originalFetch;
      }
    }
  });
});

// ---------------------------------------------------------------------------
// 2026-12-25 用户定案:接 DSH 已有的 offload 契约 + 413 换档/触发压缩
// ---------------------------------------------------------------------------

describe("DSH 图片 offload 契约 + 413 压缩(2026-12-25)", () => {
  it("AsOneLlmError 的 failure.offloadImages 只收正安全整数", () => {
    const e = new AsOneLlmError("超出预算", "IMAGE_OFFLOAD_REQUIRED", { offloadImages: 3 });
    expect(e.name).toBe("LlmError");
    expect(e.code).toBe("IMAGE_OFFLOAD_REQUIRED");
    expect(e.failure).toEqual({ message: "超出预算", code: "IMAGE_OFFLOAD_REQUIRED", offloadImages: 3 });

    for (const bad of [0, -1, 1.5, Number.NaN, Number.POSITIVE_INFINITY, Number.MAX_SAFE_INTEGER + 1]) {
      const invalid = new AsOneLlmError("m", "IMAGE_OFFLOAD_REQUIRED", { offloadImages: bad });
      expect(invalid.failure).toEqual({ message: "m", code: "IMAGE_OFFLOAD_REQUIRED" });
    }
    expect(new AsOneLlmError("m", "SERVER").failure).toEqual({ message: "m", code: "SERVER" });
  });

  it("offloaded:true 的图片块 → 确定性文字占位,不读附件且先于 url 判断", async () => {
    const service = {
      readImageRequest: vi.fn(async () => ({ data: new Uint8Array([1]), mediaType: "image/png", bytes: 1, width: 1, height: 1 })),
    };
    const offloaded = {
      type: "image",
      offloaded: true,
      attachment: {
        attachmentId: "sha256:deadbeef",
        mediaType: "image/png",
        bytes: 3_100_000,
        width: 1920,
        height: 1080,
      },
      // 即使块上同时留了 url/data_url,也必须占位化(先判 offloaded 再判 url)。
      url: "data:image/png;base64,AAAA",
    };
    const messages: DshMessage[] = [{ role: "user", content: [text("看"), offloaded as never] }];
    const out = await resolveImagesInMessages(messages, service as never, () => ({
      width: 1, height: 1, maxImageBytes: 1, imageTargetBytes: 1, maxBytes: 1,
    }));
    expect(service.readImageRequest).not.toHaveBeenCalled();
    expect(out[0]?.content).toHaveLength(2); // 块数不变
    const placeholder = out[0]?.content[1] as { type: string; text: string };
    expect(placeholder.type).toBe("text");
    expect(placeholder.text).toContain("sha256:deadbeef");
    expect(placeholder.text).toContain("image/png");
    expect(placeholder.text).toContain("1920");
    expect(placeholder.text).toContain("1080");
    expect(placeholder.text).toContain("3100000");
    // 同一图恒同文案(不含轮次/时间戳)。
    const again = await resolveImagesInMessages(messages, service as never, () => ({
      width: 1, height: 1, maxImageBytes: 1, imageTargetBytes: 1, maxBytes: 1,
    }));
    expect((again[0]?.content[1] as { text: string }).text).toBe(placeholder.text);
  });

  it("requestImageOffloadFailure:按 data URL 长度、最旧优先、只数非 assistant 且未 offloaded 的图", () => {
    const big = (n: number) => `data:image/png;base64,${"A".repeat(n)}`;
    // 每张 data URL 恰好 2 MiB,3 张 = 6 MiB 不超过预算 → 不触发。
    const per = 2 * 1024 * 1024 - "data:image/png;base64,".length;
    const img = (url: string) => ({ type: "image", url });
    const msgs = (images: unknown[]): DshMessage[] => [{ role: "user", content: images as never }];
    expect(requestImageOffloadFailure(msgs([big(per), big(per), big(per)]))).toBeUndefined();

    // 4 张 2 MiB = 8 MiB > 6 MiB → 省略最旧 1 张(剩 6 MiB)。
    const four = [big(per), big(per), big(per), big(per)].map(img);
    expect(requestImageOffloadFailure(msgs(four))).toEqual({
      offloadImages: 1,
      totalBytes: four.reduce((a, b) => a + (b.url as string).length, 0),
      budgetBytes: AS_ONE_REQUEST_IMAGE_BUDGET_BYTES,
    });

    // offloaded:true 块与 assistant 消息里的图都不计入可省略张数。
    const mixed: DshMessage[] = [
      { role: "assistant", content: [img(big(per)) as never] },
      { role: "user", content: [{ type: "image", offloaded: true, attachment: { attachmentId: "x" } } as never, img(big(per)) as never, img(big(per)) as never] },
    ];
    expect(requestImageOffloadFailure(mixed)).toBeUndefined();

    // 最新图永不省略:预算极小时只省略到剩最新 1 张(即便最新仍超预算),N ≤ count-1。
    const tinyBudget = 10;
    const r = requestImageOffloadFailure(msgs([img(big(per)), img(big(100))]), tinyBudget);
    expect(r?.offloadImages).toBe(1);
    // 单图超预算 → undefined(全渠道豁免,不抛 IMAGE_OFFLOAD_REQUIRED)。
    expect(requestImageOffloadFailure(msgs([img(big(per))]), tinyBudget)).toBeUndefined();
    // 非 data URL(http)计 0。
    expect(requestImageOffloadFailure(msgs([{ type: "image", url: "https://example.com/a.png" }]), 10)).toBeUndefined();
  });

  it("stream():单张超预算大图原样发上游(全渠道豁免);多图超预算只省略旧图、保留最新图", async () => {
    const captured: Captured = {};
    const adapter = new AsOneLlmAdapter(
      fakeRuntime([chunk({ content: "ok" }, "stop")], captured),
      { resolveAttachments: () => undefined },
    );
    const per = 3 * 1024 * 1024 - "data:image/png;base64,".length; // 每张 3 MiB
    const huge = 7 * 1024 * 1024 - "data:image/png;base64,".length; // 单张 7 MiB > 6 MiB
    const image = (id: string, offloaded = false) => ({
      type: "image",
      ...(offloaded ? { offloaded: true } : {}),
      url: `data:image/png;base64,${"A".repeat(per)}`,
      attachment: { attachmentId: id, mediaType: "image/png", bytes: per, width: 1920, height: 1080 },
    });
    const singleHuge = {
      type: "image",
      url: `data:image/png;base64,${"A".repeat(huge)}`,
      attachment: { attachmentId: "hd", mediaType: "image/png", bytes: huge, width: 3840, height: 2160 },
    };
    const options = (images: unknown[]): DshGenerateOptions =>
      ({ ...emptyOptions, messages: [{ role: "user", content: [text("hi"), ...images] as never }] }) as DshGenerateOptions;

    // 唯一一张 7 MiB 大图:不抛 IMAGE_OFFLOAD_REQUIRED,原 URL 原样发上游。
    const singleChunks = await drain(adapter, options([singleHuge]));
    expect(singleChunks.some((c) => c.type === "text-delta" && c.text === "ok")).toBe(true);
    expect(captured.req).toBeDefined();
    const singleContent = captured.req!.messages[0]?.content as unknown as Array<{ type: string; image_url?: { url: string } }>;
    expect(singleContent.find((p) => p.type === "image_url")?.image_url?.url).toBe(singleHuge.url);
    captured.req = undefined;

    // 3 张 3 MiB = 9 MiB > 6 MiB → 省略最旧 1 张(剩 6 MiB)。
    await expect(drain(adapter, options([image("a"), image("b"), image("c")]))).rejects.toMatchObject({
      code: "IMAGE_OFFLOAD_REQUIRED",
      failure: { code: "IMAGE_OFFLOAD_REQUIRED", offloadImages: 1 },
    });
    // 发上游前就抛,上游没被调用。
    expect(captured.req).toBeUndefined();

    // 下一轮:最旧一张标 offloaded:true → 占位化、预算回落、请求正常发出。
    const chunks = await drain(adapter, options([image("a", true), image("b"), image("c")]));
    expect(chunks.some((c) => c.type === "text-delta" && c.text === "ok")).toBe(true);
    expect(captured.req).toBeDefined();
    const userContent = captured.req!.messages[0]?.content as unknown as Array<{ type: string; text?: string }>;
    expect(userContent.some((p) => p.type === "text" && p.text?.includes("sha256:a"))).toBe(false);
    expect(userContent.some((p) => p.type === "text" && p.text?.includes("attachmentId=a"))).toBe(true);
  });

  it("toLlmError:HTTP 413 → CONTEXT_WINDOW_EXCEEDED(触发一次 DSH 压缩),保留原文与 requestId", () => {
    const body = '{"detail":"请求体过大"}';
    const err = new UpstreamError("upstream", "请求体过大", {
      statusCode: 413,
      raw: { text: body, status: 413 },
    });
    const out = toLlmError(err, "f");
    expect(out.code).toBe("CONTEXT_WINDOW_EXCEEDED");
    expect(out.failure.code).toBe("CONTEXT_WINDOW_EXCEEDED");
    expect(out.failure.status).toBe(413);
    expect(out.message).toBe(body);
    // 本地 GatewayHttpError(413) 同样映射。
    const local = new GatewayHttpError(413, { detail: "请求体过大" });
    const localOut = toLlmError(local, "f");
    expect(localOut.code).toBe("CONTEXT_WINDOW_EXCEEDED");
    expect(localOut.failure.status).toBe(413);
    expect(localOut.message).toBe("请求体过大");
    // 对照:200/500 不受影响。
    expect(toLlmError(new UpstreamError("upstream", "x", { statusCode: 500 }), "f").code).toBe("SERVER");
    expect(toLlmError(new UpstreamError("upstream", "x", { statusCode: 200 }), "f").code).toBe("SERVER");
  });
});
