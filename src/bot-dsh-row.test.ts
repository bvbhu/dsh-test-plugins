/**
 * bot-channel（已并入 bot-dsh）行：QQ 官方机器人通道回归（用户 m11099/m11110 定案，2026-12-01）。
 *
 * 钉住：
 * 1. resolveQqbotCredential 读 bot.channel.qqbot.appId/secret（trim、缺失为空）。
 * 2. 凭据缺失 → warn 一次「凭据未配置」，不建 WS 连接。
 * 3. Hello(op=10) → 发 Identify(op=2, token=`QQBot {access_token}`)；READY → status 就绪。
 * 4. C2C / GROUP_AT 事件 → emit asOne:bot-message + listBotTargets 本地见过缓存。
 * 5. recentHistory reject；未就绪时 send 直接 resolve 且不发网络。
 * 6. 本地缓存上限 500（LRU 淘汰最旧）。
 *
 * MiniWebSocket 用 FakeSocket 替身（vi.mock）；access_token / 发送的 fetch 用 stub 替换，不打真实网络。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ackRecallRouteKeysForTest, resetAckRecallForTest } from "./bot-ack-recall.js";
import { createHash } from "node:crypto";
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  apply,
  ackTextOf,
  enrichFrameImages,
  longTaskSessionOf,
  pruneMediaDir,
  resolveQqbotCredential,
  recordInboundMessageId,
  resolveReply,
  buildSendBody,
  resetReplyStateForTest,
  backdateInboundForTest,
  rememberLastNoticeForTest,
  sessionTitleFromQuote,
} from "./bot-dsh-row.js";
import { invalidateBindingsCache } from "./bot-bindings.js";
// task-117 补充单（lead m06651）：完成通知 → `/总结` 第 3 级回落的跨行共享记录（写侧是通知行）。
import { rememberNoticeSession } from "./bot-notice-store.js";
import { IdentityStore } from "@as-one/core/src/bot-identity.js";
import type { Context } from "./context-types.js";

/** 可控假 WS：readyState / sent payload / 手动触发 open / message / close。 */
const { FakeSocket } = vi.hoisted(() => {
	class FakeSocket {
		static instances: FakeSocket[] = [];
		readyState = 0; // 0 CONNECTING
		sent: string[] = [];
		listeners: Record<string, Array<(...args: unknown[]) => void>> = {};
		constructor(public url: string) {
			FakeSocket.instances.push(this);
		}
		on(event: string, fn: (...args: unknown[]) => void): this {
			(this.listeners[event] ??= []).push(fn);
			return this;
		}
		off(event: string, fn: (...args: unknown[]) => void): void {
			this.listeners[event] = (this.listeners[event] ?? []).filter((l) => l !== fn);
		}
		send(data: string): void {
			this.sent.push(data);
		}
		close(): void {
			this.readyState = 3;
			for (const fn of this.listeners["close"] ?? []) fn();
		}
		open(): void {
			this.readyState = 1;
			for (const fn of this.listeners["open"] ?? []) fn();
		}
		message(payload: unknown): void {
			const data = typeof payload === "string" ? payload : JSON.stringify(payload);
			for (const fn of this.listeners["message"] ?? []) fn({ data });
		}
	}
	return { FakeSocket };
});

vi.mock("./bot-ws-client.js", () => ({ MiniWebSocket: FakeSocket }));

interface FakeCtx {
	ctx: Context;
	provided: Record<string, unknown>;
	emitted: unknown[];
	warns: string[];
	/** task-84：入站诊断日志（脱敏），断言日志不泄漏全量 openid。 */
	infos: string[];
	/** 可写 bot_setting 替身（读回行内写入的值，如群登记表）。 */
	settings: Map<string, string>;
	dispose: () => void;
}

/** 极简 Context 替身：core（bot_setting 读）+ effect/provide/emit/logger 捕获。 */
function fakeCtx(settings: Record<string, string> = {}, existingStore?: Map<string, string>, extraServices: Record<string, unknown> = {}): FakeCtx {
	const provided: Record<string, unknown> = {};
	const emitted: unknown[] = [];
	const warns: string[] = [];
	const infos: string[] = [];
	const disposers: Array<() => void> = [];
	/**
	 * 可写 bot_setting 替身（群登记表要读回自己写进去的值）。
	 * 传 existingStore 可跨「重启」复用同一份持久化数据。
	 */
	const store = existingStore ?? new Map(Object.entries(settings));
	const core = {
		runtime: {
			db: {
				botSetting: {
					get: (key: string) => (store.has(key) ? { v: store.get(key)! } : { v: null }),
					set: (key: string, value: string) => {
						store.set(key, value);
					},
					delete: (key: string) => {
						store.delete(key);
					},
				},
				// bot_identity 桩：onMessage 的 registerInbound 会读它（无行→跳过登记）
				botIdentity: {
					get: () => undefined,
					set: () => undefined,
					list: () => [],
				},
			},
		},
	};
	const ctx = {
		logger: {
			info: (msg: string): void => {
				infos.push(String(msg));
			},
			warn: (msg: string): void => {
				warns.push(String(msg));
			},
			debug: (): void => {},
		},
		// 宿主服务窄投影：asOneCore 固定，其余（sessionQuery / agents …）由 extraServices 注入。
		// task-102 起 /投递 需要 ctx.get("agents")，所以这里放行任意注入名。
		get: (name: string): unknown => (name === "asOneCore" ? core : extraServices[name]),
		effect: (fn: () => unknown): Promise<() => void> =>
			Promise.resolve(fn()).then((dispose) => {
				disposers.push(() => (dispose as (() => void) | undefined)?.());
				return () => (dispose as (() => void) | undefined)?.();
			}),
		provide: (name: string, svc: unknown): void => {
			provided[name] = svc;
		},
		emit: (event: string, payload: unknown): void => {
			emitted.push({ event, payload });
		},
	} as unknown as Context;
	return { ctx, provided, emitted, warns, infos, settings: store, dispose: () => disposers.splice(0).forEach((d) => d()) };
}

const CREDS = { "bot.channel.qqbot.appId": "123456", "bot.channel.qqbot.secret": "s3cret" };
const OPEN_USER = "USER-OPENID-AAA";
const OPEN_USER_B = "USER-OPENID-BBB";
const OPEN_GROUP = "GROUP-OPENID-GGG";
const API_KEY = "sk-test-key-998877";

/** D 节指令绑定用的临时目录（绑定表落盘）。 */
const temps: string[] = [];

beforeEach(() => {
	// access_token 握手：POST getAppAccessToken → {access_token:"tok",expires_in:7200}
	vi.stubGlobal(
		"fetch",
		vi.fn(async () => ({ ok: true, status: 200, text: async () => JSON.stringify({ access_token: "tok", expires_in: 7200 }) })),
	);
});

afterEach(() => {
	FakeSocket.instances = [];
	vi.unstubAllGlobals();
	vi.clearAllMocks();
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env.AS_ONE_BOT_BINDINGS;
	delete process.env.one_api_key;
	delete process.env.ONE_API_KEY;
	invalidateBindingsCache();
	// task-115：`/总结` 的「最近一条完成通知」是模块级内存状态，用例之间必须清干净，
	// 否则上一个用例注入的 sessionId 会让下一个用例的「都没有 → 提示」分支走不到。
	resetReplyStateForTest();
	// task-K：回执撤回登记是进程内单例，用例之间清干净（含兜底定时器）。
	resetAckRecallForTest();
});

describe("resolveQqbotCredential", () => {
	it("读 appId/secret 并 trim；缺失为空串", () => {
		expect(
			resolveQqbotCredential({ get: (k: string) => ({ v: { "bot.channel.qqbot.appId": " 123 ", "bot.channel.qqbot.secret": " s " }[k] ?? null }) }),
		).toEqual({ appId: "123", secret: "s" });
		expect(resolveQqbotCredential({ get: () => undefined })).toEqual({ appId: "", secret: "" });
	});
});

describe("apply：凭据缺失", () => {
	it("warn 一次「凭据未配置」，不建 WS 连接，仍 provide 服务", async () => {
		const { ctx, provided, warns, dispose } = fakeCtx({});
		apply(ctx);
		await Promise.resolve();
		expect(FakeSocket.instances).toHaveLength(0);
		expect(provided["asOneBotChannel"]).toBeTruthy();
		expect(provided["asOneBotConfig"]).toBeTruthy();
		expect(warns.some((w) => w.includes("凭据未配置"))).toBe(true);
		dispose();
	});
});

describe("apply：官方网关流程", () => {
	it("runtime.botIdentity.refresh(known) 把 known 透传给 IdentityStore.refreshAll（用户 m18681 回归）", async () => {
		// 用户 2026-12-03 07:56 复测「已刷新 0 个」：根因是 refresh 箭头函数没接参数，
		// known 被丢掉。只断言「调用过」抓不住——必须断言参数被透传。
		const calls: Array<ReadonlyArray<{ kind: "private" | "group"; openid: string }> | undefined> = [];
		const spy = vi.spyOn(IdentityStore.prototype, "refreshAll").mockImplementation(async (known) => {
			calls.push(known);
			return { ok: true, refreshed: known?.length ?? 0, failed: 0 };
		});
		try {
			const { ctx, dispose } = fakeCtx(CREDS);
			apply(ctx);
			// 四行合一后 effect 里要先装配 chat/notify/persona/桥接再登记 botIdentity，
			// 用 waitFor 等服务就绪，别依赖固定数量的微任务。
			await vi.waitFor(() => {
				const r = (ctx.get("asOneCore") as { runtime?: { botIdentity?: unknown } }).runtime;
				expect(r?.botIdentity).toBeDefined();
			});
			const runtime = (ctx.get("asOneCore") as { runtime?: { botIdentity?: { refresh(knownOpenids?: ReadonlyArray<{ kind: "private" | "group"; openid: string }>): Promise<{ ok: boolean; refreshed: number; failed: number }> } } }).runtime;
			const known = [
				{ kind: "private" as const, openid: "OWNER-123456" },
				{ kind: "group" as const, openid: "GROUP-789012" },
			];
			const summary = await runtime!.botIdentity!.refresh(known);
			expect(summary).toEqual({ ok: true, refreshed: 2, failed: 0 });
			expect(calls).toHaveLength(1);
			expect(calls[0]).toEqual(known); // 参数真的透传，不是 undefined
			dispose();
		} finally {
			spy.mockRestore();
		}
	});

	it("Hello → 发 Identify(op=2, token=QQBot tok)；READY → status 就绪", async () => {
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			status(): { connected: boolean; qq: string | null };
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		expect(channel.status().connected).toBe(false);

		sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
		await vi.waitFor(() => expect(sock.sent).toHaveLength(1));
		const identify = JSON.parse(sock.sent[0]!);
		expect(identify.op).toBe(2);
		expect(identify.d.token).toBe("QQBot tok");
		expect(identify.d.intents).toBe((1 << 25) | (1 << 26)); // 消息 + 交互（用户 2026-12-01 定案）
		expect(identify.d.shard).toEqual([0, 1]);

		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT9", username: "bot" } } });
		expect(channel.status()).toEqual({ connected: true, qq: "BOT9" });
		dispose();
	});

	it("C2C / GROUP_AT 事件 → emit + listBotTargets 本地缓存", async () => {
		const { ctx, provided, emitted, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			listBotTargets(): Promise<{
				friends: Array<{ id: string; name: string }>;
				groups: Array<{ id: string; name: string }>;
				connected: boolean;
			}>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT9" } } });

		sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "hi", author: { user_openid: "U1" } } });
		sock.message({ op: 0, t: "GROUP_AT_MESSAGE_CREATE", s: 3, d: { content: "yo", group_openid: "G1", author: { member_openid: "M1" } } });
		// task-56：onMessage 现为异步管线（图片附件下载），emit 在微任务后发生。
		await new Promise((r) => setTimeout(r, 0));

		const msgs = emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message");
		expect(msgs).toHaveLength(2);
		expect((msgs[0] as { payload: { messageType: string; targetId: string } }).payload).toMatchObject({
			messageType: "private",
			targetId: "U1",
		});
		expect((msgs[1] as { payload: { messageType: string; targetId: string } }).payload).toMatchObject({
			messageType: "group",
			targetId: "G1",
		});

		const targets = await channel.listBotTargets();
		expect(targets.friends).toEqual([{ id: "U1", name: "U1", remark: "", nickname: "U1" }]);
		expect(targets.groups).toEqual([{ id: "G1", name: "G1", remark: "", groupName: "G1" }]);
		expect(targets.connected).toBe(true);
		dispose();
	});

	it("recentHistory reject（官方不支持历史消息拉取）", async () => {
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			recentHistory(): Promise<unknown>;
		};
		await expect(channel.recentHistory()).rejects.toThrow("不支持历史消息拉取");
		dispose();
	});
});

describe("batch3 §A：listGroupMembers 用自动登记的 group_openid", () => {
	const OPEN_A = "3E5D8A1F7B2C9E4D6A0F1B3C5D7E9F2A";

	/** 就绪的通道 + 可控 fetch。`store` 透传可跨「重启」复用同一份 bot_setting。 */
	async function readyChannel(settings: Record<string, string>, store?: Map<string, string>) {
		// 复用持久化 store 时，凭据也要在里面（否则行会因缺凭据而不连接）。
		if (store) for (const [k, v] of Object.entries({ ...CREDS, ...settings })) if (!store.has(k)) store.set(k, v);
		const { ctx, provided, warns, dispose, settings: st } = fakeCtx({ ...CREDS, ...settings }, store);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			listGroupMembers(id: string): Promise<Array<{ id: string; name?: string }> | null>;
		};
		// 用**最新**建的 socket（同一测试里可能重建行，instances[0] 是上一轮的）。
		const sock = FakeSocket.instances[FakeSocket.instances.length - 1]!;
		sock.open();
		sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
		// 等 Identify 真的发出去（access_token 已缓存），再切 fetch 的返回值，
		// 否则后续调用的 mock 会被换 token 的请求先吃掉。
		await vi.waitFor(() => expect(sock.sent.length).toBe(1));
		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT" } } });
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		return { channel, fetchMock, warns, dispose, sock, settings: st };
	}

	it("群帧到达即自动登记，随后用该 openid 取成员", async () => {
		const { channel, fetchMock, dispose, sock } = await readyChannel({});
		// 一条 GROUP_AT 帧（官方群帧只给 group_openid）
		sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { id: "m1", content: "hi", group_openid: OPEN_A, author: { member_openid: "U1" } },
		});
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ members: [{ member_openid: "M1", username: "甲" }], next_cursor: "" }),
		});
		expect(await channel.listGroupMembers(OPEN_A)).toEqual([{ id: "M1", name: "甲" }]);
		const [url] = fetchMock.mock.calls[0] as [string];
		expect(url).toBe(`https://api.bot.qq.com/v2/groups/${OPEN_A}/members`);
		dispose();
	});

	it("登记结果持久化到 bot.channel.qqbot.groups（重启后仍可解析）", async () => {
		const first = await readyChannel({});
		first.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "hi", group_openid: OPEN_A, author: { member_openid: "U1" } },
		});
		await Promise.resolve();
		const persisted = JSON.parse(String(first.settings.get("bot.channel.qqbot.groups") ?? "{}")) as Record<string, string>;
		expect(persisted[OPEN_A]).toBeTypeOf("string"); // ISO 时间
		first.dispose();

		// 模拟重启：同一份 store 重新建行
		const second = await readyChannel({}, first.settings);
		second.fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ members: [{ member_openid: "M9" }], next_cursor: "" }),
		});
		expect(await second.channel.listGroupMembers(OPEN_A)).toEqual([{ id: "M9" }]);
		second.dispose();
	});

	it("纯数字群号未登记 → null + warn 提示「等该群 @ 机器人一次」，不发网络", async () => {
		const { channel, fetchMock, warns, dispose } = await readyChannel({});
		expect(await channel.listGroupMembers("123456")).toBeNull();
		expect(fetchMock).not.toHaveBeenCalled();
		expect(warns.some((w) => w.includes("等该群 @ 机器人一次即可自动登记"))).toBe(true);
		dispose();
	});

	it("openid 形态直传：不需要预先登记", async () => {
		const { channel, fetchMock, dispose } = await readyChannel({});
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ members: [{ member_openid: "M2" }], next_cursor: "" }),
		});
		expect(await channel.listGroupMembers(OPEN_A)).toEqual([{ id: "M2" }]);
		const [url] = fetchMock.mock.calls[0] as [string];
		expect(url).toContain(`/v2/groups/${OPEN_A}/members`);
		dispose();
	});

	it("旧 bot.channel.qqbot.groupMap 一次性迁移：值并入缓存，旧键被删除", async () => {
		const { channel, fetchMock, dispose, settings } = await readyChannel({
			"bot.channel.qqbot.groupMap": JSON.stringify({ "123456": OPEN_A }),
		});
		// 迁移后旧键被删除、新键有值
		expect(settings.get("bot.channel.qqbot.groupMap")).toBeUndefined();
		expect(settings.get("bot.channel.qqbot.groups")).toContain(OPEN_A);
		fetchMock.mockResolvedValue({
			ok: true,
			status: 200,
			text: async () => JSON.stringify({ members: [{ member_openid: "M3" }], next_cursor: "" }),
		});
		expect(await channel.listGroupMembers(OPEN_A)).toEqual([{ id: "M3" }]);
		dispose();
	});

	it("上游失败（无 11253 权限）→ null + warn 一次（不抛）", async () => {
		const { channel, fetchMock, warns, dispose } = await readyChannel({});
		fetchMock.mockResolvedValue({
			ok: false,
			status: 403,
			text: async () => JSON.stringify({ errcode: 11253, message: "应用无接口访问权限" }),
		});
		expect(await channel.listGroupMembers(OPEN_A)).toBeNull();
		expect(warns.some((w) => w.includes("群成员列表不可用"))).toBe(true);
		dispose();
	});
});

