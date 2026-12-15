/**
 * AStudio 计费域（2026-12-12）：积分余额/会员状态 → QuotaSnapshot；弹窗签到三步。
 *
 * 为什么放 connectors 而不是 collector/quota.ts：计费站与签到共用同一套 Cookie +
 * 风控头，拆到两处就要复制两份（同 sensenova-usage.ts 的先例）。本模块**纯逻辑 +
 * 可注入 fetch**：测试用假 fetch，不发真实网络。
 *
 * 签到三步（实测）：① points/details?direction=CREDIT 零写短路（当日有「每日登录赠送」
 * GRANT 就跳过）；② client-popups/pending 筛 DAILY_REWARD_DIALOG；
 * ③ client-popups/complete 带 {popupId,instanceKey} 领取（实测 +100 分）。
 */
import { QuotaError, type QuotaAccountInput, type QuotaPack, type QuotaSnapshot } from "../collector/quota.js";
import { credentialKey } from "../config/credentials.js";
import { CheckinCredentialError, CheckinError } from "./checkin.js";
import {
  ASTUDIO_AGENT_BASE,
  ASTUDIO_MEMBERSHIP_PATH,
  ASTUDIO_POINTS_BALANCE_PATH,
  ASTUDIO_POINTS_DETAILS_PATH,
  ASTUDIO_POPUPS_COMPLETE_PATH,
  ASTUDIO_POPUPS_PENDING_PATH,
  build_astudio_agent_cookies,
  build_astudio_agent_headers,
  classify_astudio_error,
  type AstudioAgentCookies,
} from "./astudio.js";

/** 签到弹窗固定类型（实测）。 */
export const ASTUDIO_DAILY_REWARD_DIALOG = "DAILY_REWARD_DIALOG";
/** 零写短路匹配的积分明细类型（实测「每日登录赠送」GRANT）。 */
export const ASTUDIO_DAILY_GRANT_TITLE = "每日登录赠送";
/** 上游给的出站超时。 */
export const ASTUDIO_USAGE_TIMEOUT_MS = 15_000;

// ---------------------------------------------------------------------------
// Quota
// ---------------------------------------------------------------------------

