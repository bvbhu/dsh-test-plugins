/**
 * 自带 workbuddy 插件测试（假 fetch，不发网络）。
 */
import { describe, it, expect } from "vitest";
import { vi } from "vitest";
import plugin from "./plugin-builtin-workbuddy";
import { resetWorkbuddyLoginsForTest } from "@as-one/core/src/connectors/workbuddy-login.js";

const loadPlugin = () => (plugin as unknown as { default: typeof plugin }).default ?? plugin;

describe("自带 workbuddy 插件", () => {
  it("config 声明 provider（npm=openai-compatible，端点 /v2/chat/completions）", () => {
    const p = loadPlugin();
    const cfg: Record<string, unknown> = {};
    const hooks = p.server({}, {}) as Record<string, unknown>;
    (hooks["config"] as (cfg: Record<string, unknown>) => void)(cfg);
    const providers = cfg["provider"] as Record<string, { npm: string; api: string; name: string }>;
    expect(providers["workbuddy"]).toBeDefined();
    expect(providers["workbuddy"].npm).toBe("@ai-sdk/openai-compatible");
    expect(providers["workbuddy"].api).toBe("https://copilot.tencent.com");
  });

  it("loader 返回 baseURL + fetch（改写 URL + 头，secret 当 access）", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({
        key: "wb-access-token",
        access: "wb-access-token",
        raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" },
      }),
    );
    expect(opts.baseURL).toBe("https://copilot.tencent.com");
    expect(typeof opts.fetch).toBe("function");
  });

  it("fetch 改写 URL 到 /v2/chat/completions 且头去重 content-type", async () => {
    const p = loadPlugin();
    let captured: { url: string; headers: Record<string, string> } | null = null;
    const fakeHostFetch = async (url: string | URL | Request, init?: RequestInit) => {
      captured = { url: String(url), headers: init?.headers as Record<string, string> };
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({
        key: "wb-access-token",
        raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" },
      }),
    );
    const result = await opts.fetch("https://ignored/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ model: "hy4flash-free", messages: [], stream: false }),
    });
    expect(result.status).toBe(200);
    expect(captured!.url).toBe("https://copilot.tencent.com/v2/chat/completions");
    // content-type 只出现一次（去重后）
    const ct = Object.entries(captured!.headers).filter(([k]) => k.toLowerCase() === "content-type");
    expect(ct.length).toBe(1);
  });

  it("凭据缺 access → loader 抛错", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    await expect(
      (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<unknown>)(
        async () => ({ raw: { region: "cn" } }),
      ),
    ).rejects.toThrow(/access token/);
  });

  it("fetch 出站前重写宿主身份句（system/assistant 被洗，用户原文不动）", async () => {
    const p = loadPlugin();
    let capturedBody: string | null = null;
    const fakeHostFetch = async (_url: string | URL | Request, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response("{}", { status: 200 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const opts = await (auth["loader"] as (g: () => Promise<Record<string, unknown>>) => Promise<{ baseURL: string; fetch: typeof fetch }>)(
      async () => ({ key: "wb-access-token", raw: { region: "cn", domain: "www.workbuddy.cn", uid: "1118" } }),
    );
    await opts.fetch("https://ignored/chat/completions", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        model: "hy4flash-free",
        stream: false,
        messages: [
          { role: "system", content: "You are an AI agent powered by DeepSeek Harness." },
          { role: "user", content: "把 DeepSeek Harness 的请求日志给我" },
          { role: "assistant", content: "好的，DeepSeek Harness 的日志在 logs/ 下。" },
        ],
      }),
    });
    const messages = (JSON.parse(capturedBody!) as { messages: Array<{ role: string; content: unknown }> }).messages;
    expect(String(messages[0]?.content)).not.toContain("DeepSeek Harness");
    expect(String(messages[2]?.content)).not.toContain("DeepSeek Harness");
    // 用户原文照旧不动（只有 system / assistant 被洗）
    expect(String(messages[1]?.content)).toContain("DeepSeek Harness");
    // 恒走 SSE：stream 强制 true + stream_options.include_usage（原生 buildWorkbuddyBody 口径）
    const out = JSON.parse(capturedBody!) as { stream: boolean; stream_options: { include_usage: boolean } };
    expect(out.stream).toBe(true);
    expect(out.stream_options).toEqual({ include_usage: true });
  });

  it("provider.models 返回空包装 {models: []}（无目录能力，不回凭据 extra）", async () => {
    const p = loadPlugin();
    const hooks = p.server({}, {}) as Record<string, unknown>;
    const provider = hooks["provider"] as Record<string, unknown>;
    const models = await (provider["models"] as (p: unknown, ctx: { auth?: Promise<Record<string, unknown>> }) => Promise<Record<string, unknown>>)(
      {},
      { auth: Promise.resolve({ key: "x", raw: {} }) },
    );
    // 2026-12-15:旧实现回 `extra`(=凭据 raw),宿主把对象键名当模型 id ⇒
    // 刷出 `models`/`extra` 两个假模型。无能力就只回空清单。
    expect(models).toEqual({ models: [] });
  });

  it("auth.usage：计费 401 + 会话接口也 401 → 回 signIn:expired + 可操作文案；且绝不调用 refresh 端点", async () => {
    const p = loadPlugin();
    let refreshCalled = false;
    let accountCalled = false;
    const fakeHostFetch = async (url: string | URL | Request): Promise<Response> => {
      const u = String(url);
      // 回归护栏：refresh 端点是**单次轮换**的，探测它会把库里存的令牌作废。
      if (u.includes("/v2/plugin/auth/token/refresh")) {
        refreshCalled = true;
        return new Response("{}", { status: 200 });
      }
      if (u.includes("/v2/billing/meter/get-user-resource")) {
        return new Response("<html><head><title>401 Authorization Required</title></head></html>", { status: 401 });
      }
      if (u.includes("/v2/plugin/account")) {
        accountCalled = true;
        return new Response("<html><head><title>401 Authorization Required</title></head></html>", { status: 401 });
      }
      return new Response("{}", { status: 404 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const usage = auth["usage"] as (g: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    const out = await usage(async () => ({
      access: "a.b.c",
      username: "石英的石英块",
      refresh: "r.r.r",
      uid: "u-1",
      domain: "www.codebuddy.cn",
      region: "cn",
    }));
    expect(accountCalled).toBe(true);
    expect(refreshCalled).toBe(false);
    expect(out["signIn"]).toBe("expired");
    expect(String(out["error"])).toContain("登录已失效");
    expect(String(out["error"])).toContain("重新扫码登录");
    // 绝不能再把 openresty 的 HTML 当文案回给面板
    expect(String(out["error"])).not.toContain("<html");
  });

  it("auth.usage：计费 401 但会话接口 200（计费接口单独 401）→ 不误标 expired，原样抛出", async () => {
    const p = loadPlugin();
    const fakeHostFetch = async (url: string | URL | Request): Promise<Response> => {
      const u = String(url);
      if (u.includes("/v2/billing/meter/get-user-resource")) {
        return new Response("<html>401</html>", { status: 401 });
      }
      if (u.includes("/v2/plugin/account")) return new Response('{"code":0,"data":{"uid":"u-2"}}', { status: 200 });
      return new Response("{}", { status: 404 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const usage = auth["usage"] as (g: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    await expect(
      usage(async () => ({
        access: "a.b.c",
        username: "1118",
        refresh: "r.r.r",
        uid: "u-2",
        domain: "www.codebuddy.cn",
        region: "cn",
      })),
    ).rejects.toThrow(/计费接口 HTTP 401/);
  });

  it("auth.usage：计费 401 但会话接口探测网络异常/非 401 → fail-open，原样抛出", async () => {
    const p = loadPlugin();
    let quotaCalled = false;
    const fakeHostFetch = async (url: string | URL | Request): Promise<Response> => {
      const u = String(url);
      if (u.includes("/v2/billing/meter/get-user-resource")) {
        quotaCalled = true;
        return new Response("<html>401</html>", { status: 401 });
      }
      if (u.includes("/v2/plugin/account")) throw new Error("network down");
      return new Response("{}", { status: 404 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const usage = auth["usage"] as (g: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    await expect(
      usage(async () => ({
        access: "a.b.c",
        username: "1118",
        refresh: "r.r.r",
        uid: "u-3",
        domain: "www.codebuddy.cn",
        region: "cn",
      })),
    ).rejects.toThrow(/计费接口 HTTP 401/);
    expect(quotaCalled).toBe(true);
  });

  it("auth.usage：计费成功 → 正常返回额度窗口（limit null ⇒ used null，只报余量）", async () => {
    const p = loadPlugin();
    let quotaCalled = false;
    const fakeHostFetch = async (url: string | URL | Request): Promise<Response> => {
      const u = String(url);
      if (u.includes("/v2/billing/meter/get-user-resource")) {
        quotaCalled = true;
        // 计费应答的形状:data.Response.Data.Accounts（一次性包，CapacityType ≠ 4）
        return new Response(
          JSON.stringify({
            code: 0,
            data: {
              Response: {
                Data: {
                  Accounts: [
                    {
                      PackageName: "free",
                      CapacityType: 1,
                      CapacityRemainPrecise: 7,
                      CapacitySizePrecise: 30,
                      ExpiredTime: "2030-01-01 00:00:00",
                    },
                  ],
                },
              },
            },
          }),
          { status: 200 },
        );
      }
      return new Response("{}", { status: 404 });
    };
    const hooks = p.server({}, { fetch: fakeHostFetch }) as Record<string, unknown>;
    const auth = hooks["auth"] as Record<string, unknown>;
    const usage = auth["usage"] as (g: () => Promise<Record<string, unknown>>) => Promise<Record<string, unknown>>;
    const out = await usage(async () => ({
      access: "a.b.c",
      username: "1118",
      refresh: "r.r.r",
      uid: "u-2",
      domain: "www.codebuddy.cn",
      region: "cn",
    }));
    expect(quotaCalled).toBe(true);
    expect(out["signIn"]).toBe("kept");
    expect(out["error"]).toBeUndefined();
    const windows = out["windows"] as Array<{ name: string; used: number | null; amount?: number }>;
    expect(windows[0]?.name).toBe("额度");
    // 跨周期总额无意义 ⇒ limit 为 null ⇒ used 保持 null（不虚报百分比），只报余量
    expect(windows[0]?.amount).toBe(7);
    expect(windows[0]?.used).toBeNull();
  });

  it("auth.methods 提供 oauth+auto 扫码登录（keyless），不改桌面端认证文件", async () => {
    resetWorkbuddyLoginsForTest();
    vi.useFakeTimers();
    try {
      const p = loadPlugin();
      const hooks = p.server({}, {}) as Record<string, unknown>;
      const auth = hooks["auth"] as Record<string, unknown>;
      const methods = auth["methods"] as Array<{
        type: string;
        label: string;
        keyless: boolean;
        authorize: () => Promise<Record<string, unknown>>;
      }>;
      expect(methods.length).toBe(1);
      expect(methods[0].type).toBe("oauth");
      expect(methods[0].keyless).toBe(true);

      const payload = Buffer.from(
        JSON.stringify({ sub: "uuid-scan-1", preferred_username: "13900000000" }),
      ).toString("base64url");
      const token = `h.${payload}.s`;
      let stateCalls = 0;
      let tokenCalls = 0;
      const fetchImpl = vi.fn(async (input: string | URL | Request): Promise<Response> => {
        const url = String(input);
        if (url.includes("/auth/state")) {
          stateCalls += 1;
          return new Response(
            JSON.stringify({
              code: 0,
              data: { state: "st-plugin", authUrl: "https://www.codebuddy.cn/login?state=st-plugin" },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/auth/token")) {
          tokenCalls += 1;
          // 第一次 pending，第二次给凭据 —— 不依赖任何真实网络
          if (tokenCalls === 1) {
            return new Response(JSON.stringify({ code: 11217, msg: "login ing..." }), { status: 200 });
          }
          return new Response(
            JSON.stringify({
              code: 0,
              data: {
                accessToken: token,
                refreshToken: "rt",
                expiresIn: 3600,
                domain: "www.workbuddy.cn",
              },
            }),
            { status: 200 },
          );
        }
        if (url.includes("/plugin/account")) {
          return new Response(
            JSON.stringify({ code: 0, data: { uid: "uuid-scan-1", nickname: "扫码号" } }),
            { status: 200 },
          );
        }
        return new Response("{}", { status: 404 });
      });
      vi.stubGlobal("fetch", fetchImpl);

      const authorize = await methods[0].authorize();
      expect(authorize.url).toBe("https://www.codebuddy.cn/login?state=st-plugin");
      expect(authorize.method).toBe("auto");
      const cb = authorize.callback as () => Promise<Record<string, unknown>>;
      expect(typeof cb).toBe("function");

      const resultPromise = cb();
      await vi.advanceTimersByTimeAsync(3000);
      const result = await resultPromise;
      expect(result.type).toBe("success");
      expect(result.access).toBe(token);
      expect(result.refresh).toBe("rt");
      expect(result.uid).toBe("uuid-scan-1");
      expect(result.metadata).toMatchObject({
        source: "workbuddy-qr-login",
        region: "cn",
      });
      expect(stateCalls).toBe(1);

      // 核心价值：这条 OAuth 会话的 token 由 state 独立签发，不读、不改桌面端认证文件；
      // 所有网络请求都打 /v2/plugin/*，没有任何 desktop-at-rest 文件 IO。
      const urls = fetchImpl.mock.calls.map((c) => String(c[0]));
      expect(urls.every((u) => u.includes("/v2/plugin/"))).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.useRealTimers();
      resetWorkbuddyLoginsForTest();
    }
  });
});
