# dsh-bsk-and-search-with-decision-model

浏览器操作任务插件：决策模型（JEV / TypeSafe System One）+ BrowserSkill 多步操作；接管官方 `web_search` / `web_fetch`（输出格式不变）；支持按图搜来源与证据包返回。

安装：`dsh plugin --profile desktop add github:bvbhu/dsh-test-plugins#dsh-bsk-and-search-with-decision-model`

## 前置条件

本插件**不包含** bsk CLI，也**不包含** BrowserSkill 的浏览器控制 skill，二者需要单独安装：

1. 安装 BrowserSkill CLI（`bsk`），参见 <https://github.com/Tencent/BrowserSkill>；确保 `bsk` 在 `PATH` 中，或在设置里填写 `bskPath`。
2. 安装对应的 BrowserSkill skill（例如按 BrowserSkill 文档执行 `bsk install-skill`），否则 agent 侧不会加载浏览器控制技能。
3. 在浏览器中连接 BrowserSkill 扩展；`manageDaemon: true` 时插件会尝试启动 bsk daemon。

插件只提供 `browser_task` 工具、`web_search` / `web_fetch` provider 和决策循环，不发布上述外部组件。

## 模型可见的东西

### `browser_task`（唯一工具）

| 参数 | 说明 |
| --- | --- |
| `goal`（必填） | 自然语言任务；不区分任务类型，由决策模型判断是页面操作、读取还是搜图 |
| `data.values` | 可填入输入框的候选文本 |
| `data.urls` | 可打开的候选 URL |
| `data.images` | 候选图片（本地路径 / http(s) / data URL）；goal 要求找来源时触发图搜 |
| `data.videos` + `at` | 候选视频与抽帧时间点（秒） |
| `result` | `auto`（默认，按 goal 推断）/ `text` / `url` / `boolean` / `page` |
| `startUrl`、`maxSteps`、`browser`、`keepOpen`、`screenshot`、`pageTree`、`timeoutMs` | 沿用 bsk 插件的可选控制参数 |

返回 `status`（`done` / `needs_human` / `unknown_effect` / `max_steps` / `failed`）、`result: {type, value}`、`summary`、`request`（仅 `needs_human` 时给出 `{kind: takeover|approval|input|confirm, message, resumeHint}`）、`pages`、`sources`、`images`、`screenshots`、`trace`、`usage`、`warnings`。

- 当 `data.images` / `data.videos` 有值且 `result` 由决策模型判定为搜图任务时，先问一次 `image_task`（noul），>0.6 则调用图搜引擎（saucenao / iqdb / tracemoe / ascii2d / yandex / lens），结果映射到 `images[]`。
- 其余情况交给决策循环：观察（VOM 文本）→ 决策（choice/noul/score）→ 动作（open/click/fill/press/scroll/back/read/done/escalate）→ 取证。沿用 bsk 的复核、排除、卡住判定、高风险拒点、`effect_state=unknown` 不重试。

### 接管 `web_search` 与 `web_fetch`

- 注册搜索 provider `browser-task` 与抓取 provider `browser-task-fetch`；在 `web.searchProvider` / `web.fetchProvider` 为空或出厂默认（`deepseek-search-api` / `deepseek-official` / `http` / `deepseek-fetch-api`）时用 `ctx.settings.mutate('web', …)` 接管，显式选择了别的 provider 不抢。开关：`takeoverSearch` / `takeoverFetch`。
- **`web_search` 输出保持核心格式**：只返回 `{sources, truncated}`，来源字段 `{url, title?, snippet?, summary?, publishedAt?}`；不追加引擎注记或证据摘要。诊断只进日志。
- `web_fetch` 返回 `{url, statusCode, body:{kind, content}, truncated}`（`kind: 'text'`，内容是抽好的正文）。

## 搜索引擎（`web_search` 后端）

