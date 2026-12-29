# dsh-bsk-and-search-with-decision-model 设计

一个自足的**浏览器操作任务**插件：主任务是用**决策模型 + bsk** 在真实页面里完成多步操作（打开、点击、填写、
翻页、读取），并统一返回**证据包**与**按需的返回值**。搜索与读页不由本工具承担——`web_search` 与 `web_fetch`
由本插件的 provider 接管（输出格式不变）；图搜是决策循环能选的一个动作，不是独立工具。

设计取舍：能一次 HTTP 抓取读懂的内容不启动浏览器；抓不到、内容不足，或浏览器里已经打开这一页时，
才走 bsk 的浏览器会话（见 §2.2 浏览器路由）。

融合来源：

| 来源 | 拿什么 |
| --- | --- |
| `dsh-image-search`（本地） | 图搜引擎抽象、ffmpeg 抽帧、结果缓存、SSRF/下载守卫、设置桥 + 设置卡片、凭据解析 |
| `dsh-BrowserSkill-with-decision-model`（本地） | 决策客户端骨架、观察→决策→动作→取证循环、prompt 组装、证据包结构、bsk 适配 |
| `DDDMUC/dsh-free-search`（参考，不复制代码） | 引擎注册表、免 key 优先、回退/冷却/去重、`web.searchProvider` 接管写法、engine→env 命名 |

---

## 0. 已核实的契约（实现前的事实基线）

**DSH 宿主**

- 模型可见的 `web_search`（`queries: string[]`）与 `web_fetch`（`url: string`）由核心包 `@deepseek-ai/dsh-tool-web`
  拥有，**schema 与文案不能由插件扩写**。
- `ctx.web` 只提供 `registerSearchProvider` / `registerFetchProvider`；搜索请求 `{query, maxResults?, llmProvider?}`，
  结果 `{content?, sources[], truncated}`，来源 `{url, title?, snippet?, summary?, publishedAt?}`；**没有图片字段**。
- `ctx.web.fetch(request)` 可被其它插件当客户端调用（返回 `{url, statusCode, body:{kind,content}, truncated}`）。
- `ctx.web.search(request)` 同理，可被本插件内部当搜索客户端调用。
- `ctx.settings.mutate(ns, ops)` 可写其它 entry 的配置（接管 `web.searchProvider` 就用它）。
- `ctx.credentials` 是凭据中心：`resolve/describe/set/unset`，引用名即环境变量名；空值视为未配置。
- 工具 schema 只能落在 DSH 的 JSON Schema 子集（`type` 不能是数组）；工具输出必须是 lossless JSON。
- bsk CLI（0.7.1）提供 `tab list` / `tab borrow` / `tab create` / `tab select` / `tab return`、`session list`、
  `browsers`、`get-html`、`extract`、`observe` —— 「浏览器里是否已经打开这一页」可以查（`tab list --json`），
  也能把用户标签页借进 Agent Window 复用（`tab borrow`），这是浏览器路由的前提。

**DeepSeek 搜索（两条路，别混）**

| 路 | 形态 | 计费 | 图搜 |
| --- | --- | --- | --- |
| Search API `POST /v1/tools/search` | 一个 HTTP 就出结构化结果（`rerank_score`/`snippet`/`summary`/`content`/`date`/`authority`） | 按成功请求，5 元 / 1000 次，QPS 100 | 支持 `text_to_image` / `image_to_image`（`image.url` 或 `image.base64` + `region`） |
| 服务端联网工具 `deepseek_web_search` / `deepseek_read_url` | 在 Messages 请求里声明工具，模型自己决定 search / open_page / find_in_page / read_link | 服务端工具不计费，只算模型 token | 消息带图时模型可发起 `image_search` |

**TypeSafe System One（JEV，决策模型）**

- `POST {base}/systemone`，body `{model, state, questions}`，`questions` 每题 `type: choice | noul | score`
  （+ `instructions` / `criteria`）。
