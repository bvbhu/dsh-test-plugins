/**
 * 出站图片压缩（用户 2026-12-01 定案）—— PNG/BMP/WebP → JPEG 固定流程。
 *
 * ## 背景：为什么需要这一步
 * bili 渠道对请求体有 **8 MiB 直送闸门**，超了直接被拒；而 as-one 自己**不做**
 * 图片折叠/占位（用户已定案不做，避免与 bili 的占位机制互相干扰）。折中办法是：
 * 请求发往签名上游之前，把内联图片（data URL）就地转小 —— **只对 CodeArts 固定
 * 开启，参数写死在代码里**（用户 2026-12-13 定案：设置页不再暴露这三项，避免
 * 「改了不懂、坏了难查」）。其它渠道不压缩。
 *
 * ## 固定流程
 * 1. 解码（png / jpeg / bmp / webp）
 * 2. **PNG/BMP/WebP → JPEG**（固定流程；本来就是 JPEG 的只重压，不改格式）
 * 3. **绝不降分辨率**（用户 2026-12-25 定案「坐标按截图像素算，分辨率不可变」）：
 *    CUA 按原始截图像素坐标操作，缩放会让坐标错位；`maxDim` 为
 *    `Number.MAX_SAFE_INTEGER`（永不触发 fit-inside），输出宽高与原图完全一致
 * 4. JPEG 质量阶梯 [0.85, 0.7, 0.55, 0.4]，逐步试到「更小」为止
 * 5. **只保留更小的**：不省 20% 以上就原样返回（避免小图反而变大）
 * 6. 任何失败 → 原样返回 + warn 一次（**fail-open**，绝不阻断请求）
 *
 * ## 字节预算
 * 压完所有图若总量仍 > `IMAGE_COMPRESS_DEFAULTS.maxTotalBytes`（写死 6 MiB，比 bili
 * 的 8 MiB 留余量）：按**图片体积降序**继续压，**只允许降 JPEG 质量**
 * （同分辨率 0.4 → 0.3 → 0.25），直到达标或到底；到底仍超 → warn 并放行
 * （bili 会拒，但至少尽力）。**绝不降尺寸、不删图、不占位**（用户定案）。
 *
 * ## 依赖
 * 不新增 npm 依赖：编码器走**依赖注入**，生产环境动态 import 宿主 profile 里
 * 已有的 `jimp`；缺失/抛错一律 fail-open 原样返回。测试注入假编码器。
 */

import { CODEARTS_IMAGE_COMPRESS } from "@as-one/core/src/connectors/codearts.js";

/** 一次压缩任务里单个图片的编解码能力（可注入，便于测试）。 */
export interface ImageCodec {
  /**
   * 解码 → 同分辨率编码 JPEG（不降分辨率，maxDim 保留作接口兼容）。
   * 返回 null 表示该格式不支持/解码失败（调用方 fail-open 原样返回）。
   */
  transcodeToJpeg(
    bytes: Uint8Array,
    mimeType: string,
    opts: { maxDim: number; quality: number },
  ): Promise<{ bytes: Uint8Array; width: number; height: number } | null>;
}

/** 压缩参数。 */
export interface ImageCompressOptions {
  /** 编码器；`null` = 明确禁用（测试/降级），`undefined` = 走动态 import。 */
  codec?: ImageCodec | null;
  /** 最长边上限（缺省 Number.MAX_SAFE_INTEGER = 永不缩放）。 */
  maxDim?: number;
  /** 单次请求图片总量预算（字节，缺省 6 MiB）。 */
  maxTotalBytes?: number;
  /** 日志（info 一行 / warn 一次）。 */
  logger?: { info?(message: string): void; warn?(message: string): void };
}

/** 缺省参数（与 docs/image-compress-task.md 对齐）。 */
export const IMAGE_COMPRESS_DEFAULTS = {
  /** 永不缩放（2026-12-25 用户定案：坐标按截图像素算，分辨率不可变）。 */
  maxDim: CODEARTS_IMAGE_COMPRESS.maxDim,
  /** 质量阶梯：从好到差逐个试。 */
  qualities: [0.85, 0.7, 0.55, 0.4] as const,
  /** 单次请求图片总量预算 6 MiB（低于 bili 8 MiB 闸门，留余量）。 */
  maxTotalBytes: CODEARTS_IMAGE_COMPRESS.maxTotalBytes,
  /** 省不到 20% 就不换（避免小图变大 / 无意义的质量损失）。 */
  minSavingRatio: 0.2,
  /** 预算超限后的二次压缩档位：**只降 JPEG 质量，同分辨率**（绝不降尺寸）。 */
  tightQualities: [0.4, 0.3, 0.25] as const,
};

