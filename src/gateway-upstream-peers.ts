/**
 * 对端准备与响应分类 —— 从 gateway-upstream.ts 拆出(重构第八刀)。
 *
 * 职责:按 provider 协议准备一次上游调用的「对端」形状(URL / 头 / 身份 /
 * 连接器钩子),以及把上游响应归类成功/可重试/不可重试。
 *
 * ⚠️ 2026-12-14:trae/minimax/codearts/sensenova/workbuddy/astudio 已全部
 * 插件化,本文件只服务**原生协议**渠道(anthropic / openai 兼容)——插件渠道的
 * URL/头由各插件 auth.loader 自己改写,不再经过 preparePeer。
 */

import {
  RAW_BODY_MAX,
  UpstreamError,
  UpstreamErrorKind,
  type Upstream,
  type UpstreamRawResponse,
} from "@as-one/core/src/gateway/types.js";
import type { ChainItem as RouterChainItem } from "@as-one/core/src/router/types.js";
import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { getConnector } from "@as-one/core/src/connectors/index.js";
import { classify_openai_error } from "@as-one/core/src/connectors/openai-compat.js";
import { anthropicMessagesUrl } from "@as-one/core/src/connectors/anthropic.js";
import { CONNECTOR_KIND_TO_GATEWAY, toGatewayError } from "./gateway-upstream-errors.js";

export interface Peer {
  url: string;
  headers: Record<string, string>;
  connector: import("@as-one/core/src/connectors/index.js").AuthConnector | undefined;
  /** 连接器附加字段(raw 里的 region/身份字段 + api_key/base_url 快照)。 */
  creds: Record<string, unknown>;
}

/**
 * 等待既有 Promise,但允許呼叫端 abort 時立即放棄等待。
 *
 * vault/connector API 沒有 AbortSignal 參數,底層工作可能繼續;這裡只保證
 * 網關請求不必等它完成,從而能及時走 clientGone 收尾並釋放租約。
 */
function waitAbortable<T>(promise: Promise<T>, signal?: AbortSignal): Promise<T> {
  if (!signal) return promise;
  if (signal.aborted) {
    // 原始调用已发起,即使现在不再等待也要消费其迟到拒绝,避免 unhandled rejection。
    void promise.catch(() => {});
    return Promise.reject(new DOMException("Aborted", "AbortError"));
  }
  return new Promise<T>((resolve, reject) => {
    const onAbort = () => {
      cleanup();
      reject(new DOMException("Aborted", "AbortError"));
    };
    const cleanup = () => signal.removeEventListener("abort", onAbort);
    signal.addEventListener("abort", onAbort, { once: true });
    promise.then(
      (value) => {
        cleanup();
        resolve(value);
      },
      (error: unknown) => {
        cleanup();
        reject(error);
      },
    );
  });
}

/**
 * 连接器附加字段:凭据 raw 里的区域 / 身份字段。
 *
 * ⚠️ **不能拿 provider id 当 region**(曾经的 bug):trae 的
 * `resolve_api_base` / workbuddy 的 `normalize_region` 需要真正的区域值
 * (`trae`: cn/ai;`workbuddy`: cn/global),provider id("trae"/"workbuddy")
 * 不在别名表里 → 归一回退默认区域 → CN 账号被打到国际主机。
 *
 * 真实区域存在**凭据 raw_json.region**(discover 导入/自动发现时写入,
 * 与 `AccountContext.region` 同源)。provider 表没有 region 列
 * (schema.sql L97-102),所以只能从凭据侧取。
 *
 * 拿不到区域时传 `undefined` 而不是空串:连接器各自有
 * `detect_region_from_token` 兜底(workbuddy 的 JWT iss 判定),
 * 空串会把「未知」错写成「空区域」。
 */
