/**
 * QQ 指令面板遗留纯函数单测 + 显示宽度截断（task-71 B 项 → m25000 删面板 → task-103 收敛）。
 *
 * 用户 2026-12-04 m25000 定案「面板全部删除、单聊改自定义菜单」后，本文件只覆盖
 * **删面板链路**还需要的那部分协议：
 * - `panelListUrl` / `panelUrl`（列 + 删的 URL 形状，scope 必传的坑）
 * - `parsePanelList`（GET /v2/panels 返回规范化，remark 两种位置都认）
 * - `pickManagedPanel`（按 remark 前缀认领自己的面板，绝不碰用户手工建的）
 * - `panelErrorOf`（错误码分支）
 * - `clipPanelText` / `panelTextWidth`（**仍在用**：菜单名按显示宽度截到 10 宽，
 *   见 bot-qqbot-protocol 的 menuBody 与 bot-channel-row 的按钮标签）
 *
 * 2026-12-04 lead 真实 API 实测：平台按**显示宽度**限额（汉字 2 宽），
 * 15 汉字 desc OK / 16 汉字 → 40030013；7 汉字 name OK / 8 汉字 → 40030013。
 * 另：平台会吞掉 name 开头的 `/`，是平台行为，代码不补救。
 */
import { describe, expect, it } from "vitest";

import {
  clipPanelText,
  panelErrorOf,
  panelListUrl,
  panelUrl,
  parsePanelList,
  panelTextWidth,
  pickManagedPanel,
  QQBOT_API_BASE,
  QQBOT_PANEL_REMARK_PREFIX,
  QQBOT_PANEL_SCOPES,
} from "./bot-qqbot-protocol.js";

describe("面板作用域与 remark 前缀（删面板链路仍在用）", () => {
  it("只清理 c2c / group 两种 scope", () => {
    // channel/dm 只能 target_type=all，本插件不涉及频道与私信场景。
    expect([...QQBOT_PANEL_SCOPES]).toEqual(["c2c", "group"]);
  });

  it("remark 前缀是认领托管面板的唯一依据，且与菜单指纹共用同一命名空间", () => {
    expect(QQBOT_PANEL_REMARK_PREFIX).toBe("as-one:commands:");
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

  it("连续空白折叠成单个空格并 trim（菜单/按钮文本不因换行错位）", () => {
    expect(clipPanelText("  总结 \n  会话  ", 30)).toBe("总结 会话");
  });
});

describe("URL 构造（只剩列表与删除）", () => {
  it("列表 URL 必须带 ?scope=（官方必传，漏传 40030011）；删除按 id 编码", () => {
    expect(panelListUrl("c2c")).toBe(`${QQBOT_API_BASE}/v2/panels?scope=c2c`);
    expect(panelListUrl("c2c")).toContain("?scope=c2c");
    expect(panelListUrl("group")).toBe(`${QQBOT_API_BASE}/v2/panels?scope=group`);
    expect(panelUrl("p 1/2")).toBe(`${QQBOT_API_BASE}/v2/panels/p%201%2F2`);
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

describe("pickManagedPanel（靠 remark 认领自己的面板，删面板的前提）", () => {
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

  it("菜单指纹（menu: 前缀）不会被当成面板认领", () => {
    // 两种托管物共用 as-one:commands: 前缀，认领必须再带上 scope 段。
    const panels = [{ id: "m", remark: `${QQBOT_PANEL_REMARK_PREFIX}menu:1:2` }];
    expect(pickManagedPanel(panels, "c2c")).toBeNull();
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
