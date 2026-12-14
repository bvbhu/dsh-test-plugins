/**
 * WorkBuddy 扫码登录(纯逻辑,零网络依赖)。
 *
 * ## 为什么要这条登录路(用户 2026-12-14 定案)
 *
 * 桌面端 App 换号 / 退出登录会**吊销已导入的会话**:从桌面 App 复制进 as-one
 * 的 token 与桌面端那个账号的**服务端会话**绑定,桌面端切换账号时客户端主动调
 * 登出端点吊销上一个账号的服务端会话,as-one 手里那份复制品随即作废(实测表现:
 * 业务路由 HTTP 401,刷新跳回业务 JSON `12153 session revoked`)。
 *
 * 参考实现(dingminhua/dsh-connect-workbuddy)的文档明写这就是上游机制、不是插件能
 * 修的,解法只有一条:**让 as-one 自己去登录一次,独立持有一份会话**。独立会话
 * 不与桌面端的当前账号绑定,所以桌面端之后怎么换号、退不退登录都不影响它。
 *
 * ## 上游协议(本机实测 2026-12-14/15,三条都验过)
 *
 * 1. `POST {base}/v2/plugin/auth/state?platform=workbuddy` → `data.state` +
 *    `data.authUrl`(实测三区域都 200:`www.codebuddy.cn`(CN)、
 *    `copilot.tencent.com`(CN 业务主机)、`www.workbuddy.ai`(国际))。
 * 2. 用户在浏览器打开 `authUrl`(已登录 Web 端的话就是一次确认;否则扫码/登录),
 *    as-one 轮询 `GET {base}/v2/plugin/auth/token?state=...`:未完成时实测回
 *    `{"code":11217,"msg":"login ing..."}`(HTTP 200),完成时 `code:0` + `data` 里
 *    的 accessToken / refreshToken / expiresIn / domain。
 * 3. 拿到 access token 后 `GET {base}/v2/plugin/account`(带 Bearer)拉账号资料
 *    (uid / nickname / uin / enterpriseId)。资料接口拿不到时从 access token 的
 *    JWT 载荷兜底读身份 —— 没身份就**拒绝入库**,否则所有账号会算成同一个 id 互相覆盖。
 *
 * ## 为什么 state 要绑 base 与区域
 *
 * state 是上游签发的 CSRF 绑定值:轮询端点只认**签发它的那台主机**上的 state。
 * 所以会话记下 base 与 region,轮询时先校验绑定、再发请求 —— 拿另一个区的 state
 * 去另一台主机轮询只会白打一次上游。同理,国际版有两个品牌域(workbuddy.ai /
 * codebuddy.ai),token 跨域会被拒,所以**必须在本插件发起登录前**就定下基址。
 *
 * ## 落库约定
 *
 * 本模块**不落盘**:会话只在进程内(重启即作废,用户重新扫一次即可);凭据由宿主
 * 半(src/plugin-login-host.ts)按既有 credential 表写入 —— AGENTS.md 硬约束「所有状态
 * 从 as-one.db 读写」,不新增第二真源文件(参考实现的 vault 目录形态不采纳)。
 */

/** 区域(与 core/connectors/workbuddy.ts 的 REGION_BASES 同一套键)。 */
export type WorkbuddyLoginRegion = "cn" | "global";

/** 上游插件 API 前缀(两个区域共用)。 */
export const WORKBUDDY_PLUGIN_API_PREFIX = "/v2/plugin";

/**
 * 一个登录活多久。过时必须重新发起 —— 上游 state 有有效期,本地也留足一次慢登录
 * 的余量(与其让用户对着永远转圈的二维码,不如明确说「超时,重来」)。
 */
export const WORKBUDDY_LOGIN_TIMEOUT_MS = 600_000;

/**
 * 登录基址:CN 单宿;国际版允许显式指定(两个品牌域各自签发,混用被网关拒)。
 *
 * 与参考实现 `oauthBillingBase` 同口径;CN 不给覆盖机会,因为业务主机只有一个
 * 注册主体,给个能改的口子只会让用户把 token 要到一个不被网关接受的主机上。
 */
export function workbuddyLoginBase(
  region: WorkbuddyLoginRegion,
  explicitBase?: string | null,
): string {
  if (region === "cn") return "https://www.codebuddy.cn";
  const trimmed = (explicitBase ?? "").trim();
  if (trimmed !== "") return trimmed.replace(/\/+$/, "");
  return "https://www.workbuddy.ai";
}

