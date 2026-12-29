/**
 * AnySearch (free anonymous tier; optional API key).
 * POST https://api.anysearch.com/v1/search  {query, max_results}
 * With a key: Authorization: Bearer <key>. A rejected key is ignored for the
 * rest of the process (same value) and the request falls back to anonymous.
 */

import { fetchWithProxy } from '../image/http.mjs'

export const id = 'anysearch'
export const label = 'AnySearch'
export const envKey = 'ANYSEARCH_API_KEY'
export const supportsTimeRange = false

const ENDPOINT = 'https://api.anysearch.com/v1/search'
let ignoredKey = ''

/** Called when the settings page writes a new AnySearch key. */
export function resetIgnoredKey() {
  ignoredKey = ''
}

export function parseResults(payload, maxResults = 10) {
  if (payload && typeof payload === 'object' && payload.code !== undefined && Number(payload.code) !== 0) {
    throw new Error(`AnySearch API error: ${payload.message || payload.code}`)
  }
  const raw = payload?.data?.results ?? payload?.results ?? []
  const list = Array.isArray(raw) ? raw : []
  return list
    .filter((item) => item && item.url)
    .slice(0, maxResults)
    .map((item) => ({
      url: String(item.url),
      title: String(item.title || ''),
      snippet: String(item.snippet || item.summary || '').slice(0, 300),
    }))
}

export async function search({ query, maxResults = 10, signal, proxyUrl, timeoutMs = 8000, apiKey }) {
  const key = typeof apiKey === 'string' ? apiKey.trim() : ''
  const stickyIgnored = Boolean(key) && key === ignoredKey
  const sendKey = key && !stickyIgnored ? key : ''
  const request = (authKey) => {
    const headers = { 'content-type': 'application/json' }
    if (authKey) headers.authorization = `Bearer ${authKey}`
    return fetchWithProxy(ENDPOINT, {
      method: 'POST',
      headers,
      body: JSON.stringify({ query, max_results: maxResults }),
    }, { proxyUrl, timeoutMs, signal })
  }
  let response = await request(sendKey)
  let keyRejected = false
  if ((response.status === 401 || response.status === 403) && sendKey) {
    ignoredKey = sendKey
    keyRejected = true
    response = await request('')
  }
  if (response.status === 401 || response.status === 403) {
    throw new Error(keyRejected ? `AnySearch key 无效，已改用匿名档但匿名请求也被拒绝（HTTP ${response.status}）` : `AnySearch HTTP ${response.status}`)
  }
  if (!response.ok) throw new Error(`AnySearch HTTP ${response.status}`)
  const payload = await response.json()
  const results = parseResults(payload, maxResults)
  return { results, ...(keyRejected || stickyIgnored ? { note: 'AnySearch key 被拒，已改用匿名档' } : {}) }
}
