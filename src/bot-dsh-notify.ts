
import { readFileSync, statSync, writeFileSync } from "node:fs";
import { basename, dirname, extname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { Context } from "./context-types.js";
import type { AsOneCoreService } from "./core-service.js";
import type {
  AsOneBotChannelService,
  AsOneBotConfigService,
  NotifyTarget,
} from "./bot-channel-service.js";
import {
  handoffOnce,
  NOTIFY_QQ_SETTING_KEY,
  NOTIFY_TARGETS_SETTING_KEY,
  OWNER_QQ_SETTING_KEY,
  parseNotifyTargets,
} from "./bot-channel-service.js";
import {
  asOneHome,
  AS_ONE_HOME_ENV,
  BINDINGS_ENV,
  bindingFor,
  bindingsFilePath,
  chatKeyOf,
  invalidateBindingsCache,
  loadBindings,
  parseBindings,
  resolveSessionRef,
  searchSessions,
  sessionTitleOf as bindingSessionTitleOf,
} from "./bot-bindings.js";
import type { BotBinding } from "./bot-bindings.js";
// 面板元素派生是纯函数（bot-qqbot-protocol.ts）：状态接口给出「将会写入什么」，
// 与真正同步走同一份派生逻辑，避免面板预览与实际写入不一致。
import { buildGatewayMenu } from "./bot-qqbot-protocol.js";
import {
  frameRoute,
  NOTIFY_OPENIDS_SETTING_KEY,
  resolveNotifyOpenId,
  type NotifyRouteKey,
} from "./bot-notify-binding.js";
// 「最近一条完成通知 → 会话」的跨行记录（task-117 补充单，lead m06651）：
// 完成通知由本行发出，`/总结` 第 3 级回落（不带 id、不引用通知）由通道行读，
// 两行不能互相 import（arch.test R1）→ 落在共享纯模块里。
import {
	clearActiveNotice,
	rememberActiveNotice,
	rememberNoticeSession,
} from "./bot-notice-store.js";
// buildUserMessage 是纯函数（bot-relay.ts），构造带 id/role 的宿主用户消息；
// 通知行与 bot-chat/bot-assistant 的投递形状保持一致（见 deliverToSession 注释）。
import { buildUserMessage } from "./bot-relay.js";

/** 通知接收账号缺省值（bot.notify.qq 未配置时使用；用户 m08493 定案：多目标 + 群聊）。 */
const OWNER_QQ_FALLBACK = "3187192488";

/**
 * 内置音效名 → assets/sounds/ 文件名（用户 m06946 定案：默认挑生态里用得多的
 * opencode 三音，即 dsh-chime 沿用的官方原始 mp3；另收录 dsh-turn-music 的
 * 叮铃铃与两个 notify 音供选）。
 */
const BUILTIN_SOUNDS: Record<string, string> = {
  done: "chime-done.mp3",
  question: "chime-question.mp3",
  error: "chime-error.mp3",
  bubble: "bubble-chime.wav",
  ringtone: "turn-music-ringtone.mp3",
  "notify-turn": "sound-notify-turn.wav",
  "notify-intervention": "sound-notify-intervention.wav",
};

/** 资产目录：本文件位于 lib/（安装态）或 src/（开发态），上溯两级到包根的 assets/sounds。 */
const ASSET_DIR = join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "sounds");

/** 扩展名 → Content-Type（静态音频路由用）。 */
const AUDIO_CONTENT_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
};

/** `~` / `~/` 开头的主目录展开（Windows USERPROFILE 优先，与 homeDir 同源）。 */
function expandHome(p: string): string {
  const t = p.trim();
  if (t === "~" || t.startsWith("~\\") || t.startsWith("~/")) {
    const home = process.env.USERPROFILE || process.env.HOME || "";
    return join(home, t.slice(1).replace(/^[/\\]+/, ""));
  }
  return t;
}

/** 绝对路径判定（win32 盘符 / UNC；其余平台 POSIX 前导斜杠）。 */
function isAbsolutePath(p: string): boolean {
  return /^[a-z]:/i.test(p) || p.startsWith("\\") || p.startsWith("/");
}

/** 完成通知后的等待窗口：主人在这个窗口内回复才算「回那条通知」。 */
const REPLY_WINDOW_MS = 10 * 60_000;

/**
 * 同一会话两次失败通知的最小间隔（60 秒，内存节流，不写库）。
 * 依据：失败回合常伴随重试/批处理一连串 turn/end，逐条推送会刷屏；
 * 60 秒与现有「完成通知后 10 分钟总结窗口」同属人工可读的通知尺度，
 * 且失败通知只做提醒、不承载可交互状态（不开 pendingNotice），丢几条细节无碍。
 */
const FAILURE_NOTICE_MIN_INTERVAL_MS = 60_000;

/** bot-channel emit 的入站帧（结构镜像 bot-chat 行，只取需要的字段）。 */
interface BotMessageFrame {
	messageType?: string;
	targetId?: string;
	userId?: string;
	text?: string;
	segments?: unknown[];
	atBot?: boolean;
	raw?: unknown;
}

/** 宿主 session/event 事件的 data 的最小结构。 */
interface SessionEventData {
	[name: string]: unknown;
}

/** tool/call 的 data（arguments 是 JSON 字符串或已解析对象）。 */
interface ToolCallData {
	name?: string;
	arguments?: string | Record<string, unknown> | null;
}

/** approval/asked 的 data（ApprovalService 派发前 append 的审计事件）。 */
interface ApprovalAskedData {
	toolName?: string;
	reason?: string;
}

/** turn/end 的 data。 */
interface TurnEndData {
	reason?: { kind?: string } | null;
}

/** turn/end 的 reason（dsh-session `TurnEndReasonMap` 的最小镜像 + 插件扩展的未知 kind）。 */
type TurnEndReason = {
	kind?: string | null;
	reason?: unknown;
};

/**
 * 成功口径：kind 缺失 / null / "completed" 算成功（全仓统一语义：bot-relay 的
 * isCleanEnd、bot-chat 的 settleWaiter 都这样判，勿改）。其余 kind 一律视为失败。
 */
function isCleanTurnEnd(kind: string | null | undefined): boolean {
	return kind === undefined || kind === null || kind === "completed";
}

/** 已知 DSH 终止原因 → 人话；未知 kind 原样带出，不瞎翻译成「失败」。 */
const FAILURE_KIND_LABELS: Readonly<Record<string, string>> = {
	error: "出错",
	aborted: "被中断",
	blocked: "被阻断",
	"max-tokens": "超出最大 token",
	interrupted: "异常中断",
	forked: "分支关闭",
};

