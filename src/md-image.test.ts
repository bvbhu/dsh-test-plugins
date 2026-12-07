import { describe, expect, it, vi } from "vitest";
import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import {
  fontFor,
  inlineRuns,
  isWideChar,
  layoutDocument,
  makeCanvasMeasure,
  measureWidth,
  MD_DEFAULTS,
  MD_SPACING,
  MD_THEME,
  MdImageUnavailableError,
  monoFamilyOf,
  nativeCjkFamilyOf,
  registerCjkFont,
  repairMarkdown,
  paginateLines,
  probeMdImage,
  renderMarkdownPages,
  resolveCjkFontPath,
  setMdFontPathsProvider,
  tokensToOps,
  wrapRuns,
  type MdToken,
  type CanvasLike,
  type FontFaceDescriptor,
} from "./md-image.js";

const fakePng = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

describe("md-image 纯函数", () => {
  it("isWideChar / measureWidth：CJK 与 ASCII 宽度不同", () => {
    expect(isWideChar("中")).toBe(true);
    expect(isWideChar("a")).toBe(false);
    expect(measureWidth("中", 20)).toBe(20);
    expect(measureWidth("ab", 20)).toBeCloseTo(20 * 1.1, 5);
    expect(measureWidth("ab", 20, true)).toBeCloseTo(20 * 1.24, 5);
  });

  it("wrapRuns：中文按字断、英文按词断、超长词按字符硬拆", () => {
    const zh = wrapRuns([{ text: "中文中文中文" }], 40, measureWidth, 20);
    expect(zh.map((r) => r.map((x) => x.text).join(""))).toEqual(["中文", "中文", "中文"]);
    const en = wrapRuns([{ text: "abc def ghi" }], 50, measureWidth, 20);
    expect(en.map((r) => r.map((x) => x.text).join(""))).toEqual(["abc", "def", "ghi"]);
    const long = wrapRuns([{ text: "abcdefghij" }], 45, measureWidth, 20);
    expect(long.length).toBeGreaterThan(1);
    expect(long.map((r) => r.map((x) => x.text).join("")).join("")).toBe("abcdefghij");
  });

  it("wrapRuns：数字串/ID/路径整体换行，不从中间劈开（用户 m21120）", () => {
    const text = "（绑定表指纹 1796217914971.9214:1653）";
    const lines = wrapRuns([{ text }], 300, measureWidth, 17);
    const joined = lines.map((r) => r.map((x) => x.text).join("")).join("\n");
    expect(joined).toContain("1796217914971.9214:1653");
    expect(joined).not.toMatch(/9214:16\n53/);
    // 路径 / ID 同理：ASCII 标识符字符合成不可分 token。
    const path = "见 src/bot-channel-row.ts:1142 与 chunk-4KIR6U37 两处";
    const plines = wrapRuns([{ text: path }], 400, measureWidth, 17);
    const pjoined = plines.map((r) => r.map((x) => x.text).join("")).join("\n");
    expect(pjoined).toContain("src/bot-channel-row.ts:1142");
    expect(pjoined).toContain("chunk-4KIR6U37");
  });

  it("wrapRuns：英文单词不拆、中文仍按字断", () => {
    const en = wrapRuns([{ text: "abcdef ghijkl" }], 100, measureWidth, 17);
    expect(en.map((r) => r.map((x) => x.text).join(""))).toEqual(["abcdef", "ghijkl"]);
    const zh = wrapRuns([{ text: "中文中文中文" }], 40, measureWidth, 20);
    expect(zh.map((r) => r.map((x) => x.text).join(""))).toEqual(["中文", "中文", "中文"]);
  });

  it("wrapRuns：单个超长 token 硬切后内容不丢", () => {
    const token = "A".repeat(60);
    const lines = wrapRuns([{ text: token }], 40, measureWidth, 20);
    expect(lines.length).toBeGreaterThan(1);
    expect(lines.map((r) => r.map((x) => x.text).join("")).join("")).toBe(token);
  });

  it("wrapRuns：保留 bold/italic/code 样式", () => {
    const lines = wrapRuns(
      [
        { text: "粗", bold: true },
        { text: "斜", italic: true },
        { text: "码", code: true },
      ],
      100,
      measureWidth,
      17,
    );
    expect(lines[0]![0]).toMatchObject({ bold: true });
    expect(lines[0]![1]).toMatchObject({ italic: true });
    expect(lines[0]![2]).toMatchObject({ code: true });
  });

  it("inlineRuns：strong / em / codespan / link 只取文字（link 额外打 link 标记）", () => {
    const runs = inlineRuns([
      { type: "text", text: "前" },
      { type: "strong", tokens: [{ type: "text", text: "粗" }] },
      { type: "em", tokens: [{ type: "text", text: "斜" }] },
      { type: "codespan", text: "code" },
      { type: "link", tokens: [{ type: "text", text: "链接" }], href: "https://x" },
    ]);
    expect(runs).toEqual([
      { text: "前" },
      { text: "粗", bold: true },
      { text: "斜", italic: true },
      { text: "code", code: true },
      // task-119：链接 run 额外带 link 标记，绘制侧据此上蓝色 + 下划线（用户 m21131）。
      { text: "链接", link: true },
    ]);
  });

  it("inlineRuns：text token 内嵌 inline 时递归展开（列表项内 **粗** / *斜* / `code`）", () => {
    // marked 的真实形状：list_item.tokens = [{ type:"text", tokens:[strong,text,codespan,text,em] }]
    // 不递归就会把星号/反引号当字面画（lead 验收 docs/md-image-verify-1.png 发现）。
    const runs = inlineRuns([
      {
        type: "text",
        text: "**粗** 与 *斜* 与 `code`",
        tokens: [
          { type: "strong", tokens: [{ type: "text", text: "粗" }] },
          { type: "text", text: " 与 " },
          { type: "em", tokens: [{ type: "text", text: "斜" }] },
          { type: "text", text: " 与 " },
          { type: "codespan", text: "code" },
        ],
      },
    ]);
    expect(runs).toEqual([
      { text: "粗", bold: true },
      { text: " 与 " },
      { text: "斜", italic: true },
      { text: " 与 " },
      { text: "code", code: true },
    ]);
    expect(JSON.stringify(runs)).not.toContain("**");
  });

  it("tokensToOps：列表项内 inline 格式生效（不显示字面星号）", () => {
    const ops = tokensToOps([
      {
        type: "list",
        ordered: false,
        items: [
          {
            type: "list_item",
            tokens: [
              {
                type: "text",
                text: "**codearts**：签名脚本已接入",
                tokens: [
                  { type: "strong", tokens: [{ type: "text", text: "codearts" }] },
                  { type: "text", text: "：签名脚本已接入" },
                ],
              },
            ],
          },
        ],
      },
    ]);
    const item = ops.find((o) => o.kind === "listItem");
    expect(item).toBeDefined();
    expect(JSON.stringify(item)).not.toContain("**");
    const runs = item?.kind === "listItem" ? item.runs : [];
    expect(runs.some((r) => r.text === "codearts" && r.bold)).toBe(true);
  });

  it("tokensToOps：heading / paragraph / quote / list / code / hr / 表格回落", () => {
    const tokens: MdToken[] = [
      { type: "heading", depth: 2, tokens: [{ type: "text", text: "标题" }] },
      { type: "paragraph", tokens: [{ type: "text", text: "正文" }] },
      { type: "blockquote", tokens: [{ type: "paragraph", tokens: [{ type: "text", text: "引用" }] }] },
      {
        type: "list",
        ordered: false,
        items: [{ type: "list_item", tokens: [{ type: "text", text: "项" }] }],
      },
      { type: "code", text: "let a = 1;" },
      { type: "hr" },
      { type: "table", text: "| a |" },
    ];
    const ops = tokensToOps(tokens);
    expect(ops.some((o) => o.kind === "heading" && o.depth === 2)).toBe(true);
    expect(ops.some((o) => o.kind === "paragraph")).toBe(true);
    expect(ops.some((o) => o.kind === "quote" && o.runs?.[0]?.quote)).toBe(true);
    expect(ops.some((o) => o.kind === "listItem" && o.marker === "• ")).toBe(true);
    expect(ops.some((o) => o.kind === "codeblock" && o.code === "let a = 1;")).toBe(true);
    expect(ops.some((o) => o.kind === "rule")).toBe(true);
    expect(ops.some((o) => o.kind === "paragraph" && o.runs?.[0]?.text.includes("| a |"))).toBe(true);
  });

  it("layoutDocument：标题字号分级、代码行等宽标记", () => {
    const ops = tokensToOps([
      { type: "heading", depth: 1, tokens: [{ type: "text", text: "一级" }] },
      { type: "code", text: "code" },
    ]);
    const lines = layoutDocument(ops, {
      width: 760,
      padding: 24,
      fontPx: 17,
      lineHeightRatio: 1.55,
      headingSizes: MD_DEFAULTS.headingSizes,
      codeFontPx: 15,
    });
    expect(lines.some((l) => l.kind === "heading" && l.fontSize === MD_DEFAULTS.headingSizes[0])).toBe(true);
    expect(lines.some((l) => l.kind === "code" && l.runs?.[0]?.code)).toBe(true);
  });

  it("tokensToOps：列表项内围栏代码 → codeblock（不把 ``` 画成文字，用户 m20530 截图）", () => {
    const ops = tokensToOps([
      {
        type: "list",
        ordered: false,
        items: [
          {
            type: "list_item",
            tokens: [
              { type: "text", text: "项" },
              { type: "code", text: "x=1" },
            ],
          },
        ],
      },
    ]);
    expect(ops.some((o) => o.kind === "codeblock" && o.code === "x=1")).toBe(true);
    const item = ops.find((o) => o.kind === "listItem");
    expect(item).toBeDefined();
    expect(JSON.stringify(item)).not.toContain("```");
  });

  it("tokensToOps：marked 真实表格 token → tableRow（表头 + 数据行，不再画 |---|）", () => {
    const ops = tokensToOps([
      {
        type: "table",
        header: [
          { type: "text", tokens: [{ type: "text", text: "渠道" }] },
          { type: "text", tokens: [{ type: "text", text: "状态" }] },
        ],
        rows: [
          [
            { type: "text", tokens: [{ type: "text", text: "codearts" }] },
            { type: "text", tokens: [{ type: "text", text: "✅" }] },
          ],
        ],
      },
    ]);
    const rows = ops.filter((o) => o.kind === "tableRow");
    expect(rows).toHaveLength(2);
    expect(rows[0]).toMatchObject({ headerRow: true });
    expect(rows[1]).toMatchObject({ headerRow: false });
    if (rows[0]!.kind === "tableRow") {
      expect(rows[0]!.cells.map((c) => c.map((r) => r.text).join(""))).toEqual(["渠道", "状态"]);
    }
    // 分隔线绝不能作为正文出现在任何 op 里
    expect(JSON.stringify(ops)).not.toContain("---");
  });

  it("tokensToOps：表格行短于表头时补空格子（列数对齐才画得正）", () => {
    const ops = tokensToOps([
      {
        type: "table",
        header: [
          { type: "text", tokens: [{ type: "text", text: "a" }] },
          { type: "text", tokens: [{ type: "text", text: "b" }] },
        ],
        rows: [[{ type: "text", tokens: [{ type: "text", text: "1" }] }]],
      },
    ]);
    const rows = ops.filter((o) => o.kind === "tableRow");
    if (rows[1]!.kind === "tableRow") expect(rows[1]!.cells).toHaveLength(2);
  });

  it("layoutDocument：tableRow → table 行，保留 headerRow 标记", () => {
    const lines = layoutDocument(
      [
        { kind: "tableRow", headerRow: true, cells: [[{ text: "h1" }], [{ text: "h2" }]] },
        { kind: "tableRow", headerRow: false, cells: [[{ text: "v1" }], [{ text: "v2" }]] },
      ],
      {
        width: 760,
        padding: 24,
        fontPx: 17,
        lineHeightRatio: 1.55,
        headingSizes: MD_DEFAULTS.headingSizes,
        codeFontPx: 15,
      },
    );
    expect(lines.filter((l) => l.kind === "table")).toHaveLength(2);
    expect(lines[0]!.headerRow).toBe(true);
    expect(lines[1]!.headerRow).toBe(false);
  });

  it("layoutDocument：短表格仍只占 1 行（不回归，用户 m23000）", () => {
    const lines = layoutDocument(
      [{ kind: "tableRow", headerRow: false, cells: [[{ text: "短" }], [{ text: "ok" }]] }],
      {
        width: 760,
        padding: 24,
        fontPx: 17,
        lineHeightRatio: 1.55,
        headingSizes: MD_DEFAULTS.headingSizes,
        codeFontPx: 15,
      },
    );
    const row = lines[0]!;
    expect(row.kind).toBe("table");
    expect(row.cellLines).toHaveLength(2);
    expect(row.cellLines!.every((cl) => cl.length === 1)).toBe(true);
    expect(row.height).toBe(row.lineHeight);
  });

  it("layoutDocument：长中文单元格按列宽换行，内容完整不丢字（用户 m23000）", () => {
    const long = "已存进独立工作树，主仓库已回退，绑定表指纹和会话记录都完整保留在独立工作树里，不会丢任何内容";
    const lines = layoutDocument(
      [
        {
          kind: "tableRow",
          headerRow: false,
          cells: [[{ text: "事项" }], [{ text: long }]],
        },
      ],
      {
        width: 160, // 内宽 112，两列各 56，cellW=38（56-18）→ 中文每行约 2 字
        padding: 24,
        fontPx: 17,
        lineHeightRatio: 1.55,
        headingSizes: MD_DEFAULTS.headingSizes,
        codeFontPx: 15,
      },
    );
    const row = lines[0]!;
    const wrapped = row.cellLines![1]!;
    expect(wrapped.length).toBeGreaterThan(1);
    expect(wrapped.map((r) => r.map((x) => x.text).join("")).join("")).toBe(long);
    expect(row.height).toBe(wrapped.length * row.lineHeight);
  });

  it("layoutDocument：长数字串单元格允许硬切，但内容一字不丢（用户 m23000）", () => {
    const token = "1796217914971.9214:1653" + "1234567890".repeat(6);
    const lines = layoutDocument(
      [{ kind: "tableRow", headerRow: false, cells: [[{ text: token }]] }],
      {
        width: 120, // 内宽 72，单列 cellW=54（72-18），超长 token 必硬切
        padding: 24,
        fontPx: 17,
        lineHeightRatio: 1.55,
        headingSizes: MD_DEFAULTS.headingSizes,
        codeFontPx: 15,
      },
    );
    const row = lines[0]!;
    const wrapped = row.cellLines![0]!;
    expect(wrapped.length).toBeGreaterThan(1);
    expect(wrapped.map((r) => r.map((x) => x.text).join("")).join("")).toBe(token);
  });

  it("layoutDocument：表头同样按列宽换行（用户 m23000）", () => {
    const header = "这是一个非常非常长的表头文字必须换行才不会溢出被裁掉";
    const lines = layoutDocument(
      [{ kind: "tableRow", headerRow: true, cells: [[{ text: header }], [{ text: "状态" }]] }],
      {
        width: 160,
        padding: 24,
        fontPx: 17,
        lineHeightRatio: 1.55,
        headingSizes: MD_DEFAULTS.headingSizes,
        codeFontPx: 15,
      },
    );
    const row = lines[0]!;
    expect(row.headerRow).toBe(true);
    const wrapped = row.cellLines![0]!;
    expect(wrapped.length).toBeGreaterThan(1);
    expect(wrapped.map((r) => r.map((x) => x.text).join("")).join("")).toBe(header);
  });

  it("layoutDocument：偏宽 measure 注入 → 折行尊重实测宽度（lead m23200）", () => {
    // 估算 measureWidth("a",17)=9.35，实测按 2× 估 → "ab cd" 放不进 inner=112，必须折行。
    const wide = (text: string, fontPx = 17) => measureWidth(text, fontPx) * 2;
    const lines = layoutDocument([{ kind: "paragraph", runs: [{ text: "ab cd ef gh ij" }] }], {
      width: 160,
      padding: 24,
      fontPx: 17,
      lineHeightRatio: 1.55,
      headingSizes: MD_DEFAULTS.headingSizes,
      codeFontPx: 15,
      measure: wide,
    });
    const texts = lines.flatMap((l) => (l.runs ?? []).map((r) => r.text));
    // 换行会丢行首空白（wrapRuns 既有行为），只比对非空白字符不丢。
    expect(texts.join("").replace(/\s/g, "")).toBe("abcdefghij");
    expect(lines.length).toBeGreaterThan(1);
    // 每行估算宽 ×2 后不得超过 inner=112
    for (const run of lines[0]!.runs!) expect(wide(run.text, 17)).toBeLessThanOrEqual(112);
  });

  it("makeCanvasMeasure / fontFor：实测宽度 + 字体串与绘制同口径（lead m23200）", () => {
    expect(fontFor(17, "CJK", true, false)).toBe('bold 17px "CJK"');
    expect(fontFor(15, "Mono", false, true)).toBe('italic 15px "Mono"');
    const fonts: string[] = [];
    const ctx = {
      font: "",
      fillStyle: "",
      strokeStyle: "",
      textBaseline: "",
      fillText() {},
      fillRect() {},
      beginPath() {},
      moveTo() {},
      lineTo() {},
      stroke() {},
      measureText(text: string) {
        fonts.push(this.font);
        return { width: text.length * 12 };
      },
    };
    const m = makeCanvasMeasure(ctx, "CJK", "Mono");
    expect(m("ab", 17, false, false, true)).toBe(24);
    expect(m("ab", 17, false, false, true)).toBe(24); // 命中缓存，不再测第二次
    expect(fonts).toHaveLength(1);
    expect(fonts[0]).toBe('italic 17px "CJK"');
    expect(m("xy", 15, true)).toBe(24);
    expect(fonts[1]).toBe('15px "Mono"');
  });

  it("layoutDocument：表格每行宽 ≤ cellW（偏宽 measure 也不越列），内容完整（lead m23200）", () => {
    // 单列：inner=112，cellW=94（112-18，task-124：内边距按 1.5x 补齐）；实测口径按 2× 估
    // → 每行最多 5 个 ASCII（5×9.35×2=93.5）。
    const wide = (text: string, fontPx = 17) => measureWidth(text, fontPx) * 2;
    const token = "abcdefghij".repeat(3);
    const lines = layoutDocument([{ kind: "tableRow", headerRow: false, cells: [[{ text: token }]] }], {
      width: 160,
      padding: 24,
      fontPx: 17,
      lineHeightRatio: 1.55,
      headingSizes: MD_DEFAULTS.headingSizes,
      codeFontPx: 15,
      measure: wide,
    });
    const cellLines = lines[0]!.cellLines![0]!;
    expect(cellLines.length).toBeGreaterThan(1);
    let joined = "";
    for (const row of cellLines) {
      let w = 0;
      for (const run of row) w += wide(run.text, 17);
      expect(w).toBeLessThanOrEqual(94);
      joined += row.map((r) => r.text).join("");
    }
    expect(joined).toBe(token);
  });

  it("paginateLines：按高度切页，最多 3 张末页加「…（已截断）」", () => {
    const lines = Array.from({ length: 400 }, () => ({
      kind: "body" as const,
      fontSize: 17,
      lineHeight: 30,
    }));
    const pages = paginateLines(lines, { maxHeight: 3600, title: "测试" });
    expect(pages).toHaveLength(3);
    expect(pages[2]!.some((l) => l.kind === "truncated" && l.runs?.[0]?.text === "…（已截断）")).toBe(true);
    const short = paginateLines(lines.slice(0, 10), { maxHeight: 3600 });
    expect(short).toHaveLength(1);
    expect(short[0]!.some((l) => l.kind === "truncated")).toBe(false);
  });
});

