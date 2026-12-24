# AGENTS.md — @bvbhu/as-one

本文件是给在本仓库工作的 AI 编码代理（Claude Code、GitHub Copilot、Codex 等）的持久化操作手册。
仓库即插件包本身，根目录的 `package.json` / `cordis.patch.yml` / `lib/` 就是 DSH 的安装入口。
项目介绍、架构与常用命令见 [docs/project-overview.md](docs/project-overview.md)；本文件只保留约束与会话工作方式。

> **安装硬约束（用户 2026-11-29 定案）**：as-one **只从远程（GitHub）安装和更新**，
> 远程源是 `github:bvbhu/dsh-test-plugins#dsh-as-one`，**不链接到开发目录**。
> 任何本地开发目录路径都不应成为 DSH profile 中 as-one 的加载源；不要在 DSH 界面里对
> as-one 点会导致「物化本地开发目录」的 enable/重装操作。根因：DSH enable 把符号链接
> 物化成真实目录，复制 `D:\projects\as-one\node_modules\.pnpm` 的坏符号链接，
> DSH 启动扫描依赖闭包逐个 `realpath` 时崩溃；远程源拉到的是不含开发依赖的干净包。

## 会话工作方式（团队化）

- 团队化：所有任务分配到子代理执行；主会话（lead）只负责任务分派与汇总，不直接执行巡检、签到、构建等具体任务。
- 子代理**按角色创建，不按任务创建**：固定角色长期复用（见下表），不随单次任务销毁。
- 默认用 **fresh `subagent`**（干净上下文），不要用 `subagent_fork` 继承整段对话——本仓库的对话都是超长会话，fork 出来的子代理等于再背一份历史，正是「创建过多自带历史子代理」的来源。
- 结束会话前必须检查所有任务是否都已完成/派出：
  1. `team_task_list`：确认共享任务板无 `pending` / `in_progress` 且无未派发条目。
  2. `list_agents`：确认每个子代理都有回执；仍 `running` 但无回复、或超时未答复的，要么催办、要么接回。
  3. `todo_write`：核对本次会话待办清单，全部 `completed` 或已明确转派。
  4. 未完成的任务要么派出、要么明确交回用户，**不许悄悄丢**。

### 固定角色

| 角色名 | 职责 | 触发条件 |
|---|---|---|
| `daily-banwatch` | 读取 `docs/daily-banwatch-task.md`，执行巡检 + 签到，回传报告 | 每日定时任务（schedule-613b46db） |
| `compact-fix` | 读取 `docs/compact-trigger-task.md`，修复源码缺陷，跑 typecheck/test | 源码缺陷修复任务 |
| `settings-page` | 读取 `docs/settings-page-task.md`，子组件配置入口（Config schema + DSH 设置页投影）与面板设置项维护；也读 `docs/external-usage-map-task.md` 做统计归并映射表设置项 | 配置入口/设置项新增或重构 |
| `gateway-port` | 读取 `docs/gateway-port-task.md`，对外网关独立固定端口（OpenAI/Messages 兼容 API）的接线与维护 | 对外网关端口/挂载方式改动 |
| `build-verify` | `pnpm verify` + `pnpm build` + `lib/` 产物自检 | 源码改动后需确认构建产物 |
| `arch-scan` | `test/arch.test.ts` 行隔离静态扫描（现状：**只有角色定义、没有常驻实例**；需要时按名新建，用完保留） | 改 `src/` 行结构后 |
| `doc-update` | 更新 README/DETAILS/AGENTS.md 对应章节 | 架构或约定变化后 |
| `plugin-update` | 首选手工脚本 `node scripts/update-as-one.mjs`（构建 → 推送核对 → 备份 → 直接替换安装态 → 自检）；脚本不可用时按 `docs/plugin-update-task.md` 备选流程（remove → install → pnpm update → 产物校验），使用用户直连模型 | as-one 需更新安装态时 |
| `magpie-bridge` | 读 `docs/magpie-bridge-gaps-task.md` 一类任务卡，维护 magpie 协议宿主（`src/plugin-host.ts`、`core/plugin-protocol/`、`core/connectors/plugin-bridge.ts`、三方言编解码分流） | magpie 插件桥/方言/错误分类相关改动 |
| `strategy-removal` | 读 `docs/sched-tier-semantics-task.md` 一类任务卡，维护调度策略与档位语义（`core/scheduler/`：due-first 档序、P0–P4 规则解析、时段窗口、额度到期排序）。调度是纯本地逻辑，与 DSH 版本无关 | 调度策略/档位/排序语义改动 |