/** 数字或数字串 → number；缺失/非数字 → null（上游字段通常都是数字）。 */
function numberOrNull(value: unknown): number | null {
  if (value === null || value === undefined || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}

/** `YYYY-MM-DDTHH:mm:ss` / ISO → epoch 秒；解析不出 → null（不虚报到期）。 */
function expirySeconds(value: unknown): number | null {
  if (typeof value !== "string" || value.trim() === "") return null;
  // 上游 time 串不带时区（实测 "2027-01-12T21:45:51"），按 Asia/Shanghai 解读。
  const ms = Date.parse(value.length === 19 ? `${value}+08:00` : value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1000) : null;
}

/** 从 balance 响应的 data 里取对象。 */
function balanceData(balance: unknown): Record<string, unknown> {
  const root = balance !== null && typeof balance === "object" ? (balance as Record<string, unknown>) : {};
  const d = root["data"];
  return d !== null && typeof d === "object" ? (d as Record<string, unknown>) : root;
}

/**
 * 积分余额 + 会员状态 → QuotaSnapshot（纯函数）。
 *
 * 三池合计进 remaining（都算通用积分）；星火分池只进 packs 展示、不进 remaining
 * （类比 sensenova 专属池有模型白名单，并进来「可用余额」不等于任何单池余额）。
 * expires_at 取「有余额池中最早的 NextExpireTime」；全空 → null。
 */
export function parse_astudio_points(
  balance: unknown,
  membership: unknown,
  credentialKey: string,
  fetched_at: number,
): QuotaSnapshot {
  const d = balanceData(balance);
  const pools: Array<{ name: string; field: string; expiryField: string; display: boolean }> = [
    { name: "活动积分", field: "activityBalance", expiryField: "activityNextExpireTime", display: true },
    { name: "会员积分", field: "memberBalance", expiryField: "memberNextExpireTime", display: true },
    { name: "购买积分", field: "buyBalance", expiryField: "buyNextExpireTime", display: true },
    { name: "星火分池", field: "sparkTotalBalance", expiryField: "sparkNextExpireTime", display: false },
  ];
  const packs: QuotaPack[] = [];
  let remaining = 0;
  let remainingKnown = false;
  let earliest: number | null = null;
  for (const pool of pools) {
    const remain = numberOrNull(d[pool.field]);
    if (remain !== null && pool.display) {
      remaining += remain;
      remainingKnown = true;
      if (remain > 0) {
        const end = expirySeconds(d[pool.expiryField]);
        if (end !== null && (earliest === null || end < earliest)) earliest = end;
      }
    }
    packs.push({
      name: pool.name,
      limit: null,
      used: pool.display ? (numberOrNull(d[pool.field === "activityBalance" ? "activityTotal" : ""]) ?? null) : null,
      remain: remain ?? 0,
      expires_at: expirySeconds(d[pool.expiryField]),
      counts_for_expiry: pool.display,
      extra: { kind: "points", field: pool.field },
    });
  }
  const memRaw = membership !== null && typeof membership === "object" ? (membership as Record<string, unknown>) : {};
  const memData = memRaw["data"] !== null && typeof memRaw["data"] === "object"
    ? (memRaw["data"] as Record<string, unknown>)
    : memRaw;
  const planName =
    typeof memData["planName"] === "string" && memData["planName"].trim() !== ""
      ? memData["planName"].trim()
      : typeof memData["plan_name"] === "string" && memData["plan_name"].trim() !== ""
        ? memData["plan_name"].trim()
        : "会员计划";
  packs.push({
    name: planName,
    limit: null,
    used: null,
    remain: null,
    expires_at: null,
    counts_for_expiry: false,
    extra: {
      kind: "membership",
      planCode: memData["planCode"] ?? memData["plan_code"] ?? null,
      active: memData["active"] === true,
    },
  });
  return {
    credentialKey,
    remaining: remainingKnown ? Math.round(remaining) : null,
    limit: null,
    expires_at: earliest,
    fetched_at,
    packs,
    error: null,
  };
}

/**
 * 从凭据 raw 读 Cookie 三件套。
 *
 * `cookie_token` 是 adopt 之后真正落库的键 —— `panel/adopt-fields.ts` 的
 * `SKIP_RAW_KEYS` 会跳过 `token` 键（设计意图:token 走 secret 列,不进 raw_json）,
 * 所以面板侧用 `cookie_token` 存桌面端 session 的 36 字符 SSO token;`token` 仅作
 * 历史兜底（手工写库/旧数据行）。
 */
function cookieInput(extras: Record<string, unknown>): { ssoSessionId: string; accountId: string; token: string } {
  const ssoSessionId = typeof extras["ssoSessionId"] === "string" ? String(extras["ssoSessionId"]) : "";
  const accountId = typeof extras["accountId"] === "string" ? String(extras["accountId"]) : "";
  const token =
    typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== ""
      ? String(extras["cookie_token"])
      : typeof extras["token"] === "string"
        ? String(extras["token"])
        : "";
  return { ssoSessionId, accountId, token };
}

interface UsageHttpOptions {
  baseUrl?: string;
  fetchFn?: typeof fetch;
  timeoutMs?: number;
  cookies: { ssoSessionId: string; accountId: string; token: string };
}

/** 计费站 GET（风控头 + Cookie；失败抛 QuotaError/CheckinError）。 */
async function usageGet(
  pathWithQuery: string,
  opts: UsageHttpOptions,
): Promise<unknown> {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${pathWithQuery}`, {
      method: "GET",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      signal: controller.signal,
    });
  } catch (err) {
    throw new QuotaError(
      controller.signal.aborted
        ? `AStudio ${pathWithQuery} 超时(${timeoutMs}ms)`
        : `AStudio ${pathWithQuery} 连接失败:${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw classify_astudio_error(resp.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new QuotaError(`AStudio ${pathWithQuery} 响应不是 JSON: ${text.slice(0, 200)}`);
  }
}

/** 额度探针：拉余额 + 会员状态，失败抛 QuotaError（别名 probe_astudio_quota）。 */
export async function astudioProbeQuota(
  account: QuotaAccountInput,
  opts: Omit<UsageHttpOptions, "cookies"> = {},
): Promise<QuotaSnapshot> {
  const extras = account.extras ?? {};
  const cookies = cookieInput(extras);
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new QuotaError("astudio 账号缺少 ssoSessionId/accountId/token，拉不了积分余额");
  }
  const [balance, membership] = await Promise.all([
    usageGet(ASTUDIO_POINTS_BALANCE_PATH, { ...opts, cookies }),
    usageGet(ASTUDIO_MEMBERSHIP_PATH, { ...opts, cookies }),
  ]);
  const id = account.username || account.uid || cookies.accountId;
  // ⚠️ 2026-12-13 修(用户报「渠道页显示到期 03-15,调度器 expires_at=null」):
  // credentialKey 必须与其它渠道**同形**(`provider/username`,口径见
  // core/config/credentials.ts)。此前这里用 `astudio:${id}`(冒号),于是:
  //  1) 调度器按 `quotaKey(row)` = `astudio/<username>` 查不到这一行;
  //  2) provider 级聚合用 `key.split("/")[0]` 推 provider —— 冒号键没有斜杠,
  //     推出来是 `astudio:<id>`,裸 `astudio` 聚合行也不存在 ⇒ 连 provider
  //     级回落也读不到。
  // 结果:渠道页(读同一个快照)显示得到期,调度器却恒为 null → 落 T3 无到期档。
  // 优先用 account.username(凭据表里的 username,与调度器 credential_key[1] 同源)。
  return parse_astudio_points(balance, membership, credentialKey("astudio", String(id ?? "")), Math.floor(Date.now() / 1000));
}

/** 兼容设计文档命名的别名。 */
export const probe_astudio_quota = astudioProbeQuota;

// ---------------------------------------------------------------------------
// 签到三步
// ---------------------------------------------------------------------------

/** 待完成弹窗行。 */
export interface AstudioPendingPopup {
  popupId: number;
  instanceKey: string;
  componentType: string;
}

/** 解析 pending 响应，找 DAILY_REWARD_DIALOG（popupId 正整数 + instanceKey 非空）。 */
export function parse_astudio_pending_popups(body: unknown): AstudioPendingPopup[] {
  const root = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const list = Array.isArray(root["data"]) ? root["data"] : Array.isArray(root["popups"]) ? root["popups"] : [];
  const out: AstudioPendingPopup[] = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const r = item as Record<string, unknown>;
    const componentType = typeof r["componentType"] === "string" ? r["componentType"] : "";
    if (componentType !== ASTUDIO_DAILY_REWARD_DIALOG) continue;
    const popupId = Number(r["popupId"]);
    const instanceKey = typeof r["instanceKey"] === "string" ? r["instanceKey"] : "";
    // 门槛：popupId 正整数、instanceKey 非空，缺一个都不能 complete。
    if (!Number.isInteger(popupId) || popupId <= 0 || instanceKey.trim() === "") continue;
    out.push({ popupId, instanceKey, componentType });
  }
  return out;
}