describe("repairMarkdown：渲染前宽松修复坏格式表格（用户 m20530 定案）", () => {
  it("分隔行无空格 |---|---| 且列数与表头一致 → 补齐为 | --- | --- |", () => {
    expect(repairMarkdown("| 渠道 | 状态 |\n|---|---|\n| A | ok |")).toBe(
      "| 渠道 | 状态 |\n| --- | --- |\n| A | ok |",
    );
  });

  it("分隔行全角破折号 | ——— | → 按表头列数重建为半角 ---", () => {
    // 关键：marked 要求分隔行列数与表头一致，所以按表头（2 列）重建而不是沿用分隔行自身的 1 列。
    expect(repairMarkdown("| 渠道 | 状态 |\n| ——— |\n| A | ok |")).toBe(
      "| 渠道 | 状态 |\n| --- | --- |\n| A | ok |",
    );
  });

  it("表头缺首竖线（下一行是分隔行）→ 补上首尾竖线，分隔行按表头 2 列重建", () => {
    expect(repairMarkdown("渠道 | 状态\n---|---|---\nA | ok")).toBe("| 渠道 | 状态 |\n| --- | --- |\nA | ok");
  });

  it("分隔行单竖线 |---| → 按表头列数重建（1 列分隔对不上 2 列表头）", () => {
    expect(repairMarkdown("| 渠道 | 状态 |\n|---|\n| A | ok |")).toBe(
      "| 渠道 | 状态 |\n| --- | --- |\n| A | ok |",
    );
  });

  it("正常 markdown 原样不动（含裸 --- 水平线、正常表格、围栏代码）", () => {
    const md = "# 标题\n\n正文\n\n| a | b |\n| --- | --- |\n| 1 | 2 |\n\n```\nx\n```\n\n---\n";
    expect(repairMarkdown(md)).toBe(md);
  });

  it("普通段落后跟裸 ---（水平线）不当表头修复", () => {
    expect(repairMarkdown("正文\n---\n后续")).toBe("正文\n---\n后续");
  });
});

