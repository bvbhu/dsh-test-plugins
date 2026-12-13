/**
 * bot-dsh 行 —— QQ 官方机器人（QQ 开放平台）通道 + 聊天投递 + 通知 + 人设兼容 + 回复桥接。
 *
 * 用户 2026-12-13 定案：「bot 只分 bot-mhy 和 bot-dsh」，走法③ —— 原
 * bot-channel / bot-chat / bot-notify / bot-persona 四行合并成这一行，并把
 * bot-session-tools 的桥接职责（setReplyChannel + session/event → onUserMessage）
 * 挪进来。⚠️ bot-dsh 必须**全局唯一实例**（每 apply 一条 QQ WS），绝不能
 * 同时出现在全局 patch 行和某个 preset 的 plugins 列表里。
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
 *   core-service.js，以及非行的实现模块 bot-ws-client.js / bot-qqbot-protocol.js /
 *   bot-relay.js（2026-12-08 用户截图：/追问 对空闲会话误报「没打开」——bot-relay
 *   是辅助模块不是「行」，本行 import 它的 ensureSessionAgent 复用 get→resume 口径，
 *   不违反 R1）/ bot-ack-recall.js（2026-12-08 用户截图：收到回执会话结束/回复
 *   送达即撤，bot-relay 与本行共享同一个撤回登记，均非「行」）。
 * - 合并后的 chat/notify/persona/桥接装配放进同文件末尾的局部函数，按
 *   channel → chat → notify → persona → session-tools 顺序执行（channel 必须先跑）。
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
import {
  ackRecallRouteKeysForTest,
  clearAckRecall,
  scheduleAckRecall,
  setAckRecallLogger,
} from "./bot-ack-recall.js";
import { clipPanelText } from "./bot-qqbot-protocol.js";
import { ensureSessionAgent } from "./bot-relay.js";
import {
  buildHeartbeat,
  buildIdentify,
  parseAccessTokenResponse,
  interactionAckBody,
  interactionAckUrl,
  parseAttachments,
  parseGatewayEvent,
  parseGroupMembersResponse,
  parseInteractionEvent,
  parseMessageIdx,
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
  AsOneBotPersonaService,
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
  handoffOnce,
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
  frameRoute,
  GROUP_BIND_CONFIRM_TTL_MS,
  isBindingCredentialValid,
  isGroupBindRefusal,
  NOTIFY_OPENIDS_SETTING_KEY,
  OWNER_OPENID_SETTING_KEY,
  parseBindingCommand,
  parseStoredNotifyTargets,
  renderNotifyTargets,
  splitSessionRef,
} from "./bot-notify-binding.js";
import { renderMarkdownPages, setMdFontPathsProvider } from "./md-image.js";
import {
  asOneHome,
  BINDINGS_ENV,
  bindingFor,
  bindingsFilePath,
  chatKeyOf,
  isSubagentSession,
  listAllSessions,
  loadBindings,
  parseBindings,
  searchSessions,
  sessionTitleOf,
  upsertBinding,
} from "./bot-bindings.js";
import type { BindingCommand } from "./bot-notify-binding.js";
// 「最近一条完成通知 → 会话」的共享记录（task-117 补充单，lead m06651）：
// 完成通知由 bot-notify 行发出，本行的 `/总结` 第 3 级回落要读它 ——
// 两行不能互相 import（arch.test R1），宿主事件里也没有通知类事件，
// 所以这份记录放在共享纯模块里：通知行写、本行读。
import { clearNoticeSessions, noticeSessionOf, rememberNoticeSession } from "./bot-notice-store.js";
// 2026-12-13 四行合一：chat / notify / persona / 回复桥接装配与进程内单例。
import { applyChatAssembly } from "./bot-dsh-chat.js";
import { applyNotifyAssembly } from "./bot-dsh-notify.js";
import { createBotPersona } from "./bot-dsh-persona.js";
import { onUserMessage, setReplyChannel } from "./bot-reply.js";

export const name = "as-one-bot-dsh";
export const inject = ["webServer", "asOneCore", "agents"];

/** 重连退避：首 delay 500ms，指数增长，上限 30s。 */
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30_000;
/** 发 API 调用（access_token / 发送消息）超时（ms）。 */
const SEND_TIMEOUT_MS = 10_000;
/**
 * 媒体上传 fetch 超时（ms）——与渲染超时分开配置(用户 2026-12-07 定案)。
 * 长图渲染实测 ~435ms(编码占 95%),渲染上限给宽松值;真正卡 10s 的是
 * base64 上传 QQ 的 fetch,单独一个常量,改一个不动另一个。
 */
const RENDER_TIMEOUT_MS = 30_000;
const UPLOAD_TIMEOUT_MS = 10_000;
/**
 * 上传失败降档重试一次的放宽超时(ms):首次超时后用更宽松的预算重试一次,
 * 仍超时才判「发送失败」(用户 2026-12-07 定案)。
 */
const UPLOAD_RETRY_TIMEOUT_MS = 20_000;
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
// 菜单/面板同步（task-102 G 项，用户 m25000 定案：用官方菜单取代指令面板）
//
// task-115（用户 m21111 定案）：**菜单写入已移除**，改由 QQ 开发后台手动维护；
// 这里只剩「删除早期注册的指令面板」一件事（`DELETE /v2/panels/{id}`）。
// 菜单是平台侧状态：失败只 warn，绝不影响消息收发与指令解析。
// ---------------------------------------------------------------------------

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

/** 超时错误识别（AbortSignal.timeout 的 DOMException named TimeoutError）。 */
function isTimeoutError(err: unknown): boolean {
  return err instanceof Error && (err as Error).name === "TimeoutError";
}

/**
 * 传输层可重试失败判定（用户 2026-12-09 定案）：`/总结` 图片报「渲染失败：
 * fetch failed」的根因 —— undici 传输层失败（休眠唤醒首个连接 / 瞬时
 * ECONNRESET / DNS 抖动）被 catch-all 误归「渲染失败」，且上传段只对
 * TimeoutError 重试，传输层失败直接上抛。
 *
 * 范围：TimeoutError；TypeError("fetch failed")；errno ∈
 * ECONNRESET/ECONNREFUSED/EPIPE/ENOTFOUND/EAI_AGAIN/ETIMEDOUT；
 * undici 错误码前缀 UND_ERR_（cause 或自身 code）。
 */
function isTransientNetworkError(err: unknown): boolean {
  if (!err || typeof err !== "object") return false;
  const e = err as Error & { code?: string; cause?: unknown };
  if (typeof e.name === "string" && e.name === "TimeoutError") return true;
  if (typeof e.name === "string" && e.name === "TypeError" && typeof e.message === "string" && e.message.includes("fetch failed")) return true;
  const codes = [e.code, (e.cause as { code?: string } | undefined)?.code];
  for (const code of codes) {
    if (typeof code !== "string") continue;
    if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(code)) return true;
    if (code.startsWith("UND_ERR_")) return true;
  }
  return false;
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

/** 会话日志文件名前缀（新布局：会话目录里的 `session.v4.jsonl.zstd`）。 */
const SESSION_LOG_PREFIX = "session.";

/**
 * 会话「最后活跃时间」索引：sessionId → 最后活跃时刻（ms）。
 *
 * 判据（用户 m27000 定案「`/list` 只列最近活跃的 20 个」，需要可靠的时间序）：
 * **两个来源取较新**，缺一不可：
 * 1. **会话真实日志** `~/.dsh/sessions/<工作区slug>/<sessionId>/session.v4.jsonl.zstd`
 *    的 mtime —— 对话文件最后一次写入 = 这个会话真的还在被用；
 * 2. **投影缓存** `~/.dsh/storages/session_projcache/sessions/<sessionId>.json`
 *    的 mtime —— DSH 清掉旧日志后只剩投影文件，它是「最后被动过」的痕迹。
 *
 * 为什么不能只看投影 mtime：DSH 批量刷新投影会把一批文件一起推到当下
 * （实测 2026-12-04 07:41:15/16 两个文件同刻），会把「其实早没用过」的会话顶上来。
 * 为什么不能只看日志 mtime：实测 587 个非子代理会话里只有 111 个还留着日志文件，
 * 只看日志会漏掉另外 476 个（它们会全部沉到末尾，顺序等于没排）。
 *
 * 会话 id 一律取**条目名原样**（与 projcache 的 `<id>.json` 文件名对齐）。
 * 兼容两种布局：新布局 `sessions/<slug>/<id>/session.v4.jsonl.zstd`（每个会话一个目录）、
 * 旧布局 `sessions/<slug>/session-<id>`（直接是文件）。
 */
