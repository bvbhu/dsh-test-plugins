/**
 * Trae 登录协议核心（纯协议 + 本地回调服务 + 客户端登录态导入包装）。
 *
 * ## 背景（用户 2026-12-20 定案）
 *
 * Trae 按**设备号**每天发放一次签到奖励：旧实现曾按「本机设备号 + 账号」确定性
 * 派生数字设备号并为多账号共享真机指纹加过开关。2026-12-20 用户定案**移除该机制**：设备号在**登录时**确定，一条
 * 账号一份设备身份，后续签到/刷新/聊天直接使用凭据 raw 里持久化的设备字段。
 *
 * 因此登录有两条链路：
 * 1. **读取客户端登录态**（`importTraeClientAccounts` / `clientAccountsOf`）：
 *    从本机 Trae 桌面版 `storage.json`（及 CLI token）发现真实登录态，设备号来自
 *    真机存储里的 `device_id` / `machine_id`（客户端登录时已确定）。
 * 2. **独立发起授权**（`startTraeIndependentLogin`）：不依赖本机客户端，每次授权
 *    新生成独立设备身份（`machine_id` 64 位 hex、`device_id` 15 位纯数字、
 *    P-256 密钥对），走 PKCE S256 → 本地 HTTP 回调 → AuthCode 交换 →
 *    GetUserInfo，登录结果 metadata 持久化设备字段。
 *
 * ## 参考实现（已核对，不联网实测）
 *
 * - wild-work `internal/login_trae/login.go`（授权 URL、回调解析、本地服务）
 * - wild-work `internal/traework/authcode.go`（AuthCode 交换、候选 origin、20401）
 * - wild-work `internal/traework/constants.go` / `headers.go`（常量与头）
 *
 * ⚠️ 以上协议对照参考实现与官方客户端逆向整理，**未在真机/真实上游验证**；
 * 测试全部用注入 fetch + 本地服务，零真实网络。
 *
 * ## 可测试性
 *
 * 所有出站经可注入 `fetchFn`；时间、端口、超时、随机源、回调 URL 均可注入。
 * 回调服务只绑定 `127.0.0.1`，收到凭证即返回页面并关闭（一次性）。
 */

import { createHash, createPrivateKey, createPublicKey, generateKeyPairSync, randomBytes } from "node:crypto";
import { createServer, type IncomingMessage, type ServerResponse } from "node:http";
import type { AddressInfo } from "node:net";
import { hostname } from "node:os";

import { discoverTraeAccounts, type DiscoveredAccount } from "./discover.js";

// ---------------------------------------------------------------------------
// 常量（对照 wild-work traework/constants.go 与 login_trae/login.go）
// ---------------------------------------------------------------------------

/** 授权页地址。 */
export const TRAE_AUTH_URL_BASE = "https://www.trae.cn/authorization";
/** 授权页 client_id。 */
export const TRAE_LOGIN_CLIENT_ID = "en1oxy7wnw8j9n";
/** 插件版本（授权 URL 的 plugin_version / click_id 段）。 */
export const TRAE_PLUGIN_VERSION = "2.3.73734";
/** 客户端 IDE 版本（DeviceInfo.ClientVersion / IDEVersion / x-app-version）。 */
export const TRAE_IDE_VERSION = "0.1.52";
/** 设备品牌（指纹头默认值）。 */
export const TRAE_DEVICE_BRAND = "20Y5A002XX";
/** 系统版本。 */
export const TRAE_OS_VERSION = "Windows 10 Pro";
/** 签到/设备头默认应用版本（与 trae.ts 的 DEFAULT_IDE_VERSION 不同：登录侧对齐 0.1.52）。 */
export const TRAE_LOGIN_APP_VERSION = "0.1.52";

/** AuthCode 交换路径。 */
export const TRAE_AUTHCODE_EXCHANGE_PATH = "/trae/api/v3/oauth/ExchangeToken";
/** 用户信息路径。 */
export const TRAE_GET_USER_INFO_PATH = "/cloudide/api/v3/trae/GetUserInfo";
/** 默认 API 域。 */
export const TRAE_API_HOST = "https://api.trae.cn";
/** 交换候选 origin 末位（主域 4xx 终态之外的暂时性错误才回退）。 */
export const TRAE_API_HOST_FALLBACK = "https://api.trae.com.cn";

/** 设备数上限业务码（官方客户端 DeviceLimitError）。 */
export const TRAE_CODE_DEVICE_LIMIT = 20401;

/** 默认本地回调等待超时（毫秒）。 */
export const TRAE_LOGIN_TIMEOUT_MS = 5 * 60_000;
/** 默认交换/用户信息请求超时（毫秒）。 */
export const TRAE_LOGIN_REQUEST_TIMEOUT_MS = 30_000;

// ---------------------------------------------------------------------------
// 错误类型
// ---------------------------------------------------------------------------

/** AuthCode 交换被上游拒绝（4xx 终态，或 429/408/5xx 暂时性）。 */
export class TraeAuthCodeRejectedError extends Error {
  readonly kind = "authcode_rejected";
  readonly status: number;
  readonly origin: string;
  readonly body: string;
  readonly terminal: boolean;
  constructor(status: number, origin: string, body: string, terminal: boolean) {
    super(`AuthCode 交换被拒绝（${origin} → HTTP ${status}: ${body.slice(0, 160)}）`);
    this.name = "TraeAuthCodeRejectedError";
    this.status = status;
    this.origin = origin;
    this.body = body;
    this.terminal = terminal;
  }
}

/** 设备数达到上限（403 + 20401 / device limit）。 */
export class TraeDeviceLimitError extends TraeAuthCodeRejectedError {
  readonly detail = "device_limit";
  constructor(status: number, origin: string, body: string) {
    super(status, origin, body, true);
    this.name = "TraeDeviceLimitError";
    this.message =
      "设备数量已达上限：请到其它设备登出该账号或设备列表「下线」释放名额（同一账号最多 10 台设备）";
  }
}

