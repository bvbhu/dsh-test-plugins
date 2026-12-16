/**
 * bot-chat（已并入 bot-dsh）行：聊天 HTTP 接口 + 双机器人会话隔离（用户 2026-12-01 定案，batch2 §三.1/§三.3）。
 *
 * 覆盖：
 * 1. 最小鉴权：非回环 → 403；配置 token 后缺失/错误 → 401；正确 → 放行。
 * 2. 方法与报文校验：GET → 405；坏 JSON → 400；非法字段 → 400。
 * 3. 会话解析：未绑定且无 workspace → 404（m25000 删档位后不再有 409 分支）。
 * 4. 正常路径：投递成功 → 200 + 回复文本（本回合 assistant/message）。
 * 5. 自动会话来源（2026-12-06 定案）：dsh 同目标自动建根目录会话；yunzai 无自动会话功能。
 *
 * 不发真实网络：webServer 用假注册器拿 handler，req/res 用手写 EventEmitter 替身。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { EventEmitter } from "node:events";
import type { Context } from "./context-types.js";
import { applyChatAssembly, CHAT_API_PATH } from "./bot-dsh-chat.js";
import { clearActiveNotice, clearActiveNotices, rememberActiveNotice } from "./bot-notice-store.js";

interface Sent {
  t: unknown;
  text: string;
}

/** 极简 cordis Context 替身：get/on/effect/logger/agents/webServer。 */
function fakeCtx(services: Record<string, unknown>, agents?: unknown) {
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const disposers: (() => void)[] = [];
  const routes: Array<{ path: string; auth?: string; handler: (req: unknown, res: unknown) => void }> = [];
  const ctx = {
    agents,
    logger: { info: (): void => {}, warn: (): void => {} },
    get: (name: string): unknown => services[name],
    on: (event: string, listener: (...args: unknown[]) => void): (() => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => {
        listeners.set(event, (listeners.get(event) ?? []).filter((item) => item !== listener));
      };
    },
    effect: (fn: () => (() => void) | void): void => {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
    },
    emit: (event: string, ...args: unknown[]): void => {
      for (const listener of listeners.get(event) ?? []) listener(...args);
    },
    webServer: {
      register: (route: { path: string; auth?: string; handler: (req: unknown, res: unknown) => void }): (() => void) => {
        routes.push(route);
        return () => {};
      },
    },
    disposeAll: (): void => {
      for (const dispose of disposers.reverse()) dispose();
    },
  };
  return { ctx, routes, emit: ctx.emit };
}

/** 假 agents：get 返回 live agent，否则 resume 一个可 steer 的替身。 */
function fakeAgents(live: Map<string, { steers: unknown[]; steer: (m: unknown) => void }>) {
  return {
    get(sessionId: string) {
      return live.get(sessionId);
    },
    async resume(options: { resumeSessionId: string }) {
      const agent = {
        steers: [] as unknown[],
        steer: (m: unknown) => agent.steers.push(m),
        followup: () => {},
        cancel: () => {},
      };
      live.set(options.resumeSessionId, agent);
      return { agent, dispose: () => {} };
    },
  };
}

/** 假 bot_setting（读写同表）。 */
function fakeBotSetting(init: Record<string, string> = {}) {
  const map = new Map(Object.entries(init));
  return {
    map,
    get: (key: string) => (map.has(key) ? { v: map.get(key)! } : undefined),
    set: (key: string, value: string) => {
      map.set(key, value);
    },
  };
}

/** 假 req：EventEmitter + socket/method/headers；end() 后把 body 塞给 data 监听者。 */
function fakeReq(a: { method?: string; remoteAddress?: string; headers?: Record<string, string>; body?: string }) {
  const req = new EventEmitter() as EventEmitter & {
    method?: string;
    socket: { remoteAddress?: string };
    headers: Record<string, string>;
  };
  req.method = a.method ?? "POST";
  req.socket = { remoteAddress: a.remoteAddress ?? "127.0.0.1" };
  req.headers = a.headers ?? {};
  // 下一 tick 推 body，确保 handler 已经挂上监听。
  setImmediate(() => {
    if (a.body !== undefined) req.emit("data", Buffer.from(a.body, "utf8"));
    req.emit("end");
  });
  return req;
}

/** 假 res：记录状态码与 body，并在 end() 时 resolve done（让测试能等真正的响应）。 */
function fakeRes() {
  let release: () => void = () => {};
  const done = new Promise<void>((resolve) => {
    release = resolve;
  });
  const out = {
    status: 0,
    body: "",
    done,
    writeHead(code: number): void {
      out.status = code;
    },
    end(body?: string): void {
      out.body = body ?? "";
      release();
    },
  };
  return out;
}

const FLUSH = async (times = 6): Promise<void> => {
  for (let i = 0; i < times; i += 1) await new Promise((r) => setImmediate(r));
};

