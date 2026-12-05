/**
 * 通知恢复（用户 m11906 定案）的纯逻辑：通知目标解析与指令绑定文本解析。
 *
 * 2026-12-01 官方 bot 迁移后的事实：C2C 入站帧的 targetId/userId 都是
 * `user_openid`，官方接口不返回 QQ 号。因此：
 * - 通知目标写 openid 直接可用；
 * - 历史纯数字 QQ 号项保留兼容，但找不到 openid 映射时**跳过 + warn 一次**，
 *   绝不把 QQ 号当 openid 发给官方接口（用户 2026-12-01 定案）；
 * - QQ 号→openid 的登记只由 D 节指令绑定完成，不从日志/DB 猜。
 *
 * 本模块只放纯函数，行文件之间仍不互相 import（arch.test R1）。
 */

import { parseNotifyTargets } from "./bot-channel-service.js";
import type { NotifyTarget } from "./bot-channel-service.js";

/** 主人 openid（D.3：首次 `/绑定`/解绑的发指令者自动成为主人）。 */
export const OWNER_OPENID_SETTING_KEY = "bot.owner.openid";

/** QQ号 → openid 兼容映射（仅供老配置，指令绑定不再写它）。 */
export const NOTIFY_OPENIDS_SETTING_KEY = "bot.notify.openids";

/** 通知路由字符串（与 `chatKeyOf(kind, id)` 同形）。 */
export type NotifyRouteKey = `${"private" | "group"}:${string}`;

/** 指令解析结果：`none` = 非指令，按普通聊天处理。 */
export type BindingCommand =
	| { kind: "none" }
	| { kind: "bind"; sessionRef: string }
	/** 用户 2026-12-03 08:20 定案：/总结 [route或sessionId]（可选参数仅主人可用）。 */
	| { kind: "summary"; ref: string }
	/**
	 * 用户 m20822 定案：/通知 管通知目标，与 /绑定（只绑会话）彻底解耦。
	 * 三类动作都由调用方按消息类型做身份/确认校验（这里只做文本解析）。
	 *
	 * task-102（用户 m25000 定案）：**只保留只读查看**（`list`）。开关写入改为
	 * 自定义菜单 switch（`message_scene.ext` 回传），`on`/`off` 两个动作仍能被
	 * 解析出来（老用户手打不会 404），但调用方一律回「请用菜单开关」并拒绝写入。
	 */
	| { kind: "notify"; action: "list" | "on" | "off" }
	/**
	 * task-102（用户 m25000 定案）：/list [页码] —— 私聊按钮卡片列举会话。
	 * `page` 从 1 开始（与用户看到的「第 N 页」一致），解析时按 1 兜底。
	 */
	| { kind: "list"; page: number }
	/**
	 * task-102（用户 m25000 定案）：/投递 <sessionId> —— 进入一次性投递模式，
	 * 下一条消息转进该会话（结果不自动回）。
	 *
	 * 用户 2026-12-05 定案：`/追问 <id> 后面的话` 也合法 —— 那句话要立即作为
	 * 追问内容转发，不再等下一条。因此 `rest` 承载 id 之后的原文（已剥掉紧邻
	 * id 的空白/冒号），空串才走原「等下一条」模式。
	 */
	| { kind: "deliver"; sessionRef: string; rest?: string };

/** 老配置里的 QQ 号 → openid 映射（由主人手工写入 bot_setting，不猜）。 */
export type NotifyOpenIdMap = Readonly<Record<string, string>>;

/**
 * 首次认主凭证校验（用户 2026-12-01 12:50 定案，ask A）。
 *
 * 凭证来自 `process.env.one_api_key`（与网关 apikey 同源），只读、不落库不写文件。
 * 键名：用户定案写小写 `one_api_key`，这里兼容网关既有的大写 `ONE_API_KEY`
 * —— Windows 环境变量大小写不敏感所以当前无碍，但 Linux/macOS 上两者是不同变量，
 * 只设大写时若不兜底会永远「凭证无效」。
 *
 * 纯函数收窄边界：env 缺省/空值一律 false，绝不无条件放行；trim 后逐字符比较，
 * 任一环节失败都只让调用方回「凭证无效」，不把 key 明文带进日志或回执。
 */
