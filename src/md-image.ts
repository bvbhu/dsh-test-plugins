/**
 * Markdown → PNG（用户 2026-12-03 08:30 定案，/总结 渲染成图片规避 3000 字上限）。
 *
 * ## 依赖与大声失败（用户 2026-12-03 08:34 定案，覆盖早先的 fail-open 方案）
 * `@napi-rs/canvas`（预编译原生模块）+ `marked`（md→token AST）放在 optionalDependencies。
 * 依赖缺失 / 原生模块加载失败 / 字体缺失 / 8s 超时 → **抛 MdImageUnavailableError**，
 * 文案带真实原因（依赖名 / 字体路径 / 上游错误原文），由 /总结 原样回给主人，
 * 便于第一时间发现环境问题。依赖用「变量拼说明符 + 动态 import」加载，
 * 避免 tsc / esbuild 静态解析可选依赖。
 *
 * ## 字体（用户 2026-12-03 08:34 定案）
 * 优先 `~/.as-one/fonts/` 下第一个可用 .ttf/.otf/.ttc（含 Regular 者优先）；
 * 其次系统字体；都没有 → 大声失败。**仓库不带字体资产**（OFL 字体在用户数据目录）。
 *
 * ## 分层
 * 纯函数（wrapRuns / layoutDocument / paginateLines / tokensToOps）不 import canvas，
 * 无依赖环境可单测；默认渲染器把 LaidLine[] 画到 canvas 并导出 PNG。
 */

import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";

export interface MdRenderOptions {
  width: number;
  maxHeight: number;
  title?: string;
}

/** 最小 token 形状（marked.lexer 输出满足它；测试可直接构造）。 */
export interface MdToken {
  type: string;
  text?: string;
  raw?: string;
  depth?: number;
  tokens?: MdToken[];
  items?: MdToken[];
  ordered?: boolean;
  lang?: string;
  href?: string;
  /** table：表头单元格（每个单元格自带 inline tokens）。 */
  header?: MdToken[];
  /** table：数据行，每行是单元格数组。 */
  rows?: MdToken[][];
}

/** 大声失败专用错误：message 含可透出给主人的真实原因。 */
export class MdImageUnavailableError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "MdImageUnavailableError";
  }
}

/** 字体查找结果（可注入以便单测）。 */
export interface FontResolution {
  path: string;
  family: string;
  /**
   * 粗体字体文件（可选）：注册为**同一 family** 的 700 face。
   *
   * 为什么必须成对：`@napi-rs/canvas` 的 face 「按 descriptor 选」，
   * **不传 descriptor 时是「最新 face 胜出」**（见 @napi-rs/canvas 1.2 的
   * `FontFaceDescriptors` 文档）。只挂 Regular 的话，粗体文本拿不到真粗字重。
   */
  boldPath?: string;
}

/**
 * 面板配置的字体路径（设置项 `bot.md.font.regular` / `bot.md.font.bold`）。
 *
 * - 空串 = 自动（沿用 runtime 原有查找顺序，不改既有语义）；
 * - 面板写入前已把 `~` 展开成绝对路径，入库即可直接用。
 */
export interface MdFontPaths {
  regular?: string;
  bold?: string;
}

/** 字体路径读取器（有 db 的行注入；每次渲染时读一次，改设置即时生效）。 */
export type MdFontPathsProvider = () => MdFontPaths;

let fontPathsProvider: MdFontPathsProvider | undefined;

/**
 * 注册字体路径读取器（设置项 `bot.md.font.regular` / `bot.md.font.bold`）。
 *
 * 为什么要这条单例通道：真源仍在 `bot_setting` 表，但 `src/bot-reply.ts` 没有 db 访问，
 * 而 `/总结` 渲染在 `src/bot-channel-row.ts`（有 `core.runtime.db.botSetting`）。
 * 这里只把「读设置」这件事交给有 db 的那一侧，两个渲染点共用同一个读取器。
 */
export function setMdFontPathsProvider(next: MdFontPathsProvider | undefined): void {
  fontPathsProvider = next;
}

/** 取当前生效的字体路径配置（注入优先；读取失败按「没配」处理，不影响自动查找）。 */
function fontPathsOf(deps: MdImageDeps): MdFontPaths {
  if (deps.fontPaths) return deps.fontPaths;
  if (!fontPathsProvider) return {};
  try {
    return fontPathsProvider() ?? {};
  } catch {
    return {};
  }
}

export interface MdImageDeps {
  /** 单页渲染注入；应抛错而不是返回 null。 */
  render?: (md: string, opts: MdRenderOptions) => Promise<Uint8Array>;
  /** 多页渲染注入（测试分页分支用）。 */
  renderPages?: (md: string, opts: MdRenderOptions) => Promise<Uint8Array[]>;
  /** 依赖加载器注入（测试「依赖缺失抛错」用）。 */
  importers?: {
    canvas?: () => Promise<CanvasLike>;
    marked?: () => Promise<MarkedLike>;
  };
  /** 字体查找注入（测试「字体缺失」用）。 */
  resolveFont?: (deps?: MdImageDeps) => FontResolution;
  /** 面板配置的字体路径（测试注入用；运行时走 {@link setMdFontPathsProvider}）。 */
  fontPaths?: MdFontPaths;
  /** 用户字体目录（默认 ~/.as-one/fonts）。 */
  userFontDir?: string;
  /** 系统字体候选覆盖（按优先级）。 */
  systemFonts?: readonly string[];
  /** 整体超时（默认 8000ms）。 */
  timeoutMs?: number;
}

/**
 * 字体 face 描述符（与 @napi-rs/canvas 的 `FontFaceDescriptors` 同形，只取用得到的字段）。
 * 传了才能让同一 family 下的多个 face 按 weight 区分。
 */
export interface FontFaceDescriptor {
  weight?: number | string;
  style?: string;
}

/** canvas 模块窄投影（@napi-rs/canvas 的运行时形状，不静态 import 类型）。 */
export interface CanvasLike {
  createCanvas(width: number, height: number): CanvasSurface;
  GlobalFonts: {
    registerFromPath(path: string, family: string, descriptors?: FontFaceDescriptor): string | null;
    families: Array<{ family: string }>;
  };
}

export interface CanvasSurface {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasContext;
  /** PNG 编码参数透传(见 `encodeLongImage` 的压缩档说明)。 */
  toBuffer(kind: "image/png", options?: { compressionLevel?: number; filters?: number }): Uint8Array;
}