/**
 * 失败通知里的人话原因：严格只按 session/event 的 `turn/end` reason.kind 解读
 * （不要混进 LLM 流 finish 的 kind：那是另一层事件，且 `aborted` 语义不同）。
 * `aborted` 再尽力附宿主记录的结构化取消原因（用户/hook 等），让主人知道谁中断的。
 */
function failureReasonText(reason: TurnEndReason | null | undefined): string {
	const raw = reason?.kind;
	const kind = typeof raw === "string" && raw.trim() !== "" ? raw : "unknown";
	let human = FAILURE_KIND_LABELS[kind] ?? kind;
	if (kind === "aborted") {
		const cause = reason?.reason as { kind?: unknown; reason?: unknown } | null | undefined;
		const causeKind = typeof cause?.kind === "string" && cause.kind.trim() !== "" ? cause.kind : "";
		const causeReason = typeof cause?.reason === "string" ? cause.reason.trim() : "";
		const detail = causeReason || causeKind;
		if (detail !== "" && !human.includes(detail)) human += `（${detail}）`;
	}
	return `${human}（${kind}）`;
}

/** assistant/message 的 data（content 为分片数组）。 */
interface AssistantMessageData {
	message?: { content?: unknown[] } | null;
}

/** AsOneAgents 结构镜像（bot-chat 行同款，get 返回 handle 包装）。 */
interface AsOneAgentHandle {
	agent: {
		steer(message: unknown): unknown;
		followup(message: unknown): unknown;
	};
}

interface AsOneAgents {
	get(sessionId: string): AsOneAgentHandle | undefined;
	/**
	 * DSH AgentRegistry.list()（0.3.0-rc.2 已核）：当前 live 的裸 agent 数组。
	 * 可选是因为老宿主没有它 —— 拿不到就退回簿记判定，行为不回退。
	 */
	list?(): AsOneLiveAgent[];
}

/** agents.list() 元素的窄投影（DSH 返回裸 Agent；只取子代理判定要用的字段）。 */
interface AsOneLiveAgent {
	id?: string;
	session?: { id?: string; header?: { origin?: unknown; parentSession?: unknown } };
}

/** 通知目标路由（与 BotTarget 同构：private:<openid> 或 group:<group_openid>）。 */
type NotifyRoute = { kind: "private" | "group"; id: string };

/** `private:<id>` / `group:<id>` → 路由对象（内部只在这两处做字符串/对象转换）。 */
function routesOf(keys: readonly NotifyRouteKey[]): NotifyRoute[] {
  return keys.map((key) => {
    const at = key.indexOf(":");
    const kind = key.slice(0, at) === "group" ? "group" : "private";
    return { kind, id: key.slice(at + 1) };
  });
}

/** 一条待交互的完成通知（等待窗口内的目标会话）。 */
interface PendingNotice {
	sessionId: string;
	/** 通知实际发出的路由（有绑定的那些）；回复必须来自其中之一才算「回那条通知」（用户 m08493 定案）。 */
	routes: NotifyRoute[];
	/** 窗口截止时间戳；过期即作废。 */
	until: number;
	/**
	 * 完成通知**那一轮**的助手正文快照（用户 2026-12-04 定案）。
	 *
	 * 为什么必须快照：正文是按轮收集的（`turnText`），回合结束后就被下一轮冲掉；
	 * 主人隔几分钟回「总结」时，拿到的必须是那条完成通知对应的正文，而不是
	 * 最新一轮（更不是历史残留）。
	 */
	text: string;
}

/** 会话对象 → 会话号：宿主给的是 `{ header: { id } }`，两种形态都认。 */
function sessionIdOf(value: unknown): string {
	const v = value as { id?: unknown; header?: { id?: unknown } } | null | undefined;
	const fromHeader = v?.header?.id;
	if (typeof fromHeader === "string" && fromHeader !== "") return fromHeader;
	const direct = v?.id;
	return typeof direct === "string" ? direct : "";
}

/** 子代理会话标记与父会话号（header 镜像；取不到返回空串）。 */
function sessionHeaderOf(value: unknown): { origin: string; parentSession: string } {
	const header = (value as { header?: unknown } | null | undefined)?.header as
		| { origin?: unknown; parentSession?: unknown }
		| undefined;
	return {
		origin: typeof header?.origin === "string" ? header.origin : "",
		parentSession: typeof header?.parentSession === "string" ? header.parentSession : "",
	};
}

/**
 * 完成通知是否应因子代理关系跳过（用户 m01818 定案「两边都跳过」）：
 * 子代理会话自身完成不发；父会话还有归属它的子代理在跑（与 core 的
 * subagentSessions 交集非空）也不发——此刻主人该看的是子代理的活儿，
 * 父会话的「完成」只是中间态。保持纯函数便于单测。
 */
export function shouldSkipCompletionForSubagents(
	session: unknown,
	subagentSessions: ReadonlySet<string>,
	childrenByParent: ReadonlyMap<string, ReadonlySet<string>>,
): boolean {
	const header = sessionHeaderOf(session);
	if (header.origin === "subagent") return true;
	// 完成会话就是父会话：用它自己的 id 查名下有没有还在跑的子代理。
	// （childrenByParent 的键是子代理 header.parentSession，即父会话 id。）
	const sessionId = sessionIdOf(session);
	if (sessionId === "") return false;
	const children = childrenByParent.get(sessionId);
	if (!children) return false;
	for (const child of children) {
		if (subagentSessions.has(child)) return true;
	}
	return false;
}

/**
 * 宿主 live 注册表里是否还有归属本会话的子代理（2026-12-15 用户报障修复）。
 *
 * 为什么需要它：subagentSessions / childrenByParent 都是 agent/created 簿记，
 * **插件热重载（HMR）后是空的** —— 重载前已在跑的子代理不会再发 agent/created，
 * 簿记缺失期间父会话 turn/end 会误发「✅ 会话完成」（用户 2026-12-15 报：asone10
 * 的子代理仍在运行时收到了完成通知）。本函数直接查宿主当前 live 的 agent 列表
 * （AgentRegistry.list()，bot-dsh 行已 inject `agents`），不依赖簿记，热重载/
 * 重启竞态下仍正确；且语义更准 —— 「此刻有没有活的子代理 agent 归属本会话」。
 * 老宿主无 list() 或查询抛错时返回 false（保守退回簿记判定，不影响主流程）。
 */
export function hasLiveSubagentChild(agents: AsOneAgents | undefined, session: unknown): boolean {
	if (typeof agents?.list !== "function") return false;
	const sessionId = sessionIdOf(session);
	if (sessionId === "") return false;
	let live: AsOneLiveAgent[] | undefined;
	try {
		live = agents.list();
	} catch {
		// 查询失败不当「有子代理」（宁可误发一条通知，也不静默吞掉全部通知）。
		return false;
	}
	if (!Array.isArray(live)) return false;
	for (const agent of live) {
		const header = agent?.session?.header as { origin?: unknown; parentSession?: unknown } | undefined;
		if (header?.origin !== "subagent") continue;
		if (typeof header.parentSession === "string" && header.parentSession === sessionId) return true;
	}
	return false;
}