export function isBindingCredentialValid(
	raw: string | null | undefined,
	env: NodeJS.ProcessEnv = process.env,
): boolean {
	const expected = String(env.one_api_key ?? env.ONE_API_KEY ?? "").trim();
	if (expected === "") return false;
	const actual = String(raw ?? "").trim();
	if (actual === "") return false;
	// 长度不等直接 false；长度相等时逐字符比较（避免早退泄露前缀匹配信息）。
	if (actual.length !== expected.length) return false;
	let diff = 0;
	for (let i = 0; i < actual.length; i++) diff |= actual.charCodeAt(i) ^ expected.charCodeAt(i);
	return diff === 0;
}

/**
 * 群绑定确认请求的有效期（用户 2026-12-01 晚间定案 batch5 §A1：5 分钟）。
 * 进程内 Map，不落库（短命状态）。
 */
export const GROUP_BIND_CONFIRM_TTL_MS = 300_000;

/**
 * 主人回复的「明确拒绝词」表（batch5 §A1 原表）：
 * `拒绝 / 取消 / 否 / 不 / 不要 / 拒绝绑定 / cancel / no / reject`，
 * 大小写不敏感、trim 后**全等**匹配任一项 —— 只有明确拒绝才不绑定，
 * 其它任何回复都视为确认（用户定案）。
 */
const GROUP_BIND_REFUSAL_WORDS: ReadonlySet<string> = new Set([
	"拒绝",
	"取消",
	"否",
	"不",
	"不要",
	"拒绝绑定",
	"cancel",
	"no",
	"reject",
]);

/** 主人回复是不是明确拒绝（trim + 小写后全等匹配）。 */
export function isGroupBindRefusal(text: string): boolean {
	return GROUP_BIND_REFUSAL_WORDS.has(String(text ?? "").trim().toLowerCase());
}

/**
 * 群绑定确认请求文本（batch5 §A1 逐字）。
 * 发给主人的私聊；主人回复本消息即视为确认。
 */
export function buildGroupBindConfirmText(groupOpenId: string, sessionId: string): string {
	return [
		"🔐 群绑定请求",
		`群 openid：${groupOpenId}`,
		`会话：${sessionId}`,
		"请回复本消息确认绑定（回复任意内容，拒绝请回复「拒绝」）",
	].join("\n");
}

/**
 * 用户 m20822 定案：/通知 的群操作也走同一张待确认表，需要单独的确认文案。
 * 这里只产出文本，发确认请求与主人回复分流都在 bot-channel 行里。
 */
export function buildGroupNotifyConfirmText(groupOpenId: string, action: "on" | "off"): string {
	return [
		`🔐 群通知目标${action === "on" ? "登记" : "移除"}请求`,
		`群 openid：${groupOpenId}`,
		`请回复本消息确认${action === "on" ? "登记" : "移除"}通知目标（回复任意内容，拒绝请回复「拒绝」）`,
	].join("\n");
}

