/**
 * Firecrawl search API (free plan: 1,000 credits/month, no credit card).
 * POST https://api.firecrawl.dev/v2/search  { query, limit, tbs? }
 * Auth: Authorization: Bearer <key>.
 * Response: { success, data: { web: [{ url, title, description }] } }.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'firecrawl'
export const label = 'Firecrawl'
export const envKey = 'FIRECRAWL_API_KEY'
export const supportsTimeRange = true

const ENDPOINT = 'https://api.firecrawl.dev/v2/search'
const TBS = { day: 'qdr:d', week: 'qdr:w', month: 'qdr:m', year: 'qdr:y' }

export function parseResults(payload, maxResults = 10) {
  const web = payload?.data?.web
  const raw = Array.isArray(web) ? web : Array.isArray(payload?.data) ? payload.data : []
  return raw
    .filter((item) => item && item.url)
    .slice(0, maxResults)
    .map((item) => ({
      url: String(item.url),
      title: String(item.title || ''),
      snippet: String(item.description || item.snippet || '').slice(0, 300),
    }))
}

export async function search({ query, maxResults = 10, timeRange, signal, proxyUrl, timeoutMs = 8000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  if (!key) throw new Error('Firecrawl 缺少 API Key（凭据引用 FIRECRAWL_API_KEY）')
  const body = { query, limit: maxResults }
  if (timeRange && TBS[timeRange]) body.tbs = TBS[timeRange]
  const response = await fetchWithProxy(ENDPOINT, {
    method: 'POST',
    headers: { 'content-type': 'application/json', authorization: `Bearer ${key}` },
    body: JSON.stringify(body),
  }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) {
    const text = await response.text().catch(() => '')
    throw new Error(`Firecrawl HTTP ${response.status}${text ? `: ${text.slice(0, 160)}` : ''}`)
  }
  const payload = await response.json()
  return { results: parseResults(payload, maxResults) }
}
