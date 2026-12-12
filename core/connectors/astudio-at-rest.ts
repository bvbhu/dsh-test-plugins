/**
 * AStudio 桌面端登录态发现（2026-12-12）。
 *
 * 实测：桌面 session 在注册表 `HKCU\Software\AStudioStorage\ProductionDataRoot`
 * 指向的数据根下的 `userdata/astron-session.json`（明文中含 modelBearerToken 与 Cookie），
 * 而 `ProductionManagedStorageRoot=L:\AStudio Data` 只有缓存、没有 session；
 * 浏览器登录的凭据只有 100 分且模型 429，桌面 session 有 1096 分且模型 200。
 * **所以注册表 DataRoot 必须优先于 L 盘和默认 LOCALAPPDATA 猜测**。
 *
 * `core/` 不依赖宿主：env / 文件读 / 文件存在判断 / 注册表查询全部由 deps 注入。
 */
import { join } from "node:path";
import { homedir } from "node:os";

/** 可注入的宿主能力（对齐 WorkbuddyAtRestDeps，但 AStudio session 是明文，不需要 decrypt）。 */
export interface AstudioAtRestDeps {
  /** 进程环境，默认 process.env。 */
  env?: Record<string, string | undefined>;
  /** 读文本文件，默认 node:fs.promises.readFile。 */
  readText?: (path: string) => Promise<string>;
  /** 文件是否存在，默认 node:fs.promises.access。 */
  exists?: (path: string) => Promise<boolean>;
  /** 查注册表字符串值；默认在 Windows 上调用 reg.exe（host 侧可替换为 Cordis 能力）。 */
  runReg?: (root: string, key: string, valueName: string) => Promise<string | null>;
}

/** 解析后的桌面 session（只保留必要字段，绝不把 token 打日志）。 */
export interface AstudioSession {
  modelBearerToken: string;
  ssoSessionId: string;
  accountId: string;
  token: string;
  uid?: string | null;
  banned: boolean;
  loginMethod?: string | null;
  loggedInAt?: string | null;
  mobile?: string | null;
  /** 发现到的 session 文件路径（便于回执/诊断，不写凭据）。 */
  sessionPath?: string;
}

/** 错误码（比 workbuddy 少 decrypt/key-unavailable：明文 JSON 没有信封）。 */
export type AstudioAtRestErrorCode =
  | "no-session-file"
  | "session-unreadable"
  | "account-banned"
  | "invalid-session";

/** 自动发现失败；message 只给人看，code 供上层分支。 */
export class AstudioAtRestError extends Error {
  readonly code: AstudioAtRestErrorCode;
  constructor(code: AstudioAtRestErrorCode, message: string) {
    super(message);
    this.name = "AstudioAtRestError";
    this.code = code;
  }
}

/** 注册表默认实现：Windows reg.exe query；失败返回 null（不阻塞其它候选）。 */
async function defaultRunReg(root: string, key: string, valueName: string): Promise<string | null> {
  if (process.platform !== "win32") return null;
  const { execFile } = await import("node:child_process");
  try {
    const out = await new Promise<string>((resolve, reject) => {
      execFile("reg.exe", ["query", `${root}\\${key}`, "/v", valueName], { encoding: "utf8" }, (err, stdout) => {
        if (err) reject(err);
        else resolve(stdout);
      });
    });
    // reg.exe 输出形如 `    ProductionDataRoot    REG_SZ    C:\...`，取值那一列。
    const line = out.split(/\r?\n/).find((l) => l.includes(valueName));
    const value = line?.replace(/^\s*.*?REG_(?:SZ|EXPAND_SZ)\s+/, "").trim();
    return value && value !== "" ? value : null;
  } catch {
    return null;
  }
}

async function defaultReadText(path: string): Promise<string> {
  const { readFile } = await import("node:fs/promises");
  return readFile(path, "utf8");
}

async function defaultExists(path: string): Promise<boolean> {
  const { access } = await import("node:fs/promises");
  try {
    await access(path);
    return true;
  } catch {
    return false;
  }
}