/** 一次登录的进度(JSON 安全:无函数字段)。 */
export interface WorkbuddyLoginSession {
  /** 本地会话 id(面板拿它轮询/取消)。 */
  loginId: string;
  region: WorkbuddyLoginRegion;
  /** state 签发自哪台主机 —— 轮询必须打同一台。 */
  base: string;
  state: string;
  /** 用户在浏览器打开的授权页。 */
  authUrl: string;
  /** 登录生死线(epoch 毫秒)。 */
  expiresAtMs: number;
  /** 已结束(成功或失败),之后的轮询走 {@link WorkbuddyLoginSession.result}。 */
  done: boolean;
  result?: WorkbuddyLoginSuccess;
  error?: string;
}

/** 登录成功后要交给宿主的凭据原材(宿主据此写 credential 表)。 */
export interface WorkbuddyLoginSuccess {
  accessToken: string;
  refreshToken: string;
  /** access token 到期(epoch 毫秒);0 = 上游没给。 */
  expiresAtMs: number;
  /** refresh token 到期(epoch 毫秒);上游没给就不带这个键。 */
  refreshExpiresAtMs?: number;
  /** 登录域(上游绑定,决定哪台网关接受这份凭据)。 */
  domain: string;
  /** 账号身份(credential.username 的种子,也是重登去重的依据)。 */
  uid: string;
  nickname?: string;
  uin?: string;
  enterpriseId?: string;
}

/** 一次轮询的结论:`done:false` = 用户还没扫完,继续等。 */
export type WorkbuddyLoginPollResult =
  | { done: false }
  | { done: true; account: WorkbuddyLoginSuccess }
  | { done: true; error: string };

/* ------------------------------------------------------------------ */
/* 纯解析(便于单测,零网络)                                           */
/* ------------------------------------------------------------------ */

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

/** 上游信封的 `data` 对象;不是对象一律当空。 */
export function envelopeDataOf(document: unknown): Record<string, unknown> {
  if (!isRecord(document)) return {};
  const data = document["data"];
  return isRecord(data) ? data : {};
}

/**
 * 取第一个非空字符串(数字也认 —— 上游的 uid/uin 有时是 number)。
 *
 * 双拼写容错(camelCase / snake_case)沿用参考实现:同一字段在不同区域的主机上
 * 拼法不一致,只认一种会在某个区静默拿空。
 */
export function firstStringOf(source: Record<string, unknown>, keys: readonly string[]): string {
  for (const key of keys) {
    const value = source[key];
    if (typeof value === "string" && value.trim() !== "") return value.trim();
    if (typeof value === "number" && Number.isFinite(value)) return String(value);
  }
  return "";
}

/** 同 {@link firstStringOf},空值返回 undefined(便于省略键)。 */
export function optionalStringOf(
  source: Record<string, unknown>,
  keys: readonly string[],
): string | undefined {
  const value = firstStringOf(source, keys);
  return value === "" ? undefined : value;
}

/**
 * 到期时间:绝对时刻(秒/毫秒)或相对 TTL(秒),两种都收。
 *
 * 为什么不能只认一种:CN 的应答历来给 `expiresIn`(相对秒),而桌面端 auth 文件给
 * `tokenExpiresAt`(绝对毫秒);按 TTL 去比绝对时刻会算出天文数字,反之会立刻判过期。
 */
export function expiryMsOf(
  source: Record<string, unknown>,
  absoluteKeys: readonly string[],
  ttlKeys: readonly string[],
  nowMs: number = Date.now(),
): number | undefined {
  for (const key of absoluteKeys) {
    const raw = source[key];
    const value =
      typeof raw === "number" ? raw : typeof raw === "string" && raw.trim() !== "" ? Number(raw) : NaN;
    if (Number.isFinite(value) && value > 0) {
      return value > 1e12 ? value : value * 1000;
    }
  }
  for (const key of ttlKeys) {
    const raw = source[key];
    const value = typeof raw === "number" ? raw : NaN;
    if (Number.isFinite(value) && value > 0) return nowMs + value * 1000;
  }
  return undefined;
}

/** 上游签发 state 的应答解析:`{state, authUrl}`;取不到 state 时给 null。 */
export function parseStateResponse(document: unknown): { state: string; authUrl: string } | null {
  const data = envelopeDataOf(document);
  const state = firstStringOf(data, ["state", "State"]);
  if (state === "") return null;
  const authUrl = firstStringOf(data, ["authUrl", "auth_url", "url", "Url"]);
  return { state, authUrl };
}

