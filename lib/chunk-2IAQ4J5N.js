import {
  loadBindings,
  resolveSessionRef,
  targetOfRoute
} from "./chunk-DOFPR7X3.js";

// src/md-image.ts
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { basename, dirname, extname, join } from "node:path";
var MdImageUnavailableError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "MdImageUnavailableError";
  }
};
var fontPathsProvider;
function setMdFontPathsProvider(next) {
  fontPathsProvider = next;
}
function fontPathsOf(deps) {
  if (deps.fontPaths) return deps.fontPaths;
  if (!fontPathsProvider) return {};
  try {
    return fontPathsProvider() ?? {};
  } catch {
    return {};
  }
}
var MD_DEFAULTS = {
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
  headingSizes: [39, 35, 30, 27, 26, 24],
  codeFontPx: 23,
  timeoutMs: 8e3,
  truncatedSuffix: "…（已截断）",
  /** 行内代码底色内边距（左右/上下，px）。 */
  codePadX: 5,
  codePadY: 3,
  /** 圆角半径（px）：代码块外框、行内代码底色。 */
  codeRadius: 9,
  inlineCodeRadius: 5
};
var MD_SPACING = {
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
  titleHeaderGap: 21
};
var MD_THEME = {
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
  link: "#0969da"
};
function isWideChar(ch) {
  const c = ch.codePointAt(0) ?? 0;
  return c >= 4352 && c <= 4447 || c >= 11904 && c <= 42191 || c >= 44032 && c <= 55203 || c >= 63744 && c <= 64255 || c >= 65072 && c <= 65135 || c >= 65280 && c <= 65376 || c >= 65504 && c <= 65510 || c >= 131072 && c <= 262143;
}
function measureWidth(text, fontPx = MD_DEFAULTS.fontPx, mono = false, _bold = false, _italic = false) {
  const unit = mono ? fontPx * 0.62 : fontPx * 0.55;
  let w = 0;
  for (const ch of text) w += isWideChar(ch) ? fontPx : unit;
  return w;
}
function fontFor(fontPx, family, bold = false, italic = false) {
  return `${italic ? "italic " : ""}${bold ? "bold " : ""}${fontPx}px "${family}"`;
}
function makeCanvasMeasure(ctx, cjkFamily, monoFamily) {
  const cache = /* @__PURE__ */ new Map();
  return (text, fontPx = MD_DEFAULTS.fontPx, mono = false, bold = false, italic = false) => {
    const key = `${mono ? "m" : "n"}|${bold ? "b" : ""}${italic ? "i" : ""}|${fontPx}|${text}`;
    const hit = cache.get(key);
    if (hit !== void 0) return hit;
    ctx.font = fontFor(fontPx, mono ? monoFamily : cjkFamily, bold, italic);
    const w = ctx.measureText(text).width;
    cache.set(key, w);
    return w;
  };
}
var TOKEN_CHARS = /[A-Za-z0-9._:\-/+#@%&=?]/;
function atomizeRuns(runs) {
  const atoms = [];
  for (const run of runs) {
    let buf = "";
    for (const ch of run.text) {
      if (TOKEN_CHARS.test(ch)) buf += ch;
      else {
        if (buf !== "") {
          atoms.push({ text: buf, run });
          buf = "";
        }
        atoms.push({ text: ch, run });
      }
    }
    if (buf !== "") atoms.push({ text: buf, run });
  }
  return atoms;
}
function mergeRuns(runs) {
  const out = [];
  for (const run of runs) {
    const last = out[out.length - 1];
    if (last && !!last.bold === !!run.bold && !!last.italic === !!run.italic && !!last.code === !!run.code && !!last.quote === !!run.quote && !!last.link === !!run.link) {
      last.text += run.text;
    } else {
      out.push({ ...run });
    }
  }
  return out;
}
function wrapRuns(runs, maxWidth, measure = measureWidth, fontPx = MD_DEFAULTS.fontPx) {
  const atoms = atomizeRuns(runs);
  const out = [];
  let line = [];
  let width = 0;
  const flush = () => {
    while (line.length > 0 && /^\s+$/.test(line[line.length - 1].text)) line.pop();
    if (line.length > 0) out.push(mergeRuns(line));
    line = [];
    width = 0;
  };
  for (const atom of atoms) {
    const mono = !!atom.run.code;
    const bold = !!atom.run.bold;
    const italic = !!atom.run.italic;
    const aw = measure(atom.text, fontPx, mono, bold, italic);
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
    if (line.length === 0 && /^\s$/.test(atom.text) && atoms.length > 1) continue;
    if (width + aw > maxWidth && line.length > 0) flush();
    line.push({ ...atom.run, text: atom.text });
    width += aw;
  }
  flush();
  return out.length > 0 ? out : [[]];
}
function inlineRuns(tokens, inherited = {}) {
  const out = [];
  for (const tok of tokens ?? []) {
    if (tok.type === "text" || tok.type === "escape" || tok.type === "del") {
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
      if (tok.type === "link") {
        const linkRuns = inlineRuns(tok.tokens, { ...inherited, link: true });
        out.push(...linkRuns.length ? linkRuns : [{ text: tok.text ?? "", ...inherited, link: true }]);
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
function splitNewlines(runs) {
  const out = [[]];
  for (const run of runs) {
    const parts = run.text.split("\n");
    parts.forEach((part, i) => {
      if (i > 0) out.push([]);
      if (part !== "") out[out.length - 1].push({ ...run, text: part });
    });
  }
  return out;
}
function repairMarkdown(md) {
  const lines = String(md ?? "").split("\n");
  const out = [...lines];
  for (let i = 0; i < lines.length; i++) {
    const next = lines[i + 1] ?? "";
    const cur = lines[i] ?? "";
    if (cur.trim() !== "" && cur.includes("|") && isDelimiterLine(next)) {
      const width = cellsOf(cur).length;
      if (width > 0) {
        out[i] = normalizeHeader(cur);
        out[i + 1] = delimiterOf(width);
      }
      i += 1;
      continue;
    }
    if (isDelimiterLine(cur) && cur.includes("|")) {
      out[i] = normalizeDelimiter(cur);
    }
  }
  return out.join("\n");
}
function isDelimiterLine(line) {
  const t = line.trim();
  if (t === "") return false;
  if (!/[—–－-]/.test(t)) return false;
  return /^[|:—–－\- ]*$/.test(t);
}
function cellsOf(line) {
  const parts = line.trim().split("|");
  if (parts.length > 0 && parts[0].trim() === "") parts.shift();
  if (parts.length > 0 && parts[parts.length - 1].trim() === "") parts.pop();
  return parts.map((c) => c.trim());
}
function delimiterOf(width) {
  return `| ${Array.from({ length: width }, () => "---").join(" | ")} |`;
}
function normalizeDelimiter(line) {
  const width = cellsOf(line).length;
  return width > 0 ? delimiterOf(width) : line;
}
function normalizeHeader(line) {
  const cells = cellsOf(line);
  if (cells.length === 0) return line;
  return `| ${cells.join(" | ")} |`;
}
function tokensToOps(tokens) {
  const ops = [];
  for (const tok of tokens ?? []) {
    switch (tok.type) {
      case "heading": {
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
        const cellsOfRow = (cells) => (cells ?? []).map((cell) => {
          const runs = inlineRuns(cell.tokens);
          return runs.length ? runs : [{ text: cell.text ?? "" }];
        });
        const headerCells = cellsOfRow(tok.header);
        const width = headerCells.length;
        if (width > 0) {
          ops.push({ kind: "tableRow", cells: headerCells, headerRow: true });
          for (const row of tok.rows ?? []) {
            const cells = cellsOfRow(row);
            const padded = cells.slice(0, width);
            while (padded.length < width) padded.push([]);
            ops.push({ kind: "tableRow", cells: padded, headerRow: false });
          }
        } else {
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
        const listDepth = Math.max(0, Math.min(3, tok.depth ?? 0));
        (tok.items ?? []).forEach((item, i) => {
          const marker = tok.ordered ? `${(tok.depth ?? 0) + i + 1}. ` : "• ";
          const runs = [{ text: marker }];
          const inline = [];
          for (const it of item.tokens ?? []) {
            if (it.type === "code") {
              ops.push({ kind: "codeblock", code: String(it.text ?? ""), ...it.lang ? { lang: String(it.lang) } : {} });
            } else if (it.type === "list") {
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
        ops.push({ kind: "codeblock", code: String(tok.text ?? ""), ...tok.lang ? { lang: String(tok.lang) } : {} });
        break;
      }
      case "hr": {
        ops.push({ kind: "rule" });
        break;
      }
      case "space":
      case "def":
        break;
      // 空行不画（段落间距由 gap 统一给）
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
function layoutDocument(ops, opts) {
  const measure = opts.measure ?? measureWidth;
  const inner = opts.width - opts.padding * 2;
  const bodyLh = Math.ceil(opts.fontPx * opts.lineHeightRatio);
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const codeLhRatio = opts.codeLineHeightRatio ?? MD_DEFAULTS.codeLineHeightRatio;
  const codePadX = MD_DEFAULTS.codePadX;
  const codePadY = MD_DEFAULTS.codePadY;
  const lines = [];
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
      const group = `code-${blockSeq++}`;
      const codeIndent = codePadX * 2;
      const codeInner = Math.max(1, inner - codeIndent);
      const codeLh = Math.ceil(opts.codeFontPx * codeLhRatio);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapTop });
      const codeLines = [];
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
            ...li === 0 && wi === 0 && op.lang ? { codeLang: op.lang } : {}
          });
        }
      }
      if (codeLines.length === 0) {
        codeLines.push({
          kind: "code",
          runs: [],
          fontSize: opts.codeFontPx,
          lineHeight: codeLh,
          indent: codeIndent,
          blockGroup: group,
          ...op.lang ? { codeLang: op.lang } : {}
        });
      }
      codeLines[0].blockFirst = true;
      codeLines[codeLines.length - 1].blockLast = true;
      lines.push(...codeLines);
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: MD_SPACING.codeGapBottom });
      continue;
    }
    if (op.kind === "tableRow") {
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
        indent: 0
      });
      continue;
    }
    const depth = op.kind === "heading" ? Math.min(opts.headingSizes.length, Math.max(1, op.depth)) : 0;
    const fontPx = depth ? opts.headingSizes[depth - 1] : opts.fontPx;
    const lh = Math.ceil(fontPx * (depth ? headingLhRatio : opts.lineHeightRatio));
    const listIndent = op.kind === "listItem" ? Math.max(0, Math.min(3, op.listDepth ?? 0)) * MD_SPACING.listIndentPerLevel : 0;
    const availWidth = Math.max(1, inner - listIndent);
    const opRuns = depth ? op.runs.map((r) => ({ ...r, bold: true })) : op.runs;
    const quoteGroup = op.kind === "quote" ? `quote-${blockSeq++}` : void 0;
    const quoteLines = [];
    for (const seg of splitNewlines(opRuns)) {
      const wrapped = wrapRuns(seg, availWidth, measure, fontPx);
      for (const w of wrapped) {
        quoteLines.push({
          kind: op.kind === "heading" ? "heading" : op.kind === "listItem" ? "list" : op.kind === "quote" ? "quote" : "body",
          runs: w,
          fontSize: fontPx,
          lineHeight: lh,
          indent: op.kind === "quote" ? MD_SPACING.quoteIndent : listIndent,
          depth: depth || void 0,
          ...op.kind === "listItem" ? { listDepth: op.listDepth ?? 0 } : {},
          ...quoteGroup ? { blockGroup: quoteGroup } : {}
        });
      }
    }
    if (quoteGroup && quoteLines.length > 0) {
      quoteLines[0].blockFirst = true;
      quoteLines[quoteLines.length - 1].blockLast = true;
    }
    lines.push(...quoteLines);
  }
  return lines;
}
function paginateLines(lines, opts) {
  const maxPages = opts.maxPages ?? MD_DEFAULTS.maxPages;
  const suffix = opts.suffix ?? MD_DEFAULTS.truncatedSuffix;
  const fontPx = opts.fontPx ?? MD_DEFAULTS.headingSizes[0];
  const titleHeight = opts.title ? Math.ceil(fontPx * MD_DEFAULTS.lineHeightRatio) + MD_SPACING.titleGap : 0;
  const pages = [];
  let cur = [];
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
      ...capped[capped.length - 1],
      {
        kind: "truncated",
        runs: [{ text: suffix }],
        fontSize: MD_DEFAULTS.fontPx,
        lineHeight: Math.ceil(MD_DEFAULTS.fontPx * MD_DEFAULTS.lineHeightRatio)
      }
    ];
  }
  return capped;
}
var SYSTEM_FONT_CANDIDATES = [
  "C:\\Windows\\Fonts\\msyh.ttc",
  "C:\\Windows\\Fonts\\msyhbd.ttc",
  "C:\\Windows\\Fonts\\simhei.ttf",
  "/usr/share/fonts/opentype/noto/NotoSansCJK-Regular.ttc",
  "/System/Library/Fonts/PingFang.ttc"
];
function userFontDirOf(deps = {}) {
  return deps.userFontDir ?? join(homedir(), ".as-one", "fonts");
}
function fontFilesFromPath(path) {
  const bold = boldSiblingPathOf(path);
  return bold ? { regular: path, bold } : { regular: path };
}
function toFontResolution(files) {
  return {
    path: files.regular,
    family: "AsOneCjk",
    ...files.bold ? { boldPath: files.bold } : {}
  };
}
function resolveFontFiles(deps = {}) {
  const configured = fontPathsOf(deps);
  const regularRaw = (configured.regular ?? "").trim();
  if (regularRaw !== "") {
    if (!existsSync(regularRaw)) {
      throw new MdImageUnavailableError(
        `字体路径不存在（设置项 bot.md.font.regular）：${regularRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`
      );
    }
    const boldRaw = (configured.bold ?? "").trim();
    if (boldRaw !== "") {
      if (!existsSync(boldRaw)) {
        throw new MdImageUnavailableError(
          `字体路径不存在（设置项 bot.md.font.bold）：${boldRaw}（请在面板改成有效文件，或清空该设置恢复自动查找）`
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
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`
  );
}
function boldSiblingPathOf(regularPath) {
  const base = basename(regularPath);
  const ext = extname(base);
  const stem = base.slice(0, base.length - ext.length);
  if (!/regular/i.test(stem)) return void 0;
  const candidate = join(dirname(regularPath), `${stem.replace(/regular/i, "Bold")}${ext}`);
  try {
    if (existsSync(candidate)) return candidate;
  } catch {
  }
  return void 0;
}
function userFontPathOf(deps = {}) {
  const userDir = userFontDirOf(deps);
  try {
    const names = readdirSync(userDir).filter((name) => /\.(ttf|otf|ttc)$/i.test(name) && !name.startsWith(".")).sort((a, b) => {
      const ra = /regular/i.test(a) ? 0 : 1;
      const rb = /regular/i.test(b) ? 0 : 1;
      return ra - rb || a.localeCompare(b);
    });
    for (const name of names) {
      const path = join(userDir, name);
      if (existsSync(path)) return path;
    }
  } catch {
  }
  return null;
}
function systemFontPathOf(deps = {}) {
  for (const path of deps.systemFonts ?? SYSTEM_FONT_CANDIDATES) {
    if (existsSync(path)) return path;
  }
  return null;
}
var NATIVE_CJK_FAMILIES = [
  "Microsoft YaHei",
  "Microsoft YaHei UI",
  "PingFang SC",
  "Noto Sans CJK SC",
  "Source Han Sans SC",
  "Noto Sans SC",
  "WenQuanYi Micro Hei",
  "Heiti SC",
  "SimHei"
];
function nativeCjkFamilyOf(canvas) {
  const families = (canvas.GlobalFonts?.families ?? []).map((f) => String(f.family));
  const lower = families.map((f) => f.toLowerCase());
  for (const want of NATIVE_CJK_FAMILIES) {
    const idx = lower.indexOf(want.toLowerCase());
    if (idx >= 0) return families[idx];
  }
  return "";
}
function registerFontPath(canvas, font) {
  registerFace(canvas, font.path, font.family, 400);
  if (font.boldPath && font.boldPath !== font.path) {
    registerFace(canvas, font.boldPath, font.family, 700);
  }
  return font.family;
}
function registerFace(canvas, path, family, weight) {
  const label = weight === 700 ? "粗体字体注册失败" : "字体注册失败";
  try {
    const registered = canvas.GlobalFonts.registerFromPath(path, family, {
      weight,
      style: "normal"
    });
    if (registered) return;
  } catch (error) {
    throw new MdImageUnavailableError(
      `${label}（${path}）：${error instanceof Error ? error.message : String(error)}`
    );
  }
  throw new MdImageUnavailableError(`${label}（${path}）：canvas 未返回 family`);
}
function registerCjkFont(canvas, deps = {}) {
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
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userFontDirOf(deps)} 或 ~/.as-one/fonts/）`
  );
}
function monoFamilyOf(canvas, cjkFamily) {
  const families = new Set((canvas.GlobalFonts?.families ?? []).map((f) => String(f.family).toLowerCase()));
  for (const want of [
    "Cascadia Code",
    "Cascadia Mono",
    "Consolas",
    "JetBrains Mono",
    "Menlo",
    "Source Code Pro",
    "DejaVu Sans Mono",
    "Courier New"
  ]) {
    if (families.has(want.toLowerCase())) return want;
  }
  return cjkFamily;
}
var CANVAS_SPEC = ["@napi-rs", "canvas"].join("/");
var MARKED_SPEC = "marked";
async function loadCanvas(deps) {
  try {
    return deps.importers?.canvas ? await deps.importers.canvas() : await import(CANVAS_SPEC);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 @napi-rs/canvas（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`
    );
  }
}
async function loadMarked(deps) {
  try {
    return deps.importers?.marked ? await deps.importers.marked() : await import(MARKED_SPEC);
  } catch (error) {
    throw new MdImageUnavailableError(
      `缺少依赖 marked（请重装插件依赖后重启 DSH）：${error instanceof Error ? error.message : String(error)}`
    );
  }
}
function fillRounded(ctx, x, y, w, h, r, fill) {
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
function strokeRounded(ctx, x, y, w, h, r, color) {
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
function hLine(ctx, x1, x2, y, color, width = 1) {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x1, y);
  ctx.lineTo(x2, y);
  ctx.stroke();
}
function vLine(ctx, x, y1, y2, color, width = 1) {
  ctx.strokeStyle = color;
  if (typeof ctx.lineWidth === "number") ctx.lineWidth = width;
  ctx.beginPath();
  ctx.moveTo(x, y1);
  ctx.lineTo(x, y2);
  ctx.stroke();
}
function drawPage(canvas, lines, opts, cjkFamily, monoFamily, totalPages, pageIndex, measure = measureWidth) {
  const headingLhRatio = opts.headingLineHeightRatio ?? MD_DEFAULTS.headingLineHeightRatio;
  const header = opts.title ? Math.ceil(opts.headingSizes[0] * headingLhRatio) + MD_SPACING.titleHeaderGap : 0;
  const lineHeightOf = (l) => "height" in l && typeof l.height === "number" ? l.height : l.lineHeight;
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
    const label = totalPages > 1 ? `${opts.title}（${pageIndex + 1}/${totalPages}）` : opts.title;
    ctx.fillText(label, left, y);
    y += header;
  }
  const tops = [];
  let acc = y;
  for (const line of lines) {
    tops.push(acc);
    acc += lineHeightOf(line);
  }
  let tableRowSeq = 0;
  const tableGroups = [];
  {
    let i = 0;
    while (i < lines.length) {
      if (lines[i].kind === "table") {
        const first = i;
        while (i < lines.length && lines[i].kind === "table") i += 1;
        tableGroups.push({ first, last: i - 1 });
        continue;
      }
      i += 1;
    }
  }
  const groupRange = /* @__PURE__ */ new Map();
  lines.forEach((line, i) => {
    const g = line.blockGroup;
    if (!g) return;
    const hit = groupRange.get(g);
    if (hit) hit.last = i;
    else groupRange.set(g, { first: i, last: i, kind: line.kind });
  });
  for (const [, range] of groupRange) {
    const firstLine = lines[range.first];
    const lastLine = lines[range.last];
    const top = tops[range.first];
    const bottom = tops[range.last] + lineHeightOf(lastLine);
    if (range.kind === "code") {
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
        MD_THEME.codeBar
      );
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
      vLine(
        ctx,
        left + MD_SPACING.quoteBarOffsetX,
        top + MD_SPACING.quoteBarInsetY,
        bottom - MD_SPACING.quoteBarInsetY,
        MD_THEME.quoteBar,
        MD_SPACING.barWidth
      );
    }
  }
  for (const [i, line] of lines.entries()) {
    const h = lineHeightOf(line);
    const top = tops[i];
    if (line.kind === "rule") {
      hLine(ctx, left, right, top + h / 2, MD_THEME.rule);
      continue;
    }
    if (line.kind === "gap") continue;
    if (line.kind === "table") {
      const cells = line.cells ?? [];
      if (cells.length > 0) {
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
        let cx = left + MD_SPACING.tableCellPadX / 2;
        for (let ci = 0; ci < cells.length; ci++) {
          const cellRows = rows[ci] ?? [];
          for (let ri = 0; ri < cellRows.length; ri++) {
            let tx = cx;
            for (const run of cellRows[ri]) {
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
        hLine(ctx, left, right, top + h - 0.5, MD_THEME.tableInnerBorder);
        if (line.headerRow) hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
        for (let ci = 1; ci < cells.length; ci++) {
          vLine(ctx, left + colW * ci, top, top + h, MD_THEME.tableInnerBorder);
        }
        y = top + h;
        continue;
      }
    }
    let x = left + (line.indent ?? 0);
    const underlineWidths = [];
    const inCodeBlock = line.kind === "code";
    for (const run of line.runs ?? []) {
      const family = run.code ? monoFamily : cjkFamily;
      const bold = !!run.bold;
      const italic = !!run.italic;
      const w = measure(run.text, line.fontSize, !!run.code, bold, italic);
      ctx.font = fontFor(line.fontSize, family, bold, italic);
      if (run.code && !inCodeBlock) {
        fillRounded(
          ctx,
          x - MD_DEFAULTS.codePadX,
          top - MD_DEFAULTS.codePadY + 1,
          w + MD_DEFAULTS.codePadX * 2,
          line.fontSize + MD_DEFAULTS.codePadY * 2,
          MD_DEFAULTS.inlineCodeRadius,
          MD_THEME.inlineCodeBg
        );
        ctx.font = fontFor(line.fontSize, family, bold, italic);
      }
      ctx.fillStyle = run.link ? MD_THEME.link : run.quote ? MD_THEME.quoteText : inCodeBlock ? MD_THEME.codeText : run.code ? MD_THEME.inlineCodeText : line.kind === "heading" ? MD_THEME.heading : MD_THEME.text;
      ctx.fillText(run.text, x, top);
      if (run.link) underlineWidths.push({ x, w });
      x += w;
    }
    if (underlineWidths.length > 0) {
      const uy = top + Math.round(line.fontSize * 1.16);
      for (const u of underlineWidths) hLine(ctx, u.x, u.x + u.w, uy, MD_THEME.link, 1);
    }
    y = top + h;
  }
  for (const g of tableGroups) {
    const lastLine = lines[g.last];
    const top = tops[g.first];
    const bottom = tops[g.last] + lineHeightOf(lastLine);
    hLine(ctx, left, right, top + 0.5, MD_THEME.tableBorder);
    hLine(ctx, left, right, bottom - 0.5, MD_THEME.tableBorder);
    vLine(ctx, left + 0.5, top, bottom, MD_THEME.tableBorder);
    vLine(ctx, right - 0.5, top, bottom, MD_THEME.tableBorder);
  }
  return surface.toBuffer("image/png", { compressionLevel: 1, filters: 8 });
}
async function renderWithDeps(md, opts, deps) {
  const [canvas, marked] = await Promise.all([loadCanvas(deps), loadMarked(deps)]);
  const cjkFamily = registerCjkFont(canvas, deps);
  const monoFamily = monoFamilyOf(canvas, cjkFamily);
  const measureCtx = canvas.createCanvas(1, 1).getContext("2d");
  const measure = makeCanvasMeasure(measureCtx, cjkFamily, monoFamily);
  const tokens = marked.lexer(repairMarkdown(String(md ?? "")));
  const ops = tokensToOps(tokens);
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
    measure
  });
  const pages = paginateLines(lines, {
    maxHeight: opts.maxHeight,
    title: opts.title,
    maxPages: MD_DEFAULTS.maxPages
  });
  if (pages.length === 0) throw new MdImageUnavailableError("Markdown 内容为空，无法生成图片");
  return pages.map(
    (page, i) => drawPage(
      canvas,
      page,
      {
        width: opts.width,
        padding: MD_DEFAULTS.padding,
        title: opts.title,
        fontPx: MD_DEFAULTS.fontPx,
        headingSizes: MD_DEFAULTS.headingSizes,
        lineHeightRatio: MD_DEFAULTS.lineHeightRatio,
        headingLineHeightRatio: MD_DEFAULTS.headingLineHeightRatio
      },
      cjkFamily,
      monoFamily,
      pages.length,
      i,
      measure
    )
  );
}
async function withTimeout(work, timeoutMs) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new MdImageUnavailableError(`渲染超时（${timeoutMs}ms）`)), timeoutMs);
  });
  try {
    return await Promise.race([work, timeout]);
  } finally {
    if (timer) clearTimeout(timer);
  }
}
function renderMarkdownPages(md, opts, deps = {}) {
  let work;
  if (deps.renderPages) {
    work = Promise.resolve().then(() => deps.renderPages(md, opts));
  } else if (deps.render) {
    work = Promise.resolve().then(() => deps.render(md, opts)).then((one) => [one]);
  } else {
    work = renderWithDeps(md, opts, deps);
  }
  return withTimeout(work, deps.timeoutMs ?? MD_DEFAULTS.timeoutMs);
}

// src/reply-image.ts
var REPLY_IMAGE_MIN_CHARS = 200;
var HEADING_RE = /^#{1,6}\s/;
var LIST_RE = /^[-*+]\s/;
var ORDERED_LIST_RE = /^\d+\.\s/;
var QUOTE_RE = /^>\s/;
var INDENT_CODE_RE = /^(?: {4}|\t)/;
function hasMarkdownFeatures(text) {
  const lines = String(text ?? "").split("\n");
  for (const line of lines) {
    if (HEADING_RE.test(line)) return true;
    if (LIST_RE.test(line)) return true;
    if (ORDERED_LIST_RE.test(line)) return true;
    if (QUOTE_RE.test(line)) return true;
    if (INDENT_CODE_RE.test(line)) return true;
    if (line.includes("```") || line.includes("~~~")) return true;
    if (line.includes("**") || line.includes("__")) return true;
    if (line.includes("`")) return true;
    if (line.includes("|")) return true;
  }
  return false;
}
function shouldRenderReplyImage(text) {
  const body = String(text ?? "");
  if (hasMarkdownFeatures(body)) return { image: true, reason: "markdown" };
  if (body.length > REPLY_IMAGE_MIN_CHARS) return { image: true, reason: "length" };
  return { image: false, reason: null };
}

// src/bot-reply.ts
function isTransientNetworkError(err) {
  if (!err || typeof err !== "object") return false;
  const e = err;
  if (typeof e.name === "string" && e.name === "TimeoutError") return true;
  if (typeof e.name === "string" && e.name === "TypeError" && typeof e.message === "string" && e.message.includes("fetch failed")) {
    return true;
  }
  const codes = [e.code, e.cause?.code];
  for (const code of codes) {
    if (typeof code !== "string") continue;
    if (["ECONNRESET", "ECONNREFUSED", "EPIPE", "ENOTFOUND", "EAI_AGAIN", "ETIMEDOUT"].includes(code)) return true;
    if (code.startsWith("UND_ERR_")) return true;
  }
  return false;
}
var TOOL_RPC_PREFIX = "as-one-tool:";
var delivered = /* @__PURE__ */ new Map();
var channel;
var logger;
function setReplyChannel(next, log) {
  channel = next;
  logger = log ?? logger;
}
function bindingForSession(sessionId) {
  const { bindings } = loadBindings();
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (binding.session === sessionId) return binding;
  }
  for (const binding of bindings) {
    if (binding.session.trim() === "") continue;
    if (resolveSessionRef(binding.session) === sessionId) return binding;
  }
  return void 0;
}
function onUserMessage(sessionId, rpcId) {
  if (typeof rpcId === "string" && rpcId.startsWith(TOOL_RPC_PREFIX)) return;
  delivered.set(sessionId, false);
}
function wasDelivered(sessionId) {
  return delivered.get(sessionId) === true;
}
async function sendReply(sessionId, text) {
  if (sessionId === "") return { ok: false, error: "无法确定当前会话" };
  const body = String(text ?? "").trim();
  if (body === "") return { ok: false, error: "发送内容不能为空" };
  const binding = bindingForSession(sessionId);
  const target = binding ? targetOfRoute(binding.route) : null;
  if (!target) {
    return { ok: false, error: "当前会话未绑定 QQ 路由（检查 ~/.as-one/bot-bindings.json），无法发送" };
  }
  if (delivered.get(sessionId) === true) {
    return { ok: false, error: "本回合已发送过一次消息；只有新的用户消息才会刷新次数" };
  }
  if (!channel) {
    return { ok: false, error: "QQ 通道未就绪（插件行未挂载），发送失败" };
  }
  const route = { kind: target.kind, id: target.id };
  const decision = shouldRenderReplyImage(body);
  if (decision.image) {
    if (!channel.sendImage) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 sendImage（bot-channel 行未就绪），请重启 DSH"
      };
    }
    let rendered = false;
    try {
      const pngs = await renderMarkdownPages(body, { width: 1140, maxHeight: 5400 });
      if (pngs.length === 0) throw new Error("渲染结果为空");
      rendered = true;
      for (const png of pngs) await channel.sendImage(route, png);
    } catch (err) {
      logger?.warn?.(`[as-one] bot-reply 回复转图片失败 (${sessionId}):`, err);
      const raw = err instanceof Error ? err.message : String(err);
      const reason = raw.length > 180 ? `${raw.slice(0, 180)}…` : raw;
      const error = rendered && isTransientNetworkError(err) ? `❌ 回复发送失败：${reason}（已重试 1 次）` : `❌ 回复转图片失败：${reason}（原文 ${body.length} 字，未发送，请重试或让模型精简）`;
      return { ok: false, error };
    }
  } else {
    if (!channel.send) {
      return {
        ok: false,
        error: "❌ 回复发送失败：QQ 通道未提供 send（bot-channel 行未就绪），请重启 DSH"
      };
    }
    try {
      await channel.send(route, body);
    } catch (err) {
      logger?.warn?.(`[as-one] bot-reply send failed (${sessionId}):`, err);
      return { ok: false, error: `发送失败：${err.message ?? String(err)}` };
    }
  }
  delivered.set(sessionId, true);
  return { ok: true };
}

export {
  setMdFontPathsProvider,
  renderMarkdownPages,
  setReplyChannel,
  onUserMessage,
  wasDelivered,
  sendReply
};
//# sourceMappingURL=chunk-2IAQ4J5N.js.map