/** 登录流程失败（回调超时、回调缺凭证、网络/协议错误）。 */
export class TraeLoginError extends Error {
  readonly kind = "login";
  constructor(message: string) {
    super(message);
    this.name = "TraeLoginError";
  }
}

/** 判断是否为设备数上限（403 + 20401 或 device limit 文案）。 */
export function isTraeDeviceLimit(err: unknown): boolean {
  return err instanceof TraeDeviceLimitError;
}

/** 判断是否属于上游拒绝（含终态/暂时性）。 */
export function isTraeAuthCodeRejected(err: unknown): err is TraeAuthCodeRejectedError {
  return err instanceof TraeAuthCodeRejectedError;
}

// ---------------------------------------------------------------------------
// 身份生成
// ---------------------------------------------------------------------------

/** 每次独立授权生成的设备身份 + PKCE。 */
export interface TraeLoginIdentity {
  /** 64 位小写 hex（32 字节随机）。 */
  machine_id: string;
  /** 15 位纯数字。 */
  device_id: string;
  /** P-256 密钥对 PEM。 */
  device_keypair: { private_key_pem: string; public_key_pem: string };
  /** PKCE code_verifier（base64url，43 字符）与 S256 challenge。 */
  code_verifier: string;
  code_challenge: string;
}

/**
 * 生成 15 位纯数字设备号（落在 1e14~1e15，与官方客户端 `deviceId` 同形）。
 *
 * 用 4 字节随机数取模后补零 —— 与参考实现 `randNumericID` 同形。
 */
export function randomTraeDeviceId(): string {
  const b = randomBytes(4);
  const n = (b[0]! << 24) | (b[1]! << 16) | (b[2]! << 8) | b[3]!;
  return String((n % 900_000_000_000_000) + 100_000_000_000_000).padStart(15, "0");
}

/** 生成 64 位小写 hex 的 machine_id。 */
export function randomTraeMachineId(): string {
  return randomBytes(32).toString("hex");
}

/** 生成 P-256 密钥对（PKCS#8 私钥 + SPKI 公钥 PEM）。 */
export function generateTraeDeviceKeypair(): { private_key_pem: string; public_key_pem: string } {
  const { privateKey, publicKey } = generateKeyPairSync("ec", { namedCurve: "prime256v1" });
  return {
    private_key_pem: privateKey.export({ type: "pkcs8", format: "pem" }).toString(),
    public_key_pem: publicKey.export({ type: "spki", format: "pem" }).toString(),
  };
}

/** PKCE S256：verifier = base64url(32 随机字节)，challenge = base64url(sha256(verifier))。 */
export function generateTraePkce(): { verifier: string; challenge: string } {
  const verifier = randomBytes(32).toString("base64url");
  const challenge = createHash("sha256").update(verifier, "ascii").digest("base64url");
  return { verifier, challenge };
}

/** 校验 PEM 是否可解析（公钥/私钥导出回到 PEM 文本以便断言）。 */
export function normalizePem(pem: string): string {
  try {
    const key = pem.includes("PRIVATE KEY") ? createPrivateKey(pem) : createPublicKey(pem);
    const type = pem.includes("PRIVATE KEY") ? "pkcs8" : "spki";
    return key.export({ type, format: "pem" }).toString();
  } catch {
    return pem;
  }
}

/**
 * 生成一次独立登录所需的完整设备身份（每次调用都不同）。
 */
export function generateTraeLoginIdentity(): TraeLoginIdentity {
  const machine_id = randomTraeMachineId();
  const device_id = randomTraeDeviceId();
  const device_keypair = generateTraeDeviceKeypair();
  const { verifier: code_verifier, challenge: code_challenge } = generateTraePkce();
  return { machine_id, device_id, device_keypair, code_verifier, code_challenge };
}

/** 生成 v4 UUID（登录 trace id）。 */
export function randomUuidV4(): string {
  const b = randomBytes(16);
  b[6] = (b[6]! & 0x0f) | 0x40;
  b[8] = (b[8]! & 0x3f) | 0x80;
  const h = b.toString("hex");
  return `${h.slice(0, 8)}-${h.slice(8, 12)}-${h.slice(12, 16)}-${h.slice(16, 20)}-${h.slice(20, 32)}`;
}

// ---------------------------------------------------------------------------
// 授权 URL
// ---------------------------------------------------------------------------

/** 构造授权 URL 所需的参数（默认取当前生成的身份）。 */
export interface TraeAuthUrlOptions {
  identity: Pick<TraeLoginIdentity, "machine_id" | "device_id" | "code_challenge">;
  /** 本地回调地址，默认 `http://127.0.0.1:<port>/authorize`。 */
  callbackUrl: string;
  /** login_trace_id；缺省随机 v4 UUID。 */
  loginTraceId?: string;
  /** 点击 ID；缺省 `TRAE SOLOSetup-stable-<pluginVersion>`。 */
  clickId?: string;
  /** 授权页基址；缺省 {@link TRAE_AUTH_URL_BASE}。 */
  baseUrl?: string;
  /** 设备品牌；缺省 {@link TRAE_DEVICE_BRAND}。 */
  deviceBrand?: string;
  /** 系统版本；缺省 {@link TRAE_OS_VERSION}。 */
  osVersion?: string;
  /** 应用版本；缺省 {@link TRAE_IDE_VERSION}。 */
  appVersion?: string;
}

/**
 * 构造授权 URL（参数顺序与参考实现一致，便于对照）。
 */