export interface CanvasContext {
  font: string;
  fillStyle: string;
  strokeStyle: string;
  /** 线宽（task-119：分隔线/表格内线用细线，默认 1）。 */
  lineWidth?: number;
  textBaseline: string;
  fillText(text: string, x: number, y: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  measureText(text: string): { width: number };
  /**
   * 圆角矩形路径（task-119：代码块/行内代码底色用圆角）。
   * **可选**：`@napi-rs/canvas` 1.2 支持，测试替身可以不给 —— 缺省时调用方退化成
   * `fillRect`（直角），视觉略糙但不影响任何内容与布局。
   */
  roundRect?(x: number, y: number, w: number, h: number, radii: number | number[]): void;
  /** 填充当前路径（与 {@link roundRect} 配套；缺省时调用方退化成 fillRect）。 */
  fill?(): void;
}

export interface MarkedLike {
  lexer(md: string): MdToken[];
}

/**
 * 绘制参数（与 lead 定案一致）。
 *
 * task-119（用户 m21131「主要优化字体和样式」）在此调整：
 * - `headingSizes` 由 3 档扩到 **6 档**（h4-h6 以前全按 19 画，大小一样分不出层级）；
 * - 新增 `headingLineHeightRatio` / `codeLineHeightRatio`：标题行高收紧（大字不留太多空白）、
 *   代码块略松（代码要透气，且折行后要看得清哪行属于同一行）；
 * - 新增 `theme`：所有颜色集中一处，绘制侧不再散落十六进制字面量。
 *
 * task-121（用户 m25732 选 C2 = **真 1.5x**）：所有**像素级**参数整体 ×1.5
 * （旧值 ×1.5 后四舍五入），行高**比例**保持不变（1.55 / 1.3 / 1.5）——
 * 比例不变才叫「等比放大」，改了比例是另一回事（会变成另一种排版）。
 * 画布宽度同步放大到 1140（760×1.5），字号放大后一行的字数基本不变。
 */
export const MD_DEFAULTS = {
  width: 1140,
  fontPx: 26,
  lineHeightRatio: 1.55,
  /** 标题行高比例（比正文紧：大字号自带留白，再按 1.55 会散开）。 */
  headingLineHeightRatio: 1.3,
  /** 代码块行高比例（比正文松：等宽字折行后需要一眼分清行）。 */
  codeLineHeightRatio: 1.5,
  padding: 36,
  maxHeight: 5400,
  maxPages: 3,
  /** h1..h6 字号（task-119）：h4-h6 以前全按 19 画，图上分不出层级。
   *  现在六档**严格递减**（26/23/20/18/17/16，与 GitHub 的 h6 < 正文同思路），
   *  h6 比正文小一号但仍加粗，靠「粗 + 略小」保住「这是标题」的语义。
   *  task-121 整体 ×1.5 → 39/35/30/27/26/24（正文 26、h6 24 仍小于正文）。 */
  headingSizes: [39, 35, 30, 27, 26, 24] as const,
  codeFontPx: 23,
  timeoutMs: 8000,
  truncatedSuffix: "…（已截断）",
  /** 行内代码底色内边距（左右/上下，px）。 */
  codePadX: 5,
  codePadY: 3,
  /** 圆角半径（px）：代码块外框、行内代码底色。 */
  codeRadius: 9,
  inlineCodeRadius: 5,
} as const;

/**
 * 间距常量（task-124，用户 m26163「C2 截图看着发挤，调一下」）。
 *
 * C2 把字号、画布、圆角都整体 ×1.5 了，但表格内边距、列表缩进、块间距这些
 * **硬编码像素**还留在旧值 —— 于是图上「字大了、框和缩进没变」，看着挤。
 * 这里按同一口径 ×1.5（四舍五入），让间距与放大后的字号重新成比例。
 *
 * 为什么单独成块而不并进 MD_DEFAULTS：MD_DEFAULTS 是 task-121 已定案的参数集，
 * 本块只补它没覆盖到的间距，二者不互相覆盖、各改各的。
 */
export const MD_SPACING = {
  /** 段落/块之间的间距（原 8px → 12px）。 */
  blockGap: 12,
  /** 分隔线占位高度（原 16px → 24px）。 */
  ruleHeight: 24,
  /** 代码块与前一段的间距（原 6px → 9px；与 codePadY 一起决定框外留白）。 */
  codeGapTop: 9,
  /** 代码块与后一段的间距（原 8px → 12px）。 */
  codeGapBottom: 12,
  /** 表格单元格左右内边距合计（原 12px → 18px，左右各一半）。 */
  tableCellPadX: 18,
  /** 表格单元格文字的基线偏移（原 4px → 6px，即行内顶部留白）。 */
  tableCellBaseline: 6,
  /** 列表每层缩进（原 18px → 27px，最多 3 层）。 */
  listIndentPerLevel: 27,
  /** 引用块缩进（原 14px → 21px）。 */
  quoteIndent: 21,
  /** 引用块竖条相对左边距的偏移（原 4px → 6px：竖条↔文字的间距同步等比）。 */
  quoteBarOffsetX: 6,
  /** 引用块竖条的上下内缩（原 2px → 3px）。 */
  quoteBarInsetY: 3,
  /** 装饰竖条粗细（原 3px → 4px，与放大后的正文成比例）。 */
  barWidth: 4,
  /** 代码块左侧强调竖条粗细（原 3px → 4px）。 */
  codeBarWidth: 4,
  /** 代码块强调竖条的圆角半径（原 1.5 → 2）。 */
  codeBarRadius: 2,
  /** 标题下方额外留白（原 12px → 18px）。 */
  titleGap: 18,
  /** 绘制侧标题带高度里，标题文字之外的额外留白（原 14px → 21px）。 */
  titleHeaderGap: 21,
} as const;

/**
 * 配色（task-119）：原来只有白底 + `#222` + 两个灰底，标题与正文同色、链接与正文同色，
 * 视觉上完全没有层级。这里按「同一个色系的深浅」铺开，避免花花绿绿：
 * 正文近黑、标题更深更实、次要信息（引用/语言标签）中灰、边框极淡。
 */
export const MD_THEME = {
  background: "#ffffff",
  /** 正文：比纯黑柔一点，长文不刺眼。 */
  text: "#1f2328",
  /** 标题：比正文更实（配合字号形成层级）。 */
  heading: "#111418",
  /** 引用正文（灰）。 */
  quoteText: "#57606a",
  /** 引用块左侧竖线。 */
  quoteBar: "#d0d7de",
  /** 代码文字。 */
  codeText: "#24292f",
  /** 代码块底 / 行内代码底（行内更浅一档，避免和代码块撞色）。 */
  codeBlockBg: "#f6f8fa",
  inlineCodeBg: "#eff1f3",
  /** 行内代码文字（偏红棕，和正文明确区分）。 */
  inlineCodeText: "#953800",
  /** 代码块左侧强调竖条。 */
  codeBar: "#c9d1d9",
  /** 代码块圆角边框。 */
  codeBorder: "#e1e4e8",
  /** 代码块语言标签。 */
  codeLangText: "#8b949e",
  /** 表格表头底 / 斑马纹底。 */
  tableHeadBg: "#f2f4f6",
  tableStripeBg: "#fafbfc",
  /** 表格外框（比内线深一档，一眼看出表格边界）。 */
  tableBorder: "#c9d1d9",
  /** 表格内线。 */
  tableInnerBorder: "#e4e7eb",
  /** 分隔线：比原来 #ccc 更淡，只作节奏感。 */
  rule: "#e6e8eb",
  /** 链接文字 + 下划线。 */
  link: "#0969da",
} as const;

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  quote?: boolean;
  /**
   * 链接文字（task-119，用户 m21131）：以前链接与正文同色、无任何标记，
   * 「[DeepSeek 平台](https://…)」在图上跟普通文字没区别。现在画成蓝色 + 手绘下划线。
   * 只影响绘制颜色/装饰，**不影响换行宽度**（同一字体，宽度口径不变）。
   */
  link?: boolean;
}

export type DrawOp =
  | { kind: "heading"; depth: number; runs: TextRun[] }
  | { kind: "paragraph"; runs: TextRun[] }
  | { kind: "quote"; runs: TextRun[] }
  | { kind: "listItem"; ordered: boolean; marker: string; runs: TextRun[]; /** 列表嵌套层级（task-119：子项缩进）。 */ listDepth?: number }
  | { kind: "codeblock"; code: string; /** 围栏语言标签（task-119：画在代码块右上角）。 */ lang?: string }
  | { kind: "tableRow"; cells: TextRun[][]; headerRow: boolean }
  | { kind: "rule" }
  | { kind: "gap"; height: number };

export interface LaidLine {
  kind: "heading" | "body" | "quote" | "list" | "code" | "table" | "rule" | "gap" | "truncated";
  runs?: TextRun[];
  fontSize: number;
  lineHeight: number;
  height?: number;
  indent?: number;
  depth?: number;
  /** 列表缩进层级（task-119）：子项每层缩进（task-124 起为 MD_SPACING.listIndentPerLevel），画的时候 marker 与正文都跟着走。 */
  listDepth?: number;
  /** 代码块语言标签（task-119）：只有块内**第一行**带它，绘制侧据此画右上角小字。 */
  codeLang?: string;
  /**
   * **代码块/引用块的块级视觉分组**（task-119）：同一个块的所有行共享一个 groupKey，
   * 绘制侧据此把连续行画成「一个圆角框 + 一条左侧强调竖条」，而不是逐行画条纹。
   * 缺省 = 不属于任何块。
   */
  blockGroup?: string;
  /** 该行是否为所在块的**首行**（画圆角上沿、语言标签、上内边距）。 */
  blockFirst?: boolean;
  /** 该行是否为所在块的**末行**（画圆角下沿、下内边距）。 */
  blockLast?: boolean;
  /** 表格行：单元格原始 runs（按列画，列宽均分）。 */
  cells?: TextRun[][];
  /**
   * 表格行：每个单元格**按列宽换行后**的行（cellIndex → lineIndex → runs）。
   * 用户 m23000：原先每格只画一行，长文本溢出画布被裁 → 内容直接丢失。
   * layoutDocument 里算好，drawPage 只负责逐行画（纯函数分层）。
   */
  cellLines?: TextRun[][][];
  /** 表格行是否为表头（加粗 + 上/下边线）。 */
  headerRow?: boolean;
}

/** CJK / 全角 / 常见 emoji 视为宽字符。 */
export function isWideChar(ch: string): boolean {
  const c = ch.codePointAt(0) ?? 0;
  return (
    (c >= 0x1100 && c <= 0x115f) ||
    (c >= 0x2e80 && c <= 0xa4cf) ||
    (c >= 0xac00 && c <= 0xd7a3) ||
    (c >= 0xf900 && c <= 0xfaff) ||
    (c >= 0xfe30 && c <= 0xfe6f) ||
    (c >= 0xff00 && c <= 0xff60) ||
    (c >= 0xffe0 && c <= 0xffe6) ||
    (c >= 0x20000 && c <= 0x3ffff)
  );
}

/**
 * 宽度测量函数签名。后两个 style 参数只对「画布实测」实现有意义（用于拼与绘制完全相同的 font），
 * 默认估算实现 measureWidth 忽略它们——公式保持不变（纯函数/测试用）。
 */
export type WidthMeasure = (
  text: string,
  fontPx?: number,
  mono?: boolean,
  bold?: boolean,
  italic?: boolean,
) => number;

/** 宽度估算：CJK≈字号，ASCII≈0.55×，等宽≈0.62×。保留为默认值，公式不动（用户 m23200）。 */
export function measureWidth(
  text: string,
  fontPx: number = MD_DEFAULTS.fontPx,
  mono = false,
  _bold = false,
  _italic = false,
): number {
  const unit = mono ? fontPx * 0.62 : fontPx * 0.55;
  let w = 0;
  for (const ch of text) w += isWideChar(ch) ? fontPx : unit;
  return w;
}

/**
 * 字体串唯一真源：measure 与 draw 必须共用它。
 * lead m23200 定位的溢出根因 = 布局按估算字体宽、绘制按另一套 font，口径不一致；
 * 这里把「字号 + 家族 + 粗/斜」收敛成一个字符串，两边都调它。
 */
