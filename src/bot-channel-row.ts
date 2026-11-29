/**
 * bot-channel 行 —— SnowLuma（OneBot v11 正向 WS）托管 + 连接持有 + 分级路由。
 *
 * 事实来源：docs/bot-integration-design.md（确认版，2026-11-26）行 6；
 * lead 契约修正（m00121/m00185）：字符串 ID BotTarget、status() 返回
 * {connected, qq}、provide 两个服务、入站帧形状固定。
 *
 * 不变量：
 * - **SnowLuma 由本行托管**：spawn `node index.mjs`（cwd = SL 目录，其 launcher
 *   即此入口），**先探测端口再 spawn**（已在跑就不双开）；心跳（缺省 60s）探测
 *   进程活性，死了/卡死（端口连不通连续 N 轮）重拉；行卸载 tree-kill
 *   （Windows `taskkill /PID x /T /F`）。托管配置**只读 bot_setting 表**
 *   （用户 m02265/m02331 定案：bot 组配置统一真源为 bot_setting，键名沿用
 *   bot.channel.snowLuma.*；旧 volatile Config schema 已删除——它正是
 *   autoStart 报错的根因）。
 * - 行间零互 import（arch.test R1）：只 import type 共享类型模块
 *   ./bot-channel-service.js 与 ./core-service.js，不 import 任何其他行。
 * - 单向发送，不做状态机、不做故障降级；连不上就 warn 一次后 resolve。
 * - WS 断线指数退避自动重连，重连不 throw 出 effect。
 * - 分级名单/唤醒开关走 bot_setting 表键 bot.tier.private.<qq> /
 *   bot.tier.group.<gid>、bot.wakeup.enabled*（值 'chat'|'assistant'、
 *   '1'|'0'），不新建数据库表。
 */

import { spawn, spawnSync } from "node:child_process";
import { connect as netConnect } from "node:net";
import { existsSync } from "node:fs";
import type { ChildProcess } from "node:child_process";
import type { Socket } from "node:net";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";

import { MiniWebSocket } from "./bot-ws-client.js";
import { normalizeHistoryMessages } from "./bot-history.js";
import type {
  AsOneBotChannelService,
  AsOneBotConfigService,
  AsOneBotFrame,
  AsOneHistoryMessage,
  BotScope,
  BotTarget,
  BotTier,
} from "./bot-channel-service.js";
import {
  botTierSettingKey,
  parseBotTier,
  GLOBAL_WAKEUP_SETTING_KEY,
  botWakeupEnabledSettingKey,
  parseEnabledFlag,
  isWakeupEnabledFor,
  SEED_DISABLED_WAKEUPS,
  DEFAULT_OWNER_QQ,
  OWNER_QQ_SETTING_KEY,
} from "./bot-channel-service.js";
import {
  ASSISTANT_ROUTES_SETTING_KEY,
  DISABLED_WAKEUP_ROUTES_SETTING_KEY,
  readConfiguredRoutes,
} from "./bot-routing-config.js";

export const name = "as-one-bot-channel";
export const inject = ["webServer", "asOneCore"];