- 返回 `{answers:{id:{type, choice?, noul?, score?, probabilities?, confidence?, legend?}}, usage:{input_tokens}, latency_ms}`；
  **不生成文本**，延迟与成本与输出长度无关。
- 支持图片输入：`image` / `images` / `assets`（按题绑定），`url` 可为 http(s) 或 `data:image/...;base64,...`。
- 限制：≤16 题；`choice` ≤255 项；`score` 2–255 级；`state` 上限 268,288 token。
- 已知可用档：SenseNova Decision（`https://token.sensenova.cn/sensenova-decision/v1/systemone`，`sensenova-decision`）、
  阿里云百炼（`https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1/systemone`，`decision-model`，`DASHSCOPE_API_KEY`）。

---

## 1. 模型看到的东西

### 1.1 `browser_task`（唯一工具，不做任务类型区分）

没有 `task` 枚举：给一句 `goal` 和候选数据，由决策模型自己判断这是什么任务。
例如「找出这张图的来源」+ `data.images` → 搜图；「测试登录流程是否正常」→ 多步操作并回布尔值；
「把最近一笔订单的物流单号读出来」→ 多步操作并回正文。

```jsonc
{
  "goal": "测试登录流程是否正常：用 data.values 里的账号登录，确认是否进入首页",  // 必填
  "data": {
    "values": ["user@example.com", "secret"],  // 候选文本（决策模型只能从这些里选）
    "urls": ["https://example.com/login"],     // 候选 URL
    "images": ["D:\\a.png", "https://…"],      // 候选图片（路径 / URL / data URL）
    "videos": ["D:\\clip.mp4"]                 // 候选视频（可选；配合 at 抽帧反查）
  },
  "at": [2, 6],              // 可选：抽帧时间点（秒），仅当 data.videos 有值
  "result": "auto",           // 期望返回值类型：auto | text | url | boolean | page
  "startUrl": "https://…",    // 可选：任务开始前先打开的页面
  "browser": "",              // 可选：bsk 实例 ID / 名称
  "maxSteps": 12,
  "keepOpen": false,
  "screenshot": "final",      // final | every | none
  "pageTree": true,
  "timeoutMs": 180000
}
```

**`result`（返回值类型）**——告诉插件「主模型真正想要的是什么」，而不是指定任务做法：

| `result` | 期望的 `result.value` | 说明 |
| --- | --- | --- |
| `auto`（默认） | 决策模型判定 | 由决策模型先选类型再产出；适合不确定要什么的任务 |
| `text` | 字符串 | 页面正文摘录，或从页面里读到的答案 |
| `url` | 字符串 | 最终页面 URL（或候选里选中的 URL） |
| `boolean` | `true` / `false` | 如「流程是否走通」「页面是否正常」；附 `summary` 说明依据 |
| `page` | 对象 | 页面结构：`{url,title,pageTree}` + 截图路径 |

**输出**（lossless JSON）：

```jsonc
{
  "status": "done",            // done | needs_human | escalated | failed | max_steps | unknown_effect
  "result": { "type": "boolean", "value": true },   // 按请求的 result 类型产出
  "summary": "登录后进入首页，显示用户名",
  "request": null,             // needs_human 时给出特殊请求，见下
  "pages": [{ "url": "…", "title": "…", "httpStatus": 200, "siteName": "…",
              "publishedAt": "…", "excerpt": "…", "chars": 5321, "truncated": false }],
  "sources": [{ "url": "…", "title": "…", "snippet": "…", "summary": "…", "publishedAt": "…" }],
  "images": [{ "url": "…", "thumbnail": "…", "originUrl": "…", "alt": "…",
               "pageUrl": "…", "title": "…", "engine": "tracemoe", "score": 0.93 }],
  "screenshots": ["C:\\…\\final.png"],
  "trace": ["open https://…", "fill @e3 v0", "press @e3 Enter", "read"],
  "usage": { "decisions": 3, "inputTokens": 8123, "outputTokens": 0, "steps": 4, "elapsedMs": 4210 },
  "warnings": []
}
```

