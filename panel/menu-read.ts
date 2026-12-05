/**
 * QQ 自定义菜单 / 指令面板读取结果的**纯投影**（用户 m21111 / m21115 定案）。
 *
 * ## 为什么单独一个纯函数
 * as-one 已**移除写菜单/面板的能力**（`PUT /v2/menu` / `DELETE /v2/panels` 全部删掉），
 * 菜单与指令面板改由用户在 QQ 开发后台网页**手动配置**；设置页只**读**，用于展示与
 * 「照配的做」。读回来的原始 JSON 字段形态由平台决定（menu items 的 `send_message`
 * 是字符串、`switch` 是对象；面板列表 `records[].panel.*` 嵌套），这里统一收窄成
 * 一份稳定形状给 UI 用，且**绝不抛**：字段缺失就按空处理，读失败由调用方给的 error
 * 传进来（不在这里吞掉）。
 *
 * 纯函数、零依赖、可在 node 环境单测（`panel/menu-read.test.ts`）。
 */
import type { GatewayMenuItemView, GatewayPanelView, GatewayPanelsByScope } from "./types.js";

/** `readGatewayMenu` 返回的原始形状（宿主侧拿到后直接丢给这里；字段全部按 unknown 收窄）。 */
export interface RawGatewayMenuRead {
  /** `GET /v2/menu` 的原始响应（可能是 `{menu:{items}}` 或 `{data:{menu:{items}}}`）。 */
  menu?: unknown;
  /** 各 scope 的 `GET /v2/panels?scope=` 原始响应（每项 {scope, resp} 或 {scope, error}）。 */
  panels?: ReadonlyArray<{ scope?: unknown; resp?: unknown; error?: unknown }>;
}

function asRecord(value: unknown): Record<string, unknown> | null {
  return value !== null && typeof value === "object" && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/** 从 GET /v2/menu 的响应里挖出 items 数组（容忍 `menu.items` / `data.menu.items` / `data.items`）。 */
function extractMenuItems(resp: unknown): unknown[] {
  const root = asRecord(resp);
  if (root === null) return [];
  const candidates: unknown[] = [root.menu, asRecord(root.menu)?.items, root.data, asRecord(root.data)?.menu, asRecord(root.data)?.items];
  for (const candidate of candidates) {
    if (Array.isArray(candidate)) return candidate;
    const rec = asRecord(candidate);
    if (rec !== null && Array.isArray(rec.items)) return rec.items;
  }
  return [];
}

/** 单个菜单项 → 只读投影；缺 name 的项仍然展示（用「（未命名）」占位，不猜名字）。 */
function toMenuItemView(raw: unknown): GatewayMenuItemView | null {
  const rec = asRecord(raw);
  if (rec === null) return null;
  const name = typeof rec.name === "string" ? rec.name : "";
  const type = typeof rec.type === "string" ? rec.type : "";
  let detail = "";
  if (type === "send_message") {
    // 平台实测（2026-12-04 m27000）`send_message` 是**字符串**；兼容对象 `{content}`。
    if (typeof rec.send_message === "string") detail = rec.send_message;
    else {
      const sm = asRecord(rec.send_message);
      if (sm !== null && typeof sm.content === "string") detail = sm.content;
    }
  } else if (type === "switch") {
    const sw = asRecord(rec.switch);
    if (sw !== null) {
      const switchId = typeof sw.switch_id === "string" ? sw.switch_id : "";
      const def = sw.default === true ? "1" : "0";
      detail = switchId === "" ? `default=${def}` : `${switchId}=${def}`;
    }
  } else if (type === "link") {
    if (typeof rec.link === "string") detail = rec.link;
    else {
      const link = asRecord(rec.link);
      if (link !== null && typeof link.url === "string") detail = link.url;
    }
  }
  return { name: name === "" ? "（未命名）" : name, type: type === "" ? "unknown" : type, detail };
}

/** 自定义菜单响应 → { count, items }（绝不抛；空/坏 → 0 项）。 */
export function projectGatewayMenu(resp: unknown): { count: number; items: GatewayMenuItemView[] } {
  const items = extractMenuItems(resp)
    .map(toMenuItemView)
    .filter((v): v is GatewayMenuItemView => v !== null);
  return { count: items.length, items };
}

/** 面板列表响应里的 records → 只读投影（取 panel_id / remark / panel.name / items 数）。 */
function extractPanelRecords(resp: unknown): Record<string, unknown>[] {
  const root = asRecord(resp);
  if (root === null) return [];
  const list = Array.isArray(root.records) ? root.records : [];
  return list.map(asRecord).filter((r): r is Record<string, unknown> => r !== null);
}

function toPanelView(raw: Record<string, unknown>): GatewayPanelView | null {
  const id = typeof raw.panel_id === "string" ? raw.panel_id : "";
  if (id === "") return null;
  const embedded = asRecord(raw.panel);
  const remark =
    typeof raw.remark === "string"
      ? raw.remark
      : embedded !== null && typeof embedded.remark === "string"
        ? embedded.remark
        : "";
  const name = embedded !== null && typeof embedded.name === "string" ? embedded.name : "";
  const items = embedded !== null && Array.isArray(embedded.items) ? embedded.items.length : 0;
  return { id, remark, name, itemCount: items };
}

/**
 * 汇总各 scope 面板读取结果 → 面板视图数组。
 * 每项要么 `{scope, resp}`（成功）要么 `{scope, error}`（该 scope 读失败）：
 * 失败只落在本 scope 的 error 上，不影响其它 scope（也绝不伪造条数）。
 */
export function projectGatewayPanels(
  panels: RawGatewayMenuRead["panels"],
): GatewayPanelsByScope[] {
  const out: GatewayPanelsByScope[] = [];
  for (const entry of panels ?? []) {
    const rec = asRecord(entry);
    if (rec === null) continue;
    const scope = typeof rec.scope === "string" && rec.scope !== "" ? rec.scope : "unknown";
    if (typeof rec.error === "string" && rec.error !== "") {
      out.push({ scope, count: 0, items: [], error: rec.error });
      continue;
    }
    const items = extractPanelRecords(rec.resp)
      .map(toPanelView)
      .filter((v): v is GatewayPanelView => v !== null);
    out.push({ scope, count: items.length, items });
  }
  return out;
}
