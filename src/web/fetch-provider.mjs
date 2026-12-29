/**
 * `ctx.web.registerFetchProvider` adapter for the official `web_fetch` tool.
 *
 * Uses the shared page router: reuse an open browser tab -> HTTP -> bsk
 * browser fallback. Returns the core contract `{ url, statusCode, body, truncated }`.
 */

export function createFetchProvider({ getConfig, pageFetcher, logger } = {}) {
  const config = () => getConfig?.() || {}
  return {
    id: config().fetchProviderId || 'browser-task-fetch',
    title: 'Browser task fetch',
    description: 'HTTP first (SSRF guarded), browser fallback when the page cannot be fetched directly.',
    available: () => true,
    async fetch(request, signal) {
      const url = String(request?.url || '').trim()
      if (!url) throw new Error('url is required')
      try {
        const page = await pageFetcher.fetchPage(url, { signal })
        logger?.info?.(`[browser-task] fetch ${url} -> ${page.statusCode} tier=${page.tier} chars=${page.chars}`)
        return {
          url: page.url || url,
          statusCode: page.statusCode || 200,
          body: { kind: 'text', content: page.text || '' },
          truncated: Boolean(page.truncated),
        }
      } catch (error) {
        logger?.warn?.(`[browser-task] fetch failed for ${url}: ${error?.message || error}`)
        throw error
      }
    },
  }
}