### 调用规则

1. **先查后建**：`list_agents({})` 查找角色是否已存在；存在则 `send_message` 继续该角色（不要新建同名或同职责代理），不存在才 `subagent({name:"<角色名>", ...})` 建 fresh 实例。
2. **按角色不按任务**：子代理名固定为角色名（如 `daily-banwatch`），不随任务变化（如 `巡检-20261129` 是错的）。一次性代理只在没有任何固定角色覆盖时才建，命名用 `任务-对象` 短名，**禁止数字版本后缀**（`foo-2`、`foo-v3` 这类会掩盖「其实是同一个角色」）。
3. **主会话不空等**：子代理 running 时不阻塞主会话，间隔 1 小时重试转发，至少 5 次后继续等待或交用户手动干预。
4. **派完任务即可结束会话**：任务派出后**无需等待子代理完成**，直接结束本轮会话；子代理完成时宿主会自动投递完成通知，届时再处理结果。不要为了「等结果」而空转轮询。
5. **转发只传路径**：子代理自己读任务文件，主会话只转一个路径（如 `docs/daily-banwatch-task.md`），不转发全文。
6. **结果回传**：子代理完成后 `send_message` 回 lead，只回结论 + 关键证据（文件与行号、验证命令与结果、剩余风险），不回整个执行过程；主会话追加日志、处理需同步的缺陷。
7. **兜底**：转发失败或子代理不可用时，主会话读取任务文件自行兜底，日志注明。

### 新增角色

新增固定角色时：先在 `docs/` 下写任务说明文件，在 AGENTS.md 本表加一行，再建子代理。角色一旦创建就长期复用，不因单次任务完成而销毁。

### 跨会话交接与多 Agent 协同

本仓库的对话常是超长会话，一次性代理与 fork 代理会让会话树和上下文一起膨胀。规则如下，细节与历史台账见 [`docs/handoff.md`](docs/handoff.md)（**本地文件，不随包分发**；新会话先读它）。

- **上下文**：默认 fresh `subagent`，`subagent_fork` 仅在子任务必须继承本次完整讨论时才用。
- **复用**：先 `list_agents` 查角色 → 在则 `send_message` → 不在才建；同一角色反复建 fresh 实例是正常的，同职责开新名字不是。
- **六项交接包**（prompt 只带这些，不转全文）：①任务文件路径（自己读）②仓库路径 `D:\projects\as-one` ③当前分支/HEAD ④硬约束 ⑤回执要求 ⑥writeScopes（本任务允许写的路径）。
- **任务板**：`team_task_list` → `team_task_get` 取 revision → `team_task_update` 用 CAS（claim/complete 都带 `expected_revision`）；写作用域重叠时按任务依赖串行。
- **清理归档**：用户 m25637 定案，**DSH 没有 agent 删除/归档 API**；一次性代理只做台账登记（标 stale + 不再复用），**不要找删除操作**，也不要声称某个代理已删。
- **落盘分层**：规则进 `AGENTS.md`；细节、任务卡与台账进 `docs/`（不入库）；只改文档的轮次不需要 `build`。

## 测试纪律

- 测试位置由 `pnpm check:hygiene` 强制（就近放置、不许散落）；行隔离由 `test/arch.test.ts` 强制；安装源由 `check:install-source` 强制。
- 单元测试一律 `environment: "node"`，**不发真实网络**。用临时目录建库（`mkdtempSync`），凭据表里放 dummy secret；base_url 用 `http://127.0.0.1:9`（不可达端口）。
- 改逻辑必须补或更新测试；**不要为了让测试通过而削弱断言或删失败用例**。
- 提交前跑 `pnpm verify`（现在包含卫生检查）。

## 代码风格

- TypeScript 严格模式，禁止 `any` 滥用；需要跨边界时用明确的 `unknown` + 收窄，或定义最小接口。
- 注释用**中文**，解释「为什么」而非复述「是什么」。尤其保留历史决策与用户定案的依据（形如 `用户 mXXXXX 定案`、`2026-11-XX 重构`），这些是理解现状的关键，不要删。
- 逻辑代码与宿主耦合代码分层清楚：宿主半只做装配，纯逻辑进 `core/`。
- 一个文件一个明确职责；文件过长且职责分化时才拆分，不要为拆而拆。

