/**
 * core/connectors/trae-login.ts 测试（mock fetch + 本地回调服务器，零真实上游）。
 *
 * 覆盖：
 * - 设备身份：machine_id 64 hex、device_id 15 位数字、两次不同、P-256 密钥对、PKCE S256；
 * - 授权 URL 参数齐全（对照 wild-work login.go）；
 * - 回调解析优先序：refreshToken > userJwt.RefreshToken > userJwt.Token > authCodeInfo.AuthCode；
 * - AuthCode 交换：body / DeviceInfo / 公钥；4xx 终态、5xx/429 换 origin、403+20401 设备上限；
 * - GetUserInfo；本地回调服务 GET/POST /authorize 成功握手与超时取消；
 * - 客户端登录态发现包装（多账号候选、不猜）与 metadata 设备字段。
 */

import { describe, expect, it } from "vitest";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { createCipheriv, createHash, createPrivateKey, createPublicKey, randomBytes } from "node:crypto";
import { tmpdir } from "node:os";
import { join } from "node:path";

import {
  TRAE_API_HOST,
  TRAE_API_HOST_FALLBACK,
  TRAE_AUTHCODE_EXCHANGE_PATH,
  TRAE_AUTH_URL_BASE,
  TRAE_CODE_DEVICE_LIMIT,
  TRAE_DEVICE_BRAND,
  TRAE_GET_USER_INFO_PATH,
  TRAE_IDE_VERSION,
  TRAE_LOGIN_CLIENT_ID,
  TRAE_OS_VERSION,
  TRAE_PLUGIN_VERSION,
  TraeAuthCodeRejectedError,
  TraeClientSelectionError,
  TraeDeviceLimitError,
  TraeLoginError,
  authCodeOrigins,
  buildAuthCodeExchangeBody,
  buildTraeAuthUrl,
  buildTraeLoginMetadata,
  clientProfileOf,
  exchangeTraeAuthCode,
  generateTraeDeviceKeypair,
  generateTraeLoginIdentity,
  generateTraePkce,
  getTraeUserInfo,
  importTraeClientAccounts,
  parseAuthCodeExchangeResponse,
  parseTraeCallback,
  parseTraeUserInfo,
  pickTraeClientAccount,
  randomTraeDeviceId,
  randomTraeMachineId,
  startTraeCallbackServer,
  startTraeIndependentLogin,
  mergeCallbackBody,
} from "./trae-login.js";
import { AUTH_STORAGE_KEY, DEVICE_CENTER_PREFIX } from "./trae.js";
import type { DiscoveredAccount } from "./discover.js";
import { HEADER_AES } from "./trae.js";
import * as discoverModule from "./discover.js";

// ---------------------------------------------------------------------------
// 工具
// ---------------------------------------------------------------------------

interface Call {
  url: string;
  method: string;
  headers: Record<string, string>;
  body: unknown;
}

function headersOf(init?: RequestInit): Record<string, string> {
  const out: Record<string, string> = {};
  if (init?.headers) {
    const h = init.headers as Record<string, string> | Headers;
    if (typeof (h as Headers).forEach === "function") {
      (h as Headers).forEach((v, k) => {
        out[k.toLowerCase()] = v;
      });
    } else {
      for (const [k, v] of Object.entries(h)) out[k.toLowerCase()] = v;
    }
  }
  return out;
}

function mockFetch(
  handler: (call: Call) => { status: number; body: unknown } | Promise<{ status: number; body: unknown }>,
): { fetchFn: typeof fetch; calls: Call[] } {
  const calls: Call[] = [];
  const fetchFn = (async (input: string | URL | Request, init?: RequestInit) => {
    const url = String(input);
    const rawBody = typeof init?.body === "string" ? init.body : "";
    let body: unknown = rawBody;
    try {
      body = rawBody ? JSON.parse(rawBody) : undefined;
    } catch {
      body = rawBody;
    }
    const call: Call = {
      url,
      method: (init?.method ?? "GET").toUpperCase(),
      headers: headersOf(init),
      body,
    };
    calls.push(call);
    const res = await handler(call);
    const text = typeof res.body === "string" ? res.body : JSON.stringify(res.body);
    return new Response(text, { status: res.status, headers: { "content-type": "application/json" } });
  }) as unknown as typeof fetch;
  return { fetchFn, calls };
}

const BASE64URL_RE = /^[A-Za-z0-9_-]+$/;
const HEX64_RE = /^[0-9a-f]{64}$/;
const DIGITS15_RE = /^\d{15}$/;

// ---------------------------------------------------------------------------
// 设备身份 / PKCE
// ---------------------------------------------------------------------------

