/**
 * Host-side checks without a DSH runtime: simulate the cordis surface the plugin
 * uses (`ctx.tools.register`, `ctx.effect`, `ctx.inject`, `ctx.get('webServer')`)
 * and assert the two tools and the five bridge routes really appear, dispose, and
 * answer.
 *
 * Run: node test/host.mjs
 */

import assert from 'node:assert/strict'
import { mkdirSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { apply } from '../src/index.mjs'
import { PREFIX } from '../src/settings-bridge.mjs'

const rootBase = join(tmpdir(), 'dsh-image-search-host-test')
mkdirSync(rootBase, { recursive: true })

let rootCounter = 0
/** Each test gets its own settings/cache directory, so state cannot leak. */
function newRoot() {
  rootCounter += 1
  const dir = join(rootBase, `case-${rootCounter}`)
  mkdirSync(dir, { recursive: true })
  return dir
}

function fakeCtx({ withWebServer = true } = {}) {
  const tools = new Map()
  const routes = []
  const effects = []
  const services = new Map()

  if (withWebServer) {
    services.set('webServer', {
      register(entry) {
        routes.push(entry)
        return () => {
          const index = routes.indexOf(entry)
          if (index >= 0) routes.splice(index, 1)
        }
      },
    })
  }

  const ctx = {
    logger: { info() {}, warn() {}, error() {} },
    tools: {
      register(definition) {
        tools.set(definition.name, definition)
        return () => tools.delete(definition.name)
      },
    },
    effect(setup, label) {
      const dispose = typeof setup === 'function' ? setup() : undefined
      effects.push({ label, dispose })
      return () => {
        if (typeof dispose === 'function') dispose()
      }
    },
    // Real cordis runs the callback only once its services exist, with a scoped ctx.
    inject(dependencies, callback) {
      const available = (name) => (name === 'tools' ? Boolean(ctx.tools) : services.has(name))
      if (!dependencies.every((name) => available(name))) return
      const scoped = {
        ...ctx,
        tools: ctx.tools,
        effect: ctx.effect,
        inject: ctx.inject,
        logger: ctx.logger,
        get: ctx.get,
      }
      callback(scoped)
    },
    get(name) {
      return services.get(name)
    },
    services,
  }
  return { ctx, tools, routes, effects }
}

function fakeRequest({ method = 'GET', origin, 'sec-fetch-site': site, body } = {}) {
  const payload = body === undefined ? '' : JSON.stringify(body)
  return {
    method,
    headers: { host: '127.0.0.1:55134', ...(origin ? { origin } : {}), ...(site ? { 'sec-fetch-site': site } : {}) },
    async *[Symbol.asyncIterator]() {
      if (payload) yield Buffer.from(payload)
    },
  }
}

function fakeResponse() {
  return {
    status: 0,
    headers: {},
    body: '',
    writeHead(status, headers) {
      this.status = status
      this.headers = headers || {}
    },
    end(body) {
      this.body = body
    },
  }
}

async function callRoute(routes, path, { method = 'GET', body, ...rest } = {}) {
  const route = routes.find((entry) => entry.path === path)
  assert.ok(route, `route not registered: ${path}`)
  const res = fakeResponse()
  await route.handler(fakeRequest({ method, body, ...rest }), res)
  return { status: res.status, json: res.body ? JSON.parse(res.body) : null }
}

const tests = []
const test = (name, task) => tests.push({ name, task })
let passed = 0
const failures = []

test('registers image_search and image_engines, and disposes them', () => {
  const { ctx, tools } = fakeCtx({ withWebServer: false })
  apply(ctx, { root: newRoot() })
  assert.deepEqual([...tools.keys()].sort(), ['image_engines', 'image_search'])
  const search = tools.get('image_search')
  assert.equal(search.parameters.required[0], 'image')
  assert.ok(search.output.render, 'image_search needs a render function')
  const effects = []
  // Re-apply on a fresh ctx and check the effect disposer removes the tools.
  const fresh = fakeCtx({ withWebServer: false })
  apply(fresh.ctx, { root: newRoot() })
  const cleanup = fresh.effects.find((entry) => entry.label === 'image-search: tools')
  assert.ok(cleanup, 'tools must be registered inside a labelled effect')
  cleanup.dispose()
  assert.equal(fresh.tools.size, 0, 'disposing the effect must unregister the tools')
})

test('registers the five settings routes', () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  assert.deepEqual(
    routes.map((route) => `${route.kind} ${route.path}`).sort(),
    [
      `${'exact'} ${PREFIX}/cache/clear`,
      `${'exact'} ${PREFIX}/health`,
      `${'exact'} ${PREFIX}/key`,
      `${'exact'} ${PREFIX}/save`,
      `${'exact'} ${PREFIX}/state`,
    ].sort(),
  )
})

