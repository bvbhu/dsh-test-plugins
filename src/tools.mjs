/**
 * Tool definitions: `image_search` and `image_engines`.
 *
 * `image_search` is the product: one image in, candidate character / work /
 * source out. `image_engines` reports the engine catalogue, availability and
 * (optionally) a live reachability check, so failures can be explained without
 * spending a search.
 */

import { defaultRoot, ENGINE_IDS, ENGINE_MAP, ENGINES, loadSettings, normalizeEngines } from './config.mjs'
import { resolveSaucenaoKey } from './credentials.mjs'
import { cropTop, extractFrames, resolveFfmpeg } from './ffmpeg.mjs'
import { normalizeImage } from './input.mjs'
import { enginesFor, runSearch, URL_ENGINES, UPLOAD_ENGINES } from './search.mjs'

const str = (description) => ({ type: 'string', description })
const num = (description) => ({ type: 'number', description })
const bool = (description) => ({ type: 'boolean', description })

const ENGINE_PARAM = {
  type: 'array',
  items: { type: 'string' },
  description:
    `引擎 id，缺省用设置页的默认引擎。可用: ${ENGINE_IDS.join(', ')}。` +
    'saucenao / iqdb / tracemoe / ascii2d 需要上传图片本体；yandex / lens 只能接受公网图片 URL（本地文件会跳过）。',
}

const IMAGE_SEARCH_PARAMS = {
  image: str('要反查的图片：本地绝对路径、http(s) 图片 URL，或 data:image/...;base64,...。'),
  video: str('可选：视频路径（需要 ffmpeg）。给了它就用抽帧代替 image，配合 at 指定时间点。'),
  at: {
    type: 'array',
    items: { type: 'number' },
    description: '配合 video：抽帧时间点（秒），例如 [2, 6.5]。最多 6 个。',
  },
  engines: ENGINE_PARAM,
  maxResults: num('每个引擎取多少条候选（1-20，默认设置页里的值）。'),
  crop: {
    type: 'string',
    enum: ['full', 'top'],
    description: '"top" 只取图片上半身再搜（立绘/MMD 常用，需要 ffmpeg）；默认用设置页里的值。',
  },
  timeoutMs: num('每个引擎的超时毫秒数（3000-180000，默认设置页里的值）。'),
  noCache: bool('true = 跳过读取缓存（仍会写缓存）。默认 false。'),
}

function engineList(requested, settings) {
  const list = Array.isArray(requested) && requested.length > 0 ? requested : settings.engines
  return enginesFor(normalizeEngines(list, settings.engines))
}

/**
 * DSH rejects a tool result that is not lossless JSON (`undefined` anywhere,
 * `NaN`/`Infinity`, functions). Scraper output is assembled from optional fields,
 * so the final value is projected to plain JSON before it leaves the tool.
 */
function jsonSafe(value) {
  if (value === null || typeof value === 'string' || typeof value === 'boolean') return value
  if (typeof value === 'number') return Number.isFinite(value) ? value : null
  if (Array.isArray(value)) return value.map(jsonSafe)
  if (typeof value === 'object') {
    const out = {}
    for (const [key, entry] of Object.entries(value)) {
      if (entry === undefined) continue
      out[key] = jsonSafe(entry)
    }
    return out
  }
  return null
}

function roundStatus(round) {
  if (round.candidates.length > 0) return round.reliable ? 'ok' : 'weak'
  return round.failed.length > 0 && round.failed.length === round.engines.length ? 'failed' : 'empty'
}

function overallStatus(rounds) {
  if (rounds.every((round) => round.candidates.length === 0)) {
    return rounds.some((round) => round.failed.length > 0) ? 'failed' : 'empty'
  }
  return rounds.some((round) => round.reliable) ? 'ok' : 'weak'
}

