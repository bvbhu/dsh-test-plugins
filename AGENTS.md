# AGENTS.md — @bvbhu/as-one

本文件是给在本仓库工作的 AI 编码代理（Claude Code、GitHub Copilot、Codex 等）的持久化操作手册。
仓库即插件包本身，根目录的 `package.json` / `cordis.patch.yml` / `lib/` 就是 DSH 的安装入口。

> **安装硬约束（用户 2026-11-29 定案）**：as-one **只从远程（GitHub）安装和更新**，
> 远程源是 `github:bvbhu/dsh-test-plugins#dsh-as-one`，**不链接到开发目录**。
> 任何本地开发目录路径都不应成为 DSH profile 中 as-one 的加载源；不要在 DSH 界面里对
> as-one 点会导致「物化本地开发目录」的 enable/重装操作。根因：DSH enable 把符号链接
> 物化成真实目录，复制 `D:\projects\as-one\node_modules\.pnpm` 的坏符号链接，
> DSH 启动扫描依赖闭包逐个 `realpath` 时崩溃；远程源拉到的是不含开发依赖的干净包。

## 这个项目是什么

`@bvbhu/as-one` 是一个**自用的 DSH 插件**（多合一网关）：把多账号、多上游的模型路由整合进
DSH 原生模型选择器，同时提供 OpenAI 兼容的对外网关面（`/v1/*`）与管理面板。**不面向通用分发**，
按作者个人使用习惯配置，不要把它当成通用 SDK 去泛化设计。

核心职责一句话：**逻辑模型（抽象模型，如 `free`）→ 多上游真实模型 + 多账号的选路调度**。

## 技术栈与运行时

- TypeScript 严格模式（`strict: true`，`noEmit`），ESM，`target: ES2022`。
- 构建：esbuild（host 端 18 个入口 + client 端），产物落 `lib/`，**源码内联、运行时零依赖**。
- 测试：Vitest，`environment: "node"`。
- 宿主：DeepSeek Harness（DSH）Cordis 框架；面板 UI 为 React 18。
- 运行环境：Node.js **>= 22.5.0**（见 `package.json` `engines`）。

## 仓库布局

| 目录 | 归属 | 说明 |
|---|---|---|
| `src/` | 宿主半 | **cordis patch 行**（一个行文件 = 一个 bundle 入口 + 一个 patch id） |
| `core/` | `@as-one/core` | 与 DSH 无关的纯逻辑：调度器、路由、连接器、DB、请求日志、额度、tokenizer |
| `panel/` | `@as-one/panel` | 面板数据层：`dispatchPanel` 的各 case、设置读写、模型目录 |
| `panel-ui/` | `@as-one/panel-ui` | 面板渲染层：React 页面、组件、`api.ts` 桥接 |
| `lib/` | 构建产物 | **已入库**，是安装端实际加载的内容；改源码后必须重新 `build` 并提交产物 |
| `scripts/` | 工具 | 构建、迁移、登录、签到等维护脚本 |
| `test/` | 集成测试 | 跨模块的端到端/装配测试（`test/arch.test.ts` 是行隔离的静态扫描） |

### 包内别名（`tsconfig.json` + `vitest.config.ts` 保持一致）

- `@as-one/core` → `core/index.ts`；深路径 `@as-one/core/src/x.js` → `core/x.ts`
- `@as-one/panel` → `panel/index.ts`；`@as-one/panel/src/x.js` → `panel/x.ts`
- `@as-one/panel-ui` → `panel-ui/index.ts`；`@as-one/panel-ui/src/x.js` → `panel-ui/x.ts`

代码里统一用 `.js` 后缀引用 `.ts` 文件（`moduleResolution: Bundler` 下的标准写法）。

## 常用命令

先跑这些，别猜：

```sh
pnpm install          # 装依赖
pnpm typecheck        # tsc -p tsconfig.json，改完类型先过这关
pnpm test             # vitest run，全量测试
pnpm build            # bundle-host + bundle-client → 更新 lib/
pnpm verify           # typecheck && test，提交前跑
```

聚焦单个测试/文件：

```sh
pnpm vitest run src/reroute.test.ts
pnpm vitest run -t "逻辑模型"
```

构建产物自检（确认行隔离、导出形状）：对 `lib/` 里 18 行 bundle 逐个
`import()`，断言导出 `apply/inject/name`。**Windows 上动态 import 必须用 `file://` URL**，
裸盘符路径会报 `Only URLs with a scheme in: file, data, and node are supported...`。

跑真实实例验证面板/网关（需要已装插件的 web profile）：

```sh
dsh --profile web --host 127.0.0.1 --port 49998 --no-open
```

