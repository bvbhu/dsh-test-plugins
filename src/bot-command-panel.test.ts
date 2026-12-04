/**
 * 指令面板同步流程单测（task-71 B 项）。
 *
 * 钉住「按需同步」的关键语义：
 * - 指纹没变 → 一块写请求都不发（官方写接口 10 QPM，且并发会 40030009）；
 * - 有托管面板 → PUT，没有 → POST；
 * - 面板总数撞 20 上限 → 不盲写，直接 failed 并给出可操作提示；
 * - 列表接口失败 → 两块都 failed（不猜 id）；
 * - 单个 scope 失败不影响另一个 scope。
 *
 * 全部走注入的假 fetchJson：**不发真实网络**，URL 常量也只做断言用。
 */
import { describe, expect, it } from "vitest";

import {
  ensureCommandPanels,
  type PanelFetchJson,
} from "./bot-command-panel.js";
import {
  panelCreateUrl,
  panelListUrl,
  panelRemark,
  panelUrl,
  QQBOT_PANEL_REMARK_PREFIX,
  type QqbotPanelScope,
} from "./bot-qqbot-protocol.js";

/** 调用记录（方法 + URL + body），用于断言「到底发了什么、发了几次」。 */
interface Call {
  url: string;
  method: string;
  auth: string | undefined;
  body: string | undefined;
}

/** 假 fetchJson：按 URL + 方法返回预设响应，并记录每次调用。 */
function fakeFetch(
  routes: Array<{ match: (url: string, method: string) => boolean; reply: unknown | (() => unknown) }>,
): { fetchJson: PanelFetchJson; calls: Call[] } {
  const calls: Call[] = [];
  const fetchJson: PanelFetchJson = async (url, init) => {
    calls.push({
      url,
      method: init.method,
      auth: init.headers?.Authorization,
      body: init.body,
    });
    for (const r of routes) {
      if (r.match(url, init.method)) {
        return typeof r.reply === "function" ? (r.reply as () => unknown)() : r.reply;
      }
    }
    throw new Error(`未预设的请求：${init.method} ${url}`);
  };
  return { fetchJson, calls };
}

const EMPTY_LIST = { records: [], total: 0 };
const token = "tok-panel-123";
/** 列表接口按 scope 分别请求（task-84：漏 scope 会 40030011）。 */
const listMatch = (scope: QqbotPanelScope) => (url: string, method: string): boolean =>
  method === "GET" && url === panelListUrl(scope);

describe("ensureCommandPanels：新建面板", () => {
  it("列表为空 → 两块各 POST 一次，body 带 scope/target_type=all/items/remark", async () => {
    const { fetchJson, calls } = fakeFetch([
      { match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m), reply: EMPTY_LIST },
      { match: (u, m) => u === panelCreateUrl() && m === "POST", reply: { panel: { panel_id: "new" } } },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [{ route: "private:o1", session: "sess-a" }],
      titleOf: (id) => (id === "sess-a" ? "会话甲" : ""),
      fingerprint: "100:50",
      fetchJson,
    });

    expect(results).toEqual([
      { scope: "c2c", status: "updated", items: 3 },
      { scope: "group", status: "updated", items: 3 },
    ]);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(2);
    expect(posts.every((c) => c.url === panelCreateUrl())).toBe(true);
    // 鉴权与发消息同款：`QQBot {access_token}`
    expect(calls.every((c) => c.auth === `QQBot ${token}`)).toBe(true);

    const bodies = posts.map((c) => JSON.parse(c.body ?? "{}") as Record<string, unknown>);
    expect(bodies.map((b) => b.scope)).toEqual(["c2c", "group"]);
    expect(bodies.every((b) => b.target_type === "all")).toBe(true);
    const panel = bodies[0]!.panel as { items: Array<{ name: string }>; remark: string };
    expect(panel.items.map((i) => i.name)).toEqual(["/绑定", "/总结", "/总结 会话甲"]);
    expect(panel.remark).toBe(panelRemark("c2c", "100:50"));
    // 回归：列表 URL 必须带 scope（task-84；漏传 → 40030011，两块都 failed）
    const gets = calls.filter((c) => c.method === "GET");
    expect(gets.map((c) => c.url)).toEqual([panelListUrl("c2c"), panelListUrl("group")]);
    expect(gets.every((c) => c.url.includes("?scope="))).toBe(true);
    expect(gets[0]!.url).toContain("?scope=c2c");
  });
});

