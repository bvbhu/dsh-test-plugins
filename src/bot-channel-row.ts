/**
 * bot-channel 行 —— QQ 官方机器人（QQ 开放平台）通道。
 *
 * 用户 m11099/m11110 定案（2026-12-01）：**SnowLuma（OneBot v11）彻底移除**，
 * 本行只保留 QQ 官方机器人一种通道（不再有 provider 开关、不再托管任何子进程）。
 * 平台限制（平台行为，代码不补偿）：群聊只有 @机器人 的消息才会送达
 * （GROUP_AT_MESSAGE_CREATE），私聊（C2C）全部送达 —— 群场景唤醒词天然失效。
 *
 * 事实来源（均核对过官方文档，见 src/bot-qqbot-protocol.ts 头注释）：
 * - 网关 `wss://api.sgroup.qq.com/websocket`；连上先收 Hello(op=10) 拿心跳间隔，
 *   再发 Identify(op=2, token=`QQBot {access_token}`)；之后按周期发心跳(op=1)，
 *   事件帧 op=0 按 t 分发。
 * - 发送走 `https://api.bot.qq.com/v2/{users|groups}/{openid}/messages`，
 *   Authorization: `QQBot {access_token}`（access_token 由 AppID+ClientSecret
 *   调 getAppAccessToken 换取，TTL 7200s，本行带缓存与提前刷新）。
 * - 官方不给昵称/群名，也没有历史消息拉取接口：目标列表用「本地见过缓存」，
 *   recentHistory 直接 reject（调用方已优雅降级）。
 *
 * 不变量：
 * - 行间零互 import（arch.test R1）：只 import 类型模块 bot-channel-service.js 与
 *   core-service.js，以及非行的实现模块 bot-ws-client.js / bot-qqbot-protocol.js。
 * - 断线指数退避自动重连，重连不 throw 出 effect。
 * - 凭据读 bot_setting 表 bot.channel.qqbot.appId / secret；缺失/空 → warn 一次后不连
 *   （不抛、不空转重连风暴）。
 */

import { createHash } from "node:crypto";
import { existsSync, mkdirSync, readdirSync, readFileSync, statSync, unlinkSync, writeFileSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";

import { MiniWebSocket } from "./bot-ws-client.js";
import { ensureCommandPanels } from "./bot-command-panel.js";
import type { CommandPanelSyncResult } from "./bot-command-panel.js";
import { QQBOT_PANEL_SCOPES } from "./bot-qqbot-protocol.js";
import {
  buildHeartbeat,
  buildIdentify,
  parseAccessTokenResponse,
  parseAttachments,
  parseGatewayEvent,
  parseGroupMembersResponse,
  parseInteractionEvent,
  parseSentMessageId,
  parseSendResponse,
  parseUploadResponse,
  QQBOT_BINARY_UPLOAD_LIMIT,
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_API_BASE,
  QQBOT_DEFAULT_HEARTBEAT_MS,
  QQBOT_FILE_TYPE,
  QQBOT_GATEWAY_URL,
  QQBOT_INTENTS,
  QQBOT_SUBSCRIBE_INTENTS,
  groupMembersUrl,
  recallUrl,
  sendBody,
  sendCardBody,
  sendMarkdownBody,
  sendMediaBody,
  sendUrl,
  sendWithButtonsBody,
  uploadMediaByBinaryBody,
  uploadMediaUrl,
} from "./bot-qqbot-protocol.js";
import type { QqbotAttachment, QqbotButton, QqbotMediaKind } from "./bot-qqbot-protocol.js";
import {
  GROUP_CACHE_KEY,
  LEGACY_GROUP_MAP_KEY,
  mergeLegacyGroupMap,
  parseGroupCache,
  parseLegacyGroupMap,
  resolveGroupOpenId,
  touchGroup,
} from "./bot-group-cache.js";
import type {
  AsOneBotChannelService,
  AsOneBotConfigService,
  AsOneBotFrame,
  AsOneHistoryMessage,
  BotSendOptions,
  BotTarget,
  BotTargetFriend,
  BotTargetGroup,
  BotTargetsResult,
  NotifyTarget,
} from "./bot-channel-service.js";
import {
  COMMAND_PANEL_SETTING_KEY,
  DEFAULT_OWNER_QQ,
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  parseEnabledFlag,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  parseNotifyTargets,
} from "./bot-channel-service.js";
import {
  IdentityNoFriendError,
  IdentityStore,
} from "@as-one/core/src/bot-identity.js";
import {
  buildGroupBindConfirmText,
  buildGroupNotifyConfirmText,
  frameRoute,
  GROUP_BIND_CONFIRM_TTL_MS,
  isBindingCredentialValid,
  isGroupBindRefusal,
  NOTIFY_OPENIDS_SETTING_KEY,
  OWNER_OPENID_SETTING_KEY,
  parseBindingCommand,
  parseStoredNotifyTargets,
  renderNotifyTargets,
} from "./bot-notify-binding.js";
import { renderMarkdownPages } from "./md-image.js";
import {
  asOneHome,
  BINDINGS_ENV,
  bindingsFilePath,
  chatKeyOf,
  invalidateBindingsCache,
  isSubagentSession,
  loadBindings,
  parseBindings,
  searchSessions,
  sessionTitleOf,
} from "./bot-bindings.js";
import type { BotBindMode } from "./bot-bindings.js";

export const name = "as-one-bot-channel";
export const inject = ["webServer", "asOneCore"];

/** 重连退避：首 delay 500ms，指数增长，上限 30s。 */
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30_000;
/** 发 API 调用（access_token / 发送消息）超时（ms）。 */
const SEND_TIMEOUT_MS = 10_000;
/** 网关未 ready 时 warn 一次（同旧语义）。 */
const SOCKET_OPEN = 1; // ws.OPEN
/** 本地「见过」目标缓存上限（LRU 淘汰）。 */
const MAX_SEEN_TARGETS = 500;

/** WS 客户端走零依赖 MiniWebSocket（src/bot-ws-client.ts，ws/wss 均支持）。 */
type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
};
type MessageEventLike = { data?: unknown };

/**
 * bot 配置服务（用户 2026-11-29 定案去冗余后）：只保留唤醒总开关 + 主人 QQ。
 * 分级名单/唤醒名单/目标开关已删除，路由真源唯一为 ~/.as-one/bot-bindings.json。
 * 配置读写统一真源 = bot_setting 表（用户 m02265/m02331 定案）。
 */
function makeConfigService(core: AsOneCoreService): AsOneBotConfigService {
  const botSetting = core.runtime.db.botSetting;

  return {
    isWakeupGloballyEnabled(): boolean {
      try {
        return parseEnabledFlag(botSetting.get(GLOBAL_WAKEUP_SETTING_KEY)?.v);
      } catch {
        return true;
      }
    },
    setWakeupGloballyEnabled(enabled: boolean): void {
      botSetting.set(GLOBAL_WAKEUP_SETTING_KEY, enabled ? "1" : "0");
    },
    notifyTargets(): NotifyTarget[] {
      try {
        return parseNotifyTargets(
          botSetting.get(NOTIFY_TARGETS_SETTING_KEY)?.v,
          botSetting.get(NOTIFY_QQ_SETTING_KEY)?.v,
          botSetting.get(OWNER_QQ_SETTING_KEY)?.v,
        );
      } catch {
        return [{ kind: "private", id: DEFAULT_OWNER_QQ }];
      }
    },
    isCommandPanelEnabled(): boolean {
      try {
        // 键缺失 = 开启（面板只是入口便利，缺省不打扰用户）。
        return parseEnabledFlag(botSetting.get(COMMAND_PANEL_SETTING_KEY)?.v);
      } catch {
        return true;
      }
    },
    setCommandPanelEnabled(enabled: boolean): void {
      botSetting.set(COMMAND_PANEL_SETTING_KEY, enabled ? "1" : "0");
    },
  };
}

/** 读 bot_setting 表的字符串值；缺失/读取失败 → undefined（调用方用缺省值）。 */
function readBotSetting(
  db: { get(key: string): { v?: string | null } | undefined },
  key: string,
): string | undefined {
  try {
    return db.get(key)?.v ?? undefined;
  } catch {
    return undefined;
  }
}

/** QQ 官方机器人凭据（appId/secret 均 trim；缺失为空串）。 */
export interface QqbotCredential {
  appId: string;
  secret: string;
}

/** 从 bot_setting 表读凭据：bot.channel.qqbot.appId / bot.channel.qqbot.secret。 */
export function resolveQqbotCredential(db: {
  get(key: string): { v?: string | null } | undefined;
}): QqbotCredential {
  return {
    appId: (readBotSetting(db, "bot.channel.qqbot.appId") ?? "").trim(),
    secret: (readBotSetting(db, "bot.channel.qqbot.secret") ?? "").trim(),
  };
}

// ---------------------------------------------------------------------------
// 指令面板同步（task-71 B 项，用户 m19811 定案：QQ 客户端要能「看见」指令）
//
// 纯逻辑在 bot-command-panel.ts（可单测、不依赖宿主）；这里只负责把「凭据 +
// access_token + 绑定表 + 标题」这三样宿主侧才有东西接上去，窄投影成
// `syncCommandPanels()` 挂到 asOneBotChannel，让 bot-notify 行的路由调用。
// 面板是平台侧状态：失败只 warn，绝不影响消息收发与指令解析。
// ---------------------------------------------------------------------------

/** 绑定表指纹（mtime+size）：文件不存在返回空串（= 强制重写一次）。 */
function bindingsFingerprint(): string {
  try {
    const file = bindingsFilePath();
    if (!existsSync(file)) return "";
    const st = statSync(file);
    return `${st.mtimeMs}:${st.size}`;
  } catch {
    return "";
  }
}

/** 绑定表投影（给面板用；读不到当空表，不抛）。 */
function panelBindings(): Array<{ route: string; session: string; mode?: string }> {
  try {
    return loadBindings().bindings.map((b) => ({
      route: String(b.route ?? ""),
      session: String(b.session ?? ""),
      ...(b.mode ? { mode: String(b.mode) } : {}),
    }));
  } catch {
    return [];
  }
}

/** JSON HTTP 请求（fetch + 超时）；非 2xx 也返回解析后的 JSON（由调用方判错码）。 */
async function fetchJson(
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
  timeoutMs = SEND_TIMEOUT_MS,
): Promise<unknown> {
  const res = await fetch(url, { ...init, signal: AbortSignal.timeout(timeoutMs) });
  const text = await res.text();
  try {
    return JSON.parse(text) as unknown;
  } catch {
    throw new Error(`QQ 官方机器人：响应不是 JSON（HTTP ${res.status}）`);
  }
}

// ---------------------------------------------------------------------------
// 入站图片附件下载（task-56 B 方案，用户 m17560）
// 表情标签文本化（A 方案）在 protocol 层；贴纸若带腾讯 CDN 附件，这里下载落盘，
// 正文追加 [图片: 绝对路径] 让模型 read_image 能看到。全程 fail-open。
// ---------------------------------------------------------------------------

/** 单张图下载超时与大小上限（腾讯 CDN 表情/贴纸图很小，8MiB 足够宽松）。 */
const IMAGE_DOWNLOAD_TIMEOUT_MS = 10_000;
const IMAGE_MAX_BYTES = 8 * 1024 * 1024;
/** media 目录 LRU 上限（内容哈希命名，重复内容天然去重）。 */
const MEDIA_LRU_MAX = 200;

