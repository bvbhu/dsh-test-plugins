/**
 * Yunzai 运行目录默认值（2026-12-05 修正）。
 *
 * 为什么值得单独钉住：默认值曾经写死 `D:\projects\bot\yunzai-qqbot\app` —— 那是
 * 2026-11-30 目录迁移**之前**的老位置。迁移后运行目录统一在 `~/.as-one/runtimes/`
 * 下，库里存的值也已是新路径；只有「缺键播种」和「换新机器」两条路会用到默认值。
 * 如果默认值一直指向老目录，那两条路都会静默指向一个不再维护的目录 —— 签到不报错、
 * 就是不干活，最难查。
 *
 * 这里不测「路径字符串恰好等于什么」（用户可以把数据目录搬走），只测口径：
 * `AS_ONE_HOME` 优先、否则 `<homedir>/.as-one`，末段恒为 `runtimes/yunzai/app`。
 */
import { describe, expect, it } from "vitest";
import { homedir } from "node:os";
import { join } from "node:path";
import { defaultYunzaiDir } from "./bot-mhy-row.js";

describe("defaultYunzaiDir", () => {
  it("未设 AS_ONE_HOME → <homedir>/.as-one/runtimes/yunzai/app", () => {
    const dir = defaultYunzaiDir({} as NodeJS.ProcessEnv);
    expect(dir).toBe(join(homedir(), ".as-one", "runtimes", "yunzai", "app"));
  });

  it("AS_ONE_HOME 非空 → 跟随它（用户搬数据目录时不能写死 homedir）", () => {
    const dir = defaultYunzaiDir({ AS_ONE_HOME: "E:\\my-as-one" } as NodeJS.ProcessEnv);
    expect(dir).toBe(join("E:\\my-as-one", "runtimes", "yunzai", "app"));
  });

  it("AS_ONE_HOME 为空白 → 当没设，回落 homedir", () => {
    const dir = defaultYunzaiDir({ AS_ONE_HOME: "   " } as NodeJS.ProcessEnv);
    expect(dir).toBe(join(homedir(), ".as-one", "runtimes", "yunzai", "app"));
  });

  it("回归钉子：默认值不再指向迁移前的老目录", () => {
    const dir = defaultYunzaiDir({} as NodeJS.ProcessEnv);
    // 老路径 D:\projects\bot\yunzai-qqbot\app 是 2026-11-30 迁移前的位置，
    // 现在只作归档（docs/ 与 D:\projects\bot 下），不该再是运行默认值。
    expect(dir).not.toContain("yunzai-qqbot");
    expect(dir).toContain("runtimes");
  });
});
