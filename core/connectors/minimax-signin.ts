/**
 * MiniMax 国内版**网络层**:签到面板 / 领取 / 余额 / 发放明细。
 *
 * 签名与查询串全部来自 `minimax-wire.ts`(与参考实现逐字节对齐,有单测兜住)。
 * 这里只负责「发请求 + 解包 + 错误分类」,不碰 DB、不碰调度。
 *
 * 错误分类沿用签到模块的 {@link CheckinError}:面板要将它原样展示给用户,
 * 网络失败 / 超时 / 非 JSON / 401 都要能区分出来。
 * 2026-12-16 追加**设备码登录**(RFC 8628 + PKCE S256):scripts/minimax-device-login.mjs
 * 的面板化,纯逻辑零 DB(落库由插件登录宿主链路负责)。
 * 2026-12-16 再追加 membership 的 `model_display` 解析:复用 credit 的签名/
 * 鉴权链路,给目录层判定哪些模型可用的权限集 —— 失败由调用方兜底不过滤。
 */

import { createHash, randomBytes } from "node:crypto";

import { CheckinError } from "./checkin.js";
import {
  MINIMAX_CREDIT_DETAILS_PATH,
  MINIMAX_CREDIT_PATH,
  MINIMAX_SIGNIN_CLAIM_PATH,
  MINIMAX_SIGNIN_STATUS_PATH,
  MINIMAX_TIMEOUT_MS,
  coreOf,
  minimaxHeaders,
  parseCredit,
  parseCreditGrants,
  parseModelDisplay,
  parseSigninClaim,
  parseSigninPanel,
  signinTarget,
  type MinimaxCredit,
  type MinimaxCreditGrant,
  type MinimaxCredential,
  type MinimaxSigninClaim,
  type MinimaxSigninPanel,
} from "./minimax-wire.js";

/** 一个 minimax 账号(与 panel 的 ChannelAccount 同源字段)。 */
export interface MinimaxAccount extends MinimaxCredential {
  /** 凭据列表序号(仅为与其它渠道的入参形状一致)。 */
  index?: number;
  username?: string;
}

export interface MinimaxHttpOptions {
  /** 注入 fetch(测试替身);缺省 globalThis.fetch。 */
  fetchFn?: typeof fetch;
  /** 超时毫秒;缺省 60s。 */
  timeoutMs?: number;
  /**
   * 401/403 时的**自动续期回调**(2026-11-07:minimax token 只有 1~12 小时寿命)。
   *
   * 由调用方提供(它才持有凭据库):用 refresh_token 换新 token、写回库、
   * 返回**带新 token 的账号**。返回 null = 无 refresh_token 可用(不重试)。
   *
   * 只会在 401/403 时调用**一次**,续期后仍失败就按原错误抛出。
   */
  onAuthExpired?: (account: MinimaxAccount) => Promise<MinimaxAccount | null>;
}

/** 一个已签发的请求目标 + 请求头。 */
function targetOf(
  account: MinimaxAccount,
  path: string,
  opts: { method?: "GET" | "POST"; body?: string } = {},
): { url: string; method: string; headers: Record<string, string>; body: string | undefined } {
  const target = signinTarget(account, path, {
    method: opts.method ?? "GET",
    body: opts.body ?? "",
  });
  return {
    url: target.url,
    method: target.method,
    headers: minimaxHeaders(account, target),
    body: target.body === "" ? undefined : target.body,
  };
}

