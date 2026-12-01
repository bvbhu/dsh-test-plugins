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

  it("会话绑定只留「目标 / 会话 / 模式」三列（用户 2026-12-01 定案）", () => {
    // 摘要条、人设/模式说明选择器、唤醒词/定时折叠区全部移除；删除按钮落行尾。
    expect(panelTs).toContain("binding-row-3col");
    expect(panelTs).toContain('className="binding-field binding-mode-field"');
    expect(panelTs).not.toContain('className="binding-head"');
    expect(panelTs).not.toContain("kind-badge");
    expect(panelTs).not.toContain("mode-badge");
    expect(panelTs).not.toContain("binding-extra");
    expect(panelTs).not.toContain("更多（唤醒词 / 定时）");
    expect(panelTs).not.toContain("BotFileStatePicker");
    expect(css).toContain(".binding-field-grid {");
    expect(css).toContain(".binding-row-3col .binding-field-grid {");
    expect(css).toContain(".binding-row-actions {");
    expect(css).not.toMatch(/\.binding-main\s*\{/);
    expect(css).not.toContain(".binding-extra {");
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
    expect(panelTs).toContain('label: "聊天"');
    expect(panelTs).toContain('label: "助理"');
    expect(panelTs).toContain('label: "超级助理"');
    expect(panelTs).not.toContain('label: "Chat"');
    expect(panelTs).not.toContain('label: "Assistant"');
    expect(panelTs).not.toContain('label: "Super Assistant"');
    expect(panelTs).not.toContain('? "Chat"');
    expect(panelTs).not.toContain('? "Assistant"');
    expect(panelTs).not.toContain('? "Super Assistant"');
    // 目标选择继续写 private/group route；通知目标编辑器已下线（2026-12-01 标注 8/3），
    // 这里改为断言旧布局类与组件都不再回归。
    expect(panelTs).toContain("setKind(item.kind)");
    expect(panelTs).toContain('route: `${nextKind}:${id}`');
    expect(css).not.toContain(".notify-target-row");
    expect(css).not.toContain(".notify-target-toolbar");
    expect(panelTs).not.toContain("NotifyTargetsEditor");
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
    // 文件库接入（迁移卡已随 SnowLuma 彻底移除，用户 m11110）。
    expect(panelTs).toContain("BotFileLibraryCard");
    expect(panelTs).toContain("listBotFiles");
    expect(botToolsTs).toContain("importBotFile");
    expect(panelTs).toContain("renameBotFile");
    expect(panelTs).toContain("deleteBotFile");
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