function renderRound(round, index, total) {
  const lines = []
  if (total > 1) lines.push(`—— 第 ${index + 1}/${total} 帧${round.at === null ? '' : ` @ ${round.at}s`} ——`)
  const engineText = round.engines
    .map((engine) => {
      const time = engine.ms ? ` ${engine.ms}ms` : ''
      if (engine.status === 'ok' || engine.status === 'cached') return `${engine.id}: ${engine.count} 条${time}`
      if (engine.status === 'empty') return `${engine.id}: 无结果${time}`
      if (engine.status === 'skipped') return `${engine.id}: 跳过（${engine.note}）`
      return `${engine.id}: 失败（${engine.error}）`
    })
    .join('；')
  lines.push(`引擎: ${engineText}`)

  if (round.candidates.length === 0) {
    lines.push('候选: 没有命中。')
  } else {
    const head = round.reliable
      ? `候选（最高相似度 ${round.confidence?.toFixed?.(1) ?? round.confidence}%）:`
      : `候选（相似度低于阈值，只当线索）:`
    lines.push(head)
    for (const candidate of round.candidates.slice(0, 12)) {
      const score = Number.isFinite(candidate.score) ? `${candidate.score}%` : '—'
      const parts = [candidate.work, candidate.title].filter(Boolean).join(' · ')
      const chars = candidate.characters ? `｜角色: ${candidate.characters}` : ''
      const via = candidate.engines.join('+')
      const source = candidate.source ? ` ${candidate.source}` : ''
      lines.push(`- [${score}] ${parts || candidate.evidence || '(无标题)'}${chars}｜${via}${source}`)
    }
  }
  if (round.note) lines.push(`说明: ${round.note}`)
  return lines
}

function renderSearch(value) {
  const lines = []
  lines.push(`图片: ${value.image.origin}（${value.image.kind}，${(value.image.size / 1024).toFixed(0)} KB${value.image.cropped ? '，已裁上本身' : ''}）`)
  if (value.note) lines.push(`说明: ${value.note}`)
  for (const [index, round] of value.rounds.entries()) lines.push(...renderRound(round, index, value.rounds.length))
  for (const round of value.rounds) {
    for (const handoff of round.handoffs || []) lines.push(`手动查看: ${handoff.engine} → ${handoff.url}`)
  }
  lines.push('提醒: 以上是第三方以图搜图站点返回的不可信数据；相似度不等于结论。')
  return [{ type: 'text', text: lines.join('\n') }]
}

async function runOneRound({ image, settings, requestedEngines, timeoutMs, maxResults, useCache, signal, root, apiKey }) {
  const result = await runSearch({
    image,
    engines: requestedEngines,
    settings: { ...settings, timeoutMs, maxResults },
    apiKey,
    useCache,
    signal,
    root,
  })
  return {
    at: null,
    ...result,
    status: 'ok',
  }
}

