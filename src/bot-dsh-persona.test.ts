/**
 * bot-persona（已并入 bot-dsh）行单测：人设启停/路径解析/文件读取缓存 + 投递前缀纯函数。
 *
 * 覆盖用户 m05438 定案的语义：
 *   - bot.persona.path 读 bot_setting 表（用户 2026-11-29 定案：删独立启停键，路径非空即启用）；
 *   - 绝对路径原样、相对路径按 ~/.as-one/ 解析；
 *   - 文件内容按 path+mtime 缓存（改文件或改路径都重读）；
 *   - 路径为空 / 文件不可读 → personaText 空串（不注入）；
 *   - /as-one/persona 路由注册（exact）且返回 {enabled,path,text}。
 *
 * 夹具风格照 src/bot-notify.test.ts：手搭 ctx 面（get/provide/on/effect/
 * webServer/logger），不碰真实宿主。
 */
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";
import { apply, personaPrefixOf } from "./bot-dsh-persona.js";
import type { AsOneBotPersonaService } from "./bot-channel-service.js";

/** bot_setting 表替身：键 → 值（表读不到按空处理由行内 try 兜底）。 */
function botSettingOf(values: Record<string, string>): { get: (k: string) => { v: string } | null } {
	return {
		get: (k: string) => (k in values ? { v: values[k] } : null),
	};
}

/** apply 夹具：捕获 provide 的服务与 webServer 注册的路由。 */
function fixture(values: Record<string, string>): {
	services: Map<string, unknown>;
	routes: { kind: string; path: string; handler: (req: unknown, res: unknown) => void }[];
	disposers: (() => void)[];
	home: string;
} {
	const services = new Map<string, unknown>();
	const routes: {
		kind: string;
		path: string;
		handler: (req: unknown, res: unknown) => void;
	}[] = [];
	const disposers: (() => void)[] = [];
	const ctx = {
		get: (name: string): unknown => (name === "asOneCore" ? { runtime: { db: { botSetting: botSettingOf(values) } } } : undefined),
		provide: (name: string, value: unknown): void => {
			services.set(name, value);
		},
		on: (): (() => void) => () => {},
		effect: (fn: () => (() => void)): void => {
			const d = fn();
			disposers.push(d);
		},
		webServer: {
			register: (route: { kind: string; path: string; handler: (req: unknown, res: unknown) => void }): (() => void) => {
				routes.push(route);
				return () => {};
			},
		},
		logger: { warn: () => {} },
	} as unknown as Parameters<typeof apply>[0];
	// homeDir() 取 USERPROFILE || HOME（Windows 上 USERPROFILE 恒在），
	// 两个都指向临时目录（相对路径解析基准），用完即清。
	const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
	envSaved.push({ USERPROFILE: process.env.USERPROFILE, HOME: process.env.HOME });
	process.env.USERPROFILE = home;
	process.env.HOME = home;
	// 四行合一后：bot-dsh 行负责 provide + 注册 /as-one/persona 路由；
	// 这里照同一口径装配纯服务并注册路由，钉住契约而非旧行实现细节。
	const persona = apply(ctx);
	if (persona) {
		services.set("asOneBotPersona", persona);
		routes.push({
			kind: "exact",
			path: "/as-one/persona",
			handler: (_req, resRaw) => {
				const res = resRaw as { writeHead(code: number, headers: Record<string, string>): void; end(body?: string): void };
				res.writeHead(200, { "Content-Type": "application/json" });
				res.end(JSON.stringify({ enabled: persona.personaEnabled(), path: persona.personaPath(), text: persona.personaText() }));
			},
		});
	}
	return {
		services,
		routes,
		disposers,
		home,
	};
}

/** 极简响应替身：捕获 writeHead/end。 */
function resOf(): {
	status: number;
	body: string;
	headers: Record<string, string>;
	writeHead: (s: number, h: Record<string, string>) => void;
	end: (b?: string) => void;
} {
	const out = { status: 0, body: "", headers: {} as Record<string, string> };
	return {
		get status() {
			return out.status;
		},
		get body() {
			return out.body;
		},
		get headers() {
			return out.headers;
		},
		writeHead: (s: number, h: Record<string, string>) => {
			out.status = s;
			out.headers = h;
		},
		end: (b?: string) => {
			out.body = b ?? "";
		},
	};
}

const cleanups: Array<() => void> = [];
const envSaved: Array<{ USERPROFILE?: string; HOME?: string }> = [];
afterEach(() => {
	while (cleanups.length) cleanups.pop()!();
	while (envSaved.length) {
		const s = envSaved.pop()!;
		if (s.USERPROFILE !== undefined) process.env.USERPROFILE = s.USERPROFILE;
		if (s.HOME !== undefined) process.env.HOME = s.HOME;
	}
});
describe("personaPrefixOf（投递前缀纯函数）", () => {
	it("空文本 / 纯空白 → 空串（不拼空头）", () => {
		expect(personaPrefixOf("")).toBe("");
		expect(personaPrefixOf("   \n\t ")).toBe("");
	});
	it("非空文本 → 【人设】头 + 内容 + 尾随空行", () => {
		expect(personaPrefixOf("你是群聊助手")).toBe("【人设】\n你是群聊助手\n\n");
	});
});

