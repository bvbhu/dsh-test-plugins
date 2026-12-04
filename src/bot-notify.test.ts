/**
 * bot-notify 完成通知判定单测：只测纯判定函数（shouldSkipCompletionForSubagents），
 * 覆盖用户 m01818 定案的「两边都跳过」——子代理会话自身 + 父会话还有在跑子代理。
 * 余下的 qq-* 前缀与排队判定沿用行内既有逻辑（queuedInputCountOf 私有，按行内
 * 观察点验证其语义不变）。
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidateBindingsCache } from "./bot-bindings.js";
import { shouldSkipCompletionForSubagents } from "./bot-notify-row.js";

/** 通知目标夹具（用户 m11906：官方 bot 只认 openid；纯数字 QQ号无映射会被跳过）。 */
const OWNER_OPENID = "owner-openid-aaa";
const OPENID_PRIVATE = "owner-openid-aaa";
const OPENID_GROUP = "group-openid-ggg";
const OPENID_OTHER = "stranger-openid-zzz";

/** 用户 2026-11-29 定案：owner 通知也要 owner 在 bot-bindings.json 有绑定才发。
 *  两个夹具都临时写一份绑定表并通过 AS_ONE_BOT_BINDINGS 指给行，收尾清缓存。 */
const notifyTemps: string[] = [];
afterEach(() => {
	for (const dir of notifyTemps.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env.AS_ONE_BOT_BINDINGS;
	invalidateBindingsCache();
});
function pointBindingsAt(routes: Array<{ route: string; session: string }>): void {
	const home = mkdtempSync(join(tmpdir(), "as-one-notify-"));
	notifyTemps.push(home);
	const file = join(home, "bot-bindings.json");
	writeFileSync(
		file,
		JSON.stringify({
			bindings: routes.map((r) => ({ route: r.route, session: r.session, wakeWords: [], schedule: null })),
		}),
		"utf8",
	);
	process.env.AS_ONE_BOT_BINDINGS = file;
	invalidateBindingsCache();
}

/** 会话夹具：header 可任意覆盖（origin / parentSession / id）。 */
function session(header: Record<string, unknown> = {}) {
  return { header: { id: "session-a", ...header } };
}

describe("bot-notify 完成通知的子代理跳过判定", () => {
  it("子代理会话自身完成 → 跳过", () => {
    expect(
      shouldSkipCompletionForSubagents(session({ origin: "subagent" }), new Set(), new Map()),
    ).toBe(true);
  });

  it("父会话还有归属它的子代理在跑 → 跳过（按完成会话自身 id 查映射）", () => {
    const children = new Map([["session-a", new Set(["child-1"])]]);
    expect(
      shouldSkipCompletionForSubagents(session(), new Set(["child-1"]), children),
    ).toBe(true);
  });

  it("父会话的子代理已全部不在跑 → 不跳过", () => {
    const children = new Map([["session-a", new Set(["child-1"])]]);
    expect(
      shouldSkipCompletionForSubagents(session(), new Set(), children),
    ).toBe(false);
  });

  it("普通会话（无 origin / 无 parent）→ 不跳过", () => {
    expect(shouldSkipCompletionForSubagents(session(), new Set(["child-1"]), new Map())).toBe(false);
  });

  it("完成会话 id 在 parent→children 映射里缺失 → 不跳过", () => {
    expect(
      shouldSkipCompletionForSubagents(
        session({ id: "other-session" }),
        new Set(["child-1"]),
        new Map([["session-a", new Set(["child-1"])]]),
      ),
    ).toBe(false);
  });

  it("qq- 前缀会话：判定函数不管它（由行内 sessionId.startsWith 处理）", () => {
    expect(
      shouldSkipCompletionForSubagents(session({ id: "qq-123" }), new Set(), new Map()),
    ).toBe(false);
  });
});

/** 集成夹具：只实现 bot-notify apply 用到的 ctx 面（get/on/effect/webServer/logger）。 */
function fixture(
  subagentSessions: Set<string> = new Set(),
  inbox?: { nextTurn?: unknown[]; nextStep?: unknown[] },
  botSetting?: Record<string, string>,
  /** task-109：额外绑定路由（如群路由，用于验证「群不参与推送」）。 */
  extraRoutes: Array<{ route: string; session: string }> = [],
) {
  // 缺省 owner 绑定：让 sendOwner 的 bindings 门控放行；额外路由按需追加。
  pointBindingsAt([
    { route: `private:${OWNER_OPENID}`, session: "session-a" },
    ...extraRoutes,
  ]);
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const sent: string[] = [];
  /** task-102 H：完成推送的总结图片目标（只记目标，不记字节）。 */
  const images: unknown[] = [];
  // 行内 queuedInputCountOf 拿不到 inbox 会返回 undefined（保守跳过），
  // 所以正常完成的夹具必须给一个空队列的 agent，才能走到发送分支。
  const agent = { inbox: inbox ?? { nextTurn: [], nextStep: [] } };
  const services: Record<string, unknown> = {
    asOneBotChannel: {
      send: (_target: unknown, text: string) => {
        sent.push(text);
        return Promise.resolve();
      },
      // task-102 H：会话完成会把总结图片直接推到绑定目标（renderMarkdownPages + sendImage）。
      // 夹具给一个假实现，避免「通道未就绪」把完成通知变成「推送失败」文案。
      sendImage: (_target: unknown, _png: Uint8Array) => {
        images.push(_target);
        return Promise.resolve({ messageId: "img-1" });
      },
    },
    asOneBotConfig: { isWakeupGloballyEnabled: () => true, notifyTargets: () => [{ kind: "private", id: OWNER_OPENID }] },
    asOneCore: {
      subagentSessions,
      runtime: {
        db: {
          botSetting: {
            get: (key: string) => ({ v: botSetting?.[key] ?? null }),
          },
        },
      },
    },
    agents: { get: () => (agent ? { agent } : undefined) },
  };
  const routes = new Map<string, (req: unknown, res: unknown) => void>();
  /** task-109：捕获 logger 输出（群路由跳过只记一次日志，断言「只记一次」）。 */
  const logs: string[] = [];
  const ctx = {
    agents: services.agents,
    get: (name: string): unknown => services[name],
    on: (event: string, listener: (...args: unknown[]) => void): (() => void) => {
      listeners.set(event, [...(listeners.get(event) ?? []), listener]);
      return () => listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== listener));
    },
    effect: (fn: () => (() => void) | void): void => {
      const dispose = fn();
      if (typeof dispose === "function") disposers.push(dispose);
    },
    webServer: {
      register: (route: { path: string; handler: (req: unknown, res: unknown) => void }): (() => void) => {
        routes.set(route.path, route.handler);
        return () => {};
      },
    },
    logger: {
      warn: (...args: unknown[]): void => {
        logs.push(`warn: ${args.map((a) => String(a)).join(" ")}`);
      },
      info: (...args: unknown[]): void => {
        logs.push(`info: ${args.map((a) => String(a)).join(" ")}`);
      },
    },
  };
  const disposers: (() => void)[] = [];
  function emitSession(s: unknown, ev: unknown): void {
    for (const fn of listeners.get("session/event") ?? []) fn(s, ev);
  }
  function emitAgent(event: string, payload: unknown): void {
    for (const fn of listeners.get(event) ?? []) fn(payload);
  }
  /** 打 /as-one/chime/poll，回本轮队列里的音效 URL 数组。 */
  function chimePoll(): string[] {
    let body = "";
    const res = {
      writeHead: (): void => {},
      end: (text: string): void => {
        body = text;
      },
    };
    routes.get("/as-one/chime/poll")?.(undefined, res);
    const parsed = JSON.parse(body) as { sounds?: unknown };
    return Array.isArray(parsed.sounds)
      ? parsed.sounds.map((s) => String((s as { url?: string }).url ?? s))
      : [];
  }
  /** 模拟 bot-channel 帧到达（行内订阅 asOne:bot-message，与 bot-chat 同事件）。 */
  function emitFrame(kind: "private" | "group", targetId: string, text: string): void {
    for (const fn of listeners.get("asOne:bot-message") ?? []) fn({ messageType: kind, targetId, text });
  }
  /**
   * 打一条已注册的 webServer 路由并等它 end 完，返回解析后的 JSON。
   * 指令面板的 sync 路由是 async handler（void 包裹），必须等 res.end 而不是同步断言。
   */
  function callRoute(path: string): Promise<Record<string, unknown>> {
    return new Promise((resolve, reject) => {
      const handler = routes.get(path);
      if (!handler) {
        reject(new Error(`route not registered: ${path}`));
        return;
      }
      const res = {
        statusCode: 0,
        writeHead: (): void => {},
        end: (text: string): void => {
          try {
            resolve(JSON.parse(text) as Record<string, unknown>);
          } catch (err) {
            reject(err as Error);
          }
        },
      };
      handler(undefined, res);
    });
  }
  return {
    ctx,
    sent,
    images,
    logs,
    services,
    emitSession,
    emitAgent,
    emitFrame,
    chimePoll,
    callRoute,
    dispose: () => disposers.forEach((fn) => fn()),
  };
}

