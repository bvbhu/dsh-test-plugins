/**
 * Re-record the offline fixtures from the live engines.
 *
 *   node test/record-fixtures.mjs <image>
 *
 * Writes test/fixtures/{saucenao.html,iqdb.html,tracemoe.json}. Run it when an
 * engine changes its markup and test/unit.mjs starts failing: the recorded
 * responses are what the parsers are checked against.
 */

import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'

import { imageForm } from '../src/engines/shared.mjs'
import { fetchWithProxy } from '../src/http.mjs'
import { normalizeImage } from '../src/input.mjs'

const here = dirname(fileURLToPath(import.meta.url))
const target = join(here, 'fixtures')
const image = await normalizeImage(process.argv[2] || '')
mkdirSync(target, { recursive: true })

const timeoutMs = 90000

async function record(name, request) {
  const started = Date.now()
  try {
    const body = await request()
    writeFileSync(join(target, name), body)
    console.log(`ok   ${name}  ${body.length} bytes  ${Date.now() - started}ms`)
  } catch (error) {
    console.error(`FAIL ${name}: ${error.message}`)
    process.exitCode = 1
  }
}

await record('saucenao.html', async () => {
  const extra = [
    ['db', '999'],
    ['numres', '15'],
  ]
  const response = await fetchWithProxy(
    'https://saucenao.com/search.php',
    { method: 'POST', body: imageForm(image, { field: 'file', extra }), headers: { referer: 'https://saucenao.com/' } },
    { timeoutMs },
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
})

await record('iqdb.html', async () => {
  const extra = ['1', '2', '3', '4', '11', '13'].map((service) => ['service[]', service])
  const response = await fetchWithProxy(
    'https://iqdb.org/',
    { method: 'POST', body: imageForm(image, { field: 'file', extra }), headers: { referer: 'https://iqdb.org/' } },
    { timeoutMs },
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
})

await record('tracemoe.json', async () => {
  const response = await fetchWithProxy(
    'https://api.trace.moe/search?anilistInfo',
    { method: 'POST', body: imageForm(image, { field: 'image' }) },
    { timeoutMs },
  )
  if (!response.ok) throw new Error(`HTTP ${response.status}`)
  return await response.text()
})

console.log(readFileSync(join(target, 'tracemoe.json'), 'utf8').length > 0 ? '\nfixtures re-recorded; run node test/unit.mjs' : '')