/** 文本裁剪：压平空白 + trim + 超长截断（会话标题 80 字上限）。 */
function clip(text: string, max = 80): string {
	const flat = String(text ?? "").replace(/\s+/g, " ").trim();
	return flat.length <= max ? flat : `${flat.slice(0, max)}…`;
}

/** 工作区索引条目（workspace.json 的 workspaces 表）。 */
interface WorkspaceInfo {
	title: string;
	path: string;
}

/** 宿主主目录（USERPROFILE 优先，与旧桥一致）。 */
function homeDir(): string {
	return process.env.USERPROFILE || process.env.HOME || "";
}

/** 会话原始目录：当前 SessionHeader 直接带 cwd；旧格式退回 header.meta.cwd。 */
function sessionCwdOf(session: unknown): string {
	const v = session as { header?: { cwd?: unknown; meta?: { cwd?: unknown } } } | null | undefined;
	const direct = v?.header?.cwd;
	if (typeof direct === "string" && direct.trim() !== "") return direct;
	const meta = v?.header?.meta?.cwd;
	return typeof meta === "string" ? meta : "";
}

/** 投影行取值：兼容裸字符串与 {ver,seq,val} 两种形态。 */
function projectionVal(value: unknown): string {
	if (typeof value === "string") return value;
	if (value && typeof value === "object" && typeof (value as { val?: unknown }).val === "string") {
		return (value as { val: string }).val;
	}
	return "";
}

/** 会话标题：宿主实时投影 → 磁盘投影缓存 → session 自身字段（三级回退，同旧桥）。 */
function sessionTitleOf(ctx: Context, session: unknown, sessionId: string): string {
	try {
		// DSH 0.2.3 起 registry.snapshot 标记废弃（转调 getProjections），
		// 0.3.0-rc.4 仍保留但按升级指南改用现行 getProjections；返回形状相同。
		const projections = (ctx as unknown as {
			sessionProjections?: { getProjections?: (s: unknown, keys: string[]) => { values?: Record<string, unknown> } | undefined };
		}).sessionProjections;
		const snap = projections?.getProjections?.(session, ["title"]);
		const raw = projectionVal(snap?.values?.title);
		if (raw.trim() !== "") return clip(raw, 80);
	} catch { /* 宿主版本差异，继续往下找 */ }
	try {
		// 投影缓存文件名两种约定并存：带不带 session- 前缀都试一遍。
		const bare = sessionId.startsWith("session-") ? sessionId.slice("session-".length) : sessionId;
		for (const candidate of [sessionId, bare === sessionId ? `session-${sessionId}` : bare]) {
			const file = join(homeDir(), ".dsh", "storages", "session_projcache", "sessions", `${candidate}.json`);
			const row = JSON.parse(readFileSync(file, "utf8"))?.record?.rows?.title;
			const raw = projectionVal(row);
			if (raw.trim() !== "") return clip(raw, 80);
		}
	} catch { /* 没有投影缓存也没关系 */ }
	const v = session as { header?: { title?: unknown }; title?: unknown; meta?: { title?: unknown } } | null | undefined;
	const raw = v?.header?.title ?? v?.title ?? v?.meta?.title;
	return typeof raw === "string" ? clip(raw, 80) : "";
}

/** 完成通知标签：工作区标题 + 会话标题（标题缺失用短 id 兜底，避免没头没尾）。 */
export function formatCompletionLabel(workspaceTitle: string, sessionTitle: string, sessionId: string): string {
	const ws = String(workspaceTitle ?? "").trim() || "未关联工作区";
	const title = String(sessionTitle ?? "").trim() || (String(sessionId ?? "").trim().slice(0, 12) || "未命名会话");
	return `${ws}：${title}`;
}

/** 从 agents.get 的返回里挖出真正的 Agent（兼容 handle 包装与裸实例两种形态）。 */
function rawAgentOf(agents: AsOneAgents | undefined, sessionId: string): unknown {
	const entry = agents?.get(sessionId);
	if (!entry || typeof entry !== "object") return undefined;
	const agent = (entry as { agent?: unknown }).agent;
	return agent ?? entry;
}

/** 排队消息数（结构镜像桥 completion-filter 的 queuedInputCount；结构判断不了返回 undefined）。 */
function queuedInputCountOf(agent: unknown): number | undefined {
	const inbox = (agent as { inbox?: unknown } | null | undefined)?.inbox;
	if (!inbox || typeof inbox !== "object") return undefined;
	const count = (list: unknown): number => (Array.isArray(list) ? list.length : 0);
	return count((inbox as { nextTurn?: unknown }).nextTurn) + count((inbox as { nextStep?: unknown }).nextStep);
}

/** assistant/message 事件里的助手文本（content 数组里 type=text 的拼接）。 */
function assistantTextOf(event: { data?: unknown }): string {
	const content = (event.data as AssistantMessageData | undefined)?.message?.content;
	if (!Array.isArray(content)) return "";
	return content
		.filter((part): part is { type: string; text?: string } => typeof part === "object" && part !== null)
		.filter((part) => part.type === "text")
		.map((part) => (typeof part.text === "string" ? part.text : ""))
		.join("");
}