/**
 * 当日积分明细里是否已有「每日登录赠送」GRANT（零写短路）。
 *
 * ⚠️ 2026-12-15 修（用户报「AStudio 签到显示活动结束」，实为判据 bug）：
 * 上游 `points/details?direction=CREDIT` 的真实返回是
 * `{data: {total, pageNum, pageSize, items: [{operation:"GRANT", amount:100,
 * reason:"每日登录赠送", createTime:"2026-12-15T00:26:48", ...}]}}` ——
 * 明细数组在 **`data.items`**，类型字段叫 **`operation`**（不是 `type`）。
 * 旧实现只认 `list`/`records` + `type` ⇒ rows 永远为空 ⇒ 零写短路恒不命中
 * ⇒ 落到步骤②「pending 无弹窗」⇒ 报「当前没有可领取的每日奖励弹窗」
 * ⇒ 面板把「今天已经签到了」显示成待签。
 *
 * 兼容：`list`/`records` 与 `type` 仍保留 —— 上游换形态/旧数据/单测替身都可能用旧名。
 * 日期比对沿用 `createTime.startsWith(today)`（实测 `2026-12-15T00:26:48` 匹配
 * `2026-12-15`；today 按 Asia/Shanghai 取，与签到日界一致）。
 */
export function astudioDailyGrantExists(body: unknown): boolean {
  const root = body !== null && typeof body === "object" ? (body as Record<string, unknown>) : {};
  const data = root["data"] !== null && typeof root["data"] === "object"
    ? (root["data"] as Record<string, unknown>)
    : root;
  const rows = Array.isArray(data["items"])
    ? data["items"]
    : Array.isArray(data["list"])
      ? data["list"]
      : Array.isArray(data["records"])
        ? data["records"]
        : [];
  const today = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const r = row as Record<string, unknown>;
    const title = typeof r["title"] === "string" ? r["title"] : typeof r["reason"] === "string" ? r["reason"] : "";
    const when = typeof r["createTime"] === "string" ? r["createTime"] : typeof r["time"] === "string" ? r["time"] : "";
    // 上游实测是 `operation`（"GRANT"）；`type` 仅兼容旧形态/替身。
    const op = String(r["operation"] ?? r["type"] ?? "").toUpperCase();
    if (op !== "GRANT") continue;
    if (!title.includes(ASTUDIO_DAILY_GRANT_TITLE)) continue;
    if (when !== "" && !when.startsWith(today)) continue;
    return true;
  }
  return false;
}

