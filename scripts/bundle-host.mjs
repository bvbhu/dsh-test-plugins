// Bundle the host half into ONE esbuild build with MULTIPLE entry points — one
// per cordis patch row (bundle refactor, user decision D1):
//   src/index.ts          → lib/index.js       (gateway core row, @bvbhu/as-one)
//   src/core-row.ts       → lib/core.js        (core service row, @bvbhu/as-one/core)
//   src/subagent-row.ts   → lib/subagent.js    (subagent row, @bvbhu/as-one/subagent)
//   src/external-port-row.ts → lib/external-port.js (external port row)
//   src/external-usage-row.ts → lib/external-usage.js (external usage row)
//   src/bot-dsh-row.ts       → lib/bot-dsh.js      (bot 四行合一：channel/chat/notify/persona + 桥接)
//   src/bot-mhy-row.ts       → lib/bot-mhy.js      (Yunzai host row)
//   src/channel-trae-row.ts  → lib/channel-trae.js  (trae channel sub-row)
//   src/channel-workbuddy-row.ts → lib/channel-workbuddy.js (workbuddy channel sub-row)
//   src/channel-sensenova-row.ts → lib/channel-sensenova.js (sensenova channel sub-row)
//   src/channel-minimax-row.ts  → lib/channel-minimax.js  (minimax channel sub-row)
//   （示例行）src/channel-xxx-row.ts    → lib/channel-xxx.js    (channel sub-row)
//   src/channel-codearts-row.ts → lib/channel-codearts.js (codearts channel sub-row)
//   src/plugin-builtin-trae.ts → lib/trae-magpie-plugin.mjs (自带 trae 插件；自包含单文件，不是 patch 行)
//
// `splitting: true` lets esbuild factor modules imported by several rows into
// shared chunks (lib/chunk-*.js) instead of duplicating them in every bundle.
// Run: node scripts/bundle-host.mjs
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import { rmSync, readFileSync, writeFileSync, renameSync, existsSync, readdirSync } from "node:fs";

// esbuild is only a transitive dep in the workspace .pnpm store (tsdown pulls it in);
// resolve it from a few candidate locations so this script runs from any cwd.
async function loadEsbuild() {
  const candidates = [
    new URL("../node_modules/esbuild/lib/main.js", import.meta.url),
    new URL("../../../node_modules/.pnpm/esbuild@0.28.2/node_modules/esbuild/lib/main.js", import.meta.url),
    new URL("../../node_modules/esbuild/lib/main.js", import.meta.url),
    new URL("../../../node_modules/esbuild/lib/main.js", import.meta.url),
  ];
  for (const c of candidates) {
    try {
      return await import(c);
    } catch {}
  }
  throw new Error("esbuild not found — install it or run pnpm install at the workspace root first");
}
const { build } = await loadEsbuild();

const here = dirname(fileURLToPath(import.meta.url));
const pkg = join(here, "..");
const libDir = join(pkg, "lib");

// 构建前先清空本脚本拥有的产物。esbuild 只写新产物、不清理 outdir，历次
// build 的旧 hash chunk（chunk-*.js / panel-host-*.js）会一直堆积成孤儿。
// 保留：client.js/.map（归 bundle-client.mjs 所有，本脚本不重建）、*.d.ts
// （tsc 产物，本脚本不碰）。这样 `npm run build` 前后 lib/ 面稳定，
// 不会出现"上轮的孤儿又留在发布面"的问题。
{
  const preserved = new Set(["client.js", "client.js.map", "index.d.ts", "client.d.ts"]);
  const before = readdirSync(libDir).filter((f) => !preserved.has(f));
  for (const f of before) rmSync(join(libDir, f), { recursive: true, force: true });
  if (before.length) console.log(`cleaned ${before.length} stale artifact(s) from lib/`);
}