export async function connectorExtra(
  vault: CredentialVault,
  provider: string,
  username: string,
  signal?: AbortSignal,
): Promise<Record<string, unknown>> {
  try {
    const cred = await waitAbortable(vault.get(provider, username), signal);
    const raw = (cred?.raw ?? {}) as Record<string, unknown>;
    const out: Record<string, unknown> = {};
    const region = raw["region"];
    if (typeof region === "string" && region.trim() !== "") out.region = region.trim();
    // 透传上游身份派生可覆盖的字段(extras:uid/domain/enterprise_id/
    // machine_id/device_id/api_base + user_id);连接器的 resolve_identity /
    // build_chat_headers 只在字段存在时使用,多传无害。trae 凭据 raw 用
    // user_id(计费/签到接口的 x-uid 需要它),workbuddy 用 uid,两者都透传。
    for (const key of ["uid", "user_id", "domain", "enterprise_id", "machine_id", "device_id", "api_base"]) {
      const v = raw[key];
      if (typeof v === "string" && v.trim() !== "") out[key] = v.trim();
    }
    // ⚠️ CodeArts 的 AK/SK 三元组**存在 raw_json 里**(`secret` 列只放 AK 一份,
    // SK 没有对应的列可放),所以必须在这里显式透传 —— 不透传的症状是连接器
    // 拿不到 secretKey,直接抛「凭据不完整：需要 accessKey + secretKey」。
    // 这三个字段只有 codearts 凭据会有,对其它渠道多传无害。
    for (const key of ["accessKey", "secretKey", "securityToken", "domainId"]) {
      const v = raw[key];
      if (typeof v === "string" && v.trim() !== "") out[key] = v.trim();
    }
    // AStudio 的 Cookie 三件套也在 raw_json（secret 只放模型 Bearer token）；探针
    // 要从 creds.extras 读到它，对其它渠道多传无害。cookie_token 是 Cookie 里的
    // SSO token，与 secret 列的 modelBearerToken 不是一回事；token 键是历史兜底。
    for (const key of ["ssoSessionId", "accountId", "cookie_token", "token"]) {
      const v = raw[key];
      if (typeof v === "string" && v.trim() !== "") out[key] = v.trim();
    }
    // STS 临时凭据的过期时刻(毫秒数,不是字符串 —— 单独判类型)。
    const expiresAtMs = raw["expiresAtMs"];
    if (typeof expiresAtMs === "number" && Number.isFinite(expiresAtMs)) out.expiresAtMs = expiresAtMs;
    // Anthropic Messages 渠道的方言开关(对象或 JSON 串;解析与白名单在连接器里)。
    // 只有 anthropic 渠道会带它,对其它渠道多传无害。
    if (raw["quirks"] !== undefined) out.quirks = raw["quirks"];
    return out;
  } catch {
    if (signal?.aborted) throw new DOMException("Aborted", "AbortError");
    // 读不到凭据 raw 不该让请求失败:连接器有 token 兜底判定。
    return {};
  }
}

export async function preparePeer(
  item: RouterChainItem,
  vault: CredentialVault,
  signal?: AbortSignal,
): Promise<Peer> {
  const ep = item.endpoint;
  const provider = ep.provider;
  const username = ep.credentialKey[1];
  const secret = await waitAbortable(vault.secret(provider, username), signal);
  const connector = getConnector(ep.protocol);
  const extra = await connectorExtra(vault, provider, username, signal);

  const protocol = ep.protocol;
  const baseUrl = (ep.baseUrl || "").trim().replace(/\/+$/, "");
  const creds: Record<string, unknown> = {
    apiKey: secret ?? undefined,
    username: secret == null ? username : undefined,
    base_url: baseUrl,
    ...extra,
  };

  let url: string;
  if (protocol === "anthropic") {
    // 自建 Anthropic Messages 渠道:base 写到 `/v1` 或只写 host,两种都收。
    //
    // ⚠️ base_url 为空时**当场报清楚** —— 否则 fetch 会抛
    // `Failed to parse URL from /v1/messages`(没有 host),看起来像代码 bug。
    url = anthropicMessagesUrl(baseUrl);
    if (url === "") {
      throw new UpstreamError(UpstreamErrorKind.BadRequest, `[anthropic] provider ${provider} 未配置 base_url`, {
        statusCode: 500,
      });
    }
  } else if (protocol === "responses") {
    // 用户 2026-12-19 授权「兼容供应商 Responses API」：base_url 按既有约定
    // 填到 `/v1`，标准端点为 `{base}/responses`。若用户填了完整端点则不重复追加。
    // 只覆盖 URL；请求体/SSE 全走 core/wire 的 responses codec，与 astudio 同构。
    const suffix = "/responses";
    url = !baseUrl ? suffix : baseUrl.endsWith(suffix) ? baseUrl : `${baseUrl}${suffix}`;
  } else {
    // openai 兼容与未知协议:base_url 已含 /v1,直接拼 /chat/completions。
    // ⚠️ 2026-12-14:trae/minimax/codearts/sensenova/workbuddy/astudio 已全部插件化,
    // 其原生 URL 解析分支删除 —— 插件 loader 自己改写 URL(见各 plugin-builtin-*.ts)。
    url = `${baseUrl || ""}/chat/completions`;
  }

  let headers: Record<string, string> = {};
  let connectorRef = connector;

  // ⚠️ 2026-12-14:workbuddy 首用自检(code 11140 探针)随 workbuddy 插件化删除 ——
  // workbuddy 已走插件路径(createPluginFetch),不再经过 preparePeer 的原生分支;
  // 插件的 auth.loader/usage 钩子承担账号探测(见 src/plugin-builtin-workbuddy.ts)。
  if (connector) {
    try {
      const token = await waitAbortable(Promise.resolve().then(() => connector.getToken(creds as never)), signal);
      headers = connector.decorateRequest({ headers: {} }, token, creds as never).headers ?? {};
    } catch (err) {
      // getToken 失败:把连接器错误翻成网关 UpstreamError(认证类),不外泄内部错误。
      throw toGatewayError(err);
    }
  } else {
    // 无连接器(未知协议):以 secret 直读为 Bearer,给一次机会。
    if (secret) headers.Authorization = `Bearer ${secret}`;
    connectorRef = undefined;
  }

  return { url, headers, connector: connectorRef, creds };
}

