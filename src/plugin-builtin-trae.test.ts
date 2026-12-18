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
import { parseSseData } from "@as-one/core/src/gateway/sse.js";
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
    expect(body["function"]).toBe("solo_work_remote");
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

  // ── 排队期保活注释帧（2026-12-18，task-11）────────────────────────────────
  //
  // 根因：trae 排队是**分钟级常态**，上游靠 `request_wait_in_queue` /
  // `progress_notice` 事件保活，插件此前对这两类事件一个 chunk 都不产 ⇒
  // 插件输出流排队期**零字节** ⇒ 网关 90s 首字节闸门（tapStreamBytes 按字节
  // 探针）把「健康排队」误判成「上游零字节真死」→ abort → 504 + 端点短冷却
  // 15 分钟。修法：排队/进度事件吐 SSE 注释帧（`: ...\n\n`）—— 字节探针见
  // 字节即解除闸门并续期 300s 空闲；网关 SSE 解析丢弃注释行、不产 chunk，
  // 客户端完全无感（判据就是 parseSseData：注释行一个不剩、chunk 数不变）。
  describe("排队期保活注释帧", () => {
    /** 排队 + 进度 + 正常输出混合（position 递减 = 排队推进）。 */
    const QUEUE_MIXED_SSE = [
      `event: request_wait_in_queue`,
      `data: {"position":3}`,
      ``,
      `event: progress_notice`,
      `data: {"message":"正在排队"}`,
      ``,
      `event: output`,
      `data: {"response":"你好"}`,
      ``,
      `event: request_wait_in_queue`,
      `data: {"position":1}`,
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

    /** 只有排队/进度事件的纯排队形态（最极端的零内容场景）。 */
    const QUEUE_ONLY_SSE = [
      `event: request_wait_in_queue`,
      `data: {"position":7}`,
      ``,
      `event: progress_notice`,
      `data: {"message":"排队中"}`,
      ``,
      `event: request_wait_in_queue`,
      `data: {"position":2}`,
      ``,
      `event: progress_notice`,
      `data: {"stage":"compiling"}`,
      ``,
      `event: output`,
      `data: {"response":""}`,
      ``,
      `event: done`,
      `data: {"finish_reason":"stop"}`,
      ``,
      `data: [DONE]`,
      ``,
      ``,
    ].join("\n");

    /** 假上游回放一段 trae SSE → 插件流式响应全文。 */
    async function streamTextOf(sse: string): Promise<string> {
      const fake = (async () =>
        new Response(sse, {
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
      return res.text();
    }

    it("排队/进度事件 → 输出流吐 SSE 注释帧，解析后不产生任何额外 chunk", async () => {
      const text = await streamTextOf(QUEUE_MIXED_SSE);
      // ① 注释帧真的写进了返回给网关的 SSE 字节流（探针只看得到字节）。
      expect(text).toContain(": trae queue position=3\n\n");
      expect(text).toContain(": trae queue position=1\n\n");
      expect(text).toContain(": trae waiting\n\n");
      // ② 网关口径解析（parseSseData 丢弃注释行）：chunk 序列与「没有排队事件」
      //    的正常响应**逐块一致** —— 排队/进度事件一个 chunk 都不产。
      const payloads = parseSseData(text).filter((p) => p["__done__"] !== true);
      expect(payloads.length).toBe(3); // role 首块 + 正文增量 + finish 块
      const contents = payloads
        .map((p) => (p["choices"] as Array<Record<string, unknown>> | undefined)?.[0]?.["delta"] as Record<string, unknown> | undefined)
        .map((d) => (d && typeof d["content"] === "string" ? (d["content"] as string) : ""))
        .join("");
      expect(contents).toBe("你好世界");
      const finish = payloads.find(
        (p) => (p["choices"] as Array<Record<string, unknown>> | undefined)?.[0]?.["finish_reason"],
      );
      expect(finish).toMatchObject({ choices: [expect.objectContaining({ finish_reason: "stop" })] });
      // ③ 注释帧绝不伪装成 data 行（客户端无感的另一半）：每个 data 行都是
      //    带 choices 的合法 chunk，没有一个 data: 行以 ':' 开头。
      for (const line of text.split("\n")) {
        if (!line.startsWith("data:")) continue;
        const payload = line.slice("data:".length).trim();
        if (payload === "[DONE]") continue; // 结束哨兵，不是 chunk
        expect(payload.startsWith(":")).toBe(false);
        expect(JSON.parse(payload)).toBeTruthy();
      }
    });

    it("纯排队（只有 queue/progress 事件）→ 注释帧照吐、一个内容 chunk 都不产", async () => {
      const text = await streamTextOf(QUEUE_ONLY_SSE);
      expect(text).toContain(": trae queue position=7\n\n");
      expect(text).toContain(": trae queue position=2\n\n");
      // 两个 progress 事件 → 两条注释帧（注释帧就是单独一行 `: trae waiting`）。
      expect(text.split("\n").filter((line) => line === ": trae waiting")).toHaveLength(2);
      // 网关解析后只有 done 事件的收尾块：排队/进度事件零 chunk、零内容。
      const payloads = parseSseData(text).filter((p) => p["__done__"] !== true);
      expect(payloads.length).toBe(1);
      const choice = (payloads[0]!["choices"] as Array<Record<string, unknown>>)[0]!;
      expect(choice).toMatchObject({ finish_reason: "stop" });
      expect(choice["delta"]).toEqual({});
    });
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

  // ── 签到多账号独立设备号（2026-12-16 用户需求，trae.checkin.derived_device_id）──
  //
  // trae 签到奖励按设备号每天发一次：本机多账号共用真机指纹时每天只有第一个能领
  // （上游 9095）。开启后插件**仅为签到接口**按「本机号+账号」派生稳定互异的
  // 16 位纯数字设备号；关闭（含宿主未注入 settingOf 的旧装配态）时行为与原实现
  // 逐字一致。判据全部走假 fetch，零网络。
  describe("签到多账号独立设备号", () => {
    /** 第二个账号的快照（同机：device_id/machine_id 相同，账号不同）。 */
    const ACCOUNT2 = { ...ACCOUNT, username: "bvbhu7565", user_id: "933907710869818" };

    /**
     * 签到假上游：status 恒「未签可领」、claim 恒成功 —— 无状态，保证每次
     * checkin() 都完整走 status→status→claim→status 四请求（领取成功后
     * traeCheckinClaim 还会重查一次 status）。
     */
    function checkinRecorder(): { calls: RecordedCall[]; fetch: typeof fetch } {
      const calls: RecordedCall[] = [];
      const fake = (async (input: unknown, init?: RequestInit) => {
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((value, key) => {
          headers[key] = value;
        });
        const url = String(input);
        calls.push({ url, headers, body: String(init?.body ?? "") });
        const headersOut = { "content-type": "application/json" };
        if (url.endsWith("/trae/api/v2/ug/checkin_credits/status")) {
          return new Response(
            JSON.stringify({
              checked_in: false,
              credits: 0,
              enable: true,
              did_checked_in: false,
              extra_credits: null,
              code: 0,
              message: "",
            }),
            { status: 200, headers: headersOut },
          );
        }
        if (url.endsWith("/trae/api/v2/ug/checkin_credits/claim")) {
          return new Response(
            JSON.stringify({ code: 0, message: "领取成功" }),
            { status: 200, headers: headersOut },
          );
        }
        throw new Error(`签到假上游收到意外 URL: ${url}`);
      }) as unknown as typeof fetch;
      return { calls, fetch: fake };
    }

    /** 签到请求里实际发出的 x-device-id 集合。 */
    function deviceIdsOf(calls: RecordedCall[]): string[] {
      return calls.map((c) => c.headers["x-device-id"] ?? "");
    }

    it("宿主未注入 settingOf（旧装配态）→ 签到仍用真机指纹，行为与原来一致", async () => {
      const { calls, fetch: fake } = checkinRecorder();
      // 只给 fetch，不给 settingOf —— 复现 plugin-host 尚未接设置通道的旧宿主。
      const hooks = await resolveHooks(traePluginModule, { fetch: fake });
      const checkin = hooks.auth?.checkin as (
        getAuth: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>;
      const result = await checkin(async () => ACCOUNT);
      // 走完整领取链（status→status→claim→status），不能崩、不能静默失败。
      expect(result["outcome"]).toBe("claimed");
      expect(calls.length).toBe(4);
      // 四个请求的 x-device-id 都是快照里的真机指纹（13 位原值，逐字不变）。
      for (const id of deviceIdsOf(calls)) {
        expect(id).toBe("1580244703019");
      }
    });

    it("开关关闭（值 \"0\"）→ 同样用真机指纹（默认关闭语义）", async () => {
      const { calls, fetch: fake } = checkinRecorder();
      const hooks = await resolveHooks(traePluginModule, {
        fetch: fake,
        settingOf: () => "0",
      });
      const checkin = hooks.auth?.checkin as (
        getAuth: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>;
      const result = await checkin(async () => ACCOUNT);
      expect(result["outcome"]).toBe("claimed");
      for (const id of deviceIdsOf(calls)) {
        expect(id).toBe("1580244703019");
      }
    });

    it("开关开启 → status 与 claim 全部带派生 16 位数字设备号（≠真机指纹）", async () => {
      const { calls, fetch: fake } = checkinRecorder();
      const hooks = await resolveHooks(traePluginModule, {
        fetch: fake,
        settingOf: (key: string) => (key === "trae.checkin.derived_device_id" ? "1" : null),
      });
      const checkin = hooks.auth?.checkin as (
        getAuth: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>;
      const result = await checkin(async () => ACCOUNT);
      expect(result["outcome"]).toBe("claimed");
      expect(calls.length).toBe(4);
      for (const id of deviceIdsOf(calls)) {
        expect(id).toMatch(/^\d{16}$/);
        expect(id).not.toBe("1580244703019");
      }
      // 同账号本轮内所有请求同一个派生值（status/claim 口径必须一致）。
      expect(new Set(deviceIdsOf(calls)).size).toBe(1);
    });

    it("开关开启且值非 \"1\"（null/空串）→ 视为关闭", async () => {
      // 开关判定必须严格认 \"1\"：其它任何值（含未播种的空）都按关闭。
      for (const value of [null, ""]) {
        const { calls, fetch: fake } = checkinRecorder();
        const hooks = await resolveHooks(traePluginModule, {
          fetch: fake,
          settingOf: () => value,
        });
        const checkin = hooks.auth?.checkin as (
          getAuth: () => Promise<Record<string, unknown>>,
        ) => Promise<Record<string, unknown>>;
        await checkin(async () => ACCOUNT);
        for (const id of deviceIdsOf(calls)) {
          expect(id).toBe("1580244703019");
        }
      }
    });

    it("稳定：同账号两次签到派生出同一个设备号（不随机漂移）", async () => {
      const { calls, fetch: fake } = checkinRecorder();
      const hooks = await resolveHooks(traePluginModule, { fetch: fake, settingOf: () => "1" });
      const checkin = hooks.auth?.checkin as (
        getAuth: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>;
      await checkin(async () => ACCOUNT);
      await checkin(async () => ACCOUNT);
      const ids = new Set(deviceIdsOf(calls));
      expect(ids.size).toBe(1);
      expect([...ids][0]).toMatch(/^\d{16}$/);
    });

    it("互异：同机两个账号派生出不同设备号（各自都能领）", async () => {
      const { calls, fetch: fake } = checkinRecorder();
      const hooks = await resolveHooks(traePluginModule, { fetch: fake, settingOf: () => "1" });
      const checkin = hooks.auth?.checkin as (
        getAuth: () => Promise<Record<string, unknown>>,
      ) => Promise<Record<string, unknown>>;
      await checkin(async () => ACCOUNT);
      await checkin(async () => ACCOUNT2);
      const ids = deviceIdsOf(calls);
      expect(ids.length).toBe(8);
      // 前四个 = 账号 1，后四个 = 账号 2：账号内一致、账号间互异。
      expect(new Set(ids.slice(0, 4)).size).toBe(1);
      expect(new Set(ids.slice(4)).size).toBe(1);
      expect(ids[0]).not.toBe(ids[4]);
    });

    it("开启时模型请求（loader）仍用真机指纹 —— 只有签到接口换号", async () => {
      // 派生只允许影响签到：上游对 chat 按真机指纹建有会话画像，换号只会
      // 平添风控面。这条锁死「loader 不受开关影响」。
      const { calls, fetch: fake } = recorder();
      const hooks = await resolveHooks(traePluginModule, { fetch: fake, settingOf: () => "1" });
      const pluginFetch = createPluginFetch({
        hooks,
        account: ACCOUNT,
        provider: { id: "trae" },
        providerId: "trae",
        sessionId: "sess-1",
      });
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
      expect(calls[0]!.headers["x-device-id"]).toBe("1580244703019");
    });
  });
});
