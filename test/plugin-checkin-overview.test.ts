/**
 * 插件渠道签到总览 / 全部签到（2026-12-23 用户报「workbuddy-ai 签到未接通」）。
 *
 * 缺陷根因：`checkinOverviewImpl` / `checkinAll` 只遍历 `CHECKIN_PROVIDERS`
 * （trae/workbuddy/minimax/codearts/astudio），插件渠道 id 运行期才知道，
 * 于是既不在「每日签到」概览里出一行，「全部签到」也不覆盖它。
 *
 * 修法复用现有能力判定：`checkinOverviewImpl` 走 `pluginCheckinRowOf`，
 * `checkinAll` 走 `inCheckinScope`（`pluginBound` 分支），不另写一套判据。
 *
 * 纪律：零网络 —— 用真实 temp DB + `setupAsOne` + `createPanelHost`，
 * 再注入本地假 `pluginAuth` / `pluginChannelOf` 桩（与 panel-channels-plugin-dispatch.test.ts
 * 同款），不加载真实插件、不碰 4000 端口。
 */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";
import { invalidateCheckinCache } from "../panel/checkin-cache.js";
import type { PanelContext } from "../panel/context.js";

interface HostWithCtx {
  panel: ReturnType<typeof createPanelHost>["panel"];
  ctx: PanelContext;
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

/** 造一个带假插件签到钩子的宿主（auth.checkin 全部走内存）。 */
async function makeHost(options: {
  provider: string;
  supported?: boolean;
  outcome?: "claimed" | "done" | "ineligible" | "failed";
  /** 只读状态（claim=false）的返回；不传则按「未签」造。 */
  statusOutcome?: "claimed" | "done" | "ineligible" | "failed";
}): Promise<HostWithCtx & { pluginCheckin: ReturnType<typeof vi.fn> }> {
  const dbPath = join(mkdtempSync(join(tmpdir(), "as-one-plugin-checkin-")), "as-one.db");
  seedPluginProvider(dbPath, options.provider);
  const rt = await setupAsOne({ dbPath, env: {} });
  const host = createPanelHost(rt, { gatewayPort: 4000 });
  const ctx = (host as unknown as { ctx: PanelContext }).ctx;
  const pluginCheckin = vi.fn(async (_providerId: string, claim: boolean, _account?: string) => {
    if (options.supported === false) return { ok: true, supported: false };
    if (claim) {
      return {
        ok: true,
        outcome: options.outcome ?? "claimed",
        credit: 75,
        message: "签到成功",
      };
    }
    const status = options.statusOutcome ?? "ineligible";
    return {
      ok: true,
      outcome: status,
      credit: status === "claimed" || status === "done" ? 75 : null,
      message: status === "done" ? "今日已签" : "今日可领 75",
    };
  });
  // 宿主注入的两处窄槽：与 src/setup.ts 的 pluginChannelOf / rt.pluginAuth 同形。
  ctx.pluginChannelOf = (pid: string) =>
    pid === options.provider
      ? { channel: pid, pluginProvider: options.provider, vendor: options.provider, via: "direct" }
      : undefined;
  ctx.pluginAuth = {
    ...(ctx.pluginAuth ?? ({} as NonNullable<PanelContext["pluginAuth"]>)),
    pluginCheckin,
  } as NonNullable<PanelContext["pluginAuth"]>;
  return { panel: host.panel, ctx, pluginCheckin };
}

beforeEach(() => invalidateCheckinCache());
afterEach(() => invalidateCheckinCache());

describe("checkinOverview / checkinAll 覆盖插件渠道", () => {
  it("checkinOverview 对 workbuddy-ai 出一行（走 pluginCheckinRowOf，逐账号）", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy-ai" });
    try {
      const ov = await panel.checkinOverview();
      const row = ov.channels.find((c) => c.provider === "workbuddy-ai");
      expect(row).toBeDefined();
      expect(row).toMatchObject({
        provider: "workbuddy-ai",
        supported: true,
        accounts: 1,
        countExact: true,
        pending: 1,
        checkedIn: 0,
      });
      // 逐账号查（claim=false，带 username），与渠道页明细共用 aggregatePluginCheckinOf。
      expect(pluginCheckin).toHaveBeenCalledWith("workbuddy-ai", false, "user-1");
      expect(ctx.pluginAuth?.pluginCheckin).toBe(pluginCheckin);
    } finally {
      ctx.db.close();
    }
  });

  it("checkinAll 对插件渠道真的调 pluginCheckin(claim=true)", async () => {
    // 真签到后概览重读：claim=false 也回 claimed（与真实插件的幂等语义一致）。
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy-ai", statusOutcome: "claimed" });
    try {
      const r = await panel.checkinAll(true);
      expect(r.ok).toBe(true);
      expect(r.message).toBe("");
      expect(pluginCheckin).toHaveBeenCalledWith("workbuddy-ai", true, "user-1");
      expect(r.channels.find((c) => c.provider === "workbuddy-ai")).toMatchObject({
        checkedIn: 1,
        pending: 0,
        dailyCredit: 75,
      });
    } finally {
      ctx.db.close();
    }
  });

  it("插件没有 auth.checkin 钩子 → 概览不出行、全部签到不摆失败行（能力缺失 ≠ 失败）", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workrally", supported: false });
    try {
      const ov = await panel.checkinOverview();
      expect(ov.channels.find((c) => c.provider === "workrally")).toBeUndefined();

      const r = await panel.checkinAll(true);
      expect(r.message).not.toContain("workrally");
      expect(r.message).not.toContain("不支持签到");
      expect(pluginCheckin).toHaveBeenCalledWith("workrally", true, "user-1");
    } finally {
      ctx.db.close();
    }
  });
});
