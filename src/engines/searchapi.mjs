/**
 * SearchApi.io Google SERP API (free signup: 100 searches, no credit card).
 * GET https://www.searchapi.io/api/v1/search?engine=google&q=<query>&num=<n>&api_key=<key>
 * Response: { organic_results: [{ title, link, snippet }] }.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'searchapi'
export const label = 'SearchApi.io'
export const envKey = 'SEARCHAPI_API_KEY'
export const supportsTimeRange = false

const ENDPOINT = 'https://www.searchapi.io/api/v1/search'

export function parseResults(payload, maxResults = 10) {
  const raw = Array.isArray(payload?.organic_results) ? payload.organic_results : []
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

export async function search({ query, maxResults = 10, signal, proxyUrl, timeoutMs = 8000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) throw new Error('SearchApi.io 缺少 API Key（凭据引用 SEARCHAPI_API_KEY）')
  const url = new URL(ENDPOINT)
  url.searchParams.set('engine', 'google')
  url.searchParams.set('q', query)
  url.searchParams.set('num', String(maxResults))
  url.searchParams.set('api_key', key)
  const response = await fetchWithProxy(url.toString(), {
    method: 'GET',
    headers: { accept: 'application/json' },
  }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`SearchApi.io HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
  }
  const payload = await response.json()
  return { results: parseResults(payload, maxResults) }
}
