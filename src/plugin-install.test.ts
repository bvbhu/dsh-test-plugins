/**
 * 插件安装器单元测试（用户授权自动 bun add，见 AGENTS.md 安装硬约束）。
 *
 * 纪律：**零真实网络、零真实 bun 调用** —— 执行器全程注入假函数，只验证
 * spec 解析、目标路径计算、幂等判定与失败如实报错。临时目录用 mkdtempSync。
 */

import { existsSync, mkdtempSync, readdirSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";

import {
  installPlugin,
  parsePluginSpec,
  pluginInstallDir,
  type PluginInstallExecutor,
} from "./plugin-install.js";

/** 成功的假执行器：显式签名，才能断言调用参数（vi.fn 的零参元组拿不到 [0]）。 */
function okExecutor() {
  return vi.fn<PluginInstallExecutor>(async () => {});
}

let dir = "";

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "as-one-plugin-install-"));
});

afterEach(() => {
  rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 50 });
});

describe("parsePluginSpec", () => {
  it("github:owner/repo", () => {
    expect(parsePluginSpec("github:Johorion/magpie-dclaw")).toEqual({
      id: "Johorion-magpie-dclaw",
      addSpec: "github:Johorion/magpie-dclaw",
      kind: "github",
    });
  });

  it("github:owner/repo#ref 保留 ref", () => {
    expect(parsePluginSpec("github:bvbhu/dsh-test-plugins#dsh-as-one")).toEqual({
      id: "bvbhu-dsh-test-plugins",
      addSpec: "github:bvbhu/dsh-test-plugins#dsh-as-one",
      kind: "github",
    });
  });

  it("纯 npm 包名与 scope 包名", () => {
    expect(parsePluginSpec("magpie-scnet-proxy")).toEqual({
      id: "magpie-scnet-proxy",
      addSpec: "magpie-scnet-proxy",
      kind: "npm",
    });
    expect(parsePluginSpec("@acme/magpie-plugin")).toEqual({
      id: "acme-magpie-plugin",
      addSpec: "@acme/magpie-plugin",
      kind: "npm",
    });
  });

  it("trim 前后空白", () => {
    expect(parsePluginSpec("  github:o/r  ").addSpec).toBe("github:o/r");
  });

  it("非法 spec 明确报错（不静默）", () => {
    expect(() => parsePluginSpec("")).toThrow(/不能为空/);
    expect(() => parsePluginSpec("   ")).toThrow(/不能为空/);
    expect(() => parsePluginSpec("github:onlyowner")).toThrow(/非法插件 spec/);
    expect(() => parsePluginSpec("github:")).toThrow(/非法插件 spec/);
    expect(() => parsePluginSpec("owner/repo")).toThrow(/非法插件 spec/);
    expect(() => parsePluginSpec("../escape")).toThrow(/非法插件 spec/);
    expect(() => parsePluginSpec("a\\b")).toThrow(/非法插件 spec/);
  });
});

describe("pluginInstallDir", () => {
  it("落在 <dataDir>/plugins/<id>，不碰 profile 的 node_modules", () => {
    const parsed = parsePluginSpec("github:o/r");
    expect(pluginInstallDir("D:/data/as-one", parsed)).toBe(
      join("D:/data/as-one", "plugins", "o-r"),
    );
  });
});

describe("installPlugin", () => {
  it("首次安装：建目录、调注入执行器、写状态文件", async () => {
    const executor = okExecutor();
    const result = await installPlugin("github:o/r", dir, { executor, bunPath: "fake-bun" });
    expect(result.outcome).toBe("installed");
    expect(result.dir).toBe(join(dir, "plugins", "o-r"));
    expect(existsSync(result.dir)).toBe(true);
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]![0]).toMatchObject({ spec: "github:o/r", bunPath: "fake-bun" });
    // 只装了插件自己目录，dataDir 顶层没有 node_modules 污染。
    expect(readdirSync(dir)).toEqual(["plugins"]);
  });

  it("幂等：同 spec 再装一次给 exists 且不再执行 bun", async () => {
    const first = okExecutor();
    await installPlugin("magpie-scnet-proxy", dir, { executor: first, bunPath: "fake-bun" });
    const second = okExecutor();
    const again = await installPlugin("magpie-scnet-proxy", dir, { executor: second, bunPath: "fake-bun" });
    expect(again.outcome).toBe("exists");
    expect(first).toHaveBeenCalledTimes(1);
    expect(second).not.toHaveBeenCalled();
  });

  it("同 id 不同 ref 不算已装：重新安装", async () => {
    await installPlugin("github:o/r#v1", dir, { executor: async () => {}, bunPath: "fake-bun" });
    const executor = okExecutor();
    const result = await installPlugin("github:o/r#v2", dir, { executor, bunPath: "fake-bun" });
    expect(result.outcome).toBe("installed");
    expect(executor).toHaveBeenCalledTimes(1);
    expect(executor.mock.calls[0]![0]).toMatchObject({ spec: "github:o/r#v2" });
  });

  it("执行器失败如实抛错，且不留「已装」状态（下次仍会重装）", async () => {
    const failing = vi.fn<PluginInstallExecutor>(async () => {
      throw new Error("[plugin-install] bun add 失败（exit 1）: github:o/r");
    });
    await expect(
      installPlugin("github:o/r", dir, { executor: failing, bunPath: "fake-bun" }),
    ).rejects.toThrow(/bun add 失败/);

    // 状态文件没写 → 再装仍然走 installed，而不是被误判成 exists。
    const retry = okExecutor();
    const result = await installPlugin("github:o/r", dir, { executor: retry, bunPath: "fake-bun" });
    expect(result.outcome).toBe("installed");
    expect(retry).toHaveBeenCalledTimes(1);
  });

  it("状态文件损坏时按未安装处理（重新装，不静默失败）", async () => {
    const target = join(dir, "plugins", "o-r");
    const { mkdirSync } = await import("node:fs");
    mkdirSync(target, { recursive: true });
    writeFileSync(join(target, ".as-one-plugin.json"), "{not json", "utf8");
    const executor = okExecutor();
    const result = await installPlugin("github:o/r", dir, { executor, bunPath: "fake-bun" });
    expect(result.outcome).toBe("installed");
    expect(executor).toHaveBeenCalledTimes(1);
  });

  it("找不到 bun 时明确报错（不静默跳过安装）", async () => {
    const executor = okExecutor();
    await expect(
      installPlugin("github:o/r", dir, { executor, bunPath: null }),
    ).rejects.toThrow(/找不到 bun/);
    expect(executor).not.toHaveBeenCalled();
  });

  it("把 timeoutMs 透传给执行器", async () => {
    const executor = okExecutor();
    await installPlugin("github:o/r", dir, { executor, bunPath: "fake-bun", timeoutMs: 1234 });
    expect(executor.mock.calls[0]![0]).toMatchObject({ timeoutMs: 1234 });
  });
});