describe("设备身份生成", () => {
  it("machine_id = 64 位 hex、device_id = 15 位数字、P-256 密钥对、PKCE S256", () => {
    const a = generateTraeLoginIdentity();
    const b = generateTraeLoginIdentity();
    expect(a.machine_id).toMatch(HEX64_RE);
    expect(a.device_id).toMatch(DIGITS15_RE);
    expect(b.machine_id).toMatch(HEX64_RE);
    expect(b.device_id).toMatch(DIGITS15_RE);
    // 两次独立授权必须得到不同设备号（设备号在登录时确定）
    expect(a.machine_id).not.toBe(b.machine_id);
    expect(a.device_id).not.toBe(b.device_id);

    // 密钥对：P-256 PEM，公钥可从私钥重新导出且一致
    expect(a.device_keypair.private_key_pem).toContain("BEGIN PRIVATE KEY");
    expect(a.device_keypair.public_key_pem).toContain("BEGIN PUBLIC KEY");
    expect(a.device_keypair.private_key_pem).not.toBe(b.device_keypair.private_key_pem);
    const derivedPub = generateP256PublicFromPrivate(a.device_keypair.private_key_pem);
    expect(derivedPub).toBe(a.device_keypair.public_key_pem);

    // PKCE：verifier base64url，challenge = base64url(sha256(verifier))
    expect(a.code_verifier).toMatch(BASE64URL_RE);
    expect(a.code_challenge).toMatch(BASE64URL_RE);
    const expected = createHash("sha256").update(a.code_verifier, "ascii").digest("base64url");
    expect(a.code_challenge).toBe(expected);
  });

  it("随机工具：machine_id 全 hex、device_id 恒 15 位数字、PKCE 每次不同且可校验", () => {
    const seen = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const id = randomTraeDeviceId();
      expect(id).toMatch(DIGITS15_RE);
      expect(seen.has(id)).toBe(false);
      seen.add(id);
      expect(randomTraeMachineId()).toMatch(HEX64_RE);
    }
    const p1 = generateTraePkce();
    const p2 = generateTraePkce();
    expect(p1.verifier).not.toBe(p2.verifier);
    expect(p1.challenge).not.toBe(p2.challenge);
    expect(createHash("sha256").update(p1.verifier, "ascii").digest("base64url")).toBe(p1.challenge);
    const k1 = generateTraeDeviceKeypair();
    const k2 = generateTraeDeviceKeypair();
    expect(k1.private_key_pem).not.toBe(k2.private_key_pem);
  });
});

function generateP256PublicFromPrivate(privatePem: string): string {
  // 用 node:crypto 从私钥重建公钥：与 trae-login.generateTraeDeviceKeypair 同源。
  const key = createPrivateKey(privatePem);
  const pub = createPublicKey(key);
  return pub.export({ type: "spki", format: "pem" }).toString();
}

// ---------------------------------------------------------------------------
// 授权 URL
// ---------------------------------------------------------------------------

describe("buildTraeAuthUrl", () => {
  it("参数齐全并按参考实现取值", () => {
    const identity = generateTraeLoginIdentity();
    const url = buildTraeAuthUrl({
      identity,
      callbackUrl: "http://127.0.0.1:4567/authorize",
      loginTraceId: "0f9b52e9-a63f-48e5-9bcf-888c822a5a8e",
    });
    const u = new URL(url);
    expect(`${u.origin}${u.pathname}`).toBe(TRAE_AUTH_URL_BASE);
    const q = u.searchParams;
    expect(q.get("login_version")).toBe("1");
    expect(q.get("auth_from")).toBe("solo");
    expect(q.get("login_channel")).toBe("native_ide");
    expect(q.get("plugin_version")).toBe(TRAE_PLUGIN_VERSION);
    expect(q.get("auth_type")).toBe("local");
    expect(q.get("client_id")).toBe(TRAE_LOGIN_CLIENT_ID);
    expect(q.get("redirect")).toBe("0");
    expect(q.get("login_trace_id")).toBe("0f9b52e9-a63f-48e5-9bcf-888c822a5a8e");
    expect(q.get("auth_callback_url")).toBe("http://127.0.0.1:4567/authorize");
    expect(q.get("machine_id")).toBe(identity.machine_id);
    expect(q.get("device_id")).toBe(identity.device_id);
    expect(q.get("x_device_id")).toBe(identity.device_id);
    expect(q.get("x_machine_id")).toBe(identity.machine_id);
    expect(q.get("x_device_brand")).toBe(TRAE_DEVICE_BRAND);
    expect(q.get("x_device_type")).toBe("windows");
    expect(q.get("x_os_version")).toBe(TRAE_OS_VERSION);
    expect(q.get("x_env")).toBe("");
    expect(q.get("x_app_version")).toBe(TRAE_IDE_VERSION);
    expect(q.get("x_app_type")).toBe("stable");
    expect(q.get("code_challenge")).toBe(identity.code_challenge);
    expect(q.get("code_challenge_method")).toBe("S256");
    expect(q.get("hide_saas_login")).toBe("true");
    expect(q.get("channel_name")).toBe("common");
    expect(q.get("click_id")).toBe(`TRAE SOLOSetup-stable-${TRAE_PLUGIN_VERSION}`);
    // login_trace_id 是 v4 UUID
    expect(q.get("login_trace_id")).toMatch(/^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/);
  });
});

// ---------------------------------------------------------------------------
// 回调解析
// ---------------------------------------------------------------------------

