import { afterEach, describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { applyChatAssembly } from "./bot-dsh-chat.js";
import { resetReplyState, setReplyChannel } from "./bot-reply.js";
import type { Context } from "./context-types.js";

/** 极简 cordis Context 替身：只实现行用到的 get/on/effect/logger + agents + inject。 */
function fakeCtx(services: Record<string, unknown>, agents?: unknown) {
	const listeners = new Map<string, ((...args: unknown[]) => void)[]>();
	const disposers: (() => void)[] = [];
	const injected: string[][] = [];
	const ctx = {
		agents,
		logger: { info: (): void => {}, warn: (): void => {} },
		get: (name: string): unknown => services[name],
		// 行用 ctx.inject(["sessionController","workspaceRegistry"]) 抓宿主服务。
		inject: (names: string[], cb: (child: { get(name: string): unknown }) => void): void => {
			injected.push(names);
			cb({ get: (name: string): unknown => services[name] });
		},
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
		disposeAll: (): void => {
			for (const dispose of disposers.reverse()) dispose();
		},
		injected,
	};
	return ctx;
}

/** 可观测的假 agents：get 返回 live agent（若有），否则 resume 一个。 */
function fakeAgents(live: Map<string, { steers: unknown[]; followups: unknown[] }>) {
	const resumed: string[] = [];
	return {
		resumed,
		get(sessionId: string) {
			return live.get(sessionId);
		},
		async resume(options: { resumeSessionId: string }) {
			resumed.push(options.resumeSessionId);
			const agent = {
				steers: [] as unknown[],
				followups: [] as unknown[],
				steer: (m: unknown) => agent.steers.push(m),
				followup: (m: unknown) => agent.followups.push(m),
				cancel: () => {},
			};
			live.set(options.resumeSessionId, agent);
			return { agent, dispose: () => {} };
		},
	};
}

// 未绑定自动建会话要走「createSession → 写绑定表 → relay.deliver → resume」多段
// 异步（含 await 真实 Promise 链），只靠微任务不够，用 setImmediate 冲几拍。
const FLUSH = async (times = 6): Promise<void> => {
	for (let i = 0; i < times; i += 1) await new Promise((r) => setImmediate(r));
};

function frame(overrides: Partial<Record<string, unknown>> = {}) {
	return {
		messageType: "private" as const,
		targetId: "3187192488",
		userId: "3187192488",
		text: "在吗",
		segments: [],
		atBot: false,
		raw: {},
		...overrides,
	};
}

const temps: string[] = [];

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env.DSH_HOME;
	delete process.env.AS_ONE_BOT_BINDINGS;
	delete process.env.AS_ONE_HOME;
	resetReplyState();
	setReplyChannel(undefined, undefined);
});

/** 测试夹具：临时 DSH_HOME + 会话目录 + 绑定表文件，并通过环境变量指给行。 */
function fixture(bindings: unknown[], sessionIds: string[]) {
	const home = mkdtempSync(join(tmpdir(), "as-one-routing-"));
	temps.push(home);
	for (const id of sessionIds) mkdirSync(join(home, "sessions", "slug-a", id), { recursive: true });
	const file = join(home, "bot-bindings.json");
	writeFileSync(file, JSON.stringify({ bindings }, null, 2), "utf8");
	process.env.DSH_HOME = home;
	process.env.AS_ONE_BOT_BINDINGS = file;
	return { home, file };
}

/** 跑 bot-chat 行（用户 2026-12-04 m25000 删档位后 QQ 会话入口只剩这一行）：
 *  返回 ctx / agents / live / sent / created。
 *
 *  created 记录下发给 sessionController.create 的请求（含 agentPreset），
 *  createError 非空时 create 抛错（模拟宿主拒绝），用于未绑定自动建会话的
 *  失败路径断言。 */
