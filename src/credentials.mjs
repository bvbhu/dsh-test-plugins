/**
 * Optional SauceNAO API key.
 *
 * Priority mirrors the rest of DSH: the `SAUCENAO_API_KEY` environment variable
 * wins, otherwise the DSH credential center is asked. No key is a valid state —
 * the anonymous HTML endpoint is used instead.
 */

export const ENV_NAME = 'SAUCENAO_API_KEY'
export const SERVICE = 'saucenao'

export async function resolveSaucenaoKey(ctx) {
  const fromEnv = process.env[ENV_NAME]
  if (typeof fromEnv === 'string' && fromEnv.trim()) {
    return { value: fromEnv.trim(), source: 'env', env: ENV_NAME, canStore: false }
  }
  const credentials = ctx?.get?.('credentials')
  if (!credentials?.resolve) return { value: '', source: 'none', env: ENV_NAME, canStore: false }
  try {
    const resolved = await credentials.resolve(ENV_NAME)
    if (resolved?.value) return { value: String(resolved.value), source: 'credentials', env: ENV_NAME, canStore: true }
    return { value: '', source: 'none', env: ENV_NAME, canStore: true }
  } catch (error) {
    return { value: '', source: 'none', env: ENV_NAME, canStore: true, error: String(error?.message || error) }
  }
}

export async function keyStatus(ctx) {
  const resolved = await resolveSaucenaoKey(ctx)
  return {
    configured: Boolean(resolved.value),
    source: resolved.source,
    env: ENV_NAME,
    envSet: resolved.source === 'env',
    canStore: resolved.canStore,
    ...(resolved.error ? { error: resolved.error } : {}),
  }
}

export async function setKey(ctx, value) {
  if (typeof value !== 'string' || !value.trim()) throw new Error('value 不能为空')
  if (process.env[ENV_NAME]) throw new Error(`环境变量 ${ENV_NAME} 已设置，按优先级不会再写入凭据中心`)
  const credentials = ctx?.get?.('credentials')
  if (!credentials?.set) throw new Error('当前组合没有凭据服务（ctx.credentials）')
  await credentials.set(ENV_NAME, value.trim())
  return { ok: true, ...(await keyStatus(ctx)) }
}

export async function clearKey(ctx) {
  const credentials = ctx?.get?.('credentials')
  if (!credentials?.unset) throw new Error('当前组合没有凭据服务（ctx.credentials）')
  await credentials.unset(ENV_NAME)
  return { ok: true, ...(await keyStatus(ctx)) }
}
