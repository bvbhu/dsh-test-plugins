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
- 账号启停、渠道模型勾选、网关端口/主机（`gateway.port` / `gateway.host`）同样落 `setting` 表，重启后仍然记得。
  （Qoder 渠道的代码已于 2026-12-13 按用户定案移除，**只保留 `credential` 表里的凭据行**；
  它的 `real_model` 遗留行靠 `channel.governed` 里的 `"qoder"` 判为「装过行但当前无行 = 关闭」而被屏蔽。）
- **例外（文件真源）**：QQ 绑定表 `~/.as-one/bot-bindings.json`；Bot 人设/音频/提示词在 `~/.as-one/{personas,audio,prompts}`，`bot_setting` 只存路径。
- 备份需覆盖 `as-one.db`、`bot-bindings.json` 与用到的 Bot 文件库；除此之外没有第二真源或旁路配置。

## 能力

- 通过 `ctx.llm.registerAdapter` 把网关的逻辑模型嵌进 DSH 原生模型选择器。
- 对外网关面 `/v1/*` 由网关行**自起 `node:http`** 监听 `gateway.host`:`gateway.port`（默认 `127.0.0.1:4000`），不挂宿主 `webServer`；端口/主机启动时快照一次，改动后重载插件生效。`gateway.mode` 三值控制使用方式（默认 `all`）：`off` = 不监听，`external` = 监听但 DSH 自己的请求走进程内直连，`all` = 监听且 DSH 请求经本地端口；旧键 `gateway.dsh_via_port="0"` 迁移为 `external`。
- 请求日志按 `request_log.retention_days`（默认 5）与 `request_log.max_total_mb`（默认 16）滚动清理，参数在「设置 → 其他 → 请求日志」卡内立即生效；当天活动文件与不匹配 `requests-YYYYMMDD.jsonl` 的文件永不删。
- **网关鉴权 key = 环境变量 `ONE_API_KEY`**（`core/gateway/auth.ts`，可用 `Authorization: Bearer` / `X-API-Key` / `?key=` 三种方式传）。**未设置时放行**并只打一次告警；设置后缺 key / 错 key → 401 `{"detail":"缺少或错误的网关 key"}`。该变量由 DSH 进程启动时注入，不落 `as-one.db`、不写 setting 表；改它需重启 DSH（这是唯一需要重启的配置变更）。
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

### 调度档位（P0–P4）

调度规则按档位分五个设置键（`scheduler.rules_p1` … `rules_p4`、`rules_p0`），档序 `T1 免费档` < `T2 到期档` < `T3 无到期档` < `T4 高峰期降级`（`core/scheduler/engine-constants.ts:113-118`）。
**档位只对 `due-first` 生效**：档位是排序第一关键字，到期时间只排同档内；其余策略不看档位，
只把降级成员沉到链末（`core/scheduler/engine.ts:877-917`）。

> **档位语义 2026-12-13 定案**：`T2` = **有明确到期时间**的成员（按到期升序），
> `T3` = **没有到期信息**的成员（排本层末）。此前 T2/T3 被标成「赠送额度 / 消耗档」，
> 但档位名与实际信息脱节 —— 有到期的成员全被标成 T3 且 T2 永远为空（赠送名单 `GRANT_TIERS`
> 生产从未注入）。现在档位与文案由同一个 `_tierOf` 判定（`engine.ts:940-956`），不可能再脱节。
> 想「先到期先用」只需保证成员有到期读数；拿不到到期（探针失败/上游没给）就自然落 T3，属预期。

- **P1 允许只填供应商**：模型留空（设置页「— 全部模型 —」）= 该供应商全部模型进免费档，
  引擎落成 `model: "*"`（`core/scheduler/engine.ts:295-338`）；此前这类条目被静默丢弃、全家桶当成消耗档。
- **P1 内部按成员表序排，不按到期时间**：位次取 `logical_model.members` 的顺序
  （`core/scheduler/engine.ts:434-438` `_freeRankOf`），所以**调成员顺序才能调免费档优先级**；
  设置页 P1 卡片里的行序**不决定** T1 内部先后。**P1 条目到期后不再算免费档**。
- **P1 可以带时段**：时段内才进免费档（如 `sensenova/deepseek-flash` 的「夜」23:00–06:00）。
  ⚠️ 带时段的 P1 **不会产生降级效果** —— 2026-12-14 修了一个真 bug：此前任何非 P0 的带时段规则
  都登记成 `mode:"degrade"`，导致 P1 命中时段时被当成降级规则，该模型**白天命中 P4 降级、
  夜间命中 P1 也被误判降级 ⇒ 全天沉底**。现在只有 P0/P4 进 `timeWindows`，P1 的时段改为
  免费档门控（`_isFreeModel` 判 `isBlackout`）。
- 实测（2026-12-03）：`scheduler.rules_p1` 行序以 `hy4flash-free` 开头，但实际 T1 首位是
  `mrouter/…` —— 与 `auto` 成员表序一致，跟规则行序无关。
