/**
 * 会话号在「本地端口这一跳」的透传优先级（2026-12-19 用户报「请求没归入会话」）。
 *
 * 背景：DSH 的请求经 adapter 走本地 4000 端口时，出站 body 由
 * `localPortBodyOf` 按白名单构造，**摘掉 session_id**，网关侧 deriveSessionId
 * 只能按内容哈希派生 `deepseek-flash:lnx-*` 派生会话（面板「-」分组）。
 * 修复：port-upstream 的 `headersOf` 把 `extra.session_id` 显式写成
 * `x-as-one-session-id`，网关侧优先采用该头，读不到再回落 deriveSessionId。
 *
 * 这里直接调 handler（不起 HTTP 服务器），把「头优先 / 缺失回落」钉死。
 */
import { describe, expect, it, vi } from "vitest";

import type {
  ChatCompletion,
  RequestDoneInfo,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

import { handleChatCompletions } from "./chat.js";

/** 最小 req 替身：`readJsonBody` 要可异步迭代，header 读取要 `headers`。 */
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

/** 最小 res 替身：非流式成功路径会 `sendJson`（writeHead + end）。 */
function fakeRes(): unknown {
  return {
    writableEnded: false,
    headersSent: false,
    writeHead: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
    once: () => undefined,
  };
}

const PAYLOAD: ChatCompletion = {
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 0,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
};

interface Captured {
  reqs: UpstreamRequest[];
  dones: RequestDoneInfo[];
}

/**
 * 调 handler 并返回它发往上游的请求 + 记下的请求日志条目。
 *
 * 上游替身**成功返回**（非流式），所以 handler 不会抛异常；两条路径
 * （成功出口 / 失败出口）都会记一条 done，我们只断言成功那条。
 */
async function capture(
  body: Record<string, unknown>,
  headers: Record<string, string>,
  deriveSessionId: ((b: unknown) => string | undefined) | undefined,
): Promise<Captured> {
  const captured: Captured = { reqs: [], dones: [] };
  const upstream: Upstream = {
    id: "fake",
    async complete(req: UpstreamRequest): Promise<ChatCompletion> {
      captured.reqs.push(req);
      return PAYLOAD;
    },
    async *stream() {
      throw new Error("stream not used in these tests");
    },
  } as unknown as Upstream;
  const deps = {
    resolveUpstream: () => upstream,
    getSetting: () => "0",
    deriveSessionId,
    logger: { warn: vi.fn(), error: vi.fn(), info: vi.fn() },
    onRequestDone: (info: RequestDoneInfo) => captured.dones.push(info),
  } as unknown as Parameters<typeof handleChatCompletions>[2];

  await handleChatCompletions(
    fakeReq(body, headers) as never,
    fakeRes() as never,
    deps,
  );
  expect(captured.reqs).toHaveLength(1);
  return captured;
}

describe("会话号：本地端口这一跳的 x-as-one-session-id 优先", () => {
  const body = {
    model: "logic-model",
    stream: false,
    messages: [{ role: "user", content: "hi" }],
  };

  it("带 x-as-one-session-id 头 ⇒ 优先采用，不走 deriveSessionId", async () => {
    const derive = vi.fn(() => "derived-from-body");
    const captured = await capture(body, { "x-as-one-session-id": "sid-from-port-hop" }, derive);

    expect(captured.reqs[0]?.extra?.session_id).toBe("sid-from-port-hop");
    expect(derive).not.toHaveBeenCalled();
    expect(captured.dones[0]?.session_id).toBe("sid-from-port-hop");
  });

  it("头缺失 ⇒ 回落 deriveSessionId（HTTP 直连入口行为不变）", async () => {
    const captured = await capture(body, {}, () => "derived-sid");

    expect(captured.reqs[0]?.extra?.session_id).toBe("derived-sid");
    expect(captured.dones[0]?.session_id).toBe("derived-sid");
  });

  it("头为空白字符串 ⇒ 视为没带，仍回落 deriveSessionId", async () => {
    const captured = await capture(body, { "x-as-one-session-id": "   " }, () => "derived-sid");

    expect(captured.reqs[0]?.extra?.session_id).toBe("derived-sid");
  });

  it("deriveSessionId 也没给 ⇒ 不写 session_id（保持旧行为）", async () => {
    const captured = await capture(body, {}, undefined);

    expect(captured.reqs[0]?.extra?.session_id).toBeUndefined();
    expect(captured.dones[0]?.session_id).toBeNull();
  });

  it("内部端口转发头 ⇒ 跳过网关侧 requestDone（adapter 侧仍负责记账）", async () => {
    const captured = await capture(body, { "x-as-one-internal-forward": "1" }, () => "derived-sid");
    expect(captured.reqs).toHaveLength(1);
    expect(captured.dones).toHaveLength(0);
  });
});
