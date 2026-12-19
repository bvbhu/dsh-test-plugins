import {
  ASTUDIO_AGENT_BASE,
  ASTUDIO_MEMBERSHIP_PATH,
  ASTUDIO_MODELS_PATH,
  ASTUDIO_MODEL_BASE,
  ASTUDIO_POINTS_BALANCE_PATH,
  ASTUDIO_POINTS_DETAILS_PATH,
  ASTUDIO_POPUPS_COMPLETE_PATH,
  ASTUDIO_POPUPS_PENDING_PATH,
  AUTH_STORAGE_KEY,
  BEIJING_OFFSET_S,
  CHECKIN_PROVIDERS,
  CheckinCredentialError,
  CheckinError,
  CheckinRegionError,
  DEVICE_CENTER_PREFIX,
  MINIMAX_MODELS,
  MINIMAX_QUOTA_TIMEOUT_MS,
  NO_CATALOG_CAPABILITY,
  QuotaError,
  REFRESH_MARGIN_S,
  REGION_BASES,
  SENSENOVA_LOGIN_STATE,
  SensenovaAuthFlow,
  TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY,
  TRAE_CODE_CROWDED,
  beijingDayKey,
  build_astudio_agent_cookies,
  build_astudio_agent_headers,
  build_astudio_model_headers,
  build_headers,
  checkinSupported,
  clampDay,
  classify_astudio_error,
  compileMessageRegex,
  countJsonlLines,
  credentialKey,
  credentialProviderOf,
  dayAdd,
  decrypt_storage_value,
  deriveTraeCheckinDeviceId,
  detect_region_from_token,
  display_window_of,
  expiresAtOf,
  fingerprint,
  fpOf,
  getAllConnectors,
  jwt_expiry_epoch_s,
  markCodeartsCheckin,
  membersFromInput,
  minimaxAccountFor,
  minimaxAccountOf,
  minimaxModelAccess,
  minimaxSigninClaim,
  minimaxSigninStatus,
  modelPoolOf,
  monthAxis,
  needsRefresh,
  normalize_region,
  normalize_region2,
  number_of,
  onCredentialChanged,
  panelClaimedToday,
  panelTodayPoints,
  parseCooldownOverride,
  parseDbMembers,
  parse_pool_usage,
  pct,
  periodEndSecondsOf,
  poolWindowsAvailable,
  probeWorkbuddyAccount,
  probe_codearts_quota,
  probe_minimax_quota,
  probe_trae_quota,
  probe_workbuddy_quota,
  quotaHub,
  quotaSnapshotOf,
  rangeDays,
  realModelMapOf,
  refreshMinimaxToken,
  refreshSupported,
  refreshTraeToken,
  refreshWorkbuddyToken,
  renewMinimaxAccount,
  resolve_api_base,
  resolve_identity,
  round1,
  schedule_expiry_of,
  sensenova_username,
  serializeReasoningEfforts,
  setSnPoolAvailable,
  setSnPoolResetHint,
  signCodeartsRequest,
  splitRef,
  strOf,
  syncSensenovaPool,
  todayLocal,
  traeCheckinClaim,
  traeCheckinStatus,
  wbCheckinClaim,
  wbCheckinStatus,
  wbRegionOf
} from "./chunk-PWXQLE72.js";
import {
  EXTERNAL_PROVIDER_RENAMES,
  mergeRenames,
  parseRenameTable,
  renameProviderWith
} from "./chunk-EG655SW2.js";
import {
  CODEARTS_BASE_CN,
  CODEARTS_MODELS_PATH,
  CONTENT_MODES,
  ORDER_STRATEGIES,
  UpstreamError2 as UpstreamError,
  codeartsIdentityHeaders,
  computeTps,
  cooldownDefaultsJson,
  dayKey,
  defaultConcurrencyOf,
  endpointIdOf,
  monotonic,
  normalizeStrategy,
  orderRawLevels,
  parseContentMode,
  rulesDefaultsJson,
  wallNow,
  windowProfilesDefaultsJson
} from "./chunk-SQHTKH5X.js";
import {
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_PANEL_SCOPES,
  menuErrorOf,
  menuUrl,
  panelListUrl,
  parseAccessTokenResponse,
  targetLabelOf
} from "./chunk-H5MLXRUC.js";
import {
  BINDINGS_TEMPLATE,
  asOneHome,
  bindingsFilePath,
  formatInterval,
  invalidateBindingsCache,
  loadBindings,
  normalizeBinding,
  searchSessions
} from "./chunk-AT2HJ5SF.js";

// panel/panel.ts
import { existsSync as existsSync8 } from "node:fs";

// core/config/provider-labels.ts
var PROVIDER_DISPLAY_NAMES = Object.freeze({
  trae: "Trae",
  workbuddy: "WorkBuddy",
  minimax: "MiniMax",
  sensenova: "SenseNova",
  // CodeArts 是第七种协议(签名网关),渠道页卡头/签到标签都用它;漏了就会在
  // 界面上显示裸 id「codearts」,与其余渠道的人话名不一致。
  codearts: "CodeArts",
  astudio: "AStudio",
  openrouter: "OpenRouter"
});
function providerDisplayName(provider) {
  if (provider === "") return "";
  return Object.prototype.hasOwnProperty.call(PROVIDER_DISPLAY_NAMES, provider) ? PROVIDER_DISPLAY_NAMES[provider] : provider;
}

// core/connectors/codearts-ide.ts
import { createHash } from "node:crypto";
var CODEARTS_IDE_DELIVERY_PATH = "/v1/ops/delivery?channel=IDE";
var CODEARTS_IDE_CLAIM_PATH = "/v1/ops/claim";
var CODEARTS_IDE_CONFIRM_PATH = "/v1/ops/confirm";
var CODEARTS_IDE_CHECKIN_TYPE = "USER_LOGIN";
var CODEARTS_IDE_CONFLICT_CODE = 40001;
var CODEARTS_IDE_SIGNED_STATUSES = /* @__PURE__ */ new Set(["CONFIRMED", "CONSUMED"]);
var CODEARTS_IDE_TIMEOUT_MS = 2e4;
function identityHeaders(account) {
  return {
    ...codeartsIdentityHeaders({
      accessKey: account.accessKey,
      ...account.domainId ? { domainId: account.domainId } : {}
    }),
    "Agent-Type": "PromptCenter"
  };
}
async function ideGet(account, path, label, opts) {
  const base = (opts.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const signed = signCodeartsRequest({
    accessKey: account.accessKey,
    secretKey: account.secretKey,
    ...account.securityToken ? { securityToken: account.securityToken } : {},
    method: "GET",
    url,
    headers: identityHeaders(account)
  });
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CODEARTS_IDE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchFn(url, { method: "GET", headers: signed.headers, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CheckinError(
      controller.signal.aborted ? `${label}超时(${timeoutMs}ms)` : `${label}连接失败: ${msg}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (!resp.ok) {
    throw new CheckinError(`${label} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`${label}响应不是 JSON(HTTP ${resp.status})`);
  }
}
async function idePost(account, path, body, label, opts) {
  const base = (opts.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${path}`;
  const bodyText = JSON.stringify(body);
  const signed = signCodeartsRequest({
    accessKey: account.accessKey,
    secretKey: account.secretKey,
    ...account.securityToken ? { securityToken: account.securityToken } : {},
    method: "POST",
    url,
    headers: identityHeaders(account),
    body: bodyText
  });
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CODEARTS_IDE_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchFn(url, { method: "POST", headers: signed.headers, body: bodyText, signal: controller.signal });
  } catch (err) {
    const msg = err instanceof Error ? err.message : String(err);
    throw new CheckinError(
      controller.signal.aborted ? `${label}超时(${timeoutMs}ms)` : `${label}连接失败: ${msg}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (!resp.ok) {
    throw new CheckinError(`${label} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  }
  try {
    return JSON.parse(text);
  } catch {
    throw new CheckinError(`${label}响应不是 JSON(HTTP ${resp.status})`);
  }
}
async function codeartsIdeCampaigns(account, opts = {}) {
  const payload = await ideGet(account, CODEARTS_IDE_DELIVERY_PATH, "活动列表", opts);
  const code = typeof payload["code"] === "number" ? payload["code"] : Number(payload["code"]);
  if (code !== 0) {
    throw new CheckinError(`活动列表业务失败(code ${payload["code"]})`);
  }
  const data = payload["data"];
  const items = data !== null && typeof data === "object" && Array.isArray(data["items"]) ? data["items"] : null;
  if (items === null) throw new CheckinError("活动列表缺少 data.items(上游应答形态变了)");
  const out = [];
  for (const raw of items) {
    if (raw === null || typeof raw !== "object") continue;
    const item = raw;
    const campaignId = Number(item["campaignId"]);
    if (!Number.isFinite(campaignId) || campaignId <= 0) continue;
    const extra = item["extra"] !== null && typeof item["extra"] === "object" ? item["extra"] : null;
    const isoSecondsOf = (v) => {
      if (typeof v !== "string" || v.trim() === "") return null;
      const ms = Date.parse(v);
      return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
    };
    out.push({
      campaignId,
      title: typeof item["title"] === "string" ? item["title"] : "",
      type: typeof item["type"] === "string" ? item["type"] : "",
      benefitAmount: Number(item["benefitAmount"]) || 0,
      claimable: item["claimable"] === true,
      status: typeof item["status"] === "string" ? item["status"] : null,
      startAt: isoSecondsOf(extra?.["startTime"]),
      endAt: isoSecondsOf(extra?.["endTime"])
    });
  }
  return out;
}
function pickIdeCheckinCampaign(campaigns) {
  return campaigns.find((c) => c.type.toUpperCase() === CODEARTS_IDE_CHECKIN_TYPE) ?? campaigns.find((c) => c.title.includes("签到"));
}
async function codeartsIdeCheckin(account, opts = {}) {
  const confirm = opts.confirm !== false;
  const campaigns = await codeartsIdeCampaigns(account, opts);
  const campaign = pickIdeCheckinCampaign(campaigns);
  if (campaign === void 0) {
    return { ok: false, code: -1, message: "没有签到活动(USER_LOGIN)", credit: 0, expireAt: null, already: false };
  }
  const today = typeof campaign.status === "string" ? campaign.status.toUpperCase() : "";
  if (CODEARTS_IDE_SIGNED_STATUSES.has(today)) {
    return { ok: false, code: 0, message: "今日已签到(已确认入账)", credit: campaign.benefitAmount, expireAt: null, already: true };
  }
  if (today === "CLAIMED") {
    if (!confirm) {
      return { ok: false, code: -1, message: "干跑:已领取但未确认", credit: 0, expireAt: null, already: true };
    }
    const ack = await idePost(account, CODEARTS_IDE_CONFIRM_PATH, { campaignId: campaign.campaignId }, "领取确认", opts);
    const code = typeof ack["code"] === "number" ? ack["code"] : -1;
    if (code !== 0) {
      return {
        ok: false,
        code,
        message: `补确认被拒(code ${code})${businessDetailOf(ack)} —— 积分未入账`,
        credit: 0,
        expireAt: null,
        already: true
      };
    }
    const data = ack["data"] ?? {};
    return {
      ok: true,
      code: 0,
      message: "补确认成功,积分应已入账",
      credit: Number(data["totalAmount"]) || campaign.benefitAmount,
      expireAt: isoToSeconds(data["expireAt"]),
      already: true
    };
  }
  if (!confirm) {
    return {
      ok: false,
      code: -1,
      message: `可领取 ${campaign.benefitAmount} 积分(干跑,未写)`,
      credit: campaign.benefitAmount,
      expireAt: null,
      already: false
    };
  }
  const claim = await idePost(
    account,
    CODEARTS_IDE_CLAIM_PATH,
    { campaignId: campaign.campaignId, channel: "IDE" },
    "领取",
    opts
  );
  const claimCode = typeof claim["code"] === "number" ? claim["code"] : -1;
  if (claimCode === CODEARTS_IDE_CONFLICT_CODE) {
    return { ok: false, code: claimCode, message: "今日已签(上游回报并发冲突/重复领取)", credit: 0, expireAt: null, already: true };
  }
  if (claimCode !== 0) {
    return {
      ok: false,
      code: claimCode,
      message: `claim 被拒(code ${claimCode})${businessDetailOf(claim)}`,
      credit: 0,
      expireAt: null,
      already: false
    };
  }
  const claimData = claim["data"] ?? {};
  const claimStatus = typeof claimData["status"] === "string" ? claimData["status"] : "";
  const credit = Number(claimData["totalAmount"]) || campaign.benefitAmount;
  const expireAt = isoToSeconds(claimData["expireAt"]);
  if (claimStatus === "CLAIMED") {
    const ack = await idePost(account, CODEARTS_IDE_CONFIRM_PATH, { campaignId: campaign.campaignId }, "领取确认", opts);
    const confirmCode = typeof ack["code"] === "number" ? ack["code"] : -1;
    if (confirmCode !== 0) {
      return {
        ok: false,
        code: confirmCode,
        message: `claim 成功但 confirm 被拒(code ${confirmCode})${businessDetailOf(ack)} —— 积分未入账`,
        credit,
        expireAt,
        already: false
      };
    }
    const confirmData = ack["data"] ?? {};
    return {
      ok: true,
      code: 0,
      message: `领取成功,获得 ${credit} 积分${expireAt !== null ? "(次日同期作废,签到积分只有24小时)" : ""}`,
      credit,
      expireAt: isoToSeconds(confirmData["expireAt"]) ?? expireAt,
      already: false
    };
  }
  return { ok: false, code: -1, message: `claim 返回异常状态 ${claimStatus}`, credit, expireAt, already: false };
}
function businessDetailOf(payload) {
  const msg = typeof payload["message"] === "string" ? payload["message"].trim() : "";
  if (msg !== "") return `:${msg}`;
  try {
    const raw = JSON.stringify(payload);
    if (raw !== "" && raw !== "{}" && raw !== "null") return `:${raw.slice(0, 300)}`;
  } catch {
  }
  return "";
}
function isoToSeconds(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? Math.floor(ms / 1e3) : null;
}

// panel/sensenova-pool.ts
function generalPoolOf(pools) {
  if (!pools) return null;
  for (const p of pools) {
    if (p && p.pool_type !== "dedicated") return p;
  }
  return null;
}
function numOrNull(v) {
  return typeof v === "number" && Number.isFinite(v) ? v : null;
}
function generalPoolSummary(pools) {
  const p = generalPoolOf(pools);
  if (p === null) return null;
  const w5Remain = numOrNull(p.w5_remaining);
  const w7Remain = numOrNull(p.w7_remaining);
  const pick = pickBindingWindow(w5Remain, w7Remain);
  return {
    remaining: pick.remaining,
    limit: pick.window === "w5" ? numOrNull(p.w5_limit) : pick.window === "w7" ? numOrNull(p.w7_limit) : null,
    weekRemaining: w7Remain,
    weekLimit: numOrNull(p.w7_limit),
    w5ResetAt: numOrNull(p.w5_reset_at),
    w7ResetAt: numOrNull(p.w7_reset_at),
    bindingWindow: pick.window
  };
}
function pickBindingWindow(w5Remain, w7Remain) {
  if (w5Remain === null && w7Remain === null) return { window: null, remaining: null };
  if (w7Remain === null) return { window: "w5", remaining: w5Remain };
  if (w5Remain === null) return { window: "w7", remaining: w7Remain };
  return w5Remain <= w7Remain ? { window: "w5", remaining: w5Remain } : { window: "w7", remaining: w7Remain };
}

// panel/trae-checkin-aggregate.ts
function aggregateTraeCheckin(readings) {
  let checkedIn = 0;
  let pending = 0;
  let dailyCredit = 0;
  const credited = [];
  for (const r of readings) {
    if (r.checkedIn === true) {
      checkedIn += 1;
      if (r.points !== null && r.points > 0) {
        dailyCredit += r.points;
        credited.push(r.points);
      }
    } else if (r.checkedIn === false) {
      pending += 1;
    }
  }
  return {
    checkedIn,
    pending,
    dailyCredit: dailyCredit > 0 ? dailyCredit : null,
    perAccountCredit: credited.length > 1 && new Set(credited).size === 1 ? credited[0] : null
  };
}

// panel/checkin-order.ts
var TRAE_PRIORITY_SETTING_KEY = "checkin.trae.priority.accounts";
function parsePriorityList(raw) {
  const out = [];
  for (const part of String(raw ?? "").split(",")) {
    const v = part.trim();
    if (v === "" || out.includes(v)) continue;
    out.push(v);
  }
  return out;
}
function isPriorityLabel(label, priority) {
  const text = (label ?? "").trim().toLowerCase();
  if (text === "") return false;
  return priority.some((p) => p !== "" && text.includes(p.trim().toLowerCase()));
}
function prioritizeCheckinAccounts(accounts, priority) {
  const cleaned = priority.map((p) => p.trim()).filter((p) => p !== "");
  if (cleaned.length === 0) return accounts.slice();
  const first = [];
  const rest = [];
  for (const acc of accounts) {
    (isPriorityLabel(acc.username, cleaned) ? first : rest).push(acc);
  }
  return [...first, ...rest];
}

// panel/trae-checkin-device.ts
function traeDerivedCheckinOn(settingOf) {
  return settingOf(TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY) === "1";
}
function traeDerivedCheckinDeviceOf(settingOf, extra, username) {
  if (!traeDerivedCheckinOn(settingOf)) return null;
  const raw = extra ?? {};
  const fingerprint2 = typeof raw["device_id"] === "string" && raw["device_id"].trim() !== "" ? raw["device_id"].trim() : typeof raw["machine_id"] === "string" && raw["machine_id"].trim() !== "" ? raw["machine_id"].trim() : "";
  return deriveTraeCheckinDeviceId(fingerprint2, username);
}

// panel/trae-claim-status.ts
function traeClaimStatusOf(res) {
  if (res.claimed) return "claimed";
  if (res.auth_failed === true) return "failed";
  if (res.already_checked_in || res.device_checked_in) return "already";
  if (!res.enabled) return "skipped";
  if (res.would_claim) return "dry_run";
  return "failed";
}
function traeClaimMessageOf(res) {
  if (res.claimed) {
    const credits = res.checkin?.credits ?? 0;
    const retries = res.retries ?? 0;
    return `领取成功${credits > 0 ? `,当前积分 ${credits}` : ""}${retries > 0 ? `(上游拥挤,重试 ${retries} 次后成功)` : ""}`;
  }
  if (res.auth_failed === true) return res.message;
  if (res.code === TRAE_CODE_CROWDED) {
    return "上游当前拥挤(高峰限流),稍后重试即可 —— 账号本身没有问题";
  }
  return res.message;
}

// panel/adopt-fields.ts
var SKIP_RAW_KEYS = /* @__PURE__ */ new Set(["provider", "token", "region"]);
function nonEmptyString(v) {
  if (typeof v !== "string") return void 0;
  const t = v.trim();
  return t === "" ? void 0 : t;
}
function adoptVaultFields(opts) {
  const raw = {
    source: "discover",
    // ⚠️ 字段名是 `_ms`，而入参是秒 —— 这里 ×1000；写错就是 1970 年。
    adopted_at_ms: Math.round(opts.nowSec * 1e3)
  };
  if (opts.region) raw.region = String(opts.region);
  const extra = opts.extra ?? {};
  for (const [k, v] of Object.entries(extra)) {
    if (v === void 0 || v === null || v === "") continue;
    if (SKIP_RAW_KEYS.has(k)) continue;
    raw[k] = v;
  }
  const expiresAt = expiresAtSecOfMs(extra["token_expires_at_ms"]);
  const refreshSecret = nonEmptyString(extra["refresh_token"]);
  return { raw, expiresAt, refreshSecret };
}
function expiresAtSecOfMs(ms) {
  return typeof ms === "number" && Number.isFinite(ms) && ms > 0 ? ms / 1e3 : void 0;
}

// core/connectors/astudio-usage.ts
var ASTUDIO_DAILY_REWARD_DIALOG = "DAILY_REWARD_DIALOG";
var ASTUDIO_DAILY_GRANT_TITLE = "每日登录赠送";
var ASTUDIO_USAGE_TIMEOUT_MS = 15e3;
function numberOrNull(value) {
  if (value === null || value === void 0 || value === "") return null;
  const n = typeof value === "number" ? value : Number(String(value));
  return Number.isFinite(n) ? n : null;
}
function expirySeconds(value) {
  if (typeof value !== "string" || value.trim() === "") return null;
  const ms = Date.parse(value.length === 19 ? `${value}+08:00` : value);
  return Number.isFinite(ms) && ms > 0 ? Math.floor(ms / 1e3) : null;
}
function balanceData(balance) {
  const root = balance !== null && typeof balance === "object" ? balance : {};
  const d = root["data"];
  return d !== null && typeof d === "object" ? d : root;
}
function parse_astudio_points(balance, membership, credentialKey2, fetched_at) {
  const d = balanceData(balance);
  const pools = [
    { name: "活动积分", field: "activityBalance", expiryField: "activityNextExpireTime", display: true },
    { name: "会员积分", field: "memberBalance", expiryField: "memberNextExpireTime", display: true },
    { name: "购买积分", field: "buyBalance", expiryField: "buyNextExpireTime", display: true },
    { name: "星火分池", field: "sparkTotalBalance", expiryField: "sparkNextExpireTime", display: false }
  ];
  const packs = [];
  let remaining = 0;
  let remainingKnown = false;
  let earliest = null;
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
      used: pool.display ? numberOrNull(d[pool.field === "activityBalance" ? "activityTotal" : ""]) ?? null : null,
      remain: remain ?? 0,
      expires_at: expirySeconds(d[pool.expiryField]),
      counts_for_expiry: pool.display,
      extra: { kind: "points", field: pool.field }
    });
  }
  const memRaw = membership !== null && typeof membership === "object" ? membership : {};
  const memData = memRaw["data"] !== null && typeof memRaw["data"] === "object" ? memRaw["data"] : memRaw;
  const planName = typeof memData["planName"] === "string" && memData["planName"].trim() !== "" ? memData["planName"].trim() : typeof memData["plan_name"] === "string" && memData["plan_name"].trim() !== "" ? memData["plan_name"].trim() : "会员计划";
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
      active: memData["active"] === true
    }
  });
  return {
    credentialKey: credentialKey2,
    remaining: remainingKnown ? Math.round(remaining) : null,
    limit: null,
    expires_at: earliest,
    fetched_at,
    packs,
    error: null
  };
}
function cookieInput(extras) {
  const ssoSessionId = typeof extras["ssoSessionId"] === "string" ? String(extras["ssoSessionId"]) : "";
  const accountId = typeof extras["accountId"] === "string" ? String(extras["accountId"]) : "";
  const token = typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== "" ? String(extras["cookie_token"]) : typeof extras["token"] === "string" ? String(extras["token"]) : "";
  return { ssoSessionId, accountId, token };
}
async function usageGet(pathWithQuery, opts) {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${pathWithQuery}`, {
      method: "GET",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      signal: controller.signal
    });
  } catch (err) {
    throw new QuotaError(
      controller.signal.aborted ? `AStudio ${pathWithQuery} 超时(${timeoutMs}ms)` : `AStudio ${pathWithQuery} 连接失败:${err instanceof Error ? err.message : String(err)}`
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
async function astudioProbeQuota(account, opts = {}) {
  const extras = account.extras ?? {};
  const cookies = cookieInput(extras);
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new QuotaError("astudio 账号缺少 ssoSessionId/accountId/token，拉不了积分余额");
  }
  const [balance, membership] = await Promise.all([
    usageGet(ASTUDIO_POINTS_BALANCE_PATH, { ...opts, cookies }),
    usageGet(ASTUDIO_MEMBERSHIP_PATH, { ...opts, cookies })
  ]);
  const id = account.username || account.uid || cookies.accountId;
  return parse_astudio_points(balance, membership, credentialKey("astudio", String(id ?? "")), Math.floor(Date.now() / 1e3));
}
function parse_astudio_pending_popups(body) {
  const root = body !== null && typeof body === "object" ? body : {};
  const list = Array.isArray(root["data"]) ? root["data"] : Array.isArray(root["popups"]) ? root["popups"] : [];
  const out = [];
  for (const item of list) {
    if (item === null || typeof item !== "object") continue;
    const r = item;
    const componentType = typeof r["componentType"] === "string" ? r["componentType"] : "";
    if (componentType !== ASTUDIO_DAILY_REWARD_DIALOG) continue;
    const popupId = Number(r["popupId"]);
    const instanceKey = typeof r["instanceKey"] === "string" ? r["instanceKey"] : "";
    if (!Number.isInteger(popupId) || popupId <= 0 || instanceKey.trim() === "") continue;
    out.push({ popupId, instanceKey, componentType });
  }
  return out;
}
function astudioDailyGrantExists(body) {
  const root = body !== null && typeof body === "object" ? body : {};
  const data = root["data"] !== null && typeof root["data"] === "object" ? root["data"] : root;
  const rows = Array.isArray(data["items"]) ? data["items"] : Array.isArray(data["list"]) ? data["list"] : Array.isArray(data["records"]) ? data["records"] : [];
  const today = (/* @__PURE__ */ new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  for (const row of rows) {
    if (row === null || typeof row !== "object") continue;
    const r = row;
    const title = typeof r["title"] === "string" ? r["title"] : typeof r["reason"] === "string" ? r["reason"] : "";
    const when = typeof r["createTime"] === "string" ? r["createTime"] : typeof r["time"] === "string" ? r["time"] : "";
    const op = String(r["operation"] ?? r["type"] ?? "").toUpperCase();
    if (op !== "GRANT") continue;
    if (!title.includes(ASTUDIO_DAILY_GRANT_TITLE)) continue;
    if (when !== "" && !when.startsWith(today)) continue;
    return true;
  }
  return false;
}
async function checkinGet(pathWithQuery, opts) {
  try {
    return await usageGet(pathWithQuery, opts);
  } catch (err) {
    if (err instanceof QuotaError) throw new CheckinError(err.message);
    throw err;
  }
}
async function checkinPost(path, body, opts) {
  const base = (opts.baseUrl || ASTUDIO_AGENT_BASE).replace(/\/+$/, "");
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? ASTUDIO_USAGE_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await (opts.fetchFn ?? fetch)(`${base}${path}`, {
      method: "POST",
      headers: build_astudio_agent_headers({ Cookie: build_astudio_agent_cookies(opts.cookies) }),
      body: JSON.stringify(body),
      signal: controller.signal
    });
  } catch (err) {
    throw new CheckinError(
      controller.signal.aborted ? `AStudio ${path} 超时(${timeoutMs}ms)` : `AStudio ${path} 连接失败:${err instanceof Error ? err.message : String(err)}`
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
async function astudioCheckin(account, opts) {
  const extras = account.extras ?? {};
  const cookies = {
    ssoSessionId: account.ssoSessionId ?? (typeof extras["ssoSessionId"] === "string" ? extras["ssoSessionId"] : ""),
    accountId: account.accountId ?? (typeof extras["accountId"] === "string" ? extras["accountId"] : ""),
    token: account.token ?? (typeof extras["cookie_token"] === "string" && extras["cookie_token"] !== "" ? extras["cookie_token"] : typeof extras["token"] === "string" ? extras["token"] : "")
  };
  if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
    throw new CheckinCredentialError("该 astudio 账号缺少 ssoSessionId/accountId/token Cookie");
  }
  const o = { ...opts, cookies };
  const day = (/* @__PURE__ */ new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
  const base = {
    provider: "astudio",
    username: account.username,
    index: account.index,
    day,
    credit: 0
  };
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
      popup: null
    };
  }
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
      popup: null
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
      popup
    };
  }
  const result = await checkinPost(ASTUDIO_POPUPS_COMPLETE_PATH, {
    popupId: popup.popupId,
    instanceKey: popup.instanceKey
  }, o);
  const body = result !== null && typeof result === "object" ? result : {};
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
      popup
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
    popup
  };
}

// core/connectors/astudio-checkin-store.ts
function parseRaw(rawJson) {
  if (typeof rawJson === "string") {
    if (rawJson.trim() === "") return {};
    try {
      const v = JSON.parse(rawJson);
      return v !== null && typeof v === "object" && !Array.isArray(v) ? v : {};
    } catch {
      return {};
    }
  }
  return rawJson !== null && typeof rawJson === "object" && !Array.isArray(rawJson) ? rawJson : {};
}
function astudioCheckinDay(atMs = Date.now()) {
  return new Date(atMs).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
}
function readAstudioCheckin(raw) {
  const value = parseRaw(raw)["astudio_checkin"];
  if (value === null || value === void 0 || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value;
  const claimed = Number(r["claimed_at_ms"]);
  const credit = Number(r["credit"]);
  const day = typeof r["day"] === "string" ? r["day"] : "";
  if (!Number.isFinite(claimed) || claimed <= 0 || day === "" || !Number.isFinite(credit)) return null;
  return { claimed_at_ms: claimed, day, credit };
}
function markAstudioCheckin(db, username, input) {
  const row = db.credential.get("astudio", username);
  if (row === null || row === void 0) throw new Error(`astudio 凭据不存在: ${username}`);
  const raw = parseRaw(row.raw_json);
  const now = Date.now();
  const claimedAtMs = input.claimedAtMs ?? now;
  const day = input.day ?? astudioCheckinDay(claimedAtMs);
  const previous = readAstudioCheckin(raw);
  const record2 = input.already === true && previous !== null && (previous.day === day || previous.day === "") ? {
    claimed_at_ms: previous.claimed_at_ms,
    day,
    credit: Math.max(0, Math.round(input.credit))
  } : {
    claimed_at_ms: claimedAtMs,
    day,
    credit: Math.max(0, Math.round(input.credit))
  };
  raw["astudio_checkin"] = record2;
  db.credential.update({ provider: "astudio", username, raw_json: JSON.stringify(raw) });
  return record2;
}

// core/connectors/discover.ts
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";
import { createHash as createHash2 } from "node:crypto";
function traeCliCandidates(home) {
  const h = home ?? homedir() ?? "";
  return [
    { edition: "cn", path: join(h, ".trae-cn", "trae-jwt-token") },
    { edition: "sg", path: join(h, ".trae", "trae-jwt-token") }
  ];
}
var TRAE_DESKTOP_EDITION_NAMES = {
  cn: ["Trae CN", "trae-cn"],
  sg: ["Trae"],
  solo: ["TRAE SOLO CN", "trae-solo-cn"],
  "solo-sg": ["TRAE SOLO"]
};
function traeDesktopRoot(platformName = platform()) {
  switch (platformName) {
    case "win32": {
      const appdata = process.env.APPDATA?.trim() || "";
      if (appdata) return appdata;
      const h = homedir() || "";
      return h ? join(h, "AppData", "Roaming") : null;
    }
    case "darwin": {
      const h = homedir() || "";
      return h ? join(h, "Library", "Application Support") : null;
    }
    case "linux": {
      const xdg = process.env.XDG_CONFIG_HOME?.trim() || "";
      if (xdg) return xdg;
      const h = homedir() || "";
      return h ? join(h, ".config") : null;
    }
    default:
      return null;
  }
}
function traeDesktopCandidates(home, platformName = platform()) {
  const root = home ?? traeDesktopRoot(platformName);
  if (!root) return [];
  const out = [];
  for (const [edition, names] of Object.entries(TRAE_DESKTOP_EDITION_NAMES)) {
    for (const name of names) {
      out.push({ edition, path: join(root, name, "User", "globalStorage", "storage.json") });
    }
  }
  return out;
}
function userRegionOf(value) {
  if (typeof value === "string") return value.toLowerCase();
  if (value && typeof value === "object" && "region" in value) {
    const r = value.region;
    if (typeof r === "string") return r.toLowerCase();
  }
  return null;
}
function traeRegionOf(credential, edition) {
  const ur = userRegionOf(credential.userRegion);
  if (ur) return normalize_region(ur);
  const host = credential.host ?? null;
  if (host && typeof host === "string") {
    if (host.includes(".trae.ai")) return "ai";
    if (host.includes(".trae.cn") || host.includes(".trae.com.cn")) return "cn";
  }
  return edition === "sg" || edition === "solo-sg" ? "ai" : "cn";
}
function hostDomainOf(host) {
  if (!host || typeof host !== "string") return null;
  const bare = host.replace(/^[a-z]+:\/\//i, "").split("/")[0].split("?")[0];
  return bare || null;
}
function toEpochMs(value) {
  if (typeof value !== "number" || !Number.isFinite(value) || value <= 0) return null;
  return value >= 1e11 ? value : value * 1e3;
}
function parseTraeDesktopStorage(path, edition) {
  let text;
  try {
    text = readFileSync(path, "utf8");
  } catch {
    throw new Error(`storage.json 不可读: ${path}`);
  }
  let root;
  try {
    root = JSON.parse(text);
  } catch {
    throw new Error(`storage.json 非 JSON: ${path}`);
  }
  const rawAuth = root[AUTH_STORAGE_KEY];
  if (typeof rawAuth !== "string" || !rawAuth.trim()) {
    throw new Error(`storage.json 未登录:无 ${AUTH_STORAGE_KEY} 条目`);
  }
  let credJson;
  if (rawAuth.trimStart().startsWith("{")) {
    credJson = rawAuth;
  } else {
    credJson = decrypt_storage_value(rawAuth);
  }
  let cred;
  try {
    cred = JSON.parse(credJson);
  } catch {
    throw new Error(`storage.json auth 条目非 JSON: ${path}`);
  }
  const token = typeof cred.token === "string" && cred.token ? cred.token : typeof cred.accessToken === "string" && cred.accessToken ? cred.accessToken : null;
  if (!token) throw new Error(`storage.json 未登录:无 token`);
  const account = cred.account;
  const username = account && typeof account === "object" && typeof account.username === "string" ? account.username : null;
  const user_id = typeof cred.userId === "string" ? cred.userId : null;
  const host = typeof cred.host === "string" ? cred.host : null;
  const refresh_token = typeof cred.refreshToken === "string" ? cred.refreshToken : null;
  const region = traeRegionOf({ userRegion: cred.userRegion, host }, edition);
  const token_expires_at_ms = toEpochMs(
    typeof cred.expiredAt === "number" ? cred.expiredAt : typeof cred.expiredAt === "string" && cred.expiredAt ? Date.parse(cred.expiredAt) : cred.expiresAt
  );
  let device_id = null;
  let machine_id = null;
  for (const [k, v] of Object.entries(root)) {
    if (k.startsWith(DEVICE_CENTER_PREFIX) && typeof v === "string") {
      device_id = k.slice(DEVICE_CENTER_PREFIX.length);
      break;
    }
  }
  const telemetry = root.telemetry;
  if (telemetry && typeof telemetry === "object") {
    if (!device_id && typeof telemetry.devDeviceId === "string") {
      device_id = telemetry.devDeviceId;
    }
    if (typeof telemetry.machineId === "string") {
      machine_id = telemetry.machineId;
    }
  }
  const domain = hostDomainOf(host);
  const hintParts = [`来源:桌面版 storage.json(${edition})`];
  if (host) hintParts.push(`host ${host}`);
  if (domain) hintParts.push(domain);
  return {
    provider: "trae",
    username: username ?? user_id ?? "trae-desktop",
    token,
    region,
    source: "desktop",
    edition,
    hint: hintParts.join("; "),
    user_id: user_id ?? null,
    token_expires_at_ms,
    host: host ?? null,
    extra: {
      refresh_token,
      device_id,
      machine_id,
      host,
      domain,
      last_refresh: null
    }
  };
}
function base64urlDecode(s) {
  const b64 = s.replace(/-/g, "+").replace(/_/g, "/");
  const padded = b64 + "=".repeat((4 - b64.length % 4) % 4);
  return Buffer.from(padded, "base64").toString("utf8");
}
function parseJwtPayload(token) {
  const parts = token.split(".");
  if (parts.length !== 3) return null;
  try {
    const payload = JSON.parse(base64urlDecode(parts[1]));
    return payload && typeof payload === "object" ? payload : null;
  } catch {
    return null;
  }
}
function parseTraeCliToken(path, edition) {
  let text;
  try {
    text = readFileSync(path, "utf8").trim();
  } catch {
    throw new Error(`token 文件不可读: ${path}`);
  }
  if (!text) throw new Error(`token 文件为空: ${path}`);
  let token = text;
  if (text.startsWith("{")) {
    try {
      const env = JSON.parse(text);
      const t = typeof env.token === "string" ? env.token : typeof env.accessToken === "string" ? env.accessToken : typeof env.jwt === "string" ? env.jwt : null;
      if (t) token = t;
    } catch {
    }
  }
  const payload = parseJwtPayload(token);
  if (!payload) throw new Error(`token 非 3 段 JWT: ${path}`);
  const data = payload.data;
  const user_id = data && typeof data === "object" && typeof data.user_id === "string" ? data.user_id : null;
  if (!user_id) throw new Error(`JWT 无 data.user_id: ${path}`);
  const host = "https://api.trae.cn";
  return {
    provider: "trae",
    username: user_id,
    token,
    region: traeRegionOf({ host }, edition),
    source: "cli",
    edition,
    hint: `来源:CLI token 文件(${edition})`,
    user_id,
    token_expires_at_ms: toEpochMs(payload.exp),
    host,
    extra: { host, last_refresh: null }
  };
}
function hashToken(token) {
  if (!token) return "null";
  return createHash2("sha256").update(token).digest("hex").slice(0, 12);
}
function discoverTraeAccounts(options = {}) {
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  const push = (acc) => {
    if (!acc) return;
    const key = `${acc.source}\0${acc.edition ?? ""}\0${acc.user_id ?? hashToken(acc.token)}`;
    if (seen.has(key)) return;
    seen.add(key);
    out.push(acc);
  };
  if (options.desktop !== false) {
    for (const { edition, path } of traeDesktopCandidates(options.home, options.platformName)) {
      if (!existsSync(path)) continue;
      try {
        push(parseTraeDesktopStorage(path, edition));
      } catch {
      }
    }
  }
  if (options.cli !== false) {
    for (const { edition, path } of traeCliCandidates(options.home)) {
      if (!existsSync(path)) continue;
      try {
        push(parseTraeCliToken(path, edition));
      } catch {
      }
    }
  }
  return out;
}

// panel/checkin-cache.ts
var cache = /* @__PURE__ */ new Map();
var CHECKIN_ERROR_RETRY_MS = 6e4;
var RESET_HOUR_BY_PROVIDER = {};
function checkinCycleKey(provider, nowMs = Date.now()) {
  const resetHour = RESET_HOUR_BY_PROVIDER[provider] ?? 0;
  const d = new Date(nowMs);
  if (resetHour > 0 && d.getHours() < resetHour) d.setDate(d.getDate() - 1);
  return `${d.getFullYear()}-${d.getMonth() + 1}-${d.getDate()}`;
}
function getCachedCheckin(provider, nowMs = Date.now()) {
  const hit = cache.get(provider);
  if (hit === void 0) return void 0;
  if (hit.cycle !== checkinCycleKey(provider, nowMs)) {
    cache.delete(provider);
    return void 0;
  }
  if (hit.failed && hit.retryAtMs > nowMs) return hit;
  if (hit.failed) {
    cache.delete(provider);
    return void 0;
  }
  return hit;
}
function setCachedCheckin(provider, value, failed, nowMs = Date.now()) {
  cache.set(provider, {
    cycle: checkinCycleKey(provider, nowMs),
    retryAtMs: failed ? nowMs + CHECKIN_ERROR_RETRY_MS : 0,
    failed,
    value
  });
}
function invalidateCheckinCache(provider) {
  if (provider === void 0) cache.clear();
  else cache.delete(provider);
}

// panel/checkin-select.ts
function pickRepresentativeAccount(withToken, index) {
  if (index !== void 0) {
    const hit = withToken.find((a) => a.index === index);
    return hit ? { account: hit, reason: null } : { account: null, reason: `账号序号不存在: ${String(index)}` };
  }
  const enabled = withToken.filter((a) => a.enabled);
  const chosen = enabled[0] ?? withToken[0] ?? null;
  return { account: chosen, reason: chosen ? null : "该渠道没有带令牌的凭据,无法查询签到" };
}
function claimTargetsOf(accounts, index) {
  if (index !== void 0) {
    const targets = accounts.filter((a) => a.index === index);
    return targets.length > 0 ? { targets, reason: null } : { targets: [], reason: `账号序号不存在: ${String(index)}` };
  }
  return { targets: accounts, reason: null };
}

// core/connectors/workbuddy-at-rest.ts
import { createDecipheriv, createHash as createHash3 } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync as existsSync2, readFileSync as readFileSync2 } from "node:fs";
import { homedir as homedir2, platform as platform2 } from "node:os";
import { join as join2 } from "node:path";
var WORKBUDDY_AUTH_FILE_ENV = "WORKBUDDY_AUTH_FILE";
var WORKBUDDY_APP_EXECUTABLE_ENV = "WORKBUDDY_APP_EXECUTABLE";
var AAD_DOMAIN = Buffer.from("WB-AAD\0", "ascii");
var FORMAT_FIELD = "WBEV1";
var FRAMING_CODE_FIELD = 2;
var SYMMETRIC_SCHEME = "sym-v1";
var AT_REST_KEY_FAILURE_TTL_MS = 6e4;
var AT_REST_KEY_TIMEOUT_MS = 1e4;
var LOGGER_GET_SOURCE = "try{process.stdout.write(process._linkedBinding('electron_browser_workbuddy_storage').loggerGet())}catch(e){process.exitCode=3;process.stderr.write(String(e&&e.message||e))}";
var WorkbuddyAtRestError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "WorkbuddyAtRestError";
    this.code = code;
  }
};
function encodeUint32(value) {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(value >>> 0);
  return buf;
}
function encodeLengthPrefixed(value) {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([encodeUint32(bytes.length), bytes]);
}
function fieldAad(keyId, suite) {
  return Buffer.concat([
    AAD_DOMAIN,
    Buffer.from([1]),
    encodeLengthPrefixed(FORMAT_FIELD),
    encodeLengthPrefixed(SYMMETRIC_SCHEME),
    encodeUint32(suite),
    encodeLengthPrefixed(keyId),
    Buffer.from([FRAMING_CODE_FIELD]),
    Buffer.from([0]),
    Buffer.from([0])
  ]);
}
function deriveAtRestKey(payload) {
  return createHash3("sha256").update(payload.atRestSecretKey, "utf8").digest();
}
function deriveAtRestKeyId(key) {
  return createHash3("sha256").update(key).digest("hex").slice(0, 16);
}
function isEncryptedFieldWrapper(value) {
  if (!value || typeof value !== "object") return false;
  const v = value;
  return v.$wbEncrypted === 1 && typeof v.envelope === "string" && v.envelope.length > 0;
}
function openEncryptedField(field, key) {
  let env;
  try {
    env = JSON.parse(Buffer.from(field.envelope, "base64").toString("utf8"));
  } catch {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据信封不是合法 base64/JSON");
  }
  const suite = typeof env.suite === "number" ? env.suite : Number(env.suite);
  const keyId = typeof env.keyId === "string" ? env.keyId : "";
  if (!Number.isFinite(suite) || suite !== 1) {
    throw new WorkbuddyAtRestError("decrypt-failed", `不支持的加密套件 suite=${String(env.suite)}`);
  }
  if (!keyId || typeof env.nonce !== "string" || typeof env.authTag !== "string" || typeof env.ciphertext !== "string") {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据信封缺字段(nonce/authTag/ciphertext/keyId)");
  }
  const derivedId = deriveAtRestKeyId(key);
  if (derivedId !== keyId) {
    throw new WorkbuddyAtRestError(
      "decrypt-failed",
      `密钥不匹配(信封 keyId=${keyId},当前 App 派生=${derivedId});WorkBuddy 可能升级过,重启客户端后再试`
    );
  }
  const nonce = Buffer.from(env.nonce, "base64");
  const tag = Buffer.from(env.authTag, "base64");
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new WorkbuddyAtRestError("decrypt-failed", `信封 nonce/tag 长度异常(${nonce.length}/${tag.length})`);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(fieldAad(keyId, suite));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(env.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据解密失败(GCM 校验不过;App 升级换密钥后需重启客户端)");
  }
}
function openCredentialField(value, key) {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (isEncryptedFieldWrapper(value)) return openEncryptedField(value, key).trim();
  return null;
}
function workbuddyAuthFileCandidates(deps = {}) {
  const env = deps.env ?? process.env;
  const explicit = env[WORKBUDDY_AUTH_FILE_ENV]?.trim();
  if (explicit) return [explicit];
  const platformName = deps.platformName ?? platform2();
  const home = homedir2() ?? "";
  const rel = join2("CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info");
  const out = [];
  if (platformName === "win32") {
    const local = env.LOCALAPPDATA?.trim() || (home ? join2(home, "AppData", "Local") : "");
    const roaming = env.APPDATA?.trim() || (home ? join2(home, "AppData", "Roaming") : "");
    if (local) out.push(join2(local, rel));
    if (roaming) out.push(join2(roaming, rel));
  } else if (platformName === "darwin") {
    if (home) out.push(join2(home, "Library", "Application Support", rel));
  } else if (home) {
    out.push(join2(home, ".config", rel));
  }
  if (home) out.push(join2(home, ".workbuddy", "auth", "workbuddy-desktop.info"));
  return out.filter((p, i) => out.indexOf(p) === i);
}
function findWorkbuddyAuthFile(deps = {}) {
  const exists = deps.exists ?? existsSync2;
  return workbuddyAuthFileCandidates(deps).find((p) => exists(p)) ?? null;
}
function parseWorkbuddyAuthFile(text) {
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件不是合法 JSON");
  }
  const root = parsed ?? {};
  const auth = root.auth ?? root;
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件结构不认识(不是对象)");
  }
  for (const key of ["account", "accounts", "allAccounts"]) {
    if (auth[key] === void 0 && root[key] !== void 0) {
      auth[key] = root[key];
    }
  }
  return auth;
}
function readWorkbuddyAuthFile(path, deps = {}) {
  const readText = deps.readText ?? ((p) => readFileSync2(p, "utf8"));
  let text;
  try {
    text = readText(path);
  } catch (err) {
    throw new WorkbuddyAtRestError("auth-unreadable", `读不到 WorkBuddy 登录态文件:${path}(${err.message})`);
  }
  try {
    return parseWorkbuddyAuthFile(text);
  } catch (err) {
    if (err instanceof WorkbuddyAtRestError) {
      throw new WorkbuddyAtRestError(err.code, `${err.message}:${path}`);
    }
    throw err;
  }
}
function hasEncryptedFields(auth) {
  return [auth.accessToken, auth.refreshToken, auth.nickname, auth.accountName].some((v) => isEncryptedFieldWrapper(v));
}
function appExeCandidates(env) {
  const home = homedir2() ?? "";
  const out = [];
  const local = env.LOCALAPPDATA?.trim() || (home ? join2(home, "AppData", "Local") : "");
  const pf = env.ProgramFiles?.trim() || "";
  const pf86 = env["ProgramFiles(x86)"]?.trim() || "";
  const names = ["WorkBuddy", "WorkBuddy AI"];
  for (const root of [local ? join2(local, "Programs") : "", pf, pf86]) {
    if (!root) continue;
    for (const name of names) out.push(join2(root, name, "WorkBuddy.exe"));
  }
  return out;
}
function parseWorkbuddyRegistryPaths(output) {
  const out = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^(DisplayIcon|InstallLocation)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line);
    if (!m) continue;
    const value = m[2].trim().replace(/^"|"$/g, "").replace(/,\s*\d+$/, "");
    if (!value) continue;
    out.push(/\.exe$/i.test(value) ? value : join2(value, "WorkBuddy.exe"));
  }
  return out;
}
function findWorkbuddyAppExecutable(deps = {}) {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync2;
  const platformName = deps.platformName ?? platform2();
  const explicit = env[WORKBUDDY_APP_EXECUTABLE_ENV]?.trim();
  if (explicit && exists(explicit)) return explicit;
  if (platformName !== "win32") {
    return null;
  }
  for (const candidate of appExeCandidates(env)) {
    if (exists(candidate)) return candidate;
  }
  const runReg = deps.runReg ?? ((args) => {
    try {
      return execFileSync("reg", args, { encoding: "utf8", windowsHide: true, timeout: 8e3 });
    } catch {
      return "";
    }
  });
  const keys = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall"
  ];
  for (const key of keys) {
    const output = runReg(["query", key, "/s", "/f", "WorkBuddy", "/t", "REG_SZ"]);
    for (const path of parseWorkbuddyRegistryPaths(output)) {
      if (exists(path)) return path;
    }
  }
  return null;
}
var keyCache = /* @__PURE__ */ new Map();
function fetchAtRestKeyPayload(exe, deps = {}) {
  const runApp = deps.runApp ?? ((file, source) => {
    const r = spawnSync(file, ["-e", source], {
      env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
      windowsHide: true,
      timeout: AT_REST_KEY_TIMEOUT_MS,
      encoding: "utf8"
    });
    return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
  });
  const result = runApp(exe, LOGGER_GET_SOURCE);
  const stdout = (result.stdout ?? "").trim();
  if (result.status !== 0 || !stdout) {
    const detail = (result.stderr || "").trim().slice(0, 200);
    throw new WorkbuddyAtRestError(
      "key-unavailable",
      `WorkBuddy 客户端没给出会话密钥(退出码 ${String(result.status)})${detail ? `:${detail}` : ""};确认 WorkBuddy 已安装且登录过,或用 WORKBUDDY_APP_EXECUTABLE 指定可执行文件`
    );
  }
  let payload;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new WorkbuddyAtRestError("key-unavailable", "WorkBuddy 客户端返回的会话密钥不是合法 JSON");
  }
  const p = payload ?? {};
  if (p.version !== 1 || typeof p.atRestSecretKey !== "string" || !p.atRestSecretKey) {
    throw new WorkbuddyAtRestError("key-unavailable", "WorkBuddy 会话密钥结构不认识(version/atRestSecretKey 不符)");
  }
  return { version: 1, atRestSecretKey: p.atRestSecretKey };
}
function readAtRestKey(deps = {}) {
  const exe = findWorkbuddyAppExecutable(deps);
  if (!exe) {
    throw new WorkbuddyAtRestError(
      "no-app-executable",
      "找不到 WorkBuddy 客户端可执行文件(登录态是加密的,必须借客户端自身解密);可用 WORKBUDDY_APP_EXECUTABLE 指定 WorkBuddy.exe 路径"
    );
  }
  const now = Date.now();
  const cached2 = keyCache.get(exe);
  if (cached2) {
    if (cached2.key) return { key: cached2.key, exe };
    if (now - cached2.failedAtMs < AT_REST_KEY_FAILURE_TTL_MS) {
      throw new WorkbuddyAtRestError("key-unavailable", "刚才取 WorkBuddy 会话密钥失败,稍后再试(失败缓存 60 秒)");
    }
  }
  try {
    const payload = fetchAtRestKeyPayload(exe, deps);
    const key = deriveAtRestKey(payload);
    keyCache.set(exe, { key, failedAtMs: 0 });
    return { key, exe };
  } catch (err) {
    keyCache.set(exe, { key: null, failedAtMs: now });
    throw err;
  }
}
function decodeJwtPayload(token) {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? parsed : null;
  } catch {
    return null;
  }
}
function workbuddyRegionOf(domain) {
  const d = String(domain ?? "").toLowerCase();
  if (!d) return "cn";
  return /(^|\.)workbuddy\.cn$|(^|\.)codebuddy\.cn$/.test(d) ? "cn" : "global";
}
function toEpochMsOrNull(value) {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1e3;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? n > 1e12 ? n : n * 1e3 : null;
  }
  return null;
}
function discoverWorkbuddyDesktopAccounts(options = {}) {
  const exists = options.exists ?? existsSync2;
  const authFile = options.authFile?.trim() || findWorkbuddyAuthFile(options);
  if (!authFile) {
    throw new WorkbuddyAtRestError(
      "no-auth-file",
      "未发现 WorkBuddy 本机登录态(已查 %LOCALAPPDATA%\\CodeBuddyExtension\\Data\\Public\\auth\\workbuddy-desktop.info);先在 WorkBuddy 客户端登录,或用 WORKBUDDY_AUTH_FILE 指定 auth 文件"
    );
  }
  if (!exists(authFile)) {
    throw new WorkbuddyAtRestError("no-auth-file", `指定的 WorkBuddy 登录态文件不存在:${authFile}`);
  }
  const auth = readWorkbuddyAuthFile(authFile, options);
  let key = null;
  if (hasEncryptedFields(auth)) {
    key = readAtRestKey(options).key;
  }
  const keyBuffer = key;
  const accessToken = openCredentialField(auth.accessToken, keyBuffer);
  if (!accessToken) {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件里没有 accessToken(先在客户端登录)");
  }
  const refreshToken = openCredentialField(auth.refreshToken, keyBuffer);
  const nickname = openCredentialField(auth.nickname, keyBuffer) ?? openCredentialField(auth.accountName, keyBuffer);
  const domain = typeof auth.domain === "string" && auth.domain.trim() ? auth.domain.trim() : null;
  const claims = decodeJwtPayload(accessToken);
  const claimSub = claims && typeof claims.sub === "string" ? claims.sub : null;
  const claimNick = claims && (typeof claims.nickname === "string" ? claims.nickname : typeof claims.nick_name === "string" ? claims.nick_name : typeof claims.name === "string" ? claims.name : null);
  const username = (nickname ?? claimNick ?? claimSub ?? "").trim() || `workbuddy-${domain ?? "account"}`;
  const accountObj = auth.account && typeof auth.account === "object" && !Array.isArray(auth.account) ? auth.account : {};
  const accountUid = typeof accountObj["uid"] === "string" ? accountObj["uid"].trim() : "";
  const accountUin = typeof accountObj["uin"] === "string" ? accountObj["uin"].trim() : "";
  const accountNickname = openCredentialField(accountObj["nickname"], keyBuffer);
  const uid = (accountUid !== "" ? accountUid : (claimSub ?? "").trim()) || null;
  const uin = accountUin !== "" ? accountUin : null;
  const displayNickname = (accountNickname ?? "").trim() !== "" ? accountNickname.trim() : (nickname ?? claimNick ?? "").trim() !== "" ? (nickname ?? claimNick).trim() : null;
  const tokenExpiresAtMs = toEpochMsOrNull(auth.expiresAt) ?? (claims && typeof claims.exp === "number" ? claims.exp * 1e3 : null);
  const refreshExpiresAtMs = toEpochMsOrNull(auth.refreshExpiresAt);
  const region = workbuddyRegionOf(domain);
  return [
    {
      username,
      uid,
      uin,
      nickname: displayNickname,
      token: accessToken,
      refreshToken,
      region,
      domain,
      tokenExpiresAtMs,
      refreshExpiresAtMs,
      source: "workbuddy-desktop-auth",
      hint: `来源:WorkBuddy 桌面端登录态(${authFile}${key ? ",信封已解密" : ",明文"})${domain ? `, domain=${domain}` : ""}`
    }
  ];
}

// core/connectors/astudio-at-rest.ts
import { join as join3 } from "node:path";
import { homedir as homedir3 } from "node:os";
var AstudioAtRestError = class extends Error {
  code;
  constructor(code, message) {
    super(message);
    this.name = "AstudioAtRestError";
    this.code = code;
  }
};
async function defaultRunReg(root, key, valueName) {
  if (process.platform !== "win32") return null;
  const { execFile } = await import("node:child_process");
  try {
    const out = await new Promise((resolve2, reject) => {
      execFile("reg.exe", ["query", `${root}\\${key}`, "/v", valueName], { encoding: "utf8" }, (err, stdout) => {
        if (err) reject(err);
        else resolve2(stdout);
      });
    });
    const line = out.split(/\r?\n/).find((l) => l.includes(valueName));
    const value = line?.replace(/^\s*.*?REG_(?:SZ|EXPAND_SZ)\s+/, "").trim();
    return value && value !== "" ? value : null;
  } catch {
    return null;
  }
}
async function defaultReadText(path) {
  const { readFile } = await import("node:fs/promises");
  return readFile(path, "utf8");
}
async function defaultExists(path) {
  const { access } = await import("node:fs/promises");
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}
async function astudioSessionCandidates(deps) {
  const env = deps.env ?? process.env;
  const out = [];
  const push = (p) => {
    if (p && p.trim() !== "" && !out.includes(p)) out.push(p);
  };
  const sessionFile = "userdata/astron-session.json";
  push(env["ASTUDIO_SESSION_FILE"]);
  const dataRoot = env["ASTUDIO_DATA_ROOT"];
  if (dataRoot && dataRoot.trim() !== "") push(join3(dataRoot, sessionFile));
  const runReg = deps.runReg ?? defaultRunReg;
  const regRoot = await runReg("HKCU", "Software\\AStudioStorage", "ProductionDataRoot").catch(() => null);
  if (regRoot) push(join3(regRoot, sessionFile));
  const localAppData = env["LOCALAPPDATA"] ?? join3(homedir3(), "AppData", "Local");
  push(join3(localAppData, "Programs", "AStudio Data", sessionFile));
  push(join3(homedir3(), ".acode", "acode", sessionFile));
  return out;
}
function parseAstudioSession(raw, sessionPath) {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw;
  const str = (k) => typeof r[k] === "string" ? String(r[k]) : "";
  const modelBearerToken = str("modelBearerToken");
  const ssoSessionId = str("ssoSessionId");
  const accountId = str("accountId");
  const token = str("token");
  if (!modelBearerToken || !ssoSessionId || !accountId || !token) return null;
  return {
    modelBearerToken,
    ssoSessionId,
    accountId,
    token,
    uid: str("uid") || null,
    banned: r["banned"] === true,
    loginMethod: str("loginMethod") || null,
    loggedInAt: str("loggedInAt") || null,
    mobile: str("mobile") || null,
    sessionPath
  };
}
async function readCandidate(path, deps) {
  try {
    const exists = deps.exists ?? defaultExists;
    if (!await exists(path)) return null;
    const readText = deps.readText ?? defaultReadText;
    const text = await readText(path);
    const json = JSON.parse(text);
    return parseAstudioSession(json, path);
  } catch {
    return null;
  }
}
async function discoverAstudioDesktopAccounts(deps = {}) {
  const candidates = await astudioSessionCandidates(deps);
  const sessions = [];
  for (const path of candidates) {
    const session = await readCandidate(path, deps);
    if (session !== null) sessions.push(session);
  }
  if (sessions.length === 0) {
    throw new AstudioAtRestError("no-session-file", "未找到可用的 AStudio 桌面 session（注册表 DataRoot / 默认目录都没有）");
  }
  return sessions;
}

// panel/constants.ts
var KNOWN_PROTOCOLS = ["openai", "anthropic", "workbuddy", "trae", "sensenova", "minimax", "codearts", "astudio", "responses", "plugin"];
var REQUEST_LOG_CONTENT_MODES = [
  { value: "metadata", label: "仅元数据（不记正文）" },
  { value: "errors", label: "仅失败请求（不记正文）" },
  { value: "structure", label: "记录结构" },
  { value: "off", label: "不记录日志" },
  { value: "full", label: "记录完整正文" },
  { value: "edges", label: "记录正文首尾" }
];
var KIND_BY_PROTOCOL = {
  openai: "endpoint",
  // Anthropic Messages 是**自建端点**(base URL + key),没有签到/额度/账号池,
  // 与 openai 同类 → "endpoint"。
  anthropic: "endpoint",
  workbuddy: "channel",
  trae: "channel",
  sensenova: "channel",
  // MiniMax 有签到/额度/内置模型目录,同样是渠道;2026-11-08 接通聊天转发后
  // 仍是渠道 → 只是多了一条 `/mavis/api/v1/llm/v1/messages` 的站站路径。
  minimax: "channel",
  // CodeArts 是 AK/SK 账号池(一个 AK 一条凭据 + 每账号并发上限 3),
  // 归 "channel";推理走 `snap-access` 的签名网关,签到走 `/v1/ops/*`。
  codearts: "channel",
  // AStudio 有桌面登录态发现、签到和积分池，和 codearts 一样属于账号池渠道；
  // 不登记会被概览当成 endpoint，渠道卡的账号/签到入口都站不来。
  astudio: "channel",
  // 通用 Responses 兼容供应商与 openai/anthropic 同类：base URL + key，没有
  // 签到/额度/账号池，归 endpoint。
  responses: "endpoint",
  plugin: "endpoint"
};
var CH_QUOTA_PROVIDERS = /* @__PURE__ */ new Set(["trae", "workbuddy", "minimax", "codearts", "sensenova", "astudio"]);
var CH_CATALOG_PROVIDERS = /* @__PURE__ */ new Set(["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"]);
var STRATEGY_LABELS = {
  "due-first": "最先到期 Due first",
  random: "随机 Random",
  "usage-balanced": "用量平衡 Usage balanced",
  "ordered-fallback": "按序降级链 Ordered fallback",
  "least-busy": "最少在途 Least busy",
  balanced: "平均使用 Balanced"
};
var CLIENT_CHANNELS = [
  { channel: "workbuddy", description: "WorkBuddy 客户端路径" },
  { channel: "trae", description: "Trae 客户端路径" },
  { channel: "sensenova", description: "SenseNova 客户端路径" }
];
var LDRIVE = typeof process !== "undefined" && process.env && process.env.AS_ONE_CLIENT_DRIVE ? process.env.AS_ONE_CLIENT_DRIVE : "L:";
var CLIENT_INSTALL_ROOTS = [
  { dir: "%LOCALAPPDATA%\\Programs", source: "candidates", label: "%LOCALAPPDATA%\\Programs" },
  { dir: "%PROGRAMFILES%", source: "program-files", label: "C:\\Program Files" },
  { dir: "%PROGRAMFILES(X86)%", source: "program-files-x86", label: "C:\\Program Files (x86)" },
  { dir: "%LOCALAPPDATA%", source: "localappdata", label: "%LOCALAPPDATA%" },
  { dir: LDRIVE + "\\", source: "ldrive", label: LDRIVE + " 盘约定" }
];
var CLIENT_CANDIDATES = {
  // Trae:官方默认 `C:\Program Files\Trae\Trae.exe`;国内版目录名是 `Trae CN`。
  trae: ["Trae\\Trae.exe", "Trae CN\\Trae CN.exe", "Trae.exe"],
  workbuddy: ["WorkBuddy\\WorkBuddy.exe", "WorkBuddy.exe"],
  // sensenova 无 exe 候选表。
  sensenova: []
};
var SETTING_FIELDS = [
  {
    // 对外网关固定端口（src/gateway-port-server.ts 的 readGatewayPort 读取此键；2026-12-17 port 子组件并入网关行）。
    // ⚠️ 用户 m00240/m02265 定案：**只登记 gateway.port，绝不登记 gateway.host** ——
    // host 由网关行中的端口 server 直接读 setting 缺失即用默认 127.0.0.1，不进设置页。
    key: "gateway.port",
    def: "4000",
    kind: "int",
    label: "网关端口",
    min: 1,
    max: 65535,
    section: "gateway"
  },
  {
    // 2026-12-17 用户定案：DSH 模型请求默认走本地 4000 网关（让 bili/bill 识别
    // upstreamOrigin 为 4000）。置 0 = 回退进程内直连（本键缺省按开启处理）。
    key: "gateway.dsh_via_port",
    def: "1",
    kind: "bool",
    label: "DSH 请求经本地网关端口(4000)",
    section: "gateway"
  },
  {
    key: "external_refresh.interval_hours",
    def: "5",
    kind: "float",
    // ⚠️ 单位只在输入框右侧显示一次(UNIT_BY_KEY)。标签里再写「(小时)」就重复了
    // —— 用户 2026-11 定案:要么统一有单位、要么统一没有,不要前后各来一遍。
    label: "外部数据刷新时间（小时）",
    min: 0.1,
    max: 168
  },
  {
    // 统计归并映射表(供应商名):代码读取键 external_usage.provider_renames
    // (src/external-usage-row.ts SETTING_KEYS)。空 {} = 用内置逐条核对表。
    key: "external_usage.provider_renames",
    def: "{}",
    kind: "json",
    label: "外部用量 · 供应商名归并映射"
  },
  {
    // 统计归并映射表(模型名):代码读取键 external_usage.model_renames。
    // 空 {} = 不做模型归并。
    key: "external_usage.model_renames",
    def: "{}",
    kind: "json",
    label: "外部用量 · 模型名归并映射"
  },
  {
    key: "scheduler.rules_p1",
    def: "",
    kind: "json",
    label: "调度规则 · 免费档(priority 1)"
  },
  {
    key: "scheduler.rules_p2",
    def: "",
    kind: "json",
    label: "调度规则 · 有到期时间的档(priority 2)"
  },
  {
    key: "scheduler.rules_p3",
    def: "",
    kind: "json",
    label: "调度规则 · 普通消耗档(priority 3)"
  },
  {
    key: "scheduler.rules_p4",
    def: "",
    kind: "json",
    label: "调度规则 · 高峰低优先(priority 4)"
  },
  {
    key: "scheduler.rules_p0",
    def: "",
    kind: "json",
    label: "调度规则 · 禁用档(priority 0)"
  },
  {
    key: "scheduler.window_profiles",
    def: "",
    kind: "json",
    label: "命名时段配置(星期 + 时段)"
  },
  {
    key: "scheduler.cooldown_overrides",
    def: "",
    kind: "json",
    label: "供应商级冷却覆盖(分钟)"
  },
  {
    key: "scheduler.pin_seconds",
    def: "900",
    kind: "float",
    label: "会话粘性时长（秒）",
    min: 0,
    max: 86400
  },
  // (fast-due-first 的五个设置项 fast.ttft_max_ms / fast.ttft_exclude_ratio /
  //  fast.ttft_off_at / fast.ttft_on_at / fast.first_token_timeout_ms 已随
  //  策略于 2026-12-12 整体移除;getSettings 只按本表播种,库里残留的 fast.*
  //  键读不到即等价不存在。)
  {
    key: "retry.base_backoff_s",
    def: "1",
    kind: "float",
    label: "初始退避（秒）",
    min: 0.05,
    max: 60
  },
  {
    key: "retry.max_backoff_s",
    def: "15",
    kind: "float",
    label: "最大退避（秒）",
    min: 0.05,
    max: 300
  },
  {
    key: "retry.jitter_ratio",
    def: "0.2",
    kind: "float",
    label: "抖动比例（0-1）",
    min: 0,
    max: 1
  },
  // ── 2026-12-16 用户定案「429 重试策略仅按我提供的配置方法,按设定间隔重试」──
  // ⚠️ 429 的四项全局等待参数(floor/base/cap/factor)已**从面板移除**:429 的
  // 等待间隔改由**规则里的 `action.cooldown` 秒数**决定(规则命中即终审),没配
  // 规则走通用退避。
  // ── 2026-12-17 用户定案「精简重试策略」:以下五项已移除(死开关不留)──
  // - `retry.max_failover_attempts`(直连换档次数上限)→ maxAttempts 统一为
  //   `max(策略上限, 链长)`;
  // - `retry.rate_limit_max_retries`(429 同端点重试上限)→ 跟随 maxAttempts;
  // - `retry.logical_switch_delay_s`(逻辑模型换档间隔)→ 固定无间隔;
  // - `retry.factor`(退避递增倍数)→ 固定 2;
  // - `retry.reset_deadline_min_lead_s`(到期前最少提前)→ 机制已删,reset_deadline
  //   不再参与 shouldRetry 裁决。
  // 库里残留的旧键不再被读取(沿用 fast.* 先例:读不到即等价不存在)。
  {
    key: "retry.max_honored_retry_after_s",
    def: "24",
    kind: "int",
    label: "上游 Retry-After 最长采纳（小时）",
    min: 0,
    help: ""
  },
  {
    key: "retry.codes",
    def: "timeout,connection,429,500,502,503,504",
    kind: "str",
    // 2026-12-15 用户定案:label 从「可重试错误码(全局兜底)」改为
    // 「默认可重试错误」(单行)。help 长文案按 2026-12-17 EditHere 批注删空。
    label: "默认可重试错误",
    help: "",
    // 候选提示(2026-12-15「可配置 ≠ 看得懂」):错误族 + 常见状态码。
    // 走 SuggestionInput(可搜索弹层)—— 设置页禁用原生 datalist。
    // ⚠️ 2026-12-17 EditHere 批注:这里是**多个值**(逗号清单)不是单个值,
    // 页面用 MultiValueInput(chip + 输入框)渲染,对外仍输出逗号拼接串。
    many: true,
    suggestions: [
      { value: "rate_limit", label: "rate_limit(限流)" },
      { value: "timeout", label: "timeout(超时)" },
      { value: "connection", label: "connection(连接失败)" },
      { value: "bad_request", label: "bad_request(请求被拒)" },
      { value: "auth", label: "auth(鉴权失败)" },
      { value: "upstream", label: "upstream(上游故障)" },
      { value: "quota_exhausted", label: "quota_exhausted(额度耗尽)" },
      { value: "429", label: "429(限流)" },
      { value: "500", label: "500" },
      { value: "502", label: "502" },
      { value: "503", label: "503" },
      { value: "504", label: "504" },
      { value: "401", label: "401" },
      { value: "403", label: "403" },
      { value: "400", label: "400" }
    ]
  },
  // ── 敏感信息（API key）占位替换（用户 2026-12-17 定案「主要识别替换 apikey」）──
  // 语义：本地把 prompt / 工具参数里的 API key 换成 `{{API_KEY_xxx}}` 再发上游；
  // 上游回复里的占位符换回真值；原值只在进程内存，日志/统计只记类型+长度+前后缀。
  // ⚠️ 默认开关开、fail-closed 开：脱敏逻辑异常时拒绝请求，绝不把明文发出去。
  {
    key: "redact.enabled",
    def: "1",
    kind: "bool",
    label: "API key 占位替换",
    help: "本地识别 prompt 与工具调用参数里的 API key，换成占位符后再发上游；上游回复里的占位符会自动换回真值，Agent 拿到的仍是真 key。原值只存在进程内存，不会落盘。"
  },
  {
    key: "redact.extra_patterns",
    def: "",
    kind: "json",
    label: "脱敏额外规则",
    help: '用户自定义正则，JSON 数组，每项 {"name":"规则名","pattern":"正则"}。坏条目会跳过并在日志里提示；内置规则（OpenAI/Anthropic/GitHub/Google/AWS/JWT/Bearer/PEM 等）始终生效。'
  },
  {
    key: "redact.allowlist",
    def: "",
    kind: "str",
    label: "脱敏白名单",
    help: "从不脱敏的字面量或正则，按换行或逗号分隔；命中则不替换（用于误伤保护，例如已知的公开示例 key）。"
  },
  {
    key: "redact.fail_closed",
    def: "1",
    kind: "bool",
    label: "脱敏失败时拒绝请求",
    help: "默认开启：脱敏逻辑异常时直接拦下请求（5xx），绝不把可能含明文 key 的请求发出去。关闭后异常时按原样转发（fail-open，风险自负）。"
  },
  {
    // 每供应商重试与冷却策略(2026-12-15,docs/provider-retry-policy-task.md §3.1)。
    // ⚠️ 键名必须与引擎(core/scheduler/retry-policy.ts 的
    // SETTING_RETRY_PROVIDER_POLICIES)一字不差 —— 引擎只读这一个键。
    // ⚠️ **编辑入口不在设置页**(用户 2026-12-15 定案:逐供应商设置跟供应商走):
    // 渠道页(ChannelPage)与兼容供应商页(ProvidersPage)里的
    // ProviderRetryCooldown 组件读写本键。这里登记是为了让 getSettings 能读到
    // 该键(设置页的「重试策略」卡只渲染显式 pick 的字段,不会多出一个 JSON 框),
    // 同时保留 API 读写通路。空串 = 未配置(零行为变化,任务卡 §五「默认 = 当前行为」)。
    key: "retry.provider_policies",
    def: "",
    kind: "json",
    // label 单行(140px 标签列折行会破坏整列节奏,同 retry.logical_max 的教训)。
    label: "每供应商重试与冷却策略",
    // 2026-12-15「顺序可见化」:help 自包含(用户在界面上看不到 docs/)。
    help: "渠道页/兼容供应商页配置；按数组序首个命中，内置规则（封号等）优先且不可覆盖；四项全空的不限条件规则会匹配该供应商的一切错误，建议放最后。"
  },
  {
    key: "retry.logical_max",
    def: "1",
    kind: "int",
    // 标签保持单行(用户 2026-11):「(作为逻辑模型成员)」在 140px 标签列里会
    // 折成两行把行高撑到 64px,破坏整列的垂直节奏。
    label: "最大重试次数（逻辑）",
    min: 1,
    max: 20
  },
  {
    key: "retry.real_max",
    def: "10",
    kind: "int",
    label: "最大重试次数（次）",
    min: 0
  },
  {
    // ⚠️ 2026-12-15 用户定案:设置页**不再露出**这一项 —— 泛用冷却兜底由引擎
    // 自动处理(规则没匹配时用本键的值,缺省 15 分钟)。键在引擎里继续生效:
    // `RetryPolicy.of` 与 router.globalCooldownFloorS() 都读它,缺值播种 15。
    // hidden 只前端隐藏,getSettings/saveSettings 仍认它(API/脚本可读写)。
    key: "retry.logical_cooldown",
    def: "15",
    kind: "int",
    label: "逻辑模型冷却（分钟）",
    min: 1,
    max: 1440,
    hidden: true
  },
  // ⭐ 2026-10-18 重进设置页(同批改动):键名前缀是 `real` 但**归在 retry 段
  // 渲染** —— 它与 retry.* 同一决策语境。段名只是展示分组,不影响键本身。
  //
  // ⚠️ 2026-11-18 语义变更(用户定案):它现在表达**整个请求的总尝试时间**,
  // 不再是「单次上游调用愿意等多久」。所有换档 / 重试 / 连接器内部的 429
  // 等待都从这一个预算里扣；单次连接的超时取「剩余总预算」。
  {
    key: "real.wait_budget_s",
    def: "60",
    kind: "float",
    label: "请求总超时时间（秒）",
    min: 0,
    max: 3600,
    section: "retry"
  },
  // ⚠️ 2026-11-09 用户定案:「WorkBuddy 账号最小请求间隔」**不再是设置项** ——
  // 写死在 `@as-one/core/router/account-throttle` 的 `ACCOUNT_MIN_INTERVAL_MS`
  // (4 秒,抖动 25%)。它是账号安全下限,不是使用偏好:做成设置项意味着能被
  // 调成 0(关掉节流),而那正是导致 11140 封号、凭据被物理删除的行为。
  {
    key: "ui.recent_limit",
    def: "50",
    kind: "int",
    label: "实时日志最大显示条数",
    min: 1,
    max: 500
  },
  {
    // 侧栏面板显示开关（用户 m02265/m02331 定案：设置页登记 +「其他」tab 显式渲染）。
    key: "ui.sidebar_enabled",
    def: "1",
    kind: "bool",
    label: "显示侧栏面板"
  },
  // ── 重路由车道(辅助请求换模型) ────────────────────────────────────────
  // 键名与 `src/reroute.ts` 的 REROUTE_SETTING_KEYS 逐字对应;**默认空 = 不重路由**。
  // 值填 as-one 里的抽象模型名(逻辑模型名),例如 free。
  {
    key: "route.compact",
    def: "",
    kind: "str",
    label: "压缩摘要"
  },
  {
    key: "route.vision",
    def: "",
    kind: "str",
    label: "图片解析(必须能看图)"
  },
  {
    key: "route.session_title",
    def: "",
    kind: "str",
    label: "会话标题"
  },
  // ── 站站图片压缩 ──────────────────────────────────────────────────────
  // 用户 2026-12-13 定案：设置页**不再暴露**图片压缩三项。
  // 压缩只对 codearts 固定开启，最长边 1568 / 总量预算 6 MiB 全部写死在
  // `src/image-compress.ts`（IMAGE_COMPRESS_DEFAULTS），不再有设置键、
  // 也不再从 setting 表读 —— 少一条「改了没人读」的死开关。
  // ── 嵌入式组件:压缩增强(src/components/compaction) ───────────────────
  //
  // ⚠️ 2026-11 用户定案:压缩增强**不再是独立卡片**,只保留「压缩模式」一个下拉,
  // 并进「辅助请求路由」卡。其余三项全部退役:
  //   - `compaction.enabled`   → 恒启用(路由卡里选了逻辑模型就生效);
  //   - `compaction.logicalModel` → 复用同卡的 `route.compact`(逻辑模型名,一一真源);
  //   - `compaction.tiers`     → 由该逻辑模型的 members 自动推导。
  // 用户原话:「逻辑模型和压缩模式已经提供了所有信息」。
  {
    key: "compaction.promptMode",
    def: "default",
    kind: "enum",
    label: "压缩模式",
    options: [
      // 2026-11 用户定案文案：「一次完成」强调 DSH 原生行为，
      // 「带锚点分块-合并」「分块-合并」直接描述做法（不再站现英文 quilt）。
      { value: "default", label: "一次完成（DSH 默认方式）" },
      { value: "anchored", label: "带锚点分块-合并" },
      { value: "quilt", label: "分块-合并" }
    ],
    section: "compaction"
  },
  {
    // magpie / OpenCode 插件桥（用户 m02230 定案「都做」）：provider id → 插件
    // 配置。spec 是插件目录或入口文件（相对路径按 as-one dataDir 解析），其余
    // 字段可选。改完需要重启 DSH —— 宿主在 setup 阶段预载插件并缓存 hooks。
    // 空 {} = 不加载任何插件，plugin 协议 provider 会明确报「未加载插件钩子」。
    key: "plugin.providers",
    def: "{}",
    kind: "json",
    label: "magpie 插件桥配置（provider → spec/modelMap）",
    section: "plugin"
  },
  {
    // Trae 签到多账号独立设备号（2026-12-16 用户需求）。
    // ⚠️ 键名与 core/connectors/trae.ts 的
    // TRAE_CHECKIN_DERIVED_DEVICE_SETTING_KEY 一字不差（插件侧读同一键）。
    // 开启后：签到接口按「本机号+账号」派生稳定互异的 16 位数字设备号
    // （上游按设备每天发一次签到奖励，同机多账号共用真机指纹时只有第一个
    // 能领）；模型/额度/目录请求不受影响。默认关 = 行为逐字不变。
    // ⚠️ 2026-12-19 用户定案「放到 trae 渠道页」：设置页**不再渲染**本项
    //（原单列 "checkin" 卡随本项移出而整体消失），开关改在 Trae 渠道卡内
    //（panel-ui/pages/models/ChannelPage.tsx，只对 provider === "trae" 渲染）。
    // hidden 只前端隐藏：getSettings/saveSettings 仍认它（API/脚本可读写），
    // 键、默认值 "0"、help 文案一字不变 —— 纯搬家，不改语义不改默认值。
    key: "trae.checkin.derived_device_id",
    def: "0",
    kind: "bool",
    label: "Trae 签到多账号独立设备号",
    help: "开启后签到接口为每个账号派生互不相同的稳定设备号（与桌面客户端同形），本机多个 Trae 账号每天都能各自领取签到奖励；关闭时与默认行为完全一致。仅影响签到，不影响模型请求。",
    hidden: true
  }
];
var BOT_SETTING_FIELDS = [
  // SnowLuma（OneBot v11）托管配置已彻底移除（用户 m11099/m11110 定案，
  // 2026-12-01）：bot.channel.snowLuma.* 四个字段连同 bot-channel 行的托管逻辑
  // 一起下线，表里不再登记；QQ 通道改走官方机器人（bot.channel.qqbot.*）。
  // Yunzai 托管(src/bot-mhy-row.ts)。
  // 2026-12-05 修正：默认值原指向 `D:\projects\bot\yunzai-qqbot\app`（2026-11-30 目录
  // 迁移**之前**的老位置）。迁移后统一在 `~/.as-one/runtimes/yunzai/app`，与
  // `src/bot-mhy-row.ts` 的 `defaultYunzaiDir()` 同口径。
  // 说明：这里只是「缺键时的播种值」，既有安装态的库里早已存着真实路径，不受影响。
  {
    key: "bot.mhy.yunzai.dir",
    def: "C:\\Users\\Administrator\\.as-one\\runtimes\\yunzai\\app",
    kind: "str",
    label: "目录"
  },
  {
    key: "bot.mhy.yunzai.port",
    def: "2536",
    kind: "int",
    label: "端口",
    min: 1,
    max: 65535
  },
  {
    key: "bot.mhy.yunzai.autoStart",
    def: "1",
    kind: "bool",
    label: "自启动"
  },
  {
    key: "bot.mhy.yunzai.heartbeatMs",
    def: "60000",
    kind: "int",
    label: "心跳间隔（毫秒）",
    min: 5e3,
    max: 36e5
  },
  {
    key: "bot.mhy.signin.enabled",
    def: "1",
    kind: "bool",
    label: "签到 · 启用"
  },
  {
    key: "bot.mhy.signin.time",
    def: "00:02",
    kind: "str",
    label: "签到 · 时刻（HH:MM）"
  },
  // 自动签到按 ck / ltuid 识别（用户 2026-12-01 定案 batch5 §C2）：JSON 数组字符串
  // （形如 `["309046837","470965129"]`），空数组 = 不签到。旧白名单 signQQList 只作兼容回退。
  {
    key: "bot.mhy.signin.ltuids",
    def: "[]",
    kind: "json",
    label: "自动签到账号（ltuid）"
  },
  // yunzai supervisor 的只读诊断（compact-fix 在 G 项写入）：页面只展示，不提供编辑入口。
  // 形如「未运行（启动失败：Cannot find package 'log4js'）」，空 = 还没诊断站结果。
  {
    key: "bot.mhy.yunzai.status",
    def: "",
    kind: "str",
    label: "进程状态"
  },
  // ── Bot 设置页改造（docs/bot-settings-page-impl.md「一」，2026-12-01）──
  // Yunzai 卡：主人 / 独立通知目标 / 聊天人设 / 聊天工作区。后端 resolveConfig
  // 读这四键；notify.targets 空数组=尊重删空，缺键=回退全局 bot.notify.targets。
  {
    key: "bot.mhy.master",
    def: "",
    kind: "str",
    label: "主人 QQ"
  },
  // 主人 openid（batch5 §F 主人绑定卡的数据源；认主时由 QQ 私聊 `#绑定` 写入，
  // 设置页只做「解除绑定」这一个写口 —— 写空字符串即解除，下次认主重新写入）。
  {
    key: "bot.owner.openid",
    def: "",
    kind: "str",
    label: "主人 openid"
  },
  {
    // Yunzai 独立通知目标（历史键）。用户 2026-12-04 定案：通知只发私聊 —— QQ 官方
    // 机器人没有「群主动消息」权限，往群里主动推消息会被平台拒（2026-12-04 实测
    // 40034105），所以群不能作为通知目标；本键已不在设置页投影（SettingsPanel 过滤），
    // 且签到通知只发主人私聊（src/bot-mhy-row.ts:655），历史群条目不再有投递效果。
    // ⚠️ 只约束「通知目标」，**与群聊绑定无关**：群里仍可 /绑定、仍能 @ 机器人提问。
    key: "bot.mhy.notify.targets",
    def: "[]",
    kind: "json",
    label: "通知接收目标（仅私聊）"
  },
  {
    key: "bot.mhy.persona",
    def: "",
    kind: "str",
    label: "聊天人设文件（空=不注入）"
  },
  {
    key: "bot.mhy.workspace",
    def: "",
    kind: "str",
    label: "聊天工作区（空=不自动建会话）"
  },
  // 聊天会话工作区（用户 2026-12-01 定案 batch5 §D1）：原 `bot.mhy.workspace` 是
  // yunzai 专用，新键改成**所有机器人**的聊天会话工作区（自动建会话按 <根>/dsh、
  // <根>/yunzai 分子目录）。旧键保留在后端兼容读（新键非空优先），设置页不再投影它。
  {
    key: "bot.chat.workspace",
    def: "",
    kind: "str",
    label: "聊天会话工作区"
  },
  {
    // 聊天会话默认模型（用户 2026-12-08 定案）：聊天模式自动建会话成功后设的模型，
    // 值为 `provider/model`，留空 = 跟随
    // DSH 默认模型。应用逻辑在 src/bot-chat-default-model.ts（compact-fix），
    // 键名与语义不动；设置页只投影本键，不引入第二真源。
    key: "bot.chat.default_model",
    def: "",
    kind: "str",
    label: "聊天会话默认模型"
  },
  // 图片留存（用户 2026-12-02 定案）：机器人收到图片下载到 ~/.as-one/media，
  // 两个维度各自独立、超站即删最早的：`bot.media.keep.count` 最多保留多少张
  // （0 = 不限），`bot.media.keep.days` 最多保留多少天（0 = 不限）。
  // 清理在下一次下载成功后执行一次；页面校验用 sanitizeBoundedInt：
  // 非法/越界回落默认值，不拒绝提交。
  {
    key: "bot.media.keep.count",
    def: "200",
    kind: "int",
    label: "图片最大张数",
    min: 0,
    max: 1e5
  },
  {
    key: "bot.media.keep.days",
    def: "0",
    kind: "int",
    label: "图片最长保留天数",
    min: 0,
    max: 3650
  },
  // ── 双机器人并存（docs/bot-settings-batch2-task.md「一」，2026-12-01）──
  // dsh 机器人（原 SL，1906587396）凭据 + 聊天人设；yunzai 机器人（1905667918）
  // 凭据。凭据只存 bot_setting / UI，绝不写死代码或测试。
  {
    // 行标签去重（用户 2026-12-01 EditHere 第 1 张标注 2/3）：机器人账号卡的 H3 已写明
    // dsh / yunzai，标签再带通道前缀会挤压控件，这里只留字段名。
    key: "bot.channel.qqbot.appId",
    def: "",
    kind: "str",
    label: "AppID"
  },
  {
    key: "bot.channel.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret"
  },
  {
    key: "bot.channel.qqbot.persona",
    def: "deepseek-qq.md",
    kind: "str",
    label: "dsh 聊天人设（default: deepseek-qq.md）"
  },
  // 群号 → group_openid 映射已改为**自动维护**（用户 2026-12-01 第三批定案）：
  // 通道行从收到的群帧里自动登记 group_openid 并持久化到
  // `bot.channel.qqbot.groups`，设置页不再提供人工填写入口，这里也不再投影
  // `bot.channel.qqbot.groupMap`（DB 里的旧值只作一次性迁移来源）。
  // Markdown 回复（用户 2026-12-01 定案）：关闭后一律纯文本；开启时上游拒绝
  // Markdown 会自动降级为纯文本，不需要页面额外处理。
  {
    key: "bot.channel.qqbot.markdown",
    def: "1",
    kind: "bool",
    label: "Markdown 回复"
  },
  // QQ 菜单 / 指令面板 **只读**开关（用户 m21111 / m21115 定案）。
  // as-one 已**移除写菜单/面板的能力**：菜单与指令面板改由用户在 QQ 开发后台网页手动
  // 配置，设置页只读取展示（照配的做）。**键名沿用 bot.commandpanel.enabled**（改名会
  // 让既有安装态的值丢失）；该值现在只作展示，不再触发任何 PUT /v2/menu 或
  // DELETE /v2/panels，也不影响下方的读取。
  {
    key: "bot.commandpanel.enabled",
    def: "1",
    kind: "bool",
    label: "读取 QQ 菜单/面板"
  },
  {
    key: "bot.mhy.qqbot.appId",
    def: "",
    kind: "str",
    label: "AppID"
  },
  {
    key: "bot.mhy.qqbot.secret",
    def: "",
    kind: "str",
    label: "ClientSecret"
  },
  // Markdown 回复（yunzai 机器人，批 4 曾复制自 dsh 通道口径）：用户 2026-12-01 定案：
  // yunzai 通道当前无 markdown 发送能力（一一站站路径是 bot-signin-push.ts 的
  // { msg_type: 0, content } 纯文本，无 markdown 载荷分支），UI 暂不投影，键留作预留。
  // 留着开关但点了没反应比没有更误导；接线需后端另开任务（可复用 sendMarkdownBody）。
  {
    key: "bot.mhy.qqbot.markdown",
    def: "1",
    kind: "bool",
    label: "Markdown 回复"
  },
  // 本地聊天接口令牌（用户 2026-12-01 定案）：yunzai 侧调 POST /as-one/api/bot/chat
  // 时带请求头 x-as-one-bot-token；留空则只允许 127.0.0.1 回环调用。
  {
    key: "bot.api.token",
    def: "",
    kind: "str",
    // 标签只留「令牌」：完整名「本地聊天接口令牌（空=仅回环地址放行）」长于 172px
    // 标签列会压到输入框；回环语义写在页面 hint 里（用户 2026-12-01 标注 5）。
    label: "令牌"
  },
  // 通知目标改由 bot.notify.targets（**仅私聊**多目标，JSON 字符串）提供；
  // 旧 bot.owner.qq 与 bot.mhy.signin.ownerQQ 只做后端兼容，不在设置页再暴露（m08493）。
  // 用户 2026-12-04 定案：通知只发私聊 —— QQ 官方机器人没有「群主动消息」权限，
  // 往群里主动推消息会被平台拒（2026-12-04 实测 40034105），所以群不能作为通知目标，
  // 后端与面板都只保留私聊条目（历史配置里的群条目展示时过滤掉）。
  // ⚠️ 这条只约束「通知目标」，**与群聊绑定无关**：群里仍可 /绑定、仍能 @ 机器人提问。
  {
    key: "bot.notify.targets",
    def: "[]",
    kind: "json",
    label: "Notification Targets"
  },
  // 人设：`bot.persona.path` 不再投影到设置页（用户 2026-12-01 第三批定案，
  // 截图要求移除旧「人设」卡）。**后端仍读该键作为历史兜底**（键存在→注入，
  // 缺失→不注入，见 src/bot-dsh-persona.ts），所以只在 UI 面下线，不删后端读取。
  // 人设能力现由两处承担：bot.channel.qqbot.persona（dsh 聊天）、
  // bot.mhy.persona（yunzai 聊天）；用户 2026-12-04 m25000 定案删档位后，
  // 助理/超级助理的按模式人设与注入开关设置项也一并移除（档位概念已不存在）。
  // 提示音（用户 m07165 定案：音源改为**外部文件路径可配置**，参考 dsh-turn-music
  // 模式；用户 m06946 补充：默认挑生态里用得多的 = dsh-chime 沿用的 opencode
  // 官方三音 done/question/error）。bot-notify 行入队前解析：值 = 内置音名
  // (assets/sounds/)或任意音频文件绝对路径/~ 路径；none = 静音；留空 = 事件同名
  // 内置音（历史行为）。
  {
    key: "bot.chime.enabled",
    def: "1",
    kind: "bool",
    label: "提示音 · 总开关"
  },
  {
    key: "bot.chime.sound.done",
    def: "done",
    kind: "str",
    label: "提示音 · 会话完成（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" }
    ]
  },
  {
    key: "bot.chime.sound.question",
    def: "question",
    kind: "str",
    label: "提示音 · 提问/授权（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" }
    ]
  },
  {
    key: "bot.chime.sound.error",
    def: "error",
    kind: "str",
    label: "提示音 · 站错轮结束（内置名或音频文件路径）",
    suggestions: [
      { value: "none", label: "静音" },
      { value: "done", label: "完成音（opencode bip-bop）" },
      { value: "question", label: "注意音（opencode yup）" },
      { value: "error", label: "错误音（opencode nope）" },
      { value: "bubble", label: "气泡音" },
      { value: "ringtone", label: "叮铃铃（dsh-turn-music）" },
      { value: "notify-turn", label: "回合通知" },
      { value: "notify-intervention", label: "干预通知" }
    ]
  },
  //
  // ── Markdown 长图字体路径（用户 2026-12-06 m25767 定案：「字体放数据目录，
  // 然后字体路径也做设置项，c2落地」）────────────────────────────────
  // 键：bot.md.font.regular / bot.md.font.bold（bot_setting 表，段名 bot.md）。
  // **默认空串 = 自动**：沿用 runtime 现有查找顺序（src/md-image.ts 的
  // userFontPathOf → systemFontPathOf：用户字体目录第一个可用字体 → 系统字体），
  // **不改既有语义**；只有用户显式填路径时才固定到该文件（粗体留空则跟随常规）。
  // 值允许 `~` 开头（与提示音音源同一口径）：**面板写入前会展开成绝对路径**
  // （panel/md-font.ts 的 normalizeFontSettingValue），入库即可直接用；
  // 字体文件不随包分发（OFL），用户自行放进 ~/.as-one/fonts/。
  {
    key: "bot.md.font.regular",
    def: "",
    kind: "str",
    label: "常规字体路径"
  },
  {
    key: "bot.md.font.bold",
    def: "",
    kind: "str",
    label: "粗体字体路径"
  }
];

// panel/channels-methods.ts
async function aggregatePluginCheckinOf(accounts, query) {
  const out = {
    accounts: [],
    checkedIn: 0,
    pending: 0,
    total: 0,
    credits: [],
    errors: 0,
    representative: null,
    unsupported: false
  };
  let unsupportedSeen = false;
  for (const acc of accounts) {
    if (!acc.enabled) continue;
    out.total += 1;
    let r;
    try {
      r = await query(acc.username);
    } catch (err) {
      const error2 = err instanceof Error ? err.message : String(err);
      out.accounts.push({ username: acc.username, checked_in: null, credit: null, streak: null, error: error2 });
      out.errors += 1;
      if (out.representative === null) {
        out.representative = {
          checked_in: null,
          did_checked_in: null,
          daily_credit: null,
          streak_days: null,
          reason: null,
          error: error2,
          outcome: void 0,
          message: null
        };
      }
      continue;
    }
    if (r.supported === false) {
      unsupportedSeen = true;
      continue;
    }
    const claimed = r.outcome === "claimed" || r.outcome === "done";
    const checkedIn = claimed ? true : r.outcome === void 0 || !r.ok ? null : false;
    const credit = claimed && typeof r.credit === "number" && r.credit > 0 ? r.credit : null;
    const streak = typeof r.streak === "number" ? r.streak : null;
    const error = !r.ok ? r.error ?? "插件签到查询失败" : r.outcome === "failed" ? r.message ?? "插件签到失败" : null;
    out.accounts.push({ username: acc.username, checked_in: checkedIn, credit, streak, error });
    if (checkedIn === true) {
      out.checkedIn += 1;
      if (credit !== null) out.credits.push(credit);
    } else if (checkedIn === false) {
      out.pending += 1;
    }
    if (error !== null) out.errors += 1;
    if (out.representative === null) {
      out.representative = {
        checked_in: checkedIn,
        // `did_checked_in` 是「设备今日签过」的语义 —— 插件钩子没有这个区分，
        // 按账号签到结果如实填（= checkedIn），不冒充设备级状态。
        did_checked_in: checkedIn,
        daily_credit: credit,
        streak_days: streak,
        reason: r.outcome === "ineligible" || r.outcome === "inactive" || r.outcome === "captcha" ? r.message ?? null : null,
        error,
        outcome: r.outcome,
        message: r.message ?? null
      };
    }
  }
  out.unsupported = unsupportedSeen && out.total > 0 && out.accounts.length === 0;
  return out;
}
function createChannelsMethods(ctx, deps) {
  const {
    chQuotaCache: chQuotaCache2,
    accountsWithKey,
    autoAdoptTrae,
    catalogCooldownStateOf,
    catalogFetchedAt,
    catalogRows,
    chAwaitCatalog,
    chAwaitQuota,
    chCreditsOf,
    chMaybeFetchQuota,
    channelAccountsOf,
    checkinAccountsOf,
    checkinBaseOf,
    checkinClaimOne,
    doRefreshRun,
    refreshBeforeCheckin,
    getClientPathsImpl,
    mergeCatalog,
    mergedChannelModels,
    modelsSourceOf,
    probeClientPath,
    probeProviderModels,
    rawStrOf,
    refreshAccountsOf,
    refreshInFlight,
    refreshLedger,
    refreshRowBase,
    safeExists,
    serializeReasoningEfforts: serializeReasoningEfforts2
  } = deps;
  function splitChannelModelId(full, fallbackProvider) {
    const slash = full.indexOf("/");
    return slash >= 0 ? { owner: full.slice(0, slash), bare: full.slice(slash + 1) } : { owner: fallbackProvider, bare: full };
  }
  function upsertRealModelRow(pid, bare, spec) {
    const row = ctx.db.realModel.get(pid, bare);
    const name = (spec.name ?? "").trim();
    const vision = spec.vision === void 0 ? void 0 : spec.vision ? 1 : 0;
    const ctxWin = spec.context_window === void 0 ? void 0 : spec.context_window;
    const maxOut = spec.max_output === void 0 ? void 0 : spec.max_output;
    const cat = catalogRows.get(pid)?.get(bare);
    const fallbackCtx = cat?.context_window ?? null;
    const fallbackOut = cat?.max_output ?? null;
    ctx.db.realModel.set({
      provider: pid,
      model: bare,
      name: name !== "" ? name : row?.name ?? bare,
      supports_vision: vision ?? (row?.supports_vision ?? 0),
      max_input_tokens: ctxWin === void 0 ? row?.max_input_tokens ?? fallbackCtx : ctxWin,
      max_output_tokens: maxOut === void 0 ? row?.max_output_tokens ?? fallbackOut : maxOut,
      // 已存在行保留原 hidden:渠道页保存(整批/单行)只动「登记态 + 声明字段」,
      // 不该重置部署页设的 hidden=1(不列入 /v1/models)。否则改个名字/窗口就把
      // 隐藏模型重新推回模型列表(2026-12-19 用户实测)。新行才默认 0。
      // 真正的 hidden 翻转走 setModelExposure 那条明确动作,这里不碰。
      hidden: row?.hidden ?? 0,
      // ⚠️ 2026-11-08:并发是**每凭据**的;老行保留原值,新行按供应商缺省
      // (workbuddy=2,其余 1),别一律写 1。
      concurrency: row && row.concurrency > 0 ? row.concurrency : defaultConcurrencyOf(pid),
      supported_reasoning_efforts: cat === void 0 || cat.reasoning_efforts === null ? row?.supported_reasoning_efforts ?? null : serializeReasoningEfforts2(cat.reasoning_efforts),
      reasoning_allows_off: cat === void 0 || cat.reasoning_allows_off === null ? row?.reasoning_allows_off ?? null : cat.reasoning_allows_off
    });
    return !row;
  }
  async function runCatalogSegment(pid, forced, accounts) {
    const pluginBound = pluginBindingOf(pid) !== void 0;
    if (!pluginBound && !CH_CATALOG_PROVIDERS.has(pid)) {
      return {
        written: 0,
        count: 0,
        message: "模型目录:缺项(该渠道没有 upstream_catalog 的能力声明)",
        missing: ["catalog"],
        errors: {},
        catalog: { status: "missing", reason: "该渠道无上游目录协议", count: 0, source: null }
      };
    }
    if (!pluginBound && accounts.length === 0) {
      return {
        written: 0,
        count: 0,
        message: `模型目录:${pid} 下没有账号,跳过`,
        missing: [],
        errors: {},
        catalog: { status: "skipped", reason: "没有账号", count: 0, source: null }
      };
    }
    const failures = [];
    let count = 0;
    let written = 0;
    let warns = [];
    const pulls = pluginBound ? [accounts[0]?.cred.username ?? ""] : accounts.map((a) => a.cred.username);
    for (const username of pulls) {
      try {
        const res = await chAwaitCatalog(pid, username, forced);
        const pdef = ctx.registry.getProvider(pid);
        count = mergeCatalog(pid, res.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid);
        warns = res.warnings;
        written += 1;
        break;
      } catch (err) {
        failures.push(`${username}:${err instanceof Error ? err.message : String(err)}`);
      }
    }
    const allFailed = failures.length === pulls.length;
    const catalog = allFailed ? { status: "failed", reason: failures[0] ?? "全部账号失败", count: 0, source: null } : { status: "ok", reason: `上游 ${count} 个模型,已写入库`, count, source: "api" };
    const message = allFailed ? `模型目录没拉到(${failures[0] ?? "全部账号失败"})` : `模型目录 ${count} 个(来源:上游 API)${warns.length > 0 ? `(降级:${warns[0]})` : ""}`;
    return { written, count, message, missing: [], errors: {}, catalog };
  }
  async function runCheckinSegment(pid, accounts) {
    const protocol = ctx.registry.getProvider(pid)?.protocol?.toLowerCase() ?? "";
    const checkinCapable = checkinSupported(protocol);
    const summary = {
      supported: checkinCapable,
      claimed: 0,
      already: 0,
      skipped: 0,
      failed: 0,
      credit: 0,
      errors: [],
      message: null
    };
    let part = null;
    if (checkinCapable) {
      if (accounts.length === 0) {
        summary.message = `${pid} 下没有账号,跳过签到`;
      } else {
        try {
          const claim = await methods.checkinClaim(pid, true);
          const rows = claim.accounts ?? [];
          summary.claimed = rows.filter((r) => r.status === "claimed").length;
          summary.already = rows.filter((r) => r.status === "already").length;
          summary.skipped = rows.filter((r) => r.status === "skipped").length;
          summary.failed = rows.filter((r) => r.status === "failed").length;
          summary.credit = rows.reduce((s, r) => s + Number(r.credit ?? 0), 0);
          summary.errors = rows.filter((r) => r.status === "failed").map((r) => String(r.message ?? "").slice(0, 300));
          const persistFailed = rows.filter(
            (r) => typeof r.persist_warning === "string" && r.persist_warning !== ""
          );
          if (persistFailed.length > 0) {
            summary.message = `签到成功但 ${persistFailed.length} 个账号的领取时刻落库失败（额度到期时间可能不准）：${persistFailed[0].persist_warning.slice(0, 200)}`;
          }
        } catch (err) {
          summary.message = `签到失败:${err instanceof Error ? err.message : String(err)}`.slice(0, 300);
        }
      }
      if (summary.message) {
        part = summary.message;
      } else if (summary.claimed > 0) {
        const tail = summary.credit > 0 ? `,共 ${summary.credit} 积分` : "";
        part = `已签到领取 ${summary.claimed} 个账号${tail}`;
      } else if (summary.already > 0) {
        part = `今日已签到(${summary.already} 个账号,无需重复领取)`;
      } else if (summary.failed > 0) {
        part = `签到失败:${summary.errors[0] ?? "未知原因"}`;
      } else {
        part = "该渠道今日未领取(各账号被跳过,原因见渠道页各行)";
      }
    }
    return { summary, part };
  }
  async function runQuotaSegment(pid, forced, accounts) {
    const errors = {};
    if (!CH_QUOTA_PROVIDERS.has(pid)) {
      return {
        probed: 0,
        written: 0,
        message: "额度:缺项(该渠道无额度协议,仅 trae/workbuddy 有)",
        missing: ["quota"],
        errors,
        quota: { status: "missing", reason: "该渠道无额度协议" }
      };
    }
    if (accounts.length === 0) {
      return {
        probed: 0,
        written: 0,
        message: `${pid} 下没有账号,跳过额度`,
        missing: [],
        errors,
        quota: { status: "skipped", reason: "没有账号" }
      };
    }
    const probed = accounts.length;
    let written = 0;
    let noExpiry = 0;
    for (const acc of accounts) {
      const snap = await chAwaitQuota(pid, acc.cred.username, forced);
      const hasExpiry = snap !== null && snap !== void 0 && typeof snap.expires_at === "number" && snap.expires_at > 0;
      if (snap && snap.error === null && snap.remaining !== null) {
        if (hasExpiry) {
          written += 1;
        } else {
          noExpiry += 1;
          errors[credentialKey(pid, acc.cred.username)] = "已取到额度但缺到期时间(到期未知)";
        }
      } else {
        errors[credentialKey(pid, acc.cred.username)] = snap?.error ?? "无密钥";
      }
    }
    const quota = written === probed ? { status: "ok", reason: `已刷新 ${written} 个账号额度` } : {
      status: written === 0 ? "failed" : "partial",
      reason: noExpiry > 0 ? `${written} 成功 / ${probed - written} 失败(其中 ${noExpiry} 个缺到期时间)` : `${written} 成功 / ${probed - written} 失败`
    };
    const message = quota.status === "ok" ? `已刷新 ${written}/${probed} 个账号的额度` : noExpiry > 0 ? `刷新不完整:${noExpiry} 个账号没有到期时间 —— ${Object.values(errors)[0] ?? "无结果"}` : `刷新失败:${Object.values(errors)[0] ?? "无结果"}`;
    return { probed, written, message, missing: [], errors, quota };
  }
  const pluginBindingOf = (pid) => {
    if (pid === "") return void 0;
    try {
      return ctx.pluginChannelOf?.(pid);
    } catch {
      return void 0;
    }
  };
  const pluginCheckinStatusOf = async (pid) => {
    const binding = pluginBindingOf(pid);
    if (binding === void 0) return void 0;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return void 0;
    const base = {
      supported: true,
      active: null,
      checked_in: null,
      did_checked_in: null,
      daily_credit: null,
      extra_credits: null,
      streak_days: null,
      reason: null,
      error: null
    };
    const accounts = await checkinAccountsOf(pid).catch(() => []);
    const agg = await aggregatePluginCheckinOf(
      accounts,
      (username) => auth.pluginCheckin(binding.pluginProvider, false, username)
    );
    if (agg.unsupported) {
      return {
        ...base,
        supported: false,
        reason: `插件 ${binding.pluginProvider} 不支持签到（无 auth.checkin 钩子）`
      };
    }
    const rep = agg.representative;
    if (rep === null) {
      return {
        ...base,
        checked_in_count: agg.checkedIn,
        account_count: agg.total,
        ...agg.total > 0 ? { accounts: agg.accounts } : {}
      };
    }
    switch (rep.outcome) {
      case "claimed":
        return {
          ...base,
          active: true,
          checked_in: true,
          did_checked_in: true,
          daily_credit: rep.daily_credit,
          streak_days: rep.streak_days,
          ...rep.message ? { message: rep.message } : {},
          accounts: agg.accounts,
          checked_in_count: agg.checkedIn,
          account_count: agg.total
        };
      case "done":
        return {
          ...base,
          active: true,
          checked_in: true,
          did_checked_in: false,
          streak_days: rep.streak_days,
          ...rep.message ? { message: rep.message } : {},
          accounts: agg.accounts,
          checked_in_count: agg.checkedIn,
          account_count: agg.total
        };
      case "ineligible":
        return { ...base, reason: rep.message ?? "该插件账号不参与签到", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "inactive":
        return { ...base, active: false, reason: rep.message ?? "该插件当前没有签到活动", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "captcha":
        return { ...base, active: true, checked_in: false, reason: rep.message ?? "签到需要人机验证", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      case "failed":
        return { ...base, error: rep.message ?? "插件签到失败", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
      default:
        return { ...base, reason: rep.message ?? "插件未返回签到状态", accounts: agg.accounts, checked_in_count: agg.checkedIn, account_count: agg.total };
    }
  };
  const pluginCheckinClaimOf = async (pid, confirm, account) => {
    const binding = pluginBindingOf(pid);
    if (binding === void 0) return void 0;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return void 0;
    let result;
    try {
      result = await auth.pluginCheckin(binding.pluginProvider, true, account);
    } catch (err) {
      return { ok: false, provider: pid, message: err instanceof Error ? err.message : String(err) };
    }
    if (result.supported === false) {
      return {
        ok: false,
        unsupported: true,
        provider: pid,
        message: `插件 ${binding.pluginProvider} 不支持签到（无 auth.checkin 钩子）`
      };
    }
    if (!result.ok) {
      return { ok: false, provider: pid, message: result.error ?? "插件签到失败" };
    }
    const claimed = result.outcome === "claimed";
    const already = result.outcome === "done";
    const ok = claimed || already || result.outcome === "ineligible" || result.outcome === "inactive";
    const parts = [];
    if (claimed) parts.push("已签到");
    else if (already) parts.push("今日已签");
    if (result.credit !== void 0 && result.credit > 0) parts.push(`积分 ${result.credit}`);
    if (result.message) parts.push(result.message);
    const message = parts.join(" · ") || (result.outcome === "failed" ? "签到失败" : "插件未返回签到结果");
    return {
      ok,
      provider: pid,
      ...confirm ? {} : { dryRun: true },
      message: confirm ? message : `干跑：插件侧无干跑语义，本次已调用其签到钩子；${message}`,
      ...claimed ? { claimed: 1 } : {},
      ...already ? { already: 1 } : {},
      // ⚠️ credit 透出（2026-12-15 修「minimax 1/2 已签」）：逐账号领取时
      // 需要把各账号的积分**加起来**（原生路径就是求和）。`ApiResult` 允许
      // 任意键，这里带上原始积分数字。
      ...typeof result.credit === "number" && result.credit > 0 ? { credit: result.credit } : {}
    };
  };
  const pluginCheckinClaimAllOf = async (pid, confirm, usernames) => {
    const binding = pluginBindingOf(pid);
    if (binding === void 0) return void 0;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return void 0;
    let claimedN = 0;
    let alreadyN = 0;
    let creditSum = 0;
    const failures = [];
    const parts = [];
    for (const username of usernames) {
      const one = await pluginCheckinClaimOf(pid, confirm, username);
      if (one === void 0) return void 0;
      if (one.unsupported === true) return one;
      if (one.ok) {
        const claimed = one.claimed === 1;
        if (claimed) claimedN += 1;
        else if (one.already === 1) alreadyN += 1;
        const credit = Number(one["credit"] ?? 0);
        if (Number.isFinite(credit) && credit > 0) creditSum += credit;
      } else {
        failures.push(`${username}:${one.message ?? "签到失败"}`);
      }
      const detail = one.message ?? (one.ok ? "签到完成" : "签到失败");
      parts.push(`${username}:${detail}`);
    }
    const ok = claimedN + alreadyN > 0 && failures.length === 0;
    const summaryParts = [];
    if (claimedN > 0) summaryParts.push(`已领取 ${claimedN} 个账号`);
    if (alreadyN > 0) summaryParts.push(`今日已签 ${alreadyN} 个`);
    if (creditSum > 0) summaryParts.push(`积分合计 ${creditSum}`);
    const message = failures.length > 0 ? `签到失败:${failures.join("；")}`.slice(0, 300) : summaryParts.length > 0 ? summaryParts.join(" · ") : parts.length > 0 ? parts.join(" · ") : "该渠道今日未领取";
    return {
      ok,
      provider: pid,
      count: usernames.length,
      claimed: claimedN,
      already: alreadyN,
      ...confirm ? {} : { dryRun: true },
      message: confirm ? message : `干跑：插件侧无干跑语义，本次已调用其签到钩子；${message}`
    };
  };
  const methods = {
    /**
     * 拉上游模型目录(**只读**动作)。
     *
     * ⚠️ `decl` 是给「**还没保存**的供应商」用的:用户在新建卡片里填了 base_url/协议、
     * 点「获取可用模型」时,provider 行还不存在。用本次表单给的地址去探测,但
     * **绝不因此建 provider 行**(2026-10-24 用户反馈「点击获取可用模型会导致提供商被创建」)
     * —— 声明落库只发生在「保存」({@link upsertModelProvider})。
     */
    async fetchModels(id, _force, decl) {
      const pid = String(id ?? "");
      const row = ctx.db.provider.get(pid);
      const saved = ctx.registry.getProvider(pid) ?? (row ? { id: row.id, baseUrl: row.base_url, protocol: row.protocol, envPrefix: row.env_prefix } : null);
      if (!saved && !decl) return { ok: false, message: `未知 provider ${pid}` };
      const baseUrl = String(decl?.baseUrl ?? "").trim() || saved?.baseUrl || "";
      const protocol = String(decl?.protocol ?? "").trim() || saved?.protocol || "openai";
      if (CH_CATALOG_PROVIDERS.has(pid)) {
        const accounts = await refreshAccountsOf(pid);
        if (accounts.length === 0) {
          return { ok: false, message: `${pid} 下没有账号,没有密钥可以拿去拉上游目录。` };
        }
        const failures = [];
        let result = null;
        const pulls = accounts.map((a) => a.cred.username);
        for (const username of pulls) {
          try {
            result = await chAwaitCatalog(pid, username, _force === true);
            break;
          } catch (err) {
            failures.push(`${username}:${err instanceof Error ? err.message : String(err)}`);
          }
        }
        if (result === null) {
          return {
            ok: false,
            message: `上游目录拉取失败(${failures.length} 个账号;示例:${failures[0] ?? "无账号"})`
          };
        }
        const warnNote = result.warnings.length > 0 ? `(降级:${result.warnings[0]})` : "";
        const entries = result.entries.map((e) => ({
          id: e.id,
          name: e.name,
          vision: e.vision,
          context_window: e.context_window,
          max_output: e.max_output
        }));
        mergeCatalog(pid, result.entries, baseUrl, protocol);
        const models2 = mergedChannelModels(pid);
        const registeredCount2 = models2.filter((m) => m.exposed).length;
        const extra2 = registeredCount2 > 0 ? "" : ";还没有登记任何模型(勾选后保存)";
        return {
          ok: true,
          fetched: true,
          count: entries.length,
          message: `上游返回 ${entries.length} 个模型${warnNote}${extra2}`,
          models: models2
        };
      }
      const base = baseUrl;
      if (!base) {
        return { ok: false, message: "这家没有 base_url:请求由本机私有协议适配器转成私有协议,没有统一的 /models 接口可探测。模型清单以库里已登记的为准。" };
      }
      let u;
      try {
        u = new URL(base);
      } catch {
        return { ok: false, message: `base_url 不是可探测的 http(s) 地址:${base}` };
      }
      if (u.protocol !== "http:" && u.protocol !== "https:") {
        return { ok: false, message: `base_url 不是可探测的 http(s) 地址:${base}` };
      }
      const creds = await ctx.vault.list(pid);
      let bearerKey = null;
      for (const c of creds) {
        const secret = await ctx.vault.secret(pid, c.username);
        if (typeof secret === "string" && secret !== "") {
          bearerKey = secret;
          break;
        }
      }
      const root = base.replace(/\/+$/, "");
      const first = await probeProviderModels(`${root}/models`, bearerKey);
      let probe = first;
      if (!probe.ok) {
        return { ok: false, message: probe.message };
      }
      const catalogEntries = probe.entries;
      mergeCatalog(pid, catalogEntries, baseUrl, protocol);
      const models = mergedChannelModels(pid);
      const registeredCount = models.filter((m) => m.exposed).length;
      const extra = registeredCount > 0 ? "" : ";还没有登记任何模型(勾选后保存)";
      return {
        ok: true,
        fetched: true,
        count: catalogEntries.length,
        message: `上游返回 ${catalogEntries.length} 个模型${extra}`,
        models
      };
    },
    /**
     * 模型目录**整批保存** —— 对齐 `POST /providers/{id}/exposure`。
     *
     * As One 原来只有逐行 `setModelExposure(provider, model, exposed)`:它只翻
     * `hidden` 一个位,于是「名称 / 视觉 / 上下文 / 最大输出」这四个**声明字段
     * 改了存不住**(用户在表格里勾了视觉,保存后又被刷回上游那一份)。原因是
     * 提交体本来就带这四个字段,这里按同一口径整批写。
     *
     * ⚠️ 清单外 = 删行(不是隐藏):「提交清单 = 成员名单」是整批替换语义,
     * 取消勾选就是从 `real_model` 摘掉。
     *
     * ⭐ **2026-10-18(m04740)语义:删行即连锁摘除** —— 以前这里在「被逻辑模型
     * 引用」时**整批拒绝**并点名让用户先去「逻辑模型」页手动摘。那是
     * 引入连锁摘除**之前**的旧口径。现在的做法是:删之前先把这一档从所有逻辑
     * 模型的 `members` 里摘掉(保序,顺序即 priority 不变),再删行 ——
     * 用户不再需要先跑一趟别的页面,也不会留下指向空气的悬空档位。
     *
     * ⚠️ 提交 id 指向别家供应商时**静默忽略该行**(同款 `continue`),
     * 不再整批报错:一个客户端顺手把整张目录表发过来时,别家的行不该让它失败。
     */
    async setChannelModels(provider, models) {
      const pid = String(provider ?? "").trim();
      if (!pid) return { ok: false, message: "provider 不能为空" };
      const list = Array.isArray(models) ? models : [];
      const wanted = /* @__PURE__ */ new Map();
      for (const raw of list) {
        const full = String(raw?.id ?? "").trim();
        const { owner, bare } = splitChannelModelId(full, pid);
        if (bare === "") return { ok: false, message: `模型 id 为空:${full || "(空)"}` };
        if (owner !== pid) continue;
        wanted.set(bare, raw);
      }
      const existing = ctx.db.realModel.listByProvider(pid);
      const stale = existing.filter((r) => !wanted.has(r.model));
      let strippedTotal = 0;
      for (const r of stale) {
        strippedTotal += deps.stripMemberFromLogicalModels(`${pid}/${r.model}`);
      }
      let added = 0;
      for (const [bare, spec] of wanted) {
        if (upsertRealModelRow(pid, bare, spec)) added += 1;
      }
      for (const r of stale) ctx.db.realModel.delete(pid, r.model);
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      ctx.syncRegistry();
      const parts = [`共 ${wanted.size} 个模型`];
      if (added > 0) parts.push(`新登记 ${added} 个`);
      if (stale.length > 0) parts.push(`删除 ${stale.length} 个`);
      if (strippedTotal > 0) parts.push(`从逻辑模型档链连锁摘除 ${strippedTotal} 处`);
      return {
        ok: true,
        provider: pid,
        count: wanted.size,
        changed: [...wanted.keys()].map((m) => `${pid}/${m}`),
        message: `模型表已更新:${parts.join(",")}`
      };
    },
    /**
     * 单行实时保存 —— 用户 2026-10-31 定案:四页(Trae/WorkBuddy/SenseNova/MiniMax)
     * 删掉「撤销 / 保存」按钮,勾选、改名、改上下文窗口、改最大输出、勾视觉**当场落库**。
     *
     * ⚠️ 与 {@link setChannelModels} 刻意分离:那个是**整批替换**(清单外 = 删行),
     * 实时保存一次只带一行,套用整批语义会把用户没在看的模型全删掉。
     * 这里按 (provider, model) 单行 upsert;`patch.exposed === false` 才删这一行,
     * 并且**照旧先做连锁摘除**(与整批删行同口径,不留下指向空气的档位)。
     *
     * ⚠️ 只碰模型表:不动凭据、不打上游、不写请求日志。失败一律如实回 message。
     */
    async setChannelModel(provider, patch) {
      const pid = String(provider ?? "").trim();
      if (!pid) return { ok: false, message: "provider 不能为空" };
      const full = String(patch?.id ?? "").trim();
      if (full === "") return { ok: false, message: "模型 id 为空" };
      const { owner, bare } = splitChannelModelId(full, pid);
      if (bare === "") return { ok: false, message: `模型 id 为空:${full}` };
      if (owner !== pid) {
        return { ok: true, provider: pid, count: 0, changed: [], message: "" };
      }
      if (patch.exposed === false) {
        const existed = ctx.db.realModel.get(pid, bare) !== null;
        if (!existed) {
          return { ok: true, provider: pid, count: 0, changed: [], message: "" };
        }
        const stripped = deps.stripMemberFromLogicalModels(`${pid}/${bare}`);
        ctx.db.realModel.delete(pid, bare);
        try {
          ctx.scheduler.invalidate();
        } catch {
        }
        ctx.syncRegistry();
        const tail = stripped > 0 ? `,从逻辑模型档链连锁摘除 ${stripped} 处` : "";
        return {
          ok: true,
          provider: pid,
          count: 0,
          changed: [`${pid}/${bare}`],
          message: `已取消登记 ${pid}/${bare}${tail}`
        };
      }
      const added = upsertRealModelRow(pid, bare, patch);
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      ctx.syncRegistry();
      return {
        ok: true,
        provider: pid,
        count: 1,
        changed: [`${pid}/${bare}`],
        message: added ? `已登记 ${pid}/${bare}` : `已更新 ${pid}/${bare}`
      };
    },
    /**
     * 单模型检测(对齐 `POST /providers/{id}/check-model`)。
     *
     * 只回答「这个模型有没有可调用账户」,**不打上游**。
     */
    async checkModel(provider, model) {
      const pid = String(provider ?? "").trim();
      const mid = String(model ?? "").trim();
      if (!pid || !mid) return { ok: false, message: "provider 与 model 都不能为空" };
      const bare = splitChannelModelId(mid, pid).bare;
      const mv = deps.modelViewOf(pid, bare);
      if (!mv) return { ok: false, message: `未登记的模型:${pid}/${bare}` };
      const withKey = await accountsWithKey(pid);
      const usable = withKey.filter((a) => a.hasKey).length;
      const ok = usable > 0;
      return {
        ok,
        message: ok ? `${pid}/${bare} 可调用(该供应商下 ${usable} 个有密钥的账户)` : `${pid}/${bare} 没有可调用账户(该供应商下 ${withKey.length} 个账户,${usable} 个有密钥)`,
        provider: pid,
        changed: []
      };
    },
    /**
     * SenseNova 账号列表(对齐 `GET /sensenova/accounts` → `_sensenova_accounts`)。
     *
     * 凭据投影,**无明文**。
     */
    /**
     * 额度只读面(对齐 `GET /api/quota`)。
     *
     * 数据源是采集器的内存快照(不实时打上游)—— 面板上显示的是「上次采集到的
     * 额度」,不是此刻的。
     */
    async getQuota() {
      const out = { providers: [], total: 0, checked_at: null };
      for (const p of ctx.registry.listProviders()) {
        for (const acc of ctx.registry.listAccounts(p.id)) {
          const [, username] = splitRef(acc.credentialRef);
          const cached2 = chQuotaCache2.get(`${p.id}/${username}`);
          const snap = cached2?.snapshot ?? null;
          if (snap === null) continue;
          out.providers.push({
            provider: p.id,
            credential: acc.credentialRef,
            remaining: snap.remaining,
            limit: snap.limit,
            checked_at: Math.round(snap.fetched_at || 0),
            error: snap.error
          });
          out.total += snap.remaining ?? 0;
          out.checked_at = Math.round(snap.fetched_at || 0);
        }
      }
      return out;
    },
    async checkModels(id) {
      const targets = id ? [String(id)] : ctx.registry.listProviders().filter((p) => p.protocol === "openai").map((p) => p.id);
      const checked = [];
      const missing = [];
      for (const pid of targets) {
        const withKey = await accountsWithKey(pid);
        const usable = withKey.filter((a) => a.hasKey).length;
        for (const m of mergedChannelModels(pid)) {
          checked.push(m);
          if (m.registered && usable === 0) missing.push(m.id);
        }
      }
      return {
        ok: true,
        message: missing.length > 0 ? `检查完成:${missing.length} 个模型无可调用账户(${missing.join(", ")})` : "检查完成:全部模型均有可调用账户",
        models: checked,
        count: checked.length
      };
    },
    // ── 渠道页(Trae / WorkBuddy) ───────────────────────────────────────────
    async getProviderPage(provider, _fresh) {
      const pid = String(provider ?? "");
      const adoptMsg = await autoAdoptTrae(pid);
      const pdef = ctx.registry.getProvider(pid);
      const accounts = await channelAccountsOf(pid);
      const withKey = await accountsWithKey(pid);
      const models = mergedChannelModels(pid);
      const clientPaths = await getClientPathsImpl();
      const cpRow = clientPaths.channels.find((c) => c.channel === pid);
      const searchedHints = cpRow?.saved_path ? [`已接入客户端: ${cpRow.saved_path}`] : [];
      const checkinProtocol = pdef?.protocol?.toLowerCase() ?? "";
      const checkinCapable = checkinSupported(checkinProtocol);
      const checkinBlock = {
        supported: false,
        active: null,
        checked_in: null,
        did_checked_in: null,
        daily_credit: null,
        extra_credits: null,
        streak_days: null,
        reason: checkinCapable ? "支持签到(经 checkinStatus/checkinClaim 调用;渠道页刷新不会自动签到)" : "该渠道不支持签到",
        error: null
      };
      let credits;
      if (CH_QUOTA_PROVIDERS.has(pid)) {
        const primary = withKey.find((a) => a.hasKey);
        if (!primary) {
          credits = {
            left: null,
            total: null,
            expires_at_ms: null,
            fetched_at_ms: 0,
            packages: [],
            expiring_soon: null,
            not_applicable: true,
            error: null
          };
        } else {
          const cached2 = chQuotaCache2.get(credentialKey(pid, primary.username));
          credits = cached2 ? chCreditsOf(cached2.snapshot, cached2.fetchedAtMs) : {
            left: null,
            total: null,
            expires_at_ms: null,
            fetched_at_ms: 0,
            packages: [],
            expiring_soon: null,
            not_applicable: false,
            error: "额度尚未拉取 —— 点上方「刷新」"
          };
          chMaybeFetchQuota(pid, primary.username, false);
        }
      } else {
        credits = {
          left: null,
          total: null,
          expires_at_ms: null,
          fetched_at_ms: 0,
          packages: [],
          expiring_soon: null,
          not_applicable: true,
          error: null
        };
      }
      const accountsWithCredits = CH_QUOTA_PROVIDERS.has(pid) ? accounts.map((a) => {
        const cached2 = chQuotaCache2.get(a.credential_key);
        return {
          ...a,
          credits: cached2 ? chCreditsOf(cached2.snapshot, cached2.fetchedAtMs) : null
        };
      }) : accounts;
      return {
        provider: pid,
        env_prefix: pdef?.envPrefix ?? `ONE_${pid.toUpperCase()}`,
        region: null,
        signed_in: accounts.length > 0,
        username: accounts[0]?.label ?? null,
        account: accounts[0]?.label ?? null,
        searched: searchedHints,
        credits,
        checkin: checkinBlock,
        maintenance: {
          enabled: refreshSupported(pid),
          interval_s: null,
          last_run_ts: null,
          result: null,
          error: null,
          reason: refreshSupported(pid) ? "令牌到期前可手动刷新(两段式:先干跑看清,再确认)" : "该渠道不需要令牌刷新"
        },
        models,
        // 契约值域是 modelsSourceLabel 认的那几个(api / mixed / router / error),
        // 判据逐条对齐来源标签的口径:
        // - 这一轮没拉到上游目录(或该渠道没有这条通路)→ "router"(仅已登记);
        // - 全是上游目录行 → "api";
        // - 上游目录 + 已登记(库里多出上游这一轮没有的模型)→ "mixed"。
        models_source: modelsSourceOf(pid, models),
        models_fetched_at_ms: catalogFetchedAt.get(pid) ?? null,
        models_count: models.length,
        message: [
          adoptMsg ? `${adoptMsg};` : "",
          CH_QUOTA_PROVIDERS.has(pid) ? "" : "该渠道无额度子系统,已展示该渠道的凭据与模型配置;签到经 checkinStatus/checkinClaim 调用"
        ].filter(Boolean).join(" "),
        // ⚠️ 目录的冷却状态**如实**给出(B2):页面要能说明「为什么刷新没打上游」。
        auto_refresh: catalogCooldownStateOf(pid),
        accounts: accountsWithCredits,
        client_paths: clientPaths.channels.filter((c) => c.channel === pid)
      };
    },
    async getChannelAccounts(provider) {
      const pid = String(provider ?? "");
      await autoAdoptTrae(pid);
      return channelAccountsOf(pid);
    },
    async checkinStatus(_provider, _index) {
      const pid = String(_provider ?? "");
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      const flat = (over) => ({
        active: null,
        checked_in: null,
        did_checked_in: null,
        daily_credit: null,
        extra_credits: null,
        streak_days: null,
        reason: null,
        error: null,
        ...over
      });
      const pluginStatus = await pluginCheckinStatusOf(pid);
      if (pluginStatus !== void 0) return pluginStatus;
      if (!pdef || !checkinSupported(protocol)) {
        return flat({ supported: false, reason: pid ? "该渠道不支持签到" : "渠道为空,不支持签到" });
      }
      const accounts = await checkinAccountsOf(pid);
      const withToken = accounts.filter((a) => a.token !== null && a.token !== "");
      if (withToken.length === 0) {
        return flat({ supported: true, reason: "该渠道没有带令牌的凭据,无法查询签到" });
      }
      const picked = pickRepresentativeAccount(withToken, _index);
      if (picked.account === null) {
        return flat({
          supported: true,
          reason: `${picked.reason}(该渠道共 ${accounts.length} 个凭据)`
        });
      }
      const acc = picked.account;
      if (acc === void 0) {
        return flat({
          supported: true,
          reason: `账号序号不存在: ${String(_index)}(该渠道共 ${accounts.length} 个凭据)`
        });
      }
      try {
        if (protocol === "trae") {
          const derivedDevice = traeDerivedCheckinDeviceOf(
            (key) => ctx.db.setting.get(key)?.v ?? null,
            acc.extra,
            acc.username
          );
          const st2 = await traeCheckinStatus(
            {
              index: acc.index,
              username: acc.username,
              token: acc.token,
              region: acc.region,
              ...derivedDevice ? {
                device_id: derivedDevice,
                extra: { ...acc.extra, device_id: derivedDevice }
              } : { extra: acc.extra }
            },
            { baseUrl: checkinBaseOf(pdef) ?? void 0 }
          );
          return flat({
            supported: true,
            active: st2.enable,
            checked_in: st2.checked_in,
            did_checked_in: st2.did_checked_in,
            daily_credit: st2.credits,
            extra_credits: st2.extra_credits,
            code: st2.code,
            message: st2.message ? st2.message.slice(0, 300) : null
          });
        }
        if (protocol === "codearts") {
          const raw = acc.extra ?? {};
          const accessKey = String(raw["accessKey"] ?? "");
          const secretKey = String(raw["secretKey"] ?? "");
          if (accessKey === "" || secretKey === "") {
            return flat({
              supported: true,
              reason: "该账号缺少 accessKey/secretKey，无法查询签到"
            });
          }
          const res = await codeartsIdeCheckin(
            {
              accessKey,
              secretKey,
              ...typeof raw["securityToken"] === "string" && raw["securityToken"] !== "" ? { securityToken: raw["securityToken"] } : {},
              ...typeof raw["domainId"] === "string" && raw["domainId"] !== "" ? { domainId: raw["domainId"] } : {},
              label: acc.username
            },
            { ...checkinBaseOf(pdef) ? { baseUrl: checkinBaseOf(pdef) } : {}, confirm: false }
          );
          if (res.code === -1 && /没有签到活动/.test(res.message)) {
            return flat({ supported: true, reason: "该渠道当前没有签到活动" });
          }
          if (res.code === -1) {
            return flat({
              supported: true,
              active: true,
              checked_in: false,
              daily_credit: res.credit > 0 ? res.credit : null,
              reason: res.already ? res.message : `今日可领取${res.credit > 0 ? ` ${res.credit} 积分` : ""}(未签)`
            });
          }
          if (!res.already && res.code !== 0) {
            return flat({ supported: true, error: res.message });
          }
          return flat({
            supported: true,
            active: true,
            checked_in: res.already,
            daily_credit: res.credit > 0 ? res.credit : null,
            reason: res.already ? res.message : null
          });
        }
        if (protocol === "astudio") {
          const raw = acc.extra ?? {};
          const local = readAstudioCheckin(raw);
          const today = (/* @__PURE__ */ new Date()).toLocaleDateString("sv-SE", { timeZone: "Asia/Shanghai" });
          const cookieOf = (key) => {
            const v = raw[key];
            return typeof v === "string" && v.trim() !== "" ? v.trim() : "";
          };
          const cookies = {
            ssoSessionId: cookieOf("ssoSessionId"),
            accountId: cookieOf("accountId"),
            token: cookieOf("cookie_token") || cookieOf("token")
          };
          if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
            return flat({ supported: true, reason: "该账号缺少 ssoSessionId/accountId/token，无法查询签到" });
          }
          try {
            const res = await astudioCheckin(
              { index: acc.index, username: acc.username, ...cookies, extras: raw },
              { ...checkinBaseOf(pdef) ? { baseUrl: checkinBaseOf(pdef) } : {}, confirm: false }
            );
            const checkedIn = res.already || local !== null && local.day === today;
            return flat({
              supported: true,
              active: res.enabled,
              checked_in: checkedIn,
              daily_credit: res.credit > 0 ? res.credit : local?.credit ?? null,
              today_credit: res.credit > 0 ? res.credit : local?.credit ?? null,
              reason: res.message || null
            });
          } catch (err) {
            return flat({
              supported: true,
              active: true,
              checked_in: local !== null && local.day === today,
              daily_credit: local?.credit ?? null,
              reason: err instanceof CheckinCredentialError ? err.message : (err instanceof Error ? err.message : String(err)).slice(0, 300)
            });
          }
        }
        if (protocol === "minimax") {
          const bound = await minimaxAccountFor(ctx.vault, pid, acc.username);
          if (bound === null) {
            return flat({ supported: true, reason: "该账号没有可用令牌" });
          }
          const panel = await minimaxSigninStatus(bound.account, {
            timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS,
            ...bound.httpOptions
          });
          const claimed = panelClaimedToday(panel);
          const points = panelTodayPoints(panel);
          return flat({
            supported: true,
            active: true,
            checked_in: claimed,
            // panelTodayPoints 已改为「不论已签/未签都给当日真实积分」:
            // 已签读作「今天领到 X」,未签读作「今天可领 X」(两个字段同值,
            // 面板按 checked_in 的语境取用)。
            daily_credit: points,
            today_credit: points,
            reason: null,
            message: null
          });
        }
        const st = await wbCheckinStatus(
          { index: acc.index, username: acc.username, token: acc.token, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
          { baseUrl: checkinBaseOf(pdef) ?? void 0 }
        );
        return flat({
          supported: true,
          active: st.active,
          checked_in: st.today_checked_in,
          daily_credit: st.daily_credit > 0 ? st.daily_credit : null,
          // `today_credit` 是「今日可得上限」，未签时也可能等于 daily_credit；
          // 透传原始值给面板显示「今日积分」，签到判断仍只看 today_checked_in。
          today_credit: st.today_credit > 0 ? st.today_credit : null,
          streak_days: st.streak_days > 0 ? st.streak_days : null,
          reason: st.active ? null : `该渠道当前没有签到活动${st.end_time !== null ? `（截止 ${st.end_time}）` : ""}`
        });
      } catch (err) {
        const msg = err instanceof Error ? err.message : String(err);
        if (err instanceof CheckinRegionError || err instanceof CheckinCredentialError) {
          return flat({ supported: true, reason: msg.slice(0, 300) });
        }
        return flat({ supported: true, error: msg.slice(0, 300) });
      }
    },
    async checkinClaim(_provider, _confirm, _index) {
      const pid = String(_provider ?? "");
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      const confirm = _confirm === true;
      const fail = (message2) => ({ ok: false, provider: pid, message: message2 });
      const pluginAccounts = await checkinAccountsOf(pid).catch(() => []);
      const pluginTargets = _index !== void 0 ? pluginAccounts.filter((a) => a.index === _index) : pluginAccounts;
      if (pluginTargets.length > 0) {
        const pluginClaim = await pluginCheckinClaimAllOf(
          pid,
          confirm,
          pluginTargets.map((a) => a.username)
        );
        if (pluginClaim !== void 0) return pluginClaim;
      }
      const pluginBinding = pluginBindingOf(pid);
      if (pluginBinding !== void 0 && pluginAccounts.length === 0) {
        return fail("该渠道没有凭据,无法签到");
      }
      if (!pdef || !checkinSupported(protocol)) {
        return fail(pid ? "该渠道不支持签到" : "渠道为空,不支持签到");
      }
      if (confirm) {
        try {
          await refreshBeforeCheckin?.(pid);
        } catch (err) {
          console.warn(`[as-one] channels: checkin pre-refresh ${pid} failed: ${err instanceof Error ? err.message : String(err)}`);
        }
      }
      const accounts = await checkinAccountsOf(pid);
      if (accounts.length === 0) {
        return fail("该渠道没有凭据,无法签到");
      }
      const picked = claimTargetsOf(accounts, _index);
      if (picked.targets.length === 0) {
        return fail(`${picked.reason}(该渠道共 ${accounts.length} 个凭据)`);
      }
      const targets = picked.targets;
      const rows = [];
      const traeDerivedDeviceOn = pid === "trae" && traeDerivedCheckinOn((key) => ctx.db.setting.get(key)?.v ?? null);
      let traeDeviceSpent = false;
      for (const acc of targets) {
        if (traeDeviceSpent) {
          rows.push({
            index: acc.index,
            provider: pid,
            username: acc.username,
            region: acc.region,
            status: "skipped",
            message: "本设备今日已签(同机其它账号先签了);trae 按设备放行,一天只能签一个账号"
          });
          continue;
        }
        const row = await checkinClaimOne(pid, protocol, acc, checkinBaseOf(pdef) ?? void 0, confirm);
        rows.push(row);
        if (pid === "trae" && !traeDerivedDeviceOn && row.device_checked_in === true) {
          traeDeviceSpent = true;
        }
      }
      const claimedN = rows.filter((r) => r.status === "claimed").length;
      const alreadyN = rows.filter((r) => r.status === "already").length;
      const failedRows = rows.filter((r) => r.status === "failed");
      if (confirm && claimedN > 0) invalidateCheckinCache(pid);
      const ok = claimedN + alreadyN > 0 || !confirm && rows.some((r) => r.status === "dry_run" || r.status === "skipped");
      let message;
      if (ok) {
        if (!confirm) {
          message = "干跑结果(未发出领取请求)";
        } else {
          const creditSum = rows.reduce((s, r) => s + (r.credit ?? 0), 0);
          const parts = [`已领取 ${claimedN} 个账号`];
          if (alreadyN > 0) parts.push(`今日已签 ${alreadyN} 个`);
          if (creditSum > 0) parts.push(`积分合计 ${creditSum}`);
          const first = rows.find((r) => r.status === "claimed" || r.status === "already");
          if (first) parts.push(first.message);
          message = parts.join(" · ");
        }
      } else if (rows.length > 0) {
        message = failedRows.length > 0 ? `签到失败:${failedRows[0].message}`.slice(0, 300) : "该渠道今日未领取(各账号被跳过,原因见渠道页各行)";
      } else {
        message = "该渠道没有可用账号";
      }
      return {
        ok,
        provider: pid,
        index: _index,
        message,
        confirm,
        count: rows.length,
        claimed: claimedN,
        already: alreadyN,
        accounts: rows
      };
    },
    async refreshStatus(provider) {
      const pid = String(provider ?? "");
      const unsupported = {
        running: false,
        started_at_ms: null,
        last_run_at_ms: null,
        last_elapsed_s: null,
        last_ok: null,
        last_error: null,
        result: `${pid} 暂无刷新能力(REFRESH_PROVIDERS = trae/workbuddy)`,
        count: 0,
        accounts: []
      };
      if (!refreshSupported(pid)) return unsupported;
      const accounts = await refreshAccountsOf(pid);
      const rows = accounts.map(({ index, cred }) => refreshRowBase(index, cred));
      const entry = refreshLedger.get(pid);
      const running = [...refreshInFlight.keys()].some((k) => k.startsWith(`${pid}#`));
      return {
        running,
        started_at_ms: entry?.startedAtMs ?? null,
        last_run_at_ms: entry?.lastRunAtMs ?? null,
        last_elapsed_s: entry?.lastElapsedS ?? null,
        last_ok: entry?.lastOk ?? null,
        last_error: entry?.lastError ?? null,
        result: entry?.result ?? "尚未执行过凭据刷新",
        count: rows.length,
        accounts: rows,
        last_run_accounts: entry?.lastRunAccounts ?? []
      };
    },
    async refreshRun(provider, confirm, index) {
      const pid = String(provider ?? "");
      const want = confirm === true;
      const onlyIndex = typeof index === "number" && Number.isInteger(index) ? index : void 0;
      if (!refreshSupported(pid)) {
        return {
          ok: false,
          provider: pid,
          confirm: want,
          count: 0,
          refreshed: 0,
          accounts: [],
          message: `${pid}:该渠道无令牌刷新概念(REFRESH_PROVIDERS = trae/workbuddy)`
        };
      }
      const flightKey = `${pid}#${onlyIndex === void 0 ? "*" : String(onlyIndex)}`;
      const inflight = refreshInFlight.get(flightKey);
      if (inflight) return inflight;
      const run = doRefreshRun(pid, want, onlyIndex);
      refreshInFlight.set(flightKey, run);
      try {
        return await run;
      } finally {
        refreshInFlight.delete(flightKey);
      }
    },
    async syncChannel(provider, force) {
      const pid = String(provider ?? "");
      const forced = force !== false;
      const accounts = await refreshAccountsOf(pid);
      const checked = accounts.length;
      const protocol = ctx.registry.getProvider(pid)?.protocol?.toLowerCase() ?? "";
      const checkinCapable = checkinSupported(protocol);
      const catalog = await runCatalogSegment(pid, forced, accounts);
      const checkin = await runCheckinSegment(pid, accounts);
      const quota = await runQuotaSegment(pid, forced, accounts);
      const missing = [];
      if (catalog.catalog.status === "missing") missing.push("catalog");
      if (quota.quota.status === "missing") missing.push("quota");
      if (!checkinCapable) missing.push("checkin");
      const ok = quota.written > 0;
      const message = `${quota.message};${catalog.message}${checkin.part ? `;${checkin.part}` : ""}`;
      return {
        ok,
        provider: pid,
        forced,
        checked,
        probed: quota.probed,
        written: quota.written,
        count: checked,
        message,
        missing,
        errors: quota.errors,
        quota: quota.quota,
        catalog: catalog.catalog,
        checkin: checkin.summary,
        skipped: []
      };
    },
    /**
     * **只刷新额度/积分**(打开渠道页、点「刷新」共用这一条,2026-11-07 拆分语义)。
     *
     * ⚠️ 模型目录一律不拉(展开渠道卡片才拉),签到一律不跑(只有点「全部签到」才签)。
     * 返回口径:`quota.status` = ok / partial / failed / missing / skipped;
     * `errors` 为账号级 map(`"provider/username" → 原因`),成功时为空。
     */
    async syncChannelQuota(provider, force) {
      const pid = String(provider ?? "");
      const forced = force !== false;
      const accounts = await refreshAccountsOf(pid);
      const quota = await runQuotaSegment(pid, forced, accounts);
      return {
        ok: quota.written > 0,
        provider: pid,
        probed: quota.probed,
        message: quota.message,
        missing: quota.missing,
        errors: quota.errors,
        quota: quota.quota
      };
    },
    /**
     * **只拉模型目录并落库**(展开渠道卡片时跑,2026-11-07 拆分语义)。
     *
     * ⚠️ 不签到、不刷额度 —— 展开卡片不该顺手打上游额度探针,也不该碰签到
     * (签到只在显式点「全部签到」时才跑)。
     */
    async syncChannelCatalog(provider, force) {
      const pid = String(provider ?? "");
      const forced = force !== false;
      const accounts = await refreshAccountsOf(pid);
      const catalog = await runCatalogSegment(pid, forced, accounts);
      return {
        ok: catalog.catalog.status === "ok",
        provider: pid,
        written: catalog.written,
        count: catalog.count,
        message: catalog.message,
        missing: catalog.missing,
        errors: catalog.errors,
        catalog: catalog.catalog
      };
    },
    /**
     * **批量只刷额度**(打开渠道页入口):对每个有额度能力的渠道各跑一次额度段。
     *
     * ⚠️ 逐渠道串行:每渠道内部的 per-account 探针共享 `chQuotaCache` 的冷却与单飞,
     * 上游压力与逐个调 `syncChannelQuota` 完全一致,只是把 N 次 IPC 收敛成 1 次。
     * 不拉模型目录、不签到 —— 这是「打开页面直接更新积分」的唯一含义。
     */
    async syncAllQuota(force) {
      const forced = force !== false;
      const rows = [];
      const errorsAll = {};
      const missingAll = /* @__PURE__ */ new Set();
      let probed = 0;
      let written = 0;
      const nonOpenAiProviders = () => {
        const out = new Set(CH_QUOTA_PROVIDERS);
        try {
          for (const row of ctx.db.provider.list()) {
            const proto = String(row.protocol ?? "").toLowerCase();
            if (proto !== "" && proto !== "openai") out.add(row.id);
          }
        } catch {
        }
        return [...out].sort();
      };
      for (const pid of nonOpenAiProviders()) {
        const accounts = await refreshAccountsOf(pid);
        const quota = await runQuotaSegment(pid, forced, accounts);
        probed += quota.probed;
        written += quota.written;
        Object.assign(errorsAll, quota.errors);
        for (const m of quota.missing) missingAll.add(m);
        rows.push({
          provider: pid,
          probed: quota.probed,
          written: quota.written,
          quota: quota.quota,
          message: quota.message,
          missing: quota.missing,
          errors: quota.errors
        });
      }
      const incomplete = rows.filter((r) => {
        if (typeof r["probed"] !== "number" || r["probed"] === 0) return false;
        const q = r["quota"];
        if (q?.status === "missing") return false;
        return r["written"] !== r["probed"];
      });
      const allRead = incomplete.length === 0;
      return {
        ok: written > 0 && allRead,
        count: rows.length,
        probed,
        written,
        message: rows.length > 0 ? allRead ? `已刷新 ${rows.length} 个渠道额度(${written} 个账号全部读到,含到期时间)` : `刷新不完整:${incomplete.length} 个渠道没有全部读到到期数据(${incomplete.map((r) => String(r["provider"])).join("/")}) —— ${written}/${probed} 个账号成功` : "没有可刷新额度的渠道(非 openai 渠道均无额度协议)",
        missing: [...missingAll],
        errors: errorsAll,
        channels: rows
      };
    },
    // ── 客户端路径 ──────────────────────────────────────────────────────────
    async getClientPaths() {
      return getClientPathsImpl();
    },
    async saveClientPath(channel, path) {
      const pid = String(channel ?? "");
      const key = `client_path.${pid}`;
      const raw = String(path ?? "");
      if (raw !== "" && !safeExists(raw)) {
        ctx.db.setting.set(key, raw);
        return {
          ok: true,
          channel: pid,
          message: `已保存 ${key}(⚠️ 该路径当前不存在,客户端装好后才会生效)`,
          changed: [key]
        };
      }
      ctx.db.setting.set(key, raw);
      return { ok: true, message: `已保存 ${key}`, changed: [key] };
    },
    async detectClientPath(channel) {
      const pid = String(channel ?? "");
      const saved = ctx.db.setting.get(`client_path.${pid}`)?.v ?? null;
      if (saved !== null && saved !== "") {
        return {
          ok: true,
          channel: pid,
          detected_path: saved,
          source: "saved",
          message: `使用已保存的客户端路径(设置 client_path.${pid})`
        };
      }
      const det = await probeClientPath(pid);
      if (!det.found || !det.detected_path) {
        return { ok: false, channel: pid, detected_path: null, message: det.message };
      }
      return { ok: true, channel: pid, detected_path: det.detected_path, source: det.source, message: det.message };
    },
    // ── 自动发现 / 接入(POST /providers/{id}/discover、/adopt) ───
    async discoverChannelAccounts(provider) {
      const pid = String(provider ?? "");
      switch (pid) {
        case "trae": {
          const found = await discoverTraeAccounts();
          return {
            ok: true,
            provider: pid,
            found: found.length > 0,
            accounts: found.map((a) => ({
              username: a.username,
              region: a.region ?? null,
              hint: `来源:${a.source}${a.edition ? `(${a.edition})` : ""}${a.host ? `, host=${a.host}` : ""}`,
              token: a.token,
              edition: a.edition ?? null,
              source: a.source,
              token_expires_at_ms: a.token_expires_at_ms ?? null,
              // ⚠️ **身份字段必须透传**(2026-11-09 修 bug):以前这里逐字段手挑,
              // 把 `user_id` / `host` / `extra`(device_id / machine_id /
              // refresh_token / domain)全丢了 —— adopt 拿不到,写进库的凭据
              // 就只有 3 个键,签到被上游持续回 9074。
              user_id: a.user_id ?? null,
              host: a.host ?? null,
              extra: a.extra ?? null
            })),
            message: found.length > 0 ? `发现 ${found.length} 个本机 Trae 登录态(CLI token / 桌面版 storage.json)` : "未发现 Trae 本机登录态(已扫描 CLI token 与桌面版 storage.json;未登录或未安装)"
          };
        }
        case "workbuddy": {
          try {
            const list = discoverWorkbuddyDesktopAccounts();
            return {
              ok: true,
              provider: pid,
              found: list.length > 0,
              accounts: list.map((a) => ({
                username: a.username,
                region: a.region,
                hint: a.hint,
                token: a.token,
                source: a.source,
                token_expires_at_ms: a.tokenExpiresAtMs ?? null,
                extra: {
                  // adopt 会整包写进 raw_json(adopt-fields.ts),refresh_token 另写
                  // refresh_secret;到期时间由 adopt 从毫秒转秒。
                  domain: a.domain ?? null,
                  refresh_token: a.refreshToken ?? null,
                  token_expires_at_ms: a.tokenExpiresAtMs ?? null,
                  refresh_expires_at_ms: a.refreshExpiresAtMs ?? null,
                  source: a.source,
                  // ⚠️ **身份字段必须带上**(2026-12-15 用户报「WorkBuddy 重复导入
                  // 客户端的账号」):面板的账号判重(`core/plugin-protocol/login.ts`
                  // 的 `accountKeyOf`)只按 `uid`/`accountId` 比对 ——
                  // 桌面端这条如果不产出 uid,扫码登录同一个账号时判重必然失败,
                  // 于是**同一个账号开了两个座位**(实测:桌面端导入的 `1118` 与
                  // 扫码登录的 `workbuddy`,两条 access token 的 JWT `sub` 完全相同)。
                  //
                  // adopt 会整包透传 extra(adopt-fields.ts 的 SKIP_RAW_KEYS 只排
                  // provider/token/region)⇒ 这里给什么就写进 raw_json 什么。
                  uid: a.uid ?? null,
                  uin: a.uin ?? null,
                  ...a.nickname ? { nickname: a.nickname } : {}
                }
              })),
              message: `发现 ${list.length} 个 WorkBuddy 本机登录态(桌面端 auth 文件,信封已解密)`
            };
          } catch (err) {
            if (err instanceof WorkbuddyAtRestError) {
              return { ok: true, provider: pid, found: false, accounts: [], message: err.message };
            }
            return {
              ok: true,
              provider: pid,
              found: false,
              accounts: [],
              message: `扫描 WorkBuddy 登录态失败:${err instanceof Error ? err.message : String(err)}`
            };
          }
        }
        case "astudio": {
          try {
            const sessions = await discoverAstudioDesktopAccounts();
            const jwtExpMs = (jwt) => {
              try {
                const part = jwt.split(".")[1];
                if (!part) return null;
                const payload = JSON.parse(Buffer.from(part, "base64url").toString("utf8"));
                const exp = payload["exp"];
                return typeof exp === "number" && Number.isFinite(exp) && exp > 0 ? Math.round(exp * 1e3) : null;
              } catch {
                return null;
              }
            };
            const accounts = sessions.flatMap((a) => {
              const username = a.uid?.trim() || a.accountId.trim();
              if (!username) return [];
              return [{
                username,
                region: "cn",
                hint: `来源:AStudio 桌面登录态; session=${a.sessionPath ?? "未知"}`,
                token: a.modelBearerToken,
                source: "astudio-desktop",
                token_expires_at_ms: jwtExpMs(a.modelBearerToken),
                extra: {
                  ssoSessionId: a.ssoSessionId,
                  // account_id 是 AStudio 会话里的字段名；accountId 是 connectorExtra
                  // 实际读取的键，两个都写，避免发现与消费口径错位。
                  account_id: a.accountId,
                  accountId: a.accountId,
                  // adopt-fields 的 SKIP_RAW_KEYS 会丢掉 extra.token；cookie_token
                  // 用另一个键名绕过这个通用约定，确保 Cookie 三件套能落进 raw_json。
                  token: a.token,
                  cookie_token: a.token,
                  uid: a.uid ?? null,
                  source: "astudio-desktop"
                }
              }];
            });
            return {
              ok: true,
              provider: pid,
              found: accounts.length > 0,
              accounts,
              message: accounts.length > 0 ? `发现 ${accounts.length} 个 AStudio 本机登录态(桌面 session)` : "AStudio 桌面 session 缺少可用账号标识(uid/accountId)"
            };
          } catch (err) {
            if (err instanceof AstudioAtRestError) {
              return { ok: true, provider: pid, found: false, accounts: [], message: err.message };
            }
            return {
              ok: true,
              provider: pid,
              found: false,
              accounts: [],
              message: `扫描 AStudio 登录态失败:${err instanceof Error ? err.message : String(err)}`
            };
          }
        }
        case "sensenova":
          return {
            ok: true,
            provider: pid,
            found: false,
            accounts: [],
            message: "SenseNova 无本机客户端登录态,不适用自动发现"
          };
        default:
          return { ok: false, provider: pid, found: false, accounts: [], message: `未知渠道 ${pid}` };
      }
    },
    async adoptChannelAccount(provider, username, token, region, extra, overwrite = false) {
      const pid = String(provider ?? "");
      const requestedName = String(username ?? "").trim();
      const tok = String(token ?? "").trim();
      if (!pid || !requestedName || !tok) {
        return { ok: false, provider: pid, message: "adopt 需要 provider/username/token" };
      }
      const existingRows = await ctx.vault.list(pid).catch(() => []);
      const identityOf = (raw2) => {
        const out = [];
        for (const key of ["uid", "uin", "accountId", "user_id"]) {
          const v = raw2?.[key];
          if (typeof v === "string" && v.trim() !== "") out.push(`${key}:${v.trim()}`);
        }
        return out;
      };
      const incomingIdentity = identityOf(extra);
      const sameIdentity = existingRows.find((c) => {
        const theirs = identityOf(c.raw);
        if (theirs.length === 0 || incomingIdentity.length === 0) return false;
        return incomingIdentity.some((id) => theirs.includes(id));
      });
      const name = sameIdentity !== void 0 ? sameIdentity.username : requestedName;
      if (!overwrite && typeof extra?.user_id === "string" && extra.user_id !== "") {
        const existing = existingRows;
        const hit = existing.find((c) => c.username === name);
        const oldUid = hit ? strOf(hit.raw, "uid") ?? strOf(hit.raw, "user_id") : null;
        if (oldUid !== null && oldUid !== extra.user_id && sameIdentity === void 0) {
          return {
            ok: false,
            provider: pid,
            username: name,
            message: `用户名已被另一个账号占用（user_id 不同）：${name} 库里是 ${oldUid}，本次是 ${extra.user_id}；如需替换请显式 overwrite`
          };
        }
      }
      const fields = adoptVaultFields({ nowSec: wallNow(), region, extra });
      const raw = fields.raw;
      if (pid === "workbuddy") {
        const verdict = await probeWorkbuddyAccount({
          token: tok,
          ...region ? { region: String(region) } : {}
        });
        if (verdict.verdict === "banned") {
          return {
            ok: false,
            provider: pid,
            username: name,
            message: "该账号已被上游限制使用(code 11140),**未接入**。换一个账号,或确认账号在官方客户端里还能正常登录后再试:" + verdict.message
          };
        }
        raw.selfcheck = { verdict: verdict.verdict, atMs: wallNow() };
      }
      await ctx.vault.put({
        provider: pid,
        username: name,
        secret: tok,
        // undefined = 保留库里原值（不拿 null 去清空）。
        refreshSecret: fields.refreshSecret,
        expiresAt: fields.expiresAt,
        raw
      });
      ctx.syncRegistry();
      try {
        const map = await ctx.vault.secretsFor(pid);
        for (const ref of ctx.registry.listAccounts(pid)) {
          const u = splitRef(ref.credentialRef)[1];
          ctx.secretPresence.set(`${pid}/${u}`, map.has(u));
        }
      } catch {
      }
      return {
        ok: true,
        provider: pid,
        username: name,
        message: `已接入 ${pid}/${name}(自动发现导入${region ? `, region=${region}` : ""})`,
        changed: [credentialKey(pid, name)]
      };
    }
  };
  return methods;
}

// panel/channels-sync.ts
import { existsSync as existsSync3 } from "node:fs";
import { join as join4 } from "node:path";

// core/collector/catalog.ts
import { randomBytes } from "node:crypto";

// core/gateway/model-catalog.ts
var CONTEXT_KEYS = [
  "context_length",
  "max_input_tokens",
  "context_window",
  "max_model_len",
  "input_token_limit"
];
var OUTPUT_KEYS = [
  "max_completion_tokens",
  "max_output_tokens",
  "max_output_length",
  "completion_tokens_limit",
  "output_token_limit",
  "max_output"
];
var VISION_FLAG_KEYS = [
  "supports_vision",
  "vision",
  "supports_image_input"
];
var VISION_LIST_KEYS = [
  "input_modalities",
  "supported_input_modalities",
  "modalities",
  "input_types"
];
var MAX_UPSTREAM_MODELS = 500;
var MAX_MODEL_NAME = 200;
function capabilityInt(value) {
  if (typeof value === "boolean") return null;
  if (typeof value === "number") {
    if (Number.isNaN(value) || value === Infinity || value === -Infinity) return null;
    const number = Math.trunc(value);
    return number > 0 ? number : null;
  }
  if (typeof value === "string") {
    const text = value.trim();
    if (!/^\d+$/.test(text)) return null;
    const number = Number(text);
    return number > 0 ? number : null;
  }
  return null;
}
function firstCapabilityInt(record2, keys) {
  for (const key of keys) {
    const number = capabilityInt(record2[key]);
    if (number !== null) return number;
  }
  return null;
}
function visionOf(record2) {
  for (const key of VISION_FLAG_KEYS) {
    if (record2[key] === true) return true;
  }
  for (const key of VISION_LIST_KEYS) {
    const kinds = record2[key];
    if (!Array.isArray(kinds)) continue;
    const values = new Set(kinds.map((k) => String(k).trim().toLowerCase()));
    if (values.has("image") || values.has("images") || values.has("vision") || values.has("multimodal")) {
      return true;
    }
  }
  return false;
}
function reasoning_field_of(raw) {
  for (const key of [
    "reasoning",
    "reasoning_config",
    "reasoningConfig",
    "thinking",
    "thinking_config",
    "thinkingConfig",
    // trae wire 目录:`{"default_level":"high","options":["light","high","extra_high"],
    // "support_thinking":true}`(2026-11-08 实测 get_detail_param)
    "reasoning_effort_config",
    "reasoningEffortConfig"
  ]) {
    const v = raw[key];
    if (v !== void 0 && v !== null && typeof v !== "boolean") return v;
  }
  for (const key of ["reasoning_efforts", "supported_reasoning_efforts", "supportedReasoningEfforts"]) {
    const v = raw[key];
    if (typeof v === "string" && v.trim() !== "") {
      const parts = v.split(/[,，;；|]/).map((s) => s.trim()).filter(Boolean);
      return parts.length > 0 ? { supportedEfforts: parts } : null;
    }
    const list = Array.isArray(v) ? v : [];
    if (list.length > 0) {
      const parts = list.map((x) => String(x ?? "").trim()).filter(Boolean);
      if (parts.length > 0) return { supportedEfforts: parts };
    }
  }
  return null;
}
function reasoning_efforts_of(reasoning, supports_reasoning = void 0) {
  if (reasoning !== null && reasoning !== void 0) {
    const r = reasoning && typeof reasoning === "object" && !Array.isArray(reasoning) ? reasoning : {};
    if (r["support_thinking"] === false || r["supports_thinking"] === false) return [];
    const rawList = Array.isArray(r["supportedEfforts"]) && r["supportedEfforts"] || Array.isArray(r["supported_efforts"]) && r["supported_efforts"] || Array.isArray(r["options"]) && r["options"] || Array.isArray(r["efforts"]) && r["efforts"] || [];
    const levels = orderRawLevels(rawList.map((x) => String(x ?? "")));
    if (levels.length > 0) return levels;
    const single = String(r["effort"] ?? r["default_effort"] ?? r["defaultEffort"] ?? "").trim();
    return single ? orderRawLevels([single]) : [];
  }
  return supports_reasoning === true ? null : [];
}
function reasoning_allows_off_of(reasoning) {
  if (!reasoning || typeof reasoning !== "object" || Array.isArray(reasoning)) return null;
  const r = reasoning;
  const v = r["canDisableThinking"];
  if (v === true) return true;
  if (v === false) return false;
  const mandatory = r["mandatory"];
  if (mandatory === true) return false;
  if (mandatory === false) return true;
  const efforts = Array.isArray(r["supportedEfforts"]) && r["supportedEfforts"] || Array.isArray(r["supported_efforts"]) && r["supported_efforts"] || Array.isArray(r["options"]) && r["options"] || [];
  for (const raw of efforts) {
    const name = String(raw ?? "").trim().toLowerCase();
    if (name === "none" || name === "off" || name === "disabled" || name === "disable") return true;
  }
  const supportThinking = r["support_thinking"] ?? r["supports_thinking"];
  if (supportThinking === true) return false;
  if (supportThinking === false) return null;
  return null;
}
function modelEntry(name, record2) {
  if (!record2 || typeof record2 !== "object" || Array.isArray(record2)) {
    return {
      id: name,
      context_window: null,
      max_output: null,
      vision: false,
      reasoning_efforts: null,
      reasoning_allows_off: null
    };
  }
  const r = record2;
  const reasoningField = reasoning_field_of(r);
  return {
    id: name,
    context_window: firstCapabilityInt(r, CONTEXT_KEYS),
    max_output: firstCapabilityInt(r, OUTPUT_KEYS),
    vision: visionOf(r),
    reasoning_efforts: reasoningField === null ? null : reasoning_efforts_of(reasoningField),
    reasoning_allows_off: reasoningField === null ? null : reasoning_allows_off_of(reasoningField)
  };
}
function parseModelEntries(payload) {
  let items;
  if (Array.isArray(payload)) {
    items = payload;
  } else if (payload && typeof payload === "object" && !Array.isArray(payload)) {
    items = null;
    for (const key of ["data", "models", "items", "result"]) {
      const value = payload[key];
      if (Array.isArray(value)) {
        items = value;
        break;
      }
    }
  } else {
    return null;
  }
  if (!Array.isArray(items)) return null;
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of items) {
    let name;
    let record2;
    if (typeof item === "string") {
      name = item.trim();
      record2 = null;
    } else if (item && typeof item === "object" && !Array.isArray(item)) {
      const r = item;
      name = String(r.id ?? r.model ?? r.name ?? "").trim();
      record2 = r;
    } else {
      continue;
    }
    if (!name || seen.has(name)) continue;
    seen.add(name);
    out.push(modelEntry(name.slice(0, MAX_MODEL_NAME), record2));
    if (out.length >= MAX_UPSTREAM_MODELS) break;
  }
  return out;
}

// core/collector/catalog.ts
var CatalogError = class extends Error {
  kind = "catalog";
  constructor(message) {
    super(message);
    this.name = "CatalogError";
  }
};
function positive_int(value) {
  const num = number_of(value);
  if (num === null || !Number.isFinite(num) || num <= 0) return null;
  return Math.floor(num);
}
function nonempty_str(value) {
  return typeof value === "string" ? value.trim() : "";
}
function rate_of(value, allowZero = false) {
  const num = number_of(value);
  if (num === null || !Number.isFinite(num) || num < 0) return null;
  if (num === 0 && !allowZero) return null;
  return num;
}
function record(value) {
  return typeof value === "object" && value !== null && !Array.isArray(value) ? value : {};
}
function is_list(value) {
  return Array.isArray(value) ? value : [];
}
var CATALOG_PROVIDERS = ["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"];
var CATALOG_TIMEOUT_MS = 8e3;
function catalog_supported(provider_id) {
  const p = String(provider_id ?? "").trim().toLowerCase();
  return CATALOG_PROVIDERS.includes(p);
}
var TRAE_REMOTE_BASES = {
  cn: "https://solo.trae.cn/api/remote/v1",
  ai: "https://coresg-normal.trae.ai/api/remote/v1"
};
var TRAE_WIRE_PATH = "/api/ide/v1/get_detail_param";
var TRAE_WIRE_FUNCTIONS = {
  cn: ["solo_work_remote"],
  ai: ["solo_work_remote"]
};
var TRAE_REMOTE_FUNCTIONS = ["solo_work_remote"];
function trae_region_dressing(region) {
  if (region === "ai") {
    return {
      referer: "https://coresg-normal.trae.ai/",
      timezone: "Asia/Singapore",
      language: "en"
    };
  }
  return {
    referer: "https://solo.trae.cn/",
    timezone: "Asia/Shanghai",
    language: "zh-cn"
  };
}
function trae_wire_body(fn) {
  return {
    function: fn,
    config_names: null,
    need_prompt: false,
    current_config_info: null,
    poly_prompt: true,
    mode_type: null,
    agent_type: null
  };
}
function wire_credit_multiplier(config) {
  const raw = config["display_contact_config"];
  if (typeof raw !== "string" || raw.trim() === "") return null;
  let parsed;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  const consumption = record(record(parsed)["consumption_rate"]);
  if (consumption["enable"] !== true) return null;
  return rate_of(record(consumption["data"])["rate"]);
}
function parse_trae_wire_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["config_name"]);
  if (!mid) return null;
  const display = record(raw["display_config"]);
  const details = raw["model_detail_list"];
  const detail = is_list(details).length > 0 ? record(is_list(details)[0]) : {};
  const tokens = record(raw["context_window_tokens"]);
  const context = positive_int(tokens["max"]) ?? positive_int(tokens["dev"]) ?? positive_int(detail["prompt_max_tokens"]);
  return {
    id: mid,
    name: nonempty_str(display["display_name"]) || mid,
    vision: raw["multimodal"] === true,
    context_window: context,
    max_output: positive_int(detail["max_tokens"]),
    rate: wire_credit_multiplier(raw),
    origin: "wire",
    callable: true,
    // trae 的能力字段散在 display_config 与 model_detail_list 里,字段名也没有共识,
    // 所以走通用探测(见 `reasoning_field_of`)—— 探不到就是 `[]`/`null`,不猜。
    reasoning_efforts: reasoning_efforts_of(
      reasoning_field_of(raw) ?? reasoning_field_of(display) ?? reasoning_field_of(detail)
    ),
    reasoning_allows_off: reasoning_allows_off_of(
      reasoning_field_of(raw) ?? reasoning_field_of(display) ?? reasoning_field_of(detail)
    )
  };
}
function parse_trae_remote_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["name"]);
  if (!mid) return null;
  const tokens = record(raw["context_window_tokens"]);
  const context = positive_int(tokens["max"]) ?? positive_int(tokens["dev"]);
  let features = {};
  if (typeof raw["features"] === "string") {
    try {
      features = record(JSON.parse(raw["features"]));
    } catch {
      features = {};
    }
  }
  const consumption = record(features["consumption_rate"]);
  const rate = consumption["enable"] === true ? rate_of(record(consumption["data"])["rate"]) : null;
  return {
    id: mid,
    name: nonempty_str(raw["display_name"]) || mid,
    vision: raw["multimodal"] === true,
    context_window: context,
    // 远程目录不给输出上限 —— 宁可空着也不猜。
    max_output: null,
    rate,
    origin: "remote",
    callable: false,
    reasoning_efforts: reasoning_efforts_of(reasoning_field_of(raw) ?? reasoning_field_of(features)),
    reasoning_allows_off: reasoning_allows_off_of(
      reasoning_field_of(raw) ?? reasoning_field_of(features)
    )
  };
}
function prefer_stronger(neu, old) {
  if (old === void 0) return neu;
  const newCtx = neu.context_window ?? 0;
  const oldCtx = old.context_window ?? 0;
  if (newCtx > oldCtx) return neu;
  if (newCtx === oldCtx && (neu.max_output ?? 0) > (old.max_output ?? 0)) return neu;
  return old;
}
function display_key(name) {
  return (name || "").split(/\s+/).filter(Boolean).join(" ").toLowerCase();
}
function merge_trae(remote, wire) {
  const wireByDisplay = /* @__PURE__ */ new Map();
  for (const entry of Object.values(wire)) {
    if (!wireByDisplay.has(display_key(entry.id))) wireByDisplay.set(display_key(entry.id), entry);
    if (!wireByDisplay.has(display_key(entry.name))) wireByDisplay.set(display_key(entry.name), entry);
  }
  const entries = [];
  for (const up of Object.values(remote)) {
    let hit = wire[up.id];
    if (hit === void 0) {
      hit = wireByDisplay.get(display_key(up.id)) ?? wireByDisplay.get(display_key(up.name));
    }
    if (hit === void 0) {
      entries.push({ ...up, callable: false });
      continue;
    }
    entries.push({
      id: hit.id,
      name: up.name || hit.name,
      vision: Boolean(up.vision || hit.vision),
      context_window: hit.context_window ?? up.context_window,
      max_output: hit.max_output ?? up.max_output,
      rate: hit.rate ?? up.rate,
      origin: "wire",
      callable: true,
      // ⚠️ 思考档位只在 wire 行里有(2026-11-08:`reasoning_effort_config`),
      // 合成时**必须带过来** —— 漏了它,「从上游获取思考强度」对 trae 永远是
      // 「上游没给档位」,尽管上游明明给了 light/high/extra_high。
      reasoning_efforts: hit.reasoning_efforts ?? up.reasoning_efforts,
      reasoning_allows_off: hit.reasoning_allows_off ?? up.reasoning_allows_off
    });
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return entries;
}
async function fetch_trae_catalog(account, opts = {}) {
  const region = normalize_region(account.region ?? void 0);
  const extras = account.extras ?? {};
  const identity = resolve_identity(account.token, extras);
  const chatBase = opts.baseUrl ?? account.baseUrl ?? resolve_api_base(void 0, region, extras);
  const warnings = [];
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const wireHeaders = build_headers(account.token, identity, randomBytes(16).toString("hex"));
  wireHeaders["Accept"] = "application/json";
  const wire = {};
  for (const fn of TRAE_WIRE_FUNCTIONS[region] ?? TRAE_WIRE_FUNCTIONS.cn) {
    let payload;
    try {
      const res = await fetchFn(`${chatBase.replace(/\/+$/, "")}${TRAE_WIRE_PATH}`, {
        method: "POST",
        headers: wireHeaders,
        body: JSON.stringify(trae_wire_body(fn)),
        signal: AbortSignal.timeout(timeoutMs)
      });
      if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
      payload = JSON.parse(await res.text());
    } catch (err) {
      warnings.push(`trae ${fn} 名单失败:${err instanceof Error ? err.message : String(err)}`);
      continue;
    }
    const rows = record(payload)["config_info_list"];
    for (const raw of is_list(rows)) {
      const entry = parse_trae_wire_model(raw);
      if (entry === null) continue;
      wire[entry.id] = prefer_stronger(entry, wire[entry.id]);
    }
  }
  const remote = {};
  const dress = trae_region_dressing(region);
  const remoteHeaders = {
    Authorization: `Cloud-IDE-JWT ${account.token}`,
    Accept: "application/json",
    "x-trae-client-type": "web",
    "x-trae-user-timezone": dress.timezone,
    "x-preferenced-language": dress.language,
    Referer: dress.referer,
    "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
  };
  try {
    const base = TRAE_REMOTE_BASES[region] ?? TRAE_REMOTE_BASES.cn;
    const u = new URL(`${base.replace(/\/+$/, "")}/models`);
    u.searchParams.set("functions", TRAE_REMOTE_FUNCTIONS.join(","));
    const res = await fetchFn(u.toString(), { headers: remoteHeaders, signal: AbortSignal.timeout(timeoutMs) });
    if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
    const payload = JSON.parse(await res.text());
    const groups = record(record(payload)["data"])["list"];
    for (const group of is_list(groups)) {
      for (const raw of is_list(record(group)["models"])) {
        const entry = parse_trae_remote_model(raw);
        if (entry === null) continue;
        remote[entry.id] = prefer_stronger(entry, remote[entry.id]);
      }
    }
  } catch (err) {
    warnings.push(`trae 远程目录失败:${err instanceof Error ? err.message : String(err)}`);
  }
  let entries;
  if (Object.keys(remote).length === 0 && Object.keys(wire).length > 0) {
    warnings.push(
      "trae 远程目录没取到,改用 chat 名单;这份清单可能含 IDE 内部条目(custom_model_*/search_agent_*)"
    );
    entries = Object.values(wire).sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  } else {
    entries = merge_trae(remote, wire);
  }
  return {
    provider: "trae",
    entries,
    source: entries.length > 0 ? "api" : "empty",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings
  };
}
var WORKBUDDY_GLOBAL_CONFIG_PATH = "/v3/config";
var WORKBUDDY_PERSONAL_MODELS_PATH = "/v2/enterprises/personal/models";
var WORKBUDDY_CLI_UA = "CLI/2.63.2 CodeBuddy/2.63.2";
var WORKBUDDY_DESKTOP_UA = "WorkBuddy/5.5.2";
var CREDITS_RATE_RE = /x\s*([0-9.]+)/;
var NATIVE_MODALITY_BY_MODEL_ID = {
  "deepseek-v4-pro": "text",
  "glm-5.1": "text",
  "glm-5.2": "text",
  "glm-5.3": "text",
  hy3: "text",
  "hy4-preview": "text",
  "deepseek-v4.1-flash": "multimodal",
  "glm-5.3-flash": "multimodal",
  "glm-5v-turbo": "multimodal",
  "kimi-k2.6": "multimodal",
  "kimi-k2.7": "multimodal",
  "kimi-k3-1": "multimodal",
  "minimax-m3": "multimodal"
};
function workbuddy_vision_default(model_id, supports_images, disabled_multimodal = null) {
  if (supports_images === false || disabled_multimodal === true) return false;
  return NATIVE_MODALITY_BY_MODEL_ID[model_id] === "multimodal";
}
function parse_workbuddy_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["id"]);
  if (!mid || raw["disabled"] === true) return null;
  const context = positive_int(raw["maxInputTokens"]);
  const output = positive_int(raw["maxOutputTokens"]);
  if (context === null || output === null) return null;
  const supportsImages = raw["disabledMultimodal"] === true ? false : typeof raw["supportsImages"] === "boolean" ? raw["supportsImages"] : null;
  let rate = null;
  const credits = raw["credits"];
  if (typeof credits === "string") {
    const m = CREDITS_RATE_RE.exec(credits);
    if (m) rate = rate_of(m[1], true);
  }
  return {
    id: mid,
    name: nonempty_str(raw["name"]) || mid,
    vision: workbuddy_vision_default(mid, supportsImages, raw["disabledMultimodal"]),
    context_window: context,
    max_output: output,
    rate,
    origin: "config",
    callable: true,
    reasoning_efforts: reasoning_efforts_of(raw["reasoning"], raw["supportsReasoning"]),
    reasoning_allows_off: reasoning_allows_off_of(raw["reasoning"])
  };
}
function select_cli_models(raw_models, agents) {
  const byId = /* @__PURE__ */ new Map();
  for (const raw of is_list(raw_models)) {
    const entry = parse_workbuddy_model(raw);
    if (entry !== null && !byId.has(entry.id)) byId.set(entry.id, entry);
  }
  let order = [];
  for (const agent of is_list(agents)) {
    const row = record(agent);
    if (row["name"] === "cli" && is_list(row["models"]).length > 0) {
      order = is_list(row["models"]).map(nonempty_str).filter(Boolean);
      break;
    }
  }
  if (order.length > 0) {
    const picked = [];
    for (const id of order) {
      const hit = byId.get(id);
      if (hit) picked.push(hit);
    }
    if (picked.length > 0) return picked;
  }
  return [...byId.values()];
}
async function fetch_workbuddy_catalog(account, opts = {}) {
  const realm = normalize_region2(
    (account.region ?? "").toString().trim() || detect_region_from_token(account.token)
  );
  const extras = account.extras ?? {};
  const domain = nonempty_str(extras["domain"]);
  const uid = nonempty_str(account.uid) || nonempty_str(extras["uin"]);
  const enterprise = nonempty_str(account.enterprise_id) || nonempty_str(extras["enterprise_id"]);
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const warnings = [];
  const readConfig = async (url, headers) => {
    let res;
    let text;
    try {
      res = await fetchFn(url, { headers, signal: AbortSignal.timeout(timeoutMs) });
    } catch (err) {
      throw new CatalogError(`连接失败:${err instanceof Error ? err.message : String(err)}`);
    }
    if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
    try {
      text = await res.text();
    } catch (err) {
      throw new CatalogError(`响应读取失败:${err instanceof Error ? err.message : String(err)}`);
    }
    let payload;
    try {
      payload = JSON.parse(text);
    } catch {
      throw new CatalogError("响应不是 JSON");
    }
    const root = record(payload);
    const code = root["code"];
    if (code !== void 0 && code !== null && Number(code) !== 0) {
      throw new CatalogError(`业务失败 code=${String(code)}:${nonempty_str(root["msg"])}`);
    }
    const data = record(root["data"]);
    const rows = select_cli_models(data["models"], data["agents"]);
    if (rows.length === 0) {
      throw new CatalogError("响应里没有可用模型(上下文 / 输出上限缺失或为 0)");
    }
    return rows;
  };
  let entries;
  if (realm === "cn") {
    const base = (opts.baseUrl ?? REGION_BASES.cn).replace(/\/+$/, "");
    const headers = {
      Authorization: `Bearer ${account.token}`,
      Accept: "application/json",
      "User-Agent": WORKBUDDY_CLI_UA,
      Origin: base,
      Referer: `${base}/`
    };
    if (uid) headers["X-User-Id"] = uid;
    if (enterprise) headers["X-Enterprise-Id"] = enterprise;
    try {
      entries = await readConfig(`${base}${WORKBUDDY_GLOBAL_CONFIG_PATH}`, headers);
    } catch (err) {
      warnings.push(
        `workbuddy ${WORKBUDDY_GLOBAL_CONFIG_PATH} 失败,回退 ${WORKBUDDY_PERSONAL_MODELS_PATH}:${err instanceof Error ? err.message : String(err)}`
      );
      entries = await readConfig(`${base}${WORKBUDDY_PERSONAL_MODELS_PATH}`, headers);
    }
  } else {
    const base = (opts.baseUrl ?? REGION_BASES.global).replace(/\/+$/, "");
    const headers = {
      Authorization: `Bearer ${account.token}`,
      Accept: "application/json",
      "User-Agent": WORKBUDDY_DESKTOP_UA,
      "X-Product": "SaaS",
      "X-Requested-With": "XMLHttpRequest",
      Connection: "close"
    };
    if (uid) headers["X-User-Id"] = uid;
    if (domain) headers["X-Domain"] = domain;
    entries = await readConfig(`${base}${WORKBUDDY_GLOBAL_CONFIG_PATH}`, headers);
  }
  return {
    provider: "workbuddy",
    entries,
    source: "api",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings
  };
}
var SENSENOVA_MODELS_PATH = "/v1/models";
var SENSENOVA_CATALOG_BASE = "https://token.sensenova.cn";
function sensenova_models_url(base = "") {
  const root = (base || "").trim().replace(/\/+$/, "") || SENSENOVA_CATALOG_BASE;
  return root.endsWith("/v1") ? `${root}/models` : `${root}${SENSENOVA_MODELS_PATH}`;
}
function parse_sensenova_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["id"]);
  if (!mid) return null;
  const modalities = raw["input_modalities"];
  const vision = is_list(modalities).includes("image");
  const features = is_list(raw["supported_features"]);
  const supportsReasoning = features.includes("reasoning") || nonempty_str(raw["reasoning_efforts"]) !== null;
  return {
    id: mid,
    name: nonempty_str(raw["name"]) || mid,
    vision,
    context_window: positive_int(raw["context_length"]),
    max_output: positive_int(raw["max_output_length"]),
    rate: null,
    origin: "config",
    callable: true,
    reasoning_efforts: reasoning_efforts_of(
      reasoning_field_of(raw),
      supportsReasoning === true ? true : void 0
    ),
    reasoning_allows_off: reasoning_allows_off_of(reasoning_field_of(raw))
  };
}
async function fetch_sensenova_catalog(account, opts = {}) {
  if (!account.token) {
    throw new CatalogError("sensenova 没有可用 API key,拉不了模型目录");
  }
  const url = sensenova_models_url(opts.baseUrl ?? account.baseUrl ?? "");
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  let res;
  let text;
  try {
    res = await fetchFn(url, {
      headers: {
        Authorization: `Bearer ${account.token}`,
        Accept: "application/json",
        "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36"
      },
      signal: AbortSignal.timeout(timeoutMs)
    });
  } catch (err) {
    throw new CatalogError(`连接失败:${err instanceof Error ? err.message : String(err)}`);
  }
  if (res.status >= 400) throw new CatalogError(`HTTP ${res.status}`);
  try {
    text = await res.text();
  } catch (err) {
    throw new CatalogError(`响应读取失败:${err instanceof Error ? err.message : String(err)}`);
  }
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new CatalogError("响应不是 JSON");
  }
  const entries = [];
  for (const raw of is_list(record(payload)["data"])) {
    const entry = parse_sensenova_model(raw);
    if (entry !== null) entries.push(entry);
  }
  if (entries.length === 0) {
    throw new CatalogError("sensenova /v1/models 没有返回可用模型");
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    provider: "sensenova",
    entries,
    source: "api",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings: []
  };
}
function minimax_entry_of(m) {
  return {
    // ⚠️ 登记键用**本地 id**(minimax-agent 等),不是上游串:
    // minimax-agent / m3.1-flash / m3.1-flash-thinking 三行的 upstream 相同
    // (MiniMax-M3.1-Flash,thinking 靠 thinking_config 区分),拿上游串当 id
    // 会在 real_model 里塌缩成一行。将来接 minimax GatewayAdapter 时,
    // 本地 id → 上游模型 + 变体的映射在这里的表里现成。
    id: m.id,
    name: m.name,
    vision: m.vision,
    context_window: m.context,
    max_output: m.output,
    rate: null,
    origin: "router",
    // image 行不是 chat 端点认的名单(参考实现的 /v1/models 也只放 chat 类)。
    callable: m.upstreamModel !== "",
    // switchable / forced = 支持思考;none = 无思考(空数组 = 明说不支持)。
    reasoning_efforts: m.reasoning === "none" ? [] : ["low", "medium", "high", "max"],
    // ⚠️ **一律不可关**(2026-11-08 真机):MiniMax 直连 LLM 对
    // `thinking:{type:"disabled"}`(以及 `reasoning.effort:"none"`)回
    // 400 `requires adaptive thinking`。所以即使是 switchable 也不能声明
    // allows_off —— 声明了只会让用户在界面上选到一个必定失败的「关闭」。
    reasoning_allows_off: m.reasoning === "none" ? null : false
  };
}
async function fetch_minimax_catalog(account, opts = {}) {
  const warnings = [];
  const raw = account.extras ?? {};
  const cred = minimaxAccountOf({
    token: account.token,
    region: (account.region ?? "").toString().trim().toLowerCase() || "cn",
    extra: raw
  });
  if (opts.baseUrl) cred.baseUrl = opts.baseUrl;
  let available = null;
  if (!cred.uuid || !cred.deviceId) {
    warnings.push("minimax 目录未按账号权限过滤:账号缺少 uuid / device_id,无法调 membership 接口");
  } else {
    try {
      available = await minimaxModelAccess(cred, {
        fetchFn: opts.fetchFn,
        timeoutMs: opts.timeoutMs ?? CATALOG_TIMEOUT_MS
      });
      if (available === null) {
        warnings.push("minimax 目录未按账号权限过滤:membership 未返回 model_display");
      }
    } catch (err) {
      warnings.push(
        `minimax 目录未按账号权限过滤:${err instanceof Error ? err.message : String(err)}`
      );
    }
  }
  const normalized = available === null ? null : new Set(Array.from(available, (s) => s.toLowerCase()));
  const kept = MINIMAX_MODELS.filter((m) => {
    if (normalized === null || m.upstreamModel === "") return true;
    return normalized.has(m.upstreamModel.toLowerCase());
  });
  const entries = kept.map(minimax_entry_of);
  return {
    provider: "minimax",
    entries,
    source: "api",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings
  };
}
function parse_codearts_model(value) {
  const raw = record(value);
  const mid = nonempty_str(raw["model_id"]);
  if (!mid) return null;
  return {
    id: mid,
    name: nonempty_str(raw["model_name"]) || mid,
    vision: raw["supports_images"] === true,
    context_window: positive_int(raw["context_window"]),
    max_output: positive_int(raw["max_tokens"]),
    rate: null,
    origin: "remote",
    callable: raw["enable"] !== false && raw["display_enabled"] !== false,
    // 上游目录不思考档位/可否关思考字段 → 未知(null),网关不拦。
    reasoning_efforts: null,
    reasoning_allows_off: null
  };
}
async function fetch_codearts_catalog(account, opts = {}) {
  const raw = account.extras ?? {};
  const accessKey = nonempty_str(raw["accessKey"]);
  const secretKey = nonempty_str(raw["secretKey"]);
  if (accessKey === "" || secretKey === "") {
    throw new CatalogError("codearts 账号缺少 accessKey / secretKey,拉不了模型目录");
  }
  const base = (opts.baseUrl || account.baseUrl || CODEARTS_BASE_CN).replace(/\/+$/, "");
  const url = `${base}${CODEARTS_MODELS_PATH}`;
  const signed = signCodeartsRequest({
    accessKey,
    secretKey,
    ...nonempty_str(raw["securityToken"]) !== "" ? { securityToken: String(raw["securityToken"]) } : {},
    method: "GET",
    url,
    headers: {
      ...codeartsIdentityHeaders({
        accessKey,
        ...nonempty_str(raw["domainId"]) !== "" ? { domainId: String(raw["domainId"]) } : {}
      }),
      // 签名后追加,不进 SignedHeaders。
      "Agent-Type": "PromptCenter"
    }
  });
  const fetchFn = opts.fetchFn ?? fetch;
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await fetchFn(url, { method: "GET", headers: signed.headers, signal: controller.signal });
  } catch (err) {
    throw new CatalogError(
      controller.signal.aborted ? `codearts 模型目录超时(${timeoutMs}ms)` : `codearts 模型目录连接失败:${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw new CatalogError(`codearts ${CODEARTS_MODELS_PATH} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new CatalogError("codearts 模型目录响应不是 JSON");
  }
  const entries = [];
  for (const row of is_list(record(payload)["builtinModels"])) {
    const entry = parse_codearts_model(row);
    if (entry !== null) entries.push(entry);
  }
  if (entries.length === 0) {
    throw new CatalogError("codearts /v1/model/builtin 没有返回可用模型");
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    provider: "codearts",
    entries,
    source: "api",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings: []
  };
}
function parse_astudio_model(value) {
  const raw = record(value);
  const id = nonempty_str(raw["slug"]);
  if (id === "") return null;
  const modalities = is_list(raw["input_modalities"]).map((m) => String(m ?? "").toLowerCase());
  const visibility = nonempty_str(raw["visibility"]).toLowerCase();
  return {
    id,
    name: nonempty_str(raw["display_name"]) || id,
    vision: modalities.some((m) => m.includes("image")),
    context_window: positive_int(raw["context_window"]),
    max_output: positive_int(raw["max_output_tokens"]),
    rate: null,
    origin: "remote",
    callable: raw["supported_in_api"] === true && visibility !== "hidden",
    // 上游目录不思考档位/可否关思考字段 → 未知(null),网关不拦。
    reasoning_efforts: null,
    reasoning_allows_off: null
  };
}
function astudio_model_rows(payload) {
  const root = record(payload);
  const data = root["data"];
  return [
    ...is_list(root["models"]),
    ...is_list(data),
    ...is_list(record(data)["models"])
  ];
}
async function fetch_astudio_catalog(account, opts = {}) {
  const token = nonempty_str(account.token);
  if (token === "") throw new CatalogError("astudio 账号缺少 modelBearerToken,拉不了模型目录");
  const base = (opts.baseUrl || account.baseUrl || ASTUDIO_MODEL_BASE).replace(/\/+$/, "");
  const url = `${base}${ASTUDIO_MODELS_PATH}`;
  const controller = new AbortController();
  const timeoutMs = opts.timeoutMs ?? CATALOG_TIMEOUT_MS;
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  let resp;
  try {
    resp = await (opts.fetchFn ?? fetch)(url, {
      method: "GET",
      headers: build_astudio_model_headers(token, false),
      signal: controller.signal
    });
  } catch (err) {
    throw new CatalogError(
      controller.signal.aborted ? `astudio 模型目录超时(${timeoutMs}ms)` : `astudio 模型目录连接失败:${err instanceof Error ? err.message : String(err)}`
    );
  } finally {
    clearTimeout(timer);
  }
  const text = await resp.text();
  if (resp.status >= 400) throw new CatalogError(`astudio ${ASTUDIO_MODELS_PATH} HTTP ${resp.status}: ${text.slice(0, 300)}`);
  let payload;
  try {
    payload = JSON.parse(text);
  } catch {
    throw new CatalogError("astudio 模型目录响应不是 JSON");
  }
  const root = record(payload);
  const code = number_of(root["code"]);
  if (code !== null && code !== 0) {
    const message = nonempty_str(root["message"]);
    throw new CatalogError(
      `astudio ${ASTUDIO_MODELS_PATH} 业务失败 code=${code}${message !== "" ? `: ${message.slice(0, 300)}` : ""}`
    );
  }
  const rows = astudio_model_rows(payload);
  const entries = [];
  const seen = /* @__PURE__ */ new Set();
  for (const row of rows) {
    const entry = parse_astudio_model(row);
    if (entry === null) continue;
    if (seen.has(entry.id)) continue;
    seen.add(entry.id);
    entries.push(entry);
  }
  if (entries.length === 0) {
    throw new CatalogError(`astudio ${ASTUDIO_MODELS_PATH} 没有返回可用模型`);
  }
  entries.sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
  return {
    provider: "astudio",
    entries,
    source: "api",
    fetched_at: Math.floor(Date.now() / 1e3),
    warnings: []
  };
}
async function fetch_catalog(provider_id, account, opts = {}) {
  const provider = String(provider_id ?? "").trim().toLowerCase();
  if (provider === "trae") return fetch_trae_catalog(account, opts);
  if (provider === "workbuddy") return fetch_workbuddy_catalog(account, opts);
  if (provider === "sensenova") return fetch_sensenova_catalog(account, opts);
  if (provider === "codearts") return fetch_codearts_catalog(account, opts);
  if (provider === "astudio") return fetch_astudio_catalog(account, opts);
  if (provider === "minimax") return fetch_minimax_catalog(account, opts);
  throw new CatalogError(`${provider} 没有可拉取的上游模型目录`);
}

// panel/channels-sync.ts
function nextSupportsVision(existing, entry) {
  return entry.vision ? 1 : existing;
}
function nextDeclaredCapability(existing, upstream) {
  if (existing !== null && existing !== void 0) return existing;
  return upstream ?? null;
}
var FIXED_EXPIRY_PROVIDERS = /* @__PURE__ */ new Set(["workrally"]);
function beijingDayEndSecondsOf(now) {
  const dayEnd = periodEndSecondsOf(beijingDayKey(now));
  return dayEnd === null ? null : dayEnd - BEIJING_OFFSET_S;
}
function createChannelsSyncDomain(ctx, deps) {
  const { chQuotaCache: chQuotaCache2, chQuotaGate: chQuotaGate2, chQuotaInflight: chQuotaInflight2, stripMemberFromLogicalModels } = deps;
  const chQuotaCooldownMs = () => {
    const raw = ctx.db.setting.get("external_refresh.interval_hours")?.v ?? "24";
    const hours = Number(raw);
    const h = Number.isFinite(hours) && hours > 0 ? hours : 24;
    return h * 3600 * 1e3;
  };
  const pluginBindingOf = (pid) => {
    if (pid === "") return void 0;
    try {
      return ctx.pluginChannelOf?.(pid);
    } catch {
      return void 0;
    }
  };
  const failedSnapshotOf = (credentialKeyValue, why) => ({
    credentialKey: credentialKeyValue,
    remaining: null,
    limit: null,
    expires_at: null,
    fetched_at: Math.floor(Date.now() / 1e3),
    packs: [],
    error: why instanceof Error ? why.message : String(why)
  });
  const pluginQuotaSnapshotOf = async (pid, username) => {
    const binding = pluginBindingOf(pid);
    if (binding === void 0) return void 0;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return void 0;
    const scope = credentialProviderOf(binding, pid);
    const key = credentialKey(scope, username);
    try {
      const credRow = await ctx.vault.get(scope, username);
      if (credRow?.raw?.signIn === "expired") {
        const failed = failedSnapshotOf(key, "该账号的 refresh_token 已被上游作废，需重新授权");
        chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
    } catch {
    }
    try {
      const result = await auth.pluginUsage(binding.pluginProvider, username);
      if (!result.ok) {
        const failed = failedSnapshotOf(key, result.error ?? "插件额度读取失败");
        chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
      const mapped = quotaSnapshotOf(result.windows ?? [], {
        credentialKey: key,
        fetchedAt: Math.floor(Date.now() / 1e3),
        ...result.error !== void 0 ? { error: result.error } : {}
      });
      const fixedExpiry = FIXED_EXPIRY_PROVIDERS.has(pid) && mapped.expires_at === null ? beijingDayEndSecondsOf(Math.floor(Date.now() / 1e3)) : null;
      const prevSnapshot = chQuotaCache2.get(key)?.snapshot;
      const inheritedLayers = {};
      if (typeof prevSnapshot?.w5_remaining === "number") {
        inheritedLayers.w5_remaining = prevSnapshot.w5_remaining;
      }
      if (typeof prevSnapshot?.w7_remaining === "number") {
        inheritedLayers.w7_remaining = prevSnapshot.w7_remaining;
      }
      const snapshot = {
        credentialKey: mapped.credentialKey,
        remaining: mapped.remaining,
        limit: mapped.limit,
        expires_at: mapped.expires_at ?? fixedExpiry,
        fetched_at: mapped.fetched_at,
        packs: [],
        error: mapped.error ?? null,
        ...inheritedLayers
      };
      chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot });
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      return snapshot;
    } catch (err) {
      const failed = failedSnapshotOf(key, err);
      chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
      return failed;
    }
  };
  const pluginCatalogResultOf = async (pid, username) => {
    const binding = pluginBindingOf(pid);
    if (binding === void 0) return void 0;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return void 0;
    const result = await auth.pluginModels(binding.pluginProvider);
    if (!result.ok) {
      if ((result.error ?? "").includes(NO_CATALOG_CAPABILITY)) {
        return void 0;
      }
      throw new Error(result.error ?? "插件目录读取失败");
    }
    const capabilities = result.capabilities ?? {};
    const families = result.families ?? {};
    const WORKRALLY_RANDOM_ID = /^[a-z0-9]{10}$/i;
    const modelIds = (result.models ?? []).filter((id) => {
      if (pid !== "workrally") return true;
      const bare = id.includes("/") ? id.slice(id.indexOf("/") + 1) : id;
      return !WORKRALLY_RANDOM_ID.test(bare);
    });
    const entries = modelIds.map((id) => {
      const cap = capabilities[id] ?? {};
      const name = typeof cap.name === "string" && cap.name !== "" ? cap.name : id;
      const family = families[id];
      const entry = {
        id,
        name,
        vision: cap.vision === true,
        context_window: typeof cap.context === "number" ? cap.context : null,
        max_output: typeof cap.maxOutput === "number" ? cap.maxOutput : null,
        rate: null,
        // origin=config：这些名字是**插件声明的**（不是 as-one 亲手拉的远程目录），
        // 归到「配置声明」比冒充 `remote` 更诚实。
        origin: "config",
        // 插件给的是模型清单本身，不对「chat 端点认不认」再表态 → 视为可调用。
        callable: true
      };
      if (family !== void 0) entry.family = family;
      return entry;
    });
    const catalogResult = {
      provider: pid,
      entries,
      source: entries.length > 0 ? "api" : "empty",
      fetched_at: Math.floor(Date.now() / 1e3),
      warnings: []
    };
    chCatalogCache.set(`${pid}/${username}`, { fetchedAtMs: Date.now(), result: catalogResult });
    return catalogResult;
  };
  const chQuotaFetch = async (pid, username) => {
    const pluginSnap = await pluginQuotaSnapshotOf(pid, username);
    if (pluginSnap !== void 0) return pluginSnap;
    const key = credentialKey(pid, username);
    if (!CH_QUOTA_PROVIDERS.has(pid)) return null;
    if (pid === "sensenova") {
      const probe = deps.probeSensenovaQuota;
      if (typeof probe !== "function") return null;
      try {
        const snap = await probe(username);
        if (snap !== null) chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot: snap });
        return snap;
      } catch (err) {
        const failed = {
          credentialKey: key,
          remaining: null,
          limit: null,
          expires_at: null,
          fetched_at: Math.floor(Date.now() / 1e3),
          packs: [],
          error: err instanceof Error ? err.message : String(err)
        };
        chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot: failed });
        return failed;
      }
    }
    const cred = await ctx.vault.get(pid, username);
    const token = cred?.secret ?? null;
    if (!token || !cred) return null;
    const raw = cred.raw ?? {};
    const account = {
      credentialKey: key,
      provider: pid,
      username,
      token,
      region: strOf(raw, "region"),
      uid: strOf(raw, "uid") ?? strOf(raw, "user_id"),
      enterprise_id: strOf(raw, "enterprise_id"),
      extras: raw
    };
    let snapshot;
    try {
      snapshot = pid === "trae" ? await probe_trae_quota(account) : pid === "minimax" ? await probe_minimax_quota(account, {
        // 401 时自动 refresh 续期并重试(2026-11-07):minimax token
        // 只有数小时寿命,过期后不续期就永远「未采集」。
        onAuthExpired: (acct) => renewMinimaxAccount(acct, { vault: ctx.vault, provider: pid, username })
      }) : pid === "codearts" ? await probe_codearts_quota(account) : pid === "astudio" ? await astudioProbeQuota(account) : await probe_workbuddy_quota(account);
    } catch (err) {
      snapshot = {
        credentialKey: key,
        remaining: null,
        limit: null,
        expires_at: null,
        fetched_at: Math.floor(Date.now() / 1e3),
        packs: [],
        error: err instanceof Error ? err.message : String(err)
      };
    }
    if (pid === "minimax" && typeof snapshot.opGroupId === "string" && snapshot.opGroupId !== "") {
      try {
        const current = (await ctx.vault.get(pid, username))?.raw?.opGroupId;
        if (typeof current !== "string" || current !== snapshot.opGroupId) {
          await ctx.vault.rotate(pid, username, { rawPatch: { opGroupId: snapshot.opGroupId } });
        }
      } catch {
      }
    }
    chQuotaCache2.set(key, { fetchedAtMs: Date.now(), snapshot });
    try {
      ctx.scheduler.invalidate();
    } catch {
    }
    return snapshot;
  };
  function catalogCooldownStateOf(pid) {
    const cooldownS = Math.round(chQuotaCooldownMs() / 1e3);
    let newest = 0;
    for (const [key, entry] of chCatalogCache.entries()) {
      if (!key.startsWith(`${pid}/`)) continue;
      if (entry.fetchedAtMs > newest) newest = entry.fetchedAtMs;
    }
    const ageS = newest > 0 ? Math.round((Date.now() - newest) / 1e3) : null;
    const nextInS = ageS === null ? null : Math.max(0, cooldownS - ageS);
    return {
      armed: false,
      cooldown_s: cooldownS,
      catalog_age_s: ageS,
      quota_age_s: null,
      catalog_next_in_s: nextInS,
      quota_next_in_s: null,
      cooling: ageS !== null && nextInS !== null && nextInS > 0,
      quota_exhausted: null
    };
  }
  const chMaybeFetchQuota = (pid, username, force = false) => {
    const key = credentialKey(pid, username);
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    if (!force) {
      const cached2 = chQuotaCache2.get(key);
      if (cached2 && now - cached2.fetchedAtMs < cd) return;
      if (now - (chQuotaGate2.get(key) ?? 0) < cd) return;
    }
    chQuotaGate2.set(key, now);
    if (!chQuotaInflight2.has(key)) {
      const p = chQuotaFetch(pid, username).finally(() => chQuotaInflight2.delete(key));
      chQuotaInflight2.set(key, p);
    }
  };
  const chAwaitQuota = async (pid, username, force = false) => {
    const key = credentialKey(pid, username);
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    const cached2 = chQuotaCache2.get(key);
    if (!force && cached2 && now - cached2.fetchedAtMs < cd) return cached2.snapshot;
    if (!force && now - (chQuotaGate2.get(key) ?? 0) < cd) {
      if (cached2) return cached2.snapshot;
      const inflight = chQuotaInflight2.get(key);
      if (inflight) return inflight;
      return null;
    }
    chQuotaGate2.set(key, now);
    const p = chQuotaFetch(pid, username);
    chQuotaInflight2.set(key, p.finally(() => chQuotaInflight2.delete(key)));
    return p;
  };
  const catalogAccountOf = async (pid, username) => {
    const cred = await ctx.vault.get(pid, username);
    const token = cred?.secret ?? null;
    if (!token || !cred) return null;
    const raw = cred.raw ?? {};
    return {
      provider: pid,
      username,
      token,
      region: strOf(raw, "region"),
      uid: strOf(raw, "uid") ?? strOf(raw, "user_id"),
      enterprise_id: strOf(raw, "enterprise_id"),
      extras: raw,
      // provider.base_url 只给 openai 兼容端点用;trae/workbuddy 的目录主机
      // 在 core catalog.ts 内部按区域推导(刻意不读聊天端点,理由见该文件)。
      baseUrl: null
    };
  };
  const chCatalogCache = /* @__PURE__ */ new Map();
  const chCatalogGate = /* @__PURE__ */ new Map();
  const chCatalogInflight = /* @__PURE__ */ new Map();
  const chCatalogFetch = async (pid, username) => {
    const entries = /* @__PURE__ */ new Map();
    let warnings = [];
    let fetchedAt = 0;
    let source = "empty";
    const mergeResult = (result) => {
      for (const e of result.entries) entries.set(e.id, e);
      for (const w of result.warnings) if (!warnings.includes(w)) warnings.push(w);
      fetchedAt = Math.max(fetchedAt, result.fetched_at);
      if (result.entries.length > 0) source = "api";
    };
    const pluginResult = await pluginCatalogResultOf(pid, username);
    if (pluginResult !== void 0) mergeResult(pluginResult);
    if (catalog_supported(pid)) {
      const account = await catalogAccountOf(pid, username);
      if (account !== null) {
        const pdef = ctx.registry.getProvider(pid);
        const result = await fetch_catalog(pid, account, {
          // openai 兼容端点(如 sensenova 的 token 站)可显式覆盖基址。
          baseUrl: catalog_supported(pid) ? void 0 : pdef?.baseUrl ?? void 0
        });
        mergeResult(result);
      } else if (pluginResult === void 0) {
        throw new Error(`${pid}/${username} 没有可用密钥`);
      }
    } else if (pluginResult === void 0) {
      throw new Error(`${pid} 没有可拉取的上游模型目录`);
    }
    const merged = {
      provider: pid,
      entries: [...entries.values()],
      source,
      fetched_at: fetchedAt === 0 ? Math.floor(Date.now() / 1e3) : fetchedAt,
      warnings
    };
    chCatalogCache.set(`${pid}/${username}`, { fetchedAtMs: Date.now(), result: merged });
    return merged;
  };
  const chAwaitCatalog = async (pid, username, force = false) => {
    const key = `${pid}/${username}`;
    const now = Date.now();
    const cd = chQuotaCooldownMs();
    const cached2 = chCatalogCache.get(key);
    if (!force && cached2 && now - cached2.fetchedAtMs < cd) return cached2.result;
    if (!force && now - (chCatalogGate.get(key) ?? 0) < cd) {
      if (cached2) return cached2.result;
      const inflight = chCatalogInflight.get(key);
      if (inflight) return inflight;
      throw new Error("冷却中,请稍后再试");
    }
    chCatalogGate.set(key, now);
    const p = chCatalogFetch(pid, username).finally(() => chCatalogInflight.delete(key));
    chCatalogInflight.set(key, p);
    return p;
  };
  const catalogFetchedAt = /* @__PURE__ */ new Map();
  const catalogRows = /* @__PURE__ */ new Map();
  const catalogRowsOf = (pid) => catalogRows.get(pid) ?? /* @__PURE__ */ new Map();
  async function probeProviderModels(url, bearerKey) {
    const headers = { Accept: "application/json" };
    if (bearerKey !== null) headers["Authorization"] = `Bearer ${bearerKey}`;
    let res;
    let bodyText;
    try {
      res = await fetch(url, { headers, signal: AbortSignal.timeout(1e4) });
    } catch (err) {
      const why = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      const cause = err instanceof Error && err.cause instanceof Error ? `(${err.cause.message})` : "";
      return { ok: false, message: `打不到上游(10 秒后放弃):${why}${cause}` };
    }
    if (res.status >= 400) {
      return {
        ok: false,
        message: `上游返回 HTTP ${res.status} —— 这是**探测失败**,不代表上游没有模型(密钥不对/网关上线路由都可能这样)`
      };
    }
    try {
      bodyText = await res.text();
    } catch (err) {
      return { ok: false, message: `读上游响应失败:${err instanceof Error ? err.message : String(err)}` };
    }
    let payload;
    try {
      payload = JSON.parse(bodyText);
    } catch {
      const clip = bodyText.replace(/[^\x20-\x7e\u4e00-\u9fff\n]/g, "?").slice(0, 120);
      const isHtml = /^\s*</.test(bodyText);
      return {
        ok: false,
        message: isHtml ? `上游返回的不是 JSON 而是一个网页(HTTP ${res.status})。这通常说明**地址不对** —— 该端点返回的是管理台/登录页,不是模型列表接口;请核对 base_url 与路径(常见是少了 /v1)。原始响应开头:${clip}` : `上游返回的不是 JSON(HTTP ${res.status}),无法解析模型清单:${clip}`
      };
    }
    const parsed = parseModelEntries(payload);
    if (parsed === null) {
      return {
        ok: false,
        message: "上游回了 JSON,但认不出模型列表(期望 data / models 数组,或直接是字符串数组)"
      };
    }
    const entries = parsed.map((e) => ({
      id: e.id,
      name: e.id,
      vision: e.vision,
      context_window: e.context_window,
      max_output: e.max_output,
      rate: null,
      origin: "remote",
      callable: true
    }));
    return { ok: true, entries };
  }
  function serializeReasoningEfforts2(efforts) {
    if (efforts === null || efforts === void 0) return null;
    return JSON.stringify(efforts);
  }
  const mergeCatalog = (pid, entries, baseUrl, protocol) => {
    const prow = ctx.db.provider.get(pid);
    if (prow) ctx.db.provider.update({ id: pid, base_url: baseUrl, protocol });
    const rows = catalogRows.get(pid) ?? /* @__PURE__ */ new Map();
    for (const entry of entries) rows.set(entry.id, entry);
    catalogRows.set(pid, rows);
    for (const entry of entries) {
      const existing = ctx.db.realModel.get(pid, entry.id);
      if (!existing) continue;
      ctx.db.realModel.update({
        provider: pid,
        model: entry.id,
        // 已登记行的名称不动(用户可能改过)。
        name: existing.name,
        // 声明字段**默认**不覆盖用户写过的值:刷新的职责是「补进目录」,
        // 不是把用户改过的上下文/输出覆盖回上游那一份。
        //
        // ⚠️ 例外一:`supports_vision` 是**能力事实**,不是用户偏好 —— 判据见
        //   {@link nextSupportsVision}(目录说能读图就升到 1;说不支持则保留旧值,
        //   因为这份目录实测会漏报:deepseek-flash 被写成 ["text"] 却能读图)。
        //
        // ⚠️ 例外二(2026-11-06 用户反馈「sensenova 刷新不自动填上下文窗口」):
        //   `max_input_tokens` / `max_output_tokens` **为 null 时用上游值补上**。
        //   用户从没填过(库里是 null)→ 刷新拿到 context_window / max_output
        //   就顺手填进声明,让选择器/网关立刻用得上;用户填过(非 null)→ 仍保留
        //   用户值(刷新不覆盖手改)。用 `??` 而不是无条件覆盖,正是这个语义。
        supports_vision: nextSupportsVision(existing.supports_vision, entry),
        max_input_tokens: nextDeclaredCapability(existing.max_input_tokens, entry.context_window),
        max_output_tokens: nextDeclaredCapability(existing.max_output_tokens, entry.max_output),
        // 思考强度是**能力事实**:上游给了档位就覆盖(新档位立刻生效);
        // 上游这轮没给(`null` = 未知)**保留旧值** —— 表可能是用户手写/手动
        // 补进去的,刷新不该把它冲成 NULL(否则选择器和网关发送会一起消失)。
        supported_reasoning_efforts: entry.reasoning_efforts === null ? existing.supported_reasoning_efforts : serializeReasoningEfforts2(entry.reasoning_efforts),
        reasoning_allows_off: entry.reasoning_allows_off === null ? existing.reasoning_allows_off : entry.reasoning_allows_off
      });
    }
    if (entries.length > 0) {
      const listed = new Set(entries.map((e) => e.id));
      const stale = ctx.db.realModel.listByProvider(pid).filter((r) => !listed.has(r.model));
      for (const r of stale) stripMemberFromLogicalModels(`${pid}/${r.model}`);
      for (const r of stale) {
        ctx.db.realModel.delete(pid, r.model);
        rows.delete(r.model);
      }
      if (stale.length > 0) {
        ctx.syncRegistry();
        try {
          ctx.scheduler.invalidate();
        } catch {
        }
      }
    }
    catalogFetchedAt.set(pid, Date.now());
    return entries.length;
  };
  function modelsSourceOf(pid, models) {
    if (!catalogFetchedAt.has(pid) || catalogRowsOf(pid).size === 0) return "router";
    const fromUpstream = models.filter((m) => m.origin !== "router").length;
    if (fromUpstream === 0) return "router";
    return fromUpstream === models.length ? "api" : "mixed";
  }
  const chCreditsOf = (snapshot, fetchedAtMs) => {
    return {
      left: snapshot.remaining,
      total: snapshot.limit,
      expires_at_ms: snapshot.expires_at !== null ? snapshot.expires_at * 1e3 : null,
      fetched_at_ms: fetchedAtMs,
      packages: snapshot.packs.map((p) => ({
        package_name: p.name,
        remain: p.remain ?? 0,
        size: p.limit ?? 0,
        monthly: p.extra?.monthly === true,
        expires_at_ms: p.expires_at !== null ? p.expires_at * 1e3 : null,
        refresh_at_ms: p.extra?.refresh_at !== void 0 && p.extra.refresh_at !== null ? Number(p.extra.refresh_at) * 1e3 : null
      })),
      expiring_soon: (() => {
        if (snapshot.packs.length === 0) return null;
        const soonS = wallNow() + 3 * 86400;
        return snapshot.packs.some((p) => p.expires_at !== null && p.expires_at > 0 && p.expires_at <= soonS && p.counts_for_expiry);
      })(),
      not_applicable: false,
      error: snapshot.error
    };
  };
  function safeExists(p) {
    try {
      return existsSync3(p);
    } catch {
      return false;
    }
  }
  async function probeClientPath(channel) {
    const pid = String(channel ?? "");
    const table = CLIENT_CANDIDATES[pid] ?? [];
    const expandRoot = (template) => {
      let missing = false;
      const out = template.replace(/%([^%]+)%/g, (_m, name) => {
        const v = process.env[name]?.trim();
        if (!v) {
          missing = true;
          return "";
        }
        return v;
      });
      return missing || out.trim() === "" ? null : out;
    };
    const checked = [];
    for (const root of CLIENT_INSTALL_ROOTS) {
      const expanded = expandRoot(root.dir);
      if (expanded === null) continue;
      checked.push(root.label);
      for (const rel of table) {
        const p = join4(expanded, rel);
        if (safeExists(p)) {
          return {
            detected_path: p,
            found: true,
            source: root.source,
            message: `检测到 ${p}(${root.label})`
          };
        }
      }
    }
    if (table.length === 0) {
      return {
        detected_path: null,
        found: false,
        source: "none",
        message: pid === "sensenova" ? "SenseNova 无本机客户端(候选表为空)" : `${pid} 没有登记 exe 候选`
      };
    }
    return {
      detected_path: null,
      found: false,
      source: "none",
      message: `未检测到 ${pid} 客户端(已检查 ${checked.join(" / ") || "无可用安装根"};候选:${table.join(", ")})`
    };
  }
  async function getClientPathsImpl() {
    const channels = [];
    for (const { channel, description } of CLIENT_CHANNELS) {
      const savedRaw = ctx.db.setting.get(`client_path.${channel}`)?.v ?? null;
      let saved = savedRaw !== null && savedRaw !== "" ? savedRaw : null;
      let repaired = false;
      let note = null;
      const det = await probeClientPath(channel);
      const detected = det.found ? det.detected_path : null;
      const effective = saved ?? detected;
      channels.push({
        channel,
        description,
        saved_path: saved,
        detected_path: detected,
        effective_path: effective,
        exists: effective !== null && safeExists(effective),
        source: saved !== null ? "saved" : det.found ? "detected" : null,
        repaired,
        ...note !== null ? { note } : {}
      });
    }
    return {
      channels,
      // 配置已入库 —— 不再暴露 JSON 路径。
      config_file: ctx.dbPath
    };
  }
  return {
    chQuotaCooldownMs,
    chQuotaFetch,
    catalogCooldownStateOf,
    chMaybeFetchQuota,
    chAwaitQuota,
    catalogAccountOf,
    chCatalogCache,
    chCatalogGate,
    chCatalogInflight,
    chCatalogFetch,
    chAwaitCatalog,
    catalogFetchedAt,
    catalogRows,
    catalogRowsOf,
    probeProviderModels,
    serializeReasoningEfforts: serializeReasoningEfforts2,
    mergeCatalog,
    modelsSourceOf,
    chCreditsOf,
    safeExists,
    probeClientPath,
    getClientPathsImpl
  };
}

// panel/channels.ts
var errTextOf = (err) => err instanceof Error ? err.message : String(err);
var chQuotaGate = /* @__PURE__ */ new Map();
var chQuotaInflight = /* @__PURE__ */ new Map();
var chQuotaCache = quotaHub;
function invalidateQuotaCacheOf(provider, username) {
  const key = credentialKey(provider, username);
  chQuotaCache.delete(key);
  chQuotaGate.delete(key);
  chQuotaInflight.delete(key);
}
function createChannelsDomain(ctx, deps) {
  let lastTraeAdoptScanMs = 0;
  let sensenovaQuotaProbe = null;
  const chSync = createChannelsSyncDomain(ctx, {
    stripMemberFromLogicalModels: deps.stripMemberFromLogicalModels,
    chQuotaCache,
    chQuotaGate,
    chQuotaInflight,
    probeSensenovaQuota: async (username) => {
      if (sensenovaQuotaProbe === null) return null;
      return sensenovaQuotaProbe(username);
    }
  });
  const setSensenovaQuotaProbe = (fn) => {
    sensenovaQuotaProbe = fn;
  };
  const {
    chQuotaCooldownMs,
    chQuotaFetch,
    catalogCooldownStateOf,
    chMaybeFetchQuota,
    chAwaitQuota,
    catalogAccountOf,
    chCatalogCache,
    chCatalogGate,
    chCatalogInflight,
    chCatalogFetch,
    chAwaitCatalog,
    catalogFetchedAt,
    catalogRows,
    catalogRowsOf,
    probeProviderModels,
    serializeReasoningEfforts: serializeReasoningEfforts2,
    mergeCatalog,
    modelsSourceOf,
    chCreditsOf,
    safeExists,
    probeClientPath,
    getClientPathsImpl
  } = chSync;
  let lastTraeAdoptMsg = "";
  const traeTokenBillingEligible = (token) => {
    try {
      const seg = token.split(".")[1];
      if (!seg) return false;
      const payload = JSON.parse(Buffer.from(seg, "base64url").toString("utf8"));
      return payload?.data?.source === "refresh_token";
    } catch {
      return false;
    }
  };
  const traeTokenWorks = async (token, extras) => {
    try {
      await probe_trae_quota({
        credentialKey: "trae-selfcheck",
        provider: "trae",
        username: "selfcheck",
        token,
        extras,
        region: "cn"
      });
      return true;
    } catch (err) {
      const msg = err instanceof Error ? err.message : String(err);
      if (/HTTP 401|code["\s:]*1001|authenticate you/i.test(msg)) return false;
      return true;
    }
  };
  const autoAdoptTrae = async (pid) => {
    if (pid !== "trae") return "";
    const nowMs = Date.now();
    if (nowMs - lastTraeAdoptScanMs < 3e4) return lastTraeAdoptMsg;
    lastTraeAdoptScanMs = nowMs;
    lastTraeAdoptMsg = "";
    let adopted = 0;
    let rejectedAuth = 0;
    let nameCollisions = 0;
    try {
      const creds = await ctx.vault.list("trae").catch(() => []);
      if (creds.length === 0) return "";
      const found = discoverTraeAccounts();
      const ranked = [...found].sort(
        (a, b) => Number(traeTokenBillingEligible(b.token ?? "")) - Number(traeTokenBillingEligible(a.token ?? ""))
      );
      for (const acc of ranked) {
        if (!acc.token) continue;
        if (!traeTokenBillingEligible(acc.token)) {
          continue;
        }
        const uid = String(acc.user_id ?? acc.username ?? "");
        const rawUidOf = (c) => strOf(c.raw ?? {}, "uid") ?? strOf(c.raw ?? {}, "user_id");
        const sameNameDiffUid = typeof acc.user_id === "string" && acc.user_id !== "" && creds.some((c) => c.username === acc.username && rawUidOf(c) !== null && rawUidOf(c) !== acc.user_id);
        const match = creds.find((c) => {
          const rawUid = rawUidOf(c);
          if (uid !== "" && rawUid === uid) return true;
          return rawUid === null && c.username === acc.username;
        });
        if (!match) {
          if (sameNameDiffUid) nameCollisions += 1;
          continue;
        }
        const secret = await ctx.vault.secret("trae", match.username);
        if (secret === acc.token) continue;
        const selfExtras = { ...match.raw ?? {} };
        if (acc.extra && typeof acc.extra === "object") {
          for (const [k, v] of Object.entries(acc.extra)) {
            if (v !== null && v !== void 0) selfExtras[k] = v;
          }
        }
        const selfOk = await traeTokenWorks(acc.token, selfExtras);
        if (!selfOk) {
          rejectedAuth += 1;
          continue;
        }
        const raw = {
          ...match.raw ?? {},
          source: "discover",
          adopted_at_ms: wallNow() * 1e3,
          last_refresh: null
        };
        if (acc.region) raw.region = acc.region;
        if (acc.edition) raw.edition = acc.edition;
        if (acc.host) raw.host = acc.host;
        if (acc.user_id) {
          raw.user_id = acc.user_id;
          raw.uid = acc.user_id;
        }
        if (acc.token_expires_at_ms) raw.token_expires_at_ms = acc.token_expires_at_ms;
        if (acc.extra && typeof acc.extra === "object") {
          for (const [k, v] of Object.entries(acc.extra)) {
            if (v !== null && v !== void 0) raw[k] = v;
          }
        }
        const refreshToken = acc.extra && typeof acc.extra === "object" && typeof acc.extra.refresh_token === "string" ? acc.extra.refresh_token : void 0;
        const expiresAtSec = expiresAtSecOfMs(acc.token_expires_at_ms);
        await ctx.vault.put({
          provider: "trae",
          username: match.username,
          secret: acc.token,
          ...refreshToken !== void 0 ? { refreshSecret: refreshToken } : {},
          // 拿不到到期时间时**不传**（保留库里原值），而不是写 null 清空。
          ...expiresAtSec !== void 0 ? { expiresAt: expiresAtSec } : {},
          raw
        });
        adopted += 1;
      }
      const cliOnly = found.some((a) => a.token && !traeTokenBillingEligible(a.token)) && !found.some((a) => a.token && traeTokenBillingEligible(a.token));
      if (adopted === 0 && cliOnly) {
        lastTraeAdoptMsg = "trae 计费/签到接口只认桌面版 Trae 登录态;本机当前只有 CLI token(无法用于额度与签到,聊天仍可用)—— 请在 Trae 桌面客户端登录";
      }
      if (adopted === 0 && rejectedAuth > 0) {
        lastTraeAdoptMsg = "本机 Trae 桌面版登录态已被上游拒绝(计费/签到接口返回认证失败)—— 请在 Trae 桌面客户端重新登录,登录后本页会自动采用新令牌";
      }
      if (nameCollisions > 0) {
        lastTraeAdoptMsg = "本机登录态与库里同名账号 user_id 不同（同名不同号），已跳过自动采纳；如需接入请用「自动发现」并自取用户名";
      }
    } catch {
    }
    if (adopted === 0) {
      return lastTraeAdoptMsg;
    }
    ctx.syncRegistry();
    lastTraeAdoptMsg = `已自动采用本机最新登录态(trae,${adopted} 个账号)`;
    return lastTraeAdoptMsg;
  };
  const accountsWithKeySync = (pid) => {
    const out = [];
    for (const account of ctx.registry.listAccounts(pid)) {
      const [p, u] = splitRef(account.credentialRef);
      out.push({
        credentialRef: account.credentialRef,
        username: u,
        hasKey: ctx.secretPresence.get(`${p}/${u}`) ?? false,
        keyFp: null
      });
    }
    return out;
  };
  const accountsWithKey = async (pid) => {
    const out = [];
    for (const account of ctx.registry.listAccounts(pid)) {
      const [p, u] = splitRef(account.credentialRef);
      const summary = await ctx.vault.describe(p, u);
      const secret = summary ? await ctx.vault.secret(p, u) : null;
      out.push({
        credentialRef: account.credentialRef,
        username: u,
        hasKey: summary !== null,
        keyFp: fpOf(secret)
      });
    }
    return out;
  };
  const channelAccountsOf = async (pid) => {
    const creds = await ctx.vault.list(pid);
    const out = [];
    for (let i = 0; i < creds.length; i++) {
      const s = creds[i];
      const secret = await ctx.vault.secret(pid, s.username);
      const region = typeof s.raw?.region === "string" ? s.raw.region : null;
      out.push({
        index: i,
        // 左侧只写用户名(用户 2026-10-30 定案),完整键另存 —— 见 ChannelAccount 注释。
        label: s.username,
        credential_key: s.key,
        key_fp: fpOf(secret),
        region,
        source: "credential 表",
        token_expires_at_ms: s.expiresAt !== null ? Math.round(s.expiresAt * 1e3) : null,
        refresh_expires_at_ms: null,
        last_refresh: null
      });
    }
    return out;
  };
  const checkinBaseOf = (pdef) => {
    if (!pdef) return null;
    const base = pdef.baseUrl?.trim().replace(/\/+$/, "");
    return base && base.length > 0 ? base : null;
  };
  const rawStrOf = (raw, key) => {
    const v = raw[key];
    return typeof v === "string" && v.trim().length > 0 ? v.trim() : null;
  };
  const checkinAccountsOf = async (pid) => {
    const creds = await ctx.vault.list(pid);
    const out = [];
    for (let i = 0; i < creds.length; i++) {
      const s = creds[i];
      const raw = s.raw ?? {};
      const accCfg = ctx.registry.getAccount(`${pid}/${s.username}`);
      out.push({
        index: i,
        username: s.username,
        token: await ctx.vault.secret(pid, s.username),
        enabled: accCfg !== null ? ctx.accountOverlay.get(accCfg.credentialRef) ?? accCfg.enabled : true,
        region: rawStrOf(raw, "region"),
        domain: rawStrOf(raw, "domain"),
        uid: rawStrOf(raw, "uid") ?? rawStrOf(raw, "user_id"),
        enterprise_id: rawStrOf(raw, "enterprise_id"),
        extra: raw
      });
    }
    const priority = parsePriorityList(ctx.db.setting.get(TRAE_PRIORITY_SETTING_KEY)?.v ?? "");
    return pid === "trae" ? prioritizeCheckinAccounts(out, priority) : out;
  };
  const checkinErrText = (err) => {
    if (err instanceof Error) {
      return `${err.constructor.name}: ${err.message}`.slice(0, 300);
    }
    return String(err).slice(0, 300);
  };
  const checkinClaimOne = async (pid, protocol, acc, base, confirm) => {
    const baseRow = { index: acc.index, provider: pid, username: acc.username, region: acc.region };
    if (protocol === "codearts") {
      const raw = acc.extra ?? {};
      const accessKey = String(raw["accessKey"] ?? "");
      const secretKey = String(raw["secretKey"] ?? "");
      if (accessKey === "" || secretKey === "") {
        return {
          ...baseRow,
          status: "failed",
          message: "该账号缺少 accessKey/secretKey，无法签到"
        };
      }
      try {
        const res = await codeartsIdeCheckin(
          {
            accessKey,
            secretKey,
            ...typeof raw["securityToken"] === "string" && raw["securityToken"] !== "" ? { securityToken: raw["securityToken"] } : {},
            ...typeof raw["domainId"] === "string" && raw["domainId"] !== "" ? { domainId: raw["domainId"] } : {},
            label: acc.username
          },
          {
            ...base ? { baseUrl: base } : {},
            confirm
          }
        );
        const status = res.ok ? "claimed" : res.already ? "already" : res.code === CODEARTS_IDE_CONFLICT_CODE ? "already" : res.code === -1 && res.message.includes("干跑") ? "dry_run" : "failed";
        let persistWarning;
        if (confirm && (status === "claimed" || status === "already")) {
          try {
            markCodeartsCheckin(ctx.db, acc.username, {
              claimedAtMs: Date.now(),
              expireAtMs: res.expireAt,
              credit: res.credit,
              already: status === "already"
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            console.error(
              `[as-one] codearts 签到时间落库失败(${acc.username}): ${reason}`
            );
            persistWarning = reason;
          }
        }
        return {
          ...baseRow,
          status,
          message: res.message,
          ...res.credit > 0 ? { credit: res.credit } : {},
          ...persistWarning === void 0 ? {} : { persist_warning: persistWarning }
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    if (protocol === "astudio") {
      const raw = acc.extra ?? {};
      const cookieOf = (key) => {
        const v = raw[key];
        return typeof v === "string" && v.trim() !== "" ? v.trim() : "";
      };
      const cookies = {
        ssoSessionId: cookieOf("ssoSessionId"),
        accountId: cookieOf("accountId"),
        token: cookieOf("cookie_token") || cookieOf("token")
      };
      if (!cookies.ssoSessionId || !cookies.accountId || !cookies.token) {
        return { ...baseRow, status: "failed", message: "该账号缺少 ssoSessionId/accountId/token，无法签到" };
      }
      try {
        const res = await astudioCheckin(
          {
            index: acc.index,
            username: acc.username,
            ...cookies,
            extras: raw
          },
          { ...base ? { baseUrl: base } : {}, confirm }
        );
        const status = res.claimed ? "claimed" : res.already ? "already" : res.would_claim ? "dry_run" : "failed";
        let persistWarning;
        if (confirm && (status === "claimed" || status === "already")) {
          try {
            markAstudioCheckin(ctx.db, acc.username, {
              claimedAtMs: Date.now(),
              credit: res.credit,
              day: res.day,
              already: status === "already"
            });
          } catch (err) {
            const reason = err instanceof Error ? err.message : String(err);
            console.error(`[as-one] astudio 签到时间落库失败(${acc.username}): ${reason}`);
            persistWarning = reason;
          }
        }
        return {
          ...baseRow,
          status,
          message: res.message,
          ...res.credit > 0 ? { credit: res.credit } : {},
          ...persistWarning === void 0 ? {} : { persist_warning: persistWarning }
        };
      } catch (err) {
        return {
          ...baseRow,
          status: "failed",
          message: checkinErrText(err)
        };
      }
    }
    if (protocol === "minimax") {
      const bound = await minimaxAccountFor(ctx.vault, pid, acc.username);
      if (bound === null) {
        return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
      }
      const account = bound.account;
      const httpOpts = { timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS, ...bound.httpOptions };
      try {
        const st = await minimaxSigninStatus(account, httpOpts);
        if (panelClaimedToday(st)) {
          const got = panelTodayPoints(st);
          return {
            ...baseRow,
            status: "already",
            message: got > 0 ? `今日已签,当日积分 ${got}` : "今日已签"
          };
        }
        const due = panelTodayPoints(st);
        if (!confirm) {
          return {
            ...baseRow,
            status: "dry_run",
            would_claim: true,
            daily_credit: due,
            message: `未签到,今日可领 ${due} 积分(未确认,不写)`
          };
        }
        const res = await minimaxSigninClaim(account, httpOpts);
        if (res.result === 2) {
          return { ...baseRow, status: "already", message: "今日已签(上游回报重复领取)" };
        }
        if (res.result === 1) {
          return {
            ...baseRow,
            status: "claimed",
            credit: res.points,
            message: `领取成功,获得 ${res.points} 积分${res.dayNo > 0 ? `(第 ${res.dayNo} 天)` : ""}`
          };
        }
        return { ...baseRow, status: "failed", message: `领取返回异常结果 ${res.result}` };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    if (protocol === "trae") {
      if (!acc.token) {
        return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
      }
      try {
        const derivedDevice = traeDerivedCheckinDeviceOf(
          (key) => ctx.db.setting.get(key)?.v ?? null,
          acc.extra,
          acc.username
        );
        const res = await traeCheckinClaim(
          {
            index: acc.index,
            username: acc.username,
            token: acc.token,
            region: acc.region,
            ...derivedDevice ? {
              device_id: derivedDevice,
              extra: { ...acc.extra, device_id: derivedDevice }
            } : { extra: acc.extra }
          },
          { baseUrl: base ?? void 0, confirm }
        );
        const status = traeClaimStatusOf(res);
        const message = traeClaimMessageOf(res);
        return {
          ...baseRow,
          status,
          message,
          would_claim: res.would_claim || void 0,
          credit: res.checkin.credits || void 0,
          // 供 checkinClaim 做**设备级短路**:同机多账号时,第一个签上之后
          // 后面的账号直接 skipped,不再打上游(2026-11-10 实测定案)。
          device_checked_in: res.device_checked_in || void 0
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    if (wbRegionOf(acc.domain) !== "cn") {
      return { ...baseRow, status: "skipped", message: "国际版无签到(订阅制,额度走 payStatus)" };
    }
    if (!acc.token) {
      return { ...baseRow, status: "failed", message: "该账号没有可用令牌" };
    }
    if (!confirm) {
      try {
        const st = await wbCheckinStatus(
          { index: acc.index, username: acc.username, token: acc.token, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
          { baseUrl: base }
        );
        if (st.today_checked_in) {
          return {
            ...baseRow,
            status: "already",
            message: `今日已签到${st.streak_days > 0 ? ` · 连续 ${st.streak_days} 天` : ""}`,
            streak_days: st.streak_days
          };
        }
        return {
          ...baseRow,
          status: "dry_run",
          message: st.active ? `未签到,今日可领 ${st.daily_credit} 积分(未确认,不写)` : "该渠道当前没有签到活动(未确认,不写)",
          would_claim: st.active,
          credit: st.daily_credit > 0 ? st.daily_credit : void 0,
          streak_days: st.streak_days
        };
      } catch (err) {
        return { ...baseRow, status: "failed", message: checkinErrText(err) };
      }
    }
    try {
      const res = await wbCheckinClaim(
        { index: acc.index, username: acc.username, token: acc.token, domain: acc.domain, uid: acc.uid, enterprise_id: acc.enterprise_id },
        { baseUrl: base }
      );
      if (res.already) {
        return { ...baseRow, status: "already", message: `今日已签到（${res.message}）` };
      }
      const message = `领取成功${res.credit > 0 ? `,获得 ${res.credit} 积分` : ""}${res.streak_days > 0 ? ` · 连续 ${res.streak_days} 天` : ""}`;
      return { ...baseRow, status: "claimed", message, credit: res.credit, streak_days: res.streak_days };
    } catch (err) {
      return { ...baseRow, status: "failed", message: checkinErrText(err) };
    }
  };
  const catalogModel = (mv, accountsCount, usableCount, exposed) => ({
    id: `${mv.provider}/${mv.model}`,
    name: mv.name ?? mv.model,
    exposed,
    listed: !mv.hidden,
    hidden: mv.hidden,
    available: true,
    vision: mv.supportsVision,
    context_window: mv.maxInputTokens,
    max_output: mv.maxOutputTokens,
    rate: null,
    registered: mv.registered,
    callable: mv.registered && usableCount > 0,
    origin: null,
    endpoints: accountsCount,
    usable_endpoints: usableCount,
    default_vision: null,
    default_context: null,
    default_output: null,
    supported_reasoning_efforts: mv.supportedReasoningEfforts,
    reasoning_allows_off: mv.reasoningAllowsOff
  });
  const mergedChannelModels = (pid) => {
    if (ctx.isChannelEnabled && !ctx.isChannelEnabled(pid)) return [];
    const withKey = accountsWithKeySync(pid);
    const accountsCount = withKey.length;
    const usableCount = withKey.filter((a) => a.hasKey).length;
    const registryMap = deps.realModelMap(pid);
    const upstream = catalogRowsOf(pid);
    const out = [];
    const seen = /* @__PURE__ */ new Set();
    for (const [model, up] of [...upstream.entries()].sort(
      ([a], [b]) => a < b ? -1 : a > b ? 1 : 0
    )) {
      seen.add(model);
      const mv = registryMap.get(`${pid}/${model}`);
      out.push({
        id: `${pid}/${model}`,
        name: mv?.name && mv.name.length > 0 ? mv.name : up.name && up.name.length > 0 ? up.name : model,
        exposed: mv !== void 0,
        // 勾选 ⇔ 表里有这一行
        hidden: mv ? mv.hidden : null,
        listed: mv !== void 0,
        available: mv !== void 0 || up.vision !== void 0,
        vision: mv ? mv.supportsVision : up.vision,
        // 库里空 + 上游有值 → 用上游值顶上(与紧邻的 max_output 同一口径)。
        // 2026-11-16 用户反馈 workbuddy/hy4flash-free:上游 /v3/config 明明给了
        // maxInputTokens=960000,库里却是 NULL,目录拉取也没有补回去 —— 这里原先
        // 只有 max_output 做了 `mv 空 → up 顶上`,context_window 却直接取
        // `mv ? mv.maxInputTokens : null`,于是已登记但窗口为空的行永远显示空,
        // UI/网关跟着拿不到窗口。沿用 max_output 的 `||` 口径:0 视为坏值,
        // 同样落到上游值(而不是把 0 当成合法窗口发出去)。
        context_window: (mv?.maxInputTokens ?? null) || up.context_window || null,
        max_output: (mv?.maxOutputTokens ?? null) || up.max_output || null,
        // 倍率来自上游目录解析(workbuddy credits / trae consumption_rate);
        // 目录没给(或解析失败)才是 null,不硬编码丢弃。
        rate: up.rate ?? null,
        registered: mv !== void 0,
        // 2026-12-05 用户定案：采集层（CatalogEntry.callable）才是「chat 端点认不认
        // 这个模型」的真值；面板原先硬编码 true，把上游目录里标成不可调用的
        // 模型（如 trae 的 Kuka-T）显示成可点，点下去打不通。
        // 只有采集层没给这个字段时才回落 true（老调用点/手工造的行没有 callable）。
        callable: up.callable ?? true,
        origin: up.origin ?? "remote",
        endpoints: mv ? accountsCount : 0,
        usable_endpoints: mv ? usableCount : 0,
        default_vision: up.vision,
        default_context: up.context_window,
        default_output: up.max_output,
        // 能力事实取**库里已登记行的值**(上游目录这一轮没给时目录项本身就是 null,
        // 不会把库里的学习结果冲掉)。
        supported_reasoning_efforts: mv ? mv.supportedReasoningEfforts : up.reasoning_efforts ?? null,
        reasoning_allows_off: mv ? mv.reasoningAllowsOff : up.reasoning_allows_off ?? null
      });
    }
    for (const mv of [...registryMap.values()].sort(
      (a, b) => a.model < b.model ? -1 : a.model > b.model ? 1 : 0
    )) {
      if (seen.has(mv.model)) continue;
      seen.add(mv.model);
      out.push({
        id: `${pid}/${mv.model}`,
        name: mv.name ?? mv.model,
        exposed: true,
        // 在表里 ⇒ 一律勾着
        hidden: mv.hidden,
        listed: true,
        available: true,
        vision: mv.supportsVision,
        context_window: mv.maxInputTokens,
        max_output: mv.maxOutputTokens,
        rate: null,
        registered: true,
        // 2026-12-05 用户定案：两处都要读采集层真值。ModelView 接口暂未声明
        // callable（本次边界不改 modelview.ts），这里用结构收窄读可选字段；
        // 采集层/装配层没给时才回落 true，不能硬编码盖掉 false。
        callable: mv.callable ?? true,
        origin: "router",
        endpoints: accountsCount,
        usable_endpoints: usableCount,
        default_vision: null,
        default_context: null,
        default_output: null,
        supported_reasoning_efforts: mv.supportedReasoningEfforts,
        reasoning_allows_off: mv.reasoningAllowsOff
      });
    }
    return out;
  };
  const refreshLedger = /* @__PURE__ */ new Map();
  const refreshInFlight = /* @__PURE__ */ new Map();
  const autoRefreshInFlight = /* @__PURE__ */ new Map();
  const refreshAccountsOf = async (pid) => {
    const creds = await ctx.vault.list(pid);
    const out = [];
    for (let i = 0; i < creds.length; i++) {
      const full = await ctx.vault.get(pid, creds[i].username);
      if (full) out.push({ index: i, cred: full });
    }
    return out;
  };
  const refreshRowBase = (index, cred) => ({
    index,
    account: credentialKey(cred.provider, cred.username),
    username: cred.username,
    uid: strOf(cred.raw, "uid"),
    region: strOf(cred.raw, "region"),
    has_refresh_token: cred.refreshSecret !== null && cred.refreshSecret !== void 0,
    token_expires_at_ms: (() => {
      const sec = expiresAtOf(cred);
      return sec !== null ? Math.round(sec * 1e3) : null;
    })(),
    needs_refresh: cred.refreshSecret ? needsRefresh(cred, { marginSeconds: REFRESH_MARGIN_S }) : false
  });
  const refreshOne = async (pid, index, cred, confirm) => {
    const base = refreshRowBase(index, cred);
    if (!cred.secret) {
      return { ...base, status: "failed", message: "该账号没有可用令牌" };
    }
    if (!cred.refreshSecret) {
      return { ...base, status: "skipped", message: "无 refresh token,请在客户端重新登录后重新发现" };
    }
    if (!confirm) {
      return {
        ...base,
        status: "dry_run",
        needs_refresh: needsRefresh(cred, { marginSeconds: REFRESH_MARGIN_S }),
        old_token_fp: fingerprint(cred.secret),
        message: "可刷新(未确认,未发出上游请求)"
      };
    }
    const oldFp = fingerprint(cred.secret);
    let outcome;
    try {
      outcome = pid === "trae" ? await refreshTraeToken(cred) : pid === "minimax" ? await refreshMinimaxToken(cred) : await refreshWorkbuddyToken(cred);
    } catch (err) {
      const msg = err instanceof Error ? `${err.constructor.name}: ${err.message}` : String(err);
      return { ...base, status: "failed", old_token_fp: oldFp, message: msg.slice(0, 300) };
    }
    let saved = true;
    let saveError = "";
    try {
      const expiresSec = typeof outcome.expiresAtMs === "number" && Number.isFinite(outcome.expiresAtMs) ? outcome.expiresAtMs / 1e3 : void 0;
      await ctx.vault.rotate(pid, cred.username, {
        secret: outcome.accessToken,
        refreshSecret: outcome.refreshToken,
        expiresAt: expiresSec
      });
      if (outcome.extra && Object.keys(outcome.extra).length > 0) {
        const updated = await ctx.vault.get(pid, cred.username);
        if (updated) {
          await ctx.vault.put({ provider: pid, username: cred.username, raw: { ...updated.raw, ...outcome.extra } });
        }
      }
    } catch (err) {
      saved = false;
      saveError = err instanceof Error ? `${err.constructor.name}: ${err.message}` : String(err);
    }
    const status = saved ? "refreshed" : "refreshed_unsaved";
    const messages = saved ? ["已写入数据库"] : [`落盘凭据失败: ${saveError}`, "已写入数据库"];
    return {
      ...base,
      status,
      old_token_fp: oldFp,
      new_token_fp: fingerprint(outcome.accessToken),
      token_expires_at_ms: typeof outcome.expiresAtMs === "number" && Number.isFinite(outcome.expiresAtMs) ? Math.round(outcome.expiresAtMs) : null,
      message: messages.join("; ")
    };
  };
  const doRefreshRun = async (pid, confirm, onlyIndex) => {
    const startedAt = Date.now();
    const prevEntry = refreshLedger.get(pid);
    refreshLedger.set(pid, {
      ...prevEntry ?? {
        startedAtMs: null,
        lastRunAtMs: null,
        lastElapsedS: null,
        lastOk: null,
        lastError: null,
        result: null,
        lastRunAccounts: []
      },
      startedAtMs: startedAt
    });
    const accounts = await refreshAccountsOf(pid);
    const targets = onlyIndex === void 0 ? accounts : accounts.filter((a) => a.index === onlyIndex);
    const rows = [];
    for (const t of targets) {
      rows.push(await refreshOne(pid, t.index, t.cred, confirm));
    }
    const elapsedS = Math.round((Date.now() - startedAt) / 100) / 10;
    const refreshed = rows.filter((r) => r.status === "refreshed" || r.status === "refreshed_unsaved").length;
    const ok = refreshed > 0 || !confirm && rows.length > 0;
    const message = confirm ? rows.length > 0 ? "已刷新" : `没有匹配的账号(index=${onlyIndex})` : "干跑结果(未发出上游请求)";
    refreshLedger.set(pid, {
      startedAtMs: startedAt,
      lastRunAtMs: startedAt,
      lastElapsedS: elapsedS,
      lastOk: ok,
      lastError: !ok && rows.length > 0 ? rows.find((r) => r.status === "failed")?.message ?? null : null,
      result: `${ok ? "成功" : "失败"}:${message}(${refreshed}/${rows.length} 个账号)`,
      lastRunAccounts: rows
    });
    return {
      ok,
      provider: pid,
      confirm,
      count: rows.length,
      refreshed,
      message,
      accounts: rows
    };
  };
  const autoRefreshTick = async (providers) => {
    const only = providers === void 0 ? null : new Set(providers.map(String));
    for (const p of ctx.registry.listProviders()) {
      const pid = p.id;
      if (only !== null && !only.has(pid)) continue;
      if (!refreshSupported(pid)) continue;
      let accounts;
      try {
        accounts = await refreshAccountsOf(pid);
      } catch (err) {
        console.warn(`[as-one] channels: auto-refresh scan ${pid} failed: ${errTextOf(err)}`);
        continue;
      }
      for (const { index, cred } of accounts) {
        if (!cred.refreshSecret) continue;
        const base = refreshRowBase(index, cred);
        if (!base.needs_refresh) continue;
        const key = `${pid}:${index}`;
        const inflight = autoRefreshInFlight.get(key);
        if (inflight) {
          try {
            await inflight;
          } catch {
          }
          continue;
        }
        const p2 = refreshOne(pid, index, cred, true).catch((err) => ({
          ...refreshRowBase(index, cred),
          status: "failed",
          message: `自动刷新异常:${errTextOf(err)}`
        }));
        autoRefreshInFlight.set(key, p2);
        try {
          const r = await p2;
          const done = r.status === "refreshed" || r.status === "refreshed_unsaved";
          console.info(
            `[as-one] channels: auto-refresh ${pid}/${index} → ${done ? "已刷新" : r.message ?? r.status}`
          );
        } finally {
          if (autoRefreshInFlight.get(key) === p2) autoRefreshInFlight.delete(key);
        }
      }
    }
  };
  return {
    accountsWithKeySync,
    accountsWithKey,
    mergedChannelModels,
    chCatalogCache,
    chQuotaCache,
    setSensenovaQuotaProbe,
    chCatalogGate,
    chAwaitCatalog,
    mergeCatalog,
    /**
     * 某 provider 的全部凭据行（含 `enabled`）—— 签到输入的同源字段。
     *
     * ⚠️ 2026-12-16 对外暴露：`panel/panel.ts` 的**总览页签到卡**要逐账号查
     * 插件签到状态（用户报「wb 为什么没有多账号签到」），它需要与渠道页明细
     * **同一份账号列表**（含启用状态）—— 各读一份会口径漂移。
     * 内部 `checkinAccountsOf` 本来就是这一份，这里只是把它公开。
     */
    checkinAccountsOf,
    methods: createChannelsMethods(ctx, {
      realModelMap: deps.realModelMap,
      modelViewOf: deps.modelViewOf,
      stripMemberFromLogicalModels: deps.stripMemberFromLogicalModels,
      // 27 个渠道域闭包(与 assembly-channels-methods.ts 的 ChannelsMethodsDeps 对齐)
      chQuotaCache,
      accountsWithKey,
      autoAdoptTrae,
      catalogCooldownStateOf,
      catalogFetchedAt,
      catalogRows,
      chAwaitCatalog,
      chAwaitQuota,
      chCreditsOf,
      chMaybeFetchQuota,
      channelAccountsOf,
      checkinAccountsOf,
      checkinBaseOf,
      checkinClaimOne,
      doRefreshRun,
      // 用户 m16921:fresh 定时器与渠道签到同步 —— 真领取前只刷该渠道的令牌。
      // tick 内已有 needs_refresh 300s 闸门与单飞;失败只记日志,不挡签到。
      refreshBeforeCheckin: async (pid) => {
        try {
          await autoRefreshTick(pid === void 0 ? void 0 : [pid]);
        } catch (err) {
          console.warn(`[as-one] channels: checkin pre-refresh failed: ${errTextOf(err)}`);
        }
      },
      getClientPathsImpl,
      mergeCatalog,
      mergedChannelModels,
      modelsSourceOf,
      probeClientPath,
      probeProviderModels,
      rawStrOf,
      refreshAccountsOf,
      refreshInFlight,
      refreshLedger,
      refreshRowBase,
      safeExists,
      serializeReasoningEfforts: serializeReasoningEfforts2
    }),
    autoRefreshTick
  };
}

// panel/sensenova.ts
function ratiosOfQuota(quota) {
  const ratioOf = (remaining, limit) => {
    if (typeof remaining !== "number" || typeof limit !== "number" || limit <= 0) return null;
    return Math.min(1, Math.max(0, remaining / limit));
  };
  const pools = quota?.pools ?? [];
  const general = pools.find((p) => p.pool_type === "default");
  if (general === void 0) return { w5: null, w7: null };
  return {
    w5: ratioOf(general.w5_remaining, general.w5_limit),
    w7: ratioOf(general.w7_remaining, general.w7_limit)
  };
}
function snScheduleExpiryOf(parsed) {
  const general = parsed.pools.find((p) => p.pool_type === "default");
  if (general === void 0) return null;
  return schedule_expiry_of({
    w5: general.w5 ? { remaining: general.w5.remaining, reset_at: general.w5.reset_at } : null,
    w7: general.w7 ? { remaining: general.w7.remaining, reset_at: general.w7.reset_at } : null
  });
}
function snQuotaPoolViewsOf(quota) {
  return quota.pools.map((p) => ({ ...p, pool_name: p.name }));
}
function snQuotaAvailableOf(quota, model) {
  if (!quota) return null;
  return poolWindowsAvailable(modelPoolOf(snQuotaPoolViewsOf(quota), model));
}
function snQuotaResetHintOf(quota, model) {
  if (!quota) return null;
  const pool = modelPoolOf(snQuotaPoolViewsOf(quota), model);
  if (!pool) return null;
  const cands = [];
  const rem5 = pool.w5_remaining;
  const rem7 = pool.w7_remaining;
  if (typeof pool.w5_reset_at === "number" && pool.w5_reset_at > 0 && (rem5 === null || rem5 <= 0)) {
    cands.push(pool.w5_reset_at * 1e3);
  }
  if (typeof pool.w7_reset_at === "number" && pool.w7_reset_at > 0 && (rem7 === null || rem7 <= 0)) {
    cands.push(pool.w7_reset_at * 1e3);
  }
  if (cands.length > 0) return Math.min(...cands);
  const fallback = [];
  if (typeof pool.w5_reset_at === "number" && pool.w5_reset_at > 0) fallback.push(pool.w5_reset_at * 1e3);
  if (typeof pool.w7_reset_at === "number" && pool.w7_reset_at > 0) fallback.push(pool.w7_reset_at * 1e3);
  return fallback.length > 0 ? Math.min(...fallback) : null;
}
function jwtNeedsRenewal(jwt, nowS, leadS = 300) {
  if (typeof jwt !== "string" || jwt.trim() === "") return true;
  const exp = jwt_expiry_epoch_s(jwt);
  if (exp === null) return false;
  return exp <= nowS + leadS;
}
function createSensenovaDomain(ctx, deps) {
  const snUserOf = (name) => {
    const s = String(name ?? "").trim();
    const slash = s.indexOf("/");
    if (slash >= 0 && s.slice(0, slash) === "sensenova") return s.slice(slash + 1);
    return sensenova_username(s);
  };
  const snLoginState = {
    chain: Promise.resolve(),
    lastDoneAtMs: 0,
    running: 0,
    waitMs: 2e3
  };
  const snSerialized = (fn) => {
    snLoginState.running++;
    const run = snLoginState.chain.then(async () => {
      const gapMs = Math.max(0, snLoginState.lastDoneAtMs + snLoginState.waitMs - Date.now());
      if (gapMs > 0) await new Promise((r) => setTimeout(r, gapMs));
      try {
        return await fn();
      } finally {
        snLoginState.lastDoneAtMs = Date.now();
        snLoginState.running--;
      }
    });
    snLoginState.chain = run.then(() => void 0, () => void 0);
    return run;
  };
  const snRefreshState = { running: 0 };
  const snLedger = {
    startedAtMs: null,
    lastRunAtMs: null,
    lastElapsedS: null,
    lastOk: null,
    lastError: null,
    result: null,
    lastRunAccounts: []
  };
  const snCred = (username) => ctx.vault.get("sensenova", username);
  const snStorePassword = async (username, password) => {
    if (!password) return;
    await ctx.vault.put({ provider: "sensenova", username, refreshSecret: password });
  };
  const snStoreKey = async (username, apiKey) => {
    await ctx.vault.put({ provider: "sensenova", username, secret: apiKey });
  };
  const snAuthFlow = async (username) => {
    const account = `sensenova/${username}`;
    const cred = await snCred(username);
    const rawJwt = cred?.raw?.console_jwt;
    const rawRefresh = cred?.raw?.console_refresh_token;
    const hasRefresh = typeof rawRefresh === "string" && rawRefresh !== "";
    if (typeof rawJwt === "string" && rawJwt !== "") {
      const exp = jwt_expiry_epoch_s(rawJwt);
      if (exp === null || exp > wallNow() + 30) {
        const f2 = new SensenovaAuthFlow();
        f2.jwtCache.set(
          sensenova_username(account),
          rawJwt
        );
        return f2;
      }
    }
    if (hasRefresh) {
      try {
        const f2 = new SensenovaAuthFlow();
        const fresh = await f2.refreshConsoleJwt(account, rawRefresh);
        await snStoreConsoleJwt(username, fresh);
        return f2;
      } catch {
      }
    }
    const pwd = cred?.refreshSecret ?? null;
    if (!pwd) {
      throw new UpstreamError(
        "auth",
        "既没有可用的控制台令牌/续期凭证,也没有已保存密码 —— 请点「登录并抓 key」输一次密码(之后会存下来)",
        false,
        401
      );
    }
    if (SENSENOVA_LOGIN_STATE.frozen) {
      throw new UpstreamError(
        "auth",
        "sensenova 登录已冻结:上游风控中,暂不自动登录 —— 等网页端能正常登录后解冻(SENSENOVA_LOGIN_STATE.frozen = false)",
        false,
        401
      );
    }
    const f = await snSerialized(async () => {
      const nf = new SensenovaAuthFlow();
      await nf.login(account, username, pwd);
      return nf;
    });
    const jwt = f.jwtFor(account);
    if (jwt) {
      try {
        await snStoreConsoleJwt(username, jwt);
      } catch {
      }
    }
    const rt = f.refreshTokenFor(account);
    if (rt) {
      try {
        await snStoreConsoleRefreshToken(username, rt);
      } catch {
      }
    }
    return f;
  };
  const SN_KEY_PROBE_WAIT_S = 12;
  const snProbeKey = async (apiKey, waitForNew = false) => {
    if (!apiKey) return "invalid";
    const deadline = Date.now() + SN_KEY_PROBE_WAIT_S * 1e3;
    for (; ; ) {
      let status = 0;
      try {
        const res = await fetch("https://token.sensenova.cn/v1/models", {
          headers: { Authorization: `Bearer ${apiKey}`, Accept: "application/json" }
        });
        status = res.status;
      } catch {
        return "unknown";
      }
      if (status === 200) return "ok";
      if (status !== 401 && status !== 403) return "unknown";
      if (!waitForNew || Date.now() >= deadline) return "invalid";
      await new Promise((r) => setTimeout(r, 2e3));
    }
  };
  const snRepairInflight = /* @__PURE__ */ new Map();
  const snRepairKeyRun = async (username, reason) => {
    const cred = await snCred(username);
    const current = cred?.secret?.trim() ?? "";
    if (current !== "") {
      const verdict = await snProbeKey(current);
      if (verdict === "ok") {
        return {
          ok: false,
          message: `API key 实测可用(探针 200),本次失败原因不是 key:${reason} —— 未改动凭据`,
          created: false,
          dropped: []
        };
      }
      if (verdict === "unknown") {
        return {
          ok: false,
          message: `探不清 API key 是否有效(非 401/403 响应或网络不通),不擅自删 key:${reason} —— 未改动凭据`,
          created: false,
          dropped: []
        };
      }
    }
    try {
      const account = `sensenova/${username}`;
      const flow = await snAuthFlow(username);
      let staleIds = [];
      if (current !== "") {
        const keys = await flow.list_api_keys(account).catch(() => []);
        staleIds = keys.filter((k) => k.api_key === current).map((k) => k.id);
      }
      const r = await flow.ensure_api_key_replacing(account, staleIds);
      const verdict = r.created ? await snProbeKey(r.apiKey, true) : await snProbeKey(r.apiKey);
      await snStoreKey(username, r.apiKey);
      await deps.syncSensenovaPool(ctx.vault);
      const msg = staleIds.length > 0 ? `原 API key 已失效,已新建 1 把并删除失效的那把(${r.dropped.length}/${staleIds.length} 个已删)` : r.created ? "账号下没有可用 API key,已新建 1 把" : "已重新取回账号下的 API key";
      if (r.created && verdict !== "ok") {
        return {
          ok: true,
          message: `${msg};已等 ${SN_KEY_PROBE_WAIT_S}s 仍${verdict === "unknown" ? "探不清" : "未生效"},请稍候重试`,
          created: r.created,
          dropped: r.dropped
        };
      }
      return { ok: true, message: msg, created: r.created, dropped: r.dropped };
    } catch (err) {
      const detail = err instanceof Error ? err.message : String(err);
      return { ok: false, message: `修复 API key 失败:${detail}`, created: false, dropped: [] };
    }
  };
  const snRepairKey = async (username, reason) => {
    const existing = snRepairInflight.get(username);
    if (existing) return existing;
    const p = snRepairKeyRun(username, reason).catch(
      (err) => ({
        ok: false,
        message: `修复 API key 异常:${err instanceof Error ? err.message : String(err)}`,
        created: false,
        dropped: []
      })
    ).finally(() => snRepairInflight.delete(username));
    snRepairInflight.set(username, p);
    return p;
  };
  const snStoreConsoleRefreshToken = async (username, token) => {
    const existing = await snCred(username);
    await ctx.vault.put({
      provider: "sensenova",
      username,
      raw: { ...existing?.raw ?? {}, console_refresh_token: token }
    });
  };
  const snStoreConsoleJwt = async (username, jwt) => {
    const existing = await snCred(username);
    await ctx.vault.put({
      provider: "sensenova",
      username,
      raw: { ...existing?.raw ?? {}, console_jwt: jwt }
    });
  };
  const snStoreFlowRefreshToken = async (username, flow) => {
    try {
      const rt = flow.refreshTokenFor(`sensenova/${username}`);
      if (typeof rt === "string" && rt !== "") {
        await snStoreConsoleRefreshToken(username, rt);
      }
    } catch {
    }
  };
  const snQuotaCooldownMs = () => {
    const raw = ctx.db.setting.get("external_refresh.interval_hours")?.v ?? "5";
    const hours = Number(raw);
    const h = Number.isFinite(hours) && hours > 0 ? hours : 5;
    return h * 3600 * 1e3;
  };
  const snQuotaCache = /* @__PURE__ */ new Map();
  const snQuotaGate = /* @__PURE__ */ new Map();
  const snQuotaInflight = /* @__PURE__ */ new Map();
  const snQuotaError = /* @__PURE__ */ new Map();
  const SN_JWT_RENEW_FAIL_BACKOFF_MS = 5 * 6e4;
  const snJwtRenewFailGate = /* @__PURE__ */ new Map();
  const snQuotaFetch = async (username) => {
    const account = `sensenova/${username}`;
    const bail = (reason) => {
      snQuotaError.set(username, reason);
      return null;
    };
    const cred = await snCred(username);
    const rawJwt = cred?.raw?.console_jwt;
    const rawRefresh = cred?.raw?.console_refresh_token;
    const hasRefresh = typeof rawRefresh === "string" && rawRefresh !== "";
    if (typeof rawJwt !== "string" || rawJwt === "") {
      if (hasRefresh) {
        try {
          const f = new SensenovaAuthFlow();
          const fresh = await f.refreshConsoleJwt(account, rawRefresh);
          await snStoreConsoleJwt(username, fresh);
          await snStoreFlowRefreshToken(username, f);
          return fetchPoolWith(f, fresh);
        } catch (err) {
          return bail(
            `没有控制台令牌,自动续期也失败:${err instanceof Error ? err.message : String(err)} —— 请在下方「登录并抓 key」重新登录一次`
          );
        }
      }
      return bail("没有控制台令牌 —— 请在下方「登录并抓 key」");
    }
    const exp = jwt_expiry_epoch_s(rawJwt);
    const expired = exp !== null && exp <= wallNow() + 30;
    let flow = new SensenovaAuthFlow();
    let jwt = expired ? void 0 : rawJwt;
    if (expired) {
      if (hasRefresh) {
        try {
          const f = new SensenovaAuthFlow();
          jwt = await f.refreshConsoleJwt(account, rawRefresh);
          await snStoreConsoleJwt(username, jwt);
          await snStoreFlowRefreshToken(username, f);
          flow = f;
        } catch (err) {
          jwt = void 0;
          void err;
        }
      }
      if (!jwt) {
        const pwd = cred?.refreshSecret ?? null;
        if (!pwd) {
          return bail(
            `控制台令牌已于 ${exp !== null ? new Date(exp * 1e3).toLocaleString() : "?"} 过期,且没有可用的续期凭证或已保存密码 —— 请「登录并抓 key」或「只保存密码」`
          );
        }
        if (SENSENOVA_LOGIN_STATE.frozen) {
          return bail(
            "sensenova 登录已冻结:上游风控中,暂不自动登录 —— 等网页端能正常登录后解冻(把 SENSENOVA_LOGIN_STATE.frozen 改回 false 并知会)"
          );
        }
        try {
          flow = await snSerialized(async () => {
            const f = new SensenovaAuthFlow();
            await f.login(account, username, pwd);
            return f;
          });
          jwt = flow.jwtFor(account);
          if (jwt) await snStoreConsoleJwt(username, jwt);
          await snStoreFlowRefreshToken(username, flow);
        } catch (err) {
          return bail(
            `控制台令牌已过期,自动续期失败:${err instanceof Error ? err.message : String(err)} —— 请在下方「登录并抓 key」重新登录一次`
          );
        }
      }
    }
    if (!jwt) return bail("拿不到控制台令牌");
    return fetchPoolWith(flow, jwt);
    async function fetchPoolWith(f, token) {
      try {
        const raw = await f.fetch_pool_usage(account, token);
        const parsed = parse_pool_usage(raw);
        const quota = {
          account: username,
          pools: parsed.pools.map((p) => ({
            pool_type: p.pool_type ?? "",
            name: p.pool_name ?? "(未命名)",
            w5_limit: p.w5?.limit ?? null,
            w5_used: p.w5?.used ?? null,
            w5_remaining: p.w5?.remaining ?? null,
            w5_reset_at: p.w5?.reset_at ?? null,
            w7_limit: p.w7?.limit ?? null,
            w7_used: p.w7?.used ?? null,
            w7_remaining: p.w7?.remaining ?? null,
            w7_reset_at: p.w7?.reset_at ?? null,
            grant_balance: p.grant_balance,
            grant_expiry: p.grant_expiry,
            grant_expiring_balance: p.grant_expiring_balance
          })),
          grant_balance: parsed.grant_total,
          plan: parsed.plan_name,
          fetched_at: Date.now(),
          remaining: parsed.remaining,
          // 调度用的「到期时刻」= 通用池窗口的重置点(用户 2026-12-12 定案):
          // 还有额度(min(5h余,周余) > 0)时取 5h/周 重置里**较近**的那个;
          // 没额度给 null(沉到本层末位)。
          //
          // ⚠️ 旧值恒为 `Date.now() + 3h`(控制台 JWT 的换新时刻),与额度无关 ——
          // 三个 sensenova 账号因此到期值完全并列,due-first 排序退化成配置序。
          expires_at: snScheduleExpiryOf(parsed)
        };
        snQuotaCache.set(username, { fetchedAtMs: Date.now(), quota });
        const generalPool = quota.pools.find((p) => p.pool_type === "default") ?? null;
        const displayWindow = display_window_of({
          w5: generalPool?.w5_remaining !== null && generalPool?.w5_remaining !== void 0 ? {
            remaining: generalPool.w5_remaining,
            reset_at: generalPool.w5_reset_at,
            limit: generalPool.w5_limit
          } : null,
          w7: generalPool?.w7_remaining !== null && generalPool?.w7_remaining !== void 0 ? {
            remaining: generalPool.w7_remaining,
            reset_at: generalPool.w7_reset_at,
            limit: generalPool.w7_limit
          } : null
        });
        quotaHub.set(`sensenova/${username}`, {
          fetchedAtMs: Date.now(),
          snapshot: {
            credentialKey: `sensenova/${username}`,
            // ⚠️ 展示口径的「可用」= 5h/7d 较小值（不是两窗口累加）。
            remaining: displayWindow?.remaining ?? null,
            limit: displayWindow?.limit ?? null,
            // ⚠️ 到期 = **被选中窗口自己的**重置点（与那个数同源）。
            expires_at: displayWindow?.reset_at ?? null,
            fetched_at: Math.floor(Date.now() / 1e3),
            packs: [],
            error: null,
            w5_remaining: generalPool?.w5_remaining ?? null,
            w7_remaining: generalPool?.w7_remaining ?? null,
            // ⚠️ **两个窗口各自的重置时刻**(2026-12-15 用户报「额度耗尽的信息
            // 有没有附带重置时间」):限流时上游 429 body **没有时间戳也没有
            // Retry-After**(实测原文只有 `resource pool tpm exhausted` + code 8),
            // 真正的恢复时刻只存在于 pool-usage 的 `reset_at` 里。
            // 存下**两个**窗口的 reset_at ⇒ 命中限流时能按**耗尽的那个窗口**
            // 给出恢复时刻（5h 耗尽给 5h 的、7d 耗尽给 7d 的）。
            w5_reset_at: generalPool?.w5_reset_at ?? null,
            w7_reset_at: generalPool?.w7_reset_at ?? null
          }
        });
        quotaHub.setPoolRatios(username, ratiosOfQuota(quota));
        snQuotaError.delete(username);
        return quota;
      } catch (err) {
        return bail(`拉取积分池失败:${err instanceof Error ? err.message : String(err)}`);
      }
    }
  };
  const snMaybeFetchQuota = (username) => {
    const run = async () => {
      const now = Date.now();
      const cooldownMs = snQuotaCooldownMs();
      const cached2 = snQuotaCache.get(username);
      const cred = await snCred(username).catch(() => null);
      const rawJwt = cred?.raw?.console_jwt;
      const jwtForCheck = typeof rawJwt === "string" ? rawJwt : null;
      const needsRenewal = jwtNeedsRenewal(jwtForCheck, Math.floor(now / 1e3));
      if (needsRenewal) {
        const failedAt = snJwtRenewFailGate.get(username) ?? 0;
        if (now - failedAt < SN_JWT_RENEW_FAIL_BACKOFF_MS) return;
      }
      if (!needsRenewal) {
        if (cached2 && now - cached2.fetchedAtMs < cooldownMs) return;
        if (now - (snQuotaGate.get(username) ?? 0) < cooldownMs) return;
      }
      snQuotaGate.set(username, now);
      if (!snQuotaInflight.has(username)) {
        const p = snQuotaFetch(username).then((quota) => {
          if (quota !== null) snJwtRenewFailGate.delete(username);
          else if (needsRenewal) snJwtRenewFailGate.set(username, Date.now());
          return quota;
        }).finally(() => snQuotaInflight.delete(username));
        snQuotaInflight.set(username, p);
      }
    };
    void run().catch(() => void 0);
  };
  const snLogin = async (account, username, password, fetchKey = true) => {
    const user = snUserOf(username || account);
    if (!user || !password) {
      return { ok: false, message: "账号与密码均为必填(密码不回显)" };
    }
    const t0 = Date.now();
    snLedger.startedAtMs = t0;
    const record2 = (ok, result, message, totalKeys) => {
      const now = Date.now();
      snLedger.startedAtMs = t0;
      snLedger.lastRunAtMs = now;
      snLedger.lastElapsedS = Math.round((now - t0) / 1e3 * 10) / 10;
      snLedger.lastOk = ok;
      snLedger.lastError = ok ? null : message;
      snLedger.result = result;
    };
    if (SENSENOVA_LOGIN_STATE.frozen) {
      const frozenMsg = "sensenova 登录已冻结(上游风控中),暂不发起登录尝试";
      record2(false, "login:frozen", frozenMsg);
      return { ok: false, message: frozenMsg };
    }
    try {
      const flow = await snSerialized(async () => {
        const f = new SensenovaAuthFlow();
        await f.login(account, user, password);
        return f;
      });
      await snStorePassword(user, password);
      const jwt = flow.jwtFor(account);
      if (jwt) {
        try {
          await snStoreConsoleJwt(user, jwt);
        } catch {
        }
      }
      const refreshToken = flow.refreshTokenFor(account);
      if (refreshToken) {
        try {
          await snStoreConsoleRefreshToken(user, refreshToken);
        } catch {
        }
      }
      if (!fetchKey) {
        record2(true, "登录成功(按要求未抓取 API key)", "登录成功(按要求未抓取 API key)");
        return { ok: true, account, username: user, logged_in: true, key_updated: false, has_password: true, message: "登录成功(按要求未抓取 API key)" };
      }
      try {
        const { apiKey, total, created } = await flow.ensure_api_key(account);
        await snStoreKey(user, apiKey);
        const message = created ? `登录成功,账号下没有可用 API key,已自动新建 1 把(现共 ${total} 把)` : `登录成功,已抓取 API key(账号下共 ${total} 把)`;
        record2(true, message, message, total);
        void snQuotaFetch(user);
        return { ok: true, account, username: user, logged_in: true, key_updated: true, total_keys: total, has_password: true, message };
      } catch (e) {
        const detail = e instanceof Error ? e.message : String(e);
        const message = e instanceof UpstreamError ? `登录成功,但抓 API key 失败:${detail}` : `登录成功,但抓 key 异常:${e instanceof Error ? e.constructor.name : typeof e}: ${detail}`;
        record2(false, message, message);
        return { ok: false, account, username: user, logged_in: true, key_updated: false, has_password: true, message };
      }
    } catch (e) {
      const detail = e instanceof Error ? e.message : String(e);
      let message;
      if (e instanceof UpstreamError && e.kind === "auth") {
        message = `登录失败:${detail.replace(/^登录失败[:：]\s*/, "")}`;
      } else {
        message = `登录异常:${e instanceof Error ? e.constructor.name : typeof e}: ${detail}`;
      }
      record2(false, message, message);
      return { ok: false, account, username: user, logged_in: false, key_updated: false, has_password: false, message };
    }
  };
  const methods = {
    // ── SenseNova 登录与账号管理(/sensenova/login、/refetch-key、/accounts)──
    /**
     * SenseNova 账号列表(对齐 `GET /sensenova/accounts`)。
     *
     * 凭据投影,**无明文**。
     */
    async getSensenovaAccounts() {
      const creds = await ctx.vault.list("sensenova").catch(() => []);
      const accounts = [];
      for (let i = 0; i < creds.length; i += 1) {
        const username = snUserOf(creds[i].username);
        const full = await ctx.vault.get("sensenova", creds[i].username);
        const secret = await ctx.vault.secret("sensenova", creds[i].username);
        accounts.push({
          index: i,
          account: username,
          username,
          // D2/D6:没有停用开关;不可用 = 删这一行
          enabled: true,
          has_key: Boolean(secret),
          key_hint: fpOf(secret),
          has_password: Boolean(full?.refreshSecret)
        });
      }
      return { accounts, count: accounts.length };
    },
    async getSensenovaStatus() {
      const pid = "sensenova";
      const pdef = ctx.registry.getProvider(pid);
      const creds = await ctx.vault.list(pid);
      const configAccounts = ctx.registry.listAccounts(pid);
      const enabledByRef = new Map(
        configAccounts.map((a) => [a.credentialRef, ctx.accountOverlay.get(a.credentialRef) ?? a.enabled])
      );
      const lastDay = deps.lastStatsDay();
      const snRows = lastDay ? ctx.db.statsDaily.range(lastDay, lastDay).filter((r) => r.provider === pid) : [];
      let requests = 0, fails = 0, prompt = 0, completion = 0, cached2 = 0;
      let latencySum = 0, ttftSum = 0, ttftReq = 0;
      for (const r of snRows) {
        requests += r.requests;
        fails += r.fails;
        prompt += r.prompt_tokens;
        completion += r.completion_tokens;
        cached2 += r.cached_tokens;
        latencySum += r.latency_sum_ms;
        ttftSum += r.ttft_sum_ms;
        ttftReq += r.ttft_requests;
      }
      const genMs = latencySum - ttftSum;
      const nowS = wallNow();
      const leases = ctx.ledger.detail();
      const accounts = [];
      for (let i = 0; i < creds.length; i++) {
        const cred = creds[i];
        const secret = await ctx.vault.secret(pid, cred.username);
        const full = await ctx.vault.get(pid, cred.username);
        const hasPassword = Boolean(full?.refreshSecret);
        const enabled = enabledByRef.get(cred.key) ?? true;
        const inflight = leases.filter((l) => l.endpointId.endsWith(`@${pid}/${cred.username}`)).length;
        let cooling = false;
        let cooldownRemaining = null;
        let lastError = null;
        let lastKind = null;
        let lastUsedAt = null;
        for (const mv of deps.realModelMap(pid).values()) {
          const epId = endpointIdOf(pid, mv.model, cred.username);
          const rec = ctx.health.get(epId);
          if (rec.cooldownUntil > 0 && rec.cooldownUntil > nowS) {
            cooling = true;
            const rem = Math.round((rec.cooldownUntil - nowS) * 10) / 10;
            if (cooldownRemaining === null || rem > cooldownRemaining) cooldownRemaining = rem;
          }
          if (rec.lastError) {
            lastError = rec.lastError || null;
            lastKind = rec.lastKind || null;
          }
          if (rec.updatedAt > 0 && (lastUsedAt === null || rec.updatedAt * 1e3 > lastUsedAt)) {
            lastUsedAt = Math.round(rec.updatedAt * 1e3);
          }
        }
        const q = snQuotaCache.get(cred.username);
        const quotaStale = q !== void 0 && Date.now() - q.fetchedAtMs > snQuotaCooldownMs();
        snMaybeFetchQuota(cred.username);
        accounts.push({
          account: cred.username,
          username: cred.username,
          enabled,
          key_hint: fpOf(secret),
          has_password: hasPassword,
          has_key: secret !== null,
          slots: 0,
          inflight,
          inflight_is_pool_total: null,
          parallel_cap: null,
          // ⚠️ 成功率恒 100%(用户 m11736):失败请求不再进统计 → `requests` 本身就是
          // 成功数,再算「成功数 / 总数」没有意义。字段保留是为了契约兼容,
          // 值不再有信息量 —— 面板也不再展示它。
          success_rate: requests > 0 ? 100 : null,
          avg_ttft_ms: ttftReq > 0 ? round1(ttftSum / ttftReq) : null,
          avg_tps: completion > 0 && genMs > 0 ? round1(completion / (genMs / 1e3)) : null,
          cache_hit_rate: prompt > 0 ? Math.min(1, cached2 / prompt) : null,
          requests,
          // 同 success_rate:失败请求不进统计,这里恒 0(历史行可能仍是旧值,不再展示)
          errors: 0,
          cooling,
          cooldown_remaining_s: cooldownRemaining,
          // ⚠️ 续期/额度拉取失败（snQuotaError）也要进 last_error（2026-12-17）：
          // 它不是端点冷却，但用户得看得见「JWT 到期续期失败」的真实原因，
          // 否则面板只显示旧额度 + 无错误，看起来像「啥都没发生」。
          last_error: lastError ?? snQuotaError.get(cred.username) ?? null,
          last_error_kind: lastKind,
          last_used_at: lastUsedAt,
          quota: q?.quota ?? null,
          quota_stale: quotaStale
        });
      }
      return {
        accounts,
        pool: null,
        base_url: pdef?.baseUrl ?? null,
        refresh: {
          // 登录队列在跑,或「刷新」在跑 —— 两者都是这一行状态要反映的忙碌态。
          running: snLoginState.running > 0 || snRefreshState.running > 0,
          started_at_ms: snLedger.startedAtMs,
          last_run_at_ms: snLedger.lastRunAtMs,
          last_elapsed_s: snLedger.lastElapsedS,
          last_ok: snLedger.lastOk,
          last_error: snLedger.lastError,
          result: snLedger.result,
          count: snLedger.lastRunAccounts.length,
          last_run_accounts: snLedger.lastRunAccounts
        },
        auto_refresh: null,
        uptime_s: Math.round((Date.now() - ctx.startedAtMs) / 1e3 * 10) / 10,
        note: null
      };
    },
    /**
     * SenseNova「刷新」—— 页面那个按钮以前只 `load()` 本地库(所以「刷了没反应」)。
     * 现在真干两件事(都是**不烧额度**的元数据/控制台接口):
     *   ① 上游模型目录:`token.sensenova.cn/v1/models`(API key 认证)→ 落 db.real_model;
     *   ② 积分池:清空冷却闸门重拉(JWT 过期且已存密码 → 串行免登录续期再拉)。
     */
    async sensenovaRefresh(_force, segments) {
      const pid = "sensenova";
      const force = _force !== false;
      const wantCatalog = segments?.catalog !== false;
      const wantQuota = segments?.quota !== false;
      const t0 = Date.now();
      snLedger.startedAtMs = t0;
      const record2 = (ok2, message2, rows2) => {
        const elapsed = Math.round((Date.now() - t0) / 1e3 * 10) / 10;
        snLedger.lastRunAtMs = Date.now();
        snLedger.lastElapsedS = elapsed;
        snLedger.lastOk = ok2;
        snLedger.lastError = ok2 ? null : message2;
        snLedger.result = `${ok2 ? "成功" : "失败"}:${message2}`;
        snLedger.lastRunAccounts = rows2;
        return { ok: ok2, provider: pid, count: rows2.length, message: message2, accounts: rows2 };
      };
      let creds;
      try {
        creds = await ctx.vault.list(pid);
      } catch (err) {
        return record2(false, `读取账号池失败:${err instanceof Error ? err.message : String(err)}`, []);
      }
      if (creds.length === 0) {
        return record2(false, "SenseNova 下没有账号,无法刷新", []);
      }
      snRefreshState.running += 1;
      const rows = [];
      const catalogErrs = [];
      const quotaErrs = [];
      let catalogCount = 0;
      let catalogWarn = "";
      let quotaOk = 0;
      try {
        const pdef = ctx.registry.getProvider(pid);
        for (let i = 0; i < creds.length; i++) {
          const username = creds[i].username;
          try {
            const preCred = wantCatalog ? await ctx.vault.get(pid, username) : null;
            if (wantCatalog && !preCred?.secret?.trim()) {
              const rep = await snRepairKey(username, "账号下没有 API key");
              if (rep.ok) {
                deps.chCatalogCache.delete(`${pid}/${username}`);
                deps.chCatalogGate.delete(`${pid}/${username}`);
              } else {
                catalogErrs.push(`${username}:${rep.message}`);
              }
            }
          } catch (err) {
            catalogErrs.push(`${username}:自动补 key 失败:${err instanceof Error ? err.message : String(err)}`);
          }
          if (wantCatalog) try {
            const res = await deps.chAwaitCatalog(pid, username, force);
            catalogCount = Math.max(
              catalogCount,
              deps.mergeCatalog(pid, res.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid)
            );
            if (catalogWarn === "" && res.warnings.length > 0) catalogWarn = res.warnings[0];
          } catch (err) {
            const detail = err instanceof Error ? err.message : String(err);
            const authFailed = /401|403|Unauthorized|Forbidden|invalid.*key|没有可用密钥/i.test(detail);
            if (authFailed) {
              try {
                const rep = await snRepairKey(username, detail);
                if (rep.ok) {
                  const res2 = await deps.chAwaitCatalog(pid, username, true);
                  catalogCount = Math.max(
                    catalogCount,
                    deps.mergeCatalog(pid, res2.entries, pdef?.baseUrl ?? null, pdef?.protocol ?? pid)
                  );
                } else {
                  catalogErrs.push(`${username}:${rep.message}`);
                }
              } catch (err2) {
                catalogErrs.push(
                  `${username}:重建 key 后仍失败:${err2 instanceof Error ? err2.message : String(err2)}`
                );
              }
            } else {
              catalogErrs.push(`${username}:${detail}`);
            }
          }
          let quota = null;
          if (wantQuota) {
            try {
              snQuotaGate.delete(username);
              quota = await snQuotaFetch(username);
              if (quota === null) quotaErrs.push(`${username}:${snQuotaError.get(username) ?? "未拉取到"}`);
            } catch (err) {
              const detail = err instanceof Error ? err.message : String(err);
              quotaErrs.push(`${username}:拉取积分池异常:${detail}`);
              snQuotaError.set(username, detail);
            }
            if (quota !== null) quotaOk += 1;
          }
          const full = await ctx.vault.get(pid, username).catch(() => null);
          rows.push({
            index: i,
            account: `sensenova/${username}`,
            username,
            uid: strOf(full?.raw ?? {}, "uid"),
            region: strOf(full?.raw ?? {}, "region"),
            has_refresh_token: Boolean(full?.refreshSecret),
            token_expires_at_ms: null,
            needs_refresh: false,
            status: !wantQuota || quota ? "ok" : "failed",
            message: !wantQuota ? "仅刷新模型目录(未动积分池)" : quota ? `积分池已刷新(${quota.pools.length} 个池)` : snQuotaError.get(username) ?? "积分池未拉取到"
          });
        }
      } catch (err) {
        catalogErrs.push(`刷新中断:${err instanceof Error ? err.message : String(err)}`);
      } finally {
        snRefreshState.running -= 1;
      }
      const parts = [];
      if (wantCatalog) {
        parts.push(
          catalogCount > 0 ? `模型目录:上游 ${catalogCount} 个,已写入库${catalogWarn ? `(降级:${catalogWarn})` : ""}` : `模型目录:未拉到(${catalogErrs[0] ?? "无可用密钥"})`
        );
      }
      if (wantQuota) {
        parts.push(
          quotaOk > 0 ? `积分池:${quotaOk}/${creds.length} 个账号` : `积分池:未拉到(${quotaErrs[0] ?? "无账号"})`
        );
      }
      const message = parts.join("; ") || "未指定刷新内容";
      const ok = wantCatalog && catalogCount > 0 || wantQuota && quotaOk > 0;
      return record2(ok, message, rows);
    },
    async getSensenovaModels() {
      const pid = "sensenova";
      return deps.mergedChannelModels(pid).map((m) => ({
        id: m.id,
        name: m.name,
        context_window: m.context_window,
        max_output: m.max_output,
        input_modalities: m.vision ? ["text", "image"] : ["text"],
        vision_upstream: m.default_vision ?? m.vision,
        vision: m.vision,
        registered: m.registered,
        available: m.available
      }));
    },
    async setSensenovaExposure(provider, model, exposed) {
      const pid = String(provider ?? "").trim();
      const mid = String(model ?? "").trim();
      if (!pid || !mid) return { ok: false, message: "provider/model 不能为空" };
      const mv = deps.modelViewOf(pid, mid);
      if (!mv) return { ok: false, message: `未知模型 ${pid}/${mid}` };
      ctx.db.realModel.update({ provider: pid, model: mid, hidden: exposed ? 0 : 1 });
      ctx.syncRegistry();
      return {
        ok: true,
        message: exposed ? `已暴露 ${pid}/${mid}` : `已隐藏 ${pid}/${mid}`,
        changed: [`${pid}/${mid}`]
      };
    },
    async sensenovaLogin(account, username, password, fetchKey = true) {
      if (typeof fetchKey !== "boolean") fetchKey = true;
      const user = snUserOf(username != null && username !== "" ? username : String(account ?? ""));
      return snLogin(String(account ?? ""), user, String(password ?? ""), fetchKey);
    },
    async sensenovaSavePassword(account, username, password) {
      const user = snUserOf(String(username || account || ""));
      if (!user) return { ok: false, message: "账号与密码均为必填(密码不回显)" };
      await ctx.vault.put({ provider: "sensenova", username: user });
      await snStorePassword(user, String(password ?? ""));
      await deps.syncSensenovaPool(ctx.vault);
      const hasPassword = Boolean(password);
      const message = hasPassword ? "已保存密码(未登录)" : "空密码不写入,未清除已有密码";
      snLedger.lastRunAtMs = Date.now();
      snLedger.result = message;
      return {
        ok: true,
        account: `sensenova/${user}`,
        username: user,
        has_password: hasPassword,
        message
      };
    },
    async sensenovaRefetchKey(account) {
      const user = snUserOf(String(account ?? ""));
      if (!user) return { ok: false, message: "缺少账号" };
      const cred = await ctx.vault.get("sensenova", user);
      if (!cred?.refreshSecret && !cred?.raw?.console_refresh_token) {
        const msg = "该账号既没有保存密码也没有续期凭证,无法免登录重抓 —— 请点「登录并抓 key」输一次密码(之后会存下来,以后重抓与刷新都不再需要手输)";
        snLedger.lastRunAtMs = Date.now();
        snLedger.lastOk = false;
        snLedger.lastError = msg;
        snLedger.result = msg;
        return {
          ok: false,
          account: `sensenova/${user}`,
          has_key: cred?.secret != null,
          key_updated: false,
          message: msg
        };
      }
      const r = await snRepairKey(user, "手动重抓");
      snLedger.lastRunAtMs = Date.now();
      snLedger.lastOk = r.ok;
      snLedger.lastError = r.ok ? null : r.message;
      snLedger.result = r.message;
      return {
        ok: r.ok,
        account: `sensenova/${user}`,
        has_key: true,
        key_updated: r.created || r.dropped.length > 0,
        message: r.message
      };
    },
    async sensenovaAddAccount(username, password, apiKey) {
      const user = snUserOf(String(username ?? ""));
      if (!user) return { ok: false, message: "缺少用户名" };
      const key = String(apiKey ?? "").trim();
      const pwd = String(password ?? "");
      await ctx.vault.put({
        provider: "sensenova",
        username: user,
        ...key ? { secret: key } : {}
      });
      await snStorePassword(user, pwd);
      await deps.syncSensenovaPool(ctx.vault);
      const saved = {
        ok: true,
        created: true,
        account: `sensenova/${user}`,
        username: user,
        has_password: Boolean(pwd),
        has_key: Boolean(key),
        key_hint: key ? fpOf(key) : null
      };
      if (pwd) {
        const login = await snLogin(`sensenova/${user}`, user, pwd, true);
        if (login.ok) {
          return { ...saved, ...login, login_ok: true, logged_in: true, has_password: true };
        }
        return {
          ...saved,
          login_ok: false,
          logged_in: false,
          message: `账号已保存,但${login.message ?? "登录失败"}`
        };
      }
      return { ...saved, login_ok: false, logged_in: false };
    },
    async sensenovaRemoveAccount(account) {
      const user = snUserOf(String(account ?? ""));
      if (!user) return { ok: false, message: "缺少用户名" };
      const models = ctx.db.realModel.listByProvider("sensenova").length;
      const removed = await ctx.vault.remove("sensenova", user);
      await deps.syncSensenovaPool(ctx.vault);
      const accountsLeft = (await ctx.vault.list("sensenova")).length;
      snQuotaCache.delete(user);
      snQuotaGate.delete(user);
      snQuotaInflight.delete(user);
      const message = removed ? `已删除 sensenova/${user};该渠道 ${models} 个真实模型各少一个端点(端点 = 真实模型 × 凭据行,D5)。` : `sensenova/${user} 没有凭据行,未删除`;
      return {
        ok: removed,
        account: user,
        count: accountsLeft,
        removed_endpoints: models,
        message
      };
    },
    /**
     * 渠道卡折叠态的**缓存读数**(不打上游、不补拉):`snQuotaCache` 里有什么
     * 就返回什么。没拉过的账号不在结果里(卡头显示「未采集」)。
     */
    sensenovaQuotaCached() {
      const out = [];
      for (const [username, entry] of snQuotaCache) out.push({ username, ...entry });
      return out;
    }
  };
  const probeQuota = async (username) => {
    const quota = await snQuotaFetch(username);
    if (quota === null) {
      const err = snQuotaError.get(username) ?? "额度未知";
      return {
        credentialKey: `sensenova/${username}`,
        remaining: null,
        limit: null,
        expires_at: null,
        fetched_at: Math.floor(Date.now() / 1e3),
        packs: [],
        error: err
      };
    }
    const general = quota.pools.find((p) => p.pool_type === "default");
    const displayWindow = display_window_of({
      w5: general?.w5_remaining !== null && general?.w5_remaining !== void 0 ? {
        remaining: general.w5_remaining,
        reset_at: general.w5_reset_at,
        limit: general.w5_limit
      } : null,
      w7: general?.w7_remaining !== null && general?.w7_remaining !== void 0 ? {
        remaining: general.w7_remaining,
        reset_at: general.w7_reset_at,
        limit: general.w7_limit
      } : null
    });
    return {
      credentialKey: `sensenova/${username}`,
      remaining: displayWindow?.remaining ?? null,
      limit: displayWindow?.limit ?? null,
      expires_at: displayWindow?.reset_at ?? null,
      fetched_at: Math.floor((quota.fetched_at ?? Date.now()) / 1e3),
      packs: [],
      error: null,
      // 分层窗口剩余(调度器平局裁决用):两窗口各一份,不参与展示口径的取小。
      w5_remaining: general?.w5_remaining ?? null,
      w7_remaining: general?.w7_remaining ?? null,
      // 两窗口各自的重置时刻(限流时给出恢复时刻用,见 quotaHub.set 处的注释)。
      w5_reset_at: general?.w5_reset_at ?? null,
      w7_reset_at: general?.w7_reset_at ?? null
    };
  };
  const poolAvailableOf = (username, model) => snQuotaAvailableOf(snQuotaCache.get(username)?.quota, model);
  const poolResetHintOf = (username, model) => snQuotaResetHintOf(snQuotaCache.get(username)?.quota, model);
  return { snRepairKey, probeQuota, poolResetHintOf, poolAvailableOf, methods };
}

// panel/models.ts
var COMPATIBLE_ENDPOINT_PROTOCOLS = /* @__PURE__ */ new Set(["openai", "anthropic", "responses"]);
function createModelsDomain(ctx, deps) {
  const logicalGroupsContaining = (provider, model) => {
    const out = [];
    const contains = (members) => members.some((m) => m.provider === provider && m.model === model);
    for (const row of ctx.db.logicalModel.list()) {
      if (contains(parseDbMembers(row.members))) out.push(row.name);
    }
    return [...new Set(out)];
  };
  const exposureOverlay = /* @__PURE__ */ new Map();
  const fetchUpstreamCatalog = async (pid) => {
    if (CH_CATALOG_PROVIDERS.has(pid)) {
      const accounts = await deps.accountsWithKey(pid);
      const username = accounts.find((a) => a.hasKey)?.username ?? accounts[0]?.username;
      if (!username) throw new Error(`${pid} 下没有账号,没有密钥可以拿去拉上游目录`);
      const result = await deps.chAwaitCatalog(pid, username, true);
      return result.entries;
    }
    const row = ctx.db.provider.get(pid);
    const base = String(row?.base_url ?? "").trim();
    if (!base) {
      throw new Error("这家没有 base_url:请求由本机私有协议适配器转成私有协议,没有统一的 /models 接口可探测");
    }
    let u;
    try {
      u = new URL(base);
    } catch {
      throw new Error(`base_url 不是可探测的 http(s) 地址:${base}`);
    }
    if (u.protocol !== "http:" && u.protocol !== "https:") {
      throw new Error(`base_url 不是可探测的 http(s) 地址:${base}`);
    }
    const creds = await ctx.vault.list(pid);
    let bearerKey = null;
    for (const c of creds) {
      const secret = await ctx.vault.secret(pid, c.username);
      if (typeof secret === "string" && secret !== "") {
        bearerKey = secret;
        break;
      }
    }
    const headers = { Accept: "application/json" };
    if (bearerKey !== null) headers["Authorization"] = `Bearer ${bearerKey}`;
    const root = base.replace(/\/+$/, "");
    let res;
    try {
      res = await fetch(`${root}/models`, { headers, signal: AbortSignal.timeout(1e4) });
    } catch (err) {
      const why = err instanceof Error ? `${err.name}:${err.message}` : String(err);
      const cause = err instanceof Error && err.cause instanceof Error ? `(${err.cause.message})` : "";
      throw new Error(`打不到上游(10 秒后放弃):${why}${cause}`);
    }
    if (res.status >= 400) throw new Error(`上游返回 HTTP ${res.status}`);
    let payload;
    try {
      payload = await res.json();
    } catch {
      throw new Error("上游返回的不是 JSON,无法解析模型清单");
    }
    const parsed = parseModelEntries(payload);
    if (!parsed) throw new Error("上游回了 JSON,但认不出模型列表(期望 data / models 数组)");
    return parsed;
  };
  const modelDayStats = (provider, model) => {
    const zero = {
      requests: 0,
      errors: 0,
      total: 0,
      prompt: 0,
      completion: 0,
      cached: 0,
      rate: null,
      avg_ttft: null,
      avg_tps: null,
      latency_day: null
    };
    const days = [...new Set(ctx.db.statsDaily.range("0000-01-01", "9999-12-31").filter((r) => r.provider === provider && r.model === model).map((r) => r.day))].sort().reverse();
    let rows = [];
    let pickedDay = null;
    for (const day of days) {
      const same = ctx.db.statsDaily.range(day, day).filter((r) => r.provider === provider && r.model === model);
      const ok = same.some(
        (r) => r.latency_sum_ms > 0 && r.ttft_sum_ms > 0 && r.ttft_requests > 0
      );
      if (ok) {
        rows = same;
        pickedDay = day;
        break;
      }
    }
    if (pickedDay === null || rows.length === 0) return zero;
    let requests = 0, errors = 0, prompt = 0, completion = 0, cached2 = 0;
    let latencySum = 0, ttftSum = 0, ttftReq = 0;
    for (const r of rows) {
      requests += r.requests;
      errors += r.fails;
      prompt += r.prompt_tokens;
      completion += r.completion_tokens;
      cached2 += r.cached_tokens;
      latencySum += r.latency_sum_ms;
      ttftSum += r.ttft_sum_ms;
      ttftReq += r.ttft_requests;
    }
    const genMs = latencySum - ttftSum;
    return {
      requests,
      errors,
      // ⚠️ total = prompt + completion(cached 是 prompt 子集,不双计)
      total: prompt + completion,
      prompt,
      completion,
      cached: cached2,
      rate: prompt > 0 ? Math.round(cached2 / prompt * 1e4) / 1e4 : null,
      avg_ttft: ttftReq > 0 ? round1(ttftSum / ttftReq) : null,
      avg_tps: completion > 0 && genMs > 0 ? round1(completion / (genMs / 1e3)) : null,
      latency_day: pickedDay
    };
  };
  const methods = {
    async getLogicalModels() {
      const rows = ctx.db.logicalModel.list();
      const names = rows.map((r) => r.name);
      const out = [];
      for (const name of [...names].sort()) {
        const row = ctx.db.logicalModel.get(name);
        const strategy = normalizeStrategy(row?.strategy).strategy;
        const members = parseDbMembers(row?.members ?? null);
        const memberEfforts = members.map(
          (m) => deps.realModelMap(m.provider).get(`${m.provider}/${m.model}`)?.supportedReasoningEfforts ?? null
        );
        const reasoningEfforts = (() => {
          if (memberEfforts.length === 0) return null;
          const known = memberEfforts.filter((e) => e !== null);
          if (known.some((e) => e.length === 0)) return [];
          if (known.length === 0) return null;
          let acc = [...known[0]];
          for (const e of known.slice(1)) {
            const set = new Set(e.map((s) => s.toLowerCase()));
            acc = acc.filter((s) => set.has(s.toLowerCase()));
          }
          return acc;
        })();
        const deployments = [];
        members.forEach((member, order) => {
          const mv = deps.modelViewOf(member.provider, member.model);
          const accounts = deps.accountsWithKeySync(member.provider).map((a) => {
            const depId = endpointIdOf(member.provider, member.model, a.username);
            const rec = ctx.health.get(depId);
            const inCd = rec.cooldownUntil > 0 && rec.cooldownUntil > wallNow();
            return {
              account_id: a.credentialRef,
              username: a.username,
              account_fp: a.keyFp,
              in_cooldown: inCd,
              cooldown_remaining_s: inCd ? Math.max(0, Math.round((rec.cooldownUntil - wallNow()) * 10) / 10) : 0,
              quota_remaining: null
              // 逻辑模型页不查额度(同位置给 null)
            };
          });
          const first = accounts[0];
          const hidden = mv?.hidden ?? false;
          deployments.push({
            provider: member.provider,
            model: member.model,
            real_model: member.model,
            real_model_id: `${member.provider}/${member.model}`,
            account_key: first?.username ?? null,
            account_fp: first?.account_fp ?? null,
            order,
            hidden,
            listed: !hidden,
            exposed: !hidden,
            exposed_note: hidden ? "hidden(仅不纳入模型列表,仍可调用)" : null,
            // ⚠️ 这里给**真实值**(恒 false 的话只是占位):逻辑模型页的
            // 「全视觉 / 有视觉」徽章全靠它,恒 false 会让徽章永远不出现。
            supports_vision: mv?.supportsVision ?? null,
            supported_reasoning_efforts: mv?.supportedReasoningEfforts ?? null,
            reasoning_allows_off: mv?.reasoningAllowsOff ?? null,
            endpoint_count: accounts.length,
            accounts,
            blackout: null,
            blackout_managed_by: "scheduler"
          });
        });
        out.push({
          model: name,
          // 显示名(用户 m44638):空串归一成 null,让 UI 与 /v1/models 回退到 model。
          display_name: (row?.display_name ?? "").trim() || null,
          deployments,
          count: deployments.length,
          routing_strategy: strategy,
          strategy_label: STRATEGY_LABELS[strategy] ?? strategy,
          order_respected: ORDER_STRATEGIES.has(strategy),
          members: members.map((m) => `${m.provider}/${m.model}`),
          // D14:`hidden` 列已删 → 「保留抽象模型」没有数据来源,恒 false。
          reserved: false,
          // v3 残留字段,恒 `[]`(同一口径;以前错填成了成员清单,
          // 两个字段语义不同,页面若按 fallback 渲染会重复显示一遍成员)。
          fallback_chain: [],
          entry_alias: null,
          hidden: false,
          reasoning_efforts: reasoningEfforts,
          strategy_groups: [{
            group_name: name,
            model_name: name,
            routing_strategy: strategy,
            real_models: deployments.map((d) => ({
              real_model: d.real_model_id,
              account_count: d.endpoint_count,
              orders: [d.order],
              supports_vision: d.supports_vision
            }))
          }]
        });
      }
      return out;
    },
    /**
     * 写逻辑模型 —— 对齐既有的写入语义。
     *
     * ⚠️ **逐档校验「已登记」**:逐成员查
     * `real_model`,未登记直接 400。不校验的话可以写进一条指向空气的档位 ——
     * 调度时 `endpointChain` 展开出 0 个端点,整条链静默少一档,而页面上
     * 看起来「配好了」。
     *
     * ⚠️ **允许空成员**(`members: []`):明确允许先建壳再逐档添加。
     * 以前这里直接拒「至少需要一个成员」,于是「新建 → 保存 → 再加档」这条
     * 正常使用路径走不通。
     */
    async writeLogicalModel(input) {
      const name = String(input?.model_name ?? "").trim();
      if (!name) return { ok: false, message: "逻辑模型名不能为空" };
      const members = membersFromInput(input ?? {});
      const dangling = [];
      for (const m of members) {
        if (!deps.modelViewOf(m.provider, m.model)) dangling.push(`${m.provider}/${m.model}`);
      }
      if (dangling.length > 0) {
        return {
          ok: false,
          message: `以下档位没有登记(先在对应渠道页勾选登记,再回来加档):${dangling.join("、")}`
        };
      }
      const existing = ctx.db.logicalModel.get(name);
      const strategyRaw = input?.routing_strategy ?? existing?.strategy ?? "random";
      const { strategy, fellBack } = normalizeStrategy(strategyRaw);
      if (fellBack && String(strategyRaw ?? "").trim() !== "") {
        return { ok: false, message: `调度策略不合法：${String(strategyRaw)}` };
      }
      const membersJson = JSON.stringify(members);
      const dnGiven = input && Object.prototype.hasOwnProperty.call(input, "display_name");
      const dn = dnGiven ? String(input.display_name ?? "").trim() || null : void 0;
      if (existing) {
        ctx.db.logicalModel.update({ name, strategy, members: membersJson, display_name: dn });
      } else {
        ctx.db.logicalModel.insert({
          name,
          strategy,
          members: membersJson,
          ...dn ? { display_name: dn } : {}
        });
      }
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      ctx.syncRegistry();
      return {
        ok: true,
        message: members.length > 0 ? `已保存 ${name}(${members.length} 档,顺序即优先级)` : `已保存 ${name}(还没有档位 —— 保存后可以继续加档)`,
        changed: [name]
      };
    },
    async removeLogicalModel(name) {
      const modelName = String(name ?? "").trim();
      if (!ctx.db.logicalModel.get(modelName)) {
        return { ok: false, message: `逻辑模型 ${modelName} 不存在` };
      }
      ctx.db.logicalModel.delete(modelName);
      ctx.scheduler.invalidate();
      ctx.syncRegistry();
      return { ok: true, message: `已删除逻辑模型 ${modelName}`, changed: [modelName] };
    },
    async getDeployments() {
      const nowS = wallNow();
      const lastDay = deps.lastStatsDay();
      const out = [];
      const models = [...deps.realModelMap().values()].sort(
        (a, b) => a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : a.model < b.model ? -1 : a.model > b.model ? 1 : 0
      );
      for (const mv of models) {
        const modelId = `${mv.provider}/${mv.model}`;
        const logicals = logicalGroupsContaining(mv.provider, mv.model);
        const withKey = await deps.accountsWithKey(mv.provider);
        const usableCount = withKey.filter((a) => a.hasKey).length;
        const stats = modelDayStats(mv.provider, mv.model);
        const endpointCount = ctx.registry.listAccounts(mv.provider).length;
        let inCd = false;
        let remaining = null;
        const keyedAccounts = withKey.filter((a) => a.hasKey);
        if (keyedAccounts.length > 0) {
          let coolingCount = 0;
          for (const account of keyedAccounts) {
            const depId = endpointIdOf(mv.provider, mv.model, account.username);
            const rec = ctx.health.get(depId);
            if (rec.cooldownUntil > 0 && rec.cooldownUntil > nowS) {
              coolingCount += 1;
              const left = Math.max(0, Math.round((rec.cooldownUntil - nowS) * 10) / 10);
              if (remaining === null || left > remaining) remaining = left;
            }
          }
          inCd = coolingCount > 0 && coolingCount === keyedAccounts.length;
        }
        const listed = !mv.hidden;
        const live = endpointCount > 0 && !inCd;
        out.push({
          deployment_id: modelId,
          real_model_id: modelId,
          provider: mv.provider,
          // 只给一个展示标签(provider 名),账号明细在
          // endpoint_count / usable_endpoint_count 里,不在行上摊开。
          account: mv.provider,
          model: mv.model,
          listed,
          hidden: mv.hidden,
          direct_exposed: listed,
          group_exposed: logicals.length > 0,
          exposed: listed || logicals.length > 0,
          direct_live: live,
          group_live: logicals.length > 0 && live,
          live,
          endpoint_count: endpointCount,
          usable_endpoint_count: usableCount,
          logical_models: logicals,
          supports_vision: mv.supportsVision,
          supported_reasoning_efforts: mv.supportedReasoningEfforts,
          supported_reasoning_efforts_raw: mv.supportedReasoningEffortsRaw,
          reasoning_allows_off: mv.reasoningAllowsOff,
          in_cooldown: inCd,
          cooldown_remaining_s: remaining,
          requests: stats.requests,
          errors: stats.errors,
          total_tokens: stats.total,
          prompt_tokens: stats.prompt,
          completion_tokens: stats.completion,
          cached_tokens: stats.cached,
          cache_hit_rate: stats.rate,
          avg_ttft_ms: stats.avg_ttft,
          avg_tps: stats.avg_tps,
          latency_day: stats.latency_day,
          concurrency: mv.concurrency
        });
      }
      out.sort((a, b) => a.provider < b.provider ? -1 : a.provider > b.provider ? 1 : a.model < b.model ? -1 : a.model > b.model ? 1 : a.account < b.account ? -1 : 1);
      return {
        deployments: out,
        count: out.length,
        note: "一行 = 一个真实模型(端点 = 真实模型 × 该供应商名下的凭据行,自动推导);勾选只决定是否纳入模型列表,取消后仍可被调用"
      };
    },
    async setDeploymentExposure(deploymentId, kind, exposed, concurrency) {
      const changed = [];
      const modelId = String(deploymentId ?? "").split("@")[0] ?? "";
      const slash = modelId.indexOf("/");
      if (slash > 0) {
        const provider = modelId.slice(0, slash);
        const model = modelId.slice(slash + 1);
        if (ctx.db.realModel.get(provider, model) !== void 0) {
          ctx.db.realModel.update({ provider, model, hidden: exposed ? 0 : 1 });
          changed.push(`${modelId}::hidden=${exposed ? 0 : 1}`);
        }
      }
      const key = `${String(deploymentId ?? "")}::${String(kind ?? "all")}`;
      if (changed.length === 0) {
        exposureOverlay.set(key, Boolean(exposed));
        changed.push(key);
      }
      if (concurrency != null && Number.isFinite(concurrency)) {
        const capped = Math.min(1 << 20, Math.max(1, Math.trunc(concurrency)));
        const slash2 = modelId.indexOf("/");
        if (slash2 > 0) {
          const provider = modelId.slice(0, slash2);
          const model = modelId.slice(slash2 + 1);
          if (ctx.db.realModel.get(provider, model) !== void 0) {
            ctx.db.realModel.update({ provider, model, concurrency: capped });
            changed.push(`${modelId}::concurrency=${capped}`);
          }
        }
      }
      ctx.syncRegistry();
      return {
        ok: true,
        message: changed.length > 0 ? `已保存(${changed.join("; ")})` : "已记录",
        changed
      };
    },
    /**
     * 「思考强度选择器」落库入口 —— 把真实模型的思考能力写进
     * `real_model.supported_reasoning_efforts` / `reasoning_allows_off`。
     *
     * 三态语义与读侧({@link parseReasoningEfforts})一一对应:
     * - `efforts === null` → NULL(未设置:网关不发送该字段,DSH 里不出现档位);
     * - `efforts === []`   → `"[]"`(明说不支持思考,一律不发);
     * - 非空 → **上游原文**档位表(去重、按阶梯升序;`off` 由 `allowsOff` 单独表达)。
     *
     * 写完之后 `/v1/models`、DSH adapter 声明的 `reasoning.efforts`、网关的
     * 钳制算法读的是**同一份表** —— 不存在第二处真源,也不需要重启。
     */
    async setDeploymentReasoning(deploymentId, efforts, allowsOff) {
      const modelId = String(deploymentId ?? "").split("@")[0] ?? "";
      const slash = modelId.indexOf("/");
      if (slash <= 0) return { ok: false, message: `无法解析部署 id:${deploymentId}`, changed: [] };
      const provider = modelId.slice(0, slash);
      const model = modelId.slice(slash + 1);
      if (ctx.db.realModel.get(provider, model) === void 0) {
        return { ok: false, message: `真实模型不存在:${modelId}`, changed: [] };
      }
      const normalized = efforts === null ? null : orderRawLevels((Array.isArray(efforts) ? efforts : []).map((x) => String(x ?? "")));
      const allow = allowsOff === null || allowsOff === void 0 ? null : Boolean(allowsOff);
      ctx.db.realModel.update({
        provider,
        model,
        supported_reasoning_efforts: serializeReasoningEfforts(normalized),
        reasoning_allows_off: allow
      });
      ctx.syncRegistry();
      const allowText = allow === null ? "未设置" : allow ? "可关" : "不可关";
      return {
        ok: true,
        message: normalized === null ? "已清除思考强度(未设置,网关不拦不发)" : normalized.length === 0 ? "已标记为不支持思考(网关一律不发)" : `思考强度已保存:${normalized.join("/")}(${allowText})`,
        changed: [
          `${modelId}::supported_reasoning_efforts=${JSON.stringify(normalized)}`,
          `${modelId}::reasoning_allows_off=${allow === null ? "null" : allow ? "1" : "0"}`
        ]
      };
    },
    /**
     * 「尝试从上游获取」思考强度档位(2026-11-03 用户定案)。
     *
     * 背景:思考档位是**上游的能力事实**,不是用户偏好。手工填「low/high/max」
     * 那套预设既容易填错,又跟不上上游新增的档位 —— 所以 UI 上只留两个选项:
     * 「默认(数据库 null)」= 不管它,交给上游;「尝试从上游获取」= 现在去问上游一句。
     *
     * 落库口径与 {@link setDeploymentReasoning} 完全一致:
     * - 上游给了档位表 → 写规范阶梯子集(`reasoning_allows_off` 单独存);
     * - 上游明说不支持思考 → 写 `"[]"`;
     * - 上游没给 / 目录里没有这个模型 → 写 NULL(网关不拦也不发)。
     *
     * ⚠️ 探测是**只读**动作:绝不因此建 provider 行、绝不改已登记行的其它声明字段
     * (与渠道页「获取可用模型」同一口径)。
     */
    async fetchDeploymentReasoning(deploymentId) {
      const modelId = String(deploymentId ?? "").split("@")[0] ?? "";
      const slash = modelId.indexOf("/");
      if (slash <= 0) return { ok: false, message: `无法解析部署 id:${deploymentId}`, changed: [] };
      const provider = modelId.slice(0, slash);
      const model = modelId.slice(slash + 1);
      if (ctx.db.realModel.get(provider, model) === void 0) {
        return { ok: false, message: `真实模型不存在:${modelId}`, changed: [] };
      }
      let entries;
      try {
        entries = await fetchUpstreamCatalog(provider);
      } catch (err) {
        const why = err instanceof Error ? err.message : String(err);
        return { ok: false, message: `拉上游目录失败:${why}`, changed: [] };
      }
      const hit = entries.find((e) => e.id === model);
      const efforts = hit?.reasoning_efforts ?? null;
      const allowsOff = hit?.reasoning_allows_off ?? null;
      const stored = efforts === null ? null : efforts.map((x) => String(x ?? "")).filter((x) => x !== "");
      ctx.db.realModel.update({
        provider,
        model,
        supported_reasoning_efforts: serializeReasoningEfforts(stored),
        reasoning_allows_off: allowsOff === null || allowsOff === void 0 ? null : Boolean(allowsOff)
      });
      ctx.syncRegistry();
      const where = hit ? `上游目录里有 ${model}` : `上游目录里没有 ${model}`;
      const allowText = allowsOff === null ? "未设置" : allowsOff ? "可关" : "不可关";
      const message = stored === null ? `${where},但上游没给思考档位 → 已存 NULL(网关不发送该字段)` : stored.length === 0 ? `${where},上游明说不支持思考 → 已存 [](网关一律不发)` : `${where},档位 ${stored.join("/")}(${allowText})→ 已落库`;
      return {
        ok: true,
        message,
        changed: [
          `${modelId}::supported_reasoning_efforts=${JSON.stringify(stored)}`,
          `${modelId}::reasoning_allows_off=${allowsOff === null ? "null" : allowsOff ? "1" : "0"}`
        ]
      };
    },
    async getModelProviders() {
      const provIds = /* @__PURE__ */ new Set();
      for (const p of ctx.registry.listProviders()) {
        if (COMPATIBLE_ENDPOINT_PROTOCOLS.has(p.protocol)) provIds.add(p.id);
      }
      for (const row of ctx.db.provider.list()) {
        if (COMPATIBLE_ENDPOINT_PROTOCOLS.has(row.protocol)) provIds.add(row.id);
      }
      const out = [];
      for (const id of [...provIds].sort()) {
        const pdef = ctx.registry.getProvider(id);
        const drow = ctx.db.provider.get(id);
        const withKey = await deps.accountsWithKey(id);
        const accountsCount = withKey.length;
        const usableCount = withKey.filter((a) => a.hasKey).length;
        const rmap = realModelMapOf(ctx.registry, ctx.db, id, ctx.isChannelEnabled);
        const models = [...rmap.values()].sort((a, b) => a.model < b.model ? -1 : a.model > b.model ? 1 : 0).map((mv) => ({
          id: `${id}/${mv.model}`,
          name: mv.name ?? mv.model,
          exposed: true,
          // 在表里 ⇒ 一律勾着
          hidden: mv.hidden,
          listed: true,
          available: true,
          vision: mv.supportsVision,
          context_window: mv.maxInputTokens,
          max_output: mv.maxOutputTokens,
          rate: null,
          registered: true,
          callable: true,
          origin: "router",
          endpoints: accountsCount,
          usable_endpoints: usableCount,
          default_vision: null,
          default_context: null,
          default_output: null,
          supported_reasoning_efforts: mv.supportedReasoningEfforts,
          reasoning_allows_off: mv.reasoningAllowsOff
        }));
        const registeredIds = models.filter((m) => m.registered).map((m) => m.id).sort();
        const listedIds = models.filter((m) => m.registered && m.hidden === false).map((m) => m.id).sort();
        out.push({
          id,
          base_url: pdef?.baseUrl ?? drow?.base_url ?? null,
          protocol: pdef?.protocol ?? drow?.protocol ?? "openai",
          credential_provider: id,
          // 凭据已入库(credential 表)—— 不再暴露文件路径。
          credential_file: null,
          env_prefix: pdef?.envPrefix ?? drow?.env_prefix ?? `ONE_${id.toUpperCase()}`,
          accounts_count: accountsCount,
          accounts_with_key: usableCount,
          // ⚠️ **不 filter** 掉 null:指纹数组与账号一一对应,过滤后下标错位。
          key_fingerprints: withKey.map((a) => a.keyFp),
          has_plaintext_keys: false,
          models,
          deployed_models: registeredIds,
          exposed: listedIds,
          listed: listedIds,
          is_channel: false
        });
      }
      return out;
    },
    /**
     * 新增/更新一个兼容供应商 —— 对齐既有的 upsert 语义。
     *
     * ⚠️ **`envPrefix` 与 `keys` 必须能写**:以前的签名只有
     * `(id, baseUrl, protocol)`,于是
     * - `env_prefix` 永远落到 `ONE_<ID>` 的默认值(用户改成别的值存不住);
     * - 页面上「密钥」输入框填的新 key **被静默丢弃**(`saveCard` 拿不到通道),
     *   用户以为保存成功了,实际一个字节都没动。
     *
     * 凭据池语义(`keys` 数组即**整池**、按位置
     * 对齐座位;**空串座位不删**(留空 = 不改,见下),只删多出来的尾部座位。
     */
    async upsertModelProvider(id, baseUrl, protocol, envPrefix, keys) {
      const pid = String(id ?? "").trim();
      if (!pid) return { ok: false, message: "provider id 不能为空" };
      const proto = String(protocol ?? "").trim() || "openai";
      if (!KNOWN_PROTOCOLS.includes(proto)) {
        return { ok: false, message: `未知协议 ${proto}` };
      }
      const env = String(envPrefix ?? "").trim();
      const existing = ctx.db.provider.get(pid);
      if (existing) {
        ctx.db.provider.update({
          id: pid,
          base_url: baseUrl,
          protocol: proto,
          ...env === "" ? {} : { env_prefix: env }
        });
      } else {
        ctx.db.provider.insert({
          id: pid,
          base_url: baseUrl,
          protocol: proto,
          ...env === "" ? {} : { env_prefix: env }
        });
      }
      const changed = [pid];
      if (Array.isArray(keys)) {
        const current = await ctx.vault.list(pid);
        for (let i = 0; i < keys.length; i += 1) {
          const value = String(keys[i] ?? "").trim();
          if (value === "") continue;
          const username = current[i]?.username ?? `${pid}-${i}`;
          await ctx.vault.put({ provider: pid, username, secret: value });
          changed.push(`${pid}/${username}`);
        }
        for (let i = keys.length; i < current.length; i += 1) {
          await ctx.vault.remove(pid, current[i].username);
          changed.push(`-${pid}/${current[i].username}`);
        }
      }
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      ctx.syncRegistry();
      if (Array.isArray(keys)) {
        try {
          const map = await ctx.vault.secretsFor(pid);
          for (const ref of ctx.registry.listAccounts(pid)) {
            const u = splitRef(ref.credentialRef)[1];
            ctx.secretPresence.set(`${pid}/${u}`, map.has(u));
          }
        } catch {
        }
      }
      return {
        ok: true,
        message: `已写入供应商 ${pid}(${existing ? "更新" : "新增"})`,
        provider: pid,
        changed
      };
    },
    /**
     * 删除一个兼容供应商 —— 对齐 `DELETE /providers/{id}` 的**级联**语义。
     *
     * ⚠️ 以前只删 `provider` 表那一行,`real_model` 行和 vault 里的凭据全部残留 ——
     * 而页面上的确认文案写着「其登记的真实模型与凭据会一并移除」。那是**谎话**:
     * 用户删完再进模型总览,模型还在;凭据也还在库里躺着。
     *
     * 级联顺序:
     * 1. 先把该 provider 的每一个真实模型从所有逻辑模型档链里**连锁摘除**(保序);
     * 2. 删 `real_model` 行;
     * 3. 删 vault 里的凭据行;
     * 4. 删 `provider` 行。
     */
    async removeModelProvider(id) {
      const pid = String(id ?? "").trim();
      if (!ctx.db.provider.get(pid) && ctx.registry.getProvider(pid) === null) {
        return { ok: false, message: `provider ${pid} 不存在` };
      }
      const models = ctx.db.realModel.listByProvider(pid);
      let stripped = 0;
      for (const m of models) stripped += deps.stripMemberFromLogicalModels(`${pid}/${m.model}`);
      for (const m of models) ctx.db.realModel.delete(pid, m.model);
      let creds = 0;
      try {
        for (const c of await ctx.vault.list(pid)) {
          if (await ctx.vault.remove(pid, c.username)) creds += 1;
          ctx.secretPresence.delete(`${pid}/${c.username}`);
        }
      } catch {
      }
      if (ctx.db.provider.get(pid)) ctx.db.provider.delete(pid);
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      ctx.syncRegistry();
      const parts = [`已移除 ${pid}`];
      if (models.length > 0) parts.push(`真实模型 ${models.length} 个`);
      if (stripped > 0) parts.push(`档链连锁摘除 ${stripped} 处`);
      if (creds > 0) parts.push(`凭据 ${creds} 条`);
      if (models.length === 0 && creds === 0) parts.push("(该供应商下没有模型与凭据)");
      return {
        ok: true,
        message: parts.join(","),
        provider: pid,
        changed: [pid]
      };
    },
    async setModelExposure(provider, model, exposed) {
      const pid = String(provider ?? "").trim();
      const mid = String(model ?? "").trim();
      if (!pid || !mid) return { ok: false, message: "provider/model 不能为空" };
      if (!ctx.db.realModel.get(pid, mid)) {
        ctx.db.realModel.set({
          provider: pid,
          model: mid,
          name: null,
          supports_vision: 0,
          max_input_tokens: null,
          max_output_tokens: null,
          hidden: exposed ? 0 : 1,
          // ⚠️ 2026-11-08:并发是**每凭据**的;缺省按供应商查
          // (sensenova=1 / workbuddy=2 / 其余 3),手工登记的新模型别写死 1。
          concurrency: defaultConcurrencyOf(pid),
          // 手工登记的模型没有上游目录可依 → 空 = 不拦(网关不传/照上游的来)。
          supported_reasoning_efforts: null,
          reasoning_allows_off: null
        });
      }
      const mv = deps.modelViewOf(pid, mid);
      if (!mv) return { ok: false, message: `未知模型 ${pid}/${mid}` };
      ctx.db.realModel.update({ provider: pid, model: mid, hidden: exposed ? 0 : 1 });
      ctx.syncRegistry();
      return {
        ok: true,
        message: exposed ? `已暴露 ${pid}/${mid}` : `已隐藏 ${pid}/${mid}`,
        changed: [`${pid}/${mid}`]
      };
    }
  };
  return { methods };
}

// panel/overview.ts
import { existsSync as existsSync7, mkdirSync as mkdirSync2, readFileSync as readFileSync6, readdirSync as readdirSync2, statSync as statSync4, writeFileSync as writeFileSync2 } from "node:fs";
import { join as join9 } from "node:path";

// panel/bot-signin-accounts.ts
function parseSigninLtuids(raw) {
  let list = raw;
  if (typeof raw === "string") {
    try {
      list = JSON.parse(raw);
    } catch {
      return [];
    }
  }
  if (!Array.isArray(list)) return [];
  const out = [];
  const seen = /* @__PURE__ */ new Set();
  for (const item of list) {
    const id = typeof item === "string" ? item.trim() : typeof item === "number" ? String(item) : "";
    if (id === "" || seen.has(id)) continue;
    seen.add(id);
    out.push(id);
  }
  return out;
}
function parseUidLine(line) {
  const m = /^(.*?)-(\d{4,})\s*[：:]\s*(.*)$/u.exec(line.trim());
  if (!m) return null;
  const nick = (m[1] ?? "").trim();
  const uid = (m[2] ?? "").trim();
  const text = (m[3] ?? "").trim();
  if (uid === "") return null;
  return { nick, uid, text };
}
function gamesFromMessage(message) {
  const games = [];
  let nick = null;
  let game = "";
  for (const rawLine of String(message ?? "").split("\n")) {
    const line = rawLine.trim();
    if (line === "") continue;
    const head = /^\*\*(.+?)\*\*$/u.exec(line);
    if (head) {
      game = (head[1] ?? "").trim();
      continue;
    }
    const hit = parseUidLine(line);
    if (!hit || hit.uid === "") continue;
    if (nick === null && hit.nick !== "") nick = hit.nick;
    if (!games.some((g) => g.game === game && g.uid === hit.uid)) {
      games.push({ game, uid: hit.uid });
    }
  }
  return { games, nick };
}
function gamesFromStructured(entry) {
  const raw = entry.games;
  if (!Array.isArray(raw)) return null;
  const games = [];
  let nick = null;
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const rec = item;
    const game = typeof rec.game === "string" ? rec.game.trim() : "";
    const uid = typeof rec.uid === "string" ? rec.uid.trim() : typeof rec.uid === "number" ? String(rec.uid) : "";
    if (uid === "") continue;
    if (rec.status === "unbound") continue;
    if (nick === null && typeof rec.nick === "string" && rec.nick.trim() !== "") nick = rec.nick.trim();
    if (!games.some((g) => g.game === game && g.uid === uid)) games.push({ game, uid });
  }
  return { games, nick };
}
function accountOfResult(entry) {
  const structured = gamesFromStructured(entry);
  if (structured !== null && structured.games.length > 0) return structured;
  const fromText = gamesFromMessage(typeof entry.message === "string" ? entry.message : "");
  if (structured !== null && fromText.nick === null) return { games: [], nick: structured.nick };
  return fromText;
}
function buildSigninAccounts(ltuids, raw) {
  const source = raw && typeof raw === "object" && !Array.isArray(raw) ? raw : null;
  const results = source !== null && Array.isArray(source.results) ? source.results : [];
  const byLtuid = /* @__PURE__ */ new Map();
  for (const item of results) {
    if (!item || typeof item !== "object") continue;
    const entry = item;
    const ltuid = typeof entry.ltuid === "string" ? entry.ltuid.trim() : typeof entry.ltuid === "number" ? String(entry.ltuid) : "";
    if (ltuid === "" || byLtuid.has(ltuid)) continue;
    byLtuid.set(ltuid, accountOfResult(entry));
  }
  const accounts = ltuids.map((ltuid) => {
    const hit = byLtuid.get(ltuid);
    return { ltuid, nick: hit?.nick ?? null, games: hit?.games ?? [] };
  });
  const resultTime = source !== null && typeof source.time === "string" ? source.time : null;
  const resultOk = source !== null && typeof source.ok === "boolean" ? source.ok : null;
  return { ltuids: [...ltuids], accounts, resultTime, resultOk };
}

// panel/signin-candidates.ts
import { existsSync as existsSync4, mkdirSync, readFileSync as readFileSync3, writeFileSync } from "node:fs";
import { join as join5 } from "node:path";
import { DatabaseSync } from "node:sqlite";
var GAME_LABELS = {
  gs: "原神",
  sr: "崩坏星穹铁道",
  zzz: "绝区零",
  bh3: "崩坏3",
  bh2: "崩坏2",
  wd: "未定事件簿"
};
var SEP = "";
function defaultOpenDb(file) {
  return new DatabaseSync(`file:${file.replace(/\\/g, "/")}?mode=ro`, { readOnly: true });
}
function defaultReadQqMap(yunzaiDir) {
  const out = /* @__PURE__ */ new Map();
  const file = join5(yunzaiDir, "config", "config.yaml");
  if (!existsSync4(file)) return out;
  let text;
  try {
    text = readFileSync3(file, "utf8");
  } catch {
    return out;
  }
  let inQqMap = false;
  for (const rawLine of text.split(/\r?\n/u)) {
    const line = rawLine.replace(/\s+#.*$/u, "");
    if (line.trim() === "") continue;
    const top = /^[^\s#][^:]*:/u.exec(line);
    if (top) {
      inQqMap = /^qqMap\s*:/u.test(line.trim());
      continue;
    }
    if (!inQqMap) continue;
    const m = /^\s+["']?([^"':#]+?)["']?\s*:\s*["']?(\d{4,})["']?\s*$/u.exec(line);
    if (m) out.set((m[1] ?? "").trim(), (m[2] ?? "").trim());
  }
  return out;
}
function normalizeLtuid(raw) {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  return /^\d+\.0+$/u.test(text) ? text.split(".")[0] ?? text : text;
}
function parseLtuids(raw) {
  const text = typeof raw === "number" ? String(raw) : typeof raw === "string" ? raw.trim() : "";
  if (text === "") return [];
  let parts;
  if (text.startsWith("[")) {
    try {
      const parsed = JSON.parse(text);
      parts = Array.isArray(parsed) ? parsed.map((v) => String(v).trim()) : [text];
    } catch {
      parts = [text];
    }
  } else {
    parts = text.split(/[,，]/u);
  }
  return [...new Set(parts.map((v) => normalizeLtuid(v)).filter(Boolean))];
}
function parseGameUids(raw) {
  const text = typeof raw === "string" ? raw.trim() : "";
  if (text === "") return [];
  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  const out = [];
  for (const [key, value] of Object.entries(parsed)) {
    const label = GAME_LABELS[key] ?? key;
    const ids = Array.isArray(value) ? value : [];
    for (const item of ids) {
      const uid = typeof item === "number" ? String(item) : typeof item === "string" ? item.trim() : "";
      if (uid !== "" && !out.some((g) => g.game === label && g.uid === uid)) out.push({ game: label, uid });
    }
  }
  return out;
}
function qqOf(id, ltuid, qqMap) {
  for (const [openid, qq] of qqMap) {
    if (qq === ltuid && openid !== "") return openid;
  }
  const prefix = id.split(SEP)[0] ?? "";
  return /^\d{4,}$/u.test(prefix) ? prefix : null;
}
function listSigninCandidates(yunzaiDir, deps = {}) {
  const dbFile = join5(yunzaiDir, "data", "db", "data.db");
  if (!existsSync4(dbFile)) return { accounts: [], error: "未找到 yunzai 账号库（data/db/data.db）" };
  const openDb = deps.openDb ?? defaultOpenDb;
  const qqMap = (deps.readQqMap ?? defaultReadQqMap)(yunzaiDir);
  let db = null;
  try {
    db = openDb(dbFile);
    const users = db.prepare("SELECT id, name, ltuids, games FROM Users").all();
    const mysUsers = db.prepare("SELECT ltuid, uids, ck FROM MysUsers").all();
    const mysByLtuid = /* @__PURE__ */ new Map();
    for (const row of mysUsers) {
      const ltuid = normalizeLtuid(row.ltuid);
      if (ltuid !== "" && !mysByLtuid.has(ltuid)) mysByLtuid.set(ltuid, row);
    }
    const accounts = [];
    const seen = /* @__PURE__ */ new Set();
    for (const user of users) {
      const id = String(user.id ?? "");
      const name = typeof user.name === "string" ? user.name.trim() : "";
      for (const ltuid of parseLtuids(user.ltuids)) {
        if (seen.has(ltuid)) continue;
        seen.add(ltuid);
        const mys = mysByLtuid.get(ltuid);
        accounts.push({
          ltuid,
          qq: qqOf(id, ltuid, qqMap),
          nick: name !== "" ? name : null,
          hasCk: typeof mys?.ck === "string" ? mys.ck.trim() !== "" : mys?.ck != null,
          games: parseGameUids(mys?.uids)
        });
      }
    }
    for (const [ltuid, mys] of mysByLtuid) {
      if (seen.has(ltuid)) continue;
      seen.add(ltuid);
      accounts.push({
        ltuid,
        qq: qqOf("", ltuid, qqMap),
        nick: null,
        hasCk: typeof mys.ck === "string" ? mys.ck.trim() !== "" : mys.ck != null,
        games: parseGameUids(mys.uids)
      });
    }
    return { accounts };
  } catch (err) {
    return { accounts: [], error: `读取候选账号失败：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}
function defaultOpenDbWrite(file) {
  return new DatabaseSync(file);
}
function defaultWriteLtuidsFile(yunzaiDir, ltuids) {
  const file = join5(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
  const dir = join5(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data");
  if (!existsSync4(dir)) mkdirSync(dir, { recursive: true });
  writeFileSync(file, JSON.stringify(ltuids, null, 2), "utf8");
}
function readWhitelistLtuids(file) {
  try {
    const parsed = JSON.parse(readFileSync3(file, "utf8"));
    const arr = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.ltuids) ? parsed.ltuids : [];
    return arr.map((v) => String(v).trim()).filter(Boolean);
  } catch {
    return [];
  }
}
function deleteSigninAccount(yunzaiDir, ltuid, deps = {}) {
  const target = String(ltuid ?? "").trim();
  if (target === "") return { ok: false, message: "ltuid 为空" };
  const dbFile = join5(yunzaiDir, "data", "db", "data.db");
  if (!existsSync4(dbFile)) return { ok: false, message: "未找到 yunzai 账号库（data/db/data.db）" };
  const openDbWrite = deps.openDbWrite ?? defaultOpenDbWrite;
  const writeLtuidsFile = deps.writeLtuidsFile ?? defaultWriteLtuidsFile;
  let db = null;
  try {
    db = openDbWrite(dbFile);
    const rows = db.prepare("SELECT id, ltuids FROM Users").all();
    const touched = [];
    for (const row of rows) {
      const id = String(row.id ?? "");
      const all = parseLtuids(row.ltuids);
      if (!all.includes(target)) continue;
      touched.push({ id, ltuids: all.filter((l) => l !== target).join(",") });
    }
    const mysRows = db.prepare("SELECT ltuid FROM MysUsers").all();
    const rawToDelete = mysRows.map((r) => String(r.ltuid ?? "")).filter((raw) => normalizeLtuid(raw) === target);
    db.exec("BEGIN IMMEDIATE");
    try {
      for (const t of touched) {
        db.prepare("UPDATE Users SET ltuids = ? WHERE id = ?").run(t.ltuids, t.id);
      }
      for (const raw of rawToDelete) {
        db.prepare("DELETE FROM MysUsers WHERE ltuid = ?").run(raw);
      }
      db.exec("COMMIT");
    } catch (err) {
      try {
        db.exec("ROLLBACK");
      } catch {
      }
      throw err;
    }
    const whitelistFile = join5(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
    if (existsSync4(whitelistFile)) {
      const current = readWhitelistLtuids(whitelistFile);
      const next = current.filter((l) => l !== target);
      if (next.length !== current.length) writeLtuidsFile(yunzaiDir, next);
    }
    return { ok: true, message: `已从 Yunzai 库删除账号「${target}」` };
  } catch (err) {
    return { ok: false, message: `删除账号失败：${err instanceof Error ? err.message : String(err)}` };
  } finally {
    try {
      db?.close();
    } catch {
    }
  }
}

// panel/chime-asset.ts
import { existsSync as existsSync5, readFileSync as readFileSync4, statSync } from "node:fs";
import { dirname, join as join6 } from "node:path";
import { homedir as homedir4 } from "node:os";
import { fileURLToPath } from "node:url";
var CHIME_MAX_BYTES = 8 * 1024 * 1024;
var CHIME_AUDIO_CONTENT_TYPES = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac"
};
var defaultDeps = () => ({
  assetsDir: join6(dirname(fileURLToPath(import.meta.url)), "..", "assets", "sounds"),
  readFile: (path) => readFileSync4(path),
  exists: (path) => existsSync5(path),
  isFile: (path) => statSync(path).isFile(),
  home: homedir4()
});
function chimeBuiltinAssetError(file) {
  if (file === "" || file.includes("/") || file.includes("\\") || file.includes("..")) {
    return "内置音名非法";
  }
  return null;
}
function expandHomePath(p, home) {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? join6(home, p.slice(2)) : p;
}
function isChimeAbsolutePath(p) {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p);
}
function chimeMimeOf(file) {
  return CHIME_AUDIO_CONTENT_TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream";
}
function readChimeAsset(arg, deps = defaultDeps()) {
  const d = deps ?? defaultDeps();
  const read = d.readFile ?? defaultDeps().readFile;
  const exists = d.exists ?? defaultDeps().exists;
  const isFile = d.isFile ?? defaultDeps().isFile;
  const home = d.home ?? defaultDeps().home;
  const assetsDir = d.assetsDir ?? defaultDeps().assetsDir;
  const reject = (message) => ({ ok: false, message });
  try {
    if (arg.kind === "builtin") {
      const file = arg.value;
      const traversal = chimeBuiltinAssetError(file);
      if (traversal !== null) return reject(traversal);
      const full2 = join6(assetsDir, file);
      if (!exists(full2) || !isFile(full2)) return reject(`内置音「${file}」不存在`);
      const buf2 = read(full2);
      if (buf2.length > CHIME_MAX_BYTES) return reject(`内置音「${file}」超过 8 MiB`);
      return { ok: true, mime: chimeMimeOf(file), bytes: buf2.length, base64: buf2.toString("base64") };
    }
    const raw = arg.value.trim();
    if (raw === "") return reject("请填写音频文件路径");
    const full = expandHomePath(raw, home);
    if (!isChimeAbsolutePath(full)) return reject("音频路径必须是绝对路径或 ~ 开头");
    if (!exists(full) || !isFile(full)) return reject(`音频文件不存在：${raw}`);
    const buf = read(full);
    if (buf.length > CHIME_MAX_BYTES) return reject(`音频文件超过 8 MiB：${raw}`);
    return { ok: true, mime: chimeMimeOf(full), bytes: buf.length, base64: buf.toString("base64") };
  } catch {
    return reject("读取音频文件失败");
  }
}

// panel/session-title.ts
import { readFileSync as readFileSync5, statSync as statSync2 } from "node:fs";
import { homedir as homedir5 } from "node:os";
import { join as join7 } from "node:path";
var CACHE_MAX = 1024;
var cache2 = /* @__PURE__ */ new Map();
function projCacheDir(env = process.env) {
  const home = String(env.DSH_HOME ?? "").trim() || join7(homedir5(), ".dsh");
  return join7(home, "storages", "session_projcache", "sessions");
}
function titleOfRecord(raw) {
  const record2 = raw?.record;
  const rows = record2?.rows;
  if (!rows) return "";
  const label = stringVal(rows.subagent, "identity", "label");
  if (label !== "") return label;
  const title = stringOf(rows.title);
  if (title !== "") return title;
  const snapTitle = stringVal(rows.titleSnapshot, "title");
  if (snapTitle !== "") return snapTitle;
  const firstText = stringVal(rows.titleInput, "first", "text");
  if (firstText !== "") {
    const line = firstText.split(/\r?\n/).find((l) => l.trim() !== "");
    if (line !== void 0) return line.trim();
  }
  return "";
}
function stringOf(value) {
  if (typeof value === "string") return value.trim();
  const val = value?.val;
  return typeof val === "string" ? val.trim() : "";
}
function stringVal(root, ...path) {
  let v = root;
  for (const key of path) {
    v = valueOf(v);
    if (v === null || typeof v !== "object") return "";
    v = v[key];
  }
  v = valueOf(v);
  return typeof v === "string" ? v.trim() : "";
}
function valueOf(v) {
  if (v !== null && typeof v === "object" && "val" in v) {
    return v.val;
  }
  return v;
}
function sessionTitleOf(sessionId, env = process.env) {
  if (sessionId === "") return "";
  const file = join7(projCacheDir(env), `${sessionId}.json`);
  let mtimeMs;
  try {
    mtimeMs = statSync2(file).mtimeMs;
  } catch {
    cache2.delete(sessionId);
    return "";
  }
  const hit = cache2.get(sessionId);
  if (hit !== void 0 && hit.mtimeMs === mtimeMs) return hit.title;
  let title = "";
  try {
    title = titleOfRecord(JSON.parse(readFileSync5(file, "utf8")));
  } catch {
    title = "";
  }
  if (cache2.size >= CACHE_MAX) cache2.clear();
  cache2.set(sessionId, { mtimeMs, title });
  return title;
}
function sessionTitlesOf(sessionIds, env = process.env) {
  const out = /* @__PURE__ */ new Map();
  for (const id of sessionIds) {
    if (id === null || id === "" || out.has(id)) continue;
    const title = sessionTitleOf(id, env);
    if (title !== "") out.set(id, title);
  }
  return out;
}

// panel/md-font.ts
import { existsSync as existsSync6, readdirSync, statSync as statSync3 } from "node:fs";
import { homedir as homedir6 } from "node:os";
import { join as join8 } from "node:path";
var FONT_FILE_RE = /\.(ttf|otf|ttc)$/i;
var MD_FONT_SETTING_KEYS = ["bot.md.font.regular", "bot.md.font.bold"];
function normalizeFontSettingValue(key, value) {
  if (!MD_FONT_SETTING_KEYS.includes(key)) return value;
  return normalizeFontPath(value);
}
function userFontDirOf(home = homedir6()) {
  return join8(home, ".as-one", "fonts");
}
function normalizeFontPath(raw, home = homedir6()) {
  const text = raw.trim();
  if (text === "") return "";
  return expandHomePath(text, home);
}
function listFontFiles(dir) {
  let names;
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const files = [];
  for (const name of names.filter((n) => !n.startsWith(".") && FONT_FILE_RE.test(n)).sort((a, b) => a.localeCompare(b))) {
    const path = join8(dir, name);
    try {
      const st = statSync3(path);
      if (!st.isFile()) continue;
      files.push({ name, path, size: st.size });
    } catch {
    }
  }
  return files;
}
function inspectFontPath(raw, home = homedir6()) {
  const text = raw.trim();
  const path = normalizeFontPath(text, home);
  if (path === "") return { raw: text, path: "", configured: false, exists: false, size: 0 };
  try {
    const st = statSync3(path);
    if (!st.isFile()) return { raw: text, path, configured: true, exists: false, size: 0 };
    return { raw: text, path, configured: true, exists: true, size: st.size };
  } catch {
    return { raw: text, path, configured: true, exists: false, size: 0 };
  }
}
function mdFontStatus(regular, bold, dir = userFontDirOf()) {
  return {
    userFontDir: dir,
    dirExists: existsSync6(dir),
    candidates: listFontFiles(dir),
    regular: inspectFontPath(regular),
    bold: inspectFontPath(bold)
  };
}

// panel/image-engine.ts
var UNAVAILABLE_REASON = "宿主未提供 jimp";
var IMAGE_ENGINE_PROBE_TIMEOUT_MS = 1500;
var cached = null;
var resolved = null;
function jimpAvailable(mod) {
  if (mod === null || typeof mod !== "object") return false;
  const ns = mod;
  if (typeof ns["default"] === "function") return true;
  return typeof ns["Jimp"] === "function";
}
async function probeImageEngine(options) {
  const timeoutMs = options?.timeoutMs ?? IMAGE_ENGINE_PROBE_TIMEOUT_MS;
  const load = options?.load ?? (async () => {
    const specifier = "jimp";
    return await import(
      /* @vite-ignore */
      specifier
    );
  });
  let timer;
  try {
    const mod = await Promise.race([
      load(),
      new Promise((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`探测超时（${timeoutMs}ms）`)), timeoutMs);
      })
    ]);
    if (!jimpAvailable(mod)) {
      return { available: false, engine: null, error: `${UNAVAILABLE_REASON}（模块已加载但 API 不匹配）` };
    }
    return { available: true, engine: "jimp", error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { available: false, engine: null, error: message === "" ? UNAVAILABLE_REASON : message };
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}
function imageEngineStatus() {
  if (cached === null) {
    cached = probeImageEngine().then((status) => {
      resolved = status;
      return status;
    });
  }
  return cached;
}
function warmImageEngineStatus() {
  void imageEngineStatus().catch(() => void 0);
}
async function settleImageEngineStatus(budgetMs = 300, probe) {
  const ready = resolved;
  if (probe === void 0 && ready !== null) return ready;
  const pending = probe === void 0 ? imageEngineStatus() : probe();
  let timer;
  try {
    return await Promise.race([
      pending,
      new Promise((resolve2) => {
        timer = setTimeout(() => resolve2(null), budgetMs);
      })
    ]);
  } finally {
    if (timer !== void 0) clearTimeout(timer);
  }
}

// panel/overview.ts
var DEFAULT_YUNZAI_DIR_FOR_PANEL = "D:\\projects\\bot\\yunzai-qqbot\\app";
function readSigninLtuidsFromFile(yunzaiDir) {
  const file = join9(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
  try {
    const parsed = JSON.parse(readFileSync6(file, "utf8"));
    const arr = Array.isArray(parsed) ? parsed : parsed && Array.isArray(parsed.ltuids) ? parsed.ltuids : [];
    const ltuids = arr.map((v) => String(v).trim()).filter(Boolean);
    return ltuids.length > 0 ? ltuids : null;
  } catch {
    return null;
  }
}
function createOverviewDomain(ctx, deps) {
  warmImageEngineStatus();
  const identityOf = (kind, openid) => {
    const row = ctx.db.botIdentity.get(kind, openid);
    return { nickname: row?.nickname ?? null, label: targetLabelOf(row) };
  };
  const enrichBotIdentities = (values) => {
    const ownerOpenid = values["bot.owner.openid"]?.trim();
    const identities = {};
    if (ownerOpenid) identities.owner = identityOf("private", ownerOpenid);
    const rawTargets = values["bot.notify.targets"];
    if (rawTargets) {
      let targets = [];
      try {
        const parsed = JSON.parse(rawTargets);
        if (Array.isArray(parsed)) targets = parsed;
      } catch {
        targets = [];
      }
      const rows = targets.filter((t) => t.kind === "private" && typeof t.id === "string" && t.id !== "").map((t) => {
        const openid = t.id;
        return { openid, ...identityOf("private", openid) };
      });
      if (rows.length > 0) identities.notifyTargets = rows;
    }
    return identities;
  };
  const gatewayReady = () => ctx.gatewayState.error === null && ctx.gatewayState.gateway !== null;
  const gatewayReason = () => ctx.gatewayState.error ?? (ctx.gatewayState.gateway === null ? "网关未启动" : null);
  const isLogicalModelName = (name) => ctx.db.logicalModel.get(name) !== void 0;
  const providers = async () => {
    const configured = ctx.registry.listProviders();
    const knownIds = Array.from(/* @__PURE__ */ new Set([
      ...configured.map((p) => p.id),
      ...getAllConnectors().map((c) => c.vendorId),
      ...KNOWN_PROTOCOLS
    ]));
    const out = [];
    for (const id of knownIds) {
      const pdef = ctx.registry.getProvider(id);
      let live = null;
      try {
        live = new Set((await ctx.vault.list(id)).map((c) => c.username));
      } catch {
        live = null;
      }
      const accounts = ctx.registry.listAccounts(id).filter(
        (a) => live === null || live.has(splitRef(a.credentialRef)[1])
      );
      const envPrefix = pdef?.envPrefix ?? `ONE_${id.toUpperCase()}`;
      const accountInfos = await Promise.all(
        accounts.map(async (account, index) => {
          const [provider, username] = splitRef(account.credentialRef);
          const summary = await ctx.vault.describe(provider, username);
          return {
            index,
            env_var: `${envPrefix}_KEY${accounts.length > 1 ? `_${index + 1}` : ""}`,
            has_key: summary !== null,
            key_fp: summary?.key ?? null,
            label: account.credentialRef,
            source: "credential 表",
            enabled: ctx.accountOverlay.get(account.credentialRef) ?? account.enabled
          };
        })
      );
      const kind = KIND_BY_PROTOCOL[id] ?? (pdef ? KIND_BY_PROTOCOL[pdef.protocol] ?? "channel" : "channel");
      const isChannel = kind === "channel";
      out.push({
        provider: id,
        env_prefix: envPrefix,
        kind,
        base_url: pdef?.baseUrl ?? null,
        model_count: ctx.registry.listRealModels(id).length,
        exists: pdef !== void 0,
        readable: true,
        error: null,
        count: accounts.length,
        accounts: accountInfos,
        login: isChannel ? {
          logged_in: accountInfos.some((a) => a.has_key),
          reason: accountInfos.some((a) => a.has_key) ? null : "未配置密钥"
        } : null
      });
    }
    return out;
  };
  const recentLimit = () => {
    const raw = ctx.db.setting.get("ui.recent_limit")?.v ?? "50";
    const n = Number(raw);
    return Number.isFinite(n) ? Math.min(500, Math.max(1, Math.trunc(n))) : 50;
  };
  const toRecentRequests = (limit) => {
    const rows = ctx.ledger.recentRows(limit).map((r) => {
      const tps = computeTps({
        completionTokens: r.completionTokens,
        latencyMs: r.latencyMs,
        ttftMs: r.ttftMs
      });
      return {
        seq: r.lease.seq,
        conv: String(r.lease.convNo),
        // ⚠️ lease 里本来就有 sessionId（`inflight-ledger.ts` 的 InflightLease），
        // 以前这里没往外带，于是面板只知道 `conv`（启动后自增的 #1/#2，重启归零），
        // 既没法按会话分组，也没法查会话标题（2026-12-11）。
        // 空串 = 客户端没给 session（直连/探针），对外统一按 null。
        session_id: r.lease.sessionId === "" ? null : r.lease.sessionId,
        real_model_id: r.lease.realModelId,
        logical_model: r.lease.logicalModel || null,
        endpoint_id: r.lease.endpointId,
        stream: r.lease.stream,
        ok: r.ok,
        status: r.status ?? null,
        error: r.error ?? null,
        latency_ms: r.latencyMs ?? null,
        ttft_ms: r.ttftMs ?? null,
        // 三段计时（任务卡 O）：缺失/非流式按 null，面板「首字」列读 first_byte_ms。
        first_byte_ms: r.firstByteMs ?? null,
        first_content_ms: r.firstContentMs ?? null,
        first_reasoning_ms: r.firstReasoningMs ?? null,
        // 派单延迟（任务卡 Q）：进网关→真正发出；非流式/老数据 null。
        dispatch_ms: r.dispatchMs ?? null,
        // 请求来源五字段(2026-12-10):老数据/非 bill 请求按 null 显示。
        origin: r.origin ?? null,
        purpose: r.purpose ?? null,
        agent: r.agent ?? null,
        conversation: r.conversation ?? null,
        purpose_source: r.purposeSource ?? null,
        prompt_tokens: r.promptTokens ?? null,
        completion_tokens: r.completionTokens ?? null,
        cached_tokens: r.cachedTokens ?? null,
        tps,
        finished_s_ago: Math.round((monotonic() - r.finishedAt) * 10) / 10,
        // 连续相同失败的折叠次数（2026-12-16「相同错误不连续记」）。
        // 后端的 folded 行已经把 lease/finishedAt 换成最后一次，所以 seq 与
        // finished_s_ago 天然是「最后一次」的语义。
        repeat_count: r.repeatCount ?? 1,
        // 会话标题(2026-12-11 用户定案「会话列尝试识别会话标题」):
        // 数据源是 DSH 投影缓存 `record.rows.title`(见 `session-title.ts`),
        // 拿不到就是 null —— 前端退化成 session_id 短名,绝不因此少一行。
        session_title: null
      };
    });
    const titles = sessionTitlesOf(rows.map((r) => r.session_id));
    for (const row of rows) {
      if (row.session_id !== null) row.session_title = titles.get(row.session_id) ?? null;
    }
    return rows;
  };
  const usageWindow = (range, sortedDays) => {
    const beijingToday = beijingDayKey(wallNow());
    if (range === "today") return { from: beijingToday, to: beijingToday };
    if (range === "yesterday") {
      const y = dayAdd(beijingToday, -1);
      return { from: y, to: y };
    }
    const to = sortedDays.length > 0 ? sortedDays[sortedDays.length - 1] : todayLocal();
    const first = sortedDays.length > 0 ? sortedDays[0] : null;
    switch (range) {
      case "7":
        return { from: clampDay(dayAdd(to, -6), first), to };
      case "30":
        return { from: clampDay(dayAdd(to, -29), first), to };
      case "90":
        return { from: clampDay(dayAdd(to, -89), first), to };
      case "365":
        return { from: clampDay(dayAdd(to, -364), first), to };
      default: {
        if (sortedDays.length === 0) return { from: null, to: null };
        return { from: sortedDays[0], to: sortedDays[sortedDays.length - 1] };
      }
    }
  };
  function validateCooldownOverrides(parsed) {
    const KEY = "scheduler.cooldown_overrides";
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
      return `${KEY} 应为对象 {"<provider>": 分钟或时刻},收到 ${Array.isArray(parsed) ? "array" : typeof parsed}`;
    }
    for (const [pid, value] of Object.entries(parsed)) {
      if (pid.trim() === "") return `${KEY} 有空 provider 名`;
      if (typeof value === "number") {
        if (!Number.isFinite(value) || value <= 0) {
          return `${KEY}.${pid} 必须是正数(分钟),收到 ${JSON.stringify(value)}`;
        }
        continue;
      }
      if (typeof value === "string") {
        const text = value.trim();
        if (text === "") {
          return `${KEY}.${pid} 时间点形态必须是非空字符串(如 "08:00" 或 "utc 05:30"),收到空字符串`;
        }
        let body = text;
        const prefixed = /^(beijing|utc)\s+(\S.*)$/i.exec(text);
        if (prefixed !== null) body = prefixed[2];
        const m = /^(\d{1,2}):(\d{2})$/.exec(body.trim());
        if (m === null) {
          return `${KEY}.${pid} 必须是正数分钟(如 15)或时刻 "HH:MM"(如 "08:00" / "utc 05:30"),收到 ${JSON.stringify(value)}`;
        }
        const hour = Number(m[1]);
        const minute = Number(m[2]);
        if (hour < 0 || hour > 23 || minute < 0 || minute > 59) {
          return `${KEY}.${pid} 时刻超出范围(必须 00:00–23:59),收到 ${JSON.stringify(value)}`;
        }
        continue;
      }
      return `${KEY}.${pid} 必须是正数分钟(如 15)或时刻 "HH:MM"(如 "08:00" / "utc 05:30"),收到 ${JSON.stringify(value)}`;
    }
    return null;
  }
  function validateWindowProfiles(parsed) {
    const KEY = "scheduler.window_profiles";
    if (!Array.isArray(parsed)) {
      return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
    }
    const seen = /* @__PURE__ */ new Set();
    const HHMM = /^([01]\d|2[0-3]):[0-5]\d$/;
    for (let i = 0; i < parsed.length; i += 1) {
      const n = i + 1;
      const item = parsed[i];
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return `${KEY} 第 ${n} 项应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
      }
      const p = item;
      const id = p["id"];
      if (typeof id !== "string" || id.trim() === "") {
        return `${KEY} 第 ${n} 项:id 必填且为非空字符串,收到 ${JSON.stringify(id)}`;
      }
      if (seen.has(id.trim())) return `${KEY} 第 ${n} 项:id ${JSON.stringify(id)} 重复`;
      seen.add(id.trim());
      const tag = `${KEY} 第 ${n} 项(id=${JSON.stringify(id)})`;
      const name = p["name"];
      if (name !== void 0 && name !== null && typeof name !== "string") {
        return `${tag}:name 必须是字符串`;
      }
      const segs = p["segments"];
      const rawSegs = segs !== void 0 && segs !== null ? segs : [{ weekdays: p["weekdays"], times: p["times"] }];
      if (!Array.isArray(rawSegs)) {
        return `${tag}:segments 必须是数组`;
      }
      for (let si = 0; si < rawSegs.length; si += 1) {
        const seg = rawSegs[si];
        const stag = `${tag} 第 ${si + 1} 段`;
        if (seg === null || typeof seg !== "object" || Array.isArray(seg)) {
          return `${stag}:必须是对象 {weekdays?, times?}`;
        }
        const s = seg;
        const weekdays = s["weekdays"];
        if (weekdays !== void 0 && weekdays !== null) {
          const ok = Array.isArray(weekdays) && weekdays.length > 0 && weekdays.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7);
          if (!ok) return `${stag}:weekdays 必须是 1..7 的整数列表,收到 ${JSON.stringify(weekdays)}`;
        }
        const times = s["times"];
        if (times !== void 0 && times !== null) {
          const okShape = Array.isArray(times) && times.every((x) => Array.isArray(x) && x.length === 2);
          if (!okShape) {
            return `${stag}:times 必须是 [["HH:MM","HH:MM"], ...] 形状,收到 ${JSON.stringify(times)}`;
          }
          for (const span of times) {
            if (typeof span[0] !== "string" || typeof span[1] !== "string" || !HHMM.test(span[0]) || !HHMM.test(span[1])) {
              return `${stag}:times 里的时段必须是 HH:MM 格式,收到 ${JSON.stringify(span)}`;
            }
            if (span[0] === span[1]) return `${stag}:时段 ${span[0]} 起止相同(空区间,永不命中)`;
          }
        }
      }
    }
    return null;
  }
  function validateProviderRetryPolicies(parsed) {
    const KEY = "retry.provider_policies";
    if (!Array.isArray(parsed)) {
      return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
    }
    for (let i = 0; i < parsed.length; i += 1) {
      const n = i + 1;
      const item = parsed[i];
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return `${KEY} 第 ${n} 项应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
      }
      const p = item;
      const provider = p["provider"];
      if (typeof provider !== "string" || provider.trim() === "") {
        return `${KEY} 第 ${n} 项:provider 必填且为非空字符串(或 "*" 兜底),收到 ${JSON.stringify(provider)}`;
      }
      const tag = `${KEY} 第 ${n} 项(provider=${JSON.stringify(provider)})`;
      const model = p["model"];
      if (model !== void 0 && model !== null && (typeof model !== "string" || model.trim() === "")) {
        return `${tag}:model 必须是非空字符串(glob,如 "glm-*"),收到 ${JSON.stringify(model)}`;
      }
      const maxRetries = p["maxRetries"];
      if (maxRetries !== void 0 && maxRetries !== null && (typeof maxRetries !== "number" || !Number.isInteger(maxRetries) || maxRetries < 0)) {
        return `${tag}:maxRetries 必须是非负整数,收到 ${JSON.stringify(maxRetries)}`;
      }
      const codes = p["retryableCodes"];
      if (codes !== void 0 && codes !== null) {
        const ok = Array.isArray(codes) && codes.length > 0 && codes.every((c) => typeof c === "string" && c.trim() !== "");
        if (!ok) {
          return `${tag}:retryableCodes 必须是非空字符串数组(如 ["rate_limit"]),收到 ${JSON.stringify(codes)}`;
        }
      }
      const backoff = p["backoff"];
      if (backoff !== void 0 && backoff !== null) {
        if (backoff === null || typeof backoff !== "object" || Array.isArray(backoff)) {
          return `${tag}:backoff 必须是对象 {initialDelayMs?, maxDelayMs?, jitterRatio?}`;
        }
        const b = backoff;
        for (const field of ["initialDelayMs", "maxDelayMs", "jitterRatio"]) {
          const v = b[field];
          if (v === void 0 || v === null) continue;
          const positive = field !== "jitterRatio";
          const ok = typeof v === "number" && Number.isFinite(v) && (positive ? v > 0 : v >= 0 && v <= 1);
          if (!ok) {
            return `${tag}:backoff.${field} 必须是 ${positive ? "正数(毫秒)" : "0..1 之间的数"},收到 ${JSON.stringify(v)}`;
          }
        }
      }
      const rules = p["rules"];
      if (rules === void 0 || rules === null) continue;
      if (!Array.isArray(rules)) {
        return `${tag}:rules 必须是数组,收到 ${typeof rules}`;
      }
      for (let ri = 0; ri < rules.length; ri += 1) {
        const rule = rules[ri];
        const rtag = `${tag} 第 ${ri + 1} 条规则`;
        if (rule === null || typeof rule !== "object" || Array.isArray(rule)) {
          return `${rtag} 应为对象 {match, action},收到 ${Array.isArray(rule) ? "array" : typeof rule}`;
        }
        const r = rule;
        const match = r["match"];
        if (match === void 0 || match === null || typeof match !== "object" || Array.isArray(match)) {
          return `${rtag}:match 必填且为对象 —— 缺了 match 的规则会被引擎整条丢弃(静默死规则)`;
        }
        const m = match;
        const matchKeys = Object.keys(m).filter((k) => m[k] !== void 0 && m[k] !== null);
        const kind = m["kind"];
        if (kind !== void 0 && kind !== null && (typeof kind !== "string" || kind.trim() === "")) {
          return `${rtag}:match.kind 必须是非空字符串(如 rate_limit),收到 ${JSON.stringify(kind)}`;
        }
        const status = m["status"];
        if (status !== void 0 && status !== null && (typeof status !== "number" || !Number.isInteger(status))) {
          return `${rtag}:match.status 必须是整数(如 429),收到 ${JSON.stringify(status)}`;
        }
        const code = m["code"];
        if (code !== void 0 && code !== null && (typeof code !== "string" || code.trim() === "")) {
          return `${rtag}:match.code 必须是非空字符串(如 6004 / TM.00001050),收到 ${JSON.stringify(code)}`;
        }
        const message = m["message"];
        if (message !== void 0 && message !== null) {
          if (typeof message !== "string" || message === "") {
            return `${rtag}:match.message 必须是非空字符串(正则)`;
          }
          const check = compileMessageRegex(message);
          if (!check.ok) return `${rtag}:match.message ${check.reason}`;
        }
        const action = r["action"];
        if (action === void 0 || action === null || typeof action !== "object" || Array.isArray(action)) {
          return `${rtag}:action 必填且为对象 —— 缺了 action 的规则会被引擎整条丢弃(静默死规则)`;
        }
        const a = action;
        for (const field of [
          "retry",
          "cooldownFromMessage",
          "stripReasoningEffort",
          "refreshCredential",
          "banAccount"
        ]) {
          const v = a[field];
          if (v !== void 0 && v !== null && typeof v !== "boolean") {
            return `${rtag}:action.${field} 必须是布尔值,收到 ${JSON.stringify(v)}`;
          }
        }
        const cooldown = a["cooldown"];
        if (cooldown !== void 0 && cooldown !== null) {
          const choice = cooldown === "none" || cooldown === "short" || cooldown === "long" || typeof cooldown === "number" && Number.isFinite(cooldown) && cooldown >= 0;
          const timePoint = typeof cooldown === "string" && (() => {
            const parsed2 = parseCooldownOverride(cooldown);
            return parsed2 !== null && typeof parsed2 !== "number";
          })();
          if (!choice && !timePoint) {
            return `${rtag}:action.cooldown 必须是 "none" / "short" / "long" / 非负秒数 / 时间点("HH:MM" 或 "utc HH:MM"),收到 ${JSON.stringify(cooldown)}`;
          }
        }
      }
    }
    return null;
  }
  function validateRulesArray(parsed, priorityKey) {
    const KEY = priorityKey;
    if (!Array.isArray(parsed)) {
      return `${KEY} 应为 JSON 数组,收到 ${parsed === null ? "null" : typeof parsed}`;
    }
    for (let i = 0; i < parsed.length; i += 1) {
      const n = i + 1;
      const item = parsed[i];
      if (item === null || typeof item !== "object" || Array.isArray(item)) {
        return `${KEY} 第 ${n} 条应为对象,收到 ${Array.isArray(item) ? "array" : typeof item}`;
      }
      const r = item;
      const provider = r["provider"];
      if (typeof provider !== "string" || provider.trim() === "") {
        return `${KEY} 第 ${n} 条:provider 必填且为非空字符串,收到 ${JSON.stringify(provider)}`;
      }
      const tag = `${KEY} 第 ${n} 条(provider=${JSON.stringify(provider)})`;
      if ("priority" in r && r["priority"] !== void 0 && r["priority"] !== null) {
        return `${tag}:键名即档位,元素里不要写 priority(档位由 scheduler.rules_p<priority> 的键名决定)`;
      }
      const model = r["model"];
      if (model !== void 0 && model !== null && (typeof model !== "string" || model.trim() === "")) {
        return `${tag}:model 必须是非空字符串,收到 ${JSON.stringify(model)}`;
      }
      for (const [field, why] of [
        ["logical", "时段规则一律全局生效,请删除该字段"],
        ["times", "时段已收进 window 嵌套对象:写 window:{times:[...]}"],
        ["weekdays", "星期限定已收进 window 嵌套对象:写 window:{weekdays:[...]}"],
        ["cooldown", "冷却覆盖已拆到独立设置键 scheduler.cooldown_overrides"]
      ]) {
        if (field in r) return `${tag}:${field} 字段已废弃:${why}`;
      }
      const expires = r["expires_at"];
      if (expires !== void 0 && expires !== null && (typeof expires !== "string" || expires.trim() === "")) {
        return `${tag}:expires_at 必须是非空字符串,收到 ${JSON.stringify(expires)}`;
      }
      const win = r["window"];
      if (win !== void 0 && win !== null) {
        if (win === null || typeof win !== "object" || Array.isArray(win)) {
          return `${tag}:window 必须是对象 {weekdays?, times?},收到 ${Array.isArray(win) ? "array" : typeof win}`;
        }
        const w = win;
        const winExtra = Object.keys(w).filter((k) => k !== "times" && k !== "weekdays" && k !== "profile").sort();
        if (winExtra.length > 0) {
          return `${tag}:window 有未知键:${winExtra.join(", ")}(只认 profile / times / weekdays)`;
        }
        const profile = w["profile"];
        if (profile !== void 0 && profile !== null) {
          if (typeof profile !== "string" || profile.trim() === "") {
            return `${tag}:window.profile 必须是非空字符串(引用 scheduler.window_profiles 里的 id),收到 ${JSON.stringify(profile)}`;
          }
          if (w["times"] !== void 0 || w["weekdays"] !== void 0) {
            return `${tag}:window.profile 与内联 times/weekdays 互斥,只留一种`;
          }
          if (typeof model !== "string" || model.trim() === "") {
            return `${tag}:引用时段的规则必须同时有非空 model(时段规则按 provider+model 精确匹配端点),收到 model=${JSON.stringify(model)}`;
          }
        }
        const times = w["times"];
        if (times !== void 0 && times !== null) {
          const okShape = Array.isArray(times) && times.length > 0 && times.every((span) => Array.isArray(span) && span.length === 2);
          if (!okShape) {
            return `${tag}:window.times 必须是 [["HH:MM","HH:MM"], ...] 形状的时段列表,收到 ${JSON.stringify(times)}`;
          }
          if (typeof model !== "string" || model.trim() === "") {
            return `${tag}:带 window.times 的规则必须同时有非空 model(时段规则按 provider+model 精确匹配端点),收到 model=${JSON.stringify(model)}`;
          }
        }
        const weekdays = w["weekdays"];
        if (weekdays !== void 0 && weekdays !== null) {
          const ok = Array.isArray(weekdays) && weekdays.length > 0 && weekdays.every((d) => typeof d === "number" && Number.isInteger(d) && d >= 1 && d <= 7);
          if (!ok) return `${tag}:window.weekdays 必须是 1..7 的整数列表,收到 ${JSON.stringify(weekdays)}`;
        }
      }
    }
    return null;
  }
  function validateSettingWrites(fields, payload) {
    const byKey = new Map(fields.map((f) => [f.key, f]));
    const incoming = [];
    for (const outerKey of Object.keys(payload ?? {})) {
      const data = payload[outerKey];
      if (!byKey.has(outerKey) && data !== null && typeof data === "object" && !Array.isArray(data)) {
        for (const fieldKey of Object.keys(data)) {
          const fullKey = fieldKey.includes(".") ? fieldKey : `${outerKey}.${fieldKey}`;
          const spec = byKey.get(fullKey);
          if (!spec) return { error: `未知设置项:${fullKey}` };
          incoming.push({ spec, raw: data[fieldKey] });
        }
      } else {
        const spec = byKey.get(outerKey);
        if (!spec) return { error: `未知设置项:${outerKey}` };
        incoming.push({ spec, raw: data });
      }
    }
    const writes = [];
    for (const { spec, raw } of incoming) {
      if (spec.kind === "bool") {
        const truthy = raw === true || raw === 1 || raw === "1" || raw === "true" || raw === "True";
        writes.push({ key: spec.key, value: truthy ? "1" : "0" });
        continue;
      }
      if (spec.kind === "int" || spec.kind === "float") {
        const text = typeof raw === "number" ? String(raw) : String(raw ?? "").trim();
        const num = Number(text);
        if (text === "" || !Number.isFinite(num)) {
          return { error: `${spec.key} 必须是数字,收到:${JSON.stringify(raw)}` };
        }
        if (spec.kind === "int") {
          if (!Number.isInteger(num)) {
            return { error: `${spec.key} 必须是整数,收到:${text}` };
          }
          if (spec.min !== void 0 && num < spec.min) {
            return { error: `${spec.key} 不能小于 ${spec.min},收到:${num}` };
          }
          if (spec.max !== void 0 && num > spec.max) {
            return { error: `${spec.key} 不能大于 ${spec.max},收到:${num}` };
          }
          writes.push({ key: spec.key, value: String(num) });
          continue;
        }
        if (spec.min !== void 0 && num < spec.min) {
          return { error: `${spec.key} 不能小于 ${spec.min},收到:${num}` };
        }
        if (spec.max !== void 0 && num > spec.max) {
          return { error: `${spec.key} 不能大于 ${spec.max},收到:${num}` };
        }
        writes.push({ key: spec.key, value: String(num) });
        continue;
      }
      if (spec.kind === "json") {
        let parsed;
        if (typeof raw === "object" && raw !== null) {
          parsed = raw;
        } else {
          try {
            parsed = JSON.parse(String(raw ?? ""));
          } catch (exc) {
            return {
              error: `${spec.key} 不是合法 JSON:${exc instanceof Error ? exc.message : String(exc)}`
            };
          }
        }
        if (spec.key.startsWith("scheduler.rules_p")) {
          const bad = validateRulesArray(parsed, spec.key);
          if (bad !== null) return { error: bad };
          writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
          continue;
        }
        if (spec.key === "scheduler.cooldown_overrides") {
          const bad = validateCooldownOverrides(parsed);
          if (bad !== null) return { error: bad };
          writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
          continue;
        }
        if (spec.key === "scheduler.window_profiles") {
          const bad = validateWindowProfiles(parsed);
          if (bad !== null) return { error: bad };
          writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
          continue;
        }
        if (spec.key === "retry.provider_policies") {
          const bad = validateProviderRetryPolicies(parsed);
          if (bad !== null) return { error: bad };
          writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
          continue;
        }
        writes.push({ key: spec.key, value: JSON.stringify(parsed, null, 2) });
        continue;
      }
      writes.push({ key: spec.key, value: String(raw ?? "") });
    }
    return { writes };
  }
  const methods = {
    async getStatus() {
      const uptimeS = (Date.now() - ctx.startedAtMs) / 1e3;
      const nowS = wallNow();
      const dbLogicalRows = ctx.db.logicalModel.list();
      const logicalNames = dbLogicalRows.map((r) => r.name);
      const uniqueLogical = [...new Set(logicalNames)];
      const membersOf = (name) => {
        const row = ctx.db.logicalModel.get(name);
        return row ? parseDbMembers(row.members) : [];
      };
      const rows = [];
      const inLogical = /* @__PURE__ */ new Set();
      for (const name of uniqueLogical) {
        const members = membersOf(name);
        if (members.length === 0) continue;
        const keys = members.map((m) => `${m.provider}/${m.model}`);
        for (const k of keys) inLogical.add(k);
        rows.push(keys);
      }
      for (const mv of deps.realModelMap().values()) {
        const key = `${mv.provider}/${mv.model}`;
        if (inLogical.has(key)) continue;
        if (ctx.registry.listAccounts(mv.provider).length === 0) continue;
        rows.push([key]);
      }
      const coolingOf = (realModelKeys) => {
        for (const rmk of realModelKeys) {
          const slash = rmk.indexOf("/");
          const provider = rmk.slice(0, slash);
          const model = rmk.slice(slash + 1);
          const keyed = (deps.accountsWithKeySync !== void 0 ? deps.accountsWithKeySync(provider) : ctx.registry.listAccounts(provider).map((acc) => ({
            username: splitRef(acc.credentialRef)[1],
            hasKey: true
          }))).filter((a) => a.hasKey);
          if (keyed.length === 0) continue;
          let cooling = 0;
          for (const acc of keyed) {
            const id = endpointIdOf(provider, model, acc.username);
            const rec = ctx.health.get(id);
            if (rec.cooldownUntil > 0 && rec.cooldownUntil > nowS) cooling += 1;
          }
          if (cooling < keyed.length) return false;
        }
        return realModelKeys.length > 0;
      };
      const cooldownCount = rows.filter(coolingOf).length;
      return {
        ready: gatewayReady(),
        reason: gatewayReason(),
        uptime_s: Math.round(uptimeS * 10) / 10,
        deployments: rows.length,
        healthy_count: rows.length - cooldownCount,
        cooldown_count: cooldownCount,
        metrics_enabled: true,
        metrics_generated_at: null,
        providers: await providers()
      };
    },
    /**
     * 重启网关 —— **只保留给托盘菜单**(唯一入口)。
     *
     * 面板不再提供重启按钮(用户定案:重启网关唯一入口就是托盘菜单),这里刻意
     * 不暴露给 IPC:若仍被调用说明是旧渲染层残留,返回明确错误而不是静默成功。
     */
    async restartGateway() {
      const message = await ctx.restartGateway();
      const ok = ctx.gatewayState.error === null && ctx.gatewayState.gateway !== null;
      return { ok, message };
    },
    async getRuntime() {
      const limit = recentLimit();
      const leases = ctx.ledger.detail();
      const byLogical = /* @__PURE__ */ new Map();
      for (const l of leases) {
        const key = l.logicalModel || "";
        let group = byLogical.get(key);
        if (!group) {
          group = { logical_model: key, in_flight: 0, real_models: [], leases: [] };
          byLogical.set(key, group);
        }
        group.in_flight += 1;
        if (!group.real_models.includes(l.realModelId)) group.real_models.push(l.realModelId);
        group.leases.push({
          seq: l.seq,
          conv: String(l.convNo),
          // 与 recent 同口径：在途行也要带 session_id，否则「运行中」与「已结束」
          // 两张表没法按同一个会话归到一起（2026-12-11）。
          session_id: l.sessionId === "" ? null : l.sessionId,
          session_title: l.sessionId === "" ? null : sessionTitlesOf([l.sessionId]).get(l.sessionId) ?? null,
          real_model_id: l.realModelId,
          logical_model: l.logicalModel || null,
          endpoint_id: l.endpointId,
          stream: l.stream,
          elapsed_s: Math.round((monotonic() - l.startedAt) * 10) / 10
        });
      }
      const byLogicalArray = [...byLogical.entries()].map(([key, group]) => ({ ...group, logical_model: key })).sort((a, b) => a.logical_model === "" ? -1 : b.logical_model === "" ? 1 : a.logical_model < b.logical_model ? -1 : 1);
      return {
        ready: gatewayReady(),
        uptime_s: Math.round((Date.now() - ctx.startedAtMs) / 1e3 * 10) / 10,
        in_flight_total: ctx.ledger.total(),
        by_real_model: ctx.ledger.snapshot(),
        by_logical_model: byLogicalArray,
        leases: byLogicalArray.flatMap((g) => g.leases),
        recent: toRecentRequests(limit),
        recent_limit: limit
      };
    },
    async getUsageHistory(range, granularity, group, source = "all") {
      const rng = ["all", "7", "30", "90", "365", "today", "yesterday"].includes(range) ? range : "all";
      const gran = granularity === "month" ? "month" : "day";
      const grp = group === "logical" ? "logical" : "model";
      const src = source === "gateway" || source === "external" ? source : "all";
      const statRow = (row, count, fails, gateway) => ({
        day: row.day,
        provider: row.provider,
        model: row.model,
        logical_model: row.logical_model ?? null,
        count,
        fails,
        prompt: row.prompt_tokens,
        completion: row.completion_tokens,
        cached: row.cached_tokens,
        latency_sum_ms: gateway ? row.latency_sum_ms ?? 0 : 0,
        gateway
      });
      const providerTable = mergeRenames(
        EXTERNAL_PROVIDER_RENAMES,
        parseRenameTable(ctx.db.setting.get("external_usage.provider_renames")?.v ?? null)
      );
      const gatewayRows = src === "external" ? [] : ctx.db.statsDaily.range("0000-01-01", "9999-12-31").map((r) => statRow(r, r.requests, r.fails, true));
      const externalRows = src === "gateway" ? [] : ctx.db.statsExternalDaily.range("0000-01-01", "9999-12-31").map(
        (r) => statRow(
          // 归并后再并入 allRows:外部 `trae-cn` 与 `trae` 合成同一行。
          { ...r, provider: renameProviderWith(r.provider, providerTable) },
          r.calls,
          0,
          false
        )
      );
      const allRows = [...gatewayRows, ...externalRows];
      const sortedDays = [...new Set(allRows.map((r) => r.day))].sort();
      const { from, to } = usageWindow(rng, sortedDays);
      const rows = from !== null && to !== null ? allRows.filter((r) => r.day >= from && r.day <= to) : [];
      const tokensOf = (row) => row.prompt + row.completion;
      const skipRow = (row) => grp === "logical" && (!row.gateway || !(row.logical_model ?? "").trim());
      const seriesKeyOf = (row) => grp === "model" ? `${row.provider}/${row.model}` : String(row.logical_model ?? "").trim() || `${row.provider}/${row.model}`;
      const seriesMeta = (key) => {
        if (grp === "model") {
          const idx2 = key.indexOf("/");
          return {
            name: idx2 >= 0 ? key.slice(idx2 + 1) : key,
            provider: idx2 >= 0 ? key.slice(0, idx2) : null,
            logical_model: null
          };
        }
        if (isLogicalModelName(key)) return { name: key, provider: null, logical_model: key };
        const idx = key.indexOf("/");
        if (idx >= 0) return { name: key, provider: key.slice(0, idx), logical_model: null };
        return { name: key, provider: null, logical_model: key };
      };
      const seriesAgg = /* @__PURE__ */ new Map();
      const provAgg = /* @__PURE__ */ new Map();
      const bucketTotals = /* @__PURE__ */ new Map();
      const activeDays = /* @__PURE__ */ new Set();
      const zeroAgg = () => ({
        tokens: 0,
        requests: 0,
        fails: 0,
        prompt: 0,
        completion: 0,
        cached: 0,
        latencySum: 0,
        latencyReq: 0
      });
      const avgLatencyOf = (agg) => agg.latencyReq > 0 ? Math.round(agg.latencySum / agg.latencyReq * 10) / 10 : null;
      const totals = zeroAgg();
      const addTo = (agg, row, tokens) => {
        agg.tokens += tokens;
        agg.requests += row.count;
        agg.fails += row.fails;
        agg.prompt += row.prompt;
        agg.completion += row.completion;
        agg.cached += row.cached;
        if (row.gateway) {
          agg.latencySum += row.latency_sum_ms;
          agg.latencyReq += row.count;
        }
      };
      for (const row of rows) {
        if (skipRow(row)) continue;
        const bucketKey = gran === "month" ? row.day.slice(0, 7) : row.day;
        const tokens = tokensOf(row);
        if (tokens > 0 || row.count > 0) activeDays.add(row.day);
        addTo(totals, row, tokens);
        const skey = seriesKeyOf(row);
        let s = seriesAgg.get(skey);
        if (!s) {
          s = { ...zeroAgg(), buckets: /* @__PURE__ */ new Map() };
          seriesAgg.set(skey, s);
        }
        addTo(s, row, tokens);
        let sb = s.buckets.get(bucketKey);
        if (!sb) {
          sb = zeroAgg();
          s.buckets.set(bucketKey, sb);
        }
        addTo(sb, row, tokens);
        let p = provAgg.get(row.provider);
        if (!p) {
          p = { ...zeroAgg(), models: /* @__PURE__ */ new Map() };
          provAgg.set(row.provider, p);
        }
        addTo(p, row, tokens);
        const mkey = `${row.provider}/${row.model}`;
        let pm = p.models.get(mkey);
        if (!pm) {
          pm = zeroAgg();
          p.models.set(mkey, pm);
        }
        addTo(pm, row, tokens);
        let bt = bucketTotals.get(bucketKey);
        if (!bt) {
          bt = zeroAgg();
          bucketTotals.set(bucketKey, bt);
        }
        addTo(bt, row, tokens);
      }
      const byTokensThenKey = (a, b) => b[1].tokens - a[1].tokens || (a[0] < b[0] ? -1 : a[0] > b[0] ? 1 : 0);
      const sortedSeries = [...seriesAgg.entries()].filter(([, agg]) => agg.tokens > 0).sort(byTokensThenKey);
      const TOP_MODELS = 10;
      const TOP_PROVIDERS = 5;
      const topSeries = sortedSeries.slice(0, TOP_MODELS);
      const displayKeys = new Set(topSeries.map(([k]) => k));
      const OTHER_MODEL_KEY = "\0other";
      const subModels = (seriesKey, aggTokens) => {
        const agg = seriesAgg.get(seriesKey);
        if (!agg) return [];
        const byModel = /* @__PURE__ */ new Map();
        for (const row of rows) {
          if (skipRow(row)) continue;
          if (seriesKeyOf(row) !== seriesKey) continue;
          const mk = `${row.provider}/${row.model}`;
          const cur = byModel.get(mk) ?? { tokens: 0, provider: row.provider, latencySum: 0, latencyReq: 0 };
          cur.tokens += tokensOf(row);
          if (row.gateway) {
            cur.latencySum += row.latency_sum_ms;
            cur.latencyReq += row.count;
          }
          byModel.set(mk, cur);
        }
        return [...byModel.entries()].map(([mk, v]) => ({
          name: mk.slice(mk.indexOf("/") + 1),
          provider: v.provider,
          tokens: v.tokens,
          percent: pct(v.tokens, aggTokens),
          avg_latency_ms: avgLatencyOf(v)
        })).sort((a, b) => b.tokens - a.tokens);
      };
      const series = topSeries.map(([key, agg]) => {
        const meta = seriesMeta(key);
        return {
          key,
          name: meta.name,
          provider: meta.provider,
          logical_model: meta.logical_model,
          tokens: agg.tokens,
          requests: agg.requests,
          cache_hit: agg.cached,
          cache_miss: Math.max(0, agg.prompt - agg.cached),
          percent: pct(agg.tokens, totals.tokens),
          is_other: false,
          avg_latency_ms: avgLatencyOf(agg),
          models: subModels(key, agg.tokens)
        };
      });
      const foldedSeries = sortedSeries.slice(TOP_MODELS);
      if (foldedSeries.length > 0) {
        const foldedTokens = foldedSeries.reduce((sum, [, agg]) => sum + agg.tokens, 0);
        const foldedRequests = foldedSeries.reduce((sum, [, agg]) => sum + agg.requests, 0);
        const foldedLatency = foldedSeries.reduce(
          (acc, [, agg]) => ({ latencySum: acc.latencySum + agg.latencySum, latencyReq: acc.latencyReq + agg.latencyReq }),
          { latencySum: 0, latencyReq: 0 }
        );
        series.push({
          key: OTHER_MODEL_KEY,
          name: "其他",
          provider: null,
          logical_model: null,
          tokens: foldedTokens,
          requests: foldedRequests,
          cache_hit: foldedSeries.reduce((sum, [, agg]) => sum + agg.cached, 0),
          cache_miss: foldedSeries.reduce((sum, [, agg]) => sum + Math.max(0, agg.prompt - agg.cached), 0),
          percent: pct(foldedTokens, totals.tokens),
          is_other: true,
          avg_latency_ms: avgLatencyOf(foldedLatency),
          models: [],
          folded: foldedSeries.map(([key, agg]) => {
            const meta = seriesMeta(key);
            return {
              key,
              name: meta.name,
              provider: meta.provider,
              tokens: agg.tokens,
              requests: agg.requests,
              percent: pct(agg.tokens, totals.tokens),
              avg_latency_ms: avgLatencyOf(agg),
              models: subModels(key, agg.tokens)
            };
          })
        });
        displayKeys.add(OTHER_MODEL_KEY);
      }
      const singleDay = rng === "today" || rng === "yesterday";
      const axis = from !== null && to !== null ? gran === "month" && !singleDay ? monthAxis(from, to) : rangeDays(from, to) : [];
      const buckets = axis.map((bk) => {
        const bt = bucketTotals.get(bk) ?? { tokens: 0, requests: 0, fails: 0, prompt: 0, completion: 0, cached: 0 };
        const bySeries = [...displayKeys].map((key) => ({
          key,
          tokens: key === OTHER_MODEL_KEY ? foldedSeries.reduce(
            (sum, [, agg]) => sum + (agg.buckets.get(bk)?.tokens ?? 0),
            0
          ) : seriesAgg.get(key)?.buckets.get(bk)?.tokens ?? 0
        }));
        const bySum = bySeries.reduce((sum, e) => sum + e.tokens, 0);
        return {
          key: bk,
          tokens: bt.tokens,
          requests: bt.requests,
          fails: bt.fails,
          cache_hit: bt.cached,
          cache_miss: Math.max(0, bt.prompt - bt.cached),
          // `_pct(cached, prompt)` 口径:round 4 位、prompt=0 → null。
          cache_hit_rate: bt.prompt > 0 ? Math.round(bt.cached / bt.prompt * 1e4) / 1e4 : null,
          by_series: bySeries,
          other: Math.max(0, bt.tokens - bySum)
        };
      });
      const providerRanked = [...provAgg.entries()].filter(([, agg]) => agg.tokens > 0).sort(byTokensThenKey);
      const providerModels = (pid, agg) => [...agg.models.entries()].filter(([, m]) => m.tokens > 0).map(([mk, m]) => ({
        name: mk.slice(mk.indexOf("/") + 1),
        provider: pid,
        tokens: m.tokens,
        percent: pct(m.tokens, agg.tokens),
        avg_latency_ms: avgLatencyOf(m)
      })).sort((a, b) => b.tokens - a.tokens);
      const providers2 = providerRanked.slice(0, TOP_PROVIDERS).map(([pid, agg]) => ({
        provider: pid,
        tokens: agg.tokens,
        requests: agg.requests,
        percent: pct(agg.tokens, totals.tokens),
        is_other: false,
        avg_latency_ms: avgLatencyOf(agg),
        models: providerModels(pid, agg)
      }));
      const foldedProviders = providerRanked.slice(TOP_PROVIDERS);
      if (foldedProviders.length > 0) {
        const foldedTokens = foldedProviders.reduce((sum, [, agg]) => sum + agg.tokens, 0);
        const foldedRequests = foldedProviders.reduce((sum, [, agg]) => sum + agg.requests, 0);
        const foldedLatency = foldedProviders.reduce(
          (acc, [, agg]) => ({ latencySum: acc.latencySum + agg.latencySum, latencyReq: acc.latencyReq + agg.latencyReq }),
          { latencySum: 0, latencyReq: 0 }
        );
        providers2.push({
          provider: "\0pother",
          tokens: foldedTokens,
          requests: foldedRequests,
          percent: pct(foldedTokens, totals.tokens),
          is_other: true,
          avg_latency_ms: avgLatencyOf(foldedLatency),
          models: [],
          folded: foldedProviders.map(([pid, agg]) => ({
            provider: pid,
            key: pid,
            name: pid,
            tokens: agg.tokens,
            requests: agg.requests,
            percent: pct(agg.tokens, totals.tokens),
            avg_latency_ms: avgLatencyOf(agg),
            models: providerModels(pid, agg)
          }))
        });
      }
      const usageTotals = {
        tokens: totals.tokens,
        requests: totals.requests,
        fails: totals.fails,
        prompt_tokens: totals.prompt,
        completion_tokens: totals.completion,
        cached_tokens: totals.cached,
        cache_hit: totals.cached,
        cache_miss: Math.max(0, totals.prompt - totals.cached),
        cache_hit_rate: totals.prompt > 0 ? Math.round(totals.cached / totals.prompt * 1e4) / 1e4 : null,
        active_days: activeDays.size
      };
      return {
        generated_at: (/* @__PURE__ */ new Date()).toISOString(),
        source: src === "gateway" ? "stats_daily" : src === "external" ? "stats_external_daily" : "stats_daily + stats_external_daily",
        scope: src,
        range: rng,
        granularity: gran,
        group: grp,
        from,
        to,
        last_day: sortedDays.length > 0 ? sortedDays[sortedDays.length - 1] : null,
        axis,
        totals: usageTotals,
        top: series[0] ?? null,
        series,
        buckets,
        providers: providers2
      };
    },
    /**
     * 指标页数据(对齐 `GET /metrics` → `_metrics_page`)。
     *
     * 数据源是 `stats_daily`(按天聚合,D20/D21);TTFT / TPS / 缓存命中率**一律
     * 从原料现算**。
     *
     * ⚠️ v4 的 `stats_daily` **没有凭据维度**,所以「端点」这一层退化成真实
     * 模型本身 —— 页面按 deployment 展示时不会凭空多出一行。
     */
    async getMetrics(days) {
      const span = Math.max(1, Math.min(365, Math.trunc(Number(days ?? 7))));
      const fromDay = dayAdd(todayLocal(), -(span - 1));
      const rows = ctx.db.statsDaily.range(fromDay, todayLocal());
      const perModel = /* @__PURE__ */ new Map();
      for (const r of rows) {
        const mid = `${r.provider}/${r.model}`;
        const cur = perModel.get(mid) ?? {
          requests: 0,
          fails: 0,
          prompt: 0,
          completion: 0,
          cached: 0,
          latencySum: 0,
          ttftSum: 0,
          ttftReq: 0
        };
        cur.requests += r.requests;
        cur.fails += r.fails;
        cur.prompt += r.prompt_tokens;
        cur.completion += r.completion_tokens;
        cur.cached += r.cached_tokens;
        cur.latencySum += r.latency_sum_ms;
        cur.ttftSum += r.ttft_sum_ms;
        cur.ttftReq += r.ttft_requests;
        perModel.set(mid, cur);
      }
      const rowOf = (a) => {
        const avgLatencyMs = a.requests > 0 ? a.latencySum / a.requests : 0;
        const avgTtftMs = a.ttftReq > 0 ? a.ttftSum / a.ttftReq : null;
        const avgTps = computeTps({
          completionTokens: a.completion,
          latencyMs: avgLatencyMs,
          ttftMs: avgTtftMs
        });
        return {
          requests: a.requests,
          fails: a.fails,
          // ⚠️ total = prompt + completion(cached 是 prompt 子集,不双计)
          total: a.prompt + a.completion,
          prompt_tokens: a.prompt,
          completion_tokens: a.completion,
          cached_tokens: a.cached,
          cache_hit: a.cached,
          cache_miss: Math.max(0, a.prompt - a.cached),
          cache_hit_rate: a.prompt > 0 ? Math.round(a.cached / a.prompt * 1e4) / 1e4 : null,
          avg_ttft_ms: a.ttftReq > 0 ? round1(a.ttftSum / a.ttftReq) : null,
          avg_tps: avgTps,
          latency_day: null
        };
      };
      const models = [...perModel.entries()].sort((a, b) => b[1].requests - a[1].requests).map(([mid, agg]) => {
        const row = rowOf(agg);
        return {
          model: mid,
          overall: row,
          buckets: [row],
          deployments: [{
            deployment: mid,
            deployment_id: mid,
            overall: row,
            buckets: [row]
          }]
        };
      });
      return {
        enabled: true,
        generated_at: (/* @__PURE__ */ new Date()).toISOString(),
        uptime_s: Math.round((Date.now() - ctx.startedAtMs) / 1e3),
        source: "stats_daily",
        models
      };
    },
    async getRecentRequests(limit) {
      const n = limit === void 0 ? recentLimit() : Math.min(500, Math.max(1, Math.trunc(Number(limit))));
      return toRecentRequests(n);
    },
    // (ttftOffState / setTtftOffManual 两个方法已随 fast-due-first 策略于
    //  2026-12-12 移除 —— 用户定案删策略即删开关。)
    /**
     * 某 DSH 会话**当前请求**的真实模型(输入框内徽标用)。
     *
     * 两段取数,对应两种真实状态:
     *
     * 1. **在途**(`ctx.ledger.detail()` 里租约的 `sessionId` 命中)→ 这就是
     *    「当前这次请求正在用谁」,是账本里的**精确值**,不是推断。租约在
     *    `router.commit` 时建立、`router.finish` 时释放,窗口恰好等于请求时长。
     * 2. **空闲** → 会话亲和 pin(`router.pins`)指向的端点;再拿选中的模型去
     *    `scheduler.chain()` 把 `endpointId` 翻回「哪台真实模型」。pin 只在
     *    **仍在候选链里**时才算数(规则改过之后旧 pin 可能指向已下线的成员)。
     *
     * 数据源一律是**内存账本 / 路由表**,不是 JSONL 明细日志 —— 后者在
     * 「不记录日志」档位下完全不写(用户定案 `off` = 明细全停写),拿它当数据源
     * 会让徽标在用户关掉日志后凭空消失。
     *
     * ⚠️ 都查不到就返回 `null`(新会话没跑过 / 规则全变 / 后端未就绪)→ 界面
     * **什么都不画**。编一个「上次是 X」比如实空着更糟 —— 上一版就是那么做的,
     * 用户看到的因此永远是过去式(2026-11-01 定案改掉)。
     */
    async getSessionCurrentRoute(sessionId, model) {
      const wanted = String(sessionId ?? "");
      if (wanted === "") return null;
      const routeOf = (realModelId, logical, inFlight) => {
        const slash = realModelId.indexOf("/");
        const provider = slash > 0 ? realModelId.slice(0, slash) : "";
        const modelId = slash > 0 ? realModelId.slice(slash + 1) : realModelId;
        let displayName = null;
        try {
          displayName = ctx.db.realModel.get(provider, modelId)?.name ?? null;
        } catch {
          displayName = null;
        }
        let logicalLabel = null;
        if (logical !== null && logical !== "") {
          try {
            logicalLabel = (ctx.db.logicalModel.get(logical)?.display_name ?? "").trim();
          } catch {
            logicalLabel = null;
          }
          logicalLabel = logicalLabel === "" ? logical : logicalLabel;
        }
        const providerLabel = provider === "" ? null : providerDisplayName(provider);
        return {
          logical_model: logical === "" ? null : logical,
          logical_display_name: logicalLabel,
          real_model_id: realModelId,
          provider,
          model: modelId,
          display_name: displayName === "" ? null : displayName,
          provider_display_name: providerLabel,
          is_logical: logical !== null && logical !== "" && logical !== realModelId,
          in_flight: inFlight
        };
      };
      const lease = ctx.ledger.detail().find((row) => row.sessionId === wanted);
      if (lease !== void 0) {
        return routeOf(lease.realModelId, lease.logicalModel, true);
      }
      const selected = String(model ?? "");
      if (selected === "") return null;
      const pinned = ctx.router.pins.get(wanted);
      if (pinned === null) return null;
      let chain;
      try {
        chain = ctx.scheduler.chain(selected);
      } catch {
        return null;
      }
      const hit = chain.find((item) => item.endpoint.endpointId === pinned);
      if (hit === void 0) return null;
      return routeOf(`${hit.endpoint.provider}/${hit.endpoint.model}`, selected, false);
    },
    async getUsageSummary() {
      return methods.getUsageHistory("all", "day", "model");
    },
    async getRequestLogStatus() {
      return methods.getRequestLog();
    },
    async listProviders() {
      return providers();
    },
    async setAccountEnabled(providerId, index, enabled) {
      const accounts = ctx.registry.listAccounts(String(providerId ?? ""));
      const account = accounts[Number(index)];
      if (!account) return;
      ctx.setAccountEnabled(account.credentialRef, Boolean(enabled));
    },
    async getSettings() {
      const sections = {};
      const values = {};
      const existing = new Map(ctx.db.setting.entries("").map((row) => [row.k, row.v]));
      for (const spec of SETTING_FIELDS) {
        let value = existing.get(spec.key) ?? null;
        if (value === null || value === "") {
          const seed = spec.key.startsWith("scheduler.rules_p") ? rulesDefaultsJson(Number(spec.key.slice("scheduler.rules_p".length))) : spec.key === "scheduler.cooldown_overrides" ? cooldownDefaultsJson() : spec.key === "scheduler.window_profiles" ? windowProfilesDefaultsJson() : spec.def;
          ctx.db.setting.set(spec.key, seed);
          value = seed;
        }
        const dot = spec.key.indexOf(".");
        const section = spec.section ?? (dot > 0 ? spec.key.slice(0, dot) : spec.key);
        const group = sections[section] ?? (sections[section] = {});
        group[spec.key] = value;
        values[spec.key] = value;
      }
      const masterKey = ctx.keyProvider.getKey() ?? null;
      const specs = SETTING_FIELDS.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        ...f.min === void 0 ? {} : { min: f.min },
        ...f.max === void 0 ? {} : { max: f.max },
        ...f.section === void 0 ? {} : { section: f.section },
        ...f.options === void 0 ? {} : { options: f.options.map((o) => ({ ...o })) },
        ...f.suggestions === void 0 ? {} : { suggestions: f.suggestions.map((o) => ({ ...o })) },
        ...f.many === void 0 ? {} : { many: f.many },
        ...f.help === void 0 ? {} : { help: f.help },
        ...f.hidden === void 0 || !f.hidden ? {} : { hidden: f.hidden }
      }));
      return {
        sections,
        values,
        specs,
        master_key: masterKey,
        master_key_note: masterKey ? null : "未设置 ONE_API_KEY:当前无鉴权",
        // 图片压缩引擎状态（用户 2026-12-01 定案）：宿主没给 jimp 时页面必须
        // 显示「不可用，图片将原样发送」，否则这个降级只存在于日志里。
        // 有界等待（缺省 300ms）+ 进程级缓存：探测没赶上就先不返回状态，
        // 后台继续跑，下次打开设置页即可看到 —— 绝不拖慢首屏。
        image_engine: await settleImageEngineStatus()
      };
    },
    /**
     * 写设置 —— **逐项按规格校验**(`_settings_save` 同款):
     * 未知键拒绝、越界拒绝、JSON 形状不合法拒绝。
     *
     * ⚠️ 为什么必须**先验再落库**:所有这些都是「存进去也不生效」的形状 ——
     * 越界的刷新间隔被运行期夹回默认、坏 JSON 被引擎整段回落、`times` 规则
     * 没有 `model` 永远命中不了任何端点。用户改了半天发现「没生效」,就是一个
     * 静默死开关;保存时报错才能让他当场知道。
     */
    async saveSettings(payload) {
      const result = validateSettingWrites(SETTING_FIELDS, payload);
      if ("error" in result) return { ok: false, message: result.error };
      const { writes } = result;
      for (const w of writes) ctx.db.setting.set(w.key, w.value);
      try {
        ctx.scheduler.invalidate();
      } catch {
      }
      if (writes.some((w) => w.key.startsWith("scheduler.rules") || w.key === "scheduler.window_profiles")) {
        ctx.syncRegistry();
      }
      const changed = writes.map((w) => w.key);
      return {
        ok: true,
        message: changed.length > 0 ? `已保存 ${changed.length} 项设置` : "没有需要保存的设置",
        changed
      };
    },
    /**
     * Bot 配置读取（用户 m02265/m02331 定案：bot.* 键独立存 bot_setting 表）。
     * 与 getSettings 同语义：批量读一次、缺键播种默认值并回显、spec 同形状。
     */
    async getBotSettings() {
      const sections = {};
      const values = {};
      const existing = new Map(ctx.db.botSetting.entries("").map((row) => [row.k, row.v]));
      for (const spec of BOT_SETTING_FIELDS) {
        let value = existing.get(spec.key) ?? null;
        if (value === null || value === "") {
          ctx.db.botSetting.set(spec.key, spec.def);
          value = spec.def;
        }
        const parts = spec.key.split(".");
        const section = spec.section ?? (parts.length > 1 ? `${parts[0]}.${parts[1]}` : spec.key);
        const group = sections[section] ?? (sections[section] = {});
        group[spec.key] = value;
        values[spec.key] = value;
      }
      const specs = BOT_SETTING_FIELDS.map((f) => ({
        key: f.key,
        kind: f.kind,
        label: f.label,
        ...f.min === void 0 ? {} : { min: f.min },
        ...f.max === void 0 ? {} : { max: f.max },
        ...f.section === void 0 ? {} : { section: f.section },
        ...f.options === void 0 ? {} : { options: f.options.map((o) => ({ ...o })) },
        ...f.suggestions === void 0 ? {} : { suggestions: f.suggestions.map((o) => ({ ...o })) }
      }));
      const identities = enrichBotIdentities(values);
      const mdFont = mdFontStatus(values["bot.md.font.regular"] ?? "", values["bot.md.font.bold"] ?? "");
      return { sections, values, specs, ...identities, mdFont };
    },
    /** Bot 配置写入 —— 复用 saveSettings 的整段校验,只把入库 repo 换成 botSetting。 */
    async saveBotSettings(payload) {
      const result = validateSettingWrites(BOT_SETTING_FIELDS, payload);
      if ("error" in result) return { ok: false, message: result.error };
      const { writes } = result;
      for (const w of writes) {
        ctx.db.botSetting.set(w.key, normalizeFontSettingValue(w.key, w.value));
      }
      const changed = writes.map((w) => w.key);
      return {
        ok: true,
        message: changed.length > 0 ? `已保存 ${changed.length} 项 Bot 配置` : "没有需要保存的 Bot 配置",
        changed
      };
    },
    /**
     * 绑定表读取（用户 2026-11-27/29 定案：bot-bindings.json 为唯一真源）。
     * 解析/校验全走宿主注入的 botBindings（即 src/bot-bindings.ts 的 loadBindings），
     * 面板数据层不碰 fs，也不写 bot_setting —— 避免第二真源。
     */
    async getBotBindings() {
      if (!ctx.botBindings) {
        return { bindings: [], errors: ["绑定表能力不可用：宿主未注入 botBindings"] };
      }
      const loaded = ctx.botBindings.load();
      const bindings = loaded.bindings.map((b) => {
        const [kindRaw, openid] = b.route.split(":");
        const kind = kindRaw === "private" || kindRaw === "group" ? kindRaw : void 0;
        if (kind === void 0 || !openid) return b;
        const row = ctx.db.botIdentity.get(kind, openid);
        return {
          ...b,
          target_kind: kind,
          target_nickname: row?.nickname ?? null,
          target_label: targetLabelOf(row)
        };
      });
      return { bindings, errors: loaded.errors };
    },
    /** 整份写回绑定表 —— 服务端复用 src/bot-bindings.ts 的 normalizeBinding 校验。 */
    async saveBotBindings(bindings) {
      if (!ctx.botBindings) {
        return { ok: false, message: "绑定表能力不可用：宿主未注入 botBindings" };
      }
      const result = ctx.botBindings.save(Array.isArray(bindings) ? bindings : []);
      return result.errors?.length ? { ok: false, message: result.message, errors: result.errors } : { ok: result.ok, message: result.message };
    },
    /** 会话搜索（标题/ID 子串）—— 绑定编辑时的会话选择器。 */
    async searchBotSessions(query, limit) {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.searchSessions(query, limit);
    },
    /**
     * 刷新昵称（用户 2026-12-02 23:24 定案）：设置页「刷新昵称」按钮的唯一后端
     * 入口。宿主（bot-channel 行注入 IdentityStore）强制回查 bot_identity 全表，
     * 忽略 TTL、no_friend 也重试一次；通道行没加载时回退 {ok:false,0,0}，不抛错。
     * 失败细节只在宿主 warn 日志里，不把上游错误原文丢给前端。
     */
    async refreshBotIdentities() {
      if (!ctx.botIdentityRefresh) return { ok: false, refreshed: 0, failed: 0, error: "通道未接入（bot-channel 行未加载）" };
      return ctx.botIdentityRefresh();
    },
    /**
     * SL 好友/群列表（用户 m08493 定案：前端面板选择通知目标/绑定路由用）。
     * 宿主注入 botTargets 调 OneBot get_friend_list / get_group_list；
     * 连接不可用/调用失败返回 connected=false + error，不抛给 IPC 层。
     */
    async listBotTargets() {
      if (!ctx.botTargets) {
        return { friends: [], groups: [], connected: false, qq: null, error: "SL 列表能力不可用：宿主未注入 botTargets" };
      }
      try {
        return await ctx.botTargets.list();
      } catch (err) {
        return { friends: [], groups: [], connected: false, qq: null, error: String(err) };
      }
    },
    /**
     * 一键创建 DSH 会话并只绑定当前 route。位置校验与真实 ID 由宿主负责；
     * 绑定失败时保留真实 sessionId，避免用户重复创建。
     */
    async createAndBindBotSession(a) {
      if (!ctx.botBindings) return { ok: false, error: "绑定能力不可用：宿主未注入 botBindings" };
      return ctx.botBindings.createAndBindSession(a);
    },
    /** 只重试绑定已创建会话；不创建新会话，避免重复产生 DSH session。 */
    async bindBotSession(a) {
      if (!ctx.botBindings) return { ok: false, error: "绑定能力不可用：宿主未注入 botBindings" };
      return ctx.botBindings.bindSession(a);
    },
    /** 真实 DSH 工作区列表（workspaceRegistry.list() 投影；一键创建选位置用）。 */
    async listBotWorkspaces() {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.listWorkspaces();
    },
    /** 文件库列表（人设/音频/提示词；~/.as-one/{personas,audio,prompts}）。 */
    async listBotFiles(kind) {
      if (!ctx.botBindings) return [];
      return ctx.botBindings.listFiles(kind);
    },
    /** 导入文件（同名不覆盖、扩展名白名单校验；错误以 ApiResult 回前端）。 */
    async importBotFile(kind, name, contentBase64) {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.importFile(kind, name, contentBase64);
      return r.ok ? { ok: true, message: `已导入「${r.name ?? name}」` } : { ok: false, message: r.message };
    },
    /** 重命名库内文件并同步绑定引用。 */
    async renameBotFile(kind, oldName, newName) {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.renameFile(kind, oldName, newName);
      return r.ok ? { ok: true, message: `已重命名为「${newName}」` } : { ok: false, message: r.message };
    },
    /** 删除库内文件（绑定引用 + 全局 bot.persona.path / bot.chime.sound.* 引用保护）。 */
    async deleteBotFile(kind, name) {
      if (!ctx.botBindings) return { ok: false, message: "文件库能力不可用：宿主未注入 botBindings" };
      const r = ctx.botBindings.deleteFile(kind, name);
      return r.ok ? { ok: true, message: `已删除「${name}」` } : { ok: false, message: r.message };
    },
    /** 读取人设文本（编辑器回填；kind 传了就在该种类内查找，避免同名歧义）。 */
    async readBotFileText(name, kind) {
      if (!ctx.botBindings) return null;
      return ctx.botBindings.readFileText(name, kind);
    },
    /**
     * 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
     * 桌面应用 origin 是 dsh-app://app/，根相对路径 `/as-one/chime/sounds/...`
     * 在该协议下不转发 webServer 路由，浏览器直接 new Audio(url) 必然
     * MEDIA_ERR_SRC_NOT_SUPPORTED。改走面板 API 取字节，前端 new Blob 播放。
     *
     * builtin/external 解析、防穿越与 8 MiB 上限全部在 chime-asset.ts（纯函数
     * + deps 注入，可单测）；本方法只做装配。
     */
    async readChimeAsset(arg) {
      return readChimeAsset(arg);
    },
    /**
     * QQ 自定义菜单 / 指令面板**只读状态**（用户 m21111 / m21115 定案：as-one 移除
     * 写能力）。只回历史开关值与绑定条数，不发任何网络请求。
     * 通道未接入（宿主没注入）时如实返回 ok:false，不假成功。
     */
    async commandPanelState() {
      if (!ctx.commandPanel) {
        return { ok: false, error: "当前通道未接入 QQ 菜单读取（通道行未加载）" };
      }
      try {
        const s = ctx.commandPanel.state();
        return { ok: true, enabled: s.enabled, bindings: s.bindings };
      } catch (err) {
        return { ok: false, error: String(err) };
      }
    },
    /**
     * **读取** QQ 当前自定义菜单与各 scope 指令面板（用户 m21111 定案：只读）。
     *
     * 方法名沿用历史的 `syncCommandPanel`（改名牵动面板方法集合，属 Ask first），
     * 但语义变为只发 GET（GET /v2/menu + GET /v2/panels?scope=），不再写任何东西。
     * 失败（含未配置凭据、通道不支持读）如实回 ok:false + error，前端不假成功。
     */
    async syncCommandPanel() {
      if (!ctx.commandPanel) {
        return { ok: false, error: "当前通道未接入 QQ 菜单读取（通道行未加载）" };
      }
      try {
        return await ctx.commandPanel.read();
      } catch (err) {
        return { ok: false, error: err instanceof Error ? err.message : String(err) };
      }
    },
    /**
     * 自动签到名单（用户 2026-12-01 定案 batch5 §C2）：只读展示，不触发上游请求。
     *
     * 真源 `bot.mhy.signin.ltuids`（bot_setting，JSON 数组）；昵称/游戏 UID 从 yunzai
     * 插件最近一次 `sign-all-last.json` 补（有则显示、无则不显示）。该文件在
     * `<bot.mhy.yunzai.dir>/plugins/xiaoyao-cvs-plugin/data/` 下，读不到只回 error，
     * ltuids 仍照常返回 —— 页面不能因为结果文件缺失就整块空白。
     */
    async getBotSigninAccounts() {
      const read = (key) => {
        try {
          return String(ctx.db.botSetting.get(key)?.v ?? "").trim();
        } catch {
          return "";
        }
      };
      const yunzaiDir = read("bot.mhy.yunzai.dir") || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const resultFile = join9(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
      const ltuids = readSigninLtuidsFromFile(yunzaiDir) ?? parseSigninLtuids(read("bot.mhy.signin.ltuids"));
      let raw = null;
      let error;
      try {
        raw = JSON.parse(readFileSync6(resultFile, "utf8"));
      } catch {
        error = "未读到最近一次的签到结果（sign-all-last.json）；只显示名单，不显示昵称与游戏 UID";
      }
      const built = buildSigninAccounts(ltuids, raw);
      return error === void 0 ? built : { ...built, error };
    },
    /**
     * 候选账号全量列表（用户 m17060 / task-37）：在已展示的签到名单之上，
     * 从 yunzai 的 Users/MysUsers 表补出所有可选 ltuid，并标出 enabled。
     * 库/结果文件缺失只回 error，不抛断、不影响已有名单。
     */
    async getBotSigninCandidateAccounts() {
      const read = (key) => {
        try {
          return String(ctx.db.botSetting.get(key)?.v ?? "").trim();
        } catch {
          return "";
        }
      };
      const yunzaiDir = read("bot.mhy.yunzai.dir") || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const ltuids = readSigninLtuidsFromFile(yunzaiDir) ?? parseSigninLtuids(read("bot.mhy.signin.ltuids"));
      const enabledSet = new Set(ltuids);
      const resultFile = join9(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");
      let raw = null;
      try {
        raw = JSON.parse(readFileSync6(resultFile, "utf8"));
      } catch {
      }
      const resultInfo = buildSigninAccounts(ltuids, raw);
      const enriched = /* @__PURE__ */ new Map();
      for (const a of resultInfo.accounts) enriched.set(a.ltuid, { nick: a.nick, games: a.games });
      const candidates = listSigninCandidates(yunzaiDir);
      const accounts = [];
      const seen = /* @__PURE__ */ new Set();
      const push = (a) => {
        if (seen.has(a.ltuid)) return;
        seen.add(a.ltuid);
        const hint = enriched.get(a.ltuid);
        accounts.push({
          ...a,
          nick: hint?.nick || a.nick,
          games: hint?.games?.length ? hint.games : a.games,
          enabled: enabledSet.has(a.ltuid)
        });
      };
      for (const a of candidates.accounts) push(a);
      for (const ltuid of ltuids) {
        push({ ltuid, qq: null, nick: null, hasCk: false, games: [] });
      }
      const error = candidates.error;
      return { accounts, ltuids: [...ltuids], resultTime: resultInfo.resultTime, error };
    },
    async saveSigninLtuids(ltuids) {
      const yunzaiDir = String(ctx.db.botSetting.get("bot.mhy.yunzai.dir")?.v ?? "").trim() || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const file = join9(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data", "signin-ltuids.json");
      try {
        const dir = join9(yunzaiDir, "plugins", "xiaoyao-cvs-plugin", "data");
        if (!existsSync7(dir)) mkdirSync2(dir, { recursive: true });
        writeFileSync2(file, JSON.stringify(ltuids, null, 2), "utf8");
        return { ok: true, message: `签到名单已保存（${ltuids.length} 个账号）` };
      } catch (err) {
        return { ok: false, message: `签到名单保存失败：${err instanceof Error ? err.message : String(err)}` };
      }
    },
    async deleteSigninAccount(ltuid) {
      const yunzaiDir = String(ctx.db.botSetting.get("bot.mhy.yunzai.dir")?.v ?? "").trim() || DEFAULT_YUNZAI_DIR_FOR_PANEL;
      const r = deleteSigninAccount(yunzaiDir, ltuid);
      return { ok: r.ok, message: r.message };
    },
    async getRequestLog() {
      const rawEnabled = ctx.db.setting.get("request_log.enabled")?.v ?? "1";
      const rawMode = ctx.db.setting.get("request_log.content_mode")?.v;
      const mode = parseContentMode(rawMode, "off");
      const logsDir = join9(ctx.dataDir, "logs");
      let logFiles = [];
      try {
        logFiles = readdirSync2(logsDir).filter((f) => /^requests-\d{8}\.jsonl$/.test(f)).sort();
      } catch {
      }
      const recent = logFiles.slice(-30);
      let sizeBytes = 0;
      let written = 0;
      for (const f of recent) {
        try {
          sizeBytes += statSync4(join9(logsDir, f)).size;
          written += countJsonlLines(join9(logsDir, f));
        } catch {
        }
      }
      const counters = ctx.db.statsDaily.counters(dayKey(Date.now() - 864e5));
      return {
        enabled: rawEnabled === "1",
        content_mode: mode,
        // 逐字对齐既有的中文说明。
        content_modes: REQUEST_LOG_CONTENT_MODES,
        path: logsDir,
        size_bytes: sizeBytes,
        // `written` = 日志文件里真实的**条目数**(D20:逐请求明细不入库,
        // 库里只有按天聚合的 stats_daily —— 「已写几条」只能从文件数)。
        // `log_files` 一并给出文件名,便于核对「大小与条数对不对得上」。
        counters: { ...counters, written },
        log_files: recent,
        last_error: null
      };
    },
    async setRequestLog(patch) {
      const mode = patch?.content_mode;
      if (mode !== void 0) {
        const text = String(mode);
        if (!CONTENT_MODES.includes(text)) {
          return {
            ok: false,
            message: `content_mode 只能是 ${CONTENT_MODES.join("/")},收到:'${text.replace(/\\/g, "\\\\").replace(/'/g, "\\'")}'`
          };
        }
        ctx.db.setting.set("request_log.content_mode", text);
      }
      if (patch?.enabled !== void 0) {
        ctx.db.setting.set("request_log.enabled", patch.enabled ? "1" : "0");
      }
      return {
        ok: true,
        enabled: (ctx.db.setting.get("request_log.enabled")?.v ?? "1") === "1",
        content_mode: ctx.db.setting.get("request_log.content_mode")?.v ?? "off",
        message: "已保存请求日志设置"
      };
    },
    /**
     * SenseNova「刷新」—— 页面那个按钮以前只 `load()` 本地库(所以「刷了没反应」)。
     * 现在真干两件事(都是**不烧额度**的元数据/控制台接口):
     *   ① 上游模型目录:`token.sensenova.cn/v1/models`(API key 认证)→ 落 db.real_model;
     *   ② 积分池:清空冷却闸门重拉(JWT 过期且已存密码 → 串行免登录续期再拉)。
     */
    // ── SenseNova 登录与账号管理(/sensenova/login、/refetch-key、/accounts) ──
    // ── 数据目录 ────────────────────────────────────────────────────────────
    async getDataDir() {
      const logsDir = join9(ctx.dataDir, "logs");
      return {
        data_dir: ctx.dataDir,
        credentials_dir: ctx.dataDir,
        logs: existsSync7(logsDir) ? logsDir : "",
        state: "ok"
      };
    }
  };
  return { methods };
}

// panel/plugin-auth.ts
var UNAVAILABLE = "插件登录能力不可用：宿主未注入 pluginAuth（插件行未加载或版本过旧）";
function createPluginAuthDomain(ctx) {
  return {
    methods: {
      async pluginMethods(providerId) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginMethods(providerId);
      },
      async pluginLogin(providerId, methodIndex, inputs) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLogin(providerId, methodIndex, inputs);
      },
      async pluginLoginCallback(sessionId, code) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCallback(sessionId, code);
      },
      async pluginLoginCancel(sessionId) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginCancel(sessionId);
      },
      async pluginLoginStatus(sessionId) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginLoginStatus(sessionId);
      },
      async pluginModels(providerId, account) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginModels(providerId, account);
      },
      async pluginUsage(providerId, account) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginUsage(providerId, account);
      },
      async pluginAction(providerId, actionId, account) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginAction(providerId, actionId, account);
      },
      async pluginAccounts(providerId) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginAccounts(providerId);
      },
      /**
       * 签到（task-24 顺带透传）：可选账号参数只在宿主侧生效（哪条凭据去签），
       * 面板域只做转发 —— 与 pluginModels/pluginUsage 同款。
       */
      async pluginCheckin(providerId, claim, account) {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, providerId, supported: false, error: UNAVAILABLE };
        return cap.pluginCheckin(providerId, claim, account);
      },
      async pluginReload() {
        const cap = ctx.pluginAuth;
        if (!cap) return { ok: false, error: UNAVAILABLE };
        return cap.pluginReload();
      }
    }
  };
}

// panel/checkin-scope.ts
function inCheckinScope(facts, checkinSupported3) {
  if (!facts.providerExists) return false;
  if (facts.pluginBound) return true;
  return checkinSupported3(facts.protocol);
}

// panel/panel.ts
function createPanel(ctx, deps) {
  const getSetting = (key, fallback) => {
    const v = ctx.db.setting.get(key)?.v;
    return v === null || v === void 0 || v === "" ? fallback : v;
  };
  const lastStatsDay = () => {
    const row = ctx.db.raw.prepare("SELECT MAX(day) AS m FROM stats_daily").get();
    return row?.m ?? null;
  };
  const enabledAccounts = (pid) => ctx.registry.listAccounts(pid).filter((a) => ctx.accountOverlay.get(a.credentialRef) ?? a.enabled).map((a) => ({ username: splitRef(a.credentialRef)[1], credentialRef: a.credentialRef }));
  const realModelMap = (pid) => realModelMapOf(ctx.registry, ctx.db, pid, ctx.isChannelEnabled);
  const modelViewOf = (provider, model) => realModelMap(provider).get(`${provider}/${model}`);
  const stripMemberFromLogicalModels = (targetRealModelId) => {
    let removed = 0;
    const [tp, tm] = [
      targetRealModelId.slice(0, targetRealModelId.indexOf("/")),
      targetRealModelId.slice(targetRealModelId.indexOf("/") + 1)
    ];
    for (const row of ctx.db.logicalModel.list()) {
      const parsed = parseDbMembers(row.members);
      const kept = parsed.filter((m) => !(m.provider === tp && m.model === tm));
      if (kept.length === parsed.length) continue;
      ctx.db.logicalModel.update({
        name: row.name,
        members: JSON.stringify(kept)
      });
      removed += parsed.length - kept.length;
    }
    return removed;
  };
  const chd = createChannelsDomain(ctx, {
    realModelMap,
    modelViewOf,
    stripMemberFromLogicalModels
  });
  const AUTO_REFRESH_TICK_MS = 10 * 60 * 1e3;
  void chd.autoRefreshTick().catch(() => {
  });
  setInterval(() => {
    void chd.autoRefreshTick().catch(() => {
    });
  }, AUTO_REFRESH_TICK_MS);
  const snn = createSensenovaDomain(ctx, {
    lastStatsDay,
    realModelMap,
    modelViewOf,
    mergedChannelModels: chd.mergedChannelModels,
    chCatalogCache: chd.chCatalogCache,
    chCatalogGate: chd.chCatalogGate,
    chAwaitCatalog: chd.chAwaitCatalog,
    mergeCatalog: chd.mergeCatalog,
    syncSensenovaPool: deps.syncSensenovaPool
  });
  chd.setSensenovaQuotaProbe((username) => snn.probeQuota(username));
  deps.onSensenovaResetHint?.(snn.poolResetHintOf);
  deps.onSensenovaQuotaAvailable?.(snn.poolAvailableOf);
  const od = createOverviewDomain(ctx, { realModelMap, accountsWithKeySync: chd.accountsWithKeySync });
  const md = createModelsDomain(ctx, {
    realModelMap,
    modelViewOf,
    stripMemberFromLogicalModels,
    lastStatsDay,
    accountsWithKeySync: chd.accountsWithKeySync,
    accountsWithKey: chd.accountsWithKey,
    // 「尝试从上游获取」思考档位:trae/workbuddy/sensenova 的档位只在
    // 各自的目录端点里,得走渠道域这条现成的路。
    chAwaitCatalog: chd.chAwaitCatalog
  });
  const pauth = createPluginAuthDomain(ctx);
  const errTextOf2 = (err) => {
    if (err instanceof Error) return `${err.constructor.name}: ${err.message}`.slice(0, 300);
    return String(err).slice(0, 300);
  };
  const checkinLabelOf = (pid) => providerDisplayName(pid);
  const pluginCheckinRowOf = async (pid) => {
    const binding = ctx.pluginChannelOf?.(pid);
    if (binding === void 0) return null;
    const auth = ctx.pluginAuth;
    if (auth === void 0) return null;
    const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
    if (accounts.length === 0) return null;
    const checkinAccounts = await chd.checkinAccountsOf(pid).catch(() => []);
    const agg = await aggregatePluginCheckinOf(
      checkinAccounts,
      (username) => auth.pluginCheckin(binding.pluginProvider, false, username)
    );
    if (agg.unsupported) return null;
    const rep = agg.representative;
    const allFailed = agg.total > 0 && rep !== null && rep.error !== null && agg.errors === agg.total;
    return {
      provider: pid,
      label: checkinLabelOf(pid),
      supported: true,
      // ⚠️ 只数**启用**账号（停用的死号不进分母）—— 与明细同源。
      accounts: agg.total > 0 ? agg.total : accounts.length,
      // ⚠️ 现在**是**逐账号精确计数了 ⇒ true，前端能显示「2/2 已签」。
      countExact: true,
      checkedIn: agg.checkedIn,
      pending: agg.pending,
      // ⚠️ `credit <= 0` 一律记 null（2026-12-15 用户定案「读不到直接不显示，
      // 而不是显示 0」）：AStudio 今天没弹窗时插件回 `credit: 0`，那是「没领到、
      // 也没读到今天该发多少」，不是「今天发了 0 分」。同文件其它几条签到分支
      // 已经用 `dailyCredit > 0 ? dailyCredit : null` 的写法，这里对齐。
      // ⚠️ 多账号时 = 各**已签**账号积分之和（与 trae 分支同口径：未签的号不计）。
      dailyCredit: agg.credits.length > 0 ? agg.credits.reduce((a, b) => a + b, 0) : null,
      // 各账号今日积分**完全相同**才给单号值（前端显示「值×账号数」）。
      perAccountCredit: agg.credits.length > 1 && new Set(agg.credits).size === 1 ? agg.credits[0] : null,
      streak: rep?.streak_days ?? null,
      reason: rep?.outcome === "ineligible" || rep?.outcome === "inactive" ? rep.message ?? null : null,
      // ⚠️ 只有**全部**账号都失败才把错误挂到整行；个别号失败留在明细里
      // （否则一个死号会让整行看起来「渠道坏了」）。
      error: allFailed ? rep?.error ?? "插件签到查询失败" : null
    };
  };
  const checkinOverviewImpl = async () => {
    const channels = [];
    const cachedChannel = async (provider, fetcher) => {
      const hit = getCachedCheckin(provider);
      if (hit !== void 0) return hit.value;
      let result;
      try {
        result = await fetcher();
      } catch (e) {
        result = {
          provider,
          label: checkinLabelOf(provider),
          supported: true,
          accounts: 0,
          countExact: false,
          checkedIn: null,
          pending: null,
          dailyCredit: null,
          perAccountCredit: null,
          streak: null,
          reason: null,
          error: errTextOf2(e)
        };
      }
      if (result === null) return null;
      setCachedCheckin(provider, result, result.error !== null);
      return result;
    };
    for (const pid of CHECKIN_PROVIDERS) {
      if (pid === "minimax" || pid === "trae" || pid === "codearts") continue;
      const pdef = ctx.registry.getProvider(pid);
      const protocol = pdef?.protocol?.toLowerCase() ?? "";
      const pluginRow = await pluginCheckinRowOf(pid);
      if (pluginRow !== null) {
        const row = await cachedChannel(pid, async () => pluginRow);
        if (row !== null) channels.push(row);
        continue;
      }
      if (!pdef || !checkinSupported(protocol)) {
        continue;
      }
      {
        const row = await cachedChannel(pid, async () => {
          const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
          if (accounts.length === 0) return null;
          try {
            const st = await chd.methods.checkinStatus(pid);
            const claimed = st.checked_in === true || st.did_checked_in === true ? true : st.checked_in === false || st.did_checked_in === false ? false : null;
            return {
              provider: pid,
              label: checkinLabelOf(pid),
              supported: true,
              accounts: accounts.length,
              countExact: false,
              checkedIn: claimed === null ? null : claimed ? 1 : 0,
              pending: claimed === null ? null : claimed ? 0 : 1,
              dailyCredit: st.daily_credit ?? st.today_credit ?? null,
              perAccountCredit: null,
              streak: st.streak_days ?? null,
              reason: st.reason ?? null,
              error: st.error ?? null
            };
          } catch (e) {
            return {
              provider: pid,
              label: checkinLabelOf(pid),
              supported: true,
              accounts: accounts.length,
              countExact: false,
              checkedIn: null,
              pending: null,
              dailyCredit: null,
              perAccountCredit: null,
              streak: null,
              reason: null,
              error: errTextOf2(e)
            };
          }
        });
        if (row !== null) channels.push(row);
      }
    }
    if (ctx.registry.getProvider("codearts")) {
      const row = await cachedChannel("codearts", async () => {
        const accounts = await chd.methods.getChannelAccounts("codearts").catch(() => []);
        if (accounts.length === 0) return null;
        const rows = await ctx.vault.list("codearts");
        let checkedIn = 0;
        let pending = 0;
        let dailyCredit = 0;
        let error = null;
        let reason = null;
        const credits = [];
        for (const acc of accounts) {
          const full = rows.find((r) => r.username === acc.label);
          const raw = full?.raw ?? {};
          const accessKey = typeof raw["accessKey"] === "string" ? raw["accessKey"] : "";
          const secretKey = typeof raw["secretKey"] === "string" ? raw["secretKey"] : "";
          if (accessKey === "" || secretKey === "") {
            error = error ?? `账号 ${acc.label} 缺少 accessKey/secretKey`;
            continue;
          }
          try {
            const res = await codeartsIdeCheckin(
              {
                accessKey,
                secretKey,
                ...typeof raw["securityToken"] === "string" && raw["securityToken"] !== "" ? { securityToken: raw["securityToken"] } : {},
                ...typeof raw["domainId"] === "string" && raw["domainId"] !== "" ? { domainId: raw["domainId"] } : {},
                label: acc.label
              },
              { confirm: false }
            );
            if (res.code === -1 && /没有签到活动/.test(res.message)) {
              reason = reason ?? "该渠道当前没有签到活动";
              continue;
            }
            if (res.code === -1) {
              if (res.credit > 0) {
                credits.push(res.credit);
                dailyCredit += res.credit;
              }
              if (res.already) checkedIn += 1;
              else {
                pending += 1;
                reason = reason ?? `今日可领取${res.credit > 0 ? ` ${res.credit} 积分` : ""}(未签)`;
              }
              continue;
            }
            if (!res.already && res.code !== 0) {
              error = error ?? res.message;
              continue;
            }
            if (res.already) {
              checkedIn += 1;
              reason = reason ?? res.message;
            } else pending += 1;
            if (res.credit > 0) {
              credits.push(res.credit);
              dailyCredit += res.credit;
            }
          } catch (e) {
            error = error ?? errTextOf2(e);
          }
        }
        return {
          provider: "codearts",
          label: checkinLabelOf("codearts"),
          supported: true,
          accounts: accounts.length,
          countExact: true,
          checkedIn,
          pending,
          dailyCredit: dailyCredit > 0 ? dailyCredit : null,
          perAccountCredit: credits.length > 1 && new Set(credits).size === 1 ? credits[0] : null,
          streak: null,
          reason,
          error
        };
      });
      if (row !== null) channels.push(row);
    }
    if (ctx.registry.getProvider("trae")) {
      const row = await cachedChannel("trae", async () => {
        const accounts = await chd.methods.getChannelAccounts("trae").catch(() => []);
        if (accounts.length === 0) return null;
        let error = null;
        const readings = [];
        for (const acc of accounts) {
          const st = await chd.methods.checkinStatus("trae", acc.index).catch((e) => {
            error = errTextOf2(e);
            return null;
          });
          if (st === null) continue;
          if (st.error) {
            error = error ?? st.error;
            continue;
          }
          const points = st.daily_credit ?? st.today_credit ?? 0;
          const claimed = st.checked_in === true ? true : st.checked_in === false ? false : null;
          readings.push({
            checkedIn: claimed,
            points: claimed === true && points > 0 ? points : null
          });
        }
        const agg = aggregateTraeCheckin(readings);
        return {
          provider: "trae",
          label: checkinLabelOf("trae"),
          supported: true,
          accounts: accounts.length,
          // ⚠️ 2026-12-16 改回 **countExact:true**(用户需求「trae 支持多账号后
          // 更新显示签到账号数」)。
          //
          // 旧决策(2026-11-11 用户定案)写死 countExact:false / perAccountCredit:null,
          // 理由是「trae 按**设备**放行每日签到,同机多账号一天只能签上一个,
          // 显示 1/2 只会让人以为再点点就好了」。
          //
          // 这个理由的前提已不成立:同日上线的 `trae.checkin.derived_device_id`
          // 开关(默认关)开启后,签到接口按「本机号+账号」派生互异设备号 ——
          // 同机多个账号**可以各自签上**。于是「1/2」变成一个可修的提示而不是
          // 永远补不上的洞;与 workbuddy / minimax 同口径(精确计数 + 单账号
          // 积分相同才给 ×N)。开关关闭时多账号多半只签上 1 个,比例照实显示
          // 「1/2 已签」—— 这也是默认关闭下的诚实读数,而不是谎报「已签」。
          countExact: true,
          checkedIn: agg.checkedIn,
          pending: agg.pending,
          dailyCredit: agg.dailyCredit,
          // 各已签账号今日额度完全相同才给单号值(前端显示 `今日 100×2`),
          // 与 minimax / codearts / 插件渠道同一口径。
          perAccountCredit: agg.perAccountCredit,
          streak: null,
          // 设备限制:不在界面上解释(2026-11-18 用户定案:签到行只显示
          // 「是否签到 + 积分」,解释性文案一律不写)。签没签上已经由
          // checkedIn 表达,不再作为 reason 展示。
          reason: null,
          error
        };
      });
      if (row !== null) channels.push(row);
    }
    if (ctx.registry.getProvider("minimax")) {
      const row = await cachedChannel("minimax", async () => {
        const summaries = await ctx.vault.list("minimax");
        let checkedIn = 0;
        let pending = 0;
        let dailyCredit = 0;
        let error = null;
        const perAccountPoints = [];
        for (const s of summaries) {
          const bound = await minimaxAccountFor(ctx.vault, "minimax", s.username);
          if (bound === null) {
            error = error ?? `账号 ${s.username} 没有可用令牌`;
            continue;
          }
          try {
            const panel2 = await minimaxSigninStatus(bound.account, {
              timeoutMs: MINIMAX_QUOTA_TIMEOUT_MS,
              ...bound.httpOptions
            });
            const points = panelTodayPoints(panel2);
            if (points > 0) {
              dailyCredit += points;
              perAccountPoints.push(points);
            }
            if (panelClaimedToday(panel2)) checkedIn += 1;
            else pending += 1;
          } catch (e) {
            error = errTextOf2(e);
          }
        }
        return {
          provider: "minimax",
          label: checkinLabelOf("minimax"),
          supported: true,
          accounts: summaries.length,
          countExact: true,
          checkedIn,
          pending,
          dailyCredit: dailyCredit > 0 ? dailyCredit : null,
          // 多账号且各账号积分完全一致 → 给统一单账号值(前端显示 `400×2`)
          perAccountCredit: perAccountPoints.length > 1 && new Set(perAccountPoints).size === 1 ? perAccountPoints[0] : null,
          streak: null,
          reason: null,
          error
        };
      });
      if (row !== null) channels.push(row);
    }
    return { channels };
  };
  const pluginChannelIds = () => {
    const ids = /* @__PURE__ */ new Set();
    for (const p of ctx.registry.listProvidersByProtocol("plugin")) ids.add(p.id);
    const raw = ctx.db.setting.get("plugin.providers")?.v;
    if (raw) {
      try {
        const parsed = JSON.parse(raw);
        if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
          for (const [id, value] of Object.entries(parsed)) {
            if (!value || typeof value !== "object" || Array.isArray(value)) continue;
            const spec = value.spec;
            if (typeof spec !== "string" || spec.trim() === "") continue;
            if (!existsSync8(spec.trim())) continue;
            ids.add(id);
          }
        }
      } catch {
      }
    }
    return [...ids].sort();
  };
  const channelOverviewImpl = async () => {
    const cards = [];
    const accountsOfProvider = async (pid) => {
      const out = [];
      let live = null;
      try {
        live = new Set((await ctx.vault.list(pid)).map((c) => c.username));
      } catch {
        live = null;
      }
      for (const acc of ctx.registry.listAccounts(pid)) {
        const [, username] = splitRef(acc.credentialRef);
        if (live !== null && !live.has(username)) continue;
        const cached2 = chd.chQuotaCache.get(`${pid}/${username}`);
        const snap = cached2?.snapshot ?? null;
        out.push({
          label: username,
          left: snap?.remaining ?? null,
          // ⚠️ 探测失败时 remaining 也是 null —— 带上 error 让卡头能显示「为什么
          // 没数」（未采集 ≠ 登录失效，用户分不清这两个）。
          error: snap?.error ?? null,
          expiresAtMs: snap?.expires_at ? snap.expires_at * 1e3 : null,
          // trae/workbuddy 的到期来自上游包里真实到期(minimax 走自己的分支)
          expiresEstimated: false,
          fetchedAtMs: cached2?.fetchedAtMs ?? 0
        });
      }
      return out;
    };
    for (const pid of ["trae", "workbuddy"]) {
      const accounts = await accountsOfProvider(pid);
      cards.push({
        provider: pid,
        label: checkinLabelOf(pid),
        // 渠道开关真源 = DSH 子组件的 live 值(2026-12-06 定案,无 setting 镜像):
        // false 时前端不渲染这张卡(子组件关了,渠道页就不该再挂一行)。
        enabled: ctx.isChannelEnabled(pid),
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    {
      const accounts = await accountsOfProvider("minimax");
      cards.push({
        provider: "minimax",
        label: checkinLabelOf("minimax"),
        enabled: ctx.isChannelEnabled("minimax"),
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    {
      const accounts = await accountsOfProvider("codearts");
      cards.push({
        provider: "codearts",
        label: checkinLabelOf("codearts"),
        enabled: ctx.isChannelEnabled("codearts"),
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    {
      const accounts = await accountsOfProvider("astudio");
      cards.push({
        provider: "astudio",
        label: checkinLabelOf("astudio"),
        enabled: ctx.isChannelEnabled("astudio"),
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    {
      const cached2 = new Map(
        snn.methods.sensenovaQuotaCached().map((c) => [c.username, c])
      );
      let sensenovaLive = null;
      try {
        sensenovaLive = new Set((await ctx.vault.list("sensenova")).map((c) => c.username));
      } catch {
        sensenovaLive = null;
      }
      const names = ctx.registry.listAccounts("sensenova").map((acc) => splitRef(acc.credentialRef)[1]).filter((u) => sensenovaLive === null || sensenovaLive.has(u));
      const known = new Set(names);
      const labels = [...names, ...[...cached2.keys()].filter((u) => !known.has(u))];
      const accounts = labels.map((username) => {
        const pluginCached = chd.chQuotaCache.get(`sensenova/${username}`);
        if (pluginCached !== void 0) {
          return {
            label: username,
            left: pluginCached.snapshot.remaining,
            // 同一口径：插件路径的探测失败（耐插串）也带上 error。
            error: pluginCached.snapshot.error ?? null,
            expiresAtMs: pluginCached.snapshot.expires_at ? pluginCached.snapshot.expires_at * 1e3 : null,
            expiresEstimated: false,
            fetchedAtMs: pluginCached.fetchedAtMs
          };
        }
        const hit = cached2.get(username);
        const pool = generalPoolSummary(hit?.quota.pools ?? null);
        const resetAt = pool?.bindingWindow === "w5" ? pool.w5ResetAt : pool?.bindingWindow === "w7" ? pool.w7ResetAt : null;
        return {
          label: username,
          left: pool?.remaining ?? null,
          // ⚠️ 原生回落路径的 `SensenovaQuota` **没有 error 字段**（失败就是 quota
          // 为 null）⇒ 这里给 null（不是「有错」，是「读不到」）。插件分支那边
          // 有真实的 `snapshot.error`（见上方）。
          error: null,
          expiresAtMs: resetAt ? resetAt * 1e3 : null,
          expiresEstimated: false,
          fetchedAtMs: hit?.fetchedAtMs ?? 0
        };
      });
      cards.push({
        provider: "sensenova",
        label: checkinLabelOf("sensenova"),
        enabled: ctx.isChannelEnabled("sensenova"),
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    for (const pid of pluginChannelIds()) {
      const accounts = await accountsOfProvider(pid);
      cards.push({
        provider: pid,
        // 人话名:未登记的 provider 原样返回 id(不编名),如 "workrally"。
        label: checkinLabelOf(pid),
        enabled: true,
        signedIn: accounts.length > 0,
        accounts,
        note: null
      });
    }
    return { cards };
  };
  const panel = {
    // ── 总览 ───────────────────────────────────────────────────────────────
    ...chd.methods,
    ...snn.methods,
    ...md.methods,
    ...od.methods,
    // 插件登录(magpie auth.methods):转发宿主窄槽,未注入时如实报能力不可用。
    ...pauth.methods,
    // ── 脱敏观测（只读；数据来自进程内的 ring buffer，不落盘、不含原值）──
    getRedactStats: async (limit) => {
      const { defaultRedactStats } = await import("./api-keys-QLWJXNPM.js");
      const requests = defaultRedactStats.recent(limit);
      return { requests, count: requests.length };
    },
    // ── 签到总览 / 一键全部签到(总览页「每日签到」卡)────────────────────
    checkinOverview: () => checkinOverviewImpl(),
    channelOverview: () => channelOverviewImpl(),
    /**
     * 调度排序诊断（只读）：某个逻辑模型**真实**的成员排序 + 账号行序。
     *
     * 为什么要有它：「路由不对」这类问题从请求日志只能看到「最后选了谁」，
     * 看不到「为什么它排第一」。而 `chQuotaCache` 是模块级缓存，独立脚本
     * 新起进程读到的是空表 —— 必须在**运行中的进程**里看才准。
     */
    getSchedulerPlan: async (logicalName) => {
      await ctx.awaitQuota?.();
      const now = Math.floor(Date.now() / 1e3);
      const plan = ctx.scheduler.planMembers(logicalName, { now, force: true });
      const chain = ctx.scheduler.chain(logicalName);
      return {
        logical_model: logicalName,
        at: now,
        members: plan.map((m) => ({
          provider: m.provider,
          model: m.model,
          expires_at: m.expiresAt,
          expires_at_local: m.expiresAt ? new Date(m.expiresAt * 1e3).toLocaleString("zh-CN") : null,
          reason: m.reason,
          priority: m.priority,
          free: m.free
        })),
        // 账号层：chain 的行序就是实际选账号的顺序
        accounts: chain.map((item, i) => ({
          position: i + 1,
          provider: item.endpoint.provider,
          model: item.endpoint.model,
          username: item.endpoint.username,
          endpoint_id: item.endpoint.endpointId
        })),
        // 调度器读到的额度键（判断「是不是没数据」最直接）
        quota_keys: Object.keys(ctx.scheduler["repo"]?.quotas?.() ?? {}).sort()
      };
    },
    checkinAll: async (confirm) => {
      const confirmOn = confirm === true;
      const parts = [];
      let anyOk = false;
      const failedDetails = [];
      for (const pid of CHECKIN_PROVIDERS) {
        const pdef = ctx.registry.getProvider(pid);
        const protocol = pdef?.protocol?.toLowerCase() ?? "";
        const inScope = inCheckinScope(
          {
            providerExists: pdef !== void 0,
            protocol,
            pluginBound: ctx.pluginChannelOf?.(pid) !== void 0
          },
          checkinSupported
        );
        if (!inScope) continue;
        const accounts = await chd.methods.getChannelAccounts(pid).catch(() => []);
        if (accounts.length === 0) continue;
        try {
          const r = await chd.methods.checkinClaim(pid, confirmOn);
          if (r.unsupported === true) continue;
          if (r.ok) {
            anyOk = true;
          } else {
            failedDetails.push(`${checkinLabelOf(pid)}：${r.message ?? "签到失败（上游未给原因）"}`);
          }
          parts.push(`${checkinLabelOf(pid)}:${r.message ?? (r.ok ? "签到完成" : "签到失败")}`);
        } catch (e) {
          failedDetails.push(`${checkinLabelOf(pid)}：${errTextOf2(e)}`);
          parts.push(`${checkinLabelOf(pid)}:${errTextOf2(e)}`);
        }
      }
      invalidateCheckinCache();
      const channels = (await checkinOverviewImpl()).channels;
      let message;
      if (failedDetails.length > 0) {
        message = failedDetails.join("；");
      } else if (parts.length === 0) {
        message = "没有可签到的渠道(未配置或没有账号)";
      } else {
        message = "";
      }
      return {
        ok: anyOk,
        message,
        channels
      };
    }
    // ── 用量 ───────────────────────────────────────────────────────────────
    // ── 逻辑模型 ───────────────────────────────────────────────────────────
    // ⚠️ 逻辑模型唯一真源 = db.logical_model(用户指示:删除后必须从页面消失、
    // 调度必须跟着 db 走;没有任何 JSON 播种源)。
    // ── 模型总览(部署) ──────────────────────────────────────────────────────
    // ── 供应商(其他供应商) ──────────────────────────────────────────────────
    // ── 设置 ────────────────────────────────────────────────────────────────
    // ── 请求日志 ────────────────────────────────────────────────────────────
    // ── 旧兼容方法 ──────────────────────────────────────────────────────────
  };
  return { panel, snRepairKey: snn.snRepairKey };
}
function dispatchPanel(panel, method, args) {
  const a = args ?? [];
  switch (method) {
    // 总览
    case "getStatus":
      return panel.getStatus();
    case "getRuntime":
      return panel.getRuntime();
    // 网关运维:重启入口只在托盘菜单,面板不暴露(用户定案 m03639)
    // case "restartGateway": return panel.restartGateway();
    // 用量
    case "getUsageHistory":
      return panel.getUsageHistory(
        String(a[0] ?? "all"),
        String(a[1] ?? "day"),
        String(a[2] ?? "model"),
        String(a[3] ?? "all")
      );
    // 逻辑模型
    case "getLogicalModels":
      return panel.getLogicalModels();
    case "writeLogicalModel":
      return panel.writeLogicalModel(a[0] ?? {});
    case "removeLogicalModel":
      return panel.removeLogicalModel(String(a[0] ?? ""));
    // 模型总览(部署)
    case "getDeployments":
      return panel.getDeployments();
    case "setDeploymentExposure":
      return panel.setDeploymentExposure(
        String(a[0] ?? ""),
        String(a[1] ?? "all"),
        Boolean(a[2]),
        a[3] == null ? void 0 : Number(a[3])
      );
    case "setDeploymentReasoning":
      return panel.setDeploymentReasoning(
        String(a[0] ?? ""),
        Array.isArray(a[1]) ? a[1].map((v) => String(v ?? "")) : null,
        a[2] === void 0 || a[2] === null ? null : Boolean(a[2])
      );
    case "fetchDeploymentReasoning":
      return panel.fetchDeploymentReasoning(String(a[0] ?? ""));
    // 供应商(其他供应商)
    case "getModelProviders":
      return panel.getModelProviders();
    case "upsertModelProvider":
      return panel.upsertModelProvider(
        String(a[0] ?? ""),
        a[1] === void 0 || a[1] === null ? null : String(a[1]),
        String(a[2] ?? "openai"),
        a[3] === void 0 || a[3] === null ? void 0 : String(a[3]),
        Array.isArray(a[4]) ? a[4].map((v) => String(v ?? "")) : void 0
      );
    case "removeModelProvider":
      return panel.removeModelProvider(String(a[0] ?? ""));
    case "fetchModels":
      return panel.fetchModels(
        String(a[0] ?? ""),
        a[1] === void 0 ? void 0 : Boolean(a[1]),
        a[2] ?? null
      );
    case "setModelExposure":
      return panel.setModelExposure(String(a[0] ?? ""), String(a[1] ?? ""), Boolean(a[2]));
    case "checkModels":
      return panel.checkModels(a[0] === void 0 ? void 0 : String(a[0]));
    case "getMetrics":
      return panel.getMetrics(a[0] === void 0 ? void 0 : Number(a[0]));
    case "checkModel":
      return panel.checkModel(String(a[0] ?? ""), String(a[1] ?? ""));
    case "getSensenovaAccounts":
      return panel.getSensenovaAccounts();
    case "getQuota":
      return panel.getQuota();
    // 渠道页(Trae / WorkBuddy)
    case "getProviderPage":
      return panel.getProviderPage(String(a[0] ?? ""), a[1] === void 0 ? void 0 : Boolean(a[1]));
    case "getChannelAccounts":
      return panel.getChannelAccounts(String(a[0] ?? ""));
    case "checkinStatus":
      return panel.checkinStatus(
        String(a[0] ?? ""),
        a[1] === void 0 || a[1] === null ? void 0 : Number(a[1])
      );
    case "checkinClaim":
      return panel.checkinClaim(
        String(a[0] ?? ""),
        Boolean(a[1]),
        a[2] === void 0 ? void 0 : Number(a[2])
      );
    case "checkinOverview":
      return panel.checkinOverview();
    case "checkinAll":
      return panel.checkinAll(Boolean(a[0]));
    case "channelOverview":
      return panel.channelOverview();
    case "getSchedulerPlan":
      return panel.getSchedulerPlan(String(a[0] ?? ""));
    case "refreshStatus":
      return panel.refreshStatus(String(a[0] ?? ""));
    case "refreshRun":
      return panel.refreshRun(
        String(a[0] ?? ""),
        Boolean(a[1]),
        a[2] === void 0 ? void 0 : Number(a[2])
      );
    case "syncChannel":
      return panel.syncChannel(String(a[0] ?? ""), a[1] === void 0 ? void 0 : Boolean(a[1]));
    // ⚠️ 拆分后的额度通道(2026-11-07):打开页面/点刷新只刷额度,不再隐式拉目录或签到。
    case "syncChannelQuota":
      return panel.syncChannelQuota(String(a[0] ?? ""), a[1] === void 0 ? void 0 : Boolean(a[1]));
    // ⚠️ 拆开后的模型目录:展开渠道卡片才拉,不刷额度、不签到。
    case "syncChannelCatalog":
      return panel.syncChannelCatalog(String(a[0] ?? ""), a[1] === void 0 ? void 0 : Boolean(a[1]));
    // ⚠️ 打开渠道页的批量额度刷新(对所有有额度能力的渠道各自跑额度段)。
    case "syncAllQuota":
      return panel.syncAllQuota(a[0] === void 0 ? void 0 : Boolean(a[0]));
    case "setChannelModels":
      return panel.setChannelModels(
        String(a[0] ?? ""),
        Array.isArray(a[1]) ? a[1] : []
      );
    // 单行实时保存(用户 2026-10-31 定案:四页删掉保存按钮,改成就地落库)
    case "setChannelModel":
      return panel.setChannelModel(String(a[0] ?? ""), a[1] ?? {});
    // 客户端路径
    case "getClientPaths":
      return panel.getClientPaths();
    case "saveClientPath":
      return panel.saveClientPath(String(a[0] ?? ""), String(a[1] ?? ""));
    case "detectClientPath":
      return panel.detectClientPath(String(a[0] ?? ""));
    case "discoverChannelAccounts":
      return panel.discoverChannelAccounts(String(a[0] ?? ""));
    case "adoptChannelAccount":
      return panel.adoptChannelAccount(
        String(a[0] ?? ""),
        String(a[1] ?? ""),
        String(a[2] ?? ""),
        a[3] === void 0 ? void 0 : String(a[3]),
        // 第五参 = 发现阶段的身份字段(2026-11-09):不传就退回「只有 3 个键」的
        // 残缺凭据,签到时上游会持续回 9074。
        a[4] !== null && typeof a[4] === "object" && !Array.isArray(a[4]) ? a[4] : void 0
      );
    // 设置
    case "getSettings":
      return panel.getSettings();
    case "saveSettings":
      return panel.saveSettings(a[0] ?? {});
    // Bot 配置(独立 bot_setting 表)
    case "getBotSettings":
      return panel.getBotSettings();
    case "saveBotSettings":
      return panel.saveBotSettings(a[0] ?? {});
    // Bot 绑定表(bot-bindings.json 唯一真源,面板只做编辑)
    case "getBotBindings":
      return panel.getBotBindings();
    case "saveBotBindings":
      return panel.saveBotBindings(Array.isArray(a[0]) ? a[0] : []);
    case "searchBotSessions":
      return panel.searchBotSessions(String(a[0] ?? ""), a[1] === void 0 ? void 0 : Number(a[1]));
    // SL 好友/群列表(会话绑定与通知目标共用;连接不可用时 connected=false+error)
    case "listBotTargets":
      return panel.listBotTargets();
    // 刷新昵称（用户 2026-12-02 23:24 定案：强制回查 bot_identity，忽略 TTL）
    case "refreshBotIdentities":
      return panel.refreshBotIdentities();
    // 一键创建会话（创建+只保存当前 route）/ 文件库（用户 2026-11-30 定案）
    case "createAndBindBotSession":
      return panel.createAndBindBotSession(a[0] ?? {});
    case "bindBotSession":
      return panel.bindBotSession(a[0] ?? {});
    case "listBotWorkspaces":
      return panel.listBotWorkspaces();
    case "listBotFiles":
      return panel.listBotFiles(a[0] ?? "persona");
    // 自动签到名单展示（batch5 §C2：只读，不触发上游请求）
    case "getBotSigninAccounts":
      return panel.getBotSigninAccounts();
    // 候选账号全量列表（用户 m17060 / task-37）：只读，供带搜索框的选择器使用
    case "getBotSigninCandidateAccounts":
      return panel.getBotSigninCandidateAccounts();
    // 自动签到名单保存（用户 2026-12-02 定案：写数据文件，sign-all.mjs 直接读）
    case "saveSigninLtuids":
      return panel.saveSigninLtuids(a[0] ?? []);
    // 删除签到账号（用户 m17546 定案 / task-57）：写 Yunzai 库，不可逆
    case "deleteSigninAccount":
      return panel.deleteSigninAccount(String(a[0] ?? ""));
    case "importBotFile":
      return panel.importBotFile(
        a[0] ?? "persona",
        String(a[1] ?? ""),
        String(a[2] ?? "")
      );
    case "renameBotFile":
      return panel.renameBotFile(
        a[0] ?? "persona",
        String(a[1] ?? ""),
        String(a[2] ?? "")
      );
    case "deleteBotFile":
      return panel.deleteBotFile(a[0] ?? "persona", String(a[1] ?? ""));
    case "readBotFileText":
      return panel.readBotFileText(
        String(a[0] ?? ""),
        a[1] === "persona" || a[1] === "prompt" ? a[1] : void 0
      );
    // 提示音试听资产（用户 2026-12-02 报「桌面应用里无法试听」修复）：
    // dsh-app:// 协议下根相对路径不转发 webServer 路由，改走 API 取字节。
    case "readChimeAsset":
      return panel.readChimeAsset(a[0] ?? {});
    case "commandPanelState":
      return panel.commandPanelState();
    case "syncCommandPanel":
      return panel.syncCommandPanel();
    // 请求日志
    case "getRequestLog":
      return panel.getRequestLog();
    case "setRequestLog":
      return panel.setRequestLog(a[0] ?? {});
    case "getRedactStats":
      return panel.getRedactStats(a[0] === void 0 ? void 0 : Number(a[0]));
    // SenseNova
    case "getSensenovaStatus":
      return panel.getSensenovaStatus();
    case "getSensenovaModels":
      return panel.getSensenovaModels();
    case "setSensenovaExposure":
      return panel.setSensenovaExposure(String(a[0] ?? ""), String(a[1] ?? ""), Boolean(a[2]));
    case "sensenovaRefresh":
      return panel.sensenovaRefresh(
        a[0] === void 0 ? void 0 : Boolean(a[0]),
        a[1] !== null && typeof a[1] === "object" ? a[1] : void 0
      );
    case "sensenovaLogin":
      return panel.sensenovaLogin(
        String(a[0] ?? ""),
        a[1] === null ? null : String(a[1] ?? ""),
        String(a[2] ?? ""),
        a[3] === void 0 ? true : Boolean(a[3])
      );
    case "sensenovaSavePassword":
      return panel.sensenovaSavePassword(String(a[0] ?? ""), String(a[1] ?? ""), String(a[2] ?? ""));
    case "sensenovaRefetchKey":
      return panel.sensenovaRefetchKey(String(a[0] ?? ""));
    case "sensenovaAddAccount":
      return panel.sensenovaAddAccount(
        String(a[0] ?? ""),
        a[1] === void 0 ? void 0 : String(a[1]),
        a[2] === void 0 ? void 0 : String(a[2])
      );
    case "sensenovaRemoveAccount":
      return panel.sensenovaRemoveAccount(String(a[0] ?? ""));
    // 数据目录
    case "getDataDir":
      return panel.getDataDir();
    // 旧兼容(保留,防止旧调用点炸)
    case "listProviders":
      return panel.listProviders();
    case "setAccountEnabled":
      return panel.setAccountEnabled(String(a[0] ?? ""), Number(a[1]), Boolean(a[2]));
    case "getRecentRequests":
      return panel.getRecentRequests(a[0] === void 0 ? void 0 : Number(a[0]));
    // (case "ttftOffState" / "setTtftOffManual" 已随 fast-due-first 策略于
    //  2026-12-12 移除;旧调用点会落到 default 的「未知面板方法」。)
    case "getSessionCurrentRoute":
      return panel.getSessionCurrentRoute(String(a[0] ?? ""), a[1] === void 0 ? void 0 : String(a[1]));
    case "getRequestLogStatus":
      return panel.getRequestLogStatus();
    case "getUsageSummary":
      return panel.getUsageSummary();
    // 插件登录（magpie auth.methods，Phase 1）：code 参数对 oauth+auto 的会话
    // 没意义，面板可不传 —— 宿主按会话状态如实处理。
    case "pluginMethods":
      return panel.pluginMethods(String(a[0] ?? ""));
    case "pluginLogin":
      return panel.pluginLogin(
        String(a[0] ?? ""),
        Number(a[1] ?? 0),
        a[2] !== null && typeof a[2] === "object" && !Array.isArray(a[2]) ? a[2] : {}
      );
    case "pluginLoginCallback":
      return panel.pluginLoginCallback(String(a[0] ?? ""), a[1] === void 0 || a[1] === null ? void 0 : String(a[1]));
    case "pluginLoginCancel":
      return panel.pluginLoginCancel(String(a[0] ?? ""));
    case "pluginLoginStatus":
      return panel.pluginLoginStatus(String(a[0] ?? ""));
    // 可选账号参数（task-24）：第二参是账号（secret 或 username），空串按未传处理。
    case "pluginModels": {
      const acct = a[1] === void 0 || a[1] === null ? "" : String(a[1]);
      return panel.pluginModels(String(a[0] ?? ""), acct === "" ? void 0 : acct);
    }
    case "pluginUsage": {
      const acct = a[1] === void 0 || a[1] === null ? "" : String(a[1]);
      return panel.pluginUsage(String(a[0] ?? ""), acct === "" ? void 0 : acct);
    }
    case "pluginAction": {
      const acct = a[2] === void 0 || a[2] === null ? "" : String(a[2]);
      return panel.pluginAction(String(a[0] ?? ""), String(a[1] ?? ""), acct === "" ? void 0 : acct);
    }
    case "pluginAccounts":
      return panel.pluginAccounts(String(a[0] ?? ""));
    // 签到（task-24 顺带）：第三参是可选账号（secret/username），空串按未传。
    case "pluginCheckin": {
      const acct = a[2] === void 0 || a[2] === null ? "" : String(a[2]);
      const claim = a[1] === true || a[1] === "true";
      return panel.pluginCheckin(String(a[0] ?? ""), claim, acct === "" ? void 0 : acct);
    }
    case "pluginReload":
      return panel.pluginReload();
    default:
      return Promise.resolve({ ok: false, message: "未知面板方法" });
  }
}

// panel/menu-read.ts
function asRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value) ? value : null;
}
function extractMenuItems(resp) {
  const root = asRecord(resp);
  if (root === null) return [];
  const candidates = [root.menu, asRecord(root.menu)?.items, root.data, asRecord(root.data)?.menu, asRecord(root.data)?.items];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    const rec = asRecord(candidate);
    if (rec !== null && Array.isArray(rec.items)) return rec.items;
  }
  return [];
}
function toMenuItemView(raw) {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const name = typeof rec.name === "string" ? rec.name : "";
  const type = typeof rec.type === "string" ? rec.type : "";
  let detail = "";
  if (type === "send_message") {
    if (typeof rec.send_message === "string") detail = rec.send_message;
    else {
      const sm = asRecord(rec.send_message);
      if (sm !== null && typeof sm.content === "string") detail = sm.content;
    }
  } else if (type === "switch") {
    const sw = asRecord(rec.switch);
    if (sw !== null) {
      const switchId = typeof sw.switch_id === "string" ? sw.switch_id : "";
      const def = sw.default === true ? "1" : "0";
      detail = switchId === "" ? `default=${def}` : `${switchId}=${def}`;
    }
  } else if (type === "link") {
    if (typeof rec.link === "string") detail = rec.link;
    else {
      const link = asRecord(rec.link);
      if (link !== null && typeof link.url === "string") detail = link.url;
    }
  }
  return { name: name === "" ? "（未命名）" : name, type: type === "" ? "unknown" : type, detail };
}
function projectGatewayMenu(resp) {
  const items = extractMenuItems(resp).map(toMenuItemView).filter((v) => v !== null);
  return { count: items.length, items };
}
function extractPanelRecords(resp) {
  const root = asRecord(resp);
  if (root === null) return [];
  const list = Array.isArray(root.records) ? root.records : [];
  return list.map(asRecord).filter((r) => r !== null);
}
function toPanelView(raw) {
  const id = typeof raw.panel_id === "string" ? raw.panel_id : "";
  if (id === "") return null;
  const embedded = asRecord(raw.panel);
  const remark = typeof raw.remark === "string" ? raw.remark : embedded !== null && typeof embedded.remark === "string" ? embedded.remark : "";
  const name = embedded !== null && typeof embedded.name === "string" ? embedded.name : "";
  const items = embedded !== null && Array.isArray(embedded.items) ? embedded.items.length : 0;
  return { id, remark, name, itemCount: items };
}
function projectGatewayPanels(panels) {
  const out = [];
  for (const entry of panels ?? []) {
    const rec = asRecord(entry);
    if (rec === null) continue;
    const scope = typeof rec.scope === "string" && rec.scope !== "" ? rec.scope : "unknown";
    if (typeof rec.error === "string" && rec.error !== "") {
      out.push({ scope, count: 0, items: [], error: rec.error });
      continue;
    }
    const items = extractPanelRecords(rec.resp).map(toPanelView).filter((v) => v !== null);
    out.push({ scope, count: items.length, items });
  }
  return out;
}

// src/bot-menu.ts
async function readGatewayMenu(deps) {
  let token = typeof deps.token === "string" ? deps.token.trim() : "";
  if (token === "" && typeof deps.getToken === "function") {
    try {
      token = String(await deps.getToken() ?? "").trim();
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      return {
        menu: { error: `取 token 失败：${reason}` },
        panels: []
      };
    }
  }
  if (token === "") {
    return {
      menu: { error: "未提供 access_token（token / getToken 均缺失）" },
      panels: []
    };
  }
  const headers = { Authorization: `QQBot ${token}` };
  let menu;
  try {
    menu = await deps.fetchJson(menuUrl(), { method: "GET", headers });
    const err = menuErrorOf(menu);
    if (err !== null) menu = { error: `菜单读取失败 ${err.code} ${err.message}`.trim() };
  } catch (err) {
    menu = { error: err instanceof Error ? err.message : String(err) };
  }
  const scopes = deps.scopes ?? QQBOT_PANEL_SCOPES;
  const panels = [];
  for (const scope of scopes) {
    const s = String(scope).trim();
    try {
      const resp = await deps.fetchJson(panelListUrl(s), {
        method: "GET",
        headers
      });
      const err = menuErrorOf(resp);
      if (err !== null) panels.push({ scope: s, error: `面板列表接口错误 ${err.code} ${err.message}`.trim() });
      else panels.push({ scope: s, resp });
    } catch (err) {
      panels.push({ scope: s, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { menu, panels };
}

// src/bot-assets.ts
import {
  existsSync as existsSync9,
  lstatSync,
  mkdirSync as mkdirSync3,
  copyFileSync,
  readFileSync as readFileSync7,
  readdirSync as readdirSync3,
  renameSync,
  rmSync,
  statSync as statSync5,
  writeFileSync as writeFileSync3
} from "node:fs";
import { dirname as dirname3, isAbsolute, join as join10 } from "node:path";
import { fileURLToPath as fileURLToPath2 } from "node:url";
var FILE_DIR = { persona: "personas", audio: "audio", prompt: "prompts" };
var FILE_EXTS = {
  persona: [".md", ".markdown", ".txt"],
  audio: [".mp3", ".wav", ".ogg", ".m4a", ".flac"],
  prompt: [".md", ".markdown", ".txt"]
};
var FILE_KINDS = Object.keys(FILE_DIR);
function isFileKind(value) {
  return FILE_KINDS.includes(value);
}
function botFileDir(kind, env = process.env) {
  return join10(asOneHome(env), FILE_DIR[kind]);
}
function botFileRelName(kind, name) {
  return `${FILE_DIR[kind]}/${name}`;
}
function safeFileName(name) {
  const value = String(name ?? "").trim();
  return value !== "" && value !== "." && value !== ".." && !/[\\/]/.test(value) && !value.startsWith(".") && !/\.\./.test(value);
}
function extAllowed(kind, name) {
  const lower = name.toLowerCase();
  return FILE_EXTS[kind].some((ext) => lower.endsWith(ext));
}
function listBotFiles(kind, env = process.env) {
  if (!isFileKind(kind)) return [];
  try {
    const dir = botFileDir(kind, env);
    return readdirSync3(dir).filter((name) => {
      try {
        return lstatSync(join10(dir, name)).isFile();
      } catch {
        return false;
      }
    }).map((name) => {
      const st = statSync5(join10(dir, name));
      return { name, sizeBytes: st.size, mtimeMs: st.mtimeMs };
    }).sort((a, b) => a.name.localeCompare(b.name));
  } catch {
    return [];
  }
}
function importBotFile(kind, name, contentBase64, env = process.env) {
  if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
  const file = String(name ?? "").trim();
  if (!safeFileName(file)) return { ok: false, message: "文件名非法（不能为空、不能带路径、不能以点开头）" };
  if (!extAllowed(kind, file)) return { ok: false, message: `该种类只接受：${FILE_EXTS[kind].join("、")}` };
  const dir = botFileDir(kind, env);
  const target = join10(dir, file);
  if (existsSync9(target)) return { ok: false, message: `「${file}」已存在，请先重命名或删除` };
  try {
    mkdirSync3(dir, { recursive: true });
    writeFileSync3(target, Buffer.from(String(contentBase64 ?? ""), "base64"), { flag: "wx" });
    return { ok: true, name: file };
  } catch (err) {
    if (err.code === "EEXIST") return { ok: false, message: `「${file}」已存在，请先重命名或删除` };
    return { ok: false, message: `写入失败：${err.message}` };
  }
}
function bindingDoc(env) {
  const file = bindingsFilePath(env);
  try {
    const parsed = JSON.parse(readFileSync7(file, "utf8"));
    if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed;
  } catch {
  }
  return {};
}
function writeBindingDoc(doc, env) {
  const file = bindingsFilePath(env);
  mkdirSync3(dirname3(file), { recursive: true });
  writeFileSync3(file, `${JSON.stringify(doc, null, 2)}
`, "utf8");
  invalidateBindingsCache();
}
function bindingReferenceMatches(raw, kind, name, env) {
  const text = raw.trim();
  const abs = isAbsolute(text) ? text : join10(asOneHome(env), text);
  const rel = botFileRelName(kind, name);
  return abs === join10(botFileDir(kind, env), name) || text === rel || text === name;
}
function renameBotFile(kind, oldName, nextName, env = process.env, globalRefs) {
  if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
  const oldFile = String(oldName ?? "").trim();
  const nextFile = String(nextName ?? "").trim();
  if (!safeFileName(oldFile) || !safeFileName(nextFile)) return { ok: false, message: "文件名非法（不能为空、不能带路径、不能以点开头）" };
  if (!extAllowed(kind, oldFile) || !extAllowed(kind, nextFile)) return { ok: false, message: `该种类只接受：${FILE_EXTS[kind].join("、")}` };
  const dir = botFileDir(kind, env);
  const from = join10(dir, oldFile);
  const to = join10(dir, nextFile);
  try {
    if (!lstatSync(from).isFile()) return { ok: false, message: `「${oldFile}」不存在` };
  } catch {
    return { ok: false, message: `「${oldFile}」不存在` };
  }
  if (existsSync9(to)) return { ok: false, message: `「${nextFile}」已存在` };
  if (globalRefs?.(kind, oldFile)) {
    return { ok: false, message: `「${oldFile}」正被全局默认人设/音效（bot.persona.path / bot.chime.sound.*）引用，请先在设置里改指向再重命名` };
  }
  try {
    renameSync(from, to);
  } catch (err) {
    return { ok: false, message: `重命名失败：${err.message}` };
  }
  const doc = bindingDoc(env);
  const list = Array.isArray(doc.bindings) ? doc.bindings : [];
  const nextRel = botFileRelName(kind, nextFile);
  let refs = 0;
  for (const binding of list) {
    for (const key of ["personaPath", "modePromptPath"]) {
      const raw = binding[key];
      if (typeof raw === "string" && bindingReferenceMatches(raw, kind, oldFile, env)) {
        binding[key] = nextRel;
        refs++;
      }
    }
  }
  if (refs > 0) {
    try {
      writeBindingDoc(doc, env);
    } catch (err) {
      try {
        renameSync(to, from);
      } catch {
      }
      return { ok: false, message: `文件已回滚重命名：绑定引用同步失败（${err.message}）` };
    }
  }
  return { ok: true, name: nextFile };
}
function deleteBotFile(kind, name, env = process.env, globalRefs) {
  if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
  const file = String(name ?? "").trim();
  if (!safeFileName(file)) return { ok: false, message: "文件名非法" };
  const target = join10(botFileDir(kind, env), file);
  try {
    if (!lstatSync(target).isFile()) return { ok: false, message: `「${file}」不存在` };
  } catch {
    return { ok: false, message: `「${file}」不存在` };
  }
  const doc = bindingDoc(env);
  const list = Array.isArray(doc.bindings) ? doc.bindings : [];
  for (const binding of list) {
    for (const key of ["personaPath", "modePromptPath"]) {
      const raw = binding[key];
      if (typeof raw === "string" && bindingReferenceMatches(raw, kind, file, env)) {
        const label = key === "personaPath" ? "人设" : "模式说明";
        return { ok: false, message: `「${file}」正被绑定「${String(binding.route ?? "?")}」的${label}引用，请先解绑或换文件` };
      }
    }
  }
  if (globalRefs?.(kind, file)) {
    return { ok: false, message: `「${file}」正被全局默认人设/音效（bot.persona.path / bot.chime.sound.*）引用，请先在设置里改指向再删除` };
  }
  try {
    rmSync(target, { force: true });
    return { ok: true };
  } catch (err) {
    return { ok: false, message: `删除失败：${err.message}` };
  }
}
function readBotFileText(name, kind, env = process.env) {
  const file = String(name ?? "").trim();
  if (!safeFileName(file)) return null;
  if (kind === "audio") return null;
  const kinds = kind !== void 0 ? [kind] : ["persona", "prompt"];
  for (const candidate of kinds) {
    if (!isFileKind(candidate)) continue;
    try {
      const path = join10(botFileDir(candidate, env), file);
      if (lstatSync(path).isFile()) return { name: file, text: readFileSync7(path, "utf8") };
    } catch {
    }
  }
  return null;
}
function bundledPersonaAssetDir() {
  return join10(dirname3(fileURLToPath2(import.meta.url)), "..", "assets", "personas");
}
function seedBundledPersonas(home, assetDir = bundledPersonaAssetDir()) {
  const targetDir = join10(home, FILE_DIR.persona);
  let names = [];
  try {
    if (!existsSync9(assetDir)) return { ok: false, message: `内置人设资产目录不存在：${assetDir}（跳过播种）` };
    names = readdirSync3(assetDir).filter((name) => {
      const lower = name.toLowerCase();
      return FILE_EXTS.persona.some((ext) => lower.endsWith(ext));
    });
  } catch (err) {
    return { ok: false, message: `读取内置人设资产目录失败：${err.message}` };
  }
  if (names.length === 0) return { ok: true, seeded: [] };
  try {
    mkdirSync3(targetDir, { recursive: true });
  } catch (err) {
    return { ok: false, message: `创建 ${targetDir} 失败：${err.message}` };
  }
  const seeded = [];
  for (const name of names.sort((a, b) => a.localeCompare(b))) {
    const to = join10(targetDir, name);
    if (existsSync9(to)) continue;
    try {
      copyFileSync(join10(assetDir, name), to);
      seeded.push(name);
    } catch (err) {
      return { ok: false, message: `复制内置人设「${name}」失败：${err.message}（已复制 ${seeded.length} 个）` };
    }
  }
  return { ok: true, seeded };
}

// src/panel-host.ts
import { existsSync as existsSync10, mkdirSync as mkdirSync4, readFileSync as readFileSync8, renameSync as renameSync2, rmSync as rmSync2, statSync as statSync6, writeFileSync as writeFileSync4 } from "node:fs";
import { dirname as dirname4, isAbsolute as isAbsolute2, join as join11, resolve } from "node:path";
var qqFetchJson = async (url, init) => {
  const resp = await fetch(url, { method: init.method, headers: init.headers, body: init.body });
  return await resp.json();
};
async function fetchQqAccessToken(appId, secret) {
  const resp = await fetch(QQBOT_ACCESS_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, clientSecret: secret })
  });
  const body = await resp.json();
  return parseAccessTokenResponse(body).accessToken;
}
async function validateBotSessionLocation(location, deps = { listWorkspaces: () => [] }) {
  const path = String(location?.path ?? "").trim();
  if (path === "") return { ok: false, error: "请选择会话位置（必须指定已有目录）" };
  if (location?.kind !== "workspace" && location?.kind !== "cwd") return { ok: false, error: "会话位置类型无效" };
  const expanded = path === "~" || path.startsWith("~/") || path.startsWith("~\\") ? join11(process.env.USERPROFILE ?? process.env.HOME ?? "", path.slice(1).replace(/^[/\\]+/, "")) : path;
  let st;
  try {
    st = statSync6(expanded);
  } catch {
    return { ok: false, error: `会话目录不存在：${expanded}` };
  }
  if (!st.isDirectory()) return { ok: false, error: `会话位置不是目录：${expanded}` };
  if (location.kind === "workspace") {
    const workspaces = deps.listWorkspaces();
    const matches = workspaces.some((workspace) => resolve(workspace.path) === resolve(expanded));
    if (!matches) {
      return { ok: false, error: "必须选择列表中的真实 DSH 工作区，不能使用普通目录或自报工作区" };
    }
  }
  return { ok: true, location: { kind: location.kind, path: resolve(expanded) } };
}
async function createAndBindBotSession(a, createSession, deps = {}) {
  if (!createSession) return { ok: false, error: "会话创建能力不可用：宿主未注入 sessionController" };
  const rows = readBindingRows();
  if (rows === null) return { ok: false, error: "绑定表文件读取/解析失败，拒绝创建绑定（避免覆盖其它 route 的绑定）" };
  const route = String(a.route ?? a.binding?.route ?? "").trim();
  if (!/^(private|group):.+$/.test(route)) return { ok: false, error: "当前绑定 route 无效" };
  const normalized = normalizeBinding({ ...a.binding, route }, 0);
  if (!normalized.binding) return { ok: false, error: normalized.error };
  const location = await validateBotSessionLocation(a.location, { listWorkspaces: deps.listWorkspaces ?? (() => []) });
  if (!location.ok) return location;
  const created = await createSession({
    title: a.title,
    location: { ...location.location, ...a.location.workspaceId ? { workspaceId: a.location.workspaceId } : {} }
  });
  if (!created.ok || !created.sessionId) return created;
  const b = normalized.binding;
  const next = {
    route: b.route,
    session: created.sessionId,
    ...b.workspace !== void 0 && b.workspace !== "" ? { workspace: b.workspace } : {},
    ...b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {},
    ...b.schedule ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } } : {},
    ...b.personaPath !== void 0 ? { personaPath: b.personaPath } : {},
    ...b.modePromptPath !== void 0 ? { modePromptPath: b.modePromptPath } : {}
  };
  const merged = upsertCurrentBinding(rows, route, next);
  const saved = saveBindingRows(merged);
  return { ...created, bindSaved: saved.ok, ...saved.ok ? {} : { error: `会话已创建，但当前绑定保存失败：${saved.message}` } };
}
async function bindBotSession(a, deps = {}) {
  const sessionId = String(a.sessionId ?? "").trim();
  if (!sessionId) return { ok: false, error: "缺少已创建的 sessionId，不能重试绑定" };
  const route = String(a.route ?? a.binding?.route ?? "").trim();
  if (!/^(private|group):.+$/.test(route)) return { ok: false, error: "当前绑定 route 无效" };
  const normalized = normalizeBinding({ ...a.binding, route }, 0);
  if (!normalized.binding) return { ok: false, error: normalized.error };
  const b = normalized.binding;
  const next = {
    route: b.route,
    session: sessionId,
    ...b.workspace !== void 0 && b.workspace !== "" ? { workspace: b.workspace } : {},
    ...b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {},
    ...b.schedule ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } } : {},
    ...b.personaPath !== void 0 ? { personaPath: b.personaPath } : {},
    ...b.modePromptPath !== void 0 ? { modePromptPath: b.modePromptPath } : {}
  };
  const rows = readBindingRows();
  if (rows === null) {
    return { ok: false, error: "绑定表文件读取/解析失败，拒绝创建绑定（避免覆盖其它 route 的绑定）" };
  }
  const merged = upsertCurrentBinding(rows, route, next);
  const saved = saveBindingRows(merged);
  return { ok: saved.ok, sessionId, ...saved.ok ? {} : { error: `当前绑定保存失败：${saved.message}` }, bindSaved: saved.ok };
}
function readBindingRows() {
  try {
    const doc = JSON.parse(readFileSync8(bindingsFilePath(), "utf8"));
    return Array.isArray(doc.bindings) ? doc.bindings.filter((row) => !!row && typeof row === "object" && !Array.isArray(row)) : [];
  } catch {
    return null;
  }
}
var BINDING_KNOWN_KEYS = ["route", "session", "workspace", "wakeWords", "schedule", "personaPath", "modePromptPath"];
function upsertCurrentBinding(rows, route, next) {
  const index = rows.findIndex((row) => row.route === route);
  if (index < 0) return [...rows, next];
  const copy = rows.slice();
  const merged = { ...copy[index], ...next };
  for (const key of BINDING_KNOWN_KEYS) if (!(key in next)) delete merged[key];
  copy[index] = merged;
  return copy;
}
function saveBindingRows(rows) {
  const file = bindingsFilePath();
  const temporary = join11(dirname4(file), `.bot-bindings.${process.pid}.${Date.now()}.tmp`);
  try {
    let doc = { ...BINDINGS_TEMPLATE };
    try {
      const old = JSON.parse(readFileSync8(file, "utf8"));
      if (old && typeof old === "object" && !Array.isArray(old)) doc = { ...old };
    } catch {
    }
    doc.bindings = rows;
    mkdirSync4(dirname4(file), { recursive: true });
    writeFileSync4(temporary, `${JSON.stringify(doc, null, 2)}
`, { encoding: "utf8", flag: "wx" });
    renameSync2(temporary, file);
    invalidateBindingsCache();
    return { ok: true, message: `已保存 ${rows.length} 条绑定` };
  } catch (err) {
    try {
      rmSync2(temporary, { force: true });
    } catch {
    }
    return { ok: false, message: `写入绑定表失败：${err.message}` };
  }
}
function createPanelHost(rt, options = {}) {
  const port = options.gatewayPort ?? 4e3;
  const gatewayHost = options.gatewayHost ?? "127.0.0.1";
  const gatewayState = {
    gateway: {
      port,
      close: async () => void 0
    },
    error: null
  };
  const globalFileReference = (kind, name) => {
    const keys = kind === "persona" ? ["bot.persona.path"] : kind === "audio" ? ["bot.chime.sound.done", "bot.chime.sound.question", "bot.chime.sound.error"] : [];
    for (const key of keys) {
      let raw;
      try {
        raw = rt.db.botSetting.get(key)?.v ?? void 0;
      } catch {
        return false;
      }
      if (typeof raw !== "string" || raw.trim() === "") continue;
      const text = raw.trim();
      const abs = isAbsolute2(text) ? text : join11(asOneHome(), text);
      if (abs === join11(botFileDir(kind), name) || text === botFileRelName(kind, name) || text === name) return true;
    }
    return false;
  };
  const botBindings = {
    load: () => loadBindings(),
    save(rawBindings) {
      if (!Array.isArray(rawBindings)) return { ok: false, message: "bindings 必须是数组" };
      const normalized = [];
      const errors = [];
      rawBindings.forEach((raw, index) => {
        const result = normalizeBinding(raw, index);
        if (result.binding) {
          const b = result.binding;
          normalized.push({
            route: b.route,
            session: b.session,
            ...b.workspace !== void 0 && b.workspace !== "" ? { workspace: b.workspace } : {},
            ...b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {},
            ...b.schedule ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } } : {},
            // 人设/模式说明按绑定独立（用户 2026-11-30 定案）；undefined
            // 必须省略字段（缺省继承全局/内置说明），"" 必须保留（显式不注入）。
            ...b.personaPath !== void 0 ? { personaPath: b.personaPath } : {},
            ...b.modePromptPath !== void 0 ? { modePromptPath: b.modePromptPath } : {}
          });
        } else errors.push(result.error);
      });
      if (errors.length > 0) {
        return { ok: false, message: "绑定表校验失败，未写回", errors };
      }
      const file = bindingsFilePath();
      try {
        let doc = { ...BINDINGS_TEMPLATE };
        try {
          if (existsSync10(file)) {
            const parsed = JSON.parse(readFileSync8(file, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              doc = { ...parsed };
            }
          }
        } catch {
        }
        doc.bindings = normalized;
        mkdirSync4(dirname4(file), { recursive: true });
        writeFileSync4(file, `${JSON.stringify(doc, null, 2)}
`, "utf8");
        invalidateBindingsCache();
        return { ok: true, message: `已保存 ${normalized.length} 条绑定` };
      } catch (err) {
        return { ok: false, message: `写入绑定表失败：${err.message}` };
      }
    },
    searchSessions(query, limit) {
      return searchSessions(query, void 0, limit);
    },
    /** 创建成功只绑定当前 route：持久化文件中的其它 dirty 草稿不得被顺手带回。 */
    createAndBindSession: (a) => createAndBindBotSession(a, options.createBotSession, { listWorkspaces: () => options.listWorkspaces?.() ?? [] }),
    bindSession: (a) => bindBotSession(a, { listWorkspaces: () => options.listWorkspaces?.() ?? [] }),
    listWorkspaces() {
      return options.listWorkspaces?.() ?? [];
    },
    listFiles(kind) {
      return listBotFiles(kind);
    },
    importFile(kind, name, contentBase64) {
      return importBotFile(kind, name, contentBase64);
    },
    /** 全局配置引用探针（rename/delete 保护；实现见上方局部 const）。 */
    globalFileReference,
    renameFile(kind, oldName, newName) {
      return renameBotFile(kind, oldName, newName, void 0, globalFileReference);
    },
    deleteFile(kind, name) {
      return deleteBotFile(kind, name, void 0, globalFileReference);
    },
    readFileText(name, kind) {
      return readBotFileText(name, kind);
    }
  };
  const ctx = {
    db: rt.db,
    registry: rt.registry,
    vault: rt.vault,
    scheduler: rt.scheduler,
    router: rt.router,
    ledger: rt.ledger,
    health: rt.health,
    keyProvider: rt.keyProvider,
    gatewayState,
    gatewayHost,
    restartGateway: async () => "独立端口由网关行托管(2026-12-17 起),面板不能重启它(重载插件即重建)",
    startedAtMs: rt.startedAtMs,
    // 额度就绪门跟着 runtime 走：面板诊断读调度排序前要先等它，否则会把
    // 「还没刷新过」显示成「调度坏了」（2026-11-18 数据统一）。
    awaitQuota: async () => {
      await rt.awaitQuota?.();
    },
    accountOverlay: rt.accountOverlay,
    setAccountEnabled: rt.setAccountEnabled,
    // 渠道开关只认 DSH 子组件的 live 值（2026-12-06 用户定案：不做 setting 镜像）。
    // 行没装载 = 渠道关闭 → 渠道页据此不渲染该卡（修渠道关了还显示）。
    isChannelEnabled: rt.isChannelEnabled,
    dataDir: rt.dataDir,
    dbPath: rt.dbPath,
    secretPresence: rt.secretPresence,
    syncRegistry: rt.syncRegistry,
    // 模型勾选写库后通知 DSH 客户端重拉模型选择器缓存（用户 m08547 / issue #3 原因 C）。
    // 核心行把宿主 ctx.emit 挂在 runtime 上，这里窄转发；旧宿主/测试没注入时静默跳过。
    notifyModelsUpdated: rt.notifyModelsUpdated,
    botBindings,
    // 插件登录能力（2026-12-13，magpie auth.methods）：setupAsOne 造好 login host
    // 后挂到 runtime.pluginAuth；未挂载（老装配点 / 纯面板测试）时不加字段 →
    // 面板五方法如实返回「能力不可用」，不抛错（与 botTargets 同款窄槽）。
    ...rt.pluginAuth ? { pluginAuth: rt.pluginAuth } : {},
    // 渠道 → 插件绑定（2026-12-14，channel 试点派发点）：装配层实现，
    // 未挂载（老装配点 / 纯面板测试）时 undefined → 三处派发点走原生路径。
    ...rt.pluginChannelOf ? { pluginChannelOf: rt.pluginChannelOf } : {},
    // SL 好友/群列表（用户 m08493 定案）：bot-channel 行把通道服务窄投影挂到
    // runtime.botChannel，这里转发；未挂载（通道行没加载）时 undefined → 面板
    // listBotTargets 返回 connected=false。
    ...(() => {
      const botChannel = rt.botChannel;
      return botChannel ? { botTargets: { list: () => botChannel.listBotTargets() } } : {};
    })(),
    // bot_identity 刷新（用户 2026-12-02 23:24 定案）：bot-channel 行把 IdentityStore
    // 的 refresh 挂到 runtime.botIdentity；未挂载（通道行没加载）时不加字段 → 面板
    // refreshBotIdentities 返回 { ok:false, error:"通道未接入" }。
    ...rt.botIdentity ? {
      botIdentityRefresh: async () => {
        const known = [];
        const ownerRow = rt.db.botSetting.get("bot.owner.openid");
        if (ownerRow) known.push({ kind: "private", openid: String(ownerRow.v ?? "") });
        const targetsRow = rt.db.botSetting.get("bot.notify.targets");
        if (targetsRow) {
          try {
            const parsed = JSON.parse(String(targetsRow.v ?? ""));
            if (Array.isArray(parsed)) {
              for (const t of parsed) {
                if (t && typeof t === "object" && typeof t.kind === "string" && typeof t.id === "string" && t.id) {
                  known.push({ kind: t.kind, openid: t.id });
                }
              }
            }
          } catch {
          }
        }
        try {
          const bindingsRow = rt.db.botSetting.get("bot.bindings");
          const bindings = JSON.parse(String(bindingsRow?.v ?? "{}"));
          if (bindings && typeof bindings === "object") {
            for (const [route] of Object.entries(bindings)) {
              const m = route.match(/^(private|group):(.+)$/);
              if (m) known.push({ kind: m[1], openid: m[2] });
            }
          }
        } catch {
        }
        return rt.botIdentity.refresh(known);
      }
    } : {},
    // QQ 自定义菜单 / 指令面板（用户 m21111 / m21115 定案）：as-one **只读** ——
    // 菜单与指令面板改由用户在 QQ 开发后台网页手动配置；这里只**读取展示**（照配的做）。
    // 绝不 PUT /v2/menu、也绝不 DELETE /v2/panels：只发 GET /v2/menu 与
    // GET /v2/panels?scope=<c2c|group>（scope 必传，漏传会 40030011）。
    // 读函数在 bot-menu.ts（task-117 契约名 readGatewayMenu）；拿不到时如实报「未接入」，
    // 绝不退回旧写路径。
    ...rt.botChannel ? {
      commandPanel: {
        state() {
          const enabledRow = rt.db.botSetting.get("bot.commandpanel.enabled");
          const enabled = String(enabledRow?.v ?? "1") !== "0";
          return { enabled, bindings: loadBindings().bindings.length };
        },
        async read() {
          const readFn = readGatewayMenu;
          if (typeof readFn !== "function") {
            throw new Error("只读菜单能力尚未接入（缺少 bot-menu.readGatewayMenu），请更新插件后再试");
          }
          const readSetting = (key) => String(rt.db.botSetting.get(key)?.v ?? "").trim();
          const appId = readSetting("bot.channel.qqbot.appId");
          const secret = readSetting("bot.channel.qqbot.secret");
          if (appId === "" || secret === "") {
            throw new Error("未配置机器人凭据（bot.channel.qqbot.appId / secret），无法读取 QQ 菜单");
          }
          const token = await fetchQqAccessToken(appId, secret);
          const raw = await readFn({
            token,
            getToken: async () => token,
            fetchJson: qqFetchJson,
            scopes: QQBOT_PANEL_SCOPES
          });
          const enabledRow = rt.db.botSetting.get("bot.commandpanel.enabled");
          return {
            ok: true,
            enabled: String(enabledRow?.v ?? "1") !== "0",
            // 菜单是全局唯一的一份；面板按 scope 各列。
            menu: projectGatewayMenu(raw?.menu),
            panels: projectGatewayPanels(raw?.panels),
            readAt: (/* @__PURE__ */ new Date()).toISOString()
          };
        }
      }
    } : {}
  };
  const bundle = createPanel(ctx, {
    syncSensenovaPool,
    // 🔌 额度重置点查询回填(2026-12-12):连接器捕获 `token plan entitlement
    // exhausted` 后要禁掉该号,禁到何时由面板额度快照回答。
    onSensenovaResetHint: (fn) => setSnPoolResetHint(fn),
    // 🚫 「还有没有额度」查询(2026-12-12):连接器选号阶段跳过已见底的号,
    // 不必等吃一次 429 才学会。
    onSensenovaQuotaAvailable: (fn) => setSnPoolAvailable(fn)
  });
  rt.setSensenovaKeyRepair(bundle.snRepairKey);
  onCredentialChanged((provider, username) => {
    invalidateQuotaCacheOf(provider, username);
    void bundle.panel.syncChannelQuota(provider, true).catch(() => void 0);
  });
  return {
    panel: bundle.panel,
    dispatch: (method, args) => dispatchPanel(bundle.panel, method, args),
    ctx,
    bundle
  };
}

export {
  seedBundledPersonas,
  validateBotSessionLocation,
  createAndBindBotSession,
  bindBotSession,
  createPanelHost
};
//# sourceMappingURL=chunk-SASXF46B.js.map