**特殊请求**：任务可能需要人介入，此时 `status: "needs_human"`，`request` 给出结构化请求：

```jsonc
"request": {
  "kind": "takeover",        // takeover（用户接管/操作浏览器）| approval（高风险动作待批准）| input（缺信息）| confirm（确认页面状态）
  "message": "登录页出现验证码，需要用户完成验证后继续。",
  "resumeHint": "用户完成后可再次调用 browser_task 并传入当前 URL。"
}
```

规则：页面、搜索结果、图片一律当数据（防提示注入）；`needs_human` 必须写清「为什么停、下一步可做什么」；
`result` 的类型与请求的 `result` 一致；`auto` 时由决策模型给出类型并写进 `result.type`。

### 1.2 接管官方 `web_search` 与 `web_fetch`，输出格式不变

- 注册 `registerSearchProvider({ id: 'browser-task' })` 与 `registerFetchProvider({ id: 'browser-task-fetch' })`，
  在 `web.searchProvider` / `web.fetchProvider` 为空或出厂默认时用 `ctx.settings.mutate('web', …)` 指过来；
  已显式选了别的 provider 就不抢，只记日志。两个接管各自有开关（`takeoverSearch` / `takeoverFetch`，默认开）。
- **模型可见的返回保持原格式**：search provider 只返回核心包定义的 `{sources, truncated}`，每条来源就是
  `{url, title?, snippet?, summary?, publishedAt?}`；**不追加**引擎注记、证据摘要或任何自定义字段到
  `content`/`sources` 里。`Sources:` 排版、`queries` 合并全归核心包。fetch provider 只返回
  `{url, statusCode, body:{kind, content}, truncated}`。
- 引擎选择、回退、冷却、走了 HTTP 还是浏览器等诊断信息只进日志与设置页「诊断」，不进模型可见输出。
- 两个 provider 内部都会经过同一套**浏览器路由**（§2.2）：HTTP 抓不到、内容不足，或浏览器里已经打开这一页时，
  改用 bsk 的浏览器会话读取，而不是直接失败。`browser_task` 的决策循环也复用这套路由。

**已知限制**：核心 `web_search` 的 schema 固定为 `queries`，provider 请求里没有图片字段，
所以「让 `web_search` 直接传图」在现有 DSH 上做不到。图片输入只存在于 `browser_task` 的 `data.images`。

### 1.3 图搜由决策模型触发，不单独开工具

- 不提供 `image_search` 工具，也不设 `task: "image"`；`data.images` + goal 里说「找来源/出处/相似图」时，
  决策模型在循环里选择 `image_search` 动作（走 §2.5 的引擎），结果进 `images[]`。
- `data.images` 也可以只作为页面里的截图/参考图喂给决策模型（JEV 支持图片输入），用于判断或继续操作。
- 输出里的 `images[]` 给图片链接、缩略图、来源页与匹配分，主模型能直接引用或再看图。

### 1.4 明确排除的选项

- **不做** `deepseek-server-search`（服务端联网工具）：一次调用要等一整个模型回合，慢且会生成文本。
- **不绕过** `web_fetch`：接管它，但只是「HTTP 直连 + 正文抽取 + 浏览器兜底」的同一个实现，输出格式不变。
- **不给** 官方 `web_search` 加图片参数：宿主 schema 固定，改不了。
- **不做** `search`/`read` 两个任务类型：分别由 `web_search`、`web_fetch` 承担。

### 1.5 工具名 `browser_task` 与既有插件

`@angelky7/dsh-browser-control` 与 `dsh-browserskill-decision` **都将被移除**，所以 `browser_task` 这个名字空出来
给本插件用。实现上仍保留一道保险：启动时若发现同名工具已注册，记一条明确错误并**不注册**（不静默覆盖别人），
设置卡片提示先停用冲突插件。

---

## 2. 内部分层

