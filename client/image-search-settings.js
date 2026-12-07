/**
 * Browser half of dsh-image-search: the settings card.
 *
 * Reads and writes the host bridge in `src/settings-bridge.mjs`:
 *   GET  /api/dsh-image-search/state
 *   POST /api/dsh-image-search/save
 *   POST /api/dsh-image-search/key        { action: 'set' | 'clear', value? }
 *   POST /api/dsh-image-search/cache/clear
 *
 * No build step: the client module loader loads this file as-is.
 */
window.__ModuleLoader__.load({
  id: 'dsh-image-search',
  factory(require) {
    const React = require('react')
    const h = React.createElement
    const { useState, useEffect, useCallback } = React

    const PREFIX = '/api/dsh-image-search'
    const zh = String((typeof navigator !== 'undefined' && navigator.language) || '').toLowerCase().startsWith('zh')

    const T = zh
      ? {
          title: '以图搜图',
          hint: '引擎并行执行；相似度低时只给线索，不硬下结论。',
          privacy: '每个启用的引擎都会通过网络收到图片本体（或图片 URL）。不要用它搜不能外传的图片。',
          engines: '引擎',
          uploads: '上传图片',
          urlOnly: '仅公网 URL',
          defaults: '默认参数',
          maxResults: '每引擎结果数',
          timeoutMs: '超时（毫秒）',
          minConfidence: '可信阈值（%）',
          crop: '输入预处理',
          cropFull: '整张图',
          cropTop: '只取上半身（需要 ffmpeg）',
          cache: '缓存',
          cacheEnabled: '启用缓存',
          cacheTtl: '缓存有效期（小时）',
          cacheClear: '清空缓存',
          entries: '条',
          tools: '本机工具',
          ffmpeg: 'ffmpeg 路径（留空自动探测）',
          ffmpegOk: '已检测到',
          ffmpegNo: '未找到',
          proxy: '代理（http://…，可选）',
          key: 'SauceNAO API Key（可选，提高成功率）',
          keySet: '已保存',
          keyEnv: '环境变量优先',
          keyNone: '未配置',
          save: '保存',
          saved: '已保存',
          reload: '刷新',
          clear: '清除',
          loading: '加载中…',
        }
      : {
          title: 'Reverse image search',
          hint: 'Engines run in parallel; weak matches are reported as leads, not answers.',
          privacy: 'Every enabled engine receives the image bytes (or its URL). Do not use it for images you must not disclose.',
          engines: 'Engines',
          uploads: 'uploads the image',
          urlOnly: 'public URL only',
          defaults: 'Defaults',
          maxResults: 'Results per engine',
          timeoutMs: 'Timeout (ms)',
          minConfidence: 'Reliable-match threshold (%)',
          crop: 'Input crop',
          cropFull: 'Whole image',
          cropTop: 'Top half (needs ffmpeg)',
          cache: 'Cache',
          cacheEnabled: 'Cache results',
          cacheTtl: 'Cache TTL (hours)',
          cacheClear: 'Clear cache',
          entries: 'entries',
          tools: 'Local tools',
          ffmpeg: 'ffmpeg path (empty = auto-detect)',
          ffmpegOk: 'detected',
          ffmpegNo: 'not found',
          proxy: 'Proxy (http://…, optional)',
          key: 'SauceNAO API key (optional, raises the limit)',
          keySet: 'stored',
          keyEnv: 'environment variable wins',
          keyNone: 'not set',
          save: 'Save',
          saved: 'Saved',
          reload: 'Reload',
          clear: 'Clear',
          loading: 'Loading…',
        }

    const styles = {
      root: { display: 'flex', flexDirection: 'column', gap: 14, fontSize: 13, lineHeight: 1.5 },
      title: { fontSize: 14, fontWeight: 600 },
      hint: { opacity: 0.65 },
      warn: {
        border: '1px solid var(--dsh-warning, #b7791f)',
        borderRadius: 10,
        padding: '8px 10px',
        fontSize: 12,
      },
      box: { border: '1px solid var(--dsh-border, rgba(127,127,127,.28))', borderRadius: 10, padding: '10px 12px' },
      boxTitle: { fontSize: 12, fontWeight: 600, marginBottom: 6, opacity: 0.85 },
      row: { display: 'flex', gap: 8, alignItems: 'center', flexWrap: 'wrap' },
      grid: { display: 'grid', gridTemplateColumns: 'repeat(auto-fit, minmax(180px, 1fr))', gap: 10 },
      label: { display: 'flex', flexDirection: 'column', gap: 4, fontSize: 12 },
      engineRow: { display: 'flex', gap: 8, alignItems: 'flex-start', padding: '4px 0' },
      input: {
        width: '100%',
        boxSizing: 'border-box',
        padding: '4px 6px',
        fontSize: 12,
        color: 'inherit',
        background: 'transparent',
        border: '1px solid var(--dsh-border, rgba(127,127,127,.35))',
        borderRadius: 6,
      },
      select: {
        padding: '4px 6px',
        fontSize: 12,
        color: 'inherit',
        background: 'transparent',
        border: '1px solid var(--dsh-border, rgba(127,127,127,.35))',
        borderRadius: 6,
      },
      button: {
        padding: '3px 10px',
        fontSize: 12,
        cursor: 'pointer',
        color: 'inherit',
        background: 'transparent',
        border: '1px solid var(--dsh-border, rgba(127,127,127,.45))',
        borderRadius: 6,
      },
      primary: { fontWeight: 600 },
      error: { color: 'var(--dsh-danger, #d9534f)' },
      ok: { color: 'var(--dsh-success, #2e7d32)' },
      mono: { fontFamily: 'ui-monospace, SFMono-Regular, Consolas, monospace', fontSize: 11, opacity: 0.75, wordBreak: 'break-all' },
    }

    async function call(path, init) {
      const response = await fetch(PREFIX + path, {
        ...init,
        headers: { 'content-type': 'application/json', ...(init && init.headers) },
      })
      let body = null
      try {
        body = await response.json()
      } catch {}
      if (!response.ok || !body || body.ok === false) throw new Error((body && body.error) || `HTTP ${response.status}`)
      return body
    }

    function numberField(label, value, onChange) {
      return h(
        'label',
        { style: styles.label },
        label,
        h('input', {
          style: styles.input,
          type: 'number',
          value: value == null ? '' : String(value),
          onChange: (event) => onChange(event.target.value === '' ? '' : Number(event.target.value)),
        }),
      )
    }

    function textField(label, value, onChange, placeholder) {
      return h(
        'label',
        { style: styles.label },
        label,
        h('input', {
          style: styles.input,
          value: value == null ? '' : String(value),
          placeholder: placeholder || '',
          onChange: (event) => onChange(event.target.value),
        }),
      )
    }

    function Card() {
      const [state, setState] = useState(null)
      const [form, setForm] = useState(null)
      const [keyInput, setKeyInput] = useState('')
      const [busy, setBusy] = useState(false)
      const [error, setError] = useState('')
      const [message, setMessage] = useState('')

      const applyState = useCallback((next) => {
        setState(next)
        setForm((current) => (current ? current : { ...next.settings }))
      }, [])

      const load = useCallback(async () => {
        setBusy(true)
        setError('')
        try {
          const next = await call('/state', { method: 'GET', headers: {} })
          setState(next)
          setForm({ ...next.settings })
        } catch (problem) {
          setError(String(problem.message || problem))
        } finally {
          setBusy(false)
        }
      }, [])

      useEffect(() => {
        load()
      }, [load])

      const patch = (name, value) => setForm((current) => ({ ...current, [name]: value }))

      const toggleEngine = (id) => {
        setForm((current) => {
          const set = new Set(current.engines || [])
          if (set.has(id)) set.delete(id)
          else set.add(id)
          return { ...current, engines: [...set] }
        })
      }

      const save = async () => {
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const next = await call('/save', { method: 'POST', body: JSON.stringify({ settings: form }) })
          setState(next)
          setForm({ ...next.settings })
          setMessage(T.saved)
        } catch (problem) {
          setError(String(problem.message || problem))
        } finally {
          setBusy(false)
        }
      }

      const keyAction = async (action, value) => {
        setBusy(true)
        setError('')
        setMessage('')
        try {
          const next = await call('/key', { method: 'POST', body: JSON.stringify({ action, value }) })
          setState(next)
          if (action === 'set') setKeyInput('')
        } catch (problem) {
          setError(String(problem.message || problem))
        } finally {
          setBusy(false)
        }
      }

      const clearCache = async () => {
        setBusy(true)
        setError('')
        try {
          await call('/cache/clear', { method: 'POST', body: '{}' })
          await load()
        } catch (problem) {
          setError(String(problem.message || problem))
        } finally {
          setBusy(false)
        }
      }

      if (!state || !form) {
        return h('div', { style: styles.root }, h('div', { style: styles.title }, T.title), h('div', { style: styles.hint }, error || T.loading))
      }

      const keyState = state.key || {}
      const ffmpeg = state.ffmpeg || {}

      return h(
        'div',
        { style: styles.root },
        h('div', { style: styles.row }, h('div', { style: styles.title }, T.title), h('span', { style: styles.hint }, T.hint)),
        h('div', { style: styles.warn }, T.privacy),

        h(
          'div',
          { style: styles.box },
          h('div', { style: styles.boxTitle }, T.engines),
          ...(state.engines || []).map((engine) =>
            h(
              'div',
              { key: engine.id, style: styles.engineRow },
              h('input', {
                type: 'checkbox',
                checked: (form.engines || []).includes(engine.id),
                onChange: () => toggleEngine(engine.id),
                disabled: busy,
              }),
              h(
                'div',
                null,
                h('div', null, `${engine.label} · `, h('span', { style: styles.hint }, engine.needs === 'url' ? T.urlOnly : T.uploads)),
                h('div', { style: styles.hint }, engine.note),
              ),
            ),
          ),
        ),

        h(
          'div',
          { style: styles.box },
          h('div', { style: styles.boxTitle }, T.defaults),
          h(
            'div',
            { style: styles.grid },
            numberField(T.maxResults, form.maxResults, (value) => patch('maxResults', value)),
            numberField(T.timeoutMs, form.timeoutMs, (value) => patch('timeoutMs', value)),
            numberField(T.minConfidence, form.minConfidence, (value) => patch('minConfidence', value)),
            h(
              'label',
              { style: styles.label },
              T.crop,
              h(
                'select',
                { style: styles.select, value: form.crop, onChange: (event) => patch('crop', event.target.value) },
                h('option', { value: 'full' }, T.cropFull),
                h('option', { value: 'top' }, T.cropTop),
              ),
            ),
          ),
          h(
            'div',
            { style: { ...styles.row, marginTop: 10 } },
            h('input', {
              type: 'checkbox',
              checked: form.cacheEnabled !== false,
              onChange: (event) => patch('cacheEnabled', event.target.checked),
            }),
            h('span', null, T.cacheEnabled),
            h('input', {
              style: { ...styles.input, maxWidth: 90 },
              type: 'number',
              value: form.cacheTtlHours == null ? '' : String(form.cacheTtlHours),
              onChange: (event) => patch('cacheTtlHours', event.target.value === '' ? '' : Number(event.target.value)),
            }),
            h('span', { style: styles.hint }, T.cacheTtl),
          ),
        ),

        h(
          'div',
          { style: styles.box },
          h('div', { style: styles.boxTitle }, T.tools),
          h(
            'div',
            { style: styles.grid },
            textField(T.ffmpeg, form.ffmpegPath, (value) => patch('ffmpegPath', value), ffmpeg.ok ? ffmpeg.path : 'C:\\ffmpeg\\bin\\ffmpeg.exe'),
            textField(T.proxy, form.proxyUrl, (value) => patch('proxyUrl', value), 'http://127.0.0.1:7890'),
          ),
          h(
            'div',
            { style: { ...styles.hint, marginTop: 6 } },
            ffmpeg.ok ? `${T.ffmpegOk}: ${ffmpeg.path}` : `${T.ffmpegNo}: ${ffmpeg.error || ''}`,
          ),
        ),

        h(
          'div',
          { style: styles.box },
          h('div', { style: styles.boxTitle }, T.key),
          h(
            'div',
            { style: styles.row },
            h(
              'span',
              { style: keyState.configured ? styles.ok : styles.hint },
              keyState.configured ? `${T.keySet}（${keyState.envSet ? T.keyEnv : 'credential center'}）` : T.keyNone,
            ),
            keyState.envSet
              ? null
              : h('input', {
                  style: { ...styles.input, maxWidth: 260 },
                  type: 'password',
                  value: keyInput,
                  placeholder: 'xxxxxxxxxxxxxxxx',
                  onChange: (event) => setKeyInput(event.target.value),
                }),
            keyState.envSet
              ? null
              : h(
                  'button',
                  {
                    style: { ...styles.button, ...styles.primary },
                    type: 'button',
                    disabled: busy || !keyInput.trim(),
                    onClick: () => keyAction('set', keyInput),
                  },
                  T.save,
                ),
            keyState.configured
              ? h('button', { style: styles.button, type: 'button', disabled: busy, onClick: () => keyAction('clear') }, T.clear)
              : null,
          ),
        ),

        h(
          'div',
          { style: styles.box },
          h('div', { style: styles.boxTitle }, T.cache),
          h(
            'div',
            { style: styles.row },
            h('span', { style: styles.hint }, `${state.cache?.entries ?? 0} ${T.entries} · ${state.cache?.images ?? 0} images`),
            h('button', { style: styles.button, type: 'button', disabled: busy, onClick: clearCache }, T.cacheClear),
          ),
        ),

        h(
          'div',
          { style: styles.row },
          h('button', { style: { ...styles.button, ...styles.primary }, type: 'button', disabled: busy, onClick: save }, T.save),
          h('button', { style: styles.button, type: 'button', disabled: busy, onClick: load }, T.reload),
          h('span', { style: styles.mono }, state.path || ''),
        ),
        error ? h('div', { style: styles.error }, error) : null,
        message ? h('div', { style: styles.ok }, message) : null,
      )
    }

    function summaryText() {
      return zh ? '以图搜图：并行多引擎，弱命中只当线索。' : 'Reverse image search across parallel engines; weak hits stay leads.'
    }

    return {
      inject: ['slots'],
      apply(ctx) {
        // Row config keys are `<package name>#<row id from cordis.patch.yml>`.
        ctx.slots.inject('plugins.row.config', () =>
          ctx.slots.register(
            { name: 'plugins.row.config', key: 'dsh-image-search#image-search' },
            (slotProps) => (slotProps && slotProps.view === 'summary' ? summaryText() : h(Card, null)),
          ),
        )
        ctx.slots.inject('plugins.bundle.config', () =>
          ctx.slots.register(
            { name: 'plugins.bundle.config', key: 'dsh-image-search' },
            (slotProps) => (slotProps && slotProps.view === 'summary' ? summaryText() : h(Card, null)),
          ),
        )
      },
    }
  },
})
