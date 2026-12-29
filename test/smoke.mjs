// Live smoke test: real search engines, real page fetch, real decision model.
// Secrets are read from ~/.dsh/.credentials.yaml and never printed.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/config.mjs'
import { createSearchPool } from '../src/search/pool.mjs'
import { createPageFetcher } from '../src/fetch/page.mjs'
import { createDecisionClient } from '../src/decision/client.mjs'

function loadCreds() {
  const map = {}
  try {
    const text = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const refsStart = text.indexOf('refs:')
    if (refsStart < 0) return map
    const rest = text.slice(refsStart + 5)
    const end = rest.search(/\n\S/)
    const block = end >= 0 ? rest.slice(0, end) : rest
    const lines = block.split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const m = /^\s{2}([A-Z][A-Z0-9_]+):\s*(.*)$/.exec(lines[i])
      if (!m) continue
      let value = m[2].trim()
      if (/^[|>][+-]?$/.test(value)) {
        const parts = []
        while (i + 1 < lines.length && /^\s{4}\S/.test(lines[i + 1])) { i += 1; parts.push(lines[i].trim()) }
        value = parts.join('\n')
      } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) {
        value = value.slice(1, -1)
      }
      if (value) map[m[1]] = value
    }
  } catch (error) {
    console.log('credentials file unreadable:', error.message)
  }
  return map
}

const creds = loadCreds()
const ctx = {
  logger: { info: () => {}, warn: (...a) => console.log('warn:', ...a), debug: () => {}, error: console.log },
  get: (name) => (name === 'credentials' ? { async resolve(ref) { return creds[ref] ? { value: creds[ref], source: 'file' } : undefined }, async describe(ref) { return { configured: Boolean(creds[ref]), source: 'file', writable: false } } } : undefined),
}

const config = normalizeConfig({ root: join(homedir(), '.dsh', 'browser-task-smoke'), engines: ['ddg-lite', 'bing', 'searxng', 'anysearch'], searchBudgetMs: 25000, engineTimeoutMs: 10000 })
console.log('credentials resolved:', Object.fromEntries(['ANYSEARCH_API_KEY', 'DEEPSEEK_API_KEY', 'SENSENOVA_DECISION_API_KEY'].map((r) => [r, Boolean(creds[r])])))

const decision = createDecisionClient({ getConfig: () => config, ctx })
const pool = createSearchPool({ getConfig: () => config, ctx, logger: ctx.logger, getDecision: async () => decision })

console.log('\n=== search pool ===')
const query = process.argv[2] || 'DeepSeek V4 发布'
const search = await pool.run({ query, maxResults: 5, useCache: false })
for (const engine of search.diagnostics.engines) console.log(`  ${engine.id}: count=${engine.count} ms=${engine.ms}${engine.error ? ` error=${engine.error}` : ''}${engine.note ? ` note=${engine.note}` : ''}`)
console.log('sources:', search.sources.length, 'truncated:', search.truncated)
for (const s of search.sources.slice(0, 6)) console.log(`  - ${s.title || '(no title)'} | ${s.url}`)

console.log('\n=== page fetch ===')
const pageFetcher = createPageFetcher({ getConfig: () => config, ctx, logger: ctx.logger, bskCli: null })
for (const url of ['https://example.com/', 'https://www.wikipedia.org/']) {
  try {
    const page = await pageFetcher.fetchPage(url, {})
    console.log(`  ${url} -> status=${page.statusCode} tier=${page.tier} chars=${page.chars} title=${JSON.stringify(page.title)}`)
    console.log('    excerpt:', JSON.stringify(page.text.slice(0, 120)))
  } catch (error) {
    console.log(`  ${url} -> FAILED: ${error?.message || error}`)
  }
}

console.log('\n=== decision model ===')
try {
  const answer = await decision.ask({
    state: '任务目标：打开 example.com 并读出页面标题。当前页面标题：Example Domain。',
    questions: { done: { type: 'noul', instructions: '当前页面是否已经满足任务目标？', criteria: { true: '已满足', false: '未满足' } } },
  })
  console.log('  answers:', JSON.stringify(answer.answers), 'usage:', JSON.stringify(answer.usage))
} catch (error) {
  console.log('  decision failed:', error?.message || error)
}
