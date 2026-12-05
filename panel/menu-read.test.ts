/**
 * QQ 菜单/面板读取投影单测（用户 m21111 定案：as-one 只读，展示「照配的做」）。
 *
 * 钉住三件事：
 * 1. `GET /v2/menu` 的几种响应包法（menu.items / data.menu.items / data.items）都能取到 items；
 * 2. 菜单项 `send_message` 是**字符串**（官方实测口径）、`switch` 是对象 → 投影成 detail 文本；
 * 3. 面板列表按 scope 聚合，某 scope 读失败只落在自己的 error 上，不伪造条数、不污染别的 scope。
 */
import { describe, expect, it } from "vitest";

import { projectGatewayMenu, projectGatewayPanels } from "./menu-read.js";

describe("projectGatewayMenu", () => {
  it("menu.items 直接挂在根上（PUT/GET 同形）", () => {
    const view = projectGatewayMenu({
      menu: { items: [
        { type: "send_message", name: "会话列表", send_message: "/列表" },
        { type: "switch", name: "接收通知", switch: { switch_id: "notify", default: false } },
      ] },
    });
    expect(view.count).toBe(2);
    expect(view.items[0]).toEqual({ name: "会话列表", type: "send_message", detail: "/列表" });
    expect(view.items[1]).toEqual({ name: "接收通知", type: "switch", detail: "notify=0" });
  });

  it("兼容 data.menu.items / data.items 两种包法", () => {
    expect(projectGatewayMenu({ data: { menu: { items: [{ type: "send_message", name: "总结", send_message: "/总结" }] } } }).count).toBe(1);
    expect(projectGatewayMenu({ data: { items: [{ type: "link", name: "官网", link: "https://x" }] } }).items[0]?.detail).toBe("https://x");
  });

  it("坏值/空值 → 0 项，不抛", () => {
    expect(projectGatewayMenu(null).count).toBe(0);
    expect(projectGatewayMenu("nope").count).toBe(0);
    expect(projectGatewayMenu({ menu: { items: "bad" } }).count).toBe(0);
  });

  it("缺 name 的项用占位名（不猜），缺 type 记 unknown", () => {
    const view = projectGatewayMenu({ menu: { items: [{ send_message: "/x" }] } });
    expect(view.items[0]).toEqual({ name: "（未命名）", type: "unknown", detail: "" });
  });
});

describe("projectGatewayPanels", () => {
  it("按 scope 聚合：remark 取平铺或嵌在 panel.remark，name/items 取 panel 内", () => {
    const panels = projectGatewayPanels([
      {
        scope: "c2c",
        resp: {
          records: [
            { panel_id: "p1", remark: "as-one:commands:c2c:1", panel: { name: "菜单", items: [{}, {}] } },
            { panel_id: "p2", panel: { remark: "手工建的", name: "帮助", items: [{}] } },
          ],
        },
      },
      { scope: "group", resp: { records: [] } },
    ]);
    expect(panels.map((p) => p.scope)).toEqual(["c2c", "group"]);
    expect(panels[0].count).toBe(2);
    expect(panels[0].items[0]).toEqual({ id: "p1", remark: "as-one:commands:c2c:1", name: "菜单", itemCount: 2 });
    expect(panels[0].items[1]).toEqual({ id: "p2", remark: "手工建的", name: "帮助", itemCount: 1 });
    expect(panels[1]).toEqual({ scope: "group", count: 0, items: [] });
  });

  it("某 scope 读失败只落在自己的 error 上，不伪造条数、不影响别的 scope", () => {
    const panels = projectGatewayPanels([
      { scope: "c2c", error: "40030011 生效场景不合法" },
      { scope: "group", resp: { records: [{ panel_id: "g1" }] } },
    ]);
    expect(panels[0]).toEqual({ scope: "c2c", count: 0, items: [], error: "40030011 生效场景不合法" });
    expect(panels[1].count).toBe(1);
    expect(panels[1].error).toBeUndefined();
  });

  it("缺 panel_id 的记录丢弃（不猜 id）", () => {
    const panels = projectGatewayPanels([{ scope: "c2c", resp: { records: [{ remark: "x" }, { panel_id: "ok" }] } }]);
    expect(panels[0].items.map((i) => i.id)).toEqual(["ok"]);
  });
});