## Git 工作流

- 提交信息用 Conventional Commits 风格，带作用域，例如：`fix(as-one): ...`、`feat(scheduler): ...`、`build: ...`、`refactor(bot-channel): ...`。
- 改源码后**必须重新 `pnpm build` 并提交 `lib/` 产物**——安装端加载的是 `lib/`，只提交源码不提交产物会让安装态与源码不一致。
- **`lib/` 产物单独提交（用户 2026-12-16 定案）**：源码提交与 `lib/` 构建产物提交必须拆成两个 commit，不要把源码改动和 `lib/` 产物混在同一个提交里。
  - 顺序：先提交源码（ Conventional commit，如 `fix(trae): ...`），再 `pnpm build`，然后单独提交产物（如 `build: 重建 lib 产物`）。
  - 理由：`lib/` chunk 是全局 content hash，多线并行时容易混入他人半成品；分离后源码提交保持纯净、可精确归因，产物提交独立可核对。
  - 多线并行时尤其重要：源码各线分别提交，全部定稿后由 `build-verify` 角色统一 `pnpm build`，再**单独一个 `build:` 提交**涵盖全部 `lib/` 产物（分多次提交 lib 会制造孤儿 chunk）。
- `lib/` 构建会自清孤儿产物（`scripts/bundle-host.mjs`），不要手工删改 `lib/` 内容。

### 构建失败护栏（用户 m26000 定案）

`scripts/bundle-host.mjs` 是**先清 `lib/`、再跑 esbuild**，所以 build 中途失败 = `lib/` 当场只剩 4 件，此时提交/安装安装态直接崩（2026-12-04 真实事故，靠 `git checkout -- lib` 从 4 个还原回 78 个）。

**`pnpm check:hygiene` 已强制这条**：`lib/` 少于 `LIB_MIN_FILES` 个文件（当前 **32**）或缺少 `client.js` / `client.js.map` 就报错。所以只剩两条判断留给文字：

- **build 失败后立即** `git checkout -- lib` 还原，不要带着残缺 `lib/` 继续 install / 打包 / 再 build。
- **不改 `bundle-host.mjs` 去做「先构建到临时目录再替换」**：用户不要求，且 `lib/` 在版本控制下，`git status` 一眼可见的成本远低于改构建脚本引入的风险。

> **`LIB_MIN_FILES` 从 70 下调到 60 的依据**（2026-12-13，bot 四行合一后 `d93c9c9`）：esbuild 的 splitting 让 4 个行合并成 1 个行后，共用 chunk 变少，**clean build 实测从 78→64 个文件**。这条检查要拦的是「build 中途失败只剩 4 件」的事故形态，不是卡正常的增删 —— 60 仍远高于 4，且缺 `client.js`/`.map` 另外单独报错。**若将来再合并行、基线继续下降，按同样理由下调并在注释里记实测值**；不要因为嫌麻烦就把这条护栏删掉。

> **`LIB_MIN_FILES` 从 44 下调到 32 的依据**（2026-12-20，`893b58f` 六插件迁出）：6 个内置 magpie 插件（trae/sensenova/workbuddy/minimax/codearts/astudio）迁到 `~/.as-one/plugins/magpie-<name>/` 独立目录后，`lib/` 不再产出 6 个 `*-magpie-plugin.mjs`，**clean build 实测 38 个文件**。32 留 6 个余量，仍远高于事故形态的 4 件。

## 插件安装与热重载（本项目技能）

> **分工**：通用技能 `dsh-plugin-hot-install`（`~/.dsh/skills/`）只覆盖「从 GitHub/npm 装 DSH bundle 插件 + 触发 DSH HMR」，跨项目通用；
> 本节写 as-one 自己的两条线（magpie 渠道插件、as-one 本体）。两条线都**不重启 DSH**。

### ① magpie 渠道插件（下载 → 放目录 → 注册 → pluginReload）

