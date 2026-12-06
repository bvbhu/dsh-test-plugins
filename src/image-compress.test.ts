/**
 * 出站图片压缩单测 —— 用户 2026-12-01 定案（docs/image-compress-task.md）。
 * 全部用假编码器，不加载真实 jimp、不引入真实图片二进制。
 */
import { describe, expect, it, vi } from "vitest";
import {
  IMAGE_COMPRESS_DEFAULTS,
  IMAGE_COUNT_WARN_THRESHOLD,
  channelEnabled,
  compressDataUrl,
  compressRequestImages,
  fitInside,
  imageCompressConfigFrom,
  jimpCodecFromModule,
  parseDataUrl,
  toJpegDataUrl,
} from "./image-compress.js";
import type { ImageCodec } from "./image-compress.js";

/** 用假 jimp 模块命名空间造编码器（覆盖 v1/v2 两种 API 形态，不装真实 jimp）。 */
async function loadJimpCodecForTest(
  mod: Record<string, unknown>,
  mimeModule: { jpeg?: string } | undefined,
): Promise<ImageCodec | null> {
  return jimpCodecFromModule(mimeModule === undefined ? mod : { ...mod, JimpMime: mimeModule });
}

/**
 * 假 jimp 构造器：`jimpCodecFromModule` 要求 `Jimp` 是函数（真 jimp 也是），
 * 这里把 read 挂在函数对象上。
 */
function fakeJimpCtor(read: (src: Buffer) => Promise<unknown>, mimeJpeg?: string): Record<string, unknown> {
  const ctor = function Jimp(): void {} as unknown as Record<string, unknown> & (() => void);
  ctor["read"] = read;
  if (mimeJpeg !== undefined) ctor["MIME_JPEG"] = mimeJpeg;
  return ctor;
}

/**
 * 假编码器：模拟 PNG→JPEG 的真实特性 —— 格式转换本身就有大收益（约 0.4 倍），
 * 质量再按比例缩放。JPEG 输入没有格式红利（约 0.95 倍，只受质量影响）。
 * 可记录调用、可强制失败/返回 null。
 */
function fakeCodec(
  opts: { fail?: boolean; emptyResult?: boolean; callLog?: Array<{ quality: number; maxDim: number }> } = {},
): ImageCodec {
  return {
    async transcodeToJpeg(bytes, mimeType, o) {
      opts.callLog?.push({ quality: o.quality, maxDim: o.maxDim });
      if (opts.fail) throw new Error("codec boom");
      if (opts.emptyResult) return null;
      // 质量越低体积越小；PNG 等格式转 JPEG 自带约 0.4 的格式红利。
      const formatGain = mimeType === "image/jpeg" ? 0.95 : 0.4;
      const dimFactor = o.maxDim >= 1568 ? 1 : o.maxDim >= 1024 ? 0.7 : 0.5;
      const size = Math.max(1, Math.floor(bytes.byteLength * formatGain * (o.quality / 0.85) * dimFactor));
      return { bytes: new Uint8Array(size), width: 100, height: 100 };
    },
  };
}

/** 同一体积的编码器：不论质量/尺寸，输出与输入一样大（用来验证「不省 20% 就不换」）。 */
function noSavingCodec(): ImageCodec {
  return {
    async transcodeToJpeg(bytes) {
      // 只省 10%（低于 20% 阈值）
      return { bytes: new Uint8Array(Math.max(1, Math.floor(bytes.byteLength * 0.9))), width: 10, height: 10 };
    },
  };
}

/** 造一个指定字节数的 PNG data URL。 */
function pngDataUrl(byteLength: number): string {
  return `data:image/png;base64,${Buffer.alloc(byteLength, 7).toString("base64")}`;
}

/** 从 data URL 反推字节数。 */
function bytesOfDataUrl(url: string): number {
  const m = /^data:[^;]+;base64,(.*)$/.exec(url);
  return m ? Buffer.from(m[1]!, "base64").byteLength : 0;
}

