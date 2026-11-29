#!/usr/bin/env node
/**
 * as-one 安装源守卫（用户 2026-11-29 定案）。
 *
 * 只从远程（git/https）安装和更新 as-one，不链接到开发目录。
 * 根因：DSH enable 把符号链接物化为真实目录时，会连同开发目录的
 * `node_modules/.pnpm`（大量 pnpm 符号链接）一起复制，Windows 上这些链接
 * `realpath` 报 EPERM，导致 DSH 启动崩溃。
 *
 * 用法：
 *   node scripts/check-install-source.mjs <source> [<source> ...]
 *   node scripts/check-install-source.mjs --profile <path-to-cordis.yml>   # 扫描 profile 里 as-one 的 source
 *   node scripts/check-install-source.mjs --self                            # 检查本仓库 package.json repository
 *
 * 退出码：0 = 全部远程源；1 = 存在本地/未知源；2 = 用法/文件错误。
 */

const REMOTE_PATTERNS = [
  /^https?:\/\//i,
  /^git\+https?:\/\//i,
  /^git@[^:]+:/i,
  /^git:\/\//i,
  /^github:[\w.-]+\/[\w.-]+#[^\s]+$/i,
  /^github:[\w.-]+\/[\w.-]+\/[\w.-]+#[^\s]+$/i, // 子目录：github:owner/repo/sub#ref
];
const LOCAL_PATTERNS = [
  /^file:/i,
  /^[a-zA-Z]:[\\/]/, // D:\... / C:/...
  /^\.{0,2}[/\\]/, // /abs、./rel、..\rel
  /^~[/\\]/, // ~/...
];

function checkSource(source) {
  const value = typeof source === "string" ? source.trim() : "";
  if (!value) return { allowed: false, reason: "安装源为空" };
  if (LOCAL_PATTERNS.some((p) => p.test(value))) {
    return {
      allowed: false,
      reason: "本地路径源被禁止：as-one 只从远程（git/https）安装/更新，不链接开发目录",
    };
  }
  if (REMOTE_PATTERNS.some((p) => p.test(value))) return { allowed: true, reason: "远程源允许" };
  return { allowed: false, reason: `无法识别的安装源：${value}（只允许 git/https 远程源）` };
}

function extractProfileSources(text) {
  // 粗略扫描 YAML 里含 as-one 的条目相邻 source/bundle 行；够用作守卫，不引入 YAML 依赖。
  const lines = text.split(/\r?\n/);
  const sources = [];
  for (let i = 0; i < lines.length; i += 1) {
    const line = lines[i];
    if (/as-one/i.test(line) && /(?:source|bundle|plugin|path|url)\s*:/i.test(line)) {
      const m = line.match(/:\s*(.+?)\s*$/);
      if (m) sources.push(m[1].replace(/^["']|["']$/g, ""));
    }
    if (/as-one/i.test(line) && /(?:source|bundle|plugin|path|url)\s*:/i.test(lines[i + 1] ?? "")) {
      const m = lines[i + 1].match(/:\s*(.+?)\s*$/);
      if (m) sources.push(m[1].replace(/^["']|["']$/g, ""));
    }
  }
  return sources;
}

const args = process.argv.slice(2);
let sources = [];
if (args[0] === "--profile") {
  const fs = await import("node:fs");
  const file = args[1];
  if (!file || !fs.existsSync(file)) {
    console.error(`✗ profile 文件不存在：${file}`);
    process.exit(2);
  }
  sources = extractProfileSources(fs.readFileSync(file, "utf8"));
  if (sources.length === 0) {
    console.log("ℹ profile 中未发现 as-one 源声明，跳过");
    process.exit(0);
  }
} else if (args[0] === "--self") {
  const fs = await import("node:fs");
  const pkg = JSON.parse(fs.readFileSync(new URL("../package.json", import.meta.url), "utf8"));
  sources = [pkg.repository?.url ?? pkg.repository ?? ""].filter(Boolean);
  if (sources.length === 0) {
    console.error("✗ package.json repository 为空");
    process.exit(2);
  }
} else {
  sources = args;
  if (sources.length === 0) {
    console.error("用法：node scripts/check-install-source.mjs <source> | --profile <file> | --self");
    process.exit(2);
  }
}

let bad = 0;
for (const source of sources) {
  const r = checkSource(source);
  console.log(`${r.allowed ? "✓" : "✗"} ${source} — ${r.reason}`);
  if (!r.allowed) bad += 1;
}
console.log(`\n结果：${sources.length - bad}/${sources.length} 远程源允许`);
if (bad > 0) process.exit(1);