describe("bot-notify 完成通知的发送门控（集成）", () => {
  it("正常完成 → 发送完成通知", async () => {
    const f = fixture();
    const { apply } = await import("./bot-notify-row.js");
    apply(f.ctx as never);
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("✅ 会话完成");
  });

  it("qq- 前缀会话 → 不发送", async () => {
    const f = fixture();
    const { apply } = await import("./bot-notify-row.js");
    apply(f.ctx as never);
    f.emitSession({ header: { id: "qq-123" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
  });

  it("排队消息 >0 → 不发送", async () => {
    const f = fixture(new Set(), { nextTurn: [{ text: "followup" }] });
    const { apply } = await import("./bot-notify-row.js");
    apply(f.ctx as never);
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
  });

  it("子代理会话自身完成 → 不发送", async () => {
    const f = fixture();
    const { apply } = await import("./bot-notify-row.js");
    apply(f.ctx as never);
    f.emitSession(
      { header: { id: "child-1", origin: "subagent", parentSession: "session-a" } },
      { type: "turn/end", data: {} },
    );
    expect(f.sent).toHaveLength(0);
  });

  it("父会话还有在跑子代理 → 不发送；子代理 dispose 后恢复发送", async () => {
    const running = new Set(["child-1"]);
    const f = fixture(running);
    const { apply } = await import("./bot-notify-row.js");
    apply(f.ctx as never);
    f.emitAgent("agent/created", {
      agent: { id: "child-1", session: { header: { origin: "subagent", parentSession: "session-a" } } },
    });
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
    f.emitAgent("agent/disposed", { agent: { id: "child-1" } });
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(1);
  });
});

describe("bot-notify 通知回话的消息形状（2026-11-30 缺陷修复）", () => {
	/**
	 * 宿主 adoptSessionEvent 对 user/message 事件的断言口径（从宿主源码核对）：
	 * data.id 非空 string、data.role === "user"、source.kind 非空、content 是数组。
	 * 旧实现只给 content + source，注入即抛 "session event lacks an identified
	 * message"，会话被写坏 —— 这里按同一口径断言修复后的投递形状。
	 */
	/** 替身 agents：get 返回带 steer 捕获的 agent（inbox 为空让完成通知放行）。 */
	function steerFixture() {
		const steered: unknown[] = [];
		const f = fixture();
		f.ctx.agents = {
			get: () => ({
				agent: {
					inbox: { nextTurn: [], nextStep: [] },
					steer: (m: unknown) => steered.push(m),
					followup: () => {},
				},
			}),
		};
		return { f, steered };
	}

	it("回复通知转进会话 → steer 的是带 id/role/source 的完整用户消息", async () => {
		const { f, steered } = steerFixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1); // 完成通知已发，进入等待窗口
		f.emitFrame("private", OWNER_OPENID, "帮我加个功能");
		expect(steered).toHaveLength(1);
		const msg = steered[0] as {
			id?: unknown;
			role?: unknown;
			content?: unknown;
			source?: { kind?: unknown };
		};
		// adoptSessionEvent 的四条硬断言。
		expect(typeof msg.id === "string" && msg.id !== "").toBe(true);
		expect(msg.role).toBe("user");
		expect(msg.source).toEqual({ kind: "user" });
		expect(Array.isArray(msg.content)).toBe(true);
		expect(msg.content).toEqual([{ type: "text", text: "帮我加个功能" }]);
	});

	it("无字回复（≤1 字符）走总结分支，不投递会话", async () => {
		const { f, steered } = steerFixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OWNER_OPENID, "好");
		expect(steered).toHaveLength(0);
		expect(f.sent).toHaveLength(2); // 通知 + 总结
		expect(f.sent[1]).toContain("会话");
	});
});

/** 用户 m08493 定案：通知目标可配置多项（含群聊）。给一组路由写绑定表。
 *  绑定的会话用 session-a：与下面 emitSession 的会话一致，回复才会命中窗口。 */
function pointBindingsAtRoutes(routes: { kind: "private" | "group"; id: string }[]): void {
	const home = mkdtempSync(join(tmpdir(), "as-one-notify-"));
	notifyTemps.push(home);
	const file = join(home, "bot-bindings.json");
	writeFileSync(
		file,
		JSON.stringify({
			bindings: routes.map((r) => ({ route: `${r.kind}:${r.id}`, session: "session-a", mode: "chat" })),
		}),
		"utf8",
	);
	process.env.AS_ONE_BOT_BINDINGS = file;
	invalidateBindingsCache();
}

describe("bot-notify 通知目标可配置（bot.notify.targets，用户 m08493：多项 + 群聊）", () => {
	function notifyFixture(
		targets?: { kind: "private" | "group"; id: string }[],
		/** 绑定表指向的路由（默认与 targets 一致；传别的路由可造「无绑定」场景）。 */
		bindAt?: { kind: "private" | "group"; id: string }[],
		/** bot_setting 覆盖（如 bot.notify.openids 的 QQ号→openid 映射）。 */
		settings: Record<string, string> = {},
	) {
		const routes = targets ?? [{ kind: "private", id: OPENID_PRIVATE }];
		pointBindingsAtRoutes(bindAt ?? routes); // sendOwner 的 bindings 门控放行这些路由
		const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
		const sent: { target: unknown; text: string }[] = [];
		const agent = { inbox: { nextTurn: [], nextStep: [] } };
		const services: Record<string, unknown> = {
			asOneBotChannel: {
				send: (target: unknown, text: string) => {
					sent.push({ target, text });
					return Promise.resolve();
				},
			},
			asOneBotConfig: {
				isWakeupGloballyEnabled: () => true,
				...(targets ? { notifyTargets: () => targets } : {}),
			},
			asOneCore: {
				subagentSessions: new Set<string>(),
				runtime: { db: { botSetting: { get: (key: string) => ({ v: settings[key] ?? null }) } } },
			},
			agents: { get: () => ({ agent }) },
		};
		const disposers: (() => void)[] = [];
		const ctx = {
			agents: services.agents,
			get: (name: string): unknown => services[name],
			on: (event: string, listener: (...args: unknown[]) => void): (() => void) => {
				listeners.set(event, [...(listeners.get(event) ?? []), listener]);
				return () =>
					listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== listener));
			},
			effect: (fn: () => (() => void) | void): void => {
				const dispose = fn();
				if (typeof dispose === "function") disposers.push(dispose);
			},
			webServer: { register: () => () => {} },
			logger: { warn: (): void => {}, info: (): void => {} },
		};
		return {
			ctx,
			sent,
			emitSession(s: unknown, ev: unknown): void {
				for (const fn of listeners.get("session/event") ?? []) fn(s, ev);
			},
			/** 模拟 SL 入站帧（asOne:bot-message）：messageType/targetId/text。 */
			emitFrame(messageType: "private" | "group", targetId: string, text: string): void {
				for (const fn of listeners.get("asOne:bot-message") ?? []) {
					fn({ messageType, targetId, text });
				}
			},
			dispose(): void {
				disposers.forEach((fn) => fn());
			},
		};
	}

	it("显式 [] → 不发通知（用户删空即静默，parseNotifyTargets 既有语义）", async () => {
		const f = notifyFixture([]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(0);
	});

	it("openid 目标 → 完成通知私聊该 openid（用户 m11906：官方 bot 只认 openid）", async () => {
		const f = notifyFixture([{ kind: "private", id: OPENID_PRIVATE }]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("纯数字 QQ号无 openid 映射 → 跳过不发（不误发），只 warn 一次", async () => {
		const warn = vi.fn();
		const f = notifyFixture([{ kind: "private", id: "10001" }]);
		f.ctx.logger.warn = warn;
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(0);
		expect(warn.mock.calls.filter((c) => String(c[0]).includes("缺少 openid 映射"))).toHaveLength(1);
	});

	it("纯数字 QQ号 + bot.notify.openids 映射 → 发到映射后的 openid", async () => {
		const f = notifyFixture([{ kind: "private", id: "10001" }], undefined, {
			"bot.notify.openids": JSON.stringify({ "10001": OPENID_PRIVATE }),
		});
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("多目标（私聊 + 群聊）→ 只发私聊那条（用户 2026-12-04 定案：群不作为通知目标）", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		// 群主动消息被 QQ 平台拒（40034105），群路由不参与通知。
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("目标与绑定表都为空时仍按目标发送（用户 m11906 定案：删掉绑定硬门槛）", async () => {
		const f = notifyFixture([{ kind: "private", id: OPENID_OTHER }], []);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_OTHER });
	});

	it("等待窗口：回复须来自通知实际发出的路由（群路由不参与，群里回复不消费窗口）", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1); // 只发私聊（群不作为通知目标）
		// 来自无关私聊的回复：窗口仍在，但不消费、不回总结。
		f.emitFrame("private", "stranger-openid", "总结一下");
		expect(f.sent).toHaveLength(1);
		// 群里的回复：通知根本没发进群，窗口不该被群消息白白吃掉（2026-12-04 定案）。
		f.emitFrame("group", OPENID_GROUP, "好");
		expect(f.sent).toHaveLength(1);
		// 来自通知路由（私聊）的单字回复：消费窗口并回总结。
		f.emitFrame("private", OPENID_PRIVATE, "好");
		expect(f.sent).toHaveLength(2);
		expect(f.sent[1]!.text).toContain("会话");
	});
});

describe("bot-notify 反向控制：bindings 为空也能工作（用户 m11906，2026-12-01）", () => {
	/** 无绑定的夹具：点一份空绑定表，通知照发（openid 目标），回复靠窗口内路由识别。 */
	function unboundFixture(text = "助手最近的回复") {
		const home = mkdtempSync(join(tmpdir(), "as-one-notify-"));
		notifyTemps.push(home);
		const file = join(home, "bot-bindings.json");
		writeFileSync(file, JSON.stringify({ bindings: [] }), "utf8");
		process.env.AS_ONE_BOT_BINDINGS = file;
		invalidateBindingsCache();
		const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
		const sent: { target: unknown; text: string }[] = [];
		const steered: unknown[] = [];
		const agent = {
			inbox: { nextTurn: [], nextStep: [] },
			steer: (m: unknown) => steered.push(m),
			followup: () => {},
		};
		const services: Record<string, unknown> = {
			asOneBotChannel: {
				send: (target: unknown, t: string) => {
					sent.push({ target, text: t });
					return Promise.resolve();
				},
			},
			// 目标来自配置本身；无绑定不再阻止通知（用户 m11906 定案）。
			asOneBotConfig: {
				isWakeupGloballyEnabled: () => true,
				notifyTargets: () => [{ kind: "private" as const, id: OPENID_PRIVATE }],
			},
			asOneCore: { subagentSessions: new Set<string>() },
			agents: { get: () => ({ agent }) },
		};
		const ctx = {
			agents: services.agents,
			get: (name: string): unknown => services[name],
			on: (event: string, listener: (...args: unknown[]) => void): (() => void) => {
				listeners.set(event, [...(listeners.get(event) ?? []), listener]);
				return () => listeners.set(event, (listeners.get(event) ?? []).filter((fn) => fn !== listener));
			},
			effect: (fn: () => (() => void) | void): void => {
				fn();
			},
			webServer: { register: () => () => {} },
			logger: { warn: (): void => {}, info: (): void => {} },
		};
		return {
			ctx,
			sent,
			steered,
			emitSession(s: unknown, ev: unknown): void {
				for (const fn of listeners.get("session/event") ?? []) fn(s, ev);
			},
			emitFrame(msgType: "private" | "group", targetId: string, userId: string, t: string): void {
				for (const fn of listeners.get("asOne:bot-message") ?? []) {
					fn({ messageType: msgType, targetId, userId, text: t, atBot: msgType === "group" });
				}
			},
			/** 记录最近一条助手文本（回复「1」时回的应该是它）。 */
			emitAssistant(): void {
				for (const fn of listeners.get("session/event") ?? []) {
					fn({ header: { id: "session-a" } }, {
						type: "assistant/message",
						data: { message: { content: [{ type: "text", text }] } },
					});
				}
			},
		};
	}

	it("无绑定：完成通知仍发出（不再被 hasActiveBinding 硬门槛挡掉）", async () => {
		const f = unboundFixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.text).toContain("✅ 会话完成");
	});

	it("无绑定：同路由回「1」→ 回最近助手文本；不投递会话", async () => {
		const f = unboundFixture("这里是最近回复");
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitAssistant();
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "1");
		expect(f.steered).toHaveLength(0);
		expect(f.sent).toHaveLength(2);
		expect(f.sent[1]!.text).toContain("这里是最近回复");
	});

	it("无绑定：同路由回一段文字 → 投进会话（steer），带 id/role", async () => {
		const f = unboundFixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "继续把这个做完");
		expect(f.steered).toHaveLength(1);
		const msg = f.steered[0] as { id?: unknown; role?: unknown; content?: unknown };
		expect(typeof msg.id === "string" && msg.id !== "").toBe(true);
		expect(msg.role).toBe("user");
		expect(msg.content).toEqual([{ type: "text", text: "继续把这个做完" }]);
	});

	it("无绑定：别人（不同 openid）回复不消费窗口、不误投递", async () => {
		const f = unboundFixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", "stranger-openid", "stranger-openid", "1");
		expect(f.sent).toHaveLength(1);
		expect(f.steered).toHaveLength(0);
		// 主人随后回复仍然有效（窗口没被路人消费）。
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "1");
		expect(f.sent).toHaveLength(2);
	});

	it("有显式绑定且指向别的会话 → 绑定表优先，不投递到通知会话", async () => {
		const f = unboundFixture();
		// 绑定 private:<openid> → session-other（与通知的 session-a 不同）。
		const home = mkdtempSync(join(tmpdir(), "as-one-notify-"));
		notifyTemps.push(home);
		const file = join(home, "bot-bindings.json");
		writeFileSync(
			file,
			JSON.stringify({ bindings: [{ route: `private:${OPENID_PRIVATE}`, session: "session-other", mode: "chat" }] }),
			"utf8",
		);
		process.env.AS_ONE_BOT_BINDINGS = file;
		invalidateBindingsCache();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "继续");
		expect(f.steered).toHaveLength(0);
	});
});

