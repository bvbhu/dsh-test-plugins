/**
 * Host half of the settings page. The browser card
 * (`client/image-search-settings.js`) reads and writes through this small JSON
 * bridge:
 *
 *   GET  /api/dsh-image-search/state        → settings + engine catalogue + key/ffmpeg/cache status
 *   POST /api/dsh-image-search/save         → save engines, defaults, crop, cache, ffmpeg path, proxy
 *   POST /api/dsh-image-search/key          → { action: 'status' | 'set' | 'clear', value? }
 *   POST /api/dsh-image-search/cache/clear  → empty the result cache
 *   GET  /api/dsh-image-search/health       → liveness, root and settings path
 *
 * Nothing here searches: no image leaves the machine until a tool call runs.
 */

import { cacheStats, clearCache, readCache } from './cache.mjs'
import { defaultRoot, ENGINES, loadSettings, saveSettings } from './config.mjs'
import { clearKey, keyStatus, setKey } from './credentials.mjs'
import { resolveFfmpeg } from './ffmpeg.mjs'

export const PREFIX = '/api/dsh-image-search'
const MAX_BODY = 64 * 1024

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

/** Same-origin or loopback callers only: the page that uses this is served by this server. */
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

async function describeState(ctx, root) {
  const settings = loadSettings(root)
  const ffmpeg = await resolveFfmpeg(settings.ffmpegPath)
  const key = await keyStatus(ctx)
  const cache = readCache(root)
  return {
    ok: true,
    root,
    path: settings.path,
    settings: {
      engines: settings.engines,
      maxResults: settings.maxResults,
      timeoutMs: settings.timeoutMs,
      minConfidence: settings.minConfidence,
      crop: settings.crop,
      cacheEnabled: settings.cacheEnabled,
      cacheTtlHours: settings.cacheTtlHours,
      ffmpegPath: settings.ffmpegPath,
      proxyUrl: settings.proxyUrl,
    },
    engines: ENGINES.map((engine) => ({
      id: engine.id,
      label: engine.label,
      needs: engine.needs,
      defaultOn: engine.defaultOn,
      note: engine.note,
    })),
    key,
    ffmpeg: { ok: ffmpeg.ok, path: ffmpeg.path, detected: Boolean(ffmpeg.detected), error: ffmpeg.error },
    cache: cacheStats(cache),
  }
}

function buildRoutes({ ctx, config }) {
  const root = config.root || defaultRoot()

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
          writeJson(res, 400, { ok: false, error: '请求体不是合法 JSON（或超过 64 KB）' })
          return
        }
        writeJson(res, 200, await handler(body))
      } catch (error) {
        writeJson(res, 400, { ok: false, error: String(error?.message || error) })
      }
    },
  })

  return [
    route(`${PREFIX}/state`, 'GET', () => describeState(ctx, root)),
    route(`${PREFIX}/save`, 'POST', async (body) => {
      const saved = saveSettings(root, {
        ...loadSettings(root),
        ...(body?.settings && typeof body.settings === 'object' ? body.settings : {}),
      })
      return { ok: true, savedAt: new Date().toISOString(), ...(await describeState(ctx, root)), path: saved.path }
    }),
    route(`${PREFIX}/key`, 'POST', async (body) => {
      const action = String(body?.action || 'status')
      if (action === 'status') return describeState(ctx, root)
      if (action === 'set') {
        await setKey(ctx, String(body?.value || ''))
        return describeState(ctx, root)
      }
      if (action === 'clear') {
        await clearKey(ctx)
        return describeState(ctx, root)
      }
      throw new Error(`不支持的 key action: ${action}`)
    }),
    route(`${PREFIX}/cache/clear`, 'POST', () => {
      const stats = clearCache(root)
      return { ok: true, cache: stats }
    }),
    route(`${PREFIX}/health`, 'GET', () => ({ ok: true, root, path: loadSettings(root).path })),
  ]
}

export function apply(ctx, config = {}) {
  config = config || {}
  ctx.inject(['webServer'], (sctx) => {
    sctx.effect(() => {
      const server = sctx.get('webServer')
      const disposers = buildRoutes({ ctx, config }).map((entry) => server.register(entry))
      return () => {
        for (const dispose of disposers) {
          try {
            dispose()
          } catch {}
        }
      }
    }, 'image-search: settings bridge')
  })
}
