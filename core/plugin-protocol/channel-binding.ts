/**
 * 渠道 ↔ magpie 插件 provider 的绑定与能力换算（纯逻辑，零宿主依赖）。
 *
 * ## 为什么需要这一层
 *
 * as-one 的渠道（minimax / trae / workbuddy / astudio）目前是**手写连接器**驱动；
 * magpie 插件要能接管它们，得先回答三个问题，而这三个问题都只有纯逻辑、与
 * 网络无关：
 *
 *   1. **认领**：`plugin.providers` 里哪个 id 属于这个渠道？
 *      插件自己声明的 provider id 与 as-one 的渠道名不一定相同
 *      （minimax → `minimax-code`），而错误分类器
 *      （`src/plugin-error-classifier.ts`）依赖 provider id 与连接器 vendorId 同名。
 *      —— 2026-12-14 起 trae/workbuddy/astudio/sensenova/codearts 已全部
 *      **自带插件**（provider id = 渠道名，直绑），只有 minimax 仍留第三方
 *      插件别名（`minimax-code`）这一档。
 *   2. **换算**：插件 `auth.usage` 的窗口 → as-one 调度器读的 `QuotaSnapshot`
 *      口径（`remaining`/`limit`/`expires_at`），以及插件 `provider.models` →
 *      渠道页的目录条目。不换算就得在面板里各写一遍，两处口径必然漂移。
 *   3. **缺口记账**：插件有的钩子 vs as-one 原生有的能力，逐项对齐 —— 这是
 *      「切换后会丢失什么」的**唯一可验证来源**（报告里那张表就是它算出来的）。
 *
 * ## 边界
 *
 * 本文件不 import 宿主（无 fs / 无 DB / 无网络），也不 import `src/`；它只吃
 * 「已经收窄过的钩子面」与「配置里的 provider id 列表」。
 * 接线（读 setting、调插件）在 `src/`，装配在 `panel/`。
 *
 * 证据约定：插件钩子面与端点来自 2026-12-14 对四个发布包的实际运行检查
 * （`config` 钩子跑一遍 + `auth.loader` 读实现），见
 * `docs/channel-plugin-pilot-report.md`。
 */

import type { PluginFamily } from "./normalize.js";
import type { WireFamily } from "../wire/index.js";

/**
 * 一个渠道在 magpie registry 里的**已知**插件 provider id（CN 版优先）。
 *
 * ⚠️ 为什么写死这张表：`plugin.providers` 是用户手填的 JSON，插件 id 由插件作者
 * 决定（`minimax-code`），as-one 的渠道名（`minimax`）与之不同。没有这张表就只能
 * 靠用户自己填 `plugin` 字段，而那正是「装了插件却不生效」的典型来源。
 *
 * ⚠️ **只收 CN 版**：用户 2026-12-13 定案这些渠道只有 CN 账号，
 * `minimax-code-global` / `workbuddy-ai` 一律**不自动认领**
 * （要国际版必须显式填 `plugin` 字段，避免错连国际端点）。
 *
 * ⚠️ 2026-12-14：trae 已改为**自带插件**（provider id = 渠道名 `trae`，
 * 凭据/路由按 provider 行 id 直连），原第三方 `trae-cn` 插件渠道连同
 * `trae-cn` provider 行、重复凭据与重复 real_model 一并删除 —— 两个渠道
 * 同时出现会让面板出现两个 Trae、调度重复计数。
 * workbuddy/astudio 同日自带化，条目保留只为第三方插件场景（当前未配置）。
 * 2026-12-20：这 6 个自带插件已迁出到独立目录 `~/.as-one/plugins/magpie-<name>/`，
 * provider id 不变，渠道发现与凭据对齐口径照旧。
 */
export const CHANNEL_PLUGIN_PROVIDERS: Readonly<Record<string, readonly string[]>> = {
  minimax: ["minimax-code"],
  workbuddy: ["workbuddy"],
  astudio: ["astudio"],
};