describe("bot-notify 提示音可配置（bot.chime.*，用户 m07165 定案：内置名或外部路径）", () => {
	it("默认映射：完成 → 内置 done 资产、提问 → 内置 question 资产", async () => {
		const f = fixture(new Set(), undefined, {});
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, {
			type: "tool/call",
			data: { name: "ask_user_question" },
		});
		expect(f.chimePoll()).toEqual([
			"/as-one/chime/sounds/chime-done.mp3",
			"/as-one/chime/sounds/chime-question.mp3",
		]);
	});

	it("总开关 bot.chime.enabled=0 → 连音效也不发", async () => {
		const f = fixture(new Set(), undefined, { "bot.chime.enabled": "0" });
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, {
			type: "tool/call",
			data: { name: "ask_user_question" },
		});
		expect(f.chimePoll()).toEqual([]);
	});

	it("事件→音源映射可改：完成→ringtone（dsh-turn-music 叮铃铃）、提问→error", async () => {
		const f = fixture(new Set(), undefined, {
			"bot.chime.sound.done": "ringtone",
			"bot.chime.sound.question": "error",
		});
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, {
			type: "tool/call",
			data: { name: "ask_user_question" },
		});
		expect(f.chimePoll()).toEqual([
			"/as-one/chime/sounds/turn-music-ringtone.mp3",
			"/as-one/chime/sounds/chime-error.mp3",
		]);
	});

	it("外部文件路径 → host 半 external 路由代播（绝对路径 + 编码）", async () => {
		const f = fixture(new Set(), undefined, {
			"bot.chime.sound.done": "C:\\Users\\Administrator\\Music\\ring.mp3",
		});
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.chimePoll()).toEqual([
			"/as-one/chime/external?path=" + encodeURIComponent("C:\\Users\\Administrator\\Music\\ring.mp3"),
		]);
	});

	it("映射 none → 该事件静音，其余事件不受影响", async () => {
		const f = fixture(new Set(), undefined, { "bot.chime.sound.done": "none" });
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, {
			type: "tool/call",
			data: { name: "ask_user_question" },
		});
		expect(f.chimePoll()).toEqual(["/as-one/chime/sounds/chime-question.mp3"]);
	});

	it("配置写错（非内置名也非路径）→ 静音兜底，不吞其余事件", async () => {
		const f = fixture(new Set(), undefined, { "bot.chime.sound.done": "不存在的音效" });
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.chimePoll()).toEqual([]);
	});
});

