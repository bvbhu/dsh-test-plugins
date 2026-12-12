/**
 * AStudio 连接器骨架单测：风控头逐字断言、错误分类全分支、Adapter 凭据门禁。
 * 不发真实网络：这里只测纯函数与 getToken/decorateRequest。
 */
import { describe, it, expect } from "vitest";
import {
  ASTUDIO_AGENT_BASE,
  ASTUDIO_BEARER_TOKEN_PATH,
  ASTUDIO_CLIENT_TYPE,
  ASTUDIO_MODEL_BASE,
  ASTUDIO_MODELS_PATH,
  ASTUDIO_POINTS_BALANCE_PATH,
  ASTUDIO_POINTS_DETAILS_PATH,
  ASTUDIO_POPUPS_COMPLETE_PATH,
  ASTUDIO_POPUPS_PENDING_PATH,
  ASTUDIO_RESPONSES_PATH,
  ASTUDIO_STUDIO_VERSION,
  ASTUDIO_USER_AGENT,
  ASTUDIO_QUIRKS,
  AstudioAdapter,
  build_astudio_agent_cookies,
  build_astudio_agent_headers,
  build_astudio_model_headers,
  classify_astudio_error,
  exchange_astudio_bearer_token,
} from "./astudio.js";

const REQUIRED_HEADERS: Record<string, string> = {
  clientType: "21",
  studioVersion: "3.7.3",
  clientVersion: "3.7.3",
  "X-Client-Type": "8",
  "X-Requested-With": "XMLHttpRequest",
  "lang-code": "zh",
  "User-Agent":
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) AStudio/3.7.3 Chrome/140.0.0.0 Safari/537.36",
};

describe("AStudio 端点常量与方言开关", () => {
  it("实测端点逐字登记", () => {
    expect(ASTUDIO_MODEL_BASE).toBe("https://astronstudio-api-volces-prod.xf-yun.com");
    expect(ASTUDIO_RESPONSES_PATH).toBe("/model-gateway/v1/responses");
    expect(ASTUDIO_MODELS_PATH).toBe("/api/v1/model-manager/models");
    expect(ASTUDIO_AGENT_BASE).toBe("https://agent.xfyun.cn/xingchen-studio");
    expect(ASTUDIO_POINTS_BALANCE_PATH).toBe("/points/balance");
    expect(ASTUDIO_POINTS_DETAILS_PATH).toBe("/points/details");
    expect(ASTUDIO_POPUPS_PENDING_PATH).toBe("/client-popups/pending");
    expect(ASTUDIO_POPUPS_COMPLETE_PATH).toBe("/client-popups/complete");
    expect(ASTUDIO_BEARER_TOKEN_PATH).toBe("/auth/bearer-token");
    expect(ASTUDIO_CLIENT_TYPE).toBe("21");
    expect(ASTUDIO_STUDIO_VERSION).toBe("3.7.3");
    expect(ASTUDIO_USER_AGENT).toContain("AStudio/3.7.3");
  });

  it("Responses 方言：system 走 instructions、图片字符串、effort 用 reasoning_effort", () => {
    expect(ASTUDIO_QUIRKS).toEqual({
      systemField: "instructions",
      sendTools: true,
      imageShape: "string",
      effortShape: "reasoning_effort",
    });
  });
});

describe("风控头", () => {
  it("模型头带全部风控字段 + Bearer + 流式 Accept", () => {
    const headers = build_astudio_model_headers("jwt-token", true);
    expect(headers.Authorization).toBe("Bearer jwt-token");
    expect(headers.Accept).toBe("text/event-stream");
    for (const [k, v] of Object.entries(REQUIRED_HEADERS)) expect(headers[k]).toBe(v);
  });

  it("非流式请求不带 SSE Accept", () => {
    expect(build_astudio_model_headers("t", false).Accept).toBeUndefined();
  });

  it("计费站通用头带全部风控字段", () => {
    const headers = build_astudio_agent_headers({ Cookie: "a=b" });
    for (const [k, v] of Object.entries(REQUIRED_HEADERS)) expect(headers[k]).toBe(v);
    expect(headers.Cookie).toBe("a=b");
  });

  it("Cookie 三件套实测名称 account_id（下划线）", () => {
    expect(build_astudio_agent_cookies({ ssoSessionId: "sso", accountId: "acct", token: "t" })).toBe(
      "ssoSessionId=sso; account_id=acct; token=t",
    );
  });
});

