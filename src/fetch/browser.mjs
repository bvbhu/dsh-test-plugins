/**
 * BrowserSkill CLI adapter used by the browser router (fetch/page.mjs) and as
 * a last-resort page reader when HTTP fails.
 *
 * Every call is a short-lived `bsk ... --json` process; failures are returned
 * as null/false and never throw out of the router.
 */

import { execFile } from 'node:child_process'
import { resolveBskExecutable } from '../browser/daemon-client.js'

function execBsk(bskPath, args, { timeoutMs = 20000, cwd } = {}) {
  return new Promise((resolve) => {
    execFile(bskPath, args, { timeout: timeoutMs, maxBuffer: 8 * 1024 * 1024, windowsHide: true, ...(cwd ? { cwd } : {}) }, (error, stdout, stderr) => {
      resolve({ ok: !error, code: error?.code ?? 0, stdout: String(stdout || ''), stderr: String(stderr || ''), error: error?.message || '' })
    })
  })
}

function parseJson(text) {
  const raw = String(text || '').trim()
  if (!raw) return null
  try {
    return JSON.parse(raw)
  } catch {
    // Some CLI outputs prepend human lines before the JSON document.
    const start = raw.indexOf('{')
    const end = raw.lastIndexOf('}')
    if (start >= 0 && end > start) {
      try { return JSON.parse(raw.slice(start, end + 1)) } catch { /* ignore */ }
    }
    return null
  }
}

function collectTabs(node, out = [], depth = 0) {
  if (!node || typeof node !== 'object' || depth > 5) return out
  if (Array.isArray(node)) {
    for (const item of node) {
      if (item && typeof item === 'object' && (item.url || item.tab_id || item.tabId)) {
        out.push({
          tabId: item.tab_id ?? item.tabId ?? item.id,
          url: String(item.url || ''),
          title: String(item.title || ''),
          scope: item.scope || item.kind || '',
        })
      } else {
        collectTabs(item, out, depth + 1)
      }
    }
    return out
  }
  for (const [key, value] of Object.entries(node)) {
    if (key === 'tabs' || key === 'tab_list' || key === 'tabList') collectTabs(value, out, depth + 1)
    else if (value && typeof value === 'object' && depth < 3) collectTabs(value, out, depth + 1)
  }
  return out
}

function deepestText(node, depth = 0) {
  if (!node || typeof node !== 'object' || depth > 6) return ''
  let best = ''
  for (const [key, value] of Object.entries(node)) {
    if (typeof value === 'string') {
      if (['text', 'vom', 'tree', 'snapshot', 'observation', 'content', 'html'].includes(key) && value.length > best.length) best = value
    } else if (value && typeof value === 'object') {
      const nested = deepestText(value, depth + 1)
      if (nested.length > best.length) best = nested
    }
  }
  return best
}

function normalizeUrlForMatch(raw) {
  try {
    const url = new URL(raw)
    url.hash = ''
    url.hostname = url.hostname.toLowerCase().replace(/^www\./, '')
    url.pathname = url.pathname.replace(/\/+$/, '') || '/'
    for (const name of ['utm_source', 'utm_medium', 'utm_campaign', 'ref']) url.searchParams.delete(name)
    return url.toString()
  } catch {
    return String(raw || '').trim().toLowerCase()
  }
}

function urlMatches(target, candidate) {
  const a = normalizeUrlForMatch(target)
  const b = normalizeUrlForMatch(candidate)
  if (!a || !b) return false
  if (a === b) return true
  try {
    const ua = new URL(a)
    const ub = new URL(b)
    return ua.hostname === ub.hostname && ua.pathname === ub.pathname
  } catch {
    return false
  }
}

