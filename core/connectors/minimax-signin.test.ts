/**
 * minimax-signin.ts 的 401 自动续期路径测试(2026-11-08)。
 *
 * 起因:线上报「minimax signin status 鉴权失败(HTTP 401)…(已尝试用
 * refresh_token 自动续期,仍失败)」,但这条文案把上游的确定答案
 * (`invalid_grant: this refresh token can no longer be used`)吞掉了,
 * 用户看不出真正要做的是**重新授权**。这里锁住三种分支的错误文案,
 * 防止以后又把原因吞回去。
 *
 * 2026-12-16 追加:设备码登录(RFC 8628 + PKCE S256)—— 用户报「minimax 没有
 * 手动触发的登录功能」,流程由 scripts/minimax-device-login.mjs 面板化而来。
 * 零真实网络:全部注入假 fetch / 假时钟 / 即时 sleep。
 */
import { describe, expect, it, vi } from "vitest";
import { createHash } from "node:crypto";

import {
  minimaxAccountOf,
  minimaxDeviceChallenge,
  minimaxDeviceToken,
  minimaxMembershipIdentity,
  minimaxSigninStatus,
  type MinimaxAccount,
  type MinimaxDeviceChallenge,
} from "./minimax-signin.js";

const ACCOUNT: MinimaxAccount = {
  region: "cn",
  token: "old-token",
  bearer: "old-token",
  uuid: "uuid-1",
  deviceId: "device-1",
  userId: "123",
};

/** 假 fetch:每次都回 401(上游对过期令牌常回空 body)。 */
function fake401() {
  return vi.fn(async () => new Response('{"error":"invalid access token"}', { status: 401 }));
}

function optsWith(fetchFn: ReturnType<typeof fake401>, extra: object = {}) {
  return { fetchFn: fetchFn as unknown as typeof fetch, ...extra };
}