function run(
	options: { createError?: string; settings?: Record<string, string> } = {},
) {
	const sent: { t: unknown; text: string }[] = [];
	const images: unknown[] = [];
	const live = new Map<string, { steers: unknown[]; followups: unknown[] }>();
	const agents = fakeAgents(live as never);
	const created: Array<{ workspaceId?: string; cwd?: string; agentPreset?: string }> = [];
	const settingMap = new Map(Object.entries(options.settings ?? {}));
	const botSetting = {
		get: (key: string): { v?: string } | undefined => {
			const v = settingMap.get(key);
			return v === undefined ? undefined : { v };
		},
		set: (key: string, value: string): void => {
			settingMap.set(key, value);
		},
	};
	const ctx = fakeCtx(
		{
			asOneBotChannel: { send: async (t: unknown, text: string) => sent.push({ t, text }), status: () => ({ connected: true, qq: null }) },
			asOneBotConfig: { isWakeupGloballyEnabled: () => true },
			asOneCore: { runtime: { db: { botSetting } } },
			sessionController: {
				create: async (req: { workspaceId?: string; cwd?: string; agentPreset?: string }) => {
					if (options.createError !== undefined) throw new Error(options.createError);
					created.push(req);
					return { sessionId: `auto-${created.length}` };
				},
				rename: async (): Promise<void> => {},
			},
			workspaceRegistry: { list: () => [] },
		},
		agents,
	);
	applyChatAssembly(ctx as unknown as Context, (ctx as unknown as { get(n: string): unknown }).get("asOneBotChannel") as never, (ctx as unknown as { get(n: string): unknown }).get("asOneBotConfig") as never, undefined);
	// 2026-12-08 工具删除后，兜底统一走 sendReply（bot-reply 单例通道）——
	// 旧夹具只给 asOneBotChannel，必须再把同一通道接到 sendReply 才能回传。
	setReplyChannel(
		{
			send: async (t: unknown, text: string) => { sent.push({ t, text }); },
			sendImage: async (_t: unknown, png: unknown) => { images.push(png); },
		},
		ctx.logger,
	);
	return { ctx, agents, live, sent, images, created };
}

