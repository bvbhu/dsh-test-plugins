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
import { join } from "node:path";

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
  /** 用户字体目录（默认 ~/.as-one/fonts）。 */
  userFontDir?: string;
  /** 系统字体候选覆盖（按优先级）。 */
  systemFonts?: readonly string[];
  /** 整体超时（默认 8000ms）。 */
  timeoutMs?: number;
}

/** canvas 模块窄投影（@napi-rs/canvas 的运行时形状，不静态 import 类型）。 */
export interface CanvasLike {
  createCanvas(width: number, height: number): CanvasSurface;
  GlobalFonts: {
    registerFromPath(path: string, family: string): string | null;
    families: Array<{ family: string }>;
  };
}

export interface CanvasSurface {
  width: number;
  height: number;
  getContext(kind: "2d"): CanvasContext;
  toBuffer(kind: "image/png"): Uint8Array;
}

export interface CanvasContext {
  font: string;
  fillStyle: string;
  strokeStyle: string;
  textBaseline: string;
  fillText(text: string, x: number, y: number): void;
  fillRect(x: number, y: number, w: number, h: number): void;
  beginPath(): void;
  moveTo(x: number, y: number): void;
  lineTo(x: number, y: number): void;
  stroke(): void;
  measureText(text: string): { width: number };
}

export interface MarkedLike {
  lexer(md: string): MdToken[];
}

/** 绘制参数（与 lead 定案一致）。 */
export const MD_DEFAULTS = {
  width: 760,
  fontPx: 17,
  lineHeightRatio: 1.55,
  padding: 24,
  maxHeight: 3600,
  maxPages: 3,
  headingSizes: [26, 22, 19] as const,
  codeFontPx: 15,
  timeoutMs: 8000,
  truncatedSuffix: "…（已截断）",
} as const;

export interface TextRun {
  text: string;
  bold?: boolean;
  italic?: boolean;
  code?: boolean;
  quote?: boolean;
}

export type DrawOp =
  | { kind: "heading"; depth: number; runs: TextRun[] }
  | { kind: "paragraph"; runs: TextRun[] }
  | { kind: "quote"; runs: TextRun[] }
  | { kind: "listItem"; ordered: boolean; marker: string; runs: TextRun[] }
  | { kind: "codeblock"; code: string }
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
      !!last.quote === !!run.quote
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
      // 链接/图片只显示文字（用户定案：不画下划线，不支持图片）。
      out.push(...inlineRuns(tok.tokens, inherited));
      if (tok.text && !tok.tokens?.length) out.push({ text: tok.text, ...inherited });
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
        const depth = Math.min(3, Math.max(1, tok.depth ?? 1));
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
        (tok.items ?? []).forEach((item, i) => {
          const marker = tok.ordered ? `${(tok.depth ?? 0) + i + 1}. ` : "• ";
          const runs: TextRun[] = [{ text: marker }];
          const inline: MdToken[] = [];
          for (const it of item.tokens ?? []) {
            if (it.type === "code") {
              // marked 把列表项内的围栏代码作为 code token 直接挂在 item.tokens 上；
              // 不特判就会把 ``` 当普通文字画出来（用户 m20530 截图）。
              ops.push({ kind: "codeblock", code: String(it.text ?? "") });
            } else {
              inline.push(it);
            }
          }
          runs.push(...inlineRuns(inline));
          ops.push({ kind: "listItem", ordered: !!tok.ordered, marker, runs });
        });
        break;
      }
      case "code": {
        ops.push({ kind: "codeblock", code: String(tok.text ?? "") });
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
      ops.push({ kind: "gap", height: 8 });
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
  measure?: WidthMeasure;
}