describe("parseDataUrl", () => {
  it("识别 png/jpeg/jpg/webp/bmp；jpg 归一成 jpeg", () => {
    expect(parseDataUrl("data:image/png;base64,AAAA")?.mediaType).toBe("image/png");
    expect(parseDataUrl("data:image/jpeg;base64,AAAA")?.mediaType).toBe("image/jpeg");
    expect(parseDataUrl("data:image/jpg;base64,AAAA")?.mediaType).toBe("image/jpeg");
    expect(parseDataUrl("data:image/webp;base64,AAAA")?.mediaType).toBe("image/webp");
    expect(parseDataUrl("data:image/bmp;base64,AAAA")?.mediaType).toBe("image/bmp");
  });

  it("非法 / 非 base64 / 公网 URL / 空 base64 → null", () => {
    expect(parseDataUrl("https://example.test/a.png")).toBeNull();
    expect(parseDataUrl("data:image/png,notbase64")).toBeNull(); // 少 ;base64
    expect(parseDataUrl("data:image/png;base64,")).toBeNull();
    expect(parseDataUrl("data:text/plain;base64,AAAA")).toBeNull();
    expect(parseDataUrl("")).toBeNull();
  });

  it("返回解码后的字节", () => {
    const parsed = parseDataUrl("data:image/png;base64,AAAA")!;
    expect(parsed.bytes.byteLength).toBe(3);
  });
});

describe("toJpegDataUrl / fitInside", () => {
  it("JPEG data URL 前缀", () => {
    expect(toJpegDataUrl(new Uint8Array([1, 2, 3]))).toMatch(/^data:image\/jpeg;base64,/);
  });

  it("fit-inside：超长边才缩放，不放大", () => {
    expect(fitInside(4000, 2000, 1568)).toEqual({ width: 1568, height: 784, scaled: true });
    expect(fitInside(2000, 4000, 1568)).toEqual({ width: 784, height: 1568, scaled: true });
    expect(fitInside(800, 600, 1568)).toEqual({ width: 800, height: 600, scaled: false });
    expect(fitInside(0, 0, 1568)).toEqual({ width: 0, height: 0, scaled: false });
  });
});

describe("channelEnabled / imageCompressConfigFrom", () => {
  it("缺省仅 codearts 开；显式值优先", () => {
    expect(channelEnabled("codearts")).toBe(true);
    expect(channelEnabled("trae")).toBe(false);
    expect(channelEnabled("trae", (k) => (k === "image.compress.trae" ? "1" : null))).toBe(true);
    expect(channelEnabled("codearts", (k) => (k === "image.compress.codearts" ? "0" : null))).toBe(false);
    expect(channelEnabled("codearts", (k) => (k === "image.compress.codearts" ? "false" : null))).toBe(false);
  });

  it("参数现读：缺省 1568 / 6MiB；非法回落缺省；下界钳制", () => {
    expect(imageCompressConfigFrom()).toEqual({ maxDim: 1568, maxTotalBytes: 6 * 1024 * 1024 });
    expect(
      imageCompressConfigFrom((k) =>
        ({ "image.compress.maxDim": "1024", "image.compress.maxTotalBytes": "1048576" })[k] ?? null,
      ),
    ).toEqual({ maxDim: 1024, maxTotalBytes: 1048576 });
    expect(imageCompressConfigFrom((k) => (k === "image.compress.maxDim" ? "abc" : null)).maxDim).toBe(1568);
    expect(imageCompressConfigFrom((k) => (k === "image.compress.maxDim" ? "10" : null)).maxDim).toBe(1568);
  });
});