/** trae 端点 URL:base(显式 > extra.api_base > 区域默认)+ CHAT_PATH。 */
export async function classifyResponse(
  res: Response,
  connector: import("@as-one/core/src/connectors/index.js").AuthConnector | undefined,
): Promise<UpstreamError> {
  const text = await res.text();
  let body: unknown = text;
  let parsed = false;
  try {
    body = JSON.parse(text);
    parsed = true;
  } catch {
    /* 保持原始文本 */
  }
  const detail =
    typeof body === "object" && body !== null
      ? ((body as { error?: { message?: string } }).error?.message ??
        (body as { detail?: string }).detail ??
        text.slice(0, 200))
      : text.slice(0, 200);

  // 上游原件:客户端该看到的是这段原文,不是我们的转述(用户 m36329)。
  const raw = rawResponseOf(res, text, parsed ? body : undefined);

  // 优先走连接器分类(可区分 auth_challenge / pool_saturated 等)。
  // ⚠️ 响应头一并交给连接器:`Retry-After` 是「上游给的冷却时长」的
  // 另一个常见住处(OpenAI 走这里,clawbrain 走 body 的 retry_after) ——
  // 两个都不读,就只能永远按全局 15 分钟熔断。
  if (connector) {
    try {
      const ce = connector.classifyError(res.status, body, headerRecord(res.headers));
      const kind = CONNECTOR_KIND_TO_GATEWAY[ce.kind] ?? UpstreamErrorKind.Upstream;
      return new UpstreamError(kind, ce.message || detail, {
        statusCode: ce.httpStatus || res.status,
        retryAfter: ce.retryAfter,
        raw,
      });
    } catch {
      /* 分类器失败则回落 fromStatus */
    }
  }
  // 无连接器(或连接器分类抛错):通用 OpenAI 兼容分类,同样读 body + 响应头。
  const fallback = classify_openai_error(res.status, body, headerRecord(res.headers));
  const kind = CONNECTOR_KIND_TO_GATEWAY[fallback.kind] ?? UpstreamErrorKind.Upstream;
  return new UpstreamError(kind, fallback.message || detail, {
    statusCode: fallback.httpStatus || res.status,
    retryAfter: fallback.retryAfter,
    raw,
  });
}

/**
 * 上游错误响应 → {@link UpstreamRawResponse}(逐字透传用的原件)。
 *
 * 超长体按 {@link RAW_BODY_MAX} 截断 —— 真实的错误体是几百字节量级,留个上限
 * 只是不让异常上游把内存撑爆。
 */
export function rawResponseOf(
  res: Response,
  text: string,
  json: unknown | undefined,
): UpstreamRawResponse {
  const raw: UpstreamRawResponse = {
    text: text.length > RAW_BODY_MAX ? text.slice(0, RAW_BODY_MAX) : text,
    status: res.status,
  };
  if (json !== undefined) raw.json = json;
  const contentType = res.headers.get("content-type");
  if (contentType !== null && contentType !== "") raw.contentType = contentType;
  return raw;
}

/** fetch 的 Headers → 普通对象(连接器的 classifyError 只吃普通字典)。 */
export function headerRecord(headers: Headers): Record<string, string> {
  const out: Record<string, string> = {};
  headers.forEach((value, key) => {
    out[key] = value;
  });
  return out;
}