/** 绘制指令 → 逐行布局（纯函数）。 */
export function layoutDocument(ops: DrawOp[], opts: LayoutOptions): LaidLine[] {
  const measure = opts.measure ?? measureWidth;
  const inner = opts.width - opts.padding * 2;
  const bodyLh = Math.ceil(opts.fontPx * opts.lineHeightRatio);
  const lines: LaidLine[] = [];
  for (const op of ops) {
    if (op.kind === "gap") {
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: op.height });
      continue;
    }
    if (op.kind === "rule") {
      lines.push({ kind: "rule", fontSize: 0, lineHeight: 0, height: 12 });
      continue;
    }
    if (op.kind === "codeblock") {
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: 6 });
      for (const codeLine of op.code.split(/\r?\n/)) {
        const wrapped = wrapRuns([{ text: codeLine, code: true }], inner, measure, opts.codeFontPx);
        for (const w of wrapped) {
          lines.push({
            kind: "code",
            runs: w,
            fontSize: opts.codeFontPx,
            lineHeight: Math.ceil(opts.codeFontPx * opts.lineHeightRatio),
            indent: 8,
          });
        }
      }
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: 6 });
      continue;
    }
    if (op.kind === "tableRow") {
      // 用户 m23000：表格单元格原先只画单行，长文本溢出画布被裁 → 内容直接丢失。
      // 列宽在布局期算（与 drawPage 同口径：inner/cells.length），每格留 6px 左右内边距；
      // 单元格整体按列宽 wrapRuns（复用 token 化换行：数字串/路径不拆、中文按字断），
      // 行高取本行所有单元格最高者——宁可表格变高，不许裁字。
      const colW = op.cells.length > 0 ? inner / op.cells.length : inner;
      const cellW = Math.max(1, colW - 12);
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
    const depth = op.kind === "heading" ? Math.min(3, Math.max(1, op.depth)) : 0;
    const fontPx = depth ? opts.headingSizes[depth - 1]! : opts.fontPx;
    const lh = Math.ceil(fontPx * opts.lineHeightRatio);
    for (const seg of splitNewlines(op.runs)) {
      const wrapped = wrapRuns(seg, inner, measure, fontPx);
      for (const w of wrapped) {
        lines.push({
          kind: op.kind === "heading" ? "heading" : op.kind === "listItem" ? "list" : op.kind === "quote" ? "quote" : "body",
          runs: w,
          fontSize: fontPx,
          lineHeight: lh,
          indent: 0,
          depth: depth || undefined,
        });
      }
    }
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
  const titleHeight = opts.title ? Math.ceil(fontPx * MD_DEFAULTS.lineHeightRatio) + 12 : 0;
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

/** 系统字体候选（用户 2026-12-03 08:34 定案：仅在用户字体目录找不到时使用）。 */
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
 * 字体查找顺序（用户 2026-12-03 08:34 定案）：
 * 1. ~/.as-one/fonts/ 下第一个可用 .ttf/.otf/.ttc（按文件名排序；含 Regular 者优先）；
 * 2. 系统字体（Windows msyh.ttc → msyhbd.ttc → simhei.ttf）；
 * 3. 都没有 → 抛 MdImageUnavailableError（大声失败，文案含目录路径）。
 */
export function resolveCjkFontPath(deps: MdImageDeps = {}): FontResolution {
  if (deps.resolveFont) return deps.resolveFont(deps);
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
      if (existsSync(path)) return { path, family: "AsOneCjk" };
    }
  } catch {
    // 目录不存在=情况 2，继续系统字体。
  }
  for (const path of deps.systemFonts ?? SYSTEM_FONT_CANDIDATES) {
    if (existsSync(path)) return { path, family: "AsOneCjk" };
  }
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userDir} 或 ~/.as-one/fonts/）`,
  );
}

/** 注册字体到 canvas；注册失败大声抛错，含字体路径。 */
export function registerCjkFont(canvas: CanvasLike, deps: MdImageDeps = {}): string {
  const font = resolveCjkFontPath(deps);
  try {
    const registered = canvas.GlobalFonts.registerFromPath(font.path, font.family);
    if (registered) return font.family;
  } catch (error) {
    throw new MdImageUnavailableError(
      `字体注册失败（${font.path}）：${error instanceof Error ? error.message : String(error)}`,
    );
  }
  throw new MdImageUnavailableError(`字体注册失败（${font.path}）：canvas 未返回 family`);
}

/** 选等宽字体家族：consolas / Courier New 有则用一个，否则回落主字体。 */
export function monoFamilyOf(canvas: CanvasLike, cjkFamily: string): string {
  const families = new Set((canvas.GlobalFonts.families ?? []).map((f) => String(f.family).toLowerCase()));
  if (families.has("consolas")) return "Consolas";
  if (families.has("courier new")) return "Courier New";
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

/** 画一页：返回 PNG 字节。 */
function drawPage(
  canvas: CanvasLike,
  lines: LaidLine[],
  opts: { width: number; padding: number; title?: string; fontPx: number; headingSizes: readonly number[]; lineHeightRatio: number },
  cjkFamily: string,
  monoFamily: string,
  totalPages: number,
  pageIndex: number,
  measure: WidthMeasure = measureWidth,
): Uint8Array {
  const header = opts.title ? Math.ceil(opts.headingSizes[0] * opts.lineHeightRatio) + 12 : 0;
  // LaidLine.height 只用于 gap/rule；文本行没有 height 字段。
  const bodyHeight = lines.reduce(
    (sum, l) => sum + ("height" in l && typeof l.height === "number" ? l.height : l.lineHeight),
    0,
  );
  const height = Math.max(1, Math.ceil(header + bodyHeight + opts.padding * 2));
  const surface = canvas.createCanvas(opts.width, height);
  const ctx = surface.getContext("2d");
  ctx.textBaseline = "top";
  ctx.fillStyle = "#ffffff";
  ctx.fillRect(0, 0, surface.width, surface.height);

  let y = opts.padding;
  if (opts.title) {
    ctx.font = fontFor(opts.headingSizes[0], cjkFamily, true);
    ctx.fillStyle = "#1a1a1a";
    const label = totalPages > 1 ? `${opts.title}（${pageIndex + 1}/${totalPages}）` : opts.title!;
    ctx.fillText(label, opts.padding, y);
    y += header;
  }

  const inner = opts.width - opts.padding * 2;
  for (const line of lines) {
    const h = "height" in line && typeof line.height === "number" ? line.height : line.lineHeight;
    if (line.kind === "rule") {
      ctx.strokeStyle = "#cccccc";
      ctx.beginPath();
      ctx.moveTo(opts.padding, y + h / 2);
      ctx.lineTo(opts.width - opts.padding, y + h / 2);
      ctx.stroke();
      y += h;
      continue;
    }
    if (line.kind === "gap") {
      y += h;
      continue;
    }
    if (line.kind === "code") {
      ctx.fillStyle = "#f3f3f3";
      ctx.fillRect(opts.padding, y, inner, h);
    }
    if (line.kind === "table") {
      const cells = line.cells ?? [];
      if (cells.length > 0) {
        // 列宽均分；表头行加粗 + 顶部/底部边线，数据行底部细线（用户定案：看得到表格结构）。
        // 用户 m23000：每格改为逐行画 cellLines（layoutDocument 已按 cellW=colW-12 折行），
        // 行高 h=最多行数×lineHeight，因此内容不会溢出被裁。
        const colW = inner / cells.length;
        if (line.headerRow) {
          ctx.fillStyle = "#f7f7f7";
          ctx.fillRect(opts.padding, y, inner, h);
        }
        const rows = line.cellLines ?? cells.map((cell) => [cell]);
        let cx = opts.padding + 6;
        for (let ci = 0; ci < cells.length; ci++) {
          const cellRows = rows[ci] ?? [];
          for (let ri = 0; ri < cellRows.length; ri++) {
            let tx = cx;
            for (const run of cellRows[ri]!) {
              const family = run.code ? monoFamily : cjkFamily;
              const bold = !!line.headerRow || !!run.bold;
              ctx.font = fontFor(line.fontSize, family, bold, !!run.italic);
              ctx.fillStyle = "#222222";
              ctx.fillText(run.text, tx, y + ri * line.lineHeight + 4);
              tx += measure(run.text, line.fontSize, !!run.code, bold, !!run.italic);
            }
          }
          cx += colW;
        }
        ctx.strokeStyle = line.headerRow ? "#999999" : "#dddddd";
        ctx.beginPath();
        ctx.moveTo(opts.padding, y + h - 1);
        ctx.lineTo(opts.width - opts.padding, y + h - 1);
        ctx.stroke();
        if (line.headerRow) {
          ctx.beginPath();
          ctx.moveTo(opts.padding, y + 1);
          ctx.lineTo(opts.width - opts.padding, y + 1);
          ctx.stroke();
        }
        y += h;
        continue;
      }
    }
    let x = opts.padding + (line.indent ?? 0);
    for (const run of line.runs ?? []) {
      const family = run.code ? monoFamily : cjkFamily;
      const bold = !!run.bold;
      const italic = !!run.italic;
      ctx.font = fontFor(line.fontSize, family, bold, italic);
      ctx.fillStyle = run.quote ? "#666666" : run.code ? "#333333" : "#222222";
      ctx.fillText(run.text, x, y);
      // lead m23200：x 推进必须与布局折行同一 measure/同一字体口径，否则画出来的字比布局预估宽 → 溢出右边框。
      x += measure(run.text, line.fontSize, !!run.code, bold, italic);
    }
    y += h;
  }
  return surface.toBuffer("image/png");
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
