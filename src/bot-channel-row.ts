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

import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";

import { MiniWebSocket } from "./bot-ws-client.js";
import {
  buildHeartbeat,
  buildIdentify,
  parseAccessTokenResponse,
  parseGatewayEvent,
  parseSendResponse,
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_DEFAULT_HEARTBEAT_MS,
  QQBOT_GATEWAY_URL,
  sendBody,
  sendUrl,
} from "./bot-qqbot-protocol.js";
import type {
  AsOneBotChannelService,
  AsOneBotConfigService,
  AsOneBotFrame,
  AsOneHistoryMessage,
  BotTarget,
  BotTargetFriend,
  BotTargetGroup,
  BotTargetsResult,
  NotifyTarget,
} from "./bot-channel-service.js";
import {
  DEFAULT_OWNER_QQ,
  GLOBAL_WAKEUP_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  parseEnabledFlag,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  parseNotifyTargets,
} from "./bot-channel-service.js";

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
      };

      const onOpen = () => {
        reconnectBackoff = RECONNECT_BASE_MS;
        warnedOffline = false;
        ctx.logger?.info?.("[as-one] QQ 官方机器人网关已连接，等待 Hello");
      };

      const onMessage = (event: unknown) => {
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
        const frame = parseGatewayEvent(obj);
        if (!frame) return;
        recordSeen(frame);
        emitter.emit("asOne:bot-message", frame);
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
        ws.on("message", (m) => onMessage({ data: (m as { data: string }).data }));
        ws.on("close", onClose);
        ws.on("error", onError);
      };

      const channel: AsOneBotChannelService = {
        async send(target: BotTarget, text: string): Promise<void> {
          if (!ready || !socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return; // 未就绪：warn 一次后 resolve，不 throw
          }
          const token = await ensureAccessToken();
          const body = JSON.stringify(sendBody(text));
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
      };

      // provide 两个服务（服务名不变，下游 bot-chat/assistant/notify/panel 零改动）。
      ctx.provide("asOneBotChannel", channel);
      ctx.provide("asOneBotConfig", botConfig);
      // 面板要目标列表：通道服务的窄投影挂到 runtime（panel-host 经 runtime 调用）。
      const runtime = (core as unknown as { runtime?: { botChannel?: unknown } }).runtime;
      if (runtime) runtime.botChannel = channel;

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
    },
    "as-one-bot-channel",
  );
}
