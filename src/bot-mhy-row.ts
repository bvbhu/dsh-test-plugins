/**
 * bot-mhy 行 —— Yunzai supervisor 托管 + 米游社签到通知。
 *
 * patch 行 `@bvbhu/as-one/bot-mhy`。只装两件事（与 chat/assistant/notify
 * 零服务引用，完全隔离）：
 *
 * 1. **Yunzai supervisor**：spawn `node app.js`（cwd = app 目录，trss-yunzai
 *    3.1.3 可裸跑）。**先探测再 spawn**：端口已通（开发期 pm2 原样运行）就
 *    不重复拉起；心跳（缺省 60s）探测进程活性，死了/卡死（端口连不通连续
 *    N 轮）重拉；行卸载 tree-kill（Windows `taskkill /PID x /T /F`）。
 * 2. **签到**：每天 00:02（`bot.mhy.signin.time` 可覆盖）跑
 *    `plugins/xiaoyao-cvs-plugin/sign-all.mjs`（cwd = app 目录，脚本按
 *    process.cwd() 拼 import 路径），跑完 emit `as-one:bot:mhy-signin`
 *    事件（payload {ok, summary}）给 bot-notify 行消费。
 *    **启动补签**（用户 2026-12-07 定案）：签到成功才把当天日期写进
 *    `bot.mhy.signin.lastDate`（Asia/Shanghai 本地日）；行挂载时若
 *    `lastDate != 今天` 且**已过今天的签到时刻** → 立刻补签一次（与定时签到
 *    共用同一个执行函数，通知标题标「⚠️ 补签」）。异步 fire-and-forget，
 *    不阻塞行挂载；失败只 warn、不重试（等下次启动再试）。
 *    **跨实例抢占 + 通知去重**（用户 2026-12-08 截图定案）：同一晚收到两条内容不同的
 *    通知 = 两个 DSH 实例各跑了一次脚本；定时/补签执行前都用 bot_setting 里的
 *    `bot.mhy.signin.claim` 抢占当天执行权，抢不到只 info 跳过、不报警不发通知；
 *    全是「今日已签到」（没有真实成功也没有失败）也不发通知，只记 info。
 *    通知口径（用户 2026-12-01 晚间定案 batch5 §B1/B2/B3）：
 *    - **只发主人**：`bot.owner.openid` 的私聊，走 **asOneBotChannel.send()**
 *      （dsh 机器人通道）；不再用 `bot-signin-push.ts` 的 yunzai 凭据推送
 *      （文件保留、不再调用），`bot.mhy.notify.targets` / `bot.notify.targets`
 *      都不参与签到通知；
 *    - 格式见 `bot-signin-notice.ts`（只列成功、全失败显示 ⚠️、账号间空行）；
 *    - 统计口径：**一个游戏成功 = 该账号成功**（顶层 ok 同口径）。
 *
 * 跨行契约（只 import type，零运行时依赖其他行）：
 *   - 核心行 provide `asOneCore`（runtime.db.botSetting 读 `bot.mhy.*` 配置）。
 *   - bot 组配置统一真源 = bot_setting 表（用户 m02265/m02331 定案）；
 *     旧的 schemastery volatile Config schema 与 asOneMhySettings 自持服务
 *     已删除（volatile Config 是 autoStart 报错根因）。
 *
 * 配置键（全部只读 bot_setting 表，键名沿用旧 setting 兜底键）：
 *   bot.mhy.yunzai.dir          Yunzai app 目录（缺省 D:\projects\bot\yunzai-qqbot\app）
 *   bot.mhy.yunzai.port         探测端口（缺省读 app/config/config/server.yaml，再缺省 2536）
 *   bot.mhy.yunzai.autoStart    缺省开（探测先行，pm2 在跑时不会双开）
 *   bot.mhy.yunzai.heartbeatMs  心跳间隔（缺省 60000，钳制 5s..1h）
 *   bot.mhy.yunzai.status       只读状态（本行写，设置页展示；batch5 §G）
 *   bot.mhy.signin.enabled      签到开关（缺省 true）
 *   bot.mhy.signin.time         每天签到时刻 HH:MM（缺省 "00:02"）
 *   bot.mhy.signin.lastDate     **本行写**：最近一次成功签到日（Asia/Shanghai 本地日
 *                                YYYY-MM-DD）。用户 2026-12-07 定案：启动补签的判据。
 *   bot.mhy.signin.claim        **本行写**：当天执行权 `YYYY-MM-DD#pid#epochMs`，
 *                                BEGIN IMMEDIATE 事务抢占（用户 2026-12-08 定案）。
 *   bot.mhy.signin.ownerQQ      历史键（签到通知已改发主人 openid，不再使用）
 *   bot.mhy.master              主人 QQ（用户 2026-12-01；空回退 bot.owner.qq）
 *   bot.mhy.notify.targets      本行通知目标 JSON（空数组=尊重删空；缺键回退全局）
 *   bot.mhy.persona             聊天全局人设文件名（空=不注入；bot-chat 行消费）
 *   bot.chat.workspace          聊天会话工作区（batch5 §D1 新键，旧 bot.mhy.workspace 兼容读）
 *   bot.mhy.qqbot.token / appId / secret  历史 yunzai 官方机器人凭据（推送已停用，键保留）
 *
 * 运行期语义：配置在本行 apply 时解析一次（快照）。改 dir/port 需重启 DSH 生效。
 */

import { spawn, spawnSync } from "node:child_process";
import { connect as netConnect } from "node:net";
import { existsSync, readFileSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join } from "node:path";
import { fileURLToPath } from "node:url";
import type { ChildProcess } from "node:child_process";

import { parseNotifyTargets, type NotifyTarget } from "./bot-channel-service.js";
import type { AsOneCoreService } from "./core-service.js";
import type { Context } from "./context-types.js";
import { OWNER_OPENID_SETTING_KEY } from "./bot-notify-binding.js";
import { buildSigninAccounts, formatSigninNotice, signinOverallOk } from "./bot-signin-notice.js";
import { resolveChatWorkspace } from "./bot-chat-workspace.js";

export const name = "@bvbhu/as-one/bot-mhy";
// inject 保持不动（用户 m00224 纠正：autoStart 报错是 Config schema 形状问题，
// 删 schema 即解决；asOneMhySettings 已随 volatile Config 一并删除）。
export const inject = ["asOneBotChannel", "asOneCore"];

/**
 * Yunzai app 目录（trss-yunzai 3.1.3，可裸跑 `node app.js`）。
 *
 * 2026-12-05 修正：原默认值指向 `D:\projects\bot\yunzai-qqbot\app`，那是 2026-11-30
 * 目录迁移**之前**的老位置。迁移后运行目录统一在 `~/.as-one/runtimes/` 下（见
 * AGENTS.md「迁移 SnowLuma / Yunzai 运行目录」），实测库里的值也已经是新路径。
 * 默认值留在老路径上的风险：一旦 `bot.mhy.yunzai.dir` 被清空或换新机器，
 * 会指向一个不再维护的老目录，签到静默失效。
 *
 * ⚠️ 不能 import `bot-bindings.ts` 的 `asOneHome()` —— 两个都是行文件，arch R1
 * 禁止行间互 import。这里把同一套口径（`AS_ONE_HOME` 环境变量优先，否则
 * `~/.as-one`）就地展开，并用 `join` 拼，用户搬数据目录时仍能跟随。
 */