test('GET /state reports engines, settings and ffmpeg', async () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  const { status, json } = await callRoute(routes, `${PREFIX}/state`)
  assert.equal(status, 200)
  assert.equal(json.ok, true)
  assert.equal(json.engines.length, 6)
  assert.deepEqual(json.settings.engines, ['saucenao', 'iqdb', 'tracemoe'])
  assert.equal(json.key.configured, false)
  assert.equal(typeof json.ffmpeg.ok, 'boolean')
})

test('POST /save persists settings and the clamp applies', async () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  const { status, json } = await callRoute(routes, `${PREFIX}/save`, {
    method: 'POST',
    body: { settings: { engines: ['saucenao', 'tracemoe', 'nope'], maxResults: 500, crop: 'top' } },
  })
  assert.equal(status, 200)
  assert.deepEqual(json.settings.engines, ['saucenao', 'tracemoe'])
  assert.equal(json.settings.maxResults, 20)
  assert.equal(json.settings.crop, 'top')
})

test('cross-site and foreign-origin requests are refused', async () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  const crossSite = await callRoute(routes, `${PREFIX}/state`, { 'sec-fetch-site': 'cross-site' })
  assert.equal(crossSite.status, 403)
  const foreign = await callRoute(routes, `${PREFIX}/state`, { origin: 'https://evil.example' })
  assert.equal(foreign.status, 403)
  const sameOrigin = await callRoute(routes, `${PREFIX}/state`, { origin: 'http://127.0.0.1:55134' })
  assert.equal(sameOrigin.status, 200)
})

test('wrong method and bad JSON are rejected', async () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  const wrongMethod = await callRoute(routes, `${PREFIX}/save`, { method: 'GET' })
  assert.equal(wrongMethod.status, 405)
  const route = routes.find((entry) => entry.path === `${PREFIX}/save`)
  const res = fakeResponse()
  await route.handler({ method: 'POST', headers: { host: '127.0.0.1:55134' }, async *[Symbol.asyncIterator]() { yield Buffer.from('{nope') } }, res)
  assert.equal(res.status, 400)
})

test('cache clear empties the result cache', async () => {
  const { ctx, routes } = fakeCtx()
  apply(ctx, { root: newRoot() })
  const cleared = await callRoute(routes, `${PREFIX}/cache/clear`, { method: 'POST', body: {} })
  assert.equal(cleared.status, 200)
  assert.equal(cleared.json.cache.entries, 0)
})

for (const { name, task } of tests) {
  try {
    await task()
    passed += 1
    process.stdout.write(`  ok   ${name}\n`)
  } catch (error) {
    failures.push({ name, error })
    process.stdout.write(`  FAIL ${name}: ${error.message}\n`)
  }
}

process.stdout.write(`\n${passed}/${tests.length} passed\n`)
if (failures.length > 0) {
  for (const failure of failures) process.stdout.write(`\n${failure.name}\n${failure.error.stack}\n`)
  process.exitCode = 1
}