/** 签到账号（计费站 Cookie 三件套 + 展示身份）。 */
export interface AstudioCheckinAccount {
  index: number;
  username: string;
  ssoSessionId?: string | null;
  accountId?: string | null;
  token?: string | null;
  extras?: Record<string, unknown>;
}

/** 签到结果。 */
export interface AstudioCheckinResult {
  provider: "astudio";
  username: string;
  index: number;
  claimed: boolean;
  already: boolean;
  would_claim: boolean;
  enabled: boolean;
  code: number | null;
  message: string;
  /** 本次领取积分（领取成功后尝试从余额差读，读不到按上游 known 100）。 */
  credit: number;
  /** 今日日期（Asia/Shanghai），供 store 落库。 */
  day: string;
  popup: AstudioPendingPopup | null;
}

/** 签到请求选项（fetchFn 注入、confirm 控制零写；cookies 由账号推导后内部补上）。 */
export interface AstudioCheckinOptions extends Omit<UsageHttpOptions, "cookies"> {
  /** false = 干跑（零写请求）。 */
  confirm: boolean;
}

/** 内部实际使用的请求选项：补上从账号推导出的 Cookie。 */
type AstudioCheckinHttpOptions = Omit<AstudioCheckinOptions, "confirm"> & {
  cookies: AstudioAgentCookies;
};

/** 打一次计费站 GET（签到专用：网络失败包装 CheckinError）。 */
async function checkinGet(pathWithQuery: string, opts: AstudioCheckinHttpOptions): Promise<unknown> {
  try {
    return await usageGet(pathWithQuery, opts);
  } catch (err) {
    if (err instanceof QuotaError) throw new CheckinError(err.message);
    throw err;
  }
}

