/**
 * bot 分级 / 唤醒名单的**配置解析**（纯逻辑，不 import 任何 patch 行）。
 *
 * 用户 2026-11-29 定案：具体 QQ / 群号不再写死在代码种子里，统一由
 * `bot_setting` 表里的 JSON 数组字符串配置；同时保留旧逐键
 * `bot.tier.<scope>.<id>` / `bot.wakeup.enabled.<scope>.<id>` 读取兼容
 * （老部署升级后无需迁移即可继续工作）。
 *
 * 该函数被 bot-channel 行（运行时消费）与 panel 数据层（设置页编辑）共用，
 * 放在共享模块里避免两处解析逻辑漂移；不属于 patch 行，不违反 R1。
 */
import type { BotScope } from "./bot-channel-service.js";

/** 配置键（值均为 JSON 数组字符串，如 '["group:123"]' 或 '["123"]'）。 */
export const ASSISTANT_ROUTES_SETTING_KEY = "bot.tier.assistantRoutes";
export const DISABLED_WAKEUP_ROUTES_SETTING_KEY = "bot.wakeup.disabledRoutes";

/** 路由写法：`<scope>:<id>`（与 bot-bindings.json 的 route 一致）。 */
export interface BotRouteEntry {
  scope: BotScope;
  id: string;
}

/** 旧逐键显式值的前缀（兼容读取）。 */
export const TIER_EXPLICIT_PREFIX = "bot.tier.";
export const WAKEUP_EXPLICIT_PREFIX = "bot.wakeup.enabled.";

/** setting 读接口（botSetting 的最小投影）。 */
export interface BotSettingReader {
  get(key: string): { v?: string | null } | undefined;
  entries(prefix: string): Array<{ k: string; v: string | null }>;
}

/** 把 '{"scope":"group","id":"123"}' / 'group:123' / '123' 统一解析；scope 缺省 private。 */
export function parseRouteEntry(raw: unknown): BotRouteEntry | null {
  if (typeof raw === "string") {
    const text = raw.trim();
    if (text === "") return null;
    const m = /^(private|group):(.+)$/.exec(text);
    if (m) return { scope: m[1] as BotScope, id: m[2]!.trim() };
    return /^\d+$/.test(text) ? { scope: "private", id: text } : null;
  }
  if (raw && typeof raw === "object") {
    const obj = raw as Record<string, unknown>;
    const id = typeof obj.id === "string" ? obj.id.trim() : "";
    if (!id) return null;
    const scope = obj.scope === "group" ? "group" : "private";
    return { scope, id };
  }
  return null;
}

/** 读 JSON 数组字符串配置；非法 JSON / 非数组忽略（不拖垮 bot 行）。 */
export function readConfiguredRoutes(
  read: (key: string) => string | null | undefined,
  key: string,
): BotRouteEntry[] {
  const text = read(key);
  if (text === null || text === undefined || String(text).trim() === "") return [];
  try {
    const parsed: unknown = JSON.parse(String(text));
    if (!Array.isArray(parsed)) return [];
    const out: BotRouteEntry[] = [];
    const seen = new Set<string>();
    for (const raw of parsed) {
      const entry = parseRouteEntry(raw);
      if (!entry) continue;
      const k = `${entry.scope}:${entry.id}`;
      if (seen.has(k)) continue;
      seen.add(k);
      out.push(entry);
    }
    return out;
  } catch {
    return [];
  }
}

/** 序列化为面板字段值（规范化去空/去重）。 */
export function serializeRoutes(entries: BotRouteEntry[]): string {
  const seen = new Set<string>();
  const out: string[] = [];
  for (const e of entries) {
    if (!e.id) continue;
    const k = `${e.scope}:${e.id}`;
    if (seen.has(k)) continue;
    seen.add(k);
    out.push(`${e.scope}:${e.id}`);
  }
  return JSON.stringify(out);
}
