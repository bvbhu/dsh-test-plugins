/**
 * 2026-12-10 事故回归:trae 自动采纳按「昵称」回退匹配,覆盖了同名不同
 * user_id 的账号 —— 旧凭据被冲掉、refresh 也 401,不可恢复。
 *
 * 覆盖任务卡 `docs/trae-adopt-uid-collision-task.md` 的四场景:
 * ①同名不同号 → 不写库 + 明确提示;②同 user_id → 正常覆盖;
 * ③库里无 rawUid 的历史行 → 按昵称兼容;④adoptChannelAccount 身份占用保护
 * （显式 overwrite 才放行）。
 *
 * 测试不连真实网络:vi.mock 替换发现函数/计费探针,走真实匹配与写库桩。
 */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";

const NOW_MS = 1_800_000_000_000;
const TOKEN_A =
  "header." + Buffer.from(JSON.stringify({ data: { source: "refresh_token" } })).toString("base64url") + ".sig";
const TOKEN_B =
  "header." + Buffer.from(JSON.stringify({ data: { source: "refresh_token" } })).toString("base64url") + ".sigB";

interface Discovered {
  username: string;
  user_id?: string;
  token: string;
  extra?: Record<string, unknown>;
}
type VaultCredential = { username: string; raw?: Record<string, unknown> };

/** 由各用例写入,vi.mock 的工厂读取(vi.mock 提升后不能引用外部普通变量)。 */
const state = vi.hoisted(() => ({ found: [] as Discovered[], probeOk: true }));

vi.mock("@as-one/core/src/connectors/discover.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  discoverTraeAccounts: () => state.found,
}));
vi.mock("@as-one/core/src/collector/quota.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probe_trae_quota: async () => {
    if (!state.probeOk) throw new Error("HTTP 401 code 1001");
    return { ok: true };
  },
}));

import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

function makeCtx(rows: VaultCredential[]) {
  const writes: Array<{ username: string; token: string; raw?: Record<string, unknown> }> = [];
  const secrets = new Map(rows.map((r) => [r.username, "old-secret"]));
  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined, update: () => undefined },
      credential: { list: () => rows },
      realModel: { list: () => [], get: () => undefined, update: () => undefined },
    },
    registry: {
      getProvider: () => ({ provider: "trae", protocol: "trae", baseUrl: "http://127.0.0.1:9" }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    isChannelEnabled: () => true,
    secretPresence: new Map<string, boolean>(),
    vault: {
      list: async () => rows,
      secret: async (_provider: string, username: string) => secrets.get(username) ?? null,
      put: async (input: { username: string; secret: string; raw?: Record<string, unknown> }) => {
        writes.push({ username: input.username, token: input.secret, raw: input.raw });
      },
    },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
  return { ctx, writes };
}

function makeDomain(ctx: PanelContext) {
  return createChannelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });
}

describe("autoAdoptTrae 身份优先匹配（2026-12-10 同名不同号事故）", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW_MS);
    state.found = [];
    state.probeOk = true;
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it("①同名不同 user_id → 不写库,提示含「同名不同号」", async () => {
    const { ctx, writes } = makeCtx([{ username: "bvbhu", raw: { user_id: "A" } }]);
    state.found = [{ username: "bvbhu", user_id: "B", token: TOKEN_B }];
    const page = await makeDomain(ctx).methods.getProviderPage("trae");
    expect(writes).toHaveLength(0);
    expect(page.message).toContain("同名不同号");
  });

  it("②同 user_id、token 更新 → 正常采纳覆盖", async () => {
    const { ctx, writes } = makeCtx([{ username: "bvbhu", raw: { user_id: "A" } }]);
    state.found = [{ username: "bvbhu", user_id: "A", token: TOKEN_A }];
    await makeDomain(ctx).methods.getProviderPage("trae");
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("bvbhu");
    expect(writes[0]!.token).toBe(TOKEN_A);
  });

  it("③库里无 rawUid 的历史行 + 昵称相同 → 向后兼容按昵称匹配", async () => {
    const { ctx, writes } = makeCtx([{ username: "bvbhu", raw: { source: "legacy" } }]);
    state.found = [{ username: "bvbhu", user_id: "B", token: TOKEN_B }];
    await makeDomain(ctx).methods.getProviderPage("trae");
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("bvbhu");
  });

  it("④adoptChannelAccount:同名不同 user_id → ok:false；显式 overwrite 才放行", async () => {
    const { ctx, writes } = makeCtx([{ username: "bvbhu", raw: { user_id: "A" } }]);
    const methods = makeDomain(ctx).methods;
    // pid 非 trae 避开 autoAdoptTrae,只测 adopt 门禁(workbuddy 会打自检,用未知 pid "demo")。
    // demo 不触发 workbuddy probe,直接走写库。
    const extra = { user_id: "B" };
    const blocked = await methods.adoptChannelAccount("demo", "bvbhu", "new-token", undefined, extra);
    expect(blocked.ok).toBe(false);
    expect(String(blocked.message)).toContain("user_id 不同");
    expect(writes).toHaveLength(0);
    // 显式 overwrite:true 才放行(2026-12-10 事故保护)。
    const forced = await methods.adoptChannelAccount("demo", "bvbhu", "new-token", undefined, extra, true);
    expect(forced.ok).toBe(true);
    expect(writes).toHaveLength(1);
  });
});
