import { afterEach, describe, expect, it, vi } from "vitest";
import { ackRecallRouteKeysForTest, resetAckRecallForTest, scheduleAckRecall } from "./bot-ack-recall.js";
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { createRelay, ensureSessionAgent, QUOTE_GUIDE, type RelayAgents, type RelayEvent } from "./bot-relay.js";
import { resetReplyState, setReplyChannel } from "./bot-reply.js";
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
	resetAckRecallForTest();
	vi.restoreAllMocks();
});

function writeBindings(dir: string, bindings: unknown[]): void {
	writeFileSync(join(dir, "bot-bindings.json"), JSON.stringify({ bindings }, null, 2), "utf8");
}

const SESSION = "session-relay-1";
const PRIVATE_ID = "3187192488";

/** 伪造的 PNG 字节（渲染被 mock）。 */
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

function ev(e: unknown): RelayEvent {
	return e as RelayEvent;
}

function assistantText(text: string): RelayEvent {
	return ev({ type: "assistant/message", data: { message: { content: [{ type: "text", text }] } } });
}

function setup(dir: string, opts: { renderError?: Error; warn?: (...args: unknown[]) => void } = {}): {
	relay: ReturnType<typeof createRelay>;
	sent: string[];
	steered: string[];
	warns: string[];
	imgs: unknown[];
} {
	writeBindings(dir, [{ route: `private:${PRIVATE_ID}`, session: SESSION }]);
	process.env.AS_ONE_HOME = dir;
	const sent: string[] = [];
	const steered: string[] = [];
	const warns: string[] = [];
	const imgs: unknown[] = [];
	setReplyChannel({
		send: async (_route, text) => { sent.push(text); },
		sendImage: async (_route, png) => { imgs.push(png); },
	});
	if (opts.renderError) vi.spyOn(mdImageModule, "renderMarkdownPages").mockRejectedValue(opts.renderError);
	else vi.spyOn(mdImageModule, "renderMarkdownPages").mockResolvedValue([PNG]);
	const agent = {
		steer: (message: unknown) => {
			const text = (message as { content?: Array<{ text?: string }> })?.content?.[0]?.text ?? "";
			steered.push(text);
		},
	};
	const relay = createRelay({
		agents: { get: () => agent },
		channel: { send: async (_route, text) => { sent.push(text); } },
		logger: { warn: (...args: unknown[]) => { warns.push(String(args[0])); opts.warn?.(...args); } },
	});
	return { relay, sent, steered, warns, imgs };
}

function endTurn(relay: ReturnType<typeof createRelay>, sessionId: string, text?: string): void {
	relay.onSessionEvent(sessionId, ev({ type: "turn/start" }));
	relay.onSessionEvent(sessionId, assistantText(text ?? "会话里的回复"));
	relay.onSessionEvent(sessionId, ev({ type: "turn/end", data: { reason: { kind: "completed" } } }));
}

/** 等待 sendReply 的 async then 链跑完。 */
const tick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0));

describe("bot-relay turn/end 兜底（2026-12-08 工具删除后统一走 sendReply）", () => {
	it("长文（>200 字）兜底 → 转图：sendImage 一次、文本 send 零调用", async () => {
		const { relay, sent, imgs } = setup(mkTmp());
		expect(await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好")).toBe(true);
		endTurn(relay, SESSION, "字".repeat(201));
		await tick();
		expect(imgs).toHaveLength(1);
		expect(sent).toEqual([]);
	});

	it("含 Markdown 的短回复兜底 → 转图（sendReply 判据与工具时代一致）", async () => {
		const { relay, sent, imgs } = setup(mkTmp());
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION, "# 标题\n要点");
		await tick();
		expect(imgs).toHaveLength(1);
		expect(sent).toEqual([]);
	});

	it("短纯文字（≤200 字）兜底 → 走文本 send，sendImage 零调用", async () => {
		const { relay, sent, imgs } = setup(mkTmp());
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION, "好的，马上处理");
		await tick();
		expect(sent).toEqual(["好的，马上处理"]);
		expect(imgs).toHaveLength(0);
	});

	it("转图抛错 → warn 且原文不静默丢（走 sendReply 的错误文案路径）", async () => {
		const { relay, sent, imgs, warns } = setup(mkTmp(), { renderError: new Error("缺少依赖 @napi-rs/canvas") });
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION, "# 渲染失败测试原文");
		await tick();
		// sendReply 的转图失败分支返回「未发送」错误，由 relay 侧 warn；
		// 不静默丢消息 = 日志里能看到原始错误与会话 id。
		expect(imgs).toHaveLength(0);
		expect(sent).toEqual([]);
		expect(warns.some((w) => w.includes("bot relay reply failed"))).toBe(true);
		expect(warns.some((w) => w.includes(SESSION))).toBe(true);
	});

	it("错误/取消回合 → 不回传（send 与 sendImage 都不调用）", async () => {
		for (const reason of [{ kind: "error" }, { kind: "cancelled" }]) {
			const { relay, sent, imgs } = setup(mkTmp());
			await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
			relay.onSessionEvent(SESSION, ev({ type: "turn/start" }));
			relay.onSessionEvent(SESSION, assistantText("半截回复"));
			relay.onSessionEvent(SESSION, ev({ type: "turn/end", data: { reason } }));
			await tick();
			expect(sent).toEqual([]);
			expect(imgs).toEqual([]);
		}
	});

	it("本回合已发过（wasDelivered）→ 兜底不再重复发送", async () => {
		const { relay, sent, imgs } = setup(mkTmp());
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		// 先发一次（模拟别处已通过 sendReply 发过；旧工具时代即工具直发）。
		const { sendReply } = await import("./bot-reply.js");
		expect((await sendReply(SESSION, "# 已发")).ok).toBe(true);
		expect(imgs).toHaveLength(1);
		endTurn(relay, SESSION, "回合输出");
		await tick();
		expect(sent).toEqual([]);
		expect(imgs).toHaveLength(1);
	});

	it("催复指令已删除：turn/end 不再向会话投第二条 steer", async () => {
		const { relay, steered } = setup(mkTmp());
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION);
		await tick();
		// steered 只有投递本身一条 —— 已删除的催复指令不再回来。
		expect(steered).toHaveLength(1);
		expect(steered[0]).toBe("你好");
	});
});