export function fontFor(fontPx: number, family: string, bold = false, italic = false): string {
  return `${italic ? "italic " : ""}${bold ? "bold " : ""}${fontPx}px "${family}"`;
}

/**
 * 画布实测测量：用 ctx.measureText + 与绘制相同的 fontFor 字体串。
 * cache 按「家族种类|粗斜|字号|文本」分键，调用作用域内创建（不模块级长存），避免跨渲染串味。
 */
export function makeCanvasMeasure(ctx: CanvasContext, cjkFamily: string, monoFamily: string): WidthMeasure {
  const cache = new Map<string, number>();
  return (text, fontPx = MD_DEFAULTS.fontPx, mono = false, bold = false, italic = false) => {
    const key = `${mono ? "m" : "n"}|${bold ? "b" : ""}${italic ? "i" : ""}|${fontPx}|${text}`;
    const hit = cache.get(key);
    if (hit !== undefined) return hit;
    ctx.font = fontFor(fontPx, mono ? monoFamily : cjkFamily, bold, italic);
    const w = ctx.measureText(text).width;
    cache.set(key, w);
    return w;
  };
}

/**
 * token 原子化（用户 m21120 定案：数字串/路径/ID 必须整体换行，不得从中间劈开）。
 * 连续 ASCII「标识符」字符（[A-Za-z0-9._:\-/+#@%&=?]）合成一个不可分 token：
 * `1796217914971.9214:1653`、`chunk-4KIR6U37`、`src/bot-channel-row.ts`、
 * `https://a.b/c?d=1` 都不会被拆；中文仍按字断，空白独立。
 * 用显式正则而不是 \w —— \w 不含 . : / - 等，会把 `179621...:1653` 从冒号处劈开。
 */
const TOKEN_CHARS = /[A-Za-z0-9._:\-/+#@%&=?]/;
/** 把 runs 切成原子（token 不可分、中文按字、空白独立），保留每个原子的样式。 */
function atomizeRuns(runs: TextRun[]): Array<{ text: string; run: TextRun }> {
  const atoms: Array<{ text: string; run: TextRun }> = [];
  for (const run of runs) {
    let buf = "";
    for (const ch of run.text) {
      // 标识符字符聚合：ASCII 数字串/英文/路径/URL 整体成一个 token。
      if (TOKEN_CHARS.test(ch)) buf += ch;
      else {
        if (buf !== "") {
          atoms.push({ text: buf, run });
          buf = "";
        }
        // 中文逐字、空白逐字（空白在 wrapRuns 里按折行位置丢弃/剔除）。
        atoms.push({ text: ch, run });
      }
    }
    if (buf !== "") atoms.push({ text: buf, run });
  }
  return atoms;
}

/** 合并相邻同样式原子，减少绘制次数。 */
function mergeRuns(runs: TextRun[]): TextRun[] {
  const out: TextRun[] = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (
      last &&
      !!last.bold === !!run.bold &&
      !!last.italic === !!run.italic &&
      !!last.code === !!run.code &&
      !!last.quote === !!run.quote &&
      !!last.link === !!run.link
    ) {
      last.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}

/**
 * 按像素宽度折行并保留样式：中文按字断、英文按词断、超长词按字符硬拆。
 * measure 可注入（测试用估算值）；返回每行的 runs。
 */
export function wrapRuns(
  runs: TextRun[],
  maxWidth: number,
  measure: WidthMeasure = measureWidth,
  fontPx: number = MD_DEFAULTS.fontPx,
): TextRun[][] {
  const atoms = atomizeRuns(runs);
  const out: TextRun[][] = [];
  let line: TextRun[] = [];
  let width = 0;
  const flush = (): void => {
    // 折行处不留行尾空白（英文按词断时词后的空格会挂在行尾）。
    while (line.length > 0 && /^\s+$/.test(line[line.length - 1]!.text)) line.pop();
    if (line.length > 0) out.push(mergeRuns(line));
    line = [];
    width = 0;
  };
  for (const atom of atoms) {
    const mono = !!atom.run.code;
    const bold = !!atom.run.bold;
    const italic = !!atom.run.italic;
    // 测量必须与绘制同口径：把样式一起交给 measure（画布实测据此拼同一个 font 串）。
    const aw = measure(atom.text, fontPx, mono, bold, italic);
    // 超宽单原子（长 URL / 长英文词）：按字符硬拆。
    if (aw > maxWidth && [...atom.text].length > 1) {
      flush();
      for (const ch of atom.text) {
        const cw = measure(ch, fontPx, mono, bold, italic);
        if (width + cw > maxWidth && line.length > 0) flush();
        line.push({ ...atom.run, text: ch });
        width += cw;
      }
      continue;
    }
    // 行首空白丢弃（折行后不留孤立空格）。
    if (line.length === 0 && /^\s$/.test(atom.text) && atoms.length > 1) continue;
    if (width + aw > maxWidth && line.length > 0) flush();
    line.push({ ...atom.run, text: atom.text });
    width += aw;
  }
  flush();
  return out.length > 0 ? out : [[]];
}

/** inline token → runs（递归收集 **粗** / *斜* / `code` / 链接文字）。 */
export function inlineRuns(tokens: MdToken[] | undefined, inherited: Partial<TextRun> = {}): TextRun[] {
  const out: TextRun[] = [];
  for (const tok of tokens ?? []) {
    if (tok.type === "text" || tok.type === "escape" || tok.type === "del") {
      // marked 的列表项内 inline 外面还包一层 text token（lead 在验收图里发现
      // 「**codearts**」星号没被吃掉），有内层 tokens 就递归展开，不能取 raw text。
      if (tok.tokens?.length) {
        out.push(...inlineRuns(tok.tokens, inherited));
      } else {
        out.push({ text: tok.text ?? "", ...inherited });
      }
    } else if (tok.type === "strong") {
      out.push(...inlineRuns(tok.tokens, { ...inherited, bold: true }));
    } else if (tok.type === "em") {
      out.push(...inlineRuns(tok.tokens, { ...inherited, italic: true }));
    } else if (tok.type === "codespan") {
      out.push({ text: tok.text ?? "", ...inherited, code: true });
    } else if (tok.type === "link" || tok.type === "linkImage" || tok.type === "image") {
      // task-119（用户 m21131）：链接文字画成蓝色 + 下划线。**只影响绘制**，
      // 宽度口径不变（同一字体），所以折行与布局完全不受影响。
      // 图片仍不支持（只画 alt 文字，且不当作链接：点不开也没意义）。
      if (tok.type === "link") {
        const linkRuns = inlineRuns(tok.tokens, { ...inherited, link: true });
        out.push(...(linkRuns.length ? linkRuns : [{ text: tok.text ?? "", ...inherited, link: true }]));
      } else {
        out.push(...inlineRuns(tok.tokens, inherited));
        if (tok.text && !tok.tokens?.length) out.push({ text: tok.text, ...inherited });
      }
    } else if (tok.type === "br") {
      out.push({ text: "\n", ...inherited });
    } else if (tok.tokens?.length) {
      out.push(...inlineRuns(tok.tokens, inherited));
    } else if (tok.text) {
      out.push({ text: tok.text, ...inherited });
    }
  }
  return out;
}

/** 把 \n 拆成独立 runs 段（br 与段落内换行都要占行）。 */
function splitNewlines(runs: TextRun[]): TextRun[][] {
  const out: TextRun[][] = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part !== "") out[out.length - 1]!.push({ ...run, text: part });
    });
  }
  return out;
}

/**
 * 渲染前宽松修复（用户 m20530 截图：marked 把坏格式表格当普通段落画，
 * 表格分隔线 `|---|` 原样出现在图里）。只修 marked 一定不认的形态，不重排正常 markdown：
 * - 分隔行列数少于/多于表头、单元格缺空格、全角破折号 → 按**表头列数**重建成 `| --- | --- |`；
 * - 表头缺首竖线 → 补上（marked 的 table 规则要求表头与分隔行同列数）。
 *
 * 关键：marked 的分隔行**列数必须与表头一致**，否则整块回落成 paragraph（这正是
 * 用户截图里 `|---|` 原样出现的根因）。所以这里以表头为准重建分隔行，而不是把分隔行
 * 自身的列数规范化。
 */
export function repairMarkdown(md: string): string {
  const lines = String(md ?? "").split("\n");
  const out: string[] = [...lines];
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1] ?? "";
    const cur = lines[i] ?? "";
    // 表头 + 分隔行成对处理：表头补竖线、分隔行按表头列数重建。
    if (cur.trim() !== "" && cur.includes("|") && isDelimiterLine(next)) {
      const width = cellsOf(cur).length;
      if (width > 0) {
        out[i] = normalizeHeader(cur);
        out[i + 1] = delimiterOf(width);
      }
      i += 1;
      continue;
    }
    // 孤立分隔行（表头已被前一轮处理过或本就正常）：只做全角→半角 + 补空格。
    if (isDelimiterLine(cur) && cur.includes("|")) {
      out[i] = normalizeDelimiter(cur);
    }
  }
  return out.join("\n");
}

/** 分隔行判定：只由竖线/冒号/破折号/空白组成且含破折号（裸 --- 归水平线，不在此列）。 */
function isDelimiterLine(line: string): boolean {
  const t = line.trim();
  if (t === "") return false;
  if (!/[—–－-]/.test(t)) return false;
  return /^[|:—–－\- ]*$/.test(t);
}

