#!/usr/bin/env node
/**
 * 人工 SL/Yunzai 运行目录迁移（用户 2026-11-30 定案）。
 *
 * 默认只扫描预览；只有显式 --execute 才复制。执行前强制检查 DSH、SnowLuma、
 * Yunzai、Redis 进程与 63716/63717/2536/6379 全部释放，运行中拒绝且不提供
 * 绕过开关。本脚本绝不 stop/kill；用户先手动正常停止这些程序，再运行迁移。
 *
 * 成功后以单事务 UPSERT 更新真实真源 bot_setting；不重写 profile、不写绑定表。
 * 用户 2026-11-30 定案：默认整个目录复制迁入（停止后稳定），不默认丢任何文件；
 * 只有显式 --exclude-dir <名> / --exclude-file <正则>（可重复）才逐项排除。
 * 普通文件复制会展开 hardlink；源内相对 symlink 展开为独立目录/文件；越界或失效
 * symlink 直接报错拒绝；逐文件大小 + SHA256 校验，任何失败都不更新配置。
 *
 * 用法（Windows）：
 *   node scripts/migrate-bot-runtimes.mjs --kind snowluma --source "D:\SnowLuma"
 *   node scripts/migrate-bot-runtimes.mjs --kind yunzai --source "D:\bot\yunzai-qqbot\app"
 *   确认预览无误且 DSH/SL/Yunzai/Redis 已正常停止后，给上面命令追加 --execute
 *   可选：--exclude-dir node_modules --exclude-file "\\.log$"
 *
 * 可选：--home <as-one 根目录>（默认 AS_ONE_HOME 或 ~/.as-one）
 *       --db <as-one.db 路径>（默认 <home>/as-one.db）
 */
import {
	closeSync,
	copyFileSync,
	existsSync,
	lstatSync,
	mkdirSync,
	openSync,
	readFileSync,
	readSync,
	readdirSync,
	readlinkSync,
	realpathSync,
	renameSync,
	rmSync,
	statSync,
} from "node:fs";
import { createHash } from "node:crypto";
import { connect as netConnect } from "node:net";
import { homedir } from "node:os";
import { basename, dirname, isAbsolute, join, relative, resolve, sep } from "node:path";
import { execFileSync } from "node:child_process";
import { fileURLToPath } from "node:url";
import { DatabaseSync } from "node:sqlite";

const args = process.argv.slice(2);
/** 从参数构造一次迁移配置；导出供测试以临时目录调用，不触碰真实 profile。 */
export function parseOptions(argv = process.argv.slice(2), env = process.env) {
	function argValue(name, fallback = "") {
		const i = argv.indexOf(name);
		return i >= 0 && argv[i + 1] ? argv[i + 1] : fallback;
	}
	const kind = argValue("--kind").toLowerCase();
	const sourceDir = argValue("--source");
	const execute = argv.includes("--execute");
	if (argv.includes("--help") || argv.includes("-h") || !["snowluma", "yunzai"].includes(kind) || !sourceDir) throw new Error("必须提供 --kind snowluma|yunzai 与 --source");
	const home = resolve(argValue("--home", env.AS_ONE_HOME || join(homedir(), ".as-one")));
	const dbPath = resolve(argValue("--db", join(home, "as-one.db")));
	const runtimeRoot = join(home, "runtimes");
	const targetRoot = kind === "yunzai" ? join(runtimeRoot, "yunzai") : join(runtimeRoot, "snowluma");
	const targetDir = kind === "yunzai" ? join(targetRoot, "app") : targetRoot;
	const configKey = kind === "yunzai" ? "bot.mhy.yunzai.dir" : "bot.channel.snowLuma.dir";
	// 用户定案（2026-11-30）：默认整个目录复制迁入，不默认丢任何文件；只有显式
	// --exclude-dir / --exclude-file 才逐项排除，且必须在扫描预览里如实报告。
	const excludeDirs = new Set();
	const excludeFiles = [];
	for (let i = 0; i < argv.length; i++) {
		if (argv[i] === "--exclude-dir" && argv[i + 1]) excludeDirs.add(argv[i + 1]);
		if (argv[i] === "--exclude-file" && argv[i + 1]) {
			try { excludeFiles.push(new RegExp(argv[i + 1], "i")); } catch { throw new Error(`--exclude-file 正则非法：${argv[i + 1]}`); }
		}
	}
	return { kind, sourceDir, execute, home, dbPath, runtimeRoot, targetRoot, targetDir, configKey, excludeDirs, excludeFiles };
}
const requiredPorts = [63716, 63717, 2536, 6379];

