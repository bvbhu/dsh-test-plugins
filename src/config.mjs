/**
 * Plugin configuration.
 *
 * The DSH profile configuration is the single source of truth: the Host entry
 * declares `Config` below, and every user-editable field is `.volatile()` so
 * the Settings form can edit it live through the config editor. Nothing in
 * this plugin writes a settings file of its own. Secrets are NOT configuration;
 * they stay in the DSH credential center (`ctx.credentials`).
 */

import z from '@deepseek-ai/schemastery'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SEARCH_ENGINE_IDS = ['ddg-lite', 'bing', 'searxng', 'anysearch', 'deepseek-search', 'exa', 'tavily', 'serper', 'firecrawl', 'searchapi', 'keenable', 'parallel']
export const IMAGE_ENGINE_IDS = ['saucenao', 'iqdb', 'tracemoe', 'ascii2d', 'yandex', 'lens', 'deepseek-image']

export const DECISION_PRESETS = {
  sensenova: {
    endpoint: 'https://token.sensenova.cn/sensenova-decision/v1/systemone',
    model: 'sensenova-decision',
    keyRef: 'SENSENOVA_DECISION_API_KEY',
  },
  typesafe: {
    endpoint: 'https://api.typesafe.ai/v1/systemone',
    model: 'jev-latest',
    keyRef: 'TYPESAFE_API_KEY',
  },
  aliyun: {
    endpoint: '',
    model: 'decision-model',
    keyRef: 'DASHSCOPE_API_KEY',
  },
  custom: {
    endpoint: '',
    model: '',
    keyRef: '',
  },
}

export const DEFAULT_CONFIG = {
  root: '',

  // Search
  engines: ['ddg-lite', 'bing', 'searxng', 'anysearch'],
  fallbackOrder: ['anysearch', 'bing', 'ddg-lite', 'searxng'],
  searchBudgetMs: 20000,
  engineTimeoutMs: 8000,
  blockedDomains: [],
  deepseekSearch: { enabled: false, maxPerCall: 1, decideByModel: true },
  takeoverSearch: true,

  // Fetch + browser routing
  takeoverFetch: true,
  browserRouting: {
    enabled: true,
    reuseOpenTab: true,
    fallbackOnHttpFailure: true,
    minChars: 400,
    browserWaitMs: 1500,
  },
  maxCharsPerPage: 200000,

  // Decision model (JEV / TypeSafe System One)
  decision: {
    preset: 'sensenova',
    endpoint: '',
    model: '',
    keyRef: '',
    workspaceId: '',
    region: 'cn-beijing',
    timeoutMs: 20000,
  },
  observationMode: 'text', // 'text' | 'text+image'
  doneThreshold: 0.6,
  minConfidence: 0.35,

  // Browser (bsk)
  bskPath: 'bsk',
  bskHome: '',
  manageDaemon: true,
  keepOpen: false,
  screenshots: 'final', // 'final' | 'every' | 'none'
  pageTree: true,
  maxSteps: 12,
  maxDurationMs: 180000,
  maxObservationChars: 6000,
  maxFinalChars: 6000,
  maxTargets: 30,
  maxValues: 12,
  allowRiskyActions: false,
  rpcTimeoutMs: 30000,
  sessionStartTimeoutMs: 70000,
  daemonReadyTimeoutMs: 15000,
  browser: '',

  // Image search
  imageEngines: ['saucenao', 'iqdb', 'tracemoe'],
  imageMaxResults: 5,
  imageTimeoutMs: 45000,
  imageMinConfidence: 60,
  imageCrop: 'full', // 'full' | 'top'
  ffmpegPath: '',
  proxyUrl: '',

  // Cache / budgets
  cacheEnabled: true,
  cacheTtlHours: 72,
  cacheMaxEntries: 400,
  maxSearchesPerTurn: 0,
  maxFetchesPerTurn: 0,
  maxCharsPerTurn: 0,
}

/**
 * DSH plugin Config schema. Fields marked `.volatile()` are shown in the
 * default Settings form and update in place without restarting the plugin.
 * The values are read through the stable references in `apply`.
 */