/** 候选路径（顺序即优先级：显式 env → 注册表 DataRoot → 默认 LOCALAPPDATA → acode）。 */
async function astudioSessionCandidates(deps: AstudioAtRestDeps): Promise<string[]> {
  const env = deps.env ?? process.env;
  const out: string[] = [];
  const push = (p: string | null | undefined) => {
    if (p && p.trim() !== "" && !out.includes(p)) out.push(p);
  };
  const sessionFile = "userdata/astron-session.json";
  push(env["ASTUDIO_SESSION_FILE"]);
  const dataRoot = env["ASTUDIO_DATA_ROOT"];
  if (dataRoot && dataRoot.trim() !== "") push(join(dataRoot, sessionFile));
  // 实测主路径：ProductionDataRoot 指向「AStudio Data」目录，session 在其 userdata 下。
  const runReg = deps.runReg ?? defaultRunReg;
  const regRoot = await runReg("HKCU", "Software\\AStudioStorage", "ProductionDataRoot").catch(() => null);
  if (regRoot) push(join(regRoot, sessionFile));
  const localAppData = env["LOCALAPPDATA"] ?? join(homedir(), "AppData", "Local");
  push(join(localAppData, "Programs", "AStudio Data", sessionFile));
  push(join(homedir(), ".acode", "acode", sessionFile));
  return out;
}

/**
 * 解析 session JSON；缺四件套任一项视为无效（banned 仍解析出来，由 getToken 拒绝）。
 * 返回 null 表示「这个文件不是可用登录态」，由调用方继续尝试下一个候选。
 */
export function parseAstudioSession(raw: unknown, sessionPath?: string): AstudioSession | null {
  if (raw === null || typeof raw !== "object") return null;
  const r = raw as Record<string, unknown>;
  const str = (k: string) => (typeof r[k] === "string" ? String(r[k]) : "");
  const modelBearerToken = str("modelBearerToken");
  const ssoSessionId = str("ssoSessionId");
  // accountId 必须来自 session 自身：Cookie 里的 account_id 不能用 uid 顶替（实测字段名不同）。
  const accountId = str("accountId");
  const token = str("token");
  // 四件套缺一不可：少了 Cookie 就拉不了计费/签到，少了 token 就调不了模型。
  if (!modelBearerToken || !ssoSessionId || !accountId || !token) return null;
  return {
    modelBearerToken,
    ssoSessionId,
    accountId,
    token,
    uid: str("uid") || null,
    banned: r["banned"] === true,
    loginMethod: str("loginMethod") || null,
    loggedInAt: str("loggedInAt") || null,
    mobile: str("mobile") || null,
    sessionPath,
  };
}

/** 去噪读一个候选；找不到/读失败/无效都继续下一个，只有全军覆没才抛错。 */
async function readCandidate(path: string, deps: AstudioAtRestDeps): Promise<AstudioSession | null> {
  try {
    const exists = deps.exists ?? defaultExists;
    if (!(await exists(path))) return null;
    const readText = deps.readText ?? defaultReadText;
    const text = await readText(path);
    const json: unknown = JSON.parse(text);
    return parseAstudioSession(json, path);
  } catch {
    return null;
  }
}

/**
 * 自动发现桌面 session（banned 账号也返回——由 getToken 抛 auth，不在发现阶段静默丢弃）。
 * 抛出 AstudioAtRestError(code="no-session-file") 表示所有候选都不存在/不可解析。
 */
export async function discoverAstudioDesktopAccounts(
  deps: AstudioAtRestDeps = {},
): Promise<AstudioSession[]> {
  const candidates = await astudioSessionCandidates(deps);
  const sessions: AstudioSession[] = [];
  for (const path of candidates) {
    const session = await readCandidate(path, deps);
    if (session !== null) sessions.push(session);
  }
  if (sessions.length === 0) {
    throw new AstudioAtRestError("no-session-file", "未找到可用的 AStudio 桌面 session（注册表 DataRoot / 默认目录都没有）");
  }
  return sessions;
}

/** 供面板/探测复用的单账号便捷函数。 */
export async function discoverAstudioSession(deps: AstudioAtRestDeps = {}): Promise<AstudioSession> {
  const sessions = await discoverAstudioDesktopAccounts(deps);
  return sessions[0]!;
}
