/**
 * magpie `auth.methods` 登录宿主（Phase 1）—— 持有登录会话、调插件钩子、凭据落库。
 *
 * 为什么单独一个文件：登录流横跨「面板表单 → authorize → 用户浏览器 → callback →
 * 凭据落库 → 密钥在场刷新」六步，状态机（core/plugin-protocol/login.ts）只负责
 * 决策，IO（调插件、写 vault、刷 secretPresence）全在这里。面板方法（panel/
 * plugin-auth.ts）只做转调，装配（谁给 hooksOf/bunHostOf）由 panel-host 接线。
 *
 * 关键纪律：
 * - **会话只活在内存**（Map）：token 只在「插件 authorize/callback 返回 → 落库」
 *   这一段出现，绝不进日志/错误消息/会话视图（loginSessionView 本就不带 result）。
 * - **落库沿用既有 credential 表**（ctx.vault.put）：不改 DB schema（AGENTS.md 硬约束）。
 * - **成功后必须刷新 secretPresence**：照 panel/channels-methods.ts adoptChannelAccount
 *   的 2026-12-13 修复口径（先 syncRegistry 再 vault.secretsFor 重探测）——不刷新
 *   账号进不了调度链（404「未知模型」），这是刚踩过的坑。
 * - **超时与取消**：authorize/callback 都带超时与 AbortSignal；面板取消时如实结束会话。
 *
 * 插件调用二分（取决于插件加载方式，任务 §3）：
 * - Node 直调插件：宿主直接调 `methods[i].authorize/callback`（函数可直达）；
 * - Bun 子进程插件：**方法条目（含函数）只活在子进程里** —— 父进程按 methodIndex
 *   发 RPC（authMethods/authorize/callback/models，见 plugin-bun-host.ts），子进程
 *   内部执行 authorize/callback，只把 JSON 安全的形状过 stdio。oauth+auto 的回调
 *   也在子进程里立刻执行（无需用户填 code）。
 */

import type { PluginBridgeHooks } from "@as-one/core/src/connectors/plugin-bridge.js";
import {
  accountKeyOf,
  applyAuthorizeResult,
  applyCallbackResult,
  beginLogin,
  emptySessionView,
  loginSessionView,
  normalizeAuthMethods,
  validatePrompts,
  LOGIN_SEAT_INPUT_KEY,
  type ExistingAccount,
  type LoginSession,
  type LoginSessionView,
  type LoginSuccess,
  type PluginLoginResult,
  type PluginMethodsResult,
  type PluginModelCapability,
  type PluginModelsResult,
  type PluginCheckinResult,
} from "@as-one/core/src/plugin-protocol/login.js";
import { NO_CATALOG_CAPABILITY } from "@as-one/core/src/plugin-protocol/login.js";
import type { CredentialVault } from "@as-one/core/src/config/credentials.js";
import { normalizeExpiresSeconds } from "@as-one/core/src/config/types.js";
import { normalizeUsageWindows } from "@as-one/core/src/plugin-protocol/normalize.js";
import { descriptorOf } from "@as-one/core/src/plugin-protocol/normalize.js";
import type {
  PluginAccountsResult,
  PluginAccountEntry,
  PluginActionResult,
  PluginUsageAction,
  PluginUsageResult,
  PluginUsageWindow,
} from "@as-one/panel/src/plugin-auth.js";
import type { BunPluginRpcPort } from "./plugin-bun-host.js";

// ===========================================================================
// 依赖
// ===========================================================================

export interface PluginLoginHostDeps {
  /** 按 provider 取插件钩子（createPluginHost.hooksOf 的窄投影）。 */
  hooksOf: (provider: string) => PluginBridgeHooks | undefined;
  /**
   * Bun 子进程宿主端口（走 RPC 的插件才有；Node 直调的插件不需要）。
   * panel-host 接线时从 LoadedPlugin.bunHost 拿 —— 未注入 = 所有插件按 Node 直调。
   */
  bunHostOf?: (provider: string) => BunPluginRpcPort | undefined;
  /** 凭据库（落库走既有 credential 表）。 */
  vault: CredentialVault;
  /** 注册表重投影（写库后必须调，否则新账号在 registry 里看不见）。 */
  syncRegistry: () => void;
  /** 「密钥在场」快照（`"<provider>/<username>" → true`；成功后必须重探测）。 */
  secretPresence: Map<string, boolean>;
  /** 该 provider 已知账号名（registry.listAccounts 的窄投影，重探测在场表用）。 */
  listAccounts: (provider: string) => string[];
  /**
   * 凭据落库成功后的通知（2026-12-19，用户报「登录成功后页面剩余积分不更新」）。
   *
   * 为什么需要：额度缓存（quotaHub）是**派生状态**，凭据是唯一真源 —— 登录换了
   * 新凭据，缓存里还是登录前的旧 QuotaSnapshot（含旧 error 如「refresh_token
   * 已被上游作废」），冷却闸还会挡住随后 interval_hours 内的重探 ⇒ 页面/调度
   * 一直读旧值。落库成功后必须有人「失效缓存 + 触发一次探测」。
   *
   * 为什么走 deps 而不是直接 import panel：分层（宿主半不依赖面板半）。
   * 未注入（老装配点 / 纯登录测试）→ 静默跳过，行为逐字不变。
   */
  onCredentialChanged?: (provider: string, username: string) => void;
  /**
   * 确保 provider 行存在（2026-12-13）。
   *
   * 为什么必须有：`credential.provider` 是指向 `provider.id` 的外键，插件登录
   * 直接写凭据会撞 `FOREIGN KEY constraint failed`（真机实测 SCNet 首次登录）。
   *
   * ⚠️ 这行是**内部行**，不是用户手工建的供应商（用户 2026-12-13 定案
   * 「provider 应由插件本身管理」）：
   * - 它只在 `plugin.providers` 配了该插件时由登录流程补建；
   * - `protocol` 固定 `"plugin"`，而「兼容供应商」页只列 `openai`（见
   *   `panel/models.ts` 的 `getModelProviders`），所以它**不会出现在任何列表**；
   * - 插件被移除后这行没有引用方，没有副作用。
   *
   * 幂等：已存在就不动（不覆盖用户改过的 base_url/protocol）。实现由宿主注入
   * （core 不碰 DB）。
   */
  ensureProvider: (provider: string) => void;
  /** 超时注入（测试用毫秒级值跑超时分支；缺省为分钟级默认值）。 */
  timeouts?: PluginLoginTimeouts;
  /**
   * 「外部数据刷新时间（小时）」的当前值（2026-12-24 用户定案：渠道页自动
   * 路径守周期）。宿主半不读 as-one.db（分层），由 setup 注入现读闭包 ——
   * 每次判断都取当前 setting 值，改设置立即生效。缺省 "5"（与 constants.ts
   * 的 def 同口径）。
   */
  refreshIntervalHours?: () => number;
}

// ===========================================================================
// 超时（登录是分钟级动作：authorize 等用户开浏览器，callback 等用户粘码；
// deps.timeouts 可注入 —— 测试用毫秒级值跑超时分支，不改默认行为）
// ===========================================================================

const AUTHORIZE_TIMEOUT_MS = 120_000;
// 2026-12-13 从 180s 提到 600s：oauth 型 callback 要等用户在浏览器完成授权
// （phanthycode 实测：用户找到窗口→登录→点授权常超 3 分钟，180s 白白作废
//  一次 code）。面板把 URL 交给用户后（pluginLogin 立即返回），600s 给慢网络
//  与二次登录留余量。
const CALLBACK_TIMEOUT_MS = 600_000;
/**
 * WorkBuddy 扫码登录的 callback 要**自己轮询上游直到用户扫完**,600s 的默认超时只是
 * 勉强够;留到 660s(上游 state 600s + 1 分钟余量),让「超时」这句话由登录模块自己
 * 给,而不是宿主先砍断、用户只看到一句无来源的 callback 超时。
 *
 * 2026-12-14 用户定案附注:这条路的凭据不碰桌面端认证文件,所以可以放心等足。
 */
const WORKBUDDY_QR_CALLBACK_TIMEOUT_MS = 660_000;
const MODELS_TIMEOUT_MS = 30_000;
/**
 * 终态会话（failed/success）在内存里保留多久（2026-12-15）。
 *
 * 为什么保留：面板要靠 `pluginLoginStatus` 轮询才能看见「失败/成功」；
 * 早先 terminal 即删 ⇒ 失败原因被吞、界面永远「进行中…」。保留一段时间让面板
 * 读到终态，之后由每次写入顺手清扫，Map 不会无限膨胀。
 */
const RETIRED_SESSION_TTL_MS = 10 * 60_000;
const AUTH_METHODS_TIMEOUT_MS = 10_000;
/** 额度查询（L2）：打上游，比读本地元数据慢，给 30s。 */
const USAGE_TIMEOUT_MS = 30_000;
/** 动作（L3）：可能导出账号文件，给 60s。 */
const ACTION_TIMEOUT_MS = 60_000;

/**
 * usage 探针回 `signIn:"expired"` ⇒ **账号凭据已死** 的渠道集合（结论落库用）。
 *
 * ⚠️ 为什么要有这个集合而不是「见 expired 就写库」：只有「探针拿**账号自己
 * 的凭据**鉴权」的渠道，expired 才等价于死号。
 * - workbuddy：探针拿 secret（access token）打计费站，401 + 只读 account 二次
 *   确认 ⇒ 会话真死，需重新扫码 —— 结论必须落库（调度据此跳过该行，
 *   `src/repo.ts` 的 `isExpiredCredentialRaw` 才命中），否则每请求撞 401。
 * - sensenova（**故意不在集合里**）：探针鉴权的是 `raw.console_jwt`（控制台
 *   JWT，只服务额度查询），它不可用只代表「额度读不到」，推理走的 secret
 *   （api_key）可能照样活着 —— 标成死号会把活号整行移出候选池，宁可不标。
 *
 * 将来新插件接入时按同一判据（探针鉴权的是不是账号自己的凭据）决定加不加。
 */
const DEAD_CREDENTIAL_PROVIDERS = new Set(["workbuddy"]);

/** 超时注入（全部可选，缺省用上面的默认值）。 */
export interface PluginLoginTimeouts {
  authorizeMs?: number;
  callbackMs?: number;
  modelsMs?: number;
  authMethodsMs?: number;
  usageMs?: number;
  actionMs?: number;
}

