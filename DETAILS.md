# @bvbhu/as-one 说明

## 形态

仓库即插件包本身：根目录的 `package.json` / `cordis.patch.yml` / `lib/` 是 DSH
安装入口，`lib/` 由 esbuild 把全部源码内联打包，运行时零依赖。
源码按职责平铺在 `src/`（宿主半）、`core/`（调度与网关）、`panel/`、
`panel-ui/`（client 半）。

## 安装

```sh
dsh plugin --profile <name> add github:bvbhu/dsh-test-plugins#dsh-as-one
```

安装与更新**只走该远程源**，不链接开发目录（硬约束与根因见仓库根 `AGENTS.md`，开发文档不随包分发）。

数据目录固定为 `<homedir>/.as-one`：库 `<homedir>/.as-one/as-one.db`，请求日志 `<homedir>/.as-one/logs`；QQ 绑定表为同目录 `bot-bindings.json`，没有 YAML config。

## 存储

**`as-one.db` 是网关/渠道状态的唯一真源**：模型库、凭据、日统计、设置、`bot_setting` 都在这个库里。

- 设置项在面板「设置」页读写，存 `setting` 表；保存后**下一个请求**即生效，不用重载。
- 账号启停、Qoder 模型勾选、网关端口/主机（`gateway.port` / `gateway.host`）同样落 `setting` 表，重启后仍然记得。
- **例外（文件真源）**：QQ 绑定表 `~/.as-one/bot-bindings.json`；Bot 人设/音频/提示词在 `~/.as-one/{personas,audio,prompts}`，`bot_setting` 只存路径。
- 备份需覆盖 `as-one.db`、`bot-bindings.json` 与用到的 Bot 文件库；除此之外没有第二真源或旁路配置。

## 能力

- 通过 `ctx.llm.registerAdapter` 把网关的逻辑模型嵌进 DSH 原生模型选择器。
- 对外网关面 `/v1/*` 由 `external-port` 行**自起 `node:http`** 监听 `gateway.host`:`gateway.port`（默认 `127.0.0.1:4000`），不挂宿主 `webServer`；端口/主机启动时快照一次，改动后重载插件生效。
- 多账号调度、冷却、路由与健康检查由 `core/` 承担。
- 上下文整形交由宿主 `compaction-basic`；插件只在内部切换模型时触发一次压缩。
- 图像桥只使用 `route.vision` 指定的视觉模型；解析结果附带「能否完成任务」的
  结构化判断，判定不能完成时结束本轮并提示更换模型。
- 辅助请求的重路由见下节，**默认全空 = 不做任何重路由**。

## 统计

两份统计**互不相加**，因为量纲不同：

| | 来源 | 计数含义 |
|---|---|---|
| 网关用量 | `stats_daily`（每个网关请求落一条） | `requests` = 客户端请求数 |
| 网关外用量 | `stats_external_daily`（`session/event` 实时采集） | `calls` = 上游调用数（含重试） |

- **网关外**只采集**没经过本插件**的调用（DSH 直连其它 provider）：采集时按
  `provider !== "as-one"` 过滤，网关那份不重复计。不回填历史、不导入别的统计源
  —— 历史上已有大量用量落在网关库，再导一遍就是重复统计。
- 面板「用量统计」页末尾有独立的「网关外用量」区块，与上方图表分开显示。
- 「模型总览」卡片上的 `TTFT` / `TPS` / `缓存` 三个徽章取自**同一天、同一批行**
  （该天必须三列计时都有效），所以三者永远互相自洽。

## 重路由

压缩摘要、图像解析、会话标题这三类请求由宿主/网关自己发起，带 `purpose` 标记。
默认不重路由 —— 它们跟着客户端选的模型走。需要时在「设置」页填目标模型：

| 设置项 | 作用 | 默认 |
|---|---|---|
| `route.compact` | `purpose: "compaction"`（分块再摘要） | 空 = 不重路由 |
| `route.vision` | 图像桥解析（必须真的能看图） | 空 = 不做图像桥 |
| `route.session_title` | `purpose: "session-title"` | 空 = 不重路由 |

