/**
 * 渠道卡 `quota_unavailable` 标记（2026-12-23 渠道页缺陷②：不应出现「展开刷新后显示」）。
 *
 * 缺陷：workrally 按定案「放弃插件估算」永不提供额度估算值（remaining/expires 恒
 * null，卡头显示 `-`），但卡头仍提示「展开刷新后显示」——暗示「刷一下就有」，
 * 实际再刷新也不会有值。
 *
 * 修法（展示与能力分离）：`channelOverviewImpl` 对 `DISPLAY_UNTRUSTED_ESTIMATE_PROVIDERS`
 * 里的渠道打 `quota_unavailable: true`，`ChannelsPage` 的 BalanceSummary 据此闭嘴；
 * 普通未采集渠道仍如实提示。collected 判据本身不动。
 *
 * ⚠️ 2026-12-24 修订：codearts 的 remaining 是上游真实值（package_credit_remain），
 * 已放行展示 ⇒ 不再标 quota_unavailable（只有到期是估算不采信，仍显示「-」）。
 */
import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-quota-unavailable-"));
}

function seedPluginProvider(dbPath: string, provider: string): void {
  const db = openDatabase(dbPath);
  if (!db.provider.get(provider)) {
    db.provider.insert({ id: provider, base_url: null, protocol: "plugin", env_prefix: null });
  }
  db.credential.set({
    provider,
    username: "user-1",
    secret: "dummy",
    refresh_secret: null,
    expires_at: null,
    raw_json: null,
  });
  db.close();
}

describe("channelOverview：放弃估算的渠道标 quota_unavailable", () => {
  it("workrally（插件估算全抹）⇒ quota_unavailable: true；codearts（剩余已放行）与其它渠道不标", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedPluginProvider(dbPath, "workrally");

    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    const codearts = ov.cards.find((c) => c.provider === "codearts");
    const workrally = ov.cards.find((c) => c.provider === "workrally");
    const trae = ov.cards.find((c) => c.provider === "trae");

    // ① workrally 积分是估算、永无值 ⇒ 标出来，卡头不再显示「展开刷新后显示」。
    expect(workrally?.quota_unavailable).toBe(true);
    // ② codearts 的 remaining 是上游真实值（2026-12-24 放行展示）⇒ 不标；
    //    未采集时仍如实提示「展开刷新后显示」。
    expect(codearts?.quota_unavailable).toBeUndefined();
    // ③ 普通渠道不标（未采集仍如实提示「展开刷新后显示」）。
    expect(trae?.quota_unavailable).toBeUndefined();

    rt.dispose();
  });
});
