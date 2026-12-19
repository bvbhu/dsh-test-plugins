/**
 * 4000 端口入口（`src/routes.ts` 的 `/v1/chat/completions` 与 `/v1/messages`）
 * 会话号：`x-as-one-session-id` 头优先，读不到回落 `sessionIdOf`。
 *
 * 背景（用户 2026-12-19 报「会话标题没识别」）：DSH 的请求经 adapter 走本地
 * 4000 端口时，出站 body 由 `localPortBodyOf` 按白名单构造，**摘掉 session_id**，
 * 而 4000 入口只从 body 派生会话号 → `auto:lnx-*` 派生串。DSH 的会话标题文件
 * 按**真实会话号**命名（`~/.dsh/storages/session_projcache/sessions/<id>.json`），
 * 派生串查不到文件 → `session_title = null` → 面板退化成短 id。
 *
 * 修复：入口优先读 port-upstream `headersOf` 显式带来的 `x-as-one-session-id`
 * 头（与 chat.ts/message.ts 共用 `sessionIdHeaderOf` 同一份判据），读不到再
 * 回落 `sessionIdOf(body, model)`（HTTP 直连入口行为不变）。
 *
 * 这里直接调 `buildGatewayRoutes` 装出的路由 handler（不起 HTTP 服务器、
 * 不建库），把「头优先 / 缺失回落 / 空白回落 / 落点一致」钉死。
 */
import { describe, expect, it, vi } from "vitest";

import { resetMissingKeyWarning } from "@as-one/core/src/gateway/auth.js";
import { sessionIdOf } from "@as-one/core/src/gateway/session.js";
import type {
  ChatCompletion,
  RequestDoneInfo,
  Upstream,
  UpstreamRequest,
} from "@as-one/core/src/gateway/types.js";

import { buildGatewayRoutes } from "./routes.js";
import type { AsOneRuntime } from "./setup.js";

const PAYLOAD: ChatCompletion = {
  id: "chatcmpl-test",
  object: "chat.completion",
  created: 0,
  model: "m",
  choices: [{ index: 0, message: { role: "assistant", content: "ok" }, finish_reason: "stop" }],
};

/** 最小 req 替身：`readJsonBody` 要可异步迭代，header 读取要 `headers`。 */
function fakeReq(body: unknown, headers: Record<string, string>): unknown {
  const buf = Buffer.from(JSON.stringify(body), "utf8");
  return {
    method: "POST",
    aborted: false,
    headers,
    once: () => undefined,
    async *[Symbol.asyncIterator]() {
      yield buf;
    },
  };
}

/** 最小 res 替身：非流式成功路径会 `writeHead` + `end`。 */
function fakeRes(): unknown {
  return {
    writableEnded: false,
    headersSent: false,
    statusCode: 200,
    writeHead: vi.fn().mockReturnThis(),
    end: vi.fn().mockReturnThis(),
    once: () => undefined,
  };
}

interface Captured {
  /** 发往上游的请求（`complete` 收到时的那份，含 `extra.session_id`）。 */
  reqs: UpstreamRequest[];
  /** onRequestDone 记下的请求日志条目。 */
  dones: RequestDoneInfo[];
}

/**
 * 装配一份最小 runtime + 成功上游替身（非流式），跑 `buildGatewayRoutes`
 * 装出的路由，返回它发往上游的请求与记下的请求日志。
 */
async function captureRoute(
  path: string,
  body: Record<string, unknown>,
  headers: Record<string, string>,
): Promise<Captured> {
  resetMissingKeyWarning();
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
  const rt = {
    keyProvider: { getKey: () => "", onMissingKeyWarning: vi.fn() },
    resolveUpstream: () => upstream,
    getSetting: () => null,
    onRequestDone: (info: RequestDoneInfo) => captured.dones.push(info),
  } as unknown as AsOneRuntime;

  const routes = buildGatewayRoutes(rt, {});
  const route = routes.find((r) => r.path === path);
  if (route === undefined) throw new Error(`路由未装配: ${path}`);
  await (route.handler as (req: unknown, res: unknown) => Promise<void>)(
    fakeReq(body, headers),
    fakeRes(),
  );
  expect(captured.reqs).toHaveLength(1);
  return captured;
}

/** chat 入站形状（OpenAI chat completions）。 */
const CHAT_BODY = {
  model: "logic-model",
  stream: false,
  messages: [{ role: "user", content: "整理dsh工具" }],
};

/** messages 入站形状（Anthropic Messages）。 */
const MESSAGES_BODY = {
  model: "logic-model",
  max_tokens: 64,
  messages: [{ role: "user", content: "整理dsh工具" }],
};

describe("4000 端口入口会话号：x-as-one-session-id 优先", () => {
  it("chat/completions 带头 ⇒ 用头里的真实会话号，且不退化成派生串", async () => {
    const captured = await captureRoute("/v1/chat/completions", CHAT_BODY, {
      "x-as-one-session-id": "session-13c9bf2f-real",
    });

    expect(captured.reqs[0]?.extra?.session_id).toBe("session-13c9bf2f-real");
    expect(captured.dones[0]?.session_id).toBe("session-13c9bf2f-real");
    // 派生串（旧行为）绝不能出现 —— 它正是查不到标题文件的那类值。
    expect(captured.reqs[0]?.extra?.session_id).not.toBe(sessionIdOf(CHAT_BODY, "logic-model"));
  });

  it("chat/completions 头缺失 ⇒ 回落 sessionIdOf（旧行为不变）", async () => {
    const captured = await captureRoute("/v1/chat/completions", CHAT_BODY, {});

    expect(captured.reqs[0]?.extra?.session_id).toBe(sessionIdOf(CHAT_BODY, "logic-model"));
    expect(captured.dones[0]?.session_id).toBe(sessionIdOf(CHAT_BODY, "logic-model"));
    // 回落值就是 `model:lnx-…` 派生形态（按逻辑模型隔离）。
    expect(captured.reqs[0]?.extra?.session_id).toMatch(/^logic-model:lnx-/);
  });

  it("chat/completions 头为空白 ⇒ 视为没带，仍回落 sessionIdOf", async () => {
    const captured = await captureRoute("/v1/chat/completions", CHAT_BODY, {
      "x-as-one-session-id": "   ",
    });

    expect(captured.reqs[0]?.extra?.session_id).toBe(sessionIdOf(CHAT_BODY, "logic-model"));
    expect(captured.dones[0]?.session_id).toBe(sessionIdOf(CHAT_BODY, "logic-model"));
  });

  it("messages 端点（4000 入口委托 message.ts）同样带头优先", async () => {
    const captured = await captureRoute("/v1/messages", MESSAGES_BODY, {
      "x-as-one-session-id": "session-13c9bf2f-real",
    });

    expect(captured.reqs[0]?.extra?.session_id).toBe("session-13c9bf2f-real");
    expect(captured.dones[0]?.session_id).toBe("session-13c9bf2f-real");
  });

  it("messages 端点头缺失 ⇒ 回落 deriveSessionId（旧行为不变）", async () => {
    const captured = await captureRoute("/v1/messages", MESSAGES_BODY, {});

    expect(captured.reqs[0]?.extra?.session_id).toBe(sessionIdOf(MESSAGES_BODY, "logic-model"));
    expect(captured.dones[0]?.session_id).toBe(sessionIdOf(MESSAGES_BODY, "logic-model"));
  });
});
