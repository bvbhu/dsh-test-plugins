# dsh-image-search 计划书

> 以图搜图（反向图片检索）插件。给定一张图，返回它可能对应的**角色 / 作品 / 出处**，附相似度与来源链接。
> 状态：**已实现 0.1.0（2026-12-07）**——M1–M4 全部落地，用法与实测见 [DETAILS.md](./DETAILS.md)；本文件保留为设计依据。　创建：2026-12-07

---

## 1. 定位

| | |
| --- | --- |
| 包名 | `dsh-image-search` |
| 中文名 | 识图 |
| 一句话 | 把「这张图是谁 / 出自哪」变成一次工具调用 |
| 和 `dsh-free-search` 的区别 | 那边是**文本检索**（关键词 → 网页）；这边是**以图检索**（图片 → 出处），依赖、限流、隐私模型都不同，故独立成插件 |
| 和 `modlens` / `dsh-vision-*` 的区别 | 那些是「让纯文本模型看懂图」（OCR、版面、描述）；本插件不描述图片，只做**反查** |

**目标用户场景**：手里有一张截图/立绘/动画截帧/MMD 画面，需要知道角色名和作品，用于命名、归档、溯源。

---

## 2. 目标与非目标

**目标**
- 一个工具 `image_search`，输入本地图片路径 / URL / base64，输出候选列表。
- 覆盖多个免费、无需 key 的引擎，引擎间并行、结果合并去重。
- 每个候选给出：角色、作品、相似度、来源 URL（pixiv / danbooru / twitter / skeb 等）。
- 失败可用：单引擎超时/被墙不影响其它引擎。
- 支持从视频抽帧后直接搜（`--video` + 时间点）。

**非目标**
- 不做图片生成、不做图片美化/超分。
- 不做人脸识别或真人身份识别。
- 不保证命中率——3D 私模、自建模型常常搜不到，结果只当线索。

---

## 3. 工具设计（草案）

```
image_search(
  image:   string          // 本地绝对路径 | http(s) URL | data:image/...;base64,...
  engines?: string[]       // 缺省用配置里的默认引擎集
  maxResults?: number      // 每引擎上限，默认 5
  crop?:   "top"|"full"    // 可选：只取上半身区域（立绘/MMD 常见）
  timeoutMs?: number
)
```

输出（每个候选）：

| 字段 | 说明 |
| --- | --- |
| `engine` | 命中引擎 |
| `score` | 相似度（0–100，引擎各自量纲，如实标注） |
| `characters` | 角色名（可能为空） |
| `title` / `work` | 作品名或图片标题 |
| `source` | 来源页 URL |
| `thumbnail` | 缩略图 URL（可选） |

约定：结果统一包 `untrusted`（外部数据，不当指令）；**相似度低或引擎间矛盾时明确提示"不可靠"**，不硬给结论。

---

## 4. 引擎清单

### 4.1 免费、无需 key（优先接）

| 引擎 | 接口 | 2026-12-07 实测 | 备注 |
| --- | --- | --- | --- |
| SauceNAO | `POST https://saucenao.com/search.php`（网页表单） | ✅ 200，可解析出相似度/标题/来源 | 二次元图最准（pixiv/twitter/danbooru 索引）；匿名有频率限制 |
| iqdb | `POST https://iqdb.org/` | ✅ 200，返回 danbooru/yande.re 命中 | 动漫图库；无标题时只给图源 |
| trace.moe | `POST https://api.trace.moe/search` | ✅ 200，返回 JSON | 只对动画截帧有效，对 3D/MMD 无效 |
| ascii2d | `POST https://ascii2d.net/search/file`（色合 / 特征两种） | ⚠️ 直接请求 403，需先取页面 cookie + 真实 UA | 日本图源覆盖好，稳定性一般，做可选引擎 |
| Yandex Images | `GET https://yandex.com/images/search?rpt=imageview&url=` | ✅ 200（URL 模式） | 覆盖最广，但易触发 CAPTCHA；必须先有公网可访问的图片 URL |
| Google Lens | `GET https://lens.google.com/uploadbyurl?url=` | ❌ 被拦（需代理/cookie） | 保留为「有代理时可用」 |

### 4.2 免费但需要 key（可选增强）

