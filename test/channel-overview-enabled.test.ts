/**
 * 渠道页卡头的开关投影(2026-12-06 用户定案)。
 *
 * 用户的 bug 原话:「qoder 关闭后,渠道页仍显示」—— 他在 DSH 插件列表里把
 * `@bvbhu/as-one/channel-qoder` 关掉,渠道页仍有一行 Qoder。根因是渠道页的判据
 * 只看账号数、开关从没进过判据,而开关本身还有一份 `setting` 表镜像在兜底。
 *
 * 现在:开关的唯一真源 = DSH 子组件行的 live `enabled`,
 * 面板把它投影成 `ChannelOverviewCard.enabled`,前端据它过滤。
 * 这里钉住「卡片带 enabled、且随子组件 live 值变」——装配走真实
 * `createPanelHost`(不是纯面板假 ctx),所以也顺带证明 ctx 接线没漏。
 */

import { describe, expect, it } from "vitest";
import { mkdtempSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { openDatabase } from "@as-one/core/src/db/database.js";
import { setupAsOne } from "../src/setup.js";
import { createPanelHost } from "../src/panel-host.js";

function makeTmpDir(): string {
  return mkdtempSync(join(tmpdir(), "as-one-channel-overview-"));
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

describe("渠道页卡头的 enabled 投影", () => {
  it("每张卡都带 enabled;子组件未装载 → false,装载且 live=true → true", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seed(dbPath, "qoder", "u1");
    seed(dbPath, "trae", "u1");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 旧实现留下的镜像行:qoder 曾被写成「开」。新语义下它不许再影响判定。
    rt.db.setting.set("channel.enabled.qoder", "1");

    const host = createPanelHost(rt, { gatewayPort: 4000 });
    // 装配层必须把 runtime 的判定口的接进 PanelContext(漏接就整层退回「恒开」)。
    expect(host.ctx.isChannelEnabled).toBe(rt.isChannelEnabled);

    const before = await host.panel.channelOverview();
    expect(before.cards.length).toBeGreaterThan(0);
    for (const card of before.cards) expect(typeof card.enabled).toBe("boolean");
    const qoder = before.cards.find((c) => c.provider === "qoder");
    expect(qoder).toBeDefined();
    // 子组件没装载(用户关掉了 channel-qoder 行)→ 卡片 enabled:false
    expect(qoder?.enabled).toBe(false);
    expect(before.cards.find((c) => c.provider === "trae")?.enabled).toBe(false);
    // 有凭据照样出卡(数据层不过滤,过滤职责只在渲染层),但 enabled=false 让前端不画。
    expect(qoder?.accounts.map((a) => a.label)).toEqual(["u1"]);

    // 子组件装载(行 apply 时登记 live 源)→ 同一份数据立刻变成 enabled:true。
    rt.setChannelLive("qoder", () => true);
    const after = await host.panel.channelOverview();
    expect(after.cards.find((c) => c.provider === "qoder")?.enabled).toBe(true);
    // trae 仍未装载 → 依然 false(逐渠道判定,不是一刀切)。
    expect(after.cards.find((c) => c.provider === "trae")?.enabled).toBe(false);

    rt.dispose();
  });
});