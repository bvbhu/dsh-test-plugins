/**
 * Orchestration: run the selected engines in parallel, normalize and cache each
 * engine's candidates, merge hits that point at the same page, and decide how
 * confidently the result can be worded.
 *
 * The output is deliberately not a verdict. Every candidate is untrusted
 * external data, and a low-score or contradictory result is reported as a lead.
 */

import { cacheKey, dropExpired, getCached, putCached, readCache, writeCache } from './cache.mjs'
import { ENGINE_MAP } from './config.mjs'
import { describeError, withRetry } from './http.mjs'
import * as ascii2d from './engines/ascii2d.mjs'
import * as iqdb from './engines/iqdb.mjs'
import * as saucenao from './engines/saucenao.mjs'
import * as tracemoe from './engines/tracemoe.mjs'
import { engines as urlEngines } from './engines/urlengines.mjs'

const BYTES_ENGINES = { saucenao, iqdb, tracemoe, ascii2d }

/** Engines that need to upload the image body. */
export const UPLOAD_ENGINES = Object.keys(BYTES_ENGINES)

/** Engines that can only be handed a public image URL. */
export const URL_ENGINES = Object.keys(urlEngines)

export function enginesFor(ids) {
  return ids.filter((id) => ENGINE_MAP.has(id))
}

function engineSearch(id) {
  if (BYTES_ENGINES[id]) return { search: BYTES_ENGINES[id].search, needs: 'bytes' }
  if (urlEngines[id]) return { search: urlEngines[id].search, needs: 'url' }
  return null
}

function sortByScore(list) {
  return [...list].sort((left, right) => {
    const leftScore = Number.isFinite(left.score) ? left.score : -1
    const rightScore = Number.isFinite(right.score) ? right.score : -1
    return rightScore - leftScore
  })
}

/** One engine's candidates, clipped and annotated with the engine id. */
function normalizeCandidates(engineId, raw, maxResults) {
  const list = Array.isArray(raw) ? raw : []
  return sortByScore(list)
    .slice(0, maxResults)
    .map((item) => ({
      engine: engineId,
      score: Number.isFinite(item.score) ? item.score : null,
      scoreKind: item.scoreKind || 'none',
      title: String(item.title || ''),
      work: String(item.work || ''),
      characters: String(item.characters || ''),
      author: String(item.author || ''),
      tags: String(item.tags || ''),
      source: String(item.source || ''),
      links: Array.isArray(item.links) ? item.links.slice(0, 4) : [],
      thumbnail: String(item.thumbnail || ''),
      evidence: String(item.evidence || ''),
    }))
}

/** Stable identity of a candidate: same page ⇒ same candidate. */
export function candidateKey(candidate) {
  const source = String(candidate.source || '').trim()
  if (source) {
    try {
      const url = new URL(source)
      url.hash = ''
      const junk = ['utm_source', 'utm_medium', 'utm_campaign', 'utm_term', 'utm_content', 'ref', 'referrer', 'fbclid', 'gclid']
      for (const name of junk) url.searchParams.delete(name)
      const host = url.host.toLowerCase().replace(/^www\./, '')
      const path = url.pathname.replace(/\/+$/, '')
      return `${host}${path}${url.search}`
    } catch {
      return source.toLowerCase()
    }
  }
  return `${candidate.engine}:${candidate.work}|${candidate.title}`.toLowerCase()
}

/**
 * Merge candidates across engines. One page hit by several engines becomes one
 * entry; per-field the most informative value wins (a title beats an empty one)
 * and the highest similarity survives with the engine that produced it.
 */
export function mergeCandidates(candidates) {
  const merged = new Map()
  for (const candidate of candidates) {
    const key = candidateKey(candidate)
    const existing = merged.get(key)
    if (!existing) {
      merged.set(key, {
        ...candidate,
        engines: [candidate.engine],
        scores: Number.isFinite(candidate.score) ? [{ engine: candidate.engine, score: candidate.score }] : [],
      })
      continue
    }
    existing.engines = [...new Set([...existing.engines, candidate.engine])]
    if (Number.isFinite(candidate.score)) existing.scores.push({ engine: candidate.engine, score: candidate.score })
    if (existing.score === null || (Number.isFinite(candidate.score) && candidate.score > existing.score)) {
      existing.score = candidate.score
      existing.scoreKind = candidate.scoreKind
      existing.engine = candidate.engine
    }
    for (const field of ['title', 'work', 'characters', 'author', 'tags', 'source', 'thumbnail', 'evidence']) {
      const current = String(existing[field] || '')
      const next = String(candidate[field] || '')
      if (next.length > current.length) existing[field] = next
    }
    existing.links = [...new Set([...existing.links, ...candidate.links])].slice(0, 4)
  }
  return [...merged.values()]
}

/**
 * Confidence wording. Only similarity scores (0-100) count; engines that return
 * plain links (Yandex / Lens) never make a result "reliable" on their own.
 */
