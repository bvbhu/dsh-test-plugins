import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { accessSync, constants, readFileSync, statSync } from 'node:fs'
import { connect } from 'node:net'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'
import { resolveBskHome } from './config.js'

export class BskRpcError extends Error {
  constructor({ code, message, data } = {}) {
    super(message || code || 'BrowserSkill RPC failed')
    this.name = 'BskRpcError'
    this.code = code
    this.data = data
  }
}

export class DaemonUnavailableError extends Error {
  constructor(message) {
    super(message)
    this.name = 'DaemonUnavailableError'
  }
}

function expandHome(rawPath, home) {
  if (rawPath === '~') return home
  if (rawPath.startsWith('~/') || rawPath.startsWith('~\\')) return join(home, rawPath.slice(2))
  return rawPath
}

function isExecutableFile(filePath) {
  try {
    if (!statSync(filePath).isFile()) return false
    if (process.platform !== 'win32') accessSync(filePath, constants.X_OK)
    return true
  } catch {
    return false
  }
}

export function resolveBskExecutable(bskPath, env = process.env) {
  const home = env.USERPROFILE || env.HOME || homedir()
  const isWin = process.platform === 'win32'
  const exe = isWin ? 'bsk.exe' : 'bsk'
  const raw = String(bskPath || 'bsk').trim()
  if (raw && raw !== 'bsk' && raw.toLowerCase() !== 'bsk.exe') {
    const target = resolve(expandHome(raw, home))
    try {
      const stat = statSync(target)
      if (stat.isDirectory()) {
        const candidate = join(target, exe)
        return isExecutableFile(candidate) ? candidate : null
      }
      if (stat.isFile()) return isExecutableFile(target) ? target : null
    } catch {
      if (isWin && !target.toLowerCase().endsWith('.exe')) {
        const withExe = `${target}.exe`
        return isExecutableFile(withExe) ? withExe : null
      }
      return null
    }
    return null
  }
  const sep = isWin ? ';' : ':'
  const pathKey = Object.keys(env).find((key) => key.toLowerCase() === 'path') || 'PATH'
  const dirs = String(env[pathKey] || '').split(sep).map((entry) => entry.trim()).filter(Boolean)
  const installDir = env.BSK_INSTALL_DIR ? resolve(expandHome(env.BSK_INSTALL_DIR, home)) : join(home, '.local', 'bin')
  for (const dir of [...dirs, installDir]) {
    const candidate = join(dir, exe)
    if (isExecutableFile(candidate)) return candidate
  }
  return null
}

export function readDaemonInfo(bskHome) {
  try {
    const info = JSON.parse(readFileSync(join(bskHome, 'daemon.json'), 'utf8'))
    if (!info || typeof info !== 'object' || typeof info.sock_path !== 'string' || !info.sock_path) return null
    return info
  } catch {
    return null
  }
}

/**
 * One request/response exchange over the daemon's JSON-lines IPC endpoint
 * (Windows named pipe or Unix domain socket). A fresh connection per call
 * mirrors the CLI's ipc_client.rs; no bsk child process is spawned here.
 */
export function rpcOnce(info, method, params, timeoutMs) {
  return new Promise((resolvePromise, reject) => {
    const id = randomBytes(6).toString('hex')
    let settled = false
    let buffer = ''
    let socket
    let timer
    const finish = (error, value) => {
      if (settled) return
      settled = true
      if (timer) clearTimeout(timer)
      try { socket?.destroy() } catch {}
      if (error) reject(error)
      else resolvePromise(value)
    }
    timer = setTimeout(() => {
      finish(new BskRpcError({ code: 'TIMEOUT', message: `BrowserSkill daemon did not answer ${method} within ${timeoutMs}ms` }))
    }, timeoutMs)

    try {
      // Production daemon.json carries a named-pipe / UDS path. `tcp://host:port`
      // is a test-only transport for sandboxes that deny named pipes.
      if (String(info.sock_path).startsWith('tcp://')) {
        const url = new URL(info.sock_path)
        socket = connect({ host: url.hostname, port: Number(url.port) })
      } else {
        socket = connect({ path: info.sock_path })
      }
    } catch (error) {
      finish(new DaemonUnavailableError(`BrowserSkill daemon connection failed: ${error?.message || error}`))
      return
    }
    socket.setEncoding('utf8')
    socket.on('error', (error) => {
      finish(new DaemonUnavailableError(`BrowserSkill daemon connection failed: ${error?.message || error}`))
    })
    socket.on('connect', () => {
      try {
        socket.write(`${JSON.stringify({ id, method, params: params ?? {} })}\n`)
      } catch (error) {
        finish(new DaemonUnavailableError(`BrowserSkill daemon write failed: ${error?.message || error}`))
      }
    })
    socket.on('data', (chunk) => {
      buffer += chunk
      let newline
      while ((newline = buffer.indexOf('\n')) >= 0) {
        const line = buffer.slice(0, newline).trim()
        buffer = buffer.slice(newline + 1)
        if (!line) continue
        let message
        try { message = JSON.parse(line) } catch { continue }
        if (message.event !== undefined) continue
        if (message.id !== id) continue
        if (message.error) finish(new BskRpcError(message.error))
        else finish(null, message.result)
        return
      }
    })
    socket.on('close', () => {
      if (!settled) finish(new DaemonUnavailableError('BrowserSkill daemon closed the connection'))
    })
  })
}

