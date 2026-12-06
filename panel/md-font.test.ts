/**
 * Markdown 长图字体设置项的数据层测试（用户 2026-12-06 m25767 定案：
 * 「字体放数据目录，然后字体路径也做设置项，c2落地」）。
 *
 * 钉住三件事：
 * 1. **默认空串 = 自动**（既有语义不变）：没填路径 → configured=false，
 *    面板不替 runtime 挑字体（挑选规则归 src/md-image.ts，抄一份就会漂移）；
 * 2. 用户字体目录清单只收字体文件（ttf/otf/ttc），目录不存在 → 空清单；
 * 3. 填了的路径要如实回显「文件在不在、多大」，不存在就明说；
 * 4. 写入前把 `~` 展开成绝对路径（只对这两个键；其余设置项一个字不动）。
 */
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { homedir, tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  inspectFontPath,
  listFontFiles,
  mdFontStatus,
  normalizeFontPath,
  normalizeFontSettingValue,
  userFontDirOf,
} from "./md-font.js";

const tempDirs: string[] = [];

function tempDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "as-one-md-font-"));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (dir !== undefined) rmSync(dir, { recursive: true, force: true });
  }
});

describe("用户字体目录", () => {
  it("落在数据目录下的 fonts/（与 runtime 的 userFontDirOf 同路径）", () => {
    expect(userFontDirOf("/home/u")).toBe(join("/home/u", ".as-one", "fonts"));
  });
});

describe("字体路径规范化", () => {
  it("去空白 + 展开 ~（与提示音音源同一口径）", () => {
    expect(normalizeFontPath("  ~/fonts/a.ttf  ", "/home/u")).toBe(join("/home/u", "fonts", "a.ttf"));
    expect(normalizeFontPath("~", "/home/u")).toBe(join("/home/u", ""));
  });

  it("绝对路径原样保留，空串仍是空串（= 自动）", () => {
    const abs = join("C:", "Fonts", "a.ttf");
    expect(normalizeFontPath(abs, "/home/u")).toBe(abs);
    expect(normalizeFontPath("   ", "/home/u")).toBe("");
  });
});

describe("字体目录清单", () => {
  it("只收 ttf/otf/ttc，跳过点文件与目录，按文件名排序", () => {
    const dir = tempDir();
    writeFileSync(join(dir, "alpha.ttf"), "abcd");
    writeFileSync(join(dir, "beta.otf"), "ab");
    writeFileSync(join(dir, "skip.txt"), "x");
    writeFileSync(join(dir, ".hidden.ttf"), "x");
    mkdirSync(join(dir, "nested.ttf"));

    const files = listFontFiles(dir);
    expect(files.map((f) => f.name)).toEqual(["alpha.ttf", "beta.otf"]);
    expect(files[0]?.path).toBe(join(dir, "alpha.ttf"));
    expect(files[0]?.size).toBe(4);
  });

  it("目录不存在 = 还没建字体目录 → 空清单（不报错）", () => {
    expect(listFontFiles(join(tempDir(), "nope"))).toEqual([]);
  });
});

describe("单个字体路径状态", () => {
  it("空值 = 自动（configured=false，既有语义不变）", () => {
    const state = inspectFontPath("", "/home/u");
    expect(state.configured).toBe(false);
    expect(state.exists).toBe(false);
    expect(state.path).toBe("");
  });

  it("填了存在的文件 → exists=true 且回显大小", () => {
    const dir = tempDir();
    const file = join(dir, "alpha.ttf");
    writeFileSync(file, "abcd");
    const state = inspectFontPath(file, "/home/u");
    expect(state.configured).toBe(true);
    expect(state.exists).toBe(true);
    expect(state.size).toBe(4);
    expect(state.raw).toBe(file);
  });

  it("填了不存在的文件 → exists=false（面板如实说「文件不存在」）", () => {
    const state = inspectFontPath(join(tempDir(), "missing.ttf"), "/home/u");
    expect(state.configured).toBe(true);
    expect(state.exists).toBe(false);
    expect(state.size).toBe(0);
  });
});

describe("mdFontStatus 合并状态", () => {
  it("两个设置项 + 字体目录合成一份状态", () => {
    const dir = tempDir();
    const file = join(dir, "alpha.ttf");
    writeFileSync(file, "abcd");

    const status = mdFontStatus(file, "", dir);
    expect(status.userFontDir).toBe(dir);
    expect(status.dirExists).toBe(true);
    expect(status.candidates.map((f) => f.name)).toEqual(["alpha.ttf"]);
    expect(status.regular.configured).toBe(true);
    expect(status.regular.exists).toBe(true);
    expect(status.bold.configured).toBe(false);
  });
});

describe("写入前的路径展开", () => {
  it("只对两个字体键展开 ~，其余键原样（不改既有设置语义）", () => {
    // runtime 侧直接拿绝对路径用，不必再记着「~ 要展开」这条规则。
    expect(normalizeFontSettingValue("bot.md.font.regular", "~/fonts/a.ttf")).toBe(
      join(homedir(), "fonts", "a.ttf"),
    );
    expect(normalizeFontSettingValue("bot.md.font.bold", "~/fonts/b.ttf")).toBe(
      join(homedir(), "fonts", "b.ttf"),
    );
    // 非字体键原样（提示音音源的 ~ 由它自己的消费侧展开，别动它的语义）。
    expect(normalizeFontSettingValue("bot.chime.sound.done", "~/audio/a.mp3")).toBe(
      "~/audio/a.mp3",
    );
    // 空串仍空 = 自动。
    expect(normalizeFontSettingValue("bot.md.font.regular", "")).toBe("");
  });
});