export function sessionActivityIndex(env: NodeJS.ProcessEnv = process.env): Map<string, number> {
  const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
  const out = new Map<string, number>();
  const touch = (id: string, ms: number): void => {
    const prev = out.get(id);
    if (prev === undefined || ms > prev) out.set(id, ms);
  };
  try {
    const sessionsDir = join(home, "sessions");
    for (const slug of readdirSync(sessionsDir)) {
      const dir = join(sessionsDir, slug);
      let entries: string[] = [];
      try {
        entries = readdirSync(dir);
      } catch {
        continue;
      }
      for (const name of entries) {
        const path = join(dir, name);
        let isDir = false;
        try {
          isDir = statSync(path).isDirectory();
        } catch {
          continue;
        }
        if (!isDir) {
          // 旧布局：`sessions/<slug>/session-<id>` 直接是文件。
          touch(name, statMtimeMs(path));
          continue;
        }
        // 新布局：目录名就是 sessionId，里面是 `session.v4.jsonl.zstd` 等日志文件。
        let inner: string[] = [];
        try {
          inner = readdirSync(path);
        } catch {
          continue;
        }
        for (const file of inner) {
          if (!file.startsWith(SESSION_LOG_PREFIX)) continue;
          touch(name, statMtimeMs(join(path, file)));
        }
      }
    }
  } catch {
    // 没有 sessions 目录 → 只剩投影缓存可用。
  }
  try {
    const projDir = join(home, "storages", "session_projcache", "sessions");
    for (const name of readdirSync(projDir)) {
      if (!name.endsWith(".json")) continue;
      touch(name.slice(0, -".json".length), statMtimeMs(join(projDir, name)));
    }
  } catch {
    // 没有投影缓存 → 只剩日志可用。
  }
  return out;
}

/**
 * 会话运行状态（`/列表` 标「运行中」用，task-121）。
 *
 * 口径（用户 m26087 定案）：DSH `Agent.status === "running"` —— **整段 turn 都算运行中**，
 * 含等待审批 / 等待回答（dsh-agent-loop 的 `status` getter：phase 不是 idle/maintenance 即 running）。
 * 注意：**会话开着（agents.get 有返回）≠ 运行中**，必须看 status。
 *
 * 探测不到（会话没开着、agents 服务不可用、结构不认识）→ `"unknown"`，
 * **unknown 不加标记**（fail-open：宁可少标，不可错标）。
 */
export type SessionRunState = "running" | "idle" | "unknown";

/** 从 agents.get 的返回里挖出 status（兼容 handle 包装与裸实例两种形态）。 */
function agentStatusOf(entry: unknown): string | undefined {
  if (!entry || typeof entry !== "object") return undefined;
  const agent = "agent" in (entry as Record<string, unknown>)
    ? (entry as { agent?: unknown }).agent
    : entry;
  if (!agent || typeof agent !== "object") return undefined;
  const status = (agent as { status?: unknown }).status;
  return typeof status === "string" ? status : undefined;
}

