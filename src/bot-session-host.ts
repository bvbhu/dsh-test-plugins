/**
 * 宿主侧一键创建 DSH 会话 —— 纯逻辑层（用户 m03784/m04053 定案）。
 *
 * 为什么单独一个文件：DSH 0.2.2-rc.5 的真实 API 与旧假设不同 ——
 * `agents.createSession` 只收 {cwd, agentPreset?}，没有 title，也没有工作区
 * 挂载；标题要创建后走 `sessionController.rename`，工作区要创建时传
 * `workspaceId`（真实 id 来自 `workspaceRegistry.list()`，不是磁盘扫描）。
 * 这一层把「位置 → 真实 DSH 调用」的映射收拢，宿主（src/index.ts）只负责
 * 把 ctx 服务包成 deps，panel-host 只负责绑定 —— 行与逻辑都不互相 import。
 */

import { resolve } from "node:path";

/** 真实 DSH 工作区条目（workspaceRegistry.list() 投影）。 */
export interface BotWorkspaceEntry {
  /** workspaceRegistry 的真实 id（DSH create 的 workspaceId）。 */
  id: string;
  /** 展示名（registry Workspace.title）。 */
  name: string;
  /** 规范化目录路径（realpath）。 */
  path: string;
}

/**
 * registry 列表元素的宿主时代形状（窄口，只读本模块用到的字段）。
 *
 * DSH 0.3：Workspace 直接带 `path`（realpath 规范路径）。
 * DSH 0.4（workspace 存储域 v3）：`Workspace.path` 被移除，改由
 * `defaultEnvironmentId` + `registry.environments.mainDirectory(id)` 读主目录
 * （升级指南 v0.4.0-alpha.1/workspace-environment）。两种字段都做成可选，
 * 运行时给了哪个用哪个。
 */
export interface HostWorkspaceShape {
  id: string;
  title: string;
  /** 0.3 的直接路径；0.4 下不存在（若运行时仍带则兼容优先）。 */
  path?: string;
  /** 0.4 的默认环境 id。 */
  defaultEnvironmentId?: string;
}

/** environments 服务窄口（0.4 的 EnvironmentStore.mainDirectory）。0.3 下没有该属性。 */
export interface HostEnvironmentsShape {
  mainDirectory?(id: string): string;
}

/**
 * 工作区主目录解析（0.3/0.4 双兼容，不抛）：
 * 1. 优先 `ws.path`（0.3 有；0.4 运行时若仍带该属性也兼容）；
 * 2. 否则 `environments.mainDirectory(ws.defaultEnvironmentId)`（0.4 读法）；
 * 3. 两者都取不到 → `undefined`（调用方跳过该条目），绝不抛错。
 *
 * 为什么不抛：0.3 宿主没有 `environments` 属性、0.4 主目录取不到（环境记录
 * 缺失）都不该让整个工作区列表/路径解析崩掉 —— 跳过一条劣化数据即可。
 */
export function workspaceMainDirectoryOf(
  ws: HostWorkspaceShape,
  environments?: HostEnvironmentsShape,
): string | undefined {
  const direct = typeof ws.path === "string" ? ws.path.trim() : "";
  if (direct !== "") return direct;
  const envId = ws.defaultEnvironmentId;
  if (typeof envId === "string" && envId !== "" && environments && typeof environments.mainDirectory === "function") {
    try {
      const dir = environments.mainDirectory(envId);
      if (typeof dir === "string" && dir.trim() !== "") return dir;
    } catch {
      // 0.3 下无 environments / 0.4 下环境记录缺失或主目录取不到 → 跳过该条。
    }
  }
  return undefined;
}

/**
 * registry.list() → BotWorkspaceEntry[]（0.3/0.4 双兼容）。
 * 主目录取不到的条目**跳过**（不抛、不冒充）——0.4 下整列都取不到时返回空表，
 * 调用方按「工作区能力不可用」如实报错（createBotSessionViaHost 已有该分支）。
 */
export function listWorkspaceEntries(
  list: () => HostWorkspaceShape[],
  environments?: HostEnvironmentsShape,
): BotWorkspaceEntry[] {
  const out: BotWorkspaceEntry[] = [];
  for (const ws of list()) {
    const path = workspaceMainDirectoryOf(ws, environments);
    if (path === undefined) continue;
    out.push({ id: ws.id, name: ws.title, path });
  }
  return out;
}

