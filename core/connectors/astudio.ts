/**
 * AStudio 连接器骨架（2026-12-12）。
 *
 * 只负责**端点常量、两套请求头、错误分类与 AuthConnector 适配**；Responses 协议的
 * 请求编解码在 `core/wire/responses.ts`（通用层 + ASTUDIO_QUIRKS），不在这里重复实现。
 *
 * 为什么风控头要逐字固定：实测 agent.xfyun.cn 与模型网关都校验这些字段，缺一个
 * 就可能返回 401/403；版本串与客户端 UA **升级 AStudio 客户端后同步核对**。
 */
import type { AuthConnector, ConnectorCredentials, RequestDecoration, TokenState, UpstreamError } from "./types.js";
import { UpstreamError as UpstreamErrorImpl, upstreamRawResponse } from "./types.js";
import { retryAfterOf } from "./openai-compat.js";

/** 模型网关基址（已实测）。 */
export const ASTUDIO_MODEL_BASE = "https://astronstudio-api-volces-prod.xf-yun.com";
/** Responses 路径（已实测：chat/completions 404，只有 responses）。 */
export const ASTUDIO_RESPONSES_PATH = "/model-gateway/v1/responses";
/** 模型目录路径（已实测）。 */
export const ASTUDIO_MODELS_PATH = "/api/v1/model-manager/models";
/** 计费/签到站点基址（已实测）。 */
export const ASTUDIO_AGENT_BASE = "https://agent.xfyun.cn/xingchen-studio";
/** 积分余额路径。 */
export const ASTUDIO_POINTS_BALANCE_PATH = "/points/balance";
/** 会员状态路径。 */
export const ASTUDIO_MEMBERSHIP_PATH = "/membership/me";
/** 待完成弹窗路径。 */
export const ASTUDIO_POPUPS_PENDING_PATH = "/client-popups/pending";
/** 完成弹窗（领取签到奖励）路径。 */
export const ASTUDIO_POPUPS_COMPLETE_PATH = "/client-popups/complete";
/** 积分明细路径。 */
export const ASTUDIO_POINTS_DETAILS_PATH = "/points/details";
/** 换发 modelBearerToken 路径。 */
export const ASTUDIO_BEARER_TOKEN_PATH = "/auth/bearer-token";

/** 风控头：客户端类型（升级 AStudio 客户端后同步核对）。 */
export const ASTUDIO_CLIENT_TYPE = "21";
/** 风控头：Studio 版本（升级 AStudio 客户端后同步核对）。 */
export const ASTUDIO_STUDIO_VERSION = "3.7.3";
/** 风控头：UA（升级 AStudio 客户端后同步核对）。 */
export const ASTUDIO_USER_AGENT =
  "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) " +
  "AStudio/3.7.3 Chrome/140.0.0.0 Safari/537.36";

/**
 * AStudio 方言开关（只声明事实，不 import `core/wire/responses.ts`——
 * 那层由另一个 agent 负责；这里用本地结构类型避免构建顺序耦合）。
 */
export const ASTUDIO_QUIRKS: Readonly<{
  systemField: "instructions";
  sendTools: true;
  imageShape: "string";
  effortShape: "reasoning_effort";
}> = Object.freeze({
  systemField: "instructions",
  sendTools: true,
  imageShape: "string",
  effortShape: "reasoning_effort",
});

/** AStudio 计费站 Cookie 三件套（session JSON 的明文字段）。 */
export interface AstudioAgentCookies {
  ssoSessionId: string;
  accountId: string;
  token: string;
}

/** 上游错误正文里可能出现的 code/type 字段（结构化归因优先于文案兜底）。 */
function errorCodeOf(body: unknown): string {
  if (body === null || typeof body !== "object") return "";
  const root = body as Record<string, unknown>;
  const candidates: unknown[] = [root["code"], root["type"], root["error_code"]];
  const nested = [root["error"], root["data"], root["response"]];
  for (const n of nested) {
    if (n === null || typeof n !== "object") continue;
    const r = n as Record<string, unknown>;
    candidates.push(r["code"], r["type"], r["error_code"], r["message"]);
  }
  for (const c of candidates) {
    if (typeof c === "string" && c.trim() !== "") return c.trim();
    if (typeof c === "number" && Number.isFinite(c)) return String(c);
  }
  return "";
}

