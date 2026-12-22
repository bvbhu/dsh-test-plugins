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
 *     改动必须触发一次 profile 重组（HMR 活体重载，脚本已自动做）或重启 DSH 桌面版。
 *     原理：DSH 自带 `@deepseek-ai/dsh-hmr`，`reconcileProfile()` 会对比磁盘与已加载
 *     模块，把 node_modules 安装态里变过的插件行原地替换。历史上「必须重启」只是
 *     因为没人触发 HMR，不是能力缺失（2026-12-12 核实）。
 *     判定：除 lib/client.js(+map) 外还有别的 lib/ 变更。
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
import os from "node:os";
import path from "node:path";
import { fileURLToPath } from "node:url";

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

/**
 * 中止：打印人类可读原因 + **机器可读终态标记**，然后退出 1（2026-12-13）。
 *
 * 为什么要有 `UPDATE_ABORTED <reason>`：调用方（我、脚本、CI）习惯把输出
 * `grep` 过滤后再判断结果，而过滤词一旦不匹配，**中止与成功在眼里完全一样**
 * —— 真机上连续三次把「守卫拦脏树、什么都没装」误判成「装完了但功能不生效」，
 * 排查方向全跑去代码。所以每个中止路径都在最后一行打固定前缀，过滤后仍在。
 */
function abort(reason, detail = "") {
  if (detail) say(detail);
  say(`UPDATE_ABORTED ${reason}`);
  process.exit(1);
}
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
    // ⚠️ 这是**正确**的守卫（AGENTS.md：改完必须先 commit 再安装），不要放宽。
    // 但提示要把「什么都没装」说清楚：2026-12-13 真机上它连拦三次，每次都
    // 被误读成「装好了但没生效」，因为中止信息被输出过滤吃掉了。
    abort(
      "dirty-tree",
      [
        "✗ 仓库工作区不干净 —— **本次什么都没安装**（安装态仍是旧的）。",
        "  先 git add -A && git commit，再重跑本脚本。",
        "  未提交的改动：",
        status
          .split("\n")
          .map((l) => `    ${l}`)
          .join("\n"),
      ].join("\n"),
    );
  }
  const branch = git(REPO, ["rev-parse", "--abbrev-ref", "HEAD"]).trim();
  if (branch !== "main") {
    abort(
      "not-main",
      `✗ 当前分支是 ${branch}，脚本要求 main（远程安装源是 main:dsh-as-one）。`,
    );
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
    // ⚠️ 不要用 `shell: true`（2026-12-13）：Node 20+ 会对
    // 「shell:true + 带参数的 args」发 DEP0190 弃用警告写到 stderr。
    // 而调用方（尤其是 PowerShell 包装）常把**任何 stderr 输出**当成错误，
    // 于是**成功**的更新也会显示成失败 —— 真机上连续三次把「守卫拦脏树」
    // 误判成「robocopy 静默失败」，根因就是这里：成功/失败在 stderr 上长得一样。
    // Windows 上 pnpm 是 .cmd shim，用 cmd.exe /c 跑即可，不碰 shell:true。
    const r =
      process.platform === "win32"
        ? spawnSync("cmd.exe", ["/d", "/s", "/c", "pnpm --config.verify-deps-before-run=false build"], {
            cwd: REPO,
            stdio: "inherit",
            windowsHide: true,
          })
        : spawnSync("pnpm", ["--config.verify-deps-before-run=false", "build"], {
            cwd: REPO,
            stdio: "inherit",
            windowsHide: true,
          });
    if (r.status !== 0) throw new Error(`构建退出码 ${r.status ?? "?"}`);
  } catch {
    abort("build-failed", "✗ 构建失败，中止（lib/ 产物不完整时绝不能替换安装态）。");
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
    abort("remote-head-failed", `✗ 读远程头失败：${err.message}`);
  }
  if (remote !== local) {
    say(`推送 ${local} → origin/dsh-as-one …`);
    try {
      git(REPO, ["push", "origin", "main:dsh-as-one"]);
    } catch (err) {
      abort("push-failed", `✗ 推送失败：${err.message}`);
    }
    remote = remoteHead();
  }
  if (remote !== local) {
    abort("remote-head-mismatch", `✗ 远程头 ${remote} ≠ 本地 ${local}，中止（安装态必须装远程已发布的 commit）。`);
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
    abort("lockfile-incomplete", `✗ lockfile 替换不完整（旧 hash 仍出现 ${left} 次），中止`);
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
    abort("robocopy-spawn", `✗ robocopy 启动失败：${r.error?.message ?? "unknown"}`);
  }
  if (r.status >= 8) {
    abort("robocopy-failed", `✗ robocopy 失败（exit ${r.status}）：${src} → ${dest}`);
  }
}