// One entry per patch row. esbuild derives each output name from the entry
// basename, so the row entries land as lib/core-row.js etc.; the RENAMES below
// map them onto the package.json exports names (lib/core.js …).
const entries = [
  { entry: "src/index.ts", out: "index.js" },
  { entry: "src/core-row.ts", out: "core.js" },
  { entry: "src/subagent-row.ts", out: "subagent.js" },
  { entry: "src/external-port-row.ts", out: "external-port.js" },
  { entry: "src/external-usage-row.ts", out: "external-usage.js" },
  { entry: "src/bot-dsh-row.ts", out: "bot-dsh.js" },
  { entry: "src/bot-mhy-row.ts", out: "bot-mhy.js" },
  { entry: "src/channel-trae-row.ts", out: "channel-trae.js" },
  { entry: "src/channel-workbuddy-row.ts", out: "channel-workbuddy.js" },
  { entry: "src/channel-sensenova-row.ts", out: "channel-sensenova.js" },
  { entry: "src/channel-minimax-row.ts", out: "channel-minimax.js" },
  { entry: "src/channel-codearts-row.ts", out: "channel-codearts.js" },
  { entry: "src/channel-astudio-row.ts", out: "channel-astudio.js" },
];

const r = await build({
  entryPoints: entries.map((e) => join(pkg, e.entry)),
  bundle: true,
  platform: "node",
  format: "esm",
  outdir: libDir,
  entryNames: "[name]",
  // shared code imported by several rows becomes lib/chunk-*.js
  splitting: true,
  external: [
    "node:*",
    // undici(任务卡 T,用户 2026-12-10 定案):连接复用用的 npm undici 必须走 external
    // —— 它是 npm 安装的独立模块(与 Node 内置 undici 副本不是同一个实例),打进
    // bundle 反而会和宿主/内置冲突且体积暴涨;交给安装态的 node_modules 解析。
    "undici",
    // schemastery 及其依赖由宿主 profile 的 node_modules 解析（repo 不装实体包）。
    "@deepseek-ai/schemastery",
    "@deepseek-ai/cosmokit",
    "@standard-schema/spec",
  ],
  // charset 默认是 ascii —— 那会把内联的 DeepSeek 词表(127k 条 merges,大量
  // Ġ/Ċ 这类字节级字符)整片转成 \uXXXX,白白胀大 1MB 多。产物只给 Node 读,
  // UTF-8 原样保留,加载也更快。
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});