/**
 * 插件 provider id → as-one 连接器的 vendorId（错误分类 + 请求装饰用）。
 *
 * 为什么需要：`pluginErrorClassifierOf(provider)` 走 `getConnector(provider)`，
 * 而连接器注册表里的 vendorId 是**渠道名**（`minimax` / `trae`）。插件 id 带后缀
 * （`minimax-code`）→ 查不到 → 回落通用 OpenAI 分类 → 各家的专属码
 * （workbuddy 11128/11140、minimax 的额度码、trae 的 1005）全部丢失，
 * 冷却/换档**静默劣化**。
 *
 * `workbuddy` / `astudio` 与 vendorId 同名，不需要表项（查表落空时回落到
 * 原 id，正是「同名即命中」）。
 *
 * ⚠️ 2026-12-14：`trae-cn` / `trae-global` 别名随 trae 自带插件删除 ——
 * 插件 id 现在是渠道名本身，查表直接命中，别名只会留一条死映射。
 */
export const PLUGIN_VENDOR_ALIASES: Readonly<Record<string, string>> = {
  "minimax-code": "minimax",
  "minimax-code-global": "minimax",
  "workbuddy-ai": "workbuddy",
};

/** 插件 provider id → 连接器 vendorId（无别名时原样返回）。 */
export function vendorOfPluginProvider(providerId: string): string {
  return PLUGIN_VENDOR_ALIASES[providerId] ?? providerId;
}

/** 绑定结果：谁在驱动这个渠道，以及它是怎么被认出来的。 */
export interface ChannelPluginBinding {
  /** as-one 的渠道名（= provider 表主键）。 */
  channel: string;
  /** 插件 provider id（`plugin.providers` 的键）。 */
  pluginProvider: string;
  /** 错误分类/请求装饰要用的连接器 vendorId。 */
  vendor: string;
  /**
   * 怎么认出来的：
   * - `explicit` = 渠道行配置里点名；
   * - `registry` = 按已知表（渠道名 → CN 版插件 id）自动认领；
   * - `direct`   = 传进来的 provider id **本身就是**已配置的插件 provider
   *   （用户直接用插件 id 建了 provider 行，没有「渠道名」这一层）。
   */
  via: "explicit" | "registry" | "direct";
}

/**
 * 从 `plugin.providers` 的原始 JSON 里取出**已配置**的 provider id 列表。
 *
 * 为什么放在 core 而不是面板：判定「哪个插件已配置」是纯逻辑，面板与装配层都要
 * 同一份口径；坏 JSON / 非对象一律给空数组（= 未配置 → 走原生路径，不报错）。
 */
export function configuredPluginIdsOf(raw: string | null | undefined): string[] {
  if (typeof raw !== "string" || raw.trim() === "") return [];
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }
  if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return [];
  return Object.keys(parsed as Record<string, unknown>)
    .map((k) => k.trim())
    .filter((k) => k !== "");
}

/**
 * 按 **provider id**（不是渠道名）解析绑定 —— 面板/派发点在手的永远是 provider id。
 *
 * 三档，顺序固定：
 *   ① 显式绑定（渠道行的 `plugin` 字段）且该 id 已配置 → 用它；
 *   ② 传进来的 id **本身就是**已配置的插件 provider → 直接绑定（`direct`）；
 *   ③ 按已知表把渠道名映射到 CN 版插件 id。
 *
 * 全不命中 → `undefined` = 走原生路径（**行为不变**，这是本模块最重要的约束）。
 */
export function bindingForProviderId(
  providerId: string,
  configuredIds: readonly string[],
  explicit?: string,
): ChannelPluginBinding | undefined {
  const known = new Set(configuredIds);
  const id = providerId.trim();
  const explicitId = explicit?.trim() ?? "";
  if (explicitId !== "" && known.has(explicitId)) {
    // 渠道名字段保留 providerId（调用方拿它读凭据/日志），插件 id 用显式值。
    return {
      channel: id,
      pluginProvider: explicitId,
      vendor: vendorOfPluginProvider(explicitId),
      via: "explicit",
    };
  }
  if (known.has(id)) {
    return {
      channel: vendorOfPluginProvider(id),
      pluginProvider: id,
      vendor: vendorOfPluginProvider(id),
      via: "direct",
    };
  }
  return resolveChannelPluginBinding(id, configuredIds);
}