describe("字体查找（用户 2026-12-03 08:34 定案）", () => {
  it("用户字体目录优先，含 Regular 者排最前", () => {
    const deps = {
      userFontDir: "C:\\fake\\fonts",
      systemFonts: ["C:\\fake\\system\\msyh.ttc"],
      resolveFont: undefined,
    };
    // 直接注入 resolveFont 验证调用方（真实 readdirSync 分支由集成验证）
    const picked = resolveCjkFontPath({
      ...deps,
      resolveFont: () => ({ path: "C:\\fake\\fonts\\NotoSansCJKsc-Regular.otf", family: "AsOneCjk" }),
    });
    expect(picked.path).toContain("NotoSansCJKsc-Regular.otf");
  });

  it("字体目录空且系统字体不存在 → 抛错，reason 含 ~/.as-one/fonts/", () => {
    expect(() =>
      resolveCjkFontPath({
        userFontDir: "C:\\fake\\empty-fonts",
        systemFonts: ["C:\\fake\\missing\\msyh.ttc"],
      }),
    ).toThrow(/\/fonts\//);
  });
});

describe("标题去重（用户 m21120）", () => {
  it("正文首个 H1 与渲染器 title 完全相同 → 只画页顶一次", async () => {
    const fillTexts: string[] = [];
    await renderMarkdownPages(
      "# 会话总结：测试会话\n\n正文第一行",
      { width: 760, maxHeight: 3600, title: "会话总结：测试会话" },
      {
        importers: {
          canvas: async () => ({
            createCanvas: () => ({
              width: 1,
              height: 1,
              getContext: () => ({
                font: "",
                fillStyle: "",
                strokeStyle: "",
                textBaseline: "",
                fillText: (t: string) => fillTexts.push(t),
                fillRect: () => {},
                beginPath: () => {},
                moveTo: () => {},
                lineTo: () => {},
                stroke: () => {},
                measureText: () => ({ width: 0 }),
              }),
              toBuffer: () => fakePng,
            }),
            GlobalFonts: { registerFromPath: () => "AsOneCjk", families: [{ family: "AsOneCjk" }] },
          }),
          marked: async () => ({
            lexer: (md: string) =>
              md.split("\n").filter(Boolean).map((line: string) =>
                line.startsWith("# ")
                  ? { type: "heading", depth: 1, text: line.slice(2), raw: line, tokens: [{ type: "text", text: line.slice(2) }] }
                  : { type: "paragraph", text: line, raw: line, tokens: [{ type: "text", text: line }] },
              ),
          }),
        },
        resolveFont: () => ({ path: "C:\\fake\\f.ttf", family: "AsOneCjk" }),
      },
    );
    const titleHits = fillTexts.filter((t) => t === "会话总结：测试会话");
    expect(titleHits).toHaveLength(1);
    expect(fillTexts.some((t) => t.includes("正文第一行"))).toBe(true);
  });

  // 用户 2026-12-07 定案:长图 PNG 编码走压缩档(@napi-rs/canvas 原生
  // PngEncodeOptions)——编码占渲染 95%,level 6+全 filter 要 410ms。
  it("PNG 编码传压缩档参数(level 1 + filters=None)", async () => {
    const encodeOptions: unknown[] = [];
    await renderMarkdownPages("# 压缩档", { width: 760, maxHeight: 3600 }, {
      importers: {
        canvas: async () => ({
          createCanvas: () => ({
            width: 1,
            height: 1,
            getContext: () => ({
              font: "",
              fillStyle: "",
              strokeStyle: "",
              textBaseline: "",
              fillText: () => {},
              fillRect: () => {},
              beginPath: () => {},
              moveTo: () => {},
              lineTo: () => {},
              stroke: () => {},
              measureText: () => ({ width: 0 }),
            }),
            toBuffer: (_kind: string, options?: unknown) => {
              encodeOptions.push(options);
              return fakePng;
            },
          }),
          GlobalFonts: { registerFromPath: () => "AsOneCjk", families: [{ family: "AsOneCjk" }] },
        }),
        marked: async () => ({
          lexer: () => [{ type: "heading", depth: 1, text: "压缩档", raw: "# 压缩档", tokens: [{ type: "text", text: "压缩档" }] }],
        }),
      },
      resolveFont: () => ({ path: "C:\\fake\\f.ttf", family: "AsOneCjk" }),
    });
    expect(encodeOptions).toEqual([{ compressionLevel: 1, filters: 0x08 }]);
  });
});

describe("大声失败（用户 2026-12-03 08:34 定案）", () => {
  it("依赖缺失 → render 抛错且 reason 含依赖名", async () => {
    await expect(
      renderMarkdownPages(
        "# 测试",
        { width: 760, maxHeight: 3600 },
        {
          importers: {
            canvas: async () => {
              throw new Error("Cannot find module @napi-rs/canvas");
            },
            marked: async () => ({ lexer: () => [] }),
          },
        },
      ),
    ).rejects.toThrow(/@napi-rs\/canvas/);
  });

  it("marked 缺失 → reason 含 marked", async () => {
    await expect(
      renderMarkdownPages(
        "# 测试",
        { width: 760, maxHeight: 3600 },
        {
          importers: {
            canvas: async () => ({
              createCanvas: () => ({
                width: 1,
                height: 1,
                getContext: () => ({
                  font: "",
                  fillStyle: "",
                  strokeStyle: "",
                  textBaseline: "",
                  fillText: () => {},
                  fillRect: () => {},
                  beginPath: () => {},
                  moveTo: () => {},
                  lineTo: () => {},
                  stroke: () => {},
                  measureText: () => ({ width: 0 }),
                }),
                toBuffer: () => fakePng,
              }),
              GlobalFonts: { registerFromPath: () => "AsOneCjk", families: [] },
            }),
            marked: async () => {
              throw new Error("Cannot find module marked");
            },
          },
          resolveFont: () => ({ path: "C:\\fake\\f.ttf", family: "AsOneCjk" }),
        },
      ),
    ).rejects.toThrow(/marked/);
  });

  it("注入 renderPages 返回多页 → 原样透传", async () => {
    const pages = [fakePng, fakePng, fakePng];
    const out = await renderMarkdownPages(
      "内容",
      { width: 760, maxHeight: 3600 },
      { renderPages: vi.fn(async () => pages) },
    );
    expect(out).toEqual(pages);
  });

  it("渲染超时 → 抛错含超时毫秒数", async () => {
    await expect(
      renderMarkdownPages(
        "内容",
        { width: 760, maxHeight: 3600 },
        { timeoutMs: 10, renderPages: () => new Promise(() => {}) },
      ),
    ).rejects.toThrow(MdImageUnavailableError);
  });

  it("probeMdImage：依赖缺失返回 ok:false + reason", async () => {
    const probe = await probeMdImage({
      importers: {
        canvas: async () => {
          throw new Error("原生模块加载失败");
        },
      },
    });
    expect(probe.ok).toBe(false);
    if (!probe.ok) expect(probe.reason).toContain("@napi-rs/canvas");
  });
});

/* ------------------------------------------------------------------ *
 * task-119（用户 m21131「主要优化字体和样式」）：字体选择
 * ------------------------------------------------------------------ */

/** 只关心字体枚举的 canvas 替身。 */
function fontCanvasStub(
  families: string[],
  onRegister?: (path: string, family: string, descriptors?: FontFaceDescriptor) => string | null,
): CanvasLike {
  return {
    createCanvas: () => {
      throw new Error("字体测试不该创建画布");
    },
    GlobalFonts: {
      registerFromPath: (path: string, family: string, descriptors?: FontFaceDescriptor) =>
        onRegister ? onRegister(path, family, descriptors) : family,
      families: families.map((family) => ({ family })),
    },
  };
}

describe("task-119：字体选择（Windows 优先雅黑/思源黑体，绝不落宋体）", () => {
  it("nativeCjkFamilyOf：Windows 先微软雅黑，其次思源黑体；只有宋体时返回空", () => {
    expect(nativeCjkFamilyOf(fontCanvasStub(["Microsoft YaHei", "Noto Sans CJK SC"]))).toBe("Microsoft YaHei");
    expect(nativeCjkFamilyOf(fontCanvasStub(["Noto Sans CJK SC", "SimHei"]))).toBe("Noto Sans CJK SC");
    // 宋体（SimSun）**不在**候选里：屏幕可读性最差，绝不能落上去。
    expect(nativeCjkFamilyOf(fontCanvasStub(["SimSun", "Times New Roman"]))).toBe("");
  });

  it("monoFamilyOf：Cascadia > Consolas > JetBrains Mono > 都没有才回落主字体", () => {
    expect(monoFamilyOf(fontCanvasStub(["Cascadia Code", "Consolas"]), "CJK")).toBe("Cascadia Code");
    expect(monoFamilyOf(fontCanvasStub(["Consolas"]), "CJK")).toBe("Consolas");
    expect(monoFamilyOf(fontCanvasStub(["JetBrains Mono"]), "CJK")).toBe("JetBrains Mono");
    expect(monoFamilyOf(fontCanvasStub(["Arial"]), "CJK")).toBe("CJK");
  });

  it("registerCjkFont：用户字体目录优先（注册该文件）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "NotoSansCJKsc-Regular.otf"), "dummy");
    const seen: string[] = [];
    const family = registerCjkFont(
      fontCanvasStub(["Microsoft YaHei"], (path) => {
        seen.push(path);
        return "AsOneCjk";
      }),
      { userFontDir: dir },
    );
    expect(family).toBe("AsOneCjk");
    expect(seen[0]).toContain("NotoSansCJKsc-Regular.otf");
  });

  it("registerCjkFont：用户字体目录为空 + 系统已装雅黑 → 直接按名用，不注册文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    let registered = 0;
    const family = registerCjkFont(
      fontCanvasStub(["Microsoft YaHei", "Consolas"], () => {
        registered += 1;
        return "AsOneCjk";
      }),
      { userFontDir: dir, systemFonts: [join(dir, "missing.ttf")] },
    );
    expect(family).toBe("Microsoft YaHei");
    expect(registered).toBe(0);
  });

  it("registerCjkFont：注入 resolveFont 时用注入的 family", () => {
    const family = registerCjkFont(fontCanvasStub([]), {
      resolveFont: () => ({ path: "C:\\fake\\f.ttf", family: "Injected" }),
    });
    expect(family).toBe("Injected");
  });

  it("registerCjkFont：完全没有可用字体 → 抛错且文案含字体目录", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    expect(() =>
      registerCjkFont(fontCanvasStub(["Consolas"]), {
        userFontDir: dir,
        systemFonts: [join(dir, "missing.ttf")],
      }),
    ).toThrow(/\/fonts\//);
  });
});

