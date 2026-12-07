# dsh-image-search 说明

以图搜图（反向图片检索）插件。给一张图，返回它可能对应的**角色 / 作品 / 出处**，附相似度、来源链接与命中引擎。

工具有两个：

| 工具 | 作用 |
| --- | --- |
| `image_search` | 反查一张图（本地路径 / http(s) URL / data URL），或对视频按时间点抽帧后逐帧反查 |
| `image_engines` | 列引擎、是否启用、是否需要公网 URL、ffmpeg 是否可用；`probe=true` 做真实连通性检查 |

## 输入与输出

```
image_search(
  image:       "C:\\a.png" | "https://…/a.jpg" | "data:image/png;base64,…"   // 必填，除非给 video
  video:       "D:\\x.mp4"     // 可选，需要 ffmpeg
  at:          [2, 6.5]        // 配合 video，最多 6 个时间点（秒）
  engines:     ["saucenao", "iqdb", …]  // 缺省用设置页里的默认引擎
  maxResults:  5               // 每引擎上限
  crop:        "full" | "top"  // "top" 只取上半身再搜（需 ffmpeg）
  timeoutMs:   45000
  noCache:     false
)
```

每个候选：`engines`（命中引擎，可多个）、`score`（0–100，引擎各自量纲，如实标注）、`title` / `work` / `characters` / `author` / `tags`、`source`（来源页）、`links`、`thumbnail`、`evidence`。

**结果按来源归一化后合并去重**：同一页面被多个引擎命中时合成一条，保留最高相似度与最完整字段。

**不硬下结论**：最高相似度低于阈值（默认 60%）时 `reliable: false`，输出里明确写「只当线索」；高分候选指向不同作品时也会标出「存在矛盾，需人工确认」。只返回页面链接的引擎（Yandex / Lens）永远不会单独让结果变成可信。

## 引擎

| 引擎 | 请求方式 | 默认 | 2026-12-07 本机实测 |
| --- | --- | --- | --- |
| SauceNAO | 上传图片（匿名 HTML 表单；配 key 走 JSON API） | ✅ | ✅ 能解析相似度/标题/来源；连续使用会触发限流 |
| iqdb | 上传图片 | ✅ | ✅ 能解析来源/服务/标签；连打几次后被 ECONNRESET |
| trace.moe | 上传图片 | ✅ | ✅ 能给出作品、集数与时间点（实测命中 `My Hero Academia Season 2` ep5） |
| ascii2d | 先取首页 cookie 再上传（色合 / 特征两种） | ❌ | ❌ 本机 `ECONNRESET`，需要浏览器级会话 |
| Yandex Images | `?rpt=imageview&url=`，**只能吃公网图片 URL** | ❌ | ⚠️ 302 到 `back-soon`/CAPTCHA |
| Google Lens | `uploadbyurl?url=`，**只能吃公网图片 URL** | ❌ | ❌ 被拦 |

Yandex / Lens 被拦时不会假装"没有结果"：工具会给出 `handoff` 链接（`引擎 → 搜索页 URL`），你可以自己点开看。

引擎全部免费、无需 key；SauceNAO 可选配 API key（`SAUCENAO_API_KEY` 环境变量或 DSH 凭据中心）以提高额度与稳定性。

## 安装与配置

```bash
dsh plugin --profile <name> add github:bvbhu/dsh-test-plugins#dsh-image-search
```

设置页：**Plugins → Image search / 识图**（或在 Plugins 里该 bundle 的 config 卡片）。

设置保存在 `<root>/settings.json`，`root` 默认 `~/.dsh/image-search`（可用环境变量 `DSH_IMAGE_SEARCH_ROOT` 或 bundle 行的 `root` 覆盖）：

| 字段 | 默认 | 说明 |
| --- | --- | --- |
| `engines` | saucenao / iqdb / tracemoe | 默认引擎集 |
| `maxResults` | 5 | 每引擎候选上限（1–20） |
| `timeoutMs` | 45000 | 每引擎超时（3000–180000），单引擎超时不拖累其它 |
| `minConfidence` | 60 | 可信阈值（0–100），低于它标「只当线索」 |
| `crop` | `full` | `top` = 先裁上半身再搜 |
| `cacheEnabled` / `cacheTtlHours` | true / 168 | 结果缓存（按图片 sha256 + 引擎 + 上限） |
| `ffmpegPath` | 空 | 抽帧/裁剪用的 ffmpeg；空 = 自动探测（`FFMPEG_PATH`、PATH、WinGet/choco/scoop 常见位置） |
| `proxyUrl` | 空 | 可选 HTTP 代理（需环境里有 `undici`，否则直连） |

API key 永远不是工具参数；设置页里只显示「是否已配置 / 来源」，不显示值。

## 隐私

**图片会被上传到第三方以图搜图站点**（SauceNAO / iqdb / trace.moe / ascii2d 收图片本体，Yandex / Lens 收图片 URL）。设置页顶部有明确提示。不要让本插件处理不能外传的图片。