- **带 `times` 的 P0/P4 规则必须同时填 model**：引擎 `_rulesFor` 按精确 `provider+model` 匹配端点，
  没有 model 的时段规则永远命中不了任何端点（设置页保存时已拒绝这种写法）。
  无时段的 P0/P4 支持只填供应商（`_staticRulesFor` 里 `model === ""` 视为通配）。
- `P2` 按到期时间排；`P3` 是基线档（无规则命中即 P3，界面无 P3 卡片）；`P0` 禁用（整条剔除）、`P4` 降级（留在链里但排到链末）。
- **旧格式键已废弃**（2026-12-14）：`scheduler.rules` 单键与更老的三段式键
  （`free.models` / `credit.expiry` / `time.windows`）**不再被读取**，启动时直接从
  `setting` 表删掉（`src/setup.ts` 的 `setupAsOne` 开头，纯删不吸收）。旧库若真有规则要救，
  用 git 历史里的 `scripts/migrate-scheduler-rules.mjs`（已删）或从备份恢复。

## 子代理

DSH 的子代理（subagent）是「由主会话派生出去执行任务的另一个会话」。as-one 不实现子代理本身，
只在宿主暴露的那几个接缝上替用户做三件事：

- **模型路由**：子代理默认跟谁走、什么情况下换模型，可在「设置 → 子代理」里用
  `subagent.default_model`（默认模型）、`subagent.model_map`（按父会话模型映射）、
  `subagent.fallback_model`（并发超限替代模型）三个设置项决定；都留空就完全跟随父会话。
- **并发限制**：子代理并发数不设独立配额，直接取**模型自身的并发容量**（启用凭据数 × 每凭据并发，
  逻辑模型取成员之和）。创建期按模型容量预留名额，容量用尽时该次子代理创建被拒绝（不是排队等待）；
  已创建会话的后续请求若在上游首帧返回前被判 `CAPACITY`，才走替代模型。
  **创建期拒绝 ≠ 请求期兜底**，这是两条路。
  替代模型**只用于本次请求**，不迁移会话模型；下一次请求仍按原模型尝试。
- **模型选择器中转**：as-one 接管子代理页的原生模型选择器，切换会被持久化，等子代理真正
  创建时再写入它的会话。

三个设置项全部存在 `setting` 表、保存即生效，没有第二真源。下面只展开最容易配错的一项：映射表。

### 模型路由

`subagent.model_map` 是一个 JSON 数组，每条形如 `{"from": "<父会话模型标识>", "to": "<目标逻辑模型名>"}`，
含义是「父会话落在 from 上时，子代理改用 to」。匹配发生在**子代理创建期**，先于默认模型。

**父会话的模型键怎么来。** 从父会话当前选择里取，产出两种键、按顺序比：
裸 `model` 在前，`provider/model` 仅在 provider 非空时追加。

**匹配口径（三条一起看）：**

- **精确全等**：`from` 必须与候选键逐字符相同；
- **零归一化**：没有大小写折叠、没有 provider 别名解析、没有「逻辑名 ↔ provider/model」互转；
  解析时只对 `from` 做 `trim()`；
- **大小写敏感**。

所以 `from` 写哪种形态就决定了命中什么：

| `from` 写法 | 命中条件 |
|---|---|
| `auto`（逻辑模型名，不含 `/`） | 父会话 `model` 字段恰好是 `auto` |
| `deepseek/deepseek-chat` | 父会话 `provider/model` 拼起来恰好是这串 |

**面板上每行怎么写。** 一行映射是三个下拉：
`父会话 Provider`、`父会话模型`、`子代理模型`，中间一个 `→`。

- `父会话 Provider` 首项是 **`（任意 · 逻辑模型）`**，其后是当前部署里出现过的 provider（去重）。
- `父会话模型` 随 Provider 联动：Provider 选「任意」时列出的是**逻辑模型名**；选了具体 provider 时
  列出的是**该 provider 下的真实模型**。
- 写入映射表时：Provider 选「任意」→ `from` 是逻辑模型名；选了具体 provider → `from` 是
  `"provider/model"` 拼好的完整串。
- 旧配置里的 `from` 若不在当前候选中，仍会并入下拉末尾原样显示，不会因为选不到而被抹掉。

**最容易踩的两个坑：**

1. **切换 `父会话 Provider` 会把 `父会话模型` 清空**（旧模型不属于新 provider），切完必须重新选一次模型。
2. **只选了 Provider、没选 Model 的行存不进去**：保存时会被拦截并提示「只选了 Provider，没有选模型」；
   即便手改 JSON 写成 `"openai/"`、`"/model"` 这种半截值，后端也会丢弃并 warn ——
   这种值永远匹配不上父会话键，留着等于配置静默失效。

**Provider 选「任意 · 逻辑模型」时，模型下拉里给的就是逻辑模型名列表，不要再去手填真实模型名。**
填真实模型名（如 `deepseek-chat`）**永远不会命中**——裸键取的是父会话当前的 `model` 字段，
父会话挂逻辑模型时那个字段就是逻辑名。界面不会拦、也不会提示，配错了只是静默不生效。