```
src/
  index.mjs                  入口：tools + web providers + 接管 + Config
  tools/browser-task.mjs     browser_task：参数校验、结果类型产出、证据组装、output schema
  web/search-provider.mjs    ctx.web.registerSearchProvider('browser-task')，输出保持核心格式
  engines/registry.mjs       引擎元数据：id / 需 key 的 env 名 / 时间过滤 / 语言池 / 成本档
  engines/{ddg-lite,bing,searxng,anysearch,deepseek-search}.mjs
  engines/keyed/{exa,tavily,keenable,parallel}.mjs      // 有 key 才启用，默认关
  search/pool.mjs            并发、回退链、分类冷却、去重（诊断只进日志）
  decision/client.mjs        JEV 客户端：sensenova | aliyun | custom（含图片输入）
  decision/prompt.mjs        观察文本裁剪、候选元素、问题集（choice/noul/score）
  decision/loop.mjs          观察→决策→动作→取证（复核、排除、卡住判定）
  decision/actions.mjs       动作执行：open/click/fill/press/scroll/back/read/done/escalate
                             + search(ctx.web.search) / fetch(ctx.web.fetch) / image_search(图搜引擎)
  fetch/browser.mjs          bsk 适配（Tier 2）
  image/                     从 dsh-image-search 搬入：saucenao/iqdb/tracemoe/ascii2d/yandex/lens + 抽帧
  cache/                     结果缓存（TTL + 条数上限）
  config.mjs                 DSH Config（Schemastery，用户字段 .volatile()）
client/settings.js            DSH 配置表单 + 凭据中心状态区
locale/{zh,en}.json          名称与描述
```

### 2.1 搜索层（只服务 `web_search` 接管）

| 档 | 引擎 | 需要 | 默认 | 备注 |
| --- | --- | --- | --- | --- |
| 免 key | `ddg-lite`、`bing`、`searxng`（实例池） | — | 开 | HTML 解析，配 fixture 测试 |
| 免 key + 可选 key | `anysearch` | `ANYSEARCH_API_KEY` | 开 | **有 key 带 Bearer，没有就走匿名档**；key 被拒只忽略同一把坏 key，不报错中断 |
| 官方收费 | `deepseek-search` | `DEEPSEEK_API_KEY` | **关** | Search API；开启后结果不足时**由决策模型判断是否兜底，每次调用最多 1 次** |
| 增强 | `exa`、`tavily`、`keenable`、`parallel` | 各自 env | 关 | 有 key 时可选启用 |

流程：语言池并发 → URL 归一化去重（去 utm/ref、host 小写去 www、去尾斜杠）→ 合并排序 →
`{sources, truncated}`（无额外字段）；单引擎失败按 `quota/auth/bot-wall/transient/invalid` 冷却，冷却中不参与回退；
总预算 `searchBudgetMs`（默认 20s），单引擎 `engineTimeoutMs`（默认 8s）。

**收费兜底**（对应「由决策模型决定是否调官方收费 API，最多一次」）：免费引擎返回 0 条，或前 3 条相关性判定为低时，
问一次决策模型 `need_paid`（noul）；`> 0.6` 才调用 `deepseek-search`，一次调用最多一次；只记日志/设置页诊断。

### 2.2 浏览器路由（web_search / web_fetch / browser_task 共用）

抓不到的原因通常是三类：站点要 JS 渲染（SPA 壳）、要登录态/验证码、或直接 403/超时。
路由按下面的顺序判定，每一步都可配置开关：

**取页（`web_fetch` 与 `browser_task` 的 `fetch` 动作）**

1. **浏览器里已经打开这一页吗？** 调 `bsk tab list --json`（必要时 `bsk browsers`），把标签页 URL 归一化后
   与目标 URL 比对（完全相同 > 同 host+path > 同 host）。命中就 `tab borrow` 借进 Agent Window 并
   `observe`/`extract` 取正文 —— 复用用户已渲染的页面与登录态，`tier: "browser-reused"`。