function defaultYunzaiDir(env: NodeJS.ProcessEnv = process.env): string {
  const override = String(env["AS_ONE_HOME"] ?? "").trim();
  const home = override !== "" ? override : join(homedir(), ".as-one");
  return join(home, "runtimes", "yunzai", "app");
}
const DEFAULT_YUNZAI_DIR = defaultYunzaiDir();
/** 测试用：把默认真值露出来，避免测试里再写一份拼路径逻辑走样。 */
export { defaultYunzaiDir };
/** server.yaml 缺 port 时的兜底端口（trss-yunzai 默认 2536）。 */
const DEFAULT_YUNZAI_PORT = 2536;
/** 心跳间隔缺省 60s。 */
const DEFAULT_HEARTBEAT_MS = 60_000;
/** 心跳间隔钳制范围。 */
const HEARTBEAT_MIN_MS = 5_000;
const HEARTBEAT_MAX_MS = 3_600_000;
/** 端口连续不通多少轮判「卡死」重拉（60s × 3 = 3 分钟宽限）。 */
const PORT_MISS_LIMIT = 3;
/** TCP 探测超时。 */
const PROBE_TIMEOUT_MS = 2_000;
/** 签到时刻缺省 00:02。 */
const DEFAULT_SIGNIN_TIME = "00:02";
/** 主人 QQ（私聊直推目标）。 */
const DEFAULT_OWNER_QQ = "3187192488";

/** sign-all.mjs 相对 app 目录的路径（脚本按 process.cwd() 拼 import 路径）。 */
const SIGN_ALL_REL = join("plugins", "xiaoyao-cvs-plugin", "sign-all.mjs");
/** sign-all.mjs 写出的结果文件（相对 app 目录），用于摘要里的签到数。 */
const SIGN_RESULT_REL = join("plugins", "xiaoyao-cvs-plugin", "data", "sign-all-last.json");

/**
 * 「最近一次成功签到日」的 bot_setting 键（用户 2026-12-07 定案）。
 *
 * 值 = Asia/Shanghai 本地日 `YYYY-MM-DD`。**只有签到成功才写**（口径与通知一致：
 * 一个游戏成功 = 该账号成功）；失败不写、也不清空旧值 —— 旧值本身就是
 * 「上次成功是哪天」的事实，启动补签靠它判断今天漏没漏。
 *
 * 只用 bot_setting 现有 K/V，**不改 schema、不加迁移**。
 */
export const SIGNIN_LAST_DATE_KEY = "bot.mhy.signin.lastDate";

/**
 * 当天签到执行权键（用户 2026-12-08 截图定案：多实例并发 → 两次执行 → 两条通知）。
 *
 * 值 = `YYYY-MM-DD#<pid>#<epochMs>`；`BEGIN IMMEDIATE` 事务内读判 + 写入，
 * 同一 `bot_setting` 库的所有 DSH 实例共享。日期 == 今天就算已抢占，
 * 当天不再放行第二次（即使脚本失败也保留，避免多实例互相重跑风暴）；
 * `lastDate` 仍只在真正成功时写。
 */
export const SIGNIN_CLAIM_KEY = "bot.mhy.signin.claim";

/** 签到结果事件 payload（bot-notify 行消费）。 */
export interface BotMhySigninPayload {
  ok: boolean;
  summary: string;
}

/** 本行配置（全部来自 bot_setting 表，缺省兜底）。 */
interface MhyConfig {
  yunzaiDir: string;
  yunzaiPort: number;
  yunzaiAutoStart: boolean;
  heartbeatMs: number;
  signinEnabled: boolean;
  signinTime: string;
  signinScript: string;
  /** 签到直推目标（读序 targets → notify.qq → 历史 signin.ownerQQ → 缺省；用户 m08493 定案）。 */
  notifyTargets: NotifyTarget[];
  /** 主人 QQ（用户 2026-12-01 定案：bot.mhy.master，空则回退 bot.owner.qq）。 */
  masterQQ: string;
  /** 聊天全局人设文件名（bot.mhy.persona；空=不注入）。 */
  chatPersona: string;
  /** 聊天会话自动创建/维护的目标工作区（bot.mhy.workspace；空=不自动建会话）。 */
  chatWorkspace: string;
  /** yunzai 官方机器人 token（bot.mhy.qqbot.token；空则读 yunzai config/QQBot.yaml）。 */
  qqbotToken: string;
  /** yunzai 官方机器人 appId/secret（设置页「机器人账号」卡；用户 2026-12-01 定案最高优先）。 */
  qqbotAppId: string;
  qqbotSecret: string;
}

/**
 * 探测端口是否在听：能连上就认为 Yunzai（或等价服务）已在跑。
 * 开发期 Yunzai 由 pm2 管着，端口通 → supervisor 不重复拉起。
 */
function probePort(port: number, timeoutMs = PROBE_TIMEOUT_MS): Promise<boolean> {
  return new Promise((resolve) => {
    let settled = false;
    const done = (open: boolean): void => {
      if (settled) return;
      settled = true;
      clearTimeout(timer);
      try {
        socket.destroy();
      } catch {}
      resolve(open);
    };
    const timer = setTimeout(() => done(false), timeoutMs);
    const socket = netConnect({ port, host: "127.0.0.1" });
    socket.once("connect", () => done(true));
    socket.once("error", () => done(false));
  });
}

/** 从 app/config/config/server.yaml 读 port（读不到/没配用默认 2536）。 */
function configuredYunzaiPort(appDir: string): number {
  try {
    const text = readFileSync(join(appDir, "config", "config", "server.yaml"), "utf-8");
    const m = /^port:\s*(\d+)/m.exec(text);
    if (m) {
      const port = Number(m[1]);
      if (Number.isInteger(port) && port > 0 && port <= 65_535) return port;
    }
  } catch {}
  return DEFAULT_YUNZAI_PORT;
}

/** Windows tasklist 判 pid 活性（child 'exit' 之外的兜底，防僵尸句柄）。 */
function isPidAlive(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "tasklist",
      ["/FI", `PID eq ${pid}`, "/NH", "/FO", "CSV"],
      { windowsHide: true, encoding: "utf-8", timeout: 5_000 },
    );
    if (res.status !== 0) return false;
    const out = `${res.stdout ?? ""}`;
    return out.includes(`,"${pid}",`) || out.includes(`,"${pid}"`);
  } catch {
    return false;
  }
}

/** Windows tree-kill：taskkill /PID x /T /F（杀整棵进程树）。 */
function killTree(pid: number): boolean {
  if (!Number.isInteger(pid) || pid <= 0) return false;
  try {
    const res = spawnSync(
      "taskkill",
      ["/PID", String(pid), "/T", "/F"],
      { windowsHide: true, timeout: 10_000 },
    );
    return res.status === 0;
  } catch {
    return false;
  }
}

/**
 * 读 bot_setting 表字符串值；缺失/读取失败 → undefined（调用方用缺省值）。
 * 用户 m02265/m02331 定案：bot 组配置统一真源为该表，不再读通用 setting。
 */