/* ------------------------------------------------------------------ *
 * task-119：样式（底色 / 竖条 / 斑马纹 / 链接下划线 / 标题粗体）
 * ------------------------------------------------------------------ */

interface DrawLog {
  fills: Array<{ color: string; x: number; y: number; w: number; h: number; rounded: boolean }>;
  strokes: Array<{ color: string; x1: number; y1: number; x2: number; y2: number; width: number }>;
  texts: Array<{ text: string; color: string; font: string; x: number; y: number }>;
}

/** 记录所有绘制调用的 canvas 替身（能看出底色、线条、字体串）。 */
function recordingCanvas(log: DrawLog): CanvasLike {
  const ctx = {
    font: "",
    fillStyle: "",
    strokeStyle: "",
    lineWidth: 1,
    textBaseline: "",
    _path: [] as Array<[number, number]>,
    _rect: null as null | { x: number; y: number; w: number; h: number; r: number },
    fillText(text: string, x: number, y: number) {
      log.texts.push({ text, color: ctx.fillStyle, font: ctx.font, x, y });
    },
    fillRect(x: number, y: number, w: number, h: number) {
      log.fills.push({ color: ctx.fillStyle, x, y, w, h, rounded: false });
    },
    beginPath() {
      ctx._path = [];
      ctx._rect = null;
    },
    moveTo(x: number, y: number) {
      ctx._path.push([x, y]);
    },
    lineTo(x: number, y: number) {
      ctx._path.push([x, y]);
    },
    roundRect(x: number, y: number, w: number, h: number, r: number) {
      ctx._rect = { x, y, w, h, r };
    },
    fill() {
      if (ctx._rect) {
        log.fills.push({ color: ctx.fillStyle, ...ctx._rect, rounded: true });
      }
    },
    stroke() {
      for (let i = 1; i < ctx._path.length; i++) {
        log.strokes.push({
          color: ctx.strokeStyle,
          x1: ctx._path[i - 1]![0],
          y1: ctx._path[i - 1]![1],
          x2: ctx._path[i]![0],
          y2: ctx._path[i]![1],
          width: ctx.lineWidth,
        });
      }
    },
    measureText(text: string) {
      return { width: text.length * 10 };
    },
  };
  return {
    createCanvas: (width: number, height: number) => ({
      width,
      height,
      getContext: () => ctx as never,
      toBuffer: () => fakePng,
    }),
    GlobalFonts: {
      registerFromPath: (_path: string, family: string) => family,
      families: [{ family: "AsOneCjk" }, { family: "Consolas" }],
    },
  };
}