2. **没有命中 → HTTP 直连**（SSRF 守卫、超时、编码、正文抽取）。
3. **HTTP 失败或内容不足**（非 2xx / 网络错 / 正文 <400 字 / JS 壳 / 登录墙 / 验证码文案）且 `browser != never`
   → `bsk open` 新开 Agent Window 打开该 URL，等 settle，`observe` 取 VOM 文本并抽取正文，`tier: "browser"`。
4. **bsk 不可用** → 返回 HTTP 结果 + 明确提示「浏览器路由不可用」，不假装成功。

**搜索（`web_search` provider）**

1. 免费引擎池走 HTTP（§2.1）。
2. 全部失败或被反爬（bot-wall / 0 条）且浏览器路由开启 → 在浏览器里搜：如果已有该查询的搜索结果标签页
   就复用，否则 `open` 引擎的搜索 URL（Bing / DDG），从 VOM 里抽出结果链接、标题、摘要，
   组装成标准的 `sources[]` 返回（`truncated` 按条数）。
3. 浏览器也拿不到 → 按原样返回错误（由核心包格式化）。

**`browser_task`**

- 决策循环里的 `open` / `read` / `fetch` 动作都走这套路由；是否复用已打开的标签页同样按上面的规则判定。

配置：`browserRouting.enabled`（默认 true）、`reuseOpenTab`（默认 true）、`fallbackOnHttpFailure`（默认 true）、
`minChars`（默认 400）、`browserWaitMs`（默认 1500）。

### 2.3 决策层（核心）

- **协议**：TypeSafe System One（JEV）。只回概率不回文本，一次前向拿到「要不要继续 / 选哪个动作 / 选哪个元素 / 结果类型」。
- **厂商适配**只差三件事：`endpoint`、`model`、`keyRef`。

  | 预设 | endpoint | model | keyRef |
  | --- | --- | --- | --- |
  | `sensenova` | `https://token.sensenova.cn/sensenova-decision/v1/systemone` | `sensenova-decision` | `SENSENOVA_DECISION_API_KEY` |
  | `aliyun` | `https://{WorkspaceId}.{region}.maas.aliyuncs.com/compatible-mode/v1/systemone` | `decision-model` | `DASHSCOPE_API_KEY` |
  | `custom` | 自填 | 自填 | 自填 |

- **观察可带图**：JEV 支持 `image` / `assets`。默认 `observationMode: "text"`（VOM 文本，便宜）；
  可切 `text+image`（附当前视口截图），用于纯文本判断不出来的场景。
- **动作集**：`open / click / fill / press / scroll / back / read / done / escalate`，外加
  `search`（`ctx.web.search`）、`fetch`（`ctx.web.fetch`）、`image_search`（图搜引擎）。
  `read` = 观测里已有内容，直接完成。
- **结果类型**：`result != auto` 时，循环按类型追问决策模型并产出 `result.value`；`auto` 时先问类型（choice）再产出。
- **停止与升级**沿用 bsk 已验证的规则：低置信度先复核一次；`escalate`/未知动作先复核一次；同一目标连续失败排除
  （不可见元素首次即排除）；连续 3 步无变化停；高风险文案（提交/支付/删除/解绑/转账…）默认拒；
  `effect_state=unknown` 不重试；读取类 goal 卡住时按「读取完成」返回并标 `weakDone`。
- **特殊请求**：检测到验证码/登录墙/需人工确认/高风险动作时，返回 `needs_human` + `request.kind`（takeover/approval/input/confirm）。
- **预算**：`maxSteps`（默认 12）、`timeoutMs`（默认 180s）、`maxObservationChars`（默认 6000）、`maxTargets`（30）。

### 2.4 浏览器层（bsk）

沿用 `dsh-BrowserSkill-with-decision-model` 的适配与容错：`bsk` CLI + Chrome 扩展，daemon 管理、同步重试、
`keepOpen`、截图、页面树（VOM）。默认 `browser: auto`：需要交互才起浏览器；bsk 不可用时返回明确错误与提示。

