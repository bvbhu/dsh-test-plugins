/**
 * 自带 minimax 插件回归（假 fetch，不发真实网络）。
 *
 * 覆盖：
 * 1. 插件形状（id/server/config/auth.loader）
 * 2. loader 返回的 URL 是 minimax LLM 端点（`/mavis/api/v1/llm/v1/messages`）
 * 3. 头是 Bearer + anthropic-version（不签名、不带设备查询串）
 * 4. 凭据 raw 的 region 决定 base URL（cn→agent.minimaxi.com、global→agent.minimax.io）
 * 5. **头去重**：spec.headersOf 的大写键与工厂补的 `Content-Type` 不重复
 *    （反证：dedupeHeaders 变恒等时断言失败）
 * 6. family=anthropic → 桥会转 Anthropic body + 翻译响应（本测试只验插件侧）
 */

import { describe, expect, it, vi } from "vitest";

// 假 fetch：记录调用，不发网络。
function fakeFetch(
  recorder: { calls: Array<{ url: string; headers: Record<string, string>; body: string }> },
): typeof fetch {
  return vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
    recorder.calls.push({
      url: String(url),
      headers: (init?.headers ?? {}) as Record<string, string>,
      body: typeof init?.body === "string" ? init.body : "",
    });
    return new Response("data: {\"type\":\"message_start\"}\n\ndata: [DONE]\n\n", {
      status: 200,
      headers: { "content-type": "text/event-stream" },
    });
  }) as unknown as typeof fetch;
}

interface PluginHooks {
  config: (cfg: Record<string, unknown>) => void;
  auth: {
    loader: (
      getAuth: () => Promise<Record<string, unknown>> | Record<string, unknown>,
    ) => Promise<{ baseURL: string; fetch: typeof fetch }>;
  };
  provider: {
    id: string;
    models: (
      _p: unknown,
      ctx: { auth?: Promise<Record<string, unknown>> | Record<string, unknown> },
    ) => Promise<Record<string, unknown>>;
  };
}

interface BuiltinPlugin {
  id: string;
  server: (i: unknown, o?: Record<string, unknown>) => PluginHooks;
}

async function loadPlugin(): Promise<BuiltinPlugin> {
  const mod = await import("./plugin-builtin-minimax.js");
  return (mod as unknown as { default: BuiltinPlugin }).default;
}

async function callLoader(
  plugin: BuiltinPlugin,
  account: Record<string, unknown>,
  recorder: { calls: Array<{ url: string; headers: Record<string, string>; body: string }> },
): Promise<{ baseURL: string; fetch: typeof fetch }> {
  const hooks = plugin.server({}, { fetch: fakeFetch(recorder) });
  return hooks.auth.loader(async () => account);
}