/** 覆盖全部样式的 marked token（标题/行内代码/链接/粗斜体/引用/代码块/表格/分隔线/嵌套列表）。 */
const styleTokens: MdToken[] = [
  { type: "heading", depth: 4, text: "四级标题", tokens: [{ type: "text", text: "四级标题" }] },
  {
    type: "paragraph",
    text: "",
    tokens: [
      { type: "text", text: "行内" },
      { type: "codespan", text: "code()" },
      { type: "text", text: "与" },
      { type: "link", text: "链接", href: "https://example.com", tokens: [{ type: "text", text: "链接" }] },
      { type: "strong", tokens: [{ type: "text", text: "粗" }] },
      { type: "em", tokens: [{ type: "text", text: "斜" }] },
    ],
  },
  {
    type: "blockquote",
    tokens: [{ type: "paragraph", text: "引用一行", tokens: [{ type: "text", text: "引用一行" }] }],
  },
  { type: "code", lang: "ts", text: "const a = 1;" },
  {
    type: "table",
    header: [
      { type: "text", text: "列A", tokens: [{ type: "text", text: "列A" }] },
      { type: "text", text: "列B", tokens: [{ type: "text", text: "列B" }] },
    ],
    rows: [
      [
        { type: "text", text: "1", tokens: [{ type: "text", text: "1" }] },
        { type: "text", text: "2", tokens: [{ type: "text", text: "2" }] },
      ],
      [
        { type: "text", text: "3", tokens: [{ type: "text", text: "3" }] },
        { type: "text", text: "4", tokens: [{ type: "text", text: "4" }] },
      ],
    ],
  },
  { type: "hr" },
  {
    type: "list",
    ordered: false,
    items: [
      {
        type: "text",
        text: "父项",
        tokens: [
          { type: "text", text: "父项" },
          {
            type: "list",
            depth: 1,
            ordered: false,
            items: [{ type: "text", text: "子项", tokens: [{ type: "text", text: "子项" }] }],
          },
        ],
      },
    ],
  },
];