/**
 * 轮询应答解析(一次 GET)。
 *
 * 判据只看 `code === 0` 且有 accessToken:未完成时上游回业务码(实测 11217
 * "login ing..."),而**传输抖动与 5xx 都不改变登录状态** —— 用户可能还在扫,
 * 用会话生死线兜底即可,不能因为一次网络抖动就把二维码判死。
 */
export function parseTokenResponse(
  document: unknown,
  nowMs: number = Date.now(),
): { accessToken: string; data: Record<string, unknown> } | null {
  if (!isRecord(document)) return null;
  const code = typeof document["code"] === "number" ? document["code"] : -1;
  if (code !== 0 && code !== 200) return null;
  const data = envelopeDataOf(document);
  const accessToken = firstStringOf(data, ["accessToken", "access_token", "AccessToken"]);
  if (accessToken === "") return null;
  return { accessToken, data };
}

/**
 * access token 的 JWT 载荷 → 身份字段(仅在没有资料接口时兜底用)。
 *
 * ⚠️ 这**不是**鉴权:token 已被上游 `/auth/token` 接受,载荷里每个字节都可被上游
 * 控制;这里只把非空字符串当**展示名与账号 id 种子**,绝不当权限。解析不出来就返回空。
 */
export function jwtIdentityOf(token: string): {
  sub: string;
  nickname: string;
  uin: string;
  preferredUsername: string;
} {
  const empty = { sub: "", nickname: "", uin: "", preferredUsername: "" };
  if (typeof token !== "string") return empty;
  const parts = token.split(".");
  if (parts.length < 2) return empty;
  let payload: unknown;
  try {
    payload = JSON.parse(Buffer.from(parts[1] ?? "", "base64url").toString("utf8"));
  } catch {
    return empty;
  }
  if (!isRecord(payload)) return empty;
  return {
    sub: firstStringOf(payload, ["sub", "Sub"]),
    nickname: firstStringOf(payload, ["nickname", "NickName"]),
    uin: firstStringOf(payload, ["uin", "Uin"]),
    preferredUsername: firstStringOf(payload, ["preferred_username", "preferredUsername"]),
  };
}

/**
 * 组装登录成功值(纯函数:资料 + token 应答 → 宿主可落库的凭据原材)。
 *
 * 身份优先级(与参考实现 collectAccount 同口径,2026-12-14 定案):
 *   ① 资料接口的 `uid` / `userId`
 *   ② access token 的 JWT `sub`
 * 两者都没有 → **抛错拒绝入库**。原因很实在:`credential(provider, username)` 的
 * username 由身份派生,空身份会让每个账号都算成同一个 id,后登的覆盖先登的 ——
 * 这正是参考实现 issue #267/#268/#269 的症状。说不清是谁的账号,就不该存。
 *
 * 展示名优先级:资料 nickname → JWT nickname → `preferred_username`(登录名,通常是手机号)。
 * 宁可用手机号也不用「未命名账号」:前者是真身份,后者等于什么都没说。
 */
export function buildLoginSuccess(
  tokenData: Record<string, unknown>,
  accessToken: string,
  profile: Record<string, unknown>,
  nowMs: number = Date.now(),
): WorkbuddyLoginSuccess {
  const jwt = jwtIdentityOf(accessToken);
  const uid = firstStringOf(profile, ["uid", "Uid", "userId", "UserID"]) || jwt.sub;
  if (uid === "") {
    throw new Error(
      "无法识别这个账号:上游没有返回账号资料,登录令牌里也没有可用的身份信息。" +
        "通常是上游资料接口临时异常,请稍后重新登录;若一直如此,说明这种登录方式不再提供身份信息。",
    );
  }
  const nickname =
    optionalStringOf(profile, ["nickname", "NickName", "ScreenName"]) ??
    optionalStringOf(jwt, ["nickname"]) ??
    optionalStringOf(jwt, ["preferredUsername"]);
  const uin = optionalStringOf(profile, ["uin", "Uin"]) ?? optionalStringOf(jwt, ["uin"]);
  const enterpriseId = optionalStringOf(profile, ["enterpriseId", "EnterpriseId"]);
  const refreshToken = firstStringOf(tokenData, ["refreshToken", "refresh_token", "RefreshToken"]);
  const expiresAtMs =
    expiryMsOf(tokenData, ["expiresAt", "expires_at"], ["expiresIn", "expires_in"], nowMs) ?? 0;
  const refreshExpiresAtMs = expiryMsOf(
    tokenData,
    ["refreshExpiresAt", "refresh_expires_at"],
    ["refreshExpiresIn", "refresh_expires_in"],
    nowMs,
  );
  // token 自己带的 domain 优先(它决定哪台网关接受这份凭据);资料回显只作兜底。
  const domain =
    firstStringOf(tokenData, ["domain", "Domain"]) || firstStringOf(profile, ["domain", "Domain"]);
  return {
    accessToken,
    refreshToken,
    expiresAtMs,
    ...(refreshExpiresAtMs === undefined ? {} : { refreshExpiresAtMs }),
    domain,
    uid,
    ...(nickname === undefined ? {} : { nickname }),
    ...(uin === undefined ? {} : { uin }),
    ...(enterpriseId === undefined ? {} : { enterpriseId }),
  };
}

