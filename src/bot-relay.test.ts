import { afterEach, describe, expect, it, vi } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRelay, ensureSessionAgent, probeDeliverMessageOfSession, QUOTE_GUIDE, type RelayAgents, type RelayEvent } from "./bot-relay.js";
import { resetReplyState, setReplyChannel, tryDeliver } from "./bot-reply.js";
import * as mdImageModule from "./md-image.js";

const temps: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-relay-"));
	temps.push(dir);
	return dir;
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	resetReplyState();
});

function writeBindings(dir: string, bindings: unknown[]): void {
	writeFileSync(
		join(dir, "bot-bindings.json"),
		JSON.stringify({ bindings }, null, 2),
		"utf8",
	);
}

const SESSION = "session-relay-1";
const PRIVATE_ID = "3187192488";

/** 伪造的 PNG 字节（渲染被 mock）。 */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ev(e: unknown): RelayEvent {
	return e as RelayEvent;
}

function assistantText(text: string): RelayEvent {
	return ev({
		type: "assistant/message",
		data: { message: { content: [{ type: "text", text }] } },
	});
}

function setup(
	dir: string,
	probeTools?: (sessionId: string) => boolean | undefined,
	logger?: { warn?: (...args: unknown[]) => void },
	agents?: RelayAgents,
): {
	relay: ReturnType<typeof createRelay>;
	sent: string[];
	steered: string[];
	warns: string[];
	imgs: unknown[];
} {
	const sent: string[] = [];
	const steered: string[] = [];
	const warns: string[] = [];
	const imgs: unknown[] = [];
	setReplyChannel({
		send: async (_route, text) => {
			sent.push(text);
		},
		// 用户 2026-12-03 09:24 定案：模型回复正文一律走 sendImage；这里补上图片通道，
		// 否则 tryDeliver 会走「通道未提供 sendImage」大声失败分支（build-verify m12217 清理）。
		sendImage: async (_route, png) => {
			imgs.push(png);
		},
	});
	// 渲染被 mock：这些用例只验证中继兜底/催复语义，不需要真实画布。
	vi.spyOn(mdImageModule, "renderMarkdownPages").mockResolvedValue([PNG]);
	const agent = {
		steer: (message: unknown) => {
			const text = (message as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
			steered.push(text);
		},
	};
	const relay = createRelay({
		agents: agents ?? { get: () => agent },
		channel: { send: async (_route, text) => { sent.push(text); } },
		probeTools,
		logger: logger ?? { warn: (...args: unknown[]) => { warns.push(String(args[0])); } },
	});
	return { relay, sent, steered, warns, imgs };
}

function endTurn(relay: ReturnType<typeof createRelay>, sessionId: string): Promise<void> {
	relay.onSessionEvent(sessionId, ev({ type: "turn/start" }));
	relay.onSessionEvent(sessionId, assistantText("会话里的回复"));
	relay.onSessionEvent(sessionId, ev({ type: "turn/end", data: { reason: { kind: "completed" } } }));
	// 催复指令走 ensureAgent().then（微任务+宏任务），等一拍再断言。
	return new Promise((resolve) => setTimeout(resolve, 0));
}

describe("bot-relay 兜底与催复指令（m25000 删档位后唯一口径）", () => {
	it("模型没调用工具就结束回合 → 兜底发会话输出，再投催复指令", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		const { relay, sent, steered } = setup(dir);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		await endTurn(relay, SESSION);

		expect(sent).toEqual(["会话里的回复"]);
		// steered[0] 是投递本身，steered[1] 是催复指令
		expect(steered).toHaveLength(2);
		expect(steered[1]).toContain("deliver_message");
	});

	it("模型已调用工具 → 不回读会话输出，也不催复", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		const { relay, sent, steered, imgs } = setup(dir);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		const delivered = await tryDeliver(SESSION, "# 工具直发的回复");
		expect(delivered.ok).toBe(true);
		// 工具直发正文带 Markdown → 判 image:true，走 sendImage，文本 send 不落字。
		expect(imgs).toHaveLength(1);
		expect(sent).toEqual([]);

		await endTurn(relay, SESSION);

		// 工具直发后：兜底跳过、催复跳过；steered 只有投递本身一条。
		expect(imgs).toHaveLength(1);
		expect(steered).toHaveLength(1);
	});

	it("探测到缺 deliver_message → 跳过催复，兜底发送作为终点", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		const { relay, sent, steered, warns } = setup(dir, () => false);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		await endTurn(relay, SESSION);

		// 兜底发送仍在；模型没有 deliver_message，催复指令无意义 → 不投第二条 steer。
		expect(sent).toEqual(["会话里的回复"]);
		expect(steered).toHaveLength(1);
		expect(steered[0]).toBe("你好");
		// 跳过时打一条日志（sessionId 前 8 位），且每条新消息只打一次。
		expect(warns).toHaveLength(1);
		expect(warns[0]).toContain(SESSION.slice(0, 8));
		expect(warns[0]).toContain("deliver_message");
	});

	it("探测到 deliver_message 可用 → 保留催复指令", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		const { relay, sent, steered } = setup(dir, () => true);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		await endTurn(relay, SESSION);

		expect(sent).toEqual(["会话里的回复"]);
		expect(steered).toHaveLength(2);
		expect(steered[1]).toContain("deliver_message");
	});

	it("错误回合 → 不回传也不催复", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		const { relay, sent, steered } = setup(dir);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		relay.onSessionEvent(SESSION, ev({ type: "turn/start" }));
		relay.onSessionEvent(SESSION, assistantText("半截回复"));
		relay.onSessionEvent(SESSION, ev({ type: "turn/end", data: { reason: { kind: "error" } } }));

		expect(sent).toHaveLength(0);
		// 错误回合不回传也不催复；steered 只有投递本身一条。
		expect(steered).toHaveLength(1);
	});
});

