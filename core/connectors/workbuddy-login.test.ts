/**
 * WorkBuddy 扫码登录(纯逻辑)单测 —— 零真实网络。
 *
 * 钉三件事:
 *   1. 协议解析的容错(双拼写、绝对/相对到期、pending 业务码);
 *   2. 身份判据:资料拿不到时用 JWT 兜底,**兜底也没有就拒绝入库**(否则账号互相覆盖);
 *   3. 登录会话的生命周期:区域绑定、超时、取消、传输抖动不判死。
 *
 * 会话是模块级 Map,用例之间用 resetWorkbuddyLoginsForTest() 隔离。
 */

import { afterEach, describe, expect, it, vi } from "vitest";

import {
  buildLoginSuccess,
  cancelWorkbuddyLogin,
  envelopeDataOf,
  expiryMsOf,
  jwtIdentityOf,
  parseStateResponse,
  parseTokenResponse,
  pollWorkbuddyLogin,
  resetWorkbuddyLoginsForTest,
  startWorkbuddyLogin,
  workbuddyLoginBase,
  WORKBUDDY_LOGIN_TIMEOUT_MS,
  workbuddyLoginCount,
} from "./workbuddy-login.js";

afterEach(() => {
  resetWorkbuddyLoginsForTest();
  vi.useRealTimers();
});

/** 造一个 JWT 形状的 token(只为让 jwtIdentityOf 能解出载荷,不参与鉴权)。 */
function fakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(JSON.stringify({ alg: "RS256", typ: "JWT" })).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  return `${header}.${body}.signature`;
}

/** 造一个 JSON 应答。 */
function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "Content-Type": "application/json" },
  });
}

describe("workbuddyLoginBase(区域基址)", () => {
  it("CN 单宿,不给覆盖机会", () => {
    expect(workbuddyLoginBase("cn")).toBe("https://www.codebuddy.cn");
    // 传了也不采纳:CN 只有一个注册主体,允许改基址只会把 token 要到不被网关接受的宿主机上
    expect(workbuddyLoginBase("cn", "https://example.com")).toBe("https://www.codebuddy.cn");
  });

  it("国际版默认 workbuddy.ai,显式基址优先且去尾斜杠", () => {
    expect(workbuddyLoginBase("global")).toBe("https://www.workbuddy.ai");
    expect(workbuddyLoginBase("global", "https://www.codebuddy.ai/")).toBe("https://www.codebuddy.ai");
    expect(workbuddyLoginBase("global", "   ")).toBe("https://www.workbuddy.ai");
  });
});

describe("上游应答解析", () => {
  it("state 应答:取 state 与 authUrl,缺失时也能从 state 拼", () => {
    expect(
      parseStateResponse({ code: 0, data: { state: "s-1", authUrl: "https://x/login?state=s-1" } }),
    ).toEqual({ state: "s-1", authUrl: "https://x/login?state=s-1" });
    // 只有 state 时 authUrl 为空串(由 startWorkbuddyLogin 按约定拼)
    expect(parseStateResponse({ code: 0, data: { state: "s-1" } })).toEqual({
      state: "s-1",
      authUrl: "",
    });
    // 没有 state = 上游没签发,任何别的字段都不算数
    expect(parseStateResponse({ code: 0, data: {} })).toBeNull();
    expect(parseStateResponse("nope")).toBeNull();
  });

  it("token 轮询:只有 code 0 且有 accessToken 才算拿到", () => {
    // 实测 pending 形状:HTTP 200 + 业务码 11217
    expect(parseTokenResponse({ code: 11217, msg: "login ing..." })).toBeNull();
    expect(parseTokenResponse({ code: 0, data: {} })).toBeNull();
    const ok = parseTokenResponse({ code: 0, data: { accessToken: "at", refreshToken: "rt" } });
    expect(ok?.accessToken).toBe("at");
    expect(ok?.data["refreshToken"]).toBe("rt");
    // snake_case 也认
    expect(parseTokenResponse({ code: 200, data: { access_token: "at2" } })?.accessToken).toBe("at2");
  });

  it("信封 data:非对象一律当空", () => {
    expect(envelopeDataOf({ data: { a: 1 } })).toEqual({ a: 1 });
    expect(envelopeDataOf({ data: null })).toEqual({});
    expect(envelopeDataOf({ data: [1, 2] })).toEqual({});
    expect(envelopeDataOf(undefined)).toEqual({});
  });

  it("到期时间:绝对秒/毫秒与相对 TTL 都认", () => {
    const now = 1_700_000_000_000;
    // 相对 TTL(秒)
    expect(expiryMsOf({ expiresIn: 3600 }, [], ["expiresIn"], now)).toBe(now + 3_600_000);
    // 绝对秒
    expect(expiryMsOf({ expires_at: 1_700_003_600 }, ["expires_at"], [], now)).toBe(1_700_003_600_000);
    // 绝对毫秒
    expect(expiryMsOf({ expiresAt: 1_700_003_600_000 }, ["expiresAt"], [], now)).toBe(1_700_003_600_000);
    // 都没有 = undefined(不是 0:调用方据此决定「上游没说」)
    expect(expiryMsOf({}, ["expiresAt"], ["expiresIn"], now)).toBeUndefined();
  });
});