export function buildTraeAuthUrl(opts: TraeAuthUrlOptions): string {
  const url = new URL(opts.baseUrl ?? TRAE_AUTH_URL_BASE);
  const v = url.searchParams;
  v.set("login_version", "1");
  v.set("auth_from", "solo");
  v.set("login_channel", "native_ide");
  v.set("plugin_version", TRAE_PLUGIN_VERSION);
  v.set("auth_type", "local");
  v.set("client_id", TRAE_LOGIN_CLIENT_ID);
  v.set("redirect", "0");
  v.set("login_trace_id", opts.loginTraceId ?? randomUuidV4());
  v.set("auth_callback_url", opts.callbackUrl);
  v.set("machine_id", opts.identity.machine_id);
  v.set("device_id", opts.identity.device_id);
  v.set("x_device_id", opts.identity.device_id);
  v.set("x_machine_id", opts.identity.machine_id);
  v.set("x_device_brand", opts.deviceBrand ?? TRAE_DEVICE_BRAND);
  v.set("x_device_type", "windows");
  v.set("x_os_version", opts.osVersion ?? TRAE_OS_VERSION);
  v.set("x_env", "");
  v.set("x_app_version", opts.appVersion ?? TRAE_IDE_VERSION);
  v.set("x_app_type", "stable");
  v.set("code_challenge", opts.identity.code_challenge);
  v.set("code_challenge_method", "S256");
  v.set("hide_saas_login", "true");
  v.set("channel_name", "common");
  v.set("click_id", opts.clickId ?? `TRAE SOLOSetup-stable-${TRAE_PLUGIN_VERSION}`);
  return url.toString();
}

// ---------------------------------------------------------------------------
// 回调解析
// ---------------------------------------------------------------------------

/** 回调携带的凭证原料。 */
export interface TraeCallbackInfo {
  refreshToken: string;
  accessToken: string;
  /** PKCE 流程的 authCodeInfo.AuthCode。 */
  authCode: string;
  /** 回调 host（交换候选 origin 之一），缺省空串。 */
  host: string;
}

function getString(m: Record<string, unknown> | null | undefined, key: string): string {
  if (!m) return "";
  const v = m[key];
  return typeof v === "string" ? v : "";
}

function parseJsonParam(raw: string): Record<string, unknown> | null {
  if (!raw) return null;
  const candidates = [raw];
  try {
    const unescaped = decodeURIComponent(raw);
    if (unescaped !== raw) candidates.push(unescaped);
  } catch {
    // 不是合法 percent-encoding，按原文尝试。
  }
  for (const c of candidates) {
    try {
      const obj = JSON.parse(c) as unknown;
      if (obj && typeof obj === "object" && !Array.isArray(obj)) {
        return obj as Record<string, unknown>;
      }
    } catch {
      // 继续尝试下一候选。
    }
  }
  return null;
}

function authCodeFromInfo(raw: string): string {
  const trimmed = raw.trim();
  const m = parseJsonParam(trimmed);
  if (!m) return trimmed; // 非 JSON：视为 code 本身
  const containers: unknown[] = [m, m["Result"], m["result"]];
  for (const container of containers) {
    if (!container || typeof container !== "object" || Array.isArray(container)) continue;
    const s = getString(container as Record<string, unknown>, "AuthCode");
    if (s) return s;
  }
  return "";
}

/**
 * 解析本地回调的 query 参数（GET query 或 POST JSON 归一后的 URL query）。
 *
 * 优先级：`refreshToken` > `userJwt.RefreshToken` > `userJwt.Token`
 * > `authCodeInfo.AuthCode` > `host`。
 */
export function parseTraeCallback(rawUrl: string): TraeCallbackInfo {
  const info: TraeCallbackInfo = { refreshToken: "", accessToken: "", authCode: "", host: "" };
  if (!rawUrl.trim()) return info;
  let u: URL;
  try {
    u = new URL(rawUrl, "http://127.0.0.1");
  } catch {
    return info;
  }
  const q = u.searchParams;
  const host = q.get("host") ?? "";
  if (host) info.host = host;

  const refreshToken = q.get("refreshToken") ?? "";
  if (refreshToken) {
    info.refreshToken = refreshToken;
    return info;
  }
  const userJwtRaw = q.get("userJwt") ?? "";
  const userJwt = parseJsonParam(userJwtRaw);
  const jwtRefresh = getString(userJwt, "RefreshToken");
  if (jwtRefresh) {
    info.refreshToken = jwtRefresh;
    return info;
  }
  const jwtToken = getString(userJwt, "Token");
  if (jwtToken) {
    info.accessToken = jwtToken;
    return info;
  }
  const authCodeInfoRaw = q.get("authCodeInfo") ?? "";
  if (authCodeInfoRaw) {
    const code = authCodeFromInfo(authCodeInfoRaw);
    if (code) {
      info.authCode = code;
      return info;
    }
  }
  return info;
}

/** 把 POST 回调的 JSON body 合并进 URL query（同名以 body 中的字符串字段补充）。 */
export function mergeCallbackBody(rawUrl: string, bodyText: string): string {
  if (!bodyText) return rawUrl;
  let obj: unknown;
  try {
    obj = JSON.parse(bodyText);
  } catch {
    // form-urlencoded / 非 JSON：尝试按 URLSearchParams 解析
    try {
      const p = new URLSearchParams(bodyText);
      const u = new URL(rawUrl, "http://127.0.0.1");
      for (const [k, v] of p.entries()) {
        if (!u.searchParams.get(k)) u.searchParams.set(k, v);
      }
      return u.toString();
    } catch {
      return rawUrl;
    }
  }
  if (!obj || typeof obj !== "object" || Array.isArray(obj)) return rawUrl;
  const u = new URL(rawUrl, "http://127.0.0.1");
  for (const [k, v] of Object.entries(obj as Record<string, unknown>)) {
    if (typeof v === "string" && !u.searchParams.get(k)) u.searchParams.set(k, v);
  }
  return u.toString();
}

// ---------------------------------------------------------------------------
// 本地回调服务
// ---------------------------------------------------------------------------

/** 本地回调服务（已绑定端口）。 */
export interface TraeCallbackServer {
  /** 回调地址 `http://127.0.0.1:<port>/authorize`。 */
  callbackUrl: string;
  /** 端口。 */
  port: number;
  /** 等待回调（超时抛 TraeLoginError）；收到后服务自动关闭。 */
  wait(signal?: AbortSignal): Promise<TraeCallbackInfo>;
  /** 主动关闭。 */
  close(): Promise<void>;
}