function within(parent, child) {
	const rel = relative(resolve(parent), resolve(child));
	return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== ".." && !isAbsolute(rel));
}

function hashFile(path) {
	const fd = openSync(path, "r");
	const hash = createHash("sha256");
	try {
		const buffer = Buffer.alloc(1024 * 1024);
		let n = 0;
		while ((n = readSync(fd, buffer, 0, buffer.length, null)) > 0) hash.update(buffer.subarray(0, n));
		return hash.digest("hex");
	} finally {
		closeSync(fd);
	}
}

export function verifyFile(source, target) {
	const sourceStat = statSync(source);
	const targetStat = statSync(target);
	if (sourceStat.size !== targetStat.size || hashFile(source) !== hashFile(target)) throw new Error(`复制校验失败：${basename(source)}`);
	return targetStat;
}

function copyVerified(source, target) {
	copyFileSync(source, target, 1); // COPYFILE_EXCL：独立数据副本，绝不保留 hardlink。
	const targetStat = verifyFile(source, target);
	if (targetStat.nlink !== 1) throw new Error(`目标仍为硬链接：${basename(source)}`);
}

function siblingDirs(options) {
	return ["redis", "login"].map((name) => join(dirname(options.sourceDir), name)).filter((path) => existsSync(path));
}
function siblingScripts(options) {
	try {
		return readdirSync(dirname(options.sourceDir))
			.filter((name) => /\.(?:cmd|bat|mjs)$/i.test(name) && !/^probe-/i.test(name))
			.map((name) => join(dirname(options.sourceDir), name))
			.filter((path) => existsSync(path) && lstatSync(path).isFile());
	} catch {
		return [];
	}
}

export function makePlan(options) {
	const sourceRoot = realpathSync(options.sourceDir);
	if (!statSync(sourceRoot).isDirectory()) throw new Error(`源不是目录：${sourceRoot}`);
	if (sourceRoot === realpathSync(process.env.SystemRoot || "C:\\Windows")) throw new Error("不能迁移系统目录");
	if (within(options.targetRoot, sourceRoot) || within(sourceRoot, options.targetRoot)) throw new Error("源目录与目标目录不能互相包含");
	if (options.kind === "yunzai" && !existsSync(join(sourceRoot, "app.js"))) throw new Error("Yunzai --source 必须指向含 app.js 的 app 目录");
	if (options.kind === "snowluma" && !existsSync(join(sourceRoot, "index.mjs"))) throw new Error("SnowLuma --source 必须指向含 index.mjs 的根目录");
	const entries = [];
	const visited = new Set();
	let excludedDirCount = 0;
	let excludedFileCount = 0;
	let symlinks = 0;
	let hardlinks = 0;
	function walk(dir, outputRel, realRoot) {
		let realDir;
		try { realDir = realpathSync(dir); } catch { throw new Error(`失效符号链接：${dir}；请先手动处理再迁移`); }
		if (visited.has(realDir)) return;
		visited.add(realDir);
		entries.push({ source: dir, rel: outputRel, directory: true });
		for (const name of readdirSync(dir)) {
			const source = join(dir, name);
			const rel = outputRel ? join(outputRel, name) : name;
			const st = lstatSync(source);
			if (st.isSymbolicLink()) {
				symlinks++;
				let linked;
				try { linked = realpathSync(source); } catch { throw new Error(`失效符号链接：${source}；请先手动处理再迁移`); }
				if (!within(realRoot, linked)) throw new Error("发现指向源目录外的符号链接，已拒绝；请先手动处理");
				if (statSync(source).isDirectory()) walk(source, rel, realRoot);
				else entries.push({ source, rel, directory: false });
			} else if (st.isDirectory()) {
				if (options.excludeDirs.has(name)) { excludedDirCount++; continue; }
				walk(source, rel, realRoot);
			} else if (st.isFile()) {
				if (options.excludeFiles.some((pattern) => pattern.test(name))) { excludedFileCount++; continue; }
				if (st.nlink > 1) hardlinks++;
				entries.push({ source, rel, directory: false });
			}
		}
	}
	walk(sourceRoot, "", realpathSync(sourceRoot));
	if (options.kind === "yunzai") {
		if (within(options.targetRoot, dirname(sourceRoot)) || within(dirname(sourceRoot), options.targetRoot)) throw new Error("Yunzai 同级目录与目标不能互相包含");
		for (const sibling of siblingDirs(options)) walk(sibling, relative(dirname(sourceRoot), sibling), realpathSync(sibling));
		for (const script of siblingScripts(options)) entries.push({ source: script, rel: relative(dirname(sourceRoot), script), directory: false });
	}
	const files = entries.filter((entry) => !entry.directory);
	const bytes = files.reduce((sum, entry) => sum + statSync(entry.source).size, 0);
	const siblings = options.kind === "yunzai"
		? [...siblingDirs(options).map((path) => ({ name: basename(path), files: entries.filter((entry) => !entry.directory && within(path, entry.source)).length, bytes: entries.filter((entry) => !entry.directory && within(path, entry.source)).reduce((sum, entry) => sum + statSync(entry.source).size, 0) })), ...siblingScripts(options).map((path) => ({ name: basename(path), files: 1, bytes: statSync(path).size }))]
		: [];
	return { entries, files, bytes, excludedDirs: excludedDirCount, excludedFiles: excludedFileCount, symlinks, hardlinks, siblings };
}