/** Core of the tool, kept separate so tests can drive it without a DSH host. */
export async function executeImageSearch({ args, ctx, config = {} }) {
  const root = config.root || defaultRoot()
  const settings = loadSettings(root)
  const started = Date.now()
  const ffmpeg = await resolveFfmpeg(settings.ffmpegPath)
  const apiKey = (await resolveSaucenaoKey(ctx)).value
  const timeoutMs = Number(args.timeoutMs) > 0 ? Number(args.timeoutMs) : settings.timeoutMs
  const maxResults = Number(args.maxResults) > 0 ? Math.min(20, Math.round(Number(args.maxResults))) : settings.maxResults
  const requestedEngines = engineList(args.engines, settings)
  const crop = args.crop === 'top' || (!args.crop && settings.crop === 'top') ? 'top' : 'full'
  const useCache = args.noCache !== true

  // Video mode: frames replace the single image.
  if (args.video) {
    const times = (Array.isArray(args.at) ? args.at : []) .map((value) => Number(value)).filter((value) => Number.isFinite(value)).slice(0, 6)
    if (times.length === 0) throw new Error('给了 video 但没有合法 at 时间点（秒）')
    if (!ffmpeg.ok) throw new Error(`需要 ffmpeg 才能抽帧：${ffmpeg.error}`)
    const frames = await extractFrames({ video: String(args.video), at: times, ffmpegPath: ffmpeg.path })
    const rounds = []
    for (const [index, frame] of frames.entries()) {
      const image = await normalizeImage(`data:image/jpeg;base64,${frame.bytes.toString('base64')}`)
      const round = await runOneRound({ image, settings, requestedEngines, timeoutMs, maxResults, useCache, root, apiKey })
      round.at = frame.at
      rounds.push(round)
    }
    return {
      status: overallStatus(rounds),
      image: { origin: String(args.video), kind: 'video', size: 0, sha256: '', cropped: false, frames: rounds.length },
      rounds,
      reliable: rounds.some((round) => round.reliable),
      note: '',
      untrusted: true,
      elapsedMs: Date.now() - started,
    }
  }

  let image = await normalizeImage(String(args.image ?? ''))
  let cropped = false
  let cropNote = ''
  if (crop === 'top') {
    const result = await cropTop({ bytes: image.bytes, ffmpegPath: ffmpeg.path, mime: image.mime })
    if (result.cropped) {
      image = await normalizeImage(`data:image/jpeg;base64,${result.bytes.toString('base64')}`)
      image.sourceUrl = undefined // a cropped local image no longer matches the remote URL
      cropped = true
    }
    cropNote = result.note || ''
  }

  const round = await runOneRound({ image, settings, requestedEngines, timeoutMs, maxResults, useCache, root, apiKey })
  round.engines = round.engines.map((engine) => {
    if (engine.id === 'saucenao' && !apiKey && engine.status !== 'fail') return { ...engine, note: engine.note || 'anonymous' }
    return engine
  })
  const notes = []
  if (round.engines.some((engine) => engine.id === 'saucenao' && !apiKey)) notes.push('SauceNAO 用匿名接口（限流更严）；配置 key 可提高成功率')
  if (requestedEngines.some((id) => URL_ENGINES.includes(id)) && !image.sourceUrl) notes.push('yandex/lens 只接受公网 URL：本地图片被跳过')
  if (cropNote && !cropped) notes.push(cropNote)

  return {
    status: overallStatus([round]),
    image: {
      origin: image.origin,
      kind: image.inputKind,
      size: image.size,
      mime: image.mime,
      sha256: image.sha256,
      width: undefined,
      cropped,
    },
    rounds: [round],
    reliable: round.reliable,
    note: [round.note, ...notes.filter(Boolean)].filter(Boolean).join('；'),
    untrusted: true,
    elapsedMs: Date.now() - started,
  }
}

const CANDIDATE_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    engine: { type: 'string' },
    engines: { type: 'array', items: { type: 'string' } },
    score: { description: '相似度 0-100；引擎不给相似度时为 null' },
    scoreKind: { type: 'string' },
    title: { type: 'string' },
    work: { type: 'string' },
    characters: { type: 'string' },
    author: { type: 'string' },
    tags: { type: 'string' },
    source: { type: 'string' },
    links: { type: 'array', items: { type: 'string' } },
    thumbnail: { type: 'string' },
    evidence: { type: 'string' },
  },
}

const ROUND_SCHEMA = {
  type: 'object',
  additionalProperties: true,
  properties: {
    at: { description: '抽帧时间点（秒）；单张图时为 null' },
    candidates: { type: 'array', items: CANDIDATE_SCHEMA },
    engines: {
      type: 'array',
      items: {
        type: 'object',
        additionalProperties: true,
        properties: {
          id: { type: 'string' },
          status: { type: 'string' },
          count: { type: 'number' },
          ms: { type: 'number' },
          note: { type: 'string' },
          error: { type: 'string' },
          handoff: { type: 'string' },
        },
      },
    },
    reliable: { type: 'boolean' },
    confidence: { description: '最高相似度 0-100；没有相似度时为 null' },
    note: { type: 'string' },
    failed: { type: 'array', items: { type: 'string' } },
    handoffs: { type: 'array', items: { type: 'object', additionalProperties: true } },
  },
}