/** 上游原文（含对象/JSON 字符串），用于错误分类的文案兜底。 */
function bodyTextOf(body: unknown): string {
  if (typeof body === "string") return body;
  if (body === null || body === undefined) return "";
  try {
    return JSON.stringify(body);
  } catch {
    return String(body);
  }
}

/** 把上游原文挂到错误对象上，网关出口据此逐字回传。 */
function withRaw(err: UpstreamErrorImpl, status: number, body: unknown): UpstreamErrorImpl {
  (err as { raw?: unknown }).raw = upstreamRawResponse(status, body);
  return err;
}

/**
 * 错误分类（结构化字段优先，文案兜底）。
 *
 * `astron_points_exhausted` 归 `quota_exhausted`（2026-12-12 用户定案：与限流区分，
 * 等多久都不会变好，要走换号链路）；宁可漏判成限流也不要误伤健康号。
 */
export function classify_astudio_error(
  httpStatus: number,
  body: unknown,
  headers?: Record<string, string | string[] | undefined> | null,
): UpstreamError {
  const code = errorCodeOf(body);
  const text = bodyTextOf(body);
  const haystack = `${code} ${text}`;
  const retryAfter = retryAfterOf(body, headers);
  const suffix = text === "" ? "" : ` — ${text.slice(0, 300)}`;
  if (httpStatus === 401 || httpStatus === 403) {
    return withRaw(
      new UpstreamErrorImpl("auth", `[astudio] 鉴权失败(HTTP ${httpStatus})${suffix}`, false, httpStatus),
      httpStatus,
      body,
    );
  }
  if (httpStatus === 429) {
    if (/astron_points_exhausted/i.test(haystack)) {
      return withRaw(
        new UpstreamErrorImpl(
          "quota_exhausted",
          `[astudio] 积分耗尽(HTTP 429)${suffix}`,
          false,
          httpStatus,
          undefined,
        ),
        httpStatus,
        body,
      );
    }
    return withRaw(
      new UpstreamErrorImpl("rate_limit", `[astudio] 上游限流(HTTP 429)${suffix}`, true, 429, retryAfter),
      httpStatus,
      body,
    );
  }
  if (httpStatus === 400) {
    return withRaw(
      new UpstreamErrorImpl("bad_request", `[astudio] 请求被拒(HTTP 400)${suffix}`, false, 400),
      httpStatus,
      body,
    );
  }
  if (httpStatus >= 500) {
    return withRaw(
      new UpstreamErrorImpl("upstream", `[astudio] 上游错误(HTTP ${httpStatus})${suffix}`, true, httpStatus, retryAfter),
      httpStatus,
      body,
    );
  }
  return withRaw(
    new UpstreamErrorImpl("upstream", `[astudio] 意外的 HTTP ${httpStatus}${suffix}`, true, httpStatus),
    httpStatus,
    body,
  );
}

/** 模型网关请求头：Bearer + 风控头（stream=false 时关掉流式标识）。 */
export function build_astudio_model_headers(token: string, stream: boolean): Record<string, string> {
  return {
    Authorization: `Bearer ${token}`,
    "Content-Type": "application/json",
    "clientType": ASTUDIO_CLIENT_TYPE,
    "studioVersion": ASTUDIO_STUDIO_VERSION,
    "clientVersion": ASTUDIO_STUDIO_VERSION,
    "X-Client-Type": "8",
    "X-Requested-With": "XMLHttpRequest",
    "lang-code": "zh",
    "User-Agent": ASTUDIO_USER_AGENT,
    ...(stream ? { Accept: "text/event-stream" } : {}),
  };
}

/** 计费站通用风控头（Cookie 由 {@link build_astudio_agent_cookies} 另给）。 */
export function build_astudio_agent_headers(extra: Record<string, string> = {}): Record<string, string> {
  return {
    "Content-Type": "application/json",
    "clientType": ASTUDIO_CLIENT_TYPE,
    "studioVersion": ASTUDIO_STUDIO_VERSION,
    "clientVersion": ASTUDIO_STUDIO_VERSION,
    "X-Client-Type": "8",
    "X-Requested-With": "XMLHttpRequest",
    "lang-code": "zh",
    "User-Agent": ASTUDIO_USER_AGENT,
    ...extra,
  };
}

/** 计费站 Cookie（实测：ssoSessionId + account_id + token 三件套）。 */
export function build_astudio_agent_cookies(cookies: AstudioAgentCookies): string {
  return [
    `ssoSessionId=${cookies.ssoSessionId}`,
    `account_id=${cookies.accountId}`,
    `token=${cookies.token}`,
  ].join("; ");
}