describe("ensureCommandPanels：指纹未变则跳过写", () => {
  it("托管面板 remark 与当前指纹一致 → unchanged，且只有 GET 一次", async () => {
    const fp = "100:50";
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: {
          records: [
            { panel_id: "p-c2c", remark: panelRemark("c2c", fp) },
            { panel_id: "p-group", remark: panelRemark("group", fp) },
          ],
          total: 2,
        },
      },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: fp,
      fetchJson,
    });
    expect(results).toEqual([
      { scope: "c2c", status: "unchanged", items: 2 },
      { scope: "group", status: "unchanged", items: 2 },
    ]);
    // 关键：每个 scope 只查一次、没有任何写请求（省 10 QPM 额度，也避开 40030009 并发冲突）
    expect(calls).toHaveLength(2);
    expect(calls.every((c) => c.method === "GET")).toBe(true);
    expect(calls.map((c) => c.url)).toEqual([panelListUrl("c2c"), panelListUrl("group")]);
  });

  it("指纹变了 → PUT 已有面板（不新建，避免撞 20 个上限）", async () => {
    const oldFp = "1:1";
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: {
          records: [
            { panel_id: "p-c2c", remark: panelRemark("c2c", oldFp) },
            { panel_id: "p-group", remark: panelRemark("group", oldFp) },
          ],
          total: 2,
        },
      },
      { match: (_u, m) => m === "PUT", reply: { panel: { panel_id: "p" } } },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "2:2",
      fetchJson,
    });
    expect(results.map((r) => r.status)).toEqual(["updated", "updated"]);
    const puts = calls.filter((c) => c.method === "PUT");
    expect(puts.map((c) => c.url)).toEqual([panelUrl("p-c2c"), panelUrl("p-group")]);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(0);
    // PUT 后的 remark 已是新指纹
    expect((JSON.parse(puts[0]!.body ?? "{}") as { panel: { remark: string } }).panel.remark).toBe(
      panelRemark("c2c", "2:2"),
    );
  });

  it("fingerprint 空串 = 强制刷新：即使 remark 前缀命中也要重写", async () => {
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: { records: [{ panel_id: "p-c2c", remark: panelRemark("c2c", "") }], total: 1 },
      },
      { match: (_u, m) => m === "PUT", reply: {} },
      { match: (_u, m) => m === "POST", reply: {} },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "",
      fetchJson,
    });
    expect(results.map((r) => r.status)).toEqual(["updated", "updated"]);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(1);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });
});

