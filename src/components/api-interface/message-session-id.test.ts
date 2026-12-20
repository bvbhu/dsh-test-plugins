/**
 * Anthropic Messages 端点的会话号透传优先级（2026-12-19，与 chat 侧同批修复）。
 *
 * `/v1/messages` 与 `/v1/chat/completions` 共用同一套「本地端口这一跳显式带
 * `x-as-one-session-id`、读不到再回落 deriveSessionId」的口径；这里钉住
 * messages 侧也走同一优先级，避免两个端点行为分叉。
 */
import { describe, expect, it, vi } from "vitest";

import type {
  ChatCompletion,
  RequestDoneInfo,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

import { handleMessages } from "./message.js";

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

const BODY = {
  model: "logic-model",
  max_tokens: 1024,
  messages: [{ role: "user", content: "hi" }],
};

async function capture(
  headers: Record<string, string>,
  deriveSessionId: (b: unknown) => string | undefined,
): Promise<{ reqs: UpstreamRequest[]; dones: RequestDoneInfo[] }> {
  const captured = { reqs: [] as UpstreamRequest[], dones: [] as RequestDoneInfo[] };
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
  } as unknown as Parameters<typeof handleMessages>[2];

  await handleMessages(fakeReq(BODY, headers) as never, fakeRes() as never, deps);
  expect(captured.reqs).toHaveLength(1);
  return captured;
}

describe("messages 会话号：x-as-one-session-id 优先", () => {
  it("带头 ⇒ 优先采用，不走 deriveSessionId", async () => {
    const derive = vi.fn(() => "derived-from-body");
    const captured = await capture({ "x-as-one-session-id": "sid-from-port-hop" }, derive);

    expect(captured.reqs[0]?.extra?.session_id).toBe("sid-from-port-hop");
    expect(derive).not.toHaveBeenCalled();
    expect(captured.dones[0]?.session_id).toBe("sid-from-port-hop");
  });

  it("头缺失 ⇒ 回落 deriveSessionId", async () => {
    const captured = await capture({}, () => "derived-sid");

    expect(captured.reqs[0]?.extra?.session_id).toBe("derived-sid");
    expect(captured.dones[0]?.session_id).toBe("derived-sid");
  });

  it("内部端口转发头 ⇒ 跳过网关侧 requestDone", async () => {
    const captured = await capture({ "x-as-one-internal-forward": "1" }, () => "derived-sid");
    expect(captured.reqs).toHaveLength(1);
    expect(captured.dones).toHaveLength(0);
  });
});