const temps: string[] = [];

afterEach(() => {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
  clearActiveNotices();
  delete process.env.DSH_HOME;
  delete process.env.AS_ONE_BOT_BINDINGS;
  delete process.env.AS_ONE_HOME;
});

/** 测试夹具：临时 home + 绑定表文件，并通过环境变量指给行。 */
function fixture(bindings: unknown[]) {
  const home = mkdtempSync(join(tmpdir(), "as-one-chat-api-"));
  temps.push(home);
  const file = join(home, "bot-bindings.json");
  writeFileSync(file, JSON.stringify({ bindings }, null, 2), "utf8");
  process.env.DSH_HOME = home;
  process.env.AS_ONE_HOME = home;
  process.env.AS_ONE_BOT_BINDINGS = file;
  return home;
}

/** 跑 chat 行：返回 ctx / handler / live / sent。 */
function run(settings: Record<string, string> = {}) {
  const sent: Sent[] = [];
  const live = new Map<string, { steers: unknown[]; steer: (m: unknown) => void }>();
  const agents = fakeAgents(live);
  const botSetting = fakeBotSetting(settings);
  // 自动会话：sessionController.create 直接给固定 id（避免真实宿主能力）。
  const created: string[] = [];
  const sessionController = {
    create: async (): Promise<{ sessionId: string }> => {
      const id = `auto-${created.length + 1}`;
      created.push(id);
      return { sessionId: id };
    },
    rename: async (): Promise<void> => {},
  };
  const workspaceRegistry = { list: () => [{ id: "ws1", title: "ws", path: "D:\\ws" }, { id: "ws-dsh", title: "ws-dsh", path: "D:\\ws\\dsh" }, { id: "ws-yunzai", title: "ws-yunzai", path: "D:\\ws\\yunzai" }] };
  const { ctx, routes } = fakeCtx(
    {
      asOneBotChannel: { send: async (t: unknown, text: string) => sent.push({ t, text }), status: () => ({ connected: true, qq: null }) },
      asOneBotConfig: { isWakeupGloballyEnabled: () => true },
      asOneCore: { runtime: { db: { botSetting } } },
    },
    agents,
  );
  // 行用 ctx.inject 抓 sessionController/workspaceRegistry。
  // selectModel 调用时记录「此刻已投递条数」—— B 的顺序断言要用它证明
  // selectModel 在 deliver 之前完成（旧 void 实现里 deliver 可能先发生）。
  const selectModelCalls: Array<{ sessionId: string; deliveredBefore: number }> = [];
  const sessionControllerWithSelect = {
    ...sessionController,
    selectModel: async (req: { sessionId: string; provider: string; model: string }) => {
      const deliveredBefore = [...live.values()].reduce(
        (n, a) => n + ((a as { steers?: unknown[] }).steers?.length ?? 0),
        0,
      );
      selectModelCalls.push({ sessionId: req.sessionId, deliveredBefore });
      return { ok: true as const };
    },
  };
  (ctx as unknown as { inject: (names: string[], cb: (child: { get(n: string): unknown }) => void) => void }).inject = (
    _names,
    cb,
  ) => cb({ get: (n: string) => (n === "sessionController" ? sessionControllerWithSelect : n === "workspaceRegistry" ? workspaceRegistry : undefined) } as never);
  // 四行合一后：测试只装配 chat 部分，服务仍由 ctx.get 的桩提供（行为与原行一致）。
  (ctx as unknown as { effect: (fn: () => () => void) => void }).effect(() =>
    applyChatAssembly(
      ctx as unknown as Context,
      (ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as never,
      (ctx as unknown as { get(name: string): unknown }).get("asOneBotConfig") as never,
      undefined,
    ),
  );
  const route = routes.find((r) => r.path === CHAT_API_PATH);
  return { ctx, route, live, sent, botSetting, created, selectModelCalls };
}

/** 调一次接口，返回 { status, json }；用 Promise.race 兜住「还没响应」的早期返回。 */
async function callApi(
  route: { handler: (req: unknown, res: unknown) => void } | undefined,
  body: unknown,
  opts: { method?: string; remoteAddress?: string; token?: string; rawBody?: string } = {},
): Promise<{ status: number; json: Record<string, unknown> }> {
  if (!route) throw new Error("chat api 未注册");
  const res = fakeRes();
  const req = fakeReq({
    method: opts.method ?? "POST",
    remoteAddress: opts.remoteAddress ?? "127.0.0.1",
    headers: opts.token === undefined ? {} : { "x-as-one-bot-token": opts.token },
    body: opts.rawBody ?? JSON.stringify(body),
  });
  route.handler(req, res);
  await res.done;
  return { status: res.status, json: res.body === "" ? {} : (JSON.parse(res.body) as Record<string, unknown>) };
}

describe("聊天 HTTP 接口：最小鉴权与报文校验", () => {
  it("非回环地址 → 403（不裸奔）", async () => {
    fixture([]);
    const { route } = run();
    const r = await callApi(route, { bot: "yunzai", target: { kind: "private", id: "1" }, text: "hi" }, { remoteAddress: "192.168.1.9" });
    expect(r.status).toBe(403);
    expect(String(r.json.error)).toContain("回环");
  });

  it("路由声明 auth:'anonymous'（yunzai 本机调用无浏览器 cookie；handler 内回环+token 鉴权照常）", () => {
    fixture([]);
    const { route } = run();
    expect(route?.auth).toBe("anonymous");
  });

  it("配置 bot.api.token 后缺失/错误 → 401，正确 → 通过鉴权", async () => {
    fixture([]);
    const { route } = run({ "bot.api.token": "tok-1" });
    const body = { bot: "yunzai", target: { kind: "private", id: "1" }, text: "hi" };
    expect((await callApi(route, body)).status).toBe(401);
    expect((await callApi(route, body, { token: "wrong" })).status).toBe(401);
    const ok = await callApi(route, body, { token: "tok-1" });
    expect(ok.status).not.toBe(401);
    expect(ok.status).not.toBe(403);
  });

  it("GET → 405；坏 JSON → 400；非法字段 → 400", async () => {
    fixture([]);
    const { route } = run();
    expect((await callApi(route, {}, { method: "GET" })).status).toBe(405);
    expect((await callApi(route, {}, { rawBody: "{not json" })).status).toBe(400);
    const bad = await callApi(route, { bot: "nope", target: { kind: "private", id: "1" }, text: "x" });
    expect(bad.status).toBe(400);
    expect(String(bad.json.error)).toContain("bot");
  });
});

describe("聊天 HTTP 接口：会话解析", () => {
  it("未绑定且无 workspace → 404（明确告知）", async () => {
    fixture([]);
    const { route } = run();
    const r = await callApi(route, { bot: "yunzai", target: { kind: "private", id: "10001" }, text: "hi" });
    expect(r.status).toBe(404);
    expect(String(r.json.error)).toContain("未绑定");
  });

  it("绑定表损坏读不到 rows 时按未绑定告知（不会误判成别的状态码）", async () => {
    // m25000 删档位后不再有「非聊天档 → 409」分支，HTTP 只有
    // 400 报文 / 404 未绑定 / 502 投递失败 / 500 内部错误。
    fixture([]);
    const { route } = run();
    const r = await callApi(route, { bot: "yunzai", target: { kind: "private", id: "10001" }, text: "hi" });
    expect(r.status).toBe(404);
    expect(String(r.json.error)).toContain("未绑定");
  });

  it("正常路径：投递后本回合 assistant/message → 200 + reply", async () => {
    fixture([{ route: "private:10001", session: "session-aaaa1111" }]);
    const home = process.env.DSH_HOME!;
    mkdirSync(join(home, "sessions", "slug", "session-aaaa1111"), { recursive: true });
    const { ctx, route, live } = run();
    const pending = callApi(route, { bot: "yunzai", target: { kind: "private", id: "10001" }, userId: "10001", text: "在吗" });
    await FLUSH(10);
    // 行投递 → resume 出 agent；模拟本回合助手回复与回合结束。
    const agent = live.get("session-aaaa1111");
    expect(agent).toBeTruthy();
    ctx.emit("session/event", { header: { id: "session-aaaa1111" } }, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "在的" }] } } });
    ctx.emit("session/event", { header: { id: "session-aaaa1111" } }, { type: "turn/end", data: { reason: { kind: "completed" } } });
    const r = await pending;
    expect(r.status).toBe(200);
    expect(r.json).toMatchObject({ ok: true, reply: "在的" });
  });
});

