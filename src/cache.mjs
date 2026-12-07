/**
 * Result cache: one file `<root>/cache.json` keyed by
 * `<image sha256>:<engine>:<maxResults>`.
 *
 * Only successfully parsed candidates are cached; a failed or empty engine is
 * retried next time. Entries older than TTL are dropped on read, and the file
 * is capped so it cannot grow without bound.
 */

import { existsSync, mkdirSync, readFileSync, renameSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'

const VERSION = 1
const MAX_ENTRIES = 400

export function cachePath(root) {
  return join(root, 'cache.json')
}

function emptyCache() {
  return { version: VERSION, entries: {} }
}

export function readCache(root) {
  const file = cachePath(root)
  if (!existsSync(file)) return emptyCache()
  try {
    const parsed = JSON.parse(readFileSync(file, 'utf8'))
    if (!parsed || typeof parsed !== 'object' || !parsed.entries) return emptyCache()
    return { version: VERSION, entries: parsed.entries }
  } catch {
    // A corrupt cache is a cache miss, never an error the tool reports.
    return emptyCache()
  }
}

export function writeCache(root, cache) {
  const entries = Object.entries(cache.entries || {})
    .sort((left, right) => Number(right[1]?.ts || 0) - Number(left[1]?.ts || 0))
    .slice(0, MAX_ENTRIES)
  const payload = { version: VERSION, entries: Object.fromEntries(entries) }
  mkdirSync(root, { recursive: true })
  const file = cachePath(root)
  const temporary = `${file}.tmp`
  writeFileSync(temporary, `${JSON.stringify(payload, null, 1)}\n`, 'utf8')
  renameSync(temporary, file)
  return payload
}

export function cacheKey({ sha256, engine, maxResults }) {
  return `${sha256}:${engine}:${maxResults}`
}

/** Returns the cached items or null. `ttlHours` 0 disables hits. */
export function getCached(cache, key, ttlHours) {
  if (!(ttlHours > 0)) return null
  const entry = cache.entries[key]
  if (!entry || !Array.isArray(entry.items)) return null
  const age = Date.now() - Number(entry.ts || 0)
  if (age > ttlHours * 3600 * 1000) return null
  return { items: entry.items, ageMs: age }
}

export function putCached(cache, key, items) {
  cache.entries[key] = { ts: Date.now(), items }
  return cache
}

export function dropExpired(cache, ttlHours) {
  if (!(ttlHours > 0)) return cache
  const cutoff = Date.now() - ttlHours * 3600 * 1000
  for (const [key, entry] of Object.entries(cache.entries)) {
    if (Number(entry?.ts || 0) < cutoff) delete cache.entries[key]
  }
  return cache
}

export function cacheStats(cache) {
  const keys = Object.keys(cache.entries || {})
  const images = new Set(keys.map((key) => key.split(':')[0]))
  const newest = keys.reduce((max, key) => Math.max(max, Number(cache.entries[key]?.ts || 0)), 0)
  return { entries: keys.length, images: images.size, newest: newest ? new Date(newest).toISOString() : null }
}

export function clearCache(root) {
  writeCache(root, emptyCache())
  return cacheStats(emptyCache())
}
