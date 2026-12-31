/**
 * Search engine catalogue: metadata + lazy module lookup.
 */

export const ENGINES = [
  { id: 'ddg-lite', label: 'DuckDuckGo Lite', envKey: '', defaultOn: true, cost: 'free', timeRange: true },
  { id: 'bing', label: 'Bing', envKey: '', defaultOn: true, cost: 'free', timeRange: true },
  { id: 'searxng', label: 'SearXNG', envKey: '', defaultOn: true, cost: 'free', timeRange: true },
  { id: 'anysearch', label: 'AnySearch', envKey: 'ANYSEARCH_API_KEY', defaultOn: true, cost: 'free', timeRange: false },
  { id: 'deepseek-search', label: 'DeepSeek Search API', envKey: 'DEEPSEEK_API_KEY', defaultOn: false, cost: 'paid', timeRange: true },
  { id: 'exa', label: 'Exa', envKey: 'EXA_API_KEY', defaultOn: false, cost: 'keyed', timeRange: false },
  { id: 'tavily', label: 'Tavily', envKey: 'TAVILY_API_KEY', defaultOn: false, cost: 'keyed', timeRange: false },
  { id: 'serper', label: 'Serper', envKey: 'SERPER_API_KEY', defaultOn: false, cost: 'keyed', timeRange: true },
  { id: 'firecrawl', label: 'Firecrawl', envKey: 'FIRECRAWL_API_KEY', defaultOn: false, cost: 'keyed', timeRange: true },
  { id: 'searchapi', label: 'SearchApi.io', envKey: 'SEARCHAPI_API_KEY', defaultOn: false, cost: 'keyed', timeRange: false },
  { id: 'keenable', label: 'Keenable', envKey: 'KEENABLE_API_KEY', defaultOn: false, cost: 'keyed', timeRange: false },
  { id: 'parallel', label: 'Parallel', envKey: 'PARALLEL_API_KEY', defaultOn: false, cost: 'keyed', timeRange: false },
]

export const ENGINE_MAP = new Map(ENGINES.map((e) => [e.id, e]))

export function engineMeta(id) {
  return ENGINE_MAP.get(id) || { id, label: id, envKey: '', defaultOn: false, cost: 'free', timeRange: false }
}

/** Load one engine module (the keyed ones are optional). */
export async function loadEngine(id) {
  switch (id) {
    case 'ddg-lite': return import('./ddg-lite.mjs')
    case 'bing': return import('./bing.mjs')
    case 'searxng': return import('./searxng.mjs')
    case 'anysearch': return import('./anysearch.mjs')
    case 'deepseek-search': return import('./deepseek-search.mjs')
    case 'tavily': return import('./tavily.mjs')
    case 'exa': return import('./exa.mjs')
    case 'serper': return import('./serper.mjs')
    case 'firecrawl': return import('./firecrawl.mjs')
    case 'searchapi': return import('./searchapi.mjs')
    default: return null
  }
}
