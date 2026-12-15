/**
 * WorkBuddy 桌面端登录态读取(2026-12-02 用户 m16475 要求;参考公开实现
 * dingminhua/dsh-connect-workbuddy 的 `src/at-rest.ts`、syh0119/workbuddy2api 的
 * `tools/get_token.py`、blog.bitefu.net/post/772.html)。
 *
 * 为什么这么绕:WorkBuddy 新版把 accessToken/refreshToken 写成 AES-256-GCM 信封
 * (`{"$wbEncrypted":1,"envelope":"<base64>"}`,信封内 `{suite,keyId,nonce,authTag,ciphertext}`)。
 * 信封的**字段密钥**是客户端构建期内置的,只有 Electron 主进程能取到 —— 所以本模块
 * **不内置任何密钥**,而是用 `ELECTRON_RUN_AS_NODE=1` 调已安装 App 的原生绑定
 * `electron_browser_workbuddy_storage.loggerGet()` 取回 `{atRestSecretKey}`,就地派生
 * 会话密钥并解密;密钥只活在**进程内存**(失败缓存 60s),不落盘、不进日志、不回传前端。
 *
 * 与 `dingminhua` 实现的差异:它把发现到的 token 写到 `$DSH_HOME/.workbuddy-auth.cn.json`
 * 再给网关读;as-one 直接进 adopt → vault,不引入第二真源文件。
 */
