/**
 * 提示音试听资产读取（用户 2026-12-02 报「桌面应用里无法试听」修复）。
 *
 * 背景：桌面应用 origin 是 dsh-app://app/，根相对路径 `/as-one/chime/sounds/...`
 * 在该协议下不转发 webServer 路由，浏览器 new Audio(url) 必然
 * MEDIA_ERR_SRC_NOT_SUPPORTED。改走面板 API 取字节，前端 new Blob 播放。
 *
 * builtin：只许 assets/sounds 下的纯文件名（防穿越，与 src/bot-notify-row.ts
 * :623 同款检查）；external：expandHome + 绝对路径校验（与 :646-652 同款语义）。
 * 上限 8 MiB：更大的音频不该进 IPC/base64 通道；失败消息区分原因，前端如实透出。
 *
 * IO 经 deps 注入便于单测（同 signin-candidates 的 deps 模式）；生产默认走真实 fs。
 */

import { existsSync, readFileSync, statSync } from "node:fs";
import { dirname, join } from "node:path";
import { homedir } from "node:os";
import { fileURLToPath } from "node:url";

import type { ChimeAssetRead } from "./types.js";

/** 试听资产字节上限：8 MiB（更大的音频不进 IPC/base64 通道）。 */
export const CHIME_MAX_BYTES = 8 * 1024 * 1024;

/** 扩展名 → MIME（与 src/bot-notify-row.ts:85 AUDIO_CONTENT_TYPES 同口径）。 */
export const CHIME_AUDIO_CONTENT_TYPES: Record<string, string> = {
  ".mp3": "audio/mpeg",
  ".wav": "audio/wav",
  ".ogg": "audio/ogg",
  ".m4a": "audio/mp4",
  ".flac": "audio/flac",
};

/** 注入式依赖（全部可选，缺省走真实 fs）；生产默认值见 ChimeAssetDefaults。 */
export interface ChimeAssetDeps {
  /** 内置音根目录（默认相对本模块解析到 lib/assets/sounds）。 */
  assetsDir?: string;
  readFile?: (path: string) => Buffer;
  exists?: (path: string) => boolean;
  isFile?: (path: string) => boolean;
  /** ~ 展开用的家目录（默认 homedir()）。 */
  home?: string;
}

/** 生产默认依赖（字段必填，?? 回退后类型可窄化——与 ChimeAssetDeps 分开声明）。 */
interface ChimeAssetDefaults {
  assetsDir: string;
  readFile: (path: string) => Buffer;
  exists: (path: string) => boolean;
  isFile: (path: string) => boolean;
  home: string;
}

const defaultDeps = (): ChimeAssetDefaults => ({
  assetsDir: join(dirname(fileURLToPath(import.meta.url)), "..", "assets", "sounds"),
  readFile: (path) => readFileSync(path),
  exists: (path) => existsSync(path),
  isFile: (path) => statSync(path).isFile(),
  home: homedir(),
});

/** 内置音防穿越：只允许纯文件名（空、含分隔符、含 .. 一律拒绝）。 */
export function chimeBuiltinAssetError(file: string): string | null {
  if (file === "" || file.includes("/") || file.includes("\\") || file.includes("..")) {
    return "内置音名非法";
  }
  return null;
}

/** ~ 展开：~/x → <home>/x；其余原样。 */
export function expandHomePath(p: string, home: string): string {
  return p === "~" || p.startsWith("~/") || p.startsWith("~\\") ? join(home, p.slice(2)) : p;
}

/** 绝对路径判定：/ 开头或 Windows 盘符（/ 与 C:\ 风格都收）。 */
export function isChimeAbsolutePath(p: string): boolean {
  return p.startsWith("/") || /^[a-zA-Z]:[\\/]/.test(p);
}

/** 扩展名 → MIME；未知扩展回落 octet-stream（播放端会如实报错）。 */
export function chimeMimeOf(file: string): string {
  return CHIME_AUDIO_CONTENT_TYPES[file.slice(file.lastIndexOf("."))] ?? "application/octet-stream";
}

/** 读取提示音试听资产；失败消息区分「文件不存在」「超过 8 MiB」「路径非法」。 */
export function readChimeAsset(
  arg: { kind: "builtin" | "external"; value: string },
  deps: ChimeAssetDeps = defaultDeps(),
): ChimeAssetRead {
  // 先在局部变量解析全部 deps（TS 不会窄化可参数对象的属性，?? 每处重算既慢又报类型错）。
  const d = deps ?? defaultDeps();
  const read = d.readFile ?? defaultDeps().readFile;
  const exists = d.exists ?? defaultDeps().exists;
  const isFile = d.isFile ?? defaultDeps().isFile;
  const home = d.home ?? defaultDeps().home;
  const assetsDir = d.assetsDir ?? defaultDeps().assetsDir;
  const reject = (message: string): ChimeAssetRead => ({ ok: false, message });

  try {
    if (arg.kind === "builtin") {
      const file = arg.value;
      const traversal = chimeBuiltinAssetError(file);
      if (traversal !== null) return reject(traversal);
      const full = join(assetsDir, file);
      if (!exists(full) || !isFile(full)) return reject(`内置音「${file}」不存在`);
      const buf = read(full);
      if (buf.length > CHIME_MAX_BYTES) return reject(`内置音「${file}」超过 8 MiB`);
      return { ok: true, mime: chimeMimeOf(file), bytes: buf.length, base64: buf.toString("base64") };
    }
    const raw = arg.value.trim();
    if (raw === "") return reject("请填写音频文件路径");
    const full = expandHomePath(raw, home);
    if (!isChimeAbsolutePath(full)) return reject("音频路径必须是绝对路径或 ~ 开头");
    if (!exists(full) || !isFile(full)) return reject(`音频文件不存在：${raw}`);
    const buf = read(full);
    if (buf.length > CHIME_MAX_BYTES) return reject(`音频文件超过 8 MiB：${raw}`);
    return { ok: true, mime: chimeMimeOf(full), bytes: buf.length, base64: buf.toString("base64") };
  } catch {
    return reject("读取音频文件失败");
  }
}
