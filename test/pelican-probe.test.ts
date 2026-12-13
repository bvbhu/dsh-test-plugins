/**
 * 鹈鹕探针：对一个/多个模型跑「SVG 鹈鹕骑自行车 2D 动画」，测速度 + 结构校验。
 *
 * ## 为什么在进程内直调，不走 HTTP
 *
 * 网关（4000 端口）有鉴权（`ONE_API_KEY`，由 DSH 进程启动时注入），独立 shell
 * 拿不到那把 key —— 实测 `$env:ONE_API_KEY` 为空、试常见值全 401。
 * 所以本探针直接 `setupAsOne()` 装配运行时，用 `rt.resolveUpstream(model)` +
 * `upstream.complete()/stream()` 发请求，完全绕开 HTTP 鉴权层，且能精确指定
 * provider/model、拿到 usage、自己掐 TTFT。
 *
 * ## 为什么是 .test.ts
 *
 * 它需要 TS 别名解析（`@as-one/core/src/*.js` → `.ts`），只有 vitest 配好了那套
 * alias；裸 `node --experimental-strip-types` 解析不了。放在 `test/` 也符合仓库
 * 卫生规则（测试落点只允许 src/ core/ panel/ test/）。
 *
 * ## 用法
 *
 *   # 列出可测模型（不打上游）
 *   npx vitest run --pool=threads test/pelican-probe.test.ts -t LIST
 *
 *   # 跑指定模型（**会打真实上游、消耗额度**）
 *   PELICAN_MODEL="workrally/xxx" npx vitest run --pool=threads test/pelican-probe.test.ts -t RUN
 *
 *   # 跑 workrally 全部模型
 *   PELICAN_ALL=1 npx vitest run --pool=threads test/pelican-probe.test.ts -t RUN
 *
 * 环境变量：
 *   PELICAN_MODEL   单个模型 id（`provider/model`）
 *   PELICAN_MODELS  多个模型 id，逗号分隔
 *   PELICAN_ALL     非空 = 跑 workrally 全部已登记模型
 *   PELICAN_OUT     归档目录（默认 D:\projects\归档\鹈鹕）
 *   PELICAN_NO_STREAM 非空 = 用非流式（默认流式，能测 TTFT）
 *
 * ## 默认跳过
 *
 * `RUN` 用例在**没有** PELICAN_MODEL / PELICAN_MODELS / PELICAN_ALL 时自动跳过 ——
 * 否则 `pnpm verify` 会去打真实上游（违反「单元测试不发真实网络」的纪律）。
 */

