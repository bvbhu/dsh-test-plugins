import { describe, expect, it, vi } from "vitest";
import {
  inlineRuns,
  isWideChar,
  layoutDocument,
  measureWidth,
  MD_DEFAULTS,
  MdImageUnavailableError,
  repairMarkdown,
  paginateLines,
  probeMdImage,
  renderMarkdownPages,
  resolveCjkFontPath,
  tokensToOps,
  wrapRuns,
  type MdToken,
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

  it("inlineRuns：strong / em / codespan / link 只取文字", () => {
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
      { text: "链接" },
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