import { createDecipheriv, createHash } from "node:crypto";
import { execFileSync, spawnSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { homedir, platform } from "node:os";
import { join } from "node:path";

/** 手工指定 auth 文件(测试/非常规安装)。 */
export const WORKBUDDY_AUTH_FILE_ENV = "WORKBUDDY_AUTH_FILE";
/** 手工指定 WorkBuddy 可执行文件(包里找不到时)。 */
export const WORKBUDDY_APP_EXECUTABLE_ENV = "WORKBUDDY_APP_EXECUTABLE";

/** 信封 AAD 域分隔(与 App 内一致,含结尾 NUL)。 */
const AAD_DOMAIN = Buffer.from("WB-AAD\0", "ascii");
/** field 帧的格式标识。 */
const FORMAT_FIELD = "WBEV1";
/** 帧类型码:field = 2。 */
const FRAMING_CODE_FIELD = 2;
/** 对称方案标识。 */
const SYMMETRIC_SCHEME = "sym-v1";
/** 密钥取回失败缓存(避免每次发现都拉起一次 App)。 */
const AT_REST_KEY_FAILURE_TTL_MS = 60_000;
/** 拉起 App 取密钥的超时。 */
const AT_REST_KEY_TIMEOUT_MS = 10_000;
/**
 * 原生绑定调用源码。与官方实现逐字节一致:取不到时 exitCode=3 并回写错误
 * (`process.exitCode` 之后仍会正常退出,stderr 供诊断)。
 */
const LOGGER_GET_SOURCE =
  "try{process.stdout.write(process._linkedBinding('electron_browser_workbuddy_storage').loggerGet())}" +
  "catch(e){process.exitCode=3;process.stderr.write(String(e&&e.message||e))}";

/** 发现失败原因。 */
export type WorkbuddyAtRestErrorCode =
  | "no-auth-file"
  | "auth-unreadable"
  | "no-app-executable"
  | "key-unavailable"
  | "decrypt-failed";

/** 可读的发现失败(消息直接给面板展示)。 */
export class WorkbuddyAtRestError extends Error {
  readonly code: WorkbuddyAtRestErrorCode;
  constructor(code: WorkbuddyAtRestErrorCode, message: string) {
    super(message);
    this.name = "WorkbuddyAtRestError";
    this.code = code;
  }
}

/** 一条从桌面端 auth 文件读到的账号。 */
export interface WorkbuddyDesktopAccount {
  /** 账号标识:优先解密出的昵称,回退 JWT sub(`d6daadce-…`)。 */
  username: string;
  /**
   * 上游账号 id(auth 文件 `account.uid`;解不出时回退 JWT `sub`)。
   *
   * ⚠️ **必须有它**(2026-12-15 用户报「WorkBuddy 重复导入客户端的账号」):
   * 面板的账号判重(`core/plugin-protocol/login.ts` 的 `accountKeyOf`)只按
   * `uid` / `accountId` 比对 —— 桌面端这条如果不产出 uid,扫码登录同一个账号时
   * 判重必然失败,于是**同一个账号开了两个座位**(实测:桌面端导入的 `1118` 与
   * 扫码登录的 `workbuddy`,两条 access token 的 JWT `sub` 完全相同)。
   *
   * `null` = 上游没给(真读不到);**不等于**「这个账号没有身份」。
   */
  uid: string | null;
  /**
   * 上游 uin(auth 文件 `account.uin`,如 `330134472138`)。
   *
   * 与 {@link uid} 是同一账号的另一个标识维度;作为**兜底判重键**用 ——
   * 有的客户端版本只给 uin 不给 uid(或反之)。
   */
  uin: string | null;
  /**
   * 昵称(auth 文件 `account.nickname` 解密后的值;顶层 `nickname` 是旧字段)。
   *
   * 用途:**展示**。桌面端 auth 文件里 `account.nickname` 有值而顶层
   * `nickname` 可能为空 —— 空昵称会让采纳后的账号行显示成一段无意义的 id。
   * `null` = 上游没给昵称(不是「昵称为空串」)。
   */
  nickname: string | null;
  /** 访问令牌(调用方展示必须脱敏)。 */
  token: string;
  /** 刷新令牌(自动续期用,写 vault 的 refresh_secret)。 */
  refreshToken: string | null;
  /** 区域:auth 文件 `domain` 推导(cn / global)。 */
  region: "cn" | "global";
  /** auth 文件里的 `domain`(如 www.workbuddy.cn)。 */
  domain: string | null;
  /** 访问令牌到期(epoch 毫秒)。 */
  tokenExpiresAtMs: number | null;
  /** 刷新令牌到期(epoch 毫秒)。 */
  refreshExpiresAtMs: number | null;
  /** 来源说明。 */
  source: "workbuddy-desktop-auth";
  /** 一句话来源(展示用)。 */
  hint: string;
}

/** 依赖注入(测试用;生产全部走默认实现)。 */
export interface WorkbuddyAtRestDeps {
  /** 环境变量表,默认 process.env。 */
  env?: Record<string, string | undefined>;
  /** 平台名,默认 process.platform。 */
  platformName?: string;
  /** 读文件,默认 readFileSync(utf8)。 */
  readText?: (path: string) => string;
  /** 跑 App 取密钥,默认 spawnSync + ELECTRON_RUN_AS_NODE。 */
  runApp?: (exe: string, source: string) => { status: number | null; stdout: string; stderr: string };
  /** 文件是否存在,默认 existsSync。 */
  exists?: (path: string) => boolean;
  /** 注册表/路径探测用的 exec,默认 execFileSync。 */
  runReg?: (args: string[]) => string;
}

// ---------------------------------------------------------------------------
// 加密信封(AES-256-GCM + 自描述 AAD)
// ---------------------------------------------------------------------------

/** 大端 uint32。 */
function encodeUint32(value: number): Buffer {
  const buf = Buffer.alloc(4);
  buf.writeUInt32BE(value >>> 0);
  return buf;
}

/** 长度前缀字符串(u32 utf8 字节数 + 字节)。 */
function encodeLengthPrefixed(value: string): Buffer {
  const bytes = Buffer.from(value, "utf8");
  return Buffer.concat([encodeUint32(bytes.length), bytes]);
}

/**
 * field 帧的 AAD transcript:
 * `WB-AAD\0` + [1] + lp('WBEV1') + lp('sym-v1') + u32(suite) + lp(keyId) + [2] + [0] + [0]
 * 末尾两个 [0]:`encodeOptionalUint64(undefined)` + `final === undefined`。
 */
export function fieldAad(keyId: string, suite: number): Buffer {
  return Buffer.concat([
    AAD_DOMAIN,
    Buffer.from([1]),
    encodeLengthPrefixed(FORMAT_FIELD),
    encodeLengthPrefixed(SYMMETRIC_SCHEME),
    encodeUint32(suite),
    encodeLengthPrefixed(keyId),
    Buffer.from([FRAMING_CODE_FIELD]),
    Buffer.from([0]),
    Buffer.from([0]),
  ]);
}

/**
 * 从 `loggerGet()` 的 payload 派生会话密钥。
 * ⚠️ 哈希的是 **base64 字符串本身**,不是解码后字节(与 App 端一致)。
 */
export function deriveAtRestKey(payload: { atRestSecretKey: string }): Buffer {
  return createHash("sha256").update(payload.atRestSecretKey, "utf8").digest();
}

/** 密钥短标识(sha256 hex 前 16 位,与信封 `keyId` 对齐)。 */
export function deriveAtRestKeyId(key: Buffer): string {
  return createHash("sha256").update(key).digest("hex").slice(0, 16);
}

/** 是否为加密字段包装(`{"$wbEncrypted":1,"envelope":"…"}`)。 */
export function isEncryptedFieldWrapper(value: unknown): value is { $wbEncrypted: 1; envelope: string } {
  if (!value || typeof value !== "object") return false;
  const v = value as Record<string, unknown>;
  return v.$wbEncrypted === 1 && typeof v.envelope === "string" && v.envelope.length > 0;
}

/** 信封外形。 */
interface AtRestEnvelope {
  suite?: unknown;
  keyId?: unknown;
  nonce?: unknown;
  authTag?: unknown;
  ciphertext?: unknown;
}

/** 解一个加密字段;`key` 为 `deriveAtRestKey` 的产物。 */
export function openEncryptedField(field: { $wbEncrypted: 1; envelope: string }, key: Buffer): string {
  let env: AtRestEnvelope;
  try {
    env = JSON.parse(Buffer.from(field.envelope, "base64").toString("utf8")) as AtRestEnvelope;
  } catch {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据信封不是合法 base64/JSON");
  }
  const suite = typeof env.suite === "number" ? env.suite : Number(env.suite);
  const keyId = typeof env.keyId === "string" ? env.keyId : "";
  if (!Number.isFinite(suite) || suite !== 1) {
    throw new WorkbuddyAtRestError("decrypt-failed", `不支持的加密套件 suite=${String(env.suite)}`);
  }
  if (!keyId || typeof env.nonce !== "string" || typeof env.authTag !== "string" || typeof env.ciphertext !== "string") {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据信封缺字段(nonce/authTag/ciphertext/keyId)");
  }
  const derivedId = deriveAtRestKeyId(key);
  if (derivedId !== keyId) {
    throw new WorkbuddyAtRestError(
      "decrypt-failed",
      `密钥不匹配(信封 keyId=${keyId},当前 App 派生=${derivedId});WorkBuddy 可能升级过,重启客户端后再试`,
    );
  }
  const nonce = Buffer.from(env.nonce, "base64");
  const tag = Buffer.from(env.authTag, "base64");
  if (nonce.length !== 12 || tag.length !== 16) {
    throw new WorkbuddyAtRestError("decrypt-failed", `信封 nonce/tag 长度异常(${nonce.length}/${tag.length})`);
  }
  try {
    const decipher = createDecipheriv("aes-256-gcm", key, nonce, { authTagLength: 16 });
    decipher.setAAD(fieldAad(keyId, suite));
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(Buffer.from(env.ciphertext, "base64")), decipher.final()]).toString("utf8");
  } catch {
    throw new WorkbuddyAtRestError("decrypt-failed", "凭据解密失败(GCM 校验不过;App 升级换密钥后需重启客户端)");
  }
}

