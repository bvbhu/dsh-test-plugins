#!/usr/bin/env node
/**
 * 仓库卫生静态检查 —— 把 AGENTS.md 里那些「靠人记」的硬约束变成会红的检查。
 *
 * 覆盖面(每一条都对应一段已删掉的文字):
 * 1. `lib/` 完整性:产物数量与必备文件。防的是 build 中途失败把 `lib/` 清成
 *    4 个文件还照常提交(2026-12-04 真实事故,事后靠 `git checkout -- lib` 救回 78 个)。
 * 2. 禁止入库的路径:数据库、日志、临时文件、内部文档目录。
 * 3. 测试文件位置:只在 src/ core/ panel/ test/ 下,不许散落别处。
 *
 * 刻意保持零依赖(fs + git ls-files),和 test/arch.test.ts 同风格。
 */
import { execFileSync } from "node:child_process";
import { existsSync, readdirSync, statSync } from "node:fs";
import { dirname, join, relative } from "node:path";
import { fileURLToPath } from "node:url";

const root = join(dirname(fileURLToPath(import.meta.url)), "..");

const problems = [];
const notes = [];

function fail(msg) {
  problems.push(msg);
}

/** 递归列出目录下的文件(相对 root,正斜杠)。 */
function walk(dir) {
  const out = [];
  const stack = [dir];
  while (stack.length > 0) {
    const cur = stack.pop();
    let entries;
    try {
      entries = readdirSync(cur, { withFileTypes: true });
    } catch {
      continue;
    }
    for (const e of entries) {
      const full = join(cur, e.name);
      if (e.isDirectory()) stack.push(full);
      else if (e.isFile()) out.push(relative(root, full).replaceAll("\\", "/"));
    }
  }
  return out;
}

// ---------------------------------------------------------------------------
// 1. lib/ 完整性
// ---------------------------------------------------------------------------
const LIB_DIR = join(root, "lib");
/**
 * `lib/` 的产物基线:2026-12-06 实测 78 个;2026-12-13 bot 四行合一后
 * esbuild splitting 产出的共享 chunk 变少,clean build 实测 64 个;
 * 2026-12-18 合并 external-port 行进网关 + 清理 6 个 channel-* 行后,
 * 行入口只剩 5 个(index/core/external-usage/bot-dsh/bot-mhy),clean build 实测 48 个。
 * 2026-12-20 六个自带 magpie 插件迁出（不再 bundle 进 lib/）,clean build 实测 38 个。
 * 这条检查要拦的是「build 中途失败只剩 4 个」的事故形态,不是卡正常增删;
 * 下限留 32（实测 38 - 6 的安全余量）,仍远高于 4,且缺 client.js/.map 会另外直接报错。
 */
const LIB_MIN_FILES = 32;
const LIB_REQUIRED = ["client.js", "client.js.map"];

if (!existsSync(LIB_DIR)) {
  fail("lib/ 不存在 —— 安装端加载的就是它,源码改了必须 `pnpm build`");
} else {
  const libFiles = walk(LIB_DIR);
  if (libFiles.length < LIB_MIN_FILES) {
    fail(
      `lib/ 只有 ${libFiles.length} 个文件(< ${LIB_MIN_FILES})—— 这是 build 中途失败的残留形态。` +
        `先 \`git checkout -- lib\` 还原,再重新 build;绝不要带着它提交或安装`,
    );
  }
  for (const name of LIB_REQUIRED) {
    if (!libFiles.includes(`lib/${name}`)) {
      fail(`lib/${name} 缺失 —— client 半产物不完整`);
    }
  }
  notes.push(`lib/ 产物 ${libFiles.length} 个`);
}

// ---------------------------------------------------------------------------
// 2. 禁止入库路径
// ---------------------------------------------------------------------------
/** 命中即失败:本地数据、密钥库、日志、临时产物。 */
const FORBIDDEN_TRACKED = [
  { re: /\.(db|db-wal|db-shm)$/i, why: "数据库文件不入库" },
  { re: /\.log$/i, why: "日志不入库" },
  { re: /(^|\/)\.tmp[-.]/i, why: "临时文件不入库" },
  { re: /^\.update-backup\//i, why: "安装备份只做本地回滚,不入库" },
  { re: /^\.screens\//i, why: "调试图不入库" },
  { re: /^\.wt\//i, why: "git worktree 不入库" },
  { re: /^\.agents\//i, why: "子代理工作目录不入库" },
];

const tracked = execFileSync("git", ["ls-files", "-z"], { cwd: root, encoding: "utf8" })
  .split("\0")
  .filter(Boolean);

for (const file of tracked) {
  for (const { re, why } of FORBIDDEN_TRACKED) {
    if (re.test(file)) fail(`${file} 已被 git 跟踪:${why}`);
  }
}

/** `docs/` 默认不入库(内部调研笔记),只放行显式白名单。 */
const DOCS_ALLOW = new Set(["docs/channel-onboarding.md"]);
for (const file of tracked) {
  if (file.startsWith("docs/") && !DOCS_ALLOW.has(file)) {
    fail(`${file} 已入库 —— docs/ 默认不入库(只在白名单内的才放行)`);
  }
}

// ---------------------------------------------------------------------------
// 3. 测试文件位置
// ---------------------------------------------------------------------------
const TEST_ROOTS = ["src/", "core/", "panel/", "test/"];
const strayTests = tracked.filter(
  (f) => /\.test\.ts$/.test(f) && !TEST_ROOTS.some((p) => f.startsWith(p)),
);
for (const f of strayTests) {
  fail(`${f} 位置不对 —— 测试必须就近放在 src/ core/ panel/,跨模块装配放 test/`);
}

// ---------------------------------------------------------------------------
// 输出
// ---------------------------------------------------------------------------
if (problems.length > 0) {
  console.error("[as-one] 仓库卫生检查失败:\n");
  for (const p of problems) console.error(`  ✗ ${p}`);
  console.error("");
  process.exit(1);
}

console.log(`[as-one] 仓库卫生检查通过(${tracked.length} 个跟踪文件;${notes.join(";")})`);
