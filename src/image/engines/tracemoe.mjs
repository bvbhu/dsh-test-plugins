/**
 * trace.moe — animation frames only. Returns the work, the episode and the
 * timestamp of the matching frame; the filename is kept as evidence.
 */

import { fetchWithProxy } from '../http.mjs'
import { imageForm, jsonOf, tidy } from './shared.mjs'

export const id = 'tracemoe'
export const label = 'trace.moe'
export const needs = 'bytes'

const ENDPOINT = 'https://api.trace.moe/search?anilistInfo'

function formatTime(seconds) {
  const total = Math.max(0, Number(seconds) || 0)
  const minutes = Math.floor(total / 60)
  const rest = total - minutes * 60
  return `${minutes}:${rest.toFixed(1).padStart(4, '0')}`
}

function anilistTitle(anilist) {
  if (!anilist) return ''
  const titles = anilist.title || {}
  return tidy(titles.english || titles.romaji || titles.native || anilist.synonyms?.[0] || '', 110)
}

export function parseResults(payload) {
  const list = Array.isArray(payload?.result) ? payload.result : []
  const results = []
  const seen = new Set()
  for (const entry of list) {
    const similarity = Number(entry?.similarity)
    const work = anilistTitle(entry?.anilist)
    const episode = entry?.episode ?? entry?.episode_start ?? ''
    const key = `${work}|${episode}`
    if (work && seen.has(key)) continue
    if (work) seen.add(key)
    const from = Number(entry?.from)
    results.push({
      score: Number.isFinite(similarity) ? Math.round(similarity * 1000) / 10 : null,
      scoreKind: 'similarity',
      title: episode === '' ? formatTime(from) : `episode ${episode} · ${formatTime(from)}`,
      work,
      characters: '',
      author: '',
      source: entry?.anilist?.id ? `https://anilist.co/anime/${entry.anilist.id}` : entry?.image || '',
      links: entry?.video ? [String(entry.video)] : [],
      thumbnail: entry?.image ? String(entry.image) : '',
      evidence: tidy(entry?.filename || '', 90),
    })
  }
  return results
}

export async function search({ image, timeoutMs, proxyUrl, signal }) {
  const response = await fetchWithProxy(
    ENDPOINT,
    { method: 'POST', body: imageForm(image, { field: 'image' }) },
    { timeoutMs, proxyUrl, signal },
  )
  if (!response.ok) throw new Error(`trace.moe HTTP ${response.status}`)
  const payload = await jsonOf(response)
  if (payload?.error) throw new Error(`trace.moe 报错: ${String(payload.error).slice(0, 120)}`)
  const results = parseResults(payload)
  return { results, note: results.length === 0 ? '不是动画画面（trace.moe 只索引番剧截帧）' : '' }
}
