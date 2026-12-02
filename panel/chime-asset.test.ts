import { mkdtempSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, describe, expect, it } from "vitest";

import {
  CHIME_MAX_BYTES,
  chimeBuiltinAssetError,
  chimeMimeOf,
  expandHomePath,
  isChimeAbsolutePath,
  readChimeAsset,
  type ChimeAssetDeps,
} from "./chime-asset.js";

const temps: string[] = [];

function makeAssetsDir(): string {
  const dir = mkdtempSync(join(tmpdir(), "as-one-chime-asset-"));
  temps.push(dir);
  return dir;
}

afterEach(() => {
  temps.length = 0;
});

/** 测试家目录：win32 上 node:path.join 产出反斜杠绝对路径（盘符开头），
 *  与生产 expandHomePath(home) 的产物同口径，避免平台相关断言。 */
const TEST_HOME = process.platform === "win32" ? "C:\\Users\\test-user" : "/home/test-user";

function depsFor(assetsDir: string, files: Record<string, Buffer>): ChimeAssetDeps {
  return {
    assetsDir,
    readFile: (p) => files[p] ?? Buffer.alloc(0),
    exists: (p) => p in files,
    isFile: (p) => p in files,
    home: TEST_HOME,
  };
}

describe("readChimeAsset (用户 2026-12-02 桌面试听修复)", () => {
  it("builtin 成功：返回 mime、字节数与 base64", () => {
    const dir = makeAssetsDir();
    const full = join(dir, "chime-done.mp3");
    const buf = Buffer.from("ID3 fake-mp3-bytes");
    const deps = depsFor(dir, { [full]: buf });
    const res = readChimeAsset({ kind: "builtin", value: "chime-done.mp3" }, deps);
    expect(res).toEqual({ ok: true, mime: "audio/mpeg", bytes: buf.length, base64: buf.toString("base64") });
  });

  it("builtin 防穿越：路径分隔符与 .. 一律拒绝", () => {
    const dir = makeAssetsDir();
    const deps = depsFor(dir, {});
    for (const bad of ["../escape.mp3", "sub/inner.mp3", "a\\b.mp3", "", ".."]) {
      expect(readChimeAsset({ kind: "builtin", value: bad }, deps)).toEqual({ ok: false, message: "内置音名非法" });
    }
    expect(chimeBuiltinAssetError("../x.mp3")).toBe("内置音名非法");
    expect(chimeBuiltinAssetError("ok.mp3")).toBeNull();
  });

  it("builtin 文件不存在：消息区分原因", () => {
    const dir = makeAssetsDir();
    const res = readChimeAsset({ kind: "builtin", value: "missing.mp3" }, depsFor(dir, {}));
    expect(res).toEqual({ ok: false, message: "内置音「missing.mp3」不存在" });
  });

  it("builtin 超过 8 MiB：拒绝并说明上限", () => {
    const dir = makeAssetsDir();
    const full = join(dir, "big.wav");
    const deps = depsFor(dir, { [full]: Buffer.alloc(CHIME_MAX_BYTES + 1) });
    const res = readChimeAsset({ kind: "builtin", value: "big.wav" }, deps);
    expect(res).toEqual({ ok: false, message: "内置音「big.wav」超过 8 MiB" });
  });

  it("external 相对路径拒绝：必须先 expandHome 或绝对路径", () => {
    const res = readChimeAsset({ kind: "external", value: "relative/song.mp3" });
    expect(res).toEqual({ ok: false, message: "音频路径必须是绝对路径或 ~ 开头" });
  });

  it("external 空值拒绝", () => {
    expect(readChimeAsset({ kind: "external", value: "   " })).toEqual({ ok: false, message: "请填写音频文件路径" });
  });

  it("external ~ 展开后按绝对路径读取成功", () => {
    // win32 上 join 用反斜杠，期望值与展开结果都必须走 node:path 同一口径。
    const full = join(TEST_HOME, "music", "song.mp3");
    const buf = Buffer.from("fake-mp3");
    const deps = depsFor("", { [full]: buf });
    const res = readChimeAsset({ kind: "external", value: "~/music/song.mp3" }, deps);
    expect(res).toEqual({ ok: true, mime: "audio/mpeg", bytes: buf.length, base64: buf.toString("base64") });
  });

  it("external 绝对路径读取成功（Windows 盘符同样收）", () => {
    expect(isChimeAbsolutePath("C:\\music\\song.mp3")).toBe(true);
    expect(isChimeAbsolutePath("/music/song.mp3")).toBe(true);
    expect(isChimeAbsolutePath("music/song.mp3")).toBe(false);
    const full = "C:\\music\\song.mp3";
    const buf = Buffer.from("fake-mp3");
    const deps = depsFor("", { [full]: buf });
    const res = readChimeAsset({ kind: "external", value: full }, deps);
    expect(res.ok).toBe(true);
  });

  it("external 文件不存在：消息带原路径", () => {
    const res = readChimeAsset({ kind: "external", value: "/nope/missing.mp3" });
    expect(res).toEqual({ ok: false, message: "音频文件不存在：/nope/missing.mp3" });
  });

  it("external 超过 8 MiB：拒绝并说明上限", () => {
    const full = "/home/test-user/big.mp3";
    const deps = depsFor("", { [full]: Buffer.alloc(CHIME_MAX_BYTES + 1) });
    const res = readChimeAsset({ kind: "external", value: full }, deps);
    expect(res).toEqual({ ok: false, message: "音频文件超过 8 MiB：/home/test-user/big.mp3" });
  });

  it("未知扩展回落 octet-stream；MIME 表覆盖常见音频", () => {
    expect(chimeMimeOf("song.xyz")).toBe("application/octet-stream");
    expect(chimeMimeOf("a.mp3")).toBe("audio/mpeg");
    expect(chimeMimeOf("a.wav")).toBe("audio/wav");
    expect(chimeMimeOf("a.flac")).toBe("audio/flac");
    expect(expandHomePath("~/x", "/home/u")).toBe(join("/home/u", "x"));
    expect(expandHomePath("x", "/home/u")).toBe("x");
  });
});