describe("自带 minimax 插件", () => {
  it("插件形状：id=minimax、server、config、auth.loader", async () => {
    const plugin = await loadPlugin();
    expect(plugin.id).toBe("minimax");
    const hooks = plugin.server({}, {});
    expect(typeof hooks.config).toBe("function");
    expect(typeof hooks.auth.loader).toBe("function");
  });

  it("config 钩子声明 npm=@ai-sdk/anthropic（anthropic 族）", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    const cfg: Record<string, unknown> = {};
    hooks.config(cfg);
    const providers = (cfg["provider"] as Record<string, unknown>) ?? {};
    expect(providers["minimax"]).toMatchObject({
      name: "MiniMax",
      npm: "@ai-sdk/anthropic",
    });
  });

  it("loader 返回的 URL 是 minimax LLM 端点（/mavis/api/v1/llm/v1/messages）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, {
      access: "mmoat_test_token",
      raw: { region: "cn", device_id: "123", user_id: "456" },
    }, recorder);
    expect(typeof opts.fetch).toBe("function");
    await opts.fetch(
      "https://x/chat/completions",
      {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ model: "minimax-m3.1-flash", messages: [] }),
      },
    );
    expect(recorder.calls).toHaveLength(1);
    expect(recorder.calls[0].url).toBe("https://agent.minimaxi.com/mavis/api/v1/llm/v1/messages");
  });

  it("头：Bearer + anthropic-version（不签名、不带设备查询串）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "cn" } }, recorder);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const headers = recorder.calls[0].headers;
    expect(headers["Authorization"]).toBe("Bearer mmoat_test");
    expect(headers["anthropic-version"]).toBe("2023-06-01");
    // ⚠️ 不应有签名头（x-signature / yy / device_platform）—— LLM 端点不签名。
    expect(headers["x-signature"]).toBeUndefined();
    expect(headers["yy"]).toBeUndefined();
    expect(headers["device_platform"]).toBeUndefined();
  });

  it("region=global → base URL 切到 agent.minimax.io", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "global" } }, recorder);
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    expect(recorder.calls[0].url).toBe("https://agent.minimax.io/mavis/api/v1/llm/v1/messages");
  });

  it("头去重：spec.headersOf 的大写键与工厂补的 Content-Type 不重复（反证）", async () => {
    const plugin = await loadPlugin();
    const recorder = { calls: [] as Array<{ url: string; headers: Record<string, string>; body: string }> };
    const opts = await callLoader(plugin, { access: "mmoat_test", raw: { region: "cn" } }, recorder);
    // 传一个带小写 content-type 的 init.headers —— 模拟桥给的 init.headers。
    await opts.fetch(
      "https://x/chat/completions",
      { method: "POST", headers: { "content-type": "application/json" }, body: "{}" },
    );
    const headers = recorder.calls[0].headers;
    // ⚠️ 必须只有一个 content-type（大小写去重后）—— 不能出现 `application/json, application/json`。
    const ct = headers["Content-Type"] ?? headers["content-type"];
    expect(ct).toBe("application/json");
    // 没有重复键（大小写不同）。
    const keys = Object.keys(headers).map((k) => k.toLowerCase());
    expect(keys.filter((k) => k === "content-type").length).toBe(1);
  });

  it("无 access token → loader 抛错", async () => {
    const plugin = await loadPlugin();
    const hooks = plugin.server({}, {});
    await expect(
      hooks.auth.loader(async () => ({ raw: { region: "cn" } })),
    ).rejects.toThrow(/没有 access token/);
  });
});

/**
 * 2026-12-16：minimax 401 自动续期（插件模型请求路径）。
 *
 * 用户报「minimax 为什么老是账号登录失效」：access token 约 12 小时过期，原生额度
 * 探测早接了 `onAuthExpired` 续期，但插件化的**模型请求路径**没续期 —— 401 只能重登。
 * 这里用假 fetch + 假 `options.renewCredential` 覆盖验收五条。
 */
