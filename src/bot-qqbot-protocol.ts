/**
 * QQ 官方机器人（QQ 开放平台）协议纯函数 —— 无 I/O，便于单测。
 *
 * 背景（用户 m11099/m11110 定案，2026-12-01）：SnowLuma（OneBot v11）彻底移除，
 * bot-channel 行只保留 QQ 官方机器人一种通道。官方平台限制（平台行为，不在代码
 * 里补偿）：群聊只有 @机器人 的消息才会送达（GROUP_AT_MESSAGE_CREATE），私聊
 * （C2C）全部送达 —— 群场景的唤醒词机制天然失效。
 *
 * 协议事实来源（逐条核对过官方文档，注释记录出处，避免凭记忆写错）：
 * - 事件订阅 Intents：<https://bot.qq.com/wiki/develop/api-v2/dev-prepare/interface-framework/event-emit.html>
 *   `GROUP_AND_C2C_EVENT (1 << 25)` 同时覆盖 `C2C_MESSAGE_CREATE` 与
 *   `GROUP_AT_MESSAGE_CREATE`（`INTERACTION` 才是 1<<26）。任务文档原稿把
 *   群@写成 1<<26 是记错了，这里以官方文档为准。
 * - 网关鉴权：同页「登录鉴权获得 Session」——Identify 是 `op: 2`，`shard` 是
 *   `[0, 1]` 两元数组，`token` 形如 `QQBot {AccessToken}`（先用 AppID +
 *   ClientSecret 调 `getAppAccessToken` 换 access_token，TTL 7200s）。
 * - 下行消息发包结构：`{id, op, d, s, t}`；`s` 是心跳要回带的序号，`t` 是事件名。
 */
import type { AsOneBotFrame, BotTarget } from "./bot-channel-service.js";

/** 官方机器人网关地址（频道/群机器人的 sgroup 网关）。 */
export const QQBOT_GATEWAY_URL = "wss://api.sgroup.qq.com/websocket";
/** 获取 access_token 的地址（AppID + ClientSecret → access_token，TTL 7200s）。 */
export const QQBOT_ACCESS_TOKEN_URL = "https://bots.qq.com/app/getAppAccessToken";
/** 发送消息的 HTTP API 根（官方 2026-08-10 统一为 api.bot.qq.com）。 */
export const QQBOT_API_BASE = "https://api.bot.qq.com";
/** READY 未给心跳间隔时的缺省值 41s（官方示例 45s；41s 是 botpy 缺省）。 */
export const QQBOT_DEFAULT_HEARTBEAT_MS = 41_000;

/**
 * 事件订阅 intents（官方文档：GROUP_AND_C2C_EVENT 1<<25 覆盖两类消息事件；
 * INTERACTION 1<<26 覆盖按钮交互 INTERACTION_CREATE）。
 */
export const QQBOT_INTENTS = {
  /** 用户单聊发消息给机器人（官方文档 GROUP_AND_C2C_EVENT 位）。 */
  C2C_MESSAGE_CREATE: 1 << 25,
  /** 用户在群里 @机器人（与单聊同属 GROUP_AND_C2C_EVENT，官方文档同一位）。 */
  GROUP_AT_MESSAGE_CREATE: 1 << 25,
  /** 按钮/内联键盘交互（官方 INTERACTION 位，用户 2026-12-01 定案接入）。 */
  INTERACTION_CREATE: 1 << 26,
} as const;

/** 本行订阅的 intents（消息事件 + 按钮交互）。 */
export const QQBOT_SUBSCRIBE_INTENTS =
  QQBOT_INTENTS.C2C_MESSAGE_CREATE |
  QQBOT_INTENTS.GROUP_AT_MESSAGE_CREATE |
  QQBOT_INTENTS.INTERACTION_CREATE;

/** Identify 帧（op=2）：网关鉴权。 */
export interface QqbotIdentifyFrame {
  op: 2;
  d: {
    token: string;
    intents: number;
    shard: [number, number];
    properties: Record<string, string>;
  };
}

/** 心跳帧（op=1）：d = 最近一次下行 s（未收到过为 null）。 */
export interface QqbotHeartbeatFrame {
  op: 1;
  d: number | null;
}

/**
 * 组 Identify 帧：`token` = `QQBot {accessToken}`（官方文档要求先换 access_token，
 * 不是直接拼 appId:secret —— 后者会被网关 invalid session 拒绝）。
 */
export function buildIdentify(
  accessToken: string,
  intents: number = QQBOT_SUBSCRIBE_INTENTS,
): QqbotIdentifyFrame {
  return {
    op: 2,
    d: {
      token: `QQBot ${accessToken}`,
      intents,
      shard: [0, 1],
      properties: { $os: "linux", $browser: "as-one", $device: "as-one" },
    },
  };
}

/** 组心跳帧（首帧 seq 为空时 d 传 null，官方文档明示）。 */
export function buildHeartbeat(seq: number | null): QqbotHeartbeatFrame {
  return { op: 1, d: seq };
}

/** 取 payload.d.author 里的 openid（按给定优先字段顺序，逐级兜底）。 */
function authorOpenId(author: unknown, order: readonly string[]): string {
  if (!author || typeof author !== "object") return "";
  const a = author as Record<string, unknown>;
  for (const key of order) {
    const v = a[key];
    if (typeof v === "string" && v !== "") return v;
  }
  return "";
}

// ---------------------------------------------------------------------------
// 表情标签文本化（task-56，用户 m17560）：QQ 官方平台把表情/贴纸渲染成
// `<faceType=N,faceId="X",ext="b64">` 标签原样塞进 content，模型看不懂。
// 规则参照成熟实现 @zaofan/dsh-qqbot@1.13.45 dist/features/face-tags.js。
// ---------------------------------------------------------------------------

/**
 * 经典系统表情 faceId → 中文名（0=微笑…，常见 0~161；覆盖不全的按 ext.text）。
 * 照抄参考实现 @zaofan/dsh-qqbot@1.13.45 的 QQ_FACE_NAMES 表。
 */
export const QQ_FACE_NAMES: Record<string, string> = {
  "0": "微笑", "1": "撇嘴", "2": "色", "3": "发呆", "4": "得意", "5": "流泪",
  "6": "害羞", "7": "闭嘴", "8": "睡", "9": "大哭", "10": "尴尬", "11": "发怒",
  "12": "调皮", "13": "呲牙", "14": "惊讶", "15": "难过", "16": "酷", "17": "冷汗",
  "18": "抓狂", "19": "吐", "20": "偷笑", "21": "可爱", "22": "白眼", "23": "傲慢",
  "24": "饥饿", "25": "困", "26": "惊恐", "27": "流汗", "28": "憨笑", "29": "悠闲",
  "30": "奋斗", "31": "咒骂", "32": "疑问", "33": "嘘", "34": "晕", "35": "狂躁",
  "36": "衰", "37": "骷髅", "38": "敲打", "39": "再见", "40": "擦汗", "41": "抠鼻",
  "42": "鼓掌", "43": "糗大了", "44": "坏笑", "45": "左哼哼", "46": "右哼哼", "47": "哈欠",
  "48": "鄙视", "49": "委屈", "50": "快哭了", "51": "阴险", "52": "亲亲", "53": "吓",
  "54": "可怜", "55": "菜刀", "56": "西瓜", "57": "啤酒", "58": "篮球", "59": "乒乓",
  "60": "咖啡", "61": "饭", "62": "猪头", "63": "玫瑰", "64": "凋谢", "65": "示爱",
  "66": "爱心", "67": "心碎", "68": "蛋糕", "69": "闪电", "70": "炸弹", "71": "刀",
  "72": "足球", "73": "便便", "74": "月亮", "75": "太阳", "76": "礼物", "77": "拥抱",
  "78": "强", "79": "弱", "80": "握手", "81": "胜利", "82": "抱拳", "83": "勾引",
  "84": "拳头", "85": "差劲", "86": "爱你", "87": "NO", "88": "OK", "89": "爱情",
  "90": "飞吻", "91": "跳跳", "92": "发抖", "93": "怄火", "94": "转圈", "95": "磕头",
  "96": "回头", "97": "跳绳", "98": "挥手", "99": "激动", "100": "街舞", "101": "献吻",
  "102": "左太极", "103": "右太极", "104": "双喜", "105": "鞭炮", "106": "灯笼", "107": "发财",
  "108": "K歌", "109": "购物", "110": "邮件", "111": "帅", "112": "喝彩", "113": "祈祷",
  "114": "爆筋", "115": "棒棒糖", "116": "喝奶", "117": "下面", "118": "香蕉", "119": "飞机",
  "120": "开车", "121": "左车头", "122": "车厢", "123": "右车头", "124": "多云", "125": "下雨",
  "126": "钞票", "127": "熊猫", "128": "灯泡", "129": "风车", "130": "闹钟", "131": "打伞",
  "132": "彩球", "133": "钻戒", "134": "沙发", "135": "纸巾", "136": "药", "137": "手枪",
  "138": "茶", "139": "眨眼", "140": "泪奔", "141": "无奈", "142": "托腮", "143": "卖萌",
  "144": "斜眼笑", "145": "doge", "146": "惊喜", "147": "骚扰", "148": "小纠结", "149": "赞",
  "150": "无语", "151": "献花", "152": "撇嘴2", "153": "暗送秋波", "154": "挑眉", "155": "委屈2",
  "156": "吓哭", "157": "财神", "158": "右太极", "159": "歌唱", "160": "水", "161": "猪头2",
};