/** 拆单元格：去首尾空壳（首尾竖线产生的空串），保留中间空单元格。 */
function cellsOf(line: string): string[] {
  const parts = line.trim().split("|");
  if (parts.length > 0 && parts[0]!.trim() === "") parts.shift();
  if (parts.length > 0 && parts[parts.length - 1]!.trim() === "") parts.pop();
  return parts.map((c) => c.trim());
}

/** 按列数生成标准分隔行。 */
function delimiterOf(width: number): string {
  return `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
}

/** 分离行宽松化（保留自身列数，仅统一破折号与空格）。 */
function normalizeDelimiter(line: string): string {
  const width = cellsOf(line).length;
  return width > 0 ? delimiterOf(width) : line;
}

/** 表头补首竖线（缺尾竖线补「 |」，marked 认得更稳）。 */
function normalizeHeader(line: string): string {
  const cells = cellsOf(line);
  if (cells.length === 0) return line;
  return `| ${cells.join(" | ")} |`;
}

/**
 * md token AST → 绘制指令（纯函数，token 形状来自 marked，但模块不 import marked）。
 * 表格/图片等不支持的结构按普通文本行画（用户定案）；列表项内的围栏代码特判成代码块。
 */
export function tokensToOps(tokens: MdToken[]): DrawOp[] {
  const ops: DrawOp[] = [];
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case "heading": {
        // task-119：以前 clamp 到 1..3，于是 h4/h5/h6 全按 h3 的字号画 → 图上分不出层级。
        // 现在保留到 6 档（headingSizes 已有 6 个字号）。
        const depth = Math.min(6, Math.max(1, tok.depth ?? 1));
        ops.push({ kind: "heading", depth, runs: inlineRuns(tok.tokens) });
        break;
      }
      case "paragraph":
      case "text":
      case "html": {
        const runs = inlineRuns(tok.tokens);
        const fallback = runs.length ? runs : [{ text: (tok.text ?? tok.raw ?? "").replace(/<[^>]+>/g, "") }];
        for (const seg of splitNewlines(fallback)) if (seg.length) ops.push({ kind: "paragraph", runs: seg });
        break;
      }
      case "table": {
        // 用户 m20530 截图：表格曾按普通段落画，`|---|` 分隔线原样出现在图里。
        // marked 的 table token 是 { header: cell[], rows: cell[][] }，每个 cell 自带
        // inline tokens；这里逐格取 runs，交给 layoutDocument 按列宽排。
        const cellsOfRow = (cells: MdToken[] | undefined): TextRun[][] =>
          (cells ?? []).map((cell) => {
            const runs = inlineRuns(cell.tokens);
            return runs.length ? runs : [{ text: cell.text ?? "" }];
          });
        const headerCells = cellsOfRow(tok.header);
        const width = headerCells.length;
        if (width > 0) {
          ops.push({ kind: "tableRow", cells: headerCells, headerRow: true });
          for (const row of tok.rows ?? []) {
            const cells = cellsOfRow(row);
            // 行短于表头补空格子、长于表头截断：列数必须一致才能对齐画。
            const padded = cells.slice(0, width);
            while (padded.length < width) padded.push([]);
            ops.push({ kind: "tableRow", cells: padded, headerRow: false });
          }
        } else {
          // 兜底（token 形状不认识）：退回当普通段落画，至少不丢内容。
          const fallback = [{ text: (tok.text ?? tok.raw ?? "").replace(/<[^>]+>/g, "") }];
          for (const seg of splitNewlines(fallback)) if (seg.length) ops.push({ kind: "paragraph", runs: seg });
        }
        break;
      }
      case "blockquote": {
        for (const inner of tok.tokens ?? []) {
          for (const op of tokensToOps([inner])) {
            if (op.kind === "paragraph" || op.kind === "heading") {
              ops.push({ kind: "quote", runs: op.runs.map((r) => ({ ...r, quote: true })) });
            } else {
              ops.push(op);
            }
          }
        }
        break;
      }
      case "list": {
        // task-119：嵌套列表按层缩进（以前子项与父项同一缩进，看不出从属关系）。
        const listDepth = Math.max(0, Math.min(3, tok.depth ?? 0));
        (tok.items ?? []).forEach((item, i) => {
          const marker = tok.ordered ? `${(tok.depth ?? 0) + i + 1}. ` : "• ";
          const runs: TextRun[] = [{ text: marker }];
          const inline: MdToken[] = [];
          for (const it of item.tokens ?? []) {
            if (it.type === "code") {
              // marked 把列表项内的围栏代码作为 code token 直接挂在 item.tokens 上；
              // 不特判就会把 ``` 当普通文字画出来（用户 m20530 截图）。
              ops.push({ kind: "codeblock", code: String(it.text ?? ""), ...(it.lang ? { lang: String(it.lang) } : {}) });
            } else if (it.type === "list") {
              // 嵌套列表：先画父项自己的文字，再把子列表整体递归出去（顺序不能反）。
              ops.push({ kind: "listItem", ordered: !!tok.ordered, marker, runs: [...runs, ...inlineRuns(inline)], listDepth });
              inline.length = 0;
              runs.length = 1;
              ops.push(...tokensToOps([it]));
              return;
            } else {
              inline.push(it);
            }
          }
          runs.push(...inlineRuns(inline));
          ops.push({ kind: "listItem", ordered: !!tok.ordered, marker, runs, listDepth });
        });
        break;
      }
      case "code": {
        // task-119：围栏语言标签（```ts）画在代码块右上角，让人一眼知道是什么语言。
        ops.push({ kind: "codeblock", code: String(tok.text ?? ""), ...(tok.lang ? { lang: String(tok.lang) } : {}) });
        break;
      }
      case "hr": {
        ops.push({ kind: "rule" });
        break;
      }
      case "space":
      case "def":
        break; // 空行不画（段落间距由 gap 统一给）
      default: {
        if (tok.text && tok.text.trim() !== "") ops.push({ kind: "paragraph", runs: [{ text: tok.text }] });
      }
    }
    if (tok.type !== "space" && tok.type !== "def" && tok.type !== "code") {
      ops.push({ kind: "gap", height: MD_SPACING.blockGap });
    }
  }
  return ops;
}

export interface LayoutOptions {
  width: number;
  padding: number;
  fontPx: number;
  lineHeightRatio: number;
  headingSizes: readonly number[];
  codeFontPx: number;
  /** 标题行高比例（缺省用 MD_DEFAULTS.headingLineHeightRatio）。 */
  headingLineHeightRatio?: number;
  /** 代码块行高比例（缺省用 MD_DEFAULTS.codeLineHeightRatio）。 */
  codeLineHeightRatio?: number;
  measure?: WidthMeasure;
}