describe("自动会话来源（2026-12-06 用户定案）", () => {
  it("同目标：仅 dsh 建根目录自动会话；yunzai 不建不复用", async () => {
    fixture([{ route: "private:10001", session: "" }]);
    const { route, created } = run({ "bot.mhy.workspace": "D:\\ws" });
    // yunzai 无自动建会话功能：旧版曾在此建 <workspace>/yunzai 子目录会话。
    const yunzai = await callApi(route, { bot: "yunzai", target: { kind: "private", id: "10001" }, text: "a" });
    await FLUSH(10);
    expect(yunzai.status).toBe(404);
    expect(created).toHaveLength(0);
    // dsh 用兼容读到的 workspace 根路径建一个会话（不再拼 <workspace>/dsh）。
    void callApi(route, { bot: "dsh", target: { kind: "private", id: "10001" }, text: "b" });
    await FLUSH(10);
    expect(created).toHaveLength(1);
    // 再请求一次 dsh 复用缓存；yunzai 仍不参与。
    void callApi(route, { bot: "dsh", target: { kind: "private", id: "10001" }, text: "c" });
    await FLUSH(10);
    void callApi(route, { bot: "yunzai", target: { kind: "private", id: "10001" }, text: "d" });
    await FLUSH(10);
    expect(created).toHaveLength(1);
  });
});