function readBotSetting(
  db: { get(key: string): { v?: string | null } | undefined },
  key: string,
): string | undefined {
  try {
    return db.get(key)?.v ?? undefined;
  } catch {
    return undefined;
  }
}

/**
 * bot_setting 的最小 SQL 接口（由 `core.runtime.db.raw` 提供）。
 *
 * 这里不 import `core/db/database.ts`（行隔离 R1：行文件不得 import 另一个行），
 * 只描述用到的 three methods；DatabaseSync / better-sqlite3 都满足。
 */
interface BotSettingSql {
  exec(sql: string): unknown;
  prepare(sql: string): {
    get(...params: unknown[]): unknown;
    run(...params: unknown[]): unknown;
  };
}

/** `acquireSigninClaim` 的结果（info 日志 + 测试断言）。 */
export interface ClaimResult {
  acquired: boolean;
  reason: string;
}

/**
 * 原子抢占当天签到执行权（用户 2026-12-08 截图定案）。
 *
 * 为什么必须事务：两个实例同时 `get(claim)` 都读到「昨天/空」，再各自 `set`，
 * 会双双通过检查 —— 这正是用户同晚收到两条通知的根因。`BEGIN IMMEDIATE`
 * 加 SQLite 写锁，把「读旧值 + 判日期 + 写新 claim」串成临界区：第一个实例
 * 提交后，第二个实例拿到锁再读到的就是新值，直接跳过。
 *
 * 失败语义：SQL 不可用 / 读到的值异常 → 放行（fail-open），宁可多跑一次，
 * 也不能因为抢占机制故障把定时签到饿死；claim 只挡重复，不挡首次执行。
 * `lastDate == 今天` 或 `claim` 日期 == 今天都算已签过，不再放行。
 */
export function acquireSigninClaim(
  raw: BotSettingSql | undefined,
  lastDateKey: string,
  claimKey: string,
  today: string,
): ClaimResult {
  const stamp = `${today}#${process.pid}#${Date.now()}`;
  if (!raw || typeof raw.exec !== "function" || typeof raw.prepare !== "function") {
    return { acquired: true, reason: "bot_setting 事务接口不可用，放行" };
  }
  let committed = false;
  try {
    raw.exec("BEGIN IMMEDIATE");
    const get = (key: string): string => {
      const row = raw.prepare("SELECT v FROM bot_setting WHERE k = ?").get(key) as
        | { v?: string | null }
        | undefined;
      return String(row?.v ?? "").trim();
    };
    const last = get(lastDateKey);
    if (last === today) {
      return { acquired: false, reason: `今日已签到（${lastDateKey}=${today}）` };
    }
    const old = get(claimKey);
    if (old.startsWith(`${today}#`)) {
      return { acquired: false, reason: `今日已被抢占（${claimKey}=${old}）` };
    }
    raw.prepare(
      "INSERT INTO bot_setting (k, v) VALUES (?, ?) ON CONFLICT(k) DO UPDATE SET v = excluded.v",
    ).run(claimKey, stamp);
    raw.exec("COMMIT");
    committed = true;
    return { acquired: true, reason: `抢占成功（${stamp}）` };
  } catch (err) {
    return {
      acquired: true,
      reason: `抢占事务失败，放行：${err instanceof Error ? err.message : String(err)}`,
    };
  } finally {
    if (!committed) {
      try {
        raw.exec("ROLLBACK");
      } catch {
        /* 事务已回滚/未开启，忽略 */
      }
    }
  }
}

/**
 * 解析 `bot.mhy.notify.targets`（用户 2026-12-01 定案）：
 * - 键缺失/空串/非 JSON/非数组 → undefined（调用方回退全局 bot.notify.targets）；
 * - 合法数组（含空数组）→ 原样（**尊重删空**：用户清空=不发）。
 */
export function parseMhyNotifyTargets(raw: string | undefined): NotifyTarget[] | undefined {
  if (raw === undefined) return undefined;
  const text = String(raw).trim();
  if (text === "") return undefined;
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    return undefined;
  }
  if (!Array.isArray(parsed)) return undefined;
  const out: NotifyTarget[] = [];
  for (const item of parsed) {
    if (!item || typeof item !== "object") continue;
    const rec = item as { kind?: unknown; id?: unknown; remark?: unknown };
    const id = typeof rec.id === "string" ? rec.id.trim() : "";
    if ((rec.kind !== "private" && rec.kind !== "group") || id === "") continue;
    out.push({
      kind: rec.kind,
      id,
      ...(typeof rec.remark === "string" && rec.remark.trim() !== "" ? { remark: rec.remark.trim() } : {}),
    });
  }
  return out;
}

/**
 * 解析本行配置：**只读 bot_setting 表**，键名沿用旧 setting 兜底键。
 * 读失败/空值一律走缺省，不让配置 bug 拖垮本行。
 */
export async function resolveConfig(
  db: { get(key: string): { v?: string | null } | undefined },
): Promise<MhyConfig> {
  const str = (key: string, fallback: string): string => readBotSetting(db, key) ?? fallback;

  const yunzaiDir = str("bot.mhy.yunzai.dir", DEFAULT_YUNZAI_DIR).trim() || DEFAULT_YUNZAI_DIR;
  const port = Number(str("bot.mhy.yunzai.port", String(configuredYunzaiPort(yunzaiDir))).trim());
  const heartbeatMs = Number(str("bot.mhy.yunzai.heartbeatMs", String(DEFAULT_HEARTBEAT_MS)).trim());
  const signinTime = str("bot.mhy.signin.time", DEFAULT_SIGNIN_TIME).trim();
  // 用户 2026-12-01 定案：bot.mhy.notify.targets 优先（空数组=尊重删空）；缺键回退全局。
  const mhyTargets = parseMhyNotifyTargets(readBotSetting(db, "bot.mhy.notify.targets"));

  return {
    yunzaiDir,
    yunzaiPort:
      Number.isInteger(port) && port > 0 && port <= 65_535 ? port : DEFAULT_YUNZAI_PORT,
    yunzaiAutoStart: str("bot.mhy.yunzai.autoStart", "1") !== "0",
    heartbeatMs:
      Number.isFinite(heartbeatMs)
        ? Math.min(Math.max(heartbeatMs, HEARTBEAT_MIN_MS), HEARTBEAT_MAX_MS)
        : DEFAULT_HEARTBEAT_MS,
    signinEnabled: str("bot.mhy.signin.enabled", "1") !== "0",
    signinTime: /^([01]\d|2[0-3]):[0-5]\d$/.test(signinTime) ? signinTime : DEFAULT_SIGNIN_TIME,
    signinScript: join(yunzaiDir, SIGN_ALL_REL),
    notifyTargets:
      mhyTargets ??
      // 与 bot-notify 同链（用户 m08493 定案）：targets → notify.qq →
      // 历史 signin.ownerQQ → 缺省单私聊；旧键只作兼容回退。
      parseNotifyTargets(
        readBotSetting(db, "bot.notify.targets"),
        readBotSetting(db, "bot.notify.qq"),
        str("bot.mhy.signin.ownerQQ", DEFAULT_OWNER_QQ),
      ),
    // 用户 2026-12-01 定案：主人 QQ（bot.mhy.master），空则回退历史 bot.owner.qq。
    masterQQ:
      (readBotSetting(db, "bot.mhy.master") ?? "").trim() ||
      (readBotSetting(db, "bot.owner.qq") ?? "").trim() ||
      DEFAULT_OWNER_QQ,
    chatPersona: (readBotSetting(db, "bot.mhy.persona") ?? "").trim(),
    // batch5 §D1：工作区新键 bot.chat.workspace，旧 bot.mhy.workspace 仅兼容读。
    chatWorkspace: resolveChatWorkspace((key) => readBotSetting(db, key)),
    qqbotToken: (readBotSetting(db, "bot.mhy.qqbot.token") ?? "").trim(),
    qqbotAppId: (readBotSetting(db, "bot.mhy.qqbot.appId") ?? "").trim(),
    qqbotSecret: (readBotSetting(db, "bot.mhy.qqbot.secret") ?? "").trim(),
  };
}