右列 `to` 的规则：

- **只能是 as-one 逻辑模型名**；写 `provider/model` 会被直接丢弃并 warn（那会绕过调度与冷却）。
- `to` 留空 = 「跟随父会话」，且**命中即停**：不会再落到 `subagent.default_model`。
- 目标逻辑模型解析不到可用成员：当未命中处理，回落下一优先级并 warn 一次，不打断子代理创建。

优先级从高到低一句话：显式 `arguments.model` > 映射表 > `subagent.default_model` > 跟随父会话。

**`to` 与另外两个设置项的口径差异（有意为之，不是缺陷）。** `subagent.default_model` 与
`subagent.fallback_model` 都允许直接写 `provider/model`：带 `/` 时拆成 provider + 模型直连真实模型
（`fallback_model` 自己只 trim 不解析，真正解析在调用侧）。而 `model_map` 的 `to` 只接受逻辑模型名。
原因是两者的**语义不同**：`to` 是一条**映射**，要跟着父会话一起进 as-one 的调度（配额、冷却、
健康检查都挂在逻辑模型上），点名真实模型会绕过调度；`default_model` / `fallback_model` 是**兜底**，
允许用户直接点一个确定的具体模型。

代码位置：父会话模型键 `src/components/subagent-limit.ts:79-97`（`parentModelKeysOf`）、
映射命中与回退 `src/components/subagent-limit.ts:111-142`（`applyModelMapFromParent`）、
`to` 限制与半截 `from` 的丢弃 `src/components/subagent-model-map.ts:37-79`、精确全等查找
`src/components/subagent-model-map.ts:84-100`（`lookupModelMap`）、
`default_model` 的 `/` 拆分 `src/components/subagent-limit.ts:150-171`（`applyDefaultModel`）、
`fallback_model` 只 trim `src/components/subagent-limit.ts:173-177`（`fallbackModelOf`）。

## QQ Bot

### 会话创建与绑定

- 面板「一键创建并绑定」= `createAndBindBotSession`：先校验位置，再复用宿主会话服务创建真实会话（工作区走真实 registry 的 `workspaceId`，普通目录走 `cwd`；标题创建后 `rename`），只把当前 route 写回 `bot-bindings.json`，不读/不提交调用方的其它 dirty 行。
- **每次创建都必须选位置**（已存在目录），工作区或普通 `cwd` 均可。
- **行为差异不再由「档」决定**（用户 2026-12-04 m25000 定案「移除档位概念」）：同一个 bot 绑定到哪个会话，就按那个会话的 agent 预设走 —— 例如绑到「QQ 机器人」预设（`agentPreset: "bot"`）就拿到精简工具集，绑到标准预设就拿到全量工具。代码里 `BotBinding` **已无 `mode` 字段**，旧绑定文件里的 `mode` 会被静默忽略。
- 会话创建成功但绑定保存失败时，返回的真实 `sessionId` 会保留；用 `bindBotSession({ sessionId, ... })` 重试绑定即可，**不会重复创建 DSH 会话**。

### 绑定表与两段提示词

绑定表 `~/.as-one/bot-bindings.json`，按文件 mtime 热读，保存后下一条消息生效。核心字段：

| 字段 | 说明 |
|---|---|
| `route` | `private:<QQ号>` 或 `group:<群号>` |
| `session` | 会话 ID / 8 位以上唯一前缀 / 会话标题；**可为空**，空 = 该路由静默（不能唤醒、定时、跨会话） |
| `workspace` | 绑定会话的工作区短名（面板显示用，缺省由会话反查） |
| `personaPath` | 人设文件：**缺省**=继承全局默认 `bot.persona.path`；`""`=不注入；非空=本绑定自己的文件 |
| `modePromptPath` | 模式说明：**缺省**=不注入（2026-12-16 定案：行为与 DSH 自带预设一致，重复注入只占 token）；`""`=不注入模式段；非空文件名=文件内容注入 |
| `wakeWords` / `schedule` | 群唤醒词与定时唤醒（`schedule` = `{ everySeconds, prompt }`） |

> **没有 `mode` 字段了**：2026-12-04 用户定案删掉「档位概念」后，行为差异改由**绑定的会话预设**决定；
> 旧绑定文件里残留的 `mode` 会被静默忽略（不报错、不迁移）。

- 两段提示词**独立可配**，拼接顺序固定为「模式说明 → 人设」；文件按 mtime 缓存，**下一条消息热切换**。
- 相对文件名按 `~/.as-one/` 解析，绝对路径原样；库内文件写相对名（如 `personas/x.md`），重命名时文件库会同步绑定引用。
- **默认不注入模式说明**（2026-12-16 用户定案：行为与 DSH 自带预设完全一致，重复注入只占 token、干扰上下文）；需要时绑定 `modePromptPath` 显式指定文件。常量 `DEFAULT_MODE_PROMPT` 保留在 `src/bot-bindings.ts` 但值已归零（兼容引用 + 历史定案链）。人设段落头为 `【人设】`，显式模式段段落头为 `【模式说明】`。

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