async function renderWithLog(log: DrawLog): Promise<void> {
  await renderMarkdownPages("占位", { width: 760, maxHeight: 3600 }, {
    importers: {
      canvas: async () => recordingCanvas(log),
      marked: async () => ({ lexer: () => styleTokens }),
    },
    resolveFont: () => ({ path: "C:\\fake\\f.ttf", family: "AsOneCjk" }),
  });
}

describe("task-119：样式（行内代码底色 / 引用竖条 / 代码块圆角 / 表格斑马纹 / 链接下划线 / 标题粗体）", () => {
  it("行内代码有圆角底色，代码块有圆角框 + 左侧强调条 + 语言标签", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    const inlineBg = log.fills.find((f) => f.color === MD_THEME.inlineCodeBg);
    expect(inlineBg).toBeTruthy();
    expect(inlineBg!.rounded).toBe(true);
    // 代码块里的行**不再**铺行内代码底色（否则每行一条横纹，像没画完）。
    expect(log.fills.filter((f) => f.color === MD_THEME.inlineCodeBg)).toHaveLength(1);
    expect(log.fills.some((f) => f.color === MD_THEME.codeBlockBg && f.rounded)).toBe(true);
    expect(log.fills.some((f) => f.color === MD_THEME.codeBar)).toBe(true);
    // 语言标签画在代码块右上角。
    const lang = log.texts.find((t) => t.text === "ts");
    expect(lang).toBeTruthy();
    expect(lang!.color).toBe(MD_THEME.codeLangText);
    // 代码块正文用代码色（不是行内代码的棕红）。
    const codeText = log.texts.find((t) => t.text.includes("const a"));
    expect(codeText).toBeTruthy();
    expect(codeText!.color).toBe(MD_THEME.codeText);
  });

  it("引用块左侧竖条、表格斑马纹 + 表头底色 + 竖内线、分隔线变淡", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    expect(log.strokes.some((s) => s.color === MD_THEME.quoteBar)).toBe(true);
    expect(log.fills.some((f) => f.color === MD_THEME.tableHeadBg)).toBe(true);
    expect(log.fills.some((f) => f.color === MD_THEME.tableStripeBg)).toBe(true);
    expect(log.strokes.some((s) => s.color === MD_THEME.tableInnerBorder)).toBe(true);
    expect(log.strokes.some((s) => s.color === MD_THEME.rule)).toBe(true);
    // 表格外框：四边连成完整一圈（比内线深一档）。
    const frame = log.strokes.filter((s) => s.color === MD_THEME.tableBorder);
    expect(frame.length).toBeGreaterThanOrEqual(4);
    expect(frame.some((s) => s.x1 === s.x2)).toBe(true);
    expect(frame.some((s) => s.y1 === s.y2)).toBe(true);
  });

  it("链接文字变蓝且带下划线", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    const linkText = log.texts.find((t) => t.text === "链接");
    expect(linkText).toBeTruthy();
    expect(linkText!.color).toBe(MD_THEME.link);
    expect(log.strokes.some((s) => s.color === MD_THEME.link)).toBe(true);
  });

  it("标题一律加粗，h1-h6 字号分档（h4-h6 以前都一样大）", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    const heading = log.texts.find((t) => t.text === "四级标题");
    expect(heading).toBeTruthy();
    expect(heading!.font.startsWith("bold ")).toBe(true);
    expect(heading!.font).toContain(`${MD_DEFAULTS.headingSizes[3]}px`);

    // 六档标题字号严格递减（h4-h6 以前都一样大）。
    const sizes = MD_DEFAULTS.headingSizes;
    expect(sizes).toHaveLength(6);
    for (let i = 1; i < sizes.length; i++) {
      expect(sizes[i - 1]!).toBeGreaterThan(sizes[i]!);
    }
  });

  it("嵌套列表按层缩进（子项比父项更深）", async () => {
    const ops = tokensToOps(styleTokens);
    const listOps = ops.filter((o) => o.kind === "listItem");
    const depths = listOps.map((o) => (o.kind === "listItem" ? o.listDepth ?? 0 : -1));
    expect(depths).toContain(0);
    expect(depths).toContain(1);
  });
});

/* ------------------------------------------------------------------ *
 * task-121（用户 m25732 选 B2 = Maple Mono CN + C2 = 真 1.5x）
 * ------------------------------------------------------------------ */

describe("task-121：C2 = 真 1.5x（像素 ×1.5，行高比例不变）", () => {
  it("像素参数整体 ×1.5，比例保持原值", () => {
    expect(MD_DEFAULTS.fontPx).toBe(26);
    expect(MD_DEFAULTS.padding).toBe(36);
    expect(MD_DEFAULTS.codeFontPx).toBe(23);
    expect(MD_DEFAULTS.codePadX).toBe(5);
    expect(MD_DEFAULTS.codePadY).toBe(3);
    expect(MD_DEFAULTS.codeRadius).toBe(9);
    expect(MD_DEFAULTS.inlineCodeRadius).toBe(5);
    expect([...MD_DEFAULTS.headingSizes]).toEqual([39, 35, 30, 27, 26, 24]);
    expect(MD_DEFAULTS.width).toBe(1140);
    expect(MD_DEFAULTS.maxHeight).toBe(5400);
    // 行高**比例**不变 —— 改了比例就不是等比放大，是另一种排版。
    expect(MD_DEFAULTS.lineHeightRatio).toBe(1.55);
    expect(MD_DEFAULTS.headingLineHeightRatio).toBe(1.3);
    expect(MD_DEFAULTS.codeLineHeightRatio).toBe(1.5);
  });
});

