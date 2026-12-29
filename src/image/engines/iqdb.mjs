/**
 * iqdb — anime image boards (danbooru / konachan / yande.re / zerochan /
 * e-shuushuu). No title field: each hit gives a board page URL, the service name
 * and the tag list, which is the evidence this engine has to offer.
 */

import { fetchWithProxy } from '../http.mjs'
import { absoluteUrl, imageForm, textOf, tidy } from './shared.mjs'

export const id = 'iqdb'
export const label = 'iqdb'
export const needs = 'bytes'

const ENDPOINT = 'https://iqdb.org/'
const SERVICES = ['1', '2', '3', '4', '11', '13']

function tagsOf(alt) {
  const text = String(alt || '')
  const tags = /Tags:\s*([^]*?)(?:\s+Pixiv Id|$)/i.exec(text)
  const rating = /Rating:\s*([a-z]+)/i.exec(text)
  return {
    tags: tags ? tidy(tags[1], 160) : '',
    rating: rating ? rating[1] : '',
  }
}

export function parseResults(html) {
  const blocks = String(html).split(/<th>\s*Possible match\s*<\/th>/i).slice(1)
  const results = []
  for (const block of blocks) {
    const link = /<td class='image'>\s*<a href="([^"]+)"/i.exec(block) || /<td class="image">\s*<a href="([^"]+)"/i.exec(block)
    const thumb = /<img src='([^']+)'/i.exec(block) || /<img src="([^"]+)"/i.exec(block)
    const alt = /<img[^>]*\balt="([^"]*)"/i.exec(block)
    const service = /class="service-icon"[^>]*>\s*([^<]+)/i.exec(block) || /class='service-icon'[^>]*>\s*([^<]+)/i.exec(block)
    const similarity = /<td>\s*(\d+)%\s*similarity/i.exec(block) || /(\d+)%\s*similarity/i.exec(block)
    const dimensions = /<td>\s*(\d+)\s*[×x]\s*(\d+)/i.exec(block)
    if (!link && !similarity) continue
    const parsedTags = tagsOf(alt ? alt[1] : '')
    results.push({
      score: similarity ? Number(similarity[1]) : null,
      scoreKind: 'similarity',
      title: '',
      work: '',
      characters: '',
      tags: parsedTags.tags,
      author: '',
      source: link ? absoluteUrl(link[1], 'https://iqdb.org/') : '',
      links: [],
      thumbnail: thumb ? absoluteUrl(thumb[1], 'https://iqdb.org/') : '',
      evidence: [
        service ? tidy(service[1], 40) : '',
        parsedTags.rating ? `rating ${parsedTags.rating}` : '',
        dimensions ? `${dimensions[1]}×${dimensions[2]}` : '',
      ]
        .filter(Boolean)
        .join(' · '),
    })
  }
  return results
}

export async function search({ image, timeoutMs, proxyUrl, signal }) {
  const extra = SERVICES.map((service) => ['service[]', service])
  const response = await fetchWithProxy(
    ENDPOINT,
    { method: 'POST', body: imageForm(image, { field: 'file', extra }), headers: { referer: 'https://iqdb.org/' } },
    { timeoutMs, proxyUrl, signal },
  )
  if (!response.ok) throw new Error(`iqdb HTTP ${response.status}`)
  const html = await textOf(response)
  if (/No relevant matches/i.test(html)) return { results: [], note: 'iqdb 没有相关匹配' }
  return { results: parseResults(html), note: '' }
}