/** 查一个会话当前是不是在跑（同步；任何异常都按 unknown 处理，绝不打断列表渲染）。 */
export function sessionRunStateOf(
  agents: { get?(id: string): unknown } | undefined,
  sessionId: string,
): SessionRunState {
  try {
    const status = agentStatusOf(agents?.get?.(sessionId));
    if (status === "running") return "running";
    if (status === "idle") return "idle";
    return "unknown";
  } catch {
    return "unknown";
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
 *
 * `referenceId` 非空时额外带官方引用块 `message_reference`：
 * QQ 官方 v2 支持出站引用（MessageReference.message_id = 被引用消息 id；
 * 用户消息取入站事件 `message_scene.ext` 的 `msg_idx`），且与被动回复
 * （msg_id + msg_seq）可以同时出现 → 「被动回复 + 引用块」是官方支持的组合。
 */
export function buildSendBody(
	text: string,
	reply: { msgId?: string; seq?: number },
	referenceId?: string,
): unknown {
	const ref = String(referenceId ?? "").trim();
	const reference = ref === "" ? undefined : { message_reference: { message_id: ref } };
	return reply.msgId !== undefined
		? { msg_type: 0, content: text, msg_id: reply.msgId, msg_seq: reply.seq, ...reference }
		: { ...sendBody(text), ...reference };
}

/**
 * QQ 聊天自动建会话用的 agentPreset（src/bot-chat-row.ts 的 BOT_AGENT_PRESET）。
 *
 * 为什么用它当判据：绑定表里**分不出**「bot-chat 自动建的聊天会话」和
 * 「用户人工绑的长任务会话」——两者都是 `{route, session, wakeWords, schedule}`。
 * 唯一现成的区分信号是会话自己的 agentPreset：自动聊天会话 = "bot"，
 * 人工/面板建的会话 = "standard"。
 */
const CHAT_AUTO_AGENT_PRESET = "bot";

/** 回执降级（取不到引用块）时引用的原文截断长度（用户 2026-12-07 定案：20~30 字）。 */
const ACK_QUOTE_MAX = 30;

/**
 * 读 DSH 会话投影缓存里的 `agentPreset`（判「这个会话是不是 QQ 聊天自动建的」）。
 *
 * 读不到（文件缺失/还没写/损坏）→ 返回空串，调用方按「非自动会话」处理：
 * 宁可多回一条回执，也不要把用户人工绑的长任务回执吞掉。
 */
export function sessionAgentPreset(sessionId: string, env: NodeJS.ProcessEnv = process.env): string {
	try {
		const home = String(env.DSH_HOME ?? "").trim() || join(homedir(), ".dsh");
		const file = join(home, "storages", "session_projcache", "sessions", `${sessionId}.json`);
		const raw = JSON.parse(readFileSync(file, "utf8")) as {
			record?: { rows?: { agentPreset?: { val?: unknown } } };
		};
		const val = raw.record?.rows?.agentPreset?.val;
		return typeof val === "string" ? val : "";
	} catch {
		return "";
	}
}

/**
 * 这个路由绑定的会话是不是「长任务会话」（人工绑的）——决定要不要回「收到」。
 *
 * 用户 2026-12-07 定案：聊天模式**不回**「收到」，只有绑定会话（长任务）才回。
 * 判据：
 * - 路由没有绑定行 → 聊天模式（bot-chat 会自动建会话）→ 不回；
 * - 绑定的会话是 bot-chat 自动建的聊天会话（agentPreset = "bot"）→ 不回；
 * - 其余（人工绑定的会话）→ 回。
 *
 * 返回绑定的 session id（空串 = 不回）。
 */
export function longTaskSessionOf(
	routeKey: string,
	env: NodeJS.ProcessEnv = process.env,
): string {
	let session = "";
	try {
		// 没有绑定文件 = 没有任何绑定：先判存在性，免得 loadBindings 现建一个文件。
		if (!existsSync(bindingsFilePath(env))) return "";
		session = String(bindingFor(loadBindings(env).bindings, routeKey)?.session ?? "").trim();
	} catch {
		return "";
	}
	if (session === "") return "";
	if (sessionAgentPreset(session, env) === CHAT_AUTO_AGENT_PRESET) return "";
	return session;
}

/**
 * 「收到」回执正文。
 *
 * 有引用块时正文就是「收到」，引用内容由 QQ 客户端渲染（官方引用块）；
 * 取不到引用目标时降级成「> 原文前缀 + 收到」，至少让用户知道回的是哪一条。
 */
export function ackTextOf(text: string, referenceId: string | undefined): string {
	if (String(referenceId ?? "").trim() !== "") return "收到";
	const raw = String(text ?? "").replace(/\s+/g, " ").trim();
	if (raw === "") return "收到";
	return `> ${raw.slice(0, ACK_QUOTE_MAX)}\n收到`;
}

/**
 * 取入站帧里的 `message_scene`（引用块目标 msg_idx 就在它的 ext 里）。
 *
 * QQ 网关事件形状是 `{op, t, s, d}`，`d.message_scene.ext` 带 `msg_idx`；
 * `frame.raw` 就是整个 payload（见 bot-qqbot-protocol.ts 的 parseGatewayEvent）。
 */
export function messageSceneOf(frame: AsOneBotFrame): unknown {
	const raw = frame.raw as { d?: { message_scene?: unknown } } | undefined;
	return raw?.d?.message_scene;
}

/** 清理被动回复状态（测试用）。 */
export function resetReplyStateForTest(): void {
	lastInbound.clear();
	replySeqs.clear();
	replyLimitWarned.clear();
	clearNoticeSessions();
}

/**
 * 每个 route「最近一条会话完成通知」对应的会话 id（task-115，用户 m21119 定案）。
 *
 * 语义：`/总结` 既没带 session id、也没引用某条通知时，回落到**最近一条完成通知对应的
 * 会话**（= 最新完成的会话）。
 *
 * 为什么存 **session id** 而不是通知里的标题：标题要靠 `searchSessions` 反查，同名/改过
 * 标题都会落空；通知生产者（bot-notify 行）本来就握着 sessionId，直接带过来没有歧义。
 *
 * 为什么要按 route 记：两个通知目标（两个 QQ）各自最后看到的完成通知可能不同，
 * 跨 route 共用一份会让 A 的 `/总结` 总结到 B 刚完成的会话。
 *
 * 已知限制（用户 m21119 已确认可接受）：**纯内存、不持久化** —— DSH 重启后第一条
 * `/总结` 若既不带 id 也没引用，会回「请引用通知或指定 id」；为此引入第二真源不值当。
 *
 * 记录本体放在共享纯模块 `src/bot-notice-store.ts`（task-117 补充单，lead m06651）：
 * 生产者是 **bot-notify 行**（完成通知发出时写入），本行是读者 —— 行间零互 import
 * （arch.test R1），宿主事件里也没有通知类事件可走。旧实现把 Map 放在本行里，
 * 通知行够不着 → `/总结` 第 3 级永远是死代码。
 */
function rememberLastNotice(routeKey: string, sessionId: string): void {
	rememberNoticeSession(routeKey, sessionId);
}

/** 该 route 最近一条完成通知对应的会话 id；没有返回空串。 */
function lastNoticeOf(routeKey: string): string {
	return noticeSessionOf(routeKey);
}

/**
 * 记一条「最近完成通知」（测试用）。
 *
 * 为什么需要它：`noticeSessionId` 的真生产者是 bot-notify 行（它直接构造帧发给本行），
 * 而测试里的入站帧都走 QQ 网关解析（`parseGatewayEvent` 只认平台报文，不产该字段）。
 * 所以测试要构造「刚收到一条完成通知」这个前置状态，只能从这里注入。
 */
export function rememberLastNoticeForTest(routeKey: string, sessionId: string): void {
	rememberLastNotice(routeKey, sessionId);
}

// ---------------------------------------------------------------------------
// 「最近一条完成通知」回落（task-115，用户 m21119 定案）
//
// 用户原话：「要么通过回复通知指定，要么 sessionid 指定；未指定考虑按回复的最近一条
// 通知（最新完成的会话）或者不支持」。选择「不支持」而不是「猜一个」正是这里的设计
// 依据 —— 猜错会话的代价（用户以为看到的是 A 的结果、实际是 B）远高于多问一句。
// ---------------------------------------------------------------------------

/**
 * 普通聊天里以指令词开头时的剥离规则（task-115，用户 m21121 定案）。
 *
 * 说明：真正决定「这条消息是不是指令」的是 `parseBindingCommand`（词后必须紧跟空白/结束）；
 * 这张表只处理**认成指令之后**剩下的正文该怎么交给 LLM。中文词（总结/列表/通知/追问/
 * 绑定）都不剥 —— 它们在中文口语里作动词/名词开头的句子太常见，「总结一下这段代码」剥掉
 * 「总结」就是丢字；而平台的指令面板填的是**整条指令词**，所以「词后紧跟空白」的判据足够。
 * 英文词保留剥离（`bind me a coffee` → `me a coffee`），这是历史上就有的口径。
 */
const CHAT_PREFIX_STRIP = /^(?:bind|deliver|send|list)[\s:：]+\S/i;

/**
 * 去掉「无斜杠指令」的首词（task-115，用户 m21121 定案）。
 *
 * 背景：QQ 平台的 c2c/menu 指令面板会把**前导 `/` 剥掉**再存（实测 `GET /v2/panels/{id}`），
 * 客户端点击后填进输入框的文本因此可能是 `列表` 也可能仍是 `/列表`。所以解析侧必须两种
 * 写法都认；但**认出来 ≠ 该把整条消息吞掉**：用户可能是在正常聊天里以该词开头
 * （「列表里的第三个」「总结一下这段代码」）。
 *
 * 口径：认出来之后仍然照常进 LLM，只把**开头那个指令词**剥掉（`列表里的第三个` →
 * `里的第三个`），并且**仅限英文指令词**（见 {@link CHAT_PREFIX_STRIP}）—— 中文口语里
 * 「总结一下」的「一下」是实义副词，剥掉就是丢字。
 */
export function stripChatCommandPrefix(text: string): string {
	const raw = String(text ?? "").trim();
	if (raw === "" || raw.startsWith("/") || raw.startsWith("／") || raw.startsWith("#") || raw.startsWith("＃")) return raw;
	if (!CHAT_PREFIX_STRIP.test(raw)) return raw;
	const rest = raw.replace(/^[A-Za-z]+[\s:：]+/, "").trim();
	return rest === "" ? raw : rest;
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
       * Markdown 长图字体路径（task-120 / 用户 m25767 定案）：设置项 `bot.md.font.regular` / `bot.md.font.bold`。
       *
       * 真源仍是 bot_setting 表；这里只把「读设置」交给**有 db 的这一侧**——
       * `src/bot-reply.ts` 没有 db 访问，而它和 /总结 共用 md-image 的同一个读取器。
       * 空串 = 自动（沿用 runtime 原有查找顺序，不改既有语义）；
       * 面板写入前已把 `~` 展开成绝对路径，入库即可直接用。
       */
      setMdFontPathsProvider(() => ({
        regular: (readSetting("bot.md.font.regular") ?? "").trim(),
        bold: (readSetting("bot.md.font.bold") ?? "").trim(),
      }));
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
      /**
       * 写一条绑定（task-103 B 项：收敛到 bot-bindings 的 `upsertBinding`）。
       *
       * 语义与原私有实现对齐，且**不退化**：
       * - 只改目标 route，其它绑定行与它们的手写扩展字段（wakeWords/schedule/…）原样保留；
       * - 解析失败**拒绝写入**并保留原文件（原来手搓 JSON 那版会静默重建文档，
       *   一次坏的手写 JSON 就把用户整张绑定表洗掉）；
       * - 写成功由 `upsertBinding` 内部 `invalidateBindingsCache()`。
       * 失败只 warn，不让指令回执中断。
       */
      const writeBindings = (routeKey: string, sessionId: string): void => {
        const result = upsertBinding(routeKey, sessionId, process.env);
        if (!result.ok) {
          ctx.logger?.warn?.(`[as-one] 指令绑定写 bindings 失败：${result.error ?? "未知原因"}`);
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
      /** 指令名（回执用中文名，群聊限制文案：「⛔ /列表 仅限私聊使用」）。 */
      const commandWordOf = (cmd: BindingCommand): string => {
        switch (cmd.kind) {
          case "summary":
            return "总结";
          case "list":
            return "列表";
          case "deliver":
            // 用户 m21115：用户可见名从「投递」改为「追问」（内部 kind 仍是 deliver）。
            return "追问";
          case "notify":
            return "通知";
          case "bind":
            return "绑定";
          default:
            return "该指令";
        }
      };
      /**
       * 从「引用消息」定位会话（task-66 用户 2026-12-03 21:59 定案 B 方案；
       * 2026-12-07 扩展：/追问 复用同一套）。
       *
       * 为什么抽出来共用而不是各写一套：/总结 与 /追问 的引用定位口径必须**逐字一致**
       * ——「引用的不是会话完成通知」「只找到同名的子代理会话」「匹配到 N 个同名会话」
       * 这些报错文案一旦分叉，用户从 /追问 得到「X 错误」、从 /总结 得到「Y 错误」，
       * 排查时只能靠记忆区分两条指令；抽成一处后改口径只改这里。
       *
       * 判别口径（与 /总结 完全一致）：`quotedText` **undefined = 没引用**，**"" = 有引用
       * 但没解析出正文** —— 两者必须区分开（别用 quotedText === "" 兼表两义）。
       *
       * 返回：`{ sessionId }` 定位成功；`{ errorText }` 沿用 /总结 的既有报错文案
       * （调用方回执后 return true，**不回落绑定会话** —— 让失败可诊断）。
       */
      const resolveSessionIdFromQuote = (
        frame: AsOneBotFrame,
        route: { kind: "private" | "group"; id: string },
      ): { sessionId: string } | { errorText: string } => {
        if (typeof frame.quotedText !== "string") {
          return { errorText: "⚠️ 请引用某条「会话完成」通知，或直接用 /总结 <sessionId>" };
        }
        const quotedText = String(frame.quotedText).trim();
        if (quotedText === "") {
          return { errorText: "⚠️ 识别到引用但没解析出正文，请把这条反馈给开发者" };
        }
        const title = sessionTitleFromQuote(quotedText);
        if (title === "") {
          return { errorText: `⚠️ 引用的不是会话完成通知：读到「${clipQuoteText(quotedText)}」` };
        }
        const hits = searchSessions(title, process.env);
        // 用户 m20800 实证：三个会话同标题，hits[0] 落在子代理上。
        // 不改 searchSessions 语义（别处也在用），只在引用定位处按 projcache 的
        // rows.subagent.val.identity 排除子代理会话（实测 335 条里 334 条一致）。
        const candidates = hits.filter((h) => !isSubagentSession(h.id));
        const exact = candidates.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
        if (exact.length === 0) {
          const subagentTitles = hits.filter((h) => h.title.trim().toLowerCase() === title.toLowerCase());
          return {
            errorText:
              subagentTitles.length > 0
                ? `⚠️ 只找到同名的子代理会话，请用完整 session id 指定：${clipQuoteText(quotedText)}`
                : `⚠️ 引用文本没定位到会话：读到「${clipQuoteText(quotedText)}」，匹配到 ${hits.length} 条`,
          };
        }
        if (exact.length > 1) {
          // 去掉子代理后仍多条：绝不替用户猜第一条。
          return {
            errorText: `⚠️ 引用文本匹配到 ${exact.length} 个同名会话，请用完整 session id 指定：${exact
              .slice(0, 5)
              .map((h) => h.id)
              .join("、")}`,
          };
        }
        return { sessionId: exact[0]!.id };
      };
      /**
       * `/列表` 按钮卡片（task-102 B 项，用户 m25000 定案；task-108 用户 m27000 再定案；
       * task-115 用户 m21117 三次定案）。
       *
       * 排版契约（用户 m27000 + m21117 定案）：
       * - **只列最近活跃的 20 个**（`SESSION_RECENT_LIMIT`），按最后活跃时间倒序，
       *   同时间戳再按标题、按 id 排（翻页次序不抖动）；
       * - **每页 5 个会话**（`SESSION_PAGE_SIZE`），**一行一个会话**，行内两个按钮：`总结` `追问`；
       * - 5 个会话正好占满 QQ 键盘的 5 行（官方上限 5 行 × 5 按钮），**没有第 6 行**放导航
       *   → 所以**卡片里不再有 `上一页`/`下一页` 按钮**，页码只能手输：`/列表`（第 1 页）、
       *   `/列表 2`、`/列表 3`……（用户 m21117：「保留分页功能但需要手动输页数」）；
       * - 正文按 `1. 标题（id前8位）` ~ `5. 标题（id前8位）` 编号，**第 N 条对应第 N 行按钮**
       *   （靠行序对应，所以按钮里不能再塞标题；标题后面补 id 短标识，裁长标题也能认出行）；
       * - 标题栏给出页码与总数：`📋 最近活跃 5 个 · 第 2/4 页（共 98 个）`。
       *
       * 按钮 label 为什么用固定短标签：官方对 label 有**字节级**长度限制，超长时按字节截断
       * 会把多字节 UTF-8 劈开 → 用户 m27000 截图里出现 `?`/`书`/`..` 碎片。
       * 「总结」「追问」各 2 个汉字（6 字节），恒定不截断；标题放正文（纯文本，无字节风险）。
       *
       * 按钮 `action.data` 直接是内部指令文本：`/总结 <id>` / `/追问 <id>`。
       *
       * 后续可加 `/列表 <关键词>`（用户 m27000：本单只做「最近活跃 20 个」，搜索后补）。
       */
      const SESSION_PAGE_SIZE = 5;
      /** `/列表` 只列最近活跃的 N 个会话（用户 m27000 定案）。 */
      const SESSION_RECENT_LIMIT = 20;
      /**
       * 运行中会话的行内标记（task-121，用户 m26087 定案）。
       * 放在编号之后、标题之前：编号列仍然对齐，用户照旧按「N.」扫行找对应按钮。
       */
      const RUNNING_MARKER = "▶ ";
      /** 正文里会话标题的显示宽度上限（中文按 2 算）——正文是纯文本，没有字节风险。 */
      const SESSION_TITLE_MAX = 18;
      const clipTitle = (text: string): string => clipPanelText(text, SESSION_TITLE_MAX);
      /**
       * 会话 id 的短标识：去掉 `session-` 前缀后取前 8 位（用户 m27000 定案「正文补 id 前 8 位」）。
       *
       * 为什么先去前缀：真实 id 有 `<uuid>` 与 `session-<uuid>` 两种形态，直接取前 8 位
       * 会全是 `session-`（每个会话都一样，根本区分不出来）；去掉前缀后才是 uuid 前 8 位
       * （如 `a1b2c3d4`）。标题被裁到 18 显示宽度后，路径类长标题肉眼分不清，
       * 靠这串短 id 才能确定该点哪一行（正文第 N 条 ↔ 第 N 行按钮）。
       */
      const shortSessionId = (id: string): string => id.replace(/^session-/, "").slice(0, 8);
      /**
       * 按钮 id：`sum:`/`ask:` + sessionId（用户 m27000 定案：id 必须唯一，不能重复）。
       * 官方没公开 id 长度上限，保守按 40 封顶：超长时截断 + 8 位 sha1 尾巴（仍唯一）。
       */
      const BUTTON_ID_MAX = 40;
      const buttonId = (prefix: "sum" | "ask", sessionId: string): string => {
        const raw = `${prefix}:${sessionId}`;
        if (raw.length <= BUTTON_ID_MAX) return raw;
        const hash = createHash("sha1").update(raw).digest("hex").slice(0, 8);
        return `${raw.slice(0, BUTTON_ID_MAX - 9)}-${hash}`;
      };
      const sendSessionListCard = (route: { kind: "private" | "group"; id: string }, page: number): void => {
        let sessions: Array<{ id: string; title: string }> = [];
        try {
          // 可见会话全集：listAllSessions()（task-116 改造后）直接返回**可见子集**
          // （visibleIds：排除子代理、已归档、qq-* 桥接），无需再过滤 —— 旧的
          // `.filter((s) => !isSubagentSession(s.id))` 已冗余，删掉。
          sessions = listAllSessions();
        } catch (err) {
          ctx.logger?.warn?.("[as-one] /列表 读取会话列表失败:", err);
          commandReply(route, "❌ 读取会话列表失败，请查看日志");
          return;
        }
        if (sessions.length === 0) {
          commandReply(route, "当前没有可用会话");
          return;
        }
        // 最近活跃倒序（用户 m27000）：最后活跃时间取「会话日志 mtime」与「投影缓存 mtime」
        // 的较新者（见 sessionActivityIndex()）；同时间戳按标题再按 id，翻页不抖动。
        const activity = sessionActivityIndex();
        const ranked = sessions
          .map((s) => ({ s, at: activity.get(s.id) ?? 0 }))
          .sort((a, b) => {
            if (b.at !== a.at) return b.at - a.at;
            const at = a.s.title.trim();
            const bt = b.s.title.trim();
            if (at !== bt) return at.localeCompare(bt);
            return a.s.id.localeCompare(b.s.id);
          });
        const total = ranked.length;
        const recent = ranked.slice(0, SESSION_RECENT_LIMIT).map((r) => r.s);
        const totalPages = Math.max(1, Math.ceil(recent.length / SESSION_PAGE_SIZE));
        // 页码越界**夹紧**到有效范围（task-115）：手打 `/列表 99` 时直接给最后一页，
        // 不回错误、不空卡片 —— 用户意图明确（想看更多），顺手满足比让他重打更省事。
        const safePage = Math.min(Math.max(1, page), totalPages);
        const slice = recent.slice((safePage - 1) * SESSION_PAGE_SIZE, safePage * SESSION_PAGE_SIZE);
        const base = (safePage - 1) * SESSION_PAGE_SIZE;
        // 宿主 agents 服务（惰性取；行间零互 import，所以只做 ctx.get("agents") 最小实现，
        // 与本行 /追问 的 deliverToSession 同一口径）。
        const agentsService = (() => {
          try {
            return (ctx as unknown as { get(name: string): unknown }).get("agents") as
              | { get?(id: string): unknown }
              | undefined;
          } catch {
            return undefined;
          }
        })();
        // 运行状态（task-121，用户 m26087 定案）：**只查当前页这 ≤5 个会话**，
        // 同步读一次 status；agents 服务不可用 / 会话没开着 → unknown（不加标记，fail-open）。
        const runStates = slice.map((s) => sessionRunStateOf(agentsService, s.id));
        const bodyLines = slice.map((s, i) => {
          const n = base + i + 1;
          const title = s.title.trim();
          const short = shortSessionId(s.id);
          // 正文补 id 短标识（用户 m27000 定案）：标题裁到 18 显示宽度后，路径类长标题
          // 肉眼分不清，靠短 id 才知道点哪一行；正文是纯文本，无字节截断风险。
          // 运行中的会话加「▶」标记（task-121）：标记只在行内、**不占行也不动编号** ——
          // 「正文第 N 条 ↔ 第 N 行按钮」的契约与 5 行键盘布局完全不变。
          const marker = runStates[i] === "running" ? RUNNING_MARKER : "";
          return title ? `${n}. ${marker}${clipTitle(title)}（${short}）` : `${n}. ${marker}${short}`;
        });
        const buttons: QqbotButton[] = [];
        slice.forEach((s, i) => {
          // 第 i 个会话占第 i 行：正文第 i+1 条 ↔ 第 i 行按钮（用户 m27000 定案）。
          buttons.push({
            id: buttonId("sum", s.id),
            label: "总结",
            data: `/总结 ${s.id}`,
            style: 1,
            row: i,
          });
          buttons.push({
            id: buttonId("ask", s.id),
            label: "追问",
            data: `/追问 ${s.id}`,
            row: i,
          });
        });
        // 卡片里**不放翻页按钮**（用户 m21117 定案）：5 个会话已占满 5 行键盘，没有第 6 行。
        // 页码靠参数手输（`/列表 2`），标题栏会写出当前页码与总页数。
        // 本页有运行中的会话时，标题栏补一个图例（追加在末尾，不动既有前缀文案）。
        const runningCount = runStates.filter((x) => x === "running").length;
        const head =
          `📋 最近活跃 ${SESSION_PAGE_SIZE} 个 · 第 ${safePage}/${totalPages} 页（共 ${total} 个）` +
          (runningCount > 0 ? ` · ${RUNNING_MARKER.trim()} 运行中` : "");
        // 正文（编号）与按钮行序一一对应：正文第 N 条 ↔ 第 N 行按钮（用户 m27000 定案）。
        const cardText = `${head}\n${bodyLines.join("\n")}`;
        const bot = channel;
        if (!bot?.sendWithButtons) {
          // 通道不支持按钮（老装配/测试宿主）：退化成纯文本列表，绝不静默。
          commandReply(route, `${cardText}\n（当前通道不支持按钮，请用 /总结 <session id>）`);
          return;
        }
        void Promise.resolve()
          .then(() => bot.sendWithButtons!(route, cardText, buttons))
          .catch((err: unknown) => {
            ctx.logger?.warn?.("[as-one] /列表 按钮卡片发送失败:", err);
            commandReply(route, `❌ 会话列表卡片发送失败：${err instanceof Error ? err.message : String(err)}`);
          });
      };
      /**
       * 一次性追问模式（task-102 C 项，用户 m25000 定案；task-115 用户 m21115 改名「投递」→「追问」）：
       * `/追问 <sessionId>` 之后的**下一条**消息转进该会话，**结果不自动回**（要看结果用 /总结）。
       * - 只对当前 route 生效；
       * - 5 分钟未追问自动失效（避免隔天发一句话莫名进了某个会话）；
       * - 再次 /追问 直接覆盖。
       *
       * 内部名保留 `deliver*`（`DeliveryModeEntry` / `deliverMode` / `deliverToSession`）：
       * `deliver` 在整条链路（解析 kind、bot-notify 的 deliverToSession、bot-assistant 的
       * 单向投递工具）里都是同一个语义「把消息送进另一个会话」，改名会波及不在本单边界的文件；
       * 用户可见文案一律用「追问」，两者一一对应。
       */
      interface DeliverModeEntry {
        sessionId: string;
        expiresAt: number;
      }
      const deliverMode = new Map<string, DeliverModeEntry>();
      /** 追问模式有效期（用户定案「如 5 分钟未追问」）。 */
      const DELIVER_MODE_TTL_MS = 5 * 60_000;
      const enterDeliverMode = (routeKey: string, sessionId: string): void => {
        deliverMode.set(routeKey, { sessionId, expiresAt: Date.now() + DELIVER_MODE_TTL_MS });
      };
      /** 取当前 route 的追问目标（过期即清掉），没有则空串。 */
      const takeDeliverTarget = (routeKey: string): string => {
        const entry = deliverMode.get(routeKey);
        if (entry === undefined) return "";
        deliverMode.delete(routeKey); // 一次性：取走即失效
        return entry.expiresAt > Date.now() ? entry.sessionId : "";
      };
      /**
       * 待确认的群绑定请求（batch5 §A1）：进程内 Map（5 分钟短命，不落库）。
       * 键 = group_openid；同一群重复发起会覆盖（旧定时器清掉）。
       */
      interface PendingGroupBind {
        /**
         * 用户 m20822 定案：同一张待确认表服务两种意图，不另开并行表。
         * session = 绑会话（原语义）。
         *
         * task-102 E 项：`notifyOn/notifyOff` 两个意图**已删除** —— 群里的
         * `/通知 开|关` 被群聊限制拦住（群只留 /绑定），通知开关改由自定义菜单
         * switch 直接写（见 handleMenuSwitch，不需要主人确认）。
         */
        intent: "session";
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
        // task-102 E 项：待确认表只剩「绑会话」一种意图，通知目标增删的
        // notifyOn/notifyOff 分支已随 /通知 开|关 一起删除。
        writeBindings(chatKeyOf("group", pickedKey), picked.sessionId);
        commandReply(groupRoute, `✅ 已绑定会话：${sessionLabelOf(picked.sessionId)}（消息会直接转发到该会话）`);
        replyOwnerReceipt(`✅ 群绑定成功：${sessionLabelOf(picked.sessionId)}（群 ${groupTail}）`);
        return true;
      };
      /**
       * 回执兜底撤回延时（2026-12-08 定案：只作兜底；回复送达/会话结束由
       * bot-ack-recall.flushAckRecall 提前撤，60s 是「永远不 flush」时的保险）。
       */
      const ACK_RECALL_DELAY_MS = 60_000;
      // 撤回失败日志走本行 logger（bot-ack-recall 只认窄接口，不建立行↔行依赖）。
      setAckRecallLogger(ctx.logger);
      /**
       * 直发一条文本并返回 messageId（被动回复优先）；未就绪/失败返回 undefined。
       *
       * `referenceId` 非空时带官方引用块 `message_reference`（引用触发消息）。
       */
      const sendTextWithReceipt = async (
        target: BotTarget,
        text: string,
        referenceId?: string,
      ): Promise<string | undefined> => {
        if (!ready || !socket || socket.readyState !== SOCKET_OPEN) return undefined;
        const reply = resolveReply({ replyTo: "auto" }, inboundKeyOf(target.kind, target.id), ctx.logger);
        const token = await ensureAccessToken();
        const body = JSON.stringify(buildSendBody(text, reply, referenceId));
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
        const id = parseSentMessageId(resp);
        if (id !== undefined) rememberSent(id);
        return id;
      };
      /**
       * 「收到」回执 + 60 秒撤回（task-102 H 项，用户 m25000 定案）。
       *
       * 用户原话：收到任意（群里 @ / 私聊）**非指令**消息 → 先回一条「收到」，
       * 用**被动回复**（`replyTo: "auto"`，群聊也一样，不占主动额度），
       * 记录回执消息 id，60 秒后 `channel.recall` 撤回；撤回失败只 warn。
       *
       * 为什么不 `"none"`：群主动消息会被 QQ 40034105 拒（lead 明确提醒过），
       * 被动回复挂 inbound msg_id 才走得通。
       *
       * 为什么不用 `channel.send`：它返回 void，拿不到回执的消息 id 就没法撤回。
       * 这里直发一次并解析 id（与 channel.send 同一条路径，只是把 id 带回来），
       * 完全不改跨行服务契约（别的行正在并行改）。
       *
       * 2026-12-07 改造（用户定案）：
       * - **只对绑定了长任务会话的路由回**：聊天模式（没绑定，或绑的是 bot-chat
       *   自动建的聊天会话）不回，否则每条消息后面都跟一条「收到」，刷屏；
       * - 回执**引用触发消息**：官方 v2 的出站引用块 `message_reference`
       *   （被引用消息 id = 入站事件 `message_scene.ext` 的 `msg_idx`）。
       */
      const ackReceived = async (frame: AsOneBotFrame): Promise<void> => {
        const route = { kind: frame.messageType, id: String(frame.targetId ?? "") } as const;
        if (route.id === "") return;
        // 只有绑定会话（长任务）才回执（用户 2026-12-07 定案）。
        if (longTaskSessionOf(inboundKeyOf(frame.messageType, route.id)) === "") return;
        // 引用块目标：官方 MessageReference.message_id 取入站 ext 的 msg_idx。
        const referenceId = parseMessageIdx(messageSceneOf(frame));
        let messageId: string | undefined;
        try {
          messageId = await sendTextWithReceipt(route, ackTextOf(frame.text, referenceId), referenceId);
        } catch (err) {
          // 回执失败不静默：warn 一次，消息本身照常投递。
          ctx.logger?.warn?.("[as-one] 「收到」回执发送失败:", err);
          return;
        }
        if (messageId === undefined) return; // 未就绪/无 id：发不出去或撤不回，直接放弃
        // 2026-12-08 用户截图定案：登记到共享撤回模块，回复送达/会话结束由 relay
        // 调 flushAckRecall 提前撤；这里的 60s 定时器只作兜底（旧内联 setTimeout 已删）。
        scheduleAckRecall({
          routeKey: inboundKeyOf(frame.messageType, route.id),
          messageId,
          delayMs: ACK_RECALL_DELAY_MS,
          recall: (id) => channel!.recall?.({ ...route }, id),
        });
      };
      /**
       * 一次性追问（task-102 C 项，用户 m25000 定案；task-115 用户 m21115 改名「投递」→「追问」）：
       * 把消息转进目标会话。
       *
       * 宿主契约（agent.steer 优先、followup 兜底、message 形状）与 bot-notify 一致；
       * 取 agent 改成复用 bot-relay 的 ensureSessionAgent（2026-12-08 用户截图：
       * 空闲会话被 agents.get 误判为「没打开」，但消息其实能送达——relay 的
       * get→resume 口径才对）。bot-relay 是辅助模块不是「行」，import 不违反 R1。
       * 本函数内部 catch 所有异常并回执，两个入口都 void 调用，异常不外抛。
       * 结果**不自动回**（用户定案：「要看结果用获取总结或 /总结」）。
       */
      const deliverToSession = async (sessionId: string, text: string, frame: AsOneBotFrame): Promise<void> => {
        const route = { kind: frame.messageType, id: String(frame.targetId ?? "") } as const;
        const agents = (() => {
          try {
            return (ctx as unknown as { get(name: string): unknown }).get("agents") as
              | Parameters<typeof ensureSessionAgent>[0]
              | undefined;
          } catch {
            return undefined;
          }
        })();
        try {
          const agent = await ensureSessionAgent(agents, sessionId);
          if (!agent) {
            commandReply(route, `⚠️ 无法打开会话「${sessionLabelOf(sessionId)}」：宿主未提供 agents 服务或会话无法恢复（会话不存在 / resume 失败）`);
            return;
          }
          // 宿主校验要求 user/message 事件带 id + role=user（bot-relay 的注释记录过这个坑），
          // 所以这里手工拼同样的形状。
          const message = {
            id: `${Date.now().toString(36)}-${Math.random().toString(36).slice(2, 10)}`,
            role: "user" as const,
            content: [{ type: "text" as const, text }],
            source: { kind: "user" as const },
          };
          // steer 优先（打断当前回合、立刻进上下文）；不支持则 followup（排队）。
          const steer = agent.steer;
          if (typeof steer === "function") {
            steer.call(agent, message);
          } else if (typeof agent.followup === "function") {
            agent.followup.call(agent, message);
          } else {
            throw new Error("该会话不接受输入（steer/followup 都不可用）");
          }
          commandReply(route, `📮 已追问「${sessionLabelOf(sessionId)}」（结果不自动回，看结果请用 /总结）`);
        } catch (err) {
          const reason = err instanceof Error ? err.message : String(err);
          ctx.logger?.warn?.(`[as-one] /追问 失败（${sessionId}）:`, reason);
          commandReply(route, `❌ 追问失败：${reason.slice(0, 120)}`);
        }
      };
      /**
       * 自定义菜单 switch 回传处理（task-102 F/G 项，用户 m25000 定案；task-112 修群分支）。
       *
       * 官方语义：用户在菜单里切换 `notify` 开关后，QQ 会**发一条消息**，
       * `message_scene.ext` 里带 `notify=1`（开启）；**关闭时不携带**。
       * 因此 `frame.switches` 存在 = 这是开关事件，`frame.notify` 就是目标状态。
       *
       * 写入范围：**当前 route 的通知目标**（私聊 = 该用户）。
       * 群里开关不需要主人确认——菜单是平台级、只对自己那条会话生效，
       * 与 `/绑定` 那种改全局绑定的写操作不同（用户 m25000 定案「通知开关只用菜单」）。
       *
       * 返回 true = 本帧已消费（不再进 LLM，也不发「收到」）。
       */
      const handleMenuSwitch = (frame: AsOneBotFrame): boolean => {
        // 2026-12-05 用户定案：通知开关已改为 `/开启通知`、`/关闭通知` 两条指令
        // （见 handleBindingCommand 的 notify 分支）。菜单 switch 不再使用。
        //
        // 为什么废弃 switch：探针实测 4 条真实点击记录，**点击后 `message_scene.ext`
        // 恒为 null**，平台根本不向机器人推消息 —— UI 会变、平台侧也记了，但服务端
        // 无从感知，所以「关闭」永远不生效（开启之所以曾经生效，是别处写入的目标）。
        //
        // 这里保留检测但**不再写库**：若仍有旧 switch 回传（理论上不会），
        // 明确告知用户改用指令，避免静默。
        if (frame.switches === undefined) return false;
        const kind = frame.messageType;
        const id = String(frame.targetId ?? "");
        if (id === "") return false;
        commandReply(
          { kind, id } as const,
          "ℹ️ 菜单开关已停用：请直接发 /开启通知 或 /关闭通知",
        );
        return true;
      };
      /**
       * 旧实现（已废弃，保留注释说明历史）：
       *
       * 曾经这里按 `frame.notify` 增删通知目标，并区分群/私聊给出不同回执。
       * 废弃原因是平台行为与文档不符 —— 见上面的实测说明。
       */
      /**
       * 指令权限表（用户 m23000 定案：指令必须有权限边界；新增指令必须同步更新这张表）：
       *
       * | 指令               | 私聊                    | 群聊                                   |
       * | ------------------ | ----------------------- | -------------------------------------- |
       * | /总结              | 主人可用                | **禁止**（member_openid 与主人不同源） |
       * | /列表 [页]         | 主人可用（按钮卡片）    | **禁止**                               |
       * | /追问 <session>    | 主人可用（一次性）      | **禁止**                               |
       * | /绑定 <session>    | 主人可用                | 主人私聊确认后执行                     |
       * | /绑定（不带参）    | 提示用法                | 提示用法（纯提示，不写状态）           |
       * | /通知（只读查看）  | 任何人（脱敏）          | 任何人（脱敏）                         |
       * | /开启通知          | 任何人（开本聊天）      | **禁止**（群主动消息 40034105）        |
       * | /关闭通知          | 任何人（关本聊天）      | **禁止**（同上）                       |
       *
       * task-102（用户 m25000 定案）：群里**只允许 /绑定**，其余指令在函数开头统一拦截。
       * 群内写 bot_setting / bot-bindings 的路径必须走 pendingGroupBinds 主人确认。
       *
       * 通知开关（2026-12-05 用户定案改版）：**不再走菜单 switch**，改为
       * `/开启通知`、`/关闭通知` 两条独立指令 + 两个 `send_message` 菜单项。
       * 依据：探针实测 4 条真实点击记录，switch 点击后 `message_scene.ext` 恒为 null，
       * **平台不向机器人推送任何消息** —— UI 会变，但服务端无从感知，关闭永远不生效。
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

        /**
         * 群聊指令收敛（task-102 A 项，用户 m25000 定案）：
         * **群里只允许 `/绑定 <session>`**，其余指令一律回不可用说明。
         * 这里放在最前面统一拦截 —— 各分支内部原本的「仅限私聊」判断保留（双保险），
         * 但新指令（/列表、/追问）不必再各写一遍。
         */
        if (group && cmd.kind !== "bind") {
          commandReply(route, `⛔ /${commandWordOf(cmd)} 仅限私聊使用，群聊只支持 /绑定 <session id>`);
          return true;
        }

        // /列表（task-102 B 项，用户 m25000 定案；task-115 改名 /列表）：私聊按钮卡片列举会话。
        if (cmd.kind === "list") {
          if (ownerOpenId() === "" || !isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          sendSessionListCard(route, cmd.page);
          return true;
        }

        // /追问（task-102 C 项，用户 m25000 定案；task-115 用户 m21115 改名「投递」→「追问」）：
        // 用户 2026-12-05 定案：id 后跟正文也合法 —— 那句话立即作为追问内容转发，
        // 本条消息自身即完成一次追问，**不进入「等下一条」模式**；只有 id 后什么都没有
        // 才保留原一次性模式。两种回执分开，用户一眼能看出是哪一种。
        // 2026-12-07 用户定案（任务卡B）：不带参数时也接受「引用一条会话完成通知」
        // 定位会话 —— 复用 /总结 的同一套解析（见 resolveSessionIdFromQuote），
        // **不新增「回落最近完成通知」的第 3 级**（无参无引用仍是原一次性追问模式）。
        if (cmd.kind === "deliver") {
          if (ownerOpenId() === "" || !isOwner(actorId)) {
            commandReply(route, "⛔ 仅主人可操作");
            return true;
          }
          const rest = cmd.rest ?? "";
          let target = cmd.sessionRef.trim();
          if (target === "") {
            // 无参：引用了「✅ 会话完成：…」通知 → 按引用定位会话（与 /总结 同口径）。
            const resolved = resolveSessionIdFromQuote(frame, route);
            if ("errorText" in resolved) {
              commandReply(route, resolved.errorText);
              return true;
            }
            target = resolved.sessionId;
          } else if (!exactSessionId(target)) {
            commandReply(route, "⚠️ 未找到该完整 session id");
            return true;
          }
          if (rest !== "") {
            // 立即追问：复用宿主投递函数，不调用 enterDeliverMode（id 后内容即本条消息正文）。
            void deliverToSession(target, rest, frame);
          } else {
            enterDeliverMode(routeKey, target);
            const viaLabel = cmd.sessionRef.trim() === "" ? "（引用）" : "";
            commandReply(route, `📮 下一条消息将追问「${sessionLabelOf(target)}」${viaLabel}（只转发，结果不自动回）`);
          }
          return true;
        }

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
          // 用户 2026-12-05 定案：/总结 id 前后任意空白 OK，但 id 后还有非空白文字仍报错。
          // splitSessionRef 只剥紧邻 id 的空白/冒号：`rest === ""` 才继续（防误总结）；
          // 绝不自行放宽到「id 后带话也总结」，想放宽必须先问 lead。
          const ref = cmd.ref.trim();
          const summarySplit = splitSessionRef(ref);
          // 会话定位（task-66，用户 2026-12-03 21:59 定案 B 方案；lead 2026-12-03
          // 22:40 补充口径：**按「这条消息有没有引用」分流**）：
          // ① ref 是完整 id → 用它（行为不变）；
          // ② **有引用**（quotedText 字段出现；= 帧上 msg_elements 里有 103 条目或
          //    message_scene.ext 带 ref_msg_idx）→ **必须**从引用文本定位会话，
          //    **一律不回落到绑定会话** —— 否则「QQ 压根不下发 msg_elements」时用户
          //    看到的还是同一个错误结果、零提示，永远不知道是解析失败还是匹配失败；
          // ③ **没有引用** → 取绑定会话（唯一保留回落的路径，行为不变）。
          // 三种失败各自回一条自证回执（把实际读到的东西截断写出来）。
          // ③ **没有引用** → 回落「最近一条完成通知」对应的会话（task-115，用户 m21119
          //    定案：id > 引用 > 最近完成 > 明确提示）；解析走与引用同一套口径。
          // ④ 连最近通知都没有 → 明确提示，不渲染、不猜绑定会话。
          //    （旧「无引用回落绑定会话」的行为按 m21119 取消：猜错会话的代价远高于多问一句。）
          let sessionId = "";
          if (ref !== "") {
            // id 必须逐字完整存在；rest 非空 = id 后还有多余文字（非空白），严格报错。
            sessionId =
              summarySplit.id !== "" && summarySplit.rest === "" && exactSessionId(summarySplit.id)
                ? summarySplit.id
                : "";
            if (sessionId === "") {
              commandReply(route, "⚠️ 未找到该完整 session id");
              return true;
            }
          } else if (typeof frame.quotedText === "string") {
            // 注意判别方式：quotedText **undefined = 没引用**，**"" = 有引用但
            // 没解析出正文** —— 两者必须区分开（别用 quotedText === "" 兼表两义）。
            const resolved = resolveSessionIdFromQuote(frame, route);
            if ("errorText" in resolved) {
              commandReply(route, resolved.errorText);
              return true;
            }
            sessionId = resolved.sessionId;
          } else {
            // ③ 无引用 → 最近一条完成通知对应的会话（用户 m21119：id > 引用 > 最近完成 > 提示）。
            // 这个 id 由 bot-notify 行在发出通知时直接写入，是**内部可信来源**，
            // 所以不再做 exactSessionId 磁盘校验（那是给用户手打输入用的防误匹配）。
            sessionId = lastNoticeOf(routeKey);
            if (sessionId === "") {
              // ④ 都没有：明确提示（不静默、不猜绑定会话 —— 用户 m21119 定案）。
              commandReply(route, "⚠️ 请引用某条「会话完成」通知，或直接用 /总结 <sessionId>");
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
                width: 1140,
                maxHeight: 5400,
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
              // 用户 2026-12-07 定案：TimeoutError(上传 fetch 超时)归「发送失败」——
              // 它发生在渲染完成之后,此前被 catch-all 误归「渲染失败」,误导排查。
              // 2026-12-09 扩展：传输层失败(undici "fetch failed" / 网络 errno)同样归
              // 「发送失败」并提示已重试 1 次 —— 它们与渲染无关(本地渲染 435ms、
              // PNG ~1.7MB),误报「渲染失败」把排查方向带偏。
              const unavailable = isTransientNetworkError(err)
                ? `❌ 会话总结图片发送失败：${reason}（已重试 1 次）`
                : reason.includes("缺少依赖")
                ? `❌ 会话总结图片渲染不可用：${reason}`
                : reason.includes("未找到可用中文字体") ||
                    reason.includes("字体注册失败") ||
                    reason.includes("字体路径不存在")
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
         * `/通知` 只读查看通知目标。
         *
         * **task-102 E 项（用户 m25000 定案）：删除 `/通知 开|关` 的写入路径。**
         * 开关写入改为「自定义菜单 switch」（`message_scene.ext` 回传 `notify=1`，
         * 见 bot-qqbot-protocol 的 parseSceneExt 与下方 handleMenuSwitch）。
         * 老用户手打 `开`/`关` 仍解析出来（不静默当聊天），但一律回「请用菜单开关」，
         * 绝不写库 —— 两条真源会打架。
         */
        if (cmd.kind === "notify") {
          const targets = readNotifyTargetsRaw();
          const inList = targets.some((t) => t.kind === kind && t.id === id);
          // 查看：谁发都给只读状态；openid 只露首尾各 4 位（不长全量）。
          const mask = (openid: string): string =>
            openid.length > 8 ? `${openid.slice(0, 4)}…${openid.slice(-4)}` : openid;
          if (cmd.action === "list") {
            const list = targets.map((t) => `${t.kind === "group" ? "群" : "私聊"} ${mask(t.id)}`).join("、");
            commandReply(
              route,
              `📋 通知目标：${targets.length} 个（${list || "无"}）；当前聊天${inList ? "在内" : "不在内"}` +
                "\n开关请用输入框上方的「开启通知」/「关闭通知」菜单，或直接发 /开启通知、/关闭通知",
            );
            return true;
          }
          // 写入（2026-12-05 用户定案）：`/开启通知`、`/关闭通知` 真正落库。
          //
          // 为什么不再走菜单 switch：实测证明 switch 点击**不给机器人推消息**
          // （UI 变了、ext 恒 null），服务端感知不到，所以只能改成指令式开关。
          //
          // 群仍然拒绝：官方未授予「群主动消息」权限，写进群目标也发不出去（40034105），
          // 写进去就是撒谎。这条约束与菜单 switch 时代一致，只是换了入口。
          const want = cmd.action === "on";
          if (group) {
            commandReply(route, "⛔ 接收通知仅在私聊可用（群不参与通知推送）");
            return true;
          }
          if (want === inList) {
            // 幂等：状态没变就只回一句确认，不重复写库（重复点菜单很常见）。
            commandReply(route, `✅ 通知已${want ? "开启" : "关闭"}（当前聊天）`);
            return true;
          }
          const next: NotifyTarget[] = want
            ? [...targets, { kind, id }]
            : targets.filter((t) => !(t.kind === kind && t.id === id));
          const before = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          writeNotifyTargets(next);
          const after = readSetting(NOTIFY_TARGETS_SETTING_KEY);
          if (before === after && after !== renderNotifyTargets(next)) {
            ctx.logger?.warn?.("[as-one] 通知开关写通知目标失败：写库未生效");
            commandReply(route, "❌ 通知开关写库失败，请查看日志");
            return true;
          }
          commandReply(route, `✅ 已${want ? "开启" : "关闭"}当前聊天的通知`);
          return true;
        }
        // batch5 §A1（用户 2026-12-01 晚间定案）：群里 `/绑定` 不再校验发指令者是不是        // 主人（member_openid 与私聊 user_openid 不同源，无法判断），改为向主人私聊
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
        writeBindings(routeKey, cmd.sessionRef);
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
        // 上传 fetch 失败重试一次（用户 2026-12-07 超时定案 + 2026-12-09 传输层扩展）：
        // 首次失败属可重试传输层错误（超时 / undici "fetch failed" / 网络 errno）→
        // 短退避 400ms 后用放宽上限重试一次，仍失败才抛 —— 上面的 catch-all 会把它
        // 归为「发送失败」而不是「渲染失败」。
        const attemptUpload = async (timeoutMs: number): Promise<unknown> =>
          fetchJson(
            uploadMediaUrl(target),
            {
              method: "POST",
              headers: auth,
              body: JSON.stringify(uploadMediaByBinaryBody(name, QQBOT_FILE_TYPE[kind], base64)),
            },
            timeoutMs,
          );
        let uploaded: unknown;
        try {
          uploaded = await attemptUpload(UPLOAD_TIMEOUT_MS);
        } catch (err) {
          if (!isTransientNetworkError(err)) throw err;
          ctx.logger?.warn?.(
            "[as-one] QQ 媒体上传首次失败（传输层），400ms 后重试一次",
            err,
          );
          await new Promise((resolve) => setTimeout(resolve, 400));
          uploaded = await attemptUpload(UPLOAD_RETRY_TIMEOUT_MS);
        }
        const { fileInfo } = parseUploadResponse(uploaded);
        const resp = await fetchJson(
          sendUrl(target),
          {
            method: "POST",
            headers: auth,
            body: JSON.stringify(sendMediaBody(fileInfo)),
          },
          UPLOAD_TIMEOUT_MS,
        );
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
            // task-102 F/G：菜单 switch 回传（message_scene.ext 带 notify=1 / 不带）。
            // 放在指令判断**之前**：开关事件的消息正文是空的，别让它掉进「收到」回执。
            if (handleMenuSwitch(frame)) return;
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
          // task-102 C：一次性追问模式——本帧转进目标会话（结果不自动回）。
          // 必须在 emit 之前拦下：追问的语义是「这条消息不进当前绑定的聊天流」。
          const deliverRouteKey = frameRoute(frame.messageType, frame.targetId, frame.userId);
          const deliverTarget = takeDeliverTarget(deliverRouteKey);
          if (deliverTarget !== "") {
            void deliverToSession(deliverTarget, stripChatCommandPrefix(String(frame.text ?? "")), frame);
            return;
          }
          // 群绑定私聊回执挂的是**发起请求那条群消息**的 msg_id（handleGroupBindConfirmation 内）。
          // task-115（用户 m21119 定案）：「最近一条完成通知」记在入站侧 —— bot-notify 的完成
          // 通知是「先文字通知、再推总结图片」两步走，主人最近看到的「✅ 会话完成」文字消息
          // 本身就是绑定目标，所以它自带 noticeSessionId 入站，这里记下即可让 `/总结` 不带参就可用。
          // 放在 emit 之前：下游（LLM 聊天流）不该看到纯通知。
          if (typeof frame.noticeSessionId === "string" && frame.noticeSessionId.trim() !== "") {
            rememberLastNotice(frameRoute(frame.messageType, frame.targetId, frame.userId), frame.noticeSessionId.trim());
            return;
          }
          // task-115（用户 m21121 定案）：无斜杠指令词开头时剥掉首词再进聊天流 ——
          // 指令词本身不该变成 LLM 的输入（`bind me a coffee` → `me a coffee`）。
          // 中文指令词不剥（见 stripChatCommandPrefix 的注释）。
          const chatText = stripChatCommandPrefix(String(frame.text ?? ""));
          if (chatText !== frame.text) emitter.emit("asOne:bot-message", { ...frame, text: chatText });
          else emitter.emit("asOne:bot-message", frame);
          // 「收到」回执 + 60 秒撤回（task-102 H 项，用户 m25000 定案）：
          // **必须放在 emit 之后**——先让下游拿到消息，别让一次网络往返拖慢投递；
          // 而且它是纯 UX 提示，失败了也只 warn（不影响消息本身）。
          void ackReceived(frame);
          return;
        }
        // 能力拓展（用户 2026-12-01 定案）：按钮交互 INTERACTION_CREATE → 单独事件，
        // 与消息事件分开，避免下游把交互当用户发言。
        const interaction = parseInteractionEvent(obj);
        if (interaction) {
          // 2026-12-05 补 ACK（官方硬要求）：收到 INTERACTION_CREATE 后必须
          // `PUT /interactions/{id}` 回 `{code}`，否则 **QQ 客户端一直转圈到超时**。
          //
          // 为什么放在 emit 之前：ACK 只表示「平台知道我们收到了」，与业务处理结果无关。
          // 先 ACK 再分发，即使业务逻辑慢/抛错，用户也不会看到转圈卡死。
          // 业务侧要表达「无权限 / 重复点击」时，另行发消息说明（ACK 的 code 已固定为 0）。
          void ackInteraction(interaction.id).catch((err: unknown) => {
            ctx.logger?.warn?.("[as-one] 交互 ACK 失败:", err);
          });
          emitter.emit("asOne:bot-interaction", interaction);
        }
      };

      /**
       * 交互事件 ACK（2026-12-05 新增）。
       *
       * 官方：`PUT /interactions/{interaction_id}`，body `{code}`，同一 id 只能回应一次。
       * 失败只 warn 不抛 —— ACK 是「让客户端停止转圈」的礼节，失败不该影响业务。
       */
      const ackInteraction = async (interactionId: string): Promise<void> => {
        const token = await ensureAccessToken();
        await fetchJson(interactionAckUrl(interactionId), {
          method: "PUT",
          headers: {
            Authorization: `QQBot ${token}`,
            "X-Union-Appid": credential.appId,
            "Content-Type": "application/json",
          },
          body: JSON.stringify(interactionAckBody(0)),
        });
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
         * 自定义菜单**同步**（task-102 G 项，用户 m25000 定案；task-115 用户 m21111 改版）。
         *
         * 用户 m21111 定案：**不再由插件写菜单**（`PUT /v2/menu` 移除），菜单改由
         * QQ 开发后台手动维护。早期注册的指令面板也已按用户定案「全部删除、不再注册」
         * 清空（`src/bot-menu.ts` 现在只剩只读的 `readGatewayMenu`，写能力整个移除）。
         *
         * 所以本方法不再发任何写请求：保留它只为**契约不破**（面板「同步自定义菜单」按钮
         * 与 `/as-one/bot/commands/sync` 路由都还调它）。返回值说明为什么是空操作，
         * 让按钮点击有可读结果，而不是假装成功做了些什么。
         */
        async syncBotMenu(): Promise<{ status: "updated" | "unchanged" | "failed"; items: number; error?: string }> {
          return { status: "unchanged", items: 0 };
        },
      };
      // 菜单写入已按用户 m21111 移除，改由 QQ 开发后台手动维护（上面 syncBotMenu 已 return）。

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
      // 用户 2026-12-13 定案：通道 WS 必须先于任何合并子装配建立 —— 合并后 bot-dsh 是
      // 全局唯一网关实例，任何 chat/notify/persona/桥接装配失败都不能阻止它连 QQ。
      if (credential.appId === "" || credential.secret === "") {
        ctx.logger?.warn?.(
          "[as-one] QQ 官方机器人凭据未配置（bot.channel.qqbot.appId/secret），通道不连接",
        );
      } else {
        connect();
      }
      // 用户 2026-12-13 定案（走法③）：chat / notify / persona / 回复桥接都在本行
      // 装配，服务直接用本地对象，不再跨行 ctx.get。顺序固定 channel → chat →
      // notify → persona → session-tools，dispose 时逆序释放。
      const replyChannel = channel as AsOneBotChannelService;
      const mergedDisposers: Array<() => void> = [];
      // 人设兼容：原 bot-persona 行的服务与 /as-one/persona 路由一并并入本行。
      const personaAssembly = createBotPersona(core);
      const safeAssemble = (label: string, fn: () => () => void): void => {
        try {
          mergedDisposers.push(fn());
        } catch (err) {
          // 单个子装配失败不能连累通道 WS（用户 2026-12-13 定案：合并后
          // bot-dsh 是唯一 QQ 网关实例，任何装配异常都不应让它不连接）。
          ctx.logger?.warn?.(
            `[as-one] bot-dsh ${label} assembly failed（通道仍可用）：${err instanceof Error ? err.message : String(err)}`,
          );
        }
      };
      safeAssemble("chat", () => applyChatAssembly(ctx, replyChannel, botConfig, personaAssembly?.service));
      safeAssemble("notify", () => applyNotifyAssembly(ctx, replyChannel, botConfig));
      if (personaAssembly) {
        ctx.provide("asOneBotPersona", personaAssembly.service);
        const personaRouteDispose = ctx.webServer.register({
          kind: "exact",
          path: "/as-one/persona",
          handler: (_req, res) => {
            try {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify(personaAssembly.routeHandler()));
            } catch (err) {
              res.writeHead(200, { "Content-Type": "application/json" });
              res.end(JSON.stringify({ enabled: false, path: "", text: "", error: String(err) }));
            }
          },
        });
        mergedDisposers.push(personaRouteDispose);
      }
      // 桥接归位（bot-session-tools 原职责）：通道就在本行，直接注入进程内单例
      // bot-reply（绝不复制该文件，否则发送去重/通道会分裂）。

      setReplyChannel(
        {
          send: async (route, text, opts) => {
            // replyTo 被动回复选项原样透传：缺省 "auto" 挂最近入站 msg_id。
            return replyChannel.send(route, text, opts);
          },
          sendImage: async (route, png) => {
            if (typeof replyChannel.sendImage !== "function") {
              throw new Error("QQ 通道未就绪：asOneBotChannel.sendImage 不可用");
            }
            return replyChannel.sendImage(route, png);
          },
        },
        {
          warn: (...args: unknown[]) => {
            const log = ctx.logger?.warn;
            if (!log) return;
            log(args[0] as string, ...args.slice(1));
          },
        },
      );
      const offDshSession = (ctx as unknown as {
        on(event: string, listener: (session: unknown, event: unknown) => void): () => void;
      }).on("session/event", (session: unknown, event: unknown) => {
        const ev = event as { type?: string; data?: { message?: { source?: { rpcId?: unknown } } } };
        if (ev?.type !== "user/message") return;
        const ref = session as { id?: unknown; header?: { id?: unknown } } | null | undefined;
        const sessionId =
          typeof ref?.header?.id === "string" ? ref.header.id : typeof ref?.id === "string" ? ref.id : "";
        if (sessionId === "") return;
        onUserMessage(sessionId, ev?.data?.message?.source?.rpcId);
      });
      mergedDisposers.push(() => {
        offDshSession();
        setReplyChannel(undefined, undefined);
      });

      // connect 已提前到 provide 之后、合并装配之前执行。

      return () => {
        // 逆序释放合并装配（chat 定时器/事件/路由、notify 事件/路由、persona 路由、回复桥接）。
        for (const dispose of mergedDisposers.reverse()) {
          try {
            dispose();
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] bot-dsh merged dispose failed: ${err instanceof Error ? err.message : String(err)}`,
            );
          }
        }
        disposed = true;
        ready = false;
        // 行卸载：撤掉字体路径读取器，避免下次渲染还去读已 dispose 的 db。
        setMdFontPathsProvider(undefined);
        // 2026-12-08：清掉本行登记的回执兜底定时器（不触发 recall，行已卸载）。
        for (const key of ackRecallRouteKeysForTest()) clearAckRecall(key);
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
            syncBotMenu: () => Promise.resolve({ status: "failed" as const, items: 0, error: "QQ 通道未就绪" }),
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