/** 一个极简回调页（成功/失败）。 */
function callbackPage(ok: boolean, reason = ""): string {
  return `<!doctype html><html><head><meta charset="utf-8"><title>Trae 登录</title></head><body><h1>${
    ok ? "登录回调已收到" : "登录回调失败"
  }</h1>${ok ? "<p>可以关闭本页返回 As One。</p>" : `<p>${reason.slice(0, 200)}</p>`}</body></html>`;
}

export interface TraeCallbackServerOptions {
  /** 监听端口；`0` = 随机空闲端口。 */
  port?: number;
  /** 等待回调超时（毫秒）。 */
  timeoutMs?: number;
  /** 路径（默认 `/authorize`）。 */
  path?: string;
}

/**
 * 启动本地一次性 OAuth 回调服务（GET / POST `/authorize`）。
 *
 * 回调可能来自授权页 302（GET query）或新版 POST JSON（body 带 refreshToken），
 * 两种都归一成 {@link TraeCallbackInfo}；收到首个带凭证的回调后立即响应并
 * 关闭监听（一次性端口）。
 */
export async function startTraeCallbackServer(opts: TraeCallbackServerOptions = {}): Promise<TraeCallbackServer> {
  const path = opts.path ?? "/authorize";
  const timeoutMs = opts.timeoutMs ?? TRAE_LOGIN_TIMEOUT_MS;
  let settled = false;
  let resolveWait: ((info: TraeCallbackInfo) => void) | null = null;
  let rejectWait: ((err: Error) => void) | null = null;
  let timer: ReturnType<typeof setTimeout> | null = null;
  let server: ReturnType<typeof createServer> | null = createServer((req: IncomingMessage, res: ServerResponse) => {
    const reqPath = (req.url ?? "").split("?")[0] ?? "";
    if (reqPath !== path) {
      res.writeHead(404, { "content-type": "text/plain; charset=utf-8" });
      res.end("not found");
      return;
    }
    let body = "";
    const chunks: Buffer[] = [];
    req.on("data", (c: Buffer | string) => {
      chunks.push(typeof c === "string" ? Buffer.from(c) : c);
      if (Buffer.concat(chunks).length > 64 * 1024) {
        res.writeHead(413, { "content-type": "text/plain; charset=utf-8" });
        res.end("too large");
        req.destroy();
      }
    });
    req.on("end", () => {
      if (settled) {
        res.writeHead(409, { "content-type": "text/html; charset=utf-8" });
        res.end(callbackPage(false, "回调已处理"));
        return;
      }
      body = Buffer.concat(chunks).toString("utf8");
      const rawUrl = `http://127.0.0.1${req.url ?? "/"}`;
      const mergedUrl = req.method === "POST" ? mergeCallbackBody(rawUrl, body) : rawUrl;
      const info = parseTraeCallback(mergedUrl);
      const ok = info.refreshToken !== "" || info.accessToken !== "" || info.authCode !== "";
      if (!ok) {
        // 无凭证（如用户取消/探查）：回失败页但保持等待，直到超时。
        res.writeHead(400, { "content-type": "text/html; charset=utf-8" });
        res.end(callbackPage(false, "缺少登录凭证"));
        return;
      }
      settled = true;
      res.writeHead(200, { "content-type": "text/html; charset=utf-8" });
      res.end(callbackPage(true));
      const r = resolveWait;
      resolveWait = null;
      rejectWait = null;
      if (timer) clearTimeout(timer);
      timer = null;
      void closeServer().finally(() => r?.(info));
    });
  });
  const closeServer = async (): Promise<void> => {
    const s = server;
    server = null;
    if (!s) return;
    await new Promise<void>((resolve) => {
      try {
        s.close(() => resolve());
        s.closeAllConnections?.();
      } catch {
        resolve();
      }
      // 兜底：端口在少量毫秒内释放即可，不阻塞结果返回。
      setTimeout(resolve, 200);
    });
  };

  await new Promise<void>((resolve, reject) => {
    const onError = (err: Error) => reject(err instanceof Error ? err : new Error(String(err)));
    server!.once("error", onError);
    server!.listen(opts.port ?? 0, "127.0.0.1", () => {
      server!.off("error", onError);
      resolve();
    });
  });
  const addr = server.address() as AddressInfo;
  const port = addr.port;
  const callbackUrl = `http://127.0.0.1:${port}${path}`;

  return {
    callbackUrl,
    port,
    wait(signal?: AbortSignal): Promise<TraeCallbackInfo> {
      return new Promise<TraeCallbackInfo>((resolve, reject) => {
        if (settled) {
          reject(new TraeLoginError("回调服务已结束"));
          return;
        }
        resolveWait = resolve;
        rejectWait = reject;
        const fail = (message: string) => {
          if (settled) return;
          settled = true;
          if (timer) clearTimeout(timer);
          timer = null;
          rejectWait = null;
          resolveWait = null;
          void closeServer();
          reject(new TraeLoginError(message));
        };
        timer = setTimeout(() => fail(`等待 Trae 授权回调超时（${timeoutMs}ms）`), timeoutMs);
        if (signal) {
          if (signal.aborted) {
            fail("授权已取消");
            return;
          }
          signal.addEventListener("abort", () => fail("授权已取消"), { once: true });
        }
      });
    },
    async close(): Promise<void> {
      if (!settled) {
        settled = true;
        if (timer) clearTimeout(timer);
        timer = null;
        const r = rejectWait;
        resolveWait = null;
        rejectWait = null;
        r?.(new TraeLoginError("回调服务已关闭"));
      }
      await closeServer();
    },
  };
}

// ---------------------------------------------------------------------------
// AuthCode 交换
// ---------------------------------------------------------------------------

/** DeviceInfo（DeviceInfo 交换必需，字段对齐 authcode.go）。 */
export interface TraeDeviceInfo {
  DeviceID: string;
  MachineID: string;
  PlatformCode: string;
  DeviceType: string;
  DeviceName: string;
  DeviceModel: string;
  ClientVersion: string;
  DevicePublicKey: string;
  DeviceBrand: string;
  DeviceCPU: string;
  OSInfo: string;
  OSVersion: string;
}

