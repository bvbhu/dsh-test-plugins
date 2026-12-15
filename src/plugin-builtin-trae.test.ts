/**
 * 自有 trae 插件回归测试（task-25，2026-12-14）。
 *
 * 判据（对应本插件的三条硬约束）：
 * 1. 模块只导出 default 工厂 —— `resolveHooks` 能解析出 auth/config/provider 钩子；
 * 2. 请求走 **IDE 身份**：`Cloud-IDE-JWT` + `x-app-version 0.1.50` + `package-type stable_cn`，
 *    端点是 trae 自己的 `/api/agent/v3/llm_utils_chat`（不是桥给的 `/chat/completions`）；
 * 3. 上游 trae SSE 被翻译成 **OpenAI chunk SSE**（网关按 openai 族解析插件流），
 *    非流式则给出完整 ChatCompletion JSON。
 *
 * 纪律：不发真实网络 —— 上游 fetch 全部用假实现（记录 URL/头/体，回放固定 SSE）。
 */

import { describe, expect, it } from "vitest";

import { createPluginFetch, resolveHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import * as traePluginModule from "./plugin-builtin-trae.js";

/** 一段最小可用的 trae SSE（output 增量 + usage + done）。 */
const TRAE_SSE = [
  `event: output`,
  `data: {"response":"你好"}`,
  ``,
  `event: output`,
  `data: {"response":"世界"}`,
  ``,
  `event: token_usage`,
  `data: {"prompt_tokens":10,"completion_tokens":5,"total_tokens":15}`,
  ``,
  `event: done`,
  `data: {"finish_reason":"stop"}`,
  ``,
  `data: [DONE]`,
  ``,
  ``,
].join("\n");

interface RecordedCall {
  url: string;
  headers: Record<string, string>;
  body: string;
}

/**
 * 构造「说完但连接不关」的上游体：断言插件自己收尾，不被上游 FIN 卡住。
 *
 * chunks 全部送完后 pull 既不 enqueue 也不 close（模拟上游 socket 挂着），
 * `cancelled` 标记插件是否主动 `reader.cancel()` 收掉了上游。
 */
function neverClosingTraeBody(chunks: string[]): {
  body: ReadableStream<Uint8Array>;
  reads: () => number;
  cancelled: () => boolean;
} {
  const encoder = new TextEncoder();
  let index = 0;
  let reads = 0;
  let cancelled = false;
  const body = new ReadableStream<Uint8Array>({
    pull(controller) {
      reads += 1;
      if (index < chunks.length) {
        controller.enqueue(encoder.encode(chunks[index++]!));
        return;
      }
      // 上游 socket 挂住：既不 enqueue 也不 close，直到插件 cancel。
    },
    cancel() {
      cancelled = true;
    },
  });
  return { body, reads: () => reads, cancelled: () => cancelled };
}

/**
 * 完整的 `event: done` 事件（带终止空行），但**不带** `data: [DONE]`、不关 body。
 *
 * ⚠️ 必须带终止空行：SSE 事件以空行分隔，`data:` 行之后没有空行时
 * `TraeSseParser` 会把它留在缓冲里等下一个分块 —— 那是 SSE 的正确语义，
 * 不是 parser 缺陷（2026-12-15 复测定案，见任务卡「先决条件」段）。
 */
const TRAE_DONE_ONLY = [
  `event: output`,
  `data: {"response":"你好"}`,
  ``,
  `event: done`,
  `data: {"finish_reason":"stop"}`,
  ``,
].join("\n") + "\n";

/** 完整的裸 `data: [DONE]`（无 `event: done`），同样不关 body。 */
const TRAE_BARE_DONE = [
  `event: output`,
  `data: {"response":"你好"}`,
  ``,
  `data: [DONE]`,
  ``,
].join("\n") + "\n";

function recorder(): { calls: RecordedCall[]; fetch: typeof fetch } {
  const calls: RecordedCall[] = [];
  const fake = (async (input: unknown, init?: RequestInit) => {
    const headers: Record<string, string> = {};
    new Headers(init?.headers).forEach((value, key) => {
      headers[key] = value;
    });
    calls.push({ url: String(input), headers, body: String(init?.body ?? "") });
    return new Response(TRAE_SSE, {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
  return { calls, fetch: fake };
}

/** 宿主给的账号快照形状（access + raw 展开的 device_id/user_id/region）。 */
const ACCOUNT = {
  type: "api",
  key: "TOKEN-abc",
  access: "TOKEN-abc",
  username: "bvbhu1118",
  region: "cn",
  device_id: "1580244703019",
  user_id: "933907710869817",
};

function bodyOf(call: RecordedCall): Record<string, unknown> {
  return JSON.parse(call.body) as Record<string, unknown>;
}

describe("自带 trae 插件", () => {
  it("只导出 default 工厂：resolveHooks 能解析出 auth/config/provider 钩子", async () => {
    const hooks = await resolveHooks(traePluginModule, {});
    expect(typeof hooks.auth?.loader).toBe("function");
    expect(typeof hooks.config).toBe("function");
    expect(hooks.provider).toBeTruthy();
  });

  it("config 钩子声明 openai-compatible 线族（= chat 族）", async () => {
    const hooks = await resolveHooks(traePluginModule, {});
    const cfg: Record<string, unknown> = {};
    (hooks.config as (c: Record<string, unknown>) => void)(cfg);
    const providers = cfg["provider"] as Record<string, unknown>;
    expect(providers["trae"]).toMatchObject({ npm: "@ai-sdk/openai-compatible" });
  });

  it("流式：请求走 IDE 身份 + trae 自己的 chat 端点，响应翻成 OpenAI chunk SSE", async () => {
    const { calls, fetch: fake } = recorder();
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });

    // ① 端点：trae 自己的 chat 路径（桥给的 /chat/completions 表达不了）。
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe("https://trae-api-cn.mchost.guru/api/agent/v3/llm_utils_chat");
    // ② 身份：IDE 头，不是 SOLO、也不是桥给的 Bearer。
    expect(calls[0]!.headers["authorization"]).toBe("Cloud-IDE-JWT TOKEN-abc");
    expect(calls[0]!.headers["x-app-version"]).toBe("0.1.50");
    expect(calls[0]!.headers["package-type"]).toBe("stable_cn");
    expect(calls[0]!.headers["x-uid"]).toBe("933907710869817");
    expect(calls[0]!.headers["x-device-id"]).toBe("1580244703019");
    // ③ 报文体：trae 自己的形状（function/usage/model_name）。
    const body = bodyOf(calls[0]!);
    expect(body["model"]).toBe("deepseek-v4.1-flash");
    expect(body["function"]).toBe("solo_work_lite");
    expect(body["usage"]).toBe("chat_completion");
    expect(body["stream"]).toBe(true);
    expect(typeof body["session_id"]).toBe("string");

    // ④ 响应：OpenAI chunk SSE + 末尾 [DONE]。
    const text = await res.text();
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    const payloads = text
      .split("\n")
      .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>);
    expect(payloads.length).toBeGreaterThan(0);
    const contents = payloads
      .map((p) => (p["choices"] as Array<Record<string, unknown>> | undefined)?.[0]?.["delta"] as Record<string, unknown> | undefined)
      .map((d) => (d && typeof d["content"] === "string" ? (d["content"] as string) : ""))
      .join("");
    expect(contents).toBe("你好世界");
  });

  it("非流式：返回完整 ChatCompletion JSON（桥会 res.json()）", async () => {
    const { fetch: fake } = recorder();
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      }),
    });

    expect(res.headers.get("content-type")).toContain("application/json");
    const json = (await res.json()) as Record<string, unknown>;
    const choices = json["choices"] as Array<Record<string, unknown>>;
    expect(Array.isArray(choices)).toBe(true);
    const message = choices[0]!["message"] as Record<string, unknown>;
    expect(message["content"]).toBe("你好世界");
  });

  // 2026-12-15 livelock 回归（任务卡缺陷 1）：上游说完（done 事件完整到达）之后
  // socket 挂着不关 —— 修复前插件会一直等上游 FIN，网关侧 rawLines 等不到
  // [DONE]、生成器悬在 reader.read()，并发租约永不释放。下面三条用例里
  // `res.text()` / `res.json()` 能 resolve 本身就是断言：等不到插件主动收尾就是 5s 超时。
  it("流式：上游 event: done 后 body 不关闭，插件也要自己发 [DONE] 并结束", async () => {
    const upstream = neverClosingTraeBody([TRAE_DONE_ONLY]);
    const fake = (async () =>
      new Response(upstream.body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });

    // 上游没有 FIN、也没有 `data: [DONE]`；插件必须在 done 事件处自己收尾。
    const text = await res.text();
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    // 翻译后的 OpenAI chunk 序列里必须有 finish_reason 收尾块（带 stop）。
    const finishChunk = text
      .split("\n")
      .filter((line) => line.startsWith("data: ") && !line.includes("[DONE]"))
      .map((line) => JSON.parse(line.slice("data: ".length)) as Record<string, unknown>)
      .find((p) => (p["choices"] as Array<Record<string, unknown>> | undefined)?.[0]?.["finish_reason"]);
    expect(finishChunk).toMatchObject({
      choices: [expect.objectContaining({ finish_reason: "stop" })],
    });
    // 上游不关 socket，插件必须主动 cancel 收掉它（不 cancel = 还在等 FIN）。
    expect(upstream.cancelled()).toBe(true);
  });

  it("流式：上游静默（200 头后零字节）时 abort 必须打断包装流并 cancel 上游", async () => {
    // 上游永不吐数据：模拟「接了请求、回了 200、之后一字节不吐」。
    const upstream = neverClosingTraeBody([]);
    const fake = (async () =>
      new Response(upstream.body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });
    const ctrl = new AbortController();
    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      signal: ctrl.signal,
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });

    // 读第一块：上游永不吐数据 ⇒ 会悬停，直到 abort 把它打断。
    const reader = res.body!.getReader();
    const readPromise = reader.read();
    // 让 pull 先跑到上游 reader.read() 上（否则 abort 时包装流还没挂上挂起点）。
    await new Promise((r) => setTimeout(r, 0));
    ctrl.abort();

    // 包装流必须 error（否则网关的 reader.read() 永久悬停 ⇒ 租约不释放）。
    await expect(readPromise).rejects.toThrow(/aborted/i);
    // 上游 reader 必须被 cancel（不 cancel = 上游 socket 一直挂着）。
    expect(upstream.cancelled()).toBe(true);
  });

  it("流式：上游只发裸 data: [DONE]（无 event: done）body 不关闭，同样自己收尾", async () => {
    const upstream = neverClosingTraeBody([TRAE_BARE_DONE]);
    const fake = (async () =>
      new Response(upstream.body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });

    // decodeTraeEvent 对裸 [DONE] 也归为 done：插件不认 event: done 一种形态。
    const text = await res.text();
    expect(text.trimEnd().endsWith("data: [DONE]")).toBe(true);
    expect(text).toContain("你好");
    expect(upstream.cancelled()).toBe(true);
  });

  it("非流式：上游 event: done 后 body 不关闭，也能聚合出完整 ChatCompletion", async () => {
    const upstream = neverClosingTraeBody([TRAE_DONE_ONLY]);
    const fake = (async () =>
      new Response(upstream.body, {
        status: 200,
        headers: { "content-type": "text/event-stream" },
      })) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: false,
      }),
    });

    const json = (await res.json()) as Record<string, unknown>;
    const choices = json["choices"] as Array<Record<string, unknown>>;
    expect(choices[0]!["finish_reason"]).toBe("stop");
    const message = choices[0]!["message"] as Record<string, unknown>;
    expect(message["content"]).toBe("你好");
    // 非流式聚合路径同样不等上游 FIN：读完 done 就 cancel 收尾。
    expect(upstream.cancelled()).toBe(true);
  });

  // ⚠️ 2026-12-14 实机踩的坑（插件化第一版）：桥给的 `content-type`（小写）与插件
  // 自己的 `Content-Type`（大写）**并存**时，Node fetch 合并成
  // `content-type: application/json, application/json`，trae 上游直接 400，
  // 错误文案误导性极强：`bad request: binding: expr_path=usage, cause=missing
  // required parameter`（`usage` 指上游 config 路径，与我们 body 顶层的 usage 无关）。
  //
  // 这条用例之所以必须写：测试的 recorder 用 `new Headers()` 归一化了键名，
  // 重复的 content-type 会被合并成一行 —— 之前正因为如此而**看不见**这个 bug。
  it("桥头与插件头大小写重复时不并存（否则 trae 上游 400 expr_path=usage）", async () => {
    const { calls, fetch: fake } = recorder();
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const pluginFetch = createPluginFetch({
      hooks,
      account: ACCOUNT,
      provider: { id: "trae" },
      providerId: "trae",
      sessionId: "sess-1",
    });

    // 桥实际给的形态：小写 content-type（大写 Content-Type 由插件自己加）。
    await pluginFetch("http://127.0.0.1:9/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "deepseek-v4.1-flash",
        messages: [{ role: "user", content: "hi" }],
        stream: true,
      }),
    });

    expect(calls).toHaveLength(1);
    // ⚠️ 断的是**合并后**的值：并存时这里会是 "application/json, application/json"。
    expect(calls[0]!.headers["content-type"]).toBe("application/json");
    // authorization 同样只能有一份（trae 认 Cloud-IDE-JWT，不认 Bearer）。
    expect(calls[0]!.headers["authorization"]).toBe("Cloud-IDE-JWT TOKEN-abc");
  });

  it("会话号来自 chat.headers 钩子：同一会话的两次请求共用一个上游 session_id", async () => {
    const { calls, fetch: fake } = recorder();
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const chatHeaders = (hooks as Record<string, unknown>)["chat.headers"] as (
      i: { sessionID: string },
      o: { headers?: Record<string, unknown> },
    ) => void;

    async function once(): Promise<void> {
      const pluginFetch = createPluginFetch({
        hooks,
        account: ACCOUNT,
        provider: { id: "trae" },
        providerId: "trae",
        sessionId: "sess-1",
      });
      chatHeaders({ sessionID: "sess-42" }, { headers: {} });
      await pluginFetch("http://127.0.0.1:9/chat/completions", {
        method: "POST",
        headers: {},
        body: JSON.stringify({
          model: "deepseek-v4.1-flash",
          messages: [{ role: "user", content: "hi" }],
          stream: true,
        }),
      });
    }

    await once();
    await once();
    const first = bodyOf(calls[0]!)["session_id"];
    expect(typeof first).toBe("string");
    expect(bodyOf(calls[1]!)["session_id"]).toBe(first);
    expect(bodyOf(calls[0]!)["conversation_id"]).toBe(first);
  });

  it("额度钩子：trae 计费接口 → 窗口（used 是已用百分比）", async () => {
    const fake = (async (input: unknown) => {
      expect(String(input)).toBe("https://api.trae.cn/trae/api/v2/pay/web_user_ent_usage");
      return new Response(JSON.stringify({ usage_summary: { total_amount: 1000, consumed_amount: 250 } }), {
        status: 200,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const usage = hooks.auth?.usage as (
      getAuth: () => Promise<Record<string, unknown>>,
    ) => Promise<Record<string, unknown>>;
    const result = await usage(async () => ACCOUNT);
    const windows = result["windows"] as Array<Record<string, unknown>>;
    expect(windows[0]!["used"]).toBe(25);
    expect(windows[0]!["amount"]).toBe(750);
    expect(windows[0]!["limit"]).toBe(1000);
  });

  it("模型目录钩子：trae 目录 → AI-SDK 形状（limit/capabilities）", async () => {
    const fake = (async (input: unknown) => {
      const url = String(input);
      if (url.includes("/models")) {
        return new Response(
          JSON.stringify({
            data: {
              list: [
                {
                  models: [
                    {
                      name: "deepseek-v4.1-flash",
                      display_name: "DeepSeek V4.1 Flash",
                      multimodal: true,
                      context_window_tokens: { max: 1000000 },
                    },
                  ],
                },
              ],
            },
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      }
      return new Response(
        JSON.stringify({
          config_info_list: [
            {
              config_name: "deepseek-v4.1-flash",
              display_config: { display_name: "DeepSeek V4.1 Flash" },
              multimodal: true,
              context_window_tokens: { max: 1000000 },
              model_detail_list: [{ max_tokens: 32000 }],
            },
          ],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      );
    }) as unknown as typeof fetch;
    const hooks = await resolveHooks(traePluginModule, { fetch: fake });
    const provider = hooks.provider as {
      models: (
        p: unknown,
        ctx: { auth: Promise<Record<string, unknown>> },
      ) => Promise<Record<string, unknown>>;
    };
    const models = await provider.models({ id: "trae" }, { auth: Promise.resolve(ACCOUNT) });
    const one = models["deepseek-v4.1-flash"] as Record<string, unknown>;
    expect(one).toBeTruthy();
    const limit = one["limit"] as Record<string, unknown>;
    expect(limit["context"]).toBe(1000000);
    expect(limit["output"]).toBe(32000);
    const capabilities = one["capabilities"] as Record<string, Record<string, Record<string, unknown>>>;
    expect(capabilities["input"]!["image"]).toBe(true);
  });
});
