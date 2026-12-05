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

interface SignResultFile {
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
        /** 主人 openid（batch5 §B1：签到通知收件人只有主人一个）。 */
        const ownerOpenId = (): string =>
          String(readBotSetting(core.runtime.db.botSetting, OWNER_OPENID_SETTING_KEY) ?? "").trim();
        let ownerWarned = false;
        const signin = async (): Promise<void> => {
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
          const res = await runSignScript(cfg.signinScript, cfg.yunzaiDir);
          // 自定义事件给 bot-notify 行消费（不参与认领）。
          ctx.emit("as-one:bot:mhy-signin", { ok: res.ok, summary: res.summary } satisfies BotMhySigninPayload);

          const file = readSignResult(cfg.yunzaiDir);
          const accounts = buildSigninAccounts(Array.isArray(file?.results) ? file.results : []);
          const text = formatSigninNotice(accounts);
          if (!signinOverallOk(accounts)) ctx.logger?.warn?.(`[as-one] bot-mhy: ${res.summary}`);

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
            ctx.logger?.info?.(
              `[as-one] bot-mhy: signin ${signinOverallOk(accounts) ? "ok" : "failed"} → 通知已发主人；${res.summary}`,
            );
          } catch (err) {
            ctx.logger?.warn?.(
              `[as-one] bot-mhy: 签到通知发送失败：${err instanceof Error ? err.message : String(err)}`,
            );
          }
        };
        scheduleDaily(signin, cfg.signinTime, ctx);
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
