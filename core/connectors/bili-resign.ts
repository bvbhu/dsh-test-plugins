/**
 * bili（billion-context）「重签臂」自动可用性判定（用户 m20344 / task-77 定案）。
 *
 * ## 背景
 * CodeArts 出站是 body 级签名（`SDK-HMAC-SHA256`），bili 要压缩就必须重签。
 * task-76 给 as-one 加了 `x-bili-resign*` 两枚头让 bili 能替我们重签；但**手动
 * 开关**不合理，用户要求「发送时检查 bili 状态」。本模块只做**纯判定 + 短缓存**，
 * 所有 IO（读状态文件 / 探 pid / 探端口 / 读 bili 配置）由调用方注入，便于单测。
 *
 * ## 运行期信号
 * bili 在 `<XDG_STATE_HOME 或 ~/.local/state>/billion-context/proxy-origin` 写一份
 * JSON（启动时写一次，**不要用文件 mtime 判活**）。权威存活信号是：
 * `lane==="dsh"` + `pid` 活 + `port` 可连 + `startedAt` 合理。
 *
 * ## ⚠️ 安全前置（比「活着」更强）
 * 光「bili 活着」不等于「bili 会接管这条 CodeArts 请求」：bili 的 `takeoverGate`
 * 先看 `modelEndpointPatterns` 是否声明该 URL，否则按 `attributionOf(ctx)` 归因，
 * 归因不到（as-one 进程内出站通常就是 `none`）会 **directSendOrRefuse**——
 * 而 direct 直发**不会**剥掉我们加的 `x-bili-resign-credential`（base64 SK），
 * 等于把密钥发给华为云。所以当调用方提供 `readConfigFile` 时，本模块**额外要求**
 * bili 配置的 `modelEndpointPatterns` 声明了 CodeArts 域，才判 available。
 * （不提供 `readConfigFile` 时按纯存活判定 —— 只用于单测旧口径。）
 */

/** 判定所需的 IO 注入口（宿主侧实现，core 零宿主依赖）。 */
export interface BiliLivenessProbe {
  /** 读 `proxy-origin` 原文；读不到返回 null（不是错误）。 */
  readOriginFile(): string | null;
  /** pid 是否活着（宿主侧用 `process.kill(pid, 0)`）。 */
  isPidAlive(pid: number): boolean;
  /** 端口是否可连（宿主侧用 `net.connect` + 短超时）。 */
  isPortReachable(host: string, port: number): Promise<boolean>;
  /**
   * 可选：bili 配置文件原文（`~/.config/billion-context/billion-context.json`）。
   * 提供后就要求 `modelEndpointPatterns` 声明了 CodeArts 域（接管前置），否则判不可用。
   */
  readConfigFile?(): string | null;
  /** 可选：CodeArts 域前缀（默认 `https://snap-access.cn-north-4.myhuaweicloud.com`）。 */
  codeartsMatchPrefix?(): string;
}

export interface BiliResignStatus {
  /** 是否可安全加 `x-bili-resign*` 头。 */
  available: boolean;
  /** 判定理由（排障用；**绝不含 launchToken 等敏感值**）。 */
  reason: string;
}

/** 三态开关解析结果。 */
export type BiliResignMode = "auto" | "on" | "off";

/** 默认 CodeArts 域（bili 配置里 `modelEndpointPatterns[].match` 的前缀）。 */
export const DEFAULT_CODEARTS_MATCH = "https://snap-access.cn-north-4.myhuaweicloud.com";

/** 探测结果缓存时长（10–15s；避免每请求做文件 IO + TCP）。 */
export const BILI_RESIGN_CACHE_TTL_MS = 12_000;

let cache: { at: number; result: BiliResignStatus } | null = null;

/** 清空缓存（测试用）。 */
export function resetBiliResignCache(): void {
  cache = null;
}

/** 三态设置：缺省/未知 → auto；`1/true/on` → on；`0/false/off` → off。 */
export function parseBiliResignMode(raw: string | null | undefined): BiliResignMode {
  const v = String(raw ?? "").trim().toLowerCase();
  if (v === "1" || v === "true" || v === "on") return "on";
  if (v === "0" || v === "false" || v === "off") return "off";
  return "auto";
}

function isPositiveInt(v: unknown): v is number {
  return typeof v === "number" && Number.isInteger(v) && v > 0;
}

