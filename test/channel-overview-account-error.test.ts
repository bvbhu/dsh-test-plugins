/**
 * 渠道卡头「探测失败要显示真实错误，而不是未采集」（2026-12-16 用户报
 * 「MiniMax 7565 未采集」）。
 *
 * 实测 7565 的 refresh_token 被上游作废（HTTP 400 `this refresh token can no
 * longer be used`）⇒ 探测 401 失败 ⇒ 快照 `remaining: null`。
 * 卡头旧渲染只有「`left === null` ⇒ 未采集」一条路 ⇒ 用户以为**没探过**，
 * 实际是**登录失效**。
 *
 * 这部分覆盖**数据层**：`channelOverview` 的 `accounts[].error` 要把快照的
 * `error` 带出来（`panel/panel.ts` 的 `accountsOfProvider`），否则视图层无从判断。
 *
 * 纪律：零网络（只往运行期缓存 quotaHub 塞快照，不打上游）。
 */
import { afterEach, describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { quotaHub } from "@as-one/core/src/datahub/quota.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-channel-overview-error-"));
}

function seedMinimax(dbPath: string, usernames: string[]): void {
  const db = openDatabase(dbPath);
  if (!db.provider.get("minimax")) {
    db.provider.insert({ id: "minimax", base_url: null, protocol: "plugin", env_prefix: null });
  }
  for (const u of usernames) {
    db.credential.set({
      provider: "minimax",
      username: u,
      secret: "dummy",
      refresh_secret: null,
      expires_at: null,
      raw_json: null,
    });
  }
  db.close();
}

/** 往运行期额度缓存写一条快照（模拟探测完成/失败）。 */
function putSnapshot(username: string, snapshot: {
  remaining: number | null;
  error: string | null;
  expires_at: number | null;
}): void {
  quotaHub.set(`minimax/${username}`, {
    fetchedAtMs: Date.now(),
    snapshot: {
      credentialKey: `minimax/${username}`,
      remaining: snapshot.remaining,
      limit: null,
      expires_at: snapshot.expires_at,
      fetched_at: Math.floor(Date.now() / 1000),
      packs: [],
      error: snapshot.error,
    },
  });
}

afterEach(() => {
  quotaHub.clear();
});

describe("channelOverview：探测失败的账号带 error（不再只是「未采集」）", () => {
  it("7565 探测 401 失败 ⇒ accounts[].error 非空；1118 正常 ⇒ error 为 null、有数", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedMinimax(dbPath, ["1118", "7565"]);
    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    // 1118 正常（实测 4635.19）、7565 探测失败（实测 401）。
    putSnapshot("1118", { remaining: 4635.19, error: null, expires_at: 1_799_251_200 });
    putSnapshot("7565", {
      remaining: null,
      error: "minimax credit 鉴权失败(HTTP 401):凭据可能已过期",
      expires_at: null,
    });

    const ov = await host.panel.channelOverview();
    const card = ov.cards.find((c) => c.provider === "minimax");
    expect(card).toBeDefined();
    const a = card?.accounts.find((x) => x.label === "1118");
    const b = card?.accounts.find((x) => x.label === "7565");
    // 1118：正常读数（与截图 4,635.19 一致）。
    expect(a?.left).toBeCloseTo(4635.19, 2);
    expect(a?.error ?? null).toBeNull();
    // ⚠️ 7565：有数前先看 error —— 视图层据此显示「登录失效」而不是「未采集」。
    expect(b?.left).toBeNull();
    expect(b?.error).toContain("401");

    rt.dispose();
  });

  it("没有快照（真·未采过）⇒ error 为 null（卡头按 2026-12-23 定案显示 `-`）", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seedMinimax(dbPath, ["1118"]);
    const rt = await setupAsOne({ dbPath, env: {} });
    const host = createPanelHost(rt, { gatewayPort: 4000 });

    const ov = await host.panel.channelOverview();
    const card = ov.cards.find((c) => c.provider === "minimax");
    const a = card?.accounts.find((x) => x.label === "1118");
    // 缓存里没有这个号 ⇒ 既没数也没错 ⇒ 视图层按新定案显示 `-`（不是「未采集」）。
    expect(a?.left).toBeNull();
    expect(a?.error ?? null).toBeNull();

    rt.dispose();
  });
});