function backupInstalled() {
  if (!fs.existsSync(INSTALLED)) {
    abort("install-dir-missing", `✗ 安装态目录不存在：${INSTALLED}`);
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

/**
 * 根目录复制白名单（task-48，plugin-update 发现 scratch 被带进安装态）：
 * 以 package.json 的 `files` 字段为准（动态读，files 改了脚本自动跟随），
 * 再加 package.json 自身。`files` 里出现目录（lib/locale）时取顶层段，
 * 交给 robocopy 镜像；普通文件逐个 copy。
 *
 * 为什么不用 git ls-files / git status：`.tmp-*` 等 scratch 被 .gitignore 忽略，
 * 洁净守卫看不到，旧实现「根目录所有普通文件」会把它们一并复制进安装态。
 */
export function rootEntriesToMirror(repo) {
  const pkg = JSON.parse(fs.readFileSync(path.join(repo, "package.json"), "utf8"));
  const names = new Set(["package.json"]);
  const declared = Array.isArray(pkg.files) ? pkg.files : [];
  for (const raw of declared) {
    if (typeof raw !== "string") continue;
    // 兼容 "!negation" 与 "./" 前缀，只取顶层段（files 里都是根级条目）。
    const clean = raw.replace(/^!/, "").replace(/^[\\/]+/, "").replace(/^\.\//, "");
    const top = clean.split(/[\\/]/)[0];
    if (top) names.add(top);
  }
  return [...names];
}

/** 安装态根目录下匹配 `.tmp*` / `.tmp-*` 的遗留普通文件（不递归、不含目录）。 */
export function scratchFilesOf(dir) {
  if (!fs.existsSync(dir)) return [];
  return fs
    .readdirSync(dir)
    .filter((name) => name.startsWith(".tmp") && fs.statSync(path.join(dir, name)).isFile())
    .sort();
}

/**
 * 镜像白名单根目录项 + 定向清理历史 scratch。
 * @param {{ mirror?: (src: string, dest: string) => void, log?: (s: string) => void }} [deps]
 *        注入缝：测试可替 robocopy/日志，生产走默认。
 */
export function mirrorInstalled(repo, installed, deps = {}) {
  const mirror = deps.mirror ?? robocopyMirror;
  const log = deps.log ?? say;
  const names = rootEntriesToMirror(repo);
  log(`根目录白名单：${names.join(", ")}`);
  for (const name of names) {
    const src = path.join(repo, name);
    if (!fs.existsSync(src)) continue; // README.md / DETAILS.md 可缺
    const stat = fs.statSync(src);
    if (stat.isDirectory()) {
      mirror(src, path.join(installed, name));
    } else if (stat.isFile()) {
      fs.copyFileSync(src, path.join(installed, name));
    }
  }
  // assets/ 不在 files 里，但用户 m07165 定案：内置音效随包分发，保持镜像。
  const assets = path.join(repo, "assets");
  if (fs.existsSync(assets) && fs.statSync(assets).isDirectory()) {
    mirror(assets, path.join(installed, "assets"));
  }
  // 定向清理：只删安装态根目录 .tmp* 文件，绝不递归、绝不碰 lib/locale/assets/package.json。
  const removed = scratchFilesOf(installed);
  for (const name of removed) {
    fs.unlinkSync(path.join(installed, name));
    log(`  清理 scratch：${name}`);
  }
  if (removed.length === 0) log("  无 scratch 残留");
  return removed;
}

function replaceInstalled() {
  say(`镜像仓库文件 → ${INSTALLED}`);
  mirrorInstalled(REPO, INSTALLED);
}

/* ------------------------------------------------------------------ *
 * 步骤 6：自检
 * ------------------------------------------------------------------ */

const HOST_ENTRIES = [
  "index.js", "core.js", "external-usage.js",
  "bot-dsh.js", "bot-mhy.js",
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
    abort("entry-selfcheck", `✗ 行入口自检 ${bad} 个失败，回滚备份：${path.join(BACKUP_ROOT, fs.readdirSync(BACKUP_ROOT).sort().reverse()[0])}`);
  }
  say(`行入口自检 ALL_OK（${HOST_ENTRIES.length} 个）`);
}

/**
 * 自检：安装态根目录不得有 scratch 残留（task-48，让下次同步立刻暴露回归）。
 * 与 scratchFilesOf 同一口径，只查根目录普通文件，不递归。
 */
export function scratchResidueCheck(installed, deps = {}) {
  const sayFn = deps.say ?? say;
  const failed = deps.failed ?? (() => process.exit(1));
  const left = scratchFilesOf(installed);
  if (left.length > 0) {
    sayFn(`✗ 安装态根目录存在 scratch 残留：${left.join(", ")}`);
    failed();
    return false;
  }
  sayFn(`scratch 残留检查 ALL_OK（无 .tmp* / .tmp-*）`);
  return true;
}

function chunkSetCheck() {
  const repoChunks = fs.readdirSync(path.join(REPO, "lib")).filter((f) => /^chunk-.*\.js$/.test(f));
  const instChunks = fs.readdirSync(path.join(INSTALLED, "lib")).filter((f) => /^chunk-.*\.js$/.test(f));
  const same =
    repoChunks.length === instChunks.length &&
    repoChunks.every((f) => instChunks.includes(f));
  if (!same) {
    abort("chunk-set-mismatch", `✗ chunk 集合不一致：仓库 ${repoChunks.length} 个 / 安装态 ${instChunks.length} 个`);
  }
  say(`chunk 集合一致（${repoChunks.length} 个）`);
  contentCheck();
}

/**
 * 内容一致性检查（2026-12-13 加）。
 *
 * 为什么只查 chunk 文件名不够：真机踩到过一次「文件名集合完全一致、文件数也
 * 都是 80，但安装态跑的是**上一次构建**的字节」—— 于是新功能（pluginReload /
 * 代理注入）明明写进了仓库 `lib/`，运行时却死活不生效，排查方向全跑偏到代码上。
 * `chunkSetCheck` 只比名字与数量，这种情况它看不出来。
 *
 * **第二次踩到（同一天）**：这次是 chunk **文件名全变了**（`chunk-DO7EF2GW` →
 * 安装态仍是旧的 `chunk-LKAVNORI`），而 `chunkSetCheck` 排在 `replaceInstalled()`
 * 之后、`process.exit(1)` 却没能拦住安装完成 —— 脚本仍然打印「更新完成」并触发
 * HMR，用户看到的是「装好了但功能不生效」。根因是 robocopy 在某些情况下静默
 * 不删旧文件（复现不了，但两次事故都指向同一现象）。
 *
 * 所以这里**不再只报警**：发现不一致就**强制重拷一次**（删掉安装态多余的 lib
 * 文件，再整目录复制），重拷后仍不一致才 fail。理由 —— 「自动重拷」的风险是
 * 掩盖根因，但「不重拷」的风险是**用户拿着错的产物以为更新成功**，后者更糟；
 * 而且每次重拷都会打日志，根因仍然可见。
 */
function contentCheck() {
  const repoLib = path.join(REPO, "lib");
  const instLib = path.join(INSTALLED, "lib");
  const diff = diffLib(repoLib, instLib);
  if (diff.length === 0) {
    const count = fs.readdirSync(repoLib).filter((f) => fs.statSync(path.join(repoLib, f)).isFile()).length;
    say(`lib/ 内容一致（${count} 个文件 size+mtime 全对得上）`);
    return;
  }
  say(`⚠ lib/ 与仓库不一致（${diff.length} 个），强制重拷一次：`);
  for (const one of diff.slice(0, 8)) say(`    ${one}`);
  if (diff.length > 8) say(`    …另有 ${diff.length - 8} 个`);
  resyncLib(repoLib, instLib);
  const after = diffLib(repoLib, instLib);
  if (after.length > 0) {
    abort(
      "lib-content-mismatch",
      [
        `✗ 重拷后仍不一致（${after.length} 个）：`,
        ...after.slice(0, 10).map((one) => `    ${one}`),
        "  → 安装态不可信，请手动比对 lib/ 或重跑本脚本。",
      ].join("\n"),
    );
  }
  say(`✓ 重拷后一致（${fs.readdirSync(repoLib).length} 个文件）`);
}

/** 逐文件比对两边的 (size, mtimeMs)；返回人读得懂的不一致清单。 */
function diffLib(repoLib, instLib) {
  const names = fs.readdirSync(repoLib).filter((f) => fs.statSync(path.join(repoLib, f)).isFile());
  const bad = [];
  for (const name of names) {
    const a = path.join(repoLib, name);
    const b = path.join(instLib, name);
    if (!fs.existsSync(b)) {
      bad.push(`${name}（安装态缺失）`);
      continue;
    }
    const sa = fs.statSync(a);
    const sb = fs.statSync(b);
    if (sa.size !== sb.size) {
      bad.push(`${name}（大小 ${sa.size} vs ${sb.size}）`);
    } else if (Math.abs(sa.mtimeMs - sb.mtimeMs) > 2000) {
      bad.push(`${name}（时间戳不同）`);
    }
  }
  // 安装态多出来的文件（典型：上一次构建的孤儿 chunk）也算不一致。
  const repoSet = new Set(names);
  for (const extra of fs.readdirSync(instLib)) {
    if (!repoSet.has(extra) && fs.statSync(path.join(instLib, extra)).isFile()) {
      bad.push(`${extra}（安装态多余的旧文件）`);
    }
  }
  return bad;
}

/** 强行把仓库 lib/ 覆盖到安装态：先删多余文件，再整目录复制。 */
function resyncLib(repoLib, instLib) {
  fs.mkdirSync(instLib, { recursive: true });
  const repoSet = new Set(fs.readdirSync(repoLib));
  for (const name of fs.readdirSync(instLib)) {
    if (!repoSet.has(name) && fs.statSync(path.join(instLib, name)).isFile()) {
      fs.unlinkSync(path.join(instLib, name));
      say(`    删除旧产物：${name}`);
    }
  }
  for (const name of repoSet) {
    const src = path.join(repoLib, name);
    if (!fs.statSync(src).isFile()) continue;
    fs.copyFileSync(src, path.join(instLib, name));
  }
}

function markerCheck() {
  if (!EXPECT_MARKER) return;
  const hits = execFileSync(
    "findstr",
    ["/s", "/i", "/c:" + EXPECT_MARKER, path.join(INSTALLED, "lib", "*.js")],
    { encoding: "utf8", windowsHide: true },
  );
  if (!hits.trim()) {
    abort("marker-missing", `✗ 未在安装态 lib/ 找到标记「${EXPECT_MARKER}」`);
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
  scratchResidueCheck(INSTALLED);
  markerCheck();

  // host 半有变更时触发 HMR 活体重载（无需手动重启 DSH）。
  // client-only 场景不需要：刷新浏览器即可。
  if (scope !== "client-only") await triggerHmr();

  say("");
  if (scope === "client-only") {
    say("✓ 更新完成：仅 client 半变更 —— **刷新浏览器页面即可生效，无需重启 DSH**。");
  } else if (scope === "restart-required") {
    say("✓ 更新完成：host 半有变更 —— **已触发 DSH HMR 活体重载**，无需手动重启。");
    say("  若某行在面板里显示 failed（重组失败），再做一次重组或重启 DSH 即可。");
  } else {
    say("✓ 更新完成：无法比对安装态 commit（lockfile 未解析），已尝试触发 HMR 热载；若未生效请重启 DSH 桌面版。");
  }
  say("注意：lockfile 已同步到新 commit，profile 里 pnpm install/update 不会再把安装态装回旧版。");
  // 机器可读的终态标记（2026-12-13）：调用方常把输出 `Select-String`/`grep`
  // 过滤后再看，一旦过滤词不匹配，**成功与失败在眼里完全一样**（真机上连续
  // 三次把守卫中止误判成「安装完成但没生效」）。所以最后一行固定打这个标记：
  // 过滤后仍然可见，一眼判定本次到底装没装。
  say(`UPDATE_OK ${new Date().toISOString()} scope=${scope}`);
}

/**
 * 触发 DSH 桌面版 host 侧热重载（2026-12-12）。
 *
 * DSH 自带 `@deepseek-ai/dsh-hmr`（desktop profile 已 active）。它默认只监听
 * 「配置」变化（profile patch / home patch / package.json），一旦被触发就会
 * `reconcileProfile()`：对比磁盘与已加载模块，把 profile 目录下（含
 * node_modules 安装态包）变过的插件行**原地替换并重启该行**，全程不重启进程。
 *
 * 纯改插件文件不会触发任何东西 —— 这就是历史上「改完必须手动重启」的真相。
 * 这里往 home patch（`~/.dsh/cordis.patch.yml`）写一行轮转时间戳注释：
 * - 选 home patch 而非 profile patch：后者是手工维护的装载配置正文，不想让脚本碰；
 *   home patch 注释-only 是合法空层，组合语义零变化。
 * - 内容每次都变（时间戳）才会被 chokidar 判为 change。
 * - 写后等 3s 过 chokidar 的 awaitWriteFinish 稳定窗口（默认 2s）。
 *
 * 失败不阻断安装（最坏情况仍需手动重启），只告警。
 */
async function triggerHmr() {
  const homePatch = path.join(os.homedir(), ".dsh", "cordis.patch.yml");
  try {
    // ⚠️ 先等「最近没有请求活动」再重载（2026-12-22）。
    //
    // HMR 重组行的顺序是「先 dispose 旧行、再 apply 新行」。as-one 侧已改成
    // 「dispose 只标 stale、不注销 adapter」（见 src/llm-adapter-registration.ts），
    // 空窗期已经消除；但**正在流式输出的那条请求**仍会跑在旧 runtime 上，
    // 重载后它的后续 chunk 可能撞到已废弃的 core 行。等一个安静窗口再重载，
    // 能把这种「重载打断在途请求」的概率压到最低。
    await waitForQuietActivity();
    let lines = ["[]"];
    if (fs.existsSync(homePatch)) {
      const kept = fs
        .readFileSync(homePatch, "utf8")
        .split(/\r?\n/)
        // ⚠️ 先剥掉可能粘在行尾的标记（早期手工写过 `[]# dev-reload …`，
        // 不剥离会让 `[]` 带着注释一起留下、越积越多）。
        .map((l) => l.replace(/\s*# dev-reload .*$/, "").trimEnd())
        .filter((l) => l && !l.startsWith("# dev-reload "));
      if (kept.length) {
        // 去重：`[]` 只留一次，其余真实内容原样保留。
        lines = [...new Set(kept)];
      }
    }
    lines.push(`# dev-reload ${new Date().toISOString()}`);
    fs.writeFileSync(homePatch, lines.join("\n") + "\n", "utf8");
    say("  已写入 home patch 触发标记 → DSH HMR 将在 ~2s 内活体重载 host 半");
    await new Promise((r) => setTimeout(r, 3000));
    say("  重载后应有 `[as-one] llm adapter registered as \"as-one\"`（或「已接管上一代注册」）日志");
  } catch (err) {
    say(`  ⚠️ HMR 触发失败（最坏情况仍需手动重启 DSH）：${err instanceof Error ? err.message : String(err)}`);
  }
}

/**
 * 等到 as-one 最近 `quietMs` 毫秒内没有请求落盘再继续（2026-12-22）。
 *
 * 判据用 `~/.as-one/logs/requests-YYYYMMDD.jsonl` 的 mtime：每条请求结束都会
 * 写一行，所以「mtime 长时间不动」= 最近没有请求在收尾。这是**近似**信号
 * （长流式请求在结束前也不落盘），因此只作为「别在明显活跃时重载」的软闸，
 * 并设 `budgetMs` 上限 —— 等不到就照常继续，绝不因此卡住部署。
 *
 * @param {{quietMs?: number, budgetMs?: number, pollMs?: number}} [opts]
 */
async function waitForQuietActivity(opts = {}) {
  const quietMs = opts.quietMs ?? 3000;
  const budgetMs = opts.budgetMs ?? 20000;
  const pollMs = opts.pollMs ?? 500;
  const logDir = path.join(os.homedir(), ".as-one", "logs");
  /** 最新一份 requests 日志的 mtime；没有日志就当安静。 */
  const newestMtimeOf = () => {
    try {
      const names = fs
        .readdirSync(logDir)
        .filter((n) => /^requests-\d{8}\.jsonl$/.test(n))
        .sort();
      const last = names.at(-1);
      if (!last) return null;
      return fs.statSync(path.join(logDir, last)).mtimeMs;
    } catch {
      return null;
    }
  };
  const startedAt = Date.now();
  for (;;) {
    const mtime = newestMtimeOf();
    const now = Date.now();
    if (mtime === null || now - mtime >= quietMs) return;
    if (now - startedAt >= budgetMs) {
      say(`  ⚠️ 等了 ${Math.round(budgetMs / 1000)}s 仍有请求活动，照常继续重载`);
      return;
    }
    await new Promise((r) => setTimeout(r, pollMs));
  }
}

const isMain = process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isMain) {
  main().catch((err) => {
    // 未预料到的异常也走同一个终态标记 —— 调用方只需认 `UPDATE_OK` /
    // `UPDATE_ABORTED`，不用去猜退出码（PowerShell 会把任何 stderr 当成失败，
    // 退出码在那边根本不可信）。
    abort("unexpected", `✗ ${err instanceof Error ? err.message : String(err)}`);
  });
}