describe("parseTraeCallback", () => {
  it("refreshToken 最高优先", () => {
    const info = parseTraeCallback(
      "http://127.0.0.1:1/authorize?refreshToken=R1&host=https%3A%2F%2Fapi.trae.com.cn&userJwt=%7B%22RefreshToken%22%3A%22JR%22%7D&authCodeInfo=%7B%22AuthCode%22%3A%22AC%22%7D",
    );
    expect(info).toEqual({
      refreshToken: "R1",
      accessToken: "",
      authCode: "",
      host: "https://api.trae.com.cn",
    });
  });

  it("无 refreshToken → userJwt.RefreshToken", () => {
    const jwt = encodeURIComponent(JSON.stringify({ RefreshToken: "R2", Token: "T2" }));
    const info = parseTraeCallback(`http://127.0.0.1:1/authorize?userJwt=${jwt}`);
    expect(info.refreshToken).toBe("R2");
    expect(info.accessToken).toBe("");
  });

  it("无 refresh → userJwt.Token", () => {
    const jwt = encodeURIComponent(JSON.stringify({ Token: "T3" }));
    const info = parseTraeCallback(`http://127.0.0.1:1/authorize?userJwt=${jwt}`);
    expect(info.accessToken).toBe("T3");
    expect(info.refreshToken).toBe("");
  });

  it("userJwt 二次 URL 编码也能解", () => {
    const once = JSON.stringify({ Token: "T3" });
    const info = parseTraeCallback(
      `http://127.0.0.1:1/authorize?userJwt=${encodeURIComponent(encodeURIComponent(once))}`,
    );
    expect(info.accessToken).toBe("T3");
  });

  it("authCodeInfo JSON（含 Result 包裹）→ AuthCode；原始 code 也认", () => {
    const json = encodeURIComponent(JSON.stringify({ AuthCode: "A1", ExpireAt: 1 }));
    expect(parseTraeCallback(`http://127.0.0.1:1/authorize?authCodeInfo=${json}&host=https://h.test`).authCode).toBe("A1");
    const wrapped = encodeURIComponent(JSON.stringify({ Result: { AuthCode: "A2" } }));
    expect(parseTraeCallback(`http://127.0.0.1:1/authorize?authCodeInfo=${wrapped}`).authCode).toBe("A2");
    expect(parseTraeCallback("http://127.0.0.1:1/authorize?authCodeInfo=RAWCODE").authCode).toBe("RAWCODE");
  });

  it("空 URL / 无凭证 → 全空", () => {
    expect(parseTraeCallback("")).toEqual({ refreshToken: "", accessToken: "", authCode: "", host: "" });
    expect(parseTraeCallback("http://127.0.0.1:1/authorize?host=https://h")).toEqual({
      refreshToken: "",
      accessToken: "",
      authCode: "",
      host: "https://h",
    });
  });

  it("mergeCallbackBody：POST JSON 字段补进 query（已有键不覆盖）", () => {
    const merged = mergeCallbackBody(
      "http://127.0.0.1:1/authorize?host=https://h",
      JSON.stringify({ refreshToken: "POST-R", host: "https://ignored" }),
    );
    const q = new URL(merged).searchParams;
    expect(q.get("refreshToken")).toBe("POST-R");
    expect(q.get("host")).toBe("https://h");
  });
});

// ---------------------------------------------------------------------------
// 本地回调服务器
// ---------------------------------------------------------------------------

describe("本地回调服务（GET/POST /authorize）", () => {
  it("GET 回调带 authCodeInfo → 返回 200 页面并解析出 AuthCode，关闭服务", async () => {
    const server = await startTraeCallbackServer({ timeoutMs: 2000 });
    const waiting = server.wait();
    const ac = encodeURIComponent(JSON.stringify({ AuthCode: "CODE-GET" }));
    const res = await fetch(`${server.callbackUrl}?authCodeInfo=${ac}&host=${encodeURIComponent("https://cb.trae.cn")}`);
    expect(res.status).toBe(200);
    expect(await res.text()).toContain("登录回调已收到");
    const info = await waiting;
    expect(info.authCode).toBe("CODE-GET");
    expect(info.host).toBe("https://cb.trae.cn");
    await server.close();
  });

  it("POST JSON 回调带 refreshToken → 解析出 refreshToken；非 /authorize 路径 404", async () => {
    const server = await startTraeCallbackServer({ timeoutMs: 2000 });
    const notFound = await fetch(`http://127.0.0.1:${server.port}/other`);
    expect(notFound.status).toBe(404);
    const waiting = server.wait();
    const res = await fetch(server.callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: "RT-POST", host: "https://api.trae.cn" }),
    });
    expect(res.status).toBe(200);
    const info = await waiting;
    expect(info.refreshToken).toBe("RT-POST");
    expect(info.host).toBe("https://api.trae.cn");
    await server.close();
  });

  it("缺凭证的回调回 400 且继续等待；超时抛 TraeLoginError", async () => {
    const server = await startTraeCallbackServer({ timeoutMs: 120 });
    const waiting = server.wait();
    const empty = await fetch(server.callbackUrl);
    expect(empty.status).toBe(400);
    await expect(waiting).rejects.toThrow(TraeLoginError);
    await expect(waiting).rejects.toThrow(/超时/);
  });

  it("AbortSignal 取消等待 → TraeLoginError(授权已取消)", async () => {
    const server = await startTraeCallbackServer({ timeoutMs: 5000 });
    const controller = new AbortController();
    const waiting = server.wait(controller.signal);
    controller.abort();
    await expect(waiting).rejects.toThrow(/授权已取消/);
    await server.close();
  });
});