/** 构造 AuthCode 交换请求体。 */
export function buildAuthCodeExchangeBody(opts: {
  authCode: string;
  codeVerifier: string;
  identity: Pick<TraeLoginIdentity, "machine_id" | "device_id" | "device_keypair">;
  deviceName?: string;
  deviceBrand?: string;
  osVersion?: string;
  ideVersion?: string;
}): Record<string, unknown> {
  const deviceInfo: TraeDeviceInfo = {
    DeviceID: opts.identity.device_id,
    MachineID: opts.identity.machine_id,
    PlatformCode: "SOLO_PC",
    DeviceType: "PC",
    DeviceName: opts.deviceName ?? hostname() ?? "PC",
    DeviceModel: opts.deviceBrand ?? TRAE_DEVICE_BRAND,
    ClientVersion: opts.ideVersion ?? TRAE_IDE_VERSION,
    DevicePublicKey: opts.identity.device_keypair.public_key_pem,
    DeviceBrand: opts.deviceBrand ?? TRAE_DEVICE_BRAND,
    DeviceCPU: "",
    OSInfo: "windows",
    OSVersion: opts.osVersion ?? TRAE_OS_VERSION,
  };
  return {
    ClientID: TRAE_LOGIN_CLIENT_ID,
    AuthCode: opts.authCode,
    CodeVerifier: opts.codeVerifier,
    DeviceInfo: deviceInfo,
    IDEVersion: opts.ideVersion ?? TRAE_IDE_VERSION,
  };
}

/**
 * AuthCode 交换候选 origin：回调 host 优先，再回退 api.trae.cn / api.trae.com.cn
 * （与参考实现的候选集合一致，去重并剥尾斜杠）。
 */
export function authCodeOrigins(callbackHost?: string): string[] {
  const out: string[] = [];
    // 候选 order：回调 host（若上游给了非本地 host）→ api.trae.cn → api.trae.com.cn；
    // 本地回调地址（127.0.0.1 / localhost）天然不是可用的交换域，跳过它免得白等一个
    // 必然失败的网络请求。
    const callback = callbackHost?.trim() ?? "";
    const isLocalCallback = /^https?:\/\/(127\.\d+\.\d+\.\d+|localhost|\[::1\])(?::\d+)?(\/|$)/i.test(callback);
    for (const h of [isLocalCallback ? "" : callback, TRAE_API_HOST, TRAE_API_HOST_FALLBACK]) {
    if (!h) continue;
    const clean = h.replace(/\/+$/, "");
    if (!out.includes(clean)) out.push(clean);
  }
  return out;
}

export interface AuthCodeExchangeResult {
  accessToken: string;
  refreshToken: string;
  /** epoch 秒；未知为 Infinity。 */
  expiresAt: number;
  /** 交换成功的 origin（后续 API 用）。 */
  host: string;
}

function firstString(m: Record<string, unknown>, keys: string[]): string {
  for (const k of keys) {
    const v = m[k];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  return "";
}

function firstNumber(m: Record<string, unknown>, keys: string[]): number {
  for (const k of keys) {
    const v = m[k];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "" && Number.isFinite(Number(v))) return Number(v);
  }
  return 0;
}

function normalizeExpiresAt(value: number): number {
  if (!Number.isFinite(value) || value <= 0) return Number.POSITIVE_INFINITY;
  return value >= 1e11 ? Math.floor(value / 1000) : Math.floor(value);
}

/** 解析 AuthCode 交换应答（兼容 Result / result / data / 顶层）。 */
export function parseAuthCodeExchangeResponse(body: unknown): AuthCodeExchangeResult {
  if (!body || typeof body !== "object") {
    throw new TraeLoginError("AuthCode 交换应答不是 JSON 对象");
  }
  const v = body as Record<string, unknown>;
  const containers = [v["Result"], v["result"], v["data"], v];
  for (const container of containers) {
    if (!container || typeof container !== "object" || Array.isArray(container)) continue;
    const m = container as Record<string, unknown>;
    const accessToken = firstString(m, ["AccessToken", "accessToken", "access_token", "Token", "token"]);
    if (!accessToken) continue;
    const refreshToken = firstString(m, ["RefreshToken", "refreshToken", "refresh_token"]);
    const expiresAt = normalizeExpiresAt(
      firstNumber(m, ["TokenExpireAt", "tokenExpireAt", "ExpiresAt", "expiresAt", "expiredAt"]),
    );
    return { accessToken, refreshToken, expiresAt, host: "" };
  }
  const raw = JSON.stringify(body).slice(0, 160);
  throw new TraeLoginError(`AuthCode 交换应答缺少 token：${raw}`);
}

export interface AuthCodeExchangeOptions {
  authCode: string;
  codeVerifier: string;
  identity: Pick<TraeLoginIdentity, "machine_id" | "device_id" | "device_keypair">;
  /** 回调 host（候选 origin 优先）。 */
  callbackHost?: string;
  /** 注入 fetch。 */
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  deviceName?: string;
  deviceBrand?: string;
  osVersion?: string;
  ideVersion?: string;
  /** 注入时间（未用，保留可测位；到期解析不依赖当前时间）。 */
  nowMs?: number;
}

async function postJsonWithTimeout(
  fetchFn: typeof fetch,
  url: string,
  body: unknown,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<{ status: number; text: string }> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const resp = await fetchFn(url, {
      method: "POST",
      headers,
      body: JSON.stringify(body),
      signal: controller.signal,
    });
    const text = await resp.text();
    return { status: resp.status, text };
  } finally {
    clearTimeout(timer);
  }
}

/**
 * 用 AuthCode + codeVerifier + 设备公钥交换 token。
 *
 * 候选 origin 顺序：回调 host → api.trae.cn → api.trae.com.cn。
 * 4xx（除 429/408）= 终态（authCode 已一次性耗尽），立即以**首个** origin 的真实
 * 响应抛 {@link TraeAuthCodeRejectedError}；403 + 20401 / device limit 抛
 * {@link TraeDeviceLimitError}；429/408/5xx/网络错误换下一个 origin。
 */