注意 `--profile` 是**全局选项**，必须放在子命令 `web` **之前**。

## 架构与关键约定

### 1. patch 行模型（最重要）

`src/` 下每个行文件导出 `name` / `inject` / `apply(ctx)` 三个符号，是 bundle 的一个入口，
也是 `cordis.patch.yml` 里一个 patch 项。行之间**只能**通过 `asOneCore` 服务或宿主事件通信，
**不允许一个行 import 另一个行**。这条规则由 `test/arch.test.ts` 静态扫描强制。

- 网关核心行：`src/index.ts`（`@bvbhu/as-one`），挂面板路由 + LLM adapter + 压缩增强。
- 对外网关行：`src/external-port-row.ts`，挂 `/v1/models`、`/v1/chat/completions`、`/v1/messages`。
- 其余：core / subagent / external-usage / bot 组 / 6 个渠道子组件 / settings。

新增行时：加 `src/*-row.ts` → 在 `scripts/bundle-host.mjs` 的 `entries` 里加一条 →
在 `cordis.patch.yml` 里加 patch 项（注意**装载顺序**：依赖 `asOneCore` 的行必须在核心行之后）。

### 插件导出契约（对齐官方 plugin-template）

每个插件按 DSH 的 **function plugin** 形式导出，行文件即插件本体：

```ts
export const name = '@bvbhu/as-one/xxx';
export const inject: string[] = ['asOneCore', ...];   // 等待就绪的服务，注册在生效后挂载
export { Config } from './config.ts';                  // schemastery schema（可为空对象）
export function apply(ctx: Context): void { /* 只做 effect 注册 */ }
```

- **只导出命名导出**，**绝不加 default export**。Cordis Loader 按 `exports.default ?? exports`
  取插件；一个多余的 `default` 会把 `name`/`inject`/`Config`/`apply` 一起丢掉。
- `Config` 是给 Loader 校验的 schema 值；对外 TypeScript 形状单独起名（如 `PluginConfig`），
  避免 `no-redeclare` 的声明合并误报。
- `engines.node` / `engines.dsh` 声明支持范围，`dsh.manifestVersion` / `dsh.bundle.patch` /
  `dsh.client` / `exports` / `files` 必须与包的实际内容保持同步，不要各改各的。
- 宿主提供的 `@deepseek-ai/cordis`、`@deepseek-ai/schemastery` 只进 `peerDependencies`
  （并在 `devDependencies` 里各放一份供本地校验），**运行时零依赖**，不要打进产物。
- 展示资源（`./locale/*.json`、`./icon`）经 `files` 暴露，面板文案走类型化字典，不硬编码。

### 官方插件开发指南要点（DeepSeek Harness 官方文档）

参考官方开发指南（`deepseek-harness.github.io/deepseek-harness/en/develop/`，分 Basics / Framework / Practice 三组）。本仓库遵循以下要点：

**插件形态与加载**
- 插件是导出 `apply` 的 TS 模块，`ctx` 是注册能力的唯一入口。三种形态：函数式（本仓库用）、对象式、类式（要向其他插件提供服务时用 `Service` 子类）。
- `inject` 声明依赖：框架等所有必要服务就绪后才调用 `apply`；某项服务消失时插件自动卸载，服务恢复后重新加载。
- Fiber 状态机：`PENDING → LOADING → ACTIVE → UNLOADING → DISPOSED`，`apply` 抛错即 `FAILED`。

**注册即效果（自动清理）**
- 凡经 `ctx` 注册的——事件监听、工具、LLM adapter、定时器——卸载时自动撤销，无需手动 `removeListener` / `clearInterval`。
- 需要显式清理的资源（连接、句柄）用 `ctx.effect()` 返回 disposer。多个异步 disposer **并发执行、无串行完成保证**；有顺序依赖的清理要放进同一个 `ctx.effect()` 内串行 `await`。卸载时 disposer 按**注册逆序**启动——本仓库 `apply` 里用 `ctx.effect` 挂路由、逆序回收，正是这一语义。
- 嵌套上下文用 `ctx.plugin()`，子 Fiber 继承父上下文但生命周期独立，随父卸载递归回收。

**配置与校验**
- 导出 `Config` 类型 + **同名** schemastery schema，默认值写在 schema 字段上；加载时校验并填默认值。**不能把纯对象当 `Config` 导出**（不满足 Standard Schema 接口）。
- **不要硬编码可调值**：两个部署可能想设得不一样的值，必须变成能从 `cordis.yml` 改的 `Config` 字段——判定标准是「不改代码能否在 `cordis.yml` 里改到这个值」。
- **配置非法要大声失败**：自包含的约束写进 schema，加载时报错，不要静默降级或跳过。