/**
 * QQ 自定义菜单路由（task-102 G 项，用户 m25000 定案：**取代指令面板**）。
 *
 * 关键语义：GET 只读（绝不触发写接口），POST 才同步；开关关闭时 POST 直接拒绝；
 * 通道没有 syncBotMenu（旧实现）时降级成可读错误，不抛。
 */
describe("bot-notify 自定义菜单路由", () => {
	/** 让 asOneBotChannel 带上 syncBotMenu；返回它被调用的次数。 */
	function withMenuSync(f: ReturnType<typeof fixture>, result: unknown = { status: "updated", items: 3 }) {
		const calls: number[] = [];
		f.services.asOneBotChannel = {
			...(f.services.asOneBotChannel as Record<string, unknown>),
			syncBotMenu: () => {
				calls.push(1);
				return Promise.resolve(result);
			},
		};
		return calls;
	}

	it("GET /as-one/bot/commands → 只读状态：开关、指纹、自定义菜单项预览", async () => {
		const f = fixture();
		const calls = withMenuSync(f);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		const body = await f.callRoute("/as-one/bot/commands");
		expect(body.ok).toBe(true);
		expect(body.enabled).toBe(true);
		// task-102：入口从「指令面板元素」改为「三条固定自定义菜单项」。
		const items = body.items as Array<{ name: string }>;
		expect(items.map((i) => i.name)).toEqual(["会话列表", "总结", "接收通知"]);
		// 绑定表文件存在（pointBindingsAtOwner 刚写的）→ 指纹形如 mtime:size
		expect(String(body.fingerprint)).toMatch(/^\d+(\.\d+)?:?\d+$/);
		// 只读路由绝不触发同步
		expect(calls).toHaveLength(0);
	});

	it("POST /as-one/bot/commands/sync → 调一次 syncBotMenu 并回 results", async () => {
		const f = fixture();
		const calls = withMenuSync(f, { status: "updated", items: 3 });
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(true);
		expect(body.results).toEqual([{ status: "updated", items: 3 }]);
		expect(calls).toHaveLength(1);
	});

	it("开关关闭（bot.commandpanel.enabled=0）→ GET 显示 disabled，POST 拒绝且不同步", async () => {
		const f = fixture(new Set(), undefined, { "bot.commandpanel.enabled": "0" });
		const calls = withMenuSync(f);
		// 夹具的 config 是最小桩：补上真实开关读取，验证行内确实用它做闸
		f.services.asOneBotConfig = {
			...(f.services.asOneBotConfig as Record<string, unknown>),
			isCommandPanelEnabled: () => false,
		};
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		expect((await f.callRoute("/as-one/bot/commands")).enabled).toBe(false);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(false);
		expect(String(body.error)).toContain("关闭");
		expect(calls).toHaveLength(0);
	});

	it("通道不提供 syncBotMenu（旧实现）→ POST 降级成可读错误，不抛", async () => {
		const f = fixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(false);
		expect(String(body.error)).toContain("不支持");
	});

	it("两条路由在 dispose 时注销（不同路径各注册一次）", async () => {
		const f = fixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		expect(() => f.dispose()).not.toThrow();
	});
});

