/**
 * OpenAI Responses 线族编解码器（通用层）—— `chat ⇄ responses` 的统一转换器。
 *
 * ## 为什么单独一层
 *
 * AStudio 的上游说的是 Responses 方言（`/v1/responses`），请求形状与 OpenAI chat
 * 不同（`instructions` + `input[]` + 扁平 `tools[]`），SSE 事件名也完全是另一套。
 * 与 `wire/anthropic.ts` 同款拆法：本文件只做纯逻辑转换，连接器只管「端点 + 认证
 * + 错误归类」。core 层不依赖宿主，也不发网络。
 *
 * ## 两条已实测的事实（2026-12-12，直接采信）
 *
 * 1. SSE `data:` 行的 JSON **自带 `type` 字段**，所以现有只认 `data:` 的
 *    `sseDataPayload` 路径可用；`parseResponsesSseEvent` 里的 `event:` 行配对只在
 *    上游变种缺 `type` 时兜底，不是必经路径。
 * 2. `output_text` 顶层字段可能是空串，非流式解析**必须**遍历 `output[]`。
 *
 * ⚠️ **恒流式**：`stream` 恒 true，网关的非流式请求也走 SSE 聚合，否则要再维护
 * 一条 JSON 解析分支，两条路径的 usage 口径迟早分叉（与 anthropic 层同款理由）。
 */

import {
  UpstreamError,
  type ChatCompletion,
  type ChatCompletionChunk,
  type ChatToolCall,
  type ChatUsage,
} from "../gateway/types.js";

type Obj = Record<string, unknown>;