function delay(ms) {
  return new Promise((resolvePromise) => setTimeout(resolvePromise, ms))
}

/**
 * Daemon discovery + optional foreground supervision.
 * `call()` speaks the daemon IPC directly; only daemon startup (if needed)
 * spawns the bsk binary, and that child stays alive for the host's lifetime.
 */
export function createDaemonManager({ config = {}, getConfig, logger } = {}) {
  const env = process.env
  const readConfig = () => (typeof getConfig === 'function' ? getConfig() : config)
  const currentBskHome = () => resolveBskHome(readConfig(), env)
  const log = (message) => logger?.info?.(`[browserskill-decision] ${message}`)
  let ownedChild = null
  let starting = null
  let disposed = false

  async function ping(timeoutMs = 2000) {
    const info = readDaemonInfo(currentBskHome())
    if (!info) return null
    try {
      await rpcOnce(info, 'system.ping', {}, timeoutMs)
      return info
    } catch {
      return null
    }
  }

  async function ensureDaemon() {
    if (disposed) throw new DaemonUnavailableError('BrowserSkill daemon manager is disposed')
    const existing = await ping()
    if (existing) return existing
    const cfg = readConfig()
    const bskHome = currentBskHome()
    if (cfg.manageDaemon === false) {
      throw new DaemonUnavailableError(`BrowserSkill daemon 未运行（${bskHome} 无响应）。请先运行 "bsk daemon start --foreground"，或启用 manageDaemon。`)
    }
    if (starting) return starting
    starting = (async () => {
      const executable = resolveBskExecutable(cfg.bskPath || 'bsk', env)
      if (!executable) {
        throw new DaemonUnavailableError('找不到 bsk 可执行文件。请安装 BrowserSkill CLI（https://github.com/Tencent/BrowserSkill），或配置 config.bskPath / config.bskHome。')
      }
      if (!ownedChild || ownedChild.exitCode !== null) {
        ownedChild = spawn(executable, ['daemon', 'start', '--foreground', '--daemon-idle', '24h'], {
          env: { ...env, BSK_HOME: bskHome, BSK_AUTO_START: '0' },
          shell: false,
          windowsHide: true,
          stdio: 'ignore',
        })
        ownedChild.on('error', (error) => log(`daemon spawn error: ${error.message}`))
        ownedChild.unref()
        log(`started bsk daemon (pid ${ownedChild.pid ?? '?'})`)
      }
      const deadline = Date.now() + (cfg.daemonReadyTimeoutMs || 15000)
      while (Date.now() < deadline) {
        await delay(250)
        const info = await ping(1500)
        if (info) return info
        if (ownedChild && ownedChild.exitCode !== null) break
      }
      throw new DaemonUnavailableError(`BrowserSkill daemon did not become ready within ${cfg.daemonReadyTimeoutMs || 15000}ms`)
    })()
    try {
      return await starting
    } finally {
      starting = null
    }
  }

  async function call(method, params, { timeoutMs } = {}) {
    const timeout = timeoutMs ?? readConfig().rpcTimeoutMs ?? 30000
    const info = readDaemonInfo(currentBskHome())
    if (info) {
      try {
        return await rpcOnce(info, method, params, timeout)
      } catch (error) {
        if (!(error instanceof DaemonUnavailableError)) throw error
      }
    }
    const ensured = await ensureDaemon()
    return rpcOnce(ensured, method, params, timeout)
  }

  return {
    call,
    ensureDaemon,
    ping,
    get bskHome() { return currentBskHome() },
    get ownedPid() { return ownedChild?.pid ?? null },
    dispose() {
      disposed = true
      if (ownedChild && ownedChild.exitCode === null) {
        try { ownedChild.kill() } catch {}
      }
      ownedChild = null
    },
  }
}
