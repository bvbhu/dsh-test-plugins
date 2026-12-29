import { readFile, rename } from 'node:fs/promises'

export const KEY_REF = 'SENSENOVA_DECISION_API_KEY'

function parseList(value) {
  if (Array.isArray(value)) return value.flatMap(parseList)
  if (typeof value !== 'string') return []
  return value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
}

function credentialsOf(ctx) {
  try {
    return ctx?.get?.('credentials') ?? ctx?.credentials ?? undefined
  } catch {
    return undefined
  }
}

/** Read the stored key material (never return it from an HTTP surface). */
export async function resolveKeyMaterial(ctx, ref = KEY_REF) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.resolve) return { value: '', source: 'none' }
  try {
    const resolved = await credentials.resolve(ref)
    if (resolved?.value) return { value: String(resolved.value), source: resolved.source || 'credentials' }
  } catch {}
  return { value: '', source: 'none' }
}

/** Configuration-surface view of one credential reference: no secret value. */
export async function describeKey(ctx, ref = KEY_REF) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.describe) {
    return { ref, configured: false, writable: false, source: 'none', error: '当前组合没有凭据服务（credentials）' }
  }
  try {
    const info = await credentials.describe(ref)
    return {
      ref,
      configured: Boolean(info?.configured),
      source: info?.source,
      writable: Boolean(info?.writable),
      ...(info?.masked ? { masked: info.masked } : {}),
    }
  } catch (error) {
    return { ref, configured: false, writable: false, source: 'none', error: String(error?.message || error) }
  }
}

export async function setKeys(ctx, keys, ref = KEY_REF) {
  const list = parseList(keys)
  if (list.length === 0) throw new Error('至少提供一个 API Key')
  const credentials = credentialsOf(ctx)
  if (!credentials?.set) throw new Error('当前组合没有凭据服务（credentials）')
  await credentials.set(ref, list.join('\n'))
  return describeKey(ctx, ref)
}

export async function clearKeys(ctx, ref = KEY_REF) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.unset) throw new Error('当前组合没有凭据服务（credentials）')
  await credentials.unset(ref)
  return describeKey(ctx, ref)
}

/**
 * One-time migration of the old `.state/keys.json` (gitignored) into DSH
 * credentials. Renames the file to `keys.json.migrated` after a successful
 * import so the secret material no longer lives in a plain file.
 */
export async function migrateLegacyKeys(ctx, { ref = KEY_REF, legacyFile } = {}) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.set) return { migrated: 0, reason: 'no-credentials-service' }
  try {
    const existing = await credentials.resolve(ref)
    if (existing?.value) return { migrated: 0, reason: 'already-configured' }
  } catch {}
  let raw
  try {
    raw = await readFile(legacyFile, 'utf8')
  } catch (error) {
    if (error?.code === 'ENOENT') return { migrated: 0, reason: 'no-legacy-file' }
    return { migrated: 0, reason: `read-failed: ${error?.message || error}` }
  }
  let parsed
  try {
    parsed = JSON.parse(raw.replace(/^\uFEFF/, ''))
  } catch {
    return { migrated: 0, reason: 'invalid-legacy-json' }
  }
  const keys = parseList(parsed?.apiKeys ?? parsed?.keys ?? parsed)
  if (keys.length === 0) return { migrated: 0, reason: 'empty-legacy-file' }
  await credentials.set(ref, keys.join('\n'))
  try {
    await rename(legacyFile, `${legacyFile}.migrated`)
  } catch {}
  return { migrated: keys.length, reason: 'ok' }
}

export { parseList }
