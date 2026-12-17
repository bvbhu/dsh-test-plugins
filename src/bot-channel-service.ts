/**
 * bot-channel 跨行服务类型模块。
 *
 * 事实来源：docs/bot-integration-design.md（确认版，2026-11-26）§二；
 * lead 契约修正（m00121/m00185）：BotTarget 用字符串 ID、status 返回
 * {connected, qq}、provide 两个服务、入站帧契约固定。
 *
 * 行文件（bot-dsh-row.ts）import 本模块仅取类型；bot-chat /
 * bot-assistant / bot-notify 同样只 import type —— arch.test R1
 * （行间零互 import）不禁止类型模块。
 *
 * 用户 2026-11-29 定案：独立唤醒/静默名单机制（bot.tier.assistantRoutes /
 * bot.wakeup.disabledRoutes）已删除，路由真源唯一为 ~/.as-one/bot-bindings.json；
 * 本模块只保留跨行共享的类型、唤醒总开关/主人 QQ 键与少量纯函数。
 */
import type { AsOneRuntime } from "./setup.js";

/** 发送目标（字符串 ID，lead 契约修正 1：不是 number）。 */
export type BotTarget = { kind: "private"; id: string } | { kind: "group"; id: string };

/**
 * 发送选项（用户 2026-12-02 批准 replyTo 机制）：被动回复。
 * QQ 官方规则：主动消息受 Bot 维度 QPM 与群主开关限制；带 msg_id 的被动回复
 * 60 分钟内有效、同一 msg_id 最多回 5 次（群主/管理员 50 次），不占主动额度。
 */
export interface BotSendOptions {
  /**
   * - "auto"（缺省）：该 route 有 60 分钟内未过期的入站 msg_id 就带上（被动回复），
   *   否则退回主动消息 —— 回复类消息（chat/assistant 回执、催复）用这个；
   * - "none"：永不带 msg_id —— 定时通知、签到提醒等**主动推送**必须用这个；
   * - { msgId }：显式指定（跨会话工具想复用某条入站消息时用）。
   */
  replyTo?: "auto" | "none" | { msgId: string };
}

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
  /** QQ 官方网关下行的原始 payload（下游需要细节时自取）。 */
  raw: unknown;
  /**
   * 消息来源机器人（用户 2026-12-01 定案，双机器人并存）：
   * - "dsh"：asOneBotChannel（bot.channel.qqbot.*，助理用）；
   * - "yunzai"：yunzai 官方机器人经本地 HTTP 接口（POST /as-one/api/bot/chat）转入（聊天用）。
   * 缺省按 "dsh" 处理（老帧无此字段）。
   */
  bot?: "dsh" | "yunzai";
  /**
   * 入站附件（用户 2026-12-01 定案，官方机器人能力拓展）：
   * 官方 attachments[] 的投影（url / contentType / filename）；**只透传 URL 不自动下载**
   * —— 腾讯 CDN 链接是临时的，落盘会过期失效且可能很大，由下游按需自取。
   * 只来自 QQ 官方机器人（SnowLuma/OneBot 通道 2026-12-01 已整体移除）。
   */
  attachments?: Array<{ url: string; contentType?: string; filename?: string; kind?: string }>;
  /** 该入站消息的官方消息 id（能力拓展：发送/撤回记账用）。 */
  messageId?: string;

  /**
   * 被引用消息的纯文本（**从入站 payload 的引用条目里解析**，官方没有单独的查询接口；
   * 引用了但读不到正文时为空串 —— 与「根本没引用」区分开）。
   * 下游 incomingText() 用它拼「引用 …」上下文，让会话知道用户在回复哪条消息。
   */
  quotedText?: string;
  /** 被引用消息的发送者 openid（官方 payload 里带 author 才填，取不到留空）。 */
  quotedUserId?: string;
  /** 被引用消息所在群 openid（官方暂不下发群引用上下文，恒为 undefined；保留字段形状）。 */
  quotedGroupId?: string;
  /**
   * 自定义菜单 switch 回传（task-102 G 项，用户 m25000 定案）：本次消息是用户在
   * 菜单里切换开关触发的，值为 ext 里出现 `=1` 的 switch_id 列表（如 `["notify"]`）。
   * **只在是开关事件时出现**，普通消息不带该字段。
   */
  switches?: string[];
  /**
   * 开关状态（仅 `switches` 存在时有意义）：`true` = ext 带了 `notify=1`（开启），
   * `false` = 官方语义下的「关闭」（关闭时 ext 不携带该键）。
   */
  notify?: boolean;
  /**
   * **本条消息就是一条会话完成通知**时，通知对应的**会话 id**
   * （由 bot-notify 行发出时填写）。
   *
   * 用途（task-115，用户 m21119 定案）：`/总结` 不带 session id 也没有引用时，
   * 回落到「最近一条完成通知对应的会话」——bot-notify 的完成通知是**先文字通知、
   * 再推总结图片**两步走，主人最近看到的那条「✅ 会话完成」文字消息本身就代表该会话，
   * 直接回 `/总结` 即可。
   *
   * 为什么带 session id 而不是只带标签：标签要靠 `searchSessions` 反查，同名/改标题都会
   * 落空；通知生产者本来就握着 sessionId，直接传没有歧义，也不用第二套匹配规则。
   * 普通消息不带该字段。
   */
  noticeSessionId?: string;
}