function isObj(value: unknown): value is Obj {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function intOf(value: unknown): number {
  return typeof value === "number" && Number.isFinite(value) ? Math.max(0, Math.trunc(value)) : 0;
}

/** 消息 content 的文本片段（OpenAI `content` 既可能是串，也可能是分片数组）。 */
function textOf(content: unknown): string {
  if (typeof content === "string") return content;
  if (!Array.isArray(content)) return "";
  const parts: string[] = [];
  for (const part of content) {
    if (!isObj(part)) continue;
    // 非 text 分片（image_url 等）不混进文本，由调用方按类型另作处理。
    if (part["type"] === "text" && typeof part["text"] === "string") parts.push(part["text"]);
  }
  return parts.join("\n");
}

// ---------------------------------------------------------------------------
// 方言参数
// ---------------------------------------------------------------------------

/** Responses 方言开关。未写的字段取 {@link DEFAULT_RESPONSES_QUIRKS}。 */
export interface ResponsesQuirks {
  /**
   * system 提示落在哪：
   * - `instructions`（默认，官方字段；实测带它 200）
   * - `input`（不传 instructions，system 进 `input[]`；实测也 200）
   * - `both`（两边都发）
   *
   * 目录里每模型带 ~18k 的 `base_instructions`，是否会覆盖官方内置提示词尚未
   * 实测，所以做成开关而不是写死（见设计文档 §11 R-1）。
   */
  systemField?: "instructions" | "input" | "both";
  /** 是否透传 tools（网关是否放行未知，见 §11 R-2）。 */
  sendTools?: boolean;
  /** `input_image.image_url` 的形状：字符串（官方）或 `{url}`。 */
  imageShape?: "string" | "object";
  /** 思考强度落点：`reasoning:{effort}` 或不发（见 §11 R-6）。 */
  effortShape?: "reasoning_effort" | "none";
}

/** 方言默认值（= AStudio 当前实测形态）。 */
export const DEFAULT_RESPONSES_QUIRKS: Required<ResponsesQuirks> = {
  systemField: "instructions",
  sendTools: true,
  imageShape: "string",
  effortShape: "reasoning_effort",
};

/** 凭据里的 `quirks` → 只收认识的值，未知键绝不进请求体。 */
export function responsesQuirksFrom(raw: unknown): ResponsesQuirks {
  if (!isObj(raw)) return {};
  const out: ResponsesQuirks = {};
  const systemField = raw["systemField"];
  if (systemField === "instructions" || systemField === "input" || systemField === "both") {
    out.systemField = systemField;
  }
  if (typeof raw["sendTools"] === "boolean") out.sendTools = raw["sendTools"];
  const imageShape = raw["imageShape"];
  if (imageShape === "string" || imageShape === "object") out.imageShape = imageShape;
  const effortShape = raw["effortShape"];
  if (effortShape === "reasoning_effort" || effortShape === "none") out.effortShape = effortShape;
  return out;
}

// ---------------------------------------------------------------------------
// OpenAI chat 请求 → Responses 请求
// ---------------------------------------------------------------------------

/** chat 的 image_url 分片 → Responses 的 input_image 分片。 */
function imagePartOf(part: Obj, quirks: Required<ResponsesQuirks>): Obj | null {
  const raw = part["image_url"];
  const url = isObj(raw) ? raw["url"] : raw;
  if (typeof url !== "string" || url === "") return null;
  // 官方协议是字符串；`object` 只是上游变种兜底，默认不发。
  return { type: "input_image", image_url: quirks.imageShape === "object" ? { url } : url };
}

/** tools[] 扁平化：Responses 不是 chat 的 `{function:{…}}` 嵌套形状。 */
function toolsOf(tools: unknown): Array<Obj> {
  if (!Array.isArray(tools)) return [];
  const out: Array<Obj> = [];
  for (const tool of tools) {
    if (!isObj(tool)) continue;
    const fn = tool["type"] === "function" && isObj(tool["function"]) ? tool["function"] : tool;
    const name = fn["name"];
    if (typeof name !== "string" || name === "") continue;
    const schema = fn["parameters"];
    out.push({
      type: "function",
      name,
      description: typeof fn["description"] === "string" ? fn["description"] : "",
      parameters: isObj(schema) ? schema : { type: "object", properties: {} },
    });
  }
  return out;
}

/**
 * OpenAI chat 请求体 → Responses 请求体（通用转换器，对齐 `toAnthropicRequest` 签名）。
 *
 * @param body   网关组好的 chat 请求体（已剥掉内部键）
 * @param model  上游模型串（不是本地 id）
 * @param effort 已翻成上游取值的思考强度
 * @param quirks 方言开关
 *
 * ⚠️ 未知字段一律**白名单构造、未知丢弃**：上游网关对不认识的 body 键会直接拒
 * 400。`stop` 在 Responses 协议里没有对应参数，按 m09081 定案「不能处理就丢弃，
 * 不要拒绝请求」处理；`prompt_cache_key` / `extra.session_id` 本来就由调用方白名单
 * 挡掉，这里也不接。
 */
export function toResponsesRequest(
  body: Record<string, unknown>,
  model: string,
  effort?: string,
  quirks: ResponsesQuirks = DEFAULT_RESPONSES_QUIRKS,
): Record<string, unknown> {
  const q: Required<ResponsesQuirks> = { ...DEFAULT_RESPONSES_QUIRKS, ...quirks };
  const input: Array<Obj> = [];
  const systemParts: string[] = [];

  if (Array.isArray(body["messages"])) {
    for (const raw of body["messages"]) {
      if (!isObj(raw)) continue;
      const role = raw["role"];
      if (role === "system" || role === "developer") {
        const text = textOf(raw["content"]);
        if (text !== "") systemParts.push(text);
        continue;
      }
      if (role === "tool") {
        input.push({
          type: "function_call_output",
          call_id: typeof raw["tool_call_id"] === "string" ? raw["tool_call_id"] : "",
          output: textOf(raw["content"]),
        });
        continue;
      }
      if (role === "assistant") {
        const text = textOf(raw["content"]);
        if (text !== "") input.push({ role: "assistant", content: [{ type: "output_text", text }] });
        // reasoning_content 不回放：Responses 的 reasoning item 要 encrypted_content，
        // 我们手里没有；与 anthropic 层「没有签名就不硬发」同款决策。
        if (Array.isArray(raw["tool_calls"])) {
          for (const call of raw["tool_calls"]) {
            if (!isObj(call)) continue;
            const fn = isObj(call["function"]) ? call["function"] : {};
            input.push({
              type: "function_call",
              call_id: typeof call["id"] === "string" ? call["id"] : "",
              name: typeof fn["name"] === "string" ? fn["name"] : "",
              arguments: typeof fn["arguments"] === "string" ? fn["arguments"] : "",
            });
          }
        }
        continue;
      }
      if (role === "user") {
        const content: Array<Obj> = [];
        const rawContent = raw["content"];
        if (typeof rawContent === "string") {
          content.push({ type: "input_text", text: rawContent });
        } else if (Array.isArray(rawContent)) {
          for (const part of rawContent) {
            if (!isObj(part)) continue;
            if (part["type"] === "text") {
              content.push({ type: "input_text", text: typeof part["text"] === "string" ? part["text"] : "" });
            } else if (part["type"] === "image_url") {
              const image = imagePartOf(part, q);
              if (image !== null) content.push(image);
            }
          }
        }
        input.push({ role: "user", content });
      }
      // 其它 role 不认识就丢，不猜上游语义。
    }
  }

  const out: Record<string, unknown> = {
    model,
    input,
    // 恒流式：网关的非流式请求也走 SSE 聚合，见文件头。
    stream: true,
  };

  if (systemParts.length > 0) {
    const text = systemParts.join("\n\n");
    if (q.systemField === "instructions" || q.systemField === "both") out["instructions"] = text;
    if (q.systemField === "input" || q.systemField === "both") {
      input.unshift({ role: "system", content: [{ type: "input_text", text }] });
    }
  }

  const maxTokensRaw = body["max_tokens"] ?? body["max_completion_tokens"];
  const maxTokens = intOf(maxTokensRaw);
  if (maxTokens > 0) out["max_output_tokens"] = maxTokens;
  if (typeof body["temperature"] === "number") out["temperature"] = body["temperature"];
  if (typeof body["top_p"] === "number") out["top_p"] = body["top_p"];
  if (effort !== undefined && effort !== "" && q.effortShape !== "none") {
    out["reasoning"] = { effort };
  }

  if (q.sendTools) {
    const tools = toolsOf(body["tools"]);
    if (tools.length > 0) {
      out["tools"] = tools;
      // Responses 原生同形状（"auto"/"none"/"required"/{type:"function",name}），直传。
      if (body["tool_choice"] !== undefined && body["tool_choice"] !== null) {
        out["tool_choice"] = body["tool_choice"];
      }
    }
  }

  return out;
}

// ---------------------------------------------------------------------------
// Responses usage → OpenAI usage
// ---------------------------------------------------------------------------

/** Responses 的 usage → OpenAI 三段计数（total 缺省补 input+output）。 */
export function responsesUsageOf(raw: unknown): ChatUsage {
  const u = isObj(raw) ? raw : {};
  const prompt = intOf(u["input_tokens"]);
  const completion = intOf(u["output_tokens"]);
  const totalRaw = intOf(u["total_tokens"]);
  const out: ChatUsage = {
    prompt_tokens: prompt,
    completion_tokens: completion,
    total_tokens: totalRaw > 0 ? totalRaw : prompt + completion,
  };
  const outputDetails = isObj(u["output_tokens_details"]) ? u["output_tokens_details"] : null;
  if (outputDetails !== null) {
    out.completion_tokens_details = { reasoning_tokens: intOf(outputDetails["reasoning_tokens"]) };
  }
  const inputDetails = isObj(u["input_tokens_details"]) ? u["input_tokens_details"] : null;
  if (inputDetails !== null) {
    out.prompt_tokens_details = { cached_tokens: intOf(inputDetails["cached_tokens"]) };
  }
  return out;
}

// ---------------------------------------------------------------------------
// Responses SSE 帧 → OpenAI chunk
// ---------------------------------------------------------------------------

/** 网关交给流解析的元信息。 */
export interface ResponsesChunkMeta {
  completionId: string;
  created: number;
  /** 对外暴露的模型名（客户端请求的那个，不是上游串）。 */
  model: string;
}

type Chunk = ChatCompletionChunk;

function chunk(meta: ResponsesChunkMeta, delta: Record<string, unknown>, finish: string | null = null, usage: ChatUsage | null = null): Chunk {
  const payload: Chunk = {
    id: meta.completionId,
    object: "chat.completion.chunk",
    created: meta.created,
    model: meta.model,
    choices: [{ index: 0, delta, finish_reason: finish }],
  };
  if (usage !== null) payload["usage"] = usage;
  return payload;
}

function responseOf(event: Obj): Obj | null {
  return isObj(event["response"]) ? event["response"] : null;
}

/** 事件上的文本增量：官方字段是 `delta`，保守兜底 `text`。 */
function deltaText(event: Obj): string {
  const d = event["delta"];
  if (typeof d === "string") return d;
  return typeof event["text"] === "string" ? event["text"] : "";
}

/** 工具调用分片与 item 对齐用的 key：优先 item_id/id，其次位置。 */
function itemKey(item: Obj, fallback: Obj): string {
  for (const key of ["item_id", "id", "call_id"]) {
    const value = item[key] ?? fallback[key];
    if (typeof value === "string" && value !== "") return value;
  }
  const index = item["output_index"] ?? fallback["output_index"] ?? item["index"] ?? fallback["index"];
  return `i:${typeof index === "number" ? index : 0}`;
}

/** 流中 error / response.failed 帧 → 人话一句（对齐 `anthropicErrorOf`）。 */
export function responsesErrorOf(event: unknown): string | null {
  if (!isObj(event)) return null;
  if (event["type"] === "error") {
    const err = isObj(event["error"]) ? event["error"] : null;
    const message = err !== null && typeof err["message"] === "string" ? err["message"]
      : typeof event["message"] === "string" ? event["message"] : "";
    return message !== "" ? message : "上游在流中返回 error 帧";
  }
  if (event["type"] === "response.failed") {
    const response = responseOf(event);
    const err = response !== null && isObj(response["error"]) ? response["error"] : null;
    const message = err !== null && typeof err["message"] === "string" ? err["message"]
      : err !== null && typeof err["code"] === "string" ? err["code"] : "";
    return message !== "" ? `上游返回 response.failed：${message}` : "上游返回 response.failed 帧";
  }
  return null;
}

/**
 * 逐帧翻译器 —— 一个请求一个实例（内部累积工具调用分片与 usage）。
 *
 * 用法（网关 `iterUpstreamChunks`）：
 * ```ts
 * const tr = createResponsesChunkTranslator(meta);
 * for await (const line of rawLines(body)) {
 *   const ev = sseDataPayload(line);
 *   if (ev === null) continue;
 *   for (const chunk of tr.handle(ev)) yield chunk;
 *   if (tr.finished) return;
 * }
 * ```
 *
 * ⚠️ `reasoning_summary_text.delta` 是**思维链**、`output_text.delta` 是**正文**，
 * 两者绝不能混：混了会把思考写进最终回答或把回答藏进思考面板。
 */
export function createResponsesChunkTranslator(meta: ResponsesChunkMeta): {
  handle(event: unknown): Chunk[];
  readonly finished: boolean;
  usage(): ChatUsage | null;
} {
  let finished = false;
  let roleSent = false;
  let usage: ChatUsage | null = null;
  /** 工具调用出现顺序（item key）。 */
  const callKeys: string[] = [];
  const callNames = new Map<string, string>();
  const argsBuffer = new Map<string, string>();

  function fallbackId(index: number): string {
    const suffix = meta.completionId.replace(/^chatcmpl-/, "").slice(0, 8);
    return `call_${suffix}_${index}`;
  }

  return {
    get finished(): boolean {
      return finished;
    },
    usage(): ChatUsage | null {
      return usage;
    },
    handle(event: unknown): Chunk[] {
      if (!isObj(event)) return [];
      const out: Chunk[] = [];
      const failure = responsesErrorOf(event);
      if (failure !== null) {
        // 流中错误不是 HTTP 错误：不中断的话客户端会收到半截回答且 HTTP 200。
        finished = true;
        throw new UpstreamError("upstream", failure);
      }
      const type = event["type"];

      if (type === "response.created") {
        if (!roleSent) {
          roleSent = true;
          out.push(chunk(meta, { role: "assistant" }));
        }
        return out;
      }

      if (type === "response.output_item.added") {
        const item = isObj(event["item"]) ? event["item"] : event;
        if (item["type"] === "function_call") {
          const key = itemKey(item, event);
          if (!callKeys.includes(key)) callKeys.push(key);
          callNames.set(key, typeof item["name"] === "string" ? item["name"] : "");
          argsBuffer.set(key, "");
        }
        return out;
      }

      if (type === "response.reasoning_summary_text.delta") {
        out.push(chunk(meta, { reasoning_content: deltaText(event) }));
        return out;
      }

      if (type === "response.output_text.delta") {
        out.push(chunk(meta, { content: deltaText(event) }));
        return out;
      }

      if (type === "response.function_call_arguments.delta") {
        const key = itemKey(event, event);
        argsBuffer.set(key, (argsBuffer.get(key) ?? "") + deltaText(event));
        return out;
      }

      if (type === "response.output_item.done") {
        const item = isObj(event["item"]) ? event["item"] : event;
        if (item["type"] !== "function_call") return out;
        const key = itemKey(item, event);
        if (!callKeys.includes(key)) callKeys.push(key);
        const index = callKeys.indexOf(key);
        const name = typeof item["name"] === "string" ? item["name"] : (callNames.get(key) ?? "");
        const id = typeof item["call_id"] === "string" && item["call_id"] !== ""
          ? item["call_id"]
          : typeof item["id"] === "string" && item["id"] !== "" ? item["id"] : fallbackId(index);
        // done 帧常带整段 arguments，优先用它；否则用 delta 缓冲。
        const itemArgs = typeof item["arguments"] === "string" ? item["arguments"] : "";
        const args = itemArgs !== "" ? itemArgs : (argsBuffer.get(key) ?? "");
        const call: ChatToolCall = {
          index,
          id,
          type: "function",
          function: { name, arguments: args !== "" ? args : "{}" },
        };
        out.push(chunk(meta, { tool_calls: [call] }));
        callNames.delete(key);
        argsBuffer.delete(key);
        return out;
      }

      if (type === "response.completed" || type === "response.incomplete") {
        const response = responseOf(event);
        const rawUsage = response !== null ? response["usage"] : undefined;
        if (rawUsage !== undefined && rawUsage !== null) usage = responsesUsageOf(rawUsage);
        let finish = "stop";
        if (type === "response.incomplete") {
          const details = response !== null && isObj(response["incomplete_details"])
            ? response["incomplete_details"]
            : null;
          // 只把 max_output_tokens 映射成 length；其余 stop_reason 退化 stop。
          finish = details !== null && details["reason"] === "max_output_tokens" ? "length" : "stop";
        }
        out.push(chunk(meta, {}, finish, usage));
        finished = true;
        return out;
      }

      // in_progress / *.done / *.part.added / 未知事件：不产 chunk，防重复。
      return out;
    },
  };
}

// ---------------------------------------------------------------------------
// SSE 行级兜底配对器
// ---------------------------------------------------------------------------

/** `event:` 行配对状态（每次 SSE 流一个实例）。 */
export interface ResponsesSseState {
  eventName?: string;
}

/**
 * 单行 SSE → 带 `type` 的事件对象（`null` = 这一行不产出事件）。
 *
 * 【实测】AStudio 的 `data:` JSON 自带 `type`，正常情况下直接返回原对象；
 * 只有上游变种把事件名放在 `event:` 行时，才把记住的名字补进 JSON。
 */
export function parseResponsesSseEvent(line: string, state: ResponsesSseState = {}): Obj | null {
  const text = line.endsWith("\r") ? line.slice(0, -1) : line;
  if (text.startsWith("event:")) {
    state.eventName = text.slice(6).trim();
    return null;
  }
  if (!text.startsWith("data:")) return null;
  const eventName = state.eventName;
  state.eventName = undefined;
  const payload = text.slice(5).trim();
  if (payload === "" || payload === "[DONE]") return null;
  try {
    const parsed: unknown = JSON.parse(payload);
    if (!isObj(parsed)) return null;
    if (typeof parsed["type"] === "string") return parsed;
    return eventName !== undefined && eventName !== "" ? { ...parsed, type: eventName } : parsed;
  } catch {
    // 半行 / 非 JSON 噪音：不产事件，不抛错（上游偶发 ping 注释走这里）。
    return null;
  }
}

// ---------------------------------------------------------------------------
// 非流式 output[] 聚合（自检 / parse 侧直接用，不经过 chunk 流）
// ---------------------------------------------------------------------------

export interface ResponsesCompletionMeta {
  completionId?: string;
  created?: number;
  model: string;
}

/**
 * Responses 完整报文 → chat.completion。
 *
 * ⚠️ **不要读顶层 `output_text`**（实测可能是空串）：遍历 `output[]`，
 * reasoning 的 `summary[].text` → reasoning_content，message 的 `content[].text`
 * → content，function_call → tool_calls。恒流式下网关不会走这条，但探测/自检会。
 */
export function parseResponsesCompletion(payload: unknown, meta: ResponsesCompletionMeta): ChatCompletion {
  const p = isObj(payload) ? payload : {};
  const texts: string[] = [];
  const reasons: string[] = [];
  const toolCalls: ChatToolCall[] = [];
  const output = Array.isArray(p["output"]) ? p["output"] : [];

  for (const raw of output) {
    if (!isObj(raw)) continue;
    if (raw["type"] === "reasoning") {
      const summary = Array.isArray(raw["summary"]) ? raw["summary"] : [];
      for (const part of summary) {
        if (isObj(part) && typeof part["text"] === "string") reasons.push(part["text"]);
      }
    } else if (raw["type"] === "message") {
      const content = Array.isArray(raw["content"]) ? raw["content"] : [];
      for (const part of content) {
        if (isObj(part) && typeof part["text"] === "string") texts.push(part["text"]);
      }
    } else if (raw["type"] === "function_call") {
      const index = toolCalls.length;
      const callId = typeof raw["call_id"] === "string" && raw["call_id"] !== ""
        ? raw["call_id"]
        : typeof raw["id"] === "string" && raw["id"] !== "" ? raw["id"] : `call_${index}`;
      const args = typeof raw["arguments"] === "string" ? raw["arguments"] : "{}";
      toolCalls.push({
        index,
        id: callId,
        type: "function",
        function: { name: typeof raw["name"] === "string" ? raw["name"] : "", arguments: args || "{}" },
      });
    }
  }

  const id = typeof p["id"] === "string" && p["id"] !== "" ? p["id"] : (meta.completionId ?? "resp_unknown");
  const details = isObj(p["incomplete_details"]) ? p["incomplete_details"] : null;
  const finish = p["status"] === "incomplete"
    ? (details !== null && details["reason"] === "max_output_tokens" ? "length" : "stop")
    : (toolCalls.length > 0 ? "tool_calls" : "stop");
  const message: ChatCompletion["choices"][number]["message"] = {
    role: "assistant",
    content: texts.join("") || null,
  };
  if (reasons.length > 0) message.reasoning_content = reasons.join("");
  if (toolCalls.length > 0) message.tool_calls = toolCalls;

  const completion: ChatCompletion = {
    id,
    object: "chat.completion",
    created: meta.created ?? 0,
    model: meta.model,
    choices: [{ index: 0, message, finish_reason: finish }],
  };
  if (p["usage"] !== undefined && p["usage"] !== null) completion.usage = responsesUsageOf(p["usage"]);
  return completion;
}
