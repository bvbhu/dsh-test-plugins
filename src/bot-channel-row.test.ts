/**
 * bot-channel 行：QQ 官方机器人通道回归（用户 m11099/m11110 定案，2026-12-01）。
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

import { apply, resolveQqbotCredential } from "./bot-channel-row.js";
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
	dispose: () => void;
}

/** 极简 Context 替身：core（bot_setting 读）+ effect/provide/emit/logger 捕获。 */
function fakeCtx(settings: Record<string, string> = {}): FakeCtx {
	const provided: Record<string, unknown> = {};
	const emitted: unknown[] = [];
	const warns: string[] = [];
	const disposers: Array<() => void> = [];
	const core = {
		runtime: {
			db: { botSetting: { get: (key: string) => ({ v: settings[key] ?? null }) } },
		},
	};
	const ctx = {
		logger: {
			info: (): void => {},
			warn: (msg: string): void => {
				warns.push(String(msg));
			},
			debug: (): void => {},
		},
		get: (name: string): unknown => (name === "asOneCore" ? core : undefined),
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
	return { ctx, provided, emitted, warns, dispose: () => disposers.splice(0).forEach((d) => d()) };
}

const CREDS = { "bot.channel.qqbot.appId": "123456", "bot.channel.qqbot.secret": "s3cret" };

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
		expect(identify.d.intents).toBe(1 << 25);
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

	it("本地见过缓存上限 500，LRU 淘汰最旧", async () => {		const { ctx, provided, dispose } = fakeCtx(CREDS);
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