/** 新格式标签内部属性（宽松解析：canonical 时 faceType 在最前裸值，乱序时带引号）。 */
function faceTagAttrs(inner: string): { faceType: string; faceId: string; ext: string } {
  const pick = (re: RegExp): string => {
    const m = inner.match(re);
    return m ? m[1] : "";
  };
  // canonical（`<faceType=6,faceId="0",ext="">`）：捕获组紧跟在 faceType= 之后，
  // 组内已不含字面 faceType=，故先试「开头裸值」，再退「带引号的任意位置」。
  const faceType = /^(\d+)/.exec(inner)?.[1] ?? pick(/faceType="?(\d+)/);
  return {
    faceType,
    faceId: pick(/faceId="([^"]*)"/),
    ext: pick(/ext="([^"]*)"/),
  };
}

/**
 * 单个新格式标签 → 可读文本（照抄参考实现 decodeNewTag 的规则）：
 * 1) ext base64 JSON 的 text 非空 → `【表情: {text}】`（官方给的名字最准）；
 * 2) faceType=6（图片贴纸/收藏表情）→ `【图片表情】` —— **绝不能**拿 faceId="0"
 *    去查经典表（那会一律错成「微笑」；用户 m17560 的截图正是这种贴纸）；
 * 3) 其余按 faceId 查经典表；查不到 → `【表情: id{n}】`；连 faceId 都没有 → `【表情】`。
 */
function decodeFaceTag(faceType: string, faceId: string, ext: string): string {
  if (ext !== "") {
    try {
      const decoded = Buffer.from(ext, "base64").toString("utf-8");
      const parsed = JSON.parse(decoded) as { text?: unknown };
      const t = typeof parsed?.text === "string" ? parsed.text.trim() : "";
      if (t !== "") return `【表情: ${t}】`;
    } catch {
      /* ext 不可解 → 走兜底 */
    }
  }
  if (faceType === "6") return "【图片表情】";
  const name = QQ_FACE_NAMES[faceId];
  if (name !== undefined) return `【表情: ${name}】`;
  return faceId !== "" ? `【表情: id${faceId}】` : "【表情】";
}

/** 新格式标签 `<faceType=...>`（内部属性顺序宽松）；老格式 `[<face,id=N/>]`。 */
const NEW_FACE_TAG_RE = /<faceType=([^>]*)>/g;
const OLD_FACE_TAG_RE = /\[<face,id=(\d+)\/>\]/g;