describe("bot-relay 引用回复解读指引（QUOTE_GUIDE）", () => {
	it("引用回复：投递带「[引用 …]」前缀的消息 → steer 收到含 QUOTE_GUIDE 的文本", async () => {
		const { relay, steered } = setup(mkTmp());
		expect(await relay.deliver(SESSION, { kind: "group", id: "123" }, "[引用 群 123] 爱莉：hello")).toBe(true);
		expect(steered).toHaveLength(1);
		expect(steered[0]).toContain("[引用 群 123] 爱莉：hello");
		expect(steered[0]).toContain(QUOTE_GUIDE);
	});

	it("普通消息：投递不带「[引用 …]」前缀的消息 → steer 收到的文本不含 QUOTE_GUIDE", async () => {
		const { relay, steered } = setup(mkTmp());
		expect(await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好")).toBe(true);
		expect(steered).toHaveLength(1);
		expect(steered[0]).toBe("你好");
		expect(steered[0]).not.toContain(QUOTE_GUIDE);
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

describe("bot-ack-recall 提前撤回触发（2026-12-08 任务卡K：送达/会话结束即撤，60s 兜底）", () => {
	const ROUTE_KEY = `private:${PRIVATE_ID}`;

	/** 登记一条「收到」回执，返回撤回 spy（成功发送即撤 / 会话结束即撤共用）。 */
	function armAck(): ReturnType<typeof vi.fn> {
		const recall = vi.fn(async () => {});
		scheduleAckRecall({ routeKey: ROUTE_KEY, messageId: "ack-relay", delayMs: 60_000, recall });
		expect(ackRecallRouteKeysForTest()).toContain(ROUTE_KEY);
		return recall;
	}

	it("回复送达成功（短纯文字）→ flush：撤回一次、登记清空", async () => {
		const { relay } = setup(mkTmp());
		const recall = armAck();
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION, "好的，马上处理");
		await tick();
		expect(recall).toHaveBeenCalledTimes(1);
		expect(ackRecallRouteKeysForTest()).toEqual([]);
	});

	it("回复送达成功（Markdown 转图）→ flush：撤回一次、登记清空", async () => {
		const { relay } = setup(mkTmp());
		const recall = armAck();
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		endTurn(relay, SESSION, "# 标题\n要点");
		await tick();
		expect(recall).toHaveBeenCalledTimes(1);
		expect(ackRecallRouteKeysForTest()).toEqual([]);
	});

	it("会话提前结束（错误回合、无回复）→ 仍 flush：撤回一次、登记清空", async () => {
		const { relay } = setup(mkTmp());
		const recall = armAck();
		await relay.deliver(SESSION, { kind: "private", id: PRIVATE_ID }, "你好");
		relay.onSessionEvent(SESSION, ev({ type: "turn/start" }));
		relay.onSessionEvent(SESSION, ev({ type: "turn/end", data: { reason: { kind: "error" } } }));
		await tick();
		expect(recall).toHaveBeenCalledTimes(1);
		expect(ackRecallRouteKeysForTest()).toEqual([]);
	});
});
