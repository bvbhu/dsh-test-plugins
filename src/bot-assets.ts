/**
 * Bot 统一文件库（用户 2026-11-30 定案）。
 *
 * 人设/音频/提示词只放在 ~/.as-one 下；绑定表仍是唯一真源。SL/Yunzai
 * 迁移已改为用户手动运行的 scripts/migrate-bot-runtimes.mjs，服务端不提供
 * 任何复制入口，避免面板绕过进程/端口预检。
 */
import {
	existsSync,
	lstatSync,
	mkdirSync,
	copyFileSync,
	readFileSync,
	readdirSync,
	renameSync,
	rmSync,
	statSync,
	writeFileSync,
} from "node:fs";
import { dirname, isAbsolute, join } from "node:path";
import { fileURLToPath } from "node:url";
import {
	asOneHome,
	bindingsFilePath,
	invalidateBindingsCache,
} from "./bot-bindings.js";

export type BotFileKind = "persona" | "audio" | "prompt";

export interface BotFileEntry {
	name: string;
	sizeBytes: number;
	mtimeMs: number;
}

const FILE_DIR: Record<BotFileKind, string> = { persona: "personas", audio: "audio", prompt: "prompts" };
const FILE_EXTS: Record<BotFileKind, string[]> = {
	persona: [".md", ".markdown", ".txt"],
	audio: [".mp3", ".wav", ".ogg", ".m4a", ".flac"],
	prompt: [".md", ".markdown", ".txt"],
};
const FILE_KINDS = Object.keys(FILE_DIR) as BotFileKind[];

function isFileKind(value: string): value is BotFileKind {
	return (FILE_KINDS as string[]).includes(value);
}

export function botFileDir(kind: BotFileKind, env: NodeJS.ProcessEnv = process.env): string {
	return join(asOneHome(env), FILE_DIR[kind]);
}

export function botFileRelName(kind: BotFileKind, name: string): string {
	return `${FILE_DIR[kind]}/${name}`;
}

function safeFileName(name: string): boolean {
	const value = String(name ?? "").trim();
	return value !== "" && value !== "." && value !== ".." && !/[\\/]/.test(value) && !value.startsWith(".") && !/\.\./.test(value);
}

function extAllowed(kind: BotFileKind, name: string): boolean {
	const lower = name.toLowerCase();
	return FILE_EXTS[kind].some((ext) => lower.endsWith(ext));
}

export function listBotFiles(kind: BotFileKind, env: NodeJS.ProcessEnv = process.env): BotFileEntry[] {
	if (!isFileKind(kind)) return [];
	try {
		const dir = botFileDir(kind, env);
		return readdirSync(dir)
			.filter((name) => {
				try { return lstatSync(join(dir, name)).isFile(); } catch { return false; }
			})
			.map((name) => {
				const st = statSync(join(dir, name));
				return { name, sizeBytes: st.size, mtimeMs: st.mtimeMs };
			})
			.sort((a, b) => a.name.localeCompare(b.name));
	} catch {
		return [];
	}
}

export function importBotFile(
	kind: BotFileKind,
	name: string,
	contentBase64: string,
	env: NodeJS.ProcessEnv = process.env,
): { ok: true; name: string } | { ok: false; message: string } {
	if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
	const file = String(name ?? "").trim();
	if (!safeFileName(file)) return { ok: false, message: "文件名非法（不能为空、不能带路径、不能以点开头）" };
	if (!extAllowed(kind, file)) return { ok: false, message: `该种类只接受：${FILE_EXTS[kind].join("、")}` };
	const dir = botFileDir(kind, env);
	const target = join(dir, file);
	if (existsSync(target)) return { ok: false, message: `「${file}」已存在，请先重命名或删除` };
	try {
		mkdirSync(dir, { recursive: true });
		// wx：检查与写入之间也不覆盖并发导入的同名文件。
		writeFileSync(target, Buffer.from(String(contentBase64 ?? ""), "base64"), { flag: "wx" });
		return { ok: true, name: file };
	} catch (err) {
		if ((err as NodeJS.ErrnoException).code === "EEXIST") return { ok: false, message: `「${file}」已存在，请先重命名或删除` };
		return { ok: false, message: `写入失败：${(err as Error).message}` };
	}
}

function bindingDoc(env: NodeJS.ProcessEnv): Record<string, unknown> {
	const file = bindingsFilePath(env);
	try {
		const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
		if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) return parsed as Record<string, unknown>;
	} catch {
		// 损坏文件不在这里重建；没有可同步引用时保持原样。
	}
	return {};
}

