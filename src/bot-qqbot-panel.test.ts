/**
 * QQ 指令面板纯函数单测（task-71 B 项，用户 m19811 定案）。
 *
 * 钉住官方契约的边界值（`name` ≤14 宽、`desc` ≤30 宽、单面板 ≤20 元素、
 * 机器人 ≤20 面板、remark 前缀认领），以及错误码分支（40030009 并发冲突 /
 * 40030013 超限 / 40030020 内容安全）。全部纯函数，不发网络。
 *
 * 2026-12-04 lead 真实 API 实测：平台按**显示宽度**限额（汉字 2 宽），
 * 15 汉字 desc OK / 16 汉字 → 40030013；7 汉字 name OK / 8 汉字 → 40030013。
 * 另：平台会吞掉 name 开头的 `/`，是平台行为，代码不补救。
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
  panelTextWidth,
  pickManagedPanel,
  QQBOT_API_BASE,
  QQBOT_PANEL_DESC_MAX,
  QQBOT_PANEL_MAX_ITEMS,
  QQBOT_PANEL_MAX_PANELS,
  QQBOT_PANEL_NAME_MAX,
  QQBOT_PANEL_REMARK_PREFIX,
  QQBOT_PANEL_SCOPES,
} from "./bot-qqbot-protocol.js";

describe("官方限额常量（数值照抄文档、语义按真实 API 实测）", () => {
  it("name 14 宽 / desc 30 宽 / 单面板 20 元素 / 机器人 20 面板", () => {
    // 出处：https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.post.html
    // 2026-12-04 真实 API 打点：文档写「字符」，实际按显示宽度（汉字 2 宽）算。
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

describe("clipPanelText（按显示宽度截断：汉字 2 宽、ASCII 1 宽）", () => {
  it("未超限原样返回", () => {
    expect(clipPanelText("短", 14)).toBe("短");
  });

  it("正好等于上限（14 宽）不截断", () => {
    const s = "a".repeat(14);
    expect(clipPanelText(s, 14)).toBe(s);
    expect(panelTextWidth(clipPanelText(s, 14))).toBe(14);
  });

  it("超一个字符（15）截到 14", () => {
    const s = "a".repeat(15);
    const out = clipPanelText(s, 15 - 1);
    expect(out).toHaveLength(14);
    expect(out).toBe("a".repeat(14));
  });

  it("desc 边界：30 宽保留、31 宽截到 30", () => {
    expect(clipPanelText("b".repeat(30), 30)).toHaveLength(30);
    expect(clipPanelText("b".repeat(31), 30)).toHaveLength(30);
  });

  it("汉字按 2 宽：7 个汉字刚好塞满 name 的 14 宽，8 个只留 7 个", () => {
    const s = "一二三四五六七八";
    expect(panelTextWidth(s)).toBe(16);
    expect(clipPanelText(s, 14)).toBe("一二三四五六七");
    expect(panelTextWidth(clipPanelText(s, 14))).toBe(14);
  });

  it("ASCII／desc：15 汉字满 30 宽、16 汉字被截（真实 API 16 汉字 → 40030013）", () => {
    const fifteen = "一二三四五六七八九十甲乙丙丁戊";
    const sixteen = `${fifteen}己`;
    expect(panelTextWidth(fifteen)).toBe(30);
    expect(clipPanelText(fifteen, 30)).toBe(fifteen);
    expect(clipPanelText(sixteen, 30)).toBe(fifteen);
    expect(panelTextWidth(clipPanelText(sixteen, 30))).toBe(30);
  });

  it("混合中英文按宽度累加：下一个字放不下就停，不切碎", () => {
    // "ab" 2 宽 + 6 汉字 12 宽 = 14；第 7 个汉字放不下 → 停。
    expect(clipPanelText("ab一二三四五六七", 14)).toBe("ab一二三四五六");
    expect(panelTextWidth(clipPanelText("ab一二三四五六七", 14))).toBe(14);
  });

  it("全角 ASCII 与 CJK 标点算 2 宽", () => {
    expect(panelTextWidth("Ａ／－")).toBe(6);
    expect(clipPanelText("Ａ／－", 4)).toBe("Ａ／");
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

  it("名超 14 宽的标题被截断（点进去仍能认人）", () => {
    const long = (): string => "非常非常非常非常长的会话标题";
    const items = buildCommandPanelItems({
      bindings: [{ route: "private:o1", session: "s" }],
      titleOf: long,
    });
    const derived = items[2]!;
    expect(panelTextWidth(derived.name)).toBeLessThanOrEqual(QQBOT_PANEL_NAME_MAX);
    expect(panelTextWidth(derived.desc)).toBeLessThanOrEqual(QQBOT_PANEL_DESC_MAX);
  });

  it("4 条真实 item 经 buildCommandPanelItems + panelBody 后 name 宽 ≤14、desc 宽 ≤30", () => {
    // 用户实测（m21100）：/总结 dsh bot-31…、/总结 “首席软件工程师” 这样中英混排的
    // 标题+mode 曾把 desc 撑到 40030013；这里写死真实形状做回归。
    const bindings = [
      { route: "private:o1", session: "sess-dsh-1", mode: "persona" },
      { route: "group:o2", session: "sess-dsh-2", mode: "chief" },
    ];
    const titleOf = (id: string): string =>
      id === "sess-dsh-1" ? "dsh bot-3187192488" : id === "sess-dsh-2" ? "首席软件工程师" : "";
    const items = buildCommandPanelItems({ bindings, titleOf });
    expect(items).toHaveLength(4);

    const body = panelBody("c2c", items, "as-one:commands:c2c:100:50");
    const panel = body.panel as { items: Array<{ type: string; name: string; desc: string }> };
    expect(panel.items).toHaveLength(4);
    for (const item of panel.items) {
      expect(item.type).toBe("command");
      expect(panelTextWidth(item.name)).toBeLessThanOrEqual(QQBOT_PANEL_NAME_MAX);
      expect(panelTextWidth(item.desc)).toBeLessThanOrEqual(QQBOT_PANEL_DESC_MAX);
    }
    // 平台会吞掉 name 开头的 `/`：提交 /绑定 回读 绑定（HTTP 200），
    // 这里只断言我们照常提交原值，不试图用双斜杠补救。
    expect(panel.items[0]!.name).toBe("/绑定");
    expect(panel.items.map((i) => i.name)).toEqual(["/绑定", "/总结", "/总结 dsh bot-", "/总结 首席软件"]);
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
