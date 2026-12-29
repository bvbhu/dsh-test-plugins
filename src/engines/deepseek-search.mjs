/**
 * DeepSeek Search API (official, billed per successful request).
 * POST https://api.deepseek.com/v1/tools/search  {type:'text', query, count, need_content:false}
 * Only used as an opt-in fallback; see search/pool.mjs.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'deepseek-search'
export const label = 'DeepSeek Search API'
export const envKey = 'DEEPSEEK_API_KEY'
export const supportsTimeRange = true

export const ENDPOINT = 'https://api.deepseek.com/v1/tools/search'

const OPERATOR_DATE = { day: 1, week: 7, month: 31, year: 366 }

function withDateOperator(query, timeRange) {
  const days = OPERATOR_DATE[timeRange]
  if (!days) return query
  const date = new Date(Date.now() - days * 86400000).toISOString().slice(0, 10)
  return `${query} after:${date}`
}

export function parseResults(payload, maxResults = 10) {
  const list = Array.isArray(payload?.results) ? payload.results : []
  return list.slice(0, maxResults).map((item) => ({
    url: String(item.url || ''),
    title: String(item.title || ''),
    snippet: String(item.snippet || ''),
    ...(item.summary ? { summary: String(item.summary) } : {}),
    ...(item.date ? { publishedAt: String(item.date) } : {}),
    ...(Number.isFinite(item.rerank_score) ? { score: item.rerank_score } : {}),
  })).filter((item) => item.url)
}

export async function search({ query, maxResults = 10, timeRange, signal, proxyUrl, timeoutMs = 15000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) throw new Error('DEEPSEEK_API_KEY 未配置')
  const response = await fetchWithProxy(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify({
      type: 'text',
      query: withDateOperator(query, timeRange),
      count: Math.min(50, Math.max(1, maxResults)),
      need_content: false,
    }),
  }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) {
    const body = await response.text().catch(() => '')
    throw new Error(`DeepSeek Search HTTP ${response.status}${body ? `: ${body.slice(0, 120)}` : ''}`)
  }
  const payload = await response.json()
  return { results: parseResults(payload, maxResults) }
}
