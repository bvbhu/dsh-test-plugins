/**
 * Browser half of dsh-bsk-and-search-with-decision-model: the settings page.
 *
 * The page is a normal DSH configuration form over the Host entry `browser-task`.
 * Values come from `ctx.configForms.get('browser-task')` and are written with
 * `form.mutate(...)`, so DSH's config editor persists them to the profile
 * configuration. This plugin owns no settings file and exposes no custom
 * settings HTTP route.
 */
window.__ModuleLoader__.load({
  id: 'dsh-bsk-and-search-with-decision-model',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback, useSyncExternalStore } = React

    // Official form primitives are part of the shared client baseline. Keep a
    // plain fallback so the page still works if a deployment does not expose them.
    let primitives = null
    try { primitives = require('@deepseek-ai/dsh-client-ui-primitives/client') } catch { primitives = null }
    const SettingsForm = primitives && primitives.SettingsForm
    const SettingsValueField = primitives && primitives.SettingsValueField

    const ENTRY_ID = 'browser-task'
    const ROW_KEY = 'dsh-bsk-and-search-with-decision-model#browser-task'
    const BUNDLE_KEY = 'dsh-bsk-and-search-with-decision-model'
    const zh = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase().startsWith('zh')

    const L = zh
      ? {
          title: '基于决策模型的浏览器控制与搜索',
          summary: '决策模型 + BrowserSkill 多步操作；接管 web_search / web_fetch。',
          hint: '这些设置保存在 DSH 的 profile 配置中，保存后立即生效。API Key 等凭据请在 DSH 凭据中心管理，不要写进设置。',
          privacy: '页面正文、截图与图片会发往你启用的搜索引擎、决策模型接口与图搜站点；不要处理不能外传的数据。',
          search: '搜索引擎（web_search）',
          engines: '启用的搜索引擎',
          fallbackOrder: '回退顺序（逗号分隔）',
          searchBudgetMs: '搜索总预算（毫秒）',
          engineTimeoutMs: '单引擎超时（毫秒）',
          blockedDomains: '屏蔽域名（逗号分隔）',
          deepseekSearch: 'DeepSeek 官方搜索（收费）',
          deepseekEnabled: '启用为兜底',
          deepseekMaxPerCall: '每次最多调用次数',
          deepseekDecideByModel: '由决策模型判断是否兜底',
          takeoverSearch: '接管 web_search',
          fetch: '抓取与浏览器路由',
          takeoverFetch: '接管 web_fetch',
          browserRouting: '浏览器路由',
          routingEnabled: '启用浏览器路由',
          reuseOpenTab: '浏览器已打开该页时直接复用',
          fallbackOnHttpFailure: 'HTTP 失败或正文不足时改用浏览器',
          minChars: '正文最少字数',
          browserWaitMs: '浏览器等待时间（毫秒）',
          maxCharsPerPage: '单页最大字符数',
          decision: '决策模型（JEV / TypeSafe System One）',
          preset: '预设',
          endpoint: 'Endpoint（留空用预设默认）',
          model: '模型名（留空用预设默认）',
          keyRef: '凭据引用（留空用预设默认）',
          workspaceId: '阿里云 WorkspaceId',
          region: '阿里云地域',
          timeoutMs: '决策请求超时（毫秒）',
          observationMode: '观察模式',
          doneThreshold: '完成阈值',
          minConfidence: '最低置信度',
          browser: '浏览器（bsk）',
          bskPath: 'bsk 路径',
          bskHome: 'BSK_HOME（留空用默认）',
          manageDaemon: '自动启动 bsk daemon',
          keepOpen: '任务结束后保持会话打开',
          screenshots: '截图模式',
          pageTree: '返回页面树',
          maxSteps: '最大步数',
          maxDurationMs: '最长运行时间（毫秒）',
          maxObservationChars: '单步观察最大字符数',
          maxFinalChars: '最终结果最大字符数',
          maxTargets: '单步最多交互目标',
          maxValues: '候选值上限',
          allowRiskyActions: '允许高风险操作',
          rpcTimeoutMs: 'RPC 超时（毫秒）',
          sessionStartTimeoutMs: '会话启动超时（毫秒）',
          daemonReadyTimeoutMs: 'daemon 启动超时（毫秒）',
          browserId: '浏览器实例 ID（留空用默认）',
          image: '以图搜图',
          imageEngines: '图搜引擎',
          imageMaxResults: '最多结果数',
          imageTimeoutMs: '图搜超时（毫秒）',
          imageMinConfidence: '最低匹配度',
          imageCrop: '裁剪模式',
          ffmpegPath: 'ffmpeg 路径（留空自动探测）',
          proxyUrl: '代理 URL（留空不使用）',
          cache: '缓存与预算',
          cacheEnabled: '启用缓存',
          cacheTtlHours: '缓存有效期（小时）',
          cacheMaxEntries: '缓存条目上限',
          maxSearchesPerTurn: '每轮 web_search 上限（0 不限）',
          maxFetchesPerTurn: '每轮 web_fetch 上限（0 不限）',
          maxCharsPerTurn: '每轮抓取字符上限（0 不限）',
          save: '保存',
          saving: '保存中…',
          saved: '已保存',
          unavailable: '设置暂不可用',
          readOnly: '当前配置为只读',
          saveFailed: '保存失败，请检查填写内容',
          overridden: '已覆盖',
          reset: '恢复默认',
          invalidNumber: '请输入数字',
          credentials: '凭据中心',
          credentialsHint: 'API Key 由 DSH 凭据中心管理（引用名即环境变量名）。已配置的只显示状态，不回显明文。',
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
          search: 'Search engines (web_search)',
          engines: 'Enabled engines',
          fallbackOrder: 'Fallback order (comma separated)',
          searchBudgetMs: 'Total search budget (ms)',
          engineTimeoutMs: 'Per-engine timeout (ms)',
          blockedDomains: 'Blocked domains (comma separated)',
          deepseekSearch: 'DeepSeek Search API (paid)',
          deepseekEnabled: 'Enable as fallback',
          deepseekMaxPerCall: 'Maximum calls per search',
          deepseekDecideByModel: 'Let the decision model decide',
          takeoverSearch: 'Take over web_search',
          fetch: 'Fetch and browser routing',
          takeoverFetch: 'Take over web_fetch',
          browserRouting: 'Browser routing',
          routingEnabled: 'Enable browser routing',
          reuseOpenTab: 'Reuse an already-open tab',
          fallbackOnHttpFailure: 'Use the browser when HTTP fails or text is short',
          minChars: 'Minimum text length',
          browserWaitMs: 'Extra browser wait (ms)',
          maxCharsPerPage: 'Maximum characters per page',
          decision: 'Decision model (JEV / TypeSafe System One)',
          preset: 'Preset',
          endpoint: 'Endpoint (empty = preset default)',
          model: 'Model (empty = preset default)',
          keyRef: 'Credential reference (empty = preset default)',
          workspaceId: 'Aliyun WorkspaceId',
          region: 'Aliyun region',
          timeoutMs: 'Decision timeout (ms)',
          observationMode: 'Observation mode',
          doneThreshold: 'Done threshold',
          minConfidence: 'Minimum confidence',
          browser: 'Browser (bsk)',
          bskPath: 'bsk path',
          bskHome: 'BSK_HOME (empty = default)',
          manageDaemon: 'Start the bsk daemon automatically',
          keepOpen: 'Keep the session open after a task',
          screenshots: 'Screenshot mode',
          pageTree: 'Return the page tree',
          maxSteps: 'Maximum steps',
          maxDurationMs: 'Maximum duration (ms)',
          maxObservationChars: 'Maximum observation characters',
          maxFinalChars: 'Maximum final characters',
          maxTargets: 'Maximum interactive targets',
          maxValues: 'Maximum candidate values',
          allowRiskyActions: 'Allow risky actions',
          rpcTimeoutMs: 'RPC timeout (ms)',
          sessionStartTimeoutMs: 'Session start timeout (ms)',
          daemonReadyTimeoutMs: 'Daemon ready timeout (ms)',
          browserId: 'Browser instance id (empty = default)',
          image: 'Image search',
          imageEngines: 'Image engines',
          imageMaxResults: 'Maximum results',
          imageTimeoutMs: 'Image timeout (ms)',
          imageMinConfidence: 'Minimum match confidence',
          imageCrop: 'Crop mode',
          ffmpegPath: 'ffmpeg path (empty = auto)',
          proxyUrl: 'Proxy URL (empty = none)',
          cache: 'Cache and budgets',
          cacheEnabled: 'Enable cache',
          cacheTtlHours: 'Cache TTL (hours)',
          cacheMaxEntries: 'Maximum cache entries',
          maxSearchesPerTurn: 'web_search calls per turn (0 = unlimited)',
          maxFetchesPerTurn: 'web_fetch calls per turn (0 = unlimited)',
          maxCharsPerTurn: 'Fetched characters per turn (0 = unlimited)',
          save: 'Save',
          saving: 'Saving…',
          saved: 'Saved',
          unavailable: 'Settings are unavailable',
          readOnly: 'This configuration is read-only',
          saveFailed: 'Save failed; check the values',
          overridden: 'Overridden',
          reset: 'Reset',
          invalidNumber: 'Enter a number',
          credentials: 'Credential center',
          credentialsHint: 'API keys are managed by the DSH credential center (the reference name is the environment variable). Configured keys show only their status, never the value.',
          configured: 'Configured',
          notConfigured: 'Not configured',
          saveKey: 'Save key',
          clearKey: 'Clear',
          credentialSaved: 'Credential saved',
          credentialCleared: 'Credential cleared',
          credentialUnsupported: 'This version cannot clear credentials from the page',
        }

    const SEARCH_ENGINES = [
      { id: 'ddg-lite', label: 'DuckDuckGo Lite' },
      { id: 'bing', label: 'Bing' },
      { id: 'searxng', label: 'SearXNG' },
      { id: 'anysearch', label: 'AnySearch' },
      { id: 'deepseek-search', label: 'DeepSeek Search API' },
      { id: 'exa', label: 'Exa' },
      { id: 'tavily', label: 'Tavily' },
      { id: 'keenable', label: 'Keenable' },
      { id: 'parallel', label: 'Parallel' },
    ]
    const IMAGE_ENGINES = [
      { id: 'saucenao', label: 'SauceNAO' },
      { id: 'iqdb', label: 'iqdb' },
      { id: 'tracemoe', label: 'trace.moe' },
      { id: 'ascii2d', label: 'ascii2d' },
      { id: 'yandex', label: 'Yandex' },
      { id: 'lens', label: 'Google Lens' },
      { id: 'deepseek-image', label: 'DeepSeek Image' },
    ]
    const CREDENTIAL_REFS = [
      'ANYSEARCH_API_KEY',
      'DEEPSEEK_API_KEY',
      'SENSENOVA_DECISION_API_KEY',
      'DASHSCOPE_API_KEY',
      'SAUCENAO_API_KEY',
      'EXA_API_KEY',
      'TAVILY_API_KEY',
      'KEENABLE_API_KEY',
      'PARALLEL_API_KEY',
    ]

    const GROUPS = [
      {
        title: 'search',
        fields: [
          { key: 'engines', path: ['engines'], type: 'multi', label: 'engines', options: SEARCH_ENGINES },
          { key: 'fallbackOrder', path: ['fallbackOrder'], type: 'text', label: 'fallbackOrder' },
          { key: 'searchBudgetMs', path: ['searchBudgetMs'], type: 'number', label: 'searchBudgetMs' },
          { key: 'engineTimeoutMs', path: ['engineTimeoutMs'], type: 'number', label: 'engineTimeoutMs' },
          { key: 'blockedDomains', path: ['blockedDomains'], type: 'text', label: 'blockedDomains' },
          { key: 'takeoverSearch', path: ['takeoverSearch'], type: 'boolean', label: 'takeoverSearch' },
          { key: 'deepseekSearch.enabled', path: ['deepseekSearch', 'enabled'], type: 'boolean', label: 'deepseekEnabled', groupLabel: 'deepseekSearch' },
          { key: 'deepseekSearch.maxPerCall', path: ['deepseekSearch', 'maxPerCall'], type: 'number', label: 'deepseekMaxPerCall' },
          { key: 'deepseekSearch.decideByModel', path: ['deepseekSearch', 'decideByModel'], type: 'boolean', label: 'deepseekDecideByModel' },
        ],
      },
      {
        title: 'fetch',
        fields: [
          { key: 'takeoverFetch', path: ['takeoverFetch'], type: 'boolean', label: 'takeoverFetch' },
          { key: 'browserRouting.enabled', path: ['browserRouting', 'enabled'], type: 'boolean', label: 'routingEnabled', groupLabel: 'browserRouting' },
          { key: 'browserRouting.reuseOpenTab', path: ['browserRouting', 'reuseOpenTab'], type: 'boolean', label: 'reuseOpenTab' },
          { key: 'browserRouting.fallbackOnHttpFailure', path: ['browserRouting', 'fallbackOnHttpFailure'], type: 'boolean', label: 'fallbackOnHttpFailure' },
          { key: 'browserRouting.minChars', path: ['browserRouting', 'minChars'], type: 'number', label: 'minChars' },
          { key: 'browserRouting.browserWaitMs', path: ['browserRouting', 'browserWaitMs'], type: 'number', label: 'browserWaitMs' },
          { key: 'maxCharsPerPage', path: ['maxCharsPerPage'], type: 'number', label: 'maxCharsPerPage' },
        ],
      },
      {
        title: 'decision',
        fields: [
          { key: 'decision.preset', path: ['decision', 'preset'], type: 'select', label: 'preset', options: [{ id: 'sensenova', label: 'sensenova' }, { id: 'aliyun', label: 'aliyun' }, { id: 'custom', label: 'custom' }] },
          { key: 'decision.endpoint', path: ['decision', 'endpoint'], type: 'text', label: 'endpoint' },
          { key: 'decision.model', path: ['decision', 'model'], type: 'text', label: 'model' },
          { key: 'decision.keyRef', path: ['decision', 'keyRef'], type: 'text', label: 'keyRef' },
          { key: 'decision.workspaceId', path: ['decision', 'workspaceId'], type: 'text', label: 'workspaceId' },
          { key: 'decision.region', path: ['decision', 'region'], type: 'text', label: 'region' },
          { key: 'decision.timeoutMs', path: ['decision', 'timeoutMs'], type: 'number', label: 'timeoutMs' },
          { key: 'observationMode', path: ['observationMode'], type: 'select', label: 'observationMode', options: [{ id: 'text', label: 'text' }, { id: 'text+image', label: 'text+image' }] },
          { key: 'doneThreshold', path: ['doneThreshold'], type: 'number', label: 'doneThreshold' },
          { key: 'minConfidence', path: ['minConfidence'], type: 'number', label: 'minConfidence' },
        ],
      },
      {
        title: 'browser',
        fields: [
          { key: 'bskPath', path: ['bskPath'], type: 'text', label: 'bskPath' },
          { key: 'bskHome', path: ['bskHome'], type: 'text', label: 'bskHome' },
          { key: 'manageDaemon', path: ['manageDaemon'], type: 'boolean', label: 'manageDaemon' },
          { key: 'keepOpen', path: ['keepOpen'], type: 'boolean', label: 'keepOpen' },
          { key: 'screenshots', path: ['screenshots'], type: 'select', label: 'screenshots', options: [{ id: 'final', label: 'final' }, { id: 'every', label: 'every' }, { id: 'none', label: 'none' }] },
          { key: 'pageTree', path: ['pageTree'], type: 'boolean', label: 'pageTree' },
          { key: 'maxSteps', path: ['maxSteps'], type: 'number', label: 'maxSteps' },
          { key: 'maxDurationMs', path: ['maxDurationMs'], type: 'number', label: 'maxDurationMs' },
          { key: 'maxObservationChars', path: ['maxObservationChars'], type: 'number', label: 'maxObservationChars' },
          { key: 'maxFinalChars', path: ['maxFinalChars'], type: 'number', label: 'maxFinalChars' },
          { key: 'maxTargets', path: ['maxTargets'], type: 'number', label: 'maxTargets' },
          { key: 'maxValues', path: ['maxValues'], type: 'number', label: 'maxValues' },
          { key: 'allowRiskyActions', path: ['allowRiskyActions'], type: 'boolean', label: 'allowRiskyActions' },
          { key: 'rpcTimeoutMs', path: ['rpcTimeoutMs'], type: 'number', label: 'rpcTimeoutMs' },
          { key: 'sessionStartTimeoutMs', path: ['sessionStartTimeoutMs'], type: 'number', label: 'sessionStartTimeoutMs' },
          { key: 'daemonReadyTimeoutMs', path: ['daemonReadyTimeoutMs'], type: 'number', label: 'daemonReadyTimeoutMs' },
          { key: 'browser', path: ['browser'], type: 'text', label: 'browserId' },
        ],
      },
      {
        title: 'image',
        fields: [
          { key: 'imageEngines', path: ['imageEngines'], type: 'multi', label: 'imageEngines', options: IMAGE_ENGINES },
          { key: 'imageMaxResults', path: ['imageMaxResults'], type: 'number', label: 'imageMaxResults' },
          { key: 'imageTimeoutMs', path: ['imageTimeoutMs'], type: 'number', label: 'imageTimeoutMs' },
          { key: 'imageMinConfidence', path: ['imageMinConfidence'], type: 'number', label: 'imageMinConfidence' },
          { key: 'imageCrop', path: ['imageCrop'], type: 'select', label: 'imageCrop', options: [{ id: 'full', label: 'full' }, { id: 'top', label: 'top' }] },
          { key: 'ffmpegPath', path: ['ffmpegPath'], type: 'text', label: 'ffmpegPath' },
          { key: 'proxyUrl', path: ['proxyUrl'], type: 'text', label: 'proxyUrl' },
        ],
      },
      {
        title: 'cache',
        fields: [
          { key: 'cacheEnabled', path: ['cacheEnabled'], type: 'boolean', label: 'cacheEnabled' },
          { key: 'cacheTtlHours', path: ['cacheTtlHours'], type: 'number', label: 'cacheTtlHours' },
          { key: 'cacheMaxEntries', path: ['cacheMaxEntries'], type: 'number', label: 'cacheMaxEntries' },
          { key: 'maxSearchesPerTurn', path: ['maxSearchesPerTurn'], type: 'number', label: 'maxSearchesPerTurn' },
          { key: 'maxFetchesPerTurn', path: ['maxFetchesPerTurn'], type: 'number', label: 'maxFetchesPerTurn' },
          { key: 'maxCharsPerTurn', path: ['maxCharsPerTurn'], type: 'number', label: 'maxCharsPerTurn' },
        ],
      },
    ]
    const FIELDS = GROUPS.flatMap((group) => group.fields)
    const FIELD_BY_KEY = new Map(FIELDS.map((field) => [field.key, field]))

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
    function isObject(v) { return v !== null && typeof v === 'object' && !Array.isArray(v) }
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

    const css = {
      group: { marginTop: 18 },
      groupTitle: { fontWeight: 600, fontSize: 14, marginBottom: 6 },
      field: { margin: '10px 0' },
      head: { display: 'flex', alignItems: 'center', gap: 8, marginBottom: 4, flexWrap: 'wrap' },
      label: { fontSize: 13, fontWeight: 500 },
      hint: { fontSize: 12, opacity: 0.72, margin: '2px 0 0' },
      input: { padding: '5px 8px', border: '1px solid var(--border-color, #d0d7de)', borderRadius: 6, minWidth: 280, fontSize: 13, background: 'var(--bg-default, transparent)', color: 'inherit' },
      select: { padding: '5px 8px', border: '1px solid var(--border-color, #d0d7de)', borderRadius: 6, minWidth: 220, fontSize: 13, background: 'var(--bg-default, transparent)', color: 'inherit' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: 4, margin: '2px 10px 2px 0', fontSize: 12 },
      reset: { border: 0, background: 'none', color: 'var(--link-color, #1f6feb)', cursor: 'pointer', fontSize: 12, padding: 0 },
      tag: { fontSize: 11, opacity: 0.65 },
      error: { color: '#cf222e', fontSize: 12 },
      ok: { color: '#1a7f37', fontSize: 12 },
      box: { border: '1px solid var(--border-color, #d0d7de)', borderRadius: 8, padding: 16, margin: '8px 0' },
    }

    function LabelHead({ field, overridden, disabled, onReset }) {
      return h('div', { style: css.head },
        h('label', { htmlFor: `bt-${field.key}`, style: css.label }, L[field.label] || field.key),
        overridden ? h('button', { type: 'button', style: css.reset, disabled, onClick: onReset }, L.reset) : null,
      )
    }

    function SimpleInput({ field, text, invalid, disabled, onEdit }) {
      return h('input', {
        id: `bt-${field.key}`,
        type: 'text',
        style: css.input,
        value: text,
        disabled,
        'aria-invalid': invalid || undefined,
        onChange: (event) => onEdit(event.target.value),
      })
    }

    function ValueField({ field, text, invalid, overridden, disabled, onEdit, onReset }) {
      if (SettingsValueField) {
        return h(SettingsValueField, {
          id: `bt-${field.key}`,
          label: L[field.label] || field.key,
          hint: '',
          text,
          overridden,
          invalid,
          overriddenLabel: L.overridden,
          resetLabel: L.reset,
          invalidLabel: L.invalidNumber,
          numeric: field.type === 'number',
          disabled,
          onEdit,
          onReset,
        })
      }
      return h('div', { style: css.field },
        h(LabelHead, { field, overridden, disabled, onReset }),
        h(SimpleInput, { field, text, invalid, disabled, onEdit }),
        invalid ? h('p', { style: css.error }, L.invalidNumber) : null,
      )
    }

    function ChoiceField({ field, value, disabled, overridden, onEdit, onReset }) {
      let control
      if (field.type === 'boolean') {
        control = h('input', {
          id: `bt-${field.key}`,
          type: 'checkbox',
          checked: Boolean(value),
          disabled,
          onChange: (event) => onEdit(event.target.checked),
        })
      } else if (field.type === 'select') {
        const current = value === undefined || value === null ? '' : String(value)
        control = h('select', {
          id: `bt-${field.key}`,
          style: css.select,
          value: current,
          disabled,
          onChange: (event) => onEdit(event.target.value),
        }, ...(field.options || []).map((opt) => h('option', { key: opt.id, value: opt.id }, opt.label)))
      } else {
        const selected = Array.isArray(value) ? value : []
        control = h('div', { id: `bt-${field.key}` },
          ...(field.options || []).map((opt) => h('label', { key: opt.id, style: css.chip },
            h('input', {
              type: 'checkbox',
              checked: selected.includes(opt.id),
              disabled,
              onChange: () => {
                const next = selected.includes(opt.id) ? selected.filter((id) => id !== opt.id) : [...selected, opt.id]
                onEdit(next)
              },
            }),
            opt.label,
          )),
        )
      }
      return h('div', { style: css.field },
        h(LabelHead, { field, overridden, disabled, onReset }),
        control,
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
      const [notice, setNotice] = useState('')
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

      const setCredential = async (ref) => {
        const value = String(credInputs[ref] || '').trim()
        if (!value || !credentials || typeof credentials.set !== 'function') return
        setCredBusy(true)
        setCredError('')
        setCredNotice('')
        try {
          await credentials.set(ref, value)
          setCredInputs((prev) => ({ ...prev, [ref]: '' }))
          await refreshCredentials()
          setCredNotice(L.credentialSaved)
        } catch (error) {
          setCredError(String(error?.message || error))
        } finally {
          setCredBusy(false)
        }
      }

      const clearCredential = async (ref) => {
        if (!credentials || typeof credentials.unset !== 'function') {
          setCredError(L.credentialUnsupported)
          return
        }
        setCredBusy(true)
        setCredError('')
        setCredNotice('')
        try {
          await credentials.unset(ref)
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
        setNotice('')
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
        setNotice('')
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
        setNotice('')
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
      const state = {
        available: snapshot.status === 'ready',
        writable: Boolean(snapshot.writable),
        dirty,
        invalid,
        saving,
        failed,
      }
      const labels = {
        unavailable: L.unavailable,
        readOnly: L.readOnly,
        saveFailed: L.saveFailed,
        save: L.save,
        saving: L.saving,
      }

      const onSave = async () => {
        if (saving || invalid || !snapshot.writable) return
        const pending = buildOps()
        if (pending.length === 0) { setTouched(false); return }
        setSaving(true)
        setFailed(false)
        setNotice('')
        try {
          const accepted = await form.mutate(pending, snapshot.revision)
          if (accepted) {
            setTouched(false)
            setResetPaths(new Set())
            setNumberText({})
            setNotice(L.saved)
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
        setNotice('')
      }

      const body = [
        h('div', { key: 'hint', style: css.hint }, L.hint),
        h('div', { key: 'privacy', style: css.hint }, L.privacy),
      ]
      for (const group of GROUPS) {
        const children = []
        for (const field of group.fields) {
          const value = field.type === 'number'
            ? (numberText[field.key] !== undefined ? numberText[field.key] : String(getPath(draft, field.path) ?? ''))
            : getPath(draft, field.path)
          const overridden = isOverridden(field)
          const disabled = !snapshot.writable || saving
          if (field.type === 'text' || field.type === 'number') {
            children.push(h(ValueField, {
              key: field.key,
              field,
              text: value === undefined || value === null ? '' : String(value),
              invalid: numberInvalid(field),
              overridden,
              disabled,
              onEdit: (text) => (field.type === 'number' ? editNumber(field, text) : update(field, text)),
              onReset: () => resetField(field),
            }))
          } else {
            children.push(h(ChoiceField, {
              key: field.key,
              field,
              value,
              disabled,
              overridden,
              onEdit: (next) => update(field, next),
              onReset: () => resetField(field),
            }))
          }
        }
        body.push(h('div', { key: group.title, style: css.group },
          h('div', { style: css.groupTitle }, L[group.title]),
          ...children,
        ))
      }
      if (credentials) {
        body.push(h('div', { key: 'credentials', style: css.group },
          h('div', { style: css.groupTitle }, L.credentials),
          h('div', { style: css.hint }, L.credentialsHint),
          ...CREDENTIAL_REFS.map((ref) => {
            const view = credViews[ref] || {}
            const configured = Boolean(view.configured)
            const writable = view.writable !== false
            return h('div', { key: ref, style: { ...css.field, display: 'flex', alignItems: 'center', gap: 8, flexWrap: 'wrap' } },
              h('span', { style: { ...css.label, fontFamily: 'ui-monospace, monospace' } }, ref),
              h('span', { style: css.tag }, configured ? L.configured : L.notConfigured),
              h('input', {
                type: 'password',
                autoComplete: 'new-password',
                style: { ...css.input, minWidth: 200 },
                value: credInputs[ref] || '',
                disabled: credBusy || !writable,
                onChange: (event) => setCredInputs((prev) => ({ ...prev, [ref]: event.target.value })),
              }),
              h('button', {
                type: 'button',
                disabled: credBusy || !credInputs[ref] || !writable,
                onClick: () => setCredential(ref),
              }, L.saveKey),
              h('button', {
                type: 'button',
                disabled: credBusy || !configured || !writable,
                onClick: () => clearCredential(ref),
              }, L.clearKey),
            )
          }),
          credError ? h('div', { style: css.error }, credError) : null,
          credNotice ? h('div', { style: css.ok }, credNotice) : null,
        ))
      }
      if (notice) body.push(h('div', { key: 'notice', style: css.ok }, notice))

      const content = SettingsForm
        ? h(SettingsForm, { flushStart: true, labels, state, onSave, onDiscard }, ...body)
        : h('div', { style: css.box },
            ...body,
            h('button', { type: 'button', disabled: !state.dirty || state.invalid || state.saving || !state.writable, onClick: onSave }, state.saving ? L.saving : L.save),
          )
      return content
    }

    return {
      inject: ['slots', 'configForms', 'remote', 'remote:credentials'],
      apply(ctx) {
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
