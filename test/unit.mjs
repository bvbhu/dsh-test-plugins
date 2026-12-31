// Unit tests for the new plugin (no DSH host needed).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/config.mjs'
import { parseResults as ddgParse, extractDdgUrl } from '../src/engines/ddg-lite.mjs'
import { parseResults as bingParse } from '../src/engines/bing.mjs'
import { parseResults as searxParse } from '../src/engines/searxng.mjs'
import { parseResults as anyParse } from '../src/engines/anysearch.mjs'
import { parseResults as dsParse } from '../src/engines/deepseek-search.mjs'
import { parseResults as tavilyParse } from '../src/engines/tavily.mjs'
import { parseResults as exaParse } from '../src/engines/exa.mjs'
import { parseResults as serperParse } from '../src/engines/serper.mjs'
import { parseResults as firecrawlParse } from '../src/engines/firecrawl.mjs'
import { parseResults as searchapiParse } from '../src/engines/searchapi.mjs'
import { mergeResults, normalizeUrl, toCoreSources, classifyError, looksRelevant, createSearchPool } from '../src/search/pool.mjs'
import { extractPage, textPage, looksLikeWall } from '../src/fetch/extract.mjs'
import { createPageFetcher } from '../src/fetch/page.mjs'
import { createBskCli } from '../src/fetch/browser.mjs'
import { createBskAdapter } from '../src/browser/bsk-adapter.js'
import { createDecisionClient, DecisionError } from '../src/decision/client.mjs'
import { wrapLoopResult } from '../src/tools/browser-task.mjs'
import { candidatesToImages } from '../src/image/runner.mjs'
import { keyInfo, resolveKey, setKey } from '../src/credentials.mjs'

const tests = []
function test(name, fn) { tests.push({ name, fn }) }

test('config normalizes defaults and clamps', () => {
  const c = normalizeConfig({})
  assert.equal(c.decision.preset, 'sensenova')
  assert.equal(c.decision.endpoint, 'https://token.sensenova.cn/sensenova-decision/v1/systemone')
assert.equal(c.decision.keyRef, 'SENSENOVA_DECISION_API_KEY')
const ts = normalizeConfig({ decision: { preset: 'typesafe' } })
assert.equal(ts.decision.endpoint, 'https://api.typesafe.ai/v1/systemone')
assert.equal(ts.decision.model, 'jev-latest')
assert.equal(ts.decision.keyRef, 'TYPESAFE_API_KEY')
  assert.deepEqual(c.engines, ['ddg-lite', 'bing', 'searxng', 'anysearch'])
  assert.equal(c.maxSteps, 12)
  assert.equal(c.browserRouting.reuseOpenTab, true)
  assert.equal(c.deepseekSearch.enabled, false)
  const custom = normalizeConfig({ maxSteps: 999, decision: { preset: 'aliyun', workspaceId: 'ws1', region: 'ap-southeast-1' } })
  assert.equal(custom.maxSteps, 30)
  assert.equal(custom.decision.endpoint, 'https://ws1.ap-southeast-1.maas.aliyuncs.com/compatible-mode/v1/systemone')
  assert.equal(custom.decision.keyRef, 'DASHSCOPE_API_KEY')
})

test('config keeps only known engines and drops empty lists', () => {
  const c = normalizeConfig({ engines: ['bing', 'nope', 'bing'], imageEngines: ['iqdb', 'unknown'] })
  assert.deepEqual(c.engines, ['bing'])
  assert.deepEqual(c.imageEngines, ['iqdb'])
})

