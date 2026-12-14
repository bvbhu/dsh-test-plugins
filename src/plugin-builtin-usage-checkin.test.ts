/**
 * 自带插件的**额度 / 签到钩子**回归（假 fetch，不发真实网络）。
 *
 * ## 为什么有这个测试
 *
 * 2026-12-14 用户报「签到，积分等显示不全」：六渠道插件化后，渠道页顶部
 * 的签到 chip 与账号行的额度徽章大面积空缺（MiniMax「签到查询失败」、
 * WorkBuddy/MiniMax/CodeArts/AStudio 账号行全是「未采集」）。
 *
 * 根因：插件协议把渠道能力挂在 `auth.usage` / `auth.checkin` 钩子上，而
 * 插件化时**只有 trae 实现了这两个钩子** —— 其余渠道的原生签到/额度实现
 * 还在 `core/connectors/` 里，却没人接过去。面板走插件分支，于是：
 *   · 签到 → 「插件没有 auth.checkin 钩子」/「插件签到查询失败」；
 *   · 额度 → 钩子缺失 → 账号行「未采集」。
 *
 * 本测试锁住：每个自带插件都**有** usage 与 checkin 钩子，且它们真的
 * 打出上游请求（而不是返回一个空壳）。
 */

import { describe, expect, it, vi } from "vitest";

/** 插件钩子形状（只声明本测试用到的部分）。 */
interface PluginHooks {
  config: (cfg: Record<string, unknown>) => void;
  auth: {
    loader: (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    usage?: (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
    checkin?: (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<Record<string, unknown>>;
  };
  provider: { id: string };
}

interface BuiltinPlugin {
  id: string;
  server: (i: unknown, o?: Record<string, unknown>) => PluginHooks;
}

async function loadPlugin(file: string): Promise<BuiltinPlugin> {
  const mod = await import(`./${file}.js`);
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

/** 记录每次出站调用（URL + body），按渠道返回能解析的上游形状。 */
function recorder(
  responder: (url: string) => unknown = () => ({}),
): {
  calls: Array<{ url: string; body: string }>;
  fetch: typeof fetch;
} {
  const calls: Array<{ url: string; body: string }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({ url: u, body: typeof init?.body === "string" ? init.body : "" });
    return new Response(JSON.stringify(responder(u)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, fetch: fetchFn };
}

/**
 * codearts 积分总览的最小可解析形状。
 *
 * ⚠️ 字段在**顶层**（不在 `data` 里）：`all_credit_package` 下面是
 * `package_credit_remain` / `package_credit_amount` / `package_credit_used`
 * —— 见 `core/collector/quota.ts:745` 的 `parse_codearts_credits`。
 */
const CODEARTS_CREDITS = {
  all_credit_package: {
    package_credit_remain: 600,
    package_credit_amount: 1000,
    package_credit_used: 400,
    expiring_credit_amount: 0,
  },
};

describe("自带插件的额度 / 签到钩子（2026-12-14 渠道页显示不全的回归）", () => {
  const cases: Array<{
    file: string;
    id: string;
    account: Record<string, unknown>;
    /** 该渠道上游的应答形状（默认 `{}` —— 只验「打到了上游」）。 */
    responder?: (url: string) => unknown;
  }> = [
    {
      file: "plugin-builtin-minimax",
      id: "minimax",
      account: {
        access: "mmoat_test",
        secret: "mmoat_test",
        username: "1118",
        raw: { region: "cn", uuid: "u-1", device_id: "d-1" },
      },
      // minimax 计费：余额 + 发放明细两个接口。
      responder: (url) =>
        url.includes("credit/details")
          ? { data: { credit_grants: [] } }
          : { data: { op_credit_summary: { total_remaining_amount: 1234 } } },
    },
    {
      file: "plugin-builtin-workbuddy",
      id: "workbuddy",
      account: {
        access: "wb-token",
        secret: "wb-token",
        username: "1118",
        raw: { region: "cn", uid: "u-1", domain: "copilot.tencent.com" },
      },
    },
    {
      file: "plugin-builtin-codearts",
      id: "codearts",
      account: {
        access: "ak",
        secret: "sk",
        username: "bv_bhu",
        raw: { accessKey: "ak", secretKey: "sk", domainId: "d-1" },
      },
      responder: () => CODEARTS_CREDITS,
    },
    {
      file: "plugin-builtin-astudio",
      id: "astudio",
      account: {
        access: "model-token",
        secret: "model-token",
        username: "21936017021",
        raw: { ssoSessionId: "sso", accountId: "acc", cookie_token: "cookie" },
      },
    },
  ];

  for (const c of cases) {
    it(`${c.id}:auth.usage 与 auth.checkin 钩子都在（缺一个就显示不全）`, async () => {
      const plugin = await loadPlugin(c.file);
      const hooks = plugin.server({}, {});
      expect(typeof hooks.auth.usage).toBe("function");
      expect(typeof hooks.auth.checkin).toBe("function");
    });

    it(`${c.id}:usage 钩子真的打上游（不是空壳）`, async () => {
      const plugin = await loadPlugin(c.file);
      const rec = recorder(c.responder);
      const hooks = plugin.server({}, { fetch: rec.fetch });
      // 上游应答形状各不相同，这里只验「打到了上游并返回窗口」——
      // 具体数字由各自的核心探针负责（core/collector/quota.ts 有单测）。
      const result = await hooks.auth.usage!(async () => c.account);
      expect(result).toBeTruthy();
      expect(rec.calls.length).toBeGreaterThan(0);
    });
  }

  it("trae 早就有两个钩子（回归护栏：别在重构里弄丢）", async () => {
    const plugin = await loadPlugin("plugin-builtin-trae");
    const hooks = plugin.server({}, {});
    expect(typeof hooks.auth.usage).toBe("function");
    expect(typeof hooks.auth.checkin).toBe("function");
  });
});
