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
const popoverTs = readFileSync(join(here, "..", "panel-ui", "components", "PopoverField.tsx"), "utf8");
const selectTs = readFileSync(join(here, "..", "panel-ui", "components", "SettingsSelect.tsx"), "utf8");
const botToolsTs = readFileSync(join(here, "..", "panel-ui", "components", "BotBindingTools.tsx"), "utf8");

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

  it("会话绑定接入合并目标列表，静默只在会话候选中选择（用户 2026-11-30 定案）", () => {
    // 好友与群聊同列搜索/选择，选中项自动同步 route/kind；备注优先、ID 可见。
    expect(panelTs).toContain("rendererApi.listBotTargets()");
    expect(panelTs).toContain("function targetChoices");
    expect(panelTs).toContain("...targets.friends.map");
    expect(panelTs).toContain("...targets.groups.map");
    expect(panelTs).toContain("choice.remark.trim() || choice.name.trim()");
    expect(panelTs).toContain('props.onChange(hit?.id ?? "")');
    expect(panelTs).toContain("不选择（静默）");
    expect(panelTs).toContain('value={props.value.trim() === "" ? "不选择（静默）" : display}');
    expect(panelTs).toContain("不路由任何消息 · 保存时写入空会话");
    expect(panelTs).toContain('session-workspace-filter');
    expect(panelTs).toContain('item.kind === "private" ? "好友" : "群聊"');
    expect(panelTs).toContain("全部 <span>{results.length}</span>");
    expect(panelTs).not.toContain("不绑定（静默）");
    expect(panelTs).not.toContain("session-unbound");
    expect(panelTs).not.toContain("binding-session-status");
    expect(panelTs).not.toContain("解除绑定");
    expect(css).not.toContain(".session-unbound");
    expect(css).not.toContain(".binding-session-status");
  });

  it("绑定与通知目标移除独立 Type，模式仅显示中文（用户 2026-11-30 定案）", () => {
    expect(panelTs).not.toContain("类型 / Type");
    expect(panelTs).toContain('"chat" ? "聊天"');
    expect(panelTs).toContain('"group-assistant" ? "助理"');
    expect(panelTs).toContain('const modeLabel = props.row.mode === "chat" ? "聊天" : props.row.mode === "group-assistant" ? "助理" : "超级助理"');
    expect(panelTs).toContain('label: "聊天"');
    expect(panelTs).toContain('label: "助理"');
    expect(panelTs).toContain('label: "超级助理"');
    expect(panelTs).not.toContain('label: "Chat"');
    expect(panelTs).not.toContain('label: "Assistant"');
    expect(panelTs).not.toContain('label: "Super Assistant"');
    expect(panelTs).not.toContain('? "Chat"');
    expect(panelTs).not.toContain('? "Assistant"');
    expect(panelTs).not.toContain('? "Super Assistant"');
    // 顶部徽标与候选图标仍在，TargetPicker 选择时继续写 private/group route。
    expect(panelTs).toContain('kind === "group" ? "群聊" : "好友"');
    expect(panelTs).toContain("setKind(item.kind)");
    expect(panelTs).toContain('route: `${nextKind}:${id}`');
    expect(css).toContain("grid-template-columns: minmax(180px, 1fr) minmax(150px, 0.7fr) auto;");
    expect(css).toMatch(/\.notify-target-row > \.rowBtn\.danger \{\s*grid-column: 3;/);
  });

  it("弹层用 document capture 关闭外点，并把完整锚点热区视为内部", () => {
    // 浏览按钮曾不在 anchorRef 内：pointerdown 先关、click 再开，造成外点/自身热区关闭失效。
    expect(popoverTs).toContain('document.addEventListener("pointerdown", onPointerDown, true)');
    expect(popoverTs).toContain('document.removeEventListener("pointerdown", onPointerDown, true)');
    expect(popoverTs).toContain("anchorContainerRef");
    expect(popoverTs).toContain("anchorContainerRef?.current?.contains(target) === true");
    expect(popoverTs).toContain("onPointerDown");
    expect(popoverTs).toContain("onClose()");
    // 三类控件都把整个 input/button 容器交给弹层，点自身浏览按钮只走 toggle。
    expect(panelTs.match(/anchorContainerRef=\{anchorContainerRef\}/g)).toHaveLength(2);
    expect(selectTs.match(/anchorContainerRef=\{anchorContainerRef\}/g)).toHaveLength(2);
    expect(selectTs).toContain("ref={anchorContainerRef}");
    expect(panelTs).toContain("ref={anchorContainerRef}");
    expect(panelTs.match(/if \(open\) return;\s*searchFocusRef\.current = true;/g)).toHaveLength(2);
    // 外点关闭不依赖宿主是否阻止冒泡；键盘关闭仍保留 Escape/Tab。
    expect(popoverTs).toContain('if (event.key === "Escape")');
    expect(popoverTs).toContain('event.key === "Tab"');
  });

  it("目标与会话搜索保持 DOM 焦点，用 activedescendant 导航（2026-11-30 复核修复）", () => {
    // 不可聚焦 option 不能靠 .focus() 换项；方向键只更新 activeIndex，Enter 再提交。
    const pickerSections = ["function TargetPicker", "function SessionPicker"].map((name) => {
      const start = panelTs.indexOf(name);
      return panelTs.slice(start, panelTs.indexOf("\nfunction ", start + name.length));
    });
    for (const picker of pickerSections) {
      expect(picker).toContain('role="combobox"');
      expect(picker).toContain("aria-activedescendant");
      expect(picker).toContain("setActiveIndex(next)");
      expect(picker).toContain("searchRef.current?.focus()");
      expect(picker).toContain('tabIndex={-1}');
      expect(picker).not.toMatch(/getElementById\([^\n]+\)\?\.focus\(\)/);
    }
    expect(pickerSections[0]).toContain('aria-controls={open ? optionsId : undefined}');
    expect(pickerSections[0]).toContain('role="listbox" aria-label="QQ 好友与群聊目标"');
    expect(pickerSections[1]).toContain('`${optionsId}-silent`');
    expect(pickerSections[1]).toContain("if (activeIndex === 0) choose(null)");
  });

  it("模式与通知目标统一新语义，旧主人/owner 文案不再出现（m08493）", () => {
    expect(panelTs).toContain('value: "chat"');
    expect(panelTs).toContain('value: "group-assistant"');
    expect(panelTs).toContain('value: "personal-assistant"');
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

  it("设置页下拉全部改为可搜索 portal 弹层，长选项不截断（2026-11-30）", () => {
    expect(panelTs).not.toContain("<datalist");
    expect(panelTs).not.toMatch(/<select\s/);
    expect(panelTs).toContain("SettingsSelect");
    expect(panelTs).toContain("SuggestionInput");
    expect(panelTs).toContain("PopoverField");
    expect(panelTs).toContain("SETTINGS_CARD_INTRO");
  });

  it("统一下拉与候选弹层具备键盘、长文本和主题样式", () => {
    expect(css).toContain(".settings-popover {");
    expect(css).toContain("position: fixed;");
    expect(css).toContain(".settings-select-option-label {");
    expect(css).toContain("white-space: normal;");
    expect(css).toContain("overflow-wrap: anywhere;");
    expect(css).toContain(".settings-picker-options {");
    expect(css).toContain("overscroll-behavior: contain;");
    expect(css).toContain("@media (prefers-reduced-motion: reduce)");
    expect(css).toContain("var(--surface-input)");
    expect(css).toContain("var(--accent-soft)");
  });

  it("Bot 卡新增会话创建、绑定级人设/模式说明与文件库（task-15）", () => {
    // 一键创建：真实 sessionId，失败不绑定，自动绑定只提交当前 route。
    expect(panelTs).toContain("SessionCreateButton");
    expect(botToolsTs).toContain("createAndBindBotSession");
    expect(panelTs).toContain("bindBotSession");
    expect(botToolsTs).toContain("listBotWorkspaces");
    expect(panelTs).toContain("bindCurrentBinding");
    expect(panelTs).toContain("personaPath");
    expect(panelTs).toContain("modePromptPath");
    expect(panelTs).toContain("重试绑定");
    expect(panelTs).toContain("pendingBind");
    // 文件库与迁移卡片接入。
    expect(panelTs).toContain("BotFileLibraryCard");
    expect(panelTs).toContain("BotMigrationCard");
    expect(panelTs).toContain("listBotFiles");
    expect(botToolsTs).toContain("importBotFile");
    expect(panelTs).toContain("renameBotFile");
    expect(panelTs).toContain("deleteBotFile");
    // 最新需求：迁移只展示手动脚本命令，页面不得保留复制执行入口。
    expect(botToolsTs).toContain("migrate-bot-runtimes.mjs");
    expect(botToolsTs).toContain("--execute");
    expect(botToolsTs).not.toContain("执行迁移");
    expect(botToolsTs).not.toContain("executeBotDirMigration");
    expect(botToolsTs).not.toContain("scanBotDirMigration");
    expect(botToolsTs).not.toContain("preflightBotDirs");
    expect(panelTs).not.toContain("executeBotDirMigration");
    expect(botToolsTs).toContain("63716");
    expect(botToolsTs).toContain("63717");
    expect(botToolsTs).toContain("2536");
    expect(botToolsTs).toContain("6379");
    expect(botToolsTs).toContain("硬链接");
    expect(botToolsTs).toContain("SHA256");
    // 内置模式说明只存稳定键，不把长提示词正文带进绑定。
    expect(botToolsTs).toContain("mode:chat");
    expect(botToolsTs).toContain("mode:group-assistant");
    expect(botToolsTs).toContain("mode:personal-assistant");
    expect(botToolsTs).toContain("不会存长正文");
    // 本轮无原生目录选择器；来源目录用文本输入 + workspace 候选。
    expect(botToolsTs).not.toContain("showDirectoryPicker");
    expect(botToolsTs).not.toContain("webkitdirectory");
    expect(css).toContain(".session-create-trigger");
    expect(css).toContain(".bot-file-picker");
    expect(css).toContain(".bot-file-library-card");
    expect(css).toContain(".bot-migration-card");
  });

  it("task-20：创建成功同步当前行、弹层 dialog/Tab、375 文件行与四态回显", () => {
    // bindSaved=true 必须把真实 sessionId 写回本地草稿，避免后续整表保存旧值覆盖。
    expect(panelTs).toContain("props.onPatch({ session: result.sessionId })");
    expect(panelTs).toContain("已创建并绑定");
    // 新建弹层是表单，不能继续用 listbox 语义或按 Tab 即关闭。
    expect(botToolsTs).toContain('role="dialog"');
    expect(botToolsTs).toContain("closeOnTab={false}");
    expect(botToolsTs).toContain('aria-haspopup="dialog"');
    expect(botToolsTs).toContain("aria-expanded={open}");
    expect(popoverTs).toContain('role?: "listbox" | "dialog"');
    expect(popoverTs).toContain("closeOnTab = true");
    // 375px 文件行不得被长文件名撑出横向溢出。
    expect(css).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(css).toMatch(/\.bot-file-row\s*\{[^}]*min-width:\s*0;/s);
    // mode:* 内置键回显为“内置模式”，库文件空选择不保存 undefined。
    expect(botToolsTs).toContain('state === "builtin"');
    expect(botToolsTs).toContain("库文件态必须已选具体文件");
    expect(botToolsTs).toContain("未选择前不会保存");
    expect(botToolsTs).toContain("空自定义路径不提交");
    // 不静默丢弃未保存草稿：删除确认、重命名聚焦、invalid 命中嵌套输入。
    expect(panelTs).toContain("window.confirm");
    expect(botToolsTs).toContain("autoFocus");
    expect(css).toContain(".session-field.invalid .input");
  });
});