/** 一条聊天记录消息（历史消息规范化结果；QQ 官方无历史消息接口 → 目前没有实现产出）。 */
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

/** bot-channel 行 provide 的服务：QQ 官方机器人通道（网关 wss://api.sgroup.qq.com/websocket + REST /v2/*）。 */
export interface AsOneBotChannelService {
  /**
   * 单向发送（官方 `POST /v2/{users|groups}/{openid}/messages`）。
   * 连接不可用时 warn 一次后 resolve —— 不做故障降级、不做状态机。
   * opts.replyTo 控制被动回复（带 msg_id），详见 BotSendOptions。
   */
  send(target: BotTarget, text: string, opts?: BotSendOptions): Promise<void>;
  /** { connected: 网关 WS 是否 OPEN, qq: 官方就绪帧里的机器人 id（未知为 null） }。 */
  status(): { connected: boolean; qq: string | null };
  /**
   * 读取目标聊天最近的消息 —— **官方不提供历史消息接口**，实现直接 reject
   * （调用方自行降级为提示文案，不抛未处理异常）。
   * limit 1–100，默认 20；返回按时间升序的规范化消息。
   */
  recentHistory(target: BotTarget, limit?: number): Promise<AsOneHistoryMessage[]>;

  /**
   * 好友/群列表（用户 m08493 定案：为前端面板提供数据）。
   * 好友/群列表用**本地见过缓存**（官方既不给昵称/群名，也没有全量列表接口）；
   * 字段名前后端契约：好友 {id,name,remark,nickname}；群 {id,name,remark,groupName}
   * （当前实现全部取本地见过缓存，name/remark/groupName 与 id 同值）。
   */
  listBotTargets(): Promise<BotTargetsResult>;