**打包与安装（bundle 与 profile 是两件事）**
- **bundle** = 发布出去的配置层（`dsh.bundle.patch` 指向 patch 文件）；**profile** = 用户用 `dsh --profile <name>` 启动的组合（`dsh.profile.bundles` 按序列出 bundle）。没有东西同时是两者。
- 加载顺序（后者覆盖前者）：① profile 的 `bundles` 按列表顺序 → ② profile 自己的 `cordis.patch.yml` → ③ 用户级 `$DSH_HOME/cordis.patch.yml` → ④ `--patch` overlay。**覆盖时按行整段替换 `config`，不做深合并**——覆盖旧行要重述该行需要的所有键，不能只写要改的键。
- 声明支持范围用 `engines.dsh`；没有它时退化为检查 `@deepseek-ai/dsh*` peer 范围。需要与宿主共享实例的包放 `peerDependencies`（并在 `devDependencies` 各放一份供本地类型检查），独立版本化的第三方依赖放 `dependencies`。
- **Git 安装拉的是源码，不是产物**：不跑 `build`，TS 包会缺 `lib/` 而加载失败。若要支持 git 安装，作者须提供自包含的 `prepare` 脚本，且用户要在 profile 的 `pnpm-workspace.yaml` 里 `allowBuilds` 授权（pnpm ≥10 默认拒绝）。本仓库选择**提交已构建的 `lib/`、不设 `prepare`**，让安装端零构建——这是官方认可的另一种分发路径（另两种是 npm 发布与 `pnpm pack` 出的 tarball）。

### 2. `core/` 是与宿主无关的纯逻辑

调度（`core/scheduler/`）、路由（`core/router/`）、连接器（`core/connectors/`）、DB、
请求日志、额度（`core/datahub/`）、tokenizer 都**不 import 任何 DSH 宿主包**。宿主半只做
装配与路由挂载。这样 `core/` 可以被 vitest 直接测，也能被 `setupAsOne` 复用。

### 3. `as-one.db` 是唯一真源，没有 JSON 配置

- 数据目录 `<homedir>/.as-one`，库 `<homedir>/.as-one/as-one.db`，请求日志 `<homedir>/.as-one/logs`。
- **模型库、凭据、日统计、设置全部在库里**；`JSON` 只作为导入/导出格式。
- 备份只需拷贝 `as-one.db`。**不要**引入旁路 JSON 配置文件或第二个真源。
- 设置存 `setting` 表逐键行，保存后**下一个请求**即生效，无需重载。
- 跨实例一致性靠 `PRAGMA data_version` 做失效判断（见 `LiveAccountOverlay` /
  `LiveChannelOverlay`）；**每个账号/渠道一个键**，写只碰自己的键，避免整份快照覆盖导致丢更新。

### 4. 调度与额度就绪门

- 逻辑模型的成员是真实模型；`free` 这类逻辑模型由 3 个成员组成，`strategy` 决定选路（如 `random`）。
- `due-first` 排序键是**配额到期时间**，只存在于进程内的额度快照。进程启动时快照是空的，
  排序键全并列 → 退化成 members 配置序。所有异步读调度结果的入口都要先 `await runtime.awaitQuota()`
  （即 WarmupGate），避免首请求拿到空额度。
- 额度快照唯一来源是 `core/datahub` 的 `quotaHub`，面板探针写它、调度器读它，**依赖方向不得倒挂**。

### 5. 重路由

`route.compact` / `route.vision` / `route.session_title` 三个设置项给压缩摘要、图像解析、
会话标题这三类辅助请求指定目标逻辑模型。**默认全空 = 不做任何重路由**。重路由请求隔离会话号、
不带工具、图片只留占位，不占用用户会话亲和 pin。

### 6. 网关面与鉴权

- `/v1/models`、`/v1/chat/completions`、`/v1/messages` 由 `src/routes.ts` 的 `buildGatewayRoutes` 产出；
  错误都在 handler 内自写 status/body（405/400/404/503/500）。
- 鉴权 `requireKey`：环境变量 `ONE_API_KEY` 未设置时**放行**（仅一次性告警），设置后校验。
- `src/components/api-interface/` 负责 OpenAI 与 Anthropic 两种报文的解码/编码与流式 SSE。
- 面板数据面是 `/as-one/api/*`（`getStatus` / `getRuntime` / `getSettings` / `saveSettings` 等），
  经 `src/panel-routes.ts` 挂载；未知方法回 405 空体是**预期兜底**，不是 bug。

### 7. 面板协议