/** content 里是否含表情标签（取证日志触发条件；test 用非全局副本避免 lastIndex 状态）。 */
const FACE_TAG_TEST_RE = /<faceType=|\[<face,id=/;

export function containsFaceTag(text: string): boolean {
  return FACE_TAG_TEST_RE.test(text);
}

/**
 * 把消息 content 里的表情标签全部转成可读文本（纯函数，无 I/O）。
 * 规则与 @zaofan/dsh-qqbot@1.13.45 dist/features/face-tags.js 的 resolveFaceTags 一致：
 * 新格式（含 ext / 缺 ext / 属性顺序不同）+ 老格式 `[<face,id=N/>]`。
 */
export function resolveFaceTags(text: string): string {
  if (text === "") return text;
  return text
    .replace(NEW_FACE_TAG_RE, (_m, inner: string) => {
      const { faceType, faceId, ext } = faceTagAttrs(inner);
      return decodeFaceTag(faceType, faceId, ext);
    })
    .replace(OLD_FACE_TAG_RE, (_m, id: string) => {
      const name = QQ_FACE_NAMES[id];
      return name !== undefined ? `【表情: ${name}】` : "【表情】";
    });
}

// ---------------------------------------------------------------------------
// 引用消息解析（task-66，用户 2026-12-03 21:59 定案 B 方案）。
//
// 官方文档（https://bot.q.qq.com/wiki/develop/api-v2/autogen/event/c2c_message_create.html）：
// `d.msg_elements[]` 元素含 `msg_idx` / `message_type` / `content`，且可嵌套
// `msg_elements`；`message_type`：0=纯文本、3=ARK、101=并行、102=聊天记录、
// 103=**引用消息**。被引用正文在 `content`；`message_scene.ext` 是 URL 编码的
// `k=v&k=v` 串（含 msg_idx / ref_msg_idx / auth_token），**不含正文**，只用来
// 确认「这条消息确实是引用消息」。官方不给被引用消息的发送者与时间戳。
//
// 真实 payload 形状尚未经真机验证（拿不到生产流量），所以三种形态都兜：
//   (a) 103 条目的嵌套 msg_elements 里带正文（文档推荐形态）；
//   (b) 103 条目自身 content 就是正文；
//   (c) 顶层 msg_elements 直接是被引用正文（无 103 条目，但 message_scene.ext
//       带 ref_msg_idx —— 没有这个标记就绝不敢用，否则会把用户自己这条消息
//       当成引用内容）。
// 取不到一律返回空，绝不抛。
// ---------------------------------------------------------------------------

/** 官方 message_type：纯文本 / 引用消息。 */
const MSG_TYPE_TEXT = 0;
const MSG_TYPE_QUOTE = 103;

/** message_type 可能是数字也可能是字符串（官方两种都出现过），统一比对。 */
function msgTypeIs(raw: unknown, want: number): boolean {
  return raw === want || raw === String(want);
}

/** 元素数组里 text 段拼接：message_type=0（或字段缺省）且 content 是字符串。 */
function elementText(list: unknown): string {
  if (!Array.isArray(list)) return "";
  const parts: string[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const el = item as Record<string, unknown>;
    const content = typeof el.content === "string" ? el.content : "";
    if (content === "") continue;
    if (el.message_type !== undefined && !msgTypeIs(el.message_type, MSG_TYPE_TEXT)) continue;
    parts.push(content);
  }
  return parts.join("");
}

/** 取节点下的 msg_elements（非数组按空处理）。 */
function elementsOf(node: Record<string, unknown>): unknown[] {
  return Array.isArray(node.msg_elements) ? node.msg_elements : [];
}

/** message_scene.ext 里是否带 ref_msg_idx（= 这条消息引用了别人）。 */
function hasRefMsgIdx(scene: unknown): boolean {
  if (!scene || typeof scene !== "object") return false;
  const ext = (scene as Record<string, unknown>).ext;
  if (typeof ext !== "string" || ext === "") return false;
  let decoded = ext;
  try {
    decoded = decodeURIComponent(ext);
  } catch {
    // 编码坏掉就按原串搜，不影响判断。
  }
  return /(?:^|&)ref_msg_idx=[^&]+/.test(decoded);
}

/**
 * `message_scene.ext` 里本插件关心的键（task-102 G 项，用户 m25000 定案）。
 *
 * 官方语义（lead 已核对，勿凭记忆改）：
 * - 用户在自定义菜单里切换 `switch` 类型菜单项后，QQ 会**发一条消息**给机器人，
 *   其 `message_scene.ext` 里带 `<switch_id>=1`；
 * - 关闭该 switch 时**不携带**这个键（即「缺失 = 关闭」）。
 *
 * ext 本身是 URL 编码的 `k=v&k=v` 串，**同时也带平台自己的键**（`msg_idx` /
 * `ref_msg_idx` / `auth_token` 等），所以不能把所有 `=1` 都当开关 —— 必须限定在
 * 本插件登记的 switch_id 白名单里，否则 `msg_idx=1` 会被误判成开关事件。
 */
export const QQBOT_MENU_SWITCH_IDS = ["notify"] as const;

export interface ParsedSceneExt {
  /**
   * `notify=1` 是否出现。
   * **注意语义**：官方只会在「开启」时带该键，因此 `false` 既可能是「本次是关闭动作」
   * 也可能是「这条消息根本不是菜单 switch 触发的」——调用方要结合 `isSwitchEvent`
   * 区分（后者不能当成用户关了通知）。
   */
  notify: boolean;
  /** ext 里命中的 switch_id 白名单项（`=1` 才算；`msg_idx` 之类平台键不收）。 */
  switches: string[];
  /** 是否像「菜单 switch 触发的消息」：ext 里出现本插件认识的 switch 键。 */
  isSwitchEvent: boolean;
}

/** URL 解码一次；编码坏掉就按原串（绝不抛）。 */
function safeDecode(text: string): string {
  try {
    return decodeURIComponent(text);
  } catch {
    return text;
  }
}

/** 解码 message_scene.ext（URL 编码坏掉时按原串解析，绝不抛）。 */
function decodeSceneExt(scene: unknown): string {
  if (!scene || typeof scene !== "object") return "";
  const ext = (scene as Record<string, unknown>).ext;
  if (typeof ext !== "string" || ext === "") return "";
  return safeDecode(ext);
}

/**
 * `message_scene.ext` 的键值对片段（两种形态都认）。
 *
 * 官方 MessageReference 的说明写的是「从消息事件的 MessageScene 的 ext **数组**，
 * msg_idx 字段中获取」，即 ext 官方形态是**数组**（`["msg_idx=REFIDX_xxx==", ...]`）；
 * 本插件早期只见过 URL 编码的 `k=v&k=v` **字符串**形态（`parseSceneExt` 只认字符串，
 * 见其上方注释），所以两种都解析，取值时按需 URL 解码。
 */
function sceneExtPairs(scene: unknown): string[] {
  if (!scene || typeof scene !== "object") return [];
  const ext = (scene as Record<string, unknown>).ext;
  if (Array.isArray(ext)) return ext.filter((it): it is string => typeof it === "string");
  if (typeof ext !== "string" || ext === "") return [];
  return safeDecode(ext).split("&");
}

/** 解析 `message_scene.ext` 成开关投影（纯函数，无 I/O，不抛）。 */
export function parseSceneExt(scene: unknown): ParsedSceneExt {
  const decoded = decodeSceneExt(scene);
  if (decoded === "") return { notify: false, switches: [], isSwitchEvent: false };
  const on = new Set<string>();
  for (const pair of decoded.split("&")) {
    const eq = pair.indexOf("=");
    if (eq <= 0) continue;
    const key = pair.slice(0, eq).trim();
    const value = pair.slice(eq + 1).trim();
    // 官方用 `=1` 表示「开」；其他值（含空）一律不当作开启。
    if (value !== "1" || key === "") continue;
    on.add(key);
  }
  const switches = QQBOT_MENU_SWITCH_IDS.filter((id) => on.has(id));
  return {
    notify: switches.includes("notify"),
    switches,
    // 只要出现本插件认识的 switch 键，就算菜单开关事件
    // （将来加别的 switch_id 时在 QQBOT_MENU_SWITCH_IDS 里登记即可）。
    isSwitchEvent: switches.length > 0,
  };
}

/**
 * 取入站消息的 `msg_idx`（官方出站引用块 `message_reference.message_id` 的取值）。
 *
 * 官方 MessageReference 的说明原文：「被引用消息 ID，例如 REFIDX_xxxxxx；
 * 非机器人发的消息，从消息事件的 MessageScene 的 ext **数组**，msg_idx 字段中获取；
 * 机器人自己发的消息，从发消息请求响应 ext_info.ref_idx 获取」。
 *
 * 本插件只消费**用户发来**的消息，所以取入站 ext 的 msg_idx；
 * 取不到（ext 缺失/形态不认识）→ 返回 undefined，调用方降级（不带引用块）。
 */
export function parseMessageIdx(scene: unknown): string | undefined {
  for (const pair of sceneExtPairs(scene)) {
    const text = safeDecode(pair).trim();
    const eq = text.indexOf("=");
    if (eq <= 0) continue;
    if (text.slice(0, eq).trim() !== "msg_idx") continue;
    const value = text.slice(eq + 1).trim();
    if (value !== "") return value;
  }
  return undefined;
}

/** 引用消息解析结果：quoted=false 表示这条消息没引用别人。 */
export interface ParsedQuote {
  /** 是否是一条引用消息（103 条目，或 message_scene.ext 带 ref_msg_idx）。 */
  quoted: boolean;
  /** 被引用消息的纯文本；引用了但读不到正文时为空串。 */
  text: string;
  /** 被引用消息的发送者 openid（官方通常不给，取不到为空串，不编）。 */
  userId: string;
}

/**
 * 解析入站消息的引用部分（纯函数，无 I/O，不抛）。
 *
 * 注意 `quotedText` 在 AsOneBotFrame 上的语义（task-66 起）：**字段出现**即表示
 * 「这条消息引用了别人」，值为空串表示「引用了但没读到正文」——下游据此把
 * 「QQ 没下发引用内容」和「根本没引用」区分开，回执才能自证。
 */
export function parseQuoted(d: unknown): ParsedQuote {
  const none: ParsedQuote = { quoted: false, text: "", userId: "" };
  if (!d || typeof d !== "object") return none;
  const node = d as Record<string, unknown>;
  const top = elementsOf(node);
  const quoteEl = top.find((it) => {
    if (!it || typeof it !== "object") return false;
    return msgTypeIs((it as Record<string, unknown>).message_type, MSG_TYPE_QUOTE);
  }) as Record<string, unknown> | undefined;
  if (quoteEl) {
    // 形态 (a)：嵌套 msg_elements 里的正文；形态 (b)：103 条目自身 content。
    const nested = elementText(elementsOf(quoteEl)).trim();
    const own = typeof quoteEl.content === "string" ? quoteEl.content.trim() : "";
    const text = nested !== "" ? nested : own;
    let userId = "";
    const author = quoteEl.author;
    if (author && typeof author === "object") {
      const a = author as Record<string, unknown>;
      for (const key of ["user_openid", "member_openid", "id"]) {
        const v = a[key];
        if (typeof v === "string" && v !== "") {
          userId = v;
          break;
        }
      }
    }
    if (userId === "" && typeof quoteEl.user_id === "string") userId = quoteEl.user_id;
    return { quoted: true, text, userId };
  }
  // 形态 (c)：顶层 msg_elements 直接就是被引用正文 —— 仅当 message_scene.ext
  // 确认这是引用消息时才用（防误把用户本条消息当引用）。
  if (hasRefMsgIdx(node.message_scene)) {
    return { quoted: true, text: elementText(top).trim(), userId: "" };
  }
  return none;
}

/** 被引用消息的纯文本（引用了但读不到 → 空串）。 */
export function parseQuotedText(d: unknown): string {
  return parseQuoted(d).text;
}

/** 被引用消息的发送者（官方通常拿不到 → 空串）。 */
export function parseQuotedUserId(d: unknown): string {
  return parseQuoted(d).userId;
}

/**
 * 把官方网关下行 payload 映射为下游统一帧 `AsOneBotFrame`；非消息事件返回 null。
 *
 * 覆盖：
 * - `C2C_MESSAGE_CREATE` → private 帧，targetId/userId = 用户 openid；
 * - `GROUP_AT_MESSAGE_CREATE` → group 帧，targetId = 群 openid、userId = 群成员 openid、atBot=true；
 * - 其余（READY / RESUMED / GUILD_* / INTERACTION_CREATE / 心跳回执等）→ null。
 *
 * 官方不给昵称/群名，只有 openid；`content` 已由平台处理（群@消息的 @前缀已剥）。
 * content 里的表情标签先经 `resolveFaceTags` 文本化（task-56）：segments 与 text
 * 都是清洗后的文本，模型才能看懂「【表情: 胖三斤】」而不是裸标签。
 */
export interface GatewayLogSink {
  info?: (s: string) => void;
  warn?: (s: string) => void;
}

export interface ParseGatewayOptions {
  /**
   * 脱敏取证日志（task-56）：content 含表情标签时打一条，只含事件类型、
   * content 前 120 字、附件条目数与 contentType/filename —— **绝不打 url 的
   * query/rkey，不打 openid**。用于确认贴纸消息是否带腾讯 CDN 附件。
   */
  logger?: GatewayLogSink;
}

export function parseGatewayEvent(payload: unknown, opts?: ParseGatewayOptions): AsOneBotFrame | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.op !== 0 || typeof p.t !== "string") return null;
  const d = p.d !== null && typeof p.d === "object" ? (p.d as Record<string, unknown>) : null;
  if (!d) return null;
  const rawContent = typeof d.content === "string" ? d.content : "";
  const content = resolveFaceTags(rawContent);
  // 取证（task-56）：含表情标签就打脱敏诊断（附件空/非空两种情况都打）。
  if (rawContent !== "" && containsFaceTag(rawContent) && opts?.logger) {
    const attachments = parseAttachments(d.attachments);
    const detail =
      attachments.length === 0
        ? "无附件"
        : attachments
            .map((a) => `${a.contentType ?? "?"}${a.filename ? `(${a.filename})` : ""}`)
            .join(" ");
    opts.logger.info?.(
      `[as-one] QQ 官方机器人表情标签取证：事件=${p.t} content="${rawContent.slice(0, 120)}" 附件=${attachments.length}（${detail}）`,
    );
  }
  const segments: unknown[] = [{ type: "text", data: { text: content } }];
  // 能力拓展（用户 2026-12-01 定案）：附件只透传元数据（URL/MIME/文件名），不下载。
  const attachments = parseAttachments(d.attachments);
  const messageId = typeof d.id === "string" && d.id !== "" ? d.id : undefined;
  // 引用消息（task-66，用户 2026-12-03 21:59 定案）：官方通道此前完全不读
  // msg_elements，quotedText 恒空 —— /总结 只能总结绑定会话。这里解析出来，
  // **字段出现即表示引用了别人**（空串 = 引用了但没读到正文，回执据此自证）。
  const quote = parseQuoted(d);
  // 自定义菜单 switch 回传（task-102 G 项；2026-12-05 修「关不掉」缺陷）。
  //
  // 官方文档（PUT /v2/menu 的 Switch 表）原文：**用户切换开关状态后会发送一条消息**，
  // 打开时 ext 带 `<switch_id>=1`，**关闭后不会携带这个标识**。
  // 也就是说：开和关**都会发消息**，区别只在 ext 里有没有那个键。
  //
  // 原实现把 `isSwitchEvent` 定义为「ext 里出现 notify=1」，于是关闭动作被当成
  // 普通消息丢掉（`handleMenuSwitch` 首行 `frame.switches === undefined` 直接 return），
  // 表现就是「能开不能关、点了没回执」。注释写着「调用方要结合 isSwitchEvent 区分」，
  // 但实现做不到 —— 这是注释与实现自相矛盾。
  //
  // 关闭事件的识别依据（按可靠性排序）：
  //   ① ext 里出现本插件登记的 switch 键 → 一定是开关动作（开）；
  //   ② **正文为空 + 无附件 + 单聊** → 只能是开关动作（关）。
  //      依据：QQ 客户端不允许发送空消息；纯图片/表情消息一定带 attachments 或
  //      content 里的 face 标签，所以这两个条件一起把「真空正文」圈定得很窄。
  const scene = parseSceneExt(d.message_scene);
  const emptyBodySwitchOff =
    p.t === "C2C_MESSAGE_CREATE" &&
    content === "" &&
    attachments.length === 0 &&
    scene.switches.length === 0;
  const isSwitchEvent = scene.isSwitchEvent || emptyBodySwitchOff;
  const extras = {
    ...(attachments.length > 0 ? { attachments } : {}),
    ...(messageId !== undefined ? { messageId } : {}),
    ...(quote.quoted ? { quotedText: quote.text } : {}),
    ...(quote.userId !== "" ? { quotedUserId: quote.userId } : {}),
    // 开关事件才带这两项，避免给所有帧塞无意义字段。
    ...(isSwitchEvent ? { switches: scene.switches, notify: scene.notify } : {}),
  };

  if (p.t === "C2C_MESSAGE_CREATE") {
    // 单聊：author.user_openid 是标准字段；兼容 author.id 兜底。
    const openId = authorOpenId(d.author, ["user_openid", "id"]);
    if (openId === "") return null;
    return {
      messageType: "private",
      targetId: openId,
      userId: openId,
      text: content,
      segments,
      atBot: false,
      raw: payload,
      ...extras,
    };
  }

  if (p.t === "GROUP_AT_MESSAGE_CREATE") {
    // 群@：group_openid 是群标识，author.member_openid 是发言人；兜底 id/user_openid。
    const groupId = typeof d.group_openid === "string" ? d.group_openid : "";
    const memberId = authorOpenId(d.author, ["member_openid", "id", "user_openid"]);
    if (groupId === "" || memberId === "") return null;
    return {
      messageType: "group",
      targetId: groupId,
      userId: memberId,
      text: content,
      segments,
      atBot: true,
      raw: payload,
      ...extras,
    };
  }

  return null;
}

