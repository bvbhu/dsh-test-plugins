/**
 * bot-notify 完成通知判定单测：只测纯判定函数（shouldSkipCompletionForSubagents），
 * 覆盖用户 m01818 定案的「两边都跳过」——子代理会话自身 + 父会话还有在跑子代理。
 * 余下的 qq-* 前缀与排队判定沿用行内既有逻辑（queuedInputCountOf 私有，按行内
 * 观察点验证其语义不变）。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
// 失败通知的最小间隔用 Date.now() 判定；过一个间隔的用例需要可控时钟。
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { invalidateBindingsCache } from "./bot-bindings.js";
import {
  activeNoticeUntilOf,
  clearActiveNotices,
  clearNoticeSessions,
  noticeSessionOf,
} from "./bot-notice-store.js";
import { hasLiveSubagentChild, shouldSkipCompletionForSubagents } from "./bot-dsh-notify.js";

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
	clearActiveNotices();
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

describe("hasLiveSubagentChild（2026-12-15 用户报障：热重载后簿记清空，live 注册表兜底）", () => {
  /** live agent 列表的最小窄投影（与 DSH AgentRegistry.list() 的元素形状一致）。 */
  function liveAgent(id: string, origin?: string, parentSession?: string) {
    return { id, session: { id, header: { origin, parentSession } } };
  }

  it("live 列表里有 origin=subagent 且 parentSession=本会话的 agent → true", () => {
    const agents = {
      get: () => undefined,
      list: () => [
        liveAgent("session-a"),
        liveAgent("child-1", "subagent", "session-a"),
        liveAgent("child-2", "subagent", "session-b"),
      ],
    };
    expect(hasLiveSubagentChild(agents, session())).toBe(true);
  });

  it("子代理都归属别的会话 → false", () => {
    const agents = { get: () => undefined, list: () => [liveAgent("child-2", "subagent", "session-b")] };
    expect(hasLiveSubagentChild(agents, session())).toBe(false);
  });

  it("live 列表里没有子代理 → false", () => {
    const agents = { get: () => undefined, list: () => [liveAgent("session-a")] };
    expect(hasLiveSubagentChild(agents, session())).toBe(false);
  });

  it("宿主无 list()（老版本）→ false（退回簿记判定，不抛）", () => {
    expect(hasLiveSubagentChild({ get: () => undefined }, session())).toBe(false);
    expect(hasLiveSubagentChild(undefined, session())).toBe(false);
  });

  it("list() 抛错 → false 不外抛（宁可误发一条通知，不静默吞掉通知）", () => {
    const agents = { get: () => undefined, list: () => { throw new Error("boom"); } };
    expect(hasLiveSubagentChild(agents, session())).toBe(false);
  });

  it("完成会话取不到 id → false", () => {
    const agents = { get: () => undefined, list: () => [liveAgent("child-1", "subagent", "")] };
    expect(hasLiveSubagentChild(agents, { header: {} })).toBe(false);
  });
});