/** SnowLuma OneBot v11 正向 WS 的 access_token（与 SL config/onebot_3815403478.json 一致）。 */
const SNOWLUMA_WS_TOKEN = "27wDFiCfgJuxYCIqmAa3NOEepqewVC-R2oaUD7nbjoM";
/** SnowLuma OneBot v11 正向 WS 缺省端口（托管探测与连接共用）。 */
const DEFAULT_SNOWLUMA_PORT = 63717;
/** SnowLuma 发行包缺省目录（v1.14.13 win-x64 lite）。 */
const DEFAULT_SNOWLUMA_DIR = "D:\\projects\\bot\\SnowLuma-v1.14.13-win-x64-lite";
/** SnowLuma 入口脚本（其 launcher 即 `node ./index.mjs`）。 */
const SNOWLUMA_ENTRY = "index.mjs";
/** SnowLuma 托管心跳缺省间隔 60s。 */
const DEFAULT_SNOWLUMA_HEARTBEAT_MS = 60_000;
/** 心跳间隔钳制范围。 */
const SNOWLUMA_HEARTBEAT_MIN_MS = 5_000;
const SNOWLUMA_HEARTBEAT_MAX_MS = 3_600_000;
/** 端口连续不通多少轮判「卡死」重拉（60s × 3 = 3 分钟宽限）。 */
const SNOWLUMA_PORT_MISS_LIMIT = 3;
/** TCP 探测超时。 */
const SNOWLUMA_PROBE_TIMEOUT_MS = 2_000;
/** 重连退避：首delay 500ms，指数增长，上限 30s。 */
const RECONNECT_BASE_MS = 500;
const RECONNECT_MAX_MS = 30_000;
/** WS 客户端走零依赖 MiniWebSocket（src/bot-ws-client.ts）：宿主 Electron 的 Node 无 globalThis.WebSocket，且引 ws 包会让 esbuild 产物带 __require shim、ESM 加载即炸。 */
type SocketLike = {
  readyState: number;
  send(data: string): void;
  close(): void;
  on(event: string, listener: (...args: unknown[]) => void): void;
  off(event: string, listener: (...args: unknown[]) => void): void;
};
type MessageEventLike = { data?: unknown };
const SOCKET_OPEN = 1; // ws.OPEN
/** 发 API 调用超时（ms）。 */
const SEND_TIMEOUT_MS = 10_000;

/**
 * 历史分级名单种子（主人私聊 3187192488、群 873745856 / 664364260 → assistant）。
 * 用户 2026-11-29 定案：具体 QQ / 群号不再写死在代码里，改由
 * `bot_setting` 表 `bot.tier.assistantRoutes` JSON 数组配置，旧逐键兼容。
 * 此常量保留为空对象仅为历史注释锚点，不参与运行时判定。
 */
const SEED_ASSISTANTS: Record<BotScope, string[]> = {
  private: [],
  group: [],
};