export async function exchangeTraeAuthCode(opts: AuthCodeExchangeOptions): Promise<AuthCodeExchangeResult> {
  if (!opts.authCode.trim()) throw new TraeLoginError("缺少 AuthCode");
  if (!opts.codeVerifier.trim()) throw new TraeLoginError("缺少 codeVerifier");
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TRAE_LOGIN_REQUEST_TIMEOUT_MS;
  const body = buildAuthCodeExchangeBody({
    authCode: opts.authCode,
    codeVerifier: opts.codeVerifier,
    identity: opts.identity,
    deviceName: opts.deviceName,
    deviceBrand: opts.deviceBrand,
    osVersion: opts.osVersion,
    ideVersion: opts.ideVersion,
  });
  const headers = {
    "Content-Type": "application/json",
    Accept: "application/json",
    "User-Agent": `Trae/${opts.ideVersion ?? TRAE_IDE_VERSION}`,
  };
  const origins = authCodeOrigins(opts.callbackHost);
  let lastErr: unknown = null;
  let postFailure: unknown = null;
  for (const origin of origins) {
    let r: { status: number; text: string };
    try {
      r = await postJsonWithTimeout(fetchFn, `${origin}${TRAE_AUTHCODE_EXCHANGE_PATH}`, body, headers, timeoutMs);
    } catch (err) {
      // 网络/传输失败不是上游的业务判定：记在 postFailure，全部候选都失败时原样抛出，
      // 不能盖回退 origin 的 4xx（那是 authCode 被拒的真实结论）。
      postFailure = new TraeLoginError(
        `${origin} 交换请求失败：${err instanceof Error ? err.message : String(err)}`,
      );
      continue;
    }
    if (r.status >= 400) {
      const lower = r.text.toLowerCase();
      const deviceLimit =
        r.status === 403 && (lower.includes(String(TRAE_CODE_DEVICE_LIMIT)) || lower.includes("device limit"));
      if (deviceLimit) {
        throw new TraeDeviceLimitError(r.status, origin, r.text);
      }
      const transient = r.status === 429 || r.status === 408 || r.status >= 500;
      const rejected = new TraeAuthCodeRejectedError(r.status, origin, r.text, !transient);
      if (rejected.terminal) throw rejected;
      lastErr = rejected;
      continue;
    }
    let parsed: Record<string, unknown>;
    try {
      parsed = JSON.parse(r.text) as Record<string, unknown>;
    } catch {
      lastErr = new TraeLoginError(`${origin} 交换应答不是合法 JSON：${r.text.slice(0, 160)}`);
      continue;
    }
    let result: AuthCodeExchangeResult;
    try {
      result = parseAuthCodeExchangeResponse(parsed);
    } catch (err) {
      lastErr = err;
      continue;
    }
    result.host = origin;
    return result;
  }
  if (lastErr instanceof TraeAuthCodeRejectedError) throw lastErr;
  if (lastErr instanceof TraeLoginError) throw lastErr;
  if (postFailure instanceof Error) throw postFailure;
  throw new TraeLoginError(`AuthCode 交换失败：${lastErr instanceof Error ? lastErr.message : String(lastErr)}`);
}

// ---------------------------------------------------------------------------
// GetUserInfo
// ---------------------------------------------------------------------------

export interface TraeUserInfo {
  uid: string;
  nickname: string;
  enterpriseId: string;
}

/**
 * 解析 GetUserInfo 应答（兼容 Result / result / data / 顶层，字段按 camel/snake 两种命名）。
 */
export function parseTraeUserInfo(body: unknown): TraeUserInfo {
  if (!body || typeof body !== "object") {
    throw new TraeLoginError("GetUserInfo 应答不是 JSON 对象");
  }
  const v = body as Record<string, unknown>;
  const containers = [v["Result"], v["result"], v["data"], v];
  for (const container of containers) {
    if (!container || typeof container !== "object" || Array.isArray(container)) continue;
    const m = container as Record<string, unknown>;
    const uid = firstString(m, ["uid", "UID", "user_id", "userId", "UserId", "userIdStr", "user_id_str"]);
    const nickname = firstString(m, ["nickname", "Nickname", "user_name", "userName", "UserInfo"]);
    const enterpriseId = firstString(m, ["enterpriseId", "EnterpriseId", "enterprise_id", "tenant_id", "tenantId"]);
    if (uid || nickname || enterpriseId) return { uid, nickname, enterpriseId };
  }
  return { uid: "", nickname: "", enterpriseId: "" };
}