/** 解一个字段:包装就走解密,纯字符串直接返回;其余返回 null。 */
export function openCredentialField(value: unknown, key: Buffer): string | null {
  if (typeof value === "string" && value.trim()) return value.trim();
  if (isEncryptedFieldWrapper(value)) return openEncryptedField(value, key).trim();
  return null;
}

// ---------------------------------------------------------------------------
// auth 文件
// ---------------------------------------------------------------------------

/**
 * auth 文件候选(Windows/macOS;与 syh0119/workbuddy2api 的候选表一致)。
 * 本机实测路径:`%LOCALAPPDATA%\CodeBuddyExtension\Data\Public\auth\workbuddy-desktop.info`。
 */
export function workbuddyAuthFileCandidates(deps: WorkbuddyAtRestDeps = {}): string[] {
  const env = deps.env ?? process.env;
  const explicit = env[WORKBUDDY_AUTH_FILE_ENV]?.trim();
  if (explicit) return [explicit];
  const platformName = deps.platformName ?? platform();
  const home = homedir() ?? "";
  const rel = join("CodeBuddyExtension", "Data", "Public", "auth", "workbuddy-desktop.info");
  const out: string[] = [];
  if (platformName === "win32") {
    const local = env.LOCALAPPDATA?.trim() || (home ? join(home, "AppData", "Local") : "");
    const roaming = env.APPDATA?.trim() || (home ? join(home, "AppData", "Roaming") : "");
    if (local) out.push(join(local, rel));
    if (roaming) out.push(join(roaming, rel));
  } else if (platformName === "darwin") {
    if (home) out.push(join(home, "Library", "Application Support", rel));
  } else if (home) {
    out.push(join(home, ".config", rel));
  }
  if (home) out.push(join(home, ".workbuddy", "auth", "workbuddy-desktop.info"));
  return out.filter((p, i) => out.indexOf(p) === i);
}

