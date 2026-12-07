/**
 * Live end-to-end smoke: drives `executeImageSearch` the way the tool does,
 * against the real engines.
 *
 *   node test/smoke.mjs                     # tiny generated PNG (pipeline only)
 *   node test/smoke.mjs --image <path>      # your own image — real hits
 *   node test/smoke.mjs --image <path> --probe
 *   node test/smoke.mjs --video <path> --at 2,6
 *
 * Network failures are reported, not hidden: an engine that is blocked from
 * this machine is a known limitation of the engine, not a code defect.
 */

import { mkdirSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'

import { executeImageSearch, imageEnginesTool } from '../src/tools.mjs'

const TINY_PNG = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg==',
  'base64',
)

function argValue(name) {
  const index = process.argv.indexOf(`--${name}`)
  return index >= 0 ? process.argv[index + 1] : undefined
}

const root = join(tmpdir(), 'dsh-image-search-smoke')
mkdirSync(root, { recursive: true })
const samplePath = join(root, 'sample.png')
writeFileSync(samplePath, TINY_PNG)

const image = argValue('image')
const video = argValue('video')
const at = (argValue('at') || '2,6')
  .split(',')
  .map((value) => Number(value))
  .filter((value) => Number.isFinite(value))

// Minimal ctx: no credential service, no tools service — exactly what the tool
// needs from the host.
const ctx = {
  logger: { info() {}, warn() {}, error() {} },
  get() {
    return undefined
  },
  inject() {},
}

const args = video ? { video, at } : { image: image || samplePath }
const engines = (argValue('engines') || 'saucenao,iqdb,tracemoe').split(',').filter(Boolean)
args.engines = engines

const started = Date.now()
const value = await executeImageSearch({ args, ctx, config: { root } })

console.log(`status: ${value.status}  reliable: ${value.reliable}  ${Date.now() - started}ms`)
if (value.note) console.log(`note: ${value.note}`)
for (const round of value.rounds) {
  console.log(`round${round.at === null ? '' : ` @${round.at}s`} — engines:`)
  for (const engine of round.engines) {
    const stats = [
      engine.count != null ? `${engine.count} 条` : '',
      engine.ms ? `${engine.ms}ms` : '',
      engine.note ? `note: ${engine.note}` : '',
      engine.error ? `error: ${engine.error}` : '',
    ]
      .filter(Boolean)
      .join(' · ')
    console.log(`  ${engine.status.padEnd(8)} ${engine.id.padEnd(10)} ${stats}`)
  }
  for (const candidate of round.candidates.slice(0, 5)) {
    const score = Number.isFinite(candidate.score) ? `${candidate.score}%` : '—'
    console.log(`  · [${score}] ${[candidate.work, candidate.title].filter(Boolean).join(' · ') || candidate.evidence || '(无标题)'}  ${candidate.source}`)
  }
}

if (argValue('probe')) {
  const tool = imageEnginesTool({ config: { root } })
  const report = await tool.execute({ probe: true, image: image || samplePath })
  for (const engine of report.engines) console.log(`  probe ${engine.id.padEnd(10)} ${engine.probe || (engine.enabled ? '未探测' : '未启用')}`)
  console.log(`  ffmpeg: ${report.ffmpeg.ok ? report.ffmpeg.path : report.ffmpeg.error}`)
}

const failed = value.rounds.flatMap((round) => round.engines.filter((engine) => engine.status === 'fail'))
const allFailed = failed.length === value.rounds.reduce((total, round) => total + round.engines.length, 0)
if (allFailed) {
  console.error('\n所有引擎都失败了：检查网络/代理/引擎是否被墙')
  process.exitCode = 1
} else if (value.rounds.length > 0) {
  console.log(`\nok — ${value.rounds[0].candidates.length} 条候选（合并后）`)
}