/** 打一次计费站 POST（complete 领取）。 */
async function checkinPost(path: string, body: unknown, opts: AstudioCheckinHttpOptions): Promise<unknown> {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp: Response;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${path}`, {
      method: "POST",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      body: JSON.stringify(body),
      signal: controller.signal,
    });
  } catch (err) {
    throw new CheckinError(
      controller.signal.aborted
        ? `AStudio ${path} 超时(${timeoutMs}ms)`
        : `AStudio ${path} 连接失败:${err instanceof Error ? err.message : String(err)}`,
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw classify_astudio_error(resp.status, text);
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`AStudio ${path} 响应不是 JSON: ${text.slice(0, 200)}`);
  }
}

/**
 * AStudio 签到：details 零写短路 → pending 找弹窗 → confirm=false 干跑 / true complete。
 *
 * 为什么 details 放前面：当日已签时 completely 会返回空 pending，但先查明细能给出
 * 「今日已签」的明确结论而不是「没有活动」。
 */
export async function astudioCheckin(
  account: AstudioCheckinAccount,
  opts: AstudioCheckinOptions,
): Promise<AstudioCheckinResult> {
  const extras = account.extras ?? {};
  // Cookie 取值优先级:显式传入的字段(面板调用时给的) > raw 里的 cookie_token
  // (adopt 之后真正落库的键,SKIP_RAW_KEYS 会跳过 token 键) > raw 里的 token(历史兜底)。
  const cookies = {
    ssoSessionId: account.ssoSessionId ?? (typeof extras["ssoSessionId"] === "string" ? extras["ssoSessionId"] : ""),
    accountId: account.accountId ?? (typeof extras["accountId"] === "string" ? extras["accountId"] : ""),
    token:
      account.token ??
      (typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== ""
        ? extras["cookie_token"]
        : typeof extras["token"] === "string"
          ? extras["token"]
          : ""),
  };
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new CheckinCredentialError("该 astudio 账号缺少 ssoSessionId/accountId/token Cookie");
  }
  const o: AstudioCheckinHttpOptions = { ...opts, cookies };
  const day = new Date().toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const base = {
    provider: "astudio" as const,
    username: account.username,
    index: account.index,
    day,
    credit: 0,
  };

  // ① 签到与否的唯一判据（用户 2026-12-15 09:02 定案「可以仅按有没有收到签到判断」）：
  //    当天的明细里有「每日登录赠送」GRANT ⇒ 已签到；没有 ⇒ 按没有签到处理。
  //    pending 弹窗只服务「领取」步骤，不再参与判定（之前把它当判定会把「已领过
  //    就没有待领弹窗」误判成「没有签到」）。
  const details = await checkinGet(`${ASTUDIO_POINTS_DETAILS_PATH}?direction=CREDIT`, o);
  if (astudioDailyGrantExists(details)) {
    return {
      ...base,
      claimed: false,
      already: true,
      would_claim: false,
      enabled: true,
      code: null,
      message: "今日已领取每日登录赠送（明细已入账）",
      popup: null,
    };
  }

  // ② 明细里没有今天的赠送 → 先看还有没有可领取的弹窗（只有存在时才可能存在补偿性
  //    领取；有弹窗且 confirm=true 才发 complete 请求）。
  const pending = await checkinGet(ASTUDIO_POPUPS_PENDING_PATH, o);
  const popups = parse_astudio_pending_popups(pending);
  const popup = popups[0] ?? null;
  if (popup === null) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: false,
      enabled: false,
      code: null,
      // 文案明确说「今天没发」而不是「报错」——用户看到「没有可领取的弹窗」会以为
      // 是接口出错；「今日未收到签到奖励」才是他要的结论（2026-12-15 定案）。
      message: "今日未收到签到奖励（明细无每日登录赠送）",
      popup: null,
    };
  }
  if (!opts.confirm) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: true,
      enabled: true,
      code: null,
      message: "今日可签到；需显式确认(confirm=true)才会领取",
      popup,
    };
  }

  // ③ complete 领取。
  const result = await checkinPost(ASTUDIO_POPUPS_COMPLETE_PATH, {
    popupId: popup.popupId,
    instanceKey: popup.instanceKey,
  }, o);
  const body = result !== null && typeof result === "object" ? (result as Record<string, unknown>) : {};
  const envelopeCode = Number(body["code"] ?? body["status"] ?? 0);
  if (Number.isFinite(envelopeCode) && envelopeCode !== 0) {
    return {
      ...base,
      claimed: false,
      already: false,
      would_claim: false,
      enabled: true,
      code: envelopeCode,
      message: typeof body["message"] === "string" ? body["message"] : "领取失败",
      popup,
    };
  }
  return {
    ...base,
    claimed: true,
    already: false,
    would_claim: false,
    enabled: true,
    code: 0,
    message: typeof body["message"] === "string" && body["message"] !== "" ? body["message"] : "领取成功",
    credit: 100,
    popup,
  };
}

/** 兼容别名：某些探测代码用 `astudioCheckinClaim` 命名。 */
export const astudioCheckinClaim = astudioCheckin;