- 值 = as-one 里的**抽象模型名**（逻辑模型名），例如 `free`。
- 重路由的请求会**隔离会话号**（`<sid>:<purpose>`）、**不带工具**、图片只留
  可寻址占位（不读像素、不发 base64），因此不会占用用户会话的亲和 pin。
- 配了但库里没有该模型：该次请求**回落原模型并告警**，不产生「半个重路由」。

## QQ Bot

### 会话创建与绑定

- 面板「一键创建并绑定」= `createAndBindBotSession`：先校验位置，再复用宿主会话服务创建真实会话（工作区走真实 registry 的 `workspaceId`，普通目录走 `cwd`；标题创建后 `rename`），只把当前 route 写回 `bot-bindings.json`，不读/不提交调用方的其它 dirty 行。
- **每次创建都必须选位置**（已存在目录）。`group-assistant`（助理档）只接受 DSH 工作区列表中的真实 workspace，普通目录或自报 workspace 都会被拒绝；`chat`（聊天档）与 `personal-assistant`（超级助理档）可选 workspace 或普通 cwd。
- 会话创建成功但绑定保存失败时，返回的真实 `sessionId` 会保留；用 `bindBotSession({ sessionId, ... })` 重试绑定即可，**不会重复创建 DSH 会话**。

### 绑定表与两段提示词

绑定表 `~/.as-one/bot-bindings.json`，按文件 mtime 热读，保存后下一条消息生效。核心字段：

| 字段 | 说明 |
|---|---|
| `route` | `private:<QQ号>` 或 `group:<群号>` |
| `session` | 会话 ID / 8 位以上唯一前缀 / 会话标题；**可为空**，空 = 该路由静默（不能唤醒、定时、跨会话） |
| `mode` | `chat`（聊天，缺省）/ `group-assistant`（助理）/ `personal-assistant`（超级助理）；旧值 `assistant` 迁移为 `personal-assistant` |
| `personaPath` | 人设文件：**缺省**=继承全局默认 `bot.persona.path`；`""`=不注入；非空=本绑定自己的文件 |
| `modePromptPath` | 模式说明：**缺省**=内置默认；`""`=不注入模式段；`mode:<m>`=指定某个内置档位文案；非空文件名=文件内容替换内置文案 |
| `wakeWords` / `schedule` | 聊天/助理档的群唤醒词与定时唤醒；定时只对 `chat`、`group-assistant` 生效 |

- 两段提示词**独立可配**，拼接顺序固定为「模式说明 → 人设」；文件按 mtime 缓存，**下一条消息热切换**。
- 相对文件名按 `~/.as-one/` 解析，绝对路径原样；库内文件写相对名（如 `personas/x.md`），重命名时文件库会同步绑定引用。
- 内置模式说明见 `src/bot-bindings.ts` 的 `DEFAULT_MODE_PROMPTS`；人设段落头为 `【人设】`，模式段落头为 `【模式说明】`。

### `.as-one` 文件库

- （暂缓：人设/提示音/提示词等文件库的文档待功能定稿后统一编写。）

### 出站图片压缩

出站图片压缩依赖宿主 profile 内的 `jimp`；desktop profile 自带（1.6.1），web profile 默认没有，缺 jimp 时按 fail-open 原样发送，并在设置页「图片压缩」卡显示「压缩引擎不可用」。该项刻意为可选能力：jimp 本体 3.16 MB 未进 dependencies，也不会打进 `lib/`。

### SnowLuma / Yunzai 运行目录迁移

- 一次性事件，记录在内部文档 `docs/runtimes-migration.md`（不写入公开文档）。

### 大肥鱼文本人设来源

- （暂缓：人设相关文档待功能定稿后统一编写。）

## 构建与检查

```sh
pnpm install
pnpm typecheck
pnpm test
pnpm build
pnpm verify
```

`pnpm build` 生成 `lib/` 下各宿主行 bundle 与 `lib/client.js`；`pnpm verify`
在 typecheck + test 之外还跑 `check:install-source`（安装源守卫）。发布前需把 `lib/` 一并入库。

## 许可

MIT。
