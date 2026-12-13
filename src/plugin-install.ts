/**
 * magpie 风格插件安装器（`magpie plugin add github:owner/repo` 的 as-one 等价物）。
 *
 * 为什么单独成行：AGENTS.md 硬约束「as-one 只从远程安装、不链接开发目录」，
 * 插件依赖必须装进 `<dataDir>/plugins/<id>/` 自己的 node_modules，**绝不**装进
 * DSH profile 的 node_modules（会污染宿主依赖闭包）。用户已授权自动 `bun add`。
 *
 * 边界：本模块是宿主装配层，只做「解析 spec → 算目标路径 → 调注入的执行器
 * 跑 bun add」。没有网络 IO、没有子进程调用（默认执行器除外），便于测试注入。
 * `rt.dataDir` 的来源见 src/setup.ts（options.dataDir ?? dirname(dbPath)）与
 * src/core-row.ts（默认 ~/.as-one）。
 */

import { existsSync, mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { findBunExecutable } from "./plugin-bun-host.js";

/** 安装器注入的执行器签名：默认走 child_process，测试注入假函数（零真实 bun/网络）。 */
export type PluginInstallExecutor = (args: {
  cwd: string;
  bunPath: string;
  spec: string;
  timeoutMs: number;
}) => Promise<void>;

/** 解析后的插件 spec（三种形态）。 */
export interface ParsedPluginSpec {
  /** 安装目录名（github 用 owner-repo，npm 包名去掉 scope 前缀的斜杠）。 */
  id: string;
  /** 传给 `bun add` 的 spec（原样，含 #ref）。 */
  addSpec: string;
  /** 来源类别，回执/日志用。 */
  kind: "github" | "npm";
}

const GH_SPEC = /^github:([A-Za-z0-9_.-]+)\/([A-Za-z0-9_.-]+)(?:#([A-Za-z0-9_./-]+))?$/;
/** npm 包名：合法 scope 包或普通包；不带 @ 前缀的 @scope/name 也要能识别。 */
const NPM_SPEC = /^(?:@[a-z0-9][a-z0-9._-]*\/)?[a-z0-9][a-z0-9._-]*$/i;

/**
 * 解析三种 spec：github:owner/repo、github:owner/repo#ref、纯 npm 包名。
 * 非法 spec 抛明确错误（不静默）；id 只用来拼目录名，不允许路径分隔符。
 */
export function parsePluginSpec(raw: string): ParsedPluginSpec {
  const spec = raw.trim();
  if (!spec) throw new Error("[plugin-install] 插件 spec 不能为空");

  const gh = GH_SPEC.exec(spec);
  if (gh !== null) {
    const owner = gh[1]!;
    const repo = gh[2]!;
    const ref = gh[3];
    const name = `${owner}-${repo}`;
    return {
      id: name,
      addSpec: `github:${owner}/${repo}${ref ? `#${ref}` : ""}`,
      kind: "github",
    };
  }

  // ⚠️ 不能一律拒 "/"：scope 包 @acme/name 本身就带一个斜杠。先放行合法 npm
  // 形状，剩下的才判非法（owner/repo、路径穿越 a\b 都在 NPM_SPEC 之外）。
  if (spec.startsWith("github:")) {
    throw new Error(`[plugin-install] 非法插件 spec（github 必须是 github:owner/repo[#ref]）: ${spec}`);
  }
  if (!NPM_SPEC.test(spec)) {
    throw new Error(`[plugin-install] 非法插件 spec（只接受 github:owner/repo 或 npm 包名）: ${spec}`);
  }
  // scope 包 @scope/name → id 用 scope-name（不含 @，避免目录名带特殊字符）。
  return { id: spec.replace(/^@/, "").replace(/\//g, "-"), addSpec: spec, kind: "npm" };
}

/** 安装目标目录：<dataDir>/plugins/<id>/（不进 DSH profile 的 node_modules）。 */
export function pluginInstallDir(dataDir: string, spec: ParsedPluginSpec): string {
  return join(dataDir, "plugins", spec.id);
}

/** 安装结果（如实回 message，失败不静默）。 */
export interface PluginInstallResult {
  id: string;
  dir: string;
  spec: string;
  /** `exists` = 已安装且 spec 一致；`installed` = 本次新装。 */
  outcome: "installed" | "exists";
}

/** 安装状态文件：记录上次装的 spec，幂等判定用（不写 DB，不引入第二真源）。 */
const STATE_FILE = ".as-one-plugin.json";

function statePath(dir: string): string {
  return join(dir, STATE_FILE);
}

function readState(dir: string): { spec?: string } | null {
  const p = statePath(dir);
  if (!existsSync(p)) return null;
  try {
    const value: unknown = JSON.parse(readFileSync(p, "utf8"));
    if (value && typeof value === "object" && typeof (value as { spec?: unknown }).spec === "string") {
      return { spec: (value as { spec: string }).spec };
    }
  } catch {
    // 状态文件损坏：当作未安装，重新安装覆盖（比静默失败更可诊断）。
  }
  return null;
}

/** 默认执行器：在插件目录里跑 `bun add <spec>`，超时 → 抛错（如实回执）。 */
const defaultExecutor: PluginInstallExecutor = async ({ cwd, bunPath, spec, timeoutMs }) => {
  const { spawn } = await import("node:child_process");
  await new Promise<void>((resolve, reject) => {
    const child = spawn(bunPath, ["add", spec], {
      cwd,
      windowsHide: true,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stderr = "";
    child.stderr?.on("data", (chunk: Buffer) => {
      stderr += chunk.toString("utf8");
    });
    const timer = setTimeout(() => {
      child.kill();
      reject(new Error(`[plugin-install] bun add 超时（${timeoutMs}ms）: ${spec}`));
    }, timeoutMs);
    child.on("error", (err) => {
      clearTimeout(timer);
      reject(new Error(`[plugin-install] 无法启动 bun: ${err.message}`));
    });
    child.on("close", (code) => {
      clearTimeout(timer);
      if (code === 0) resolve();
      else reject(new Error(`[plugin-install] bun add 失败（exit ${code}）: ${spec}${stderr ? `；stderr: ${stderr.trim().slice(0, 400)}` : ""}`));
    });
  });
};

/**
 * 安装插件。幂等：目标目录已有同 spec 的状态文件时返回 `exists`，不重复跑 bun。
 *
 * @param rawSpec   github:owner/repo[#ref] 或 npm 包名
 * @param dataDir   as-one 数据目录（rt.dataDir）
 * @param opts.executor  注入执行器（测试假函数；默认 child_process + bun add）
 * @param opts.bunPath   默认执行器用的 bun（默认 findBunExecutable()）
 * @param opts.timeoutMs 超时毫秒（默认 120000，与 magpie 的拉包量级一致）
 */
export async function installPlugin(
  rawSpec: string,
  dataDir: string,
  opts: {
    executor?: PluginInstallExecutor;
    /** 显式 bun 路径；undefined = 自动查找，null = 明确不提供（测试用）。 */
    bunPath?: string | null;
    timeoutMs?: number;
  } = {},
): Promise<PluginInstallResult> {
  const parsed = parsePluginSpec(rawSpec);
  const dir = pluginInstallDir(dataDir, parsed);
  const state = readState(dir);
  if (state?.spec === parsed.addSpec) {
    return { id: parsed.id, dir, spec: parsed.addSpec, outcome: "exists" };
  }

  // `bunPath: null` 表示「明确不提供」，用于测试跳过自动探测；undefined = 自动查找。
  const bunPath = opts.bunPath === null ? null : (opts.bunPath ?? findBunExecutable());
  if (!bunPath) {
    throw new Error("[plugin-install] 本机找不到 bun 可执行文件（可用 AS_ONE_BUN 指定路径）");
  }

  mkdirSync(dir, { recursive: true });
  const executor = opts.executor ?? defaultExecutor;
  await executor({ cwd: dir, bunPath, spec: parsed.addSpec, timeoutMs: opts.timeoutMs ?? 120000 });

  // 状态文件在安装成功后才写：失败不留「已装」假象（如实回 message）。
  writeFileSync(statePath(dir), JSON.stringify({ spec: parsed.addSpec }), "utf8");
  return { id: parsed.id, dir, spec: parsed.addSpec, outcome: "installed" };
}