if (r.errors.length) {
  console.error(r.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}

// Rename row outputs onto their export names (lib/core.js …) and keep the
// sourceMappingURL comment + .map file in sync.
for (const e of entries.filter((x) => x.out !== x.entry.replace(/^src\//, "").replace(/\.ts$/, ".js"))) {
  const built = join(libDir, e.entry.replace(/^src\//, "").replace(/\.ts$/, ".js"));
  const target = join(libDir, e.out);
  if (!existsSync(built)) continue;
  let js = readFileSync(built, "utf8");
  js = js.replace(
    new RegExp(`//# sourceMappingURL=${e.entry.replace(/^src\//, "").replace(/\.ts$/, ".js")}\\.map`),
    `//# sourceMappingURL=${e.out}.map`,
  );
  writeFileSync(target, js);
  const builtMap = `${built}.map`;
  if (existsSync(builtMap)) renameSync(builtMap, `${target}.map`);
  rmSync(built);
}

const sizes = entries
  .map((e) => `${e.out} (${(existsSync(join(libDir, e.out)) ? readFileSync(join(libDir, e.out)).length : 0)} bytes)`)
  .join(", ");
console.log(`bundled host rows → lib/ [${sizes}] (+ shared chunks)`);

// ── 自带 trae 插件（task-25, 2026-12-14）─────────────────────────────────
// 插件的 spec 只能指向**本地目录或入口文件**，而插件目录会被单独拷走
// （安装态 ~/.as-one/plugins/… 与 lib/ 不同目录）⇒ 产物必须**自包含单文件**：
// 不能引用 lib/chunk-*.js 共享 chunk。所以这里单独跑一次 esbuild：
// splitting: false + outfile（不用 entryNames/outdir）。
// 入口 src/plugin-builtin-trae.ts 只依赖 core/ 与 node: 内置 ⇒ 无需 external npm 包。
const pluginOut = join(libDir, "trae-magpie-plugin.mjs");
const pluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-trae.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: pluginOut,
  // ⚠️ 不开 splitting：共享 chunk 会让插件不再是单文件。
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (pluginBuild.errors.length) {
  console.error(pluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin trae plugin → lib/trae-magpie-plugin.mjs (${readFileSync(pluginOut).length} bytes)`);

// ── 自带 minimax 插件（task-26, 2026-12-14）─────────────────────────────────
// 同 trae 的理由：插件产物必须自包含单文件，不能引用 lib/chunk-*.js。
// 入口 src/plugin-builtin-minimax.ts 只依赖 core/ 与 node: 内置。
const minimaxPluginOut = join(libDir, "minimax-magpie-plugin.mjs");
const minimaxPluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-minimax.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: minimaxPluginOut,
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (minimaxPluginBuild.errors.length) {
  console.error(minimaxPluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin minimax plugin → lib/minimax-magpie-plugin.mjs (${readFileSync(minimaxPluginOut).length} bytes)`);

// ── 自带 codearts 插件（task-26, 2026-12-14）─────────────────────────────────
// 同上：签名必须在 fetch 里现算（覆盖 URL + body 哈希），产物必须自包含。
const codeartsPluginOut = join(libDir, "codearts-magpie-plugin.mjs");
const codeartsPluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-codearts.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: codeartsPluginOut,
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (codeartsPluginBuild.errors.length) {
  console.error(codeartsPluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin codearts plugin → lib/codearts-magpie-plugin.mjs (${readFileSync(codeartsPluginOut).length} bytes)`);

// ── 自带 sensenova 插件（task-26, 2026-12-14）─────────────────────────────────
// 同上：OpenAI 兼容（chat 族），Bearer api_key，产物必须自包含。
const sensenovaPluginOut = join(libDir, "sensenova-magpie-plugin.mjs");
const sensenovaPluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-sensenova.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: sensenovaPluginOut,
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (sensenovaPluginBuild.errors.length) {
  console.error(sensenovaPluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin sensenova plugin → lib/sensenova-magpie-plugin.mjs (${readFileSync(sensenovaPluginOut).length} bytes)`);

// ── 自带 workbuddy 插件（task-26, 2026-12-14）─────────────────────────────────
// 同上：OpenAI 兼容（chat 族），端点 /v2/chat/completions，build_chat_headers 身份头。
const workbuddyPluginOut = join(libDir, "workbuddy-magpie-plugin.mjs");
const workbuddyPluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-workbuddy.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: workbuddyPluginOut,
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (workbuddyPluginBuild.errors.length) {
  console.error(workbuddyPluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin workbuddy plugin → lib/workbuddy-magpie-plugin.mjs (${readFileSync(workbuddyPluginOut).length} bytes)`);

// ── 自带 astudio 插件（task-26, 2026-12-14）─────────────────────────────────────
// responses 族（@ai-sdk/openai），端点 /model-gateway/v1/responses，
// build_astudio_model_headers 风控头（Bearer + clientType 等）。
const astudioPluginOut = join(libDir, "astudio-magpie-plugin.mjs");
const astudioPluginBuild = await build({
  entryPoints: [join(pkg, "src/plugin-builtin-astudio.ts")],
  bundle: true,
  platform: "node",
  format: "esm",
  outfile: astudioPluginOut,
  splitting: false,
  external: ["node:*"],
  charset: "utf8",
  logLevel: "warning",
  sourcemap: true,
});
if (astudioPluginBuild.errors.length) {
  console.error(astudioPluginBuild.errors.map((e) => e.text).join("\n"));
  process.exit(1);
}
console.log(`bundled builtin astudio plugin → lib/astudio-magpie-plugin.mjs (${readFileSync(astudioPluginOut).length} bytes)`);
