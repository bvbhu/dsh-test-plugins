/**
 * TypeSafe System One (JEV) decision-model client.
 *
 *   POST {endpoint}  { model, state, questions, image? }
 *   -> { answers: { id: { type, choice?, noul?, score?, confidence?, probabilities?, legend? } }, usage, latency_ms }
 *
 * One protocol family, three presets (sensenova / aliyun / custom) that only
 * differ by endpoint, model and key reference. No text is generated.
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
    if (Array.isArray(images) && images.length > 0) {
      const media = images.map((item) => {
        if (typeof item === 'string') return { url: item }
        if (item?.dataBase64) return { data_base64: item.dataBase64 }
        if (item?.url) return { url: item.url }
        return null
      }).filter(Boolean)
      if (media.length === 1) body.image = media[0]
      else if (media.length > 1) body.images = media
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
          headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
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
        usage: { input_tokens: Number(json.usage?.input_tokens) || 0, output_tokens: 0 },
        model: json.model,
      }
    }
    throw lastError ?? new DecisionError('FAILED', '决策请求失败')
  }

  return { ask }
}
