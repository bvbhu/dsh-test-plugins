/**
 * scripts/scope-panel-css.mjs 回归：portal 弹层必须保持全局（lead m02233/m02239 定案）。
 *
 * 真实页阻断根因：scope 脚本把所有选择器强制加 `.asone-panel` 祖先，而 PopoverField
 * 用 createPortal 把弹层挂到 document.body —— `.settings-popover` 被限定成
 * `.asone-panel .settings-popover` 永不命中，computed position=static、弹层不可见；
 * 且弹层子元素规则（settings-select-option 系列等约 19 条）同样被破坏，body portal
 * 也取不到面板作用域的 --surface/--border/--text 变量。
 *
 * 钉住：
 * 1. portal 白名单（弹层本体 + 弹层内容类）保持全局，不加前缀。
 * 2. 普通面板选择器仍照旧加 `.asone-panel` 前缀（不整体放开）。
 * 3. `:root` 变量块既作用域化又追加全局副本（portal 变量兜底）。
 * 4. @keyframes 不被动。
 * 5. 真实 styles.css 全量过一遍：无 `.asone-panel .settings-popover` 前缀残留。
 */
import { createRequire } from "node:module";
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { describe, expect, it } from "vitest";

// @ts-expect-error — 构建脚本 ESM，无类型声明
import { scopePanelCss } from "../scripts/scope-panel-css.mjs";

const require = createRequire(import.meta.url);
const postcss = require("postcss");

const SAMPLE = `
:root { --surface: #fff; --text: #111; }
.kv-grid { display: grid; }
.settings-popover { position: fixed; z-index: 10000; }
.settings-select-option.is-selected { color: var(--accent); }
.settings-select-option + .settings-select-option { margin-top: 2px; }
.target-popover-search > .input { flex: 1 1 auto; }
@media (max-width: 720px) {
  .settings-popover { border-radius: 8px; }
  .kv-grid .v > .settings-suggestion { width: 100%; }
}
@keyframes settings-popover-in { from { opacity: 0; } to { opacity: 1; } }
`;

describe("scopePanelCss：portal 弹层白名单保持全局", () => {
	it("弹层本体 .settings-popover 不加前缀（position:fixed 生效前提）", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain(".settings-popover { position: fixed; z-index: 10000; }");
		expect(out).not.toContain(".asone-panel .settings-popover");
	});

	it("弹层内容类（选项/搜索/计数/状态）保持全局", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain(".settings-select-option.is-selected { color: var(--accent); }");
		expect(out).toContain(".settings-select-option + .settings-select-option { margin-top: 2px; }");
		expect(out).toContain(".target-popover-search > .input { flex: 1 1 auto; }");
	});

	it("媒体查询内的弹层规则同样保持全局，普通规则仍加前缀", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain(".settings-popover { border-radius: 8px; }");
		expect(out).toContain(".asone-panel .kv-grid .v > .settings-suggestion { width: 100%; }");
	});

	it("普通面板选择器照旧加 .asone-panel 前缀（不是整体放开）", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain(".asone-panel .kv-grid { display: grid; }");
	});

	it(":root 变量块作用域化 + 追加全局副本（portal 变量兜底）", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain(".asone-panel { --surface: #fff; --text: #111; }");
		// 全局副本：portal（body 级）取得到 --surface/--text。
		const rootRules = postcss
			.parse(out)
			.nodes.filter((n: { type: string; selector: string }) => n.type === "rule" && n.selector.trim() === ":root");
		expect(rootRules.length).toBeGreaterThanOrEqual(1);
		const vars = new Set<string>();
		for (const rule of rootRules) rule.walkDecls((d: { prop: string }) => vars.add(d.prop));
		expect(vars.has("--surface")).toBe(true);
		expect(vars.has("--text")).toBe(true);
	});

	it("@keyframes 体不被改写", () => {
		const out = scopePanelCss(SAMPLE);
		expect(out).toContain("@keyframes settings-popover-in");
		expect(out).not.toContain(".asone-panel @keyframes");
	});

	it("真实 styles.css 全量作用域后无 .asone-panel .settings-popover 残留", () => {
		const css = readFileSync(resolve(process.cwd(), "panel-ui/styles.css"), "utf8");
		const out = scopePanelCss(css);
		expect(out).not.toContain(".asone-panel .settings-popover");
		expect(out).not.toContain(".asone-panel .settings-select-option");
		expect(out).not.toContain(".asone-panel .target-popover-search");
		expect(out).not.toContain(".asone-panel .picker-status");
		// 普通规则仍在面板作用域内（未整体放开）。
		expect(out).toContain(".asone-panel .kv-grid");
		// 弹层变量兜底副本存在。
		expect(out).toContain(":root {");
	});
});
