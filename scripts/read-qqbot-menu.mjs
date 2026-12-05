#!/usr/bin/env node
/**
 * 只读脚本：读取当前 QQ 机器人上的**自定义菜单**与**指令面板**配置
 * （task-117，用户 m21111 / m21115 定案）。
 *
 * ## 背景
 * as-one 已**移除写菜单/面板的能力**（`PUT /v2/menu` / `DELETE /v2/panels` 全删），
 * 菜单与指令面板改由用户在 QQ 开发后台网页**手动维护**。本脚本只**读**，用于
 * 核对线上配置、给「照配的做」提供事实依据。
 *
 * **只发 GET**：GET /v2/menu + GET /v2/panels?scope=<c2c|group>（scope 必传，
 * 漏传会 40030011）。任何写请求（PUT/DELETE/POST 到菜单接口）都不允许，也不存在。
 *
 * ## 凭据与安全
 * - appId / secret 从 `as-one.db` 的 `bot_setting` 表读
 *   （`bot.channel.qqbot.appId` / `bot.channel.qqbot.secret`），与其它脚本同口径；
 * - 先用 appId+secret 换 access_token（POST /app/getAppAccessToken，授权用）；
 * - **绝不打印** secret / token / AK / SK（token 只进 Authorization 头）。
 *
 * ## 用法
 *   node scripts/read-qqbot-menu.mjs              # 读默认库 ~/.as-one/as-one.db
 *   node scripts/read-qqbot-menu.mjs --db <路径>  # 指定库路径
 *   node scripts/read-qqbot-menu.mjs --json       # 原始 JSON 一并输出（仍不含 token）
 *
 * ## 输出示例
 *   自定义菜单（GET /v2/menu）：3 项
 *     [send_message] 会话列表 → /列表
 *     [send_message] 会话总结 → /总结
 *     [switch] 通知开关 → notify=0
 *   指令面板（GET /v2/panels）：
 *     scope=c2c：2 个面板
 *       remark="..." name="常用指令" items=3
 *         - /列表 (send_message)
 *         - /总结 (send_message)
 *     scope=group：读取失败 40030011 生效场景不合法
 *   ⚠ 已知平台行为：/v2/panels 回读的 panel.items[].name 会剥掉前导 `/`
 *     （实际面板展示与点击填入都带 `/`）——本脚本照原样显示，不补偿。
 */

import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";

const API_BASE = "https://api.bot.qq.com";
const TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
const SCOPES = ["c2c", "group"];

function argOf(name, fallback) {
  const i = process.argv.indexOf(name);
  return i >= 0 && process.argv[i + 1] ? process.argv[i + 1] : fallback;
}

const showJson = process.argv.includes("--json");
const dbPath = argOf("--db", join(homedir(), ".as-one", "as-one.db"));
if (!existsSync(dbPath)) {
  console.error(`✗ 找不到库：${dbPath}`);
  process.exit(2);
}

const db = new DatabaseSync(dbPath, { readOnly: true });
db.exec("PRAGMA busy_timeout = 5000;");
const readSetting = (key) => {
  const row = db.prepare("SELECT v FROM bot_setting WHERE k = ?").get(key);
  return row === undefined ? "" : String(row.v ?? "").trim();
};
const appId = readSetting("bot.channel.qqbot.appId");
const secret = readSetting("bot.channel.qqbot.secret");
db.close();
if (appId === "" || secret === "") {
  console.error("✗ 未配置机器人凭据（bot_setting.bot.channel.qqbot.appId / secret）");
  process.exit(2);
}

/** 换 access_token（授权用；失败直接退出，绝不打印 secret）。 */
async function fetchToken() {
  const resp = await fetch(TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, clientSecret: secret }),
  });
  const body = await resp.json();
  // ⚠️ 字段名是**下划线** `access_token`（官方 `getAppAccessToken` 响应形状），
  // 不是驼峰。这里与 `src/bot-qqbot-protocol.ts:532 parseAccessTokenResponse` 保持一致。
  const token = typeof body?.access_token === "string" ? body.access_token : "";
  if (token === "") {
    console.error(`✗ 换 access_token 失败：${JSON.stringify({ code: body?.code ?? resp.status })}`);
    process.exit(2);
  }
  return token;
}

