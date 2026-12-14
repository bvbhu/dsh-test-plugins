/**
 * client 半 —— 面板数据层:把共享视图层的 invoke 桥接到宿主的 HTTP 路由。
 *
 * 共享页面(`@as-one/panel-ui`)只调 `invokePanel(method, ...args)`;这里在
 * 面板挂载前注入实现:`POST as-one/api/<method>`,body `{ args: [...] }`
 * (宿主半 src/panel-routes.ts 的 argsOf 接受该形状,也兼容裸数组与旧对象)。
 *
 * wire 形状:成功 `{ ok: true, value: T }`、失败 `{ ok: false, error: { code, message } }`;
 * 失败/网络/坏响应统一抛 AsOneApiError(code, message)。零 Node 类型。
 */

import { setPanelInvoker } from "@as-one/panel-ui";
import type { SessionCurrentRoute } from "@as-one/panel-ui";

/**
 * 本插件的 LLM provider id —— 与宿主半 `registerAdapter(["as-one"], …)` **逐字一致**。
 *
 * 这里刻意写常量而不是 import 宿主半的 `llm-adapter.ts`:client bundle 只该装
 * 浏览器代码,把 adapter(连带 @as-one/core 的网关类型与 node 语义)拖进来会让
 * client 包凭空变大,还多一条「构建期能看到 node 内置」的错觉。
 */
export const AS_ONE_PROVIDER_ID = "as-one";

export class AsOneApiError extends Error {
  readonly code: string;

  constructor(code: string, message: string) {
    super(message);
    this.name = "AsOneApiError";
    this.code = code;
  }
}

type WireOk<T> = { ok: true; value: T };
type WireFailure = { ok: false; error: { code: string; message: string } };
type WireResponse<T> = WireOk<T> | WireFailure;

/** 文档相对 URL(绝不 root-absolute),与宿主半的 exact 路由一一对应。 */
async function post<T>(method: string, args: unknown[]): Promise<T> {
  let res: Response;
  try {
    res = await fetch(`as-one/api/${method}`, {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ args }),
    });
  } catch {
    throw new AsOneApiError("network", "请求失败(网络错误)");
  }

  let json: unknown;
  try {
    json = await res.json();
  } catch {
    throw new AsOneApiError("bad-response", `响应不是合法 JSON(HTTP ${res.status})`);
  }

  const wire = json as WireResponse<T>;
  if (wire !== null && typeof wire === "object" && "ok" in wire) {
    if (wire.ok) return wire.value;
    const failure = wire as WireFailure;
    throw new AsOneApiError(
      failure.error?.code ?? "error",
      failure.error?.message ?? "As One API 错误",
    );
  }
  return json as T;
}

/**
 * 把共享视图层的数据通道接到本面板的 HTTP 路由。
 * 幂等:面板重新挂载时重复调用即可。
 */
export function bindPanelBridge(): void {
  setPanelInvoker((method, ...args) => post(method, args));
}

/** 某会话**当前请求**的真实模型(输入框内徽标用;查不到 → null)。 */
export function fetchSessionCurrentRoute(
  sessionId: string,
  model: string,
): Promise<SessionCurrentRoute | null> {
  return post<SessionCurrentRoute | null>("getSessionCurrentRoute", [sessionId, model]);
}

// ── 面板设置(侧栏显隐开关 / plugins.row.config 行配置页用) ──────────────

/** 面板设置读结果(只声明 client 需要的最小形状,完整契约见 panel/types.ts)。 */
export interface PanelSettingsRead {
  /** 键 → 字符串值(已按 SETTING_FIELDS 播种)。 */
  values: Record<string, string>;
}

/** bot 组设置读结果(与网关 setting 同库不同表;用户 m02265/m02331 定案)。 */
export interface PanelBotSettingsRead {
  values: Record<string, string>;
}

/**
 * 读面板设置(setting 表)。侧栏显隐开关在 apply 启动时调一次,
 * `ui.sidebar_enabled === "0"` 时不注册 sidebar.panellist 入口。
 */
export function fetchPanelSettings(): Promise<PanelSettingsRead> {
  return post<PanelSettingsRead>("getSettings", []);
}

/** 保存面板设置(仅提交 diff;未知键/越界会被宿主拒绝)。 */
export function savePanelSettings(values: Record<string, string>): Promise<unknown> {
  return post<unknown>("saveSettings", [values]);
}

/** 读 bot 组设置(bot_setting 表)。 */
export function fetchBotSettings(): Promise<PanelBotSettingsRead> {
  return post<PanelBotSettingsRead>("getBotSettings", []);
}

/** 保存 bot 组设置(bot_setting 表;宿主按 BOT_SETTING_FIELDS 校验)。 */
export function saveBotSettings(values: Record<string, string>): Promise<unknown> {
  return post<unknown>("saveBotSettings", [values]);
}
