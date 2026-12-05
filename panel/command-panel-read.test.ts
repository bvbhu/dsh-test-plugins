/**
 * 面板「QQ 菜单 / 指令面板」只读方法（task-118 / 用户 m21111 / m21115 定案）。
 *
 * 钉住：as-one 移除写能力后，面板这两条方法只剩**读**语义 ——
 * 1. `commandPanelState` 只回历史开关值 + 绑定条数；
 * 2. `syncCommandPanel`（方法名保留，改名牵动面板方法集合属 Ask first）实际是**读取**：
 *    把宿主注入的 `read()` 结果原样交给前端；失败如实 ok:false + error，不假成功；
 * 3. 宿主未注入 commandPanel 时两条都回 ok:false + 明确错误，绝不静默成功。
 */
import { describe, expect, it } from "vitest";

import { createOverviewDomain } from "./overview.js";
import type { PanelContext } from "./context.js";
import type { CommandPanelReadOk } from "./types.js";

const deps = { realModelMap: () => new Map() };

function ctxWith(commandPanel?: PanelContext["commandPanel"]): PanelContext {
  return {
    db: {
      setting: { entries: () => [], get: () => undefined, set: () => undefined },
      botSetting: { entries: () => [], get: () => undefined, set: () => undefined },
    },
    keyProvider: { getKey: () => "sk-test" },
    scheduler: { invalidate: () => undefined },
    syncRegistry: () => undefined,
    ...(commandPanel ? { commandPanel } : {}),
  } as unknown as PanelContext;
}

const readOk: CommandPanelReadOk = {
  ok: true,
  enabled: true,
  menu: {
    count: 2,
    items: [
      { name: "会话列表", type: "send_message", detail: "/列表" },
      { name: "接收通知", type: "switch", detail: "notify=0" },
    ],
  },
  panels: [{ scope: "c2c", count: 1, items: [{ id: "p1", remark: "as-one:commands:c2c:1", name: "菜单", itemCount: 2 }] }],
  readAt: "2026-12-05T00:00:00.000Z",
};

describe("commandPanelState（只读状态）", () => {
  it("只回历史开关值 + 绑定条数，不含指纹/将写入项数", async () => {
    const dom = createOverviewDomain(
      ctxWith({ state: () => ({ enabled: false, bindings: 3 }), read: async () => readOk }),
      deps,
    );
    const s = await dom.methods.commandPanelState();
    expect(s).toEqual({ ok: true, enabled: false, bindings: 3 });
  });

  it("宿主未注入 commandPanel → ok:false + 明确错误", async () => {
    const dom = createOverviewDomain(ctxWith(), deps);
    const s = await dom.methods.commandPanelState();
    expect(s.ok).toBe(false);
    if (!s.ok) expect(s.error).toContain("未接入");
  });
});

describe("syncCommandPanel（实为只读读取）", () => {
  it("把宿主 read() 的结果原样交给前端（菜单 + 各 scope 面板）", async () => {
    let readCalls = 0;
    const dom = createOverviewDomain(
      ctxWith({
        state: () => ({ enabled: true, bindings: 0 }),
        read: async () => {
          readCalls += 1;
          return readOk;
        },
      }),
      deps,
    );
    const r = await dom.methods.syncCommandPanel();
    expect(readCalls).toBe(1);
    expect(r).toEqual(readOk);
  });

  it("read() 抛错 → ok:false + 原文（未配置凭据/未接入只读实现等），不假成功", async () => {
    const dom = createOverviewDomain(
      ctxWith({
        state: () => ({ enabled: true, bindings: 0 }),
        read: async () => {
          throw new Error("未配置机器人凭据（bot.channel.qqbot.appId / secret），无法读取 QQ 菜单");
        },
      }),
      deps,
    );
    const r = await dom.methods.syncCommandPanel();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("未配置机器人凭据");
  });

  it("宿主未注入 commandPanel → ok:false + 明确错误", async () => {
    const dom = createOverviewDomain(ctxWith(), deps);
    const r = await dom.methods.syncCommandPanel();
    expect(r.ok).toBe(false);
    if (!r.ok) expect(r.error).toContain("未接入");
  });
});
