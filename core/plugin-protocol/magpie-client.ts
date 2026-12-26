/**
 * magpie 插件 client 通道的 as-one 适配（纯逻辑，零宿主依赖）。
 *
 * ## 为什么需要
 *
 * magpie 插件拿续期/登录结果的通道是工厂第一参的 `client`（OpenCode 契约：
 * `({ client }) => hooks`），插件续期后调 `client.auth.set({ path: { id }, body })`
 * 落库（trae 社区包 vendor/index.mjs:5559-5563 的 save 与 5565-5585 的
 * saveRenewal 都走它）。as-one 的 resolveHooks 只把 `{}` 当 input 传进去，
 * 插件拿不到 client ⇒ 续期只在内存（重启即丢，旧 refresh 已消费 ⇒ 账号
 * 变死号）。本模块把「magpie auth body ↔ as-one credential 行」的映射做成
 * 纯函数，宿主（src/setup.ts）用 vault 实现 client 注入，插件侧零改动。
 *
 * ## 边界
 *
 * 本文件不 import 宿主（无 fs / DB / 网络），只吃已收窄的形状；接线在
 * src/plugin-host.ts（注入 options.client）与 src/setup.ts（vault 实现）。
 */

// ---------------------------------------------------------------------------
// 类型
// ---------------------------------------------------------------------------

/** magpie client.auth.get/set 的调用形状（path.id = provider id）。 */
export interface MagpieClientAuthCall {
  path: { id: string };
  body?: unknown;
}

export interface MagpieClientAuth {
  get(call: MagpieClientAuthCall): Promise<unknown>;
  set(call: MagpieClientAuthCall): Promise<unknown>;
}

/** magpie client 的最小形状（app.log 是社区包的错误留痕，可缺）。 */
export interface MagpieClient {
  auth?: MagpieClientAuth;
  app?: { log?: (call: unknown) => unknown };
}

/** credential 行最小投影（对齐 vault.get 的 Credential，只取映射用字段）。 */
export interface CredentialRowLike {
  provider: string;
  username: string;
  secret: string | null;
  refreshSecret: string | null;
  expiresAt: number | null;
  raw: Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// magpie auth body → vault.rotate 的 update
// ---------------------------------------------------------------------------

/** 随续期一起落 raw 的字段：accountFromRow 从 raw 展开 deviceId/uid/…。 */
const RAW_FIELDS = [
  "uid",
  "accountId",
  "deviceId",
  "machineId",
  "devicePublicKey",
  "devicePrivateKey",
  "clientId",
  "region",
  "api",
  "host",
  "authHost",
  "account",
  "consoleChat",
  "refreshExpiresAt",
  "refreshLead",
  "refreshEndSettled",
] as const;

/**
 * magpie `client.auth.set` 的 body → `vault.rotate` 的 update（纯映射）。
 *
 * 映射依据（trae 社区包 toAuth，vendor/index.mjs:674-709）：
 * - `access` → secret（Cloud-IDE-JWT，桶里只存这一个）；
 * - `refresh` → refreshSecret（上游轮换时必须一起写回，否则下次刷新必挂）；
 * - `expires` 是**毫秒**（magpie 契约），vault 契约是**秒**（credential.expires_at）；
 * - 设备/身份字段（deviceId/uid/devicePrivateKey…）随续期一起走 ——
 *   `accountFromRow`（src/plugin-host.ts:261-277）从 raw 展开它们，
 *   不写回则续期后账号快照丢设备身份，签名/签到立刻失效。
 * - 空串/undefined 一律不覆盖（rotate 的 `undefined` = 保留原值语义）。
 */
export function magpieAuthUpdateOf(body: unknown): {
  secret?: string;
  refreshSecret?: string;
  expiresAt?: number;
  rawPatch: Record<string, unknown>;
} {
  const b = (body ?? {}) as Record<string, unknown>;
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v : undefined;
  const num = (v: unknown): number | undefined =>
    typeof v === "number" && Number.isFinite(v) ? v : undefined;

  const update: {
    secret?: string;
    refreshSecret?: string;
    expiresAt?: number;
    rawPatch: Record<string, unknown>;
  } = { rawPatch: {} };

  const access = str(b["access"]);
  if (access !== undefined) update.secret = access;

  const refresh = str(b["refresh"]);
  if (refresh !== undefined) update.refreshSecret = refresh;

  const expiresMs = num(b["expires"]);
  if (expiresMs !== undefined && expiresMs > 0) {
    // 毫秒（> 1e12）vs 秒：与 core 其它口径一致按量级判定，不猜字段名。
    update.expiresAt = Math.floor(expiresMs > 1e12 ? expiresMs / 1000 : expiresMs);
  }

  const rawPatch: Record<string, unknown> = {};
  for (const key of RAW_FIELDS) {
    const v = b[key];
    if (v === undefined || v === null || v === "") continue;
    if (typeof v === "string" || typeof v === "number" || typeof v === "boolean") {
      rawPatch[key] = v;
    } else if (typeof v === "object") {
      rawPatch[key] = v;
    }
  }
  update.rawPatch = rawPatch;
  return update;
}

// ---------------------------------------------------------------------------
// credential 行 → magpie auth body（client.auth.get 的返回形状）
// ---------------------------------------------------------------------------

/**
 * credential 行 → magpie auth body（`client.auth.get` 的返回，对齐 toAuth
 * 的字段名，让插件 fromAuth() 直读）。as-one 一 provider 多行，get 回第一条
 * （magpie 单 auth 语义的最近似；trae 社区包当前版本不消费 get，留给以后）。
 */
export function magpieAuthBodyOf(row: CredentialRowLike): Record<string, unknown> {
  const raw = row.raw ?? {};
  const str = (v: unknown): string | undefined =>
    typeof v === "string" && v.trim() !== "" ? v : undefined;
  const out: Record<string, unknown> = {
    type: row.refreshSecret ? "oauth" : "api",
  };
  if (row.secret) out["access"] = row.secret;
  if (row.refreshSecret) out["refresh"] = row.refreshSecret;
  if (row.expiresAt) out["expires"] = row.expiresAt * 1000; // 秒 → 毫秒（magpie 契约）
  for (const key of RAW_FIELDS) {
    const v = raw[key];
    if (v === undefined || v === null || v === "") continue;
    out[key] = v;
  }
  return out;
}

// ---------------------------------------------------------------------------
// body → 该写哪一行（多账号匹配）
// ---------------------------------------------------------------------------

/**
 * 从 body 的身份字段（uid / accountId）匹配出该写哪一行凭据。
 *
 * 为什么不能按 rows[0]：多账号下续期 A 后写到 B 的行 ⇒ 串号（另一个账号的
 * refresh token 被覆盖成 A 的，上游作废）。uid 是账号级稳定键（登录落库时
 * 写 raw.uid）；accountId 兼容旧行（有的行 username 即 accountId）。
 * 匹配不到 → undefined（调用方按 magpie 语义建行或报错，不猜）。
 */
export function authRowUsernameOf(
  rows: readonly CredentialRowLike[],
  body: unknown,
): string | undefined {
  const b = (body ?? {}) as Record<string, unknown>;
  const uid = typeof b["uid"] === "string" ? b["uid"].trim() : "";
  if (uid !== "") {
    const hit = rows.find((r) => r.raw?.uid === uid);
    if (hit) return hit.username;
  }
  const accountId = typeof b["accountId"] === "string" ? b["accountId"].trim() : "";
  if (accountId !== "") {
    const hit = rows.find((r) => r.raw?.accountId === accountId || r.username === accountId);
    if (hit) return hit.username;
  }
  return undefined;
}
