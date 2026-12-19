/**
 * minimax 插件 usage/checkin 路径的 401 自动续期（2026-12-16，零网络假 fetch）。
 *
 * 用户报「总览页 MiniMax 签到查询失败、7565 未采集」：插件绑定后，额度/签到走
 * 插件 `auth.usage`/`auth.checkin` 钩子。token 约 12 小时过期，401 时 core 的
 * `probe_minimax_quota` / `minimaxSigninStatus` 内建 `onAuthExpired` 会续期并重试
 * 一次 —— 但插件钩子早先只拿 `(getAuth, hostFetch)`，没有续期能力。
 * 本测试锁住工厂层的**可选第三参 ctx.renewCredential** 已接通这两条路径。
 *
 * ⚠️ 工厂的 `auth.usage(getAuth)` 对外只收 getAuth 一参：ctx 由工厂在 `server()`
 * 里从 `options.renewCredential` + 账号快照构造，再传给 spec.usageOf 的第三参。
 * 所以这里把 renewCredential 注入在 `plugin.server({}, { fetch, renewCredential })`。
 */

import { describe, expect, it, vi } from "vitest";

interface Hooks {
  auth: {
    usage: (
      getAuth: () => Record<string, unknown> | Promise<Record<string, unknown>>,
    ) => Promise<Record<string, unknown>>;
    checkin: (
      getAuth: () => Record<string, unknown> | Promise<Record<string, unknown>>,
    ) => Promise<Record<string, unknown>>;
  };
}

interface BuiltinPlugin {
  server: (
    i: unknown,
    o?: Record<string, unknown>,
  ) => Hooks;
}

const ACCOUNT: Record<string, unknown> = {
  access: "mmoat_old",
  username: "1118",
  region: "cn",
  uuid: "uuid-1",
  device_id: "dev-1",
  kind: "oauth",
};

/** 假上游：前 firstCount 个请求回 401，之后回 200 JSON；记录所有 Authorization。 */
function makeUpstream(firstCount: number) {
  const authHeaders: string[] = [];
  const urls: string[] = [];
  let remaining = firstCount;
  const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
    urls.push(String(_url));
    authHeaders.push(String(new Headers(init?.headers).get("Authorization") ?? ""));
    if (remaining > 0) {
      remaining -= 1;
      return new Response('{"code":0,"msg":"denied"}', {
        status: 401,
        headers: { "content-type": "application/json" },
      });
    }
    // 两个上游形状都给「空但可解析」的 body（parse 对空对象宽容）。
    return new Response("{}", { status: 200, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchFn, authHeaders, urls };
}

async function load(renewCredential?: (username: string) => Promise<{ access: string } | null>): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-minimax.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

async function hooksOf(
  hostFetch: typeof fetch,
  renewCredential?: (username: string) => Promise<{ access: string } | null>,
): Promise<Hooks> {
  const plugin = await load();
  return plugin.server(
    {},
    {
      fetch: hostFetch,
      ...(renewCredential ? { renewCredential } : {}),
    },
  );
}

describe("minimax usage/checkin 的 401 续期（工厂 ctx.renewCredential）", () => {
  it("usage：401 → renewCredential(username) → 用新 token 重探一次（返回窗口，不再 401）", async () => {
    const up = makeUpstream(1);
    const renewed: string[] = [];
    const hooks = await hooksOf(up.fetchFn, async (username) => {
      renewed.push(username);
      return { access: "mmoat_new" };
    });
    const result = await hooks.auth.usage(async () => ACCOUNT);
    expect(result).toBeTruthy();
    expect(renewed).toEqual(["1118"]);
    // 至少打到上游两次：旧 token 401 → 新 token 重试。
    expect(up.urls.length).toBeGreaterThanOrEqual(2);
    expect(up.authHeaders).toContain("Bearer mmoat_new");
  });

  it("checkin：401 → renewCredential(username) → 新 token 重查一次（不抛签权失败）", async () => {
    const up = makeUpstream(1);
    const renewed: string[] = [];
    const hooks = await hooksOf(up.fetchFn, async (username) => {
      renewed.push(username);
      return { access: "mmoat_new" };
    });
    const result = await hooks.auth.checkin(async () => ACCOUNT);
    expect(result).toBeTruthy();
    expect(renewed).toEqual(["1118"]);
    expect(up.authHeaders).toContain("Bearer mmoat_new");
  });

  it("usage：续期失败（renewCredential 抛错）→ 如实抛，错误带真实原因", async () => {
    const up = makeUpstream(5);
    const hooks = await hooksOf(up.fetchFn, async () => {
      throw new Error("minimax 续期被拒(HTTP 400): invalid_grant —— 需重新授权");
    });
    await expect(hooks.auth.usage(async () => ACCOUNT)).rejects.toThrow(/invalid_grant/);
  });

  it("usage：无续期通道（不注入 renewCredential）→ 401 原样报错（不吞错）", async () => {
    const up = makeUpstream(5);
    const hooks = await hooksOf(up.fetchFn);
    await expect(hooks.auth.usage(async () => ACCOUNT)).rejects.toThrow(/鉴权失败|401/);
  });

  it("usage：200 正常响应不触发续期（网络抖动也不浪费 refresh）", async () => {
    const up = makeUpstream(0); // 全部 200
    let called = 0;
    const hooks = await hooksOf(up.fetchFn, async () => {
      called += 1;
      return { access: "mmoat_new" };
    });
    const result = await hooks.auth.usage(async () => ACCOUNT);
    expect(result).toBeTruthy();
    expect(called).toBe(0);
    expect(up.authHeaders.every((h) => h === "Bearer mmoat_old")).toBe(true);
  });

  it("usage：membership 应答带 op_group_id → 随返回带回（宿主据此回填 raw，task-25）", async () => {
    // 判重链第 1 级只认 raw.opGroupId —— probe 每轮打 membership，这里把
    // op_group_id 随 usage 回给宿主，宿主回填写进历史座位（用户实测同账号
    // 重登堆 #N 的根因就是历史行没这个字段）。
    const fetchFn = vi.fn(async (url: string | URL | Request) => {
      const text = String(url);
      const json = (body: unknown) =>
        new Response(JSON.stringify(body), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      if (text.includes("get_membership_info")) {
        return json({
          data: {
            plan_name: "Max",
            op_credit_summary: { total_remaining_amount: "4736.295" },
            op_group_id: "2113583107994030795",
          },
        });
      }
      if (text.includes("credit/details")) return json({ data: { details: [] } });
      return json({});
    }) as unknown as typeof fetch;
    const hooks = await hooksOf(fetchFn);
    const result = (await hooks.auth.usage(async () => ACCOUNT)) as {
      opGroupId?: string;
      windows: unknown[];
    };
    expect(result.opGroupId).toBe("2113583107994030795");
    expect(result.windows).toHaveLength(1);
  });
});
