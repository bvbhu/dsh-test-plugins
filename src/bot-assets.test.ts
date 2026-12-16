import { afterEach, describe, expect, it } from "vitest";
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { AS_ONE_HOME_ENV, bindingPromptPrefixOf } from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";
import {
	botFileRelName,
	deleteBotFile,
	importBotFile,
	listBotFiles,
	renameBotFile,
	seedBundledPersonas,
} from "./bot-assets.js";

const temps: string[] = [];

function mkTmp(): string {
	const dir = mkdtempSync(join(tmpdir(), "as-one-assets-"));
	temps.push(dir);
	return dir;
}

function envFor(home: string): NodeJS.ProcessEnv {
	return { [AS_ONE_HOME_ENV]: home } as NodeJS.ProcessEnv;
}

afterEach(() => {
	for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
});

function binding(overrides: Partial<BotBinding> = {}): BotBinding {
	return {
		route: "private:123",
		session: "session-a",
		wakeWords: [],
		schedule: null,
		...overrides,
	};
}

describe("bindingPromptPrefixOf", () => {
	it("2026-12-16 定案：缺省不注入模式说明；modePromptPath=\\\"\\\" 仅人设；文件覆盖内置", () => {
		const home = mkTmp();
		const prev = process.env.AS_ONE_HOME;
		process.env.AS_ONE_HOME = home;
		try {
			writeFileSync(join(home, "custom.md"), "自定义人设", { encoding: "utf8", flag: "wx" });
			writeFileSync(join(home, "mode.md"), "自定义模式说明", { encoding: "utf8", flag: "wx" });
			const globalPersona = "【人设】\n全局人设\n\n";
			const opts = { globalPersonaPrefix: () => globalPersona };

			// 缺省（modePromptPath undefined）：不注入模式段，也不注入内置文案
			// （2026-12-16 用户定案：行为与 DSH 自带预设完全一致，重复注入只占 token）。
			// 断言「不含 header」与「不含旧内置文案」两条。
			const both = bindingPromptPrefixOf(binding(), opts);
			expect(both).not.toContain("【模式说明】");
			expect(both).not.toContain("你正在通过 QQ 与真人对话");
			expect(both.endsWith(globalPersona)).toBe(true);

			// modePromptPath=""：不注入模式段，仅人设。
			expect(bindingPromptPrefixOf(binding({ modePromptPath: "" }), opts)).toBe(globalPersona);

			// modePromptPath 非空文件：仍注入该文件内容 + 【模式说明】 header，人设在后。
			const customMode = bindingPromptPrefixOf(binding({ modePromptPath: "mode.md" }), opts);
			expect(customMode.startsWith("【模式说明】\n自定义模式说明\n\n")).toBe(true);
			expect(customMode.endsWith(globalPersona)).toBe(true);

			// personaPath=""：显式不注入人设（模式段同样不注入 → 空串）。
			expect(bindingPromptPrefixOf(binding({ personaPath: "" }), opts)).toBe("");

			// personaPath 非空文件：本绑定人设，不继承全局。
			const ownPersona = bindingPromptPrefixOf(binding({ personaPath: "custom.md" }), opts);
			expect(ownPersona).toContain("自定义人设");
			expect(ownPersona).not.toContain("全局人设");

			// 用户 2026-12-04 m25000 删档位后不再支持 "mode:<m>" 稳定键：
			// 这类值现在按普通文件名去读文件，读不到即视为无模式说明（只有人设段）。
			expect(bindingPromptPrefixOf(binding({ modePromptPath: "mode:chat" }), opts)).toBe(globalPersona);
		} finally {
			if (prev === undefined) delete process.env.AS_ONE_HOME;
			else process.env.AS_ONE_HOME = prev;
		}
	});
});

describe("统一文件库", () => {
	it("导入拒绝覆盖，rename 同步绑定引用，delete 保护引用", () => {
		const home = mkTmp();
		const env = envFor(home);
		expect(importBotFile("persona", "a.md", Buffer.from("内容甲").toString("base64"), env)).toEqual({ ok: true, name: "a.md" });
		expect(importBotFile("persona", "a.md", Buffer.from("覆盖").toString("base64"), env).ok).toBe(false);
		expect(listBotFiles("persona", env)).toHaveLength(1);

		writeFileSync(join(home, "bot-bindings.json"), JSON.stringify({
			bindings: [{ route: "private:1", session: "s", personaPath: botFileRelName("persona", "a.md") }],
		}), "utf8");
		expect(renameBotFile("persona", "a.md", "b.md", env).ok).toBe(true);
		const doc = JSON.parse(readFileSync(join(home, "bot-bindings.json"), "utf8")) as { bindings: Array<Record<string, unknown>> };
		expect(doc.bindings[0]?.personaPath).toBe(botFileRelName("persona", "b.md"));

		const protectedDelete = deleteBotFile("persona", "b.md", env);
		expect(protectedDelete.ok).toBe(false);
		if (!protectedDelete.ok) expect(protectedDelete.message).toContain("引用");
	});
});