/** 集成夹具：只实现 bot-notify apply 用到的 ctx 面（get/on/effect/webServer/logger）。 */
function fixture(
  subagentSessions: Set<string> = new Set(),
  inbox?: { nextTurn?: unknown[]; nextStep?: unknown[] },
  botSetting?: Record<string, string>,
  /** task-109：额外绑定路由（如群路由，用于验证「群不参与推送」）。 */
  extraRoutes: Array<{ route: string; session: string }> = [],
  /** task-117 补充单：额外通知目标（验证完成通知的会话「按 route 记、不串」）。 */
  extraTargets: string[] = [],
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
    asOneBotConfig: {
      isWakeupGloballyEnabled: () => true,
      notifyTargets: () => [
        { kind: "private", id: OWNER_OPENID },
        ...extraTargets.map((id) => ({ kind: "private", id })),
      ],
    },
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
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("✅ 会话完成");
  });

  it("qq- 前缀会话 → 不发送", async () => {
    const f = fixture();
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession({ header: { id: "qq-123" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
  });

  it("排队消息 >0 → 不发送", async () => {
    const f = fixture(new Set(), { nextTurn: [{ text: "followup" }] });
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
  });

  it("子代理会话自身完成 → 不发送", async () => {
    const f = fixture();
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession(
      { header: { id: "child-1", origin: "subagent", parentSession: "session-a" } },
      { type: "turn/end", data: {} },
    );
    expect(f.sent).toHaveLength(0);
  });

  it("父会话还有在跑子代理 → 不发送；子代理 dispose 后恢复发送", async () => {
    const running = new Set(["child-1"]);
    const f = fixture(running);
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitAgent("agent/created", {
      agent: { id: "child-1", session: { header: { origin: "subagent", parentSession: "session-a" } } },
    });
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
    f.emitAgent("agent/disposed", { agent: { id: "child-1" } });
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(1);
  });

  // -------------------------------------------------------------------------
  // 2026-12-15 用户报障（asone10）：子代理仍在运行时误发「✅ 会话完成」。
  // 根因（已实测核实）：subagentSessions / childrenByParent 都是 agent/created
  // 簿记，插件热重载（HMR）后清空 —— 重载前已在跑的子代理不会再发 agent/created，
  // 簿记缺失期间父会话 turn/end 误发完成通知。修复 = turn/end 时查宿主 live
  // 注册表（agents.list()）兜底。以下两条用例复现该竞态并锁定行为。
  // -------------------------------------------------------------------------
  it("热重载竞态（簿记为空但子代理仍 live）→ 不发送完成通知", async () => {
    // 夹具刻意：subagentSessions 空、不 emit agent/created —— 模拟重载后簿记丢失；
    // agents.list() 仍能看到那个 live 子代理（宿主里它真的还活着）。
    const f = fixture();
    const live: Array<{ id: string; session: { id: string; header: { origin: string; parentSession: string } } }> = [
      { id: "child-1", session: { id: "child-1", header: { origin: "subagent", parentSession: "session-a" } } },
    ];
    // get 沿用夹具原 agent（空 inbox 让排队判定放行），只补 list。
    f.ctx.agents = { get: () => ({ agent: { inbox: { nextTurn: [], nextStep: [] } } }), list: () => live.slice() };
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
  });

  it("live 子代理结束后（list 里也没有它）→ 恢复发送完成通知", async () => {
    const f = fixture();
    const live: Array<{ id: string; session: { id: string; header: { origin: string; parentSession: string } } }> = [
      { id: "child-1", session: { id: "child-1", header: { origin: "subagent", parentSession: "session-a" } } },
    ];
    f.ctx.agents = { get: () => ({ agent: { inbox: { nextTurn: [], nextStep: [] } } }), list: () => live.slice() };
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    // 子代理跑着：不发。
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(0);
    // 子代理结束（宿主注册表里已无它）：恢复发送。
    live.length = 0;
    f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
    expect(f.sent).toHaveLength(1);
    expect(f.sent[0]).toContain("✅ 会话完成");
  });

  it("live 子代理在跑时父会话失败 → 失败通知也不发（同一条跳过规则）", async () => {
    const f = fixture();
    f.ctx.agents = {
      get: () => ({ agent: { inbox: { nextTurn: [], nextStep: [] } } }),
      list: () => [
        { id: "child-1", session: { id: "child-1", header: { origin: "subagent", parentSession: "session-a" } } },
      ],
    };
    const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
    applyNotifyAssembly(f.ctx as never, undefined, undefined);
    f.emitSession(
      { header: { id: "session-a" } },
      { type: "turn/end", data: { reason: { kind: "error" } } },
    );
    expect(f.sent).toHaveLength(0);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(0);
	});

	it("openid 目标 → 完成通知私聊该 openid（用户 m11906：官方 bot 只认 openid）", async () => {
		const f = notifyFixture([{ kind: "private", id: OPENID_PRIVATE }]);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("纯数字 QQ号无 openid 映射 → 跳过不发（不误发），只 warn 一次", async () => {
		const warn = vi.fn();
		const f = notifyFixture([{ kind: "private", id: "10001" }]);
		f.ctx.logger.warn = warn;
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(0);
		expect(warn.mock.calls.filter((c) => String(c[0]).includes("缺少 openid 映射"))).toHaveLength(1);
	});

	it("纯数字 QQ号 + bot.notify.openids 映射 → 发到映射后的 openid", async () => {
		const f = notifyFixture([{ kind: "private", id: "10001" }], undefined, {
			"bot.notify.openids": JSON.stringify({ "10001": OPENID_PRIVATE }),
		});
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("多目标（私聊 + 群聊）→ 只发私聊那条（用户 2026-12-04 定案：群不作为通知目标）", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		// 群主动消息被 QQ 平台拒（40034105），群路由不参与通知。
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_PRIVATE });
	});

	it("目标与绑定表都为空时仍按目标发送（用户 m11906 定案：删掉绑定硬门槛）", async () => {
		const f = notifyFixture([{ kind: "private", id: OPENID_OTHER }], []);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.target).toEqual({ kind: "private", id: OPENID_OTHER });
	});

	it("等待窗口：回复须来自通知实际发出的路由（群路由不参与，群里回复不消费窗口）", async () => {
		const f = notifyFixture([
			{ kind: "private", id: OPENID_PRIVATE },
			{ kind: "group", id: OPENID_GROUP },
		]);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
			services,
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]!.text).toContain("✅ 会话完成");
	});

	it("无绑定：同路由回「1」→ 回最近助手文本；不投递会话", async () => {
		const f = unboundFixture("这里是最近回复");
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitAssistant();
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "1");
		expect(f.steered).toHaveLength(0);
		expect(f.sent).toHaveLength(2);
		expect(f.sent[1]!.text).toContain("这里是最近回复");
	});

	it("无绑定：同路由回一段文字 → 投进会话（steer），带 id/role", async () => {
		const f = unboundFixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitFrame("private", OPENID_PRIVATE, OPENID_PRIVATE, "继续");
		expect(f.steered).toHaveLength(0);
	});
});

