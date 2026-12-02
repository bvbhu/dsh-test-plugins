/**
 * scripts/update-as-one.mjs 回归（task-48，plugin-update 发现安装态污染）：
 * 旧 replaceInstalled() 复制「仓库根目录所有普通文件」，被 .gitignore 忽略的
 * `.tmp-agent-list.cjs` / `.tmp-probe-out.txt` 等 scratch 过得了洁净守卫，
 * 却随同步进了安装态。
 *
 * 钉住：
 * 1. 根目录复制白名单来自 package.json.files（动态读）+ package.json 自身；
 * 2. scratch 不被复制，且镜像后定向清理安装态根目录历史 .tmp*；
 * 3. 清理只删根目录普通文件，不递归、不碰 lib/ 内容；
 * 4. 自检能发现残留并失败；
 * 5. import 脚本不会误跑主流程（测试用纯函数，绝不真跑安装态操作）。
 */
import { cpSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, expect, it } from "vitest";

// 构建脚本 ESM 无内联类型：scripts/update-as-one.d.mts 提供最小签名镜像。
import {
  mirrorInstalled,
  rootEntriesToMirror,
  scratchFilesOf,
  scratchResidueCheck,
} from "../scripts/update-as-one.mjs";

const temps: string[] = [];

function mktemp(prefix: string): string {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  temps.push(dir);
  return dir;
}

function mkRepo(): { repo: string; installed: string } {
  const root = mktemp("as-one-update-");
  const repo = join(root, "repo");
  const installed = join(root, "installed");
  mkdirSync(repo);
  mkdirSync(installed);
  writeFileSync(
    join(repo, "package.json"),
    JSON.stringify({ name: "@bvbhu/as-one", files: ["lib", "locale", "cordis.patch.yml", "README.md", "DETAILS.md"] }),
    "utf8",
  );
  // files 里声明的目录与普通文件
  mkdirSync(join(repo, "lib"));
  writeFileSync(join(repo, "lib", "index.js"), "export const name = 'as-one';", "utf8");
  mkdirSync(join(repo, "locale"));
  writeFileSync(join(repo, "locale", "zh.json"), "{}", "utf8");
  writeFileSync(join(repo, "cordis.patch.yml"), "patch: true\n", "utf8");
  writeFileSync(join(repo, "README.md"), "# as-one\n", "utf8");
  // DETAILS.md 故意缺失 —— 白名单里不存在就跳过，不报错。
  // assets/ 不在 files 里，但用户 m07165 定案要随包分发。
  mkdirSync(join(repo, "assets"));
  writeFileSync(join(repo, "assets", "chime.wav"), "RIFF", "utf8");
  // scratch：被 .gitignore 忽略的临时文件，绝不能进安装态。
  writeFileSync(join(repo, ".tmp-agent-list.cjs"), "scratch", "utf8");
  writeFileSync(join(repo, ".tmp-probe-out.txt"), "scratch", "utf8");
  // 与白名单无关的仓库文件（测试脚本 / 配置）——不该被复制。
  writeFileSync(join(repo, "vitest.config.ts"), "export default {}", "utf8");
  writeFileSync(join(repo, "AGENTS.md"), "# agents\n", "utf8");
  return { repo, installed };
}

/** 依赖注入：用 fs.cpSync 替 robocopy 目录镜像（Linux/macOS 也能跑）。 */
const mirror = (src: string, dest: string) => cpSync(src, dest, { recursive: true });

function cleanup(): void {
  for (const dir of temps.splice(0)) rmSync(dir, { recursive: true, force: true });
}

