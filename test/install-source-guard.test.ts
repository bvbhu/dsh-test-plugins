import { describe, expect, it } from "vitest";
import { execFileSync } from "node:child_process";
import { join } from "node:path";

/** 用户 2026-11-29 定案：只从远程安装/更新，不链接开发目录。 */
const SCRIPT = join(process.cwd(), "scripts", "check-install-source.mjs");

function run(args: string[]): { status: number; output: string } {
  try {
    const output = execFileSync(process.execPath, [SCRIPT, ...args], { encoding: "utf8" });
    return { status: 0, output };
  } catch (err) {
    const e = err as { status?: number; stdout?: string; stderr?: string };
    return { status: e.status ?? -1, output: `${e.stdout ?? ""}${e.stderr ?? ""}` };
  }
}

describe("check-install-source.mjs：只从远程安装/更新", () => {
  it("远程源允许（退出码 0）", () => {
    const r = run(["github:bvbhu/dsh-test-plugins#dsh-as-one"]);
    expect(r.status).toBe(0);
    expect(r.output).toMatch(/远程源允许/);
  });

  it.each([
    "D:\\projects\\as-one",
    "file:///D:/projects/as-one",
    "./as-one",
    "../as-one",
    "/home/me/as-one",
  ])("本地路径 %s 拒绝（退出码 1）", (src) => {
    const r = run([src]);
    expect(r.status).toBe(1);
    expect(r.output).toMatch(/本地路径源被禁止/);
  });

  it("未知源拒绝", () => {
    const r = run(["npm:as-one"]);
    expect(r.status).toBe(1);
  });

  it("--self 校验仓库 repository 是远程源", () => {
    const r = run(["--self"]);
    expect(r.status).toBe(0);
  });
});
