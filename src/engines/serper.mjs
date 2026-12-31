/**
 * Serper.dev Google SERP API (free signup: 2,500 queries, no credit card).
 * POST https://google.serper.dev/search  { q, num, tbs? }
 * Auth: X-API-KEY: <key>.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'serper'
export const label = 'Serper'
export const envKey = 'SERPER_API_KEY'
export const supportsTimeRange = true

const ENDPOINT = 'https://google.serper.dev/search'
const TBS = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }

export function parseResults(payload, maxResults = 10) {
  const raw = Array.isArray(payload?.organic) ? payload.organic : []
  return raw
    .filter((item) => item && item.link)
    .slice(0, maxResults)
    .map((item) => ({
      url: String(item.link),
      title: String(item.title || ''),
      snippet: String(item.snippet || '').slice(0, 300),
      ...(item.date ? { publishedAt: String(item.date) } : {}),
    }))
}

export async function search({ query, maxResults = 10, timeRange, signal, proxyUrl, timeoutMs = 8000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) throw new Error('Serper 缺少 API Key（凭据引用 SERPER_API_KEY）')
  const body = { q: query, num: maxResults }
  if (timeRange && TBS[timeRange]) body.tbs = TBS[timeRange]
  const response = await fetchWithProxy(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', 'X-API-KEY': key },
    body: JSON.stringify(body),
  }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Serper HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
  }
  const payload = await response.json()
  return { results: parseResults(payload, maxResults) }
}
