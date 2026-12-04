/**
 * QQ 指令面板纯函数单测（task-71 B 项，用户 m19811 定案）。
 *
 * 钉住官方契约的边界值（`name` ≤14 字符、`desc` ≤30 字符、单面板 ≤20 元素、
 * 机器人 ≤20 面板、remark 前缀认领），以及错误码分支（40030009 并发冲突 /
 * 40030013 超限 / 40030020 内容安全）。全部纯函数，不发网络。
 */
import { describe, expect, it } from "vitest";

import {
  buildCommandPanelItems,
  clipPanelText,
  panelBody,
  panelCreateUrl,
  panelErrorOf,
  panelListUrl,
  panelRemark,
  panelUrl,
  parsePanelList,
  pickManagedPanel,
  QQBOT_API_BASE,
  QQBOT_PANEL_DESC_MAX,
  QQBOT_PANEL_MAX_ITEMS,
  QQBOT_PANEL_MAX_PANELS,
  QQBOT_PANEL_NAME_MAX,
  QQBOT_PANEL_REMARK_PREFIX,
  QQBOT_PANEL_SCOPES,
} from "./bot-qqbot-protocol.js";

describe("官方限额常量（照抄文档，别凭记忆改）", () => {
  it("name 14 / desc 30 / 单面板 20 元素 / 机器人 20 面板", () => {
    // 出处：https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.post.html
    expect(QQBOT_PANEL_NAME_MAX).toBe(14);
    expect(QQBOT_PANEL_DESC_MAX).toBe(30);
    expect(QQBOT_PANEL_MAX_ITEMS).toBe(20);
    expect(QQBOT_PANEL_MAX_PANELS).toBe(20);
  });

  it("只同步 c2c / group 两种 scope", () => {
    // channel/dm 只能 target_type=all，本插件不涉及频道与私信场景。
    expect([...QQBOT_PANEL_SCOPES]).toEqual(["c2c", "group"]);
  });
});

describe("clipPanelText（按 code point 截断）", () => {
  it("未超限原样返回", () => {
    expect(clipPanelText("短", 14)).toBe("短");
  });

  it("正好等于上限（14）不截断", () => {
    const s = "a".repeat(14);
    expect(clipPanelText(s, 14)).toBe(s);
    expect(clipPanelText(s, 14)).toHaveLength(14);
  });

  it("超一个字符（15）截到 14", () => {
    const s = "a".repeat(15);
    const out = clipPanelText(s, 15 - 1);
    expect(out).toHaveLength(14);
    expect(out).toBe("a".repeat(14));
  });

  it("desc 边界：30 保留、31 截到 30", () => {
    expect(clipPanelText("b".repeat(30), 30)).toHaveLength(30);
    expect(clipPanelText("b".repeat(31), 30)).toHaveLength(30);
  });

  it("汉字按 1 个字符计数（7 个汉字 = 7 字符，不超 name 上限）", () => {
    const s = "总结会话标题啊";
    expect(Array.from(s)).toHaveLength(7);
    expect(clipPanelText(s, 14)).toBe(s);
  });

  it("emoji 不被劈成半个代理对", () => {
    const s = "😀😀😀";
    expect(clipPanelText(s, 2)).toBe("😀😀");
    // @ts-expect-error 故意传非法输入：函数对 null/undefined 兜底成空串
    expect(clipPanelText(null, 14)).toBe("");
  });

  it("连续空白折叠成单个空格并 trim（面板文本不因换行错位）", () => {
    expect(clipPanelText("  总结 \n  会话  ", 30)).toBe("总结 会话");
  });
});

describe("URL 构造", () => {
  it("列表 URL 必须带 ?scope=（官方必传，漏传 40030011）；创建同址但不带参", () => {
    expect(panelCreateUrl()).toBe(`${QQBOT_API_BASE}/v2/panels`);
    expect(panelListUrl("c2c")).toBe(`${QQBOT_API_BASE}/v2/panels?scope=c2c`);
    expect(panelListUrl("c2c")).toContain("?scope=c2c");
    expect(panelListUrl("group")).toBe(`${QQBOT_API_BASE}/v2/panels?scope=group`);
    expect(panelUrl("p 1/2")).toBe(`${QQBOT_API_BASE}/v2/panels/p%201%2F2`);
  });
});

