#!/usr/bin/env node
/**
 * 签到 → 更新模型列表 → 筛免费模型（一次性完成）。
 *
 * 流程（顺序即用户口径：签到在前，目录在后 —— 签到会真的加积分，
 * 目录拉取跟着签到后跑，避免把「刚签到的积分」和「目录刷新」混在一张表里看不出先后）：
 *   1. 签到          `POST /as-one/api/checkinAll`（复用面板逻辑，脚本不重复实现）
 *   2. 更新模型列表  对 6 个目录渠道逐个 `syncChannelCatalog(pid, true)`
 *                   （force 绕过冷却；只更新不插入不删除，见 channels.ts mergeCatalog）
 *   3. 读合并目录    `getProviderPage(pid)` → models[].rate（上游目录 ∪ 已登记）
 *   4. 筛选          rate === 0 即免费（CatalogEntry.rate 口径，catalog.ts:78）
 *
 * 走面板 HTTP 而不是直接读库的理由同 checkin-all.mjs：目录逻辑在插件里，
 * 脚本再实现一遍必然分叉；且「未登记模型」只活在进程内 catalogRows 里，
 * 读库拿不到完整的上游目录。
 *
 * ⚠️ 需要 DSH 应用在运行。端口自动发现（同 checkin-all.mjs）。
 *
 * 鉴权（2026-12-15 用户定案）：DSH 0.3.0-rc.2 起 webServer 路由默认要浏览器 cookie，
 * 本机脚本无 cookie 会 401。插件侧已对面板路由声明 `auth: "anonymous"`（官方豁免；
 * 来源检查 loopback/Origin 仍生效）。若仍 401，多半是安装态 as-one 还是旧版 ——
 * 先 `node scripts/update-as-one.mjs`。
 *
 * 用法：
 *   node scripts/checkin-free-scan.mjs              # 全量：签到 + 目录
 *   node scripts/checkin-free-scan.mjs --dry-run    # 不签到，只刷目录
 *   node scripts/checkin-free-scan.mjs --json       # 机器可读
 *   node scripts/checkin-free-scan.mjs --url http://127.0.0.1:60871
 *
 * 退出码：0 = 正常；1 = 有渠道失败；2 = 找不到面板。
 */

import { execFileSync } from "node:child_process";

/* ------------------------------------------------------------------ *
 * 参数
 * ------------------------------------------------------------------ */

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const valueOf = (flag) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : undefined;
};

const DRY_RUN = has("--dry-run") || has("--dry");
const AS_JSON = has("--json");
const VERBOSE = has("--verbose") || has("-v");
const EXPLICIT_URL = valueOf("--url") ?? process.env.DSH_WEB_URL;

// 与 core/collector/catalog.ts 的 CATALOG_PROVIDERS 保持同口径。
//
// ⚠️ 加渠道时必须两处一起改，否则事实层与真源不一致。
// 历史：2026-12-13 补 astudio 时曾漏配，导致第 7 渠道系统性缺席且不报错；
// 2026-12-13 qoder 按用户定案移除代码后，真源与这里同步收敛为 6 个
// （trae/workbuddy/sensenova/minimax/codearts/astudio）。当前两处一致。
const CATALOG_PROVIDERS = ["trae", "workbuddy", "sensenova", "minimax", "codearts", "astudio"];

const say = (msg) => {
  if (!AS_JSON) process.stdout.write(`${msg}\n`);
};
const debug = (msg) => {
  if (VERBOSE && !AS_JSON) process.stderr.write(`[free-scan] ${msg}\n`);
};

/* ------------------------------------------------------------------ *
 * 面板地址发现（同 checkin-all.mjs）
 * ------------------------------------------------------------------ */

/** `POST <base>/as-one/api/<method>`，成功返回 envelope.value。 */
async function rpc(base, method, args = [], timeoutMs = 120_000) {
  const res = await fetch(`${base}/as-one/api/${method}`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify(args),
    signal: AbortSignal.timeout(timeoutMs),
  });
  const text = await res.text();
  // 2026-12-15：DSH 0.3.0-rc.2 起面板路由默认要浏览器 cookie（缺 cookie → 401）。
  // 插件侧已声明 auth:'anonymous' 豁免；若仍 401，多半是安装态的 as-one 还是旧版 ——
  // 先 `node scripts/update-as-one.mjs` 更新安装态再跑。
  if (res.status === 401) {
    throw new Error(
      `${method} 被宿主 401 拒绝（DSH 0.3.0-rc.2 起面板路由需浏览器 cookie）。若安装态 as-one 是旧版，先运行 node scripts/update-as-one.mjs 更新后再跑`,
    );
  }
  let body;
  try {
    body = JSON.parse(text);
  } catch {
    throw new Error(`面板返回的不是 JSON（HTTP ${res.status}）：${text.slice(0, 200)}`);
  }
  if (!body || body.ok !== true) {
    const err = body?.error ?? {};
    throw new Error(`${method} 失败：${err.message ?? `HTTP ${res.status}`}`);
  }
  return body.value;
}

