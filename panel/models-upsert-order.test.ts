/**
 * `upsertModelProvider` 的**重投影 → 密钥在场刷新**顺序回归。
 *
 * 症状（用户 2026-12-12）：新建一个兼容供应商（OpenAI 协议 + key）后，
 * **第一次调用必然「未知模型 404」**，再保存一次才恢复正常。
 *
 * 根因：旧实现把刷新密钥在场表放在 `ctx.syncRegistry()` **之前**，并且遍历
 * `ctx.registry.listAccounts(pid)`。对新建 provider，那一刻注册表里还没有它的
 * 账号（重投影没发生）→ 循环一次不进 → `secretPresence` 里一条都没写 →
 * 该 provider 的端点全被当成「无密钥」过滤掉。
 *
 * 这份测试**刻意做成时序敏感**：夹具里的 registry 只在 `syncRegistry()`
 * 之后才"看得见"新账号，所以顺序反了必挂。
 *
 * 不发网络、不碰真实库：`vault` 就是一个内存 Map。
 */
import { describe, expect, it } from "vitest";

import type { PanelContext } from "./context.js";
import { createModelsDomain } from "./models.js";

interface Harness {
  ctx: PanelContext;
  domain: ReturnType<typeof createModelsDomain>;
  /** 模拟注册表里「能看见的账号」：syncRegistry 才把它们搬进去。 */
  visibleAccounts: Set<string>;
  posts: Array<{ method: string; args: unknown[] }>;
}

function harness(): Harness {
  const providers = new Map<string, { id: string; protocol: string; base_url: string | null; env_prefix: string | null }>();
  /** 库里的凭据（真源），`visibleAccounts` 是注册表投影。 */
  const creds = new Map<string, string[]>();
  const visibleAccounts = new Set<string>();
  const posts: Array<{ method: string; args: unknown[] }> = [];

  const vault = {
    async list(pid: string) {
      return (creds.get(pid) ?? []).map((u) => ({ username: u, raw: {} }));
    },
    async put(input: { provider: string; username: string; secret: string }) {
      const list = creds.get(input.provider) ?? [];
      if (!list.includes(input.username)) list.push(input.username);
      creds.set(input.provider, list);
      return true;
    },
    async remove(pid: string, username: string) {
      const list = creds.get(pid) ?? [];
      const i = list.indexOf(username);
      if (i < 0) return false;
      list.splice(i, 1);
      creds.set(pid, list);
      visibleAccounts.delete(`${pid}/${username}`);
      return true;
    },
    async secretsFor(pid: string) {
      const m = new Map<string, string>();
      for (const u of creds.get(pid) ?? []) m.set(u, "secret");
      return m;
    },
  };

  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: {
        get: (id: string) => providers.get(id) ?? undefined,
        insert: (row: { id: string; protocol: string; base_url: string | null; env_prefix?: string | null }) => {
          providers.set(row.id, { ...row, env_prefix: row.env_prefix ?? null });
        },
        update: (row: { id: string; protocol: string; base_url: string | null; env_prefix?: string | null }) => {
          providers.set(row.id, { ...row, env_prefix: row.env_prefix ?? null });
        },
        list: () => [...providers.values()],
      },
      credential: { list: () => [], get: () => null },
      realModel: { list: () => [], listByProvider: () => [], get: () => null, delete: () => undefined },
      logicalModel: { list: () => [], get: () => null },
    },
    registry: {
      getProvider: () => null,
      listProviders: () => [],
      getAccount: () => null,
      // ⚠️ 只看投影集合 —— 没 syncRegistry 过的新账号这里看不见。
      listAccounts: (pid: string) =>
        [...visibleAccounts]
          .filter((ref) => ref.startsWith(`${pid}/`))
          .map((ref) => ({ credentialRef: ref })),
    },
    isChannelEnabled: () => true,
    secretPresence: new Map<string, boolean>(),
    vault,
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => {
      // 重投影：把库里所有凭据搬进"注册表可见"集合。
      for (const [pid, list] of creds) for (const u of list) visibleAccounts.add(`${pid}/${u}`);
    },
  } as unknown as PanelContext;

  const domain = createModelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
    lastStatsDay: () => null,
    accountsWithKeySync: () => [],
    accountsWithKey: async () => [],
    chAwaitCatalog: async () => ({ provider: "", entries: [], source: "empty", fetched_at: 0 }) as never,
    post: async (method: string, ...args: unknown[]) => {
      posts.push({ method, args });
      return { ok: true } as never;
    },
  } as never);

  return { ctx, domain, visibleAccounts, posts };
}

describe("upsertModelProvider：新建供应商后密钥在场必须立刻正确", () => {
  it("新建 + 带 key → secretPresence 里当场就有这一条（不是等「再存一次」才正确）", async () => {
    const { ctx, domain } = harness();
    const res = await domain.methods.upsertModelProvider(
      "acme",
      "http://127.0.0.1:9",
      "openai",
      "ACME_API_KEY",
      ["sk-test-1"],
    );
    expect(res.ok).toBe(true);
    // 这正是「首次调用 404」的根因所在：顺序反了这里就是 undefined。
    expect(ctx.secretPresence.get("acme/acme-0")).toBe(true);
  });

  it("不带 keys 的纯元数据更新不得清空已有在场记录", async () => {
    const { ctx, domain } = harness();
    await domain.methods.upsertModelProvider("acme", "http://127.0.0.1:9", "openai", "ACME_API_KEY", ["sk-test-1"]);
    expect(ctx.secretPresence.get("acme/acme-0")).toBe(true);
    // 第二次只改 base_url（keys 传 null = 不动凭据池）
    const res = await domain.methods.upsertModelProvider("acme", "http://127.0.0.1:9/v1", "openai", undefined, null);
    expect(res.ok).toBe(true);
    expect(ctx.secretPresence.get("acme/acme-0")).toBe(true);
  });
});
