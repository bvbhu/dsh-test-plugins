/**
 * bot-channel 跨行服务类型模块。
 *
 * 事实来源：docs/bot-integration-design.md（确认版，2026-11-26）§二；
 * lead 契约修正（m00121/m00185）：BotTarget 用字符串 ID、status 返回
 * {connected, qq}、provide 两个服务、入站帧契约固定。
 *
 * 行文件（bot-channel-row.ts）import 本模块仅取类型；bot-chat /
 * bot-assistant / bot-notify 同样只 import type —— arch.test R1
 * （行间零互 import）不禁止类型模块。
 *
 * 本模块唯一的价值依赖是 `./bot-routing-config.js`（2026-11-29 定案：
 * 分级/唤醒名单改 JSON 配置），用于 `isWakeupEnabledFor` 复用同一份名单
 * 解析。bot-routing-config 只 `import type` 本模块，运行时无环。
 */
import type { AsOneRuntime } from "./setup.js";
import { DISABLED_WAKEUP_ROUTES_SETTING_KEY, readConfiguredRoutes } from "./bot-routing-config.js";

/** 发送目标（字符串 ID，lead 契约修正 1：不是 number）。 */
export type BotTarget = { kind: "private"; id: string } | { kind: "group"; id: string };

/** 发送目标 scope（与 setting 键前缀对应）。 */
export type BotScope = "private" | "group";

/** 分级档位（setting 值）。 */
export type BotTier = "assistant" | "chat";

/**
 * 入站帧契约（lead 契约修正 4）：bot-chat / bot-assistant / bot-notify
 * 都按这个形状消费 `asOne:bot-message` 事件。
 */
export interface AsOneBotFrame {
  /** private = 私聊，group = 群聊。 */
  messageType: "private" | "group";
  /** 私聊 = 对方 QQ；群聊 =群号。 */
  targetId: string;
  /** 发送者 QQ。 */
  userId: string;
  /** 纯文本（segments 里 text 段拼接）。 */
  text: string;
  /** 原始消息段（未加工透传给下游）。 */
  segments: unknown[];
  /** 群消息是否 @ 了机器人。 */
  atBot: boolean;
  /** OneBot 原始帧（下游需要细节时自取）。 */
  raw: unknown;
  /**
   * 引用回复的被引用消息 id（OneBot reply 段 data.id；没有引用回复时省略）。
   * bot-channel 行在 emit 前用它经 OneBot get_message 拉取被引用文本。
   */
  replyTo?: string;
  /**
   * 被引用消息的纯文本（经 OneBot get_message 拉取并解析；拉不到/非文本时省略）。
   * 下游 incomingText() 用它拼「引用 …」上下文，让会话知道用户在回复哪条消息。
   */
  quotedText?: string;
  /** 被引用消息的发送者 QQ（拉取成功才有）。 */
  quotedUserId?: string;
  /** 被引用消息所在群号（私聊引用时为 undefined）。 */
  quotedGroupId?: string;
}

/** 一条聊天记录消息（OneBot 历史消息规范化结果；移植自旧桥 lib/history.js）。 */
export interface AsOneHistoryMessage {
  /** 发送者 QQ（字符串，与 BotTarget 同口径；系统消息可能为空）。 */
  userId: string;
  /** 显示名（群名片 card → 昵称 nickname；缺失为空串）。 */
  name: string;
  /** Unix 秒时间戳（0 = 未知）。 */
  time: number;
  /** 纯文本（段数组拼接；空串表示非文本消息）。 */
  text: string;
}