  // ---- 能力拓展（用户 2026-12-01 定案，docs/qqbot-capabilities-impl-task.md）----
  // SnowLuma 时代的旧通道实现不提供时下游降级（不抛、不改既有语义）。
  /** 群成员列表（官方 /v2/groups/{id}/members）；无权限/失败 → null + 调用方 warn。 */
  listGroupMembers?(groupId: string): Promise<Array<{ id: string; name?: string }> | null>;
  /**
   * 发图片（PNG 等字节）：上传 file_info 后 msg_type=7。
   * opts 透传 BotSendOptions（2026-12-17 用户定案：除通知推送外的回复都走被动回复）：
   * 缺省 "auto"＝该 route 有 60 分钟内入站 msg_id 就带 msg_id/msg_seq，否则回落主动。
   * 群聊没有主动消息权限（40034105）→ 群里的图片/回复**必须**带 msg_id 才发得出去。
   */
  sendImage?(target: BotTarget, png: Uint8Array, opts?: BotSendOptions): Promise<{ messageId?: string }>;
  /** 发文件（任意字节 + 文件名）。 */
  sendFile?(target: BotTarget, name: string, bytes: Uint8Array, opts?: BotSendOptions): Promise<{ messageId?: string }>;
  /** 发 Markdown（msg_type=2）；实现里失败自动降级纯文本。 */
  sendMarkdown?(target: BotTarget, text: string, opts?: BotSendOptions): Promise<{ messageId?: string }>;
  /** 发带内联键盘按钮的消息。 */
  sendWithButtons?(
    target: BotTarget,
    text: string,
    buttons: Array<{ id: string; label: string; data: string; style?: 0 | 1 }>,
    opts?: BotSendOptions,
  ): Promise<{ messageId?: string }>;
  /** 发图文卡片（msg_type=8）。 */
  sendCard?(
    target: BotTarget,
    card: { title: string; content: string; image?: string; link?: string; subtitle?: string },
    opts?: BotSendOptions,
  ): Promise<{ messageId?: string }>;
  /** 撤回一条自己发的消息（官方限 2 分钟内）。 */
  recall?(target: BotTarget, messageId: string): Promise<void>;

  /**
   * 强制回查一次昵称/群名（用户 2026-12-03 m18599 定案：chat 自动会话标题后台补昵称）。
   * 忽略 TTL 与 no_friend 闸（no_friend 也重试一次）；返回 { nickname } 或
   * null（通道未就绪/查询失败/no_friend）。不抛——调用方按拿不到处理。
   */
  resolveBotIdentity?(kind: "private" | "group", openid: string): Promise<{ nickname: string | null } | null>;

  /**
   * 同步 QQ 官方「自定义菜单」（task-102 G 项，用户 m25000 定案）。
   *
   * 取代旧的指令面板：`PUT /v2/menu`，四条固定入口（会话列表 /list、总结 /总结、
   * 接收通知 switch）。**同时会先删掉本插件托管过的旧指令面板**（用户定案
   * 「面板全部删除、不再注册」）。
   *
   * 只在用户显式点「同步自定义菜单」时调用（不轮询、不随启动写）；指纹没变就跳过
   * 写请求。**永不抛**：失败原因落在返回值里。旧通道实现不提供时下游降级为「不支持」。
   */
  syncBotMenu?(): Promise<{ status: "updated" | "unchanged" | "failed"; items: number; error?: string }>;
}

/** 好友条目（本地见过缓存规范化：id = openid，昵称未取到时与 id 同值）。 */
export interface BotTargetFriend {
  id: string;
  /** 显示名（当前实现与 id 同值）。 */
  name: string;
  /** 备注（当前实现为空串）。 */
  remark: string;
  /** 昵称（当前实现与 id 同值）。 */
  nickname: string;
}

/** 群条目（本地见过缓存规范化：id = group_openid；name/remark/groupName 同值）。 */
export interface BotTargetGroup {
  id: string;
  /** 显示名（当前实现与 id 同值）。 */
  name: string;
  /** 群备注（当前实现为空串）。 */
  remark: string;
  /** 原始群名（当前实现与 id 同值）。 */
  groupName: string;
}

/** listBotTargets 结果。 */
export interface BotTargetsResult {
  friends: BotTargetFriend[];
  groups: BotTargetGroup[];
  connected: boolean;
  qq: string | null;
}

/**
 * bot-channel 行 provide 的服务（用户 2026-11-29 定案去冗余后）：
 * 仅保留唤醒总开关与主人 QQ。分级名单/唤醒名单/目标开关已随独立名单机制一起删除，
 * 路由真源唯一为 ~/.as-one/bot-bindings.json（绑定表）。
 */
