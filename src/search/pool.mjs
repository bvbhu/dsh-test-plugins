/**
 * Search pool: run the enabled engines concurrently, normalize + dedupe
 * sources, fall back along `fallbackOrder`, cool down failing engines, and
 * (when enabled) let the decision model decide whether to spend one paid
 * DeepSeek Search API call.
 *
 * The model-visible result is exactly the core contract:
 *   { sources: [{ url, title?, snippet?, summary?, publishedAt? }], truncated }
 * Engine notes, fallbacks and errors stay in `diagnostics` (logs/settings only).
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { engineMeta, loadEngine } from '../engines/registry.mjs'
import { resetIgnoredKey } from '../engines/anysearch.mjs'
import { resolveKey, resolveKeys } from '../credentials.mjs'

const COOLDOWN_MS = {
  auth: 10 * 60 * 1000,
  quota: 10 * 60 * 1000,
  'bot-wall': 5 * 60 * 1000,
  transient: 30 * 1000,
  'invalid-response': 60 * 1000,
  unknown: 60 * 1000,
}

const JUNK_PARAMS = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'referrer', 'fbclid', 'gclid']

/** Normalize a result URL for dedupe. */
export function normalizeUrl(raw) {
  const value = String(raw || '').trim()
  if (!value) return ''
  try {
    const url = new URL(value)
    url.hash = ''
    for (const name of JUNK_PARAMS) url.searchParams.delete(name)
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    return url.toString()
  } catch {
    return value.toLowerCase()
  }
}

/** Merge per-engine result lists, dedupe by normalized URL, cap at maxResults. */
export function mergeResults(perEngine, maxResults, blockedDomains = []) {
  const merged = new Map()
  for (const { engine, results } of perEngine) {
    for (const item of results || []) {
      const key = normalizeUrl(item.url)
      if (!key) continue
      let host = ''
      try { host = new URL(item.url).hostname.toLowerCase().replace(/^www\./, '') } catch { /* ignore */ }
      if (blockedDomains.some((domain) => host === domain || host.endsWith(`.${domain}`))) continue
      const existing = merged.get(key)
      if (existing) {
        if (!existing.engines.includes(engine)) existing.engines.push(engine)
        if (!existing.title && item.title) existing.title = item.title
        if ((!existing.snippet || existing.snippet.length < (item.snippet || '').length) && item.snippet) existing.snippet = item.snippet
        if (!existing.summary && item.summary) existing.summary = item.summary
        if (!existing.publishedAt && item.publishedAt) existing.publishedAt = item.publishedAt
        continue
      }
      merged.set(key, {
        url: item.url,
        ...(item.title ? { title: String(item.title) } : {}),
        ...(item.snippet ? { snippet: String(item.snippet) } : {}),
        ...(item.summary ? { summary: String(item.summary) } : {}),
        ...(item.publishedAt ? { publishedAt: String(item.publishedAt) } : {}),
        engines: [engine],
      })
    }
  }
  return [...merged.values()].slice(0, Math.max(1, maxResults))
}

/** Strip internal fields, keep exactly the core source fields. */
export function toCoreSources(list) {
  return list.map((item) => ({
    url: item.url,
    ...(item.title ? { title: item.title } : {}),
    ...(item.snippet ? { snippet: item.snippet } : {}),
    ...(item.summary ? { summary: item.summary } : {}),
    ...(item.publishedAt ? { publishedAt: item.publishedAt } : {}),
  }))
}

/** Classify an engine failure for cooldown decisions. */
export function classifyError(error) {
  const status = Number(error?.status || 0)
  const message = String(error?.message || error || '')
  if (status === 401 || status === 403 || /key 无效|unauthorized|forbidden|未配置/i.test(message)) return 'auth'
  if (status === 429 || /rate limit|too many|quota|额度/i.test(message)) return 'quota'
  if (status === 503 || /bot|captcha|challenge|cloudflare|验证/i.test(message)) return 'bot-wall'
  if (/timeout|timed out|ECONNRESET|ECONNREFUSED|ENOTFOUND|EAI_AGAIN|fetch failed|socket/i.test(message)) return 'transient'
  if (/JSON|parse|解析|返回结构/i.test(message)) return 'invalid-response'
  return 'unknown'
}

