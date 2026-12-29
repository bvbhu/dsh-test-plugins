/**
 * HTTP helpers shared by the engines and the input loader.
 *
 * `assertPublicUrl` refuses non-http(s) URLs, embedded credentials and hosts
 * that resolve to private ranges, so a URL argument cannot be used to read the
 * local network. `fetchWithProxy` is a thin wrapper over the global fetch that
 * adds a proxy dispatcher when `undici` happens to be resolvable (optional).
 */

import dns from 'node:dns'
import net from 'node:net'

export const USER_AGENT =
  'Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/126.0.0.0 Safari/537.36'

function ipv4Parts(address) {
  const parts = String(address).split('.').map((part) => Number(part))
  return parts.length === 4 && parts.every((part) => Number.isInteger(part) && part >= 0 && part <= 255) ? parts : null
}

function isPublicIPv4(address) {
  const parts = ipv4Parts(address)
  if (!parts) return false
  const [a, b, c] = parts
  if (a === 0 || a === 10 || a === 127) return false
  if (a === 169 && b === 254) return false
  if (a === 172 && b >= 16 && b <= 31) return false
  if (a === 192 && b === 168) return false
  if (a === 100 && b >= 64 && b <= 127) return false
  if (a === 192 && b === 0 && (c === 0 || c === 2)) return false
  if (a === 198 && (b === 18 || b === 19)) return false
  if (a === 198 && b === 51 && c === 100) return false
  if (a === 203 && b === 0 && c === 113) return false
  if (a >= 224) return false
  return true
}

function isPublicIPv6(address) {
  const value = String(address).toLowerCase()
  if (value === '::' || value === '::1') return false
  if (value.startsWith('::ffff:')) return isPublicIPv4(value.slice(7))
  if (value.startsWith('fc') || value.startsWith('fd')) return false
  if (/^fe[89ab]/.test(value)) return false
  if (value.startsWith('ff')) return false
  return !value.startsWith('2001:db8')
}

export function isPublicAddress(address) {
  const family = net.isIP(String(address))
  if (family === 4) return isPublicIPv4(address)
  if (family === 6) return isPublicIPv6(address)
  return false
}

/** Validate a URL argument; returns the parsed URL or throws a readable error. */
export async function assertPublicUrl(rawUrl, { lookup = dns.promises.lookup } = {}) {
  let target
  try {
    target = new URL(String(rawUrl ?? ''))
  } catch {
    throw new Error(`不是合法的 URL: ${rawUrl}`)
  }
  if (target.protocol !== 'http:' && target.protocol !== 'https:') {
    throw new Error(`只支持 http(s) URL（收到 ${target.protocol}）`)
  }
  if (target.username || target.password) throw new Error('URL 里不允许带账号密码')
  const host = target.hostname.replace(/^\[/, '').replace(/\]$/, '')
  if (!host) throw new Error('URL 没有主机名')
  if (net.isIP(host)) {
    if (!isPublicAddress(host)) throw new Error(`SSRF 拦截：${host} 是内网地址`)
    return target
  }
  let addresses
  try {
    addresses = await lookup(host, { all: true })
  } catch {
    throw new Error(`域名解析失败: ${host}`)
  }
  const list = Array.isArray(addresses) ? addresses : [addresses]
  const blocked = list.find((entry) => !isPublicAddress(entry?.address ?? entry))
  if (blocked) throw new Error(`SSRF 拦截：${host} 解析到内网地址 ${blocked.address ?? blocked}`)
  if (list.length === 0) throw new Error(`域名解析失败: ${host}`)
  return target
}

let proxyDispatcherCache
async function proxyDispatcher(proxyUrl) {
  if (!proxyUrl) return undefined
  if (proxyDispatcherCache && proxyDispatcherCache.url === proxyUrl) return proxyDispatcherCache.dispatcher
  const { ProxyAgent } = await import('undici')
  const dispatcher = new ProxyAgent(proxyUrl)
  proxyDispatcherCache = { url: proxyUrl, dispatcher }
  return dispatcher
}