describe("task-121：粗体 400/700 双 descriptor（同一 family 两个 face）", () => {
  it("常规 400 与粗体 700 注册到**同一** family（canvas 不给 descriptor 时是最新 face 胜出）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "MapleMono-CN-Regular.ttf"), "dummy");
    writeFileSync(join(dir, "MapleMono-CN-Bold.ttf"), "dummy");
    const seen: Array<{ path: string; family: string; weight?: number | string }> = [];
    const family = registerCjkFont(
      fontCanvasStub([], (path, fam, descriptors) => {
        seen.push({ path, family: fam, weight: descriptors?.weight });
        return "AsOneCjk";
      }),
      { userFontDir: dir },
    );
    expect(family).toBe("AsOneCjk");
    expect(seen).toHaveLength(2);
    expect(seen[0]!.path).toContain("MapleMono-CN-Regular.ttf");
    expect(seen[0]!.weight).toBe(400);
    expect(seen[1]!.path).toContain("MapleMono-CN-Bold.ttf");
    expect(seen[1]!.weight).toBe(700);
    // 两个 face 必须落在同一 family，否则 fontFor 串里的 bold 选不到粗体 face。
    expect(seen[0]!.family).toBe(seen[1]!.family);
  });

  it("没有粗体兄弟文件 → 只注册常规 400（不报错）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "NotoSansCJKsc-Regular.otf"), "dummy");
    const seen: Array<{ path: string; weight?: number | string }> = [];
    registerCjkFont(
      fontCanvasStub([], (path, _fam, descriptors) => {
        seen.push({ path, weight: descriptors?.weight });
        return "AsOneCjk";
      }),
      { userFontDir: dir },
    );
    expect(seen).toHaveLength(1);
    expect(seen[0]!.weight).toBe(400);
  });

  it("注入的 resolveFont 带 boldPath → 两个文件都注册（400/700）", () => {
    const seen: Array<{ path: string; family: string; weight?: number | string }> = [];
    registerCjkFont(
      fontCanvasStub([], (path, fam, descriptors) => {
        seen.push({ path, family: fam, weight: descriptors?.weight });
        return "AsOneCjk";
      }),
      {
        resolveFont: () => ({
          path: "C:\\fake\\f-Regular.ttf",
          family: "Injected",
          boldPath: "C:\\fake\\f-Bold.ttf",
        }),
      },
    );
    expect(seen.map((s) => s.weight)).toEqual([400, 700]);
    expect(seen[1]!.path).toContain("f-Bold.ttf");
    expect(seen[0]!.family).toBe(seen[1]!.family);
  });
});

describe("task-121：字体路径设置项（bot.md.font.regular / bot.md.font.bold）", () => {
  it("指定常规路径 → 优先于用户字体目录里的其它字体", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "Other-Regular.ttf"), "dummy");
    const picked = join(dir, "Picked-Regular.ttf");
    writeFileSync(picked, "dummy");
    const seen: string[] = [];
    registerCjkFont(
      fontCanvasStub([], (path) => {
        seen.push(path);
        return "AsOneCjk";
      }),
      { userFontDir: dir, fontPaths: { regular: picked } },
    );
    expect(seen[0]).toBe(picked);
  });

  it("指定粗体路径 → 常规 400 + 粗体 700 都注册", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    const regular = join(dir, "Picked-Regular.ttf");
    const bold = join(dir, "Picked-Bold.ttf");
    writeFileSync(regular, "dummy");
    writeFileSync(bold, "dummy");
    const seen: Array<{ path: string; weight?: number | string }> = [];
    registerCjkFont(
      fontCanvasStub([], (path, _fam, descriptors) => {
        seen.push({ path, weight: descriptors?.weight });
        return "AsOneCjk";
      }),
      { userFontDir: dir, fontPaths: { regular, bold } },
    );
    expect(seen.map((s) => s.weight)).toEqual([400, 700]);
    expect(seen[0]!.path).toBe(regular);
    expect(seen[1]!.path).toBe(bold);
  });

  it("粗体留空 → 自动认同目录的 Regular→Bold 兄弟文件", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    const regular = join(dir, "MapleMono-CN-Regular.ttf");
    writeFileSync(regular, "dummy");
    writeFileSync(join(dir, "MapleMono-CN-Bold.ttf"), "dummy");
    const picked = resolveCjkFontPath({ userFontDir: dir, fontPaths: { regular } });
    expect(picked.path).toBe(regular);
    expect(picked.boldPath).toContain("MapleMono-CN-Bold.ttf");
  });

  it("路径不存在 → 大声报错，文案含设置项名与真实路径", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    const missing = join(dir, "NotThere-Regular.ttf");
    expect(() =>
      resolveCjkFontPath({ userFontDir: dir, fontPaths: { regular: missing } }),
    ).toThrow(/bot\.md\.font\.regular/);
    expect(() =>
      resolveCjkFontPath({ userFontDir: dir, fontPaths: { regular: missing } }),
    ).toThrow(missing);
  });

  it("粗体路径不存在 → 大声报错，文案含 bot.md.font.bold", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    const regular = join(dir, "Picked-Regular.ttf");
    writeFileSync(regular, "dummy");
    const missing = join(dir, "NotThere-Bold.ttf");
    expect(() =>
      resolveCjkFontPath({ userFontDir: dir, fontPaths: { regular, bold: missing } }),
    ).toThrow(/bot\.md\.font\.bold/);
  });

  it("留空 = 自动（沿用用户字体目录查找顺序，不改既有语义）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "NotoSansCJKsc-Regular.otf"), "dummy");
    const picked = resolveCjkFontPath({ userFontDir: dir, fontPaths: { regular: "", bold: "" } });
    expect(picked.path).toContain("NotoSansCJKsc-Regular.otf");
    // 自动档也要认粗体兄弟文件（B2 = Regular400 + Bold700）。
    writeFileSync(join(dir, "NotoSansCJKsc-Bold.otf"), "dummy");
    const withBold = resolveCjkFontPath({ userFontDir: dir });
    expect(withBold.boldPath).toContain("NotoSansCJKsc-Bold.otf");
  });

  it("setMdFontPathsProvider：注入的读取器对渲染侧生效（bot-reply 无 db 靠这条通道）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    const regular = join(dir, "Provided-Regular.ttf");
    writeFileSync(regular, "dummy");
    const seen: string[] = [];
    setMdFontPathsProvider(() => ({ regular }));
    try {
      registerCjkFont(
        fontCanvasStub([], (path) => {
          seen.push(path);
          return "AsOneCjk";
        }),
        { userFontDir: dir },
      );
      expect(seen[0]).toBe(regular);
    } finally {
      setMdFontPathsProvider(undefined);
    }
  });

  it("读取器抛错 → 按「没配」处理（回落到自动查找，不影响渲染）", () => {
    const dir = mkdtempSync(join(tmpdir(), "as-one-fonts-"));
    writeFileSync(join(dir, "Fallback-Regular.ttf"), "dummy");
    setMdFontPathsProvider(() => {
      throw new Error("db 已 dispose");
    });
    try {
      const picked = resolveCjkFontPath({ userFontDir: dir });
      expect(picked.path).toContain("Fallback-Regular.ttf");
    } finally {
      setMdFontPathsProvider(undefined);
    }
  });
});