/**
 * task-102 H 项（用户 m25000 定案）：会话完成 → 直接把总结推到绑定目标。
 *
 * 语义：
 * - 「总结」走现有 md 图片管线（renderMarkdownPages），发的是图片不是文字；
 * - 只推给**有显式绑定**的路由（没绑定无处可推，不算错误）；
 * - 本轮没有助手正文 → 静默跳过（不是失败，不制造噪音）；
 * - 渲染/发送失败 → 必须回明确文案，不静默。
 */
describe("task-102 H：完成时直接推送总结图片", () => {
	it("有绑定 + 有助手正文 → sendImage 推到绑定路由", async () => {
		// 真渲染需要 @napi-rs/canvas + marked（可选依赖，测试环境不装）。
		// 这里只验证「完成 → 渲染 → 发图」这条接线，所以把渲染器换成假实现。
		const md = await import("./md-image.js");
		const pagesSpy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue([
			new Uint8Array([0x89, 0x50, 0x4e, 0x47]),
		]);
		try {
			const f = fixture();
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			// 先让行收集到本轮助手正文（完成推送用它渲染）。
			f.emitSession({ header: { id: "session-a" } }, {
				type: "assistant/message",
				data: { message: { content: [{ type: "text", text: "# 结论\n一切都好" }] } },
			});
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			// 等 fire-and-forget 的渲染 + 发送完成。
			await vi.waitFor(() => expect(f.images).toHaveLength(1));
			expect(f.images[0]).toMatchObject({ kind: "private", id: OWNER_OPENID });
			// 渲染用的是本轮助手正文（不是「没有助手回复」的兜底文案）。
			expect(pagesSpy).toHaveBeenCalledTimes(1);
			expect(String(pagesSpy.mock.calls[0]![0])).toContain("一切都好");
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("渲染失败 → 回明确文案（不静默）", async () => {
		const md = await import("./md-image.js");
		const pagesSpy = vi
			.spyOn(md, "renderMarkdownPages")
			.mockRejectedValue(new Error("缺少依赖：@napi-rs/canvas"));
		try {
			const f = fixture();
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			f.emitSession({ header: { id: "session-a" } }, {
				type: "assistant/message",
				data: { message: { content: [{ type: "text", text: "正文" }] } },
			});
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(f.sent.some((t) => t.includes("推送失败"))).toBe(true));
			const failed = f.sent.find((t) => t.includes("推送失败"))!;
			expect(failed).toContain("缺少依赖");
			expect(failed).toContain("/总结");
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("没有助手正文 → 只发完成通知，不推图片、也不报错", async () => {
		const f = fixture();
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await new Promise((r) => setTimeout(r, 30));
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("✅ 会话完成");
		expect(f.images).toHaveLength(0);
		// 关键：没有「推送失败」噪音。
		expect(f.sent.join("\n")).not.toContain("推送失败");
	});
});

/**
 * task-109（用户 2026-12-04 定案 + 缺陷修复）：完成推送的三个口径。
 *
 * 1. **群不作为推送目标** —— QQ 官方机器人未取得「群主动消息」权限，往群里主动发
 *    消息/图片一律被平台拒（40034105 无权限，2026-12-04 实测）。所以群路由
 *    **直接跳过**（不是「试一把再失败」），跳过只记一次日志，不弹用户可见失败；
 * 2. **逐路由独立 try/catch** —— 一个路由失败不影响其它路由，只有全部可推路由
 *    都失败才回用户可见的失败文案（且带真实原因）；
 * 3. **总结正文按轮取值** —— 上一轮有正文、本轮没有 → 什么都不推（不把旧文本
 *    当本轮总结推出去；截图实证推出来的是旧会话的「【模式说明】超级助理模式…」）。
 */
describe("task-109：完成推送（群闸 / 逐路由独立 / 按轮取值）", () => {
	/** 真渲染要 @napi-rs/canvas + marked（测试环境不装），这里换假实现。 */
	async function mockRenderer(pages = 1) {
		const md = await import("./md-image.js");
		const spy = vi.spyOn(md, "renderMarkdownPages").mockResolvedValue(
			Array.from({ length: pages }, () => new Uint8Array([0x89, 0x50, 0x4e, 0x47])),
		);
		return spy;
	}

	/**
	 * 造一个「自定义通知目标 + 自定义 sendImage」的夹具。
	 *
	 * 注意：`bot` / `config` 是行在 apply() 时从 ctx.get 取的（一次性快照），
	 * 所以替换 services 必须在 apply() **之前**做。
	 */
	function pushFixture(
		targets: Array<{ kind: "private" | "group"; id: string }>,
		extraRoutes: Array<{ route: string; session: string }>,
		sendImage?: (target: unknown, png: Uint8Array) => Promise<unknown>,
	) {
		const f = fixture(new Set(), undefined, {}, extraRoutes);
		f.services.asOneBotConfig = {
			...(f.services.asOneBotConfig as Record<string, unknown>),
			notifyTargets: () => targets,
		};
		if (sendImage) {
			f.services.asOneBotChannel = {
				...(f.services.asOneBotChannel as Record<string, unknown>),
				sendImage,
			};
		}
		return f;
	}

	/** 本轮助手正文事件（行按轮收集，见 turnText）。 */
	function assistantTurn(f: ReturnType<typeof fixture>, text: string): void {
		f.emitSession({ header: { id: "session-a" } }, {
			type: "assistant/message",
			data: { message: { content: [{ type: "text", text }] } },
		});
	}

	it("群路由直接跳过：不推图、不弹失败、只记一次日志", async () => {
		const pagesSpy = await mockRenderer();
		try {
			const images: unknown[] = [];
			const f = pushFixture(
				[
					{ kind: "private", id: OWNER_OPENID },
					{ kind: "group", id: OPENID_GROUP },
				],
				[{ route: `group:${OPENID_GROUP}`, session: "session-a" }],
				async (target) => {
					images.push(target);
					return { messageId: "img-1" };
				},
			);
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			assistantTurn(f, "正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(images).toHaveLength(1));
			// 只推私聊那条：群路由被跳过（平台层面不可行，不试）。
			expect(images[0]).toMatchObject({ kind: "private", id: OWNER_OPENID });
			// 关键：群里推不了不是「失败」，不弹用户可见失败文案。
			expect(f.sent.join("\n")).not.toContain("推送失败");
			// 跳过只记一次日志（同 route 去重）。
			expect(f.logs.filter((l) => l.includes("40034105"))).toHaveLength(1);
			// 再来一轮也不重复刷日志。
			assistantTurn(f, "正文2");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(images).toHaveLength(2));
			expect(f.logs.filter((l) => l.includes("40034105"))).toHaveLength(1);
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("逐路由独立：一个路由失败不影响另一个（成功的路由照常收到图）", async () => {
		const pagesSpy = await mockRenderer();
		try {
			const images: unknown[] = [];
			const f = pushFixture(
				[
					{ kind: "private", id: "p1-openid" },
					{ kind: "private", id: "p2-openid" },
				],
				[
					{ route: "private:p1-openid", session: "session-a" },
					{ route: "private:p2-openid", session: "session-a" },
				],
				async (target) => {
					const id = (target as { id?: string }).id;
					if (id === "p1-openid") throw new Error("目标接口拒绝：限流");
					images.push(target);
					return { messageId: "img-2" };
				},
			);
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			assistantTurn(f, "正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(images).toHaveLength(1));
			expect(images[0]).toMatchObject({ kind: "private", id: "p2-openid" });
			// 有一个路由成功 → 不回失败文案（用户已经收到总结了）。
			expect(f.sent.join("\n")).not.toContain("推送失败");
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("全部可推路由都失败 → 回一次明确文案（含真实原因）", async () => {
		const pagesSpy = await mockRenderer();
		try {
			const f = pushFixture(
				[{ kind: "private", id: "p1-openid" }],
				[{ route: "private:p1-openid", session: "session-a" }],
				async () => {
					throw new Error("目标接口拒绝：限流");
				},
			);
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			assistantTurn(f, "正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(f.sent.some((t) => t.includes("推送失败"))).toBe(true));
			const failed = f.sent.find((t) => t.includes("推送失败"))!;
			expect(failed).toContain("目标接口拒绝");
			expect(failed).toContain("/总结");
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("上一轮有正文、本轮没有 → 不推送（不把旧文本当本轮总结）", async () => {
		const pagesSpy = await mockRenderer();
		try {
			const images: unknown[] = [];
			const f = pushFixture([{ kind: "private", id: OWNER_OPENID }], [], async (target) => {
				images.push(target);
				return { messageId: "img-1" };
			});
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			// 第一轮：有正文 → 推一次。
			assistantTurn(f, "第一轮的正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(images).toHaveLength(1));
			// 第二轮：没有助手正文 → 什么都不推（关键：不能再推第一轮的旧文本）。
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/start", data: {} });
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await new Promise((r) => setTimeout(r, 30));
			expect(images).toHaveLength(1);
			expect(pagesSpy).toHaveBeenCalledTimes(1);
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("本轮正文只认本轮：第二轮推的是第二轮的正文", async () => {
		const pagesSpy = await mockRenderer();
		try {
			const f = pushFixture([{ kind: "private", id: OWNER_OPENID }], []);
			const { apply } = await import("./bot-notify-row.js");
			apply(f.ctx as never);
			assistantTurn(f, "第一轮的正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			// 等第一轮**推送完成**（图已发出），再开第二轮：
			// 行里有「同一会话并发完成」的 busy 闸，第一轮还在飞时第二轮会被挡掉。
			await vi.waitFor(() => expect(f.images).toHaveLength(1));
			expect(pagesSpy).toHaveBeenCalledTimes(1);
			assistantTurn(f, "第二轮的正文");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(f.images).toHaveLength(2));
			expect(pagesSpy).toHaveBeenCalledTimes(2);
			expect(String(pagesSpy.mock.calls[1]![0])).toContain("第二轮的正文");
			expect(String(pagesSpy.mock.calls[1]![0])).not.toContain("第一轮的正文");
		} finally {
			pagesSpy.mockRestore();
		}
	});
});
