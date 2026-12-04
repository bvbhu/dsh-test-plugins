/**
 * QQ 官方「指令面板」同步（task-71 B 项，用户 m19811 定案）。
 *
 * 平台事实（官方文档，逐字核对过，别凭记忆改）：
 * - 平台**没有**「注册单条指令」的接口，只有「指令面板」`/v2/panels`（c2c/group/channel/dm）；
 * - 面板元素 type=command 的 onClick 只是把 `name` 填进输入框，真正的解析仍在
 *   `src/bot-notify-binding.ts` 的 `parseBindingCommand`；
 * - 面板是**平台侧状态**，唯一真源是开放平台后台/接口，不是 `bot-bindings.json`；
 * - 写接口限 10 QPM，且同一面板并发操作会报 40030009，所以**必须**先比对再写。
 *
 * 因此这里做的是「把本地指令表投影成平台面板」：
 * - 内容由绑定表**派生**（`buildCommandPanelItems`），顺序稳定；
 * - 用 `remark` 前缀认领本插件托管的那块面板（`pickManagedPanel`），只改自己创建的，
 *   绝不碰用户在开放平台后台手工配的菜单/面板；
 * - 指纹（绑定表 mtime+size）写进 remark，没变化就整轮跳过写请求。
 *
 * 全程 fail-open：任何一步失败只作为结果返回，绝不抛给调用方（面板只是入口便利，
 * 指令解析照旧可用）。本模块不依赖宿主，可单测。
 */

import {
  buildCommandPanelItems,
  panelBody,
  panelCreateUrl,
  panelErrorOf,
  panelListUrl,
  panelRemark,
  panelUrl,
  parsePanelList,
  pickManagedPanel,
  QQBOT_PANEL_MAX_PANELS,
  QQBOT_PANEL_SCOPES,
} from "./bot-qqbot-protocol.js";
import type { QqbotPanelScope } from "./bot-qqbot-protocol.js";

/** JSON HTTP 请求的最小签名（与 bot-channel-row 里的 fetchJson 同形，测试可注入假实现）。 */
export type PanelFetchJson = (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
) => Promise<unknown>;

/** 指令面板同步结果（面板/日志展示用，绝不含 token）。 */
export interface CommandPanelSyncResult {
  scope: QqbotPanelScope;
  /** updated = 内容有变化并写过；unchanged = 指纹相同跳过；failed = 接口报错。 */
  status: "updated" | "unchanged" | "failed";
  /** 面板元素数（items）。 */
  items: number;
  /** 失败原因（status=failed 才有）。 */
  error?: string;
}

/**
 * 同步一轮面板（c2c + group 两块）。
 * - `token` 由调用方的 ensureAccessToken 提供（缓存 + 提前刷新都在那边）；
 * - `fingerprint` 是绑定表指纹；空串 = 每次都重写（强制刷新用），非空且与面板
 *   remark 一致则跳过写请求；
 * - 任何失败只落进结果数组，不抛。
 */
export async function ensureCommandPanels(deps: {
  token: string;
  /** 绑定表（route/session/mode）。 */
  bindings: ReadonlyArray<{ route: string; session: string; mode?: string }>;
  /** 完整 session id → 标题（读不到返回空串，面板里回落 id 短串）。 */
  titleOf: (sessionId: string) => string;
  /** 绑定表指纹（mtime+size）；空串 = 每次都重写。 */
  fingerprint: string;
  /** 要同步哪几块（缺省 c2c + group）。 */
  scopes?: readonly QqbotPanelScope[];
  fetchJson: PanelFetchJson;
}): Promise<CommandPanelSyncResult[]> {
  const scopes = deps.scopes ?? QQBOT_PANEL_SCOPES;
  const items = buildCommandPanelItems({ bindings: deps.bindings, titleOf: deps.titleOf });

  // 先列一遍现有面板：既拿「托管面板 id」，也判断是否撞 20 个上限。
  // 官方列表接口 scope 必传（task-84 实测漏传 40030011），所以按每个 scope 单独查。
  const pages = new Map<QqbotPanelScope, ReturnType<typeof parsePanelList> | null>();
  const failedListReason = new Map<QqbotPanelScope, string>();
  for (const scope of scopes) {
    try {
      const listResp = await deps.fetchJson(panelListUrl(scope), {
        method: "GET",
        headers: { Authorization: `QQBot ${deps.token}` },
      });
      const listErr = panelErrorOf(listResp);
      if (listErr !== null) {
        throw new Error(`面板列表接口错误 ${listErr.code} ${listErr.message}`.trim());
      }
      pages.set(scope, parsePanelList(listResp));
    } catch (err) {
      const reason = err instanceof Error ? err.message : String(err);
      // 单个 scope 列表失败只影响自己，另一个 scope 照常同步（官方按 scope 过滤）。
      pages.set(scope, null);
      failedListReason.set(scope, reason);
    }
  }

  const results: CommandPanelSyncResult[] = [];
  for (const scope of scopes) {
    const listError = failedListReason.get(scope);
    if (listError !== undefined) {
      results.push({ scope, status: "failed", items: items.length, error: listError });
      continue;
    }
    const page = pages.get(scope)!;
    const remark = panelRemark(scope, deps.fingerprint);
    const managed = pickManagedPanel(page.panels, scope);
    try {
      if (managed !== null && deps.fingerprint !== "" && managed.remark === remark) {
        results.push({ scope, status: "unchanged", items: items.length });
        continue;
      }
      const body = JSON.stringify(panelBody(scope, items, remark));
      if (managed !== null) {
        const resp = await deps.fetchJson(panelUrl(managed.id), {
          method: "PUT",
          headers: { Authorization: `QQBot ${deps.token}`, "Content-Type": "application/json" },
          body,
        });
        const err = panelErrorOf(resp);
        if (err !== null) throw new Error(`修改面板失败 ${err.code} ${err.message}`.trim());
        results.push({ scope, status: "updated", items: items.length });
        continue;
      }
      // 没有托管面板：先看总数，别撞「最多 20 个」被 40030013 拒（本插件只该占 2 个）。
      if (page.total >= QQBOT_PANEL_MAX_PANELS) {
        results.push({
          scope,
          status: "failed",
          items: items.length,
          error: `已有 ${page.total} 个指令面板（上限 ${QQBOT_PANEL_MAX_PANELS}），请先在开放平台删掉不用的再试`,
        });
        continue;
      }
      const resp = await deps.fetchJson(panelCreateUrl(), {
        method: "POST",
        headers: { Authorization: `QQBot ${deps.token}`, "Content-Type": "application/json" },
        body,
      });
      const err = panelErrorOf(resp);
      if (err !== null) throw new Error(`创建面板失败 ${err.code} ${err.message}`.trim());
      results.push({ scope, status: "updated", items: items.length });
    } catch (err) {
      results.push({
        scope,
        status: "failed",
        items: items.length,
        error: err instanceof Error ? err.message : String(err),
      });
    }
  }
  return results;
}