describe("minimaxSigninStatus 401 自动续期", () => {
  it("续期回调被上游拒绝:错误信息带出真实原因,且不再重试请求", async () => {
    const fetchFn = fake401();
    await expect(
      minimaxSigninStatus(
        ACCOUNT,
        optsWith(fetchFn, {
          onAuthExpired: async () => {
            throw new Error("minimax 自动续期失败: invalid_grant —— 该账号需重新授权");
          },
        }),
      ),
    ).rejects.toThrow(/自动续期未成功: .*invalid_grant.*重新授权/s);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("续期拿到新令牌仍 401:文案区分「已换新令牌」与「没救成」", async () => {
    const fetchFn = fake401();
    await expect(
      minimaxSigninStatus(
        ACCOUNT,
        optsWith(fetchFn, {
          onAuthExpired: async (acct: MinimaxAccount) => ({
            ...acct,
            token: "fresh-token",
            bearer: "fresh-token",
          }),
        }),
      ),
    ).rejects.toThrow(/换新令牌并重试.*设备指纹/);
    expect(fetchFn).toHaveBeenCalledTimes(2);
  });

  it("回调返回 null(无 refresh_token):指明没有可用续期凭据", async () => {
    const fetchFn = fake401();
    await expect(
      minimaxSigninStatus(ACCOUNT, optsWith(fetchFn, { onAuthExpired: async () => null })),
    ).rejects.toThrow(/没有可用的 refresh_token/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("未注入续期回调:保持原来的简洁文案", async () => {
    const fetchFn = fake401();
    await expect(minimaxSigninStatus(ACCOUNT, optsWith(fetchFn))).rejects.toThrow(
      /^minimax signin status 鉴权失败\(HTTP 401\):凭据可能已过期$/,
    );
  });
});

// ---------------------------------------------------------------------------
// 设备码登录(2026-12-16,scripts/minimax-device-login.mjs 的面板化)
// ---------------------------------------------------------------------------

/** 造一个带 phone claim 的假 id_token(JWT 形态:header.payload.sig,只解 payload)。 */
function fakeJwt(claims: Record<string, unknown>): string {
  const b64 = (obj: unknown) =>
    Buffer.from(JSON.stringify(obj)).toString("base64url");
  return `${b64({ alg: "none" })}.${b64(claims)}.sig`;
}

describe("minimaxDeviceChallenge(申请设备码)", () => {
  it("请求形状:client_id + S256 challenge + scope/audience;应答字段全带出", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(
        JSON.stringify({
          device_code: "dc-1",
          user_code: "ABCD-1234",
          verification_uri_complete: "https://account.minimax.cn/oauth-authorize?user_code=ABCD-1234",
          expires_in: 300,
          interval: 5,
        }),
        { status: 200, headers: { "content-type": "application/json" } },
      ),
    );
    const device = await minimaxDeviceChallenge("cn", { fetchFn: fetchFn as unknown as typeof fetch });
    expect(device.deviceCode).toBe("dc-1");
    expect(device.userCode).toBe("ABCD-1234");
    expect(device.verifyUrl).toContain("user_code=ABCD-1234");
    expect(device.expiresInS).toBe(300);
    expect(device.intervalS).toBe(5);
    // PKCE:challenge 必须是 sha256(verifier) 的 base64url(协议要求,上游会校验)。
    expect(device.verifier.length).toBeGreaterThan(40);
    const expectChallenge = createHash("sha256").update(device.verifier, "ascii").digest("base64url");
    const body = JSON.parse(String(fetchFn.mock.calls[0]![1]?.body)) as Record<string, unknown>;
    expect(body["code_challenge"]).toBe(expectChallenge);
    expect(body["code_challenge_method"]).toBe("S256");
    expect(body["client_id"]).toBe("mcode-public");
    expect(body["scope"]).toBe("agent.default");
    expect(body["audience"]).toBe("agent-backend");
    expect(String(fetchFn.mock.calls[0]![0])).toBe("https://account.minimax.cn/oauth2/device/code");
  });

  it("上游没给 verification_uri_complete:用 user_code 拼 oauth-authorize", async () => {
    const fetchFn = vi.fn(async (_url: string | URL | Request, _init?: RequestInit) =>
      new Response(JSON.stringify({ device_code: "dc-2", user_code: "XY-99", expires_in: 300 }), {
        status: 200,
      }),
    );
    const device = await minimaxDeviceChallenge("global", { fetchFn: fetchFn as unknown as typeof fetch });
    expect(String(fetchFn.mock.calls[0]![0])).toBe("https://account.minimax.io/oauth2/device/code");
    expect(device.verifyUrl).toBe("https://account.minimax.io/oauth-authorize?user_code=XY-99");
  });

  it("被拒(HTTP 400)/ 缺 device_code / 非 JSON:如实报错", async () => {
    const reject = vi.fn(async () => new Response('{"error":"bad"}', { status: 400 }));
    await expect(
      minimaxDeviceChallenge("cn", { fetchFn: reject as unknown as typeof fetch }),
    ).rejects.toThrow(/申请设备码被拒\(HTTP 400\)/);
    const noCode = vi.fn(async () => new Response("{}", { status: 200 }));
    await expect(
      minimaxDeviceChallenge("cn", { fetchFn: noCode as unknown as typeof fetch }),
    ).rejects.toThrow(/缺少 device_code\/user_code/);
    const notJson = vi.fn(async () => new Response("<html>", { status: 200 }));
    await expect(
      minimaxDeviceChallenge("cn", { fetchFn: notJson as unknown as typeof fetch }),
    ).rejects.toThrow(/设备码响应形状不对/);
  });
});

describe("minimaxDeviceToken(轮询换 token)", () => {
  const CHALLENGE: MinimaxDeviceChallenge = {
    deviceCode: "dc-1",
    userCode: "AB-12",
    verifyUrl: "https://account.minimax.cn/oauth-authorize?user_code=AB-12",
    verifier: "verifier-1",
    expiresInS: 300,
    intervalS: 3,
  };

  /** 假时钟(每次 +1ms) + 即时 sleep —— 单测零真实等待。 */
  const fastClock = () => ({ now: () => performance.now(), sleep: async () => {} });

  it("pending → slow_down → 成功:换到令牌,身份从 id_token claims 解出", async () => {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (_url: string | URL | Request, init?: RequestInit) => {
      calls.push(String(init?.body));
      if (calls.length === 1) return new Response('{"error":"authorization_pending"}', { status: 400 });
      if (calls.length === 2) return new Response('{"error":"slow_down"}', { status: 400 });
      return new Response(
        JSON.stringify({
          access_token: "mmoat_new",
          refresh_token: "mmort_new",
          expires_in: 43200,
          id_token: fakeJwt({ phone: "13800001111", user_id: "u-9" }),
        }),
        { status: 200 },
      );
    }) as unknown as typeof fetch;
    const tok = await minimaxDeviceToken(CHALLENGE, "cn", {
      fetchFn,
      ...fastClock(),
    });
    expect(tok.accessToken).toBe("mmoat_new");
    expect(tok.refreshToken).toBe("mmort_new");
    expect(tok.expiresInS).toBe(43200);
    expect(tok.phone).toBe("13800001111");
    expect(tok.userId).toBe("u-9");
    // 每次轮询都带 device_code + code_verifier(RFC 8628 要求)。
    for (const body of calls) {
      expect(body).toContain("grant_type=urn%3Aietf%3Aparams%3Aoauth%3Agrant-type%3Adevice_code");
      expect(body).toContain("device_code=dc-1");
      expect(body).toContain("code_verifier=verifier-1");
    }
  });

  it("expired_token:如实终结并带上游描述,不再轮询", async () => {
    const fetchFn = vi.fn(async () =>
      new Response('{"error":"expired_token","error_description":"code expired"}', { status: 400 }),
    ) as unknown as typeof fetch;
    await expect(
      minimaxDeviceToken(CHALLENGE, "cn", { fetchFn, ...fastClock() }),
    ).rejects.toThrow(/设备授权失败\(expired_token\): code expired/);
    expect(fetchFn).toHaveBeenCalledTimes(1);
  });

  it("有效期到仍未授权:报「未被授权」让用户重新发起", async () => {
    const fetchFn = vi.fn(async () =>
      new Response('{"error":"authorization_pending"}', { status: 400 }),
    ) as unknown as typeof fetch;
    // 假时钟:第一次读是 0,之后全部超过 deadline ⇒ 只轮询一轮就被生死线拦下。
    let tick = 0;
    await expect(
      minimaxDeviceToken(CHALLENGE, "cn", {
        fetchFn,
        now: () => (tick++ === 0 ? 0 : CHALLENGE.expiresInS * 1000 + 1),
        sleep: async () => {},
      }),
    ).rejects.toThrow(/设备码在有效期内未被授权/);
  });

  it("signal 取消:立即退出,不再轮询", async () => {
    const controller = new AbortController();
    controller.abort();
    const fetchFn = vi.fn(async () => new Response("{}", { status: 200 })) as unknown as typeof fetch;
    await expect(
      minimaxDeviceToken(CHALLENGE, "cn", { fetchFn, signal: controller.signal, ...fastClock() }),
    ).rejects.toThrow(/已取消/);
    expect(fetchFn).not.toHaveBeenCalled();
  });
});

/**
 * 2026-12-16 用户报「minimax 明细接口失败」实测定位:
 * `raw.uid` 存的是**显示名**(设备码登录时 phone>email>userId 全无时的哈希兜底,
 * 形如 `mm-033ecfc6`),它被当 user_id 塞进查询串 ⇒ 上游只认纯数字 ⇒ 恒 400
 * `{"errorCode":50001}`。这里锁住「显示名不进 userId」。
 */
describe("minimaxAccountOf 的 userId 口径", () => {
  it("只认 raw.user_id,不认 raw.uid(显示名)", () => {
    const acct = minimaxAccountOf({
      token: "TOKEN-XYZ",
      region: "cn",
      extra: { uuid: "u-1", device_id: "d-1", uid: "mm-033ecfc6" },
    });
    expect(acct.userId).toBeNull();
  });

  it("raw.user_id 是纯数字时照旧带出", () => {
    const acct = minimaxAccountOf({
      token: "TOKEN-XYZ",
      region: "cn",
      extra: { uuid: "u-1", device_id: "d-1", user_id: "570298438491041801" },
    });
    expect(acct.userId).toBe("570298438491041801");
  });
});

/**
 * 上游账号身份探测（task-24，2026-12-19 用户报「我今天早上登录的是两个不同的账号」）。
 *
 * 事故：minimax 设备码登录拿不到稳定本地身份 ⇒ 判重按 region ⇒ 同一账号的两个
 * 设备会话被登成两个座位（实测 `minimax` 与 `minimax#3` 的 op_group_id 逐字相同）。
 * `minimaxMembershipIdentity` 用新 token 只读打一次 membership 取 op_group_id。
 *
 * 纪律（任务卡）：**只读**接口、**绝不触发续期**、探测失败一律回 null（登录不能失败）。
 */
describe("minimaxMembershipIdentity（上游账号身份，只读）", () => {
  /** 假 fetch：按 URL 路由应答；记录调用次数（断言「401 不重试」）。 */
  function fakeFetch(routes: Array<{ match: RegExp; status?: number; body?: unknown }>): {
    fetchFn: typeof fetch;
    calls: string[];
  } {
    const calls: string[] = [];
    const fetchFn = vi.fn(async (input: string | URL | Request) => {
      const url = String(input);
      calls.push(url);
      for (const r of routes) {
        if (r.match.test(url)) {
          return new Response(JSON.stringify(r.body ?? {}), {
            status: r.status ?? 200,
            headers: { "content-type": "application/json" },
          });
        }
      }
      return new Response("not found", { status: 404 });
    }) as unknown as typeof fetch;
    return { fetchFn, calls };
  }

  it("应答里的 op_group_id 带出（data 信封口径）", async () => {
    const { fetchFn } = fakeFetch([
      { match: /get_membership_info/, body: { data: { op_group_id: "2113583107994030795" } } },
    ]);
    const identity = await minimaxMembershipIdentity(ACCOUNT, { fetchFn });
    expect(identity).toEqual({ opGroupId: "2113583107994030795" });
  });

  it("401 → null，且**只打一次**（身份探测绝不触发续期/重试）", async () => {
    const { fetchFn, calls } = fakeFetch([{ match: /get_membership_info/, status: 401, body: {} }]);
    const identity = await minimaxMembershipIdentity(ACCOUNT, { fetchFn });
    expect(identity).toBeNull();
    expect(calls.filter((u) => u.includes("get_membership_info"))).toHaveLength(1);
  });

  it("网络失败 / 非 JSON / 缺字段 → 一律 null（探测失败 ≠ 登录失败）", async () => {
    const boom = vi.fn(async () => {
      throw new Error("connect ECONNREFUSED");
    }) as unknown as typeof fetch;
    expect(await minimaxMembershipIdentity(ACCOUNT, { fetchFn: boom })).toBeNull();

    const nonJson = vi.fn(async () => new Response("<html>502</html>", { status: 200 })) as unknown as typeof fetch;
    expect(await minimaxMembershipIdentity(ACCOUNT, { fetchFn: nonJson })).toBeNull();

    const missing = fakeFetch([{ match: /get_membership_info/, body: { data: {} } }]);
    expect(await minimaxMembershipIdentity(ACCOUNT, { fetchFn: missing.fetchFn })).toBeNull();
  });
});
