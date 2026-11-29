#!/usr/bin/env node
/**
 * as-one 手工更新脚本：本地构建 → 推送核对 → 直接替换安装态文件 → 自检。
 *
 * 为什么不用 plugin_manager remove/install + pnpm update（2026-11-29 用户 m04576 定案）：
 *   1. 那套流程依赖 agent 回合去执行，上游维护（DeepSeek 模型维护那种）期间
 *      子代理会静默死掉，流程中断在半路；脚本是确定性流程，不受模型可用性影响。
 *   2. as-one 是自用插件，安装态就是 `node_modules/@bvbhu/as-one` 一个真实目录，
 *      直接镜像仓库 `lib/` 等文件即可，不需要 pnpm 重新解析 git 依赖。
 *   3. pnpm update 还会改 lockfile 引用的 commit；直接替换后 lockfile 停留在
 *      旧 commit —— 自用场景可接受（以后再装别的插件触发 pnpm install 时，
 *      会按 lockfile 装回旧版，需要再跑一次本脚本；脚本会提示这一点）。
 *
 * 热加载口径：
 *   - client 半（lib/client.js，面板 UI 全在里面）由 web GUI 按页面加载 ——
 *     只改 client.js 时替换文件 + 刷新浏览器页面即可生效，**无需重启 DSH**。
 *   - host 半（行 bundle、core、panel 数据层）跑在 DSH 进程内存里 ——
 *     改动必须重启 DSH 桌面版。判定：除 lib/client.js(+map) 外还有别的 lib/ 变更。
 *
 * lockfile 同步（2026-11-29 补）：直接替换绕过了 pnpm，profile 的
 * pnpm-lock.yaml 停留在旧 commit —— 之后任何 pnpm install/update 会按
 * lockfile 把安装态装回旧版。推送成功后把 lockfile 里 @bvbhu/as-one 的
 * git 条目 commit 换成新头（与 pnpm 自己写 lockfile 的结果同形：只改
 * hash，YAML 结构不动），消除「装回旧 commit」这个坑。
 *
 * 用法：
 *   node scripts/update-as-one.mjs                  # 全流程（构建+推送+替换+自检）
 *   node scripts/update-as-one.mjs --no-build      # 跳过构建（确信 lib/ 已最新时）
 *   node scripts/update-as-one.mjs --no-push      # 不推送（离线时核对本地头）
 *   node scripts/update-as-one.mjs --repo D:\other\path
 *   node scripts/update-as-one.mjs --profile C:\Users\Administrator\.dsh\profiles\desktop
 *   node scripts/update-as-one.mjs --expect isFree   # 自检额外断言新标记
 *
 * 退出码：0 成功；1 失败（各步骤已输出原因）。
 */

import { execFileSync, spawnSync } from "node:child_process";
import fs from "node:fs";
import path from "node:path";

/* ------------------------------------------------------------------ *
 * 参数
 * ------------------------------------------------------------------ */

const argv = process.argv.slice(2);
const has = (flag) => argv.includes(flag);
const argOf = (flag, fallback) => {
  const i = argv.indexOf(flag);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
};

const REPO = path.resolve(argOf("--repo", "D:\\projects\\as-one"));
const PROFILE = path.resolve(argOf("--profile", "C:\\Users\\Administrator\\.dsh\\profiles\\desktop"));
const INSTALLED = path.join(PROFILE, "node_modules", "@bvbhu", "as-one");
const BACKUP_ROOT = path.join(REPO, ".update-backup");
const DO_BUILD = !has("--no-build");
const DO_PUSH = !has("--no-push");
const EXPECT_MARKER = argOf("--expect", "");
const VERBOSE = has("--verbose") || has("-v");
const say = (s = "") => process.stdout.write(`${s}\n`);
const debug = (s = "") => {
  if (VERBOSE) process.stderr.write(`[debug] ${s}\n`);
};

function git(cwd, args, encoding = "utf8") {
  return execFileSync("git", args, { cwd, encoding, windowsHide: true });
}

/* ------------------------------------------------------------------ *
 * 步骤 1：仓库状态与构建
 * ------------------------------------------------------------------ */