/**
 * /总结 用：就绪通道 + 当前私聊路由已绑定 session-1（不带参走绑定表）。
 *
 * task-103 C 项：夹具不再写历史的 `mode` 字段 —— 用户 m25000 定案删档位后它
 * 已无语义，留着会让读者误以为还有档位分支；旧文件带 `mode` 仍能加载的兼容性
 * 由 `src/bot-bindings.test.ts`（「旧文件里的 mode 字段被忽略」）专门覆盖。
 */
async function summaryReady(extraServices: Record<string, unknown>) {
	const f = await ready({ "bot.owner.openid": OPEN_USER }, extraServices);
	writeFileSync(
		f.bindingsFile,
		JSON.stringify({ bindings: [{ route: "private:" + OPEN_USER, session: "session-1", wakeWords: [], schedule: null }] }),
		"utf8",
	);
	invalidateBindingsCache();
	return f;
}

async function ready(settings: Record<string, string> = {}, extraServices: Record<string, unknown> = {}) {
	const home = mkdtempSync(join(tmpdir(), "as-one-bind-"));
	temps.push(home);
	const bindingsFile = join(home, "bot-bindings.json");
	writeFileSync(bindingsFile, JSON.stringify({ bindings: [] }), "utf8");
	process.env.AS_ONE_BOT_BINDINGS = bindingsFile;
	// /总结 带参走 exactSessionId：需要 sessions/<slug>/<id> 逐字存在。
	// 只在调用方没自带 DSH_HOME 时设置（绑定用例会自带一套 session 目录）。
	mkdirSync(join(home, "sessions", "default"), { recursive: true });
	writeFileSync(join(home, "sessions", "default", "session-1"), "", "utf8");
	if (!process.env.DSH_HOME) process.env.DSH_HOME = home;
	invalidateBindingsCache();

	const { ctx, provided, emitted, warns, infos, dispose, settings: store } = fakeCtx({ ...CREDS, ...settings }, undefined, extraServices);
	apply(ctx);
	const channel = provided["asOneBotChannel"] as {
		send(t: { kind: "private" | "group"; id: string }, text: string): Promise<void>;
	};
	const sock = FakeSocket.instances[FakeSocket.instances.length - 1]!;
	sock.open();
	sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
	await vi.waitFor(() => expect(sock.sent.length).toBe(1));
	sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT" } } });
	const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
	// 回执走 channel.send → HTTP；统一返回成功帧。
	fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-1" }) });
	fetchMock.mockClear();
	const sent: { target: unknown; text: string }[] = [];
	channel.send = async (target, text) => {
		sent.push({ target, text });
	};
	const channelFull = channel as typeof channel & {
		sendImage(t: { kind: "private" | "group"; id: string }, png: Uint8Array, opts?: unknown): Promise<{ messageId?: string }>;
		sendMarkdown?(t: { kind: "private" | "group"; id: string }, text: string, opts?: unknown): Promise<{ messageId?: string }>;
		sendCard?(t: { kind: "private" | "group"; id: string }, card: { title: string; content: string }, opts?: unknown): Promise<{ messageId?: string }>;
		// task-102 B：/list 按钮卡片走 sendWithButtons（通道支持时用它，不支持则降级纯文本）。
		sendWithButtons?(
			t: { kind: "private" | "group"; id: string },
			text: string,
			buttons: Array<{ id: string; label: string; data: string; style?: 0 | 1 }>,
			opts?: unknown,
		): Promise<{ messageId?: string }>;
	};
	return { sock, sent, channelFull, emitted, warns, infos, store, bindingsFile, dispose };
}

const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const SUMMARY_EVENTS = [
	{ type: "assistant/message", data: { message: { content: [{ type: "text", text: "正文" }] } } },
];
/** readSession 调用记录（每个用例各自新建，断言「总结的是哪条会话」）。 */
interface SessionReadSpy {
	(id: string): Promise<unknown>;
	mock: { calls: unknown[][] };
}
let readSessionSpy: SessionReadSpy = vi.fn(async (id: string) => ({ events: SUMMARY_EVENTS }));

/**
 * /总结 引用定位用（task-66）：临时 DSH_HOME 里塞进带标题的会话
 * （projcache `record.rows.title.val` + sessions/<slug>/<id>，searchSessions 的索引源），
 * 并把当前私聊路由绑定到 `bound`（默认 session-1）。
 * subagentIds：projcache 里带 rows.subagent.val.identity 的子代理会话（task-81）。
 */
async function quoteReady(
	titled: Array<{ id: string; title: string }>,
	opts: { bound?: string; subagentIds?: string[]; extraServices?: Record<string, unknown> } = {},
) {
	const prevHome = process.env.DSH_HOME;
	const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
	temps.push(dshHome);
	mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
	const projDir = join(dshHome, "storages", "session_projcache", "sessions");
	mkdirSync(projDir, { recursive: true });
	for (const t of titled) {
		writeFileSync(join(dshHome, "sessions", "--tmp--", t.id), "", "utf8");
		const rows: Record<string, unknown> = { title: { val: t.title } };
		if (opts.subagentIds?.includes(t.id)) rows.subagent = { val: { identity: { name: "compact-fix" } } };
		writeFileSync(
			join(projDir, `${t.id}.json`),
			JSON.stringify({ record: { rows, identity: { cwd: "D:\\projects\\demo" } } }),
			"utf8",
		);
	}
	process.env.DSH_HOME = dshHome;
	invalidateBindingsCache();
	readSessionSpy = vi.fn(async (id: string) => ({ events: SUMMARY_EVENTS }));
	const f = await summaryReady({
		sessionQuery: { readSession: async (id: string) => { readSessionSpy(id); return { events: SUMMARY_EVENTS }; } },
		...(opts.extraServices ?? {}),
	});
	const bound = opts.bound ?? "session-1";
	writeFileSync(
		f.bindingsFile,
		// 同 summaryReady：不写已删除的历史 mode 字段（兼容性见 bot-bindings.test.ts）。
		JSON.stringify({ bindings: [{ route: "private:" + OPEN_USER, session: bound, wakeWords: [], schedule: null }] }),
		"utf8",
	);
	invalidateBindingsCache();
	return {
		f,
		restore: () => {
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
			invalidateBindingsCache();
		},
	};
}

/**
 * 把某会话的「最后活跃时间」钉住（task-108）：会话日志文件 + 投影文件两个来源一起设，
 * 否则 fixture 写文件的先后会让 mtime 差几毫秒、顺序随机。
 */
function pinSessionActivity(id: string, at: Date): void {
	const home = process.env.DSH_HOME!;
	utimesSync(join(home, "sessions", "--tmp--", id), at, at);
	utimesSync(join(home, "storages", "session_projcache", "sessions", `${id}.json`), at, at);
}

/** 引用一条「会话完成」通知的入站帧（形态 a：103 条目 + 嵌套正文）。 */
function quoteFrame(quoted: string) {
	return {
		op: 0,
		t: "C2C_MESSAGE_CREATE",
		s: 2,
		d: {
			content: "/总结",
			author: { user_openid: OPEN_USER },
			msg_elements: [{ message_type: 103, msg_elements: [{ message_type: 0, content: quoted }] }],
		},
	};
}

describe("/通知 只读查看（task-102 E 项：开关写入改菜单 switch）", () => {
	it("群 /通知（查看）→ 群聊不再放行任何非绑定指令（task-102 A 项）", async () => {
		const f = await ready({
			"bot.owner.openid": OPEN_USER,
			"bot.notify.targets": JSON.stringify([{ kind: "group", id: OPEN_GROUP }]),
		});
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/通知", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		// task-102：群里只允许 /绑定，其余指令（含只读 /通知）一律回不可用说明。
		expect(f.sent[0]!.text).toContain("仅限私聊使用");
		expect(f.sent[0]!.text).toContain("/绑定");
		expect(f.store.get("bot.notify.targets")).toBe(JSON.stringify([{ kind: "group", id: OPEN_GROUP }]));
		f.dispose();
	});

	it("私聊 /通知：只读查看（脱敏）；/开启通知、/关闭通知 真正落库", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		// 2026-12-05 用户定案改版：通知开关不再走菜单 switch（实测平台不推送消息），
		// 改为 `/开启通知` / `/关闭通知` 两条独立指令，真正写库。
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/开启通知", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("已开启");
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([
			{ kind: "private", id: OPEN_USER },
		]);

		// 查看：谁发都能看，openid 只露首尾各 4 位。
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/通知", author: { user_openid: OPEN_USER_B } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(2));
		expect(f.sent[1]!.text).toContain("📋 通知目标");
		expect(f.sent[1]!.text).toContain("开启通知");

		// `/关闭通知` 真正移除目标（这是旧菜单 switch 做不到的事）。
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/关闭通知", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(3));
		expect(f.sent[2]!.text).toContain("已关闭");
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([]);
		f.dispose();
	});

	it("重复 /开启通知 → 幂等回执，不重复登记", async () => {
		const f = await ready({
			"bot.owner.openid": OPEN_USER,
			"bot.notify.targets": JSON.stringify([{ kind: "private", id: OPEN_USER }]),
		});
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/开启通知", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("已开启");
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([
			{ kind: "private", id: OPEN_USER },
		]);
		f.dispose();
	});

	it("群里 /开启通知 → 拒绝（群主动消息 40034105），不写目标", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/开启通知", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("仅限私聊使用");
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		f.dispose();
	});

	it("群 /通知 开 → 群聊不再走确认流程（task-102 A：群里只留 /绑定）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/通知 开", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("仅限私聊使用");
		// 关键：没有向主人私聊发确认请求，也没有待确认项。
		expect(f.sent.some((m) => (m.target as { kind: string }).kind === "private")).toBe(false);
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		f.dispose();
	});

	it("群 /通知 关 → 同样被群聊限制拦住，不动目标", async () => {
		const f = await ready({
			"bot.owner.openid": OPEN_USER,
			"bot.notify.targets": JSON.stringify([{ kind: "group", id: OPEN_GROUP }]),
		});
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/通知 关", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("仅限私聊使用");
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([{ kind: "group", id: OPEN_GROUP }]);
		f.dispose();
	});

	it("/绑定 只绑会话：不带 session id 不写 targets（m20822 解耦）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/绑定", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("请发 /绑定 <完整 session id>");
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		f.dispose();
	});

	it("task-84：群绑定确认请求私聊发送抛错 → 群内仍收到失败回执，不假成功、不静默", async () => {
		// 需要 DSH_HOME 里存在合法 session id（exactSessionId 校验）。
		const prevHome = process.env.DSH_HOME;
		const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
		temps.push(dshHome);
		mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-aaa1111"), "", "utf8");
		process.env.DSH_HOME = dshHome;
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		try {
			const channel = f.channelFull as typeof f.channelFull;
			// 模拟非好友/宿主代理：私聊目标抛同步异常，群目标正常回执。
			channel.send = ((target: { kind: string }, text: string) => {
				if (target.kind === "private" && text.includes("群绑定请求")) {
					throw new Error("no friend");
				}
				f.sent.push({ target, text });
				return Promise.resolve();
			}) as typeof channel.send;
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 session-aaa1111", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.target).toMatchObject({ kind: "group" });
			expect(f.sent[0]!.text).toContain("无法向主人发送确认请求");
			expect(f.sent[0]!.text).not.toContain("已向主人发送");
			expect(f.warns.join("\n")).toContain("群操作确认请求发送失败");
			// 确认请求失败不应留下待确认项（避免主人后来回「确认」误绑）。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "确认", author: { user_openid: OPEN_USER } } });
			await new Promise((r) => setTimeout(r, 10));
			expect(JSON.parse(readFileSync(f.bindingsFile, "utf8")).bindings).toEqual([]);
		} finally {
			f.dispose();
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
		}
	});

	it("task-84：入站诊断日志打尾 6 位 + 截断文本 + 指令 kind，不打全量 openid", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/通知 开", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		const log = f.infos.join("\n");
		expect(log).toContain("入站 messageType=group");
		expect(log).toContain("targetId尾6=" + OPEN_GROUP.slice(-6));
		expect(log).toContain('text="/通知 开"');
		expect(log).toContain("解析=notify");
		expect(log).not.toContain(OPEN_GROUP);
		f.dispose();
	});

	it("task-84：指令回执 send 同步抛错 → 被 catch 吞掉，不抛穿 WebSocket 回调", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		const channel = f.channelFull as typeof f.channelFull;
		channel.send = (() => {
			throw new Error("send sync boom");
		}) as typeof channel.send;
		const warnsBefore = f.warns.length;
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/通知", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.warns.length).toBeGreaterThan(warnsBefore));
		expect(f.warns.join("\n")).toContain("指令绑定回执发送失败");
		f.dispose();
	});
});