export const Config = z.object({
  root: z.string().default('').description('Runtime data directory; empty = DSH_BROWSER_TASK_ROOT or ~/.dsh/browser-task'),

  engines: z.array(z.string()).default([...DEFAULT_CONFIG.engines]).volatile()
    .description('Search engines used by web_search (ddg-lite, bing, searxng, anysearch, deepseek-search, ...)'),
  fallbackOrder: z.array(z.string()).default([...DEFAULT_CONFIG.fallbackOrder]).volatile()
    .description('Fallback order when a search engine fails'),
  searchBudgetMs: z.number().default(DEFAULT_CONFIG.searchBudgetMs).volatile()
    .description('Total search budget per call (ms)'),
  engineTimeoutMs: z.number().default(DEFAULT_CONFIG.engineTimeoutMs).volatile()
    .description('Timeout per search engine (ms)'),
  blockedDomains: z.array(z.string()).default([]).volatile()
    .description('Domains excluded from web_search results'),
  deepseekSearch: z.object({
    enabled: z.boolean().default(false).description('Use the paid DeepSeek Search API as a fallback'),
    maxPerCall: z.number().default(1).description('Maximum paid fallback calls per web_search'),
    decideByModel: z.boolean().default(true).description('Let the decision model decide whether to fall back'),
  }).default({}).volatile().description('DeepSeek Search API fallback'),
  takeoverSearch: z.boolean().default(true).volatile()
    .description('Register this plugin as the web_search provider when the profile has no explicit choice'),

  takeoverFetch: z.boolean().default(true).volatile()
    .description('Register this plugin as the web_fetch provider when the profile has no explicit choice'),
  browserRouting: z.object({
    enabled: z.boolean().default(true).description('Enable browser routing'),
    reuseOpenTab: z.boolean().default(true).description('Reuse an already-open tab for the same URL'),
    fallbackOnHttpFailure: z.boolean().default(true).description('Use the browser when HTTP fails or the page is too short'),
    minChars: z.number().default(400).description('Minimum extracted text length before using the browser'),
    browserWaitMs: z.number().default(1500).description('Extra wait after the browser reaches the page (ms)'),
  }).default({}).volatile().description('Browser routing for web_fetch'),
  maxCharsPerPage: z.number().default(DEFAULT_CONFIG.maxCharsPerPage).volatile()
    .description('Maximum characters returned for one fetched page'),

  decision: z.object({
    preset: z.string().default('sensenova').description('Decision endpoint preset: sensenova, aliyun or custom'),
    endpoint: z.string().default('').description('Decision endpoint; empty uses the preset default'),
    model: z.string().default('').description('Decision model name; empty uses the preset default'),
    keyRef: z.string().default('').description('Credential reference; empty uses the preset default'),
    workspaceId: z.string().default('').description('Aliyun WorkspaceId (aliyun preset only)'),
    region: z.string().default('cn-beijing').description('Aliyun region (aliyun preset only)'),
    timeoutMs: z.number().default(20000).description('Decision request timeout (ms)'),
  }).default({}).volatile().description('Decision model (JEV / TypeSafe System One)'),
  observationMode: z.string().default('text').volatile()
    .description('Observation mode: text or text+image'),
  doneThreshold: z.number().default(DEFAULT_CONFIG.doneThreshold).volatile()
    .description('Done probability threshold'),
  minConfidence: z.number().default(DEFAULT_CONFIG.minConfidence).volatile()
    .description('Minimum action confidence'),

  bskPath: z.string().default('bsk').volatile()
    .description('Path to the BrowserSkill executable'),
  bskHome: z.string().default('').volatile()
    .description('BSK_HOME directory; empty uses the default'),
  manageDaemon: z.boolean().default(true).volatile()
    .description('Start the bsk daemon automatically when it is not running'),
  keepOpen: z.boolean().default(false).volatile()
    .description('Keep the browser session open after a task'),
  screenshots: z.string().default('final').volatile()
    .description('Screenshot mode: final, every or none'),
  pageTree: z.boolean().default(true).volatile()
    .description('Return the page tree with browser_task results'),
  maxSteps: z.number().default(DEFAULT_CONFIG.maxSteps).volatile()
    .description('Maximum browser_task steps'),
  maxDurationMs: z.number().default(DEFAULT_CONFIG.maxDurationMs).volatile()
    .description('Maximum browser_task duration (ms)'),
  maxObservationChars: z.number().default(DEFAULT_CONFIG.maxObservationChars).volatile()
    .description('Maximum observation characters per step'),
  maxFinalChars: z.number().default(DEFAULT_CONFIG.maxFinalChars).volatile()
    .description('Maximum final result characters'),
  maxTargets: z.number().default(DEFAULT_CONFIG.maxTargets).volatile()
    .description('Maximum interactive targets kept in an observation'),
  maxValues: z.number().default(DEFAULT_CONFIG.maxValues).volatile()
    .description('Maximum candidate values'),
  allowRiskyActions: z.boolean().default(false).volatile()
    .description('Allow risky browser actions without asking the user'),
  rpcTimeoutMs: z.number().default(DEFAULT_CONFIG.rpcTimeoutMs).volatile()
    .description('BrowserSkill RPC timeout (ms)'),
  sessionStartTimeoutMs: z.number().default(DEFAULT_CONFIG.sessionStartTimeoutMs).volatile()
    .description('BrowserSkill session start timeout (ms)'),
  daemonReadyTimeoutMs: z.number().default(DEFAULT_CONFIG.daemonReadyTimeoutMs).volatile()
    .description('Daemon startup timeout (ms)'),
  browser: z.string().default('').volatile()
    .description('Browser instance id; empty uses the default'),

  imageEngines: z.array(z.string()).default([...DEFAULT_CONFIG.imageEngines]).volatile()
    .description('Reverse image search engines'),
  imageMaxResults: z.number().default(DEFAULT_CONFIG.imageMaxResults).volatile()
    .description('Maximum image search results'),
  imageTimeoutMs: z.number().default(DEFAULT_CONFIG.imageTimeoutMs).volatile()
    .description('Image search timeout (ms)'),
  imageMinConfidence: z.number().default(DEFAULT_CONFIG.imageMinConfidence).volatile()
    .description('Minimum image match confidence'),
  imageCrop: z.string().default('full').volatile()
    .description('Image crop mode: full or top'),
  ffmpegPath: z.string().default('').volatile()
    .description('ffmpeg executable path; empty auto-detects'),
  proxyUrl: z.string().default('').volatile()
    .description('Proxy URL used by image search'),

  cacheEnabled: z.boolean().default(true).volatile()
    .description('Enable search and image result caches'),
  cacheTtlHours: z.number().default(DEFAULT_CONFIG.cacheTtlHours).volatile()
    .description('Cache lifetime (hours)'),
  cacheMaxEntries: z.number().default(DEFAULT_CONFIG.cacheMaxEntries).volatile()
    .description('Maximum cache entries'),
  maxSearchesPerTurn: z.number().default(0).volatile()
    .description('Maximum web_search calls per turn; 0 = unlimited'),
  maxFetchesPerTurn: z.number().default(0).volatile()
    .description('Maximum web_fetch calls per turn; 0 = unlimited'),
  maxCharsPerTurn: z.number().default(0).volatile()
    .description('Maximum fetched characters per turn; 0 = unlimited'),
})

