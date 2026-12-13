/**
 * bot-session-tools 行装配测试 —— 用户 2026-12-13 定案「四行合一，桥接归位 bot-dsh」。
 *
 * 本行现在是空壳兼容行：只保留 export（profile 的 preset-bot 仍引用它）。
 * apply 不做任何事 —— 再做一次 setReplyChannel / session/event 订阅会和
 * bot-dsh 重复接线，破坏「每回合只发一次」的去重语义。
 *
 * 纪律：node 环境、不发网络；ctx 用最小 mock。
 */
import { describe, expect, it } from "vitest";
import type { Context } from "./context-types.js";
import { apply, inject, name } from "./bot-session-tools.js";

describe("bot-session-tools 空壳兼容行（2026-12-13 桥接并入 bot-dsh）", () => {
	it("保留 export（profile preset-bot 引用，删掉会让预设激活失败）", () => {
		expect(name).toBe("@bvbhu/as-one/bot-session-tools");
		expect(inject).toEqual(["tools"]);
		expect(typeof apply).toBe("function");
	});

	it("apply 是空操作：不订阅事件、不注册工具、不碰 bot-reply 单例", () => {
		const events: string[] = [];
		const registered: string[] = [];
		const ctx = {
			logger: { warn: () => {}, info: () => {}, error: () => {} },
			get: (): unknown => undefined,
			on: (event: string): (() => void) => {
				events.push(event);
				return () => {};
			},
			events: { on: (event: string): (() => void) => { events.push(event); return () => {}; } },
			provide: () => {},
			tools: { register: (def: { name: string }): (() => void) => { registered.push(def.name); return () => {}; } },
		} as unknown as Context;
		apply(ctx);
		expect(events).toEqual([]);
		expect(registered).toEqual([]);
	});
});
