/**
 * 渠道签到能力。
 *
 * 支持渠道：
 *   - trae      国内版(区域 cn),Authorization 为 `Cloud-IDE-JWT {token}`
 *   - workbuddy 国内版(domain=codebuddy.cn 等),Authorization 为 `Bearer {token}`
 *
 * 三条红线：
 *   1. trae 的 Authorization 是 `Cloud-IDE-JWT {token}`,不是 Bearer;
 *   2. HTTP 200 + 非 0 业务 code = 业务拒绝,不算成功
 *      (trae: 9004 = 缺 x-device-id;9095 = 本设备今日已签);
 *   3. claim 必须先 status 短路;confirm=false 时零写请求,confirm=true 才 POST 领取。
 *
 * 刻意差异(均在本文件顶部注释声明,供后续对账)：
 *   - trae 设备号**只认登录时确定的设备号**(2026-12-20 用户定案:移除按 token
 *     派生机制)。缺设备号时明确抛 CheckinCredentialError(提示重新登录/导入
 *     客户端登录态),不静默派生;
 *   - 网络级失败(fetch 拒绝/超时/应答流中断)统一包装为 CheckinError
 *     (既有实现会原样冒泡成 500;按"As One 不伪造成功、失败要带原因"的约定包装)。
 */

import { TRAE_DEVICE_BRAND, TRAE_IDE_VERSION, TRAE_OS_VERSION } from "./trae-login.js";

// ---------------------------------------------------------------------------
// 错误类型
// ---------------------------------------------------------------------------

export class CheckinError extends Error {
  readonly kind: string = "checkin";
  constructor(message: string) {
    super(message);
    this.name = "CheckinError";
  }
}

/** 区域限制(国际版无签到)。确定性本地门禁,不会发任何请求。 */
export class CheckinRegionError extends CheckinError {
  readonly kind = "region";
  constructor(message: string) {
    super(message);
    this.name = "CheckinRegionError";
  }
}

/** 凭据缺失/形态不对。确定性本地门禁,不会发任何请求。 */
export class CheckinCredentialError extends CheckinError {
  readonly kind = "credential";
  constructor(message: string) {
    super(message);
    this.name = "CheckinCredentialError";
  }
}

/** workbuddy 计费端点的非 2xx 应答(状态/业务码/原文都留在对象上)。 */
export class WbHttpCheckinError extends CheckinError {
  readonly kind = "wb_http";
  constructor(
    message: string,
    readonly httpStatus: number,
    readonly upstreamCode: number | null,
    readonly upstreamMessage: string,
  ) {
    super(message);
    this.name = "WbHttpCheckinError";
  }
}

// ---------------------------------------------------------------------------
// 支持渠道
// ---------------------------------------------------------------------------

/**
 * 支持渠道（2026-11-16 补入 `codearts`：B 族 AK/SK 实测可完整走通
 * delivery → claim → confirm 三步，见 `codearts-ide.ts`）。
 */
export const CHECKIN_PROVIDERS = ["trae", "workbuddy", "minimax", "codearts", "astudio"] as const;

export function checkinSupported(provider?: string | null): boolean {
  return typeof provider === "string" && (CHECKIN_PROVIDERS as readonly string[]).includes(provider);
}

// ---------------------------------------------------------------------------
// trae
// ---------------------------------------------------------------------------

export const TRAE_PAY_BASE_CN = "https://api.trae.cn";
export const TRAE_CHECKIN_STATUS_PATH = "/trae/api/v2/ug/checkin_credits/status";
export const TRAE_CHECKIN_CLAIM_PATH = "/trae/api/v2/ug/checkin_credits/claim";
export const TRAE_CODE_NO_DEVICE = 9004;
export const TRAE_CODE_DEVICE_ALREADY = 9095;
/**
 * 上游高峰限流:签到池被同时涌入的用户占满。
 *
 * ⚠️ 这**不是**账号问题(2026-11-09 实测):同一个账号在非高峰时立刻签成功,
 * 高峰时连重试 3 次都回 9074。文案必须说清「稍后重试即可」,否则用户会以为
 * 签到坏了、甚至怀疑账号被封。
 */
export const TRAE_CODE_CROWDED = 9074;
/**
 * 上游判「认证失败/登录已失效」的业务码。
 *
 * ⚠️ 实测(2026-11-22):上游**不用 401**,而是 `HTTP 200` +
 * `{"checked_in":false,"code":1001,"enable":false,"message":"We're sorry,
 * but we are not able to authenticate you. …"}`。只按 HTTP 状态分类就会把
 * 「登录已失效」当成「签到未启用」,面板再压成「该渠道今日无签到活动」——
 * 用户会以为上游取消活动,而真因是凭证过期。
 */
export const TRAE_CODE_AUTH_FAILED = 1001;