/** 发送消息 URL：私聊走 /v2/users/{openid}/messages，群聊走 /v2/groups/{openid}/messages。 */
export function sendUrl(target: BotTarget): string {
  const kind = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${kind}/${encodeURIComponent(target.id)}/messages`;
}

/** 发送纯文本消息 body（msg_type=0 文本；先只做纯文本，与现状一致）。 */
export function sendBody(text: string): { msg_type: 0; content: string } {
	return { msg_type: 0, content: text };
}

/**
 * 被动回复的公共字段（用户 2026-12-02 批准 replyTo 机制；2026-12-17 扩展到富媒体）。
 *
 * QQ 官方 v2 所有消息类型（text=0 / markdown=2 / media=7 / card=8）的发送 body
 * 都支持顶层 `msg_id` + `msg_seq`：带这两个字段即「回复某条入站消息」，不占群主动消息
 * 额度（群主动无权限，40034105）。`msg_seq` 从 1 起，同一 msg_id 每次回复递增。
 * 次数/有效期由调用方的 resolveReply 控（60 分钟、≤5 次），这里只负责拼字段。
 */
export interface ReplyFields {
	msgId?: string;
	seq?: number;
}

/** 把被动回复字段合入任意发送 body：无 msgId 时原样返回（= 主动消息）。 */
export function withReplyFields<T extends Record<string, unknown>>(body: T, reply?: ReplyFields | null): T & { msg_id?: string; msg_seq?: number } {
	if (reply === null || reply === undefined || reply.msgId === undefined || reply.msgId === "") return body;
	return { ...body, msg_id: reply.msgId, msg_seq: reply.seq };
}

/**
 * 校验发送响应：官方成功帧无错误码（返回 {id,timestamp}）；错误帧带
 * `errcode/errmsg` 或 `code/message`。任一错误码非 0 → 抛带错误信息的 Error。
 */
export function parseSendResponse(resp: unknown): void {
  if (!resp || typeof resp !== "object") return;
  const r = resp as Record<string, unknown>;
  const errcode = r.errcode ?? r.err_code;
  if (typeof errcode === "number" && errcode !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.errmsg ?? r.err_message ?? errcode)}`);
  }
  const code = r.code;
  if (typeof code === "number" && code !== 0) {
    throw new Error(`QQ 官方机器人发送失败：${String(r.message ?? code)}`);
  }
}

