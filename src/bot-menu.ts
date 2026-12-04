/**
 * QQ 官方「自定义菜单」同步（task-102 G 项，用户 m25000 定案）。
 *
 * ## 为什么换成菜单
 * 用户 m25000 定案：单聊**改自定义菜单**（`PUT /v2/menu`），不再用指令面板
 * （`/v2/panels`）；面板要按 scope 各注册一份、还要占「最多 20 个面板」额度，
 * 而菜单是全局唯一的一份，正好适合「三条固定入口」的形态。
 *
 * ## 官方事实（lead 已核对，勿凭记忆改）
 * - `PUT /v2/menu`，5 QPM；body `{menu:{items:[...]}}`，items 最多 10 项；
 * - `name` ≤10 字符（中文算 2）；type ∈ switch | send_message | link | menu；
 * - switch 切换后 QQ 发消息、`message_scene.ext` 带 `<switch_id>=1`，关闭不携带；
 * - 错误码 40030013 超数量 / 40030014 类型非法 / 40030016 必填缺失 / 40030020 内容安全；
 * - **全局生效，不支持按用户区分**。
 *
 * ## 设计纪律（照抄 bot-command-panel 的成熟口径）
 * - **按需同步**：只在用户点「同步自定义菜单」时写（5 QPM 很紧，刷新页面不能写）；
 * - **指纹跳过**：写入时附备注，内容没变就整轮跳过，不烧额度；
 * - **fail-open**：任何一步失败只作为结果返回，绝不抛给调用方（菜单只是入口便利，
 *   用户仍可手打 `/list` `/总结`）；
 * - 不打印/不返回 token。
 *
 * 本模块不依赖宿主，纯逻辑 + 注入 fetch，可单测。
 */

import {
  buildGatewayMenu,
  menuBody,
  menuErrorOf,
  menuUrl,
  panelListUrl,
  panelUrl,
  parsePanelList,
  pickManagedPanel,
  QQBOT_MENU_MAX_ITEMS,
  QQBOT_PANEL_REMARK_PREFIX,
  QQBOT_PANEL_SCOPES,
} from "./bot-qqbot-protocol.js";
import type { QqbotMenuItem, QqbotPanelScope } from "./bot-qqbot-protocol.js";

/** JSON HTTP 请求的最小签名（与 bot-channel-row 的 fetchJson 同形，测试可注入假实现）。 */
export type MenuFetchJson = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
) => Promise<unknown>;

/** 菜单同步结果（面板/日志展示用，绝不含 token）。 */
export interface MenuSyncResult {
  /** updated = 写成功；unchanged = 指纹相同跳过；failed = 接口报错。 */
  status: "updated" | "unchanged" | "failed";
  /** 菜单项数。 */
  items: number;
  /** 失败原因（status=failed 才有）。 */
  error?: string;
}

/**
 * 同步一轮自定义菜单。
 *
 * @param deps.token 由调用方 ensureAccessToken 提供（缓存 + 提前刷新在那边）
 * @param deps.fingerprint 内容指纹；空串 = 强制重写（用户手动点同步时传空串即可）
 * @param deps.previousFingerprint 上次写成功时的指纹（由调用方持久化；相同则跳过）
 * @param deps.items 菜单项（缺省用 {@link buildGatewayMenu}，测试可注入）
 * @param deps.fetchJson 注入的 HTTP 实现
 */
export async function ensureGatewayMenu(deps: {
  token: string;
  /** 当前内容指纹；与 previousFingerprint 相同则跳过写。 */
  fingerprint: string;
  /** 上次成功写入时的指纹（空串 = 没记过，必然重写）。 */
  previousFingerprint: string;
  items?: readonly QqbotMenuItem[];
  fetchJson: MenuFetchJson;
}): Promise<MenuSyncResult> {
  const items = deps.items ?? buildGatewayMenu();
  // 指纹比对必须在发请求之前：5 QPM 很紧，没变化绝不能写。
  if (deps.fingerprint !== "" && deps.fingerprint === deps.previousFingerprint) {
    return { status: "unchanged", items: items.length };
  }
  try {
    const resp = await deps.fetchJson(menuUrl(), {
      method: "PUT",
      headers: { Authorization: `QQBot ${deps.token}`, "Content-Type": "application/json" },
      body: JSON.stringify(menuBody(items)),
    });
    const err = menuErrorOf(resp);
    if (err !== null) {
      throw new Error(`自定义菜单写入失败 ${err.code} ${err.message}`.trim());
    }
    return { status: "updated", items: items.length };
  } catch (err) {
    return {
      status: "failed",
      items: items.length,
      error: err instanceof Error ? err.message : String(err),
    };
  }
}

/**
 * 删除本插件托管过的**指令面板**（task-102 G 项：用户 m25000 定案「面板全部删除、
 * 不再注册」）。
 *
 * 关键坑（task-84 踩过）：`GET /v2/panels` **必须带 scope**，漏传会 40030011
 * 「生效场景不合法」，连列表都拿不到。
 *
 * 行为：逐 scope 列出 → 按 remark 前缀认领本插件的面板 → `DELETE /v2/panels/{id}`。
 * **只删自己认领的**（remark 前缀匹配），绝不碰用户在开放平台后台手工建的面板。
 * 每个 scope 的失败只落进自己的结果，不抛。
 */
export async function deleteManagedPanels(deps: {
  token: string;
  /** 要清理的 scope（缺省 c2c + group，与旧实现的注册范围一致）。 */
  scopes?: readonly QqbotPanelScope[];
  fetchJson: MenuFetchJson;
}): Promise<Array<{ scope: QqbotPanelScope; status: "deleted" | "none" | "failed"; deleted: number; error?: string }>> {
  const scopes = deps.scopes ?? QQBOT_PANEL_SCOPES;
  const out: Array<{ scope: QqbotPanelScope; status: "deleted" | "none" | "failed"; deleted: number; error?: string }> = [];
  for (const scope of scopes) {
    try {
      // scope 必传（task-84：漏传 40030011「生效场景不合法」）。
      const listResp = await deps.fetchJson(panelListUrl(scope), {
        method: "GET",
        headers: { Authorization: `QQBot ${deps.token}` },
      });
      const listErr = menuErrorOf(listResp);
      if (listErr !== null) throw new Error(`面板列表接口错误 ${listErr.code} ${listErr.message}`.trim());
      // 只删本插件托管的那块（remark 前缀认领），绝不碰用户手工建的。
      const page = parsePanelList(listResp);
      const managed = pickManagedPanel(page.panels, scope);
      if (managed === null) {
        out.push({ scope, status: "none", deleted: 0 });
        continue;
      }
      const resp = await deps.fetchJson(panelUrl(managed.id), {
        method: "DELETE",
        headers: { Authorization: `QQBot ${deps.token}` },
      });
      const err = menuErrorOf(resp);
      if (err !== null) throw new Error(`删除面板失败 ${err.code} ${err.message}`.trim());
      out.push({ scope, status: "deleted", deleted: 1 });
    } catch (err) {
      out.push({
        scope,
        status: "failed",
        deleted: 0,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return out;
}

/** 菜单项数量上限（导出让面板层做展示校验，避免调用方自己写死 10）。 */
export { QQBOT_MENU_MAX_ITEMS, QQBOT_PANEL_REMARK_PREFIX };
