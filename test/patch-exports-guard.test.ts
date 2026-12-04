/**
 * 回归防护（用户 2026-11-29 定案根因）：cordis.patch.yml 里每个
 * `name: '@bvbhu/as-one/<sub>'` 的 patch 行，DSH 装载时都会按这个子路径
 * import 包；若 package.json `exports` 漏了 `./<sub>`，该行 apply 抛错、
 * 整行静默不加载（曾导致 /as-one/persona 404、bot-chat 永远 pending）。
 *
 * 本测试零依赖解析两文件，保证「新增 patch 行」与「exports + lib 产物」
 * 三者同步；以后漏写 exports 或忘记构建对应 lib 会直接失败。
 */
import { existsSync, readFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");
const patchFile = join(root, "cordis.patch.yml");
const pkgFile = join(root, "package.json");

/** 从 patch 文本里抓所有 `- id: as-one-*` + 紧随其后的 `name: '@bvbhu/as-one/<sub>'` 对。 */
function patchSubpaths(text: string): Array<{ id: string; sub: string }> {
	const rows: Array<{ id: string; sub: string }> = [];
	const lines = text.split(/\r?\n/);
	for (let i = 0; i < lines.length; i += 1) {
		const id = /^\s*-\s*id:\s*(as-one-[\w-]+)\s*$/.exec(lines[i])?.[1];
		if (!id) continue;
		// name 紧跟在 id 后（允许中间有注释行/空行），到下一个 `- id:` 前为止。
		for (let j = i + 1; j < lines.length && !/^\s*-\s*id:/.test(lines[j]); j += 1) {
			const name = /^\s*name:\s*['"]?@bvbhu\/as-one\/([\w-]+)['"]?\s*$/.exec(lines[j])?.[1];
			if (name) {
				rows.push({ id, sub: name });
				break;
			}
		}
	}
	return rows;
}

describe("cordis.patch.yml ↔ package.json exports ↔ lib/ 产物一致性（根因回归防护）", () => {
	const rows = patchSubpaths(readFileSync(patchFile, "utf8"));
	const exportsMap = (JSON.parse(readFileSync(pkgFile, "utf8")) as { exports?: Record<string, unknown> }).exports ?? {};

	it("解析到 patch 行（防止正则失配时测试空跑）", () => {
		expect(rows.length).toBeGreaterThan(0);
		// 定案根因涉及的两行必须在覆盖范围内（bot-mode-policy 已按 m25000 删档位移除）。
		expect(rows.map((r) => r.sub)).toContain("bot-persona");
		expect(rows.map((r) => r.sub)).toContain("bot-chat");
	});

	for (const { id, sub } of rows) {
		it(`${id}: exports 含 ./${sub} 且 lib/${sub}.js 存在`, () => {
			expect(Object.prototype.hasOwnProperty.call(exportsMap, `./${sub}`), `${id} 缺 exports "./${sub}"`).toBe(true);
			expect(existsSync(join(root, "lib", `${sub}.js`)), `${id} 缺构建产物 lib/${sub}.js`).toBe(true);
		});
	}
});