/**
 * 单请求出站图片张数的「提示」阈值（2026-12-06）。
 *
 * **仅用于日志提示，不影响出站内容** —— 不删图、不截断、不占位（用户定案：
 * 「仅压缩体积，不删除」）。超过它只 warn 一行，方便排查「图片过多导致上游 400」；
 * 这个数字不是上限，也没有任何配置键。
 */
export const IMAGE_COUNT_WARN_THRESHOLD = 20;

/** 支持压缩的 data URL 前缀（其它一律不处理）。 */
const DATA_URL_RE = /^data:image\/(png|jpeg|jpg|webp|bmp);base64,(.*)$/is;

/** 解析 data URL → { mediaType, bytes }；公网 URL / 非图片 / 非法 base64 → null。 */
export function parseDataUrl(url: string): { mediaType: string; base64: string; bytes: Uint8Array } | null {
  const m = DATA_URL_RE.exec(String(url ?? "").trim());
  if (!m) return null;
  const mediaType = `image/${m[1].toLowerCase() === "jpg" ? "jpeg" : m[1].toLowerCase()}`;
  const base64 = m[2].replace(/\s+/g, "");
  if (base64 === "") return null;
  let bytes: Uint8Array;
  try {
    bytes = new Uint8Array(Buffer.from(base64, "base64"));
  } catch {
    return null;
  }
  if (bytes.byteLength === 0) return null;
  return { mediaType, base64, bytes };
}

/** 字节数 → JPEG data URL。 */
export function toJpegDataUrl(bytes: Uint8Array): string {
  return `data:image/jpeg;base64,${Buffer.from(bytes).toString("base64")}`;
}

/**
 * 渠道是否启用压缩：**写死只对 CodeArts 开**（用户 2026-12-13 定案）。
 *
 * 以前这里读 `image.compress.<channel>` 设置；设置页撤掉后不再有读取口，
 * 直接把判据写进连接器路径 —— 少一条「设置改了但没人读」的死开关。
 */
export function channelEnabled(channel: string): boolean {
  return CODEARTS_IMAGE_COMPRESS.enabled && channel === "codearts";
}

/** 硬编码的压缩参数（设置页不再暴露；改这里即可，别再加设置键）。 */
export function imageCompressDefaults(): { maxDim: number; maxTotalBytes: number } {
  return {
    maxDim: CODEARTS_IMAGE_COMPRESS.maxDim,
    maxTotalBytes: CODEARTS_IMAGE_COMPRESS.maxTotalBytes,
  };
}

/** fit-inside：最长边缩到 ≤ maxDim（不放大；缺省 maxDim 为 MAX_SAFE_INTEGER，永不缩放）。 */
export function fitInside(
  width: number,
  height: number,
  maxDim: number,
): { width: number; height: number; scaled: boolean } {
  const longest = Math.max(width, height);
  if (!(longest > maxDim) || longest <= 0) return { width, height, scaled: false };
  const ratio = maxDim / longest;
  return {
    width: Math.max(1, Math.round(width * ratio)),
    height: Math.max(1, Math.round(height * ratio)),
    scaled: true,
  };
}

/**
 * 动态加载宿主 profile 里已有的 jimp（缺失 → null，绝不装依赖）。
 *
 * ⚠️ **jimp v1 与 v2 的 API 契约完全不同**（实机 jimp 1.6.1 核对，2026-12-01）：
 * - v1（当前宿主）：**没有** `image.getBufferAsync()`、**没有** `image.quality()`；
 *   质量要作为编码参数传：`image.getBuffer("image/jpeg", { quality: 0..100 })`；
 *   同步返回 Promise（`await` 即可）。`resize({w,h})` 可用。
 * - v2（老版本）：`image.quality(n)` + `await image.getBufferAsync(mime)`。
 *
 * 早期实现只写了 v2 那一套，每张图都在 codec 内部抛错被 catch 成 null →
 * **压缩永远静默失效**（表面上一切正常）。所以这里按能力探测分派，两种都支持。
 */