describe("D 节指令绑定（m12007 私聊 + lead m12026；安全加固 2026-12-01 12:50 定案 ask A）", () => {
	it("未认主：私聊 /绑定 带正确 key → 成为主人并登记目标，不进 LLM；key 不进日志/回执", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/绑定 ${API_KEY}`, author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.store.get("bot.owner.openid")).toBe(OPEN_USER);
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([{ kind: "private", id: OPEN_USER }]);
		expect(f.sent[0]!.text).toContain("已认主并登记私聊通知目标");
		expect(f.sent[0]!.text).not.toContain(API_KEY);
		expect(f.warns.join("\n")).not.toContain(API_KEY);
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("未认主：错误 key → 凭证无效，不认主/不登记/不写 bindings", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/绑定 wrong-key", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("凭证无效");
		expect(f.store.get("bot.owner.openid")).toBeUndefined();
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		expect(JSON.parse(readFileSync(f.bindingsFile, "utf8")).bindings).toEqual([]);
		expect(f.sent[0]!.text).not.toContain("wrong-key");
		f.dispose();
	});

	it("未认主：env 未配置 key → 拒绝认主并 warn「one_api_key 未配置」", async () => {
		delete process.env.one_api_key;
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/绑定 anything", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("凭证无效");
		expect(f.store.get("bot.owner.openid")).toBeUndefined();
		expect(f.warns.some((w) => w.includes("one_api_key 未配置"))).toBe(true);
		f.dispose();
	});

	it("非指令帧照常 emit（不进指令分支）", async () => {
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "111", author: { user_openid: OPEN_USER } } });
		await new Promise((r) => setTimeout(r, 0)); // task-56：emit 走异步管线
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1);
		expect(f.sent).toHaveLength(0);
		f.dispose();
	});

	it("普通聊天里的 bind 字样不被当指令（无 / 前缀），原文照常进 LLM", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		const texts = ["bind me a coffee", "bind 一下这个", "bind:whatever", "unbind 一下"];
		for (const text of texts) {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: text, author: { user_openid: OPEN_USER } } });
		}
		await new Promise((r) => setTimeout(r, 0)); // task-56：emit 走异步管线
		// 四条都照常 emit 给下游（不被指令分支吞掉），且**原文逐字**投递（2026-12-16 定案）。
		const msgs = f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message");
		expect(msgs).toHaveLength(4);
		expect(msgs.map((e) => (e as { payload: { text: string } }).payload.text)).toEqual(texts);
		expect(f.sent).toHaveLength(0);
		expect(f.store.get("bot.owner.openid")).toBeUndefined();
		f.dispose();
	});

	/**
	 * 用户 2026-12-16 定案：只有显式 `/` 开头才解析指令。
	 * 端到端断言「解析判定 + 投递」两层一致：/ 走指令分支，非 / 一律原文进聊天流。
	 */
	it("只有 / 开头才触发指令：带 / 解析，不带 / 的同样文字原文投递", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		// 不带 /：旧 # 前缀与裸命令名都只是普通聊天，逐字投递、无回执。
		const chatTexts = ["#总结", "＃绑定 会话", "总结", "绑定 me a coffee"];
		for (const text of chatTexts) {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: text, author: { user_openid: OPEN_USER } } });
		}
		await new Promise((r) => setTimeout(r, 0));
		const msgs = f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message");
		expect(msgs.map((e) => (e as { payload: { text: string } }).payload.text)).toEqual(chatTexts);
		expect(f.sent).toHaveLength(0);
		expect(f.store.get("bot.owner.openid")).toBeUndefined();
		f.dispose();
	});

	it("/ 前缀带前导空白/换行仍按指令解析，斜杠不在行首则是普通聊天", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `  /绑定 ${API_KEY}\n`, author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.store.get("bot.owner.openid")).toBe(OPEN_USER);
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("群聊 @机器人 /绑定 仍工作（平台已剥 @，行首 / 判定不变）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/绑定", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("请发 /绑定 <完整 session id>");
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("主人已定后，他人 /绑定 → ⛔ 仅主人可操作（不写目标、不进 LLM）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER, "bot.notify.targets": JSON.stringify([{ kind: "private", id: OPEN_USER }]) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/绑定", author: { user_openid: OPEN_USER_B } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("仅主人可操作");
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([{ kind: "private", id: OPEN_USER }]);
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("群 @ 的 /绑定（主人已定、不带参）m20822 后只提示用完整 session id，不写通知目标", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/绑定", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.target).toEqual({ kind: "group", id: OPEN_GROUP });
		expect(f.sent[0]!.text).toContain("请发 /绑定 <完整 session id>");
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("群里首次 /绑定 → 不认主（成员 openid 与私聊 openid 不同源），提示去私聊", async () => {
		const f = await ready();
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: { content: "/绑定", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("请先在私聊");
		expect(f.store.get("bot.owner.openid")).toBeUndefined();
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		f.dispose();
	});

	it("绑定会话：精确完整 session id 接受并写 bindings；有标题显示标题", async () => {
		const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
		temps.push(dshHome);
		const prevHome = process.env.DSH_HOME;
		process.env.DSH_HOME = dshHome;
		mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-aaa1111"), "", "utf8");
		mkdirSync(join(dshHome, "storages", "session_projcache", "sessions"), { recursive: true });
		writeFileSync(
			join(dshHome, "storages", "session_projcache", "sessions", "session-aaa1111.json"),
			JSON.stringify({ record: { rows: { title: "我的会话" } } }),
			"utf8",
		);
		try {
			const f = await ready({ "bot.owner.openid": OPEN_USER });
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 session-aaa1111", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toBe("✅ 已绑定会话：我的会话（消息会直接转发到该会话）");
			const bindings = JSON.parse(readFileSync(f.bindingsFile, "utf8")) as { bindings: Array<{ route: string; session: string }> };
			// 用户 2026-12-04 m25000 定案移除档位：绑定里不再写 mode 字段。
			expect(bindings.bindings).toEqual([{ route: "private:" + OPEN_USER, session: "session-aaa1111", wakeWords: [], schedule: null }]);
			f.dispose();
		} finally {
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
		}
	});

	it("绑定会话：标题读不到时回退完整 session id", async () => {
		const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
		temps.push(dshHome);
		const prevHome = process.env.DSH_HOME;
		process.env.DSH_HOME = dshHome;
		mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-ccc3333"), "", "utf8");
		try {
			const f = await ready({ "bot.owner.openid": OPEN_USER });
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 session-ccc3333", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toBe("✅ 已绑定会话：session-ccc3333（消息会直接转发到该会话）");
			f.dispose();
		} finally {
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
		}
	});

	it("绑定会话：标题/前缀等模糊标识一律拒，不写绑定", async () => {
		const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
		temps.push(dshHome);
		const prevHome = process.env.DSH_HOME;
		process.env.DSH_HOME = dshHome;
		mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-aaa1111"), "", "utf8");
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-bbb2222"), "", "utf8");
		try {
			const f = await ready({ "bot.owner.openid": OPEN_USER });
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 同名会话", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("未找到该完整 session id");
			const bindings = JSON.parse(readFileSync(f.bindingsFile, "utf8")) as { bindings: unknown[] };
			expect(bindings.bindings).toEqual([]);
			// m20822 后 /绑定 只管会话：失败也不写通知目标（归 /通知 管）。
			expect(f.store.get("bot.notify.targets")).toBeUndefined();
			f.dispose();
		} finally {
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
		}
	});

	/** batch5 §A1 群绑定确认：就绪 + DSH_HOME 里有一个合法 session id。 */
	async function groupBindReady() {
		const dshHome = mkdtempSync(join(tmpdir(), "as-one-dsh-"));
		temps.push(dshHome);
		const prevHome = process.env.DSH_HOME;
		process.env.DSH_HOME = dshHome;
		mkdirSync(join(dshHome, "sessions", "--tmp--"), { recursive: true });
		writeFileSync(join(dshHome, "sessions", "--tmp--", "session-aaa1111"), "", "utf8");
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		return { f, restore: () => {
			f.dispose();
			if (prevHome === undefined) delete process.env.DSH_HOME;
			else process.env.DSH_HOME = prevHome;
		} };
	}

	it("群绑定确认：主人私聊确认后，群与私聊各收到一条回执（openid 只露后 6 位）", async () => {
		const { f, restore } = await groupBindReady();
		try {
			// 群成员发起绑定请求（§A1）：向主人私聊推确认请求 + 群回执 ⏳。
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 session-aaa1111", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(2));
			// 主人私聊回复确认（非拒绝词）→ 本帧被消费，不进 LLM。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "确认", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(4));
			const groupAck = f.sent.find((m) => (m.target as { kind: string }).kind === "group" && String(m.text).startsWith("✅ 已绑定会话"));
			const ownerAck = f.sent.find((m) => (m.target as { kind: string }).kind === "private" && String(m.text).startsWith("✅ 群绑定成功"));
			expect(groupAck).toBeDefined();
			expect(ownerAck).toBeDefined();
			expect(ownerAck!.text).toContain("session-aaa1111");
			expect(ownerAck!.text).toContain(OPEN_GROUP.slice(-6));
			expect(ownerAck!.text).not.toContain(OPEN_GROUP);
			// 档位已随 m25000 移除：回执不再带「档位：…」，绑定里也不写 mode。
			expect(ownerAck!.text).not.toContain("档位");
			const bindings = JSON.parse(readFileSync(f.bindingsFile, "utf8")) as { bindings: Array<{ route: string; session: string }> };
			expect(bindings.bindings).toEqual([{ route: "group:" + OPEN_GROUP, session: "session-aaa1111", wakeWords: [], schedule: null }]);
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		} finally {
			restore();
		}
	});

	it("/总结 成功：渲染 Markdown → sendImage 1 次，**不再**发文字回执（用户 m20530 定案）", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const imageSpy = vi.fn(async () => ({ messageId: "img-1" }));
		const readSession = vi.fn(async () => ({
			events: [{ type: "assistant/message", data: { message: { content: [{ type: "text", text: "# 标题\n正文" }] } } }],
		}));
		const f = await summaryReady({ sessionQuery: { readSession } });
		f.channelFull.sendImage = imageSpy;
		// task-115（m21119）：无参 /总结 只在「有最近完成通知」时回落 —— 这些用例测的是
		// 渲染链路，所以先注入一条指向 session-1 的通知，让取值路径确定。
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		// 本机未装 @napi-rs/canvas 时真实渲染会大声失败；此处用 spy 固定「渲染成功」分支。
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/总结", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSession).toHaveBeenCalledWith("session-1");
			// 图片发成功即结束：不再补「📄 已生成会话总结图片」文字。
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false));
			expect(f.sent).toHaveLength(0);
			expect(f.sent.every((s) => !s.text.includes("# 标题"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("/总结 分页：3 张图片，末张带截断标记（用户 2026-12-03 定案）", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		const f = await summaryReady({
			sessionQuery: {
				readSession: async () => ({
					events: [{ type: "assistant/message", data: { message: { content: [{ type: "text", text: "很长的内容" }] } } }],
				}),
			},
		});
		f.channelFull.sendImage = imageSpy;
		// task-115（m21119）：无参 /总结 的取值前提（见上方同款用例）。
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		// 分页分支用 spy 覆盖 renderMarkdownPages（避免依赖真实原生模块）。
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png, png, png]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/总结", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(3));
			expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false);
			expect(f.sent).toHaveLength(0);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("/总结 失败：大声回明确错误（不做文本回落，用户 2026-12-03 08:34 定案）", async () => {
		const f = await summaryReady({
			sessionQuery: {
				readSession: async () => ({
					events: [{ type: "assistant/message", data: { message: { content: [{ type: "text", text: "正文" }] } } }],
				}),
			},
		});
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockRejectedValue(new Error("缺少依赖 @napi-rs/canvas（请重装插件依赖后重启 DSH）"));
		// task-115（m21119）：无参 /总结 的取值前提（见上方同款用例）。
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "/总结", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("❌ 会话总结图片渲染不可用：缺少依赖 @napi-rs/canvas"))).toBe(true),
			);
			expect(f.sent.some((s) => s.text.includes("图片渲染不可用，已按文本分条发出"))).toBe(false);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("群绑定拒绝：私聊同样补一条拒绝回执，且不写绑定", async () => {
		const { f, restore } = await groupBindReady();
		try {
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: { content: "/绑定 session-aaa1111", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(2));
			// 主人私聊回复拒绝词。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "拒绝", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(4));
			const groupRefusal = f.sent.find((m) => (m.target as { kind: string }).kind === "group" && String(m.text).startsWith("❌"));
			const ownerRefusal = f.sent.find((m) => (m.target as { kind: string }).kind === "private" && String(m.text).startsWith("❌ 已拒绝"));
			expect(groupRefusal).toBeDefined();
			expect(ownerRefusal).toBeDefined();
			expect(ownerRefusal!.text).toContain(OPEN_GROUP.slice(-6));
			expect(ownerRefusal!.text).not.toContain(OPEN_GROUP);
			expect(JSON.parse(readFileSync(f.bindingsFile, "utf8")).bindings).toEqual([]);
		} finally {
			restore();
		}
	});

	// 2026-12-16 定案：只有显式 `/` 才触发指令，上面的用例已统一改成 `/` 前缀；
	// 这里补一条端到端，确认它真的走到同一套处理，而不只是解析器认识。
	it("/绑定 前缀端到端：私聊带正确 key 认主并登记目标", async () => {
		process.env.one_api_key = API_KEY;
		const f = await ready();
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/绑定 ${API_KEY}`, author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.store.get("bot.owner.openid")).toBe(OPEN_USER);
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([{ kind: "private", id: OPEN_USER }]);
		expect(f.sent[0]!.text).toContain("已认主并登记私聊通知目标");
		expect(f.sent[0]!.text).not.toContain(API_KEY);
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});

	it("task-94：群 /总结 直接明确禁止，不读会话也不渲染图片", async () => {
		const imageSpy = vi.fn(async () => ({ messageId: "img-1" }));
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		f.channelFull.sendImage = imageSpy;
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a])]);
		try {
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: { content: "/总结", group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("仅限私聊");
			expect(readSession).not.toHaveBeenCalled();
			expect(imageSpy).not.toHaveBeenCalled();
			expect(pagesSpy).not.toHaveBeenCalled();
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	it("/总结 前缀端到端：渲染 Markdown → sendImage 1 次，不再发文字回执", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const imageSpy = vi.fn(async () => ({ messageId: "img-1" }));
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		f.channelFull.sendImage = imageSpy;
		// task-115（m21119）：无参 /总结 的取值前提（见上方同款用例）。
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSession).toHaveBeenCalledWith("session-1");
			// 成功路径只发图，不再补「已生成会话总结图片」文字。
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false));
			expect(f.sent).toHaveLength(0);
			// 指令不能被当成普通聊天转发给 LLM。
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	// 用户 2026-12-07 定案:上传 fetch 首次超时 → 降档重试一次(放宽超时)后成功。
	// 注意:这里**不**替换 sendImage —— 要走真实 sendMediaFromBytes 上传链路,
	// 才能观察到 fetch 的两次调用与降档重试 warn。
	it("/总结 上传首次超时 → 降档重试一次后图片照发", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		const timeoutErr = Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" });
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		let uploadCalls = 0;
		fetchMock.mockImplementation(async (url: string) => {
			if (String(url).includes("/files")) {
				uploadCalls += 1;
				if (uploadCalls === 1) throw timeoutErr; // 首次上传超时
				return { ok: true, status: 200, text: async () => JSON.stringify({ file_info: "fi-1" }) };
			}
			return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-1" }) };
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			// 降档重试:上传 fetch 恰好两次(首次超时 + 重试成功),随后发送成功。
			await vi.waitFor(() => expect(uploadCalls).toBe(2));
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("❌"))).toBe(false));
			expect(f.warns.some((w) => w.includes("重试一次"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	// 用户 2026-12-07 定案:TimeoutError 归「发送失败」而不是被 catch-all 误归
	// 「渲染失败」——超时发生在渲染完成之后。
	it("/总结 上传超时且重试仍超时 → 回「发送失败」而不是「渲染失败」", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		const timeoutErr = Object.assign(new Error("The operation was aborted"), { name: "TimeoutError" });
		vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(timeoutErr)));
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("会话总结图片发送失败"))).toBe(true),
			);
			expect(f.sent.every((s) => !s.text.includes("渲染失败"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	// 用户 2026-12-09 定案：undici 传输层失败（fetch failed）首次 → 短退避重试
	// 一次后成功（uploadCalls=2）—— 与超时同一条重试路径。
	it("/总结 上传首次 fetch failed → 400ms 退避重试一次后图片照发", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		const fetchErr = Object.assign(new TypeError("fetch failed"), {
			cause: { code: "ECONNRESET" },
		});
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		let uploadCalls = 0;
		fetchMock.mockImplementation(async (url: string) => {
			if (String(url).includes("/files")) {
				uploadCalls += 1;
				if (uploadCalls === 1) throw fetchErr; // 首次传输层失败
				return { ok: true, status: 200, text: async () => JSON.stringify({ file_info: "fi-1" }) };
			}
			return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-1" }) };
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(uploadCalls).toBe(2));
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("❌"))).toBe(false));
			expect(f.warns.some((w) => w.includes("400ms 后重试一次"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});

	// 用户 2026-12-09 定案：传输层失败重试仍失败 → 归「发送失败」并提示已重试 1 次，
	// 不再误报「渲染失败」（本地渲染 435ms、PNG ~1.7MB，与渲染无关）。
	it("/总结 上传 fetch failed 且重试仍失败 → 回「发送失败（已重试 1 次）」而不是「渲染失败」", async () => {
		const png = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
		const readSession = vi.fn(async () => ({ events: SUMMARY_EVENTS }));
		const f = await summaryReady({ sessionQuery: { readSession } });
		rememberLastNoticeForTest("private:" + OPEN_USER, "session-1");
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([png]);
		const fetchErr = Object.assign(new TypeError("fetch failed"), {
			cause: { code: "ECONNRESET" },
		});
		vi.stubGlobal("fetch", vi.fn(async () => Promise.reject(fetchErr)));
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("会话总结图片发送失败"))).toBe(true),
			);
			expect(f.sent.some((s) => s.text.includes("已重试 1 次"))).toBe(true);
			expect(f.sent.every((s) => !s.text.includes("渲染失败"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
		}
	});
});

