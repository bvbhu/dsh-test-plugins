import {
  buildStepQuestions,
  buildStepState,
  collectUrls,
  collectValues,
  describeAction,
  extractRefs,
  trimObservation,
} from './prompt.js'

const RISKY_LABEL = /(提交|支付|付款|购买|下单|确认订单|删除|清空|注销|退出登录|退出账号|解绑|转账|提现|确认删除|立即支付|立即购买|submit|pay now|purchase|delete|remove|place order|checkout|sign out|log out|unsubscribe)/i

export function isRiskyLabel(desc) {
  return RISKY_LABEL.test(String(desc || ''))
}

function truncate(text, max) {
  const value = String(text ?? '')
  if (value.length <= max) return { text: value, truncated: false }
  return { text: value.slice(0, max), truncated: true }
}

function probability(value) {
  const n = Number(value)
  return Number.isFinite(n) ? Math.min(1, Math.max(0, n)) : 0
}

function controlBlocked(state) {
  if (!state || typeof state !== 'object') return false
  return state.editing === true || ['human', 'held', 'unavailable'].includes(state.mode)
}

function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms))
}

/**
 * `tool.cooperate sync` is read-only. Right after a navigation it can race with
 * the page moving into the back/forward cache ("message channel is closed") or
 * with a still-changing document, so retry those transient failures briefly.
 */
async function syncWithRetry(bsk, sessionId, { attempts = 4, baseDelayMs = 500 } = {}) {
  let lastError
  for (let attempt = 1; attempt <= attempts; attempt += 1) {
    try {
      return await bsk.sync(sessionId)
    } catch (error) {
      lastError = error
      const message = String(error?.message || '')
      const transient = /back\/forward cache|message channel is closed|wait and synchronize|observation changed|document changed during observation|observe again|control_context_invalid/i.test(message)
      if (!transient || attempt === attempts) throw error
      await sleep(baseDelayMs * attempt)
    }
  }
  throw lastError
}

function summarizeResult(action, result) {
  if (!result || typeof result !== 'object') return undefined
  switch (action) {
    case 'open':
    case 'back':
      return { reached: result.reached, finalUrl: result.final_url, errorText: result.error_text }
    case 'click':
      return { tabId: result.tab_id, usedRef: result.used_ref }
    case 'fill':
      return { tabId: result.tab_id, valueLength: result.value_length, formatted: result.formatted }
    case 'press':
      return { tabId: result.tab_id }
    case 'scroll_down':
    case 'scroll_up':
      return { tabId: result.tab_id }
    case 'wait':
      return { waitedMs: result.waited_ms }
    default:
      return undefined
  }
}

function errorResult(error, trace, usage) {
  const data = error?.data && typeof error.data === 'object' ? error.data : undefined
  const effectState = data?.effect_state
  const message = error?.message || String(error)
  if (/max_tokens is too small/i.test(message) || (error?.code === 'invalid_params' && /observation/i.test(message))) {
    return {
      ok: false,
      status: 'observation_budget',
      summary: 'BrowserSkill 观察预算不足，未能读取当前页面（不是任务动作失败）。',
      needsHuman: '可直接重试本任务；插件已不再向 observe 传 0 预算。若仍失败，请检查浏览器扩展版本，或改用 bsk CLI + browser-skill 兜底。',
      error: { code: error?.code || 'INVALID_PARAMS', message, effectState, data },
      steps: trace.length,
      trace,
      usage,
    }
  }
  const unknown = effectState === 'unknown'
  return {
    ok: false,
    status: unknown ? 'unknown_effect' : 'error',
    summary: unknown
      ? '上一步动作的结果未知，已停止，不自动重试。'
      : `执行中断：${message}`,
    needsHuman: unknown ? '请先核对页面或业务状态；结果未知的动作不能自动重试。' : undefined,
    error: {
      code: error?.code || error?.name || 'ERROR',
      message,
      effectState,
      data,
    },
    steps: trace.length,
    trace,
    usage,
  }
}

/**
 * The inner loop: observe → decision model → execute one preset instruction → verify.
 * Returns a JSON-safe result for the main model; never throws for task failures.
 */