describe("seedBundledPersonas", () => {
	function assetDirWith(files: Record<string, string>): string {
		const dir = mkTmp();
		for (const [name, text] of Object.entries(files)) writeFileSync(join(dir, name), text, "utf8");
		return dir;
	}

	it("首次播种：仅复制 *.md/.markdown/.txt，其他扩展名与子目录不带入", () => {
		const home = mkTmp();
		const assetDir = assetDirWith({
			"deepseek-qq.md": "# 大肥鱼",
			"note.markdown": "# 备注",
			"legacy.txt": "旧格式",
			"meta.json": "{}",
		});
		mkdirSync(join(assetDir, "nested"), { recursive: true });

		const res = seedBundledPersonas(home, assetDir);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.seeded.sort()).toEqual(["deepseek-qq.md", "legacy.txt", "note.markdown"]);
		expect(readFileSync(join(home, "personas", "deepseek-qq.md"), "utf8")).toBe("# 大肥鱼");
		expect(existsSync(join(home, "personas", "meta.json"))).toBe(false);
		expect(listBotFiles("persona", envFor(home)).map((e) => e.name).sort())
			.toEqual(["deepseek-qq.md", "legacy.txt", "note.markdown"]);
	});

	it("二次播种幂等：同名一律跳过，用户改动保留", () => {
		const home = mkTmp();
		const assetDir = assetDirWith({ "deepseek-qq.md": "# 内置" });
		expect(seedBundledPersonas(home, assetDir).ok).toBe(true);
		// 用户手工改了同名文件：二次播种绝不能覆盖。
		writeFileSync(join(home, "personas", "deepseek-qq.md"), "# 用户改的", "utf8");
		const second = seedBundledPersonas(home, assetDir);
		expect(second.ok).toBe(true);
		if (!second.ok) return;
		expect(second.seeded).toEqual([]);
		expect(readFileSync(join(home, "personas", "deepseek-qq.md"), "utf8")).toBe("# 用户改的");
	});

	it("用户手工同名文件优先：播种跳过且不删除任何用户文件", () => {
		const home = mkTmp();
		const assetDir = assetDirWith({ "deepseek-qq.md": "# 内置", "mine.md": "# 内置二" });
		mkdirSync(join(home, "personas"), { recursive: true });
		writeFileSync(join(home, "personas", "deepseek-qq.md"), "# 用户的同名", "utf8");
		writeFileSync(join(home, "personas", "user-only.txt"), "# 只属于用户", "utf8");

		const res = seedBundledPersonas(home, assetDir);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(res.seeded).toEqual(["mine.md"]);
		expect(readFileSync(join(home, "personas", "deepseek-qq.md"), "utf8")).toBe("# 用户的同名");
		// 用户独有文件原样保留。
		expect(readFileSync(join(home, "personas", "user-only.txt"), "utf8")).toBe("# 只属于用户");
	});

	it("assetDir 缺失：安全跳过并报清晰错误，不抛、不建目录", () => {
		const home = mkTmp();
		const res = seedBundledPersonas(home, join(home, "no-such-assets"));
		expect(res.ok).toBe(false);
		if (res.ok) return;
		expect(res.message).toContain("资产目录不存在");
		expect(existsSync(join(home, "personas"))).toBe(false);
	});

	it("home 目录不存在时自动创建 personas 目录", () => {
		const home = join(mkTmp(), "deep", "nested");
		const assetDir = assetDirWith({ "deepseek-qq.md": "# 大肥鱼" });
		const res = seedBundledPersonas(home, assetDir);
		expect(res.ok).toBe(true);
		if (!res.ok) return;
		expect(readFileSync(join(home, "personas", "deepseek-qq.md"), "utf8")).toBe("# 大肥鱼");
	});
});

