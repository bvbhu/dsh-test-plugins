/**
 * 面板宿主接线 —— 把插件的 `AsOneRuntime` 装成 `@as-one/panel` 的 `PanelContext`。
 *
 * 为什么单独一个文件:Electron(`apps/electron/src/main/assembly.ts`)与
 * 本插件共用同一个 `createPanel`,两边**只差构造上下文的那几行** —— 宿主专有的
 * 网关描述(`gatewayState` / `restartGateway`)与 sensenova 池播种在这里补上,
 * 面板方法本身全部来自共享包,行为天然一致。
 *
 * ⚠️ 用户 m01373/m01374 定案:OpenAI/Messages 兼容 API(`/v1/*`)由
 * **独立固定端口** node:http server 提供(端口/主机读 setting 表
 * `gateway.port` / `gateway.host`,启动时快照一次;改端口需重载插件,
 * 用户 m02265/m02331 定案)。2026-12-17 用户定案「把 port 子组件合并进网关」：
 * 这个 server 现在由网关行 (`src/index.ts`) apply 时自起（`gateway-port-server.ts`），
 * 不再有独立 `external-port` 行。这边的 `gatewayState` 只用于面板展示
 * base_url / 就绪状态,不持有真实 server:
 * - `gatewayState.gateway.close` 保持空操作(真实 server 归网关行的 ctx.effect 持有);
 * - `restartGateway` 如实说明独立端口随网关行托管,重载插件即重建。
 * 默认端口仍取 4000,不跨行读取端口配置,避免破坏行隔离。
 */

import type { PanelContext } from "@as-one/panel/src/context.js";
import { createPanel, dispatchPanel } from "@as-one/panel/src/panel.js";
import type { Panel, PanelBundle } from "@as-one/panel/src/panel.js";
import { invalidateQuotaCacheOf } from "@as-one/panel/src/channels.js";
import { projectGatewayMenu, projectGatewayPanels, type RawGatewayMenuRead } from "@as-one/panel/src/menu-read.js";
import type { CommandPanelReadOk } from "@as-one/panel/src/types.js";

import { syncSensenovaPool, setSnPoolResetHint, setSnPoolAvailable } from "./setup.js";
import type { AsOneRuntime } from "./setup.js";
import { onCredentialChanged } from "./plugin-login-host.js";
import {
  BINDINGS_TEMPLATE,
  asOneHome,
  bindingsFilePath,
  formatInterval,
  invalidateBindingsCache,
  loadBindings,
  normalizeBinding,
  searchSessions,
  sessionTitleOf,
} from "./bot-bindings.js";
import type { BotWorkspaceEntry } from "./bot-session-host.js";
import * as botMenuModule from "./bot-menu.js";
import {
  QQBOT_ACCESS_TOKEN_URL,
  QQBOT_PANEL_SCOPES,
  parseAccessTokenResponse,
} from "./bot-qqbot-protocol.js";
import {
  deleteBotFile,
  importBotFile,
  listBotFiles,
  readBotFileText,
  renameBotFile,
  botFileDir,
  botFileRelName,
} from "./bot-assets.js";
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync, statSync, writeFileSync } from "node:fs";
import { dirname, isAbsolute, join, resolve } from "node:path";

export interface PanelHostOptions {
  /** 面板展示用的网关端口(缺省 4000;与 Electron 版 DEFAULT_GATEWAY_PORT 对齐)。 */
  gatewayPort?: number;
  /** 面板展示用的网关主机(缺省 127.0.0.1)。 */
  gatewayHost?: string;
  /**
   * 一键创建 DSH 会话的宿主口（用户 m03784/m04053 定案）：插件入口从宿主 ctx
   * 的 sessionController/workspaceRegistry 包一层传进来 —— panel-host 不直接
   * import 宿主服务（行隔离）。未注入时 createBotSession 如实返回「能力不可用」。
   * location.workspaceId：真实 registry 工作区 id（kind=workspace 时宿主用它，
   * 缺省时宿主按 path 从 registry 解析）。
   */
  createBotSession?: (a: {
    title?: string;
    location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
  }) => Promise<{ ok: boolean; sessionId?: string; error?: string; warning?: string }>;
  /**
   * 真实 DSH 工作区列表（workspaceRegistry.list() 投影，id/name/path）。
   * 未注入时返回空列表 —— 绝不用磁盘扫描冒充工作区（用户 m03784 定案）。
   */
  listWorkspaces?: () => BotWorkspaceEntry[];
}