describe("panelBody（请求体形状）", () => {
  it("scope + target_type=all + panel.items/remark；name/desc 二次截断", () => {
    const body = panelBody(
      "c2c",
      [
        { type: "command", name: "x".repeat(20), desc: "y".repeat(40) },
      ],
      "as-one:commands:c2c:1:2",
    );
    expect(body.scope).toBe("c2c");
    // 面板要对所有和机器人说话的人生效，不是只对主人生效。
    expect(body.target_type).toBe("all");
    const panel = body.panel as { items: Array<{ type: string; name: string; desc: string }>; remark: string };
    expect(panel.items).toHaveLength(1);
    expect(panel.items[0]!.type).toBe("command");
    expect(panel.items[0]!.name).toHaveLength(14);
    expect(panel.items[0]!.desc).toHaveLength(30);
    expect(panel.remark).toBe("as-one:commands:c2c:1:2");
  });

  it("超 20 个元素只保留前 20", () => {
    const items = Array.from({ length: 25 }, (_, i) => ({
      type: "command" as const,
      name: `/c${i}`,
      desc: `d${i}`,
    }));
    const body = panelBody("group", items, "r");
    const panel = body.panel as { items: unknown[] };
    expect(panel.items).toHaveLength(QQBOT_PANEL_MAX_ITEMS);
  });

  it("remark 超 255 截断", () => {
    const body = panelBody("c2c", [], "z".repeat(300));
    const panel = body.panel as { remark: string };
    expect(panel.remark).toHaveLength(255);
  });
});

describe("panelErrorOf（错误码分支）", () => {
  it("成功响应（无 err_code）→ null", () => {
    expect(panelErrorOf({ panel: { panel_id: "p1" } })).toBeNull();
    expect(panelErrorOf(null)).toBeNull();
    expect(panelErrorOf("not-json")).toBeNull();
  });

  it("err_code 形态：40030009 面板操作进行中（并发冲突）", () => {
    expect(panelErrorOf({ err_code: 40030009, err_message: "panel is operating" })).toEqual({
      code: 40030009,
      message: "panel is operating",
    });
  });

  it("err_code 形态：40030013 超出数量限制", () => {
    expect(panelErrorOf({ err_code: 40030013, err_message: "exceed limit" })?.code).toBe(40030013);
  });

  it("err_code 形态：40030020 内容安全风险", () => {
    expect(panelErrorOf({ err_code: 40030020, err_message: "content risk" })?.code).toBe(40030020);
  });

  it("errcode 老形态也认；message 字段兜底；缺 message → 空串", () => {
    expect(panelErrorOf({ errcode: 40030013 })).toEqual({ code: 40030013, message: "" });
    expect(panelErrorOf({ err_code: 1, message: "m" })).toEqual({ code: 1, message: "m" });
  });
});

describe("panelRemark / pickManagedPanel（靠 remark 认领自己的面板）", () => {
  it("remark 带 scope 与 fingerprint", () => {
    const remark = panelRemark("group", "111:22");
    expect(remark).toBe(`${QQBOT_PANEL_REMARK_PREFIX}group:111:22`);
    expect(remark.startsWith(`${QQBOT_PANEL_REMARK_PREFIX}group:`)).toBe(true);
  });

  it("fingerprint 超 64 字符截断", () => {
    const remark = panelRemark("c2c", "f".repeat(100));
    expect(remark.startsWith(`${QQBOT_PANEL_REMARK_PREFIX}c2c:`)).toBe(true);
    expect(remark.slice(`${QQBOT_PANEL_REMARK_PREFIX}c2c:`.length)).toHaveLength(64);
  });

  it("只认 scope 精确匹配的面板（c2c 前缀不吃 group）", () => {
    const panels = [
      { id: "p-group", remark: `${QQBOT_PANEL_REMARK_PREFIX}group:1:2` },
      { id: "p-c2c", remark: `${QQBOT_PANEL_REMARK_PREFIX}c2c:1:2` },
    ];
    expect(pickManagedPanel(panels, "c2c")?.id).toBe("p-c2c");
    expect(pickManagedPanel(panels, "group")?.id).toBe("p-group");
  });

  it("后台手工配的面板（remark 非本插件前缀）绝不认领", () => {
    const panels = [{ id: "handmade", remark: "运营配置的菜单" }, { id: "plain" }];
    expect(pickManagedPanel(panels, "c2c")).toBeNull();
  });

  it("没有 remark 字段的条目安全跳过", () => {
    expect(pickManagedPanel([{ id: "x" }], "group")).toBeNull();
  });
});

