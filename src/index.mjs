/**
 * dsh-image-search — reverse image search for DSH.
 *
 * One bundle row registers both halves:
 *   · tools      — `image_search` (the product) and `image_engines` (catalogue + probe)
 *   · webServer  — the settings bridge under /api/dsh-image-search (see settings-bridge.mjs)
 *
 * All engines are free endpoints; SauceNAO anon is rate limited and Yandex/Lens
 * are frequently blocked, which is why they are off by default.
 */

import { apply as applyBridge } from './settings-bridge.mjs'
import { imageEnginesTool, imageSearchTool } from './tools.mjs'

export const name = 'dsh-image-search'
export const inject = ['tools']

export function apply(ctx, config = {}) {
  // Cordis passes `config: null` for rows whose YAML config is empty.
  config = config || {}

  ctx.inject(['tools'], (sctx) => {
    sctx.effect(() => {
      const disposeSearch = sctx.tools.register(imageSearchTool({ ctx, config }))
      const disposeEngines = sctx.tools.register(imageEnginesTool({ config }))
      return () => {
        try {
          disposeEngines()
        } catch {}
        try {
          disposeSearch()
        } catch {}
      }
    }, 'image-search: tools')
  })

  applyBridge(ctx, config)
  ctx.logger?.info?.(`[dsh-image-search] image_search / image_engines registered (root ${config.root || 'default'})`)
}
