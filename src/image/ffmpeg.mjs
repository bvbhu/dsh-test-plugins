/**
 * ffmpeg support: detect the binary, pull frames out of a video, and crop an
 * image to its top half (a common framing for character art and MMD renders
 * where the character sits in the upper part of the frame).
 *
 * ffmpeg is optional: without it `video` input and `crop: "top"` report a
 * readable reason instead of failing the whole search.
 */

import { execFile } from 'node:child_process'
import { existsSync } from 'node:fs'
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

function candidates() {
  const list = ['ffmpeg']
  const local = process.env.LOCALAPPDATA
  const profile = process.env.USERPROFILE
  if (local) {
    list.push(join(local, 'Microsoft', 'WinGet', 'Links', 'ffmpeg.exe'))
    list.push(join(local, 'Programs', 'ffmpeg', 'bin', 'ffmpeg.exe'))
  }
  if (profile) {
    list.push(join(profile, 'scoop', 'shims', 'ffmpeg.exe'))
    list.push(join(profile, 'ffmpeg', 'bin', 'ffmpeg.exe'))
  }
  list.push(
    'C:\\ProgramData\\chocolatey\\bin\\ffmpeg.exe',
    'C:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    'C:\\ffmpeg\\bin\\ffmpeg.exe',
    'D:\\Program Files\\ffmpeg\\bin\\ffmpeg.exe',
    '/usr/bin/ffmpeg',
    '/usr/local/bin/ffmpeg',
    '/opt/homebrew/bin/ffmpeg',
  )
  return list
}

function run(file, args, timeoutMs = 30000) {
  return new Promise((resolve, reject) => {
    execFile(file, args, { timeout: timeoutMs, windowsHide: true, maxBuffer: 4 * 1024 * 1024 }, (error, stdout, stderr) => {
      if (error) reject(Object.assign(error, { stderr: String(stderr || '') }))
      else resolve({ stdout: String(stdout || ''), stderr: String(stderr || '') })
    })
  })
}

let cached

/** Probe candidates once per process; returns { path, ok, error }. */
export async function resolveFfmpeg(preferred) {
  const wanted = String(preferred || '').trim() || String(process.env.FFMPEG_PATH || '').trim()
  const key = wanted || '(auto)'
  if (cached && cached.key === key) return cached.value
  const list = wanted ? [wanted, ...candidates()] : candidates()
  let reason = ''
  for (const candidate of [...new Set(list)]) {
    if (candidate !== 'ffmpeg' && !existsSync(candidate)) continue
    try {
      await run(candidate, ['-version'], 8000)
      cached = { key, value: { path: candidate, ok: true, detected: candidate !== wanted } }
      return cached.value
    } catch (error) {
      const code = error?.code || ''
      if (code === 'EPERM' || code === 'EACCES') {
        reason = `无法启动 ffmpeg（${code}）：进程禁止 spawn，请在宿主里运行或手动指定可用路径`
        break
      }
      if (code === 'ENOENT') continue
      if (!reason) reason = `${candidate}: ${String(error?.message || error).slice(0, 120)}`
    }
  }
  cached = {
    key,
    value: {
      path: '',
      ok: false,
      error: reason || '没有找到 ffmpeg（可在设置页填写路径，或设置 FFMPEG_PATH）',
    },
  }
  return cached.value
}

async function withTempDir(task) {
  const dir = await mkdtemp(join(tmpdir(), 'dsh-image-search-'))
  try {
    return await task(dir)
  } finally {
    await rm(dir, { recursive: true, force: true }).catch(() => {})
  }
}

/** Extract one frame per timestamp (seconds) as JPEG; returns [{ at, path, bytes }]. */
export async function extractFrames({ video, at = [], ffmpegPath, signal }) {
  const ffmpeg = await resolveFfmpeg(ffmpegPath)
  if (!ffmpeg.ok) throw new Error(ffmpeg.error)
  const source = String(video || '').trim()
  if (!source || !existsSync(source)) throw new Error(`视频不存在: ${source}`)
  const times = (Array.isArray(at) ? at : [at])
    .map((value) => Number(value))
    .filter((value) => Number.isFinite(value) && value >= 0)
  if (times.length === 0) throw new Error('at 里没有合法时间点（秒）')
  return withTempDir(async (dir) => {
    const frames = []
    for (const [index, seconds] of times.entries()) {
      if (signal?.aborted) break
      const out = join(dir, `frame-${index}.jpg`)
      await run(ffmpeg.path, [
        '-v',
        'error',
        '-ss',
        String(seconds),
        '-i',
        source,
        '-frames:v',
        '1',
        '-vf',
        'scale=720:-1',
        '-q:v',
        '3',
        '-y',
        out,
      ]).catch(() => {})
      if (!existsSync(out)) continue
      frames.push({ at: seconds, path: out, bytes: await readFile(out) })
    }
    if (frames.length === 0) throw new Error('抽帧失败（时间点超出视频长度？）')
    return frames
  })
}

/** Crop to the top half via ffmpeg; returns { bytes, width, height } or null. */
export async function cropTop({ bytes, ffmpegPath, mime }) {
  const ffmpeg = await resolveFfmpeg(ffmpegPath)
  if (!ffmpeg.ok) return { bytes, note: ffmpeg.error, cropped: false }
  return withTempDir(async (dir) => {
    const ext = mime === 'image/png' ? '.png' : '.jpg'
    const input = join(dir, `in${ext}`)
    const output = join(dir, 'out.jpg')
    await writeFile(input, bytes)
    await run(ffmpeg.path, ['-v', 'error', '-i', input, '-vf', 'crop=iw:ih/2:0:0', '-q:v', '3', '-y', output]).catch(() => {})
    if (!existsSync(output)) return { bytes, note: '裁剪失败，改用整张图', cropped: false }
    return { bytes: await readFile(output), mime: 'image/jpeg', note: '已裁剪为上半身', cropped: true }
  })
}