function timeoutSignal(ms, outerSignal) {
  const signal = AbortSignal.timeout(Math.max(1000, Number(ms) || 45000))
  if (!outerSignal) return signal
  if (typeof AbortSignal.any === 'function') return AbortSignal.any([signal, outerSignal])
  return signal
}

/**
 * One fetch with UA, proxy and timeout. Never throws on HTTP status: callers
 * decide what a non-2xx means.
 */
export async function fetchWithProxy(url, init = {}, { proxyUrl = '', timeoutMs = 45000, signal } = {}) {
  let dispatcher
  if (proxyUrl) {
    try {
      dispatcher = await proxyDispatcher(proxyUrl)
    } catch {
      dispatcher = undefined // undici (optional) is absent; fall back to a direct request
    }
  }
  const headers = { 'user-agent': USER_AGENT, ...(init.headers || {}) }
  return fetch(url, {
    ...init,
    headers,
    redirect: init.redirect ?? 'follow',
    signal: init.signal ?? timeoutSignal(timeoutMs, signal),
    ...(dispatcher ? { dispatcher } : {}),
  })
}

/** Read a response body with a hard byte cap; returns { bytes, truncated }. */export async function readBytesCapped(response, maxBytes) {
  const chunks = []
  let size = 0
  let truncated = false
  if (!response.body) return { bytes: Buffer.alloc(0), truncated: false }
  for await (const chunk of response.body) {
    const buffer = Buffer.from(chunk)
    if (size + buffer.length > maxBytes) {
      chunks.push(buffer.subarray(0, maxBytes - size))
      truncated = true
      break
    }
    chunks.push(buffer)
    size += buffer.length
  }
  return { bytes: Buffer.concat(chunks), truncated }
}

/** Download a public http(s) URL into a Buffer. */
export async function downloadImage(url, { maxBytes = 10 * 1024 * 1024, timeoutMs = 45000, proxyUrl = '', signal, lookup } = {}) {
  const target = await assertPublicUrl(url, lookup ? { lookup } : undefined)
  const response = await fetchWithProxy(target, { method: 'GET', headers: { accept: 'image/*,*/*;q=0.8' } }, { proxyUrl, timeoutMs, signal })
  if (!response.ok) throw new Error(`下载图片失败: HTTP ${response.status}`)
  const { bytes, truncated } = await readBytesCapped(response, maxBytes)
  if (truncated) throw new Error(`图片超过上限 ${Math.round(maxBytes / 1024)} KB`)
  if (bytes.length === 0) throw new Error('下载到的图片是空的')
  return {
    bytes,
    mime: String(response.headers.get('content-type') || '').split(';')[0].trim(),
    finalUrl: response.url || String(target),
  }
}

const TRANSIENT = new Set(['ECONNRESET', 'ECONNREFUSED', 'ETIMEDOUT', 'EAI_AGAIN', 'EPIPE', 'UND_ERR_SOCKET', 'UND_ERR_CONNECT_TIMEOUT'])

/** True for network hiccups worth one more attempt (a CAPTCHA or 403 is not). */
export function isTransient(error) {
  const codes = [error?.code, error?.cause?.code, error?.errno]
  if (codes.some((code) => TRANSIENT.has(String(code)))) return true
  return /fetch failed|socket hang up|other side closed/i.test(String(error?.message || ''))
}

/** Human-readable reason including the underlying network code. */
export function describeError(error) {
  const message = String(error?.message || error)
  const code = error?.cause?.code || error?.code
  return code && !message.includes(code) ? `${message} (${code})` : message
}

/** Run `task` once more after a short delay when the failure looks transient. */
export async function withRetry(task, { retries = 1, delayMs = 1200, signal } = {}) {
  let attempt = 0
  for (;;) {
    try {
      return await task()
    } catch (error) {
      if (attempt >= retries || signal?.aborted || !isTransient(error)) throw error
      attempt += 1
      await new Promise((resolve) => setTimeout(resolve, delayMs * attempt))
    }
  }
}