export function applyNotifyAssembly(
  ctx: Context,
  channel?: AsOneBotChannelService,
  config?: AsOneBotConfigService,
): () => void {
  // 宿主 webServer 缺席时（通道单测的极简 ctx）只跳过通知装配，不让异常
  // 打断 bot-dsh 的通道 WS —— 与合并前 notify 行未能装载时的降级语义一致。
  if ((ctx as unknown as { webServer?: unknown }).webServer === undefined) {
    return () => {};
  }
	const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
		| AsOneCoreService
		| undefined;
	/** core 只有 subagentSessions(id 集合)，parent→children 映射本行自己维护。 */
	const subagentSessions = core?.subagentSessions ?? new Set<string>();
	/** bot 组配置统一真源 = bot_setting 表（用户 m02265/m02331 定案）：提示音配置读它。 */
	const botSetting = core?.runtime?.db?.botSetting;
	const childrenByParent = new Map<string, Set<string>>();
  // 用户 2026-12-13 定案：合并后通道服务由 bot-dsh 行本地传入。参数缺席时
  // 回退 ctx.get（旧行行为，供单测夹具与嵌入场景使用），不影响生产路径。
  const bot =
    channel ??
    ((ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as AsOneBotChannelService | undefined);
	// 用户 2026-12-02 反馈：通道暂时缺席不再让整行停摆（此前整行 return，
	// 提示音队列/面板路由全丢）；send 路径在 sendOwner 里降级跳过，通道
	// 恢复后通知自动恢复。
	if (!bot || typeof bot.send !== "function") {
		ctx.logger?.warn?.(
			"[as-one] bot channel service unavailable, bot-notify row runs degraded (notifications skipped until channel returns)",
		);
  }
  // 配置服务同样：本地传入优先，缺席时回退 ctx.get（旧行行为）。
  const configService =
    config ??
    ((ctx as unknown as { get(name: string): unknown }).get("asOneBotConfig") as AsOneBotConfigService | undefined);
	const agents = (ctx as unknown as { agents?: AsOneAgents }).agents;

	/**
	 * 通知目标 → 可投递路由（用户 m11906，2026-12-01 官方 bot 迁移）：
	 * openid 直用；老配置里的纯数字 QQ 号必须先在 `bot.notify.openids` 有映射，
	 * 没有映射只 warn 一次并跳过 —— 官方接口只认 openid，把 QQ号当 openid 发必然失败。
	 * 目标来源优先 `asOneBotConfig.notifyTargets()`（行内 parseNotifyTargets 的投影，
	 * 面板/测试都用它），服务缺失时退回直读 bot_setting（读序
	 * targets → notify.qq → owner.qq → 缺省，与 parseNotifyTargets 一致）。
	 */
	const warnedNumericTargets = new Set<string>();
	const notifyTargetsWithMap = (): { targets: NotifyTarget[]; map: Record<string, string> } => {
		const mapRaw = readChimeKey(NOTIFY_OPENIDS_SETTING_KEY) ?? "";
		let map: Record<string, string> = {};
		try {
			const parsed = JSON.parse(mapRaw) as unknown;
			if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) {
				map = parsed as Record<string, string>;
			}
		} catch { /* 映射格式错误：当作空，所有数字项跳过 */ }
		let targets: NotifyTarget[] = [];
		try {
			const fromService = configService?.notifyTargets?.();
			if (Array.isArray(fromService)) {
				targets = fromService.map((t) => ({ kind: t.kind, id: String(t.id ?? "") }));
			} else {
				targets = parseNotifyTargets(
					readChimeKey(NOTIFY_TARGETS_SETTING_KEY),
					readChimeKey(NOTIFY_QQ_SETTING_KEY),
					readChimeKey(OWNER_QQ_SETTING_KEY),
					OWNER_QQ_FALLBACK,
				);
			}
		} catch {
			targets = [];
		}
		return { targets, map };
	};
	const notifyRoutes = (): NotifyRouteKey[] => {
		const { targets, map } = notifyTargetsWithMap();
		const routes: NotifyRouteKey[] = [];
		const seen = new Set<string>();
		for (const target of targets) {
			const id = String(target.id ?? "").trim();
			if (id === "") continue;
			const openId = resolveNotifyOpenId(target, map);
			if (openId === null) {
				// 纯数字 QQ号无映射：跳过且只提醒一次（不猜、不误发）。
				if (!warnedNumericTargets.has(id)) {
					warnedNumericTargets.add(id);
					ctx.logger?.warn?.(
						`[as-one] 通知目标 ${id} 是 QQ号，缺少 openid 映射（${NOTIFY_OPENIDS_SETTING_KEY}）：已跳过；` +
							"私聊机器人发 /绑定 即可登记 openid",
					);
				}
				continue;
			}
			const key = `${target.kind}:${openId}`;
			if (seen.has(key)) continue;
			seen.add(key);
			routes.push(key as NotifyRouteKey);
		}
		return routes;
	};

	/**
	 * 每个会话**本轮**收集到的助手正文（完成推送用它渲染；被回「总结」时用它答复）。
	 *
	 * 用户 2026-12-04 缺陷修复（截图实证）：旧实现只有 `set` 从不 `clear`，于是某轮
	 * 没有助手正文时，守卫 `text !== ""` 失效，把**上一轮的旧正文**当本轮总结推出去
	 * （推出来的是旧会话里的「【模式说明】超级助理模式…分析bili…」）。
	 *
	 * 现在按轮取值：`turn/start` 清空、`turn/end` 取走（并清空）。
	 */
	const turnText = new Map<string, string>();
	/** 每个会话在通知里的直观标签（工作区名 + 会话标题；只在拿到 session 对象时记）。 */
	const sessionLabels = new Map<string, string>();
	/** 完成通知后的等待窗口（一次只留最近一条）。 */
	let pendingNotice: PendingNotice | null = null;
	/** 每个会话最近一条失败通知的时间戳（内存节流，重启即清零，不写库）。 */
	const lastFailureNoticeAt = new Map<string, number>();

	/** 工作区索引缓存（5 秒 TTL）：workspace.json 的 workspaces 表双通道索引。 */
	const workspaceCache = { at: 0, bySession: new Map<string, WorkspaceInfo>(), byPath: new Map<string, WorkspaceInfo>() };

	/** 读工作区索引：sessionId 反查 + cwd 路径匹配（数组/对象两种表形态都认）。 */
	function readWorkspaceIndex(): { bySession: Map<string, WorkspaceInfo>; byPath: Map<string, WorkspaceInfo> } {
		const now = Date.now();
		if (workspaceCache.at !== 0 && now - workspaceCache.at < 5000) return workspaceCache;
		const bySession = new Map<string, WorkspaceInfo>();
		const byPath = new Map<string, WorkspaceInfo>();
		try {
			const data = JSON.parse(readFileSync(join(homeDir(), ".dsh", "storages", "workspace.json"), "utf8")) as {
				tables?: { workspaces?: unknown };
			};
			const raw = data?.tables?.workspaces;
			const list = Array.isArray(raw) ? raw : Object.values(raw ?? {});
			for (const ws of list) {
				if (!ws || typeof ws !== "object") continue;
				const info: WorkspaceInfo = {
					title: String((ws as { title?: unknown }).title ?? ""),
					path: String((ws as { path?: unknown }).path ?? ""),
				};
				if (info.path) byPath.set(info.path.toLowerCase(), info);
				const ids = (ws as { sessionIds?: unknown }).sessionIds;
				if (Array.isArray(ids)) for (const id of ids) bySession.set(String(id), info);
			}
		} catch { /* workspace.json 读不到就算了，回退到 cwd 文件名 */ }
		workspaceCache.at = now;
		workspaceCache.bySession = bySession;
		workspaceCache.byPath = byPath;
		return workspaceCache;
	}

	/** 会话所属工作区：sessionId 反查 → cwd 路径匹配 → cwd 文件名兜底。 */
	function workspaceOf(session: unknown, sessionId: string): WorkspaceInfo {
		const index = readWorkspaceIndex();
		const hit = index.bySession.get(sessionId);
		if (hit) return hit;
		const cwd = sessionCwdOf(session);
		if (cwd) return index.byPath.get(cwd.toLowerCase()) ?? { title: basename(cwd), path: cwd };
		return { title: "", path: "" };
	}

	/** 把工作区名 + 会话标题记进标签表（拿到 session 对象时调用）。 */
	function rememberLabel(session: unknown, sessionId: string): void {
		if (sessionId === "") return;
		sessionLabels.set(
			sessionId,
			formatCompletionLabel(workspaceOf(session, sessionId).title, sessionTitleOf(ctx, session, sessionId), sessionId),
		);
	}

	/** 通知里用的会话标签（优先工作区+标题，回退短 id）。 */
	function labelOf(sessionId: string): string {
		return sessionLabels.get(sessionId) ?? (sessionId.slice(0, 12) || "未命名会话");
	}

	/**
	 * 提示音队列（dsh-chime 合并）：通知真正发出时入队，client 半每 250ms
	 * 经 `/as-one/chime/poll` 取走播放。事件 → 音源映射（用户 m07165 定案：
	 * 总开关 bot.chime.enabled + 每事件音源 bot.chime.sound.<event>，值为
	 * **内置音名**（assets/sounds/ 内，见 BUILTIN_SOUNDS）或**外部音频文件
	 * 绝对路径/~ 路径**（host 半静态路由代播，参考 dsh-turn-music 模式）；
	 * 留空 = 事件同名内置音（历史行为），none = 静音）。
	 * 只在 sendOwner 的通知点位传 chimeEvent，主人后续回话/失败提示不鸣音。
	 */
	const chimePending: { url: string; at: number }[] = [];
	const readChimeKey = (key: string): string | null => {
		try {
			const v = botSetting?.get(key)?.v;
			return typeof v === "string" ? v : null;
		} catch {
			return null;
		}
	};
	/** 总开关：bot.chime.enabled='0'/'false' 关闭；缺键 = 开（历史行为）。 */
	const chimeEnabled = (): boolean => {
		const v = readChimeKey("bot.chime.enabled");
		if (v === null || v.trim() === "") return true;
		return !["0", "false", "off", "no"].includes(v.trim().toLowerCase());
	};
	/**
	 * 事件 → 可直接播放的 URL（内置音名 → 资产路由；外部路径 → external 路由；
	 * none/留空按规则回落；既非内置名也非路径 → null 静音，配置写错的兜底）。
	 */
	const chimeSoundOf = (event: string): { url: string } | null => {
		// 只把「比较用的名字」小写；外部文件路径必须保真（POSIX 大小写敏感）。
		const raw = (readChimeKey(`bot.chime.sound.${event}`) ?? "").trim();
		if (raw.toLowerCase() === "none") return null;
		const name = raw === "" ? event : raw;
		const builtin = BUILTIN_SOUNDS[name.toLowerCase()];
		if (builtin) return { url: `/as-one/chime/sounds/${builtin}` };
		const expanded = expandHome(raw);
		if (expanded !== "" && isAbsolutePath(expanded)) {
			return { url: `/as-one/chime/external?path=${encodeURIComponent(expanded)}` };
		}
		return null;
	};
	const pushChimeEvent = (event: string): void => {
		if (!chimeEnabled()) return;
		const sound = chimeSoundOf(event);
		if (sound === null) return;
		chimePending.push({ url: sound.url, at: Date.now() });
		if (chimePending.length > 30) chimePending.splice(0, chimePending.length - 30);
	};

	/**
	 * 路由是否有「生效」绑定：绑定存在且 session 非空。
	 * lead m01991 定案：空 session = 未配置/静默（用户 m08493），bindingFor 仍
	 * 返回该行，但通知不得据此发送 —— 必须再过滤 session.trim()===""。
	 */
	const hasActiveBinding = (route: NotifyRoute): boolean => {
		const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
		return binding !== undefined && binding.session.trim() !== "";
	};

	/**
	 * 通知目标里「有绑定」的路由。
	 * 用户 m21115 定案后不再有「完成自动推图」，本函数暂无调用方 —— 但它表达
	 * 「这条路由是否已有显式会话指向」的独立语义（与 resolveNoticeSession 同源），
	 * 保留作为查询出口；若后续确认彻底无用可整体删除。
	 */
	const boundNotifyRoutes = (): NotifyRoute[] => routesOf(notifyRoutes()).filter(hasActiveBinding);

	/**
	 * 通知恢复后的反向控制（用户 m11906 定案，2026-12-01 官方 bot 迁移）：
	 * bindings 为空时也不能把「回那条通知」丢掉 —— 通知发出时记下「路由 → 会话」，
	 * 10 分钟窗口内同路由回复走这条会话；有显式绑定且指向别的会话时，绑定表优先。
	 *
	 * 注意：`hasActiveBinding` 只保留在「回复落点判定」这一侧（见
	 * {@link resolveNoticeSession}），不再作为「发不发通知」的硬门槛 ——
	 * 任务文档 B.3 明确要求用它替换掉旧门槛（用户 m11906）。
	 */
	const resolveNoticeSession = (route: NotifyRoute, notice: PendingNotice): string | null => {
		const binding = bindingFor(loadBindings().bindings, chatKeyOf(route.kind, route.id));
		if (binding !== undefined && binding.session.trim() !== "") {
			return binding.session.trim() === notice.sessionId ? notice.sessionId : null;
		}
		return notice.sessionId;
	};

	/**
	 * 实际会收到通知的路由：按 openid 可解析性筛（纯数字 QQ号无映射 → 已在
	 * {@link notifyRoutes} 里 warn 并跳过），不再要求 bot-bindings.json 有绑定。
	 */
	const deliverableNotifyRoutes = (): NotifyRoute[] => routesOf(notifyRoutes());

	/**
	 * 失败通知的最小间隔判定：同会话在窗口内已发过就压掉（只记成功发出的时刻）。
	 * 无路由可发时 sendOwner 是空操作，此时不占额度，下一次失败仍可立即发出。
	 */
	const shouldSendFailureNotice = (sessionId: string, now: number): boolean => {
		const last = lastFailureNoticeAt.get(sessionId);
		if (last !== undefined && now - last < FAILURE_NOTICE_MIN_INTERVAL_MS) return false;
		if (deliverableNotifyRoutes().length === 0) return false;
		lastFailureNoticeAt.set(sessionId, now);
		return true;
	};

	const sendOwner = (text: string, chimeEvent?: string, onlyRoute?: NotifyRoute): void => {
		// 用户 m08493 定案：通知目标可配置多项，逐个路由发。
		// 用户 2026-12-04 定案：群不作为通知目标（群主动消息 40034105 无权限），
		// 所以这里发出去的自然只剩私聊路由（读入侧已过滤，这里是推送侧的最后一道闸）。
		// 用户 m11906 定案（2026-12-01 通知恢复）：删掉「必须先在 bot-bindings.json
		// 有绑定」的硬门槛 —— 那是 SL 时代的门控，官方 bot 下 bindings 为空时通知全丢。
		// 目标本身仍受 A 节约束：纯数字 QQ号无 openid 映射的已在 notifyRoutes() 里跳过。
		// onlyRoute（回复回执场景）：只回「回那条通知」的路由，不打扰其他通知目标。
		const routes = (onlyRoute !== undefined ? [onlyRoute] : deliverableNotifyRoutes()).filter(
			(route) => route.kind === "private",
		);
		if (!bot || typeof bot.send !== "function") return; // 通道缺席：降级跳过（通道恢复后自动恢复）
		for (const route of routes) {
			if (chimeEvent !== undefined) pushChimeEvent(chimeEvent);
			// replyTo "none"（用户 2026-12-02 批准 replyTo 机制）：通知是**主动推送**
			// （回合完成/催复/签到），不能挂到某条入站消息上占被动回复额度。
			void Promise.resolve(bot.send(route, text, { replyTo: "none" })).catch((err: unknown) => {
				ctx.logger?.warn?.("[as-one] bot-notify send failed:", err);
			});
		}
	};

	/**
	 * 最近回合摘要：assistant/message 收集的文本；没收集到就明说。
	 *
	 * @param text 完成通知那一轮的正文快照（见 {@link PendingNotice.text}）。
	 */
	const summaryOf = (text: string, sessionId: string): string => {
		const body = String(text ?? "").trim();
		return body || `会话 ${labelOf(sessionId)} 还没有可总结的助手回复`;
	};

	/**
	 * 用户 m21115 定案：会话完成**只发通知**（「✅ 会话完成：<标签>」一行），不再自动推
	 * 总结图 —— 总结图改由用户主动获取（引用完成通知回「总结」/发 /总结，见下方
	 * pendingNotice 消费链路；出图渲染在 bot-channel-row 的 /总结 指令里走
	 * renderMarkdownPages）。旧实现（task-102 H：自动推图 + summaryPushBusy +
	 * 逐路由 sendImage + 群路由跳过日志）整链删除。
	 */

	/**
	 * 提示音路由组（client 半每 250ms 取走队列；15s 新鲜窗口，超过即弃 ——
	 * 宿主重启或页面没开时兜底，避免陈旧音效到页面才响）。webServer handler
	 * 抛错会被宿主 catch 成 400，所以这里全程 try 兜底。
	 * - `/as-one/chime/poll`：队列下发（sounds[].url 已是可直接播放的地址）；
	 * - `/as-one/chime/sounds/<file>`：内置资产（防目录穿越，只许纯文件名）；
	 * - `/as-one/chime/external?path=<encoded>`：用户配置的外部文件路径代播
	 *   （自用插件、路径由主人在设置页填写，与 dsh-turn-music 同款信任模型）。
	 */
  const disposeChimeRoutes = (() => {
		const disposePoll = ctx.webServer.register({
			kind: "exact",
			path: "/as-one/chime/poll",
			// 2026-12-15：DSH 0.3.0-rc.2 起 webServer 路由默认要浏览器 cookie；
			// chime 轮询/资产是 client 半在**本机会话**里取的，走匿名豁免（来源检查仍生效）。
			auth: "anonymous",
			handler: (_req, res) => {
				try {
					const now = Date.now();
					const fresh = chimePending.filter((p) => now - p.at <= 15_000);
					chimePending.length = 0;
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ sounds: fresh.map((p) => ({ url: p.url })) }));
				} catch (err) {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ sounds: [], error: String(err) }));
				}
			},
		});
		const disposeAssets = ctx.webServer.register({
			kind: "prefix",
			path: "/as-one/chime/sounds/",
			auth: "anonymous",
			handler: (req, res) => {
				try {
					const file = String(req.url ?? "").slice("/as-one/chime/sounds/".length);
					// 纯文件名才放行：路径分隔符与 .. 一律拒绝（目录穿越防护）。
					if (file === "" || file.includes("/") || file.includes("\\") || file.includes("..")) {
						res.statusCode = 404;
						res.end();
						return;
					}
					const abs = join(ASSET_DIR, file);
					const buf = readFileSync(abs);
					res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream" });
					res.end(buf);
				} catch {
					res.statusCode = 404;
					res.end();
				}
			},
		});
		const disposeExternal = ctx.webServer.register({
			kind: "exact",
			path: "/as-one/chime/external",
			auth: "anonymous",
			handler: (req, res) => {
				try {
					const qs = String(req.url ?? "").split("?")[1] ?? "";
					const m = qs.match(/(?:^|&)path=([^&]*)/);
					const raw = m ? decodeURIComponent(m[1]!) : "";
					const abs = expandHome(raw);
					if (!isAbsolutePath(abs)) {
						res.statusCode = 400;
						res.end();
						return;
					}
					const buf = readFileSync(abs);
					res.writeHead(200, { "Content-Type": AUDIO_CONTENT_TYPES[extname(abs).toLowerCase()] ?? "application/octet-stream" });
					res.end(buf);
				} catch {
					res.statusCode = 404;
					res.end();
				}
			},
		});
		return () => {
			disposeExternal();
			disposeAssets();
			disposePoll();
		};
	  })();

	/**
	 * QQ 自定义菜单路由组（task-102 G 项，用户 m25000 定案；task-117 用户 m21111/m21115 改版）。
	 *
	 * 用户 m21111 定案：as-one **移除菜单/面板的写能力** —— 菜单与指令面板改由用户在
	 * QQ 开发后台网页手动维护；本组路由现在**只读展示**（照配的做），不发任何写请求。
	 * - `GET  /as-one/bot/commands`：只读状态（开关值、菜单项预览、绑定表指纹）；
	 * - `POST /as-one/bot/commands/sync`：保留路由形状（按钮/宿主在调），但通道行的
	 *   syncBotMenu 现在是**空操作**（不再 PUT /v2/menu、也不再 DELETE /v2/panels），
	 *   所以这个 POST 不会再产生任何写请求。
	 * handler 抛错会被宿主 catch 成 400，所以全程 try 兜底成 200 + error 字段。
	 */
  const disposeMenuRoutes = (() => {
		const readState = (): Record<string, unknown> => {
			const enabled = configService?.isCommandPanelEnabled?.() ?? true;
			let fingerprint = "";
			try {
				const file = bindingsFilePath();
				const st = statSync(file);
				fingerprint = `${st.mtimeMs}:${st.size}`;
			} catch { /* 表不存在：指纹空串（= 强制重写一次） */ }
			let bindings: Array<{ route: string; session: string }> = [];
			try {
				bindings = loadBindings().bindings.map((b) => ({
					route: String(b.route ?? ""),
					session: String(b.session ?? ""),
				}));
			} catch { /* 读不到当空表 */ }
			// task-102：入口从「指令面板元素」改为「自定义菜单项」（三条固定）。
			const menu = buildGatewayMenu();
			return {
				enabled,
				fingerprint,
				// items 保留旧字段名（面板 UI 已经在读），值是菜单项预览。
				items: menu.map((m) => ({ type: m.type, name: m.name, desc: m.data ?? "" })),
				bindings: bindings.length,
			};
		};

		const disposeStatus = ctx.webServer.register({
			kind: "exact",
			path: "/as-one/bot/commands",
			// 2026-12-15：本机诊断/脚本直接读，无 cookie；来源检查仍生效。
			auth: "anonymous",
			handler: (_req, res) => {
				try {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ ok: true, ...readState() }));
				} catch (err) {
					res.writeHead(200, { "Content-Type": "application/json" });
					res.end(JSON.stringify({ ok: false, error: String(err) }));
				}
			},
		});
		const disposeSync = ctx.webServer.register({
			kind: "exact",
			path: "/as-one/bot/commands/sync",
			auth: "anonymous",
			handler: (_req, res) => {
				void (async () => {
					try {
						if (!bot || typeof bot.syncBotMenu !== "function") {
							res.writeHead(200, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ ok: false, error: "当前通道不支持自定义菜单同步" }));
							return;
						}
						if (!(configService?.isCommandPanelEnabled?.() ?? true)) {
							res.writeHead(200, { "Content-Type": "application/json" });
							res.end(JSON.stringify({ ok: false, error: "自定义菜单同步已关闭", results: [] }));
							return;
						}
						const result = await bot.syncBotMenu();
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ ok: true, results: [result] }));
					} catch (err) {
						res.writeHead(200, { "Content-Type": "application/json" });
						res.end(JSON.stringify({ ok: false, error: String(err) }));
					}
				})();
			},
		});
		return () => {
			disposeSync();
			disposeStatus();
		};
	  })();

	/**
	 * 把主人输入转进会话：steer 优先，followup 兜底；Agent 不接受输入就回话告知。
	 *
	 * 消息形状必须经 buildUserMessage（带 id/role）：宿主 adoptSessionEvent 对
	 * user/message 事件断言 `data.id` 为非空 string 且 `data.role === "user"`
	 * （报错文案 "session event lacks an identified message"）。旧实现只给
	 * content + source，注入的事件过不了校验、会话被写坏（2026-11-30 缺陷修复，
	 * 形状与 bot-relay 的投递对齐）。
	 */
	const deliverToSession = (sessionId: string, text: string): void => {
		const agent = rawAgentOf(agents, sessionId);
		if (!agent || typeof agent !== "object") {
			sendOwner(`会话 ${labelOf(sessionId)} 现在没打开，投不进去：先在 DSH 里打开它，再回复通知。`);
			return;
		}
		try {
			handoffOnce(agent, buildUserMessage(text));
		} catch (err) {
			ctx.logger?.warn?.(`[as-one] bot-notify deliver failed (${sessionId}):`, err);
			sendOwner(`投递到会话 ${labelOf(sessionId)} 失败：${String(err)}`);
		}
	};
  const disposeSessionObservers = (() => {
			const offSession = (ctx as unknown as {
				on(event: string, listener: (session: unknown, event: unknown) => void): () => void;
			}).on("session/event", (session: unknown, event: unknown) => {
				const ev = event as { type?: string; data?: SessionEventData };
				const sessionId = sessionIdOf(session);
				if (sessionId === "" || ev?.type === undefined) return;

				if (ev.type === "assistant/message") {
					const text = assistantTextOf(ev as never);
					if (text.trim() !== "") turnText.set(sessionId, text);
				rememberLabel(session, sessionId);
					return;
				}

				if (ev.type === "turn/start") {
					// 新一轮开始：上一轮的正文到此作废（用户 2026-12-04 缺陷修复：
					// 旧实现只 set 不 clear，缺正文的回合会把上一轮旧文本当本轮总结推出去）。
					turnText.delete(sessionId);
					return;
				}

				if (ev.type === "turn/end") {
					// 本轮正文在「回合结束」这一刻定型：取走并清空缓冲。
					// 放在所有早退分支之前 —— 无论这一轮最终发不发完成通知，
					// 缓冲都不能留给下一轮（否则下一轮没正文时又会读到旧文本）。
					const finished = String(turnText.get(sessionId) ?? "").trim();
					turnText.delete(sessionId);
					// 桥自建的 qq-* 会话不是主人的正经工作会话，完成通知跳过。
					if (sessionId.startsWith("qq-")) return;
					// 子代理会话自身、父会话还有在跑子代理都跳过（用户 m01818 定案）。
					if (shouldSkipCompletionForSubagents(session, subagentSessions, childrenByParent)) return;
					// 2026-12-15 用户报障（asone10）：上面的 agent/created 簿记在插件热重载后
					// 清空，父会话完成被误发。live 注册表兜底不依赖簿记，重载竞态下仍正确。
					if (hasLiveSubagentChild(agents, session)) return;
					const reason = (ev.data as TurnEndData | undefined)?.reason;
					const okEnd = isCleanTurnEnd(reason?.kind);
					// 排队消息非空时这一轮马上会继续，「完成」是误判；结构判断不了也保守跳过。
					// 失败场景同理：队列非空说明宿主马上重试这一轮，此刻推「失败」会先误报再
					// 紧接着推「完成」，所以复用同一条跳过规则（成功路径的本行判定逐字不变）。
					const queued = queuedInputCountOf(rawAgentOf(agents, sessionId));
					if (queued === undefined || queued > 0) return;

					if (!okEnd) {
						// 白名单口径（非黑名单）：只有 kind 缺失/null/completed 算成功，
						// 其余（含插件扩展、未知 kind）一律当失败 —— 漏报失败比多报更糟
						// （依据 DSH 0.2.2-rc.5 dsh-session TurnEndReasonMap：aborted/
						// blocked/error/max-tokens/interrupted/forked 都是失败类，且可扩展）。
						// 失败通知只做提醒，不碰 pendingNotice（那是「✅ 完成」之后等主人回
						// 「总结」的窗口）：失败轮没有可总结的本轮正文，更不能消费旧窗口。
						if (!shouldSendFailureNotice(sessionId, Date.now())) return;
						rememberLabel(session, sessionId);
						sendOwner(
							`❌ 会话失败：${labelOf(sessionId)}（${failureReasonText(reason as TurnEndReason | null | undefined)}）`,
							"error",
						);
						return;
					}

					// 用户 m11906 定案：bindings 为空也要能反向控制 —— 通知记录
					// 路由 → 该会话，而不是只记「有绑定」的路由（原 hasActiveBinding
					// 语义仍在 deliverableNotifyRoutes 里决定「发给谁」，避免误投递）。
					// 等待窗口只认「通知实际发出的路由」：群不作为通知目标（2026-12-04 定案），
					// 完成通知根本没发进群里，群里回复也就不该消费这个窗口（否则窗口被
					// 群里的消息白白吃掉，主人回私聊「总结」就没反应了）。
					const routes = routesOf(notifyRoutes()).filter((route) => route.kind === "private");
					pendingNotice = {
						sessionId,
						routes,
						until: Date.now() + REPLY_WINDOW_MS,
						text: finished,
					};
					// 2026-12-16 用户报障：窗口期内这条入站帧会被 chat（先注册）与
					// notify（后注册）**两处各投递一次**。开窗口的同时把「这条 route 有
					// 活跃窗口」记进共享记录，chat 入口据此让出 —— 窗口内由 notify 独占。
					for (const route of routes) {
						rememberActiveNotice(chatKeyOf(route.kind, route.id), pendingNotice.until);
					}
					rememberLabel(session, sessionId);
					// 记「这条完成通知属于哪个会话」（task-117 补充单，lead m06651）：
					// 通道行的 `/总结` 第 3 级回落（既没带 session id、也没引用通知）要读它 ——
					// 之前只有入站帧里的 `noticeSessionId` 一个来源，而 QQ 官方机器人不会把
					// 机器人自己发出的主动消息再回灌成入站帧，所以那条路走不通（死代码）。
					// 按 route 记：两个通知目标各自最后看到的完成通知可能不同，不能串。
					for (const route of routes) {
						rememberNoticeSession(chatKeyOf(route.kind, route.id), sessionId);
					}
					// task-102 H → 用户 m21115 定案改版：会话完成**只发通知**（一行文字），
					// 不再自动推总结图；总结改按需（引用完成通知回「总结」或 /总结）。
					sendOwner(`✅ 会话完成：${labelOf(sessionId)}`, "done");
					return;
				}

				if (ev.type === "tool/call") {
					const data = ev.data as ToolCallData | undefined;
					if (data?.name !== "ask_user_question") return;
					rememberLabel(session, sessionId);
				sendOwner(`🔔 会话在等你回答：${labelOf(sessionId)}（去 DSH 界面回答）`, "question");
					return;
				}

				if (ev.type === "approval/asked") {
					const data = ev.data as ApprovalAskedData | undefined;
					const tool = String(data?.toolName ?? "").trim() || "某工具";
					rememberLabel(session, sessionId);
				sendOwner(`🔐 ${labelOf(sessionId)} 请求授权：${tool}`, "question");
					return;
				}
			});

			const offFrame = (ctx as unknown as {
				on(event: string, listener: (payload: unknown) => void): () => void;
			}).on("asOne:bot-message", (frame: unknown) => {
				const f = frame as BotMessageFrame | null | undefined;
				const notice = pendingNotice;
				if (!notice || Date.now() >= notice.until) return;
				// 用户 m08493 定案：回复必须回到通知发出的同一路由（私聊或群聊）才算
				// 「回那条通知」；其他路由的回复与本窗口无关。
				// 私聊按 userId（=user_openid）判定，群聊按 targetId（=group_openid）判定，
				// 与 bot.notify.targets 的登记口径一致（官方帧里两者都是 openid）。
				const fromRoute = frameRoute(f?.messageType, f?.targetId, f?.userId);
				// 命中「通知实际发出」的路由才消费；命中路由即回执目标（总结只回这条路由）。
				const matched = notice.routes.find((r) => chatKeyOf(r.kind, r.id) === fromRoute);
				if (!f || !matched) return;
				// 显式绑定优先：绑定到别的会话时拒绝本次回复（不误投递）。
				const targetSessionId = resolveNoticeSession(matched, notice);
				if (targetSessionId === null) return;
				const text = String(f.text ?? "").trim();
				pendingNotice = null; // 一次交互即消费，避免窗口内多条消息串会话。
				// 同步关掉这条 route 的活跃窗口（2026-12-16）：别的 route 的窗口各自
				// 独立，不能全清 —— 清 matched 这一条即可，其余 route 的「回复通知」
				// 窗口照旧生效。
				clearActiveNotice(chatKeyOf(matched.kind, matched.id));
				if (text.length <= 1) {
					// 用完成通知那一轮的正文快照答复（用户 2026-12-04 定案）：
					// 不能再去读「会话当前正文」——那会拿到新一轮的、或已被冲掉的旧文本。
					sendOwner(summaryOf(notice.text, targetSessionId), undefined, matched);
					return;
				}
				deliverToSession(targetSessionId, text);
			});

			/** agent/created 的 payload 形状（与 core-row.ts 的判定同源）。 */
			const offCreated = (ctx as unknown as {
				on(
					event: string,
					listener: (payload: {
						agent?: { id?: string; session?: { id?: string; header?: { origin?: unknown; parentSession?: unknown } } };
					}) => void,
				): () => void;
			}).on("agent/created", ({ agent }) => {
				const header = agent?.session?.header;
				if (header?.origin !== "subagent") return;
				const child = agent?.id ?? agent?.session?.id;
				const parent = typeof header.parentSession === "string" ? header.parentSession : "";
				// 父号缺失时无法归属，跳过映射（子代理自身完成仍按 origin 过滤）。
				if (!child || !parent) return;
				const children = childrenByParent.get(parent) ?? new Set<string>();
				children.add(child);
				childrenByParent.set(parent, children);
			});

			/** agent/disposed 时同步摘掉归属，避免陈旧子代理一直压着父会话通知。 */
			const offDisposed = (ctx as unknown as {
				on(
					event: string,
					listener: (payload: { agent?: { id?: string; session?: { id?: string } } }) => void,
				): () => void;
			}).on("agent/disposed", ({ agent }) => {
				const child = agent?.id ?? agent?.session?.id;
				if (!child) return;
				for (const [parent, children] of childrenByParent) {
					children.delete(child);
					if (children.size === 0) childrenByParent.delete(parent);
				}
			});

			return () => {
				offDisposed();
				offCreated();
				offFrame();
				offSession();
			};
		  })();
  return () => {
    disposeSessionObservers();
    disposeMenuRoutes();
    disposeChimeRoutes();
  };
}
