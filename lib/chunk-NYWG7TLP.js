// src/md-image.ts
import { existsSync, readdirSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";
var MdImageUnavailableError = class extends Error {
  constructor(message) {
    super(message);
    this.name = "MdImageUnavailableError";
  }
};
var MD_DEFAULTS = {
  width: 760,
  fontPx: 17,
  lineHeightRatio: 1.55,
  padding: 24,
  maxHeight: 3600,
  maxPages: 3,
  headingSizes: [26, 22, 19],
  codeFontPx: 15,
  timeoutMs: 8e3,
  truncatedSuffix: "…（已截断）"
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
    if (last && !!last.bold === !!run.bold && !!last.italic === !!run.italic && !!last.code === !!run.code && !!last.quote === !!run.quote) {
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
        (tok.items ?? []).forEach((item, i) => {
          const marker = tok.ordered ? `${(tok.depth ?? 0) + i + 1}. ` : "• ";
          const runs = [{ text: marker }];
          const inline = [];
          for (const it of item.tokens ?? []) {
            if (it.type === "code") {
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
        break;
      // 空行不画（段落间距由 gap 统一给）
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
function layoutDocument(ops, opts) {
  const measure = opts.measure ?? measureWidth;
  const inner = opts.width - opts.padding * 2;
  const bodyLh = Math.ceil(opts.fontPx * opts.lineHeightRatio);
  const lines = [];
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
            indent: 8
          });
        }
      }
      lines.push({ kind: "gap", fontSize: 0, lineHeight: 0, height: 6 });
      continue;
    }
    if (op.kind === "tableRow") {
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
        indent: 0
      });
      continue;
    }
    const depth = op.kind === "heading" ? Math.min(3, Math.max(1, op.depth)) : 0;
    const fontPx = depth ? opts.headingSizes[depth - 1] : opts.fontPx;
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
          depth: depth || void 0
        });
      }
    }
  }
  return lines;
}
function paginateLines(lines, opts) {
  const maxPages = opts.maxPages ?? MD_DEFAULTS.maxPages;
  const suffix = opts.suffix ?? MD_DEFAULTS.truncatedSuffix;
  const fontPx = opts.fontPx ?? MD_DEFAULTS.headingSizes[0];
  const titleHeight = opts.title ? Math.ceil(fontPx * MD_DEFAULTS.lineHeightRatio) + 12 : 0;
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
function resolveCjkFontPath(deps = {}) {
  if (deps.resolveFont) return deps.resolveFont(deps);
  const userDir = userFontDirOf(deps);
  try {
    const names = readdirSync(userDir).filter((name) => /\.(ttf|otf|ttc)$/i.test(name) && !name.startsWith(".")).sort((a, b) => {
      const ra = /regular/i.test(a) ? 0 : 1;
      const rb = /regular/i.test(b) ? 0 : 1;
      return ra - rb || a.localeCompare(b);
    });
    for (const name of names) {
      const path = join(userDir, name);
      if (existsSync(path)) return { path, family: "AsOneCjk" };
    }
  } catch {
  }
  for (const path of deps.systemFonts ?? SYSTEM_FONT_CANDIDATES) {
    if (existsSync(path)) return { path, family: "AsOneCjk" };
  }
  throw new MdImageUnavailableError(
    `未找到可用中文字体（请把 .ttf/.otf 放进 ${userDir} 或 ~/.as-one/fonts/）`
  );
}
function registerCjkFont(canvas, deps = {}) {
  const font = resolveCjkFontPath(deps);
  try {
    const registered = canvas.GlobalFonts.registerFromPath(font.path, font.family);
    if (registered) return font.family;
  } catch (error) {
    throw new MdImageUnavailableError(
      `字体注册失败（${font.path}）：${error instanceof Error ? error.message : String(error)}`
    );
  }
  throw new MdImageUnavailableError(`字体注册失败（${font.path}）：canvas 未返回 family`);
}
function monoFamilyOf(canvas, cjkFamily) {
  const families = new Set((canvas.GlobalFonts.families ?? []).map((f) => String(f.family).toLowerCase()));
  if (families.has("consolas")) return "Consolas";
  if (families.has("courier new")) return "Courier New";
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
function drawPage(canvas, lines, opts, cjkFamily, monoFamily, totalPages, pageIndex, measure = measureWidth) {
  const header = opts.title ? Math.ceil(opts.headingSizes[0] * opts.lineHeightRatio) + 12 : 0;
  const bodyHeight = lines.reduce(
    (sum, l) => sum + ("height" in l && typeof l.height === "number" ? l.height : l.lineHeight),
    0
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
    const label = totalPages > 1 ? `${opts.title}（${pageIndex + 1}/${totalPages}）` : opts.title;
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
            for (const run of cellRows[ri]) {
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
      x += measure(run.text, line.fontSize, !!run.code, bold, italic);
    }
    y += h;
  }
  return surface.toBuffer("image/png");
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
        lineHeightRatio: MD_DEFAULTS.lineHeightRatio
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

export {
  renderMarkdownPages
};
//# sourceMappingURL=chunk-NYWG7TLP.js.map