export interface PanelHost {
  panel: Panel;
  /** 方法名 + 位置参数 → 结果(与 Electron IPC 同一分派器)。 */
  dispatch(method: string, args: unknown[]): Promise<unknown>;
  ctx: PanelContext;
  bundle: PanelBundle;
}

/**
 * bot-menu 只读读取函数的入参契约（task-117 在 `src/bot-menu.ts` 提供
 * `readGatewayMenu`）。这里只按「token / fetchJson」这一既有约定调用，并额外传
 * `getToken` 兼容回调式实现；返回的原始 JSON 交给 `panel/menu-read.ts` 的纯投影收窄。
 * 该函数**必须只发 GET**（GET /v2/menu + GET /v2/panels?scope=），不得写。
 */
type ReadGatewayMenuFn = (deps: {
  token?: string;
  getToken?: () => Promise<string>;
  fetchJson: (url: string, init: { method: string; headers?: Record<string, string>; body?: string }) => Promise<unknown>;
  scopes?: readonly string[];
}) => Promise<unknown>;

/**
 * 只读读取用的 fetch 适配：`bot-menu` 的读取实现注入它来发请求。
 * 原样转发方法/头/体，把响应解析成 JSON（解析失败抛错，由上层如实显示）。
 */
const qqFetchJson = async (
  url: string,
  init: { method: string; headers?: Record<string, string>; body?: string },
): Promise<unknown> => {
  const resp = await fetch(url, { method: init.method, headers: init.headers, body: init.body });
  return (await resp.json()) as unknown;
};

/**
 * 用 appId + secret 换 QQ `access_token`（只读读取前的授权步骤，**不是**菜单写入）。
 * 失败抛错，由面板层转成 ok:false 展示；绝不打印 token。
 */
async function fetchQqAccessToken(appId: string, secret: string): Promise<string> {
  const resp = await fetch(QQBOT_ACCESS_TOKEN_URL, {
    method: "POST",
    headers: { "Content-Type": "application/json" },
    body: JSON.stringify({ appId, clientSecret: secret }),
  });
  const body: unknown = await resp.json();
  return parseAccessTokenResponse(body).accessToken;
}

/**
 * 一键创建位置校验：路径必须已存在；kind=workspace 必须在真实工作区列表中（真实 id 来自 workspaceRegistry）。
 *
 * 原本还按「助理档」要求必须选真实工作区；用户 2026-12-04 m25000 定案删档位后，
 * 选 workspace 就是显式要求必须是真工作区，选 cwd 则放行任意已有目录。
 */
export async function validateBotSessionLocation(
	location: { kind: "workspace" | "cwd"; path: string } | undefined,
	deps: { listWorkspaces: () => BotWorkspaceEntry[] } = { listWorkspaces: () => [] },
): Promise<{ ok: true; location: { kind: "workspace" | "cwd"; path: string } } | { ok: false; error: string }> {
	const path = String(location?.path ?? "").trim();
	if (path === "") return { ok: false, error: "请选择会话位置（必须指定已有目录）" };
	if (location?.kind !== "workspace" && location?.kind !== "cwd") return { ok: false, error: "会话位置类型无效" };
	const expanded = path === "~" || path.startsWith("~/") || path.startsWith("~\\")
		? join(process.env.USERPROFILE ?? process.env.HOME ?? "", path.slice(1).replace(/^[/\\]+/, ""))
		: path;
	let st;
	try { st = statSync(expanded); } catch { return { ok: false, error: `会话目录不存在：${expanded}` }; }
	if (!st.isDirectory()) return { ok: false, error: `会话位置不是目录：${expanded}` };
	if (location.kind === "workspace") {
		const workspaces = deps.listWorkspaces();
		const matches = workspaces.some((workspace) => resolve(workspace.path) === resolve(expanded));
		if (!matches) {
			return { ok: false, error: "必须选择列表中的真实 DSH 工作区，不能使用普通目录或自报工作区" };
		}
	}
	return { ok: true, location: { kind: location.kind, path: resolve(expanded) } };
}