/** 第一个存在的 auth 文件;都没有返回 null。 */
export function findWorkbuddyAuthFile(deps: WorkbuddyAtRestDeps = {}): string | null {
  const exists = deps.exists ?? existsSync;
  return workbuddyAuthFileCandidates(deps).find((p) => exists(p)) ?? null;
}

/** auth 文件里的明文/信封字段集合。 */
export interface WorkbuddyAuthFile {
  accessToken?: unknown;
  refreshToken?: unknown;
  nickname?: unknown;
  accountName?: unknown;
  domain?: unknown;
  tokenType?: unknown;
  expiresAt?: unknown;
  refreshExpiresAt?: unknown;
  lastRefreshTime?: unknown;
  sessionState?: unknown;
  [key: string]: unknown;
}

/** 解析 auth 文件文本(容忍外层包一层 `{auth:{…}}`)。 */
export function parseWorkbuddyAuthFile(text: string): WorkbuddyAuthFile {
  let parsed: unknown;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件不是合法 JSON");
  }
  const root = (parsed ?? {}) as Record<string, unknown>;
  const auth = (root.auth ?? root) as WorkbuddyAuthFile;
  // 数组也是 object,必须显式排除(否则 `[]` 会被当成合法空账号)。
  if (!auth || typeof auth !== "object" || Array.isArray(auth)) {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件结构不认识(不是对象)");
  }
  // ⚠️ **身份字段在外层 root 上**(2026-12-15 用户报「重复导入客户端的账号」):
  // 真实桌面端 auth 文件的形状是 `{auth:{…}, account:{uid,uin,nickname,…}}`
  // —— `account` 与 `auth` **平级**,不在 auth 里。这里取 `root.auth` 会把
  // account 整个丢掉 ⇒ 发现阶段产出不了 uid ⇒ 面板判重失败 ⇒ 同一个账号
  // 开了第二个座位。auth 自己没带这些字段时,把 root 上的透传进去。
  for (const key of ["account", "accounts", "allAccounts"] as const) {
    if (auth[key] === undefined && root[key] !== undefined) {
      auth[key] = root[key];
    }
  }
  return auth;
}

/** 读 auth 文件(容忍外层包一层 `{auth:{…}}`)。 */
export function readWorkbuddyAuthFile(path: string, deps: WorkbuddyAtRestDeps = {}): WorkbuddyAuthFile {
  const readText = deps.readText ?? ((p: string) => readFileSync(p, "utf8"));
  let text: string;
  try {
    text = readText(path);
  } catch (err) {
    throw new WorkbuddyAtRestError("auth-unreadable", `读不到 WorkBuddy 登录态文件:${path}(${(err as Error).message})`);
  }
  try {
    return parseWorkbuddyAuthFile(text);
  } catch (err) {
    // 把路径补进消息,否则用户不知道是哪个文件坏了。
    if (err instanceof WorkbuddyAtRestError) {
      throw new WorkbuddyAtRestError(err.code, `${err.message}:${path}`);
    }
    throw err;
  }
}

/** 文件里是否有加密字段(决定要不要拉起 App 取密钥)。 */
export function hasEncryptedFields(auth: WorkbuddyAuthFile): boolean {
  return [auth.accessToken, auth.refreshToken, auth.nickname, auth.accountName].some((v) => isEncryptedFieldWrapper(v));
}

// ---------------------------------------------------------------------------
// App 可执行文件 + 密钥
// ---------------------------------------------------------------------------

/** 默认安装位置候选。 */
function appExeCandidates(env: Record<string, string | undefined>): string[] {
  const home = homedir() ?? "";
  const out: string[] = [];
  const local = env.LOCALAPPDATA?.trim() || (home ? join(home, "AppData", "Local") : "");
  const pf = env.ProgramFiles?.trim() || "";
  const pf86 = env["ProgramFiles(x86)"]?.trim() || "";
  const names = ["WorkBuddy", "WorkBuddy AI"];
  for (const root of [local ? join(local, "Programs") : "", pf, pf86]) {
    if (!root) continue;
    for (const name of names) out.push(join(root, name, "WorkBuddy.exe"));
  }
  return out;
}