/* ------------------------------------------------------------------ */
/* 会话管理(进程内;零 IO,网络由调用方注入 fetch)                     */
/* ------------------------------------------------------------------ */

/** 依赖注入(测试用假 fetch,生产走全局 fetch)。 */
export interface WorkbuddyLoginDeps {
  fetchImpl?: typeof fetch;
  /** 时钟(测试注入)。 */
  now?: () => number;
  /** 会话 id 生成(测试注入稳定值)。 */
  newId?: () => string;
  /** 单次 HTTP 超时。 */
  requestTimeoutMs?: number;
}

const sessions = new Map<string, WorkbuddyLoginSession>();
let idCounter = 0;

/** 清空会话(测试用)。 */
export function resetWorkbuddyLoginsForTest(): void {
  sessions.clear();
  idCounter = 0;
}

/** 当前活着的会话数(诊断用)。 */
export function workbuddyLoginCount(): number {
  return sessions.size;
}

function defaultLoginId(): string {
  idCounter += 1;
  return `wb-login-${Date.now().toString(36)}-${idCounter}-${Math.random().toString(36).slice(2, 8)}`;
}

async function readJson(response: Response): Promise<Record<string, unknown> | undefined> {
  try {
    const text = await response.text();
    const parsed: unknown = JSON.parse(text);
    return isRecord(parsed) ? parsed : undefined;
  } catch {
    return undefined;
  }
}

function messageOf(error: unknown): string {
  return error instanceof Error ? error.message : String(error);
}

/**
 * 发起一次登录:向上游要一个 state,返回用户要打开的授权页。
 *
 * 不抛错:上游拒绝也要变成返回值的 `error` —— 面板要把原因画在卡片里,
 * 而不是让整张渠道页 500。
 */