function repoHead() {
  return git(REPO, ["rev-parse", "HEAD"]).trim();
}

function remoteHead() {
  return git(REPO, ["ls-remote", "origin", "refs/heads/dsh-as-one"]).split(/\s+/)[0];
}

function ensureRepoReady() {
  // .update-backup/ 是本脚本自己的备份输出，不算「不干净」
  const status = git(REPO, ["status", "--porcelain"])
    .split(/\r?\n/)
    .filter((line) => !line.startsWith("?? .update-backup/"))
    .join("\n");
  if (status.trim() !== "") {
    say(`✗ 仓库工作区不干净，先提交或清理：\n${status}`);
    process.exit(1);
  }
  const branch = git(REPO, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch !== "main") {
    say(`✗ 当前分支是 ${branch}，脚本要求 main（远程安装源是 main:dsh-as-one）。`);
    process.exit(1);
  }
  say(`仓库 HEAD：${repoHead()}`);
}

function build() {
  if (!DO_BUILD) {
    say("跳过构建（--no-build）");
    return;
  }
  say("构建（pnpm build）…");
  try {
    execFileSync("pnpm", ["--config.verify-deps-before-run=false", "build"], {
      cwd: REPO,
      stdio: "inherit",
      windowsHide: true,
      shell: true,
    });
  } catch {
    say("✗ 构建失败，中止（lib/ 产物不完整时绝不能替换安装态）。");
    process.exit(1);
  }
}

/* ------------------------------------------------------------------ *
 * 步骤 2：推送并核对远程头
 * ------------------------------------------------------------------ */

function pushAndVerify() {
  if (!DO_PUSH) {
    say(`跳过推送（--no-push）；本地 HEAD ${repoHead()}，请自行核对远程头。`);
    return;
  }
  const local = repoHead();
  let remote = "";
  try {
    remote = remoteHead();
  } catch (err) {
    say(`✗ 读远程头失败：${err.message}`);
    process.exit(1);
  }
  if (remote !== local) {
    say(`推送 ${local} → origin/dsh-as-one …`);
    try {
      git(REPO, ["push", "origin", "main:dsh-as-one"]);
    } catch (err) {
      say(`✗ 推送失败：${err.message}`);
      process.exit(1);
    }
    remote = remoteHead();
  }
  if (remote !== local) {
    say(`✗ 远程头 ${remote} ≠ 本地 ${local}，中止（安装态必须装远程已发布的 commit）。`);
    process.exit(1);
  }
  say(`远程头核对一致：${remote}`);
  return remote;
}

/* ------------------------------------------------------------------ *
 * 步骤 2.5：lockfile 同步（推送后立刻做，别等替换安装态）
 * ------------------------------------------------------------------ */

/**
 * 把 profile pnpm-lock.yaml 里 @bvbhu/as-one 的 git 条目 commit 换成新头。
 * 只替换 hash 字符串（该 hash 全文只出现在 as-one 的两处条目里），YAML
 * 结构不动 —— 与 pnpm 自己重解析后写出的 lockfile 同形。pnpm 之后任何
 * install/update 读到的就是新 commit，不会把安装态装回旧版。
 */
function updateLockfile(commit) {
  const lock = path.join(PROFILE, "pnpm-lock.yaml");
  if (!fs.existsSync(lock)) {
    say("提示：profile 无 pnpm-lock.yaml，跳过 lockfile 同步");
    return;
  }
  const text = fs.readFileSync(lock, "utf8");
  const m = text.match(/'@bvbhu\/as-one@git\+[^']*#([0-9a-f]{40})/);
  if (!m) {
    say("提示：lockfile 里未找到 @bvbhu/as-one 的 git 条目，跳过 lockfile 同步");
    return;
  }
  const old = m[1];
  if (old === commit) {
    say(`lockfile 已是 ${commit.slice(0, 7)}，无需同步`);
    return;
  }
  fs.writeFileSync(lock, text.split(old).join(commit));
  const verify = fs.readFileSync(lock, "utf8");
  const left = verify.split(old).length - 1;
  if (left > 0) {
    say(`✗ lockfile 替换不完整（旧 hash 仍出现 ${left} 次），中止`);
    process.exit(1);
  }
  say(`lockfile 同步：${old.slice(0, 7)} → ${commit.slice(0, 7)}`);
}

