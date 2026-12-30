/**
 * Tavily search API (free tier: 1,000 credits/month, no credit card required).
 * POST https://api.tavily.com/search  { query, max_results, search_depth, time_range? }
 * With an API key: Authorization: Bearer <key>.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'tavily'
export const label = 'Tavily'
export const envKey = 'TAVILY_API_KEY'
export const supportsTimeRange = true

const ENDPOINT = 'https://api.tavily.com/search'
const TIME_RANGE = new Set(['day', 'week', 'month', 'year'])

export function parseResults(payload, maxResults = 10) {
  const raw = Array.isArray(payload?.results) ? payload.results : []
  return raw
    .filter((item) => item && item.url)
    .slice(0, maxResults)
    .map((item) => ({
      url: String(item.url),
      title: String(item.title || ''),
      snippet: String(item.content || item.snippet || '').slice(0, 300),
    }))
}

export async function search({ query, maxResults = 10, timeRange, signal, proxyUrl, timeoutMs = 8000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) throw new Error('Tavily 缺少 API Key（凭据引用 TAVILY_API_KEY）')
  const body = { query, max_results: maxResults, search_depth: 'basic' }
  if (timeRange && TIME_RANGE.has(timeRange)) body.time_range = timeRange
  const response = await fetchWithProxy(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Tavily HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
  }
  const payload = await response.json()
  return { results: parseResults(payload, maxResults) }
}