/**
 * 插件调用统一出口：父信号取消 / 超时 / 插件抛错 → 如实转成错误文案，不向上抛。
 * 双保险：超时先 abort（插件支持 signal 时能省流量），同时 race 兜底 —— 插件
 * 不理会 signal 也不会把宿主挂死。
 */
async function callPlugin(
  label: string,
  run: (signal: AbortSignal) => Promise<unknown>,
  signal: AbortSignal | undefined,
  timeoutMs: number,
): Promise<{ ok: true; value: unknown } | { ok: false; error: string }> {
  const controller = new AbortController();
  let timedOut = false;
  const onParentAbort = (): void => controller.abort();
  if (signal) {
    if (signal.aborted) controller.abort();
    else signal.addEventListener("abort", onParentAbort, { once: true });
  }
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeoutPromise = new Promise<never>((_, reject) => {
    timer = setTimeout(() => {
      timedOut = true;
      controller.abort();
      reject(new Error("timeout"));
    }, timeoutMs);
    (timer as ReturnType<typeof setTimeout>).unref?.();
  });
  try {
    const value = await Promise.race([run(controller.signal), timeoutPromise]);
    // 取消后即使插件硬返回了结果也按取消处理 —— 面板已经放弃这个会话。
    if (signal?.aborted) return { ok: false, error: `${label} 已取消` };
    return { ok: true, value };
  } catch (err) {
    if (timedOut) {
      return { ok: false, error: `${label} 超时（${Math.round(timeoutMs / 1000)}s）` };
    }
    if (signal?.aborted) return { ok: false, error: `${label} 已取消` };
    return { ok: false, error: err instanceof Error ? err.message : String(err) };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
    if (signal) signal.removeEventListener("abort", onParentAbort);
  }
}

// ===========================================================================
// 宿主
// ===========================================================================

export interface PluginLoginHost {
  /** 该插件的 auth.methods 元数据（供前端渲染登录表单）。 */
  pluginMethods(providerId: string): Promise<PluginMethodsResult>;
  /** 开始登录：校验 → 建会话 → 调 authorize（api 型直接成功；oauth 型返回重定向视图）。 */
  pluginLogin(
    providerId: string,
    methodIndex: number,
    inputs: Record<string, unknown>,
  ): Promise<PluginLoginResult>;
  /** 提交 code（method:"code" 流程）。 */
  pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult>;
  /**
   * 查询会话当前状态（README：2026-12-15 修「扫码登录卡在『进行中…』」）。
   *
   * 为什么必须有：oauth+auto 的 callback 在后台跑，面板拿到 polling 视图后
   * **没有任何办法知道它后来成了还是败了** —— 早先会话在 callback 终态就删，
   * 面板查不到、界面永远停在「进行中…」。会话终态仍留在内存里（见 `settle`
   * 与 `RETIRED_SESSION_TTL_MS`），面板轮询这个方法直到看到 success / failed。
   */
  pluginLoginStatus(sessionId: string): Promise<PluginLoginResult>;
  /** 取消会话（abort 在途 authorize/callback，如实结束；用户取消不是错误）。 */
  pluginLoginCancel(sessionId: string): Promise<PluginLoginResult>;
  /** 调 provider.models 列模型。可选账号参数（2026-12-14 task-24）：传 secret/username 精确匹配，不传取第一条。 */
  pluginModels(providerId: string, account?: string): Promise<PluginModelsResult>;
  /**
   * 调 auth.usage 取额度窗口与动作按钮（L2；面板链路）。可选账号参数同上。
   *
   * ⚠️ `force`（2026-12-24 用户定案）：false/不传 = 守 external_refresh.
   * interval_hours 周期（周期内回缓存、不打插件）；true = 显式刷新绕过缓存。
   */
  pluginUsage(providerId: string, account?: string, force?: boolean): Promise<PluginUsageResult>;
  /** 调 auth.action 执行额度卡上的动作（L3）。可选账号参数同上。 */
  pluginAction(
    providerId: string,
    actionId: string,
    account?: string,
  ): Promise<PluginActionResult>;
  /**
   * 调 auth.checkin（2026-12-14）—— 插件渠道的签到状态/领取。
   *
   * `claim=false` 只读（面板「已签/待签」）；`claim=true` 真领取。
   * 插件没有钩子时返回 `{ok:true, supported:false}`（**能力缺失，不是失败**）。
   */
  pluginCheckin(
    providerId: string,
    claim: boolean,
    account?: string,
  ): Promise<PluginCheckinResult>;
  /**
   * 列该 provider 全部凭据账号（2026-12-14 task-24：死号不再隐身）。
   *
   * 为什么需要：trae-cn 实测事故里，旧号 refresh token 被服务端吊销后
   * `accountSnapshotOf`（rows[0] 口径）永远选死行，整条渠道被堵死而面板完全看不见
   * 单号 —— 唯一出路是删行数据手术。这条方法让「所有账号 + 状态」能被面板列出
   * （UI 以后再做，本次只出 API）。
   *
   * `inUse` = 是否处于 `rows[0]` 口径的落点（面板快照默认用哪个账号）。
   */
  pluginAccounts(providerId: string): Promise<PluginAccountsResult>;
}

interface SessionRecord {
  session: LoginSession;
  /** 原始 methods 数组（callback 前重校验要原始形状——validate 函数在原始条目上）。 */
  rawMethods: unknown[];
  /** Node 直调插件：authorize 返回的 callback 闭包（oauth+auto 立刻调它）。 */
  callbackFn?: (code?: string, opts?: { signal?: AbortSignal }) => Promise<unknown>;
  controller: AbortController;
  /**
   * 就地覆盖的目标座位（task-9，2026-12-18）：面板从 inputs 的保留键
   * `__seat` 剥离出来。persistSuccess 对它**跳过 accountKeyOf 判重**、
   * 直接覆盖该 username 那一行（保留原 username，不改名）。
   */
  targetUsername?: string;
  /** 成功落库后的 credential username（多账号展示用；不进会话状态本身）。 */
  username?: string;
  /**
   * 登录命中已有账号并就地覆盖座位时的说明（task-24，2026-12-19）；
   * 新建座位时为 undefined。随会话视图回给面板 —— 让用户明白「这次不是加了新号」。
   */
  seatNotice?: string;
  /** 进入终态的时刻（ms）；undefined = 还在等用户/在途（不算过期）。 */
  retiredAtMs?: number;
}

/**
 * 既有座位（判重链用）：`ExistingAccount` 的身份字段 + 上游账号身份。
 *
 * 比协议类型多一个 `opGroupId`（raw 里的上游账号身份，task-24）：minimax 登录
 * 成功后由插件只读探测 membership 的 `op_group_id` —— 它是**账号**级身份（同一
 * 账号的两个设备会话也相同），判重优先按它匹配。拿不到（老行没写过 / 探测失败）
 * 的行该字段为 null，判重自动退化到旧判据。
 */
interface ExistingSeat extends ExistingAccount {
  /** raw.opGroupId（上游账号身份）；该行没写过时为 null。 */
  opGroupId: string | null;
}

/** 会话不存在/已结束时面板用的兜底视图（回显 id 便于前端关联）。 */
export function pluginLoginMissingView(sessionId: string, error: string): LoginSessionView {
  return emptySessionView(sessionId, error);
}

/**
 * 从插件 `provider.models()` 的返回值里收窄出**能力声明**（2026-12-13）。
 *
 * ## 为什么需要
 *
 * magpie 的条目是 AI SDK 形状：
 * ```
 * { id, name, limit: { context, output },
 *   capabilities: { input: { text, image }, output: { text } } }
 * ```
 * 早先 `pluginModels` 只 `Object.keys()` 取 id，把这三项全丢了 —— 插件渠道的
 * 模型在库里 `max_input_tokens`/`max_output_tokens` 恒为 null、
 * `supports_vision` 恒为 0，渠道页显示「—」，网关也按「没有窗口」处理。
 *
 * ## 收窄口径（宁可少给，不许编）
 *
 * - 只认**正整数**窗口；`0`/负数/非数一律当没给。
 * - 视觉只认 `capabilities.input.image === true`；其余一律当没给（不是 false）——
 *   「插件没声明」和「插件说不能」必须能区分，前者要走「保留库里旧值」。
 * - 整条只有 id、一个能力字段都没有 → 不进结果（不留空对象）。
 *
 * @param value 插件返回值（对象：id→条目；数组：条目带 id）
 * @param ids   已收窄出的 id 清单（顺序无关，仅用于兜住数组形态）
 * @returns id → 能力声明；一个都没有时返回 null
 */
export function pluginModelCapabilitiesOf(
  value: unknown,
  ids: readonly string[],
): Record<string, PluginModelCapability> | null {
  /** 正整数才算数（窗口/输出上限）。 */
  const posInt = (v: unknown): number | null => {
    const n = Number(v);
    return Number.isInteger(n) && n > 0 ? n : null;
  };
  /** 取条目对象：对象形态按 id 取值，数组形态按条目自带 id 配对。 */
  const entryOf = (id: string): Record<string, unknown> | null => {
    if (Array.isArray(value)) {
      for (const item of value) {
        if (item && typeof item === "object" && (item as { id?: unknown }).id === id) {
          return item as Record<string, unknown>;
        }
      }
      return null;
    }
    if (value && typeof value === "object") {
      const hit = (value as Record<string, unknown>)[id];
      return hit && typeof hit === "object" ? (hit as Record<string, unknown>) : null;
    }
    return null;
  };

  const out: Record<string, PluginModelCapability> = {};
  for (const id of ids) {
    const raw = entryOf(id);
    if (!raw) continue;
    const limit = raw["limit"];
    const limitObj = limit && typeof limit === "object" ? (limit as Record<string, unknown>) : {};
    const caps = raw["capabilities"];
    const capsObj = caps && typeof caps === "object" ? (caps as Record<string, unknown>) : {};
    const input = capsObj["input"];
    const inputObj = input && typeof input === "object" ? (input as Record<string, unknown>) : {};

    const cap: PluginModelCapability = {};
    const context = posInt(limitObj["context"]);
    if (context !== null) cap.context = context;
    const maxOutput = posInt(limitObj["output"]);
    if (maxOutput !== null) cap.maxOutput = maxOutput;
    // 视觉只认显式 true；false 与「没给」都留空（前者表示插件明说不能，
    // 但本契约只表达「声明了什么」，降级由宿主 nextSupportsVision 负责）。
    if (inputObj["image"] === true) cap.vision = true;
    const name = typeof raw["name"] === "string" ? raw["name"].trim() : "";
    if (name !== "" && name !== id) cap.name = name;
    // 倍率（2026-12-21）：magpie 生态里 workbuddy-ai 等插件直接给 `rate`
    // （0 表示免费，与「没给」不同），此前收窄只取窗口/视觉/展示名，把倍率
    // 整段丢掉 —— 面板 pluginCatalogResultOf 只能硬编码 rate:null。
    // 只认有限非负数；字符串数值（如 "0.34"）也收，插件间类型不完全一致。
    const rawRate = raw["rate"];
    if (rawRate !== null && rawRate !== undefined && typeof rawRate !== "boolean") {
      const rate = Number(rawRate);
      if (Number.isFinite(rate) && rate >= 0) cap.rate = rate;
    }

    if (Object.keys(cap).length > 0) out[id] = cap;
  }
  return Object.keys(out).length > 0 ? out : null;
}

