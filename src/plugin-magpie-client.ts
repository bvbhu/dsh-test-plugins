/**
 * vault 实现的 magpie client 工厂（2026-12-26，trae 社区插件续期落库）。
 *
 * 为什么单独成文件：setup.ts 是装配层（几十项依赖），把「client.auth.set →
 * vault.rotate」这段接线埋在里面就没法单测。抽成只依赖 vault 的小工厂，
 * setup.ts 一行调用，测试用内存库直接验。
 *
 * 契约（magpie，host.js:2107-2144 + trae 社区包 vendor/index.mjs:5559-5585）：
 *   client.auth.get({ path: { id } }) → 该 provider 的 auth body（首行）；
 *   client.auth.set({ path: { id }, body }) → 按 body 的 uid/accountId 匹配行，
 *     把续期结果（access/refresh/expires/设备身份）写回 credential 行。
 *
 * ⚠️ 多账号匹配不能按 rows[0]：续期 A 写到 B 的行会串号，把 B 的
 * refresh token 覆盖成 A 的（上游作废）。uid 是账号级稳定键。
 */

import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import {
  authRowUsernameOf,
  magpieAuthBodyOf,
  magpieAuthUpdateOf,
  type CredentialRowLike,
  type MagpieClient,
} from "@as-one/core/src/plugin-protocol/magpie-client.js";

/**
 * 造一份 magpie 契约的 client：get/set 都落到 vault。
 *
 * provider 取调用的 `path.id`（magpie 语义：path.id 即 provider id）；
 * set 的账号匹配见 {@link authRowUsernameOf}，匹配不到按 magpie「set 即建」
 * 语义建行（仅当 body 带了 access；空行会堵调度，宁可不建）。
 */
export function createMagpieClientOf(vault: CredentialVault): () => MagpieClient {
  return () => ({
    auth: {
      async get(call) {
        const provider = String(call?.path?.id ?? "").trim();
        if (provider === "") return null;
        const rows = await vault.list(provider).catch(() => []);
        const first = rows[0];
        if (first === undefined) return null;
        const row = await vault.get(provider, first.username).catch(() => null);
        return row ? magpieAuthBodyOf(row) : null;
      },
      async set(call) {
        const provider = String(call?.path?.id ?? "").trim();
        if (provider === "") return;
        const rows = (await vault.list(provider).catch(() => [])) as CredentialRowLike[];
        const update = magpieAuthUpdateOf(call?.body);
        let username = authRowUsernameOf(rows, call?.body);
        if (username === undefined) {
          const b = (call?.body ?? {}) as Record<string, unknown>;
          const guess =
            typeof b["accountId"] === "string" && b["accountId"] !== ""
              ? b["accountId"]
              : typeof b["uid"] === "string" && b["uid"] !== ""
                ? b["uid"]
                : undefined;
          username = guess ?? rows[0]?.username ?? provider;
          if (update.secret === undefined && rows.length === 0) return;
        }
        if (rows.length === 0) {
          await vault.put({
            provider,
            username,
            secret: update.secret ?? null,
            refreshSecret: update.refreshSecret ?? null,
            expiresAt: update.expiresAt ?? null,
            raw: update.rawPatch,
          });
          return;
        }
        // rotate 抛错（行在 list 与 rotate 之间被删）冒到插件的 saveRenewal
        // catch —— 社区包据此进 unsaved 重试，不应在此吞掉。
        await vault.rotate(provider, username, update);
      },
    },
  });
}