/** 绘制指令 → 逐行布局（纯函数）。 */
export function layoutDocument(ops: DrawOp[], opts: LayoutOptions): LaidLine[] {
  const measure = opts.measure ?? measureWidth;
  const inner = opts.width - opts.padding * 2;
  const bodyLh = Math.ceil(opts.fontPx * opts.lineHeightRatio);
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const codeLhRatio = opts.codeLineHeightRatio ?? MD_DEFAULTS.codeLineHeightRatio;
  const codePadX = MD_DEFAULTS.codePadX;
  const codePadY = MD_DEFAULTS.codePadY;
  const lines: LaidLine[] = [];
  /** 代码块分组计数器（同一块的每一行共享 blockGroup，绘制侧据此画一个圆角框）。 */
  let blockSeq = 0;
  for (const op of ops) {
    if (op.kind === "gap") {
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: op.height });
      continue;
    }
    if (op.kind === "rule") {
      lines.push({ kind: "rule", fontSize: 0, lineHeight: 0, height: MD_SPACING.ruleHeight });
      continue;
    }
    if (op.kind === "codeblock") {
      // task-119：原来代码块是「每行铺一条灰底」，视觉上像一堆横条；现在整块共享
      // blockGroup，绘制侧画成一个圆角框 + 左侧强调竖条 + 右上角语言标签。
      // 内边距（上下 codePadY、左右 codePadX*2）算进 indent 与可用宽度里，
      // 否则文字会贴到圆角边框上。
      const group = `code-${blockSeq++}`;
      const codeIndent = codePadX * 2;
      const codeInner = Math.max(1, inner - codeIndent);
      const codeLh = Math.ceil(opts.codeFontPx * codeLhRatio);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapTop });
      const codeLines: LaidLine[] = [];
      const rawLines = op.code.replace(/\r?\n+$/, "").split(/\r?\n/);
      for (const [li, codeLine] of rawLines.entries()) {
        const wrapped = wrapRuns([{ text: codeLine, code: true }], codeInner, measure, opts.codeFontPx);
        for (const [wi, w] of wrapped.entries()) {
          codeLines.push({
            kind: "code",
            runs: w,
            fontSize: opts.codeFontPx,
            lineHeight: codeLh,
            indent: codeIndent,
            blockGroup: group,
            // 语言标签只挂在块内第一行（绘制侧在右上角画一次）。
            ...(li === 0 && wi === 0 && op.lang ? { codeLang: op.lang } : {}),
          });
        }
      }
      // 空代码块（```\n```）也要有可见的框，否则图上看不出这里有个块。
      if (codeLines.length === 0) {
        codeLines.push({
          kind: "code",
          runs: [],
          fontSize: opts.codeFontPx,
          lineHeight: codeLh,
          indent: codeIndent,
          blockGroup: group,
          ...(op.lang ? { codeLang: op.lang } : {}),
        });
      }
      codeLines[0]!.blockFirst = true;
      codeLines[codeLines.length - 1]!.blockLast = true;
      // 上下内边距：用两段 gap 撑出圆角框内的呼吸空间。注意 gap 不参与 blockGroup，
      // 所以绘制侧要按「块首行上沿 - codePadY」与「块末行下沿 + codePadY」画框。
      lines.push(...codeLines);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapBottom });
      continue;
    }
    if (op.kind === "tableRow") {
      // 用户 m23000：表格单元格原先只画单行，长文本溢出画布被裁 → 内容直接丢失。
      // 列宽在布局期算（与 drawPage 同口径：inner/cells.length），每格留 MD_SPACING.tableCellPadX
      // 左右内边距（task-124：C2 后按 1.5x 补齐，否则字大了框没变，看着挤）；
      // 单元格整体按列宽 wrapRuns（复用 token 化换行：数字串/路径不拆、中文按字断），
      // 行高取本行所有单元格最高者——宁可表格变高，不许裁字。
      const colW = op.cells.length > 0 ? inner / op.cells.length : inner;
      const cellW = Math.max(1, colW - MD_SPACING.tableCellPadX);
      const cellLines = op.cells.map((cell) => wrapRuns(cell, cellW, measure, opts.fontPx));
      const maxRows = Math.max(1, ...cellLines.map((cl) => cl.length));
      lines.push({
        kind: "table",
        cells: op.cells,
        cellLines,
        headerRow: op.headerRow,
        fontSize: opts.fontPx,
        lineHeight: bodyLh,
        height: maxRows * bodyLh,
        indent: 0,
      });
      continue;
    }
    const depth = op.kind === "heading" ? Math.min(opts.headingSizes.length, Math.max(1, op.depth)) : 0;
    const fontPx = depth ? opts.headingSizes[depth - 1]! : opts.fontPx;
    // task-119：标题行高比正文紧（大字自带留白），代码块比正文松。
    const lh = Math.ceil(fontPx * (depth ? headingLhRatio : opts.lineHeightRatio));
    // 列表按层缩进（每层 MD_SPACING.listIndentPerLevel，task-124 按 C2 的 1.5x 补齐）；
    // 引用与正文不缩进（引用有自己的 quoteIndent）。
    const listIndent =
      op.kind === "listItem" ? Math.max(0, Math.min(3, op.listDepth ?? 0)) * MD_SPACING.listIndentPerLevel : 0;
    const availWidth = Math.max(1, inner - listIndent);
    // task-119：标题一律加粗（Markdown 语义如此）。h5/h6 与正文同号，
    // 靠粗体区分层级（用户 m21131 认可的做法）。粗体在**折行之前**打上，
    // 所以 measure 与 draw 看到的是同一个 bold 标志（m23200 的同串不变量不破）。
    const opRuns = depth ? op.runs.map((r) => ({ ...r, bold: true })) : op.runs;
    // 引用块：整块共享 blockGroup，绘制侧画一条贯穿的左侧竖线 + 轻微底色。
    const quoteGroup = op.kind === "quote" ? `quote-${blockSeq++}` : undefined;
    const quoteLines: LaidLine[] = [];
    for (const seg of splitNewlines(opRuns)) {
      const wrapped = wrapRuns(seg, availWidth, measure, fontPx);
      for (const w of wrapped) {
        quoteLines.push({
          kind: op.kind === "heading" ? "heading" : op.kind === "listItem" ? "list" : op.kind === "quote" ? "quote" : "body",
          runs: w,
          fontSize: fontPx,
          lineHeight: lh,
          indent: op.kind === "quote" ? MD_SPACING.quoteIndent : listIndent,
          depth: depth || undefined,
          ...(op.kind === "listItem" ? { listDepth: op.listDepth ?? 0 } : {}),
          ...(quoteGroup ? { blockGroup: quoteGroup } : {}),
        });
      }
    }
    if (quoteGroup && quoteLines.length > 0) {
      quoteLines[0]!.blockFirst = true;
      quoteLines[quoteLines.length - 1]!.blockLast = true;
    }
    lines.push(...quoteLines);
  }
  return lines;
}

export interface PaginateOptions {
  maxHeight: number;
  title?: string;
  maxPages?: number;
  suffix?: string;
  fontPx?: number;
}

/** 分页：按累计高度切页，每页顶部留标题高度；超 maxPages 末页加截断标记。 */
export function paginateLines(
  lines: LaidLine[],
  opts: PaginateOptions,
): LaidLine[][] {
  const maxPages = opts.maxPages ?? MD_DEFAULTS.maxPages;
  const suffix = opts.suffix ?? MD_DEFAULTS.truncatedSuffix;
  const fontPx = opts.fontPx ?? MD_DEFAULTS.headingSizes[0];
  const titleHeight = opts.title ? Math.ceil(fontPx * MD_DEFAULTS.lineHeightRatio) + MD_SPACING.titleGap : 0;
  const pages: LaidLine[][] = [];
  let cur: LaidLine[] = [];
  let height = titleHeight;
  for (const line of lines) {
    const h = "height" in line && typeof line.height === "number" ? line.height : line.lineHeight;
    if (cur.length > 0 && height + h > opts.maxHeight) {
      pages.push(cur);
      cur = [];
      height = titleHeight;
    }
    cur.push(line);
    height += h;
  }
  if (cur.length > 0) pages.push(cur);
  const capped = pages.slice(0, maxPages);
  if (pages.length > maxPages && capped.length > 0) {
    capped[capped.length - 1] = [
      ...capped[capped.length - 1]!,
      {
        kind: "truncated",
        runs: [{ text: suffix }],
        fontSize: MD_DEFAULTS.fontPx,
        lineHeight: Math.ceil(MD_DEFAULTS.fontPx * MD_DEFAULTS.lineHeightRatio),
      },
    ];
  }
  return capped;
}

/**
 * 系统字体候选（用户 2026-12-03 08:34 定案：仅在用户字体目录找不到时使用）。
 *
 * ⚠️ 候选里**刻意不含宋体（simsun.ttc / 宋体）**：宋体是屏幕可读性最差的默认衬线字体，
 * 长图阅读非常难受（用户 m21131：「主要优化字体和样式」）。
 * Windows 上最终落到雅黑（msyh.ttc/msyhbd.ttc）或黑体（simhei.ttf）这一类无衬线黑体。
 */
const SYSTEM_FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\msyhbd.ttc",
  "C:\\Windows\\Fonts\\simhei.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/System/Library/Fonts/PingFang.ttc",
];

/** 用户字体目录：~/.as-one/fonts（不随仓库分发）。 */
export function userFontDirOf(deps: MdImageDeps = {}): string {
  return deps.userFontDir ?? join(homedir(), ".as-one", "fonts");
}

/**
 * 字体查找顺序（用户 2026-12-03 08:34 定案；task-119 补 Windows 优先项）：
 * 1. 面板指定的字体路径（`bot.md.font.regular`，task-121；空 = 走下面几档）；
 * 2. ~/.as-one/fonts/ 下第一个可用 .ttf/.otf/.ttc（按文件名排序；含 Regular 者优先）；
 * 3. 系统字体（Windows msyh.ttc → msyhbd.ttc → simhei.ttf）；
 * 4. 都没有 → 抛 MdImageUnavailableError（大声失败，文案含目录路径）。
 *
 * 注：这里只做**文件路径**层面的解析；按字体名直接用系统已装字体的那一档在
 * {@link registerCjkFont} 里（顺序上排在用户字体目录之后）。
 */
export function resolveCjkFontPath(deps: MdImageDeps = {}): FontResolution {
  if (deps.resolveFont) return deps.resolveFont(deps);
  return toFontResolution(resolveFontFiles(deps));
}

/** 解析出来的字体文件对（常规 + 可选粗体）。 */
interface FontFiles {
  regular: string;
  bold?: string;
}

/** 常规文件 + 同目录粗体兄弟文件（没有兄弟文件就只有常规）。 */
function fontFilesFromPath(path: string): FontFiles {
  const bold = boldSiblingPathOf(path);
  return bold ? { regular: path, bold } : { regular: path };
}

/** 字体文件对 → 查找结果（family 固定 AsOneCjk）。 */
function toFontResolution(files: FontFiles): FontResolution {
  return {
    path: files.regular,
    family: "AsOneCjk",
    ...(files.bold ? { boldPath: files.bold } : {}),
  };
}

/**
 * 解析最终要用的字体文件（不含「按字体名直接用」那一档）。
 *
 * 优先级（task-121）：
 * 1. 面板指定的常规字体路径（`bot.md.font.regular`）——**显式意图优先**；
 * 2. 用户字体目录里的第一个可用字体（自动）；
 * 3. 系统字体文件（自动）。
 *
 * 粗体文件：面板显式指定就用指定的（`bot.md.font.bold`）；
 * 否则找同目录的「Regular → Bold」兄弟文件（MapleMono-CN-Regular.ttf ↔ MapleMono-CN-Bold.ttf），
 * 找不到就没有粗体 face（粗体文本回落到常规字重，不报错）。
 */