/** bili 配置里是否把 CodeArts 域声明成 model endpoint（接管前置）。 */
export function configDeclaresCodearts(
  configText: string | null,
  prefix: string = DEFAULT_CODEARTS_MATCH,
): boolean {
  if (configText === null || configText.trim() === "") return false;
  let parsed: unknown;
  try {
    parsed = JSON.parse(configText);
  } catch {
    return false;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return false;
  const patterns = (parsed as Record<string, unknown>)["modelEndpointPatterns"];
  if (!Array.isArray(patterns)) return false;
  return patterns.some((entry) => {
    if (entry === null || typeof entry !== "object" || Array.isArray(entry)) return false;
    const match = (entry as Record<string, unknown>)["match"];
    return typeof match === "string" && match.trim().startsWith(prefix);
  });
}

/** 实际探测（不走缓存）。失败时 `reason` 指明具体哪一条不满足。 */
async function probeBili(
  probe: BiliLivenessProbe,
  now: number,
): Promise<BiliResignStatus> {
  const raw = probe.readOriginFile();
  if (raw === null) {
    return { available: false, reason: "bili proxy-origin 不可读（bili 未安装或未启动）" };
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { available: false, reason: "bili proxy-origin 不是合法 JSON" };
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) {
    return { available: false, reason: "bili proxy-origin 结构异常（非对象）" };
  }
  const obj = parsed as Record<string, unknown>;

  const lane = obj["lane"];
  if (lane !== "dsh") {
    return { available: false, reason: `bili lane=${String(lane)}（非 dsh，非本进程 lane）` };
  }

  const pid = obj["pid"];
  if (!isPositiveInt(pid)) {
    return { available: false, reason: "bili proxy-origin 缺有效 pid" };
  }
  if (!probe.isPidAlive(pid)) {
    return { available: false, reason: `bili pid ${pid} 不存活` };
  }

  const startedAt = obj["startedAt"];
  if (startedAt !== undefined) {
    if (
      typeof startedAt !== "number" ||
      !Number.isFinite(startedAt) ||
      startedAt <= 0 ||
      startedAt > now + 60_000
    ) {
      return { available: false, reason: "bili startedAt 不合理（缺/非法/未来时间）" };
    }
  }

  const port = obj["port"];
  if (!isPositiveInt(port) || port > 65_535) {
    return { available: false, reason: "bili proxy-origin 缺有效 port（1..65535）" };
  }
  const host = typeof obj["host"] === "string" && obj["host"].trim() !== "" ? obj["host"] : "127.0.0.1";
  const reachable = await probe.isPortReachable(host, port);
  if (!reachable) {
    return { available: false, reason: `bili 代理 ${host}:${port} 不可连` };
  }

  // 安全前置：接管必须成立（否则 direct 直发会把 base64 SK 发给上游）。
  if (probe.readConfigFile !== undefined) {
    const prefix = probe.codeartsMatchPrefix?.() ?? DEFAULT_CODEARTS_MATCH;
    if (!configDeclaresCodearts(probe.readConfigFile(), prefix)) {
      return {
        available: false,
        reason:
          "bili 在跑，但 bili 配置未用 modelEndpointPatterns 声明 CodeArts 域 —— takeover 不成立，直发会泄漏 SK，保持不加头",
      };
    }
  }

  return { available: true, reason: `bili 在跑（lane=dsh pid=${pid} ${host}:${port}）` };
}

/**
 * 判定 bili 重签臂是否可用（带 10–15s 缓存；失败结果也缓存）。
 *
 * @param probe IO 注入
 * @param now   注入时钟（测试/缓存 TTL 用）
 */
export async function biliResignAvailable(
  probe: BiliLivenessProbe,
  now: number = Date.now(),
): Promise<BiliResignStatus> {
  if (cache !== null && now - cache.at < BILI_RESIGN_CACHE_TTL_MS) return cache.result;
  const result = await probeBili(probe, now);
  cache = { at: now, result };
  return result;
}

/**
 * 三态开关 → 最终是否加头。
 *
 * - `on`  → 强制加（**不探测**，调试逃生口，有 SK 直发风险）；
 * - `off` → 强制不加（**不探测**，逃生口）；
 * - `auto`（缺省）→ 走 {@link biliResignAvailable} 自动探测。
 */
export async function resolveBiliResign(
  rawSetting: string | null | undefined,
  probe: BiliLivenessProbe,
  now: number = Date.now(),
): Promise<BiliResignStatus & { mode: BiliResignMode }> {
  const mode = parseBiliResignMode(rawSetting);
  if (mode === "on") return { available: true, reason: "强制开（codearts.bili_resign=1，不探测）", mode };
  if (mode === "off") return { available: false, reason: "强制关（codearts.bili_resign=0，不探测）", mode };
  const status = await biliResignAvailable(probe, now);
  return { ...status, mode };
}
