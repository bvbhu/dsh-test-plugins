/**
 * 自带 SenseNova 插件单测 —— 纯 node，不发真实网络。
 *
 * 覆盖（继承了 codearts/trae 插件的探针形状）：
 * 1. 插件 default 导出形态（id 正确）；
 * 2. config 钩子声明 provider（含 npm/api，供桥推导方言）；
 * 3. auth.loader：改写 URL + 换 Bearer 头；
 * 4. 流式 / 非流式两种路径；
 * 5. 凭据缺失时 loader 抛错（fail-fast，与工厂一致，不静默空）；
 * 6. provider.models 目录；
 * 7. fetch 头里 content-type 不重复（防大小写并存合并 —— trae 插件踩过的坑）。
 */

import { describe, it, expect, vi } from "vitest";
import type { BuiltinChannelSpec } from "@as-one/core/src/plugin-protocol/builtin-factory.js";
import { quotaHub } from "@as-one/core/src/datahub/quota.js";
import { SENSENOVA_LOGIN_STATE } from "@as-one/core/src/config/credentials.js";
import { SENSENOVA_RESET_AT_HEADER } from "./plugin-builtin-sensenova.js";

/** 插件钩子形状（测试内局部类型，避免跨文件声明）。 */
type PluginAuthHooks = {
  loader: (
    getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
  ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
};
type PluginConfigHooks = {
  (cfg: Record<string, unknown>): void;
};
type BuiltinPlugin = {
  id: string;
  server: (
    input: unknown,
    options?: Record<string, unknown>,
  ) => Promise<Record<string, unknown>>;
};

const TEST_BASE = "https://token.sensenova.cn/v1";
const TEST_API_KEY = "sk-test-sensenova-key";

/** 假 fetch：记录请求，返回可编程的响应。 */
function makeRecorder() {
  const calls: Array<{ url: string; init: RequestInit }> = [];
  let respond: (req: Request) => Response | Promise<Response> = () =>
    new Response(JSON.stringify({ choices: [{ message: { content: "hi" } }] }), {
      status: 200,
      headers: { "content-type": "application/json" },
    });
  const fetch = async (input: RequestInfo | URL, init?: RequestInit) => {
    const url = typeof input === "string" ? input : input instanceof URL ? input.toString() : input.url;
    calls.push({ url, init: init ?? {} });
    const req = new Request(url, init);
    return respond(req);
  };
  fetch.calls = calls as unknown as typeof fetch & { calls: Array<{ url: string; init: RequestInit }> };
  (fetch as unknown as { setRespond: (fn: (req: Request) => Response | Promise<Response>) => void }).setRespond = (fn) => {
    respond = fn;
  };
  return fetch as unknown as typeof fetch & {
    calls: Array<{ url: string; init: RequestInit }>;
    setRespond: (fn: (req: Request) => Response | Promise<Response>) => void;
  };
}

async function loadPlugin(): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-sensenova.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

describe("插件：sensenova", () => {
  it("default 导出形态正确", async () => {
    const plugin = await loadPlugin();
    expect(plugin.id).toBe("sensenova");
    expect(typeof plugin.server).toBe("function");
  });

  it("config 钩子声明 provider（供桥推导方言）", async () => {
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch: makeRecorder() })) as Record<string, unknown>;
    const configHooks = hooks.config as PluginConfigHooks | undefined;
    expect(configHooks).toBeTruthy();
    const cfg = { provider: {} as Record<string, unknown> };
    configHooks!(cfg);
    const prov = cfg.provider["sensenova"] as Record<string, unknown>;
    expect(prov.npm).toBe("@ai-sdk/openai-compatible");
    expect(prov.api).toBe(TEST_BASE);
  });

  it("auth.loader 改写 URL + Bearer 头", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    expect(auth.baseURL).toBe(TEST_BASE);
    expect(typeof auth.fetch).toBe("function");
  });

  it("流式路径：插件 fetch 收到改写后的 URL 与 Bearer", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "deepseek-flash", messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    const call = fetch.calls[0];
    expect(call.url).toBe(`${TEST_BASE}/chat/completions`);
    const headers = new Headers(call.init.headers as HeadersInit);
    expect(headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
  });

  it("非流式路径同样改写 URL 与头", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ model: "glm-5.3", messages: [{ role: "user", content: "hi" }], stream: false }),
    });
    expect(fetch.calls[0].url).toBe(`${TEST_BASE}/chat/completions`);
    const headers = new Headers(fetch.calls[0].init.headers as HeadersInit);
    expect(headers.get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
  });

  it("凭据缺失时 loader 抛错（fail-fast）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<unknown>;
    await expect(loader(async () => ({ type: "api", key: "" }))).rejects.toThrow();
  });

  it("provider.models 返回空包装（无目录能力，不编假模型）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const providerHooks = hooks.provider as {
      models: (_provider: unknown, ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> }) => Promise<{ models: unknown[] }>;
    };
    const result = await providerHooks.models({}, { auth: Promise.resolve({ type: "api", key: TEST_API_KEY }) });
    // 2026-12-15 修「刷新模型列表出来 `extra`/`models` 两个假模型」:
    // 默认实现不再回 `extra`(=凭据 raw),无目录能力 = 空清单。
    expect(result).toEqual({ models: [] });
  });

  // ── 2026-12-15 用户报「卡头显示 1,111,501（5h 可用其实只有 31,501）」────────
  // 事故链：sensenova 的额度快照有两个写入口（插件路径 / 原生 snQuotaFetch），
  // 写的是**同一个缓存键** `sensenova/<username>`。两边口径必须**逐字一致**
  // （都用 display_window_of：5h/7d 取较小值 + 该窗口自己的 reset_at），
  // 否则「谁后写谁说了算」，卡头的数取决于刷新顺序而不是口径对错。
  // 这条测试钉住**插件路径**的输出；原生路径写的是同一个纯函数的结果。
  // ──────────────────────────────────────────────────────────────────────────
  it("usageOf：5h/7d 取较小值 + 该窗口自己的 resetsAt（与原生写入口径一致）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as {
      usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    };
    // 用户截图的真实数字：5h 剩 31,501（重置 1797335140 ≈ 19:45），
    // 7d 剩 1,111,501（重置 1797907540 ≈ 12-22）。
    const W5 = { limit: "120000", used: "88499", remaining: "31501", reset_at: "1797335140" };
    const W7 = { limit: "1200000", used: "88499", remaining: "1111501", reset_at: "1797907540" };
    fetch.setRespond(() =>
      new Response(
        JSON.stringify({
          plan: { name: "Free Plan" },
          pools: [{
            name: "通用积分池",
            pool_type: "default",
            grant_balance: "0",
            window_5h: W5,
            window_7d: W7,
          }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const res = (await authHooks.usage(async () => ({
      type: "api", key: TEST_API_KEY, username: "buhhuv",
      console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.y`,
    }))) as { windows: Array<{ amount?: number; limit?: number; resetsAt?: number }> };

    expect(res.windows).toHaveLength(1);
    const w = res.windows[0]!;
    // ⚠️ 主数字 = **较小值**（先见底的窗口才是真上限），绝不能是
    // grant+w7 的累加值 1,111,501 —— 那正是用户截图里的错误数字。
    expect(w.amount).toBe(31501);
    expect(w.limit).toBe(120000);
    // 到期 = **被选中窗口（5h）自己的**重置点，不是 7d 的 12-22。
    expect(w.resetsAt).toBe(1797335140);
  });

  // ── task-19（2026-12-19 用户痛点「不想反复登录」）：插件路径续期不落库 ──────
  // 事故链：usageOf 拿到新 console JWT / 新 refresh_token 只在内存用、不回给
  // 宿主写库 ⇒ 上轮换发 refresh_token 后库里旧值失效，每轮额度探测都重打
  // refresh → 回落密码重登 → 死循环「反复登录」。修法（宿主半落库，插件只报）：
  // 续期成功时回 signIn:"renewed" + 新令牌，宿主据此 vault.rotate rawPatch。
  // ──────────────────────────────────────────────────────────────────────────
  it("usageOf：JWT 过期 → refresh_token 续期成功 → 回 signIn:renewed + 新令牌（供宿主落库）", async () => {
    // ⚠️ 这条测的是**解冻态**的续期链路（冻结语义 2026-12-20 扩到 refresh
    // 续期后，默认冻结态会先命中冻结闸），故显式解冻再断言。
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = false;
    try {
      const fetch = makeRecorder();
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
      const authHooks = hooks.auth as {
        usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
      };
      const nowSec = Math.floor(Date.now() / 1000);
      const W5 = { limit: "120000", used: "88499", remaining: "31501", reset_at: "1797335140" };
      fetch.setRespond((req) => {
        // ① OIDC token 端点：refresh_token 换新 JWT（上游顺带轮换 refresh_token）。
        if (req.url.includes("/oauth2/token")) {
          return new Response(
            JSON.stringify({ access_token: `jwt-new-${nowSec + 3600}`, refresh_token: "rt-rotated-new" }),
            { status: 200, headers: { "content-type": "application/json" } },
          );
        }
        // ② pool-usage：用**新 JWT** 打（拿额度窗口）。
        return new Response(
          JSON.stringify({
            plan: { name: "Free Plan" },
            pools: [{ name: "通用积分池", pool_type: "default", grant_balance: "0", window_5h: W5 }],
          }),
          { status: 200, headers: { "content-type": "application/json" } },
        );
      });
      const res = (await authHooks.usage(async () => ({
        type: "api", key: TEST_API_KEY, username: "buhhuv",
        console_jwt: `x.${Buffer.from(JSON.stringify({ exp: nowSec - 10 })).toString("base64url")}.y`,
        console_refresh_token: "rt-old",
      }))) as {
        signIn?: string;
        renewed?: { consoleJwt?: string; consoleRefreshToken?: string };
        windows: Array<{ amount?: number }>;
      };

      // ⚠️ 续期成功必须回 renewed 标记 + **新**令牌（宿主据此写回 vault，下次
      // 探针直接用库里的新值，不再重打 refresh）。
      expect(res.signIn).toBe("renewed");
      expect(res.renewed?.consoleJwt).toBe(`jwt-new-${nowSec + 3600}`);
      expect(res.renewed?.consoleRefreshToken).toBe("rt-rotated-new");
      // 额度照常读（续期只是前置步骤，读数口径不变）。
      expect(res.windows[0]?.amount).toBe(31501);
      // 两次出站：一次 token 续期、一次 pool-usage。
      expect(fetch.calls).toHaveLength(2);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("usageOf：JWT 仍有效 → 不回 renewed（无需落库），signIn:kept", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as {
      usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    };
    fetch.setRespond(() =>
      new Response(
        JSON.stringify({
          pools: [{ pool_type: "default", window_5h: { limit: "120000", used: "0", remaining: "120000", reset_at: "1797335140" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const res = (await authHooks.usage(async () => ({
      type: "api", key: TEST_API_KEY, username: "buhhuv",
      console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.y`,
    }))) as { signIn?: string; renewed?: unknown };
    expect(res.signIn).toBe("kept");
    expect(res.renewed).toBeUndefined();
  });

  it("fetch 头里 content-type 不重复（防大小写并存合并）", async () => {
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as PluginAuthHooks;
    const loader = authHooks.loader as (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
    const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
    await auth.fetch(`${TEST_BASE}/chat/completions`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: "{}",
    });
    const headers = new Headers(fetch.calls[0].init.headers as HeadersInit);
    expect(headers.get("content-type")).toBe("application/json");
    expect(Array.from(headers.keys()).filter((k) => k.toLowerCase() === "content-type")).toHaveLength(1);
  });

  // ── task-32（用户 2026-12-14 定案）：恢复连接器内部 429 重试 ────────────────
  it("429 窗口型：同号同 body 内部重试，退避 5/10s，第 3 次成功", async () => {
    vi.useFakeTimers();
    try {
      let calls = 0;
      const hostFetch = makeRecorder();
      hostFetch.setRespond(() => {
        calls += 1;
        if (calls >= 3) {
          return new Response(JSON.stringify({ choices: [] }), { status: 200 });
        }
        return new Response(JSON.stringify({ error: { message: "rpm exhausted", code: "8" } }), { status: 429 });
      });
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch: hostFetch })) as Record<string, unknown>;
      const loader = (hooks.auth as PluginAuthHooks).loader as PluginAuthHooks["loader"];
      const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
      const body = JSON.stringify({ model: "deepseek-flash", messages: [] });
      const promise = auth.fetch(`${TEST_BASE}/chat/completions`, {
        method: "POST",
        headers: { "content-type": "application/json" },
        body,
      });
      // 两次 429 → 两次等待（5s + 10s）；把假时钟推进让循环继续。
      await vi.advanceTimersByTimeAsync(15_000);
      const res = await promise;
      expect(res.status).toBe(200);
      expect(calls).toBe(3);
      // 三次请求都发到同一个账号、同一份 body（连接器内部同号重试，不换号）。
      expect(hostFetch.calls).toHaveLength(3);
      for (const c of hostFetch.calls) {
        expect(new Headers(c.init.headers as HeadersInit).get("authorization")).toBe(`Bearer ${TEST_API_KEY}`);
        expect(c.init.body).toBe(body);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  it("429 总预算耗尽（signal abort）：交回最近一次真实 429 原文，不把裸 AbortError 外泄", async () => {
    vi.useFakeTimers();
    try {
      const realBody = JSON.stringify({ error: { message: "rpm exhausted", code: "8" } });
      const hostFetch = makeRecorder();
      hostFetch.setRespond(() => new Response(realBody, { status: 429 }));
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch: hostFetch })) as Record<string, unknown>;
      const loader = (hooks.auth as PluginAuthHooks).loader as PluginAuthHooks["loader"];
      const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
      const ac = new AbortController();
      const promise = auth.fetch(`${TEST_BASE}/chat/completions`, {
        method: "POST",
        body: "{}",
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(5_000); // 第一次 429 后进入 5s 等待
      expect(hostFetch.calls.length).toBeGreaterThanOrEqual(1);
      ac.abort(); // 网关请求超时时间到（real.wait_budget_s 剩余预算归零）
      const res = await promise;
      expect(res.status).toBe(429);
      expect(await res.text()).toBe(realBody);
    } finally {
      vi.useRealTimers();
    }
  });

  it("额度耗尽型 429 / 401 不重试，一次就返回", async () => {
    vi.useFakeTimers();
    try {
      for (const [status, body] of [
        [429, JSON.stringify({ error: { message: "token plan entitlement exhausted", code: "8" } })],
        [401, JSON.stringify({ error: { message: "bad key" } })],
      ] as const) {
        const hostFetch = makeRecorder();
        hostFetch.setRespond(() => new Response(body, { status }));
        const plugin = await loadPlugin();
        const hooks = (await plugin.server({} as never, { fetch: hostFetch })) as Record<string, unknown>;
        const loader = (hooks.auth as PluginAuthHooks).loader as PluginAuthHooks["loader"];
        const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY }));
        const res = await auth.fetch(`${TEST_BASE}/chat/completions`, { method: "POST", body: "{}" });
        expect(res.status).toBe(status); // 429 被桥识别为额度耗尽、401 直返，都不该重试卡住
        expect(hostFetch.calls).toHaveLength(1);
      }
    } finally {
      vi.useRealTimers();
    }
  });

  // ── 2026-12-15 用户报「sensenova 额度耗尽的信息有没有附带重置时间」────────
  // 上游 429 body 里**没有任何时间信息**（实测原文只有 message/type/code），
  // 恢复时刻只存在于额度窗口的 reset_at ⇒ 由连接器读出来，用**自定义 header**
  // 带给网关（body 原样不动）。
  // ─────────────────────────────────────────────────────────────────────────

  it("429 交回时带 x-as-one-reset-at（绝对时刻，epoch 秒），body 逐字不变", async () => {
    vi.useFakeTimers();
    const nowSec = Math.floor(Date.now() / 1000);
    const resetAt = nowSec + 600;
    // 运行期额度中心里放一条「5h 见底」的快照（额度刷新写过的那份）。
    quotaHub.set("sensenova/buhhuv", {
      fetchedAtMs: Date.now(),
      snapshot: {
        credentialKey: "sensenova/buhhuv",
        remaining: 0,
        limit: 120000,
        expires_at: resetAt,
        fetched_at: nowSec,
        packs: [],
        error: null,
        w5_remaining: 0,
        w7_remaining: 500_000,
        w5_reset_at: resetAt,
        w7_reset_at: nowSec + 86_400,
      },
    });
    try {
      // ⚠️ 2026-12-16 定案:只有「额度耗尽」才附窗口时刻,繁忙限流不附。
      // 这里必须用真正的额度耗尽文案(token plan entitlement exhausted)——
      // 旧的 "resource pool tpm exhausted" 按 classify_rate_limit 是 ATTR_RPM(繁忙限流)。
      const realBody = JSON.stringify({
        error: { message: "token plan entitlement exhausted", type: "quota_exceeded_error", code: "8" },
      });
      const hostFetch = makeRecorder();
      hostFetch.setRespond(() => new Response(realBody, { status: 429 }));
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch: hostFetch })) as Record<string, unknown>;
      const loader = (hooks.auth as PluginAuthHooks).loader as PluginAuthHooks["loader"];
      // ⚠️ 快照要带 username（插件靠它按账号查缓存里的重置时刻）。
      const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY, username: "buhhuv" }));
      const ac = new AbortController();
      const promise = auth.fetch(`${TEST_BASE}/chat/completions`, {
        method: "POST",
        body: "{}",
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      ac.abort();
      const res = await promise;
      expect(res.status).toBe(429);
      // ⚠️ 上游 body **逐字不变**（网关要看到上游真实错误）。
      expect(await res.text()).toBe(realBody);
      // ⚠️ 恢复时刻走**自定义 header**：绝对时刻（epoch 秒），不是时长。
      const header = res.headers.get(SENSENOVA_RESET_AT_HEADER);
      expect(header).toBeTruthy();
      expect(Number(header)).toBe(resetAt);
      expect(Number(header)).toBeGreaterThan(nowSec);
    } finally {
      quotaHub.clear();
      vi.useRealTimers();
    }
  });

  // ── 2026-12-18 用户报「sensenova 没有账号密码兜底」+「触发风控了」──────────
  // 事故：三个号全部报「无 JWT、续期与密码重登都没成功」——旧文案把
  // 「从来没存过密码」与「密码被拒」混成一句，用户以为密码错。
  // 修复：文案拆成两种可操作状态；登录尝试受冻结/退避闸约束，不加重风控。
  // ────────────────────────────────────────────────────────────────────────────
  it("未保存密码 → 提示「补存密码」，且绝不拿空密码打 /nova/login", async () => {
    // ⚠️ 冻结态优先报「登录已冻结」（见下一条用例）—— 这条测的是**解冻后**
    // 的「没存密码」口径，故显式解冻再断言（2026-12-20 冻结语义扩到 refresh
    // 续期后，原默认冻结态会先命中冻结文案）。
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = false;
    try {
      const fetch = makeRecorder();
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
      const authHooks = hooks.auth as {
        usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
      };
      // 现场三号的形态：**过期的** console_jwt、无 refresh_token、**没存密码**（无 refresh 字段）。
      const res = (await authHooks.usage(async () => ({
        type: "api", key: TEST_API_KEY, username: "buhhuv",
        console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 10 })).toString("base64url")}.y`,
      }))) as { error?: string };
      // ⚠️ 必须是「补存密码」口径，不能再出现混了两种原因的旧文案。
      expect(res.error).toContain("未保存密码");
      expect(res.error).toContain("补存密码");
      // ⚠️ 一次上游都不该打：既不拿空密码去 /nova/login，也不拿**过期 JWT**
      // 冒充有效去打 pool-usage（旧实现后者照打，把「令牌不可用」藏成接口 401）。
      expect(fetch.calls).toHaveLength(0);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("冻结中：已存密码也不发起登录尝试，文案提示登录已冻结", async () => {
    // SENSENOVA_LOGIN_STATE.frozen 默认 true（2026-12-18 用户定案：上游已风控）。
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as {
      usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    };
    const res = (await authHooks.usage(async () => ({
      type: "api", key: TEST_API_KEY, username: "buhhuv",
      console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 10 })).toString("base64url")}.y`,
      refresh: "s3cret", // 密码已存，但冻结中不许打 /nova/login
    }))) as { error?: string };
    expect(res.error).toContain("登录已冻结");
    expect(res.error).toContain("风控");
    expect(fetch.calls).toHaveLength(0); // 冻结 = 一次上游都不打
  });

  it("冻结中：连 refresh_token 续期也不发（2026-12-20 收窄），零上游请求", async () => {
    // lead 收窄范围：refresh 续期同样是「拿新 JWT」的登录尝试 —— 三个号都
    // 没有可用 refresh_token，旧实现每轮探针仍会打一次注定失败的 token 端点。
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as {
      usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    };
    const res = (await authHooks.usage(async () => ({
      type: "api", key: TEST_API_KEY, username: "buhhuv",
      console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 10 })).toString("base64url")}.y`,
      console_refresh_token: "rt-old", // 有 refresh_token，但冻结中不许续期
      refresh: "s3cret",
    }))) as { error?: string };
    expect(res.error).toContain("登录已冻结");
    // 关键断言：token 端点（/oauth2/token）与 /nova/login 都一次都不发。
    expect(fetch.calls).toHaveLength(0);
  });

  it("冻结中但 JWT 仍有效 → 照常直读 pool-usage（冻结只拦登录尝试）", async () => {
    // lead 确认过的口径：探针用**有效 JWT** 读 pool-usage 不打登录接口，可保留。
    const fetch = makeRecorder();
    const plugin = await loadPlugin();
    const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
    const authHooks = hooks.auth as {
      usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    };
    fetch.setRespond(() =>
      new Response(
        JSON.stringify({
          pools: [{ pool_type: "default", window_5h: { limit: "120000", used: "0", remaining: "120000", reset_at: "1797335140" } }],
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const res = (await authHooks.usage(async () => ({
      type: "api", key: TEST_API_KEY, username: "buhhuv",
      console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) + 3600 })).toString("base64url")}.y`,
    }))) as { windows: Array<{ amount?: number }>; error?: string };
    expect(res.error).toBeUndefined();
    expect(res.windows[0]?.amount).toBe(120000);
    expect(fetch.calls).toHaveLength(1); // 只有 pool-usage 这一次读
  });

  it("登录被拒 → 提示风控（不是密码错），且退避期内不再自动重试", async () => {
    const prevFrozen = SENSENOVA_LOGIN_STATE.frozen;
    SENSENOVA_LOGIN_STATE.frozen = false; // 解冻态验证「被拒」分支
    try {
      const fetch = makeRecorder();
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch })) as Record<string, unknown>;
      const authHooks = hooks.auth as {
        usage: (getAuth: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
      };
      const snapshot = async () => ({
        type: "api", key: TEST_API_KEY, username: "buhhuv",
        console_jwt: `x.${Buffer.from(JSON.stringify({ exp: Math.floor(Date.now() / 1000) - 10 })).toString("base64url")}.y`,
        refresh: "s3cret",
      });
      const res1 = (await authHooks.usage(snapshot)) as { error?: string };
      // ⚠️ 「密码被拒」口径：上游拒绝 + 风控提示，不是「没配置」。
      expect(res1.error).toContain("上游拒绝登录");
      expect(res1.error).toContain("风控");
      expect(res1.error).not.toContain("未保存密码");
      const callsAfterFirst = fetch.calls.length;
      // ⚠️ 退避期内第二次探针**不再打上游**（不加重风控）。
      const res2 = (await authHooks.usage(snapshot)) as { error?: string };
      expect(res2.error).toContain("上次登录刚被拒");
      expect(fetch.calls.length).toBe(callsAfterFirst);
    } finally {
      SENSENOVA_LOGIN_STATE.frozen = prevFrozen;
    }
  });

  it("繁忙限流（非额度耗尽）交回时**不附** x-as-one-reset-at（2026-12-16 定案）", async () => {
    // 用户原话:「sensenova 需要根据内容判断是额度耗尽还是繁忙导致的限流」。
    // 繁忙限流（TPM/RPM 这类，body 没有 quota_exceeded_error）应「按规则冷却、
    // 不附窗口时刻」—— 窗口 reset_at 对「几分钟就缓过来」的限流没有意义。
    vi.useFakeTimers();
    const nowSec = Math.floor(Date.now() / 1000);
    // 故意在额度中心放一条「5h 见底」的快照：若代码无脑附头，这条会冒出 header。
    quotaHub.set("sensenova/buhhuv", {
      fetchedAtMs: Date.now(),
      snapshot: {
        credentialKey: "sensenova/buhhuv",
        remaining: 0,
        limit: 120000,
        expires_at: nowSec + 600,
        fetched_at: nowSec,
        packs: [],
        error: null,
        w5_remaining: 0,
        w7_remaining: 500_000,
        w5_reset_at: nowSec + 600,
        w7_reset_at: nowSec + 86_400,
      },
    });
    try {
      // 繁忙限流文案:只提到 tpm/rpm 速率,不是 quota_exceeded_error。
      const busyBody = JSON.stringify({
        error: { message: "resource pool tpm rate limit reached, please retry later", code: "429" },
      });
      const hostFetch = makeRecorder();
      hostFetch.setRespond(() => new Response(busyBody, { status: 429 }));
      const plugin = await loadPlugin();
      const hooks = (await plugin.server({} as never, { fetch: hostFetch })) as Record<string, unknown>;
      const loader = (hooks.auth as PluginAuthHooks).loader as PluginAuthHooks["loader"];
      const auth = await loader(async () => ({ type: "api", key: TEST_API_KEY, username: "buhhuv" }));
      const ac = new AbortController();
      const promise = auth.fetch(`${TEST_BASE}/chat/completions`, {
        method: "POST",
        body: "{}",
        signal: ac.signal,
      });
      await vi.advanceTimersByTimeAsync(5_000);
      ac.abort();
      const res = await promise;
      expect(res.status).toBe(429);
      expect(await res.text()).toBe(busyBody);
      expect(res.headers.get(SENSENOVA_RESET_AT_HEADER)).toBeNull();
    } finally {
      quotaHub.clear();
      vi.useRealTimers();
    }
  });
});