function writeBindingDoc(doc: Record<string, unknown>, env: NodeJS.ProcessEnv): void {
	const file = bindingsFilePath(env);
	mkdirSync(dirname(file), { recursive: true });
	writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
	invalidateBindingsCache();
}

function bindingReferenceMatches(raw: string, kind: BotFileKind, name: string, env: NodeJS.ProcessEnv): boolean {
	const text = raw.trim();
	const abs = isAbsolute(text) ? text : join(asOneHome(env), text);
	const rel = botFileRelName(kind, name);
	return abs === join(botFileDir(kind, env), name) || text === rel || text === name;
}

/**
 * 全局配置引用探针（panel-host 注入）：判断某文件是否正被 bot_setting 里的
 * 全局默认人设（bot.persona.path）或全局音效（bot.chime.sound.*）引用。
 * 用户 2026-11-30 定案：rename/delete 必须保护这些全局引用，不能返回 ok
 * 却让配置失效；探针返回 true 时拒绝操作并提示先改全局配置。
 */
export type GlobalFileReferenceProbe = (kind: BotFileKind, name: string) => boolean;

export function renameBotFile(
	kind: BotFileKind,
	oldName: string,
	nextName: string,
	env: NodeJS.ProcessEnv = process.env,
	globalRefs?: GlobalFileReferenceProbe,
): { ok: true; name: string } | { ok: false; message: string } {
	if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
	const oldFile = String(oldName ?? "").trim();
	const nextFile = String(nextName ?? "").trim();
	if (!safeFileName(oldFile) || !safeFileName(nextFile)) return { ok: false, message: "文件名非法（不能为空、不能带路径、不能以点开头）" };
	if (!extAllowed(kind, oldFile) || !extAllowed(kind, nextFile)) return { ok: false, message: `该种类只接受：${FILE_EXTS[kind].join("、")}` };
	const dir = botFileDir(kind, env);
	const from = join(dir, oldFile);
	const to = join(dir, nextFile);
	try {
		if (!lstatSync(from).isFile()) return { ok: false, message: `「${oldFile}」不存在` };
	} catch {
		return { ok: false, message: `「${oldFile}」不存在` };
	}
	if (existsSync(to)) return { ok: false, message: `「${nextFile}」已存在` };
	if (globalRefs?.(kind, oldFile)) {
		return { ok: false, message: `「${oldFile}」正被全局默认人设/音效（bot.persona.path / bot.chime.sound.*）引用，请先在设置里改指向再重命名` };
	}
	try {
		renameSync(from, to);
	} catch (err) {
		return { ok: false, message: `重命名失败：${(err as Error).message}` };
	}
	const doc = bindingDoc(env);
	const list = Array.isArray(doc.bindings) ? doc.bindings as Array<Record<string, unknown>> : [];
	const nextRel = botFileRelName(kind, nextFile);
	let refs = 0;
	for (const binding of list) {
		for (const key of ["personaPath", "modePromptPath"] as const) {
			const raw = binding[key];
			if (typeof raw === "string" && bindingReferenceMatches(raw, kind, oldFile, env)) {
				binding[key] = nextRel;
				refs++;
			}
		}
	}
	if (refs > 0) {
		try { writeBindingDoc(doc, env); }
		catch (err) {
			// 用户 2026-11-30 定案：引用同步写失败必须回滚重命名，返回明确失败，
			// 不吞错误留下「文件已改名、引用仍指旧名」的错位状态。
			try { renameSync(to, from); } catch { /* 回滚也失败时仍如实报错 */ }
			return { ok: false, message: `文件已回滚重命名：绑定引用同步失败（${(err as Error).message}）` };
		}
	}
	return { ok: true, name: nextFile };
}