/** 创建会话与当前 route 原子绑定：不读/不提交调用方的其它 dirty 行。 */
export async function createAndBindBotSession(
	a: {
		title?: string;
		location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
		binding: unknown;
		route?: string;
	},
	createSession: PanelHostOptions["createBotSession"],
	deps: { listWorkspaces?: () => BotWorkspaceEntry[] } = {},
): Promise<{ ok: boolean; sessionId?: string; error?: string; warning?: string; bindSaved?: boolean }> {
	if (!createSession) return { ok: false, error: "会话创建能力不可用：宿主未注入 sessionController" };
	// 先读绑定表：损坏/读不到直接拒绝创建绑定，绝不静默丢弃其它 route 的绑定。
	const rows = readBindingRows();
	if (rows === null) return { ok: false, error: "绑定表文件读取/解析失败，拒绝创建绑定（避免覆盖其它 route 的绑定）" };
	const route = String(a.route ?? (a.binding as { route?: unknown } | null)?.route ?? "").trim();
	if (!/^(private|group):.+$/.test(route)) return { ok: false, error: "当前绑定 route 无效" };
	const normalized = normalizeBinding({ ...(a.binding as Record<string, unknown>), route }, 0);
	if (!normalized.binding) return { ok: false, error: normalized.error };
	const location = await validateBotSessionLocation(a.location, { listWorkspaces: deps.listWorkspaces ?? (() => []) });
	if (!location.ok) return location;
	const created = await createSession({
		title: a.title,
		location: { ...location.location, ...(a.location.workspaceId ? { workspaceId: a.location.workspaceId } : {}) },
	});
	if (!created.ok || !created.sessionId) return created;
	const b = normalized.binding;
	const next: Record<string, unknown> = {
		route: b.route,
		session: created.sessionId,
		...(b.workspace !== undefined && b.workspace !== "" ? { workspace: b.workspace } : {}),
		...(b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {}),
		...(b.schedule ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } } : {}),
		...(b.personaPath !== undefined ? { personaPath: b.personaPath } : {}),
		...(b.modePromptPath !== undefined ? { modePromptPath: b.modePromptPath } : {}),
	};
	const merged = upsertCurrentBinding(rows, route, next);
	const saved = saveBindingRows(merged);
	return { ...created, bindSaved: saved.ok, ...(saved.ok ? {} : { error: `会话已创建，但当前绑定保存失败：${saved.message}` }) };
}

/** 只绑定已创建的会话：不调用 createBotSession，避免重试时产生重复 DSH session。 */
export async function bindBotSession(
	a: { sessionId: string; binding: unknown; route?: string },
	deps: { listWorkspaces?: () => BotWorkspaceEntry[] } = {},
): Promise<{ ok: boolean; sessionId?: string; error?: string; bindSaved?: boolean }> {
	const sessionId = String(a.sessionId ?? "").trim();
	if (!sessionId) return { ok: false, error: "缺少已创建的 sessionId，不能重试绑定" };
	const route = String(a.route ?? (a.binding as { route?: unknown } | null)?.route ?? "").trim();
	if (!/^(private|group):.+$/.test(route)) return { ok: false, error: "当前绑定 route 无效" };
	const normalized = normalizeBinding({ ...(a.binding as Record<string, unknown>), route }, 0);
	if (!normalized.binding) return { ok: false, error: normalized.error };
	const b = normalized.binding;
	const next: Record<string, unknown> = {
		route: b.route,
		session: sessionId,
		...(b.workspace !== undefined && b.workspace !== "" ? { workspace: b.workspace } : {}),
		...(b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {}),
		...(b.schedule ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } } : {}),
		...(b.personaPath !== undefined ? { personaPath: b.personaPath } : {}),
		...(b.modePromptPath !== undefined ? { modePromptPath: b.modePromptPath } : {}),
	};
	const rows = readBindingRows();
	if (rows === null) {
		return { ok: false, error: "绑定表文件读取/解析失败，拒绝创建绑定（避免覆盖其它 route 的绑定）" };
	}
	const merged = upsertCurrentBinding(rows, route, next);
	const saved = saveBindingRows(merged);
	return { ok: saved.ok, sessionId, ...(saved.ok ? {} : { error: `当前绑定保存失败：${saved.message}` }), bindSaved: saved.ok };
}

