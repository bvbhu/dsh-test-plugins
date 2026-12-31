/**
 * Thin wrapper over the DSH credential service (`ctx.credentials`).
 *
 * A reference name is the environment-variable name, e.g. `ANYSEARCH_API_KEY`.
 * Resolution order everywhere in this plugin: DSH credential center -> an
 * explicit value from the settings page / config -> `process.env[ref]`.
 */

export const KEY_REFS = {
  anysearch: 'ANYSEARCH_API_KEY',
  deepseek: 'DEEPSEEK_API_KEY',
  exa: 'EXA_API_KEY',
  tavily: 'TAVILY_API_KEY',
  serper: 'SERPER_API_KEY',
  firecrawl: 'FIRECRAWL_API_KEY',
  searchapi: 'SEARCHAPI_API_KEY',
  keenable: 'KEENABLE_API_KEY',
  parallel: 'PARALLEL_API_KEY',
  saucenao: 'SAUCENAO_API_KEY',
  sensenova: 'SENSENOVA_DECISION_API_KEY',
  typesafe: 'TYPESAFE_API_KEY',
  aliyun: 'DASHSCOPE_API_KEY',
}

export function credentialsOf(ctx) {
  try {
    return ctx?.get?.('credentials') ?? ctx?.credentials ?? undefined
  } catch {
    return undefined
  }
}

/** Resolve one credential reference to its value, or '' when unconfigured. */
export async function resolveKey(ctx, ref, env = process.env) {
  const name = String(ref || '').trim()
  if (!name) return ''
  const credentials = credentialsOf(ctx)
  if (credentials?.resolve) {
    try {
      const resolved = await credentials.resolve(name)
      if (resolved?.value) return String(resolved.value)
    } catch {
      // A failed credential read falls through to the ambient env fallback.
    }
  }
  return String(env?.[name] || '')
}

/** Split a stored credential into individual keys (newline/comma/space separated). */
export function parseKeyList(value) {
  if (Array.isArray(value)) return value.flatMap(parseKeyList)
  if (typeof value !== 'string') return []
  return value.split(/[\s,;]+/).map((s) => s.trim()).filter(Boolean)
}

/** Resolve one reference into a de-duplicated list of usable keys. */
export async function resolveKeys(ctx, ref, env = process.env) {
  const raw = await resolveKey(ctx, ref, env)
  return [...new Set(parseKeyList(raw))]
}

/** Configuration-surface view: never returns the secret value. */
export async function keyInfo(ctx, ref, env = process.env) {
  const name = String(ref || '').trim()
  const credentials = credentialsOf(ctx)
  if (credentials?.describe) {
    try {
      const info = await credentials.describe(name)
      return {
        ref: name,
        configured: Boolean(info?.configured) || Boolean(env?.[name]),
        source: info?.source || (env?.[name] ? 'env' : 'none'),
        writable: Boolean(info?.writable),
        ...(info?.masked ? { masked: info.masked } : {}),
      }
    } catch (error) {
      return { ref: name, configured: Boolean(env?.[name]), source: env?.[name] ? 'env' : 'none', writable: false, error: String(error?.message || error) }
    }
  }
  return { ref: name, configured: Boolean(env?.[name]), source: env?.[name] ? 'env' : 'none', writable: false }
}

export async function setKey(ctx, ref, value) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.set) throw new Error('当前组合没有凭据服务（credentials）')
  const name = String(ref || '').trim()
  const text = String(value ?? '').trim()
  if (!text) throw new Error('key 不能为空')
  await credentials.set(name, text)
  return keyInfo(ctx, name)
}

export async function unsetKey(ctx, ref) {
  const credentials = credentialsOf(ctx)
  if (!credentials?.unset) throw new Error('当前组合没有凭据服务（credentials）')
  const name = String(ref || '').trim()
  await credentials.unset(name)
  return keyInfo(ctx, name)
}