export interface ImageEnrichDeps {
  /** fetch 替身（测试注入；缺省用全局 fetch）。 */
  fetch?: typeof fetch;
  /** media 目录（测试注入临时目录；缺省 ~/.as-one/media）。 */
  mediaDir?: string;
  /** 留存策略（用户 2026-12-02 定案；缺省用默认值 200/0）。 */
  keep?: MediaKeepOptions;
  logger?: { warn?: (s: string) => void; info?: (s: string) => void };
}

/** contentType → 落盘扩展名（未知 image/* 按 MIME 子段；非 image 归 img）。 */
function imageExtOf(contentType: string | undefined): string {
  const ct = (contentType ?? "").split(";")[0].trim().toLowerCase();
  if (ct === "image/jpeg" || ct === "image/jpg") return "jpg";
  if (ct.startsWith("image/")) return ct.slice("image/".length) || "img";
  return "img";
}

/** 下载单张图（仅 https、超时、大小上限）；任何失败抛错由调用方降级。 */
async function downloadImage(url: string, doFetch: typeof fetch): Promise<Buffer> {
  const res = await doFetch(url, { signal: AbortSignal.timeout(IMAGE_DOWNLOAD_TIMEOUT_MS) });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const declared = Number(res.headers.get("content-length"));
  if (Number.isFinite(declared) && declared > IMAGE_MAX_BYTES) throw new Error("超过 8MiB 上限");
  const buf = Buffer.from(await res.arrayBuffer());
  if (buf.byteLength > IMAGE_MAX_BYTES) throw new Error("超过 8MiB 上限");
  return buf;
}

/** 正文与首个 text 段同步追加图片注记（frame.text 与 segments 保持一致）。 */
function appendImageNote(frame: AsOneBotFrame, note: string): void {
  const sep = frame.text === "" ? "" : "\n";
  frame.text = `${frame.text}${sep}${note}`;
  const seg = frame.segments?.[0] as { data?: { text?: string } } | undefined;
  if (seg && typeof seg.data?.text === "string") seg.data.text = frame.text;
}

/**
 * media 目录留存策略清理（用户 2026-12-02 定案，可配置）：
 *   - maxCount：最多保留多少个文件（0 = 不限），默认 200；
 *   - maxDays：文件龄上限（天，0 = 不限），默认 0。
 * 按 mtime 旧→新；先删超龄再删超额；两个都不限时一个都不删。
 * **只删本插件自己写的文件**（内容哈希命名 `<sha256>.<ext>`）——目录里
 * 若有用户手放的东西绝不动。
 * 返回本次删除的文件数（调用方打日志用）。
 */
export interface MediaKeepOptions {
  /** 最多保留文件数（0 = 不限）。缺省 200。 */
  maxCount?: number;
  /** 文件龄上限天数（0 = 不限）。缺省 0。 */
  maxDays?: number;
}

/** 本插件落盘文件的名字模式：sha256 十六进制 + 扩展名。 */
const OWN_MEDIA_NAME_RE = /^[0-9a-f]{64}\.[A-Za-z0-9]+$/;

export function pruneMediaDir(dir: string, opts: MediaKeepOptions = {}): number {
  const maxCount = opts.maxCount ?? MEDIA_LRU_MAX;
  const maxDays = opts.maxDays ?? 0;
  let files: Array<{ name: string; mtimeMs: number }>;
  try {
    files = readdirSync(dir)
      .filter((name) => OWN_MEDIA_NAME_RE.test(name) && existsSync(join(dir, name)))
      .map((name) => ({ name, mtimeMs: statMtimeMs(join(dir, name)) }));
  } catch {
    return 0; // 目录不存在/读不了 → 无从清理，不抛
  }
  // 两个维度都不限 → 不删。
  if ((maxCount === 0 || maxCount >= files.length) && (maxDays === 0)) return 0;
  files.sort((a, b) => a.mtimeMs - b.mtimeMs);
  const cutoffMs = maxDays > 0 ? Date.now() - maxDays * 86_400_000 : null;
  const victims = new Set<string>();
  // 先删超龄（最旧在前）。
  if (cutoffMs !== null) {
    for (const f of files) {
      if (f.mtimeMs < cutoffMs) victims.add(f.name);
    }
  }
  // 再删超额：剩下的按 mtime 旧→新，留最新的 maxCount 个（maxCount=0 不删）。
  if (maxCount > 0) {
    const remaining = files.filter((f) => !victims.has(f.name));
    if (remaining.length > maxCount) {
      for (const f of remaining.slice(0, remaining.length - maxCount)) victims.add(f.name);
    }
  }
  let removed = 0;
  for (const name of victims) {
    try {
      unlinkSync(join(dir, name));
      removed += 1;
    } catch {
      /* 删不掉就跳过，不阻断 */
    }
  }
  return removed;
}

/** stat mtime（不可读返回 0，让对应文件按最旧处理，不阻断清理）。 */
function statMtimeMs(path: string): number {
  try {
    return statSync(path).mtimeMs;
  } catch {
    return 0;
  }
}

/**
 * 把 frame 里 image/* 附件下载到 media 目录（内容哈希命名），正文追加
 * `[图片: <绝对路径>]`；单张失败降级为 `[图片]`，**绝不阻断投递**。
 * 非 image 附件（http url、非图片 MIME）不动。
 */
/** 每帧已处理过的附件 URL（同一帧重复投递时不重复下载/追加）。 */
const enrichedUrlsByFrame = new WeakMap<AsOneBotFrame, Set<string>>();

export async function enrichFrameImages(frame: AsOneBotFrame, deps: ImageEnrichDeps = {}): Promise<void> {
  const attachments = (frame as { attachments?: QqbotAttachment[] }).attachments;
  if (!attachments || attachments.length === 0) return;
  const images = attachments.filter((a) => {
    const ct = a.contentType ?? (a as { content_type?: string }).content_type ?? "";
    return ct.startsWith("image/");
  });
  if (images.length === 0) return;
  const dir = deps.mediaDir ?? join(asOneHome(), "media");
  const doFetch = deps.fetch ?? fetch;
  const done = enrichedUrlsByFrame.get(frame) ?? new Set<string>();
  let downloaded = 0;
  for (const att of images) {
    if (!att.url.startsWith("https://")) continue; // 仅 https（http 直链不碰）
    if (done.has(att.url)) continue; // 同一帧重复投递（重连补发等）
    try {
      const buf = await downloadImage(att.url, doFetch);
      const hash = createHash("sha256").update(buf).digest("hex");
      const file = join(dir, `${hash}.${imageExtOf(att.contentType)}`);
      mkdirSync(dir, { recursive: true });
      if (!existsSync(file)) writeFileSync(file, buf);
      appendImageNote(frame, `[图片: ${file}]`);
      done.add(att.url);
      downloaded += 1;
    } catch {
      deps.logger?.warn?.("[as-one] QQ 官方机器人：入站图片下载失败，降级为 [图片]");
      appendImageNote(frame, "[图片]");
      // 失败不入 done：下次投递可重试
    }
  }
  enrichedUrlsByFrame.set(frame, done);
  // 留存策略（用户 2026-12-02 定案）：只在**本次有下载成功**后清理一次，
  // 不逐张触发；removed=0 时不打日志，避免刷屏。
  if (downloaded > 0) {
    const removed = pruneMediaDir(dir, deps.keep);
    if (removed > 0) {
      deps.logger?.info?.(
        `[as-one] media prune: removed ${removed} (count=${deps.keep?.maxCount ?? MEDIA_LRU_MAX} days=${deps.keep?.maxDays ?? 0})`,
      );
    }
  }
}

// ---------------------------------------------------------------------------
// 被动回复（replyTo，用户 2026-12-02 批准）：带 msg_id 的回复不占主动消息额度。
// QQ 官方规则：主动消息受 Bot 维度 60/30 QPM + 群主开关限制；被动回复 60 分钟内
// 有效、同一 msg_id 最多回 5 次（群主/管理员 50 次）。全仓此前 100% 主动消息。
// ---------------------------------------------------------------------------

/** 被动回复有效期（官方口径 60 分钟）。 */
const REPLY_TTL_MS = 60 * 60 * 1000;
/**
 * lastInbound 的容量上限：route 数 = 私聊人数 + 群数，上限 200 覆盖日常使用
 * （私聊 + 群合计数百条内不会淘汰）；长期运行下超出按「at 最小」淘汰，
 * 保证 Map 内存有界。被淘汰的 route 退回主动消息（安全降级，不丢消息）。
 */
const MAX_REPLY_ENTRIES = 200;
/** 同一 msg_id 的被动回复上限（官方普通用户 5 次；群主/管理员 50 次，按保守值）。 */
const MAX_REPLIES_PER_MSG_ID = 5;

/**
 * 每个 route（chatKeyOf：private:<openid> / group:<groupOpenid>）最近一条
 * 入站消息的 msg_id 与时间戳。发送 "auto" 时查这里决定是否带 msg_id。
 */
const lastInbound = new Map<string, { msgId: string; at: number }>();
/** 同一 msg_id 已用掉的被动回复次数（msg_seq = 次数 + 1；满上限后回落主动）。 */
const replySeqs = new Map<string, number>();
/** 已因发满 5 次回落主动的 msg_id（warn 只一次，避免刷屏）。 */
const replyLimitWarned = new Set<string>();

/** 路由键（与 bot-bindings 的 chatKeyOf 同口径，保证 key 一致）。 */
function inboundKeyOf(messageType: "private" | "group", targetId: string): string {
	return `${messageType}:${targetId}`;
}

/**
 * 记录入站 msg_id（onMessage 在 emit 前调用）。TTL 60 分钟；Map 上限 200，
 * 超出按 at 最小淘汰（LRU 近似——只保留最近一条/route，淘汰最旧 entry）。
 */
export function recordInboundMessageId(messageType: "private" | "group", targetId: string, msgId: string): void {
	const key = inboundKeyOf(messageType, targetId);
	const now = Date.now();
	lastInbound.set(key, { msgId, at: now });
	if (lastInbound.size > MAX_REPLY_ENTRIES) {
		let oldestKey: string | undefined;
		let oldestAt = Infinity;
		for (const [k, v] of lastInbound) {
			if (v.at < oldestAt) {
				oldestAt = v.at;
				oldestKey = k;
			}
		}
		if (oldestKey !== undefined) lastInbound.delete(oldestKey);
	}
}

/**
 * 解析一次发送的被动回复参数：返回 { msgId?, seq? }；msgId 为 undefined 表示
 * 主动消息（不带 msg_id）。发满 MAX_REPLIES_PER_MSG_ID 次后自动回落主动 + warn 一次。
 */
