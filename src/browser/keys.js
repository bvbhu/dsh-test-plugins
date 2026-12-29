import { readFile } from 'node:fs/promises'
import { dirname, isAbsolute, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'
import { KEY_REF, parseList, resolveKeyMaterial } from './credentials.js'

const PLUGIN_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '..', '..')

async function readKeysFile(file, keys) {
  if (!file) return
  try {
    const raw = (await readFile(file, 'utf8')).replace(/^\uFEFF/, '')
    const parsed = JSON.parse(raw)
    keys.push(...parseList(parsed?.apiKeys ?? parsed?.keys ?? parsed))
  } catch (error) {
    if (error?.code !== 'ENOENT') {
      throw new Error(`无法读取 API Key 文件 ${file}: ${error?.message || error}`)
    }
  }
}

/**
 * Resolve SenseNova Decision keys without ever logging their values.
 * Primary source: DSH credentials (the ref itself also layers env/.env).
 * Explicit config keys / env are kept as advanced overrides and for tests;
 * a keys file is read only when configured explicitly.
 */
export async function resolveApiKeys({ config = {}, ctx, env = process.env } = {}) {
  const keys = []
  const ref = String(config.credentialsRef || KEY_REF).trim() || KEY_REF
  const stored = await resolveKeyMaterial(ctx, ref)
  keys.push(...parseList(stored.value))

  keys.push(...parseList(config.apiKeys))
  keys.push(...parseList(config.apiKey))
  keys.push(...parseList(env.SENSENOVA_DECISION_API_KEYS))
  keys.push(...parseList(env.SENSENOVA_API_KEYS))

  const rawFile = String(config.keysFile || '').trim()
  if (rawFile) {
    const file = isAbsolute(rawFile) ? rawFile : join(PLUGIN_DIR, rawFile)
    await readKeysFile(file, keys)
  }

  return [...new Set(keys.filter(Boolean))]
}

export { PLUGIN_DIR, KEY_REF }