export async function startWorkbuddyLogin(
  region: WorkbuddyLoginRegion,
  deps: WorkbuddyLoginDeps = {},
): Promise<{ loginId: string; authUrl: string; expiresInMs: number } | { error: string }> {
  const now = deps.now ?? Date.now;
  const doFetch = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.requestTimeoutMs ?? 30_000;
  const base = workbuddyLoginBase(region);
  const url = `${base}${WORKBUDDY_PLUGIN_API_PREFIX}/auth/state?platform=workbuddy`;
  let response: Response;
  try {
    response = await doFetch(url, {
      method: "POST",
      headers: { "Content-Type": "application/json", Accept: "application/json" },
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    return { error: `连不上 ${base} 发起登录:${messageOf(err)}` };
  }
  const document = await readJson(response);
  if (document === undefined) {
    return { error: `登录服务返回了非 JSON 应答(HTTP ${response.status})` };
  }
  const parsed = parseStateResponse(document);
  if (parsed === null) {
    return { error: `登录服务没有签发 state(HTTP ${response.status})` };
  }
  // 上游没给 authUrl 时按同一套约定拼:实测 CN 的形态就是 `/login?platform=workbuddy&state=…`。
  const authUrl =
    parsed.authUrl !== ""
      ? parsed.authUrl
      : `${base}/login?platform=workbuddy&state=${encodeURIComponent(parsed.state)}`;
  const loginId = (deps.newId ?? defaultLoginId)();
  sessions.set(loginId, {
    loginId,
    region,
    base,
    state: parsed.state,
    authUrl,
    expiresAtMs: now() + WORKBUDDY_LOGIN_TIMEOUT_MS,
    done: false,
  });
  return { loginId, authUrl, expiresInMs: WORKBUDDY_LOGIN_TIMEOUT_MS };
}

/** 会话的终态视图(轮询晚到、或已结束后再问,都从这里答)。 */
function terminalPollOf(session: WorkbuddyLoginSession): WorkbuddyLoginPollResult {
  if (session.result !== undefined) return { done: true, account: session.result };
  return { done: true, error: session.error ?? "登录结束了但没有结果" };
}

/**
 * 轮询一次登录结果。
 *
 * 顺序有讲究(与参考实现一致):先校验会话/区域/超时,再打网络 ——
 * 拿错的 id 或另一个区的会话不该产生任何上游请求。
 */
export async function pollWorkbuddyLogin(
  loginId: string,
  region?: WorkbuddyLoginRegion,
  deps: WorkbuddyLoginDeps = {},
): Promise<WorkbuddyLoginPollResult> {
  const now = deps.now ?? Date.now;
  const session = sessions.get(loginId);
  if (session === undefined) return { done: true, error: "登录会话不存在或已结束,请重新发起" };
  if (region !== undefined && session.region !== region) {
    return { done: true, error: "这个登录会话属于另一个区域,请在对应区域里继续" };
  }
  if (session.done) return terminalPollOf(session);
  if (now() > session.expiresAtMs) {
    session.done = true;
    session.error = "登录超时了,请重新发起";
    sessions.delete(loginId);
    return { done: true, error: session.error };
  }

  const doFetch = deps.fetchImpl ?? fetch;
  const timeoutMs = deps.requestTimeoutMs ?? 30_000;
  let response: Response;
  try {
    response = await doFetch(
      `${session.base}${WORKBUDDY_PLUGIN_API_PREFIX}/auth/token?state=${encodeURIComponent(session.state)}`,
      {
        method: "GET",
        headers: { Accept: "application/json" },
        signal: AbortSignal.timeout(timeoutMs),
      },
    );
  } catch {
    // 传输抖动不是「登录失败」:用户可能还在扫码,交给会话生死线兜底。
    return { done: false };
  }
  const document = await readJson(response);
  if (document === undefined) return { done: false };
  const token = parseTokenResponse(document, now());
  if (token === null) return { done: false };

  session.done = true;
  try {
    const profile = await fetchAccountProfile(session, token.accessToken, token.data, doFetch, timeoutMs);
    const account = buildLoginSuccess(token.data, token.accessToken, profile, now());
    session.result = account;
    sessions.delete(loginId);
    return { done: true, account };
  } catch (err) {
    session.error = messageOf(err);
    sessions.delete(loginId);
    return { done: true, error: session.error };
  }
}

/**
 * 拉账号资料:先 `/v2/plugin/account`,再回退旧端点 `/login/account`,都没有可用身份就返回空。
 *
 * ⚠️ 为什么资料失败不判登录失败:此刻 token 已经在手、已经能用了;资料只是展示名与
 * 账号 id 的来源(还有 JWT 兜底)。因为一次资料接口抖动把已经成功的登录作废,是最
 * 亏的一种失败。
 */
async function fetchAccountProfile(
  session: WorkbuddyLoginSession,
  accessToken: string,
  tokenData: Record<string, unknown>,
  doFetch: typeof fetch,
  timeoutMs: number,
): Promise<Record<string, unknown>> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${accessToken}`,
    Accept: "application/json",
  };
  const domain = firstStringOf(tokenData, ["domain", "Domain"]);
  if (domain !== "") headers["X-Domain"] = domain;
  for (const path of [`${WORKBUDDY_PLUGIN_API_PREFIX}/account`, `${WORKBUDDY_PLUGIN_API_PREFIX}/login/account`]) {
    try {
      const response = await doFetch(`${session.base}${path}`, {
        method: "GET",
        headers,
        signal: AbortSignal.timeout(timeoutMs),
      });
      const document = await readJson(response);
      if (document === undefined) continue;
      const candidate = envelopeDataOf(document);
      // 没有 uid 的「资料」不能当资料:上游对匿名/错凭据会回一个 data 空的信封,
      // 照收会让所有账号算出同一个 id。
      if (firstStringOf(candidate, ["uid", "Uid", "userId", "UserID"]) !== "") return candidate;
    } catch {
      /* 资料是展示信息,抖动换下一条路 */
    }
  }
  return {};
}

/** 取消一次登录(用户关弹窗 / 换区域):置终态并移除会话。 */
export function cancelWorkbuddyLogin(loginId: string): { ok: boolean; error?: string } {
  const session = sessions.get(loginId);
  if (session === undefined) return { ok: false, error: "登录会话不存在或已结束" };
  session.done = true;
  session.error = "已取消";
  sessions.delete(loginId);
  return { ok: true };
}