/* ------------------------------------------------------------------ *
 * 步骤 3：安装态备份
 * ------------------------------------------------------------------ */

/* robocopy 成功码是 0~7（1=已复制文件），execFileSync 会把非零当异常，需容忍 */
function robocopyMirror(src, dest) {
  const r = spawnSync("robocopy", [src, dest, "/MIR", "/NFL", "/NDL", "/NJH", "/NJS", "/NC", "/NS", "/NP"], {
    stdio: ["ignore", "ignore", "ignore"],
    windowsHide: true,
  });
  if (r.status === null) {
    say(`✗ robocopy 启动失败：${r.error?.message ?? "unknown"}`);
    process.exit(1);
  }
  if (r.status >= 8) {
    say(`✗ robocopy 失败（exit ${r.status}）：${src} → ${dest}`);
    process.exit(1);
  }
}

function backupInstalled() {
  if (!fs.existsSync(INSTALLED)) {
    say(`✗ 安装态目录不存在：${INSTALLED}`);
    process.exit(1);
  }
  const stamp = new Date().toISOString().replace(/[:.]/g, "-");
  const dest = path.join(BACKUP_ROOT, stamp);
  fs.mkdirSync(path.dirname(dest), { recursive: true });
  say(`备份安装态 → ${dest}`);
  robocopyMirror(INSTALLED, dest);
}

/* ------------------------------------------------------------------ *
 * 步骤 4：变更范围判定（client-only vs 需重启）
 * ------------------------------------------------------------------ */

function installedCommit() {
  const lock = path.join(PROFILE, "pnpm-lock.yaml");
  if (!fs.existsSync(lock)) return null;
  const text = fs.readFileSync(lock, "utf8");
  const m = text.match(/'@bvbhu\/as-one@git\+[^']*#([0-9a-f]{40})/);
  return m ? m[1] : null;
}

function changedLibFiles(fromCommit) {
  if (!fromCommit) return null;
  const out = git(REPO, ["diff", "--name-only", `${fromCommit}..HEAD`, "--", "lib/"]);
  return out.split(/\r?\n/).filter(Boolean);
}

function scopeOf(libChanges) {
  if (libChanges === null) return "unknown";
  const rest = libChanges.filter(
    (f) => f !== "lib/client.js" && f !== "lib/client.js.map",
  );
  return rest.length === 0 ? "client-only" : "restart-required";
}

/* ------------------------------------------------------------------ *
 * 步骤 5：替换安装态文件
 * ------------------------------------------------------------------ */

function replaceInstalled() {
  say(`镜像仓库文件 → ${INSTALLED}`);
  const entries = fs.readdirSync(REPO).filter((name) => {
    if (name === "node_modules" || name === ".git" || name === ".update-backup") return false;
    try {
      return fs.statSync(path.join(REPO, name)).isFile();
    } catch {
      return false;
    }
  });
  for (const name of entries) {
    fs.copyFileSync(path.join(REPO, name), path.join(INSTALLED, name));
  }
  // lib/ 目录整体镜像（产物 + map + css）
  robocopyMirror(path.join(REPO, "lib"), path.join(INSTALLED, "lib"));
  // assets/（提示音音效资产，用户 m07165 定案：内置音效随包分发、静态路由
  // 暴露给浏览器播放）——目录镜像，与 lib/ 同口径。
  if (fs.existsSync(path.join(REPO, "assets"))) {
    robocopyMirror(path.join(REPO, "assets"), path.join(INSTALLED, "assets"));
  }
}

/* ------------------------------------------------------------------ *
 * 步骤 6：自检
 * ------------------------------------------------------------------ */