describe("bot-chat 行：配置文件绑定 + 唤醒 + 投递 + 回传", () => {
	it("未绑定 → 自动建会话（预设 chat）+ 写绑定 + 本条消息投进去", async () => {
		const { home, file } = fixture([], []);
		process.env.AS_ONE_HOME = home;
		const { ctx, agents, created } = run();
		ctx.emit("asOne:bot-message", frame());
		await FLUSH();
		// 建会话一次，预设必须是 preset id 字符串 "chat"（2026-12-14 起与人工会话同预设）。
		expect(created).toHaveLength(1);
		expect(created[0]!.agentPreset).toBe("chat");
		// 新会话被 resume 投递（消息真的进去了）。
		expect(agents.resumed).toEqual(["auto-1"]);
		// 绑定表写入 route → 新 sessionId（upsertBinding 写最小完整行，缺省值显式落地）。
		const doc = JSON.parse(readFileSync(file, "utf8")) as { bindings: Array<Record<string, unknown>> };
		expect(doc.bindings).toEqual([
			{ route: "private:3187192488", session: "auto-1", auto: true, wakeWords: [], schedule: null },
		]);
		ctx.disposeAll();
	});

	it("已绑定会话不被 bot.chat.workspace 的自动会话覆盖；人设首帧注入一次", async () => {
		const persona = "我是昔涟。";
		const { home, file } = fixture(
			[{ route: "group:664364260", session: "session-bound" }],
			["session-bound"],
		);
		mkdirSync(join(home, "personas"), { recursive: true });
		writeFileSync(join(home, "personas", "deepseek-qq.md"), persona, "utf8");
		process.env.AS_ONE_HOME = home;
		const { ctx, agents, created, live } = run({
			settings: {
				"bot.chat.workspace": join(home, "workspace"),
				"bot.channel.qqbot.persona": "deepseek-qq.md",
			},
		});
		const groupFrame = (extra: Record<string, unknown> = {}) =>
			frame({ messageType: "group", targetId: "664364260", userId: "42", raw: { sender: { card: "群友" } }, atBot: true, ...extra });
		ctx.emit("asOne:bot-message", groupFrame({ text: "第一条" }));
		await FLUSH();
		expect(created).toHaveLength(0); // 绑定优先，不再走 autoSessions
		expect(agents.resumed).toEqual(["session-bound"]);
		const first = live.get("session-bound")!.steers[0] as { content: { text: string }[] };
		expect(first.content[0]!.text).toContain("【人设】\n我是昔涟。");
		ctx.emit("asOne:bot-message", groupFrame({ text: "第二条" }));
		await FLUSH();
		const second = live.get("session-bound")!.steers[1] as { content: { text: string }[] };
		expect(second.content[0]!.text).not.toContain("【人设】");
		const bindingDoc = JSON.parse(readFileSync(file, "utf8")) as { bindings: Array<Record<string, unknown>> };
		expect(bindingDoc.bindings[0]!.session).toBe("session-bound");
		ctx.disposeAll();
	});

	it("已自动建过一次 → 第二条不再建（createSession 只调一次）", async () => {
		const { home } = fixture([], []);
		process.env.AS_ONE_HOME = home;
		const { ctx, created } = run();
		ctx.emit("asOne:bot-message", frame({ text: "第一条" }));
		await FLUSH();
		ctx.emit("asOne:bot-message", frame({ text: "第二条" }));
		await FLUSH();
		expect(created).toHaveLength(1);
		ctx.disposeAll();
	});

	it("建会话失败 → 明确回执「⚠️ 无法创建会话：…」，且同 route 只回报一次", async () => {
		const { home } = fixture([], []);
		process.env.AS_ONE_HOME = home;
		const { ctx, sent } = run({ createError: "宿主拒绝了" });
		ctx.emit("asOne:bot-message", frame({ text: "第一条" }));
		await FLUSH();
		ctx.emit("asOne:bot-message", frame({ text: "第二条" }));
		await FLUSH();
		const notices = sent.filter((m) => m.text.startsWith("⚠️ 无法创建会话："));
		expect(notices).toHaveLength(1);
		expect(notices[0]!.text).toContain("宿主拒绝了");
		ctx.disposeAll();
	});

	it("群聊未 @ 且未绑定 → 不建会话；@ 后建", async () => {
		fixture([], []);
		const { ctx, created } = run();
		const groupFrame = (extra: Record<string, unknown>) =>
			frame({ messageType: "group", targetId: "664364260", userId: "42", raw: { sender: { card: "群友" } }, ...extra });
		ctx.emit("asOne:bot-message", groupFrame({ text: "随便聊聊" }));
		await FLUSH();
		expect(created).toHaveLength(0);
		ctx.emit("asOne:bot-message", groupFrame({ text: "在吗", atBot: true }));
		await FLUSH();
		expect(created).toHaveLength(1);
		expect(created[0]!.agentPreset).toBe("chat");
		ctx.disposeAll();
	});

	it("私聊一律唤醒（视为 @），只 steer 一次；没调用工具时兜底回传", async () => {
		fixture([{ route: "private:3187192488", session: "session-a" }], ["session-a"]);
		const { ctx, agents, live, sent } = run();
		ctx.emit("asOne:bot-message", frame({ text: "今天天气不错" }));
		await FLUSH();
		expect(agents.resumed).toEqual(["session-a"]);
		expect(live.get("session-a")!.steers).toHaveLength(1);
		expect(live.get("session-a")!.followups).toHaveLength(0);
		const session = { header: { id: "session-a" } };
		ctx.emit("session/event", session, { type: "turn/start" });
		ctx.emit("session/event", session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "聊星星吧♪" }] } } });
		ctx.emit("session/event", session, { type: "turn/end" });
		await FLUSH();
		expect(sent).toEqual([{ t: { kind: "private", id: "3187192488" }, text: "聊星星吧♪" }]);
		ctx.disposeAll();
	});

	it("群聊：未 @ 且无唤醒词静默；@ 唤醒；命中唤醒词唤醒", async () => {
		fixture([{ route: "group:664364260", session: "session-g" }], ["session-g"]);
		const { ctx, agents, live } = run();
		const groupFrame = (extra: Record<string, unknown>) =>
			frame({ messageType: "group", targetId: "664364260", userId: "42", raw: { sender: { card: "群友" } }, ...extra });
		ctx.emit("asOne:bot-message", groupFrame({ text: "随便聊聊" }));
		await FLUSH();
		expect(agents.resumed).toEqual([]);
		ctx.emit("asOne:bot-message", groupFrame({ text: "在吗", atBot: true }));
		await FLUSH();
		expect(agents.resumed).toEqual(["session-g"]);
		ctx.emit("asOne:bot-message", groupFrame({ text: "爱莉今天好呀" }));
		await FLUSH();
		expect(agents.resumed).toEqual(["session-g"]); // 已 resume，复用句柄
		expect(live.get("session-g")!.steers).toHaveLength(2);
		const first = live.get("session-g")!.steers[0] as { content: { text: string }[] };
		// m25000 合并 bot-assistant 行后，群标记统一为「[群 <id> @] <昵称>：」（原 chat 行只有 [群 id]）。
		expect(first.content[0]!.text).toContain("[群 664364260 @] 群友：");
		ctx.disposeAll();
	});

	it("session 写唯一前缀也能投递", async () => {
		fixture([{ route: "private:3187192488", session: "session-abc" }], ["session-abc12345"]);
		const { ctx, agents } = run();
		ctx.emit("asOne:bot-message", frame());
		await FLUSH();
		expect(agents.resumed).toEqual(["session-abc12345"]);
		ctx.disposeAll();
	});

	it("绑定表损坏 → 当作未绑定（自动建会话失败/成功都不抛异常）", async () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-routing-"));
		temps.push(home);
		const file = join(home, "bot-bindings.json");
		writeFileSync(file, "{oops", "utf8");
		process.env.DSH_HOME = home;
		process.env.AS_ONE_HOME = home;
		process.env.AS_ONE_BOT_BINDINGS = file;
		const { ctx, created } = run();
		ctx.emit("asOne:bot-message", frame());
		await FLUSH();
		// 读不到绑定 → 走未绑定路径自动建会话；损坏文件不得被静默覆盖成空表。
		expect(created).toHaveLength(1);
		expect(readFileSync(file, "utf8")).toBe("{oops");
		ctx.disposeAll();
	});
});

