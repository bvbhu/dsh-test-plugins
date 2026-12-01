/**
 * 面板运行坐标（用户 2026-12-01 定案，batch3 §C1）。
 *
 * ## 为什么需要这个文件
 * yunzai 那边的转发插件（`~/.as-one/runtimes/yunzai/app/plugins/asone-chat`）
 * 需要知道 as-one 的聊天接口在哪个地址、带什么 token。它们**不在同一个进程**，
 * 也没有共享的 Cordis 服务，所以只能靠一个落盘坐标文件握手：
 *
 *   ~/.as-one/panel-runtime.json
 *   { "baseUrl": "http://127.0.0.1:<port>", "chatPath": "/as-one/api/bot/chat",
 *     "token": "<bot.api.token 或空>", "updatedAt": "ISO" }
 *
 * ## 地址从哪来（用户定案：拿不到就 null + warn，插件侧回落自己的配置）
 * 顺序：显式传入的 `webUrl`（宿主注入）→ 环境变量 `DSH_WEB_URL`。
 * 都拿不到 → `baseUrl: null` 并 warn 一次 —— **不猜端口**（猜错等于静默连不上）。
 *
 * ## 什么时候重写
 * 启动/重载各写一次；token 或 baseUrl 变化时再写（见 {@link shouldRewriteRuntime}）。
 * 不变就不动文件，避免每次启动都制造无意义的 mtime 变化。
 */
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, join } from "node:path";
import { asOneHome } from "./bot-bindings.js";

/** 聊天接口路径（与 bot-chat-row 的 CHAT_API_PATH 同一口径）。 */
export const PANEL_CHAT_PATH = "/as-one/api/bot/chat";

/** 坐标文件名（相对于 as-one 主目录）。 */
export const PANEL_RUNTIME_FILENAME = "panel-runtime.json";

/** 落盘内容。 */
export interface PanelRuntime {
  /** 面板基址；null = 拿不到（调用方应回落自己的配置）。 */
  baseUrl: string | null;
  chatPath: string;
  /** 聊天接口 token（`bot.api.token`；未配置为空串）。 */
  token: string;
  /** 写入时间（ISO）。 */
  updatedAt: string;
}

/** 坐标文件绝对路径。 */
export function panelRuntimePath(env: NodeJS.ProcessEnv = process.env): string {
  return join(asOneHome(env), PANEL_RUNTIME_FILENAME);
}

/**
 * 解析面板基址：
 * 1. 显式传入的 `webUrl`（宿主 `webApp.getAdvertisedUrl()` 一类）；
 * 2. 环境变量 `DSH_WEB_URL`；
 * 3. 都没有 → null（**不猜端口**）。
 *
 * 只接受 http(s) 且带主机名的串，其它一律当拿不到（防脏值写进坐标文件）。
 */
export function resolvePanelBaseUrl(
  webUrl?: string | null,
  env: NodeJS.ProcessEnv = process.env,
): string | null {
  const candidates = [String(webUrl ?? "").trim(), String(env.DSH_WEB_URL ?? "").trim()];
  for (const raw of candidates) {
    if (raw === "") continue;
    try {
      const url = new URL(raw);
      if (url.protocol !== "http:" && url.protocol !== "https:") continue;
      if (url.hostname === "") continue;
      // 去掉末尾斜杠，调用方直接拼 `baseUrl + chatPath`。
      return `${url.protocol}//${url.host}`;
    } catch {
      continue; // 非法 URL 跳过，继续看下一个来源
    }
  }
  return null;
}

/**
 * 组装坐标对象（纯函数，便于单测）。
 * `updatedAt` 缺省用当前时间。
 */
export function buildPanelRuntime(a: {
  baseUrl: string | null;
  token?: string;
  chatPath?: string;
  now?: Date;
}): PanelRuntime {
  return {
    baseUrl: a.baseUrl,
    chatPath: a.chatPath ?? PANEL_CHAT_PATH,
    token: String(a.token ?? "").trim(),
    updatedAt: (a.now ?? new Date()).toISOString(),
  };
}

/**
 * 是否需要重写：只有 baseUrl / chatPath / token 变化时才写。
 * `updatedAt` 不参与比较（它每次都会变）。
 */
export function shouldRewriteRuntime(
  previous: PanelRuntime | null | undefined,
  next: PanelRuntime,
): boolean {
  if (!previous) return true;
  return (
    previous.baseUrl !== next.baseUrl ||
    previous.chatPath !== next.chatPath ||
    previous.token !== next.token
  );
}

/** 读现有坐标文件（缺失/坏 JSON → null，绝不抛）。 */
export function readPanelRuntime(env: NodeJS.ProcessEnv = process.env): PanelRuntime | null {
  try {
    const raw = readFileSync(panelRuntimePath(env), "utf8");
    const parsed = JSON.parse(raw) as unknown;
    if (!parsed || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const r = parsed as Record<string, unknown>;
    return {
      baseUrl: typeof r.baseUrl === "string" && r.baseUrl !== "" ? r.baseUrl : null,
      chatPath: typeof r.chatPath === "string" && r.chatPath !== "" ? r.chatPath : PANEL_CHAT_PATH,
      token: typeof r.token === "string" ? r.token : "",
      updatedAt: typeof r.updatedAt === "string" ? r.updatedAt : "",
    };
  } catch {
    return null;
  }
}

/**
 * 从设置表读聊天接口 token（`bot.api.token`；未配置 = 空串）。
 * 读不到也返回空串 —— 空 token 在 bot-chat 侧表示「仅回环地址」这一道边界。
 */
export function readBotApiToken(
  getSetting?: (key: string) => string | null | undefined,
): string {
  try {
    return String(getSetting?.("bot.api.token") ?? "").trim();
  } catch {
    return "";
  }
}

/**
 * 写坐标文件（变才写）。返回 `{ written, runtime }` 便于调用方决定是否打日志。
 *
 * 失败只 warn 不抛 —— 写不出坐标文件最坏结果是 yunzai 侧回落自己的配置，
 * 不该把插件启动拖垮。
 */
export function writePanelRuntimeIfChanged(
  runtime: PanelRuntime,
  a: { env?: NodeJS.ProcessEnv; logger?: { info?(m: string): void; warn?(m: string): void } } = {},
): { written: boolean; runtime: PanelRuntime } {
  const env = a.env ?? process.env;
  const previous = readPanelRuntime(env);
  if (!shouldRewriteRuntime(previous, runtime)) {
    return { written: false, runtime: previous ?? runtime };
  }
  try {
    const file = panelRuntimePath(env);
    mkdirSync(dirname(file), { recursive: true });
    // ⚠️ 必须 UTF-8 无 BOM：yunzai 侧用 JSON.parse 直接读，BOM 会让它解析失败。
    writeFileSync(file, `${JSON.stringify(runtime, null, 2)}\n`, { encoding: "utf8" });
    return { written: true, runtime };
  } catch (err) {
    a.logger?.warn?.(
      `[as-one] 面板运行坐标写入失败（yunzai 侧将回落自己的配置）：${
        err instanceof Error ? err.message : String(err)
      }`,
    );
    return { written: false, runtime };
  }
}