function probePort(port, timeoutMs = 1500) {
	return new Promise((done) => {
		const socket = netConnect({ host: "127.0.0.1", port });
		let settled = false;
		const finish = (busy) => {
			if (settled) return;
			settled = true;
			socket.removeAllListeners();
			socket.destroy();
			done(busy);
		};
		socket.once("connect", () => finish(true));
		socket.once("error", () => finish(false));
		socket.setTimeout(timeoutMs, () => finish(false));
	});
}

/** Windows 用 PowerShell 精确列进程；其它平台用 ps。只读，不发送终止信号。 */
function processSnapshot() {
	const script = "Get-CimInstance Win32_Process | Select-Object ProcessId,ParentProcessId,Name,CommandLine | ConvertTo-Json -Compress";
	try {
		const text = execFileSync("powershell.exe", ["-NoProfile", "-NonInteractive", "-Command", script], { encoding: "utf8", windowsHide: true, timeout: 20_000 });
		const parsed = JSON.parse(text || "[]");
		return (Array.isArray(parsed) ? parsed : [parsed]).filter(Boolean).map((row) => ({ pid: Number(row.ProcessId), ppid: Number(row.ParentProcessId), name: String(row.Name ?? ""), command: String(row.CommandLine ?? "") }));
	} catch {
		try {
			const text = execFileSync("ps", ["-eo", "pid=,ppid=,comm=,args="], { encoding: "utf8", timeout: 20_000 });
			return text.split(/\r?\n/).filter(Boolean).map((line) => {
				const match = /^\s*(\d+)\s+(\d+)\s+(\S+)\s*(.*)$/.exec(line);
				return match ? { pid: Number(match[1]), ppid: Number(match[2]), name: match[3], command: match[4] } : null;
			}).filter(Boolean);
		} catch {
			return null;
		}
	}
}

export function relatedProcesses(processes, selfPid = process.pid) {
	// DSH 是用户手动运行本脚本时的祖先；祖先链只用于排除“当前脚本会话”，不能
	// 把真正的 DSH host 一并忽略。因此仅排除 node/脚本与 powershell 等启动器，
	// Electron/DeepSeek Harness 即使出现在祖先链也仍然算运行中的 DSH。
	const scriptChain = new Set([selfPid]);
	let cursor = selfPid;
	while (true) {
		const self = processes.find((row) => row.pid === cursor);
		if (!self) break;
		cursor = self.ppid;
		if (scriptChain.has(cursor)) break;
		const parent = processes.find((row) => row.pid === cursor);
		if (!parent || !/^(?:node|nodejs|powershell|powershell_ise|pwsh|cmd|conhost|WindowsTerminal|openconsole)(?:\.exe)?$/i.test(parent.name)) break;
		scriptChain.add(cursor);
	}
	const excluded = (row) => scriptChain.has(row.pid)
		|| row.pid === selfPid
		|| (/\b(?:node|powershell|pwsh|cmd|conhost)(?:\.exe)?\b/i.test(row.name) && /migrate-bot-runtimes\.mjs/i.test(row.command));
	/**
	 * Electron 的崩溃上报子进程（QQ / VS Code / DSH 都有）命令行固定带
	 * `--annotation=prod=Electron`，会被下面 `electron` 兜底规则误判成 DSH：
	 * 2026-11-30 用户实测报出 QQ.exe 与 VS Code 的 crashpad_handler，把迁移
	 * 一直挡在预检。它不监听端口、不持有 as-one.db，也不是要先停的业务进程，
	 * **一律排除**；真正的 DSH 主进程仍由 `DeepSeek Harness` 命中，不会漏检。
	 */
	const isCrashpad = (row) => /--type=crashpad-handler|--monitor-self-annotation=ptype=crashpad-handler/i.test(row.command)
		|| /^crashpad_handler(?:\.exe)?$/i.test(row.name);
	const roots = processes.filter((row) => !excluded(row) && !isCrashpad(row) && /\b(?:DeepSeek Harness|dsh(?:\.exe)?|electron|SnowLuma|Yunzai|redis-server|memurai)(?:\.exe)?\b/i.test(`${row.name} ${row.command}`));
	const selected = new Map(roots.map((row) => [row.pid, row]));
	let changed = true;
	while (changed) {
		changed = false;
		for (const row of processes) {
			if (!excluded(row) && !isCrashpad(row) && !selected.has(row.pid) && selected.has(row.ppid)) { selected.set(row.pid, row); changed = true; }
		}
	}
	return [...selected.values()].map((row) => ({ pid: row.pid, name: row.name })).sort((a, b) => a.pid - b.pid);
}

