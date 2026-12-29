/**
 * Browser half of dsh-bsk-and-search-with-decision-model: the settings card.
 *
 * Reads and writes the host bridge in `src/settings/bridge.mjs`:
 *   GET  /api/dsh-bsk-and-search/state
 *   POST /api/dsh-bsk-and-search/save
 *   POST /api/dsh-bsk-and-search/key        { action: 'set' | 'clear', ref, value? }
 *   POST /api/dsh-bsk-and-search/cache/clear
 *   POST /api/dsh-bsk-and-search/probe
 */
window.__ModuleLoader__.load({
  id: 'dsh-bsk-and-search-with-decision-model',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const PREFIX = '/api/dsh-bsk-and-search'
    const zh = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase().startsWith('zh')

    const T = zh
      ? {
          title: '浏览器操作任务',
          hint: '决策模型 + BrowserSkill 多步操作；搜索与抓取由本插件接管，抓不到时自动改用浏览器。',
          privacy: '页面正文、截图与图片会发往你启用的搜索引擎、决策模型接口与图搜站点；不要处理不能外传的数据。',
          engines: '搜索引擎（web_search）',
          takeover: '接管官方工具',
          takeoverSearch: '接管 web_search（输出格式不变）',
          takeoverFetch: '接管 web_fetch（HTTP 优先，浏览器兜底）',
          routing: '浏览器路由',
          reuseTab: '浏览器里已打开该页时直接复用',
          fallbackHttp: 'HTTP 失败或内容不足时改用浏览器',
          minChars: '正文最少字数',
          deepseek: 'DeepSeek 官方搜索（收费，5 元/1000 次）',
          deepseekEnable: '启用为兜底（由决策模型判断，每次最多一次）',
          decision: '决策模型（JEV / TypeSafe System One）',
          preset: '预设',
          endpoint: 'Endpoint',
          model: '模型名',
          keyRef: '凭据引用',
          workspace: '阿里云 WorkspaceId',
          region: '阿里云地域',
          observation: '观察模式',
          maxSteps: '最大步数',
          doneThreshold: '完成阈值',
          minConfidence: '最低置信度',
          browser: '浏览器（bsk）',
          bskPath: 'bsk 路径',
          keepOpen: '任务结束保持会话打开',
          screenshots: '截图模式',
          image: '图搜',
          imageEngines: '图搜引擎',
          ffmpeg: 'ffmpeg 路径（留空自动探测）',
          cache: '缓存与预算',
          cacheEnabled: '启用缓存',
          cacheTtl: '缓存有效期（小时）',
          cacheClear: '清空缓存',
          keys: '凭据中心',
          keysHint: 'Key 存到 DSH 凭据中心（引用名即环境变量名）。已配置的只显示掩码。',
          keySet: '已配置',
          keyNone: '未配置',
          save: '保存',
          saved: '已保存',
          reload: '刷新',
          probe: '探活',
          clear: '清除',
          set: '保存 Key',
          loading: '加载中…',
        }
      : {
          title: 'Browser task',
          hint: 'Decision-model + BrowserSkill multi-step tasks; this plugin takes over web_search and web_fetch with a browser fallback.',
          privacy: 'Page text, screenshots and images are sent to the search engines, decision endpoint and image-search sites you enable.',
          engines: 'Search engines (web_search)',
          takeover: 'Take over official tools',
          takeoverSearch: 'Take over web_search (same output format)',
          takeoverFetch: 'Take over web_fetch (HTTP first, browser fallback)',
          routing: 'Browser routing',
          reuseTab: 'Reuse an already-open tab',
          fallbackHttp: 'Use the browser when HTTP fails or is too short',
          minChars: 'Minimum text length',
          deepseek: 'DeepSeek Search API (paid, $0.7 / 1000)',
          deepseekEnable: 'Enable as fallback (decision model decides, max once per call)',
          decision: 'Decision model (JEV / TypeSafe System One)',
          preset: 'Preset',
          endpoint: 'Endpoint',
          model: 'Model',
          keyRef: 'Key reference',
          workspace: 'Aliyun WorkspaceId',
          region: 'Aliyun region',
          observation: 'Observation mode',
          maxSteps: 'Max steps',
          doneThreshold: 'Done threshold',
          minConfidence: 'Min confidence',
          browser: 'Browser (bsk)',
          bskPath: 'bsk path',
          keepOpen: 'Keep session open after task',
          screenshots: 'Screenshots',
          image: 'Image search',
          imageEngines: 'Image engines',
          ffmpeg: 'ffmpeg path (empty = auto)',
          cache: 'Cache & budgets',
          cacheEnabled: 'Enable cache',
          cacheTtl: 'Cache TTL (hours)',
          cacheClear: 'Clear cache',
          keys: 'Credential center',
          keysHint: 'Keys are stored in the DSH credential center (reference name = env var). Configured keys show only a mask.',
          keySet: 'configured',
          keyNone: 'not set',
          save: 'Save',
          saved: 'Saved',
          reload: 'Reload',
          probe: 'Probe',
          clear: 'Clear',
          set: 'Save key',
          loading: 'Loading…',
        }

    const styles = {
      box: { border: '1px solid var(--border-color, #d0d7de)', borderRadius: 8, padding: 16, margin: '8px 0', fontSize: 13, lineHeight: 1.5 },
      title: { fontWeight: 600, fontSize: 15, marginBottom: 4 },
      hint: { color: 'var(--text-secondary, #57606a)', fontSize: 12 },
      privacy: { background: 'var(--bg-subtle, #fff8c5)', borderRadius: 6, padding: '8px 10px', margin: '8px 0', fontSize: 12 },
      section: { marginTop: 14 },
      sectionTitle: { fontWeight: 600, marginBottom: 6 },
      row: { display: 'flex', alignItems: 'center', gap: 8, margin: '6px 0', flexWrap: 'wrap' },
      label: { minWidth: 180 },
      input: { padding: '4px 8px', border: '1px solid var(--border-color, #d0d7de)', borderRadius: 6, minWidth: 260, fontSize: 13 },
      small: { width: 90 },
      button: { padding: '5px 12px', border: '1px solid var(--border-color, #d0d7de)', borderRadius: 6, background: 'var(--bg-default, #f6f8fa)', cursor: 'pointer', fontSize: 13 },
      primary: { background: '#1f6feb', color: '#fff', borderColor: '#1f6feb' },
      error: { color: '#cf222e', marginTop: 8 },
      ok: { color: '#1a7f37', marginTop: 8 },
      mono: { fontFamily: 'ui-monospace, monospace', fontSize: 12, color: 'var(--text-secondary, #57606a)' },
      chip: { display: 'inline-flex', alignItems: 'center', gap: 4, margin: '2px 6px 2px 0', fontSize: 12 },
    }

    async function api(path, options) {
      const response = await fetch(`${PREFIX}${path}`, options)
      const data = await response.json().catch(() => ({}))
      if (!response.ok || data.ok === false) throw new Error(data.error || `HTTP ${response.status}`)
      return data
    }

    function Card() {
      const [state, setState] = useState(null)
      const [draft, setDraft] = useState(null)
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [message, setMessage] = useState('')
      const [keyInputs, setKeyInputs] = useState({})

      const load = useCallback(async () => {
        setBusy(true)
        setError('')
        try {
          const data = await api('/state')
          setState(data)
          setDraft(data.settings)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => { load() }, [load])

      const set = (path, value) => {
        setDraft((prev) => {
          const next = JSON.parse(JSON.stringify(prev || {}))
          let target = next
          const parts = path.split('.')
          for (let i = 0; i < parts.length - 1; i += 1) {
            if (!target[parts[i]] || typeof target[parts[i]] !== 'object') target[parts[i]] = {}
            target = target[parts[i]]
          }
          target[parts[parts.length - 1]] = value
          return next
        })
      }

      const toggleList = (path, id) => {
        const current = path.split('.').reduce((o, k) => (o ? o[k] : undefined), draft) || []
        const next = current.includes(id) ? current.filter((x) => x !== id) : [...current, id]
        set(path, next)
      }

      const save = async () => {
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const data = await api('/save', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ settings: draft }) })
          setState(data)
          setDraft(data.settings)
          setMessage(T.saved)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const keyAction = async (ref, action) => {
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const body = { action, ref }
          if (action === 'set') body.value = String(keyInputs[ref] || '').trim()
          const data = await api('/key', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) })
          setState(data)
          if (action === 'set') setKeyInputs((prev) => ({ ...prev, [ref]: '' }))
          setMessage(T.saved)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const clearCache = async () => {
        setBusy(true)
        setError('')
        try {
          await api('/cache/clear', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          await load()
          setMessage(T.saved)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      const probe = async () => {
        setBusy(true)
        setError('')
        try {
          const data = await api('/probe', { method: 'POST', headers: { 'content-type': 'application/json' }, body: '{}' })
          setMessage(`bsk daemon: ${data.bskDaemon ? 'ok' : 'unavailable'}; ffmpeg: ${data.ffmpeg?.ok ? data.ffmpeg.path : 'not found'}; decision: ${data.decision?.preset}`)
        } catch (e) {
          setError(String(e.message || e))
        } finally {
          setBusy(false)
        }
      }

      if (!state || !draft) {
        return h('div', { style: styles.box }, error ? h('div', { style: styles.error }, error) : h('div', { style: styles.hint }, T.loading))
      }

      const row = (label, control) => h('div', { style: styles.row }, h('span', { style: styles.label }, label), control)
      const text = (path, placeholder = '') => h('input', {
        style: styles.input,
        type: 'text',
        value: draft[path.split('.')[0]]?.[path.split('.')[1]] ?? path.split('.').reduce((o, k) => (o ? o[k] : ''), draft) ?? '',
        placeholder,
        onChange: (e) => set(path, e.target.value),
      })
      const num = (path, width) => h('input', {
        style: { ...styles.input, ...(width ? { width } : styles.small) },
        type: 'number',
        value: path.split('.').reduce((o, k) => (o ? o[k] : ''), draft) ?? '',
        onChange: (e) => set(path, Number(e.target.value)),
      })
      const check = (path) => h('input', {
        type: 'checkbox',
        checked: Boolean(path.split('.').reduce((o, k) => (o ? o[k] : false), draft)),
        onChange: (e) => set(path, e.target.checked),
      })
      const select = (path, options) => {
        const current = path.split('.').reduce((o, k) => (o ? o[k] : ''), draft)
        return h('select', { style: styles.input, value: current ?? '', onChange: (e) => set(path, e.target.value) },
          ...options.map((opt) => h('option', { key: opt, value: opt }, opt)))
      }

      const keyRefs = ['ANYSEARCH_API_KEY', 'DEEPSEEK_API_KEY', 'SENSENOVA_DECISION_API_KEY', 'DASHSCOPE_API_KEY', 'SAUCENAO_API_KEY']

      return h('div', { style: styles.box },
        h('div', { style: styles.title }, T.title),
        h('div', { style: styles.hint }, T.hint),
        h('div', { style: styles.privacy }, T.privacy),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.engines),
          h('div', null, ...(state.searchEngines || []).map((engine) => h('label', { key: engine.id, style: styles.chip },
            h('input', { type: 'checkbox', checked: (draft.engines || []).includes(engine.id), onChange: () => toggleList('engines', engine.id) }),
            `${engine.label}${engine.cost === 'paid' ? ' (paid)' : ''}`))),
          row(T.deepseekEnable, check('deepseekSearch.enabled')),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.takeover),
          row(T.takeoverSearch, check('takeoverSearch')),
          row(T.takeoverFetch, check('takeoverFetch')),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.routing),
          row(T.reuseTab, check('browserRouting.reuseOpenTab')),
          row(T.fallbackHttp, check('browserRouting.fallbackOnHttpFailure')),
          row(T.minChars, num('browserRouting.minChars')),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.decision),
          row(T.preset, select('decision.preset', ['sensenova', 'aliyun', 'custom'])),
          row(T.endpoint, text('decision.endpoint', 'https://…/systemone')),
          row(T.model, text('decision.model')),
          row(T.keyRef, text('decision.keyRef', 'SENSENOVA_DECISION_API_KEY')),
          row(T.workspace, text('decision.workspaceId')),
          row(T.region, text('decision.region')),
          row(T.observation, select('observationMode', ['text', 'text+image'])),
          row(T.maxSteps, num('maxSteps')),
          row(T.doneThreshold, num('doneThreshold')),
          row(T.minConfidence, num('minConfidence')),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.browser),
          row(T.bskPath, text('bskPath', 'bsk')),
          row(T.keepOpen, check('keepOpen')),
          row(T.screenshots, select('screenshots', ['final', 'every', 'none'])),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.image),
          h('div', null, ...(state.imageEngines || []).map((engine) => h('label', { key: engine.id, style: styles.chip },
            h('input', { type: 'checkbox', checked: (draft.imageEngines || []).includes(engine.id), onChange: () => toggleList('imageEngines', engine.id) }),
            engine.label))),
          row(T.ffmpeg, text('ffmpegPath', 'ffmpeg')),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.cache),
          row(T.cacheEnabled, check('cacheEnabled')),
          row(T.cacheTtl, num('cacheTtlHours')),
          h('div', { style: styles.row },
            h('span', { style: styles.hint }, `${state.cache?.entries ?? 0} entries`),
            h('button', { style: styles.button, type: 'button', disabled: busy, onClick: clearCache }, T.cacheClear)),
        ),

        h('div', { style: styles.section },
          h('div', { style: styles.sectionTitle }, T.keys),
          h('div', { style: styles.hint }, T.keysHint),
          ...keyRefs.map((ref) => {
            const info = (state.keys || {})[ref] || {}
            return h('div', { key: ref, style: styles.row },
              h('span', { style: { ...styles.label, ...styles.mono } }, ref),
              h('span', { style: styles.hint }, info.configured ? `${T.keySet}${info.masked ? ` (${info.masked})` : ''}` : T.keyNone),
              h('input', { style: { ...styles.input, minWidth: 200 }, type: 'password', placeholder: '…', value: keyInputs[ref] || '', onChange: (e) => setKeyInputs((prev) => ({ ...prev, [ref]: e.target.value })) }),
              h('button', { style: styles.button, type: 'button', disabled: busy || !keyInputs[ref], onClick: () => keyAction(ref, 'set') }, T.set),
              h('button', { style: styles.button, type: 'button', disabled: busy || !info.configured, onClick: () => keyAction(ref, 'clear') }, T.clear))
          }),
        ),

        h('div', { style: styles.row },
          h('button', { style: { ...styles.button, ...styles.primary }, type: 'button', disabled: busy, onClick: save }, T.save),
          h('button', { style: styles.button, type: 'button', disabled: busy, onClick: load }, T.reload),
          h('button', { style: styles.button, type: 'button', disabled: busy, onClick: probe }, T.probe),
          h('span', { style: styles.mono }, state.root || ''),
        ),
        error ? h('div', { style: styles.error }, error) : null,
        message ? h('div', { style: styles.ok }, message) : null,
      )
    }

    function summaryText() {
      return zh ? '浏览器操作任务：决策模型 + BrowserSkill 多步操作；接管 web_search/web_fetch。' : 'Browser task: decision-model + BrowserSkill multi-step operations; takes over web_search/web_fetch.'
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            { name: 'plugins.row.config', key: 'dsh-bsk-and-search-with-decision-model#browser-task' },
            (slotProps) => (slotProps && slotProps.view === 'summary' ? summaryText() : h(Card, null)),
          ),
        )
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-bsk-and-search-with-decision-model' },
            (slotProps) => (slotProps && slotProps.view === 'summary' ? summaryText() : h(Card, null)),
          ),
        )
      },
    }
  },
})