/** 从 `reg query` 输出里摘 `DisplayIcon` / `InstallLocation`。 */
export function parseWorkbuddyRegistryPaths(output: string): string[] {
  const out: string[] = [];
  for (const raw of output.split(/\r?\n/)) {
    const line = raw.trim();
    const m = /^(DisplayIcon|InstallLocation)\s+REG_(?:SZ|EXPAND_SZ)\s+(.+)$/i.exec(line);
    if (!m) continue;
    // `"L:\WorkBuddy\WorkBuddy.exe,0"` / `L:\WorkBuddy\WorkBuddy.exe,0` / 裸目录
    const value = m[2].trim().replace(/^"|"$/g, "").replace(/,\s*\d+$/, "");
    if (!value) continue;
    out.push(/\.exe$/i.test(value) ? value : join(value, "WorkBuddy.exe"));
  }
  return out;
}

/**
 * 找 WorkBuddy.exe:env → `%LOCALAPPDATA%\Programs` / `%ProgramFiles%` / `%ProgramFiles(x86)%`
 * → 注册表(HKCU/HKLM/WOW6432Node 的 Uninstall 项,`reg query … /f WorkBuddy`)。
 * 本机实测装在 `L:\WorkBuddy\WorkBuddy.exe`(非默认盘),只能靠注册表命中。
 */
export function findWorkbuddyAppExecutable(deps: WorkbuddyAtRestDeps = {}): string | null {
  const env = deps.env ?? process.env;
  const exists = deps.exists ?? existsSync;
  const platformName = deps.platformName ?? platform();
  const explicit = env[WORKBUDDY_APP_EXECUTABLE_ENV]?.trim();
  if (explicit && exists(explicit)) return explicit;
  if (platformName !== "win32") {
    // macOS/Linux 不在此处枚举(用户可用 WORKBUDDY_APP_EXECUTABLE 指定)。
    return null;
  }
  for (const candidate of appExeCandidates(env)) {
    if (exists(candidate)) return candidate;
  }
  const runReg =
    deps.runReg ??
    ((args: string[]) => {
      try {
        return execFileSync("reg", args, { encoding: "utf8", windowsHide: true, timeout: 8000 });
      } catch {
        return "";
      }
    });
  const keys = [
    "HKCU\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
    "HKLM\\Software\\WOW6432Node\\Microsoft\\Windows\\CurrentVersion\\Uninstall",
  ];
  for (const key of keys) {
    const output = runReg(["query", key, "/s", "/f", "WorkBuddy", "/t", "REG_SZ"]);
    for (const path of parseWorkbuddyRegistryPaths(output)) {
      if (exists(path)) return path;
    }
  }
  return null;
}

/** 密钥缓存(进程内存;失败也缓存 60s)。 */
const keyCache = new Map<string, { key: Buffer | null; failedAtMs: number }>();

/** 清空密钥缓存(测试/App 升级后)。 */
export function clearAtRestKeyCache(): void {
  keyCache.clear();
}

/** 拉起 App 取密钥 payload。 */
export function fetchAtRestKeyPayload(exe: string, deps: WorkbuddyAtRestDeps = {}): { version: number; atRestSecretKey: string } {
  const runApp =
    deps.runApp ??
    ((file: string, source: string) => {
      const r = spawnSync(file, ["-e", source], {
        env: { ...process.env, ELECTRON_RUN_AS_NODE: "1" },
        windowsHide: true,
        timeout: AT_REST_KEY_TIMEOUT_MS,
        encoding: "utf8",
      });
      return { status: r.status, stdout: String(r.stdout ?? ""), stderr: String(r.stderr ?? "") };
    });
  const result = runApp(exe, LOGGER_GET_SOURCE);
  const stdout = (result.stdout ?? "").trim();
  if (result.status !== 0 || !stdout) {
    const detail = (result.stderr || "").trim().slice(0, 200);
    throw new WorkbuddyAtRestError(
      "key-unavailable",
      `WorkBuddy 客户端没给出会话密钥(退出码 ${String(result.status)})${detail ? `:${detail}` : ""}` +
        ";确认 WorkBuddy 已安装且登录过,或用 WORKBUDDY_APP_EXECUTABLE 指定可执行文件",
    );
  }
  let payload: unknown;
  try {
    payload = JSON.parse(stdout);
  } catch {
    throw new WorkbuddyAtRestError("key-unavailable", "WorkBuddy 客户端返回的会话密钥不是合法 JSON");
  }
  const p = (payload ?? {}) as Record<string, unknown>;
  if (p.version !== 1 || typeof p.atRestSecretKey !== "string" || !p.atRestSecretKey) {
    throw new WorkbuddyAtRestError("key-unavailable", "WorkBuddy 会话密钥结构不认识(version/atRestSecretKey 不符)");
  }
  return { version: 1, atRestSecretKey: p.atRestSecretKey };
}

