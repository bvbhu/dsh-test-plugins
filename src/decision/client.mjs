/**
 * TypeSafe System One (JEV) decision-model client.
 *
 *   POST {endpoint}  { model, state, questions, assets? }
 *   -> { model, answers: { id: { type, choice?, noul?, score?, confidence?, probabilities?, legend?, box? } }, usage, latency_ms }
 *
 * One protocol family, three presets (sensenova / aliyun / custom) that only
 * differ by endpoint, model and key reference. No text is generated.
 *
 * SenseNova Decision (https://platform.sensenova.cn/docs):
 *   POST https://token.sensenova.cn/sensenova-decision/v1/systemone
 *   Authorization: Bearer <key>, model: sensenova-decision
 *   Images go in `assets` (1-4 PNG/JPEG, data_base64 without the data-URL
 *   prefix) and are referenced from `state` as `<asset:id>`; image requests
 *   carry the `SenseNova-Danger-Zone-Images: true` header.
 */

import { resolveKeys } from '../credentials.mjs'

export class DecisionError extends Error {
  constructor(code, message, details = {}) {
    super(message)
    this.name = 'DecisionError'
    this.code = code
    Object.assign(this, details)
  }
}

const IMAGE_FORMATS = new Set(['png', 'jpg', 'jpeg'])
const MAX_IMAGE_BYTES = 16 * 1024 * 1024
const MAX_REQUEST_BYTES = 32 * 1024 * 1024
const MAX_IMAGES = 4

function formatFromMime(mime) {
  const m = String(mime || '').toLowerCase()
  if (m.includes('png')) return 'png'
  if (m.includes('jpeg') || m.includes('jpg')) return 'jpeg'
  if (m.includes('webp')) return 'webp'
  return ''
}