describe("bot-notify 提示音可配置（bot.chime.*，用户 m07165 定案：内置名或外部路径）", () => {
	it("默认映射：完成 → 内置 done 资产、提问 → 内置 question 资产", async () => {
		const f = fixture(new Set(), undefined, {});
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.chimePoll()).toEqual([
			"/as-one/chime/external?path=" + encodeURIComponent("C:\\Users\\Administrator\\Music\\ring.mp3"),
		]);
	});

	it("映射 none → 该事件静音，其余事件不受影响", async () => {
		const f = fixture(new Set(), undefined, { "bot.chime.sound.done": "none" });
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		f.emitSession({ header: { id: "session-a" } }, {
			type: "tool/call",
			data: { name: "ask_user_question" },
		});
		expect(f.chimePoll()).toEqual(["/as-one/chime/sounds/chime-question.mp3"]);
	});

	it("配置写错（非内置名也非路径）→ 静音兜底，不吞其余事件", async () => {
		const f = fixture(new Set(), undefined, { "bot.chime.sound.done": "不存在的音效" });
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		expect((await f.callRoute("/as-one/bot/commands")).enabled).toBe(false);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(false);
		expect(String(body.error)).toContain("关闭");
		expect(calls).toHaveLength(0);
	});

	it("通道不提供 syncBotMenu（旧实现）→ POST 降级成可读错误，不抛", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		const body = await f.callRoute("/as-one/bot/commands/sync");
		expect(body.ok).toBe(false);
		expect(String(body.error)).toContain("不支持");
	});

	it("两条路由在 dispose 时注销（不同路径各注册一次）", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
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
describe("task-117（用户 m21115 定案）：完成时只发通知，不再自动推图", () => {
	/** 本轮助手正文事件（行按轮收集，见 turnText）。 */
	function assistantTurn(f: ReturnType<typeof fixture>, text: string): void {
		f.emitSession({ header: { id: "session-a" } }, {
			type: "assistant/message",
			data: { message: { content: [{ type: "text", text }] } },
		});
	}

	it("有助手正文 → 只发一行完成通知，不渲染、不推图", async () => {
		// 真渲染需要 @napi-rs/canvas + marked（可选依赖，测试环境不装）。
		// 这里 spy 住渲染器：只发通知的定案下它根本不该被调用。
		const md = await import("./md-image.js");
		const pagesSpy = vi.spyOn(md, "renderMarkdownPages");
		try {
			const f = fixture();
			const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
			applyNotifyAssembly(f.ctx as never, undefined, undefined);
			assistantTurn(f, "# 结论\n一切都好");
			f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
			await vi.waitFor(() => expect(f.sent).toHaveLength(1));
			expect(f.sent[0]).toContain("✅ 会话完成");
			// 关键：不再自动渲染 / 推图（总结改按需：引用通知回「总结」或 /总结）。
			expect(f.images).toHaveLength(0);
			expect(pagesSpy).not.toHaveBeenCalled();
			expect(f.sent.join("\n")).not.toContain("推送失败");
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("没有助手正文 → 仍只发完成通知", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await new Promise((r) => setTimeout(r, 30));
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("✅ 会话完成");
		expect(f.images).toHaveLength(0);
	});

	it("上一轮有正文、本轮没有 → 通知照发（按轮快照仍生效，供 /总结 按需取）", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		// 第一轮：有正文。
		assistantTurn(f, "第一轮的正文");
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(1));
		// 第二轮：turn/start 清掉缓冲 + 没有 assistant/message → 不把旧文本当本轮内容。
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/start", data: {} });
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await new Promise((r) => setTimeout(r, 30));
		// 两轮都只发通知，各一行。
		expect(f.sent).toHaveLength(2);
		expect(f.sent[1]).toContain("✅ 会话完成");
		expect(f.images).toHaveLength(0);
		// 第二轮通知后的 /总结（回单字「1」= 取总结）不能拿到第一轮的旧文本 → 回兜底文案。
		f.emitFrame("private", OWNER_OPENID, "1");
		await vi.waitFor(() => expect(f.sent).toHaveLength(3));
		expect(f.sent[2]).toContain("还没有可总结的助手回复");
	});

	it("本轮有正文时 /总结 按需出图拿到的是**本轮**正文", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		assistantTurn(f, "第一轮的正文");
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(1));
		assistantTurn(f, "第二轮的正文");
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(2));
		// 完成通知本身不带图（只发通知）；按需回单字「1」（= 取总结）走本轮快照。
		f.emitFrame("private", OWNER_OPENID, "1");
		await vi.waitFor(() => expect(f.sent).toHaveLength(3));
		expect(f.sent[2]).toContain("第二轮的正文");
		expect(f.sent[2]).not.toContain("第一轮的正文");
	});
});