面板渲染层（`panel-ui/`）通过 `panel-ui/api.ts` 的 `rendererApi` 调 `panel/` 的数据层；
`panel/` 不直接接触 DOM。`src/panel-host.ts` 是核心行里**动态** `await import()` 出来的 chunk，
经 esbuild splitting 切出。改面板相关逻辑时保持这条单向依赖。

## 测试

- 测试文件与被测文件**就近放置**：`src/**/*.test.ts`、`core/**/*.test.ts`、`panel/**/*.test.ts`，
  跨模块装配测试放 `test/**/*.test.ts`。
- 单元测试一律 `environment: "node"`，**不发真实网络**。用临时目录建库（`mkdtempSync`），
  凭据表里放 dummy secret；base_url 用 `http://127.0.0.1:9`（不可达端口），保证不真正连接上游。
- 改逻辑必须补或更新测试；**不要为了让测试通过而削弱断言或删失败用例**。
- `test/arch.test.ts` 是行隔离的静态扫描，改 `src/` 行结构时必须保持它绿。
- 提交前跑 `pnpm verify`。构建/加载类改动，额外确认 `lib/` 产物与独立加载验证。

## 代码风格

- TypeScript 严格模式，禁止 `any` 滥用；需要跨边界时用明确的 `unknown` + 收窄，或定义最小接口。
- 注释用**中文**，解释「为什么」而非复述「是什么」。尤其保留历史决策与用户定案的
  依据（形如 `用户 mXXXXX 定案`、`2026-11-XX 重构`），这些是理解现状的关键，不要删。
- 逻辑代码与宿主耦合代码分层清楚：宿主半只做装配，纯逻辑进 `core/`。
- 一个文件一个明确职责；文件过长且职责分化时才拆分，不要为拆而拆。

## Git 工作流

- 提交信息用 Conventional Commits 风格，带作用域，例如：
  `fix(as-one): ...`、`feat(scheduler): ...`、`build: ...`、`refactor(bot-channel): ...`。
- 改源码后**必须重新 `pnpm build` 并把 `lib/` 产物一并提交**——安装端加载的是 `lib/`，
  只提交源码不提交产物会让安装态与源码不一致。
- `lib/` 构建会自清孤儿产物（`scripts/bundle-host.mjs`），不要手工删改 `lib/` 内容。

## 边界

**✅ Always do**
- 改完跑 `pnpm verify`；改源码后重建并提交 `lib/`。
- 保持 `core/` 不依赖宿主、行之间不互相 import。
- 所有状态从 `as-one.db` 读写，不引入第二个真源或旁路配置。
- 用中文注释记录决策依据；补测试。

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
- 提交 `*.db`、`*.db-wal`、日志、本地数据目录。

## 常见任务速查

| 任务 | 入口 |
|---|---|
| 更新安装态（手工） | `scripts/update-as-one.mjs`（构建 → 推送核对 → 备份 → 直接替换安装态 → 自检；仅 client 半变更时刷新浏览器即可，host 半变更需重启 DSH） |
| 签到 + 免费模型扫描 | `scripts/checkin-free-scan.mjs`（签到 → 6 渠道目录刷新 → 筛免费模型；需 DSH 在运行） |
| 新增/调整逻辑模型与调度 | `core/scheduler/`、`core/config/providers.ts`、`core/router/` |
| 新增上游连接器 | `core/connectors/`（沿用 `openai-compat.ts` 或对应协议实现）+ 行/面板接线 |
| 新增渠道子组件 | `src/channel-*-row.ts` + `cordis.patch.yml` + 面板开关（`channel.enabled.<provider>`） |
| 新增/修改 bot 配置项 | 对应 bot 行各自的 Config schema（schemastery volatile，dsh-settings 自动投影），配置随子组件走 |
| 改面板页面 | `panel-ui/pages/`、`panel-ui/components/`、`panel-ui/api.ts` |
| 改对外网关（路由/协议形状） | `src/routes.ts`、`src/components/api-interface/` |
| 改对外网关端口/挂载方式 | `src/external-port-row.ts`（独立 node:http 固定端口，默认 4000）、`src/panel-host.ts` |
| 改 external-usage 统计归并映射 | `src/usage-external.ts`、`panel/constants.ts` 的 `external_usage.*_renames` |
| 改构建产物 | `scripts/bundle-host.mjs`、`scripts/bundle-client.mjs`，改后 `pnpm build` |

## 团队工作流

主会话只负责分派任务与汇总结果，**不直接执行**巡检、签到、构建等长任务。所有任务复用固定角色的子代理——按**角色**创建，不按**任务**创建。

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

## 参考

- 用户文档：`README.md`（安装与形态）、`DETAILS.md`（存储、统计、重路由、构建）。
- 详细调研笔记在 `docs/`（该目录默认不入库，仅本地参考）。