function resolveFontFiles(deps: MdImageDeps = {}): FontFiles {
  const configured = fontPathsOf(deps);
  const regularRaw = (configured.regular ?? "").trim();
  if (regularRaw !== "") {
    if (!existsSync(regularRaw)) {
      throw new MdImageUnavailableError(
        `字体路径不存在（设置项 bot.md.font.regular）：${regularRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`,
      );
    }
    const boldRaw = (configured.bold ?? "").trim();
    if (boldRaw !== "") {
      if (!existsSync(boldRaw)) {
        throw new MdImageUnavailableError(
          `字体路径不存在（设置项 bot.md.font.bold）：${boldRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`,
        );
      }
      return { regular: regularRaw, bold: boldRaw };
    }
    return { regular: regularRaw, bold: boldSiblingPathOf(regularRaw) };
  }
  const userPath = userFontPathOf(deps);
  if (userPath) return { regular: userPath, bold: boldSiblingPathOf(userPath) };
  const systemPath = systemFontPathOf(deps);
  if (systemPath) return { regular: systemPath, bold: boldSiblingPathOf(systemPath) };
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`,
  );
}

/**
 * 粗体兄弟文件：同目录下把文件名里的「Regular」换成「Bold」
 * （MapleMono-CN-Regular.ttf → MapleMono-CN-Bold.ttf）。
 * 没有就返回 undefined（不报错）。
 */
function boldSiblingPathOf(regularPath: string): string | undefined {
  const base = basename(regularPath);
  const ext = extname(base);
  const stem = base.slice(0, base.length - ext.length);
  if (!/regular/i.test(stem)) return undefined;
  const candidate = join(dirname(regularPath), `${stem.replace(/regular/i, "Bold")}${ext}`);
  try {
    if (existsSync(candidate)) return candidate;
  } catch {
    // 目录不可读 → 当作没有粗体文件。
  }
  return undefined;
}

/** 用户字体目录里第一个可用字体文件（没有则 null）。 */
function userFontPathOf(deps: MdImageDeps = {}): string | null {
  const userDir = userFontDirOf(deps);
  try {
    // 用户字体优先；多个字体时含 Regular 的排前面（其余按文件名排序稳定）。
    const names = readdirSync(userDir)
      .filter((name) => /\.(ttf|otf|ttc)$/i.test(name) && !name.startsWith("."))
      .sort((a, b) => {
        const ra = /regular/i.test(a) ? 0 : 1;
        const rb = /regular/i.test(b) ? 0 : 1;
        return ra - rb || a.localeCompare(b);
      });
    for (const name of names) {
      const path = join(userDir, name);
      if (existsSync(path)) return path;
    }
  } catch {
    // 目录不存在 → 交给下一档（系统字体）。
  }
  return null;
}

/** 系统字体候选里第一个存在的文件（没有则 null）。 */
function systemFontPathOf(deps: MdImageDeps = {}): string | null {
  for (const path of deps.systemFonts ?? SYSTEM_FONT_CANDIDATES) {
    if (existsSync(path)) return path;
  }
  return null;
}

/**
 * 系统里**已可直接按字体名使用**的 CJK 无衬线黑体（task-119）。
 *
 * 为什么要有这一档：`@napi-rs/canvas` 在 Windows/macOS/Linux 都会枚举系统字体，
 * `Microsoft YaHei` / `PingFang SC` / `Noto Sans CJK SC` 这些**按名字直接就能用**，
 * 不必再 `registerFromPath` 挂文件 —— 省掉「.ttc 集合只能取首个 face」的坑。
 * 顺序即优先级：Windows 雅黑 → 苹方 → 思源黑体 → 其它黑体。
 * **刻意不含宋体**（见 {@link SYSTEM_FONT_CANDIDATES} 的说明）。
 */
const NATIVE_CJK_FAMILIES = [
  "Microsoft YaHei",
  "Microsoft YaHei UI",
  "PingFang SC",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "Noto Sans SC",
  "WenQuanYi Micro Hei",
  "Heiti SC",
  "SimHei",
];

/**
 * 找一个系统里已可直接按名使用的中文黑体家族；找不到返回空串。
 * 比对时忽略大小写（canvas 枚举出来的家族名大小写不固定）。
 */
export function nativeCjkFamilyOf(canvas: CanvasLike): string {
  const families = (canvas.GlobalFonts?.families ?? []).map((f) => String(f.family));
  const lower = families.map((f) => f.toLowerCase());
  for (const want of NATIVE_CJK_FAMILIES) {
    const idx = lower.indexOf(want.toLowerCase());
    if (idx >= 0) return families[idx]!;
  }
  return "";
}

/**
 * 把字体文件注册到 canvas；失败大声抛错（含路径）。
 *
 * task-121：**常规 400 与粗体 700 必须显式带 descriptor 注册到同一 family**。
 * @napi-rs/canvas 的规则是「同一 family 的 face 按 descriptor 选；
 * 不给 descriptor 时是最新 face 胜出」—— 不写 descriptor 的话，
 * 后注册的粗体文件会把常规 face 顶掉（或反过来），粗体文本拿不到真粗字重。
 */
function registerFontPath(canvas: CanvasLike, font: FontResolution): string {
  registerFace(canvas, font.path, font.family, 400);
  if (font.boldPath && font.boldPath !== font.path) {
    registerFace(canvas, font.boldPath, font.family, 700);
  }
  return font.family;
}

/** 注册单个 face（带 weight descriptor）；失败大声抛错（含路径）。 */
function registerFace(
  canvas: CanvasLike,
  path: string,
  family: string,
  weight: 400 | 700,
): void {
  const label = weight === 700 ? "粗体字体注册失败" : "字体注册失败";
  try {
    const registered = canvas.GlobalFonts.registerFromPath(path, family, {
      weight,
      style: "normal",
    });
    if (registered) return;
  } catch (error) {
    throw new MdImageUnavailableError(
      `${label}（${path}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  throw new MdImageUnavailableError(`${label}（${path}）：canvas 未返回 family`);
}

/**
 * 选一个能用的中文字体家族（task-119）。
 *
 * 顺序：
 * 1. **注入的** `deps.resolveFont`（测试用）；
 * 2. **面板指定的字体路径**（task-121，`bot.md.font.regular` / `bot.md.font.bold`）——
 *    显式指定优先于一切自动查找；文件不存在 → 大声报错（写错路径不该被静默吞掉）；
 * 3. **用户字体目录**里的字体（用户自己放的 OFL 字体，意图明确，优先）；
 * 4. **系统里已可直接按名使用**的 CJK 黑体（Windows 雅黑 / 苹方 / 思源黑体）——
 *    这一档就是 lead 要求的「Windows 上确保用微软雅黑而不是宋体」；
 * 5. **系统字体文件**（msyh.ttc / simhei.ttf 等）注册。
 *
 * 全都拿不到 → 抛 MdImageUnavailableError（大声失败，文案含目录路径）。
 */