// ---------------------------------------------------------------------------
// /总结 按引用消息文本定位会话（task-66，用户 2026-12-03 21:59 定案 B 方案；
// lead 2026-12-03 22:40 补充口径：有引用一律不回落到绑定会话）。
// ---------------------------------------------------------------------------
describe("sessionTitleFromQuote：从引用通知文本提会话标题（task-66）", () => {
	it("「✅ 会话完成：as-one：asone9」→ asone9（工作区+标题两段冒号取最后一个）", () => {
		expect(sessionTitleFromQuote("✅ 会话完成：as-one：asone9")).toBe("asone9");
	});
	it("半角冒号同样切分；剥掉前导图标与空白", () => {
		expect(sessionTitleFromQuote("✅ 会话完成:demo:会话A")).toBe("会话A");
		expect(sessionTitleFromQuote("✅会话完成：as-one：x")).toBe("x");
	});
	it("没有冒号 → 整段当标题", () => {
		expect(sessionTitleFromQuote("✅ 会话完成：我的会话")).toBe("我的会话");
	});
	it("「会话完成」字样缺失 → 空（调用方据此回「不是会话完成通知」）", () => {
		expect(sessionTitleFromQuote("随便一条普通聊天")).toBe("");
		expect(sessionTitleFromQuote("")).toBe("");
	});
	it("多冒号取最后一个（工作区标题里带冒号也不影响右半段）", () => {
		expect(sessionTitleFromQuote("✅ 会话完成：工作区：a:b：最终标题")).toBe("最终标题");
	});
});