/** getAppAccessToken 响应规范化：{access_token, expires_in}；失败抛错。 */
export function parseAccessTokenResponse(resp: unknown): { accessToken: string; expiresInSec: number } {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：access_token 响应为空");
  const r = resp as Record<string, unknown>;
  const token = typeof r.access_token === "string" ? r.access_token : "";
  if (token === "") {
    const detail = r.message ?? r.msg ?? r.code ?? "unknown";
    throw new Error(`QQ 官方机器人：access_token 获取失败（${String(detail)}）`);
  }
  const expires = Number(r.expires_in);
  return { accessToken: token, expiresInSec: Number.isFinite(expires) && expires > 0 ? expires : 7200 };
}

// ---------------------------------------------------------------------------
// 能力拓展（用户 2026-12-01 定案，docs/qqbot-capabilities-impl-task.md）
// 官方文档出处逐条注明；全部纯函数，便于单测。
// ---------------------------------------------------------------------------

/**
 * 群成员列表 URL。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_groups_group_openid_members.get.html>
 * `GET /v2/groups/{group_openid}/members?cursor=`，每次最多 30 条，`next_cursor` 空串=末页；
 * 命中无权限时上游回 errorCode 11253（白名单接口）—— 调用方降级为 null。
 */
export function groupMembersUrl(groupOpenId: string, cursor = ""): string {
  const q = cursor === "" ? "" : `?cursor=${encodeURIComponent(cursor)}`;
  return `${QQBOT_API_BASE}/v2/groups/${encodeURIComponent(groupOpenId)}/members${q}`;
}

/** 群成员（官方响应 members[] 的投影；官方只给 openid + 昵称）。 */
export interface QqbotGroupMember {
  id: string;
  name?: string;
  /** member / owner / admin（官方 member_role）。 */
  role?: string;
  /** 是否机器人。 */
  bot?: boolean;
}

/**
 * 群 group_openid 的自动登记与解析已迁到 `bot-group-cache.ts`
 * （用户 2026-12-01 定案 batch3 §A：改自动维护，删掉人工 JSON 映射）。
 * 本文件只留纯协议职责。
 */

/** 解析群成员列表响应：{members, next_cursor} → 成员数组 + 下一页游标。 */
export function parseGroupMembersResponse(resp: unknown): {
  members: QqbotGroupMember[];
  nextCursor: string;
} {
  if (!resp || typeof resp !== "object") return { members: [], nextCursor: "" };
  const r = resp as Record<string, unknown>;
  const list = Array.isArray(r.members) ? r.members : [];
  const members: QqbotGroupMember[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const m = item as Record<string, unknown>;
    const id = typeof m.member_openid === "string" ? m.member_openid : "";
    if (id === "") continue;
    members.push({
      id,
      ...(typeof m.username === "string" && m.username !== "" ? { name: m.username } : {}),
      ...(typeof m.member_role === "string" ? { role: m.member_role } : {}),
      ...(typeof m.bot === "boolean" ? { bot: m.bot } : {}),
    });
  }
  return { members, nextCursor: typeof r.next_cursor === "string" ? r.next_cursor : "" };
}

/** 富媒体文件类型（官方 file_type：1 图片 / 2 视频 / 3 语音 / 4 文件）。 */
export const QQBOT_FILE_TYPE = { image: 1, video: 2, voice: 3, file: 4 } as const;
export type QqbotMediaKind = keyof typeof QQBOT_FILE_TYPE;

/**
 * 富媒体上传 URL（单聊/群聊隔离，官方文档「单聊与群聊隔离」一节）。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/server-inter/message/rich-media.html>
 */