/** 中文/ASCII 全半角空格与常见引号都归一，便于 `/绑定　会话` / `/绑定「标题」`。 */
function normalizeArg(raw: string): string {
	return String(raw ?? "")
		.replace(/[\uFF01-\uFF5E]/g, (ch) => String.fromCharCode(ch.charCodeAt(0) - 0xfee0))
		.replace(/^[\s"'“”‘’`\[\]【】「」『』（）()]+|[\s"'“”‘’`\]】」』（）()]+$/g, "")
		.trim();
}

/**
 * 从参数文本里切出完整 session id 与其后的正文。
 *
 * 用户 2026-12-05 定案：id 只认 `session-<uuid>` / 裸 `<uuid>` 两种形态；
 * `/追问 <id> 后面的话` 这种调用方式也合法，id 之后必须原样留给用户当追问正文，
 * 不能再把整串当 id 做全等比对（那是这次缺陷的根因：切分过宽导致永远失配）。
 * 返回 `{ id: "", rest: 原文 }` = 没识别出合法 id，让调用方按既有文案报错。
 *
 * `rest` 只去掉紧邻 id 的空白/冒号，之后一字不改（不 trim、不改写用户的话）。
 */
export function splitSessionRef(text: string): { id: string; rest: string } {
	const raw = String(text ?? "").trim();
	const m = raw.match(
		/^(session-[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}|[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})([\s:：]*)([\s\S]*)$/i,
	);
	if (!m) return { id: "", rest: raw };
	// id 之后若紧跟 ASCII 字母/数字/下划线/连字符，说明这是一个更长的 id 类 token，
	// `uuidxyz` 不能拆成合法 uuid + 正文（防前缀相近的 id 冒充）。
	// 中文标点（如 `uuid。`）不是 id 字符，仍按「id + 正文」切分。
	if (/^[0-9a-z_-]/i.test(raw.slice(m[1]!.length))) return { id: "", rest: raw };
	return { id: m[1]!, rest: m[3]! };
}

/**
 * 解析指令：**必须**带 `/` 前缀（兼容全角 `／`，以及旧写法 `#` / `＃`）才返回非 none，
 * 大小写不敏感；群聊由调用方要求 atBot。`/绑定 [会话标识]` 不带标识也合法（只登记通知目标）。
 *
 * 为什么强制前缀：曾短暂兼容过无前缀的 `bind <key>`，结果 `/^bind.../` 会把
 * 「bind me a coffee」这类普通聊天误判成指令，把正常对话吞掉（用户要求的就是
 * 带前缀写法）。普通聊天一律走 none，照常进 LLM。
 *
 * task-115（用户 m21123 定案）复核过这一点：QQ 指令面板会把 `name` 的前导 `/` 剥掉再存
 * （实测 `GET /v2/panels/{id}` 读回是 `列表`），但**客户端点击后填入输入框的文本是带 `/` 的**
 * （用户实测确认行为）。所以解析侧**只认带斜杠的写法**，不做无斜杠兼容 —— 那条路既是
 * 历史踩过的坑（误吞普通聊天），用户也已确认不需要。
 *
 * 用户 m19811 定案（2026-12-03）：前缀从 `#` 改为 `/`，对齐 QQ 客户端的 `/` 指令菜单。
 * - `#` 前缀**继续识别**（同一下文逻辑），只是不再出现在任何回执/面板文案里，
 *   避免既有用户习惯断裂；两者都是「行首一个符号 + 指令词」，无歧义。
 * - 新增风险：`/` 在普通聊天里出现概率高于 `#`（如发一个路径 `/home/user/x`），
 *   但仍要求 **行首** 且紧跟已知指令词、否则回落 none，照常进 LLM；
 *   `/` 后带空格（`/ 总结`）是容错：QQ 客户端插入指令时会自动补一个空格。
 */
export function parseBindingCommand(text: string): BindingCommand {
	// 用「原文」判定前缀与切参：normalizeArg 会把全角逗号变成半角、把「」当引号剥掉，
	// 用户 2026-12-05 定案要求追问正文一字不改，绝不能被归一化改写。
	const original = String(text ?? "").trim();
	const normalized = normalizeArg(original);
	if (!(normalized.startsWith("/") || normalized.startsWith("／") || normalized.startsWith("#") || normalized.startsWith("＃"))) {
		return { kind: "none" };
	}
	// 全角 ／ 与 # 前缀兼容：取归一化后首字符对应的原文字符位置。
	const body = original.slice(1).trim();
	const normalizedBody = normalized.slice(1).trim();
	if (body === "") return { kind: "none" };
	const lower = normalizedBody.toLowerCase();
	// 用户 m18681 定案（2026-12-03）：解绑 / 状态 指令移除——面板已覆盖
	// （绑定表可解绑、绑定表展示登记态），指令不再识别，普通聊天照常进 LLM。
	if (lower === "总结" || lower === "summary") return { kind: "summary", ref: "" };
	const summaryMatch = normalizedBody.match(/^(?:总结|summary)[\s:：]+(.+)$/i);
	if (summaryMatch?.[1]) return { kind: "summary", ref: normalizeArg(summaryMatch[1]) };
	if (lower === "绑定" || lower === "bind") return { kind: "bind", sessionRef: "" };
	const m = normalizedBody.match(/^(?:绑定|bind)[\s:：]+(.+)$/i);
	if (m?.[1]) return { kind: "bind", sessionRef: normalizeArg(m[1]) };
	// task-102（用户 m25000 定案）：/列表 [页码] —— 私聊按钮卡片列举会话。
	// task-115（用户 m21111 定案）：指令名 `/list` → `/列表`，**`/list` 不再接受**。
	// 页码容错：非数字/<=0 一律当第 1 页（用户手打 `/列表 abc` 不该报错）。
	if (lower === "列表") return { kind: "list", page: 1 };
	const listMatch = normalizedBody.match(/^(?:列表)[\s:：]+(.+)$/i);
	if (listMatch?.[1]) {
		const n = Number.parseInt(normalizeArg(listMatch[1]), 10);
		return { kind: "list", page: Number.isFinite(n) && n > 0 ? n : 1 };
	}
	// task-115（用户 m21115 定案）：/追问 <sessionId> —— 一次性追问模式（原「投递」）。
	// **`/投递` 不再接受**：用户已确认改名，留着旧词会让两套文案长期并存。
	if (lower === "追问") return { kind: "deliver", sessionRef: "", rest: "" };
	const deliverMatch = body.match(/^(?:追问)[\s:：]+([\s\S]+)$/i);
	if (deliverMatch?.[1]) {
		// 用户 2026-12-05 定案：id 后面的话是即时追问正文，不再整串当 id 做全等校验。
		// 用原文（非 normalizeArg）切分：全角标点/引号必须一字不改地保留给用户。
		const split = splitSessionRef(deliverMatch[1]);
		return { kind: "deliver", sessionRef: split.id, rest: split.rest };
	}
	// 通知开关（2026-12-05 用户定案）：拆成 `/开启通知` / `/关闭通知` 两条独立指令。
	//
	// 为什么废掉菜单 switch 和旧的 `/通知 [开|关]`：
	// 实测（探针落盘 4 条真实记录）证明 **switch 类型的开关点击不会给机器人推任何消息**
	// —— UI 会变、平台侧也记了，但 `C2C_MESSAGE_CREATE` 里 `message_scene.ext` 恒为 null，
	// 服务端无从感知。所以「接收通知」既不能靠 switch 关，也不该留一个只能开不能关的开关。
	// 改为两条 send_message 菜单项，点击填入指令、用户发出即生效，行为确定可验证。
	//
	// 优先级：必须先匹配这两条，再落到下面的 `/通知`（否则会被当成未知指令）。
	if (lower === "开启通知" || lower === "通知开" || lower === "通知开启") {
		return { kind: "notify", action: "on" };
	}
	if (lower === "关闭通知" || lower === "通知关" || lower === "通知关闭") {
		return { kind: "notify", action: "off" };
	}
	// `/通知` 只读查看（保留）：列当前通知目标。
	// 旧的 `开|关` 后缀已停用（改上面的独立指令），但仍解析出来由调用方给出迁移提示，
	// 免得老用户以为是坏消息。
	if (lower === "通知" || lower === "notify") return { kind: "notify", action: "list" };
	const notifyAction = normalizedBody.match(/^(?:通知|notify)[\s:：]*(开|关|on|off)$/i);
	if (notifyAction?.[1]) {
		const action = notifyAction[1].toLowerCase();
		return { kind: "notify", action: action === "开" || action === "on" ? "on" : "off" };
	}
	return { kind: "none" };
}

/**
 * 通知目标 → 可用路由：openid 原样，纯数字 QQ 号查映射；
 * 查不到返回 `null`（调用方 warn 一次并跳过），避免误发。
 *
 * 空配置（`bot.notify.targets=[]`）返回空数组 —— 用户显式删空就是不发通知
 * （parseNotifyTargets 的既有语义），D 节绑定会重新写入目标。
 */
export function resolveNotifyRoutes(
	rawTargets: string | null | undefined,
	rawSingle: string | null | undefined,
	rawLegacy: string | null | undefined,
	map: NotifyOpenIdMap,
	fallbackQQ = "3187192488",
): NotifyRouteKey[] {
	const targets = parseNotifyTargets(rawTargets, rawSingle, rawLegacy, fallbackQQ);
	const routes: NotifyRouteKey[] = [];
	const seen = new Set<string>();
	for (const target of targets) {
		const id = resolveNotifyOpenId(target, map);
		if (id === null) continue;
		const route = `${target.kind}:${id}`;
		if (seen.has(route)) continue;
		seen.add(route);
		routes.push(route as NotifyRouteKey);
	}
	return routes;
}

/**
 * 读 `bot.notify.targets` 的**已落盘**内容（不套 parseNotifyTargets 的缺省回落）。
 *
 * 为什么要单独一个函数：`parseNotifyTargets` 在键缺失时会回落到 `bot.owner.qq`
 * 再回落到缺省 3187192488，那是「没配置时也要能通知」的老语义。指令绑定（D 节）
 * 判断「是否首次绑定 / 已登记了哪些」必须看**真实写入过的东西**，否则默认号会被
 * 当成已经登记，首次 `/绑定` 会被误判为「已有主人」。
 *
 * 返回 `null` = 键缺失/空串/非法 JSON/非数组（视为还没写过）；数组（含 `[]`）原样。
 *
 * 用户 2026-12-04 定案：**群不作为通知目标** —— QQ 官方机器人未取得「群主动消息」
 * 权限前，群主动推送一律 40034105（实测）。所以这里读入时就把 `kind === "group"`
 * 的条目丢掉（自愈式：旧配置里残留的群条目不再生效）。群聊对话本身不受影响。
 */
export function parseStoredNotifyTargets(raw: string | null | undefined): NotifyTarget[] | null {
	if (raw === null || raw === undefined) return null;
	const text = String(raw).trim();
	if (text === "") return null;
	let parsed: unknown;
	try {
		parsed = JSON.parse(text);
	} catch {
		return null;
	}
	if (!Array.isArray(parsed)) return null;
	const out: NotifyTarget[] = [];
	for (const item of parsed) {
		if (!item || typeof item !== "object" || Array.isArray(item)) continue;
		const rec = item as { kind?: unknown; id?: unknown; remark?: unknown };
		const kind = rec.kind;
		const id = typeof rec.id === "string" ? rec.id.trim() : "";
		// 群不进通知目标（2026-12-04 定案：群主动消息 QQ 平台层面不可行，40034105）。
		if (kind !== "private") continue;
		if (id === "") continue;
		const target: NotifyTarget = { kind, id };
		if (typeof rec.remark === "string" && rec.remark.trim() !== "") target.remark = rec.remark.trim();
		out.push(target);
	}
	return out;
}

/** 单个目标解析：openid 直用，QQ 号查映射（映射也要 trim，空串视为没有）。
 *
 * 这里不按 kind 分支：群已在读入侧过滤掉（2026-12-04 定案，群不参与推送），
 * 剩下的都是私聊目标。 */
export function resolveNotifyOpenId(target: NotifyTarget, map: NotifyOpenIdMap): string | null {
	const id = String(target.id ?? "").trim();
	if (id === "") return null;
	if (!/^\d+$/.test(id)) return id; // openid 可能含字母/下划线；长度不猜，交给官方接口
	const openId = String(map[id] ?? "").trim();
	return openId === "" ? null : openId;
}

/** 入站帧 → 通知路由字符串（私聊用 userId=openid，缺省退回 targetId；群用 targetId）。 */
export function frameRoute(
	messageType: "private" | "group" | string | undefined,
	targetId: string | undefined,
	userId: string | undefined,
): NotifyRouteKey {
	const kind = messageType === "group" ? "group" : "private";
	const id = kind === "group" ? String(targetId ?? "") : String(userId || targetId || "");
	return `${kind}:${id}`;
}

/** JSON 数组 persist（与 bot.notify.targets 既有格式一致，remark 保留）。
 *
 * 用户 2026-12-04 定案：**只落私聊**。群主动推送在 QQ 平台层面不可行（40034105），
 * 落库时把群条目一并丢掉 —— 顺带把旧配置里的群残留自愈掉（下次写库即生效）。
 */
export function renderNotifyTargets(targets: readonly NotifyTarget[]): string {
	return JSON.stringify(
		targets
			.filter((t) => t.kind === "private")
			.map((t) => {
				const out: NotifyTarget = { kind: "private", id: String(t.id ?? "").trim() };
				if (typeof t.remark === "string" && t.remark.trim() !== "") out.remark = t.remark.trim();
				return out;
			}),
	);
}
