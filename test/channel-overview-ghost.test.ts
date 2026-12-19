/**
 * 渠道页卡头的 ghost 账号行修复(2026-12-19,用户删 `minimax#2` 后面板仍显示)。
 *
 * 根因:`registry.listAccounts` 读的是**静态快照**(core/config/providers.ts 的
 * snapshot.accounts,只在 syncRegistry() 时重投影)。凭据行被**外部**删除(脚本/手工)
 * 后没有任何代码触发 syncRegistry,于是面板一直列出已不存在的账号。
 *
 * 修法:`accountsOfProvider` 以 `vault.list` 的当前真实凭据行做交集;vault 读失败
 * 时退化为原行为(不把面板搞空)。这里钉住两条:
 *   1. 凭据行被外部删除(直接删库行、不触发 syncRegistry)→ channelOverview 不再列出;
 *   2. vault.list 抛错 → 退化为原行为:账号照列、方法不抛。
 *
 * 装配走真实 `createPanelHost`(与 channel-overview-enabled.test.ts 同款),
 * 顺带证明 vault 接线进了 PanelContext。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-channel-overview-ghost-"));
}

function seed(dbPath: string, provider: string, username: string): void {
  const db = openDatabase(dbPath);
  if (!db.provider.get(provider)) {
    db.provider.insert({ id: provider, base_url: "http://127.0.0.1:9", protocol: "openai", env_prefix: null });
  }
  db.credential.set({
    provider,
    username,
    secret: "dummy",
    refresh_secret: null,
    expires_at: null,
    raw_json: null,
  });
  db.close();
}

describe("渠道页卡头:ghost 账号行(凭据被外部删除)", () => {
  it("凭据行被删 → channelOverview 不再列出该账号", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seed(dbPath, "minimax", "minimax");
    seed(dbPath, "minimax", "minimax#2");
    seed(dbPath, "minimax", "minimax#3");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const before = await host.panel.channelOverview();
    const cardBefore = before.cards.find((c) => c.provider === "minimax");
    expect(cardBefore).toBeDefined();
    expect(cardBefore!.accounts.map((a) => a.label)).toEqual(["minimax", "minimax#2", "minimax#3"]);

    // 外部删除(脚本/手工口径):直接删库行,**不**调 syncRegistry —— 正是 ghost 场景。
    rt.db.credential.delete("minimax", "minimax#2");

    const after = await host.panel.channelOverview();
    const cardAfter = after.cards.find((c) => c.provider === "minimax");
    expect(cardAfter).toBeDefined();
    expect(cardAfter!.accounts.map((a) => a.label)).toEqual(["minimax", "minimax#3"]);
    expect(cardAfter!.signedIn).toBe(true);

    rt.dispose();
  });

  it("vault 读抛错 → 退化为原行为(账号照列、方法不抛)", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seed(dbPath, "minimax", "minimax");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    // vault.list 抛错(凭据库读失败的模拟):实例方法直接覆盖,只坏 list 这一个口。
    const originalList = rt.vault.list.bind(rt.vault);
    type VaultList = typeof originalList;
    (rt.vault as unknown as { list: VaultList }).list = async () => {
      throw new Error("vault down");
    };
    try {
      const after = await host.panel.channelOverview(); // 不抛 = 退化成功
      const card = after.cards.find((c) => c.provider === "minimax");
      expect(card).toBeDefined();
      // 退化 = 原行为:registry 快照里的账号照列(宁可留旧行,也不把面板搞空)。
      expect(card!.accounts.map((a) => a.label)).toEqual(["minimax"]);
    } finally {
      (rt.vault as unknown as { list: VaultList }).list = originalList;
      rt.dispose();
    }
  });
});