describe("task-124：表格/缩进间距按 C2 的 1.5x 补齐（用户 m26163）", () => {
  const layoutOpts = {
    width: 1140,
    padding: 36,
    fontPx: 26,
    lineHeightRatio: 1.55,
    headingSizes: MD_DEFAULTS.headingSizes,
    codeFontPx: 23,
  };

  it("MD_SPACING：间距常量都是旧值 ×1.5（四舍五入）", () => {
    expect(MD_SPACING.blockGap).toBe(12); // 8 × 1.5
    expect(MD_SPACING.ruleHeight).toBe(24); // 16 × 1.5
    expect(MD_SPACING.codeGapTop).toBe(9); // 6 × 1.5
    expect(MD_SPACING.codeGapBottom).toBe(12); // 8 × 1.5
    expect(MD_SPACING.tableCellPadX).toBe(18); // 12 × 1.5
    expect(MD_SPACING.tableCellBaseline).toBe(6); // 4 × 1.5
    expect(MD_SPACING.listIndentPerLevel).toBe(27); // 18 × 1.5
    expect(MD_SPACING.quoteIndent).toBe(21); // 14 × 1.5
    expect(MD_SPACING.quoteBarOffsetX).toBe(6); // 4 × 1.5
    expect(MD_SPACING.quoteBarInsetY).toBe(3); // 2 × 1.5
    expect(MD_SPACING.barWidth).toBe(4); // 3 × 1.5
    expect(MD_SPACING.codeBarWidth).toBe(4); // 3 × 1.5
    expect(MD_SPACING.codeBarRadius).toBe(2); // 1.5 × 1.5
    expect(MD_SPACING.titleGap).toBe(18); // 12 × 1.5
    expect(MD_SPACING.titleHeaderGap).toBe(21); // 14 × 1.5
  });

  it("列表每层缩进 27px（最多 3 层）、引用缩进 21px", () => {
    const lines = layoutDocument(
      [
        { kind: "listItem", ordered: false, marker: "-", runs: [{ text: "一级" }], listDepth: 0 },
        { kind: "listItem", ordered: false, marker: "-", runs: [{ text: "二级" }], listDepth: 1 },
        { kind: "listItem", ordered: false, marker: "-", runs: [{ text: "三级" }], listDepth: 2 },
        { kind: "listItem", ordered: false, marker: "-", runs: [{ text: "四级" }], listDepth: 3 },
        { kind: "listItem", ordered: false, marker: "-", runs: [{ text: "五级" }], listDepth: 4 },
        { kind: "quote", runs: [{ text: "引用" }] },
      ],
      layoutOpts,
    );
    const indents = lines.filter((l) => l.kind === "list").map((l) => l.indent);
    // 每层 27px；超过 3 层不再加（与旧的 3 层上限同口径）。
    expect(indents).toEqual([0, 27, 54, 81, 81]);
    expect(lines.find((l) => l.kind === "quote")?.indent).toBe(21);
  });

  it("块间距 gap 12px、分隔线占位 24px", () => {
    const ops = tokensToOps([
      { type: "paragraph", text: "正文", tokens: [{ type: "text", text: "正文" }] },
      { type: "hr" },
    ]);
    expect(ops.find((o) => o.kind === "gap")).toMatchObject({ kind: "gap", height: 12 });
    const lines = layoutDocument(ops, layoutOpts);
    expect(lines.find((l) => l.kind === "rule")?.height).toBe(24);
  });

  it("表格单元格可用宽 = 列宽 - 18px，折行后每行不越列", () => {
    const lines = layoutDocument(
      [
        {
          kind: "tableRow",
          headerRow: false,
          cells: [[{ text: "很长很长的一段中文单元格内容用来触发折行" }], [{ text: "短" }]],
        },
      ],
      layoutOpts,
    );
    const row = lines[0]!;
    const colW = (layoutOpts.width - layoutOpts.padding * 2) / 2;
    const cellW = colW - MD_SPACING.tableCellPadX;
    for (const cell of row.cellLines!) {
      for (const line of cell) {
        const w = line.reduce((sum, r) => sum + measureWidth(r.text, layoutOpts.fontPx), 0);
        expect(w).toBeLessThanOrEqual(cellW);
      }
    }
    // 折行确实发生了（否则这条断言没意义）。
    expect(row.cellLines![0]!.length).toBeGreaterThan(1);
  });

  it("绘制侧：表格文字左内边距 9px、基线偏移 6px、引用竖条粗 4px、代码块竖条粗 4px", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    const left = MD_DEFAULTS.padding;
    // 表格首列文字：x = 左边距 + tableCellPadX/2（左右各一半，对称）。
    const headText = log.texts.find((t) => t.text === "列A");
    expect(headText).toBeTruthy();
    expect(headText!.x).toBe(left + MD_SPACING.tableCellPadX / 2);
    // 基线偏移：表头文字 y - 表头底色 y = tableCellBaseline。
    const headBg = log.fills.find((f) => f.color === MD_THEME.tableHeadBg);
    expect(headBg).toBeTruthy();
    expect(headText!.y - headBg!.y).toBe(MD_SPACING.tableCellBaseline);
    // 引用块竖条：x = 左边距 + quoteBarOffsetX，粗细 barWidth。
    const quoteBar = log.strokes.find((s) => s.color === MD_THEME.quoteBar);
    expect(quoteBar).toBeTruthy();
    expect(quoteBar!.x1).toBe(left + MD_SPACING.quoteBarOffsetX);
    expect(quoteBar!.width).toBe(MD_SPACING.barWidth);
    // 代码块左侧强调条：圆角填充，宽 codeBarWidth、圆角 codeBarRadius。
    const codeBar = log.fills.find((f) => f.color === MD_THEME.codeBar);
    expect(codeBar).toBeTruthy();
    expect(codeBar!.w).toBe(MD_SPACING.codeBarWidth);
    expect(codeBar!.rounded).toBe(true);
  });

  it("绘制侧：二级列表文字 x = 左边距 + 27px（缩进跟着 1.5x 走）", async () => {
    const log: DrawLog = { fills: [], strokes: [], texts: [] };
    await renderWithLog(log);
    // 列表项绘制时 marker 与正文合成一次 fillText（"• 子项"），按包含关系找。
    const child = log.texts.find((t) => t.text.includes("子项"));
    expect(child).toBeTruthy();
    expect(child!.x).toBe(MD_DEFAULTS.padding + MD_SPACING.listIndentPerLevel);
  });
});