describe("minimax 插件 401 自动续期（假 fetch，零网络）", () => {
  interface Call {
    url: string;
    headers: Record<string, string>;
    body: string;
  }

  /**
   * 造假上游：第一次 401，续期后带新 Authorization 的请求 200。
   * 返回记录器与 fetch；`renewed` 由测试驱动。
   */
  function upstream(statuses: number[]) {
    const calls: Call[] = [];
    const fetchFn = vi.fn(async (url: string | URL | Request, init?: RequestInit) => {
      const headers: Record<string, string> = {};
      if (init?.headers instanceof Headers) {
        init.headers.forEach((v, k) => {
          headers[k] = v;
        });
      } else if (init?.headers && typeof init.headers === "object") {
        Object.assign(headers, init.headers as Record<string, string>);
      }
      calls.push({ url: String(url), headers, body: typeof init?.body === "string" ? init.body : "" });
      const status = statuses.shift() ?? 200;
      return new Response(status === 200 ? "{}" : '{"type":"error"}', {
        status,
        headers: { "content-type": "application/json" },
      });
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  }

  /** 调插件 loader（带 options.renewCredential）。 */
  async function load(
    account: Record<string, unknown>,
    hostFetch: typeof fetch,
    renewCredential?: (username: string) => Promise<{ access: string } | null>,
  ): Promise<{ fetch: typeof fetch }> {
    const plugin = await loadPlugin();
    const hooks = plugin.server(
      {},
      {
        fetch: hostFetch,
        ...(renewCredential ? { renewCredential } : {}),
      },
    );
    return hooks.auth.loader(async () => account);
  }

  const REQ: RequestInit = {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ model: "minimax-m3.1-flash", messages: [] }),
  };

  it("401 + 有 refresh_secret ⇒ 续期成功 → 用新 token 重试一次 → 200（凭据写回由宿主闭包负责）", async () => {
    const up = upstream([401, 200]);
    const renewed: string[] = [];
    const opts = await load(
      { access: "mmoat_old", username: "1118", raw: { region: "cn" } },
      up.fetchFn,
      async (username) => {
        renewed.push(username);
        return { access: "mmoat_new" };
      },
    );
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(200);
    // 两次出站：第一次旧 token 401，第二次带新 Authorization 200。
    expect(up.calls).toHaveLength(2);
    expect(up.calls[0].headers["Authorization"]).toBe("Bearer mmoat_old");
    expect(up.calls[1].headers["Authorization"]).toBe("Bearer mmoat_new");
    // 续期请求带显式 username（不串号）。
    expect(renewed).toEqual(["1118"]);
  });

  it("401 + 无 refresh_secret（renewCredential 回 null）⇒ 原样交回 401，不重试", async () => {
    const up = upstream([401]);
    const opts = await load(
      { access: "mmoat_old", username: "1118", raw: { region: "cn" } },
      up.fetchFn,
      async () => null,
    );
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(401);
    // 只出站一次 —— 没续期成功就不重试。
    expect(up.calls).toHaveLength(1);
  });

  it("续期后仍 401 ⇒ 只重试一次就报错（不无限循环）", async () => {
    const up = upstream([401, 401, 401, 401]);
    const opts = await load(
      { access: "mmoat_old", username: "1118", raw: { region: "cn" } },
      up.fetchFn,
      async () => ({ access: "mmoat_new" }),
    );
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(401);
    // 恰好两次出站（原请求 + 重试一次），不会循环第三/四次。
    expect(up.calls).toHaveLength(2);
  });

  it("续期失败（上游拒绝）⇒ 交回的错误体带真实原因（只透传，不再叠前缀）", async () => {
    const up = upstream([401]);
    const opts = await load(
      { access: "mmoat_old", username: "1118", raw: { region: "cn" } },
      up.fetchFn,
      async () => {
        // 宿主续期闭包（renewMinimaxAccount）抛出的真实形状：自带一层
        // 「minimax 自动续期失败:」前缀 —— 插件 fetchOf 只透传（task-9：早前
        // 插件再包一层会产生「minimax 自动续期失败: minimax 自动续期失败: …」）。
        throw new Error(
          "minimax 自动续期失败: minimax 续期被拒(HTTP 400): invalid_grant —— 需重新授权",
        );
      },
    );
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(401);
    const body = (await res.json()) as { error?: { message?: string } };
    expect(body.error?.message).toContain("自动续期失败");
    expect(body.error?.message).toContain("invalid_grant");
    // 恰好一层前缀（双前缀回归钉）。
    expect(body.error?.message?.match(/minimax 自动续期失败/g)).toHaveLength(1);
    expect(up.calls).toHaveLength(1);
  });

  it("两账号分别续期 ⇒ 各自请求各自的 username（不串号）", async () => {
    const upA = upstream([401, 200]);
    const upB = upstream([401, 200]);
    const seen: string[] = [];
    const optsA = await load(
      { access: "mmoat_a", username: "1118", raw: { region: "cn" } },
      upA.fetchFn,
      async (u) => {
        seen.push(u);
        return { access: "mmoat_a_new" };
      },
    );
    const optsB = await load(
      { access: "mmoat_b", username: "7565", raw: { region: "cn" } },
      upB.fetchFn,
      async (u) => {
        seen.push(u);
        return { access: "mmoat_b_new" };
      },
    );
    await optsA.fetch("https://x/chat/completions", REQ);
    await optsB.fetch("https://x/chat/completions", REQ);
    expect(seen).toEqual(["1118", "7565"]);
    expect(upA.calls[1].headers["Authorization"]).toBe("Bearer mmoat_a_new");
    expect(upB.calls[1].headers["Authorization"]).toBe("Bearer mmoat_b_new");
  });

  it("宿主未注入 renewCredential ⇒ 401 原样交回，不重试（旧行为不变）", async () => {
    const up = upstream([401]);
    const opts = await load({ access: "mmoat_old", username: "1118", raw: { region: "cn" } }, up.fetchFn);
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(401);
    expect(up.calls).toHaveLength(1);
  });

  it("200 正常响应不受影响（不触发续期）", async () => {
    const up = upstream([200]);
    let called = 0;
    const opts = await load(
      { access: "mmoat_ok", username: "1118", raw: { region: "cn" } },
      up.fetchFn,
      async () => {
        called += 1;
        return { access: "mmoat_new" };
      },
    );
    const res = await opts.fetch("https://x/chat/completions", REQ);
    expect(res.status).toBe(200);
    expect(called).toBe(0);
    expect(up.calls).toHaveLength(1);
  });
});