describe("compressDataUrl", () => {
  it("PNG → JPEG，且真的更小", async () => {
    const original = pngDataUrl(10_000);
    const r = await compressDataUrl(original, { codec: fakeCodec() });
    expect(r.compressed).toBe(true);
    expect(r.url.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(r.afterBytes).toBeLessThan(r.beforeBytes);
  });

  it("JPEG 重压：0.85 不够就降到更低质量，最终仍是 JPEG（格式不变）", async () => {
    const original = `data:image/jpeg;base64,${Buffer.alloc(10_000, 3).toString("base64")}`;
    const qualities: number[] = [];
    const jpegCodec: ImageCodec = {
      async transcodeToJpeg(bytes, _m, o) {
        qualities.push(o.quality);
        // JPEG 只受质量影响：0.85→0.85 倍（不够）、0.7→0.7、0.55→0.55、0.4→0.4
        return { bytes: new Uint8Array(Math.floor(bytes.byteLength * (o.quality / 0.85) * 0.85)), width: 1, height: 1 };
      },
    };
    const r = await compressDataUrl(original, { codec: jpegCodec });
    expect(r.url.startsWith("data:image/jpeg;base64,")).toBe(true); // 格式不变
    // 0.85 省 15%（<20%）→ 继续；0.7 省 30% → 停
    expect(qualities).toEqual([0.85, 0.7]);
  });

  it("小图不省 20% → 原样返回（避免小图变大）", async () => {
    const original = pngDataUrl(100);
    // 只省 10%（< 20%）→ 无论试到哪一档质量都应原样返回
    const r = await compressDataUrl(original, { codec: noSavingCodec() });
    expect(r.compressed).toBe(false);
    expect(r.url).toBe(original);
    expect(r.afterBytes).toBe(r.beforeBytes);
  });

  it("质量阶梯：省不够 20% 就继续降到更低质量", async () => {
    const log: Array<{ quality: number; maxDim: number }> = [];
    const original = pngDataUrl(10_000);
    // 假编码器 PNG 格式红利 0.4 → 0.85 就已省 60%，应只调一次
    const r = await compressDataUrl(original, { codec: fakeCodec({ callLog: log }) });
    expect(r.compressed).toBe(true);
    expect(log.map((x) => x.quality)).toEqual([0.85]);
  });

  it("质量阶梯：0.85 不够就继续降（用只省 10% 的编码器验阶梯走满）", async () => {
    const original = pngDataUrl(10_000);
    const qualities: number[] = [];
    const ladderCodec: ImageCodec = {
      async transcodeToJpeg(bytes, _m, o) {
        qualities.push(o.quality);
        // 0.85 只省 10%、0.7 省 15%，0.55 才省 50%
        const ratio = o.quality >= 0.85 ? 0.9 : o.quality >= 0.7 ? 0.85 : 0.5;
        return { bytes: new Uint8Array(Math.floor(bytes.byteLength * ratio)), width: 1, height: 1 };
      },
    };
    const r = await compressDataUrl(original, { codec: ladderCodec });
    expect(r.compressed).toBe(true);
    expect(qualities).toEqual([0.85, 0.7, 0.55]); // 到 0.55 才够 20%
  });

  it("编码器抛错 → fail-open 原样返回", async () => {
    const original = pngDataUrl(10_000);
    const r = await compressDataUrl(original, { codec: fakeCodec({ fail: true }) });
    expect(r.compressed).toBe(false);
    expect(r.url).toBe(original);
  });

  it("编码器返回 null（格式不支持）→ fail-open 原样返回", async () => {
    const original = pngDataUrl(10_000);
    const r = await compressDataUrl(original, { codec: fakeCodec({ emptyResult: true }) });
    expect(r.compressed).toBe(false);
    expect(r.url).toBe(original);
  });

  it("codec: null（明确禁用）→ 原样返回，不尝试动态 import", async () => {
    const original = pngDataUrl(1000);
    const r = await compressDataUrl(original, { codec: null });
    expect(r.compressed).toBe(false);
    expect(r.url).toBe(original);
  });

  it("非图片 data URL / 公网 URL → 原样返回", async () => {
    expect((await compressDataUrl("https://x/a.png", { codec: fakeCodec() })).compressed).toBe(false);
    expect((await compressDataUrl("data:text/plain;base64,AAAA", { codec: fakeCodec() })).compressed).toBe(false);
  });
});

describe("compressRequestImages", () => {
  /** 造一个带图片块的 request（含 messages，且新旧块并存）。 */
  function request(urls: string[]): {
    model: string;
    messages: Array<{ role: string; content: unknown[] }>;
  } {
    return {
      model: "m",
      messages: [
        {
          role: "user",
          content: [
            { type: "text", text: "看图" },
            ...urls.map((url) => ({ type: "image_url", image_url: { url } })),
          ],
        },
      ],
    };
  }

  const imagesOf = (req: { messages: Array<{ content: unknown[] }> }): string[] =>
    (req.messages[0]!.content as Array<{ type: string; image_url?: { url: string } }>)
      .filter((p) => p.type === "image_url")
      .map((p) => p.image_url!.url);

  it("PNG→JPEG 换 mediaType，非图片段不动，统计正确", async () => {
    const png = pngDataUrl(20_000);
    const req = request([png]);
    const { request: out, stats } = await compressRequestImages(req, { codec: fakeCodec() });
    const urls = imagesOf(out);
    expect(urls[0]!.startsWith("data:image/jpeg;base64,")).toBe(true);
    expect(stats.count).toBe(1);
    expect(stats.before).toBe(20_000);
    expect(stats.after).toBeLessThan(stats.before);
    // 文本段原样
    expect((out.messages[0]!.content[0] as { type: string }).type).toBe("text");
  });

  it("同一张图出现两次 → 只压一次（缓存），两处都替换", async () => {
    const log: Array<{ quality: number; maxDim: number }> = [];
    const png = pngDataUrl(20_000);
    const req = request([png, png]);
    const { request: out, stats } = await compressRequestImages(req, { codec: fakeCodec({ callLog: log }) });
    const urls = imagesOf(out);
    expect(urls[0]).toBe(urls[1]);
    // 同一张图只走一次阶梯（0.85 即可省 60%）
    expect(log).toHaveLength(1);
    expect(stats.count).toBe(1); // 唯一图计 1 张
  });

  it("无图片 → 零统计、请求不变", async () => {
    const req = { model: "m", messages: [{ role: "user", content: [{ type: "text", text: "hi" }] }] };
    const before = JSON.stringify(req);
    const { stats } = await compressRequestImages(req, { codec: fakeCodec() });
    expect(stats).toEqual({ count: 0, before: 0, after: 0 });
    expect(JSON.stringify(req)).toBe(before);
  });

  it("渠道开关关闭 → 不压", async () => {
    const png = pngDataUrl(20_000);
    const req = request([png]);
    const { stats } = await compressRequestImages(req, {
      codec: fakeCodec(),
      channel: "trae",
      getSetting: () => null,
    });
    expect(stats.count).toBe(0);
    expect(imagesOf(req)[0]).toBe(png);
  });

  it("渠道开关开启 → 压（codearts 缺省开）", async () => {
    const png = pngDataUrl(20_000);
    const req = request([png]);
    const { stats } = await compressRequestImages(req, {
      codec: fakeCodec(),
      channel: "codearts",
      getSetting: () => null,
    });
    expect(stats.count).toBe(1);
  });

  it("编码器缺失（codec:null）→ fail-open，请求原样 + warn 一次", async () => {
    const png = pngDataUrl(20_000);
    const req = request([png]);
    const warn = vi.fn();
    const { stats } = await compressRequestImages(req, { codec: null, logger: { warn } });
    expect(stats.count).toBe(0);
    expect(imagesOf(req)[0]).toBe(png);
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("jimp"));
  });

  it("jimp 不可用的 warn 只打一次（同一 logger 多次请求仍只一条）", async () => {
    const warn = vi.fn();
    const logger = { warn };
    // 同一个 logger 跑三次带图请求
    for (let i = 0; i < 3; i += 1) {
      const req = request([pngDataUrl(20_000)]);
      await compressRequestImages(req, { codec: null, logger });
    }
    expect(warn).toHaveBeenCalledTimes(1);
    // 文案固定，便于用户在日志里搜
    expect(warn).toHaveBeenCalledWith(
      "[as-one] 出站图片压缩不可用：宿主未提供 jimp，图片将原样发送",
    );
    // 单图入口共用同一去重口径 → 不额外刷
    await compressDataUrl(pngDataUrl(10_000), { codec: null, logger });
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it("不传 logger 时也只提示一次（模块级去重，不抛）", async () => {
    // 没 logger 就没有可断言的输出，只验证不抛且行为是 fail-open。
    for (let i = 0; i < 2; i += 1) {
      const req = request([pngDataUrl(5_000)]);
      const { stats } = await compressRequestImages(req, { codec: null });
      expect(stats.count).toBe(0);
    }
  });

  it("超预算 → 按体积降序继续压，达标即停", async () => {
    const big = pngDataUrl(60_000);
    const small = pngDataUrl(20_000);
    const req = request([small, big]);
    const log: Array<{ quality: number; maxDim: number }> = [];
    const { request: out, stats } = await compressRequestImages(req, {
      codec: fakeCodec({ callLog: log }),
      // 首轮压完约 (60k+20k)*0.4=32k，预算 8k → 逼出二次压缩
      maxTotalBytes: 8_000,
    });
    // 二次压缩用了更低的 maxDim
    expect(log.some((x) => x.maxDim < IMAGE_COMPRESS_DEFAULTS.maxDim)).toBe(true);
    expect(stats.after).toBeLessThanOrEqual(8_000);
    for (const url of imagesOf(out)) expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  it("到底仍超预算 → warn 后放行（不删图）", async () => {
    const huge = pngDataUrl(200_000);
    const req = request([huge]);
    const warn = vi.fn();
    const { request: out, stats } = await compressRequestImages(req, {
      // 假编码器最低档也只到 0.4*0.5=20% → 仍有 40KB，预算 1KB 必然超。
      codec: fakeCodec(),
      maxTotalBytes: 1000,
      logger: { warn },
    });
    expect(stats.count).toBe(1); // 还是压了，只是没达标
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("仍超预算"));
    expect(imagesOf(out)).toHaveLength(1); // 不删图（用户定案不做折叠/占位）
  });

  it("info 日志一次一条（N 张 before→after）", async () => {
    const req = request([pngDataUrl(20_000), pngDataUrl(30_000)]);
    const info = vi.fn();
    const { stats } = await compressRequestImages(req, { codec: fakeCodec(), logger: { info } });
    expect(stats.count).toBe(2);
    expect(info).toHaveBeenCalledTimes(1);
    expect(info.mock.calls[0]![0]).toContain("出站图片压缩 2 张");
  });

  it("编码器整体抛错 → fail-open，请求照常发出", async () => {
    const png = pngDataUrl(20_000);
    const req = request([png]);
    const warn = vi.fn();
    const { request: out, stats } = await compressRequestImages(req, {
      codec: {
        transcodeToJpeg: async () => {
          throw new Error("boom");
        },
      },
      logger: { warn },
    });
    // 单图层面已 fail-open（每张都返回原样），统计为 0，请求仍完整。
    expect(stats.count).toBe(0);
    expect(imagesOf(out)[0]).toBe(png);
  });

  it("blocks 里的图片也压（Messages 线族）", async () => {
    const png = pngDataUrl(20_000);
    const req = {
      model: "m",
      messages: [],
      blocks: [{ content: [{ type: "image_url", image_url: { url: png } }] }],
    };
    const { request: out } = await compressRequestImages(req, { codec: fakeCodec() });
    const url = (out.blocks[0]!.content[0] as { image_url: { url: string } }).image_url.url;
    expect(url.startsWith("data:image/jpeg;base64,")).toBe(true);
  });

  // 2026-12-06：张数偏高只 warn，绝不删图（用户定案：仅压缩体积，不删除）。
  it("图片张数超阈值 → warn 一条，且一张不少", async () => {
    const n = IMAGE_COUNT_WARN_THRESHOLD + 1;
    // 用互不相同的 data URL，避免被「同一张图只压一次」的去重合并。
    const urls = Array.from({ length: n }, (_, i) => pngDataUrl(1000 + i));
    const req = request(urls);
    const warn = vi.fn();
    const { request: out, stats } = await compressRequestImages(req, {
      codec: fakeCodec(),
      logger: { warn },
    });
    expect(warn).toHaveBeenCalledWith(expect.stringContaining("出站图片张数偏高"));
    expect(warn.mock.calls.some((c) => String(c[0]).includes(`本次 ${n} 张`))).toBe(true);
    expect(imagesOf(out)).toHaveLength(n); // 不删图
    expect(stats.count).toBe(n);
  });

  it("图片张数未超阈值 → 不提示", async () => {
    const req = request([pngDataUrl(1000), pngDataUrl(2000)]);
    const warn = vi.fn();
    await compressRequestImages(req, { codec: fakeCodec(), logger: { warn } });
    expect(warn).not.toHaveBeenCalledWith(expect.stringContaining("出站图片张数偏高"));
  });
});

describe("字节统计自洽", () => {
  it("afterBytes 与实际 data URL 字节一致", async () => {
    const r = await compressDataUrl(pngDataUrl(10_000), { codec: fakeCodec() });
    expect(bytesOfDataUrl(r.url)).toBe(r.afterBytes);
  });
});

describe("maxDim / maxTotalBytes 真的生效（build-verify B 缺陷）", () => {
  /** 记录 maxDim 的编码器，输出体积随 maxDim 变小（模拟 fit-inside 收益）。 */
  function dimSensitiveCodec(log: number[]): ImageCodec {
    return {
      async transcodeToJpeg(bytes, _m, o) {
        log.push(o.maxDim);
        const gain = o.maxDim >= 1568 ? 0.4 : o.maxDim >= 1024 ? 0.25 : 0.1;
        return { bytes: new Uint8Array(Math.max(1, Math.floor(bytes.byteLength * gain))), width: 1, height: 1 };
      },
    };
  }

  it("maxDim 透传到编码器（改小后压缩更狠）", async () => {
    const log: number[] = [];
    const url = pngDataUrl(10_000);
    const big = await compressDataUrl(url, { codec: dimSensitiveCodec(log), maxDim: 1568 });
    const small = await compressDataUrl(url, { codec: dimSensitiveCodec(log), maxDim: 512 });
    expect(log).toEqual([1568, 512]);
    expect(small.afterBytes).toBeLessThan(big.afterBytes);
  });

  it("maxTotalBytes 透传：预算越小，二次压缩档位越狠", async () => {
    const req = { model: "m", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: pngDataUrl(50_000) } }] }] };
    const log: number[] = [];
    // 宽预算 → 首轮即达标，不进二次压缩
    await compressRequestImages(req, { codec: dimSensitiveCodec(log), maxTotalBytes: 10_000_000 });
    expect(log).toEqual([1568]);
    // 紧预算 → 进二次压缩（出现更小的 maxDim）
    const log2: number[] = [];
    const req2 = { model: "m", messages: [{ role: "user", content: [{ type: "image_url", image_url: { url: pngDataUrl(50_000) } }] }] };
    await compressRequestImages(req2, { codec: dimSensitiveCodec(log2), maxTotalBytes: 1000 });
    expect(log2.some((d) => d < 1568)).toBe(true);
  });
});

