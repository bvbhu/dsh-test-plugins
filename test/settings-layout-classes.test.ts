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
  it("提示音卡的 kv-grid 带专用类（人设卡已移除，2026-12-01 第三批）", () => {
    expect(panelTs).toContain(`className="kv-grid chime-grid"`);
    // 旧「人设」卡（persona-grid）已下线，设置页不再渲染该段。
    expect(panelTs).not.toContain(`className="kv-grid persona-grid"`);
    expect(panelTs).not.toContain(`id="bot-persona"`);
    // 人设能力仍由机器人账号卡（两个聊天人设下拉）+ 模式说明卡注入开关承担。
    // dsh 子卡标签去掉了 default 括注（2026-12-01 标注 1：括注与下拉重叠），
    // Yunzai 卡保持「聊天人设（default: cyrene）」不变。
    expect(panelTs).toContain('botSelectRow("bot.channel", "bot.channel.qqbot.persona", "聊天人设"');
    expect(panelTs).not.toContain("聊天人设（default: 大肥鱼 deepseek-qq.md）");
    expect(panelTs).toContain("聊天人设（default: cyrene）");
    expect(panelTs).toContain("bot.mode.assistant.personaInject");
  });

  it("CSS 分数列布局：标签折行、控件列 min-width:0", () => {
    expect(css).toContain(".settings-page .kv-grid.chime-grid {");
    // 旧人设卡的 persona-grid 规则已随该卡移除。
    expect(css).not.toContain(".persona-grid");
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
    // 路径输入框已随旧「人设」卡移除（用户 2026-12-01 第三批定案）。
    expect(panelTs).not.toContain(`botSpecsOf("bot.persona")`);
  });

  it("会话绑定只读展示 + 行尾「解除绑定」（用户 2026-12-01 批 2/追加 m06908）", () => {
    // 保留表格与读取/错误展示；编辑入口全部下线，改由聊天指令维护。
    expect(panelTs).toContain("binding-row-readonly");
    expect(panelTs).toContain("binding-readonly-grid");
    expect(panelTs).toContain("rendererApi.getBotBindings()");
    expect(panelTs).toContain("bindings.errors.length > 0");
    // 顶部指令说明必须存在，明确「此处只读、可解除」。
    expect(panelTs).toContain("绑定关系由聊天指令维护");
    expect(panelTs).toContain("#绑定 &lt;完整 session id&gt;");
    expect(panelTs).toContain("#状态");
    // 追加需求：恢复的唯一写路径是「解除绑定」——按 route 移除该行并整表写回。
    expect(panelTs).toContain("解除绑定");
    expect(panelTs).toContain("binding-unbind");
    expect(panelTs).toContain("function unbindBinding");
    expect(panelTs).toContain("rendererApi.saveBotBindings");
    expect(panelTs).toContain("window.confirm");
    expect(panelTs).toContain("bindingsMsg");
    // 其它编辑入口一个都不能回来。
    for (const gone of [
      "添加绑定",
      "保存绑定表",
      "重试绑定",
      "saveBindings",
      "addBinding",
      "removeBinding",
      "patchBinding",
      "bindCurrentBinding",
      "pendingBind",
      "rendererApi.bindBotSession",
    ]) {
      expect(panelTs, gone).not.toContain(gone);
    }
    // 旧三列编辑布局与行尾删除按钮的样式随之移除；解除按钮用新类。
    expect(css).not.toContain(".binding-row-3col");
    expect(css).not.toContain(".binding-row-actions");
    expect(css).toContain(".binding-readonly-grid {");
    expect(css).toContain(".binding-readonly-value {");
    expect(css).toContain(".binding-unbind");
    // 4 条 UI 测试草稿逻辑按要求保留（只进本地草稿，页面已无保存入口）。
    expect(panelTs).toContain("private:10001");
    expect(panelTs).toContain("group:20004");
  });

  it("会话绑定只读行仍如实展示目标 / 会话 / 模式（静默态照旧可见）", () => {
    expect(panelTs).toContain('className="binding-readonly-label">目标');
    expect(panelTs).toContain('className="binding-readonly-label">会话');
    expect(panelTs).toContain('className="binding-readonly-label">模式');
    expect(panelTs).toContain("（静默，不路由）");
    // 模式仍只用中文展示，不出现英文短标签。
    expect(panelTs).toContain('row.mode === "chat" ? "聊天"');
    expect(panelTs).toContain('"group-assistant" ? "助理" : "超级助理"');
    expect(panelTs).not.toContain("Chat");
    expect(panelTs).not.toContain("Super Assistant");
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

  it("目标/会话选择器随绑定只读化下线，旧交互不再回归（2026-11-30 → 2026-12-01 批 2）", () => {
    // 组合目标选择器与会话选择器只服务绑定编辑行；页面只读后一并移除。
    for (const gone of [
      "function TargetPicker",
      "function SessionPicker",
      "TargetPicker",
      "SessionPicker",
      "rendererApi.listBotTargets()",
      "rendererApi.searchBotSessions",
      "targetChoices",
      "sessionWorkspaceLabel",
      "不选择（静默）",
      "session-workspace-filter",
      "不路由任何消息 · 保存时写入空会话",
    ]) {
      expect(panelTs, gone).not.toContain(gone);
    }
    // 旧样式类不得残留（避免 CSS 里留下无主规则）。
    expect(css).not.toContain(".session-unbound");
    expect(css).not.toContain(".binding-session-status");
    expect(panelTs).not.toContain("不绑定（静默）");
  });

  it("绑定与通知目标移除独立 Type，模式仅显示中文（用户 2026-11-30 定案）", () => {
    expect(panelTs).not.toContain("类型 / Type");
    // 通知目标编辑器已下线（2026-12-01 标注 8/3），其布局类不得回归。
    expect(css).not.toContain(".notify-target-row");
    expect(css).not.toContain(".notify-target-toolbar");
    expect(panelTs).not.toContain("NotifyTargetsEditor");
    // 绑定只读行里的模式文案只用中文。
    expect(panelTs).toContain('"聊天"');
    expect(panelTs).toContain('"助理"');
    expect(panelTs).toContain('"超级助理"');
    expect(panelTs).not.toContain('label: "Chat"');
    expect(panelTs).not.toContain('label: "Assistant"');
    expect(panelTs).not.toContain('label: "Super Assistant"');
  });

  it("弹层用 document capture 关闭外点，并把完整锚点热区视为内部", () => {
    // 浏览按钮曾不在 anchorRef 内：pointerdown 先关、click 再开，造成外点/自身热区关闭失效。
    expect(popoverTs).toContain('document.addEventListener("pointerdown", onPointerDown, true)');
    expect(popoverTs).toContain('document.removeEventListener("pointerdown", onPointerDown, true)');
    expect(popoverTs).toContain("anchorContainerRef");
    expect(popoverTs).toContain("anchorContainerRef?.current?.contains(target) === true");
    expect(popoverTs).toContain("onPointerDown");
    expect(popoverTs).toContain("onClose()");
    // 设置页只剩 SettingsSelect / SuggestionInput 两类弹层控件（TargetPicker、SessionPicker
    // 已随绑定只读化移除），它们都把整个 input/button 容器交给弹层，点自身浏览按钮只走 toggle。
    expect(selectTs.match(/anchorContainerRef=\{anchorContainerRef\}/g)).toHaveLength(2);
    expect(selectTs).toContain("ref={anchorContainerRef}");
    // 外点关闭不依赖宿主是否阻止冒泡；键盘关闭仍保留 Escape/Tab。
    expect(popoverTs).toContain('if (event.key === "Escape")');
    expect(popoverTs).toContain('event.key === "Tab"');
  });

  it("下拉/候选弹层保持 DOM 焦点，用 activedescendant 导航（2026-11-30 复核修复）", () => {
    // 不可聚焦 option 不能靠 .focus() 换项；方向键只更新 activeIndex，Enter 再提交。
    // 该契约现在由 SettingsSelect / SuggestionInput 承担（绑定行选择器已下线）。
    for (const fnName of ["function SettingsSelect", "function SuggestionInput"]) {
      const start = selectTs.indexOf(fnName);
      expect(start, fnName).toBeGreaterThan(-1);
      const nextFn = selectTs.indexOf("\nexport function ", start + fnName.length);
      const slice = selectTs.slice(start, nextFn > -1 ? nextFn : undefined);
      expect(slice, fnName).toContain('role="combobox"');
      expect(slice, fnName).toContain("aria-activedescendant");
      expect(slice, fnName).toContain("tabIndex={-1}");
      expect(slice, fnName).not.toMatch(/getElementById\([^\n]+\)\?\.focus\(\)/);
    }
    expect(selectTs).toContain("searchRef.current?.focus()");
    // 绑定页里已没有目标/会话搜索框，旧实现整体消失。
    expect(panelTs).not.toContain("aria-activedescendant");
    expect(panelTs).not.toContain("searchRef.current?.focus()");
  });

  it("模式与通知目标统一新语义，旧主人/owner 文案不再出现（m08493）", () => {
    // 模式徽标继续用中文（形状从可编辑行变成只读展示）。
    expect(panelTs).toContain('row.mode === "chat" ? "聊天"');
    expect(panelTs).toContain('row.mode === "group-assistant" ? "助理"');
    // personal-assistant 的中文标签保持「超级助理」（modeLabel 常量）。
    expect(panelTs).toContain('"超级助理"');
    // 全局通知卡与「主人 QQ」行已移除（2026-12-01 标注 8/1）：键仍在后端真源，
    // 页面不再渲染；bot.owner.qq / ownerQQ 键也仍不得回归。
    expect(panelTs).not.toContain('id="bot-notify"');
    expect(panelTs).not.toContain("Notification Targets");
    expect(panelTs).not.toContain('botSpec("bot.mhy.master")');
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

  it("第二批：双机器人账号、按账号人设、助理/超级助理只留注入开关（2026-12-01）", () => {
    // 机器人账号卡：dsh / yunzai 各一组 appId+secret；secret 恒为 password（无「显示」按钮）。
    expect(panelTs).toContain('id="bot-accounts"');
    expect(panelTs).toContain("<h3>dsh 机器人</h3>");
    expect(panelTs).toContain("<h3>yunzai 机器人</h3>");
    expect(panelTs).not.toContain("dsh 机器人（助理）");
    expect(panelTs).not.toContain("yunzai 机器人（聊天）");
    expect(panelTs).toContain('type="password"');
    expect(panelTs).not.toContain('type={show ? "text" : "password"}');
    expect(panelTs).not.toContain("secret-input-row");
    expect(panelTs).not.toContain('"隐藏"');
    expect(panelTs).toContain("已配置");
    expect(panelTs).toContain("未配置");
    // 人设按账号：dsh 子卡只留「聊天人设」；Yunzai 卡保留（default: cyrene）。
    expect(panelTs).toContain("聊天人设（default: cyrene）");
    expect(panelTs).not.toContain("聊天人设（default: 大肥鱼 deepseek-qq.md）");
    // 助理/超级助理只留「注入人设」开关，不再有选人设下拉。
    expect(panelTs).toContain("bot.mode.assistant.personaInject");
    expect(panelTs).toContain("bot.mode.super.personaInject");
    expect(panelTs).not.toContain('botSelectRow("bot.mode", "bot.mode.assistant.persona"');
    expect(panelTs).not.toContain('botSelectRow("bot.mode", "bot.mode.super.persona"');
    // 键契约在 constants 登记（后端/UI 共用）。
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const key of [
      "bot.channel.qqbot.appId",
      "bot.channel.qqbot.secret",
      "bot.channel.qqbot.persona",
      "bot.mhy.qqbot.appId",
      "bot.mhy.qqbot.secret",
      "bot.mode.assistant.personaInject",
      "bot.mode.super.personaInject",
    ]) {
      expect(constants).toContain(`key: "${key}"`);
    }
    // 保存按钮文案保持「保存本页设置」。
    expect(panelTs).toContain("保存本页设置");
    // 标签去重（2026-12-01 EditHere 标注 2/3/5）：机器人账号卡 H3 已写明 dsh / yunzai，
    // 行标签不再带通道前缀；令牌标签缩为「令牌」，回环语义留在页面 hint 里。
    expect(constants.match(/label: "AppID"/g)).toHaveLength(2);
    expect(constants.match(/label: "ClientSecret"/g)).toHaveLength(2);
    expect(constants).not.toContain("机器人 · AppID");
    expect(constants).not.toContain("机器人 · ClientSecret");
    expect(constants).toContain('label: "令牌"');
    expect(constants).not.toContain('label: "本地聊天接口令牌');
    // 本地聊天接口令牌（用户 2026-12-01）：password 型、可空、标注 header 与回环默认。
    expect(panelTs).toContain("bot.api.token");
    expect(panelTs).toContain("x-as-one-bot-token");
    expect(panelTs).toContain("只允许 127.0.0.1");
    expect(constants).toContain('key: "bot.api.token"');
    // 群号 → group_openid 映射已改为通道行自动维护（用户 2026-12-01 第三批定案）：
    // 设置页不再渲染人工填写入口，constants 也不再投影该键。
    expect(panelTs).not.toContain("bot.channel.qqbot.groupMap");
    expect(panelTs).not.toContain("群号映射");
    expect(constants).not.toContain('key: "bot.channel.qqbot.groupMap"');
    // Markdown 回复开关（用户 2026-12-01）：bool 缺省开；两条灰字说明已按标注 4 删除，
    // 因此页面不再出现「会自动降级为纯文本」这类提示文案。
    expect(panelTs).toContain("bot.channel.qqbot.markdown");
    expect(panelTs).not.toContain("会自动降级为纯文本");
    expect(constants).toContain('key: "bot.channel.qqbot.markdown"');
  });

  it("Bot 文件库两栏化，绑定侧死代码整体移除（task-15 → 2026-12-01 批 2 + m06939）", () => {
    // 文件库仍走同一数据层（persona / audio 两栏展示；prompt 保留契约不展示）。
    expect(panelTs).toContain("BotFileLibraryCard");
    expect(panelTs).toContain("listBotFiles");
    // 上传导线仍由页面接到 rendererApi.importBotFile（组件只收 onUpload 回调）。
    expect(panelTs).toContain("importBotFile");
    expect(panelTs).toContain("renameBotFile");
    expect(panelTs).toContain("deleteBotFile");
    // 绑定行的人设/模式说明四态选择器与一键新建会话：组件本体已删（无人引用）。
    expect(panelTs).not.toContain("BotFileStatePicker");
    expect(panelTs).not.toContain("personaPath: row.personaPath");
    expect(panelTs).not.toContain("modePromptPath: row.modePromptPath");
    expect(panelTs).not.toContain("SessionCreateButton");
    expect(panelTs).not.toContain("createAndBindBotSession");
    expect(panelTs).not.toContain("listBotWorkspaces");
    expect(botToolsTs).not.toContain("SessionCreateButton");
    expect(botToolsTs).not.toContain("BotFileStatePicker");
    expect(botToolsTs).not.toContain("createAndBindBotSession");
    expect(botToolsTs).not.toContain("listBotWorkspaces");
    expect(botToolsTs).not.toContain('role="dialog"');
    expect(botToolsTs).not.toContain("closeOnTab={false}");
    // 本轮无原生目录选择器；来源目录用文本输入 + workspace 候选。
    expect(botToolsTs).not.toContain("showDirectoryPicker");
    expect(botToolsTs).not.toContain("webkitdirectory");
    // 只服务已删组件的样式类一并移除；文件库卡样式保留。
    expect(css).not.toContain(".session-create-trigger");
    expect(css).not.toContain(".bot-file-picker");
    expect(css).toContain(".bot-file-library-card");
  });

  it("文件库拆两组并左右排（用户 2026-12-01 批 2，页 5）", () => {
    // 标题改为「人设卡 / 提示音」，两栏同时显示。
    expect(botToolsTs).toContain("<h2>人设卡 / 提示音</h2>");
    expect(botToolsTs).not.toContain("人设 / 提示音文件库");
    expect(botToolsTs).toContain('title: "人设卡"');
    expect(botToolsTs).toContain('title: "提示音"');
    expect(botToolsTs).toContain("function BotFileGroupColumn");
    // 类别切换下拉、右上角「N 个文件」pill、「同名不覆盖」灰字全部移除。
    expect(botToolsTs).not.toContain("文件类型");
    expect(botToolsTs).not.toContain("个文件");
    expect(botToolsTs).not.toContain("同名不覆盖");
    expect(botToolsTs).not.toContain("setTab(");
    // 目录说明保留，两栏各带上传按钮。
    expect(botToolsTs).toContain("库目录：");
    expect(botToolsTs).toContain('uploadLabel: "上传人设"');
    expect(botToolsTs).toContain('uploadLabel: "上传音频"');
    // 响应式两栏：minmax(320px, 1fr)，窄屏自动一列。
    expect(css).toMatch(/\.bot-file-groups \{[^}]*grid-template-columns:\s*repeat\(auto-fit, minmax\(320px, 1fr\)\)/s);
    expect(css).toContain(".bot-file-group {");
    expect(css).toContain(".bot-file-group-head {");
  });

  it("文件库不再有类型下拉与计数 pill，两栏各自计数（2026-12-01 批 2 回归）", () => {
    expect(botToolsTs).toContain("bot-file-group-count");
    expect(botToolsTs).toMatch(/bot-file-group-count">\{props\.files\.length\} 个/);
    // 上传按钮跟随各自栏（在 BotFileGroupColumn 内），不再全局一个。
    const columnStart = botToolsTs.indexOf("function BotFileGroupColumn");
    const column = botToolsTs.slice(columnStart);
    expect(column).toContain("props.group.uploadLabel");
    expect(column).toContain("props.group.accept");
  });

  it("task-20：弹层契约保留在 PopoverField，绑定侧死代码不再回归", () => {
    // 绑定行本身已只读；一键建会话弹层与四态选择器组件已整体删除（m06939），
    // 设置页与 BotBindingTools 都不再出现这些入口/文案。
    expect(panelTs).not.toContain("props.onPatch({ session: result.sessionId })");
    expect(panelTs).not.toContain("已创建并绑定");
    expect(botToolsTs).not.toContain('role="dialog"');
    expect(botToolsTs).not.toContain("closeOnTab={false}");
    expect(botToolsTs).not.toContain('aria-haspopup="dialog"');
    expect(botToolsTs).not.toContain("state === \"builtin\"");
    expect(botToolsTs).not.toContain("库文件态必须已选具体文件");
    expect(botToolsTs).not.toContain("未选择前不会保存");
    expect(botToolsTs).not.toContain("空自定义路径不提交");
    // 弹层控件契约仍在 PopoverField（SettingsSelect/SuggestionInput 复用）。
    expect(popoverTs).toContain('role?: "listbox" | "dialog"');
    expect(popoverTs).toContain("closeOnTab = true");
    // 375px 文件行不得被长文件名撑出横向溢出。
    expect(css).toContain("grid-template-columns: minmax(0, 1fr);");
    expect(css).toMatch(/\.bot-file-row\s*\{[^}]*min-width:\s*0;/s);
    // 解除绑定走 window.confirm；文件库重命名仍聚焦输入框。
    expect(panelTs).toContain("window.confirm");
    expect(botToolsTs).toContain("autoFocus");
    expect(css).toContain(".session-field.invalid .input");
  });

  it("模式说明三项默认文本（2026-12-01 第 2 张标注 4，原文照抄）", () => {
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const text of [
      "聊天模式：只聊天，不动工具、不读写文件、不跑命令。一次回复就是一条 QQ 消息，会话结束前必须把要说的话回完；需要查资料请让用户切到助理模式。",
      "助理模式：工具全开（读写文件、搜索、命令、网页、子代理），可以先干活再回。会话结束前必须回一条消息说明结果，否则用户会以为卡死。",
      "超级助理模式：工具全开，可自主改文件、跑长任务。长任务先回一句「已开工」，结束前必须回最终结果。",
    ]) {
      expect(constants).toContain(`def: "${text}"`);
    }
  });

  it("图片压缩（image 段）在设置页有渲染入口且能进 client 产物", () => {
    // panel/constants.ts 早已登记三键，但页面此前完全没有 image 段入口（死开关）。
    expect(panelTs).toContain("image: {");
    expect(panelTs).toContain('title: "图片压缩"');
    expect(panelTs).toMatch(/section:\s*"gateway" \| "external_refresh" \| "retry" \| "ui" \| "image"/);
    expect(panelTs).toContain('sectionCard("image")');
    // 三键的段名推导：sectionOf 按键名前缀 → 三键都落进 image 段。
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const key of ["image.compress.codearts", "image.compress.maxDim", "image.compress.maxTotalBytes"]) {
      expect(constants).toContain(`key: "${key}"`);
    }
    // 字节单位不改存储，只在卡内补 MiB 换算提示。
    expect(panelTs).toContain("≈ 6 MiB");
    // 运行时引擎状态（用户 2026-12-01 定案）：后端探测 jimp，页面分两态显示。
    expect(panelTs).toContain("image_engine");
    expect(panelTs).toContain("压缩引擎：可用（jimp）");
    expect(panelTs).toContain("压缩引擎不可用（当前宿主未提供 jimp），出站图片将原样发送");
    expect(panelTs).toContain("image-engine-status");
    expect(css).toContain(".image-engine-status.is-warn");
    // client 产物可见性：DSH 面板外壳 import { App } from "@as-one/panel-ui"，
    // panel-ui/index.ts 再导出 SettingsPage → SettingsPanel，链条缺一环页面就看不到。
    const panelHostTs = readFileSync(join(here, "..", "src", "client", "panel.tsx"), "utf8");
    const panelIndexTs = readFileSync(join(here, "..", "panel-ui", "index.ts"), "utf8");
    expect(panelHostTs).toContain("from \"@as-one/panel-ui\"");
    expect(panelIndexTs).toContain("./pages/SettingsPage");
    expect(panelIndexTs).toContain("./pages/SettingsPanel");
  });
});