| 引擎 | 需要 | 默认 | 说明 |
| --- | --- | --- | --- |
| `ddg-lite` | — | 开 | DuckDuckGo Lite HTML；本机网络实测常超时，失败会冷却 |
| `bing` | — | 开 | Bing HTML SERP（`b_algo` 块，解 `u=a1…` base64 跳转） |
| `searxng` | — | 开 | 公共实例轮询（searx.be / search.inetol.net / priv.au / searx.tiekoetter.com），单实例超时 = 总超时 / 实例数 |
| `anysearch` | `ANYSEARCH_API_KEY`（可选） | 开 | **有 key 带 Bearer，没有就走匿名档**；key 被拒只忽略同一把坏 key 并回落匿名 |
| `deepseek-search` | `DEEPSEEK_API_KEY` | 关 | 官方 Search API（`/v1/tools/search`），收费 5 元/1000 次；开启后仅在免费结果不足时由决策模型问 `need_paid`（>0.6），每次调用最多 1 次 |
| `exa` | `EXA_API_KEY` | 关 | `POST https://api.exa.ai/search`（`x-api-key`）；免费档每月 $10 额度、无需支付方式 |
| `tavily` | `TAVILY_API_KEY` | 关 | Tavily Search API（`POST https://api.tavily.com/search`，Bearer key）；免费档 1,000 credits/月、注册无需绑卡 |
| `serper` | `SERPER_API_KEY` | 关 | Serper.dev Google SERP（`POST https://google.serper.dev/search`，`X-API-KEY`）；注册送 2,500 次、无需信用卡 |
| `firecrawl` | `FIRECRAWL_API_KEY` | 关 | Firecrawl Search（`POST https://api.firecrawl.dev/v2/search`，Bearer key）；免费档 1,000 credits/月、无需信用卡 |
| `searchapi` | `SEARCHAPI_API_KEY` | 关 | SearchApi.io Google SERP（`GET https://www.searchapi.io/api/v1/search`）；注册送 100 次、无需信用卡 |
| `keenable` / `parallel` | 各自 env | 关 | 仅登记元数据，未实现适配（M1 范围外） |

流程：启用引擎并发 → URL 归一化去重（去 utm/ref、host 小写去 www、去尾斜杠）→ 黑名单过滤 → 合并排序 → `sources`。失败按 `auth / quota / bot-wall / transient / invalid-response` 冷却。结果缓存 `<root>/search-cache.json`（TTL 小时）。

## 浏览器路由（`web_fetch` 与 `browser_task` 共用）

1. **浏览器里已打开这一页吗？** 先 `bsk tab list --json`（不启动会话，~100ms）按 URL 归一化比对（完全相同 > 同 host+path > 同 host）；命中才 `session start` + `tab borrow` + `observe` 读取，`tier: browser-reused`。
2. 没命中 → HTTP 直连（`fetch/page.mjs`：SSRF 守卫、超时、编码、`extractPage` 正文抽取）。
3. HTTP 失败或内容不足（非 2xx / 正文 < `minChars`（400）/ JS 壳 / 登录墙 / 验证码）且 `fallbackOnHttpFailure` → `bsk open` 打开并 `observe`，`tier: browser`。
4. bsk 不可用 → 返回 HTTP 结果并写明警告。

注意：接管 `web_fetch` 后 `page.mjs` **不能**再调 `ctx.web.fetch()`（会解析回自己的 provider 造成递归），因此抓取使用内置 HTTP 客户端；`httpClient` 可注入便于测试。

## 决策模型（JEV / TypeSafe System One）

