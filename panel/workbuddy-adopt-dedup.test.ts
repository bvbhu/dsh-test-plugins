/**
 * WorkBuddy 同账号去重（2026-12-15 用户报「重复导入了客户端的账号」）。
 *
 * ## 事故形态
 *
 * 库里同一个上游账号占了两行：
 *   - `workbuddy/1118`     raw.source=workbuddy-desktop-auth（**没有 uid** —— 当时的
 *     桌面端发现阶段不产出身份字段，adopt 后 raw_json 里自然也没有）；
 *   - `workbuddy/workbuddy` raw.source=workbuddy-qr-login（**有** uid=d6daadce…、
 *     uin=330134472138）。
 * 两条 access token 的 JWT `sub` **完全相同** —— 同一个账号，两个座位。
 *
 * ## 根因（两层）
 *
 * 1. 桌面端发现不产出 uid ⇒ adopt 写进 raw 的没有身份 ⇒ 之后扫码登录
 *    （`accountKeyOf` 按 raw.uid 判重）认不出是同一账号 ⇒ 新开座位 `workbuddy`
 *    （accountKeyOf 的「第一账号 = providerId」规则）。
 *    —— 已在 `core/connectors/workbuddy-at-rest.ts` 修（发现阶段产出 uid/uin）。
 * 2. adopt 按 **username** 合并：即使发现阶段带了 uid，库里已有同 uid 的行
 *    （如扫码登录那条）也会被当成不同账号再开一座。
 *    —— 在 `panel/channels-methods.ts` 的 adoptChannelAccount 修（同 uid/uin
 *    ⇒ 复用已有座位）。
 *
 * 本文件钉第 2 层；第 1 层在 `workbuddy-at-rest.test.ts`。
 *
 * 纪律：零网络（workbuddy 自检探针 vi.mock），假 vault 记录写入。
 */
import { describe, expect, it, vi } from "vitest";

vi.mock("@as-one/core/src/connectors/workbuddy-selfcheck.js", async (importOriginal) => ({
  ...(await importOriginal<Record<string, unknown>>()),
  probeWorkbuddyAccount: async () => ({ verdict: "ok", message: "" }),
}));

import type { PanelContext } from "./context.js";
import { createChannelsDomain } from "./channels.js";

type VaultCredential = {
  provider?: string;
  username: string;
  raw?: Record<string, unknown>;
};

function makeFixture(rows: VaultCredential[]) {
  const writes: Array<{ username: string; raw?: Record<string, unknown> }> = [];
  const secrets = new Map(rows.map((r) => [r.username, "old-secret"]));
  const ctx = {
    db: {
      setting: { get: () => null, set: () => undefined },
      provider: { get: () => undefined, update: () => undefined },
      credential: { list: () => rows },
      realModel: { list: () => [], get: () => undefined, update: () => undefined },
    },
    registry: {
      getProvider: () => ({ protocol: "plugin", baseUrl: null }),
      listProviders: () => [],
      getAccount: () => null,
      listAccounts: () => [],
    },
    isChannelEnabled: () => true,
    secretPresence: new Map<string, boolean>(),
    vault: {
      list: async () => rows,
      secret: async (_p: string, u: string) => secrets.get(u) ?? null,
      get: async (_p: string, u: string) => rows.find((r) => r.username === u) ?? null,
      put: async (input: { username: string; raw?: Record<string, unknown> }) => {
        writes.push({ username: input.username, raw: input.raw });
      },
    },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
  } as unknown as PanelContext;
  const domain = createChannelsDomain(ctx, {
    realModelMap: () => new Map(),
    modelViewOf: () => undefined,
    stripMemberFromLogicalModels: () => 0,
  });
  return { domain, writes };
}

describe("adoptChannelAccount 同账号去重（2026-12-15 重复导入事故）", () => {
  it("同 uid（扫码登录已开座位）→ 复用已有座位，不再新开", async () => {
    // 库里已有扫码登录开的座位 `workbuddy`（raw 带 uid —— 插件登录落库时写入）。
    const { domain, writes } = makeFixture([
      { username: "workbuddy", raw: { source: "workbuddy-qr-login", uid: "d6daadce-uid", uin: "330134472138" } },
      { username: "石英的石英块", raw: { source: "workbuddy-desktop-auth", uid: "5a09260b-uid" } },
    ]);
    // 桌面端发现同一个账号（uid 相同），nickname 是 `167****1118` ——
    // 修复前：按 username 合并 ⇒ 开出第三行 `workbuddy/167****1118`。
    const res = await domain.methods.adoptChannelAccount(
      "workbuddy",
      "167****1118",
      "desktop-token",
      "cn",
      { source: "workbuddy-desktop-auth", uid: "d6daadce-uid", uin: "330134472138" },
    );
    expect(res.ok).toBe(true);
    // ⚠️ 写进的是**已有座位** `workbuddy`（同 uid ⇒ 同账号），不是 167****1118。
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("workbuddy");
    // 身份字段照写（uid/uin 进 raw，之后任何一条判重路径都能认出同一账号）。
    expect(writes[0]!.raw?.uid).toBe("d6daadce-uid");
    expect(writes[0]!.raw?.uin).toBe("330134472138");
  });

  it("同 uin 但 raw 只有 uin（没有 uid）→ 也复用（身份兜底链）", async () => {
    // 老客户端版本只给 uin 不给 uid —— 身份判重必须两条都认。
    const { domain, writes } = makeFixture([
      { username: "qr-seat", raw: { source: "workbuddy-qr-login", uin: "330134472138" } },
    ]);
    const res = await domain.methods.adoptChannelAccount(
      "workbuddy",
      "desktop-nick",
      "desktop-token",
      "cn",
      { source: "workbuddy-desktop-auth", uin: "330134472138" },
    );
    expect(res.ok).toBe(true);
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("qr-seat");
  });

  it("不同账号（uid 不同）→ 各开各的座位（不误并）", async () => {
    const { domain, writes } = makeFixture([
      { username: "workbuddy", raw: { source: "workbuddy-qr-login", uid: "d6daadce-uid" } },
    ]);
    // 另一个账号（石英的石英块，uid 不同）。
    const res = await domain.methods.adoptChannelAccount(
      "workbuddy",
      "石英的石英块",
      "desktop-token-2",
      "cn",
      { source: "workbuddy-desktop-auth", uid: "5a09260b-uid" },
    );
    expect(res.ok).toBe(true);
    // ⚠️ uid 不同 ⇒ **不是**同一账号 ⇒ 按调用方给的名字开新座位。
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("石英的石英块");
  });

  it("库里行没有任何身份字段（历史脏数据）→ 按 username 合并（向后兼容）", async () => {
    // 存量行（修复前采纳的）raw 里没有 uid/uin —— 判不出身份就按原逻辑走
    // username；绝不拿「没有数据」当「相同」。清理存量交给用户确认后的脚本。
    const { domain, writes } = makeFixture([
      { username: "1118", raw: { source: "workbuddy-desktop-auth" } },
    ]);
    const res = await domain.methods.adoptChannelAccount(
      "workbuddy",
      "1118",
      "desktop-token",
      "cn",
      { source: "workbuddy-desktop-auth", uid: "d6daadce-uid" },
    );
    expect(res.ok).toBe(true);
    // 没身份可比 → username 相同 → 合并进 `1118`（并顺带把 uid 补进去）。
    expect(writes).toHaveLength(1);
    expect(writes[0]!.username).toBe("1118");
    expect(writes[0]!.raw?.uid).toBe("d6daadce-uid");
  });
});