/** Query relevance heuristic: does any query token appear in the top results? */
export function looksRelevant(query, results) {
  const text = results.slice(0, 3).map((r) => `${r.title || ''} ${r.snippet || ''} ${r.url || ''}`).join(' ').toLowerCase()
  if (!text.trim()) return false
  const q = String(query || '').toLowerCase()
  const tokens = new Set()
  for (const word of q.match(/[a-z0-9]{2,}/g) || []) tokens.add(word)
  const cjk = q.match(/[\u4e00-\u9fff]+/g) || []
  for (const run of cjk) {
    for (let i = 0; i + 1 < run.length; i += 1) tokens.add(run.slice(i, i + 2))
  }
  if (tokens.size === 0) return true
  for (const token of tokens) if (text.includes(token)) return true
  return false
}

function cachePath(root) {
  return join(root, 'search-cache.json')
}

function readCache(root) {
  try {
    const data = JSON.parse(readFileSync(cachePath(root), 'utf8'))
    return data && typeof data === 'object' && data.entries && typeof data.entries === 'object' ? data : { entries: {} }
  } catch {
    return { entries: {} }
  }
}

function writeCache(root, cache) {
  mkdirSync(root, { recursive: true })
  writeFileSync(cachePath(root), JSON.stringify(cache), 'utf8')
}

function cacheKey({ query, engines, maxResults, timeRange }) {
  return JSON.stringify([String(query).trim().toLowerCase(), [...engines].sort(), maxResults, timeRange || ''])
}

export function clearSearchCache(root) {
  try {
    if (existsSync(cachePath(root))) writeFileSync(cachePath(root), JSON.stringify({ entries: {} }), 'utf8')
  } catch {
    // ignore
  }
}

/**
 * Create a search pool owned by one plugin instance.
 *
 * @param {object} deps
 * @param {() => object} deps.getConfig
 * @param {object} [deps.ctx]
 * @param {object} [deps.logger]
 * @param {() => Promise<object|null>} [deps.getDecision] decision client for the paid fallback
 */