// ---------------------------------------------------------------------------
// 会话运行失败通知（2026-12-13）：白名单口径之外的 turn/end reason.kind 都推失败通知。
// 口径依据：DSH 0.2.2-rc.5 dsh-session TurnEndReasonMap（completed/aborted/blocked/
// error/max-tokens/interrupted/forked，且可由插件扩展），全仓统一「缺失/null/completed
// = 成功」，其余一律算失败——漏报失败比多报更糟。
// ---------------------------------------------------------------------------
describe("bot-notify 会话失败通知（turn/end 非成功 kind）", () => {
	/** 失败回合事件：reason.kind 为给定机器值，可附结构化取消原因。 */
	function endWithReason(kind: string, extra: Record<string, unknown> = {}) {
		return { type: "turn/end", data: { reason: { kind, ...extra } } };
	}

	/** 完成通知后的等待窗口是否被打开/消费：发一条来自通知路由的单字回复，看是否回「总结」。 */
	function replyIsConsumed(f: ReturnType<typeof fixture>): boolean {
		const before = f.sent.length;
		f.emitFrame("private", OWNER_OPENID, "好");
		return f.sent.length > before;
	}

	it("error → 发失败通知，文案含会话 label、机器 kind 与人话；chime 用 error 音", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("❌ 会话失败");
		expect(f.sent[0]).toContain("session-a");
		expect(f.sent[0]).toContain("error");
		expect(f.sent[0]).toContain("出错");
		expect(f.sent[0]).not.toContain("✅ 会话完成");
		expect(f.chimePoll()).toEqual(["/as-one/chime/sounds/chime-error.mp3"]);
	});

	it.each(["aborted", "blocked", "max-tokens", "interrupted", "forked"])(
		"%s → 已知失败 kind 带出人话，不误翻译成「失败」",
		async (kind) => {
			const f = fixture();
			const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
			applyNotifyAssembly(f.ctx as never, undefined, undefined);
			f.emitSession({ header: { id: "session-a" } }, endWithReason(kind));
			expect(f.sent).toHaveLength(1);
			expect(f.sent[0]).toContain(`（${kind}）`);
			expect(f.sent[0]).not.toContain("✅ 会话完成");
			// 人话不是「失败」二字（未知 kind 才原样带出）。
			expect(f.sent[0]).toMatch(/会话失败：.+（[^）]+（[^）]+））$/);
		},
	);

	it("插件扩展的未知 kind → 原样带出 kind，不瞎翻译", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, endWithReason("plugin-custom-fail"));
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("plugin-custom-fail");
	});

	it("aborted + 结构化取消原因（hook.reason）→ 文案带出人话原因", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession(
			{ header: { id: "session-a" } },
			endWithReason("aborted", { reason: { kind: "hook", reason: "用户取消" } }),
		);
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("用户取消");
	});

	it.each([
		["completed", { kind: "completed" }],
		["kind 缺失", {}],
		["kind 为 null", { kind: null }],
	])("%s → 仍只发「✅ 会话完成」，不发失败通知", async (_label, reason) => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: { reason } });
		expect(f.sent).toHaveLength(1);
		expect(f.sent[0]).toContain("✅ 会话完成");
		expect(f.sent[0]).not.toContain("❌ 会话失败");
	});

	it("qq- 前缀会话失败 → 不发", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "qq-123" } }, endWithReason("error"));
		expect(f.sent).toHaveLength(0);
	});

	it("子代理会话自身失败 → 不发", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession(
			{ header: { id: "child-1", origin: "subagent", parentSession: "session-a" } },
			endWithReason("error"),
		);
		expect(f.sent).toHaveLength(0);
	});

	it("父会话还有在跑子代理 → 失败也不发", async () => {
		const running = new Set(["child-1"]);
		const f = fixture(running);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitAgent("agent/created", {
			agent: { id: "child-1", session: { header: { origin: "subagent", parentSession: "session-a" } } },
		});
		f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
		expect(f.sent).toHaveLength(0);
	});

	it("排队消息非空 → 失败也不发（马上重试，避免先误报失败再报完成）", async () => {
		const f = fixture(new Set(), { nextTurn: [{ text: "retry" }] });
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
		expect(f.sent).toHaveLength(0);
	});

	it("同会话连续失败在 60 秒间隔内只发一条（不同会话各自节流）", async () => {
		vi.useFakeTimers();
		try {
			vi.setSystemTime(new Date("2026-12-13T08:00:00Z"));
			const f = fixture();
			const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
			applyNotifyAssembly(f.ctx as never, undefined, undefined);
			f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
			f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
			// 59 秒：仍在窗口内。
			vi.setSystemTime(new Date("2026-12-13T08:00:59Z"));
			f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
			expect(f.sent).toHaveLength(1);
			// 另一个会话不共用额度。
			f.emitSession({ header: { id: "session-b" } }, endWithReason("error"));
			expect(f.sent).toHaveLength(2);
			// 满 60 秒：可以再发。
			vi.setSystemTime(new Date("2026-12-13T08:01:00Z"));
			f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
			expect(f.sent).toHaveLength(3);
		} finally {
			vi.useRealTimers();
		}
	});

	it("失败通知不设置 pendingNotice，也不消费既有完成窗口", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		// 失败轮紧跟在完成通知之后：既不开新窗口，也不吃掉完成的窗口。
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		expect(f.sent).toHaveLength(1); // 完成通知
		f.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
		expect(f.sent).toHaveLength(2); // 失败通知
		expect(f.sent[1]).toContain("❌ 会话失败");
		// 原完成窗口仍未被消费（失败分支没碰 pendingNotice）。
		expect(replyIsConsumed(f)).toBe(true);
		expect(f.sent[2]).toContain("还没有可总结的助手回复");

		// 只有失败回合时：不开窗口（回复不被消费）。用新 fixture 避开节流。
		const g = fixture();
		applyNotifyAssembly(g.ctx as never, g.services.asOneBotChannel as never, g.services.asOneBotConfig as never);
		g.emitSession({ header: { id: "session-a" } }, endWithReason("error"));
		expect(g.sent).toHaveLength(1);
		expect(replyIsConsumed(g)).toBe(false);
	});
});

