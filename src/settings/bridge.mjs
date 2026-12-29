/**
 * Settings bridge (host half). The browser card reads and writes through:
 *
 *   GET  /api/dsh-bsk-and-search/state          settings + catalogues + key/ffmpeg/bsk status
 *   POST /api/dsh-bsk-and-search/save           merge + save settings
 *   POST /api/dsh-bsk-and-search/key            { action: 'status'|'set'|'clear', ref, value? }
 *   POST /api/dsh-bsk-and-search/cache/clear    empty search + image caches
 *   GET  /api/dsh-bsk-and-search/health         liveness, root and settings path
 *   POST /api/dsh-bsk-and-search/probe          bsk daemon / ffmpeg / keys summary
 *
 * Nothing here searches: no request leaves the machine until a tool call runs.
 */

import { cacheStats, clearCache, readCache } from '../image/cache.mjs'
import { resolveFfmpeg } from '../image/ffmpeg.mjs'
import { ENGINES } from '../engines/registry.mjs'
import { ENGINES as IMAGE_ENGINES } from '../image/config.mjs'
import { KEY_REFS, keyInfo, resolveKey, setKey, unsetKey } from '../credentials.mjs'
import { clearSearchCache } from '../search/pool.mjs'
import { resetIgnoredKey } from '../engines/anysearch.mjs'

export const PREFIX = '/api/dsh-bsk-and-search'
const MAX_BODY = 128 * 1024

function writeJson(res, status, body) {
  const payload = JSON.stringify(body)
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'cache-control': 'no-store',
    'referrer-policy': 'no-referrer',
  })
  res.end(payload)
}

async function readJsonBody(req) {
  const chunks = []
  let size = 0
  for await (const chunk of req) {
    size += chunk.length
    if (size > MAX_BODY) return undefined
    chunks.push(chunk)
  }
  if (size === 0) return {}
  try {
    return JSON.parse(Buffer.concat(chunks).toString('utf8'))
  } catch {
    return undefined
  }
}

function trusted(req) {
  const host = req.headers.host
  if (typeof host !== 'string' || !host) return false
  if (req.headers['sec-fetch-site'] === 'cross-site') return false
  const origin = req.headers.origin
  if (origin !== undefined && origin !== 'null') {
    try {
      if (new URL(origin).host !== host) return false
    } catch {
      return false
    }
  }
  return true
}

async function keyStatuses(ctx) {
  const out = {}
  for (const [name, ref] of Object.entries(KEY_REFS)) out[name] = await keyInfo(ctx, ref)
  return out
}

async function describeState({ ctx, getConfig, bskCli }) {
  const config = getConfig()
  const ffmpeg = await resolveFfmpeg(config.ffmpegPath)
  const imageRoot = `${config.root}/image`
  const cache = readCache(imageRoot)
  const keys = await keyStatuses(ctx)
  const anysearchConfigured = Boolean(await resolveKey(ctx, KEY_REFS.anysearch))
  let bsk = { available: false }
  try {
    bsk = { available: Boolean(bskCli) && (await bskCli.daemonAvailable()) }
  } catch {
    bsk = { available: false }
  }
  return {
    ok: true,
    root: config.root,
    settings: config,
    searchEngines: ENGINES,
    imageEngines: IMAGE_ENGINES.map((e) => ({ id: e.id, label: e.label, needs: e.needs, defaultOn: e.defaultOn, note: e.note })),
    keys,
    anysearchConfigured,
    ffmpeg: { ok: ffmpeg.ok, path: ffmpeg.path, detected: Boolean(ffmpeg.detected), error: ffmpeg.error },
    bsk,
    cache: cacheStats(cache),
  }
}

function buildRoutes(deps) {
  const { ctx, getConfig, setConfig, bskCli } = deps
  const route = (path, method, handler) => ({
    kind: 'exact',
    path,
    handler: async (req, res) => {
      if (!trusted(req)) {
        writeJson(res, 403, { ok: false, error: '只允许来自 DSH 页面本身的请求' })
        return
      }
      if (String(req.method || '').toUpperCase() !== method) {
        writeJson(res, 405, { ok: false, error: `只支持 ${method}` })
        return
      }
      try {
        if (method === 'GET') {
          writeJson(res, 200, await handler({}))
          return
        }
        const body = await readJsonBody(req)
        if (body === undefined) {
          writeJson(res, 400, { ok: false, error: '请求体不是合法 JSON（或超过 128 KB）' })
          return
        }
        writeJson(res, 200, await handler(body))
      } catch (error) {
        writeJson(res, 400, { ok: false, error: String(error?.message || error) })
      }
    },
  })

  return [
    route(`${PREFIX}/state`, 'GET', () => describeState({ ctx, getConfig, bskCli })),
    route(`${PREFIX}/save`, 'POST', async (body) => {
      const current = getConfig()
      const patch = body?.settings && typeof body.settings === 'object' ? body.settings : {}
      const next = { ...current, ...patch, root: current.root }
      setConfig(next)
      if (Object.prototype.hasOwnProperty.call(patch, 'anysearchApiKey')) resetIgnoredKey()
      return { ok: true, savedAt: new Date().toISOString(), ...(await describeState({ ctx, getConfig, bskCli })) }
    }),
    route(`${PREFIX}/key`, 'POST', async (body) => {
      const action = String(body?.action || 'status')
      if (action === 'status') return describeState({ ctx, getConfig, bskCli })
      const ref = String(body?.ref || '').trim()
      if (!ref) throw new Error('ref 不能为空')
      if (action === 'set') {
        await setKey(ctx, ref, String(body?.value || ''))
        if (ref === KEY_REFS.anysearch) resetIgnoredKey()
        return describeState({ ctx, getConfig, bskCli })
      }
      if (action === 'clear') {
        await unsetKey(ctx, ref)
        if (ref === KEY_REFS.anysearch) resetIgnoredKey()
        return describeState({ ctx, getConfig, bskCli })
      }
      throw new Error(`不支持的 key action: ${action}`)
    }),
    route(`${PREFIX}/cache/clear`, 'POST', () => {
      const stats = clearCache(`${getConfig().root}/image`)
      clearSearchCache(getConfig().root)
      return { ok: true, cache: stats }
    }),
    route(`${PREFIX}/health`, 'GET', () => ({ ok: true, root: getConfig().root, path: `${getConfig().root}/settings.json` })),
    route(`${PREFIX}/probe`, 'POST', async () => {
      const config = getConfig()
      const ffmpeg = await resolveFfmpeg(config.ffmpegPath)
      let daemon = false
      try { daemon = Boolean(bskCli) && (await bskCli.daemonAvailable()) } catch { daemon = false }
      return { ok: true, bskDaemon: daemon, ffmpeg: { ok: ffmpeg.ok, path: ffmpeg.path, error: ffmpeg.error }, decision: { preset: config.decision.preset, endpoint: config.decision.endpoint, model: config.decision.model } }
    }),
  ]
}

export function applySettingsBridge(ctx, deps) {
  ctx.inject(['webServer'], (sctx) => {
    sctx.effect(() => {
      const server = sctx.get('webServer')
      const disposers = buildRoutes({ ctx, ...deps }).map((entry) => server.register(entry))
      return () => {
        for (const dispose of disposers) {
          try { dispose() } catch { /* ignore */ }
        }
      }
    }, 'browser-task: settings bridge')
  })
}
