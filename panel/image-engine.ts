/**
 * 出站图片压缩的**运行时引擎探测**（用户 2026-12-01 定案）。
 *
 * 背景：`src/image-compress.ts` 的编码器是**依赖注入**的 —— 生产环境动态
 * `import("jimp")`，宿主 profile 没装就 fail-open 原样发送。这件事以前只在
 * 日志里 warn 一次，用户在设置页看不到，于是「图片压缩开着但没生效」完全不可见。
 * 这里补一个只读探测，供设置页「图片压缩」卡显示引擎状态。
 *
 * 三个约束：
 * 1. **不能拖慢设置页首屏**：探测带超时（缺省 1.5s），超时按「不可用」处理；
 * 2. **只探一次**：结果（含失败）缓存在模块级，后续调用直接复用；
 * 3. **不新增依赖**：和 image-compress 一样用变量拼说明符，绕开 tsc 解析，
 *    本仓库没装 jimp 也能编译/测试。
 *
 * @module main/panel-image-engine
 */

/** 设置页展示用的引擎状态。 */
export interface ImageEngineStatus {
  /** 宿主是否提供了可用的图片编解码器（jimp）。 */
  available: boolean;
  /** 可用时的引擎标识（当前只有 "jimp"）；不可用时为 null。 */
  engine: "jimp" | null;
  /** 探测失败原因（不可用时给页面做 title 提示；可用时为 null）。 */
  error: string | null;
}

const UNAVAILABLE_REASON = "宿主未提供 jimp";

/** 缺省超时：设置页首屏等不了更久，探测失败也不该让页面卡住。 */
export const IMAGE_ENGINE_PROBE_TIMEOUT_MS = 1500;

let cached: Promise<ImageEngineStatus> | null = null;
/** 探测完成后的读数（缓存给同步快路径用；null = 还没探完）。 */
let resolved: ImageEngineStatus | null = null;

/**
 * jimp 模块命名空间 → 是否可用。
 *
 * 与 `src/image-compress.ts` 的 `jimpCodecFromModule` 同口径：v1 导出
 * `default`/`Jimp`，v2 导出 `Jimp`；两者都不是函数就视为不可用
 * （「装了包但 API 不对」和「没装」对用户是同一件事：压缩不会发生）。
 */
export function jimpAvailable(mod: unknown): boolean {
  if (mod === null || typeof mod !== "object") return false;
  const ns = mod as Record<string, unknown>;
  if (typeof ns["default"] === "function") return true;
  return typeof ns["Jimp"] === "function";
}

/** 单次探测（可注入 importer，便于测试两种分支）。 */
export async function probeImageEngine(options?: {
  load?: () => Promise<unknown>;
  timeoutMs?: number;
}): Promise<ImageEngineStatus> {
  const timeoutMs = options?.timeoutMs ?? IMAGE_ENGINE_PROBE_TIMEOUT_MS;
  const load = options?.load ?? (async (): Promise<unknown> => {
    // 变量拼说明符：宿主 profile 里有 jimp，本仓库没有 → 绕开静态解析。
    const specifier = "jimp";
    return await import(/* @vite-ignore */ specifier);
  });
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    const mod = await Promise.race([
      load(),
      new Promise<never>((_resolve, reject) => {
        timer = setTimeout(() => reject(new Error(`探测超时（${timeoutMs}ms）`)), timeoutMs);
      }),
    ]);
    if (!jimpAvailable(mod)) {
      return { available: false, engine: null, error: `${UNAVAILABLE_REASON}（模块已加载但 API 不匹配）` };
    }
    return { available: true, engine: "jimp", error: null };
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    return { available: false, engine: null, error: message === "" ? UNAVAILABLE_REASON : message };
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/**
 * 设置页用的缓存探测：**整个进程只探一次**（含失败），避免每次打开设置页都
 * 去 import 一遍。缓存是 Promise，并发调用共享同一次探测；落地时同时记下
 * 同步读数，供页面走快路径。
 */
export function imageEngineStatus(): Promise<ImageEngineStatus> {
  if (cached === null) {
    cached = probeImageEngine().then((status) => {
      resolved = status;
      return status;
    });
  }
  return cached;
}

/**
 * 预热（fire-and-forget）：面板域创建时调一次，用户打开设置页时通常已有结果。
 * 不 await、不抛错 —— 探测失败就是「不可用」，不影响任何其它逻辑。
 */
export function warmImageEngineStatus(): void {
  void imageEngineStatus().catch(() => undefined);
}

/** 已探测完的同步读数；还没探完 → null（页面先不画状态，绝不阻塞）。 */
export function imageEngineStatusIfReady(): ImageEngineStatus | null {
  return resolved;
}

/**
 * 给设置页用的**有界等待**读数（用户 2026-12-01 定案：别阻塞首屏）。
 * - 探测已完成 → 直接返回（同步快路径）；
 * - 未完成 → 最多等 `budgetMs`，超时就返回 null，探测在后台继续，下次打开可见。
 * 失败/超时本身在 probeImageEngine 里已经折算成 available:false。
 *
 * `probe` 只在测试里传（走一次性探测，不碰进程缓存）。
 */
export async function settleImageEngineStatus(
  budgetMs = 300,
  probe?: () => Promise<ImageEngineStatus>,
): Promise<ImageEngineStatus | null> {
  const ready = resolved;
  if (probe === undefined && ready !== null) return ready;
  const pending = probe === undefined ? imageEngineStatus() : probe();
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    return await Promise.race([
      pending,
      new Promise<null>((resolve) => {
        timer = setTimeout(() => resolve(null), budgetMs);
      }),
    ]);
  } finally {
    if (timer !== undefined) clearTimeout(timer);
  }
}

/** 测试用：清空缓存（生产代码不要调）。 */
export function resetImageEngineStatusCache(): void {
  cached = null;
  resolved = null;
}