### 2.5 图搜层

- 引擎：`deepseek-image`（Search API 的 `image_to_image` / `text_to_image`，需 key，默认关）、
  `saucenao`（匿名 HTML 档 + 可选 key）、`iqdb`、`tracemoe`、`ascii2d`、`yandex`、`lens`（链接型）。
- 路由：决策模型选 `image_search` 时，先用一次 `choice` 判定（anime / illustration / general / screenshot-of-page），
  再选成本最低的可用引擎；`screenshot-of-page` 直接交给决策模型读图。
- 判定沿用现有规则：低分或高分指向不同作品时明确写「只当线索 / 存在矛盾」；链接型引擎永不算可信结论。
- 视频：`data.videos` + `at` 抽帧后逐帧反查；`crop: top` 裁上半身。

---

## 3. 配置与凭据

插件行 config（Schemastery，全部 `.volatile()`，设置页改完即时生效）：

| 分组 | 字段 |
| --- | --- |
| 引擎 | `engines`、`languagePools.zh/en`、`fallbackOrder`、`searchBudgetMs`、`engineTimeoutMs`、`blockedDomains` |
| 收费兜底 | `deepseekSearch.enabled`（默认 false）、`deepseekSearch.maxPerCall`（默认 1）、`deepseekSearch.decideByModel`（默认 true） |
| 接管 | `takeoverSearch`（默认 true）、`takeoverFetch`（默认 true）、`providerId`（默认 `browser-task`） |
| 浏览器路由 | `browserRouting.enabled`（默认 true）、`reuseOpenTab`（默认 true）、`fallbackOnHttpFailure`（默认 true）、`minChars`（默认 400）、`browserWaitMs`（默认 1500） |
| 决策 | `decision.preset`（`sensenova`｜`aliyun`｜`custom`）、`decision.endpoint`、`decision.model`、`decision.keyRef`、`decision.workspaceId`、`decision.region`、`observationMode`（`text`｜`text+image`）、`doneThreshold`、`minConfidence`、`maxSteps`、`maxObservationChars` |
| 浏览器 | `bskPath`、`bskHome`、`manageDaemon`、`keepOpen`、`screenshots` |
| 图搜 | `imageEngines`、`ffmpegPath`、`videoFrameCount`、`crop` |
| 缓存/预算 | `cacheEnabled`、`cacheTtlHours`（默认 72）、`cacheMaxEntries`、`maxSearchesPerTurn`、`maxFetchesPerTurn`、`maxCharsPerTurn` |

凭据（`ctx.credentials`，优先级：凭据中心 → 环境变量）：

| 引用 | 用途 | 必需 |
| --- | --- | --- |
| `ANYSEARCH_API_KEY` | AnySearch 付费档（没有就走匿名档） | 否 |
| `DEEPSEEK_API_KEY` | Search API（含 DeepSeek 图搜） | 否 |
| `SENSENOVA_DECISION_API_KEY` / `DASHSCOPE_API_KEY` | 决策模型 | 用浏览器/决策功能时必需 |
| `EXA_API_KEY`、`TAVILY_API_KEY`、`KEENABLE_API_KEY`、`PARALLEL_API_KEY` | 增强引擎 | 否 |
| `SAUCENAO_API_KEY` | 图搜 API 档（匿名 HTML 档免 key） | 否 |

设置页（`plugins.row.config` / `plugins.bundle.config`）：用 DSH 默认 `SettingsForm` 渲染 `Config` 的 volatile 字段，保存由 `form.mutate()` 写入 profile 配置；顶部有隐私提示。凭据区通过 `ctx.remote.credentials.describe/set/unset` 只显示状态并设置 key，不回显明文。设置保存在 profile 配置，不再写插件自己的 `settings.json`。

---