export function uploadMediaUrl(target: BotTarget): string {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/files`;
}

/** 上传 body：URL 上传（平台自动下载转存）。 */
export function uploadMediaByUrlBody(url: string, fileType: number): Record<string, unknown> {
  return { file_type: fileType, url };
}

/**
 * 上传 body：二进制直传（官方限制 5MB 以内，超过须走分片；`file_data` 为 base64）。
 * 出处：同上「三、注意事项 / 二进制上传」示例。
 */
export function uploadMediaByBinaryBody(
  fileName: string,
  fileType: number,
  base64: string,
): Record<string, unknown> {
  return { file_type: fileType, file_name: fileName, file_data: base64 };
}

/**
 * 二进制直传上限（官方 5MB）。
 *
 * 用户 2026-12-01 定案：**超过 5MB 的分片上传暂不做**——调用方如实报错，
 * 不静默截断。后续可选补法（官方四步）：
 * `upload_prepare` → 按 `block_size` 逐片 PUT 预签名 URL →
 * `upload_part_finish` → 带 `upload_id` 调 `/files` 合并拿 `file_info`。
 */
export const QQBOT_BINARY_UPLOAD_LIMIT = 5 * 1024 * 1024;

/** 解析上传响应：{file_info, ttl, ...}；缺 file_info → 抛错。 */
export function parseUploadResponse(resp: unknown): { fileInfo: string; ttlSec: number } {
  if (!resp || typeof resp !== "object") throw new Error("QQ 官方机器人：上传响应为空");
  const r = resp as Record<string, unknown>;
  const fileInfo = typeof r.file_info === "string" ? r.file_info : "";
  if (fileInfo === "") {
    const detail = r.message ?? r.msg ?? r.errcode ?? "unknown";
    throw new Error(`QQ 官方机器人：富媒体上传失败（${String(detail)}）`);
  }
  const ttl = Number(r.ttl);
  return { fileInfo, ttlSec: Number.isFinite(ttl) && ttl > 0 ? ttl : 0 };
}

/** 富媒体发送 body（msg_type=7 + media.file_info）。 */
export function sendMediaBody(
  fileInfo: string,
  reply?: ReplyFields | null,
): { msg_type: 7; media: { file_info: string }; msg_id?: string; msg_seq?: number } {
  return withReplyFields({ msg_type: 7, media: { file_info: fileInfo } }, reply);
}

/** Markdown 发送 body（msg_type=2 + markdown.content）。 */
export function sendMarkdownBody(
  content: string,
  reply?: ReplyFields | null,
): { msg_type: 2; markdown: { content: string }; msg_id?: string; msg_seq?: number } {
  return withReplyFields({ msg_type: 2, markdown: { content } }, reply);
}

/** 图文卡片发送 body（msg_type=8 + card）。 */
export function sendCardBody(card: {
  type?: string;
  title: string;
  content: string;
  image?: string;
  link?: string;
  subtitle?: string;
}, reply?: ReplyFields | null): { msg_type: 8; card: Record<string, unknown>; msg_id?: string; msg_seq?: number } {
  return withReplyFields({
    msg_type: 8,
    card: {
      type: card.type ?? "image_text",
      title: card.title,
      content: card.content,
      ...(card.image !== undefined ? { image: card.image } : {}),
      ...(card.link !== undefined ? { link: card.link } : {}),
      ...(card.subtitle !== undefined ? { subtitle: card.subtitle } : {}),
    },
  }, reply);
}

/** 内联键盘按钮（官方 action.type=2 指令按钮，点击直接回发 data）。 */
export interface QqbotButton {
  id: string;
  label: string;
  /** 点击后回发的指令文本（action.data）。 */
  data: string;
  /** 样式 0 灰 / 1 蓝（render_data.style）。 */
  style?: 0 | 1;
  /** 点击过后的文案（缺省用 label）。 */
  visitedLabel?: string;
  /** 不可用提示（官方必填，缺省给通用文案）。 */
  unsupportTips?: string;
  /**
   * 键盘行号（0 起）。官方键盘**最多 5 行、每行最多 5 个按钮**
   * （bot.q.qq.com/wiki/develop/api/openapi/message/message_keyboard.html）。
   *
   * 2026-12-04 用户 m27000 定案：`/list` 卡片要「每行 2 个按钮、正文第 N 条对应第 N 行」，
   * 所以按钮必须能分行。缺省 / 同号 = 同一行（旧行为：全部按钮挤在一行）。
   */
  row?: number;
  /**
   * `true` = 回调按钮（官方 `action.type=1`），点击后平台发 `INTERACTION_CREATE`。
   *
   * 2026-12-05 修协议 bug 新增。官方两种按钮的语义完全不同：
   * - `type=1` 回调按钮：点击 → 平台推 `INTERACTION_CREATE` 事件 → 插件 ACK 并执行。
   *   **这是唯一可靠的回调通路**，也是「提问/授权按钮」必须用的类型。
   * - `type=2` 指令按钮：点击 → 把 `data` 填进输入框（要 `enter=true` 才自动发送，
   *   且官方限定「仅单聊、版本 8983+」）。**不产生 INTERACTION_CREATE**。
   *
   * 缺省 `false`（保持 `type=2`），以免改变既有 `/列表` 卡片行为。
   */
  callback?: boolean;
  /**
   * 同组按钮 id（仅回调按钮有效）：同组任一按钮点击后其余变灰。
   * 官方 Button schema 的 `action.group_id`。
   */
  groupId?: string;
}

/**
 * 按钮 → 官方 keyboard 结构（keyboard.content.rows[].buttons[]）。
 *
 * **分行规则**：按 {@link QqbotButton.row} 分组，同号 = 同一行；没给 row = 第 0 行。
 * 分组顺序 = row 号首次出现的顺序（不是按号排序，避免调用方随手给 10/20 时行序错乱）。
 */
export function buildKeyboard(buttons: readonly QqbotButton[]): {
  content: { rows: Array<{ buttons: Array<Record<string, unknown>> }> };
} {
  const rows: Array<Array<Record<string, unknown>>> = [];
  const rowIndex = new Map<number, number>();
  for (const b of buttons) {
    const key = typeof b.row === "number" && Number.isFinite(b.row) ? Math.trunc(b.row) : 0;
    let at = rowIndex.get(key);
    if (at === undefined) {
      at = rows.length;
      rowIndex.set(key, at);
      rows.push([]);
    }
    // 按钮动作类型（2026-12-05 修协议 bug）：见 QqbotButton.callback 的注释。
    // 原实现硬编码 `type=2`，导致按钮只能「插入文本」而不能真正回调。
    const action: Record<string, unknown> = {
      type: b.callback === true ? 1 : 2,
      permission: { type: 2 },
      data: b.data,
      unsupport_tips: b.unsupportTips ?? "当前版本不支持该操作，请升级 QQ",
    };
    // `group_id` 仅对回调按钮有效：同组任一按钮点击后其余变灰（官方 Button schema）。
    if (b.callback === true && typeof b.groupId === "string" && b.groupId !== "") {
      action.group_id = b.groupId;
    }
    rows[at]!.push({
      id: b.id,
      render_data: {
        label: b.label,
        visited_label: b.visitedLabel ?? b.label,
        style: b.style ?? 0,
      },
      action,
    });
  }
  return { content: { rows: rows.map((buttonsInRow) => ({ buttons: buttonsInRow })) } };
}

/** 带按钮的文本消息 body（msg_type=0 + content + keyboard；也可挂 markdown）。 */
export function sendWithButtonsBody(
  text: string,
  buttons: readonly QqbotButton[],
  opts: { markdown?: boolean; reply?: ReplyFields | null } = {},
): Record<string, unknown> {
  const keyboard = buildKeyboard(buttons);
  if (opts.markdown === true) {
    return { ...sendMarkdownBody(text, opts.reply), keyboard };
  }
  return withReplyFields({ msg_type: 0, content: text, keyboard }, opts.reply);
}

/**
 * 交互事件 ACK 的 URL（2026-12-05 补，官方要求）。
 *
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/interactions_interaction_id.put.html>
 * `PUT /interactions/{interaction_id}`，**同一 id 只能回应一次**（50 QPS）。
 *
 * ⚠️ 为什么必须 ACK：收到 `INTERACTION_CREATE` 后不回这个接口，**QQ 客户端会一直
 * 转圈直到超时**。旧代码只订阅了事件却从不 ACK（因为按钮还是 `type=2` 不触发交互），
 * 一旦切到回调按钮（`type=1`），不 ACK 必现转圈。
 */
export function interactionAckUrl(interactionId: string): string {
  return `${QQBOT_API_BASE}/interactions/${encodeURIComponent(interactionId)}`;
}

/**
 * 交互 ACK 的 body。`code` 语义（官方枚举）：
 * - `0` 成功
 * - `1` 操作失败
 * - `2` 操作频繁
 * - `3` 重复操作
 * - `4` 没有权限
 * - `5` 仅管理员可操作
 */
export function interactionAckBody(
  code: 0 | 1 | 2 | 3 | 4 | 5 = 0,
): { code: number } {
  return { code };
}

/**
 * 撤回 URL。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_users_user_openid_messages_message_id.delete.html>
 * `DELETE /v2/{users|groups}/{openid}/messages/{message_id}?hidetip=false`，限发出后 2 分钟内。
 */
export function recallUrl(target: BotTarget, messageId: string, hideTip = false): string {
  const seg = target.kind === "group" ? "groups" : "users";
  return `${QQBOT_API_BASE}/v2/${seg}/${encodeURIComponent(target.id)}/messages/${encodeURIComponent(messageId)}?hidetip=${hideTip}`;
}

/**
 * 指令面板（task-71 B 项）：`/绑定`、`/总结` 等指令想在 QQ 客户端里被**看见并一键填入**
 * （用户 m19811 定案「让 QQ 指令面板显示 / 指令」），当年只能用官方「指令面板」接口。
 * 出处：<https://bot.q.qq.com/wiki/develop/api-v2/autogen/api/v2_panels.post.html>
 *
 * **2026-12-04 用户 m25000 定案：面板全部删除、改自定义菜单。** 本段只剩
 * 「把自己当年建的面板清理掉」这一条用途（`bot-menu.deleteManagedPanels`）：
 * 列 panel → 按 remark 前缀认领 → `DELETE /v2/panels/{id}`。创建/修改入口
 * （`panelCreateUrl` / `panelBody`）与内容派生（`buildCommandPanelItems`）
 * 已随 task-103 一并删除，**不要再加回来**。
 *
 * 保留的关键官方事实（删面板时仍要遵守）：
 * - `GET /v2/panels` **必须带 scope**（漏传 40030011「生效场景不合法”，连列表都拿不到）；
 * - scope 只接受 `c2c` / `group` / `channel` / `dm`；
 * - remark 最多 255 字符、不对用户展示，是我们认清「这是自己托管的那块」的唯一依据；
 * - 官方没有「按 remark 删」的接口，只能先列再按 id 删。
 *
 * 2026-12-04 lead 真实 API 实测：提交 `name:"/绑定"` 回读是 `"绑定"`——平台会吞掉
 * name 开头的 `/`（HTTP 200，正常行为）。不要试图塞两个斜杠补救，解析仍在
 * `parseBindingCommand` 侧按 `/` 前缀识别（2026-12-16 定案后 `#` 已不再识别）。
 */

/** 指令面板作用域（官方四种；本插件只清理常用的单聊/群聊）。 */
export const QQBOT_PANEL_SCOPES = ["c2c", "group"] as const;
export type QqbotPanelScope = (typeof QQBOT_PANEL_SCOPES)[number];

/**
 * remark 前缀（开发者侧标记，最多 255 字符、不对用户展示）：用来在
 * `GET /v2/panels` 列表里认出「这是我们托管的面板」，从而只删自己的那块。
 *
 * 顺带被菜单指纹复用（{@link menuRemark}）：两种托管物共用同一个命名空间前缀，
 * 认领逻辑按 `${前缀}${scope}:` / `${前缀}menu:` 区分。
 */
export const QQBOT_PANEL_REMARK_PREFIX = "as-one:commands:";

/**
 * 面板查询列表接口的返回。官方文档（2026-08-13 版）响应体只有
 * `records` / `next_cursor` / `is_end`，**没有 total**；这里 total 是本地对
 * records 长度的兜底（用于「最多 20 个面板」的前置判断），不冒充官方字段。
 */
export interface QqbotPanelListPage {
  /** 所有面板 id（保持接口顺序）。 */
  panelIds: string[];
  /** 本插件派生的总条数：官方无 total，缺省回落 records 条数。 */
  total: number;
  /** id + remark（判「本插件托管」用；remark 缺省即 undefined）。 */
  panels: Array<{ id: string; remark?: string }>;
}

/**
 * 显示宽度：CJK/全角算 2，ASCII/半角算 1（East Asian Width 的 W/F 近似）。
 * 覆盖常见汉字、假名/韩文、全角 ASCII、CJK 兼容表意文字与全角标点；组合标记、emoji
 * 等归 1 宽（平台实测只验证了汉字/ASCII，未验证 emoji，宁可按窄算也不切碎码点）。
 * 2026-12-04：曾按 code point 数，15 汉字 desc 被误判为 15<30 放行，实际宽 30 已触边界，
 * 16 汉字宽 32 → 40030013。
 */
const PANEL_FULLWIDTH_RE =
  /[\u1100-\u115F\u2E80-\uA4CF\uAC00-\uD7A3\uF900-\uFAFF\uFE10-\uFE19\uFE30-\uFE6F\uFF00-\uFF60\uFFE0-\uFFE6]/u;

/** 单个码点的显示宽度（不拆代理对，emoji 整体按 1 宽计）。 */
function panelCharWidth(char: string): number {
  return PANEL_FULLWIDTH_RE.test(char) ? 2 : 1;
}

/** 按显示宽度截断，累加到下一个码点会超上限就停，绝不劈开半个字符。 */
export function clipPanelText(text: string, max: number): string {
  const chars = Array.from(String(text ?? "").trim().replace(/\s+/g, " "));
  const out: string[] = [];
  let width = 0;
  for (const char of chars) {
    const w = panelCharWidth(char);
    if (width + w > max) break;
    out.push(char);
    width += w;
  }
  return out.join("");
}

/** 测试用：与截断规则同源的显示宽度计算，避免测试里再写一份正则走样。 */
export function panelTextWidth(text: string): number {
  return Array.from(String(text ?? "")).reduce((sum, c) => sum + panelCharWidth(c), 0);
}

/**
 * `GET /v2/panels` 的 URL。官方要求 scope 必传（task-84：漏传会 40030011
 * 「生效场景不合法」，连列表都拿不到，更不会去删除面板），本地再按 remark 筛一遍。
 */
export function panelListUrl(scope: QqbotPanelScope): string {
  return `${QQBOT_API_BASE}/v2/panels?scope=${scope}`;
}

/** `DELETE /v2/panels/{panel_id}` 的 URL（创建/修改入口已随用户 m25000 定案删除）。 */
export function panelUrl(panelId: string): string {
  return `${QQBOT_API_BASE}/v2/panels/${encodeURIComponent(panelId)}`;
}

/** 官方 err_code/errcode（未置于 2xx 时也可能带，统一取）。 */
export function panelErrorOf(resp: unknown): { code: number; message: string } | null {
  if (!resp || typeof resp !== "object") return null;
  const r = resp as Record<string, unknown>;
  const code = typeof r.err_code === "number" ? r.err_code : typeof r.errcode === "number" ? r.errcode : undefined;
  if (code === undefined) return null;
  return { code, message: typeof r.err_message === "string" ? r.err_message : typeof r.message === "string" ? r.message : "" };
}

/** 从列表面板里挑出「本插件托管、且属于 scope」的那块。 */
export function pickManagedPanel(
  panels: ReadonlyArray<{ id: string; remark?: string }>,
  scope: QqbotPanelScope,
): { id: string; remark: string } | null {
  const prefix = `${QQBOT_PANEL_REMARK_PREFIX}${scope}:`;
  const hit = panels.find((p) => typeof p.remark === "string" && p.remark.startsWith(prefix));
  return hit ? { id: hit.id, remark: hit.remark ?? "" } : null;
}

/**
 * `GET /v2/panels` 的返回规范化：只取 id + remark（本插件判「托管面板」只需这两个）。
 * 官方返回 `{records?: [{panel_id, remark?, panel?: {remark?}}], next_cursor?, is_end?}`；
 * remark 实际嵌在 records[].panel.remark（列表响应示例同形），同时兼容平铺 remark。
 * 缺 records 当空列表，单个元素缺 panel_id 的丢弃（不猜 id）。
 */
export function parsePanelList(resp: unknown): QqbotPanelListPage {
  if (!resp || typeof resp !== "object") return { panelIds: [], total: 0, panels: [] };
  const r = resp as Record<string, unknown>;
  const list = Array.isArray(r.records) ? r.records : [];
  const panelIds: string[] = [];
  const panels: Array<{ id: string; remark?: string }> = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const o = item as Record<string, unknown>;
    const id = typeof o.panel_id === "string" ? o.panel_id : "";
    if (id === "") continue;
    panelIds.push(id);
    const embedded = o.panel !== null && typeof o.panel === "object" ? (o.panel as Record<string, unknown>) : null;
    const remark = typeof o.remark === "string" ? o.remark : embedded && typeof embedded.remark === "string" ? embedded.remark : undefined;
    panels.push({ id, ...(remark !== undefined ? { remark } : {}) });
  }
  const total = typeof r.total === "number" && Number.isFinite(r.total) ? r.total : panels.length;
  return { panelIds, total, panels };
}