function makeConfigService(core: AsOneCoreService): AsOneBotConfigService {
  // bot 组配置统一真源 = bot_setting 表（用户 m02265/m02331 定案）：
  // 分级名单与唤醒开关都只读/只写这一张表，不再碰通用 setting 表。
  const botSetting = core.runtime.db.botSetting;
  const written = new Set<string>();

  /** 配置名单（bot_setting 表 JSON 数组）+ 旧种子（空）并集 —— 用户 2026-11-29 定案。 */
  const configuredAssistantRoutes = (): Array<{ scope: BotScope; id: string }> => {
    let raw: string | null = null;
    try {
      raw = botSetting.get(ASSISTANT_ROUTES_SETTING_KEY)?.v ?? null;
    } catch {}
    return readConfiguredRoutes((key) => (key === ASSISTANT_ROUTES_SETTING_KEY ? raw : null), ASSISTANT_ROUTES_SETTING_KEY);
  };
  const configuredDisabledRoutes = (): Array<{ scope: BotScope; id: string }> => {
    let raw: string | null = null;
    try {
      raw = botSetting.get(DISABLED_WAKEUP_ROUTES_SETTING_KEY)?.v ?? null;
    } catch {}
    return readConfiguredRoutes((key) => (key === DISABLED_WAKEUP_ROUTES_SETTING_KEY ? raw : null), DISABLED_WAKEUP_ROUTES_SETTING_KEY);
  };
  const isSeed = (scope: BotScope, id: string) =>
    configuredAssistantRoutes().some((e) => e.scope === scope && e.id === id) ||
    SEED_ASSISTANTS[scope].includes(id);

  const rawTier = (scope: BotScope, id: string): string | null => {
    try {
      return botSetting.get(botTierSettingKey(scope, id))?.v ?? null;
    } catch {
      return null;
    }
  };

  const resolveScope = (id: string): BotScope =>
    rawTier("group", id) !== null || isSeed("group", id) ? "group" : "private";

  return {
    getTier(id: string, scope: BotScope): BotTier {
      const explicit = rawTier(scope, id);
      if (explicit !== null) return parseBotTier(explicit);
      // 种子名单只在没有显式 bot_setting 配置时生效；setTier 写入后以表为准。
      return isSeed(scope, id) ? "assistant" : "chat";
    },
    listTiers() {
      const assistants = new Set<string>();
      const chats = new Set<string>();
      for (const scope of ["private", "group"] as const) {
        const seeds = [
          ...SEED_ASSISTANTS[scope],
          ...configuredAssistantRoutes().filter((e) => e.scope === scope).map((e) => e.id),
        ];
        for (const id of seeds) {
          if (rawTier(scope, id) === null && !written.has(botTierSettingKey(scope, id))) {
            assistants.add(id);
          }
        }
      }
      // 显式配置（含用户新增）来自 bot_setting 表，不再读通用 setting。
      for (const row of botSetting.entries("bot.tier.")) {
        const match = /^bot\.tier\.(private|group)\.(.+)$/.exec(row.k);
        if (!match) continue;
        const scope = match[1] as BotScope;
        const id = match[2];
        const tier = parseBotTier(row.v);
        if (tier === "assistant") assistants.add(id);
        else chats.add(id);
      }
      return { assistants: [...assistants], chats: [...chats] };
    },
    setTier(id: string, tier: BotTier): void {
      const scope = resolveScope(id);
      const key = botTierSettingKey(scope, id);
      botSetting.set(key, tier);
      written.add(key);
    },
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
    isWakeupEnabled(id: string, scope: BotScope): boolean {
      try {
        return isWakeupEnabledFor(scope, id, (key) => botSetting.get(key)?.v ?? null);
      } catch {
        return true;
      }
    },
    setWakeupEnabled(id: string, scope: BotScope, enabled: boolean): void {
      botSetting.set(botWakeupEnabledSettingKey(scope, id), enabled ? "1" : "0");
    },
    listDisabledWakeups(): Array<{ scope: BotScope; id: string }> {
      const out: Array<{ scope: BotScope; id: string }> = [];
      const configuredDisabled = configuredDisabledRoutes();
      for (const scope of ["private", "group"] as const) {
        const seeds = [
          ...SEED_DISABLED_WAKEUPS[scope],
          ...configuredDisabled.filter((e) => e.scope === scope).map((e) => e.id),
        ];
        for (const id of seeds) {
          if (!this.isWakeupEnabled(id, scope)) out.push({ scope, id });
        }
      }
      for (const row of botSetting.entries("bot.wakeup.enabled.")) {
        const match = /^bot\.wakeup\.enabled\.(private|group)\.(.+)$/.exec(row.k);
        if (!match) continue;
        const scope = match[1] as BotScope;
        const id = match[2];
        if (!this.isWakeupEnabled(id, scope) && !out.some((e) => e.scope === scope && e.id === id)) {
          out.push({ scope, id });
        }
      }
      return out;
    },
    ownerQQ(): string {
      try {
        const raw = botSetting.get(OWNER_QQ_SETTING_KEY)?.v;
        const text = raw === null || raw === undefined ? "" : String(raw).trim();
        return text !== "" ? text : DEFAULT_OWNER_QQ;
      } catch {
        return DEFAULT_OWNER_QQ;
      }
    },
  };
}

/** 探测端口是否在听：能连上就认为 SnowLuma（或等价服务）已在跑。 */
function probeSnowLumaPort(port: number, timeoutMs = SNOWLUMA_PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (open: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      resolve(open);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    const socket = netConnect({ port, host: "127.0.0.1" });
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** Windows tasklist 判 pid 活性（child 'exit' 之外的兜底，防僵尸句柄）。 */
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "tasklist",
      ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"],
      { windowsHide: true, encoding: "utf-8", timeout: 5_000 },
    );
    if (res.status !== 0) return false;
    const out = `${res.stdout ?? ""}`;
    return out.includes(`,"${pid}",`) || out.includes(`,"${pid}"`);
  } catch {
    return false;
  }
}