/** 换发 modelBearerToken 的可注入参数（不主动调用：getToken 用库里的 token）。 */
export interface AstudioExchangeOptions {
  cookies: AstudioAgentCookies;
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
}

/**
 * 模块级串行化：突发连打多模型会触发短时 401 API_KEY_DISABLED，实测换发能恢复；
 * 并发换发会放大风控，所以同一进程内所有换发排队。
 */
let exchangeTail: Promise<string> = Promise.resolve("");

/** 从换发响应里取 modelBearerToken（响应形状实测：顶层或 data 下）。 */
function bearerTokenOf(body: unknown): string {
  if (body === null || typeof body !== "object") return "";
  const root = body as Record<string, unknown>;
  for (const key of ["modelBearerToken", "model_bearer_token", "accessToken"]) {
    const v = root[key];
    if (typeof v === "string" && v.trim() !== "") return v.trim();
  }
  const data = root["data"];
  if (data !== null && typeof data === "object") {
    const r = data as Record<string, unknown>;
    for (const key of ["modelBearerToken", "model_bearer_token", "accessToken"]) {
      const v = r[key];
      if (typeof v === "string" && v.trim() !== "") return v.trim();
    }
  }
  return "";
}

/** 串行换发 modelBearerToken（调用方负责把结果写回凭据；本函数只返回新 token）。 */
export function exchange_astudio_bearer_token(opts: AstudioExchangeOptions): Promise<string> {
  const next = exchangeTail.then(() => exchangeAstudioBearerTokenNow(opts));
  // 失败也要让队列继续，否则一次失败会永久卡死后续换发。
  exchangeTail = next.catch(() => "");
  return next;
}

async function exchangeAstudioBearerTokenNow(opts: AstudioExchangeOptions): Promise<string> {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const url = `${base}${ASTUDIO_BEARER_TOKEN_PATH}`;
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? 15_000;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await (opts.fetchFn ?? fetch)(url, {
      method: "POST",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      signal: controller.signal,
    });
  } catch (err) {
    const msg = controller.signal.aborted
      ? `AStudio token 换发超时(${timeoutMs}ms)`
      : `AStudio token 换发连接失败:${err instanceof Error ? err.message : String(err)}`;
    throw new UpstreamErrorImpl("connection", msg, true, 0);
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw classify_astudio_error(resp.status, text);
  let payload: unknown;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new UpstreamErrorImpl("upstream", "AStudio token 换发响应不是 JSON", true, resp.status, undefined, upstreamRawResponse(resp.status, text));
  }
  const token = bearerTokenOf(payload);
  if (token === "") {
    throw new UpstreamErrorImpl(
      "auth",
      "AStudio token 换发响应里没有 modelBearerToken",
      false,
      resp.status,
      undefined,
      upstreamRawResponse(resp.status, payload),
    );
  }
  return token;
}

/** AStudio 连接器：modelBearerToken 是长期 token，没有 refreshToken。 */
export class AstudioAdapter implements AuthConnector {
  readonly vendorId = "astudio";

  async getToken(creds: ConnectorCredentials): Promise<TokenState> {
    const raw = creds["raw"];
    if (raw !== null && typeof raw === "object" && (raw as Record<string, unknown>)["banned"] === true) {
      throw new UpstreamErrorImpl("auth", "[astudio] 账号已封禁(banned=true)", false, 401);
    }
    const token =
      typeof creds["secret"] === "string" && creds["secret"].trim() !== ""
        ? creds["secret"]
        : typeof creds["apiKey"] === "string" && creds["apiKey"].trim() !== ""
          ? creds["apiKey"]
          : "";
    if (token === "") {
      throw new UpstreamErrorImpl("auth", "[astudio] 缺少 modelBearerToken", false, 401);
    }
    // session JSON 没有 exp；实测换发后旧 token 仍可用，过期由上游 401 兜底。
    return { accessToken: token, expiresAt: Number.POSITIVE_INFINITY };
  }

  decorateRequest(base: RequestDecoration, token: TokenState, _creds?: ConnectorCredentials): RequestDecoration {
    return {
      ...base,
      headers: {
        ...base.headers,
        ...build_astudio_model_headers(token.accessToken, true),
      },
    };
  }

  classifyError(
    httpStatus: number,
    body: unknown,
    headers?: Record<string, string | string[] | undefined> | null,
  ): UpstreamError {
    return classify_astudio_error(httpStatus, body, headers);
  }
}