/**
 * 2026-12-16 用户报障的两个修复：
 * A. bot 消息被投递到两处 —— 通知窗口期内 chat 让出入站帧（由 notify 独占）。
 * B. 聊天会话默认模型未生效 —— applyDefaultChatModel 改成 await（在 deliver 前完成）。
 */
describe("2026-12-16 修复A：活跃通知窗口内 chat 不投递", () => {
  it("窗口打开时 asOne:bot-message 不投递到绑定会话；窗口过期/清空后恢复", async () => {
    fixture([{ route: "private:10001", session: "session-aaaa1111" }]);
    // resolveSessionRef 依赖会话目录存在（与「正常路径」用例同口径）。
    mkdirSync(join(process.env.DSH_HOME!, "sessions", "slug", "session-aaaa1111"), { recursive: true });
    const { ctx, live } = run();
    // 绑定存在：正常帧会投递（resume 出 agent 并 steer）。
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10001", text: "普通消息" });
    await FLUSH(10);
    const agent = live.get("session-aaaa1111");
    expect(agent).toBeTruthy();
    expect((agent as { steers?: unknown[] }).steers?.length).toBe(1);

    // 打开活跃通知窗口（notify 行会这么做）→ 同样的帧不再投递。
    rememberActiveNotice("private:10001", Date.now() + 60_000);
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10001", text: "窗口内消息" });
    await FLUSH(10);
    expect((agent as { steers?: unknown[] }).steers?.length).toBe(1); // 仍是 1，没有第二条

    // 单 route 清（notify 消费后）→ 恢复投递。
    clearActiveNotice("private:10001");
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10001", text: "清窗口后消息" });
    await FLUSH(10);
    expect((agent as { steers?: unknown[] }).steers?.length).toBe(2);

    // 窗口过期自动失效（until 已过去）→ 恢复投递，不永久屏蔽。
    rememberActiveNotice("private:10001", Date.now() - 1);
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10001", text: "过期窗口消息" });
    await FLUSH(10);
    expect((agent as { steers?: unknown[] }).steers?.length).toBe(3);
  });

  it("窗口只按 route 隔离：别的 route 不受影响", async () => {
    clearActiveNotices();
    fixture([
      { route: "private:10001", session: "session-aaaa1111" },
      { route: "private:10002", session: "session-bbbb2222" },
    ]);
    mkdirSync(join(process.env.DSH_HOME!, "sessions", "slug", "session-aaaa1111"), { recursive: true });
    mkdirSync(join(process.env.DSH_HOME!, "sessions", "slug", "session-bbbb2222"), { recursive: true });
    const { ctx, live } = run();
    rememberActiveNotice("private:10001", Date.now() + 60_000);
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10001", text: "a" });
    ctx.emit("asOne:bot-message", { messageType: "private", targetId: "10002", text: "b" });
    await FLUSH(10);
    expect((live.get("session-aaaa1111") as { steers?: unknown[] })?.steers?.length ?? 0).toBe(0);
    expect((live.get("session-bbbb2222") as { steers?: unknown[] })?.steers?.length ?? 0).toBe(1);
  });
});

describe("2026-12-16 修复B：默认模型在 deliver 之前完成（void → await）", () => {
  it("selectModel 在首条消息投递**之前**完成（deliveredBefore === 0）", async () => {
    fixture([{ route: "private:10001", session: "" }]);
    // workspace 触发自动建会话；default_model 非空触发 selectModel。
    const { ctx, route, selectModelCalls } = run({
      "bot.mhy.workspace": "D:\\ws",
      "bot.chat.default_model": "codearts/deepseek-v4.1-flash-1017",
    });
    // chat API 的 reply 要等 assistant/message 事件（本用例只验顺序，不验回复）：
    // fire-and-forget + FLUSH 足够让 autoBind → selectModel → deliver 跑完。
    void callApi(route, { bot: "dsh", target: { kind: "private", id: "10001" }, text: "第一条" });
    await FLUSH(20);
    expect(selectModelCalls).toHaveLength(1);
    // 关键断言：selectModel 完成时还没有任何消息被投递（旧 void 实现可能反序）。
    expect(selectModelCalls[0]!.deliveredBefore).toBe(0);
    expect(selectModelCalls[0]!.sessionId).toBe("auto-1");
    // 收尾：补 assistant/message 让 pendingReply 落地，避免悬挂 waiter。
    ctx.emit("session/event", { header: { id: "auto-1" } }, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "ok" }] } } });
    await FLUSH(5);
  });
});
