/**
 * Plugin configuration: defaults, normalization, on-disk settings store.
 *
 * Settings live in `<root>/settings.json` (root defaults to
 * `~/.dsh/browser-task`, overridable with DSH_BROWSER_TASK_ROOT or the bundle
 * row's `root` config). Secrets are NOT stored here: they come from the DSH
 * credential center, the settings-page key fields, or the environment.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const SEARCH_ENGINE_IDS = ['ddg-lite', 'bing', 'searxng', 'anysearch', 'deepseek-search', 'exa', 'tavily', 'keenable', 'parallel']
export const IMAGE_ENGINE_IDS = ['saucenao', 'iqdb', 'tracemoe', 'ascii2d', 'yandex', 'lens', 'deepseek-image']

export const DECISION_PRESETS = {
  sensenova: {
    endpoint: 'https://token.sensenova.cn/sensenova-decision/v1/systemone',
    model: 'sensenova-decision',
    keyRef: 'SENSENOVA_DECISION_API_KEY',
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
  providerId: 'browser-task',

  // Fetch + browser routing
  takeoverFetch: true,
  fetchProviderId: 'browser-task-fetch',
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

export function settingsPath(root) {
  return join(root, 'settings.json')
}

/** Normalize a raw config/settings object into the complete shape. */
export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const d = input.decision && typeof input.decision === 'object' ? input.decision : {}
  const preset = ['sensenova', 'aliyun', 'custom'].includes(d.preset) ? d.preset : 'sensenova'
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
    providerId: str(input.providerId, 'browser-task') || 'browser-task',

    takeoverFetch: bool(input.takeoverFetch, true),
    fetchProviderId: str(input.fetchProviderId, 'browser-task-fetch') || 'browser-task-fetch',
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

export function loadConfig(root) {
  const file = settingsPath(root)
  if (!existsSync(file)) return normalizeConfig({ root })
  try {
    return normalizeConfig({ ...JSON.parse(readFileSync(file, 'utf8')), root })
  } catch {
    // A hand-edited file with a typo must not take the plugin down.
    return normalizeConfig({ root })
  }
}

export function saveConfig(root, raw) {
  const config = normalizeConfig({ ...raw, root })
  mkdirSync(root, { recursive: true })
  writeFileSync(settingsPath(root), `${JSON.stringify(config, null, 2)}\n`, 'utf8')
  return config
}