/** Yunzai supervisor：spawn/心跳自愈/卸载 kill。 */
interface YunzaiSupervisor {
  stop(): void;
}

/**
 * batch5 §G（用户 2026-12-01 晚间定案）：子进程 exit≠0 且**连续 3 次失败**时，
 * 把最后 20 行 stderr 摘要写进 `logger.error`，并把只读状态写到
 * `bot.mhy.yunzai.status`（设置页展示，形如
 * `未运行（启动失败：Cannot find package 'log4js'）`）。
 * 修复动作（改 dir / 搬 node_modules / pnpm install）由用户决定，本行不做。
 */
function stderrSummary(lines: readonly string[]): string {
	// 优先挑「看得出原因」的那行（ERR_MODULE_NOT_FOUND / Cannot find / Error: …）。
	const hit = lines.find((l) => /(?:ERR_[A-Z_]+|Cannot find|Error:|error:)/u.test(l));
	const line = (hit ?? lines.filter(Boolean).slice(-1)[0] ?? "").trim();
	const cleaned = line.replace(/^\[(?:warn|error|yunzai)\]\s*/u, "").trim();
	return cleaned === "" ? "未知原因（无 stderr 输出）" : cleaned.slice(0, 200);
}

function startYunzaiSupervisor(
  ctx: Context,
  cfg: MhyConfig,
  setStatus: (value: string) => void,
): YunzaiSupervisor {
  let child: ChildProcess | null = null;
  /** 本 supervisor 是否「拥有」这个进程：false = 外部实例（开发期 pm2），不接管。 */
  let owns = false;
  let portMisses = 0;
  let stopped = false;
  let timer: ReturnType<typeof setInterval> | null = null;
  /** 连续启动失败次数（§G：达到 3 次才输出 stderr 摘要）。 */
  let consecutiveFailures = 0;
  /** 本轮 spawn 的最后 20 行 stderr（只保留尾部，防内存增长）。 */
  let stderrTail: string[] = [];
  /** 状态写去重（避免每次心跳都写库）。 */
  let lastStatus = "";
  const setStatusOnce = (value: string): void => {
    if (value === lastStatus) return;
    lastStatus = value;
    try {
      setStatus(value);
    } catch {
      /* 状态写失败不影响 supervisor */
    }
  };

  /** spawn（先再探一次端口，防止 pm2 实例刚起来的竞态双开）。 */
  const spawnChild = async (why: string): Promise<void> => {
    if (stopped) return;
    if (await probePort(cfg.yunzaiPort)) {
      ctx.logger?.info?.(
        `[as-one] bot-mhy: port ${cfg.yunzaiPort} already serving, skip spawn (${why})`,
      );
      return;
    }
    try {
      const c = spawn(process.execPath, ["app.js"], {
        cwd: cfg.yunzaiDir,
        windowsHide: true,
        stdio: ["ignore", "pipe", "pipe"],
      });
      child = c;
      owns = true;
      portMisses = 0;
      stderrTail = [];
      c.stdout?.on("data", (d: Buffer) => {
        ctx.logger?.debug?.(`[yunzai] ${d.toString().trim()}`);
      });
      c.stderr?.on("data", (d: Buffer) => {
        const text = d.toString();
        // §G：只留最后 20 行（跨 chunk 的行也保留，诊断够用）。
        for (const line of text.split(/\r?\n/u)) {
          const t = line.trim();
          if (t === "") continue;
          stderrTail.push(t);
        }
        if (stderrTail.length > 20) stderrTail = stderrTail.slice(-20);
        ctx.logger?.warn?.(`[yunzai] ${text.trim()}`);
      });
      c.on("exit", (code, signal) => {
        ctx.logger?.warn?.(`[as-one] bot-mhy: yunzai exited code=${code} signal=${signal}`);
        child = null;
        if (code === 0) {
          consecutiveFailures = 0;
          setStatusOnce("未运行（已退出）");
          return;
        }
        consecutiveFailures += 1;
        if (consecutiveFailures >= 3) {
          const reason = stderrSummary(stderrTail);
          ctx.logger?.error?.(
            `[as-one] bot-mhy: yunzai 连续 ${consecutiveFailures} 次启动失败（exit=${code}），` +
              `最后 stderr（最多 20 行）:\n${stderrTail.join("\n")}`,
          );
          setStatusOnce(`未运行（启动失败：${reason}）`);
        } else {
          ctx.logger?.warn?.(
            `[as-one] bot-mhy: yunzai 启动失败第 ${consecutiveFailures} 次（exit=${code}），` +
              `连续 3 次会输出 stderr 摘要`,
          );
        }
      });
      ctx.logger?.info?.(`[as-one] bot-mhy: yunzai spawned pid=${c.pid} (${why})`);
      setStatusOnce("运行中");
    } catch (err) {
      ctx.logger?.warn?.(`[as-one] bot-mhy: yunzai spawn failed (${why}):`, err);
    }
  };

  /** 心跳：死了重拉；活着但端口连不通连续 N 轮 → 判卡死，tree-kill 重拉。 */
  const heartbeat = async (): Promise<void> => {
    if (stopped || !owns) return; // 外部实例（pm2）不接管
    const alive =
      child !== null &&
      child.exitCode === null &&
      child.signalCode === null &&
      isPidAlive(child.pid ?? 0);
    if (!alive) {
      ctx.logger?.warn?.("[as-one] bot-mhy: yunzai process gone, respawning");
      void spawnChild("heartbeat: process gone");
      return;
    }
    if (await probePort(cfg.yunzaiPort)) {
      portMisses = 0;
      // 端口通 = 真的在跑：计数清零，状态回到「运行中」。
      consecutiveFailures = 0;
      setStatusOnce("运行中");
      return;
    }
    portMisses += 1;
    ctx.logger?.warn?.(
      `[as-one] bot-mhy: yunzai port ${cfg.yunzaiPort} dark (${portMisses}/${PORT_MISS_LIMIT})`,
    );
    if (portMisses >= PORT_MISS_LIMIT) {
      const pid = child?.pid;
      child = null;
      ctx.logger?.warn?.("[as-one] bot-mhy: yunzai wedged, killing tree and respawning");
      if (pid !== undefined && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-mhy: taskkill failed pid=${pid}, will retry next tick`);
      }
      void spawnChild(`heartbeat: port dark x${PORT_MISS_LIMIT}`);
      portMisses = 0;
    }
  };

  void (async () => {
    if (await probePort(cfg.yunzaiPort)) {
      ctx.logger?.info?.(
        `[as-one] bot-mhy: port ${cfg.yunzaiPort} already serving (dev pm2?), supervisor idle`,
      );
      setStatusOnce("运行中（外部实例）");
      return;
    }
    if (!cfg.yunzaiAutoStart) {
      ctx.logger?.info?.("[as-one] bot-mhy: yunzai.autoStart off, not spawning");
      setStatusOnce("未运行（自动启动已关闭）");
      return;
    }
    await spawnChild("initial");
  })();

  timer = setInterval(() => void heartbeat(), cfg.heartbeatMs);
  timer.unref();

  return {
    stop(): void {
      stopped = true;
      if (timer) clearInterval(timer);
      const pid = child?.pid;
      child = null;
      if (pid !== undefined && owns && !killTree(pid)) {
        ctx.logger?.warn?.(`[as-one] bot-mhy: dispose taskkill failed pid=${pid}`);
      }
    },
  };
}

/** 距下一个「今天 hh:mm（若已过则明天）」的毫秒数。 */
function delayToNextDaily(hhmm: string): number {
  const [hh, mm] = hhmm.split(":").map((n) => Number.parseInt(n, 10));
  const now = new Date();
  const next = new Date(now.getFullYear(), now.getMonth(), now.getDate(), hh ?? 0, mm ?? 0, 0, 0);
  if (next.getTime() <= now.getTime()) next.setDate(next.getDate() + 1);
  return next.getTime() - now.getTime();
}

/** 每天定时跑一次，跑完自排下一次（unref，不挡宿主退出）。 */
function scheduleDaily(run: () => Promise<void>, hhmm: string, ctx: Context): void {
  const timer = setTimeout(() => {
    void run()
      .catch((err) => ctx.logger?.warn?.("[as-one] bot-mhy: signin run failed:", err))
      .finally(() => scheduleDaily(run, hhmm, ctx));
  }, delayToNextDaily(hhmm));
  timer.unref();
}

// ---------------------------------------------------------------------------
// 当日签到记录 + 启动补签（用户 2026-12-07 定案）
//
// 事故背景：2026-12-07 00:03 那次自动签到因进程不在（DSH 重启 / 行重载 /
// 机器休眠 / yunzai 没起）永久漏掉，用户在群里追问才发现 —— 当时**没有任何
// 「今天签没签」的记录**，也没有补救手段。本节把「今天签没签」落到
// bot_setting 的一个 K/V 键上，并在行挂载时补上漏掉的那一次。
//
// 2026-12-08 追加（用户截图定案）：同晚收到两条内容不同的签到通知 ——
// 两个 DSH 实例（profiles/web 与 profiles/desktop）各跑了一次 sign-all.mjs。
// 进程内 `running` 互斥挡不住跨实例并发，必须在共享的 bot_setting 上用
// `BEGIN IMMEDIATE` 事务抢占当天执行权；同时「全是今日已签到」的结果不再通知。
// ---------------------------------------------------------------------------

/**
 * 中国大陆固定 UTC+8（1991 年后无夏令时）→ 直接偏移算墙钟。
 *
 * 为什么不走 `Intl.DateTimeFormat({timeZone})`：打包/裁剪环境下 ICU 数据可能不
 * 完整，而这里要的只是「本地日 + 当日分钟数」，固定偏移足够且没有边界坑。
 */
const SHANGHAI_OFFSET_MS = 8 * 60 * 60 * 1000;

/** 墙钟快照（Asia/Shanghai）。 */
export interface WallClock {
  /** 本地日 `YYYY-MM-DD`。 */
  day: string;
  /** 当日 00:00 起的分钟数（hh * 60 + mm）。 */
  minutes: number;
}

/** 两位补零。 */
function pad2(n: number): string {
  return n < 10 ? `0${n}` : String(n);
}

/** 取 Asia/Shanghai 墙钟（本地日 + 当日分钟数）。 */
export function shanghaiClock(now: Date): WallClock {
  const shifted = new Date(now.getTime() + SHANGHAI_OFFSET_MS);
  const day = `${shifted.getUTCFullYear()}-${pad2(shifted.getUTCMonth() + 1)}-${pad2(shifted.getUTCDate())}`;
  return { day, minutes: shifted.getUTCHours() * 60 + shifted.getUTCMinutes() };
}

/** 解析 "HH:MM" → 当日分钟数；格式非法返回 null。 */
function parseHhmm(hhmm: string): number | null {
  const m = /^([01]\d|2[0-3]):([0-5]\d)$/.exec(String(hhmm ?? "").trim());
  if (!m) return null;
  return Number(m[1]) * 60 + Number(m[2]);
}

/** 启动补签的判定结果。 */
export interface CatchupPlan {
  /** 是否需要补签。 */
  catchup: boolean;
  /** 判定理由（写日志 + 测试断言）。 */
  reason: string;
}

/**
 * 启动补签判定（用户 2026-12-07 定案）：
 * - 开关关 → 不补（尊重 `bot.mhy.signin.enabled`）；
 * - `lastDate == 今天` → 不补（今天签过了，幂等）；
 * - **还没到**今天的签到时刻 → 不补（交给正常定时，例如 00:01 重启而签到时刻
 *   是 00:03 —— 这时候补签是多余的，而且会把通知口径搞乱）；
 * - 其余（lastDate 是昨天/更早，或压根没有记录）→ 补一次。
 */
export function planSigninCatchup(params: {
  enabled: boolean;
  lastDate: string | undefined;
  signinTime: string;
  now: Date;
}): CatchupPlan {
  if (!params.enabled) return { catchup: false, reason: "签到开关关闭" };
  const clock = shanghaiClock(params.now);
  const last = String(params.lastDate ?? "").trim();
  if (last === clock.day) return { catchup: false, reason: "今日已签到" };
  const target = parseHhmm(params.signinTime);
  if (target === null) return { catchup: false, reason: `签到时刻格式非法（${params.signinTime}）` };
  if (clock.minutes < target) return { catchup: false, reason: "尚未到今天的签到时刻" };
  return {
    catchup: true,
    reason: last === "" ? "今日未签到（无签到记录）" : `今日未签到（上次成功 ${last}）`,
  };
}

/** 签到种类：定时（scheduled）/ 启动补签（catchup）。 */
export type SigninKind = "scheduled" | "catchup";

/** 启动补签的触发结果。 */
export interface CatchupStart {
  /** 是否真的触发了补签。 */
  triggered: boolean;
  /** 判定理由。 */
  reason: string;
}

/**
 * 行挂载后的「补签检查」：需要补 → 异步 fire-and-forget 跑一次补签。
 *
 * 不 await（不阻塞行挂载）；失败只 warn、**不重试**（同一次启动里不再试，
 * 等下次启动 —— 否则脚本失败会把 DSH 启动拖进循环）。
 */
export function startCatchupSignin(params: {
  enabled: boolean;
  lastDate: string | undefined;
  signinTime: string;
  now: Date;
  run: (kind: SigninKind) => Promise<void>;
  logger: { info: (message: string) => void; warn: (message: string) => void };
}): CatchupStart {
  const plan = planSigninCatchup(params);
  if (!plan.catchup) {
    params.logger.info(`[as-one] bot-mhy: 无需补签（${plan.reason}）`);
    return { triggered: false, reason: plan.reason };
  }
  params.logger.info(`[as-one] bot-mhy: 启动补签（${plan.reason}）`);
  try {
    void Promise.resolve(params.run("catchup")).catch((err) => {
      params.logger.warn(
        `[as-one] bot-mhy: 补签失败：${err instanceof Error ? err.message : String(err)}`,
      );
    });
  } catch (err) {
    params.logger.warn(
      `[as-one] bot-mhy: 补签发起失败：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { triggered: true, reason: plan.reason };
}

interface SignResultEntry {
  qq?: string;
  ltuid?: string;
  status?: string;
  ok?: boolean;
  message?: string;
  /** batch5 §C3 新增的结构化游戏结果（旧文件没有）。 */
  games?: Array<{ game?: unknown; uid?: unknown; nick?: unknown; status?: unknown; text?: unknown }>;
}

interface SignFailureEntry {
  qq?: string;
  ltuid?: string;
  reason?: string;
}

export interface SignResultFile {
  time?: string;
  ok?: boolean;
  okCount?: number;
  failedCount?: number;
  results?: SignResultEntry[];
  failed?: SignFailureEntry[];
}

/** 读 sign-all.mjs 结果文件；文件不存在/损坏返回 null。 */
function readSignResult(cwd: string): SignResultFile | null {
  try {
    const file = join(cwd, SIGN_RESULT_REL);
    if (!existsSync(file)) return null;
    const data = JSON.parse(readFileSync(file, "utf-8")) as SignResultFile;
    return data && typeof data === "object" ? data : null;
  } catch {
    return null;
  }
}

/** 星穹铁道段判定（用户 2026-11-28 定案）：multiSign 消息按 **游戏名** 分段，
 *  崩坏星穹铁道段内出现「已签到 / 签到成功」即视为该通行证签到成功 ——
 *  崩坏3 等其他游戏的失败（维护中 / 未绑定）不拉低整体结果。
 *  维护中文字「签到功能维护中」不含「已签到」，不会误判。 */
export function starRailSigned(message: string): boolean {
  const lines = String(message).split("\n");
  let inSection = false;
  for (const raw of lines) {
    const line = raw.trim();
    if (/^\*\*(崩坏)?星穹铁道\*\*$/u.test(line)) {
      inSection = true;
      continue;
    }
    if (inSection && line.startsWith("**")) break;
    if (inSection && /已签到|签到成功/u.test(line)) return true;
  }
  return false;
}

/** 用结果文件而非进程退出码判定真实签到结果（旧脚本只写"尝试数"，会虚报成功）。 */
export function summarizeSignin(cwd: string, exitCode: number | null, tail: string): {
  ok: boolean;
  summary: string;
} {
  const stamp = new Date().toLocaleString("sv-SE");
  const data = readSignResult(cwd);
  if (!data) {
    return {
      ok: false,
      summary: `米游社签到失败（${stamp}）：未生成签到结果文件，无法确认签到成功${tail ? `；${tail}` : ""}`,
    };
  }
  const results = Array.isArray(data.results) ? data.results : [];

  // 通知口径（用户 2026-11-28 定案 + batch5 §B3 改写）：
  // **一个游戏签到成功 = 该账号签到成功**。优先用 C3 的结构化 games[] 判定；
  // 旧文件没有 games[] 时回退「星穹铁道段成功」/ 文件自报 ok。
  const entryOk = (r: SignResultEntry): boolean => {
    const games = Array.isArray(r?.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => String(g?.status ?? "") === "success");
    }
    return (r && r.ok === true && r.status === "ok") || starRailSigned(String(r?.message ?? ""));
  };
  let okCount: number;
  let failed: SignFailureEntry[];
  if (results.length > 0) {
    okCount = results.filter(entryOk).length;
    failed = results
      .filter((r) => !entryOk(r))
      .map((r) => ({
        qq: r.qq,
        ltuid: r.ltuid,
        reason: String(r.message ?? "").trim().split("\n").find(Boolean) ?? "未说明原因",
      }));
  } else {
    // results 缺失的残文件：退回文件自报口径（okCount + failed）。
    okCount = typeof data.okCount === "number" ? data.okCount : 0;
    failed = Array.isArray(data.failed) ? data.failed : [];
  }

  // batch5 §B3：**至少一个通行证有至少一个游戏签到成功**即 overall ok
  // （不再要求「零失败」——一个号失败不该把其它号的成功也报成失败）。
  const ok = results.length > 0 ? okCount > 0 : data.ok === true && okCount > 0;
  if (ok && failed.length === 0) {
    return {
      ok: true,
      summary: `米游社签到完成（${stamp}）：${okCount} 个通行证已签到`,
    };
  }
  const details = failed
    .slice(0, 5)
    .map((f) => `通行证${f.ltuid ?? "?"}(QQ ${f.qq ?? "?"})：${String(f.reason ?? "未说明原因").replace(/\s+/g, " ").slice(0, 120)}`)
    .join("；");
  const more = failed.length > 5 ? `；另有 ${failed.length - 5} 个失败` : "";
  if (ok) {
    return {
      ok: true,
      summary: `米游社签到完成（${stamp}）：成功 ${okCount} 个，失败 ${failed.length} 个${details ? `；${details}` : ""}${more}`,
    };
  }
  return {
    ok: false,
    summary: `米游社签到失败（${stamp}）：成功 ${okCount} 个，失败 ${failed.length} 个${details ? `；${details}` : ""}${more}${!details && tail ? `；${tail}` : ""}`,
  };
}

/** 跑签到脚本：spawn node，cwd = app 目录（脚本按 process.cwd() 拼 import 路径）。 */
function runSignScript(
  script: string,
  cwd: string,
  env?: Record<string, string>,
): Promise<{ ok: boolean; summary: string }> {
  return new Promise((resolve) => {
    let out = "";
    let err = "";
    const c = spawn(process.execPath, [script], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
      ...(env ? { env: { ...process.env, ...env } } : {}),
    });
    c.stdout?.on("data", (d: Buffer) => {
      out += d.toString();
    });
    c.stderr?.on("data", (d: Buffer) => {
      err += d.toString();
    });
    c.on("error", (e: NodeJS.ErrnoException) => {
      resolve({ ok: false, summary: `签到脚本拉起失败：${e.message}` });
    });
    c.on("exit", (code) => {
      const tail = (err.trim() || out.trim())
        .split("\n")
        .filter(Boolean)
        .slice(-3)
        .join(" | ")
        .slice(0, 300);
      resolve(summarizeSignin(cwd, code, tail));
    });
  });
}

/**
 * 跑一次签到所需的依赖（单测注入假实现，不起真实进程、不发真实网络）。
 *
 * 抽出来不是为了「好测」这一条：定时签到与启动补签必须**共用同一个执行函数**，
 * 否则两处的成功判定 / 通知口径 / lastDate 写入迟早漂移（用户 2026-12-07 定案）。
 *
 * `claim` 字段（可选）：执行前的跨实例抢占回调；不传时只靠进程内互斥（旧行为）。
 */
export interface SigninDeps {
  /** 跑 sign-all.mjs，返回 {ok, summary}。 */
  runScript: () => Promise<{ ok: boolean; summary: string }>;
  /** 读签到结果文件（通知内容 + 新鲜度判定）。 */
  readResult: () => SignResultFile | null;
  /** 发主人私聊通知（内部解决 openid 未绑定 / 通道不可用）。 */
  notify: (text: string) => Promise<void>;
  /** emit `as-one:bot:mhy-signin`（payload 形状不变，下游依赖）。 */
  emit: (payload: BotMhySigninPayload) => void;
  /** 写 lastDate（**只有成功才调用**）。 */
  writeLastDate: (day: string) => void;
  /** 允许抢占才调用（补签还需过判定）；返回 false → 跳过本次（不通知）。 */
  claim?: (kind: SigninKind) => boolean;
  /** 日志。 */
  logger: { info: (message: string) => void; warn: (message: string) => void };
}

/**
 * 结果文件是不是「今天这次」的产物。
 *
 * 脚本每次运行都会把 `time`（ISO UTC）写进结果文件；文件没更新 = 读到的是上一次
 * 跑的旧数据，不能算今天签到过 —— 否则会误写 lastDate，今天的补签被永久跳过。
 * 没有时间戳（老文件/损坏）→ 无法证伪，放行给上层判定；
 * **文件整个缺失 → 判否**（没有任何证据证明今天签到过，宁可多补一次）。
 */
function isResultFresh(file: SignResultFile | null, today: string): boolean {
  if (file === null) return false;
  const t = String(file.time ?? "").trim();
  if (t === "") return true;
  const ts = Date.parse(t);
  if (Number.isNaN(ts)) return true;
  return shanghaiClock(new Date(ts)).day === today;
}

/**
 * 跑一次签到（定时与补签共用）。
 *
 * 成功口径：`ok === true`（与现有通知一致 —— 一个游戏成功 = 该账号成功，
 * 顶层 ok = 至少一个账号成功）。**只有成功才写 lastDate**；失败不写、也不清空
 * 旧值（保留「上次成功是哪天」的事实），下次启动还会再补一次。
 */
export async function executeSignin(
  deps: SigninDeps,
  kind: SigninKind,
  now: Date,
): Promise<{ ok: boolean; summary: string }> {
  // 跨实例抢占（用户 2026-12-08 截图定案）：两个 DSH 实例共享 bot_setting，
  // 抢不到的那个**不跑脚本、不 emit、不通知**，只留 info，避免第二条通知。
  // 抢占理由（lastDate/claim 的具体值）由 claim 回调自己写 info，这里只标记跳过。
  if (deps.claim && !deps.claim(kind)) {
    deps.logger.info("[as-one] bot-mhy: 今日签到已被抢占，本次跳过（不通知）");
    return { ok: false, summary: "今日签到已由更早一次抢占，跳过" };
  }

  const res = await deps.runScript();
  // 自定义事件给 bot-notify 行消费（不参与认领）；payload 形状保持不变。
  deps.emit({ ok: res.ok, summary: res.summary });

  const file = deps.readResult();
  const results = Array.isArray(file?.results) ? file.results : [];
  const accounts = buildSigninAccounts(results);
  const body = formatSigninNotice(accounts);
  // 补签必须一眼可辨（用户 2026-12-07 定案）：标题标「补签」，不伪装成正常签到。
  const text = kind === "catchup" ? `⚠️ 补签\n${body}` : body;

  if (!signinOverallOk(accounts)) deps.logger.warn(`[as-one] bot-mhy: ${res.summary}`);

  if (res.ok) {
    const day = shanghaiClock(now).day;
    if (isResultFresh(file, day)) {
      deps.writeLastDate(day);
    } else {
      deps.logger.warn(
        `[as-one] bot-mhy: 签到结果不是今天的（${
          file === null ? "文件缺失" : String(file.time ?? "无时间戳")
        }），不写 lastDate`,
      );
    }
  }

  // 通知去重（用户 2026-12-08 截图定案）：同晚第二条「崩坏2 今日已签到」就是
  // 第二次执行时**没有任何真实成功**还照样通知。判据：结果文件自报 okCount==0
  // 且 failed 为空（全是「今日已签到」/跳过/未绑定），或每个游戏文本都不含
  // 「签到成功」（「今日已签到」表示之前那次已经签过，不该再推一条）。
  // 失败（有 failed）仍照常通知，不让真实故障静默。
  const failedCount = typeof file?.failedCount === "number"
    ? file.failedCount
    : Array.isArray(file?.failed) ? file.failed.length : 0;
  const reportedOkCount = typeof file?.okCount === "number" ? file.okCount : null;
  const hasRealFailure = results.some((r) => {
    const games = Array.isArray(r.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => String((g as { status?: unknown } | null)?.status ?? "") === "failed");
    }
    return /维护中|失败|错误/u.test(String(r.message ?? ""));
  });
  const hasRealSuccess = results.some((r) => {
    const games = Array.isArray(r.games) ? r.games : [];
    if (games.length > 0) {
      return games.some((g) => {
        const status = String((g as { status?: unknown } | null)?.status ?? "");
        const label = String((g as { text?: unknown } | null)?.text ?? "");
        // status=success 含「今日已签到」；只有「签到成功」文本算本次真签上。
        return status === "success" && /签到成功/u.test(label) && !/今日已签到/u.test(label);
      });
    }
    return /签到成功/u.test(String(r.message ?? "")) && !/今日已签到/u.test(String(r.message ?? ""));
  });
  const noopOnly =
    reportedOkCount === 0 &&
    failedCount === 0 &&
    !hasRealSuccess &&
    !hasRealFailure &&
    results.length > 0;
  if (noopOnly) {
    deps.logger.info(
      `[as-one] bot-mhy: ${kind === "catchup" ? "补签" : "签到"}结果全是「今日已签到」/跳过，不发通知`,
    );
  } else {
    await deps.notify(text);
  }
  deps.logger.info(
    `[as-one] bot-mhy: signin ${kind === "catchup" ? "补签 " : ""}${res.ok ? "ok" : "failed"}；${res.summary}`,
  );
  return res;
}

