/**
 * 插件渠道的 **provider 级错误分类**（缺口 E，2026-12-13 用户定案「补桥所有缺口」）。
 *
 * 为什么需要这一层：`createPluginFetch` 原来一律用 `classify_openai_error`，
 * 那只认 OpenAI 通用形状；而 as-one 的换档/冷却判据是**各家专属码**——
 * workbuddy 11128/11140/6004+resetAt、sensenova 429 双码、codearts 业务码、
 * qoder 10605。插件渠道若不按自己的连接器分类，行为会**静默劣化**（不报错，
 * 只是冷却时长/换档决策全错），这是最难排查的一类缺陷。
 *
 * 做法完全照任务书 §缺口 E 指定的路线：**保留错误分类连接器** ——
 * 插件只负责签名 + 方言，分类继续由 `core/connectors/index.ts` 里已有的
 * `getConnector()` 注册表承担。不新造机制、不改连接器接口。
 *
 * 为什么包一层而不是直接传 AuthConnector：`core/connectors/plugin-bridge.ts`
 * 是纯逻辑层，不该知道连接器接口（否则 plugin-bridge 反向依赖 connector 实现）。
 * 这里把连接器适配成桥需要的窄签名 `PluginErrorClassifier`。
 */

import { getConnector } from "@as-one/core/src/connectors/index.js";
import type { PluginErrorClassifier } from "@as-one/core/src/connectors/plugin-bridge.js";
import { UpstreamError } from "@as-one/core/src/connectors/types.js";
import { vendorOfPluginProvider } from "@as-one/core/src/plugin-protocol/channel-binding.js";

/**
 * 给某个 provider 造分类器：优先用它**自己那家**连接器（provider id 与
 * vendorId 同名时才有，如 `trae` / `workbuddy` / `minimax` / `astudio`）；
 * 没有对应连接器时返回 `undefined`，桥回落通用 OpenAI 分类。
 *
 * ⚠️ 为什么不按 protocol 找：plugin 渠道的 protocol 恒为 `"plugin"`，
 * 拿它去 `getConnector("plugin")` 永远查不到。真正决定「这是哪家渠道」的是
 * **provider id**（`minimax` / `workbuddy` …），这也正是插件迁移后保留的命名。
 *
 * ⚠️ **为什么直接返回连接器原生产物**：连接器的 `classifyError` 已经把自家专属码
 * 翻成了连接器层的 `UpstreamError`（kind 是 `core/connectors/types.ts` 的
 * `UpstreamErrorKind`），带 httpStatus/retryAfter/raw。网关侧既有
 * `toGatewayError()`（src/gateway-upstream-errors.ts:266-290）负责把连接器层错误
 * 桥接成网关层错误 —— **不要在这里手工再翻一遍**：手工翻会把渠道专有语义
 * （workbuddy 的 resetAt、code 文案）改写掉，而那正是缺口 E 要保住的东西。
 */
export function pluginErrorClassifierOf(provider: string): PluginErrorClassifier | undefined {
  // ⚠️ 2026-12-14 修：magpie 插件的 provider id **不保证**与连接器 vendorId 同名
  // —— minimax 插件是 `minimax-code`（四个试点渠道实查）。trae/workbuddy/astudio
  // 已自带插件（id = 渠道名），查 vendor 别名表落空时回落原 id 直接命中。
  // 直接 `getConnector(provider)` 会落空 → 回落通用 OpenAI 分类 → 各家专属码
  // （workbuddy 11128/11140、minimax 额度码、trae 1005）全丢，冷却/换档静默劣化。
  // 别名表在 core/plugin-protocol/channel-binding.ts（纯逻辑，有单测钉死）。
  const connector = getConnector(vendorOfPluginProvider(provider)) ?? getConnector(provider);
  if (!connector) return undefined;
  return (status, body, headers) => {
    // 连接器分类器：把自家专属码翻成连接器层错误（workbuddy 11128/11140、
    // sensenova 429 双码、codearts 业务码…）。它可能抛错（未知形状）——
    // 由桥的 errorOfWith 捕获后回落通用分类，不让分类本身成为故障源。
    return connector.classifyError(status, body, headers) as UpstreamError;
  };
}
