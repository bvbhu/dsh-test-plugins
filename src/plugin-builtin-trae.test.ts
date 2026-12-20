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

import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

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
  it("链路诊断默认关闭，启用时只输出脱敏诊断字段", async () => {
    const { fetch: fake } = recorder();
    const quietHooks = await resolveHooks(traePluginModule, { fetch: fake });
    const quietFetch = createPluginFetch({ hooks: quietHooks, account: ACCOUNT, provider: { id: "trae" }, providerId: "trae", sessionId: "sess-1" });
    await quietFetch("http://127.0.0.1:9/chat/completions", { method: "POST", body: JSON.stringify({ model: "m", messages: [], stream: true }) });
    // 不读流时不触发 body 诊断；headers/request-start 也不可见，因为默认关闭。
    const events: Array<Record<string, unknown>> = [];
    const hooks = await resolveHooks(traePluginModule, { fetch: fake, diagnosticLogger: (event: Record<string, unknown>) => events.push(event) });
    const pluginFetch = createPluginFetch({ hooks, account: ACCOUNT, provider: { id: "trae" }, providerId: "trae", sessionId: "sess-1" });
    const res = await pluginFetch("http://127.0.0.1:9/chat/completions", { method: "POST", headers: { authorization: "SECRET-HEADER" }, body: JSON.stringify({ model: "private-model", messages: [{ role: "user", content: "PRIVATE BODY" }], stream: true }) });
    await res.text();
    expect(events.map((event) => event["event"])).toContain("request-start");
    expect(events.map((event) => event["event"])).toContain("headers");
    expect(events.map((event) => event["event"])).toContain("first-body-chunk");
    expect(events.map((event) => event["event"])).toContain("first-sse-event");
    expect(events.map((event) => event["event"])).toContain("first-downstream-byte");
    const serialized = JSON.stringify(events);
    expect(serialized).not.toContain("SECRET-HEADER");
    expect(serialized).not.toContain("PRIVATE BODY");
    expect(serialized).not.toContain("private-model");
  });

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

  // 2026-12-20 首字节误杀回归：上游持续吐字节但这些字节翻译不出 chunk
  // （SSE 注释、未知 event 名、payload 形态变化）时，插件若一个下游字节都不写，
  // 网关首字节闸（响应头后 90s 按下游字节计时）会把活跃上游误判成死流 →
  // 504 + 15 分钟冷却。补测试钉住「下游字节进度镜像上游读到的字节」。
  describe("上游活跃但翻译为空时的字节镜像", () => {
    /** 回放固定上游体，返回插件流式响应全文（与原排队用例同口径）。 */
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
        body: JSON.stringify({ model: "deepseek-v4.1-flash", messages: [{ role: "user", content: "hi" }], stream: true }),
      });
      return res.text();
    }

    it("上游只发 : keep-alive 注释与未知 event 时，插件输出字节但网关解析不出 chunk", async () => {
      const sse = [
        `: keep-alive`,
        ``,
        `event: unrecognized_future_event`,
        `data: {"anything":1}`,
        ``,
        `event: unrecognized_future_event`,
        `data: {"anything":2}`,
        ``,
      ].join("\n");
      const text = await streamTextOf(sse);
      // 每轮 reader.read() 拿到字节、但没有翻译出 chunk 时补一条注释帧。
      const activeFrames = text.split("\n").filter((line) => line === ": trae upstream-active");
      expect(activeFrames.length).toBeGreaterThanOrEqual(1);
      const payloads = parseSseData(text).filter((p) => p["__done__"] !== true);
      // 没有真实 output 事件 ⇒ 注释帧被网关丢弃，最终只有 builder.finish() 的
      // 空 delta finish 块，没有任何用户可见内容 chunk。
      expect(payloads).toHaveLength(1);
      const choice = (payloads[0]!["choices"] as Array<Record<string, unknown>>)[0]!;
      expect(choice["delta"]).toEqual({});
      expect(choice["finish_reason"]).toBe("stop");
    });

    it("上游 body 永不返回字节：多次 pull 后插件输出仍为零字节（首字节闸必须生效）", async () => {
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
      const res = await pluginFetch("http://127.0.0.1:9/chat/completions", {
        method: "POST",
        body: JSON.stringify({ model: "m", messages: [], stream: true }),
      });
      const reader = res.body!.getReader();
      for (let i = 0; i < 3; i += 1) {
        const pending = new Promise<{ state: "pending" }>((resolve) => {
          setTimeout(() => resolve({ state: "pending" }), 0);
        });
        const settled = await Promise.race<{ state: "read"; r: unknown } | { state: "pending" }>([
          reader.read().then((r) => ({ state: "read" as const, r })),
          pending,
        ]);
        expect(settled.state).toBe("pending");
      }
      await reader.cancel();
    });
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

  // ── 登录方法（2026-12-20 用户定案：设备号在登录时确定，两条登录链路）──
  //
  // 链路 1「读取客户端登录态」：api 型，扫本机 Trae 桌面版 storage.json，把真机
  // device_id / machine_id 带进 metadata（多账号不猜，列出候选）。
  // 链路 2「独立发起授权」：oauth 型 method auto、opened:false；每次授权新生成
  // device_id(15 位)/machine_id(64 hex)/P-256 密钥对，本地回调握手后 AuthCode
  // 交换 + GetUserInfo，metadata 持久化设备字段。
  // 判据全部走临时目录 + 假 fetch + 本地回调，零真实网络。
  describe("登录方法：读取客户端登录态 + 独立发起授权", () => {
    type ConnectorMethods = Array<{
      type: string;
      label: string;
      prompts?: Array<Record<string, unknown>>;
      authorize: (inputs: Record<string, string>) => Promise<Record<string, unknown>> | Record<string, unknown>;
    }>;

    /** 在临时 root 下放一个明文 Trae CN storage.json（traeDesktopCandidates 的候选路径）。 */
    function writeStorage(root: string, cred: Record<string, unknown>, telemetry: Record<string, unknown>): void {
      const dir = join(root, "Trae CN", "User", "globalStorage");
      mkdirSync(dir, { recursive: true });
      const storage = {
        "iCubeAuthInfo://icube.cloudide": JSON.stringify(cred),
        telemetry,
      };
      writeFileSync(join(dir, "storage.json"), JSON.stringify(storage), "utf8");
    }

    function methodsOf(hooks: Awaited<ReturnType<typeof resolveHooks>>): ConnectorMethods {
      const methods = (hooks.auth as Record<string, unknown> | undefined)?.["methods"];
      return (Array.isArray(methods) ? methods : []) as ConnectorMethods;
    }

    it("方法元数据：两项（读取客户端登录态 api / 独立发起授权 oauth）", async () => {
      const hooks = await resolveHooks(traePluginModule, {});
      const methods = methodsOf(hooks);
      expect(methods).toHaveLength(2);
      const [client, oauth] = methods;
      expect(client!.type).toBe("api");
      expect(client!.label).toBe("读取客户端登录态");
      // 账号名可选提示（多账号时用户填，仅一个账号可留空）。
      const prompt = client!.prompts?.[0];
      expect(prompt?.["key"]).toBe("accountName");
      expect(prompt?.["type"]).toBe("text");
      expect(oauth!.type).toBe("oauth");
      expect(oauth!.label).toBe("独立发起授权");
      expect(typeof oauth!.authorize).toBe("function");
      // oauth+auto 型：callback 闭包在 authorize 结果里（宿主立刻调用等本地回调）。
      const opened = (await oauth!.authorize({})) as Record<string, unknown>;
      expect(typeof opened["callback"]).toBe("function");
      expect(opened["method"]).toBe("auto");
      expect(opened["opened"]).toBe(false);
      // 取消（abort）关掉本地回调服务，别把端口挂到超时。
      const cb = opened["callback"] as (code?: string, ctx?: { signal?: AbortSignal }) => Promise<Record<string, unknown>>;
      const aborted = await cb(undefined, { signal: AbortSignal.abort() }).catch((err) => ({
        type: "failed",
        error: err instanceof Error ? err.message : String(err),
      }));
      expect(aborted["type"]).toBe("failed");
    });

    it("读取客户端登录态：唯一账号 → 成功，metadata 带真机 device_id/machine_id，source=client", async () => {
      const root = mkdtempSync(join(tmpdir(), "as-one-trae-login-"));
      try {
        writeStorage(
          root,
          {
            token: "CLIENT-TOKEN-1",
            refreshToken: "CLIENT-REFRESH-1",
            userId: "933907710869817",
            host: "https://api.trae.cn",
            userRegion: "cn",
            account: { username: "bvbhu1118" },
          },
          { devDeviceId: "1580244703019", machineId: "m-abc-123" },
        );
        const hooks = await resolveHooks(traePluginModule, {
          fetch: (async () => {
            throw new Error("客户端登录态导入不应发网络请求");
          }) as unknown as typeof fetch,
          clientHome: root,
        });
        const client = methodsOf(hooks)[0]!;
        const result = await client.authorize({});
        expect(result["type"]).toBe("success");
        expect(result["access"]).toBe("CLIENT-TOKEN-1");
        expect(result["refresh"]).toBe("CLIENT-REFRESH-1");
        expect(result["uid"]).toBe("933907710869817");
        const metadata = result["metadata"] as Record<string, unknown>;
        // 真机设备号逐字来自客户端存储，不派生、不改写。
        expect(metadata["device_id"]).toBe("1580244703019");
        expect(metadata["machine_id"]).toBe("m-abc-123");
        expect(metadata["source"]).toBe("client");
        expect(metadata["username"] ?? "bvbhu1118").toBe("bvbhu1118");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("读取客户端登录态：多账号不猜 → 失败并列出候选；指定账号名后成功", async () => {
      const root = mkdtempSync(join(tmpdir(), "as-one-trae-login-"));
      try {
        writeStorage(
          root,
          {
            token: "CLIENT-TOKEN-1",
            userId: "933907710869817",
            host: "https://api.trae.cn",
            userRegion: "cn",
            account: { username: "bvbhu1118" },
          },
          { devDeviceId: "1580244703019" },
        );
        // 第二个账号：Trae（sg edition）的 storage，host 指国际域。
        const sgDir = join(root, "Trae", "User", "globalStorage");
        mkdirSync(sgDir, { recursive: true });
        writeFileSync(
          join(sgDir, "storage.json"),
          JSON.stringify({
            "iCubeAuthInfo://icube.cloudide": JSON.stringify({
              token: "CLIENT-TOKEN-2",
              userId: "933907710869818",
              host: "https://api.trae.ai",
              userRegion: "us",
              account: { username: "bvbhu7565" },
            }),
            telemetry: { devDeviceId: "1580244703020" },
          }),
          "utf8",
        );
        const hooks = await resolveHooks(traePluginModule, {
          fetch: (async () => {
            throw new Error("客户端登录态导入不应发网络请求");
          }) as unknown as typeof fetch,
          clientHome: root,
        });
        const client = methodsOf(hooks)[0]!;

        // 未指定账号：不猜，列出候选。
        const ambiguous = await client.authorize({});
        expect(ambiguous["type"]).toBe("failed");
        expect(String(ambiguous["error"])).toContain("请指定账号");
        const candidates = ambiguous["candidates"] as Array<Record<string, unknown>>;
        expect(candidates).toHaveLength(2);
        expect(candidates.map((c) => c["username"]).sort()).toEqual(["bvbhu1118", "bvbhu7565"]);
        expect(candidates.map((c) => c["uid"]).sort()).toEqual(["933907710869817", "933907710869818"]);

        // 指定账号名：精确命中该账号（设备号也是该账号真机号）。
        const picked = await client.authorize({ accountName: "bvbhu7565" });
        expect(picked["type"]).toBe("success");
        expect(picked["access"]).toBe("CLIENT-TOKEN-2");
        expect(picked["uid"]).toBe("933907710869818");
        const metadata = picked["metadata"] as Record<string, unknown>;
        expect(metadata["device_id"]).toBe("1580244703020");
        expect(metadata["source"]).toBe("client");

        // 指定不存在的账号：失败并带候选（不静默退回第一个）。
        const missing = await client.authorize({ accountName: "nobody" });
        expect(missing["type"]).toBe("failed");
        expect(String(missing["error"])).toContain("未找到客户端账号");
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("读取客户端登录态：本机没有登录态 → 失败并提示改用独立授权", async () => {
      const root = mkdtempSync(join(tmpdir(), "as-one-trae-login-empty-"));
      try {
        const hooks = await resolveHooks(traePluginModule, { clientHome: root });
        const result = await methodsOf(hooks)[0]!.authorize({});
        expect(result["type"]).toBe("failed");
        expect(String(result["error"])).toContain("没有发现 Trae 客户端登录态");
        expect(String(result["error"])).toContain("独立发起授权");
        expect(result["candidates"]).toEqual([]);
      } finally {
        rmSync(root, { recursive: true, force: true });
      }
    });

    it("独立发起授权：url 带全新设备身份，本地回调握手 → 交换 + GetUserInfo → metadata 含设备字段", async () => {
      const calls: RecordedCall[] = [];
      const fake = (async (input: unknown, init?: RequestInit) => {
        const headers: Record<string, string> = {};
        new Headers(init?.headers).forEach((value, key) => {
          headers[key] = value;
        });
        const url = String(input);
        calls.push({ url, headers, body: String(init?.body ?? "") });
        if (url.endsWith("/trae/api/v3/oauth/ExchangeToken")) {
          return new Response(
            JSON.stringify({
              Result: {
                AccessToken: "ACCESS-OAUTH-1",
                RefreshToken: "REFRESH-OAUTH-1",
                TokenExpireAt: 1799999999,
              },
            }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        if (url.endsWith("/cloudide/api/v3/trae/GetUserInfo")) {
          return new Response(
            JSON.stringify({ Result: { uid: "700000000000000001", nickname: "oau", enterpriseId: "ent-1" } }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        throw new Error(`独立授权假上游收到意外 URL: ${url}`);
      }) as unknown as typeof fetch;

      const hooks = await resolveHooks(traePluginModule, { fetch: fake, loginTimeoutMs: 5_000 });
      const oauth = methodsOf(hooks)[1]!;
      const opened = (await oauth.authorize({})) as Record<string, unknown>;
      // oauth 型：返回授权 URL + 回调闭包（不走 code，自动等待）。
      expect(typeof opened["url"]).toBe("string");
      expect(typeof opened["callback"]).toBe("function");
      expect(opened["method"]).toBe("auto");
      expect(opened["opened"]).toBe(false);
      const authUrl = new URL(String(opened["url"]));
      expect(`${authUrl.origin}${authUrl.pathname}`).toBe("https://www.trae.cn/authorization");
      const deviceId = authUrl.searchParams.get("device_id") ?? "";
      const machineId = authUrl.searchParams.get("machine_id") ?? "";
      expect(deviceId).toMatch(/^\d{15}$/);
      expect(machineId).toMatch(/^[0-9a-f]{64}$/);
      const callbackUrl = authUrl.searchParams.get("auth_callback_url") ?? "";
      expect(callbackUrl).toMatch(/^http:\/\/127\.0\.0\.1:\d+\/authorize$/);
      expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");
      expect(authUrl.searchParams.get("code_challenge")).toMatch(/^[A-Za-z0-9_-]{43}$/);

      // 浏览器回调（GET query，带 authCodeInfo）→ callback 闭包完成握手。
      const cbPromise = opened["callback"] as (
        code?: string,
        ctx?: { signal?: AbortSignal },
      ) => Promise<Record<string, unknown>>;
      const pending = cbPromise();
      // 等本地回调服务监听就绪（callbackUrl 已返回说明 server 已 listen）。
      const cbRes = await fetch(`${callbackUrl}?authCodeInfo=${encodeURIComponent(JSON.stringify({ AuthCode: "CODE-1" }))}`);
      expect(cbRes.status).toBe(200);
      const result = await pending;
      expect(result["type"]).toBe("success");
      expect(result["access"]).toBe("ACCESS-OAUTH-1");
      expect(result["refresh"]).toBe("REFRESH-OAUTH-1");
      expect(result["uid"]).toBe("700000000000000001");

      // 交换请求：AuthCode + CodeVerifier + DeviceInfo（含公钥 PEM + 同一设备号）。
      const exchangeCall = calls.find((c) => c.url.endsWith("/trae/api/v3/oauth/ExchangeToken"))!;
      expect(exchangeCall).toBeTruthy();
      const body = JSON.parse(exchangeCall.body) as Record<string, unknown>;
      expect(body["ClientID"]).toBe("en1oxy7wnw8j9n");
      expect(body["AuthCode"]).toBe("CODE-1");
      expect(String(body["CodeVerifier"]).length).toBeGreaterThanOrEqual(43);
      expect(body["IDEVersion"]).toBe("0.1.52");
      const deviceInfo = body["DeviceInfo"] as Record<string, unknown>;
      expect(deviceInfo["DeviceID"]).toBe(deviceId);
      expect(deviceInfo["MachineID"]).toBe(machineId);
      expect(deviceInfo["PlatformCode"]).toBe("SOLO_PC");
      expect(deviceInfo["DeviceType"]).toBe("PC");
      expect(deviceInfo["DeviceBrand"]).toBe("20Y5A002XX");
      expect(deviceInfo["DeviceModel"]).toBe("20Y5A002XX");
      expect(deviceInfo["OSVersion"]).toBe("Windows 10 Pro");
      expect(String(deviceInfo["DevicePublicKey"])).toContain("BEGIN PUBLIC KEY");
      // PKCE：challenge = base64url(sha256(verifier))。
      const challenge = createHash("sha256")
        .update(String(body["CodeVerifier"]))
        .digest("base64url");
      expect(authUrl.searchParams.get("code_challenge")).toBe(challenge);

      // GetUserInfo 带 X-Cloudide-Token。
      const userCall = calls.find((c) => c.url.endsWith("/cloudide/api/v3/trae/GetUserInfo"))!;
      expect(userCall).toBeTruthy();
      expect(userCall.headers["x-cloudide-token"]).toBe("ACCESS-OAUTH-1");

      // metadata 持久化设备字段（后续签到/刷新直接用）。
      const metadata = result["metadata"] as Record<string, unknown>;
      expect(metadata["device_id"]).toBe(deviceId);
      expect(metadata["machine_id"]).toBe(machineId);
      expect(metadata["device_name"]).toBeTruthy();
      expect(metadata["os_version"]).toBe("Windows 10 Pro");
      expect(metadata["device_brand"]).toBe("20Y5A002XX");
      expect(metadata["app_version"]).toBe("0.1.52");
      expect(metadata["edition"]).toBe("solo");
      expect(metadata["region"]).toBe("cn");
      expect(metadata["host"]).toBe("https://api.trae.cn");
      expect(metadata["user_id"]).toBe("700000000000000001");
      expect(metadata["uid"]).toBe("700000000000000001");
      expect(metadata["source"]).toBe("oauth");
      const keypair = metadata["device_keypair"] as Record<string, unknown>;
      expect(String(keypair["private_key_pem"])).toContain("BEGIN PRIVATE KEY");
      expect(String(keypair["public_key_pem"])).toContain("BEGIN PUBLIC KEY");
    });

    it("独立发起授权：两次授权各自生成不同 device_id / machine_id（不复用）", async () => {
      const hooks = await resolveHooks(traePluginModule, { fetch: recorder().fetch, loginTimeoutMs: 5_000 });
      const oauth = methodsOf(hooks)[1]!;
      const a = (await oauth.authorize({})) as Record<string, unknown>;
      const b = (await oauth.authorize({})) as Record<string, unknown>;
      const ua = new URL(String(a["url"]));
      const ub = new URL(String(b["url"]));
      expect(ua.searchParams.get("device_id")).not.toBe(ub.searchParams.get("device_id"));
      expect(ua.searchParams.get("machine_id")).not.toBe(ub.searchParams.get("machine_id"));
      expect(ua.searchParams.get("device_id")).toMatch(/^\d{15}$/);
      expect(ub.searchParams.get("device_id")).toMatch(/^\d{15}$/);
      expect(ua.searchParams.get("machine_id")).toMatch(/^[0-9a-f]{64}$/);
      expect(ub.searchParams.get("machine_id")).toMatch(/^[0-9a-f]{64}$/);
      // 清理：两个本地回调服务关闭，避免悬挂。
      const pa = (a["callback"] as (code?: string, ctx?: { signal?: AbortSignal }) => Promise<Record<string, unknown>>)(undefined, {
        signal: AbortSignal.abort(),
      }).catch(() => undefined);
      const pb = (b["callback"] as (code?: string, ctx?: { signal?: AbortSignal }) => Promise<Record<string, unknown>>)(undefined, {
        signal: AbortSignal.abort(),
      }).catch(() => undefined);
      await Promise.all([pa, pb]);
    });

    it("独立发起授权：回调超时 → callback 以失败结果返回（不伪成功）", async () => {
      const hooks = await resolveHooks(traePluginModule, {
        fetch: recorder().fetch,
        loginTimeoutMs: 80,
      });
      const oauth = methodsOf(hooks)[1]!;
      const opened = (await oauth.authorize({})) as Record<string, unknown>;
      const cb = opened["callback"] as (
        code?: string,
        ctx?: { signal?: AbortSignal },
      ) => Promise<Record<string, unknown>>;
      const result = await cb();
      expect(result["type"]).toBe("failed");
      expect(String(result["error"])).toContain("超时");
    });

    it("独立发起授权：上游交换失败 → callback 以失败结果返回（带原因）", async () => {
      const fake = (async (input: unknown, init?: RequestInit) => {
        const url = String(input);
        if (url.endsWith("/trae/api/v3/oauth/ExchangeToken")) {
          return new Response(JSON.stringify({ message: "auth code expired" }), {
            status: 403,
            headers: { "content-type": "application/json" },
          });
        }
        throw new Error(`意外 URL: ${url} ${String(init?.body ?? "")}`);
      }) as unknown as typeof fetch;
      const hooks = await resolveHooks(traePluginModule, { fetch: fake, loginTimeoutMs: 5_000 });
      const oauth = methodsOf(hooks)[1]!;
      const opened = (await oauth.authorize({})) as Record<string, unknown>;
      const cb = opened["callback"] as (
        code?: string,
        ctx?: { signal?: AbortSignal },
      ) => Promise<Record<string, unknown>>;
      // 显式传 AuthCode（等价回调直接到达），触发 403 终态。
      const result = await cb("CODE-REJECTED");
      expect(result["type"]).toBe("failed");
      expect(String(result["error"])).toContain("AuthCode 交换被拒绝");
      expect(String(result["error"])).toContain("403");
    });
  });
});