/**
 * 解包插件 `provider.models()` 的返回值（2026-12-15 修「假模型」）。
 *
 * magpie 生态里实际存在两种对象形态：
 * - **包装形态** `{ models: [...], extra?: {...} }` —— 自带插件工厂的默认实现
 *   与 codearts/workbuddy 都这么回。判据：`value.models` 是**数组**。
 * - **id 为键的对象** `{"glm-5.3": {…}}`（§0.4）—— magpie 官方契约。
 *
 * ⚠️ 为什么要解包而不是在取 id 时特判：下游有**三个**消费者都要「真正的
 * 模型表」（取 id / 取能力 / 取逐模型方言），各自判一遍形状必然漂移 ——
 * 在入口处解一次，下游全部拿解包后的形状。
 *
 * @returns 数组或 id 为键的对象（原样或解包后）；非法形态原样返回
 *   （由 {@link modelIdsOfPluginModels} 收窄成空数组，如实报「空清单」）。
 */
export function unwrapPluginModels(value: unknown): unknown {
  if (value && typeof value === "object" && !Array.isArray(value)) {
    const inner = (value as Record<string, unknown>)["models"];
    if (Array.isArray(inner)) return inner; // 包装形态 ⇒ 取内层数组
  }
  return value;
}

/**
 * 插件 models（已解包）→ 模型 id 列表。
 *
 * 形态：数组（字符串或 `{id}` 对象）或 id 为键的对象。空串/非字符串一律剔除 ——
 * 空清单由调用方按 `ok:false`「插件 models 返回空清单」如实上报，不编造模型。
 */
export function modelIdsOfPluginModels(unwrapped: unknown): string[] {
  if (Array.isArray(unwrapped)) {
    return unwrapped
      .map((m) => (typeof m === "string" ? m : (m as { id?: unknown } | null)?.id))
      .filter((id): id is string => typeof id === "string" && id.trim().length > 0);
  }
  if (unwrapped && typeof unwrapped === "object") {
    return Object.keys(unwrapped as Record<string, unknown>).filter(
      (k) => typeof k === "string" && k.trim().length > 0,
    );
  }
  return [];
}

/**
 * 「凭据已变更」晚绑定注册表（2026-12-19）。
 *
 * 为什么 deps 之外还要一张注册表：登录宿主在 setup 里造，面板（缓存失效 +
 * 强制重探的实现）在 createPanelHost 里才造 —— 构造 deps 时面板闭包还不存在，
 * 只能事后注册（与 setup.ts 的 `setSensenovaKeyRepair` 可变槽同款手法）。
 *
 * 监听抛错被逐个吞掉：通知是尽力而为的旁路，绝不能让额度失效失败把登录
 * 结果带坏（登录本身已经落库成功）。
 */
const credentialChangedListeners = new Set<(provider: string, username: string) => void>();

/** 注册「凭据已变更」监听（返回注销函数；面板构造与宿主同生命周期，一般不注销）。 */
export function onCredentialChanged(
  fn: (provider: string, username: string) => void,
): () => void {
  credentialChangedListeners.add(fn);
  return () => credentialChangedListeners.delete(fn);
}

/**
 * 触发一次「凭据已变更」通知（deps 回调 + 晚绑定注册表都走这里）。
 *
 * 导出是给宿主半的测试/未来其它触发点用的正式入口 —— 生产路径只有
 * `finishSuccess` 调它。
 */
export function notifyCredentialChanged(provider: string, username: string): void {
  for (const fn of credentialChangedListeners) {
    try {
      fn(provider, username);
    } catch {
      /* 单个监听失败不阻断其它通知 */
    }
  }
}

/**
 * 创建登录宿主。deps 由 panel-host 接线（hooksOf/bunHostOf 来自 createPluginHost，
 * vault/syncRegistry/secretPresence/listAccounts 来自 PanelContext）。
 */