/** Windows tree-kill：taskkill /PID x /T /F（杀整棵进程树）。 */
function killTree(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, timeout: 10_000 },
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

/** 解析真实 node.exe。宿主 process.execPath 是 Electron（跑 CJS app.js 可以，
 *  跑 ESM index.mjs 直接退出），所以 SnowLuma 必须用真 node。解析顺序对齐
 *  dsh.cmd shim：DSH_NODE（应用注入）→ `where node` → 常见安装路径。 */
function resolveNodeExe(): string {
  const candidates: string[] = [];
  const dshNode = process.env.DSH_NODE;
  if (dshNode) {
    candidates.push(dshNode.startsWith("\\\\?\\") ? dshNode.slice(4) : dshNode);
  }
  try {
    const res = spawnSync("where", ["node"], { windowsHide: true, encoding: "utf-8", timeout: 5_000 });
    if (res.status === 0) {
      const first = (res.stdout ?? "").split(/\r?\n/).map((s) => s.trim()).find(Boolean);
      if (first) candidates.push(first);
    }
  } catch {}
  candidates.push("D:\\Program Files\\nodejs\\node.exe", "C:\\Program Files\\nodejs\\node.exe");
  for (const p of candidates) {
    try {
      if (existsSync(p)) return p;
    } catch {}
  }
  return process.execPath;
}

/**
 * SnowLuma 托管配置（resolver 输出纯值；**只读 bot_setting 表**）。
 * 用户 m02265/m02331 定案：bot 组配置统一真源为 bot_setting，旧的
 * schemastery volatile Config schema 已删除（autoStart 报错的根因）。
 */