export function createBskCli({ getConfig, logger } = {}) {
  // Reuse the daemon client's resolver: an explicit bskPath (file or dir) wins,
  // otherwise look on PATH and in the installer's ~/.local/bin directory.
  const bskPath = () => resolveBskExecutable(getConfig?.().bskPath || 'bsk') || String(getConfig?.().bskPath || 'bsk')
  const baseArgs = () => {
    const cfg = getConfig?.() || {}
    const args = []
    if (cfg.bskHome) args.push('--home', cfg.bskHome)
    return args
  }

  async function run(args, timeoutMs = 20000) {
    const cfg = getConfig?.() || {}
    const full = [...baseArgs(), ...args, '--json']
    const result = await execBsk(bskPath(), full, { timeoutMs })
    if (!result.ok) {
      logger?.debug?.(`[browser-task] bsk ${args.join(' ')} failed: ${(result.stderr || result.stdout || result.error || '').slice(0, 200)}`)
      return null
    }
    return parseJson(result.stdout)
  }

  /** Whether the daemon is reachable at all (does not require a connected browser). */
  async function daemonAvailable() {
    const out = await run(['status'], 5000)
    if (out === null) {
      // `bsk status` without --json support still prints text; treat non-JSON as available if exit was 0.
      return true
    }
    return true
  }

  async function startSession(taskName = 'browser-task') {
    // `bsk session start` requires --agent-name (shown in the browser control
    // overlay); without it the CLI exits with invalid_params and every
    // web_fetch browser fallback/tab reuse silently failed.
    const out = await run(['session', 'start', '--agent-name', 'DSH Browser Task', '--name', taskName, '--project', 'browser_task'], 70000)
    const id = out?.session_id || out?.sessionId || out?.session?.session_id || out?.session?.id
    return id ? String(id) : ''
  }

  async function stopSession(sessionId) {
    if (!sessionId) return
    try { await run(['session', 'stop', sessionId], 30000) } catch { /* best effort */ }
  }

  async function listTabs(sessionId) {
    const out = await run(['tab', 'list', ...(sessionId ? ['--session', sessionId] : [])], 15000)
    return out ? collectTabs(out) : []
  }

  /** Find an already-open tab whose URL matches the target. Returns {sessionId, tabId, url, title, borrowed} or null. */
  async function findOpenTab(targetUrl, { reuse = true } = {}) {
    if (!reuse) return null
    // List tabs first without a session: `bsk tab list --json` resolves the
    // caller scope and costs ~100ms. Starting a session (which opens an Agent
    // Window) just to look for a tab would be slow and intrusive.
    let candidates = []
    try {
      const listed = await run(['tab', 'list'], 8000)
      candidates = listed ? collectTabs(listed) : []
    } catch {
      candidates = []
    }
    const match = candidates.find((tab) => urlMatches(targetUrl, tab.url))
    if (!match) return null
    let sessionId = ''
    try {
      sessionId = await startSession('read page')
      if (!sessionId) return null
      let borrowed = false
      if (match.scope === 'user' || match.scope === '') {
        const borrow = await run(['tab', 'borrow', String(match.tabId), '--session', sessionId], 65000)
        borrowed = Boolean(borrow)
      }
      return { sessionId, tabId: match.tabId, url: match.url, title: match.title, borrowed }
    } catch (error) {
      logger?.debug?.(`[browser-task] findOpenTab failed: ${error?.message || error}`)
      if (sessionId) await stopSession(sessionId)
      return null
    }
  }

  async function observeSession(sessionId, tabId) {
    const args = ['observe', '--session', sessionId]
    if (tabId !== undefined && tabId !== null) args.push('--tab-id', String(tabId))
    const out = await run(args, 30000)
    if (!out) return null
    const text = deepestText(out)
    return {
      text,
      url: String(out?.state?.url || out?.url || out?.page?.url || ''),
      title: String(out?.state?.title || out?.title || out?.page?.title || ''),
    }
  }

  /** Read a page via a new/reused session. Returns {url,title,text,sessionId} or null. */
  async function openAndRead(url, { keepOpen = false } = {}) {
    let sessionId = ''
    try {
      sessionId = await startSession('read page')
      if (!sessionId) return null
      const opened = await run(['open', url, '--session', sessionId], 45000)
      const text = opened ? deepestText(opened) : ''
      const observed = text.length > 50 ? { text, url: opened?.state?.url || opened?.url || url, title: opened?.state?.title || opened?.title || '' } : await observeSession(sessionId)
      if (!keepOpen) await stopSession(sessionId)
      if (!observed) return null
      return { ...observed, sessionId }
    } catch (error) {
      logger?.debug?.(`[browser-task] openAndRead failed: ${error?.message || error}`)
      if (sessionId && !keepOpen) await stopSession(sessionId)
      return null
    }
  }

  return { run, daemonAvailable, startSession, stopSession, listTabs, findOpenTab, observeSession, openAndRead, normalizeUrlForMatch, urlMatches }
}