/** 读取真实文件中的绑定；读不到/解析失败返回 null（调用方必须拒绝写回，绝不静默丢弃其它 route）。 */
function readBindingRows(): Array<Record<string, unknown>> | null {
	try {
		const doc = JSON.parse(readFileSync(bindingsFilePath(), "utf8")) as { bindings?: unknown };
		return Array.isArray(doc.bindings) ? doc.bindings.filter((row): row is Record<string, unknown> => !!row && typeof row === "object" && !Array.isArray(row)) : [];
	} catch {
		return null;
	}
}

/** 已知绑定字段（全量替换用）：未知扩展字段保留，已知字段按 normalized binding 重写。 */
const BINDING_KNOWN_KEYS = ["route", "session", "workspace", "wakeWords", "schedule", "personaPath", "modePromptPath"] as const;

function upsertCurrentBinding(rows: Array<Record<string, unknown>>, route: string, next: Record<string, unknown>): Array<Record<string, unknown>> {
	const index = rows.findIndex((row) => row.route === route);
	if (index < 0) return [...rows, next];
	const copy = rows.slice();
	// 用户 2026-11-30 定案：已知字段全量替换 —— 用户把 personaPath 从自定义改回
	// “继承默认”（字段省略）时旧路径必须删除，不能 {...old,...next} 残留；清空
	// wakeWords/schedule 同理。未知扩展字段原样保留。
	const merged: Record<string, unknown> = { ...copy[index], ...next };
	for (const key of BINDING_KNOWN_KEYS) if (!(key in next)) delete merged[key];
	copy[index] = merged;
	return copy;
}

/** 原子替换绑定文件；保留根级提示字段，失败不碰旧文件。 */
function saveBindingRows(rows: Array<Record<string, unknown>>): { ok: boolean; message: string } {
	const file = bindingsFilePath();
	const temporary = join(dirname(file), `.bot-bindings.${process.pid}.${Date.now()}.tmp`);
	try {
		let doc: Record<string, unknown> = { ...BINDINGS_TEMPLATE };
		try {
			const old = JSON.parse(readFileSync(file, "utf8")) as unknown;
			if (old && typeof old === "object" && !Array.isArray(old)) doc = { ...(old as Record<string, unknown>) };
		} catch { /* 损坏文件仅在创建流程明确保存时重建 */ }
		doc.bindings = rows;
		mkdirSync(dirname(file), { recursive: true });
		writeFileSync(temporary, `${JSON.stringify(doc, null, 2)}\n`, { encoding: "utf8", flag: "wx" });
		renameSync(temporary, file);
		invalidateBindingsCache();
		return { ok: true, message: `已保存 ${rows.length} 条绑定` };
	} catch (err) {
		try { rmSync(temporary, { force: true }); } catch { /* 临时文件可能尚未创建 */ }
		return { ok: false, message: `写入绑定表失败：${(err as Error).message}` };
	}
}

