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

  it("会话绑定卡为卡片式布局（用户 m08493 优化样式，2026-11-30 重排）", () => {
    // 顶部摘要条（私聊/群徽标 + 号码 + 模式徽标 + 删除/更多）+ 主编辑区栅格 +
    // 「更多」浅背景面板；旧的 binding-main / binding-row-actions 流式结构已移除。
    expect(panelTs).toContain('className="binding-head"');
    expect(panelTs).toContain("kind-badge");
    expect(panelTs).toContain("mode-badge");
    expect(css).toContain(".binding-field-grid {");
    expect(css).toContain("grid-template-columns: repeat(auto-fit, minmax(170px, 1fr));");
    expect(css).toContain(".binding-extra {");
    expect(css).not.toMatch(/\.binding-main\s*\{/);
    expect(css).not.toMatch(/\.binding-row-actions\s*\{/);
  });

  it("嵌套卡片叠加色层，表单控件使用实底（用户 m08493 视觉诉求）", () => {
    // 外层 setting-card 与内层 binding-row 都用 surface 系 token，不再只有框线；
    // input/select 使用 surface-input，避免背景图透过控件。
    expect(css).toContain("--surface-layer: color-mix(in srgb, var(--surface)");
    expect(css).toContain("--surface-input: var(--dsw-alias-bg-layer-1");
    expect(css).toMatch(/\.settings-page \.card\.setting-card \{[\s\S]*?background: color-mix\(in srgb, var\(--surface\)/);
    expect(css).toMatch(/\.settings-page \.card\.setting-card \.binding-row \{[\s\S]*?background: var\(--surface-layer\)/);
    expect(css).toMatch(/\.binding-field > \.input,[\s\S]*?background: var\(--surface-input\)/);
  });

  it("会话绑定接入 SL 目标列表且允许不绑定（用户 m08493）", () => {
    // 列表不可用时保留手填；TargetPicker 显示 name/remark + ID；SessionPicker 可清空。
    expect(panelTs).toContain("rendererApi.listBotTargets()");
    expect(panelTs).toContain("function TargetPicker");
    expect(panelTs).toContain("item.remark ? ` · Remark: ${item.remark}`");
    expect(panelTs).toContain('item.groupName ? ` · Name: ${item.groupName}`');
    expect(panelTs).toContain("不绑定（静默）");
    expect(panelTs).toContain('props.onChange("")');
  });

  it("模式与通知目标统一新语义，旧主人/owner 文案不再出现（m08493）", () => {
    expect(panelTs).toContain('"chat" ? "Chat"');
    expect(panelTs).toContain('"group-assistant" ? "Assistant"');
    expect(panelTs).toContain('"personal-assistant"');
    expect(panelTs).toContain('"Super Assistant"');
    expect(panelTs).toContain('id="bot-notify"');
    expect(panelTs).toContain("Notification Targets");
    expect(panelTs).not.toContain("主人");
    expect(panelTs).not.toContain("群助理");
    expect(panelTs).not.toContain("个人助理");
    expect(panelTs).not.toContain('botSpecsOf("bot.owner")');
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    expect(constants).toContain('key: "bot.notify.targets"');
    expect(constants).not.toContain('key: "bot.owner.qq"');
    expect(constants).not.toContain('key: "bot.mhy.signin.ownerQQ"');
  });

  it("通知目标列表与绑定共用 SL 选择器，窄屏不溢出（m08493）", () => {
    expect(css).toContain(".notify-target-row {");
    expect(css).toContain(".target-pop {");
    expect(css).toMatch(/@media \(max-width: 560px\)[\s\S]*?\.notify-target-row/);
  });
});