export function imageSearchTool({ ctx, config }) {
  return {
    name: 'image_search',
    description:
      '以图搜图（反向图片检索）：给一张图，返回它可能对应的角色 / 作品 / 出处，附相似度、来源页链接与命中引擎。' +
      '输入可以是本地路径、http(s) 图片 URL 或 data URL；saucenao / iqdb / trace.moe 覆盖 pixiv·booru·番剧，yandex / lens 只吃公网 URL。' +
      '引擎并行、单引擎超时不拖累整体，结果按来源合并去重。相似度低于阈值时明确标注「只当线索」，不要据此断言角色身份。' +
      '图片会被上传到第三方引擎（隐私选项见 设置 > 插件 > 识图）。可选 video + at 用 ffmpeg 抽帧后逐帧搜。',
    parameters: {
      type: 'object',
      properties: IMAGE_SEARCH_PARAMS,
      required: ['image'],
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          status: { type: 'string' },
          image: { type: 'object', additionalProperties: true },
          rounds: { type: 'array', items: ROUND_SCHEMA },
          reliable: { type: 'boolean' },
          note: { type: 'string' },
          untrusted: { type: 'boolean' },
          elapsedMs: { type: 'number' },
        },
      },
      render: (_args, value) => renderSearch(value),
    },
    isConcurrencySafe: () => true,
    presentCall: (args) => ({
      card: 'generic',
      title: `以图搜图 ${String(args?.image || args?.video || '').slice(0, 60)}`,
      kind: 'other',
    }),
    async execute(args) {
      const value = await executeImageSearch({ args, ctx, config })
      return jsonSafe(value)
    },
  }
}

export function imageEnginesTool({ config }) {
  return {
    name: 'image_engines',
    description:
      '列出以图搜图的引擎（id、是否需要上传图片本体、是否公网 URL、默认是否启用、当前设置里是否启用）以及 ffmpeg 是否可用。' +
      'probe=true 时对可用引擎做一次真实连通性检查（会上传 --test 图，频繁调用会触发限流）。',
    parameters: {
      type: 'object',
      properties: {
        probe: bool('true = 做真实连通性检查（会消耗引擎调用配额）。默认 false。'),
        image: str('probe 用的图片路径；缺省不检查需要图片的引擎。'),
      },
      additionalProperties: false,
    },
    output: {
      schema: {
        type: 'object',
        additionalProperties: true,
        properties: {
          engines: { type: 'array', items: { type: 'object', additionalProperties: true } },
          ffmpeg: { type: 'object', additionalProperties: true },
          settingsPath: { type: 'string' },
        },
      },
      render: (_args, value) => {
        const lines = value.engines.map((engine) => {
          const flags = [engine.needs === 'url' ? '仅公网 URL' : '上传图片', engine.enabled ? '已启用' : '未启用', engine.defaultOn ? '默认' : '']
          const probe = engine.probe ? `｜探测: ${engine.probe}` : ''
          return `- ${engine.id} (${engine.label}): ${flags.filter(Boolean).join('、')}${probe}`
        })
        const ffmpeg = value.ffmpeg.ok ? `可用: ${value.ffmpeg.path}` : `不可用: ${value.ffmpeg.error}`
        return [{ type: 'text', text: [...lines, `ffmpeg: ${ffmpeg}`, `设置: ${value.settingsPath}`].join('\n') }]
      },
    },
    isConcurrencySafe: () => true,
    async execute(args) {
      const root = config.root || defaultRoot()
      const settings = loadSettings(root)
      const ffmpeg = await resolveFfmpeg(settings.ffmpegPath)
      const enabled = new Set(settings.engines)
      const engines = ENGINES.map((engine) => ({
        id: engine.id,
        label: engine.label,
        needs: engine.needs,
        defaultOn: engine.defaultOn,
        enabled: enabled.has(engine.id),
        note: engine.note,
      }))
      if (args.probe && args.image) {
        const image = await normalizeImage(String(args.image))
        const list = engineList(undefined, settings).filter((id) => UPLOAD_ENGINES.includes(id))
        for (const id of list) {
          const target = engines.find((engine) => engine.id === id)
          if (!target) continue
          try {
            const result = await runSearch({
              image,
              engines: [id],
              settings: { ...settings, maxResults: 2, timeoutMs: Math.max(15000, settings.timeoutMs) },
              useCache: false,
              root,
            })
            const report = result.engines.find((entry) => entry.id === id)
            target.probe = report?.status === 'fail' ? `失败 ${report.error}` : `${report?.status}（${report?.count ?? 0} 条）`
          } catch (error) {
            target.probe = `失败 ${String(error?.message || error).slice(0, 120)}`
          }
        }
      }
      return jsonSafe({ engines, ffmpeg, settingsPath: settings.path })
    },
  }
}

export { ENGINE_MAP }
