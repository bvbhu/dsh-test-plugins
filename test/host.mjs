// Host-side registration tests with a fake Cordis context (no DSH runtime).
import assert from 'node:assert/strict'
import { mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { apply } from '../src/index.mjs'
import { browserTaskTool } from '../src/tools/browser-task.mjs'
import { createSearchProvider } from '../src/web/search-provider.mjs'
import { PREFIX } from '../src/settings/bridge.mjs'

const tests = []
function test(name, fn) { tests.push({ name, fn }) }

const SUBSET_KEYWORDS = new Set(['type', 'oneOf', 'properties', 'required', 'additionalProperties', 'items', 'enum', 'const', 'description', 'title', 'default', 'examples'])
const SUBSET_TYPES = new Set(['object', 'array', 'string', 'number', 'integer', 'boolean', 'null'])
function schemaViolations(node, path = 'schema', violations = []) {
  if (node === null || typeof node !== 'object' || Array.isArray(node)) { violations.push(`${path} must be a schema object`); return violations }
  for (const key of Object.keys(node)) if (!SUBSET_KEYWORDS.has(key)) violations.push(`${path}.${key} is not a supported keyword`)
  if (node.type !== undefined) {
    if (Array.isArray(node.type)) violations.push(`${path}.type must be a single type string`)
    else if (!SUBSET_TYPES.has(node.type)) violations.push(`${path}.type unsupported`)
  }
  if (node.properties !== undefined) {
    if (node.type !== 'object') violations.push(`${path}.properties requires object`)
    else for (const [k, v] of Object.entries(node.properties)) schemaViolations(v, `${path}.properties.${k}`, violations)
  }
  if (node.required !== undefined) {
    if (!Array.isArray(node.required) || node.required.some((x) => typeof x !== 'string')) violations.push(`${path}.required must be strings`)
    else if (node.type === 'object') for (const k of node.required) if (!node.properties || !Object.hasOwn(node.properties, k)) violations.push(`${path}.required names "${k}" not in properties`)
  }
  if (node.items !== undefined) {
    if (node.type !== 'array') violations.push(`${path}.items requires array`)
    else schemaViolations(node.items, `${path}.items`, violations)
  }
  return violations
}

function fakeCtx() {
  const tools = []
  const searchProviders = []
  const fetchProviders = []
  const routes = []
  const mutations = []
  const logs = []
  const services = {
    tools: {
      register(def) { tools.push(def); return () => { const i = tools.indexOf(def); if (i >= 0) tools.splice(i, 1) } },
    },
    web: {
      registerSearchProvider(p) { searchProviders.push(p); return () => { const i = searchProviders.indexOf(p); if (i >= 0) searchProviders.splice(i, 1) } },
      registerFetchProvider(p) { fetchProviders.push(p); return () => { const i = fetchProviders.indexOf(p); if (i >= 0) fetchProviders.splice(i, 1) } },
    },
    webServer: {
      register(route) { routes.push(route); return () => { const i = routes.indexOf(route); if (i >= 0) routes.splice(i, 1) } },
    },
    settings: {
      describe() { return [{ ns: 'web', value: {} }] },
      async mutate(ns, ops) { mutations.push({ ns, ops }) },
    },
    credentials: {
      async resolve() { return undefined },
      async describe(ref) { return { configured: ref === 'ANYSEARCH_API_KEY', source: 'store', writable: true, masked: '****' } },
      async set() {},
      async unset() {},
    },
  }
  const ctx = {
    logger: { info: (m) => logs.push(String(m)), warn: (m) => logs.push(String(m)), error: (m) => logs.push(String(m)), debug() {} },
    get: (name) => services[name],
    inject(names, callback) {
      // Only invoke when the requested services exist (mirrors Cordis injection).
      if (names.every((n) => services[n])) {
        const sctx = { ...ctx, tools: services.tools, web: services.web, webServer: services.webServer, get: ctx.get, effect: (fn) => { const d = fn(); return () => { if (typeof d === 'function') d() } } }
        callback(sctx)
      }
    },
    effect(fn) { return fn() },
    ...services,
  }
  return { ctx, tools, searchProviders, fetchProviders, routes, mutations, logs, services }
}

test('tool schemas stay inside the DSH JSON Schema subset', () => {
  const tool = browserTaskTool({ ctx: { logger: {} }, getConfig: () => ({ screenshots: 'final', maxDurationMs: 1000 }), decision: null, bsk: null })
  const violations = [...schemaViolations(tool.parameters, `${tool.name}.parameters`), ...schemaViolations(tool.output.schema, `${tool.name}.output.schema`)]
  assert.deepEqual(violations, [])
  assert.equal(typeof tool.output.render, 'function')
})

test('apply registers browser_task, both web providers and settings routes', () => {
  const root = mkdtempSync(join(tmpdir(), 'bt-host-'))
  try {
    const f = fakeCtx()
    apply(f.ctx, { root })
    assert.equal(f.tools.length, 1)
    assert.equal(f.tools[0].name, 'browser_task')
    assert.equal(f.searchProviders.length, 1)
    assert.equal(f.searchProviders[0].id, 'browser-task')
    assert.equal(f.fetchProviders.length, 1)
    assert.equal(f.fetchProviders[0].id, 'browser-task-fetch')
    assert.ok(f.routes.length >= 5)
    assert.ok(f.routes.every((r) => r.path.startsWith(PREFIX)))
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('provider takeover writes searchProvider and fetchProvider when unset', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bt-host2-'))
  try {
    const f = fakeCtx()
    apply(f.ctx, { root })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(f.mutations.length, 1)
    const paths = f.mutations[0].ops.map((op) => `${op.path[0]}=${op.value}`).sort()
    assert.deepEqual(paths, ['fetchProvider=browser-task-fetch', 'searchProvider=browser-task'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('provider takeover does not override an explicit provider', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bt-host3-'))
  try {
    const f = fakeCtx()
    f.services.settings.describe = () => [{ ns: 'web', value: { searchProvider: 'exa', fetchProvider: 'http' } }]
    apply(f.ctx, { root })
    await new Promise((r) => setTimeout(r, 10))
    assert.equal(f.mutations.length, 1)
    assert.deepEqual(f.mutations[0].ops.map((op) => `${op.path[0]}=${op.value}`), ['fetchProvider=browser-task-fetch'])
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

test('search provider returns the core source format', async () => {
  const provider = createSearchProvider({
    getConfig: () => ({ providerId: 'browser-task' }),
    pool: { async run() { return { sources: [{ url: 'https://a.test', title: 'A', snippet: 's', summary: 'sum', publishedAt: '2026-01-01' }], truncated: false, diagnostics: { engines: [{ id: 'bing', count: 1 }], elapsedMs: 5 } } } },
  })
  const out = await provider.search({ query: 'q', maxResults: 5 })
  assert.deepEqual(Object.keys(out).sort(), ['sources', 'truncated'])
  assert.deepEqual(Object.keys(out.sources[0]).sort(), ['publishedAt', 'snippet', 'summary', 'title', 'url'])
})

test('settings bridge routes enforce method, origin and JSON', async () => {
  const root = mkdtempSync(join(tmpdir(), 'bt-host4-'))
  try {
    const f = fakeCtx()
    apply(f.ctx, { root })
    const find = (suffix) => f.routes.find((r) => r.path === `${PREFIX}${suffix}`)
    const call = async (route, { method = 'GET', headers = {}, body } = {}) => {
      const chunks = body !== undefined ? [Buffer.from(typeof body === 'string' ? body : JSON.stringify(body))] : []
      const req = { method, headers: { host: '127.0.0.1:1', ...headers }, async *[Symbol.asyncIterator]() { for (const c of chunks) yield c } }
      let status = 0; let text = ''
      const res = { writeHead(s) { status = s }, end(p) { text = p } }
      await route.handler(req, res)
      return { status, body: JSON.parse(text) }
    }
    const state = await call(find('/state'))
    assert.equal(state.status, 200)
    assert.equal(state.body.ok, true)
    assert.equal(state.body.keys.anysearch.configured, true)
    const cross = await call(find('/state'), { headers: { 'sec-fetch-site': 'cross-site' } })
    assert.equal(cross.status, 403)
    const wrong = await call(find('/save'), { method: 'GET' })
    assert.equal(wrong.status, 405)
    const bad = await call(find('/save'), { method: 'POST', body: '{bad json' })
    assert.equal(bad.status, 400)
    const saved = await call(find('/save'), { method: 'POST', body: { settings: { maxSteps: 20, takeoverSearch: false } } })
    assert.equal(saved.status, 200)
    assert.equal(saved.body.settings.maxSteps, 20)
    assert.equal(saved.body.settings.takeoverSearch, false)
    const health = await call(find('/health'))
    assert.equal(health.body.ok, true)
  } finally {
    rmSync(root, { recursive: true, force: true })
  }
})

const failures = []
for (const t of tests) {
  try { await t.fn(); console.log(`  ok   ${t.name}`) } catch (error) { failures.push({ name: t.name, error }); console.log(`  FAIL ${t.name}: ${error?.stack || error}`) }
}
console.log(`\n${tests.length - failures.length}/${tests.length} passed`)
if (failures.length) process.exit(1)
