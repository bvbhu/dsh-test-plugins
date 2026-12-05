/**
 * QQ 官方「自定义菜单 / 指令面板」**只读**读取（task-117，用户 m21111 / m21115 定案）。
 *
 * ## 为什么只剩读
 * 用户 m21111 定案：**写入已按定案移除** —— `PUT /v2/menu`、`DELETE /v2/panels`、
 * 菜单指纹（`menuRemark` / `MENU_FP_SETTING_KEY`）这些写路径全部删掉，菜单与指令面板
 * 改由用户在 **QQ 开发后台网页手动维护**；as-one 只读，用于设置页展示与「照配的做」。
 *
 * ## 读什么（平台事实，勿凭记忆改）
 * - `GET /v2/menu`：全局唯一一份自定义菜单；
 * - `GET /v2/panels?scope=<c2c|group|channel|dm>`：指令面板按 scope 各列一份，
 *   **scope 必传，漏传会 40030011**「生效场景不合法」（task-84 实测）。
 *
 * ## 设计纪律
 * - **fail-open**：顶层 menu 失败不抛（记进返回值），单个 scope 失败也只落进自己的
 *   `{scope, error}`，绝不拖垮整体（菜单只是入口便利，用户仍可手打 `/list` `/总结`）；
 * - **只发 GET**：本模块不产生任何写请求；`fetchJson` 由调用方注入（panel-host 的
 *   qqFetchJson / 测试假实现），本模块**不发真实网络、不读凭据**；
 * - `token` 与 `getToken` 两种入参都接（调用方两种都传）：有 token 直接用，否则
 *   `await getToken()`；两者都拿不到时整体 fail-open；
 * - **平台回读有损（已知，勿补偿勿报警）**：`GET /v2/panels` 回读的
 *   `panel.items[].name` 会剥掉前导 `/`（实际面板展示与点击填入都带 `/`）——
 *   展示层照原样显示，不做反向补 `/`；
 * - 绝不打印 / 不返回 token。
 *
 * 返回形状（panel/menu-read.ts 的 RawGatewayMenuRead 直接消费）：
 * ```ts
 * { menu: unknown,                       // GET /v2/menu 原始 body；失败 = { error }
 *   panels: Array<{ scope: string, resp?: unknown, error?: string }> }
 * ```
 *
 * 本模块不依赖宿主，纯逻辑 + 注入 fetch，可单测。
 */

import { menuErrorOf, menuUrl, panelListUrl, QQBOT_PANEL_SCOPES } from "./bot-qqbot-protocol.js";
import type { QqbotPanelScope } from "./bot-qqbot-protocol.js";

/** JSON HTTP 请求的最小签名（与 panel-host 的 qqFetchJson 同形，测试可注入假实现）。 */
export type MenuFetchJson = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
) => Promise<unknown>;

/** 单个 scope 的读取结果：成功带 resp，失败带 error（二者必居其一）。 */
export interface MenuPanelRead {
  scope: string;
  /** `GET /v2/panels?scope=` 的原始响应（可能是 `{records:[...]}` 或包一层 `data`）。 */
  resp?: unknown;
  /** 该 scope 读取失败的原因（不影响其它 scope）。 */
  error?: string;
}

/**
 * 只读读取一轮自定义菜单 + 各 scope 指令面板。
 *
 * @param deps.token 由调用方换好的 access_token（panel-host 在按钮点击时换取）
 * @param deps.getToken 回调式取 token（与 token 二选一生效；两者都传时 token 优先）
 * @param deps.fetchJson 注入的 HTTP 实现（本模块只对它发 GET）
 * @param deps.scopes 要列的面板 scope；缺省 c2c + group（与插件历史注册范围一致）
 */
export async function readGatewayMenu(deps: {
  token?: string;
  getToken?: () => Promise<string>;
  fetchJson: MenuFetchJson;
  scopes?: readonly string[];
}): Promise<{ menu: unknown; panels: MenuPanelRead[] }> {
  let token = typeof deps.token === "string" ? deps.token.trim() : "";
  if (token === "" && typeof deps.getToken === "function") {
    try {
      token = String((await deps.getToken()) ?? "").trim();
    } catch (err) {
      // getToken 抛错 = 拿不到授权：整体 fail-open，menu/panels 都记 error。
      const reason = err instanceof Error ? err.message : String(err);
      return {
        menu: { error: `取 token 失败：${reason}` },
        panels: [],
      };
    }
  }
  if (token === "") {
    return {
      menu: { error: "未提供 access_token（token / getToken 均缺失）" },
      panels: [],
    };
  }
  const headers = { Authorization: `QQBot ${token}` };
  // 顶层菜单：失败不抛（fail-open），把错误记进 menu 本身。
  let menu: unknown;
  try {
    menu = await deps.fetchJson(menuUrl(), { method: "GET", headers });
    const err = menuErrorOf(menu);
    if (err !== null) menu = { error: `菜单读取失败 ${err.code} ${err.message}`.trim() };
  } catch (err) {
    menu = { error: err instanceof Error ? err.message : String(err) };
  }
  // 面板：逐 scope 独立读取，单个失败只落自己的 error。
  const scopes = deps.scopes ?? QQBOT_PANEL_SCOPES;
  const panels: MenuPanelRead[] = [];
  for (const scope of scopes) {
    const s = String(scope).trim();
    try {
      // scope 必传（task-84：漏传 40030011「生效场景不合法」）。
      const resp = await deps.fetchJson(panelListUrl(s as QqbotPanelScope), {
        method: "GET",
        headers,
      });
      const err = menuErrorOf(resp);
      if (err !== null) panels.push({ scope: s, error: `面板列表接口错误 ${err.code} ${err.message}`.trim() });
      else panels.push({ scope: s, resp });
    } catch (err) {
      panels.push({ scope: s, error: err instanceof Error ? err.message : String(err) });
    }
  }
  return { menu, panels };
}