async function loadJimpCodec(): Promise<ImageCodec | null> {
  try {
    // 用变量拼说明符，绕开 tsc 的模块解析（宿主 profile 里有该包，本仓库没装）。
    const specifier = "jimp";
    const mod = (await import(/* @vite-ignore */ specifier)) as unknown as Record<string, unknown>;
    return jimpCodecFromModule(mod);
  } catch {
    return null; // jimp 不存在（宿主 profile 没装）→ fail-open
  }
}

/**
 * jimp 模块命名空间 → 编码器（**导出仅为可测**：单测注入假模块即可覆盖
 * v1/v2 两种 API 形态，不必安装真实 jimp）。
 */
export function jimpCodecFromModule(mod: Record<string, unknown> | undefined): ImageCodec | null {
  const maybeDefault = mod?.["default"];
  const candidate = typeof maybeDefault === "function" ? maybeDefault : mod?.["Jimp"];
  if (typeof candidate !== "function") return null;
  const Jimp = candidate as unknown as JimpCtor;
  // v1 从模块命名空间取 JimpMime.jpeg（"image/jpeg"）；v2 用 Jimp.MIME_JPEG。
  const mimeModule = mod?.["JimpMime"] as { jpeg?: unknown } | undefined;
  const jpegMime =
    (typeof mimeModule?.jpeg === "string" ? mimeModule.jpeg : undefined) ??
    (Jimp as unknown as { MIME_JPEG?: string }).MIME_JPEG ??
    "image/jpeg";
  return {
    async transcodeToJpeg(bytes, _mimeType, opts) {
      try {
        const image = await Jimp.read(Buffer.from(bytes));
        const w = Number(image.bitmap?.width ?? 0);
        const h = Number(image.bitmap?.height ?? 0);
        if (w <= 0 || h <= 0) return null;
        // 2026-12-25 定案：绝不降分辨率，仅当调用方显式给出小于原图最长边的
        // maxDim 时才 resize（生产默认 MAX_SAFE_INTEGER，恒不触发）。
        const target = fitInside(w, h, opts.maxDim);
        const out =
          target.scaled && typeof image.resize === "function"
            ? image.resize({ w: target.width, h: target.height })
            : image;
        const quality = Math.round(opts.quality * 100);
        let buf: Buffer | Uint8Array | undefined;
        if (typeof out.getBuffer === "function") {
          // jimp v1：质量走编码选项。
          buf = await out.getBuffer(jpegMime, { quality });
        } else if (typeof out.getBufferAsync === "function") {
          // jimp v2：先设质量再编码。
          if (typeof out.quality === "function") out.quality(quality);
          buf = await out.getBufferAsync(jpegMime);
        }
        if (buf === undefined) return null;
        const outBytes = new Uint8Array(buf);
        if (outBytes.byteLength === 0) return null;
        return {
          bytes: outBytes,
          width: Number(out.bitmap?.width ?? w),
          height: Number(out.bitmap?.height ?? h),
        };
      } catch {
        // 单个格式解码失败（如 bmp 插件缺失）→ null，调用方原样返回。
        return null;
      }
    },
  };
}

/** jimp 的最小结构投影（宿主包没有类型，这里只描述用到的成员；v1/v2 取并集）。 */
interface JimpImage {
  bitmap?: { width?: number; height?: number; data?: unknown };
  resize?(opts: { w: number; h: number }): JimpImage;
  /** jimp v2。 */
  quality?(n: number): JimpImage;
  /** jimp v1：`getBuffer(mime, opts)`，质量走 opts。 */
  getBuffer?(mime: string, opts?: { quality?: number }): Promise<Buffer> | Buffer;
  /** jimp v2。 */
  getBufferAsync?(mime: string): Promise<Buffer>;
}
interface JimpCtor {
  read(source: Buffer): Promise<JimpImage>;
  MIME_JPEG?: string;
}

/** 单图压缩结果。 */
export interface SingleCompressResult {
  /** 压缩后的 data URL（未压缩 = 原样）。 */
  url: string;
  /** 是否真的换了。 */
  compressed: boolean;
  beforeBytes: number;
  afterBytes: number;
}

