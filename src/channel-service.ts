/**
 * 渠道子组件服务形状 —— 各渠道行各自 provide、网关核心按名取用的**唯一跨行通道**。
 *
 * 单独成模块而不是放进某个行文件:行与行之间禁止互相 import(R1 规则,
 * 见 docs/plugin-bundle-plan.md),而网关核心行与各渠道行都要按类型取用
 * 这个服务。类型模块不是行,`import type` 在构建期即被擦除。
 *
 * 语义(2026-11-27 用户 m11109 定案:每个渠道注册成子组件,可单独关闭;
 * 2026-12-06 用户定案:开关**就是**子组件本身,不做 setting 镜像):
 * - 一行 = 一个渠道 = 一个 patch 行 = DSH 设置页一个 `enabled` 开关;
 * - 行 provide `asOneChannel<Provider>` 服务,live 值由 schemastery Volatile
 *   引用承载,设置页写入后**无需重启**即变;
 * - 网关核心经 `runtime.setChannelLive` 记下这个服务的 `enabled`,选路/清单/容量
 *   只认它。**行未装载(被关掉 / 未装上)= 该渠道关闭** —— 不存在「回退 setting
 *   表镜像」这层(旧的 `channel.enabled.<provider>` 镜像已废弃,不读不写)。
 */

/** 单个渠道的总开关服务(每个渠道各一个,名见 {@link channelServiceName})。 */
export interface AsOneChannelService {
  /** provider 主键(trae / workbuddy / sensenova / minimax / codearts / astudio)。 */
  readonly provider: string;
  /** 展示名(设置页与日志用)。 */
  readonly label: string;
  /**
   * live 开关:`true` = 渠道参与选路;`false` = 渠道总关闭(其账号全部不进链)。
   *
   * 读取即当前值(Volatile live),设置页拨动后下一个调度决策就能看到。
   */
  readonly enabled: boolean;
  /**
   * 该渠道绑定的 magpie 插件 provider id（2026-12-14，channel 试点接线位）。
   *
   * 空串 = **未绑定**，渠道仍由手写连接器驱动（原生路径，行为不变）。
   * 非空 = 渠道页/网关按该插件 provider 走（`plugin.providers` 的键，
   * 如第三方插件的 `minimax-code`；自带插件 id = 渠道名本身）。可选的原因：老装配点（测试、老面板）不提供
   * 这个字段，读 `undefined` 时按「未绑定」处理。
   *
   * 是否真的生效还要看 `plugin.providers` 里有没有这个键 —— 判定走
   * `core/plugin-protocol/channel-binding.ts` 的 `resolveChannelPluginBinding`
   * （显式绑定未配置时不认领，避免把一个还能用的原生渠道搞失效）。
   */
  readonly pluginProvider?: string;
}

/** 各渠道的 patch 行名 → 服务名(`asOneChannelTrae` …)。 */
export const CHANNEL_ROWS: ReadonlyArray<{
  provider: string;
  label: string;
  serviceName: string;
}> = [
  { provider: "trae", label: "Trae", serviceName: "asOneChannelTrae" },
  { provider: "workbuddy", label: "WorkBuddy", serviceName: "asOneChannelWorkbuddy" },
  { provider: "sensenova", label: "SenseNova", serviceName: "asOneChannelSensenova" },
  { provider: "minimax", label: "MiniMax", serviceName: "asOneChannelMinimax" },
  { provider: "codearts", label: "CodeArts", serviceName: "asOneChannelCodearts" },
  { provider: "astudio", label: "AStudio", serviceName: "asOneChannelAstudio" },
];

/** provider → 服务名(未知 provider 返回 undefined,调用方按「行缺席」处理)。 */
export function channelServiceName(provider: string): string | undefined {
  return CHANNEL_ROWS.find((row) => row.provider === provider)?.serviceName;
}
