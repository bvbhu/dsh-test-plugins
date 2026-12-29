import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const DEFAULTS = {
  decisionEndpoint: 'https://token.sensenova.cn/sensenova-decision/v1/systemone',
  decisionModel: 'sensenova-decision',
  decisionTimeoutMs: 20000,

  bskPath: 'bsk',
  bskHome: '',
  manageDaemon: true,
  daemonReadyTimeoutMs: 15000,
  rpcTimeoutMs: 30000,
  sessionStartTimeoutMs: 70000,
  browser: '',

  maxSteps: 12,
  maxDurationMs: 180000,
  maxObservationChars: 6000,
  maxFinalChars: 6000,
  maxTargets: 30,
  maxValues: 12,
  doneThreshold: 0.6,
  minConfidence: 0.35,
  allowRiskyActions: false,

  // Returned evidence and session lifetime.
  pageTree: true,
  screenshots: 'final', // 'final' | 'every' | 'none'
  keepOpen: false,

  apiKey: '',
  apiKeys: [],
  keysFile: '',
  credentialsRef: 'SENSENOVA_DECISION_API_KEY',
  migrateLegacyKeys: true,
}

function clampInt(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, Math.trunc(n)))
}

function clampFloat(value, fallback, min, max) {
  const n = Number(value)
  if (!Number.isFinite(n)) return fallback
  return Math.min(max, Math.max(min, n))
}

export function normalizeConfig(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  const c = { ...DEFAULTS, ...input }
  c.decisionEndpoint = String(c.decisionEndpoint || DEFAULTS.decisionEndpoint)
  c.decisionModel = String(c.decisionModel || DEFAULTS.decisionModel)
  c.decisionTimeoutMs = clampInt(c.decisionTimeoutMs, DEFAULTS.decisionTimeoutMs, 1000, 120000)
  c.daemonReadyTimeoutMs = clampInt(c.daemonReadyTimeoutMs, DEFAULTS.daemonReadyTimeoutMs, 1000, 120000)
  c.rpcTimeoutMs = clampInt(c.rpcTimeoutMs, DEFAULTS.rpcTimeoutMs, 1000, 180000)
  c.sessionStartTimeoutMs = clampInt(c.sessionStartTimeoutMs, DEFAULTS.sessionStartTimeoutMs, 1000, 180000)
  c.maxSteps = clampInt(c.maxSteps, DEFAULTS.maxSteps, 1, 30)
  c.maxDurationMs = clampInt(c.maxDurationMs, DEFAULTS.maxDurationMs, 5000, 900000)
  c.maxObservationChars = clampInt(c.maxObservationChars, DEFAULTS.maxObservationChars, 1000, 60000)
  c.maxFinalChars = clampInt(c.maxFinalChars, DEFAULTS.maxFinalChars, 500, 30000)
  c.maxTargets = clampInt(c.maxTargets, DEFAULTS.maxTargets, 1, 200)
  c.maxValues = clampInt(c.maxValues, DEFAULTS.maxValues, 1, 50)
  c.doneThreshold = clampFloat(c.doneThreshold, DEFAULTS.doneThreshold, 0, 1)
  c.minConfidence = clampFloat(c.minConfidence, DEFAULTS.minConfidence, 0, 1)
  c.allowRiskyActions = Boolean(c.allowRiskyActions)
  c.pageTree = c.pageTree !== false
  c.screenshots = ['final', 'every', 'none'].includes(c.screenshots) ? c.screenshots : DEFAULTS.screenshots
  c.keepOpen = c.keepOpen === true
  c.manageDaemon = c.manageDaemon !== false
  c.migrateLegacyKeys = c.migrateLegacyKeys !== false
  c.browser = typeof c.browser === 'string' ? c.browser.trim() : ''
  c.bskPath = String(c.bskPath || DEFAULTS.bskPath).trim()
  c.bskHome = String(c.bskHome || '').trim()
  return c
}

export function resolveBskHome(config = {}, env = process.env) {
  const raw = String(config.bskHome || env.BSK_HOME || '').trim()
  const home = env.USERPROFILE || env.HOME || homedir()
  if (!raw) return join(home, '.bsk')
  if (raw === '~') return home
  if (raw.startsWith('~/') || raw.startsWith('~\\')) return resolve(home, raw.slice(2))
  return resolve(raw)
}