export function judge(candidates, minConfidence) {
  const scored = candidates.filter((candidate) => Number.isFinite(candidate.score) && candidate.scoreKind === 'similarity')
  if (scored.length === 0) {
    return {
      reliable: false,
      confidence: null,
      reason: '没有引擎给出相似度（只有页面链接），这些结果只是线索',
    }
  }
  const best = Math.max(...scored.map((candidate) => candidate.score))
  const works = [...new Set(scored.filter((candidate) => candidate.score >= Math.min(best, 70)).map((candidate) => (candidate.work || candidate.title || '').toLowerCase()))]
  const reliable = best >= minConfidence
  const notes = []
  if (!reliable) notes.push(`最高相似度 ${best.toFixed(1)}% 低于阈值 ${minConfidence}%：只当线索，不要据此下结论`)
  if (reliable && works.filter(Boolean).length > 1) notes.push('高分候选指向多个不同作品，存在矛盾，需人工确认')
  return { reliable, confidence: best, reason: notes.join('；') }
}

function flattenCarried(carried) {
  const out = []
  for (const entry of carried) {
    for (const item of entry.items) out.push({ ...item, engine: entry.engine })
  }
  return out
}

/**
 * Run one search round.
 *
 * @param {object} input
 * @param {object} input.image    normalized image (bytes / mime / sha256 / sourceUrl)
 * @param {string[]} input.engines engine ids (already intersected with settings)
 * @param {object} input.settings current settings
 * @param {string} [input.apiKey] SauceNAO API key
 * @param {boolean} [input.useCache]
 * @param {AbortSignal} [input.signal]
 * @param {string} [input.root] plugin root for the cache file
 */
export async function runSearch({ image, engines, settings, apiKey, useCache = true, signal, root }) {
  const wanted = enginesFor(engines)
  const maxResults = settings.maxResults
  const ttl = settings.cacheEnabled && useCache ? settings.cacheTtlHours : 0
  const cache = root && ttl > 0 ? dropExpired(readCache(root), settings.cacheTtlHours) : null
  const carried = []
  const reports = []

  const tasks = wanted.map(async (engineId) => {
    const engine = engineSearch(engineId)
    if (!engine) {
      reports.push({ id: engineId, status: 'skipped', count: 0, note: '未知引擎' })
      return
    }
    if (engine.needs === 'url' && !image.sourceUrl) {
      reports.push({ id: engineId, status: 'skipped', count: 0, note: '只接受公网图片 URL；本地文件/ data URL 跳过' })
      return
    }
    const key = cacheKey({ sha256: image.sha256, engine: engineId, maxResults })
    if (cache) {
      const hit = getCached(cache, key, settings.cacheTtlHours)
      if (hit) {
        const items = hit.items.map((item) => ({ ...item, engine: engineId }))
        carried.push({ engine: engineId, items })
        reports.push({ id: engineId, status: 'cached', count: items.length, ms: Math.round(hit.ageMs / 1000) })
        return
      }
    }
    const started = Date.now()
    try {
      const outcome = await withRetry(() =>
        engine.needs === 'url'
          ? engine.search({ imageUrl: image.sourceUrl, timeoutMs: settings.timeoutMs, proxyUrl: settings.proxyUrl, signal })
          : engine.search({ image, apiKey, timeoutMs: settings.timeoutMs, proxyUrl: settings.proxyUrl, signal }),
      )
      const raw = Array.isArray(outcome?.results) ? outcome.results : []
      const items = normalizeCandidates(engineId, raw, maxResults)
      const report = {
        id: engineId,
        status: items.length > 0 ? 'ok' : 'empty',
        count: items.length,
        ms: Date.now() - started,
      }
      if (outcome?.note) report.note = String(outcome.note)
      if (outcome?.handoff) report.handoff = String(outcome.handoff)
      reports.push(report)
      if (items.length > 0) {
        carried.push({ engine: engineId, items })
        if (cache) putCached(cache, key, items)
      }
    } catch (error) {
      reports.push({
        id: engineId,
        status: 'fail',
        count: 0,
        ms: Date.now() - started,
        error: describeError(error).slice(0, 200),
      })
    }
  })

  await Promise.all(tasks)
  if (cache && root) {
    try {
      writeCache(root, cache)
    } catch {
      // A read-only cache directory must not fail the search.
    }
  }

  const merged = mergeCandidates(flattenCarried(carried)).map((candidate) => ({
    ...candidate,
    scores: candidate.scores.sort((left, right) => right.score - left.score).slice(0, 4),
  }))
  merged.sort((left, right) => {
    const leftScore = Number.isFinite(left.score) ? left.score : -1
    const rightScore = Number.isFinite(right.score) ? right.score : -1
    if (rightScore !== leftScore) return rightScore - leftScore
    return left.engines.length - right.engines.length
  })

  const judgement = judge(merged, settings.minConfidence)
  const failed = reports.filter((report) => report.status === 'fail')
  const handoffs = reports.filter((report) => report.handoff).map((report) => ({ engine: report.id, url: report.handoff }))

  return {
    candidates: merged,
    engines: reports.sort((left, right) => left.id.localeCompare(right.id)),
    reliable: judgement.reliable,
    confidence: judgement.confidence,
    note: judgement.reason,
    failed: failed.map((report) => `${report.id}: ${report.error}`),
    handoffs,
  }
}