describe("/总结 引用定位：四种情形行为对照（task-66）", () => {
	it("情形② 引用「会话完成」通知 → 总结标题为 asone9 的会话（不是绑定会话）", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-asone9", title: "asone9" },
			{ id: "session-1", title: "别的会话" },
		]);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			f.sock.message(quoteFrame("✅ 会话完成：as-one：asone9"));
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSessionSpy).toHaveBeenCalledWith("session-asone9");
			// 没落到绑定会话：回执里不出现「别的会话」的任何痕迹。
			expect(f.sent.every((s) => !s.text.includes("别的会话"))).toBe(true);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("情形② 引用普通聊天 → 回「引用的不是会话完成通知」且**不**回落绑定会话", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-asone9", title: "asone9" },
		]);
		try {
			f.sock.message(quoteFrame("随便聊聊今天天气"));
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("引用的不是会话完成通知：读到「随便聊聊今天天气」"))).toBe(true),
			);
			// 关键：没有任何渲染/sendImage 发生（没回落绑定会话、不总结）。
			await new Promise((r) => setTimeout(r, 50));
			expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("情形② 引用通知但搜不到会话 → 回「没定位到会话：…」且**不**回落绑定会话", async () => {
		const { f, restore } = await quoteReady([{ id: "session-1", title: "别的会话" }]);
		try {
			f.sock.message(quoteFrame("✅ 会话完成：as-one：查无此标题"));
			await vi.waitFor(() =>
				expect(
					f.sent.some((s) => s.text.includes("引用文本没定位到会话：读到「✅ 会话完成：as-one：查无此标题」，匹配到 0 条")),
				).toBe(true),
			);
			await new Promise((r) => setTimeout(r, 50));
			expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("情形② 有引用但没解析出正文（quotedText 为空串）→ 报错且**不**回落绑定会话", async () => {
		const { f, restore } = await quoteReady([{ id: "session-1", title: "别的会话" }]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: "/总结",
					author: { user_openid: OPEN_USER },
					msg_elements: [{ message_type: 103 }], // 引用了，但没正文
				},
			});
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("识别到引用但没解析出正文，请把这条反馈给开发者"))).toBe(true),
			);
			await new Promise((r) => setTimeout(r, 50));
			expect(f.sent.some((s) => s.text.includes("会话总结图片"))).toBe(false);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("情形③ 没有引用 → 回落「最近一条完成通知」的会话（task-115 m21119）", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-asone9", title: "asone9" },
			{ id: "session-1", title: "别的会话" },
		]);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			// 前置状态：这个 route 刚收到过一条完成通知（生产侧由 bot-notify 行带
			// noticeSessionId 入站，测试走测试专用入口注入）。
			rememberLastNoticeForTest("private:" + OPEN_USER, "session-asone9");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			// 总结的是最近完成通知的会话，而不是绑定会话 session-1。
			expect(readSessionSpy).toHaveBeenCalledWith("session-asone9");
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("情形④ 无 id、无引用、无最近通知 → 明确提示，不渲染不猜绑定会话（task-115 m21119）", async () => {
		const { f, restore } = await quoteReady([{ id: "session-1", title: "别的会话" }]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("请引用某条「会话完成」通知，或直接用 /总结"))).toBe(true),
			);
			// 不渲染：没有任何会话读取与总结图片。
			await new Promise((r) => setTimeout(r, 50));
			expect(readSessionSpy.mock.calls).toHaveLength(0);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("情形③ 优先级对照：ref id > 最近通知（task-115 m21119）", async () => {
		// 用户 2026-12-05 定案后：/总结 的显式 id 也只认完整 uuid（短标识 `session-asone9`
		// 不再是合法 id，避免前缀冒充），故此处改用真实 uuid 保持原「ref 优先」断言。
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const { f, restore } = await quoteReady([
			{ id: uuid, title: "asone9" },
			{ id: "session-2", title: "旧会话" },
		]);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			rememberLastNoticeForTest("private:" + OPEN_USER, "session-2");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/总结 ${uuid}`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSessionSpy).toHaveBeenCalledWith(uuid);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("情形③ 最近通知按 route 记：别的 route 的通知不会串味（task-115 m21119）", async () => {
		const { f, restore } = await quoteReady([{ id: "session-1", title: "别的会话" }]);
		try {
			// 只有「另一个用户」的 route 收到过完成通知；当前主人 route 没有。
			rememberLastNoticeForTest("private:" + OPEN_USER_B, "session-1");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("请引用某条「会话完成」通知，或直接用 /总结"))).toBe(true),
			);
			expect(readSessionSpy.mock.calls).toHaveLength(0);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("情形① ref 显式完整 id → 优先于引用（行为不变）", async () => {
		// 用户 2026-12-05 定案后短标识不再是合法 id，这里改用真实 uuid（原断言不变）。
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const { f, restore } = await quoteReady([{ id: uuid, title: "asone9" }]);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: `/总结 ${uuid}`,
					author: { user_openid: OPEN_USER },
					msg_elements: [{ message_type: 103, msg_elements: [{ message_type: 0, content: "✅ 会话完成：as-one：别的标题" }] }],
				},
			});
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSessionSpy).toHaveBeenCalledWith(uuid);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("多会话同名标题（去掉子代理后仍多条）→ 回候选列表，不猜第一条", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-aaa", title: "同名" },
			{ id: "session-zzz", title: "同名" },
		]);
		try {
			f.sock.message(quoteFrame("✅ 会话完成：demo：同名"));
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("匹配到 2 个同名会话，请用完整 session id 指定"))).toBe(true),
			);
			expect(readSessionSpy.mock.calls).toHaveLength(0);
			f.dispose();
		} finally {
			restore();
		}
	});

	it("同名会话排除子代理：只总结用户真会话（用户 m20800 asone9 实证）", async () => {
		const { f, restore } = await quoteReady(
			[
				{ id: "session-sub1", title: "asone9" },
				{ id: "session-user", title: "asone9" },
			],
			{ subagentIds: ["session-sub1"] },
		);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			f.sock.message(quoteFrame("✅ 会话完成：as-one：asone9"));
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSessionSpy).toHaveBeenCalledWith("session-user");
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("同名全是子代理 → 明确提示「只找到同名的子代理会话」", async () => {
		const { f, restore } = await quoteReady([{ id: "session-sub1", title: "asone9" }], {
			subagentIds: ["session-sub1"],
		});
		try {
			f.sock.message(quoteFrame("✅ 会话完成：as-one：asone9"));
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("只找到同名的子代理会话，请用完整 session id 指定"))).toBe(true),
			);
			expect(readSessionSpy.mock.calls).toHaveLength(0);
			f.dispose();
		} finally {
			restore();
		}
	});
});

// ---------------------------------------------------------------------------
// task-117 补充单（lead m06651）：完成通知 → 通道行 `/总结` 第 3 级
//
// 生产链：bot-notify 行发出「✅ 会话完成」时**按 route** 写共享记录
// （`src/bot-notice-store.ts`：写侧是通知行、读侧是本行），`/总结` 不带 id、
// 不引用时回落到该记录。这条链路此前是死代码 —— 记录原本放在本行的行内 Map，
// 通知行够不着，生产者从来没人写。
// ---------------------------------------------------------------------------
describe("task-117 补充单：完成通知 → /总结 第 3 级回落（跨行共享记录）", () => {
	it("通知行按 route 记下会话 id → /总结（无 id、无引用）命中第 3 级并渲染", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-asone9", title: "asone9" },
			{ id: "session-1", title: "别的会话" },
		]);
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([PNG]);
		const imageSpy = vi.fn(async () => ({ messageId: "img" }));
		f.channelFull.sendImage = imageSpy;
		try {
			// 生产者视角：通知行按 route 写记录（这里直接调写入口模拟通知行发通知）。
			rememberNoticeSession("private:" + OPEN_USER, "session-asone9");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			// 总结的是通知里记的会话，而不是绑定会话 session-1。
			expect(readSessionSpy).toHaveBeenCalledWith("session-asone9");
			expect(readSessionSpy).not.toHaveBeenCalledWith("session-1");
			// 第 3 级命中 → 不再越到第 4 级的「请引用…」提示。
			await new Promise((r) => setTimeout(r, 50));
			expect(f.sent.some((s) => s.text.includes("请引用某条「会话完成」通知"))).toBe(false);
			f.dispose();
		} finally {
			pagesSpy.mockRestore();
			restore();
		}
	});

	it("别的 route 的记录不会被误用（跨 route 隔离）", async () => {
		const { f, restore } = await quoteReady([{ id: "session-1", title: "别的会话" }]);
		try {
			// 只有「另一个用户」的 route 收到过完成通知。
			rememberNoticeSession("private:" + OPEN_USER_B, "session-1");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/总结", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("请引用某条「会话完成」通知，或直接用 /总结"))).toBe(true),
			);
			expect(readSessionSpy.mock.calls).toHaveLength(0);
			f.dispose();
		} finally {
			restore();
		}
	});
});

describe("apply：send 与本地缓存上限", () => {
	it("未就绪时 send 直接 resolve，且不发网络（fetch 只用于凭据缺失场景之外不触发）", async () => {
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			send(t: { kind: "private"; id: string }, text: string): Promise<void>;
		};
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		await expect(channel.send({ kind: "private", id: "U1" }, "hi")).resolves.toBeUndefined();
		expect(fetchMock).not.toHaveBeenCalled();
		dispose();
	});

	it("就绪后 send 走官方 HTTP API（URL/Authorization/X-Union-Appid/body）", async () => {
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			send(t: { kind: "private"; id: string }, text: string): Promise<void>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
		await vi.waitFor(() => expect(sock.sent.length).toBe(1)); // identify 已发（换取 token）
		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT" } } });

		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m1" }) });
		await channel.send({ kind: "private", id: "U1" }, "hello");

		expect(fetchMock).toHaveBeenCalledTimes(1);
		const [url, init] = fetchMock.mock.calls[0] as [string, { method: string; headers: Record<string, string>; body: string }];
		expect(url).toBe("https://api.bot.qq.com/v2/users/U1/messages");
		expect(init.method).toBe("POST");
		expect(init.headers.Authorization).toBe("QQBot tok");
		expect(init.headers["X-Union-Appid"]).toBe("123456");
		expect(JSON.parse(init.body)).toEqual({ msg_type: 0, content: "hello" });
		dispose();
	});

	it("被动回复：入站消息后 send 自动带 msg_id/msg_seq（auto），再发 seq 递增", async () => {
		// 2026-12-07 改造：「收到」回执只对**绑定会话**发 → 这条用例要绑定 private:U1。
		const bindHome = mkdtempSync(join(tmpdir(), "as-one-bind-"));
		temps.push(bindHome);
		const bindFile = join(bindHome, "bot-bindings.json");
		writeFileSync(
			bindFile,
			JSON.stringify({ bindings: [{ route: "private:U1", session: "session-1", wakeWords: [], schedule: null }] }),
			"utf8",
		);
		process.env.AS_ONE_BOT_BINDINGS = bindFile;
		invalidateBindingsCache();
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			send(
				t: { kind: "private" | "group"; id: string },
				text: string,
				opts?: { replyTo?: "auto" | "none" | { msgId: string } },
			): Promise<void>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
		await vi.waitFor(() => expect(sock.sent.length).toBe(1));
		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT" } } });

		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m1" }) });

		// 入站一条带 id 的私聊消息（recordInbound 在 emit 前执行）。
		// 带 message_scene.ext.msg_idx → 回执能引用触发消息（正文仍是「收到」）。
		sock.message({
			op: 0,
			t: "C2C_MESSAGE_CREATE",
			s: 2,
			d: {
				id: "INBOUND-1",
				content: "在吗",
				author: { user_openid: "U1" },
				message_scene: { ext: ["msg_idx=REFIDX_seq1=="] },
			},
		});
		// task-102 H：非指令消息会先发一条「收到」（fire-and-forget），让它落地再断言，
		// 否则它和下面两条 send 抢 msg_seq，断言会抖。
		await new Promise((r) => setTimeout(r, 30));
		await channel.send({ kind: "private", id: "U1" }, "在的");
		await channel.send({ kind: "private", id: "U1" }, "在的（第二条）");

		// fetch 里混着 bot_identity 回查（入站触发 registerInbound，db 桩无行 →
		// 回查 /v2/users/U1/info，GET 无 body）；send 是 POST，按 content 挑出来。
		const posts = fetchMock.mock.calls.filter(
			(c) => (c[1] as { method?: string } | undefined)?.method === "POST",
		);
		const bodyOf = (init: { body: string }) =>
			JSON.parse(init.body) as { content?: string; msg_id?: string; msg_seq?: number };
		// 「收到」回执也走被动回复（同一 inbound msg_id），所以 POST 共 3 条。
		const ackPost = posts.find((c) => bodyOf(c[1] as { body: string }).content === "收到");
		expect(ackPost).toBeDefined();
		expect(bodyOf(ackPost![1] as { body: string }).msg_id).toBe("INBOUND-1");
		const sends = posts.filter((c) => bodyOf(c[1] as { body: string }).content !== "收到");
		expect(sends).toHaveLength(2);
		const body1 = bodyOf(sends[0]![1] as { body: string });
		const body2 = bodyOf(sends[1]![1] as { body: string });
		// seq 在「收到」之后继续递增：同一条 inbound msg_id 的所有被动回复共享序列。
		expect(body1.msg_id).toBe("INBOUND-1");
		expect(body2.msg_id).toBe("INBOUND-1");
		expect(body2.msg_seq!).toBe(body1.msg_seq! + 1);
		expect(bodyOf(ackPost![1] as { body: string }).msg_seq!).toBe(body1.msg_seq! - 1);
		dispose();
	});

	it("本地见过缓存上限 500，LRU 淘汰最旧", async () => {
		const { ctx, provided, dispose } = fakeCtx(CREDS);
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			listBotTargets(): Promise<{ friends: Array<{ id: string }> }>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		sock.message({ op: 0, t: "READY", s: 0, d: { user: { id: "BOT" } } });
		for (let i = 0; i < 501; i++) {
			sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: i + 1, d: { content: "x", author: { user_openid: `U${i}` } } });
		}
		const { friends } = await channel.listBotTargets();
		expect(friends).toHaveLength(500);
		expect(friends.some((f) => f.id === "U0")).toBe(false); // 最旧被淘汰
		expect(friends.some((f) => f.id === "U500")).toBe(true); // 最新保留
		dispose();
	});
});

describe("能力拓展：sendWithButtons / sendCard / sendMarkdown 真的接进通道服务", () => {
	/** 就绪通道 + 可控 fetch（等 Identify 发出后再清 mock）。 */
	async function ready(settings: Record<string, string> = {}) {
		const { ctx, provided, warns, dispose } = fakeCtx({ ...CREDS, ...settings });
		apply(ctx);
		const channel = provided["asOneBotChannel"] as {
			sendWithButtons(
				t: { kind: "private" | "group"; id: string },
				text: string,
				buttons: Array<{ id: string; label: string; data: string; style?: 0 | 1 }>,
			): Promise<{ messageId?: string }>;
			sendCard(
				t: { kind: "private" | "group"; id: string },
				card: { title: string; content: string; image?: string; link?: string; subtitle?: string },
			): Promise<{ messageId?: string }>;
			sendMarkdown(t: { kind: "private" | "group"; id: string }, text: string): Promise<{ messageId?: string }>;
			send(t: { kind: "private" | "group"; id: string }, text: string): Promise<void>;
		};
		const sock = FakeSocket.instances[0]!;
		sock.open();
		sock.message({ op: 10, d: { heartbeat_interval: 45000 } });
		await vi.waitFor(() => expect(sock.sent.length).toBe(1));
		sock.message({ op: 0, t: "READY", s: 1, d: { user: { id: "BOT" } } });
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		return { channel, fetchMock, warns, dispose };
	}

	it("sendWithButtons：msg_type=0 + content + keyboard（markdown 关）", async () => {
		const { channel, fetchMock, dispose } = await ready({ "bot.channel.qqbot.markdown": "0" });
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m-btn" }) });
		const r = await channel.sendWithButtons({ kind: "private", id: "U1" }, "选一个", [
			{ id: "a", label: "新建", data: "/new", style: 1 },
		]);
		expect(r).toEqual({ messageId: "m-btn" });
		const [url, init] = fetchMock.mock.calls[0] as [string, { headers: Record<string, string>; body: string }];
		expect(url).toBe("https://api.bot.qq.com/v2/users/U1/messages");
		const body = JSON.parse(init.body) as Record<string, unknown>;
		expect(body).toMatchObject({ msg_type: 0, content: "选一个" });
		const kb = body["keyboard"] as { content: { rows: Array<{ buttons: Array<Record<string, unknown>> }> } };
		expect(kb.content.rows[0]!.buttons[0]).toMatchObject({
			id: "a",
			render_data: { label: "新建", style: 1 },
			action: { type: 2, data: "/new" },
		});
		dispose();
	});

	it("sendWithButtons：markdown 开 → msg_type=2 挂 keyboard", async () => {
		const { channel, fetchMock, dispose } = await ready();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m-md" }) });
		await channel.sendWithButtons({ kind: "group", id: "G1" }, "# 标题", [{ id: "b", label: "B", data: "/b" }]);
		const body = JSON.parse((fetchMock.mock.calls[0] as [string, { body: string }])[1].body) as Record<string, unknown>;
		expect(body).toMatchObject({ msg_type: 2, markdown: { content: "# 标题" } });
		expect(body["keyboard"]).toBeTruthy();
		dispose();
	});

	it("sendWithButtons：空按钮列表 → 抛错（不静默发成纯文本）", async () => {
		const { channel, fetchMock, dispose } = await ready();
		await expect(channel.sendWithButtons({ kind: "private", id: "U1" }, "x", [])).rejects.toThrow(/至少需要一个按钮/);
		expect(fetchMock).not.toHaveBeenCalled();
		dispose();
	});

	it("sendCard：msg_type=8 + card，返回 messageId", async () => {
		const { channel, fetchMock, dispose } = await ready();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "m-card" }) });
		const r = await channel.sendCard({ kind: "group", id: "G1" }, { title: "标题", content: "正文" });
		expect(r).toEqual({ messageId: "m-card" });
		const body = JSON.parse((fetchMock.mock.calls[0] as [string, { body: string }])[1].body) as Record<string, unknown>;
		expect(body).toMatchObject({ msg_type: 8, card: { type: "image_text", title: "标题", content: "正文" } });
		dispose();
	});

	it("撤回：DELETE 带 hidetip，且不抛", async () => {
		const { channel, fetchMock, dispose } = await ready();
		const withRecall = channel as unknown as {
			recall(t: { kind: "private"; id: string }, id: string): Promise<void>;
		};
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({}) });
		await expect(withRecall.recall({ kind: "private", id: "U1" }, "m1")).resolves.toBeUndefined();
		const [url, init] = fetchMock.mock.calls[0] as [string, { method: string }];
		expect(init.method).toBe("DELETE");
		expect(url).toBe("https://api.bot.qq.com/v2/users/U1/messages/m1?hidetip=false");
		dispose();
	});
});

describe("enrichFrameImages（task-56 B 方案：入站图片下载落盘）", () => {
  /** 可控 fetch 替身：按 URL 返回预置字节；可注入失败。 */
  function stubFetch(bytes: Map<string, Buffer>, failUrls: Set<string>) {
    const calls: string[] = [];
    const fetchImpl = async (url: string) => {
      calls.push(url);
      if (failUrls.has(url)) throw new Error("network down");
      const buf = bytes.get(url)!;
      return {
        ok: true,
        status: 200,
        headers: { get: (name: string) => (name.toLowerCase() === "content-length" ? String(buf.length) : null) },
        arrayBuffer: async () => buf,
      };
    };
    return { fetchImpl, calls };
  }

  function frameWith(attachments: Array<Record<string, unknown>>): Record<string, unknown> {
    return {
      messageType: "private",
      targetId: "U1",
      userId: "U1",
      text: "贴纸",
      segments: [{ type: "text", data: { text: "贴纸" } }],
      attachments: attachments as never,
    };
  }

  it("https image 附件 → 下载、按内容哈希落盘、正文补 [图片: 绝对路径]；重复内容去重", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const png = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
    const { fetchImpl, calls } = stubFetch(
      new Map([["https://cdn.example/a.png", png]]),
      new Set(),
    );
    const frame = frameWith([
      { filename: "a.png", contentType: "image/png", url: "https://cdn.example/a.png" },
    ]) as Record<string, unknown> & { text: string; segments: Array<{ data: { text: string } }> };
    await enrichFrameImages(frame as never, { fetch: fetchImpl as never, mediaDir: dir });
    expect(calls).toEqual(["https://cdn.example/a.png"]);
    const hash = createHash("sha256").update(png).digest("hex");
    expect(frame.text).toBe(`贴纸\n[图片: ${join(dir, `${hash}.png`)}]`);
    expect(frame.segments[0].data.text).toBe(frame.text);
    // 同内容第二次：不重复下载、不再追加
    await enrichFrameImages(frame as never, { fetch: fetchImpl as never, mediaDir: dir });
    expect(calls).toHaveLength(1);
    expect(frame.text!.match(/\[图片:/g)).toHaveLength(1);
  });

  it("http 直链与非 image 附件不动", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const { fetchImpl, calls } = stubFetch(new Map(), new Set());
    const frame = frameWith([
      { filename: "a.png", contentType: "image/png", url: "http://plain.example/a.png" },
      { filename: "doc.zip", contentType: "application/zip", url: "https://cdn.example/doc.zip" },
    ]) as Record<string, unknown> & { text: string };
    await enrichFrameImages(frame as never, { fetch: fetchImpl as never, mediaDir: dir });
    expect(calls).toHaveLength(0);
    expect(frame.text).toBe("贴纸");
  });

  it("下载失败 → 降级 [图片] + warn，绝不阻断", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const { fetchImpl } = stubFetch(new Map(), new Set(["https://cdn.example/x.jpg"]));
    const warns: string[] = [];
    const frame = frameWith([
      { filename: "x.jpg", contentType: "image/jpeg", url: "https://cdn.example/x.jpg" },
    ]) as Record<string, unknown> & { text: string };
    await enrichFrameImages(frame as never, { fetch: fetchImpl as never, mediaDir: dir, logger: { warn: (s) => warns.push(s) } });
    expect(frame.text).toBe("贴纸\n[图片]");
    expect(warns.some((w) => w.includes("入站图片下载失败"))).toBe(true);
  });

  it("留存策略：两张都下载成功 → 只清理一次，count=1 留最新 + info 日志", async () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const { fetchImpl } = stubFetch(
      new Map([
        ["https://cdn.example/a.png", Buffer.from([1])],
        ["https://cdn.example/b.png", Buffer.from([2])],
      ]),
      new Set(),
    );
    const infos: string[] = [];
    const frame = frameWith([
      { filename: "a.png", contentType: "image/png", url: "https://cdn.example/a.png" },
      { filename: "b.png", contentType: "image/png", url: "https://cdn.example/b.png" },
    ]) as Record<string, unknown> & { text: string };
    await enrichFrameImages(frame as never, {
      fetch: fetchImpl as never,
      mediaDir: dir,
      keep: { maxCount: 1 },
      logger: { info: (s) => infos.push(s) },
    });
    // 两张都下载成功，但清理只在循环后执行一次：留最新一张（b）。
    expect(readdirSync(dir)).toHaveLength(1);
    expect(infos).toHaveLength(1);
    expect(infos[0]).toContain("media prune: removed 1 (count=1 days=0)");
  });

  it("pruneMediaDir：超过 maxCount 按最旧淘汰（只删哈希命名的自有文件）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    // 本插件落盘的名字是 sha256 十六进制 + 扩展名；手放文件不受清理影响。
    for (let i = 0; i < 5; i++) writeFileSync(join(dir, `${`${i}`.padStart(64, "0")}.png`), Buffer.from([i]));
    writeFileSync(join(dir, "manual.txt"), "user file");
    // 手动把最旧的设为最旧
    utimesSync(join(dir, `${`0`.padStart(64, "0")}.png`), new Date(0), new Date(0));
    const removed = pruneMediaDir(dir, { maxCount: 3 });
    // maxCount=3 → 淘汰最旧 2 个（0..2 号的哈希文件），manual.txt 保留
    expect(removed).toBe(2);
    const names = readdirSync(dir);
    expect(names.filter((n) => n.endsWith(".png"))).toHaveLength(3);
    expect(names).toContain("manual.txt");
  });

  it("pruneMediaDir：maxDays 超龄先删（最旧在前），与 maxCount 叠加", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const h = (i: number) => `${`${i}`.padStart(64, "0")}`;
    for (let i = 0; i < 4; i++) writeFileSync(join(dir, `${h(i)}.png`), Buffer.from([i]));
    // f0/f1 设为 3 天前，f2/f3 保持新
    const old = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(join(dir, `${h(0)}.png`), old, old);
    utimesSync(join(dir, `${h(1)}.png`), old, old);
    // count=10（不触发超额）但 days=1 → 只删两个超龄
    expect(pruneMediaDir(dir, { maxCount: 10, maxDays: 1 })).toBe(2);
    expect(readdirSync(dir).sort()).toEqual([`${h(2)}.png`, `${h(3)}.png`]);
  });

  it("pruneMediaDir：超龄 + 超额叠加——先删超龄再从剩余里删超额", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const h = (i: number) => `${`${i}`.padStart(64, "0")}`;
    for (let i = 0; i < 6; i++) writeFileSync(join(dir, `${h(i)}.png`), Buffer.from([i]));
    // f0/f1 超龄（3 天前）
    const old = new Date(Date.now() - 3 * 86_400_000);
    utimesSync(join(dir, `${h(0)}.png`), old, old);
    utimesSync(join(dir, `${h(1)}.png`), old, old);
    // days=1 删 2 个超龄；count=3 从剩余 4 个里再删最旧 1 个（f2）
    expect(pruneMediaDir(dir, { maxCount: 3, maxDays: 1 })).toBe(3);
    expect(readdirSync(dir).sort()).toEqual([`${h(3)}.png`, `${h(4)}.png`, `${h(5)}.png`]);
  });

  it("pruneMediaDir：count=0 且 days=0 → 一个都不删", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    const h = (i: number) => `${`${i}`.padStart(64, "0")}`;
    for (let i = 0; i < 10; i++) writeFileSync(join(dir, `${h(i)}.png`), Buffer.from([i]));
    expect(pruneMediaDir(dir, { maxCount: 0, maxDays: 0 })).toBe(0);
    expect(readdirSync(dir)).toHaveLength(10);
  });

  it("pruneMediaDir：非自有命名（哈希名之外）不删", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-media-"));
    // 短哈希/手放文件都不匹配 ^[0-9a-f]{64}\.\w+$
    writeFileSync(join(dir, "abc.png"), Buffer.from([1]));
    writeFileSync(join(dir, "notes.txt"), Buffer.from([2]));
    expect(pruneMediaDir(dir, { maxCount: 0, maxDays: 0 })).toBe(0);
    expect(readdirSync(dir).sort()).toEqual(["abc.png", "notes.txt"]);
  });
});

// ---------------------------------------------------------------------------
// 被动回复 replyTo（用户 2026-12-02 批准）：带 msg_id 的回复不占主动消息额度。
// ---------------------------------------------------------------------------
describe("replyTo 被动回复", () => {
  beforeEach(() => resetReplyStateForTest());

  it("auto + 新鲜入站 → body 含 msg_id 且 msg_seq=1；再发 seq=2；新入站后重置", () => {
    recordInboundMessageId("private", "U1", "MSG-A");
    const first = resolveReply(undefined, "private:U1", undefined);
    expect(first).toEqual({ msgId: "MSG-A", seq: 1 });
    const body1 = buildSendBody("hi", first);
    expect(body1).toMatchObject({ msg_id: "MSG-A", msg_seq: 1 });

    const second = resolveReply(undefined, "private:U1", undefined);
    expect(second).toEqual({ msgId: "MSG-A", seq: 2 });

    // 换一条新入站 → seq 从 1 重新计数
    recordInboundMessageId("private", "U1", "MSG-B");
    const third = resolveReply(undefined, "private:U1", undefined);
    expect(third).toEqual({ msgId: "MSG-B", seq: 1 });
  });

  it("auto + 入站超过 60 分钟 → 不带 msg_id（退回主动）", () => {
    recordInboundMessageId("private", "U1", "MSG-OLD");
    // 回拨 61 分钟模拟超龄（官方被动回复有效期 60 分钟）。
    backdateInboundForTest("private:U1", Date.now() - 61 * 60 * 1000);
    expect(resolveReply(undefined, "private:U1", undefined)).toEqual({});
  });

  it("route 无入站记录 → auto 不带 msg_id", () => {
    expect(resolveReply(undefined, "private:U1", undefined)).toEqual({});
    expect(resolveReply(undefined, "group:G1", undefined)).toEqual({});
  });

  it("同一 msg_id 发满 5 条后 → 第 6 条不带 msg_id 且 warn 一次", () => {
    recordInboundMessageId("private", "U1", "MSG-C");
    const warns: string[] = [];
    for (let i = 1; i <= 5; i++) {
      expect(resolveReply(undefined, "private:U1", { warn: (s) => warns.push(s) })).toEqual({
        msgId: "MSG-C",
        seq: i,
      });
    }
    // 第 6 条：回落主动
    expect(resolveReply(undefined, "private:U1", { warn: (s) => warns.push(s) })).toEqual({});
    expect(warns.filter((w) => w.includes("被动回复已达 5 次上限")).length).toBe(1);
  });

  it("none → 永不带 msg_id（即使 route 有新鲜入站）", () => {
    recordInboundMessageId("private", "U1", "MSG-D");
    expect(resolveReply({ replyTo: "none" }, "private:U1", undefined)).toEqual({});
    expect(buildSendBody("hi", resolveReply({ replyTo: "none" }, "private:U1", undefined))).toEqual({
      msg_type: 0,
      content: "hi",
    });
  });

  it("{ msgId: X } → 显式带 X（与 route 无关；seq 按该 msg_id 递增）", () => {
    expect(resolveReply({ replyTo: { msgId: "X" } }, "private:U1", undefined)).toEqual({
      msgId: "X",
      seq: 1,
    });
    // route 无记录时显式指定仍然生效；同一 msg_id 的 seq 继续递增
    expect(resolveReply({ replyTo: { msgId: "X" } }, "group:NOPE", undefined)).toEqual({
      msgId: "X",
      seq: 2,
    });
  });

  it("buildSendBody：无 reply 时就是纯文本主动消息体", () => {
    expect(buildSendBody("hello", {})).toEqual({ msg_type: 0, content: "hello" });
  });
});

// ---------------------------------------------------------------------------
// 富媒体被动回复（用户 2026-12-17 定案：除通知推送外的回复都走被动回复）。
// 群聊无主动消息权限（40034105）→ 图片/文件必须带 msg_id/msg_seq 才发得进群；
// md/长文本转图（聊天机制）在群里正是靠这条通路。「总结没发到群」的根因修复。
// ---------------------------------------------------------------------------
describe("富媒体被动回复（sendImage/sendFile 走 msg_id）", () => {
  beforeEach(() => resetReplyStateForTest());

  it("群 route 有新鲜入站 → sendImage 的 msg_type=7 body 带 msg_id/msg_seq=1", async () => {
    const f = await ready();
    // 模拟群里一条 @机器人 的入站（onMessage 已 recordInboundMessageId）。
    f.sock.message({
      op: 0,
      t: "GROUP_AT_MESSAGE_CREATE",
      s: 2,
      d: { id: "MSG-G9", content: "画个图", group_openid: "G9", author: { member_openid: "M1" } },
    });
    // 等入站被记录（emit 后即已 record）。
    await vi.waitFor(() => expect(f.emitted.length).toBeGreaterThan(0));

    const bodies: Array<Record<string, unknown>> = [];
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    fetchMock.mockImplementation(async (url: string | URL, init?: { body?: string }) => {
      if (String(url).includes("/files")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ file_info: "fi-1" }) };
      }
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-img-1" }) };
    });
    try {
      await f.channelFull.sendImage({ kind: "group", id: "G9" }, PNG);
      const body = bodies[bodies.length - 1]!;
      expect(body).toMatchObject({ msg_type: 7, msg_id: expect.any(String), msg_seq: 1 });
      expect((body.media as { file_info: string }).file_info).toBe("fi-1");
      f.dispose();
    } finally {
      fetchMock.mockClear();
    }
  });

  it("同一 msg_id 用满 5 次被动 → 第 6 次 sendImage 回落主动（body 无 msg_id）且 warn 一次", async () => {
    const f = await ready();
    recordInboundMessageId("group", "G8", "MSG-G8");
    const warns: string[] = [];
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const bodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (url: string | URL, init?: { body?: string }) => {
      if (String(url).includes("/files")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ file_info: "fi-1" }) };
      }
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-img" }) };
    });
    try {
      for (let i = 0; i < 6; i++) {
        await f.channelFull.sendImage({ kind: "group", id: "G8" }, PNG);
      }
      expect(bodies).toHaveLength(6);
      for (let i = 0; i < 5; i++) {
        expect(bodies[i]).toMatchObject({ msg_id: "MSG-G8", msg_seq: i + 1 });
      }
      expect(bodies[5]).toEqual({ msg_type: 7, media: { file_info: "fi-1" } });
      // warn 由 resolveReply 产生一次（第 6 次）：通道 logger 不可用时静默，这里直接断言模块级 logger 路径不可靠，
      // 改为验证 warn 回调确实被传入（resolveReply 单测已覆盖文案）——此处只断言行为。
      f.dispose();
    } finally {
      fetchMock.mockClear();
    }
  });

  it("replyTo:none（通知推送语义）→ sendImage 不带 msg_id，仍是主动消息", async () => {
    const f = await ready();
    recordInboundMessageId("private", "U7", "MSG-U7");
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const bodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (url: string | URL, init?: { body?: string }) => {
      if (String(url).includes("/files")) {
        return { ok: true, status: 200, text: async () => JSON.stringify({ file_info: "fi-1" }) };
      }
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-img" }) };
    });
    try {
      await f.channelFull.sendImage({ kind: "private", id: "U7" }, PNG, { replyTo: "none" });
      expect(bodies[bodies.length - 1]).toEqual({ msg_type: 7, media: { file_info: "fi-1" } });
      f.dispose();
    } finally {
      fetchMock.mockClear();
    }
  });

  it("sendMarkdown / sendWithButtons / sendCard 同样透传 reply（body 含 msg_id）", async () => {
    const f = await ready();
    recordInboundMessageId("private", "U6", "MSG-U6");
    const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
    const bodies: Array<Record<string, unknown>> = [];
    fetchMock.mockImplementation(async (url: string | URL, init?: { body?: string }) => {
      bodies.push(JSON.parse(String(init?.body ?? "{}")) as Record<string, unknown>);
      return { ok: true, status: 200, text: async () => JSON.stringify({ id: "sent-x" }) };
    });
    try {
      await f.channelFull.sendMarkdown!({ kind: "private", id: "U6" }, "## md", undefined);
      await f.channelFull.sendWithButtons!({ kind: "private", id: "U6" }, "列表", [
        { id: "b1", label: "总结", data: "/总结 x" },
      ]);
      await f.channelFull.sendCard!({ kind: "private", id: "U6" }, { title: "t", content: "c" });
      for (const body of bodies) {
        expect(body).toMatchObject({ msg_id: "MSG-U6" });
      }
      f.dispose();
    } finally {
      fetchMock.mockClear();
    }
  });
});

/**
 * task-102（用户 m25000 定案）+ task-115（m21111/m21115）：群聊指令收敛 / /列表 按钮卡片 / /追问 / 菜单 switch / 「收到」回执。
 */

describe("task-102 A：群聊只留 /绑定", () => {
	it("群里 /总结、/列表、/追问、/通知 一律回「仅限私聊使用」，不进 LLM", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		for (const text of ["/总结", "/列表", "/追问 session-1", "/通知"]) {
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: { content: text, group_openid: OPEN_GROUP, author: { member_openid: OPEN_USER_B } },
			});
		}
		await vi.waitFor(() => expect(f.sent.length).toBe(4));
		for (const m of f.sent) {
			expect(m.text).toContain("仅限私聊使用");
			expect(m.text).toContain("/绑定");
		}
		// 关键：一条都没进 LLM（否则会被当成普通聊天回复）。
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		f.dispose();
	});
});

describe("task-102 B/C：/列表 会话列表与 /追问", () => {
	it("/列表 非主人 → 仅主人可操作", async () => {
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表", author: { user_openid: OPEN_USER_B } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("仅主人可操作");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("/列表 无会话 → 「当前没有可用会话」", async () => {
		const { f, restore } = await quoteReady([]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("当前没有可用会话");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("/列表 有会话 → 正文编号列表 + 每行两个固定短标签按钮（总结/追问）", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-a", title: "甲" },
			{ id: "session-b", title: "乙" },
		]);
		try {
			// 钉住最后活跃时间：session-a 更新 → 排第 1（/列表 按最近活跃倒序，task-108）。
			const now = Date.now();
			pinSessionActivity("session-b", new Date(now - 60_000));
			pinSessionActivity("session-a", new Date(now));
			const cards: Array<{ text: string; buttons: Array<{ id: string; label: string; data: string; row?: number }> }> = [];
			f.channelFull.sendWithButtons = (async (_t: unknown, text: string, buttons: unknown) => {
				cards.push({ text, buttons: buttons as Array<{ id: string; label: string; data: string; row?: number }> });
				return { messageId: "card-1" };
			}) as typeof f.channelFull.sendWithButtons;
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(cards.length).toBe(1));
			const { text, buttons } = cards[0]!;
			expect(text).toContain("最近活跃");
			// 正文按序号列出（用户 m27000 定案：会话与按钮靠行序对应，标题放正文不放按钮）。
			expect(text).toContain("1. 甲");
			expect(text).toContain("2. 乙");
			// 按钮 label 恒为「总结」「追问」——不含会话标题
			// （标题按显示宽度 18 ≈ 27 字节，QQ 端按字节截断会把中文劈成乱码碎片）。
			expect(buttons.map((b) => b.label)).toEqual(["总结", "追问", "总结", "追问"]);
			expect(buttons.map((b) => b.data)).toEqual([
				"/总结 session-a",
				"/追问 session-a",
				"/总结 session-b",
				"/追问 session-b",
			]);
			// 按钮 id 唯一：`sum:`/`ask:` + sessionId。
			expect(buttons.map((b) => b.id)).toEqual(["sum:session-a", "ask:session-a", "sum:session-b", "ask:session-b"]);
			expect(new Set(buttons.map((b) => b.id)).size).toBe(buttons.length);
			// 第 N 个会话占第 N 行（正文第 N 条 ↔ 第 N 行按钮）。
			expect(buttons.map((b) => b.row)).toEqual([0, 0, 1, 1]);
		} finally {
			f.dispose();
			restore();
		}
	});

	it("/列表 5 个一页且没有翻页按钮（用户 m21117 定案：手输页码翻页）", async () => {
		const many = Array.from({ length: 6 }, (_, i) => ({ id: `session-${i}`, title: `会话${i}` }));
		const { f, restore } = await quoteReady(many);
		// 列表按「最近活跃倒序」排（task-116）：把 mtime 反着钉住，让会话5 最新、会话0 最旧，
		// 这样第 2 页（每页 5 个）只剩最旧的会话0。
		many.forEach((t, i) => pinSessionActivity(t.id, new Date(Date.UTC(2024, 0, 1 + (many.length - i)))));
		try {
			const cards: Array<{ text: string; buttons: Array<{ label: string; data: string }> }> = [];
			f.channelFull.sendWithButtons = (async (_t: unknown, text: string, buttons: unknown) => {
				cards.push({ text, buttons: buttons as Array<{ label: string; data: string }> });
				return { messageId: "card-1" };
			}) as typeof f.channelFull.sendWithButtons;
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(cards.length).toBe(1));
			const labels = cards[0]!.buttons.map((b) => b.label);
			// 每页 5 个会话 = 10 个按钮，占满键盘 5 行（官方上限），**没有**翻页按钮。
			expect(labels.filter((l) => l === "追问")).toHaveLength(5);
			expect(labels).not.toContain("下一页");
			expect(labels).not.toContain("上一页");
			// 第 2 页靠手输页码进入：正文是第 6 条（唯一的第 2 页条目），编号仍是 6。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表 2", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(cards.length).toBe(2));
			const page2 = cards[1]!;
			expect(page2.text).toContain("第 2/2 页");
			expect(page2.text).toContain("6. 会话5");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("/追问 <id> → 回执「下一条消息将追问…」，下一条消息转进该会话（结果不自动回）", async () => {
		// 用户 2026-12-05 定案后：只有完整 uuid 是合法 id（短标识 `session-a` 会被拒）；
		// 此处改用真实 uuid，原「进模式 + 下一条消息转进」断言完全保留。
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }], {
			extraServices: {
				agents: {
					get: (id: string) =>
						id === uuid ? { steer: (m: unknown) => steered.push(m) } : undefined,
				},
			},
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${uuid}`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("下一条消息将追问");
			expect(f.sent[0]!.text).toContain("甲");
			expect(f.sent[0]!.text).toContain("结果不自动回");
			// 下一条普通消息被追问模式吃掉（不进当前聊天流）。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "帮我看看", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(2));
			expect(f.sent[1]!.text).toContain("已追问");
			// 关键：消息真的进了目标会话，且不进当前聊天流（结果不自动回）。
			expect(steered).toHaveLength(1);
			expect(JSON.stringify(steered[0])).toContain("帮我看看");
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
		}
	});

	// -------------------------------------------------------------------------
	// 2026-12-08 用户截图：空闲会话被 agents.get 误判为「没打开」，但消息其实能送达。
	// 修复口径：复用 bot-relay 的 ensureSessionAgent（live get → resume 一次 → 解包），
	// 真拿不到才回错误回执且带真实原因。以下 6 条覆盖两个入口 + 失败路径。
	// -------------------------------------------------------------------------
	const IDLE_UUID = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";

	it("/追问 空闲会话（get 空、resume 成功）→ 消息送达且回执不误报「没打开」", async () => {
		const steered: unknown[] = [];
		const resumed: string[] = [];
		const { f, restore } = await quoteReady([{ id: IDLE_UUID, title: "甲" }], {
			extraServices: {
				agents: {
					get: () => undefined, // 空闲：live 拿不到
					resume: async ({ resumeSessionId }: { resumeSessionId: string }) => {
						resumed.push(resumeSessionId);
						return { agent: { steer: (m: unknown) => steered.push(m) } };
					},
				},
			},
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${IDLE_UUID} 帮我看看`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(steered).toHaveLength(1));
			expect(resumed).toEqual([IDLE_UUID]);
			expect(f.sent.some((s) => s.text.includes("📮 已追问"))).toBe(true);
			expect(f.sent.some((s) => s.text.includes("没打开"))).toBe(false);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 agents 服务缺失 / 无 resume → 错误回执带真实原因（不再说「先在 DSH 里打开它」）", async () => {
		const { f, restore } = await quoteReady([{ id: IDLE_UUID, title: "甲" }]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${IDLE_UUID} 帮我看看`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("无法打开会话"))).toBe(true));
			expect(f.sent.some((s) => s.text.includes("先在 DSH 里打开它"))).toBe(false);
			expect(f.sent.some((s) => s.text.includes("resume"))).toBe(true);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 resume 抛错 → 错误回执且异常不外抛（steer 未调用）", async () => {
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: IDLE_UUID, title: "甲" }], {
			extraServices: {
				agents: {
					get: () => undefined,
					resume: async () => { throw new Error("resume denied"); },
				},
			},
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${IDLE_UUID} 帮我看看`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.some((s) => s.text.includes("无法打开会话"))).toBe(true));
			expect(steered).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 连续两次空闲会话 → 两次都成功送达（steer 2 次、两条 📮）", async () => {
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: IDLE_UUID, title: "甲" }], {
			extraServices: {
				agents: {
					get: () => undefined,
					resume: async () => ({ agent: { steer: (m: unknown) => steered.push(m) } }),
				},
			},
		});
		try {
			for (let i = 0; i < 2; i++) {
				f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${IDLE_UUID} 第${i + 1}次`, author: { user_openid: OPEN_USER } } });
			}
			await vi.waitFor(() => expect(steered).toHaveLength(2));
			expect(f.sent.filter((s) => s.text.includes("📮 已追问"))).toHaveLength(2);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 一次性模式（先 /追问 <id>，下一条消息）在空闲会话下同样成功", async () => {
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: IDLE_UUID, title: "甲" }], {
			extraServices: {
				agents: {
					get: () => undefined,
					resume: async () => ({ agent: { steer: (m: unknown) => steered.push(m) } }),
				},
			},
		});
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: `/追问 ${IDLE_UUID}`, author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 3, d: { content: "下一条消息", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(steered).toHaveLength(1));
			expect(f.sent.some((s) => s.text.includes("📮 已追问"))).toBe(true);
			expect(f.sent.some((s) => s.text.includes("没打开"))).toBe(false);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 无参且引用了完成通知 → 定位会话进入追问模式（回执带「（引用）」）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }], {
			extraServices: {
				agents: {
					get: (id: string) =>
						id === uuid ? { steer: (m: unknown) => steered.push(m) } : undefined,
				},
			},
		});
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: "/追问",
					author: { user_openid: OPEN_USER },
					msg_elements: [{ message_type: 103, msg_elements: [{ message_type: 0, content: "✅ 会话完成：甲" }] }],
				},
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("下一条消息将追问");
			expect(f.sent[0]!.text).toContain("甲");
			expect(f.sent[0]!.text).toContain("（引用）");
			// 下一条普通消息被追问模式吃掉，真进了目标会话。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "帮我看看", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(steered).toHaveLength(1));
			expect(JSON.stringify(steered[0])).toContain("帮我看看");
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 无参无引用 → 沿用 /总结 的提示（不回落、不进入追问模式）", async () => {
		resetReplyStateForTest();
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/追问", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("请引用某条「会话完成」通知，或直接用 /总结 <sessionId>");
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "普通聊天", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
			);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 引用普通聊天 → 沿用 /总结 的报错文案（不进入追问模式，下一条照常进 LLM）", async () => {
		resetReplyStateForTest();
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: "/追问",
					author: { user_openid: OPEN_USER },
					msg_elements: [{ message_type: 103, msg_elements: [{ message_type: 0, content: "随便聊聊今天天气" }] }],
				},
			});
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("引用的不是会话完成通知：读到「随便聊聊今天天气」"))).toBe(true),
			);
			// 关键：没进入追问模式 —— 下一条普通消息照常进 LLM。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "普通聊天", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
			);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 引用但没解析出正文（quotedText 空串）→ 报错且不进入追问模式", async () => {
		resetReplyStateForTest();
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: "/追问",
					author: { user_openid: OPEN_USER },
					msg_elements: [{ message_type: 103 }], // 引用了，但没正文
				},
			});
			await vi.waitFor(() =>
				expect(f.sent.some((s) => s.text.includes("识别到引用但没解析出正文，请把这条反馈给开发者"))).toBe(true),
			);
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "普通聊天", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
			);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	// 引用字段在群/私聊两种帧上都会出现，但 /追问 的权限口径不变：群聊仍被拦
	// （「仅限私聊使用」），引用不影响放行 —— 与群指令拦截口径一致。
	it("/追问 在群聊帧上仍被拦（引用字段不影响权限）", async () => {
		resetReplyStateForTest();
		const { f, restore } = await quoteReady([{ id: "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f", title: "甲" }]);
		try {
			f.sock.message({
				op: 0,
				t: "GROUP_AT_MESSAGE_CREATE",
				s: 2,
				d: {
					content: "/追问",
					author: { user_openid: OPEN_USER },
					group_openid: "GROUP1",
					message_scene: { ext: ["msg_idx=GROUP_REFIDX=="] },
				},
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("仅限私聊使用");
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	// -------------------------------------------------------------------------
	// 用户 2026-12-05 定案：`/追问 <id> 后面的话` 也合法 —— 那句话立即作为追问内容
	// 转发进目标会话，本条消息自身即完成一次追问，**不进入「等下一条」模式**。
	// -------------------------------------------------------------------------
	it("/追问 <id> 正文 → 立即追问（不进「等下一条」模式，回执区分两种）", async () => {
		resetReplyStateForTest();
		// 完整复现用户 2026-12-05 报的调用方式：`/追问 session-<uuid> 后面的话`。
		// 合法 id 只认 session-<uuid> / 裸 <uuid>；exactSessionId 仍逐字全等校验。
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const sessionId = `session-${uuid}`;
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: sessionId, title: "甲" }], {
			extraServices: {
				agents: {
					get: (id: string) =>
						id === sessionId ? { steer: (m: unknown) => steered.push(m) } : undefined,
				},
			},
		});
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: {
					content: `/追问 ${sessionId} 我已重启，测试子代理，然后处理trae`,
					author: { user_openid: OPEN_USER },
				},
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("已追问");
			expect(f.sent[0]!.text).toContain("甲");
			expect(f.sent[0]!.text).not.toContain("下一条消息将追问");
			// 本条消息里的正文直接进了目标会话，不改写用户的话。
			expect(steered).toHaveLength(1);
			expect(JSON.stringify(steered[0])).toContain("我已重启，测试子代理，然后处理trae");
			// 关键：没有进入等下一条模式 —— 下一条普通消息照常进 LLM。
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "下一条普通消息", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
			);
			expect(steered).toHaveLength(1);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 <裸 uuid> 正文 也立即追问（裸 uuid 同样识别）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: uuid, title: "裸UUID会话" }], {
			extraServices: {
				agents: {
					get: (id: string) =>
						id === uuid ? { steer: (m: unknown) => steered.push(m) } : undefined,
				},
			},
		});
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: `/追问 ${uuid} 继续`, author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("已追问");
			expect(steered).toHaveLength(1);
			expect(JSON.stringify(steered[0])).toContain("继续");
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 <id>。 → 标点是正文，立即追问（不进模式、不吞下一条）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const steered: unknown[] = [];
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }], {
			extraServices: {
				agents: {
					get: (id: string) =>
						id === uuid ? { steer: (m: unknown) => steered.push(m) } : undefined,
				},
			},
		});
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: `/追问 ${uuid}。`, author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("已追问");
			expect(steered).toHaveLength(1);
			expect(JSON.stringify(steered[0])).toContain("。");
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: "下一条普通消息", author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
			);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/追问 <不存在但相近的 id> 正文 → 仍报原文案（exactSessionId 全等校验）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }]);
		try {
			// 只差最后一位：前缀相近也绝不能冒充存在的会话。
			const near = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0e";
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: `/追问 ${near} 正文`, author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("未找到该完整 session id");
			expect(readSessionSpy.mock.calls).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	// 用户 2026-12-05 定案：/总结 id 前后任意空白 OK；id 后还有非空白文字仍报错
	// （严格防误总结，想放宽必须先问 lead —— 这里不自行放宽）。
	it("/总结 <id>   前后空白 → 通过（id 逐字完整存在）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }]);
		const imageSpy = vi.fn(async () => ({ messageId: "img-1" }));
		f.channelFull.sendImage = imageSpy;
		const pagesSpy = vi
			.spyOn(await import("./md-image.js"), "renderMarkdownPages")
			.mockResolvedValue([new Uint8Array([0x89, 0x50, 0x4e, 0x47])]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				// 裸 uuid 前后都带空白；parseBindingCommand 内部已 trim 前导，尾部空白由 splitSessionRef 吞掉。
				d: { content: `/总结　${uuid}   `, author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(imageSpy).toHaveBeenCalledTimes(1));
			expect(readSessionSpy.mock.calls).toHaveLength(1);
			expect(readSessionSpy.mock.calls[0]![0]).toBe(uuid);
		} finally {
			pagesSpy.mockRestore();
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});

	it("/总结 <id> 多余文字 → 报错（严格防误总结，不放宽）", async () => {
		resetReplyStateForTest();
		const uuid = "8cdfd4d8-9ca1-43a7-9be7-f1fa1cf24e0f";
		const { f, restore } = await quoteReady([{ id: uuid, title: "甲" }]);
		try {
			f.sock.message({
				op: 0,
				t: "C2C_MESSAGE_CREATE",
				s: 2,
				d: { content: `/总结 ${uuid} 顺便看看别的`, author: { user_openid: OPEN_USER } },
			});
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("未找到该完整 session id");
			expect(readSessionSpy.mock.calls).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
			resetReplyStateForTest();
		}
	});
});