/** bot-channel 行 provide 的服务：SnowLuma OneBot v11 正向 WS 通道。 */
export interface AsOneBotChannelService {
  /**
   * 单向发送（OneBot send_private_msg / send_group_msg）。
   * 连接不可用时 warn 一次后 resolve —— 不做故障降级、不做状态机。
   */
  send(target: BotTarget, text: string): Promise<void>;
  /** { connected: WS 是否 OPEN, qq: 最近一次帧里的 self_id（未知为 null） }。 */
  status(): { connected: boolean; qq: string | null };
  /**
   * 读取目标聊天最近的消息（OneBot get_group_msg_history / get_friend_msg_history，只读）。
   * 连接不可用时 reject（调用方自行降级为提示文案，不抛未处理异常）。
   * limit 1–100，默认 20；返回按时间升序的规范化消息。
   */
  recentHistory(target: BotTarget, limit?: number): Promise<AsOneHistoryMessage[]>;
}

/** bot-channel 行 provide 的服务：分级名单 + 严格唤醒开关（setting 表，无新表）。 */
export interface AsOneBotConfigService {
  /** 名单内返回 'assistant'，名单外/未配置返回 'chat'。 */
  getTier(id: string, scope: BotScope): BotTier;
  /** 列出全部已配置名单（assistants / chats 两个数组）。 */
  listTiers(): { assistants: string[]; chats: string[] };
  /** 写名单（setting 键 bot.tier.<scope>.<id>，值 'assistant'|'chat'）。 */
  setTier(id: string, tier: BotTier): void;
  /** 总开关：关闭时任何 QQ 帧都不唤醒会话、任何 QQ 目标都不发消息。 */
  isWakeupGloballyEnabled(): boolean;
  /** 写总开关（setting 键 bot.wakeup.enabled，值 '1'|'0'）。 */
  setWakeupGloballyEnabled(enabled: boolean): void;
  /** 目标是否允许被唤醒/向其发送回复（含总开关、种子禁用名单与显式设置）。 */
  isWakeupEnabled(id: string, scope: BotScope): boolean;
  /** 写目标开关（setting 键 bot.wakeup.enabled.<scope>.<id>，值 '1'|'0'）。 */
  setWakeupEnabled(id: string, scope: BotScope, enabled: boolean): void;
  /** 列出当前禁用目标（种子 + 显式关闭），便于排查。 */
  listDisabledWakeups(): Array<{ scope: BotScope; id: string }>;
  /** 主人 QQ（bot.owner.qq，缺省 DEFAULT_OWNER_QQ）；未注入配置时回落缺省。 */
  ownerQQ(): string;
}

/**
 * bot-persona 行 provide 的服务：人设文件读取 + 投递前缀（用户 m05438 定案）。
 *
 * 人设内容存文件（缺省 ~/.as-one/persona.md，路径由 bot.persona.path 配置），
 * 设置页可配置路径与启停；运行时读文件内容作为提示词注入 chat 档投递文本。
 * DSH 自带 dsh-persona 走全局挂载会与注册表相撞，bot 会话是已存在会话，
 * 投递时拼文本即可，故由本插件自己做注入。
 */
export interface AsOneBotPersonaService {
  /** 人设是否启用（bot_setting 键 bot.persona.enabled）。 */
  personaEnabled(): boolean;
  /** 人设文件路径（bot_setting 键 bot.persona.path；空 = 不注入）。 */
  personaPath(): string;
  /** 当前生效的人设文本（启用且文件可读时返回内容，否则空串；mtime 变化自动重读）。 */
  personaText(): string;
  /** 投递前拼好的完整人设段落（未启用 / 读不到 = 空串；bot-chat 直接前置拼接）。 */
  personaPrefix(): string;
}

/** setting 键：bot.tier.private.<qq> / bot.tier.group.<gid>。 */
export function botTierSettingKey(scope: BotScope, id: string): string {
  return `bot.tier.${scope}.${id}`;
}

/** setting 值解析：'assistant' → assistant，其余（含 null/空）→ chat。 */
export function parseBotTier(value: string | null | undefined): BotTier {
  return value === "assistant" ? "assistant" : "chat";
}

/** 唤醒总开关 setting 键。 */
export const GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";

