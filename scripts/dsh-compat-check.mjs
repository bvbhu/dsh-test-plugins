/**
 * DSH 升级兼容自检（只读；访问 npm registry，不写仓库、不动 lib/）。
 *
 * 用法：node scripts/dsh-compat-check.mjs [targetVersion]
 *   targetVersion 省略时读 @deepseek-ai/dsh 的 dist-tags（优先 alpha，否则 next）。
 *
 * 一条命令回答三件事：
 *   1. 版本门禁：package.json 的 engines.dsh 是否接受 target（semver 预发布感知）；
 *   2. 升级指南清单：从当前下界「之后」到 target 的每段指南条目 × 源码启发式命中；
 *   3. 窄口探针：as-one 实际依赖的 DSH 小包面（workspace/agent/llm/session-controller/
 *      session-projection/client 三件套/ui-react React 版本）在 target 里是否仍在。
 *
 * 纯函数（semver、指南解析、标识符抽取、源码匹配）导出供单测；
 * main 仅在脚本被直接执行时运行（import 时不触发）。
 */

import { execFileSync } from "node:child_process";
import { existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { pathToFileURL } from "node:url";

// ─── 纯函数：semver（小比较，零依赖） ─────────────────────────────────

/** 解析 "1.2.3-pre.1+build" → { major, minor, patch, pre }。 */
export function parseVersion(s) {
	const m = /^(\d+)\.(\d+)\.(\d+)(?:-([0-9A-Za-z.-]+))?(?:\+([0-9A-Za-z.-]+))?$/.exec(String(s).trim());
	if (!m) throw new Error(`bad semver: ${s}`);
	return { major: +m[1], minor: +m[2], patch: +m[3], pre: m[4] ? m[4].split(".") : null };
}

const cmpIdent = (a, b) => {
	const na = Number(a), nb = Number(b);
	if (!isNaN(na) && !isNaN(nb)) return na - nb;
	if (!isNaN(na)) return -1;
	if (!isNaN(nb)) return 1;
	return a < b ? -1 : a > b ? 1 : 0;
};

/** semver 序比较（不含 build 元数据）。 */
export function cmpVersion(aStr, bStr) {
	const a = parseVersion(aStr), b = parseVersion(bStr);
	for (const k of ["major", "minor", "patch"]) if (a[k] !== b[k]) return a[k] - b[k];
	if (!a.pre && !b.pre) return 0;
	if (!a.pre) return 1;
	if (!b.pre) return -1;
	const n = Math.max(a.pre.length, b.pre.length);
	for (let i = 0; i < n; i++) {
		const x = a.pre[i], y = b.pre[i];
		if (x === undefined) return -1;
		if (y === undefined) return 1;
		const c = cmpIdent(x, y);
		if (c) return c;
	}
	return 0;
}

const comp = (op, v, c) => {
	switch (op) {
		case ">=": return cmpVersion(v, c) >= 0;
		case "<=": return cmpVersion(v, c) <= 0;
		case ">": return cmpVersion(v, c) > 0;
		case "<": return cmpVersion(v, c) < 0;
		default: return cmpVersion(v, c) === 0;
	}
};

/**
 * semver 范围判断（支持 || 与预发布规则）：
 * 预发布版本 v 只在与它同 [major,minor,patch] 元组且带预发布的比较器存在时匹配。
 */
export function satisfies(version, range) {
	const v = parseVersion(version);
	return String(range)
		.split("||")
		.map((a) => a.trim().split(/\s+/).filter(Boolean))
		.some((comps) => {
			// ^/~ 按下界近似（>=），上界不展开：本脚本的判官用途是门禁粗查，
			// 仓库声明的范围本身用显式 >=/< 写，^/~ 只出现在兜底场景。
			const named = comps.map((p) => {
				const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(p);
				return { op: m[1] === "^" || m[1] === "~" ? ">=" : (m[1] || ">="), c: m[2] };
			});
			if (!v.pre) return named.every(({ op, c }) => comp(op, version, c));
			return (
				named.some(({ c }) => {
					const t = parseVersion(c);
					return t.pre && t.major === v.major && t.minor === v.minor && t.patch === v.patch;
				}) &&
				named.every(({ op, c }) => comp(op, version, c))
			);
		});
}

/** engines.dsh 的下界（第一个比较器的版本；用于指南段筛选）。 */
export function lowerBoundOf(range) {
	const first = String(range).split("||")[0].trim().split(/\s+/).filter(Boolean)[0];
	const m = /^(>=|<=|>|<|=|\^|~)?(.+)$/.exec(first);
	return m[2];
}

// ─── 纯函数：升级指南解析 ─────────────────────────────────────────────

/**
 * 解析 upgrade-guide README：## v<版本> 段 + 表格行 → [{ version, items: [{ item, summary }] }]。
 * 表格行形如 | Item | 摘要 | … | 中文链接 | 英文链接 |；跳过表头与分隔行。
 */
export function parseGuideSections(readme) {
	const sections = [];
	let current = null;
	for (const line of String(readme).split(/\r?\n/)) {
		const head = /^##\s+(v\S+)\s*$/.exec(line);
		if (head) {
			current = { version: head[1].slice(1), items: [] };
			sections.push(current);
			continue;
		}
		if (!current) continue;
		const cells = line.split("|").map((c) => c.trim()).filter((c) => c !== "");
		if (cells.length < 3) continue;
		if (/^-{3,}$/.test(cells[0]) || cells[0].toLowerCase() === "item") continue;
		current.items.push({ item: cells[0], summary: cells[1] });
	}
	return sections;
}

/** 从下界「之后」到 target（含 target 段）的指南段，按 semver 升序。 */
export function guideVersionsInScope(sections, lowerBound, target) {
	return sections
		.map((s) => s.version)
		.filter((v) => cmpVersion(v, lowerBound) > 0 && cmpVersion(v, target) <= 0)
		.sort((a, b) => cmpVersion(a, b));
}

// ─── 纯函数：敏感标识符抽取 + 源码匹配 ────────────────────────────────

/**
 * 从标题/摘要里抽取敏感标识符（启发式）：
 * 反引号里的词（≥4）、camelCase（≥5）、snake_case（≥5）、含点的路径式标识（≥2 段）。
 * 不抽裸 PascalCase 单词（指南英文摘要里 "Cordis"/"Session" 这类散文词噪声太大；
 * 真正的代码标识符在指南里几乎都带反引号或驼峰/下划线形态）。
 * 再做一步去噪：若某标识符是另一标识符的严格子串则丢弃（如 workspace ⊂ workspace.rename）。
 */
export function extractIdentifiers(text) {
	const raw = new Set();
	for (const m of String(text).matchAll(/`([^`]+)`/g)) {
		const t = m[1].trim();
		if (t.length >= 4 && /^[A-Za-z0-9_.:{}(),\s-]+$/.test(t)) raw.add(t);
	}
	for (const m of String(text).matchAll(/\b([a-z]+(?:[A-Z][a-z0-9]+)+)\b/g)) raw.add(m[1]);
	for (const m of String(text).matchAll(/\b([a-z]+(?:_[a-z0-9]+)+)\b/g)) raw.add(m[1]);
	for (const m of String(text).matchAll(/`?([A-Za-z0-9]+(?:\.[A-Za-z0-9:-]+)+)`?/g)) {
		if (m[1].split(".").length >= 2 && m[1].length >= 5) raw.add(m[1]);
	}
	const all = [...raw].filter((id) => !/^https?$/.test(id));
	return all.filter((id) => !all.some((other) => other !== id && other.includes(id)));
}

/**
 * 在源码目录里按标识符做字面匹配（跳过 .test. 文件；只 .ts/.tsx）。
 * 返回 Map<identifier, [{ file, line }]>；命中按文件聚合，每标识符最多列 5 处。
 */
export function collectSourceMatches(identifiers, repoRoot) {
	const roots = ["src", "core", "panel", "panel-ui"];
	const files = [];
	for (const root of roots) {
		const dir = join(repoRoot, root);
		if (!existsSync(dir)) continue;
		walk(dir, files);
	}
	const sourceFiles = files.filter((f) => /\.(ts|tsx)$/.test(f) && !/\.test\./.test(f));
	const result = new Map();
	for (const id of identifiers) {
		const hits = [];
		for (const file of sourceFiles) {
			let content = "";
			try {
				content = readFileSync(file, "utf8");
			} catch {
				continue;
			}
			const lines = content.split(/\r?\n/);
			for (let i = 0; i < lines.length; i++) {
				if (lines[i].includes(id)) hits.push({ file: toPosix(file.slice(repoRoot.length + 1)), line: i + 1 });
			}
		}
		if (hits.length > 0) result.set(id, hits.slice(0, 5));
	}
	return result;
}

function walk(dir, out) {
	for (const e of readdirSafe(dir)) {
		const p = join(dir, e);
		if (e === "node_modules" || e === "lib" || e.startsWith(".")) continue;
		const st = statSafe(p);
		if (!st) continue;
		if (st.isDirectory()) walk(p, out);
		else out.push(p);
	}
}

function readdirSafe(dir) {
	try {
		return readdirSync(dir);
	} catch {
		return [];
	}
}
function statSafe(p) {
	try {
		return statSync(p);
	} catch {
		return null;
	}
}
function toPosix(p) {
	return p.split("\\").join("/");
}
function rel(root, file) {
	const r = toPosix(root);
	return toPosix(file).startsWith(r + "/") ? toPosix(file).slice(r.length + 1) : toPosix(file);
}

// ─── main（直接执行才跑） ────────────────────────────────────────────

const REGISTRY = "https://registry.npmjs.org";
const PKG = "@deepseek-ai/dsh";

async function fetchJson(url) {
	const res = await fetch(url, { headers: { Accept: "application/vnd.npm.install-v1+json; q=1.0, application/json; q=0.8" } });
	if (!res.ok) throw new Error(`registry ${res.status}: ${url}`);
	return res.json();
}

async function fetchTarball(url, dest) {
	const res = await fetch(url);
	if (!res.ok) throw new Error(`download ${res.status}: ${url}`);
	writeFileSync(dest, Buffer.from(await res.arrayBuffer()));
}

function extractTarball(tgz, dir) {
	execFileSync("tar", ["-xf", tgz, "-C", dir], { stdio: "ignore" });
}

function sanitizeVersion(v) {
	return String(v).replace(/[^A-Za-z0-9.-]/g, "-");
}

async function resolveTarget(explicit) {
	if (explicit) return explicit;
	const meta = await fetchJson(`${REGISTRY}/@deepseek-ai%2Fdsh`);
	const tags = meta["dist-tags"] ?? {};
	const target = tags.alpha ?? tags.next;
	if (!target) throw new Error("dist-tags 里没有 alpha/next，无法推断 target");
	return target;
}

async function main() {
	const target = await resolveTarget(process.argv[2]);
	const repoRoot = process.cwd();
	const pkg = JSON.parse(readFileSync(join(repoRoot, "package.json"), "utf8"));
	const work = join(tmpdir(), `dsh-compat-check-${sanitizeVersion(target)}`);
	rmSync(work, { recursive: true, force: true });
	mkdirSync(work, { recursive: true });

	// 1. 拉主包 + 解升级指南
	const meta = await fetchJson(`${REGISTRY}/@deepseek-ai%2Fdsh/${target}`);
	if (!meta.dist?.tarball) throw new Error(`target ${target} 没有 tarball`);
	const tgz = join(work, "dsh.tgz");
	await fetchTarball(meta.dist.tarball, tgz);
	extractTarball(tgz, work);
	const readmePath = join(work, "package", "docs", "upgrade-guide", "README.md");
	if (!existsSync(readmePath)) {
		console.error(`✗ 找不到 ${readmePath}——该版本包结构可能已变，人工核对`);
		process.exit(1);
	}
	const readme = readFileSync(readmePath, "utf8");

	console.log(`DSH 升级兼容自检 —— target: ${target}\n`);

	// 2. 版本门禁
	const range = pkg.engines?.dsh;
	const gateCases = [
		[target, "target"],
		["0.3.0-rc.4", "当前运行版本"],
		["0.4.0-alpha.1", "上一轮已适配"],
	];
	let gateOk = true;
	console.log("── 版本门禁（engines.dsh = " + range + "）──");
	for (const [v, label] of gateCases) {
		const ok = satisfies(v, range);
		if (v === target) gateOk = ok;
		console.log(`  ${ok ? "PASS" : "FAIL"}  ${v.padEnd(14)} ${label}`);
	}

	// 3. 升级指南清单 × 源码命中
	const sections = parseGuideSections(readme);
	const lower = lowerBoundOf(range);
	const inScope = guideVersionsInScope(sections, lower, target);
	console.log(`\n── 升级指南（从 ${lower} 之后到 ${target}，共 ${inScope.length} 段）──`);
	console.log("（启发式：命中 ≠ 一定不兼容，请对照升级指南原文核对）\n");
	let itemCount = 0, hitCount = 0;
	const pkgsDir = join(work, "pkgs");
	for (const version of inScope) {
		const section = sections.find((s) => s.version === version);
		console.log(`## v${version}（${section.items.length} 条）`);
		for (const item of section.items) {
			itemCount++;
			const ids = extractIdentifiers(`${item.item} ${item.summary}`);
			const matches = collectSourceMatches(ids, repoRoot);
			const hitIds = [...matches.keys()];
			if (hitIds.length > 0) {
				hitCount++;
				console.log(`  ⚠ 需人工核对  ${item.item}`);
				for (const [id, hits] of matches) {
					const where = hits.map((h) => `${h.file}:${h.line}`).join(", ");
					console.log(`      · ${id} → ${where}`);
				}
			} else {
				console.log(`  无源码命中      ${item.item}`);
			}
		}
	}

	// 4. 窄口探针
	console.log(`\n── 窄口探针（as-one 实际依赖的 DSH 小包面 @ ${target}）──`);
	let probeOk = 0, probeBad = 0, probeUnknown = 0;
	const probes = [
		{ name: "dsh-workspace", check: probeWorkspace },
		{ name: "dsh-agent", check: probeAgent },
		{ name: "dsh-llm", check: probeLlm },
		{ name: "dsh-api-session-controller", check: probeSessionController },
		{ name: "dsh-session-projection", check: probeSessionProjection },
		{ name: "dsh-client-ui-slots", check: probeClientPackage },
		{ name: "dsh-client-locale", check: probeClientPackage },
		{ name: "dsh-client-ui-primitives", check: probeClientPackage },
		{ name: "dsh-client-ui-react", check: probeReact },
	];
	for (const probe of probes) {
		const res = await runProbe(probe, target, pkgsDir);
		if (res.status === "PASS") probeOk++;
		else if (res.status === "⚠") probeBad++;
		else probeUnknown++;
		console.log(`  ${res.status}  ${probe.name.padEnd(28)} ${res.detail}`);
	}

	console.log(`\n摘要：门禁 ${gateOk ? "PASS" : "FAIL"} · 指南条目 ${itemCount} 条（⚠ ${hitCount} 条命中） · 窄口探针 ${probes.length} 项（⚠ ${probeBad} 项失效 / 未知 ${probeUnknown} 项）`);
	process.exit(gateOk ? 0 : 1);
}

