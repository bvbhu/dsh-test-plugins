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
| `arch-scan` | `test/arch.test.ts` 行隔离静态扫描 | 改 `src/` 行结构后 |
| `doc-update` | 更新 README/DETAILS/AGENTS.md 对应章节 | 架构或约定变化后 |
| `plugin-update` | 首选手工脚本 `node scripts/update-as-one.mjs`（构建 → 推送核对 → 备份 → 直接替换安装态 → 自检）；脚本不可用时按 `docs/plugin-update-task.md` 备选流程（remove → install → pnpm update → 产物校验），使用用户直连模型 | as-one 需更新安装态时 |

### 调用规则

1. **先查后建**：`list_agents({})` 查找角色是否已存在；存在则 `send_message`，不存在则 `subagent({name:"<角色名>", ...})`。
2. **按角色不按任务**：子代理名固定为角色名（如 `daily-banwatch`），不随任务变化（如 `巡检-20261129` 是错的）。
3. **主会话不空等**：子代理 running 时不阻塞主会话，间隔 1 小时重试转发，至少 5 次后继续等待或交用户手动干预。
4. **转发只传路径**：子代理自己读任务文件，主会话只转一个路径（如 `docs/daily-banwatch-task.md`），不转发全文。
5. **结果回传**：子代理完成后 `send_message` 回 lead；主会话追加日志、处理需同步的缺陷。
6. **兜底**：转发失败或子代理不可用时，主会话读取任务文件自行兜底，日志注明。

### 新增角色

新增固定角色时：先在 `docs/` 下写任务说明文件，在 AGENTS.md 本表加一行，再建子代理。角色一旦创建就长期复用，不因单次任务完成而销毁。

## 测试纪律

- 测试文件与被测文件**就近放置**：`src/**/*.test.ts`、`core/**/*.test.ts`、`panel/**/*.test.ts`，跨模块装配测试放 `test/**/*.test.ts`。
- 单元测试一律 `environment: "node"`，**不发真实网络**。用临时目录建库（`mkdtempSync`），凭据表里放 dummy secret；base_url 用 `http://127.0.0.1:9`（不可达端口），保证不真正连接上游。
- 改逻辑必须补或更新测试；**不要为了让测试通过而削弱断言或删失败用例**。
- `test/arch.test.ts` 是行隔离的静态扫描，改 `src/` 行结构时必须保持它绿。
- 提交前跑 `pnpm verify`。构建/加载类改动，额外确认 `lib/` 产物与独立加载验证。

## 代码风格

- TypeScript 严格模式，禁止 `any` 滥用；需要跨边界时用明确的 `unknown` + 收窄，或定义最小接口。
- 注释用**中文**，解释「为什么」而非复述「是什么」。尤其保留历史决策与用户定案的依据（形如 `用户 mXXXXX 定案`、`2026-11-XX 重构`），这些是理解现状的关键，不要删。
- 逻辑代码与宿主耦合代码分层清楚：宿主半只做装配，纯逻辑进 `core/`。
- 一个文件一个明确职责；文件过长且职责分化时才拆分，不要为拆而拆。

## Git 工作流

- 提交信息用 Conventional Commits 风格，带作用域，例如：`fix(as-one): ...`、`feat(scheduler): ...`、`build: ...`、`refactor(bot-channel): ...`。
- 改源码后**必须重新 `pnpm build` 并把 `lib/` 产物一并提交**——安装端加载的是 `lib/`，只提交源码不提交产物会让安装态与源码不一致。
- `lib/` 构建会自清孤儿产物（`scripts/bundle-host.mjs`），不要手工删改 `lib/` 内容。

### 构建失败护栏（用户 m26000 定案）

为什么要单列：`scripts/bundle-host.mjs` 是**先清 `lib/`、再跑 esbuild**（`scripts/bundle-host.mjs:54-59`，
只保留 `client.js` / `client.js.map` / `index.d.ts` / `client.d.ts`）。所以**build 中途失败 = `lib/` 当场只剩这几件**，
而 `lib/` 已纳入版本控制、正是安装端真正加载的产物 —— 此时提交或安装，安装态直接崩。
2026-12-04 实测发生过：首次 build 因两个已删源文件的 entry 没清理而失败，`lib/` 只剩 4 个文件，
靠 `git checkout -- lib` 还原了 78 个。

- **build 前**先记基线：`git status --porcelain -- lib` 应为空；不为空说明动手前就有未提交产物，先弄清楚来源。
- **build 失败后立即** `git checkout -- lib` 还原，**不要**带着残缺 `lib/` 继续任何后续操作（包括 install、打包、再 build）。
- **提交/安装前核对 `lib/` 变更**：`git diff --cached --name-only` 里 `lib/` 的每一项都应是本次的预期产物；
  **绝不允许出现「`lib/` 只剩少数文件」的形态**（那是 build 失败的残留）；被删除的产物只能对应本次真正删掉的源文件。
- **不改 `bundle-host.mjs` 去做「先构建到临时目录再替换」**：用户不要求，且 `lib/` 在版本控制下，
  一次核对（`git status` 一眼可见）的成本远低于改构建脚本引入的风险。

## 边界

**✅ Always do**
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
- 在 as-one 里自动停止/重启 DSH、SnowLuma、Yunzai、Redis；运行目录迁移只由用户手动运行脚本（脚本本身也不 stop/kill）。
- 提交 `*.db`、`*.db-wal`、日志、本地数据目录。

## 常见任务速查

| 任务 | 入口 |
|---|---|
| 更新安装态（手工） | `scripts/update-as-one.mjs`（构建 → 推送核对 → 备份 → 直接替换安装态 → 自检；仅 client 半变更时刷新浏览器即可，host 半变更需重启 DSH） |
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
