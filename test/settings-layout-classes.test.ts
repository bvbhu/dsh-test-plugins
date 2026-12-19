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
import { existsSync, readFileSync } from "node:fs";
import { join, dirname } from "node:path";
import { fileURLToPath } from "node:url";
import { describe, expect, it } from "vitest";

const here = dirname(fileURLToPath(import.meta.url));
const panelTs = readFileSync(join(here, "..", "panel-ui", "pages", "SettingsPanel.tsx"), "utf8");
const apiTs = readFileSync(join(here, "..", "panel-ui", "api.ts"), "utf8");
const css = readFileSync(join(here, "..", "panel-ui", "styles.css"), "utf8");
const overviewPageTs = readFileSync(join(here, "..", "panel-ui", "pages", "OverviewPage.tsx"), "utf8");
const popoverTs = readFileSync(join(here, "..", "panel-ui", "components", "PopoverField.tsx"), "utf8");
const selectTs = readFileSync(join(here, "..", "panel-ui", "components", "SettingsSelect.tsx"), "utf8");
const botToolsTs = readFileSync(join(here, "..", "panel-ui", "components", "BotBindingTools.tsx"), "utf8");
const constantsTs = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
const channelPageTs = readFileSync(join(here, "..", "panel-ui", "pages", "models", "ChannelPage.tsx"), "utf8");
const panelTypesTs = readFileSync(join(here, "..", "panel", "types.ts"), "utf8");
const panelOverviewTs = readFileSync(join(here, "..", "panel", "overview.ts"), "utf8");
const panelPanelTs = readFileSync(join(here, "..", "panel", "panel.ts"), "utf8");
const panelHostTs = readFileSync(join(here, "..", "src", "panel-host.ts"), "utf8");

