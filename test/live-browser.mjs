// Live browser_task test without DSH: real decision model + real bsk daemon.
import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { normalizeConfig } from '../src/config.mjs'
import { createDecisionClient } from '../src/decision/client.mjs'
import { createDaemonManager } from '../src/browser/daemon-client.js'
import { createBskAdapter } from '../src/browser/bsk-adapter.js'
import { browserTaskTool } from '../src/tools/browser-task.mjs'

function loadCreds() {
  const map = {}
  try {
    const text = readFileSync(join(homedir(), '.dsh', '.credentials.yaml'), 'utf8')
    const refsStart = text.indexOf('refs:')
    if (refsStart < 0) return map
    const rest = text.slice(refsStart + 5)
    const end = rest.search(/\n\S/)
    const block = end >= 0 ? rest.slice(0, end) : rest
    const lines = block.split(/\r?\n/)
    for (let i = 0; i < lines.length; i += 1) {
      const m = /^\s{2}([A-Z][A-Z0-9_]+):\s*(.*)$/.exec(lines[i])
      if (!m) continue
      let value = m[2].trim()
      if (/^[|>][+-]?$/.test(value)) {
        const parts = []
        while (i + 1 < lines.length && /^\s{4}\S/.test(lines[i + 1])) { i += 1; parts.push(lines[i].trim()) }
        value = parts.join('\n')
      } else if ((value.startsWith('"') && value.endsWith('"')) || (value.startsWith("'") && value.endsWith("'"))) value = value.slice(1, -1)
      if (value) map[m[1]] = value
    }
  } catch (error) {
    console.log('credentials unreadable:', error.message)
  }
  return map
}

const creds = loadCreds()
const ctx = {
  logger: { info: (...a) => console.log('[info]', ...a), warn: (...a) => console.log('[warn]', ...a), error: (...a) => console.log('[error]', ...a), debug: () => {} },
  get: (name) => (name === 'credentials' ? { async resolve(ref) { return creds[ref] ? { value: creds[ref], source: 'file' } : undefined }, async describe(ref) { return { configured: Boolean(creds[ref]), source: 'file', writable: false } } } : undefined),
}

const config = normalizeConfig({ root: join(homedir(), '.dsh', 'browser-task-smoke'), screenshots: 'none', maxSteps: 4, maxDurationMs: 90000 })
const getConfig = () => config
const decision = createDecisionClient({ getConfig, ctx, logger: ctx.logger })
const daemon = createDaemonManager({ config, logger: ctx.logger })
const bsk = createBskAdapter({ daemon, config })
const tool = browserTaskTool({ ctx, getConfig, decision, bsk })

const goal = process.argv[2] || '打开 https://example.com 并读出页面大标题'
const args = { goal, startUrl: process.argv[3] || 'https://example.com', result: 'text', maxSteps: 4, screenshot: 'none', pageTree: true }
console.log('running browser_task:', JSON.stringify(args))
const started = Date.now()
try {
  const result = await tool.execute(args, {})
  console.log('elapsed ms:', Date.now() - started)
  console.log('status:', result.status)
  console.log('summary:', result.summary)
  console.log('result.type:', result.result?.type, 'value:', JSON.stringify(result.result?.value)?.slice(0, 300))
  console.log('usage:', JSON.stringify(result.usage))
  console.log('trace:', JSON.stringify(result.trace))
  console.log('warnings:', JSON.stringify(result.warnings))
} catch (error) {
  console.log('FAILED:', error?.stack || error)
} finally {
  try { daemon.dispose?.() } catch {}
}