export interface AsOneBotConfigService {
  /** 总开关：关闭时不再定时唤醒绑定会话（严格静默）。 */
  isWakeupGloballyEnabled(): boolean;
  /** 写总开关（setting 键 bot.wakeup.enabled，值 '1'|'0'）。 */
  setWakeupGloballyEnabled(enabled: boolean): void;
  /**
   * 通知目标列表（用户 m08493 定案：多目标，含群聊）。
   * 读序 bot.notify.targets → bot.notify.qq → bot.owner.qq → 缺省单私聊；
   * 旧 bot.owner.qq 仅作一次性兼容回退，不再用于跨会话工具准入。
   */
  notifyTargets(): NotifyTarget[];
  /**
   * 指令面板同步开关（task-71 B 项，bot_setting 键 `bot.commandpanel.enabled`）。
   * 缺省 **开启**：面板只是入口便利，关闭时不影响指令解析；写 '1'|'0'。
   */
  isCommandPanelEnabled(): boolean;
  setCommandPanelEnabled(enabled: boolean): void;
}

/**
 * bot-dsh 行提供的人设服务契约：人设文件读取 + 投递前缀（用户 m05438 定案；
 * 2026-12-13 四行合一后由 bot-dsh 提供，不再是独立行）。
 *
 * 人设内容存文件（缺省 ~/.as-one/persona.md，路径由 bot.persona.path 配置）；
 * 用户 2026-11-29 定案删除独立启停开关：路径非空即启用。
 * 实际投递的人设来自 bot.channel.qqbot.persona / bot.mhy.persona
 * （bot-persona-inject.ts），本契约中的 personaPrefix 是兼容路径。
 * DSH 自带 dsh-persona 走全局挂载会与注册表相撞，bot 会话是已存在会话，
 * 投递时拼文本即可，故由本插件自己做注入。
 */
export interface AsOneBotPersonaService {
  /** 人设是否启用（路径非空即启用；用户 2026-11-29 定案删独立开关）。 */
  personaEnabled(): boolean;
  /** 人设文件路径（bot_setting 键 bot.persona.path；空 = 不注入）。 */
  personaPath(): string;
  /** 当前生效的人设文本（启用且文件可读时返回内容，否则空串；mtime 变化自动重读）。 */
  personaText(): string;
  /** 投递前拼好的完整人设段落（未启用 / 读不到 = 空串；bot-chat 直接前置拼接）。 */
  personaPrefix(): string;
}

/** 唤醒总开关 setting 键。 */
export const GLOBAL_WAKEUP_SETTING_KEY = "bot.wakeup.enabled";

/**
 * 主人 QQ 的配置键（历史键）。用户 m08493 定案后它降为**一次性兼容回退**：
 * 新键 bot.notify.targets / bot.notify.qq 不存在或为空时才读它；
 * 不再用于跨会话工具准入（准入改为绑定模式决定）。
 */
export const OWNER_QQ_SETTING_KEY = "bot.owner.qq";

/** 主人 QQ 缺省值（历史常量，仅作缺省，不是唯一真源）。 */
export const DEFAULT_OWNER_QQ = "3187192488";

/** 通知接收账号（新键，UI 显示「通知接收账号 / Notification Account」）。 */
export const NOTIFY_QQ_SETTING_KEY = "bot.notify.qq";

/** 通知多目标列表（用户 m08493 定案：多项，含群聊）。JSON 数组字符串。 */
export const NOTIFY_TARGETS_SETTING_KEY = "bot.notify.targets";

/**
 * 指令面板同步开关（task-71 B 项，用户 m19811 定案）。
 * 缺省 **开启**（键缺失 = '1'）：面板只是客户端入口便利，关掉不影响指令解析。
 */
export const COMMAND_PANEL_SETTING_KEY = "bot.commandpanel.enabled";

/** 一个通知目标（kind 决定私聊/群聊；remark 仅展示）。 */
export interface NotifyTarget {
  kind: "private" | "group";
  id: string;
  remark?: string;
}

