/**
 * Browser half of dsh-bsk-and-search-with-decision-model: the settings page.
 *
 * A tabbed DSH configuration form over the Host entry `browser-task`, modeled on
 * dsh-free-search's settings surface: overview stats, top-level tabs, grouped
 * cards, sticky save bar, and a credential-center panel. Values still come from
 * `ctx.configForms.get('browser-task')` and are written with `form.mutate(...)`;
 * this plugin owns no settings file and exposes no custom settings HTTP route.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bsk-and-search-with-decision-model',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useSyncExternalStore } = React

    const ENTRY_ID = 'browser-task'
    const ROW_KEY = 'dsh-bsk-and-search-with-decision-model#browser-task'
    const BUNDLE_KEY = 'dsh-bsk-and-search-with-decision-model'
    const STYLE_ID = 'dshbt-settings-style'
    const zh = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase().startsWith('zh')

    const L = zh
      ? {
          title: '基于决策模型的浏览器控制与搜索',
          summary: '决策模型 + BrowserSkill 多步操作；接管 web_search / web_fetch。',
          hint: '这些设置保存在 DSH 的 profile 配置中，保存后立即生效。API Key 等凭据请在 DSH 凭据中心管理，不要写进设置。',
          privacy: '页面正文、截图与图片会发往你启用的搜索引擎、决策模型接口与图搜站点；不要处理不能外传的数据。',
          tabsLabel: '设置分区',
          tabSearch: '搜索引擎',
          tabFetch: '抓取路由',
          tabDecision: '决策模型',
          tabBrowser: '浏览器',
          tabImage: '图搜',
          tabCache: '缓存与凭据',
          search: '搜索引擎（web_search）',
          searchHint: '选择 web_search 并发使用的引擎，并设置回退顺序和预算。',
          fetch: '抓取与浏览器路由',
          fetchHint: 'web_fetch 先走 HTTP；失败或正文不足时可改用浏览器。',
          decision: '决策模型（JEV / TypeSafe System One）',
          decisionHint: 'browser_task 的每一步选择都由这个决策接口给出。',
          browser: '浏览器（bsk）',
          browserHint: 'BrowserSkill CLI 与浏览器扩展需要单独安装；这里只配置调用方式。',
          image: '以图搜图',
          imageHint: '给 browser_task 提供图片时，可按图搜来源。',
          cache: '缓存与预算',
          cacheHint: '缓存搜索结果/图搜结果，并限制单轮调用量。',
          overviewEngines: '搜索引擎',
          overviewDecision: '决策模型',
          overviewFetch: '抓取路由',
          overviewCache: '缓存',
          overviewJump: '点击切换',
          hoursShort: '小时',
          enabledEngines: '已启用',
          defaultModel: '预设默认',
          on: '已启用',
          off: '已关闭',
          takeoverOn: '自动接管',
          takeoverOff: '不接管',
          engines: '启用的搜索引擎',
          enginesHint: '并发启用所选引擎；失败时按回退顺序重试。',
          fallbackOrder: '回退顺序（逗号分隔）',
          fallbackOrderHint: '引擎失败时按此顺序回退。',
          searchBudgetMs: '搜索总预算（毫秒）',
          searchBudgetMsHint: '单次 web_search 的总时间预算。',
          engineTimeoutMs: '单引擎超时（毫秒）',
          engineTimeoutMsHint: '单个引擎的超时时间。',
          blockedDomains: '屏蔽域名（逗号分隔）',
          blockedDomainsHint: '结果中排除这些域名。',
          deepseekSearch: 'DeepSeek 官方搜索（收费）',
          deepseekEnabled: '启用为兜底',
          deepseekEnabledHint: '免费结果不足时，由决策模型判断是否调用收费 API。',
          deepseekMaxPerCall: '每次最多调用次数',
          deepseekMaxPerCallHint: '每次 web_search 最多调用收费 API 的次数。',
          deepseekDecideByModel: '由决策模型判断是否兜底',
          deepseekDecideByModelHint: '关闭后只要启用就会直接兜底。',
          takeoverSearch: '接管 web_search',
          takeoverSearchHint: 'profile 没有显式选择其他 provider 时自动接管。',
          takeoverFetch: '接管 web_fetch',
          takeoverFetchHint: 'profile 没有显式选择其他 provider 时自动接管。',
          browserRouting: '浏览器路由',
          routingEnabled: '启用浏览器路由',
          routingEnabledHint: 'HTTP 抓取失败或正文太短时改用浏览器。',
          reuseOpenTab: '浏览器已打开该页时直接复用',
          reuseOpenTabHint: '如果浏览器里已经打开该 URL，直接复用标签页。',
          fallbackOnHttpFailure: 'HTTP 失败或正文不足时改用浏览器',
          fallbackOnHttpFailureHint: '关闭后只用 HTTP，不再启动浏览器。',
          minChars: '正文最少字数',
          minCharsHint: '正文少于这个字数时视为抓取不足。',
          browserWaitMs: '浏览器等待时间（毫秒）',
          browserWaitMsHint: '浏览器打开页面后额外等待的时间。',
          maxCharsPerPage: '单页最大字符数',
          maxCharsPerPageHint: '单页返回正文的上限。',
          preset: '预设',
          presetHint: '选择决策接口的预设端点。',
          endpoint: 'Endpoint（留空用预设默认）',
          endpointHint: '留空时使用预设的 endpoint。',
          model: '模型名（留空用预设默认）',
          modelHint: '留空时使用预设的模型。',
          keyRef: '凭据引用（留空用预设默认）',
          keyRefHint: '凭据中心里的引用名；留空时使用预设值。',
          workspaceId: '阿里云 WorkspaceId',
          workspaceIdHint: '仅阿里云预设需要。',
          region: '阿里云地域',
          regionHint: '仅阿里云预设需要。',
          timeoutMs: '决策请求超时（毫秒）',
          timeoutMsHint: '单次决策请求的超时。',
          observationMode: '观察模式',
          observationModeHint: 'text 只发送页面树；text+image 额外发送视口截图。',
          doneThreshold: '完成阈值',
          doneThresholdHint: '决策模型判断任务完成的概率阈值。',
          minConfidence: '最低置信度',
          minConfidenceHint: '低于这个置信度的动作会先复核。',
          bskPath: 'bsk 路径',
          bskPathHint: 'bsk 可执行文件路径；留空使用 PATH 中的 bsk。',
          bskHome: 'BSK_HOME（留空用默认）',
          bskHomeHint: 'BrowserSkill 的 BSK_HOME 目录。',
          manageDaemon: '自动启动 bsk daemon',
          manageDaemonHint: 'daemon 未运行时自动启动。',
          keepOpen: '任务结束后保持会话打开',
          keepOpenHint: '方便手动检查；关闭时任务结束即释放。',
          screenshots: '截图模式',
          screenshotsHint: 'final 只在结束时截图；every 每步截图；none 不截图。',
          pageTree: '返回页面树',
          pageTreeHint: '结果中附带页面树文本。',
          maxSteps: '最大步数',
          maxStepsHint: '单次 browser_task 的最大步数。',
          maxDurationMs: '最长运行时间（毫秒）',
          maxDurationMsHint: '单次 browser_task 的最长运行时间。',
          maxObservationChars: '单步观察最大字符数',
          maxObservationCharsHint: '每步发送给决策模型的观察文本上限。',
          maxFinalChars: '最终结果最大字符数',
          maxFinalCharsHint: '最终结果文本的上限。',
          maxTargets: '单步最多交互目标',
          maxTargetsHint: '观察中保留的可交互元素数量。',
          maxValues: '候选值上限',
          maxValuesHint: 'data.values 最多接受的候选文本数量。',
          allowRiskyActions: '允许高风险操作',
          allowRiskyActionsHint: '默认拒绝提交/支付/删除等高风险动作。',
          rpcTimeoutMs: 'RPC 超时（毫秒）',
          rpcTimeoutMsHint: 'BrowserSkill RPC 的超时。',
          sessionStartTimeoutMs: '会话启动超时（毫秒）',
          sessionStartTimeoutMsHint: '启动 bsk 会话的超时。',
          daemonReadyTimeoutMs: 'daemon 启动超时（毫秒）',
          daemonReadyTimeoutMsHint: '等待 bsk daemon 就绪的超时。',
          browserId: '浏览器实例 ID（留空用默认）',
          browserIdHint: '多浏览器实例时指定使用哪一个。',
          imageEngines: '图搜引擎',
          imageEnginesHint: '默认启用 SauceNAO、iqdb、trace.moe。',
          imageMaxResults: '最多结果数',
          imageMaxResultsHint: '每个图搜引擎返回的结果上限。',
          imageTimeoutMs: '图搜超时（毫秒）',
          imageTimeoutMsHint: '单次图搜请求的超时。',
          imageMinConfidence: '最低匹配度',
          imageMinConfidenceHint: '低于这个匹配度的结果会被过滤。',
          imageCrop: '裁剪模式',
          imageCropHint: 'full 保留整图；top 只取上半身。',
          ffmpegPath: 'ffmpeg 路径（留空自动探测）',
          ffmpegPathHint: '视频抽帧需要 ffmpeg。',
          proxyUrl: '代理 URL（留空不使用）',
          proxyUrlHint: '图搜请求使用的代理。',
          cacheEnabled: '启用缓存',
          cacheEnabledHint: '缓存搜索结果与图搜结果。',
          cacheTtlHours: '缓存有效期（小时）',
          cacheTtlHoursHint: '过期后重新请求。',
          cacheMaxEntries: '缓存条目上限',
          cacheMaxEntriesHint: '超过后淘汰旧条目。',
          maxSearchesPerTurn: '每轮 web_search 上限（0 不限）',
          maxSearchesPerTurnHint: '单轮对话最多调用次数。',
          maxFetchesPerTurn: '每轮 web_fetch 上限（0 不限）',
          maxFetchesPerTurnHint: '单轮对话最多调用次数。',
          maxCharsPerTurn: '每轮抓取字符上限（0 不限）',
          maxCharsPerTurnHint: '单轮对话累计返回字符上限。',
          save: '保存',
          saving: '保存中…',
          saved: '已保存',
          unsaved: '未保存',
          discard: '撤销',
          footerHint: '保存到 DSH profile 配置',
          loading: '正在读取设置…',
          unavailable: '设置暂不可用',
          readOnly: '当前配置为只读',
          saveFailed: '保存失败，请检查填写内容',
          overridden: '已覆盖',
          reset: '恢复默认',
          invalidNumber: '请输入数字',
          selectAll: '全选',
          clearAll: '清空',
          replaceKey: '输入新 Key 替换',
          pasteKey: '粘贴 Key',
          credentials: '凭据中心',
          credentialsHint: 'API Key 由 DSH 凭据中心管理（引用名即环境变量名）。已配置的只显示状态，不回显明文。',
          credSearch: '搜索',
          credDecision: '决策',
          credImage: '图搜',
          configured: '已配置',
          notConfigured: '未配置',
          saveKey: '保存 Key',
          clearKey: '清除',
          credentialSaved: '凭据已保存',
          credentialCleared: '凭据已清除',
          credentialUnsupported: '当前版本不支持从页面清除凭据',
        }
      : {
          title: 'Browser control and search with a decision model',
          summary: 'Decision-model + BrowserSkill multi-step tasks; takes over web_search / web_fetch.',
          hint: 'These settings live in the DSH profile configuration and take effect immediately after saving. API keys and other credentials belong in the DSH credential center, not here.',
          privacy: 'Page text, screenshots and images are sent to the search engines, decision endpoint and image-search sites you enable.',
          tabsLabel: 'Settings sections',
          tabSearch: 'Search',
          tabFetch: 'Fetch',
          tabDecision: 'Decision',
          tabBrowser: 'Browser',
          tabImage: 'Image search',
          tabCache: 'Cache & keys',
          search: 'Search engines (web_search)',
          searchHint: 'Choose the engines web_search runs and set fallback order and budgets.',
          fetch: 'Fetch and browser routing',
          fetchHint: 'web_fetch tries HTTP first; the browser is a fallback for failed or short pages.',
          decision: 'Decision model (JEV / TypeSafe System One)',
          decisionHint: 'Every browser_task step is chosen by this decision endpoint.',
          browser: 'Browser (bsk)',
          browserHint: 'The BrowserSkill CLI and browser extension are installed separately; this page only configures how they are called.',
          image: 'Image search',
          imageHint: 'When browser_task receives images, it can look up their sources.',
          cache: 'Cache and budgets',
          cacheHint: 'Cache search/image results and limit per-turn usage.',
          overviewEngines: 'Search engines',
          overviewDecision: 'Decision model',
          overviewFetch: 'Fetch routing',
          overviewCache: 'Cache',
          overviewJump: 'Click to switch',
          hoursShort: 'h',
          enabledEngines: 'enabled',
          defaultModel: 'preset default',
          on: 'On',
          off: 'Off',
          takeoverOn: 'Auto takeover',
          takeoverOff: 'No takeover',
          engines: 'Enabled engines',
          enginesHint: 'Selected engines run in parallel; failures follow the fallback order.',
          fallbackOrder: 'Fallback order (comma separated)',
          fallbackOrderHint: 'Engines are retried in this order.',
          searchBudgetMs: 'Total search budget (ms)',
          searchBudgetMsHint: 'Time budget for one web_search call.',
          engineTimeoutMs: 'Per-engine timeout (ms)',
          engineTimeoutMsHint: 'Timeout for one engine.',
          blockedDomains: 'Blocked domains (comma separated)',
          blockedDomainsHint: 'Results from these domains are excluded.',
          deepseekSearch: 'DeepSeek Search API (paid)',
          deepseekEnabled: 'Enable as fallback',
          deepseekEnabledHint: 'When free results are thin, the decision model decides whether to pay for the API.',
          deepseekMaxPerCall: 'Maximum calls per search',
          deepseekMaxPerCallHint: 'Cap on paid calls for one web_search.',
          deepseekDecideByModel: 'Let the decision model decide',
          deepseekDecideByModelHint: 'When off, enabling the fallback always calls the paid API.',
          takeoverSearch: 'Take over web_search',
          takeoverSearchHint: 'Takes over when the profile has no explicit provider choice.',
          takeoverFetch: 'Take over web_fetch',
          takeoverFetchHint: 'Takes over when the profile has no explicit provider choice.',
          browserRouting: 'Browser routing',
          routingEnabled: 'Enable browser routing',
          routingEnabledHint: 'Use the browser when HTTP fails or the page is too short.',
          reuseOpenTab: 'Reuse an already-open tab',
          reuseOpenTabHint: 'Reuse the tab if the URL is already open in the browser.',
          fallbackOnHttpFailure: 'Use the browser when HTTP fails or text is short',
          fallbackOnHttpFailureHint: 'When off, only HTTP is used.',
          minChars: 'Minimum text length',
          minCharsHint: 'Pages shorter than this count as a failed extraction.',
          browserWaitMs: 'Extra browser wait (ms)',
          browserWaitMsHint: 'Wait after the browser reaches the page.',
          maxCharsPerPage: 'Maximum characters per page',
          maxCharsPerPageHint: 'Upper bound on returned page text.',
          preset: 'Preset',
          presetHint: 'Choose the decision endpoint preset.',
          endpoint: 'Endpoint (empty = preset default)',
          endpointHint: 'Empty uses the preset endpoint.',
          model: 'Model (empty = preset default)',
          modelHint: 'Empty uses the preset model.',
          keyRef: 'Credential reference (empty = preset default)',
          keyRefHint: 'Credential center reference; empty uses the preset value.',
          workspaceId: 'Aliyun WorkspaceId',
          workspaceIdHint: 'Aliyun preset only.',
          region: 'Aliyun region',
          regionHint: 'Aliyun preset only.',
          timeoutMs: 'Decision timeout (ms)',
          timeoutMsHint: 'Timeout for one decision request.',
          observationMode: 'Observation mode',
          observationModeHint: 'text sends the page tree; text+image also sends a viewport screenshot.',
          doneThreshold: 'Done threshold',
          doneThresholdHint: 'Probability at which the task counts as done.',
          minConfidence: 'Minimum confidence',
          minConfidenceHint: 'Actions below this confidence are reviewed first.',
          bskPath: 'bsk path',
          bskPathHint: 'Path to the bsk executable; empty uses PATH.',
          bskHome: 'BSK_HOME (empty = default)',
          bskHomeHint: 'BrowserSkill home directory.',
          manageDaemon: 'Start the bsk daemon automatically',
          manageDaemonHint: 'Start it when it is not running.',
          keepOpen: 'Keep the session open after a task',
          keepOpenHint: 'Useful for manual inspection; off releases it immediately.',
          screenshots: 'Screenshot mode',
          screenshotsHint: 'final captures once; every captures each step; none disables screenshots.',
          pageTree: 'Return the page tree',
          pageTreeHint: 'Attach the page tree text to results.',
          maxSteps: 'Maximum steps',
          maxStepsHint: 'Maximum steps for one browser_task.',
          maxDurationMs: 'Maximum duration (ms)',
          maxDurationMsHint: 'Maximum running time for one browser_task.',
          maxObservationChars: 'Maximum observation characters',
          maxObservationCharsHint: 'Observation text sent to the decision model per step.',
          maxFinalChars: 'Maximum final characters',
          maxFinalCharsHint: 'Upper bound on the final result text.',
          maxTargets: 'Maximum interactive targets',
          maxTargetsHint: 'Interactive elements kept in one observation.',
          maxValues: 'Maximum candidate values',
          maxValuesHint: 'Maximum data.values entries.',
          allowRiskyActions: 'Allow risky actions',
          allowRiskyActionsHint: 'Submit/pay/delete actions are refused by default.',
          rpcTimeoutMs: 'RPC timeout (ms)',
          rpcTimeoutMsHint: 'Timeout for BrowserSkill RPCs.',
          sessionStartTimeoutMs: 'Session start timeout (ms)',
          sessionStartTimeoutMsHint: 'Timeout for starting a bsk session.',
          daemonReadyTimeoutMs: 'Daemon ready timeout (ms)',
          daemonReadyTimeoutMsHint: 'How long to wait for the daemon.',
          browserId: 'Browser instance id (empty = default)',
          browserIdHint: 'Choose a browser instance when several are connected.',
          imageEngines: 'Image engines',
          imageEnginesHint: 'SauceNAO, iqdb and trace.moe are enabled by default.',
          imageMaxResults: 'Maximum results',
          imageMaxResultsHint: 'Results per image engine.',
          imageTimeoutMs: 'Image timeout (ms)',
          imageTimeoutMsHint: 'Timeout for one image search request.',
          imageMinConfidence: 'Minimum match confidence',
          imageMinConfidenceHint: 'Results below this confidence are filtered out.',
          imageCrop: 'Crop mode',
          imageCropHint: 'full keeps the whole image; top keeps the upper body.',
          ffmpegPath: 'ffmpeg path (empty = auto)',
          ffmpegPathHint: 'Video frame extraction needs ffmpeg.',
          proxyUrl: 'Proxy URL (empty = none)',
          proxyUrlHint: 'Proxy used by image search.',
          cacheEnabled: 'Enable cache',
          cacheEnabledHint: 'Cache search and image results.',
          cacheTtlHours: 'Cache TTL (hours)',
          cacheTtlHoursHint: 'Entries expire after this many hours.',
          cacheMaxEntries: 'Maximum cache entries',
          cacheMaxEntriesHint: 'Old entries are evicted beyond this limit.',
          maxSearchesPerTurn: 'web_search calls per turn (0 = unlimited)',
          maxSearchesPerTurnHint: 'Maximum calls in one turn.',
          maxFetchesPerTurn: 'web_fetch calls per turn (0 = unlimited)',
          maxFetchesPerTurnHint: 'Maximum calls in one turn.',
          maxCharsPerTurn: 'Fetched characters per turn (0 = unlimited)',
          maxCharsPerTurnHint: 'Cumulative returned characters per turn.',
          save: 'Save',
          saving: 'Saving…',
          saved: 'Saved',
          unsaved: 'Unsaved',
          discard: 'Discard',
          footerHint: 'Saved to the DSH profile configuration',
          loading: 'Reading settings…',
          unavailable: 'Settings are unavailable',
          readOnly: 'This configuration is read-only',
          saveFailed: 'Save failed; check the values',
          overridden: 'Overridden',
          reset: 'Reset',
          invalidNumber: 'Enter a number',
          selectAll: 'Select all',
          clearAll: 'Clear',
          replaceKey: 'Enter a new key',
          pasteKey: 'Paste key',
          credentials: 'Credential center',
          credentialsHint: 'API keys are managed by the DSH credential center (the reference name is the environment variable). Configured keys show only their status, never the value.',
          credSearch: 'Search',
          credDecision: 'Decision',
          credImage: 'Image search',
          configured: 'Configured',
          notConfigured: 'Not configured',
          saveKey: 'Save key',
          clearKey: 'Clear',
          credentialSaved: 'Credential saved',
          credentialCleared: 'Credential cleared',
          credentialUnsupported: 'This version cannot clear credentials from the page',
        }

    const SEARCH_ENGINES = [
      { id: 'ddg-lite', label: 'DuckDuckGo Lite', badge: zh ? '免费' : 'Free' },
      { id: 'bing', label: 'Bing', badge: zh ? '免费' : 'Free' },
      { id: 'searxng', label: 'SearXNG', badge: zh ? '免费' : 'Free' },
      { id: 'anysearch', label: 'AnySearch', badge: 'Key' },
      { id: 'deepseek-search', label: 'DeepSeek Search API', badge: zh ? '付费' : 'Paid' },
      { id: 'exa', label: 'Exa', badge: zh ? 'Key·每月$10' : 'Key·$10/mo' },
      { id: 'tavily', label: 'Tavily', badge: zh ? 'Key·免费额度' : 'Key·free tier' },
      { id: 'serper', label: 'Serper', badge: zh ? 'Key·2500 免费' : 'Key·2,500 free' },
      { id: 'firecrawl', label: 'Firecrawl', badge: zh ? 'Key·每月1000' : 'Key·1,000/mo' },
      { id: 'searchapi', label: 'SearchApi.io', badge: zh ? 'Key·100 免费' : 'Key·100 free' },
      { id: 'keenable', label: 'Keenable', badge: zh ? '预留' : 'Reserved' },
      { id: 'parallel', label: 'Parallel', badge: zh ? '预留' : 'Reserved' },
    ]
    const IMAGE_ENGINES = [
      { id: 'saucenao', label: 'SauceNAO', badge: 'Key' },
      { id: 'iqdb', label: 'iqdb', badge: zh ? '免费' : 'Free' },
      { id: 'tracemoe', label: 'trace.moe', badge: zh ? '免费' : 'Free' },
      { id: 'ascii2d', label: 'ascii2d', badge: zh ? '免费' : 'Free' },
      { id: 'yandex', label: 'Yandex', badge: 'URL' },
      { id: 'lens', label: 'Google Lens', badge: 'URL' },
    ]
    const CREDENTIAL_GROUPS = [
      { id: 'search', title: 'credSearch', refs: ['ANYSEARCH_API_KEY', 'DEEPSEEK_API_KEY', 'EXA_API_KEY', 'TAVILY_API_KEY', 'SERPER_API_KEY', 'FIRECRAWL_API_KEY', 'SEARCHAPI_API_KEY', 'KEENABLE_API_KEY', 'PARALLEL_API_KEY'] },
      { id: 'decision', title: 'credDecision', refs: ['SENSENOVA_DECISION_API_KEY', 'TYPESAFE_API_KEY', 'DASHSCOPE_API_KEY'] },
      { id: 'image', title: 'credImage', refs: ['SAUCENAO_API_KEY'] },
    ]
    const CREDENTIAL_REFS = CREDENTIAL_GROUPS.flatMap((group) => group.refs)

    const TABS = [
      { id: 'search', label: 'tabSearch' },
      { id: 'fetch', label: 'tabFetch' },
      { id: 'decision', label: 'tabDecision' },
      { id: 'browser', label: 'tabBrowser' },
      { id: 'image', label: 'tabImage' },
      { id: 'cache', label: 'tabCache' },
    ]

    const GROUPS = [
      {
        id: 'search',
        title: 'search',
        hint: 'searchHint',
        fields: [
          { key: 'engines', path: ['engines'], type: 'multi', label: 'engines', hint: 'enginesHint', options: SEARCH_ENGINES, wide: true },
          { key: 'fallbackOrder', path: ['fallbackOrder'], type: 'text', label: 'fallbackOrder', hint: 'fallbackOrderHint', wide: true },
          { key: 'searchBudgetMs', path: ['searchBudgetMs'], type: 'number', label: 'searchBudgetMs', hint: 'searchBudgetMsHint' },
          { key: 'engineTimeoutMs', path: ['engineTimeoutMs'], type: 'number', label: 'engineTimeoutMs', hint: 'engineTimeoutMsHint' },
          { key: 'blockedDomains', path: ['blockedDomains'], type: 'text', label: 'blockedDomains', hint: 'blockedDomainsHint', wide: true },
          { key: 'takeoverSearch', path: ['takeoverSearch'], type: 'boolean', label: 'takeoverSearch', hint: 'takeoverSearchHint', wide: true },
          { key: 'deepseekSearch.enabled', path: ['deepseekSearch', 'enabled'], type: 'boolean', label: 'deepseekEnabled', hint: 'deepseekEnabledHint', wide: true },
          { key: 'deepseekSearch.maxPerCall', path: ['deepseekSearch', 'maxPerCall'], type: 'number', label: 'deepseekMaxPerCall', hint: 'deepseekMaxPerCallHint' },
          { key: 'deepseekSearch.decideByModel', path: ['deepseekSearch', 'decideByModel'], type: 'boolean', label: 'deepseekDecideByModel', hint: 'deepseekDecideByModelHint', wide: true },
        ],
      },
      {
        id: 'fetch',
        title: 'fetch',
        hint: 'fetchHint',
        fields: [
          { key: 'takeoverFetch', path: ['takeoverFetch'], type: 'boolean', label: 'takeoverFetch', hint: 'takeoverFetchHint', wide: true },
          { key: 'browserRouting.enabled', path: ['browserRouting', 'enabled'], type: 'boolean', label: 'routingEnabled', hint: 'routingEnabledHint', wide: true },
          { key: 'browserRouting.reuseOpenTab', path: ['browserRouting', 'reuseOpenTab'], type: 'boolean', label: 'reuseOpenTab', hint: 'reuseOpenTabHint', wide: true },
          { key: 'browserRouting.fallbackOnHttpFailure', path: ['browserRouting', 'fallbackOnHttpFailure'], type: 'boolean', label: 'fallbackOnHttpFailure', hint: 'fallbackOnHttpFailureHint', wide: true },
          { key: 'browserRouting.minChars', path: ['browserRouting', 'minChars'], type: 'number', label: 'minChars', hint: 'minCharsHint' },
          { key: 'browserRouting.browserWaitMs', path: ['browserRouting', 'browserWaitMs'], type: 'number', label: 'browserWaitMs', hint: 'browserWaitMsHint' },
          { key: 'maxCharsPerPage', path: ['maxCharsPerPage'], type: 'number', label: 'maxCharsPerPage', hint: 'maxCharsPerPageHint' },
        ],
      },
      {
        id: 'decision',
        title: 'decision',
        hint: 'decisionHint',
        fields: [
      { key: 'decision.preset', path: ['decision', 'preset'], type: 'select', label: 'preset', hint: 'presetHint', options: [{ id: 'sensenova', label: 'sensenova' }, { id: 'typesafe', label: 'typesafe (Jev)' }, { id: 'aliyun', label: 'aliyun' }, { id: 'custom', label: 'custom' }] },
          { key: 'decision.endpoint', path: ['decision', 'endpoint'], type: 'text', label: 'endpoint', hint: 'endpointHint', wide: true },
          { key: 'decision.model', path: ['decision', 'model'], type: 'text', label: 'model', hint: 'modelHint' },
          { key: 'decision.keyRef', path: ['decision', 'keyRef'], type: 'text', label: 'keyRef', hint: 'keyRefHint' },
          { key: 'decision.workspaceId', path: ['decision', 'workspaceId'], type: 'text', label: 'workspaceId', hint: 'workspaceIdHint' },
          { key: 'decision.region', path: ['decision', 'region'], type: 'text', label: 'region', hint: 'regionHint' },
          { key: 'decision.timeoutMs', path: ['decision', 'timeoutMs'], type: 'number', label: 'timeoutMs', hint: 'timeoutMsHint' },
          { key: 'observationMode', path: ['observationMode'], type: 'select', label: 'observationMode', hint: 'observationModeHint', options: [{ id: 'text', label: 'text' }, { id: 'text+image', label: 'text+image' }] },
          { key: 'doneThreshold', path: ['doneThreshold'], type: 'number', label: 'doneThreshold', hint: 'doneThresholdHint' },
          { key: 'minConfidence', path: ['minConfidence'], type: 'number', label: 'minConfidence', hint: 'minConfidenceHint' },
        ],
      },
      {
        id: 'browser',
        title: 'browser',
        hint: 'browserHint',
        fields: [
          { key: 'bskPath', path: ['bskPath'], type: 'text', label: 'bskPath', hint: 'bskPathHint', wide: true },
          { key: 'bskHome', path: ['bskHome'], type: 'text', label: 'bskHome', hint: 'bskHomeHint', wide: true },
          { key: 'manageDaemon', path: ['manageDaemon'], type: 'boolean', label: 'manageDaemon', hint: 'manageDaemonHint', wide: true },
          { key: 'keepOpen', path: ['keepOpen'], type: 'boolean', label: 'keepOpen', hint: 'keepOpenHint', wide: true },
          { key: 'screenshots', path: ['screenshots'], type: 'select', label: 'screenshots', hint: 'screenshotsHint', options: [{ id: 'final', label: 'final' }, { id: 'every', label: 'every' }, { id: 'none', label: 'none' }] },
          { key: 'pageTree', path: ['pageTree'], type: 'boolean', label: 'pageTree', hint: 'pageTreeHint', wide: true },
          { key: 'maxSteps', path: ['maxSteps'], type: 'number', label: 'maxSteps', hint: 'maxStepsHint' },
          { key: 'maxDurationMs', path: ['maxDurationMs'], type: 'number', label: 'maxDurationMs', hint: 'maxDurationMsHint' },
          { key: 'maxObservationChars', path: ['maxObservationChars'], type: 'number', label: 'maxObservationChars', hint: 'maxObservationCharsHint' },
          { key: 'maxFinalChars', path: ['maxFinalChars'], type: 'number', label: 'maxFinalChars', hint: 'maxFinalCharsHint' },
          { key: 'maxTargets', path: ['maxTargets'], type: 'number', label: 'maxTargets', hint: 'maxTargetsHint' },
          { key: 'maxValues', path: ['maxValues'], type: 'number', label: 'maxValues', hint: 'maxValuesHint' },
          { key: 'allowRiskyActions', path: ['allowRiskyActions'], type: 'boolean', label: 'allowRiskyActions', hint: 'allowRiskyActionsHint', wide: true },
          { key: 'rpcTimeoutMs', path: ['rpcTimeoutMs'], type: 'number', label: 'rpcTimeoutMs', hint: 'rpcTimeoutMsHint' },
          { key: 'sessionStartTimeoutMs', path: ['sessionStartTimeoutMs'], type: 'number', label: 'sessionStartTimeoutMs', hint: 'sessionStartTimeoutMsHint' },
          { key: 'daemonReadyTimeoutMs', path: ['daemonReadyTimeoutMs'], type: 'number', label: 'daemonReadyTimeoutMs', hint: 'daemonReadyTimeoutMsHint' },
          { key: 'browser', path: ['browser'], type: 'text', label: 'browserId', hint: 'browserIdHint', wide: true },
        ],
      },
      {
        id: 'image',
        title: 'image',
        hint: 'imageHint',
        fields: [
          { key: 'imageEngines', path: ['imageEngines'], type: 'multi', label: 'imageEngines', hint: 'imageEnginesHint', options: IMAGE_ENGINES, wide: true },
          { key: 'imageMaxResults', path: ['imageMaxResults'], type: 'number', label: 'imageMaxResults', hint: 'imageMaxResultsHint' },
          { key: 'imageTimeoutMs', path: ['imageTimeoutMs'], type: 'number', label: 'imageTimeoutMs', hint: 'imageTimeoutMsHint' },
          { key: 'imageMinConfidence', path: ['imageMinConfidence'], type: 'number', label: 'imageMinConfidence', hint: 'imageMinConfidenceHint' },
          { key: 'imageCrop', path: ['imageCrop'], type: 'select', label: 'imageCrop', hint: 'imageCropHint', options: [{ id: 'full', label: 'full' }, { id: 'top', label: 'top' }] },
          { key: 'ffmpegPath', path: ['ffmpegPath'], type: 'text', label: 'ffmpegPath', hint: 'ffmpegPathHint', wide: true },
          { key: 'proxyUrl', path: ['proxyUrl'], type: 'text', label: 'proxyUrl', hint: 'proxyUrlHint', wide: true },
        ],
      },
      {
        id: 'cache',
        title: 'cache',
        hint: 'cacheHint',
        fields: [
          { key: 'cacheEnabled', path: ['cacheEnabled'], type: 'boolean', label: 'cacheEnabled', hint: 'cacheEnabledHint', wide: true },
          { key: 'cacheTtlHours', path: ['cacheTtlHours'], type: 'number', label: 'cacheTtlHours', hint: 'cacheTtlHoursHint' },
          { key: 'cacheMaxEntries', path: ['cacheMaxEntries'], type: 'number', label: 'cacheMaxEntries', hint: 'cacheMaxEntriesHint' },
          { key: 'maxSearchesPerTurn', path: ['maxSearchesPerTurn'], type: 'number', label: 'maxSearchesPerTurn', hint: 'maxSearchesPerTurnHint' },
          { key: 'maxFetchesPerTurn', path: ['maxFetchesPerTurn'], type: 'number', label: 'maxFetchesPerTurn', hint: 'maxFetchesPerTurnHint' },
          { key: 'maxCharsPerTurn', path: ['maxCharsPerTurn'], type: 'number', label: 'maxCharsPerTurn', hint: 'maxCharsPerTurnHint' },
        ],
      },
    ]
    const FIELDS = GROUPS.flatMap((group) => group.fields)

    function pathKey(path) { return path.join('.') }
    function getPath(obj, path) {
      let cur = obj
      for (const key of path) {
        if (cur === null || cur === undefined || typeof cur !== 'object') return undefined
        cur = cur[key]
      }
      return cur
    }
    function hasPath(obj, path) {
      if (obj === null || obj === undefined || typeof obj !== 'object') return false
      let cur = obj
      for (let i = 0; i < path.length; i += 1) {
        if (cur === null || cur === undefined || typeof cur !== 'object' || !Object.prototype.hasOwnProperty.call(cur, path[i])) return false
        cur = cur[path[i]]
      }
      return true
    }
    function setPath(obj, path, value) {
      const next = obj && typeof obj === 'object' ? JSON.parse(JSON.stringify(obj)) : {}
      let target = next
      for (let i = 0; i < path.length - 1; i += 1) {
        const key = path[i]
        if (!target[key] || typeof target[key] !== 'object' || Array.isArray(target[key])) target[key] = {}
        target = target[key]
      }
      target[path[path.length - 1]] = value
      return next
    }
    function clone(value) {
      return value === undefined ? undefined : JSON.parse(JSON.stringify(value))
    }
    function same(a, b) { return JSON.stringify(a) === JSON.stringify(b) }
    function parseList(value) {
      if (Array.isArray(value)) return value
      return String(value || '').split(',').map((x) => x.trim()).filter(Boolean)
    }
    function useFormSnapshot(form) {
      return useSyncExternalStore(
        (listener) => form.subscribe(listener),
        () => form.getSnapshot(),
        () => form.getSnapshot(),
      )
    }

    const CSS = `
.dshbt-root{--dshbt-border:rgba(34,48,84,.12);--dshbt-card:rgba(255,255,255,.78);--dshbt-subtle:rgba(34,48,84,.035);--dshbt-muted:rgba(60,60,67,.62);--dshbt-accent:#1f4ed1;--dshbt-accent2:#0c6ebd;--dshbt-danger:#cf222e;--dshbt-success:#1a7f37;--dshbt-bg:#fff;--dshbt-input:rgba(255,255,255,.9);display:flex;flex-direction:column;gap:14px;color:inherit;font-size:13px;line-height:1.45;min-width:0}
.dshbt-root *{box-sizing:border-box}
.dshbt-note{display:flex;flex-direction:column;gap:4px;padding:11px 13px;border:1px solid var(--dshbt-border);border-radius:11px;background:var(--dshbt-subtle);color:var(--dshbt-muted);font-size:12px;line-height:1.5}
.dshbt-note b{color:inherit;font-weight:600}
.dshbt-privacy{opacity:.82}
.dshbt-overview{display:grid;grid-template-columns:repeat(4,minmax(0,1fr));gap:9px}
.dshbt-stat{display:flex;flex-direction:column;gap:2px;min-width:0;padding:10px 11px;border:1px solid var(--dshbt-border);border-radius:11px;background:var(--dshbt-card);color:inherit;font:inherit;text-align:left;cursor:pointer;transition:border-color .15s,box-shadow .15s,transform .15s}
.dshbt-stat:hover{border-color:var(--dshbt-accent);box-shadow:0 4px 14px rgba(31,78,209,.08)}
.dshbt-stat:active{transform:scale(.995)}
.dshbt-statLabel{font-size:11px;line-height:1.35;color:var(--dshbt-muted)}
.dshbt-statValue{font-size:16px;line-height:1.25;font-weight:650;overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshbt-statSub{font-size:11px;line-height:1.35;color:var(--dshbt-muted);overflow:hidden;text-overflow:ellipsis;white-space:nowrap}
.dshbt-statBar{display:block;height:3px;border-radius:999px;overflow:hidden;background:rgba(120,120,128,.2);margin-top:3px}
.dshbt-statBar>span{display:block;height:100%;border-radius:inherit;background:linear-gradient(90deg,var(--dshbt-accent),var(--dshbt-accent2))}
.dshbt-tabs{display:flex;align-items:center;gap:4px;padding:4px;border:1px solid var(--dshbt-border);border-radius:12px;background:var(--dshbt-subtle);overflow-x:auto;overflow-y:hidden;-webkit-overflow-scrolling:touch}
.dshbt-tab{flex:1 0 auto;display:inline-flex;align-items:center;justify-content:center;gap:6px;padding:8px 13px;border:0;border-radius:9px;background:transparent;color:inherit;opacity:.7;font:inherit;font-size:13px;font-weight:500;line-height:1.25;white-space:nowrap;cursor:pointer;transition:background .15s,color .15s,opacity .15s,box-shadow .15s}
.dshbt-tab:hover{opacity:1;background:rgba(47,107,255,.07)}
.dshbt-tabActive,.dshbt-tabActive:hover{opacity:1;font-weight:650;color:#fff;background:linear-gradient(135deg,var(--dshbt-accent),var(--dshbt-accent2));box-shadow:0 4px 12px rgba(47,107,255,.22)}
.dshbt-pane{display:flex;flex-direction:column;gap:12px;min-width:0;animation:dshbtFadeIn 220ms cubic-bezier(.4,0,.2,1) both}
@keyframes dshbtFadeIn{from{opacity:0;transform:translateY(-3px)}to{opacity:1;transform:translateY(0)}}
.dshbt-section{border:1px solid var(--dshbt-border);border-radius:13px;background:var(--dshbt-card);padding:15px 16px;min-width:0}
.dshbt-sectionHead{display:flex;flex-direction:column;gap:3px;margin-bottom:13px}
.dshbt-sectionTitle{margin:0;font-size:14px;font-weight:650;letter-spacing:.005em}
.dshbt-sectionHint{margin:0;color:var(--dshbt-muted);font-size:12px;line-height:1.45}
.dshbt-grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(250px,1fr));gap:13px 18px}
.dshbt-field{display:flex;flex-direction:column;gap:5px;min-width:0}
.dshbt-fieldWide{grid-column:1 / -1}
.dshbt-fieldHead{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.dshbt-label{font-size:12.5px;font-weight:600;line-height:1.35}
.dshbt-hint{margin:0;color:var(--dshbt-muted);font-size:11.5px;line-height:1.45}
.dshbt-error{margin:0;color:var(--dshbt-danger);font-size:11.5px;line-height:1.45}
.dshbt-overridden{display:inline-flex;align-items:center;padding:1px 6px;border-radius:999px;background:rgba(31,78,209,.1);color:var(--dshbt-accent);font-size:10.5px;font-weight:600;line-height:1.4}
.dshbt-reset{margin-left:auto;padding:0;border:0;background:transparent;color:var(--dshbt-accent);font:inherit;font-size:11.5px;cursor:pointer;white-space:nowrap}
.dshbt-reset:hover{text-decoration:underline}
.dshbt-input,.dshbt-select{width:100%;height:34px;border:1px solid var(--dshbt-border);border-radius:8px;padding:0 10px;background:var(--dshbt-input);color:inherit;font:inherit;font-size:13px;outline:none;transition:border-color .15s,box-shadow .15s}
.dshbt-input::placeholder{color:var(--dshbt-muted);opacity:.75}
.dshbt-input:focus,.dshbt-select:focus{border-color:var(--dshbt-accent);box-shadow:0 0 0 3px rgba(31,78,209,.14)}
.dshbt-input:disabled,.dshbt-select:disabled{opacity:.55;cursor:not-allowed}
.dshbt-inputInvalid,.dshbt-inputInvalid:focus{border-color:var(--dshbt-danger);box-shadow:0 0 0 3px rgba(207,34,46,.12)}
.dshbt-boolean{display:flex;align-items:flex-start;justify-content:space-between;gap:12px;padding:10px 12px;border:1px solid var(--dshbt-border);border-radius:10px;background:var(--dshbt-subtle)}
.dshbt-booleanText{display:flex;flex-direction:column;gap:3px;min-width:0}
.dshbt-switch{position:relative;display:inline-flex;align-items:center;flex:none;width:42px;height:24px;cursor:pointer}
.dshbt-switch input{position:absolute;width:1px;height:1px;opacity:0;pointer-events:none}
.dshbt-switchTrack{position:relative;display:block;width:42px;height:24px;border-radius:999px;background:rgba(120,120,128,.32);transition:background .18s}
.dshbt-switchThumb{position:absolute;top:3px;left:3px;width:18px;height:18px;border-radius:50%;background:#fff;box-shadow:0 1px 3px rgba(0,0,0,.22);transition:transform .18s}
.dshbt-switch input:checked+.dshbt-switchTrack{background:linear-gradient(135deg,var(--dshbt-accent),var(--dshbt-accent2))}
.dshbt-switch input:checked+.dshbt-switchTrack .dshbt-switchThumb{transform:translateX(18px)}
.dshbt-switch input:focus-visible+.dshbt-switchTrack{box-shadow:0 0 0 3px rgba(31,78,209,.18)}
.dshbt-switch input:disabled+.dshbt-switchTrack{opacity:.5;cursor:not-allowed}
.dshbt-chipActions{display:flex;align-items:center;gap:8px;flex-wrap:wrap;margin:2px 0 0}
.dshbt-linkBtn{padding:0;border:0;background:transparent;color:var(--dshbt-accent);font:inherit;font-size:11.5px;cursor:pointer}
.dshbt-linkBtn:hover{text-decoration:underline}
.dshbt-chips{display:flex;flex-wrap:wrap;gap:6px;margin-top:2px}
.dshbt-chip{display:inline-flex;align-items:center;gap:6px;padding:5px 10px;border:1px solid var(--dshbt-border);border-radius:999px;background:var(--dshbt-input);color:inherit;font:inherit;font-size:12px;line-height:1.35;cursor:pointer;transition:border-color .15s,background .15s,color .15s}
.dshbt-chip:hover{border-color:var(--dshbt-accent)}
.dshbt-chipOn{border-color:var(--dshbt-accent);background:rgba(31,78,209,.09);color:var(--dshbt-accent);font-weight:600}
.dshbt-chipDot{width:7px;height:7px;border-radius:50%;background:currentColor;opacity:.32;flex:none}
.dshbt-chipOn .dshbt-chipDot{opacity:1}
.dshbt-chipBadge{padding:1px 5px;border-radius:999px;background:rgba(0,0,0,.06);font-size:10px;font-weight:500;opacity:.75;white-space:nowrap}
.dshbt-credGroup{margin-top:14px}
.dshbt-credGroup:first-of-type{margin-top:0}
.dshbt-credGroupTitle{font-size:11px;font-weight:650;letter-spacing:.04em;text-transform:uppercase;color:var(--dshbt-muted);margin-bottom:7px}
.dshbt-credGrid{display:grid;grid-template-columns:repeat(auto-fit,minmax(240px,1fr));gap:8px}
.dshbt-cred{display:flex;flex-direction:column;gap:7px;padding:10px 11px;border:1px solid var(--dshbt-border);border-radius:10px;background:var(--dshbt-subtle);min-width:0}
.dshbt-credHead{display:flex;align-items:center;gap:7px;flex-wrap:wrap;min-width:0}
.dshbt-credRef{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;font-size:11px;line-height:1.35;overflow-wrap:anywhere;opacity:.86}
.dshbt-status{padding:1px 7px;border-radius:999px;background:rgba(120,120,128,.12);color:var(--dshbt-muted);font-size:10.5px;font-weight:600;line-height:1.4;white-space:nowrap}
.dshbt-statusOn{background:rgba(22,163,74,.14);color:var(--dshbt-success)}
.dshbt-credRow{display:flex;align-items:center;gap:5px;flex-wrap:wrap}
.dshbt-credRow .dshbt-input{flex:1 1 120px;min-width:90px}
.dshbt-credRow .dshbt-btn{padding:0 9px;font-size:11.5px}
.dshbt-btn{display:inline-flex;align-items:center;justify-content:center;height:31px;padding:0 11px;border:1px solid var(--dshbt-border);border-radius:8px;background:var(--dshbt-input);color:inherit;font:inherit;font-size:12px;font-weight:500;line-height:1;white-space:nowrap;cursor:pointer;transition:background .15s,border-color .15s,transform .15s,box-shadow .15s}
.dshbt-btn:hover:not(:disabled){border-color:var(--dshbt-accent);background:rgba(31,78,209,.06)}
.dshbt-btn:active:not(:disabled){transform:scale(.98)}
.dshbt-btn:disabled{opacity:.45;cursor:not-allowed}
.dshbt-btnPrimary{border-color:transparent;background:linear-gradient(135deg,var(--dshbt-accent),var(--dshbt-accent2));color:#fff;font-weight:600;box-shadow:0 4px 12px rgba(31,78,209,.22)}
.dshbt-btnPrimary:hover:not(:disabled){background:linear-gradient(135deg,#2458e6,#0d79cc);border-color:transparent}
.dshbt-footer{position:sticky;bottom:0;z-index:8;display:flex;align-items:center;justify-content:space-between;gap:10px;flex-wrap:wrap;padding:11px 13px;border:1px solid var(--dshbt-border);border-radius:12px;background:var(--dshbt-bg);box-shadow:0 -6px 18px rgba(0,0,0,.05)}
.dshbt-footerLeft{display:flex;align-items:center;gap:9px;flex-wrap:wrap;min-width:0}
.dshbt-footerState{padding:2px 8px;border-radius:999px;background:rgba(120,120,128,.12);color:var(--dshbt-muted);font-size:11px;font-weight:600;line-height:1.4;white-space:nowrap}
.dshbt-footerStateDirty{background:rgba(217,119,6,.14);color:#b45309}
.dshbt-footerStateReadonly{background:rgba(120,120,128,.16)}
.dshbt-footerHint{font-size:11.5px;color:var(--dshbt-muted)}
.dshbt-footerRight{display:flex;align-items:center;gap:8px;flex-wrap:wrap}
.dshbt-ok{font-size:11.5px;color:var(--dshbt-success)}
.dshbt-message{margin:0;font-size:11.5px;line-height:1.45}
.dshbt-messageError{color:var(--dshbt-danger)}
.dshbt-loading{display:flex;align-items:center;justify-content:center;padding:30px 16px;border:1px solid var(--dshbt-border);border-radius:13px;background:var(--dshbt-card);color:var(--dshbt-muted);font-size:13px}
@media (max-width:820px){.dshbt-overview{grid-template-columns:repeat(2,minmax(0,1fr))}.dshbt-grid{grid-template-columns:1fr}.dshbt-footer{align-items:stretch;flex-direction:column}.dshbt-footerRight{justify-content:flex-end}}
@media (prefers-color-scheme:dark){.dshbt-root{--dshbt-border:rgba(255,255,255,.12);--dshbt-card:rgba(255,255,255,.045);--dshbt-subtle:rgba(255,255,255,.06);--dshbt-muted:rgba(235,235,245,.6);--dshbt-accent:#8bbcff;--dshbt-accent2:#61d4c9;--dshbt-bg:#1e1e20;--dshbt-input:rgba(255,255,255,.06);--dshbt-success:#6ee7a0}.dshbt-tabActive,.dshbt-tabActive:hover{color:#0d1626}.dshbt-btnPrimary{color:#0d1626}.dshbt-chipBadge{background:rgba(255,255,255,.1)}.dshbt-footer{box-shadow:0 -6px 18px rgba(0,0,0,.2)}}
@media (prefers-reduced-motion:reduce){.dshbt-root *{animation:none!important;transition:none!important}}
`

    function installStyles() {
      if (typeof document === 'undefined') return () => {}
      let element = document.getElementById(STYLE_ID)
      if (!element) {
        element = document.createElement('style')
        element.id = STYLE_ID
        document.head.appendChild(element)
      }
      element.textContent = CSS
      return () => {
        if (element && element.parentNode) element.parentNode.removeChild(element)
      }
    }

    function FieldHead({ field, overridden, disabled, onReset }) {
      return h('div', { className: 'dshbt-fieldHead' },
        h('label', { className: 'dshbt-label', htmlFor: `dshbt-${field.key}` }, L[field.label] || field.key),
        overridden ? h('span', { className: 'dshbt-overridden' }, L.overridden) : null,
        overridden ? h('button', { type: 'button', className: 'dshbt-reset', disabled, onClick: onReset }, L.reset) : null,
      )
    }

    function Switch({ id, checked, disabled, onChange }) {
      return h('label', { className: 'dshbt-switch', htmlFor: id },
        h('input', { id, type: 'checkbox', checked: Boolean(checked), disabled, onChange: (event) => onChange(event.target.checked) }),
        h('span', { className: 'dshbt-switchTrack', 'aria-hidden': 'true' },
          h('span', { className: 'dshbt-switchThumb' }),
        ),
      )
    }

    function TextField({ field, text, invalid, overridden, disabled, onEdit, onReset }) {
      const wide = field.wide ? ' dshbt-fieldWide' : ''
      return h('div', { className: 'dshbt-field' + wide },
        h(FieldHead, { field, overridden, disabled, onReset }),
        h('input', {
          id: `dshbt-${field.key}`,
          className: 'dshbt-input' + (invalid ? ' dshbt-inputInvalid' : ''),
          type: 'text',
          inputMode: field.type === 'number' ? 'numeric' : undefined,
          value: text,
          disabled,
          'aria-invalid': invalid || undefined,
          onChange: (event) => onEdit(event.target.value),
        }),
        invalid
          ? h('p', { className: 'dshbt-error' }, L.invalidNumber)
          : field.hint ? h('p', { className: 'dshbt-hint' }, L[field.hint]) : null,
      )
    }

    function BooleanField({ field, value, overridden, disabled, onEdit, onReset }) {
      return h('div', { className: 'dshbt-field dshbt-fieldWide' },
        h('div', { className: 'dshbt-boolean' },
          h('div', { className: 'dshbt-booleanText' },
            h(FieldHead, { field, overridden, disabled, onReset }),
            field.hint ? h('p', { className: 'dshbt-hint' }, L[field.hint]) : null,
          ),
          h(Switch, {
            id: `dshbt-${field.key}`,
            checked: value,
            disabled,
            onChange: (next) => onEdit(next),
          }),
        ),
      )
    }

    function SelectField({ field, value, overridden, disabled, onEdit, onReset }) {
      const current = value === undefined || value === null ? '' : String(value)
      return h('div', { className: 'dshbt-field' + (field.wide ? ' dshbt-fieldWide' : '') },
        h(FieldHead, { field, overridden, disabled, onReset }),
        h('select', {
          id: `dshbt-${field.key}`,
          className: 'dshbt-select',
          value: current,
          disabled,
          onChange: (event) => onEdit(event.target.value),
        }, ...(field.options || []).map((option) => h('option', { key: option.id, value: option.id }, option.label))),
        field.hint ? h('p', { className: 'dshbt-hint' }, L[field.hint]) : null,
      )
    }

    function MultiField({ field, value, overridden, disabled, onEdit, onReset }) {
      const selected = Array.isArray(value) ? value : []
      const options = field.options || []
      return h('div', { className: 'dshbt-field dshbt-fieldWide' },
        h(FieldHead, { field, overridden, disabled, onReset }),
        h('div', { className: 'dshbt-chipActions' },
          h('button', { type: 'button', className: 'dshbt-linkBtn', disabled, onClick: () => onEdit(options.map((option) => option.id)) }, L.selectAll),
          h('button', { type: 'button', className: 'dshbt-linkBtn', disabled, onClick: () => onEdit([]) }, L.clearAll),
        ),
        h('div', { className: 'dshbt-chips', role: 'group' },
          ...options.map((option) => h('button', {
            key: option.id,
            type: 'button',
            className: 'dshbt-chip' + (selected.includes(option.id) ? ' dshbt-chipOn' : ''),
            disabled,
            'aria-pressed': selected.includes(option.id),
            onClick: () => {
              const next = selected.includes(option.id)
                ? selected.filter((id) => id !== option.id)
                : [...selected, option.id]
              onEdit(next)
            },
          },
          h('span', { className: 'dshbt-chipDot' }),
          h('span', null, option.label),
          option.badge ? h('span', { className: 'dshbt-chipBadge' }, option.badge) : null,
          )),
        ),
        field.hint ? h('p', { className: 'dshbt-hint' }, L[field.hint]) : null,
      )
    }

    function Stat({ label, value, sub, progress, onClick }) {
      return h('button', { type: 'button', className: 'dshbt-stat', onClick, title: `${label}: ${value}` },
        h('span', { className: 'dshbt-statLabel' }, label),
        h('strong', { className: 'dshbt-statValue' }, value),
        sub ? h('span', { className: 'dshbt-statSub' }, sub) : null,
        typeof progress === 'number' ? h('span', { className: 'dshbt-statBar', 'aria-hidden': 'true' },
          h('span', { style: { width: `${Math.max(0, Math.min(100, progress))}%` } }),
        ) : null,
      )
    }

    function CredentialRow({ refName, view, input, busy, onInput, onSave, onClear }) {
      const configured = Boolean(view && view.configured)
      const writable = !view || view.writable !== false
      return h('div', { className: 'dshbt-cred' },
        h('div', { className: 'dshbt-credHead' },
          h('code', { className: 'dshbt-credRef' }, refName),
          h('span', { className: 'dshbt-status' + (configured ? ' dshbt-statusOn' : '') }, configured ? L.configured : L.notConfigured),
        ),
        h('div', { className: 'dshbt-credRow' },
          h('input', {
            className: 'dshbt-input',
            type: 'password',
            autoComplete: 'new-password',
            placeholder: configured ? L.replaceKey : L.pasteKey,
            value: input,
            disabled: busy || !writable,
            onChange: (event) => onInput(event.target.value),
          }),
          h('button', {
            type: 'button',
            className: 'dshbt-btn',
            disabled: busy || !input || !writable,
            onClick: onSave,
          }, L.saveKey),
          h('button', {
            type: 'button',
            className: 'dshbt-btn',
            disabled: busy || !configured || !writable,
            onClick: onClear,
          }, L.clearKey),
        ),
      )
    }

    function makeCard(form, credentials) {
      return function Card(slotProps) {
        if (slotProps && slotProps.view === 'summary') return L.summary
        return h(SettingsCard, { form, credentials })
      }
    }

    function SettingsCard({ form, credentials }) {
      const snapshot = useFormSnapshot(form)
      const [draft, setDraft] = useState({})
      const [numberText, setNumberText] = useState({})
      const [resetPaths, setResetPaths] = useState(() => new Set())
      const [touched, setTouched] = useState(false)
      const [saving, setSaving] = useState(false)
      const [failed, setFailed] = useState(false)
      const [activeTab, setActiveTab] = useState('search')
      const [credViews, setCredViews] = useState({})
      const [credInputs, setCredInputs] = useState({})
      const [credBusy, setCredBusy] = useState(false)
      const [credError, setCredError] = useState('')
      const [credNotice, setCredNotice] = useState('')

      const refreshCredentials = useCallback(async () => {
        if (!credentials || typeof credentials.describe !== 'function') return
        try {
          const response = await credentials.describe(CREDENTIAL_REFS)
          const views = response && response.ok === false ? null : (response && response.value !== undefined ? response.value : response)
          if (views && typeof views === 'object') setCredViews(views)
        } catch (error) {
          setCredError(String(error?.message || error))
        }
      }, [credentials])

      useEffect(() => { refreshCredentials() }, [refreshCredentials])

      const setCredential = async (refName) => {
        const value = String(credInputs[refName] || '').trim()
        if (!value || !credentials || typeof credentials.set !== 'function') return
        setCredBusy(true)
        setCredError('')
        setCredNotice('')
        try {
          await credentials.set(refName, value)
          setCredInputs((prev) => ({ ...prev, [refName]: '' }))
          await refreshCredentials()
          setCredNotice(L.credentialSaved)
        } catch (error) {
          setCredError(String(error?.message || error))
        } finally {
          setCredBusy(false)
        }
      }

      const clearCredential = async (refName) => {
        if (!credentials || typeof credentials.unset !== 'function') {
          setCredError(L.credentialUnsupported)
          return
        }
        setCredBusy(true)
        setCredError('')
        setCredNotice('')
        try {
          await credentials.unset(refName)
          await refreshCredentials()
          setCredNotice(L.credentialCleared)
        } catch (error) {
          setCredError(String(error?.message || error))
        } finally {
          setCredBusy(false)
        }
      }

      useEffect(() => {
        if (!touched) {
          setDraft(clone(snapshot.value || {}))
          setNumberText({})
          setResetPaths(new Set())
        }
      }, [snapshot.revision, snapshot.status, touched])

      const isOverridden = (field) => hasPath(snapshot.user, field.path) && !resetPaths.has(field.key)
      const numberInvalid = (field) => {
        if (field.type !== 'number') return false
        const text = numberText[field.key]
        if (text === undefined) return false
        return text.trim() !== '' && !Number.isFinite(Number(text))
      }
      const invalid = FIELDS.some(numberInvalid)

      const update = (field, value) => {
        setDraft((prev) => setPath(prev, field.path, value))
        setResetPaths((prev) => { if (!prev.has(field.key)) return prev; const next = new Set(prev); next.delete(field.key); return next })
        setTouched(true)
        setFailed(false)
      }

      const editNumber = (field, text) => {
        setNumberText((prev) => ({ ...prev, [field.key]: text }))
        if (text.trim() === '') {
          setResetPaths((prev) => new Set(prev).add(field.key))
        } else {
          const n = Number(text)
          if (Number.isFinite(n)) {
            setDraft((prev) => setPath(prev, field.path, n))
            setResetPaths((prev) => { if (!prev.has(field.key)) return prev; const next = new Set(prev); next.delete(field.key); return next })
          }
        }
        setTouched(true)
        setFailed(false)
      }

      const resetField = (field) => {
        const baseValue = getPath(snapshot.base, field.path)
        const fallback = field.type === 'multi' ? [] : field.type === 'boolean' ? false : field.type === 'number' ? '' : ''
        const shown = baseValue === undefined ? fallback : baseValue
        setDraft((prev) => setPath(prev, field.path, shown))
        setResetPaths((prev) => new Set(prev).add(field.key))
        if (field.type === 'number') {
          setNumberText((prev) => ({ ...prev, [field.key]: baseValue === undefined ? '' : String(baseValue) }))
        }
        setTouched(true)
        setFailed(false)
      }

      const numberValue = (field) => {
        const text = numberText[field.key]
        if (text === undefined) return getPath(draft, field.path)
        if (text.trim() === '') return getPath(snapshot.base, field.path)
        return Number(text)
      }

      const buildOps = () => {
        const ops = []
        for (const field of FIELDS) {
          const value = getPath(snapshot.value, field.path)
          const base = getPath(snapshot.base, field.path)
          const userHas = hasPath(snapshot.user, field.path)
          const key = field.key
          if (resetPaths.has(key)) {
            if (userHas) ops.push({ op: 'unset', path: field.path })
            continue
          }
          if (field.type === 'number') {
            if (numberInvalid(field)) continue
            const text = numberText[key]
            if (text !== undefined && text.trim() === '') {
              if (userHas) ops.push({ op: 'unset', path: field.path })
              continue
            }
            const next = numberValue(field)
            if (same(next, value)) continue
            if (userHas && same(next, base)) ops.push({ op: 'unset', path: field.path })
            else ops.push({ op: 'set', path: field.path, value: next })
            continue
          }
          let next = getPath(draft, field.path)
          if (field.type === 'text' && Array.isArray(value)) next = parseList(next)
          if (same(next, value)) continue
          if (userHas && same(next, base)) ops.push({ op: 'unset', path: field.path })
          else ops.push({ op: 'set', path: field.path, value: next })
        }
        return ops
      }

      const ops = snapshot.status === 'ready' && !invalid ? buildOps() : []
      const dirty = ops.length > 0 || invalid

      const onSave = async () => {
        if (saving || invalid || !snapshot.writable) return
        const pending = buildOps()
        if (pending.length === 0) { setTouched(false); return }
        setSaving(true)
        setFailed(false)
        try {
          const accepted = await form.mutate(pending, snapshot.revision)
          if (accepted) {
            setTouched(false)
            setResetPaths(new Set())
            setNumberText({})
              } else {
            setFailed(true)
          }
        } catch {
          setFailed(true)
        } finally {
          setSaving(false)
        }
      }

      const onDiscard = () => {
        setDraft(clone(snapshot.value || {}))
        setNumberText({})
        setResetPaths(new Set())
        setTouched(false)
        setFailed(false)
      }

      if (snapshot.status !== 'ready') {
        return h('div', { className: 'dshbt-root' },
          h('div', { className: 'dshbt-loading' }, snapshot.status === 'loading' ? L.loading : L.unavailable),
        )
      }

      const group = GROUPS.find((item) => item.id === activeTab) || GROUPS[0]
      const enabledCount = Array.isArray(draft.engines) ? draft.engines.length : 0
      const decisionPreset = getPath(draft, ['decision', 'preset']) || 'sensenova'
      const decisionModel = getPath(draft, ['decision', 'model']) || L.defaultModel
      const routingOn = getPath(draft, ['browserRouting', 'enabled']) !== false
      const takeoverFetch = getPath(draft, ['takeoverFetch']) !== false
      const cacheOn = getPath(draft, ['cacheEnabled']) !== false
      const cacheTtl = Number(getPath(draft, ['cacheTtlHours']) || 0)
      const disabled = !snapshot.writable || saving

      const renderField = (field) => {
        const value = field.type === 'number'
          ? (numberText[field.key] !== undefined ? numberText[field.key] : String(getPath(draft, field.path) ?? ''))
          : getPath(draft, field.path)
        const overridden = isOverridden(field)
        if (field.type === 'boolean') {
          return h(BooleanField, {
            key: field.key, field, value, overridden, disabled,
            onEdit: (next) => update(field, next),
            onReset: () => resetField(field),
          })
        }
        if (field.type === 'select') {
          return h(SelectField, {
            key: field.key, field, value, overridden, disabled,
            onEdit: (next) => update(field, next),
            onReset: () => resetField(field),
          })
        }
        if (field.type === 'multi') {
          return h(MultiField, {
            key: field.key, field, value, overridden, disabled,
            onEdit: (next) => update(field, next),
            onReset: () => resetField(field),
          })
        }
        return h(TextField, {
          key: field.key,
          field,
          text: value === undefined || value === null ? '' : String(value),
          invalid: numberInvalid(field),
          overridden,
          disabled,
          onEdit: (text) => (field.type === 'number' ? editNumber(field, text) : update(field, text)),
          onReset: () => resetField(field),
        })
      }

      const credentialsSection = h('section', { key: 'credentials', className: 'dshbt-section' },
        h('div', { className: 'dshbt-sectionHead' },
          h('h4', { className: 'dshbt-sectionTitle' }, L.credentials),
          h('p', { className: 'dshbt-sectionHint' }, L.credentialsHint),
        ),
        ...CREDENTIAL_GROUPS.map((credGroup) => h('div', { key: credGroup.id, className: 'dshbt-credGroup' },
          h('div', { className: 'dshbt-credGroupTitle' }, L[credGroup.title]),
          h('div', { className: 'dshbt-credGrid' },
            ...credGroup.refs.map((refName) => h(CredentialRow, {
              key: refName,
              refName,
              view: credViews[refName],
              input: credInputs[refName] || '',
              busy: credBusy,
              onInput: (text) => setCredInputs((prev) => ({ ...prev, [refName]: text })),
              onSave: () => setCredential(refName),
              onClear: () => clearCredential(refName),
            })),
          ),
        )),
        credError ? h('p', { className: 'dshbt-message dshbt-messageError' }, credError) : null,
        credNotice ? h('p', { className: 'dshbt-message dshbt-ok' }, credNotice) : null,
      )

      return h('div', { className: 'dshbt-root' },
        h('div', { className: 'dshbt-note' },
          h('span', null, L.hint),
          h('span', { className: 'dshbt-privacy' }, L.privacy),
        ),
        h('div', { className: 'dshbt-overview' },
          h(Stat, {
            label: L.overviewEngines,
            value: `${enabledCount}/${SEARCH_ENGINES.length}`,
            sub: `${L.enabledEngines} · ${L.overviewJump}`,
            progress: SEARCH_ENGINES.length > 0 ? (100 * enabledCount) / SEARCH_ENGINES.length : 0,
            onClick: () => setActiveTab('search'),
          }),
          h(Stat, {
            label: L.overviewDecision,
            value: decisionPreset,
            sub: decisionModel,
            onClick: () => setActiveTab('decision'),
          }),
          h(Stat, {
            label: L.overviewFetch,
            value: routingOn ? L.on : L.off,
            sub: takeoverFetch ? L.takeoverOn : L.takeoverOff,
            onClick: () => setActiveTab('fetch'),
          }),
          h(Stat, {
            label: L.overviewCache,
            value: cacheOn ? `${cacheTtl} ${L.hoursShort}` : L.off,
            sub: L.overviewJump,
            onClick: () => setActiveTab('cache'),
          }),
        ),
        h('div', { className: 'dshbt-tabs', role: 'tablist', 'aria-label': L.tabsLabel },
          ...TABS.map((tab) => h('button', {
            key: tab.id,
            type: 'button',
            role: 'tab',
            id: `dshbt-tab-${tab.id}`,
            'aria-selected': activeTab === tab.id,
            'aria-controls': `dshbt-panel-${tab.id}`,
            className: 'dshbt-tab' + (activeTab === tab.id ? ' dshbt-tabActive' : ''),
            onClick: () => setActiveTab(tab.id),
          }, L[tab.label])),
        ),
        h('div', {
          className: 'dshbt-pane',
          role: 'tabpanel',
          id: `dshbt-panel-${group.id}`,
          'aria-labelledby': `dshbt-tab-${group.id}`,
        },
        h('section', { className: 'dshbt-section' },
          h('div', { className: 'dshbt-sectionHead' },
            h('h4', { className: 'dshbt-sectionTitle' }, L[group.title]),
            group.hint ? h('p', { className: 'dshbt-sectionHint' }, L[group.hint]) : null,
          ),
          h('div', { className: 'dshbt-grid' }, ...group.fields.map(renderField)),
        ),
        group.id === 'cache' ? credentialsSection : null,
        ),
        h('footer', { className: 'dshbt-footer' },
          h('div', { className: 'dshbt-footerLeft' },
            h('span', {
              className: 'dshbt-footerState' + (!snapshot.writable ? ' dshbt-footerStateReadonly' : dirty ? ' dshbt-footerStateDirty' : ''),
            }, !snapshot.writable ? L.readOnly : dirty ? L.unsaved : L.saved),
            h('span', { className: 'dshbt-footerHint' }, L.footerHint),
            failed ? h('span', { className: 'dshbt-message dshbt-messageError' }, L.saveFailed) : null,
          ),
          h('div', { className: 'dshbt-footerRight' },
            h('button', {
              type: 'button',
              className: 'dshbt-btn',
              disabled: !dirty || saving || !snapshot.writable,
              onClick: onDiscard,
            }, L.discard),
            h('button', {
              type: 'button',
              className: 'dshbt-btn dshbt-btnPrimary',
              disabled: !dirty || invalid || saving || !snapshot.writable,
              onClick: onSave,
            }, saving ? L.saving : L.save),
          ),
        ),
      )
    }

    return {
      inject: ['slots', 'configForms', 'remote', 'remote:credentials'],
      apply(ctx) {
        ctx.effect(() => installStyles(), 'browser-task: settings styles')
        ctx.effect(() => ctx.configForms.whileServed([ENTRY_ID], () => {
          const form = ctx.configForms.get(ENTRY_ID)
          const Card = makeCard(form, ctx.remote?.credentials)
          const disposers = [
            ctx.slots.inject('plugins.row.config', () => ctx.slots.register(
              { name: 'plugins.row.config', key: ROW_KEY },
              Card,
            )),
            ctx.slots.inject('plugins.bundle.config', () => ctx.slots.register(
              { name: 'plugins.bundle.config', key: BUNDLE_KEY },
              Card,
            )),
          ]
          return () => { for (const dispose of disposers) { try { if (typeof dispose === 'function') dispose() } catch { /* ignore */ } } }
        }), 'browser-task: settings page')
      },
    }
  },
})