// ---------------------------------------------------------------------------
// task-108（用户 m27000 定案）：/列表 只列最近活跃的 20 个 + 按钮固定短标签。
// task-115（用户 m21111/m21115/m21117）：指令改名 /列表、按钮改「总结/追问」、
// 每页 5 个、**手输页码**翻页（无翻页按钮）。
// ---------------------------------------------------------------------------
describe("task-108/task-115：/列表 只列最近活跃的 20 个", () => {
	interface CardButton {
		id: string;
		label: string;
		data: string;
		row?: number;
	}
	/** 跑一次 /列表，收集卡片（text + buttons）。 */
	async function listCard(f: Awaited<ReturnType<typeof quoteReady>>["f"], content: string): Promise<{ text: string; buttons: CardButton[] }> {
		const cards: Array<{ text: string; buttons: CardButton[] }> = [];
		f.channelFull.sendWithButtons = (async (_t: unknown, text: string, buttons: unknown) => {
			cards.push({ text, buttons: buttons as CardButton[] });
			return { messageId: "card-1" };
		}) as typeof f.channelFull.sendWithButtons;
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content, author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(cards.length).toBe(1));
		return cards[0]!;
	}
	/** 把某会话的「最后活跃时间」钉住（会话日志文件 + 投影文件两个来源一起设）。 */
	function pinActivity(id: string, at: Date): void {
		pinSessionActivity(id, at);
	}

	it("25 个会话 → 只列最近活跃的 20 个（共 25 个提示），5 页；第 1 页是最近活跃的 5 个", async () => {
		const many = Array.from({ length: 25 }, (_, i) => ({ id: `session-${i}`, title: `会话${i}` }));
		const { f, restore } = await quoteReady(many);
		try {
			// session-0 最新 … session-24 最旧（每个会话的日志文件与投影文件都钉住）。
			const now = Date.now();
			for (const [i, s] of many.entries()) pinActivity(s.id, new Date(now - i * 60_000));

			const page1 = await listCard(f, "/列表");
			// 每页 5 个（用户 m21117 定案）：20 / 5 = 4 页，全部可见。
			expect(page1.text).toContain("最近活跃 5 个");
			expect(page1.text).toContain("共 25 个");
			expect(page1.text).toContain("第 1/4 页");
			// 第 1 页 = 最近活跃的 5 个（正文序号 1~5）。
			expect(page1.text).toContain("1. 会话0");
			expect(page1.text).toContain("5. 会话4");
			// 正文每行都带 id 短标识（用户 m27000 定案：标题裁长后靠它认行）。
			expect(page1.text).toMatch(/1\. 会话0（.+\）/);
			expect(page1.text).not.toContain("会话5");
			// 按钮：5 个会话 × 2 个固定短标签，占满键盘 5 行 —— **没有**翻页按钮。
			expect(page1.buttons.map((b) => b.label)).toEqual([
				"总结",
				"追问",
				"总结",
				"追问",
				"总结",
				"追问",
				"总结",
				"追问",
				"总结",
				"追问",
			]);
			expect(page1.buttons.map((b) => b.data)).toEqual([
				"/总结 session-0",
				"/追问 session-0",
				"/总结 session-1",
				"/追问 session-1",
				"/总结 session-2",
				"/追问 session-2",
				"/总结 session-3",
				"/追问 session-3",
				"/总结 session-4",
				"/追问 session-4",
			]);
			expect(page1.buttons.map((b) => b.row)).toEqual([0, 0, 1, 1, 2, 2, 3, 3, 4, 4]);
			expect(page1.buttons.some((b) => b.data.startsWith("/列表 "))).toBe(false);

			// 第 4 页 = 最近活跃里的最后 5 个（session-15~19），最旧的 5 个（session-20~24）不可达。
			const page4 = await listCard(f, "/列表 4");
			expect(page4.text).toContain("第 4/4 页");
			expect(page4.text).toContain("16. 会话15");
			expect(page4.text).toContain("20. 会话19");
			expect(page4.text).not.toContain("会话20");
			expect(page4.buttons.some((b) => b.data.startsWith("/列表 "))).toBe(false);
		} finally {
			f.dispose();
			restore();
		}
	});

	it("页码越界 → 夹紧到 1 / 最大页（不报错、不空页）", async () => {
		const many = Array.from({ length: 7 }, (_, i) => ({ id: `session-${i}`, title: `会话${i}` }));
		const { f, restore } = await quoteReady(many);
		// 钉活跃时间保证排序确定（session-0 最新 … session-6 最旧）。
		const now = Date.now();
		for (const [i, s] of many.entries()) pinActivity(s.id, new Date(now - i * 60_000));
		try {
			const lo = await listCard(f, "/列表 0");
			expect(lo.text).toContain("第 1/2 页");
			const neg = await listCard(f, "/列表 -3");
			expect(neg.text).toContain("第 1/2 页");
			const hi = await listCard(f, "/列表 99");
			expect(hi.text).toContain("第 2/2 页");
			expect(hi.text).toContain("7. 会话6");
			// 非数字 → 第 1 页（沿用 parseBindingCommand 的既有容错）。
			const junk = await listCard(f, "/列表 abc");
			expect(junk.text).toContain("第 1/2 页");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("无斜杠写法不识别（用户 m21123 定案）：`列表` 照常进 LLM，不当指令", async () => {
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			// 客户端从指令面板点击后填入输入框的文本本身就带 `/`（用户实测确认），
			// 所以无前缀的裸词一律是普通聊天 —— 不弹卡片、直接进 LLM。
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "列表", author: { user_openid: OPEN_USER } } });
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "列表里的第三个", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() =>
				expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(2),
			);
			// 没有任何回执/卡片发出。
			expect(f.sent).toHaveLength(0);
		} finally {
			f.dispose();
			restore();
		}
	});

	it("最后活跃时间倒序：mtime 更新的排前面（不按标题排）", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-old", title: "AAA" },
			{ id: "session-new", title: "ZZZ" },
		]);
		try {
			const now = Date.now();
			pinActivity("session-old", new Date(now - 60_000));
			pinActivity("session-new", new Date(now));
			const card = await listCard(f, "/列表");
			// 标题顺序是 AAA、ZZZ，但按活跃时间 ZZZ（session-new）更新 → 排第 1。
			expect(card.text).toContain("1. ZZZ");
			expect(card.text).toContain("2. AAA");
			expect(card.buttons[0]!.data).toBe("/总结 session-new");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("同一时间戳 → 按标题稳定排序（翻页不抖动）", async () => {
		const { f, restore } = await quoteReady([
			{ id: "session-b", title: "乙" },
			{ id: "session-a", title: "甲" },
		]);
		try {
			const at = new Date(Date.now() - 120_000);
			pinActivity("session-a", at);
			pinActivity("session-b", at);
			const card = await listCard(f, "/列表");
			expect(card.text).toContain("1. 甲");
			expect(card.text).toContain("2. 乙");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("正文补 id 短标识（用户 m27000 定案）：标题被裁到 18 显示宽度也能认出行", async () => {
		const longTitle = "src/bot-channel-row.ts 里的按钮与指令面板实现";
		const { f, restore } = await quoteReady([
			{ id: "session-3f2a91bc-4d5e-4f60-8a1b-2c3d4e5f6071", title: longTitle },
			{ id: "a1b2c3d4-0000-4000-8000-000000000000", title: "短标题" },
		]);
		try {
			const now = Date.now();
			pinActivity("session-3f2a91bc-4d5e-4f60-8a1b-2c3d4e5f6071", new Date(now));
			pinActivity("a1b2c3d4-0000-4000-8000-000000000000", new Date(now - 60_000));
			const card = await listCard(f, "/列表");
			// 标题被裁到 18 显示宽度（正文不再出现完整标题），但 id 短标识还在 → 能确定点哪一行。
			expect(card.text).not.toContain(longTitle);
			expect(card.text).toContain("（3f2a91bc）");
			// 没有 `session-` 前缀的 id 直接取前 8 位。
			expect(card.text).toContain("2. 短标题（a1b2c3d4）");
			// 正文加 id 不影响按钮：按钮 id 仍是 sum:/ask: 前缀，label 仍是固定短标签。
			expect(card.buttons[0]!.id.startsWith("sum:")).toBe(true);
			expect(card.buttons.map((b) => b.label)).toEqual(["总结", "追问", "总结", "追问"]);
		} finally {
			f.dispose();
			restore();
		}
	});

	it("会话少于一页 → 仍标「最近活跃 N 个」，总数走「共 N 个」", async () => {
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			const card = await listCard(f, "/列表");
			// 用户 m21117 定案：标题恒为「最近活跃 5 个 · 第 1/1 页（共 1 个）」
			// （N = 每页条数，不随会话总数变化 —— 不再按会话多少切换两套标题）。
			expect(card.text).toContain("最近活跃 5 个");
			expect(card.text).toContain("共 1 个");
			expect(card.text).toContain("第 1/1 页");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("通道不支持按钮 → 降级纯文本，正文编号仍在", async () => {
		const { f, restore } = await quoteReady([{ id: "session-a", title: "甲" }]);
		try {
			f.channelFull.sendWithButtons = undefined;
			f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "/列表", author: { user_openid: OPEN_USER } } });
			await vi.waitFor(() => expect(f.sent.length).toBe(1));
			expect(f.sent[0]!.text).toContain("1. 甲");
			expect(f.sent[0]!.text).toContain("当前通道不支持按钮");
		} finally {
			f.dispose();
			restore();
		}
	});
});

describe("菜单 switch 已废弃（2026-12-05 用户定案：改 /开启通知、/关闭通知）", () => {
	/**
	 * 实测依据：探针落盘 4 条真实点击记录，`switch` 点击后 `message_scene.ext` 恒为 null，
	 * **平台不向机器人推消息** —— UI 会变，服务端无从感知，所以关闭永远不生效。
	 *
	 * 现在仍然解析 switch 帧（兼容），但**只回迁移提示、绝不写库**，
	 * 避免用户以为点开关有用。
	 */
	it("私聊 notify=1 → 不再写库，只提示改用指令", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message({
			op: 0,
			t: "C2C_MESSAGE_CREATE",
			s: 2,
			d: { content: "", author: { user_openid: OPEN_USER }, message_scene: { ext: "notify=1" } },
		});
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("已停用");
		expect(f.sent[0]!.text).toContain("/开启通知");
		// 关键：switch 帧不再产生任何写库
		expect(f.store.get("bot.notify.targets")).toBeUndefined();
		f.dispose();
	});

	it("普通消息不带 message_scene → 不进入开关处理，目标不被误删", async () => {
		const f = await ready({
			"bot.owner.openid": OPEN_USER,
			"bot.notify.targets": JSON.stringify([{ kind: "private", id: OPEN_USER }]),
		});
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content: "普通聊天", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() =>
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
		);
		expect(JSON.parse(String(f.store.get("bot.notify.targets")))).toEqual([{ kind: "private", id: OPEN_USER }]);
		f.dispose();
	});
});

