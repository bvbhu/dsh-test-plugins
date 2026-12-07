/**
 * Engine catalogue, defaults and the on-disk settings store.
 *
 * Settings live in `<root>/settings.json` (root defaults to
 * `~/.dsh/image-search`, overridable with DSH_IMAGE_SEARCH_ROOT or the bundle
 * row's `root` config). The SauceNAO API key is NOT stored here: it comes from
 * `SAUCENAO_API_KEY` or the DSH credential center.
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'

export const ENGINE_IDS = ['saucenao', 'iqdb', 'tracemoe', 'ascii2d', 'yandex', 'lens']

/**
 * needs: 'bytes' = the image body is uploaded; 'url' = the engine can only be
 * handed a public image URL.
 * defaultOn is what a fresh install uses; ascii2d needs a browser-grade session
 * and is reset in some networks, Yandex/Lens sit behind CAPTCHA/blocking.
 */
export const ENGINES = [
  {
    id: 'saucenao',
    label: 'SauceNAO',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'pixiv / twitter / danbooru index; best for 2D artwork. Anonymous HTML endpoint unless a SauceNAO API key is configured.',
  },
  {
    id: 'iqdb',
    label: 'iqdb',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'anime image boards (danbooru / konachan / yande.re / zerochan / e-shuushuu).',
  },
  {
    id: 'tracemoe',
    label: 'trace.moe',
    needs: 'bytes',
    defaultOn: true,
    scale: 'similarity',
    note: 'animation frames only; identifies the episode and timestamp.',
  },
  {
    id: 'ascii2d',
    label: 'ascii2d',
    needs: 'bytes',
    defaultOn: false,
    scale: 'similarity',
    note: 'Japanese image boards; needs a first-page cookie and is reset in some networks.',
  },
  {
    id: 'yandex',
    label: 'Yandex Images',
    needs: 'url',
    defaultOn: false,
    scale: 'none',
    note: 'widest coverage, URL input only, frequently CAPTCHA-blocked.',
  },
  {
    id: 'lens',
    label: 'Google Lens',
    needs: 'url',
    defaultOn: false,
    scale: 'none',
    note: 'URL input only, often blocked without a browser session or proxy.',
  },
]

export const ENGINE_MAP = new Map(ENGINES.map((engine) => [engine.id, engine]))

export const DEFAULT_SETTINGS = {
  engines: ENGINES.filter((engine) => engine.defaultOn).map((engine) => engine.id),
  maxResults: 5,
  timeoutMs: 45000,
  minConfidence: 60,
  crop: 'full', // 'full' | 'top'
  cacheEnabled: true,
  cacheTtlHours: 168,
  ffmpegPath: '',
  proxyUrl: '',
}

const LIMITS = {
  maxResults: [1, 20],
  timeoutMs: [3000, 180000],
  minConfidence: [0, 100],
  cacheTtlHours: [0, 24 * 365],
}

export function defaultRoot() {
  return process.env.DSH_IMAGE_SEARCH_ROOT || join(homedir(), '.dsh', 'image-search')
}

export function settingsPath(root) {
  return join(root, 'settings.json')
}

function clampInt(value, fallback, range) {
  const number = Number(value)
  if (!Number.isFinite(number)) return fallback
  const [min, max] = range
  return Math.min(max, Math.max(min, Math.round(number)))
}

/** Only ids this build knows; unknown or disabled engines never enter the default set. */
export function normalizeEngines(value, fallback) {
  const list = Array.isArray(value) ? value : []
  const known = list.map((id) => String(id || '').trim()).filter((id) => ENGINE_MAP.has(id))
  const unique = [...new Set(known)]
  return unique.length > 0 ? unique : [...fallback]
}

export function normalizeSettings(raw = {}) {
  const input = raw && typeof raw === 'object' ? raw : {}
  return {
    engines: normalizeEngines(input.engines, DEFAULT_SETTINGS.engines),
    maxResults: clampInt(input.maxResults, DEFAULT_SETTINGS.maxResults, LIMITS.maxResults),
    timeoutMs: clampInt(input.timeoutMs, DEFAULT_SETTINGS.timeoutMs, LIMITS.timeoutMs),
    minConfidence: clampInt(input.minConfidence, DEFAULT_SETTINGS.minConfidence, LIMITS.minConfidence),
    crop: input.crop === 'top' ? 'top' : 'full',
    cacheEnabled: input.cacheEnabled !== false,
    cacheTtlHours: clampInt(input.cacheTtlHours, DEFAULT_SETTINGS.cacheTtlHours, LIMITS.cacheTtlHours),
    ffmpegPath: typeof input.ffmpegPath === 'string' ? input.ffmpegPath.trim() : '',
    proxyUrl: typeof input.proxyUrl === 'string' ? input.proxyUrl.trim() : '',
  }
}

export function loadSettings(root) {
  const file = settingsPath(root)
  if (!existsSync(file)) return { ...DEFAULT_SETTINGS, path: file }
  try {
    return { ...normalizeSettings(JSON.parse(readFileSync(file, 'utf8'))), path: file }
  } catch {
    // A hand-edited file with a typo must not take the plugin down.
    return { ...DEFAULT_SETTINGS, path: file, error: `settings.json 不是合法 JSON: ${file}` }
  }
}

export function saveSettings(root, raw) {
  const settings = normalizeSettings(raw)
  mkdirSync(root, { recursive: true })
  writeFileSync(settingsPath(root), `${JSON.stringify(settings, null, 2)}\n`, 'utf8')
  return { ...settings, path: settingsPath(root) }
}
