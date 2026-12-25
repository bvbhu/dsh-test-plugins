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

  it("原生渠道已 plugin-bound 时**只有一行**（2026-12-23 现场重复行回归）", async () => {
    // 线上实测：部署后 `checkinOverview` 返回 10 行 —— 原生五渠道各出现 2 次。
    // 根因是插件循环没跳过 CHECKIN_PROVIDERS：原生循环已出过行（其 workbuddy 分支
    // 内部本就会先走 pluginCheckinRowOf），插件循环又对同一批 pid 出了一遍。
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy" });
    try {
      const ov = await panel.checkinOverview();
      // ① 该 pid 只出现一次。
      expect(ov.channels.filter((c) => c.provider === "workbuddy")).toHaveLength(1);
      // ② 整份概览里 pid 不重复（别的渠道也不许因这次改动多出一行）。
      const pids = ov.channels.map((c) => c.provider);
      expect(new Set(pids).size).toBe(pids.length);
      // ③ 重复遍历还会让插件钩子被多打一轮 —— 只读状态应恰好一次。
      expect(pluginCheckin.mock.calls.filter((c) => c[0] === "workbuddy")).toHaveLength(1);
    } finally {
      ctx.db.close();
    }
  });

  it("workbuddy-ai 无 auth.checkin 钩子（vendor AI build #47）⇒ 概览无行、全部签到不重复领取", async () => {
    // 本地实测 `checkinStatus("workbuddy-ai")` 返回
    // `{supported:false, reason:"插件 workbuddy-ai 不支持签到（无 auth.checkin 钩子）"}`；
    // 核实 vendor `src/workbuddy/runtime.mjs:3708` 为 `...(site.ai ? {} : {async checkin...})`，
    // `src/sites.mjs:95` 里 workbuddy-ai 的 `checkin:false` —— AI 站刻意不暴露签到。
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy-ai", supported: false });
    try {
      const ov = await panel.checkinOverview();
      expect(ov.channels.find((c) => c.provider === "workbuddy-ai")).toBeUndefined();
      pluginCheckin.mockClear();
      const r = await panel.checkinAll(true);
      expect(r.message).not.toContain("workbuddy-ai");
      // 概览重读时各查一次 profile（claim=false），真正领取分支只调一次（claim=true）
      // —— pid 去重后不会因「原生集合 ∪ 插件集合」重复领取。
      expect(pluginCheckin.mock.calls.filter((c) => c[0] === "workbuddy-ai" && c[1] === true)).toHaveLength(1);
      expect(pluginCheckin.mock.calls.every((c) => c[0] === "workbuddy-ai" && c[2] === "user-1")).toBe(true);
    } finally {
      ctx.db.close();
    }
  });

  it("checkinAll 对同一渠道只领取一次（pid 去重，不重复点击插件钩子）", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy", statusOutcome: "done" });
    try {
      await panel.checkinAll(true);
      // claim=true 的调用只应有 1 次（去重后不会因「原生集合 ∪ 插件集合」重复领取）。
      const claims = pluginCheckin.mock.calls.filter((c) => c[0] === "workbuddy" && c[1] === true);
      expect(claims).toHaveLength(1);
    } finally {
      ctx.db.close();
    }
  });
});

// ── 2026-12-25 用户报「页面签到状态没有缓存」──────────────────────────────────
//
// 根因：`checkinOverviewImpl` 里的 `pluginCheckinRowOf(pid)` 在 `cachedChannel`
// **之前**就被求值执行了（先 `await` 出结果、再包一层 `async () => row`），
// 所以缓存命中路径仍然逐账号打上游 —— 概览页每次打开都重打一轮，按日缓存形同虚设。
// 修法：把取数改成 thunk 传进 `cachedChannel`（先查缓存、命中零上游）。
describe("签到总览命中按日缓存（插件渠道零上游重复）", () => {
  it("同一插件渠道连续两次 checkinOverview：只查一次上游，第二次零调用", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workrally" });
    try {
      const first = await panel.checkinOverview();
      const row = first.channels.find((c) => c.provider === "workrally");
      expect(row).toBeDefined();
      // 首次：逐账号查一次（claim=false，带 username）。
      expect(pluginCheckin).toHaveBeenCalledWith("workrally", false, "user-1");
      const callsAfterFirst = pluginCheckin.mock.calls.length;
      expect(callsAfterFirst).toBe(1);

      const second = await panel.checkinOverview();
      // ⚠️ 关键验收：缓存有效期内第二次概览**一次上游都不打**（命中零调用）。
      expect(pluginCheckin.mock.calls.length).toBe(callsAfterFirst);
      // 命中的是同一份读数（不是重新算出来的另一份）。
      expect(second.channels.find((c) => c.provider === "workrally")).toEqual(row);
    } finally {
      ctx.db.close();
    }
  });

  it("原生已 plugin-bound 的渠道（走 CHECKIN_PROVIDERS 循环）同样只查一次", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workbuddy" });
    try {
      await panel.checkinOverview();
      expect(pluginCheckin.mock.calls.filter((c) => c[0] === "workbuddy")).toHaveLength(1);
      // 第二次概览：缓存命中 ⇒ 仍为 1 次（修复前会是 2 次）。
      await panel.checkinOverview();
      expect(pluginCheckin.mock.calls.filter((c) => c[0] === "workbuddy")).toHaveLength(1);
    } finally {
      ctx.db.close();
    }
  });

  it("插件渠道 checkinClaim 成功后 invalidate：概览重读真的重新查（不再命中旧缓存）", async () => {
    const { panel, pluginCheckin, ctx } = await makeHost({ provider: "workrally" });
    // ⚠️ 假钩子要有「状态」：真插件签完后再查 claim=false 会回 claimed。
    // 默认桩是无状态的（每次都回 ineligible），表达不了「签完之后」的读数。
    let claimed = false;
    pluginCheckin.mockImplementation(async (_pid, claim) => {
      if (claim) {
        claimed = true;
        return { ok: true, outcome: "claimed", credit: 75, message: "签到成功" };
      }
      return claimed
        ? { ok: true, outcome: "claimed", credit: 75, message: "今日已签" }
        : { ok: true, outcome: "ineligible", credit: null, message: "今日可领 75" };
    });
    try {
      // 首次概览：未签（statusOutcome 默认 ineligible）。
      const before = await panel.checkinOverview();
      expect(before.channels.find((c) => c.provider === "workrally")).toMatchObject({
        checkedIn: 0,
        pending: 1,
      });
      const statusCalls = () => pluginCheckin.mock.calls.filter((c) => c[1] === false).length;
      expect(statusCalls()).toBe(1);

      // 真签到：插件分支直接 return（修复前不到原生 invalidate）。
      const claim = await panel.checkinClaim("workrally", true);
      expect(claim.ok).toBe(true);
      expect(pluginCheckin.mock.calls.filter((c) => c[1] === true)).toHaveLength(1);

      // 重读概览：缓存已被打掉 ⇒ 重新逐账号查，并拿到「已签」的新读数。
      const after = await panel.checkinOverview();
      expect(after.channels.find((c) => c.provider === "workrally")).toMatchObject({
        checkedIn: 1,
        pending: 0,
        dailyCredit: 75,
      });
      expect(statusCalls()).toBe(2);
    } finally {
      ctx.db.close();
    }
  });
});