export async function runBrowserTask({
  goal,
  data,
  startUrl,
  maxSteps,
  config,
  browser,
  controller,
  bsk,
  decision,
  logger,
  capture,
  screenshots,
  pageTree,
  keepOpen,
  now = Date.now,
} = {}) {
  const startedAt = now()
  const limit = Math.max(1, Math.min(30, Number(maxSteps) || config.maxSteps || 12))
  const shotMode = ['final', 'every', 'none'].includes(screenshots) ? screenshots : config.screenshots || 'final'
  const observeImages = config.observationMode === 'text+image'
  const includePageTree = pageTree === undefined ? config.pageTree !== false : pageTree !== false
  const keepSessionOpen = keepOpen === undefined ? config.keepOpen === true : keepOpen === true
  const trace = []
  const history = []
  const failedTargets = new Map()
  const shots = []
  let escalateRetried = false
  let confidenceRetried = false
  let scrollNudge = false
  const usage = { calls: 0, input_tokens: 0, output_tokens: 0 }
  let sessionId = null
  let obs = null
  let finalObs = null
  let lastUrl = ''
  let cleanupError = null
  let result = null

  const finalize = (obs) => {
    finalObs = obs || finalObs
    const finalText = truncate(includePageTree ? finalObs?.text || '' : '', config.maxFinalChars || 6000)
    return {
      url: finalObs?.state?.url,
      title: finalObs?.state?.title,
      pageTree: finalText.text,
      pageTreeTruncated: finalText.truncated,
      text: finalText.text,
      textTruncated: finalText.truncated,
    }
  }

  const takeShot = async (step, phase, observation) => {
    if (!capture || typeof bsk.screenshot !== 'function' || !sessionId) return null
    try {
      const shot = await bsk.screenshot(sessionId, { tabId: observation?.tabId })
      const record = await capture({
        png: shot?.image_base64,
        width: shot?.width,
        height: shot?.height,
        step,
        phase,
      })
      if (record) shots.push(record)
      return record
    } catch (error) {
      // Screenshot failure must never fail the task: the page tree and trace
      // are still valid evidence.
      logger?.warn?.(`[browserskill-decision] screenshot failed: ${error?.message || error}`)
      return null
    }
  }

  // text+image observation: the decision model gets the current viewport as a
  // SenseNova Decision asset (see src/decision/client.mjs). Kept out of the
  // saved-screenshot list so this does not change the screenshot setting.
  const viewportImage = async () => {
    if (!observeImages || typeof bsk.screenshot !== 'function' || !sessionId) return null
    try {
      const shot = await bsk.screenshot(sessionId, { tabId: obs?.tabId })
      if (!shot?.image_base64) return null
      return { id: 'screenshot', format: 'png', dataBase64: shot.image_base64 }
    } catch (error) {
      logger?.warn?.(`[browserskill-decision] viewport screenshot failed: ${error?.message || error}`)
      return null
    }
  }

  // Read-style goals ("读出/查看/确认…") are done as soon as the page that
  // holds the answer has been observed. The decision model sometimes keeps
  // scrolling or loses confidence right after a navigation; if at least one
  // interaction succeeded, return the page evidence as a (flagged) completion
  // instead of an escalation so the main model can read the answer.
  const READ_GOAL = /(读出|读取|查看|确认|是什么|标题|内容|文字|文本|答案|read|extract|what is|title|heading)/i
  const readGoal = READ_GOAL.test(String(goal || ''))
  const interactionDone = () => history.some((line) => /^(click|fill|press|back)\b.*→ 成功/.test(line))
  const readCompletion = (observation) => {
    if (!readGoal || !interactionDone() || !observation || !(observation.text || '').trim()) return null
    return {
      ok: true,
      status: 'done',
      summary: '决策模型未能继续操作，但这是读取类任务且页面已加载（已执行过交互）；按读取完成返回，请核对页面树。',
      weakDone: true,
      steps: trace.length,
      trace,
      usage,
      final: finalize(observation),
    }
  }

  try {
    const started = await bsk.startSession({
      browser,
      taskName: String(goal || '').slice(0, 120),
      controller,
    })
    sessionId = started.sessionId

    const urls = collectUrls({ goal, data, startUrl })
    if (urls.length) {
      const url = urls[0]
      try {
        // The session's Agent Window starts on about:blank, which the extension
        // cannot observe. Navigate first (the tab defaults to the Agent Window's
        // active tab), exactly like `bsk open`.
        const nav = await bsk.navigate(sessionId, { url, timeoutMs: 30000 })
        trace.push({ step: 0, action: 'open', url, phase: 'initial', result: summarizeResult('open', nav) })
      } catch (error) {
        result = errorResult(error, trace, usage)
      }
    }

    if (!result) {
      try {
        obs = await syncWithRetry(bsk, sessionId)
      } catch (error) {
        result = errorResult(error, trace, usage)
        if (!urls.length) {
          result.needsHuman = 'BrowserSkill 新开的 Agent Window 初始页是 about:blank，无法观测；请在 goal、startUrl 或 data.urls 里给出要打开的网址。'
        }
      }
      finalObs = obs
      lastUrl = obs?.state?.url || ''
      if (!result && obs && shotMode === 'every') await takeShot(0, 'initial', obs)
    }

    if (!result && controlBlocked(obs?.state)) {
      result = {
        ok: false,
        status: 'escalated',
        summary: '页面正由用户操作（共享控制未就绪），已停止。',
        needsHuman: '请用户完成当前操作后重试。',
        steps: trace.length,
        trace,
        usage,
        final: finalize(obs),
      }
    }

    let lastText = obs?.text || ''
    let stagnant = 0

    for (let step = 1; !result && step <= limit; step++) {
      if (now() - startedAt > (config.maxDurationMs || 180000)) {
        result = {
          ok: false,
          status: 'timeout',
          summary: `超过总时长预算 ${config.maxDurationMs || 180000}ms，已停止。`,
          needsHuman: '任务未确认完成，可由主模型继续处理。',
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      const refs = extractRefs(obs.text, config.maxTargets || 40)
      // The decision model cannot tell a visible control from a visually hidden
      // one. Once a target has failed twice in a row with a proven no-effect
      // refusal (e.g. "element not visible"), stop offering it as a target so
      // the model is pushed to the visible alternative instead of looping.
      const excludedTargets = new Set(
        [...failedTargets].filter(([, count]) => count >= 2).map(([ref]) => ref),
      )
      const targetRefs = refs.filter((r) => !excludedTargets.has(r.ref))
      const candidateRefs = targetRefs.length ? targetRefs : refs
      const values = collectValues(data, config.maxValues || 12)
      const urls = collectUrls({ goal, data, startUrl })
      const observation = trimObservation(obs.text || '', config.maxObservationChars || 8000, { refs: candidateRefs })
      let state = buildStepState({
        goal,
        observation,
        refs,
        values,
        urls,
        history,
        step,
        maxSteps: limit,
        page: { url: obs.state?.url, title: obs.state?.title },
      })
      if (excludedTargets.size) {
        state += `\n已排除连续失败的目标：${[...excludedTargets].join('、')}（操作未生效，请改用其他可见元素）`
      }
      if (scrollNudge) {
        state += '\n注意：上一次滚动没有改变页面观测（VOM 通常已包含整页内容）。如果任务是读取/查看信息且观测里已有答案，请选择 read 或 done，不要继续滚动。'
      }
      const { questions } = buildStepQuestions({ refs: candidateRefs, values, urls })

      let images = []
      if (observeImages) {
        const shot = await viewportImage()
        if (shot) {
          images = [shot]
          state += '\n当前视口截图：<asset:screenshot>（页面可见区域，用于判断视觉位置、遮挡和布局）'
        }
      }

      let decisionResult
      try {
        decisionResult = await decision.ask({ state, questions, images })
      } catch (error) {
        result = errorResult(error, trace, usage)
        break
      }
      usage.calls += 1
      usage.input_tokens += decisionResult.usage?.input_tokens || 0
      usage.output_tokens += decisionResult.usage?.output_tokens || 0

      let answers = decisionResult.answers || {}
      let doneProb = probability(answers.done?.noul)
      let action = answers.action?.choice
      let actionConfidence = probability(answers.action?.confidence)
      let weakDone = false
      const doneThreshold = config.doneThreshold ?? 0.6

      // A model that cannot map the page to an instruction may answer
      // `escalate` (or an action we do not offer, e.g. "read"). Give it one
      // nudge per task before stopping: reading tasks need no extra action.
      if ((!action || action === 'escalate' || !questions.action.criteria[action]) && !escalateRetried) {
        escalateRetried = true
        const retryState = `${state}\n\n注意：上一步没有给出可执行的指令。页面观测文本已经包含页面内容，读取/查看类任务不需要额外动作；如果目标已达成请选择 done，只有确实无法继续时才选择 escalate。`
        try {
          const retry = await decision.ask({ state: retryState, questions, images })
          usage.calls += 1
          usage.input_tokens += retry.usage?.input_tokens || 0
          usage.output_tokens += retry.usage?.output_tokens || 0
          answers = retry.answers || {}
          doneProb = probability(answers.done?.noul)
          action = answers.action?.choice
          actionConfidence = probability(answers.action?.confidence)
        } catch (error) {
          logger?.warn?.(`[browserskill-decision] escalate re-check failed: ${error?.message || error}`)
        }
      }

      // Low action confidence is a conflicting signal too. Give the model one
      // chance with a nudge toward read/done before escalating; read-only tasks
      // often land here right after a navigation.
      if (
        action
        && action !== 'escalate'
        && questions.action.criteria[action]
        && actionConfidence < (config.minConfidence ?? 0.35)
        && !confidenceRetried
      ) {
        confidenceRetried = true
        const retryState = `${state}\n\n注意：你上一次选择的动作（${action}）置信度只有 ${actionConfidence.toFixed(2)}，低于阈值 ${config.minConfidence}。请重新判断：如果页面已经显示任务所需的信息（读取/查看类任务），请选择 read 或 done；否则请选择更有把握的下一步动作。`
        try {
          const retry = await decision.ask({ state: retryState, questions, images })
          usage.calls += 1
          usage.input_tokens += retry.usage?.input_tokens || 0
          usage.output_tokens += retry.usage?.output_tokens || 0
          const retryAnswers = retry.answers || {}
          const retryAction = retryAnswers.action?.choice
          if (retryAction && questions.action.criteria[retryAction]) {
            answers = retryAnswers
            doneProb = probability(retryAnswers.done?.noul)
            action = retryAction
            actionConfidence = probability(retryAnswers.action?.confidence)
          }
        } catch (error) {
          logger?.warn?.(`[browserskill-decision] confidence re-check failed: ${error?.message || error}`)
        }
      }

      // `action=done` with a low done probability is a conflicting signal. Ask
      // once more with the contradiction spelled out instead of trusting the
      // optimistic action choice (real runs produced done=0.37 on satisfied
      // pages). Only accept `done` after this re-check.
      if (action === 'done' && doneProb < doneThreshold) {
        const verifyState = `${state}\n\n注意：你上一次选择了 done，但完成概率只有 ${doneProb.toFixed(2)}，低于阈值 ${doneThreshold}。如果任务尚未真正完成，请选择下一步操作；如果确实已完成，请再次选择 done。`
        try {
          const verify = await decision.ask({ state: verifyState, questions, images })
          usage.calls += 1
          usage.input_tokens += verify.usage?.input_tokens || 0
          usage.output_tokens += verify.usage?.output_tokens || 0
          const verifyAnswers = verify.answers || {}
          const verifyAction = verifyAnswers.action?.choice
          const verifyProb = probability(verifyAnswers.done?.noul)
          if (verifyAction && verifyAction !== 'done') {
            answers = verifyAnswers
            doneProb = verifyProb
            action = verifyAction
            actionConfidence = probability(verifyAnswers.action?.confidence)
          } else {
            // Still done: accept, but flag a confirmed low confidence.
            answers = verifyAnswers
            doneProb = verifyProb
            action = 'done'
            weakDone = verifyProb < doneThreshold
          }
        } catch (error) {
          logger?.warn?.(`[browserskill-decision] done verification failed: ${error?.message || error}`)
          weakDone = true
        }
      }

      const done = action === 'done' && (doneProb >= doneThreshold || weakDone)

      const entry = {
        step,
        action: action || 'none',
        target: answers.target?.choice,
        valueIndex: undefined,
        urlIndex: undefined,
        key: action === 'press' ? answers.key?.choice : undefined,
        doneProb,
        confidence: actionConfidence,
      }

      if (done) {
        trace.push({ ...entry, action: 'done', result: { done: true, weakDone } })
        result = {
          ok: true,
          status: 'done',
          summary: weakDone
            ? `任务判定完成，但完成概率偏低（done=${doneProb.toFixed(2)} < ${doneThreshold}，已复核；第 ${step} 步）。`
            : `任务判定完成（done=${doneProb.toFixed(2)}，第 ${step} 步）。`,
          doneConfidence: doneProb,
          weakDone: weakDone || undefined,
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      if (!action || action === 'escalate' || !questions.action.criteria[action]) {
        result = readCompletion(obs) || {
          ok: false,
          status: 'escalated',
          summary: action
            ? `决策模型选择升级或无法执行（action=${action}，done=${doneProb.toFixed(2)}，conf=${actionConfidence.toFixed(2)}）。`
            : '决策模型没有返回下一步指令。',
          needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      if (actionConfidence < (config.minConfidence ?? 0.35)) {
        result = readCompletion(obs) || {
          ok: false,
          status: 'escalated',
          summary: `动作选择置信度过低（${action}，${actionConfidence.toFixed(2)} < ${config.minConfidence}）。`,
          needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      const needsTarget = action === 'click' || action === 'fill' || action === 'press'
      let target = answers.target?.choice
      if (needsTarget) {
        if (!target || target === 'none' || !questions.target.criteria[target]) {
          result = readCompletion(obs) || {
            ok: false,
            status: 'escalated',
            summary: `指令 ${action} 没有选中有效的目标元素。`,
            needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
        if (probability(answers.target?.confidence) < (config.minConfidence ?? 0.35)) {
          result = {
            ok: false,
            status: 'escalated',
            summary: `目标元素置信度过低（${probability(answers.target?.confidence).toFixed(2)}）。`,
            needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
      } else {
        target = undefined
      }

      let fillValue
      if (action === 'fill') {
        const choice = answers.value?.choice
        const match = typeof choice === 'string' ? /^v(\d+)$/.exec(choice) : null
        if (!match || !values[Number(match[1])]) {
          result = {
            ok: false,
            status: 'escalated',
            summary: 'fill 指令没有选中有效的候选值。',
            needsHuman: '任务未完成；如页面需要输入文本，请主模型在 data.values 中提供候选值。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
        entry.valueIndex = Number(match[1])
        fillValue = values[entry.valueIndex]
      }

      let openUrl
      if (action === 'open') {
        const choice = answers.url?.choice
        const match = typeof choice === 'string' ? /^u(\d+)$/.exec(choice) : null
        if (!match || !urls[Number(match[1])]) {
          result = {
            ok: false,
            status: 'escalated',
            summary: 'open 指令没有选中有效的 URL。',
            needsHuman: '任务未完成，请主模型提供 URL。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
        entry.urlIndex = Number(match[1])
        openUrl = urls[entry.urlIndex]
      }

      let pressKey
      if (action === 'press') {
        const choice = answers.key?.choice
        if (!choice || choice === 'none') {
          result = {
            ok: false,
            status: 'escalated',
            summary: 'press 指令没有选中有效的按键。',
            needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
        pressKey = choice
      }

      if ((action === 'click' || action === 'press') && !config.allowRiskyActions) {
        const targetInfo = refs.find((ref) => ref.ref === target)
        if (targetInfo && isRiskyLabel(targetInfo.desc)) {
          result = {
            ok: false,
            status: 'escalated',
            summary: `拒绝自动点击高风险元素 ${target}（${targetInfo.desc}）。`,
            needsHuman: '该点击可能提交、支付、删除或造成不可逆后果；请主模型或用户确认后手动继续。',
            steps: trace.length,
            trace,
            usage,
            final: finalize(obs),
          }
          break
        }
      }

      entry.target = target
      entry.action = action
      trace.push(entry)
      history.push(describeAction({
        action,
        target,
        valueIndex: entry.valueIndex,
        urlIndex: entry.urlIndex,
        key: entry.key,
        doneProb,
        confidence: actionConfidence,
      }))

      if (action === 'read') {
        // "Read" means the model has consumed the page content, which is
        // already in the observation passed to it. Finish here: the page tree
        // and screenshot go back to the main model, which reads the answer.
        // This also avoids a needless extra decision on simple read tasks.
        entry.result = { read: true }
        result = {
          ok: true,
          status: 'done',
          summary: `决策模型选择读取页面内容，任务完成（done=${doneProb.toFixed(2)}；页面树已随结果返回）。`,
          doneConfidence: doneProb,
          weakDone: doneProb < doneThreshold || undefined,
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      try {
        let actionResult
        switch (action) {
          case 'open':
            actionResult = await bsk.navigate(sessionId, { tabId: obs.tabId, url: openUrl, contextId: obs.contextId, timeoutMs: 30000 })
            break
          case 'click':
            actionResult = await bsk.click(sessionId, { tabId: obs.tabId, ref: target, contextId: obs.contextId })
            break
          case 'fill':
            actionResult = await bsk.fill(sessionId, { tabId: obs.tabId, ref: target, value: fillValue, contextId: obs.contextId })
            break
          case 'press':
            actionResult = await bsk.press(sessionId, { tabId: obs.tabId, ref: target, key: pressKey, contextId: obs.contextId })
            break
          case 'scroll_down':
          case 'scroll_up':
            actionResult = await bsk.wheel(sessionId, {
              tabId: obs.tabId,
              deltaY: action === 'scroll_down' ? 600 : -600,
              ref: refs[0]?.ref,
              observationId: obs.observationId,
              contextId: obs.contextId,
            })
            break
          case 'back':
            actionResult = await bsk.back(sessionId, { tabId: obs.tabId, contextId: obs.contextId })
            break
          case 'wait':
            actionResult = await bsk.wait(800)
            break
        }
        entry.result = summarizeResult(action, actionResult)
        history[history.length - 1] += ' → 成功'
        // A success on one target does not make a different hidden target
        // visible again (a `wait`/`scroll` used to wipe this bookkeeping and let
        // the model loop on the same invisible button).
        if (target) failedTargets.delete(target)
      } catch (error) {
        const effectState = error?.data?.effect_state
        const provenNoEffect = effectState === 'none' || error?.data?.dispatched === false
        const message = error?.message || String(error)
        const reason = error?.data?.reason || ''
        // A target refused because it has no visible geometry will not become
        // visible on a retry, so exclude it immediately instead of twice.
        const invisible = /hidden|not.?visible|no.?geometry|no.?box|no.?content.?quads/i.test(`${reason} ${message}`)
        entry.result = { error: message, effectState, provenNoEffect, invisible }
        if (!provenNoEffect) {
          history[history.length - 1] += ' → 失败'
          result = errorResult(error, trace, usage)
          break
        }
        // The extension refused the action before dispatching anything
        // (effect_state=none). Keep the loop going so the decision model can
        // pick another element or action instead of aborting the whole task.
        history[history.length - 1] += ' → 未生效（动作被拒绝，请换一个目标或动作）'
        const failKey = target || action
        failedTargets.set(failKey, invisible ? 2 : (failedTargets.get(failKey) || 0) + 1)
      }

      obs = await syncWithRetry(bsk, sessionId)
      finalObs = obs
      const currentUrl = obs?.state?.url || ''
      if (currentUrl !== lastUrl) {
        // New document: refs are renumbered, so old failure counts no longer apply.
        failedTargets.clear()
        lastUrl = currentUrl
      }
      if (shotMode === 'every') await takeShot(step, 'after', obs)

      if (controlBlocked(obs.state)) {
        result = {
          ok: false,
          status: 'escalated',
          summary: '执行后共享控制显示用户正在操作，已停止。',
          needsHuman: '请用户完成当前操作后重试。',
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }

      const text = obs.text || ''
      const textChanged = text !== lastText
      if (textChanged) {
        stagnant = 0
        lastText = text
        scrollNudge = false
      } else if (['click', 'fill', 'press', 'scroll_down', 'scroll_up'].includes(action) && !entry.result?.error) {
        // Only successful page-mutating actions count as "no progress"; waits
        // are explicit settle steps and refusals are handled by target
        // exclusion, so counting them caused premature 3-stagnant stops.
        stagnant += 1
      }
      if ((action === 'scroll_down' || action === 'scroll_up') && !textChanged) {
        // Scrolling did not change the VOM (the tree usually already contains
        // the whole page). Nudge the model toward read/done instead of
        // scrolling repeatedly.
        scrollNudge = true
        history[history.length - 1] += '（滚动后观测未变化——页面内容已在观测中）'
        if (readGoal && interactionDone()) {
          const completion = readCompletion(obs)
          if (completion) {
            result = completion
            break
          }
        }
      }
      if (stagnant >= 3) {
        result = readCompletion(obs) || {
          ok: false,
          status: 'escalated',
          summary: '连续 3 步页面没有变化，已停止以避免无效循环。',
          needsHuman: '任务未完成，请主模型或用户根据当前页面继续处理。',
          steps: trace.length,
          trace,
          usage,
          final: finalize(obs),
        }
        break
      }
    }

    if (!result) {
      result = readCompletion(obs) || {
        ok: false,
        status: 'max_steps',
        summary: `达到最大步数 ${limit}，任务未确认完成。`,
        needsHuman: '可增大 maxSteps 或由主模型根据当前页面继续处理。',
        steps: trace.length,
        trace,
        usage,
        final: finalize(obs),
      }
    }

    // Failed or escalated outcomes should still show the page as it is now
    // (the last observation may predate the failed action, or the task may have
    // navigated just before the error).
    if (!result.ok && sessionId) {
      try {
        const refreshed = await syncWithRetry(bsk, sessionId, { attempts: 2, baseDelayMs: 400 })
        if (refreshed) {
          obs = refreshed
          finalObs = refreshed
          result.final = finalize(refreshed)
        }
      } catch {}
    }

    if (shotMode !== 'none' && finalObs) {
      const finalShot = await takeShot('final', 'final', finalObs)
      if (finalShot) result.final = { ...(result.final || finalize(finalObs)), screenshot: finalShot }
    }
  } catch (error) {
    result = errorResult(error, trace, usage)
    if (sessionId) {
      try {
        const refreshed = await syncWithRetry(bsk, sessionId, { attempts: 2, baseDelayMs: 400 })
        if (refreshed) {
          obs = refreshed
          finalObs = refreshed
        }
      } catch {}
    }
    if (finalObs) result.final = finalize(finalObs)
    if (shotMode !== 'none' && (obs || finalObs)) {
      const finalShot = await takeShot('final', 'final', obs || finalObs)
      if (finalShot) result.final = { ...(result.final || finalize(obs || finalObs)), screenshot: finalShot }
    }
  } finally {
    if (sessionId && !keepSessionOpen) {
      try {
        await bsk.stopSession(sessionId)
      } catch (error) {
        cleanupError = error?.message || String(error)
        logger?.warn?.(`[browserskill-decision] session stop failed: ${cleanupError}`)
      }
    }
  }

  if (!result.final && finalObs) result.final = finalize(finalObs)
  if (shots.length) result.screenshots = shots
  if (sessionId && keepSessionOpen) {
    result.keptOpen = true
    result.sessionId = sessionId
  }
  if (cleanupError) result.cleanupError = cleanupError
  return result
}