// ---------------------------------------------------------------------------
// AuthCode 交换
// ---------------------------------------------------------------------------

describe("AuthCode 交换", () => {
  const identity = generateTraeLoginIdentity();

  it("body：ClientID/AuthCode/CodeVerifier/IDEVersion + DeviceInfo + 公钥 PEM", () => {
    const body = buildAuthCodeExchangeBody({
      authCode: "AUTH-CODE-1",
      codeVerifier: identity.code_verifier,
      identity,
      deviceName: "PC-TEST",
    }) as Record<string, unknown>;
    expect(body["ClientID"]).toBe(TRAE_LOGIN_CLIENT_ID);
    expect(body["AuthCode"]).toBe("AUTH-CODE-1");
    expect(body["CodeVerifier"]).toBe(identity.code_verifier);
    expect(body["IDEVersion"]).toBe(TRAE_IDE_VERSION);
    const di = body["DeviceInfo"] as Record<string, unknown>;
    expect(di).toEqual({
      DeviceID: identity.device_id,
      MachineID: identity.machine_id,
      PlatformCode: "SOLO_PC",
      DeviceType: "PC",
      DeviceName: "PC-TEST",
      DeviceModel: TRAE_DEVICE_BRAND,
      ClientVersion: TRAE_IDE_VERSION,
      DevicePublicKey: identity.device_keypair.public_key_pem,
      DeviceBrand: TRAE_DEVICE_BRAND,
      DeviceCPU: "",
      OSInfo: "windows",
      OSVersion: TRAE_OS_VERSION,
    });
    expect(String(di["DevicePublicKey"])).toContain("BEGIN PUBLIC KEY");
  });

  it("候选 origin：回调 host 优先 + api.trae.cn + api.trae.com.cn，去重", () => {
    expect(authCodeOrigins("https://callback.example/")).toEqual([
      "https://callback.example",
      TRAE_API_HOST,
      TRAE_API_HOST_FALLBACK,
    ]);
    expect(authCodeOrigins(undefined)).toEqual([TRAE_API_HOST, TRAE_API_HOST_FALLBACK]);
    expect(authCodeOrigins(TRAE_API_HOST)).toEqual([TRAE_API_HOST, TRAE_API_HOST_FALLBACK]);
  });

  it("成功：POST 到候选 origin 的 /trae/api/v3/oauth/ExchangeToken，解析 access/refresh/expiry", async () => {
    const { fetchFn, calls } = mockFetch(() => ({
      status: 200,
      body: {
        Result: { AccessToken: "ACCESS-1", RefreshToken: "REFRESH-1", TokenExpireAt: 1_700_000_000_000 },
      },
    }));
    const res = await exchangeTraeAuthCode({
      authCode: "AC",
      codeVerifier: identity.code_verifier,
      identity,
      fetchFn,
      deviceName: "PC-TEST",
    });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${TRAE_API_HOST}${TRAE_AUTHCODE_EXCHANGE_PATH}`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.url).toContain("/trae/api/v3/oauth/ExchangeToken");
    const body = calls[0]!.body as Record<string, unknown>;
    expect((body["DeviceInfo"] as Record<string, unknown>)["DevicePublicKey"]).toBe(identity.device_keypair.public_key_pem);
    expect(res.accessToken).toBe("ACCESS-1");
    expect(res.refreshToken).toBe("REFRESH-1");
    expect(res.expiresAt).toBe(1_700_000_000);
    expect(res.host).toBe(TRAE_API_HOST);
  });

  it("解析也认小写 result/data 与 camel 字段", () => {
    expect(parseAuthCodeExchangeResponse({ data: { accessToken: "A", refreshToken: "R", expiresAt: 1_700_000_000 } })).toEqual(
      { accessToken: "A", refreshToken: "R", expiresAt: 1_700_000_000, host: "" },
    );
    expect(() => parseAuthCodeExchangeResponse({ Result: {} })).toThrow(/缺少 token/);
  });

  it("4xx（除 408/429）是终态：不换 origin，抛带首个 origin 真实响应的 SourceError", async () => {
    const { fetchFn, calls } = mockFetch(() => ({ status: 400, body: { code: 4001, message: "bad authCode" } }));
    const err = await exchangeTraeAuthCode({ authCode: "AC", codeVerifier: "v", identity, fetchFn }).catch((e) => e);
    expect(err).toBeInstanceOf(TraeAuthCodeRejectedError);
    expect((err as TraeAuthCodeRejectedError).status).toBe(400);
    expect((err as TraeAuthCodeRejectedError).origin).toBe(TRAE_API_HOST);
    expect((err as TraeAuthCodeRejectedError).terminal).toBe(true);
    expect(calls).toHaveLength(1);
  });

  it("429 / 408 / 5xx / 网络错误换下一个 origin；全部失败抛最后的候选错误", async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url.startsWith(TRAE_API_HOST)) return { status: 429, body: { message: "slow" } };
      return { status: 200, body: { Result: { AccessToken: "ACCESS-2", RefreshToken: "REF-2", TokenExpireAt: 1_700_000_010 } } };
    });
    const res = await exchangeTraeAuthCode({ authCode: "AC", codeVerifier: "v", identity, fetchFn });
    expect(res.accessToken).toBe("ACCESS-2");
    expect(res.host).toBe(TRAE_API_HOST_FALLBACK);
    expect(calls.map((c) => c.url)).toEqual([
      `${TRAE_API_HOST}${TRAE_AUTHCODE_EXCHANGE_PATH}`,
      `${TRAE_API_HOST_FALLBACK}${TRAE_AUTHCODE_EXCHANGE_PATH}`,
    ]);

    const { fetchFn: failFetch, calls: failCalls } = mockFetch((call) => ({
      status: call.url.startsWith(TRAE_API_HOST) ? 503 : 500,
      body: "down",
    }));
    const err = await exchangeTraeAuthCode({ authCode: "AC", codeVerifier: "v", identity, fetchFn: failFetch }).catch(
      (e) => e,
    );
    expect(err).toBeInstanceOf(TraeAuthCodeRejectedError);
    expect((err as TraeAuthCodeRejectedError).origin).toBe(TRAE_API_HOST_FALLBACK);
    expect((err as TraeAuthCodeRejectedError).terminal).toBe(false);
    expect(failCalls).toHaveLength(2);

    // 网络层拒绝（fetch throws）也换 origin
    let n = 0;
    const throwing = (async () => {
      n += 1;
      if (n === 1) throw new TypeError("fetch failed");
      return new Response(JSON.stringify({ Result: { Token: "T" } }), { status: 200 });
    }) as unknown as typeof fetch;
    const ok = await exchangeTraeAuthCode({ authCode: "AC", codeVerifier: "v", identity, fetchFn: throwing });
    expect(ok.accessToken).toBe("T");
    expect(n).toBe(2);
  });

  it("403 + 20401 = 设备数上限：抛 TraeDeviceLimitError 且不换 origin", async () => {
    const { fetchFn, calls } = mockFetch(() => ({
      status: 403,
      body: { code: TRAE_CODE_DEVICE_LIMIT, message: "Device limit reached" },
    }));
    const err = await exchangeTraeAuthCode({ authCode: "AC", codeVerifier: "v", identity, fetchFn }).catch((e) => e);
    expect(err).toBeInstanceOf(TraeDeviceLimitError);
    expect(String((err as Error).message)).toContain("设备数量已达上限");
    expect(calls).toHaveLength(1);
  });

  it("缺 authCode / codeVerifier 本地直接报错，零请求", async () => {
    const { fetchFn, calls } = mockFetch(() => ({ status: 200, body: {} }));
    await expect(exchangeTraeAuthCode({ authCode: "", codeVerifier: "v", identity, fetchFn })).rejects.toThrow(/缺少 AuthCode/);
    await expect(exchangeTraeAuthCode({ authCode: "a", codeVerifier: "", identity, fetchFn })).rejects.toThrow(/缺少 codeVerifier/);
    expect(calls).toHaveLength(0);
  });
});

// ---------------------------------------------------------------------------
// GetUserInfo
// ---------------------------------------------------------------------------

describe("GetUserInfo", () => {
  it("POST {host}/cloudide/api/v3/trae/GetUserInfo，带 X-Cloudide-Token，解析 uid/nickname/enterpriseId", async () => {
    const { fetchFn, calls } = mockFetch(() => ({
      status: 200,
      body: { Result: { uid: "u-1", nickname: "Nick", enterpriseId: "ent-1" } },
    }));
    const user = await getTraeUserInfo({ accessToken: "AT", host: TRAE_API_HOST, fetchFn });
    expect(calls).toHaveLength(1);
    expect(calls[0]!.url).toBe(`${TRAE_API_HOST}${TRAE_GET_USER_INFO_PATH}`);
    expect(calls[0]!.method).toBe("POST");
    expect(calls[0]!.headers["x-cloudide-token"]).toBe("AT");
    expect(user).toEqual({ uid: "u-1", nickname: "Nick", enterpriseId: "ent-1" });
  });

  it("解析兼容 Result/data/顶层与 snaken 字段；非 2xx 抛错", () => {
    expect(parseTraeUserInfo({ data: { user_id: "u2", user_name: "n2", enterprise_id: "e2" } })).toEqual({
      uid: "u2",
      nickname: "n2",
      enterpriseId: "e2",
    });
    const { fetchFn } = mockFetch(() => ({ status: 401, body: "unauthorized" }));
    return expect(getTraeUserInfo({ accessToken: "AT", host: TRAE_API_HOST, fetchFn })).rejects.toThrow(/HTTP 401/);
  });
});

// ---------------------------------------------------------------------------
// 独立授权完整流程（本地回调服务真实 HTTP + mock fetch）
// ---------------------------------------------------------------------------

describe("独立发起授权 startTraeIndependentLogin", () => {
  it("授权 URL + 本地 GET 回调(authCode) → 交换 → GetUserInfo → metadata 齐全", async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url.endsWith(TRAE_AUTHCODE_EXCHANGE_PATH)) {
        return { status: 200, body: { Result: { AccessToken: "AT-X", RefreshToken: "RT-X", TokenExpireAt: 1_700_000_000 } } };
      }
      if (call.url.endsWith(TRAE_GET_USER_INFO_PATH)) {
        return { status: 200, body: { Result: { uid: "uid-9", nickname: "nick-9", enterpriseId: "ent-9" } } };
      }
      throw new Error(`unexpected url ${call.url}`);
    });
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 3000, deviceName: "PC-TEST" });
    const authUrl = new URL(handle.url);
    expect(authUrl.searchParams.get("auth_callback_url")).toBe(handle.callbackUrl);
    expect(authUrl.searchParams.get("machine_id")).toBe(handle.identity.machine_id);
    expect(authUrl.searchParams.get("device_id")).toBe(handle.identity.device_id);
    expect(authUrl.searchParams.get("code_challenge")).toBe(handle.identity.code_challenge);
    expect(authUrl.searchParams.get("code_challenge_method")).toBe("S256");

    const pending = handle.callback();
    // 模拟浏览器回调（GET query authCodeInfo）
    const ac = encodeURIComponent(JSON.stringify({ AuthCode: "AUTH-CODE-1" }));
    const cbRes = await fetch(`${handle.callbackUrl}?authCodeInfo=${ac}`);
    expect(cbRes.status).toBe(200);
    const result = await pending;

    // 交换请求体带 PKCE verifier + 设备公钥 + 本机新生成设备号
    const exchangeCall = calls.find((c) => c.url.endsWith(TRAE_AUTHCODE_EXCHANGE_PATH))!;
    const body = exchangeCall.body as Record<string, unknown>;
    expect(body["AuthCode"]).toBe("AUTH-CODE-1");
    expect(body["CodeVerifier"]).toBe(handle.identity.code_verifier);
    expect(body["ClientID"]).toBe(TRAE_LOGIN_CLIENT_ID);
    const di = body["DeviceInfo"] as Record<string, unknown>;
    expect(di["DeviceID"]).toBe(handle.identity.device_id);
    expect(di["MachineID"]).toBe(handle.identity.machine_id);
    expect(di["DevicePublicKey"]).toBe(handle.identity.device_keypair.public_key_pem);

    expect(result.type).toBe("success");
    expect(result.access).toBe("AT-X");
    expect(result.refresh).toBe("RT-X");
    expect(result.uid).toBe("uid-9");
    expect(result.accountId).toBe("uid-9");
    const md = result.metadata;
    // 用户要求的 metadata 持久化字段
    expect(md["device_id"]).toBe(handle.identity.device_id);
    expect(md["machine_id"]).toBe(handle.identity.machine_id);
    expect((md["device_keypair"] as Record<string, unknown>)["private_key_pem"]).toBe(
      handle.identity.device_keypair.private_key_pem,
    );
    expect((md["device_keypair"] as Record<string, unknown>)["public_key_pem"]).toBe(
      handle.identity.device_keypair.public_key_pem,
    );
    expect(md["device_name"]).toBe("PC-TEST");
    expect(md["os_version"]).toBe(TRAE_OS_VERSION);
    expect(md["device_brand"]).toBe(TRAE_DEVICE_BRAND);
    expect(md["app_version"]).toBe("0.1.52");
    expect(md["edition"]).toBe("solo");
    expect(md["region"]).toBe("cn");
    expect(md["host"]).toBe(TRAE_API_HOST);
    expect(md["user_id"]).toBe("uid-9");
    expect(md["uid"]).toBe("uid-9");
    expect(md["source"]).toBe("oauth");
    expect(md["enterprise_id"]).toBe("ent-9");
    expect(md["nickname"]).toBe("nick-9");
  });

  it("回调直接给 refreshToken（POST JSON）→ 走 refresh 契约再 GetUserInfo", async () => {
    const { fetchFn, calls } = mockFetch((call) => {
      if (call.url.endsWith(TRAE_AUTHCODE_EXCHANGE_PATH)) {
        return { status: 200, body: { Result: { AccessToken: "AT-R", RefreshToken: "RT-R2", TokenExpireAt: 1_700_000_050 } } };
      }
      if (call.url.endsWith(TRAE_GET_USER_INFO_PATH)) {
        return { status: 200, body: { Result: { uid: "uid-r" } } };
      }
      throw new Error(`unexpected url ${call.url}`);
    });
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 3000 });
    const pending = handle.callback();
    const res = await fetch(handle.callbackUrl, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ refreshToken: "RT-R", host: "https://api.trae.cn" }),
    });
    expect(res.status).toBe(200);
    const result = await pending;
    const exchange = calls.find((c) => c.url.endsWith(TRAE_AUTHCODE_EXCHANGE_PATH))!;
    expect(exchange.url).toBe(`${TRAE_API_HOST}${TRAE_AUTHCODE_EXCHANGE_PATH}`);
    const body = exchange.body as Record<string, unknown>;
    expect(body["RefreshToken"]).toBe("RT-R");
    expect(body["ClientID"]).toBe(TRAE_LOGIN_CLIENT_ID);
    expect(result.access).toBe("AT-R");
    expect(result.refresh).toBe("RT-R2");
    expect(result.metadata["source"]).toBe("oauth");
    expect(result.metadata["user_id"]).toBe("uid-r");
  });

  it("局部显式 code 参数也可直接作为 AuthCode 交换", async () => {
    const { fetchFn } = mockFetch((call) => {
      if (call.url.endsWith(TRAE_AUTHCODE_EXCHANGE_PATH)) {
        return { status: 200, body: { Result: { AccessToken: "AT-C" } } };
      }
      return { status: 200, body: { Result: { uid: "u-c" } } };
    });
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 3000 });
    const result = await handle.callback("CODE-DIRECT");
    expect(result.access).toBe("AT-C");
    expect(result.metadata["uid"]).toBe("u-c");
    await handle.cancel();
  });

  it("交换失败（403+20401）→ callback 明确失败，不返回伪成功", async () => {
    const { fetchFn } = mockFetch(() => ({
      status: 403,
      body: { code: TRAE_CODE_DEVICE_LIMIT, message: "Device limit reached" },
    }));
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 3000 });
    await expect(handle.callback("CODE-LIMIT")).rejects.toThrow(TraeDeviceLimitError);
    await handle.cancel();
  });

  it("回调超时 → callback 抛 TraeLoginError(超时)", async () => {
    const { fetchFn, calls } = mockFetch(() => ({ status: 200, body: {} }));
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 50 });
    await expect(handle.callback()).rejects.toThrow(/超时/);
    expect(calls).toHaveLength(0); // 超时后不发交换请求
  });

  it("cancel() 后回调等待立即失败", async () => {
    const { fetchFn } = mockFetch(() => ({ status: 200, body: {} }));
    const handle = await startTraeIndependentLogin({ fetchFn, timeoutMs: 5000 });
    const pending = handle.callback();
    await handle.cancel();
    await expect(pending).rejects.toThrow(/已关闭|取消/);
  });

  it("两次独立授权生成不同设备号（每次授权独立设备身份）", async () => {
    const { fetchFn } = mockFetch(() => ({ status: 200, body: {} }));
    const a = await startTraeIndependentLogin({ fetchFn, timeoutMs: 100 });
    const b = await startTraeIndependentLogin({ fetchFn, timeoutMs: 100 });
    expect(a.identity.machine_id).not.toBe(b.identity.machine_id);
    expect(a.identity.device_id).not.toBe(b.identity.device_id);
    expect(a.callbackUrl).not.toBe(b.callbackUrl);
    await a.cancel();
    await b.cancel();
  });
});

// ---------------------------------------------------------------------------
// 客户端登录态导入包装
// ---------------------------------------------------------------------------

const SALT_A = Buffer.from([
  82, 9, 106, 213, 48, 54, 165, 56, 191, 64, 163, 158, 129, 243, 215, 251,
  124, 227, 57, 130, 155, 47, 255, 135, 52, 142, 67, 68, 196, 222, 233, 203,
  84, 123, 148, 50, 166, 194, 35, 61, 238, 76, 149, 11, 66, 250, 195, 78,
  8, 46, 161, 102, 40, 217, 36, 178, 118, 91, 162, 73, 109, 139, 209, 37,
]);
const SALT_B = Buffer.from([
  31, 221, 168, 51, 136, 7, 199, 49, 177, 18, 16, 89, 39, 128, 236, 95,
  96, 81, 127, 169, 25, 181, 74, 13, 45, 229, 122, 159, 147, 201, 156, 239,
  160, 224, 59, 77, 174, 42, 245, 176, 200, 235, 187, 60, 131, 83, 153, 97,
  23, 43, 4, 126, 186, 119, 214, 38, 225, 105, 20, 99, 85, 33, 12, 125,
]);

function encryptStorage(plaintext: string): string {
  const random = randomBytes(32);
  const salt = Buffer.alloc(SALT_A.length);
  for (let i = 0; i < salt.length; i++) salt[i] = SALT_A[i]! ^ (SALT_B[i] ?? 0);
  const derived = createHash("sha512")
    .update(Buffer.concat([createHash("sha512").update(random).digest(), salt]))
    .digest();
  const body = Buffer.concat([createHash("sha512").update(plaintext).digest(), Buffer.from(plaintext, "utf8")]);
  const cipher = createCipheriv("aes-128-cbc", derived.subarray(0, 16), derived.subarray(16, 32));
  cipher.setAutoPadding(false);
  const padLen = 16 - (body.length % 16);
  const padded = Buffer.concat([body, Buffer.alloc(padLen, padLen)]);
  const enc = Buffer.concat([cipher.update(padded), cipher.final()]);
  return Buffer.concat([HEADER_AES, random, enc]).toString("base64");
}

function desktopStorageJson(over: { userId: string; username: string; deviceId: string; machineId: string; token: string }): string {
  const cred = {
    token: over.token,
    refreshToken: "refresh-" + over.userId,
    userId: over.userId,
    host: "https://api.trae.cn",
    userRegion: "cn",
    account: { username: over.username },
  };
  const auth = encryptStorage(JSON.stringify(cred));
  return JSON.stringify({
    [AUTH_STORAGE_KEY]: auth,
    [`${DEVICE_CENTER_PREFIX}${over.deviceId}`]: "cipher",
    telemetry: { machineId: over.machineId },
  });
}

describe("客户端登录态导入（读取本机真机设备号）", () => {
  it("从 storage.json 解出账号与设备号，映射为登录 profile（source:client）", () => {
    const tmp = mkdtempSync(join(tmpdir(), "trae-login-test-"));
    try {
      const dir = join(tmp, "Trae CN", "User", "globalStorage");
      mkdirSync(dir, { recursive: true });
      writeFileSync(
        join(dir, "storage.json"),
        desktopStorageJson({
          userId: "uid-1",
          username: "user1",
          deviceId: "1580244703019",
          machineId: "a".repeat(64),
          token: "TOKEN-UI",
        }),
      );
      const profiles = importTraeClientAccounts({ home: tmp, platformName: "win32", cli: false });
      expect(profiles).toHaveLength(1);
      const p = profiles[0]!;
      expect(p.username).toBe("user1");
      expect(p.token).toBe("TOKEN-UI");
      expect(p.uid).toBe("uid-1");
      expect(p.device_id).toBe("1580244703019");
      expect(p.machine_id).toBe("a".repeat(64));
      expect(p.source).toBe("client");
      expect(p.region).toBe("cn");
      expect(p.metadata["device_id"]).toBe("1580244703019");
      expect(p.metadata["machine_id"]).toBe("a".repeat(64));
      expect(p.metadata["source"]).toBe("client");
      // 单账号且未指定账号 → 直接选中
      expect(pickTraeClientAccount(profiles).username).toBe("user1");
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });

  it("多账号不猜：未指定时抛候选错误并列出候选；按名称/uid 可选中", () => {
    const mk = (username: string, uid: string, dev: string): DiscoveredAccount => ({
      provider: "trae",
      username,
      token: `tok-${uid}`,
      region: "cn",
      source: "desktop",
      edition: "cn",
      hint: "测试",
      user_id: uid,
      host: "https://api.trae.cn",
      extra: { device_id: dev, machine_id: "m".repeat(64), refresh_token: `r-${uid}`, host: "https://api.trae.cn" },
    });
    const profiles = [mk("u1", "uid-1", "111111111111111"), mk("u2", "uid-2", "222222222222222")].map(clientProfileOf);
    expect(profiles[0]!.device_id).toBe("111111111111111");
    expect(profiles[0]!.refreshToken).toBe("r-uid-1");
    expect(() => pickTraeClientAccount(profiles)).toThrow(TraeClientSelectionError);
    expect(() => pickTraeClientAccount(profiles)).toThrow(/发现 2 个客户端登录态/);
    expect(pickTraeClientAccount(profiles, "u2").uid).toBe("uid-2");
    expect(pickTraeClientAccount(profiles, "uid-1").username).toBe("u1");
    expect(() => pickTraeClientAccount(profiles, "nope")).toThrow(/未找到客户端账号/);
    // 空候选 → 明确提示
    expect(() => pickTraeClientAccount([])).toThrow(/没有发现 Trae 客户端登录态/);
  });

  it("discover 模块 export 仍可发现多桌面账号（多候选）", () => {
    const tmp = mkdtempSync(join(tmpdir(), "trae-login-test-"));
    try {
      for (const [app, uid, dev] of [
        ["Trae CN", "u-a", "100000000000001"],
        ["TRAE SOLO CN", "u-b", "200000000000002"],
      ] as const) {
        const dir = join(tmp, app, "User", "globalStorage");
        mkdirSync(dir, { recursive: true });
        writeFileSync(
          join(dir, "storage.json"),
          desktopStorageJson({ userId: uid, username: uid, deviceId: dev, machineId: "b".repeat(64), token: `tok-${uid}` }),
        );
      }
      const found = discoverModule.discoverTraeAccounts({ home: tmp, platformName: "win32", cli: false });
      expect(found.length).toBe(2);
      const profiles = importTraeClientAccounts({ home: tmp, platformName: "win32", cli: false });
      expect(profiles.map((p) => p.username).sort()).toEqual(["u-a", "u-b"]);
      expect(() => pickTraeClientAccount(profiles)).toThrow(TraeClientSelectionError);
    } finally {
      rmSync(tmp, { recursive: true, force: true });
    }
  });
});

// ---------------------------------------------------------------------------
// metadata 构建（可被后续签到/刷新直接使用）
// ---------------------------------------------------------------------------

describe("buildTraeLoginMetadata", () => {
  it("字段契约：device_id/machine_id/device_keypair/device_name/os_version/device_brand/app_version/edition/region/host/user_id/uid/source", () => {
    const identity = generateTraeLoginIdentity();
    const md = buildTraeLoginMetadata({
      identity,
      user: { uid: "uid-x", nickname: "nick-x", enterpriseId: "ent-x" },
      host: TRAE_API_HOST,
      deviceName: "PC-A",
    });
    expect(md["device_id"]).toBe(identity.device_id);
    expect(md["machine_id"]).toBe(identity.machine_id);
    expect(md["device_keypair"]).toEqual(identity.device_keypair);
    expect(md["device_name"]).toBe("PC-A");
    expect(md["os_version"]).toBe(TRAE_OS_VERSION);
    expect(md["device_brand"]).toBe(TRAE_DEVICE_BRAND);
    expect(md["app_version"]).toBe("0.1.52");
    expect(md["edition"]).toBe("solo");
    expect(md["region"]).toBe("cn");
    expect(md["host"]).toBe(TRAE_API_HOST);
    expect(md["user_id"]).toBe("uid-x");
    expect(md["uid"]).toBe("uid-x");
    expect(md["source"]).toBe("oauth");
  });
});