const HOST_ENTRIES = [
  "index.js", "core.js", "subagent.js", "external-port.js", "external-usage.js",
  "bot-channel.js", "bot-mhy.js", "bot-chat.js", "bot-assistant.js", "bot-session-tools.js",
  "bot-notify.js", "bot-persona.js", "bot-mode-policy.js", "channel-trae.js", "channel-workbuddy.js", "channel-sensenova.js",
  "channel-minimax.js", "channel-qoder.js", "channel-codearts.js",
];

async function importSelfCheck() {
  const files = HOST_ENTRIES.map((f) => path.join(INSTALLED, "lib", f));
  let bad = 0;
  for (const file of files) {
    const url = "file:///" + file.replace(/\\/g, "/");
    try {
      const m = await import(url);
      const missing = ["apply", "inject", "name"].filter((k) => m[k] === undefined);
      if (m.default !== undefined) missing.push("default");
      if (missing.length) {
        bad++;
        say(`  ✗ ${path.basename(file)} 缺导出：${missing.join(",")}`);
      }
    } catch (err) {
      bad++;
      say(`  ✗ ${path.basename(file)} import 失败：${String(err.message).split("\n")[0]}`);
    }
  }
  if (bad > 0) {
    say(`✗ 行入口自检 ${bad} 个失败，回滚备份：${path.join(BACKUP_ROOT, fs.readdirSync(BACKUP_ROOT).sort().reverse()[0])}`);
    process.exit(1);
  }
  say(`行入口自检 ALL_OK（${HOST_ENTRIES.length} 个）`);
}

function chunkSetCheck() {
  const repoChunks = fs.readdirSync(path.join(REPO, "lib")).filter((f) => /^chunk-.*\.js$/.test(f));
  const instChunks = fs.readdirSync(path.join(INSTALLED, "lib")).filter((f) => /^chunk-.*\.js$/.test(f));
  const same =
    repoChunks.length === instChunks.length &&
    repoChunks.every((f) => instChunks.includes(f));
  if (!same) {
    say(`✗ chunk 集合不一致：仓库 ${repoChunks.length} 个 / 安装态 ${instChunks.length} 个`);
    process.exit(1);
  }
  say(`chunk 集合一致（${repoChunks.length} 个）`);
}

function markerCheck() {
  if (!EXPECT_MARKER) return;
  const hits = execFileSync(
    "findstr",
    ["/s", "/i", "/c:" + EXPECT_MARKER, path.join(INSTALLED, "lib", "*.js")],
    { encoding: "utf8", windowsHide: true },
  );
  if (!hits.trim()) {
    say(`✗ 未在安装态 lib/ 找到标记「${EXPECT_MARKER}」`);
    process.exit(1);
  }
  say(`标记「${EXPECT_MARKER}」已命中`);
}

/* ------------------------------------------------------------------ *
 * 主流程
 * ------------------------------------------------------------------ */

async function main() {
  say("== as-one 手工更新 ==");
  ensureRepoReady();
  build();
  const remote = pushAndVerify();
  // lockfile 同步前先读安装态 commit（判定 lib 变更范围要用旧值）。
  const from = installedCommit();
  updateLockfile(remote);
  backupInstalled();
  const libChanges = changedLibFiles(from);
  const scope = scopeOf(libChanges);
  debug(`安装态 lockfile commit：${from ?? "未解析"}`);
  debug(`lib/ 变更：${libChanges === null ? "无法判定" : libChanges.join(", ") || "无"}`);
  replaceInstalled();
  await importSelfCheck();
  chunkSetCheck();
  markerCheck();

  say("");
  if (scope === "client-only") {
    say("✓ 更新完成：仅 client 半变更 —— **刷新浏览器页面即可生效，无需重启 DSH**。");
  } else if (scope === "restart-required") {
    say("✓ 更新完成：host 半有变更 —— **重启 DSH 桌面版**后生效（运行中的进程仍是旧内存实例）。");
  } else {
    say("✓ 更新完成：无法比对安装态 commit（lockfile 未解析），建议照常重启 DSH 桌面版。");
  }
  say("注意：lockfile 已同步到新 commit，profile 里 pnpm install/update 不会再把安装态装回旧版。");
}

main().catch((err) => {
  say(`✗ ${err instanceof Error ? err.message : String(err)}`);
  process.exit(1);
});