async function runProbe(probe, target, pkgsDir) {
	try {
		const pkgMeta = await fetchJson(`${REGISTRY}/@deepseek-ai%2F${probe.name}/${target}`);
		if (!pkgMeta.dist?.tarball) return { status: "未知", detail: "该版本没有 tarball（包可能已改名/移除）→ 人工" };
		const dir = join(pkgsDir, probe.name);
		rmSync(dir, { recursive: true, force: true });
		mkdirSync(dir, { recursive: true });
		const tgz = join(dir, "pkg.tgz");
		await fetchTarball(pkgMeta.dist.tarball, tgz);
		extractTarball(tgz, dir);
		return probe.check(dir);
	} catch (err) {
		return { status: "未知", detail: `探针失败：${err.message} → 人工` };
	}
}

function readTypes(dir, ...names) {
	// tarball 解包后实际布局是 <dir>/package/lib/types/...（主包同款）。
	for (const base of [join(dir, "package"), dir]) {
		for (const n of names) {
			const p = join(base, "lib", "types", n);
			if (existsSync(p)) return readFileSync(p, "utf8");
		}
	}
	return null;
}

function probeWorkspace(dir) {
	const types = readTypes(dir, "types.d.ts", "index.d.ts");
	if (types === null) return { status: "未知", detail: "Workspace 类型文件缺失 → 人工" };
	const wsBlock = /export interface Workspace \{([\s\S]*?)\n\}/.exec(types);
	const wsText = wsBlock ? wsBlock[1] : "";
	const hasPath = /(?:readonly\s+)?path\s*:\s*string/.test(wsText);
	const hasEnv = /defaultEnvironmentId/.test(types) && /mainDirectory\(id/.test(types);
	if (hasPath) return { status: "PASS", detail: "Workspace.path 仍在（0.3 形状；as-one 直读兼容）" };
	if (hasEnv) return { status: "PASS", detail: "双路径兼容：path 已移除但 defaultEnvironmentId + environments.mainDirectory 在（as-one helper 已适配）" };
	return { status: "⚠", detail: "path 没了且 0.4 新读法也不在 → 需人工核对 Workspace 形状" };
}

function probeAgent(dir) {
	const types = readTypes(dir, "index.d.ts");
	if (types === null) return { status: "未知", detail: "index.d.ts 缺失 → 人工" };
	const need = ["get(id: SessionId)", "list(): Agent[]", "resume(options: ResumeAgentOptions)", "createFromData("];
	const missing = need.filter((s) => !types.includes(s));
	if (missing.length === 0) return { status: "PASS", detail: "get/list/resume/createFromData 仍在" };
	return { status: "⚠", detail: `缺失：${missing.join("、")} → 需人工核对` };
}

function probeLlm(dir) {
	const types = readTypes(dir, "index.d.ts");
	if (types === null) return { status: "未知", detail: "index.d.ts 缺失 → 人工" };
	const need = ["registerAdapter(", "listProviders(", "providerRetryPolicy(", "imageRequestTarget(", "stream("];
	const missing = need.filter((s) => !types.includes(s));
	if (missing.length === 0) return { status: "PASS", detail: "registerAdapter/listProviders/stream/providerRetryPolicy/imageRequestTarget 仍在" };
	return { status: "⚠", detail: `缺失：${missing.join("、")} → 需人工核对` };
}

function probeSessionController(dir) {
	const files = [readTypes(dir, "index.d.ts"), readTypes(dir, "commands", "commands.d.ts"), readTypes(dir, "commands.d.ts")].filter(Boolean).join("\n");
	if (files === "") return { status: "未知", detail: "controller 类型文件缺失 → 人工" };
	const need = ["create(", "rename(", "selectModel("];
	const missing = need.filter((s) => !files.includes(s));
	if (missing.length === 0) return { status: "PASS", detail: "create/rename/selectModel 仍在" };
	return { status: "⚠", detail: `缺失：${missing.join("、")} → 需人工核对` };
}

function probeSessionProjection(dir) {
	const types = readTypes(dir, "index.d.ts");
	if (types === null) return { status: "未知", detail: "index.d.ts 缺失 → 人工" };
	if (types.includes("getProjections(")) return { status: "PASS", detail: "getProjections 仍在" };
	return { status: "⚠", detail: "getProjections 缺失 → 需人工核对 bot-dsh-notify 标题链" };
}

function probeClientPackage(dir) {
	try {
		const pjPath = existsSync(join(dir, "package.json")) ? join(dir, "package.json") : join(dir, "package", "package.json");
		const pj = JSON.parse(readFileSync(pjPath, "utf8"));
		const hasClient = Object.keys(pj.exports ?? {}).some((k) => k === "./client" || k.endsWith("/client"));
		if (hasClient) return { status: "PASS", detail: "包存在，exports 含 ./client" };
		return { status: "⚠", detail: "包存在但 exports 无 ./client → inject 机制可能变了，人工核对" };
	} catch {
		return { status: "未知", detail: "package.json 缺失 → 人工" };
	}
}

function probeReact(dir) {
	// tarball 解包布局：<dir>/package/lib/...；找不到再回落 <dir>/lib/...
	const bases = [join(dir, "package"), dir];
	let version = null;
	for (const base of bases) {
		const libDir = join(base, "lib");
		if (!existsSync(libDir)) continue;
		for (const f of ["client.react.js", "index.js", "client.js"]) {
			const p = join(libDir, f);
			if (existsSync(p)) {
				const m = /react[@/](\d+)\.(\d+)\.(\d+)/.exec(readFileSync(p, "utf8").slice(0, 200000));
				if (m) { version = `${m[1]}.${m[2]}.${m[3]}`; break; }
			}
		}
		if (version) break;
	}
	if (version === null) {
		const pjPath = existsSync(join(dir, "package.json")) ? join(dir, "package.json") : join(dir, "package", "package.json");
		const pj = JSON.parse(readFileSync(pjPath, "utf8"));
		const dep = pj.dependencies?.react ?? pj.devDependencies?.react;
		if (dep) version = String(dep).replace(/[\^~>=<]/g, "");
	}
	if (version === null) return { status: "未知", detail: "React 版本串找不到 → 人工" };
	const major = Number(version.split(".")[0]);
	if (major === 19) return { status: "PASS", detail: `打包 React ${version}（与 react peer ^19.3.1 主版本一致）` };
	return { status: "⚠", detail: `打包 React ${version} ≠ 19 → 需核对 react peer` };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
	main().catch((err) => {
		console.error(`✗ ${err.message}`);
		process.exit(1);
	});
}