/**
 * 主人 QQ 的配置键（用户 2026-11-29 定案：具体 QQ / 群号一律可配置）。
 * bot-notify 通知目标、bot-session-tools 的跨会话工具准入门槛都读它，
 * 不再各自写死一个常量。缺省值与历史行为一致。
 */
export const OWNER_QQ_SETTING_KEY = "bot.owner.qq";

/** 主人 QQ 缺省值（历史常量，仅作缺省，不是唯一真源）。 */
export const DEFAULT_OWNER_QQ = "3187192488";

/** 目标唤醒开关 setting 键：bot.wakeup.enabled.private.<qq> / .group.<gid>。 */
export function botWakeupEnabledSettingKey(scope: BotScope, id: string): string {
  return `bot.wakeup.enabled.${scope}.${id}`;
}

/**
 * 历史种子禁用名单（用户 2026-11-27 定案静默群 180568043）。
 * 用户 2026-11-29 定案：具体 QQ / 群号不再写死在代码里，改由
 * `bot.wakeup.disabledRoutes` JSON 数组配置（见 src/bot-routing-config.ts）；
 * 这里保留空数组只为维持 API 形状，不参与运行时判定。
 */
export const SEED_DISABLED_WAKEUPS: Record<BotScope, string[]> = {
  private: [],
  group: [],
};

/** 显式关闭值：'0' / 'false' / 'off' / 'no'（大小写不敏感）；空值走 fallback。 */
export function parseEnabledFlag(value: string | null | undefined, fallback = true): boolean {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
}

/**
 * 纯函数：读取 setting 判定目标是否允许唤醒（总开关 → 显式目标 → 配置名单）。
 *
 * 优先级：总开关 → 旧逐键显式值（兼容）→ `bot.wakeup.disabledRoutes` 名单。
 * 名单解析复用 `bot-routing-config.ts` 的同一份实现——它只 `import type`
 * 本模块，运行时无环，所以这里用静态 import 即可，不再内联第二份解析
 * （内联版本对裸数字的 scope 口径与共享版本不同，正是要避免的漂移）。
 */
export function isWakeupEnabledFor(
  scope: BotScope,
  id: string,
  read: (key: string) => string | null | undefined,
): boolean {
  if (!parseEnabledFlag(read(GLOBAL_WAKEUP_SETTING_KEY))) return false;
  const explicit = read(botWakeupEnabledSettingKey(scope, id));
  if (explicit !== null && explicit !== undefined && String(explicit).trim() !== "") {
    return parseEnabledFlag(explicit);
  }
  const disabled = readConfiguredRoutes(read, DISABLED_WAKEUP_ROUTES_SETTING_KEY);
  if (disabled.some((entry) => entry.scope === scope && entry.id === id)) return false;
  return !SEED_DISABLED_WAKEUPS[scope].includes(id);
}

/**
 * 单条入站消息只唤醒一次。
 *
 * 历史 bug：调用方写 `const steered = agent.steer(msg); if (steered === undefined) agent.followup(msg)`，
 * 但 DSH 的 `steer()` 没有返回值（永远 undefined），于是每条消息被 steer + followup 投递两次，
 * 群里一问就回两条。这里明确：只要 steer 存在就只调 steer；它抛错也只冒泡给调用方记日志，
 * 不再补 followup，避免"部分成功 + 补发"造成重复。只有没有 steer 的旧 Agent 才用 followup。
 */
export function handoffOnce(agent: unknown, message: unknown): void {
  const a = agent as { steer?: (message: unknown) => unknown; followup?: (message: unknown) => unknown } | null | undefined;
  if (!a || typeof a !== "object") return;
  if (typeof a.steer === "function") {
    a.steer(message);
    return;
  }
  if (typeof a.followup === "function") {
    a.followup(message);
  }
}

/** AsOneRuntime 的窄投影（本模块只依赖它读 setting 的形状）。 */
export type AsOneRuntimeLike = Pick<AsOneRuntime, "db">;
