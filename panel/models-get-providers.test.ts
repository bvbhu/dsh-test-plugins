/**
 * `getModelProviders` 的「兼容供应商」页收录口径回归。
 *
 * 症状（2026-12-19 用户截图）：已保存的 Anthropic Messages / OpenAI Responses
 * 供应商在「兼容供应商」页看不到。根因是 `getModelProviders` 两处合并列表
 * （registry.listProviders + db.provider.list）都硬编码 `protocol === "openai"`，
 * 于是 anthropic/responses 虽已在 KNOWN_PROTOCOLS 里、能保存，却永不被列出。
 *
 * 这份测试钉两件事：
 *   1. openai / anthropic / responses 三种兼容端点**都入列**；
 *   2. plugin 仍被排除（2026-12-13 用户定案「provider 归插件自己管」），
 *      渠道类协议同样不入列。
 *
 * 不发网络、不碰真实库：registry 与 db 都用内存夹具。
 */
import { describe, expect, it } from "vitest";

import type { PanelContext } from "./context.js";
import { createModelsDomain } from "./models.js";

interface ProviderRow {
  id: string;
  protocol: string;
  base_url: string | null;
  env_prefix: string | null;
}

function harness(input: {
  registry: ProviderRow[];
  db: ProviderRow[];
}): ReturnType<typeof createModelsDomain> {
  const reg = new Map(input.registry.map((p) => [p.id, p]));
  const rows = new Map(input.db.map((p) => [p.id, p]));

  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: {
        get: (id: string) => rows.get(id) ?? undefined,
        insert: () => undefined,
        update: () => undefined,
        list: () => [...rows.values()],
      },
      credential: { list: () => [], get: () => null },
      realModel: { list: () => [], listByProvider: () => [], get: () => null, delete: () => undefined },
      logicalModel: { list: () => [], get: () => null },
    },
    registry: {
      getProvider: (id: string) => reg.get(id) ?? null,
      listProviders: () => [...reg.values()],
      listRealModels: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    isChannelEnabled: () => true,
    secretPresence: new Map<string, boolean>(),
    vault: { list: async () => [], put: async () => true, remove: async () => false, secretsFor: async () => new Map() },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;

  return createModelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
    lastStatsDay: () => null,
    accountsWithKeySync: () => [],
    accountsWithKey: async () => [],
    chAwaitCatalog: async () => ({ provider: "", entries: [], source: "empty", fetched_at: 0 }) as never,
    post: async () => ({ ok: true }) as never,
  } as never);
}

const row = (id: string, protocol: string): ProviderRow => ({
  id,
  protocol,
  base_url: "http://127.0.0.1:9",
  env_prefix: null,
});

describe("getModelProviders：兼容供应商页收录所有兼容 endpoint 协议", () => {
  it("openai / anthropic / responses 三种协议都入列（含 registry 与 db 两路）", async () => {
    const domain = harness({
      // registry 一路给出 openai + anthropic。
      registry: [row("oa-reg", "openai"), row("anth-reg", "anthropic")],
      // db 一路给出 responses（并让 anthropic 在两路都出现，验证去重）。
      db: [row("resp-db", "responses"), row("anth-reg", "anthropic")],
    });

    const out = await domain.methods.getModelProviders();
    const ids = out.map((p) => p.id).sort();
    expect(ids).toEqual(["anth-reg", "oa-reg", "resp-db"]);
  });

  it("plugin provider 不入列（归插件自己管），渠道类协议同样排除", async () => {
    const domain = harness({
      registry: [row("plugin-p", "plugin"), row("trae", "trae")],
      db: [row("oa", "openai"), row("workbuddy", "workbuddy")],
    });

    const out = await domain.methods.getModelProviders();
    expect(out.map((p) => p.id)).toEqual(["oa"]);
  });

  it("仅 anthropic / responses 落库（registry 为空）时依然入列", async () => {
    const domain = harness({
      registry: [],
      db: [row("claude", "anthropic"), row("gpt5", "responses")],
    });

    const out = await domain.methods.getModelProviders();
    expect(out.map((p) => p.id).sort()).toEqual(["claude", "gpt5"]);
  });
});