describe("update-as-one 安装态同步白名单与 scratch 清理（task-48）", () => {
  it("import 脚本不触发主流程（纯函数可测，不会碰真实安装态）", () => {
    // 上面的 import 若误跑 main()，会走 ensureRepoReady() 并尝试 git/status 或 process.exit；
    // 能执行到本断言即证明 import guard 生效。
    expect(typeof mirrorInstalled).toBe("function");
    expect(typeof scratchResidueCheck).toBe("function");
  });

  it("rootEntriesToMirror 从 package.json.files 动态读白名单 + package.json", () => {
    const { repo } = mkRepo();
    expect(rootEntriesToMirror(repo).sort()).toEqual(
      ["package.json", "lib", "locale", "cordis.patch.yml", "README.md", "DETAILS.md"].sort(),
    );
    // files 改了脚本自动跟随（不写死）。
    writeFileSync(join(repo, "package.json"), JSON.stringify({ files: ["lib", "newdir"] }), "utf8");
    expect(rootEntriesToMirror(repo).sort()).toEqual(["package.json", "lib", "newdir"].sort());
    cleanup();
  });

  it("mirrorInstalled 只复制白名单项 + assets，跳过 scratch 与无关文件", () => {
    const { repo, installed } = mkRepo();
    const logs: string[] = [];
    mirrorInstalled(repo, installed, { mirror, log: (s: string) => logs.push(s) });

    // 白名单项 + assets 到位
    expect(readFileSync(join(installed, "package.json"), "utf8")).toContain("@bvbhu/as-one");
    expect(readFileSync(join(installed, "lib", "index.js"), "utf8")).toContain("as-one");
    expect(readFileSync(join(installed, "locale", "zh.json"), "utf8")).toBe("{}");
    expect(readFileSync(join(installed, "cordis.patch.yml"), "utf8")).toContain("patch");
    expect(readFileSync(join(installed, "README.md"), "utf8")).toContain("# as-one");
    expect(readFileSync(join(installed, "assets", "chime.wav"), "utf8")).toBe("RIFF");
    // 缺失的 DETAILS.md 跳过、不报错（上面没抛异常即为证）。
    // scratch / 无关文件没被带进安装态
    expect(scratchFilesOf(installed)).toEqual([]);
    expect(() => readFileSync(join(installed, ".tmp-agent-list.cjs"))).toThrow();
    expect(() => readFileSync(join(installed, "vitest.config.ts"))).toThrow();
    expect(() => readFileSync(join(installed, "AGENTS.md"))).toThrow();
    expect(logs.some((l) => l.includes("无 scratch 残留"))).toBe(true);
    cleanup();
  });

  it("定向清理只删安装态根目录 .tmp* 文件，不递归、不碰 lib 内容", () => {
    const { repo, installed } = mkRepo();
    // 安装态里已有历史残留（污染past）：根目录两个 .tmp*，以及 lib 下的 .tmp*（绝不能删）。
    mkdirSync(join(installed, "lib"));
    writeFileSync(join(installed, "lib", "index.js"), "old", "utf8");
    writeFileSync(join(installed, "lib", ".tmp-keep.js"), "keep", "utf8");
    writeFileSync(join(installed, ".tmp-agent-list.cjs"), "old scratch", "utf8");
    writeFileSync(join(installed, ".tmp-probe-out.txt"), "old scratch", "utf8");

    const logs: string[] = [];
    mirrorInstalled(repo, installed, { mirror, log: (s: string) => logs.push(s) });

    // 根目录 scratch 被删且打日志
    expect(scratchFilesOf(installed)).toEqual([]);
    expect(logs.some((l) => l.includes("清理 scratch：.tmp-agent-list.cjs"))).toBe(true);
    expect(logs.some((l) => l.includes("清理 scratch：.tmp-probe-out.txt"))).toBe(true);
    // lib 整体镜像覆盖，且 lib 下的 .tmp-keep.js 是源侧产物、不是清理目标（清理不递归）。
    expect(readFileSync(join(installed, "lib", "index.js"), "utf8")).toContain("as-one");
    expect(readFileSync(join(installed, "lib", ".tmp-keep.js"), "utf8")).toBe("keep");
    cleanup();
  });

  it("scratchResidueCheck 发现残留则失败并列出，干净则通过", () => {
    const { installed } = mkRepo();
    const says: string[] = [];
    let failed = 0;
    expect(
      scratchResidueCheck(installed, {
        say: (s: string) => says.push(s),
        failed: () => { failed++; },
      }),
    ).toBe(true);
    expect(failed).toBe(0);
    expect(says.some((s) => s.includes("ALL_OK"))).toBe(true);

    writeFileSync(join(installed, ".tmp-left.cjs"), "residual", "utf8");
    expect(
      scratchResidueCheck(installed, {
        say: (s: string) => says.push(s),
        failed: () => { failed++; },
      }),
    ).toBe(false);
    expect(failed).toBe(1);
    expect(says.some((s) => s.includes(".tmp-left.cjs"))).toBe(true);
    cleanup();
  });
});
