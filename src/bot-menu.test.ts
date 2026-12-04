/**
 * 自定义菜单同步 + 旧指令面板清理（task-102 G 项，用户 m25000 定案）。
 *
 * 关键语义：
 * - 指纹未变 → 一次写请求都不发（5 QPM 很紧）；
 * - PUT /v2/menu，body 三条固定菜单；
 * - 失败不抛（fail-open），原因落在返回值里；
 * - 清旧面板时 GET /v2/panels **必须带 scope**（漏传 40030011），且只删自己认领的。
 */
import { describe, expect, it, vi } from "vitest";

import { deleteManagedPanels, ensureGatewayMenu } from "./bot-menu.js";

const TOKEN = "tok-secret";
const authOk = { Authorization: `QQBot ${TOKEN}` };

/** 假 fetchJson：按 URL 返回预设响应，并记录每次调用。 */
function fakeFetch(routes: Record<string, unknown>) {
  const calls: Array<{ url: string; init: { method: string; body?: string } }> = [];
  const fetchJson = vi.fn(async (url: string, init: { method: string; body?: string }) => {
    calls.push({ url, init });
    const key = `${init.method} ${url}`;
    if (key in routes) return routes[key];
    // 前缀匹配（/v2/panels/{id} 需要按前缀回）
    for (const [k, v] of Object.entries(routes)) {
      const [m, u] = k.split(" ");
      if (m === init.method && url.startsWith(u!)) return v;
    }
    throw new Error(`unexpected ${key}`);
  });
  return { fetchJson, calls };
}

describe("ensureGatewayMenu：PUT /v2/menu", () => {
  it("指纹相同 → 跳过写（一次请求都不发）", async () => {
    const { fetchJson, calls } = fakeFetch({});
    const r = await ensureGatewayMenu({
      token: TOKEN,
      fingerprint: "123:456",
      previousFingerprint: "123:456",
      fetchJson,
    });
    expect(r).toEqual({ status: "unchanged", items: 3 });
    expect(calls).toHaveLength(0);
  });

  it("指纹为空（强制重写）→ 即使 previous 相同也写", async () => {
    const { fetchJson, calls } = fakeFetch({ "PUT https://api.bot.qq.com/v2/menu": {} });
    const r = await ensureGatewayMenu({ token: TOKEN, fingerprint: "", previousFingerprint: "", fetchJson });
    expect(r).toEqual({ status: "updated", items: 3 });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.init.method).toBe("PUT");
  });

  it("首次同步（previous 空）→ 写一次，body 是三条固定菜单", async () => {
    const { fetchJson, calls } = fakeFetch({ "PUT https://api.bot.qq.com/v2/menu": {} });
    const r = await ensureGatewayMenu({ token: TOKEN, fingerprint: "1:2", previousFingerprint: "", fetchJson });
    expect(r.status).toBe("updated");
    expect(calls).toHaveLength(1);
    const body = JSON.parse(calls[0]!.init.body!) as { menu: { items: Array<{ name: string }> } };
    expect(body.menu.items.map((i) => i.name)).toEqual(["会话列表", "总结", "接收通知"]);
    // 鉴权头带 token（这是唯一需要 token 的地方，日志/返回值都不含它）。
    expect((calls[0]!.init as unknown as { headers: unknown }).headers).toMatchObject(authOk);
  });

  it("接口报错 → status=failed + 原文，不抛", async () => {
    const { fetchJson } = fakeFetch({
      "PUT https://api.bot.qq.com/v2/menu": { err_code: 40030013, err_message: "菜单项超过上限" },
    });
    const r = await ensureGatewayMenu({ token: TOKEN, fingerprint: "1:2", previousFingerprint: "", fetchJson });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("40030013");
    expect(r.error).toContain("菜单项超过上限");
  });

  it("fetch 抛错 → status=failed + 原文，不抛", async () => {
    const fetchJson = vi.fn(async () => {
      throw new Error("network down");
    });
    const r = await ensureGatewayMenu({ token: TOKEN, fingerprint: "1:2", previousFingerprint: "", fetchJson });
    expect(r.status).toBe("failed");
    expect(r.error).toContain("network down");
  });

  it("结果/错误文本里不出现 token", async () => {
    const { fetchJson } = fakeFetch({
      "PUT https://api.bot.qq.com/v2/menu": { err_code: 40030014, err_message: "类型非法" },
    });
    const r = await ensureGatewayMenu({ token: TOKEN, fingerprint: "1:2", previousFingerprint: "", fetchJson });
    expect(JSON.stringify(r)).not.toContain(TOKEN);
  });
});

describe("deleteManagedPanels：删本插件托管的旧指令面板", () => {
  it("GET 每个 scope 都带 scope 参数（漏传会 40030011）", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { records: [] },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    await deleteManagedPanels({ token: TOKEN, fetchJson });
    const gets = calls.filter((c) => c.init.method === "GET");
    expect(gets).toHaveLength(2);
    for (const g of gets) expect(g.url).toContain("scope=");
  });

  it("只删 remark 命中本插件前缀的面板（不碰用户手工建的）", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": {
        records: [
          { panel_id: "mine-1", panel: { remark: "as-one:commands:c2c:1:2" } },
          { panel_id: "user-1", panel: { remark: "我自己建的" } },
        ],
      },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
      "DELETE https://api.bot.qq.com/v2/panels/mine-1": {},
    });
    const out = await deleteManagedPanels({ token: TOKEN, fetchJson });
    const deletes = calls.filter((c) => c.init.method === "DELETE");
    expect(deletes).toHaveLength(1);
    expect(deletes[0]!.url).toContain("mine-1");
    expect(out.find((r) => r.scope === "c2c")).toMatchObject({ status: "deleted", deleted: 1 });
  });

  it("没有托管面板 → status=none，不发 DELETE", async () => {
    const { fetchJson, calls } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { records: [] },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const out = await deleteManagedPanels({ token: TOKEN, fetchJson });
    expect(out.every((r) => r.status === "none")).toBe(true);
    expect(calls.filter((c) => c.init.method === "DELETE")).toHaveLength(0);
  });

  it("列表接口报错 → 该 scope failed + 原文，不抛；另一个 scope 照常处理", async () => {
    const { fetchJson } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { err_code: 40030011, err_message: "生效场景不合法" },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const out = await deleteManagedPanels({ token: TOKEN, fetchJson });
    const c2c = out.find((r) => r.scope === "c2c")!;
    expect(c2c.status).toBe("failed");
    expect(c2c.error).toContain("40030011");
    expect(out.find((r) => r.scope === "group")!.status).toBe("none");
  });

  it("DELETE 失败 → status=failed（尽量删完再报告）", async () => {
    const { fetchJson } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": {
        records: [{ panel_id: "mine-1", panel: { remark: "as-one:commands:c2c:x" } }],
      },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
      "DELETE https://api.bot.qq.com/v2/panels/mine-1": { err_code: 40030016, err_message: "必填缺失" },
    });
    const out = await deleteManagedPanels({ token: TOKEN, fetchJson });
    expect(out.find((r) => r.scope === "c2c")).toMatchObject({ status: "failed", deleted: 0 });
  });

  it("结果里不出现 token", async () => {
    const { fetchJson } = fakeFetch({
      "GET https://api.bot.qq.com/v2/panels?scope=c2c": { err_code: 40030011, err_message: "bad" },
      "GET https://api.bot.qq.com/v2/panels?scope=group": { records: [] },
    });
    const out = await deleteManagedPanels({ token: TOKEN, fetchJson });
    expect(JSON.stringify(out)).not.toContain(TOKEN);
  });
});