function updateBotSetting(options) {
	if (!existsSync(options.dbPath)) throw new Error(`找不到 as-one.db：${options.dbPath}（用 --db 指定；没有库时不会创建新库）`);
	const db = new DatabaseSync(options.dbPath);
	try {
		db.exec("PRAGMA busy_timeout = 5000;");
		// node:sqlite 打开 WAL 库时会自动读取 -wal/-shm；不手工替换主文件，避免丢最近提交。
		const table = db.prepare("SELECT 1 AS ok FROM sqlite_master WHERE type='table' AND name='bot_setting'").get();
		if (!table) throw new Error("as-one.db 没有 bot_setting 表；请先启动 DSH 完成 schema 初始化，再手动停止 DSH 后重试");
		const columns = db.prepare("PRAGMA table_info(bot_setting)").all().map((row) => row.name);
		if (!columns.includes("k") || !columns.includes("v")) throw new Error("bot_setting 表结构不完整（需要 k/v 列）；未改配置");
		const integrity = db.prepare("PRAGMA quick_check").get();
		if (Object.values(integrity)[0] !== "ok") throw new Error("SQLite quick_check 未通过；未改配置");
		// 用户 2026-11-30 定案：更新前校验当前值确实指向本次源目录（realpath 规范化
		// 相等），否则说明预览之后配置已变化（或指向别处），拒绝覆盖，避免旧预览/
		// 命令把新路径改回去。值缺失时允许写入（首次配置）。
		const sourceReal = realpathSync(options.sourceDir);
		const currentRow = db.prepare("SELECT v FROM bot_setting WHERE k = ?").get(options.configKey);
		if (currentRow && typeof currentRow.v === "string" && currentRow.v.trim() !== "") {
			let currentReal = null;
			try { currentReal = realpathSync(currentRow.v); } catch { /* 指向已不存在的路径同样视为不一致 */ }
			if (currentReal !== sourceReal) {
				throw new Error(`bot_setting.${options.configKey} 当前值（${currentRow.v}）与本次源目录（${options.sourceDir}）不一致，配置可能已变化；拒绝覆盖。请核对后再运行`);
			}
		}
		db.exec("BEGIN IMMEDIATE");
		try {
			db.prepare("INSERT INTO bot_setting (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v=excluded.v").run(options.configKey, options.targetDir);
			db.exec("COMMIT");
		} catch (err) {
			db.exec("ROLLBACK");
			throw err;
		}
	} finally {
		db.close();
	}
}