describe("buildCommandPanelItems（绑定表 → 面板元素）", () => {
  const titleOf = (id: string): string => (id === "sess-a" ? "会话甲" : "");

  it("固定两条在前：/绑定、/总结", () => {
    const items = buildCommandPanelItems({ bindings: [], titleOf });
    expect(items.map((i) => i.name)).toEqual(["/绑定", "/总结"]);
    expect(items.every((i) => i.type === "command")).toBe(true);
  });

  it("每个已绑定会话派生一条 `/总结 <标题>`；标题读不到回落 id 短串", () => {
    const items = buildCommandPanelItems({
      bindings: [
        { route: "private:o1", session: "sess-a", mode: "ask" },
        { route: "group:o2", session: "sess-bbbb-cccc" },
      ],
      titleOf,
    });
    expect(items.map((i) => i.name)).toEqual(["/绑定", "/总结", "/总结 会话甲", "/总结 sess-bbb"]);
    // mode 进 desc（用户看得懂「这条是哪个模式的总结」）
    expect(items[2]!.desc).toContain("ask");
  });

  it("空 session（未配置/静默）不进面板", () => {
    const items = buildCommandPanelItems({
      bindings: [
        { route: "private:o1", session: "" },
        { route: "group:o2", session: "   " },
      ],
      titleOf,
    });
    expect(items).toHaveLength(2);
  });

  it("同一会话绑了两条路由（私聊+群）只出现一次（去重）", () => {
    const items = buildCommandPanelItems({
      bindings: [
        { route: "private:o1", session: "sess-a" },
        { route: "group:o2", session: "SESS-A" },
      ],
      titleOf,
    });
    expect(items.filter((i) => i.name === "/总结 会话甲")).toHaveLength(1);
  });

  it("名超 14 字符的标题被截断（点进去仍能认人）", () => {
    const long = (): string => "非常非常非常非常长的会话标题";
    const items = buildCommandPanelItems({
      bindings: [{ route: "private:o1", session: "s" }],
      titleOf: long,
    });
    const derived = items[2]!;
    expect(Array.from(derived.name).length).toBeLessThanOrEqual(QQBOT_PANEL_NAME_MAX);
    expect(Array.from(derived.desc).length).toBeLessThanOrEqual(QQBOT_PANEL_DESC_MAX);
  });

  it("绑定数远超上限时元素总数封顶 20（固定两条 + 18 条绑定）", () => {
    const bindings = Array.from({ length: 40 }, (_, i) => ({
      route: `private:o${i}`,
      session: `sess-${i}`,
    }));
    const items = buildCommandPanelItems({ bindings, titleOf: () => "" });
    expect(items).toHaveLength(QQBOT_PANEL_MAX_ITEMS);
    expect(items[0]!.name).toBe("/绑定");
    expect(items[1]!.name).toBe("/总结");
  });
});

describe("parsePanelList（GET /v2/panels 规范化）", () => {
  it("取 records[].panel_id 与 remark，total 用官方值", () => {
    const page = parsePanelList({
      records: [
        { panel_id: "p1", remark: "as-one:commands:c2c:1:2" },
        { panel_id: "p2" },
      ],
      total: 2,
    });
    expect(page.panelIds).toEqual(["p1", "p2"]);
    expect(page.total).toBe(2);
    expect(page.panels).toEqual([{ id: "p1", remark: "as-one:commands:c2c:1:2" }, { id: "p2" }]);
  });

  it("缺 panel_id 的条目丢弃（不猜 id）", () => {
    const page = parsePanelList({ records: [{ remark: "x" }, { panel_id: "ok" }, null, "junk"] });
    expect(page.panelIds).toEqual(["ok"]);
  });

  it("空/畸形响应 → 空列表 + total 0", () => {
    expect(parsePanelList(null)).toEqual({ panelIds: [], total: 0, panels: [] });
    expect(parsePanelList({})).toEqual({ panelIds: [], total: 0, panels: [] });
    expect(parsePanelList({ records: "not-array" })).toEqual({ panelIds: [], total: 0, panels: [] });
  });

  it("缺 total → 回落 records 条数（官方文档根本不给 total）", () => {
    const page = parsePanelList({ records: [{ panel_id: "a" }, { panel_id: "b" }] });
    expect(page.total).toBe(2);
  });

  it("remark 嵌在 records[].panel.remark（官方形状）也能认领（task-84）", () => {
    const page = parsePanelList({
      records: [
        { panel_id: "p1", panel: { remark: "as-one:commands:group:7:9" } },
        { panel_id: "p2", remark: "平铺兼容" },
      ],
      next_cursor: "",
      is_end: true,
    });
    expect(page.panels).toEqual([
      { id: "p1", remark: "as-one:commands:group:7:9" },
      { id: "p2", remark: "平铺兼容" },
    ]);
  });

  it("total 非数字 → 回落条数（不把 NaN 传给上限判断）", () => {
    expect(parsePanelList({ records: [{ panel_id: "a" }], total: "3" }).total).toBe(1);
  });
});