describe("bot-relay 引用回复解读指引（QUOTE_GUIDE）", () => {
	it("引用回复：投递带「[引用 …]」前缀的消息 → steer 收到含 QUOTE_GUIDE 的文本", async () => {
		const dir = mkTmp();
		const { relay, steered } = setup(dir);

		const ok = await relay.deliver(SESSION, { kind: "group", id: "123" }, "[引用 群 123] 爱莉：hello");
		expect(ok).toBe(true);
		// steered[0] 是投递本身：正文 + 换行 + QUOTE_GUIDE。
		expect(steered).toHaveLength(1);
		expect(steered[0]).toContain("[引用 群 123] 爱莉：hello");
		expect(steered[0]).toContain(QUOTE_GUIDE);
	});

	it("普通消息：投递不带「[引用 …]」前缀的消息 → steer 收到的文本不含 QUOTE_GUIDE", async () => {
		const dir = mkTmp();
		const { relay, steered } = setup(dir);

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		expect(steered).toHaveLength(1);
		expect(steered[0]).toBe("你好");
		expect(steered[0]).not.toContain(QUOTE_GUIDE);
	});
});

describe("probeDeliverMessageOfSession 会话级工具探测（task-45 接线）", () => {
	it("requestHeader 链：最近请求工具集不含 deliver_message → false（跳过催复）", () => {
		const agents: RelayAgents = {
			get: () => ({
				session: {
					requestHeader: () => ({ tools: [{ name: "search_sessions" }, { name: "send_to_session" }] }),
				},
			}),
		};
		expect(probeDeliverMessageOfSession(agents, SESSION)).toBe(false);
	});

	it("requestHeader 链：工具集含 deliver_message → true（保留催复）", () => {
		const agents: RelayAgents = {
			get: () => ({
				session: {
					requestHeader: () => ({ tools: [{ name: "deliver_message" }, { name: "read_session" }] }),
				},
			}),
		};
		expect(probeDeliverMessageOfSession(agents, SESSION)).toBe(true);
	});

	it("requestHeader 抛错 → 退 ctx.tools.get 链：作用域可见 → true", () => {
		const agents: RelayAgents = {
			get: () => ({
				session: { requestHeader: () => { throw new Error("boom"); } },
				ctx: { tools: { get: (name: string) => name === "deliver_message" ? { name } : undefined } },
			}),
		};
		expect(probeDeliverMessageOfSession(agents, SESSION)).toBe(true);
	});

	it("无 session 字段 → ctx.tools.get 链：作用域不可见 → false", () => {
		const agents: RelayAgents = {
			get: () => ({ ctx: { tools: { get: () => undefined } } }),
		};
		expect(probeDeliverMessageOfSession(agents, SESSION)).toBe(false);
	});

	it("agents.get 抛错 / agents 缺失 → undefined（fail-open，不误跳）", () => {
		expect(probeDeliverMessageOfSession(undefined, SESSION)).toBeUndefined();
		expect(probeDeliverMessageOfSession({}, SESSION)).toBeUndefined();
		expect(probeDeliverMessageOfSession({ get: () => { throw new Error("boom"); } }, SESSION)).toBeUndefined();
	});

	it("两条链都拿不到（无 session 无 ctx.tools）→ undefined（fail-open）", () => {
		const agents: RelayAgents = { get: () => ({}) };
		expect(probeDeliverMessageOfSession(agents, SESSION)).toBeUndefined();
	});
});

