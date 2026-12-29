/**
 * Thin adapter over BrowserSkill daemon RPCs (protocol 2.0, method names from
 * crates/bsk-protocol/src/method.rs). Every method here maps to one daemon
 * `IpcEnvelope` request; no CLI process is involved.
 */
export function createBskAdapter({ daemon, config = {}, getConfig }) {
  const readConfig = () => (typeof getConfig === 'function' ? getConfig() : config)
  const rpcTimeout = () => readConfig().rpcTimeoutMs || 30000

  async function startSession({ browser, taskName, controller }) {
    const params = {
      controller,
      focused: false,
      task_name: taskName,
    }
    if (browser) params.browser_instance_id = browser
    const result = await daemon.call('session.start', params, { timeoutMs: readConfig().sessionStartTimeoutMs || 70000 })
    if (!result || typeof result.session_id !== 'string' || !result.session_id) {
      throw new Error('BrowserSkill 没有返回 session_id（浏览器扩展可能未连接）')
    }
    return { sessionId: result.session_id, browserInstanceId: result.browser_instance_id, agentWindowId: result.agent_window_id }
  }

  async function observe(sessionId, { tabId, contextId, maxTokens = 0 } = {}) {
    const params = { session_id: sessionId }
    if (tabId != null) params.tab_id = tabId
    if (contextId) params.context_id = contextId
    // `max_tokens: 0` is a literal zero-token budget for the extension and is
    // rejected with "max_tokens is too small for observation headers and
    // notices". Omit the field instead: the protocol treats a missing
    // max_tokens as unbounded.
    if (Number.isFinite(maxTokens) && maxTokens > 0) params.max_tokens = Math.trunc(maxTokens)
    const result = await daemon.call('tool.observe', params, { timeoutMs: readConfig().rpcTimeoutMs || 30000 })
    return {
      text: typeof result?.text === 'string' ? result.text : '',
      observationId: result?.observation_id,
      tabId: result?.tab_id ?? tabId,
      truncated: Boolean(result?.truncated),
      dialogs: result?.dialogs ?? [],
    }
  }

  async function sync(sessionId) {
    const result = await daemon.call('tool.cooperate', {
      session_id: sessionId,
      action: 'sync',
      control_policy: 'target',
      timeout_ms: 5000,
    }, { timeoutMs: rpcTimeout() })

    const contextId = result?.context_id
    const tabId = result?.tab_id ?? result?.observation?.tab_id
    const state = result?.state
    if (typeof result?.observation?.text === 'string') {
      return {
        contextId,
        tabId,
        observationId: result?.observation_id ?? result?.observation?.observation_id,
        text: result.observation.text,
        truncated: Boolean(result.observation.truncated),
        dialogs: result.observation.dialogs ?? [],
        kind: result?.kind,
        state,
      }
    }

    // unchanged / delta replies omit the full VOM; take one fresh observation.
    const fresh = await observe(sessionId, { tabId, contextId })
    return {
      contextId,
      tabId: fresh.tabId ?? tabId,
      observationId: result?.observation_id ?? fresh.observationId,
      text: fresh.text,
      truncated: fresh.truncated,
      dialogs: fresh.dialogs,
      kind: result?.kind,
      state,
    }
  }

  async function navigate(sessionId, { tabId, url, contextId, timeoutMs = 30000 } = {}) {
    const params = { session_id: sessionId, url, wait_until: 'load', timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    if (contextId) params.context_id = contextId
    return daemon.call('tool.navigate', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function back(sessionId, { tabId, contextId, timeoutMs = 15000 } = {}) {
    const params = { session_id: sessionId, wait_until: 'load', timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    if (contextId) params.context_id = contextId
    return daemon.call('tool.navigate_back', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function click(sessionId, { tabId, ref, contextId, timeoutMs = 10000 } = {}) {
    const params = { session_id: sessionId, ref, context_id: contextId, timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    return daemon.call('tool.click', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function fill(sessionId, { tabId, ref, value, contextId, timeoutMs = 10000 } = {}) {
    const params = { session_id: sessionId, ref, value, context_id: contextId, timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    return daemon.call('tool.fill', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function press(sessionId, { tabId, ref, key, contextId, timeoutMs = 10000 } = {}) {
    const params = { session_id: sessionId, ref, key, context_id: contextId, timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    return daemon.call('tool.press', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function wheel(sessionId, { tabId, deltaY, ref, observationId, contextId, timeoutMs = 10000 } = {}) {
    const params = { session_id: sessionId, delta_x: 0, delta_y: deltaY, context_id: contextId, timeout_ms: timeoutMs }
    if (tabId != null) params.tab_id = tabId
    if (ref) params.ref = ref
    else if (observationId) params.observation_id = observationId
    return daemon.call('tool.wheel', params, { timeoutMs: rpcTimeout() + timeoutMs })
  }

  async function wait(durationMs) {
    return daemon.call('tool.wait_ms', { duration_ms: Math.max(0, Math.min(25000, Math.trunc(durationMs))) }, { timeoutMs: rpcTimeout() })
  }

  /** Viewport PNG (base64) of the session's current tab. Read-only. */
  async function screenshot(sessionId, { tabId, ref, contextId } = {}) {
    const params = { session_id: sessionId }
    if (tabId != null) params.tab_id = tabId
    if (ref) params.ref = ref
    if (contextId) params.context_id = contextId
    return daemon.call('tool.screenshot', params, { timeoutMs: rpcTimeout() })
  }

  async function stopSession(sessionId) {
    return daemon.call('session.stop', { session_id: sessionId }, { timeoutMs: 60000 })
  }

  return { startSession, sync, observe, navigate, back, click, fill, press, wheel, wait, screenshot, stopSession }
}
