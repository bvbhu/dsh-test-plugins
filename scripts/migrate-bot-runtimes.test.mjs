#!/usr/bin/env node
/**
 * scripts/migrate-bot-runtimes.mjs 回归测试（用户 2026-11-30 定案）。
 *
 * 覆盖：默认扫描不写、--execute 运行中/端口占用拒绝、当前 PID/启动祖先排除
 * 但真实 DSH 仍阻断、hardlink/SHA256 校验失败不更新 DB、排除开关逐项生效、
 * bot_setting 当前值与源目录不一致时拒绝覆盖。
 *
 * 运行：node scripts/migrate-bot-runtimes.test.mjs（纯 node，无网络、无真实 profile）。
 */
import { mkdtempSync, mkdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { parseOptions, relatedProcesses, runMigration, verifyFile, makePlan } from "./migrate-bot-runtimes.mjs";

let passed = 0;
let failed = 0;
const failures = [];

function check(name, cond, detail = "") {
	if (cond) { passed++; console.log(`  ✓ ${name}`); }
	else { failed++; failures.push(name); console.error(`  ✗ ${name}${detail ? `：${detail}` : ""}`); }
}

function mkTmp(prefix) {
	const dir = mkdtempSync(join(tmpdir(), prefix));
	return dir;
}

function makeSource(kind, home, extra = {}) {
	const root = mkTmp("as-one-mig-src-");
	const target = kind === "snowluma" ? root : join(root, "app");
	mkdirSync(target, { recursive: true });
	if (kind === "snowluma") writeFileSync(join(target, "index.mjs"), "console.log('snowluma');\n");
	else writeFileSync(join(target, "app.js"), "require('./package.json');\n");
	for (const [name, content] of Object.entries(extra)) writeFileSync(join(target, name), content);
	return { root, dir: target };
}

function makeDb(home, rows = {}) {
	const dbPath = join(home, "as-one.db");
	const db = new DatabaseSync(dbPath);
	db.exec("CREATE TABLE IF NOT EXISTS bot_setting (k TEXT PRIMARY KEY NOT NULL, v TEXT)");
	for (const [k, v] of Object.entries(rows)) db.prepare("INSERT INTO bot_setting (k, v) VALUES (?, ?)").run(k, v);
	db.close();
	return dbPath;
}

const NO_PROCESSES = () => [];
const FREE_PORTS = async () => false;
const BUSY_PORTS = async () => true;

async function testParseOptions() {
	console.log("parseOptions：参数解析与排除开关");
	const argv = ["--kind", "snowluma", "--source", "D:\\SnowLuma", "--exclude-dir", "logs", "--exclude-file", "\\.(log|lock)$"];
	const opts = parseOptions(argv, { AS_ONE_HOME: "C:\\fake-home" });
	check("kind/source/home 解析", opts.kind === "snowluma" && opts.sourceDir === "D:\\SnowLuma" && opts.home === "C:\\fake-home");
	check("excludeDirs/excludeFiles 收集", opts.excludeDirs.has("logs") && opts.excludeFiles.length === 1 && opts.excludeFiles[0].test("x.log"));
	check("默认 execute=false", opts.execute === false);
	let threw = false;
	try { parseOptions(["--kind", "bogus", "--source", "x"], {}); } catch { threw = true; }
	check("非法 kind 拒绝", threw);
}

function testRelatedProcesses() {
	console.log("relatedProcesses：PID/祖先排除但真实 DSH 仍阻断");
	const selfPid = 2;
	// 当前脚本链：powershell(1) → node 脚本(2)；DSH(3) 是祖先但仍算运行中。
	const withDshAncestor = [
		{ pid: 1, ppid: 0, name: "powershell.exe", command: "launcher" },
		{ pid: 2, ppid: 1, name: "node.exe", command: "node scripts/migrate-bot-runtimes.mjs" },
		{ pid: 3, ppid: 2, name: "DeepSeek Harness.exe", command: "DeepSeek Harness" },
	];
	const found = relatedProcesses(withDshAncestor, selfPid);
	check("祖先链里的真实 DSH 仍阻断", found.some((row) => row.pid === 3));

	// 只有启动器链（powershell/node 脚本）而无真实 DSH：应排除干净。
	const launcherOnly = [
		{ pid: 1, ppid: 0, name: "powershell.exe", command: "launcher" },
		{ pid: 2, ppid: 1, name: "node.exe", command: "node scripts/migrate-bot-runtimes.mjs" },
		{ pid: 4, ppid: 1, name: "powershell.exe", command: "other-script.ps1" },
	];
	check("仅启动器链时排除干净", relatedProcesses(launcherOnly, selfPid).length === 0);

	// 独立运行的 Yunzai 进程：不依赖祖先链也应被发现。
	const standaloneYunzai = [
		{ pid: 10, ppid: 0, name: "Yunzai.exe", command: "app/app.js" },
	];
	check("独立 Yunzai 进程被发现", relatedProcesses(standaloneYunzai, 999).some((row) => row.pid === 10));

	// 2026-11-30 用户实测：QQ 与 VS Code 的崩溃上报子进程命令行都带
	// `--annotation=prod=Electron`，旧判据把它们当成 DSH，迁移永远过不了预检。
	const otherElectronCrashpads = [
		{
			pid: 20,
			ppid: 21,
			name: "crashpad_handler.exe",
			command: '"D:\\Program Files\\QQNT\\crashpad_handler.exe" --no-rate-limit --database=C:\\QQ\\Crashpad --annotation=prod=Electron',
		},
		{
			pid: 22,
			ppid: 23,
			name: "Code.exe",
			command: '"D:\\Program Files\\Microsoft VS Code\\Code.exe" --type=crashpad-handler --annotation=prod=Electron',
		},
	];
	check("其它 Electron 应用的 crashpad 不算 DSH", relatedProcesses(otherElectronCrashpads, 999).length === 0);

	// 真 DSH 在跑时仍要阻断，但它自己的 crashpad 子进程不该让报错列表变长。
	const dshWithCrashpad = [
		{ pid: 30, ppid: 0, name: "DeepSeek Harness.exe", command: "DeepSeek Harness" },
		{ pid: 31, ppid: 30, name: "crashpad_handler.exe", command: "--type=crashpad-handler --annotation=prod=Electron" },
	];
	const dshFound = relatedProcesses(dshWithCrashpad, 999);
	check("DSH 主进程仍被发现", dshFound.some((row) => row.pid === 30));
	check("DSH 的 crashpad 子进程不参与阻断", !dshFound.some((row) => row.pid === 31));
}

async function testDefaultScan() {
	console.log("默认扫描：只预览，不复制、不改配置");
	const home = mkTmp("as-one-mig-home-");
	const { dir: source } = makeSource("snowluma", home, { "data.json": "{}" });
	const dbPath = makeDb(home);
	const opts = parseOptions(["--kind", "snowluma", "--source", source, "--home", home, "--db", dbPath]);
	const result = await runMigration(opts, { processSnapshot: NO_PROCESSES, probePort: FREE_PORTS });
	check("返回 execute:false", result.ok === true && result.execute === false);
	const targetDir = join(home, "runtimes", "snowluma");
	check("目标目录未创建", !statSyncSafe(targetDir));
	check("bot_setting 未写入", readSetting(dbPath, "bot.channel.snowLuma.dir") === undefined);
}

async function testExecutePreflight() {
	console.log("--execute 预检：进程/端口占用拒绝");
	const home = mkTmp("as-one-mig-home-");
	const { dir: source } = makeSource("yunzai", home);
	const dbPath = makeDb(home);
	const opts = parseOptions(["--kind", "yunzai", "--source", source, "--home", home, "--db", dbPath, "--execute"]);
	const processes = [{ pid: 55, ppid: 0, name: "Yunzai.exe", command: "app/app.js" }];
	let result;
	try { result = await runMigration(opts, { processSnapshot: () => processes, probePort: BUSY_PORTS }); }
	catch (err) { result = { ok: false, error: String(err.message ?? err) }; }
	check("拒绝执行", result.ok === false);
	check("错误提到进程与端口", /Yunzai/.test(result.error) && /6379/.test(result.error));
	check("未复制", !statSyncSafe(join(home, "runtimes", "yunzai")));
	check("未改配置", readSetting(dbPath, "bot.mhy.yunzai.dir") === undefined);

	// 端口空闲但进程在跑：同样拒绝。
	try { await runMigration(opts, { processSnapshot: () => processes, probePort: FREE_PORTS }); }
	catch (err) { check("仅进程在跑也拒绝", /Yunzai/.test(String(err.message ?? err))); }
}

async function testVerifyAndDbFailure() {
	console.log("校验失败/DB 更新失败：不更新配置");
	const home = mkTmp("as-one-mig-home-");
	const { dir: source } = makeSource("snowluma", home);
	const dbPath = makeDb(home);
	const opts = parseOptions(["--kind", "snowluma", "--source", source, "--home", home, "--db", dbPath, "--execute"]);
	const result = await runMigration(opts, { processSnapshot: NO_PROCESSES, probePort: FREE_PORTS });
	check("成功执行", result.ok === true && result.execute === true);
	check("配置更新为目标目录", readSetting(dbPath, "bot.channel.snowLuma.dir") === join(home, "runtimes", "snowluma"));

	// verifyFile：内容不一致必须抛错（等价于 SHA256 失败路径）。
	const src = join(source, "index.mjs");
	const bad = mkTmp("as-one-mig-bad-");
	const wrong = join(bad, "index.mjs");
	writeFileSync(wrong, "被篡改的内容，长度也不同");
	let threw = false;
	try { verifyFile(src, wrong); } catch { threw = true; }
	check("verifyFile 校验失败抛错", threw);
	rmSync(bad, { recursive: true, force: true });

	// DB 缺表：文件已复制但配置未改，错误明确。
	const home2 = mkTmp("as-one-mig-home2-");
	const { dir: source2 } = makeSource("snowluma", home2);
	const badDb = join(home2, "empty.db");
	writeFileSync(badDb, "not a database");
	const opts2 = parseOptions(["--kind", "snowluma", "--source", source2, "--home", home2, "--db", badDb, "--execute"]);
	let result2;
	try { result2 = await runMigration(opts2, { processSnapshot: NO_PROCESSES, probePort: FREE_PORTS }); }
	catch (err) { result2 = { ok: false, error: String(err.message ?? err) }; }
	check("DB 失败返回明确错误", result2.ok === false && /bot_setting/.test(result2.error));
	check("失败时文件仍保留在目标", statSyncSafe(join(home2, "runtimes", "snowluma", "index.mjs")));
}

async function testSourceValueGuard() {
	console.log("bot_setting 当前值与源目录不一致时拒绝覆盖");
	const home = mkTmp("as-one-mig-home-");
	const { dir: source } = makeSource("snowluma", home);
	const dbPath = makeDb(home, { "bot.channel.snowLuma.dir": "D:\\Somewhere\\Else" });
	const opts = parseOptions(["--kind", "snowluma", "--source", source, "--home", home, "--db", dbPath, "--execute"]);
	let result;
	try { result = await runMigration(opts, { processSnapshot: NO_PROCESSES, probePort: FREE_PORTS }); }
	catch (err) { result = { ok: false, error: String(err.message ?? err) }; }
	check("值不一致拒绝执行", result.ok === false && /不一致/.test(result.error));
	check("旧值未被覆盖", readSetting(dbPath, "bot.channel.snowLuma.dir") === "D:\\Somewhere\\Else");

	// 值与源一致：允许更新。
	const home2 = mkTmp("as-one-mig-home2-");
	const { dir: source2 } = makeSource("snowluma", home2);
	const dbPath2 = makeDb(home2, { "bot.channel.snowLuma.dir": source2 });
	const opts2 = parseOptions(["--kind", "snowluma", "--source", source2, "--home", home2, "--db", dbPath2, "--execute"]);
	const result2 = await runMigration(opts2, { processSnapshot: NO_PROCESSES, probePort: FREE_PORTS });
	check("值一致时允许更新", result2.ok === true && readSetting(dbPath2, "bot.channel.snowLuma.dir") === join(home2, "runtimes", "snowluma"));
}

function testExcludeFlags() {
	console.log("排除开关：逐项生效并如实报告");
	const home = mkTmp("as-one-mig-home-");
	const { dir: source } = makeSource("snowluma", home, {
		"keep.txt": "保留",
		"drop.log": "丢弃",
		"sub": "",
	});
	mkdirSync(join(source, "logs"), { recursive: true });
	writeFileSync(join(source, "logs", "server.log"), "丢弃目录");
	const opts = parseOptions(["--kind", "snowluma", "--source", source, "--home", home, "--exclude-dir", "logs", "--exclude-file", "\\.log$"]);
	const plan = makePlan(opts);
	check("排除目录生效", plan.excludedDirs === 1);
	check("排除文件生效", plan.excludedFiles === 1);
	check("保留文件仍在计划内", plan.files.some((entry) => entry.rel === "keep.txt"));
	check("排除项不在计划内", !plan.files.some((entry) => entry.rel.includes("drop.log") || entry.rel.includes("logs")));
	check("计划含目录条目", plan.entries.some((entry) => entry.directory));
}

function statSyncSafe(path) {
	try { statSync(path); return true; } catch { return false; }
}

function readSetting(dbPath, key) {
	try {
		const db = new DatabaseSync(dbPath);
		try { return db.prepare("SELECT v FROM bot_setting WHERE k = ?").get(key)?.v; }
		finally { db.close(); }
	} catch { return undefined; }
}

const tests = [
	["parseOptions", () => testParseOptions()],
	["relatedProcesses", () => testRelatedProcesses()],
	["默认扫描", () => testDefaultScan()],
	["预检拒绝", () => testExecutePreflight()],
	["校验/DB 失败", () => testVerifyAndDbFailure()],
	["源值守卫", () => testSourceValueGuard()],
	["排除开关", () => testExcludeFlags()],
];

for (const [name, fn] of tests) {
	try { await fn(); } catch (err) { failed++; failures.push(`${name} 异常`); console.error(`  ✗ ${name} 异常：${String(err?.stack ?? err)}`); }
}

console.log(`\n${passed} passed, ${failed} failed`);
if (failed > 0) { console.error(`失败项：${failures.join("、")}`); process.exitCode = 1; }