function normalizeFormat(value) {
  const f = String(value || '').toLowerCase().replace(/^image\//, '')
  if (f === 'jpeg') return 'jpeg'
  if (f === 'jpg') return 'jpg'
  return f || 'png'
}

function splitDataUrl(value) {
  const match = /^data:([^;,]+)?(?:;[^,]*)?;base64,(.*)$/is.exec(String(value))
  if (!match) return null
  return { mime: match[1] || '', data: match[2].replace(/\s+/g, '') }
}

async function fetchImage(url, signal) {
  let response
  try {
    response = await fetch(url, { signal })
  } catch (error) {
    throw new DecisionError('BAD_IMAGE', `下载图片失败：${error?.name === 'TimeoutError' ? '超时' : error?.message || error}`)
  }
  if (!response.ok) throw new DecisionError('BAD_IMAGE', `下载图片失败：HTTP ${response.status}`)
  const format = formatFromMime(response.headers.get('content-type') || '') || 'png'
  const bytes = Buffer.from(await response.arrayBuffer())
  return { format, data: bytes.toString('base64') }
}

/** Convert one caller image ({dataBase64}|{url}|data-URL|http URL|base64) into a Decision asset. */
async function imageToAsset(item, index, signal) {
  const id = String((item && typeof item === 'object' && item.id) || `img_${index}`)
  if (typeof item === 'string') {
    const dataUrl = splitDataUrl(item)
    if (dataUrl) return { id, format: normalizeFormat(formatFromMime(dataUrl.mime)), data: dataUrl.data }
    if (/^https?:\/\//i.test(item)) return { id, ...(await fetchImage(item, signal)) }
    return { id, format: 'png', data: item.replace(/\s+/g, '') }
  }
  if (item && typeof item === 'object') {
    const raw = item.dataBase64 ?? item.data
    const dataUrl = splitDataUrl(raw || '')
    if (dataUrl) return { id, format: normalizeFormat(item.format || formatFromMime(dataUrl.mime)), data: dataUrl.data }
    if (raw) return { id, format: normalizeFormat(item.format), data: String(raw).replace(/\s+/g, '') }
    if (item.url) return { id, format: normalizeFormat(item.format || 'png'), ...(await fetchImage(item.url, signal)) }
  }
  throw new DecisionError('BAD_IMAGE', `无法识别的图片输入 #${index}`)
}

export function createDecisionClient({ getConfig, ctx, logger } = {}) {
  const config = () => getConfig?.()?.decision || {}

  async function ask({ state, questions, images, signal } = {}) {
    if (!state || !questions || typeof questions !== 'object' || Array.isArray(questions) || Object.keys(questions).length === 0) {
      throw new DecisionError('INVALID_REQUEST', 'state and a non-empty questions object are required')
    }
    const d = config()
    if (!d.endpoint) throw new DecisionError('NO_ENDPOINT', '决策模型 endpoint 未配置（decision.preset / decision.endpoint）')
    if (!d.model) throw new DecisionError('NO_MODEL', '决策模型 model 未配置')
    const keys = await resolveKeys(ctx, d.keyRef)
    if (keys.length === 0) throw new DecisionError('NO_API_KEY', `没有可用的决策模型 API Key（凭据引用 ${d.keyRef}）`)

    const body = { model: d.model, state, questions }
    const headers = { authorization: '', 'content-type': 'application/json' }
    if (Array.isArray(images) && images.length > 0) {
      if (images.length > MAX_IMAGES) {
        throw new DecisionError('BAD_IMAGE', `SenseNova Decision 最多接受 ${MAX_IMAGES} 张图片`)
      }
      const assets = {}
      let totalBytes = 0
      for (let index = 0; index < images.length; index += 1) {
        const asset = await imageToAsset(images[index], index, signal)
        if (!IMAGE_FORMATS.has(asset.format)) {
          throw new DecisionError('BAD_IMAGE', `不支持的图片格式 ${asset.format || '(空)'}，仅支持 png/jpg/jpeg`)
        }
        if (!asset.data) throw new DecisionError('BAD_IMAGE', `图片 #${index} 内容为空`)
        if (assets[asset.id]) throw new DecisionError('BAD_IMAGE', `图片标识重复：${asset.id}`)
        const bytes = Math.floor((asset.data.length * 3) / 4)
        if (bytes > MAX_IMAGE_BYTES) throw new DecisionError('BAD_IMAGE', `图片 #${index} 超过 16 MiB`)
        totalBytes += bytes
        assets[asset.id] = { type: 'image', format: asset.format, data_base64: asset.data }
      }
      if (totalBytes > MAX_REQUEST_BYTES) throw new DecisionError('BAD_IMAGE', '图片总大小超过 32 MiB')
      body.assets = assets
      // Image requests opt in with this header per the SenseNova Decision docs.
      headers['SenseNova-Danger-Zone-Images'] = 'true'
      // A string state must reference every asset with `<asset:id>` so the
      // model knows what each image is. Callers may already reference them.
      if (typeof body.state === 'string') {
        const missing = Object.keys(assets).filter((id) => !body.state.includes(`<asset:${id}>`))
        if (missing.length) body.state += `\n图片引用：${missing.map((id) => `<asset:${id}>`).join('、')}`
      }
    }

    const timeoutMs = d.timeoutMs || 20000
    let lastError = null
    for (const key of keys) {
      const timeout = AbortSignal.timeout(timeoutMs)
      const combined = signal && typeof AbortSignal.any === 'function' ? AbortSignal.any([signal, timeout]) : timeout
      let response
      try {
        response = await fetch(d.endpoint, {
          method: 'POST',
          headers: { ...headers, authorization: `Bearer ${key}` },
          body: JSON.stringify(body),
          signal: combined,
        })
      } catch (error) {
        lastError = new DecisionError('NETWORK', `决策请求失败：${error?.name === 'TimeoutError' ? '超时' : error?.message || error}`)
        continue
      }
      if (!response.ok) {
        const text = await response.text().catch(() => '')
        lastError = new DecisionError('HTTP', `决策接口返回 HTTP ${response.status}`, { status: response.status, body: text.slice(0, 300) })
        if (response.status === 401 || response.status === 403 || response.status === 429 || response.status >= 500) continue
        throw lastError
      }
      let json
      try {
        json = await response.json()
      } catch {
        throw new DecisionError('BAD_RESPONSE', '决策接口返回的不是有效 JSON')
      }
      if (!json || typeof json.answers !== 'object' || json.answers === null || Array.isArray(json.answers)) {
        throw new DecisionError('BAD_RESPONSE', '决策接口响应缺少 answers')
      }
      logger?.debug?.(`[browser-task] decision ok, input_tokens=${json.usage?.input_tokens ?? '?'}, latency=${json.latency_ms ?? '?'}`)
      return {
        answers: json.answers,
        usage: { input_tokens: Number(json.usage?.input_tokens) || 0, output_tokens: Number(json.usage?.output_tokens) || 0 },
        model: json.model,
      }
    }
    throw lastError ?? new DecisionError('FAILED', '决策请求失败')
  }

  return { ask }
}