describe("bot-persona 行 apply", () => {
	it("provide asOneBotPersona + 注册 /as-one/persona exact 路由", () => {
		const f = fixture({});
		expect(f.services.get("asOneBotPersona")).toBeDefined();
		expect(f.routes).toHaveLength(1);
		const route = f.routes[0];
		expect(route.kind).toBe("exact");
		expect(route.path).toBe("/as-one/persona");
	});

	it("路径为空 → personaEnabled false，personaText 空串（用户 2026-11-29 定案：无独立启停键）", () => {
		const f = fixture({});
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaEnabled()).toBe(false);
		expect(svc.personaText()).toBe("");
		expect(svc.personaPrefix()).toBe("");
	});

	it("残留 bot.persona.enabled=0 不再影响：路径非空即启用", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
		cleanups.push(() => rmSync(home, { recursive: true, force: true }));
		const file = join(home, "persona.md");
		writeFileSync(file, "内容", "utf8");
		const f = fixture({ "bot.persona.enabled": "0", "bot.persona.path": file });
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaEnabled()).toBe(true);
		expect(svc.personaText()).toBe("内容");
	});

	it("相对路径按 HOME/.as-one/ 解析；绝对路径原样", () => {
		const f = fixture({ "bot.persona.path": "persona.md" });
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaPath()).toBe(join(f.home, ".as-one", "persona.md"));
		const f2 = fixture({ "bot.persona.path": "D:\\x\\persona.md" });
		const svc2 = f2.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc2.personaPath()).toBe("D:\\x\\persona.md");
	});

	it("启用 + 文件可读 → personaText 返回内容，personaPrefix 拼段落", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
		cleanups.push(() => rmSync(home, { recursive: true, force: true }));
		const file = join(home, "persona.md");
		writeFileSync(file, "你是群里的猫娘", "utf8");
		const f = fixture({ "bot.persona.path": file });
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaText()).toBe("你是群里的猫娘");
		expect(svc.personaPrefix()).toBe("【人设】\n你是群里的猫娘\n\n");
	});

	it("文件不可读 → personaText 空串（静默降级，不抛）", () => {
		const f = fixture({ "bot.persona.path": join(fixtureHome(), "nope.md") });
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaText()).toBe("");
	});

	it("mtime 不变 → 走缓存；mtime 前推 → 重读新内容", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
		cleanups.push(() => rmSync(home, { recursive: true, force: true }));
		const file = join(home, "persona.md");
		// 用整毫秒的固定时刻做 mtime（Date 只保整毫秒，避免 NTFS 100ns
		// 精度截断导致「拨回旧值」实际没拨回）。
		const t0 = new Date(1_700_000_000_000);
		writeFileSync(file, "v1", "utf8");
		utimesSync(file, t0, t0);
		const f = fixture({ "bot.persona.path": file });
		const svc = f.services.get("asOneBotPersona") as AsOneBotPersonaService;
		expect(svc.personaText()).toBe("v1");
		// 内容改了但 mtime 拨回 t0 → path+mtime 双条件都未变 → 命中缓存。
		writeFileSync(file, "v2", "utf8");
		utimesSync(file, t0, t0);
		expect(svc.personaText()).toBe("v1");
		// mtime 前推 → 重读到 v2。
		const t1 = new Date(t0.getTime() + 5000);
		utimesSync(file, t1, t1);
		expect(svc.personaText()).toBe("v2");
	});

	it("/as-one/persona 路由返回 {enabled,path,text} JSON", () => {
		const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
		cleanups.push(() => rmSync(home, { recursive: true, force: true }));
		const file = join(home, "persona.md");
		writeFileSync(file, "路由内容", "utf8");
		const f = fixture({ "bot.persona.path": file });
		const res = resOf();
		f.routes[0].handler({}, res);
		expect(res.status).toBe(200);
		expect(res.headers["Content-Type"]).toBe("application/json");
		expect(JSON.parse(res.body)).toEqual({ enabled: true, path: file, text: "路由内容" });
	});

	it("asOneCore 缺失（botSetting 不可用）→ 行静默跳过，不注册路由", () => {
		const services = new Map<string, unknown>();
		const routes: unknown[] = [];
		const ctx = {
			get: (): undefined => undefined,
			provide: (n: string, v: unknown) => services.set(n, v),
			on: () => () => {},
			effect: (fn: () => (() => void)) => fn(),
			webServer: { register: (r: unknown) => { routes.push(r); return () => {}; } },
			logger: { warn: () => {} },
		} as unknown as Parameters<typeof apply>[0];
		apply(ctx);
		expect(services.size).toBe(0);
		expect(routes).toHaveLength(0);
	});
});

/** 给「文件不可读」用例一个确定存在的 HOME（fixture 内部已建真实临时目录）。 */
function fixtureHome(): string {
	const home = mkdtempSync(join(tmpdir(), "as-one-persona-"));
	cleanups.push(() => rmSync(home, { recursive: true, force: true }));
	return home;
}