export function deleteBotFile(
	kind: BotFileKind,
	name: string,
	env: NodeJS.ProcessEnv = process.env,
	globalRefs?: GlobalFileReferenceProbe,
): { ok: true } | { ok: false; message: string } {
	if (!isFileKind(kind)) return { ok: false, message: `未知文件种类：${kind}` };
	const file = String(name ?? "").trim();
	if (!safeFileName(file)) return { ok: false, message: "文件名非法" };
	const target = join(botFileDir(kind, env), file);
	try {
		if (!lstatSync(target).isFile()) return { ok: false, message: `「${file}」不存在` };
	} catch {
		return { ok: false, message: `「${file}」不存在` };
	}
	const doc = bindingDoc(env);
	const list = Array.isArray(doc.bindings) ? doc.bindings as Array<Record<string, unknown>> : [];
	for (const binding of list) {
		for (const key of ["personaPath", "modePromptPath"] as const) {
			const raw = binding[key];
			if (typeof raw === "string" && bindingReferenceMatches(raw, kind, file, env)) {
				const label = key === "personaPath" ? "人设" : "模式说明";
				return { ok: false, message: `「${file}」正被绑定「${String(binding.route ?? "?")}」的${label}引用，请先解绑或换文件` };
			}
		}
	}
	if (globalRefs?.(kind, file)) {
		return { ok: false, message: `「${file}」正被全局默认人设/音效（bot.persona.path / bot.chime.sound.*）引用，请先在设置里改指向再删除` };
	}
	try {
		rmSync(target, { force: true });
		return { ok: true };
	} catch (err) {
		return { ok: false, message: `删除失败：${(err as Error).message}` };
	}
}

export function readBotFileText(
	name: string,
	kind?: BotFileKind,
	env: NodeJS.ProcessEnv = process.env,
): { name: string; text: string } | null {
	const file = String(name ?? "").trim();
	if (!safeFileName(file)) return null;
	// UI 选择文件时必须传 kind，避免同名文件在 persona/prompt 间歧义（用户 2026-11-30 定案）。
	// 音频不是文本：不支持按 audio 读取。
	if (kind === "audio") return null;
	const kinds = kind !== undefined ? [kind] : (["persona", "prompt"] as const);
	for (const candidate of kinds) {
		if (!isFileKind(candidate)) continue;
		try {
			const path = join(botFileDir(candidate, env), file);
			if (lstatSync(path).isFile()) return { name: file, text: readFileSync(path, "utf8") };
		} catch { /* 继续找下一种类 */ }
	}
	return null;
}

export type SeedBundledPersonasResult =
	| { ok: true; /** 实际复制进文件库的文件名（不含目录）。 */ seeded: string[] }
	| { ok: false; /** 失败原因（宿主只告警，不抛断激活）。 */ message: string };

/** 资产目录缺省：本文件位于 lib/（安装态）或 src/（开发态），上溯两级到包根 assets/personas（与 src/bot-notify-row.ts:51 同模式）。 */
function bundledPersonaAssetDir(): string {
	return join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "personas");
}

/**
 * 内置人设资产幂等播种（task-23）：把包内 assets/personas 的 *.md/.markdown/.txt
 * 复制进 ~/.as-one/personas，让用户在面板文件库里直接看到内置大肥鱼人设。
 * 幂等：仅复制尚不存在的同名，绝不覆盖用户文件，也绝不删除任何文件；
 * 失败返回明确错误而非抛异常，宿主激活处只告警不阻断。
 */
export function seedBundledPersonas(
	home: string,
	assetDir: string = bundledPersonaAssetDir(),
): SeedBundledPersonasResult {
	const targetDir = join(home, FILE_DIR.persona);
	let names: string[] = [];
	try {
		if (!existsSync(assetDir)) return { ok: false, message: `内置人设资产目录不存在：${assetDir}（跳过播种）` };
		names = readdirSync(assetDir).filter((name) => {
			const lower = name.toLowerCase();
			return FILE_EXTS.persona.some((ext) => lower.endsWith(ext));
		});
	} catch (err) {
		return { ok: false, message: `读取内置人设资产目录失败：${(err as Error).message}` };
	}
	if (names.length === 0) return { ok: true, seeded: [] };
	try {
		mkdirSync(targetDir, { recursive: true });
	} catch (err) {
		return { ok: false, message: `创建 ${targetDir} 失败：${(err as Error).message}` };
	}
	const seeded: string[] = [];
	for (const name of names.sort((a, b) => a.localeCompare(b))) {
		const to = join(targetDir, name);
		// 幂等 + 绝不覆盖：同名（含用户手工同名）一律跳过，用户文件优先。
		if (existsSync(to)) continue;
		try {
			copyFileSync(join(assetDir, name), to);
			seeded.push(name);
		} catch (err) {
			return { ok: false, message: `复制内置人设「${name}」失败：${(err as Error).message}（已复制 ${seeded.length} 个）` };
		}
	}
	return { ok: true, seeded };
}

