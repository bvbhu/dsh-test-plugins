/** Small helpers shared by the HTML-scraping engines. */

import { readBytesCapped } from '../http.mjs'

const NAMED = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
  hellip: '…',
  mdash: '—',
  ndash: '–',
  laquo: '«',
  raquo: '»',
  middot: '·',
}

export function decodeEntities(text) {
  return String(text).replace(/&(#x?[0-9a-f]+|[a-z]+);/gi, (whole, entity) => {
    if (entity[0] === '#') {
      const code = entity[1] === 'x' || entity[1] === 'X' ? parseInt(entity.slice(2), 16) : parseInt(entity.slice(1), 10)
      return Number.isFinite(code) ? String.fromCodePoint(code) : whole
    }
    const named = NAMED[entity.toLowerCase()]
    return named === undefined ? whole : named
  })
}

/** Strip markup to readable text: script/style removed, tags → spaces, entities decoded. */
export function htmlText(html) {
  return decodeEntities(
    String(html)
      .replace(/<script\b[\s\S]*?<\/script>/gi, ' ')
      .replace(/<style\b[\s\S]*?<\/style>/gi, ' ')
      .replace(/<[^>]+>/g, ' '),
  )
    .replace(/\s+/g, ' ')
    .trim()
}

export function absoluteUrl(href, base) {
  const value = String(href || '').trim()
  if (!value) return ''
  if (value.startsWith('//')) return `https:${value}`
  if (/^[a-z][a-z0-9+.-]*:/i.test(value)) return value
  try {
    return new URL(value, base).toString()
  } catch {
    return ''
  }
}

/** Multipart body for an engine upload; extra fields keep their order. */
export function imageForm(image, { field = 'file', extra = [] } = {}) {
  const form = new FormData()
  form.append(field, new Blob([image.bytes], { type: image.mime }), image.filename || 'image.png')
  for (const [name, value] of extra) form.append(name, value)
  return form
}

export function textOf(response, maxBytes = 4 * 1024 * 1024) {
  return readBytesCapped(response, maxBytes).then(({ bytes }) => bytes.toString('utf8'))
}

export function jsonOf(response, maxBytes = 4 * 1024 * 1024) {
  return textOf(response, maxBytes).then((text) => {
    try {
      return JSON.parse(text)
    } catch {
      throw new Error(`返回的不是 JSON（前 120 字符: ${text.slice(0, 120)}）`)
    }
  })
}

/** Trim free text to a sane candidate length and drop markup noise. */
export function tidy(value, limit = 160) {
  const text = htmlText(value)
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text
}
