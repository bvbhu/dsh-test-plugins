#!/usr/bin/env node
/**
 * 签到 → 更新模型列表 → 筛免费模型 → 对照聚合站（一次性完成）。
 *
 * 流程（顺序即用户口径：签到在前，目录在后 —— 签到会真的加积分，
 * 目录拉取跟着签到后跑，避免把「刚签到的积分」和「目录刷新」混在一张表里看不出先后）：
 *   1. 签到          `POST /as-one/api/checkinAll`（复用面板逻辑，脚本不重复实现）
 *   2. 更新模型列表  对 6 个目录渠道逐个 `syncChannelCatalog(pid, true)`
 *                   （force 绕过冷却；只更新不插入不删除，见 channels.ts mergeCatalog）
 *   3. 读合并目录    `getProviderPage(pid)` → models[].rate（上游目录 ∪ 已登记）
 *   4. 筛选          rate === 0 即免费（CatalogEntry.rate 口径，catalog.ts:78）
 *   5. 聚合站对照    OpenRouter 免费合集（HTML 解析）+ models.dev JSON（cost 双 0）
 *   6. 报告          现有渠道没有的新免费模型标「值得接入候选」
 *
 * 走面板 HTTP 而不是直接读库的理由同 checkin-all.mjs：目录逻辑在插件里，
 * 脚本再实现一遍必然分叉；且「未登记模型」只活在进程内 catalogRows 里，
 * 读库拿不到完整的上游目录。
 *
 * ⚠️ 需要 DSH 应用在运行。端口自动发现（同 checkin-all.mjs）。
 *
 * 用法：
 *   node scripts/checkin-free-scan.mjs              # 全量：签到 + 目录 + 聚合站
 *   node scripts/checkin-free-scan.mjs --dry-run    # 不签到，只刷目录 + 聚合站
 *   node scripts/checkin-free-scan.mjs --no-web     # 跳过聚合站（外网不通时用）
 *   node scripts/checkin-free-scan.mjs --json       # 机器可读
 *   node scripts/checkin-free-scan.mjs --url http://127.0.0.1:60871
 *
 * 聚合站（公开来源，不登录、不采集凭据）：
 *   - OpenRouter 免费模型合集  https://openrouter.ai/collections/free-models
 *     （按真实用量排名，页面自述「Model rankings updated November 2026」）
 *   - models.dev 开放模型数据库  https://models.dev/api.json?type=all
 *     （开源 DB，JSON 机器可读；cost.input===0 && cost.output===0 判免费）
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
const NO_WEB = has("--no-web");
const VERBOSE = has("--verbose") || has("-v");
const EXPLICIT_URL = valueOf("--url") ?? process.env.DSH_WEB_URL;

// 与 core/collector/catalog.ts 的 CATALOG_PROVIDERS 保持同口径。
const CATALOG_PROVIDERS = ["trae", "workbuddy", "sensenova", "minimax", "qoder", "codearts"];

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
      const m = line.match(/^\s*TCP\s+\S+:(\d+)\s+\S+LISTENING\s+(\d+)\s*$/i);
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
 * 聚合站（公开来源）
 * ------------------------------------------------------------------ */