/**
 * 解析一个渠道是否已由插件驱动。
 *
 * @param channel        渠道名（`minimax` / `trae` / `workbuddy` / `astudio`）
 * @param configuredIds  `plugin.providers` 里**已配置**的 provider id 列表
 * @param explicit       渠道行配置里的显式绑定（优先，允许指向国际版/自定义 id）
 *
 * 返回 `undefined` = 该渠道仍由原生连接器驱动（**默认路径，行为不变**）。
 */
export function resolveChannelPluginBinding(
  channel: string,
  configuredIds: readonly string[],
  explicit?: string,
): ChannelPluginBinding | undefined {
  const known = new Set(configuredIds);
  if (explicit !== undefined && explicit.trim() !== "") {
    const id = explicit.trim();
    // 显式点名但没配置 → 不认领：静默「认领一个不存在的插件」会让渠道整个失效，
    // 而原生实现明明还能用（可选接线的底线）。调用方据此显示配置错误。
    if (!known.has(id)) return undefined;
    return { channel, pluginProvider: id, vendor: vendorOfPluginProvider(id), via: "explicit" };
  }
  for (const id of CHANNEL_PLUGIN_PROVIDERS[channel] ?? []) {
    if (known.has(id)) {
      return { channel, pluginProvider: id, vendor: vendorOfPluginProvider(id), via: "registry" };
    }
  }
  return undefined;
}

/**
 * 该渠道的**账号作用域**（credential 表的 provider 列该读哪个键）。
 *
 * 为什么需要单独一个函数：账号永远挂在 `provider.providers` 的键上，而渠道名与
 * 插件 provider id 不同（`minimax` vs `minimax-code`）。绑定后账号必须按**插件
 * id** 读（插件登录回填的就是那个键）；未绑定则按渠道名读（原生路径，行为不变）。
 * 读错作用域 = 面板显示「没有账号」，而账号明明在库里。
 */
export function credentialProviderOf(binding: ChannelPluginBinding | undefined, channel: string): string {
  return binding?.pluginProvider ?? channel;
}

/** 显式绑定指向了不存在的插件 → 给面板一句可读的配置错误。
 * 返回 `undefined` = 没有显式绑定，或绑定有效。
 */
export function bindingConfigErrorOf(
  explicit: string | undefined,
  configuredIds: readonly string[],
): string | undefined {
  if (explicit === undefined || explicit.trim() === "") return undefined;
  const id = explicit.trim();
  if (configuredIds.includes(id)) return undefined;
  return `渠道绑定的插件 provider「${id}」未在 plugin.providers 中配置`;
}

// ---------------------------------------------------------------------------
// 插件临时能力面（只描述「有没有」，不描述「怎么调」）
// ---------------------------------------------------------------------------

/**
 * 一个插件的钩子面（由宿主的 hooks 对象收窄而来）。
 *
 * 只记布尔：本模块不执行钩子，只回答「切过去会不会少一个能力」。
 */
export interface PluginHookSurface {
  /** `auth.loader`（请求签名/转发）—— 没有它整条渠道不能用。 */
  loader: boolean;
  /** `provider.models`（模型目录）。 */
  models: boolean;
  /** `config`（静态模型表 + npm 方言声明）。 */
  config: boolean;
  /** `auth.usage`（额度/积分窗口）。 */
  usage: boolean;
  /** `auth.checkin`（每日签到）。 */
  checkin: boolean;
  /** `auth.refresh`（token 续期）。 */
  refresh: boolean;
  /** `auth.action`（额度卡按钮，如 minimax 的「用掉重置」）。 */
  action: boolean;
  /** `auth.methods`（登录方式：oauth / api key）。 */
  methods: boolean;
  /** `chat.headers`（按会话注入头）。 */
  chatHeaders: boolean;
}

/** 从一个 magpie hooks 对象收窄出能力面（任何异常都当「没有」）。 */
export function hookSurfaceOf(hooks: unknown): PluginHookSurface {
  const obj = (hooks ?? {}) as Record<string, unknown>;
  const auth = (obj.auth ?? {}) as Record<string, unknown>;
  const has = (owner: Record<string, unknown>, key: string): boolean => typeof owner[key] === "function";
  return {
    loader: has(auth, "loader"),
    models: typeof (obj.provider as Record<string, unknown> | undefined)?.models === "function" ||
      typeof (obj.provider as Record<string, unknown> | undefined)?.models === "object",
    config: has(obj, "config"),
    usage: has(auth, "usage"),
    checkin: has(auth, "checkin"),
    refresh: has(auth, "refresh"),
    action: has(auth, "action"),
    methods: Array.isArray(auth.methods),
    chatHeaders: has(obj, "chat.headers") || has(obj.chat as Record<string, unknown> ?? {}, "headers"),
  };
}

