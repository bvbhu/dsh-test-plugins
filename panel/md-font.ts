/**
 * Markdown 长图字体路径设置项的数据层支撑（用户 2026-12-06 m25767 定案：
 * 「字体放数据目录，然后字体路径也做设置项，c2落地」）。
 *
 * 设置项键（bot_setting 表）：`bot.md.font.regular` / `bot.md.font.bold`。
 *
 * **默认空串 = 自动**：沿用 runtime 现有查找顺序（src/md-image.ts 的
 * `userFontPathOf` → `systemFontPathOf`：用户字体目录第一个可用字体 → 系统字体），
 * 本模块**不复制**那套挑选规则 —— 挑选规则归 runtime，面板再抄一份就会漂移
 * （改一处两处不一致，正是用户 m25767 要求「尊重现有查找」的原因）。
 *
 * 面板只回答两个问题：
 * 1. 用户填的路径能不能用（文件在不在、多大）；
 * 2. 用户字体目录里有哪些字体文件（候选清单，供页面选）。
 *
 * 字体文件不随包分发（OFL 授权，用户自行放进 `~/.as-one/fonts/`），
 * 面板只读目录、不写文件。
 */
import { existsSync, readdirSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { join } from "node:path";

import { expandHomePath } from "./chime-asset.js";
import type { MdFontFile, MdFontPathState, MdFontStatus } from "./types.js";

/** 字体文件后缀（与 runtime 的字体查找同口径：ttf / otf / ttc）。 */
const FONT_FILE_RE = /\.(ttf|otf|ttc)$/i;

/**
 * 字体路径设置项的键（bot_setting 表）。runtime 侧读这两个键即可。
 */
export const MD_FONT_SETTING_KEYS = ["bot.md.font.regular", "bot.md.font.bold"] as const;

/**
 * 写入前把 `~` 展开成绝对路径。
 *
 * 为什么入库的是绝对路径而不是 `~/.as-one/fonts/x.ttf`：
 * 提示音音源存 `~` 形式，是因为消费方（src/bot-notify-row.ts）同仓库、必然会展开；
 * 字体路径的消费方是 runtime 的字体注册段（另一处改动），跨模块再让人记着
 * 展开 `~` 就多一个「面板说文件在、渲染却没换字体」的坑。面板侧展开一次，
 * 入库即可直接用，换机器失效的风险也最小（路径本来就是本机路径）。
 */
export function normalizeFontSettingValue(key: string, value: string): string {
  if (!(MD_FONT_SETTING_KEYS as readonly string[]).includes(key)) return value;
  return normalizeFontPath(value);
}

/**
 * 用户字体目录：`~/.as-one/fonts`（数据目录，不随包分发）。
 * 与 runtime 的 `userFontDirOf`（src/md-image.ts）同路径 —— 这里是「读」，
 * 那边是「挑」，路径必须一致才谈得上「尊重现有查找」。
 */
export function userFontDirOf(home: string = homedir()): string {
  return join(home, ".as-one", "fonts");
}

/**
 * 字体路径规范化：去掉首尾空白 + 展开 `~`（与提示音音源同一口径，
 * 消费侧展开；面板只在回显/校验时展开，**不改用户写的原文**）。
 */
export function normalizeFontPath(raw: string, home: string = homedir()): string {
  const text = raw.trim();
  if (text === "") return "";
  return expandHomePath(text, home);
}

/**
 * 用户字体目录里的字体文件清单（按文件名排序；点开头的文件跳过）。
 * 目录不存在 = 还没建字体目录 → 返回空数组（页面显示「暂无候选」）。
 */
export function listFontFiles(dir: string): MdFontFile[] {
  let names: string[];
  try {
    names = readdirSync(dir);
  } catch {
    return [];
  }
  const files: MdFontFile[] = [];
  for (const name of names
    .filter((n) => !n.startsWith(".") && FONT_FILE_RE.test(n))
    .sort((a, b) => a.localeCompare(b))) {
    const path = join(dir, name);
    try {
      const st = statSync(path);
      if (!st.isFile()) continue;
      files.push({ name, path, size: st.size });
    } catch {
      // 读不到就跳过（权限/竞态），不影响其余候选。
    }
  }
  return files;
}

/**
 * 单个字体路径状态：原值 + 展开后的绝对路径 + 文件是否存在。
 * `configured=false` = 没填 = 走 runtime 现有自动查找（既有语义不变）。
 */
export function inspectFontPath(raw: string, home: string = homedir()): MdFontPathState {
  const text = raw.trim();
  const path = normalizeFontPath(text, home);
  if (path === "") return { raw: text, path: "", configured: false, exists: false, size: 0 };
  try {
    const st = statSync(path);
    if (!st.isFile()) return { raw: text, path, configured: true, exists: false, size: 0 };
    return { raw: text, path, configured: true, exists: true, size: st.size };
  } catch {
    return { raw: text, path, configured: true, exists: false, size: 0 };
  }
}

/**
 * 两个设置项 + 用户字体目录的合并状态（页面一张卡读一次）。
 */
export function mdFontStatus(
  regular: string,
  bold: string,
  dir: string = userFontDirOf(),
): MdFontStatus {
  return {
    userFontDir: dir,
    dirExists: existsSync(dir),
    candidates: listFontFiles(dir),
    regular: inspectFontPath(regular),
    bold: inspectFontPath(bold),
  };
}