import { describe, expect, it } from "vitest";
import { existsSync, mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";

const DEFAULT_OUT = "D:\\projects\\归档\\鹈鹕";
const PROMPT = "创建一个 HTML，内容是 SVG 绘制一个鹈鹕骑自行车的 2D 动画。";
const MAX_TOKENS = Number(process.env.PELICAN_MAX_TOKENS ?? 32768);
const DATA_DIR = "C:\\Users\\Administrator\\.as-one";
const DB_PATH = "C:\\Users\\Administrator\\.as-one\\as-one.db";

// ── 结构校验（判据见 docs/pelican-baseline.md）────────────────────────────

/** 粗筛：HTML / SVG / 动画三档。 */
export function checkStructure(text: string): { html: boolean; svg: boolean; animate: boolean } {
  const html = /<html[\s>]/i.test(text) || /<!DOCTYPE/i.test(text);
  const svg = /<svg[\s>]/i.test(text);
  const animate =
    /<animate/i.test(text) || /@keyframes/i.test(text) || /animation\s*:/i.test(text);
  return { html, svg, animate };
}

/**
 * 细判：动画质量（L3）。
 *
 * 判据都是**启发式**，只为区分「真画了自行车 + 真让它动」和「一堆静态形状 + 假动画」。
 * 不看渲染效果（那要浏览器），只看 SVG 结构里有没有该有的东西。
 */
export function checkQuality(text: string): {
  circles: number;
  twoWheels: boolean;
  rotating: boolean;
  beak: boolean;
  neck: boolean;
  solid: boolean;
} {
  const circles = (text.match(/<circle/gi) ?? []).length;
  const rotating =
    /<animateTransform[^>]*type\s*=\s*["']rotate/i.test(text) ||
    /transform\s*:\s*rotate/i.test(text) ||
    /rotate\s*\(/i.test(text);
  const beak = /<path/i.test(text) && (/beak|喙|bill/i.test(text) || (text.match(/<path/gi) ?? []).length >= 3);
  const neck = /neck|脖/i.test(text) || (text.match(/<path/gi) ?? []).length >= 2;
  return { circles, twoWheels: circles >= 2, rotating, beak, neck, solid: circles >= 2 && rotating };
}

/** 从模型返回文本里抽出 HTML（有些模型会用 ```html 包起来）。 */
export function extractHtml(text: string): string {
  const fence = text.match(/```(?:html)?\s*\n([\s\S]*?)```/i);
  // 围栏内容末尾常带一个换行（``` 前那行）—— 去掉，免得写盘多一行空行。
  if (fence) return fence[1]!.replace(/\n+$/, "");
  const start = text.search(/<!DOCTYPE|<html[\s>]/i);
  if (start >= 0) return text.slice(start);
  return text;
}

/** 模型 id → 归档文件名。`provider/model` → `model(provider).html`（沿用归档现有规则）。 */
export function archiveNameOf(modelId: string): string {
  const slash = modelId.indexOf("/");
  const provider = slash >= 0 ? modelId.slice(0, slash) : "";
  const bare = slash >= 0 ? modelId.slice(slash + 1) : modelId;
  const name = bare.replace(/[\\/:*?"<>|]/g, "-").trim() || "model";
  const safeProvider = provider.replace(/[\\/:*?"<>|]/g, "-");
  return safeProvider ? `${name}(${safeProvider}).html` : `${name}.html`;
}

// ── 纯函数单测（不发网络，pnpm verify 会跑）──────────────────────────────

describe("鹈鹕探针：校验器", () => {
  it("三档判据：HTML / SVG / 动画", () => {
    expect(checkStructure("<!DOCTYPE html><html><svg></svg></html>")).toEqual({
      html: true,
      svg: true,
      animate: false,
    });
    expect(checkStructure("<svg><animate attributeName='x'/></svg>")).toEqual({
      html: false,
      svg: true,
      animate: true,
    });
    expect(checkStructure("<style>@keyframes spin{}</style>").animate).toBe(true);
    expect(checkStructure("纯文本没有标记")).toEqual({ html: false, svg: false, animate: false });
  });

  it("质量判据：双轮 + 旋转才算 solid", () => {
    const good =
      "<svg><circle cx='1' cy='1' r='5'/><circle cx='9' cy='9' r='5'/>" +
      "<animateTransform type='rotate' from='0' to='360'/></svg>";
    const q = checkQuality(good);
    expect(q.twoWheels).toBe(true);
    expect(q.rotating).toBe(true);
    expect(q.solid).toBe(true);

    // 只有形状、没有旋转 → 不算 solid（正是基线里那 3 个失败样本的样子）
    const weak = "<svg><circle/><circle/></svg>";
    expect(checkQuality(weak).solid).toBe(false);
  });

  it("extractHtml：围栏与裸 HTML 都能抽出来", () => {
    expect(extractHtml("说明\n```html\n<!DOCTYPE html><html></html>\n```\n尾巴")).toBe(
      "<!DOCTYPE html><html></html>",
    );
    expect(extractHtml("前缀 <!DOCTYPE html><html></html>")).toBe("<!DOCTYPE html><html></html>");
  });

  it("archiveNameOf：沿用 `模型(渠道).html` 命名", () => {
    expect(archiveNameOf("workrally/glm-5.3-flash")).toBe("glm-5.3-flash(workrally).html");
    expect(archiveNameOf("sensenova/deepseek-flash")).toBe("deepseek-flash(sensenova).html");
    // 非法字符替换掉，别让写盘失败
    expect(archiveNameOf("p/a:b")).toBe("a-b(p).html");
  });
});

// ── 实跑（默认跳过，见文件头说明）────────────────────────────────────────

const SINGLE = process.env.PELICAN_MODEL?.trim() ?? "";
const MULTI = (process.env.PELICAN_MODELS ?? "")
  .split(",")
  .map((s) => s.trim())
  .filter(Boolean);
const ALL = (process.env.PELICAN_ALL ?? "").trim() !== "";
const OUT = process.env.PELICAN_OUT?.trim() || DEFAULT_OUT;
const USE_STREAM = (process.env.PELICAN_NO_STREAM ?? "").trim() === "";
const shouldRun = SINGLE !== "" || MULTI.length > 0 || ALL;

describe.skipIf(!shouldRun)("鹈鹕探针：实跑（会打真实上游）", () => {
  it(
    "RUN",
    async () => {
      const { setupAsOne } = await import("../src/setup.js");
      const rt = await setupAsOne({ dataDir: DATA_DIR, dbPath: DB_PATH });

      try {
        // `realModel.list()` 返回 RealModelRow[]；这里只要 provider/model 两列，
        // 走 unknown 中转（直接断言会因形状不重叠被 TS 拒）。
        const rows = (rt.db.realModel?.list?.() ?? []) as unknown as Array<{
          provider: string;
          model: string;
          hidden?: boolean;
        }>;
        let targets = [...(SINGLE ? [SINGLE] : []), ...MULTI];
        if (ALL) {
          targets = rows.filter((r) => r.provider === "workrally").map((r) => `${r.provider}/${r.model}`);
        }
        expect(targets.length).toBeGreaterThan(0);

        if (!existsSync(OUT)) mkdirSync(OUT, { recursive: true });
        const results: unknown[] = [];

        for (const modelId of targets) {
          const upstream = rt.resolveUpstream(modelId);
          if (!upstream) {
            console.log(`  ✗ ${modelId}: 未知模型`);
            results.push({ model: modelId, ok: false, error: "未知模型" });
            continue;
          }

          const req = {
            model: modelId,
            messages: [{ role: "user", content: PROMPT }],
            max_tokens: MAX_TOKENS,
            stream: USE_STREAM,
          };

          const t0 = Date.now();
          let text = "";
          let reasoning = "";
          /** 上游 usage（字段按 OpenAI 口径；缺字段就是没给，不补 0）。 */
          type ProbeUsage = { prompt_tokens?: number; completion_tokens?: number };
          let usage: ProbeUsage | null = null;
          let firstAnyMs: number | null = null;
          let firstContentMs: number | null = null;
          let firstReasoningMs: number | null = null;

          try {
            if (USE_STREAM) {
              for await (const chunk of upstream.stream(req as never)) {
                const now = Date.now();
                const c = chunk as {
                  choices?: Array<{ delta?: { content?: unknown; reasoning_content?: unknown } }>;
                  usage?: ProbeUsage | null;
                };
                const delta = c.choices?.[0]?.delta;
                const piece = typeof delta?.content === "string" ? delta.content : "";
                // ⚠️ 必须读 reasoning_content（2026-12-13 实测）：推理型模型会把
                // 全部 token 花在思考上，content 直到最后才有 —— 只读 content 会
                // 看到「8192 token / 0 字符」，误判成「模型不会做」。
                const think = typeof delta?.reasoning_content === "string" ? delta.reasoning_content : "";
                if (think !== "") {
                  if (firstReasoningMs === null) firstReasoningMs = now - t0;
                  reasoning += think;
                }
                if (piece !== "") {
                  if (firstContentMs === null) firstContentMs = now - t0;
                  text += piece;
                }
                if (c.usage) usage = c.usage;
                if (firstAnyMs === null) firstAnyMs = now - t0;
              }
            } else {
              const payload = (await upstream.complete(req as never)) as {
                choices?: Array<{ message?: { content?: unknown; reasoning_content?: unknown } }>;
                usage?: ProbeUsage | null;
              };
              const msg = payload?.choices?.[0]?.message;
              text = typeof msg?.content === "string" ? msg.content : "";
              reasoning = typeof msg?.reasoning_content === "string" ? msg.reasoning_content : "";
              usage = payload?.usage ?? null;
              firstAnyMs = Date.now() - t0;
              firstContentMs = firstAnyMs;
            }
          } catch (err) {
            const m = err instanceof Error ? err.message : String(err);
            console.log(`  ✗ ${modelId}: ${m}`);
            results.push({ model: modelId, ok: false, error: m });
            continue;
          }

          const totalMs = Date.now() - t0;
          const html = extractHtml(text);
          const struct = checkStructure(html);
          const quality = checkQuality(html);
          const ct = usage?.completion_tokens ?? null;
          const base = firstContentMs ?? firstAnyMs ?? 0;
          const tps = ct !== null && totalMs - base > 0 ? Math.round((ct / ((totalMs - base) / 1000)) * 10) / 10 : null;

          const row = {
            model: modelId,
            ok: struct.html && struct.svg,
            ttft_ms: firstAnyMs,
            first_content_ms: firstContentMs,
            first_reasoning_ms: firstReasoningMs,
            total_ms: totalMs,
            prompt_tokens: usage?.prompt_tokens ?? null,
            completion_tokens: ct,
            tps,
            ...struct,
            quality,
            chars: html.length,
            reasoning_chars: reasoning.length,
            // 只有思考、没有正文 = 被 max_tokens 截断在思考阶段（不是模型不会）
            truncated_in_reasoning: html.length === 0 && reasoning.length > 0,
          };
          results.push(row);

          console.log(
            `  ${row.ok ? "✓" : "✗"} ${modelId}\n` +
              `     html=${struct.html} svg=${struct.svg} animate=${struct.animate} | ` +
              `TTFT=${firstAnyMs}ms 首内容=${firstContentMs}ms 总=${totalMs}ms | tok=${ct ?? "?"} TPS=${tps ?? "?"} | ${html.length} 字符\n` +
              `     思考=${reasoning.length} 字符${row.truncated_in_reasoning ? " ⚠️ 全花在思考上（被 max_tokens 截断）" : ""}\n` +
              `     质量: 圆=${quality.circles} 双轮=${quality.twoWheels} 旋转=${quality.rotating} 喙=${quality.beak} 脖=${quality.neck} → ${quality.solid ? "solid" : "weak"}`,
          );

          const path = join(OUT, archiveNameOf(modelId));
          writeFileSync(path, html, "utf8");
          // 思考内容单独存（推理模型可能把整个答案憋在思考里）：后缀 `.reasoning.txt`，
          // 便于人工判断「它是不会做，还是只是被 token 上限截断了」。
          if (reasoning !== "") {
            writeFileSync(path.replace(/\.html$/, ".reasoning.txt"), reasoning, "utf8");
          }
          console.log(`     → ${path}`);
        }

        writeFileSync(
          join(OUT, "_results.json"),
          JSON.stringify({ at: new Date().toISOString(), prompt: PROMPT, results }, null, 2),
          "utf8",
        );
        expect(results.length).toBeGreaterThan(0);
      } finally {
        rt.dispose?.();
      }
    },
    600_000,
  );
});