/** as-one 原生渠道具备、插件侧**可能缺失**的能力项（报告与面板共用同一份清单）。 */
export type ChannelCapability =
  | "loader"
  | "models"
  | "usage"
  | "checkin"
  | "refresh"
  | "action"
  | "methods"
  | "chatHeaders"
  | "accountPool"
  | "requestGate"
  | "selfCheck"
  | "localDiscovery"
  | "errorClassification"
  | "quotaRouting";

/** 原生渠道具备的能力（2026-12-14 逐一对照 core/connectors 得）。 */
export const NATIVE_CHANNEL_CAPABILITIES: Readonly<Record<ChannelCapability, true>> = {
  loader: true,
  models: true,
  usage: true,
  checkin: true,
  refresh: true,
  action: true,
  methods: true,
  chatHeaders: true,
  accountPool: true,
  requestGate: true,
  selfCheck: true,
  localDiscovery: true,
  errorClassification: true,
  quotaRouting: true,
};

/**
 * **切换后会丢失的能力**（本任务的核心交付，面板与报告共用这一处计算）。
 *
 * 判据只有一条：native 有、插件钩子面没有 → 丢。`errorClassification` 与
 * `quotaRouting` 不是插件钩子能表达的，取决于 as-one 侧还有没有对应实现
 * （错误分类靠 vendor 别名；额度路由靠 usage → QuotaSnapshot 换算），所以
 * 由调用方通过 `options` 显式声明，不在这里猜。
 */
export function lostCapabilitiesOf(
  surface: PluginHookSurface,
  options: {
    /** as-one 侧是否仍能把插件 usage 换算进调度（默认 true）。 */
    quotaRouting?: boolean;
    /** as-one 侧是否仍按 vendor 别名做渠道专属错误分类（默认 true）。 */
    errorClassification?: boolean;
  } = {},
): ChannelCapability[] {
  const lost: ChannelCapability[] = [];
  for (const key of [
    "loader",
    "models",
    "usage",
    "checkin",
    "refresh",
    "action",
    "methods",
    "chatHeaders",
  ] as const) {
    if (NATIVE_CHANNEL_CAPABILITIES[key] && !surface[key]) lost.push(key);
  }
  // 账号池：as-one 的 credential 多行 + 调度选号仍在，但插件的 getAuth 只吃
  // 一份账号快照 —— 多账号能跑，**插件的「同账号」判定与账号数上限**没有。
  lost.push("accountPool");
  // 请求闸门（workbuddy 11128 内容指纹改写）、首用自检、本地客户端发现：
  // 都属于「按协议名挂的 as-one 侧逻辑」，plugin 协议走不到。
  lost.push("requestGate", "selfCheck", "localDiscovery");
  if (options.errorClassification === false) lost.push("errorClassification");
  if (options.quotaRouting === false) lost.push("quotaRouting");
  return lost;
}

/** 能力项的展示名（面板/日志用，中文）。 */
export const CAPABILITY_LABELS: Readonly<Record<ChannelCapability, string>> = {
  loader: "请求签名/转发（auth.loader）",
  models: "模型目录（provider.models）",
  usage: "额度窗口（auth.usage）",
  checkin: "每日签到（auth.checkin）",
  refresh: "token 续期（auth.refresh）",
  action: "额度卡按钮（auth.action）",
  methods: "登录方式（auth.methods）",
  chatHeaders: "会话头注入（chat.headers）",
  accountPool: "多账号池（同账号判定 + 账号上限）",
  requestGate: "请求闸门（workbuddy 11128 内容指纹改写）",
  selfCheck: "首用自检（workbuddy）",
  localDiscovery: "本地客户端发现（trae 桌面端存储解密等）",
  errorClassification: "渠道专属错误分类（冷却/换档判据）",
  quotaRouting: "额度参与调度（due-first 到期排序）",
};

// ---------------------------------------------------------------------------
// 插件 usage → as-one QuotaSnapshot
// ---------------------------------------------------------------------------