/**
 * 上游拒发签到的**账号级拒绝**(2026-12-10 实测)。
 *
 * ⚠️ 与 1001 的区别(实测证据,不要合并成一句「登录已失效」):
 * - 同一个令牌打额度接口 `/trae/api/v2/pay/web_user_ent_usage` **正常**返回
 *   剩余/上限(实测 2767/3500),打签到 `/ug/checkin_credits/status` 却回
 *   `200 + code 4014 + "not able to authenticate you"`;
 * - 换成额度探针那套 `build_headers`(带 x-machine-id / x-request-id)重试,
 *   **结果一字不差**——所以不是请求头/设备号缺陷,而是上游按账号/资格拒绝;
 * - 同一账号的模型目录同时从 34 条塌到 4 条,说明是**可用面收窄**,不是令牌过期。
 *
 * 因此话术必须让用户「别去重登、先换号或找官方确认」。上游 issue(12-09)也只写
 * 「4014 语义未定」,故本文件只按**账号级拒绝**记录,不臆测封号。
 */
export const TRAE_CODE_CHECKIN_REFUSED = 4014;

/** 判定「认证失败」的文案线索(码优先;文案兜底,兼容上游改文案)。 */
const TRAE_AUTH_HINTS = [
  "not able to authenticate",
  "unable to authenticate",
  "authenticate you",
  "unauthorized",
  "登录失效",
  "重新登录",
] as const;

/** 上游这次 status 应答是不是「认证失败」而不是「未启用签到」。 */
export function isTraeAuthFailure(code: number | null, message: string): boolean {
  if (code === TRAE_CODE_AUTH_FAILED) return true;
  const m = (message ?? "").toLowerCase();
  return TRAE_AUTH_HINTS.some((h) => m.includes(h.toLowerCase()));
}

export const TRAE_CHECKIN_TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// 瞬时失败重试(trae 签到高峰)
// ---------------------------------------------------------------------------

/**
 * trae 签到在**每日重置的那一小段时间**里,上游会按并发量直接拒发:
 * 实测(2026-10-21 00:xx)claim 返回 HTTP 200 + 非 0 code,message =
 * 「当前参与用户太多,请稍后再试」。这不是凭据问题也不是重复签到,
 * 重试几次就能领到 —— 但**每次请求都是真实写请求**,所以只认「拥挤」类
 * 文案,绝不把确定性拒绝(9004 缺设备号 / 9095 本设备已签)也拿去重试。
 */
const TRAE_RETRYABLE_HINTS = [
  "参与用户太多",
  "稍后再试",
  "请稍后",
  "系统繁忙",
  "服务繁忙",
  "请求过于频繁",
  "too many",
  "try again",
  "later",
  "busy",
] as const;

/** 明确**不重试**的业务码:确定性拒绝,重试多少次都是同一个结果。 */
const TRAE_NON_RETRYABLE_CODES = new Set<number>([TRAE_CODE_NO_DEVICE, TRAE_CODE_DEVICE_ALREADY]);

/** 网络/HTTP 层的瞬时失败(超时 / 连接中断 / 429 / 5xx);4xx(非 429)不重试。 */
const TRANSIENT_ERROR_HINTS = [
  "超时",
  "timeout",
  "连接",
  "connection",
  "econnreset",
  "socket",
  "http 429",
  "http 500",
  "http 502",
  "http 503",
  "http 504",
] as const;

/** 上游「稍后再试」类业务拒绝:可重试。 */
export function isRetryableCheckinFailure(message: string, code?: number | null): boolean {
  if (typeof code === "number" && Number.isFinite(code) && TRAE_NON_RETRYABLE_CODES.has(code)) {
    return false;
  }
  const m = (message ?? "").toLowerCase();
  if (m === "") return false;
  return TRAE_RETRYABLE_HINTS.some((h) => m.includes(h.toLowerCase()));
}

/** 网络/HTTP 层的瞬时失败:可重试。 */
export function isTransientCheckinError(err: unknown): boolean {
  const m = err instanceof Error ? err.message.toLowerCase() : String(err).toLowerCase();
  return TRANSIENT_ERROR_HINTS.some((h) => m.includes(h));
}

/** 重试策略(attempts = 含首次的总尝试次数)。 */
export interface CheckinRetryPolicy {
  attempts?: number;
  baseDelayMs?: number;
  maxDelayMs?: number;
  jitterRatio?: number;
  /** 注入用 sleep(测试替身);缺省真实 setTimeout。 */
  sleepFn?: (ms: number) => Promise<void>;
}

/**
 * trae 签到的重试策略(attempts = 含首次的总尝试次数)。
 *
 * ⚠️ **2026-11-10 收紧**(实测结论):`9074「当前参与用户太多」`是上游对
 * **高频请求**的限流反应,不是真的排队 —— 实测连续 12 次 claim 全 9074,
 * 停下来等 45 秒后**一次就成功**。
 *
 * 所以「短间隔猛重试」是**帮倒忙**:4 次 × 1.2s 起步会把限流窗口一直续着。
 * 改成「少打、等久」:
 * - `attempts: 2`(首次 + 1 次重试)—— 2 次拿不到就交给用户稍后再点;
 * - `baseDelayMs: 5000` —— 起步就等 5 秒,让上一次的限流反应先过去;
 * - `maxDelayMs: 20000` —— 上限放宽,不至于在限流里硬撞。
 */
export const DEFAULT_CHECKIN_RETRY = {
  attempts: 2,
  baseDelayMs: 5000,
  maxDelayMs: 20000,
  jitterRatio: 0.3,
} as const;