describe("设置页长标签卡片布局类", () => {
  it("提示音卡的 kv-grid 带专用类（人设卡已移除，2026-12-01 第三批）", () => {
    expect(panelTs).toContain(`className="kv-grid chime-grid"`);
    // 旧「人设」卡（persona-grid）已下线，设置页不再渲染该段。
    expect(panelTs).not.toContain(`className="kv-grid persona-grid"`);
    expect(panelTs).not.toContain(`id="bot-persona"`);
    // 人设能力由机器人账号卡的聊天人设下拉承担；用户 m25000 定案删档位后，
    // 「模式说明」卡与其中的助理/超级助理注入开关一并下线。
    // dsh 子卡标签去掉了 default 括注（2026-12-01 标注 1：括注与下拉重叠）；
    // Yunzai 卡的人设下拉已按批 3（round-004 页 2 标注 3）移除，bot.mhy.persona 键保留在后端。
    expect(panelTs).toContain('botSelectRow("bot.channel", "bot.channel.qqbot.persona", "聊天人设"');
    expect(panelTs).not.toContain("聊天人设（default: 大肥鱼 deepseek-qq.md）");
    expect(panelTs).not.toContain("聊天人设（default: cyrene）");
    expect(panelTs).not.toContain("bot.mode");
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
    // 2026-12-07 用户定案：顶部指令说明段已整段删除（只读表格与行尾「解除绑定」保留）。
    // 精确断言 UI 段落已删（代码注释 :726 仍说明只读来源，保留不算 UI 文案）。
    expect(panelTs).not.toContain('className="setting-card-intro">\n                      绑定关系由聊天指令维护');
    expect(panelTs).not.toContain("/绑定 &lt;完整 session id&gt;");
    // 追加需求：恢复的唯一写路径是「解除绑定」——按 route 移除该行并整表写回。
    expect(panelTs).toContain("解除绑定");
    expect(panelTs).toContain("binding-unbind");
    expect(panelTs).toContain("function unbindBinding");
    expect(panelTs).toContain("rendererApi.saveBotBindings");
    expect(panelTs).toContain("window.confirm");
    expect(panelTs).toContain("bindingsMsg");
    // 其它编辑入口一个都不能回来。
    // 注：rendererApi.bindBotSession 由「面板新增绑定」（lead m10128）重新合法
    // 使用——选已有会话并绑定，不属于旧编辑器交互；新用例正向断言它。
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
    ]) {
      expect(panelTs, gone).not.toContain(gone);
    }
    // 旧三列编辑布局与行尾删除按钮的样式随之移除；解除按钮用新类。
    expect(css).not.toContain(".binding-row-3col");
    expect(css).not.toContain(".binding-row-actions");
    expect(css).toContain(".binding-readonly-grid {");
    expect(css).toContain(".binding-readonly-value {");
    expect(css).toContain(".binding-unbind");
    // 2026-12-05 用户定案：示例数据已移除，空表如实显示为空。
    // 原断言锁的是 4 条假绑定（private:10001 / group:20004 等），随示例一起删除。
    // 现在守的是「不再伪造示例」：不得出现示例草稿的构造与提示文案。
    // （历史注释里可能仍提到这些 id，所以只断言真正的代码形态，不断言注释。）
    expect(panelTs).not.toContain("const samples: BindingDraftRow[]");
    expect(panelTs).not.toContain("仅界面示例");
    expect(panelTs).not.toContain("以下为 4 条测试绑定");
  });

  it("会话绑定只读行仍如实展示目标 / 会话 / 人设前缀（静默态照旧可见）", () => {
    expect(panelTs).toContain('className="binding-readonly-label">目标');
    expect(panelTs).toContain('className="binding-readonly-label">会话');
    // 用户 m25000 定案删档位：第三格从「模式（三档）」改为只读格。
    // task-102 I 项：原先标成「模式说明」与实际内容（人设前缀）对不上，改为「人设前缀」。
    expect(panelTs).toContain('className="binding-readonly-label">人设前缀');
    expect(panelTs).not.toContain('className="binding-readonly-label">模式说明');
    expect(panelTs).toContain("（静默，不路由）");
    expect(panelTs).not.toContain('"超级助理"');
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
    // 注意：rendererApi.searchBotSessions 在任务 B（lead m09058）里被重新合法
    // 使用——只读模式下用它按 session id 补全会话标题，不属于旧选择器交互。
    // 注：rendererApi.listBotTargets() 由「面板新增绑定」（lead m10128）重新合法
    // 使用——目标选择器数据源，不属于旧编辑器交互；新用例正向断言它。
    for (const gone of [
      "function TargetPicker",
      "function SessionPicker",
      "TargetPicker",
      "SessionPicker",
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

  it("绑定与通知目标移除独立 Type，档位文案不再出现（用户 2026-11-30 定案 / m25000 删档位）", () => {
    expect(panelTs).not.toContain("类型 / Type");
    // 通知目标编辑器已下线（2026-12-01 标注 8/3），其布局类不得回归。
    expect(css).not.toContain(".notify-target-row");
    expect(css).not.toContain(".notify-target-toolbar");
    expect(panelTs).not.toContain("NotifyTargetsEditor");
    // 档位中文标签（聊天/助理/超级助理）随档位一起下线。
    expect(panelTs).not.toContain('"超级助理"');
    expect(panelTs).not.toContain('"助理"');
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

  it("模式与通知目标统一新语义，旧主人/owner 文案不再出现（m08493 / m25000 删档位）", () => {
    // 档位徽标（聊天/助理/超级助理）随档位整体下线，绑定行只留「模式说明」只读格。
    expect(panelTs).not.toContain("row.mode ===");
    expect(panelTs).not.toContain('"超级助理"');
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
    // 2026-12-07 定案：任务导语常量与渲染点已整段删除，卡片头只保留 h2。
    expect(panelTs).not.toMatch(/const SETTINGS_CARD_INTRO\b/);
    // 字节数统一走 fmtBytes（1024 进制自动单位），裸「N 字节」不再出现。
    expect(panelTs).toContain("fmtBytes(reqLog.size_bytes)");
    const botToolsTs = readFileSync(join(here, "..", "panel-ui", "components", "BotBindingTools.tsx"), "utf8");
    expect(botToolsTs).toContain('import { fmtBytes } from "../format.js"');
    expect(botToolsTs).not.toContain("function formatBytes(");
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
    // 2026-12-06 用户截图反馈（去重复标题）：Yunzai 页卡内不再写一遍「yunzai 机器人」
    // （本页本身就是 Yunzai 页，H3 与页面标题重复）；该页标题只有 <h2>机器人账号</h2>。
    expect(panelTs).not.toContain("<h3>yunzai 机器人</h3>");
    // 2026-12-07 用户截图定案（任务卡E）：Bot 页卡内重复标题 H3「dsh 机器人」同样删除
    // （卡头 h2「机器人账号」已写明），胶囊上移到 .card-head 内。
    expect(panelTs).not.toContain("<h3>dsh 机器人</h3>");
    const botBranch = panelTs.slice(panelTs.indexOf('{activeTab === "bot" ?'));
    const botAccountsCard = botBranch.slice(
      botBranch.indexOf('id="bot-accounts"'),
      botBranch.indexOf("</section>", botBranch.indexOf('id="bot-accounts"')),
    );
    expect(botAccountsCard).toContain("<h2>机器人账号</h2>");
    expect(botAccountsCard.match(/<h2>机器人账号<\/h2>/g)).toHaveLength(1);
    expect(botAccountsCard).toContain("card-head");
    expect(botAccountsCard).toContain("pill");
    expect(botAccountsCard).not.toContain("robot-account-head");
    // 2026-12-06 EditHere：两处机器人账号凭据都提到外层，去掉灰色内层卡。
    // 注释可以记录「为什么」，JSX 不得再渲染这层。
    expect(panelTs).not.toContain('className="robot-account-card"');
    expect(panelTs).not.toContain("dsh 机器人（助理）");
    expect(panelTs).not.toContain("yunzai 机器人（聊天）");
    expect(panelTs).toContain('type="password"');
    expect(panelTs).not.toContain('type={show ? "text" : "password"}');
    expect(panelTs).not.toContain("secret-input-row");
    expect(panelTs).not.toContain('"隐藏"');
    expect(panelTs).toContain("已配置");
    expect(panelTs).toContain("未配置");
    // 人设按账号：dsh 子卡只留「聊天人设」；Yunzai 卡人设下拉已按批 3 移除（键保留）。
    expect(panelTs).not.toContain("聊天人设（default: cyrene）");
    expect(panelTs).not.toContain("聊天人设（default: 大肥鱼 deepseek-qq.md）");
    // 助理/超级助理的注入开关随档位下线（用户 m25000 定案），页面不再出现这些键。
    expect(panelTs).not.toContain("personaInject");
    expect(panelTs).not.toContain('botSelectRow("bot.mode"');
    // 键契约在 constants 登记（后端/UI 共用）。
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const key of [
      "bot.channel.qqbot.appId",
      "bot.channel.qqbot.secret",
      "bot.channel.qqbot.persona",
      "bot.mhy.qqbot.appId",
      "bot.mhy.qqbot.secret",
    ]) {
      expect(constants).toContain(`key: "${key}"`);
    }
    // 档位键已从 constants 移除。
    expect(constants).not.toContain('key: "bot.mode');
    // 保存按钮文案保持「保存本页设置」。
    expect(panelTs).toContain("保存本页设置");
    // 标签去重（2026-12-01 EditHere 标注 2/3/5）：机器人账号卡标题「机器人账号」已写明
    // 本卡是机器人凭据（卡内 H3「dsh 机器人」已按 2026-12-07 用户截图定案删除），
    // 行标签不再带通道前缀；令牌标签缩为「令牌」，回环语义留在页面 hint 里。
    expect(constants.match(/label: "AppID"/g)).toHaveLength(2);
    expect(constants.match(/label: "ClientSecret"/g)).toHaveLength(2);
    expect(constants).not.toContain("机器人 · AppID");
    expect(constants).not.toContain("机器人 · ClientSecret");
    expect(constants).toContain('label: "令牌"');
    expect(constants).not.toContain('label: "本地聊天接口令牌');
    // 2026-12-06 EditHere：移除「本地聊天接口」UI 入口；键与后端鉴权保留，
    // 删键会让已安装态丢值。注释可以说明原因，JSX 不得再投影这个键。
    expect(panelTs).not.toContain('botSecretField("bot.api", "bot.api.token"');
    expect(panelTs).not.toContain("x-as-one-bot-token");
    expect(panelTs).not.toContain("只允许 127.0.0.1");
    expect(panelTs).not.toContain("<h3>本地聊天接口</h3>");
    expect(constants).toContain('key: "bot.api.token"');
    // 群号 → group_openid 映射已改为通道行自动维护（用户 2026-12-01 第三批定案）：
    // 设置页不再渲染人工填写入口，constants 也不再投影该键。
    expect(panelTs).not.toContain("bot.channel.qqbot.groupMap");
    expect(panelTs).not.toContain("群号映射");
    expect(constants).not.toContain('key: "bot.channel.qqbot.groupMap"');
    // 2026-12-07 用户定案：dsh 卡「Markdown 回复」开关 UI 已移除（默认启用）；
    // 键与后端读取保留，缺省 true 即默认启用（见 src/bot-dsh-row.ts，2026-12-13 四行合一）。
    expect(panelTs).not.toContain("bot.channel.qqbot.markdown");
    expect(panelTs).not.toContain("会自动降级为纯文本");
    expect(constants).toContain('key: "bot.channel.qqbot.markdown"');
    const botDshRowTs = readFileSync(join(here, "..", "src", "bot-dsh-row.ts"), "utf8");
    expect(botDshRowTs).toContain('core.runtime.db.botSetting.get("bot.channel.qqbot.markdown")?.v, true');
  });

  it("2026-12-06 用户截图反馈：Yunzai 页分卡（去重复标题 + 补无标题卡）", () => {
    // 三张卡各有唯一标题：账号 / 运行 / 签到。
    expect(panelTs).toContain('id="bot-yunzai-account"');
    expect(panelTs).toContain('id="bot-yunzai"');
    expect(panelTs).toContain('id="bot-yunzai-signin"');
    expect(panelTs).toContain("<h2>Yunzai 运行</h2>");
    expect(panelTs).toContain("<h2>自动签到</h2>");
    // 重复标题已删：Yunzai 页不再有「yunzai 机器人」H3。
    expect(panelTs).not.toContain("<h3>yunzai 机器人</h3>");
    // 只看 Yunzai 页分支（JSX 分支起点，不含 Bot 页同名卡）：卡 1 标题只有一个
    // 「机器人账号」，内层 H3（robot-account-head）也已一并移除。
    const yunzaiBranch = panelTs.slice(panelTs.indexOf('{activeTab === "yunzai" ?'));
    expect(yunzaiBranch).toContain("<h2>机器人账号</h2>");
    expect(yunzaiBranch.match(/<h2>机器人账号<\/h2>/g)).toHaveLength(1);
    expect(yunzaiBranch).not.toContain("robot-account-head");
    // 卡 2（Yunzai 运行）：补了卡头标题，只放目录/端口/自启动/心跳间隔，不含签到字段。
    const runtimeStart = yunzaiBranch.indexOf('id="bot-yunzai"');
    const runtimeCard = yunzaiBranch.slice(runtimeStart, yunzaiBranch.indexOf("</section>", runtimeStart));
    expect(runtimeCard).toContain("card-head");
    expect(runtimeCard).toContain("<h2>Yunzai 运行</h2>");
    expect(runtimeCard).not.toContain("自动签到时间");
    // ck 列表整块不在运行卡里（注释里提到「ck列表」不算，故钉结构类名）。
    expect(runtimeCard).not.toContain("bot-signin-list");
    expect(runtimeCard).not.toContain("card-subhead");
    // 卡 3（自动签到）：签到时间 + ck 列表小节；「ck列表」文案必须精确（无空格）。
    const signinCard = yunzaiBranch.slice(yunzaiBranch.indexOf('id="bot-yunzai-signin"'));
    expect(signinCard).toContain("<h2>自动签到</h2>");
    expect(signinCard).toContain("自动签到时间");
    expect(signinCard).toContain("ck列表");
    // 签到时间仍写回同一对键（enabled 由前端推导），键名与后端不动。
    expect(panelTs).toContain('key: "bot.mhy.signin.time"');
    expect(panelTs).toContain('key: "bot.mhy.signin.enabled"');
    // 状态胶囊进了 .card-head（该规则是 baseline 对齐，需单独居中）。
    expect(css).toContain(".card-head .pill");
    expect(css).toContain("align-self: center;");
  });

  it("第三批：Yunzai 标签去前缀、签到两项合并为一项、模式说明改弹出面板（round-004）", () => {
    // 1) Yunzai 卡四个标签去掉「Yunzai ·」前缀（constants 投影，页面随之显示）。
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const gone of ["Yunzai · 目录", "Yunzai · 端口", "Yunzai · 自启动", "Yunzai · 心跳间隔（毫秒）"]) {
      expect(constants, gone).not.toContain(gone);
    }
    for (const label of ["目录", "端口", "自启动", "心跳间隔（毫秒）"]) {
      expect(constants).toContain(`label: "${label}"`);
    }
    // 2) 签到两项在页面上合并为「自动签到时间」一个文本项；enabled 由前端推导写回。
    expect(panelTs).toContain("自动签到时间");
    expect(panelTs).toContain('key: "bot.mhy.signin.time"');
    expect(panelTs).toContain('key: "bot.mhy.signin.enabled"');
    expect(panelTs).not.toContain("签到 · 启用");
    expect(panelTs).not.toContain("签到 · 时刻");
    // 显示值推导：启用取 signin.time、关闭空串（signinTimeDisplay）。
    expect(panelTs).toContain("function signinTimeDisplay");
    // HH:MM 校验：合法通过 / 非法拒绝提交 / 清空=关闭自动签到（只写 enabled=0，time 保留）。
    expect(panelTs).toContain("^([01]\\d|2[0-3]):[0-5]\\d$");
    expect(panelTs).toContain("自动签到时间必须是 HH:MM（24 小时制，00:00–23:59）");
    expect(panelTs).toContain('out["bot.mhy"]["bot.mhy.signin.enabled"] = "0"');
    expect(panelTs).toContain('out["bot.mhy"]["bot.mhy.signin.enabled"] = "1"');
    // 键与后端不动（constants 仍登记两个键）。
    expect(constants).toContain('key: "bot.mhy.signin.enabled"');
    expect(constants).toContain('key: "bot.mhy.signin.time"');
    // 3) Yunzai 卡不再有人设下拉；bot.mhy.persona 键保留在后端。
    expect(panelTs).not.toContain("聊天人设（default: cyrene）");
    expect(constants).toContain('key: "bot.mhy.persona"');
    // 4) 模式说明卡与其中的注入开关按用户 m25000 定案删除（档位不再存在），
    //    设置页不得再渲染该卡的任何组件/样式类。
    for (const gone of [
      'className="modes-list"',
      'className="rowBtn modes-edit"',
      "onClick={() => props.onEdit(anchorRef)}",
      "function ModeRow",
      "注入人设：开",
      'className="bot-popover modes-popover"',
    ]) {
      expect(panelTs, gone).not.toContain(gone);
    }
    expect(css).not.toContain(".modes-row {");
    expect(css).not.toContain(".modes-popover {");
    expect(css).not.toContain(".modes-actions {");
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
    // 注：createAndBindBotSession / listBotWorkspaces 由「面板新增绑定」
    // （lead m10128）在页面层重新合法使用（新建会话路径）。守备分两段：
    // createAndBindBotSession / listBotWorkspaces 由下面 botToolsTs 的负向断言
    // 守住；bindBotSession / listBotTargets 在 botToolsTs 上目前没有对应断言，
    // 靠代码评审保证 —— 不要在这条注释里把守备范围说得比实际大。
    // 新用例正向断言页面层调用（见文末「面板新增绑定」一例）。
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

  it("档位设置项已整体移除（用户 m25000 定案：只按绑定会话的预设）", () => {
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    // 三档说明文案与按模式人设/注入开关全部下线。
    for (const gone of [
      "纯聊天，除联网搜索（web_search）和回复消息（deliver_message）的工具都被禁用，调用 deliver_message 发送你的回复，然后结束会话。",
      "你是工作在 DeepSeek Harness 中的，通过QQ交流的助手，你可以使用绝大部分工具完成用户给你的任务，会话结束前，调用 deliver_message 向用户简要汇报成果。",
      "你是工作在 DeepSeek Harness 中的，通过QQ交流的秘书，你拥有所有工具的权限，但是你不需要使用他们，你的任务只是调用 send_to_session 将用户消息转发给合适的DeepSeek Harness 会话，如果你不能确定应该转交给哪个会话，可以询问用户，完成转发后就可以调用 deliver_message 汇报然后结束对话。",
      'key: "bot.mode.chat.desc"',
      'key: "bot.mode.assistant.desc"',
      'key: "bot.mode.super.desc"',
      'key: "bot.mode.assistant.persona"',
      'key: "bot.mode.super.persona"',
      'key: "bot.mode.assistant.personaInject"',
      'key: "bot.mode.super.personaInject"',
    ]) {
      expect(constants, gone).not.toContain(gone);
    }
    // 旧版三段说明同样不得回归。
    for (const gone of [
      "聊天模式：只聊天，不动工具",
      "助理模式：工具全开（读写文件",
      "超级助理模式：工具全开，可自主改文件",
    ]) {
      expect(constants).not.toContain(gone);
    }
  });

  it("yunzai 卡摘掉 Markdown 回复开关、dsh 卡保留；键留作预留（批 4 收尾）", () => {
    // 2026-12-06 EditHere：yunzai 卡连人设下拉也移除（键 bot.mhy.persona 保留给后端读）；
    // Markdown 回复开关此前已摘掉（用户 2026-12-01 定案：yunzai 通道当前无 markdown
    // 发送能力，留开关点了没反应比没有更误导）。
    expect(panelTs).not.toContain('botSelectRow("bot.mhy", "bot.mhy.persona", "聊天人设", "（不注入）", personaOptions())');
    expect(panelTs).not.toContain('botSpec("bot.mhy.qqbot.markdown")');
    expect(panelTs).not.toContain('botField("bot.mhy", botSpec("bot.mhy.qqbot.markdown")!)');
    // 2026-12-07 用户定案：dsh 卡的「Markdown 回复」开关也已移除（后端默认 true），
    // 设置页不得再投影该键。
    expect(panelTs).not.toContain('botSpec("bot.channel.qqbot.markdown")');
    expect(panelTs).not.toContain('botField("bot.channel", botSpec("bot.channel.qqbot.markdown")!)');
    // botSpecsOf("bot.mhy") 的 filter 排除它，防止在别处被自动渲染。
    expect(panelTs).toContain('"bot.mhy.qqbot.markdown"');
    // 键定义保留作预留（常量注释写明理由）。
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    expect(constants).toContain('key: "bot.mhy.qqbot.markdown"');
    expect(constants).toContain('UI 暂不投影，键留作预留');
    expect(constants).toContain('key: "bot.mhy.persona"');
    // 工具裁剪不再有档位来源：bot-mode-policy 行已按 m25000 删除，文件不得回归。
    const existsModePolicy = existsSync(join(here, "..", "src", "bot-mode-policy-row.ts"));
    expect(existsModePolicy).toBe(false);
  });

  it("批 5：主人绑定卡、签到名单、工作区键改名、yunzai 状态行", () => {
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    // §E1：档位已按 m25000 整体删除 —— 绑定行不再有可编辑的模式下拉，
    // 第三格是只读「人设前缀」（task-102 I 项改名，内容本就是人设前缀），也不再有自己的保存按钮。
    expect(panelTs).not.toContain("BINDING_MODE_OPTIONS");
    expect(panelTs).not.toContain("binding-mode-select");
    expect(panelTs).not.toContain("function setBindingMode");
    expect(panelTs).not.toContain("function saveBindingModes");
    expect(panelTs).not.toContain("保存绑定模式");
    expect(panelTs).toContain('className="binding-readonly-label">人设前缀');
    // 解除绑定仍是唯一写路径（整表写回）。
    expect(panelTs).toContain("rendererApi.saveBotBindings");
    // 目标/会话两格仍是只读 span（没有输入框）。
    expect(panelTs).toContain('className="binding-readonly-label">目标');
    expect(panelTs).toContain('className="binding-readonly-label">会话');
    // §F：主人绑定卡（读 bot.owner.openid、confirm 解除、只读列通知目标）。
    expect(panelTs).toContain('id="bot-owner"');
    expect(panelTs).toContain("bot.owner.openid");
    expect(panelTs).toContain("解除主人绑定");
    // 2026-12-06 EditHere：解除按钮挪到「当前主人」行尾，独立行与长说明已删除，
    // 后端写空串的解绑能力保留。
    expect(panelTs).toContain('className="rowBtn danger bot-owner-unbind"');
    expect(panelTs).not.toContain('className="k">解除主人绑定');
    // 页面不再展示独立解绑说明；confirm 文案属于运行时警告，保留。
    expect(panelTs).not.toContain("<p>解绑后，下一位在私聊发");
    expect(panelTs).toContain("function unbindOwner");
    expect(panelTs).toContain('rendererApi.saveBotSettings({ "bot.owner.openid": "" })');
    expect(panelTs).toContain("parseNotifyTargetsDisplay");
    // 通知目标只支持私聊（用户 2026-12-04 定案）：卡片小标题改为「通知目标（仅私聊）」。
    expect(panelTs).toContain("通知目标（仅私聊）");
    expect(panelTs).not.toContain("<h3>通知接收目标</h3>");
    // 2026-12-06 EditHere：通知目标长说明移除。注释里的权限说明保留，
    // 卡片里不得再渲染这段带 40034105 的 <p>。
    expect(panelTs).not.toContain("<p>通知目标只发私聊");
    expect(panelTs).not.toContain("<p>通知目标只发私聊：QQ 官方机器人没有");
    // 昵称投影（用户 2026-12-02 23:24 定案）：主人/通知目标/绑定行都显示后端 label，
    // 完整 openid 只进 title 与复制按钮；前端不再自算短标识。
    expect(panelTs).toContain("ownerLabelRaw");
    expect(panelTs).toContain("notifyTargetRows");
    expect(panelTs).toContain("backendTargetLabels");
    expect(panelTs).toContain("(row.target_label ?? \"\").trim()");
    // 空串/缺失 → 「—」，不显示问号占位（lead m10059：后端第 5 情形改空串）。
    expect(panelTs).toContain('rawTargetLabel !== "" ? rawTargetLabel : "—"');
    expect(panelTs).toContain("refreshBotIdentities");
    expect(panelTs).toContain("刷新昵称");
    expect(panelTs).toContain("identityRefreshing");
    // 边界：刷新本身失败与重拉失败区分；按钮任何路径都恢复可点。
    expect(panelTs).toContain("后端未响应");
    expect(panelTs).toContain("昵称已刷新，但重拉设置/绑定失败");
    // 三态区分（用户 2026-12-03 报「刷新 0 个」）：ok:false（后端未接入）与
    // refreshed===0（确实没得刷）文案分开，failed>0 单独成句。
    expect(panelTs).toContain("if (!r.ok)");
    expect(panelTs).toContain("后端未接入昵称刷新");
    expect(panelTs).toContain("已刷新 0 个昵称（名单为空或均已是最新）");
    // ok:false 时后端 error 原文优先（lead m10509 B），空/缺失才回落写死文案。
    expect(panelTs).toContain("const detail = r.error?.trim()");
    expect(panelTs).toContain("detail !== undefined && detail !== \"\"");
    expect(apiTs).toContain("refreshBotIdentities");
    expect(apiTs).toContain("BotIdentityRefreshResult");
    // 未绑定时显示「未绑定」，不显示空串。
    expect(panelTs).toContain('ownerLabelRaw !== ""');
    // §C2：自动签到名单展示（候选全量列表 + 每行开关；task-57 起读候选接口）。
    expect(panelTs).toContain("getBotSigninCandidateAccounts");
    expect(panelTs).toContain("ck列表");
    expect(panelTs).toContain("bot-signin-account");
    expect(panelTs).toContain("自动签到");
    expect(constants).toContain('key: "bot.mhy.signin.ltuids"');
    // §D1：新键 bot.chat.workspace 投影；旧键 bot.mhy.workspace 只作后端兼容读。
    expect(panelTs).toContain('botSpec("bot.chat.workspace")');
    expect(panelTs).toContain('botField("bot.chat", botSpec("bot.chat.workspace")!)');
    expect(panelTs).not.toContain('botField("bot.mhy", botSpec("bot.mhy.workspace")!)');
    expect(constants).toContain('key: "bot.chat.workspace"');
    expect(constants).toContain('label: "聊天会话工作区"');
    expect(constants).toContain('key: "bot.mhy.workspace"');
    // 2026-12-08 用户定案：聊天会话默认模型 bot.chat.default_model（provider/model，
    // 留空 = 跟随 DSH 默认模型；应用逻辑由 compact-fix 在 src/ 侧做）。
    expect(constants).toContain('key: "bot.chat.default_model"');
    expect(constants).toContain('label: "聊天会话默认模型"');
    expect(panelTs).toContain('botSpec("bot.chat.default_model")');
    expect(panelTs).toContain('botSelectRow(');
    expect(panelTs).toContain('"（跟随 DSH 默认模型）"');
    expect(panelTs).toContain("chatDefaultModelOptions()");
    expect(panelTs).toContain("留空 = 跟随 DSH 默认模型；选了就对之后新建的聊天会话生效（已有会话不改）");
    // 2026-12-09 用户截图定案：下拉只列逻辑模型（value=as-one/<name>，label 带后缀），
    // 不再展开 group.members（真实模型过多被卡片底边裁掉）。
    expect(panelTs).not.toContain("for (const member of group.members)");
    expect(panelTs).toContain("`as-one/${group.model}`");
    expect(panelTs).toContain("（逻辑模型）");
    expect(panelTs).toContain("group.display_name ?? group.model");
    expect(panelTs).toContain("a.label.localeCompare(b.label, \"zh-CN\")");
    // §G：yunzai 状态行（读 bot.mhy.yunzai.status，空则不渲染）。
    expect(panelTs).toContain("bot.mhy.yunzai.status");
    expect(panelTs).toContain("bot-yunzai-status");
    expect(panelTs).toContain('进程：{yunzaiStatus}');
    expect(constants).toContain('key: "bot.mhy.yunzai.status"');
    // 样式类齐备（.binding-mode-select 随档位下拉一起删除）。
    expect(css).toContain(".bot-owner-targets");
    expect(css).toContain(".bot-owner-refresh");
    expect(css).toContain(".bot-signin-account");
    expect(css).toContain(".bot-yunzai-status");
  });

  it("task-57 + 2026-12-06 EditHere：ck列表平铺账号 + 每行签到开关/删除；刷新/保存/手输 UI 移除但函数保留", () => {
    // 打开即自动加载全部账号；「刷新列表」/「保存名单」按钮 UI 移除，
    // loadSigninCandidates / saveSigninLtuids 函数与后端调用链保留。
    expect(panelTs).toContain("function loadSigninCandidates");
    expect(panelTs).toContain("void loadSigninCandidates()");
    // 注释可以说明 UI 已移除，DOM 里不得再有这两个按钮文案。
    expect(panelTs).not.toContain('>刷新列表</button>');
    expect(panelTs).not.toContain('>保存名单</button>');
    expect(panelTs).toContain("function saveSigninLtuids");
    expect(panelTs).toContain("rendererApi.saveSigninLtuids(ltuids)");
    // 每行：账号标题（米游社 ltuid + 昵称）+「自动签到」开关（初值=enabled，
    // 切换只改本地草稿）+「删除账号」危险按钮。QQ 号不显示（数据层该字段是
    // bot 自己的 QQ，与米游社账号无对应关系，lead 2026-12-02 定案只改渲染）。
    expect(panelTs).toContain("米游社 {acc.ltuid}");
    expect(panelTs).not.toContain("· QQ ${acc.qq}");
    expect(panelTs).toContain("checked={signinEnabledDraft[acc.ltuid] === true}");
    expect(panelTs).toContain("function switchSigninEnabled");
    expect(panelTs).toContain("className=\"rowBtn danger\"");
    expect(panelTs).toContain("删除账号");
    // 删除走契约 deleteSigninAccount(ltuid)（写 yunzai 库，不可逆）+ 二次确认文案。
    expect(panelTs).toContain("rendererApi.deleteSigninAccount(ltuid)");
    expect(panelTs).toContain("function deleteSigninAccountRow");
    expect(panelTs).toContain("将从 Yunzai 数据库彻底删除该账号及其登录 CK，不可恢复");
    expect(apiTs).toContain('call<ApiResult>("deleteSigninAccount", ltuid)');
    // 2026-12-06 EditHere：「高级 / 手动添加」折叠区 UI 移除（函数 signinDraft 仍保留）；
    // 无账号空态提示保留。
    expect(panelTs).not.toContain("高级 / 手动添加");
    expect(panelTs).toContain("未发现账号");
    // 选择面板（task-38）被平铺列表取代，不再引用。
    expect(panelTs).not.toContain("function SigninAccountPicker");
    expect(panelTs).not.toContain("选择账号");
    expect(css).not.toContain(".signin-picker-form");
    // 新样式类齐备。
    expect(css).toContain(".signin-account-title");
    expect(css).toContain(".signin-toggle");
    expect(css).not.toContain(".signin-advanced {");
    expect(css).not.toContain(".signin-advanced summary");
  });

  it("任务 B（lead m09058）：绑定表标题 / 短 id / 复制按钮（任务 A 的模式说明弹层已随档位删除）", () => {
    // 任务 A 的弹层（modes-scroll/modes-checks/rows=4）随「模式说明」卡按 m25000 删除。
    for (const gone of ['className="modes-scroll"', 'className="modes-checks"', "rows={4}"]) {
      expect(panelTs, gone).not.toContain(gone);
    }
    expect(css).not.toContain(".modes-scroll {");
    expect(css).not.toContain(".modes-checks {");
    // 任务 B：会话列优先标题（searchBotSessions 补全），长 id 前 8 位 + …，
    // 目标列 id 后 6 位，长/短 id 各带复制按钮。
    expect(panelTs).toContain("function loadSessionTitles");
    expect(panelTs).toContain("rendererApi.searchBotSessions(id)");
    expect(panelTs).toContain("sessionTitle={sessionTitles[row.session.trim()] ?? \"\"}");
    // 目标列改显示后端 target_label（昵称投影，空串/缺失 → 「—」），完整 route 仍进 title。
    expect(panelTs).toContain("title={row.route}");
    expect(panelTs).toContain('rawTargetLabel !== "" ? rawTargetLabel : "—"');
    expect(panelTs).toContain("session.length > 8 ? `${session.slice(0, 8)}…` : session");
    expect(panelTs).toContain("<CopyButton value={row.route}");
    expect(panelTs).toContain("<CopyButton value={session}");
    expect(panelTs).toContain("function CopyButton");
    // 复制按钮统一文案「复制id」（用户 2026-12-03 07:56，组件内一处定义）。
    expect(panelTs).toContain('{copied ? "已复制" : "复制id"}');
    expect(css).toContain(".binding-readonly-value-row {");
    expect(css).toContain(".binding-readonly-secondary {");
    expect(css).toContain(".copy-btn {");
  });

  it("复制按钮复制完整 id（lead m10404 自证边界）", () => {
    // 显示文本与复制值分离：显示「—」（target_label 空串）或短 id 回落时，
    // 复制按钮仍必须复制完整 route / sessionId，绝不能复制显示值本身。
    expect(panelTs).toContain("<CopyButton value={row.route}");
    expect(panelTs).toContain("<CopyButton value={session}");
    // 负向：复制值不得取自显示文本（targetLabel/rawTargetLabel/shortSession/sessionTitle）。
    expect(panelTs).not.toContain("CopyButton value={targetLabel}");
    expect(panelTs).not.toContain("CopyButton value={rawTargetLabel}");
    expect(panelTs).not.toContain("CopyButton value={shortSession}");
    expect(panelTs).not.toContain("CopyButton value={sessionTitle}");
    // ONE_API_KEY 卡：复制 master_key 本身，手写 copyKey 已删（语义不变）。
    expect(panelTs).toContain("<CopyButton value={data.master_key}");
    expect(panelTs).not.toContain("function copyKey");
    expect(panelTs).not.toContain("keyCopied");
  });


  it("首字优先（fast 段）已随 fast-due-first 策略移除（无死开关、无残留渲染入口）", () => {
    // 用户 2026-12-12 定案：fast-due-first 从可选策略里移除，
    // first_token_timeout_ms 也一起删。此前 2026-12-10 要求的渲染入口随之撤销。
    expect(panelTs).not.toContain("fast: {");
    expect(panelTs).not.toContain('title: "首字优先（fast-due-first）"');
    expect(panelTs).not.toContain('sectionCard("fast")');
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const key of [
      "fast.ttft_max_ms",
      "fast.ttft_exclude_ratio",
      "fast.first_token_timeout_ms",
      "fast.ttft_off_at",
      "fast.ttft_on_at",
    ]) {
      expect(constants).not.toContain(`key: "${key}"`);
    }
    expect(constants).not.toContain('key: "fast.history_days"');
  });
  it("图片压缩三项已从设置页移除（用户 2026-12-13 定案：只对 codearts 固定开启，参数写死）", () => {
    // 设置页不再有「图片压缩」卡：三键不登记、页面不渲染、样式不留。
    expect(panelTs).not.toContain("image: {");
    expect(panelTs).not.toContain('title: "图片压缩"');
    expect(panelTs).not.toContain('sectionCard("image")');
    expect(panelTs).not.toContain("image-engine-status");
    expect(panelTs).not.toContain("压缩引擎：可用（jimp）");
    expect(panelTs).not.toContain("≈ 6 MiB");
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    for (const key of ["image.compress.codearts", "image.compress.maxDim", "image.compress.maxTotalBytes"]) {
      expect(constants).not.toContain(`key: "${key}"`);
    }
    expect(css).not.toContain(".image-engine-status");
    // 判据与参数写死到压缩层（连接器路径），不再从设置表读。
    const compressTs = readFileSync(join(here, "..", "src", "image-compress.ts"), "utf8");
    expect(compressTs).toContain('channel === "codearts"');
    expect(compressTs).toContain("CODEARTS_IMAGE_COMPRESS.maxDim");
    expect(compressTs).toContain("CODEARTS_IMAGE_COMPRESS.maxTotalBytes");
    // 参数与开关的真正落点 = CodeArts 连接器常量（用户 2026-12-13：写死到连接器）。
    const codeartsTs = readFileSync(join(here, "..", "core", "connectors", "codearts.ts"), "utf8");
    expect(codeartsTs).toContain("CODEARTS_IMAGE_COMPRESS");
    expect(codeartsTs).toContain("maxTotalBytes: 6 * 1024 * 1024");
    const adapterTs = readFileSync(join(here, "..", "src", "llm-adapter.ts"), "utf8");
    expect(adapterTs).not.toContain("imageCompressSettings");
    expect(adapterTs).not.toContain("image.compress.");
    // client 产物可见性：DSH 面板外壳 import { App } from "@as-one/panel-ui"，
    // panel-ui/index.ts 再导出 SettingsPage → SettingsPanel，链条缺一环页面就看不到。
    const panelHostTs = readFileSync(join(here, "..", "src", "client", "panel.tsx"), "utf8");
    const panelIndexTs = readFileSync(join(here, "..", "panel-ui", "index.ts"), "utf8");
    expect(panelHostTs).toContain("from \"@as-one/panel-ui\"");
    expect(panelIndexTs).toContain("./pages/SettingsPage");
    expect(panelIndexTs).toContain("./pages/SettingsPanel");
  });

  it("图片缓存（用户 2026-12-02 定案 + 2026-12-06 EditHere 改名）：bot.media.keep.* 登记 + 页面卡片 + 有界整数校验", () => {
    const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
    // constants 登记表：两键、默认值、范围。
    expect(constants).toContain('key: "bot.media.keep.count"');
    expect(constants).toContain('key: "bot.media.keep.days"');
    expect(constants).toContain('label: "图片最大张数"');
    expect(constants).toContain('label: "图片最长保留天数"');
    expect(constants).toContain('min: 0');
    expect(constants).toContain('max: 100000');
    expect(constants).toContain('max: 3650');
    // 校验纯函数在 constants（行为另见 panel/media-keep.test.ts）。
    expect(constants).toContain("export function sanitizeBoundedInt");
    // 页面卡片：两个 number 输入 + 单位；标题改「图片缓存」，说明文案按 2026-12-06 标注移除。
    expect(panelTs).toContain('id="bot-media"');
    expect(panelTs).toContain("<h2>图片缓存</h2>");
    // 注释保留历史定案，JSX 标题不得再用旧文案。
    expect(panelTs).not.toContain("<h2>图片留存</h2>");
    expect(panelTs).toContain('type="number"');
    expect(panelTs).toContain("min={0}");
    expect(panelTs).toContain("step={1}");
    expect(panelTs).toContain('botSpec("bot.media.keep.count")!');
    expect(panelTs).toContain('botSpec("bot.media.keep.days")!');
    expect(panelTs).not.toContain("图片保存在 ~/.as-one/media；超过「最大张数」时先删最早的；填 0 表示该维度不限。");
    expect(panelTs).toContain("sanitizeBoundedInt(");
    // CSS：两个输入并列，窄视口自动堆叠。
    expect(css).toContain(".media-keep-cols {");
    expect(css).toContain(".media-keep-unit {");
  });

  it("提示音试听改走面板 API 取字节（用户 2026-12-02 报「桌面应用无法试听」）", () => {
    // 根因：dsh-app://app/ origin 下根相对路径 /as-one/chime/sounds/... 不转发
    // webServer 路由，new Audio(url) 必然 MEDIA_ERR_SRC_NOT_SUPPORTED。
    // 修法：panel readChimeAsset 取字节 → 前端 Blob 播放；直链分支只留 http(s)。
    const panelDispatch = readFileSync(join(here, "..", "panel", "panel.ts"), "utf8");
    const panelTypes = readFileSync(join(here, "..", "panel", "types.ts"), "utf8");
    const chimeAsset = readFileSync(join(here, "..", "panel", "chime-asset.ts"), "utf8");
    expect(panelDispatch).toContain('case "readChimeAsset"');
    expect(panelTypes).toContain("readChimeAsset(arg: { kind: \"builtin\" | \"external\"; value: string })");
    expect(panelTypes).toContain("ChimeAssetRead");
    expect(apiTs).toContain('call<ChimeAssetRead>("readChimeAsset", arg)');
    // 纯函数模块：防穿越、8 MiB 上限、MIME 表。
    expect(chimeAsset).toContain("CHIME_MAX_BYTES = 8 * 1024 * 1024");
    expect(chimeAsset).toContain("内置音名非法");
    expect(chimeAsset).toContain("音频文件超过 8 MiB");
    // 前端：不再拼根相对直链；builtin/external 走 readChimeAsset → Blob → objectURL；
    // 切歌/关闭/卸载 revoke；失败消息透出后端原因。
    expect(selectTs).not.toContain("/as-one/chime/sounds/");
    expect(selectTs).not.toContain("/as-one/chime/external");
    expect(selectTs).toContain("rendererApi.readChimeAsset({ kind:");
    expect(selectTs).toContain("new Blob([bytes], { type: r.mime })");
    expect(selectTs).toContain("URL.createObjectURL");
    expect(selectTs).toContain("URL.revokeObjectURL");
    expect(selectTs).toContain("无法试听: 音频解码失败");
    expect(selectTs).toContain("canPreviewSound");
  });

  it("字体路径候选不再冒「▶ 试听」按钮（用户 2026-12-06 报「每个字体文件都有试听」）", () => {
    // 根因：SuggestionInput 用 canPreviewSound 靠「值像路径」猜音源，字体绝对路径
    // （C:\Windows\Fonts\…）同样命中，于是每个字体候选都长出试听按钮。
    // 修法：显式 prop soundPreview + 纯函数 shouldShowPreviewButton（真音源才打开）。
    expect(selectTs).toContain("export function shouldShowPreviewButton");
    expect(selectTs).toContain("soundPreview?: boolean");
    expect(selectTs).toContain("shouldShowPreviewButton(props.soundPreview === true, option.value)");
    expect(selectTs).not.toContain("{canPreviewSound(option.value) ? (");
    // 提示音字段显式打开开关；字体两处不传（值像路径但不是音源）。
    expect(panelTs).toContain('soundPreview={section === "bot.chime"}');
    const fontSection = panelTs.slice(panelTs.indexOf('id="bot-md-font"'));
    expect(fontSection).toContain('label="常规字体路径"');
    expect(fontSection).toContain('label="粗体字体路径"');
    expect(fontSection).not.toContain("soundPreview");
  });

  it("上传音频后列表重拉与渲染不过滤（用户 2026-12-02 报「上传 mp3 看不到」）", () => {
    // 根因排查演进：上传成功即 refreshBotFiles（SettingsPanel.tsx），渲染层
    // BotBindingTools 不按扩展名过滤（accept 属性只是文件选择器过滤，不是渲染
    // 过滤），listBotFiles 后端也不过滤——后端确实列出用户上传的文件（lead
    // m10425 实测 POST listBotFiles 返回 A.mp3）。真正缺口在提示音候选列表从未
    // 合并上传文件，由下一个用例钉住；本用例保留重拉链路与渲染不过滤的断言。
    expect(panelTs).toContain("await refreshBotFiles(kind)");
    expect(botToolsTs).toContain('accept: ".mp3,.wav,.ogg,.m4a,.flac"');
    // 渲染层无扩展名白名单过滤逻辑。
    expect(botToolsTs).not.toContain("FILE_EXTS");
    expect(botToolsTs).not.toContain("endsWith(");
  });

  it("提示音候选合并用户上传音频（lead m10425 / 用户 2026-12-03 定案）", () => {
    // 候选结构：内置音一组（静态 7 项）、自选音频一组（listBotFiles("audio")
    // 的文件，value 用 ~ 形式服务端展开、文件名原样保留）、静音沉底。
    expect(panelTs).toContain("botFiles.audio.map((file)");
    expect(panelTs).toContain("~/.as-one/audio/${file.name}");
    expect(panelTs).toContain("label: file.name");
    expect(panelTs).toContain('group: "内置音"');
    expect(panelTs).toContain('group: "自选音频"');
    // 上传成功后 refreshBotFiles 已在上一用例钉住 → 候选随 botFiles 重渲染刷新。
    // 分组标题在弹层里渲染为纯视觉分隔行，选择时跳过空值标题。
    expect(selectTs).toContain("settings-suggestion-group");
    expect(selectTs).toContain("option.value === \"\"");
    expect(css).toContain(".settings-suggestion-group {");
  });

	it("子代理机制整体移除（用户 m206277/2026-12-14：DSH 0.3.0rc2 原生支持）：设置项/卡/行配置全部退场", () => {
		// 三个 subagent.* 设置键与可视化卡、行内配置一并删除 —— 原生机制接管，
		// 保留任何一半都会变成「改了没人读」的死开关（用户定案）。
		const constants = readFileSync(join(here, "..", "panel", "constants.ts"), "utf8");
		expect(constants).not.toContain("subagent.model_map");
		expect(constants).not.toContain("subagent.default_model");
		expect(constants).not.toContain("subagent.fallback_model");
		expect(panelTs).not.toContain("subagentModelMapCard");
		expect(panelTs).not.toContain("model-map-row.js");
		const rowConfigTs = readFileSync(join(here, "..", "src", "client", "rowConfig.tsx"), "utf8");
		expect(rowConfigTs).not.toContain("SubagentRowConfig");
		const clientTs = readFileSync(join(here, "..", "src", "client.ts"), "utf8");
		expect(clientTs).not.toContain("as-one-subagent");
	});

  it("面板新增绑定（lead m10128 / 用户 2026-12-03 定案）：目标选择器 + 会话二选一（档位已按 m25000 删除）", () => {
    // 入口与表单：按钮展开内联表单（不弹模态）；目标/会话/档位三段。
    expect(panelTs).toContain("新增绑定");
    expect(panelTs).toContain("function openNewBinding");
    expect(panelTs).toContain("function submitNewBinding");
    expect(panelTs).toContain("function loadNewBindingData");
    expect(panelTs).toContain("function searchExistingSessions");
    // 目标：从 listBotTargets() 选（昵称显示），失败/空降级手工 openid。
    expect(panelTs).toContain("rendererApi.listBotTargets()");
    expect(panelTs).toContain("label: f.name");
    expect(panelTs).toContain("label: g.name");
    expect(panelTs).toContain('placeholder="手工填写 openid（好友/群）"');
    expect(panelTs).toContain("SL 列表未连接或为空，按手工 openid 处理");
    // 会话二选一：选已有（searchBotSessions + bindBotSession）或新建
    // （createAndBindBotSession + 位置 工作区/目录）。
    expect(panelTs).toContain("rendererApi.searchBotSessions");
    expect(panelTs).toContain("rendererApi.bindBotSession");
    expect(panelTs).toContain("rendererApi.createAndBindBotSession");
    expect(panelTs).toContain("rendererApi.listBotWorkspaces()");
    expect(panelTs).toContain('placeholder="已有目录绝对路径或 ~/…"');
    // 档位下拉已按 m25000 删除；保存后重拉 getBotBindings，错误原文透出。
    expect(panelTs).not.toContain("BINDING_MODE_OPTIONS");
    expect(panelTs).toContain("await loadBindings()");
    expect(panelTs).toContain("新增绑定失败:${errText(e)}");
    // CSS：表单容器与横排头。
    expect(css).toContain(".binding-add-form {");
    expect(css).toContain(".binding-add-head {");
  });

  it("QQ 菜单/指令面板：配置键保留，但设置页卡片已移除（2026-12-06 用户定案）", () => {
    // 配置键与常量**必须保留**：改名会丢已安装态的值，后端行为也不受影响。
    expect(constantsTs).toContain('key: "bot.commandpanel.enabled"');
    expect(constantsTs).toContain('kind: "bool"');
    expect(constantsTs).toContain('"读取 QQ 菜单/面板"');
    expect(constantsTs).not.toContain('"自定义菜单同步"');
    // 2026-12-06 用户定案：整张「QQ 菜单 / 指令面板（只读）」卡从 Bot 页移除，
    // 因此设置页不再投影这个键、也不再渲染该子块。
    expect(panelTs).not.toContain('botSpec("bot.commandpanel.enabled")');
    expect(panelTs).not.toContain('<CommandPanelReadSection />');
    expect(panelTs).not.toContain('QQ 菜单 / 指令面板（只读）');
    // 只读组件与后端链路仍保留（未被渲染，可供将来恢复；不影响任何写入能力）。
    expect(panelTs).toContain("function CommandPanelReadSection");
    expect(panelTs).toContain("rendererApi.commandPanelState()");
    expect(panelTs).toContain("rendererApi.syncCommandPanel()");
    expect(panelTs).toContain("读取当前菜单");
    expect(panelTs).not.toContain("同步自定义菜单");
    expect(panelTs).not.toContain("CommandPanelSyncSection");
    // 明确告知用户在 QQ 开发后台手动配置、此处只读取展示。
    expect(panelTs).toContain("QQ 开发后台网页");
    expect(panelTs).toContain("此处仅读取展示");
    // 结果如实显示：菜单 / 指令面板按 scope 列；失败原文不吞。
    expect(panelTs).toContain("自定义菜单：");
    expect(panelTs).toContain("指令面板（");
    expect(panelTs).toContain("读取失败 — ");
    // 面板方法链：types 声明 → overview 实现 → panel dispatch → api 薄封装。
    expect(panelTypesTs).toContain("commandPanelState(): Promise<CommandPanelStateRead>");
    expect(panelTypesTs).toContain("syncCommandPanel(): Promise<CommandPanelRead>");
    expect(panelOverviewTs).toContain("async commandPanelState()");
    expect(panelOverviewTs).toContain("async syncCommandPanel()");
    expect(panelPanelTs).toContain('case "commandPanelState"');
    expect(panelPanelTs).toContain('case "syncCommandPanel"');
    expect(apiTs).toContain('call<CommandPanelStateRead>("commandPanelState")');
    expect(apiTs).toContain('call<CommandPanelRead>("syncCommandPanel")');
    // 宿主注入：commandPanel 窄槽只剩只读 state + read，**不再调用 syncBotMenu**。
    expect(panelHostTs).toContain("commandPanel:");
    expect(panelHostTs).toContain("readGatewayMenu");
    expect(panelHostTs).not.toContain("syncBotMenu");
    expect(panelHostTs).not.toContain("syncCommandPanels");
    // 绝对不许再有写请求路径。
    expect(panelHostTs).not.toContain('"PUT"');
    expect(panelHostTs).not.toContain('"DELETE"');
    // CSS：只读展示区样式。
    expect(css).toContain(".command-panel-sync {");
    expect(css).toContain(".command-panel-actions");
    expect(css).toContain(".command-panel-list {");
  });

  it("task-111：通知目标只支持私聊，群条目被丢弃（用户 2026-12-04 定案 / QQ 群主动消息 40034105）", () => {
    // 前端展示层：历史配置里的群条目直接过滤，不报错、不显示成可编辑的群行。
    expect(panelTs).toContain('if (rec.kind !== "private") continue;');
    expect(panelTs).not.toContain('rec.kind === "group" ? "group" : "private"');
    // 回落短标识只有私聊一种（原来按 kind 分「群 / 好友」两套文案）。
    expect(panelTs).not.toContain("群 ${t.id.slice(-6)}");
    expect(panelTs).toContain("好友 ${t.id.slice(-6)}");
    // 卡片小标题只描述私聊；2026-12-06 EditHere 已移除 40034105 长说明段。
    expect(panelTs).toContain("通知目标（仅私聊）");
    expect(panelTs).not.toContain("<h3>通知接收目标</h3>");
    expect(panelTs).not.toContain("<p>通知目标只发私聊");
    // 群聊绑定 / 群会话 / `/绑定` 能力保留，但不在通知目标卡里解释 QQ 权限。
    expect(panelTs).toContain("/绑定");
    expect(panelTs).toContain('placeholder="手工填写 openid（好友/群）"');
    // 数据层 enrichBotIdentities 同口径：只收私聊，群条目不投影成昵称行。
    expect(panelOverviewTs).toContain('t.kind === "private" && typeof t.id === "string"');
    expect(panelOverviewTs).not.toContain('t.kind === "private" || t.kind === "group"');
    // 设置项登记：文案只说私聊，并注释掉「群聊多目标」旧说法。
    expect(constantsTs).toContain("bot.notify.targets");
    expect(constantsTs).toContain("仅私聊");
    expect(constantsTs).not.toContain("私聊 / 群聊多目标");
    expect(constantsTs).toContain("40034105");
    // ⚠️ 群聊绑定 / 群会话 / /绑定 一律保留：本单只收「作为通知目标」的口子。
    // 2026-12-05 用户定案移除示例数据后，那条假 route 字面量不再存在；
    // 改为断言「新增绑定表单仍在」（它才是这段真正要守的能力），不锁具体示例值。
    expect(panelTs).toContain("addTargetKind");
    expect(panelTs).toContain('placeholder="手工填写 openid（好友/群）"');
  });

  it("C2：Markdown 长图字体路径做设置项（用户 2026-12-06 m25767 定案 / 字体放数据目录）", () => {
    // 设置项登记：两个键 + **默认空串 = 自动**（沿用 runtime 现有字体查找，
    // 不改既有语义；既有设置语义一个字不动）。
    expect(constantsTs).toContain('key: "bot.md.font.regular"');
    expect(constantsTs).toContain('key: "bot.md.font.bold"');
    expect(constantsTs).toContain("m25767");
    // 契约类型：面板下发 mdFont 投影（前端只读回显）。
    expect(panelTypesTs).toContain("mdFont?: MdFontStatus;");
    expect(panelTypesTs).toContain("export interface MdFontStatus {");
    // 数据层：getBotSettings 把两个设置项 + 用户字体目录合成状态。
    expect(panelOverviewTs).toContain(
      'import { mdFontStatus, normalizeFontSettingValue } from "./md-font.js"',
    );
    expect(panelOverviewTs).toContain('mdFontStatus(values["bot.md.font.regular"] ?? "", values["bot.md.font.bold"] ?? "")');
    // 页面：一张「Markdown 长图字体」卡，两个路径都用可搜索候选输入
    // （候选来自用户字体目录里的实际字体文件）。
    expect(panelTs).toContain('<h2>Markdown 长图字体</h2>');
    expect(panelTs).toContain('id="bot-md-font"');
    expect(panelTs).toContain('botDraft["bot.md"]?.["bot.md.font.regular"]');
    expect(panelTs).toContain('botDraft["bot.md"]?.["bot.md.font.bold"]');
    expect(panelTs).toContain("mdFontSuggestions");
    expect(panelTs).toContain("mdFontHint");
    // 留空 = 自动：候选里有空值项，且文案写明「沿用默认查找」。
    expect(panelTs).toContain("自动（留空 · 沿用默认查找）");
    // 提示行要能折行（长路径）→ 专用 CSS 类。
    expect(css).toContain(".md-font-hint {");
    expect(css).toContain(".md-font-dir {");
  });

  it("C3：实时日志用真 <table> + 错误一键复制（用户 2026-12-11 三次反馈列不对齐）", () => {
    // 根因：每行各自 display:grid，fr 列在**行内**独立计算 → 内容一变列边界就错开。
    // 修法：真表格 + table-layout:fixed + colgroup，列宽由整张表算一次、所有行共用。
    expect(overviewPageTs).toContain('<table className="ov-logTbl">');
    expect(overviewPageTs).toContain("<colgroup>");
    expect(overviewPageTs).toContain("<thead>");
    expect(css).toContain(".ov-logTbl {");
    expect(css).toContain("table-layout: fixed;");
    // 旧 grid 实现必须彻底清掉，否则两套样式互相打架、谁后加载谁生效。
    expect(css).not.toContain(".ov-logFlat {");
    expect(css).not.toContain(".ov-logInflight {");
    // 用户 2026-12-11 定案：表格里**不显示**错误文本（连截断的也不显示），
    // 只留状态码徽标，徽标本身即复制按钮（点击复制、title 悬浮看完整错误）。
    expect(overviewPageTs).not.toContain("truncate(r.error");
    expect(overviewPageTs).not.toContain("ov-errText");
    expect(overviewPageTs).toContain('className="ov-badge bad ov-copyBtn"');
    expect(overviewPageTs).toContain("async function copyText(");
    expect(css).toContain(".ov-logTbl .ov-copyBtn {");
  });

  it("总览轮询：运行中/实时日志 1s，网关状态 5s，且两路各自防重入（2026-12-19 用户定案）", () => {
    // 背景：原实现把 getStatus（重：部署/健康/冷却统计）和 getRuntime（轻：账本 +
    // 最近请求）绑在同一个 5s load() 上。用户要「运行中」卡片与「实时日志」每秒刷新，
    // 不能把重路径也提到 1s，也不能让慢响应叠加成并发轮询。
    expect(overviewPageTs).toContain("const STATUS_REFRESH_MS = 5_000;");
    expect(overviewPageTs).toContain("const RUNTIME_REFRESH_MS = 1_000;");
    // 两个独立定时器，各自只跑对应的轻/重路径。
    expect(overviewPageTs).toContain(
      'window.setInterval(() => poll("status"), STATUS_REFRESH_MS)',
    );
    expect(overviewPageTs).toContain(
      'window.setInterval(() => poll("runtime"), RUNTIME_REFRESH_MS)',
    );
    expect(overviewPageTs).not.toContain("}, 5000);");
    // 防重入：同一路已有在途请求时跳过该拍，卸载时清两个 timer。
    expect(overviewPageTs).toContain("const statusInFlight = React.useRef(false);");
    expect(overviewPageTs).toContain("const runtimeInFlight = React.useRef(false);");
    expect(overviewPageTs).toContain("if (inFlight.current) return;");
    expect(overviewPageTs).toContain("pollOne(statusInFlight, loadStatus)");
    expect(overviewPageTs).toContain("pollOne(runtimeInFlight, loadRuntime)");
    expect(overviewPageTs).toContain("window.clearInterval(statusTimer);");
    expect(overviewPageTs).toContain("window.clearInterval(runtimeTimer);");
    // 段头注释也跟着改，不再写「5s 刷新」误导读者。
    expect(overviewPageTs).not.toContain("运行中:每个在途租约一条(5s 刷新)");
    expect(overviewPageTs).not.toContain("实时日志(已结束的请求,固定条数可配置,5s 刷新)");
  });

  it("签到设备号开关（2026-12-16 落地；2026-12-19 用户定案「放到 trae 渠道页」）：不在设置页，在 Trae 渠道卡", () => {
    // 背景：trae.checkin.derived_device_id 由 trae-checkin-device 登记进
    // SETTING_FIELDS（原 section 单列 "checkin"）。2026-12-19 用户定案把它
    // 从设置页「签到」卡挪到 Trae 渠道页 —— 它只影响 trae 签到，跟渠道走。
    //
    // 设置页侧：checkin 段整体移除（SECTION_TITLES / sectionCard 白名单 /
    // 「其他」tab 各删一处），不得残留渲染入口。
    expect(panelTs).not.toContain('sectionCard("checkin")');
    expect(panelTs).not.toContain('title: "签到"');
    // 键仍登记（登记处在 constants.ts，hidden = 设置页不渲染，渠道页渲染）。
    expect(constantsTs).toContain('key: "trae.checkin.derived_device_id"');
    const deviceBlock = constantsTs.slice(constantsTs.indexOf('key: "trae.checkin.derived_device_id"'));
    expect(deviceBlock).toContain("hidden: true");
    expect(deviceBlock).not.toContain('section: "checkin"');
    // 渠道页侧：Trae 卡内渲染 checkbox 开关（仅 provider === "trae"），
    // 读写走 getSettings / saveSettings（数据自取自存，不打上游）。
    expect(channelPageTs).toContain('provider === "trae"');
    expect(channelPageTs).toContain('"trae.checkin.derived_device_id"');
    expect(channelPageTs).toContain('type="checkbox"');
    expect(channelPageTs).toContain("rendererApi.getSettings()");
    expect(channelPageTs).toContain("rendererApi.saveSettings(");
    // 不暴露派生算法细节（用户不需要知道怎么派生的）。
    expect(constantsTs).not.toContain("SHA-256");
  });

  it("重试策略卡按 EditHere 批注重排（2026-12-17）：小时单位 + 独立行 + 多值错误码", () => {
    // #3 单位改小时:def 24、label 带（小时）;help 长文案删空(#1)。
    expect(constantsTs).toContain('key: "retry.max_honored_retry_after_s"');
    expect(constantsTs).toContain('def: "24"');
    expect(constantsTs).toContain('label: "上游 Retry-After 最长采纳（小时）"');
    // #2 #5:retry.codes 的 help 删空,many: true 走 MultiValueInput(chip 多值)。
    expect(constantsTs).toContain("many: true");
    const codesBlock = constantsTs.slice(constantsTs.indexOf('key: "retry.codes"'));
    expect(codesBlock).toContain('help: ""');
    // #5:多值控件存在且不用原生 datalist(哨兵见上)。
    expect(panelTs).toContain("MultiValueInput");
    // #3 #4:maxHonored 从「重试次数」分组移出,渲染顺序 = codesField 行 →
    // maxHonoredField 行 → chartBlock(用户拖框指定的位置)。
    const idxCodes = panelTs.indexOf("codesField ?");
    const idxMaxHonored = panelTs.indexOf("maxHonoredField ?");
    const idxChart = panelTs.indexOf("{chartBlock}");
    expect(idxCodes).toBeGreaterThanOrEqual(0);
    expect(idxMaxHonored).toBeGreaterThan(idxCodes);
    expect(idxChart).toBeGreaterThan(idxMaxHonored);
    // 迁移入口:setup 按小时读、×3600 注入(一次性迁移标记)。
    const setupTs = readFileSync(join(here, "..", "src", "setup.ts"), "utf8");
    expect(setupTs).toContain("maxHonoredRetryAfterSeconds(db)");
    expect(setupTs).toContain("setting.migrated.retry_retry_after_hours");
  });
});
