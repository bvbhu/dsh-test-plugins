/**
 * Offline checks: parsers against recorded fixtures, merge/dedupe, confidence
 * wording, settings clamping, SSRF guard and input normalization.
 *
 * Run: node test/unit.mjs
 */

import assert from 'node:assert/strict'
import { readFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { normalizeSettings, DEFAULT_SETTINGS, normalizeEngines } from '../src/config.mjs'
import { candidateKey, judge, mergeCandidates } from '../src/search.mjs'
import { assertPublicUrl } from '../src/http.mjs'
import { normalizeImage, sniffMime } from '../src/input.mjs'
import { parseHtmlResults as parseSaucenao } from '../src/engines/saucenao.mjs'
import { parseResults as parseIqdb } from '../src/engines/iqdb.mjs'
import { parseResults as parseTracemoe } from '../src/engines/tracemoe.mjs'
import { parseResults as parseAscii2d } from '../src/engines/ascii2d.mjs'
import { htmlText } from '../src/engines/shared.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const fixture = (name) => readFileSync(join(here, 'fixtures', name), 'utf8')

let passed = 0
const failures = []

function check(name, task) {
  return Promise.resolve()
    .then(task)
    .then(() => {
      passed += 1
      process.stdout.write(`  ok   ${name}\n`)
    })
    .catch((error) => {
      failures.push({ name, error })
      process.stdout.write(`  FAIL ${name}: ${error.message}\n`)
    })
}

const tests = []
const test = (name, task) => tests.push({ name, task })

test('saucenao HTML fixture parses scores, titles and sources', () => {
  const results = parseSaucenao(fixture('saucenao.html'))
  assert.ok(results.length >= 5, `expected >=5 results, got ${results.length}`)
  const top = results[0]
  assert.equal(top.score, 37.88)
  assert.match(top.title, /Sci Fi Corridor/i)
  assert.match(top.source, /^https:\/\/www\.artstation\.com\//)
  assert.match(top.thumbnail, /^https:\/\/img\d*\.saucenao\.com\//)
  assert.ok(results.every((item) => !/<div/.test(item.title)), 'title must not contain markup')
})

test('saucenao picks up characters / material when present', () => {
  const html = `<div class="result hidden"><a href="https://saucenao.com/x"><img data-src="https://img3.saucenao.com/a.jpg" title="Index #9: Pixiv - 123.jpg"/></a>
    <td class="resulttablecontent"><div class="resultmatchinfo"><div class="resultsimilarityinfo">91.4%</div></div>
    <div class="resulttitle"><strong>My Title</strong></div>
    <div class="resultcontentcolumn"><strong>Characters: </strong>Asuna, Kirito<br/><strong>Material: </strong>Sword Art Online<br/>
    <strong>Author: </strong>someone<br/><a href="https://www.pixiv.net/artworks/1">123</a></div></td></div>`
  const results = parseSaucenao(html)
  assert.equal(results.length, 1)
  assert.equal(results[0].score, 91.4)
  assert.equal(results[0].characters, 'Asuna, Kirito')
  assert.equal(results[0].work, 'Sword Art Online')
  assert.equal(results[0].source, 'https://www.pixiv.net/artworks/1')
})

test('iqdb fixture parses links, services and similarity', () => {
  const results = parseIqdb(fixture('iqdb.html'))
  assert.ok(results.length >= 1, `expected >=1 result, got ${results.length}`)
  const top = results[0]
  assert.match(top.source, /^https?:\/\//)
  assert.equal(top.score, 36)
  assert.match(top.evidence, /zerochan|konachan|danbooru|yande/i)
  assert.ok(top.tags.length > 0, 'tag list should survive the "Rating: … Tags: …" alt text')
  assert.ok(!/<img/.test(top.evidence))
})

test('iqdb "no relevant matches" yields nothing', () => {
  assert.equal(parseIqdb('<div class="nomatch"><table><tr><th>No relevant matches</th></tr></table></div>').length, 0)
})

test('trace.moe fixture parses work, episode and timestamp', () => {
  const results = parseTracemoe(JSON.parse(fixture('tracemoe.json')))
  assert.ok(results.length >= 1)
  assert.match(results[0].work, /Hero Academia/)
  assert.match(results[0].title, /episode 5/)
  assert.ok(results[0].score > 60, `similarity should be scaled to 0-100, got ${results[0].score}`)
  assert.match(results[0].source, /anilist\.co\/anime\//)
})

test('trace.moe dedupes the same work+episode across releases', () => {
  const payload = {
    result: [
      { similarity: 0.9, episode: 3, from: 10, anilist: { id: 1, title: { romaji: 'Show' } } },
      { similarity: 0.9, episode: 3, from: 11, anilist: { id: 1, title: { romaji: 'Show' } } },
    ],
  }
  assert.equal(parseTracemoe(payload).length, 1)
})

test('ascii2d parser tolerates its markup', () => {
  const html = `<div class="item-box"><div class="detail-box"><a href="https://www.pixiv.net/artworks/42">pixiv</a>
    <p>似ている度 87% 元画像 500x700</p><img src="/thumbs/a.jpg"></div></div>`
  const results = parseAscii2d(html)
  assert.equal(results.length, 1)
  assert.equal(results[0].score, 87)
  assert.match(results[0].source, /pixiv\.net/)
  assert.match(results[0].thumbnail, /^https:\/\/ascii2d\.net\/thumbs\/a\.jpg$/)
})

test('htmlText decodes entities and drops script/style', () => {
  const text = htmlText('<style>a{}</style><script>x()</script><p>Tom &amp; Jerry&nbsp;&#65;</p>')
  assert.equal(text, 'Tom & Jerry A')
})

test('candidateKey normalizes tracking params, case and trailing slash', () => {
  const left = candidateKey({ source: 'https://WWW.Pixiv.net/artworks/1/?utm_source=x&ref=y#top' })
  const right = candidateKey({ source: 'https://pixiv.net/artworks/1' })
  assert.equal(left, right)
})

test('mergeCandidates merges one page hit by two engines', () => {
  const merged = mergeCandidates([
    { engine: 'saucenao', score: 91, scoreKind: 'similarity', title: 'A', work: '', source: 'https://pixiv.net/artworks/1', links: [], thumbnail: '' },
    { engine: 'iqdb', score: 70, scoreKind: 'similarity', title: '', work: 'Sword Art Online', source: 'https://www.pixiv.net/artworks/1/', links: [], thumbnail: '' },
  ])
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].engines.sort(), ['iqdb', 'saucenao'])
  assert.equal(merged[0].score, 91)
  assert.equal(merged[0].title, 'A')
  assert.equal(merged[0].work, 'Sword Art Online')
})

test('judge: low similarity is labelled unreliable', () => {
  const verdict = judge([{ score: 37.9, scoreKind: 'similarity', title: 'x' }], 60)
  assert.equal(verdict.reliable, false)
  assert.match(verdict.reason, /37\.9%|低于阈值/)
})

test('judge: high similarity is reliable, contradictory works are flagged', () => {
  const verdict = judge(
    [
      { score: 93, scoreKind: 'similarity', work: 'A' },
      { score: 88, scoreKind: 'similarity', work: 'B' },
    ],
    60,
  )
  assert.equal(verdict.reliable, true)
  assert.match(verdict.reason, /多个不同作品/)
})

test('judge: link-only results are never reliable', () => {
  const verdict = judge([{ score: null, scoreKind: 'none', source: 'https://example.com' }], 60)
  assert.equal(verdict.reliable, false)
  assert.equal(verdict.confidence, null)
})

test('normalizeSettings clamps out-of-range values and keeps known engines', () => {
  const settings = normalizeSettings({ engines: ['iqdb', 'nope', 'iqdb'], maxResults: 99, timeoutMs: 10, minConfidence: 500, crop: 'top' })
  assert.deepEqual(settings.engines, ['iqdb'])
  assert.equal(settings.maxResults, 20)
  assert.equal(settings.timeoutMs, 3000)
  assert.equal(settings.minConfidence, 100)
  assert.equal(settings.crop, 'top')
  assert.equal(settings.cacheEnabled, true)
})

test('normalizeSettings falls back to default engines when empty', () => {
  assert.deepEqual(normalizeSettings({ engines: [] }).engines, DEFAULT_SETTINGS.engines)
  assert.deepEqual(normalizeEngines([], ['iqdb']), ['iqdb'])
})

test('SSRF guard rejects private, loopback and non-http URLs', async () => {
  await assert.rejects(() => assertPublicUrl('http://127.0.0.1/x.png'), /SSRF/)
  await assert.rejects(() => assertPublicUrl('http://localhost/x.png'), /SSRF|解析/)
  await assert.rejects(() => assertPublicUrl('file:///c:/x.png'), /只支持 http/)
  const url = await assertPublicUrl('https://pixiv.net/artworks/1')
  assert.equal(url.hostname, 'pixiv.net')
})

test('normalizeImage decodes a data URL and hashes it', async () => {
  const png = 'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const image = await normalizeImage(`data:image/png;base64,${png}`)
  assert.equal(image.mime, 'image/png')
  assert.equal(image.inputKind, 'data-url')
  assert.equal(image.sha256.length, 64)
  assert.equal(image.filename, 'image.png')
})

test('normalizeImage rejects non-image data URLs and empty input', async () => {
  await assert.rejects(() => normalizeImage('data:text/plain;base64,aGk='), /不是图片/)
  await assert.rejects(() => normalizeImage('  '), /为空/)
  await assert.rejects(() => normalizeImage('C:/definitely/not/here.png'), /不存在/)
})

test('sniffMime recognises jpeg / png / webp magic bytes', () => {
  assert.equal(sniffMime(Buffer.from([0xff, 0xd8, 0xff, 0xe0, 0, 0, 0, 0, 0, 0, 0, 0])), 'image/jpeg')
  assert.equal(sniffMime(Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0, 0, 0, 0])), 'image/png')
  const webp = Buffer.concat([Buffer.from('RIFF'), Buffer.alloc(4), Buffer.from('WEBP'), Buffer.alloc(4)])
  assert.equal(sniffMime(webp), 'image/webp')
})

for (const { name, task } of tests) await check(name, task)

process.stdout.write(`\n${passed}/${tests.length} passed\n`)
if (failures.length > 0) {
  for (const failure of failures) process.stdout.write(`\n${failure.name}\n${failure.error.stack}\n`)
  process.exitCode = 1
}