describe("jimp v1 / v2 API 分派（build-verify C 缺陷）", () => {
  it("v1 形态：存在 getBuffer → 用 getBuffer(mime,{quality})，不碰 getBufferAsync", async () => {
    const calls: Array<{ mode: string; quality?: number; mime: string }> = [];
    const v1Image = {
      bitmap: { width: 2000, height: 1000 },
      resize(opts: { w: number; h: number }) {
        this.bitmap = { width: opts.w, height: opts.h };
        return this;
      },
      async getBuffer(mime: string, opts?: { quality?: number }) {
        calls.push({ mode: "getBuffer", quality: opts?.quality, mime });
        return Buffer.alloc(1000, 9); // 比 20000 小 95%
      },
      // 故意不给 getBufferAsync / quality（模拟 jimp 1.6.1）
    };
    const codec = await loadJimpCodecForTest(
      { Jimp: fakeJimpCtor(async () => v1Image) },
      { jpeg: "image/jpeg" },
    );
    const out = await codec!.transcodeToJpeg(new Uint8Array(20_000), "image/png", { maxDim: 800, quality: 0.55 });
    expect(out?.bytes.byteLength).toBe(1000);
    expect(calls).toEqual([{ mode: "getBuffer", quality: 55, mime: "image/jpeg" }]);
    // resize 用了 maxDim=800 → 长边 800
    expect(out?.width).toBe(800);
  });

  it("v2 形态：没有 getBuffer、有 getBufferAsync+quality → 走旧路", async () => {
    const calls: string[] = [];
    const v2Image = {
      bitmap: { width: 100, height: 100 },
      quality(n: number) {
        calls.push(`quality:${n}`);
        return this;
      },
      async getBufferAsync(mime: string) {
        calls.push(`getBufferAsync:${mime}`);
        return Buffer.alloc(500, 1);
      },
    };
    const codec = await loadJimpCodecForTest(
      { Jimp: fakeJimpCtor(async () => v2Image, "image/jpeg") },
      undefined,
    );
    const out = await codec!.transcodeToJpeg(new Uint8Array(20_000), "image/png", { maxDim: 1568, quality: 0.7 });
    expect(out?.bytes.byteLength).toBe(500);
    expect(calls).toEqual(["quality:70", "getBufferAsync:image/jpeg"]);
  });

  it("jimp 缺失（模块无 Jimp）→ codec 为 null（fail-open）", async () => {
    expect(await loadJimpCodecForTest({}, undefined)).toBeNull();
  });
});