/** 入站附件（官方 attachments[] 投影；只透传元数据，不自动下载）。 */
export interface QqbotAttachment {
  /** 腾讯 CDN 临时链接（过期需重新获取，故不落盘）。 */
  url: string;
  /** MIME（image/png、voice/silk 等）。 */
  contentType?: string;
  filename?: string;
  /** 官方 content_type 原值（用于下游判断 image/voice/file）。 */
  kind?: string;
}

/** attachments[] → 附件投影（缺 url 的条目丢弃）。 */
export function parseAttachments(raw: unknown): QqbotAttachment[] {
  const list = Array.isArray(raw) ? raw : [];
  const out: QqbotAttachment[] = [];
  for (const item of list) {
    if (!item || typeof item !== "object") continue;
    const a = item as Record<string, unknown>;
    const url = typeof a.url === "string" ? a.url : "";
    if (url === "") continue;
    const contentType = typeof a.content_type === "string" ? a.content_type : undefined;
    out.push({
      url,
      ...(contentType !== undefined ? { contentType, kind: contentType } : {}),
      ...(typeof a.filename === "string" && a.filename !== "" ? { filename: a.filename } : {}),
    });
  }
  return out;
}

/** 发送响应里的消息 id（官方成功帧 {id, timestamp}）。 */
export function parseSentMessageId(resp: unknown): string | undefined {
  if (!resp || typeof resp !== "object") return undefined;
  const r = resp as Record<string, unknown>;
  return typeof r.id === "string" && r.id !== "" ? r.id : undefined;
}

/** 交互事件（INTERACTION_CREATE）→ 统一 payload；非该事件返回 null。 */export interface QqbotInteraction {
  id: string;
  /** 按钮 data（官方 d.data.resolved.button_data）。 */
  data: string;
  userId: string;
  targetId: string;
  messageType: "private" | "group";
}