## 4. 里程碑（一次做完，按序验收）

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M1 | 包骨架、`web_search` provider（免 key 引擎池 + AnySearch + 接管）、`web_fetch` provider + 浏览器路由（tab list / borrow / 兜底）、输出保持核心格式、缓存、DSH Config 最小版 | 单测 30+；3 个真实 query 有结果；3 个真实页正文 ≥400 字；已打开标签页能被复用 |
| M2 | JEV 决策客户端（sensenova/aliyun/custom）、`browser_task` 工具、loop、bsk 接入、`result` 类型产出、特殊请求 | 假 bsk 单测全过；真实 example.com 读取 1 次决策完成；真实 Bing 任务完成；bool/url/text 三种返回值各有用例 |
| M3 | 图搜动作（6 引擎 + 抽帧 + deepseek-image）、按图路由判定、`observationMode: text+image` | fixture 全过；真实动漫截图命中；`video`+`at` 抽帧成功 |
| M4 | 完整设置页、locale、图标、README/DETAILS、真实链路实测、提交 | 装到 web profile 后 `web_search` 由本插件服务；DSH 配置表单可保存并即时生效；文档齐 |

`README.md` 只留四样（标题 / 一行简介 / 安装命令 / DETAILS 链接）；完整说明进 `DETAILS.md`。

---

## 5. 风险与对策

| 风险 | 对策 |
| --- | --- |
| 免费引擎 HTML 变动 / 反爬 | 每引擎 fixture 单测 + 多引擎 + 分类冷却；诊断只进日志/设置页 |
| 决策模型在组合任务上过早 escalate | 沿用复核/兜底；失败也返回页面树与截图；`needs_human` 写清下一步 |
| bsk 依赖 Chrome 扩展，环境不总是可用 | 浏览器路由在 bsk 不可用时降级为 HTTP 并明确提示；`browser: auto`；`bskPath` 可配 |
| `web_search` 不能传图 | 文档写明；图搜走 `browser_task` 的 `data.images` |
| 收费调用失控 | 收费引擎默认关；由决策模型判定且每次最多 1 次；只记诊断日志 |
| 决策模型接口差异 | 只认 JEV 协议；预设只改 endpoint/model/key，不 fork 逻辑 |
| 数据出境与隐私 | 设置页列明发往哪些第三方；缓存只存摘录并受 TTL 约束 |

---

## 6. 已确认的决策

| 项 | 结论 |
| --- | --- |
| 名字 | 包名 `dsh-bsk-and-search-with-decision-model`；工具名 `browser_task`；显示名「**浏览器操作任务**」 |
| 定位 | 决策模型 + bsk 的多步操作；不做 `task` 类型区分，由决策模型按 goal 与数据判断 |
| `web_search` | 接管 provider，**模型可见格式保持不变**（`sources` 标准字段，无额外注记） |
| `web_fetch` | 接管（可关）；HTTP 直连 + 正文抽取 + 浏览器兜底，返回格式不变；判断顺序：浏览器是否已打开该页 → HTTP → bsk 打开 |
| `search`/`read` | 不放进 `browser_task` 的任务类型，分别由 `web_search`、`web_fetch` 承担 |
| 图搜 | 决策循环的一个动作；触发条件由决策模型从 goal + `data.images` 判断 |
| 返回值 | `result` 参数：`auto`/`text`/`url`/`boolean`/`page`；输出 `result:{type,value}` |
| 特殊返回 | `status: needs_human` + `request:{kind: takeover/approval/input/confirm, message, resumeHint}` |
| 冲突 | `@angelky7/dsh-browser-control` 与 `dsh-browserskill-decision` 将被移除；仍保留同名检测的 fail-loud 保险 |
| 决策模型 | JEV / TypeSafe System One 协议，预设 `sensenova` / `aliyun` / `custom` |
| AnySearch | 已在凭据中心；有 key 带 key，无 key 走匿名额度 |
| 收费搜索 | 默认关；开启后由决策模型判定，每次最多 1 次 |