/** 第 n 次重试的退避毫秒(指数 + 抖动,封顶)。 */
export function checkinBackoffMs(attempt: number, p: CheckinRetryPolicy = {}): number {
  const base = p.baseDelayMs ?? DEFAULT_CHECKIN_RETRY.baseDelayMs;
  const max = p.maxDelayMs ?? DEFAULT_CHECKIN_RETRY.maxDelayMs;
  const ratio = p.jitterRatio ?? DEFAULT_CHECKIN_RETRY.jitterRatio;
  const step = Math.max(0, attempt);
  const raw = Math.min(max, base * Math.pow(2, step));
  return Math.round(Math.min(max, raw + raw * ratio * Math.random()));
}

async function defaultSleep(ms: number): Promise<void> {
  await new Promise((r) => setTimeout(r, ms));
}

export interface TraeCheckinAccount {
  /** 该账号在凭据列表中的序号(与 ChannelAccount.index 同源)。 */
  index: number;
  username: string;
  token: string;
  /** 区域(小写);设置且 != "cn" 时直接区域拒绝。 */
  region?: string | null;
  /** 客户端设备标识(登录时确定);缺省时由 extra.device_id 兜底,两处都缺则报错。 */
  device_id?: string | null;
  /** 凭据原始字段(device_id/machine_id/device_brand 等,登录或导入时持久化)。 */
  extra?: Record<string, unknown>;
}

/** 签到设备指纹头(优先取凭据 raw 持久化值,缺省用登录侧常量)。 */
export interface TraeCheckinDeviceHeaders {
  device_id?: string | null;
  machine_id?: string | null;
  device_brand?: string | null;
  os_version?: string | null;
  app_version?: string | null;
  user_region?: string | null;
}

/**
 * trae 签到请求头:用 `Cloud-IDE-JWT`,不是 Bearer。
 *
 * 设备指纹头(参考 traework UgHeaders:签到/积分接口校验,缺任一环节会以 9074 拒绝):
 * - `x-device-id` / `x-machine-id`:登录时确定的设备号;
 * - `x-device-brand` / `x-device-type` / `x-os-version` / `x-app-version` / `X-User-Region`:
 *   值优先取凭据 raw 的持久化字段,缺省用登录侧常量。
 */
export function traeCheckinHeaders(
  token: string,
  device_id?: string | null,
  device?: TraeCheckinDeviceHeaders,
): Record<string, string> {
  const pick = (value: string | null | undefined, fallback: string): string =>
    typeof value === "string" && value.trim() !== "" ? value.trim() : fallback;
  const deviceId = pick(device_id ?? device?.device_id, "");
  const headers: Record<string, string> = {
    Authorization: `Cloud-IDE-JWT ${token}`,
    "Content-Type": "application/json",
    "User-Agent": "Mozilla/5.0",
    Origin: "https://www.trae.cn",
    Referer: "https://www.trae.cn/",
    "X-User-Region": pick(device?.user_region, "CN"),
    "x-device-brand": pick(device?.device_brand, TRAE_DEVICE_BRAND),
    "x-device-type": "windows",
    "x-os-version": pick(device?.os_version, TRAE_OS_VERSION),
    "x-app-version": pick(device?.app_version, TRAE_IDE_VERSION),
  };
  // 缺设备号时**不发**对应头(缺失 ≠ 空串;只在校验通过后才发)。
  if (deviceId.length > 0) {
    headers["x-device-id"] = deviceId;
  }
  const machineId = pick(device?.machine_id, "");
  if (machineId.length > 0) {
    headers["x-machine-id"] = machineId;
  }
  return headers;
}

function isNumber(v: unknown): v is number {
  return typeof v === "number" && !Number.isNaN(v);
}

export interface TraeStatus {
  checked_in: boolean;
  credits: number;
  enable: boolean;
  did_checked_in: boolean;
  extra_credits: number | null;
  code: number | null;
  message: string;
}

/** trae status 应答是**扁平**结构(checked_in/credits/code 在顶层,无 data 包裹)。 */
export function parseTraeStatus(payload: unknown): TraeStatus {
  if (typeof payload !== "object" || payload === null) {
    return {
      checked_in: false,
      credits: 0,
      enable: true,
      did_checked_in: false,
      extra_credits: null,
      code: null,
      message: "",
    };
  }
  const p = payload as Record<string, unknown>;
  return {
    checked_in: p["checked_in"] === true,
    credits: isNumber(p["credits"]) ? p["credits"] : 0,
    enable: p["enable"] !== false,
    did_checked_in: p["did_checked_in"] === true,
    extra_credits: isNumber(p["extra_credits"]) && p["extra_credits"] > 0 ? p["extra_credits"] : null,
    code: isNumber(p["code"]) ? p["code"] : null,
    message: typeof p["message"] === "string" ? p["message"] : "",
  };
}

export interface TraeClaimParsed {
  claimed: boolean;
  code: number;
  message: string;
}

export function parseTraeClaim(payload: unknown): TraeClaimParsed {
  if (typeof payload !== "object" || payload === null) {
    return { claimed: false, code: -1, message: "claim 应答不是 JSON 对象" };
  }
  const p = payload as Record<string, unknown>;
  const code = isNumber(p["code"]) ? p["code"] : -1;
  return {
    claimed: code === 0,
    code,
    message: typeof p["message"] === "string" ? p["message"].slice(0, 200) : "",
  };
}