export function resolveReply(
	opts: { replyTo?: "auto" | "none" | { msgId: string } } | undefined,
	routeKey: string,
	logger: { warn?: (s: string) => void } | undefined,
): { msgId?: string; seq?: number } {
	const mode = opts?.replyTo ?? "auto";
	if (mode === "none") return {};
	if (typeof mode === "object" && mode.msgId !== undefined) {
		const explicitMsgId = mode.msgId;
		const seq = (replySeqs.get(explicitMsgId) ?? 0) + 1;
		if (seq > MAX_REPLIES_PER_MSG_ID) {
			// 发满上限：回落主动消息（不硬撞官方报错），warn 一次。
			if (!replyLimitWarned.has(explicitMsgId)) {
				replyLimitWarned.add(explicitMsgId);
				logger?.warn?.(`[as-one] msg_id ${explicitMsgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
			}
			return {};
		}
		replySeqs.set(explicitMsgId, seq);
		return { msgId: explicitMsgId, seq };
	}
	// "auto"：route 有 60 分钟内未过期的入站 msg_id 才带。
	const entry = lastInbound.get(routeKey);
	if (!entry) return {};
	if (Date.now() - entry.at > REPLY_TTL_MS) return {};
	const seq = (replySeqs.get(entry.msgId) ?? 0) + 1;
	if (seq > MAX_REPLIES_PER_MSG_ID) {
		if (!replyLimitWarned.has(entry.msgId)) {
			replyLimitWarned.add(entry.msgId);
			logger?.warn?.(`[as-one] msg_id ${entry.msgId} 被动回复已达 ${MAX_REPLIES_PER_MSG_ID} 次上限，后续回落到主动消息`);
		}
		return {};
	}
	replySeqs.set(entry.msgId, seq);
	return { msgId: entry.msgId, seq };
}

/**
 * 发送 body：有 msg_id 时带 msg_id + msg_seq（msg_seq 从 1 起严格递增），
 * 否则退回纯文本主动消息。
 */
export function buildSendBody(text: string, reply: { msgId?: string; seq?: number }): unknown {
	return reply.msgId !== undefined
		? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq }
		: sendBody(text);
}

/** 清理被动回复状态（测试用）。 */
export function resetReplyStateForTest(): void {
	lastInbound.clear();
	replySeqs.clear();
	replyLimitWarned.clear();
}

/** 回拨某 route 入站记录的 at（测试用：验证 60 分钟 TTL）。 */
export function backdateInboundForTest(routeKey: string, at: number): void {
	const entry = lastInbound.get(routeKey);
	if (entry) entry.at = at;
}

/**
 * 从「引用消息」的文本里提取会话标题（task-66，用户 2026-12-03 21:59 定案 B 方案）。
 *
 * 场景：用户在 QQ 里**引用**「✅ 会话完成：as-one：asone9」这条通知，再发 `/总结`，
 * 期望总结标题为 `asone9` 的那条会话（用户定案「直接 b 即可，不需要 a+b 回退，
 * 我的会话标题会避免重复和带冒号」）。
 *
 * 通知文案形状（`formatCompletionLabel` + `sendOwner` 前缀，见 bot-notify-row.ts）：
 * `✅ 会话完成：<工作区标题>：<会话标题>`（全角冒号；工作区标题缺失时为「未关联工作区」）。
 * 提取口径：剥掉状态图标与「会话完成」及紧随的冒号后，按**最后一个**冒号（全角/半角）
 * 切开取右半段；整段没有冒号就把整段当标题。
 *
 * 触发条件刻意只是 `/会话完成/` 命中（与任务口径一致）：真正的防误用靠调用方
 * 「提取出的标题必须与 searchSessions 命中项的标题**全等**」这道校验 —— 引用一条
 * 普通聊天不会因为这里宽松而总结到别处。
 */
export function sessionTitleFromQuote(raw: string): string {
	const text = String(raw ?? "").trim();
	if (text === "" || !text.includes("会话完成")) return "";
	// 剥掉「会话完成」字样与其后的分隔冒号（图标/空白一并 trim 掉）。
	let rest = text
		.replace(/会话完成/g, " ")
		.replace(/^[\s✅☑️✔️·•\-—]+/u, "")
		.trim();
	rest = rest.replace(/^[：:\s]+/, "").trim();
	if (rest === "") return "";
	const cut = Math.max(rest.lastIndexOf("："), rest.lastIndexOf(":"));
	return (cut < 0 ? rest : rest.slice(cut + 1)).trim();
}

/** 回执里引用文本的截断（task-66）：60 字上限，超出加省略号，避免刷屏。 */
function clipQuoteText(text: string, max = 60): string {
	const t = String(text ?? "")
		.replace(/\s+/g, " ")
		.trim();
	return t.length <= max ? t : `${t.slice(0, max)}…`;
}

/**
 * 插件 apply：不接收 schemastery Volatile config（用户 m02265/m02331 定案：
 * 全部配置从 bot_setting 表读取）。通道只有 QQ 官方机器人一种实现。
 */
export function apply(ctx: Context): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
    | AsOneCoreService
    | undefined;
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, bot channel row skipped");
    return;
  }

  ctx.effect(
    async () => {
      // ⚠️ provide 必须同步、尽早（用户 2026-12-02 反馈「QQ 发送工具整个消失」）：
      // asOneBotChannel 原本 provide 在本异步体**末尾**——插件重载/更新时 core 的 db
      // 已 dispose，resolveQqbotCredential 之类的同步访问直接抛错，provide 永不执行；
      // 下游 bot-session-tools（inject 该服务）等行全部停摆，deliver_message 消失，
      // 界面反复催复而模型无工具可调，重启 DSH 才恢复。改为：构造一成功就 provide
      // 真服务；构造抛错时 provide 一个「未就绪」桩并 warn，绝不冒泡成未捕获异常。
      let channel: AsOneBotChannelService | null = null;
      try {
        const botConfig = makeConfigService(core);
        const emitter = ctx as unknown as { emit(event: string, payload: unknown): void };
        const credential = resolveQqbotCredential(core.runtime.db.botSetting);

      /** 本地「见过」目标缓存（openid → kind/首见序）：官方不给好友/群列表。 */
      const seen = new Map<string, { kind: "private" | "group" }>();

      let socket: SocketLike | null = null;
      let disposed = false;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let reconnectBackoff = RECONNECT_BASE_MS;
      let warnedOffline = false;
      /** access_token 缓存（提前 5 分钟过期刷新）。 */
      let accessToken: string | null = null;
      let accessTokenExpiryMs = 0;
      /** 最近一次下行 s（心跳回带；null = 还没收到过）。 */
      let lastSeq: number | null = null;
      let botId: string | null = null;
      /** 已 IDENTIFY 且 READY —— status.connected 的判据。 */
      let ready = false;
      let heartbeatTimer: ReturnType<typeof setInterval> | null = null;
      let heartbeatMs = QQBOT_DEFAULT_HEARTBEAT_MS;
      /** 群成员接口不可用的 warn 只打一次（白名单能力，缺权限会一直失败）。 */
      let membersWarned = false;
      /** 群尚未登记的 warn 只打一次（提示等该群 @ 一次机器人）。 */
      let groupMapWarned = false;
      /**
       * 自动登记的群 openid 表（用户 2026-12-01 定案 batch3 §A：
       * 「该功能应该自己维护而不是人工设定」）。
       *
       * 内存 + bot_setting 双层：内存给热路径，持久化保证**重启后仍能解析**。
       * 键是 group_openid（不是 QQ 群号 —— 官方帧里根本没有群号）。
       */
      let groupCache: Record<string, string> = {};
      const botSetting = (): { get(key: string): { v?: string | null } | undefined; set?(k: string, v: string): void; delete?(k: string): void } | undefined =>
        core.runtime.db.botSetting as unknown as
          | { get(key: string): { v?: string | null } | undefined; set?(k: string, v: string): void; delete?(k: string): void }
          | undefined;
      const readSetting = (key: string): string | undefined => {
        try {
          return botSetting()?.get(key)?.v ?? undefined;
        } catch {
          return undefined;
        }
      };
      /**
       * media 留存策略（用户 2026-12-02 定案）：bot.media.keep.count 默认 200（0=不限），
       * bot.media.keep.days 默认 0（0=不限）。空串/缺失按缺省，非法值按缺省。
       */
      const mediaKeep = (): { maxCount: number; maxDays: number } => {
        const rawCount = String(readSetting("bot.media.keep.count") ?? "").trim();
        const parsedCount = rawCount === "" ? NaN : Number(rawCount);
        const maxCount = Number.isFinite(parsedCount) && parsedCount >= 0 ? Math.floor(parsedCount) : MEDIA_LRU_MAX;
        const rawDays = String(readSetting("bot.media.keep.days") ?? "").trim();
        const parsedDays = rawDays === "" ? NaN : Number(rawDays);
        const maxDays = Number.isFinite(parsedDays) && parsedDays >= 0 ? Math.floor(parsedDays) : 0;
        return { maxCount, maxDays };
      };
      const writeSetting = (key: string, value: string): void => {
        try {
          botSetting()?.set?.(key, value);
        } catch {
          /* 写失败不阻断（下一次帧再试） */
        }
      };
      /** 落盘（失败只 warn 一次，不影响内存态）。 */
      let groupCacheWriteWarned = false;
      const persistGroupCache = (): void => {
        try {
          writeSetting(GROUP_CACHE_KEY, JSON.stringify(groupCache));
        } catch (err) {
          if (!groupCacheWriteWarned) {
            groupCacheWriteWarned = true;
            ctx.logger?.warn?.(
              `[as-one] QQ 群登记表持久化失败（重启后需重新等群 @ 机器人）：${
                err instanceof Error ? err.message : String(err)
              }`,
            );
          }
        }
      };
      /**
       * 启动装载：先读自动登记表；再把旧人工映射表
       * （`bot.channel.qqbot.groupMap`）**一次性**并入，随后删除旧键。
       * 旧键只作迁移来源，不报错（用户定案 batch3 §A.5）。
       */
      const loadGroupCache = (): void => {
        groupCache = parseGroupCache(readSetting(GROUP_CACHE_KEY));
        const legacy = parseLegacyGroupMap(readSetting(LEGACY_GROUP_MAP_KEY));
        if (Object.keys(legacy).length > 0) {
          groupCache = mergeLegacyGroupMap(groupCache, legacy);
          persistGroupCache();
          try {
            botSetting()?.delete?.(LEGACY_GROUP_MAP_KEY);
          } catch {
            /* 删不掉也无妨：下次启动再并一次是幂等的 */
          }
          ctx.logger?.info?.(
            `[as-one] 已把旧群映射（bot.channel.qqbot.groupMap）并入自动登记表，旧键不再使用`,
          );
        }
      };
      loadGroupCache();
      /**
       * 登记一次群活跃（帧到达 / 成员接口成功时调用）。
       * 只有 openid 形态才登记 —— 纯数字群号登记进来也无法用于官方接口。
       */
      const touchGroupCache = (openId: string): void => {
        const id = String(openId ?? "").trim();
        if (id === "") return;
        const before = groupCache[id];
        groupCache = touchGroup(groupCache, id);
        if (groupCache[id] !== before) persistGroupCache();
      };
      /** Markdown 降级 warn 只打一次（同一原因重复刷屏没意义）。 */
      let markdownWarned = false;

      /**
       * D 节指令绑定（用户 2026-12-01 12:03 定案，m12007 私聊截图 + lead m12026 要求）：
       * `/绑定 [会话]`，私聊与群@ 都触发，命中后直接 channel.send
       * 回执，不 emit `asOne:bot-message`（因此不走 LLM）。
       * 安全加固（用户 2026-12-01 12:50 定案 ask A）：未认主时仅私聊 `/绑定 <key>`
       * 且 key 匹配 `process.env.one_api_key` 才能认主；已认主后所有 bind
       * 先校验发指令者 openid === 主人；会话绑定只接受完整 session id（不再模糊搜）。
       * 用户 m18681 定案（2026-12-03）：解绑 / 状态 指令移除——面板已覆盖
       * （绑定表可解绑、绑定表展示登记态），指令不再识别，普通聊天照常进 LLM。
       * key 只读 env，不落库、不写文件、不进日志/回执；不写 lastPrivate。
       */
      const commandReply = (route: { kind: "private" | "group"; id: string }, text: string): void => {
        // task-84：`channel.send` 虽是 async，但 fake channel / 宿主代理可能同步抛；
        // `Promise.resolve(channel.send(...))` 会在调用 Promise.resolve **之前**求值，
        // 同步 throw 就绕过 .catch 抛穿指令处理器 → 群里一条回执都看不到。
        // 用微任务边界统一把同步/异步异常都收进 catch，绝不静默。
        void Promise.resolve()
          .then(() => channel!.send(route, text))
          .catch((err: unknown) => {
            ctx.logger?.warn?.("[as-one] 指令绑定回执发送失败:", err);
          });
      };
      /**
       * task-84：向主人私聊发群操作确认请求。**成败都要在群里回执**：
       * 私聊发不出去（非好友/通道错）时不能回「已发送」假成功，必须给可操作的失败提示。
       */
      const CONFIRM_SEND_FAILED_TEXT =
        "⚠️ 无法向主人发送确认请求（对方未添加机器人为好友？）；如已加好友请稍后重试";
      const sendGroupConfirm = (
        route: { kind: "private" | "group"; id: string },
        ownerId: string,
        confirmText: string,
        successText: string,
      ): void => {
        void Promise.resolve()
          .then(() => channel!.send({ kind: "private", id: ownerId }, confirmText, { replyTo: "none" }))
          .then(() => commandReply(route, successText))
          .catch((err: unknown) => {
            ctx.logger?.warn?.("[as-one] 群操作确认请求发送失败:", err);
            // 私聊没发出去：撤掉刚登记的待确认项，免得主人之后回「确认」被误消费。
            const pending = pendingGroupBinds.get(route.id);
            if (pending !== undefined) {
              clearTimeout(pending.timer);
              pendingGroupBinds.delete(route.id);
            }
            commandReply(route, CONFIRM_SEND_FAILED_TEXT);
          });
      };
      const readNotifyTargetsRaw = (): NotifyTarget[] => {
        try {
          // 只认真正落盘的内容：缺失时不要套 parseNotifyTargets 的缺省回落，
          // 否则默认号会被当成「已经登记」，首次 /绑定 会被误判为已有主人。
          return parseStoredNotifyTargets(readSetting(NOTIFY_TARGETS_SETTING_KEY)) ?? [];
        } catch {
          return [];
        }
      };
      const writeNotifyTargets = (targets: NotifyTarget[]): void => {
        writeSetting(NOTIFY_TARGETS_SETTING_KEY, renderNotifyTargets(targets));
      };
      const ownerOpenId = (): string => String(readSetting(OWNER_OPENID_SETTING_KEY) ?? "").trim();
      const isOwner = (userId: string): boolean => {
        const owner = ownerOpenId();
        return owner !== "" && owner === userId;
      };
      const bindingsPath = (): string => {
        const override = String(process.env[BINDINGS_ENV] ?? "").trim();
        return override !== "" ? override : join(asOneHome(process.env), "bot-bindings.json");
      };
      const writeBindings = (routeKey: string, sessionId: string | null, mode: BotBindMode = "chat"): void => {
        try {
          const file = bindingsPath();
          let raw: unknown = {};
          try {
            raw = JSON.parse(readFileSync(file, "utf8")) as unknown;
          } catch { /* 不存在/格式坏：重建最小文档 */ }
          const parsed = parseBindings(raw);
          const list = parsed.bindings.filter((b) => b.route !== routeKey);
          if (sessionId !== null && sessionId !== "") {
            list.push({
              route: routeKey,
              session: sessionId,
              // batch5 §E2（用户 2026-12-01 定案）：默认模式按绑定场景定，
              // 不再硬编码 "chat"：主人私聊 → personal-assistant；
              // 他人私聊 / 群（经主人确认）→ group-assistant。
              mode,
              wakeWords: [],
              schedule: null,
            });
          }
          writeFileSync(file, JSON.stringify({ ...(raw && typeof raw === "object" && !Array.isArray(raw) ? raw : {}), bindings: list }, null, 2), "utf8");
          invalidateBindingsCache();
        } catch (err) {
          ctx.logger?.warn?.(
            `[as-one] 指令绑定写 bindings 失败：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      };
      const parseBindingsSafe = (): Array<{ route: string; session: string }> => {
        try {
          return parseBindings(JSON.parse(readFileSync(bindingsPath(), "utf8")) as unknown).bindings;
        } catch {
          return [];
        }
      };
      /**
       * 会话绑定回执展示名（task-43 / 用户 m17240）：优先 DSH 会话索引里的标题，
       * 标题读不到/为空就回落完整 id。只读本地索引，不发网络、不改变 id 校验语义。
       */
      const sessionLabelOf = (id: string): string => {
        const title = sessionTitleOf(id, process.env).trim();
        return title !== "" ? title : id;
      };
      /**
       * /总结（用户 2026-12-03 08:20 定案）：会话日志最后一条 assistant 正文。
       * sessionQuery 由 bot-session-tools 行 inject，本行没有静态依赖——用字符串 get
       * 惰性取（行隔离扫描只禁 row↔row import，不禁宿主服务查询）。
       */
      const sessionQueryOf = (): { readSession(id: string): Promise<{ events: unknown[] }> } | undefined => {
        try {
          return (ctx as unknown as { get(name: string): unknown }).get("sessionQuery") as
            | { readSession(id: string): Promise<{ events: unknown[] }> }
            | undefined;
        } catch {
          return undefined;
        }
      };
      const textPartsOf = (content: unknown): string =>
        Array.isArray(content)
          ? content
              .filter((p): p is { type: string; text?: string } => typeof p === "object" && p !== null)
              .filter((p) => p.type === "text")
              .map((p) => (typeof p.text === "string" ? p.text : ""))
              .join("")
          : "";
      const lastAssistantTextOf = (events: unknown[]): string => {
        for (let i = events.length - 1; i >= 0; i--) {
          const ev = events[i];
          if (!ev || typeof ev !== "object") continue;
          if ((ev as { type?: unknown }).type !== "assistant/message") continue;
          const text = textPartsOf((ev as { data?: { message?: { content?: unknown } } }).data?.message?.content).trim();
          if (text !== "") return text;
        }
        return "";
      };
      /** /总结 同时只处理一条（防重复点击刷屏/并发渲染打满 CPU）。 */
      let summaryBusy = false;
      /**
       * 精确完整 session id 校验（用户 2026-12-01 12:50 定案 ask A）：
       * 只接受 DSH `sessions` 目录里逐字存在的 id；标题/前缀一律拒绝，
       * 不再用 searchSessions/resolveSessionRef 的模糊匹配。
       * 与 bot-bindings.ts 的 session 索引同源（读 DSH_HOME/sessions 目录）。
       */
      const exactSessionId = (id: string): boolean => {
        const want = String(id ?? "").trim();
        if (want === "") return false;
        const home = String(process.env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
        const sessionsDir = join(home, "sessions");
        // 读根目录下所有 slug 子目录，逐字比对文件名（DSH 按工作区 slug 分目录）。
        let slugs: string[] = [];
        try {
          slugs = readdirSync(sessionsDir);
        } catch {
          return false;
        }
        for (const slug of slugs) {
          let entries: string[] = [];
          try {
            entries = readdirSync(join(sessionsDir, slug));
          } catch {
            continue;
          }
          if (entries.includes(want)) return true;
        }
        return false;
      };
      /**
       * 待确认的群绑定请求（batch5 §A1）：进程内 Map（5 分钟短命，不落库）。
       * 键 = group_openid；同一群重复发起会覆盖（旧定时器清掉）。
       */
      interface PendingGroupBind {
        /**
         * 用户 m20822 定案：同一张待确认表服务两种意图，不另开并行表。
         * session = 绑会话（原语义）；notifyOn/notifyOff = 群通知目标增删。
         */
        intent: "session" | "notifyOn" | "notifyOff";
        sessionId: string;
        actorId: string;
        expiresAt: number;
        createdAt: number;
        timer: ReturnType<typeof setTimeout>;
        /**
         * 发起请求的那条**群**消息 id（replyTo 被动回复用）：主人私聊回执
         * 挂它走单聊接口（需好友关系，失败回落主动）；群回执走 "auto" 自动命中。
         * 旧帧无 messageId 时缺省。
         */
        groupMsgId?: string;
      }
      const pendingGroupBinds = new Map<string, PendingGroupBind>();
      /**
       * 主人私聊回复 → 确认/拒绝最近的群绑定请求（batch5 §A1）。
       * 只要回复不是明确拒绝词就算确认（用户定案）；返回 true = 本帧已消费、不进 LLM。
       */
      const handleGroupBindConfirmation = (frame: AsOneBotFrame): boolean => {
        if (frame.messageType !== "private") return false;
        if (pendingGroupBinds.size === 0) return false;
        const owner = ownerOpenId();
        if (owner === "" || String(frame.userId ?? "") !== owner) return false;
        const now = Date.now();
        let pickedKey = "";
        let picked: PendingGroupBind | null = null;
        for (const [key, entry] of pendingGroupBinds) {
          if (entry.expiresAt <= now) continue;
          // 多条并行时确认**最新**那条（"回复这条消息"的语义）。
          if (!picked || entry.createdAt > picked.createdAt) {
            picked = entry;
            pickedKey = key;
          }
        }
        if (!picked) return false;
        clearTimeout(picked.timer);
        pendingGroupBinds.delete(pickedKey);
        const groupRoute = { kind: "group" as const, id: pickedKey };
        // 主人是在**私聊**里回复确认的：群回执他本人看不到（用户 m18167 定案：
        // 群绑定完成后再给主人私聊补一条确认）。私聊回执发送失败只 warn，
        // 不影响本函数返回值（commandReply 内部已吞错）。
        const ownerRoute = { kind: "private" as const, id: String(frame.userId ?? "") };
        // openid 只露后 6 位（群标识在主人侧足够认，全量 openid 不进回执）。
        const groupTail = pickedKey.slice(-6);
        /**
         * 私聊回执（replyTo，用户 2026-12-02 批准）：挂请求那条**群**消息 id
         * 走单聊被动回复（需好友关系）。失败（过期/非好友）回落主动消息 +
         * warn 一次 —— 回执绝不因一条 msg_id 丢掉。
         */
        const replyOwnerReceipt = (text: string): void => {
          const groupMsgId = picked.groupMsgId;
          if (groupMsgId === undefined) {
            commandReply(ownerRoute, text);
            return;
          }
          // task-84：同步抛错也要进 catch 才能回落主动消息；不能让一条回执丢在通道里。
          void Promise.resolve()
            .then(() => channel!.send(ownerRoute, text, { replyTo: { msgId: groupMsgId } }))
            .catch((err: unknown) => {
              ctx.logger?.warn?.("[as-one] 群绑定私聊回执被动回复失败，回落主动消息:", err);
              void Promise.resolve()
                .then(() => channel!.send(ownerRoute, text))
                .catch(() => {});
            });
        };
        if (isGroupBindRefusal(String(frame.text ?? ""))) {
          commandReply(groupRoute, "❌ 主人拒绝了群请求");
          replyOwnerReceipt(`❌ 已拒绝群请求（群 ${groupTail}）`);
          return true;
        }
        if (picked.intent !== "session") {
          // 用户 m20822 定案：/通知 走同一张待确认表，只改通知目标、不碰绑定表。
          const targets = readNotifyTargetsRaw();
          const exists = targets.some((t) => t.kind === "group" && t.id === pickedKey);
          if (picked.intent === "notifyOn" && !exists) targets.push({ kind: "group", id: pickedKey });
          if (picked.intent === "notifyOff") {
            const next = targets.filter((t) => !(t.kind === "group" && t.id === pickedKey));
            if (next.length === targets.length) {
              // 本来就不在列表里：明确回报，绝不静默成功。
              commandReply(groupRoute, "⚠️ 本群当前不在通知目标里");
              replyOwnerReceipt(`⚠️ 群 ${groupTail} 当前不在通知目标里`);
              return true;
            }
            targets.length = 0;
            targets.push(...next);
          }
          // writeSetting 内部吞错，这里先记下是否真的写进去：失败要大声报错。
          const before = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          writeNotifyTargets(targets);
          const after = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          const verb = picked.intent === "notifyOn" ? "登记" : "移除";
          if (after !== renderNotifyTargets(targets) && before === after) {
            commandReply(groupRoute, `❌ ${verb}通知目标失败（写库失败，请查看日志）`);
            replyOwnerReceipt(`❌ 群 ${groupTail} ${verb}通知目标失败（写库失败，请查看日志）`);
            ctx.logger?.warn?.(`[as-one] 群通知目标${verb}失败：写库未生效`);
            return true;
          }
          commandReply(groupRoute, `✅ 已${verb}本群通知目标`);
          replyOwnerReceipt(`✅ 群 ${groupTail} 通知目标已${verb}`);
          return true;
        }
        writeBindings(chatKeyOf("group", pickedKey), picked.sessionId, "group-assistant");
        commandReply(groupRoute, `✅ 已绑定会话：${sessionLabelOf(picked.sessionId)}（消息会直接转发到该会话）`);
        replyOwnerReceipt(`✅ 群绑定成功：${sessionLabelOf(picked.sessionId)}（群 ${groupTail}，档位：群助理）`);
        return true;
      };
      /**
       * 指令权限表（用户 m23000 定案：指令必须有权限边界；新增指令必须同步更新这张表）：
       *
       * | 指令               | 私聊                    | 群聊                                   |
       * | ------------------ | ----------------------- | -------------------------------------- |
       * | /总结              | 主人可用                | **禁止**（member_openid 与主人不同源） |
       * | /绑定 <session>    | 主人可用                | 主人私聊确认后执行                     |
       * | /绑定（不带参）    | 提示用法                | 提示用法（纯提示，不写状态）           |
       * | /通知 开/关        | 主人可用                | 主人私聊确认后执行                     |
       * | /通知（查看）      | 任何人（只读、脱敏）    | 任何人（只读、脱敏）                   |
       *
       * 群内写 bot_setting / bot-bindings / notify.targets 的路径必须走
       * pendingGroupBinds 主人确认；只读指令不在此列。
       */
      const handleBindingCommand = (frame: AsOneBotFrame): boolean => {
        const group = frame.messageType === "group";
        if (group && !frame.atBot) return false; // 群聊未 @ 不识别，避免误触
        const cmd = parseBindingCommand(String(frame.text ?? ""));
        if (cmd.kind === "none") return false;
        const routeKey = frameRoute(frame.messageType, frame.targetId, frame.userId);
        const kind = group ? "group" : "private";
        const id = group ? String(frame.targetId ?? "") : String(frame.userId || frame.targetId || "");
        const route = { kind, id } as const;
        if (id === "") {
          commandReply(route, "⚠️ 无法识别当前路由");
          return true;
        }
        // 主人身份永远按「人」算 = 发指令者的 openid（frame.userId）；群聊里那是
        // member_openid，不是 group_openid。路由登记仍用 route id（群=group_openid）。
        const actorId = String(frame.userId || frame.targetId || "");

        // /总结（用户 2026-12-03 08:20 定案）：Markdown 渲染成图片；
        // 用户 2026-12-03 08:34 定案：**不做文本回落，全部大声失败**（错误含真实原因）。
        // 只有主人可用；带参可指定完整 session id；不带参时：**有引用就必须按引用定位**
        // （task-66，用户 2026-12-03 21:59 定案 B 方案，不做 msg_idx 映射表；
        // lead 2026-12-03 22:40 补充：有引用时一律不回落到绑定会话，让失败可诊断），
        // 只有**没有引用**才回落当前路由绑定会话。
        if (cmd.kind === "summary") {
          // 用户 m23000 定案：群聊里 actorId 是 member_openid，和主人 user_openid
          // 不同源，isOwner 永远 false；不能落到含糊的「仅主人可操作」，直接明确禁止。
          // 必须放在任何主人判断/会话读取/图片渲染之前。
          if (group) {
            commandReply(route, "⛔ /总结 仅限私聊使用，群聊不可用");
            return true;
          }
          if (ownerOpenId() === "" || !isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          if (summaryBusy) {
            commandReply(route, "⏳ 上一条总结还在生成，请稍后再试");
            return true;
          }
          const ref = cmd.ref.trim();
          // 会话定位（task-66，用户 2026-12-03 21:59 定案 B 方案；lead 2026-12-03
          // 22:40 补充口径：**按「这条消息有没有引用」分流**）：
          // ① ref 是完整 id → 用它（行为不变）；
          // ② **有引用**（quotedText 字段出现；= 帧上 msg_elements 里有 103 条目或
          //    message_scene.ext 带 ref_msg_idx）→ **必须**从引用文本定位会话，
          //    **一律不回落到绑定会话** —— 否则「QQ 压根不下发 msg_elements」时用户
          //    看到的还是同一个错误结果、零提示，永远不知道是解析失败还是匹配失败；
          // ③ **没有引用** → 取绑定会话（唯一保留回落的路径，行为不变）。
          // 三种失败各自回一条自证回执（把实际读到的东西截断写出来）。
          let sessionId = "";
          if (ref !== "") {
            sessionId = exactSessionId(ref) ? ref : "";
            if (sessionId === "") {
              commandReply(route, "⚠️ 未找到该完整 session id");
              return true;
            }
          } else if (typeof frame.quotedText === "string") {
            // 注意判别方式：quotedText **undefined = 没引用**，**"" = 有引用但
            // 没解析出正文** —— 两者必须区分开（别用 quotedText === "" 兼表两义）。
            const quotedText = String(frame.quotedText).trim();
            if (quotedText === "") {
              commandReply(route, "⚠️ 识别到引用但没解析出正文，请把这条反馈给开发者");
              return true;
            }
            const title = sessionTitleFromQuote(quotedText);
            if (title === "") {
              commandReply(route, `⚠️ 引用的不是会话完成通知：读到「${clipQuoteText(quotedText)}」`);
              return true;
            }
            const hits = searchSessions(title, process.env);
            // 用户 m20800 实证：三个会话同标题，hits[0] 落在子代理上。
            // 不改 searchSessions 语义（别处也在用），只在引用定位处按 projcache 的
            // rows.subagent.val.identity 排除子代理会话（实测 335 条里 334 条一致）。
            const candidates = hits.filter((h) => !isSubagentSession(h.id));
            const exact = candidates.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
            if (exact.length === 0) {
              const subagentTitles = hits.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
              commandReply(
                route,
                subagentTitles.length > 0
                  ? `⚠️ 只找到同名的子代理会话，请用完整 session id 指定：${clipQuoteText(quotedText)}`
                  : `⚠️ 引用文本没定位到会话：读到「${clipQuoteText(quotedText)}」，匹配到 ${hits.length} 条`,
              );
              return true;
            }
            if (exact.length > 1) {
              // 去掉子代理后仍多条：绝不替用户猜第一条。
              commandReply(
                route,
                `⚠️ 引用文本匹配到 ${exact.length} 个同名会话，请用完整 session id 指定：${exact
                  .slice(0, 5)
                  .map((h) => h.id)
                  .join("、")}`,
              );
              return true;
            }
            sessionId = exact[0]!.id;
          } else {
            sessionId = parseBindingsSafe().find((b) => b.route === routeKey)?.session ?? "";
            if (sessionId === "") {
              commandReply(route, "⚠️ 当前路由未绑定会话，请发 /总结 <完整 session id>");
              return true;
            }
          }
          summaryBusy = true;
          void (async () => {
            try {
              const engine = sessionQueryOf();
              if (!engine) throw new Error("会话查询服务未就绪");
              const snapshot = await engine.readSession(sessionId);
              const summary = lastAssistantTextOf(snapshot.events ?? []);
              if (summary === "") throw new Error("该会话暂无助手回复");
              const title = sessionLabelOf(sessionId);
              // 助手正文本身可能已经是 Markdown（/总结 按 Markdown 渲染成图，
              // 用户 2026-12-03 08:30 定案）；标题由渲染器画在每张顶部。
              const pngs = await renderMarkdownPages(summary, {
                width: 760,
                maxHeight: 3600,
                title: `会话总结：${title}`,
              });
              if (pngs.length === 0) throw new Error("渲染结果为空");
              const bot = channel;
              if (!bot?.sendImage) throw new Error("QQ 通道未就绪（无法发送图片）");
              for (const png of pngs) await bot.sendImage(route, png);
              // 用户 m20530 定案：图片发成功后就够了，不再补「📄 已生成会话总结图片」文字回执。
              // 失败路径的自证回执（❌ …渲染失败/发送失败/不可用）全部保留。
            } catch (err) {
              // 用户 2026-12-03 08:34 定案：全部大声失败，四类错误文案含真实原因。
              const reason = err instanceof Error ? err.message : String(err);
              ctx.logger?.warn?.("[as-one] /总结 失败:", reason);
              const unavailable = reason.includes("缺少依赖")
                ? `❌ 会话总结图片渲染不可用：${reason}`
                : reason.includes("未找到可用中文字体") || reason.includes("字体注册失败")
                  ? `❌ 会话总结图片渲染不可用：${reason}`
                  : reason.includes("发送失败") || reason.includes("QQ 通道未就绪")
                    ? `❌ 会话总结图片发送失败：${reason}`
                    : `❌ 会话总结图片渲染失败：${reason}`;
              commandReply(route, unavailable);
            } finally {
              summaryBusy = false;
            }
          })();
          return true;
        }
        /**
         * 用户 m20822 定案：会话绑定与通知目标彻底解耦。
         * `/通知` 只改 bot.notify.targets；群里同样走 pendingGroupBinds 那张表
         * （加 intent 区分），绝不并行开第二张。
         */
        if (cmd.kind === "notify") {
          const targets = readNotifyTargetsRaw();
          const inList = targets.some((t) => t.kind === kind && t.id === id);
          // 查看：谁发都给只读状态；openid 只露首尾各 4 位（不长全量）。
          const mask = (openid: string): string =>
            openid.length > 8 ? `${openid.slice(0, 4)}…${openid.slice(-4)}` : openid;
          if (cmd.action === "list") {
            const list = targets.map((t) => `${t.kind === "group" ? "群" : "私聊"} ${mask(t.id)}`).join("、");
            // 用户 m23000：群里只读查看保持开放（openid 已脱敏），但要明确告诉
            // 群成员「改状态」必须走确认流程，避免把查看回执误当权限授权。
            const groupHint = group ? "（群内修改请用 /通知 开/关，需主人确认）" : "";
            commandReply(
              route,
              `📋 通知目标：${targets.length} 个（${list || "无"}）；当前聊天${inList ? "在内" : "不在内"}${groupHint}`,
            );
            return true;
          }
          // 私聊只有主人能写；别人的私聊目标根本不可能存在。
          if (!group && !isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          if (group) {
            const ownerId = ownerOpenId();
            if (ownerId === "") {
              commandReply(route, "⚠️ 主人未绑定，无法发起通知目标确认（请先在私聊发 /绑定 <凭证> 认主）");
              return true;
            }
            const prev = pendingGroupBinds.get(id);
            if (prev) clearTimeout(prev.timer);
            const intent = cmd.action === "on" ? "notifyOn" : "notifyOff";
            const entry: PendingGroupBind = {
              intent,
              sessionId: "",
              actorId,
              expiresAt: Date.now() + GROUP_BIND_CONFIRM_TTL_MS,
              createdAt: Date.now(),
              groupMsgId: frame.messageId,
              timer: setTimeout(() => {
                const cur = pendingGroupBinds.get(id);
                if (cur !== entry) return;
                pendingGroupBinds.delete(id);
                commandReply({ kind: "group", id }, "⏰ 确认超时，通知目标请求已失效，请重新发送 /通知");
              }, GROUP_BIND_CONFIRM_TTL_MS),
            };
            entry.timer.unref?.();
            pendingGroupBinds.set(id, entry);
            sendGroupConfirm(
              route,
              ownerId,
              buildGroupNotifyConfirmText(id, cmd.action),
              "⏳ 已向主人发送确认请求（5 分钟内有效）",
            );
            return true;
          }
          if (cmd.action === "on" && !inList) targets.push({ kind, id });
          if (cmd.action === "off") {
            const next = targets.filter((t) => !(t.kind === kind && t.id === id));
            if (next.length === targets.length) {
              commandReply(route, "⚠️ 当前聊天不在通知目标里");
              return true;
            }
            targets.length = 0;
            targets.push(...next);
          }
          const before = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          writeNotifyTargets(targets);
          const after = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          if (before === after && after !== renderNotifyTargets(targets)) {
            ctx.logger?.warn?.("[as-one] /通知 写通知目标失败：写库未生效");
            commandReply(route, "❌ 通知目标写库失败，请查看日志");
            return true;
          }
          commandReply(route, `✅ 已${cmd.action === "on" ? "登记" : "移除"}当前聊天通知目标`);
          return true;
        }
        // batch5 §A1（用户 2026-12-01 晚间定案）：群里 `/绑定` 不再校验发指令者是不是
        // 主人（member_openid 与私聊 user_openid 不同源，无法判断），改为向主人私聊
        // 推确认请求；主人回复非拒绝词才写入。已绑定的群拒绝再绑。
        if (group && cmd.kind === "bind") {
          // m20822：只有真要换绑才拦；不带参的 /绑定 现在是纯会话提示，不写目标。
          if (cmd.sessionRef !== "" && parseBindingsSafe().some((b) => b.route === routeKey)) {
            commandReply(route, "⛔ 该群已绑定会话，如需更换请先在 DSH 设置页解绑，或用 /通知 管理通知目标");
            return true;
          }
          if (cmd.sessionRef !== "") {
            const ownerId = ownerOpenId();
            if (ownerId === "") {
              commandReply(route, "⚠️ 主人未绑定，无法发起群绑定确认（请先在私聊发 /绑定 <凭证> 认主）");
              return true;
            }
            if (!exactSessionId(cmd.sessionRef)) {
              commandReply(route, "⚠️ 未找到该完整 session id");
              return true;
            }
            // 同群重复发起：旧请求作废（清定时器），只留最新一条。
            const prev = pendingGroupBinds.get(id);
            if (prev) clearTimeout(prev.timer);
            const entry: PendingGroupBind = {
              intent: "session",
              sessionId: cmd.sessionRef,
              actorId,
              expiresAt: Date.now() + GROUP_BIND_CONFIRM_TTL_MS,
              createdAt: Date.now(),
              groupMsgId: frame.messageId,
              timer: setTimeout(() => {
                // 超时才回执（§A1.4）；已被确认/拒绝的请求不会走到这里。
                const cur = pendingGroupBinds.get(id);
                if (cur !== entry) return;
                pendingGroupBinds.delete(id);
                commandReply(
                  { kind: "group", id },
                  "⏰ 确认超时，绑定请求已失效，请重新发送 /绑定 <完整 session id>",
                );
              }, GROUP_BIND_CONFIRM_TTL_MS),
            };
            entry.timer.unref?.();
            pendingGroupBinds.set(id, entry);
            // 主动推送（replyTo "none"）：确认请求不是对某条消息的回复，不能挂 msg_id。
            sendGroupConfirm(
              route,
              ownerId,
              buildGroupBindConfirmText(id, cmd.sessionRef),
              "⏳ 已向主人发送确认请求（5 分钟内有效）",
            );
            return true;
          }
          // 不带 session id 的群 `/绑定`：m20822 后只提示用完整 session id，绝不写通知目标。
        }
        const owner = ownerOpenId();
        // 本次是否刚完成首次认主：若认主参数就是凭证 key，不能把它当 session id 绑定。
        let justClaimed = false;
        if (owner === "") {
          // 安全加固（用户 2026-12-01 12:50 定案 ask A）：首次认主必须私聊发
          // `/绑定 <one_api_key>`，key 来自 env 且不含 key 的明文回执/日志。
          // 群里的 member_openid 与私聊 user_openid 不同源，仍只允许私聊认主。
          if (group) {
            commandReply(route, "⚠️ 请先在私聊里发 /绑定 <凭证> 认主（群里的成员标识与私聊 openid 不同源）");
            return true;
          }
          if (readNotifyTargetsRaw().length > 0) {
            // 主人没登记但已有通知目标：不悄悄换主人，按「仅主人可操作」处理。
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          if (cmd.kind !== "bind" || !isBindingCredentialValid(cmd.sessionRef, process.env)) {
            if (String(process.env.one_api_key ?? "").trim() === "") {
              ctx.logger?.warn?.("[as-one] 首次绑定被拒：one_api_key 未配置");
            }
            commandReply(route, "⛔ 凭证无效");
            return true;
          }
          writeSetting(OWNER_OPENID_SETTING_KEY, actorId);
          justClaimed = true;
          // 用户 m20798 认可的默认：认主这一次顺带登记主人私聊为通知目标。
          // 这是**唯一**一次 /绑定 写 targets，其余 /绑定 一律不碰（m20822 解耦）。
          const claimTargets = readNotifyTargetsRaw();
          if (!claimTargets.some((t) => t.kind === "private" && t.id === actorId)) {
            claimTargets.push({ kind: "private", id: actorId });
            writeNotifyTargets(claimTargets);
          }
        } else if (!isOwner(actorId)) {
          commandReply(route, "⛔ 仅主人可操作");
          return true;
        }
        // 用户 m20822 定案：/绑定 只管会话。首次认主的 target 写入已在上面完成；
        // 这里绝不再写 bot.notify.targets（通知目标归 /通知 管）。
        if (justClaimed) {
          // 首次认主指令里的参数是凭证，不是会话 id —— 不尝试绑定会话。
          commandReply(route, "✅ 已认主并登记私聊通知目标，请用 /绑定 <完整 session id> 绑定会话");
          return true;
        }
        if (cmd.sessionRef === "") {
          commandReply(route, "⚠️ 请发 /绑定 <完整 session id>；通知目标请用 /通知 管理");
          return true;
        }
        // 带参只接受精确完整 session id（标题/前缀一律拒），避免误绑到别的会话。
        if (!exactSessionId(cmd.sessionRef)) {
          commandReply(route, "⚠️ 未找到该完整 session id");
          return true;
        }
        // batch5 §E2：默认模式按场景定（主人私聊 → 超级助理；他人/群 → 助理）。
        const defaultMode: BotBindMode = group
          ? "group-assistant"
          : isOwner(actorId)
            ? "personal-assistant"
            : "group-assistant";
        writeBindings(routeKey, cmd.sessionRef, defaultMode);
        commandReply(route, `✅ 已绑定会话：${sessionLabelOf(cmd.sessionRef)}（消息会直接转发到该会话）`);
        return true;
      };
      /** 已发出的消息 id → 发出时刻（撤回限 2 分钟，超过就不再尝试）。 */
      const sentAt = new Map<string, number>();
      /** 撤回窗口（官方 2 分钟；留 5 秒余量避免边界失败）。 */
      const RECALL_WINDOW_MS = 115_000;
      const rememberSent = (messageId: string): void => {
        sentAt.set(messageId, Date.now());
        // 顺手清掉已过撤回窗口的记账，防止无限增长。
        const cutoff = Date.now() - RECALL_WINDOW_MS;
        for (const [id, at] of sentAt) if (at < cutoff) sentAt.delete(id);
      };
      /** Markdown 开关（bot.channel.qqbot.markdown，缺省 1；'0' 关闭）。 */
      const markdownEnabled = (): boolean => {
        try {
          return parseEnabledFlag(core.runtime.db.botSetting.get("bot.channel.qqbot.markdown")?.v, true);
        } catch {
          return true;
        }
      };

      /**
       * 本地字节 → 富媒体：走官方二进制直传（上限 5MB，见
       * bot-qqbot-protocol.ts 的 QQBOT_BINARY_UPLOAD_LIMIT）。
       *
       * 用户 2026-12-01 定案：**>5MB 的分片上传暂不做** —— 超限如实报错、
       * 不静默截断也不假装成功。后续要支持大文件时按官方四步补：
       * upload_prepare（拿 upload_id + 各分片预签名 URL）→ 逐片 PUT →
       * upload_part_finish → 带 upload_id 调 /files 合并拿 file_info。
       */
      const sendMediaFromBytes = async (
        target: BotTarget,
        kind: QqbotMediaKind,
        bytes: Uint8Array,
        fileName?: string,
      ): Promise<{ messageId?: string }> => {
        if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
          warnOfflineOnce();
          return {};
        }
        if (bytes.byteLength > QQBOT_BINARY_UPLOAD_LIMIT) {
          throw new Error(
            `QQ 官方机器人：二进制直传上限 5MB，当前 ${(bytes.byteLength / 1024 / 1024).toFixed(1)}MB（大文件需走分片上传，本实现未接）`,
          );
        }
        const token = await ensureAccessToken();
        const auth = {
          Authorization: `QQBot ${token}`,
          "X-Union-Appid": credential.appId,
          "Content-Type": "application/json",
        };
        const name = fileName ?? (kind === "image" ? "image.png" : "file.bin");
        const base64 = Buffer.from(bytes).toString("base64");
        const uploaded = await fetchJson(uploadMediaUrl(target), {
          method: "POST",
          headers: auth,
          body: JSON.stringify(uploadMediaByBinaryBody(name, QQBOT_FILE_TYPE[kind], base64)),
        });
        const { fileInfo } = parseUploadResponse(uploaded);
        const resp = await fetchJson(sendUrl(target), {
          method: "POST",
          headers: auth,
          body: JSON.stringify(sendMediaBody(fileInfo)),
        });
        parseSendResponse(resp);
        const messageId = parseSentMessageId(resp);
        if (messageId !== undefined) rememberSent(messageId);
        return messageId !== undefined ? { messageId } : {};
      };

      const warnOfflineOnce = () => {
        if (warnedOffline) return;
        warnedOffline = true;
        ctx.logger?.warn?.("[as-one] QQ 官方机器人通道未就绪；消息已丢弃");
      };

      /** 取 access_token（缓存 + 提前刷新）；失败抛错（调用方决定是否 warn）。 */
      const ensureAccessToken = async (): Promise<string> => {
        const now = Date.now();
        if (accessToken !== null && now < accessTokenExpiryMs) return accessToken;
        const resp = await fetchJson(QQBOT_ACCESS_TOKEN_URL, {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ appId: credential.appId, clientSecret: credential.secret }),
        });
        const parsed = parseAccessTokenResponse(resp);
        accessToken = parsed.accessToken;
        // 提前 5 分钟过期，避免边界上用到刚失效的 token。
        accessTokenExpiryMs = now + Math.max(60, parsed.expiresInSec - 300) * 1000;
        return accessToken;
      };

      // bot_identity 昵称缓存 store（用户 2026-12-02 23:24 定案：界面所有 openid
      // 位置显示昵称，拿不到回落「好友 8069C8」/「群 B07027」）。官方接口 10 QPS 且
      // 要 token——串行/单飞/限速由 store 自己管；这里只注入 fetch 与 token。
      const identityStore = new IdentityStore({
        db: { botIdentity: core.runtime.db.botIdentity },
        fetchInfo: async (kind, openid, token) => {
          const path = kind === "group" ? "groups" : "users";
          const body = await fetchJson(`${QQBOT_API_BASE}/v2/${path}/${encodeURIComponent(openid)}/info`, {
            method: "GET",
            headers: { Authorization: `QQBot ${token}` },
          });
          if (body && typeof body === "object" && "err_code" in body) {
            const err = body as { err_code: number; err_message?: string };
            // 40184001：对方不是机器人好友（私聊场景）——永久标记，不再自动重试。
            if (err.err_code === 40184001) throw new IdentityNoFriendError(err.err_message ?? "对方不是机器人好友");
            throw new Error(`QQ 官方机器人：${path} 信息接口错误 ${err.err_code} ${err.err_message ?? ""}`.trim());
          }
          const info = (body ?? {}) as {
            username?: string;
            avatar?: string;
            allow_proactive_msg?: number;
            group_name?: string;
          };
          return {
            nickname:
              kind === "group"
                ? (info.group_name?.trim() || null)
                : (info.username?.trim() || null),
            avatar: typeof info.avatar === "string" && info.avatar ? info.avatar : null,
            allowProactiveMsg:
              typeof info.allow_proactive_msg === "number" ? info.allow_proactive_msg : null,
          };
        },
        tokenProvider: ensureAccessToken,
        logger: ctx.logger,
      });

      const stopHeartbeat = () => {
        if (heartbeatTimer !== null) {
          clearInterval(heartbeatTimer);
          heartbeatTimer = null;
        }
      };

      const startHeartbeat = () => {
        stopHeartbeat();
        heartbeatTimer = setInterval(() => {
          if (!socket || socket.readyState !== SOCKET_OPEN) return;
          try {
            socket.send(JSON.stringify(buildHeartbeat(lastSeq)));
          } catch {
            /* 发送失败由 close/重连兜底 */
          }
        }, heartbeatMs);
        heartbeatTimer.unref?.();
      };

      /** 发 Identify（需要先换 access_token；失败 warn 一次并断开等重连）。 */
      const sendIdentify = async () => {
        if (!socket || socket.readyState !== SOCKET_OPEN) return;
        try {
          const token = await ensureAccessToken();
          socket.send(JSON.stringify(buildIdentify(token)));
        } catch (err) {
          ctx.logger?.warn?.(
            `[as-one] QQ 官方机器人鉴权失败：${err instanceof Error ? err.message : String(err)}`,
          );
          try {
            socket?.close();
          } catch {}
        }
      };

      /** 记一条「见过」的目标（LRU：重复出现刷新到队尾；超限淘汰最旧）。 */
      const recordSeen = (frame: AsOneBotFrame) => {
        const key = `${frame.messageType}:${frame.targetId}`;
        if (seen.has(key)) seen.delete(key);
        seen.set(key, { kind: frame.messageType });
        while (seen.size > MAX_SEEN_TARGETS) {
          const oldest = seen.keys().next().value;
          if (oldest === undefined) break;
          seen.delete(oldest);
        }
        // 用户 2026-12-01 定案 batch3 §A.2：群帧到达即自动登记 group_openid，
        // 供 listGroupMembers 解析（不再需要用户手填映射表）。
        if (frame.messageType === "group") touchGroupCache(frame.targetId);
      };

      const onOpen = () => {
        reconnectBackoff = RECONNECT_BASE_MS;
        warnedOffline = false;
        ctx.logger?.info?.("[as-one] QQ 官方机器人网关已连接，等待 Hello");
      };

      const onMessage = async (event: unknown) => {
        const data = (event as MessageEventLike)?.data;
        if (typeof data !== "string") return;
        let parsed: unknown;
        try {
          parsed = JSON.parse(data);
        } catch {
          return; // 非 JSON 帧忽略
        }
        if (!parsed || typeof parsed !== "object") return;
        const obj = parsed as Record<string, unknown>;
        if (typeof obj.s === "number") lastSeq = obj.s;

        const op = obj.op;
        if (op === 10) {
          // Hello：拿心跳间隔（毫秒），随后立即 Identify。
          const d = obj.d !== null && typeof obj.d === "object" ? (obj.d as Record<string, unknown>) : null;
          const interval = Number(d?.heartbeat_interval);
          heartbeatMs = Number.isFinite(interval) && interval > 0 ? interval : QQBOT_DEFAULT_HEARTBEAT_MS;
          void sendIdentify();
          return;
        }
        if (op === 11) return; // 心跳 ACK
        if (op === 7) {
          // 服务端要求重连：断开走退避重连。
          ctx.logger?.info?.("[as-one] QQ 官方机器人网关要求重连（op=7）");
          try {
            socket?.close();
          } catch {}
          return;
        }
        if (op === 9) {
          // Invalid Session：鉴权参数有误（appId/secret/intents）。
          ready = false;
          ctx.logger?.warn?.("[as-one] QQ 官方机器人鉴权被拒（invalid session），请核对 appId/secret/intents");
          try {
            socket?.close();
          } catch {}
          return;
        }
        if (op === 0 && obj.t === "READY") {
          const d = obj.d !== null && typeof obj.d === "object" ? (obj.d as Record<string, unknown>) : null;
          const user = d?.user !== null && typeof d?.user === "object" ? (d!.user as Record<string, unknown>) : null;
          botId = user && (typeof user.id === "string" || typeof user.id === "number") ? String(user.id) : botId;
          ready = true;
          warnedOffline = false;
          startHeartbeat();
          ctx.logger?.info?.(`[as-one] QQ 官方机器人已就绪 bot=${botId ?? "?"}`);
          return;
        }
        // 其余 op=0 事件：消息就 emit，非消息（GUILD_* 等）忽略。
        const frame = parseGatewayEvent(obj, { logger: ctx.logger });
        if (frame) {
          // task-84：每个入站帧一条脱敏诊断日志——只留 openid 尾 6 位与正文前 40 字，
          // 不写全量 openid、不写引用正文全文；用户报「发了没反应」时据此一眼定位。
          // 放在 enrichFrameImages 之前：即使图片富化异步失败，也能留下这一帧的痕迹。
          const inboundCommand = parseBindingCommand(String(frame.text ?? ""));
          ctx.logger?.info?.(
            `[as-one] 入站 messageType=${frame.messageType} targetId尾6=${frame.targetId.slice(-6)} ` +
              `atBot=${frame.atBot} text="${String(frame.text ?? "").slice(0, 40)}" 解析=${inboundCommand.kind}`,
          );
          recordSeen(frame);
          // 被动回复（replyTo）：emit 前记录入站 msg_id（TTL 60 分钟，Map 上限 200）。
          // 必须在任何 await 之前同步执行——onMessage 是 async，下游（LLM/回执）可能在
          // enrichFrameImages 的微任务间隙里先发消息，此时入站 id 尚未记录会退回主动。
          if (frame.messageId !== undefined) {
            recordInboundMessageId(frame.messageType, frame.targetId, frame.messageId);
            // bot_identity（用户 2026-12-02 23:24 定案）：异步登记昵称/群名，
            // fire-and-forget 不阻塞 emit；store 内部跳过 ok 新鲜/no_friend/未到重试窗。
            // private 的 targetId 即 user openid，group 的 targetId 即 group openid。
            identityStore.registerInbound(frame.messageType, frame.targetId);
          }
          // task-56 B 方案：图片附件下载落盘 + 正文补 [图片: 路径]（fail-open，不阻断）。
          // 留存策略从 bot_setting 读（用户 2026-12-02 定案），只在有下载成功后清理一次。
          await enrichFrameImages(frame, { keep: mediaKeep(), logger: ctx.logger });
          // batch5 §A1：主人私聊回复 → 确认/拒绝群绑定请求（先于普通指令判断）。
          try {
            if (handleGroupBindConfirmation(frame)) return;
            if (handleBindingCommand(frame)) return; // 指令命中：只回执，不进 LLM（用户 2026-12-01 定案 D）
          } catch (err) {
            // task-84 纪律：绝不静默失败——任何同步异常都要在群里自证 + 记日志。
            const reason = err instanceof Error ? err.message : String(err);
            ctx.logger?.warn?.("[as-one] 指令处理失败:", reason);
            commandReply(
              { kind: frame.messageType, id: String(frame.targetId ?? "") },
              `❌ 指令处理失败：${reason.slice(0, 120)}`,
            );
            return;
          }
          // 群绑定私聊回执挂的是**发起请求那条群消息**的 msg_id（handleGroupBindConfirmation 内）。
          emitter.emit("asOne:bot-message", frame);
          return;
        }
        // 能力拓展（用户 2026-12-01 定案）：按钮交互 INTERACTION_CREATE → 单独事件，
        // 与消息事件分开，避免下游把交互当用户发言。
        const interaction = parseInteractionEvent(obj);
        if (interaction) emitter.emit("asOne:bot-interaction", interaction);
      };

      const onClose = () => {
        socket = null;
        ready = false;
        stopHeartbeat();
        if (disposed) return;
        warnOfflineOnce();
        const delay = reconnectBackoff;
        reconnectBackoff = Math.min(reconnectBackoff * 2, RECONNECT_MAX_MS);
        reconnectTimer = setTimeout(connect, delay);
      };

      const onError = () => {
        // 错误事件不 throw 出 effect；关闭时由 onClose 统一重连。
        warnOfflineOnce();
      };

      const connect = () => {
        if (disposed) return;
        reconnectTimer = null;
        const ws = new MiniWebSocket(QQBOT_GATEWAY_URL);
        socket = ws;
        ws.on("open", onOpen);
        ws.on("message", (m) => {
          void onMessage({ data: (m as { data: string }).data });
        });
        ws.on("close", onClose);
        ws.on("error", onError);
      };

      channel = {
        async send(target: BotTarget, text: string, opts?: BotSendOptions): Promise<void> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return; // 未就绪：warn 一次后 resolve，不 throw
          }
          // 被动回复（replyTo）：按 route 查最近入站 msg_id；发满 5 次自动回落主动。
          const reply = resolveReply(opts, inboundKeyOf(target.kind, target.id), ctx.logger);
          const token = await ensureAccessToken();
          const body = JSON.stringify(
            reply.msgId !== undefined
              ? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq }
              : sendBody(text),
          );
          const resp = await fetchJson(sendUrl(target), {
            method: "POST",
            headers: {
              Authorization: `QQBot ${token}`,
              "X-Union-Appid": credential.appId,
              "Content-Type": "application/json",
            },
            body,
          });
          parseSendResponse(resp);
        },
        status(): { connected: boolean; qq: string | null } {
          return { connected: ready && !!socket && socket.readyState === SOCKET_OPEN, qq: botId };
        },
        async recentHistory(): Promise<AsOneHistoryMessage[]> {
          throw new Error("QQ 官方机器人不支持历史消息拉取");
        },
        async listBotTargets(): Promise<BotTargetsResult> {
          const friends: BotTargetFriend[] = [];
          const groups: BotTargetGroup[] = [];
          for (const [key, meta] of seen) {
            const id = key.slice(key.indexOf(":") + 1);
            if (meta.kind === "group") {
              groups.push({ id, name: id, remark: "", groupName: id });
            } else {
              friends.push({ id, name: id, remark: "", nickname: id });
            }
          }
          return {
            friends,
            groups,
            connected: ready && !!socket && socket.readyState === SOCKET_OPEN,
            qq: botId,
          };
        },

        // ---- 能力拓展（用户 2026-12-01 定案，docs/qqbot-capabilities-impl-task.md）----

        /**
         * 群成员列表（官方 `GET /v2/groups/{group_openid}/members`，每次最多 30 条，
         * `next_cursor` 空串=末页）。本接口是**白名单能力**（无权限回 11253），
         * 失败/无权限一律返回 null 并 warn 一次，不抛（下游降级为只发汇总）。
         *
         * groupId 可以是自动登记表里的 group_openid，或本身已是 openid 形态（直传）；
         * 纯数字群号且未登记 → null + warn（提示等该群 @ 一次机器人，**不猜**）。
         * 用户 2026-12-01 定案 batch3 §A：映射改自动维护，不再读人工 JSON。
         */
        async listGroupMembers(groupId: string): Promise<Array<{ id: string; name?: string }> | null> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return null;
          }
          const openId = resolveGroupOpenId(groupId, groupCache);
          if (openId === null) {
            if (!groupMapWarned) {
              groupMapWarned = true;
              ctx.logger?.warn?.(
                `[as-one] QQ 官方机器人：群 ${groupId} 尚未登记 group_openid，无法取成员 —— ` +
                  "等该群 @ 机器人一次即可自动登记（无需手工配置）",
              );
            }
            return null;
          }
          // 解析成功即刷新活跃时间（也覆盖「直传 openid」的情形，等于顺手登记）。
          touchGroupCache(openId);
          try {
            const token = await ensureAccessToken();
            const out: Array<{ id: string; name?: string }> = [];
            let cursor = "";
            // 最多翻 20 页（600 人）防失控；官方单页上限 30。
            for (let page = 0; page < 20; page += 1) {
              const resp = await fetchJson(groupMembersUrl(openId, cursor), {
                method: "GET",
                headers: { Authorization: `QQBot ${token}`, "X-Union-Appid": credential.appId },
              });
              // 错误帧（如 11253 无接口权限）会在 body 里带 errcode；先按错误处理，
              // 否则空 members 会被误当成「群里没人」。
              parseSendResponse(resp);
              const parsed = parseGroupMembersResponse(resp);
              for (const m of parsed.members) {
                out.push(m.name !== undefined ? { id: m.id, name: m.name } : { id: m.id });
              }
              if (parsed.nextCursor === "") break;
              cursor = parsed.nextCursor;
            }
            return out;
          } catch (err) {
            if (!membersWarned) {
              membersWarned = true;
              ctx.logger?.warn?.(
                `[as-one] QQ 官方机器人群成员列表不可用（通常是无 11253 白名单权限）：${
                  err instanceof Error ? err.message : String(err)
                }`,
              );
            }
            return null;
          }
        },

        /**
         * Markdown 回复（官方 msg_type=2，`markdown.content`）。
         * 2026/04/23 起单聊/群聊自定义 Markdown 全量开放，但仍可能受机器人权限影响，
         * 失败自动降级为纯文本重发（用户 2026-12-01 定案）。
         */
        async sendMarkdown(target: BotTarget, text: string): Promise<{ messageId?: string }> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return {};
          }
          if (!markdownEnabled()) {
            await channel!.send(target, text);
            return {};
          }
          const token = await ensureAccessToken();
          try {
            const resp = await fetchJson(sendUrl(target), {
              method: "POST",
              headers: {
                Authorization: `QQBot ${token}`,
                "X-Union-Appid": credential.appId,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(sendMarkdownBody(text)),
            });
            parseSendResponse(resp);
            const messageId = parseSentMessageId(resp);
            if (messageId !== undefined) rememberSent(messageId);
            return messageId !== undefined ? { messageId } : {};
          } catch (err) {
            // 降级：Markdown 权限受限/格式被拒 → 纯文本重发（不重复 warn）。
            ctx.logger?.warn?.(
              `[as-one] QQ 官方机器人 Markdown 发送失败，降级纯文本：${
                err instanceof Error ? err.message : String(err)
              }`,
            );
            await channel!.send(target, text);
            return {};
          }
        },

        /**
         * 带内联键盘按钮的消息（用户 2026-12-01 定案 §4）：msg_type=0 + content + keyboard，
         * 或 markdown 开启时挂 msg_type=2（官方 keyboard 结构见 buildKeyboard）。
         * 与 sendMarkdown 不同：这里**失败不降级**（按钮语义降级就丢了），如实抛给调用方。
         */
        async sendWithButtons(
          target: BotTarget,
          text: string,
          buttons: Array<{ id: string; label: string; data: string; style?: 0 | 1 }>,
        ): Promise<{ messageId?: string }> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return {};
          }
          if (buttons.length === 0) throw new Error("QQ 官方机器人：sendWithButtons 至少需要一个按钮");
          const token = await ensureAccessToken();
          const body = sendWithButtonsBody(text, buttons, { markdown: markdownEnabled() });
          const resp = await fetchJson(sendUrl(target), {
            method: "POST",
            headers: {
              Authorization: `QQBot ${token}`,
              "X-Union-Appid": credential.appId,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(body),
          });
          parseSendResponse(resp);
          const messageId = parseSentMessageId(resp);
          if (messageId !== undefined) rememberSent(messageId);
          return messageId !== undefined ? { messageId } : {};
        },

        /**
         * 图文卡片（用户 2026-12-01 定案 §5）：msg_type=8 + `card`（image_text）。
         * 失败如实抛错（卡片没有纯文本等价物，不假装成功）。
         */
        async sendCard(
          target: BotTarget,
          card: { title: string; content: string; image?: string; link?: string; subtitle?: string },
        ): Promise<{ messageId?: string }> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return {};
          }
          const token = await ensureAccessToken();
          const resp = await fetchJson(sendUrl(target), {
            method: "POST",
            headers: {
              Authorization: `QQBot ${token}`,
              "X-Union-Appid": credential.appId,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(sendCardBody(card)),
          });
          parseSendResponse(resp);
          const messageId = parseSentMessageId(resp);
          if (messageId !== undefined) rememberSent(messageId);
          return messageId !== undefined ? { messageId } : {};
        },

        /**
         * 发图片：先 `POST /v2/{users|groups}/{openid}/files`（二进制直传）
         * 拿 file_info，再 msg_type=7 发送。
         * 用户 2026-12-01 定案：>5MB 的分片上传暂不做，超限如实抛错（见 sendMediaFromBytes）。
         */
        async sendImage(target: BotTarget, png: Uint8Array): Promise<{ messageId?: string }> {
          return sendMediaFromBytes(target, "image", png);
        },
        async sendFile(target: BotTarget, name: string, bytes: Uint8Array): Promise<{ messageId?: string }> {
          return sendMediaFromBytes(target, "file", bytes, name);
        },
        /** 撤回（官方限 2 分钟内；超时上游报错，这里如实抛）。 */
        async recall(target: BotTarget, messageId: string): Promise<void> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return;
          }
          const token = await ensureAccessToken();
          const resp = await fetchJson(recallUrl(target, messageId), {
            method: "DELETE",
            headers: { Authorization: `QQBot ${token}`, "X-Union-Appid": credential.appId },
          });
          parseSendResponse(resp);
          sentAt.delete(messageId);
        },

        /**
         * 强制回查昵称/群名（用户 2026-12-03 m18599 定案：chat 自动会话标题后台补昵称）。
         * 忽略 TTL 与 no_friend 闸；拿不到返回 null（不抛，调用方保持降级标题）。
         */
        async resolveBotIdentity(
          kind: "private" | "group",
          openid: string,
        ): Promise<{ nickname: string | null } | null> {
          if (!ready) return null;
          return identityStore.resolveOnce(kind, openid);
        },

        /**
         * 同步 QQ 官方指令面板（task-71 B 项）。纯逻辑在 bot-command-panel.ts。
         * 永不抛：拿不到 token / 接口失败都折成每块 status=failed 返回。
         * 开关在 bot_setting 的 bot.commandpanel.enabled（缺省开启）；关掉直接返回空数组。
         */
        async syncCommandPanels(): Promise<CommandPanelSyncResult[]> {
          if (!botConfig.isCommandPanelEnabled()) return [];
          let token = "";
          try {
            token = await ensureAccessToken();
          } catch (err) {
            const reason = `取 access_token 失败：${err instanceof Error ? err.message : String(err)}`;
            ctx.logger?.warn?.(`[as-one] QQ 指令面板同步跳过（${reason}）`);
            return QQBOT_PANEL_SCOPES.map((scope) => ({ scope, status: "failed" as const, items: 0, error: reason }));
          }
          const results = await ensureCommandPanels({
            token,
            bindings: panelBindings(),
            titleOf: (id) => sessionTitleOf(id, process.env).trim(),
            fingerprint: bindingsFingerprint(),
            fetchJson,
          });
          const failed = results.filter((r) => r.status === "failed");
          if (failed.length > 0) {
            ctx.logger?.warn?.(
              `[as-one] QQ 指令面板同步部分失败：${failed.map((r) => `${r.scope} ${r.error ?? ""}`).join("；")}`,
            );
          }
          return results;
        },
      };

      // 构造完成：同步 provide 真服务（下游 inject 行拿到真对象，测试也补丁真对象）。
      ctx.provide("asOneBotChannel", channel);
      ctx.provide("asOneBotConfig", botConfig);
      const runtime = (core as unknown as {
        runtime?: {
          botChannel?: unknown;
          botIdentity?: {
            refresh(knownOpenids?: ReadonlyArray<{ kind: "private" | "group"; openid: string }>): Promise<{ ok: boolean; refreshed: number; failed: number }>;
          };
        };
      }).runtime;
      if (runtime) {
        runtime.botChannel = channel;
        // bot_identity 刷新（用户 2026-12-02 23:24 定案）：面板「刷新昵称」强制回查
        // 已知 openid（含 no_friend 重试一次），忽略 TTL。通道行未加载时面板回退汇总。
        // 必须把 known 透传给 refreshAll——箭头函数漏接参数曾导致「已刷新 0 个」
        // （用户 2026-12-03 07:56 复测，lead 定位到本行），测试钉参数透传防复发。
        runtime.botIdentity = {
          refresh: (known) => identityStore.refreshAll(known),
        };
      }

      if (credential.appId === "" || credential.secret === "") {
        // 凭据缺失：warn 一次后不连（不抛、不空转重连风暴）。
        ctx.logger?.warn?.(
          "[as-one] QQ 官方机器人凭据未配置（bot.channel.qqbot.appId/secret），通道不连接",
        );
      } else {
        connect();
      }

      return () => {
        disposed = true;
        ready = false;
        stopHeartbeat();
        if (reconnectTimer !== null) clearTimeout(reconnectTimer);
        for (const [type, listener] of [
          ["open", onOpen],
          ["message", onMessage],
          ["close", onClose],
          ["error", onError],
        ] as const) {
          socket?.off(type, listener);
        }
        socket?.close();
        socket = null;
      };
      } catch (err) {
        // 初始化抛错（重载时 db 已 dispose 等）：provide 一个「未就绪」桩并 warn，
        // 绝不冒泡成未捕获异常（用户反馈的「重载后工具消失」根因之一）。
        if (channel === null) {
          ctx.provide("asOneBotChannel", {
            send: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            status: () => ({ connected: false, qq: null }),
            recentHistory: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            listBotTargets: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            listGroupMembers: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendImage: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendFile: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendMarkdown: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendWithButtons: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            sendCard: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            recall: () => Promise.reject(new Error("QQ 通道未就绪（初始化失败，请重启 DSH）")),
            resolveBotIdentity: () => Promise.resolve(null),
            syncCommandPanels: () => Promise.resolve([]),
          });
        }
        ctx.logger?.warn?.(
          `[as-one] bot channel init failed, channel stays not-ready (restart DSH to recover): ${(err as Error).message ?? String(err)}`,
        );
        return () => {};
      }
    },
    "as-one-bot-channel",
  );
}