/** 只读 GET（脚本里唯一的请求出口）。 */
async function getJson(url, token) {
  const resp = await fetch(url, { method: "GET", headers: { Authorization: `QQBot ${token}` } });
  return resp.json();
}

/** err_code / errcode 统一取（未置于 2xx 时也可能带）。 */
function errorOf(body) {
  if (body === null || typeof body !== "object") return null;
  const code = typeof body.err_code === "number" ? body.err_code : typeof body.errcode === "number" ? body.errcode : undefined;
  if (code === undefined) return null;
  return { code, message: typeof body.err_message === "string" ? body.err_message : typeof body.message === "string" ? body.message : "" };
}

/** 菜单 items 挖掘（容忍 menu.items / data.menu.items / data.items）。 */
function menuItemsOf(body) {
  if (body === null || typeof body !== "object") return [];
  for (const c of [body.menu, body.menu?.items, body.data, body.data?.menu, body.data?.items]) {
    if (Array.isArray(c)) return c;
    if (c && typeof c === "object" && Array.isArray(c.items)) return c.items;
  }
  return [];
}

function describeMenuItem(item) {
  const name = typeof item?.name === "string" ? item.name : "（未命名）";
  const type = typeof item?.type === "string" ? item.type : "unknown";
  let detail = "";
  if (type === "send_message") detail = typeof item?.send_message === "string" ? item.send_message : (typeof item?.send_message?.content === "string" ? item.send_message.content : "");
  else if (type === "switch") detail = item?.switch?.switch_id ? `${item.switch.switch_id}=${item.switch.default === true ? "1" : "0"}` : (item?.switch ? `default=${item.switch.default === true ? "1" : "0"}` : "");
  else if (type === "link") detail = typeof item?.link === "string" ? item.link : (typeof item?.link?.url === "string" ? item.link.url : "");
  return `[${type}] ${name}${detail === "" ? "" : ` → ${detail}`}`;
}

function panelRecordsOf(body) {
  const root = body && typeof body === "object" ? body : {};
  const list = Array.isArray(root.records) ? root.records : Array.isArray(root.data?.records) ? root.data.records : [];
  return list.filter((r) => r && typeof r === "object");
}

const token = await fetchToken();

// 1. 自定义菜单
const menuBody = await getJson(`${API_BASE}/v2/menu`, token);
const menuErr = errorOf(menuBody);
const items = menuItemsOf(menuBody);
console.log(`自定义菜单（GET /v2/menu）：${menuErr !== null ? `读取失败 ${menuErr.code} ${menuErr.message}` : `${items.length} 项`}`);
for (const item of items) console.log(`  ${describeMenuItem(item)}`);
if (showJson && menuErr === null) console.log(`  raw: ${JSON.stringify(menuBody)}`);

// 2. 各 scope 指令面板
console.log(`指令面板（GET /v2/panels）：`);
for (const scope of SCOPES) {
  const body = await getJson(`${API_BASE}/v2/panels?scope=${scope}`, token);
  const err = errorOf(body);
  if (err !== null) {
    console.log(`  scope=${scope}：读取失败 ${err.code} ${err.message}`);
    continue;
  }
  const records = panelRecordsOf(body);
  console.log(`  scope=${scope}：${records.length} 个面板`);
  for (const rec of records) {
    const panel = rec.panel && typeof rec.panel === "object" ? rec.panel : {};
    const remark = typeof rec.remark === "string" ? rec.remark : typeof panel.remark === "string" ? panel.remark : "";
    const name = typeof panel.name === "string" ? panel.name : "";
    const innerItems = Array.isArray(panel.items) ? panel.items : [];
    console.log(`    remark=${remark === "" ? "（无）" : remark}${name === "" ? "" : ` name="${name}"`} items=${innerItems.length}`);
    for (const item of innerItems) console.log(`      - ${describeMenuItem(item)}`);
  }
  if (showJson) console.log(`    raw: ${JSON.stringify(body)}`);
}

console.log("⚠ 已知平台行为：/v2/panels 回读的 panel.items[].name 会剥掉前导 /（实际面板展示与点击填入都带 /）——本脚本照原样显示，不补偿。");