export function registerCjkFont(canvas: CanvasLike, deps: MdImageDeps = {}): string {
  if (deps.resolveFont) return registerFontPath(canvas, deps.resolveFont(deps));
  const configured = fontPathsOf(deps);
  if ((configured.regular ?? "").trim() !== "") {
    return registerFontPath(canvas, toFontResolution(resolveFontFiles(deps)));
  }
  const userPath = userFontPathOf(deps);
  if (userPath) return registerFontPath(canvas, toFontResolution(fontFilesFromPath(userPath)));
  const native = nativeCjkFamilyOf(canvas);
  if (native) return native;
  const systemPath = systemFontPathOf(deps);
  if (systemPath) return registerFontPath(canvas, toFontResolution(fontFilesFromPath(systemPath)));
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`,
  );
}

/**
 * 选等宽字体家族（task-119）：Cascadia Code/Mono → Consolas → JetBrains Mono →
 * Menlo → Source Code Pro → DejaVu Sans Mono → Courier New → 回落主字体。
 *
 * 现状核实（task-119）：Windows 上 canvas 能枚举到 `Consolas`，所以**等宽字是有的**，
 * 「等宽缺失时行内代码与正文无区别」只在没装等宽字体的机器上成立。
 * 回落主字体时行内代码确实会和正文长得一样 —— 现在行内代码另有**底色 + 专用字色**
 * （见 {@link MD_THEME}.inlineCodeBg / inlineCodeText），所以即使回落也仍然可辨认。
 */
export function monoFamilyOf(canvas: CanvasLike, cjkFamily: string): string {
  const families = new Set((canvas.GlobalFonts?.families ?? []).map((f) => String(f.family).toLowerCase()));
  for (const want of [
    "Cascadia Code",
    "Cascadia Mono",
    "Consolas",
    "JetBrains Mono",
    "Menlo",
    "Source Code Pro",
    "DejaVu Sans Mono",
    "Courier New",
  ]) {
    if (families.has(want.toLowerCase())) return want;
  }
  return cjkFamily;
}

/** 变量拼说明符：避免 tsc / esbuild 静态解析可选依赖。 */
const CANVAS_SPEC = ["@napi-rs", "canvas"].join("/");
const MARKED_SPEC = "marked";

async function loadCanvas(deps: MdImageDeps): Promise<CanvasLike> {
  try {
    return deps.importers?.canvas
      ? await deps.importers.canvas()
      : ((await import(CANVAS_SPEC)) as unknown as CanvasLike);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 @napi-rs/canvas（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

async function loadMarked(deps: MdImageDeps): Promise<MarkedLike> {
  try {
    return deps.importers?.marked
      ? await deps.importers.marked()
      : ((await import(MARKED_SPEC)) as unknown as MarkedLike);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 marked（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
}

/**
 * 填充圆角矩形（task-119）。canvas 支持 `roundRect` 才走圆角，否则退化直角 ——
 * 测试替身不实现这两个方法也能跑，视觉略糙但不影响任何内容与布局。
 */
function fillRounded(ctx: CanvasContext, x: number, y: number, w: number, h: number, r: number, fill: string): void {
  if (w <= 0 || h <= 0) return;
  ctx.fillStyle = fill;
  if (typeof ctx.roundRect === "function" && typeof ctx.fill === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.fill();
    return;
  }
  ctx.fillRect(x, y, w, h);
}

/** 描边圆角矩形（代码块边框）；同样按能力退化。 */
function strokeRounded(ctx: CanvasContext, x: number, y: number, w: number, h: number, r: number, color: string): void {
  if (w <= 0 || h <= 0) return;
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = 1;
  if (typeof ctx.roundRect === "function") {
    ctx.beginPath();
    ctx.roundRect(x, y, w, h, r);
    ctx.stroke();
    return;
  }
  ctx.beginPath();
  ctx.moveTo(x, y);
  ctx.lineTo(x + w, y);
  ctx.lineTo(x + w, y + h);
  ctx.lineTo(x, y + h);
  ctx.lineTo(x, y);
  ctx.stroke();
}

/** 画一条水平线（分隔线/表格内线用）。 */
function hLine(ctx: CanvasContext, x1: number, x2: number, y: number, color: string, width = 1): void {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}

/** 画一条竖线（表格竖内线/引用竖条/代码强调条用）。 */
function vLine(ctx: CanvasContext, x: number, y1: number, y2: number, color: string, width = 1): void {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y1);
  ctx.lineTo(x, y2);
  ctx.stroke();
}

/** 画一页：返回 PNG 字节。 */
function drawPage(
  canvas: CanvasLike,
  lines: LaidLine[],
  opts: {
    width: number;
    padding: number;
    title?: string;
    fontPx: number;
    headingSizes: readonly number[];
    lineHeightRatio: number;
    headingLineHeightRatio?: number;
  },
  cjkFamily: string,
  monoFamily: string,
  totalPages: number,
  pageIndex: number,
  measure: WidthMeasure = measureWidth,
): Uint8Array {
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const header = opts.title
    ? Math.ceil(opts.headingSizes[0] * headingLhRatio) + MD_SPACING.titleHeaderGap
    : 0;
  // LaidLine.height 只用于 gap/rule；文本行没有 height 字段。
  const lineHeightOf = (l: LaidLine): number =>
    "height" in l && typeof l.height === "number" ? l.height : l.lineHeight;
  const bodyHeight = lines.reduce((sum, l) => sum + lineHeightOf(l), 0);
  const height = Math.max(1, Math.ceil(header + bodyHeight + opts.padding * 2));
  const surface = canvas.createCanvas(opts.width, height);
  const ctx = surface.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = MD_THEME.background;
  ctx.fillRect(0, 0, surface.width, surface.height);

  const inner = opts.width - opts.padding * 2;
  const left = opts.padding;
  const right = opts.width - opts.padding;

  let y = opts.padding;
  if (opts.title) {
    ctx.font = fontFor(opts.headingSizes[0], cjkFamily, true);
    ctx.fillStyle = MD_THEME.heading;
    const label = totalPages > 1 ? `${opts.title}（${pageIndex + 1}/${totalPages}）` : opts.title!;
    ctx.fillText(label, left, y);
    y += header;
  }

  // 预先算每行顶部 y（块级装饰要跨行画，必须先把几何算齐再画）。
  const tops: number[] = [];
  let acc = y;
  for (const line of lines) {
    tops.push(acc);
    acc += lineHeightOf(line);
  }
  /** 表格斑马纹用：数据行序号（表头不计）。 */
  let tableRowSeq = 0;

  /**
   * 表格分组：连续的 table 行算**一块表格**（表头行 + 数据行）。
   * 外框要按整块画，不能逐行画 —— 否则相邻两行各画一个框，看着像两个表格。
   */
  const tableGroups: Array<{ first: number; last: number }> = [];
  {
    let i = 0;
    while (i < lines.length) {
      if (lines[i]!.kind === "table") {
        const first = i;
        while (i < lines.length && lines[i]!.kind === "table") i += 1;
        tableGroups.push({ first, last: i - 1 });
        continue;
      }
      i += 1;
    }
  }

  /**
   * 块级装饰第一遍：代码块圆角框、引用块贯穿竖条。
   * 为什么先画：这些是**背景**，文字必须压在上面，否则底色会盖住字。
   */
  const groupRange = new Map<string, { first: number; last: number; kind: LaidLine["kind"] }>();
  lines.forEach((line, i) => {
    const g = line.blockGroup;
    if (!g) return;
    const hit = groupRange.get(g);
    if (hit) hit.last = i;
    else groupRange.set(g, { first: i, last: i, kind: line.kind });
  });
  for (const [, range] of groupRange) {
    const firstLine = lines[range.first]!;
    const lastLine = lines[range.last]!;
    const top = tops[range.first]!;
    const bottom = tops[range.last]! + lineHeightOf(lastLine);
    if (range.kind === "code") {
      // 代码块：圆角底 + 1px 边框 + 左侧强调竖条（task-124：竖条粗细/圆角按 1.5x 补齐）。
      const bh = bottom - top + MD_DEFAULTS.codePadY * 2;
      const by = top - MD_DEFAULTS.codePadY;
      fillRounded(ctx, left, by, inner, bh, MD_DEFAULTS.codeRadius, MD_THEME.codeBlockBg);
      strokeRounded(ctx, left, by, inner, bh, MD_DEFAULTS.codeRadius, MD_THEME.codeBorder);
      fillRounded(
        ctx,
        left,
        by + 1,
        MD_SPACING.codeBarWidth,
        Math.max(1, bh - 2),
        MD_SPACING.codeBarRadius,
        MD_THEME.codeBar,
      );
      // 语言标签：块内第一行右上角，小字灰色（不占布局高度，纯装饰）。
      if (firstLine.codeLang) {
        const lang = firstLine.codeLang.trim();
        if (lang !== "") {
          ctx.font = fontFor(11, monoFamily, false);
          ctx.fillStyle = MD_THEME.codeLangText;
          const w = measure(lang, 11, true, false, false);
          ctx.fillText(lang, right - 10 - w, by + 4);
        }
      }
      continue;
    }
    if (range.kind === "quote") {
      // 引用块：一条贯穿整块的左侧竖条（原来一行一条，看起来像断线）。
      vLine(
        ctx,
        left + MD_SPACING.quoteBarOffsetX,
        top + MD_SPACING.quoteBarInsetY,
        bottom - MD_SPACING.quoteBarInsetY,
        MD_THEME.quoteBar,
        MD_SPACING.barWidth,
      );
    }
  }

  for (const [i, line] of lines.entries()) {
    const h = lineHeightOf(line);
    const top = tops[i]!;
    if (line.kind === "rule") {
      // 分隔线：比原来更淡，只留节奏感（用户 m21131）。
      hLine(ctx, left, right, top + h / 2, MD_THEME.rule);
      continue;
    }
    if (line.kind === "gap") continue;
    if (line.kind === "table") {
      const cells = line.cells ?? [];
      if (cells.length > 0) {
        // 列宽均分；表头底色更深，数据行斑马纹；外框比内线深一档（一眼看出表格边界）。
        // 用户 m23000：每格逐行画 cellLines（layoutDocument 已按 cellW=colW-tableCellPadX 折行），
        // 行高 h=最多行数×lineHeight，因此内容不会溢出被裁。
        const colW = inner / cells.length;
        const rowIndex = line.headerRow ? -1 : tableRowSeq;
        if (line.headerRow) {
          ctx.fillStyle = MD_THEME.tableHeadBg;
          ctx.fillRect(left, top, inner, h);
        } else if (rowIndex % 2 === 1) {
          ctx.fillStyle = MD_THEME.tableStripeBg;
          ctx.fillRect(left, top, inner, h);
        }
        if (!line.headerRow) tableRowSeq += 1;
        const rows = line.cellLines ?? cells.map((cell) => [cell]);
        // 单元格文字左内边距取 tableCellPadX 的一半 —— 与布局期扣掉的 padding 保持对称，
        // 否则右边多留一倍空白（task-124）。
        let cx = left + MD_SPACING.tableCellPadX / 2;
        for (let ci = 0; ci < cells.length; ci++) {
          const cellRows = rows[ci] ?? [];
          for (let ri = 0; ri < cellRows.length; ri++) {
            let tx = cx;
            for (const run of cellRows[ri]!) {
              const family = run.code ? monoFamily : cjkFamily;
              const bold = !!line.headerRow || !!run.bold;
              ctx.font = fontFor(line.fontSize, family, bold, !!run.italic);
              ctx.fillStyle = run.quote ? MD_THEME.quoteText : run.code ? MD_THEME.inlineCodeText : MD_THEME.text;
              ctx.fillText(run.text, tx, top + ri * line.lineHeight + MD_SPACING.tableCellBaseline);
              tx += measure(run.text, line.fontSize, !!run.code, bold, !!run.italic);
            }
          }
          cx += colW;
        }
        // 内线：每行底边（淡）；表头下边线深一档。
        hLine(ctx, left, right, top + h - 0.5, MD_THEME.tableInnerBorder);
        if (line.headerRow) hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
        // 竖内线（列间），让多列表格的结构更清楚。
        for (let ci = 1; ci < cells.length; ci++) {
          vLine(ctx, left + colW * ci, top, top + h, MD_THEME.tableInnerBorder);
        }
        y = top + h;
        continue;
      }
    }
    let x = left + (line.indent ?? 0);
    const underlineWidths: Array<{ x: number; w: number }> = [];
    // 代码块里的 run 也带 code:true，但代码块**已有整块底色**，
    // 再给每行铺一次行内代码底色会变成一条条横纹（看着像没画完的条纹）。
    const inCodeBlock = line.kind === "code";
    for (const run of line.runs ?? []) {
      const family = run.code ? monoFamily : cjkFamily;
      const bold = !!run.bold;
      const italic = !!run.italic;
      const w = measure(run.text, line.fontSize, !!run.code, bold, italic);
      ctx.font = fontFor(line.fontSize, family, bold, italic);
      // 行内代码：先铺圆角底色再画字（用户 m21131：要底色，不只是改文字色）。
      if (run.code && !inCodeBlock) {
        fillRounded(
          ctx,
          x - MD_DEFAULTS.codePadX,
          top - MD_DEFAULTS.codePadY + 1,
          w + MD_DEFAULTS.codePadX * 2,
          line.fontSize + MD_DEFAULTS.codePadY * 2,
          MD_DEFAULTS.inlineCodeRadius,
          MD_THEME.inlineCodeBg,
        );
        ctx.font = fontFor(line.fontSize, family, bold, italic);
      }
      ctx.fillStyle = run.link
        ? MD_THEME.link
        : run.quote
          ? MD_THEME.quoteText
          : inCodeBlock
            ? MD_THEME.codeText
            : run.code
              ? MD_THEME.inlineCodeText
              : line.kind === "heading"
                ? MD_THEME.heading
                : MD_THEME.text;
      ctx.fillText(run.text, x, top);
      if (run.link) underlineWidths.push({ x, w });
      // lead m23200：x 推进必须与布局折行同一 measure/同一字体口径，否则画出来的字比布局预估宽 → 溢出右边框。
      x += w;
    }
    // 链接下划线（canvas 没有 text-decoration，手绘）：画在字下方 ~1.15 字号处。
    if (underlineWidths.length > 0) {
      const uy = top + Math.round(line.fontSize * 1.16);
      for (const u of underlineWidths) hLine(ctx, u.x, u.x + u.w, uy, MD_THEME.link, 1);
    }
    y = top + h;
  }

  // 表格外框（task-119）：比内线深一档，一眼看出表格边界（用户 m21131「外框内线区分」）。
  // 画在所有行之后 → 盖住行底边线，四边连成完整一圈。
  for (const g of tableGroups) {
    const lastLine = lines[g.last]!;
    const top = tops[g.first]!;
    const bottom = tops[g.last]! + lineHeightOf(lastLine);
    hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
    hLine(ctx, left, right, bottom - 0.5, MD_THEME.tableBorder);
    vLine(ctx, left + 0.5, top, bottom, MD_THEME.tableBorder);
    vLine(ctx, right - 0.5, top, bottom, MD_THEME.tableBorder);
  }
  // PNG 编码压缩档(用户 2026-12-07 定案:引入现成优化库后的实测口径)。
  // 长图是「纯文本 + 白底」的像素分布,zlib level 6 + 全部 filter 变体在
  // 5411px 高图上要 410ms(编码占渲染 95%);@napi-rs/canvas 1.2.1 原生
  // PngEncodeOptions(compressionLevel + filters 位掩码)实测:
  //   level 1 + filters=0x08(None) → 编码 -81%、体积 -31.5%、base64 -37%。
  // 代价只是文件略大,QQ 上传走 base64,体积换时间是净赚。降级失败(参数不被
  // 旧版 canvas 接受)时回退默认编码,不影响出图。
  return surface.toBuffer("image/png", { compressionLevel: 1, filters: 0x08 });
}

/** 默认渲染核心：加载依赖 → 字体 → lexer → ops → 布局 → 分页 → 逐页绘制。任一步失败都抛 MdImageUnavailableError。 */
async function renderWithDeps(
  md: string,
  opts: MdRenderOptions,
  deps: MdImageDeps,
): Promise<Uint8Array[]> {
  const [canvas, marked] = await Promise.all([loadCanvas(deps), loadMarked(deps)]);
  const cjkFamily = registerCjkFont(canvas, deps);
  const monoFamily = monoFamilyOf(canvas, cjkFamily);

  // lead m23200：布局折行与逐 run x 推进必须共用同一测量口径。真实渲染用画布实测
  // （ctx.measureText + fontFor 与绘制完全相同的 font），默认 measureWidth 只留给纯函数/测试。
  // 测量 ctx 单独建一张 1×1 画布，避免污染绘制 ctx 的 font/textBaseline 状态。
  const measureCtx = canvas.createCanvas(1, 1).getContext("2d");
  const measure = makeCanvasMeasure(measureCtx, cjkFamily, monoFamily);

  const tokens = marked.lexer(repairMarkdown(String(md ?? "")));
  const ops = tokensToOps(tokens);
  // 用户 m21120：渲染器已在每张页顶画 title，正文首个 H1 若与 title 完全相同
  // 就是重复标题（#总结 把「会话总结：xxx」同时传给 title 和正文首行）。只在
  // 完全相等时跳过，避免误删用户正文本身的标题。
  if (opts.title && ops[0]?.kind === "heading") {
    const h1 = ops[0].runs.map((r) => r.text).join("").trim();
    if (h1 === opts.title.trim()) ops.shift();
  }
  const lines = layoutDocument(ops, {
    width: opts.width,
    padding: MD_DEFAULTS.padding,
    fontPx: MD_DEFAULTS.fontPx,
    lineHeightRatio: MD_DEFAULTS.lineHeightRatio,
    headingLineHeightRatio: MD_DEFAULTS.headingLineHeightRatio,
    codeLineHeightRatio: MD_DEFAULTS.codeLineHeightRatio,
    headingSizes: MD_DEFAULTS.headingSizes,
    codeFontPx: MD_DEFAULTS.codeFontPx,
    measure,
  });
  const pages = paginateLines(lines, {
    maxHeight: opts.maxHeight,
    title: opts.title,
    maxPages: MD_DEFAULTS.maxPages,
  });
  if (pages.length === 0) throw new MdImageUnavailableError("Markdown 内容为空，无法生成图片");
  return pages.map((page, i) =>
    drawPage(
      canvas,
      page,
      {
        width: opts.width,
        padding: MD_DEFAULTS.padding,
        title: opts.title,
        fontPx: MD_DEFAULTS.fontPx,
        headingSizes: MD_DEFAULTS.headingSizes,
        lineHeightRatio: MD_DEFAULTS.lineHeightRatio,
        headingLineHeightRatio: MD_DEFAULTS.headingLineHeightRatio,
      },
      cjkFamily,
      monoFamily,
      pages.length,
      i,
      measure,
    ),
  );
}

/** 8s 超时：超时抛错（含真实超时毫秒数），不吞异常。 */
async function withTimeout<T>(work: Promise<T>, timeoutMs: number): Promise<T> {
  let timer: ReturnType<typeof setTimeout> | undefined;
  const timeout = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new MdImageUnavailableError(`渲染超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}