/** as-one 调度器读的额度快照（与 core/collector 的 QuotaSnapshot 同形）。 */
export interface QuotaSnapshotLike {
  credentialKey: string;
  remaining: number | null;
  limit: number | null;
  /** 秒级时间戳；null = 没有到期信息（T3）。 */
  expires_at: number | null;
  fetched_at: number;
  packs: unknown[];
  error?: string;
}

/** 插件 usage 窗口（`PluginUsageWindow` 的最小投影）。 */
export interface UsageWindowLike {
  name: string;
  used: number | null;
  amount?: number;
  limit?: number;
  unit?: string;
  resetsAt?: string | number;
}

/** 把 `resetsAt`（ISO 串或毫秒时间戳）压成秒级时间戳；坏值 → null。 */
export function epochSecondsOf(resetsAt: string | number | undefined): number | null {
  if (typeof resetsAt === "number") {
    if (!Number.isFinite(resetsAt) || resetsAt <= 0) return null;
    // 毫秒（> 1e12）vs 秒：magpie 契约两者都收，这里按量级判定而不是猜字段名。
    return Math.floor(resetsAt > 1e12 ? resetsAt / 1000 : resetsAt);
  }
  if (typeof resetsAt === "string" && resetsAt.trim() !== "") {
    const ms = Date.parse(resetsAt);
    return Number.isFinite(ms) ? Math.floor(ms / 1000) : null;
  }
  return null;
}

/**
 * 插件 usage → QuotaSnapshot。
 *
 * 口径（为什么这么定）：
 * - `expires_at` 取**最早**的 `resetsAt`：due-first 按「到期最近」排，取最晚会让
 *   已重置的窗口把账号钉在队尾。
 * - `remaining`/`limit` 取**同单位**的窗口聚合：
 *   ⚠️ 2026-12-23 用户报障「workbuddy-ai 显示剩余积分 0.01，官方页 399.99」
 *   已核实 magpie 契约 **`amount` = 已用、`limit` = 总量**（vendor 包
 *   `~/.as-one/plugins/magpie-workbuddy-ai-vendor/HOOKS.md:1038-1039` 原文
 *   `amount: 2131.63, // 已用` / `limit: 3400, // 总量`；vendor `src/quota.mjs`
 *   的 `usageWindow()` 也是 `used = amount/limit*100`）。旧实现把 `amount` 当成
 *   剩余累加 ⇒ 把「已用 0.01」显示成「剩余 0.01」。所以 `amount + limit` 成对时
 *   `remaining = limit - amount`（同单位才累加）。
 *   - `used` 百分比分支（`100 - used`）不变；
 *   - **只有 amount 没有 limit**：契约上不合规的历史兼容兜底，仍按「amount 即
 *     剩余」累加（minimax/astudio/workbuddy 等上游无总额概念，见下方注释）；
 *   - 单位不一致宁可不给（null）也不混算 —— 混算会让面板显示一个假的总额。
 * - `used === null` 的窗口不参与（插件明确说「不知道」）。
 */