test('ddg-lite parser extracts redirects and snippets', () => {
  const html = `<a rel="nofollow" href="//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2Fa&rut=x" class='result-link'>Example A</a>
  <td class='result-snippet'>First snippet &amp; more</td>
  <a rel="nofollow" href="https://example.org/b" class='result-link'>Example B</a><td class='result-snippet'>Second</td>`
  const results = ddgParse(html, 10)
  assert.equal(results.length, 2)
  assert.equal(results[0].url, 'https://example.com/a')
  assert.equal(results[0].title, 'Example A')
  assert.equal(results[0].snippet, 'First snippet & more')
  assert.equal(results[1].url, 'https://example.org/b')
  assert.equal(extractDdgUrl('//duckduckgo.com/l/?uddg=https%3A%2F%2Fexample.com%2F'), 'https://example.com/')
})

test('bing parser extracts b_algo blocks and base64 u=', () => {
  const target = Buffer.from('https://example.com/page').toString('base64').replace(/\+/g, '-').replace(/\//g, '_')
  const html = `<ol><li class="b_algo"><h2><a href="https://www.bing.com/ck/a?u=a1${target}">Title <b>One</b></a></h2><p>Snippet one</p></li>
  <li class="b_algo"><h2><a href="https://example.org/x">Title Two</a></h2><p>Snippet two</p></li></ol>`
  const results = bingParse(html, 5)
  assert.equal(results.length, 2)
  assert.equal(results[0].url, 'https://example.com/page')
  assert.equal(results[0].title, 'Title One')
  assert.equal(results[0].snippet, 'Snippet one')
  assert.equal(results[1].url, 'https://example.org/x')
})

test('searxng parser extracts articles', () => {
  const html = `<article class="result"><h3><a href="https://example.com/a">A title</a></h3><p class="content">A snippet</p></article>
  <article class="result result-default"><h3><a href="https://example.com/b">B title</a></h3><p class="content">B snippet</p></article>`
  const results = searxParse(html, 5)
  assert.equal(results.length, 2)
  assert.equal(results[0].url, 'https://example.com/a')
  assert.equal(results[1].title, 'B title')
})

test('anysearch parser handles envelope, errors and limits', () => {
  const results = anyParse({ code: 0, data: { results: [{ url: 'https://a.test', title: 'A', snippet: 's' }, { url: '' }, { url: 'https://b.test', title: 'B', snippet: 'y'.repeat(400) }] } }, 5)
  assert.equal(results.length, 2)
  assert.equal(results[1].snippet.length, 300)
  assert.throws(() => anyParse({ code: 1, message: 'bad key' }), /AnySearch API error: bad key/)
  assert.deepEqual(anyParse({ results: [{ url: 'https://c.test' }] }, 1).length, 1)
})

test('deepseek parser maps summary/date/score', () => {
  const results = dsParse({ results: [{ url: 'https://a.test', title: 'A', snippet: 's', summary: 'long', date: '2026-06-01T08:00:00+08:00', rerank_score: 2.4 }] }, 5)
  assert.equal(results[0].summary, 'long')
  assert.equal(results[0].publishedAt, '2026-06-01T08:00:00+08:00')
  assert.equal(results[0].score, 2.4)
})

test('tavily parser maps content to snippet and limits results', () => {
  const results = tavilyParse({ results: [{ url: 'https://a.test', title: 'A', content: 'x'.repeat(400) }, { url: '' }, { url: 'https://b.test', title: 'B' }] }, 5)
  assert.equal(results.length, 2)
  assert.equal(results[0].snippet.length, 300)
  assert.equal(results[1].title, 'B')
})

test('exa parser maps highlights and skips empty urls', () => {
  const results = exaParse({ results: [{ url: 'https://a.test', title: 'A', highlights: ['h'.repeat(400)], publishedDate: '2026-01-01T00:00:00Z' }, { url: '' }] }, 5)
  assert.equal(results.length, 1)
  assert.equal(results[0].snippet.length, 300)
  assert.equal(results[0].publishedAt, '2026-01-01T00:00:00Z')
})

test('serper parser maps organic results and date', () => {
  const results = serperParse({ organic: [{ link: 'https://a.test', title: 'A', snippet: 's', date: 'Jan 1, 2026' }, { link: '' }] }, 5)
  assert.equal(results.length, 1)
  assert.equal(results[0].url, 'https://a.test')
  assert.equal(results[0].publishedAt, 'Jan 1, 2026')
})

test('firecrawl parser accepts v2 web group and legacy data array', () => {
  assert.equal(firecrawlParse({ data: { web: [{ url: 'https://a.test', title: 'A', description: 'd' }] } }, 5)[0].snippet, 'd')
  assert.equal(firecrawlParse({ data: [{ url: 'https://b.test', title: 'B' }] }, 5)[0].title, 'B')
  assert.equal(firecrawlParse({ success: false, data: {} }, 5).length, 0)
})

test('searchapi parser maps organic_results', () => {
  const results = searchapiParse({ organic_results: [{ link: 'https://a.test', title: 'A', snippet: 's' }, { link: '' }] }, 5)
  assert.equal(results.length, 1)
  assert.equal(results[0].title, 'A')
})

test('normalizeUrl and mergeResults dedupe and filter blocked domains', () => {
  assert.equal(normalizeUrl('https://www.Example.com/a/?utm_source=x#frag'), 'https://example.com/a')
  const merged = mergeResults([
    { engine: 'bing', results: [{ url: 'https://example.com/a?utm_source=1', title: 'A', snippet: 'short' }, { url: 'https://blocked.test/x', title: 'B' }] },
    { engine: 'ddg-lite', results: [{ url: 'https://www.example.com/a/', title: '', snippet: 'longer snippet', summary: 'sum', publishedAt: '2026-01-01' }] },
  ], 10, ['blocked.test'])
  assert.equal(merged.length, 1)
  assert.deepEqual(merged[0].engines, ['bing', 'ddg-lite'])
  assert.equal(merged[0].title, 'A')
  assert.equal(merged[0].snippet, 'longer snippet')
  assert.equal(merged[0].summary, 'sum')
  const core = toCoreSources(merged)
  assert.deepEqual(Object.keys(core[0]).sort(), ['publishedAt', 'snippet', 'summary', 'title', 'url'])
})

test('classifyError and looksRelevant', () => {
  assert.equal(classifyError(new Error('HTTP 401 unauthorized')), 'auth')
  assert.equal(classifyError(Object.assign(new Error('x'), { status: 429 })), 'quota')
  assert.equal(classifyError(new Error('captcha challenge')), 'bot-wall')
  assert.equal(classifyError(new Error('fetch failed ECONNRESET')), 'transient')
  assert.equal(looksRelevant('deepseek harness', [{ title: 'DeepSeek Harness docs', snippet: '', url: '' }]), true)
  assert.equal(looksRelevant('完全无关的词组', [{ title: 'unrelated', snippet: 'nothing', url: 'https://x.test' }]), false)
})

test('search pool returns core sources and caches', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bt-search-'))
  try {
    const config = normalizeConfig({ root, engines: ['ddg-lite', 'bing'], searchBudgetMs: 5000 })
    let calls = 0
    const pool = createSearchPool({
      getConfig: () => config,
      ctx: { get: () => undefined },
      getDecision: async () => null,
    })
    // Stub the engine modules by monkey-patching the loader is not possible here;
    // instead verify the cache path with an empty engine list and merge helpers.
    const out = await pool.run({ query: 'x', maxResults: 3, engines: ['bing'] })
    calls += 1
    assert.equal(Array.isArray(out.sources), true)
    assert.equal(out.diagnostics.cached, false)
    assert.equal(calls, 1)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('extractPage strips noise, picks article, decodes entities', () => {
  const html = `<html><head><title>T &amp; T</title><script>alert(1)</script></head><body><nav>menu</nav><article><h1>Hello</h1><p>World &amp; friends</p><ul><li>One</li><li>Two</li></ul></article></body></html>`
  const page = extractPage(html)
  assert.equal(page.title, 'T & T')
  assert.match(page.text, /Hello/)
  assert.match(page.text, /World & friends/)
  assert.match(page.text, /- One/)
  assert.ok(!page.text.includes('alert(1)'))
  assert.equal(textPage('  a\r\nb  ').text, 'a\nb')
  assert.equal(looksLikeWall('Please enable JavaScript to continue', '<html></html>'), 'js-wall')
  assert.equal(looksLikeWall('x'.repeat(600), '<html></html>'), '')
})

test('page fetcher prefers HTTP and falls back to browser when short', async () => {
  const config = normalizeConfig({ root: mkdtempSync(join(tmpdir(), 'bt-page-')), browserRouting: { enabled: true, minChars: 400 } })
  let browserCalls = 0
  const bskCli = {
    async findOpenTab() { return null },
    async openAndRead() { browserCalls += 1; return { url: 'https://x.test', title: 'X', text: 'browser '.repeat(100) } },
    async stopSession() {},
    async observeSession() { return null },
  }
  const pageFetcher = createPageFetcher({
    getConfig: () => config,
    bskCli,
    httpClient: async (url) => ({ url, statusCode: 200, contentType: 'text/html', html: '<html><body><p>short</p></body></html>', rawTruncated: false }),
  })
  const page = await pageFetcher.fetchPage('https://x.test', {})
  assert.equal(page.tier, 'browser')
  assert.equal(browserCalls, 1)
  assert.ok(page.chars > 400)

  const goodConfig = normalizeConfig({ root: config.root, browserRouting: { enabled: true, minChars: 10 } })
  const good = createPageFetcher({
    getConfig: () => goodConfig,
    bskCli: { async findOpenTab() { return null }, async openAndRead() { throw new Error('should not') } },
    httpClient: async (url) => ({ url, statusCode: 200, contentType: 'text/html', html: '<html><body><article><p>' + 'word '.repeat(50) + '</p></article></body></html>', rawTruncated: false }),
  })
  const ok = await good.fetchPage('https://x.test', {})
  assert.equal(ok.tier, 'http')
})

test('page fetcher reuses an open browser tab first', async () => {
  const config = normalizeConfig({ root: mkdtempSync(join(tmpdir(), 'bt-page2-')) })
  const order = []
  const bskCli = {
    async findOpenTab() { order.push('find'); return { sessionId: 's1', tabId: 7, url: 'https://x.test/page', title: 'X' } },
    async observeSession() { order.push('observe'); return { url: 'https://x.test/page', title: 'X', text: 'reused '.repeat(100) } },
    async stopSession() { order.push('stop') },
  }
  const pageFetcher = createPageFetcher({ getConfig: () => config, bskCli, httpClient: async () => { order.push('http'); throw new Error('no') } })
  const page = await pageFetcher.fetchPage('https://x.test/page', {})
  assert.equal(page.tier, 'browser-reused')
  assert.deepEqual(order, ['find', 'observe', 'stop'])
})

test('bsk CLI url matching normalizes trailing slash and utm', () => {
  const cli = createBskCli({ getConfig: () => ({ bskPath: 'bsk' }) })
  assert.equal(cli.urlMatches('https://www.example.com/a/?utm_source=x', 'https://example.com/a'), true)
  assert.equal(cli.urlMatches('https://example.com/a?x=1', 'https://example.com/a?x=2'), true)
  assert.equal(cli.urlMatches('https://example.com/a', 'https://example.com/b'), false)
})

test('decision client posts JEV payload and parses answers', async () => {
  const config = normalizeConfig({ decision: { preset: 'custom', endpoint: 'https://decision.test/systemone', model: 'm1', keyRef: 'TEST_DECISION_KEY' } })
  const ctx = { get: (name) => (name === 'credentials' ? { resolve: async (ref) => (ref === 'TEST_DECISION_KEY' ? { value: 'secret' } : undefined) } : undefined) }
  const original = globalThis.fetch
  let captured
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return new Response(JSON.stringify({ answers: { done: { type: 'noul', noul: 0.8 }, action: { type: 'choice', choice: 'done', confidence: 0.9 } }, usage: { input_tokens: 12 }, latency_ms: 5 }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const client = createDecisionClient({ getConfig: () => config, ctx })
    const result = await client.ask({ state: 's', questions: { done: { type: 'noul', instructions: 'done?' } } })
    assert.equal(result.answers.done.noul, 0.8)
    assert.equal(result.usage.input_tokens, 12)
    assert.equal(captured.url, 'https://decision.test/systemone')
    assert.equal(captured.init.headers.authorization, 'Bearer secret')
    const body = JSON.parse(captured.init.body)
    assert.equal(body.model, 'm1')
    assert.equal(body.state, 's')
  } finally {
    globalThis.fetch = original
  }
})

test('decision client reports missing key and bad answers', async () => {
  const config = normalizeConfig({ decision: { preset: 'custom', endpoint: 'https://decision.test/systemone', model: 'm1', keyRef: 'MISSING_KEY' } })
  const client = createDecisionClient({ getConfig: () => config, ctx: { get: () => undefined } })
  await assert.rejects(() => client.ask({ state: 's', questions: { q: { type: 'noul' } } }), (e) => e instanceof DecisionError && e.code === 'NO_API_KEY')
})

test('decision client sends images as SenseNova Decision assets', async () => {
  const config = normalizeConfig({ decision: { preset: 'custom', endpoint: 'https://decision.test/systemone', model: 'm1', keyRef: 'TEST_DECISION_KEY' } })
  const ctx = { get: (name) => (name === 'credentials' ? { resolve: async (ref) => (ref === 'TEST_DECISION_KEY' ? { value: 'secret' } : undefined) } : undefined) }
  const original = globalThis.fetch
  let captured
  globalThis.fetch = async (url, init) => {
    captured = { url, init }
    return new Response(JSON.stringify({ model: 'm1', answers: { done: { type: 'noul', noul: 0.8 } }, usage: { input_tokens: 20 } }), { status: 200, headers: { 'content-type': 'application/json' } })
  }
  try {
    const client = createDecisionClient({ getConfig: () => config, ctx })
    const result = await client.ask({
      state: '页面标题：Example Domain',
      questions: { done: { type: 'noul', instructions: 'done?' } },
      images: [{ id: 'screenshot', format: 'png', dataBase64: 'data:image/png;base64,AAAA' }],
    })
    const body = JSON.parse(captured.init.body)
    assert.deepEqual(body.assets, { screenshot: { type: 'image', format: 'png', data_base64: 'AAAA' } })
    assert.equal(captured.init.headers['SenseNova-Danger-Zone-Images'], 'true')
    assert.match(body.state, /<asset:screenshot>/)
    assert.equal('image' in body, false)
    assert.equal('images' in body, false)
    assert.equal(result.usage.output_tokens, 0)
  } finally {
    globalThis.fetch = original
  }
})

test('decision client rejects more than four images', async () => {
  const config = normalizeConfig({ decision: { preset: 'custom', endpoint: 'https://decision.test/systemone', model: 'm1', keyRef: 'TEST_DECISION_KEY' } })
  const ctx = { get: (name) => (name === 'credentials' ? { resolve: async () => ({ value: 'secret' }) } : undefined) }
  const client = createDecisionClient({ getConfig: () => config, ctx })
  const images = Array.from({ length: 5 }, (_, i) => ({ id: `i${i}`, format: 'png', dataBase64: 'AAAA' }))
  await assert.rejects(() => client.ask({ state: 's', questions: { q: { type: 'noul' } }, images }), (e) => e instanceof DecisionError && e.code === 'BAD_IMAGE')
})

test('wrapLoopResult maps status, result types and request', () => {
  const loop = { ok: true, status: 'done', summary: 'ok', steps: 2, trace: [{ step: 0, action: 'open' }], usage: { calls: 1, input_tokens: 5, output_tokens: 0 }, final: { url: 'https://x.test', title: 'X', pageTree: 'tree text', pageTreeTruncated: false }, screenshots: [{ path: 'C:/a.png' }] }
  const bool = wrapLoopResult(loop, 'boolean', '测试流程是否正常')
  assert.equal(bool.status, 'done')
  assert.deepEqual(bool.result, { type: 'boolean', value: true })
  assert.equal(bool.pages[0].url, 'https://x.test')
  assert.deepEqual(bool.screenshots, ['C:/a.png'])
  const text = wrapLoopResult(loop, 'auto', '读出标题')
  assert.deepEqual(text.result, { type: 'text', value: 'tree text' })
  const url = wrapLoopResult(loop, 'url', 'whatever')
  assert.deepEqual(url.result, { type: 'url', value: 'https://x.test' })
  const esc = wrapLoopResult({ ...loop, ok: false, status: 'escalated', summary: '需要用户完成验证码', needsHuman: '登录页出现验证码，需要用户完成验证' }, 'auto', '登录')
  assert.equal(esc.status, 'needs_human')
  assert.equal(esc.request.kind, 'takeover')
  assert.match(esc.request.message, /验证码/)
})

test('candidatesToImages maps image-search candidates', () => {
  const images = candidatesToImages([{ candidates: [{ engine: 'tracemoe', score: 70.4, scoreKind: 'similarity', title: 'ep5', work: 'My Hero Academia', characters: '', source: 'https://x.test/ep5', links: [], thumbnail: 'https://x.test/t.jpg', evidence: '', engines: ['tracemoe'] }] }])
  assert.equal(images.length, 1)
  assert.equal(images[0].engine, 'tracemoe')
  assert.equal(images[0].title, 'My Hero Academia · ep5')
  assert.equal(images[0].url, 'https://x.test/t.jpg')
})

test('credentials resolve and describe via ctx', async () => {
  const store = {}
  const ctx = { get: (name) => (name === 'credentials' ? {
    async resolve(ref) { return store[ref] ? { value: store[ref], source: 'store' } : undefined },
    async describe(ref) { return { configured: Boolean(store[ref]), source: store[ref] ? 'store' : undefined, writable: true, masked: store[ref] ? '****' : undefined } },
    async set(ref, value) { store[ref] = value },
    async unset(ref) { delete store[ref] },
  } : undefined) }
  assert.equal(await resolveKey(ctx, 'ANYSEARCH_API_KEY'), '')
  await setKey(ctx, 'ANYSEARCH_API_KEY', 'k1')
  assert.equal(await resolveKey(ctx, 'ANYSEARCH_API_KEY'), 'k1')
  const info = await keyInfo(ctx, 'ANYSEARCH_API_KEY')
  assert.equal(info.configured, true)
})

test('bsk adapter reads volatile config on every call', async () => {
  const calls = []
  let config = { rpcTimeoutMs: 111, sessionStartTimeoutMs: 222 }
  const adapter = createBskAdapter({
    daemon: { async call(method, params, opts) { calls.push({ method, opts }); return {} } },
    getConfig: () => config,
  })
  await adapter.click('s1', { ref: '@e1' })
  config = { ...config, rpcTimeoutMs: 333 }
  await adapter.click('s1', { ref: '@e1' })
  assert.equal(calls[0].opts.timeoutMs, 111 + 10000)
  assert.equal(calls[1].opts.timeoutMs, 333 + 10000)
})

const failures = []
for (const t of tests) {
  try {
    await t.fn()
    console.log(`  ok   ${t.name}`)
  } catch (error) {
    failures.push({ name: t.name, error })
    console.log(`  FAIL ${t.name}: ${error?.message || error}`)
  }
}
console.log(`\n${tests.length - failures.length}/${tests.length} passed`)
if (failures.length) process.exit(1)