/**
 * 解析通知多目标列表（纯函数，便于单测）。
 * 读序：targets（JSON 数组）→ 空则回退 notifyQQ → 再空回退 legacyOwnerQQ
 * → 仍空回落缺省单私聊。非法元素（kind 非法 / id 空）丢弃，不抛错。
 *
 * lead m01991 定案：**合法显式 [] = 真的空列表**（用户删光全部通知目标时不发
 * 任何通知），只有键缺失 / 非 JSON / 非数组才算「未配置」才走回退。避免 UI 删光
 * 后旧通知账号又冒出来。
 *
 * 用户 2026-12-04 定案：**群不作为通知目标** —— QQ 官方机器人未取得「群主动消息」
 * 权限前，往群里主动推消息一律被平台拒（40034105 无权限，2026-12-04 实测）。
 * 所以读入时就把 `kind === "group"` 的条目丢掉（自愈式：旧配置里残留的群条目
 * 从此不再生效；整份列表只剩群时回落老通道，不让通知静默消失）。
 * 注意这只影响「通知/推送目标」；**群聊对话本身不变** —— 群里仍可 `/绑定`、仍可
 * 自动建会话、仍能 @ 机器人提问。
 */
export function parseNotifyTargets(
  rawTargets: string | null | undefined,
  rawSingle: string | null | undefined,
  rawLegacy: string | null | undefined,
  fallbackQQ = DEFAULT_OWNER_QQ,
): NotifyTarget[] {
  /** 解析 JSON 数组；键缺失/非 JSON/非数组 → null（走回退）；合法数组（含空）→ 原样。 */
  const parseList = (raw: string | null | undefined): NotifyTarget[] | null => {
    if (raw === null || raw === undefined) return null;
    const text = String(raw).trim();
    if (text === "") return null;
    let parsed: unknown;
    try {
      parsed = JSON.parse(text);
    } catch {
      return null;
    }
    if (!Array.isArray(parsed)) return null;
    const out: NotifyTarget[] = [];
    let droppedGroups = 0;
    for (const item of parsed) {
      if (!item || typeof item !== "object" || Array.isArray(item)) continue;
      const rec = item as { kind?: unknown; id?: unknown; remark?: unknown };
      const kind = rec.kind;
      const id = typeof rec.id === "string" ? rec.id.trim() : "";
      // 群不进通知目标（2026-12-04 定案：群主动消息 QQ 平台层面不可行，40034105）。
      if (kind === "group") {
        droppedGroups += 1;
        continue;
      }
      if (kind !== "private") continue;
      if (id === "") continue;
      const target: NotifyTarget = { kind, id };
      if (typeof rec.remark === "string" && rec.remark.trim() !== "") target.remark = rec.remark.trim();
      out.push(target);
    }
    // 自愈式：这份列表**只有群条目**（旧配置残留）时，当作「没配可用目标」走回落链
    // —— 用户的原意是「通知我」，群里推不了（40034105），那就回到还能用的私聊通道，
    // 而不是让通知静默消失。真正的显式空数组 `[]` 仍然是「用户删光即静默」，不受影响。
    if (out.length === 0 && droppedGroups > 0) return null;
    return out;
  };
  const fromList = parseList(rawTargets);
  if (fromList !== null) return fromList;
  const single = String(rawSingle ?? "").trim();
  if (single !== "") return [{ kind: "private", id: single }];
  const legacy = String(rawLegacy ?? "").trim();
  if (legacy !== "") return [{ kind: "private", id: legacy }];
  return [{ kind: "private", id: fallbackQQ }];
}

/** 显式关闭值：'0' / 'false' / 'off' / 'no'（大小写不敏感）；空值走 fallback。 */
export function parseEnabledFlag(value: string | null | undefined, fallback = true): boolean {
  if (value === null || value === undefined || String(value).trim() === "") return fallback;
  return !["0", "false", "off", "no"].includes(String(value).trim().toLowerCase());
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