/**
 * 插件 apply：不再接收 volatile Config（用户 m02265/m02331 定案：bot 配置
 * 统一真源为 bot_setting 表），也不再 provide asOneMhySettings（无消费者）。
 */
export function apply(ctx: Context): void {
  const core = (ctx as unknown as { get(name: string): unknown }).get("asOneCore") as
    | AsOneCoreService
    | undefined;
  if (!core) {
    ctx.logger?.warn?.("[as-one] core service unavailable, bot-mhy row skipped");
    return;
  }
  // 用户 2026-12-01 晚间定案 batch5 §B1：签到通知改由 **dsh 机器人**
  // （asOneBotChannel）只发主人私聊；yunzai 凭据推送（bot-signin-push.ts）文件保留
  // 但不再调用，`bot.mhy.notify.targets` / `bot.notify.targets` 都不参与签到通知。

  ctx.effect(
    async () => {
      const cfg = await resolveConfig(core.runtime.db.botSetting);

      // batch5 §G：给设置页的只读状态（键名按文档约定 bot.mhy.yunzai.status）。
      const writeYunzaiStatus = (value: string): void => {
        try {
          core.runtime.db.botSetting?.set?.("bot.mhy.yunzai.status", value);
        } catch {
          /* 状态写失败不阻断 supervisor */
        }
      };
      const yunzai = startYunzaiSupervisor(ctx, cfg, writeYunzaiStatus);

      if (cfg.signinEnabled) {
        /**
         * 跨实例抢占当天执行权（用户 2026-12-08 截图定案）。
         *
         * 只在「确实要跑一次」之前抢：lastDate=今天（已签过）或未到点（定时还
         * 没触发）都不该消耗 claim，否则另一个真漏签的实例会被挡住。
         * 事务靠 `core.runtime.db.raw` 的 getter 现取现用（不缓存 raw）。
         */
        const claimOnce = (kind: SigninKind): boolean => {
          if (kind === "catchup") {
            const plan = planSigninCatchup({
              enabled: cfg.signinEnabled,
              lastDate: readBotSetting(core.runtime.db.botSetting, SIGNIN_LAST_DATE_KEY),
              signinTime: cfg.signinTime,
              now: new Date(),
            });
            if (!plan.catchup) {
              ctx.logger?.info?.(`[as-one] bot-mhy: 无需补签（${plan.reason}）`);
              return false;
            }
          }
          const today = shanghaiClock(new Date()).day;
          const result = acquireSigninClaim(
            core.runtime.db.raw,
            SIGNIN_LAST_DATE_KEY,
            SIGNIN_CLAIM_KEY,
            today,
          );
          if (!result.acquired) {
            ctx.logger?.info?.(
              `[as-one] bot-mhy: 今日签到已被抢占（${result.reason}），本次跳过`,
            );
          }
          return result.acquired;
        };

        /** 主人 openid（batch5 §B1：签到通知收件人只有主人一个）。 */
        const ownerOpenId = (): string =>
          String(readBotSetting(core.runtime.db.botSetting, OWNER_OPENID_SETTING_KEY) ?? "").trim();
        let ownerWarned = false;

        /**
         * 执行签到所需的依赖（定时与补签共用）。
         *
         * 通知口径保持不变：只发主人私聊、replyTo "none"（用户 2026-12-02 定案）。
         */
        const deps: SigninDeps = {
          runScript: async () => {
            // 签到名单真源是数据文件（用户 2026-12-02 定案）：设置面板写
            // `<yunzaiDir>/plugins/xiaoyao-cvs-plugin/data/signin-ltuids.json`，
            // sign-all.mjs 直接读该文件（不再经环境变量注入）。
            // 插件更新会覆盖 sign-all.mjs → 每次签到前自检，丢了自动重打补丁（幂等）。
            try {
              spawnSync(
                process.execPath,
                [
                  join(
                    dirname(fileURLToPath(import.meta.url)),
                    "..",
                    "scripts",
                    "ensure-sign-all-patch.mjs",
                  ),
                  cfg.yunzaiDir,
                ],
                { cwd: join(dirname(fileURLToPath(import.meta.url)), ".."), windowsHide: true, timeout: 15_000 },
              );
            } catch {
              /* 自检失败不阻断签到（退化为 config.yaml signQQList 口径） */
            }
            // yunzai 目录不存在 / 脚本缺失 → spawn 走 'error' 分支返回 ok:false，
            // 不抛（补签失败只 warn，等下次启动再试）。
            return runSignScript(cfg.signinScript, cfg.yunzaiDir);
          },
          readResult: () => readSignResult(cfg.yunzaiDir),
          notify: async (text: string): Promise<void> => {
            const owner = ownerOpenId();
            if (owner === "") {
              if (!ownerWarned) {
                ownerWarned = true;
                ctx.logger?.warn?.("[as-one] bot-mhy: 主人未绑定（bot.owner.openid 为空），签到通知不推送");
              }
              return;
            }
            const channel = (ctx as unknown as { get(name: string): unknown }).get("asOneBotChannel") as
              | {
                  send?: (
                    target: { kind: "private" | "group"; id: string },
                    text: string,
                    opts?: { replyTo?: "auto" | "none" | { msgId: string } },
                  ) => Promise<void>;
                }
              | undefined;
            if (typeof channel?.send !== "function") {
              ctx.logger?.warn?.("[as-one] bot-mhy: 机器人通道不可用，签到通知不推送");
              return;
            }
            try {
              // replyTo "none"（用户 2026-12-02 批准 replyTo 机制）：签到结果是主动推送，
              // 不挂 msg_id、不占被动回复额度。
              await channel.send({ kind: "private", id: owner }, text, { replyTo: "none" });
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 签到通知发送失败：${err instanceof Error ? err.message : String(err)}`,
              );
            }
          },
          emit: (payload) => {
            // 自定义事件给 bot-notify 行消费（不参与认领）。
            ctx.emit("as-one:bot:mhy-signin", payload satisfies BotMhySigninPayload);
          },
          /** 跨实例抢占（定时/补签都在 executeSignin 入口调用）。 */
          claim: claimOnce,
          writeLastDate: (day: string): void => {
            try {
              core.runtime.db.botSetting?.set?.(SIGNIN_LAST_DATE_KEY, day);
            } catch (err) {
              ctx.logger?.warn?.(
                `[as-one] bot-mhy: 写 ${SIGNIN_LAST_DATE_KEY} 失败：${err instanceof Error ? err.message : String(err)}`,
              );
            }
          },
          logger: {
            info: (message: string): void => {
              ctx.logger?.info?.(message);
            },
            warn: (message: string): void => {
              ctx.logger?.warn?.(message);
            },
          },
        };

        /** 同一时刻只允许一次签到（补签与定时不并发，脚本本身要跑几十秒）。 */
        let running = false;
        const runSignin = async (kind: SigninKind): Promise<void> => {
          if (running) {
            ctx.logger?.warn?.("[as-one] bot-mhy: 上一次签到仍在进行，本次跳过");
            return;
          }
          running = true;
          try {
            await executeSignin(deps, kind, new Date());
          } finally {
            running = false;
          }
        };

        scheduleDaily(() => runSignin("scheduled"), cfg.signinTime, ctx);

        // 启动补签（用户 2026-12-07 定案）：今天没签到（lastDate != 今天）且已经
        // 过今天的签到时刻 → 立刻补一次。异步 fire-and-forget，不阻塞行挂载；
        // 失败只 warn、不重试，等下次启动再试。2026-12-08 追加：真正跑之前
        // 再过一次跨实例抢占，防止两个实例各补一次（不靠 apply 时的旧快照）。
        startCatchupSignin({
          enabled: cfg.signinEnabled,
          lastDate: readBotSetting(core.runtime.db.botSetting, SIGNIN_LAST_DATE_KEY),
          signinTime: cfg.signinTime,
          now: new Date(),
          run: runSignin,
          logger: {
            info: (message: string): void => {
              ctx.logger?.info?.(message);
            },
            warn: (message: string): void => {
              ctx.logger?.warn?.(message);
            },
          },
        });

        ctx.logger?.info?.(`[as-one] bot-mhy: yunzai=${cfg.yunzaiDir} port=${cfg.yunzaiPort} heartbeat=${cfg.heartbeatMs}ms signin=${cfg.signinTime}`);
      } else {
        ctx.logger?.info?.("[as-one] bot-mhy: signin disabled (bot.mhy.signin.enabled=0)");
      }

      return () => {
        yunzai.stop();
      };
    },
    "@bvbhu/as-one/bot-mhy: yunzai supervisor + daily signin",
  );
}