export async function runMigration(options, deps = {}) {
	let plan;
	try {
		plan = makePlan(options);
	} catch (err) {
		throw new Error(`扫描失败：${err instanceof Error ? err.message : String(err)}`);
	}
	console.log(`迁移类型：${options.kind}`);
	console.log(`源目录：${realpathSync(options.sourceDir)}`);
	console.log(`目标目录：${options.targetDir}`);
	console.log(`文件：${plan.files.length} 个，${(plan.bytes / 1024 / 1024).toFixed(1)} MiB`);
	if (plan.excludedDirs > 0 || plan.excludedFiles > 0) {
		console.log(`显式排除：${plan.excludedDirs} 个目录、${plan.excludedFiles} 个文件（由 --exclude-dir/--exclude-file 指定，默认整目录复制不丢文件）`);
	} else {
		console.log("排除：无（默认整目录复制，包括 node_modules 等依赖目录）");
	}
	console.log(`符号链接：${plan.symlinks} 个（源内展开、越界/失效拒绝）；硬链接：${plan.hardlinks} 个（展开为独立文件）`);
	if (options.kind === "yunzai") {
		console.log(`同级依赖：${plan.siblings.map((entry) => entry.name).join("、") || "无"}；Redis/login/启动脚本会一并复制`);
		console.log("依赖说明：整目录复制，node_modules 也一起迁移；外部 pnpm-store 不会作为第二真源复制。");
	}
	if (!options.execute) {
		console.log("\n仅扫描预览，未复制、未改配置。确认无误并手动正常停止 DSH/SL/Yunzai/Redis 后，追加 --execute 再运行。");
		return { ok: true, execute: false };
	}

	const processes = (deps.processSnapshot ?? processSnapshot)();
	if (processes === null) {
		throw new Error("无法读取系统进程列表；为避免运行中复制，拒绝执行。请确认进程查看权限后重试。");
	}
	const running = relatedProcesses(processes);
	const ports = await Promise.all(requiredPorts.map(async (port) => ({ port, busy: await (deps.probePort ?? probePort)(port) })));
	const busyPorts = ports.filter((row) => row.busy).map((row) => row.port);
	if (running.length > 0 || busyPorts.length > 0) {
		throw new Error(`执行前预检未通过：${running.length ? `发现 ${running.length} 个 DSH/SL/Yunzai/Redis 相关进程` : ""}${running.length && busyPorts.length ? "；" : ""}${busyPorts.length ? `端口 ${busyPorts.join("、")} 仍被监听` : ""}。${running.length ? `相关进程：${running.map((row) => `${row.name}(PID ${row.pid})`).join("、")}。` : ""}请手动正常停止 DSH、SnowLuma、Yunzai 与 Redis，释放 63716/63717/2536/6379 后再重试。本脚本不会关闭任何进程，也没有绕过开关。`);
	}
	if (existsSync(options.targetRoot) && readdirSync(options.targetRoot).length > 0) {
		throw new Error(`目标已存在且非空：${options.targetRoot}；请先备份或移除旧副本。未复制、未改配置。`);
	}
	const staging = join(options.runtimeRoot, `.migrate-${options.kind}-${process.pid}-${Date.now()}`);
	mkdirSync(options.runtimeRoot, { recursive: true });
	mkdirSync(staging, { recursive: true });
	let verified = 0;
	try {
		for (const entry of plan.entries) {
			const target = join(staging, entry.rel);
			if (entry.directory) mkdirSync(target, { recursive: true });
			else {
				mkdirSync(dirname(target), { recursive: true });
				copyVerified(entry.source, target);
			}
		}
		for (const entry of plan.entries) {
			if (entry.directory) continue;
			const target = join(staging, entry.rel);
			// 错误信息带上实际 size/hash：整目录复制几千个文件时，「校验失败」但不说
			// 差在哪，只能靠猜（2026-11-30 用户实测 .git/config 就卡在这里）。
			if (!existsSync(target)) throw new Error(`迁移后校验失败：${entry.rel}（目标不存在）`);
			const sourceStat = statSync(entry.source);
			const targetStat = statSync(target);
			if (sourceStat.size !== targetStat.size) throw new Error(`迁移后校验失败：${entry.rel}（大小 src=${sourceStat.size} dst=${targetStat.size}）`);
			const sourceHash = hashFile(entry.source);
			const targetHash = hashFile(target);
			if (sourceHash !== targetHash) throw new Error(`迁移后校验失败：${entry.rel}（同为 ${sourceStat.size} B，hash src=${sourceHash.slice(0, 12)} dst=${targetHash.slice(0, 12)}）`);
			verified++;
		}
		if (existsSync(options.targetRoot)) rmSync(options.targetRoot, { recursive: true });
		renameSync(staging, options.targetRoot);
	} catch (err) {
		rmSync(staging, { recursive: true, force: true });
		throw new Error(`复制/校验失败：${err instanceof Error ? err.message : String(err)}。未更新配置。`);
	}
	try {
		updateBotSetting(options);
	} catch (err) {
		throw new Error(`文件已复制并校验，但 bot_setting 更新失败：${err instanceof Error ? err.message : String(err)}。目标文件保留在 ${options.targetRoot}；配置未改变。排除数据库占用/权限问题后可重新手动运行或回滚。`);
	}
	console.log(`\n✓ 已复制并逐文件校验 ${verified} 个文件。`);
	console.log(`✓ bot_setting.${options.configKey} 已原子更新为 ${options.targetDir}`);
	console.log("未关闭任何进程。现在可手动启动 DSH；Yunzai 无需重装依赖（node_modules 已整目录复制）。");
	return { ok: true, execute: true, verified, targetDir: options.targetDir, configKey: options.configKey };
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const options = parseOptions(args);
  try { await runMigration(options); } catch (err) {
    console.error(`✗ ${err instanceof Error ? err.message : String(err)}`);
    process.exitCode = 1;
  }
}
