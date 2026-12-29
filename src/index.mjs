/**
 * dsh-bsk-and-search-with-decision-model — host entry.
 *
 * One bundle row registers:
 *   · tools         — `browser_task`
 *   · web providers — search `browser-task` and fetch `browser-task-fetch` (+ takeover when unset/factory)
 *   · webServer     — settings bridge at /api/dsh-bsk-and-search/*
 */

import { defaultRoot, loadConfig, normalizeConfig, saveConfig } from './config.mjs'
import { createSearchPool } from './search/pool.mjs'
import { createDecisionClient } from './decision/client.mjs'
import { createDaemonManager } from './browser/daemon-client.js'
import { createBskAdapter } from './browser/bsk-adapter.js'
import { createBskCli } from './fetch/browser.mjs'
import { createPageFetcher } from './fetch/page.mjs'
import { createSearchProvider } from './web/search-provider.mjs'
import { createFetchProvider } from './web/fetch-provider.mjs'
import { browserTaskTool } from './tools/browser-task.mjs'
import { applySettingsBridge } from './settings/bridge.mjs'

export const name = 'dsh-bsk-and-search-with-decision-model'
export const inject = ['tools']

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

function shouldTakeOverSearch(current) {
  return !current || OFFICIAL_SEARCH_IDS.has(current)
}

function shouldTakeOverFetch(current) {
  return !current || current === 'http' || current === 'deepseek-fetch-api'
}

export function apply(ctx, rawConfig = {}) {
  rawConfig = rawConfig || {}
  const root = typeof rawConfig.root === 'string' && rawConfig.root.trim() ? rawConfig.root.trim() : defaultRoot()
  let config = rawConfig && Object.keys(rawConfig).length > 1 ? normalizeConfig({ ...rawConfig, root }) : loadConfig(root)
  // Persist the normalized shape once so the settings page can edit it.
  try { config = saveConfig(root, config) } catch { /* read-only root is fine */ }

  const getConfig = () => config
  const setConfig = (next) => {
    config = saveConfig(root, normalizeConfig({ ...next, root }))
    return config
  }
  const logger = ctx.logger

  const decision = createDecisionClient({ getConfig, ctx, logger })
  const pool = createSearchPool({ getConfig, ctx, logger, getDecision: async () => decision })
  const bskCli = createBskCli({ getConfig, logger })
  const pageFetcher = createPageFetcher({ ctx, getConfig, logger, bskCli })
  const daemon = createDaemonManager({ config: { ...config }, logger })
  const bsk = createBskAdapter({ daemon, config })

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

      // Take over only when the current selection is unset or a factory default.
      const takeover = () => {
        const cfg = getConfig()
        const { searchProvider: currentSearch, fetchProvider: currentFetch, settings } = readWebSelection(ctx)
        const ops = []
        if (cfg.takeoverSearch !== false && shouldTakeOverSearch(currentSearch) && currentSearch !== searchProvider.id) {
          ops.push({ op: 'set', path: ['searchProvider'], value: searchProvider.id })
        }
        if (cfg.takeoverFetch !== false && shouldTakeOverFetch(currentFetch) && currentFetch !== fetchProvider.id) {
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

  // ---- settings bridge ----
  applySettingsBridge(ctx, { getConfig, setConfig, bskCli })

  logger?.info?.(`[browser-task] ready (root ${config.root}, decision ${config.decision.preset}:${config.decision.model})`)
}