/** OpenRouter 免费合集：HTML 里的 `:free` 模型链接 → 模型 slug 列表。 */
async function fetchOpenRouterFree() {
  const res = await fetch("https://openrouter.ai/collections/free-models", {
    signal: AbortSignal.timeout(20_000),
    headers: { "user-agent": "Mozilla/5.0 (as-one free-scan)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const html = await res.text();
  const slugs = new Set();
  // 形如 /nvidia/nemotron-3-ultra-550b-a55b:free 的链接（模型页 href）。
  for (const m of html.matchAll(/\/([a-z0-9-]+\/[a-z0-9][a-z0-9.-]*):free/gi)) {
    slugs.add(`${m[1]}:free`);
  }
  return {
    site: "OpenRouter 免费模型合集",
    url: "https://openrouter.ai/collections/free-models",
    count: slugs.size,
    models: [...slugs].sort(),
    note: slugs.size === 0 ? "页面结构变了,未解析到 :free 链接" : "",
  };
}

/** models.dev 开放模型数据库：cost 双 0 即免费。 */
async function fetchModelsDevFree() {
  const res = await fetch("https://models.dev/api.json?type=all", {
    signal: AbortSignal.timeout(60_000),
    headers: { "user-agent": "Mozilla/5.0 (as-one free-scan)" },
  });
  if (!res.ok) throw new Error(`HTTP ${res.status}`);
  const data = await res.json();
  const free = [];
  for (const [pid, p] of Object.entries(data ?? {})) {
    if (!p || typeof p !== "object" || !p.models) continue;
    for (const [mid, m] of Object.entries(p.models)) {
      const cost = m?.cost;
      if (cost && Number(cost.input) === 0 && Number(cost.output) === 0) {
        free.push(`${pid}/${mid}`);
      }
    }
  }
  return {
    site: "models.dev 开放模型数据库",
    url: "https://models.dev/api.json?type=all",
    count: free.length,
    models: free.sort(),
    note: "",
  };
}

/* ------------------------------------------------------------------ *
 * 归一化与比对
 * ------------------------------------------------------------------ */

/** 小写 + 只留字母数字：跨站名（带不带 :free、连字符、空格）能撞上。 */
function norm(s) {
  return String(s ?? "").toLowerCase().replace(/[^a-z0-9]/g, "");
}

/**
 * 聚合站的免费模型名是否已被现有渠道覆盖。
 * 两级：完全相等 → 归一化后包含关系（兼容 `xxx:free` vs `xxx-free` 这类差异）。
 */
function coveredBy(channelFreeNorms, name) {
  const n = norm(name);
  if (!n) return false;
  if (channelFreeNorms.has(n)) return true;
  for (const c of channelFreeNorms) {
    if (c.length > 4 && n.length > 4 && (c.includes(n) || n.includes(c))) return true;
  }
  return false;
}

/** 一个渠道的结果（人类可读 + JSON 同构）。 */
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

function printAggregators(aggregators) {
  say(`\n聚合站（公开来源）`);
  for (const a of aggregators) {
    say(`- ${a.site}  ${a.url}`);
    say(`  免费模型 ${a.count} 个${a.note ? `（${a.note}）` : ""}`);
    if (a.count > 0 && a.count <= 40) say(`  ${a.models.slice(0, 40).join(", ")}`);
    else if (a.count > 40) say(`  前 40：${a.models.slice(0, 40).join(", ")} …`);
  }
}

function printCandidates(candidates) {
  say(`\n值得接入候选（聚合站有、现有渠道没有）`);
  if (candidates.length === 0) {
    say("  无 —— 现有渠道已覆盖聚合站列出的免费模型。");
    return;
  }
  for (const c of candidates) say(`- ${c.name}（${c.sites.join("、")}）`);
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

  // ④ 现有渠道免费模型集合（归一化）
  const channelFreeNorms = new Set();
  for (const c of channels) for (const m of c.free_models) channelFreeNorms.add(norm(m.id));

  // ⑤ 聚合站
  const aggregators = [];
  if (!NO_WEB) {
    for (const fetch of [fetchOpenRouterFree, fetchModelsDevFree]) {
      try {
        aggregators.push(await fetch());
      } catch (err) {
        aggregators.push({
          site: fetch === fetchOpenRouterFree ? "OpenRouter 免费模型合集" : "models.dev 开放模型数据库",
          url: fetch === fetchOpenRouterFree ? "https://openrouter.ai/collections/free-models" : "https://models.dev/api.json?type=all",
          count: 0,
          models: [],
          note: `未取到（${err.message}）`,
        });
      }
    }
    printAggregators(aggregators);
  }

  // ⑥ 值得接入候选
  const candidates = [];
  if (aggregators.length > 0) {
    for (const a of aggregators) {
      for (const name of a.models) {
        if (coveredBy(channelFreeNorms, name)) continue;
        const hit = candidates.find((c) => c.name === name);
        if (hit) hit.sites.push(a.site);
        else candidates.push({ name, sites: [a.site] });
      }
    }
    candidates.sort((a, b) => a.name.localeCompare(b.name));
  }
  printCandidates(candidates);

  if (AS_JSON) {
    process.stdout.write(
      `${JSON.stringify(
        {
          mode: DRY_RUN ? "dry-run" : "full",
          base,
          timestamp: new Date().toISOString(),
          checkin,
          channels,
          aggregators,
          candidates,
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