interface SnowLumaConfig {
  autoStart: boolean;
  port: number;
  dir: string;
  heartbeatMs: number;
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

/**
 * 解析 SnowLuma 托管配置：仅从 bot_setting 表读取，键名沿用旧 setting 兜底键。
 * 读失败/空值一律走缺省，不让配置 bug 拖垮本行。
 */
export function resolveSnowLumaConfig(
  db: { get(key: string): { v?: string | null } | undefined },
): SnowLumaConfig {
  const str = (key: string, fallback: string): string => readBotSetting(db, key) ?? fallback;
  const autoStartRaw = str("bot.channel.snowLuma.autoStart", "1");
  const port = Number(str("bot.channel.snowLuma.port", String(DEFAULT_SNOWLUMA_PORT)).trim());
  const heartbeat = Number(
    str("bot.channel.snowLuma.heartbeatMs", String(DEFAULT_SNOWLUMA_HEARTBEAT_MS)).trim(),
  );
  return {
    autoStart: autoStartRaw !== "0",
    port: Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_SNOWLUMA_PORT,
    dir: str("bot.channel.snowLuma.dir", DEFAULT_SNOWLUMA_DIR).trim() || DEFAULT_SNOWLUMA_DIR,
    heartbeatMs: Number.isFinite(heartbeat)
      ? Math.min(Math.max(heartbeat, SNOWLUMA_HEARTBEAT_MIN_MS), SNOWLUMA_HEARTBEAT_MAX_MS)
      : DEFAULT_SNOWLUMA_HEARTBEAT_MS,
  };
}

/** SnowLuma supervisor：spawn/心跳自愈/卸载 kill。**先探测端口再 spawn**（外部
 *  已在跑就不双开）；心跳发现进程退出或端口连续 N 轮不通 → tree-kill 重拉。 */
function startSnowLumaSupervisor(ctx: Context, cfg: SnowLumaConfig): { stop(): void } {
  if (!cfg.autoStart) {
    ctx.logger?.info?.("[as-one] bot-channel: snowluma.autoStart off, not spawning");
    return { stop: () => {} };
  }
  if (!existsSync(cfg.dir)) {
    ctx.logger?.warn?.(
      "[as-one] bot-channel: snowluma.autoStart on but dir missing, skip (set bot.channel.snowLuma.dir)",
    );
    return { stop: () => {} };
  }

  let child: ChildProcess | null = null;
  /** 本 supervisor 是否「拥有」这个进程：false = 外部实例，不接管、卸载不 kill。 */
  let owns = false;
  let portMisses = 0;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;

  /** spawn（先再探一次端口，防止外部实例刚起来的竞态双开）。 */
  const spawnChild = async (why: string): Promise<void> => {
    if (stopped) return;
    if (await probeSnowLumaPort(cfg.port)) {
      if (stopped) return;
      ctx.logger?.info?.(
        `[as-one] bot-channel: snowluma port ${cfg.port} already serving, skip spawn (${why})`,
      );
      return;
    }
    try {
      if (stopped) return;
      const nodeExe = resolveNodeExe();
      const c = spawn(nodeExe, [SNOWLUMA_ENTRY], {
        cwd: cfg.dir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = c;
      owns = true;
      portMisses = 0;
      c.stdout?.on("data", (d: Buffer) => {
        ctx.logger?.debug?.(`[snowluma] ${d.toString().trim()}`);
      });
      c.stderr?.on("data", (d: Buffer) => {
        ctx.logger?.warn?.(`[snowluma] ${d.toString().trim()}`);
      });
      c.on("exit", (code, signal) => {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma exited code=${code} signal=${signal}`);
        child = null;
      });
      ctx.logger?.info?.(`[as-one] bot-channel: snowluma spawned pid=${c.pid} via ${nodeExe} (${why})`);
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-channel: snowluma spawn failed (${why}):`, err);
    }
  };

  /** 心跳：死了重拉；活着但端口连不通连续 N 轮 → 判卡死，tree-kill 重拉。 */
  const heartbeat = async (): Promise<void> => {
    if (stopped || !owns) return; // 外部实例不接管
    const alive =
      child !== null &&
      child.exitCode === null &&
      child.signalCode === null &&
      isPidAlive(child.pid ?? 0);
    if (!alive) {
      ctx.logger?.warn?.("[as-one] bot-channel: snowluma process gone, respawning");
      void spawnChild("heartbeat: process gone");
      return;
    }
    if (await probeSnowLumaPort(cfg.port)) {
      portMisses = 0;
      return;
    }
    portMisses += 1;
    ctx.logger?.warn?.(
      `[as-one] bot-channel: snowluma port ${cfg.port} dark (${portMisses}/${SNOWLUMA_PORT_MISS_LIMIT})`,
    );
    if (portMisses >= SNOWLUMA_PORT_MISS_LIMIT) {
      const pid = child?.pid;
      child = null;
      ctx.logger?.warn?.("[as-one] bot-channel: snowluma wedged, killing tree and respawning");
      if (pid !== undefined && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma taskkill failed pid=${pid}, will retry next tick`);
      }
      void spawnChild(`heartbeat: port dark x${SNOWLUMA_PORT_MISS_LIMIT}`);
      portMisses = 0;
    }
  };

  timer = setInterval(() => void heartbeat(), cfg.heartbeatMs);
  timer.unref();

  void (async () => {
    if (await probeSnowLumaPort(cfg.port)) {
      ctx.logger?.info?.(
        `[as-one] bot-channel: snowluma port ${cfg.port} already serving (external?), supervisor idle`,
      );
      return;
    }
    await spawnChild("initial");
  })();

  return {
    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
      const pid = child?.pid;
      child = null;
      if (pid !== undefined && owns && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-channel: snowluma dispose taskkill failed pid=${pid}`);
      }
    },
  };
}

/** 被引用文本截断上限（防止超长引用撑爆上下文）。 */
const MAX_QUOTED_TEXT = 500;

/** 从 OneBot 原始消息段提取纯文本 + 是否 @ 机器人（self_id）+ 引用消息 id。 */
function parseSegments(segments: unknown[], selfId: string | undefined): { text: string; atBot: boolean; replyTo?: string } {
  let text = "";
  let atBot = false;
  let replyTo: string | undefined;
  for (const seg of segments) {
    if (!seg || typeof seg !== "object") continue;
    const s = seg as { type?: unknown; data?: unknown };
    if (s.type === "text" && s.data && typeof s.data === "object") {
      const d = s.data as { text?: unknown };
      if (typeof d.text === "string") text += d.text;
    } else if (s.type === "at" && s.data && typeof s.data === "object") {
      const d = s.data as { qq?: unknown };
      const qq = typeof d.qq === "string" ? d.qq : typeof d.qq === "number" ? String(d.qq) : undefined;
      if (selfId !== undefined && qq === selfId) atBot = true;
    } else if (s.type === "reply" && s.data && typeof s.data === "object") {
      // OneBot reply 段：data.id = 被引用消息 id（QQ「回复」功能）。
      const d = s.data as { id?: unknown };
      const id = typeof d.id === "string" ? d.id : typeof d.id === "number" ? String(d.id) : undefined;
      if (id !== undefined && replyTo === undefined) replyTo = id;
    }
  }
  return { text, atBot, replyTo };
}

/** 把 OneBot message/post_type 帧映射为下游统一帧；非消息帧返回 null。 */
function toBotFrame(frame: unknown, selfIdRef: { current: string | null }): AsOneBotFrame | null {
  if (!frame || typeof frame !== "object") return null;
  const raw = frame as Record<string, unknown>;
  const selfId = typeof raw.self_id === "string" ? raw.self_id : typeof raw.self_id === "number" ? String(raw.self_id) : undefined;
  if (selfId !== undefined) selfIdRef.current = selfId;
  if (raw.post_type !== "message") return null;

  const messageType = raw.message_type === "group" ? "group" : "private";
  const segments = Array.isArray(raw.message) ? (raw.message as unknown[]) : [];
  if (messageType === "private" && segments.length === 0 && typeof raw.raw_message === "string") {
    // 少数实现把 CQ 字符串放在 raw_message 且 message 为空，兜底成 text 段。
    segments.push({ type: "text", data: { text: raw.raw_message } });
  }
  const { text, atBot, replyTo } = parseSegments(segments, selfId);
  const userId = typeof raw.user_id === "string" ? raw.user_id : typeof raw.user_id === "number" ? String(raw.user_id) : "";
  const groupId = typeof raw.group_id === "string" ? raw.group_id : typeof raw.group_id === "number" ? String(raw.group_id) : "";
  return {
    messageType,
    targetId: messageType === "group" ? groupId : userId,
    userId,
    text,
    segments,
    atBot: messageType === "group" ? atBot : false,
    raw: frame,
    ...(replyTo !== undefined ? { replyTo } : {}),
  };
}

/**
 * 插件 apply：不再接收 schemastery Volatile config（用户 m02265/m02331 定案：
 * volatile Config 的 autoStart 报错根因已通过删除 schema 消除），全部配置从
 * bot_setting 表读取。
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
      /** SnowLuma 托管：先解析配置并起 supervisor，再连它暴露的 OneBot WS。 */
      const snowLumaCfg = resolveSnowLumaConfig(core.runtime.db.botSetting);
      const snowLuma = startSnowLumaSupervisor(ctx, snowLumaCfg);
      const snowLumaWsUrl = `ws://127.0.0.1:${snowLumaCfg.port}/?access_token=${SNOWLUMA_WS_TOKEN}`;

      let socket: SocketLike | null = null;
      let disposed = false;
      let reconnectTimer: ReturnType<typeof setTimeout> | null = null;
      let reconnectBackoff = RECONNECT_BASE_MS;
      let warnedOffline = false;
      /** get_message 失败只 warn 一次（避免每条引用消息刷屏）。 */
      let quotedWarned = false;
      const selfIdRef: { current: string | null } = { current: null };
      const pending = new Map<string, { resolve(value?: unknown): void; reject(err: Error): void }>();
      let echoSeq = 0;

      const warnOfflineOnce = () => {
        if (warnedOffline) return;
        warnedOffline = true;
        ctx.logger?.warn?.("[as-one] bot channel offline; send dropped");
      };

      const rejectPending = (err: Error) => {
        for (const { reject } of pending.values()) reject(err);
        pending.clear();
      };

      const onOpen = () => {
        reconnectBackoff = RECONNECT_BASE_MS; // 连上后重置退避
        warnedOffline = false;
        ctx.logger?.info?.("[as-one] bot channel connected to SnowLuma OneBot WS");
      };

      /**
       * OneBot API 调用（走与 send 相同的 echo/pending 通道；send 忽略返回值）。
       * 连接不可用时 warn 一次后 reject。
       */
      const callApi = (action: string, params: Record<string, unknown>): Promise<unknown> =>
        new Promise((resolve, reject) => {
          if (!socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            reject(new Error("OneBot connection closed"));
            return;
          }
          const echo = `as-one-api-${++echoSeq}`;
          const payload = JSON.stringify({ action, params, echo });
          const timer = setTimeout(() => {
            pending.delete(echo);
            reject(new Error(`OneBot action ${action} timed out`));
          }, SEND_TIMEOUT_MS);
          pending.set(echo, {
            resolve: (value) => {
              clearTimeout(timer);
              resolve(value);
            },
            reject: (err) => {
              clearTimeout(timer);
              reject(err);
            },
          });
          try {
            socket!.send(payload);
          } catch (err) {
            pending.delete(echo);
            clearTimeout(timer);
            reject(err instanceof Error ? err : new Error(String(err)));
          }
        });

      /** 拉取被引用消息的文本（OneBot get_message）；失败返回 null（只 warn 一次）。 */
      const fetchQuoted = async (
        replyTo: string,
      ): Promise<{ text: string; userId: string; groupId?: string } | null> => {
        try {
          const resp = (await callApi("get_message", { message_id: replyTo })) as
            | { data?: { message?: unknown[]; user_id?: unknown; group_id?: unknown } }
            | null
            | undefined;
          const data = resp && typeof resp === "object" ? (resp as { data?: unknown }).data : null;
          if (!data || typeof data !== "object") return null;
          const d = data as { message?: unknown[]; user_id?: unknown; group_id?: unknown };
          const segs = Array.isArray(d.message) ? d.message : [];
          const { text } = parseSegments(segs, undefined);
          if (!text.trim()) return null;
          const userId =
            typeof d.user_id === "string" ? d.user_id : typeof d.user_id === "number" ? String(d.user_id) : "";
          const groupId =
            typeof d.group_id === "string" ? d.group_id : typeof d.group_id === "number" ? String(d.group_id) : undefined;
          return {
            text: text.length > MAX_QUOTED_TEXT ? `${text.slice(0, MAX_QUOTED_TEXT)}…` : text,
            userId,
            groupId,
          };
        } catch (err) {
          if (!quotedWarned) {
            quotedWarned = true;
            ctx.logger?.warn?.(
              `[as-one] bot channel get_message failed (reply ${replyTo}): ${err instanceof Error ? err.message : String(err)}`,
            );
          }
          return null;
        }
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
        // API 响应帧（带 echo）：只结算 send/callApi 的 pending，不再 emit。
        if (typeof obj.echo === "string" && pending.has(obj.echo)) {
          const p = pending.get(obj.echo)!;
          pending.delete(obj.echo);
          const ok = obj.status === "ok" && (obj.retcode === 0 || obj.retcode === undefined);
          if (ok) p.resolve(obj);
          else p.reject(new Error(`OneBot action failed: ${JSON.stringify(obj)}`));
          return;
        }
        const postType = obj.post_type;
        if (postType === "message") {
          const botFrame = toBotFrame(parsed, selfIdRef);
          if (!botFrame) return;
          // 引用回复：先经 OneBot get_message 拉被引用文本，拉到后随帧带给下游，
          // 让绑定会话知道用户在回复哪条消息（拉不到也照常 emit，只是没有引用上下文）。
          if (botFrame.replyTo !== undefined) {
            void fetchQuoted(botFrame.replyTo).then((q) => {
              if (q) {
                botFrame.quotedText = q.text;
                botFrame.quotedUserId = q.userId;
                if (q.groupId !== undefined) botFrame.quotedGroupId = q.groupId;
              }
              emitter.emit("asOne:bot-message", botFrame);
            });
          } else {
            emitter.emit("asOne:bot-message", botFrame);
          }
        } else if (postType === "notice" || postType === "request") {
          // notice/request 不 emit，只记日志（lead 契约修正 4）。
          ctx.logger?.info?.(`[as-one] bot channel ${postType} frame ignored`);
        }
      };

      const onClose = () => {
        socket = null;
        rejectPending(new Error("OneBot connection closed"));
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
        const ws = new MiniWebSocket(snowLumaWsUrl);
        socket = ws;
        ws.on("open", onOpen);
        ws.on("message", (m) => onMessage({ data: (m as { data: string }).data }));
        ws.on("close", onClose);
        ws.on("error", onError);
      };

      const channel: AsOneBotChannelService = {
        send(target: BotTarget, text: string): Promise<void> {
          if (!socket || socket.readyState !== SOCKET_OPEN) {
            warnOfflineOnce();
            return Promise.resolve(); // 连不上：warn 一次后 resolve，不 throw
          }
          const action = target.kind === "group" ? "send_group_msg" : "send_private_msg";
          const params =
            target.kind === "group"
              ? { group_id: target.id, message: [{ type: "text", data: { text } }] }
              : { user_id: target.id, message: [{ type: "text", data: { text } }] };
          const echo = `as-one-${++echoSeq}`;
          const payload = JSON.stringify({ action, params, echo });
          return new Promise<void>((resolve, reject) => {
            const timer = setTimeout(() => {
              pending.delete(echo);
              reject(new Error(`OneBot action ${action} timed out`));
            }, SEND_TIMEOUT_MS);
            pending.set(echo, {
              resolve: () => {
                clearTimeout(timer);
                resolve();
              },
              reject: (err) => {
                clearTimeout(timer);
                reject(err);
              },
            });
            try {
              socket!.send(payload);
            } catch (err) {
              pending.delete(echo);
              clearTimeout(timer);
              reject(err instanceof Error ? err : new Error(String(err)));
            }
          });
        },
        status(): { connected: boolean; qq: string | null } {
          return { connected: !!socket && socket.readyState === SOCKET_OPEN, qq: selfIdRef.current };
        },
        /**
         * 读取目标聊天最近消息（OneBot get_group_msg_history / get_friend_msg_history，只读）。
         * 连接不可用时 reject（callApi 语义；调用方降级为提示文案）。
         */
        async recentHistory(target: BotTarget, limit = 20): Promise<AsOneHistoryMessage[]> {
          const action = target.kind === "group" ? "get_group_msg_history" : "get_friend_msg_history";
          const params =
            target.kind === "group"
              ? { group_id: target.id, message_seq: 0, count: limit }
              : { user_id: target.id, message_seq: 0, count: limit };
          const resp = (await callApi(action, params)) as
            | { data?: { messages?: unknown[] } }
            | null
            | undefined;
          const data = resp && typeof resp === "object" ? (resp as { data?: unknown }).data : null;
          const list =
            data && typeof data === "object" && Array.isArray((data as { messages?: unknown }).messages)
              ? (data as { messages: unknown[] }).messages
              : [];
          return normalizeHistoryMessages(list, { limit });
        },
      };

      // setup 完成（WS 监听已装）：provide 两个服务（lead 契约修正 3）。
      ctx.provide("asOneBotChannel", channel);
      ctx.provide("asOneBotConfig", botConfig);
      connect();

      return () => {
        disposed = true;
        snowLuma.stop();
        if (reconnectTimer !== null) clearTimeout(reconnectTimer);
        for (const [type, listener] of [
          ["open", onOpen],
          ["message", onMessage],
          ["close", onClose],
          ["error", onError],
        ] as const) {
          socket?.off(type, listener);
        }
        socket?.close(); // 只断自己的 WS；SnowLuma 进程由本行 supervisor 负责停
        socket = null;
        rejectPending(new Error("OneBot connection closed"));
      };
    },
    "as-one-bot-channel",
  );
}
