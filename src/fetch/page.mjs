/**
 * Page fetcher with browser routing.
 *
 * Order for one URL:
 *   1. bsk: is this page already open in a browser tab? (reuse via tab borrow)
 *   2. HTTP: ctx.web.fetch() when available, else built-in HTTP (SSRF guarded)
 *   3. HTTP failed / too short / JS shell / login wall -> bsk open + observe
 *   4. bsk unavailable -> return the HTTP result with a warning
 */

import { fetchWithProxy, assertPublicUrl, readBytesCapped } from '../image/http.mjs'
import { extractPage, textPage, looksLikeWall } from './extract.mjs'

const sleep = (ms) => new Promise((resolve) => setTimeout(resolve, ms))

export function createPageFetcher({ ctx, getConfig, logger, bskCli, httpClient } = {}) {
  const config = () => getConfig?.() || {}
  const httpGet = httpClient || builtinHttp

  async function builtinHttp(url, { signal } = {}) {
    const cfg = config()
    const target = await assertPublicUrl(url)
    const response = await fetchWithProxy(target, {
      method: 'GET',
      headers: { accept: 'text/html,application/xhtml+xml,text/plain;q=0.9,*/*;q=0.5', 'accept-language': 'zh-CN,zh;q=0.9,en;q=0.8' },
    }, { timeoutMs: 20000, signal, proxyUrl: cfg.proxyUrl || '' })
    const contentType = String(response.headers.get('content-type') || '').toLowerCase()
    const { bytes, truncated: rawTruncated } = await readBytesCapped(response, 4 * 1024 * 1024)
    const html = bytes.toString('utf8')
    return { url: response.url || target, statusCode: response.status, contentType, html, rawTruncated }
  }

  function toExtracted(url, statusCode, contentType, body, { truncated = false } = {}) {
    const cfg = config()
    const maxChars = cfg.maxCharsPerPage || 200000
    if (/pdf/.test(contentType)) {
      return { url, statusCode, kind: 'text', title: '', text: `[PDF 链接] ${url}`, chars: 0, truncated: false, pdf: true }
    }
    const isHtml = /html|xml/.test(contentType) || /^\s*</.test(String(body).slice(0, 50))
    if (isHtml) {
      const page = extractPage(body, maxChars)
      const wall = looksLikeWall(page.text, body)
      return { url, statusCode, kind: 'text', title: page.title, text: page.text, chars: page.chars, truncated: Boolean(truncated || page.truncated), wall }
    }
    const page = textPage(body, maxChars)
    return { url, statusCode, kind: 'text', title: '', text: page.text, chars: page.chars, truncated: Boolean(truncated || page.truncated), wall: '' }
  }

  async function httpFetch(url, { signal } = {}) {
    // Always use the built-in HTTP client here: when this plugin owns the
    // `web.fetchProvider` selection, calling ctx.web.fetch() would resolve back
    // to our own fetch provider and recurse forever.
    const res = await httpGet(url, { signal })
    return toExtracted(res.url || url, res.statusCode, res.contentType, res.html, { truncated: res.rawTruncated })
  }

  function fromBrowser(observed, url, tier) {
    const page = textPage(observed.text, config().maxCharsPerPage || 200000)
    return {
      url: observed.url || url,
      statusCode: 200,
      kind: 'text',
      title: observed.title || '',
      text: page.text,
      chars: page.chars,
      truncated: page.truncated,
      tier,
      wall: '',
    }
  }

  /**
   * Fetch one page using the routing rules above.
   * @returns {Promise<{url:string,statusCode:number,kind:'text',title:string,text:string,chars:number,truncated:boolean,tier:'http'|'browser'|'browser-reused',wall?:string,warnings:string[]}>}
   */
  async function fetchPage(url, { signal, browser = 'auto' } = {}) {
    const cfg = config()
    const br = cfg.browserRouting || {}
    const warnings = []
    const allowBrowser = br.enabled !== false && browser !== 'never' && Boolean(bskCli)
    let reusedNote = ''

    // 1. Reuse an already-open tab.
    if (allowBrowser && br.reuseOpenTab !== false) {
      try {
        const found = await bskCli.findOpenTab(url, { reuse: true })
        if (found) {
          const observed = await bskCli.observeSession(found.sessionId, found.tabId)
          await bskCli.stopSession(found.sessionId)
          if (observed && observed.text) {
            const page = fromBrowser({ ...observed, url: observed.url || found.url, title: observed.title || found.title }, url, 'browser-reused')
            page.warnings = warnings
            return page
          }
        }
      } catch (error) {
        logger?.debug?.(`[browser-task] tab reuse failed: ${error?.message || error}`)
      }
    }

    // 2. HTTP.
    let httpResult = null
    let httpError = null
    try {
      httpResult = await httpFetch(url, { signal })
    } catch (error) {
      httpError = error
      logger?.debug?.(`[browser-task] HTTP fetch failed for ${url}: ${error?.message || error}`)
    }

    const httpOk = httpResult && httpResult.statusCode >= 200 && httpResult.statusCode < 300
    const httpGood = httpOk && httpResult.chars >= (br.minChars || 400) && !httpResult.wall

    if (httpGood) {
      return { ...httpResult, tier: 'http', warnings }
    }

    // 3. Browser fallback when HTTP failed or the page is not usable.
    if (allowBrowser && br.fallbackOnHttpFailure !== false) {
      const reason = httpError ? `HTTP 失败：${String(httpError?.message || httpError).slice(0, 120)}` : httpResult?.wall || (httpOk ? `正文过短（${httpResult.chars} 字）` : `HTTP ${httpResult?.statusCode}`)
      try {
        const observed = await bskCli.openAndRead(url, { keepOpen: false })
        if (observed && observed.text) {
          if (br.browserWaitMs) await sleep(0)
          const page = fromBrowser(observed, url, 'browser')
          page.warnings = [...warnings, `已改用浏览器读取（${reason}）`]
          return page
        }
      } catch (error) {
        logger?.debug?.(`[browser-task] browser fallback failed: ${error?.message || error}`)
        warnings.push('浏览器路由不可用，已返回 HTTP 结果')
      }
    }

    // 4. Return whatever HTTP gave us.
    if (httpResult) {
      if (!httpGood) warnings.push(httpError ? 'HTTP 抓取失败且浏览器不可用' : httpResult.wall ? `页面疑似受限（${httpResult.wall}），浏览器路由未启用或不可用` : '正文较短')
      return { ...httpResult, tier: 'http', warnings }
    }
    throw httpError || new Error(`无法抓取 ${url}`)
  }

  return { fetchPage, httpFetch, builtinHttp }
}