describe("classify_astudio_error", () => {
  const rawText = (err: ReturnType<typeof classify_astudio_error>) =>
    (err as unknown as { raw?: { text?: string } }).raw?.text;

  it("401 API_KEY_DISABLED / no_valid_authorization → auth，挂原件", () => {
    for (const code of ["API_KEY_DISABLED", "no_valid_authorization"]) {
      const body = JSON.stringify({ code, message: "bad token" });
      const err = classify_astudio_error(401, body);
      expect(err.kind).toBe("auth");
      expect(err.retryable).toBe(false);
      expect(err.httpStatus).toBe(401);
      expect(rawText(err)).toBe(body);
    }
  });

  it("403 → auth", () => {
    const err = classify_astudio_error(403, "forbidden");
    expect(err.kind).toBe("auth");
    expect(err.httpStatus).toBe(403);
    expect(rawText(err)).toBe("forbidden");
  });

  it("429 astron_points_exhausted → quota_exhausted（额度耗尽≠限流）", () => {
    const body = { code: "astron_points_exhausted", message: "积分不足" };
    const err = classify_astudio_error(429, body);
    expect(err.kind).toBe("quota_exhausted");
    expect(err.retryable).toBe(false);
    expect(rawText(err)).toBe(JSON.stringify(body));
  });

  it("429 其它 → rate_limit，retryAfter 透传", () => {
    const err = classify_astudio_error(429, { retry_after: 7 }, { "Retry-After": "9" });
    expect(err.kind).toBe("rate_limit");
    expect(err.retryable).toBe(true);
    expect(err.retryAfter).toBe(7);
  });

  it("400 → bad_request；502 → upstream", () => {
    expect(classify_astudio_error(400, "bad").kind).toBe("bad_request");
    const upstream = classify_astudio_error(502, "oops");
    expect(upstream.kind).toBe("upstream");
    expect(upstream.retryable).toBe(true);
  });
});

describe("AstudioAdapter", () => {
  const adapter = new AstudioAdapter();

  it("vendorId=astudio；modelBearerToken 直达 token，exp 未知用 +Infinity", async () => {
    expect(adapter.vendorId).toBe("astudio");
    const token = await adapter.getToken({ secret: "model-jwt" });
    expect(token.accessToken).toBe("model-jwt");
    expect(token.expiresAt).toBe(Number.POSITIVE_INFINITY);
  });

  it("缺 token / banned 都在本地门禁，不发请求", async () => {
    await expect(adapter.getToken({})).rejects.toMatchObject({ kind: "auth", httpStatus: 401 });
    await expect(adapter.getToken({ secret: "x", raw: { banned: true } })).rejects.toMatchObject({
      kind: "auth",
      httpStatus: 401,
    });
  });

  it("decorateRequest 叠加 Bearer 与风控头；classifyError 委托统一分类", () => {
    const decorated = adapter.decorateRequest(
      { headers: { "X-Trace": "1" } },
      { accessToken: "tok", expiresAt: 0 },
    );
    expect(decorated.headers["X-Trace"]).toBe("1");
    expect(decorated.headers.Authorization).toBe("Bearer tok");
    for (const [k, v] of Object.entries(REQUIRED_HEADERS)) expect(decorated.headers[k]).toBe(v);
    expect(adapter.classifyError(401, "no_valid_authorization").kind).toBe("auth");
  });
});

describe("exchange_astudio_bearer_token（串行换发，fetchFn 注入）", () => {
  it("POST 换发带 Cookie+风控头，返回 modelBearerToken", async () => {
    const calls: Array<{ url: string; init: RequestInit }> = [];
    const fetchFn = async (url: string | URL | Request, init?: RequestInit): Promise<Response> => {
      calls.push({ url: String(url), init: init ?? {} });
      return new Response(JSON.stringify({ data: { modelBearerToken: "new-jwt" } }), { status: 200 });
    };
    const token = await exchange_astudio_bearer_token({
      cookies: { ssoSessionId: "s", accountId: "a", token: "t" },
      fetchFn: fetchFn as unknown as typeof fetch,
    });
    expect(token).toBe("new-jwt");
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${ASTUDIO_AGENT_BASE}${ASTUDIO_BEARER_TOKEN_PATH}`);
    expect(calls[0]!.init.method).toBe("POST");
    const headers = calls[0]!.init.headers as Record<string, string>;
    expect(headers.Cookie).toBe("ssoSessionId=s; account_id=a; token=t");
    expect(headers.clientType).toBe("21");
  });

  it("响应缺 token → auth 错误", async () => {
    const fetchFn = async () => new Response("{}", { status: 200 });
    await expect(
      exchange_astudio_bearer_token({
        cookies: { ssoSessionId: "s", accountId: "a", token: "t" },
        fetchFn: fetchFn as unknown as typeof fetch,
      }),
    ).rejects.toMatchObject({ kind: "auth" });
  });
});