describe("回复回传认领（消息级 rpcId 优先）", () => {
	function chatSetup() {
		fixture([{ route: "private:3187192488", session: "session-a" }], ["session-a"]);
		return run();
	}

	it("插话（回合中途，无新 turn/start）也能认领并回传", async () => {
		const { ctx, agents, live, sent } = chatSetup();
		ctx.emit("asOne:bot-message", frame({ text: "爱莉在吗" }));
		await FLUSH();
		const steered = live.get("session-a")!.steers[0] as { source: { rpcId: string } };
		const session = { header: { id: "session-a" } };
		ctx.emit("session/event", session, { type: "turn/start" });
		ctx.emit("session/event", session, { type: "user/message", data: steered });
		ctx.emit("session/event", session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "在的呀♪" }] } } });
		ctx.emit("session/event", session, { type: "turn/end" });
		await FLUSH();
		expect(sent.map((item) => item.text)).toEqual(["在的呀♪"]);
		expect(agents.resumed).toEqual(["session-a"]);
		ctx.disposeAll();
	});

	it("回合以错误结束 → 不回传", async () => {
		const { ctx, live, sent } = chatSetup();
		ctx.emit("asOne:bot-message", frame({ text: "爱莉在吗" }));
		await FLUSH();
		const session = { header: { id: "session-a" } };
		ctx.emit("session/event", session, { type: "turn/start" });
		ctx.emit("session/event", session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "半截回复" }] } } });
		ctx.emit("session/event", session, { type: "turn/end", data: { reason: { kind: "error" } } });
		await FLUSH();
		expect(sent).toEqual([]);
		expect(live.get("session-a")!.steers).toHaveLength(1);
		ctx.disposeAll();
	});

	it("用户自己在界面发的回合 → 不回传", async () => {
		const { ctx, sent } = chatSetup();
		ctx.emit("asOne:bot-message", frame({ text: "爱莉在吗" }));
		await FLUSH();
		const session = { header: { id: "session-a" } };
		ctx.emit("session/event", session, { type: "turn/start" });
		ctx.emit("session/event", session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "第一回合♪" }] } } });
		ctx.emit("session/event", session, { type: "turn/end" });
		await FLUSH();
		ctx.emit("session/event", session, { type: "turn/start" });
		ctx.emit("session/event", session, { type: "assistant/message", data: { message: { content: [{ type: "text", text: "界面里的回复" }] } } });
		ctx.emit("session/event", session, { type: "turn/end" });
		await FLUSH();
		expect(sent.map((item) => item.text)).toEqual(["第一回合♪"]);
		ctx.disposeAll();
	});
});

describe("群聊唤醒规则：仅 @ 或唤醒词才唤醒", () => {
	function setup() {
		fixture(
			[
				{ route: "private:3187192488", session: "session-a" },
				{ route: "group:664364260", session: "session-b" },
			],
			["session-a", "session-b"],
		);
		return run();
	}

	it("私聊任意消息直接唤醒", async () => {
		const { ctx, agents } = setup();
		ctx.emit("asOne:bot-message", frame({ text: "跑个任务" }));
		await FLUSH();
		expect(agents.resumed).toEqual(["session-a"]);
		ctx.disposeAll();
	});

	it("群聊未 @ → 静默；被 @ → 唤醒", async () => {
		const { ctx, agents } = setup();
		ctx.emit("asOne:bot-message", frame({ messageType: "group", targetId: "664364260", userId: "42" }));
		await FLUSH();
		expect(agents.resumed).toEqual([]);
		ctx.emit("asOne:bot-message", frame({ messageType: "group", targetId: "664364260", userId: "42", atBot: true }));
		await FLUSH();
		expect(agents.resumed).toEqual(["session-b"]);
		ctx.disposeAll();
	});
});