export interface GetUserInfoOptions {
  /** access token（X-Cloudide-Token）。 */
  accessToken: string;
  /** 交换成功的 origin。 */
  host: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

export async function getTraeUserInfo(opts: GetUserInfoOptions): Promise<TraeUserInfo> {
  const fetchFn = opts.fetchFn ?? fetch;
  const host = opts.host.replace(/\/+$/, "");
  const url = `${host}${TRAE_GET_USER_INFO_PATH}`;
  let r: { status: number; text: string };
  try {
    r = await postJsonWithTimeout(
      fetchFn,
      url,
      {},
      {
        "Content-Type": "application/json",
        Accept: "application/json",
        "X-Cloudide-Token": opts.accessToken,
        "User-Agent": `Trae/${TRAE_IDE_VERSION}`,
      },
      opts.timeoutMs ?? TRAE_LOGIN_REQUEST_TIMEOUT_MS,
    );
  } catch (err) {
    throw new TraeLoginError(`GetUserInfo 请求失败：${err instanceof Error ? err.message : String(err)}`);
  }
  if (r.status < 200 || r.status >= 300) {
    throw new TraeLoginError(`GetUserInfo 返回 HTTP ${r.status}：${r.text.slice(0, 200)}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(r.text);
  } catch {
    throw new TraeLoginError(`GetUserInfo 应答不是合法 JSON：${r.text.slice(0, 160)}`);
  }
  return parseTraeUserInfo(payload);
}

// ---------------------------------------------------------------------------
// 独立授权登录流程
// ---------------------------------------------------------------------------

/** 独立授权完成后返回的登录结果（与 magpie authorize/callback 成功形状兼容）。 */
export interface TraeIndependentLoginResult {
  type: "success";
  key: string;
  access: string;
  refresh: string;
  expires: number;
  uid: string;
  accountId: string;
  metadata: Record<string, unknown>;
}

/** 构造登录成功结果（含完整设备 metadata）。 */
export function buildTraeLoginMetadata(opts: {
  identity: Pick<TraeLoginIdentity, "machine_id" | "device_id" | "device_keypair">;
  user: TraeUserInfo;
  host: string;
  region?: string;
  edition?: string;
  deviceName?: string;
  osVersion?: string;
  deviceBrand?: string;
  appVersion?: string;
  source?: "oauth" | "client";
}): Record<string, unknown> {
  return {
    device_id: opts.identity.device_id,
    machine_id: opts.identity.machine_id,
    device_keypair: {
      private_key_pem: opts.identity.device_keypair.private_key_pem,
      public_key_pem: opts.identity.device_keypair.public_key_pem,
    },
    device_name: opts.deviceName ?? hostname() ?? "PC",
    os_version: opts.osVersion ?? TRAE_OS_VERSION,
    device_brand: opts.deviceBrand ?? TRAE_DEVICE_BRAND,
    app_version: opts.appVersion ?? TRAE_LOGIN_APP_VERSION,
    edition: opts.edition ?? "solo",
    region: opts.region ?? "cn",
    host: opts.host,
    user_id: opts.user.uid,
    uid: opts.user.uid,
    enterprise_id: opts.user.enterpriseId,
    nickname: opts.user.nickname,
    source: opts.source ?? "oauth",
  };
}

export interface IndependentLoginOptions {
  fetchFn?: typeof fetch;
  /** 固定回调端口（测试用）；缺省随机。 */
  port?: number;
  /** 回调等待超时（毫秒）；缺省 {@link TRAE_LOGIN_TIMEOUT_MS}。 */
  timeoutMs?: number;
  /** 单次上游请求超时（毫秒）。 */
  requestTimeoutMs?: number;
  deviceName?: string;
  deviceBrand?: string;
  osVersion?: string;
  appVersion?: string;
  /** 审计/诊断保留：注入时间（毫秒）。 */
  nowMs?: number;
  /** 默认回调 host（不传时用回调里的 host，缺省 api.trae.com.cn 与参考一致）。 */
  defaultCallbackHost?: string;
}

/** 独立授权的句柄：授权 URL + 等待回调并换 token 的闭包。 */
export interface TraeIndependentLoginHandle {
  url: string;
  callbackUrl: string;
  identity: TraeLoginIdentity;
  /** 本地回调实际监听端口（after redirect 可用）。 */
  port: number;
  /** 等回调 → 交换 token → 取 userinfo；失败抛 Trae*Error。 */
  callback(code?: string, ctx?: { signal?: AbortSignal }): Promise<TraeIndependentLoginResult>;
  /** 主动取消（关闭本地回调服务）。 */
  cancel(): Promise<void>;
}

/**
 * 独立发起授权：新建设备身份 → 启动本地回调服务 → 返回授权 URL 与 callback 闭包。
 *
 * 不依赖本机 Trae 客户端；每次授权生成全新的 machine_id / device_id / P-256 密钥对，
 * 登录成功后的 metadata 持久化这些字段（后续签到/刷新直接使用）。
 */
export async function startTraeIndependentLogin(opts: IndependentLoginOptions = {}): Promise<TraeIndependentLoginHandle> {
  const identity = generateTraeLoginIdentity();
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? TRAE_LOGIN_TIMEOUT_MS;
  const requestTimeoutMs = opts.requestTimeoutMs ?? TRAE_LOGIN_REQUEST_TIMEOUT_MS;
  const server = await startTraeCallbackServer({ port: opts.port ?? 0, timeoutMs });
  const url = buildTraeAuthUrl({
    identity,
    callbackUrl: server.callbackUrl,
    deviceBrand: opts.deviceBrand,
    osVersion: opts.osVersion,
    appVersion: opts.appVersion,
  });
  let cancelled = false;
  let done: Promise<TraeIndependentLoginResult> | null = null;
  /** 显式提交的 AuthCode（回调入口带 code 时先在这里落定，再关服务）。 */
  let preset: TraeCallbackInfo | null = null;

  const callback = (code?: string, ctx?: { signal?: AbortSignal }): Promise<TraeIndependentLoginResult> => {
    if (done) return done;
    if (typeof code === "string" && code.trim() !== "") {
      preset = { refreshToken: "", accessToken: "", authCode: code.trim(), host: "" };
    }
    done = (async () => {
      // 约定：callback(code) 的 code 参数可用于显式提交 AuthCode（测试/手动粘码），
      // 无 code 时等待本地回调服务。
      const info: TraeCallbackInfo = preset ?? (await server.wait(ctx?.signal));
      // 显式提交 AuthCode 时回调服务已无用：立刻关闭，别把监听端口挂到超时。
      if (preset) await server.close();
      if (cancelled) throw new TraeLoginError("授权已取消");
      const hostForExchange = info.host || opts.defaultCallbackHost || "";
      let accessToken = "";
      let refreshToken = "";
      let expiresAt = Number.POSITIVE_INFINITY;
      let apiHost = hostForExchange;
      const codeVerifier = identity.code_verifier;

      if (info.authCode) {
        const exchanged = await exchangeTraeAuthCode({
          authCode: info.authCode,
          codeVerifier,
          identity,
          callbackHost: hostForExchange,
          fetchFn,
          timeoutMs: requestTimeoutMs,
          deviceName: opts.deviceName,
          deviceBrand: opts.deviceBrand,
          osVersion: opts.osVersion,
          ideVersion: opts.appVersion,
        });
        accessToken = exchanged.accessToken;
        refreshToken = exchanged.refreshToken;
        expiresAt = exchanged.expiresAt;
        apiHost = exchanged.host || apiHost;
      } else if (info.refreshToken) {
        // 回调直接给 refreshToken：走现有 refresh 契约换 token（/trae/api/v3/oauth/ExchangeToken）。
        const host = hostForExchange || TRAE_API_HOST_FALLBACK;
        const body: Record<string, unknown> = {
          ClientID: TRAE_LOGIN_CLIENT_ID,
          ClientSecret: "",
          RefreshToken: info.refreshToken,
          UserID: "",
        };
        const r = await postJsonWithTimeout(
          fetchFn,
          `${host}${TRAE_AUTHCODE_EXCHANGE_PATH}`,
          body,
          { "Content-Type": "application/json", Accept: "application/json" },
          requestTimeoutMs,
        );
        if (r.status >= 400) {
          throw new TraeLoginError(`refreshToken 交换失败：HTTP ${r.status} ${r.text.slice(0, 160)}`);
        }
        const parsed = parseAuthCodeExchangeResponse(JSON.parse(r.text));
        accessToken = parsed.accessToken;
        refreshToken = parsed.refreshToken || info.refreshToken;
        expiresAt = parsed.expiresAt;
        apiHost = host;
      } else if (info.accessToken) {
        accessToken = info.accessToken;
        apiHost = hostForExchange || TRAE_API_HOST_FALLBACK;
      } else {
        throw new TraeLoginError("回调缺少 refreshToken / accessToken / authCode");
      }

      const user = await getTraeUserInfo({
        accessToken,
        host: apiHost,
        fetchFn,
        timeoutMs: requestTimeoutMs,
      });
      const metadata = buildTraeLoginMetadata({
        identity,
        user,
        host: apiHost,
        region: "cn",
        edition: "solo",
        deviceName: opts.deviceName,
        osVersion: opts.osVersion,
        deviceBrand: opts.deviceBrand,
        appVersion: opts.appVersion,
        source: "oauth",
      });
      return {
        type: "success",
        key: accessToken,
        access: accessToken,
        refresh: refreshToken,
        expires: Number.isFinite(expiresAt) ? expiresAt : 0,
        uid: user.uid,
        accountId: user.uid,
        metadata,
      } satisfies TraeIndependentLoginResult;
    })();
    return done;
  };

  return {
    url,
    callbackUrl: server.callbackUrl,
    port: server.port,
    identity,
    callback,
    async cancel(): Promise<void> {
      cancelled = true;
      await server.close();
    },
  };
}

// ---------------------------------------------------------------------------
// 客户端登录态导入
// ---------------------------------------------------------------------------

/** 客户端登录态导入结果（可直接落凭据 raw）。 */
export interface TraeClientLoginProfile {
  username: string;
  token: string;
  refreshToken: string | null;
  uid: string | null;
  region: string;
  edition: string | null;
  host: string | null;
  device_id: string | null;
  machine_id: string | null;
  source: "client";
  hint: string;
  metadata: Record<string, unknown>;
}

/** 把发现到的客户端登录态映射为统一 metadata（设备号来自真机存储）。 */
export function clientProfileOf(account: DiscoveredAccount): TraeClientLoginProfile {
  const extra = account.extra ?? {};
  const str = (k: string): string | null => {
    const v = extra[k];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : null;
  };
  const device_id = str("device_id");
  const machine_id = str("machine_id");
  const host = account.host ?? str("host");
  const region = account.region ?? "cn";
  const metadata: Record<string, unknown> = {
    device_id,
    machine_id,
    refresh_token: str("refresh_token") ?? undefined,
    user_id: account.user_id ?? undefined,
    uid: account.user_id ?? undefined,
    edition: account.edition ?? undefined,
    region,
    host,
    source: "client",
  };
  // 未登录设备号时明确缺省（不伪造/不派生），调用方按鉴权失败提示重新登录。
  for (const k of Object.keys(metadata)) {
    if (metadata[k] === undefined) delete metadata[k];
  }
  return {
    username: account.username,
    token: account.token ?? "",
    refreshToken: str("refresh_token"),
    uid: account.user_id ?? null,
    region,
    edition: account.edition ?? null,
    host,
    device_id,
    machine_id,
    source: "client",
    hint: account.hint,
    metadata,
  };
}

/** 导入选项（测试注入 home/platform）。 */
export interface TraeClientImportOptions {
  home?: string;
  platformName?: string;
  desktop?: boolean;
  cli?: boolean;
}

/** 扫描本机客户端登录态并映射成登录 profile（多账号不猜，按候选列出）。 */
export function importTraeClientAccounts(opts: TraeClientImportOptions = {}): TraeClientLoginProfile[] {
  return discoverTraeAccounts({
    home: opts.home,
    platformName: opts.platformName,
    desktop: opts.desktop,
    cli: opts.cli,
  }).map(clientProfileOf);
}

/**
 * 根据用户选择的账号名/uid 精确匹配一个候选；未命中或不唯一时抛带候选列表的
 * TraeClientSelectionError（不猜账号）。
 */
export class TraeClientSelectionError extends TraeLoginError {
  readonly candidates: TraeClientLoginProfile[];
  constructor(message: string, candidates: TraeClientLoginProfile[]) {
    super(message);
    this.name = "TraeClientSelectionError";
    this.candidates = candidates;
  }
}

export function pickTraeClientAccount(
  profiles: TraeClientLoginProfile[],
  key?: string,
): TraeClientLoginProfile {
  if (profiles.length === 0) {
    throw new TraeClientSelectionError(
      "本机没有发现 Trae 客户端登录态（请先在 Trae 客户端登录，或改用「独立发起授权」）",
      [],
    );
  }
  const wanted = (key ?? "").trim();
  if (profiles.length === 1 && wanted === "") return profiles[0]!;
  if (wanted !== "") {
    const hit = profiles.find((p) => p.username === wanted || p.uid === wanted);
    if (hit) return hit;
  }
  const names = profiles.map((p) => p.username).join("、");
  throw new TraeClientSelectionError(
    wanted === ""
      ? `发现 ${profiles.length} 个客户端登录态，请指定账号（${names}）`
      : `未找到客户端账号「${wanted}」；候选：${names}`,
    profiles,
  );
}