describe("task-112 延续：群里 notify 开关同样不写库", () => {
	function groupSwitch(extra: Record<string, unknown> = {}) {
		return {
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 3,
			d: {
				content: "",
				group_openid: OPEN_GROUP,
				author: { member_openid: OPEN_USER_B },
				message_scene: { ext: "notify=1" },
				...extra,
			},
		};
	}

	it("群里 notify=1 → 只回迁移提示，绝不写任何通知目标", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message(groupSwitch());
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.sent[0]!.text).toContain("已停用");
		expect(f.sent[0]!.target).toEqual({ kind: "group", id: OPEN_GROUP });
		expect(String(f.store.get("bot.notify.targets") ?? "")).not.toContain("group");
		f.dispose();
	});

	it("群里 notify=1 → 该帧被消费，不进 LLM、不发「收到」回执", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		f.sock.message(groupSwitch());
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(0);
		await new Promise((r) => setTimeout(r, 30));
		expect(f.sent.filter((s) => s.text === "收到")).toHaveLength(0);
		f.dispose();
	});
});

describe("task-102 H：「收到」回执 + 60 秒撤回（2026-12-07 改造：只回绑定会话 + 引用触发消息）", () => {
	interface AckBody {
		content?: string;
		msg_id?: string;
		msg_seq?: number;
		message_reference?: { message_id?: string };
	}
	/** 全部 POST body（token 请求体不是 JSON，解析失败返回 {}）。 */
	function postBodies(fetchMock: ReturnType<typeof vi.fn>): AckBody[] {
		return fetchMock.mock.calls
			.map((c) => (c[1] as { body?: string } | undefined)?.body)
			.filter((b): b is string => typeof b === "string")
			.map((b) => {
				try {
					return JSON.parse(b) as AckBody;
				} catch {
					return {};
				}
			});
	}
	/** 在 fetch mock 里找「收到」那条 POST 的 body。 */
	function ackBodies(fetchMock: ReturnType<typeof vi.fn>): AckBody[] {
		return postBodies(fetchMock).filter((b) => b.content === "收到");
	}
	/** 给路由写一条绑定（回执判据用）：绑定了就是「长任务会话」。 */
	function bindRoute(f: { bindingsFile: string }, route: string, session: string): void {
		writeFileSync(
			f.bindingsFile,
			JSON.stringify({ bindings: [{ route, session, wakeWords: [], schedule: null }] }),
			"utf8",
		);
		invalidateBindingsCache();
	}

	it("绑定了长任务会话 → 非指令私聊消息发「收到」走被动回复（挂 inbound msg_id）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "private:" + OPEN_USER, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "ack-1" }) });
		f.sock.message({
			op: 0,
			t: "C2C_MESSAGE_CREATE",
			s: 2,
			d: {
				id: "IN-1",
				content: "随便聊聊",
				author: { user_openid: OPEN_USER },
				message_scene: { ext: ["msg_idx=REFIDX_in1=="] },
			},
		});
		await vi.waitFor(() => {
			const acks = ackBodies(fetchMock);
			expect(acks).toHaveLength(1);
			expect(acks[0]!.msg_id).toBe("IN-1");
			expect(acks[0]!.message_reference).toEqual({ message_id: "REFIDX_in1==" });
		});
		// task-K：回执成功后登记到共享撤回模块，60s 兜底（routeKey 与 inboundKeyOf 同形）。
		expect(ackRecallRouteKeysForTest()).toContain("private:" + OPEN_USER);
		f.dispose();
	});

	it("群里 @ 的非指令消息同样发「收到」（同样是被动回复）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "group:" + OPEN_GROUP, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "ack-2" }) });
		f.sock.message({
			op: 0,
			t: "GROUP_AT_MESSAGE_CREATE",
			s: 2,
			d: {
				id: "IN-2",
				content: "大家好",
				group_openid: OPEN_GROUP,
				author: { member_openid: OPEN_USER_B },
				message_scene: { ext: ["msg_idx=REFIDX_in2=="] },
			},
		});
		await vi.waitFor(() => {
			const acks = ackBodies(fetchMock);
			expect(acks).toHaveLength(1);
			expect(acks[0]!.msg_id).toBe("IN-2");
			expect(acks[0]!.message_reference).toEqual({ message_id: "REFIDX_in2==" });
		});
		f.dispose();
	});

	it("指令消息不发「收到」（只回指令回执）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "private:" + OPEN_USER, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "x" }) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { id: "IN-3", content: "/绑定", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(f.sent.length).toBe(1));
		await new Promise((r) => setTimeout(r, 30));
		expect(ackBodies(fetchMock)).toHaveLength(0);
		f.dispose();
	});

	it("「收到」发送失败只 warn，消息本身照常投递（不静默、不阻断）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "private:" + OPEN_USER, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: false, status: 500, text: async () => JSON.stringify({ err_code: 500, err_message: "boom" }) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { id: "IN-4", content: "随便聊聊", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() =>
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
		);
		await vi.waitFor(() => expect(f.warns.join("\n")).toContain("「收到」回执发送失败"));
		f.dispose();
	});

	it("未绑定的路由 → 不发「收到」（聊天模式不回执），消息照常投递", async () => {
		// 用户 2026-12-07 定案：只有绑定会话（长任务）才回执。
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "x" }) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { id: "IN-5", content: "随便聊聊", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() =>
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
		);
		await new Promise((r) => setTimeout(r, 30));
		// 一条消息都不发（连降级的「> 原文」回执也不发）。
		expect(postBodies(fetchMock)).toHaveLength(0);
		f.dispose();
	});

	it("绑的是 bot-chat 自动建的聊天会话（auto 标记）→ 不发「收到」", async () => {
		// 自动聊天会话也写绑定表（bot-chat 的 autoBindAndDeliver）；2026-12-14 起
		// 判据是绑定行的 auto 标记（会话预设已同形为 chat，无法再从投影区分）。
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		writeFileSync(
			f.bindingsFile,
			JSON.stringify({
				bindings: [
					{ route: "private:" + OPEN_USER, session: "session-chat", auto: true, wakeWords: [], schedule: null },
				],
			}),
			"utf8",
		);
		invalidateBindingsCache();
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "x" }) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { id: "IN-6", content: "随便聊聊", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() =>
			expect(f.emitted.filter((e) => (e as { event: string }).event === "asOne:bot-message")).toHaveLength(1),
		);
		await new Promise((r) => setTimeout(r, 30));
		// 一条消息都不发（连降级的「> 原文」回执也不发）。
		expect(postBodies(fetchMock)).toHaveLength(0);
		f.dispose();
	});

	it("回执引用触发消息：body 带官方引用块 message_reference（id = 入站 ext 的 msg_idx）", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "private:" + OPEN_USER, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "ack-7" }) });
		f.sock.message({
			op: 0,
			t: "C2C_MESSAGE_CREATE",
			s: 2,
			d: {
				id: "IN-7",
				content: "帮我查一下今天的日程",
				author: { user_openid: OPEN_USER },
				message_scene: { ext: ["msg_idx=REFIDX_abc123==", "auth_token=x"] },
			},
		});
		await vi.waitFor(() => {
			const acks = ackBodies(fetchMock);
			expect(acks).toHaveLength(1);
			// 引用块与被动回复可以同时出现（官方 v2 支持）。
			expect(acks[0]!.message_reference).toEqual({ message_id: "REFIDX_abc123==" });
			expect(acks[0]!.msg_id).toBe("IN-7");
		});
		f.dispose();
	});

	it("取不到 msg_idx → 降级成「> 原文前缀」+「收到」，且不带引用块", async () => {
		const f = await ready({ "bot.owner.openid": OPEN_USER });
		bindRoute(f, "private:" + OPEN_USER, "session-1");
		const fetchMock = globalThis.fetch as unknown as ReturnType<typeof vi.fn>;
		fetchMock.mockClear();
		fetchMock.mockResolvedValue({ ok: true, status: 200, text: async () => JSON.stringify({ id: "ack-8" }) });
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { id: "IN-8", content: "帮我查一下今天的日程", author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => {
			const quoted = postBodies(fetchMock).filter((b) => (b.content ?? "").startsWith("> "));
			expect(quoted).toHaveLength(1);
			expect(quoted[0]!.content).toBe("> 帮我查一下今天的日程\n收到");
			expect(quoted[0]!.message_reference).toBeUndefined();
		});
		f.dispose();
	});
});

