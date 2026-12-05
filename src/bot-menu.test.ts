/**
 * 只读读取自定义菜单 / 指令面板（task-117，用户 m21111 / m21115 定案）。
 *
 * 关键语义：
 * - **只发 GET**（PUT/DELETE 写路径已删，这里钉住「绝不发写请求」）；
 * - GET /v2/panels **必须带 scope**（漏传 40030011），逐 scope 独立读取；
 * - 顶层 menu 失败不抛（fail-open，错误记进返回值），单 scope 失败不拖垮整体；
 * - token / getToken 两种入参都接；结果里绝不出现 token。
 */
import { describe, expect, it, vi } from "vitest";

import { readGatewayMenu } from "./bot-menu.js";

const TOKEN = "tok-secret";
const authOk = { Authorization: `QQBot ${TOKEN}` };

/** 假 fetchJson：按「METHOD URL」返回预设响应，并记录每次调用。 */
function fakeFetch(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; init: { method: string; body?: string } }> = [];
  const fetchJson = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    calls.push({ url, init });
    const key = `${init.method} ${url}`;
    if (key in routes) return routes[key];
    throw new Error(`unexpected ${key}`);
  });
  return { fetchJson, calls };
}

const MENU_BODY = { menu: { items: [{ type: "send_message", name: "总结", send_message: "/总结" }] } };

describe("readGatewayMenu：只读读取菜单与面板", () => {
  it("GET /v2/menu + 逐 scope GET /v2/panels（scope 必传），全部成功 → 原始 body 原样返回", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/menu": MENU_BODY,
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { records: [{ panel_id: "p1" }] },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const r = await readGatewayMenu({ token: TOKEN, fetchJson });
    expect(r.menu).toEqual(MENU_BODY);
    expect(r.panels).toEqual([
      { scope: "c2c", resp: { records: [{ panel_id: "p1" }] } },
      { scope: "group", resp: { records: [] } },
    ]);
    // 只发 GET：写请求一次都不允许有（用户 m21111 定案）。
    expect(calls.every((c) => c.init.method === "GET")).toBe(true);
    expect(calls).toHaveLength(3);
    for (const c of calls.filter((c) => c.url.includes("/v2/panels"))) expect(c.url).toContain("scope=");
    // 鉴权头带 token；返回值里绝不出现 token。
    expect((calls[0]!.init as unknown as { headers: unknown }).headers).toMatchObject(authOk);
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });

  it("token 缺失但给了 getToken → 走回调；getToken 抛错 → 整体 fail-open 不抛", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/menu": MENU_BODY,
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { records: [] },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const ok = await readGatewayMenu({ getToken: async () => TOKEN, fetchJson });
    expect(ok.menu).toEqual(MENU_BODY);
    expect(calls).toHaveLength(3);

    const bad = await readGatewayMenu({
      getToken: async () => {
        throw new Error("credential read failed");
      },
      fetchJson,
    });
    expect(JSON.stringify(bad.menu)).toContain("credential read failed");
    expect(bad.panels).toEqual([]);
    expect(JSON.stringify(bad)).not.toContain(TOKEN);
  });

  it("token / getToken 都缺失 → fail-open，不发任何请求", async () => {
    const { fetchJson, calls } = fakeFetch({});
    const r = await readGatewayMenu({ fetchJson });
    expect(JSON.stringify(r.menu)).toContain("access_token");
    expect(calls).toHaveLength(0);
  });

  it("顶层菜单接口报错 → menu = {error}，不抛；面板照常读（fail-open）", async () => {
    const { fetchJson } = fakeFetch({
      "GET https://api.bot.qq.com/v2/menu": { err_code: 500, err_message: "internal" },
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { records: [{ panel_id: "p1" }] },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const r = await readGatewayMenu({ token: TOKEN, fetchJson });
    expect(JSON.stringify(r.menu)).toContain("internal");
    expect(r.panels.find((p) => p.scope === "c2c")!.resp).toEqual({ records: [{ panel_id: "p1" }] });
  });

  it("单个 scope 失败 → 只落自己的 error，其它 scope 照常（不拖垮整体）", async () => {
    const { fetchJson } = fakeFetch({
      "GET https://api.bot.qq.com/v2/menu": MENU_BODY,
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { err_code: 40030011, err_message: "生效场景不合法" },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const r = await readGatewayMenu({ token: TOKEN, fetchJson });
    const c2c = r.panels.find((p) => p.scope === "c2c")!;
    expect(c2c.error).toContain("40030011");
    expect(c2c.resp).toBeUndefined();
    expect(r.panels.find((p) => p.scope === "group")!.resp).toEqual({ records: [] });
  });

  it("fetch 抛错（网络层）→ 同样 fail-open 落 error，不抛", async () => {
    const fetchJson = vi.fn(async () => {
      throw new Error("network down");
    });
    const r = await readGatewayMenu({ token: TOKEN, fetchJson });
    expect(JSON.stringify(r.menu)).toContain("network down");
    expect(r.panels.every((p) => (p.error ?? "").includes("network down"))).toBe(true);
  });

  it("scopes 可自定义（settings-page 传什么就读什么）", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/menu": MENU_BODY,
      "GET https://api.bot.qq.com/v2/panels?scope=channel": { records: [] },
    });
    const r = await readGatewayMenu({ token: TOKEN, fetchJson, scopes: ["channel"] });
    expect(r.panels).toHaveLength(1);
    expect(r.panels[0]!.scope).toBe("channel");
    expect(calls.filter((c) => c.url.includes("/v2/panels"))).toHaveLength(1);
  });
});
