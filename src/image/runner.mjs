/**
 * Image search runner built on the engines copied from dsh-image-search.
 */

import { runSearch } from './search.mjs'
import { normalizeImage } from './input.mjs'
import { cropTop, extractFrames, resolveFfmpeg } from './ffmpeg.mjs'
import { resolveKey } from '../credentials.mjs'

/**
 * Run reverse image search (single image or video frames).
 *
 * @param {object} input
 * @param {string} [input.image] local path / URL / data URL
 * @param {string} [input.video] video path (needs ffmpeg)
 * @param {number[]} [input.at] frame times in seconds
 * @param {string[]} [input.engines]
 * @param {object} input.config normalized plugin config
 * @param {object} [input.ctx]
 * @param {AbortSignal} [input.signal]
 */
export async function runImageSearch({ image, video, at, engines, config, ctx, signal }) {
  const settings = {
    engines: config.imageEngines,
    maxResults: config.imageMaxResults,
    timeoutMs: config.imageTimeoutMs,
    minConfidence: config.imageMinConfidence,
    crop: config.imageCrop,
    cacheEnabled: config.cacheEnabled,
    cacheTtlHours: config.cacheTtlHours,
    ffmpegPath: config.ffmpegPath,
    proxyUrl: config.proxyUrl,
  }
  const requested = (Array.isArray(engines) && engines.length ? engines : settings.engines).filter((id) => settings.engines.includes(id))
  const apiKey = await resolveKey(ctx, 'SAUCENAO_API_KEY')
  const root = config.root
  const useCache = true

  if (video) {
    const times = (Array.isArray(at) ? at : []).map((v) => Number(v)).filter((v) => Number.isFinite(v)).slice(0, 6)
    if (times.length === 0) throw new Error('给了 video 但没有合法 at 时间点（秒）')
    const ffmpeg = await resolveFfmpeg(settings.ffmpegPath)
    if (!ffmpeg.ok) throw new Error(`需要 ffmpeg 才能抽帧：${ffmpeg.error}`)
    const frames = await extractFrames({ video: String(video), at: times, ffmpegPath: ffmpeg.path, signal })
    const rounds = []
    for (const frame of frames) {
      const normalized = await normalizeImage(`data:image/jpeg;base64,${frame.bytes.toString('base64')}`)
      const round = await runSearch({ image: normalized, engines: requested, settings, apiKey, useCache, signal, root })
      rounds.push({ at: frame.at, ...round })
    }
    return { rounds, reliable: rounds.some((r) => r.reliable), confidence: rounds.reduce((m, r) => Math.max(m, r.confidence ?? -1), -1) || null, note: '', image: { kind: 'video', frames: rounds.length } }
  }

  let normalized = await normalizeImage(String(image ?? ''))
  let cropped = false
  if (settings.crop === 'top') {
    const ffmpeg = await resolveFfmpeg(settings.ffmpegPath)
    if (ffmpeg.ok) {
      const result = await cropTop({ bytes: normalized.bytes, ffmpegPath: ffmpeg.path, mime: normalized.mime })
      if (result.cropped) {
        normalized = await normalizeImage(`data:image/jpeg;base64,${result.bytes.toString('base64')}`)
        normalized.sourceUrl = undefined
        cropped = true
      }
    }
  }
  const round = await runSearch({ image: normalized, engines: requested, settings, apiKey, useCache, signal, root })
  return {
    rounds: [{ at: null, ...round }],
    reliable: round.reliable,
    confidence: round.confidence,
    note: round.note,
    image: { kind: normalized.kind || 'image', origin: normalized.origin, sha256: normalized.sha256, size: normalized.size, cropped },
  }
}

/** Map image-search candidates to the plugin's `images[]` shape. */
export function candidatesToImages(rounds) {
  const out = []
  for (const round of rounds) {
    for (const candidate of round.candidates || []) {
      const pageUrl = candidate.source || (candidate.links || [])[0] || ''
      const imageUrl = candidate.thumbnail || pageUrl
      out.push({
        url: imageUrl,
        ...(candidate.thumbnail ? { thumbnail: candidate.thumbnail } : {}),
        ...(candidate.source ? { originUrl: candidate.source } : {}),
        alt: candidate.characters || candidate.work || candidate.title || candidate.evidence || '',
        ...(pageUrl ? { pageUrl } : {}),
        title: [candidate.work, candidate.title].filter(Boolean).join(' · '),
        engine: candidate.engine,
        ...(Number.isFinite(candidate.score) ? { score: candidate.score } : {}),
        ...(candidate.engines?.length > 1 ? { engines: candidate.engines } : {}),
      })
    }
  }
  return out.slice(0, 30)
}
