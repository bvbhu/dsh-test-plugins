/**
 * dsh-bsk-and-search-with-decision-model — host entry.
 *
 * One bundle row registers:
 *   · tools         — `browser_task`
 *   · web providers — search `browser-task` and fetch `browser-task-fetch` (+ takeover when unset/factory)
 *   · Config        — DSH profile configuration (volatile fields are the
 *                     default Settings form; no plugin-owned settings file)
 */

import { Config, normalizeConfig } from './config.mjs'
import { createSearchPool } from './search/pool.mjs'
import { createDecisionClient } from './decision/client.mjs'
import { createDaemonManager } from './browser/daemon-client.js'
import { createBskAdapter } from './browser/bsk-adapter.js'
import { createBskCli } from './fetch/browser.mjs'
import { createPageFetcher } from './fetch/page.mjs'
import { createSearchProvider } from './web/search-provider.mjs'
import { createFetchProvider } from './web/fetch-provider.mjs'
import { browserTaskTool } from './tools/browser-task.mjs'

export const name = 'dsh-bsk-and-search-with-decision-model'
export const inject = ['tools']
export { Config }

const OFFICIAL_SEARCH_IDS = new Set(['deepseek-search-api', 'deepseek-official'])

function readWebSelection(ctx) {
  try {
    const settings = ctx.get?.('settings') ?? ctx.settings
    const entries = settings?.describe?.({ redactSecrets: true }) || []
    const web = entries.find((entry) => String(entry.ns) === 'web')
    const value = web?.value && typeof web.value === 'object' ? web.value : {}
    return { searchProvider: value.searchProvider, fetchProvider: value.fetchProvider, settings }
  } catch {
    return { searchProvider: undefined, fetchProvider: undefined, settings: null }
  }
}

function shouldTakeOverSearch(current, registered) {
  if (!current || OFFICIAL_SEARCH_IDS.has(current)) return true
  // A configured id that no longer names a registered provider is stale (for
  // example after uninstalling the plugin that supplied it); replace it.
  return registered.size > 0 && !registered.has(current)
}

function shouldTakeOverFetch(current, registered) {
  if (!current || current === 'http' || current === 'deepseek-fetch-api') return true
  return registered.size > 0 && !registered.has(current)
}

/** Resolve DSH's volatile Config references into plain values. */
function plainConfig(config) {
  const input = config && typeof config === 'object' ? config : {}
  const out = {}
  for (const [key, value] of Object.entries(input)) {
    out[key] = value && typeof value === 'object' && typeof value.get === 'function' ? value.get() : value
  }
  return out
}

export function apply(ctx, config = {}) {
  // `config` holds DSH volatile references (or plain values in tests). Read
  // them on every call so Settings edits take effect without a remount.
  const getConfig = () => normalizeConfig(plainConfig(config))
  const initial = getConfig()
  const logger = ctx.logger

  const decision = createDecisionClient({ getConfig, ctx, logger })
  const pool = createSearchPool({ getConfig, ctx, logger, getDecision: async () => decision })
  const bskCli = createBskCli({ getConfig, logger })
  const pageFetcher = createPageFetcher({ ctx, getConfig, logger, bskCli })
  const daemon = createDaemonManager({ getConfig, logger })
  const bsk = createBskAdapter({ daemon, getConfig })

  // ---- tool ----
  ctx.inject(['tools'], (sctx) => {
    sctx.effect(() => {
      let dispose
      try {
        dispose = sctx.tools.register(browserTaskTool({ ctx, getConfig, decision, bsk, bskCli }))
      } catch (error) {
        logger?.error?.(`[browser-task] failed to register browser_task (conflict with another plugin?): ${error?.message || error}`)
        return () => {}
      }
      return () => {
        try { dispose() } catch { /* ignore */ }
        try { daemon.dispose?.() } catch { /* ignore */ }
      }
    }, 'browser-task: tool')
  })

  // ---- web providers + takeover ----
  ctx.inject(['web'], (sctx) => {
    sctx.effect(() => {
      const searchProvider = createSearchProvider({ getConfig, pool, logger })
      const fetchProvider = createFetchProvider({ getConfig, pageFetcher, logger })
      const disposers = []
      try {
        disposers.push(sctx.web.registerSearchProvider(searchProvider))
      } catch (error) {
        logger?.warn?.(`[browser-task] search provider registration failed: ${error?.message || error}`)
      }
      try {
        disposers.push(sctx.web.registerFetchProvider(fetchProvider))
      } catch (error) {
        logger?.warn?.(`[browser-task] fetch provider registration failed: ${error?.message || error}`)
      }

      const registered = (() => {
        try {
          const list = sctx.web.listProviders?.()
          return {
            search: new Set((list?.search || []).map((provider) => provider.id)),
            fetch: new Set((list?.fetch || []).map((provider) => provider.id)),
          }
        } catch {
          return { search: new Set(), fetch: new Set() }
        }
      })()

      // Take over when the selection is unset, a factory default, or a stale id
      // whose provider is no longer registered.
      const takeover = () => {
        const cfg = getConfig()
        const { searchProvider: currentSearch, fetchProvider: currentFetch, settings } = readWebSelection(ctx)
        const ops = []
        if (cfg.takeoverSearch !== false && shouldTakeOverSearch(currentSearch, registered.search) && currentSearch !== searchProvider.id) {
          ops.push({ op: 'set', path: ['searchProvider'], value: searchProvider.id })
        }
        if (cfg.takeoverFetch !== false && shouldTakeOverFetch(currentFetch, registered.fetch) && currentFetch !== fetchProvider.id) {
          ops.push({ op: 'set', path: ['fetchProvider'], value: fetchProvider.id })
        }
        if (ops.length > 0 && settings?.mutate) {
          Promise.resolve(settings.mutate('web', ops)).then(() => {
            logger?.info?.(`[browser-task] took over web providers: ${ops.map((op) => `${op.path[0]}=${op.value}`).join(', ')}`)
          }).catch((error) => {
            logger?.warn?.(`[browser-task] provider takeover failed (${error?.message || error}); set searchProvider: ${searchProvider.id} / fetchProvider: ${fetchProvider.id} in the profile patch manually`)
          })
        }
      }
      takeover()
      return () => {
        for (const dispose of disposers) {
          try { dispose() } catch { /* ignore */ }
        }
      }
    }, 'browser-task: web providers')
  })

  logger?.info?.(`[browser-task] ready (root ${initial.root}, decision ${initial.decision.preset}:${initial.decision.model})`)
}