1. **下载到临时目录再拷进来**，别直接 clone 进正在使用的目录；升级前备份：

   ```powershell
   $Plugins = Join-Path $env:USERPROFILE ".as-one\plugins"
   $Target  = Join-Path $Plugins "magpie-<id>"
   $tmp = Join-Path $env:TEMP "magpie-<id>-dl"
   if (Test-Path $tmp) { Remove-Item $tmp -Recurse -Force }
   git clone --depth 1 <repo-url> $tmp
   if (Test-Path $Target) { Copy-Item $Target "$Target.bak-$(Get-Date -Format yyyyMMdd-HHmmss)" -Recurse }
   New-Item -ItemType Directory -Force $Plugins | Out-Null
   Copy-Item $tmp $Target -Recurse -Force
   Remove-Item $tmp -Recurse -Force
   ```

2. **注册到 setting `plugin.providers`**（`panel/constants.ts`，kind=json；值是整段 JSON 字符串 `{ "<provider-id>": { "spec": "<绝对路径>", "runtime": "node" } }`）。走面板 RPC：`getSettings` 读 → 合并（**不要覆盖已有条目**）→ `saveSettings` 写回；不要手改 DB。
3. **热重载**：`POST http://127.0.0.1:<面板端口>/as-one/api/pluginReload`，body `[]`；期望 `{ok:true, value:{ok:true, loaded:[...], failed:{}}}`，`failed` 必须为空。
4. **验证**：`getProviderPage("<provider-id>")` 看账号/模型/credits；有签到钩子的用 `checkinStatus`/`checkinOverview`；日志看 `[as-one]` 报错。
5. 渠道行 `protocol` 必须是 `plugin` 才会走插件派发（`src/setup.ts` 的 `pluginChannelOf`）；插件未加载会**回落原生**（不报错，别误判成插件生效）。

实测坑：

- magpie 插件由宿主 `import()` 加载，**改完必须 `pluginReload`**（它带 `?t=<时间戳>` cache-bust），否则命中的是旧模块。
- 薄包装入口（如 `magpie-workbuddy-ai/index.mjs`）只具名导出原本的插件工厂：`resolveHooks` 会把入口**每个具名导出函数**都当工厂调用。
- vendor 包（`magpie-*-vendor`）在仓库外，不改第三方代码；改包装入口并把理由写进注释。
- 现有 8 个插件：`workrally / trae / minimax / codearts / sensenova / workbuddy / astudio / workbuddy-ai`。

### ② as-one 本体（源码 → 安装态 → 自动热载）

- `node scripts/update-as-one.mjs`：构建 → 推送核对 → 备份 → 替换安装态 → 自检 → **自动往 `~/.dsh/cordis.patch.yml` 写 `# dev-reload <ISO>` 触发 DSH `reconcileProfile()`**；看到 `UPDATE_OK` 后等 3~10 秒即可，**不要重启/杀进程**。
- 只改 client 半（`panel-ui/`、`lib/client.js`）：刷新浏览器即可；host 半（`lib/index.js` 等）才需要 HMR 重组。
- 源码与 `lib/` 分开提交（见「Git 工作流」）；`pnpm check:hygiene` 会拦残缺 `lib/`。

## 边界

**✅ Always do**
- **Bug 无须经用户确认，直接修**（2026-12-18 用户定案）：发现或定位到 bug（含回归、越界、语义失效）时，直接定位、修复、补测试并走正常提交流程，**不要再问「要不要我修」**。若修法本身必须触碰下面「⚠️ Ask first」列出的结构性变更，先给出最小方案并说明，再按流程处理；其余一律直接动手。
- 改完跑 `pnpm verify`；改源码后重建并提交 `lib/`。
- 保持 `core/` 不依赖宿主、行之间不互相 import。
- 所有状态从 `as-one.db` 读写；例外仅限 `~/.as-one/bot-bindings.json` 与 Bot 文件库（`personas/` / `audio/` / `prompts/`），不引入其它第二真源或旁路配置。
- 用中文注释记录决策依据；补测试。
- **README 属公开文档**：只保留标题、介绍、安装命令；非必要内容不写进 README，细节放 `DETAILS.md` 与 `docs/`（`docs/` 不随包分发）。

**⚠️ Ask first**
- 改动数据库 schema / 迁移逻辑。
- 新增或删除依赖、改 `peerDependencies` 版本范围、动构建脚本的入口/external 列表。
- 改动对外网关协议面（`/v1/*` 的形状、鉴权行为）或面板方法集合。
- 改动 `cordis.patch.yml` 的行装载顺序、改变既有设置的语义或默认值。