/** 取(App, er, 缓存)会话密钥。 */
export function readAtRestKey(deps: WorkbuddyAtRestDeps = {}): { key: Buffer; exe: string } {
  const exe = findWorkbuddyAppExecutable(deps);
  if (!exe) {
    throw new WorkbuddyAtRestError(
      "no-app-executable",
      "找不到 WorkBuddy 客户端可执行文件(登录态是加密的,必须借客户端自身解密);" +
        "可用 WORKBUDDY_APP_EXECUTABLE 指定 WorkBuddy.exe 路径",
    );
  }
  const now = Date.now();
  const cached = keyCache.get(exe);
  if (cached) {
    if (cached.key) return { key: cached.key, exe };
    if (now - cached.failedAtMs < AT_REST_KEY_FAILURE_TTL_MS) {
      throw new WorkbuddyAtRestError("key-unavailable", "刚才取 WorkBuddy 会话密钥失败,稍后再试(失败缓存 60 秒)");
    }
  }
  try {
    const payload = fetchAtRestKeyPayload(exe, deps);
    const key = deriveAtRestKey(payload);
    keyCache.set(exe, { key, failedAtMs: 0 });
    return { key, exe };
  } catch (err) {
    keyCache.set(exe, { key: null, failedAtMs: now });
    throw err;
  }
}

// ---------------------------------------------------------------------------
// JWT / 区域
// ---------------------------------------------------------------------------

/** 解 JWT payload(base64url);失败返回 null。 */
export function decodeJwtPayload(token: string): Record<string, unknown> | null {
  const parts = token.split(".");
  if (parts.length < 2) return null;
  try {
    const json = Buffer.from(parts[1], "base64url").toString("utf8");
    const parsed = JSON.parse(json);
    return parsed && typeof parsed === "object" ? (parsed as Record<string, unknown>) : null;
  } catch {
    return null;
  }
}

/** 域名 → 区域(与 workbuddy-wire 同口径:cn 域名/无域名算 cn)。 */
export function workbuddyRegionOf(domain: string | null | undefined): "cn" | "global" {
  const d = String(domain ?? "").toLowerCase();
  if (!d) return "cn";
  return /(^|\.)workbuddy\.cn$|(^|\.)codebuddy\.cn$/.test(d) ? "cn" : "global";
}

/** epoch 毫秒归一(接受毫秒/秒/数字字符串)。 */
export function toEpochMsOrNull(value: unknown): number | null {
  if (typeof value === "number" && Number.isFinite(value)) return value > 1e12 ? value : value * 1000;
  if (typeof value === "string" && value.trim()) {
    const n = Number(value.trim());
    return Number.isFinite(n) ? (n > 1e12 ? n : n * 1000) : null;
  }
  return null;
}

// ---------------------------------------------------------------------------
// 发现
// ---------------------------------------------------------------------------

/** 发现选项 = 依赖注入 + 允许直接给 auth 文件路径。 */
export interface WorkbuddyDiscoverOptions extends WorkbuddyAtRestDeps {
  /** 直接指定 auth 文件(测试/调用方已知路径)。 */
  authFile?: string;
}

/**
 * 从已登录的 WorkBuddy 桌面端读出账号。
 * 抛 `WorkbuddyAtRestError`(调用方按 code 决定文案)。
 */