export function parseInteractionEvent(payload: unknown): QqbotInteraction | null {
  if (!payload || typeof payload !== "object") return null;
  const p = payload as Record<string, unknown>;
  if (p.op !== 0 || p.t !== "INTERACTION_CREATE") return null;
  const d = p.d !== null && typeof p.d === "object" ? (p.d as Record<string, unknown>) : null;
  if (!d) return null;
  const id = typeof d.id === "string" ? d.id : "";
  if (id === "") return null;
  const resolved = d.data !== null && typeof d.data === "object" ? (d.data as Record<string, unknown>) : null;
  const r = resolved?.resolved !== null && typeof resolved?.resolved === "object" ? (resolved!.resolved as Record<string, unknown>) : null;
  const data = typeof r?.button_data === "string" ? r.button_data : typeof r?.button_id === "string" ? r.button_id : "";
  // 群/私聊判定（2026-12-05 修协议 bug）：官方 `INTERACTION_CREATE` 的 `chat_type`
  // 是**整数** `1=群聊 / 2=单聊`，不是字符串。原实现只认 `d.chat_type === "group"`，
  // 于是所有群交互都被判成 `private` —— 群点击会被当成私聊，`targetId` 也取错。
  //
  // 判定优先级（从可靠到兜底）：
  //   ① `d.scene`（官方新版字段，字符串 `c2c` | `group` | `guild`）—— 最明确；
  //   ② `d.chat_type` 整数 1=群 / 2=单聊，兼容旧字符串 "group" / "c2c"；
  //   ③ 字段存在性兜底：有 `group_openid` 就是群。
  const scene = typeof d.scene === "string" ? d.scene.trim().toLowerCase() : "";
  const chatTypeRaw = d.chat_type;
  const chatTypeNum =
    typeof chatTypeRaw === "number"
      ? chatTypeRaw
      : typeof chatTypeRaw === "string" && /^\d+$/.test(chatTypeRaw.trim())
        ? Number(chatTypeRaw.trim())
        : undefined;
  const chatTypeStr = typeof chatTypeRaw === "string" ? chatTypeRaw.trim().toLowerCase() : "";
  const isGroup =
    scene === "group" ||
    chatTypeNum === 1 ||
    chatTypeStr === "group" ||
    // 兜底：官方群交互一定带 group_openid；没有 scene/chat_type 时按它判。
    (chatTypeNum === undefined && chatTypeStr === "" && typeof d.group_openid === "string");
  const messageType: "private" | "group" = isGroup ? "group" : "private";
  const groupOpenId = typeof d.group_openid === "string" ? d.group_openid : "";
  const userOpenId = typeof d.user_openid === "string" ? d.user_openid : "";
  const targetId = messageType === "group" ? groupOpenId : userOpenId;
  if (targetId === "") return null;
  // 点击人 openid（2026-12-05 修协议 bug）：群交互的点击人官方字段是
  // **`group_member_openid`**，不是普通群消息里的 `member_openid`。原实现只读
  // `member_openid`，群按钮点击拿不到人 → 无法做主人校验。两者都兼容。
  const clickerOpenId =
    userOpenId !== ""
      ? userOpenId
      : typeof d.group_member_openid === "string" && d.group_member_openid !== ""
        ? d.group_member_openid
        : typeof d.member_openid === "string"
          ? d.member_openid
          : "";
  return {
    id,
    data,
    userId: clickerOpenId === "" ? targetId : clickerOpenId,
    targetId,
    messageType,
  };
}

// ---------------------------------------------------------------------------
// 自定义菜单 `PUT /v2/menu`（task-102 G 项，用户 m25000 定案）
//
// 官方事实（lead 已核对，勿凭记忆改）：
// - body `{menu: {items: [...]}}`，**items 最多 10 项**（5 QPM）；
// - MenuItem：`name`（**≤10 字符，中文算 2**）、`type` ∈
//   `switch` | `send_message` | `link` | `menu`；
// - `send_message` = 点击后把内容填进输入框（本次用它承载 `/list` `/总结`）；
//   **官方类型是字符串**（`"send_message": "/help"`）—— 2026-12-04 用户 m27000 实测：
//   发成对象 `{content:"/list"}` 平台回 `40011021 请求参数类型错误`；
// - `switch: {switch_id, default}` = 平台级开关，切换后 QQ 发消息、`message_scene.ext`
//   带 `<switch_id>=1`（关闭不携带）；
// - `sub_menu_items`（仅 type=menu，最多 5）只支持 send_message / link —— 本次不用；
// - 错误码 40030013 超数量 / 40030014 类型非法 / 40030016 必填缺失 / 40030020 内容安全；
// - **全局生效，不支持按用户区分**。
//
// 与指令面板（/v2/panels）的区别：菜单是「输入框上方的快捷入口」，不占面板额度，
// 也不需要在每个 scope 各注册一份。用户 m25000 定案：单聊改用菜单，面板全部删除。
// ---------------------------------------------------------------------------

/** 自定义菜单最多 10 项（40030013）。 */
export const QQBOT_MENU_MAX_ITEMS = 10;
/** 菜单名显示宽度上限：官方文档「10 字符，中文算 2」。 */
export const QQBOT_MENU_NAME_MAX = 10;

/** 菜单项类型（官方四种；本次只用 switch 与 send_message）。 */
export type QqbotMenuItemType = "switch" | "send_message" | "link" | "menu";

/** 自定义菜单项（本插件投影；`data` 与 `switch:false` 互斥，见 buildGatewayMenu）。 */
export interface QqbotMenuItem {
  type: QqbotMenuItemType;
  name: string;
  /** type=send_message：点击后填进输入框的文本。 */
  data?: string;
  /** type=switch：开关定义。 */
  switch?: { switch_id: string; default: boolean };
}

/** `PUT /v2/menu` 的 URL（官方是 PUT，同一个接口覆盖整份菜单）。 */
export function menuUrl(): string {
  return `${QQBOT_API_BASE}/v2/menu`;
}

/**
 * 菜单 body：`{menu: {items: [...]}}`。
 * `name` 按显示宽度（中文算 2）截断到 10，防止 40030013/40030020；
 * 只输出官方认识的字段，`data` 与 `switch` 按 type 二选一（多发字段会被 40030014 拒）。
 */
export function menuBody(items: readonly QqbotMenuItem[]): Record<string, unknown> {
  return {
    menu: {
      items: items.slice(0, QQBOT_MENU_MAX_ITEMS).map((item) => {
        const name = clipPanelText(item.name, QQBOT_MENU_NAME_MAX);
        if (item.type === "switch") {
          return {
            type: "switch",
            name,
            switch: {
              switch_id: String(item.switch?.switch_id ?? "notify"),
              default: item.switch?.default === true,
            },
          };
        }
        if (item.type === "send_message") {
          // 2026-12-04 用户 m27000 实测：官方 MenuItem.send_message 是**字符串**
          // （官方示例 {"type":"send_message","name":"帮助","send_message":"/help"}）。
          // 之前发成对象 {content:"/list"} → 平台回 40011021「请求参数类型错误」。
          return { type: "send_message", name, send_message: String(item.data ?? "") };
        }
        return { type: item.type, name };
      }),
    },
  };
}

/**
 * 菜单指纹：菜单内容 + 绑定指纹一起算。绑定变了不用重写菜单（菜单项是固定三条），
 * 但仍带上绑定指纹，方便面板「同步」按钮在绑定变更后也能给出一致的 updated/unchanged 判定。
 */
export function menuRemark(fingerprint: string): string {
  return `${QQBOT_PANEL_REMARK_PREFIX}menu:${clipPanelText(fingerprint, 64)}`;
}

/**
 * 本插件的固定菜单（用户 m25000 定案：三条）。
 * 名字都控制在显示宽度 10 以内（中文 4 字 = 8 宽）。
 * task-115（用户 m21111/m21115）：`/list` → `/列表`、`/投递` → `/追问` —— 指令改名后
 * 菜单 data 必须跟着走（虽然 m21111 起菜单改由 QQ 开发后台手动维护，这里仍是
 * buildGatewayMenu 的唯一真源，后台手动配置按它抄）。
 */
export function buildGatewayMenu(): QqbotMenuItem[] {
  return [
    { type: "send_message", name: "会话列表", data: "/列表" },
    { type: "send_message", name: "总结", data: "/总结" },
    { type: "switch", name: "接收通知", switch: { switch_id: "notify", default: false } },
  ];
}

/** 菜单接口错误帧（与面板同形：err_code/errcode + err_message/message）。 */
export function menuErrorOf(resp: unknown): { code: number; message: string } | null {
  return panelErrorOf(resp);
}
