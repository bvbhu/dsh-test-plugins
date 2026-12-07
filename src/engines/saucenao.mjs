/**
 * SauceNAO — pixiv / twitter / danbooru index, the most accurate engine for 2D
 * artwork.
 *
 * Two paths: with a SauceNAO API key the JSON API (`output_type=2`) is used;
 * without one the anonymous HTML form is parsed. Both return the same
 * candidate shape, so a missing key only costs accuracy and rate limit.
 */

import { fetchWithProxy } from '../http.mjs'
import { absoluteUrl, imageForm, jsonOf, textOf, tidy } from './shared.mjs'

export const id = 'saucenao'
export const label = 'SauceNAO'
export const needs = 'bytes'

const ENDPOINT = 'https://saucenao.com/search.php'
const TITLE_LIMIT = 110

function externalUrl(value) {
  const text = String(value || '').trim()
  return /^https?:\/\//i.test(text) ? text : ''
}

function parseJsonResults(payload) {
  const results = []
  for (const entry of Array.isArray(payload?.results) ? payload.results : []) {
    const header = entry?.header || {}
    const data = entry?.data || {}
    const similarity = Number(header.similarity)
    const urls = (Array.isArray(data.ext_urls) ? data.ext_urls : []).map(externalUrl).filter(Boolean)
    const source = urls[0] || externalUrl(data.source) || ''
    const characters = [data.characters, data.character].filter(Boolean).join(', ')
    results.push({
      score: Number.isFinite(similarity) ? similarity : null,
      scoreKind: 'similarity',
      title: tidy(data.title || data.jp_name || header.index_name || '', TITLE_LIMIT),
      work: tidy(data.material || data.work || '', TITLE_LIMIT),
      characters: tidy(characters, 120),
      author: tidy(data.author_name || data.member_name || '', 80),
      source,
      links: urls.slice(1, 4),
      thumbnail: externalUrl(header.thumbnail) || '',
      evidence: tidy(header.index_name ? `index: ${header.index_name}` : '', 80),
    })
  }
  return results
}

function parseColumnPairs(block) {
  const pairs = {}
  const pattern = /<strong>\s*([^<]{1,40}?)\s*:\s*<\/strong>\s*([^<]{0,200})/gi
  let match
  while ((match = pattern.exec(block)) !== null) {
    const key = tidy(match[1], 40).replace(/\s+/g, ' ').trim()
    const value = tidy(match[2], 200).trim()
    if (key && !pairs[key]) pairs[key] = value
  }
  return pairs
}

/** HTML path: one `<div class="result hidden">` block per hit. */
export function parseHtmlResults(html) {
  const blocks = String(html).split(/<div class="result(?: hidden|)"[^>]*>/i).slice(1)
  const results = []
  for (const block of blocks) {
    const similarity = /class="resultsimilarityinfo"[^>]*>\s*([\d.]+)\s*%/i.exec(block)
    const titleMatch = /class="resulttitle"[^>]*>([\s\S]*?)<\/div>/i.exec(block)
    const column = /class="resultcontentcolumn"[^>]*>([\s\S]*?)<\/div>/i.exec(block)
    const pairs = parseColumnPairs(column ? column[1] : block)
    const characters =
      pairs['Characters'] || pairs['Character'] || pairs['角色'] || pairs['Char'] || ''
    const work = pairs['Material'] || pairs['Copyright'] || pairs['作品'] || pairs['Series'] || ''
    const author = pairs['Author'] || pairs['Member'] || pairs['Creator'] || ''

    const columnLinks = column ? [...column[1].matchAll(/href="([^"]+)"/gi)].map((match) => absoluteUrl(match[1], 'https://saucenao.com/')) : []
    const contentLinks = columnLinks.filter((url) => url && !/saucenao\.com|img\d*\.saucenao\.com/i.test(url))
    const miscLinks = [...block.matchAll(/href="(https?:\/\/(?:anidb|myanimelist|anilist|imdb|themoviedb)[^"]*)"/gi)].map(
      (match) => absoluteUrl(match[1], 'https://saucenao.com/'),
    )
    const thumbnail = /data-src="(https?:\/\/[^"]+)"/i.exec(block)
    const indexName = /title="Index #\d+: ([^"(-]+)/i.exec(block)

    const score = similarity ? Number(similarity[1]) : null
    const title = titleMatch ? tidy(titleMatch[1], TITLE_LIMIT) : ''
    if (score === null && !title && contentLinks.length === 0) continue
    results.push({
      score: Number.isFinite(score) ? score : null,
      scoreKind: 'similarity',
      title,
      work: tidy(work, TITLE_LIMIT),
      characters: tidy(characters, 120),
      author: tidy(author, 80),
      source: contentLinks[0] || miscLinks[0] || '',
      links: [...contentLinks.slice(1), ...miscLinks].slice(0, 4),
      thumbnail: thumbnail ? thumbnail[1] : '',
      evidence: indexName ? `index: ${indexName[1].trim()}` : '',
    })
  }
  return results
}

export async function search({ image, apiKey, timeoutMs, proxyUrl, signal }) {
  const extra = [
    ['db', '999'],
    ['numres', '15'],
  ]
  if (apiKey) {
    extra.push(['output_type', '2'], ['api_key', apiKey])
    const response = await fetchWithProxy(
      ENDPOINT,
      { method: 'POST', body: imageForm(image, { field: 'file', extra }), headers: { referer: 'https://saucenao.com/' } },
      { timeoutMs, proxyUrl, signal },
    )
    if (response.status === 429) throw new Error('SauceNAO 限流（HTTP 429），稍后再试或配置 API key')
    if (!response.ok) throw new Error(`SauceNAO HTTP ${response.status}`)
    const payload = await jsonOf(response)
    const status = Number(payload?.header?.status)
    if (Number.isFinite(status) && status < 0) throw new Error(`SauceNAO 拒绝请求（status ${status}）`)
    return { results: parseJsonResults(payload), note: apiKey ? 'via SauceNAO API' : '' }
  }

  const response = await fetchWithProxy(
    ENDPOINT,
    { method: 'POST', body: imageForm(image, { field: 'file', extra }), headers: { referer: 'https://saucenao.com/' } },
    { timeoutMs, proxyUrl, signal },
  )
  if (response.status === 429) throw new Error('SauceNAO 匿名接口限流（HTTP 429），稍后重试或配置 API key')
  if (!response.ok) throw new Error(`SauceNAO HTTP ${response.status}`)
  const html = await textOf(response)
  const results = parseHtmlResults(html)
  return { results, note: results.length === 0 ? '没有命中；匿名接口限流时可能只返回空' : 'anonymous HTML endpoint' }
}