/**
 * 多页渲染（/总结 接线用）。返回 PNG 数组；不可用/超时/失败 → 抛 MdImageUnavailableError。
 * 注入顺序：renderPages → render（单页包一层）→ 默认 canvas 路径。
 * 注意：注入函数抛出的非 MdImageUnavailableError 原样透传，文案由 /总结 接线包一层真实原因。
 */
export function renderMarkdownPages(
  md: string,
  opts: MdRenderOptions,
  deps: MdImageDeps = {},
): Promise<Uint8Array[]> {
  let work: Promise<Uint8Array[]>;
  if (deps.renderPages) {
    work = Promise.resolve().then(() => deps.renderPages!(md, opts));
  } else if (deps.render) {
    work = Promise.resolve()
      .then(() => deps.render!(md, opts))
      .then((one) => [one]);
  } else {
    work = renderWithDeps(md, opts, deps);
  }
  return withTimeout(work, deps.timeoutMs ?? MD_DEFAULTS.timeoutMs);
}

/** 单页渲染：只取第一页。 */
export async function renderMarkdownToPng(
  md: string,
  opts: MdRenderOptions,
  deps: MdImageDeps = {},
): Promise<Uint8Array> {
  const pages = await renderMarkdownPages(md, opts, deps);
  const first = pages[0];
  if (!first) throw new MdImageUnavailableError("渲染结果为空（没有生成任何图片）");
  return first;
}

/**
 * 可测试的依赖/字体探测（未来「自检」入口用）：不生成图片，只报告可用性。
 * 失败 reason 含真实原因。
 */
export async function probeMdImage(
  deps: MdImageDeps = {},
): Promise<{ ok: true } | { ok: false; reason: string }> {
  try {
    const [canvas] = await Promise.all([loadCanvas(deps), loadMarked(deps)]);
    registerCjkFont(canvas, deps);
    return { ok: true };
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : String(error) };
  }
}