describe("bot-relay 生产接线：真实探测函数 + 桩 agents（task-45）", () => {
	it("真实探测发现缺 deliver_message → 只兜底发送，不投催复", async () => {
		const dir = mkTmp();
		writeBindings(dir, [
			{ route: `private:${PRIVATE_ID}`, session: SESSION },
		]);
		process.env.AS_ONE_HOME = dir;
		// 桩宿主 agents：会话在 registry，requestHeader 的精确工具集里没有 deliver_message
		// （模拟用户 m17240 截图：会话的预设根本没有工具）。
		const agents: RelayAgents = {
			get: () => ({
				steer: (message: unknown) => {
					const text = (message as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
					steered.push(text);
				},
				session: {
					requestHeader: () => ({ tools: [{ name: "search_sessions" }] }),
				},
			}),
		};
		const sent: string[] = [];
		const steered: string[] = [];
		const warns: string[] = [];
		setReplyChannel({ send: async (_route, text) => { sent.push(text); } });
		const relay = createRelay({
			agents,
			channel: { send: async (_route, text) => { sent.push(text); } },
			// 与 bot-chat-row 生产接线同口径：真实探测函数。
			probeTools: (sid) => probeDeliverMessageOfSession(agents, sid),
			logger: { warn: (...args: unknown[]) => { warns.push(String(args[0])); } },
		});

		const ok = await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		expect(ok).toBe(true);
		await endTurn(relay, SESSION);

		// 兜底发送保留；催复指令被跳过；告警只打一次且带 sessionId 前 8 位。
		expect(sent).toEqual(["会话里的回复"]);
		expect(steered).toHaveLength(1);
		expect(warns).toHaveLength(1);
		expect(warns[0]).toContain(SESSION.slice(0, 8));
		expect(warns[0]).toContain("deliver_message");
	});
});

describe("ensureSessionAgent（2026-12-08 空闲会话修复：live get → resume → 解包，失败不抛）", () => {
	const SESSION = "session-idle-1";

	it("live get 命中 → 直接返回裸 agent，不 resume", async () => {
		const agent = { steer: () => undefined };
		const resume = vi.fn(async () => ({ agent }));
		const got = await ensureSessionAgent({ get: () => agent, resume }, SESSION);
		expect(got).toBe(agent);
		expect(resume).not.toHaveBeenCalled();
	});

	it("live get 空、resume 成功 → 解包裸 agent", async () => {
		const agent = { steer: () => undefined };
		const resume = vi.fn(async () => ({ agent }));
		const got = await ensureSessionAgent({ get: () => undefined, resume }, SESSION);
		expect(got).toBe(agent);
		expect(resume).toHaveBeenCalledWith({ resumeSessionId: SESSION });
	});

	it("resume 返回裸 agent（无 .agent 包裹）→ 照常返回", async () => {
		const agent = { followup: () => undefined };
		const got = await ensureSessionAgent({ get: () => undefined, resume: async () => agent as never }, SESSION);
		expect(got).toBe(agent);
	});

	it("agents 服务缺失 / 无 resume → undefined，不抛", async () => {
		await expect(ensureSessionAgent(undefined, SESSION)).resolves.toBeUndefined();
		await expect(ensureSessionAgent({ get: () => undefined }, SESSION)).resolves.toBeUndefined();
	});

	it("get / resume 抛错 → undefined，不抛", async () => {
		const throwing = {
			get: () => { throw new Error("get denied"); },
			resume: async () => { throw new Error("resume denied"); },
		};
		await expect(ensureSessionAgent(throwing, SESSION)).resolves.toBeUndefined();
		await expect(ensureSessionAgent({ get: () => undefined, resume: async () => { throw new Error("boom"); } }, SESSION)).resolves.toBeUndefined();
	});
});