/** 枚举本机 "DeepSeek Harness" 进程持有的 TCP 监听端口（Windows）。 */
function listeningPortsOf() {
  const pids = new Set();
  try {
    const out = execFileSync("tasklist", ["/FI", "IMAGENAME eq DeepSeek Harness.exe", "/FO", "CSV", "/NH"], {
      encoding: "utf8",
      windowsHide: true,
    });
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^"[^"]+","(\d+)"/);
      if (m) pids.add(m[1]);
    }
  } catch (err) {
    debug(`tasklist 失败：${err.message}`);
  }
  const ports = new Set();
  try {
    const out = execFileSync("netstat", ["-ano", "-p", "tcp"], { encoding: "utf8", windowsHide: true });
    for (const line of out.split(/\r?\n/)) {
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+\s+LISTENING\s+(\d+)\s*$/i);
      if (m && (pids.size === 0 || pids.has(m[2]))) ports.add(Number(m[1]));
    }
  } catch (err) {
    debug(`netstat 失败：${err.message}`);
  }
  return [...ports].sort((a, b) => a - b);
}

/** 找到面板地址：显式 > 自动发现。 */
async function resolveBase() {
  if (EXPLICIT_URL) {
    debug(`使用显式地址 ${EXPLICIT_URL}`);
    return EXPLICIT_URL.replace(/\/+$/, "");
  }
  const candidates = listeningPortsOf().map((p) => `http://127.0.0.1:${p}`);
  if (candidates.length === 0) {
    throw new Error(
      `没有发现 DeepSeek Harness 的监听端口 —— DSH 应用没在运行？也可以显式指定：--url http://127.0.0.1:<端口>`,
    );
  }
  for (const base of candidates) {
    try {
      await rpc(base, "getDataDir", [], 4_000);
      debug(`命中 ${base}`);
      return base;
    } catch (err) {
      debug(`${base} 不是面板：${err.message.slice(0, 80)}`);
    }
  }
  throw new Error(`候选端口都没有面板接口（${candidates.join(", ")}）。可以显式指定：--url http://127.0.0.1:<端口>`);
}

/* ------------------------------------------------------------------ *
 * 输出
 * ------------------------------------------------------------------ */
function channelResult(pid, sync, page) {
  const models = Array.isArray(page?.models) ? page.models : [];
  const free = models
    .filter((m) => m && typeof m.rate === "number" && m.rate === 0)
    .map((m) => ({
      id: m.id ?? m.model ?? "?",
      name: m.name ?? m.id ?? "?",
      vision: Boolean(m.vision),
      context_window: m.context_window ?? null,
      origin: m.origin ?? null,
    }));
  return {
    provider: pid,
    sync_ok: Boolean(sync?.ok),
    sync_message: sync?.message ?? "",
    sync_catalog_status: sync?.catalog?.status ?? null,
    models_total: models.length,
    models_free: free.length,
    free_models: free,
  };
}

/* ------------------------------------------------------------------ *
 * 输出
 * ------------------------------------------------------------------ */

const pad = (s, width) => {
  let w = 0;
  for (const ch of String(s ?? "")) w += /[\u1100-\u115f\u2e80-\ua4cf\ua960-\ua97f\uac00-\ud7a3\uf900-\ufaff\ufe10-\ufe19\ufe30-\ufe6f\uff00-\uff60\uffe0-\uffe6]/.test(ch) ? 2 : 1;
  return String(s ?? "") + " ".repeat(Math.max(0, width - w));
};

function printChannelTable(rows, title) {
  say(`\n${title}`);
  const head = ["渠道", "目录", "模型总数", "免费", "免费模型"];
  const body = rows.map((r) => [
    r.provider,
    r.sync_ok ? `✓ ${r.models_total}` : `✗ ${r.sync_message || r.sync_catalog_status || "失败"}`,
    String(r.models_total),
    String(r.models_free),
    r.free_models.map((m) => m.id).join(", ") || "—",
  ]);
  const widths = head.map((h, i) => Math.max(h.length * 2, ...body.map((b) => (b[i] ?? "").length)));
  const fmt = (cells) => cells.map((c, i) => pad(c ?? "", widths[i])).join("  ");
  say(fmt(head));
  say(widths.map((w) => "-".repeat(w)).join("  "));
  for (const b of body) say(fmt(b));
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  let base;
  try {
    base = await resolveBase();
  } catch (err) {
    say(`✗ ${err.message}`);
    process.exitCode = 2;
    return;
  }
  debug(`面板：${base}`);
  const stamp = new Date().toLocaleString("zh-CN");

  // ① 签到（dry-run 跳过）
  let checkin = null;
  if (!DRY_RUN) {
    try {
      checkin = await rpc(base, "checkinAll", [true]);
      say(`签到：${checkin?.ok ? "✓" : "✗"} ${checkin?.message ?? "(无摘要)"}`);
    } catch (err) {
      say(`签到失败：${err.message}`);
      process.exitCode = 1;
    }
  } else {
    say(`签到：跳过（--dry-run）`);
  }

  // ② + ③ 更新模型列表并读回合并目录
  const channels = [];
  for (const pid of CATALOG_PROVIDERS) {
    let sync = null;
    let page = null;
    try {
      sync = await rpc(base, "syncChannelCatalog", [pid, true]);
      page = await rpc(base, "getProviderPage", [pid]);
    } catch (err) {
      debug(`${pid} 失败：${err.message}`);
    }
    channels.push(channelResult(pid, sync, page));
  }
  printChannelTable(channels, `渠道免费模型（${stamp}）`);
  const badSync = channels.filter((c) => !c.sync_ok);
  if (badSync.length > 0) process.exitCode = 1;

  if (AS_JSON) {
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: DRY_RUN ? "dry-run" : "full",
          base,
          timestamp: new Date().toISOString(),
          checkin,
          channels,
        },
        null,
        2,
      )}\n`,
    );
  }
}

main().catch((err) => {
  say(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exitCode = 1;
});