/** 组装 `PanelContext` 并生成方法表。 */
export function createPanelHost(rt: AsOneRuntime, options: PanelHostOptions = {}): PanelHost {
  const port = options.gatewayPort ?? 4000;
  const gatewayHost = options.gatewayHost ?? "127.0.0.1";

  /**
   * 网关状态占位:独立端口的真实 server 归网关行持有（2026-12-17 合并后）,这里 `close`
   * 保持空操作(行间不互相 import —— R1)。`error: null` 表示「网关描述就绪」。
   */
  const gatewayState = {
    gateway: {
      port,
      close: async (): Promise<void> => undefined,
    },
    error: null as string | null,
  };

  /**
   * Bot 绑定表能力：面板经 ctx 注入调用，真源仍是 bot-bindings.json（2026-11-29 定案）。
   * 写回复用 src/bot-bindings.ts 的 normalizeBinding 校验，保留文件里的 _说明/_示例
   * 提示字段，并主动失效读取缓存 —— 不写 bot_setting，不新造第二真源。
   */

  /** 全局配置引用探针：bot.persona.path / bot.chime.sound.* 读 bot_setting 表（真源）。 */
  const globalFileReference = (kind: "persona" | "audio" | "prompt", name: string): boolean => {
    const keys = kind === "persona"
      ? ["bot.persona.path"]
      : kind === "audio"
        ? ["bot.chime.sound.done", "bot.chime.sound.question", "bot.chime.sound.error"]
        : [];
    for (const key of keys) {
      let raw: string | undefined;
      try { raw = rt.db.botSetting.get(key)?.v ?? undefined; } catch { return false; }
      if (typeof raw !== "string" || raw.trim() === "") continue;
      const text = raw.trim();
      const abs = isAbsolute(text) ? text : join(asOneHome(), text);
      if (abs === join(botFileDir(kind), name) || text === botFileRelName(kind, name) || text === name) return true;
    }
    return false;
  };

  const botBindings: NonNullable<PanelContext["botBindings"]> = {
    load: () => loadBindings(),
    save(rawBindings) {
      if (!Array.isArray(rawBindings)) return { ok: false, message: "bindings 必须是数组" };
      const normalized: Array<Record<string, unknown>> = [];
      const errors: string[] = [];
      rawBindings.forEach((raw, index) => {
        const result = normalizeBinding(raw, index);
        if (result.binding) {
          const b = result.binding;
          normalized.push({
            route: b.route,
            session: b.session,
            ...(b.workspace !== undefined && b.workspace !== "" ? { workspace: b.workspace } : {}),
            ...(b.wakeWords.length > 0 ? { wakeWords: b.wakeWords } : {}),
            ...(b.schedule
              ? { schedule: { every: formatInterval(b.schedule.everySeconds), prompt: b.schedule.prompt } }
              : {}),
            // 人设/模式说明按绑定独立（用户 2026-11-30 定案）；undefined
            // 必须省略字段（缺省继承全局/内置说明），"" 必须保留（显式不注入）。
            ...(b.personaPath !== undefined ? { personaPath: b.personaPath } : {}),
            ...(b.modePromptPath !== undefined ? { modePromptPath: b.modePromptPath } : {}),
          });
        } else errors.push(result.error);
      });
      if (errors.length > 0) {
        return { ok: false, message: "绑定表校验失败，未写回", errors };
      }
      const file = bindingsFilePath();
      try {
        // 保留既有 _说明/_示例 提示字段：读旧文件 → 覆盖 bindings → 写回。
        let doc: Record<string, unknown> = { ...BINDINGS_TEMPLATE };
        try {
          if (existsSync(file)) {
            const parsed: unknown = JSON.parse(readFileSync(file, "utf8"));
            if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
              doc = { ...(parsed as Record<string, unknown>) };
            }
          }
        } catch {
          // 旧文件损坏：退回模板骨架重建，不把损坏内容带进新文件。
        }
        // 防误清空保护已于 2026-12-05 移除（用户定案：「移除保护」）。
        //
        // 原实现：`normalized.length === 0 && 现有非空` → 拒绝写入，理由是 2026-11-29
        // 出过「绑定被清空」回归（m07743）。但这条保护把合法的「删掉最后一条绑定」
        // 也一起拦死了 —— 面板上只要只有 1 条绑定，「解除绑定」就必然失败，
        // 也无法换绑（先清空再建新的）。用户实测截图：`解除失败:拒绝保存空绑定表`。
        //
        // 为什么是保护选错了层面：空表是**合法目标状态**（用户就是想全删），
        // 而那次回归的真实原因是**前端 draft 被异常重置**，属于 UI 层 bug，
        // 应该在 UI 层校验，不该让数据层拒绝合法写入。
        doc.bindings = normalized;
        mkdirSync(dirname(file), { recursive: true });
        writeFileSync(file, `${JSON.stringify(doc, null, 2)}\n`, "utf8");
        invalidateBindingsCache();
        return { ok: true, message: `已保存 ${normalized.length} 条绑定` };
      } catch (err) {
        return { ok: false, message: `写入绑定表失败：${(err as Error).message}` };
      }
    },
    searchSessions(query, limit) {
      return searchSessions(query, undefined, limit);
    },
    /** 创建成功只绑定当前 route：持久化文件中的其它 dirty 草稿不得被顺手带回。 */
    createAndBindSession: (a: {
      title?: string;
      location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
      binding: unknown;
      route?: string;
    }) => createAndBindBotSession(a, options.createBotSession, { listWorkspaces: () => options.listWorkspaces?.() ?? [] }),
    bindSession: (a: { sessionId: string; binding: unknown; route?: string }) =>
      bindBotSession(a, { listWorkspaces: () => options.listWorkspaces?.() ?? [] }),
    listWorkspaces() {
      // 真实 registry 列表（宿主注入）；未注入返回空列表，不用磁盘扫描冒充。
      return options.listWorkspaces?.() ?? [];
    },
    listFiles(kind) {
      return listBotFiles(kind);
    },
    importFile(kind, name, contentBase64) {
      return importBotFile(kind, name, contentBase64);
    },
    /** 全局配置引用探针（rename/delete 保护；实现见上方局部 const）。 */
    globalFileReference,
    renameFile(kind, oldName, newName) {
      return renameBotFile(kind, oldName, newName, undefined, globalFileReference);
    },
    deleteFile(kind, name) {
      return deleteBotFile(kind, name, undefined, globalFileReference);
    },
    readFileText(name, kind) {
      return readBotFileText(name, kind);
    },
  };

  const ctx: PanelContext = {
    db: rt.db,
    registry: rt.registry,
    vault: rt.vault,
    scheduler: rt.scheduler,
    router: rt.router,
    ledger: rt.ledger,
    health: rt.health,
    keyProvider: rt.keyProvider,
    gatewayState,
    gatewayHost,
    restartGateway: async (): Promise<string> =>
      "独立端口由网关行托管(2026-12-17 起),面板不能重启它(重载插件即重建)",
    startedAtMs: rt.startedAtMs,
    // 额度就绪门跟着 runtime 走：面板诊断读调度排序前要先等它，否则会把
    // 「还没刷新过」显示成「调度坏了」（2026-11-18 数据统一）。
    awaitQuota: async () => {
      await rt.awaitQuota?.();
    },
    accountOverlay: rt.accountOverlay,
    setAccountEnabled: rt.setAccountEnabled,
    // 渠道开关只认 DSH 子组件的 live 值（2026-12-06 用户定案：不做 setting 镜像）。
    // 行没装载 = 渠道关闭 → 渠道页据此不渲染该卡（修渠道关了还显示）。
    isChannelEnabled: rt.isChannelEnabled,
    dataDir: rt.dataDir,
    dbPath: rt.dbPath,
    secretPresence: rt.secretPresence,
    syncRegistry: rt.syncRegistry,
    // 模型勾选写库后通知 DSH 客户端重拉模型选择器缓存（用户 m08547 / issue #3 原因 C）。
    // 核心行把宿主 ctx.emit 挂在 runtime 上，这里窄转发；旧宿主/测试没注入时静默跳过。
    notifyModelsUpdated: rt.notifyModelsUpdated,
    botBindings,
    // 插件登录能力（2026-12-13，magpie auth.methods）：setupAsOne 造好 login host
    // 后挂到 runtime.pluginAuth；未挂载（老装配点 / 纯面板测试）时不加字段 →
    // 面板五方法如实返回「能力不可用」，不抛错（与 botTargets 同款窄槽）。
    ...(rt.pluginAuth ? { pluginAuth: rt.pluginAuth } : {}),
    // 渠道 → 插件绑定（2026-12-14，channel 试点派发点）：装配层实现，
    // 未挂载（老装配点 / 纯面板测试）时 undefined → 三处派发点走原生路径。
    ...(rt.pluginChannelOf ? { pluginChannelOf: rt.pluginChannelOf } : {}),
    // SL 好友/群列表（用户 m08493 定案）：bot-channel 行把通道服务窄投影挂到
    // runtime.botChannel，这里转发；未挂载（通道行没加载）时 undefined → 面板
    // listBotTargets 返回 connected=false。
    ...(() => {
      const botChannel = rt.botChannel;
      return botChannel ? { botTargets: { list: () => botChannel.listBotTargets() } } : {};
    })(),
    // bot_identity 刷新（用户 2026-12-02 23:24 定案）：bot-channel 行把 IdentityStore
    // 的 refresh 挂到 runtime.botIdentity；未挂载（通道行没加载）时不加字段 → 面板
    // refreshBotIdentities 返回 { ok:false, error:"通道未接入" }。
    ...(rt.botIdentity
      ? {
          botIdentityRefresh: async () => {
            // 收集已知 openid：bot_setting 的 bot.owner.openid + bot.notify.targets JSON
            // + 绑定表所有 route——表里没有的也一并登记并查询，避免表空时 refreshed=0。
            const known: Array<{ kind: "private" | "group"; openid: string }> = [];
            const ownerRow = rt.db.botSetting.get("bot.owner.openid");
            if (ownerRow) known.push({ kind: "private", openid: String(ownerRow.v ?? "") });
            const targetsRow = rt.db.botSetting.get("bot.notify.targets");
            if (targetsRow) {
              try {
                const parsed = JSON.parse(String(targetsRow.v ?? ""));
                if (Array.isArray(parsed)) {
                  for (const t of parsed) {
                    if (t && typeof t === "object" && typeof t.kind === "string" && typeof t.id === "string" && t.id) {
                      known.push({ kind: t.kind as "private" | "group", openid: t.id });
                    }
                  }
                }
              } catch { /* 坏 JSON 跳过 */ }
            }
            // 绑定表 route：private:<openid> / group:<openid>
            try {
              const bindingsRow = rt.db.botSetting.get("bot.bindings");
              const bindings = JSON.parse(String(bindingsRow?.v ?? "{}"));
              if (bindings && typeof bindings === "object") {
                for (const [route] of Object.entries(bindings as Record<string, unknown>)) {
                  const m = route.match(/^(private|group):(.+)$/);
                  if (m) known.push({ kind: m[1] as "private" | "group", openid: m[2] });
                }
              }
            } catch { /* 坏 JSON 跳过 */ }
            return rt.botIdentity!.refresh(known);
          },
        }
      : {}),
    // QQ 自定义菜单 / 指令面板（用户 m21111 / m21115 定案）：as-one **只读** ——
    // 菜单与指令面板改由用户在 QQ 开发后台网页手动配置；这里只**读取展示**（照配的做）。
    // 绝不 PUT /v2/menu、也绝不 DELETE /v2/panels：只发 GET /v2/menu 与
    // GET /v2/panels?scope=<c2c|group>（scope 必传，漏传会 40030011）。
    // 读函数在 bot-menu.ts（task-117 契约名 readGatewayMenu）；拿不到时如实报「未接入」，
    // 绝不退回旧写路径。
    ...(rt.botChannel
      ? {
          commandPanel: {
            state() {
              // 历史开关值（键名保留以免丢安装态值）+ 绑定条数，均仅展示。
              const enabledRow = rt.db.botSetting.get("bot.commandpanel.enabled");
              const enabled = String(enabledRow?.v ?? "1") !== "0";
              return { enabled, bindings: loadBindings().bindings.length };
            },
            async read(): Promise<CommandPanelReadOk> {
              // 先确认只读实现存在，再谈凭据与网络：缺少实现时**一个请求都不发**。
              const readFn = (botMenuModule as unknown as { readGatewayMenu?: ReadGatewayMenuFn })
                .readGatewayMenu;
              if (typeof readFn !== "function") {
                throw new Error("只读菜单能力尚未接入（缺少 bot-menu.readGatewayMenu），请更新插件后再试");
              }
              const readSetting = (key: string): string =>
                String(rt.db.botSetting.get(key)?.v ?? "").trim();
              const appId = readSetting("bot.channel.qqbot.appId");
              const secret = readSetting("bot.channel.qqbot.secret");
              if (appId === "" || secret === "") {
                throw new Error("未配置机器人凭据（bot.channel.qqbot.appId / secret），无法读取 QQ 菜单");
              }
              // 只读读取要先换 access_token（授权用，不是菜单写）。失败如实上抛。
              const token = await fetchQqAccessToken(appId, secret);
              // token + getToken 两种契约都传：具体入参由 bot-menu 的只读实现决定（task-117）。
              const raw = (await readFn({
                token,
                getToken: async () => token,
                fetchJson: qqFetchJson,
                scopes: QQBOT_PANEL_SCOPES,
              })) as RawGatewayMenuRead | null;
              const enabledRow = rt.db.botSetting.get("bot.commandpanel.enabled");
              return {
                ok: true,
                enabled: String(enabledRow?.v ?? "1") !== "0",
                // 菜单是全局唯一的一份；面板按 scope 各列。
                menu: projectGatewayMenu(raw?.menu),
                panels: projectGatewayPanels(raw?.panels),
                readAt: new Date().toISOString(),
              };
            },
          },
        }
      : {}),
  };

  const bundle = createPanel(ctx, {
    syncSensenovaPool,
    // 🔌 额度重置点查询回填(2026-12-12):连接器捕获 `token plan entitlement
    // exhausted` 后要禁掉该号,禁到何时由面板额度快照回答。
    onSensenovaResetHint: (fn) => setSnPoolResetHint(fn),
    // 🚫 「还有没有额度」查询(2026-12-12):连接器选号阶段跳过已见底的号,
    // 不必等吃一次 429 才学会。
    onSensenovaQuotaAvailable: (fn) => setSnPoolAvailable(fn),
  });
  // 网关 401/403 时 fire-and-forget 调它(见 setup.ts 的 'onSensenovaKeyInvalid'
  // 注入点):自愈实现只能活在 createPanel 闭包里(要跑登录 + 建 key + 换池),
  // 而网关注入点在那之前就构造好了 —— 用这个注册口搭桥,与 electron
  // `assembly.ts` 的模块级 `sensenovaKeyRepair` 同一手法。
  rt.setSensenovaKeyRepair(bundle.snRepairKey);
  /**
   * 插件登录成功 → 失效额度缓存 + 强制重探（2026-12-19，用户报「登录成功后
   * 页面剩余积分不更新」）。登录宿主（setup 里造）经 onCredentialChanged 通知，
   * 这里在面板构造完后注册实现 —— 与 setSensenovaKeyRepair 同款晚绑定手法。
   *
   * 两步：① `invalidateQuotaCacheOf` 删旧快照 + 清冷却闸（在途旧凭据探测），
   * 读者立刻不再看到登录前的旧 error；② `syncChannelQuota(force=true)`
   * 绕过冷却闸对每个账号重探并回写新快照（force 语义与「全部刷新」一致）。
   * 全程 fire-and-forget：登录结果不因额度刷新失败而变（下次读页自愈）。
   */
  onCredentialChanged((provider, username) => {
    invalidateQuotaCacheOf(provider, username);
    void bundle.panel.syncChannelQuota(provider, true).catch(() => undefined);
  });
  return {
    panel: bundle.panel,
    dispatch: (method, args) => dispatchPanel(bundle.panel, method, args),
    ctx,
    bundle,
  };
}