/**
 * task-117 补充单（lead m06651）：「最近一条完成通知」的生产者。
 *
 * 背景：`/总结` 第 3 级回落（既没带 session id、也没引用通知）要读「最近一条完成通知
 * 对应的会话」。完成通知由**本行**发出，所以通知发出时就把「这条通知属于哪个会话」
 * 记进共享记录（`src/bot-notice-store.ts`）；通道行读它做回落。
 *
 * 旧的 `AsOneBotFrame.noticeSessionId` 那条路走不通：QQ 官方机器人不会把机器人自己
 * 主动发出的消息再回灌成入站帧 → 通道行永远收不到这个字段。
 */
describe("task-117 补充单（lead m06651）：完成通知记「最近完成通知的会话」", () => {
	beforeEach(() => {
		clearNoticeSessions();
		clearActiveNotices();
	});

	it("完成通知发出后 → 该 route 能读到这条通知对应的会话 id", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(1));
		expect(noticeSessionOf(`private:${OWNER_OPENID}`)).toBe("session-a");
	});

	// 2026-12-16 用户报障（bot 消息被投递到两处）：完成通知发出后，notify 行
	// 必须把「这条 route 有活跃窗口」记进共享记录，chat 入口据此让出。
	it("完成通知发出后 → 该 route 的活跃通知窗口已打开（chat 让出的依据）", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(1));
		expect(activeNoticeUntilOf(`private:${OWNER_OPENID}`)).toBeGreaterThan(0);
	});

	// 2026-12-16：窗口被消费（带字回复）后，该 route 的窗口关闭，别的 route 的
	// 窗口各自独立（多通知目标场景）。
	it("消费窗口后该 route 关闭；未消费的其他 route 窗口保留", async () => {
		const other = "owner-openid-bbb";
		const f = fixture(new Set(), undefined, undefined, [], [other]);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(2));
		// 两个 route 的窗口都开了。
		expect(activeNoticeUntilOf(`private:${OWNER_OPENID}`)).toBeGreaterThan(0);
		expect(activeNoticeUntilOf(`private:${other}`)).toBeGreaterThan(0);
		// 从 OWNER 侧回复（带字）→ 消费 OWNER 的窗口，OTHER 的保留。
		f.emitFrame("private", OWNER_OPENID, "继续");
		expect(activeNoticeUntilOf(`private:${OWNER_OPENID}`)).toBe(0);
		expect(activeNoticeUntilOf(`private:${other}`)).toBeGreaterThan(0);
	});

	it("按 route 记：两个通知目标各记各的，A 的会话不串到 B", async () => {
		const other = "owner-openid-bbb";
		const f = fixture(new Set(), undefined, undefined, [], [other]);
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "session-a" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(2));
		expect(noticeSessionOf(`private:${OWNER_OPENID}`)).toBe("session-a");
		expect(noticeSessionOf(`private:${other}`)).toBe("session-a");
		// B 侧只看到自己的通知，落到自己 route 的记录里；换会话后再看仍是最新那条。
		f.emitSession({ header: { id: "session-b" } }, { type: "turn/end", data: {} });
		await vi.waitFor(() => expect(f.sent).toHaveLength(4));
		expect(noticeSessionOf(`private:${other}`)).toBe("session-b");
		expect(noticeSessionOf(`private:${OWNER_OPENID}`)).toBe("session-b");
	});

	it("没发完成通知的回合（qq- 前缀）→ 不记", async () => {
		const f = fixture();
		const { applyNotifyAssembly } = await import("./bot-dsh-notify.js");
		applyNotifyAssembly(f.ctx as never, undefined, undefined);
		f.emitSession({ header: { id: "qq-123" } }, { type: "turn/end", data: {} });
		await new Promise((r) => setTimeout(r, 30));
		expect(f.sent).toHaveLength(0);
		expect(noticeSessionOf(`private:${OWNER_OPENID}`)).toBe("");
	});
});
