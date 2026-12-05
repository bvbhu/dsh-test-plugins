/**
 * panel-host botBindings.save 防误清空回归（用户 m07743 截图暴露的
 * 2026-11-29 绑定表被两次写回 {"bindings":[]} 事故）。
 *
 * 真源是 bot-bindings.json，面板 UI 在 draft 为空时保存按钮已 disabled，
 * 正常操作不会提交空数组；但异常路径若传入空数组，旧实现会 normalize 后
 * 覆盖真源 → 4 条权威绑定丢失。本测试钉住新的拒绝保护，同时确认正常
 * 保存/空表清空不受影响（不削弱原行为）。
 *
 * 路径走 AS_ONE_BOT_BINDINGS 环境变量指到临时目录，绝不碰真实 ~/.as-one。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { BINDINGS_ENV, invalidateBindingsCache } from "../src/bot-bindings.js";
import { createPanelHost } from "../src/panel-host.js";
import { setupAsOne } from "../src/setup.js";

const temps: string[] = [];
afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
	delete process.env[BINDINGS_ENV];
	invalidateBindingsCache();
});

/** 建临时目录 + 绑定表 + runtime/host，返回可调用的 save 与原始文件内容。 */
async function fixture(bindings: unknown[], extra: Record<string, unknown> = {}) {
	const dir = mkdtempSync(join(tmpdir(), "as-one-panel-host-"));
	temps.push(dir);
	const file = join(dir, "bot-bindings.json");
	const text = `${JSON.stringify({ ...extra, bindings }, null, 2)}\n`;
	writeFileSync(file, text, "utf8");
	process.env[BINDINGS_ENV] = file;
	invalidateBindingsCache();
	const rt = await setupAsOne({ dbPath: join(dir, "as-one.db"), env: {} });
	const host = createPanelHost(rt, { gatewayPort: 4000 });
	return {
		file,
		text,
		save: (raw: unknown[]) => host.ctx.botBindings!.save(raw),
		dispose: () => rt.dispose(),
	};
}

describe("panel-host botBindings.save 允许清空（2026-12-05 用户定案移除保护）", () => {
	/**
	 * 历史：2026-11-29 出过「绑定被清空」回归（m07743），当时的修法是在数据层
	 * 拒绝写入空数组。但那条保护把**合法的「删掉最后一条绑定」也拦死了** ——
	 * 面板上只要只有 1 条绑定，「解除绑定」必然失败，也无法换绑。
	 * 用户实测报错：`解除失败:拒绝保存空绑定表`。定案「移除保护」。
	 *
	 * 空表是**合法目标状态**；那次回归的真实原因是前端 draft 被异常重置，
	 * 属于 UI 层问题，应在 UI 层校验，不该让数据层拒绝合法写入。
	 */
	it("现有非空绑定 + 传入空数组 → 正常清空（删最后一条/换绑都走这条）", async () => {
		const f = await fixture([
			{ route: "private:10001", session: "session-abc", mode: "chat", wakeWords: ["爱莉"] },
			{ route: "group:180568043", session: "session-group", mode: "group-assistant" },
		]);
		try {
			const result = f.save([]);
			expect(result.ok).toBe(true);
			expect(result.message).toContain("已保存 0 条绑定");
			const after = JSON.parse(readFileSync(f.file, "utf8")) as { bindings: unknown[] };
			expect(after.bindings).toEqual([]);
		} finally {
			f.dispose();
		}
	});

	it("现有空绑定 + 传入空数组 → 正常保存（不误伤合法清空）", async () => {
		const f = await fixture([]);
		try {
			const result = f.save([]);
			expect(result.ok).toBe(true);
			expect(result.message).toContain("已保存 0 条绑定");
		} finally {
			f.dispose();
		}
	});

	it("传入非空数组 → 正常写回，保留 _说明 提示字段", async () => {
		const f = await fixture(
			[{ route: "private:10001", session: "session-abc", mode: "chat" }],
			{ _说明: ["keep me"] },
		);
		try {
			const result = f.save([{ route: "private:20002", session: "session-new", mode: "chat" }]);
			expect(result.ok).toBe(true);
			const doc = JSON.parse(readFileSync(f.file, "utf8")) as { _说明?: unknown[]; bindings: unknown[] };
			expect(doc._说明).toEqual(["keep me"]);
			expect(doc.bindings).toHaveLength(1);
		} finally {
			f.dispose();
		}
	});
});