export function createPluginLoginHost(deps: PluginLoginHostDeps): PluginLoginHost {
  /** 只保存「等用户动作」与在途的会话；终态会话随响应返回后即删，Map 不会膨胀。 */
  const sessions = new Map<string, SessionRecord>();
  /**
   * 插件 usage 结果缓存（2026-12-24 用户定案「打开页面时，有 1h 内的数据不
   * 重新请求上游」）：ChannelPage 展开插件渠道时自动调 pluginUsage，旧实现每次
   * 都真打插件 auth.usage（workbuddy-ai / workrally / codearts / astudio 等每
   * 展开一次打一次上游）。现在周期内直接回缓存、不调插件；周期外才真探。纯内存
   * Map、不落库（与 chQuotaCache / snQuotaCache 同口径），挂在宿主实例上 ——
   * 插件热重载会重建宿主，缓存随之失效。
   *
   * 缓存的是**完整返回值**（含 error / signIn 字段）—— 周期内连「上次为什么读
   * 不全」也一并复用，免得页面因一次失败反复重探（重探本身也是打上游）。
   */
  const usageCache = new Map<string, { fetchedAtMs: number; value: PluginUsageResult }>();
  /** usage 调用在途单飞（同 key 并发只真打一次）。 */
  const usageInflight = new Map<string, Promise<PluginUsageResult>>();
  // 超时值（可注入；缺省用默认常量 —— 测试注入毫秒级值跑超时分支）。
  const t = {
    authorizeMs: deps.timeouts?.authorizeMs ?? AUTHORIZE_TIMEOUT_MS,
    callbackMs: deps.timeouts?.callbackMs ?? CALLBACK_TIMEOUT_MS,
    modelsMs: deps.timeouts?.modelsMs ?? MODELS_TIMEOUT_MS,
    authMethodsMs: deps.timeouts?.authMethodsMs ?? AUTH_METHODS_TIMEOUT_MS,
    usageMs: deps.timeouts?.usageMs ?? USAGE_TIMEOUT_MS,
    actionMs: deps.timeouts?.actionMs ?? ACTION_TIMEOUT_MS,
  };

  /**
   * 组装给插件钩子用的**账号快照**（`provider.models(provider, {auth})` 的
   * `auth` 参数，2026-12-13）。
   *
   * 形状对齐 magpie 的 auth 对象：`{ type, key, access, cookie, refresh, ... }`。
   * 为什么把同一个 secret 同时塞进 `key`/`access`/`cookie`：不同插件读不同字段
   * （workrally 的 `cookieHeader()` 优先读 `auth.cookie ?? auth.key`，回落
   * `auth.access`；别的插件可能只认 `key`）。我们落库时用一个 `secret` 列存
   * apiKey / access / cookie 三种形态，所以读出来时全给，让插件自己挑 ——
   * 这比在宿主侧猜「这个 provider 的 secret 是哪种」可靠。
   *
   * 多账号（2026-12-14，task-24）：
   * - 不传 `secretOrUsername` → 取第一条（与 magpie「先到先用」一致，
   *   **仅向后兼容**：面板单账号场景零破坏）。
   * - 传了 → 按 secret（网关口径）或 username（面板口径）精确匹配。
   *   ⚠️ 为什么必须支持按 secret：2026-12-14 trae-cn 实测事故 —— 新设备登录把旧号
   *   refresh token 在服务端吊销，旧行变 `signIn:"expired"`，而 `rows[0]` 口径永远
   *   取旧行 ⇒ 一条死号把整条渠道堵死（pluginModels 0 模型 / pluginUsage expired），
   *   活着的 `#2` 完全用不上。按 secret 匹配才能让「哪个账号在用」落到实处。
   * - 匹配不到 → null（交调用方兜底，**不退回第一条** —— 猜错就是串号）。
   */
  const accountSnapshotOf = async (
    providerId: string,
    secretOrUsername?: string,
  ): Promise<Record<string, unknown> | null> => {
    try {
      const rows = await deps.vault.list(providerId);
      const want = typeof secretOrUsername === "string" ? secretOrUsername.trim() : "";
      // 传了账号参数 → 精确匹配；否则维持「第一条」旧口径（向后兼容）。
      //
      // ⚠️ 为什么不能直接 `rows.find(r => r.secret === want)`：`vault.list()`
      // 返回的是 **CredentialSummary**（`core/config/types.ts:202-209`，**不含
      // secret**，这是安全设计）。username 能直接在摘要上比；secret 走
      // `secretsFor()`（一次性拿全 provider 的 username→secret 映射）。
      let username: string | undefined;
      if (want === "") {
        username = rows[0]?.username;
      } else {
        const byName = rows.find((r) => r.username === want);
        if (byName) {
          username = byName.username;
        } else {
          // `list()` 摘要**不含 secret**（安全设计，`core/config/types.ts:202-209`），
          // 按 secret 匹配必须逐行 `get()` 拿完整凭据再比；
          // 按 `secretsFor()` 一次批量取比逐个 get 更省 IO —— 账号数个位，没差。
          const bySecret = await deps.vault.secretsFor(providerId);
          for (const [name, secret] of bySecret) {
            if (secret === want) {
              username = name;
              break;
            }
          }
        }
      }
      if (username === undefined) return null;
      const row = await deps.vault.get(providerId, username);
      if (!row) return null;
      const secret = typeof row.secret === "string" ? row.secret : "";
      return {
        type: row.refreshSecret ? "oauth" : "api",
        key: secret,
        access: secret,
        cookie: secret,
        // username 带上（task-24）：插件能知道「现在用的是哪个账号」——
        // 与网关侧 src/plugin-host.ts accountFromRow 同款，多账号调试时
        // 不然根本分不出哪条凭据在被使用。
        username: row.username,
        ...(row.refreshSecret ? { refresh: row.refreshSecret } : {}),
        ...(row.expiresAt ? { expires: row.expiresAt } : {}),
        ...(row.raw && typeof row.raw === "object" ? (row.raw as Record<string, unknown>) : {}),
      };
    } catch {
      return null;
    }
  };

  /** 库里的既有座位（判重链用；只取身份字段，不碰 secret）。 */
  const existingSeatsOf = async (providerId: string): Promise<ExistingSeat[]> => {
    try {
      const rows = await deps.vault.list(providerId);
      return rows.map((r) => ({
        username: r.username,
        uid: typeof r.raw?.uid === "string" ? r.raw.uid : null,
        accountId: typeof r.raw?.accountId === "string" ? r.raw.accountId : null,
        // region 也在 raw 里（task-9）：匿名身份（设备码拿不到 phone/email/user_id）
        // 的登录按 region 选座位，region 是凭据行自带的、不随 token 轮换。
        region: typeof r.raw?.region === "string" ? r.raw.region : null,
        // op_group_id（task-24）：上游账号身份，判重链第 1 级。
        opGroupId: typeof r.raw?.opGroupId === "string" ? r.raw.opGroupId : null,
      }));
    } catch {
      return [];
    }
  };

  /**
   * 登录成功 → 凭据落库 + 密钥在场刷新（顺序照 adoptChannelAccount 2026-12-13 修复：
   * 先 syncRegistry 再 secretsFor 重探测，反了会读到空注册表）。
   *
   * 座位判定（task-24，2026-12-19 四级；前两级为 task-9 既有行为）：
   * 0. **显式座位**（`targetUsername` 命中库里已有行）：跳过判重，
   *    直接覆盖那一行 —— 面板「重新授权某个账号」点名座位时的语义。
   * 1. **上游账号身份**（`op_group_id` 命中已有行）：minimax 登录成功后由插件
   *    只读探测 membership 带回（`result.metadata.opGroupId`）。它是**账号**级
   *    身份 —— 同一账号的两个设备会话也相同（实测 `minimax` 与 `minimax#3`
   *    逐字相同），同账号重登（含跨设备/跨会话）据此**就地覆盖那一行**，不再
   *    开新座位。拿不到 op_group_id（探测失败 / 老插件）时本级自动跳过。
   * 1b. **历史行兜底**（task-25）：op_group_id 在场但没命中、且**库里没有任何
   *    座位携带它**（这些行是回填生效前的历史行）⇒ 退化为 uid/accountId 命中；
   *    匿名身份再退化为 region 命中（**必须唯一** —— 多座位同 region 时分不清
   *    登的是哪一号，不猜，宁可开新座位：猜错会把另一个账号的凭据整行覆盖）。
   *    命中即覆盖该座位并**补写 opGroupId**（下一轮起第 1 级直接命中）。回填
   *    一旦生效（任一座位带上 opGroupId）本兜底自动失效。
   *    ⚠️ op_group_id 在场、库里已有座位携带它、却没命中 = 真新账号 ⇒ 直接开新
   *    座位，**不**回落 region（会把另一个账号的同 region 座位误覆盖）。
   * 2. **匿名身份 + 声明 region**：minimax 设备码登录拿不到真实身份（uid/accountId
   *    全空），metadata 里有 region（设备码的地区作用域）。此时复用**同 region
   *    的已有座位**就地覆盖 —— 不然每次重登都开新座位（minimax#2/#3…），旧行被
   *    上游作废 refresh_token 变死号。座位原有的 uid/accountId 继承进新 raw
   *    （判重键稳定；不会把显示名弄丢）。region 匹配不到任何行时不猜（首次登录
   *    走 accountKeyOf 开新座位）。
   * 3. 其余：accountKeyOf 原逻辑（uid/accountId 命中已有行 → 复用；否则新座位）。
   */
  const persistSuccess = async (
    providerId: string,
    result: LoginSuccess,
    targetUsername?: string,
  ): Promise<{ username: string; seatNotice?: string } | { error: string }> => {
    const existing = await existingSeatsOf(providerId);
    const explicitSeat =
      targetUsername !== undefined
        ? existing.find((a) => a.username === targetUsername)
        : undefined;
    if (targetUsername !== undefined && explicitSeat === undefined) {
      return { error: `目标座位 ${providerId}/${targetUsername} 不存在，无法就地覆盖（先不带座位登录可新建）` };
    }
    const hasIdentity =
      (typeof result.uid === "string" && result.uid !== "") ||
      (typeof result.accountId === "string" && result.accountId !== "");
    const regionOf = (v: unknown): string | undefined =>
      typeof v === "string" && v !== "" ? v : undefined;
    const loginRegion = regionOf((result.metadata ?? {})["region"]);
    // 上游账号身份（task-24）：minimax 登录成功后由插件只读探测 membership 的
    // op_group_id，随 metadata 带回。它是账号级身份（同账号两个设备会话也相同），
    // 判重优先按它匹配；拿不到（探测失败）时为 undefined ⇒ 本级跳过、退化旧判据。
    const loginOpGroupId = regionOf((result.metadata ?? {})["opGroupId"]);
    // 匿名身份 + 声明了 region ⇒ 同 region 座位就地覆盖（理由见 docstring 第 2 级）。
    // 旧行没写 region 的（早期设备码脚本产物）也算候选 —— 没有更准的信号时不猜，
    // 但也不让「字段缺失」把活座位判成不可复用。
    const anonymousSeat =
      !hasIdentity && loginRegion !== undefined
        ? existing.find((a) => a.region == null || a.region === loginRegion)
        : undefined;
    // 上游身份命中已有座位 ⇒ 覆盖那一行（同账号重登不开新座位）。
    const opGroupIdSeat =
      loginOpGroupId !== undefined
        ? existing.find((a) => a.opGroupId === loginOpGroupId)
        : undefined;
    // 历史行兜底（task-25，2026-12-19 用户实测「修了 7d4b333 仍重复出座位」）：
    // op_group_id 在场但没命中、且**库里没有任何座位携带它**（这些行是回填生效
    // 前的历史行）⇒ 退化为 uid/accountId 命中；匿名身份再退化为 region 命中。
    // region 命中**必须唯一**：多座位同 region 时分不清登的是哪一号，不猜 ——
    // 宁可开新座位，猜错会把另一个账号的凭据整行覆盖（用户实测 minimax 与
    // minimax#4 正是「两张历史座位、同 region」的形态）。命中即覆盖并补写
    // opGroupId（见下面 raw 合并）。回填一旦生效（hasAnyOpGroupId 为真）本
    // 兜底自动失效，回到「没命中 = 真新账号」。
    const hasAnyOpGroupId = existing.some((a) => a.opGroupId !== null);
    // 历史行兜底命中（task-25）：uid/accountId 命中 → 该座位；匿名身份再退化为
    // region 命中（**必须唯一**）。命中即覆盖并补写 opGroupId（见下面 raw 合并）。
    const legacySeatOf = (): ExistingSeat | undefined => {
      if (loginOpGroupId === undefined || opGroupIdSeat !== undefined || hasAnyOpGroupId) {
        return undefined; // 回填已生效（hasAnyOpGroupId）⇒ 兜底失效，回到「没命中 = 真新账号」
      }
      if (hasIdentity) {
        return existing.find(
          (a) =>
            (typeof result.uid === "string" && result.uid !== "" && a.uid === result.uid) ||
            (typeof result.accountId === "string" && result.accountId !== "" && a.accountId === result.accountId),
        );
      }
      if (loginRegion === undefined) return undefined;
      const regionHits = existing.filter((a) => a.region == null || a.region === loginRegion);
      return regionHits.length === 1 ? regionHits[0] : undefined;
    };
    const legacySeat = legacySeatOf();
    // ⚠️ op_group_id 在场（探测成功）但没命中、且库里已有座位携带它（回填已
    // 生效）= **真新账号** ⇒ 直接开新座位，**不**回落 region 判据 —— region
    // 太粗，会把另一个账号的同 region 座位误覆盖（正是本任务要消灭的形态）。
    // 回填未生效（历史行）时走 legacySeat 兜底；uid/accountId 命中不受影响：
    // 那条走 accountKeyOf，与 op_group_id 同级的真实身份判据。
    const seat =
      explicitSeat ?? opGroupIdSeat ?? legacySeat ?? (loginOpGroupId !== undefined ? undefined : anonymousSeat);
    const username =
      seat !== undefined ? seat.username : accountKeyOf(providerId, result, existing).username;
    // 先补建 provider 行（credential.provider 是外键）——否则首次登录必撞
    // FOREIGN KEY constraint failed。幂等，已存在不动。
    try {
      deps.ensureProvider(providerId);
    } catch (err) {
      return { error: `provider 行创建失败：${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      await deps.vault.put({
        provider: providerId,
        username,
        // api 型用 key，oauth 型用 access（两种凭据都映射到 secret 列）。
        secret: String(result.key ?? result.access ?? ""),
        refreshSecret:
          typeof result.refresh === "string" && result.refresh !== "" ? result.refresh : undefined,
        expiresAt: normalizeExpiresSeconds(result.expires),
        raw: {
          ...(result.metadata ?? {}),
          // 覆盖座位时继承该座位已有的 uid/accountId：本次登录拿不到身份时，
          // 下一轮判重/面板展示仍有稳定键（不伪造上游身份，只保留库里已有的）。
          ...(typeof result.uid === "string" && result.uid !== ""
            ? { uid: result.uid }
            : typeof seat?.uid === "string" && seat.uid !== ""
              ? { uid: seat.uid }
              : {}),
          ...(typeof result.accountId === "string" && result.accountId !== ""
            ? { accountId: result.accountId }
            : typeof seat?.accountId === "string" && seat.accountId !== ""
              ? { accountId: seat.accountId }
              : {}),
          // op_group_id（task-24/task-25）：metadata 带了（探测成功）就用它；
          // 没带（探测失败）但被覆盖的座位有 → 继承座位原有的 —— 判重键不因一次
          // 探测失败丢失。兜底并座（legacySeat）时同样把本次拿到的写进该行：
          // 历史座位从此带上 opGroupId，下一轮起第 1 级直接命中、不再堆 #N。
          ...(loginOpGroupId !== undefined
            ? { opGroupId: loginOpGroupId }
            : typeof seat?.opGroupId === "string" && seat.opGroupId !== ""
              ? { opGroupId: seat.opGroupId }
              : {}),
        },
      });
    } catch (err) {
      return { error: `凭据落库失败：${err instanceof Error ? err.message : String(err)}` };
    }
    try {
      deps.syncRegistry();
      const map = await deps.vault.secretsFor(providerId);
      for (const username of deps.listAccounts(providerId)) {
        deps.secretPresence.set(`${providerId}/${username}`, map.has(username));
      }
    } catch {
      /* 探测失败不改行为：下次启动/下次写库会重新探测 */
    }
    // 命中已有座位（覆盖而非新建）时带回说明：面板据此让用户明白「这次不是加了新号」
    // （task-24：症状正是用户以为登进了第二个账号，实际覆盖的还是第一个）。
    return {
      username,
      ...(seat !== undefined ? { seatNotice: `登录命中已有账号，已覆盖座位 ${seat.username}` } : {}),
    };
  };

  /** 拿某个 provider 的 auth.methods 原始数组（Bun 插件在子进程里，走 RPC 取元数据）。 */
  const rawMethodsOf = async (
    providerId: string,
    bun: BunPluginRpcPort | undefined,
  ): Promise<{ ok: true; methods: unknown[] } | { ok: false; error: string }> => {
    if (bun) {
      const outcome = await callPlugin(
        "authMethods",
        () => bun.authMethods(),
        undefined,
        t.authMethodsMs,
      );
      if (!outcome.ok) return { ok: false, error: `读取登录方法失败：${outcome.error}` };
      return { ok: true, methods: Array.isArray(outcome.value) ? outcome.value : [] };
    }
    const hooks = deps.hooksOf(providerId);
    if (!hooks?.auth) return { ok: false, error: `插件 ${providerId} 未加载或没有 auth 钩子` };
    return { ok: true, methods: Array.isArray(hooks.auth.methods) ? hooks.auth.methods : [] };
  };

  /**
   * 把终态会话落成视图 + **标记退役**（2026-12-15 修）。
   *
   * 旧实现：终态即 `sessions.delete` ⇒ 面板那 2s 一次的状态轮询只会得到
   * 「会话不存在或已结束」—— 失败原因被吞、界面永远停在「进行中…」（用户截图
   * 报的现象）。现在保留终态视图（带 error / username），由 `pluginLoginStatus`
   * 交给面板；过期由 `sweepRetired` 清扫。
   */
  const retire = (record: SessionRecord): void => {
    if (record.retiredAtMs === undefined) record.retiredAtMs = Date.now();
  };

  /** 进入终态的会话保留 `RETIRED_SESSION_TTL_MS`，之后丢弃。 */
  const sweepRetired = (nowMs = Date.now()): void => {
    for (const [id, record] of sessions) {
      if (record.retiredAtMs !== undefined && nowMs - record.retiredAtMs > RETIRED_SESSION_TTL_MS) {
        sessions.delete(id);
      }
    }
  };

  /** 会话视图 + 座位覆盖说明（task-24）：命中已有账号时让用户看懂「不是加了新号」。 */
  const sessionViewOf = (record: SessionRecord): LoginSessionView => ({
    ...loginSessionView(record.session, record.username),
    ...(record.seatNotice !== undefined ? { seatNotice: record.seatNotice } : {}),
  });

  /** 把终态会话落成视图（保留会话供面板查询）。 */
  const settle = (record: SessionRecord): PluginLoginResult => {
    const { session } = record;
    if (session.state === "success" || session.state === "failed") retire(record);
    sweepRetired();
    return { ok: session.state !== "failed", session: sessionViewOf(record) };
  };

  /** 成功态 → 落库 + 刷新在场（落库失败把会话转成 failed 并如实带原因）。 */
  const finishSuccess = async (record: SessionRecord): Promise<void> => {
    const { session } = record;
    if (session.state !== "success" || !session.result) return;
    const persisted = await persistSuccess(session.providerId, session.result, record.targetUsername);
    if ("error" in persisted) {
      session.state = "failed";
      session.error = persisted.error;
    } else {
      record.username = persisted.username;
      // 命中已有座位（覆盖而非新建）的说明随会话视图回给面板（task-24）。
      record.seatNotice = persisted.seatNotice;
      // 凭据已换新 ⇒ 运行期派生状态（额度缓存/冷却闸）必须失效并重新探测，
      // 否则页面/调度读到的还是登录前的旧快照（含旧 error），冷却闸还会挡住
      // 随后 interval_hours 内的重探（用户报「登录成功后剩余积分不更新」）。
      // 通知失败不影响登录结果：额度读页/自动刷新会自愈。
      try {
        deps.onCredentialChanged?.(session.providerId, persisted.username);
        notifyCredentialChanged(session.providerId, persisted.username);
      } catch {
        /* 通知失败不影响登录结果：额度下次读页/自动刷新会自愈 */
      }
    }
  };

  return {
    async pluginMethods(providerId: string): Promise<PluginMethodsResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      const bun = deps.bunHostOf?.(providerId);
      const methods = await rawMethodsOf(providerId, bun);
      if (!methods.ok) return { ok: false, error: methods.error };
      return {
        ok: true,
        providerId,
        methods: normalizeAuthMethods(methods.methods),
      };
    },

    async pluginLogin(
      providerId: string,
      methodIndex: number,
      inputs: Record<string, unknown>,
    ): Promise<PluginLoginResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      const bun = deps.bunHostOf?.(providerId);
      const raw = await rawMethodsOf(providerId, bun);
      if (!raw.ok) return { ok: false, error: raw.error };

      // 保留键 `__seat`（task-9）：面板「重新授权某个账号」点名要覆盖的座位。
      // 从 inputs 剥离后随会话保留 —— 插件只认自己 prompts 声明的字段，
      // 保留键绝不进 authorize/ask（否则插件会把它当业务输入）。
      const seatInput =
        typeof inputs[LOGIN_SEAT_INPUT_KEY] === "string" ? inputs[LOGIN_SEAT_INPUT_KEY].trim() : "";
      const pluginInputs = { ...inputs };
      if (seatInput !== "") delete pluginInputs[LOGIN_SEAT_INPUT_KEY];
      const started = beginLogin({ providerId, methodIndex, rawMethods: raw.methods, inputs: pluginInputs });
      if (!started.ok) return { ok: false, error: started.error };
      const { session } = started;
      const record: SessionRecord = {
        session,
        rawMethods: raw.methods,
        controller: new AbortController(),
        ...(seatInput !== "" ? { targetUsername: seatInput } : {}),
      };
      sessions.set(session.id, record);

      const methodEntry = raw.methods[methodIndex];
      if (!methodEntry || typeof methodEntry !== "object") {
        sessions.delete(session.id);
        return { ok: false, error: `插件没有第 ${methodIndex} 个登录方法` };
      }
      const entry = methodEntry as Record<string, unknown>;

      /**
       * `ask()` 多步问答（2026-12-13，magpie HOOKS.md「陷阱 5」）。
       *
       * 契约：`ask(inputs)` 每次返回**下一个问题**，问完返回 `null`；
       * magpie 用它把「邀请码 → 主登录」这类问题串起来。`prompts` 是静态列表
       * （面板渲染靠它），`ask` 才是真正驱动流程的那个。
       *
       * 为什么必须调：phanthycode 的 `ask` 会解析邀请源并写 `pendingInviteSource`，
       * `authorize` 读这个副作用包登录 URL —— 不先跑 ask 等于没问过。
       * 它把「邀请码可留空」写在 message 里（空串 = 自动），所以宿主也不能
       * 把空输入拦成「缺字段」。
       *
       * ⚠ `ask` 可能是 async（phanthycode 是 `async ask(inputs)`）—— 必须 await。
       * 抛错如实转成会话错误，不静默继续（否则会带着半截 inputs 去 authorize）。
       * 返回非 null = 插件还想问下一轮：Phase 1 面板没有多轮问答 UI，如实报
       * 「还需输入 X」而不是假装成功。
       */
      const askFn = typeof entry.ask === "function" ? entry.ask : undefined;
      if (askFn) {
        let next: unknown;
        try {
          next = await Promise.resolve(
            (askFn as (inputs: Record<string, unknown>) => unknown)(session.inputs),
          ).catch((err: unknown) => {
            throw err;
          });
        } catch (err) {
          session.state = "failed";
          session.error = `插件 ask() 异常：${err instanceof Error ? err.message : String(err)}`;
          return settle(record);
        }
        if (next !== null && next !== undefined) {
          const promptMsg =
            next && typeof next === "object" && typeof (next as { message?: unknown }).message === "string"
              ? String((next as { message: string }).message)
              : "";
          session.state = "failed";
          session.error =
            promptMsg !== ""
              ? `插件需要更多输入：${promptMsg}（多轮问答待 Phase 2）`
              : "插件需要更多输入，但当前不支持多轮问答";
          return settle(record);
        }
      }

      // ── Bun 子进程插件：函数过不了 stdio，authorize 在子进程里跑 ──
      if (bun) {
        const outcome = await callPlugin(
          "authorize",
          (signal) => bun.authorize(methodIndex, session.inputs, signal),
          record.controller.signal,
          t.authorizeMs,
        );
        if (!outcome.ok) {
          session.state = "failed";
          session.error = outcome.error;
          return settle(record);
        }
        // 子进程对 oauth+auto 已在内部完成回调（无需用户填 code），这里直接拿终态；
        // 对 method:"code" 回的是重定向元数据 → awaiting_code 等用户粘码。
        applyAuthorizeResult(session, outcome.value);
        await finishSuccess(record);
        return settle(record);
      }

      // ── Node 直调插件 ──
      const authorize = typeof entry.authorize === "function" ? entry.authorize : undefined;
      if (!authorize) {
        sessions.delete(session.id);
        return { ok: false, error: "该登录方法没有 authorize 钩子（插件契约违约）" };
      }
      // authorize 也走统一出口：超时/取消/抛错都如实转成会话错误（插件卡死
      // 不会把面板挂住 —— race 兜底，不等真实的分钟级超时）。
      const authorizeOutcome = await callPlugin(
        "authorize",
        (signal) => authorize(session.inputs, { signal }),
        record.controller.signal,
        t.authorizeMs,
      );
      if (!authorizeOutcome.ok) {
        session.state = "failed";
        session.error = authorizeOutcome.error;
        return settle(record);
      }
      const rawResult = authorizeOutcome.value;
      // api 型 authorize 直接回 success（免浏览器）→ 收窄函数本身就能落 success。
      applyAuthorizeResult(session, rawResult);

      if (session.state === "polling" || session.state === "awaiting_code") {
        // oauth 型：authorize 返回的重定向带 callback 闭包 —— 暂存给后续流程
        //（auto 立刻调；code 等用户粘码后调）。
        const cb = (rawResult as { callback?: unknown }).callback;
        if (typeof cb === "function") {
          record.callbackFn = cb as SessionRecord["callbackFn"];
        }
      }
      if (session.state === "polling") {
        // oauth+auto：**立即把 URL 交给面板，callback 后台等**（2026-12-13 改）。
        //
        // 旧实现整个流程在一个 HTTP 请求内阻塞：pluginLogin 挂 180s（超时或成功）
        // 才返回 —— 期间用户**拿不到 URL**，只能干等插件自己弹的窗口；窗口没
        // 注意到就是 180s 白等（phanthycode 两次实测）。magpie 语义是 authorize
        // 返回后面板展示 url+instructions，用户可以自己开浏览器（已登录的域
        // 直接是授权确认页，秒完成）。
        //
        // 所以这里：① 立刻返回会话视图（state 仍为 polling，带 url）；②
        // callback 在后台跑（成功落库 / 失败写会话），用户稍后用
        // pluginModels / 下次登录验证结果。会话保留到 callback 终态，重复
        // 发起会产生新会话 —— 与 magpie「同一时刻一个待处理登录」一致。
        if (!record.callbackFn) {
          session.state = "failed";
          session.error = "插件 method:auto 但 authorize 没有返回 callback";
          return settle(record);
        }
        const callbackFn = record.callbackFn;
        const controller = record.controller;
        // WorkBuddy 扫码是「authorize 只给授权页、callback 内部轮询」—— 与 magpie
        // 常见的「callback 等一次回调」不同,需要按会话自己的生死线给足时间。
        const timeoutMs =
          session.providerId === "workbuddy"
            ? Math.max(t.callbackMs, WORKBUDDY_QR_CALLBACK_TIMEOUT_MS)
            : t.callbackMs;
        // fire-and-forget：错误只写会话，绝不向上抛（没人接）。
        void (async () => {
          try {
            const outcome = await callPlugin(
              "callback",
              (signal) => callbackFn(undefined, { signal }),
              controller.signal,
              timeoutMs,
            );
            if (!outcome.ok) {
              applyCallbackResult(session, { type: "failed", error: outcome.error });
            } else {
              applyCallbackResult(session, outcome.value);
            }
            await finishSuccess(record);
          } catch (err) {
            session.state = "failed";
            session.error = err instanceof Error ? err.message : String(err);
          } finally {
            // ⚠️ 2026-12-15 修（用户截图：扫码登录卡在「进行中…」）：旧实现这里
            // **无条件** `sessions.delete` ⇒ callback 失败/超时后会话没了，面板
            // 轮询只会得到「会话不存在」、永远转圈、错误也看不到。现在终态
            // （failed/success）会话保留 TTL 让 `pluginLoginStatus` 读到；
            // 只有用户取消（pluginLoginCancel = 面板已经放弃）才删。
            retire(record);
            sweepRetired();
          }
        })();
        // 立刻把带 URL 的视图交给调用方（不等 callback）。
        return { ok: true, session: loginSessionView(session) };
      }
      await finishSuccess(record);
      return settle(record);
    },

    async pluginLoginCallback(sessionId: string, code: string | undefined): Promise<PluginLoginResult> {
      const record = sessions.get(sessionId);
      if (!record) {
        return {
          ok: false,
          session: pluginLoginMissingView(sessionId, "会话不存在或已结束"),
          error: "会话不存在或已结束",
        };
      }
      const { session, rawMethods } = record;
      if (session.state !== "awaiting_code") {
        return { ok: false, error: `会话当前状态是 ${session.state}，不接受 code 提交` };
      }
      // callback 前重校验：会话建立时 inputs 已验过一次，这里防御 inputs 被绕路篡改
      // 的形状（缺项如实报错）。
      const check = validatePrompts(rawMethods[session.methodIndex], session.inputs);
      if (!check.ok) {
        session.state = "failed";
        session.error = check.error;
        return settle(record);
      }
      const methodEntry = rawMethods[session.methodIndex] as Record<string, unknown> | undefined;

      const bun = deps.bunHostOf?.(session.providerId);
      if (bun) {
        const callbackTimeoutMs =
          session.providerId === "workbuddy"
            ? Math.max(t.callbackMs, WORKBUDDY_QR_CALLBACK_TIMEOUT_MS)
            : t.callbackMs;
        const outcome = await callPlugin(
          "callback",
          (signal) => bun.callback(session.methodIndex, code, signal),
          record.controller.signal,
          callbackTimeoutMs,
        );
        if (!outcome.ok) {
          applyCallbackResult(session, { type: "failed", error: outcome.error });
        } else {
          applyCallbackResult(session, outcome.value);
        }
      } else {
        const callback =
          record.callbackFn ??
          (typeof methodEntry?.callback === "function"
            ? (methodEntry.callback as SessionRecord["callbackFn"])
            : undefined);
        if (!callback) {
          session.state = "failed";
          session.error = "该登录方法没有 callback（插件契约违约）";
          return settle(record);
        }
        const outcome = await callPlugin(
          "callback",
          (signal) => callback(code, { signal }),
          record.controller.signal,
          t.callbackMs,
        );
        if (!outcome.ok) {
          applyCallbackResult(session, { type: "failed", error: outcome.error });
        } else {
          applyCallbackResult(session, outcome.value);
        }
      }

      await finishSuccess(record);
      return settle(record);
    },

    async pluginLoginCancel(sessionId: string): Promise<PluginLoginResult> {
      const record = sessions.get(sessionId);
      if (!record) {
        return {
          ok: false,
          session: pluginLoginMissingView(sessionId, "会话不存在或已结束"),
          error: "会话不存在或已结束",
        };
      }
      record.controller.abort();
      record.session.state = "failed";
      record.session.error = "已取消";
      const result = settle(record);
      // 取消是用户主动放弃：会话直接丢掉（不是被吞掉的错误）。
      sessions.delete(sessionId);
      return result;
    },

    /**
     * 查询会话状态（2026-12-15）—— 面板拿到 polling 视图后的状态轮询入口。
     *
     * 返回规则：
     * - 会话不存在（从未有过 / 已被取消 / 终态过期被清扫）→ failed 视图，
     *   error「会话不存在或已结束」（面板据此停止轮询并显示，不再永远转圈）；
     * - 会话在途（polling / awaiting_code）→ 当前视图，ok:true；
     * - 会话终态（success / failed）→ 终态视图（带 username / error），ok 跟随状态。
     *
     * ⚠️ 这里**只读**：不改会话状态、不触发落库（落库在后台 callback 里做）。
     */
    async pluginLoginStatus(sessionId: string): Promise<PluginLoginResult> {
      const record = sessions.get(sessionId);
      if (!record) {
        const error = "会话不存在或已结束";
        return { ok: false, session: pluginLoginMissingView(sessionId, error), error };
      }
      return {
        ok: record.session.state !== "failed",
        session: sessionViewOf(record),
      };
    },

    async pluginModels(
      providerId: string,
      account?: string,
    ): Promise<PluginModelsResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      const bun = deps.bunHostOf?.(providerId);
      let value: unknown;
      if (bun) {
        const outcome = await callPlugin(
          "models",
          (signal) => bun.models({ id: providerId }, signal),
          undefined,
          t.modelsMs,
        );
        if (!outcome.ok) return { ok: false, providerId, error: outcome.error };
        value = outcome.value;
      } else {
        const hooks = deps.hooksOf(providerId);
        // PluginBridgeHooks 只有 auth 是显式字段，provider 走索引签名（unknown）——
        // 这里收窄出 models 钩子（§0.4：函数或静态表都接）。
        const providerHook = (hooks?.provider ?? null) as { models?: unknown } | null;
        const modelsFn = typeof providerHook?.models === "function"
          ? (providerHook.models as (
              provider: Record<string, unknown>,
              ctx: { signal?: AbortSignal },
            ) => Promise<unknown>)
          : null;
        if (!modelsFn) {
          // ⚠️ **「没实现 provider.models」≠「插件未加载」**(2026-12-15 修
          // 「CodeArts 无法刷新模型列表」):codearts 等手写插件**故意不实现**
          // `provider.models`（它走原生目录 `/v1/model/builtin`，见
          // magpie-codearts 插件）。旧实现把这两种情况混成同一句
          // 错误，而 `panel/channels-sync.ts` 的回落判据只认**空清单签名**
          // —— 「未加载或不是函数」不在其列 ⇒ 用户点刷新得到的是报错，
          // 「无法刷新」。
          //
          // 现在分开：插件已加载、只是没有这个钩子 ⇒ 如实报「无目录能力」
          // （`NO_CATALOG_CAPABILITY`，与工厂默认实现回的空清单
          // **同一个签名**，面板据此回落原生目录）；插件根本没加载 ⇒ 仍是故障。
          if (!hooks) {
            return { ok: false, providerId, error: `插件 ${providerId} 未加载` };
          }
          return { ok: false, providerId, error: NO_CATALOG_CAPABILITY };
        }
        const providerObj = { id: providerId, ...(providerHook as Record<string, unknown>) };
        // ⚠️ 必须把**账号快照**传进去（2026-12-13 修）：magpie 的
        // `provider.models(provider, { auth, signal })` 第二参带 `auth`，
        // 多数插件靠它拿 cookie/令牌去请求上游（workrally 读 `auth.cookie`
        // 走 /zenstudio/api/user，不传就是「所有账号已退出登录」）。
        // 账号来源与 `pluginLogin` 落库时同一套：vault 里的 secret 即 cookie/key。
        // 可选账号参数（task-24）：传了精确匹配，不传 rows[0]（向后兼容）。
        const snapshot = await accountSnapshotOf(providerId, account);
        const outcome = await callPlugin(
          "models",
          (signal) => modelsFn(providerObj, { ...(snapshot ? { auth: snapshot } : {}), signal }),
          undefined,
          t.modelsMs,
        );
        if (!outcome.ok) return { ok: false, providerId, error: outcome.error };
        value = outcome.value;
      }
      // magpie models 的返回形态（2026-12-15 修「刷出 `extra`/`models` 假模型」）:
      //   1. 数组 [{id,…}] / ["m1","m2"];
      //   2. 以模型 id 为键的对象 {"glm-5.3": {…}}（§0.4）;
      //   3. 包装形态 { models: [...], extra?: {...} }（自带插件工厂/codearts 用）。
      // ⚠️ 旧实现只认 1/2:形态 3 落进 `Object.keys()` ⇒ 把 `models`/`extra` 两个
      // **协议字段名**当成模型 id 写进 `real_model`（用户截图里的两个假模型）。
      // 区分 2 与 3 的判据:**`value.models` 是数组 ⇒ 形态 3,取它**;
      // 否则按形态 2 取 `Object.keys`。真模型的 id 不会恰好叫 `models` 且值是数组。
      const unwrapped = unwrapPluginModels(value);
      const ids = modelIdsOfPluginModels(unwrapped);
      // 无能力 ⇒ 用**统一文案**（见常量注释）：面板据此回落原生目录。
      if (ids.length === 0) return { ok: false, providerId, error: NO_CATALOG_CAPABILITY };
      // 能力字段（2026-12-13）：magpie 的条目是 AI SDK 形状，早先只取 id 把
      // `limit.context`/`limit.output`/`capabilities.input.image` 全丢了，于是
      // 插件渠道在库里窗口永远是 null、视觉永远是 0。这里按条目形状收窄出来，
      // 交给面板写库；**插件没声明就不写键**，让宿主走「补空不覆盖」。
      const capabilities = pluginModelCapabilitiesOf(unwrapped, ids);
      // 逐模型方言（2026-12-14）：与网关的 pluginFamilyForOf 同一来源 ——
      // 都从插件的 `models[m].provider.npm` 推。只在插件声明了才进表。
      // ⚠️ 同样用**解包后**的形状(它读 `models[m]` 逐模型找 npm):直接给外层
      // 会把 `models` 数组本身当模型表,方言永远读不到。
      const families = descriptorOf(providerId, { models: unwrapped }).modelFamilies;
      return {
        ok: true,
        providerId,
        models: ids,
        ...(capabilities ? { capabilities } : {}),
        ...(Object.keys(families).length > 0 ? { families: { ...families } } : {}),
      };
    },

    /**
     * 额度窗口（L2）—— 调插件的 `auth.usage(getAuth, provider, { signal })`。
     *
     * ⚠️ 这条链是**面板链路**，不是推理链路：core/connectors/plugin-bridge.ts:73
     * 明说「本桥只认 auth.loader」—— 那条桥走的是 chat 请求，别把 usage 塞进去
     * （额度查询要的是账号快照 + 用户视角的窗口，跟请求转发是两件事）。
     *
     * ⚠️ `used` 是**已用**百分比（magpie 契约，host.js:4080-4131），不是剩余。
     * 这里原样透传（只做类型收窄），文案由前端负责（前端必须写「已用」）。
     *
     * ⚠️ Bun 子进程插件走不到这里：那条路只伪造了 loader 钩子（src/plugin-host.ts
     * 的 loadOne），usage/action 钩子只活在子进程里、当前没有对应 RPC ——
     * 如实报「不支持」，不假装读到了额度。
     *
     * ⚠️ **周期缓存**（2026-12-24 用户定案「打开页面时，有 1h 内的数据不重新
     * 请求上游」）：ChannelPage 展开插件渠道时自动调本方法 —— 旧实现每次都真打
     * 插件 auth.usage（workbuddy-ai / workrally / codearts / astudio 等每展开
     * 一次打一次上游）。现在 `force=false`（自动路径）时，external_refresh.
     * interval_hours 周期内直接回缓存、不调插件；周期外才真探。缓存含
     * error/signIn —— 周期内连「上次为什么读不全」也一并复用，免得页面因一次
     * 失败反复重探（重探本身也是打上游）。`force=true`（显式刷新）绕过缓存。
     */
    async pluginUsage(
      providerId: string,
      account?: string,
      force?: boolean,
    ): Promise<PluginUsageResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      if (deps.bunHostOf?.(providerId)) {
        return { ok: false, providerId, error: "该插件运行在 Bun 子进程里，额度查询暂不支持" };
      }
      // ── 周期缓存闸（force=false 才守；force=true 清缓存强制真探）──────────
      const key = `${providerId}|${account ?? ""}`;
      if (!force) {
        const now = Date.now();
        // 周期（毫秒）：读注入的现读闭包（宿主半不碰 DB）；缺省 5h 与 constants.ts 同口径。
        const hours = deps.refreshIntervalHours?.();
        const cdMs = Number.isFinite(hours) && hours! > 0 ? hours! * 3_600_000 : 5 * 3_600_000;
        const cached = usageCache.get(key);
        if (cached && now - cached.fetchedAtMs < cdMs) return cached.value;
        const inflight = usageInflight.get(key);
        if (inflight) return inflight;
      } else {
        usageCache.delete(key);
      }
      const p = (async (): Promise<PluginUsageResult> => {
      const hooks = deps.hooksOf(providerId);
      const authHooks = hooks?.auth as { usage?: unknown } | undefined;
      const usageFn = typeof authHooks?.usage === "function" ? authHooks.usage : null;
      if (!usageFn) {
        return { ok: false, providerId, error: `插件 ${providerId} 未加载或没有 auth.usage 钩子` };
      }
      // 账号快照与 pluginModels 同源（vault 的 secret 即 cookie/key）。
      // 可选账号参数（task-24）：传了精确匹配，不传 rows[0]（向后兼容）。
      const snapshot = await accountSnapshotOf(providerId, account);
      const providerObj = { id: providerId, ...(authHooks as Record<string, unknown>) };
      const outcome = await callPlugin(
        "usage",
        (signal) =>
          usageFn(
            async () => snapshot,
            providerObj,
            { signal },
          ),
        undefined,
        t.usageMs,
      );
      if (!outcome.ok) return { ok: false, providerId, error: outcome.error };
      const raw = outcome.value as
        | {
            windows?: unknown;
            actions?: unknown;
            error?: unknown;
            signIn?: unknown;
            /** 插件本轮续期/重登拿到的令牌（宿主据此落库，见下）。 */
            renewed?: unknown;
            /**
             * 上游账号身份（task-25）：minimax 的 membership 应答里的
             * `op_group_id`，probe 随 usage 带回（可选字段，别的渠道不给）。
             */
            opGroupId?: unknown;
          }
        | null
        | undefined;
      // 归一化：used 越界/name 空 的脏条目整项剔除（core 的 normalizeUsageWindows）。
      const windows: PluginUsageWindow[] = normalizeUsageWindows(raw?.windows).map((w) => ({
        name: w.name,
        used: w.used,
        ...(w.amount !== undefined ? { amount: w.amount } : {}),
        ...(w.limit !== undefined ? { limit: w.limit } : {}),
        ...(w.unit !== undefined ? { unit: w.unit } : {}),
        ...(w.resetsAt !== undefined ? { resetsAt: w.resetsAt } : {}),
        ...(w.models && w.models.length > 0 ? { models: w.models } : {}),
      }));
      const actions = normalizeUsageActions(raw?.actions);
      const error = typeof raw?.error === "string" && raw.error.trim() !== "" ? raw.error.trim() : undefined;
      const signIn =
        raw?.signIn === "expired" || raw?.signIn === "kept" || raw?.signIn === "renewed"
          ? raw.signIn
          : undefined;
      // ── 续期令牌落库（task-19，2026-12-19）────────────────────────────────
      // sensenova 插件路径的 usageOf 在 JWT 过期时先试 refresh_token 换新、
      // 失败回落密码重登；旧实现新令牌只在内存用、不写回 vault ⇒ 上轮换发
      // refresh_token 后库里旧值失效，每轮额度探测都重打 refresh → 回落密码
      // 重登 → 「反复登录」。现在插件把新令牌随 usage 回给宿主，宿主用现成
      // vault.rotate rawPatch 写回（与原生 panel/sensenova.ts 的
      // snStoreConsoleJwt / snStoreConsoleRefreshToken 同口径）。
      if (signIn === "renewed") {
        const renewed = (raw?.renewed ?? null) as
          | { consoleJwt?: unknown; consoleRefreshToken?: unknown }
          | null;
        const renewedJwt =
          renewed && typeof renewed.consoleJwt === "string" && renewed.consoleJwt !== ""
            ? renewed.consoleJwt
            : "";
        if (renewedJwt !== "") {
          const patch: Record<string, unknown> = { console_jwt: renewedJwt };
          const renewedRefresh =
            renewed &&
            typeof renewed.consoleRefreshToken === "string" &&
            renewed.consoleRefreshToken !== ""
              ? renewed.consoleRefreshToken
              : "";
          if (renewedRefresh !== "") patch.console_refresh_token = renewedRefresh;
          const target = typeof snapshot?.username === "string" ? snapshot.username : "";
          if (target !== "") {
            // 落库失败不阻断读数：这一轮的额度照样如实回给面板（下次探针
            // 再试一次写回，重试成本与旧实现同级）。
            await deps.vault.rotate(providerId, target, { rawPatch: patch }).catch(() => undefined);
          }
        }
      }
      // ── 死号结论落库（task-20，2026-12-19）────────────────────────────────
      // workbuddy usage 探针确认会话被拒（计费 401 + 只读 account 二次确认）后
      // 回 signIn:"expired"，旧实现只把文案带回面板、不写库 ⇒ repo.ts 的
      // isExpiredCredentialRaw 永不命中 ⇒ 死号不进「跳过」、每请求撞 401，
      // 面板 pluginAccounts 也看不见标记。结论落库后调度跳过该行；重新扫码
      // 登录（persistSuccess 整行覆盖 raw）自然清标记（复用 minimax 链路）。
      // 判据见 DEAD_CREDENTIAL_PROVIDERS 注释（探针鉴权的是不是账号自己的凭据）。
      if (signIn === "expired" && DEAD_CREDENTIAL_PROVIDERS.has(providerId)) {
        const target = typeof snapshot?.username === "string" ? snapshot.username : "";
        if (target !== "") {
          await deps.vault.rotate(providerId, target, { rawPatch: { signIn: "expired" } })
            .catch(() => undefined);
        }
      }
      // ── 上游账号身份回填（task-25，2026-12-19 用户实测「修了判重仍重复出座位」）──
      // minimax 的 membership 应答里有 op_group_id（**账号**级身份：同账号两个设备
      // 会话也相同），probe 已随 usage 带回。判重链第 1 级（op_group_id 命中已有
      // 座位）**只认 raw.opGroupId** —— 历史座位 raw 里没有这个字段（7d4b333 才
      // 开始写）⇒ 同账号重登每轮都判「真新账号」⇒ 堆 minimax/#2/#3/#4。
      // 探测每轮都打 membership，这里把身份就地补写进 raw；**值没变就不写**
      // （rotate 会发事件 + 触发下游重探，每轮探测都写是纯浪费）。
      const loginIdentity = raw?.opGroupId;
      if (typeof loginIdentity === "string" && loginIdentity.trim() !== "") {
        const target = typeof snapshot?.username === "string" ? snapshot.username : "";
        if (target !== "") {
          try {
            const current = await deps.vault.get(providerId, target);
            const existingId =
              current && typeof current.raw?.opGroupId === "string" ? current.raw.opGroupId : "";
            if (existingId !== loginIdentity) {
              await deps.vault.rotate(providerId, target, { rawPatch: { opGroupId: loginIdentity } });
            }
          } catch {
            /* 回填失败不阻断读数：下一轮探测再试（与续期落库同口径） */
          }
        }
      }
      // ⚠️ ok 只表示「调用本身成功」；插件自报的失败原因走 error/signIn，
      // 窗口照样带回来 —— 前端要能同时显示「读到了什么」和「为什么读不全」。
      return {
        ok: true,
        providerId,
        windows,
        actions,
        ...(error ? { error } : {}),
        ...(signIn ? { signIn } : {}),
      };
      })();
      // 单飞登记 + 在途结束清理 + 无论成败都写缓存（失败快照也缓存，避免周期内反复重探）。
      // 例外：「插件未加载 / 没有 auth.usage 钩子」是**能力可用性**状态不是数据 ——
      // 插件热重载后刚加载成功就该立即可见，缓存它会把「还没加载」钉一个周期。
      const tracked = p.finally(() => usageInflight.delete(key));
      usageInflight.set(key, tracked);
      void tracked
        .then((v) => {
          if (v.error?.includes("未加载或没有 auth.usage 钩子")) return;
          usageCache.set(key, { fetchedAtMs: Date.now(), value: v });
        })
        .catch(() => undefined);
      return tracked;
    },

    /**
     * 动作（L3）—— 调插件的 `auth.action(getAuth, provider, { id })`。
     *
     * ⚠️ 动作**可能产生文件**（如导出账号 JSON）：这里只把插件回的 message
     * 原样带回面板，由用户自己决定去不去看那个路径 —— 面板不自动打开、不下载。
     */
    async pluginAction(
      providerId: string,
      actionId: string,
      account?: string,
    ): Promise<PluginActionResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      if (!actionId) return { ok: false, providerId, error: "动作 id 不能为空" };
      if (deps.bunHostOf?.(providerId)) {
        return { ok: false, providerId, error: "该插件运行在 Bun 子进程里，动作按钮暂不支持" };
      }
      const hooks = deps.hooksOf(providerId);
      const authHooks = hooks?.auth as { action?: unknown } | undefined;
      const actionFn = typeof authHooks?.action === "function" ? authHooks.action : null;
      if (!actionFn) {
        return { ok: false, providerId, error: `插件 ${providerId} 未加载或没有 auth.action 钩子` };
      }
      // 可选账号参数（task-24）：传了精确匹配，不传 rows[0]（向后兼容）。
      const snapshot = await accountSnapshotOf(providerId, account);
      const providerObj = { id: providerId, ...(authHooks as Record<string, unknown>) };
      const outcome = await callPlugin(
        "action",
        (signal) => actionFn(async () => snapshot, providerObj, { id: actionId, signal }),
        undefined,
        t.actionMs,
      );
      if (!outcome.ok) return { ok: false, providerId, error: outcome.error };
      const raw = outcome.value as { message?: unknown; messages?: unknown } | null | undefined;
      const message =
        typeof raw?.message === "string" && raw.message.trim() !== ""
          ? raw.message
          : Array.isArray(raw?.messages)
            ? raw.messages
                .filter((m): m is string => typeof m === "string")
                .join("；")
            : "";
      return {
        ok: true,
        providerId,
        ...(message ? { message } : {}),
      };
    },

    /**
     * 签到（2026-12-14）—— 调插件的 `auth.checkin(getAuth, provider)`。
     *
     * ⚠️ magpie 契约里 checkin **没有 claim 参数**：插件自己判断今天签过没、
     * 自己决定领不领（`host.js:4284-4337` 的六态 outcome 就是为此设计的）。
     * 所以 `claim=false`（只读）在本路径上等于**也调一次钩子**—— 只能说清
     * 「不真领取」这件事实由 panel 侧措辞承担，宿主不能假装「没调用」。
     * 这是与原生渠道（trae 有独立 status/claim 端点）**已知的语义差异**，
     * 写在这里防止后来者误以为漏了分支。
     *
     * 没有钩子 → `{ok:true, supported:false}`：能力缺失不是失败。
     */
    async pluginCheckin(
      providerId: string,
      claim: boolean,
      account?: string,
    ): Promise<PluginCheckinResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      if (deps.bunHostOf?.(providerId)) {
        // Bun 子进程宿主目前只有 loader RPC（BunPluginHost 未实现 checkin），
        // 如实报「不支持」，不假装签到了。
        return { ok: false, providerId, error: "该插件运行在 Bun 子进程里，签到暂不支持" };
      }
      const hooks = deps.hooksOf(providerId);
      const authHooks = hooks?.auth as { checkin?: unknown } | undefined;
      const checkinFn = typeof authHooks?.checkin === "function" ? authHooks.checkin : null;
      if (!checkinFn) {
        return { ok: true, providerId, supported: false };
      }
      // 可选账号参数（task-24）：传了精确匹配，不传 rows[0]（向后兼容）。
      const snapshot = await accountSnapshotOf(providerId, account);
      const providerObj = { id: providerId, ...(authHooks as Record<string, unknown>) };
      // 与 pluginUsage 同款：钩子可能长时间打上游，用独立超时。
      const outcome = await callPlugin(
        "checkin",
        (signal) => checkinFn(async () => snapshot, providerObj, { signal }),
        undefined,
        t.actionMs,
      );
      if (!outcome.ok) return { ok: false, providerId, supported: true, error: outcome.error };
      const raw = outcome.value as
        | {
            outcome?: unknown;
            credit?: unknown;
            streak?: unknown;
            message?: unknown;
            signIn?: unknown;
          }
        | null
        | undefined;
      const outcomeWord =
        raw?.outcome === "claimed" ||
        raw?.outcome === "done" ||
        raw?.outcome === "ineligible" ||
        raw?.outcome === "inactive" ||
        raw?.outcome === "captcha" ||
        raw?.outcome === "failed"
          ? raw.outcome
          : undefined;
      const credit = typeof raw?.credit === "number" && Number.isFinite(raw.credit) ? raw.credit : undefined;
      const streak = typeof raw?.streak === "number" && Number.isFinite(raw.streak) ? raw.streak : undefined;
      const message =
        typeof raw?.message === "string" && raw.message.trim() !== "" ? raw.message.trim() : undefined;
      // `claim=false` 但插件实际已签 → 面板按 done 显示「今日已签」；
      // `claim=true` 也返回 done 时同样如实（幂等重跑不是失败）。
      void claim;
      return {
        ok: true,
        providerId,
        supported: true,
        ...(outcomeWord ? { outcome: outcomeWord } : {}),
        ...(credit !== undefined ? { credit } : {}),
        ...(streak !== undefined ? { streak } : {}),
        ...(message ? { message } : {}),
      };
    },

    /**
     * 列账号（task-24）：vault 摘要 + 本地状态推断，**不打上游**。
     *
     * `expired` 的来源是 raw 里存的 `signIn:"expired"` —— 那是插件 usage
     * 探测失败时落库的结论（`pluginUsage` 把 `signIn` 透传给面板、面板把
     * 结论写回 raw 的链路），不是这里现探的。没有探测过的行给 `ok`：
     * **宁可不标死号，也不猜**（猜错会把活号藏起来，正是本任务要消灭的形态）。
     */
    async pluginAccounts(providerId: string): Promise<PluginAccountsResult> {
      if (!providerId) return { ok: false, error: "providerId 不能为空" };
      try {
        const rows = await deps.vault.list(providerId);
        const nowSec = Math.floor(Date.now() / 1000);
        const first = rows[0]?.username;
        const accounts: PluginAccountEntry[] = [];
        for (const r of rows) {
          // 摘要不含 refreshSecret（安全设计），oauth 判型要逐行 get。
          // 账号数是个位数，逐行读的开销可忽略。
          const cred = await deps.vault.get(providerId, r.username);
          const raw = r.raw as Record<string, unknown> | null;
          const isOAuth = typeof cred?.refreshSecret === "string" && cred.refreshSecret !== "";
          let status: PluginAccountEntry["status"] = "ok";
          // 确证死号：插件自己报过 signIn:"expired"（存在 raw 里）。
          if (raw?.signIn === "expired") {
            status = "expired";
          } else if (
            // 保守推断死号：oauth 型（有 refreshSecret 的行才有吊销概念）、
            // expiresAt 已过、且插件从未报过结论。api 型不做这条推断 ——
            // 它的 expiresAt 通常意味配额而非凭据，误判会把活号标成死号。
            isOAuth &&
            typeof r.expiresAt === "number" &&
            r.expiresAt > 0 &&
            r.expiresAt < nowSec
          ) {
            status = "refresh_expired";
          }
          accounts.push({ username: r.username, status, inUse: r.username === first, expiresAt: r.expiresAt });
        }
        return { ok: true, providerId, accounts };
      } catch (err) {
        return { ok: false, providerId, error: err instanceof Error ? err.message : String(err) };
      }
    },
  };
}

/**
 * 归一化 usage 带出的动作按钮（magpie `MagpieUsageAction`）。
 *
 * 按钮**由 usage 带出**（不是独立枚举）：id 空 / label 空的条目整项跳过 ——
 * 一个没有 id 的按钮点了也不知道调哪个动作。
 */
function normalizeUsageActions(raw: unknown): PluginUsageAction[] {
  if (!Array.isArray(raw)) return [];
  const out: PluginUsageAction[] = [];
  for (const item of raw) {
    if (!item || typeof item !== "object") continue;
    const id = (item as { id?: unknown }).id;
    const label = (item as { label?: unknown }).label;
    if (typeof id !== "string" || id.trim() === "") continue;
    if (typeof label !== "string" || label.trim() === "") continue;
    const confirm = (item as { confirm?: unknown }).confirm;
    out.push({
      id: id.trim(),
      label: label.trim(),
      ...(typeof confirm === "string" && confirm.trim() !== "" ? { confirm: confirm.trim() } : {}),
    });
  }
  return out;
}