// ---------------------------------------------------------------------------
// 通用 POST(带注入 fetch 与超时;网络失败包装为 CheckinError)
// ---------------------------------------------------------------------------

export interface CheckinHttpOptions {
  /** 签到计费端点基址;缺省随渠道取国内版默认值。 */
  baseUrl?: string;
  /** 注入用 fetch(测试替身);缺省 globalThis.fetch。 */
  fetchFn?: typeof fetch;
  /** 超时毫秒;渠道缺省 trae 15s / workbuddy 30s。 */
  timeoutMs?: number;
}

interface RawResponse {
  status: number;
  text: string;
}

async function rawPost(
  fetchFn: typeof fetch,
  url: string,
  headers: Record<string, string>,
  timeoutMs: number,
): Promise<RawResponse> {
  let resp: Response;
  try {
    resp = await fetchFn(url, {
      method: "POST",
      headers,
      body: "{}",
      signal: AbortSignal.timeout(timeoutMs),
    });
  } catch (err) {
    if (err instanceof Error && err.name === "TimeoutError") {
      throw new CheckinError(`签到请求超时(${timeoutMs}ms)`);
    }
    throw new CheckinError(`签到请求失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  let text: string;
  try {
    text = await resp.text();
  } catch (err) {
    throw new CheckinError(`签到应答读取失败: ${err instanceof Error ? err.message : String(err)}`);
  }
  return { status: resp.status, text };
}

// ---------------------------------------------------------------------------
// trae 签到
// ---------------------------------------------------------------------------

/** 区域门禁:区域已设置且 != "cn" → 直接拒绝,零请求。 */
export function requireCNCheckinAccount(account: { region?: string | null }, action = "签到"): void {
  const region = (account.region ?? "").toString().trim().toLowerCase();
  if (region && region !== "cn") {
    throw new CheckinRegionError(
      `${action}:国际版(区域 ${region})没有签到功能 —— 国际版是订阅制,额度走 payStatus 接口。`,
    );
  }
}

/**
 * trae 签到用 device_id:**只认登录时确定的设备号**(2026-12-20 用户定案)。
 *
 * ## 历史(不要重蹈覆辙)
 *
 * - 2026-11-09 曾改成「一律按 token 派生」绕过同机多账号 9095,被 2026-11-10
 *   实测推翻:派生指纹 → 9074(误导性「人多」),真机指纹 → 9095(准确)。
 * - 2026-12-16 又加过「本机号+账号」派生 16 位数字的签到开关(默认关)。
 * - 2026-12-20 用户定案**移除全部派生**:设备号在登录时确定,一条账号一份设备
 *   身份;缺设备号时明确报错提示重新登录/导入客户端登录态,不静默派生。
 *
 * ## 顺序
 *
 * 1. `account.extra.device_id`(凭据 raw 里持久化的设备号,客户端导入或独立授权);
 * 2. `account.device_id`(调用方显式给的);
 * 3. 两处都没有 → 抛 {@link CheckinCredentialError}(不发任何请求)。
 */
export function resolveTraeDevice(account: TraeCheckinAccount): string {
  const fromExtra = account.extra?.["device_id"];
  if (typeof fromExtra === "string" && fromExtra.trim() !== "") return fromExtra.trim();
  const explicit = account.device_id;
  if (typeof explicit === "string" && explicit.trim() !== "") return explicit.trim();
  throw new CheckinCredentialError(
    "trae 凭据缺少设备号,请重新登录(独立发起授权)或导入客户端登录态后再签到(不再按 token 派生设备号)",
  );
}

/** 从凭据 raw/account 取签到设备指纹头(登录/导入时持久化的字段优先)。 */
export function traeCheckinDeviceOf(account: TraeCheckinAccount, deviceId?: string): TraeCheckinDeviceHeaders {
  const raw = account.extra ?? {};
  const str = (key: string): string | undefined => {
    const v = raw[key];
    return typeof v === "string" && v.trim() !== "" ? v.trim() : undefined;
  };
  return {
    device_id: deviceId ?? str("device_id") ?? account.device_id ?? undefined,
    machine_id: str("machine_id"),
    device_brand: str("device_brand"),
    os_version: str("os_version"),
    app_version: str("app_version"),
    user_region: str("user_region"),
  };
}

export type TraeCheckinOptions = CheckinHttpOptions;

export async function traeCheckinStatus(account: TraeCheckinAccount, opts: TraeCheckinOptions = {}): Promise<TraeStatus> {
  requireCNCheckinAccount(account, "签到状态");
  const deviceId = resolveTraeDevice(account);
  const base = (opts.baseUrl ?? TRAE_PAY_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${TRAE_CHECKIN_STATUS_PATH}`;
  const r = await rawPost(
    opts.fetchFn ?? fetch,
    url,
    traeCheckinHeaders(account.token, deviceId, traeCheckinDeviceOf(account, deviceId)),
    opts.timeoutMs ?? TRAE_CHECKIN_TIMEOUT_MS,
  );
  if (r.status < 200 || r.status >= 300) {
    throw new CheckinError(`trae 签到端点 ${TRAE_CHECKIN_STATUS_PATH} 返回 HTTP ${r.status}: ${r.text.slice(0, 300)}`);
  }
  let payload: unknown;
  try {
    payload = JSON.parse(r.text);
  } catch (err) {
    throw new CheckinError(`trae 签到应答不是合法 JSON:${err instanceof Error ? err.message : String(err)}`);
  }
  return parseTraeStatus(payload);
}

export interface TraeClaimOptions extends CheckinHttpOptions {
  /** true 才会发领取请求;false 恒为干跑(零写请求)。 */
  confirm: boolean;
  /**
   * 瞬时失败重试策略(签到高峰上游会回「当前参与用户太多,请稍后再试」)。
   * 传 `null` 可显式关闭重试;缺省 {@link DEFAULT_CHECKIN_RETRY}。
   */
  retry?: CheckinRetryPolicy | null;
}

export interface TraeClaimResult {
  provider: "trae";
  username: string;
  index: number;
  claimed: boolean;
  enabled: boolean;
  would_claim: boolean;
  already_checked_in?: boolean;
  device_checked_in?: boolean;
  /**
   * true = 上游判「认证失败/登录已失效」(HTTP 200 + `code 1001`),**不是**
   * 「未启用签到」。调用方必须把它当失败展示(提示重新登录),不能当 skipped。
   */
  auth_failed?: boolean;
  code: number | null;
  message: string;
  checkin: TraeStatus;
  /** 领取请求实际发出的次数(含首次);1 = 一次就成。 */
  attempts: number;
  /** 因瞬时失败而重试的次数。 */
  retries: number;
}

/**
 * trae 领取:status 短路(未启用/今日已签/本设备已签/干跑),confirm=true 才 POST claim。
 * 领取成功后再 best-effort 重查一次 status(失败不影响成功,保留旧值)。
 */
export async function traeCheckinClaim(
  account: TraeCheckinAccount,
  opts: TraeClaimOptions,
): Promise<TraeClaimResult> {
  const confirm = opts.confirm === true;
  requireCNCheckinAccount(account, "签到");
  const status = await traeCheckinStatus(account, opts);
  const base = { provider: "trae" as const, username: account.username, index: account.index };
  /**
   * 结果装配:attempts/retries 默认 0(分支短路时一次写请求都没发),
   * 走完 claim 的分支显式覆盖成真实次数。
   */
  const settled = (
    over: Pick<TraeClaimResult, "claimed" | "enabled" | "would_claim" | "code" | "message" | "checkin"> &
      Partial<TraeClaimResult>,
  ): TraeClaimResult => ({ attempts: 0, retries: 0, ...base, ...over });
  if (status.enable === false) {
    // ⚠️ 4014 是**账号级拒绝**,不是登录失效(2026-12-10 实测:同令牌额度接口正常)。
    // 必须排在 1001 分支之前,否则会被文案兜底 `not able to authenticate` 吞成
    // 「请重新登录」——用户重登一次还是 4014,只会更困惑。
    if (status.code === TRAE_CODE_CHECKIN_REFUSED) {
      return settled({
        claimed: false,
        enabled: false,
        would_claim: false,
        auth_failed: true,
        code: status.code,
        message:
          `上游拒绝该账号参与签到(上游 code ${TRAE_CODE_CHECKIN_REFUSED}` +
          `${status.message ? `:${status.message}` : ""}) —— ` +
          "额度查询仍正常,说明**不是登录失效**;疑为账号级限制或签到资格不符," +
          "请在 Trae 官方客户端确认该账号能否签到,或改用其他账号",
        checkin: status,
      });
    }
    // ⚠️ 上游用「200 + code 1001 + enable:false」表达**登录失效**（2026-11-22 实测）。
    // 若这一支落到 enabled:false，上层会把它当「无签到活动」，用户永远看不到真因。
    if (isTraeAuthFailure(status.code, status.message)) {
      return settled({
        claimed: false,
        enabled: false,
        would_claim: false,
        auth_failed: true,
        code: status.code,
        message:
          `登录已失效(上游 code ${status.code ?? "?"}` +
          `${status.message ? `:${status.message}` : ""}) —— ` +
          "请在 Trae 客户端重新登录后重新导入账号",
        checkin: status,
      });
    }
    // 真的「未启用」才走这里；顺带把上游 code/文案带出来（以前一律丢掉，用户看不到原因）。
    const detail =
      (status.code !== null && status.code !== 0) || status.message !== ""
        ? `(上游 code ${status.code ?? "?"}${status.message ? `:${status.message}` : ""})`
        : "";
    return settled({
      claimed: false,
      enabled: false,
      would_claim: false,
      code: status.code,
      message: `该账号未启用签到${detail}`,
      checkin: status,
    });
  }
  if (status.checked_in) {
    return settled({ claimed: false, enabled: true, would_claim: false, already_checked_in: true, code: null, message: "今日已签到", checkin: status });
  }
  if (status.did_checked_in) {
    return settled({
      claimed: false,
      enabled: true,
      would_claim: false,
      device_checked_in: true,
      code: TRAE_CODE_DEVICE_ALREADY,
      // ⚠️ 文案要说清**这是设备级限制**(2026-11-10 实测):上游按设备放行每日签到,
      // 同一台机器上多账号时只有第一个能签,其余一律 9095。
      // 写成「本设备今日已签」+ 原因,用户才知道该等明天、而不是反复重试。
      message:
        `本设备今日已签到(上游 code ${TRAE_CODE_DEVICE_ALREADY})` +
        " —— trae 按**设备**放行每日签到:同一台机器上的多个账号,一天只有第一个能签上",
      checkin: status,
    });
  }
  if (!confirm) {
    return settled({ claimed: false, enabled: true, would_claim: true, code: null, message: "今日可签到;需显式确认(confirm=True)才会领取", checkin: status });
  }

  // confirm=true → POST claim(瞬时失败带退避重试)
  const deviceId = resolveTraeDevice(account);
  const baseUrl = (opts.baseUrl ?? TRAE_PAY_BASE_CN).replace(/\/+$/, "");
  const claimUrl = `${baseUrl}${TRAE_CHECKIN_CLAIM_PATH}`;
  const policy: CheckinRetryPolicy | null =
    opts.retry === null ? null : (opts.retry ?? DEFAULT_CHECKIN_RETRY);
  const maxAttempts = policy === null
    ? 1
    : Math.max(1, Math.trunc(policy.attempts ?? DEFAULT_CHECKIN_RETRY.attempts));
  const sleep = policy?.sleepFn ?? defaultSleep;

  /** 一次 claim:成功/业务拒绝都返回 parsed,传输层失败抛 CheckinError。 */
  const postClaim = async (): Promise<TraeClaimParsed> => {
    const r = await rawPost(
      opts.fetchFn ?? fetch,
      claimUrl,
      traeCheckinHeaders(account.token, deviceId, traeCheckinDeviceOf(account, deviceId)),
      opts.timeoutMs ?? TRAE_CHECKIN_TIMEOUT_MS,
    );
    if (r.status < 200 || r.status >= 300) {
      throw new CheckinError(`trae 签到端点 ${TRAE_CHECKIN_CLAIM_PATH} 返回 HTTP ${r.status}: ${r.text.slice(0, 300)}`);
    }
    let payload: unknown;
    try {
      payload = JSON.parse(r.text);
    } catch (err) {
      throw new CheckinError(`trae 签到应答不是合法 JSON:${err instanceof Error ? err.message : String(err)}`);
    }
    return parseTraeClaim(payload);
  };

  let parsed: TraeClaimParsed | null = null;
  let lastError: unknown = null;
  let tries = 0;
  for (let attempt = 0; attempt < maxAttempts; attempt++) {
    if (attempt > 0) {
      await sleep(checkinBackoffMs(attempt - 1, policy ?? undefined));
      tries += 1;
    }
    try {
      parsed = await postClaim();
    } catch (err) {
      lastError = err;
      if (!(err instanceof CheckinError) || !isTransientCheckinError(err)) break;
      continue;
    }
    lastError = null;
    if (parsed.claimed) break;
    // 业务拒绝:只对「拥挤/稍后再试」类重试,确定性拒绝(9004/9095 等)不重试。
    if (!isRetryableCheckinFailure(parsed.message, parsed.code)) break;
  }

  if (parsed === null) {
    throw lastError instanceof Error ? lastError : new CheckinError(String(lastError ?? "trae 领取失败"));
  }
  const attemptsMade = tries + 1;
  if (!parsed.claimed) {
    const retried = tries > 0 ? `(已重试 ${tries} 次仍失败)` : "";
    return settled({
      claimed: false,
      enabled: true,
      would_claim: false,
      code: parsed.code,
      message: `${parsed.message || "上游拒绝领取"}${retried}`,
      checkin: status,
      attempts: attemptsMade,
      retries: tries,
    });
  }

  // 领取成功 → best-effort 重查状态(失败不影响成功)
  let fresh: TraeStatus = status;
  try {
    fresh = await traeCheckinStatus(account, opts);
  } catch {
    /* 保留旧 status */
  }
  const got = fresh.credits > 0 ? `领取成功,当前积分 ${fresh.credits}` : "领取成功";
  return settled({
    claimed: true,
    enabled: true,
    would_claim: false,
    code: 0,
    message: parsed.message || got,
    checkin: fresh,
    attempts: attemptsMade,
    retries: tries,
  });
}

// ---------------------------------------------------------------------------
// workbuddy
// ---------------------------------------------------------------------------

export const WB_CN_BILLING_BASE = "https://www.codebuddy.cn";
/**
 * 签到活动状态（只读）：`POST /v2/billing/meter/checkin-activity-status`。
 *
 * ⚠️ **必须 POST** —— 同一路径 GET 会 404，只有 POST 返回业务体。此前用 GET
 * 探测得出「端点已下线」的结论是错的（详见 {@link wbCheckinStatus}）。
 */
export const WB_CHECKIN_STATUS_PATH = "/v2/billing/meter/checkin-activity-status";
export const WB_CHECKIN_CLAIM_PATH = "/v2/billing/meter/daily-checkin";
export const WB_GLOBAL_BASE = "https://www.workbuddy.ai";
export const WB_GLOBAL_BASE_CODEBUDDY = "https://www.codebuddy.ai";
export const WB_CHECKIN_TIMEOUT_MS = 30_000;
/** 上游「今天已签」业务码（HTTP 400，code 10001 + 中文 msg）。 */
export const WB_CODE_ALREADY_CHECKED_IN = 10001;

const GLOBAL_DOMAINS = ["workbuddy.ai", "codebuddy.ai"];

export type WbRegion = "cn" | "global";

/** 由 domain 判区域(剥 www.;精确/后缀命中全球域名 → global)。 */
export function wbRegionOf(domain?: string | null): WbRegion {
  let d = (domain ?? "").toString().trim().toLowerCase();
  if (d.startsWith("www.")) d = d.slice(4);
  if (GLOBAL_DOMAINS.some((g) => d === g || d.endsWith(`.${g}`))) return "global";
  return "cn";
}

/** 计费端点基址:全球域名 → codebuddy.ai(域名含之)否则 workbuddy.ai;其余 → codebuddy.cn。 */
export function wbBillingBase(domain?: string | null): string {
  if (wbRegionOf(domain) === "global") {
    const d = (domain ?? "").toString().toLowerCase();
    return d.includes("codebuddy.ai") ? WB_GLOBAL_BASE_CODEBUDDY : WB_GLOBAL_BASE;
  }
  return WB_CN_BILLING_BASE;
}

export function wbCheckinHeaders(
  token: string,
  uid?: string | null,
  domain?: string | null,
  enterpriseId?: string | null,
): Record<string, string> {
  const headers: Record<string, string> = {
    Authorization: `Bearer ${token}`,
    Accept: "application/json",
    "Content-Type": "application/json",
    // 计费域是 openresty/APISIX 前置的独立站点，桌面端计费接口要带浏览器身份头。
    "User-Agent":
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36",
    Origin: "https://www.workbuddy.cn",
    Referer: "https://www.workbuddy.cn/",
  };
  if (uid && uid.length > 0) headers["X-User-Id"] = uid;
  if (enterpriseId && enterpriseId.length > 0) {
    headers["X-Enterprise-Id"] = enterpriseId;
    headers["X-Tenant-Id"] = enterpriseId;
  }
  if (domain && domain.length > 0) headers["X-Domain"] = domain;
  return headers;
}

export interface WbCheckinAccount {
  index: number;
  username: string;
  /** 可为空(无令牌时 wbClaim 抛凭据错,由装配层先短路)。 */
  token: string | null;
  domain?: string | null;
  uid?: string | null;
  enterprise_id?: string | null;
}

function num(v: unknown): number {
  return isNumber(v) ? v : 0;
}

function wbEnvelopeMessage(envelope: Record<string, unknown>): string {
  const message =
    (typeof envelope["message"] === "string" && envelope["message"].length > 0 ? envelope["message"] : "") ||
    (typeof envelope["msg"] === "string" && envelope["msg"].length > 0 ? envelope["msg"] : "");
  return message;
}

interface WbPostResult {
  envelope: Record<string, unknown>;
  data: Record<string, unknown>;
  code: number | null;
  message: string;
}

/**
 * 打一次 workbuddy 计费接口。
 *
 * ⚠️ 2026-11-16 上游变更:`daily-checkin` 用 **HTTP 400 + code 10001** 表达
 * 「今日已签」,不是 200 也不是 401;所以这里把 HTTP 状态、业务码、业务 msg
 * 全部原样带回,由调用方分类,不再一律把非 2xx 包装成「HTTP xxx 失败」。
 */
async function wbPost(
  opts: WbCheckinOptions,
  path: string,
  account: WbCheckinAccount,
): Promise<WbPostResult> {
  const base = (opts.baseUrl ?? wbBillingBase(account.domain)).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const r = await rawPost(
    opts.fetchFn ?? fetch,
    url,
    wbCheckinHeaders(account.token ?? "", account.uid, account.domain, account.enterprise_id),
    opts.timeoutMs ?? WB_CHECKIN_TIMEOUT_MS,
  );
  const snippet = r.text.slice(0, 300);
  let payload: unknown;
  try {
    payload = JSON.parse(r.text);
  } catch {
    if (r.status < 200 || r.status >= 300) {
      throw new WbHttpCheckinError(`workbuddy 签到端点 ${path} 返回 HTTP ${r.status}: ${snippet}`, r.status, null, "");
    }
    throw new CheckinError(`workbuddy 签到端点 ${path} 应答不是合法 JSON: ${snippet}`);
  }
  if (typeof payload !== "object" || payload === null) {
    throw new CheckinError(`workbuddy 签到端点 ${path} 应答不是对象`);
  }
  const envelope = payload as Record<string, unknown>;
  const code = isNumber(envelope["code"]) ? envelope["code"] : null;
  const message = wbEnvelopeMessage(envelope);
  if (r.status < 200 || r.status >= 300) {
    // 上游错误体里若带了业务码/文案,原样带出(400/10001「今天已签」靠这里)。
    const detail = code !== null || message.length > 0
      ? `（code=${code === null ? "None" : code}${message.length > 0 ? `: ${message}` : ""}）`
      : `: ${snippet}`;
    throw new WbHttpCheckinError(`workbuddy 签到端点 ${path} 返回 HTTP ${r.status}${detail}`, r.status, code, message);
  }
  const data = envelope["data"];
  return {
    envelope,
    data: typeof data === "object" && data !== null ? (data as Record<string, unknown>) : {},
    code,
    message,
  };
}

export type WbCheckinOptions = CheckinHttpOptions;

export interface WbStatus {
  /** 签到活动是否在有效期内（false = 已结束 / 未开始）。 */
  active: boolean;
  /** **今天是否已签到** —— 上游权威口径（`today_checked_in`），判断签到只认它或 `checkin_dates`。 */
  today_checked_in: boolean;
  /** 当前连续签到天数。 */
  streak_days: number;
  /** 每日签到可得积分（活动固定值，不是「已到账」）。 */
  daily_credit: number;
  /**
   * ⚠️ 上游的 `today_credit` **不代表今天已到账**：实测未签到账号也返回
   * `today_credit === daily_credit`（它是「今日可得上限」）。拿它反推签到会
   * 一直得出「已签」。判断是否签到请用 `today_checked_in` / `checkin_dates`。
   */
  today_credit: number;
  is_streak_day: boolean;
  /** 逐日签到记录，首元素 = 最近一次签到日期（`"YYYY-MM-DD"`）。 */
  checkin_dates: string[];
  /** 活动截止时刻（`"YYYY-MM-DD HH:mm:ss"`，上游无时区）；null = 未给。 */
  end_time: string | null;
}

/**
 * workbuddy 签到**活动状态**（只读，无副作用）。
 *
 * ⚠️ 必须 POST：同一路径 GET 返回 404（`404 page not found`），只有 POST 才回
 * 业务体。2026-11-17 实测 POST 200 且带完整 data —— 据此纠正此前「端点已下线」
 * 的误判（当时用 GET 探测，把 404 当成下线，状态查询于是被硬编码成不可用）。
 *
 * 失败一律抛出（网络 / HTTP / 业务码），由调用方按各自语义呈现 —— 不在这里
 * 把「不知道」伪装成「未签」或「已签」。
 */
export async function wbCheckinStatus(account: WbCheckinAccount, opts: WbCheckinOptions = {}): Promise<WbStatus> {
  if (wbRegionOf(account.domain) !== "cn") {
    throw new CheckinRegionError("国际版无签到(订阅制,额度走 payStatus)");
  }
  const res = await wbPost(opts, WB_CHECKIN_STATUS_PATH, account);
  if (res.code !== null && res.code !== 0) {
    throw new CheckinError(
      `workbuddy 签到状态业务失败 code=${res.code}${res.message.length > 0 ? `: ${res.message}` : ""}`,
    );
  }
  const d = res.data;
  const dates = d["checkin_dates"];
  return {
    active: d["active"] === true,
    today_checked_in: d["today_checked_in"] === true,
    streak_days: num(d["streak_days"]),
    daily_credit: num(d["daily_credit"]),
    today_credit: num(d["today_credit"]),
    is_streak_day: d["is_streak_day"] === true,
    checkin_dates: Array.isArray(dates)
      ? dates.filter((x): x is string => typeof x === "string" && x.length > 0)
      : [],
    end_time: typeof d["end_time"] === "string" && d["end_time"].length > 0 ? d["end_time"] : null,
  };
}

export interface WbClaimResult {
  /** true = 今天已签(上游 code 10001 / 幂等回报),不是失败。 */
  already: boolean;
  credit: number;
  streak_days: number;
  is_streak_day: boolean;
  /** 上游原始文案(含 code),面板要如实展示。 */
  message: string;
}

/**
 * workbuddy 领取:直接 POST `/v2/billing/meter/daily-checkin`(不再预查 status)。
 *
 * - HTTP 200 + code 0 → 领取成功;
 * - HTTP 400 + code 10001 + 「已签到」→ 今日已签(`already:true`);
 * - 其它 → 抛 CheckinError/WbHttpCheckinError,message 含真实状态码 + 上游原文。
 */
export async function wbCheckinClaim(account: WbCheckinAccount, opts: WbCheckinOptions = {}): Promise<WbClaimResult> {
  if (!account.token) {
    throw new CheckinCredentialError("该账号没有可用令牌");
  }
  if (wbRegionOf(account.domain) !== "cn") {
    throw new CheckinRegionError("国际版无签到(订阅制,额度走 payStatus)");
  }
  let res: WbPostResult;
  try {
    res = await wbPost(opts, WB_CHECKIN_CLAIM_PATH, account);
  } catch (err) {
    // 上游用 **HTTP 400 + code 10001 + 「今天已签到」** 表达幂等已签(实测)。
    // 这是「成功的一种结果」,不是失败 —— 在这里收敛,绝不暴露成 401/其它错误。
    if (
      err instanceof WbHttpCheckinError &&
      err.httpStatus === 400 &&
      err.upstreamCode === WB_CODE_ALREADY_CHECKED_IN &&
      /已签到|已签/.test(err.upstreamMessage)
    ) {
      return {
        already: true,
        credit: 0,
        streak_days: 0,
        is_streak_day: false,
        message: err.upstreamMessage,
      };
    }
    throw err;
  }
  if (res.code === WB_CODE_ALREADY_CHECKED_IN && /已签到|已签/.test(res.message)) {
    return { already: true, credit: 0, streak_days: 0, is_streak_day: false, message: res.message };
  }
  if (res.code === null || res.code !== 0) {
    throw new CheckinError(`workbuddy 业务失败 code=${res.code === null ? "None" : res.code}: ${res.message}`);
  }
  return {
    already: false,
    credit: num(res.data["credit"]),
    streak_days: num(res.data["streak_days"]),
    is_streak_day: res.data["is_streak_day"] === true,
    message: res.message,
  };
}