export function quotaSnapshotOf(
  windows: readonly UsageWindowLike[],
  base: { credentialKey: string; fetchedAt: number; error?: string },
): QuotaSnapshotLike {
  let expiresAt: number | null = null;
  let remaining: number | null = null;
  let limit: number | null = null;
  let usedPercent: number | null = null;
  let percentUnit = "";

  for (const w of windows) {
    const at = epochSecondsOf(w.resetsAt);
    if (at !== null && (expiresAt === null || at < expiresAt)) expiresAt = at;

    const amount = typeof w.amount === "number" && Number.isFinite(w.amount) ? w.amount : undefined;
    const total = typeof w.limit === "number" && Number.isFinite(w.limit) && w.limit > 0 ? w.limit : undefined;
    if (amount !== undefined && total !== undefined) {
      // 同单位才累加；第一个非空单位作为基准。
      const unit = w.unit ?? "";
      if (percentUnit === "") percentUnit = unit;
      if (unit === percentUnit) {
        // amount = 已用、limit = 总量 ⇒ 本窗口剩余 = limit - amount（2026-12-23 修）。
        // 反算不截断到 0：上游可能给超额用量的负数，如实呈现而不是掩盖。
        remaining = (remaining ?? 0) + (total - amount);
        limit = (limit ?? 0) + total;
      }
      continue;
    }
    // 只有 amount 没有 limit（2026-12-15 修，用户报「三家渠道额度未采集」）：
    // magpie 契约里 limit 是可选字段，minimax/astudio/workbuddy 上游本来就没有
    // 「总额」概念（充值/活动发放，见 magpie-minimax 插件的注释）——
    // 只回 amount 不回 limit 是合法形态。旧实现要求 amount/limit 成对才写
    // remaining ⇒ 这几家 remaining 恒 null ⇒ 面板额度判定记「无密钥」⇒
    // 「刷新不完整」+ 行内「未采集」。现在：只有 amount 也产出 remaining
    // （limit 保持 null），聚合口径与成对分支一致（同单位才累加）。
    // ⚠️ 2026-12-23 注：这一支是「契约上不合规但历史上就这么回」的兼容兜底，
    // 仍按 amount = 剩余处理，**不要**跟着成对分支改成 limit - amount（没有 limit）。
    if (amount !== undefined) {
      const unit = w.unit ?? "";
      if (percentUnit === "") percentUnit = unit;
      if (unit === percentUnit) {
        remaining = (remaining ?? 0) + amount;
      }
      continue;
    }
    // 只有百分比：取**最紧**的那个当整体水位（多窗口时是最先耗尽的池）。
    if (typeof w.used === "number" && Number.isFinite(w.used)) {
      const left = Math.max(0, Math.min(100, 100 - w.used));
      usedPercent = usedPercent === null ? left : Math.min(usedPercent, left);
    }
  }

  // 有明确数字对就用数字；否则用百分比折算成 0-100 的剩余（limit=100）。
  if (remaining === null && usedPercent !== null) {
    remaining = usedPercent;
    limit = 100;
  }
  return {
    credentialKey: base.credentialKey,
    remaining,
    limit,
    expires_at: expiresAt,
    fetched_at: base.fetchedAt,
    packs: [],
    ...(base.error !== undefined && base.error !== "" ? { error: base.error } : {}),
  };
}

// ---------------------------------------------------------------------------
// 插件 models → 渠道目录条目
// ---------------------------------------------------------------------------

/** 渠道页的目录条目（与 panel 的 CatalogEntry 同形：只需要这几个字段）。 */
export interface CatalogEntryLike {
  id: string;
  name?: string;
  /** 每模型的线族（workbuddy 的 Claude 段走 anthropic）。 */
  family?: PluginFamily;
}

/**
 * 插件 `provider.models` 的返回值 → 目录条目。
 *
 * magpie 的 models 是「id → 元数据」对象（host.js:2797），也允许数组（少数插件）。
 * 逐模型方言从 `provider.npm` / `api.npm` 读（与 `modelFamiliesOf` 同口径），
 * 这样 workbuddy 的 Claude 模型在目录里就带着 anthropic 标记，不用第二遍推导。
 */
export function catalogEntriesOf(
  models: unknown,
  familyOfNpm: (npm: string | undefined) => WireFamily | null,
): CatalogEntryLike[] {
  const rows: Array<[string, unknown]> = Array.isArray(models)
    ? models.map((m) => [String((m as { id?: unknown })?.id ?? ""), m] as [string, unknown])
    : models && typeof models === "object"
      ? Object.entries(models as Record<string, unknown>)
      : [];
  const out: CatalogEntryLike[] = [];
  for (const [rawId, meta] of rows) {
    const id = rawId.trim();
    if (id === "") continue;
    const m = (meta ?? {}) as Record<string, unknown>;
    const name = typeof m.name === "string" && m.name.trim() !== "" ? m.name.trim() : undefined;
    const apiNpm = (m.api as Record<string, unknown> | undefined)?.npm;
    const providerNpm = (m.provider as Record<string, unknown> | undefined)?.npm;
    const npm = typeof providerNpm === "string" ? providerNpm : typeof apiNpm === "string" ? apiNpm : undefined;
    const family = familyOfNpm(npm) ?? undefined;
    out.push({ id, ...(name !== undefined ? { name } : {}), ...(family !== undefined ? { family } : {}) });
  }
  return out;
}