describe("ensureCommandPanels：失败分支（永不抛）", () => {
  it("列表接口 40030009 → 两块都 failed，一个写请求都不发", async () => {
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: { err_code: 40030009, err_message: "panel is operating" },
      },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      fetchJson,
    });
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.status === "failed")).toBe(true);
    expect(results[0]!.error).toContain("40030009");
    expect(calls).toHaveLength(2); // 每个 scope 各查一次，一个写请求都没发
  });

  it("面板已达 20 个 → failed 带可操作提示（不盲 POST 撞 40030013）", async () => {
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: { records: Array.from({ length: 20 }, (_, i) => ({ panel_id: `p${i}` })), total: 20 },
      },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      fetchJson,
    });
    expect(results.every((r) => r.status === "failed")).toBe(true);
    expect(results[0]!.error).toContain("20");
    // 没有 POST/PUT：上限在前置判断里就挡住了
    expect(calls.filter((c) => c.method !== "GET")).toHaveLength(0);
  });

  it("POST 返回 40030020（内容安全）→ 该 scope failed 且错误码透传，另一个 scope 不受影响", async () => {
    const { fetchJson } = fakeFetch([
      { match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m), reply: EMPTY_LIST },
      {
        match: (_u, m) => m === "POST",
        reply: (() => {
          let n = 0;
          return () => {
            n += 1;
            // 第一次（c2c）被内容安全拒，第二次（group）成功
            return n === 1 ? { err_code: 40030020, err_message: "content risk" } : { panel: { panel_id: "ok" } };
          };
        })(),
      },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      fetchJson,
    });
    expect(results[0]).toMatchObject({ scope: "c2c", status: "failed" });
    expect(results[0]!.error).toContain("40030020");
    expect(results[1]).toMatchObject({ scope: "group", status: "updated" });
  });

  it("fetch 抛网络错（不可达）→ failed 且 error 是异常文本，不冒泡", async () => {
    const fetchJson: PanelFetchJson = async () => {
      throw new Error("fetch failed: ECONNREFUSED 127.0.0.1:9");
    };
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      fetchJson,
    });
    expect(results).toHaveLength(2);
    expect(results.every((r) => r.status === "failed")).toBe(true);
    expect(results[0]!.error).toContain("ECONNREFUSED");
  });

  it("PUT 返回 40030009 → 该 scope failed，另一个 scope 仍按自己的结果返回", async () => {
    const fp = "9:9";
    const { fetchJson } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: {
          records: [
            { panel_id: "p-c2c", remark: panelRemark("c2c", "old") },
            { panel_id: "p-group", remark: panelRemark("group", fp) },
          ],
          total: 2,
        },
      },
      {
        match: (u, m) => u === panelUrl("p-c2c") && m === "PUT",
        reply: { err_code: 40030009, err_message: "operating" },
      },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: fp,
      fetchJson,
    });
    expect(results[0]).toMatchObject({ scope: "c2c", status: "failed" });
    expect(results[0]!.error).toContain("40030009");
    // group 指纹本来就一致 → unchanged
    expect(results[1]).toMatchObject({ scope: "group", status: "unchanged" });
  });
});

describe("ensureCommandPanels：认领边界", () => {
  it("后台手工面板（无本插件 remark）不被改，另建自己的", async () => {
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: { records: [{ panel_id: "handmade", remark: "运营菜单" }], total: 1 },
      },
      { match: (_u, m) => m === "POST", reply: { panel: { panel_id: "mine" } } },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      fetchJson,
    });
    expect(results.every((r) => r.status === "updated")).toBe(true);
    // 绝不 PUT 别人那块
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(2);
  });

  it("remark 前缀相同但 scope 不同（c2c vs group）各认各的", async () => {
    const fp = "5:5";
    const { fetchJson, calls } = fakeFetch([
      {
        match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m),
        reply: {
          records: [{ panel_id: "p-c2c", remark: `${QQBOT_PANEL_REMARK_PREFIX}c2c:${fp}` }],
          total: 1,
        },
      },
      { match: (_u, m) => m === "PUT", reply: {} },
      { match: (_u, m) => m === "POST", reply: {} },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: fp,
      fetchJson,
    });
    expect(results).toEqual([
      { scope: "c2c", status: "unchanged", items: 2 },
      { scope: "group", status: "updated", items: 2 },
    ]);
    expect(calls.filter((c) => c.method === "PUT")).toHaveLength(0);
    expect(calls.filter((c) => c.method === "POST")).toHaveLength(1);
  });

  it("只同步指定 scope 时只发那一块请求", async () => {
    const { fetchJson, calls } = fakeFetch([
      { match: (u, m) => listMatch("c2c")(u, m) || listMatch("group")(u, m), reply: EMPTY_LIST },
      { match: (_u, m) => m === "POST", reply: {} },
    ]);
    const results = await ensureCommandPanels({
      token,
      bindings: [],
      titleOf: () => "",
      fingerprint: "1:1",
      scopes: ["group"],
      fetchJson,
    });
    expect(results).toEqual([{ scope: "group", status: "updated", items: 2 }]);
    const posts = calls.filter((c) => c.method === "POST");
    expect(posts).toHaveLength(1);
    expect((JSON.parse(posts[0]!.body ?? "{}") as { scope: string }).scope).toBe("group");
  });
});