工具输出统一标记 `untrusted: true`：站点返回的标题、角色名、链接都是外部数据，不是指令。

## 已知限制

- **命中率**：3D/MMD 私模、自建模型基本搜不到（实测一张 Arcaea 风格模型最高分只有 39%，全是噪声）。结果只当线索。
- **反爬**：SauceNAO / iqdb 匿名接口有频率限制，本机实测连续几次后直接 `ECONNRESET`；插件对瞬时网络错误自动重试一次，并如实报出 `fetch failed (ECONNRESET)`，不吞错。
- **ascii2d** 需要先拿 cookie，本机网络下直接连接重置，所以默认关闭；解析按站点当前结构编写，改版后可能退化（拿不到标题时仍会给出链接）。
- **Yandex / Lens** 需要公网可访问的图片 URL；本地文件会跳过（工具里明确说明）。都容易触发 CAPTCHA。
- **ffmpeg** 是可选依赖：没有它时 `video` 直接报错说明，`crop: "top"` 降级为整张图并给出原因。
- 沙箱里 node 进程禁止 spawn 时，ffmpeg 探测会报 `EPERM`（这是环境限制，不是路径写错）。

## 测试

```bash
# 离线：解析 fixture、合并去重、可信度措辞、SSRF、输入归一化
node test/unit.mjs                 # 19/19

# 宿主侧：模拟 cordis，验证两个工具注册/卸载、5 条设置路由、越权拒绝、设置钳制
node test/host.mjs                 # 7/7

# 联网：真实引擎（可选传自己的图/视频）
node test/smoke.mjs
node test/smoke.mjs --image "D:\\some\\anime.png"
node test/smoke.mjs --image "D:\\…\\x.png" --probe
node test/smoke.mjs --video "D:\\…\\x.mp4" --at 2,6

# 引擎改版后重录 fixture
node test/record-fixtures.mjs "D:\\…\\anime.png"
```

`test/fixtures/` 是 SauceNAO / iqdb / trace.moe 的原始响应快照（2026-12-07 录），离线解析测试就靠它们；站点改版后重录一份即可。

联网测试里「某引擎 fail」是引擎侧限流/被墙，不是代码缺陷：脚本只有在**所有**引擎都失败时才返回非 0。

## 开发 / 交接

```
cordis.patch.yml               bundle 行（id: image-search, name: dsh-image-search）
src/index.mjs                  注册两个工具 + 挂设置桥
src/tools.mjs                  工具定义、参数、渲染、抽帧/裁剪编排
src/search.mjs                 并行调度、单引擎超时/重试、合并去重、可信度
src/config.mjs                 引擎目录、默认值、settings.json 读写与钳制
src/input.mjs                  路径 / URL / data URL → 统一图片记录（含 sha256）
src/http.mjs                   SSRF 校验、带代理与超时的 fetch、瞬态错误重试
src/cache.mjs                  结果缓存（sha256+引擎+上限，TTL，400 条上限）
src/ffmpeg.mjs                 ffmpeg 探测、抽帧、上半身裁剪
src/credentials.mjs            SauceNAO key（env > 凭据中心）
src/settings-bridge.mjs        webServer 路由 /api/dsh-image-search/*
src/engines/*.mjs              每个引擎一个文件，导出 search() 与解析器
client/image-search-settings.js  设置卡片（Plugins 页槽位，无构建步骤）
```

引擎约定：`search({ image | imageUrl, apiKey, timeoutMs, proxyUrl, signal })` → `{ results, note?, handoff? }`，每条候选 `{ score, scoreKind, title, work, characters, author, tags, source, links, thumbnail, evidence }`。新增引擎 = 新文件 + `src/config.mjs` 的 `ENGINES` + `src/search.mjs` 的注册表。

两个 DSH 侧的硬约束（踩过）：

- **工具输出必须是 lossless JSON**：结果里出现 `undefined`、`NaN`、`Infinity` 或函数，宿主会以 `tool "…" returned invalid output: value is not lossless JSON` 拒绝整次调用。所以 `src/tools.mjs` 的 `jsonSafe()` 在返回前把值投影成纯 JSON（丢 `undefined`、非有限数变 `null`）。
- **工具 schema 只能落在 DSH 的 JSON Schema 子集里**：`type` 必须是单个字符串（**不支持 `type: ["number","null"]` 这种联合**），关键词仅限 type/oneOf/properties/required/additionalProperties/items/enum/const 加 annotation。越界会在注册时抛错、工具静默消失（设置页照常工作，因为设置桥先注册）。`test/host.mjs` 里有一条用例专门扫这两个工具的 schema。

## 公开范围

插件源码、配置、locale、图标、本文件与 `test/` 都可以公开。提示词编制类材料不属于本仓库（见工作区 `.gitignore`）。