/**
 * 压缩单个 data URL。
 *
 * - 非图片 / 非 base64 / 公网 URL → 原样返回（compressed:false）；
 * - 编码器缺失或抛错 → 原样返回（fail-open）；
 * - 压完不省 20% → 原样返回（避免小图变大）。
 */
export async function compressDataUrl(
  url: string,
  opts: ImageCompressOptions = {},
): Promise<SingleCompressResult> {
  const original = String(url ?? "");
  const parsed = parseDataUrl(original);
  if (!parsed) return { url: original, compressed: false, beforeBytes: 0, afterBytes: 0 };
  const beforeBytes = parsed.bytes.byteLength;

  const codec = opts.codec === undefined ? await loadJimpCodec() : opts.codec;
  if (!codec) {
    // 单图入口同样让「不可用」可见（同样按 logger 去重，不会与批量入口重复刷）。
    warnJimpUnavailableOnce(opts.logger);
    return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }

  const maxDim = opts.maxDim ?? IMAGE_COMPRESS_DEFAULTS.maxDim;
  let best: { bytes: Uint8Array } | null = null;
  for (const quality of IMAGE_COMPRESS_DEFAULTS.qualities) {
    let out: { bytes: Uint8Array } | null = null;
    try {
      out = await codec.transcodeToJpeg(parsed.bytes, parsed.mediaType, { maxDim, quality });
    } catch {
      out = null; // 编码器抛错 → 当作这次尝试失败
    }
    if (!out || out.bytes.byteLength === 0) continue;
    if (best === null || out.bytes.byteLength < best.bytes.byteLength) best = out;
    // 达到「省 20% 以上」就停（质量优先于极限体积）。
    if (out.bytes.byteLength <= beforeBytes * (1 - IMAGE_COMPRESS_DEFAULTS.minSavingRatio)) break;
  }

  if (best === null) return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  const afterBytes = best.bytes.byteLength;
  if (afterBytes > beforeBytes * (1 - IMAGE_COMPRESS_DEFAULTS.minSavingRatio)) {
    // 不省 20%：原样返回（小图压缩往往反而变大）。
    return { url: original, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }
  return { url: toJpegDataUrl(best.bytes), compressed: true, beforeBytes, afterBytes };
}

/** 请求里一个内联图片块的位置。 */
interface ImageSlot {
  /** 该块的原始 URL。 */
  url: string;
  /** 写回用的 setter。 */
  apply(next: string): void;
}

/** 收集 request 里所有 image_url 块（messages + blocks，按 URL 去重压缩、分别写回）。 */
function collectImageSlots(request: unknown): ImageSlot[] {
  const slots: ImageSlot[] = [];
  if (!request || typeof request !== "object") return slots;
  const visit = (content: unknown): void => {
    if (!Array.isArray(content)) return;
    for (const part of content) {
      if (!part || typeof part !== "object") continue;
      const p = part as { type?: unknown; image_url?: { url?: unknown } };
      if (p.type !== "image_url") continue;
      const url = p.image_url?.url;
      if (typeof url !== "string" || url === "") continue;
      slots.push({
        url,
        apply: (next: string) => {
          p.image_url = { ...(p.image_url ?? {}), url: next };
        },
      });
    }
  };
  const req = request as {
    messages?: Array<{ content?: unknown }>;
    /**
     * ⚠️ Messages 线族的 `blocks` 是**对象**（`{messages:[...]}`，见 core/wire/anthropic.ts
     * 的 BlockRequest），不是数组 —— 早期实现按数组遍历会在每次带图请求上抛
     * 「object is not iterable」，被外层 fail-open 吞掉后静默不压缩。
     */
    blocks?: { messages?: Array<{ content?: unknown }> } | Array<{ content?: unknown }>;
  };
  for (const m of Array.isArray(req.messages) ? req.messages : []) visit(m?.content);
  const blockMessages = Array.isArray(req.blocks) ? req.blocks : req.blocks?.messages;
  for (const b of Array.isArray(blockMessages) ? blockMessages : []) visit(b?.content);
  return slots;
}

/** 一次请求的压缩统计（供调用方打一行 info）。 */
export interface CompressStats {
  /** 真的被替换的图片张数。 */
  count: number;
  /** 压缩前总字节（只统计参与压缩的 image_url 块）。 */
  before: number;
  /** 压缩后总字节。 */
  after: number;
}

/**
 * 「宿主没提供 jimp」的提示只打一次（用户 2026-12-01 定案：不可用要**运行时可见**，
 * 但不能每条带图请求刷一行 —— 那是纯噪音）。
 *
 * 去重口径：按 logger 实例记（WeakSet）。生产环境传的是全局 `console`，
 * 等价于「进程内只打一次」；测试各用各的 logger 替身，互不影响。
 * 没传 logger 时退回模块级布尔（同一进程也只打一次）。
 */
const jimpWarnedLoggers = new WeakSet<object>();
let jimpWarnedWithoutLogger = false;

/** 文案固定（用户定稿），便于用户在日志里搜。 */
export const JIMP_UNAVAILABLE_WARNING =
  "[as-one] 出站图片压缩不可用：宿主未提供 jimp，图片将原样发送";

/** 首次（按 logger 去重）提示 jimp 不可用；后续调用静默。 */
function warnJimpUnavailableOnce(logger: ImageCompressOptions["logger"]): void {
  if (logger !== undefined && typeof logger === "object") {
    if (jimpWarnedLoggers.has(logger)) return;
    jimpWarnedLoggers.add(logger);
  } else {
    if (jimpWarnedWithoutLogger) return;
    jimpWarnedWithoutLogger = true;
  }
  logger?.warn?.(JIMP_UNAVAILABLE_WARNING);
}

/**
 * 压缩请求里的所有内联图片（**就地替换**），并按字节预算做二次压缩。
 *
 * 预算细节：压完仍超 `maxTotalBytes` → 按当前体积降序再压，**只降 JPEG 质量**
 * （同分辨率 0.4 → 0.3 → 0.25），每轮重算总量，达标即停；到底仍超 → warn 一次后放行。
 * 2026-12-25 用户定案「坐标按截图像素算，分辨率不可变」：绝不降尺寸。
 */
export async function compressRequestImages<T>(
  request: T,
  opts: ImageCompressOptions & { channel?: string } = {},
): Promise<{ request: T; stats: CompressStats }> {
  const stats: CompressStats = { count: 0, before: 0, after: 0 };
  const slots = collectImageSlots(request);
  if (slots.length === 0) return { request, stats };

  // 张数偏高只提示（用户定案：仅压缩体积、绝不删图），先于渠道开关判断，
  // 因为「出站图片张数」与是否启用压缩无关，本身就是可能触发上游 400 的线索。
  if (slots.length > IMAGE_COUNT_WARN_THRESHOLD) {
    opts.logger?.warn?.(
      `[as-one] 出站图片张数偏高：本次 ${slots.length} 张（无上限，仅提示）`,
    );
  }

  // 渠道开关：调用方没给 channel 时按「已决定要压」（由调用方判定）。
  if (opts.channel !== undefined && !channelEnabled(opts.channel)) return { request, stats };

  const codec = opts.codec === undefined ? await loadJimpCodec() : opts.codec;
  if (!codec) {
    // 宿主没提供 jimp（或显式禁用）：首次 warn 让「不可用」在运行时可见，
    // 之后静默 —— 行为仍是 fail-open，请求原样发出。
    warnJimpUnavailableOnce(opts.logger);
    return { request, stats };
  }

  const maxTotalBytes = opts.maxTotalBytes ?? IMAGE_COMPRESS_DEFAULTS.maxTotalBytes;
  const maxDim = opts.maxDim ?? IMAGE_COMPRESS_DEFAULTS.maxDim;

  // 每个槽的「当前生效 URL 与字节数」——预算阶段要按真实体积排序，
  // 并基于**当前**体积算总量（不能拿原始体积做减法，否则会重复计数）。
  const current = slots.map((slot) => ({
    slot,
    originalUrl: slot.url,
    originalBytes: parseDataUrl(slot.url)?.bytes.byteLength ?? 0,
    bytes: parseDataUrl(slot.url)?.bytes.byteLength ?? 0,
  }));

  /** 同一个原始 URL 只压一次（messages 与 blocks 可能是同一张图）。 */
  const cache = new Map<string, SingleCompressResult>();
  const compressOnce = async (url: string, dim: number): Promise<SingleCompressResult> => {
    const cached = cache.get(url);
    if (cached) return cached;
    const result = await compressDataUrl(url, { codec, maxDim: dim });
    cache.set(url, result);
    return result;
  };

  try {
    // ── 第一轮：同分辨率 + 质量阶梯 ──
    for (const entry of current) {
      const result = await compressOnce(entry.originalUrl, maxDim);
      if (result.compressed) {
        entry.slot.apply(result.url);
        entry.bytes = result.afterBytes;
      }
    }

    // ── 预算二次压缩：按当前体积降序，**只降质量不降尺寸**，达标即停 ──
    let total = current.reduce((sum, c) => sum + c.bytes, 0);
    if (total > maxTotalBytes) {
      const order = [...current].sort((a, b) => b.bytes - a.bytes);
      for (const quality of IMAGE_COMPRESS_DEFAULTS.tightQualities) {
        if (total <= maxTotalBytes) break;
        for (const entry of order) {
          if (total <= maxTotalBytes) break;
          // 二次压缩始终从**原图**重压（对已压过的图再压会累积画质损失）。
          const extra = await compressWith(entry.originalUrl, {
            codec,
            maxDim,
            quality,
          });
          if (!extra.compressed || extra.afterBytes >= entry.bytes) continue;
          entry.slot.apply(extra.url);
          total -= entry.bytes - extra.afterBytes;
          entry.bytes = extra.afterBytes;
        }
      }
    }

    // 统计：按唯一原图计张数与体积（同一张图出现多次只算一次）。
    const unique = new Map<string, { before: number; after: number }>();
    for (const entry of current) {
      if (entry.originalBytes === 0) continue;
      const prev = unique.get(entry.originalUrl);
      if (prev === undefined) unique.set(entry.originalUrl, { before: entry.originalBytes, after: entry.bytes });
      else prev.after = Math.min(prev.after, entry.bytes);
    }
    stats.count = [...unique.values()].filter((v) => v.after < v.before).length;
    stats.before = [...unique.values()].reduce((sum, v) => sum + v.before, 0);
    stats.after = [...unique.values()].reduce((sum, v) => sum + v.after, 0);

    if (total > maxTotalBytes) {
      opts.logger?.warn?.(
        `[as-one] 图片压缩后仍超预算（${(total / 1024 / 1024).toFixed(1)} MiB > ${(maxTotalBytes / 1024 / 1024).toFixed(1)} MiB），已尽力，原样放行`,
      );
    }
    if (stats.count > 0) {
      opts.logger?.info?.(
        `[as-one] 出站图片压缩 ${stats.count} 张：${(stats.before / 1024).toFixed(0)} KiB → ${(stats.after / 1024).toFixed(0)} KiB`,
      );
    }
  } catch (err) {
    // fail-open：任何异常都原样放行（已替换的块保持已替换，不影响请求发出）。
    opts.logger?.warn?.(
      `[as-one] 图片压缩失败（fail-open，原样发送）：${err instanceof Error ? err.message : String(err)}`,
    );
  }
  return { request, stats };
}

/** 指定质量压一次（预算二次压缩用，不套 20% 规则）。 */
async function compressWith(
  url: string,
  opts: { codec: ImageCodec; maxDim: number; quality: number },
): Promise<SingleCompressResult> {
  const parsed = parseDataUrl(url);
  if (!parsed) return { url, compressed: false, beforeBytes: 0, afterBytes: 0 };
  const beforeBytes = parsed.bytes.byteLength;
  try {
    const out = await opts.codec.transcodeToJpeg(parsed.bytes, parsed.mediaType, {
      maxDim: opts.maxDim,
      quality: opts.quality,
    });
    if (!out || out.bytes.byteLength === 0) {
      return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
    }
    if (out.bytes.byteLength >= beforeBytes) {
      return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
    }
    return { url: toJpegDataUrl(out.bytes), compressed: true, beforeBytes, afterBytes: out.bytes.byteLength };
  } catch {
    return { url, compressed: false, beforeBytes, afterBytes: beforeBytes };
  }
}