const LIMITS = {
  searchBudgetMs: [1000, 120000],
  engineTimeoutMs: [1000, 60000],
  maxSteps: [1, 30],
  maxDurationMs: [5000, 900000],
  maxObservationChars: [1000, 60000],
  maxFinalChars: [500, 30000],
  maxTargets: [1, 200],
  maxValues: [1, 50],
  imageMaxResults: [1, 20],
  imageTimeoutMs: [3000, 180000],
  imageMinConfidence: [0, 100],
  cacheTtlHours: [0, 24 * 365],
  cacheMaxEntries: [10, 5000],
  maxSearchesPerTurn: [0, 1000],
  maxFetchesPerTurn: [0, 1000],
  maxCharsPerTurn: [0, 10000000],
  maxCharsPerPage: [500, 1000000],
}

function clampInt(value, fallback, range) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  const [min, max] = range
  return Math.min(max, Math.max(min, Math.round(n)))
}

function clampFloat(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

function str(value, fallback = '') {
  return typeof value === 'string' ? value.trim() : fallback
}

function bool(value, fallback) {
  return typeof value === 'boolean' ? value : fallback
}

function list(value, allowed, fallback) {
  const raw = Array.isArray(value) ? value : []
  const known = raw.map((v) => String(v || '').trim()).filter((v) => allowed.includes(v))
  const unique = [...new Set(known)]
  return unique.length > 0 ? unique : [...fallback]
}

export function defaultRoot() {
  return process.env.DSH_BROWSER_TASK_ROOT || join(homedir(), '.dsh', 'browser-task')
}

/** Normalize a raw config object into the complete runtime shape. */
export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const d = input.decision && typeof input.decision === 'object' ? input.decision : {}
  const preset = ['sensenova', 'typesafe', 'aliyun', 'custom'].includes(d.preset) ? d.preset : 'sensenova'
  const br = input.browserRouting && typeof input.browserRouting === 'object' ? input.browserRouting : {}
  const ds = input.deepseekSearch && typeof input.deepseekSearch === 'object' ? input.deepseekSearch : {}
  const presetDefaults = DECISION_PRESETS[preset] || DECISION_PRESETS.sensenova
  const region = str(d.region, 'cn-beijing')
  const workspaceId = str(d.workspaceId, '')
  const aliyunEndpoint = workspaceId
    ? `https://${workspaceId}.${region}.maas.aliyuncs.com/compatible-mode/v1/systemone`
    : ''
  const endpoint = str(d.endpoint, '') || (preset === 'aliyun' ? aliyunEndpoint : presetDefaults.endpoint)
  return {
    root: str(input.root, '') || defaultRoot(),

    engines: list(input.engines, SEARCH_ENGINE_IDS, DEFAULT_CONFIG.engines),
    fallbackOrder: Array.isArray(input.fallbackOrder) && input.fallbackOrder.length
      ? input.fallbackOrder.map((v) => String(v || '').trim()).filter((v) => SEARCH_ENGINE_IDS.includes(v))
      : [...DEFAULT_CONFIG.fallbackOrder],
    searchBudgetMs: clampInt(input.searchBudgetMs, DEFAULT_CONFIG.searchBudgetMs, LIMITS.searchBudgetMs),
    engineTimeoutMs: clampInt(input.engineTimeoutMs, DEFAULT_CONFIG.engineTimeoutMs, LIMITS.engineTimeoutMs),
    blockedDomains: Array.isArray(input.blockedDomains) ? input.blockedDomains.map((v) => String(v || '').trim().toLowerCase()).filter(Boolean) : [],
    deepseekSearch: {
      enabled: bool(ds.enabled, false),
      maxPerCall: clampInt(ds.maxPerCall, 1, [0, 5]),
      decideByModel: bool(ds.decideByModel, true),
    },
    takeoverSearch: bool(input.takeoverSearch, true),
    takeoverFetch: bool(input.takeoverFetch, true),
    browserRouting: {
      enabled: bool(br.enabled, true),
      reuseOpenTab: bool(br.reuseOpenTab, true),
      fallbackOnHttpFailure: bool(br.fallbackOnHttpFailure, true),
      minChars: clampInt(br.minChars, 400, [50, 100000]),
      browserWaitMs: clampInt(br.browserWaitMs, 1500, [0, 30000]),
    },
    maxCharsPerPage: clampInt(input.maxCharsPerPage, DEFAULT_CONFIG.maxCharsPerPage, LIMITS.maxCharsPerPage),

    decision: {
      preset,
      endpoint,
      model: str(d.model, '') || presetDefaults.model,
      keyRef: str(d.keyRef, '') || presetDefaults.keyRef,
      workspaceId,
      region,
      timeoutMs: clampInt(d.timeoutMs, DEFAULT_CONFIG.decision.timeoutMs, [1000, 120000]),
    },
    observationMode: input.observationMode === 'text+image' ? 'text+image' : 'text',
    doneThreshold: clampFloat(input.doneThreshold, DEFAULT_CONFIG.doneThreshold, 0, 1),
    minConfidence: clampFloat(input.minConfidence, DEFAULT_CONFIG.minConfidence, 0, 1),

    bskPath: str(input.bskPath, 'bsk') || 'bsk',
    bskHome: str(input.bskHome, ''),
    manageDaemon: bool(input.manageDaemon, true),
    keepOpen: bool(input.keepOpen, false),
    screenshots: ['final', 'every', 'none'].includes(input.screenshots) ? input.screenshots : 'final',
    pageTree: bool(input.pageTree, true),
    maxSteps: clampInt(input.maxSteps, DEFAULT_CONFIG.maxSteps, LIMITS.maxSteps),
    maxDurationMs: clampInt(input.maxDurationMs, DEFAULT_CONFIG.maxDurationMs, LIMITS.maxDurationMs),
    maxObservationChars: clampInt(input.maxObservationChars, DEFAULT_CONFIG.maxObservationChars, LIMITS.maxObservationChars),
    maxFinalChars: clampInt(input.maxFinalChars, DEFAULT_CONFIG.maxFinalChars, LIMITS.maxFinalChars),
    maxTargets: clampInt(input.maxTargets, DEFAULT_CONFIG.maxTargets, LIMITS.maxTargets),
    maxValues: clampInt(input.maxValues, DEFAULT_CONFIG.maxValues, LIMITS.maxValues),
    allowRiskyActions: bool(input.allowRiskyActions, false),
    rpcTimeoutMs: clampInt(input.rpcTimeoutMs, DEFAULT_CONFIG.rpcTimeoutMs, [1000, 180000]),
    sessionStartTimeoutMs: clampInt(input.sessionStartTimeoutMs, DEFAULT_CONFIG.sessionStartTimeoutMs, [1000, 180000]),
    daemonReadyTimeoutMs: clampInt(input.daemonReadyTimeoutMs, DEFAULT_CONFIG.daemonReadyTimeoutMs, [1000, 120000]),
    browser: str(input.browser, ''),

    imageEngines: list(input.imageEngines, IMAGE_ENGINE_IDS, DEFAULT_CONFIG.imageEngines),
    imageMaxResults: clampInt(input.imageMaxResults, DEFAULT_CONFIG.imageMaxResults, LIMITS.imageMaxResults),
    imageTimeoutMs: clampInt(input.imageTimeoutMs, DEFAULT_CONFIG.imageTimeoutMs, LIMITS.imageTimeoutMs),
    imageMinConfidence: clampInt(input.imageMinConfidence, DEFAULT_CONFIG.imageMinConfidence, LIMITS.imageMinConfidence),
    imageCrop: input.imageCrop === 'top' ? 'top' : 'full',
    ffmpegPath: str(input.ffmpegPath, ''),
    proxyUrl: str(input.proxyUrl, ''),

    cacheEnabled: bool(input.cacheEnabled, true),
    cacheTtlHours: clampInt(input.cacheTtlHours, DEFAULT_CONFIG.cacheTtlHours, LIMITS.cacheTtlHours),
    cacheMaxEntries: clampInt(input.cacheMaxEntries, DEFAULT_CONFIG.cacheMaxEntries, LIMITS.cacheMaxEntries),
    maxSearchesPerTurn: clampInt(input.maxSearchesPerTurn, 0, LIMITS.maxSearchesPerTurn),
    maxFetchesPerTurn: clampInt(input.maxFetchesPerTurn, 0, LIMITS.maxFetchesPerTurn),
    maxCharsPerTurn: clampInt(input.maxCharsPerTurn, 0, LIMITS.maxCharsPerTurn),
  }
}
