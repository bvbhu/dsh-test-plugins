/**
 * `POST /v1/chat/completions` 的**失败出口**必须带上请求来源（2026-12-18 用户报）。
 *
 * 背景：bill（billion-context）的压缩摘要请求会落到 `openrouter/free` 等目标模型上。
 * 一旦撞上网关自己的「并发已满」503，请求在**首块之前**就失败 —— 而 `chat.ts` 的
 * 两条失败出口当时漏了 `...source`，于是明细日志里 `origin`/`purpose` 全落 null：
 * 明明来自 bill 的 compaction 请求，在面板/统计里却成了「来源不明」，
 * 无法按来源统计、也无法解释这批 503 是谁发的。
 *
 * 这里直接调 handler（不起 HTTP 服务器），把「失败也必须带来源」这条钉死。
 */
import { describe, expect, it, vi } from "vitest";

import { allBusyError } from "@as-one/core/src/gateway/http.js";
import type {
  ChatCompletion,
  RequestDoneInfo,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

import { handleChatCompletions } from "./chat.js";

/** 最小 req 替身：`readJsonBody` 要可异步迭代，`requestSourceOf` 要 `headers`。 */
function fakeReq(body: unknown, headers: Record<string, string>): unknown {
  const buf = Buffer.from(JSON.stringify(body), "utf8");
  return {
    aborted: false,
    headers,
    once: () => undefined,
    async *[Symbol.asyncIterator]() {
      yield buf;
    },
  };
}

/** 最小 res 替身：失败路径不会写响应，只需 `sendJson` 用得到的那几个方法。 */
function fakeRes(): unknown {
  return {
    writableEnded: false,
    writeHead: vi.fn(),
    end: vi.fn(),
    once: () => undefined,
  };
}

/** 直接抛 allBusyError 的上游替身（模拟网关拿不到并发租约）。 */
function busyUpstream(): Upstream {
  return {
    id: "busy",
    async complete(_req: UpstreamRequest): Promise<ChatCompletion> {
      throw allBusyError();
    },
    async *stream() {
      throw allBusyError();
    },
  } as unknown as Upstream;
}

/**
 * 调用 handler 并返回它记录的请求日志条目。
 *
 * `handleChatCompletions` 在失败时会把异常继续向上抛（由外层统一出口写响应），
 * 所以这里必须吞掉它 —— 我们要断言的是日志，不是 HTTP 状态码。
 */
async function captureDone(
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<RequestDoneInfo> {
  const captured: RequestDoneInfo[] = [];
  const deps = {
    resolveUpstream: () => busyUpstream(),
    getSetting: () => "0",
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    onRequestDone: (info: RequestDoneInfo) => captured.push(info),
  } as unknown as Parameters<typeof handleChatCompletions>[2];

  try {
    await handleChatCompletions(
      fakeReq(body, headers) as never,
      fakeRes() as never,
      deps,
    );
  } catch {
    /* 失败出口故意把异常抛给外层统一出口；这里只关心日志 */
  }
  expect(captured).toHaveLength(1);
  return captured[0]!;
}

describe("chat 失败出口:来源字段必须保留", () => {
  it("x-bili-plugin-purpose 头 + 并发已满 503 ⇒ 仍记 bill/compaction", async () => {
    const info = await captureDone(
      { model: "openrouter/openrouter/free", stream: false, messages: [{ role: "user", content: "hi" }] },
      { "x-bili-plugin-purpose": "compaction", "x-bili-plugin-conversation": "conv-9" },
    );
    // 失败本身：非 200、服务端未返回内容。
    expect(info.status).not.toBe(200);
    expect(info.ok).toBe(false);
    // 但来源必须如实记下来（这正是本次修复点）。
    expect(info.origin).toBe("bill");
    expect(info.purpose).toBe("compaction");
    expect(info.conversation).toBe("conv-9");
    expect(info.purpose_source).toBe("header");
  });

  it("流式请求首块前失败 ⇒ 同样带来源（流式失败分支独立于非流式）", async () => {
    const info = await captureDone(
      { model: "openrouter/openrouter/free", stream: true, messages: [{ role: "user", content: "hi" }] },
      { "x-bili-plugin-purpose": "compaction" },
    );
    expect(info.stream).toBe(true);
    expect(info.ok).toBe(false);
    expect(info.origin).toBe("bill");
    expect(info.purpose).toBe("compaction");
  });

  it("无 header 但正文含摘要特征串 ⇒ 失败出口保留 heuristic 判定依据", async () => {
    // 特征串必须是**最后一条** system/user 文本（chat.ts:159-165 只认最后一条，
    // 与「启发式不能误判」的口径一致；把摘要指令放在末尾才算命中）。
    const info = await captureDone(
      {
        model: "maas/spark-x2.6-4b",
        stream: false,
        messages: [
          { role: "user", content: "……长历史……" },
          { role: "system", content: "Write dense, scannable bullets under short headers." },
        ],
      },
      {},
    );
    expect(info.origin).toBe("bill");
    expect(info.purpose).toBe("compaction");
    // 启发式不能伪装成事实：来源必须标 heuristic。
    expect(info.purpose_source).toBe("heuristic");
  });

  it("普通直连请求失败 ⇒ origin=direct（不误判成 bill）", async () => {
    const info = await captureDone(
      { model: "hobby/model", stream: false, messages: [{ role: "user", content: "hi" }] },
      {},
    );
    expect(info.origin).toBe("direct");
    expect(info.purpose).toBeNull();
  });
});
