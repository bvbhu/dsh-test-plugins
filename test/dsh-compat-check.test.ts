/**
 * DSH 升级兼容自检脚本的纯函数单测（不联网、不碰 npm registry）。
 * 覆盖：semver 范围判断（rc/beta 预发布）、升级指南表格解析与段筛选、
 * 敏感标识符抽取、源码字面匹配（临时目录夹具）。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync, mkdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
	collectSourceMatches,
	extractIdentifiers,
	guideVersionsInScope,
	lowerBoundOf,
	parseGuideSections,
	satisfies,
} from "../scripts/dsh-compat-check.mjs";

const RANGE = ">=0.3.0-rc.4 <0.4.0-0 || >=0.4.0-alpha.1 <0.5.0-0";

describe("satisfies（semver 预发布感知）", () => {
	it("0.4.0 的 rc/beta/正式 全部放行", () => {
		for (const v of ["0.4.0-rc.1", "0.4.0-rc.5", "0.4.0-beta.1", "0.4.0", "0.4.5", "0.4.0-alpha.1"]) {
			expect(satisfies(v, RANGE), v).toBe(true);
		}
	});
	it("0.3 线放行；0.5 与 0.2 拒绝", () => {
		for (const v of ["0.3.0-rc.4", "0.3.0-rc.5", "0.3.1"]) expect(satisfies(v, RANGE), v).toBe(true);
		expect(satisfies("0.5.0", RANGE)).toBe(false);
		expect(satisfies("0.2.2-rc.5", RANGE)).toBe(false);
	});
	it("预发布规则：>=0.3.0-rc.4 <0.5.0-0 不含 0.4.0-alpha.1（同元组预发布比较器才匹配）", () => {
		expect(satisfies("0.4.0-alpha.1", ">=0.3.0-rc.4 <0.5.0-0")).toBe(false);
		expect(satisfies("0.4.0-alpha.1", ">=0.4.0-alpha.1 <0.5.0-0")).toBe(true);
	});
});

describe("engines.dsh 下界解析", () => {
	it("取第一个比较器的版本", () => {
		expect(lowerBoundOf(RANGE)).toBe("0.3.0-rc.4");
		expect(lowerBoundOf("^0.2.2-alpha.2")).toBe("0.2.2-alpha.2");
	});
});

describe("parseGuideSections / guideVersionsInScope", () => {
	const readme = [
		"# Upgrade guides",
		"",
		"## v0.3.0-rc.4",
		"",
		"| Item | Summary | 摘要 | [en](a) | [zh](b) |",
		"| --- | --- | --- | --- | --- |",
		"| agent-factory-start | Agent factories implement start. | 工厂实现 start。 | [x](x1) | [zh](z1) |",
		"",
		"## v0.4.0-alpha.1",
		"",
		"| Item | Summary | 摘要 | [en](a) | [zh](b) |",
		"| --- | --- | --- | --- | --- |",
		"| workspace-environment | `Workspace.path` removed. | 工作区 v3。 | [x](x2) | [zh](z2) |",
		"| cordis-associate-colon | keys use `:` instead of `.`. | 关联键。 | [x](x3) | [zh](z3) |",
		"",
	].join("\n");

	it("解析段落与表格行（跳过表头/分隔行）", () => {
		const sections = parseGuideSections(readme);
		expect(sections.map((s) => s.version)).toEqual(["0.3.0-rc.4", "0.4.0-alpha.1"]);
		expect(sections[1].items).toHaveLength(2);
		expect(sections[1].items[0]).toEqual({ item: "workspace-environment", summary: "`Workspace.path` removed." });
	});

	it("段筛选：下界之后到 target（含 target），按 semver 升序", () => {
		const sections = parseGuideSections(readme);
		expect(guideVersionsInScope(sections, "0.3.0-rc.4", "0.4.0-alpha.1")).toEqual(["0.4.0-alpha.1"]);
		// 下界之前与 target 之后的段都不选
		expect(guideVersionsInScope(sections, "0.3.0-rc.4", "0.3.0-rc.4")).toEqual([]);
	});

	it("多段排序（预发布 < 正式）", () => {
		const multi = [
			"## v0.3.0-rc.5",
			"| a | b | c | [e](1) | [z](1) |",
			"## v0.3.1",
			"| c | d | e | [e](2) | [z](2) |",
			"## v0.4.0-alpha.1",
			"| e | f | g | [e](3) | [z](3) |",
		].join("\n");
		const sections = parseGuideSections(multi);
		expect(guideVersionsInScope(sections, "0.3.0-rc.4", "0.4.0-alpha.1")).toEqual(["0.3.0-rc.5", "0.3.1", "0.4.0-alpha.1"]);
	});
});

describe("extractIdentifiers", () => {
	it("反引号词、camelCase、snake_case、点路径都被抽取", () => {
		const ids = extractIdentifiers("`agentCarrier` removed; use `scopeTarget(agent, agent)`. Workspace.path gone. compactionRetries rejected.");
		expect(ids).toEqual(expect.arrayContaining(["agentCarrier", "scopeTarget(agent, agent)", "Workspace.path", "compactionRetries"]));
	});
	it("过滤短词与噪声", () => {
		expect(extractIdentifiers("minor tweak and a fix")).toEqual([]);
		expect(extractIdentifiers("read `ctx.on` third arg")).toContain("ctx.on");
	});
});

describe("collectSourceMatches", () => {
	const dirs: string[] = [];
	function mkRepo(files: Record<string, string>): string {
		const root = mkdtempSync(join(tmpdir(), "as-one-compat-check-"));
		dirs.push(root);
		for (const [rel, content] of Object.entries(files)) {
			const p = join(root, rel);
			mkdirSync(p.slice(0, p.lastIndexOf("/")), { recursive: true });
			writeFileSync(p, content);
		}
		return root;
	}
	function cleanup(): void {
		for (const d of dirs.splice(0)) rmSync(d, { recursive: true, force: true });
	}

	it("命中列出 file:line；跳过 .test. 与非 .ts/.tsx", () => {
		const root = mkRepo({
			"src/bot-relay.ts": 'const a = agents.get(id);\nconst b = 1;\n',
			"src/bot-relay.test.ts": "agents.get(id);\n",
			"src/notes.md": "agents.get(id);\n",
		});
		const m = collectSourceMatches(["agents.get"], root);
		expect([...m.keys()]).toEqual(["agents.get"]);
		const hits = m.get("agents.get")!;
		expect(hits).toEqual([{ file: "src/bot-relay.ts", line: 1 }]);
		cleanup();
	});

	it("未命中不出现在结果里", () => {
		const root = mkRepo({ "src/a.ts": "nothing here\n" });
		expect(collectSourceMatches(["agentCarrier"], root).size).toBe(0);
		cleanup();
	});
});
