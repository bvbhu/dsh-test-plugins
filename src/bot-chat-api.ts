/**
 * 聊天 HTTP 接口（as-one 半边）—— 用户 2026-12-01 定案（batch2 §三.1）。
 *
 * 双机器人并存：bot-channel 行只连 dsh 机器人（`bot.channel.qqbot.*`，助理用）；
 * yunzai 机器人（1905667918）负责聊天，yunzai 侧插件调用本机接口：
 *
 *   POST /as-one/api/bot/chat
 *   body: { bot:"yunzai", target:{kind:"private"|"group", id}, userId, text }
 *   返回: { ok:true, reply } | { ok:false, error }
 *
 * **最小鉴权（不能裸奔）**：仅接受回环地址（127.0.0.1 / ::1 / ::ffff:127.0.0.1）；
 * 若 bot_setting 配了 `bot.api.token`，还要求请求头 `x-as-one-bot-token` 与之相等。
 * 无 token 时只剩「本机进程」这一道边界（与 DSH 面板同端口，外网不可达）。
 */
import type { AsOneBotFrame } from "./bot-channel-service.js";

/** 接口请求体（解析后的强类型）。 */
export interface BotChatRequest {
  bot: "dsh" | "yunzai";
  target: { kind: "private" | "group"; id: string };
  userId: string;
  text: string;
}

/** 解析请求体：字段缺失/非法一律给出明确错误（不猜）。 */
export function parseBotChatRequest(raw: unknown): { ok: true; request: BotChatRequest } | { ok: false; error: string } {
  if (!raw || typeof raw !== "object" || Array.isArray(raw)) {
    return { ok: false, error: "请求体必须是 JSON 对象" };
  }
  const body = raw as Record<string, unknown>;
  const bot = body.bot;
  if (bot !== "dsh" && bot !== "yunzai") {
    return { ok: false, error: "bot 必须是 \"dsh\" 或 \"yunzai\"" };
  }
  const targetRaw = body.target;
  if (!targetRaw || typeof targetRaw !== "object" || Array.isArray(targetRaw)) {
    return { ok: false, error: "缺少 target" };
  }
  const t = targetRaw as Record<string, unknown>;
  const kind = t.kind;
  if (kind !== "private" && kind !== "group") {
    return { ok: false, error: "target.kind 必须是 \"private\" 或 \"group\"" };
  }
  const id = typeof t.id === "string" ? t.id.trim() : typeof t.id === "number" ? String(t.id) : "";
  if (id === "") return { ok: false, error: "target.id 不能为空" };
  const text = typeof body.text === "string" ? body.text.trim() : "";
  if (text === "") return { ok: false, error: "text 不能为空" };
  const userId = typeof body.userId === "string" ? body.userId.trim() : typeof body.userId === "number" ? String(body.userId) : id;
  return { ok: true, request: { bot, target: { kind, id }, userId: userId === "" ? id : userId, text } };
}

/** 是否回环地址（含 IPv4-mapped IPv6）。 */
export function isLoopbackRemote(addr: string | undefined | null): boolean {
  const a = String(addr ?? "").trim();
  return a === "127.0.0.1" || a === "::1" || a === "::ffff:127.0.0.1";
}

/** 鉴权结果。 */
export interface BotChatAuthResult {
  ok: boolean;
  status: number;
  error?: string;
}

/**
 * 最小鉴权：回环地址必查；配置了 `bot.api.token` 时校验请求头。
 * token 未配置 → 仅回环（本机进程）边界，文档已注明。
 */
export function checkBotChatAuth(a: {
  remoteAddress: string | undefined | null;
  tokenHeader: string | undefined;
  configuredToken: string;
}): BotChatAuthResult {
  if (!isLoopbackRemote(a.remoteAddress)) {
    return { ok: false, status: 403, error: "仅允许本机回环地址访问" };
  }
  const configured = String(a.configuredToken ?? "").trim();
  if (configured !== "") {
    if (String(a.tokenHeader ?? "") !== configured) {
      return { ok: false, status: 401, error: "鉴权失败：x-as-one-bot-token 不匹配" };
    }
  }
  return { ok: true, status: 200 };
}

/** 请求体 → 入站帧（bot 标记为 yunzai；segments 只有 text 段）。 */
export function chatFrameOf(request: BotChatRequest): AsOneBotFrame {
  return {
    messageType: request.target.kind,
    targetId: request.target.id,
    userId: request.userId,
    text: request.text,
    segments: [{ type: "text", data: { text: request.text } }],
    atBot: request.target.kind === "group",
    raw: request,
    bot: request.bot,
  };
}
