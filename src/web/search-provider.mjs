/**
 * `ctx.web.registerSearchProvider` adapter for the official `web_search` tool.
 *
 * Model-visible output stays exactly the core contract: `{ sources, truncated }`.
 * No engine notes, evidence summaries or custom fields are added.
 */

export function createSearchProvider({ getConfig, pool, logger } = {}) {
  const config = () => getConfig?.() || {}
  return {
    id: config().providerId || 'browser-task',
    title: 'Browser task search',
    description: 'Free-first multi-engine search (AnySearch, DuckDuckGo Lite, Bing, SearXNG, optional DeepSeek Search API).',
    available: () => true,
    async search(request, signal) {
      const cfg = config()
      const query = String(request?.query || '').trim()
      if (!query) return { sources: [], truncated: false }
      const maxResults = Number(request?.maxResults) > 0 ? Number(request.maxResults) : 10
      try {
        const { sources, truncated, diagnostics } = await pool.run({ query, maxResults, signal })
        logger?.info?.(`[browser-task] search "${query.slice(0, 60)}": ${sources.length} sources, ${diagnostics?.elapsedMs ?? 0}ms, engines=${(diagnostics?.engines || []).map((e) => `${e.id}:${e.count}${e.error ? '!' : ''}`).join(',')}${diagnostics?.cached ? ' (cached)' : ''}`)
        return { sources, truncated }
      } catch (error) {
        logger?.warn?.(`[browser-task] search failed: ${error?.message || error}`)
        return { sources: [], truncated: false }
      }
    },
  }
}