describe("jwtIdentityOf(仅身份展示,不鉴权)", () => {
  it("解出 sub / nickname / uin / preferred_username", () => {
    const id = jwtIdentityOf(
      fakeJwt({ sub: "uuid-1", nickname: "1118", uin: "12345", preferred_username: "13800000000" }),
    );
    expect(id).toEqual({ sub: "uuid-1", nickname: "1118", uin: "12345", preferredUsername: "13800000000" });
  });

  it("不透明 token / 坏载荷 → 全空,不抛", () => {
    expect(jwtIdentityOf("opaque-token")).toEqual({ sub: "", nickname: "", uin: "", preferredUsername: "" });
    expect(jwtIdentityOf("a.%%%.c").sub).toBe("");
    // 载荷是数组:不是对象,按空处理
    expect(jwtIdentityOf(`h.${Buffer.from("[1,2]").toString("base64url")}.s`).sub).toBe("");
  });
});

describe("buildLoginSuccess(身份判据)", () => {
  const tokenData = { accessToken: "at", refreshToken: "rt", expiresIn: 3600, domain: "www.workbuddy.cn" };

  it("身份:资料 uid 优先", () => {
    const out = buildLoginSuccess(tokenData, "at", { uid: "u-1", nickname: "石英" });
    expect(out.uid).toBe("u-1");
    expect(out.nickname).toBe("石英");
    expect(out.domain).toBe("www.workbuddy.cn");
    expect(out.refreshToken).toBe("rt");
    expect(out.expiresAtMs).toBeGreaterThan(Date.now());
  });

  it("资料拿不到 → 用 JWT sub 兜底;展示名回落到登录名(宁可显示手机号也不显示「未命名」)", () => {
    const token = fakeJwt({ sub: "uuid-9", preferred_username: "13800000000" });
    const out = buildLoginSuccess({ accessToken: token }, token, {});
    expect(out.uid).toBe("uuid-9");
    expect(out.nickname).toBe("13800000000");
  });

  it("⚠️ 两边都没有身份 → 抛错拒绝入库(否则每个账号算成同一个 id,后登覆盖先登)", () => {
    expect(() => buildLoginSuccess({ accessToken: "opaque" }, "opaque", {})).toThrow(/无法识别这个账号/);
  });

  it("上游没给到期 = 0(宿主据此自己算),refresh 到期有就给", () => {
    const out = buildLoginSuccess(
      { accessToken: "at", refreshExpiresIn: 60, domain: "d" },
      "at",
      { uid: "u" },
    );
    expect(out.expiresAtMs).toBe(0);
    expect(out.refreshExpiresAtMs).toBeGreaterThan(Date.now());
  });
});

