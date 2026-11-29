/**
 * 设置页长标签卡片的布局类静态断言（用户 m07563/m07743 首次报重叠、
 * m08298/m08302 二次报重叠：minmax(172px, max-content) 在 963px 页面仍压字）。
 *
 * 提示音卡与人设卡的标签带长说明（「（内置名或音频文件路径）」「（空 = 不注入；
 * 相对路径按 ~/.as-one/ 解析）」），远超常规 172px 标签列；而设置页 `.kv-grid`
 * 是固定 172px + `white-space: nowrap`，长标签会横向溢出压到右侧输入框。
 * 现行修法（m08298/m08302）：这两张卡各加专用类（chime-grid / persona-grid），
 * 标签列/控件列走分数 `minmax(0, 1fr) minmax(0, 2fr)` + `.k{white-space:normal;
 * overflow-wrap:anywhere;line-height:1.4}` + `.v{min-width:0}` —— 标签折行、
 * 两列都不低于 0，绝不叠字。
 *
 * 放在 test/ 是因为 vitest 的 include 模式只扫 src/ core/ panel/ test/，
 * panel-ui/ 的源码没法就地放测试（项目无 panel-ui 前端测试基建，只能静态钉）。
 */
import { readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const panelTs = readFileSync(join(here, "..", "panel-ui", "pages", "SettingsPanel.tsx"), "utf8");
const css = readFileSync(join(here, "..", "panel-ui", "styles.css"), "utf8");

describe("设置页长标签卡片布局类", () => {
  it("提示音卡与人设卡的 kv-grid 带专用类", () => {
    expect(panelTs).toContain(`className="kv-grid chime-grid"`);
    expect(panelTs).toContain(`className="kv-grid persona-grid"`);
  });

  it("CSS 分数列布局：标签折行、控件列 min-width:0", () => {
    expect(css).toContain(".settings-page .kv-grid.chime-grid,");
    expect(css).toContain(".settings-page .kv-grid.persona-grid {");
    expect(css).toContain("grid-template-columns: minmax(0, 1fr) minmax(0, 2fr);");
    expect(css).toContain("white-space: normal;");
    expect(css).toContain("overflow-wrap: anywhere;");
    expect(css).toContain("line-height: 1.4;");
    expect(css).toContain("min-width: 0;");
  });

  it("不再残留已被证伪的 max-content 修法（注释里提及历史可以，规则里不能有）", () => {
    expect(css).not.toMatch(/grid-template-columns:\s*minmax\(172px,\s*max-content\)/);
  });

  it("人设卡不提供内容预览框（用户 m08677 / AGENTS.md:76）", () => {
    expect(panelTs).not.toContain("persona-preview");
    expect(panelTs).not.toContain("/as-one/persona");
    expect(panelTs).not.toContain("人设内容读取中");
    expect(css).not.toMatch(/\.persona-preview\s*\{/);
    // 路径输入框仍保留（用户 m08320 确认）。
    expect(panelTs).toContain(`id="bot-persona"`);
    expect(panelTs).toContain(`botSpecsOf("bot.persona").map((s) => botField("bot.persona", s))`);
  });
});