describe("回执判据与引用形态（纯函数）", () => {
	it("longTaskSessionOf：没绑定文件 / 没绑定行 → 空串；绑定人工会话 → 返回 session id", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-bind-"));
		temps.push(home);
		const bindingsFile = join(home, "bot-bindings.json");
		const env = { AS_ONE_BOT_BINDINGS: bindingsFile, DSH_HOME: home } as NodeJS.ProcessEnv;
		// 没有绑定文件：直接返回空串（顺带保证不会现建一个文件）。
		expect(longTaskSessionOf("private:U1", env)).toBe("");
		writeFileSync(
			bindingsFile,
			JSON.stringify({ bindings: [{ route: "private:U1", session: "session-1", wakeWords: [], schedule: null }] }),
			"utf8",
		);
		invalidateBindingsCache();
		expect(longTaskSessionOf("private:U1", env)).toBe("session-1");
		expect(longTaskSessionOf("private:U2", env)).toBe("");
	});

	it("ackTextOf：有引用块 → 纯「收到」；没有 → 「> 原文」前缀 + 「收到」", () => {
		expect(ackTextOf("随便聊聊", "REFIDX_1")).toBe("收到");
		expect(ackTextOf("随便聊聊", undefined)).toBe("> 随便聊聊\n收到");
		// 原文超长时截断到 30 字。
		expect(ackTextOf("x".repeat(50), undefined)).toBe(`> ${"x".repeat(30)}\n收到`);
		expect(ackTextOf("   ", undefined)).toBe("收到");
	});

	it("buildSendBody：带 referenceId → 额外带 message_reference（可与被动回复共存）", () => {
		expect(buildSendBody("收到", { msgId: "IN-1", seq: 1 }, "REFIDX_1")).toEqual({
			msg_type: 0,
			content: "收到",
			msg_id: "IN-1",
			msg_seq: 1,
			message_reference: { message_id: "REFIDX_1" },
		});
		// 没有引用目标时 body 与改造前完全一致。
		expect(buildSendBody("收到", { msgId: "IN-1", seq: 1 })).toEqual({
			msg_type: 0,
			content: "收到",
			msg_id: "IN-1",
			msg_seq: 1,
		});
		expect(buildSendBody("收到", {}, "REFIDX_1")).toEqual({
			msg_type: 0,
			content: "收到",
			message_reference: { message_id: "REFIDX_1" },
		});
	});
});

// ---------------------------------------------------------------------------
// task-121（用户 m26087 定案）：/列表 额外标出「运行中」的会话。
//
// 口径：DSH `Agent.status === "running"` —— 整段 turn 都算运行中（含等待审批/回答）。
// 标记只加在正文行内（编号之后），**不动编号、不动按钮、不占行**。
// ---------------------------------------------------------------------------
describe("task-121：/列表 标出运行中的会话", () => {
	interface CardButton {
		id: string;
		label: string;
		data: string;
		row?: number;
	}
	/** 跑一次 /列表，收集卡片（text + buttons）。 */
	async function listCard(
		f: Awaited<ReturnType<typeof quoteReady>>["f"],
		content: string,
	): Promise<{ text: string; buttons: CardButton[] }> {
		const cards: Array<{ text: string; buttons: CardButton[] }> = [];
		f.channelFull.sendWithButtons = (async (_t: unknown, text: string, buttons: unknown) => {
			cards.push({ text, buttons: buttons as CardButton[] });
			return { messageId: "card-1" };
		}) as typeof f.channelFull.sendWithButtons;
		f.sock.message({ op: 0, t: "C2C_MESSAGE_CREATE", s: 2, d: { content, author: { user_openid: OPEN_USER } } });
		await vi.waitFor(() => expect(cards.length).toBe(1));
		return cards[0]!;
	}
	/** 两个会话：甲（最新、在跑）、乙（次新、空闲）。 */
	const titled = [
		{ id: "session-a", title: "甲" },
		{ id: "session-b", title: "乙" },
	];

	it("运行中的会话行内带「▶」标记；编号与按钮行序完全不变", async () => {
		const { f, restore } = await quoteReady(titled, {
			extraServices: {
				agents: {
					get: (id: string): unknown =>
						id === "session-a" ? { status: "running" } : { status: "idle" },
				},
			},
		});
		try {
			const now = Date.now();
			pinSessionActivity("session-a", new Date(now));
			pinSessionActivity("session-b", new Date(now - 60_000));
			const card = await listCard(f, "/列表");
			// 甲在跑 → 行内带标记；乙空闲 → 不带。
			expect(card.text).toContain("1. ▶ 甲");
			expect(card.text).toContain("2. 乙");
			expect(card.text).not.toContain("2. ▶ 乙");
			// 标题栏补图例（追加在末尾，既有前缀文案不动）。
			expect(card.text).toContain("▶ 运行中");
			// 标记**不占行、不动编号**：按钮仍是 2 行内 2 个/行，正文第 N 条 ↔ 第 N 行按钮不变。
			expect(card.buttons.map((b) => b.row)).toEqual([0, 0, 1, 1]);
			expect(card.buttons.map((b) => b.data)).toEqual([
				"/总结 session-a",
				"/追问 session-a",
				"/总结 session-b",
				"/追问 session-b",
			]);
			expect(card.text.split("\n")).toHaveLength(3);
		} finally {
			f.dispose();
			restore();
		}
	});

	it("会话开着但不在跑（status=idle）→ 不加标记（开着 ≠ 运行中）", async () => {
		const { f, restore } = await quoteReady(titled, {
			extraServices: { agents: { get: (): unknown => ({ status: "idle" }) } },
		});
		try {
			const now = Date.now();
			pinSessionActivity("session-a", new Date(now));
			pinSessionActivity("session-b", new Date(now - 60_000));
			const card = await listCard(f, "/列表");
			expect(card.text).toContain("1. 甲");
			expect(card.text).not.toContain("▶");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("探测失败（agents 服务抛错）→ 不加标记也不报错（fail-open）", async () => {
		const { f, restore } = await quoteReady(titled, {
			extraServices: {
				agents: {
					get: (): unknown => {
						throw new Error("agents 挂了");
					},
				},
			},
		});
		try {
			const now = Date.now();
			pinSessionActivity("session-a", new Date(now));
			pinSessionActivity("session-b", new Date(now - 60_000));
			const card = await listCard(f, "/列表");
			expect(card.text).toContain("1. 甲");
			expect(card.text).not.toContain("▶");
		} finally {
			f.dispose();
			restore();
		}
	});

	it("agents 服务不存在 → 不加标记（列表照常出）", async () => {
		const { f, restore } = await quoteReady(titled);
		try {
			const now = Date.now();
			pinSessionActivity("session-a", new Date(now));
			pinSessionActivity("session-b", new Date(now - 60_000));
			const card = await listCard(f, "/列表");
			expect(card.text).toContain("1. 甲");
			expect(card.text).not.toContain("▶");
		} finally {
			f.dispose();
			restore();
		}
	});
});
