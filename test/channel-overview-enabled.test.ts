/**
 * 渠道页卡头的开关投影(2026-12-06 用户定案)。
 *
 * 用户的 bug 原话:「astudio 关闭后,渠道页仍显示」—— 他在 DSH 插件列表里把
 * `@bvbhu/as-one/channel-astudio` 关掉,渠道页仍有一行 AStudio。根因是渠道页的判据
 * 只看账号数、开关从没进过判据,而开关本身还有一份 `setting` 表镜像在兜底。
 *
 * 现在:开关的唯一真源 = DSH 子组件行的 live `enabled`,
 * 面板把它投影成 `ChannelOverviewCard.enabled`,前端据它过滤。
 * 2026-12-07 修正:「受管辖」不再是硬编码六渠道 —— 只有 apply 过的渠道进
 * governed 集合(持久化在 setting 表),从未 apply 的渠道恒启用(codearts
 * 误屏蔽故障的投影侧回归点)。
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
  it("每张卡都带 enabled;从未 apply 的渠道恒启用,apply 后随 live 值变", async () => {
    const dbPath = join(makeTmpDir(), "as-one.db");
    seed(dbPath, "astudio", "u1");
    seed(dbPath, "trae", "u1");

    const rt = await setupAsOne({ dbPath, env: {} });
    // 旧实现留下的镜像行:astudio 曾被写成「开」。新语义下它不许再影响判定。
    rt.db.setting.set("channel.enabled.astudio", "1");

    const host = createPanelHost(rt, { gatewayPort: 4000 });
    // 装配层必须把 runtime 的判定口的接进 PanelContext(漏接就整层退回「恒开」)。
    expect(host.ctx.isChannelEnabled).toBe(rt.isChannelEnabled);

    const before = await host.panel.channelOverview();
    expect(before.cards.length).toBeGreaterThan(0);
    for (const card of before.cards) expect(typeof card.enabled).toBe("boolean");
    const astudio = before.cards.find((c) => c.provider === "astudio");
    expect(astudio).toBeDefined();
    // 2026-12-07 修正定案:两个渠道都**从未 apply**(没装行)→ 不在 governed
    // 集合 → 恒启用。这正是 codearts 误屏蔽故障的投影侧回归点。
    expect(astudio?.enabled).toBe(true);
    expect(before.cards.find((c) => c.provider === "trae")?.enabled).toBe(true);
    // 有凭据照样出卡(数据层不过滤,过滤职责只在渲染层),enabled=true 让前端照画。
    expect(astudio?.accounts.map((a) => a.label)).toEqual(["u1"]);

    // 子组件装载(行 apply 时登记 live 源)→ astudio 进 governed 集合,enabled 跟 live 值变。
    rt.setChannelLive("astudio", () => true);
    const after = await host.panel.channelOverview();
    expect(after.cards.find((c) => c.provider === "astudio")?.enabled).toBe(true);
    // 关掉(apply 注销 live 源)→ governed 集合保留 → enabled:false。
    rt.setChannelLive("astudio", undefined);
    const afterOff = await host.panel.channelOverview();
    expect(afterOff.cards.find((c) => c.provider === "astudio")?.enabled).toBe(false);
    // trae 从未 apply → 依然 true(逐渠道判定,不是一刀切)。
    expect(afterOff.cards.find((c) => c.provider === "trae")?.enabled).toBe(true);

    rt.dispose();
  });
});