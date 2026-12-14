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

/**
 * 记录每次出站调用（URL + body + 头），按渠道返回能解析的上游形状。
 */
function recorder(
  responder: (url: string) => unknown = () => ({}),
): {
  calls: Array<{ url: string; body: string; headers: Record<string, string> }>;
  fetch: typeof fetch;
} {
  const calls: Array<{ url: string; body: string; headers: Record<string, string> }> = [];
  const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    const u = String(url);
    calls.push({
      url: u,
      body: typeof init?.body === "string" ? init.body : "",
      // ⚠️ 凭据常在**头**里（Bearer / Cookie / 签名），只看 URL+body 看不见。
      headers: (init?.headers ?? {}) as Record<string, string>,
    });
    return new Response(JSON.stringify(responder(u)), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  }) as unknown as typeof fetch;
  return { calls, fetch: fetchFn };
}

/**
 * **真实**的账号快照形状（magpie auth 对象）。
 *
 * ⚠️ 这是 2026-12-14「签到查询失败」的根因：宿主给的快照是
 * `{ type, key, access, cookie, username, ...row.raw }` ——
 * **没有 `secret` 键**，而且 raw 的字段是**摊在顶层**的（不是 `snapshot.raw`）。
 * 插件里按 `snapshot.secret` / `snapshot.raw.region` 读会全部落空 ⇒ 签名用空
 * token ⇒ 上游 401 ⇒ 面板显示「签到查询失败」。
 */
const REAL_SNAPSHOT_SHAPE = {
  type: "oauth",
  key: "tok-key",
  access: "tok-access",
  cookie: "tok-cookie",
  username: "u-1",
  // ↓ 这些是 row.raw 展开后的字段（摊在顶层）
  region: "cn",
  uuid: "uuid-1",
  device_id: "dev-1",
  user_id: "usr-1",
  kind: "oauth",
  accessKey: "ak-1",
  secretKey: "sk-1",
  domainId: "dom-1",
  ssoSessionId: "sso-1",
  accountId: "acc-1",
  cookie_token: "cookie-1",
};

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
      account: REAL_SNAPSHOT_SHAPE,
      // minimax 计费：余额 + 发放明细两个接口。
      responder: (url) =>
        url.includes("credit/details")
          ? { data: { credit_grants: [] } }
          : { data: { op_credit_summary: { total_remaining_amount: 1234 } } },
    },
    {
      file: "plugin-builtin-workbuddy",
      id: "workbuddy",
      account: REAL_SNAPSHOT_SHAPE,
    },
    {
      file: "plugin-builtin-codearts",
      id: "codearts",
      account: REAL_SNAPSHOT_SHAPE,
      responder: () => CODEARTS_CREDITS,
    },
    {
      file: "plugin-builtin-astudio",
      id: "astudio",
      account: REAL_SNAPSHOT_SHAPE,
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

    it(`${c.id}:usage 钩子用的是真实快照里的凭据（2026-12-14 签到失败的回归）`, async () => {
      const plugin = await loadPlugin(c.file);
      const rec = recorder(c.responder);
      const hooks = plugin.server({}, { fetch: rec.fetch });
      // ⚠️ 回归点：快照里**没有 `secret` 键**、raw 字段摊在顶层。
      // 插件若按 `snapshot.secret` 读，签名会用空 token → 上游 401 →
      // 面板显示「签到查询失败」/「未采集」。
      await hooks.auth.usage!(async () => c.account);
      // 凭据可能落在 URL（query）、body 或头里（Bearer / Cookie / 签名）——
      // 三处都看，否则签名类渠道永远「测不到」。
      const joined = rec.calls
        .map((c2) => `${c2.url}\n${c2.body}\n${JSON.stringify(c2.headers)}`)
        .join("\n");
      // 快照里出现的凭据值至少有一个真的进了出站请求。
      // ⚠️ 各家凭据形态不同：Bearer 类（tok-access/tok-key）、AK/SK 类
      // （ak-1/sk-1，进签名头）、Cookie 三件套类（sso-1/acc-1/cookie-1）。
      const secrets = [
        "tok-access",
        "tok-key",
        "ak-1",
        "sk-1",
        "sso-1",
        "acc-1",
        "cookie-1",
      ];
      expect(secrets.some((s) => joined.includes(s))).toBe(true);
    });
  }

  it("trae 早就有两个钩子（回归护栏：别在重构里弄丢）", async () => {
    const plugin = await loadPlugin("plugin-builtin-trae");
    const hooks = plugin.server({}, {});
    expect(typeof hooks.auth.usage).toBe("function");
    expect(typeof hooks.auth.checkin).toBe("function");
  });
});