export function createSearchPool({ getConfig, ctx, logger, getDecision } = {}) {
  const cooldowns = new Map()
  const stats = { paidSearches: 0, calls: 0 }

  function isCooling(engine) {
    const until = cooldowns.get(engine)
    if (!until) return false
    if (Date.now() < until) return true
    cooldowns.delete(engine)
    return false
  }

  function cool(engine, cls) {
    const ms = COOLDOWN_MS[cls] || COOLDOWN_MS.unknown
    cooldowns.set(engine, Date.now() + ms)
    logger?.warn?.(`[browser-task] engine ${engine} cooled for ${Math.round(ms / 1000)}s (${cls})`)
  }

  async function runOne(engineId, { query, maxResults, timeRange, signal, timeoutMs, proxyUrl, bingMarket }) {
    const started = Date.now()
    const meta = engineMeta(engineId)
    const mod = await loadEngine(engineId)
    if (!mod) return { id: engineId, results: [], error: '引擎未实现', ms: 0 }
    let apiKey = ''
    if (meta.envKey) {
      apiKey = (await resolveKeys(ctx, meta.envKey))[0] || ''
      if (!apiKey) return { id: engineId, results: [], skipped: '缺少凭据', ms: 0 }
    }
    try {
      const outcome = await mod.search({ query, maxResults, timeRange, signal, proxyUrl, timeoutMs, apiKey, bingMarket })
      const results = Array.isArray(outcome?.results) ? outcome.results : []
      return { id: engineId, results, note: outcome?.note, ms: Date.now() - started }
    } catch (error) {
      const cls = classifyError(error)
      cool(engineId, cls)
      return { id: engineId, results: [], error: String(error?.message || error).slice(0, 200), cls, ms: Date.now() - started }
    }
  }

  async function decidePaid({ query, results, config }) {
    const ds = config.deepseekSearch || {}
    if (!ds.enabled) return false
    if (stats.paidSearches >= (ds.maxPerCall ?? 1)) return false
    const key = await resolveKey(ctx, 'DEEPSEEK_API_KEY')
    if (!key) return false
    if (results.length > 0 && looksRelevant(query, results)) return false
    if (!ds.decideByModel) return true
    const decision = typeof getDecision === 'function' ? await getDecision() : null
    if (!decision) return false
    try {
      const answer = await decision.ask({
        state: JSON.stringify({
          query,
          reason: results.length === 0 ? 'free engines returned 0 results' : 'free results look irrelevant to the query',
          results: results.slice(0, 3).map((r) => ({ title: r.title, snippet: r.snippet, url: r.url })),
        }),
        questions: {
          need_paid: {
            type: 'noul',
            instructions: '免费搜索的质量是否不足以回答该查询，需要付费搜索补一次？',
            criteria: { true: '免费结果为空或与查询无关，值得付费补搜一次', false: '免费结果已够用，不需要付费' },
          },
        },
      })
      return Number(answer?.answers?.need_paid?.noul || 0) > 0.6
    } catch (error) {
      logger?.warn?.(`[browser-task] paid-search decision failed: ${error?.message || error}`)
      return false
    }
  }

  /**
   * Run a search through the pool.
   * @returns {Promise<{sources: object[], truncated: boolean, diagnostics: object}>}
   */
  async function run({ query, maxResults, timeRange, engines, signal, useCache = true } = {}) {
    const config = getConfig()
    stats.calls += 1
    const limit = Math.min(50, Math.max(1, Number(maxResults) || 10))
    const wanted = (Array.isArray(engines) && engines.length ? engines : config.engines).filter((id) => config.engines.includes(id))
    const key = cacheKey({ query, engines: wanted, maxResults: limit, timeRange })
    if (config.cacheEnabled && useCache) {
      const cache = readCache(config.root)
      const hit = cache.entries[key]
      if (hit && Date.now() - hit.at < config.cacheTtlHours * 3600000) {
        return { sources: hit.sources, truncated: hit.truncated, diagnostics: { cached: true, engines: [], paidSearches: stats.paidSearches } }
      }
    }

    const startedAt = Date.now()
    const budget = config.searchBudgetMs
    const perEngine = Math.min(config.engineTimeoutMs, budget)
    const opts = {
      query,
      maxResults: limit,
      timeRange,
      signal,
      timeoutMs: perEngine,
      proxyUrl: config.proxyUrl || '',
      bingMarket: 'zh-CN',
    }
    const active = wanted.filter((id) => !isCooling(id))
    const reports = []
    const perEngineResults = []

    const runEngine = async (id) => {
      const report = await runOne(id, opts)
      reports.push({ id, ...(report.skipped ? { skipped: report.skipped } : {}), ...(report.error ? { error: report.error } : {}), count: report.results.length, ms: report.ms, ...(report.note ? { note: report.note } : {}) })
      if (report.results.length) perEngineResults.push({ engine: id, results: report.results })
    }

    const remaining = () => budget - (Date.now() - startedAt)
    await Promise.all(active.map((id) => (remaining() > 500 ? runEngine(id) : Promise.resolve())))

    // Fallback along fallbackOrder for engines that were not in the active set.
    let merged = mergeResults(perEngineResults, limit, config.blockedDomains)
    if (merged.length === 0) {
      for (const id of config.fallbackOrder) {
        if (remaining() < 1000) break
        if (wanted.includes(id) || isCooling(id)) continue
        if (!config.engines.includes(id) && id !== 'deepseek-search') continue
        await runEngine(id)
        merged = mergeResults(perEngineResults, limit, config.blockedDomains)
        if (merged.length > 0) break
      }
    }

    // Paid fallback: at most once per call, decided by the decision model when configured.
    let paidUsed = false
    if (await decidePaid({ query, results: merged, config })) {
      const report = await runOne('deepseek-search', { ...opts, timeoutMs: Math.min(20000, Math.max(3000, budget)) })
      reports.push({ id: 'deepseek-search', count: report.results.length, ms: report.ms, paid: true, ...(report.error ? { error: report.error } : {}) })
      if (report.results.length) {
        paidUsed = true
        stats.paidSearches += 1
        perEngineResults.push({ engine: 'deepseek-search', results: report.results })
        merged = mergeResults(perEngineResults, limit, config.blockedDomains)
      }
    }

    const sources = toCoreSources(merged)
    const truncated = merged.length >= limit
    const diagnostics = {
      cached: false,
      elapsedMs: Date.now() - startedAt,
      engines: reports,
      paidSearches: stats.paidSearches,
      paidUsed,
    }
    if (sources.length > 0 && config.cacheEnabled && config.cacheTtlHours > 0) {
      try {
        const cache = readCache(config.root)
        cache.entries[key] = { at: Date.now(), sources, truncated }
        const keys = Object.keys(cache.entries)
        if (keys.length > config.cacheMaxEntries) {
          keys.sort((a, b) => (cache.entries[a].at || 0) - (cache.entries[b].at || 0))
          for (const old of keys.slice(0, keys.length - config.cacheMaxEntries)) delete cache.entries[old]
        }
        writeCache(config.root, cache)
      } catch {
        // cache is best-effort
      }
    }
    return { sources, truncated, diagnostics }
  }

  return {
    run,
    resetIgnoredKey,
    stats: () => ({ ...stats }),
    cooldowns: () => [...cooldowns.entries()].map(([id, until]) => ({ id, until })),
  }
}