**🚫 Never do**
- 提交任何密钥、token、凭据明文（仓库与 `as-one.db` 都不入库）。
- 为了「通用化」而改动这个自用插件的既有行为或引入复杂度。
- 在 `src/` 的行文件之间直接 import（用 `asOneCore` / 宿主事件）。
- 把面板渲染层（`panel-ui/`）直接接到 DSH 宿主服务上，绕过 `panel/` 数据层。
- 在 as-one 里自动**停止/重启/procfs** DSH、SnowLuma、Yunzai、Redis —— 包括 `Stop-Process`/`taskkill`/`app.relaunch` 一类杀进程手段；运行目录迁移只由用户手动运行脚本（脚本本身也不 stop/kill）。
  **例外（2026-12-12 用户定案）**：允许「触发 DSH 自带的 HMR 活体重载」——它**不重启进程**，只是让 DSH 自己 `reconcileProfile()` 原地替换变过的插件行（见下条）。
- 提交 `*.db`、`*.db-wal`、日志、本地数据目录。

## 常见任务速查

| 任务 | 入口 |
|---|---|
| 更新安装态（手工） | `scripts/update-as-one.mjs`（构建 → 推送核对 → 备份 → 直接替换安装态 → 自检 → **自动触发 HMR 热载**）；仅 client 半变更刷新浏览器即可，host 半变更由脚本自动写 home patch 触发 DSH `reconcileProfile()` 活体重载，**无需手动重启**（2026-12-12 起；HMR 失败才需要兜底重启） |
| 安装/升级 magpie 渠道插件（含热重载） | 见「插件安装与热重载（本项目技能）」§①；跨项目的 DSH bundle 插件安装用用户技能 `dsh-plugin-hot-install` |
| DSH 升级前自检 | `node scripts/dsh-compat-check.mjs <target>`（无参数时自动取 npm `alpha`/`next` 标签）→ 看版本门禁 / 升级指南命中 / 窄口探针，再按命中的升级指南核对改码 → `pnpm verify` → `pnpm build` → `scripts/update-as-one.mjs` 部署（HMR 活体，不重启 DSH）；脚本只读、不进 `verify`（要访问 npm registry） |
| 签到 + 免费模型扫描 | `scripts/checkin-free-scan.mjs`（签到 → 6 渠道目录刷新 → 筛免费模型；需 DSH 在运行） |
| 改 QQ 绑定 / 一键建会话 / 两段提示词 / 文件库 | `~/.as-one/bot-bindings.json`、`src/bot-bindings.ts`、`src/bot-assets.ts`、`src/bot-session-host.ts`、`src/panel-host.ts` |
| 迁移 SnowLuma / Yunzai 运行目录 | 已完成（2026-11-30 → `~/.as-one/runtimes/`），一次性事件记录在 `docs/runtimes-migration.md`（内部文档） |
| 新增/调整逻辑模型与调度 | `core/scheduler/`、`core/config/providers.ts`、`core/router/` |
| 新增上游连接器 | `core/connectors/`（沿用 `openai-compat.ts` 或对应协议实现）+ 行/面板接线 |
| 新增渠道子组件 | `src/channel-*-row.ts` + `cordis.patch.yml`（开关就是该子组件行的 `enabled`，**不再**写 `setting` 表 `channel.enabled.*` 镜像；行未装载 = 该渠道关闭） |
| 新增/修改 bot 配置项 | 对应 bot 行各自的 Config schema（schemastery volatile，dsh-settings 自动投影），配置随子组件走 |
| 改面板页面 | `panel-ui/pages/`、`panel-ui/components/`、`panel-ui/api.ts` |
| 改对外网关（路由/协议形状） | `src/routes.ts`、`src/components/api-interface/` |
| 改对外网关端口/挂载方式 | `src/external-port-row.ts`（独立 node:http 固定端口，默认 4000）、`src/panel-host.ts` |
| 改 external-usage 统计归并映射 | `src/usage-external.ts`、`panel/constants.ts` 的 `external_usage.*_renames` |
| 改构建产物 | `scripts/bundle-host.mjs`、`scripts/bundle-client.mjs`，改后 `pnpm build` |

## 参考

- 用户文档：`README.md`（安装与形态）、`DETAILS.md`（存储、统计、重路由、QQ Bot、构建）。
- 项目介绍与架构：[docs/project-overview.md](docs/project-overview.md)。
- 详细调研笔记在 `docs/`（该目录默认不入库，仅本地参考）。