export function discoverWorkbuddyDesktopAccounts(options: WorkbuddyDiscoverOptions = {}): WorkbuddyDesktopAccount[] {
  const exists = options.exists ?? existsSync;
  const authFile = options.authFile?.trim() || findWorkbuddyAuthFile(options);
  if (!authFile) {
    throw new WorkbuddyAtRestError(
      "no-auth-file",
      "未发现 WorkBuddy 本机登录态(已查 %LOCALAPPDATA%\\CodeBuddyExtension\\Data\\Public\\auth\\workbuddy-desktop.info);" +
        "先在 WorkBuddy 客户端登录,或用 WORKBUDDY_AUTH_FILE 指定 auth 文件",
    );
  }
  if (!exists(authFile)) {
    throw new WorkbuddyAtRestError("no-auth-file", `指定的 WorkBuddy 登录态文件不存在:${authFile}`);
  }
  const auth = readWorkbuddyAuthFile(authFile, options);
  let key: Buffer | null = null;
  if (hasEncryptedFields(auth)) {
    key = readAtRestKey(options).key;
  }
  const keyBuffer = key as Buffer;
  const accessToken = openCredentialField(auth.accessToken, keyBuffer);
  if (!accessToken) {
    throw new WorkbuddyAtRestError("auth-unreadable", "WorkBuddy 登录态文件里没有 accessToken(先在客户端登录)");
  }
  const refreshToken = openCredentialField(auth.refreshToken, keyBuffer);
  const nickname = openCredentialField(auth.nickname, keyBuffer) ?? openCredentialField(auth.accountName, keyBuffer);
  const domain = typeof auth.domain === "string" && auth.domain.trim() ? auth.domain.trim() : null;
  const claims = decodeJwtPayload(accessToken);
  const claimSub = claims && typeof claims.sub === "string" ? claims.sub : null;
  const claimNick =
    claims &&
    (typeof claims.nickname === "string"
      ? claims.nickname
      : typeof claims.nick_name === "string"
        ? claims.nick_name
        : typeof claims.name === "string"
          ? claims.name
          : null);
  const username = (nickname ?? claimNick ?? claimSub ?? "").trim() || `workbuddy-${domain ?? "account"}`;
  // ⚠️ **身份字段必须从 `account` 对象里取**(2026-12-15 用户报「WorkBuddy 重复
  // 导入客户端的账号」):桌面端 auth 文件的顶层 `nickname`/`accountName` 常常是空
  // 的(实测顶层 nickname 是加密信封、account 对象里才有真正的 `uid`/`uin`/昵称),
  // 只看顶层 ⇒ 产出不了 uid ⇒ 面板判重失败 ⇒ 同一个账号开了两个座位。
  //
// 读取顺序:auth 文件 `account.uid` → JWT `sub`;uin 只认 `account.uin`。
  // 昵称:auth 文件 `account.nickname`(加密) → 顶层 `nickname`/`accountName`
  // → JWT 的 nickname 族字段。
  const accountObj = (
    auth.account && typeof auth.account === "object" && !Array.isArray(auth.account)
      ? (auth.account as Record<string, unknown>)
      : {}
  );
  const accountUid = typeof accountObj["uid"] === "string" ? accountObj["uid"].trim() : "";
  const accountUin = typeof accountObj["uin"] === "string" ? accountObj["uin"].trim() : "";
  const accountNickname = openCredentialField(accountObj["nickname"], keyBuffer);
  const uid = (accountUid !== "" ? accountUid : (claimSub ?? "").trim()) || null;
  const uin = accountUin !== "" ? accountUin : null;
  const displayNickname =
    (accountNickname ?? "").trim() !== ""
      ? (accountNickname as string).trim()
      : (nickname ?? claimNick ?? "").trim() !== ""
        ? ((nickname ?? claimNick) as string).trim()
        : null;
  const tokenExpiresAtMs =
    toEpochMsOrNull(auth.expiresAt) ??
    (claims && typeof claims.exp === "number" ? claims.exp * 1000 : null);
  const refreshExpiresAtMs = toEpochMsOrNull(auth.refreshExpiresAt);
  const region = workbuddyRegionOf(domain);
  return [
    {
      username,
      uid,
      uin,
      nickname: displayNickname,
      token: accessToken,
      refreshToken,
      region,
      domain,
      tokenExpiresAtMs,
      refreshExpiresAtMs,
      source: "workbuddy-desktop-auth",
      hint:
        `来源:WorkBuddy 桌面端登录态(${authFile}${key ? ",信封已解密" : ",明文"})` +
        `${domain ? `, domain=${domain}` : ""}`,
    },
  ];
}