/** 宿主注入的 DSH 会话服务窄口（与具体宿主服务一一对应，便于测试替身）。 */
export interface HostSessionDeps {
  /**
   * sessionController.create：{workspaceId?} 与 {cwd} 互斥二选一。
   * agentPreset 是**预设 id 字符串**（用户 2026-12-04 m25000 定案：QQ 侧用 `"bot"`，
   * 不是行 id `preset-bot`）；缺省不传 = 走宿主默认预设。
   */
  createSession?: (a: { workspaceId?: string; cwd?: string; agentPreset?: string }) => Promise<{ ok: boolean; sessionId?: string; error?: string }>;
  /** sessionController.rename：创建后设置标题。 */
  renameSession?: (a: { sessionId: string; title: string }) => Promise<{ ok: boolean; error?: string }>;
  /**
   * sessionController.selectModel：普通会话（根会话）的模型切换。
   * bot-chat 自动建的是根会话，原生口可用（2026-12-14：子代理专用机制移除后
   * bot.chat.default_model 的应用改走这里）。
   */
  selectModel?: (a: { sessionId: string; provider: string; model: string }) => Promise<{ ok: boolean; error?: string }>;
  /** workspaceRegistry：按规范化路径解析真实工作区条目。 */
  findWorkspaceByPath?: (path: string) => BotWorkspaceEntry | undefined;
}

export interface HostSessionCreateArgs {
  location: { kind: "workspace" | "cwd"; path: string; workspaceId?: string };
  title?: string;
  /**
   * 预设 id（DSH `agents.createSession` 的 `agentPreset`）：用户 2026-12-04 m25000
   * 定案 QQ 侧统一 `"bot"`。缺省不传，保持旧行为。
   */
  agentPreset?: string;
}

export interface HostSessionCreateResult {
  ok: boolean;
  sessionId?: string;
  error?: string;
  /** 创建成功但标题设置失败：如实保留真实 sessionId 并给出警告。 */
  warning?: string;
}

/**
 * 经真实 DSH API 创建会话：
 * - workspace 位置 → 解析真实 registry 条目 → createSession({workspaceId})，
 *   不传 cwd（工作区分支由 DSH 自行处理挂载）；
 * - cwd 位置 → createSession({cwd})，绝不冒充工作区；
 * - agentPreset 非空 → 一起下发（用户 m25000 定案：QQ 侧会话统一预设 `"bot"`）；
 *   空/缺省 → 不带该字段，保持旧行为；
 * - 标题非空 → 创建成功后 rename；rename 失败只降级为 warning，不丢会话。
 *
 * 能力缺失（sessionController/workspaceRegistry 未注入）如实报错，绝不假成功。
 */
export async function createBotSessionViaHost(
	a: HostSessionCreateArgs,
	deps: HostSessionDeps,
): Promise<HostSessionCreateResult> {
	if (!deps.createSession) {
		return { ok: false, error: "会话创建能力不可用：宿主未注入 sessionController" };
	}
	// 必须先判空再 resolve：resolve("") 会落到进程 cwd，空路径守卫会被绕过。
	const rawPath = String(a.location?.path ?? "").trim();
	if (rawPath === "") return { ok: false, error: "请选择会话位置（必须指定已有目录）" };
	const expanded = resolve(rawPath);
	// 预设 id 归一：空串/空白 = 不传（保持旧行为）。
	const preset = String(a.agentPreset ?? "").trim();

	let workspaceId: string | undefined;
	if (a.location?.kind === "workspace") {
		// 调用方已带真实 registry id（UI 从列表选择时带上）→ 直接使用；
		// 否则按规范化路径从 registry 解析。两条路都不允许磁盘扫描冒充。
		if (a.location.workspaceId) {
			workspaceId = a.location.workspaceId;
		} else {
			if (!deps.findWorkspaceByPath) {
				return { ok: false, error: "工作区能力不可用：宿主未注入 workspaceRegistry，不能创建工作区会话" };
			}
			const entry = deps.findWorkspaceByPath(expanded);
			if (!entry) {
				return { ok: false, error: `该路径不在真实 DSH 工作区列表中：${expanded}，请从候选项选择` };
			}
			workspaceId = entry.id;
		}
	}

	const created = await deps.createSession(
		workspaceId !== undefined
			? { workspaceId, ...(preset !== "" ? { agentPreset: preset } : {}) }
			: { cwd: expanded, ...(preset !== "" ? { agentPreset: preset } : {}) },
	);
	if (!created.ok || !created.sessionId) return created;

	const title = String(a.title ?? "").trim();
	if (title !== "" && deps.renameSession) {
		try {
			const renamed = await deps.renameSession({ sessionId: created.sessionId, title });
			if (!renamed.ok) {
				return {
					...created,
					warning: `会话已创建，但标题设置失败：${renamed.error ?? "未知原因"}（真实会话 ${created.sessionId} 已保留）`,
				};
			}
		} catch (err) {
			// rename 抛错也不丢会话：真实 sessionId 必须交给调用方记录。
			return {
				...created,
				warning: `会话已创建，但标题设置异常：${err instanceof Error ? err.message : String(err)}（真实会话 ${created.sessionId} 已保留）`,
			};
		}
	}
	return created;
}