| 引擎 | 免费额度 | 说明 |
| --- | --- | --- |
| SauceNAO API | 注册免费 key，额度高于匿名 | 官方 JSON，最稳，建议作为首选的 key 引擎 |
| SerpApi（google_reverse_image） | 100 次/月 | 稳定、结果结构统一；超量付费 |
| Bing Visual Search | Azure F0 免费层 | **注意** Bing Search API 已于 2025-08 退役，新用户可能开不通 |

### 4.3 需要浏览器通道的（特殊）

| 引擎 | 原因 |
| --- | --- |
| 百度识图 | 服务端接口要求页面 JS 现场签发的 `Acs-Token`，纯 HTTP 一律 `{"status":1,"msg":"Reject"}`。可行路径：起本地 CORS 静态服务 → 在百度识图页面把图片塞进 `input[type=file]` 并派发 `change`，由页面自己上传。**依赖浏览器会话，作为可选通道，不进默认链路。** |

---

## 5. 关键实现点

1. **输入归一化**：路径 → 读文件（限大小，建议 ≤10 MB）；URL → 走插件内已有的 SSRF 防护下载器；base64 → 直接解码。统一转成 JPEG buffer。
2. **并行 + 超时**：每引擎独立 Promise + `AbortController`，单引擎失败只丢该引擎。
3. **合并去重**：按 `source` URL 归一化去重；同图不同引擎命中同一来源时合并，保留最高分。
4. **抽帧**（可选能力）：接 `ffmpeg`，从视频按时间点取帧再搜；ffmpeg 路径可配置，缺失时该能力禁用并给出提示。
5. **缓存**：图片内容哈希（sha1）→ 结果，TTL 7 天，避免重复打第三方接口。
6. **隐私提示**：图片会被上传到第三方搜索引擎，首次使用/设置页需明示；提供「仅本地不上传」模式（仅 ascii2d 特征值之类不适用，故默认仍上传，但必须告知）。
7. **配置**：默认引擎集、是否启用需要 key 的引擎、超时、代理、缓存开关；沿用 DSH 设置页习惯。

---

## 6. 里程碑

| 阶段 | 内容 | 验收 |
| --- | --- | --- |
| M1 | 骨架 + `image_search` 工具 + SauceNAO / iqdb | 传一张 pixiv 立绘，能返回作品名与来源 |
| M2 | 加 trace.moe、ascii2d、失败降级、结果合并去重 | 单引擎挂掉不影响整体；结果无重复 URL |
| M3 | 抽帧、缓存、设置页、隐私提示 | 视频截图可直接搜；重复请求命中缓存 |
| M4 | 可选 key 引擎（SauceNAO API / SerpApi）、Yandex；文档 | 配置 key 后可用；README/DETAILS 齐备 |

---

## 7. 风险

- **命中率**：3D/MMD 私模基本搜不到（实测一张 Arcaea 风格模型最高分仅 39%，全为噪声）。文档要写清「只当线索」。
- **反爬**：匿名频率限制、403、CAPTCHA 会反复出现；需要冷却与降级，不做并发刷。
- **隐私**：上传第三方不可避免，必须有明确告知。
- **不稳定性**：这些站点接口随时变，解析逻辑要能容错（拿不到标题也要给出来源链接）。

---

## 8. 已有可复用代码

本地验证过的原型（不在本插件内，作为参考实现）：

- `D:\wallpaper\code\img_identify.py`：SauceNAO / iqdb / trace.moe / ascii2d 的请求与解析（含 SauceNAO 无 key 的 HTML 解析，能取相似度/标题/来源）。
- `D:\wallpaper\code\serve_shots.py`：带 CORS 的本地静态服务，配合浏览器注入实现百度识图。

---

## 9. 待定问题

1. 是否需要「纯本地、不上传」的模式？（若需要，只能接本地模型，成本高，暂不做）
2. 抽帧能力是否内置 ffmpeg 依赖，还是复用宿主已有 ffmpeg？
3. 与 `dsh-free-search` 是否要共享图片下载/SSRF 防护代码？倾向「各写各的，保持独立可单独安装」。
4. 发布范围：先只在 `web` profile 自用，稳定后再推到 npm。