`POST {endpoint}` body `{model, state, questions, assets?}`；`questions` 支持 `choice / noul / score / box`；返回 `answers`（`choice / noul / score / probabilities / confidence / legend / box`）与 `usage`。图片按 [SenseNova Decision 文档](https://platform.sensenova.cn/docs) 的 `assets` 格式发送：`assets.<id> = {type:'image', format:'png'|'jpg'|'jpeg', data_base64}`（不含 Data URL 前缀），`state` 里用 `<asset:id>` 引用；带图片的请求附加 `SenseNova-Danger-Zone-Images: true` 请求头。每次最多 4 张，单张 ≤16 MiB，请求体 ≤32 MiB。

| 预设 | endpoint | model | keyRef |
| --- | --- | --- | --- |
| `sensenova` | `https://token.sensenova.cn/sensenova-decision/v1/systemone` | `sensenova-decision` | `SENSENOVA_DECISION_API_KEY` |
| `typesafe` | `https://api.typesafe.ai/v1/systemone` | `jev-latest` | `TYPESAFE_API_KEY` |
| `aliyun` | `https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1/systemone` | `decision-model` | `DASHSCOPE_API_KEY` |
| `custom` | 自填 | 自填 | 自填 |

- 凭据中心里一个引用可存多把 key（换行/逗号/空格分隔），客户端按顺序轮换（401/403/429/5xx 换下一把）。
- `observationMode: text`（默认，VOM 文本）或 `text+image`（每次决策前抓当前视口截图，按上面的 `assets` 格式作为 `<asset:screenshot>` 发给决策模型；会增加 token 与截图外发，按需开启）。

## 图搜

复用 `dsh-image-search` 的引擎与抽帧实现（复制在 `src/image/`）：`saucenao`（匿名 HTML + 可选 key）、`iqdb`、`tracemoe`、`ascii2d`、`yandex`、`lens`；默认开前三个。支持 `video` + `at` 抽帧、`imageCrop: top` 裁上半身、结果缓存 `<root>/image/cache.json`。`deepseek-image` 未接入。

## 配置与凭据

设置使用 DSH 默认机制：`src/index.mjs` 导出 `Config`（Schemastery），用户可编辑字段全部 `.volatile()`；宿主通过稳定引用读取，设置页通过 `ctx.configForms.get('browser-task')` 的 `form.state` / `form.mutate()` 读写，由 DSH 配置编辑器持久化到当前 profile 的 `cordis.patch.yml`。本插件不创建、不读取、不重写自己的 `settings.json`；`root`（默认 `~/.dsh/browser-task`，可用 `DSH_BROWSER_TASK_ROOT` 或行配置 `root` 修改）只用于搜索/图搜缓存和截图等运行产物。

设置页同时注册 `plugins.row.config`（key `dsh-bsk-and-search-with-decision-model#browser-task`）和 `plugins.bundle.config`（key `dsh-bsk-and-search-with-decision-model`）。页面参考 `dsh-free-search` 的组织方式：顶部 4 个概览卡片（搜索引擎 / 决策模型 / 抓取路由 / 缓存），6 个顶层 Tab（搜索引擎、抓取路由、决策模型、浏览器、图搜、缓存与凭据），字段按卡片分组，底部固定保存栏（未保存/已保存、撤销、保存）。字段来自上面的 `Config`，读写仍走 `form.state` / `form.mutate()`。凭据区域通过客户端 `ctx.remote.credentials.describe/set/unset` 读取和修改 DSH 凭据中心，只显示状态、不回显明文；凭据不进入 `Config`，也不写入 profile 配置。

凭据引用（`ctx.credentials`，优先级：凭据中心 → 环境变量）：

| 引用 | 用途 |
| --- | --- |
| `ANYSEARCH_API_KEY` | AnySearch（有 key 带 key，无 key 匿名） |
| `DEEPSEEK_API_KEY` | DeepSeek Search API（可选收费兜底） |
| `SENSENOVA_DECISION_API_KEY` / `TYPESAFE_API_KEY` / `DASHSCOPE_API_KEY` | 决策模型（TypeSafe Jev 为付费自助 API） |
| `SAUCENAO_API_KEY` | SauceNAO API 档 |
| `EXA_API_KEY` / `TAVILY_API_KEY` / `KEENABLE_API_KEY` / `PARALLEL_API_KEY` | 预留 |

## 验证状态（2026-12-29）

- 单元测试 20/20、宿主注册测试 7/7 通过（`node test/unit.mjs`、`node test/host.mjs`）。
- 真实联网 smoke（`node test/smoke.mjs`）：Bing 5 条、AnySearch 5 条（凭据中心 key）、ddg-lite/searxng 本机超时被冷却；example.com 抓取 200 / 156 字 / `tier=http`；SenseNova Decision 返回 `done=0.985`。
- 真实浏览器 + 决策模型（`node test/live-browser.mjs`）：`browser_task` 打开 example.com、读标题，2 步 / 1 次决策 / 3,244 input tokens，`status: done`，`result.value` 为 VOM 文本。
- web profile（DSH 0.4.0-rc.1）实测：插件加载；自动接管写入 `searchProvider: browser-task`、`fetchProvider: browser-task-fetch`；用「拼好模」模型在 Web UI 调用 `web_search` 搜索 DeepSeek V4 得到 `DeepSeek | Into the Unknown`（与搜索池首条一致）；调用 `browser_task` 打开 example.com 并回答标题 `Example Domain`（2 步 / 1 次决策 / 3,244 tokens）；`web_fetch` 获取 example.com 返回 `Example Domain`。
- 设置迁移实测：在设置页把 `maxSteps` 改为 9、把 `screenshots` 改为 `none` 并保存，profile 的 `cordis.patch.yml` 出现 `browser-task.config.maxSteps: 9` / `screenshots: none`，旧的 `<root>/settings.json` 未被改写；不传 `screenshot` 参数调用 `browser_task` 时不再截图，恢复默认后重新截图，证明 volatile 配置即时生效；点击「恢复默认」并保存后 `browser-task` 覆盖项从 profile 配置中移除。凭据区域显示 `ANYSEARCH_API_KEY` / `DEEPSEEK_API_KEY` / `SENSENOVA_DECISION_API_KEY` 已配置，其余未配置；此前全部显示「未配置」是旧设置桥把 `KEY_REFS` 的短名当作状态对象的键、而前端按环境变量名取值导致的错位。
- desktop profile（DSH 0.4.0-rc.2）实测：卸载 `dsh-browserskill-decision` 与 `dsh-free-search`，安装本插件，`web.searchProvider` / `web.fetchProvider` 指向 `browser-task` / `browser-task-fetch`；`web_search`、`web_fetch`、`browser_task` 均正常。旧 provider id 失效时，插件会在接管阶段识别并替换为自身 id。
- 实测中修复的问题：`browser_task` 非 needs_human 时返回 `request: null` 触发 DSH 输出校验（改为仅 needs_human 时给出 + schema 可空）；`web_fetch` 接管后调用 `ctx.web.fetch()` 造成自我递归（改为内置 HTTP）；`findOpenTab` 不再为查标签页而启动会话；`bsk-adapter` 改为每次调用读取当前配置（避免 volatile 更新后仍用旧超时）。

### SenseNova Decision 配置（2026-12-30）

- 对照 <https://platform.sensenova.cn/docs> 核对：`POST https://token.sensenova.cn/sensenova-decision/v1/systemone`，`model: sensenova-decision`，`Authorization: Bearer <key>`；请求 `{model, state, questions, assets?}`，响应 `{model, answers, usage:{input_tokens, output_tokens}}`。预设 `sensenova` 的 endpoint / model / keyRef 与文档一致。
- desktop profile 的 `cordis.patch.yml` 显式写入 `browser-task.config.decision: {preset: sensenova, endpoint, model, keyRef: SENSENOVA_DECISION_API_KEY}`；凭据中心该引用下存有 3 把 `sk-` 开头的 Key（多 key 轮换）。
- 真实调用：文本 `noul` 返回 HTTP 200；带 238 KB PNG 的 `assets` 调用返回 HTTP 200（`input_tokens` 1143，说明图像被处理）；`browser_task` 打开 example.com 读标题，2 步 / 1 次决策 / 3,244 input tokens。
- `observationMode: text+image` 实测：同一任务 2 步 / 1 次决策 / 8,024 input tokens（截图经 `assets` 生效）；默认仍为 `text`，可在设置页「决策模型 → 观察模式」切换。
- 会话内功能实测（2026-12-30）：`web_search` 正常（Bing / AnySearch 有结果，ddg-lite / searxng 本机超时）；`web_fetch` 抓 example.com 正常，SPA 页面经浏览器回退读取；`browser_task` 的 text / boolean / url / page 四种返回、点击跳转、`data.values` 填写 + 回车、按图搜来源（返回 10 条候选）均通过。
- 实测中修复：`web_fetch` 的浏览器回退/标签复用静默失败，原因是 fetch 适配器调用 `bsk session start` 时缺少必填的 `--agent-name`，且默认 `bsk` 不在 PATH（实际位于 `~/.local/bin`）；现已补 `--agent-name` 并复用 `resolveBskExecutable` 自动探测可执行文件。

## 已知限制

- `web_search` 的 schema 固定为 `queries`，不能传图；图片输入只存在于 `browser_task` 的 `data.images`。
- `keenable / parallel` 仅登记，未实现请求适配；`exa / tavily / serper / firecrawl / searchapi` 已接入（免费档需在凭据中心配置对应 Key）。
- `deepseek-image` 图搜引擎未接入；DeepSeek Search API 图搜未用。
- `searxng` / `ddg-lite` 依赖公共实例与出口网络，本机实测超时；Bing / AnySearch 较稳。
- 图搜任务判定先问一次决策模型 `image_task`，模型误判时可能走错路径（可用 `result` 或更明确的 goal 引导）。
- 浏览器路由复用标签页需要用户已连接 bsk 扩展且该页在浏览器中打开；`tab borrow` 可能触发扩展确认（最长 65s）。
- `text+image` 每步决策前额外抓一次视口截图，token 与带宽开销明显更高（示例任务约 2.5 倍输入 token）；`box`（单图定位）问题类型已透传但决策循环未使用。

## 目录

```
src/
  index.mjs                 入口：工具 + web providers + 接管 + Config
  config.mjs                DSH Config schema、默认值、归一化
  credentials.mjs           ctx.credentials 封装（多 key 解析）
  tools/browser-task.mjs    browser_task 工具
  web/search-provider.mjs   web_search provider
  web/fetch-provider.mjs    web_fetch provider
  engines/                  ddg-lite / bing / searxng / anysearch / deepseek-search / registry
  search/pool.mjs           并发、回退、冷却、去重、收费兜底、缓存
  fetch/extract.mjs         HTML → 正文
  fetch/page.mjs            浏览器路由 + HTTP
  fetch/browser.mjs         bsk CLI（tab list / borrow / observe / open）
  decision/client.mjs       JEV 决策客户端
  browser/                  从 dsh-BrowserSkill-with-decision-model 复制的循环、prompt、bsk 适配、daemon、截图
  image/                    从 dsh-image-search 复制的图搜引擎、抽帧、缓存
client/settings.js          DSH 配置表单 + 凭据中心状态区
locale/{zh,en}.json         名称与描述
test/{unit,host,smoke,live-browser}.mjs
```