/** 发一次签名请求并把响应体解析成对象(统一错误口径)。 */
async function callJson(
  account: MinimaxAccount,
  path: string,
  label: string,
  opts: MinimaxHttpOptions & { method?: "GET" | "POST"; body?: string } = {},
): Promise<Record<string, unknown>> {
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? MINIMAX_TIMEOUT_MS;

  /** 发一次(不处理 401),返回 Response。 */
  const send = async (acct: MinimaxAccount): Promise<Response> => {
    const req = targetOf(acct, path, { method: opts.method, body: opts.body });
    try {
      return await fetchFn(req.url, {
        method: req.method,
        headers: req.headers,
        body: req.body,
        signal: AbortSignal.timeout(timeoutMs),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        throw new CheckinError(`minimax ${label} 请求超时(${timeoutMs}ms)`);
      }
      throw new CheckinError(
        `minimax ${label} 请求失败: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  };

  let resp = await send(account);
  /** 续期失败的真实原因(上游拒绝 / 没有 refresh_token / 写库失败)。 */
  let renewFailure: string | null = null;
  /** 是否真的换到了新令牌并重试过 —— 用来区分「没救成」和「救了仍被拒」。 */
  let retriedWithNewToken = false;

  // ⚠️ 401/403 → **自动续期并重试一次**(2026-11-07 用户报「凭据可能已过期」):
  // minimax 的 access token 只有 1~12 小时寿命,凭据里 refresh_token 一直有效。
  // 以前这里直接抛错,用户得手动点刷新 —— 现在有 refreshToken 就自己救。
  // 只重试**一次**:续期后仍 401 说明 refresh_token 也废了,再试无意义。
  if ((resp.status === 401 || resp.status === 403) && opts.onAuthExpired) {
    try {
      const renewed = await opts.onAuthExpired(account);
      if (renewed !== null) {
        retriedWithNewToken = true;
        resp = await send(renewed);
      } else {
        renewFailure = "没有可用的 refresh_token(续期回调返回 null)";
      }
    } catch (err) {
      // 2026-11-08:以前这里空 catch,把 invalid_grant 之类的**确定答案**吞掉,
      // 面板上只剩「已尝试自动续期,仍失败」,用户不知道要做的是重新授权。
      // 现在把原因带进最终错误(不让它变成未处理异常)。
      renewFailure = err instanceof Error ? err.message : String(err);
    }
  }

  let text: string;
  try {
    text = await resp.text();
  } catch (err) {
    throw new CheckinError(
      `minimax ${label} 读取响应失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  // 401/403 在**读 body 之前**判定:上游对此常常回空 body,空就是唯一信号。
  if (resp.status === 401 || resp.status === 403) {
    let suffix = "";
    if (opts.onAuthExpired) {
      suffix = renewFailure !== null
        ? `(自动续期未成功: ${renewFailure})`
        : retriedWithNewToken
          ? "(已用 refresh_token 换新令牌并重试,上游仍拒绝:请检查设备指纹或账号状态)"
          : "(已尝试用 refresh_token 自动续期,仍失败)";
    }
    throw new CheckinError(
      `minimax ${label} 鉴权失败(HTTP ${resp.status}):凭据可能已过期${suffix}`,
    );
  }
  if (resp.status >= 400) {
    throw new CheckinError(`minimax ${label} HTTP ${resp.status}: ${text.slice(0, 200)}`);
  }
  const trimmed = text.trim();
  if (!trimmed.startsWith("{")) {
    throw new CheckinError(`minimax ${label} 返回非 JSON: ${trimmed.slice(0, 200)}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(trimmed);
  } catch {
    throw new CheckinError(`minimax ${label} 返回非法 JSON: ${trimmed.slice(0, 200)}`);
  }
  if (typeof payload !== "object" || payload === null || Array.isArray(payload)) {
    throw new CheckinError(`minimax ${label} 返回非对象`);
  }
  return payload as Record<string, unknown>;
}

// ---------------------------------------------------------------------------
// 签到
// ---------------------------------------------------------------------------

/**
 * 读 7 天签到面板。
 *
 * 未配置 uuid/device_id 的账号直接本地拒绝:查询串里缺这两个参数时 yy 签名
 * 虽然还能算,但上游会把会话认成另一个设备 → 401,错误信息毫无指向性。
 */
export async function minimaxSigninStatus(
  account: MinimaxAccount,
  opts: MinimaxHttpOptions = {},
): Promise<MinimaxSigninPanel> {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_SIGNIN_STATUS_PATH, "signin status", opts);
  return parseSigninPanel(coreOf(payload));
}

/**
 * 领取今日积分。**幂等**:今天已领时上游回 `claim_result=2`,不是错误。
 */
export async function minimaxSigninClaim(
  account: MinimaxAccount,
  opts: MinimaxHttpOptions = {},
): Promise<MinimaxSigninClaim> {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_SIGNIN_CLAIM_PATH, "signin claim", {
    ...opts,
    method: "POST",
    body: "{}",
  });
  return parseSigninClaim(coreOf(payload));
}

// ---------------------------------------------------------------------------
// 额度 / 发放明细
// ---------------------------------------------------------------------------

/** 读余额(POST `{}`)。 */
export async function minimaxCredit(
  account: MinimaxAccount,
  opts: MinimaxHttpOptions = {},
): Promise<MinimaxCredit> {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_CREDIT_PATH, "credit", {
    ...opts,
    method: "POST",
    body: "{}",
  });
  return parseCredit(coreOf(payload));
}

/**
 * 读 membership 的模型权限集 → 可用**上游模型串**的集合。
 *
 * 用户 2026-12-16 定案:minimax 模型列表只显示 `access_state == "available"`
 * 的模型;复用现有凭据打同一个 membership 接口(同路径同 headers,跟
 * `minimaxCredit` 逐字同源),只多解析 `model_display` 字段。
 *
 * 返回 `null` = 拿不到 model_display(字段缺失 / 全 upgrade)→ 调用方**不过滤**,
 * 返回全部静态清单(不能把页面清空)。网络/HTTP 错误照常抛 CheckinError,
 * 由调用方按同样口径兜底。
 */
export async function minimaxModelAccess(
  account: MinimaxAccount,
  opts: MinimaxHttpOptions = {},
): Promise<Set<string> | null> {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_CREDIT_PATH, "model access", {
    ...opts,
    method: "POST",
    body: "{}",
  });
  return parseModelDisplay(coreOf(payload));
}

/**
 * 读发放明细(GET)。
 *
 * 签到接口「成功」不等于积分到账,发放明细是唯一证据 —— 面板的「最早到期」
 * 也从这里算(见 wire 的 `earliestGrantExpiry`)。
 */
export async function minimaxCreditGrants(
  account: MinimaxAccount,
  opts: MinimaxHttpOptions = {},
): Promise<MinimaxCreditGrant[]> {
  requireDevice(account);
  const payload = await callJson(account, MINIMAX_CREDIT_DETAILS_PATH, "credit details", opts);
  return parseCreditGrants(coreOf(payload));
}

/** 身份探测的超时：登录链路里是**尽力而为**的动作，别拖住落库。 */
export const MINIMAX_IDENTITY_TIMEOUT_MS = 15_000;

/**
 * 只读探测上游账号身份：membership 应答里的 `op_group_id`（账号组 id）。
 *
 * 为什么需要（用户 2026-12-19 定案，task-24）：minimax 设备码登录拿不到稳定的
 * 本地身份（uid 全空、access_token 哈希每次登录都变）⇒ 判重只能退化到 region，
 * 于是**同一账号的两个设备会话被登成两个座位**（实测 `minimax` 与 `minimax#3`
 * 的 op_group_id 逐字相同，额度/发放明细也逐字相同）。`op_group_id` 是**账号**
 * 级身份：同一账号无论从哪个设备会话登录都相同 —— 判重的正确判据。
 *
 * ⚠️ 纪律：**只读**接口（`POST get_membership_info`，与余额同路径同签名），
 * 绝不触发续期 —— 这里**不透传** `onAuthExpired`（401 时不会去换 refresh_token），
 * 任何失败（网络/超时/401/字段缺失）一律回 `null`，由调用方退化为旧判据 ——
 * **探测失败不能让登录失败**。
 */
export async function minimaxMembershipIdentity(
  account: MinimaxAccount,
  opts: Pick<MinimaxHttpOptions, "fetchFn" | "timeoutMs"> = {},
): Promise<{ opGroupId: string } | null> {
  try {
    requireDevice(account);
    const payload = await callJson(account, MINIMAX_CREDIT_PATH, "membership identity", {
      fetchFn: opts.fetchFn,
      timeoutMs: opts.timeoutMs ?? MINIMAX_IDENTITY_TIMEOUT_MS,
      method: "POST",
      body: "{}",
    });
    const raw = coreOf(payload)["op_group_id"];
    const opGroupId = typeof raw === "string" ? raw.trim() : "";
    return opGroupId !== "" ? { opGroupId } : null;
  } catch {
    return null; // 探测失败 = 没拿到身份，不是登录失败
  }
}

/** uuid 与 device_id 是签名的组成部分,缺了必然被上游认成另一台设备。 */
function requireDevice(account: MinimaxAccount): void {
  if (!(account.uuid ?? "").trim() || !(account.deviceId ?? "").trim()) {
    throw new CheckinError("minimax 账号缺少 uuid / device_id,无法构造签名请求");
  }
  if (!(account.token ?? "").trim() && !(account.bearer ?? "").trim()) {
    throw new CheckinError("minimax 账号没有可用令牌");
  }
}

// ---------------------------------------------------------------------------
// 令牌续期
// ---------------------------------------------------------------------------

/** 账号服务 origin(与 App 端登录/续期同一个域,不是 agent 域)。 */
export const MINIMAX_ACCOUNT_ORIGINS = {
  cn: "https://account.minimax.cn",
  global: "https://account.minimax.io",
} as const;

/** 桌面客户端公开的 client_id(续期 grant 必须用它)。 */
export const MINIMAX_OAUTH_CLIENT_ID = "mcode-public";

export interface MinimaxRefreshResult {
  accessToken: string;
  /** 上游轮换了 refresh_token 时给出新值;没给就继续用旧的。 */
  refreshToken: string | null;
  /** 新 access token 有效期(秒);上游没给时 null。 */
  expiresInSec: number | null;
}

/**
 * 用 refresh_token 换新 access token。
 *
 * 三条要点(参考实现 keepalive.refresh_with_token 的注释,踩过才知道):
 *   - 表单编码(`application/x-www-form-urlencoded`),不是 JSON;
 *   - **不能带 `app_id`** —— 它属于浏览器 authorize,在 token 端点上是
 *     `invalid_request`;
 *   - `grant_type` 必须是 `refresh_token`,缺了直接拒。
 */
export async function minimaxRefreshToken(
  input: { refreshToken: string; region?: "cn" | "global" | null },
  opts: MinimaxHttpOptions = {},
): Promise<MinimaxRefreshResult> {
  const refreshToken = (input.refreshToken ?? "").trim();
  if (!refreshToken) {
    throw new CheckinError("minimax 账号没有 refresh_token,无法续期");
  }
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const timeoutMs = opts.timeoutMs ?? 20_000;
  const origin = MINIMAX_ACCOUNT_ORIGINS[input.region === "global" ? "global" : "cn"];
  const body = new URLSearchParams({
    client_id: MINIMAX_OAUTH_CLIENT_ID,
    grant_type: "refresh_token",
    refresh_token: refreshToken,
  }).toString();

  let resp: Response;
  try {
    resp = await fetchFn(`${origin}/oauth2/token`, {
      method: "POST",
      headers: { "content-type": "application/x-www-form-urlencoded" },
      body,
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new CheckinError(`minimax 续期请求超时(${timeoutMs}ms)`);
    }
    throw new CheckinError(
      `minimax 续期请求失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }

  const text = await resp.text();
  let payload: Record<string, unknown> = {};
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)) {
      payload = parsed as Record<string, unknown>;
    }
  } catch {
    /* 非 JSON:下面按「没有 access_token」处理,把原文带出去 */
  }
  const accessToken = typeof payload["access_token"] === "string" ? payload["access_token"] : "";
  if (!accessToken) {
    // 被拒绝的刷新是**确定答案**(如 invalid_grant),不是抖动 —— 不该重试。
    const detail =
      (typeof payload["error_description"] === "string" && payload["error_description"]) ||
      (typeof payload["error"] === "string" && payload["error"]) ||
      text.slice(0, 200);
    throw new CheckinError(`minimax 续期被拒(HTTP ${resp.status}): ${detail}`);
  }
  const expiresIn = payload["expires_in"];
  return {
    accessToken,
    refreshToken:
      typeof payload["refresh_token"] === "string" && payload["refresh_token"].length > 0
        ? payload["refresh_token"]
        : null,
    expiresInSec:
      typeof expiresIn === "number" && Number.isFinite(expiresIn)
        ? expiresIn
        : typeof expiresIn === "string" && Number.isFinite(Number(expiresIn))
          ? Number(expiresIn)
          : null,
  };
}

// ---------------------------------------------------------------------------
// 设备码登录(RFC 8628 + PKCE S256; 2026-12-16 由 scripts/minimax-device-login.mjs
// 面板化 —— 用户报「minimax 没有手动触发的登录功能」,refresh_token 被上游作废后
// 只能命令行重登,这里把同一流程交给插件的 auth.methods,面板即可发起)。
// ---------------------------------------------------------------------------

/** OAuth scope/audience 与桌面客户端一致(实测定案,见脚本报头注释)。 */
const DEVICE_OAUTH_SCOPE = "agent.default";
const DEVICE_OAUTH_AUDIENCE = "agent-backend";
const DEVICE_GRANT_TYPE = "urn:ietf:params:oauth:grant-type:device_code";

/** 一次设备码挑战(申请到的 device_code + 用户要打开的授权页 + PKCE verifier)。 */
export interface MinimaxDeviceChallenge {
  deviceCode: string;
  userCode: string;
  /** 用户在浏览器打开的授权页(verification_uri_complete;上游没给就按 user_code 拼)。 */
  verifyUrl: string;
  /** PKCE code_verifier —— 换 token 时必须原样带回。 */
  verifier: string;
  /** 设备码有效期(秒)。 */
  expiresInS: number;
  /** 轮询间隔(秒)。 */
  intervalS: number;
}

/** base64url(无 padding) —— PKCE 与挑战串都要求这个编码。 */
function b64url(buf: Buffer): string {
  return buf.toString("base64").replace(/\+/g, "-").replace(/\//g, "_").replace(/=+$/, "");
}

/** PKCE:verifier 32 字节随机,challenge = base64url(sha256(verifier))。 */
function pkcePair(): { verifier: string; challenge: string } {
  const verifier = b64url(randomBytes(32));
  const challenge = b64url(createHash("sha256").update(verifier, "ascii").digest());
  return { verifier, challenge };
}

/**
 * 申请一次设备码挑战:POST `{origin}/oauth2/device/code`。
 *
 * 不透明令牌(mmoat_…)解不出身份,授权页是用户唯一要做的事 —— 面板拿到 verifyUrl
 * 自动打开(宿主登录链路的 opened:false 语义),后续轮询交给 minimaxDeviceToken。
 */
export async function minimaxDeviceChallenge(
  region: "cn" | "global",
  deps: { fetchFn?: typeof fetch; timeoutMs?: number } = {},
): Promise<MinimaxDeviceChallenge> {
  const origin = MINIMAX_ACCOUNT_ORIGINS[region];
  const { verifier, challenge } = pkcePair();
  const fetchFn = deps.fetchFn ?? globalThis.fetch;
  const timeoutMs = deps.timeoutMs ?? 30_000;
  let resp: Response;
  try {
    resp = await fetchFn(`${origin}/oauth2/device/code`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({
        client_id: MINIMAX_OAUTH_CLIENT_ID,
        code_challenge: challenge,
        code_challenge_method: "S256",
        scope: DEVICE_OAUTH_SCOPE,
        audience: DEVICE_OAUTH_AUDIENCE,
      }),
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new CheckinError(`minimax 申请设备码超时(${timeoutMs}ms)`);
    }
    throw new CheckinError(
      `minimax 申请设备码失败: ${err instanceof Error ? err.message : String(err)}`,
    );
  }
  const text = await resp.text();
  if (resp.status >= 400) {
    throw new CheckinError(`minimax 申请设备码被拒(HTTP ${resp.status}): ${text.slice(0, 300)}`);
  }
  let json: Record<string, unknown>;
  try {
    const parsed: unknown = JSON.parse(text);
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
      throw new Error("not object");
    }
    json = parsed as Record<string, unknown>;
  } catch {
    throw new CheckinError(`minimax 设备码响应形状不对: ${text.slice(0, 300)}`);
  }
  const deviceCode = typeof json["device_code"] === "string" ? json["device_code"] : "";
  const userCode = typeof json["user_code"] === "string" ? json["user_code"] : "";
  if (deviceCode === "" || userCode === "") {
    throw new CheckinError(`minimax 设备码响应缺少 device_code/user_code: ${text.slice(0, 300)}`);
  }
  const verifyUrl =
    typeof json["verification_uri_complete"] === "string" && json["verification_uri_complete"] !== ""
      ? json["verification_uri_complete"]
      : `${origin}/oauth-authorize?user_code=${encodeURIComponent(userCode)}`;
  const expiresInRaw = json["expires_in"];
  const intervalRaw = json["interval"];
  return {
    deviceCode,
    userCode,
    verifyUrl,
    verifier,
    expiresInS:
      typeof expiresInRaw === "number" && Number.isFinite(expiresInRaw) && expiresInRaw > 0
        ? expiresInRaw
        : 300,
    intervalS:
      typeof intervalRaw === "number" && Number.isFinite(intervalRaw) && intervalRaw > 0
        ? intervalRaw
        : 3,
  };
}

/** 设备码换到的令牌 + 从 id_token/access_token 解出的身份(展示名与判重用)。 */
export interface MinimaxDeviceToken {
  accessToken: string;
  refreshToken: string;
  expiresInS: number | null;
  userId: string;
  email: string;
  phone: string;
}

/** 解 JWT payload(不解签)—— 只取 user_id/邮箱/手机号当展示名,不当权限。 */
function jwtClaimsOf(token: string): Record<string, unknown> {
  const parts = String(token ?? "").split(".");
  if (parts.length < 2) return {};
  try {
    // ⚠️ 不补 padding:Node 的 base64url 解码器本就接受无 padding 输入;而
    // `"".repeat(-len % 4)` 在 len%4∈{2,3} 时是**负数**会抛 RangeError(从
    // scripts/minimax-device-login.mjs 抄来的隐藏 bug,被外层 catch 吞成
    // 「claims 全空」⇒ 身份静默丢失)。这里直接按原文解。
    const parsed: unknown = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
    return typeof parsed === "object" && parsed !== null && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : {};
  } catch {
    return {};
  }
}

function claimStringOf(source: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
  }
  return "";
}

/**
 * 轮询设备码换 token(与官方客户端/脚本同一语义):
 * - `authorization_pending` → 继续等;
 * - `slow_down` → 间隔 +5s(上限 30s);
 * - `expired_token` / `access_denied` 等 → 终结并如实带原因;
 * - 设备码有效期到 → 报「未被授权,请重新发起」。
 *
 * `sleep`/`now` 可注入(单测零真实等待);signal 被取消时立即退出。
 */
export async function minimaxDeviceToken(
  challenge: MinimaxDeviceChallenge,
  region: "cn" | "global",
  opts: {
    fetchFn?: typeof fetch;
    timeoutMs?: number;
    signal?: AbortSignal;
    now?: () => number;
    sleep?: (ms: number) => Promise<void>;
  } = {},
): Promise<MinimaxDeviceToken> {
  const origin = MINIMAX_ACCOUNT_ORIGINS[region];
  const fetchFn = opts.fetchFn ?? globalThis.fetch;
  const now = opts.now ?? Date.now;
  const sleep =
    opts.sleep ??
    ((ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms)));
  let intervalS = Math.max(1, challenge.intervalS || 3);
  const deadline = now() + challenge.expiresInS * 1000;
  let lastError = "";
  while (now() < deadline) {
    if (opts.signal?.aborted) throw new CheckinError("minimax 设备码授权已取消");
    await sleep(intervalS * 1000);
    if (opts.signal?.aborted) throw new CheckinError("minimax 设备码授权已取消");
    let resp: Response;
    try {
      resp = await fetchFn(`${origin}/oauth2/token`, {
        method: "POST",
        headers: { "content-type": "application/x-www-form-urlencoded" },
        body: new URLSearchParams({
          client_id: MINIMAX_OAUTH_CLIENT_ID,
          grant_type: DEVICE_GRANT_TYPE,
          device_code: challenge.deviceCode,
          code_verifier: challenge.verifier,
        }).toString(),
        signal: AbortSignal.timeout(opts.timeoutMs ?? 30_000),
      });
    } catch (err) {
      if (err instanceof Error && err.name === "TimeoutError") {
        lastError = `轮询超时`;
        continue;
      }
      // 传输抖动不是「用户拒绝授权」:记下原因继续等,交给设备码生死线兜底。
      lastError = err instanceof Error ? err.message : String(err);
      continue;
    }
    const text = await resp.text();
    let json: Record<string, unknown>;
    try {
      const parsed: unknown = JSON.parse(text);
      if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) {
        throw new Error("not object");
      }
      json = parsed as Record<string, unknown>;
    } catch {
      lastError = `非 JSON 响应(HTTP ${resp.status}): ${text.slice(0, 200)}`;
      continue;
    }
    const accessToken = typeof json["access_token"] === "string" ? json["access_token"] : "";
    if (accessToken !== "") {
      // 身份优先级与脚本一致:id_token 的 claims > access_token 的 claims > 应答顶层。
      const idClaims = jwtClaimsOf(typeof json["id_token"] === "string" ? json["id_token"] : "");
      const accessClaims = jwtClaimsOf(accessToken);
      const pick = (keys: string[]): string =>
        claimStringOf(idClaims, keys) || claimStringOf(accessClaims, keys) || claimStringOf(json, keys);
      const expiresIn = json["expires_in"];
      return {
        accessToken,
        refreshToken: typeof json["refresh_token"] === "string" ? json["refresh_token"] : "",
        expiresInS:
          typeof expiresIn === "number" && Number.isFinite(expiresIn) && expiresIn > 0
            ? expiresIn
            : null,
        userId: pick(["user_id", "sub", "userId", "uid", "id"]),
        email: pick(["email"]),
        phone: pick(["phone", "phone_number", "mobile", "phoneNumber"]),
      };
    }
    const err = typeof json["error"] === "string" ? json["error"] : "";
    if (err === "authorization_pending" || err === "") {
      lastError = "";
      continue;
    }
    if (err === "slow_down") {
      intervalS = Math.min(intervalS + 5, 30);
      lastError = "";
      continue;
    }
    const desc = typeof json["error_description"] === "string" ? json["error_description"] : "";
    throw new CheckinError(
      `minimax 设备授权失败(${err || "unknown"}): ${desc.slice(0, 200)}`,
    );
  }
  throw new CheckinError(
    `minimax 设备码在有效期内未被授权${lastError ? `(${lastError})` : ""} —— 请重新发起`,
  );
}

/**
 * 凭据行 → 账号。
 *
 * As One 的 credential 表只有 secret/refresh_secret/raw_json 三格可用,minimax 需要的
 * 设备指纹(uuid / device_id / user_id / bearer / 屏幕)全部放 raw_json;
 * 面板与探针都从这里取,避免两处字段名漂移。
 */
export interface MinimaxAccountInput {
  token: string | null;
  region?: string | null;
  extra?: Record<string, unknown> | null;
}

export function minimaxAccountOf(input: MinimaxAccountInput): MinimaxAccount {
  const raw = input.extra ?? {};
  const str = (key: string): string => {
    const v = raw[key];
    return typeof v === "string" ? v.trim() : "";
  };
  const numOf = (key: string): number | null => {
    const v = raw[key];
    if (typeof v === "number" && Number.isFinite(v)) return v;
    if (typeof v === "string" && v.trim() !== "") {
      const n = Number(v);
      return Number.isFinite(n) ? n : null;
    }
    return null;
  };
  const token = input.token ?? "";
  // 桌面凭据(kind=oauth)的 access token 同时就是 bearer;从 kind 派生而不是
  // 复制进 raw —— 刷新后 token 会变,复制值必然过期。
  const bearer = str("bearer") || (str("kind") === "oauth" && token ? token : "");
  return {
    region: (input.region ?? "").trim().toLowerCase() === "global" ? "global" : "cn",
    token,
    bearer: bearer || null,
    uuid: str("uuid"),
    deviceId: str("device_id"),
    // ⚠️ **只认 `user_id`,不认 `uid`**(2026-12-16 用户报「minimax 明细接口 400」):
    // `raw.uid` 存的是**显示名**(设备码登录时 phone>email>userId 全都没有时的
    // 哈希兜底,形如 `mm-033ecfc6`),不是账号 user_id。上游只认**纯数字** user_id,
    // 把显示名塞进去 ⇒ 明细接口恒 400 `{"errorCode":50001}`。
    // (wire 层还有一道 `numericUserIdOf` 兜底,这里从源头就不混。)
    userId: str("user_id") || null,
    baseUrl: str("base_url") || null,
    screenWidth: numOf("screen_width"),
    screenHeight: numOf("screen_height"),
  };
}
