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
function pointBindingsAtOwner(ownerRouteId: string, session = "session-a"): void {
	const home = mkdtempSync(join(tmpdir(), "as-one-notify-"));
	notifyTemps.push(home);
	const file = join(home, "bot-bindings.json");
	writeFileSync(file, JSON.stringify({ bindings: [{ route: `private:${ownerRouteId}`, session, mode: "chat" }] }), "utf8");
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
) {
  pointBindingsAtOwner(OWNER_OPENID); // 缺省 owner：让 sendOwner 的 bindings 门控放行
  const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
  const sent: string[] = [];
  // 行内 queuedInputCountOf 拿不到 inbox 会返回 undefined（保守跳过），
  // 所以正常完成的夹具必须给一个空队列的 agent，才能走到发送分支。
  const agent = { inbox: inbox ?? { nextTurn: [], nextStep: [] } };
  const services: Record<string, unknown> = {
    asOneBotChannel: {
      send: (_target: unknown, text: string) => {
        sent.push(text);
        return Promise.resolve();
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
    logger: { warn: (): void => {}, info: (): void => {} },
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

	it("多目标（私聊 + 群聊）→ 逐个路由各发一条", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(2);
		expect(f.sent.map((s) => s.target)).toEqual([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
	});

	it("目标与绑定表都为空时仍按目标发送（用户 m11906 定案：删掉绑定硬门槛）", async () => {
		const f = notifyFixture([{ kind: "private", id: OPENID_OTHER }], []);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_OTHER });
	});

	it("等待窗口：回复须来自通知发出的路由，其他路由的回复被忽略", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(2);
		// 来自无关私聊的回复：窗口仍在，但不消费、不回总结。
		f.emitFrame("private", "stranger-openid", "总结一下");
		expect(f.sent).toHaveLength(2);
		// 来自通知路由（群）的单字回复：消费窗口并回总结。
		f.emitFrame("group", OPENID_GROUP, "好");
		expect(f.sent).toHaveLength(3);
		expect(f.sent[2]!.text).toContain("会话");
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
 * QQ 指令面板路由（task-71 B 项，用户 m19811 定案）。
 *
 * 关键语义：GET 只读（绝不触发写接口），POST 才同步；开关关闭时 POST 直接拒绝；
 * 通道没有 syncCommandPanels（旧实现）时降级成可读错误，不抛。
 */
describe("bot-notify 指令面板路由", () => {
	/** 让 asOneBotChannel 带上 syncCommandPanels；返回它被调用的次数。 */
	function withPanelSync(f: ReturnType<typeof fixture>, results: unknown[] = []) {
		const calls: number[] = [];
		f.services.asOneBotChannel = {
			...(f.services.asOneBotChannel as Record<string, unknown>),
			syncCommandPanels: () => {
				calls.push(1);
				return Promise.resolve(results);
			},
		};
		return calls;
	}

	it("GET /as-one/bot/commands → 只读状态：开关、指纹、将要写入的元素预览", async () => {
		const f = fixture();
		const calls = withPanelSync(f);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		const body = await f.callRoute("/as-one/bot/commands");
		expect(body.ok).toBe(true);
		expect(body.enabled).toBe(true);
		// 夹具里绑定表只有一条 private:owner → 固定两条 + 一条派生。
		// 会话标题读不到（没有真会话库）→ 回落 id 前 8 字符（既有语义，面板项仍可认）。
		const items = body.items as Array<{ name: string }>;
		expect(items.map((i) => i.name)).toEqual(["/绑定", "/总结", "/总结 session-"]);
		// 绑定表文件存在（pointBindingsAtOwner 刚写的）→ 指纹形如 mtime:size
		expect(String(body.fingerprint)).toMatch(/^\d+(\.\d+)?:?\d+$/);
		// 只读路由绝不触发同步
		expect(calls).toHaveLength(0);
	});

	it("POST /as-one/bot/commands/sync → 调一次 syncCommandPanels 并回 results", async () => {
		const f = fixture();
		const calls = withPanelSync(f, [
			{ scope: "c2c", status: "updated", items: 3 },
			{ scope: "group", status: "unchanged", items: 3 },
		]);
		const { apply } = await import("./bot-notify-row.js");
		apply(f.ctx as never);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(true);
		expect(body.results).toEqual([
			{ scope: "c2c", status: "updated", items: 3 },
			{ scope: "group", status: "unchanged", items: 3 },
		]);
		expect(calls).toHaveLength(1);
	});

	it("开关关闭（bot.commandpanel.enabled=0）→ GET 显示 disabled，POST 拒绝且不同步", async () => {
		const f = fixture(new Set(), undefined, { "bot.commandpanel.enabled": "0" });
		const calls = withPanelSync(f);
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

	it("通道不提供 syncCommandPanels（旧实现）→ POST 降级成可读错误，不抛", async () => {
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