describe("登录会话生命周期", () => {
  it("发起 → 轮询 pending → 拿到凭据后会话结束", async () => {
    const responses = [
      jsonResponse({ code: 0, data: { state: "st-1", authUrl: "https://www.codebuddy.cn/login?state=st-1" } }),
      jsonResponse({ code: 11217, msg: "login ing..." }),
      jsonResponse({
        code: 0,
        data: {
          accessToken: fakeJwt({ sub: "uuid-7", preferred_username: "138" }),
          refreshToken: "rt-7",
          expiresIn: 3600,
          domain: "www.workbuddy.cn",
        },
      }),
      jsonResponse({ code: 0, data: { uid: "", nickname: "" } }),
      jsonResponse({ code: 0, data: { uid: "uuid-7", nickname: "1118" } }),
    ];
    const fetchImpl = vi.fn(async () => responses.shift() ?? jsonResponse({ code: 1 }));

    const started = await startWorkbuddyLogin("cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect("error" in started).toBe(false);
    if ("error" in started) return;
    expect(started.authUrl).toBe("https://www.codebuddy.cn/login?state=st-1");
    expect(workbuddyLoginCount()).toBe(1);

    expect(await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      done: false,
    });

    const done = await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(done.done).toBe(true);
    if (done.done && "account" in done) {
      expect(done.account.uid).toBe("uuid-7");
      expect(done.account.nickname).toBe("1118");
      expect(done.account.refreshToken).toBe("rt-7");
    } else {
      throw new Error("应当拿到账号");
    }
    // 终态后会话已移除
    expect(workbuddyLoginCount()).toBe(0);
  });

  it("多次 11217「login ing...」都应 done:false 继续等（未授权不是失败）", async () => {
    // 2026-12-15：WorkBuddy 扫码登录卡「进行中…」排查 —— 上游未授权时回
    // HTTP 200 + {"code":11217,"msg":"login ing..."}；parseTokenResponse 对
    // 非 0/200 返回 null ⇒ done:false，插件 callback 继续轮询，不该第一轮就退出。
    const responses = [
      jsonResponse({ code: 0, data: { state: "st-11217", authUrl: "https://www.codebuddy.cn/login?state=st-11217" } }),
      jsonResponse({ code: 11217, msg: "login ing..." }),
      jsonResponse({ code: 11217, msg: "login ing..." }),
      jsonResponse({ code: 11217, msg: "login ing..." }),
      jsonResponse({
        code: 0,
        data: { accessToken: fakeJwt({ sub: "uuid-11217" }), refreshToken: "rt-11217", expiresIn: 3600, domain: "d" },
      }),
      jsonResponse({ code: 0, data: { uid: "uuid-11217", nickname: "测试号" } }),
    ];
    const fetchImpl = vi.fn(async () => responses.shift() ?? jsonResponse({ code: 1 }));
    const started = await startWorkbuddyLogin("cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    if ("error" in started) throw new Error(started.error);
    for (let i = 0; i < 3; i += 1) {
      expect(await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
        done: false,
      });
    }
    const done = await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(done.done).toBe(true);
    if (done.done && "account" in done) expect(done.account.uid).toBe("uuid-11217");
    else throw new Error("应当拿到账号");
  });

  it("区域不匹配 / 未知 id:不发请求就报错(拿错的 state 不该白打上游)", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ code: 0, data: { state: "st-1" } }));
    const started = await startWorkbuddyLogin("cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    if ("error" in started) throw new Error(started.error);

    expect(await pollWorkbuddyLogin(started.loginId, "global", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      done: true,
      error: expect.stringContaining("另一个区域"),
    });
    expect(await pollWorkbuddyLogin("nope", "cn", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      done: true,
      error: expect.stringContaining("不存在"),
    });
    expect(fetchImpl).toHaveBeenCalledTimes(1); // 只有最初那次 state
  });

  it("传输抖动不判死:仍 done:false,用户还可以继续扫", async () => {
    const fetchImpl = vi
      .fn()
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { state: "st-2" } }))
      .mockRejectedValueOnce(new Error("ECONNRESET"))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { accessToken: "at", refreshToken: "rt", domain: "d" } }))
      .mockResolvedValueOnce(jsonResponse({ code: 0, data: { uid: "u-2" } }));
    const started = await startWorkbuddyLogin("cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    if ("error" in started) throw new Error(started.error);

    expect(await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch })).toEqual({
      done: false,
    });
    const done = await pollWorkbuddyLogin(started.loginId, "cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    expect(done.done).toBe(true);
  });

  it("超过生死线 → 报超时并移除会话", async () => {
    let now = 1_700_000_000_000;
    const fetchImpl = vi.fn(async () => jsonResponse({ code: 0, data: { state: "st-3" } }));
    const started = await startWorkbuddyLogin("cn", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    });
    if ("error" in started) throw new Error(started.error);

    now += WORKBUDDY_LOGIN_TIMEOUT_MS + 1;
    const polled = await pollWorkbuddyLogin(started.loginId, "cn", {
      fetchImpl: fetchImpl as unknown as typeof fetch,
      now: () => now,
    });
    expect(polled).toEqual({ done: true, error: expect.stringContaining("超时") });
    expect(workbuddyLoginCount()).toBe(0);
  });

  it("上游拒发 state / 非 JSON:如实报错,不留会话", async () => {
    const noState = vi.fn(async () => jsonResponse({ code: 500, msg: "nope" }));
    const a = await startWorkbuddyLogin("cn", { fetchImpl: noState as unknown as typeof fetch });
    expect("error" in a).toBe(true);

    const notJson = vi.fn(async () => new Response("<html>404</html>", { status: 404 }));
    const b = await startWorkbuddyLogin("cn", { fetchImpl: notJson as unknown as typeof fetch });
    expect("error" in b).toBe(true);
    expect(workbuddyLoginCount()).toBe(0);
  });

  it("取消:会话移除,再轮询报不存在", async () => {
    const fetchImpl = vi.fn(async () => jsonResponse({ code: 0, data: { state: "st-4" } }));
    const started = await startWorkbuddyLogin("cn", { fetchImpl: fetchImpl as unknown as typeof fetch });
    if ("error" in started) throw new Error(started.error);
    expect(cancelWorkbuddyLogin(started.loginId)).toEqual({ ok: true });
    expect(workbuddyLoginCount()).toBe(0);
    expect(cancelWorkbuddyLogin(started.loginId).ok).toBe(false);
  });
});
